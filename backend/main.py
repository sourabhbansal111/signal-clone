"""Signal-inspired messaging API with a fixed demo phone verification code."""

from __future__ import annotations

import asyncio
import hashlib
import hmac
import json
import logging
import os
import re
import secrets
import sqlite3
import uuid
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from fastapi import Depends, FastAPI, File, Form, Header, HTTPException, Request, Response, UploadFile, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field


ROOT = Path(__file__).resolve().parent
DB_PATH = Path(os.getenv("SIGNAL_DB_PATH", str(ROOT / "signal.db")))
UPLOAD_DIR = Path(os.getenv("SIGNAL_UPLOAD_DIR", str(ROOT / "uploads")))
MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024
MAX_MESSAGE_ATTACHMENT_BYTES = 50 * 1024 * 1024
MAX_MESSAGE_ATTACHMENTS = 8
ALLOWED_MEDIA_TYPES = {
    "image/jpeg": ("image", ".jpg"), "image/png": ("image", ".png"),
    "image/gif": ("image", ".gif"), "image/webp": ("image", ".webp"),
    "image/avif": ("image", ".avif"), "image/heic": ("image", ".heic"),
    "image/heif": ("image", ".heif"), "video/mp4": ("video", ".mp4"),
    "video/webm": ("video", ".webm"), "video/quicktime": ("video", ".mov"),
    "video/ogg": ("video", ".ogv"),
}
CORE_DEMO_USER_IDS = ("alice", "ben", "maya", "sam", "jules", "nina", "leo", "amara", "noah", "ines", "kai", "zoe")
EXTRA_DEMO_USER_IDS = ("priya", "arjun", "riya", "kavya", "rohan", "ananya", "dev", "ishita", "kabir", "meera")
DEMO_USER_IDS = CORE_DEMO_USER_IDS + EXTRA_DEMO_USER_IDS
ALLOW_DEMO_AUTH = os.getenv("ALLOW_DEMO_AUTH", "false").lower() == "true"
SEED_DEMO_DATA = os.getenv("SEED_DEMO_DATA", "true").lower() == "true"
SESSION_DAYS = 30
OTP_TTL_MINUTES = 10
DEMO_OTP = "0000"
COOKIE_SAMESITE = os.getenv("COOKIE_SAMESITE", "lax").lower()
if COOKIE_SAMESITE not in {"lax", "strict", "none"}:
    COOKIE_SAMESITE = "lax"
COOKIE_SECURE = os.getenv("COOKIE_SECURE", "false").lower() == "true" or COOKIE_SAMESITE == "none"
logger = logging.getLogger("signal.auth")


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def connect() -> sqlite3.Connection:
    db = sqlite3.connect(DB_PATH, timeout=15)
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA foreign_keys = ON")
    return db


def init_db() -> None:
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    with connect() as db:
        db.executescript(
            """
            CREATE TABLE IF NOT EXISTS users (
                id TEXT PRIMARY KEY, phone TEXT UNIQUE,
                username TEXT UNIQUE NOT NULL,
                display_name TEXT NOT NULL, avatar TEXT NOT NULL DEFAULT '', about TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS conversations (
                id TEXT PRIMARY KEY, is_group INTEGER NOT NULL DEFAULT 0, name TEXT NOT NULL DEFAULT '',
                created_by TEXT NOT NULL REFERENCES users(id), created_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS conversation_members (
                conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
                user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                role TEXT NOT NULL DEFAULT 'member', joined_at TEXT NOT NULL, last_read_at TEXT NOT NULL,
                PRIMARY KEY (conversation_id, user_id)
            );
            CREATE TABLE IF NOT EXISTS messages (
                id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
                sender_id TEXT NOT NULL REFERENCES users(id), body TEXT NOT NULL, created_at TEXT NOT NULL,
                reply_to_id TEXT REFERENCES messages(id), expires_at TEXT
            );
            CREATE TABLE IF NOT EXISTS contacts (
                owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                contact_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                created_at TEXT NOT NULL, PRIMARY KEY (owner_id, contact_id), CHECK(owner_id != contact_id)
            );
            CREATE TABLE IF NOT EXISTS user_aliases (
                owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                target_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                nickname TEXT NOT NULL, updated_at TEXT NOT NULL,
                PRIMARY KEY (owner_id, target_id), CHECK(owner_id != target_id)
            );
            CREATE TABLE IF NOT EXISTS sessions (
                token TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                created_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS otp_challenges (
                id TEXT PRIMARY KEY, phone TEXT NOT NULL, code_hash TEXT,
                intent TEXT NOT NULL, display_name TEXT NOT NULL DEFAULT '', username TEXT NOT NULL DEFAULT '',
                eligible INTEGER NOT NULL DEFAULT 1, status TEXT NOT NULL,
                attempts INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL,
                expires_at TEXT NOT NULL, consumed_at TEXT
            );
            CREATE TABLE IF NOT EXISTS login_failures (
                identifier TEXT PRIMARY KEY, attempts INTEGER NOT NULL,
                window_started_at TEXT NOT NULL, blocked_until TEXT
            );
            CREATE TABLE IF NOT EXISTS reactions (
                message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
                user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                emoji TEXT NOT NULL, PRIMARY KEY (message_id, user_id)
            );
            CREATE TABLE IF NOT EXISTS message_attachments (
                id TEXT PRIMARY KEY,
                message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
                file_name TEXT NOT NULL,
                media_type TEXT NOT NULL CHECK(media_type IN ('image', 'video')),
                mime_type TEXT NOT NULL,
                file_size INTEGER NOT NULL,
                storage_name TEXT NOT NULL UNIQUE,
                position INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_messages_conversation_time ON messages(conversation_id, created_at);
            CREATE INDEX IF NOT EXISTS idx_attachments_message ON message_attachments(message_id);
            CREATE INDEX IF NOT EXISTS idx_members_user ON conversation_members(user_id);
            """
        )
        attachment_columns = {row["name"] for row in db.execute("PRAGMA table_info(message_attachments)").fetchall()}
        if "position" not in attachment_columns:
            db.execute("ALTER TABLE message_attachments ADD COLUMN position INTEGER NOT NULL DEFAULT 0")
        migrate_users_for_phone(db)
        challenge_columns = {row["name"] for row in db.execute("PRAGMA table_info(otp_challenges)").fetchall()}
        if challenge_columns and not {"phone", "code_hash", "intent", "status", "expires_at"}.issubset(challenge_columns):
            db.execute("DROP TABLE otp_challenges")
        db.execute("DROP TABLE IF EXISTS email_otp_challenges")
        db.execute("""CREATE TABLE IF NOT EXISTS otp_challenges (
            id TEXT PRIMARY KEY, phone TEXT NOT NULL, code_hash TEXT,
            intent TEXT NOT NULL, display_name TEXT NOT NULL DEFAULT '', username TEXT NOT NULL DEFAULT '',
            status TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL,
            expires_at TEXT NOT NULL, consumed_at TEXT)""")
        db.execute("DELETE FROM reactions WHERE rowid NOT IN (SELECT MAX(rowid) FROM reactions GROUP BY message_id,user_id)")
        db.execute("CREATE UNIQUE INDEX IF NOT EXISTS idx_reactions_one_per_user ON reactions(message_id,user_id)")
        db.execute("CREATE INDEX IF NOT EXISTS idx_otp_phone_created ON otp_challenges(phone, created_at)")
        if SEED_DEMO_DATA:
            seed_db(db)
            sample_set = set(DEMO_USER_IDS)
            for row in db.execute("SELECT id FROM users").fetchall():
                if row["id"] not in sample_set:
                    attach_sample_inbox(db, row["id"])


def migrate_users_for_phone(db: sqlite3.Connection) -> None:
    """Remove legacy email identity fields without losing account or chat data."""
    info = db.execute("PRAGMA table_info(users)").fetchall()
    columns = {row["name"]: row for row in info}
    if "email" not in columns and "password_hash" not in columns:
        return

    db.commit()
    db.execute("PRAGMA foreign_keys=OFF")
    try:
        db.execute("BEGIN IMMEDIATE")
        db.execute(
            "CREATE TABLE users_phone_migration ("
            "id TEXT PRIMARY KEY, phone TEXT UNIQUE, username TEXT UNIQUE NOT NULL, "
            "display_name TEXT NOT NULL, avatar TEXT NOT NULL DEFAULT '', about TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL)"
        )
        db.execute(
            "INSERT INTO users_phone_migration (id,phone,username,display_name,avatar,about,created_at) "
            "SELECT id,phone,username,display_name,avatar,about,created_at FROM users"
        )
        db.execute("DROP TABLE users")
        db.execute("ALTER TABLE users_phone_migration RENAME TO users")
        db.commit()
    except Exception:
        db.rollback()
        raise
    finally:
        db.execute("PRAGMA foreign_keys=ON")


def seed_db(db: sqlite3.Connection) -> None:
    stamp = datetime.now(timezone.utc)
    people = [
        ("alice", "+14155550101", "alice", "Alex Morgan", "AM", "Available"),
        ("ben", "+14155550102", "benji", "Ben Carter", "BC", "At the studio"),
        ("maya", "+14155550103", "mayachen", "Maya Chen", "MC", "🌿 taking it slow"),
        ("sam", "+14155550104", "samrivera", "Sam Rivera", "SR", ""),
        ("jules", "+14155550105", "julespark", "Jules Park", "JP", "On my way"),
        ("nina", "+14155550106", "nina", "Nina Kapoor", "NK", "At the cafe"),
        ("leo", "+14155550107", "leow", "Leo Williams", "LW", ""),
        ("amara", "+14155550108", "amara", "Amara Okafor", "AO", "🌻"),
        ("noah", "+14155550109", "noahj", "Noah James", "NJ", "In the studio"),
        ("ines", "+14155550110", "ines", "Ines Costa", "IC", ""),
        ("kai", "+14155550111", "kaim", "Kai Martin", "KM", "On my way"),
        ("zoe", "+14155550112", "zoe", "Zoe Park", "ZP", "✨"),
    ]
    extra_people = [
        ("priya", "+919876501101", "priya.shah", "Priya Shah", "PS", "Usually up for coffee ☕"),
        ("arjun", "+919876501102", "arjun.mehta", "Arjun Mehta", "AM", "Building something new"),
        ("riya", "+919876501103", "riya.kapoor", "Riya Kapoor", "RK", "🌼"),
        ("kavya", "+919876501104", "kavya.rao", "Kavya Rao", "KR", "At the library"),
        ("rohan", "+919876501105", "rohan.verma", "Rohan Verma", "RV", "On my way"),
        ("ananya", "+919876501106", "ananya.singh", "Ananya Singh", "AS", "✨ making things"),
        ("dev", "+919876501107", "dev.malhotra", "Dev Malhotra", "DM", "Available"),
        ("ishita", "+919876501108", "ishita.jain", "Ishita Jain", "IJ", "🌿"),
        ("kabir", "+919876501109", "kabir.khan", "Kabir Khan", "KK", "Listening to music"),
        ("meera", "+919876501110", "meera.nair", "Meera Nair", "MN", "Have a nice day ☀️"),
    ]
    for pid, phone, username, display, avatar, about in people:
        db.execute("INSERT OR IGNORE INTO users (id,phone,username,display_name,avatar,about,created_at) VALUES (?, ?, ?, ?, ?, ?, ?)", (pid, phone, username, display, avatar, about, stamp.isoformat()))
    for pid, phone, username, display, avatar, about in extra_people:
        db.execute("INSERT OR IGNORE INTO users (id,phone,username,display_name,avatar,about,created_at) VALUES (?, ?, ?, ?, ?, ?, ?)", (pid, phone, username, display, avatar, about, stamp.isoformat()))
    all_user_ids = [pid for pid, *_ in people if db.execute("SELECT 1 FROM users WHERE id=?", (pid,)).fetchone()]
    if len(all_user_ids) < 5:
        return
    all_sample_ids = [pid for pid, *_ in people + extra_people if db.execute("SELECT 1 FROM users WHERE id=?", (pid,)).fetchone()]
    for owner in all_sample_ids:
        for contact in all_sample_ids:
            if contact != owner:
                db.execute("INSERT OR IGNORE INTO contacts VALUES (?, ?, ?)", (owner, contact, stamp.isoformat()))

    pairs: set[tuple[int, int]] = set()
    count = len(all_user_ids)
    for i in range(count):
        for offset in (1, 2, 6):
            j = (i + offset) % count
            pairs.add((min(i, j), max(i, j)))
    for index, (i, j) in enumerate(sorted(pairs)):
        left, right = all_user_ids[i], all_user_ids[j]
        cid = f"demo-dm-{index + 1:02d}"
        created = stamp - timedelta(days=(index % 6))
        db.execute("INSERT OR IGNORE INTO conversations VALUES (?, 0, '', ?, ?)", (cid, left, created.isoformat()))
        for member in (left, right):
            read_at = stamp - timedelta(hours=2) if member == "alice" and index % 2 == 0 else stamp
            db.execute("INSERT OR IGNORE INTO conversation_members VALUES (?, ?, 'member', ?, ?)", (cid, member, created.isoformat(), read_at.isoformat()))
        for message_index, (sender, body) in enumerate(((left, "Hey! How have you been?"), (right, "Doing well, thanks for checking in 😊"), (left, "We should catch up soon."))):
            ts = created + timedelta(minutes=message_index + 1)
            db.execute("INSERT OR IGNORE INTO messages VALUES (?, ?, ?, ?, ?, NULL, NULL)", (f"{cid}-msg-{message_index + 1}", cid, sender, body, ts.isoformat()))

    chat_snippets = (
        ("Hey! Are we still on for later?", "Yes, that works for me 🙂", "Great, I’ll message when I’m nearby.", "Sounds good!"),
        ("I found that place you mentioned.", "Nice! What did you think?", "The photos look great. We should go.", "Definitely, let's plan it."),
        ("Did you get a chance to see this?", "Just saw it, thanks for sending!", "No problem 😊", "Talk more soon?"),
        ("How has your week been?", "Pretty good, a little busy.", "Hope it eases up soon.", "Thanks, almost through it!"),
        ("I’m free this weekend if you are.", "That sounds lovely.", "I’ll send a couple of ideas.", "Perfect, looking forward to it."),
    )
    for extra_index, (extra_id, *_profile) in enumerate(extra_people):
        for peer_index in range(5):
            peer_id = all_user_ids[(extra_index * 2 + peer_index) % len(all_user_ids)]
            conversation_id = f"demo-extra-{extra_id}-{peer_id}"
            last_message_at = stamp - timedelta(minutes=(extra_index * 5 + peer_index) * 2)
            conversation_created = last_message_at - timedelta(minutes=15)
            db.execute(
                "INSERT OR IGNORE INTO conversations VALUES (?, 0, '', ?, ?)",
                (conversation_id, extra_id, conversation_created.isoformat()),
            )
            for member_id in (extra_id, peer_id):
                db.execute(
                    "INSERT OR IGNORE INTO conversation_members VALUES (?, ?, 'member', ?, ?)",
                    (conversation_id, member_id, conversation_created.isoformat(), stamp.isoformat()),
                )
            snippets = chat_snippets[(extra_index + peer_index) % len(chat_snippets)]
            messages = (
                (peer_id, snippets[0]),
                (extra_id, snippets[1]),
                (peer_id, snippets[2]),
                (extra_id, snippets[3]),
                (peer_id, "😊" if peer_index % 2 else "See you soon!"),
            )
            for message_index, (sender, body) in enumerate(messages):
                ts = conversation_created + timedelta(minutes=3 * message_index + 1)
                db.execute(
                    "INSERT OR IGNORE INTO messages VALUES (?, ?, ?, ?, ?, NULL, NULL)",
                    (f"{conversation_id}-msg-{message_index + 1}", conversation_id, sender, body, ts.isoformat()),
                )
    db.commit()


def attach_sample_inbox(db: sqlite3.Connection, user_id: str) -> None:
    sample_ids = [row[0] for row in db.execute(
        "SELECT id FROM users WHERE id IN (" + ",".join("?" for _ in DEMO_USER_IDS) + ") ORDER BY display_name",
        DEMO_USER_IDS,
    ).fetchall()]
    if len(sample_ids) < 5:
        return
    stamp = datetime.now(timezone.utc)
    for contact_id in sample_ids:
        if contact_id != user_id:
            db.execute("INSERT OR IGNORE INTO contacts VALUES (?, ?, ?)", (user_id, contact_id, stamp.isoformat()))
    for index, contact_id in enumerate(sample_ids[:5]):
        conversation_id = f"{user_id}-demo-{index + 1}"
        created = stamp - timedelta(days=index + 1)
        db.execute("INSERT OR IGNORE INTO conversations VALUES (?, 0, '', ?, ?)", (conversation_id, user_id, created.isoformat()))
        for member_id in (user_id, contact_id):
            db.execute("INSERT OR IGNORE INTO conversation_members VALUES (?, ?, 'member', ?, ?)", (conversation_id, member_id, created.isoformat(), stamp.isoformat()))
        db.execute("INSERT OR IGNORE INTO messages VALUES (?, ?, ?, ?, ?, NULL, NULL)", (f"{conversation_id}-seed-1", conversation_id, contact_id, "Hey, how have you been?", (created + timedelta(minutes=2)).isoformat()))
        db.execute("INSERT OR IGNORE INTO messages VALUES (?, ?, ?, ?, ?, NULL, NULL)", (f"{conversation_id}-seed-2", conversation_id, user_id, "Doing well! We should catch up soon 😊", (created + timedelta(minutes=5)).isoformat()))


class OtpSendInput(BaseModel):
    phone: str | None = None
    identifier: str | None = None
    intent: str
    username: str | None = None
    display_name: str | None = None


class OtpVerifyInput(BaseModel):
    challenge_id: str
    code: str


class ContactInput(BaseModel):
    user_id: str


class UserAliasInput(BaseModel):
    nickname: str = Field(max_length=60)


class ConversationInput(BaseModel):
    user_id: str | None = None
    name: str | None = None
    member_ids: list[str] = Field(default_factory=list)


class GroupMemberRoleInput(BaseModel):
    role: str = Field(pattern="^(admin|member)$")


class MessageInput(BaseModel):
    body: str = Field(min_length=1, max_length=10000)
    reply_to_id: str | None = None
    disappearing_seconds: int | None = None


class ProfileInput(BaseModel):
    model_config = {"extra": "forbid"}
    display_name: str = Field(min_length=1, max_length=60)
    about: str = Field(default="", max_length=140)
    avatar: str | None = Field(default=None, max_length=20)


class ReactionInput(BaseModel):
    emoji: str = Field(min_length=1, max_length=16)


class ConnectionManager:
    def __init__(self) -> None:
        self.clients: dict[str, set[WebSocket]] = {}
        self.lock = asyncio.Lock()

    async def connect(self, user_id: str, ws: WebSocket, *, accepted: bool = False) -> None:
        if not accepted:
            await ws.accept()
        async with self.lock:
            self.clients.setdefault(user_id, set()).add(ws)

    async def disconnect(self, user_id: str, ws: WebSocket) -> None:
        async with self.lock:
            self.clients.get(user_id, set()).discard(ws)
            if not self.clients.get(user_id):
                self.clients.pop(user_id, None)

    async def send_to_user(self, user_id: str, payload: dict[str, Any]) -> None:
        for ws in list(self.clients.get(user_id, set())):
            try:
                await ws.send_json(payload)
            except Exception:
                await self.disconnect(user_id, ws)

    async def broadcast_conversation(self, conversation_id: str, payload: dict[str, Any], exclude: str | None = None) -> None:
        with connect() as db:
            users = [r[0] for r in db.execute("SELECT user_id FROM conversation_members WHERE conversation_id=?", (conversation_id,))]
        await asyncio.gather(*(self.send_to_user(uid, payload) for uid in users if uid != exclude))

    async def notify_user_and_peers(self, user_id: str, payload: dict[str, Any]) -> None:
        with connect() as db:
            peers = {row[0] for row in db.execute(
                "SELECT other.user_id FROM conversation_members mine "
                "JOIN conversation_members other ON other.conversation_id=mine.conversation_id "
                "WHERE mine.user_id=? AND other.user_id!=? "
                "UNION SELECT contact_id FROM contacts WHERE owner_id=? "
                "UNION SELECT owner_id FROM contacts WHERE contact_id=?",
                (user_id, user_id, user_id, user_id),
            )}
        peers.add(user_id)
        await asyncio.gather(*(self.send_to_user(peer, payload) for peer in peers))

    async def broadcast_presence(self, user_id: str, online: bool) -> None:
        with connect() as db:
            peers = [row[0] for row in db.execute(
                "SELECT DISTINCT other.user_id FROM conversation_members mine "
                "JOIN conversation_members other ON other.conversation_id=mine.conversation_id "
                "WHERE mine.user_id=? AND other.user_id!=?",
                (user_id, user_id),
            )]
        payload = {"type": "presence", "user_id": user_id, "online": online}
        await asyncio.gather(*(self.send_to_user(peer, payload) for peer in peers))


manager = ConnectionManager()


def user_dict(row: sqlite3.Row) -> dict[str, Any]:
    return {"id": row["id"], "phone": row["phone"], "username": row["username"], "display_name": row["display_name"], "avatar": row["avatar"], "about": row["about"]}


def personalized_user_dict(row: sqlite3.Row, nickname: str | None = None) -> dict[str, Any]:
    person = user_dict(row)
    person["nickname"] = nickname
    person["account_display_name"] = person["display_name"]
    if nickname:
        person["display_name"] = nickname
    return person


def duplicate_registration_fields(db: sqlite3.Connection, phone: str, username: str) -> list[str]:
    rows = db.execute("SELECT phone,username FROM users WHERE phone=? OR username=?", (phone, username)).fetchall()
    conflicts: set[str] = set()
    for row in rows:
        if row["phone"] == phone:
            conflicts.add("phone number")
        if row["username"] == username:
            conflicts.add("username")
    return [field for field in ("phone number", "username") if field in conflicts]


def duplicate_registration_message(fields: list[str]) -> str:
    if len(fields) == 1:
        return f"That {fields[0]} is already registered. Choose a different one or sign in."
    return f"These are already registered: {', '.join(fields)}. Choose different details or sign in."


def require_user(request: Request, authorization: str | None = Header(default=None)) -> dict[str, Any]:
    raw_token = (authorization.removeprefix("Bearer ") if authorization else "") or request.cookies.get("signal_session", "")
    if not raw_token:
        raise HTTPException(401, "Please sign in")
    token_hash = hashlib.sha256(raw_token.encode("utf-8")).hexdigest()
    cutoff = (datetime.now(timezone.utc) - timedelta(days=SESSION_DAYS)).isoformat()
    with connect() as db:
        row = db.execute("SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=? AND s.created_at>=?", (token_hash, cutoff)).fetchone()
    if not row:
        raise HTTPException(401, "Session expired")
    if not ALLOW_DEMO_AUTH and row["id"] in DEMO_USER_IDS:
        raise HTTPException(401, "Demo accounts are disabled. Sign in with your phone number or username.")
    return user_dict(row)


def new_session(user_id: str) -> dict[str, str]:
    token = secrets.token_urlsafe(32)
    token_hash = hashlib.sha256(token.encode("utf-8")).hexdigest()
    with connect() as db:
        db.execute("INSERT INTO sessions VALUES (?, ?, ?)", (token_hash, user_id, now_iso()))
    return {"token": token, "user_id": user_id}


def set_session_cookie(response: Response, token: str) -> None:
    response.set_cookie(
        key="signal_session", value=token, max_age=SESSION_DAYS * 24 * 60 * 60,
        httponly=True, secure=COOKIE_SECURE, samesite=COOKIE_SAMESITE, path="/",
    )


def normalize_phone(phone: str) -> str:
    value = re.sub(r"[\s()-]", "", phone.strip())
    if not re.fullmatch(r"\+[1-9]\d{7,14}", value):
        raise HTTPException(422, "Enter a valid phone number with country code, such as +14155550101.")
    if value.startswith("+91") and len(value) != 13:
        raise HTTPException(422, "Enter the 10-digit phone number after the +91 country code.")
    return value


def login_blocked(identifier: str) -> bool:
    with connect() as db:
        row = db.execute("SELECT blocked_until FROM login_failures WHERE identifier=?", (identifier,)).fetchone()
    return bool(row and row["blocked_until"] and row["blocked_until"] > now_iso())


def record_login_failure(identifier: str) -> None:
    current = datetime.now(timezone.utc)
    window_start = (current - timedelta(minutes=15)).isoformat()
    with connect() as db:
        row = db.execute("SELECT attempts,window_started_at FROM login_failures WHERE identifier=?", (identifier,)).fetchone()
        attempts = row["attempts"] + 1 if row and row["window_started_at"] >= window_start else 1
        started_at = row["window_started_at"] if row and row["window_started_at"] >= window_start else current.isoformat()
        blocked_until = (current + timedelta(minutes=15)).isoformat() if attempts >= 8 else None
        db.execute(
            "INSERT INTO login_failures (identifier,attempts,window_started_at,blocked_until) VALUES (?,?,?,?) "
            "ON CONFLICT(identifier) DO UPDATE SET attempts=excluded.attempts,window_started_at=excluded.window_started_at,blocked_until=excluded.blocked_until",
            (identifier, attempts, started_at, blocked_until),
        )


def clear_login_failures(identifier: str) -> None:
    with connect() as db:
        db.execute("DELETE FROM login_failures WHERE identifier=?", (identifier,))


def otp_code_hash(challenge_id: str, code: str) -> str:
    message = f"{challenge_id}:{code}".encode("utf-8")
    secret = os.getenv("OTP_SIGNING_SECRET", "signal-clone-demo-fixed-otp").encode("utf-8")
    return hmac.new(secret, message, hashlib.sha256).hexdigest()


def member_or_404(db: sqlite3.Connection, conversation_id: str, user_id: str) -> sqlite3.Row:
    row = db.execute("SELECT * FROM conversation_members WHERE conversation_id=? AND user_id=?", (conversation_id, user_id)).fetchone()
    if not row:
        raise HTTPException(404, "Conversation not found")
    return row


def conversation_payload(db: sqlite3.Connection, conversation: sqlite3.Row, user_id: str) -> dict[str, Any]:
    members = db.execute("SELECT u.*,cm.role,ua.nickname FROM conversation_members cm JOIN users u ON u.id=cm.user_id LEFT JOIN user_aliases ua ON ua.owner_id=? AND ua.target_id=u.id WHERE cm.conversation_id=? ORDER BY COALESCE(ua.nickname,u.display_name)", (user_id, conversation["id"])).fetchall()
    last = db.execute("SELECT m.*,COALESCE(ua.nickname,u.display_name) AS sender_name, (SELECT COUNT(*) FROM message_attachments a WHERE a.message_id=m.id) AS attachment_count, (SELECT a.media_type FROM message_attachments a WHERE a.message_id=m.id ORDER BY a.created_at LIMIT 1) AS first_media_type FROM messages m JOIN users u ON u.id=m.sender_id LEFT JOIN user_aliases ua ON ua.owner_id=? AND ua.target_id=u.id WHERE m.conversation_id=? ORDER BY m.created_at DESC LIMIT 1", (user_id, conversation["id"])).fetchone()
    mine = db.execute("SELECT last_read_at FROM conversation_members WHERE conversation_id=? AND user_id=?", (conversation["id"], user_id)).fetchone()
    unread = 0
    if mine:
        unread = db.execute("SELECT COUNT(*) FROM messages WHERE conversation_id=? AND sender_id!=? AND created_at>? AND (expires_at IS NULL OR expires_at>?)", (conversation["id"], user_id, mine["last_read_at"], now_iso())).fetchone()[0]
    people = [{**personalized_user_dict(m, m["nickname"]), "role": m["role"], "online": m["id"] in manager.clients or m["id"] in {"ben", "maya"}} for m in members]
    other = next((person for person in people if person["id"] != user_id), None)
    return {
        "id": conversation["id"], "is_group": bool(conversation["is_group"]),
        "name": conversation["name"] if conversation["is_group"] else (other["display_name"] if other else "Unknown"),
        "avatar": "" if conversation["is_group"] else (other["avatar"] if other else ""),
        "members": people,
        "last_message": ({"id": last["id"], "body": last["body"] or (f"{last['attachment_count']} attachments" if last["attachment_count"] > 1 else "Photo" if last["first_media_type"] == "image" else "Video"), "sender_id": last["sender_id"], "sender_name": last["sender_name"], "created_at": last["created_at"]} if last else None),
        "unread_count": unread, "last_read_at": mine["last_read_at"] if mine else None,
        "created_at": conversation["created_at"],
    }


def message_payload(db: sqlite3.Connection, row: sqlite3.Row, current_id: str) -> dict[str, Any]:
    sender = db.execute("SELECT u.display_name,u.avatar,ua.nickname FROM users u LEFT JOIN user_aliases ua ON ua.owner_id=? AND ua.target_id=u.id WHERE u.id=?", (current_id, row["sender_id"])).fetchone()
    reaction_rows = db.execute("SELECT emoji,user_id FROM reactions WHERE message_id=?", (row["id"],)).fetchall()
    attachments = db.execute("SELECT id,file_name,media_type,mime_type,file_size FROM message_attachments WHERE message_id=? ORDER BY position,created_at,id", (row["id"],)).fetchall()
    status = "sent"
    if row["sender_id"] == current_id:
        recipients = db.execute("SELECT last_read_at FROM conversation_members WHERE conversation_id=? AND user_id!=?", (row["conversation_id"], current_id)).fetchall()
        if recipients and all(item["last_read_at"] >= row["created_at"] for item in recipients):
            status = "read"
        elif any(item["user_id"] in manager.clients for item in db.execute("SELECT user_id FROM conversation_members WHERE conversation_id=? AND user_id!=?", (row["conversation_id"], current_id))):
            status = "delivered"
    return {"id": row["id"], "conversation_id": row["conversation_id"], "sender_id": row["sender_id"], "sender_name": sender["nickname"] or sender["display_name"], "sender_avatar": sender["avatar"], "body": row["body"], "created_at": row["created_at"], "reply_to_id": row["reply_to_id"], "expires_at": row["expires_at"], "status": status, "reactions": [{"emoji": r["emoji"], "user_id": r["user_id"]} for r in reaction_rows], "attachments": [{"id": a["id"], "file_name": a["file_name"], "media_type": a["media_type"], "mime_type": a["mime_type"], "file_size": a["file_size"], "url": f"/api/attachments/{a['id']}"} for a in attachments]}


def configured_cors_origins() -> list[str]:
    defaults = "http://localhost:3000,http://127.0.0.1:3000,http://localhost:3001,http://127.0.0.1:3001"
    origins = [origin.strip().rstrip("/") for origin in os.getenv("CORS_ORIGINS", defaults).split(",") if origin.strip()]
    frontend_host = os.getenv("CORS_ORIGIN_HOST", "").strip().rstrip("/")
    if frontend_host:
        if not frontend_host.startswith(("http://", "https://")):
            frontend_host = f"https://{frontend_host}"
        origins.append(frontend_host)
    return list(dict.fromkeys(origins))


@asynccontextmanager
async def lifespan(_: FastAPI):
    init_db()
    yield


app = FastAPI(title="Secure Messaging Platform API", version="1.0.0", lifespan=lifespan)
app.add_middleware(CORSMiddleware, allow_origins=configured_cors_origins(), allow_credentials=True, allow_methods=["*"], allow_headers=["*"])
UPLOAD_DIR.mkdir(parents=True, exist_ok=True)


@app.get("/api/health")
def health() -> dict[str, str]:
    return {"status": "ok"}


@app.post("/api/auth/demo")
def demo_login(response: Response) -> dict[str, Any]:
    if not ALLOW_DEMO_AUTH or not SEED_DEMO_DATA:
        raise HTTPException(404, "Demo sign-in is disabled.")
    with connect() as db:
        if not db.execute("SELECT 1 FROM users WHERE id='alice'").fetchone():
            raise HTTPException(503, "Demo data is not available in this database.")
    session = new_session("alice")
    set_session_cookie(response, session["token"])
    with connect() as db:
        return {"user": user_dict(db.execute("SELECT * FROM users WHERE id='alice'").fetchone()), "token": session["token"]}


@app.post("/api/auth/otp/send")
async def send_otp(payload: OtpSendInput) -> dict[str, Any]:
    if payload.intent not in {"register", "login"}:
        raise HTTPException(422, "Choose sign-up or sign-in.")
    phone: str
    display_name = (payload.display_name or "").strip()
    username = (payload.username or "").strip().lstrip("@").lower()

    if payload.intent == "register":
        phone = normalize_phone(payload.phone or "")
        if len(display_name) < 2 or not re.fullmatch(r"[a-z0-9_]{3,32}", username):
            raise HTTPException(422, "Add a name and a username using 3–32 letters, numbers, or underscores.")
        with connect() as db:
            conflicts = duplicate_registration_fields(db, phone, username)
        if conflicts:
            raise HTTPException(409, duplicate_registration_message(conflicts))
    else:
        identifier = (payload.identifier or payload.phone or "").strip()
        if identifier.startswith("+") or re.fullmatch(r"[\d\s()-]+", identifier):
            phone = normalize_phone(identifier)
            lookup_column, lookup_value = "phone", phone
        else:
            username = identifier.removeprefix("@").lower()
            if not re.fullmatch(r"[a-z0-9_]{3,32}", username):
                raise HTTPException(422, "Enter your phone number or username.")
            lookup_column, lookup_value = "username", username
        if login_blocked(lookup_value):
            raise HTTPException(429, "Too many sign-in attempts. Try again in 15 minutes.")
        with connect() as db:
            account = db.execute(f"SELECT * FROM users WHERE {lookup_column}=?", (lookup_value,)).fetchone()
            account = dict(account) if account else None
        if not account:
            record_login_failure(lookup_value)
            raise HTTPException(401, "We couldn’t find an account with that phone number or username.")
        clear_login_failures(lookup_value)
        phone = account["phone"]
        display_name = account["display_name"]
        username = account["username"]

    current = datetime.now(timezone.utc)
    resend_after = (current - timedelta(seconds=30)).isoformat()
    with connect() as db:
        db.execute("DELETE FROM otp_challenges WHERE created_at<?", ((current - timedelta(days=1)).isoformat(),))
        one_hour_ago = (current - timedelta(hours=1)).isoformat()
        recent = db.execute("SELECT COUNT(*) AS count, MAX(created_at) AS latest FROM otp_challenges WHERE phone=? AND created_at>=?", (phone, one_hour_ago)).fetchone()
        if recent["latest"] and recent["latest"] > resend_after:
            raise HTTPException(429, "Wait 30 seconds before requesting another code.")
        if recent["count"] >= 5:
            raise HTTPException(429, "Too many code requests. Try again in an hour.")
        challenge_id = uuid.uuid4().hex
        code_hash = otp_code_hash(challenge_id, DEMO_OTP)
        db.execute(
            "INSERT INTO otp_challenges (id,phone,code_hash,intent,display_name,username,status,attempts,created_at,expires_at,consumed_at) VALUES (?,?,?,?,?,?,'pending',0,?,?,NULL)",
            (challenge_id, phone, code_hash, payload.intent, display_name, username, current.isoformat(), (current + timedelta(minutes=OTP_TTL_MINUTES)).isoformat()),
        )
        db.commit()
    delivery_hint = f"{phone[:3]}••••{phone[-4:]}"
    return {"challenge_id": challenge_id, "expires_in_seconds": OTP_TTL_MINUTES * 60, "resend_in_seconds": 30, "delivery_hint": delivery_hint, "message": f"Demo verification code for {delivery_hint}: {DEMO_OTP}."}


@app.post("/api/auth/otp/verify")
async def verify_otp(payload: OtpVerifyInput, response: Response) -> dict[str, Any]:
    code = payload.code.strip()
    if not re.fullmatch(r"\d{4}", code):
        raise HTTPException(422, "Enter the four-digit phone verification code.")
    rejection: tuple[int, str] | None = None
    with connect() as db:
        challenge = db.execute("SELECT * FROM otp_challenges WHERE id=?", (payload.challenge_id,)).fetchone()
        if not challenge or challenge["status"] != "pending" or challenge["consumed_at"]:
            rejection = (400, "That code is invalid or expired. Request a new one.")
        elif challenge["expires_at"] <= now_iso():
            db.execute("UPDATE otp_challenges SET status='expired' WHERE id=?", (payload.challenge_id,))
            rejection = (400, "That code expired. Request a new one.")
        elif challenge["attempts"] >= 5:
            db.execute("UPDATE otp_challenges SET status='failed' WHERE id=?", (payload.challenge_id,))
            rejection = (429, "Too many incorrect codes. Request a new one.")
        else:
            cursor = db.execute("UPDATE otp_challenges SET status='checking', attempts=attempts+1 WHERE id=? AND status='pending'", (payload.challenge_id,))
            if cursor.rowcount != 1:
                rejection = (400, "That code is already being checked. Try again in a moment.")
        db.commit()
    if rejection:
        raise HTTPException(rejection[0], rejection[1])
    if not challenge:
        raise HTTPException(400, "That code is invalid or expired. Request a new one.")

    approved = bool(challenge["code_hash"]) and hmac.compare_digest(
        challenge["code_hash"], otp_code_hash(payload.challenge_id, code)
    )
    if not approved:
        with connect() as db:
            db.execute("UPDATE otp_challenges SET status=CASE WHEN attempts>=5 THEN 'failed' ELSE 'pending' END WHERE id=? AND status='checking'", (payload.challenge_id,))
        raise HTTPException(400, "That code is incorrect or expired. Enter 0000 or request a new code.")

    user_id: str | None = None
    post_verification_error: tuple[int, str] | None = None
    with connect() as db:
        if challenge["intent"] == "register":
            conflicts = duplicate_registration_fields(db, challenge["phone"], challenge["username"])
            if conflicts:
                db.execute("UPDATE otp_challenges SET status='consumed',consumed_at=? WHERE id=?", (now_iso(), payload.challenge_id))
                post_verification_error = (409, duplicate_registration_message(conflicts))
            else:
                user_id = uuid.uuid4().hex[:16]
                db.execute("INSERT INTO users (id,phone,username,display_name,avatar,about,created_at) VALUES (?,?,?,?,?,?,?)", (user_id, challenge["phone"], challenge["username"], challenge["display_name"], "✳", "", now_iso()))
                if SEED_DEMO_DATA:
                    attach_sample_inbox(db, user_id)
        else:
            row = db.execute("SELECT id FROM users WHERE phone=?", (challenge["phone"],)).fetchone()
            if not row:
                db.execute("UPDATE otp_challenges SET status='consumed',consumed_at=? WHERE id=?", (now_iso(), payload.challenge_id))
                post_verification_error = (400, "We couldn’t find that account. Create an account to get started.")
            else:
                user_id = row["id"]
        db.execute("UPDATE otp_challenges SET status='consumed',consumed_at=?,code_hash=NULL WHERE id=?", (now_iso(), payload.challenge_id))
        db.commit()

    if post_verification_error:
        raise HTTPException(post_verification_error[0], post_verification_error[1])
    if not user_id:
        raise HTTPException(500, "Couldn’t finish creating your account. Please try again.")

    session = new_session(user_id)
    set_session_cookie(response, session["token"])
    with connect() as db:
        return {"user": user_dict(db.execute("SELECT * FROM users WHERE id=?", (user_id,)).fetchone()), "token": session["token"]}


@app.post("/api/auth/logout")
def logout(request: Request, response: Response, user: dict[str, Any] = Depends(require_user), authorization: str | None = Header(default=None)) -> dict[str, bool]:
    raw_token = (authorization.removeprefix("Bearer ") if authorization else "") or request.cookies.get("signal_session", "")
    token_hash = hashlib.sha256(raw_token.encode("utf-8")).hexdigest() if raw_token else ""
    with connect() as db:
        db.execute("DELETE FROM sessions WHERE token=?", (token_hash,))
    response.delete_cookie("signal_session", path="/", httponly=True, secure=COOKIE_SECURE, samesite=COOKIE_SAMESITE)
    return {"ok": True}


@app.get("/api/me")
def get_me(user: dict[str, Any] = Depends(require_user)) -> dict[str, Any]:
    return {**user, "online": True}


@app.patch("/api/me")
async def update_me(payload: ProfileInput, user: dict[str, Any] = Depends(require_user)) -> dict[str, Any]:
    display_name = payload.display_name.strip()
    if not display_name:
        raise HTTPException(422, "Display name cannot be blank.")
    with connect() as db:
        if payload.avatar is None:
            db.execute("UPDATE users SET display_name=?, about=? WHERE id=?", (display_name, payload.about.strip(), user["id"]))
        else:
            db.execute("UPDATE users SET display_name=?, about=?, avatar=? WHERE id=?", (display_name, payload.about.strip(), payload.avatar, user["id"]))
        row = db.execute("SELECT * FROM users WHERE id=?", (user["id"],)).fetchone()
        updated = user_dict(row)
    await manager.notify_user_and_peers(user["id"], {"type": "inbox:changed"})
    return updated


@app.get("/api/users/search")
def search_users(q: str, user: dict[str, Any] = Depends(require_user)) -> list[dict[str, Any]]:
    q = q.strip().lstrip("@")
    if len(q) < 2:
        return []
    with connect() as db:
        phone_query = re.sub(r"[\s()-]", "", q)
        rows = db.execute("SELECT * FROM users WHERE id!=? AND (display_name LIKE ? OR username LIKE ? OR phone LIKE ?) ORDER BY display_name LIMIT 12", (user["id"], f"%{q}%", f"%{q.lower()}%", f"%{phone_query}%")).fetchall()
        contacts = {r[0] for r in db.execute("SELECT contact_id FROM contacts WHERE owner_id=?", (user["id"],))}
        aliases = {r["target_id"]: r["nickname"] for r in db.execute("SELECT target_id,nickname FROM user_aliases WHERE owner_id=?", (user["id"],))}
    return [{**personalized_user_dict(row, aliases.get(row["id"])), "is_contact": row["id"] in contacts, "online": row["id"] in manager.clients or row["id"] in {"ben", "maya"}} for row in rows]


@app.get("/api/contacts")
def list_contacts(user: dict[str, Any] = Depends(require_user)) -> list[dict[str, Any]]:
    with connect() as db:
        rows = db.execute("SELECT u.*,ua.nickname FROM contacts c JOIN users u ON u.id=c.contact_id LEFT JOIN user_aliases ua ON ua.owner_id=c.owner_id AND ua.target_id=u.id WHERE c.owner_id=? ORDER BY COALESCE(ua.nickname,u.display_name)", (user["id"],)).fetchall()
    return [{**personalized_user_dict(row, row["nickname"]), "online": row["id"] in manager.clients or row["id"] in {"ben", "maya"}} for row in rows]


@app.post("/api/contacts")
async def add_contact(payload: ContactInput, user: dict[str, Any] = Depends(require_user)) -> dict[str, Any]:
    if payload.user_id == user["id"]:
        raise HTTPException(400, "You’re already in your contacts.")
    with connect() as db:
        if not db.execute("SELECT 1 FROM users WHERE id=?", (payload.user_id,)).fetchone():
            raise HTTPException(404, "That person couldn’t be found.")
        db.execute("INSERT OR IGNORE INTO contacts (owner_id,contact_id,created_at) VALUES (?, ?, ?)", (user["id"], payload.user_id, now_iso()))
        row = db.execute("SELECT * FROM users WHERE id=?", (payload.user_id,)).fetchone()
    await manager.send_to_user(user["id"], {"type": "inbox:changed"})
    return {**user_dict(row), "online": row["id"] in manager.clients or row["id"] in {"ben", "maya"}}


@app.patch("/api/users/{target_id}/name")
async def set_private_name(target_id: str, payload: UserAliasInput, user: dict[str, Any] = Depends(require_user)) -> dict[str, Any]:
    nickname = payload.nickname.strip()
    if target_id == user["id"]:
        raise HTTPException(400, "Use your profile settings to change your own display name.")
    with connect() as db:
        target = db.execute("SELECT * FROM users WHERE id=?", (target_id,)).fetchone()
        if not target:
            raise HTTPException(404, "Person not found.")
        can_name = db.execute(
            "SELECT 1 FROM contacts WHERE owner_id=? AND contact_id=? "
            "UNION SELECT 1 FROM conversation_members mine JOIN conversation_members theirs "
            "ON theirs.conversation_id=mine.conversation_id WHERE mine.user_id=? AND theirs.user_id=? LIMIT 1",
            (user["id"], target_id, user["id"], target_id),
        ).fetchone()
        if not can_name:
            raise HTTPException(404, "Add this person to your contacts or start a conversation first.")
        if nickname:
            db.execute(
                "INSERT INTO user_aliases (owner_id,target_id,nickname,updated_at) VALUES (?,?,?,?) "
                "ON CONFLICT(owner_id,target_id) DO UPDATE SET nickname=excluded.nickname,updated_at=excluded.updated_at",
                (user["id"], target_id, nickname, now_iso()),
            )
        else:
            db.execute("DELETE FROM user_aliases WHERE owner_id=? AND target_id=?", (user["id"], target_id))
        target = db.execute("SELECT * FROM users WHERE id=?", (target_id,)).fetchone()
    await manager.send_to_user(user["id"], {"type": "inbox:changed"})
    return {**personalized_user_dict(target, nickname or None), "online": target_id in manager.clients or target_id in {"ben", "maya"}}


@app.get("/api/conversations")
def list_conversations(user: dict[str, Any] = Depends(require_user)) -> list[dict[str, Any]]:
    with connect() as db:
        rows = db.execute("SELECT c.* FROM conversations c JOIN conversation_members cm ON cm.conversation_id=c.id WHERE cm.user_id=? ORDER BY COALESCE((SELECT MAX(m.created_at) FROM messages m WHERE m.conversation_id=c.id),c.created_at) DESC", (user["id"],)).fetchall()
        return [conversation_payload(db, r, user["id"]) for r in rows]


@app.post("/api/conversations")
async def create_conversation(payload: ConversationInput, user: dict[str, Any] = Depends(require_user)) -> dict[str, Any]:
    group = bool(payload.name and payload.name.strip())
    member_ids = list(dict.fromkeys([user["id"], *([payload.user_id] if payload.user_id else []), *payload.member_ids]))
    if not group and len(member_ids) != 2:
        raise HTTPException(400, "Choose a contact to start a conversation.")
    if group and (len(member_ids) < 2 or len(member_ids) > 50):
        raise HTTPException(400, "Groups need at least one other member.")
    with connect() as db:
        if not group:
            placeholders = ",".join("?" for _ in member_ids)
            existing = db.execute(f"SELECT c.* FROM conversations c WHERE c.is_group=0 AND (SELECT COUNT(*) FROM conversation_members cm WHERE cm.conversation_id=c.id)=2 AND NOT EXISTS (SELECT 1 FROM conversation_members cm WHERE cm.conversation_id=c.id AND cm.user_id NOT IN ({placeholders})) AND EXISTS (SELECT 1 FROM conversation_members cm WHERE cm.conversation_id=c.id AND cm.user_id=?) LIMIT 1", (*member_ids, user["id"])).fetchone()
            if existing:
                return conversation_payload(db, existing, user["id"])
        for uid in member_ids:
            if not db.execute("SELECT 1 FROM users WHERE id=?", (uid,)).fetchone():
                raise HTTPException(404, "One of those members couldn’t be found.")
        cid = uuid.uuid4().hex[:16]
        ts = now_iso()
        db.execute("INSERT INTO conversations VALUES (?, ?, ?, ?, ?)", (cid, int(group), payload.name.strip() if group else "", user["id"], ts))
        for uid in member_ids:
            db.execute("INSERT INTO conversation_members VALUES (?, ?, ?, ?, ?)", (cid, uid, "admin" if uid == user["id"] and group else "member", ts, ts))
        db.commit()
        result = conversation_payload(db, db.execute("SELECT * FROM conversations WHERE id=?", (cid,)).fetchone(), user["id"])
    await manager.broadcast_conversation(cid, {"type": "inbox:changed", "conversation_id": cid})
    return result


@app.get("/api/conversations/{conversation_id}/messages")
def list_messages(conversation_id: str, before: str | None = None, limit: int = 100, user: dict[str, Any] = Depends(require_user)) -> list[dict[str, Any]]:
    with connect() as db:
        member_or_404(db, conversation_id, user["id"])
        query = "SELECT * FROM messages WHERE conversation_id=? AND (expires_at IS NULL OR expires_at>?)"
        params: list[Any] = [conversation_id, now_iso()]
        if before:
            query += " AND created_at<?"
            params.append(before)
        query += " ORDER BY created_at DESC LIMIT ?"
        params.append(max(1, min(limit, 200)))
        rows = list(reversed(db.execute(query, params).fetchall()))
        return [message_payload(db, r, user["id"]) for r in rows]


@app.post("/api/conversations/{conversation_id}/messages")
async def send_message(conversation_id: str, payload: MessageInput, user: dict[str, Any] = Depends(require_user)) -> dict[str, Any]:
    body = payload.body.strip()
    if not body:
        raise HTTPException(400, "Write a message first.")
    with connect() as db:
        member_or_404(db, conversation_id, user["id"])
        if payload.reply_to_id and not db.execute("SELECT 1 FROM messages WHERE id=? AND conversation_id=?", (payload.reply_to_id, conversation_id)).fetchone():
            raise HTTPException(404, "The message you’re replying to wasn’t found.")
        ts = now_iso()
        expires = ((datetime.now(timezone.utc) + timedelta(seconds=max(60, min(payload.disappearing_seconds, 604800)))).isoformat() if payload.disappearing_seconds else None)
        mid = uuid.uuid4().hex
        db.execute("INSERT INTO messages VALUES (?, ?, ?, ?, ?, ?, ?)", (mid, conversation_id, user["id"], body, ts, payload.reply_to_id, expires))
        db.commit()
        result = message_payload(db, db.execute("SELECT * FROM messages WHERE id=?", (mid,)).fetchone(), user["id"])
    await manager.broadcast_conversation(conversation_id, {"type": "message:new", "conversation_id": conversation_id, "message": result})
    return result


@app.post("/api/conversations/{conversation_id}/messages/media")
async def send_media_message(
    conversation_id: str,
    files: list[UploadFile] = File(...),
    body: str = Form(default=""),
    reply_to_id: str | None = Form(default=None),
    disappearing_seconds: int | None = Form(default=None),
    user: dict[str, Any] = Depends(require_user),
) -> dict[str, Any]:
    caption = body.strip()
    if len(caption) > 10000:
        raise HTTPException(422, "Keep the caption under 10,000 characters.")
    if len(files) > MAX_MESSAGE_ATTACHMENTS:
        raise HTTPException(413, f"Choose up to {MAX_MESSAGE_ATTACHMENTS} photos or videos per message.")
    if not files:
        raise HTTPException(400, "Choose a photo or video to send.")

    with connect() as db:
        member_or_404(db, conversation_id, user["id"])
        if reply_to_id and not db.execute("SELECT 1 FROM messages WHERE id=? AND conversation_id=?", (reply_to_id, conversation_id)).fetchone():
            raise HTTPException(404, "The message you’re replying to wasn’t found.")

    staged: list[dict[str, Any]] = []
    total_size = 0
    for upload in files:
        mime_type = (upload.content_type or "").split(";", 1)[0].strip().lower()
        media_details = ALLOWED_MEDIA_TYPES.get(mime_type)
        if not media_details:
            raise HTTPException(415, "Only photos and videos can be attached.")
        content = await upload.read(MAX_ATTACHMENT_BYTES + 1)
        if not content:
            raise HTTPException(400, "One of the selected files is empty.")
        if len(content) > MAX_ATTACHMENT_BYTES:
            raise HTTPException(413, "Each photo or video must be 25 MB or smaller.")
        total_size += len(content)
        if total_size > MAX_MESSAGE_ATTACHMENT_BYTES:
            raise HTTPException(413, "Keep the total attachment size under 50 MB per message.")
        original_name = re.split(r"[\\/]", upload.filename or "")[-1].strip() or ("Photo" if media_details[0] == "image" else "Video")
        storage_name = f"{uuid.uuid4().hex}{media_details[1]}"
        target = UPLOAD_DIR / storage_name
        staged.append({
            "id": uuid.uuid4().hex,
            "file_name": original_name[:180],
            "media_type": media_details[0],
            "mime_type": mime_type,
            "file_size": len(content),
            "storage_name": storage_name,
            "path": target,
            "content": content,
        })

    try:
        for item in staged:
            item["path"].write_bytes(item.pop("content"))
        with connect() as db:
            member_or_404(db, conversation_id, user["id"])
            if reply_to_id and not db.execute("SELECT 1 FROM messages WHERE id=? AND conversation_id=?", (reply_to_id, conversation_id)).fetchone():
                raise HTTPException(404, "The message you’re replying to wasn’t found.")
            ts = now_iso()
            expires = ((datetime.now(timezone.utc) + timedelta(seconds=max(60, min(disappearing_seconds, 604800)))).isoformat() if disappearing_seconds else None)
            message_id = uuid.uuid4().hex
            db.execute("INSERT INTO messages VALUES (?, ?, ?, ?, ?, ?, ?)", (message_id, conversation_id, user["id"], caption, ts, reply_to_id, expires))
            for position, item in enumerate(staged):
                db.execute(
                    "INSERT INTO message_attachments (id,message_id,file_name,media_type,mime_type,file_size,storage_name,position,created_at) VALUES (?,?,?,?,?,?,?,?,?)",
                    (item["id"], message_id, item["file_name"], item["media_type"], item["mime_type"], item["file_size"], item["storage_name"], position, ts),
                )
            db.commit()
            result = message_payload(db, db.execute("SELECT * FROM messages WHERE id=?", (message_id,)).fetchone(), user["id"])
    except Exception:
        for item in staged:
            item["path"].unlink(missing_ok=True)
        raise

    await manager.broadcast_conversation(conversation_id, {"type": "message:new", "conversation_id": conversation_id, "message": result})
    return result


@app.get("/api/attachments/{attachment_id}")
def get_attachment(attachment_id: str, user: dict[str, Any] = Depends(require_user)) -> FileResponse:
    with connect() as db:
        row = db.execute(
            "SELECT a.storage_name,a.mime_type,a.file_name FROM message_attachments a "
            "JOIN messages m ON m.id=a.message_id "
            "JOIN conversation_members cm ON cm.conversation_id=m.conversation_id "
            "WHERE a.id=? AND cm.user_id=? AND (m.expires_at IS NULL OR m.expires_at>?)",
            (attachment_id, user["id"], now_iso()),
        ).fetchone()
    if not row:
        raise HTTPException(404, "Attachment not found.")
    path = UPLOAD_DIR / row["storage_name"]
    if not path.is_file():
        raise HTTPException(404, "This attachment is no longer available.")
    return FileResponse(path, media_type=row["mime_type"], headers={"Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff"})


@app.post("/api/conversations/{conversation_id}/read")
async def mark_read(conversation_id: str, user: dict[str, Any] = Depends(require_user)) -> dict[str, Any]:
    ts = now_iso()
    with connect() as db:
        member_or_404(db, conversation_id, user["id"])
        db.execute("UPDATE conversation_members SET last_read_at=? WHERE conversation_id=? AND user_id=?", (ts, conversation_id, user["id"]))
        members = db.execute("SELECT user_id,last_read_at FROM conversation_members WHERE conversation_id=?", (conversation_id,)).fetchall()
        read_through = {}
        for sender in members:
            recipient_watermarks = [m["last_read_at"] for m in members if m["user_id"] != sender["user_id"]]
            read_through[sender["user_id"]] = min(recipient_watermarks) if recipient_watermarks else ts
    receipt = {"ok": True, "conversation_id": conversation_id, "user_id": user["id"], "read_at": ts, "read_through": read_through}
    await manager.broadcast_conversation(conversation_id, {"type": "read", **receipt})
    return receipt


@app.put("/api/messages/{message_id}/reaction")
async def toggle_reaction(message_id: str, payload: ReactionInput, user: dict[str, Any] = Depends(require_user)) -> dict[str, Any]:
    with connect() as db:
        db.execute("BEGIN IMMEDIATE")
        row = db.execute("SELECT m.* FROM messages m JOIN conversation_members cm ON cm.conversation_id=m.conversation_id WHERE m.id=? AND cm.user_id=?", (message_id, user["id"])).fetchone()
        if not row:
            raise HTTPException(404, "Message not found")
        existing = db.execute("SELECT emoji FROM reactions WHERE message_id=? AND user_id=?", (message_id, user["id"])).fetchone()
        if existing:
            db.execute("DELETE FROM reactions WHERE message_id=? AND user_id=?", (message_id, user["id"]))
        if not existing or existing["emoji"] != payload.emoji:
            db.execute("INSERT INTO reactions VALUES (?, ?, ?)", (message_id, user["id"], payload.emoji))
        db.commit()
        result = message_payload(db, db.execute("SELECT * FROM messages WHERE id=?", (message_id,)).fetchone(), user["id"])
        conversation_id = row["conversation_id"]
    await manager.broadcast_conversation(conversation_id, {"type": "message:updated", "conversation_id": conversation_id, "message": result})
    return result


@app.post("/api/conversations/{conversation_id}/members")
async def add_group_members(conversation_id: str, payload: ConversationInput, user: dict[str, Any] = Depends(require_user)) -> dict[str, Any]:
    with connect() as db:
        conversation = db.execute("SELECT * FROM conversations WHERE id=? AND is_group=1", (conversation_id,)).fetchone()
        if not conversation:
            raise HTTPException(404, "Group not found")
        me = member_or_404(db, conversation_id, user["id"])
        if me["role"] != "admin":
            raise HTTPException(403, "Only group admins can add members.")
        for uid in payload.member_ids:
            if not db.execute("SELECT 1 FROM users WHERE id=?", (uid,)).fetchone():
                raise HTTPException(404, "Member not found")
            db.execute("INSERT OR IGNORE INTO conversation_members VALUES (?, ?, 'member', ?, ?)", (conversation_id, uid, now_iso(), now_iso()))
        db.commit()
        result = conversation_payload(db, conversation, user["id"])
    await manager.broadcast_conversation(conversation_id, {"type": "inbox:changed", "conversation_id": conversation_id})
    return result


@app.patch("/api/conversations/{conversation_id}/members/{member_id}")
async def set_group_member_role(conversation_id: str, member_id: str, payload: GroupMemberRoleInput, user: dict[str, Any] = Depends(require_user)) -> dict[str, Any]:
    with connect() as db:
        db.execute("BEGIN IMMEDIATE")
        conversation = db.execute("SELECT * FROM conversations WHERE id=? AND is_group=1", (conversation_id,)).fetchone()
        if not conversation:
            raise HTTPException(404, "Group not found")
        me = member_or_404(db, conversation_id, user["id"])
        if me["role"] != "admin":
            raise HTTPException(403, "Only group admins can change member roles.")
        target = member_or_404(db, conversation_id, member_id)
        if target["role"] != payload.role:
            if target["role"] == "admin" and payload.role == "member":
                admin_count = db.execute("SELECT COUNT(*) FROM conversation_members WHERE conversation_id=? AND role='admin'", (conversation_id,)).fetchone()[0]
                if admin_count <= 1:
                    raise HTTPException(400, "Promote another member before removing the last admin.")
            db.execute("UPDATE conversation_members SET role=? WHERE conversation_id=? AND user_id=?", (payload.role, conversation_id, member_id))
            db.commit()
        result = conversation_payload(db, conversation, user["id"])
    await manager.broadcast_conversation(conversation_id, {"type": "inbox:changed", "conversation_id": conversation_id})
    return result


@app.delete("/api/conversations/{conversation_id}/members/{member_id}")
async def remove_group_member(conversation_id: str, member_id: str, user: dict[str, Any] = Depends(require_user)) -> dict[str, Any]:
    with connect() as db:
        db.execute("BEGIN IMMEDIATE")
        conversation = db.execute("SELECT * FROM conversations WHERE id=? AND is_group=1", (conversation_id,)).fetchone()
        if not conversation:
            raise HTTPException(404, "Group not found")
        me = member_or_404(db, conversation_id, user["id"])
        if me["role"] != "admin" and user["id"] != member_id:
            raise HTTPException(403, "Only admins can remove group members.")
        target = member_or_404(db, conversation_id, member_id)
        if target["role"] == "admin":
            admin_count = db.execute("SELECT COUNT(*) FROM conversation_members WHERE conversation_id=? AND role='admin'", (conversation_id,)).fetchone()[0]
            if admin_count <= 1:
                raise HTTPException(400, "Promote another member before removing the last admin.")
        db.execute("DELETE FROM conversation_members WHERE conversation_id=? AND user_id=?", (conversation_id, member_id))
        db.commit()
        result = conversation_payload(db, conversation, user["id"]) if user["id"] != member_id else {"ok": True}
    await manager.send_to_user(member_id, {"type": "conversation:removed", "conversation_id": conversation_id})
    await manager.broadcast_conversation(conversation_id, {"type": "inbox:changed", "conversation_id": conversation_id})
    return result


@app.websocket("/ws")
async def websocket_endpoint(ws: WebSocket) -> None:
    await ws.accept()
    try:
        auth_event = await asyncio.wait_for(ws.receive_json(), timeout=10)
    except (asyncio.TimeoutError, WebSocketDisconnect, RuntimeError):
        await ws.close(code=4401)
        return
    raw_token = str(auth_event.get("token", "")) if isinstance(auth_event, dict) else ""
    raw_token = raw_token or ws.cookies.get("signal_session", "")
    token_hash = hashlib.sha256(raw_token.encode("utf-8")).hexdigest() if raw_token else ""
    with connect() as db:
        cutoff = (datetime.now(timezone.utc) - timedelta(days=SESSION_DAYS)).isoformat()
        row = db.execute("SELECT user_id FROM sessions WHERE token=? AND created_at>=?", (token_hash, cutoff)).fetchone()
    if not row:
        await ws.close(code=4401)
        return
    user_id = row["user_id"]
    await manager.connect(user_id, ws, accepted=True)
    try:
        await ws.send_json({"type": "ready"})
        await manager.broadcast_presence(user_id, True)
        while True:
            event = await ws.receive_json()
            if event.get("type") == "typing":
                conversation_id = str(event.get("conversation_id", ""))
                with connect() as db:
                    member_or_404(db, conversation_id, user_id)
                await manager.broadcast_conversation(conversation_id, {"type": "typing", "conversation_id": conversation_id, "user_id": user_id, "display_name": event.get("display_name", "Someone"), "active": bool(event.get("active"))}, exclude=user_id)
    except (WebSocketDisconnect, RuntimeError):
        pass
    finally:
        await manager.disconnect(user_id, ws)
        if user_id not in manager.clients:
            await manager.broadcast_presence(user_id, False)


if __name__ == "__main__":
    import uvicorn
    uvicorn.run("main:app", host="0.0.0.0", port=int(os.getenv("PORT", "8000")), reload=True)

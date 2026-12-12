"""Signal-inspired messaging API with Gmail-delivered email verification."""

from __future__ import annotations

import asyncio
import hashlib
import hmac
import json
import logging
import os
import re
import secrets
import smtplib
import ssl
import sqlite3
import uuid
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone
from email.message import EmailMessage
from email.utils import formataddr
from pathlib import Path
from typing import Any

from fastapi import Depends, FastAPI, Header, HTTPException, Request, Response, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field


ROOT = Path(__file__).resolve().parent
DB_PATH = Path(os.getenv("SIGNAL_DB_PATH", str(ROOT / "signal.db")))
DEMO_USER_IDS = ("alice", "ben", "maya", "sam", "jules")
ALLOW_DEMO_AUTH = os.getenv("ALLOW_DEMO_AUTH", "false").lower() == "true"
SEED_DEMO_DATA = os.getenv("SEED_DEMO_DATA", "false").lower() == "true"
SESSION_DAYS = 30
OTP_TTL_MINUTES = 10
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
                id TEXT PRIMARY KEY, phone TEXT UNIQUE, email TEXT UNIQUE, password_hash TEXT,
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
            CREATE TABLE IF NOT EXISTS email_otp_challenges (
                id TEXT PRIMARY KEY, email TEXT NOT NULL, phone TEXT, code_hash TEXT, password_hash TEXT,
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
                emoji TEXT NOT NULL, PRIMARY KEY (message_id, user_id, emoji)
            );
            CREATE INDEX IF NOT EXISTS idx_messages_conversation_time ON messages(conversation_id, created_at);
            CREATE INDEX IF NOT EXISTS idx_members_user ON conversation_members(user_id);
            CREATE INDEX IF NOT EXISTS idx_email_otp_email_created ON email_otp_challenges(email, created_at);
            """
        )
        challenge_columns = {row["name"] for row in db.execute("PRAGMA table_info(email_otp_challenges)").fetchall()}
        if "phone" not in challenge_columns:
            db.execute("ALTER TABLE email_otp_challenges ADD COLUMN phone TEXT")
        if "password_hash" not in challenge_columns:
            db.execute("ALTER TABLE email_otp_challenges ADD COLUMN password_hash TEXT")
        if db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='otp_challenges'").fetchone():
            db.execute("DROP TABLE otp_challenges")
        migrate_users_for_email(db)
        if SEED_DEMO_DATA and db.execute("SELECT COUNT(*) FROM users").fetchone()[0] == 0:
            seed_db(db)


def migrate_users_for_email(db: sqlite3.Connection) -> None:
    """Add account credentials while retaining user IDs and chat relationships."""
    info = db.execute("PRAGMA table_info(users)").fetchall()
    columns = {row["name"]: row for row in info}
    if "email" in columns and "password_hash" in columns and columns["phone"]["notnull"] == 0:
        return

    db.commit()
    db.execute("PRAGMA foreign_keys=OFF")
    try:
        db.execute("BEGIN IMMEDIATE")
        db.execute(
            "CREATE TABLE users_email_migration ("
            "id TEXT PRIMARY KEY, phone TEXT UNIQUE, email TEXT UNIQUE, password_hash TEXT, username TEXT UNIQUE NOT NULL, "
            "display_name TEXT NOT NULL, avatar TEXT NOT NULL DEFAULT '', about TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL)"
        )
        email_expr = "email" if "email" in columns else "NULL"
        password_expr = "password_hash" if "password_hash" in columns else "NULL"
        db.execute(
            "INSERT INTO users_email_migration (id,phone,email,password_hash,username,display_name,avatar,about,created_at) "
            f"SELECT id,phone,{email_expr},{password_expr},username,display_name,avatar,about,created_at FROM users"
        )
        db.execute("DROP TABLE users")
        db.execute("ALTER TABLE users_email_migration RENAME TO users")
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
    ]
    for pid, phone, username, display, avatar, about in people:
        db.execute("INSERT INTO users (id,phone,email,password_hash,username,display_name,avatar,about,created_at) VALUES (?, ?, NULL, NULL, ?, ?, ?, ?, ?)", (pid, phone, username, display, avatar, about, stamp.isoformat()))
    all_user_ids = [p[0] for p in people]
    for contact in all_user_ids[1:]:
        db.execute("INSERT INTO contacts VALUES ('alice', ?, ?)", (contact, stamp.isoformat()))

    conversations = [
        ("dm-ben", 0, "", "alice", ["alice", "ben"], "ben"),
        ("dm-maya", 0, "", "alice", ["alice", "maya"], "maya"),
        ("dm-jules", 0, "", "alice", ["alice", "jules"], "jules"),
        ("group-weekend", 1, "Weekend plans", "alice", ["alice", "ben", "maya", "jules"], "maya"),
        ("group-design", 1, "Design team", "alice", ["alice", "ben", "sam"], "ben"),
    ]
    for cid, is_group, name, creator, members, _ in conversations:
        db.execute("INSERT INTO conversations VALUES (?, ?, ?, ?, ?)", (cid, is_group, name, creator, stamp.isoformat()))
        for member in members:
            role = "admin" if is_group and member == creator else "member"
            read_at = stamp - timedelta(hours=1) if member == "alice" and cid in {"dm-maya", "group-weekend"} else stamp
            db.execute("INSERT INTO conversation_members VALUES (?, ?, ?, ?, ?)", (cid, member, role, stamp.isoformat(), read_at.isoformat()))

    seed_messages = [
        ("dm-ben", "ben", "Hey! Are we still on for coffee tomorrow?", 19),
        ("dm-ben", "alice", "Absolutely ☕ I found a little place near the park.", 18),
        ("dm-ben", "ben", "That sounds perfect. Send me the name?", 3),
        ("dm-maya", "maya", "The photos from Saturday turned out so good 🌿", 116),
        ("dm-maya", "alice", "I just saw them! That light was unreal.", 114),
        ("dm-maya", "maya", "I’ll share the album with you tonight ✨", 12),
        ("dm-jules", "alice", "Hope the move went smoothly!", 2880),
        ("dm-jules", "jules", "All settled in. Boxes are almost gone 😅", 1510),
        ("group-weekend", "maya", "Saturday at the farmers market? 🥑", 22),
        ("group-weekend", "jules", "I’m in! Let’s get there before the good bread is gone.", 20),
        ("group-weekend", "ben", "Count me in 🥖", 14),
        ("group-design", "ben", "Sharing the new mockups here shortly.", 235),
        ("group-design", "sam", "Can’t wait to see them!", 230),
        ("group-design", "alice", "The new direction is feeling really good.", 96),
    ]
    for index, (cid, sender, body, minutes_ago) in enumerate(seed_messages):
        ts = (stamp - timedelta(minutes=minutes_ago)).isoformat()
        db.execute("INSERT INTO messages VALUES (?, ?, ?, ?, ?, NULL, NULL)", (f"seed-{index}", cid, sender, body, ts))
    db.commit()


class OtpSendInput(BaseModel):
    email: str | None = None
    phone: str | None = None
    identifier: str | None = None
    password: str | None = None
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


class MessageInput(BaseModel):
    body: str = Field(min_length=1, max_length=10000)
    reply_to_id: str | None = None
    disappearing_seconds: int | None = None


class ProfileInput(BaseModel):
    model_config = {"extra": "forbid"}
    display_name: str = Field(min_length=1, max_length=60)
    about: str = Field(default="", max_length=140)
    avatar: str | None = Field(default=None, max_length=20)


class PasswordChangeInput(BaseModel):
    current_password: str = Field(min_length=1, max_length=128)
    new_password: str = Field(min_length=8, max_length=128)


class ReactionInput(BaseModel):
    emoji: str = Field(min_length=1, max_length=16)


class ConnectionManager:
    def __init__(self) -> None:
        self.clients: dict[str, set[WebSocket]] = {}
        self.lock = asyncio.Lock()

    async def connect(self, user_id: str, ws: WebSocket) -> None:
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
    return {"id": row["id"], "phone": row["phone"], "email": row["email"], "username": row["username"], "display_name": row["display_name"], "avatar": row["avatar"], "about": row["about"]}


def personalized_user_dict(row: sqlite3.Row, nickname: str | None = None) -> dict[str, Any]:
    person = user_dict(row)
    person["nickname"] = nickname
    person["account_display_name"] = person["display_name"]
    if nickname:
        person["display_name"] = nickname
    return person


def duplicate_registration_fields(db: sqlite3.Connection, email: str, phone: str, username: str) -> list[str]:
    rows = db.execute("SELECT email,phone,username FROM users WHERE email=? OR phone=? OR username=?", (email, phone, username)).fetchall()
    conflicts: set[str] = set()
    for row in rows:
        if row["email"] == email:
            conflicts.add("email address")
        if row["phone"] == phone:
            conflicts.add("phone number")
        if row["username"] == username:
            conflicts.add("username")
    return [field for field in ("email address", "phone number", "username") if field in conflicts]


def duplicate_registration_message(fields: list[str]) -> str:
    if len(fields) == 1:
        return f"That {fields[0]} is already registered. Choose a different one or sign in."
    return f"These are already registered: {', '.join(fields)}. Choose different details or sign in."


def require_user(request: Request, authorization: str | None = Header(default=None)) -> dict[str, Any]:
    raw_token = request.cookies.get("signal_session") or (authorization.removeprefix("Bearer ") if authorization else "")
    if not raw_token:
        raise HTTPException(401, "Please sign in")
    token_hash = hashlib.sha256(raw_token.encode("utf-8")).hexdigest()
    cutoff = (datetime.now(timezone.utc) - timedelta(days=SESSION_DAYS)).isoformat()
    with connect() as db:
        row = db.execute("SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=? AND s.created_at>=?", (token_hash, cutoff)).fetchone()
    if not row:
        raise HTTPException(401, "Session expired")
    if not ALLOW_DEMO_AUTH and row["id"] in DEMO_USER_IDS:
        raise HTTPException(401, "Demo accounts are disabled. Sign in with your phone number or email.")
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
        httponly=True, secure=os.getenv("COOKIE_SECURE", "false").lower() == "true",
        samesite="lax", path="/",
    )


def normalize_email(email: str) -> str:
    value = email.strip().lower()
    if len(value) > 254 or not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", value):
        raise HTTPException(422, "Enter a valid email address.")
    return value


def normalize_phone(phone: str) -> str:
    value = re.sub(r"[\s()-]", "", phone.strip())
    if not re.fullmatch(r"\+[1-9]\d{7,14}", value):
        raise HTTPException(422, "Enter a valid phone number with country code, such as +14155550101.")
    if value.startswith("+91") and len(value) != 13:
        raise HTTPException(422, "Enter the 10-digit phone number after the +91 country code.")
    return value


def hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    n, r, p = 1 << 14, 8, 1
    digest = hashlib.scrypt(password.encode("utf-8"), salt=salt, n=n, r=r, p=p, dklen=32, maxmem=64 * 1024 * 1024)
    return f"scrypt${n}${r}${p}${salt.hex()}${digest.hex()}"


def verify_password(password: str, encoded: str) -> bool:
    try:
        algorithm, n, r, p, salt_hex, digest_hex = encoded.split("$")
        if algorithm != "scrypt":
            return False
        expected = bytes.fromhex(digest_hex)
        actual = hashlib.scrypt(
            password.encode("utf-8"), salt=bytes.fromhex(salt_hex),
            n=int(n), r=int(r), p=int(p), dklen=len(expected), maxmem=64 * 1024 * 1024,
        )
        return hmac.compare_digest(actual, expected)
    except (ValueError, TypeError):
        return False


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


def gmail_credentials() -> tuple[str, str]:
    username = os.getenv("GMAIL_USERNAME", "").strip().lower()
    app_password = re.sub(r"\s+", "", os.getenv("GMAIL_APP_PASSWORD", ""))
    if not username or not app_password:
        raise HTTPException(503, "Email verification is not configured. Set GMAIL_USERNAME and GMAIL_APP_PASSWORD in your local .env file and restart Docker.")
    return username, app_password


def email_code_hash(challenge_id: str, code: str, app_password: str) -> str:
    message = f"{challenge_id}:{code}".encode("utf-8")
    return hmac.new(app_password.encode("utf-8"), message, hashlib.sha256).hexdigest()


def deliver_email_code(email: str, code: str) -> None:
    username, app_password = gmail_credentials()
    message = EmailMessage()
    message["Subject"] = "Your Signal Clone verification code"
    message["From"] = formataddr(("Signal Clone", username))
    message["To"] = email
    message.set_content(
        f"Your verification code is {code}.\n\n"
        f"It expires in {OTP_TTL_MINUTES} minutes. If you did not request this code, you can ignore this email."
    )
    try:
        with smtplib.SMTP("smtp.gmail.com", 587, timeout=20) as server:
            server.ehlo()
            server.starttls(context=ssl.create_default_context())
            server.ehlo()
            server.login(username, app_password)
            server.send_message(message)
    except Exception as exc:
        logger.warning("Gmail SMTP delivery failed (%s)", type(exc).__name__)
        raise HTTPException(502, "We couldn’t deliver a verification email. Check the destination address and try again. If the issue continues, check the email sender settings.") from exc


def member_or_404(db: sqlite3.Connection, conversation_id: str, user_id: str) -> sqlite3.Row:
    row = db.execute("SELECT * FROM conversation_members WHERE conversation_id=? AND user_id=?", (conversation_id, user_id)).fetchone()
    if not row:
        raise HTTPException(404, "Conversation not found")
    return row


def conversation_payload(db: sqlite3.Connection, conversation: sqlite3.Row, user_id: str) -> dict[str, Any]:
    members = db.execute("SELECT u.*,cm.role,ua.nickname FROM conversation_members cm JOIN users u ON u.id=cm.user_id LEFT JOIN user_aliases ua ON ua.owner_id=? AND ua.target_id=u.id WHERE cm.conversation_id=? ORDER BY COALESCE(ua.nickname,u.display_name)", (user_id, conversation["id"])).fetchall()
    last = db.execute("SELECT m.*,COALESCE(ua.nickname,u.display_name) AS sender_name FROM messages m JOIN users u ON u.id=m.sender_id LEFT JOIN user_aliases ua ON ua.owner_id=? AND ua.target_id=u.id WHERE m.conversation_id=? ORDER BY m.created_at DESC LIMIT 1", (user_id, conversation["id"])).fetchone()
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
        "last_message": ({"id": last["id"], "body": last["body"], "sender_id": last["sender_id"], "sender_name": last["sender_name"], "created_at": last["created_at"]} if last else None),
        "unread_count": unread, "last_read_at": mine["last_read_at"] if mine else None,
        "created_at": conversation["created_at"],
    }


def message_payload(db: sqlite3.Connection, row: sqlite3.Row, current_id: str) -> dict[str, Any]:
    sender = db.execute("SELECT u.display_name,u.avatar,ua.nickname FROM users u LEFT JOIN user_aliases ua ON ua.owner_id=? AND ua.target_id=u.id WHERE u.id=?", (current_id, row["sender_id"])).fetchone()
    reaction_rows = db.execute("SELECT emoji,user_id FROM reactions WHERE message_id=?", (row["id"],)).fetchall()
    status = "sent"
    if row["sender_id"] == current_id:
        recipients = db.execute("SELECT last_read_at FROM conversation_members WHERE conversation_id=? AND user_id!=?", (row["conversation_id"], current_id)).fetchall()
        if recipients and all(item["last_read_at"] >= row["created_at"] for item in recipients):
            status = "read"
        elif any(item["user_id"] in manager.clients for item in db.execute("SELECT user_id FROM conversation_members WHERE conversation_id=? AND user_id!=?", (row["conversation_id"], current_id))):
            status = "delivered"
    return {"id": row["id"], "conversation_id": row["conversation_id"], "sender_id": row["sender_id"], "sender_name": sender["nickname"] or sender["display_name"], "sender_avatar": sender["avatar"], "body": row["body"], "created_at": row["created_at"], "reply_to_id": row["reply_to_id"], "expires_at": row["expires_at"], "status": status, "reactions": [{"emoji": r["emoji"], "user_id": r["user_id"]} for r in reaction_rows]}


@asynccontextmanager
async def lifespan(_: FastAPI):
    init_db()
    yield


app = FastAPI(title="Signal Clone API", version="1.0.0", lifespan=lifespan)
app.add_middleware(CORSMiddleware, allow_origins=[o.strip() for o in os.getenv("CORS_ORIGINS", "http://localhost:3000,http://127.0.0.1:3000,http://localhost:3001,http://127.0.0.1:3001").split(",")], allow_credentials=True, allow_methods=["*"], allow_headers=["*"])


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
        return {"user": user_dict(db.execute("SELECT * FROM users WHERE id='alice'").fetchone())}


@app.post("/api/auth/otp/send")
async def send_otp(payload: OtpSendInput) -> dict[str, Any]:
    if payload.intent not in {"register", "login"}:
        raise HTTPException(422, "Choose sign-up or sign-in.")
    gmail_credentials()
    phone: str | None = None
    email: str
    password_hash: str | None = None
    display_name = (payload.display_name or "").strip()
    username = (payload.username or "").strip().lstrip("@").lower()

    if payload.intent == "register":
        email = normalize_email(payload.email or "")
        phone = normalize_phone(payload.phone or "")
        password = payload.password or ""
        if len(display_name) < 2 or not re.fullmatch(r"[a-z0-9_]{3,32}", username):
            raise HTTPException(422, "Add a name and a username using 3–32 letters, numbers, or underscores.")
        if len(password) < 8 or len(password) > 128:
            raise HTTPException(422, "Choose a password between 8 and 128 characters.")
        with connect() as db:
            conflicts = duplicate_registration_fields(db, email, phone, username)
        if conflicts:
            raise HTTPException(409, duplicate_registration_message(conflicts))
        password_hash = await asyncio.to_thread(hash_password, password)
    else:
        identifier = (payload.identifier or "").strip()
        password = payload.password or ""
        if not password or len(password) > 128:
            raise HTTPException(401, "Phone/email or password is incorrect.")
        if "@" in identifier:
            email = normalize_email(identifier)
            lookup_column, lookup_value = "email", email
        else:
            phone = normalize_phone(identifier)
            lookup_column, lookup_value = "phone", phone
        if login_blocked(lookup_value):
            raise HTTPException(429, "Too many sign-in attempts. Try again in 15 minutes.")
        with connect() as db:
            account = db.execute(f"SELECT * FROM users WHERE {lookup_column}=?", (lookup_value,)).fetchone()
            account = dict(account) if account else None
        if not account or not account.get("email"):
            record_login_failure(lookup_value)
            raise HTTPException(401, "Phone/email or password is incorrect.")
        stored_password_hash = account.get("password_hash")
        if stored_password_hash:
            password_ok = await asyncio.to_thread(verify_password, password, stored_password_hash)
            if not password_ok:
                record_login_failure(lookup_value)
                raise HTTPException(401, "Phone/email or password is incorrect.")
        else:
            # Older email-verified accounts set a password after proving mailbox access once.
            password_hash = await asyncio.to_thread(hash_password, password)
        clear_login_failures(lookup_value)
        email = account["email"]
        phone = account["phone"]
        display_name = account["display_name"]
        username = account["username"]

    current = datetime.now(timezone.utc)
    one_hour_ago = (current - timedelta(hours=1)).isoformat()
    resend_after = (current - timedelta(seconds=30)).isoformat()
    with connect() as db:
        db.execute("DELETE FROM email_otp_challenges WHERE created_at<?", ((current - timedelta(days=1)).isoformat(),))
        recent = db.execute("SELECT COUNT(*) AS count, MAX(created_at) AS latest FROM email_otp_challenges WHERE email=? AND created_at>=?", (email, one_hour_ago)).fetchone()
        if recent["latest"] and recent["latest"] > resend_after:
            raise HTTPException(429, "Wait 30 seconds before requesting another code.")
        if recent["count"] >= 5:
            raise HTTPException(429, "Too many code requests. Try again in an hour.")
        challenge_id = uuid.uuid4().hex
        code = f"{secrets.randbelow(1_000_000):06d}"
        _, app_password = gmail_credentials()
        code_hash = email_code_hash(challenge_id, code, app_password)
        db.execute(
            "INSERT INTO email_otp_challenges (id,email,phone,code_hash,password_hash,intent,display_name,username,eligible,status,attempts,created_at,expires_at,consumed_at) VALUES (?,?,?,?,?,?,?,?,1,'sending',0,?,?,NULL)",
            (challenge_id, email, phone, code_hash, password_hash, payload.intent, display_name, username, current.isoformat(), (current + timedelta(minutes=OTP_TTL_MINUTES)).isoformat()),
        )
        db.commit()

    try:
        await asyncio.to_thread(deliver_email_code, email, code)
    except HTTPException:
        with connect() as db:
            db.execute("UPDATE email_otp_challenges SET status='failed' WHERE id=?", (challenge_id,))
        raise
    with connect() as db:
        db.execute("UPDATE email_otp_challenges SET status='pending' WHERE id=?", (challenge_id,))
    local, domain = email.split("@", 1)
    delivery_hint = f"{local[0]}***@{domain}" if local else email
    return {"challenge_id": challenge_id, "expires_in_seconds": OTP_TTL_MINUTES * 60, "resend_in_seconds": 30, "delivery_hint": delivery_hint, "message": f"A verification code was sent to {delivery_hint}."}


@app.post("/api/auth/otp/verify")
async def verify_otp(payload: OtpVerifyInput, response: Response) -> dict[str, Any]:
    code = payload.code.strip()
    if not re.fullmatch(r"\d{6}", code):
        raise HTTPException(422, "Enter the six-digit code from your email.")
    _, app_password = gmail_credentials()
    rejection: tuple[int, str] | None = None
    with connect() as db:
        challenge = db.execute("SELECT * FROM email_otp_challenges WHERE id=?", (payload.challenge_id,)).fetchone()
        if not challenge or challenge["status"] != "pending" or challenge["consumed_at"]:
            rejection = (400, "That code is invalid or expired. Request a new one.")
        elif challenge["expires_at"] <= now_iso():
            db.execute("UPDATE email_otp_challenges SET status='expired' WHERE id=?", (payload.challenge_id,))
            rejection = (400, "That code expired. Request a new one.")
        elif challenge["attempts"] >= 5:
            db.execute("UPDATE email_otp_challenges SET status='failed' WHERE id=?", (payload.challenge_id,))
            rejection = (429, "Too many incorrect codes. Request a new one.")
        elif not challenge["eligible"]:
            db.execute("UPDATE email_otp_challenges SET attempts=attempts+1 WHERE id=?", (payload.challenge_id,))
            rejection = (400, "We couldn’t verify this email. Check it or switch between sign-in and sign-up.")
        else:
            cursor = db.execute("UPDATE email_otp_challenges SET status='checking', attempts=attempts+1 WHERE id=? AND status='pending'", (payload.challenge_id,))
            if cursor.rowcount != 1:
                rejection = (400, "That code is already being checked. Try again in a moment.")
        db.commit()
    if rejection:
        raise HTTPException(rejection[0], rejection[1])
    if not challenge:
        raise HTTPException(400, "That code is invalid or expired. Request a new one.")

    approved = bool(challenge["code_hash"]) and hmac.compare_digest(
        challenge["code_hash"], email_code_hash(payload.challenge_id, code, app_password)
    )
    if not approved:
        with connect() as db:
            db.execute("UPDATE email_otp_challenges SET status=CASE WHEN attempts>=5 THEN 'failed' ELSE 'pending' END WHERE id=? AND status='checking'", (payload.challenge_id,))
        raise HTTPException(400, "That code is incorrect or expired. Check the email and try again.")

    user_id: str | None = None
    post_verification_error: tuple[int, str] | None = None
    with connect() as db:
        if challenge["intent"] == "register":
            conflicts = duplicate_registration_fields(db, challenge["email"], challenge["phone"], challenge["username"])
            if conflicts:
                db.execute("UPDATE email_otp_challenges SET status='consumed',consumed_at=? WHERE id=?", (now_iso(), payload.challenge_id))
                post_verification_error = (409, duplicate_registration_message(conflicts))
            else:
                user_id = uuid.uuid4().hex[:16]
                db.execute("INSERT INTO users (id,phone,email,password_hash,username,display_name,avatar,about,created_at) VALUES (?,?,?,?,?,?,?,?,?)", (user_id, challenge["phone"], challenge["email"], challenge["password_hash"], challenge["username"], challenge["display_name"], "✳", "", now_iso()))
        else:
            row = db.execute("SELECT id,password_hash FROM users WHERE email=?", (challenge["email"],)).fetchone()
            if not row:
                db.execute("UPDATE email_otp_challenges SET status='consumed',consumed_at=? WHERE id=?", (now_iso(), payload.challenge_id))
                post_verification_error = (400, "We couldn’t sign in with that email. Create an account to get started.")
            else:
                user_id = row["id"]
                if not row["password_hash"] and challenge["password_hash"]:
                    db.execute("UPDATE users SET password_hash=? WHERE id=?", (challenge["password_hash"], user_id))
        db.execute("UPDATE email_otp_challenges SET status='consumed',consumed_at=?,code_hash=NULL,password_hash=NULL WHERE id=?", (now_iso(), payload.challenge_id))
        db.commit()

    if post_verification_error:
        raise HTTPException(post_verification_error[0], post_verification_error[1])
    if not user_id:
        raise HTTPException(500, "Couldn’t finish creating your account. Please try again.")

    session = new_session(user_id)
    set_session_cookie(response, session["token"])
    with connect() as db:
        return {"user": user_dict(db.execute("SELECT * FROM users WHERE id=?", (user_id,)).fetchone())}


@app.post("/api/auth/logout")
def logout(request: Request, response: Response, user: dict[str, Any] = Depends(require_user), authorization: str | None = Header(default=None)) -> dict[str, bool]:
    raw_token = request.cookies.get("signal_session") or (authorization.removeprefix("Bearer ") if authorization else "")
    token_hash = hashlib.sha256(raw_token.encode("utf-8")).hexdigest() if raw_token else ""
    with connect() as db:
        db.execute("DELETE FROM sessions WHERE token=?", (token_hash,))
    response.delete_cookie("signal_session", path="/", httponly=True, secure=os.getenv("COOKIE_SECURE", "false").lower() == "true", samesite="lax")
    return {"ok": True}


@app.get("/api/me")
def get_me(user: dict[str, Any] = Depends(require_user)) -> dict[str, Any]:
    return {**user, "online": True}


@app.patch("/api/me")
def update_me(payload: ProfileInput, user: dict[str, Any] = Depends(require_user)) -> dict[str, Any]:
    display_name = payload.display_name.strip()
    if not display_name:
        raise HTTPException(422, "Display name cannot be blank.")
    with connect() as db:
        if payload.avatar is None:
            db.execute("UPDATE users SET display_name=?, about=? WHERE id=?", (display_name, payload.about.strip(), user["id"]))
        else:
            db.execute("UPDATE users SET display_name=?, about=?, avatar=? WHERE id=?", (display_name, payload.about.strip(), payload.avatar, user["id"]))
        row = db.execute("SELECT * FROM users WHERE id=?", (user["id"],)).fetchone()
    return user_dict(row)


@app.post("/api/me/password")
async def change_password(payload: PasswordChangeInput, user: dict[str, Any] = Depends(require_user)) -> dict[str, bool]:
    with connect() as db:
        row = db.execute("SELECT password_hash FROM users WHERE id=?", (user["id"],)).fetchone()
        if not row or not row["password_hash"]:
            raise HTTPException(400, "This account needs a password reset before its password can be changed.")
        password_hash = row["password_hash"]
    if not await asyncio.to_thread(verify_password, payload.current_password, password_hash):
        raise HTTPException(400, "Current password is incorrect.")
    updated_hash = await asyncio.to_thread(hash_password, payload.new_password)
    with connect() as db:
        db.execute("UPDATE users SET password_hash=? WHERE id=?", (updated_hash, user["id"]))
    return {"ok": True}


@app.get("/api/users/search")
def search_users(q: str, user: dict[str, Any] = Depends(require_user)) -> list[dict[str, Any]]:
    q = q.strip().lstrip("@")
    if len(q) < 2:
        return []
    with connect() as db:
        phone_query = re.sub(r"[\s()-]", "", q)
        if ALLOW_DEMO_AUTH:
            rows = db.execute("SELECT * FROM users WHERE id!=? AND (display_name LIKE ? OR username LIKE ? OR email LIKE ? OR phone LIKE ?) ORDER BY display_name LIMIT 12", (user["id"], f"%{q}%", f"%{q.lower()}%", f"%{q.lower()}%", f"%{phone_query}%")).fetchall()
        else:
            rows = db.execute("SELECT * FROM users WHERE id!=? AND id NOT IN (?,?,?,?,?) AND (display_name LIKE ? OR username LIKE ? OR email LIKE ? OR phone LIKE ?) ORDER BY display_name LIMIT 12", (user["id"], *DEMO_USER_IDS, f"%{q}%", f"%{q.lower()}%", f"%{q.lower()}%", f"%{phone_query}%")).fetchall()
        contacts = {r[0] for r in db.execute("SELECT contact_id FROM contacts WHERE owner_id=?", (user["id"],))}
        aliases = {r["target_id"]: r["nickname"] for r in db.execute("SELECT target_id,nickname FROM user_aliases WHERE owner_id=?", (user["id"],))}
    return [{**personalized_user_dict(row, aliases.get(row["id"])), "is_contact": row["id"] in contacts, "online": row["id"] in manager.clients or row["id"] in {"ben", "maya"}} for row in rows]


@app.get("/api/contacts")
def list_contacts(user: dict[str, Any] = Depends(require_user)) -> list[dict[str, Any]]:
    with connect() as db:
        rows = db.execute("SELECT u.*,ua.nickname FROM contacts c JOIN users u ON u.id=c.contact_id LEFT JOIN user_aliases ua ON ua.owner_id=c.owner_id AND ua.target_id=u.id WHERE c.owner_id=? ORDER BY COALESCE(ua.nickname,u.display_name)", (user["id"],)).fetchall()
    return [{**personalized_user_dict(row, row["nickname"]), "online": row["id"] in manager.clients or row["id"] in {"ben", "maya"}} for row in rows]


@app.post("/api/contacts")
def add_contact(payload: ContactInput, user: dict[str, Any] = Depends(require_user)) -> dict[str, Any]:
    if payload.user_id == user["id"]:
        raise HTTPException(400, "You’re already in your contacts.")
    if not ALLOW_DEMO_AUTH and payload.user_id in DEMO_USER_IDS:
        raise HTTPException(404, "That person couldn’t be found.")
    with connect() as db:
        if not db.execute("SELECT 1 FROM users WHERE id=?", (payload.user_id,)).fetchone():
            raise HTTPException(404, "That person couldn’t be found.")
        db.execute("INSERT OR IGNORE INTO contacts (owner_id,contact_id,created_at) VALUES (?, ?, ?)", (user["id"], payload.user_id, now_iso()))
        row = db.execute("SELECT * FROM users WHERE id=?", (payload.user_id,)).fetchone()
    return {**user_dict(row), "online": row["id"] in manager.clients or row["id"] in {"ben", "maya"}}


@app.patch("/api/users/{target_id}/name")
def set_private_name(target_id: str, payload: UserAliasInput, user: dict[str, Any] = Depends(require_user)) -> dict[str, Any]:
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
    return {**personalized_user_dict(target, nickname or None), "online": target_id in manager.clients or target_id in {"ben", "maya"}}


@app.get("/api/conversations")
def list_conversations(user: dict[str, Any] = Depends(require_user)) -> list[dict[str, Any]]:
    with connect() as db:
        rows = db.execute("SELECT c.* FROM conversations c JOIN conversation_members cm ON cm.conversation_id=c.id WHERE cm.user_id=? ORDER BY COALESCE((SELECT MAX(m.created_at) FROM messages m WHERE m.conversation_id=c.id),c.created_at) DESC", (user["id"],)).fetchall()
        return [conversation_payload(db, r, user["id"]) for r in rows]


@app.post("/api/conversations")
def create_conversation(payload: ConversationInput, user: dict[str, Any] = Depends(require_user)) -> dict[str, Any]:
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
            if not ALLOW_DEMO_AUTH and uid in DEMO_USER_IDS:
                raise HTTPException(404, "One of those members couldn’t be found.")
            if not db.execute("SELECT 1 FROM users WHERE id=?", (uid,)).fetchone():
                raise HTTPException(404, "One of those members couldn’t be found.")
        cid = uuid.uuid4().hex[:16]
        ts = now_iso()
        db.execute("INSERT INTO conversations VALUES (?, ?, ?, ?, ?)", (cid, int(group), payload.name.strip() if group else "", user["id"], ts))
        for uid in member_ids:
            db.execute("INSERT INTO conversation_members VALUES (?, ?, ?, ?, ?)", (cid, uid, "admin" if uid == user["id"] and group else "member", ts, ts))
        db.commit()
        return conversation_payload(db, db.execute("SELECT * FROM conversations WHERE id=?", (cid,)).fetchone(), user["id"])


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
        expires = (datetime.now(timezone.utc) + timedelta(seconds=max(60, min(payload.disappearing_seconds, 604800))).isoformat() if payload.disappearing_seconds else None)
        mid = uuid.uuid4().hex
        db.execute("INSERT INTO messages VALUES (?, ?, ?, ?, ?, ?, ?)", (mid, conversation_id, user["id"], body, ts, payload.reply_to_id, expires))
        db.commit()
        result = message_payload(db, db.execute("SELECT * FROM messages WHERE id=?", (mid,)).fetchone(), user["id"])
    await manager.broadcast_conversation(conversation_id, {"type": "message:new", "conversation_id": conversation_id, "message": result}, exclude=user["id"])
    return result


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
    await manager.broadcast_conversation(conversation_id, {"type": "read", **receipt}, exclude=user["id"])
    return receipt


@app.put("/api/messages/{message_id}/reaction")
def toggle_reaction(message_id: str, payload: ReactionInput, user: dict[str, Any] = Depends(require_user)) -> dict[str, Any]:
    with connect() as db:
        row = db.execute("SELECT m.* FROM messages m JOIN conversation_members cm ON cm.conversation_id=m.conversation_id WHERE m.id=? AND cm.user_id=?", (message_id, user["id"])).fetchone()
        if not row:
            raise HTTPException(404, "Message not found")
        existing = db.execute("SELECT 1 FROM reactions WHERE message_id=? AND user_id=? AND emoji=?", (message_id, user["id"], payload.emoji)).fetchone()
        if existing:
            db.execute("DELETE FROM reactions WHERE message_id=? AND user_id=? AND emoji=?", (message_id, user["id"], payload.emoji))
        else:
            db.execute("INSERT INTO reactions VALUES (?, ?, ?)", (message_id, user["id"], payload.emoji))
        db.commit()
        result = message_payload(db, db.execute("SELECT * FROM messages WHERE id=?", (message_id,)).fetchone(), user["id"])
    return result


@app.post("/api/conversations/{conversation_id}/members")
def add_group_members(conversation_id: str, payload: ConversationInput, user: dict[str, Any] = Depends(require_user)) -> dict[str, Any]:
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
        return conversation_payload(db, conversation, user["id"])


@app.delete("/api/conversations/{conversation_id}/members/{member_id}")
def remove_group_member(conversation_id: str, member_id: str, user: dict[str, Any] = Depends(require_user)) -> dict[str, Any]:
    with connect() as db:
        conversation = db.execute("SELECT * FROM conversations WHERE id=? AND is_group=1", (conversation_id,)).fetchone()
        if not conversation:
            raise HTTPException(404, "Group not found")
        me = member_or_404(db, conversation_id, user["id"])
        if me["role"] != "admin" and user["id"] != member_id:
            raise HTTPException(403, "Only admins can remove group members.")
        member_or_404(db, conversation_id, member_id)
        db.execute("DELETE FROM conversation_members WHERE conversation_id=? AND user_id=?", (conversation_id, member_id))
        db.commit()
        return conversation_payload(db, conversation, user["id"]) if user["id"] != member_id else {"ok": True}


@app.websocket("/ws")
async def websocket_endpoint(ws: WebSocket) -> None:
    raw_token = ws.cookies.get("signal_session", "")
    token_hash = hashlib.sha256(raw_token.encode("utf-8")).hexdigest() if raw_token else ""
    with connect() as db:
        cutoff = (datetime.now(timezone.utc) - timedelta(days=SESSION_DAYS)).isoformat()
        row = db.execute("SELECT user_id FROM sessions WHERE token=? AND created_at>=?", (token_hash, cutoff)).fetchone()
    if not row:
        await ws.close(code=4401)
        return
    user_id = row["user_id"]
    if not ALLOW_DEMO_AUTH and user_id in DEMO_USER_IDS:
        await ws.close(code=4401)
        return
    await manager.connect(user_id, ws)
    try:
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

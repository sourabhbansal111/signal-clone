"""Signal-inspired messaging API. OTP and encryption are intentionally mocked."""

from __future__ import annotations

import asyncio
import json
import os
import sqlite3
import uuid
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from fastapi import Depends, FastAPI, Header, HTTPException, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field


ROOT = Path(__file__).resolve().parent
DB_PATH = Path(os.getenv("SIGNAL_DB_PATH", str(ROOT / "signal.db")))
OTP = "000000"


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
                id TEXT PRIMARY KEY, phone TEXT UNIQUE NOT NULL, username TEXT UNIQUE NOT NULL,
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
            CREATE TABLE IF NOT EXISTS sessions (
                token TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                created_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS reactions (
                message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
                user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                emoji TEXT NOT NULL, PRIMARY KEY (message_id, user_id, emoji)
            );
            CREATE INDEX IF NOT EXISTS idx_messages_conversation_time ON messages(conversation_id, created_at);
            CREATE INDEX IF NOT EXISTS idx_members_user ON conversation_members(user_id);
            """
        )
        if db.execute("SELECT COUNT(*) FROM users").fetchone()[0] == 0:
            seed_db(db)


def seed_db(db: sqlite3.Connection) -> None:
    stamp = datetime.now(timezone.utc)
    people = [
        ("alice", "+1 (415) 555-0101", "alice", "Alex Morgan", "AM", "Available"),
        ("ben", "+1 (415) 555-0102", "benji", "Ben Carter", "BC", "At the studio"),
        ("maya", "+1 (415) 555-0103", "mayachen", "Maya Chen", "MC", "🌿 taking it slow"),
        ("sam", "+1 (415) 555-0104", "samrivera", "Sam Rivera", "SR", ""),
        ("jules", "+1 (415) 555-0105", "julespark", "Jules Park", "JP", "On my way"),
    ]
    for pid, phone, username, display, avatar, about in people:
        db.execute("INSERT INTO users VALUES (?, ?, ?, ?, ?, ?, ?)", (pid, phone, username, display, avatar, about, stamp.isoformat()))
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


class AuthInput(BaseModel):
    phone: str
    otp: str = OTP
    username: str | None = None
    display_name: str | None = None


class ContactInput(BaseModel):
    user_id: str


class ConversationInput(BaseModel):
    user_id: str | None = None
    name: str | None = None
    member_ids: list[str] = Field(default_factory=list)


class MessageInput(BaseModel):
    body: str = Field(min_length=1, max_length=10000)
    reply_to_id: str | None = None
    disappearing_seconds: int | None = None


class ProfileInput(BaseModel):
    display_name: str = Field(min_length=1, max_length=60)
    about: str = Field(default="", max_length=140)
    avatar: str | None = Field(default=None, max_length=20)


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

    async def broadcast_all(self, payload: dict[str, Any]) -> None:
        await asyncio.gather(*(self.send_to_user(uid, payload) for uid in list(self.clients)))


manager = ConnectionManager()


def user_dict(row: sqlite3.Row) -> dict[str, Any]:
    return {"id": row["id"], "phone": row["phone"], "username": row["username"], "display_name": row["display_name"], "avatar": row["avatar"], "about": row["about"]}


def require_user(authorization: str | None = Header(default=None)) -> dict[str, Any]:
    token = authorization.removeprefix("Bearer ") if authorization else ""
    if not token:
        raise HTTPException(401, "Please sign in")
    with connect() as db:
        row = db.execute("SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=?", (token,)).fetchone()
    if not row:
        raise HTTPException(401, "Session expired")
    return user_dict(row)


def new_session(user_id: str) -> dict[str, str]:
    token = uuid.uuid4().hex
    with connect() as db:
        db.execute("INSERT INTO sessions VALUES (?, ?, ?)", (token, user_id, now_iso()))
    return {"token": token, "user_id": user_id}


def member_or_404(db: sqlite3.Connection, conversation_id: str, user_id: str) -> sqlite3.Row:
    row = db.execute("SELECT * FROM conversation_members WHERE conversation_id=? AND user_id=?", (conversation_id, user_id)).fetchone()
    if not row:
        raise HTTPException(404, "Conversation not found")
    return row


def conversation_payload(db: sqlite3.Connection, conversation: sqlite3.Row, user_id: str) -> dict[str, Any]:
    members = db.execute("SELECT u.id,u.phone,u.username,u.display_name,u.avatar,u.about,cm.role FROM conversation_members cm JOIN users u ON u.id=cm.user_id WHERE cm.conversation_id=? ORDER BY u.display_name", (conversation["id"],)).fetchall()
    last = db.execute("SELECT m.*,u.display_name AS sender_name FROM messages m JOIN users u ON u.id=m.sender_id WHERE m.conversation_id=? ORDER BY m.created_at DESC LIMIT 1", (conversation["id"],)).fetchone()
    mine = db.execute("SELECT last_read_at FROM conversation_members WHERE conversation_id=? AND user_id=?", (conversation["id"], user_id)).fetchone()
    unread = 0
    if mine:
        unread = db.execute("SELECT COUNT(*) FROM messages WHERE conversation_id=? AND sender_id!=? AND created_at>? AND (expires_at IS NULL OR expires_at>?)", (conversation["id"], user_id, mine["last_read_at"], now_iso())).fetchone()[0]
    other = next((dict(m) for m in members if m["id"] != user_id), None)
    return {
        "id": conversation["id"], "is_group": bool(conversation["is_group"]),
        "name": conversation["name"] if conversation["is_group"] else (other["display_name"] if other else "Unknown"),
        "avatar": "" if conversation["is_group"] else (other["avatar"] if other else ""),
        "members": [{"id": m["id"], "phone": m["phone"], "username": m["username"], "display_name": m["display_name"], "avatar": m["avatar"], "about": m["about"], "role": m["role"], "online": m["id"] in manager.clients or m["id"] in {"ben", "maya"}} for m in members],
        "last_message": ({"id": last["id"], "body": last["body"], "sender_id": last["sender_id"], "sender_name": last["sender_name"], "created_at": last["created_at"]} if last else None),
        "unread_count": unread, "last_read_at": mine["last_read_at"] if mine else None,
        "created_at": conversation["created_at"],
    }


def message_payload(db: sqlite3.Connection, row: sqlite3.Row, current_id: str) -> dict[str, Any]:
    sender = db.execute("SELECT display_name,avatar FROM users WHERE id=?", (row["sender_id"],)).fetchone()
    reaction_rows = db.execute("SELECT emoji,user_id FROM reactions WHERE message_id=?", (row["id"],)).fetchall()
    status = "sent"
    if row["sender_id"] == current_id:
        recipients = db.execute("SELECT last_read_at FROM conversation_members WHERE conversation_id=? AND user_id!=?", (row["conversation_id"], current_id)).fetchall()
        if recipients and all(item["last_read_at"] >= row["created_at"] for item in recipients):
            status = "read"
        elif any(item["user_id"] in manager.clients for item in db.execute("SELECT user_id FROM conversation_members WHERE conversation_id=? AND user_id!=?", (row["conversation_id"], current_id))):
            status = "delivered"
    return {"id": row["id"], "conversation_id": row["conversation_id"], "sender_id": row["sender_id"], "sender_name": sender["display_name"], "sender_avatar": sender["avatar"], "body": row["body"], "created_at": row["created_at"], "reply_to_id": row["reply_to_id"], "expires_at": row["expires_at"], "status": status, "reactions": [{"emoji": r["emoji"], "user_id": r["user_id"]} for r in reaction_rows]}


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
def demo_login() -> dict[str, Any]:
    with connect() as db:
        if not db.execute("SELECT 1 FROM users WHERE id='alice'").fetchone():
            seed_db(db)
    session = new_session("alice")
    with connect() as db:
        return {**session, "user": user_dict(db.execute("SELECT * FROM users WHERE id='alice'").fetchone())}


@app.post("/api/auth/register")
def register(payload: AuthInput) -> dict[str, Any]:
    if payload.otp != OTP:
        raise HTTPException(400, "That verification code didn’t work. Try 000000.")
    display_name = (payload.display_name or "").strip()
    username = (payload.username or "").strip().lstrip("@").lower()
    if len(display_name) < 2 or len(username) < 3:
        raise HTTPException(400, "Add a name and a username with at least 3 characters.")
    uid = uuid.uuid4().hex[:12]
    with connect() as db:
        if db.execute("SELECT 1 FROM users WHERE phone=? OR username=?", (payload.phone.strip(), username)).fetchone():
            raise HTTPException(409, "That phone number or username is already registered.")
        db.execute("INSERT INTO users VALUES (?, ?, ?, ?, ?, '', ?)", (uid, payload.phone.strip(), username, display_name, "✳", now_iso()))
        db.commit()
    return {**new_session(uid), "user": {"id": uid, "phone": payload.phone, "username": username, "display_name": display_name, "avatar": "✳", "about": ""}}


@app.post("/api/auth/login")
def login(payload: AuthInput) -> dict[str, Any]:
    if payload.otp != OTP:
        raise HTTPException(400, "That verification code didn’t work. Try 000000.")
    with connect() as db:
        row = db.execute("SELECT * FROM users WHERE phone=? OR username=?", (payload.phone.strip(), payload.phone.strip().lstrip("@").lower())).fetchone()
        if not row:
            raise HTTPException(404, "No account found. Create an account to get started.")
        session = new_session(row["id"])
        return {**session, "user": user_dict(row)}


@app.post("/api/auth/logout")
def logout(user: dict[str, Any] = Depends(require_user), authorization: str | None = Header(default=None)) -> dict[str, bool]:
    token = authorization.removeprefix("Bearer ") if authorization else ""
    with connect() as db:
        db.execute("DELETE FROM sessions WHERE token=?", (token,))
    return {"ok": True}


@app.get("/api/me")
def get_me(user: dict[str, Any] = Depends(require_user)) -> dict[str, Any]:
    return {**user, "online": True}


@app.patch("/api/me")
def update_me(payload: ProfileInput, user: dict[str, Any] = Depends(require_user)) -> dict[str, Any]:
    with connect() as db:
        if payload.avatar is None:
            db.execute("UPDATE users SET display_name=?, about=? WHERE id=?", (payload.display_name.strip(), payload.about.strip(), user["id"]))
        else:
            db.execute("UPDATE users SET display_name=?, about=?, avatar=? WHERE id=?", (payload.display_name.strip(), payload.about.strip(), payload.avatar, user["id"]))
        row = db.execute("SELECT * FROM users WHERE id=?", (user["id"],)).fetchone()
    return user_dict(row)


@app.get("/api/users/search")
def search_users(q: str, user: dict[str, Any] = Depends(require_user)) -> list[dict[str, Any]]:
    q = q.strip().lstrip("@")
    if len(q) < 2:
        return []
    with connect() as db:
        rows = db.execute("SELECT * FROM users WHERE id!=? AND (display_name LIKE ? OR username LIKE ? OR phone LIKE ?) ORDER BY display_name LIMIT 12", (user["id"], f"%{q}%", f"%{q.lower()}%", f"%{q}%")).fetchall()
        contacts = {r[0] for r in db.execute("SELECT contact_id FROM contacts WHERE owner_id=?", (user["id"],))}
    return [{**user_dict(row), "is_contact": row["id"] in contacts, "online": row["id"] in manager.clients or row["id"] in {"ben", "maya"}} for row in rows]


@app.get("/api/contacts")
def list_contacts(user: dict[str, Any] = Depends(require_user)) -> list[dict[str, Any]]:
    with connect() as db:
        rows = db.execute("SELECT u.* FROM contacts c JOIN users u ON u.id=c.contact_id WHERE c.owner_id=? ORDER BY u.display_name", (user["id"],)).fetchall()
    return [{**user_dict(r), "online": r["id"] in manager.clients or r["id"] in {"ben", "maya"}} for r in rows]


@app.post("/api/contacts")
def add_contact(payload: ContactInput, user: dict[str, Any] = Depends(require_user)) -> dict[str, Any]:
    if payload.user_id == user["id"]:
        raise HTTPException(400, "You’re already in your contacts.")
    with connect() as db:
        if not db.execute("SELECT 1 FROM users WHERE id=?", (payload.user_id,)).fetchone():
            raise HTTPException(404, "That person couldn’t be found.")
        db.execute("INSERT OR IGNORE INTO contacts VALUES (?, ?, ?)", (user["id"], payload.user_id, now_iso()))
        row = db.execute("SELECT * FROM users WHERE id=?", (payload.user_id,)).fetchone()
    return {**user_dict(row), "online": row["id"] in manager.clients or row["id"] in {"ben", "maya"}}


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
async def mark_read(conversation_id: str, user: dict[str, Any] = Depends(require_user)) -> dict[str, bool]:
    ts = now_iso()
    with connect() as db:
        member_or_404(db, conversation_id, user["id"])
        db.execute("UPDATE conversation_members SET last_read_at=? WHERE conversation_id=? AND user_id=?", (ts, conversation_id, user["id"]))
    await manager.broadcast_conversation(conversation_id, {"type": "read", "conversation_id": conversation_id, "user_id": user["id"], "read_at": ts}, exclude=user["id"])
    return {"ok": True}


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


@app.websocket("/ws/{token}")
async def websocket_endpoint(ws: WebSocket, token: str) -> None:
    with connect() as db:
        row = db.execute("SELECT user_id FROM sessions WHERE token=?", (token,)).fetchone()
    if not row:
        await ws.close(code=4401)
        return
    user_id = row["user_id"]
    await manager.connect(user_id, ws)
    try:
        await manager.send_to_user(user_id, {"type": "presence", "user_id": user_id, "online": True})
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
        await manager.broadcast_all({"type": "presence", "user_id": user_id, "online": user_id in manager.clients})


if __name__ == "__main__":
    import uvicorn
    uvicorn.run("main:app", host="0.0.0.0", port=int(os.getenv("PORT", "8000")), reload=True)

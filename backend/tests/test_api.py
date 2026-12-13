from __future__ import annotations

import io
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import main


@pytest.fixture
def client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr(main, "DB_PATH", tmp_path / "signal.db")
    monkeypatch.setattr(main, "UPLOAD_DIR", tmp_path / "uploads")
    monkeypatch.setattr(main, "SEED_DEMO_DATA", True)
    monkeypatch.setattr(main, "ALLOW_DEMO_AUTH", True)
    main.UPLOAD_DIR.mkdir(parents=True, exist_ok=True)
    main.manager.clients.clear()
    with TestClient(main.app) as test_client:
        response = test_client.post("/api/auth/demo")
        assert response.status_code == 200
        yield test_client
    main.manager.clients.clear()


def login_as(user_id: str) -> str:
    return main.new_session(user_id)["token"]


def authenticate_websocket(socket, token: str) -> None:
    socket.send_json({"type": "auth", "token": token})
    assert socket.receive_json() == {"type": "ready"}


def create_direct(client: TestClient) -> dict:
    response = client.post("/api/conversations", json={"user_id": "ben"})
    assert response.status_code == 200
    return response.json()


def create_group(client: TestClient, name: str = "Test group") -> dict:
    response = client.post("/api/conversations", json={"name": name, "member_ids": ["ben", "maya"]})
    assert response.status_code == 200
    return response.json()


def test_extra_demo_accounts_have_five_active_direct_chats_each(client: TestClient):
    assert len(main.EXTRA_DEMO_USER_IDS) == 10
    recent_cutoff = (datetime.now(timezone.utc) - timedelta(hours=2)).isoformat()

    with main.connect() as db:
        for user_id in main.EXTRA_DEMO_USER_IDS:
            assert db.execute("SELECT 1 FROM users WHERE id=?", (user_id,)).fetchone()
            conversations = db.execute(
                "SELECT c.id FROM conversations c "
                "JOIN conversation_members cm ON cm.conversation_id=c.id "
                "WHERE cm.user_id=? AND c.id LIKE ?",
                (user_id, f"demo-extra-{user_id}-%"),
            ).fetchall()
            assert len(conversations) == 5

            conversation_ids = [row["id"] for row in conversations]
            placeholders = ",".join("?" for _ in conversation_ids)
            message_stats = db.execute(
                f"SELECT COUNT(*) AS count, MAX(created_at) AS latest FROM messages "
                f"WHERE conversation_id IN ({placeholders})",
                conversation_ids,
            ).fetchone()
            assert message_stats["count"] == 25
            assert message_stats["latest"] > recent_cutoff


def test_cors_accepts_render_frontend_hostname(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("CORS_ORIGINS", "http://localhost:3000")
    monkeypatch.setenv("CORS_ORIGIN_HOST", "sourabhbansal111-signal-clone-web.onrender.com")

    assert main.configured_cors_origins() == [
        "http://localhost:3000",
        "https://sourabhbansal111-signal-clone-web.onrender.com",
    ]


def test_authentication_session_and_logout(client: TestClient):
    token = client.cookies.get("signal_session")
    assert client.get("/api/me").status_code == 200

    restored_client = TestClient(main.app)
    restored_client.cookies.set("signal_session", token)
    assert restored_client.get("/api/me").status_code == 200

    assert client.post("/api/auth/logout").status_code == 200
    assert client.get("/api/me").status_code == 401


def test_fixed_otp_registers_an_account(client: TestClient):
    challenge = client.post("/api/auth/otp/send", json={
        "intent": "register",
        "phone": "+14155550199",
        "username": "test_person",
        "display_name": "Test Person",
    })
    assert challenge.status_code == 200
    challenge_id = challenge.json()["challenge_id"]

    rejected = client.post("/api/auth/otp/verify", json={"challenge_id": challenge_id, "code": "1234"})
    assert rejected.status_code == 400
    verified = client.post("/api/auth/otp/verify", json={"challenge_id": challenge_id, "code": "0000"})
    assert verified.status_code == 200
    assert verified.json()["user"]["username"] == "test_person"
    bearer_client = TestClient(main.app)
    assert bearer_client.get("/api/me", headers={"Authorization": f"Bearer {verified.json()['token']}"}).status_code == 200
    assert client.get("/api/me").json()["phone"] == "+14155550199"


def test_seeded_people_are_searchable_by_phone(client: TestClient):
    bearer_client = TestClient(main.app)
    response = bearer_client.get(
        "/api/users/search", params={"q": "9876501102"},
        headers={"Authorization": f"Bearer {login_as('alice')}"},
    )
    assert response.status_code == 200
    people = response.json()
    assert any(person["id"] == "arjun" and person["phone"] == "+919876501102" for person in people)


def test_registration_rejects_duplicate_phone_and_username(client: TestClient):
    duplicate_phone = client.post("/api/auth/otp/send", json={
        "intent": "register", "phone": "+14155550101", "username": "unique_user", "display_name": "Unique User",
    })
    assert duplicate_phone.status_code == 409

    duplicate_username = client.post("/api/auth/otp/send", json={
        "intent": "register", "phone": "+14155550198", "username": "benji", "display_name": "Unique User",
    })
    assert duplicate_username.status_code == 409


def test_authenticated_contact_search_add_and_private_name(client: TestClient):
    search = client.get("/api/users/search", params={"q": "@zoe"})
    assert search.status_code == 200
    zoe = next(person for person in search.json() if person["username"] == "zoe")
    assert zoe["is_contact"] is True

    added = client.post("/api/contacts", json={"user_id": "nina"})
    assert added.status_code == 200
    assert any(person["id"] == "nina" for person in client.get("/api/contacts").json())
    assert client.post("/api/contacts", json={"user_id": "alice"}).status_code == 400
    assert client.post("/api/contacts", json={"user_id": "missing-user"}).status_code == 404

    renamed = client.patch("/api/users/nina/name", json={"nickname": "Nini"})
    assert renamed.status_code == 200
    assert renamed.json()["display_name"] == "Nini"
    cleared = client.patch("/api/users/nina/name", json={"nickname": ""})
    assert cleared.status_code == 200
    assert cleared.json()["display_name"] == "Nina Kapoor"


def test_private_name_and_self_contact_have_access_checks(client: TestClient):
    with main.connect() as db:
        db.execute(
            "INSERT INTO users (id,phone,username,display_name,avatar,about,created_at) VALUES (?,?,?,?,?,?,?)",
            ("outsider", "+14155550197", "outsider", "Outside Person", "OP", "", main.now_iso()),
        )
    assert client.patch("/api/users/outsider/name", json={"nickname": "Outside"}).status_code == 404
    assert client.patch("/api/users/alice/name", json={"nickname": "Me"}).status_code == 400
    assert client.get("/api/users/search", params={"q": "a"}).json() == []


def test_authentication_is_required_for_private_routes(client: TestClient):
    unauthenticated = TestClient(main.app)
    assert unauthenticated.get("/api/contacts").status_code == 401
    assert unauthenticated.get("/api/conversations").status_code == 401
    assert unauthenticated.post("/api/conversations", json={"user_id": "ben"}).status_code == 401


def test_profile_updates_persist(client: TestClient):
    update = client.patch("/api/me", json={
        "display_name": "Alex Updated",
        "about": "At the library",
        "avatar": "🌿",
    })
    assert update.status_code == 200
    assert update.json()["display_name"] == "Alex Updated"
    profile = client.get("/api/me")
    assert profile.json()["about"] == "At the library"
    assert profile.json()["avatar"] == "🌿"
    assert client.patch("/api/me", json={"display_name": "   "}).status_code == 422


def test_direct_messages_persist_and_reach_websocket(client: TestClient):
    conversation = create_direct(client)
    recipient = TestClient(main.app)
    recipient_token = login_as("ben")
    with recipient.websocket_connect("/ws") as socket:
        authenticate_websocket(socket, recipient_token)
        sent = client.post(
            f"/api/conversations/{conversation['id']}/messages",
            json={"body": "A persisted message"},
        )
        assert sent.status_code == 200
        assert sent.json()["status"] == "delivered"
        event = socket.receive_json()
        assert event["type"] == "message:new"
        assert event["message"]["body"] == "A persisted message"

    history = client.get(f"/api/conversations/{conversation['id']}/messages")
    assert history.status_code == 200
    assert any(message["body"] == "A persisted message" for message in history.json())

    read = recipient.post(
        f"/api/conversations/{conversation['id']}/read",
        headers={"Authorization": f"Bearer {recipient_token}"},
    )
    assert read.status_code == 200
    updated = client.get(f"/api/conversations/{conversation['id']}/messages").json()
    assert any(message["body"] == "A persisted message" and message["status"] == "read" for message in updated)


def test_typing_indicator_reaches_other_conversation_member(client: TestClient):
    conversation = create_direct(client)
    recipient = TestClient(main.app)
    recipient_token = login_as("ben")
    with recipient.websocket_connect("/ws") as recipient_socket:
        authenticate_websocket(recipient_socket, recipient_token)
        with client.websocket_connect("/ws") as sender_socket:
            authenticate_websocket(sender_socket, client.cookies.get("signal_session"))
            recipient_socket.receive_json()  # Presence event from the sender connecting.
            sender_socket.send_json({
                "type": "typing",
                "conversation_id": conversation["id"],
                "display_name": "Alex",
                "active": True,
            })
            event = recipient_socket.receive_json()
            assert event["type"] == "typing"
            assert event["conversation_id"] == conversation["id"]
            assert event["display_name"] == "Alex"
            assert event["active"] is True


def test_direct_conversations_are_deduplicated(client: TestClient):
    first = create_direct(client)
    second = create_direct(client)
    assert first["id"] == second["id"]


def test_new_messages_set_unread_count_and_bump_conversation(client: TestClient):
    conversation = create_direct(client)
    with main.connect() as db:
        db.execute("UPDATE messages SET created_at='2000-01-01T00:00:00+00:00' WHERE conversation_id=?", (conversation["id"],))
        db.execute("UPDATE conversations SET created_at='2000-01-01T00:00:00+00:00' WHERE id=?", (conversation["id"],))
        db.commit()
    assert client.post(f"/api/conversations/{conversation['id']}/read").status_code == 200
    ben = TestClient(main.app)
    ben.cookies.set("signal_session", login_as("ben"))
    sent = ben.post(
        f"/api/conversations/{conversation['id']}/messages",
        json={"body": "Unread message"},
    )
    assert sent.status_code == 200

    inbox = client.get("/api/conversations").json()
    updated = next(item for item in inbox if item["id"] == conversation["id"])
    assert updated["unread_count"] == 1
    assert inbox[0]["id"] == conversation["id"]


def test_group_creation_and_messages_are_visible_to_members(client: TestClient):
    group = create_group(client, "Group messages")
    sent = client.post(
        f"/api/conversations/{group['id']}/messages",
        json={"body": "Hello, group"},
    )
    assert sent.status_code == 200
    assert sent.json()["body"] == "Hello, group"

    ben = TestClient(main.app)
    ben.cookies.set("signal_session", login_as("ben"))
    history = ben.get(f"/api/conversations/{group['id']}/messages")
    assert history.status_code == 200
    assert any(message["body"] == "Hello, group" and message["sender_id"] == "alice" for message in history.json())


def test_message_reply_validation_and_disappearing_expiry(client: TestClient):
    conversation = create_direct(client)
    route = f"/api/conversations/{conversation['id']}/messages"
    assert client.post(route, json={"body": "   "}).status_code == 400
    assert client.post(route, json={"body": "Reply", "reply_to_id": "missing-message"}).status_code == 404

    sent = client.post(route, json={"body": "Temporary", "disappearing_seconds": 60})
    assert sent.status_code == 200
    assert sent.json()["expires_at"] is not None


def test_read_receipt_advances_for_conversation_members(client: TestClient):
    conversation = create_direct(client)
    message = client.post(
        f"/api/conversations/{conversation['id']}/messages",
        json={"body": "Please read this"},
    ).json()
    ben = TestClient(main.app)
    ben.cookies.set("signal_session", login_as("ben"))
    read = ben.post(f"/api/conversations/{conversation['id']}/read")
    assert read.status_code == 200
    assert read.json()["read_through"]["alice"] >= message["created_at"]


def test_reaction_replaces_previous_choice_and_same_choice_removes_it(client: TestClient):
    conversation = create_direct(client)
    message = client.post(
        f"/api/conversations/{conversation['id']}/messages",
        json={"body": "React to this"},
    ).json()
    reaction_url = f"/api/messages/{message['id']}/reaction"

    first = client.put(reaction_url, json={"emoji": "❤️"}).json()
    assert [reaction["emoji"] for reaction in first["reactions"]] == ["❤️"]
    replaced = client.put(reaction_url, json={"emoji": "👍"}).json()
    assert [reaction["emoji"] for reaction in replaced["reactions"]] == ["👍"]
    removed = client.put(reaction_url, json={"emoji": "👍"}).json()
    assert removed["reactions"] == []


def test_group_admin_controls_and_last_admin_protection(client: TestClient):
    group = create_group(client)
    roles = {member["id"]: member["role"] for member in group["members"]}
    assert roles["alice"] == "admin"
    assert roles["ben"] == "member"

    route = f"/api/conversations/{group['id']}/members"
    last_admin = client.patch(f"{route}/alice", json={"role": "member"})
    assert last_admin.status_code == 400

    member_client = TestClient(main.app)
    member_client.cookies.set("signal_session", login_as("ben"))
    forbidden = member_client.patch(f"{route}/maya", json={"role": "admin"})
    assert forbidden.status_code == 403
    forbidden_remove = member_client.delete(f"{route}/maya")
    assert forbidden_remove.status_code == 403

    promoted = client.patch(f"{route}/ben", json={"role": "admin"})
    assert promoted.status_code == 200
    assert next(member for member in promoted.json()["members"] if member["id"] == "ben")["role"] == "admin"

    demoted = client.patch(f"{route}/ben", json={"role": "member"})
    assert demoted.status_code == 200
    removed = client.delete(f"{route}/maya")
    assert removed.status_code == 200
    assert "maya" not in {member["id"] for member in removed.json()["members"]}


def test_group_member_add_requires_admin_and_persists_membership(client: TestClient):
    group = create_group(client, "Add member test")
    route = f"/api/conversations/{group['id']}/members"
    ben = TestClient(main.app)
    ben.cookies.set("signal_session", login_as("ben"))

    forbidden = ben.post(route, json={"member_ids": ["zoe"]})
    assert forbidden.status_code == 403
    added = client.post(route, json={"member_ids": ["zoe"]})
    assert added.status_code == 200
    assert "zoe" in {member["id"] for member in added.json()["members"]}
    persisted = client.get("/api/conversations").json()
    stored = next(conversation for conversation in persisted if conversation["id"] == group["id"])
    assert "zoe" in {member["id"] for member in stored["members"]}


def test_member_can_leave_after_another_admin_is_promoted(client: TestClient):
    group = create_group(client, "Leave group test")
    route = f"/api/conversations/{group['id']}/members"
    blocked = client.delete(f"{route}/alice")
    assert blocked.status_code == 400

    assert client.patch(f"{route}/ben", json={"role": "admin"}).status_code == 200
    left = client.delete(f"{route}/alice")
    assert left.status_code == 200
    own_conversations = client.get("/api/conversations").json()
    assert group["id"] not in {conversation["id"] for conversation in own_conversations}


def test_photo_and_video_attachments_persist_and_require_membership(client: TestClient):
    conversation = create_direct(client)
    uploaded = client.post(
        f"/api/conversations/{conversation['id']}/messages/media",
        data={"body": "Media caption", "disappearing_seconds": "60"},
        files=[
            ("files", ("photo.png", io.BytesIO(b"png-data"), "image/png")),
            ("files", ("clip.mp4", io.BytesIO(b"video-data"), "video/mp4")),
        ],
    )
    assert uploaded.status_code == 200
    message = uploaded.json()
    assert message["body"] == "Media caption"
    assert message["expires_at"] is not None
    assert [item["media_type"] for item in message["attachments"]] == ["image", "video"]

    media_response = client.get(message["attachments"][0]["url"])
    assert media_response.status_code == 200
    assert media_response.content == b"png-data"

    outsider = TestClient(main.app)
    outsider.cookies.set("signal_session", login_as("maya"))
    denied = outsider.get(message["attachments"][0]["url"])
    assert denied.status_code == 404

    history = client.get(f"/api/conversations/{conversation['id']}/messages").json()
    stored = next(item for item in history if item["id"] == message["id"])
    assert len(stored["attachments"]) == 2

    with main.connect() as db:
        db.execute("UPDATE messages SET expires_at=? WHERE id=?", ("2000-01-01T00:00:00+00:00", message["id"]))
    expired_media = client.get(message["attachments"][0]["url"])
    assert expired_media.status_code == 404


@pytest.mark.parametrize(
    ("files", "status"),
    [
        ([("files", ("notes.txt", b"plain text", "text/plain"))], 415),
        ([("files", ("empty.png", b"", "image/png"))], 400),
        ([("files", (f"image-{index}.png", b"small", "image/png")) for index in range(9)], 413),
    ],
)
def test_media_upload_rejects_unsupported_empty_or_excess_files(client: TestClient, files, status: int):
    conversation = create_direct(client)
    response = client.post(f"/api/conversations/{conversation['id']}/messages/media", files=files)
    assert response.status_code == status


def test_media_upload_rejects_non_member_and_invalid_reply(client: TestClient):
    conversation = create_direct(client)
    route = f"/api/conversations/{conversation['id']}/messages/media"
    non_member = TestClient(main.app)
    non_member.cookies.set("signal_session", login_as("maya"))
    denied = non_member.post(route, files=[("files", ("image.png", b"image", "image/png"))])
    assert denied.status_code == 404

    bad_reply = client.post(
        route,
        data={"reply_to_id": "missing-message"},
        files=[("files", ("image.png", b"image", "image/png"))],
    )
    assert bad_reply.status_code == 404


def test_media_upload_enforces_per_file_and_total_size_limits(client: TestClient, monkeypatch: pytest.MonkeyPatch):
    conversation = create_direct(client)
    route = f"/api/conversations/{conversation['id']}/messages/media"
    monkeypatch.setattr(main, "MAX_ATTACHMENT_BYTES", 5)
    oversized = client.post(route, files=[("files", ("large.png", b"123456", "image/png"))])
    assert oversized.status_code == 413

    monkeypatch.setattr(main, "MAX_ATTACHMENT_BYTES", 10)
    monkeypatch.setattr(main, "MAX_MESSAGE_ATTACHMENT_BYTES", 7)
    too_much_total = client.post(
        route,
        files=[
            ("files", ("first.png", b"1234", "image/png")),
            ("files", ("second.png", b"5678", "image/png")),
        ],
    )
    assert too_much_total.status_code == 413

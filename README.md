# Signal — Secure Messaging Platform

A full-stack messaging demo inspired by Signal. It includes a Signal-style desktop and mobile inbox, mocked phone verification, persistent direct and group conversations, contact search, profile settings, disappearing messages, reactions, receipts, typing indicators, and WebSocket updates.

> This is an original educational demo. OTP verification uses `000000`; message encryption is simulated by UI copy only. Do not use it for sensitive communication.

## Run locally

Requirements: Python 3.10+ and Node.js 20+.

### 1. Start the API

```powershell
cd backend
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
uvicorn main:app --reload --port 8000
```

The API creates `backend/signal.db` and seeds five demo people, five conversations, and sample messages on first start. Interactive API documentation is available at `http://localhost:8000/docs`.

### 2. Start the web app

In a second terminal:

```powershell
cd frontend
npm install
npm run dev
```

Open `http://localhost:3000`. A first-time visitor enters the Alex Morgan demo inbox automatically. Use **Settings → Sign out** to open the account screen. You can try the demo again or register a separate account with any phone number and the fixed code `000000`.

For a different API host, set `NEXT_PUBLIC_API_URL` to the API base URL including `/api` (for example, `https://api.example.com/api`). Configure the API's `CORS_ORIGINS` with the frontend origin. `SIGNAL_DB_PATH` changes the SQLite file location.

## Docker Compose

The root `docker-compose.yml` starts both services and keeps the SQLite file in a named volume:

```sh
docker compose up --build
```

Then visit `http://localhost:3000`. Set `NEXT_PUBLIC_API_URL` to the public API URL at frontend build time for a remote deployment. SQLite is intended for a single API instance; use a persistent disk and a single worker if you deploy this demo with SQLite.

## Stack and architecture

- **Frontend:** Next.js App Router, React, TypeScript, CSS, and Lucide icons.
- **Backend:** FastAPI with REST routes and an authenticated WebSocket endpoint.
- **Storage:** SQLite through Python's built-in `sqlite3` module. No separate database package is needed.
- **Sessions:** Random bearer tokens stored in SQLite and persisted in browser local storage.
- **Live events:** The API broadcasts new messages, read updates, typing state, and presence to connected conversation members. REST endpoints remain the source of truth for persisted messages.
- **Demo content:** Alex, Ben, Maya, Sam, and Jules are created with representative one-to-one and group conversations on an empty database.

The frontend reads the current account and inbox from the API, fetches a selected thread, then opens a WebSocket for real-time events. Sending a message writes it to SQLite before broadcasting it. Reading a conversation advances the member's read watermark, which drives unread counts and message checks. Group membership is scoped to conversation membership; group admins can add and remove members.

## Database schema

| Table | Purpose |
| --- | --- |
| `users` | Phone, unique username, display name, avatar initials, and profile status. |
| `sessions` | Random bearer token and owning user. |
| `contacts` | Directed contact relationship (`owner_id` → `contact_id`). |
| `conversations` | Direct or named group conversation and creator. |
| `conversation_members` | Conversation membership, role, join time, and last-read watermark. |
| `messages` | Persistent message body, sender, timestamp, optional reply and expiry. |
| `reactions` | Per-user emoji reactions on a message. |

Foreign keys enforce ownership and cascade message/member data when conversations are removed. Indexes support message history and inbox membership queries.

## API overview

Authenticated routes accept `Authorization: Bearer <token>`.

| Method | Route | Purpose |
| --- | --- | --- |
| `POST` | `/api/auth/demo` | Start a demo session. |
| `POST` | `/api/auth/register`, `/api/auth/login` | Register or sign in with the mocked `000000` code. |
| `POST` | `/api/auth/logout` | Revoke the current session. |
| `GET`, `PATCH` | `/api/me` | Read or update the profile. |
| `GET` | `/api/users/search?q=...` | Search users by name, username, or phone. |
| `GET`, `POST` | `/api/contacts` | List or add contacts. |
| `GET`, `POST` | `/api/conversations` | List threads or create a direct/group conversation. |
| `GET`, `POST` | `/api/conversations/{id}/messages` | Load history or send a message. |
| `POST` | `/api/conversations/{id}/read` | Advance the read watermark. |
| `PUT` | `/api/messages/{id}/reaction` | Toggle a reaction. |
| `POST`, `DELETE` | `/api/conversations/{id}/members[/...]` | Manage group members. |
| WebSocket | `/ws/{token}` | Receive messages, receipts, typing, and presence; send typing events. |

## Mocked behavior and assumptions

- Verification accepts the fixed code `000000`. This is not phone verification.
- Encryption, safety-number verification, calls, shared media, blocking, and some notification controls are placeholders. No cryptographic keys or encrypted payloads are created.
- Delivery and read checks are demo receipts based on connected sessions and conversation read watermarks.
- Online status for the seeded contacts is illustrative. Real accounts are online while their WebSocket is connected.
- The seeded demo login uses Alex Morgan (`@alice`, `+1 (415) 555-0101`). Other seeded accounts can be used through phone/username login with the same mock code.
- Disappearing-message durations are stored per message; the UI currently offers a one-day setting for newly sent messages.

## Deployment notes

Build the frontend with `npm run build`, and run the API with `uvicorn main:app --host 0.0.0.0 --port $PORT`. Set `NEXT_PUBLIC_API_URL` at frontend build time, `CORS_ORIGINS` on the API, and mount persistent storage at `SIGNAL_DB_PATH`. For a multi-instance production deployment, replace SQLite/session storage and the in-process WebSocket manager with a shared database and pub/sub service.

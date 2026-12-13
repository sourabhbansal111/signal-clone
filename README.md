# Secure Messaging Platform (Signal Clone)

This is an independent Secure Messaging Platform built for the Signal Clone assignment. Its desktop layout takes visual cues from the supplied Signal Desktop reference, while the implementation is original and is not affiliated with Signal or the Signal Foundation. It does not provide Signal's encryption or connect to Signal users.

## Link 
https://sourabhbansal111-signal-clone-web.onrender.com/

## Features

- Desktop layout with a left navigation rail, chat list, search, unread and group filters, and dark appearance by default.
- Phone number and username sign in. Sign up asks for a display name, username, and phone number.
- Fixed demo verification code: **0000**. No email sender or SMS provider is used.
- Seeded sample people and existing conversations, including 10 additional fictional accounts. Each of those 10 accounts has five active direct chats with recent back-and-forth messages, and sample accounts can discover one another. New registrations also receive demo contacts and five sample chats.
- Direct and group messages, live updates, read receipts, replies, reactions, private contact names, and profile editing.
- Group admins can add members, promote or demote admins, and remove members. Members can leave a group; the group must retain at least one admin.
- Send multiple photos and videos with optional captions. Media is stored in the Docker data volume and can only be viewed by conversation members; each file is limited to 25 MB, with up to 50 MB per message.
- Calls, Stories, linked devices, device preferences, and some Settings controls are visual demo screens.

The fixed code is intentionally public for the assignment. This is not safe for production or for sensitive conversations. Messages are stored as readable text in SQLite.

## Start with Docker Desktop

From PowerShell:

```powershell
cd D:\signal-clone
Copy-Item .env.example .env
docker compose up --build
```

Open **http://localhost:3001**. The API is at **http://localhost:8000** and its interactive documentation is at **http://localhost:8000/docs**. No email or SMS setup is required.

The named `signal-data` Docker volume keeps accounts, messages, and uploaded media between restarts. Existing databases are migrated to the phone and username schema while retaining user IDs and conversation data; obsolete email and password fields are removed. Demo contacts and chats are added when sample data is enabled.

To log in to seeded sample accounts directly, set `ALLOW_DEMO_AUTH=true` in `.env` and restart. Otherwise, create a new account and use the fixed code `0000`.

## Deploy with Render

The root [`render.yaml`](render.yaml) defines separate free Docker web services for the frontend and FastAPI backend. Connect the public GitHub repository to Render as a Blueprint and deploy both services. The blueprint sets the public API URL in the frontend build and restricts credentialed CORS to the frontend host. If you rename either service or change its Render domain, update `NEXT_PUBLIC_API_URL` on the frontend and `CORS_ORIGIN_HOST` on the API to match. Once live, open the frontend service URL and register with the fixed demo code `0000`.

This free configuration has no persistent disk. Render free services sleep after 15 minutes without inbound traffic, and their local filesystem is cleared when they restart, sleep, or redeploy. SQLite accounts, conversations, messages, and uploaded media can therefore be lost; sample users and demo conversations are reseeded when the API starts again. This is suitable for a temporary assignment demo, but it does not provide durable message persistence. Render's free services also share a monthly instance-hour allowance. The fixed OTP is intentionally demo-only. Set `ALLOW_DEMO_AUTH=true` only if you want the seeded account shortcut enabled for a demo.

If you use a custom frontend domain on a different registrable domain from the API, set the backend `COOKIE_SAMESITE` to `none` and keep `COOKIE_SECURE=true`. The WebSocket manager and SQLite setup are single-instance, so do not scale the API horizontally.

## Run without Docker

Install Python 3.12 or newer, Node.js 20 or newer, and npm. In one PowerShell window:

```powershell
cd D:\signal-clone\backend
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
$env:SIGNAL_DB_PATH = "D:\signal-clone\backend\signal.db"
$env:SEED_DEMO_DATA = "true"
uvicorn main:app --reload --port 8000
```

In a second window:

```powershell
cd D:\signal-clone\frontend
npm ci
npm run dev
```

Open **http://localhost:3000**.

## Run the automated API tests

From PowerShell:

```powershell
cd D:\signal-clone\backend
pip install -r requirements-dev.txt
python -m pytest
```

The tests use a temporary SQLite database and upload directory; they do not change the local demo data.

## Architecture

- **Frontend:** Next.js App Router, React, TypeScript, and CSS. The desktop interface uses a navigation rail, section sidebar, and chat pane; it calls the backend through the shared API helper and restores the opaque session token from browser storage.
- **Backend:** FastAPI serves the REST API and an authenticated WebSocket endpoint. REST requests use bearer tokens, with an HttpOnly cookie fallback for compatibility. Message writes go to SQLite before conversation members receive live updates.
- **Realtime:** WebSockets carry new and updated messages, typing state, presence, read receipts, and inbox changes. The frontend refreshes conversation state after reconnecting.
- **Persistence:** SQLite stores accounts, sessions, contacts, conversations, membership, messages, media metadata, and reactions. Uploaded media files share the named Docker data volume with the database.

## Database

| Table | Purpose |
| --- | --- |
| `users` | Phone number, username, display name, avatar, and profile text. |
| `sessions` | Hashed session token and account ID. |
| `otp_challenges` | Phone destination, temporary sign-up details, hashed demo code, expiry, and attempt state. |
| `login_failures` | Temporary sign-in rate limits. |
| `contacts` | Directed contact relationships. |
| `user_aliases` | Private contact names set by an account. |
| `conversations` | Direct or group conversation metadata. |
| `conversation_members` | Membership, roles, and read watermarks. |
| `messages` | Message body, sender, time, replies, and optional expiry. |
| `message_attachments` | Photo/video metadata and a link to the stored media file and message. |
| `reactions` | Emoji reactions by user and message. |

## API overview

REST routes use the `/api` prefix. After sign in, the browser sends the opaque session token as a bearer token. The WebSocket authenticates with the same token in its initial auth message. An HttpOnly cookie remains available as a REST compatibility fallback.

| Method | Route | Purpose |
| --- | --- | --- |
| `GET` | `/api/health` | Check API status. |
| `POST` | `/api/auth/otp/send` | Start a demo registration or sign-in verification challenge. |
| `POST` | `/api/auth/otp/verify` | Verify the fixed demo code and establish a session. |
| `POST` | `/api/auth/demo` | Sign in to a seeded sample account when demo auth is enabled. |
| `POST` | `/api/auth/logout` | Revoke the current session. |
| `GET`, `PATCH` | `/api/me` | Read or update the current profile. |
| `GET` | `/api/users/search?q=...` | Search registered users. |
| `GET`, `POST` | `/api/contacts` | List contacts or add a contact. |
| `PATCH` | `/api/users/{id}/name` | Set an account-private contact name. |
| `GET`, `POST` | `/api/conversations` | List conversations or create a direct/group conversation. |
| `GET`, `POST` | `/api/conversations/{id}/messages` | Load history or send a message. |
| `POST` | `/api/conversations/{id}/messages/media` | Send photos/videos with an optional caption and reply. |
| `GET` | `/api/attachments/{id}` | Read an attachment after verifying conversation membership. |
| `POST` | `/api/conversations/{id}/read` | Update the current user's read watermark. |
| `PUT` | `/api/messages/{id}/reaction` | Toggle a message reaction. |
| `POST`, `PATCH`, `DELETE` | `/api/conversations/{id}/members...` | Add members, change admin roles, remove members, or leave a group with role checks. |
| WebSocket | `/ws` | Exchange typing events and receive message, receipt, presence, and inbox events. |

## Assumptions and limits

The fixed OTP `0000`, sample users, stories, calls, and linked-device screens are assignment demos. Messages are stored as readable text in SQLite, and encryption labels in the UI are illustrative; this project does not implement Signal's cryptographic protocol. The Signal Desktop source folder is used only as a read-only design reference. The UI and application code in this repository are independently implemented. A public deployment would need real phone verification, stronger abuse protection, encrypted message storage, and shared realtime infrastructure.

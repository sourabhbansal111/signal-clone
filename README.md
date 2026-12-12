# Signal Messenger Clone

**Version 1.0.0** · A Signal-inspired messaging app built for a full-stack assignment.

This project recreates the main Signal chat workflow: make an account, find people, start direct or group conversations, and exchange messages live. It runs locally with Docker Compose and stores application data in SQLite.

> This is an independent demo project. It is not Signal, is not affiliated with the Signal Foundation, and does not provide Signal's end-to-end encryption.

## What you can do

- Create an account with a display name, username, phone number, email address, password, and email verification code.
- Sign in with either the account phone number or email, plus the password and a fresh code delivered to email.
- Choose a country calling code separately from the national phone number. India (+91) is the default and expects 10 digits.
- Search for registered people, add contacts, and start direct conversations.
- Create groups, add members, and manage group membership as an admin.
- Send and receive messages in real time over WebSockets. Message history, typing indicators, presence, unread counts, and read receipts are included.
- Reply to messages, add emoji reactions, and use the disappearing-message control.
- Set a private name for someone in your conversations. That name is visible only to your account; it does not change their profile.
- Change your own display name and password in Settings. Username, phone number, and email are fixed after registration.
- Switch between light and dark appearance.

Voice and video calls, Stories, linked devices, attachments, and real end-to-end encryption are not implemented. The encryption labels in the UI are illustrative only.

## Run with Docker Desktop on Windows

You need Docker Desktop with its Linux engine running. From PowerShell:

```powershell
cd D:\signal-clone
Copy-Item .env.example .env
notepad .env
```

Add your Gmail sender account and a Google App Password to `.env`:

```env
GMAIL_USERNAME=your-sender@gmail.com
GMAIL_APP_PASSWORD=your-google-app-password
```

Use a Google App Password, not your normal Gmail password. Google requires 2-Step Verification before it lets you create one. Keep `.env` private; it is excluded by the root `.gitignore`.

Start both services:

```powershell
docker compose up --build
```

Open the app at **http://localhost:3001** or **http://127.0.0.1:3001**. The API is at **http://localhost:8000** and its interactive documentation is at **http://localhost:8000/docs**. The frontend chooses the matching local hostname for API and WebSocket requests so the session cookie stays consistent.

Keep the terminal open while using the app. Press `Ctrl+C` to stop the foreground services. Start them again with `docker compose up`. To run in the background, use `docker compose up --build -d`; view logs with `docker compose logs -f` and stop with `docker compose down`.

SQLite data is stored in the named Docker volume `signal-data`, so stopping containers does not remove accounts or messages. `docker compose down --volumes` also deletes that data volume; use it only when you intend to reset the local database.

## Email verification setup

The backend sends six-digit verification codes through Gmail SMTP over STARTTLS. No SMS provider or paid phone verification is used.

1. Choose a Gmail sender account for the demo.
2. Turn on 2-Step Verification and create an App Password in [Google Account App Passwords](https://myaccount.google.com/apppasswords).
3. Put the sender address and App Password in the root `.env` file as shown above.
4. Save the file and restart with `docker compose up --build`.
5. Register with an email inbox you can access. If the code is missing, check Spam or return to the form and correct the email address.

An email address can look valid but still be nonexistent or inaccessible. The app cannot reliably verify that before sending. An account is only created after the correct email code is entered. Phone numbers are unique account identifiers, but phone ownership is not confirmed because SMS verification is not configured.

Gmail is intended here for low-volume development and demos. For a public production service, use a transactional email provider, secure secret storage, and appropriate sending limits.

## Run without Docker

Install Python 3.12 or newer, Node.js 20 or newer, and npm. In the first PowerShell window:

```powershell
cd D:\signal-clone\backend
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
$env:GMAIL_USERNAME = "your-sender@gmail.com"
$env:GMAIL_APP_PASSWORD = "your-google-app-password"
$env:SIGNAL_DB_PATH = "D:\signal-clone\backend\signal.db"
uvicorn main:app --reload --port 8000
```

In a second window:

```powershell
cd D:\signal-clone\frontend
npm ci
npm run dev
```

Open **http://localhost:3000**. The frontend connects to the API on port `8000`.

## Optional demo data

For a local assignment demo, the backend can seed sample conversations and enable the demo account. Set both values in the root `.env` before the database is first created:

```env
SEED_DEMO_DATA=true
ALLOW_DEMO_AUTH=true
```

Restart the app. This mode is for the sample data only; keep both settings `false` for normal account registration. Seeding only happens when the database has no users.

## Project layout

```text
signal-clone/
├── backend/
│   ├── main.py              # FastAPI routes, SQLite schema, auth, WebSocket events
│   ├── requirements.txt
│   └── Dockerfile
├── frontend/
│   ├── app/                 # Next.js interface and styles
│   ├── lib/api.ts           # API types and fetch helper
│   ├── package.json
│   └── Dockerfile
├── docker-compose.yml       # Frontend and backend services
├── .env.example             # Safe template for local settings
└── .gitignore               # Secrets, databases, and generated files
```

## Architecture

- **Frontend:** Next.js App Router, React, TypeScript, CSS, and Lucide icons. The interface talks to the API using `fetch` and restores sessions from the browser's HttpOnly cookie.
- **Backend:** FastAPI provides REST endpoints and a cookie-authenticated WebSocket endpoint. REST requests write messages to SQLite before the server broadcasts them to connected conversation members.
- **Database:** SQLite with foreign keys and uniqueness constraints. Docker uses a named volume so data survives container recreation.
- **Email authentication:** registration and login create short-lived OTP challenges. Passwords are stored as salted scrypt hashes. OTP challenges expire after ten minutes, have attempt and send limits, and store a keyed hash of the code. The server stores only a SHA-256 hash of each session token.
- **Real-time updates:** WebSockets carry new messages, typing events, presence, and read receipts. The frontend reloads inbox and message history after reconnecting.

For a multi-instance deployment, SQLite and the in-process WebSocket connection manager need to be replaced or backed by shared database and pub/sub infrastructure.

## Database tables

| Table | What it stores |
| --- | --- |
| `users` | Account ID, unique phone/email/username, password hash, display name, avatar, and profile text. Demo or legacy rows can have missing email/password fields. |
| `sessions` | Hashed session token, account ID, and creation time. |
| `email_otp_challenges` | Destination email, temporary registration data, code hash, intent, attempts, expiry, and consumption status. Temporary hashes are cleared after successful verification. |
| `login_failures` | Per-identifier failed sign-in counters and temporary lockout time. |
| `contacts` | A user's directed contact relationships. |
| `user_aliases` | Private names, scoped to the account that set each name. |
| `conversations` | Direct or group conversation metadata and creator. |
| `conversation_members` | Membership, role, join time, and last-read watermark. |
| `messages` | Message body, sender, timestamp, optional reply target, and optional expiry. |
| `reactions` | Emoji reactions by user and message. |

Existing SQLite databases are migrated at startup to add account credential columns while preserving user IDs and chat relationships.

## API overview

All REST routes are prefixed with `/api` and use the HttpOnly session cookie after sign-in.

| Method | Route | Purpose |
| --- | --- | --- |
| `POST` | `/auth/otp/send` | Validate account details and send an email code for registration or sign-in. |
| `POST` | `/auth/otp/verify` | Verify the code, create/load the account, and establish a session. |
| `POST` | `/auth/logout` | Revoke the current session. |
| `GET`, `PATCH` | `/me` | Read or update the signed-in user's own profile. Identity fields are not editable. |
| `POST` | `/me/password` | Change the signed-in user's password after checking the current password. |
| `GET` | `/users/search?q=...` | Find registered people. |
| `PATCH` | `/users/{id}/name` | Set or clear a private name for a contact or conversation member. |
| `GET`, `POST` | `/contacts` | List contacts or add one. |
| `GET`, `POST` | `/conversations` | List conversations or create a direct/group conversation. |
| `GET`, `POST` | `/conversations/{id}/messages` | Load message history or send a message. |
| `POST` | `/conversations/{id}/read` | Update the signed-in user's read watermark. |
| `PUT` | `/messages/{id}/reaction` | Toggle a message reaction. |
| `POST`, `DELETE` | `/conversations/{id}/members...` | Add or remove group members with admin checks. |
| WebSocket | `/ws` | Receive message, typing, presence, and receipt events. |

## Security and project limits

This is a learning/demo project, not a production Signal client. Phone numbers are not SMS-verified. Messages are stored as readable text in SQLite and are not end-to-end encrypted. The UI's lock and encryption language does not change that. Use a private test environment and do not put real sensitive conversations in this app.

For an HTTPS deployment, configure `NEXT_PUBLIC_API_URL` at frontend build time, set the backend `CORS_ORIGINS`, set `COOKIE_SECURE=true`, provide Gmail credentials through the host's secret manager, and use persistent storage. A publicly hosted production service also needs stronger abuse protection and a shared realtime architecture.

## Help

For help with the project, email [signal.chat.app.1@gmail.com](mailto:signal.chat.app.1@gmail.com).

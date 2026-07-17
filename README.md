# profile-bridge

Sync bookmarks, extension lists, and settings across two Chrome profiles (different Google accounts) using a self-hosted server with end-to-end encryption.

## Architecture

- **Extension** (MV3): installed in both Chrome profiles, handles encryption and sync locally
- **Server** (Fastify + SQLite): stores encrypted blobs only — never sees plaintext
- **Shared** library: sync protocol types and 3-way merge logic

```
Profile A  ──┐                    ┌── Profile B
  (ext)      ├──►  Server  ◄──────┤   (ext)
             │   (encrypted)      │
             └── SSE notifications ┘
```

## Quick start

### 1. Start the server

**Docker (recommended for production):**

```bash
# Edit Caddyfile with your domain, then:
docker compose up -d
```

**Local development:**

```bash
npm install
npm run dev:server
# Server runs at http://localhost:3847
```

### 2. Build the extension

```bash
npm run build:extension
# Output in extension/dist/
```

### 3. Install in both Chrome profiles

1. Open `chrome://extensions` in **Profile A**
2. Enable **Developer mode**
3. Click **Load unpacked** → select `extension/dist/`
4. Repeat in **Profile B**

### 4. Pair the profiles

**Profile A (creates the sync group):**

1. Click the Profile Bridge icon
2. Click **Create sync group**
3. Note the pairing code (valid 15 minutes)

**Profile B (joins):**

1. Click the Profile Bridge icon → **Join group**
2. Enter the pairing code and a label (e.g. "Work profile")
3. Click **Join group**

### 5. Set encryption passphrase

On **both** profiles:

1. Enter the same passphrase (min 8 characters)
2. Click **Set passphrase**

The passphrase never leaves your browser. The server only stores AES-GCM ciphertext.

### 6. Sync

Sync runs automatically when bookmarks change (debounced), every 5 minutes via alarm, and on SSE notifications from the other profile. Use **Sync now** in the popup for immediate sync.

## What syncs

| Category | Behavior |
|----------|----------|
| **Bookmarks** | Two-way automatic sync with 3-way merge, stable sync IDs, tombstones for deletes |
| **Extensions** | List published to remote; popup/options show diff with Chrome Web Store install links |
| **Settings** | Privacy + font size settings that Chrome marks as extension-controllable (not tab layout, tab groups, or themes) |

Passwords, autofill, themes, vertical/horizontal tabs, tab groups, and most of `chrome://settings` are **not** accessible to extensions by Chrome's design.

## Options page

Open via the popup link or `chrome://extensions` → Profile Bridge → **Extension options**:

- Server URL configuration
- Unlock/lock passphrase for session
- Extension diff with install links
- Snapshot restore (last 10 versions kept server-side)
- Conflict journal

## Server API

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| POST | `/pair/start` | No | Create sync group, get pairing code |
| POST | `/pair/complete` | No | Join with pairing code |
| GET | `/state` | Bearer | Get encrypted state + snapshot history |
| PUT | `/state` | Bearer | Upload encrypted state (optimistic concurrency) |
| GET | `/events` | Bearer | SSE stream for change notifications |
| GET | `/health` | No | Health check |

## Security

- **E2EE**: AES-256-GCM, key derived via PBKDF2 (600k iterations, SHA-256)
- **Pairing**: one-time code, per-device bearer tokens
- **Transport**: HTTPS via Caddy (production) or localhost (dev)
- **Rate limiting**: 200 req/min per IP
- **Body size cap**: 5 MB

## Development

```bash
npm install
npm run build          # build all packages
npm test               # run shared + server tests
npm run dev:server     # server with hot reload
npm run dev:extension  # extension with Vite dev server
```

## Project layout

```
profile-bridge/
├── extension/     MV3 Chrome extension (TypeScript, Vite + CRXJS)
├── server/        Fastify API + SQLite
├── shared/        Sync protocol types + merge engine
├── docker-compose.yml
└── Caddyfile
```

## Troubleshooting

- **"Passphrase not in session"**: Open options page and click Unlock
- **Version conflict**: Automatic re-merge on 409; if persistent, restore a snapshot
- **SSE not connecting**: Check server URL and HTTPS; ensure bearer token is valid
- **Extensions won't auto-install**: Chrome forbids programmatic installs — use the Web Store links in the diff view

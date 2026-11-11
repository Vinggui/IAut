# IAUT

Local-first home automation: a Go kernel that supervises gRPC drivers, a REST API with local
users and permissions, SQLite storage, and an Angular 22 responsive web UI.

Runs on Raspberry Pi (arm64), Ubuntu and WSL.

## Requirements

- Go 1.27+ (see `go.mod`)
- Node.js 22.22+ (or 24.15+ / 26+) and npm (web UI only)
- Optional: `buf` (only to regenerate proto code)

If `make build` says `go: No such file or directory`, Go is not on your `PATH`. Install it from
https://go.dev/dl/ (e.g. extract to `~/.local/go`) and add it to your shell profile:

```bash
echo 'export PATH=$HOME/.local/go/bin:$HOME/go/bin:$PATH' >> ~/.bashrc && source ~/.bashrc
go version
```

If `npm run build` fails, run it from the `web/` folder after `npm install`, and check `node -v`
(Angular 22 refuses Node 18/20; with nvm: `nvm install 22 && nvm use 22`). If it still fails,
delete `web/node_modules` and run `npm install` again.

## Install and build

```bash
git clone <repo> iaut && cd iaut
make build                # bin/iaut and bin/dummy
cd web && npm install     # frontend dependencies
```

## Run the kernel

```bash
cp iaut.example.json iaut.json   # edit drivers / data_dir / listen as needed
./bin/iaut -config iaut.json
```

The API listens on `127.0.0.1:8080` by default (`"listen"` in the config; `""` disables it).
Data lives in `data_dir` (SQLite `iaut.db`); with `backup_on_shutdown` a copy is written to
`data/backups/<timestamp>/` on clean shutdown. Stop with Ctrl+C: drivers are shut down gracefully.

All API routes, including login, liveness and the OpenAPI spec, require a device key or valid
bearer credential. A bare local or public address loads the shell but cannot attempt login.

**First setup / recovery:** each kernel start writes `data_dir/connection-link.txt` (owner-only,
0600). Open that link locally within 10 minutes. It unlocks only system identity, setup and login;
the first successful login consumes it and enrolls that browser. Existing systems still require
their account password. Restart the kernel to issue a fresh recovery link if every device was lost.
The link uses the bound address (loopback for wildcard listeners); if opening it on another LAN
device, replace only its host with the server's LAN address. Never publish this file or its contents.

## Run and visualize the UI

**Through the kernel (normal use).** (If `/` shows `404 page not found` or a "no web app configured" note, `web_dir` is missing or the web app isn't built. Paths in `iaut.json` are relative to where you start `./bin/iaut`, so run it from the repo root or use an absolute path.) Build the web app once (see *Production build*), set `"web_dir"` in
`iaut.json` (the example already does) and open the kernel's address, e.g. http://127.0.0.1:8080 or
`http://<server-ip>:8080`. The app is then bound to that system: no system picker, the sidebar shows
the system name. New browsers need the setup/recovery link or a connection invitation before sign-in.

**Standalone, with live reload (development; simulates the future app).**

```bash
cd web
npm start        # ng serve on http://localhost:4200, live reload on every source change
```

This app is not served by a kernel, so it starts at the system picker: add your kernel by its address
(e.g. an already authorized system) or a connection invitation link. Kernels allow cross-origin calls, so
no proxy is needed. To reach the dev server from a phone on your LAN: `npx ng serve --host 0.0.0.0`
(under WSL you may need to forward the port from Windows).

### Devices

The **Devices** page (the landing page) shows one generic card per device discovered from the
running drivers: toggles, sliders, buttons and read-outs are picked from each IO's type. Values
update live over `GET /api/v1/events` (Server-Sent Events). Admins can place a device in a zone;
users only see and control devices their grants allow. With the dummy driver enabled you get a
`dummy-1` lamp to try it.

### Automations

Admins get an **Automations** page with a visual editor. Add blocks (*When a value changes*,
*At a time*, *Only if*, *Do*, *Wait*), drag them, then tap a block's bottom dot and the next
block's top dot to link them. **Test** simulates the rule against the current device state
without sending anything; **Save** stores it (the kernel validates the graph: needs a trigger and
an action, no loops). Enabled rules run inside the kernel; a rule cannot re-trigger itself within
one second. Rules act with the kernel's authority, so only admins can manage them
(`/api/v1/rules`, `/api/v1/rules/dry-run`, `/api/v1/rules/runs`).

### AI assistant (optional)

Admins get an **AI assistant** page. AI is never required: the default is *Disabled*, and nothing
is sent anywhere. Choose where it runs (*local only*, *local + external provider*, or *external
only*) and what it may do (*look up*, *look up and control devices*, or *full control*: install
drivers and create drivers and automations). Provider API keys are write-only: the kernel never
sends them back to the browser. The chat box and the *AI prompt* rule block (offered once a local
AI is configured) are placeholders for now: no model is called yet, and a rule continues past the
AI block as if it had been a no-op.

### Several systems (standalone app only)

A standalone app can be paired with more than one IAUT system (home, holiday house, ...). Give each
kernel a name with `"name"` in `iaut.json` (defaults to the hostname). **Switch environment** (top of
the sidebar) opens the picker, where you add a system by pasting its address or an
`iaut://pair?url=https://host` link, or by scanning a QR code (browsers with `BarcodeDetector`). Each
system keeps its own session; with a single paired system the app opens it directly. Kernels expose
`GET /api/v1/system` (`{id, name, publicUrl}`) and answer CORS for this. The app detects "served by a kernel"
by probing that endpoint on its own origin.

After opening the host-issued setup link, create the first admin account. Afterwards administrators
manage users, per-zone permissions, zones and connection invitations.

### Remote access (optional, no open ports)

Everything works on your home network without this. To reach the system from any device, anywhere,
admins open **Connections** and turn on a **Cloudflare Tunnel**: the kernel runs `cloudflared`,
which keeps an *outgoing* connection to Cloudflare, so no router port is opened and HTTPS ends at
Cloudflare's edge.

1. Install `cloudflared` on the machine running the kernel (Raspberry Pi, Ubuntu and WSL all
   work): https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/.
   If it is not in `PATH`, set `"cloudflared": "/path/to/cloudflared"` in `iaut.json`.
2. **Named tunnel** (permanent, your own domain). In the Cloudflare dashboard (*Networking →
   Tunnels*), create a tunnel, add a public hostname such as `home.example.com` with service
   `http://localhost:8080` (your kernel's port), and copy the tunnel token. Paste the hostname and
   token in IAUT and save.
3. **Quick tunnel** (testing only). No account needed. You get a random `*.trycloudflare.com`
   address that changes on every restart.

The page shows the live status (*Connecting…*, *Online*, *Problem* with cloudflared's last error;
the kernel restarts cloudflared with back-off). The tunnel token is write-only and is kept in the kernel's database
(encryption of stored secrets comes with the backup phase).

#### One connection QR; local and remote addresses are closed before login

1. An administrator opens **Connections**, selects the account to invite and checks the LAN address
   (use a reachable LAN IP, not `localhost` when sharing with another device).
2. The page shows **one QR**: a local browser link if the tunnel is not online; otherwise a public
   browser link carrying the local address too. A new code replaces the previous QR for that account.
3. Scan it with the device's normal camera. There is no separate launcher. The link opens this
   system's own interface, exchanges its **single-use, 10-minute invitation** for an account-bound
   device key, removes the invitation from the address bar, then enables account login.

Secrets are in the URL fragment (`/#connect?...`), not query strings sent to the server. Keep
invitations private; they authorize a device, not a logged-in session. New codes work locally or
remotely: trust comes from possession of the invitation, not matching the home's public IP.

When opening a public invitation, the page first probes the saved local address for up to two seconds,
checking the expected system ID without consuming the invitation. If successful, it redirects locally
and redeems there. Otherwise it stays remote. Browsers can block HTTPS-to-HTTP LAN probes, so this is
**best effort**, not proof that the LAN is offline. **Open locally** and **Stay remote** remain available.
Selecting Stay remote suppresses automatic local switching in that tab.

Local and public websites have separate browser storage. Switching to local uses a fresh one-time
handoff invitation, not a permanent key in the URL; you may need to sign in again there. Local HTTP
traffic is unencrypted: use it only on a trusted LAN. No local HTTPS is added.

Without internet or a working tunnel, a public QR cannot load its page to perform local detection.
The panel also displays the local address: a previously authorized local browser can use it directly.
An unrecognized browser still needs a local invitation or the host's recovery link.

A key belongs to one account (a device can hold keys for several accounts and systems), lasts
**6 months and is renewed on every use**, and can be removed by its owner (*My account*) or by an
admin (*Connections → Paired devices*), which blocks that device key immediately on both routes.
Separate valid session/API credentials can also authorize the gate; revoke those separately if needed.
The first-admin setup is
also refused through the tunnel. Normal sign-in, lockout and permissions still apply on top.

Why not the device's MAC address: it never crosses the internet (the kernel only sees Cloudflare),
and phones and laptops use a random MAC per Wi-Fi network, so it cannot identify a device outside the house.

System identities are random 256-bit IDs stored in the database and preserved by backups. Existing
`system_id` files are imported without changing the ID. **If the public domain changes**, the database
identity stays the same, but browser credentials do not move between origins automatically. Open a
fresh connection invitation at the new address. Named tunnels avoid this inconvenience.

### Hosted web app (PWA)

The UI served through the public HTTPS address is a Progressive Web App: open it in a phone's browser and choose *Add to Home screen* /
*Install* to get an app icon, a full-screen window and offline start-up. The kernel serves it on
the LAN (`http://<pi>:8080`), where ordinary HTTP does not generally support PWA installation.
When a new version is deployed, the app shows
*A new version of IAUT is available → Reload*.

Static hosting remains available for development/advanced standalone use, but is not involved in
the normal connection QR flow:

- **Cloudflare Pages**: *Workers & Pages → Create → Pages → Connect to Git*, pick this repository,
  build command `cd web && npm ci --force && npx ng build --configuration production`, output directory
  `web/dist/local-frontend/browser`, environment variable `NODE_VERSION=22`. Unknown paths fall back to `index.html` automatically.
- **GitHub Pages**: in the repository settings set *Pages → Source* to **GitHub Actions** and add the
  repository variable `PAGES_ENABLED=true`. [`.github/workflows/pages.yml`](.github/workflows/pages.yml)
  then builds with `--base-href /<repo>/` and publishes on every push to `main` that touches `web/`
  (or run it manually).

The hosted app holds no data: the systems you add, sessions and device keys stay in that browser's
storage, and it talks to each kernel directly.

Installing the PWA does not bypass browser networking restrictions or share credentials across
origins. The standalone development picker still skips mixed-content HTTP API routes; normal QR
links instead navigate to the system directly, with best-effort local probing as described above.

## Production build

```bash
cd web && npx ng build --configuration production   # output: web/dist/local-frontend/browser
```

## Tests

```bash
make test                                 # Go, with race detector and coverage
cd web && npm run test:i18n               # translation key check
cd web/e2e-smoke && npx playwright test   # UI flows on desktop, phone and tablet viewports
```

The Playwright tests need a built frontend (`ng build`) and mock the API. On a bare Linux/WSL
install you may need `npx playwright install --with-deps chromium`.

## Cross-compile

```bash
make dist    # dist/iaut-linux-arm64 and dist/iaut-linux-amd64
```

## Layout

- `cmd/iaut` kernel entry point; `internal/{kernel,store,auth,api}` backend
- `api/`, `pkg/` driver protocol (proto v1) and SDK; `drivers/` example drivers
- `web/` Angular app (translations in `web/src/assets/i18n/<lang>.json`)
- `legacy/` previous implementation, kept for reference

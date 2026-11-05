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

Check it: `curl http://127.0.0.1:8080/api/v1/healthz`. The OpenAPI spec is at `/api/v1/openapi.yaml`.

## Run and visualize the UI

**Through the kernel (normal use).** (If `/` shows `404 page not found` or a "no web app configured" note, `web_dir` is missing or the web app isn't built. Paths in `iaut.json` are relative to where you start `./bin/iaut`, so run it from the repo root or use an absolute path.) Build the web app once (see *Production build*), set `"web_dir"` in
`iaut.json` (the example already does) and open the kernel's address, e.g. http://127.0.0.1:8080 or
`http://<server-ip>:8080`. The app is then bound to that system: no system picker, the sidebar shows
the system name, and you just sign in.

**Standalone, with live reload (development; simulates the future app).**

```bash
cd web
npm start        # ng serve on http://localhost:4200, live reload on every source change
```

This app is not served by a kernel, so it starts at the system picker: add your kernel by its address
(e.g. `http://127.0.0.1:8080`) or an `iaut://pair?url=...` link. Kernels allow cross-origin calls, so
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

On first open you are asked to create the admin account; afterwards you sign in, and admins can
manage users, per-zone permissions and zones.

### Remote access (optional, no open ports)

Everything works on your home network without this. To reach the system from any device, anywhere,
admins open **Remote access** and turn on a **Cloudflare Tunnel**: the kernel runs `cloudflared`,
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
the kernel restarts cloudflared with back-off). Once online it shows QR codes with the system's
addresses (`iaut://pair?url=...&public=...&sys=...`); these only tell the app where the system is,
they grant no access. The tunnel token is write-only. It is kept in the kernel's database
(encryption of stored secrets comes with the backup phase).

#### Paired devices: the public address is closed to strangers

Through the tunnel the kernel answers `/api` calls only from **paired devices**; anyone else gets
`401 {"code": "device_required"}` before reaching the sign-in, so the public domain cannot be used
to guess passwords. Pairing always starts at home:

1. On the home network, open **My account → Pair a device**. The kernel creates a one-time code
   (valid 10 minutes) shown as a QR (`iaut://pair?url=<home>&public=<tunnel>&sys=<id>&code=iautp_…`).
2. In the IAUT app, **Add system** and scan it. The app redeems the code (`POST /api/v1/pair`) and
   stores the returned device key. The kernel accepts this only from the home network: on the LAN,
   or through the tunnel when the request comes from the home's own public IP (Cloudflare's
   `Cf-Connecting-Ip` equals the address the kernel sees at `https://1.1.1.1/cdn-cgi/trace`: same
   IPv4, or same IPv6 /64). The hosted web app needs the second case, see below.
3. Sign in once. From then on the app sends the key (`X-Iaut-Device`) with every call, tries the
   home address first and falls back to the public one.

A key belongs to one account (a device can hold keys for several accounts and systems), lasts
**6 months and is renewed on every use**, and can be removed by its owner (*My account*) or by an
admin (*Remote access → Paired devices*), which blocks it immediately. The first-admin setup is
also refused through the tunnel. Normal sign-in, lockout and permissions still apply on top.

Why not the device's MAC address: it never crosses the internet (the kernel only sees Cloudflare),
and phones and laptops use a random MAC per Wi-Fi network, so it cannot identify a device outside the house.

**If the public domain changes**, nothing needs re-pairing: keys are tied to the system, not to the
domain. The app updates the stored public address whenever it reaches the kernel (`/api/v1/system`
returns `publicUrl`), e.g. the next time the device is at home; scanning the addresses QR on the
Remote access page also updates it. Named tunnels keep their hostname; only quick tunnels change.

### Hosted web app (PWA)

The UI is a Progressive Web App: open it in a phone's browser and choose *Add to Home screen* /
*Install* to get an app icon, a full-screen window and offline start-up. The kernel serves it on
the LAN (`http://<pi>:8080`), but the same build can also be hosted for free on a static host, so
devices don't need to know the home address. When a new version is deployed, the app shows
*A new version of IAUT is available → Reload*.

- **Cloudflare Pages**: *Workers & Pages → Create → Pages → Connect to Git*, pick this repository,
  build command `cd web && npm ci --force && npx ng build --configuration production`, output directory
  `web/dist/local-frontend/browser`, environment variable `NODE_VERSION=22`. Unknown paths fall back to `index.html` automatically.
- **GitHub Pages**: in the repository settings set *Pages → Source* to **GitHub Actions** and add the
  repository variable `PAGES_ENABLED=true`. [`.github/workflows/pages.yml`](.github/workflows/pages.yml)
  then builds with `--base-href /<repo>/` and publishes on every push to `main` that touches `web/`
  (or run it manually).

The hosted app holds no data: the systems you add, sessions and device keys stay in that browser's
storage, and it talks to each kernel directly.

**HTTPS limitation.** A page served over HTTPS may not call plain `http://` addresses (browsers
block it as *mixed content*), so the hosted app cannot use the kernel's LAN address, even at home.
It uses the tunnel instead: turn on **Remote access**, then pair each device while it is on the home
Wi-Fi (the kernel recognises the home public IP, see above). Systems with only an `http://` address
show *Can't reach this system from here*; use the kernel's own page (`http://<pi>:8080`) for them.
Caveats of the home-IP check: on carrier-grade NAT, neighbours can share your public IPv4 (they
would still need a fresh 10-minute code from your account); with IPv6 the kernel's machine needs
IPv6 too.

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

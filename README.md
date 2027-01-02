# IAUT

**[See IAut and try the demo in your browser](https://vinggui.github.io/IAut/)**

Local-first home automation: a Go kernel that supervises gRPC drivers, a REST API with local
users and permissions, SQLite storage, and an Angular 22 responsive web UI.

Runs on Raspberry Pi (arm64), Ubuntu and WSL.

## Guided Docker installation

Docker/Compose users can install IAUT with optional Ollama and Whisper services:

```bash
./setup.sh
```

The wizard checks prerequisites, generates separate container configuration, starts selected
services, downloads models, and verifies readiness. AI/voice services stay off by default and
are not exposed on host ports. Native installs and their data are left untouched.
See [container installation](deploy/README.md) for direct Compose commands, NVIDIA GPU support,
existing-service endpoints, WSL troubleshooting, backups, and updates.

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
make build                # bin/iaut and the bundled drivers
cd web && npm install     # frontend dependencies
```

## Run the kernel

```bash
cp iaut.example.json iaut.json   # edit drivers / data_dir / listen as needed
./bin/iaut -config iaut.json
```

The API listens on `127.0.0.1:8080` by default (`"listen"` in the config; `""` disables it).
For other devices on a trusted LAN to connect directly, set `"listen": "0.0.0.0:8080"`
and restart IAUT; ensure the host firewall and, when applicable, WSL networking allow the connection.
This exposes the API to the network, so retain device authorization and strong account passwords.
Data lives in `data_dir` (SQLite `iaut.db`); with `backup_on_shutdown` a copy is written to
`data/backups/<timestamp>/` on clean shutdown. Stop with Ctrl+C: drivers are shut down gracefully.

All API routes, including login, liveness and the OpenAPI spec, require a device key or valid
bearer credential. A bare local or public address loads the shell but cannot attempt login.

**First setup:** while the system is unclaimed, the kernel prints a private setup token to its
terminal. Open the local IAUT address and enter the token within 10 minutes. Creating the first
admin consumes it and authorizes that browser. Keep the token and logs containing it private.
Once claimed, new browsers normally need a connection invitation from an authorized device.
Keep more than one device authorized. If all devices are lost, the host operator can explicitly
enable [device recovery](deploy/README.md#recovering-a-lost-device) without deleting accounts.
A lost setup response or unavailable browser storage can also leave the new system without a
usable device key.

## Run and visualize the UI

**Through the kernel (normal use).** (If `/` shows `404 page not found` or a "no web app configured" note, `web_dir` is missing or the web app isn't built. Paths in `iaut.json` are relative to where you start `./bin/iaut`, so run it from the repo root or use an absolute path.) Build the web app once (see *Production build*), set `"web_dir"` in
`iaut.json` (the example already does) and open the kernel's address, e.g. http://127.0.0.1:8080 or
`http://<server-ip>:8080`. The app is then bound to that system: no system picker, the sidebar shows
the system name. After first setup, new browsers need a connection invitation before sign-in.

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

The **Devices** page (the landing page) shows one generic card per approved device:
toggles, sliders, buttons and read-outs are picked from each IO's type. Admins
use **Add discovered devices** to review discoveries from installed drivers, select a driver and
confirm adding a device. Approvals persist across restarts. Matching reliable
physical identifiers groups discoveries across drivers; devices without shared
identifiers cannot be automatically deduplicated. Values update live over
`GET /api/v1/events` (Server-Sent Events). Admins can place a device in a zone;
users only see and control devices their grants allow. With the dummy driver
enabled, add its `dummy-1` lamp to try it.

On upgrade, the first successful discovery snapshot of each previously configured
driver is imported as already approved to preserve existing controls and rules.
If a driver was offline during the upgrade, its import occurs when it reconnects;
devices absent from that snapshot will need approval if discovered later.

Driver authors can develop drivers in separate repositories. See the
[driver development guide](docs/driver-development.md) for the gRPC contract,
runtime options, local configuration, and the language-independent protocol checker.
On the **Drivers** page, administrators can configure drivers that provide a
form or an independently hosted page. Driver pages use their own authentication
and may not be reachable remotely. Each driver also receives a separate SQLite
database, but drivers are not sandboxed and their data is not encrypted.

### 3D house in Zones

The **Zones** page can switch between the simple view and a shared 3D house. The view choice
is remembered by each browser. An administrator can open **Set up or edit**, start from existing
zones, and use the scene's **Edit mode** to select/drag objects, change their color or device
link, rotate/delete them, and **Undo** up to 30 changes before saving. Arrow controls allow
small adjustments without dragging. The old room/item coordinate forms are not shown.
Select a linked item or use the device list below the scene for the same controls and permissions
as the Devices page. Non-administrators see rooms permitted by a zone grant or containing a device
they may read; other linked devices are hidden. Administrators can disable the feature for the installation in **App settings**;
disabling it preserves the saved house.
When a saved house has rooms, its compact preview opens the interactive scene; the house icon in
the top bar opens it directly from other pages. An administrator can also open a saved scan
before an illustration has been created.

Administrators can upload one scan per room or one scan of the entire house, as glTF 2.0 (`.glb`, or
`.gltf` with its `.bin` and images) or FBX (`.fbx` with its images). Several files can be selected at
once; each GLB, glTF or FBX becomes its own scan. FBX files are converted to GLB in the browser,
including their units; textures that were not selected are reported and left out. Remote resource
URLs are not loaded. A scan must be at most 512 MiB; compressed glTF requiring Draco, Meshopt or KTX2
decoders is not supported. The viewer can switch between the original scans and the editable
illustration, each in 3D or a top-down 2D view. Only administrators can view the originals.

Common items are drawn from a catalog of finished drawings, such as air conditioners, kinds of cars,
desks, drawers, lamps and outlets. The AI recognizes an item, picks its drawing and adapts size, colors and
the number of doors, drawers and the like; it composes only what the catalog does not have. To add a
drawing, describe it in `internal/api/house_catalog.json`, copy that file to
`web/src/app/features/zones/house-catalog.json`, draw it in `house-catalog.ts` beside it, and name it in the
language files. The advice that the AI follows for each group of items is in `internal/api/house_skills/`.

Devices that can scan a room:

- **iPhone or iPad with LiDAR** (Pro models), for example with [Scaniverse](https://scaniverse.com):
  the most convenient option. Export GLB or FBX.
- **Meta Quest 3 or 3S**, for example with
  [Room Scan Exporter](https://zoynctech.itch.io/room-scan-exporter-for-meta-quest-3): export FBX and
  select it together with its PNG textures.
- **Android and phones without LiDAR**: Scaniverse and similar apps work, but reconstruct the shape from
  photos, so walls and measurements are less accurate.

Include the floor and every doorway in the scan. A room is named after its file when the name is
meaningful (`living_room-scan.glb` becomes "Living room"); otherwise the model picks a natural name from
the contents. Existing rooms are never changed by the analysis of another scan.

When a new room is added to a house, it is first placed beside it and IAUT asks where it connects. The
model compares doors, floors and walls and suggests connections with a confidence and a reason; a
confident suggestion is previewed in the plan. You can choose another one, describe the connection in
words, select the two walls that meet (doors on them are aligned), move or turn the room, or **Keep aside**
for later through **Connection?** in the scan list. Overlaps are pointed out. Rooms turn in quarter turns.

The model chosen under **Model** works on the complete mesh. AI chat models cannot open a GLB file
themselves, so IAUT measures the mesh and gives the model tools to inspect it:

1. IAUT squares the scan to its walls and measures the main floor area, free-standing shapes, wall
   planes and colors.
2. The model names the numbered shapes in the floor plan and describes each wall view on its own.
3. In steps, it drafts the illustration and compares it with the scan, one wall at a time, correcting
   differences. It can request floor plans cut at any height, wall views with a metric grid, photos from any
   position, measurements, distances and raw triangles.

**Analysis depth** limits the steps after the survey (4, 8 or 14). Progress and the model's notes are
shown, and **Stop** keeps the current draft. The tools run in the administrator's browser, so keep the page
open. With a large local model, expect roughly 10 minutes for Quick and 15 to 20 for Standard.

The result is an editable layout of local primitives: rooms have a height and colors, and objects can
be composed of several shapes. No Poly Haven assets are downloaded. A new analysis keeps existing
objects unless **Start the illustration over** is selected, which still keeps items linked to devices.
Use the text prompt to adjust a draft, then review and save it. AI may propose new zones, which are
created on save. Device links are assigned in Edit mode; analysis never creates them, and linking does
not reassign the device's zone. The result is approximate and depends on the scan and the model;
choose one that understands images.

**Passthrough** is an alternative **Method** for OpenAI and Claude models, with an external API key or
through LiteLLM. Instead of answering requests for views and measurements, IAUT uploads the original scan,
its instructions and a small Python loader to the provider's code sandbox, and the external agent works
out the illustration on its own. It needs a separate confirmation each time it is chosen, because:

- the complete scan, including the photos of your home on its surfaces, leaves your network;
- IAUT asks the provider to delete the upload when the job ends, fails or is stopped, and reports when that
  is not confirmed, but working copies and logs can remain for 30 days or longer under your account's terms;
- the provider charges for tokens and possibly for running code, for several minutes up to an hour;
- a better result is likely with a strong model, not guaranteed. It arrives as an unsaved draft.

One job runs at a time, for scans up to 400 MiB. It stops if the page has been closed for five minutes.
Other providers and OpenAI-compatible servers do not offer the required file sandbox. See
[deploy/README.md](deploy/README.md#litellm-models) for LiteLLM. The main account can instead use an
[External Agent](deploy/README.md#external-agent), such as Claude Code, which works on the scan in a closed container
on the IAUT server and sends its provider what it reads.

**Something new in a room?** adds items from up to three photos of a selected room. The model matches
the photos to the illustration and adds what is missing. The server only accepts new objects in that
room: existing ones cannot be moved, changed or removed this way, and the summary mentions apparent
moves. Photos are sent to the selected model and are not stored.

Scans are stored on the IAut server until an administrator deletes them and are not included
in the database backup. Unchecking a scan keeps its rooms. A scan referenced by the saved house cannot be deleted until detached
and the house saved. Large remote uploads use chunks of at most 8 MiB. Incomplete uploads
are discarded when possible and abandoned chunks expire after 24 hours. If the selected model runs at
an external provider, explicit consent is required before the description, layout, photos and the
requested scan views and measurements are sent to it. The scan file itself is sent only by **Passthrough**.

Existing saved houses remain compatible; legacy asset-search fields are retained but are
not used by the simplified scene.

### Automations

Admins get an **Automations** page with a visual editor. Choose blocks from the
Triggers, Conditions, and Actions groups (*When a value changes*,
*At a time*, *Only if*, *Do*, *Wait*), drag them, then tap a block's bottom dot and the next
block's top dot to link them. **Test** simulates the rule against the current device state
without sending anything; **Save** stores it (the kernel validates the graph: needs a trigger and
an action, no loops). Enabled rules run inside the kernel; a rule cannot re-trigger itself within
one second. Rules act with the kernel's authority, so only admins can manage them
(`/api/v1/rules`, `/api/v1/rules/dry-run`, `/api/v1/rules/runs`).

On the Automations page, admins can create folders and use **Manage folder** to
rename or delete them, add rules from any folder, or remove rules to Unfiled.
Changes are saved immediately. Folders are shared across devices and only organize the list; they do not
change rule execution. Deleting a folder moves its rules to Unfiled without deleting
or disabling them. New rules start unfiled.

The **At a time** block also supports **Sunrise** and **Sunset**. The editor
automatically requests the browser device's location when either is selected.
Allow access while at home; the browser's time zone is used. When editing remotely,
check the home's location and time zone in the optional advanced settings. Browser
location access requires permission and a secure
context; the browser or operating system may use its own location services.
IAUT stores the coordinates in the rule and calculates solar times locally, so it
works offline and does not send coordinates to a solar API. Sunrise/sunset depend
on standard atmospheric assumptions, not local terrain or weather.

If coordinates are unavailable, the rule uses an explicitly approximate 06:00
sunrise or 18:00 sunset in the selected time zone and logs a warning when it
fires. If only one coordinate is provided, the rule is invalid. With valid
coordinates, days on which the selected event does not occur (such as polar
night) do not trigger. Weekday selection uses the rule's home time zone, including
daylight-saving changes; an empty time zone uses the kernel's local time zone.
Fixed-time rules retain their
existing kernel-time-zone behavior. Verify your clock, location, and time zone
before enabling a solar rule; do not rely on it for safety-critical control.

With a configured and connected local AI model, administrators can open **AI
assistant** in a new or existing rule. Discuss the rule in chat and the assistant
updates the unsaved graph in the editor. It can ask questions or explain the rule
without changing it. The editor sends the current graph and recent rule conversation
to the local model on each request; unrelated global chat is not sent. If you edit
the graph while a response is pending, that response is not applied. Review and test
the changes, then **Save** them yourself. Existing rules keep their enabled state:
saving an enabled rule changes the running automation.

Editor assistance includes known offline devices and supports AI prompt blocks and
branch merges in addition to the usual triggers, conditions, commands and delays.
The model is instructed to infer a uniquely matching device or compatible input from
informal descriptions, and to ask when there are multiple plausible matches or an
essential detail is missing. Inferences depend on the model; review the selected
devices and controls in the draft.
An action reached by multiple active paths runs once per path.
IAUT validates the resulting graph and device references, and simulates it without
sending commands. Button actions are not generated. External-only AI is not used.
The model sees the device catalogue (identifiers, labels, IO types, values and
ranges); values for offline devices may be stale. Rules saved manually in the editor
execute with kernel authority when enabled; a generated draft is not itself a
permission boundary.

Administrators can also ask web chat or a linked Telegram bot (including a voice
message) to create a persistent automation. The assistant shows every block and link,
plus a current-state simulation in web chat; Telegram shows a structured text graph,
not an image. Review all branches: a simulation may not follow every branch. Drafting
does not save or run the rule. Use **Save disabled for editor review**, or Telegram
`/save CODE`, to save the exact draft disabled. If an admin later enables that rule
manually, it is an ordinary kernel-authority rule.

In AI control mode, a draft may instead be activated directly after explicit
confirmation only when every read is Low or Medium and every write is Low. The
confirmation is bound to the account and channel/session, expires in two minutes,
and is single-use. AI-activated rules retain a persistent safety guard even after
editing or restarting: each run and device write rechecks the owner is an active
admin, AI control is enabled, the rule is still enabled and unchanged, and its
devices, permissions, graph and input levels remain eligible. If a check fails,
the affected run stops; prior writes are not undone. Ordinary manually authored
rules are unaffected. Query-only mode permits drafting and saving disabled, not
AI activation or guarded execution. The Low/Medium read limit is specific to
AI-activated rules; input AI levels otherwise remain an actuation policy.

### Choosing AI models

**AI assistant** offers two connections (or none, the default):

- **Local endpoint**: an AI server you run. **LiteLLM** is recommended because it can combine local
  models and external providers behind one address; other OpenAI-compatible servers also work. A
  direct **Ollama** connection is available too. The default Compose deployment includes an
  authenticated, internal-only LiteLLM whose address is set by the deployment.
- **External API key**: one OpenAI-compatible provider.

Settings saved with the former "Local AI + external provider" mode are read as **Local endpoint**;
that mode never contacted the external provider.

IAUT lists the endpoint's chat models. The chat shows the name of the model in use and lets each
person switch; the 3D house editor has its own choice. Both are remembered per browser. The **Default
model** in the settings is preselected in chat and used by Telegram. If it is left on Automatic and
LiteLLM has `light` and `heavy` aliases, chat preselects light and the 3D house preselects heavy.
Without an explicit choice, complex requests and rule drafts use heavy.

Each model is marked **Local** or **External**. For LiteLLM this comes from the configured provider and
address; models whose location cannot be determined are treated as external. External models behind a
local endpoint need approval once per page session in chat, and through a checkbox in the house editor.
Rule drafts and AI prompts in automations always stay on local models. Model selection does not
add shell access or driver-building tools, and device approvals remain separate.

If heavy is unavailable, the browser asks before retrying with light. No silent fallback is
configured. See [LiteLLM configuration](deploy/README.md#litellm-models).

### AI assistant (optional)

Language and light/dark/system theme preferences live in **App settings** at the bottom of the
left navigation, including on phones. These preferences stay on the current browser.
The account badge and its menu are unchanged.

AI is optional and disabled by default. For the default LiteLLM deployment, select
**Local endpoint** in **AI assistant**, verify the displayed LiteLLM endpoint,
**Save**, then **Test saved connection**. No API key is entered here.
For a native installation without LiteLLM, select **Local endpoint** and the **Ollama** type, set the
Ollama address (`http://127.0.0.1:11434`) and an installed model (`qwen3.5:9b` is a good starting
point for a desktop RTX 5080), **Save**, then **Test saved connection**. The address is relative to
the kernel host: if Ollama is on Windows and IAUT is in WSL, localhost depends on WSL networking;
use an address reachable from the kernel without exposing Ollama publicly. Install a model with
`ollama pull qwen3.5:9b` if it is not already available.

The **AI assistant** page contains configuration only. When the selected model is reachable, an
**AI chat** icon appears at the top right on desktop, tablet and phone. Click it to open/close the
dedicated chat panel; its close button or Escape also closes it. Replies, drafts and pending
confirmations survive closing/reopening and navigation within the app. They are held in memory
only and cleared on reload, sign-out or system/account change. Web chat is available to
**admins and regular users, not guests**.
Device reads and commands follow the signed-in account's permissions and input AI safety policy.
AI configuration and connection tests remain admin-only.

Web chat asks the model to reply in the user's language and remembers the model's language
selection for that chat until reload, sign-out or a system/account change. A clear language switch
updates it; short or ambiguous messages use the previous language. To understand follow-up requests,
up to eight recent chat messages (each truncated to 500 characters) are sent to the configured model,
including an external provider if selected. Confirmation tokens are not automatically included. History is untrusted
context, never approval; each Medium action requires a fresh decision. This does not change the app language. Language
recognition and translated replies depend on the selected model; kernel-generated status and error
messages are not translated by the model.

The icon checks model availability on sign-in, every 30 seconds, and after saving/testing AI
settings. `GET /api/v1/ai/status` uses Ollama's `/api/tags` or an external provider's `/models`
endpoint to verify the configured model is listed; this sends no device data and runs no inference.
External providers must support model listing for the global chat icon. The explicit connection
test still performs real inference. If availability is lost, the panel closes unless a confirmation
is pending or a sequence is running. Review proposed commands and choose **Confirm** or **Deny**; denying
invalidates the request without sending commands. Confirmations expire after two minutes and remain
subject to current permissions and safety settings, even if the model becomes unavailable. Decide
the pending request before sending a new chat message.

**Short device sequences (web chat).** In a control-enabled AI mode, try “Turn the Dummy lamp
on, wait 500 milliseconds, then turn it off.” Review the ordered steps and confirm before any
write. The job runs in the background, shows progress, and can be cancelled in chat. Any writable
input with effective **Low** AI security is eligible, regardless of device type, without driver
opt-in. Medium and High inputs reject the whole sequence. Drivers must report synchronous completion
and may request a longer delay via `ai_sequence_min_gap_ms`.

Each job allows up to 100 writes across **50 distinct devices**, up to seven writes per input, with
at least 500 ms between writes to the same input (or the driver's minimum if greater), up to 12
seconds of waits, and a 15-second execution deadline. IAUT allows one active job per account, two
system-wide, and three starts per account per minute. Only Low inputs may participate;
all timed jobs require confirmation, even for Low inputs. Each write rechecks session authorization,
device permissions, and input policy. A competing command on a reserved input stops the job, as does
a failure or cancellation. Completed writes are not rolled back; check the device if a command was
in flight. Requested delays are not precise physical timing guarantees. Jobs are not saved or
replayed, and Telegram, conditional logic, and recurring schedules are not supported by this runner.

The kernel sends the user's question and only their permitted device catalogue/current state.
Queries return text. In control mode, each writable input has a driver-suggested AI security level:

| Level | AI behavior |
|---|---|
| 1 — Low | May execute directly, within the user's control permissions |
| 2 — Medium | Requires explicit confirmation |
| 3 — High | Cannot be controlled by AI, even with confirmation |

The kernel checks the **whole proposed action** before sending any command. Any High input blocks
the whole action; otherwise any Medium input holds **all** commands for confirmation; only
all-Low actions execute directly. Unspecified/invalid suggestions from old drivers default to
Medium. The dummy lamp suggests Low for its power switch.

The gear on a device card lists all of the device's inputs and outputs. Each account chooses there
which ones its card shows; this hides them from view only and changes no permission. Click the
device's name there to rename it for everyone; this needs permission to control the device.

When AI is enabled, administrators see **AI security** on device cards with writable inputs.
The modal changes the shared per-input policy, or resets it to **Use driver suggestion**.
Overrides persist in SQLite across restarts/re-discovery and are independent of driver defaults.
Only admins may edit this policy so ordinary device control cannot lower the shared security
level. This is an **actuation** policy, not a read-access restriction. Manual commands, user/zone
grants, and explicitly authored automation command blocks retain their existing behavior.

Driver authors: set `IO.ai_security_level` (protobuf field 6) to
`AI_SECURITY_LEVEL_LOW`, `AI_SECURITY_LEVEL_MEDIUM` or `AI_SECURITY_LEVEL_HIGH`.
Commandable IOs are in `Device.outputs`; when an ID also appears in `Device.inputs`, the writable
output's suggestion wins. Both discovery and device-added events carry the suggestion.
Older drivers remain wire-compatible; `0`/unknown values become Medium rather than Low.

**Confirm commands** executes the entire proposed action only after rechecking the current account,
permissions, input security, device availability and AI settings. A newly High input blocks even
a pending confirmed proposal. Confirmations expire after two minutes, are single-use and
bound to the user and channel/session. Up to five commands per proposal and two simultaneous
model requests are allowed. Drivers may accept commands asynchronously; a submitted command is
not yet proof of the final device state. A failed multi-command execution can have partially
completed; inspect the devices before retrying. General web chat does not retain a conversation transcript; name the device explicitly.

The *AI prompt* automation block uses the rule creator's current permissions, runs read-only,
requires local AI and stops its branch on failure. Dry-run never contacts a model. Ordinary
command blocks retain the existing kernel-authority behavior described above.

External mode supports **OpenAI-compatible** chat-completions endpoints, not the native
Anthropic Claude API. *Local + external provider* currently stays local: automatic escalation
is deliberately unavailable, with no silent cloud fallback. *Full control* currently has the
same input-policy-controlled capabilities as control mode; generating/installing drivers is
not implemented.

#### GPU memory history

Administrators can open **AI assistant > GPU memory history** to inspect Ollama and
Whisper requests, including their outcome, duration, per-GPU memory timeline and sampled
peak. History and samples persist in IAut's database for **30 days**; expired entries are
hidden immediately and deleted at startup and hourly. No prompts, audio or user identities
are saved in this history. External-provider inference and availability checks are not tracked.

Each request includes a start marker with a millisecond timestamp and its trigger (web
chat, Telegram text/voice, automation, house proposal, rule editor or connection test).
The trigger is a fixed label, never the prompt or transcript. Older records show
**Trigger not recorded**.

Enable the optional read-only NVIDIA collector with NVIDIA Container Toolkit installed:

```sh
docker compose -f compose.yaml -f compose.override.yaml -f deploy/compose.gpu-history.yaml up -d --build iaut gpu-metrics
```

Omit `-f compose.override.yaml` if no local override exists. Keep the same files on later
Compose invocations. The override sets `IAUT_GPU_METRICS_URL=http://gpu-metrics:9108/metrics`
for IAut. Non-Docker installations may set this variable to a trusted internal collector
running `node deploy/gpu-metrics.cjs`. Do not expose the collector on a public network.
The collector sees all host GPUs but only needs NVIDIA's `utility` capability, not compute
access. It does not change Ollama or Whisper's GPU selection. WSL readings include Windows
GPU allocations.

Snapshots are taken approximately every 250 milliseconds during inference, plus a final snapshot.
GPU polling and new history records are task-triggered: they start with an Ollama or Whisper
request and stop when its recording finishes. Idle health checks only check the collector
process; they do not query NVIDIA or store samples. The hourly 30-day retention cleanup
still runs independently.
They show **total GPU memory used by all processes**, not memory attributed to a specific
model. Concurrent requests share GPU usage; short peaks between samples may be missed.
The collector must run on the inference host; it cannot measure GPUs on another machine.
Missing or unsupported readings appear as unavailable, never as zero. Collection failures
do not block inference and are reported in the history and IAut logs. Select **Refresh
history** to see completed or still-running requests; **Older requests** pages through history.

#### Personalization and privacy

For each admin or regular account, AI personalization is enabled by default and shared across
web and Telegram chat. The model may learn an explicitly requested form of address, response
style, tone, temperature unit, or lighting preference, and classify requests into broad topics
with UTC-hour counts. These are constrained categories, not an unrestricted record of every
preference; learning depends on the selected model. Full conversations and confirmation codes
are not stored in this profile. It is context only, never permission or approval to act.

In **My account**, turn personalization off to pause its use and learning without deleting it,
or select **Clear memory** to delete the current profile. Clearing does not disable future
learning. Telegram `/clear` clears that chat's short-term conversation, not this profile.
The profile is stored in the IAUT SQLite database without encryption at rest and is included in
database backups; clearing it does not erase existing backups or guarantee secure erasure of disk
contents. It is sent to the configured model endpoint when personalization is enabled, including
external providers in external mode. Protect the database, backups, and model endpoint accordingly.

#### Telegram text and voice

1. Create a Telegram bot using **@BotFather**. Use one IAUT polling instance per bot; disable an
   existing webhook or other poller before connecting it.
2. Enable Telegram under **AI assistant**, paste its bot token and save. IAUT starts outbound
   long polling automatically; no inbound ports, tunnel or public hostname are needed.
3. Each user opens **My account** (admins can also use **AI assistant**), creates a link command
   and sends `/link CODE` in a **private** chat with that bot. Codes expire after ten minutes
   and can be used once. Normal users do not need access to administrator settings.
4. Ask a question or request a change. All-Low actions execute directly, including voice requests.
   If any input is Medium, inspect all proposed inputs and tap **Confirm** to approve the whole
   proposal, **Deny** to discard it, or send the separate short command (for example `/confirm 1`)
   within two minutes. Each number identifies one proposal and is not reused. Inputs are checked
   together, then commands are sent sequentially; if a command fails, earlier ones may have completed.
   High blocks the whole action. Telegram keeps up to 200 recent exchanges in memory for 24 hours
   after the latest exchange by default, scoped to the linked account and private chat. Administrators
   can adjust these limits under **AI assistant**. History is capped at 64 KiB per chat, so fewer long
   exchanges may fit; longer prompts can increase model latency and provider costs. `/clear` forgets the
   conversation and cancels pending confirmations. History is also cleared on restart, unlink,
   AI configuration changes, or on the next request after permissions change; it is not saved to the database. Recent
   conversation is sent to the configured AI provider along with the next request. Telegram remembers
   the chat language; built-in messages currently
   support English and Portuguese. Voice
   confirmation is not supported for ordinary device commands. Automation drafts include an image
   of their graph when possible; the text remains available if image generation or upload fails.
   Diagram labels may be shortened, so review the full text before confirming. For an eligible
   automation draft only, send `/confirm CODE` or say `confirm automation CODE` (or
   `confirmar automação CODE`); speak the eight digits individually if needed. Wrong codes
   are limited to five attempts. A linked Telegram account authenticates the chat, not the
   speaker, so anyone able to send from that account can approve. `/help` shows usage;
   `/unlink` removes that chat's binding.
   **Revoke my Telegram connections** in IAUT invalidates all Telegram bindings/link codes
   for that account. Disabled users and removed permissions are enforced on subsequent requests.
5. Optional voice: enable a messaging bot to reveal the separate **Voice setup** card in
   **AI assistant**. Its model field accepts your service's exact model ID; there is no fixed
   model allowlist. Save applies these fields together with the AI and bot settings.
   **Test saved service** checks the corresponding `/models` endpoint for the saved model
   (five-second timeout, no redirects or audio uploads). It verifies reachability and model listing,
   not actual transcription. The full transcription URL must end in `/audio/transcriptions`;
   services without compatible model listing cannot pass this check.
   Separately run a trusted speech-to-text service supporting the OpenAI
   multipart transcription API. Configure its **full** URL, for example
   `http://127.0.0.1:8000/v1/audio/transcriptions`, and its model identifier. Ollama does not
   itself provide this transcription API. Audio is limited to two minutes/10 MiB and processed
   in memory; IAUT does not persist the audio. Replies are text only.

The pipeline is **private chat -> linked account -> optional transcription -> model proposal ->
input-security check -> confirmation when needed -> permission-checked commands -> audit**. Unlinked senders cannot invoke
inference or download/transcribe voice. Telegram account bindings and polling offsets survive
restarts; pending link codes and command confirmations do not. Messages queued for over two
minutes are ignored. Updates are persisted before handling (at-most-once): a crash/network error
can lose a reply or request, but the update is not replayed into a physical command. Check kernel
logs for polling/transport failures.

Local models/transcribers keep inference local **only when their configured endpoints are local**.
Telegram still transports messages/audio through its cloud; this is not fully local messaging.
Bot tokens and provider keys are write-only through the API, but currently stored in the local
database, not encrypted at rest; protect the database and backups. Never share link/confirmation
codes. WhatsApp Business webhooks, spoken replies and agent-driven
driver authoring are future work, not supported by this connector.

Tests use fake model/Telegram/transcription services. An optional localhost-only integration test
verifies a query, Medium confirmation and direct Low **synthetic** device commands:

```sh
IAUT_OLLAMA_LIVE_TEST=1 go test -v ./internal/api -run '^TestOllamaLiveWorkflow$' -count=1
```

### Several systems (standalone app only)

A standalone app can be paired with more than one IAUT system (home, holiday house, ...). Give each
kernel a name with `"name"` in `iaut.json` (defaults to the hostname). **Switch environment** (top of
the sidebar) opens the picker, where you add a system by pasting its address or an
`iaut://pair?url=https://host` link, or by scanning a QR code (browsers with `BarcodeDetector`). Each
system keeps its own session; with a single paired system the app opens it directly. Kernels expose
`GET /api/v1/system` (`{id, name, publicUrl}`) and answer CORS for this. The app detects "served by a kernel"
by probing that endpoint on its own origin.

After opening the host-issued setup link, create the first admin account. Afterwards administrators
manage users, per-zone permissions, zones and connection invitations. All administrators have the
same access to automations and other admin features. Role changes appear in open sessions after
the next account refresh (normally within 30 seconds or when returning to the app). The first
account is the primary account and cannot be deleted. For older databases, IAUT identifies it
from the original setup audit record; if that record is unavailable, user deletion is disabled
until it can be identified. Restoring a backup that includes that record allows the migration to
identify it, but a restore can roll back other data.

In Users, administrators can set per-device overrides to inherit existing zone and device grants,
deny access, allow viewing, or allow control. An override replaces inherited access for that device,
even if it narrows a zone grant. Existing direct device grants remain intact when an override is
removed. Administrators retain full access and guests cannot control devices.
Requests enforce changes immediately; open device views refresh on the next device event or
normally within 25 seconds.

On the Zones page, use the arrows or swipe to browse the zone carousel. Administrators can rename
zones and add, move or remove devices. Renaming
preserves the zone's device assignments and grants. Moving or removing a device can change who
can see or control it through zone permissions. Users see only devices they are permitted to read,
and individual controls remain subject to their control permissions.

### Remote access (optional, no open ports)

Everything works on your home network without this. To reach the system from any device, anywhere,
admins open **Connections** and turn on a **Cloudflare Tunnel**: the kernel runs `cloudflared`,
which keeps an *outgoing* connection to Cloudflare, so no router port is opened and HTTPS ends at
Cloudflare's edge.

1. Install `cloudflared` on the machine running the kernel (Raspberry Pi, Ubuntu and WSL all
   work): https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/.
   If it is not in `PATH`, set `"cloudflared": "/path/to/cloudflared"` in `iaut.json`.
   Container installations can include it during setup or add it later with the
   [Compose build target](deploy/README.md#optional-cloudflare-tunnel-support).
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

1. An administrator opens **Connections**, selects the account to invite and checks the detected
   LAN address. IAUT uses the listener's private address or the default-route private IPv4 address
   for a wildcard listener. It cannot detect a LAN address on a loopback-only listener.
   If detection is unavailable or selects the wrong interface (for example with Docker, WSL, VPNs,
   or multiple networks), enter a reachable LAN address manually; the listener and firewall must
   actually allow connections. A manual entry overrides detection while the page is open and is
   reused when automatic detection is unavailable. Do not use `localhost` for another device.
   After initial authorization and sign-in, regular users and guests can also open **Connections**
   to invite their own additional devices. They cannot select other accounts, change tunnel settings,
   or manage other accounts' device keys; their own keys can be removed under **My account**.
2. The page shows **one QR**: a local browser link if the tunnel is not online; otherwise a public
   browser link carrying the local address too. A new code replaces the previous QR for that account.
3. Scan it with the device's normal camera. There is no separate launcher. The link opens this
   system's own interface, exchanges its **single-use, 10-minute invitation** for a
   device key, removes the invitation from the address bar, then enables account login.

Secrets are in the URL fragment (`/#connect?...`), not query strings sent to the server. Keep
invitations private; they authorize a device, not a logged-in session. New codes work locally or
remotely: trust comes from possession of the invitation, not matching the home's public IP.

The server refreshes its detected LAN address on authorized system, invitation and handoff responses, allowing
paired clients reached remotely to learn changes before offering a local connection. A manually entered
address is used in the invitation when detection is unavailable. Automatic detection is best effort;
container bridge addresses are not advertised as host LAN addresses.

Opening a public invitation authorizes that browser at the public address first, even when the
local network is reachable. The system's web page does not switch origins automatically. **Open locally**
requests a separate handoff; **Stay remote** hides the local option for the rest of that browser
tab's session, including after reload.

Local and public websites have separate browser storage. Switching to local uses a fresh one-time
handoff invitation, not a permanent key in the URL; you may need to sign in again there. Local HTTP
traffic is unencrypted: use it only on a trusted LAN. No local HTTPS is added.

Without internet or a working tunnel, a public QR cannot load its page to perform local detection.
The panel also displays the local address: a previously authorized local browser can use it directly.
An unrecognized browser still needs a connection invitation from an authorized device.

A key is managed under the invited account, but authorizes the browser to attempt login with
**any account** on that system, locally or remotely. Sign out and sign in with another account to
switch; permissions always come from the signed-in account, never the invitation owner.
Signing out retains device authorization. A local handoff uses the signed-in account when present.
The key lasts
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

If a browser was open while the frontend was rebuilt, an older page may request a removed JavaScript
file. Use **Reload** in the page-load warning (or reload the browser) to load the current app. Use a
production build for the installed PWA; development builds do not include its service worker.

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
- `site/` public website and demo, see [site/README.md](site/README.md)

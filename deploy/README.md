# Container installation

## Requirements

- Linux (Ubuntu, Raspberry Pi OS 64-bit, or WSL2), Docker Engine/Desktop and Docker
  Compose v2 with `up --wait` support, Bash, and Python 3.
- Access to Docker granted by the machine administrator. The wizard never installs
  Docker, changes socket permissions, adds groups, or alters firewall rules.
  Docker access is effectively host-root access.
- Internet for the initial image, dependency, and selected model downloads.
- For NVIDIA Ollama or bundled Whisper GPU inference: a compatible NVIDIA driver and
  NVIDIA Container Toolkit, or Docker Desktop's supported WSL GPU integration. The
  wizard configures GPU access; it does not install drivers. Voice defaults to CPU.

IAUT is built locally, from this checkout or by its updater (see Updates). The multi-stage image includes the compiled UI,
kernel, and dummy gRPC driver, and runs as UID/GID 10001, not root. The Go, Node,
runtime, Ollama, Speaches, and optional cloudflared images are pinned by digest. Their manifests include
Linux amd64 and arm64; actual Pi/GPU execution must be verified on the target.
Large Ollama models are generally unsuitable for a Pi: choose a smaller model or
an AI service running on a separate machine.

The generated JSON is secrets-free and readable by the container's non-root UID.
Its containing directory, environment file, and helper remain private. Do not add
bot tokens or API keys to this JSON; configure credentials through IAUT instead.

## LiteLLM models

Chat and Telegram receive the server's current date and time with each request.
They use the IAut process timezone by default (often UTC in containers). Set
`IAUT_CHAT_TIMEZONE` on IAut to an IANA timezone such as `Europe/Lisbon`
to show another timezone; this does not change automation scheduling. An invalid
timezone prevents chat requests rather than silently reporting the wrong time.
The timestamp is also sent to the configured AI provider for external models.

LiteLLM starts with the normal Compose deployment (no profile), with no host port.
The setup wizard generates a private `IAUT_LITELLM_KEY` in
`deploy/generated/.env`, shared only by IAUT and LiteLLM. For an existing/manual
deployment, generate a strong `sk-` key (for example with Python `secrets.token_hex(32)`)
and save it in that private environment file. Do not commit or share it.
The proxy refuses startup without its key; authentication is not disabled.

Edit the private environment file, then recreate `litellm` and `iaut` using the
generated Compose helper. Preserve your other installation settings:

```dotenv
IAUT_OLLAMA_API_BASE=http://ollama:11434
IAUT_LIGHT_MODEL=qwen3.5:9b
IAUT_HEAVY_MODEL=
IAUT_HEAVY_EXTERNAL=false
IAUT_HEAVY_API_BASE=
IAUT_HEAVY_API_KEY=
IAUT_HEAVY_CONTEXT=32768
IAUT_HEAVY_THINK=
IAUT_LOCAL_MODELS=
IAUT_EXTERNAL_MODELS=
IAUT_EXTERNAL_API_BASE=
IAUT_EXTERNAL_API_KEY=
```

The last four add choices to IAUT's model selectors. `IAUT_LOCAL_MODELS` is a comma-separated list
of installed Ollama tags. `IAUT_EXTERNAL_MODELS` lists provider-prefixed LiteLLM names, such as
`openai/<model>,openai/<other-model>`, that share one API key; the address is only needed for a
custom provider. The key reaches only the proxy.
Without a key (or a custom address) these models are not offered. The key serves every administrator and regular user.

`IAUT_OLLAMA_API_BASE` must be reachable from the proxy; a host Ollama relay may
instead require `http://host.docker.internal:11435`. For local heavy, set
`IAUT_HEAVY_MODEL` to an **installed Ollama tag**, without the `ollama_chat/` prefix.
An optional `IAUT_HEAVY_API_BASE` selects a different local Ollama server.
No heavy model is downloaded automatically.

On WSL mirrored networking, Windows Ollama can instead be reached from a
host-networked LiteLLM at `http://127.0.0.1:11434`. To avoid exposing the proxy on
every WSL interface, set `IAUT_LITELLM_BIND=host.docker.internal`, direct IAUT to
`http://host.docker.internal:4000/v1`, and change LiteLLM's health-check URL to
`http://host.docker.internal:4000/health/liveliness`. Ensure this hostname resolves
to an address actually bound on the Docker host. Host networking shares the host's
network namespace and is less isolated than the default bridge network; retain
the LiteLLM master key. This route depends on WSL mirrored localhost forwarding
and may not work with other networking modes.

Local aliases set Ollama's per-request `keep_alive`: **20 minutes for light**
and **10 minutes for heavy**, measured from the end of the last request.
These are idle unload timers, not delays before responding. A new request resets
the timer; switching models under the one-loaded-model limit can unload the
previous model sooner. External providers do not receive Ollama's `keep_alive`.
Local aliases request context windows of 8,192 tokens for light and 32,768 for heavy and
additional local models, which 3D house analysis needs for its images and notes. Set
`IAUT_HEAVY_CONTEXT` lower if heavy does not fit in memory; Ollama silently drops the start of longer prompts.
Reasoning models can think for minutes before each answer. `IAUT_HEAVY_THINK=false` turns that off, which
makes multi-step house analysis practical on modest hardware; empty keeps the model's default.
Larger contexts use more memory; external providers do not receive this Ollama setting.

The bundled Ollama service sets `OLLAMA_MAX_LOADED_MODELS=1`, so light and heavy
models share a single loaded-model slot. Switching models may require unloading
one and loading the other, increasing latency. This limits loaded models, not
parallel requests for the same model, and does not limit Whisper.
After changing this setting, recreate a running bundled Ollama with
`./deploy/generated/compose.sh up -d ollama`.

For an existing Windows Ollama installation, set the variable on Windows, not on
LiteLLM or the WSL relay:

```powershell
[Environment]::SetEnvironmentVariable("OLLAMA_MAX_LOADED_MODELS", "1", "User")
```

Quit Ollama from its system tray menu, then relaunch it so its process inherits
the updated environment. If running `ollama serve` manually, stop that server and
start it from a new PowerShell window with
`$env:OLLAMA_MAX_LOADED_MODELS = "1"` set before `ollama serve`.
If Ollama runs as a service under another account, configure that service's
environment instead. IAUT's Compose setting does not change an external server.

For an external heavy provider, set `IAUT_HEAVY_EXTERNAL=true`,
`IAUT_HEAVY_MODEL` to LiteLLM's provider-prefixed name (for example
`openai/<model-name>`), and its API base/key. The same external flag is supplied to
both services. Only the proxy receives the external key. Browser task consent is
required before sending prompt, authorized context or images; rule drafts never
use external heavy. Existing explicitly selected external AI mode is unchanged.

The 3D house's **Passthrough** method uploads a scan to OpenAI or Claude through LiteLLM's
`/openai_passthrough` and `/anthropic` routes. It is offered for models named `openai/...` or
`anthropic/...` that use the provider's official address; leave the API base empty for these. The bundled
proxy configuration allows this for their keys. In your own LiteLLM, set `use_in_pass_through: true` in the
model's `litellm_params`, or define `OPENAI_API_KEY` or `ANTHROPIC_API_KEY`. With several keys for one
provider, LiteLLM uses the first one marked this way for every passthrough request.

### External Agent

The External Agent is an agent program that IAUT calls directly, without LiteLLM, for the **main account only**. Claude
Code is the one available now. It uses that person's own Claude plan, for their own use. They sign in to Claude Code
themselves, outside IAUT, and are responsible for how it is used, including not letting anyone else use their IAUT
account. Read [Anthropic's terms](https://code.claude.com/docs/en/legal-and-compliance) first.

Include the container from `compose.override.yaml`:

```yaml
include:
  - deploy/compose.claude-agent.yaml
services:
  iaut:
    environment:
      IAUT_AGENT_URL: http://claude-gate:8090
      IAUT_AGENT_KEY: "${IAUT_AGENT_KEY:-}"
    networks: [default, agent-link]
```

Put a random `IAUT_AGENT_KEY` of at least 24 characters in the private environment file; the container accepts only
requests with it. After starting the containers, sign in with Claude Code's own login, which only its container stores:

```bash
deploy/generated/compose.sh exec claude-agent claude auth login
```

Then turn it on under **AI assistant > External Agent**, which also shows the connection and sign-in state. It appears
as a model in the main account's web chat and 3D house. IAUT refuses every other account, including other
administrators. Telegram, rules and step-by-step house analysis do not use it. Other accounts use external AI through
models with an API key.

In chat it receives what any external model does, after the same confirmation, and can only propose device actions,
which follow IAUT's security levels and approvals. A scan gets its own folder, deleted afterwards. The agent can run
commands and read files there, but its commands have no network and cannot read the login. The container reaches only
Anthropic, through `claude-gate`: not the internet, the host, the home network or devices. To sign out, run
`claude auth logout` in the container.

IAUT shows the underlying model name of the `light` and `heavy` aliases, and every other chat model
by its LiteLLM name. Speech, embedding and image models are not offered. Availability checks do not
run inference and do not prove that an upstream model is loaded or reachable. The AI settings UI
shows the read-only endpoint from `IAUT_LITELLM_URL` and a **Default model** selector; the explicit
connection test runs a short inference with that model. Local endpoint values saved earlier are preserved
but unused while the deployment sets the address. Installations without it can enter their own LiteLLM or
Ollama address in the UI.
Whisper remains a separate inference service. To route speech locally through LiteLLM,
set `IAUT_WHISPER_MODEL` to its installed/downloaded faster-whisper model ID and
`IAUT_WHISPER_API_BASE` to the Speaches `/v1` base reachable from LiteLLM. This adds
the `speech` alias in `audio_transcription` mode, with no automatic external fallback.
Set `IAUT_TRANSCRIPTION_MODEL=speech` on IAut to use the proxy's authenticated
`/audio/transcriptions` endpoint for video narration, voice messages and availability checks.
The proxy key is never returned to the browser or sent to a different speech endpoint.
This environment setting overrides the effective speech endpoint/model without overwriting
the saved direct-service settings; removing it restores those settings.

For example, `compose.override.yaml` can assign Whisper to the same GPU as Windows Ollama,
such as an RTX 3060, using `int8_float16` and large-v3-turbo
(`deepdml/faster-whisper-large-v3-turbo-ct2`). Whisper then unloads after each request
(`WHISPER__TTL=0`) to release GPU memory before Qwen runs. Its port 8001 is published
only on host loopback, because the host-networked LiteLLM cannot resolve the bridge
service name. IAut still reaches the authenticated proxy through `host.docker.internal`.
Concurrent requests can still compete for GPU memory; idle unloading is not a global
GPU scheduler. No Windows driver or Ollama model setting is changed.

Unavailable heavy never silently uses light: the web chat, rule editor and house
proposal UI require explicit per-task confirmation. Reasoning approval never
approves device commands. Telegram can request heavy with `/heavy <task>`; after
an unavailable-heavy warning, `/light <task>` explicitly permits a light retry for
that task. Telegram and automations do not silently
grant external consent or fallback. Use the browser for external-heavy consent.
The AI harness still has no shell or driver-installation tools.

LiteLLM's health check tests process liveness only, not inference. Generated proxy
configuration is in tmpfs, has no inline provider secrets, and disables message
and spend logging and telemetry. Request-bound GPU history continues for local inference only.

## Optional system info driver

The IAUT image includes `systeminfo`, disabled by default. In the selected IAUT
JSON, set the `system-info` driver's `enabled` field to `true`. If the entry is
absent, copy it from `deploy/iaut.container.json`. For a guided install, edit
`deploy/generated/iaut.json`. Restart IAUT and approve the System info device
on the Devices page. See the [driver guide](../docs/driver-development.md) for
reading scope and sensor limitations.

GPU telemetry requires NVIDIA Container Toolkit or an equivalent supported GPU
integration. If the [GPU metrics collector](compose.gpu-history.yaml) is enabled, the
driver reads the GPU through it and IAUT needs no GPU access. Without the collector,
to give IAUT GPU access, merge the following into your private
`compose.override.yaml`, then recreate IAUT with the generated Compose helper:

```yaml
services:
  iaut:
    environment:
      NVIDIA_DRIVER_CAPABILITIES: utility
    deploy:
      resources:
        reservations:
          devices:
            - driver: nvidia
              count: all
              capabilities: [gpu]
```

This grants IAUT GPU device access; do not enable it unless needed and trusted.
It does not install GPU tooling or expose unavailable Windows temperature sensors.
Without supported GPU access, the driver continues to report other readings.

## MQTT devices

The IAUT image includes the [MQTT driver](../docs/driver-development.md#mqtt-driver) with
its own broker. If the `mqtt` entry is absent from your IAUT JSON, copy it from
`deploy/iaut.container.json`. Devices also need the port, which IAUT does not publish by
default because another program may use it. Merge the following into your private
`compose.override.yaml`, then recreate IAUT with the generated Compose helper:

```yaml
services:
  iaut:
    ports:
      - "0.0.0.0:1883:1883"
```

Set a device password under **Drivers > MQTT > Configure** to start the broker. It has no
TLS: keep port 1883 inside the home network. `0.0.0.0` keeps it off IPv6, where a router may
not shield it. Skip the port if you use another broker.

WSL with mirrored networking also blocks incoming connections in Windows. Allow the home
network once, in PowerShell opened as administrator:

```powershell
New-NetFirewallHyperVRule -Name IAut-MQTT -DisplayName IAut-MQTT -Direction Inbound -VMCreatorId '{40E0AC32-46A5-438A-A0B2-2B479E8F2E90}' -Protocol TCP -LocalPorts 1883 -RemoteAddresses LocalSubnet -Action Allow
```

## Guided setup

From the repository root:

```bash
./setup.sh
```

Choose the home name, local-only or trusted LAN access, browser port, optional
bundled or existing AI/voice services, and whether to include cloudflared. The wizard creates private, ignored files in
`deploy/generated/`. It does not modify native `iaut.json` or native `data/`.
AI defaults to **query-only**; Telegram credentials are configured afterward in the UI.
It validates selected models as well as container readiness and reports errors
instead of claiming that a merely running container is ready.

Existing service URLs must be reachable **from the IAUT container**. Container
`localhost` is not the host. `host.docker.internal` maps to the host gateway, but
a host service bound exclusively to host loopback may still be unreachable. Prefer
bundled services, or a separately secured, container-reachable service. The wizard
does not expose existing services or change their bind addresses automatically.

```bash
./setup.sh --defaults                  # port 8080, loopback-only, no AI or cloudflared
./setup.sh --configure-only            # generate/validate without starting
./setup.sh --defaults --configure-only # unattended configuration validation
./setup.sh --help
```

Configuration is never overwritten on rerun. Use the generated helper for the
installation's saved profiles, GPU override, and environment:

```bash
./deploy/generated/compose.sh ps
./deploy/generated/compose.sh logs --tail 60
./deploy/generated/compose.sh up -d --wait
./deploy/generated/compose.sh stop
```

If setup fails after generating files, fix the reported problem and resume using
the helper and the model-download steps below; do not delete data volumes to retry.

## Optional Cloudflare Tunnel support

The wizard can include a pinned `cloudflared` binary in the IAUT image. This
does not enable a tunnel; configure one later in **Connections** as described
in [Remote access](../README.md#remote-access-optional-no-open-ports).

To add it to an existing installation, merge this into the existing
`compose.override.yaml`, preserving all other customizations:

```yaml
services:
  iaut:
    build:
      target: iaut-cloudflared
```

Then rebuild and recreate IAUT:

```bash
./deploy/generated/compose.sh up -d --build --wait iaut
./deploy/generated/compose.sh exec iaut cloudflared --version
```

If remote access was already enabled in IAUT, its saved tunnel configuration
may connect as soon as the rebuilt container starts. Disable it in **Connections**
first if you do not want that. Removing the local build target and rebuilding
omits the binary unless `IAUT_BUILD_TARGET=iaut-cloudflared` remains set in the
generated `.env`; a wizard-selected target can be changed there to `iaut`.
For direct Compose, set `IAUT_BUILD_TARGET=iaut-cloudflared` and run
`docker compose up -d --build --wait`. Keep the selection for future rebuilds.

## Local Compose customization

`compose.yaml` is the shipped default. To customize your installation, create
`compose.override.yaml` in the repository root. It is ignored by Git and is never
created or overwritten by setup. Docker Compose merges it after the default;
the generated helper also loads it automatically, after any selected GPU overrides.
It can be added or removed after setup. Validate with
`./deploy/generated/compose.sh config --quiet`, then apply with
`./deploy/generated/compose.sh up -d --wait`.

Helpers generated before this feature do not load the override automatically.
Update an existing helper to add `-f compose.override.yaml` after its other
Compose files, or generate a new helper after safely moving the old generated
configuration aside. Preserve the existing configuration and environment values.

Direct `docker compose` commands without `-f` also load this override automatically.
When using explicit `-f` arguments, include `-f compose.override.yaml` last if it
exists. Compose paths are resolved relative to the first Compose file. Review
custom services and mounts carefully: an override can change container permissions
and access. Keep secrets in appropriate private storage, not in this file.

## Direct Compose usage

Minimal install:

```bash
export IAUT_LITELLM_KEY="sk-$(openssl rand -hex 32)" # keep it in a private .env to reuse it
docker compose config --quiet
docker compose up -d --build --wait --wait-timeout 240
```

Optional services:

```bash
docker compose --profile ai --profile voice up -d --build --wait --wait-timeout 240
docker compose exec -T ollama ollama pull qwen3.5:9b
docker compose exec -T whisper python -c \
  'import urllib.request; urllib.request.urlopen(urllib.request.Request("http://127.0.0.1:8000/v1/models/Systran/faster-whisper-small",method="POST"),timeout=1800).close()'
```

The pinned Speaches version does not use `PRELOAD_MODELS`. Downloading explicitly
through its API gives visible failures and persists the model in its cache volume.
For NVIDIA Ollama, use `-f compose.yaml -f deploy/compose.gpu.yaml` in every
Compose command. For bundled Whisper GPU inference, use
`-f compose.yaml -f deploy/compose.whisper-gpu.yaml`; include both GPU overrides
if needed, followed by `-f compose.override.yaml` if you have a local override.
The setup wizard offers Whisper GPU independently when bundled voice is selected.

In **AI assistant**, configure:

| Field | Bundled service value |
|---|---|
| Local model endpoint | `http://ollama:11434` |
| Local model | `qwen3.5:9b` (or the model you downloaded) |
| Transcription endpoint | `http://whisper:8000/v1/audio/transcriptions` |
| Transcription model | `Systran/faster-whisper-small` |

The wizard writes these as optional `initial_ai` settings, seeded atomically only
when there is no saved AI configuration. Changing this file does not override UI
settings on subsequent starts. Direct Compose uses the default no-AI config; enable
AI explicitly in the UI. Model availability checks do not prove inference or
transcription performance; test an actual query and voice note after linking Telegram.

Ollama and Whisper have **no published host ports**. They communicate with IAUT by
Compose service name, bypassing host-published AI port forwarding. These services
need outbound internet for model downloads; the network is intentionally not an
egress-blocked Docker `internal` network.

### Windows Ollama with Docker in WSL

When Windows Ollama listens only on `127.0.0.1:11434`, IAUT in a Docker container
cannot reach it at its own `127.0.0.1`. If WSL can reach that Windows listener at
`127.0.0.1:11434`, add this to the local `compose.override.yaml`:

```yaml
include:
  - deploy/compose.windows-ollama.yaml
```

If the override already has an `include` list, add the path to that list instead
of adding a second `include` key.

Run `docker compose up -d windows-ollama-relay` and set IAUT's local model endpoint
to `http://host.docker.internal:11435`. Select an installed Windows Ollama model
and save and test the connection. The helper uses host networking but listens
only on the Docker host-gateway address, not the LAN; other local containers
that can reach that address can also access Ollama. The Docker gateway mapping
must match IAUT's `host.docker.internal` mapping. If the gateway changes, recreate
both IAUT and the relay. This relay requires Ollama to be reachable from WSL's
localhost and does not make Windows Ollama start automatically.

## Initial browser access and LAN

IAUT requires authorization before login. While unclaimed, the setup wizard prints
the private setup token. For direct Compose usage, find it in the container output:

```bash
docker compose logs --no-log-prefix iaut
```

For guided installs, replace `docker compose` with `./deploy/generated/compose.sh`.
Open IAUT's local address and enter the latest token. It expires in ten minutes;
while the system is still unclaimed, restart just IAUT for a new one. Container
logs contain the token, so keep them private and avoid sharing them:

```bash
docker compose restart iaut
```

Creating the first admin consumes the token and authorizes that browser. Afterward,
authorize new browsers through a connection invitation from an authorized device.
If all authorized devices are lost, follow the recovery procedure below. A lost
setup response or unavailable browser storage can also leave a newly claimed
system without a usable key.

LAN clients require both a reachable host bind and an account invitation from
**Connections**. Set `IAUT_BIND=0.0.0.0` only on a trusted LAN; this is plain HTTP.
If a host firewall blocks the chosen port, have its administrator review the rule.
No automatic port-opening, router forwarding, or local HTTPS is installed.

### Recovering a lost device

Recovery preserves all accounts and requires the password of an existing enabled
account. The host operator must explicitly enable it. If upgrading an existing
installation, first rebuild with `./deploy/generated/compose.sh up -d --build iaut`.
Then, for a guided install run:

```bash
./deploy/generated/compose.sh -f deploy/compose.recovery.yaml up -d --force-recreate iaut
./deploy/generated/compose.sh logs --no-log-prefix iaut
```

For direct Compose, use `docker compose -f compose.yaml -f deploy/compose.recovery.yaml`
instead of the generated helper; include any other Compose overrides normally used.
The new container prints a private token valid for ten minutes. On the local IAUT
address, enter it and sign in with an existing account. A successful login authorizes
that browser and consumes the token. Recovery is not available through the
Cloudflare tunnel. Container logs contain the token; keep them private.

Return to normal operation immediately after recovery:

```bash
./deploy/generated/compose.sh up -d --force-recreate iaut
```

For direct Compose, recreate IAUT with your usual Compose files, excluding the
recovery override. To request another recovery token after expiry, interruption or
a lost response, first restart normally without the override, then enable recovery
again. Leaving the override in place will **not** issue a new token on automatic
restart. A standalone host can instead start the kernel with `-recover-device`;
remove that flag and start normally before requesting recovery again.

## WSL troubleshooting

Docker must be available in the WSL distribution where you run setup. The Compose
network avoids the earlier Whisper host-port issue, but IAUT's browser port still
needs working host forwarding. First check `compose.sh ps` and logs. A healthy
container with an unreachable host port is a Docker/WSL networking issue, not a model
problem.

For a native Linux Docker engine in WSL, an explicit host-network override can
bypass broken forwarding. This is **not** the default and is not portable to every
Docker Desktop installation:

```yaml
# Save outside the repository as a local override.
services:
  iaut:
    network_mode: host
    ports: !reset []
```

Use a private copy of the container JSON with `listen` set to `127.0.0.1:8080`
(or another available port), set `IAUT_CONFIG` to it, and include the override last.
Host-networked IAUT cannot resolve Compose service names: use existing AI services
reachable on host loopback (for example the working host-networked Whisper at port
8001), and update their URLs in IAUT's saved settings. Do not expose AI services on
all interfaces merely to work around forwarding.

## Data, backup, update, and rollback

Named volumes retain IAUT's database, identity, driver data, and model caches.
`stop`, `restart`, `up`, and `down` without `-v` preserve them. **Do not use
`down -v` unless intentionally erasing the installation.**

Before upgrading, keep the previous checkout, generated configuration, image, and
a cold backup. These commands use the guided helper; substitute `docker compose`
for a direct install:

```bash
mkdir -p backups
chmod 700 backups
./deploy/generated/compose.sh stop iaut
./deploy/generated/compose.sh run --rm --no-deps -T --entrypoint tar iaut \
  -C /var/lib/iaut -czf - . > backups/iaut-data.tar.gz
chmod 600 backups/iaut-data.tar.gz
./deploy/generated/compose.sh start iaut
```

Use a unique backup filename each time and copy your generated configuration
privately as well. Model caches need not be backed up if you can redownload them.

After backing up:

```bash
./deploy/generated/compose.sh build --pull iaut
./deploy/generated/compose.sh up -d --wait --wait-timeout 240
```

External images stay pinned until this repository deliberately updates their
digests. For rollback, stop IAUT, return to the previous checkout/image and restore
the matching cold data snapshot into a **fresh** installation volume before
starting. Do not run older binaries against a database migrated by a newer version.
To restore a backup into a new, empty volume with the matching checkout/config:

```bash
./deploy/generated/compose.sh run --rm --no-deps -T --entrypoint tar iaut \
  -C /var/lib/iaut -xzf - < backups/iaut-data.tar.gz
./deploy/generated/compose.sh up -d --wait
```

## Updates

IAUT can look for new releases itself, once a day at about 4 in the morning, and offer them to
administrators. **App settings** has "Check for updates", and "Allow automatic updates", which is
off at first; when it is on, the daily check also installs what it finds.

GitHub only publishes releases and has no way into the server. Publish one with **Actions ->
release -> Run workflow** on `main`; it refuses a commit that did not pass the checks. The server
fetches the release with a key that can only read this one repository, builds it while IAUT keeps
running, stops IAUT, copies its data to `deploy/generated/backups/update-*.tar.gz`, starts the new
version and checks it. If it is not healthy, or the update is cut off, the previous version returns
with that copy of the data. The last three copies and `iaut/local:before-update-*` images are kept.

To set it up, run `deploy/setup-updater.sh`, follow the two steps it prints, and add this to
`compose.override.yaml`:

```yaml
include:
  - deploy/compose.updater.yaml
services:
  iaut:
    environment:
      IAUT_UPDATER_SOCKET: /run/iaut-updater/updater.sock
    volumes:
      - type: volume
        source: updater-link
        target: /run/iaut-updater
        read_only: true
        volume:
          nocopy: true
```

Good to know:

- The work is done by a small separate container, `updater`. It can use Docker, which amounts to
  full control of the server, so it has no network port. IAUT can only ask it to check, to install
  the release on offer, and to change the automatic setting.
- Installing a release still means running what the repository contains. Someone who takes over the
  GitHub account could publish a harmful release, which would wait for an administrator to accept it,
  or be installed by itself if automatic updates are on.
- Only the `iaut` container is updated: not the updater, LiteLLM, Whisper, sidecar drivers or the
  Claude agent. Changes that a release makes to `compose.yaml` are not applied either, because the
  installation keeps using its own checkout. If its Compose settings changed since IAUT started, the
  update stops before touching anything.
- A release is offered only when it is newer than what is installed. For images built by hand, set
  `IAUT_REVISION=$(git rev-parse HEAD)` when building, or no release will be offered.
- `deploy/generated/updater/update.log` has the details of the last update.

## Hardware and remote access boundaries

The default image includes the dummy, MQTT and optional system-info drivers, not third-party
hardware drivers or the optional cloudflared executable. Select the cloudflared build
target above for remote access, or build a reviewed derivative image for additional
drivers and configure their executable paths. Device discovery,
Bluetooth, USB, and camera integrations may need narrowly scoped device mounts or
network changes; do not use blanket privileged containers or mount the Docker socket.
The existing native install remains available for hardware-heavy Pi deployments.
Telegram polling requires no inbound bot ports and can be configured through IAUT.

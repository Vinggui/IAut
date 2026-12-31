# Developing IAUT drivers

Drivers can live in separate repositories and use any language with gRPC and
Protocol Buffers support. IAUT can start an executable or a Docker container;
compiled-in Go drivers can also run in the kernel process. Each serves the
[v1 protocol](../api/proto/iaut/driver/v1/driver.proto) on a Unix socket.
The kernel is the gRPC client. Linux, Raspberry Pi (arm64), and WSL are the
current targets.

The [dummy driver](../drivers/dummy/main.go) is a working Go reference using
[`driversdk`](../pkg/driversdk/driversdk.go). Go drivers in other repositories
can import the published module's `api/gen/iaut/driver/v1` and `pkg/driversdk`
packages; pin an IAUT revision in their own `go.mod`. Other languages can generate
bindings from the proto file. Dedicated Python and TypeScript SDKs are not yet
available.

The optional bundled `systeminfo` driver reports read-only Linux/WSL memory, CPU
usage, uptime and disk space, CPU and case/ambient temperatures, and NVIDIA GPU
usage, temperature, memory, power and fan speed. Set
`enabled: true` for its entry in your IAUT JSON and restart IAUT; then approve
the System info device on the Devices page. It samples every five seconds.
The native binary is `bin/systeminfo`; the container image includes
`/usr/local/bin/systeminfo`. Older configurations can add the corresponding entry
from `iaut.example.json` or `deploy/iaut.container.json`.

Memory reflects the Linux kernel visible to the driver (WSL memory when running
inside WSL), not necessarily the physical Windows host or a container limit.
IAUT and separate driver-container memory is not included as a separate total.
CPU usage and uptime have the same scope. Disk space is the filesystem holding `/`;
inside WSL that is its virtual disk, whose size and free space can exceed what the
Windows drive really has left.
Temperatures require readable Linux hwmon or thermal sensors. Case readings are
selected only from sensors labeled case, chassis, system, or ambient; they may
represent a motherboard or ambient sensor rather than the case itself. Missing
or inaccessible readings display `Unavailable`. When `IAUT_GPU_METRICS_URL` is set,
NVIDIA readings come from that [GPU metrics collector](../deploy/gpu-metrics.cjs), so
the IAUT container needs no GPU access. Otherwise they require a working `nvidia-smi`
and access to the GPU. Other GPU vendors are not supported.
See the [container guide](../deploy/README.md#optional-system-info-driver).

## MQTT driver

The bundled `mqtt` driver contains its own MQTT broker and adds devices that announce
themselves in [Home Assistant's MQTT discovery format](https://www.home-assistant.io/integrations/mqtt/#mqtt-discovery),
such as Zigbee2MQTT (turn on its Home Assistant option), ESPHome with MQTT, and many
others. It also reads Tasmota's own discovery messages. Home Assistant is not needed.

1. In **Drivers**, open **Configure** for MQTT and set a device password. Until then
   the broker does not run and its port stays closed.
2. Point each device at the address of the IAUT computer, port 1883, with the user name
   (`devices` unless changed) and that password.
3. Approve the devices on the Devices page.

To use a broker you already have, choose **Another broker** and enter its address.
Containers must publish the port first; see the
[container guide](../deploy/README.md#mqtt-devices). The optional driver setting
`"config": { "listen": "127.0.0.1:1883" }` changes where the broker listens.

Supported component types: `binary_sensor`, `button`, `climate`, `cover`,
`device_automation`, `device_tracker`, `event`, `fan`, `humidifier`, `light`, `lock`,
`number`, `scene`, `select`, `sensor`, `siren`, `switch`, `text` and `valve`. Others,
such as `vacuum`, `alarm_control_panel`, `camera` and `update`, are ignored and named
in the log. For Tasmota: relays, lights, shutters and sensors, not its separate button
and switch events. Templates cannot read files, and Python's `%` text formatting is not
supported. Device settings and diagnostic values other than battery are hidden unless
**Show device settings and diagnostic values** is on.

A device that announces `configuration_url` (`cu`) gets an **Open device page** button in
its card's configuration, which opens its [settings page](#device-settings-page). Such a device is offered
for approval also when it has no components yet.

All devices share one account, so any of them can read and send every message. The
built-in broker has no TLS: keep its port inside the home network and never forward it.
IAUT stores only a hash of the device password. The password for another broker is
stored as text in the driver's database, and so in IAUT backups.

## Separate Python environments

Python drivers can use their own project-local `.venv` and a checked-in
`uv.lock`: install [uv](https://docs.astral.sh/uv/getting-started/installation/)
and run `uv sync --locked` in the driver repository. Configure IAUT's `cmd` as
the absolute path to the executable inside that driver's `.venv/bin`. Each
driver keeps its own environment; uv's package cache can be shared without
sharing installed dependencies. Stop IAUT before modifying an environment
used by a running driver, and preserve the old environment if rollback is needed.
IAUT itself is Go and uses Go modules, not a Python environment.

An external dependency such as Z-Wave JS can run separately in a container
while its IAUT driver runs in its own local environment. Its network address,
access controls, data, and lifecycle remain separate from the driver. This does
not require giving IAUT access to the Docker socket.

## Contract

- On startup, listen on the supplied socket. `Init` supplies the v1 API version,
  driver ID, private data directory, database path, and administrator-supplied string config.
  Return `ok` and a manifest with name, version and `api_version: "v1"`.
- `Health` reports readiness. `Discover` returns devices with stable IDs, names
  and domains. Inputs are readings; outputs are writable controls. The same IO
  ID may appear in both when a control is also readable.
- Emit `DEVICE_ADDED` with the full device when a new device appears after
  `Discover`, and `DEVICE_REMOVED` when it disappears. Newly discovered devices
  require administrator approval before becoming active.
- To identify the same physical device across drivers, provide `identifiers`
  using `mac`, `serial:<manufacturer>`, or `id:<global-namespace>`. Values
  must be stable and identify the physical device, not a local driver entity.
  MAC addresses in `address` are also recognized. IAUT normalizes case and MAC
  formatting and ignores malformed or unscoped identifiers; driver-local IDs,
  names, and IP addresses are not evidence of physical identity. Only supply
  identifiers when they are reliable: matching devices are offered as a single
  choice of drivers.
- `Command` returns its command ID and an accepted, done, or failed status.
  Unknown devices or IOs should return a failed status with an error. Publish
  state changes through `Subscribe` with the device ID, IO ID and value. If the
  stream ends while the driver is healthy, IAUT discovers and subscribes again. If
  commands are asynchronous, accepted does not mean the device has completed.
- Motion events may use `KIND_MOTION` with a declared input IO ID and a string
  value. IAUT updates that input and delivers each event to state triggers, so
  rules can match values such as `person` using equality. Events for unknown IOs
  and unapproved devices do not trigger rules.
- Advertise backup capability only when `PrepareBackup` can export to the
  supplied directory. `Shutdown` must finish its cleanup before the deadline.
- The output IO's `ai_security_level` is a suggestion, not a permission grant.
  Unspecified or unknown values default to Medium. Administrators may override
  the effective policy. See [AI security](../README.md#ai-assistant-optional).
- A driver may advertise `CAPABILITY_SERVICES` and implement `DiscoverServices`
  to offer services, separate from devices. Each service needs a stable,
  driver-local ID, a name, and a supported kind (`chat`). Administrators approve
  services on the Services page and may grant per-service read or control access.
  Chat services implement `Chat` for a private request/response interaction.
  The service must be approved and the caller must have control permission.
  The kernel does not publish chat as device
  state or include its content in audit details. Drivers must not publish
  private messages through `Subscribe`, and should avoid logging them. The
  client keeps its displayed conversation only while the dialog is open;
  each request is independent and its outcome may be unknown after a timeout.

## Driver configuration interfaces

The manifest's `configuration_mode` chooses `MODE_NONE` (or unspecified),
`MODE_FORM`, or `MODE_WEBPAGE`. Older drivers and drivers such as the dummy
leave it unspecified and do not need to implement the configuration RPCs.
Administrators see a Configure button only for a ready driver that advertises
a form or webpage.

For a form, implement `GetConfiguration` and return `MODE_FORM`, an optional
title and description, and fields with unique keys, labels, optional help text,
types, and optional current values. Supported types are text, password, number,
checkbox, and select (a list of string `options`). Values are JSON strings,
numbers, or booleans according to the type. The kernel validates submitted
values against the latest schema and sends them in `ApplyConfiguration` as a
protobuf `Struct` (a JSON object). For example:

```json
{"host": "192.168.1.20", "interval": 10, "enabled": true}
```

Only administrators can fetch or submit a configuration. The driver must
validate its own domain-specific constraints, return a useful error when it
cannot apply a change, and persist accepted settings itself. The kernel does
not rewrite the boot-time `Init.config`: on restart the driver must reload its
saved settings from its own database. Changes should take effect while the
driver is running; the kernel does not automatically restart it.

Never return a password field's current value: the kernel rejects schemas that
do. A blank password is omitted from the submitted object and means preserve the
existing value. The driver must reject a missing password when first setting up
an integration that requires one. Avoid returning or logging secrets in errors.

For a custom page, advertise `MODE_WEBPAGE` and return a `webpage_url` from
`GetConfiguration`. The URL must be an absolute HTTP(S) URL with no embedded
username or password. IAUT opens it in a separate browser window without an
opener or IAUT credentials. The driver is responsible for hosting, authenticating,
securing, and applying changes from that page. It must be reachable by the
user's browser; a loopback or LAN URL will generally not work remotely, and
plain HTTP does not protect credentials. IAUT does not proxy this kind of page
or expose it through its remote tunnel; use a relayed page for that.

### Relayed page

A driver can let administrators open its own web page through IAUT, at home and
through the remote tunnel. Serve plain HTTP (WebSockets work too) on a Unix
socket named `page.sock` directly in `Init.data_dir`, readable and writable by the
IAUT kernel, and set `relayed_page` in `GetConfiguration`. **Configure** then
shows a button that opens the page in its own window.

- IAUT checks the administrator's sign-in on every request and ends open
  WebSockets within 15 seconds of a sign-out. The page must not ask for a
  sign-in, and nothing else should be able to reach the socket.
- The page is served below a private, temporary path, passed as
  `X-Forwarded-Prefix`. Use relative URLs, or build them from that header or
  `location.pathname`; `/assets/app.js` would not reach the driver.
- The page runs in a sandbox with an opaque origin, so it can not reach IAUT's
  sign-in. `localStorage`, `sessionStorage` and `document.cookie` work but are
  empty at each load; service workers, IndexedDB and HTTP cookies are not
  available. Forms, scripts, dialogs, downloads and pop-ups are.
- IAUT removes its credentials, cookies, `Origin`, `Referer` and client address
  from requests, and the driver's cookies, CORS and security-policy headers from
  responses.

### Device settings page

Set `Device.configuration_url` to the HTTP(S) address of a device's own page. IAUT then
relays that page to administrators from the device card's configuration, with the sandbox, sign-in check
and header rules of a relayed page, and shows the device's address above it.

- Only private home network addresses are opened, not IAUT itself, its containers or the
  internet. The address is looked up once, when the page opens. In a container, `.local`
  names usually can not be found; announce the IP address.
- The page need not know that it is relayed: IAUT redirects its links, requests and
  WebSockets, also absolute ones, as long as they use the port of the page. Other ports,
  absolute paths inside CSS or in `import()`, and apps that route on the full
  `location.pathname` do not work.
- Pages with their own sign-in (HTTP passwords or cookies) and self-signed HTTPS
  certificates are not supported.

An optional `local_portal_port` on a configuration response adds a direct
HTTP portal link alongside the configuration form. IAUT uses the host of the
active local IAUT connection and the advertised port; zero disables the link.
The link is offered only to administrators on local connections and does not
proxy the application, authorize access, or provide HTTPS. The portal must be
reachable from the browser and must protect itself. In particular, a service
bound only to server loopback cannot be opened from another device.

## Driver database

Each enabled driver receives an absolute `Init.database_path` for its own
SQLite file, `drivers/<driver-id>/driver.sqlite3` under IAUT's data directory.
The kernel creates the directory with mode `0700` and file with mode `0600`,
and keeps them across restarts. Drivers choose and migrate their own tables and
may use the database for configuration, keys, or logs. Handle errors and
concurrent SQLite access as appropriate; close connections on shutdown.
Existing `Init.data_dir` remains available for driver-owned files.

This is **storage separation, not a security sandbox**: processes currently run
as the same OS user and can access one another's files. SQLite contents are not
encrypted. Protect the host and install only trusted drivers. The kernel's
database backup does not automatically include driver databases; drivers must
advertise backup and export a consistent snapshot in `PrepareBackup` if they
need backup support.

## Run the protocol checker

Build IAUT's checker and the reference driver:

```bash
make build
./bin/iaut-driver-check -driver ./bin/dummy -device dummy-1 -io switch -value on
```

**This starts the executable and sends a real command.** Use a simulator or a
test device that is safe to change. Select a value that causes a state event;
the checker does not restore the previous value. It uses temporary driver data
and backup directories, and may run driver backup and shutdown hooks. Driver
processes and their logs can expose or change data accessible to the current
user. Run only code you trust.

Use the executable for your external driver in place of `./bin/dummy` and pass
its command-line arguments after `--`. For example:

```bash
./bin/iaut-driver-check -driver /path/to/driver -device test-lamp -io power -value on -- --simulate
```

The optional `-config /path/to/config.json` supplies an object of string keys
and string values to `Init`; treat that file as private if it contains secrets.
`-timeout` controls the startup and check deadlines separately. The checker
exercises startup, manifest, health, discovery, a valid command and matching
state event, rejection of an unknown device, and backup if advertised. It
requests shutdown afterward, but does not certify shutdown behavior, network
access, requested permissions, trustworthiness, or security. A missing event
times out; the v1 stream has no explicit subscription-ready acknowledgement, so
some drivers may need to buffer state changes during subscription startup.

Go driver projects can also use [`drivercheck.Check`](../pkg/drivercheck/check.go)
in their own tests against an already-initialized client. Its context should
have a deadline.

## Connect a local driver

Build the executable for the IAUT host and add an entry to your local kernel
configuration, for example:

```json
{
  "id": "my-driver",
  "cmd": "/absolute/path/to/my-driver",
  "args": ["--simulate"],
  "enabled": true,
  "source": "local",
  "config": {"example": "value"}
}
```

Add the entry to the existing `drivers` array and restart the kernel. Review the
driver, its command-line arguments, config, and system permissions before enabling
it. `source: "registry"` is currently only a label: IAUT does not download,
verify, sandbox, or enforce declared driver permissions. A passing checker is
not approval to install an untrusted driver.

## Driver runtimes and lifecycle

The optional `runtime` field selects `"process"` (the default for existing
configs), `"container"`, `"external"`, or `"inprocess"`. All receive the same `Init`,
health checks, and `Shutdown` RPC when IAUT stops, with normal startup priority,
restart and health supervision. IAUT also escalates process and container
shutdown if the driver does not exit. A driver must finish cleanup and return
an honest `Shutdown` result before the deadline.

For a locally installed Docker image whose entrypoint runs a gRPC driver:

```json
{
  "id": "my-container-driver",
  "runtime": "container",
  "image": "example/my-driver:latest",
  "network": "bridge",
  "enabled": true,
  "source": "local"
}
```

IAUT invokes the Docker CLI and requires the daemon to be accessible to its OS
user. Install the image beforehand: IAUT uses `--pull=never` and does not
download images. The image must support running as IAUT's numeric UID and GID.
IAUT mounts the driver's private data directory, a dedicated socket directory,
and the kernel backup root at the same absolute paths inside the container.
The entrypoint listens on `IAUT_DRIVER_SOCKET`; `Init` paths therefore work in
the container. Container backup destinations must be inside the mounted backup
root. `args` are passed after the image name.

Networking defaults to `bridge`; `host` and `none` are explicit alternatives.
LAN broadcast discovery may require `host` networking, which reduces network
isolation. Docker bind mounts require the daemon to see the same host paths;
remote daemons and IAUT running inside a container require additional setup.
The stock IAUT Compose image does not include the Docker CLI or mount the Docker
socket. Docker socket access grants powerful host privileges; only enable it for
trusted code. Container shutdown and cleanup depend on the daemon being
reachable. An abruptly killed kernel or unavailable daemon can leave a
container running; managed containers have the label
`io.iaut.driver.managed=true` for operator inspection.

For a separately managed sidecar, configure `"runtime": "external"` and an
absolute `"socket"` path. IAUT connects to that Unix socket without launching
or deleting it, retries unavailable sidecars, and still sends `Init`, `Health`,
and `Shutdown`. The sidecar's manager must restart the driver after it exits,
including after `Shutdown`; Compose owns the sidecar container lifecycle.
If IAUT reconnects to an already-ready driver, it requests a shutdown before
reinitializing it. Report `STATUS_STARTING` from `Health` until `Init` succeeds:
IAUT uses it to detect a sidecar that restarted and initialize it again. Mount a private socket directory and the driver's data directory
at the same absolute paths in both containers, with matching numeric UID/GID.
Restrict access to these mounts: the driver protocol is not authenticated.
For a sidecar that advertises backup, IAUT passes a temporary directory inside
that data directory to `PrepareBackup` and collects the files from it, so the
sidecar needs no access to the backup root.

The reference dummy can also run in-process:

```json
{
  "id": "dummy-inprocess",
  "runtime": "inprocess",
  "builtin": "dummy",
  "enabled": true,
  "source": "local"
}
```

In-process drivers are Go implementations compiled into and registered with the
kernel; this is not dynamic loading and cannot run a Python driver such as Kasa.
They share IAUT's address space and OS permissions. A panic or deadlock can
affect the kernel, and Go cannot forcibly terminate a stuck goroutine. Use
process or container drivers for isolation and for drivers in other languages.

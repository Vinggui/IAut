# Developing IAUT drivers

Drivers can live in separate repositories and use any language with gRPC and
Protocol Buffers support. IAUT starts each driver as a local process; the driver
serves the [v1 protocol](../api/proto/iaut/driver/v1/driver.proto) on the Unix
socket path in `IAUT_DRIVER_SOCKET`. Linux, Raspberry Pi (arm64), and WSL are
the current targets. The kernel is the gRPC client.

The [dummy driver](../drivers/dummy/main.go) is a working Go reference using
[`driversdk`](../pkg/driversdk/driversdk.go). Go drivers in other repositories
can import the published module's `api/gen/iaut/driver/v1` and `pkg/driversdk`
packages; pin an IAUT revision in their own `go.mod`. Other languages can generate
bindings from the proto file. Dedicated Python and TypeScript SDKs are not yet
available.

## Contract

- On startup, listen on the supplied socket. `Init` supplies the v1 API version,
  driver ID, private data directory, and administrator-supplied string config.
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
  state changes through `Subscribe` with the device ID, IO ID and value. If
  commands are asynchronous, accepted does not mean the device has completed.
- Advertise backup capability only when `PrepareBackup` can export to the
  supplied directory. `Shutdown` must finish its cleanup before the deadline.
- The output IO's `ai_security_level` is a suggestion, not a permission grant.
  Unspecified or unknown values default to Medium. Administrators may override
  the effective policy. See [AI security](../README.md#ai-assistant-optional).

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

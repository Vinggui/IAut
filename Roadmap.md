# IAUT Roadmap

IAUT has its core local-first platform in place. The next stages focus on real
device integrations, recovery, and AI-assisted authoring of reviewed automations
and drivers.

## Implemented foundation

- Go kernel with SQLite local storage, local login, user permissions, and device
  pairing.
- Responsive Angular UI for desktop, tablet, and phone, with generic device cards,
  zones, and a visual automation editor.
- Cloudflare remote access without opening router ports, plus PWA support.
- Local and OpenAI-compatible AI, permission-checked device commands, per-input AI
  safety policies, and Telegram text and voice input.
- AI-generated automation drafts in the editor, web chat, and Telegram text/voice,
  with graph validation, preview, disabled saving, and confirmed activation for
  eligible Low-write/Low-or-Medium-read rules with a persistent execution guard.
- Docker Compose installer with optional Ollama and Whisper services.
- A local driver protocol checker and Go check library for independently developed
  driver executables; these do not verify trust or sandbox drivers.

Short timed AI sequences are also implemented and tested. They are short-lived
device commands, not persistent automations or AI-generated automation graphs.

## Main remaining work

| Area | Remaining work |
|---|---|
| Real device integrations | The bundled MQTT driver covers Zigbee2MQTT, Tasmota and other devices that use Home Assistant discovery. Add a Home Assistant bridge and Matter integrations. |
| AI-generated automations | Expand supported block types and improve iterative editing, visualization in bot replies, and model reliability while preserving explicit review and guarded activation. |
| Driver ecosystem | Add Python and TypeScript SDKs and templates, a Python driver host, a trusted registry, signature verification, and permission-enforced sandboxing. The initial local protocol checker is available. |
| AI-generated drivers | Generate drivers in isolation, compile and test them against simulators, show requested permissions, and require admin approval before installation. |
| Local-to-external AI delegation | Local + external mode currently stays local. Add explicit escalation policies, consent, redaction, and provider routing without silent cloud fallback. |
| Complete voice experience | Add browser push-to-talk, local microphone satellites and wake words, speech synthesis, and room-speaker replies. Telegram replies are currently text only. SMS and WhatsApp adapters also remain. |
| Cameras | Add camera drivers, a live viewer, a separate streaming/media pipeline, motion integration, and eventually recording and retention. |
| Backup and recovery | Extend shutdown snapshots and manual container backups with scheduled online backups, encrypted secrets, retention, integrity-checked restore, and UI management. |
| Production distribution | Publish images and releases, add native packages and systemd installation, validate on real Raspberry Pi and GPU targets, and verify container builds and startup end to end. |
| Later expansion | Add other remote providers or a self-hosted relay, push notifications, and an optional Capacitor mobile wrapper. |

The Compose configuration and installer have passed local validation, but an
actual container build and startup could not be verified in the development
environment because Docker daemon access was denied. CI smoke coverage has been
added; published images are not yet available.

## Recommended implementation order

1. **One real integration:** use a Home Assistant bridge for broad device coverage,
   or MQTT for a smaller first step.
2. **Reliable backup and restore:** establish recovery before relying on IAUT
   daily.
3. **AI-assisted automation follow-up:** improve authoring iteratively while preserving
   the draft, simulation, and manual approval boundary.
4. **Trusted driver installation:** establish provenance, consent, and sandboxing
   before adding AI driver generation.
5. **Expanded voice and cameras:** build on the integration and safety foundations.

The largest gap relative to the original vision is AI creating reviewed
automations and drivers, rather than only controlling existing devices.

## Design principles to preserve

- Keep local operation independent of cloud availability.
- Retain Go for the kernel and separate-process, language-agnostic gRPC drivers.
- Maintain one responsive frontend with clear loading, progress, and error states.
- Apply account permissions and input safety policies to AI commands.
- Require human review and approval for generated automations and driver installs.
- Keep camera media separate from the driver control protocol.
- Prefer backups over cloud replication of the local database.

See the [README](README.md) for current functionality and the
[container installation guide](deploy/README.md) for deployment instructions.

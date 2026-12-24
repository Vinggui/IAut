#!/usr/bin/env bash
set -euo pipefail

ROOT=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
cd "$ROOT"
umask 077

usage() {
  cat <<'HELP'
Usage: ./setup.sh [--defaults] [--configure-only]
  --defaults        Local browser only, port 8080, no AI, voice, or cloudflared.
  --configure-only  Write and validate configuration without starting containers.

Existing deploy/generated configuration is never overwritten. Use its saved
compose.sh helper to restart/update it. Docker/Compose and Python 3 are required.
HELP
}

defaults=false
configure_only=false
for arg in "$@"; do
  case "$arg" in
    --defaults) defaults=true ;;
    --configure-only) configure_only=true ;;
    --help|-h) usage; exit 0 ;;
    *) usage >&2; exit 1 ;;
  esac
done
trap 'printf "\nSetup failed. Existing data was not removed. Check the error above; if configuration was created, use deploy/generated/compose.sh logs --tail 60 to diagnose.\n" >&2' ERR

for cmd in docker python3; do
  command -v "$cmd" >/dev/null || { echo "Missing $cmd. Install it first; see deploy/README.md." >&2; exit 1; }
done
docker compose version >/dev/null
if ! $configure_only; then
  docker info >/dev/null || {
    echo "Cannot access Docker. Start the engine and obtain authorized access. Setup does not change socket permissions or add users to groups." >&2
    exit 1
  }
fi

output="$ROOT/deploy/generated"
if [[ -e "$output" ]]; then
  echo "Refusing to overwrite $output. Use its compose.sh helper, or move the configuration aside after backing up." >&2
  exit 1
fi

ask() {
  local prompt=$1 default=$2
  if $defaults; then
    REPLY=$default
  else
    read -r -p "$prompt [$default]: " REPLY || { echo "Input closed; use --defaults for unattended setup." >&2; exit 1; }
    REPLY=${REPLY:-$default}
  fi
}

ask "System name" "My Home"; name=$REPLY
ask "Allow access from trusted LAN devices? (yes/no)" no; lan=$REPLY
case "$lan" in yes) bind=0.0.0.0 ;; no) bind=127.0.0.1 ;; *) echo "Choose yes or no." >&2; exit 1 ;; esac
ask "Browser port" 8080; port=$REPLY
[[ "$port" =~ ^[0-9]{1,5}$ ]] && (( 10#$port >= 1024 && 10#$port <= 65535 )) || {
  echo "Choose a port between 1024 and 65535." >&2; exit 1;
}
port=$((10#$port))
ask "AI: none, bundled, or existing" none; ai=$REPLY
profiles=()
ollama_url=
ollama_model=
gpu=no
case "$ai" in
  none) ;;
  bundled)
    profiles+=(ai)
    ollama_url=http://ollama:11434
    ask "NVIDIA GPU for Ollama? (yes/no; toolkit required)" no; gpu=$REPLY
    [[ "$gpu" == yes || "$gpu" == no ]] || { echo "Choose yes or no." >&2; exit 1; }
    ;;
  existing)
    ask "Ollama URL reachable FROM A CONTAINER (not host localhost)" http://host.docker.internal:11434; ollama_url=$REPLY
    ;;
  *) echo "Choose none, bundled, or existing." >&2; exit 1 ;;
esac
if [[ "$ai" != none ]]; then
  ask "Ollama model (use a smaller model or remote host for a Pi)" qwen3.5:9b; ollama_model=$REPLY
fi
voice=none
whisper_url=
whisper_model=
whisper_gpu=no
if [[ "$ai" != none ]]; then
  ask "Voice: none, bundled CPU, or existing (none/bundled/existing)" none; voice=$REPLY
  case "$voice" in
    none) ;;
    bundled) profiles+=(voice); whisper_url=http://whisper:8000/v1/audio/transcriptions ;;
    existing)
      ask "Full transcription URL reachable FROM A CONTAINER" http://host.docker.internal:8001/v1/audio/transcriptions; whisper_url=$REPLY
      ;;
    *) echo "Choose none, bundled, or existing." >&2; exit 1 ;;
  esac
  if [[ "$voice" != none ]]; then
    ask "Transcription model" Systran/faster-whisper-small; whisper_model=$REPLY
  fi
  if [[ "$voice" == bundled ]]; then
    ask "NVIDIA GPU for Whisper? (yes/no; toolkit required)" no; whisper_gpu=$REPLY
    [[ "$whisper_gpu" == yes || "$whisper_gpu" == no ]] || { echo "Choose yes or no." >&2; exit 1; }
  fi
fi
ask "Include cloudflared for optional remote access? (yes/no)" no; cloudflared=$REPLY
[[ "$cloudflared" == yes || "$cloudflared" == no ]] || { echo "Choose yes or no." >&2; exit 1; }
build_target=iaut
if [[ "$cloudflared" == yes ]]; then
  build_target=iaut-cloudflared
fi

# Validate all input before creating any files.
python3 - "$name" "$ollama_url" "$ollama_model" "$whisper_url" "$whisper_model" <<'PY'
import re
import sys
from urllib.parse import urlparse

name, ollama, model, voice, voice_model = sys.argv[1:]
if not name.strip() or len(name) > 100 or any(ord(c) < 32 for c in name):
    sys.exit("System name must contain 1-100 printable characters.")
for url in (ollama, voice):
    if not url:
        continue
    parsed = urlparse(url)
    if (parsed.scheme not in ("http", "https") or not parsed.hostname
        or parsed.username is not None or parsed.password is not None
        or parsed.query or parsed.fragment or any(c.isspace() for c in url)):
        sys.exit("Endpoints must be HTTP(S) URLs without credentials, queries or fragments.")
    if parsed.hostname in ("localhost", "127.0.0.1", "::1"):
        sys.exit("Host loopback is not reachable as localhost from an IAUT container. Use a container-reachable address.")
if voice and not urlparse(voice).path.endswith("/audio/transcriptions"):
    sys.exit("Transcription URL must end in /audio/transcriptions.")
for value in (model, voice_model):
    if value and (len(value) > 200 or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._:/-]*", value)):
        sys.exit("Use a model ID containing only letters, numbers, '.', '_', ':', '/', or '-'.")
PY

if ! $configure_only; then
  python3 - "$bind" "$port" <<'PY'
import socket
import sys

try:
    with socket.socket() as sock:
        sock.bind((sys.argv[1], int(sys.argv[2])))
except OSError as error:
    sys.exit(f"Browser port is unavailable: {error}. Choose another port.")
PY
fi
mkdir "$output"
python3 - "$output" "$name" "$ollama_url" "$ollama_model" "$whisper_url" "$whisper_model" <<'PY'
import json
import pathlib
import sys

directory, name, endpoint, model, voice, voice_model = sys.argv[1:]
cfg = json.loads(pathlib.Path("deploy/iaut.container.json").read_text())
cfg["name"] = name
if endpoint:
    cfg["initial_ai"] = {
        "mode": "local", "autonomy": "query",
        "local": {"endpoint": endpoint, "model": model},
        "messaging": {"telegramEnabled": False, "transcriptionUrl": voice, "transcriptionModel": voice_model},
    }
pathlib.Path(directory, "iaut.json").write_text(json.dumps(cfg, indent=2) + "\n")
PY
# This secrets-free file must be readable by the image's non-root UID.
chmod 644 "$output/iaut.json"
profile_list=$(IFS=,; echo "${profiles[*]}")
litellm_key=$(python3 -c 'import secrets; print("sk-" + secrets.token_hex(32))')
cat > "$output/.env" <<EOF
COMPOSE_PROJECT_NAME=iaut
COMPOSE_PROFILES=$profile_list
IAUT_BIND=$bind
IAUT_PORT=$port
IAUT_CONFIG=./deploy/generated/iaut.json
IAUT_BUILD_TARGET=$build_target
IAUT_OLLAMA_API_BASE=${ollama_url:-http://ollama:11434}
IAUT_LIGHT_MODEL=${ollama_model:-qwen3.5:9b}
IAUT_LITELLM_KEY=$litellm_key
EOF
cat > "$output/compose.sh" <<'SH'
#!/usr/bin/env bash
set -euo pipefail
HERE=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
cd "$HERE/../.."
SH
printf 'files=(-f compose.yaml' >> "$output/compose.sh"
if [[ "$gpu" == yes ]]; then
  printf ' -f deploy/compose.gpu.yaml' >> "$output/compose.sh"
fi
if [[ "$whisper_gpu" == yes ]]; then
  printf ' -f deploy/compose.whisper-gpu.yaml' >> "$output/compose.sh"
fi
cat >> "$output/compose.sh" <<'SH'
)
if [[ -e compose.override.yaml || -L compose.override.yaml ]]; then
  files+=(-f compose.override.yaml)
fi
exec docker compose --env-file "$HERE/.env" "${files[@]}" "$@"
SH
chmod 700 "$output/compose.sh"
compose=("$output/compose.sh")
"${compose[@]}" config --quiet
if $configure_only; then
  echo "Configuration validated in deploy/generated. No containers were started."
  echo "To install, follow deploy/README.md, including the selected model-download steps."
  exit 0
fi

echo "Building IAUT and waiting for selected services (initial downloads can be large)..."
"${compose[@]}" up -d --build --wait --wait-timeout 240
if [[ "$ai" == bundled ]]; then
  echo "Downloading Ollama model $ollama_model..."
  "${compose[@]}" exec -T ollama ollama pull "$ollama_model"
  "${compose[@]}" exec -T ollama ollama show "$ollama_model" >/dev/null
fi
if [[ "$ai" != none ]]; then
  "${compose[@]}" exec -T iaut curl --noproxy '*' --fail --silent --show-error --max-time 10 "$ollama_url/api/tags" |
    python3 -c 'import json,sys; model=sys.argv[1]; data=json.load(sys.stdin); ids={v.get("name", "") for v in data.get("models", [])}; sys.exit(0 if model in ids or ":" not in model and model+":latest" in ids else "Configured Ollama model is not listed; install it on the existing service.")' "$ollama_model"
fi
if [[ "$voice" == bundled ]]; then
  echo "Downloading transcription model $whisper_model..."
  "${compose[@]}" exec -T whisper python -c \
    'import sys,urllib.request; req=urllib.request.Request("http://127.0.0.1:8000/v1/models/"+sys.argv[1],method="POST"); urllib.request.urlopen(req,timeout=1800).close()' "$whisper_model"
fi
if [[ "$voice" != none ]]; then
  models_url="${whisper_url%/audio/transcriptions}/models"
  "${compose[@]}" exec -T iaut curl --noproxy '*' --fail --silent --show-error --max-time 10 "$models_url" |
    python3 -c 'import json,sys; model=sys.argv[1]; data=json.load(sys.stdin); sys.exit(0 if any(v.get("id")==model for v in data.get("data", [])) else "Configured transcription model is not installed.")' "$whisper_model"
fi
if [[ "$ai" != none ]]; then
  # Model downloads can outlast the initial invitation's ten-minute lifetime.
  "${compose[@]}" restart iaut
  "${compose[@]}" up -d --wait --wait-timeout 120 iaut
fi
setup_message=$("${compose[@]}" logs --no-log-prefix iaut | python3 -c '
import re, sys
data = sys.stdin.read()
complete = "IAUT setup is already complete; use a connection invitation."
header = "#" * 31 + " Token " + "#" * 32
position = data.rfind(header)
if data.rfind(complete) > position:
    print(complete)
    sys.exit(0)
pattern = re.escape(header) + r"\n#  [0-9a-f]{64}  #\n" + "#" * 70 + r"(?:\n|$)"
block = re.match(pattern, data[position:]) if position >= 0 else None
if not block:
    sys.exit("Setup status or token not found in container logs.")
print("Enter the private setup token below within ten minutes; restart IAUT if it expires.")
print(block.group(0).rstrip("\n"))
')
cat <<EOF

Services and selected models are ready.
Open http://127.0.0.1:$port (or your trusted LAN host address if enabled).
EOF
printf '%s\n' "$setup_message"
cat <<EOF

AI starts query-only. Configure Telegram credentials and user permissions in IAUT;
voice settings appear once a bot is enabled. Existing saved AI settings are never overwritten.
Restart: ./deploy/generated/compose.sh up -d --wait
Logs:    ./deploy/generated/compose.sh logs --tail 60
Stop:    ./deploy/generated/compose.sh stop
EOF

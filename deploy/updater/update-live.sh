#!/usr/bin/env bash
# Replaces the running IAUT with an image that is already on this machine.
# Usage: update-live.sh IMAGE, or update-live.sh --undo after an update was cut off, such as by a
# power failure. (IAUT_HOME is the installation's checkout, with deploy/generated)
#
# It stops IAUT, copies its data, starts the new image and checks it. If anything fails or the run is
# interrupted, the previous image and the copied data come back. Only the iaut service is touched.
set -euo pipefail

new=${1:?usage: update-live.sh IMAGE | --undo}
home=${IAUT_HOME:?set IAUT_HOME to the installation checkout}
wait_seconds=${IAUT_WAIT_SECONDS:-240}
keep=3
stamp=$(date -u +%Y%m%dT%H%M%SZ)
compose() { "$home/deploy/generated/compose.sh" "$@"; }
say() { echo "$*"; } # the last line is what people see

backups=$home/deploy/generated/backups
journal=$backups/update-in-progress # exists while an update runs, with what is needed to undo it
data() { docker run --rm -i --network none --user 0:0 -v "$volume:/data" --entrypoint "$1" "$old_id" "${@:2}"; }

prepare() {
  container=$(compose ps -q iaut)
  [[ -n $container ]] || { say "IAUT is not running; start it before updating."; exit 1; }
  label() { docker inspect "$container" --format "{{index .Config.Labels \"$1\"}}"; }
  tag=$(docker inspect "$container" --format '{{.Config.Image}}')
  old_id=$(docker inspect "$container" --format '{{.Image}}')
  new_id=$(docker image inspect "$new" --format '{{.Id}}')
  volume=$(docker inspect "$container" --format '{{range .Mounts}}{{if eq .Destination "/var/lib/iaut"}}{{.Name}}{{end}}{{end}}')
  [[ -n $volume ]] || { say "IAUT's data is not in a named volume; update it by hand."; exit 1; }

  if [[ $old_id == "$new_id" ]]; then say "This version is already running."; exit 0; fi

  # An update must change the program only. Changed settings need a person to look at them first.
  wanted=$(compose config --hash iaut)
  if [[ ${wanted#iaut } != "$(label com.docker.compose.config-hash)" ]]; then
    say "The installation's Compose settings changed since IAUT started. Nothing was updated. Apply them first with: deploy/generated/compose.sh up -d --no-deps iaut"
    exit 1
  fi

  copy=$backups/update-$stamp.tar.gz
  previous=${tag%:*}:before-update-$stamp
}
starting=
start() { # in the background, so that a signal does not have to wait for it
  compose up -d --no-deps --no-build --wait --wait-timeout "$wait_seconds" iaut &
  starting=$!
  wait "$starting"
}
healthy() {
  local id code
  id=$(compose ps -q iaut)
  code=$(docker exec "$id" curl --noproxy '*' -s -o /dev/null -m 10 -w '%{http_code}' http://127.0.0.1:8080/api/v1/system) || return 1
  [[ $code == 401 ]] || { echo "unexpected answer without signing in: $code"; return 1; }
  sleep 10 # catches a program that starts and then falls over
  [[ $(docker inspect "$id" --format '{{.State.Health.Status}} {{.RestartCount}}') == "healthy 0" ]]
}

stage=ready
enter() {
  stage=$1
  printf '%s\n' "$stage" "$tag" "$old_id" "$volume" "$copy" "$previous" > "$journal.new"
  mv "$journal.new" "$journal"
}
finish() {
  local status=$?
  trap - EXIT
  trap '' INT TERM
  set +e
  if [[ -n $starting ]]; then kill "$starting" 2>/dev/null; wait "$starting"; fi
  case $stage in
    stopped)
      echo "The data copy failed; starting the same version again."
      if start; then say "Nothing was updated: the data could not be copied. The same version is running again."
      else say "IAUT DID NOT START AGAIN. It needs attention."; fi ;;
    updating)
      echo "Last lines from the new version:"; compose logs --no-log-prefix --tail 40 iaut
      echo "Going back to the previous version."
      docker tag "$old_id" "$tag"
      # The new version may have changed the database, which an older one must not open.
      if compose stop iaut \
        && data find /data -mindepth 1 -maxdepth 1 ! -name backups -exec rm -rf {} + \
        && data tar -C /data -xzpf - < "$copy" && start && healthy; then
        say "The new version was not healthy. The previous version and its data are back."
      else say "THE PREVIOUS VERSION DID NOT COME BACK. Image: $previous. Data copy: $copy"; fi ;;
  esac
  [[ $stage == ready ]] || rm -f "$journal"
  [[ $stage == finished ]] && exit 0
  exit $((status ? status : 1))
}
[[ $new == --undo ]] || prepare
trap finish EXIT
trap 'exit 130' INT TERM

if [[ $new == --undo ]]; then
  [[ -f $journal ]] || { say "No update was cut off."; exit 0; }
  { read -r stage; read -r tag; read -r old_id; read -r volume; read -r copy; read -r previous; } < "$journal"
  exit 1 # finish does the rest
fi

mkdir -p "$backups"
docker tag "$old_id" "$previous"
echo "Stopping IAUT and copying its data"
enter stopped
compose stop iaut
(umask 077; data tar -C /data --exclude=./backups -czpf - . > "$copy")
gzip -t "$copy"

echo "Starting the new version"
enter updating
docker tag "$new_id" "$tag"
start
healthy
stage=finished

# Keep the last few of the copies made here; anything else is left alone.
{
  docker image ls "${tag%:*}" --format '{{.Repository}}:{{.Tag}}' | grep -E ':before-update-[0-9]{8}T[0-9]{6}Z$' | sort -r | tail -n +$((keep + 1)) | xargs -r docker rmi
  find "$backups" -maxdepth 1 -type f -name 'update-*Z.tar.gz' | sort -r | tail -n +$((keep + 1)) | xargs -r -d '\n' rm --
} || echo "Old copies could not all be removed."
say "Updated and healthy. The previous version is kept as $previous and its data as $copy"

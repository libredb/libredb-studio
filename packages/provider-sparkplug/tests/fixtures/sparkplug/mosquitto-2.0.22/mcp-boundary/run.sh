#!/bin/sh
# Starts the digest-pinned brokers the MCP boundary capture beside this script was recorded on, each with the
# fixture's own publisher, waits until each answers and the publisher has published, and removes them: the fixture's
# own Mosquitto 2.0.22 broker (tests/fixtures/docker/mosquitto.conf, anonymous, as the fixture is) and a second one
# whose anonymous ACL reads spBv1.0/SekoyaPlant/# alone, each on its own loopback port. Run from the package directory:
#
#   sh tests/fixtures/sparkplug/mosquitto-2.0.22/mcp-boundary/run.sh
#
# The recorder that wrote boundary.json, Studio's legacy tests/live/sparkplug-mcp-boundary.ts, left with Sparkplug B's
# legacy provider and was not ported, so boundary.json is frozen evidence and this script records nothing; it keeps the
# brokers' shape the capture was taken on, and tests/live/sparkplug-mcp-read.ts drives a built Studio against them. This
# provider sends no credential, so none is made. It touches only what it names (containers prefixed SPARKPLUG_PREFIX,
# default prc3-).
set -eu
here="$(cd "$(dirname "$0")" && pwd)"
package="$(cd "$here/../../../../.." && pwd)"
MOSQUITTO_IMAGE="eclipse-mosquitto:2.0.22@sha256:199ea8ef2e35ec2b1b37e59cfd1dbae538ed4dfa4a2251a121a52215a6248a21"
PUBLISHER_IMAGE="python:3.14-slim@sha256:0741d101873c12ab927e6f8653feb8862b9bd58771177acb1b885b95141f91b4"
prefix="${SPARKPLUG_PREFIX:-prc3-}"
BROKER="${prefix}mcp-sparkplug"
NARROW="${prefix}mcp-sparkplug-acl"
PUBLISHER="${prefix}mcp-sparkplug-publisher"
NARROW_PUBLISHER="${prefix}mcp-sparkplug-acl-publisher"
PORT="${SPARKPLUG_MCP_PORT:-17895}"
NARROW_PORT="${SPARKPLUG_MCP_ACL_PORT:-17896}"
work=""

cleanup() {
  docker rm -f -v "$BROKER" "$NARROW" "$PUBLISHER" "$NARROW_PUBLISHER" >/dev/null 2>&1 || true
  if [ -n "$work" ]; then rm -rf "$work"; fi
}
trap cleanup EXIT
cleanup
work="$(mktemp -d)"

# The narrow broker: the fixture's own settings, with an ACL whose anonymous rules (those before any user line) read
# one group and write the namespace, so the fixture's publisher, anonymous as the reader is, publishes every group.
cat > "$work/mosquitto.conf" <<CONF
listener 1883 0.0.0.0
allow_anonymous true
acl_file /mosquitto/config/acl
persistence false
log_dest stdout
log_type all
CONF
cat > "$work/acl" <<CONF
topic read spBv1.0/SekoyaPlant/#
topic write spBv1.0/#
CONF
chmod -R a+rX "$work"

docker run -d --name "$BROKER" --memory 256m -p "127.0.0.1:$PORT:1883" \
  -v "$package/tests/fixtures/docker/mosquitto.conf:/mosquitto/config/mosquitto.conf:ro" "$MOSQUITTO_IMAGE" >/dev/null
docker run -d --name "$NARROW" --memory 256m -p "127.0.0.1:$NARROW_PORT:1883" \
  -v "$work/mosquitto.conf:/mosquitto/config/mosquitto.conf:ro" -v "$work/acl:/mosquitto/config/acl:ro" \
  "$MOSQUITTO_IMAGE" >/dev/null

for name in "$BROKER" "$NARROW"; do
  i=0
  until docker exec "$name" mosquitto_sub -t 'spBv1.0/ready' -C 1 -W 1 -E >/dev/null 2>&1; do
    i=$((i + 1)); [ "$i" -lt 30 ] || { echo "run.sh: $name never answered" >&2; exit 1; }; sleep 1
  done
done
docker run -d --name "$PUBLISHER" --memory 256m --network "container:$BROKER" -v "$package/tests/fixtures/docker:/publisher:ro" \
  "$PUBLISHER_IMAGE" python3 /publisher/publisher.py --host 127.0.0.1 --port 1883 >/dev/null
docker run -d --name "$NARROW_PUBLISHER" --memory 256m --network "container:$NARROW" -v "$package/tests/fixtures/docker:/publisher:ro" \
  "$PUBLISHER_IMAGE" python3 /publisher/publisher.py --host 127.0.0.1 --port 1883 >/dev/null
i=0
until docker exec "$BROKER" mosquitto_sub -t 'spBv1.0/#' -C 1 -W 3 >/dev/null 2>&1; do
  i=$((i + 1)); [ "$i" -lt 30 ] || { echo "run.sh: the publisher never published" >&2; exit 1; }; sleep 1
done

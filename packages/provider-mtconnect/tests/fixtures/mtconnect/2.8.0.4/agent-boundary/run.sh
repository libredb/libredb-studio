#!/bin/sh
# Starts what the agent path's boundary capture, boundary.json beside this script, was recorded on, waits until each
# agent reads its adapter, and removes them: the fixture's adapter (tests/fixtures/docker/init/adapter.py) and two
# agents of the pinned image reading it, one with the fixture's own agent.cfg (AllowPut = false) and one with the same
# configuration but AllowPut = true, each on its own loopback port. Run from the package directory:
#
#   sh tests/fixtures/mtconnect/2.8.0.4/agent-boundary/run.sh
#
# The recorder that wrote the capture, Studio's legacy tests/live/mtconnect-agent-boundary.ts, drove the legacy
# provider's classes and left with them, so the capture is frozen evidence and this script records nothing; it keeps
# the agents' shape the capture was taken on (../README.md). The fixture has no credential, so none is made. Run it
# under the team's docker lock; it touches only what it names.
set -eu
here="$(cd "$(dirname "$0")" && pwd)"
package="$(cd "$here/../../../../.." && pwd)"
AGENT_IMAGE="mtconnect/agent:2.8.0.4@sha256:c42f90850ab70d65ae5e73b14392b3041ed51065bd7bf287658db6f7260df641"
ADAPTER_IMAGE="python:3.14-slim@sha256:0741d101873c12ab927e6f8653feb8862b9bd58771177acb1b885b95141f91b4"
NETWORK="pr319-agent-mtconnect"
ADAPTER="pr319-agent-mtconnect-adapter"
AGENT="pr319-agent-mtconnect"
PUT_AGENT="pr319-agent-mtconnect-put"
PORT=17393
PUT_PORT=17394
put_config="$(mktemp -d)"

cleanup() {
  docker rm -f "$AGENT" "$PUT_AGENT" "$ADAPTER" >/dev/null 2>&1 || true
  docker network rm "$NETWORK" >/dev/null 2>&1 || true
  rm -rf "$put_config"
}
trap cleanup EXIT
cleanup
put_config="$(mktemp -d)"

cp "$package/tests/fixtures/docker/init/devices.xml" "$put_config/devices.xml"
sed 's/^AllowPut = false$/AllowPut = true/' "$package/tests/fixtures/docker/init/agent.cfg" > "$put_config/agent.cfg"
grep -q '^AllowPut = true$' "$put_config/agent.cfg"
chmod -R a+rX "$put_config"

docker network create "$NETWORK" >/dev/null
# The alias is the name the agent's own configuration dials, as in database-compose.yml.
docker run -d --memory 512m --name "$ADAPTER" --network "$NETWORK" --network-alias mtconnect-adapter \
  -v "$package/tests/fixtures/docker/init:/fixture:ro" "$ADAPTER_IMAGE" python /fixture/adapter.py >/dev/null
docker run -d --memory 512m --name "$AGENT" --network "$NETWORK" -v "$package/tests/fixtures/docker/init:/mtconnect/config:ro" \
  -p "127.0.0.1:$PORT:5000" "$AGENT_IMAGE" >/dev/null
docker run -d --memory 512m --name "$PUT_AGENT" --network "$NETWORK" -v "$put_config:/mtconnect/config:ro" \
  -p "127.0.0.1:$PUT_PORT:5000" "$AGENT_IMAGE" >/dev/null

for port in "$PORT" "$PUT_PORT"; do
  i=0
  until curl -fsS "http://127.0.0.1:$port/current" 2>/dev/null | grep -q 'ESTABLISHED'; do
    i=$((i + 1))
    [ "$i" -lt 90 ] || { echo "run.sh: the agent on $port never read its adapter" >&2; exit 1; }
    sleep 1
  done
done

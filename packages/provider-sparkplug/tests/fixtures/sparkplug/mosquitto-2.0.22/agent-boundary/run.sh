#!/bin/sh
# Starts the digest-pinned brokers the agent boundary captures were recorded on, each with the fixture's own publisher,
# waits until each answers and the publisher has published, and removes them: the fixture's own Mosquitto 2.0.22 broker
# (tests/fixtures/docker/mosquitto.conf, anonymous, as the fixture is), whose capture is boundary.json beside this
# script, and a stock EMQX 5.8.9, whose capture is ../../emqx-5.8.9/agent-boundary/boundary.json, each on its own
# loopback port. Run from the package directory:
#
#   sh tests/fixtures/sparkplug/mosquitto-2.0.22/agent-boundary/run.sh
#
# The recorder that wrote the two captures, Studio's legacy tests/live/sparkplug-agent-boundary.ts, left with Sparkplug
# B's legacy provider and was not ported, so both captures are frozen evidence and this script records nothing; it keeps
# the brokers' shape the captures were taken on. This provider sends no credential, so none is made. It touches only
# what it names.
set -eu
here="$(cd "$(dirname "$0")" && pwd)"
package="$(cd "$here/../../../../.." && pwd)"
MOSQUITTO_IMAGE="eclipse-mosquitto:2.0.22@sha256:199ea8ef2e35ec2b1b37e59cfd1dbae538ed4dfa4a2251a121a52215a6248a21"
EMQX_IMAGE="emqx/emqx:5.8.9@sha256:35b46f7aa7a0d51f3959e4344221ac5ec7f948b03e43099286b6c40a07bb393b"
PUBLISHER_IMAGE="python:3.14-slim@sha256:0741d101873c12ab927e6f8653feb8862b9bd58771177acb1b885b95141f91b4"
BROKER="pr321-agent-mosquitto"
EMQX="pr321-agent-emqx"
PUBLISHER="pr321-agent-publisher"
EMQX_PUBLISHER="pr321-agent-emqx-publisher"
PORT=17885
EMQX_PORT=17886

cleanup() {
  docker rm -f "$BROKER" "$EMQX" "$PUBLISHER" "$EMQX_PUBLISHER" >/dev/null 2>&1 || true
}
trap cleanup EXIT
cleanup

docker run -d --name "$BROKER" --memory 256m -p "127.0.0.1:$PORT:1883" \
  -v "$package/tests/fixtures/docker/mosquitto.conf:/mosquitto/config/mosquitto.conf:ro" "$MOSQUITTO_IMAGE" >/dev/null
docker run -d --name "$EMQX" --memory 1g -p "127.0.0.1:$EMQX_PORT:1883" "$EMQX_IMAGE" >/dev/null

i=0
until docker exec "$BROKER" mosquitto_sub -t '$SYS/broker/version' -C 1 -W 2 >/dev/null 2>&1; do
  i=$((i + 1)); [ "$i" -lt 30 ] || { echo "run.sh: Mosquitto never answered" >&2; exit 1; }; sleep 1
done
i=0
until docker exec "$EMQX" emqx ctl status 2>/dev/null | grep -q 'is started'; do
  i=$((i + 1)); [ "$i" -lt 90 ] || { echo "run.sh: EMQX never started" >&2; exit 1; }; sleep 1
done

docker run -d --name "$PUBLISHER" --memory 256m --network "container:$BROKER" -v "$package/tests/fixtures/docker:/publisher:ro" \
  "$PUBLISHER_IMAGE" python3 /publisher/publisher.py --host 127.0.0.1 --port 1883 >/dev/null
docker run -d --name "$EMQX_PUBLISHER" --memory 256m --network "container:$EMQX" -v "$package/tests/fixtures/docker:/publisher:ro" \
  "$PUBLISHER_IMAGE" python3 /publisher/publisher.py --host 127.0.0.1 --port 1883 >/dev/null
i=0
until docker exec "$BROKER" mosquitto_sub -t 'spBv1.0/#' -C 1 -W 3 >/dev/null 2>&1; do
  i=$((i + 1)); [ "$i" -lt 30 ] || { echo "run.sh: the publisher never published" >&2; exit 1; }; sleep 1
done

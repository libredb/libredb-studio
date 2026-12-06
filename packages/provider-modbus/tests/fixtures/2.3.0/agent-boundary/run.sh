#!/bin/sh
# Brings up the two devices the frozen agent boundary capture (boundary.json beside this script) was recorded against:
# the pinned fixture of tests/fixtures/docker (pymodbus, which serves clients concurrently) and a single-client libmodbus
# device built from single-client/ (which serves one client at a time), each a fresh container on its own port, and
# waits until both answer the fixture's tables. It records nothing: boundary.json was written by Studio's legacy
# capture script before the provider moved into this package, and README.md beside this script says what it holds.
#
#   sh tests/fixtures/2.3.0/agent-boundary/run.sh
#
# Run from the package's directory. The containers stay up for a probe by hand, and are removed by name on the next
# run or with `docker rm -f modbus-agent-boundary modbus-agent-boundary-single`. Modbus has no credential, so nothing
# here holds one. Run it under the team's docker lock; it touches only the containers it names.
set -eu
here="$(cd "$(dirname "$0")" && pwd)"
package="$(cd "$here/../../../.." && pwd)"
IMAGE="oitc/modbus-server:2.3.0@sha256:32bfe144512e1f070cf7e7e2513cdcb774d74db142ee5dbad45b21d6d705ab97"
SINGLE_IMAGE="libredb-fixture/modbus-single-client:capture"
NAME="modbus-agent-boundary"
SINGLE_NAME="modbus-agent-boundary-single"
PORT=19502
SINGLE_PORT=19503

docker rm -f "$NAME" "$SINGLE_NAME" >/dev/null 2>&1 || true

docker build -q -t "$SINGLE_IMAGE" "$here/single-client" >/dev/null
docker run -d --name "$NAME" --memory 512m -p "127.0.0.1:$PORT:5020" \
  -v "$package/tests/fixtures/docker/modbus_server.json:/app/modbus_server.json:ro" "$IMAGE" >/dev/null
docker run -d --name "$SINGLE_NAME" --memory 512m -p "127.0.0.1:$SINGLE_PORT:502" "$SINGLE_IMAGE" >/dev/null

cd "$package"
for probe in "$PORT" "$SINGLE_PORT"; do
  i=0
  until MODBUS_PROBE="127.0.0.1:$probe" bun tests/live/modbus-ready-probe.ts --tables >/dev/null 2>&1; do
    i=$((i + 1))
    [ "$i" -lt 60 ] || { echo "run.sh: 127.0.0.1:$probe never answered" >&2; exit 1; }
    sleep 1
  done
done
echo "run.sh: the fixture answers on 127.0.0.1:$PORT and the single-client device on 127.0.0.1:$SINGLE_PORT"

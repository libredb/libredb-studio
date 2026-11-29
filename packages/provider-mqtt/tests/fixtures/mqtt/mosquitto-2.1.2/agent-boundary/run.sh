#!/bin/sh
# Starts the digest-pinned brokers that boundary.json in this directory was recorded on, waits until each answers, and
# removes them:
#
#   sh tests/fixtures/mqtt/mosquitto-2.1.2/agent-boundary/run.sh
#
# A Mosquitto 2.1.2 broker with authentication on, one user that may only read and one that may read and write, and a
# stock EMQX 5.8.9 broker, each on its own loopback port (MQTT_AGENT_PORT, default 17883, and MQTT_AGENT_EMQX_PORT,
# default 17884), in containers named with MQTT_PREFIX (default libredb-agent-mqtt-). The user names and passwords are
# made for the run and kept only in its work directory. The containers and the work directory are removed when the run ends.
#
# The recorder that wrote boundary.json, Studio's legacy tests/live/mqtt-agent-boundary.ts, leaves with MQTT's legacy
# provider and was not ported, so boundary.json is frozen evidence and this script records nothing; it keeps the
# brokers' shape the capture was taken on.
set -eu
MOSQUITTO_IMAGE="eclipse-mosquitto:2.1.2-alpine@sha256:860aeb5d63ce509508f6dcfb2bc8a1c1dd2bc60555b562b45ce90e52d8dabb0f"
EMQX_IMAGE="emqx/emqx:5.8.9@sha256:35b46f7aa7a0d51f3959e4344221ac5ec7f948b03e43099286b6c40a07bb393b"
prefix="${MQTT_PREFIX:-libredb-agent-mqtt-}"
BROKER="${prefix}mosquitto"
EMQX="${prefix}emqx"
PORT="${MQTT_AGENT_PORT:-17883}"
EMQX_PORT="${MQTT_AGENT_EMQX_PORT:-17884}"
work=""

cleanup() {
  docker rm -f -v "$BROKER" "$EMQX" >/dev/null 2>&1 || true
  if [ -n "$work" ]; then rm -rf "$work"; fi
}
trap cleanup EXIT
cleanup
work="$(mktemp -d)"

suffix="$(od -An -N6 -tx1 /dev/urandom | tr -d ' \n')"
reader="reader-$suffix"
reader_secret="$(od -An -N12 -tx1 /dev/urandom | tr -d ' \n')"
writer="writer-$suffix"
writer_secret="$(od -An -N12 -tx1 /dev/urandom | tr -d ' \n')"

cat > "$work/mosquitto.conf" <<CONF
listener 1883 0.0.0.0
allow_anonymous false
password_file /mosquitto/config/passwd
acl_file /mosquitto/config/acl
persistence false
sys_interval 1
CONF
cat > "$work/acl" <<CONF
user $reader
topic read #
topic read \$SYS/#

user $writer
topic readwrite #
topic read \$SYS/#
CONF
: > "$work/passwd"
chmod -R a+rwX "$work"
docker run --rm --memory 256m -v "$work:/w" --entrypoint mosquitto_passwd "$MOSQUITTO_IMAGE" -b /w/passwd "$reader" "$reader_secret" >/dev/null 2>&1
docker run --rm --memory 256m -v "$work:/w" --entrypoint mosquitto_passwd "$MOSQUITTO_IMAGE" -b /w/passwd "$writer" "$writer_secret" >/dev/null 2>&1
docker run -d --name "$BROKER" --memory 256m -p "127.0.0.1:$PORT:1883" \
  -v "$work/mosquitto.conf:/mosquitto/config/mosquitto.conf:ro" \
  -v "$work/passwd:/mosquitto/config/passwd:ro" -v "$work/acl:/mosquitto/config/acl:ro" \
  "$MOSQUITTO_IMAGE" >/dev/null
docker run -d --name "$EMQX" --memory 1g -p "127.0.0.1:$EMQX_PORT:1883" "$EMQX_IMAGE" >/dev/null

i=0
until docker exec "$BROKER" mosquitto_sub -u "$writer" -P "$writer_secret" -t '$SYS/broker/version' -C 1 -W 2 >/dev/null 2>&1; do
  i=$((i + 1)); [ "$i" -lt 30 ] || { echo "run.sh: Mosquitto never answered" >&2; exit 1; }; sleep 1
done
i=0
until docker exec "$EMQX" emqx ctl status 2>/dev/null | grep -q 'is started'; do
  i=$((i + 1)); [ "$i" -lt 90 ] || { echo "run.sh: EMQX never started" >&2; exit 1; }; sleep 1
done

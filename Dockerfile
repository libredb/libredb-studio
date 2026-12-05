# ==============================================================================
# LibreDB Studio - Production Dockerfile
# Optimized for Render, Railway, Fly.io, and Kubernetes
# ==============================================================================

# Bun for fast dependency installation, Node.js for build
# Bun's JIT compiler segfaults under QEMU emulation (ARM64 cross-build),
# so we use Node.js for the Next.js build step.
FROM oven/bun:1.4.4 AS deps
WORKDIR /usr/src/app
RUN apt-get update && apt-get install -y python3 make g++ --no-install-recommends && rm -rf /var/lib/apt/lists/*
# patches/ holds the driver patches package.json's patchedDependencies names; bun install applies
# them and refuses to run without them (docs/TOOLCHAIN.md, "Patched dependencies").
# bunfig.toml carries the hoisted linker, and each workspace package's package.json gets its own
# COPY line before the install; without either the install still exits 0, in another layout or
# without the package (packages/README.md, "Docker").
# The provider loader is a file: dependency, copied whole: without its directory the frozen install fails, and with only
# its package.json the install exits 0 with no code (docs/TOOLCHAIN.md, "The provider loader").
COPY src/lib/provider-loader/ ./src/lib/provider-loader/
COPY package.json bun.lock bunfig.toml ./
COPY patches ./patches
COPY packages/grant-register/package.json ./packages/grant-register/
COPY packages/provider-sdk/package.json ./packages/provider-sdk/
COPY packages/provider-bigquery/package.json ./packages/provider-bigquery/
COPY packages/provider-cassandra/package.json ./packages/provider-cassandra/
COPY packages/provider-clickhouse/package.json ./packages/provider-clickhouse/
COPY packages/provider-couchbase/package.json ./packages/provider-couchbase/
COPY packages/provider-druid/package.json ./packages/provider-druid/
COPY packages/provider-elasticsearch/package.json ./packages/provider-elasticsearch/
COPY packages/provider-databend/package.json ./packages/provider-databend/
COPY packages/provider-etcd/package.json ./packages/provider-etcd/
COPY packages/provider-firestore/package.json ./packages/provider-firestore/
COPY packages/provider-influxdb/package.json ./packages/provider-influxdb/
COPY packages/provider-kafka/package.json ./packages/provider-kafka/
COPY packages/provider-kubernetes/package.json ./packages/provider-kubernetes/
COPY packages/provider-libsql/package.json ./packages/provider-libsql/
COPY packages/provider-milvus/package.json ./packages/provider-milvus/
COPY packages/provider-modbus/package.json ./packages/provider-modbus/
COPY packages/provider-mongodb/package.json ./packages/provider-mongodb/
COPY packages/provider-mqtt/package.json ./packages/provider-mqtt/
COPY packages/provider-mssql/package.json ./packages/provider-mssql/
COPY packages/provider-mtconnect/package.json ./packages/provider-mtconnect/
COPY packages/provider-mysql/package.json ./packages/provider-mysql/
COPY packages/provider-neo4j/package.json ./packages/provider-neo4j/
COPY packages/provider-netconf/package.json ./packages/provider-netconf/
COPY packages/provider-opcua/package.json ./packages/provider-opcua/
COPY packages/provider-oxia/package.json ./packages/provider-oxia/
COPY packages/provider-prometheus/package.json ./packages/provider-prometheus/
COPY packages/provider-qdrant/package.json ./packages/provider-qdrant/
COPY packages/provider-rabbitmq/package.json ./packages/provider-rabbitmq/
COPY packages/provider-redis/package.json ./packages/provider-redis/
COPY packages/provider-s3/package.json ./packages/provider-s3/
COPY packages/provider-snmp/package.json ./packages/provider-snmp/
COPY packages/provider-spark/package.json ./packages/provider-spark/
COPY packages/provider-snowflake/package.json ./packages/provider-snowflake/
COPY packages/provider-sparkplug/package.json ./packages/provider-sparkplug/
COPY packages/provider-sqlite/package.json ./packages/provider-sqlite/
COPY packages/provider-trino/package.json ./packages/provider-trino/
COPY packages/provider-weaviate/package.json ./packages/provider-weaviate/
RUN bun install --frozen-lockfile

# Studio's bundled providers directory (docs/DISTRIBUTION.md, "Bundled providers
# directory"): the bundled step packs and locks the packages
# distribution/bundled-providers.json lists. It runs under Bun on the deps
# stage's workspace install, which only this stage has, so it gets a stage of
# its own built on deps, and the builder below stays Node only. It writes into
# an existing empty directory outside the source tree, as the step requires
# (scripts/bundled-providers.ts); the runner copies that directory to
# /app/providers. A packed package is JavaScript with no native addon (the pack
# step refuses one), so the result does not depend on the build platform.
FROM deps AS bundled-providers
COPY . .
RUN mkdir /usr/src/bundled-providers && bun scripts/bundled-providers.ts --out /usr/src/bundled-providers

# Build with Node.js to avoid Bun/QEMU segfaults on ARM64.
# trixie-slim keeps the toolchain consistent with the oven/bun deps stage, but
# it is no longer load-bearing for the better-sqlite3 native module: v13 ships
# every prebuild inside the package and picks one in the RUNNING process
# (lib/binding.js reads process.platform/arch and detects musl via
# process.report), so neither the ABI nor the libc of the installing stage
# constrains the stage that requires it.
#
# @duckdb/node-api works differently and the reasoning above does NOT transfer:
# its binaries live in separate per-libc, per-platform packages
# (@duckdb/node-bindings-<platform>-<arch>[-musl]), so the libc choice is made
# partly at INSTALL time - which optional package the deps stage fetches - and
# partly at runtime, where @duckdb/node-bindings uses detect-libc to pick
# between whichever ones are present. Every stage here is glibc, so the glibc
# package is the one installed and the one loaded; keeping the stages on the
# same base is what makes that hold.
FROM node:26.13.1-trixie-slim AS builder
WORKDIR /usr/src/app
COPY --from=deps /usr/src/app/node_modules ./node_modules
COPY . .

ENV NEXT_TELEMETRY_DISABLED=1
ENV DOCKER_BUILD=true

# Next.js bakes this prefix into routes and browser bundles. Rebuild to change it.
ARG BASE_PATH=""

ARG JWT_SECRET_BUILD="build-time-placeholder-secret-32ch"
ARG ADMIN_PASSWORD_BUILD="build"
ARG USER_PASSWORD_BUILD="build"
ENV JWT_SECRET=$JWT_SECRET_BUILD
ENV ADMIN_PASSWORD=$ADMIN_PASSWORD_BUILD
ENV USER_PASSWORD=$USER_PASSWORD_BUILD

# Stage Monaco from node_modules into public/ so the editor is served from our own
# origin (issue #247). Explicit here: this bypasses the package.json build script.
RUN node scripts/copy-monaco.mjs && npx next build

# The lock command's module, dist/providers-lock.mjs, which the runner copies
# for the image's `libredb-studio providers lock` (scripts/build-lock-module.mjs).
# dist/ is not in the build context, so it is built here from source.
RUN node scripts/build-lock-module.mjs

# Drop the repo-root extras Next's output file tracing swept into the payload
# (issue #124). Tracing walks the repository root, so `.next/standalone` carries
# `src/`, `scripts/`, the lockfile, the tooling configs and this file - and the
# runner below unpacks all of it onto /app. Shipping application source in a
# production image is a security property before it is a size one.
#
# The deny-list is not reimplemented here: `prune-standalone-payload.sh` is the
# one the release tarballs, .deb/.rpm, snap and the npx cache already use, so a
# new root file leaves every artifact family through one edit. The script refuses
# to run against anything that is not an assembled payload, and the asserts below
# are what turn an over-eager future entry into a failed build rather than a
# provider failing at runtime. `seed-assets/` is not on the list and is COPYed
# explicitly below in any case, where SEED_ASSETS_DIR names it for the server,
# and so is `providers/`, from the bundled-providers stage, where
# LIBREDB_BUNDLED_PROVIDERS_DIR names it; nothing else under /app is read at
# runtime.
#
# HERE rather than in the runner: an `rm` after a COPY deletes the files in a
# later layer while leaving every byte of them in the layer the COPY created.
#
# `public/screenshots` goes with it: 4.4 MB of README and marketing artwork that
# no running container ever serves, because src/app/layout.tsx points social
# previews at raw.githubusercontent.com. It is not a payload-root entry, so the
# deny-list cannot reach it.
#
# The native payload is pruned in the same step, and it is the larger half.
# Neither `@duckdb/node-bindings-<platform>-<arch>[-musl]` package declares a
# libc field, so bun installs the glibc AND the musl one whatever the stage runs
# on; sharp ships the same way; and better-sqlite3 13 carries eight prebuilds
# (darwin, win32, linux, linuxmusl x two arches) plus the 9.9 MB SQLite
# amalgamation it would compile from if it ever had to. Measured in the image
# published on 2026-09-18: 71 MB of musl DuckDB bindings, 19 MB of musl libvips
# and six unloadable prebuilds, none of which any process in a glibc image can
# open. It lands twice, because `next build` writes a second traced copy of
# those packages into `.next/standalone/node_modules` and the runner unpacks it
# onto the same /app the explicit COPYs below land in - which is why the loop
# below walks both trees, and why this step took the image from 892 MB to 649 MB
# (292 MB to 203 MB compressed, amd64) rather than the ~115 MB one tree holds.
#
# GLOBS AND $(node -p process.arch), NEVER A LITERAL. The deps stage installs the
# bindings package for the BUILD arch, so naming linux-x64 would break the arm64
# leg of the same manifest (tests/unit/packaging-duckdb-native.test.ts asserts
# that literal is absent). `*-linux-*` does not match `*-linuxmusl-*`, because
# "linux-" is not a prefix of "linuxmusl-", so the two sharp patterns below are
# each other's complement rather than overlapping.
#
# The `test` lines are the point of the step: a glob that took the payload this
# image DOES load would otherwise surface as a provider failing at runtime, long
# after the build went green.
#
# db2-node (#786) is the opposite of the @duckdb case: one package with all
# eight prebuilt addons at its root, which its index.js reaches through static
# require literals, so file tracing copies every one of them into
# .next/standalone/node_modules/db2-node and nothing else needs a COPY. Only
# that traced tree reaches the runner, so only it is pruned, to the glibc addon
# for the build arch (glob plus $ARCH, as above), then counted and loaded:
# builder and runner share the trixie-slim base, so a load here is a load there.
#
# oracledb keeps every platform's addon on purpose. This is the only variant
# where Thick mode can be turned on at all, the whole build/ directory is ~3 MB,
# and the package resolves the addon at runtime from its own __dirname.
RUN set -eux; \
    bash scripts/lib/prune-standalone-payload.sh .next/standalone; \
    rm -rf public/screenshots .next/standalone/public/screenshots; \
    ARCH="$(node -p 'process.arch')"; \
    for root in node_modules .next/standalone/node_modules; do \
      [ -d "$root/@duckdb" ] && find "$root/@duckdb" -maxdepth 1 -type d -name 'node-bindings-*-musl' -exec rm -rf {} + ; \
      [ -d "$root/@img" ] && find "$root/@img" -maxdepth 1 -type d -name '*-linuxmusl-*' -exec rm -rf {} + ; \
      [ -d "$root/better-sqlite3/prebuilds" ] && find "$root/better-sqlite3/prebuilds" -maxdepth 1 -type f -name '*.node' ! -name "linux-${ARCH}.node" -delete ; \
      rm -rf "$root/better-sqlite3/deps" "$root/better-sqlite3/src" "$root/better-sqlite3/binding.gyp"; \
      true; \
    done; \
    find .next/standalone/node_modules/db2-node -maxdepth 1 -type f -name 'db2-node.*.node' ! -name "db2-node.linux-${ARCH}-gnu.node" -delete; \
    test -f ".next/standalone/node_modules/db2-node/db2-node.linux-${ARCH}-gnu.node"; \
    test "$(find .next/standalone/node_modules/db2-node -name '*.node' | wc -l)" -eq 1; \
    node -e "require('/usr/src/app/.next/standalone/node_modules/db2-node')"; \
    test -f "node_modules/@duckdb/node-bindings-linux-${ARCH}/libduckdb.so"; \
    test -d "node_modules/@img/sharp-libvips-linux-${ARCH}"; \
    test -f "node_modules/better-sqlite3/prebuilds/linux-${ARCH}.node"; \
    test -d node_modules/oracledb/build; \
    test -f .next/standalone/server.js; \
    test -d .next/standalone/node_modules; \
    test ! -e .next/standalone/src; \
    test ! -e .next/standalone/packages; \
    test ! -e .next/standalone/Dockerfile; \
    echo "--- native payload surviving the prune ---"; \
    find node_modules .next/standalone/node_modules \( -name '*.node' -o -name '*.so' -o -name '*.so.*' \) | sort | xargs -r ls -lh | awk '{print $5, $9}'

# Production image - use Node.js slim for lower memory footprint
# trixie-slim: glibc must match the stage where native modules were built (see builder).
FROM node:26.13.1-trixie-slim AS runner
WORKDIR /app

ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1

# Memory optimization for low-memory environments (Render free tier)
# V8 heap limit to prevent OOM on 512MB instances
ENV NODE_OPTIONS="--max-old-space-size=384"

# Where the agent's durable ledger lives, and half of what decides whether the
# agent is available at all (docs/AGENT.md). The workflow SDK's own default is
# ".workflow-data" resolved against the working directory — /app here, the
# container's writable layer: writable, so nothing fails loudly, and discarded on
# the next recreate or image upgrade. docker-compose.yml sets this; a plain
# `docker run` cannot be given a default from outside the image, so it is set
# here for every way this image is started. It sits under /app/data, the
# directory the entrypoint chowns to the app user and the one operators mount a
# volume on — without that volume the run history still dies with the container,
# which is the documented trade, not a silent one.
ENV WORKFLOW_LOCAL_DATA_DIR=/app/data/workflow

# Studio's shutdown handler owns the exit on SIGTERM and SIGINT: it closes the
# HTTP server, waits for the requests in flight, inserts the queued query events
# and closes the providers before it exits (docs/DISTRIBUTION.md, "Stopping the
# server"). Set it to the empty string to leave the exit to Next.js's handler.
ENV NEXT_MANUAL_SIG_HANDLE=true

COPY --from=builder /usr/src/app/public ./public

# Set the correct permission for prerender cache and storage
RUN mkdir -p .next data

# Automatically leverage output traces to reduce image size
# https://nextjs.org/docs/advanced-features/output-file-tracing
COPY --from=builder /usr/src/app/.next/standalone ./
COPY --from=builder /usr/src/app/.next/static ./.next/static

# Copy better-sqlite3 native binding for server storage support. Since v13 the
# package is N-API and self-contained: lib/binding.js resolves
# ../prebuilds/<platform>-<arch>.node relative to itself, so the former
# bindings + file-uri-to-path runtime dependencies are gone (they are no longer
# in the lockfile at all). Keep in sync with scripts/build-standalone-payload.sh.
COPY --from=builder /usr/src/app/node_modules/better-sqlite3 ./node_modules/better-sqlite3
# prebuild-install is only needed at build time, not runtime

# Copy the embedded LibreDB database package. The libredb provider lazy-imports
# it (await import('@libredb/libredb')) so it stays out of client bundles, but
# that also means Next.js output-file-tracing does not include it in the
# standalone server bundle — copy it explicitly so the provider works at runtime.
COPY --from=builder /usr/src/app/node_modules/@libredb/libredb ./node_modules/@libredb/libredb

# Copy the DuckDB driver. Same tracing blind spot as @libredb/libredb (the
# provider lazy-imports it), but a different shape: the driver is FOUR packages,
# not one. @duckdb/node-api -> @duckdb/node-bindings -> a per-platform
# @duckdb/node-bindings-<platform>-<arch> holding duckdb.node next to the
# ~70 MB libduckdb.so it links against (NEEDED libduckdb.so, RUNPATH $ORIGIN,
# so the two must stay in the same directory). Copying the whole @duckdb scope
# in one line is also what keeps the ARM64 cross-build working: the deps stage
# installs only the optional package matching the build arch, so naming a
# platform package here would break that leg. detect-libc is what
# @duckdb/node-bindings requires to choose between a glibc and a musl package;
# it is required inside a try/catch that silently falls back to glibc, so its
# absence would never announce itself - ship it rather than rely on tracing.
# Keep in sync with scripts/build-standalone-payload.sh.
COPY --from=builder /usr/src/app/node_modules/@duckdb ./node_modules/@duckdb
COPY --from=builder /usr/src/app/node_modules/detect-libc ./node_modules/detect-libc

# Copy the Oracle driver (#538). It is pure JavaScript in its default Thin mode,
# which is why it was never copied before, but Thick mode
# (ORACLE_CLIENT_LIB_DIR) makes node-oracledb load a native addon and that addon
# is missed by BOTH build stages, for two separate reasons.
# 1. Bundling: node-oracledb resolves the addon relative to its own __dirname,
#    and Turbopack rewrote that to the literal string /ROOT/node_modules/
#    oracledb/lib, so initOracleClient() died with NJS-045 before it ever looked
#    at the Instant Client. That is why the package is now in
#    serverExternalPackages (next.config.ts); this COPY is what makes "external"
#    resolvable at runtime.
# 2. Tracing: even externalized, Next's output file tracing copies index.js,
#    lib/ and package.json but not build/Release/*.node, because the addon is
#    reached through a computed require(path) rather than a literal specifier -
#    the same blind spot as @libredb/libredb and the @duckdb scope.
# The whole package directory, never one file: build/ holds a binary per
# platform and arch (~3 MB total), and naming one would break the ARM64 leg.
# This image stays Thin-only - no Instant Client, no libaio - so the addon sits
# unused until an operator layers a client on top; see docs/providers/oracle.md.
# Keep in sync with scripts/build-standalone-payload.sh.
COPY --from=builder /usr/src/app/node_modules/oracledb ./node_modules/oracledb

# Notices for the Rust crates compiled into db2-node's addons, which its npm
# tarball does not carry (keep scripts/build-standalone-payload.sh in sync).
COPY --from=builder /usr/src/app/THIRD_PARTY_NOTICES.txt ./THIRD_PARTY_NOTICES.txt

# The built-in samples' committed assets (src/lib/seed/samples.ts). Output file
# tracing never sees them, so they are copied explicitly (keep
# scripts/build-standalone-payload.sh in sync), and SEED_ASSETS_DIR names them
# for the server, so finding them does not depend on the working directory.
COPY --from=builder /usr/src/app/seed-assets ./seed-assets
ENV SEED_ASSETS_DIR=/app/seed-assets
# Studio's bundled providers directory, packed and locked in the bundled-providers
# stage above; LIBREDB_BUNDLED_PROVIDERS_DIR names it for the server, and the Helm
# chart and the OpenShift operator inherit this ENV (docs/DISTRIBUTION.md,
# "Bundled providers directory").
COPY --from=bundled-providers /usr/src/bundled-providers ./providers
ENV LIBREDB_BUNDLED_PROVIDERS_DIR=/app/providers

# Create non-root user for security
#
# The chgrp/chmod pair lets an arbitrary UID whose only group is 0 write the two
# paths the app writes at run time, which is how OpenShift's restricted-v2 SCC
# starts an image ("Support arbitrary user ids" in the OpenShift image creation
# guidelines): /app/data for storage, /app/.next for the cache Next creates on
# first use (the image ships no .next/cache). The sticky bit on .next lets that
# UID create the cache but not unlink or rename what nextjs owns there. Both
# run after the chown -R, which would otherwise set the group back to nodejs.
# Nothing changes for a root start or for uid 1001. There is no USER line,
# because a root-owned bind mount on /app/data needs the root start's chown in
# docker-entrypoint.sh; the Helm chart remains the supported way to run on
# OpenShift. Not recursive: the owner's bits on the two directories are enough,
# and a recursive pass would copy every file under them into a new layer.
RUN addgroup --system --gid 1001 nodejs && \
    adduser --system --uid 1001 nextjs && \
    chown -R nextjs:nodejs /app && \
    chgrp 0 /app/data /app/.next && \
    chmod g=u /app/data && \
    chmod g=u,+t /app/.next

# gosu lets the entrypoint drop from root to the app user after fixing the
# permissions of a mounted (often root-owned) data volume.
RUN apt-get update && apt-get install -y --no-install-recommends gosu && \
    rm -rf /var/lib/apt/lists/*

# Entrypoint makes the SQLite data dir writable by `nextjs` then drops privileges.
# The container starts as root only long enough to chown the volume mount; the
# app process itself runs as the non-root `nextjs` user.
COPY docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
RUN chmod +x /usr/local/bin/docker-entrypoint.sh

# The bind-address resolver the entrypoint runs (issue #432). It lives next to
# the entrypoint, OUTSIDE /app, so a volume mounted on /app cannot hide it, and
# outside the standalone payload so the native channels - which bind 127.0.0.1
# by design (#134) - can never inherit container bind policy.
COPY docker/bind-address.mjs /usr/local/lib/libredb-studio/bind-address.mjs
# The CapRover discovery exporter (docker/discover.mjs) sits next to it for the
# same two reasons. The auto-connect template runs it as a second app, as root
# and with the Docker socket mounted, so it is copied WITHOUT --chown: the
# uid 1001 web process must never be able to rewrite a script that holds the
# socket. No image creates the directory it writes to; Docker creates the named
# volume's root as root:root 0755, the only shape the exporter accepts.
COPY docker/discover.mjs /usr/local/lib/libredb-studio/discover.mjs
# The Kubernetes discovery exporter (docker/discover-kubernetes.mjs) sits next
# to them. It runs as a Deployment of its own whose token reads the credential
# Secrets of the opted-in namespaces, so it is copied WITHOUT --chown as well:
# no uid 1001 process may rewrite it.
COPY docker/discover-kubernetes.mjs /usr/local/lib/libredb-studio/discover-kubernetes.mjs
# The lock command (docs/DISTRIBUTION.md, "Docker"): the module the builder
# built and the wrapper that runs only `providers lock`, linked onto PATH as
# `libredb-studio`. Copied WITHOUT --chown: no uid 1001 process may rewrite
# what an operator runs.
COPY --from=builder /usr/src/app/dist/providers-lock.mjs /usr/local/lib/libredb-studio/providers-lock.mjs
COPY docker/libredb-studio.mjs /usr/local/lib/libredb-studio/libredb-studio.mjs
RUN chmod 755 /usr/local/lib/libredb-studio/libredb-studio.mjs && \
    ln -s /usr/local/lib/libredb-studio/libredb-studio.mjs /usr/local/bin/libredb-studio

# Render uses PORT env variable, default to 3000
EXPOSE 3000/tcp
ENV PORT=3000
# Empty is the "nobody chose" sentinel: an image-level empty ENV suppresses
# Docker's HOSTNAME=<container-id> injection (which the resolver would otherwise
# be unable to tell apart from an operator's own value), while leaving a
# bypassed entrypoint on Next's own `process.env.HOSTNAME || '0.0.0.0'` default -
# i.e. exactly this image's pre-#432 behaviour. Anything non-empty an operator
# passes is honoured verbatim.
ENV HOSTNAME=""

# server.js is created by next build from the standalone output
# https://nextjs.org/docs/pages/api-reference/next-config-js/output
ENTRYPOINT ["docker-entrypoint.sh"]
CMD ["node", "server.js"]

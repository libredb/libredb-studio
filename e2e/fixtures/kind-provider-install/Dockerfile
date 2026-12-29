# A test-only image for ci.yml's kind-provider-install job, built in CI and never pushed or published.
# It is the image the same commit builds from the repository's Dockerfile, less two first-party provider
# packages, so the chart's providers.install init container has two packages to install that the image
# does not hold (issue #3538, acceptance criterion 1). The shipped image keeps every bundled package.
# ci.yml's kind-provider-screen job (#3539) builds it too, as the image whose admin screen installs libSQL.
#
# The two are @libredb/provider-libsql and @libredb/provider-prometheus: small, with no native addon and no
# state directory, which the installer refuses, and each the only package of its engine ids.
# The bundled directory's lock is then written again by the image's own `libredb-studio providers lock`,
# the command that wrote it, so the directory and its lock agree; a hand-written lock would not.
ARG BASE_IMAGE
FROM ${BASE_IMAGE}
RUN set -eux; \
    rm -r /app/providers/@libredb/provider-libsql /app/providers/@libredb/provider-prometheus; \
    libredb-studio providers lock --dir /app/providers; \
    if grep -q -e '@libredb/provider-libsql' -e '@libredb/provider-prometheus' /app/providers/providers.lock.json; then exit 1; fi

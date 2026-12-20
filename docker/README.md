# docker/

This directory holds two kinds of files: helpers the Studio image runs, and the fixtures of the development databases.

The image helpers are the top-level `.mjs` files, which the Dockerfiles copy into the image.
`bind-address.mjs` picks the address the server binds, `libredb-studio.mjs` is the image's `libredb-studio` command, and `discover.mjs` and `discover-kubernetes.mjs` are the discovery exporters of [docs/SEED_CONNECTIONS.md](../docs/SEED_CONNECTIONS.md).

Every subdirectory holds what [database-compose.yml](../database-compose.yml) mounts into a database service: init scripts, seed data, certificate and key scripts, and the seed one-shots.
`postgres.yml` starts a single development database on its own.
`lock-requirements.sh` writes a Python seed one-shot's `requirements.txt` from its `requirements.in`, every package pinned by hash.

Every database provider is a package in [libredb/libredb-studio-plugins](https://github.com/libredb/libredb-studio-plugins).
An engine's fixture notes, the servers, principals, seeded data and measured bounds, live in its package under `providers/<name>/tests/fixtures/docker/`, beside that package's own compose file.
The comments in this directory and in `database-compose.yml` call that file "the fixture README".

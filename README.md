<p align="center">
  <img src="public/logo.svg" width="160" alt="LibreDB Studio logo" />
</p>

<h1 align="center">LibreDB Studio</h1>

<p align="center">
  The database editor that deploys next to your data, not onto your laptop.
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-yellow.svg" alt="License: MIT"></a>
  <a href="https://www.npmjs.com/package/@libredb/studio"><img src="https://img.shields.io/npm/v/@libredb/studio" alt="npm version"></a>
  <a href="https://codecov.io/github/libredb/libredb-studio"><img src="https://codecov.io/github/libredb/libredb-studio/graph/badge.svg?token=VA6CO9R7IH" alt="Coverage"></a>
  <a href="https://artifacthub.io/packages/helm/libredb-studio/libredb-studio"><img src="https://img.shields.io/endpoint?url=https://artifacthub.io/badge/repository/libredb-studio" alt="Artifact Hub"></a>
</p>

<p align="center">
  <b>English</b> ·
  <a href="docs/i18n/README.zh-CN.md">简体中文</a> ·
  <a href="docs/i18n/README.ja.md">日本語</a> ·
  <a href="docs/i18n/README.es.md">Español</a> ·
  <a href="docs/i18n/README.ur.md">اردو</a> ·
  <a href="docs/i18n/README.hi.md">हिन्दी</a> ·
  <a href="docs/i18n/README.ko.md">한국어</a> ·
  <a href="docs/i18n/README.pt-BR.md">Português (Brasil)</a> ·
  <a href="docs/i18n/README.ru.md">Русский</a> ·
  <a href="docs/i18n/README.id.md">Bahasa Indonesia</a>
</p>

<p align="center">
  <img src="public/screenshots/hero-demo.gif" alt="The agent of LibreDB Studio answers how many people work in each department and what they earn on average; its query is then opened in a new tab and run, and its rows become a bar chart" width="100%" />
</p>

LibreDB Studio is a browser-based database IDE for teams, deployed next to your databases: as a container, a Helm chart, an OpenShift operator, a one-click template on your PaaS, or a library inside your own product.
Studio reaches each database from inside its network, so no database port has to face the internet.
Each engine plugs in as a provider package, so the same explorer, editor and results grid work across SQL and NoSQL databases, message brokers, object storage, log stores, directories, health record servers, medical image archives and industrial protocols.
Single sign-on, roles, the audit log and the AI features all ship under the MIT license.

LibreDB Studio is listed by the PostgreSQL project and in the documentation or ecosystem pages of Oracle, MySQL, Redis, ClickHouse, MariaDB, DuckDB and [many other projects](docs/LISTINGS.md).

## Features

- Connections over TLS and an SSH tunnel where the engine supports them, kept in the browser or on the server in SQLite, LibreDB or PostgreSQL ([storage](docs/STORAGE.md)).
- A Monaco editor with schema-aware autocomplete, tabs and saved queries, and visual EXPLAIN plans where the engine supports them.
- A virtualized results grid with column filters, a pivot table, charts and CSV, JSON or SQL export, plus inline editing where the engine supports it.
- ER diagrams, schema diff with migration DDL, and a snapshot timeline, where the engine supports them.
- A database agent that you ask in your own words: it runs read-only queries, answers with the rows it read below the text, and shows a query you can open in a new tab and run, with Gemini, OpenAI, Ollama or any OpenAI-compatible model ([agent guide](docs/AGENT_GUIDE.md)).
- An MCP server, off by default, through which an AI client of your own reads schemas and runs read-only queries on the connections you opt in ([MCP](docs/MCP.md)).
- A settings page for admins: with server storage, the AI model, the agent, MCP, the rate limits and the file limits are changed in the browser without a restart, and a value set in the environment wins ([administration](docs/FEATURES.md#administration)).
- Local accounts with two-factor codes and passkeys, or single sign-on through OpenID Connect or OpenShift, with admin and user roles and an audit log.
- Monitoring and maintenance for admins where the engine supports them, and seed connections that give a team its databases at first sign-in ([seed connections](docs/SEED_CONNECTIONS.md)).

Everything Studio does, area by area, is in [docs/FEATURES.md](docs/FEATURES.md).

## Quick start

```bash
docker run -p 3000:3000 --memory 1g --restart unless-stopped -v libredb-data:/app/data -e STORAGE_PROVIDER=sqlite ghcr.io/libredb/libredb-studio:latest
```

Open http://localhost:3000 and sign in as `admin@libredb.org` with the password the first start prints in the terminal.
The volume keeps connections, accounts and settings when the container is replaced.
A new server begins with a few widely used engines: to use another one, add it under **Admin, Engines** and restart the container.
Docker starts Studio again after a crash or a reboot, until you stop it with Ctrl-C or `docker stop`.
With Node.js 24 or later and no Docker, `npx @libredb/studio` does the same.

> If the browser reaches Studio at anything other than localhost or HTTPS (`http://192.168.x.x:3000` on a LAN, for example), serve Studio over HTTPS, or set `AUTH_COOKIE_SECURE=false` on a trusted network.
> Without either, the browser drops the session cookie: the health check passes, but password sign-in stops with an error that says so.

To try it without installing anything, open [app.libredb.org](https://app.libredb.org), which signs in with single sign-on, or [trial.libredb.org](https://trial.libredb.org), as `admin@libredb.org` with `Admin!2026` or `user@libredb.org` with `User!2026`.

## Install

| Channel | Command |
| :--- | :--- |
| Docker | `docker run -p 3000:3000 --memory 1g --restart unless-stopped -v libredb-data:/app/data -e STORAGE_PROVIDER=sqlite ghcr.io/libredb/libredb-studio:latest` |
| Helm | `helm install libredb oci://ghcr.io/libredb/charts/libredb-studio` |
| npx (Node.js 24+) | `npx @libredb/studio` |
| Homebrew (6.0.13+) | `brew trust libredb/tap && brew install libredb/tap/libredb-studio` |
| Snap | `sudo snap install libredb-studio` |
| winget | `winget install LibreDB.Studio` |
| Debian, Ubuntu (server) | `sudo dpkg -i libredb-studio_<version>_amd64.deb` from a [release](https://github.com/libredb/libredb-studio/releases); RPM and arm64 in [the package guide](docs/DISTRIBUTION.md#linux-packages-deb--rpm) |
| Desktop app | AppImage, Debian package, Flatpak from FlatPark, a macOS .dmg or a Windows installer, in [the desktop guide](docs/DISTRIBUTION.md#desktop-app) |
| VS Code extension | `code --install-extension libredb.libredb-studio` |

Every channel, with its configuration, image variants and upgrades, is in [docs/DISTRIBUTION.md](docs/DISTRIBUTION.md).
On Kubernetes, start from the [chart README](charts/libredb-studio/README.md); on OpenShift, from [docs/OPENSHIFT.md](docs/OPENSHIFT.md); on Rancher, from [docs/RANCHER.md](docs/RANCHER.md).
To put the editor inside your own React app, install `@libredb/studio` from npm and read [docs/EMBEDDING.md](docs/EMBEDDING.md).

## One-click deploy

[![Deploy to Koyeb](https://www.koyeb.com/static/images/deploy/button.svg)](https://app.koyeb.com/deploy?name=libredb-studio&type=docker&image=ghcr.io%2Flibredb%2Flibredb-studio%3Alatest&instance_type=free&regions=fra&instances_min=0&autoscaling_sleep_idle_delay=3900&env%5BADMIN_EMAIL%5D=admin%40libredb.org&env%5BJWT_SECRET%5D=set_a_real_secret&env%5BLLM_API_KEY%5D=your_GEMINI_API_KEY&env%5BLLM_MODEL%5D=gemini-2.5-flash&env%5BLLM_PROVIDER%5D=gemini&env%5BNEXT_PUBLIC_AUTH_PROVIDER%5D=local&env%5BSTORAGE_PROVIDER%5D=local&ports=3000%3Bhttp%3B%2F&hc_protocol%5B3000%5D=tcp&hc_grace_period%5B3000%5D=5&hc_interval%5B3000%5D=30&hc_restart_limit%5B3000%5D=3&hc_timeout%5B3000%5D=5&hc_path%5B3000%5D=%2F&hc_method%5B3000%5D=get)
[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/libredb/libredb-studio)
[![Deploy on Railway](https://railway.com/button.svg)](https://railway.com/deploy/libredb-studio?referralCode=libredb&utm_medium=integration&utm_source=template&utm_campaign=generic)
[![Deploy on Sealos](https://sealos.io/Deploy-on-Sealos.svg)](https://sealos.io/products/app-store/libredb-studio)
[![Deploy on DigitalOcean](https://img.shields.io/badge/Deploy%20on-DigitalOcean-0080FF?style=for-the-badge&logo=digitalocean&logoColor=white)](https://marketplace.digitalocean.com/apps/libredb-studio)
[![Deploy on CapRover](https://img.shields.io/badge/Deploy%20on-CapRover-2474ed?style=for-the-badge&logo=docker&logoColor=white)](https://github.com/caprover/one-click-apps/blob/master/public/v5/apps/libredb-studio.yml)
[![Deploy on Fly.io](https://img.shields.io/badge/Deploy%20on-Fly.io-24175B?style=for-the-badge&logo=flydotio&logoColor=white)](docs/DISTRIBUTION.md#flyio)
[![Deploy on Dokploy](https://img.shields.io/badge/Deploy%20on-Dokploy-1F2937?style=for-the-badge&logo=docker&logoColor=white)](https://templates.dokploy.com)
[![Deploy on Easypanel](https://easypanel.io/img/deploy-on-easypanel-40.svg)](https://easypanel.io/templates/libredb-studio)
[![Deploy on ZopDay](https://zop.dev/deploytozopday-inkhard.svg)](https://zop.dev/zopday/app/deploy?image=ghcr.io/libredb/libredb-studio:latest&port=3000)
[![Deploy on Pethost](https://pethost.dev/button.svg)](https://console.pethost.dev/?template=libredb-studio)
[![Deploy on Weeny Cloud](.github/assets/deploy-on-weeny-cloud.svg)](https://weeny.cloud/deploy/libredb-studio)
[![Deploy on Hostim](https://hostim.dev/img/deploy-button.svg)](https://console.hostim.dev/dashboard?preview=1&modal=1&template=libredb-studio)

What each platform asks you to set before the first start is in [docs/DISTRIBUTION.md](docs/DISTRIBUTION.md#one-click-platforms).

## Supported engines

Under an engine's name, a smaller line lists the compatible products the same provider connects to.
All of them come with Studio, and a new server with a [server store](docs/STORAGE.md) begins with a few of them in use: an administrator adds the others under **Admin, Engines**, without a download ([Choosing the engines](docs/PROVIDER_HOST.md#choosing-the-engines)).

<!-- providers-start -->
<!-- Generated by `bun run providers:docs` from the manifests of the bundled provider packages: edit a manifest, never this text. -->

<table>
<tr><td>Amazon Athena</td><td>Amazon DynamoDB<br><sub>DynamoDB Local, ScyllaDB Alternator</sub></td><td>Amazon Redshift</td><td>Apache ActiveMQ Classic</td></tr>
<tr><td>Apache Artemis</td><td>Apache Cassandra<br><sub>ScyllaDB</sub></td><td>Apache CouchDB</td><td>Apache Druid</td></tr>
<tr><td>Apache HBase</td><td>Apache Hive<br><sub>Apache Kyuubi</sub></td><td>Apache Iceberg<br><sub>Apache Polaris, Lakekeeper, Project Nessie, Apache Gravitino, Unity Catalog, SeaweedFS Iceberg Catalog</sub></td><td>Apache Ignite<br><sub>GridGain</sub></td></tr>
<tr><td>Apache Impala</td><td>Apache IoTDB</td><td>Apache IoTDB (table model)</td><td>Apache Kafka<br><sub>Redpanda, Confluent Platform</sub></td></tr>
<tr><td>Apache Pulsar</td><td>Apache Solr</td><td>Apache Spark</td><td>Apache ZooKeeper</td></tr>
<tr><td>Azure Storage<br><sub>Azurite</sub></td><td>BigQuery</td><td>ChirpStack</td><td>Chroma</td></tr>
<tr><td>ClickHouse</td><td>Cloudflare D1</td><td>Consul</td><td>Couchbase</td></tr>
<tr><td>CUBRID</td><td>Databend</td><td>Databricks</td><td>Db2 LUW</td></tr>
<tr><td>Dgraph</td><td>DICOMweb archive<br><sub>Orthanc, dcm4chee-arc</sub></td><td>Dremio</td><td>DuckDB</td></tr>
<tr><td>Elasticsearch</td><td>etcd</td><td>Exasol</td><td>FHIR server<br><sub>HAPI FHIR, Blaze, Medplum</sub></td></tr>
<tr><td>Firebird</td><td>Firestore</td><td>gNMI</td><td>Google Cloud Spanner</td></tr>
<tr><td>Google Cloud Spanner (PostgreSQL)</td><td>Google Sheets</td><td>Grafana Loki</td><td>Graylog</td></tr>
<tr><td>GreptimeDB</td><td>Harper</td><td>InfluxDB (InfluxQL)</td><td>InfluxDB 3 (SQL)</td></tr>
<tr><td>InterSystems IRIS</td><td>Kubernetes</td><td>LDAP<br><sub>OpenLDAP, 389 Directory Server, Samba AD</sub></td><td>LibreDB</td></tr>
<tr><td>libSQL</td><td>Manticore Search</td><td>Meilisearch</td><td>Microsoft Access</td></tr>
<tr><td>Milvus</td><td>Modbus</td><td>MongoDB<br><sub>FerretDB, Percona Server for MongoDB</sub></td><td>MQTT<br><sub>Eclipse Mosquitto, EMQX, HiveMQ CE, NanoMQ</sub></td></tr>
<tr><td>MTConnect</td><td>MySQL<br><sub>MariaDB, Percona Server for MySQL, TiDB, StarRocks, Apache Doris, Vitess, OceanBase, SingleStore, Dolt, GreatSQL</sub></td><td>NATS</td><td>Neo4j</td></tr>
<tr><td>NETCONF</td><td>OPC UA</td><td>OpenSearch</td><td>Oracle</td></tr>
<tr><td>Oxia</td><td>PostgreSQL<br><sub>Citus, CockroachDB, Materialize, RisingWave, OrioleDB, TimescaleDB, YugabyteDB, Apache Cloudberry (incubating), Greenplum, AlloyDB Omni, ParadeDB, Percona Distribution for PostgreSQL, Neon, Supabase, PostGIS, pgvector, Apache AGE</sub></td><td>Presto</td><td>Prometheus<br><sub>VictoriaMetrics, Thanos, Grafana Mimir, Cortex</sub></td></tr>
<tr><td>Qdrant</td><td>QuestDB</td><td>RabbitMQ</td><td>Redis<br><sub>Valkey, DragonflyDB, KeyDB, Garnet, FalkorDB, Redict, Kvrocks</sub></td></tr>
<tr><td>rqlite</td><td>S3-compatible object storage<br><sub>MinIO, Garage, RustFS, Ceph, SeaweedFS</sub></td><td>Salesforce</td><td>SAP HANA</td></tr>
<tr><td>SNMP</td><td>Snowflake</td><td>Sparkplug B</td><td>SPARQL<br><sub>Apache Jena Fuseki, Eclipse RDF4J, Oxigraph, Virtuoso Open Source, QLever</sub></td></tr>
<tr><td>SQL Server</td><td>SQLite</td><td>SurrealDB</td><td>TDengine</td></tr>
<tr><td>The Things Stack</td><td>Timeplus Proton</td><td>Trino</td><td>Typesense</td></tr>
<tr><td>VictoriaLogs</td><td>Weaviate</td><td></td><td></td></tr>
</table>

Each engine's package, connection fields, TLS modes, SSH tunnel, write reach, MCP exposure and tested versions are in [the provider list](docs/DATABASE_PROVIDERS.md).
<!-- providers-end -->

## Documentation

| Topic | Documents |
| :--- | :--- |
| Install, configure, upgrade | [docs/DISTRIBUTION.md](docs/DISTRIBUTION.md), [memory](docs/MEMORY.md), [.env.example](.env.example), [VS Code extension](vscode-extension/README.md) |
| Kubernetes | [Helm chart](charts/libredb-studio/README.md), [chart design](docs/HELM_CHART.md), [OpenShift](docs/OPENSHIFT.md), [Rancher](docs/RANCHER.md) |
| Sign-in | [OpenID Connect](docs/OIDC.md), [two-factor](docs/MFA.md), [passkeys](docs/PASSKEYS.md), [launch links](docs/LAUNCH.md) |
| Connections and storage | [seed connections](docs/SEED_CONNECTIONS.md), [storage](docs/STORAGE.md), [provider list](docs/DATABASE_PROVIDERS.md) |
| AI | [agent guide](docs/AGENT_GUIDE.md), [what leaves the machine](docs/AGENT_DATA_FLOW.md), [local models](docs/llms/README.md), [MCP](docs/MCP.md) |
| Security | [security controls](docs/SECURITY_CONTROLS.md), [reporting a vulnerability](SECURITY.md) |
| Internals | [architecture](docs/ARCHITECTURE.md), [API](docs/API_DOCS.md), [provider packages](https://github.com/libredb/libredb-studio-plugins) |

## Contributing

Start with [CONTRIBUTING.md](CONTRIBUTING.md) and a [good first issue](https://github.com/libredb/libredb-studio/labels/good%20first%20issue); each one says how to check that it is done.
Every change lands with its tests, and everyone who has made one is named in [CONTRIBUTORS.md](CONTRIBUTORS.md).
Questions and ideas are welcome in [Discussions](https://github.com/libredb/libredb-studio/discussions).

## Sponsors

LibreDB Studio is free, and [sponsoring it](https://github.com/sponsors/libredb) pays for maintenance, fixes and new providers.

Docker, BrowserStack and Tailscale cover running costs of the project through their open source programs, listed with their full entries at [libredb.org/supporters](https://libredb.org/supporters/).
A place here cannot be bought, and none of them endorses LibreDB Studio.

- [Docker](https://www.docker.com/community/open-source/): the Docker-Sponsored Open Source program, which removes pull rate limits for everyone pulling the image from Docker Hub.
- [BrowserStack](https://www.browserstack.com/open-source): real browsers and devices for Safari, older WebKit and mobile layout.
  This project is tested with BrowserStack.
- [Tailscale](https://tailscale.com/opensource): the private network maintainers use to reach the database test hosts without exposing their ports.

## License

LibreDB Studio is MIT licensed ([LICENSE](LICENSE)); one dependency, `elkjs`, is under EPL-2.0 ([third-party licenses](docs/THIRD_PARTY_LICENSES.md)).

Apache, [Apache Kafka](https://kafka.apache.org/), Kafka, [Apache Cassandra](https://cassandra.apache.org/), Cassandra, [Apache Druid](https://druid.apache.org/), Druid, [Apache Doris](https://doris.apache.org/), Doris, [Apache Cloudberry](https://cloudberry.apache.org/), Cloudberry, [Apache Spark](https://spark.apache.org/), Spark and the Apache feather logo are either registered trademarks or trademarks of [The Apache Software Foundation](https://www.apache.org/) in the United States and/or other countries, and RabbitMQ is a trademark of Broadcom Inc.
LibreDB Studio has no affiliation with and is not endorsed by The Apache Software Foundation, Broadcom or any other owner of a product named here.
All other product names are trademarks of their respective owners and are named here only to say which systems LibreDB Studio connects to.

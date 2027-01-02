<p align="center">
  <img src="../../public/logo.svg" width="160" alt="LibreDB Studio 标志" />
</p>

<h1 align="center">LibreDB Studio</h1>

<p align="center">
  部署在数据旁边，而不是装在你笔记本上的数据库编辑器。
</p>

<p align="center">
  <a href="../../LICENSE"><img src="https://img.shields.io/badge/License-MIT-yellow.svg" alt="License: MIT"></a>
  <a href="https://www.npmjs.com/package/@libredb/studio"><img src="https://img.shields.io/npm/v/@libredb/studio" alt="npm version"></a>
  <a href="https://codecov.io/github/libredb/libredb-studio"><img src="https://codecov.io/github/libredb/libredb-studio/graph/badge.svg?token=VA6CO9R7IH" alt="Coverage"></a>
  <a href="https://artifacthub.io/packages/helm/libredb-studio/libredb-studio"><img src="https://img.shields.io/endpoint?url=https://artifacthub.io/badge/repository/libredb-studio" alt="Artifact Hub"></a>
</p>

<p align="center">
  <a href="../../README.md">English</a> ·
  <b>简体中文</b> ·
  <a href="README.ja.md">日本語</a> ·
  <a href="README.es.md">Español</a> ·
  <a href="README.ur.md">اردو</a> ·
  <a href="README.hi.md">हिन्दी</a> ·
  <a href="README.ko.md">한국어</a> ·
  <a href="README.pt-BR.md">Português (Brasil)</a> ·
  <a href="README.ru.md">Русский</a> ·
  <a href="README.id.md">Bahasa Indonesia</a>
</p>

<p align="center">
  <img src="../../public/screenshots/hero-demo.gif" alt="LibreDB Studio 的 Agent 回答每个部门有多少人以及他们的平均工资；随后在新标签页中打开并运行它的查询，并把结果行显示为柱状图" width="100%" />
</p>

> 本 README 是英文 README 的翻译，内容可能落后于英文版。
> 两者不一致时，以[英文版](../../README.md)为准。

LibreDB Studio 是一款面向团队、基于浏览器的数据库 IDE，部署在你的数据库旁边：可以是一个容器、一个 Helm chart、一个 OpenShift operator、你所用 PaaS 上的一键模板，或嵌入你自己产品中的一个库。
Studio 从每个数据库所在的网络内部访问它，因此不需要把任何数据库端口暴露到互联网上。
每个引擎都以 provider 包的形式接入，所以同一套对象浏览器、编辑器和结果表格可以用于 SQL 和 NoSQL 数据库、消息代理、对象存储、日志存储、目录服务、健康档案服务器、医学影像归档系统以及工业协议。
单点登录、角色、审计日志和 AI 功能全部以 MIT 许可证发布。

LibreDB Studio 已被 PostgreSQL 项目收录，也出现在 Oracle、MySQL、Redis、ClickHouse、MariaDB、DuckDB 以及[许多其他项目](../LISTINGS.md)的文档或生态页面中。

## 功能

- 在引擎支持时通过 TLS 和 SSH 隧道建立连接，连接信息保存在浏览器中，或保存在服务器端的 SQLite、LibreDB 或 PostgreSQL 中（[存储](../STORAGE.md)）。
- Monaco 编辑器，提供感知 schema 的自动补全、标签页和已保存的查询，并在引擎支持时提供可视化的 EXPLAIN 执行计划。
- 虚拟化的结果表格，支持列筛选、数据透视表、图表以及 CSV、JSON 或 SQL 导出，在引擎支持时还可以直接在表格中编辑。
- 在引擎支持时提供 ER 图、附带迁移 DDL 的 schema 差异对比，以及快照时间线。
- 用自己的话提问的数据库 Agent：它运行只读查询，回答时在文字下方显示读取到的行，并给出可在新标签页中打开并运行的查询，可搭配 Gemini、OpenAI、Ollama 或任何兼容 OpenAI 的模型（[Agent 指南](../AGENT_GUIDE.md)）。
- MCP 服务器，默认关闭：你自己的 AI 客户端可以通过它读取 schema，并在你选择开放的连接上执行只读查询（[MCP](../MCP.md)）。
- 面向管理员的设置页面：使用服务器端存储时，可在浏览器中修改 AI 模型、Agent、MCP、速率限制和文件限制，无需重启；在环境变量中设置的值优先（[管理](../FEATURES.md#administration)）。
- 本地账户，支持双因素验证码和通行密钥，也可以通过 OpenID Connect 或 OpenShift 单点登录，并提供管理员和普通用户两种角色以及审计日志。
- 在引擎支持时为管理员提供监控和维护功能，种子连接让团队在首次登录时就能拿到自己的数据库（[种子连接](../SEED_CONNECTIONS.md)）。

Studio 的全部功能，按领域分列，见 [docs/FEATURES.md](../FEATURES.md)。

## 快速开始

```bash
docker run -p 3000:3000 --memory 1g --restart unless-stopped -v libredb-data:/app/data -e STORAGE_PROVIDER=sqlite ghcr.io/libredb/libredb-studio:latest
```

打开 http://localhost:3000，用 `admin@libredb.org` 和首次启动时终端里打印的密码登录。
有 Node.js 24 或更高版本而没有 Docker 时，`npx @libredb/studio` 的效果相同。

> 如果浏览器不是通过 localhost 或 HTTPS 访问 Studio（例如局域网里的 `http://192.168.x.x:3000`），请通过 HTTPS 提供 Studio，或在可信网络中设置 `AUTH_COOKIE_SECURE=false`。
> 两者都没有时，浏览器会丢弃会话 cookie：健康检查能通过，但密码登录会停下，并显示一条说明原因的错误。

不想安装任何东西也可以直接试用：打开 [app.libredb.org](https://app.libredb.org)，它通过单点登录进入，或打开 [trial.libredb.org](https://trial.libredb.org)，以 `admin@libredb.org` 和 `Admin!2026`，或 `user@libredb.org` 和 `User!2026` 登录。

## 安装

| 渠道 | 命令 |
| :--- | :--- |
| Docker | `docker run -p 3000:3000 --memory 1g --restart unless-stopped -v libredb-data:/app/data -e STORAGE_PROVIDER=sqlite ghcr.io/libredb/libredb-studio:latest` |
| Helm | `helm install libredb oci://ghcr.io/libredb/charts/libredb-studio` |
| npx（Node.js 24+） | `npx @libredb/studio` |
| Homebrew（6.0.13+） | `brew trust libredb/tap && brew install libredb/tap/libredb-studio` |
| Snap | `sudo snap install libredb-studio` |
| winget | `winget install LibreDB.Studio` |
| Debian、Ubuntu（服务器） | `sudo dpkg -i libredb-studio_<version>_amd64.deb`，安装包从[发布页面](https://github.com/libredb/libredb-studio/releases)下载；RPM 和 arm64 见[软件包指南](../DISTRIBUTION.md#linux-packages-deb--rpm) |
| 桌面应用 | AppImage、Debian 包、来自 FlatPark 的 Flatpak、macOS .dmg，或 Windows 安装程序，见[桌面应用指南](../DISTRIBUTION.md#desktop-app) |
| VS Code 扩展 | `code --install-extension libredb.libredb-studio` |

每个渠道及其配置、镜像变体和升级方式，见 [docs/DISTRIBUTION.md](../DISTRIBUTION.md)。
在 Kubernetes 上，从 [chart 的 README](../../charts/libredb-studio/README.md) 开始；在 OpenShift 上，从 [docs/OPENSHIFT.md](../OPENSHIFT.md) 开始；在 Rancher 上，从 [docs/RANCHER.md](../RANCHER.md) 开始。
要把编辑器放进你自己的 React 应用，请从 npm 安装 `@libredb/studio`，并阅读 [docs/EMBEDDING.md](../EMBEDDING.md)。

## 一键部署

[![Deploy to Koyeb](https://www.koyeb.com/static/images/deploy/button.svg)](https://app.koyeb.com/deploy?name=libredb-studio&type=docker&image=ghcr.io%2Flibredb%2Flibredb-studio%3Alatest&instance_type=free&regions=fra&instances_min=0&autoscaling_sleep_idle_delay=3900&env%5BADMIN_EMAIL%5D=admin%40libredb.org&env%5BJWT_SECRET%5D=set_a_real_secret&env%5BLLM_API_KEY%5D=your_GEMINI_API_KEY&env%5BLLM_MODEL%5D=gemini-2.5-flash&env%5BLLM_PROVIDER%5D=gemini&env%5BNEXT_PUBLIC_AUTH_PROVIDER%5D=local&env%5BSTORAGE_PROVIDER%5D=local&ports=3000%3Bhttp%3B%2F&hc_protocol%5B3000%5D=tcp&hc_grace_period%5B3000%5D=5&hc_interval%5B3000%5D=30&hc_restart_limit%5B3000%5D=3&hc_timeout%5B3000%5D=5&hc_path%5B3000%5D=%2F&hc_method%5B3000%5D=get)
[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/libredb/libredb-studio)
[![Deploy on Railway](https://railway.com/button.svg)](https://railway.com/deploy/libredb-studio?referralCode=libredb&utm_medium=integration&utm_source=template&utm_campaign=generic)
[![Deploy on Sealos](https://sealos.io/Deploy-on-Sealos.svg)](https://sealos.io/products/app-store/libredb-studio)
[![Deploy on DigitalOcean](https://img.shields.io/badge/Deploy%20on-DigitalOcean-0080FF?style=for-the-badge&logo=digitalocean&logoColor=white)](https://marketplace.digitalocean.com/apps/libredb-studio)
[![Deploy on CapRover](https://img.shields.io/badge/Deploy%20on-CapRover-2474ed?style=for-the-badge&logo=docker&logoColor=white)](https://github.com/caprover/one-click-apps/blob/master/public/v5/apps/libredb-studio.yml)
[![Deploy on Fly.io](https://img.shields.io/badge/Deploy%20on-Fly.io-24175B?style=for-the-badge&logo=flydotio&logoColor=white)](../DISTRIBUTION.md#flyio)
[![Deploy on Dokploy](https://img.shields.io/badge/Deploy%20on-Dokploy-1F2937?style=for-the-badge&logo=docker&logoColor=white)](https://templates.dokploy.com)
[![Deploy on Easypanel](https://easypanel.io/img/deploy-on-easypanel-40.svg)](https://easypanel.io/templates/libredb-studio)
[![Deploy on ZopDay](https://zop.dev/deploytozopday-inkhard.svg)](https://zop.dev/zopday/app/deploy?image=ghcr.io/libredb/libredb-studio:latest&port=3000)
[![Deploy on Pethost](https://pethost.dev/button.svg)](https://console.pethost.dev/?template=libredb-studio)

各平台在首次启动前要求你设置哪些内容，见 [docs/DISTRIBUTION.md](../DISTRIBUTION.md#one-click-platforms)。

## 支持的引擎

引擎名称下方较小的一行，列出同一个 provider 也能连接的兼容产品。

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

Each engine's package, connection fields, TLS modes, SSH tunnel, write reach, MCP exposure and tested versions are in [the provider list](../DATABASE_PROVIDERS.md).
<!-- providers-end -->

## 文档

| 主题 | 文档 |
| :--- | :--- |
| 安装、配置、升级 | [docs/DISTRIBUTION.md](../DISTRIBUTION.md)、[.env.example](../../.env.example)、[VS Code 扩展](../../vscode-extension/README.md) |
| Kubernetes | [Helm chart](../../charts/libredb-studio/README.md)、[chart 设计](../HELM_CHART.md)、[OpenShift](../OPENSHIFT.md)、[Rancher](../RANCHER.md) |
| 登录 | [OpenID Connect](../OIDC.md)、[双因素认证](../MFA.md)、[通行密钥](../PASSKEYS.md)、[启动链接](../LAUNCH.md) |
| 连接与存储 | [种子连接](../SEED_CONNECTIONS.md)、[存储](../STORAGE.md)、[provider 列表](../DATABASE_PROVIDERS.md) |
| AI | [Agent 指南](../AGENT_GUIDE.md)、[哪些数据会离开本机](../AGENT_DATA_FLOW.md)、[本地模型](../llms/README.md)、[MCP](../MCP.md) |
| 安全 | [安全控制](../SECURITY_CONTROLS.md)、[报告漏洞](../../SECURITY.md) |
| 内部实现 | [架构](../ARCHITECTURE.md)、[API](../API_DOCS.md)、[provider 包](https://github.com/libredb/libredb-studio-plugins) |

## 贡献

从 [CONTRIBUTING.md](../../CONTRIBUTING.md) 和一个 [good first issue](https://github.com/libredb/libredb-studio/labels/good%20first%20issue) 开始；每个 issue 都写明了怎样检查它已经完成。
每项改动都和它的测试一起合入，做过改动的每一个人都列在 [CONTRIBUTORS.md](../../CONTRIBUTORS.md) 中。
欢迎在[讨论区](https://github.com/libredb/libredb-studio/discussions)提出问题和想法。

## 赞助商

LibreDB Studio 是免费的，[赞助它](https://github.com/sponsors/libredb)的资金用于维护、缺陷修复和新的 provider。

Docker、BrowserStack 和 Tailscale 通过各自的开源计划承担本项目的运行费用，完整条目见 [libredb.org/supporters](https://libredb.org/supporters/)。
这里的位置无法用钱买到，它们也都没有为 LibreDB Studio 背书。

- [Docker](https://www.docker.com/community/open-source/)：Docker-Sponsored Open Source 计划，为所有从 Docker Hub 拉取镜像的人取消拉取频率限制。
- [BrowserStack](https://www.browserstack.com/open-source)：用于测试 Safari、旧版 WebKit 和移动端布局的真实浏览器和设备。
  本项目使用 BrowserStack 进行测试。
- [Tailscale](https://tailscale.com/opensource)：维护者用来访问数据库测试主机、又无需暴露其端口的私有网络。

## 许可证

LibreDB Studio 以 MIT 许可证发布（[LICENSE](../../LICENSE)）；其中一个依赖 `elkjs` 采用 EPL-2.0（[第三方许可证](../THIRD_PARTY_LICENSES.md)）。

Apache, Apache Kafka, Kafka, Apache Cassandra, Cassandra, Apache Druid, Druid, Apache Doris, Doris, Apache Cloudberry, Cloudberry, Apache Spark, Spark and the Apache feather logo are either registered trademarks or trademarks of The Apache Software Foundation in the United States and/or other countries, and RabbitMQ is a trademark of Broadcom Inc.
LibreDB Studio 与 The Apache Software Foundation、Broadcom 或此处提及的任何其他产品的所有者均无关联，也未获得它们的背书。
其他所有产品名称均为其各自所有者的商标，此处提及它们仅为说明 LibreDB Studio 能连接哪些系统。

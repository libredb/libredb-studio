<p align="center">
  <img src="../../public/logo.svg" width="160" alt="LibreDB Studio 로고" />
</p>

<h1 align="center">LibreDB Studio</h1>

<p align="center">
  노트북이 아니라 데이터 곁에 배포하는 데이터베이스 에디터입니다.
</p>

<p align="center">
  <a href="../../LICENSE"><img src="https://img.shields.io/badge/License-MIT-yellow.svg" alt="License: MIT"></a>
  <a href="https://www.npmjs.com/package/@libredb/studio"><img src="https://img.shields.io/npm/v/@libredb/studio" alt="npm version"></a>
  <a href="https://codecov.io/github/libredb/libredb-studio"><img src="https://codecov.io/github/libredb/libredb-studio/graph/badge.svg?token=VA6CO9R7IH" alt="Coverage"></a>
  <a href="https://artifacthub.io/packages/helm/libredb-studio/libredb-studio"><img src="https://img.shields.io/endpoint?url=https://artifacthub.io/badge/repository/libredb-studio" alt="Artifact Hub"></a>
</p>

<p align="center">
  <a href="../../README.md">English</a> ·
  <a href="README.zh-CN.md">简体中文</a> ·
  <a href="README.ja.md">日本語</a> ·
  <a href="README.es.md">Español</a> ·
  <a href="README.ur.md">اردو</a> ·
  <a href="README.hi.md">हिन्दी</a> ·
  <b>한국어</b> ·
  <a href="README.pt-BR.md">Português (Brasil)</a> ·
  <a href="README.ru.md">Русский</a> ·
  <a href="README.id.md">Bahasa Indonesia</a>
</p>

<p align="center">
  <img src="../../public/screenshots/hero-demo.gif" alt="LibreDB Studio의 에이전트가 부서별 인원수와 평균 급여를 답하고, 그 쿼리를 새 탭에서 열어 실행한 뒤 결과 행을 막대 차트로 보여 주는 모습" width="100%" />
</p>

> 이 한국어 README는 영문 README를 번역한 문서로, 영문 버전의 최신 내용이 아직 반영되지 않았을 수 있습니다.
> 내용이 다른 경우 [영문 버전](../../README.md)을 기준으로 합니다.

LibreDB Studio는 팀을 위한 브라우저 기반 데이터베이스 IDE로, 컨테이너, Helm chart, OpenShift operator, PaaS의 원클릭 템플릿, 또는 여러분의 제품에 포함되는 라이브러리 형태로 데이터베이스 곁에 배포됩니다.
Studio는 각 데이터베이스에 해당 네트워크 내부에서 접속하므로, 어떤 데이터베이스 포트도 인터넷에 노출할 필요가 없습니다.
각 엔진은 provider 패키지 형태로 연결되므로, SQL 및 NoSQL 데이터베이스, 메시지 브로커, 오브젝트 스토리지, 로그 저장소, 디렉터리, 의료 기록 서버, 의료 영상 아카이브, 산업용 프로토콜 전반에서 같은 탐색기, 에디터, 결과 그리드를 사용할 수 있습니다.
싱글 사인온, 역할, 감사 로그, AI 기능은 모두 MIT 라이선스로 제공됩니다.

LibreDB Studio는 PostgreSQL 프로젝트에 등재되어 있으며, Oracle, MySQL, Redis, ClickHouse, MariaDB, DuckDB 및 [그 밖의 여러 프로젝트](../LISTINGS.md)의 문서나 에코시스템 페이지에도 소개되어 있습니다.

## 기능

- 엔진이 지원하는 경우 TLS와 SSH 터널을 통해 연결하며, 연결 정보는 브라우저에 보관하거나 서버의 SQLite, LibreDB 또는 PostgreSQL에 보관합니다([스토리지](../STORAGE.md)).
- 스키마를 인식하는 자동 완성, 탭, 저장된 쿼리를 갖춘 Monaco 에디터와, 엔진이 지원하는 경우 시각적 EXPLAIN 플랜을 제공합니다.
- 컬럼 필터, 피벗 테이블, 차트, CSV, JSON 또는 SQL 내보내기를 갖춘 가상화된 결과 그리드를 제공하며, 엔진이 지원하는 경우 인라인 편집도 할 수 있습니다.
- 엔진이 지원하는 경우 ER 다이어그램, 마이그레이션 DDL을 포함한 스키마 비교, 스냅샷 타임라인을 제공합니다.
- 자신의 말로 질문하는 데이터베이스 에이전트가 읽기 전용 쿼리를 실행하고, 읽은 행을 텍스트 아래에 보여 주며 답하고, 새 탭에서 열어 실행할 수 있는 쿼리를 보여 주며, Gemini, OpenAI, Ollama 또는 OpenAI 호환 모델을 사용할 수 있습니다([에이전트 가이드](../AGENT_GUIDE.md)).
- 기본적으로 꺼져 있는 MCP 서버를 통해, 여러분이 사용하는 AI 클라이언트가 여러분이 허용한 연결에서 스키마를 읽고 읽기 전용 쿼리를 실행할 수 있습니다([MCP](../MCP.md)).
- 데이터를 서버에 저장하는 경우 관리자는 브라우저의 설정 페이지에서 AI 모델, 에이전트, MCP, 요청 제한, 파일 제한을 재시작 없이 변경할 수 있으며, 환경 변수로 설정한 값이 우선합니다([관리](../FEATURES.md#administration)).
- 2단계 인증 코드와 패스키를 지원하는 로컬 계정, 또는 OpenID Connect나 OpenShift를 통한 싱글 사인온을 제공하며, 관리자 및 사용자 역할과 감사 로그를 갖추고 있습니다.
- 엔진이 지원하는 경우 관리자를 위한 모니터링 및 유지 관리 기능을 제공하며, 시드 연결을 통해 팀이 처음 로그인할 때부터 데이터베이스를 사용할 수 있습니다([시드 연결](../SEED_CONNECTIONS.md)).

Studio의 모든 기능은 영역별로 [docs/FEATURES.md](../FEATURES.md)에 정리되어 있습니다.

## 빠른 시작

```bash
docker run -p 3000:3000 --memory 1g --restart unless-stopped -v libredb-data:/app/data -e STORAGE_PROVIDER=sqlite ghcr.io/libredb/libredb-studio:latest
```

http://localhost:3000 을 열고, 첫 실행 시 터미널에 출력되는 비밀번호로 `admin@libredb.org` 계정에 로그인합니다.
Docker 없이 Node.js 24 이상만 있다면 `npx @libredb/studio`로 같은 작업을 할 수 있습니다.

> 브라우저가 localhost나 HTTPS가 아닌 주소(예: LAN의 `http://192.168.x.x:3000`)로 Studio에 접속하는 경우, Studio를 HTTPS로 제공하거나 신뢰할 수 있는 네트워크에서 `AUTH_COOKIE_SECURE=false`를 설정하세요.
> 둘 중 어느 것도 하지 않으면 브라우저가 세션 쿠키를 버립니다.
> 이때 상태 확인은 통과하지만, 비밀번호 로그인은 그 원인을 알려 주는 오류와 함께 중단됩니다.

아무것도 설치하지 않고 사용해 보려면 싱글 사인온으로 로그인하는 [app.libredb.org](https://app.libredb.org)를 열거나, [trial.libredb.org](https://trial.libredb.org)에서 `admin@libredb.org`(비밀번호 `Admin!2026`) 또는 `user@libredb.org`(비밀번호 `User!2026`)로 로그인하세요.

## 설치

| 채널 | 명령어 |
| :--- | :--- |
| Docker | `docker run -p 3000:3000 --memory 1g --restart unless-stopped -v libredb-data:/app/data -e STORAGE_PROVIDER=sqlite ghcr.io/libredb/libredb-studio:latest` |
| Helm | `helm install libredb oci://ghcr.io/libredb/charts/libredb-studio` |
| npx (Node.js 24+) | `npx @libredb/studio` |
| Homebrew (6.0.13+) | `brew trust libredb/tap && brew install libredb/tap/libredb-studio` |
| Snap | `sudo snap install libredb-studio` |
| winget | `winget install LibreDB.Studio` |
| Debian, Ubuntu (서버) | [릴리스](https://github.com/libredb/libredb-studio/releases)에서 받아 `sudo dpkg -i libredb-studio_<version>_amd64.deb`, RPM과 arm64는 [패키지 가이드](../DISTRIBUTION.md#linux-packages-deb--rpm) 참고 |
| 데스크톱 앱 | AppImage, Debian 패키지, FlatPark의 Flatpak, macOS .dmg 또는 Windows 설치 프로그램, [데스크톱 가이드](../DISTRIBUTION.md#desktop-app) 참고 |
| VS Code 확장 | `code --install-extension libredb.libredb-studio` |

모든 채널과 각 채널의 설정, 이미지 변형, 업그레이드 방법은 [docs/DISTRIBUTION.md](../DISTRIBUTION.md)에 있습니다.
Kubernetes에서는 [chart README](../../charts/libredb-studio/README.md)부터, OpenShift에서는 [docs/OPENSHIFT.md](../OPENSHIFT.md)부터, Rancher에서는 [docs/RANCHER.md](../RANCHER.md)부터 시작하세요.
에디터를 여러분의 React 앱에 넣으려면 npm에서 `@libredb/studio`를 설치하고 [docs/EMBEDDING.md](../EMBEDDING.md)를 참고하세요.

## 원클릭 배포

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

각 플랫폼에서 첫 실행 전에 설정해야 하는 항목은 [docs/DISTRIBUTION.md](../DISTRIBUTION.md#one-click-platforms)에 정리되어 있습니다.

## 지원 엔진

엔진 이름 아래의 작은 줄에는 같은 provider로 연결되는 호환 제품이 나열됩니다.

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

## 문서

| 주제 | 문서 |
| :--- | :--- |
| 설치, 설정, 업그레이드 | [docs/DISTRIBUTION.md](../DISTRIBUTION.md), [.env.example](../../.env.example), [VS Code 확장](../../vscode-extension/README.md) |
| Kubernetes | [Helm chart](../../charts/libredb-studio/README.md), [chart 설계](../HELM_CHART.md), [OpenShift](../OPENSHIFT.md), [Rancher](../RANCHER.md) |
| 로그인 | [OpenID Connect](../OIDC.md), [2단계 인증](../MFA.md), [패스키](../PASSKEYS.md), [실행 링크](../LAUNCH.md) |
| 연결과 스토리지 | [시드 연결](../SEED_CONNECTIONS.md), [스토리지](../STORAGE.md), [provider 목록](../DATABASE_PROVIDERS.md) |
| AI | [에이전트 가이드](../AGENT_GUIDE.md), [머신 밖으로 나가는 데이터](../AGENT_DATA_FLOW.md), [로컬 모델](../llms/README.md), [MCP](../MCP.md) |
| 보안 | [보안 통제](../SECURITY_CONTROLS.md), [취약점 신고](../../SECURITY.md) |
| 내부 구조 | [아키텍처](../ARCHITECTURE.md), [API](../API_DOCS.md), [provider 패키지](https://github.com/libredb/libredb-studio-plugins) |

## 기여

[CONTRIBUTING.md](../../CONTRIBUTING.md)와 [good first issue](https://github.com/libredb/libredb-studio/labels/good%20first%20issue)부터 시작하세요.
각 이슈에는 완료 여부를 확인하는 방법이 적혀 있습니다.
모든 변경은 테스트와 함께 반영되며, 변경에 기여한 모든 사람의 이름은 [CONTRIBUTORS.md](../../CONTRIBUTORS.md)에 올라 있습니다.
질문과 아이디어는 [Discussions](https://github.com/libredb/libredb-studio/discussions)에서 언제든 환영합니다.

## 후원

LibreDB Studio는 무료이며, [후원](https://github.com/sponsors/libredb)은 유지 보수, 버그 수정, 새로운 provider 개발에 쓰입니다.

Docker, BrowserStack, Tailscale은 각자의 오픈 소스 프로그램을 통해 이 프로젝트의 운영 비용을 부담하고 있으며, 각 지원의 전체 내용은 [libredb.org/supporters](https://libredb.org/supporters/)에서 확인할 수 있습니다.
이 자리는 돈으로 살 수 없으며, 이들 중 누구도 LibreDB Studio를 보증하지 않습니다.

- [Docker](https://www.docker.com/community/open-source/): Docker Hub에서 이미지를 pull하는 모든 사용자의 pull 속도 제한을 없애 주는 Docker-Sponsored Open Source 프로그램입니다.
- [BrowserStack](https://www.browserstack.com/open-source): Safari, 이전 버전의 WebKit, 모바일 레이아웃을 확인하기 위한 실제 브라우저와 기기입니다.
  이 프로젝트는 BrowserStack으로 테스트됩니다.
- [Tailscale](https://tailscale.com/opensource): 메인테이너가 포트를 노출하지 않고 데이터베이스 테스트 호스트에 접속하는 데 쓰는 사설 네트워크입니다.

## 라이선스

LibreDB Studio는 MIT 라이선스로 배포됩니다([LICENSE](../../LICENSE)).
단, 의존성 중 하나인 `elkjs`는 EPL-2.0을 따릅니다([서드파티 라이선스](../THIRD_PARTY_LICENSES.md)).

Apache, Apache Kafka, Kafka, Apache Cassandra, Cassandra, Apache Druid, Druid, Apache Doris, Doris, Apache Cloudberry, Cloudberry, Apache Spark, Spark and the Apache feather logo are either registered trademarks or trademarks of The Apache Software Foundation in the United States and/or other countries, and RabbitMQ is a trademark of Broadcom Inc.
LibreDB Studio는 The Apache Software Foundation, Broadcom을 비롯해 여기에 언급된 제품의 어떤 소유자와도 제휴 관계가 없으며 이들의 보증을 받지도 않습니다.
그 밖의 모든 제품명은 각 소유자의 상표이며, LibreDB Studio가 어떤 시스템에 연결되는지 밝히기 위해서만 여기에 언급합니다.

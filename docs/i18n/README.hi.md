<p align="center">
  <img src="../../public/logo.svg" width="160" alt="LibreDB Studio का logo" />
</p>

<h1 align="center">LibreDB Studio</h1>

<p align="center">
  डेटाबेस एडिटर जो आपके laptop पर नहीं, आपके डेटा के पास deploy होता है।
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
  <b>हिन्दी</b> ·
  <a href="README.ko.md">한국어</a> ·
  <a href="README.pt-BR.md">Português (Brasil)</a> ·
  <a href="README.ru.md">Русский</a> ·
  <a href="README.id.md">Bahasa Indonesia</a>
</p>

<p align="center">
  <img src="../../public/screenshots/hero-demo.gif" alt="LibreDB Studio का agent बताता है कि हर department में कितने लोग काम करते हैं और उनकी average salary कितनी है; फिर उसकी query नए tab में खोलकर चलाई जाती है और उसकी rows एक bar chart बन जाती हैं" width="100%" />
</p>

> यह README अंग्रेज़ी README का अनुवाद है और उससे पीछे हो सकता है।
> अंतर होने पर [अंग्रेज़ी संस्करण](../../README.md) मान्य है।

LibreDB Studio टीमों के लिए एक browser-based database IDE है, जो आपके डेटाबेस के पास deploy होता है: container, Helm chart, OpenShift operator, आपके PaaS पर one-click template, या आपके अपने product के अंदर एक library के रूप में।
Studio हर डेटाबेस तक उसके network के अंदर से पहुँचता है, इसलिए किसी भी database port को internet के सामने खोलना नहीं पड़ता।
हर engine एक provider package के रूप में जुड़ता है, इसलिए वही explorer, एडिटर और results grid SQL और NoSQL डेटाबेस, message brokers, object storage, log stores, directories, health record servers, medical image archives और industrial protocols पर एक जैसे काम करते हैं।
Single sign-on, roles, audit log और AI features, सब MIT license के तहत आते हैं।

LibreDB Studio PostgreSQL प्रोजेक्ट द्वारा सूचीबद्ध है, और Oracle, MySQL, Redis, ClickHouse, MariaDB, DuckDB तथा [कई अन्य projects](../LISTINGS.md) के documentation या ecosystem pages में भी।

## सुविधाएँ

- जहाँ engine support करता है, वहाँ TLS और SSH tunnel पर connections, जो browser में या server पर SQLite, LibreDB या PostgreSQL में रखे जाते हैं ([storage](../STORAGE.md))।
- Schema-aware autocomplete, tabs और saved queries वाला Monaco एडिटर, और जहाँ engine support करता है, वहाँ visual EXPLAIN plans।
- Column filters, pivot table, charts और CSV, JSON या SQL export वाला virtualized results grid, साथ ही जहाँ engine support करता है, वहाँ inline editing।
- जहाँ engine support करता है, वहाँ ER diagrams, migration DDL के साथ schema diff, और snapshot timeline।
- एक database agent, जिससे आप अपने शब्दों में पूछते हैं: वह read-only queries चलाता है, जवाब के text के नीचे पढ़ी गई rows दिखाता है, और एक query दिखाता है जिसे आप नए tab में खोलकर चला सकते हैं, Gemini, OpenAI, Ollama या किसी भी OpenAI-compatible model के साथ ([agent guide](../AGENT_GUIDE.md))।
- एक MCP server, जो default रूप से बंद रहता है, और जिसके ज़रिए आपका अपना AI client उन connections पर schemas पढ़ता है और read-only queries चलाता है जिन्हें आप ख़ुद इसके लिए चुनते हैं ([MCP](../MCP.md))।
- Admins के लिए एक settings page: server storage के साथ AI model, agent, MCP, rate limits और file limits बिना restart के browser में बदले जाते हैं, और environment में set की गई value को प्राथमिकता मिलती है ([administration](../FEATURES.md#administration))।
- Two-factor codes और passkeys वाले local accounts, या OpenID Connect या OpenShift के ज़रिए single sign-on, admin और user roles तथा audit log के साथ।
- जहाँ engine support करता है, वहाँ admins के लिए monitoring और maintenance, और seed connections, जो किसी team को पहली बार sign in करते ही उसके डेटाबेस दे देते हैं ([seed connections](../SEED_CONNECTIONS.md))।

Studio जो कुछ करता है, वह क्षेत्रवार [docs/FEATURES.md](../FEATURES.md) में है।

## जल्दी शुरू करें

```bash
docker run -p 3000:3000 --memory 1g --restart unless-stopped -v libredb-data:/app/data -e STORAGE_PROVIDER=sqlite ghcr.io/libredb/libredb-studio:latest
```

http://localhost:3000 खोलें और `admin@libredb.org` के रूप में उस password से sign in करें जो पहली बार चालू होने पर terminal में print होता है।
Node.js 24 या उससे नए version के साथ, Docker के बिना, `npx @libredb/studio` भी यही करता है।

> अगर browser Studio को localhost या HTTPS के अलावा किसी और पते से खोलता है (जैसे LAN पर `http://192.168.x.x:3000`), तो Studio को HTTPS पर चलाएँ, या भरोसेमंद network पर `AUTH_COOKIE_SECURE=false` set करें।
> दोनों में से कुछ न होने पर browser session cookie को अस्वीकार कर देता है: health check pass हो जाता है, पर password sign-in एक ऐसी error के साथ रुक जाता है जो यही बात बताती है।

बिना कुछ install किए आज़माने के लिए [app.libredb.org](https://app.libredb.org) खोलें, जो single sign-on से sign in करता है, या [trial.libredb.org](https://trial.libredb.org) खोलें और `Admin!2026` के साथ `admin@libredb.org` या `User!2026` के साथ `user@libredb.org` के रूप में sign in करें।

## इंस्टॉल करें

| तरीका | Command |
| :--- | :--- |
| Docker | `docker run -p 3000:3000 --memory 1g --restart unless-stopped -v libredb-data:/app/data -e STORAGE_PROVIDER=sqlite ghcr.io/libredb/libredb-studio:latest` |
| Helm | `helm install libredb oci://ghcr.io/libredb/charts/libredb-studio` |
| npx (Node.js 24+) | `npx @libredb/studio` |
| Homebrew (6.0.13+) | `brew trust libredb/tap && brew install libredb/tap/libredb-studio` |
| Snap | `sudo snap install libredb-studio` |
| winget | `winget install LibreDB.Studio` |
| Debian, Ubuntu (सर्वर) | `sudo dpkg -i libredb-studio_<version>_amd64.deb`, package किसी [release](https://github.com/libredb/libredb-studio/releases) से लें; RPM और arm64 [package guide](../DISTRIBUTION.md#linux-packages-deb--rpm) में हैं |
| डेस्कटॉप ऐप | AppImage, Debian package, FlatPark से Flatpak, macOS .dmg या Windows installer, [desktop guide](../DISTRIBUTION.md#desktop-app) में |
| VS Code एक्सटेंशन | `code --install-extension libredb.libredb-studio` |

हर channel, उसकी configuration, image variants और upgrades के साथ, [docs/DISTRIBUTION.md](../DISTRIBUTION.md) में है।
Kubernetes पर [chart README](../../charts/libredb-studio/README.md) से शुरू करें, OpenShift पर [docs/OPENSHIFT.md](../OPENSHIFT.md) से, और Rancher पर [docs/RANCHER.md](../RANCHER.md) से।
एडिटर को अपने React app के अंदर रखने के लिए npm से `@libredb/studio` install करें और [docs/EMBEDDING.md](../EMBEDDING.md) पढ़ें।

## एक click में deploy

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

पहली बार चालू करने से पहले हर platform पर क्या set करना होता है, यह [docs/DISTRIBUTION.md](../DISTRIBUTION.md#one-click-platforms) में है।

## समर्थित engines

किसी engine के नाम के नीचे एक छोटी line उन compatible products को बताती है जिनसे वही provider जुड़ता है।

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

## दस्तावेज़

| विषय | दस्तावेज़ |
| :--- | :--- |
| इंस्टॉल, configuration, upgrade | [docs/DISTRIBUTION.md](../DISTRIBUTION.md), [.env.example](../../.env.example), [VS Code एक्सटेंशन](../../vscode-extension/README.md) |
| Kubernetes | [Helm chart](../../charts/libredb-studio/README.md), [chart का design](../HELM_CHART.md), [OpenShift](../OPENSHIFT.md), [Rancher](../RANCHER.md) |
| Sign-in | [OpenID Connect](../OIDC.md), [two-factor](../MFA.md), [passkeys](../PASSKEYS.md), [launch links](../LAUNCH.md) |
| Connections और storage | [seed connections](../SEED_CONNECTIONS.md), [storage](../STORAGE.md), [provider सूची](../DATABASE_PROVIDERS.md) |
| AI | [agent guide](../AGENT_GUIDE.md), [machine से बाहर क्या जाता है](../AGENT_DATA_FLOW.md), [local models](../llms/README.md), [MCP](../MCP.md) |
| सुरक्षा | [security controls](../SECURITY_CONTROLS.md), [vulnerability की report करना](../../SECURITY.md) |
| अंदरूनी ढाँचा | [architecture](../ARCHITECTURE.md), [API](../API_DOCS.md), [provider packages](https://github.com/libredb/libredb-studio-plugins) |

## योगदान करें

[CONTRIBUTING.md](../../CONTRIBUTING.md) और किसी [good first issue](https://github.com/libredb/libredb-studio/labels/good%20first%20issue) से शुरू करें; हर issue बताता है कि उसके पूरा होने की जाँच कैसे करें।
हर बदलाव अपने tests के साथ आता है, और जिसने भी कोई बदलाव किया है, उसका नाम [CONTRIBUTORS.md](../../CONTRIBUTORS.md) में दर्ज है।
सवालों और विचारों का [Discussions](https://github.com/libredb/libredb-studio/discussions) में स्वागत है।

## प्रायोजक

LibreDB Studio मुफ़्त है, और [इसे sponsor करने](https://github.com/sponsors/libredb) से maintenance, fixes और नए providers का ख़र्च चलता है।

Docker, BrowserStack और Tailscale अपने open source programs के ज़रिए इस project को चलाने का ख़र्च उठाते हैं, और उनकी पूरी entries [libredb.org/supporters](https://libredb.org/supporters/) पर दी गई हैं।
यहाँ जगह ख़रीदी नहीं जा सकती, और इनमें से कोई भी LibreDB Studio का समर्थन नहीं करता।

- [Docker](https://www.docker.com/community/open-source/): Docker-Sponsored Open Source program, जो Docker Hub से image pull करने वाले हर व्यक्ति के लिए pull rate limits हटा देता है।
- [BrowserStack](https://www.browserstack.com/open-source): Safari, पुराने WebKit और mobile layout के लिए असली browsers और devices।
  यह project BrowserStack के साथ test किया जाता है।
- [Tailscale](https://tailscale.com/opensource): वह private network जिससे maintainers database test hosts के ports खोले बिना उन तक पहुँचते हैं।

## लाइसेंस

LibreDB Studio MIT license के तहत है ([LICENSE](../../LICENSE)); एक dependency, `elkjs`, EPL-2.0 के तहत है ([third-party licenses](../THIRD_PARTY_LICENSES.md))।

Apache, Apache Kafka, Kafka, Apache Cassandra, Cassandra, Apache Druid, Druid, Apache Doris, Doris, Apache Cloudberry, Cloudberry, Apache Spark, Spark and the Apache feather logo are either registered trademarks or trademarks of The Apache Software Foundation in the United States and/or other countries, and RabbitMQ is a trademark of Broadcom Inc.
LibreDB Studio का The Apache Software Foundation, Broadcom या यहाँ नामित किसी भी product के किसी अन्य मालिक से कोई संबंध नहीं है, और न ही वे इसका समर्थन करते हैं।
बाकी सभी product names अपने-अपने मालिकों के trademarks हैं और यहाँ सिर्फ़ यह बताने के लिए लिए गए हैं कि LibreDB Studio किन systems से जुड़ता है।

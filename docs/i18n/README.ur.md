<p align="center">
  <img src="../../public/logo.svg" width="160" alt="LibreDB Studio کا لوگو" />
</p>

<h1 align="center">LibreDB Studio</h1>

<p align="center" dir="rtl">
  وہ database editor جو آپ کے ڈیٹا کے پاس deploy ہوتا ہے، آپ کے laptop پر نہیں۔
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
  <b>اردو</b> ·
  <a href="README.hi.md">हिन्दी</a> ·
  <a href="README.ko.md">한국어</a> ·
  <a href="README.pt-BR.md">Português (Brasil)</a> ·
  <a href="README.ru.md">Русский</a> ·
  <a href="README.id.md">Bahasa Indonesia</a>
</p>

<p align="center">
  <img src="../../public/screenshots/hero-demo.gif" alt="LibreDB Studio کا agent بتاتا ہے کہ ہر department میں کتنے لوگ کام کرتے ہیں اور ان کی اوسط تنخواہ کتنی ہے؛ پھر اس کی query نئے tab میں کھول کر چلائی جاتی ہے اور اس کی rows ایک bar chart بن جاتی ہیں" width="100%" />
</p>

<div dir="rtl" align="right">

> یہ README انگریزی README کا ترجمہ ہے اور اس سے پیچھے رہ سکتا ہے۔
> دونوں میں فرق ہو تو [انگریزی نسخہ](../../README.md) معتبر ہے۔

&rlm;LibreDB Studio ٹیموں کے لیے browser میں چلنے والا database IDE ہے، جو آپ کے databases کے پاس deploy ہوتا ہے: container، Helm chart، OpenShift operator، آپ کے PaaS پر one-click template، یا آپ کے اپنے product کے اندر library کی صورت میں۔
Studio ہر database تک اسی کے network کے اندر سے پہنچتا ہے، اس لیے کسی database کا port internet کے سامنے کھولنا نہیں پڑتا۔
ہر engine ایک provider package کی صورت میں جڑتا ہے، اس لیے وہی explorer، editor اور results grid SQL اور NoSQL databases، message brokers، object storage، log stores، directories، health record servers، medical image archives اور industrial protocols سب پر کام کرتے ہیں۔
Single sign-on، roles، audit log اور AI خصوصیات، سب MIT license کے تحت دستیاب ہیں۔

&rlm;LibreDB Studio کو PostgreSQL project نے اپنی فہرست میں شامل کیا ہے، اور یہ Oracle، MySQL، Redis، ClickHouse، MariaDB، DuckDB اور [بہت سے دوسرے projects](../LISTINGS.md) کی documentation یا ecosystem pages میں بھی درج ہے۔

## خصوصیات

- جہاں engine سپورٹ کرے وہاں TLS اور SSH tunnel پر connections، جو browser میں یا server پر SQLite، LibreDB یا PostgreSQL میں محفوظ رہتے ہیں ([اسٹوریج](../STORAGE.md))۔
- Monaco editor، جس میں schema سے واقف autocomplete، tabs اور محفوظ queries ہیں، اور جہاں engine سپورٹ کرے وہاں بصری EXPLAIN plans۔
- Virtualized results grid، جس میں column filters، pivot table، charts اور CSV، JSON یا SQL export ہیں، اور جہاں engine سپورٹ کرے وہاں inline editing بھی۔
- ER diagrams، migration DDL کے ساتھ schema diff، اور snapshot timeline، جہاں engine انہیں سپورٹ کرے۔
- ایک database agent جس سے آپ اپنے الفاظ میں پوچھتے ہیں: وہ read-only queries چلاتا ہے، جواب کے text کے نیچے پڑھی ہوئی rows دکھاتا ہے، اور ایک query دکھاتا ہے جسے آپ نئے tab میں کھول کر چلا سکتے ہیں، Gemini، OpenAI، Ollama یا کسی بھی OpenAI-compatible model کے ساتھ ([agent گائیڈ](../AGENT_GUIDE.md))۔
- ایک MCP server، جو default طور پر بند ہے، جس کے ذریعے آپ کا اپنا AI client schemas پڑھتا ہے اور ان connections پر read-only queries چلاتا ہے جنہیں آپ خود اس کے لیے شامل کریں ([MCP](../MCP.md))۔
- Admins کے لیے ایک settings page: server storage کے ساتھ AI model، agent، MCP، rate limits اور file limits بغیر restart کے browser میں بدلے جاتے ہیں، اور environment میں set کی گئی value کو ترجیح ملتی ہے ([administration](../FEATURES.md#administration))۔
- Two-factor codes اور passkeys کے ساتھ local accounts، یا OpenID Connect یا OpenShift کے ذریعے single sign-on، admin اور user roles اور audit log کے ساتھ۔
- جہاں engine سپورٹ کرے وہاں admins کے لیے monitoring اور maintenance، اور seed connections جو پہلے sign-in پر ہی team کو اس کے databases دے دیتے ہیں ([seed connections](../SEED_CONNECTIONS.md))۔

&rlm;Studio جو کچھ کرتا ہے، شعبہ وار، وہ سب [docs/FEATURES.md](../FEATURES.md) میں ہے۔

</div>

<div dir="rtl" align="right">

## فوری شروعات

</div>

```bash
docker run -p 3000:3000 --memory 1g --restart unless-stopped -v libredb-data:/app/data -e STORAGE_PROVIDER=sqlite ghcr.io/libredb/libredb-studio:latest
```

<div dir="rtl" align="right">

&rlm;http://localhost:3000 کھولیں اور `admin@libredb.org` کے طور پر اس password سے sign in کریں جو پہلی بار چلنے پر terminal میں پرنٹ ہوتا ہے۔
Docker کے بغیر، Node.js 24 یا اس سے نئے version کے ساتھ، `npx @libredb/studio` یہی کام کرتا ہے۔

> اگر browser Studio تک localhost یا HTTPS کے علاوہ کسی اور پتے سے پہنچتا ہے (مثلاً LAN پر `http://192.168.x.x:3000`)، تو Studio کو HTTPS پر چلائیں، یا کسی بھروسہ مند network پر `AUTH_COOKIE_SECURE=false` set کریں۔
> ان دونوں میں سے کسی کے بغیر browser session cookie کو رد کر دیتا ہے: health check کامیاب رہتا ہے، لیکن password سے sign-in ایک error کے ساتھ رک جاتا ہے جو یہی وجہ بتاتی ہے۔

کچھ install کیے بغیر آزمانے کے لیے [app.libredb.org](https://app.libredb.org) کھولیں، جہاں single sign-on سے sign in ہوتا ہے، یا [trial.libredb.org](https://trial.libredb.org)، جہاں `admin@libredb.org` اور `Admin!2026` یا `user@libredb.org` اور `User!2026` سے sign in کریں۔

## انسٹالیشن

| چینل | کمانڈ |
| :--- | :--- |
| Docker | `docker run -p 3000:3000 --memory 1g --restart unless-stopped -v libredb-data:/app/data -e STORAGE_PROVIDER=sqlite ghcr.io/libredb/libredb-studio:latest` |
| Helm | `helm install libredb oci://ghcr.io/libredb/charts/libredb-studio` |
| npx (Node.js 24+) | `npx @libredb/studio` |
| Homebrew (6.0.13+) | `brew trust libredb/tap && brew install libredb/tap/libredb-studio` |
| Snap | `sudo snap install libredb-studio` |
| winget | `winget install LibreDB.Studio` |
| Debian، Ubuntu (server) | `sudo dpkg -i libredb-studio_<version>_amd64.deb` کسی [ریلیز](https://github.com/libredb/libredb-studio/releases) سے؛ RPM اور arm64 کے لیے [package گائیڈ](../DISTRIBUTION.md#linux-packages-deb--rpm) دیکھیں |
| ڈیسک ٹاپ ایپ | AppImage، Debian package، FlatPark سے Flatpak، macOS .dmg یا Windows انسٹالر، [ڈیسک ٹاپ گائیڈ](../DISTRIBUTION.md#desktop-app) میں |
| VS Code ایکسٹینشن | `code --install-extension libredb.libredb-studio` |

ہر channel، اس کی configuration، image variants اور upgrades سمیت، [docs/DISTRIBUTION.md](../DISTRIBUTION.md) میں ہے۔
Kubernetes پر [chart کے README](../../charts/libredb-studio/README.md) سے شروع کریں؛ OpenShift پر [docs/OPENSHIFT.md](../OPENSHIFT.md) سے؛ Rancher پر [docs/RANCHER.md](../RANCHER.md) سے۔
Editor کو اپنی React app کے اندر رکھنے کے لیے npm سے `@libredb/studio` install کریں اور [docs/EMBEDDING.md](../EMBEDDING.md) پڑھیں۔

## ایک کلک میں deploy

</div>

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

<div dir="rtl" align="right">

ہر platform پہلی بار چلانے سے پہلے آپ سے کیا set کرواتا ہے، یہ [docs/DISTRIBUTION.md](../DISTRIBUTION.md#one-click-platforms) میں ہے۔

## سپورٹ شدہ engines

ہر engine کے نام کے نیچے ایک چھوٹی سطر ان ہم آہنگ products کی فہرست دیتی ہے جن سے یہی provider جڑتا ہے۔

</div>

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

<div dir="rtl" align="right">

## دستاویزات

| موضوع | دستاویزات |
| :--- | :--- |
| انسٹال، configuration، upgrade | [docs/DISTRIBUTION.md](../DISTRIBUTION.md)، [.env.example](../../.env.example)، [VS Code ایکسٹینشن](../../vscode-extension/README.md) |
| Kubernetes | [Helm chart](../../charts/libredb-studio/README.md)، [chart کا ڈیزائن](../HELM_CHART.md)، [OpenShift](../OPENSHIFT.md)، [Rancher](../RANCHER.md) |
| Sign-in | [OpenID Connect](../OIDC.md)، [two-factor تصدیق](../MFA.md)، [passkeys](../PASSKEYS.md)، [launch links](../LAUNCH.md) |
| Connections اور اسٹوریج | [seed connections](../SEED_CONNECTIONS.md)، [اسٹوریج](../STORAGE.md)، [providers کی فہرست](../DATABASE_PROVIDERS.md) |
| AI | [agent گائیڈ](../AGENT_GUIDE.md)، [machine سے باہر کیا جاتا ہے](../AGENT_DATA_FLOW.md)، [مقامی models](../llms/README.md)، [MCP](../MCP.md) |
| سیکیورٹی | [سیکیورٹی controls](../SECURITY_CONTROLS.md)، [vulnerability کی اطلاع دینا](../../SECURITY.md) |
| اندرونی ساخت | [آرکیٹیکچر](../ARCHITECTURE.md)، [API](../API_DOCS.md)، [provider packages](https://github.com/libredb/libredb-studio-plugins) |

## تعاون

&rlm;[CONTRIBUTING.md](../../CONTRIBUTING.md) اور کسی [good first issue](https://github.com/libredb/libredb-studio/labels/good%20first%20issue) سے شروع کریں؛ ہر issue بتاتا ہے کہ اس کے مکمل ہونے کی جانچ کیسے کی جائے۔
ہر تبدیلی اپنے tests کے ساتھ شامل ہوتی ہے، اور جس کسی نے بھی کوئی تبدیلی کی ہے اس کا نام [CONTRIBUTORS.md](../../CONTRIBUTORS.md) میں درج ہے۔
سوالات اور خیالات کا [Discussions](https://github.com/libredb/libredb-studio/discussions) میں خیرمقدم ہے۔

## اسپانسرز

&rlm;LibreDB Studio مفت ہے، اور [اس کی sponsorship](https://github.com/sponsors/libredb) سے maintenance، fixes اور نئے providers کے اخراجات پورے ہوتے ہیں۔

&rlm;Docker، BrowserStack اور Tailscale اپنے open source programs کے ذریعے اس project کو چلانے کے اخراجات اٹھاتے ہیں، اور ان کی مکمل تفصیل [libredb.org/supporters](https://libredb.org/supporters/) پر درج ہے۔
یہاں جگہ خریدی نہیں جا سکتی، اور ان میں سے کوئی بھی LibreDB Studio کی توثیق نہیں کرتا۔

- &rlm;[Docker](https://www.docker.com/community/open-source/): Docker-Sponsored Open Source program، جو Docker Hub سے image pull کرنے والے ہر شخص کے لیے pull rate limits ختم کر دیتا ہے۔
- [BrowserStack](https://www.browserstack.com/open-source): Safari، پرانے WebKit اور mobile layout کے لیے اصلی browsers اور devices۔
  یہ project BrowserStack کے ساتھ test کیا جاتا ہے۔
- [Tailscale](https://tailscale.com/opensource): وہ private network جس کے ذریعے maintainers database test hosts کے ports کھولے بغیر ان تک پہنچتے ہیں۔

## لائسنس

&rlm;LibreDB Studio کا لائسنس MIT ہے ([LICENSE](../../LICENSE))؛ ایک dependency، `elkjs`، EPL-2.0 کے تحت ہے ([تیسرے فریق کے licenses](../THIRD_PARTY_LICENSES.md))۔

&rlm;<span dir="ltr">Apache, Apache Kafka, Kafka, Apache Cassandra, Cassandra, Apache Druid, Druid, Apache Doris, Doris, Apache Cloudberry, Cloudberry, Apache Spark, Spark and the Apache feather logo are either registered trademarks or trademarks of The Apache Software Foundation in the United States and/or other countries, and RabbitMQ is a trademark of Broadcom Inc.</span>
LibreDB Studio کا The Apache Software Foundation، Broadcom یا یہاں مذکور کسی بھی product کے کسی دوسرے مالک سے کوئی تعلق نہیں، اور نہ ہی ان میں سے کسی نے اس کی توثیق کی ہے۔
باقی تمام product names اپنے اپنے مالکان کے trademarks ہیں اور یہاں صرف یہ بتانے کے لیے لیے گئے ہیں کہ LibreDB Studio کن systems سے جڑتا ہے۔

</div>

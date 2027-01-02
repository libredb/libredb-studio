<p align="center">
  <img src="../../public/logo.svg" width="160" alt="Logo LibreDB Studio" />
</p>

<h1 align="center">LibreDB Studio</h1>

<p align="center">
  Editor database yang di-deploy di dekat data Anda, bukan di laptop Anda.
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
  <a href="README.ko.md">한국어</a> ·
  <a href="README.pt-BR.md">Português (Brasil)</a> ·
  <a href="README.ru.md">Русский</a> ·
  <b>Bahasa Indonesia</b>
</p>

<p align="center">
  <img src="../../public/screenshots/hero-demo.gif" alt="Agent LibreDB Studio menjawab berapa orang yang bekerja di setiap departemen dan berapa rata-rata gaji mereka; lalu query-nya dibuka di tab baru dan dijalankan, dan barisnya menjadi diagram batang" width="100%" />
</p>

> README bahasa Indonesia ini adalah terjemahan dari README bahasa Inggris dan mungkin tertinggal dari versi tersebut.
> Jika terdapat perbedaan, yang berlaku adalah [versi bahasa Inggris](../../README.md).

LibreDB Studio adalah IDE database berbasis browser untuk tim, yang di-deploy di dekat database Anda: sebagai container, Helm chart, OpenShift operator, template sekali klik di PaaS Anda, atau library di dalam produk Anda sendiri.
Studio menjangkau setiap database dari dalam jaringannya, sehingga tidak ada port database yang perlu terbuka ke internet.
Setiap engine dipasang sebagai paket provider, sehingga explorer, editor, dan grid hasil yang sama dapat digunakan untuk database SQL dan NoSQL, message broker, object storage, penyimpanan log, direktori, server rekam medis, arsip citra medis, dan protokol industri.
Single sign-on, peran, audit log, dan fitur AI semuanya tersedia di bawah lisensi MIT.

LibreDB Studio tercatat di proyek PostgreSQL serta di halaman dokumentasi atau ekosistem Oracle, MySQL, Redis, ClickHouse, MariaDB, DuckDB, dan [banyak proyek lainnya](../LISTINGS.md).

## Fitur

- Koneksi melalui TLS dan SSH tunnel jika engine mendukungnya, disimpan di browser atau di server dalam SQLite, LibreDB, atau PostgreSQL ([penyimpanan](../STORAGE.md)).
- Editor Monaco dengan autocomplete berbasis schema, tab, dan saved query, serta visual EXPLAIN plan jika engine mendukungnya.
- Grid hasil tervirtualisasi dengan filter kolom, tabel pivot, chart, dan ekspor CSV, JSON, atau SQL, ditambah inline editing jika engine mendukungnya.
- ER diagram, schema diff dengan DDL migrasi, dan snapshot timeline, jika engine mendukungnya.
- Database agent yang Anda tanyai dengan kata-kata Anda sendiri: ia menjalankan query read-only, menjawab dengan baris yang dibacanya di bawah teks, dan menampilkan query yang bisa Anda buka di tab baru dan jalankan, dengan Gemini, OpenAI, Ollama, atau model OpenAI-compatible mana pun ([panduan agent](../AGENT_GUIDE.md)).
- Server MCP, nonaktif secara default, yang memungkinkan klien AI milik Anda sendiri membaca schema dan menjalankan query read-only pada koneksi yang Anda pilih untuk diikutsertakan ([MCP](../MCP.md)).
- Halaman pengaturan untuk admin: dengan penyimpanan di server, model AI, agent, MCP, batas permintaan, dan batas file diubah di browser tanpa restart, dan nilai yang diatur di environment lebih diutamakan ([administrasi](../FEATURES.md#administration)).
- Akun lokal dengan kode dua faktor dan passkey, atau single sign-on melalui OpenID Connect atau OpenShift, dengan peran admin dan user serta audit log.
- Monitoring dan pemeliharaan untuk admin jika engine mendukungnya, serta seed connection yang menyediakan database bagi tim saat login pertama ([seed connection](../SEED_CONNECTIONS.md)).

Semua yang dilakukan Studio, area demi area, ada di [docs/FEATURES.md](../FEATURES.md).

## Mulai Cepat

```bash
docker run -p 3000:3000 --memory 1g --restart unless-stopped -v libredb-data:/app/data -e STORAGE_PROVIDER=sqlite ghcr.io/libredb/libredb-studio:latest
```

Buka http://localhost:3000 dan login sebagai `admin@libredb.org` dengan kata sandi yang dicetak di terminal saat pertama kali dijalankan.
Dengan Node.js 24 atau lebih baru dan tanpa Docker, `npx @libredb/studio` melakukan hal yang sama.

> Jika browser mengakses Studio melalui alamat selain localhost atau HTTPS (misalnya `http://192.168.x.x:3000` di jaringan LAN), jalankan Studio melalui HTTPS, atau atur `AUTH_COOKIE_SECURE=false` di jaringan tepercaya.
> Tanpa salah satunya, browser akan membuang cookie sesi: health check tetap lolos, tetapi login dengan kata sandi berhenti dengan pesan error yang menjelaskannya.

Untuk mencobanya tanpa menginstal apa pun, buka [app.libredb.org](https://app.libredb.org), yang menggunakan login single sign-on, atau [trial.libredb.org](https://trial.libredb.org), sebagai `admin@libredb.org` dengan `Admin!2026` atau `user@libredb.org` dengan `User!2026`.

## Instalasi

| Kanal | Perintah |
| :--- | :--- |
| Docker | `docker run -p 3000:3000 --memory 1g --restart unless-stopped -v libredb-data:/app/data -e STORAGE_PROVIDER=sqlite ghcr.io/libredb/libredb-studio:latest` |
| Helm | `helm install libredb oci://ghcr.io/libredb/charts/libredb-studio` |
| npx (Node.js 24+) | `npx @libredb/studio` |
| Homebrew (6.0.13+) | `brew trust libredb/tap && brew install libredb/tap/libredb-studio` |
| Snap | `sudo snap install libredb-studio` |
| winget | `winget install LibreDB.Studio` |
| Debian, Ubuntu (server) | `sudo dpkg -i libredb-studio_<version>_amd64.deb` dari sebuah [rilis](https://github.com/libredb/libredb-studio/releases); RPM dan arm64 ada di [panduan paket](../DISTRIBUTION.md#linux-packages-deb--rpm) |
| Aplikasi desktop | AppImage, paket Debian, Flatpak dari FlatPark, .dmg macOS, atau penginstal Windows, ada di [panduan desktop](../DISTRIBUTION.md#desktop-app) |
| Ekstensi VS Code | `code --install-extension libredb.libredb-studio` |

Setiap kanal, beserta konfigurasi, varian image, dan cara upgrade-nya, ada di [docs/DISTRIBUTION.md](../DISTRIBUTION.md).
Di Kubernetes, mulailah dari [README chart](../../charts/libredb-studio/README.md); di OpenShift, dari [docs/OPENSHIFT.md](../OPENSHIFT.md); di Rancher, dari [docs/RANCHER.md](../RANCHER.md).
Untuk menempatkan editor di dalam aplikasi React Anda sendiri, instal `@libredb/studio` dari npm dan baca [docs/EMBEDDING.md](../EMBEDDING.md).

## Deploy Sekali Klik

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

Hal yang perlu Anda atur di setiap platform sebelum start pertama ada di [docs/DISTRIBUTION.md](../DISTRIBUTION.md#one-click-platforms).

## Engine yang Didukung

Di bawah nama sebuah engine, baris yang lebih kecil mencantumkan produk kompatibel yang juga dihubungkan oleh provider yang sama.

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

## Dokumentasi

| Topik | Dokumen |
| :--- | :--- |
| Instalasi, konfigurasi, upgrade | [docs/DISTRIBUTION.md](../DISTRIBUTION.md), [.env.example](../../.env.example), [ekstensi VS Code](../../vscode-extension/README.md) |
| Kubernetes | [Helm chart](../../charts/libredb-studio/README.md), [desain chart](../HELM_CHART.md), [OpenShift](../OPENSHIFT.md), [Rancher](../RANCHER.md) |
| Login | [OpenID Connect](../OIDC.md), [dua faktor](../MFA.md), [passkey](../PASSKEYS.md), [tautan launch](../LAUNCH.md) |
| Koneksi dan penyimpanan | [seed connection](../SEED_CONNECTIONS.md), [penyimpanan](../STORAGE.md), [daftar provider](../DATABASE_PROVIDERS.md) |
| AI | [panduan agent](../AGENT_GUIDE.md), [data yang keluar dari mesin](../AGENT_DATA_FLOW.md), [model lokal](../llms/README.md), [MCP](../MCP.md) |
| Keamanan | [kontrol keamanan](../SECURITY_CONTROLS.md), [melaporkan kerentanan](../../SECURITY.md) |
| Internal | [arsitektur](../ARCHITECTURE.md), [API](../API_DOCS.md), [paket provider](https://github.com/libredb/libredb-studio-plugins) |

## Kontribusi

Mulailah dengan [CONTRIBUTING.md](../../CONTRIBUTING.md) dan sebuah [good first issue](https://github.com/libredb/libredb-studio/labels/good%20first%20issue); setiap issue tersebut menjelaskan cara memeriksa bahwa pekerjaannya sudah selesai.
Setiap perubahan disertai test-nya, dan setiap orang yang pernah membuat perubahan disebutkan namanya di [CONTRIBUTORS.md](../../CONTRIBUTORS.md).
Pertanyaan dan ide dipersilakan di [Discussions](https://github.com/libredb/libredb-studio/discussions).

## Sponsor

LibreDB Studio gratis, dan [mensponsorinya](https://github.com/sponsors/libredb) membiayai pemeliharaan, perbaikan, dan provider baru.

Docker, BrowserStack, dan Tailscale menanggung biaya operasional proyek ini melalui program open source mereka, yang tercantum beserta keterangan lengkapnya di [libredb.org/supporters](https://libredb.org/supporters/).
Tempat di sini tidak dapat dibeli, dan tidak satu pun dari mereka memberikan dukungan resmi kepada LibreDB Studio.

- [Docker](https://www.docker.com/community/open-source/): program Docker-Sponsored Open Source, yang menghapus batas laju pull bagi semua orang yang menarik image dari Docker Hub.
- [BrowserStack](https://www.browserstack.com/open-source): browser dan perangkat nyata untuk Safari, WebKit versi lama, dan tata letak seluler.
  Proyek ini diuji dengan BrowserStack.
- [Tailscale](https://tailscale.com/opensource): jaringan privat yang digunakan para maintainer untuk menjangkau host pengujian database tanpa membuka port-nya.

## Lisensi

LibreDB Studio berlisensi MIT ([LICENSE](../../LICENSE)); satu dependensi, `elkjs`, berada di bawah EPL-2.0 ([lisensi pihak ketiga](../THIRD_PARTY_LICENSES.md)).

Apache, Apache Kafka, Kafka, Apache Cassandra, Cassandra, Apache Druid, Druid, Apache Doris, Doris, Apache Cloudberry, Cloudberry, Apache Spark, Spark and the Apache feather logo are either registered trademarks or trademarks of The Apache Software Foundation in the United States and/or other countries, and RabbitMQ is a trademark of Broadcom Inc.
LibreDB Studio tidak berafiliasi dengan dan tidak didukung secara resmi oleh The Apache Software Foundation, Broadcom, atau pemilik lain mana pun dari produk yang disebutkan di sini.
Semua nama produk lainnya adalah merek dagang dari pemiliknya masing-masing dan disebutkan di sini hanya untuk menunjukkan sistem mana yang dapat dihubungkan oleh LibreDB Studio.

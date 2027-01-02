<p align="center">
  <img src="../../public/logo.svg" width="160" alt="LibreDB Studio のロゴ" />
</p>

<h1 align="center">LibreDB Studio</h1>

<p align="center">
  ノートPCではなく、データの隣にデプロイするデータベースエディタ。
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
  <b>日本語</b> ·
  <a href="README.es.md">Español</a> ·
  <a href="README.ur.md">اردو</a> ·
  <a href="README.hi.md">हिन्दी</a> ·
  <a href="README.ko.md">한국어</a> ·
  <a href="README.pt-BR.md">Português (Brasil)</a> ·
  <a href="README.ru.md">Русский</a> ·
  <a href="README.id.md">Bahasa Indonesia</a>
</p>

<p align="center">
  <img src="../../public/screenshots/hero-demo.gif" alt="LibreDB Studio のエージェントが各部署の人数と平均給与に答え、そのクエリを新しいタブで開いて実行し、結果の行を棒グラフで表示しているところ" width="100%" />
</p>

> この README は英語版の翻訳であり、英語版の更新に追いついていない場合があります。
> 内容が食い違う場合は[英語版](../../README.md)が優先されます。

LibreDB Studioはチーム向けのブラウザベースのデータベースIDEで、コンテナ、Helm chart、OpenShift Operator、PaaS上のワンクリックテンプレート、あるいは自分の製品に組み込むライブラリとして、データベースの隣にデプロイします。
Studioは各データベースにそのネットワークの内側から接続するため、データベースのポートをインターネットに公開する必要はありません。
各エンジンはプロバイダパッケージとして組み込まれるため、SQLとNoSQLのデータベース、メッセージブローカー、オブジェクトストレージ、ログストア、ディレクトリ、医療記録サーバー、医用画像アーカイブ、産業用プロトコルのいずれでも、同じエクスプローラ、エディタ、結果グリッドが使えます。
シングルサインオン、ロール、監査ログ、AI機能も、すべてMITライセンスで提供されます。

LibreDB StudioはPostgreSQLプロジェクトに掲載されているほか、Oracle、MySQL、Redis、ClickHouse、MariaDB、DuckDBをはじめとする[多くのプロジェクト](../LISTINGS.md)のドキュメントやエコシステムのページにも掲載されています。

## 機能

- エンジンが対応していればTLSとSSHトンネルを使って接続でき、接続はブラウザ内、またはサーバ上のSQLite、LibreDB、PostgreSQLのいずれかに保存されます（[ストレージ](../STORAGE.md)）。
- スキーマを理解する補完、タブ、保存済みクエリを備えたMonacoエディタがあり、エンジンが対応していればEXPLAINの実行計画を視覚的に表示できます。
- 列フィルタ、ピボットテーブル、チャート、CSV・JSON・SQLへのエクスポートを備えた仮想化結果グリッドがあり、エンジンが対応していればインライン編集もできます。
- エンジンが対応していれば、ER図、マイグレーションDDL付きのスキーマ差分、スナップショットタイムラインも使えます。
- 自分の言葉で質問できるデータベースエージェントが、読み取り専用のクエリを実行し、読み取った行を文章の下に示して答え、新しいタブで開いて実行できるクエリを表示します。Gemini、OpenAI、Ollama、または任意のOpenAI互換モデルで動きます（[エージェントガイド](../AGENT_GUIDE.md)）。
- 既定では無効のMCPサーバを通じて、自分のAIクライアントから、明示的に許可した接続のスキーマを読み、読み取り専用のクエリを実行できます（[MCP](../MCP.md)）。
- データをサーバに保存する構成では、管理者がAIモデル、エージェント、MCP、レート制限、ファイルの上限をブラウザの設定ページから再起動なしで変更でき、環境変数で設定した値が優先されます（[管理](../FEATURES.md#administration)）。
- 2要素認証コードとパスキーに対応したローカルアカウント、あるいはOpenID ConnectかOpenShiftによるシングルサインオンを利用でき、管理者とユーザーのロール、監査ログも備えています。
- エンジンが対応していれば管理者向けの監視とメンテナンスができ、シード接続を使えば、チームは最初のログイン時から自分たちのデータベースを利用できます（[シード接続](../SEED_CONNECTIONS.md)）。

Studioでできることを領域ごとにすべてまとめたものは [docs/FEATURES.md](../FEATURES.md) にあります。

## クイックスタート

```bash
docker run -p 3000:3000 --memory 1g --restart unless-stopped -v libredb-data:/app/data -e STORAGE_PROVIDER=sqlite ghcr.io/libredb/libredb-studio:latest
```

http://localhost:3000 を開き、初回起動時にターミナルに表示されるパスワードで `admin@libredb.org` としてログインします。
Dockerがなくても、Node.js 24以降があれば `npx @libredb/studio` で同じことができます。

> ブラウザからlocalhostでもHTTPSでもない経路（LAN内の `http://192.168.x.x:3000` など）でStudioにアクセスする場合は、StudioをHTTPSで提供するか、信頼できるネットワークであれば `AUTH_COOKIE_SECURE=false` を設定してください。
> どちらもしないとブラウザがセッションCookieを破棄するため、ヘルスチェックは通るものの、パスワードでのログインはその旨を示すエラーで止まります。

何もインストールせずに試すには、シングルサインオンでログインする [app.libredb.org](https://app.libredb.org) か、`admin@libredb.org` と `Admin!2026`、または `user@libredb.org` と `User!2026` でログインする [trial.libredb.org](https://trial.libredb.org) を開いてください。

## インストール

| チャネル | コマンド |
| :--- | :--- |
| Docker | `docker run -p 3000:3000 --memory 1g --restart unless-stopped -v libredb-data:/app/data -e STORAGE_PROVIDER=sqlite ghcr.io/libredb/libredb-studio:latest` |
| Helm | `helm install libredb oci://ghcr.io/libredb/charts/libredb-studio` |
| npx（Node.js 24以降） | `npx @libredb/studio` |
| Homebrew（6.0.13以降） | `brew trust libredb/tap && brew install libredb/tap/libredb-studio` |
| Snap | `sudo snap install libredb-studio` |
| winget | `winget install LibreDB.Studio` |
| Debian、Ubuntu（サーバ） | [リリース](https://github.com/libredb/libredb-studio/releases)から入手して `sudo dpkg -i libredb-studio_<version>_amd64.deb`。RPMとarm64は[パッケージガイド](../DISTRIBUTION.md#linux-packages-deb--rpm)を参照 |
| デスクトップアプリ | AppImage、Debianパッケージ、FlatParkのFlatpak、macOSの.dmg、またはWindowsのインストーラー。[デスクトップガイド](../DISTRIBUTION.md#desktop-app)を参照 |
| VS Code拡張機能 | `code --install-extension libredb.libredb-studio` |

すべてのチャネルについて、設定、イメージのバリエーション、アップグレード方法を [docs/DISTRIBUTION.md](../DISTRIBUTION.md) にまとめています。
Kubernetesでは[chartのREADME](../../charts/libredb-studio/README.md)から、OpenShiftでは [docs/OPENSHIFT.md](../OPENSHIFT.md) から、Rancherでは [docs/RANCHER.md](../RANCHER.md) から始めてください。
エディタを自分のReactアプリに組み込むには、npmから `@libredb/studio` をインストールし、[docs/EMBEDDING.md](../EMBEDDING.md) を読んでください。

## ワンクリックデプロイ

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

各プラットフォームで初回起動前に設定が必要な項目は [docs/DISTRIBUTION.md](../DISTRIBUTION.md#one-click-platforms) にあります。

## 対応エンジン

エンジン名の下の小さい行には、同じプロバイダで接続できる互換製品を記載しています。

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

## ドキュメント

| トピック | ドキュメント |
| :--- | :--- |
| インストール、設定、アップグレード | [docs/DISTRIBUTION.md](../DISTRIBUTION.md)、[.env.example](../../.env.example)、[VS Code拡張機能](../../vscode-extension/README.md) |
| Kubernetes | [Helm chart](../../charts/libredb-studio/README.md)、[chartの設計](../HELM_CHART.md)、[OpenShift](../OPENSHIFT.md)、[Rancher](../RANCHER.md) |
| ログイン | [OpenID Connect](../OIDC.md)、[2要素認証](../MFA.md)、[パスキー](../PASSKEYS.md)、[起動リンク](../LAUNCH.md) |
| 接続とストレージ | [シード接続](../SEED_CONNECTIONS.md)、[ストレージ](../STORAGE.md)、[プロバイダ一覧](../DATABASE_PROVIDERS.md) |
| AI | [エージェントガイド](../AGENT_GUIDE.md)、[マシンの外に出るデータ](../AGENT_DATA_FLOW.md)、[ローカルモデル](../llms/README.md)、[MCP](../MCP.md) |
| セキュリティ | [セキュリティ対策](../SECURITY_CONTROLS.md)、[脆弱性の報告](../../SECURITY.md) |
| 内部構造 | [アーキテクチャ](../ARCHITECTURE.md)、[API](../API_DOCS.md)、[プロバイダパッケージ](https://github.com/libredb/libredb-studio-plugins) |

## コントリビューション

まずは [CONTRIBUTING.md](../../CONTRIBUTING.md) と [good first issue](https://github.com/libredb/libredb-studio/labels/good%20first%20issue) から始めてください（各Issueには、完了したことを確かめる方法が書かれています）。
すべての変更はテストとともにマージされ、変更を加えた人は全員 [CONTRIBUTORS.md](../../CONTRIBUTORS.md) に名前が載っています。
質問やアイデアは [Discussions](https://github.com/libredb/libredb-studio/discussions) で歓迎しています。

## スポンサー

LibreDB Studioは無料で、[スポンサーとしての支援](https://github.com/sponsors/libredb)は保守、修正、新しいプロバイダの開発に充てられます。

Docker、BrowserStack、Tailscaleは、それぞれのオープンソースプログラムを通じてこのプロジェクトの運営費用を負担しており、各社の詳しい内容は [libredb.org/supporters](https://libredb.org/supporters/) に掲載しています。
ここへの掲載は購入できるものではなく、いずれの企業もLibreDB Studioを承認しているわけではありません。

- [Docker](https://www.docker.com/community/open-source/)：Docker Hubからイメージをpullするすべての人のpullレート制限を解除するDocker-Sponsored Open Sourceプログラム。
- [BrowserStack](https://www.browserstack.com/open-source)：Safari、旧バージョンのWebKit、モバイルレイアウトの確認に使う実際のブラウザとデバイス。
  このプロジェクトはBrowserStackでテストされています。
- [Tailscale](https://tailscale.com/opensource)：メンテナーがポートを公開せずにデータベースのテストホストへアクセスするためのプライベートネットワーク。

## ライセンス

LibreDB StudioはMITライセンス（[LICENSE](../../LICENSE)）で提供されており、依存関係の1つである `elkjs` はEPL-2.0です（[サードパーティライセンス](../THIRD_PARTY_LICENSES.md)）。

Apache, Apache Kafka, Kafka, Apache Cassandra, Cassandra, Apache Druid, Druid, Apache Doris, Doris, Apache Cloudberry, Cloudberry, Apache Spark, Spark and the Apache feather logo are either registered trademarks or trademarks of The Apache Software Foundation in the United States and/or other countries, and RabbitMQ is a trademark of Broadcom Inc.
LibreDB Studioは、The Apache Software Foundation、Broadcom、その他ここに名前を挙げた製品のいかなる所有者とも提携しておらず、その承認も受けていません。
その他の製品名はすべてそれぞれの所有者の商標であり、LibreDB Studioがどのシステムに接続するかを示すためにのみ記載しています。

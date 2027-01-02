<p align="center">
  <img src="../../public/logo.svg" width="160" alt="Логотип LibreDB Studio" />
</p>

<h1 align="center">LibreDB Studio</h1>

<p align="center">
  Редактор баз данных, который разворачивается рядом с вашими данными, а не на вашем ноутбуке.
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
  <b>Русский</b> ·
  <a href="README.id.md">Bahasa Indonesia</a>
</p>

<p align="center">
  <img src="../../public/screenshots/hero-demo.gif" alt="Агент LibreDB Studio отвечает, сколько людей работает в каждом отделе и какова их средняя зарплата; затем его запрос открывают в новой вкладке и запускают, а строки превращаются в столбчатую диаграмму" width="100%" />
</p>

> Этот README переведён с английского и может отставать от оригинала.
> Если тексты расходятся, верной считается [английская версия](../../README.md).

LibreDB Studio представляет собой браузерную IDE для баз данных, рассчитанную на команды и развёртываемую рядом с вашими базами: в виде контейнера, Helm chart, оператора OpenShift, шаблона в один клик на вашей PaaS или библиотеки внутри вашего собственного продукта.
Studio обращается к каждой базе изнутри её сети, поэтому ни один порт базы данных не нужно открывать в интернет.
Каждый движок подключается как пакет провайдера, поэтому одни и те же обозреватель, редактор и таблица результатов работают с SQL- и NoSQL-базами, брокерами сообщений, объектными хранилищами, хранилищами логов, каталогами, серверами медицинских записей, архивами медицинских изображений и промышленными протоколами.
Единый вход, роли, журнал аудита и функции ИИ входят в поставку под лицензией MIT.

LibreDB Studio указан в списках проекта PostgreSQL, а также в документации или на страницах экосистемы Oracle, MySQL, Redis, ClickHouse, MariaDB, DuckDB и [многих других проектов](../LISTINGS.md).

## Возможности

- Подключения по TLS и через SSH-туннель там, где движок их поддерживает, с хранением в браузере или на сервере в SQLite, LibreDB или PostgreSQL ([хранение](../STORAGE.md)).
- Редактор Monaco с автодополнением с учётом схемы, вкладками и сохранёнными запросами, а также наглядные планы EXPLAIN там, где движок их поддерживает.
- Таблица результатов с виртуальной прокруткой, фильтрами по столбцам, сводной таблицей, диаграммами и экспортом в CSV, JSON или SQL, а также правка прямо в таблице там, где движок это поддерживает.
- ER-диаграммы, сравнение схем с DDL для миграции и шкала времени снимков схемы там, где движок их поддерживает.
- Агент базы данных, которого вы спрашиваете своими словами: он выполняет запросы только для чтения, отвечает, показывая под текстом прочитанные строки, и показывает запрос, который можно открыть в новой вкладке и запустить; работает с Gemini, OpenAI, Ollama или любой моделью, совместимой с OpenAI ([руководство по агенту](../AGENT_GUIDE.md)).
- Сервер MCP, по умолчанию выключенный, через который ваш собственный ИИ-клиент читает схемы и выполняет запросы только на чтение к тем подключениям, которые вы для него явно откроете ([MCP](../MCP.md)).
- Страница настроек для администраторов: при хранении на сервере модель ИИ, агент, MCP, лимиты запросов и лимиты файлов меняются в браузере без перезапуска, а значение, заданное в окружении, имеет приоритет ([администрирование](../FEATURES.md#administration)).
- Локальные учётные записи с двухфакторными кодами и ключами доступа (passkeys) или единый вход через OpenID Connect или OpenShift, с ролями администратора и пользователя и журналом аудита.
- Мониторинг и обслуживание для администраторов там, где движок это поддерживает, и начальные подключения, которые дают команде её базы данных при первом входе ([начальные подключения](../SEED_CONNECTIONS.md)).

Всё, что умеет Studio, по разделам описано в [docs/FEATURES.md](../FEATURES.md).

## Быстрый старт

```bash
docker run -p 3000:3000 --memory 1g --restart unless-stopped -v libredb-data:/app/data -e STORAGE_PROVIDER=sqlite ghcr.io/libredb/libredb-studio:latest
```

Откройте http://localhost:3000 и войдите как `admin@libredb.org` с паролем, который при первом запуске выводится в терминал.
Если у вас Node.js 24 или новее и нет Docker, то же самое делает `npx @libredb/studio`.

> Если браузер открывает Studio не через localhost и не по HTTPS (например, по адресу `http://192.168.x.x:3000` в локальной сети), настройте для Studio HTTPS или, в доверенной сети, задайте `AUTH_COOKIE_SECURE=false`.
> Без одного из этих вариантов браузер отбрасывает cookie сессии: проверка состояния проходит, но вход по паролю останавливается с ошибкой, которая сообщает об этом.

Чтобы попробовать Studio без установки, откройте [app.libredb.org](https://app.libredb.org), где используется единый вход, или [trial.libredb.org](https://trial.libredb.org), где можно войти как `admin@libredb.org` с паролем `Admin!2026` или как `user@libredb.org` с паролем `User!2026`.

## Установка

| Канал | Команда |
| :--- | :--- |
| Docker | `docker run -p 3000:3000 --memory 1g --restart unless-stopped -v libredb-data:/app/data -e STORAGE_PROVIDER=sqlite ghcr.io/libredb/libredb-studio:latest` |
| Helm | `helm install libredb oci://ghcr.io/libredb/charts/libredb-studio` |
| npx (Node.js 24+) | `npx @libredb/studio` |
| Homebrew (6.0.13+) | `brew trust libredb/tap && brew install libredb/tap/libredb-studio` |
| Snap | `sudo snap install libredb-studio` |
| winget | `winget install LibreDB.Studio` |
| Debian, Ubuntu (сервер) | `sudo dpkg -i libredb-studio_<version>_amd64.deb` из [релиза](https://github.com/libredb/libredb-studio/releases); RPM и arm64 описаны в [руководстве по пакетам](../DISTRIBUTION.md#linux-packages-deb--rpm) |
| Настольное приложение | AppImage, пакет Debian, Flatpak из FlatPark, .dmg для macOS или установщик для Windows, см. [руководство по настольному приложению](../DISTRIBUTION.md#desktop-app) |
| Расширение VS Code | `code --install-extension libredb.libredb-studio` |

Все каналы с их настройкой, вариантами образов и обновлением описаны в [docs/DISTRIBUTION.md](../DISTRIBUTION.md).
В Kubernetes начните с [README чарта](../../charts/libredb-studio/README.md), в OpenShift с [docs/OPENSHIFT.md](../OPENSHIFT.md), в Rancher с [docs/RANCHER.md](../RANCHER.md).
Чтобы встроить редактор в собственное React-приложение, установите `@libredb/studio` из npm и прочитайте [docs/EMBEDDING.md](../EMBEDDING.md).

## Развёртывание в один клик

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

Что нужно задать на каждой платформе перед первым запуском, описано в [docs/DISTRIBUTION.md](../DISTRIBUTION.md#one-click-platforms).

## Поддерживаемые движки

Под названием движка строкой мельче перечислены совместимые продукты, к которым подключается тот же провайдер.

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

## Документация

| Тема | Документы |
| :--- | :--- |
| Установка, настройка, обновление | [docs/DISTRIBUTION.md](../DISTRIBUTION.md), [.env.example](../../.env.example), [расширение VS Code](../../vscode-extension/README.md) |
| Kubernetes | [Helm chart](../../charts/libredb-studio/README.md), [устройство чарта](../HELM_CHART.md), [OpenShift](../OPENSHIFT.md), [Rancher](../RANCHER.md) |
| Вход | [OpenID Connect](../OIDC.md), [двухфакторная аутентификация](../MFA.md), [ключи доступа](../PASSKEYS.md), [ссылки запуска](../LAUNCH.md) |
| Подключения и хранение | [начальные подключения](../SEED_CONNECTIONS.md), [хранение](../STORAGE.md), [список провайдеров](../DATABASE_PROVIDERS.md) |
| ИИ | [руководство по агенту](../AGENT_GUIDE.md), [что покидает машину](../AGENT_DATA_FLOW.md), [локальные модели](../llms/README.md), [MCP](../MCP.md) |
| Безопасность | [средства защиты](../SECURITY_CONTROLS.md), [как сообщить об уязвимости](../../SECURITY.md) |
| Внутреннее устройство | [архитектура](../ARCHITECTURE.md), [API](../API_DOCS.md), [пакеты провайдеров](https://github.com/libredb/libredb-studio-plugins) |

## Участие в разработке

Начните с [CONTRIBUTING.md](../../CONTRIBUTING.md) и [задачи с меткой good first issue](https://github.com/libredb/libredb-studio/labels/good%20first%20issue): в каждой такой задаче сказано, как проверить, что она выполнена.
Каждое изменение приходит вместе с тестами, и все, кто внёс хотя бы одно изменение, перечислены в [CONTRIBUTORS.md](../../CONTRIBUTORS.md).
Вопросы и идеи приветствуются в [Discussions](https://github.com/libredb/libredb-studio/discussions).

## Спонсоры

LibreDB Studio бесплатен, а [спонсорская поддержка](https://github.com/sponsors/libredb) оплачивает сопровождение, исправления и новые провайдеры.

Docker, BrowserStack и Tailscale покрывают расходы на работу проекта через свои программы для open source, а полное описание каждой из них приведено на [libredb.org/supporters](https://libredb.org/supporters/).
Место здесь нельзя купить, и ни одна из этих компаний не одобряет LibreDB Studio.

- [Docker](https://www.docker.com/community/open-source/): программа Docker-Sponsored Open Source, которая снимает ограничения частоты загрузок для всех, кто скачивает образ из Docker Hub.
- [BrowserStack](https://www.browserstack.com/open-source): реальные браузеры и устройства для проверки Safari, старых версий WebKit и мобильной вёрстки.
  Этот проект тестируется с помощью BrowserStack.
- [Tailscale](https://tailscale.com/opensource): частная сеть, через которую мейнтейнеры подключаются к тестовым серверам баз данных, не открывая их порты.

## Лицензия

LibreDB Studio распространяется под лицензией MIT ([LICENSE](../../LICENSE)); одна зависимость, `elkjs`, распространяется под EPL-2.0 ([лицензии сторонних компонентов](../THIRD_PARTY_LICENSES.md)).

Apache, Apache Kafka, Kafka, Apache Cassandra, Cassandra, Apache Druid, Druid, Apache Doris, Doris, Apache Cloudberry, Cloudberry, Apache Spark, Spark and the Apache feather logo are either registered trademarks or trademarks of The Apache Software Foundation in the United States and/or other countries, and RabbitMQ is a trademark of Broadcom Inc.
LibreDB Studio не аффилирован с The Apache Software Foundation, Broadcom или любым другим владельцем упомянутого здесь продукта и не одобрен ими.
Все остальные названия продуктов являются товарными знаками их владельцев и упоминаются здесь только для того, чтобы указать, к каким системам подключается LibreDB Studio.

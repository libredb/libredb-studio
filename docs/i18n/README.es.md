<p align="center">
  <img src="../../public/logo.svg" width="160" alt="Logo de LibreDB Studio" />
</p>

<h1 align="center">LibreDB Studio</h1>

<p align="center">
  El editor de bases de datos que se despliega junto a tus datos, no en tu laptop.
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
  <b>Español</b> ·
  <a href="README.ur.md">اردو</a> ·
  <a href="README.hi.md">हिन्दी</a> ·
  <a href="README.ko.md">한국어</a> ·
  <a href="README.pt-BR.md">Português (Brasil)</a> ·
  <a href="README.ru.md">Русский</a> ·
  <a href="README.id.md">Bahasa Indonesia</a>
</p>

<p align="center">
  <img src="../../public/screenshots/hero-demo.gif" alt="El agente de LibreDB Studio responde cuántas personas trabajan en cada departamento y cuál es su salario medio; después su consulta se abre en una pestaña nueva y se ejecuta, y sus filas se convierten en un gráfico de barras" width="100%" />
</p>

> Este README es una traducción del README en inglés y puede ir por detrás de él.
> Si difieren, prevalece la [versión en inglés](../../README.md).

LibreDB Studio es un IDE de bases de datos para equipos que funciona en el navegador y se despliega junto a tus bases de datos: como contenedor, como chart de Helm, como operador de OpenShift, como plantilla de un clic en tu PaaS o como biblioteca dentro de tu propio producto.
Studio llega a cada base de datos desde dentro de su red, así que ningún puerto de base de datos tiene que quedar expuesto a internet.
Cada motor se integra como un paquete de proveedor, de modo que el mismo explorador, el mismo editor y la misma cuadrícula de resultados funcionan con bases de datos SQL y NoSQL, brokers de mensajes, almacenamiento de objetos, almacenes de registros, directorios, servidores de historias clínicas, archivos de imágenes médicas y protocolos industriales.
El inicio de sesión único, los roles, el registro de auditoría y las funciones de IA se incluyen todos bajo la licencia MIT.

LibreDB Studio aparece en los listados del proyecto PostgreSQL y en las páginas de documentación o de ecosistema de Oracle, MySQL, Redis, ClickHouse, MariaDB, DuckDB y [muchos otros proyectos](../LISTINGS.md).

## Funciones

- Conexiones por TLS y por túnel SSH donde el motor los admite, guardadas en el navegador o en el servidor, en SQLite, LibreDB o PostgreSQL ([almacenamiento](../STORAGE.md)).
- Un editor Monaco con autocompletado que conoce el esquema, pestañas y consultas guardadas, y planes EXPLAIN visuales donde el motor los admite.
- Una cuadrícula de resultados virtualizada con filtros por columna, tabla dinámica, gráficos y exportación a CSV, JSON o SQL, además de edición en línea donde el motor lo admite.
- Diagramas ER, comparación de esquemas con DDL de migración y una línea de tiempo de instantáneas, donde el motor los admite.
- Un agente de base de datos al que preguntas con tus propias palabras: ejecuta consultas de solo lectura, responde con las filas que leyó debajo del texto y muestra una consulta que puedes abrir en una pestaña nueva y ejecutar, con Gemini, OpenAI, Ollama o cualquier modelo compatible con OpenAI ([guía del agente](../AGENT_GUIDE.md)).
- Un servidor MCP, desactivado por defecto, a través del cual tu propio cliente de IA lee esquemas y ejecuta consultas de solo lectura sobre las conexiones que tú decidas incluir ([MCP](../MCP.md)).
- Una página de ajustes para administradores: con almacenamiento en el servidor, el modelo de IA, el agente, MCP, los límites de peticiones y los límites de archivos se cambian en el navegador sin reiniciar, y un valor definido en el entorno tiene prioridad ([administración](../FEATURES.md#administration)).
- Cuentas locales con códigos de doble factor y passkeys, o inicio de sesión único mediante OpenID Connect u OpenShift, con roles de administrador y de usuario y un registro de auditoría.
- Monitoreo y mantenimiento para administradores donde el motor los admite, y conexiones predefinidas que le dan a un equipo sus bases de datos desde el primer inicio de sesión ([conexiones predefinidas](../SEED_CONNECTIONS.md)).

Todo lo que hace Studio, área por área, está en [docs/FEATURES.md](../FEATURES.md).

## Inicio rápido

```bash
docker run -p 3000:3000 --memory 1g --restart unless-stopped -v libredb-data:/app/data -e STORAGE_PROVIDER=sqlite ghcr.io/libredb/libredb-studio:latest
```

Abre http://localhost:3000 e inicia sesión como `admin@libredb.org` con la contraseña que el primer arranque imprime en la terminal.
Con Node.js 24 o posterior y sin Docker, `npx @libredb/studio` hace lo mismo.

> Si el navegador llega a Studio por una dirección que no es localhost ni HTTPS (por ejemplo `http://192.168.x.x:3000` en una red local), sirve Studio por HTTPS o, en una red de confianza, define `AUTH_COOKIE_SECURE=false`.
> Sin ninguna de las dos cosas, el navegador descarta la cookie de sesión: el health check pasa, pero el inicio de sesión con contraseña se detiene con un error que lo explica.

Para probarlo sin instalar nada, abre [app.libredb.org](https://app.libredb.org), donde se entra con inicio de sesión único, o [trial.libredb.org](https://trial.libredb.org), como `admin@libredb.org` con `Admin!2026` o como `user@libredb.org` con `User!2026`.

## Instalación

| Canal | Comando |
| :--- | :--- |
| Docker | `docker run -p 3000:3000 --memory 1g --restart unless-stopped -v libredb-data:/app/data -e STORAGE_PROVIDER=sqlite ghcr.io/libredb/libredb-studio:latest` |
| Helm | `helm install libredb oci://ghcr.io/libredb/charts/libredb-studio` |
| npx (Node.js 24+) | `npx @libredb/studio` |
| Homebrew (6.0.13+) | `brew trust libredb/tap && brew install libredb/tap/libredb-studio` |
| Snap | `sudo snap install libredb-studio` |
| winget | `winget install LibreDB.Studio` |
| Debian, Ubuntu (servidor) | `sudo dpkg -i libredb-studio_<version>_amd64.deb` desde una [versión publicada](https://github.com/libredb/libredb-studio/releases); RPM y arm64 en [la guía de paquetes](../DISTRIBUTION.md#linux-packages-deb--rpm) |
| Aplicación de escritorio | AppImage, paquete Debian, Flatpak desde FlatPark, un .dmg de macOS o un instalador de Windows, en [la guía de la aplicación de escritorio](../DISTRIBUTION.md#desktop-app) |
| Extensión de VS Code | `code --install-extension libredb.libredb-studio` |

Todos los canales, con su configuración, sus variantes de imagen y sus actualizaciones, están en [docs/DISTRIBUTION.md](../DISTRIBUTION.md).
En Kubernetes, empieza por el [README del chart](../../charts/libredb-studio/README.md); en OpenShift, por [docs/OPENSHIFT.md](../OPENSHIFT.md); en Rancher, por [docs/RANCHER.md](../RANCHER.md).
Para integrar el editor en tu propia aplicación React, instala `@libredb/studio` desde npm y lee [docs/EMBEDDING.md](../EMBEDDING.md).

## Despliegue en un clic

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

Lo que cada plataforma te pide configurar antes del primer arranque está en [docs/DISTRIBUTION.md](../DISTRIBUTION.md#one-click-platforms).

## Motores compatibles

Bajo el nombre de un motor, una línea más pequeña enumera los productos compatibles a los que se conecta el mismo proveedor.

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

## Documentación

| Tema | Documentos |
| :--- | :--- |
| Instalar, configurar, actualizar | [docs/DISTRIBUTION.md](../DISTRIBUTION.md), [.env.example](../../.env.example), [extensión de VS Code](../../vscode-extension/README.md) |
| Kubernetes | [chart de Helm](../../charts/libredb-studio/README.md), [diseño del chart](../HELM_CHART.md), [OpenShift](../OPENSHIFT.md), [Rancher](../RANCHER.md) |
| Inicio de sesión | [OpenID Connect](../OIDC.md), [doble factor](../MFA.md), [passkeys](../PASSKEYS.md), [enlaces de acceso](../LAUNCH.md) |
| Conexiones y almacenamiento | [conexiones predefinidas](../SEED_CONNECTIONS.md), [almacenamiento](../STORAGE.md), [lista de proveedores](../DATABASE_PROVIDERS.md) |
| IA | [guía del agente](../AGENT_GUIDE.md), [qué sale de la máquina](../AGENT_DATA_FLOW.md), [modelos locales](../llms/README.md), [MCP](../MCP.md) |
| Seguridad | [controles de seguridad](../SECURITY_CONTROLS.md), [cómo reportar una vulnerabilidad](../../SECURITY.md) |
| Funcionamiento interno | [arquitectura](../ARCHITECTURE.md), [API](../API_DOCS.md), [paquetes de proveedores](https://github.com/libredb/libredb-studio-plugins) |

## Contribuir

Empieza por [CONTRIBUTING.md](../../CONTRIBUTING.md) y por un [issue para principiantes](https://github.com/libredb/libredb-studio/labels/good%20first%20issue); cada uno indica cómo comprobar que está terminado.
Cada cambio llega con sus pruebas, y todas las personas que han hecho alguno figuran en [CONTRIBUTORS.md](../../CONTRIBUTORS.md).
Las preguntas y las ideas son bienvenidas en [Discussions](https://github.com/libredb/libredb-studio/discussions).

## Patrocinadores

LibreDB Studio es gratuito, y [patrocinarlo](https://github.com/sponsors/libredb) paga el mantenimiento, las correcciones y los nuevos proveedores.

Docker, BrowserStack y Tailscale cubren costes de funcionamiento del proyecto a través de sus programas de código abierto, que figuran con su descripción completa en [libredb.org/supporters](https://libredb.org/supporters/).
Un lugar aquí no se puede comprar, y ninguno de ellos respalda LibreDB Studio.

- [Docker](https://www.docker.com/community/open-source/): el programa Docker-Sponsored Open Source, que elimina los límites de frecuencia de descarga para todas las personas que descargan la imagen desde Docker Hub.
- [BrowserStack](https://www.browserstack.com/open-source): navegadores y dispositivos reales para Safari, versiones antiguas de WebKit y el diseño móvil.
  Este proyecto se prueba con BrowserStack.
- [Tailscale](https://tailscale.com/opensource): la red privada que usan los mantenedores para llegar a los hosts de prueba de bases de datos sin exponer sus puertos.

## Licencia

LibreDB Studio tiene licencia MIT ([LICENSE](../../LICENSE)); una dependencia, `elkjs`, está bajo EPL-2.0 ([licencias de terceros](../THIRD_PARTY_LICENSES.md)).

Apache, Apache Kafka, Kafka, Apache Cassandra, Cassandra, Apache Druid, Druid, Apache Doris, Doris, Apache Cloudberry, Cloudberry, Apache Spark, Spark and the Apache feather logo are either registered trademarks or trademarks of The Apache Software Foundation in the United States and/or other countries, and RabbitMQ is a trademark of Broadcom Inc.
LibreDB Studio no tiene ninguna afiliación con The Apache Software Foundation, Broadcom ni ningún otro propietario de un producto mencionado aquí, ni cuenta con su respaldo.
Todos los demás nombres de productos son marcas comerciales de sus respectivos propietarios y se mencionan aquí solo para indicar a qué sistemas se conecta LibreDB Studio.

<p align="center">
  <img src="../../public/logo.svg" width="160" alt="Logo do LibreDB Studio" />
</p>

<h1 align="center">LibreDB Studio</h1>

<p align="center">
  O editor de banco de dados que você implanta ao lado dos seus dados, não no seu notebook.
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
  <b>Português (Brasil)</b> ·
  <a href="README.ru.md">Русский</a> ·
  <a href="README.id.md">Bahasa Indonesia</a>
</p>

<p align="center">
  <img src="../../public/screenshots/hero-demo.gif" alt="O agente do LibreDB Studio responde quantas pessoas trabalham em cada departamento e qual é o salário médio delas; depois a consulta dele é aberta em uma nova aba e executada, e as linhas viram um gráfico de barras" width="100%" />
</p>

> Este README é uma tradução do README em inglês e pode estar desatualizado em relação a ele.
> Se houver divergência, vale a [versão em inglês](../../README.md).

O LibreDB Studio é um IDE de banco de dados no navegador para equipes, implantado ao lado dos seus bancos de dados: como container, Helm chart, operator do OpenShift, template de um clique na sua PaaS ou biblioteca dentro do seu próprio produto.
O Studio acessa cada banco de dados de dentro da rede dele, então nenhuma porta de banco de dados precisa ficar exposta à internet.
Cada motor se encaixa como um pacote de provedor, então o mesmo explorador, editor e grade de resultados funcionam com bancos SQL e NoSQL, message brokers, armazenamento de objetos, armazenamentos de logs, diretórios, servidores de prontuários eletrônicos, arquivos de imagens médicas e protocolos industriais.
Login único, papéis, o registro de auditoria e os recursos de IA vêm todos sob a licença MIT.

O LibreDB Studio é listado pelo projeto PostgreSQL e nas páginas de documentação ou de ecossistema de Oracle, MySQL, Redis, ClickHouse, MariaDB, DuckDB e [muitos outros projetos](../LISTINGS.md).

## Recursos

- Conexões por TLS e túnel SSH onde o motor oferece suporte, guardadas no navegador ou no servidor, em SQLite, LibreDB ou PostgreSQL ([armazenamento](../STORAGE.md)).
- Um editor Monaco com autocompletar que conhece o esquema, abas e consultas salvas, além de planos EXPLAIN visuais onde o motor oferece suporte.
- Uma grade de resultados virtualizada com filtros por coluna, tabela dinâmica, gráficos e exportação em CSV, JSON ou SQL, além de edição inline onde o motor oferece suporte.
- Diagramas ER, diff de esquema com DDL de migração e uma linha do tempo de snapshots, onde o motor oferece suporte.
- Um agente de banco de dados ao qual você pergunta com suas próprias palavras: ele executa consultas somente leitura, responde com as linhas que leu abaixo do texto e mostra uma consulta que você pode abrir em uma nova aba e executar, com Gemini, OpenAI, Ollama ou qualquer modelo compatível com OpenAI ([guia do agente](../AGENT_GUIDE.md)).
- Um servidor MCP, desativado por padrão, pelo qual um cliente de IA seu lê esquemas e executa consultas somente leitura nas conexões que você habilitar ([MCP](../MCP.md)).
- Uma página de configurações para admins: com armazenamento no servidor, o modelo de IA, o agente, o MCP, os limites de requisições e os limites de arquivos são alterados no navegador sem reiniciar, e um valor definido no ambiente tem prioridade ([administração](../FEATURES.md#administration)).
- Contas locais com códigos de dois fatores e passkeys, ou login único via OpenID Connect ou OpenShift, com papéis de admin e de usuário e um registro de auditoria.
- Monitoramento e manutenção para admins onde o motor oferece suporte, e conexões pré-configuradas que entregam a uma equipe os seus bancos de dados no primeiro login ([conexões pré-configuradas](../SEED_CONNECTIONS.md)).

Tudo o que o Studio faz, área por área, está em [docs/FEATURES.md](../FEATURES.md).

## Início rápido

```bash
docker run -p 3000:3000 --memory 1g --restart unless-stopped -v libredb-data:/app/data -e STORAGE_PROVIDER=sqlite ghcr.io/libredb/libredb-studio:latest
```

Abra http://localhost:3000 e entre como `admin@libredb.org` com a senha que a primeira execução imprime no terminal.
Com Node.js 24 ou posterior e sem Docker, `npx @libredb/studio` faz o mesmo.

> Se o navegador acessar o Studio por qualquer endereço que não seja localhost nem HTTPS (`http://192.168.x.x:3000` em uma rede local, por exemplo), sirva o Studio por HTTPS ou defina `AUTH_COOKIE_SECURE=false` em uma rede confiável.
> Sem nenhum dos dois, o navegador descarta o cookie de sessão: o health check passa, mas o login com senha é interrompido com um erro que explica o motivo.

Para experimentar sem instalar nada, abra [app.libredb.org](https://app.libredb.org), que usa login único, ou [trial.libredb.org](https://trial.libredb.org), como `admin@libredb.org` com `Admin!2026` ou `user@libredb.org` com `User!2026`.

## Instalação

| Canal | Comando |
| :--- | :--- |
| Docker | `docker run -p 3000:3000 --memory 1g --restart unless-stopped -v libredb-data:/app/data -e STORAGE_PROVIDER=sqlite ghcr.io/libredb/libredb-studio:latest` |
| Helm | `helm install libredb oci://ghcr.io/libredb/charts/libredb-studio` |
| npx (Node.js 24+) | `npx @libredb/studio` |
| Homebrew (6.0.13+) | `brew trust libredb/tap && brew install libredb/tap/libredb-studio` |
| Snap | `sudo snap install libredb-studio` |
| winget | `winget install LibreDB.Studio` |
| Debian, Ubuntu (servidor) | `sudo dpkg -i libredb-studio_<version>_amd64.deb` a partir de uma [release](https://github.com/libredb/libredb-studio/releases); RPM e arm64 no [guia de pacotes](../DISTRIBUTION.md#linux-packages-deb--rpm) |
| App desktop | AppImage, pacote Debian, Flatpak do FlatPark, um .dmg do macOS ou um instalador do Windows, no [guia do app desktop](../DISTRIBUTION.md#desktop-app) |
| Extensão do VS Code | `code --install-extension libredb.libredb-studio` |

Todos os canais, com configuração, variantes de imagem e atualizações, estão em [docs/DISTRIBUTION.md](../DISTRIBUTION.md).
No Kubernetes, comece pelo [README do chart](../../charts/libredb-studio/README.md); no OpenShift, por [docs/OPENSHIFT.md](../OPENSHIFT.md); no Rancher, por [docs/RANCHER.md](../RANCHER.md).
Para colocar o editor dentro do seu próprio app React, instale `@libredb/studio` pelo npm e leia [docs/EMBEDDING.md](../EMBEDDING.md).

## Deploy com um clique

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

O que cada plataforma pede para você configurar antes da primeira execução está em [docs/DISTRIBUTION.md](../DISTRIBUTION.md#one-click-platforms).

## Motores suportados

Abaixo do nome de um motor, uma linha menor lista os produtos compatíveis aos quais o mesmo provedor se conecta.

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

## Documentação

| Tema | Documentos |
| :--- | :--- |
| Instalar, configurar, atualizar | [docs/DISTRIBUTION.md](../DISTRIBUTION.md), [.env.example](../../.env.example), [extensão do VS Code](../../vscode-extension/README.md) |
| Kubernetes | [Helm chart](../../charts/libredb-studio/README.md), [design do chart](../HELM_CHART.md), [OpenShift](../OPENSHIFT.md), [Rancher](../RANCHER.md) |
| Login | [OpenID Connect](../OIDC.md), [dois fatores](../MFA.md), [passkeys](../PASSKEYS.md), [links de acesso](../LAUNCH.md) |
| Conexões e armazenamento | [conexões pré-configuradas](../SEED_CONNECTIONS.md), [armazenamento](../STORAGE.md), [lista de provedores](../DATABASE_PROVIDERS.md) |
| IA | [guia do agente](../AGENT_GUIDE.md), [o que sai da máquina](../AGENT_DATA_FLOW.md), [modelos locais](../llms/README.md), [MCP](../MCP.md) |
| Segurança | [controles de segurança](../SECURITY_CONTROLS.md), [como reportar uma vulnerabilidade](../../SECURITY.md) |
| Funcionamento interno | [arquitetura](../ARCHITECTURE.md), [API](../API_DOCS.md), [pacotes de provedores](https://github.com/libredb/libredb-studio-plugins) |

## Contribuir

Comece por [CONTRIBUTING.md](../../CONTRIBUTING.md) e por uma [issue para iniciantes](https://github.com/libredb/libredb-studio/labels/good%20first%20issue); cada uma diz como verificar que está concluída.
Toda mudança chega com seus testes, e todas as pessoas que já fizeram uma estão nomeadas em [CONTRIBUTORS.md](../../CONTRIBUTORS.md).
Perguntas e ideias são bem-vindas nas [Discussões](https://github.com/libredb/libredb-studio/discussions).

## Patrocinadores

O LibreDB Studio é gratuito, e [patrociná-lo](https://github.com/sponsors/libredb) paga a manutenção, as correções e novos provedores.

Docker, BrowserStack e Tailscale cobrem custos de operação do projeto por meio dos seus programas de código aberto, listados com suas descrições completas em [libredb.org/supporters](https://libredb.org/supporters/).
Um lugar aqui não pode ser comprado, e nenhum deles endossa o LibreDB Studio.

- [Docker](https://www.docker.com/community/open-source/): o programa Docker-Sponsored Open Source, que remove os limites de taxa de download para todos que baixam a imagem do Docker Hub.
- [BrowserStack](https://www.browserstack.com/open-source): navegadores e dispositivos reais para Safari, versões antigas do WebKit e layout mobile.
  Este projeto é testado com BrowserStack.
- [Tailscale](https://tailscale.com/opensource): a rede privada que os mantenedores usam para alcançar os hosts de teste de banco de dados sem expor suas portas.

## Licença

O LibreDB Studio é licenciado sob MIT ([LICENSE](../../LICENSE)); uma dependência, `elkjs`, está sob EPL-2.0 ([licenças de terceiros](../THIRD_PARTY_LICENSES.md)).

Apache, Apache Kafka, Kafka, Apache Cassandra, Cassandra, Apache Druid, Druid, Apache Doris, Doris, Apache Cloudberry, Cloudberry, Apache Spark, Spark and the Apache feather logo are either registered trademarks or trademarks of The Apache Software Foundation in the United States and/or other countries, and RabbitMQ is a trademark of Broadcom Inc.
O LibreDB Studio não tem afiliação com The Apache Software Foundation, Broadcom ou qualquer outro titular de um produto citado aqui, nem é endossado por eles.
Todos os outros nomes de produtos são marcas de seus respectivos titulares e são citados aqui apenas para dizer a quais sistemas o LibreDB Studio se conecta.

# LibreDB Studio

LibreDB Studio is an MIT-licensed, AI-assisted open source SQL IDE that connects to PostgreSQL, MySQL, SQL Server, Oracle, MongoDB, Redis, ClickHouse and many more database engines directly from the browser.

Use cases:

* Browser-based database management
  * Browse schemas and run queries across every engine the image bundles, listed at https://github.com/libredb/libredb-studio/blob/main/docs/DATABASE_PROVIDERS.md. Editing data follows the engine rather than the IDE: inline row editing and table creation are offered where the engine's provider declares them, and everywhere else the controls are reported as unsupported rather than offered and then failed.
* AI-assisted querying
  * An optional AI assistant (bring your own key: Gemini, OpenAI, or a local model) explains a query in plain English from the engine's own EXPLAIN plan, on every engine that returns one. It also runs a read-only investigation agent that never writes, on the engines whose provider grants it, under the read-only boundary documented for each engine. It stays off unless you configure a provider.
* Self-hosted data
  * Runs entirely on your own infrastructure, so no external database is required to operate the IDE itself. Installs from the Rancher Apps catalog with default values: first-run admin credentials are generated automatically and printed to the pod log.

# Publishing the LibreDB Studio Railway Template

A Railway **marketplace template** is built in the visual template editor, not
from a repo file. This is the exact checklist to create and publish it. The
values to enter are in [`template.json`](./template.json).

## 1. Open the template editor

- Go to your **Workspace → Templates** page: <https://railway.com/workspace/templates>
- Click **New Template**. This opens the template editor (a canvas, like a project).

## 2. Add the Studio service

- In the editor, click **+ New** (top-right), or open the command palette
  (`⌘K` / `Ctrl+K`) → **+ New Service** → **Docker Image**.
- Image: `ghcr.io/libredb/libredb-studio:1.2.0` (pinned, never `:latest`).
- Rename the service to `libredb-studio`.

## 3. Variables

Fastest path: **Variables → Raw Editor → ENV**, paste the values below, **Update
Variables**, then add a **description** to each (the publish form asks for one).
The `${{ secret(...) }}` values are generated once, when the template is deployed.

### Pre-configured variables (defaults — entered for the deployer)

| Variable | Value | Description |
|----------|-------|-------------|
| `JWT_SECRET` | `${{ secret(48) }}` | Secret key used to sign login session tokens. Auto-generated — keep it. |
| `ADMIN_EMAIL` | `admin@libredb.org` | Login email for the ADMIN account (full access incl. maintenance tools). |
| `ADMIN_PASSWORD` | `${{ secret(16) }}` | Password for the admin account. Auto-generated; find it in Variables after deploy. It seeds the account once, while the server store is still empty; changing it later takes effect only once `ADMIN_PASSWORD_RESET=true` is set with the new value already in place, see the README. |
| `USER_EMAIL` | `user@libredb.org` | Login email for the standard, query-only account. |
| `USER_PASSWORD` | `${{ secret(16) }}` | Password for the standard user. Auto-generated; find it in Variables after deploy. Seeds the account once, with no reset flag and no warning: change it under **Admin → Accounts** in Studio. |
| `NEXT_PUBLIC_AUTH_PROVIDER` | `local` | Auth mode: 'local' (email/password). Set 'oidc' for SSO (needs the OIDC_* optional vars). |
| `STORAGE_PROVIDER` | `sqlite` | Server-side storage for saved connections & settings: 'local' (browser only, no server persistence) \| 'sqlite' (file on the volume) \| 'libredb' (LibreDB file on the volume) \| 'postgres' (multi-node). Keep 'sqlite'. |
| `STORAGE_SQLITE_PATH` | `/app/data/libredb-storage.db` | SQLite file path on the mounted volume (/app/data). Keep the default. |
| `PORT` | `3000` | Port the app listens on. Must match the HTTP Proxy Port. Leave as 3000. |
| `RAILWAY_DEPLOYMENT_DRAINING_SECONDS` | `30` | Seconds Railway waits between SIGTERM and SIGKILL when it stops or replaces a deployment. Studio's shutdown takes up to 25 s, so keep 30. |

### Optional variables (add via "+ New Variable" and mark **Optional**)

> ⚠️ Mark each of these **Optional** in the editor. A non-optional variable left
> empty becomes a **required** field the deployer must fill, which breaks the
> one-click flow. Optional vars let people enable AI / SSO / Postgres only if they want.

| Variable | Example | Description |
|----------|---------|-------------|
| `LLM_PROVIDER` | `gemini` | Optional AI query assistance: gemini \| openai \| ollama \| custom. Omit to keep AI off. |
| `LLM_API_KEY` | `AIza… / sk-…` | API key for the chosen AI provider (Gemini/OpenAI). Not needed for a local Ollama. |
| `LLM_MODEL` | `gemini-2.5-flash` | AI model name; provider default used if empty (e.g. gpt-4o-mini, llama3.1). |
| `LLM_API_URL` | `http://host:11434/v1` | Base URL for ollama/custom AI providers only. Not needed for gemini/openai. |
| `LLM_MODEL_EFFORT` | `low` | Reasoning effort for the openai provider only: none \| minimal \| low \| medium \| high \| xhigh \| max. Which values a model takes is the model's own. Omit for the model's default. |
| `OIDC_ISSUER` | `https://tenant.auth0.com` | OIDC issuer URL for SSO. Required when NEXT_PUBLIC_AUTH_PROVIDER=oidc. |
| `OIDC_CLIENT_ID` | | OIDC application client ID (SSO). |
| `OIDC_CLIENT_SECRET` | | OIDC application client secret (SSO). |
| `OIDC_SCOPE` | `openid profile email` | OIDC scopes. Defaults to 'openid profile email' if empty. |
| `OIDC_ROLE_CLAIM` | `realm_access.roles` | Claim path holding user roles, used for admin mapping. |
| `OIDC_ADMIN_ROLES` | `admin` | Comma-separated role values mapped to admin. Defaults to 'admin'. |
| `STORAGE_POSTGRES_URL` | `postgresql://user:pass@host:5432/db` | PostgreSQL URL for multi-node storage. Also set STORAGE_PROVIDER=postgres. |

## 4. Settings (service)

- **Networking** — set **HTTP Proxy Port** to `3000` (enables public HTTP access).
- **Deploy** — set **Healthcheck Path** to `/api/db/health` (Restart Policy
  `On Failure` is a sensible default).
- **Volume** — NOT in the Settings panel. Close the settings modal, then on the
  editor **canvas right-click the `libredb-studio` service → Attach Volume**, and
  set the mount path to `/app/data`.

## 5. Create the template

- Click **Create Template**. Railway gives it an unlisted URL and a unique code
  (e.g. `ZweBXA`).

## 6. Smoke-test before publishing

- Deploy the unlisted template into a throwaway project.
- Open the public domain; confirm `/api/db/health` is green and the login page loads.
- Log in as `admin@libredb.org` with the generated `ADMIN_PASSWORD` (Variables tab).
- Add a saved connection, then **Redeploy** the service and confirm the
  connection is still there (SQLite volume persistence).

## 7. Publish

- Click **Publish** (or Workspace → Templates → **Publish** next to it).
- Fill the form: display name **LibreDB Studio**, a short description (≤75 chars,
  e.g. `Open-source web SQL IDE with AI — PostgreSQL, MySQL, Mongo, Redis & more`),
  tags from `template.json`, the logo (`libredb-studio.png`), category
  Database/Developer Tools.
- **Template Overview** (the long marketplace README field): paste the contents
  of [`TEMPLATE_OVERVIEW.md`](./TEMPLATE_OVERVIEW.md).
- Submit. The template is now in the marketplace and eligible for Railway's template kickback (revenue-share) program.

## 8. Wire up the Deploy button

- After publishing, the marketplace URL has the form
  `https://railway.com/deploy/<template-name>?referralCode=<code>` (the
  `referralCode` is how Railway attributes deploys/kickbacks to you).
- Put the **Deploy on Railway** button (image `https://railway.com/button.svg`)
  with that URL in:
  - root `README.md` (the `## ⚡ One-Click Deploy` section)
  - `deploy/railway/README.md`
- Current published link:
  `https://railway.com/deploy/libredb-studio?referralCode=libredb&utm_medium=integration&utm_source=template&utm_campaign=generic`

## Maintaining the template

On a new Studio release:

1. Bump the image tag in all three files that carry it:
   `deploy/railway/template.json`, `deploy/railway/README.md` and this file
   (its Image line in the setup steps). `distribution/channels.yaml` says these three must move
   together, and leaving this one out is how it last went stale.
2. In the template editor / published template, update the image tag and
   re-publish (Docker-image templates are **not** auto-updated by Railway).

# LibreDB Studio on Kubero

[Kubero](https://www.kubero.dev) is a self-hosted, open-source PaaS — a
"Heroku alternative for Kubernetes" — that deploys 12-factor apps onto a cluster
from a built-in template catalog.

LibreDB Studio is listed in the official
[Kubero template catalog](https://www.kubero.dev/templates)
(merged in [kubero-dev/kubero#754](https://github.com/kubero-dev/kubero/pull/754)).
The canonical template lives in the Kubero repo at
[`services/libredb-studio/app.yaml`](https://github.com/kubero-dev/kubero/blob/main/services/libredb-studio/app.yaml)
as a `KuberoApp` custom resource; this folder is a documentation mirror, not the
source of truth.

> Tracking issue: [libredb-studio#173](https://github.com/libredb/libredb-studio/issues/173)

## Install

From a running Kubero instance (see the
[Kubero install docs](https://docs.kubero.dev/docs/category/getting-started/)
to set one up):

1. **Open your Kubero dashboard** → create or pick a pipeline/app, then browse
   **Templates**.
2. **Search** for **LibreDB Studio**.
3. **Fill in the variables**, or leave them empty.
   Left empty, the first start generates `JWT_SECRET` and the admin password and prints the password to the app's log; set your own to choose them, with a `JWT_SECRET` of at least 32 characters.
   The user account exists only once you set `USER_PASSWORD`.
4. **Deploy.**

## What the template does

- Runs the prebuilt `ghcr.io/libredb/libredb-studio` image (pinned tag, never
  `:latest`) with the `docker` deployment strategy on container HTTP port `3000`.
- Persists saved connections & settings with **SQLite** (`STORAGE_PROVIDER=sqlite`)
  on a `5Gi` ReadWriteOnce volume mounted at `/app/data`, surviving restarts and
  redeploys — no external database required.
- Ships `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `USER_EMAIL`, `USER_PASSWORD` and `JWT_SECRET` variables.
  The passwords and `JWT_SECRET` are empty on purpose, so that the first start generates them ([Zero-config first run](../../docs/DISTRIBUTION.md#zero-config-first-run)).
- Sets `AUTH_COOKIE_SECURE=false`, because the app answers over plain HTTP until you put HTTPS in front of it; the session cookie travels in cleartext until then.

## First login

After deploy, open the app's public URL and log in:

- **Admin** (full access incl. maintenance tools): `admin@libredb.org` with your `ADMIN_PASSWORD`, or the generated one the first start printed to the app's log.
- **User** (query execution only): `user@libredb.org` + your `USER_PASSWORD`.

## Environment variables

See [`.env.example`](../../.env.example) for the full list.
The template exposes these:

| Variable | Notes |
|----------|-------|
| `JWT_SECRET` | generated on first start when empty; your own needs 32+ chars |
| `ADMIN_EMAIL` / `ADMIN_PASSWORD` | admin login; the password is generated when empty |
| `USER_EMAIL` / `USER_PASSWORD` | standard user login; no user account until the password is set |
| `STORAGE_PROVIDER` | `sqlite` (default here); `libredb` for a LibreDB file on the same volume; `postgres` for an external backend |

## Post-install options

Add these variables on the app to extend the deployment:

- **SSO / OIDC** — `NEXT_PUBLIC_AUTH_PROVIDER=oidc`, `OIDC_ISSUER`,
  `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET`, `OIDC_ROLE_CLAIM`, `OIDC_ADMIN_ROLES`.
- **PostgreSQL storage backend** (multi-node) — `STORAGE_PROVIDER=postgres`,
  `STORAGE_POSTGRES_URL=...`.
- **AI** — `LLM_PROVIDER` (`gemini` | `openai` | `ollama` | `custom`),
  `LLM_API_KEY`, `LLM_MODEL`, `LLM_API_URL`, and for `openai` only
  `LLM_MODEL_EFFORT` (`none` through `max`; unset keeps the model's default).
  `LLM_CONTEXT_WINDOW` sets how many tokens the agent may count on; unset uses
  what the model server states.
  From image 2.7.0 on, an administrator can set the model on **Admin, Settings** instead, without a restart; a variable set here wins and locks its field.

## Version bumps

The catalog template pins a specific image tag. On each release, bump the tag in
the Kubero repo's `services/libredb-studio/app.yaml` (same manual-bump caveat as
the Railway and CapRover Docker-image templates).

More details and docs: https://github.com/libredb/libredb-studio

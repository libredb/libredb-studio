# OpenID Connect sign-in

With `NEXT_PUBLIC_AUTH_PROVIDER=oidc`, Studio signs people in through an OpenID Connect identity provider, and the provider is then the only way in.
This guide covers turning it on, the providers it is known to work with, and running it.
Every variable, with its default, is in [`.env.example`](../.env.example).

The built-in OAuth server of an OpenShift cluster is not an OpenID Connect provider: use [OPENSHIFT.md](OPENSHIFT.md) and `NEXT_PUBLIC_AUTH_PROVIDER=openshift` for it.
A cluster that uses direct external OIDC authentication has no such server, so Studio signs in there with this mode against the cluster's identity provider, without Kubernetes discovery ([OPENSHIFT.md](OPENSHIFT.md#supported-versions)).

## Contents

- [Quick start](#quick-start)
- [Try it locally with Keycloak](#try-it-locally-with-keycloak)
- [Providers](#providers)
- [Rancher](#rancher)
- [Configuration](#configuration)
- [Roles](#roles)
- [Session Identity](#session-identity)
- [Governance mode](#governance-mode)
- [Bearer access tokens for native clients](#bearer-access-tokens-for-native-clients)
- [How sign-in works](#how-sign-in-works)
- [Troubleshooting](#troubleshooting)
- [Switching between sign-in modes](#switching-between-sign-in-modes)

## Quick start

1. Register Studio as a confidential client (a "web application") at the provider, with these addresses:

   | Setting | Value |
   |---------|-------|
   | Redirect (callback) URI | `https://studio.example.com/api/auth/oidc/callback` |
   | Post-logout redirect URI | `https://studio.example.com/login` |
   | Web origin, where asked | `https://studio.example.com` |

   Under a base path, see [Authentication and editor assets](REVERSE_PROXY.md#authentication-and-editor-assets).
   Studio sends the client secret in the body of the token request (`client_secret_post`), so choose that method where the provider asks for one.

2. Set the four required variables and start Studio:

   ```env
   NEXT_PUBLIC_AUTH_PROVIDER=oidc
   OIDC_ISSUER=https://idp.example.com/realms/example
   OIDC_CLIENT_ID=libredb-studio
   OIDC_CLIENT_SECRET=<client secret>
   ```

3. Open `/login` and click **Login with SSO**.

`OIDC_ISSUER` must be an `https://` URL that serves `/.well-known/openid-configuration`.
`JWT_SECRET` must be set, at least 32 characters, because it signs both the session and the sign-in state; a zero-config start generates one.
Behind a reverse proxy that rewrites the host, set `OIDC_PUBLIC_URL` to the address the browser uses ([REVERSE_PROXY.md](REVERSE_PROXY.md)).

With a server store ([STORAGE.md](STORAGE.md)) each person gets a private workspace for connections, saved queries and settings, keyed by their identity at the provider.

## Try it locally with Keycloak

The demo stack runs Studio, a preconfigured Keycloak and a TLS proxy from one file, with no checkout and no `.env`:

```bash
curl -fsSLO https://raw.githubusercontent.com/libredb/libredb-studio/main/docker-compose.oidc-demo.yml
docker compose -f docker-compose.oidc-demo.yml up
```

Then open **https://demo.127.0.0.1.nip.io:8443**.

It needs Docker Compose v2.23.1 or newer, network access to pull three images, and a resolver that answers `demo.127.0.0.1.nip.io` with `127.0.0.1` (public [nip.io](https://nip.io) wildcard DNS).
Check the last one with `getent hosts demo.127.0.0.1.nip.io` on Linux or `dscacheutil -q host -a name demo.127.0.0.1.nip.io` on macOS; a network that filters wildcard DNS names prints nothing, and the browser cannot reach the stack.

The proxy serves a self-signed certificate from Caddy's local CA, so the browser warns once; every page, Keycloak included, is on that one origin.
The certificate lives 12 hours, so a stack left running longer warns once more after it renews.

1. Click **Login with SSO** and sign in as `admin` / `admin`: you land on the admin dashboard.
2. Click **Logout** and confirm Keycloak's **Do you want to log out?**: you are back on the login page.
3. Sign in as `user` / `user`: you land on the editor, and `/admin` sends you back to `/`.

Keycloak asks for a password on step 3 either way, because Studio sends `prompt=login` by default; what shows the logout worked is that step 2 ends on the login page.
The role comes from the realm role through `OIDC_ROLE_CLAIM=realm_access.roles`, as in [Keycloak](#keycloak) below.

This is not a production setup: Keycloak runs `start-dev` with an embedded store, the certificate is self-signed, and the secrets are in the file.
`docker compose -f docker-compose.oidc-demo.yml down -v` removes the stack and its volumes.

## Providers

Studio uses no provider-specific SDK: any provider that implements OpenID Connect discovery and the authorization code flow works with the [Quick start](#quick-start) values.
What differs is where the provider puts roles, set with `OIDC_ROLE_CLAIM` and `OIDC_ADMIN_ROLES` ([Roles](#roles)), and how it ends a session ([Logout](#logout)).
Register the callback and post-logout addresses of the quick start in each.

### Auth0

Create a Regular Web Application; the issuer is `https://<tenant>.auth0.com`.
For roles, add a Post Login Action that writes them to the ID token, and to the access token for the [bearer channel](#bearer-access-tokens-for-native-clients):

```javascript
exports.onExecutePostLogin = async (event, api) => {
  const roles = event.authorization?.roles || [];
  api.idToken.setCustomClaim("https://libredb.org/roles", roles);
  api.accessToken.setCustomClaim("https://libredb.org/roles", roles);
};
```

```env
OIDC_ROLE_CLAIM=https://libredb.org/roles
OIDC_ADMIN_ROLES=admin
```

A top-level claim named exactly `OIDC_ROLE_CLAIM` is read whole, so the dots of a namespaced claim are not a path.

### Keycloak

Create an OpenID Connect client with client authentication on; the issuer is `https://keycloak.example.com/realms/<realm>`.
Realm roles reach the ID token only after **Client scopes → roles → Mappers → realm roles → Add to ID token** is turned on and saved (measured on Keycloak 26.4):

```env
OIDC_ROLE_CLAIM=realm_access.roles
OIDC_ADMIN_ROLES=admin
```

For client roles in a flat claim, as [Requiring a role](#requiring-a-role) and [governance](#governance-mode) use, see the steps there.

### Okta

Create an OIDC Web Application; the issuer is `https://<org>.okta.com`.
Put the user's groups in the `groups` claim:

```env
OIDC_ROLE_CLAIM=groups
OIDC_ADMIN_ROLES=LibreDB-Admin
```

### Microsoft Entra ID

Register an application with a Web redirect URI and create a client secret; the issuer is `https://login.microsoftonline.com/<tenant id>/v2.0`.
Define app roles and read the `roles` claim:

```env
OIDC_ROLE_CLAIM=roles
OIDC_ADMIN_ROLES=Admin
```

Entra ID sends no `email_verified`, which matters for [Session Identity](#session-identity) and for `OIDC_ALLOWED_EMAIL_DOMAINS`.

### Zitadel

Create a project and a Web application; the issuer is `https://<instance>.zitadel.cloud`.
Roles come only when the scope asks for them, as an object whose keys are the role names:

```env
OIDC_SCOPE=openid profile email urn:zitadel:iam:org:project:roles
OIDC_ROLE_CLAIM=urn:zitadel:iam:org:project:roles
OIDC_ADMIN_ROLES=admin
```

A role claim that names `zitadel` is also what selects Zitadel's end-session endpoint at [logout](#logout).

### Google

Create an OAuth client ID of type Web application; the issuer is `https://accounts.google.com`.
Google sends no role claim, so every account is a `user` unless another claim is configured.
To admit only one Workspace domain, set `OIDC_ALLOWED_EMAIL_DOMAINS`, which reads Google's `hd` claim.
Google advertises no end-session endpoint and issues opaque access tokens, so logout ends Studio's session only and the bearer channel cannot use it.

## Rancher

Rancher Manager's OIDC provider can sign people in to Studio with their Rancher identity.
No Studio code is specific to Rancher: it is the ordinary OIDC mode with the values below, which follow Rancher's provider on the 2.14 and 2.15 lines; `tests/api/auth/oidc-rancher.test.ts` runs Studio's routes against a provider of that shape.

1. **Turn on the provider.** As a Rancher administrator: **Global Settings → Feature Flags → `oidc-provider` → Activate**.
   It is on by default only on Rancher Prime, and changing it restarts Rancher.

2. **Create an `OIDCClient`** on Rancher's local cluster, as an administrator or a user with the global role "Manage OIDC Clients":

   ```yaml
   apiVersion: management.cattle.io/v3
   kind: OIDCClient
   metadata:
     name: libredb-studio
   spec:
     description: LibreDB Studio
     redirectURIs:
       - https://studio.example.com/api/auth/oidc/callback
     tokenExpirationSeconds: 300
     refreshTokenExpirationSeconds: 300
     scopes: [openid, profile, groups]
   ```

   Both lifetimes are required on 2.14, which has no defaults for them.
   Studio never asks for `offline_access`, so no refresh token is issued.
   Rancher writes the client id to `.status.clientID` and the secret, under `client-secret-1`, to a Secret named after the client id in `cattle-oidc-client-secrets`; reading it takes a Rancher administrator:

   ```bash
   CLIENT_ID=$(kubectl get oidcclient libredb-studio -o jsonpath='{.status.clientID}')
   kubectl -n cattle-oidc-client-secrets get secret "$CLIENT_ID" -o jsonpath='{.data.client-secret-1}' | base64 -d
   ```

   With the chart, put the two values as `oidc-client-id` and `oidc-client-secret` in a Secret of their own and name it in `secrets.oidcExistingSecret`.
   To rotate the secret without a failed sign-in, add a second one, move Studio to it, then remove the first:

   ```bash
   kubectl annotate oidcclient libredb-studio cattle.io/oidc-client-secret-create=true
   # read client-secret-2 as above, roll Studio out with it, then:
   kubectl annotate oidcclient libredb-studio cattle.io/oidc-client-secret-remove=client-secret-1
   ```

   The annotation `cattle.io/oidc-client-secret-regenerate` replaces the secret in place instead, so every sign-in fails until Studio restarts with the new value.

3. **Configure Studio:**

   ```env
   NEXT_PUBLIC_AUTH_PROVIDER=oidc
   OIDC_ISSUER=https://rancher.example.com/oidc
   OIDC_CLIENT_ID=client-xxxxxxxxxx
   OIDC_CLIENT_SECRET=<client-secret-1>
   OIDC_SCOPE=openid profile groups
   OIDC_PROMPT=omit
   OIDC_AUTO_REDIRECT=true
   AUTH_SESSION_TTL_SECONDS=900
   ```

   - `OIDC_ISSUER` is Rancher's `server-url` followed by `/oidc`.
   - `OIDC_SCOPE` must be set: the default asks for `email`, which Rancher refuses with `invalid_scope`, and sign-in ends on "Authentication failed".
     Request only scopes the client's `spec.scopes` lists.
   - `OIDC_PROMPT=omit` and `OIDC_AUTO_REDIRECT=true` make the visit a single sign-on; Rancher ignores `prompt` anyway.
   - `AUTH_SESSION_TTL_SECONDS=900` keeps a Studio session short, because signing out of Rancher does not end it.
   - When Rancher's certificate comes from a private CA, give Studio that CA through `NODE_EXTRA_CA_CERTS` (the chart README's "Trusting a private CA"); Rancher serves it at `https://rancher.example.com/cacerts`.
     Never set `NODE_TLS_REJECT_UNAUTHORIZED=0`: the TLS check on the token endpoint is what vouches for the ID token.

   | Rancher line | `OIDC_SCOPE` | `groups` claim |
   |--------------|--------------|----------------|
   | 2.15 | `openid profile groups`, with `groups` in the client's `spec.scopes` | Sent only for the `groups` scope |
   | 2.14 | `openid profile groups`, with `groups` in the client's `spec.scopes` (measured on 2.14.3); `openid profile` also signs in | Sent without being asked for |

   A user with no group principals, which includes every Rancher local user, gets no `groups` claim and signs in as a `user`.

4. **Identity.** Rancher's ID token has `sub` (the Rancher user id, such as `u-abc12`), `name`, `groups` and `auth_provider`, and no `email` or `preferred_username`.
   Studio's username is therefore the Rancher user id.

5. **Roles (optional).** `groups` holds the user's group principals as Rancher names them, such as `github_team://1234` or `keycloakoidc_group://dbas`:

   ```env
   OIDC_ROLE_CLAIM=groups
   OIDC_ADMIN_ROLES=keycloakoidc_group://libredb-admins
   ```

   A Studio admin holds every connection, so name a group only the right people can join; the default `admin` would make any principal named `admin` an administrator.

6. **Logout.** Rancher advertises no `end_session_endpoint`, so logout ends Studio's session only, and the next visit with a live Rancher session signs in again without a form.

7. **Kubernetes access review (optional).** When Studio runs in the cluster whose databases it opens, `KUBERNETES_ACCESS_REVIEW=on` lets the cluster's RBAC decide, per person, which discovered database they may open and who is a Studio admin.
   Each review asks as the Rancher user id with the `groups` principals, the identity Rancher impersonates the user with on that cluster.
   Only a member of the cluster signs in (anyone else ends on `oidc_no_role`), and a Studio admin is whoever may `update` Studio's own Deployment.
   With the review on, leave `OIDC_ROLE_CLAIM`, `ADMIN_PASSWORD` and `USER_PASSWORD` unset and set `AUTH_SESSION_TTL_SECONDS` to 900 or less, or Studio refuses to start.
   Setup and boot checks: [Kubernetes access review](SEED_CONNECTIONS.md#kubernetes-access-review).

Rancher's access token names the user's Rancher token and carries their full Rancher power.
Studio keeps only the ID token from the callback: neither the access token nor a refresh token reaches a cookie, a storage write or a log line.
Keep `tokenExpirationSeconds` short all the same.

## Configuration

Every `OIDC_*` variable, with its default and an example, is in [`.env.example`](../.env.example), under "OIDC Configuration".
The chart's typed values for them are in the [chart README](../charts/libredb-studio/README.md).
What follows is the behaviour behind the ones that need more than a line.

A configuration Studio can judge up front (a missing required variable, a non-`https` issuer, an unknown `OIDC_PROMPT`, `OIDC_USER_ROLES` or `OIDC_ROLE_PREFIX` without `OIDC_ROLE_CLAIM`) fails sign-in with `oidc_config`.
`AUTH_SESSION_TTL_SECONDS`, `OIDC_ALLOWED_EMAIL_DOMAINS` and `OIDC_BEARER_AUDIENCE` with an invalid value stop the server at boot.

### Single sign-on with OIDC_PROMPT

By default Studio sends `prompt=login`, so the provider asks for credentials on every sign-in.
`OIDC_PROMPT=omit` sends no `prompt`, so a user with a live provider session is signed straight back in: single sign-on across the applications of one provider.
The steps on Admin, Settings that need a recent sign-in are then open without a password too, for as long as that provider session lives.
`consent` and `select_account` are passed through.
`none` is refused, because the provider answers it with `login_required` whenever there is no session.

### Automatic redirect to the provider

With `OIDC_AUTO_REDIRECT=true`, a signed-out `GET /login` goes straight to the provider instead of showing the **Login with SSO** button.
A safe `next` on the login address is carried along, so a deep link still opens its page after sign-in.
Every failure lands on `/login?error=<code>`, which always renders the page, so a failing provider cannot loop.
After logout the provider returns to `/login`, which then starts a new sign-in.

### Allowed email domains

`OIDC_ALLOWED_EMAIL_DOMAINS` admits only accounts whose token speaks for a listed domain: Google's `hd` claim when the issuer is Google's, else the domain of an email the provider marks verified.
A Google account without `hd`, such as a consumer account, is refused: its email is not read.
A provider that sends no `email_verified`, Entra ID among them, therefore admits nobody through the list.
A subdomain needs its own entry.
Any other account gets no session and ends on `oidc_domain_not_allowed`.

### Session lifetime

`AUTH_SESSION_TTL_SECONDS` (300 to 86400, default 86400) sets both the session token's expiry and the cookie's lifetime.
A session keeps the role it was issued with, so a role removed at the provider keeps working until the session expires.
With silent single sign-on (`OIDC_PROMPT=omit` and `OIDC_AUTO_REDIRECT=true`) a short lifetime costs nothing: an expired session renews itself at the provider and picks up the current role.

### Logout

Logout clears Studio's session, then sends the browser to the provider's end-session endpoint with `/login` as the return address:

| Provider | End-session request |
|----------|---------------------|
| Auth0 (issuer host `*.auth0.com`) | `/v2/logout` with `returnTo` |
| Zitadel (`OIDC_ROLE_CLAIM` contains `zitadel`) | `/oidc/v1/end_session` with `post_logout_redirect_uri` |
| Any other | The `end_session_endpoint` of the discovery document, with `post_logout_redirect_uri` |
| A provider that advertises none (Google, Rancher) | None: Studio's session ends, the provider's stays, and the server log notes it |

The return address must be registered at the provider, or it refuses the redirect.

### Logout with id_token_hint

Without a hint some providers, Keycloak among them, ask the user to confirm the logout.
With `OIDC_LOGOUT_HINT=true`, the callback keeps the raw ID token in the `httpOnly` cookie `oidc-logout-hint` (`__Host-oidc-logout-hint` on HTTPS), and logout adds it to the end-session request as `id_token_hint`.

- Over plain HTTP the cookie is scoped to `<BASE_PATH>/api/auth/logout`; with the Secure flag its `__Host-` name puts it at `Path=/`.
- A token over 3800 bytes is not kept, and logout proceeds without a hint.
- Logout sends the hint only when its `sub` is the session's subject, and deletes the cookie either way.
- Auth0's `/v2/logout` takes no hint.

Providers differ on a hint for a session that has already ended, so turn the flag on only after verifying logout with it against your provider.

Storage settings are in [STORAGE.md](STORAGE.md); `STORAGE_LEGACY_OWNER_PROOF` concerns OIDC users whose rows an earlier release filed ([Rows filed under an earlier key](STORAGE.md#rows-filed-under-an-earlier-key)).

## Roles

Studio has two application roles, `admin` and `user`.
`OIDC_ROLE_CLAIM` names the claim that holds the provider's roles, and an account whose claim holds a value of `OIDC_ADMIN_ROLES` is an `admin`:

- A top-level claim named exactly `OIDC_ROLE_CLAIM` is read whole; otherwise dots are a path into nested objects (`realm_access.roles`).
- An array claim is its elements, an object claim (Zitadel) its keys, and anything else its string value.
- Values are compared case-insensitively, and `admin` wins when the claim holds both roles.
- With no claim configured, or no match, the account is a `user`, unless `OIDC_USER_ROLES` is set.

| `OIDC_ROLE_CLAIM` | Claim in the ID token | Role |
|-------------------|-----------------------|------|
| `role` | `{ "role": "admin" }` | `admin` |
| `roles` | `{ "roles": ["viewer", "admin"] }` | `admin` |
| `realm_access.roles` | `{ "realm_access": { "roles": ["admin"] } }` | `admin` |
| `urn:zitadel:iam:org:project:roles` | `{ "urn:zitadel:iam:org:project:roles": { "admin": { "1234": "acme.zitadel.cloud" } } }` | `admin` |
| `roles` | `{ "roles": ["viewer", "editor"] }` | `user` |

### Requiring a role

By default every account the provider signs in is at least a `user`.
With `OIDC_USER_ROLES` set, the claim must hold a value of `OIDC_ADMIN_ROLES` or of `OIDC_USER_ROLES`; any other account gets no session, ends on `/login?error=oidc_no_role`, and the audit trail records `login_failure` with reason `oidc_no_role` naming the account.

With Keycloak, client roles `admin` and `user` reach the ID token as a flat claim through a **User Client Role** mapper that names the client holding the roles, with **Token Claim Name** `libredb_roles`, and **Multivalued** and **Add to ID token** on:

```env
OIDC_ROLE_CLAIM=libredb_roles
OIDC_ADMIN_ROLES=admin
OIDC_USER_ROLES=user
```

| `libredb_roles` | Result |
|-----------------|--------|
| `["admin"]` or `["user", "admin"]` | `admin` |
| `["user"]` | `user` |
| `["viewer"]`, `[]`, or no claim | Refused with `oidc_no_role` |

### Custom seed roles with OIDC_ROLE_PREFIX

`OIDC_ROLE_PREFIX` (for example `team:`) turns role-claim values that start with it (case-sensitive) into team roles on the session, which gate [seed connections](SEED_CONNECTIONS.md) that list them in `roles`.

- `*`, `admin` and `user` in any case are reserved and never become team roles.
- An account may carry at most 20 of them, each at most 64 bytes; more, or a longer one, refuses the sign-in with `oidc_role_overflow`.
- They are fixed for the session's lifetime, and for any MCP token created from it, so a changed group membership takes effect at the next sign-in.
- `/api/connections/managed` shows a caller only the roles they hold.

## Session Identity

An OIDC session carries the provider's identifiers for the user as two private claims of the `auth-token` session JWT:

| Claim | Value |
|-------|-------|
| `idpSubject` | The ID token's `sub`, the provider's stable id for the user |
| `idpIssuer` | The ID token's `iss`, which equals `OIDC_ISSUER` once both are compared as URLs (a bare-host issuer such as Auth0's ends in a slash `OIDC_ISSUER` may leave out) |

The subject at its issuer is the owner of everything the server keeps per user: saved work on a server store ([STORAGE.md](STORAGE.md#oidc-users)), request budgets, an open transaction, agent runs and their history, run confirmations, and the browser copy.
Two people with the same display name share none of it, and a person keeps it when their name changes.
A session from another issuer than `OIDC_ISSUER` gets no saved work.

`username` is for display and the audit trail, and is the first of:

1. the `email`, unless the provider marks it unverified (`email_verified` is `false` or `"false"`);
2. a `preferred_username` that is not email-shaped;
3. the `sub`.

An unverified email and an email-shaped `preferred_username` are passed over because a provider may let a user set either freely.
A provider that sends no `email_verified`, such as Entra ID, marks nothing, so its email is taken.
Keycloak marks the email of an account created without verification unverified, so such a user is named by `preferred_username`.

An ID token without a string `sub` or `iss`, or with an empty `sub`, signs no one in (`oidc_no_claims`).
`GET /api/auth/me` returns the session, `idpSubject` and `idpIssuer` included.

In `oidc` mode the identity provider is the only sign-in:

- `POST /api/auth/login` answers 403, `Password sign-in is disabled: this server signs in through the identity provider only`, before it reads the body, and the audit trail records `login_failure` with reason `password_login_disabled`; each refusal spends the sign-in rate limit.
- `ADMIN_PASSWORD` and `USER_PASSWORD` are not needed and not read, except that [governance mode](#governance-mode) and the Kubernetes access review refuse to start with either.
- A session cookie without an `idpSubject`, such as one from local mode, reads as signed out and is cleared.
- With a server store and no governance, so does a session without the `ownerRule` claim the callback adds after it offers for the rows an earlier release filed ([Rows filed under an earlier key](STORAGE.md#rows-filed-under-an-earlier-key)), so every user of an upgraded 2.3.0 or earlier signs in once more.
- An MCP token names its owner's `idpSubject` and `idpIssuer`; one without them answers 401, and its owner creates another on the MCP settings screen.

To get in while the provider is down, set `NEXT_PUBLIC_AUTH_PROVIDER=local` with `ADMIN_PASSWORD` and restart.

## Governance mode

With `GOVERNANCE_SOURCE=postgres` a control plane decides which databases each person may open, and the provider's `sub` joins a session to that person's grants.
The session rules, the revocation of sessions and what the identity provider needs are in [GOVERNANCE.md, Sign-in](GOVERNANCE.md#sign-in).
The parts an operator sets up on the provider side:

- `OIDC_ISSUER` is the issuer the provider writes in its tokens; for Entra ID the tenant's own `https://login.microsoftonline.com/<tenant id>/v2.0`, never `common` or `organizations`.
- The roles `admin` and `user` in a flat ID-token claim, with `OIDC_ADMIN_ROLES=admin` and `OIDC_USER_ROLES=user`.
- No pairwise subject mapper on Studio's client or the control plane's: both must see the same `sub`.
- `OIDC_PROMPT=omit` and `OIDC_AUTO_REDIRECT=true` for single sign-on with the control plane.

A Keycloak realm set up this way:

1. A client `libredb` that only holds the client roles `admin` and `user`, with every flow disabled.
2. A client scope `libredb-roles` with one User Client Role mapper: client `libredb`, token claim name `libredb_roles`, multivalued, claim JSON type String, Add to ID token on.
   Give the scope the role scope mappings `libredb` `admin` and `libredb` `user`, so the claim is written even with Full Scope Allowed off.
3. Studio's client: client authentication on, standard flow only, PKCE method S256, and `libredb-roles` among its default client scopes.
4. Each user holds the `libredb` client role `admin` or `user`, directly or through a group.

```env
OIDC_ROLE_CLAIM=libredb_roles
OIDC_ADMIN_ROLES=admin
OIDC_USER_ROLES=user
```

## Bearer access tokens for native clients

A native client, such as a mobile app, signs in to the identity provider itself as a public client (authorization code with PKCE), refreshes its own tokens, and calls Studio's API with `Authorization: Bearer <access token>`.
Studio accepts that token as a session when `OIDC_BEARER_AUDIENCE` is set; unset, it ignores the header outside `/api/mcp`.

```env
NEXT_PUBLIC_AUTH_PROVIDER=oidc
OIDC_BEARER_AUDIENCE=libredb-studio-api
OIDC_BEARER_CLIENT_IDS=libredb-mobile
```

Studio accepts an access token only when all of these hold:

- It is a JWT signed with an asymmetric key (RS, PS, ES or EdDSA) from the `jwks_uri` of `OIDC_ISSUER`'s discovery document; `none` and HS algorithms are refused.
- Its `iss` equals `OIDC_ISSUER` (compared as URLs, one trailing slash ignored) and its `aud` contains `OIDC_BEARER_AUDIENCE`.
- Its `exp` and `nbf` hold with 30 seconds of tolerance, and it has an `iat`.
- It is not an ID token: its `aud` does not contain `OIDC_CLIENT_ID`, it has no `nonce`, `at_hash` or `c_hash`, Keycloak's `typ` claim is not `ID`, and its `typ` header is absent, `JWT` or `at+jwt`.
  So `OIDC_BEARER_AUDIENCE` equal to `OIDC_CLIENT_ID` is refused at boot.
- With `OIDC_BEARER_CLIENT_IDS` set, its `azp`, else its `client_id`, is one of them.
- It has a non-empty `sub` and a username by the rule of [Session Identity](#session-identity), with no fallback to `sub`, so the provider must put the email or `preferred_username` in the access token too.
- `OIDC_ROLE_CLAIM`, `OIDC_ADMIN_ROLES` and `OIDC_USER_ROLES` map a role from the access token as at sign-in.
  With `OIDC_USER_ROLES` unset any holder of a token for the audience is at least a `user`, so set `OIDC_BEARER_CLIENT_IDS`, `OIDC_USER_ROLES`, or both.

Opaque access tokens and token introspection are not supported, so Google cannot be used.

How Studio answers:

| Case | Answer |
|------|--------|
| Token refused | `401` `{"error":"Invalid access token","code":"AUTH_REQUIRED"}` with `WWW-Authenticate: Bearer error="invalid_token"`, never a redirect |
| Token valid, account refused | `403` with `BEARER_NO_ROLE`, `BEARER_NO_IDENTITY` or `BEARER_DOMAIN_NOT_ALLOWED`; a fresh token is refused the same way, so a client shows it instead of refreshing |
| Provider's discovery or key set unreadable | `503` `IDENTITY_PROVIDER_UNAVAILABLE`, so a client keeps its token and retries |
| `GET /api/auth/me` | The session, with `idpSubject`, `idpIssuer`, the token's `iat` and `exp`, and `channel: "bearer"` |
| `POST /api/auth/logout` | `{"success":true}` with no `redirectUrl` and no cookie; the client ends the provider session itself |

- A Bearer header decides alone on an API path that needs a session, even beside a valid cookie; any other scheme, such as forwarded `Basic` credentials, is ignored.
- `GET /api/auth/me`, `POST /api/auth/logout` and `POST /api/db/health` read the header the same way; the other `/api/auth/` routes never do.
- A `POST` without an `Origin` header passes the cross-site check only with `Content-Type: application/json`, so send it on every `POST`.
- No page takes a bearer and no CORS header is added: the channel is for native clients, not another web origin.
- `GET /api/connections/managed` never sends a bearer session a connection's credentials, and `POST /api/mcp/token` refuses one with 403.
- A refusal is audited as `permission_denied` with reason `bearer_token_invalid`, `bearer_no_role`, `bearer_no_identity` or `bearer_domain_not_allowed`; a bearer request writes no `login_success`.
- Under [governance](#governance-mode) the token's `sub`, `iss` and `iat` go through the same rule as a session cookie's, so a revocation ends the access tokens issued before it.
  A provider that issues pairwise subjects per client, such as Entra ID, gives the native client a different `sub` than the web sign-in.
- Behind a reverse proxy that injects its own `Authorization: Bearer` header, strip that header at the proxy.

With Keycloak:

1. A public client for the app, such as `libredb-mobile`: client authentication off, standard flow only, PKCE method S256, and the app's redirect URI.
2. An Audience mapper on that client's dedicated scope with Included Custom Audience `libredb-studio-api` and Add to access token on.
3. Realm roles are in the access token at `realm_access.roles` by default; under governance turn on Add to access token on the `libredb_roles` mapper too.

## How sign-in works

- Studio uses the authorization code flow with PKCE (S256), a `state` and a `nonce`, through `openid-client`; the provider's discovery document is cached for five minutes per process.
- Between the login route and the callback, the PKCE verifier, `state`, `nonce` and return page travel in the `oidc-state` cookie: `httpOnly`, `SameSite=Lax`, five minutes, signed with a key derived from `JWT_SECRET`.
- The callback checks the ID token, maps the role and sets the same `auth-token` session cookie a password sign-in sets, so the rest of Studio works the same in every mode; the provider's access and refresh tokens are not kept.
- On HTTPS the cookies are `__Host-oidc-state`, `__Host-auth-token` and `__Host-oidc-logout-hint` at `Path=/`; `AUTH_COOKIE_SECURE` decides the flag where the browser reaches Studio over plain HTTP.
- When a session ends mid-use, the tab goes to `/login?next=<page>`, and the sign-in lands back on that page; only an app-relative path of at most 1024 bytes is kept.
- The login page shows a fixed sentence per error code and never the provider's own error text; the server log line `OIDC login error` or `OIDC callback error` carries it.

## Troubleshooting

A failed sign-in lands on `/login?error=<code>`, and the audit trail records `login_failure` with the same code as its reason.
A callback URL the provider does not have registered stops on the provider's own error page and never comes back to Studio.

| Code | Login page starts with | Cause |
|------|-----------------|-------|
| `oidc_config` | Single sign-on is not configured correctly on this server. | A required variable is missing, the issuer is not `https://`, `OIDC_PROMPT` is unknown, `OIDC_USER_ROLES` or `OIDC_ROLE_PREFIX` lacks `OIDC_ROLE_CLAIM`, `OIDC_PUBLIC_URL` is not an `http(s)` URL whose path is the base path or carries credentials, a query or a fragment, or `JWT_SECRET` is missing or short; under governance also an ID token with an empty `sub` or another issuer. Fix the environment; retrying cannot help. |
| `oidc_discovery` | The identity provider could not be reached. | Discovery at `OIDC_ISSUER` failed: the host does not resolve, TLS verification failed, or the answer is not JSON or names another issuer. |
| `oidc_state_missing` | Authentication failed. | The state cookie expired (over five minutes) or the browser dropped it, as over plain HTTP with a Secure cookie (see `AUTH_COOKIE_SECURE`). |
| `oidc_state_invalid` | Authentication failed. | The state cookie did not verify, as after a `JWT_SECRET` change. |
| `oidc_no_claims` | Authentication failed. | The ID token lacks a string `sub` or `iss`, or `sub` is empty. |
| `oidc_no_role` | Your account has no role that allows access to LibreDB Studio. | `OIDC_USER_ROLES` is set and the claim holds neither role; or the Kubernetes access review refused the subject. |
| `oidc_domain_not_allowed` | Your account's email domain is not allowed to sign in to this server. | `OIDC_ALLOWED_EMAIL_DOMAINS` does not list the token's domain, or the token names none. |
| `oidc_role_overflow` | Your account has too many roles or a role name is too long. | Over 20 prefixed roles, or one over 64 bytes. |
| `oidc_session_revoked` | An administrator has ended your sessions. | Governance only: a revocation for the subject is at or after the current second. |
| `oidc_groups_refused` | Your account's groups cannot be used for this server's access checks. | Kubernetes access review only: the `groups` claim is not a list of names, or holds too many, too long or reserved ones. |
| `oidc_groups_lost` | This server could not keep your sign-in for its access checks. | Kubernetes access review only: the session's groups record went missing again right after the sign-in that wrote it. |
| `oidc_failed` | Authentication failed. | Anything else after the provider answered: a `state` that differs from the cookie's, a wrong or expired client secret, an error from the provider, or a network failure at the token exchange. |

### Plain-http issuer

Not supported: `openid-client` refuses it, `localhost` included, so Studio reports a non-`https://` issuer as `oidc_config`.
To test against a local provider, give it TLS (for Keycloak, `start-dev --https-certificate-file=... --https-certificate-key-file=...`), point `OIDC_ISSUER` at `https://localhost:8443/realms/<realm>`, and start Studio with `NODE_EXTRA_CA_CERTS=/path/to/ca.pem`.

### Role is always "user"

- For Keycloak realm roles, check that **Add to ID token** is on for the realm-roles mapper.
- Check that `OIDC_ROLE_CLAIM` names the claim as it is in the ID token, with dots for nesting (`realm_access.roles`).
- Check that `OIDC_ADMIN_ROLES` holds the value the claim carries (case does not matter).
- Read the token in your provider's token debugger to see what it actually sends.

### Signed in again without a form

That is single sign-on with `OIDC_PROMPT=omit`; the default `login` makes the provider ask every time.

### Logout does not end the provider session

- Register `https://<studio>/login` as a post-logout redirect URI at the provider.
- A provider that advertises no `end_session_endpoint` (Google, Rancher) keeps its session by design ([Logout](#logout)).
- A provider that requires `id_token_hint` needs `OIDC_LOGOUT_HINT=true`.

## Switching between sign-in modes

`NEXT_PUBLIC_AUTH_PROVIDER` is `local` (email and password), `oidc` or `openshift` ([OPENSHIFT.md](OPENSHIFT.md)); any other value stops the server at boot.
`local` and `oidc` use the same session cookie, but a local session reads as signed out in `oidc` mode, and an `openshift` session reads as signed out in the other modes and the reverse, so a switch to `oidc`, or to or from `openshift`, signs everyone out once.
A switch from `oidc` to `local` with `STORAGE_PROVIDER=local` does not: an `oidc` session stays signed in, with its role, until it expires ([Session lifetime](#session-lifetime)), unless `JWT_SECRET` changes, which ends every session.

# Login Page

The login page uses a responsive split-panel layout that adapts between the OIDC (SSO), OpenShift and local (email/password) authentication modes.

---

## Architecture

```
src/app/login/
├── page.tsx           # Server component: reads NEXT_PUBLIC_AUTH_PROVIDER and the passkey offer
└── login-form.tsx     # Client component - all UI and auth logic

src/lib/passkey/
├── config.ts          # passkeySignInOffer(): { origin } when passkeys are ready, else null
└── client.ts          # passkeysUsableHere(), signInWithPasskey()
```

**`page.tsx`** is a server component with `export const dynamic = 'force-dynamic'` to ensure the auth provider env var is read at runtime (critical for Docker deployments where the env var is not available during build).

**`login-form.tsx`** receives `authProvider` as a prop and renders the appropriate form based on whether the value is `"oidc"`, `"openshift"` or `"local"` (default).
It also receives `passkey`, the server's passkey offer: `{ origin }` when passkeys are ready (local auth, `STORAGE_PROVIDER=sqlite`, `libredb` or `postgres`, a valid `PASSKEY_ORIGIN`), else `null`.
The page reads it per request, like the auth provider, so nothing about passkeys is decided at build time.

---

## Layout

### Desktop (lg and above)

```
┌─────────────────────────────┬──────────────────────┐
│  LibreDB Studio             │   Right Panel (45%)  │
│                             │                      │
│  The open-source SQL IDE    │   ┌──────────────┐   │
│  that deploys next to       │   │ Welcome back │   │
│  your data                  │   │              │   │
│  <one-sentence subhead>     │   │  [Form]      │   │
│                             │   │              │   │
│  postgres://user@host/app   │ <- signature: one    │
│                             │    line, cycling     │
│  (pg) PostgreSQL (my) MySQL │ <- every engine,     │
│  (lt) SQLite ... (lb)LibreDB│    icon + label      │
│                             │   │  OIDC: SSO   │   │
│  [E]       [C]       [M]    │ <- derived counts    │
│  engines   channels  modes  │   │  or email/pw │   │
│  <one qualifying line each> │   └──────────────┘   │
│  Runs on Linux · macOS · …  │                      │
│  ─────────────────────────  │                      │
│  Open source · github.com…  │ <- one thin row      │
│  (gh)(in)(X)(yt)(ig)(rd)(d) │    + social icons    │
└─────────────────────────────┴──────────────────────┘
```

`[E]`, `[C]` and `[M]` are placeholders on purpose - the three numerals are **derived**, not
written down. `src/components/login/hero-proof.tsx` renders each one from the source that already
defines it, so this doc names the source instead of a figure that would go stale the
next time an engine or a channel lands:

| Slot | Source | Reads |
|---|---|---|
| `[E]` engines | the `databaseEngines` prop, which the page's server component counts from the served records (`loginCatalogFacts` in `src/lib/catalog/served-client-catalog.ts`) | every served engine whose location is external, so not the embedded `libredb` |
| `[C]` channels | `LIVE_CHANNELS.length` (`src/lib/distribution/channels.generated.ts`, generated from `distribution/channels.yaml`) | the channels currently live |
| `[M]` permissions | the length of the list `agentPermissions` answers (`src/components/login/hero-proof.tsx`) | "Only suggests queries" and "Can read data", as the permission menu names them |

The panel carries three tiers of weight - thesis, evidence, proof - rather than six blocks at
one weight. That is the whole shape of the redesign, and it is load-bearing rather than
cosmetic: the previous composition (four feature cards, an eleven-pill engine wall, all
twenty-four channel names by group, and a six-card community block) made the panel 1294px
tall in a 900px viewport, so the **page** scrolled and the sign-in card itself was pushed
below the fold. Anything added here has to keep the panel inside the viewport at 1440x900.

Two rules the components record in their own comments, repeated here because they are easy
to undo from the outside:

- **One `mt-auto` in the column, not two.** With an auto margin on both the middle and the
  bottom group the column split its free space in two, and once the content outgrew the
  viewport the groups closed up against each other and simply overflowed.
- **The channel names are deliberately gone.** `LIVE_CHANNELS` still drives the count and
  `DEPLOY_GROUP_LABELS` the four group names, so nothing can go stale, but the hero no
  longer prints two dozen names. `distribution/CHANNELS.md` remains the place that lists them.

### Mobile (below lg)

```
┌──────────────────────┐
│    LibreDB Studio    │  <- Compact branding
│  Open-source SQL IDE │
│                      │
│   ┌──────────────┐   │
│   │ Sign in      │   │
│   │              │   │
│   │  [Form]      │   │
│   │              │   │
│   └──────────────┘   │
│                      │
│   [PG] [MySQL] ...   │  <- every engine
│   [E] engines · [C]… │  <- the same claims,
│                      │     joined into a line
│   Open source · gh…  │
│   (gh)(in)(X)(yt)…   │
└──────────────────────┘
```

- Left branding panel is hidden (`hidden lg:flex`)
- Mobile branding appears above the card (`lg:hidden`)
- Card title: "Welcome back" (desktop) / "Sign in" (mobile)
- Card description adapts per viewport
- Accessibility: mobile branding uses `<h2>` to avoid duplicate `<h1>` tags

---

## Authentication Modes

### OIDC Mode (`NEXT_PUBLIC_AUTH_PROVIDER=oidc`)

When OIDC is active, the right panel shows:

1. **ShieldCheck icon** with "Single Sign-On" label
2. **"Login with SSO" button** - triggers a full-page redirect to `/api/auth/oidc/login`
3. **Security badge** - "OIDC Protected"

The SSO flow uses standard browser redirect (not popup). The OIDC login route handles PKCE, and the callback route creates a local JWT session before redirecting to `/` or `/admin` based on the mapped role.

### Local Mode (`NEXT_PUBLIC_AUTH_PROVIDER=local`, default)

When local auth is active, the right panel shows:

1. **Email/password form** with icon-prefixed inputs.
   The fields keep their own text and a submit reads it from them, so what was typed before the page's scripts ran is signed in with.
2. **"Sign in" button** - calls `POST /api/auth/login` with JSON body.
   It is disabled in the server's HTML and enabled once the scripts run, because until then the browser would send the form itself and load the page again with empty fields.
3. **Authentication code field**, rendered only after the server answers `mfaRequired` for those
   credentials, with the button relabelled "Verify code". The form never predicts this: whether an
   account carries a second factor is server-side configuration, and deciding it client-side would
   publish which accounts are protected. Editing either credential drops back to step 1, so a code
   minted for one account is never submitted against another. See [MFA.md](../MFA.md).
4. **"Use a passkey" button**, an outline button with a fingerprint icon below an "or" divider, shown after mount only when the passkey offer is non-null, the browser supports WebAuthn, the page's `window.location.origin` equals the offered origin, and the code step is not showing.
   It runs `signInWithPasskey()` (`POST /api/auth/passkey/sign-in`, `options` then `verify`) and needs no email.
   Success toasts "Welcome back, <role>!" and routes by role like the password path; a failure toasts the server's message and changes nothing else, a cancelled or timed-out prompt says that no passkey was used, and an aborted ceremony shows nothing.
   It never falls through to the password form.
   Its accessible name must not contain "sign in", because E2E tests locate the password submit button by that text.
   See [PASSKEYS.md](../PASSKEYS.md).

On successful login, the user is redirected based on their role:
- `admin` → `/admin`
- `user` → `/`

On failure, the form surfaces the API's `message` via a toast instead of a
generic error:
- Wrong credentials → `"Invalid email or password"` (401).
- TOTP account, no code yet → `"Enter the 6-digit code from your authenticator app"` (401,
  `mfaRequired: true`). Deliberately no toast: the field appearing is the message, and an error
  toast would frame a normal step of the flow as a failure.
- TOTP account, wrong or replayed code → `"Invalid authentication code"` (401, `mfaRequired: true`),
  toasted, and the field is cleared.
- Server not configured (missing `ADMIN_PASSWORD`, or a missing/too-short
  `JWT_SECRET`) → the actionable `AuthConfigError` message (503), e.g. *"Login
  is unavailable: this server has no administrator password configured. Set
  the ADMIN_PASSWORD environment variable and restart the server."* - never a
  misleading "Invalid email or password" (PR #106).

**Zero-config first run:** if `ADMIN_PASSWORD`/`JWT_SECRET` are missing, they
are generated at boot and the admin password is printed once to the server
log instead of the 503 above; see [DISTRIBUTION.md](../DISTRIBUTION.md) for
the full behavior. Set `AUTH_BOOTSTRAP=off` to disable generation and exercise
the 503 path with explicit credentials - except for a missing `JWT_SECRET` in
production, where the server now refuses to boot rather than start and answer
every login 503 (#908). Outside production the 503 path is unchanged, and so is
the one for a missing `ADMIN_PASSWORD`.

---

## Design System

The login page follows the app's premium dark aesthetic:

| Element | Value | Notes |
|---------|-------|-------|
| Left panel background | `bg-zinc-950` | Matches app background (`--background: #09090b`) |
| Gradient overlay | `from-blue-950/20 to-cyan-950/10` | Subtle blue tint for depth |
| Accent color | `text-blue-400` | App's primary accent |
| Feature cards | `bg-white/[0.03] border-white/[0.05]` | Glassmorphism, matching admin dashboard |
| Feature icon bg | `bg-blue-500/10 border-blue-500/10` | Blue-tinted icon containers |
| Ambient orbs | `bg-blue-500/[0.07]`, `bg-cyan-500/[0.05]` | Soft glow, same pattern as admin dashboard |
| Dot grid | `opacity-[0.04]`, 32px spacing | Decorative texture |
| Panel separator | `bg-white/[0.06]` | 1px right edge line |
| Text hierarchy | `text-white` → `text-zinc-200` → `text-zinc-400` → `text-zinc-500` → `text-zinc-600` | 5-level opacity scale |
| Mobile icon | `bg-zinc-900 border-white/[0.08]` | Dark container with blue glow shadow |
| Form card | `border-muted-foreground/10 shadow-2xl` | Shadcn Card with elevated shadow |

---

## Files

| File | Purpose |
|------|---------|
| `src/app/login/page.tsx` | Server component, reads auth provider env var, forces dynamic rendering |
| `src/app/login/login-form.tsx` | Client component, split-panel layout, OIDC/local form rendering, the passkey button |
| `src/lib/passkey/config.ts` | `passkeySignInOffer()`: whether the page may offer passkeys, read from `PASSKEY_ORIGIN` |
| `src/lib/passkey/client.ts` | Browser ceremony: `passkeysUsableHere()`, `signInWithPasskey()` |
| `tests/components/LoginPasskey.test.tsx` | Component tests for the passkey button's visibility rule and outcomes |
| `e2e/passkey.spec.ts` | Browser tests with a CDP virtual authenticator |
| `src/components/login/database-showcase.tsx` | Supported-engine list, both surfaces, from the showcase the page's server component composes |
| `src/components/login/hero-proof.tsx` | Proof row: engine, channel and agent permission counts, both surfaces |
| `src/components/login/connection-signature.tsx` | Connection-URI line, both surfaces, from the showcase entries' connection string schemes and default ports |
| `src/components/login/wire-compatible-line.tsx` | Wire-compatible engine line, both surfaces, from each served engine's declared relatives, which the page's server component reads (`loginCatalogFacts`) |
| `distribution/showcase-order.json` | Showcase order: every shipped engine id once, recognisability first |
| `src/lib/catalog/login-showcase.ts` | The showcase of the served engines in that order (`loginShowcaseOf`), composed on the server by `loginCatalogFacts` |
| `src/lib/distribution/channels.generated.ts` | Generated live-channel list (`bun run channels:showcase`) |
| `src/lib/catalog/served-client-catalog.ts` | The count of engines the agent card may claim execution on (`loginCatalogFacts`, each served record's `grants.agentExecution`) |
| `tests/components/LoginPage.test.tsx` | Component tests - rendering, form submission, OIDC mode, the TOTP step, and the pinned agent claim |
| `e2e/login.spec.ts` | Browser tests of the password sign-in, also before the page's scripts have arrived, and of both showcase blocks, desktop and mobile |

---

## Environment Variables

| Variable | Default | Effect on Login |
|----------|---------|-----------------|
| `NEXT_PUBLIC_AUTH_PROVIDER` | `local` | `"oidc"` → SSO button, `"openshift"` → a button that redirects to `/api/auth/openshift/login` ([OPENSHIFT.md](../OPENSHIFT.md)), `"local"` → email/password form |
| `NEXT_PUBLIC_APP_VERSION` | From `package.json` | Set by `next.config.ts` at build time (not user-configurable); displayed in footer as `v{version}` |
| `PASSKEY_ORIGIN` | unset | With local auth and a server store, a valid origin shows "Use a passkey" on a page at exactly that origin; unset or invalid shows none |
| `STORAGE_PROVIDER` | `local` | Passkeys need `sqlite`, `libredb` or `postgres`; with `local` the page shows no passkey button |
| `AUTH_BOOTSTRAP` | on | `off`/`false`/`0` (case-insensitive) disables zero-config credential generation - and secret generation with it. A missing `ADMIN_PASSWORD` then surfaces the 503 error above; a missing `JWT_SECRET` stops the server at boot in production, because nothing would produce one and every login would be 503 |

---

## Customization

### Changing branding text

Edit the hero text in `login-form.tsx` and the claims in `src/components/login/hero-proof.tsx`.
Every count in those claims is **derived**, not written: the engine count is
counted from the served records, the channel count is `LIVE_CHANNELS.length`, and the
agent claim's sentence counts the served engines whose grants hold agent execution. Issue #425 exists
because the previous copy typed those answers by hand and stopped tracking the product
three providers and two dozen channels later, so re-introducing a literal here is the one
edit this page asks you not to make. Change the wording around the values freely.

Hero text is in the `<h1>` element. The gradient word uses `from-blue-400 to-cyan-400`.

### Changing the engine and channel lists

You do not edit either list here. Both blocks render one component twice, once per
surface (`variant="desktop"` in the hero, `variant="mobile"` under the sign-in card), and
both read from a single source:

| Block | Component | Source of truth |
|---|---|---|
| Supported Databases | `src/components/login/database-showcase.tsx` | The showcase the page's server component composes from the served records (`loginCatalogFacts` in `src/lib/catalog/served-client-catalog.ts`, `loginShowcaseOf` in `src/lib/catalog/login-showcase.ts`): each engine's declared display name, and its icon and accent colour from `presentationOf` in `src/lib/engine-presentation.ts`, the icon and colour its provider package's presentation declares, else the neutral icon or colour |
| Proof row (engine / channel / agent permission counts) | `src/components/login/hero-proof.tsx` | `src/lib/distribution/channels.generated.ts`, generated from `distribution/channels.yaml` by `bun run channels:showcase` and gated in CI; group names from `src/lib/distribution/deploy-groups.ts`; the engine count and the count of engines the agent reads from the page's server props, counted from the served records' location and `agentExecution` grant (`loginCatalogFacts` in `src/lib/catalog/served-client-catalog.ts`) |
| Connection signature | `src/components/login/connection-signature.tsx` | Each showcase entry's connection string scheme, paired with its connection form's default port (`signatureUris`): an engine that states no scheme or no default port never appears there |
| Wire-compatible line | `src/components/login/wire-compatible-line.tsx` | Each served engine's relatives its package's manifest declares (`loginCatalogFacts` in `src/lib/catalog/served-client-catalog.ts`), read on the server and passed as the page's props: it names the engines that connect through a driver of their own name's making; the per-engine tier and a relative's notes stay in the connection dialog and the docs table, not on this line |

So **serving an engine publishes it on this page**, and **flipping a channel to `live` in `channels.yaml` publishes it too**: neither needs a component edit.
On the desktop hero the engine list shows as many whole rows as the height of the viewport has room for, and the wire-compatible line as many lines, so a new engine does not make the page scroll at the desktop sizes `e2e/login.spec.ts` holds: a short screen leaves out the end of the list, which stays in the markup, and the proof row counts every external engine.
The row numbers and how they were measured are in `src/components/login/database-showcase.tsx`.
Display order for the engines is `distribution/showcase-order.json`, every shipped engine id once, which `tests/unit/login-showcase.test.ts` holds equal to the shipped engines; a served engine the file does not list, an operator's package, follows the listed ones in the connection picker's order.
The deploy rows are ordered by `DEPLOY_GROUP_ORDER` and a channel reaches a group through its inventory `category`.

Two constraints on any restyle of these blocks. The desktop copies live inside the
pinned-dark hero and must use the `fill`/`hairline`/`fg` tokens, while the mobile copies
follow the viewer's theme through `muted`/`muted-foreground` - swapping either family
across produces text the colour of its own background in one theme. And the desktop text
sits at `fg-tertiary` deliberately: the two ramp steps below it measure 2.6:1 and 3.9:1 on
this ground, under the 4.5:1 WCAG AA floor for type this small.

### Changing colors

To align with a different brand, update these Tailwind classes:

- **Accent**: Replace `blue-400`, `blue-500`, `blue-950` with your color
- **Gradient text**: `from-blue-400 to-cyan-400` on the hero heading
- **Feature icons**: `bg-blue-500/10 border-blue-500/10` and `text-blue-400`
- **Mobile icon**: `bg-blue-500/20` glow and `text-blue-400` icon

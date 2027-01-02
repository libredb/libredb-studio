# Embedding Studio in your app

`@libredb/studio` is the npm package of LibreDB Studio.
Run with `npx @libredb/studio`, it starts the Studio server, as [DISTRIBUTION.md](./DISTRIBUTION.md#npx) describes.
Imported, it is a library: a React component that renders the editor inside your own application, the server-side functions your application answers that component with, and Studio's security headers as data.
The library is built from [`src/exports/`](../src/exports/) by `bun run build:lib`.

## Installing

```bash
npm i @libredb/studio react react-dom
```

React and React DOM 19, from 19.3.1, are peer dependencies, and the package requires Node.js 24 or later.

## Rendering the editor

`StudioWorkspace` from `@libredb/studio/workspace` renders the editor, and it is a client component.
It holds no connection and no credential: it reaches your server through the callbacks you pass.
Four props are required, `connections`, `onQueryExecute`, `onSchemaFetch` and `onObjectsFetch`, and the smallest host forwards each callback to an endpoint of its own:

```tsx
// app/editor.tsx
"use client";

import { StudioWorkspace, type WorkspaceConnection } from "@libredb/studio/workspace";

async function post<T>(path: string, body: unknown): Promise<T> {
  const response = await fetch(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(await response.text());
  return (await response.json()) as T;
}

export function Editor({ connections }: { connections: WorkspaceConnection[] }) {
  return (
    <StudioWorkspace
      connections={connections}
      onQueryExecute={(connectionId, sql, options) => post("/api/studio/query", { connectionId, sql, options })}
      onSchemaFetch={(connectionId) => post("/api/studio/schema", { connectionId })}
      onObjectsFetch={{
        listContainers: (connectionId, parent) => post("/api/studio/containers", { connectionId, parent }),
        countObjects: (connectionId, container) => post("/api/studio/counts", { connectionId, container }),
        listObjects: (connectionId, container, kind) => post("/api/studio/objects", { connectionId, container, kind }),
      }}
    />
  );
}
```

Each connection also needs its engine's `capabilities`, which your server reads from the provider.
Without them the workspace draws no object tree, and its sidebar stays on "Reading the connection...".
`labels`, the engine's own wording, is optional: `provider.getLabels()` answers it, and throws for an engine that declares none.

In a Next.js app, the page reads the `capabilities` on your server and renders `Editor` through a client component that loads it in the browser only:

```tsx
// app/page.tsx
import { createDatabaseProvider } from "@libredb/studio/providers";
import { connectionOf } from "@/lib/studio-server";
import { EditorClient } from "./editor-client";

export default async function Page() {
  const connection = connectionOf("shop");
  const provider = await createDatabaseProvider(connection);
  const { id, name, type } = connection;
  return (
    <main className="h-screen">
      <EditorClient connections={[{ id, name, type, capabilities: provider.getCapabilities() }]} />
    </main>
  );
}
```

```tsx
// app/editor-client.tsx
"use client";

import dynamic from "next/dynamic";

export const EditorClient = dynamic(() => import("./editor").then((module) => module.Editor), { ssr: false });
```

`connectionOf` stands for your own lookup of the `DatabaseConnection` a workspace connection id names; of it, only the `id`, `name` and `type` go to the browser.
`createDatabaseProvider` opens no database connection by itself, so the page renders while the database is down.
Keep `ssr: false`: Next.js renders client components on its server too, with its own copy of React, while the package, which `serverExternalPackages` keeps out of the bundle ([below](#answering-the-workspace-on-your-server)), loads the copy in `node_modules`.
Without it the workspace's first hook throws there, and `next build` stops with `Cannot read properties of null (reading 'useRef')`.
The workspace fills the element around it, so give that element a height.

A connection's `type` is an engine's type id, as [DATABASE_PROVIDERS.md](./DATABASE_PROVIDERS.md) lists them.
`onQueryExecute` must apply `options.limit` and `options.offset`: a schema tree click sends a statement with no row bound in its text and the bound in `options.limit`.
`onSchemaFetch` also answers the Diff tab, for any listed connection the user compares, so read columns there with `describeObjects` and `{ defaultSql: true }`, or a default an engine's catalog reports as a value reaches the migration unquoted.
Use `readSchemaObjects`, below, which reads them so.
`onSchemaFetch` is addressed by the connection's `id` alone, so the workspace takes one `id` for one database and keeps the objects it read for it until the next read of that `id` ends.
It cannot see that a host pointed an `id` at another database, so give a connection you point elsewhere a new `id`, which the workspace treats as another connection.
The optional props are `currentUser`, `onStatementVerdict`, `onDescribeSchema`, `onSaveQuery`, `onLoadSavedQueries`, `features`, `className` and `ref`.
`features` turns five parts of the workspace on and off, all on in `DEFAULT_WORKSPACE_FEATURES`: `codeGenerator`, `testDataGenerator`, `schemaDiagram`, `dataImport` and `charts`.
`charts` draws the Charts tab of the results panel and the Dashboard tab, which shows the charts saved from it; set to `false`, neither is drawn.
Releases up to 2.5.0 did not read `charts`, so a host that already sets it to `false` loses the two tabs on upgrading.
A member the object holds is read as given, so one set to `undefined` turns its part off as `false` does; only a member the object leaves out takes the default.
The workspace edits no result row in place and runs no transaction, since both go through routes of Studio's own server, and it draws no connection dialog, since the connections are the `connections` prop.
It masks no column either: a host that must hide a column's values masks them on its server, in the answer of `onQueryExecute`, which also covers what the user exports and copies.
So `features` has no `inlineEditing`, `transactions`, `connectionManagement` or `dataMasking` member and `StudioWorkspace` takes no `onTestConnection` prop: releases up to 2.5.0 declared those four members and that prop and read none of them, and a host that still sets one deletes that line.
`onSaveQuery` saves a query the user names in the Save Query dialog; without it the toolbar draws no Save button.
`onLoadSavedQueries` answers the host's saved queries, which the Saved tab lists when it opens and reads again after each save, with no import or delete over them.
Each entry holds text `id`, `name` and `query`, a `connectionType` equal to a connection's `type`, since the tab lists only the open connection's, `createdAt` and `updatedAt` as a `Date` or ISO text, and optionally a text `description` and `tags` as a list of text; a malformed answer, a throw or an answer that is no promise is drawn in the tab as a failed read.
With either of the two the Saved tab never lists the browser's own store, which only a host that passes neither gets.
The workspace offers Profile in a relation's menu only where `onObjectsFetch` declares the optional `readObjectProfile(connectionId, input)` method, since Studio's own `/api/db/profile` route is not the host's.
Its `input` holds the object's `path` and the names of its `columns`, frozen; `readObjectProfile`, below, answers it.
The workspace copies the answer and draws it only where it has the profile's shape, and draws a rejection's `Error` message.
The Docs tab offers AI Describe, and the profiler draws its AI Analysis, only where the host passes `onDescribeSchema`, since Studio's own `/api/ai/describe-schema` route is not the host's.
Its `input` holds `mode`, `full` from the Docs tab and `table` from the profiler, the `schemaContext` text and the connection's `databaseType`, frozen; `describeSchema`, below, answers it.
The prop answers the whole text, which the workspace draws once it has arrived, and it draws a rejection's `Error` message.
The profiler asks after every profile, and its context holds each column's lowest and highest value, so with both seams real values of the profiled object reach your model.
The workspace masks none of them, and the same context holds the object's schema as `onSchemaFetch` answered it, each column's name, type, default and comment included.
So leaving a column out of the `readObjectProfile` answer withholds only its figures: a column your model must not see is one your server leaves out of both answers.
The type declarations of `StudioWorkspaceProps` describe each callback.

The History tab lists each run whose answer the workspace showed, a failed one included, kept in the browser's local storage.
Each entry holds the statement and a failure's text under the `libredb_history` key of the host's origin, shared by every user of that browser.
The editor's tabs, with the SQL in them, are kept under the `libredb_workspace_tabs_v1` key, and under `libredb_workspace_tabs_v1:` followed by the connection's id for each connection.
Saved queries are kept under the `libredb_saved_queries` key.
Object source drafts are kept under the `libredb_source_drafts_v1` key.
The agent's thread is kept under the `libredb_agent_thread` key, and each agent conversation under a key that begins with `libredb_agent_conversation:`.
A host that signs users out removes all of these keys, which are `libredb_history`, `libredb_saved_queries`, `libredb_source_drafts_v1`, `libredb_agent_thread`, the `libredb_workspace_tabs_v1` prefix, and the `libredb_agent_conversation:` prefix.
A host that signs users out and leaves them in place would leave one user's statements for the next user of the same browser.
The workspace offers no Explain tab, since Studio's server builds and draws a plan and `onQueryExecute` carries no plan request.
The package depends on `sonner` `^2`, so a host that mounts a sonner `<Toaster />` shows the workspace's toasts, such as a failed run's, when its `sonner` resolves to the same copy as the package's.
A host that mounts none shows none, and a failed run is stated in the results panel either way.
A rejected `onSchemaFetch` of the open connection's schema is stated on a line above the tabs with its `Error` message, toaster or not, and the Diff tab states a rejected read of its own.
That line draws up to six lines of the message, with the whole of it in its tooltip, and its Try again calls `onSchemaFetch` for the open connection again.
The Docs tab, the data profiler, the Import dialog's table list and the Generate Code and Generate Test Data dialogs state the rejection too, in place of an empty schema, and the editor completes no object names until a read answers.

The published JavaScript imports no stylesheet.
Import the package's stylesheet once, in the stylesheet that imports Tailwind CSS, after Tailwind, with the cascade layer order named first:

```css
@layer theme, base, xyflow, components, utilities;
@import "tailwindcss";
@import "@libredb/studio/styles.css";
@custom-variant dark (&:where(.dark, .dark *));
```

The workspace follows a `dark` class on `<html>`, and its `dark:` utilities compile against your stylesheet's `dark` variant, which Tailwind CSS ties to the operating system's colour scheme unless you declare a class-based one.
A shadcn/ui app already declares one; keep it.
The line applies to your own `dark:` utilities too, so an app that themes by the operating system's colour scheme sets the `dark` class on `<html>` from it.
The stylesheet needs Tailwind CSS 4.1 or later, because its `@source not` line is an error in 4.0.
Never import it from JavaScript: its `@source` lines tell Tailwind CSS which of the package's files hold the workspace's class names, and Tailwind reads them only in a stylesheet it compiles.
It also carries Studio's tokens, and maps the shadcn/ui colour names that the parts of the workspace rendered outside its own element use to the host's own variables of those names, or to Studio's values where the host defines none.
Inside the workspace's element Studio's values apply, unless the host declares that name's theme key with a value of its own, which then paints the workspace too.
A key written the shadcn/ui way, `@theme inline { --color-primary: var(--primary); }`, keeps Studio's values inside.
It sets no unprefixed custom property and gives way to a theme key of the same name the host declares in its own `@theme` block, so the host's own components keep their look.
[Theming](./ui/theming.md#embedding) explains what the stylesheet carries and why the layer order matters.

The editor loads Monaco from `/monaco/vs` on your app's origin ([`monaco-loader.ts`](../src/lib/editor/monaco-loader.ts)), and the package serves nothing there.
Serve the `min/vs` directory of the `monaco-editor` package `@libredb/studio` depends on at that path, or the editor stays on its loading spinner.
A Next.js app can copy it into `public/` with a script that resolves `monaco-editor` from `@libredb/studio`'s own location, so it also finds it where the package manager does not hoist it into the app's `node_modules`:

```js
// scripts/copy-monaco.mjs
import { cpSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

// monaco-editor as @libredb/studio resolves it; its CommonJS entry is min/vs/index.js.
const studio = createRequire(import.meta.url).resolve("@libredb/studio");
const vs = path.dirname(createRequire(studio).resolve("monaco-editor"));
rmSync("public/monaco/vs", { recursive: true, force: true });
cpSync(vs, "public/monaco/vs", { recursive: true });
```

Run it at the start of the `dev` and `build` scripts themselves, not as `predev` and `prebuild`, which Yarn 2 and later do not run:

```json
"dev": "node scripts/copy-monaco.mjs && next dev",
"build": "node scripts/copy-monaco.mjs && next build"
```

To serve it at another path, set `NEXT_PUBLIC_MONACO_VS_PATH` to that path when you build the app, which writes it into the client code ([Asset loading](./editor/README.md#asset-loading)).
Served from your own origin, it needs no `monacoVsPath` in the [security headers](#security-headers), since their policy already allows that origin.

## Answering the workspace on your server

A Next.js app lists `@libredb/studio` in `serverExternalPackages`, as the `next.config.ts` under [Security headers](#security-headers) does.
The provider packages it carries hold native addons a bundler cannot place in a chunk, and the providers entry imports them, so without it `next build` fails on a route that imports `@libredb/studio/providers`.

`@libredb/studio/providers` opens connections on your server with the provider packages the package carries.
`getOrCreateProvider(connection, options, context)` answers a cached provider for a `DatabaseConnection`, and its `listContainers`, `countObjects` and `listObjects` take the arguments of the `onObjectsFetch` methods of the same names, without the connection id.
Without a context the provider opens with file access denied; `{ allowExternalFileAccess: true }` as the third argument grants it, which [Embedded file connection boundaries](#embedded-file-connection-boundaries) explains.
`readSchemaObjects(connection, context)` answers `onSchemaFetch`: the objects of each kind the engine declares as a relation, each with its columns, read the way Studio's own schema reading reads them and under the same bounds.
On an engine with two container levels it reads the schemas of the catalog the session is in, or of every catalog where no single catalog is the session's or that catalog lists no schema.
It answers at most 5,000 objects from at most 1,000 listings, one per container and object kind, and logs a warning on your server when a bound cuts the read.
It reads each column's default as SQL text, which the migration of the Diff tab writes.
On an engine whose catalog reports a default only as a value, that can cost one more read per table that has a default, on every call.
It takes the context `getOrCreateProvider` takes, so a connection that opens a file on your server needs `{ allowExternalFileAccess: true }` here too.
`readObjectProfile(connection, input, context, options)` answers `onObjectsFetch.readObjectProfile`: the object's row count, each column's null, distinct, min and max figures, and sample values of the first five columns, read the way Studio's own profile route reads them, on the session `getOrCreateProvider` caches.
It profiles at most 20 columns, one statement at a time, each a scan of the object, and names the rest as `omittedColumns`; an engine whose provider package writes its own requests is profiled over at most 1,000 documents and its count request.
Every read waits on the connection's statement timeout, and `options.signal`, a request's own signal, stops the read in flight and sends no further read when it aborts.
It takes the context `getOrCreateProvider` takes, so a connection that opens a file on your server needs `{ allowExternalFileAccess: true }` here too.
It has no session, no rate limit and no query event of its own, so its route belongs behind your own session and limits.
`describeSchema(input, options)` answers `onDescribeSchema`: it checks the input, fences the schema context as untrusted text, and answers the markdown of the model your `LLM_*` variables configure, as a stream of bytes for a `Response`.
It refuses a context over 30,000 characters, opens no database connection, and `options.signal`, a request's own signal, ends the model's request when it aborts.
A refused input is thrown as an `Error` whose message is a plain sentence and whose `status` is 400 for a malformed member or 413 for a context over that limit; the route below answers any throw as a server error, so a route that answers those catches it.
It asks the model on every call and has no session and no rate limit of its own, so its route belongs behind your own session and limits, or any caller spends your model's quota.
`createDatabaseProvider` answers an uncached provider and opens no SSH tunnel; `withOneShotTunnel(connection, run)` opens the connection's tunnel for one call.
`readStatementVerdict(connection, statement)` answers `onStatementVerdict`, and `writeObjectRequest` and `writeEngineSql` answer the optional `onObjectsFetch` methods of the same names.
Hand `readStatementVerdict` the whole connection your server opens, with its `readOnly` and its engine's own fields: a field you leave out reads as one the connection does not set, so an engine whose field allows its writes answers `refuse` for each of them.
`isProviderPackageOpenFailure(error)` tells a connect refused by the package's own open from one refused by Studio.
The first open admits the carried packages; `admitBundledProviders()` admits them on an explicit call and answers which packages it admitted and which it refused.
`removeProvider`, `clearProviderCache` and `getProviderCacheStats` act on the provider cache, and `createLLMProvider`, `getDefaultProvider` and `resetDefaultProvider` build the AI model clients.

The schema endpoint of the browser example above is one line on your server, with the `connectionOf` of the page above:

```ts
// app/api/studio/schema/route.ts
import { readSchemaObjects } from "@libredb/studio/providers";
import { connectionOf } from "@/lib/studio-server";

export async function POST(request: Request) {
  const { connectionId } = await request.json();
  return Response.json(await readSchemaObjects(connectionOf(connectionId)));
}
```

A connection that opens a file on your server needs `{ allowExternalFileAccess: true }` as the second argument, or the read is refused and the workspace shows no objects.

The profile endpoint is one line too, with the browser's method `readObjectProfile: (connectionId, input) => post("/api/studio/profile", { connectionId, input })` added to `onObjectsFetch`:

```ts
// app/api/studio/profile/route.ts
import { readObjectProfile } from "@libredb/studio/providers";
import { connectionOf } from "@/lib/studio-server";

export async function POST(request: Request) {
  const { connectionId, input } = await request.json();
  return Response.json(await readObjectProfile(connectionOf(connectionId), input, {}, { signal: request.signal }));
}
```

The `{}` in it is the context, and it denies file access.
A connection that opens a file on your server needs `{ allowExternalFileAccess: true }` in its place, the context its other reads take: under `{}` an engine that refuses denied file access refuses the profile, and any other that reads the file access setting profiles on a session of its own, opened with file access denied.

Every rejection's message has the connection's credentials withheld, so a route may answer it to its browser, where the workspace draws it.

The description endpoint answers the model's stream as its body:

```ts
// app/api/studio/describe/route.ts
import { describeSchema } from "@libredb/studio/providers";

export async function POST(request: Request) {
  const description = await describeSchema(await request.json(), { signal: request.signal });
  return new Response(description, { headers: { "content-type": "text/plain; charset=utf-8" } });
}
```

In the browser, `onDescribeSchema` answers that response's text, since the prop takes text and not a stream:

```tsx
import type { SchemaDescriptionInput } from "@libredb/studio/types";

async function describe(input: SchemaDescriptionInput): Promise<string> {
  const response = await fetch("/api/studio/describe", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(text);
  return text;
}
```

Pass it as `onDescribeSchema={describe}`.
A failure of the model client carries the client's own message, which can name the model endpoint's address, so decide what your route answers to its browser.

## Embedded file connection boundaries

The file a connection names under a grant that opens a local file (`opensLocalFile`) is never reserved server state or a credential file, through a filesystem alias neither, while other database files in the same directory stay usable.
Each file a connection names in a field its engine's grant names as a host path (`hostPathFields`) passes the same check, refused by name with its field.
Core makes these checks for every role in the package's open context, before the package's `open` is called, and hands the package the absolute paths it admitted (control 3.45 of [SECURITY_CONTROLS.md](./SECURITY_CONTROLS.md#controls)).
A connection the posture denies file access, on an engine whose grant refuses such a handle (`deniedFileAccessRefusal`), is refused with that grant's sentence before Studio reads any path it names.
Such a connection needs trusted file access: Studio denies it to non-admin callers, on managed connections shared with non-admin roles, and to an administrator unless the server sets `LIBREDB_ADMIN_FILE_ACCESS=full`, agent and MCP use included, and an embedder grants it with `{ allowExternalFileAccess: true }` in the server-owned execution context.

## What the providers entry reads in your server's process

On its first open the providers entry takes Studio's storage location for the life of the process from `STORAGE_SQLITE_PATH`, by default `./data/libredb-storage.db`, and `STORAGE_LIBREDB_PATH`, by default `libredb-storage.libredb` beside that file, each resolved against the working directory at that moment.
Taking it creates no file and takes no lock.
The first file with its `-wal` and `-shm` sidecars, the second with its `.lock` and `.libredb-compact` ones, the `.pre-reseal-` backups of both, and the bootstrap credentials file `auth-bootstrap.json` beside the first with its `.bak` backup and temporary names are refused as a connection's database file, while other files in their directories stay usable.
So is the agent's ledger, `world.db` with its `-wal` and `-shm` files in the directory `WORKFLOW_LOCAL_DATA_DIR` names, by default `.workflow-data` under the working directory.
So is every path in the state directory an engine's manifest declares, both under its name in the directory that holds the first file and under the absolute path in the variable the engine names for it.
An engine whose manifest declares a state directory keeps it under that name in that directory, created by its provider package on that engine's first open, unless the variable the engine names holds an absolute path elsewhere; with the default location, a read-only working directory then refuses that open.
`LIBREDB_PROVIDERS_DIR` and `LIBREDB_BUNDLED_PROVIDERS_DIR` are read only to refuse those directories as connection targets: the library loads the provider packages it carries and reads no providers directory.
`DB_HTTP_BLOCK_PRIVATE_HOSTS` decides whether the dials Studio guards may reach a private address, as control 0.6 of [SECURITY_CONTROLS.md](./SECURITY_CONTROLS.md#controls) and its [known limits](./SECURITY_CONTROLS.md#known-limits) describe.
`LIBREDB_ENABLED_PROVIDERS` narrows which carried engines an open may use: ids separated by commas, unset for all, and an entry that names no carried engine refuses every open.
A variable of your own with one of these names changes what Studio refuses or reaches.
A carried provider package also reads the variables its own document names, its driver can read its own, and `describeSchema`, `createLLMProvider` and `getDefaultProvider` read the `LLM_*` variables of [`.env.example`](../.env.example).
The admission logs each admitted package once at info, and each of these settings but `LIBREDB_ENABLED_PROVIDERS` is logged once at info when an open first reads it.
`LOG_LEVEL=warn` keeps those lines out, and the default level is debug when `NODE_ENV` is not `production`.

## Subpath exports

Each JavaScript entry ships ES module and CommonJS builds with type declarations.

- `@libredb/studio`: the types, the server functions and the components together.
- `@libredb/studio/workspace`: `StudioWorkspace`, its prop types and `DEFAULT_WORKSPACE_FEATURES`.
- `@libredb/studio/components`: the editor's parts on their own, such as `QueryEditor`, `ResultsGrid`, `SchemaExplorer` and `SchemaDiagram`.
  Hand `ResultsGrid` the same `result` object, with the same row objects in it, for as long as the result is the same.
  A new `result` object ends a reveal, and new row objects also end an open cell editor or row sheet.
- `@libredb/studio/providers`: the server functions described above.
- `@libredb/studio/types`: the public types only.
- `@libredb/studio/security`: the security headers, not re-exported from the package root.
- `@libredb/studio/styles.css`: the stylesheet.

## Provider packages and native addons

The package carries the provider packages [`distribution/bundled/package.json`](../distribution/bundled/package.json) lists, under `dist/providers/`, each with its database driver inside it, so your application installs no driver.
A driver that publishes one native package per platform is carried only for Linux x64, glibc and musl (`LIBRARY_INSTALL_TARGETS` in [`scripts/library-providers.ts`](../scripts/library-providers.ts)).
On any other platform the package is still admitted, and opening its engine fails with the driver's error about the missing addon.
A driver whose one native package carries every platform works everywhere.

## Security headers

`@libredb/studio/security` publishes Studio's header policy as data, and its module imports nothing, so a `next.config.ts` can load it:

```ts
// next.config.ts
import { securityHeaders } from "@libredb/studio/security";

export default {
  serverExternalPackages: ["@libredb/studio"],
  async headers() {
    return [
      {
        source: "/:path*",
        headers: Object.entries(securityHeaders()).map(([key, value]) => ({ key, value })),
      },
    ];
  },
};
```

`securityHeaders(options)` returns a plain object of header names and values, and takes these options:

- `reportOnly: true` sends `Content-Security-Policy-Report-Only` instead of the enforcing header.
- `hsts: false` drops `Strict-Transport-Security`, and `hsts: { maxAgeSeconds, includeSubDomains }` sets it; the default is `HSTS_MAX_AGE_SECONDS`, 180 days, without `includeSubDomains`.
- `allowEval: true` adds `'unsafe-eval'` to `script-src`, which React's development build needs.
- `monacoVsPath` names where Monaco's bundle is served; an absolute URL adds its origin to `script-src`, `style-src` and `worker-src`.
- `extra` merges your own sources per directive; a source added to a directive that starts as `'none'` replaces the `'none'`.
- `allowWebAuthnGet: true` drops the `publickey-credentials-get` denial, for passkey sign-in.

`studioCspDirectives(options)` answers the policy as directives, for a config that composes its own header.
Read the policy before you adopt it: it permits inline scripts, a trade-off [SECURITY_CONTROLS.md](./SECURITY_CONTROLS.md#known-limits) states, and `next.config.ts` records which headers each of a Next.js app's two delivery paths carries.

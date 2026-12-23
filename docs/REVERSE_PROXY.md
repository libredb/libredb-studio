# Reverse proxy setup

Register the exact browser-facing callback URI with the identity provider, including the port and Studio base path, for example `https://studio.example.com/tools/api/auth/oidc/callback`.
Set `OIDC_PUBLIC_URL` to the HTTP(S) URL people open Studio at, including the build base path if set.
For this example, use `OIDC_PUBLIC_URL=https://studio.example.com/tools`.
This pins the public URL for sign-in, code exchange and logout.
Leave it unset to derive the origin from each request.
If `OIDC_PUBLIC_URL` is unset while `ALLOWED_ORIGINS` is set and a request arrives with an `X-Forwarded-Host` that is neither in `ALLOWED_ORIGINS` nor equal to `Host`, Studio logs a warning once recommending `OIDC_PUBLIC_URL` to pin the origin.

Next.js fills in absent `X-Forwarded-*` headers from the request Studio receives.

| Header | Value at Studio | Effect when absent |
| --- | --- | --- |
| Host | Public hostname and optional port | Next.js can use the server hostname as the forwarded host, which may name the backend. |
| X-Forwarded-Host | Original public host and port | Next.js copies Host into X-Forwarded-Host. A rewritten Host can put the internal address in the callback and cause the origin check to return 403 for browser POSTs. |
| X-Forwarded-Proto | Browser scheme, http or https | Next.js uses the backend connection scheme. A TLS terminator forwarding over HTTP produces an HTTP callback even if X-Forwarded-Host is set, unless OIDC_PUBLIC_URL pins the public URL. |
| X-Forwarded-For | Client IP followed by proxy hops | Next.js uses the socket peer address, so audit and rate-limit records use the proxy address. X-Real-IP has no effect, because Next.js always sets X-Forwarded-For. |

Studio trusts forwarding headers by default.
Restrict backend access to your proxy, accept only your public hostnames and overwrite client-supplied forwarding headers at the edge.
With direct client access, set `TRUST_PROXY_HEADERS=false` to ignore forwarded host and scheme and report the client address as unknown.
`TRUSTED_PROXY_HOPS` selects the client address from the right of X-Forwarded-For when each trusted proxy appends one entry.
Its default of zero selects the leftmost entry.

## Request size

A file goes up in requests of at most 9 MiB, so a proxy that bounds the request body must allow that much.
nginx allows 1 MiB unless `client_max_body_size` says otherwise, and the ingress controller built on it reads the annotation `nginx.ingress.kubernetes.io/proxy-body-size`.
Where the limit is lower, the proxy answers 413 itself and the page says that the answer came from in front of Studio.
Caddy, Traefik and HAProxy set no such limit of their own.

## nginx

Inside the public TLS virtual host, forward the original authority including its port.

```nginx
location / {
    proxy_pass http://studio:3000;
    proxy_http_version 1.1;
    proxy_set_header Host $http_host;
    proxy_set_header X-Forwarded-Host $http_host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header X-Forwarded-For $remote_addr;
    client_max_body_size 10m;
}
```

Keep `proxy_http_version 1.1`, which is nginx's own default only from 1.29.7 on.
Over HTTP/1.0 a response that broke off half way looks complete, so a downloaded object could be cut short with no error.

## Caddy

Caddy preserves Host and sets the forwarding headers automatically at the TLS edge.

```caddyfile
studio.example.com {
    reverse_proxy studio:3000
}
```

## Traefik

Route the public host to the Studio container using Docker labels.
Traefik sets the forwarding headers and preserves Host by default.

```yaml
labels:
  - traefik.http.routers.studio.rule=Host(`studio.example.com`)
  - traefik.http.routers.studio.tls=true
  - traefik.http.services.studio.loadbalancer.server.port=3000
```

If a load balancer terminates TLS before Traefik, configure its address on the receiving entry point, for example `--entryPoints.web.forwardedHeaders.trustedIPs=10.0.0.5/32`.
The balancer must overwrite forwarding headers with the browser's host, scheme and address.
For nginx or HAProxy behind such a balancer, restrict the listener to that balancer and preserve its sanitized scheme instead of calculating the scheme from the internal connection.

## HAProxy

On an HTTP-mode frontend where HAProxy terminates TLS, overwrite the scheme on both branches.
Keep the public Host when routing to Studio.

```haproxy
http-request set-header X-Forwarded-Host %[req.hdr(Host)]
http-request set-header X-Forwarded-Proto https if { ssl_fc }
http-request set-header X-Forwarded-Proto http unless { ssl_fc }
http-request set-header X-Forwarded-For %[src]
```

## Serving under a path

Studio can run under a path such as `/tools/libredb` or `/~/libredb`.
Set `BASE_PATH` when building: Next.js compiles the prefix into the routes and the browser bundles, so a built image cannot take another one at runtime.
The published images use `/`.

Use a leading slash and no trailing slash; empty or `/` selects the root.
Path segments may contain letters, digits, `.`, `_`, `~` and `-`; dot segments, encoded paths, query strings, fragments, backslashes and repeated slashes fail the build.
`BASE_PATH` is not a public origin: `ALLOWED_ORIGINS` and `PASSKEY_ORIGIN` still take origins such as `https://example.com`.

### Building

From source, keep the same value for the build and `next start`:

```sh
export BASE_PATH=/tools/libredb
bun install --frozen-lockfile
bun run build
bun start
```

For an image, build from a checkout of the release tag (tags have no `v` prefix), with the Dockerfile of the variant you want, `Dockerfile`, `Dockerfile.alpine` or `Dockerfile.alpine-slim` ([DISTRIBUTION.md](DISTRIBUTION.md#image-tag-model)):

```sh
VERSION=x.y.z   # the release tag
git clone --depth 1 --branch "$VERSION" https://github.com/libredb/libredb-studio.git
cd libredb-studio
docker build -f Dockerfile.alpine --build-arg BASE_PATH=/tools/libredb -t registry.example.com/libredb-studio:"$VERSION"-alpine-libredb .
docker push registry.example.com/libredb-studio:"$VERSION"-alpine-libredb
```

Repeat the build for each release.
Build from a checkout, not from a remote Git URL: a remote context does not apply the repository's `.dockerignore`.
The source `docker-compose.yml` passes `BASE_PATH` as a build argument (`BASE_PATH=/tools/libredb docker compose up --build`); with `docker-compose.example.yml`, select your image and set the same `BASE_PATH` in its environment so its health check uses the path.

### The proxy keeps the prefix

Forward the prefix and everything below it with the path intact.
Do not strip or rewrite it: no Traefik `StripPrefix`, nginx rewrite or HTTPRoute `URLRewrite`.
In nginx, a `proxy_pass` without a URI keeps the original path:

```nginx
location ~ ^/tools/libredb(?:/|$) {
    proxy_pass http://studio:3000;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Host $http_host;
    proxy_set_header X-Forwarded-Proto $scheme;
}
```

In Traefik, match ``PathPrefix(`/tools/libredb`)`` with no strip-prefix middleware.
Assets, API calls, streamed agent responses and authentication redirects all use the prefix, and Studio has no WebSocket endpoint.
An external health check requests `/tools/libredb/api/db/health`.

### Helm and Gateway API

Set `config.basePath` to the image's prefix, with the image and an Ingress path or HTTPRoute match of the same prefix:

```yaml
image:
  repository: registry.example.com/libredb-studio
  tag: x.y.z-alpine-libredb
config:
  basePath: /tools/libredb
ingress:
  enabled: true
  hosts:
    - host: example.com
      paths:
        - path: /tools/libredb
          pathType: Prefix
```

For a Gateway API route, use `route.main` with `matches: [{path: {type: PathPrefix, value: /tools/libredb}}]` and no rewrite filter.
`config.basePath` prefixes the chart's default startup, readiness and liveness paths and sets no environment variable; probes you set yourself are kept as written.
A chart prefix that differs from the image's fails readiness.

### Authentication and editor assets

Register the OIDC callback `https://example.com/tools/libredb/api/auth/oidc/callback` and allow the logout return URL `https://example.com/tools/libredb/login` at the identity provider.
Over plain HTTP the session and OIDC state cookies use `/tools/libredb` as their path, and the passkey ceremony cookies `/tools/libredb/api/auth/passkey` ([PASSKEYS.md](PASSKEYS.md)).
Over HTTPS every Studio cookie has a `__Host-` name, which a browser accepts only at `Path=/`, so the name carries the base path instead: `/tools/libredb` gives `__Host-auth-token.tools.libredb`, and two Studios under different base paths on one host keep separate cookies, with one exception.
Base paths that differ only in a slash or a dot share one name: `/a.b` and `/a/b` both give `__Host-auth-token.a.b`.
At `Path=/` the browser also sends Studio's cookies to other applications on the same host.

The default Monaco asset URL becomes `/tools/libredb/monaco/vs`.
An explicit `NEXT_PUBLIC_MONACO_VS_PATH` is used exactly as set; do not add the prefix to it.
In the embedded npm library the host application owns routing.

`bun run test:e2e:base-path` builds Studio at `/~/libredb` behind a path-preserving proxy and tests sign-in, cookies, a query, the origin check, OIDC error redirects and the editor assets.

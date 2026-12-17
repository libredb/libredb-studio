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

## nginx

Inside the public TLS virtual host, forward the original authority including its port.

```nginx
location / {
    proxy_pass http://studio:3000;
    proxy_set_header Host $http_host;
    proxy_set_header X-Forwarded-Host $http_host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header X-Forwarded-For $remote_addr;
}
```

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

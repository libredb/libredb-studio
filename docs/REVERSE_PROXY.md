# Reverse proxy setup

Register the exact browser-facing callback URI with the identity provider, including the port and Studio base path, for example `https://studio.example.com/tools/api/auth/oidc/callback`. Set `OIDC_PUBLIC_URL=https://studio.example.com` to pin the origin for sign-in and code exchange. Leave it unset to derive the origin from each request.

| Header | Value at Studio | Effect when absent |
| --- | --- | --- |
| Host | Public hostname and optional port | Without a trusted forwarded host, redirects fall back to the request URL, which may name the backend. |
| X-Forwarded-Host | Original public host and port | Studio uses Host. A rewritten Host can put the internal address in the callback. |
| X-Forwarded-Proto | Browser scheme, http or https | With a trusted forwarded host Studio assumes HTTPS. With Host alone it uses the backend request scheme. A TLS terminator forwarding over HTTP can therefore produce an HTTP callback rejected by the provider. |
| X-Forwarded-For | Client IP followed by proxy hops | Audit and rate-limit client identification falls back to X-Real-IP, then unknown. |

Studio trusts forwarding headers by default. Restrict backend access to your proxy, accept only your public hostnames and overwrite client-supplied forwarding headers at the edge. With direct client access, set `TRUST_PROXY_HEADERS=false` to ignore forwarded host and scheme and report the client address as unknown. `TRUSTED_PROXY_HOPS` selects the client address from the right of X-Forwarded-For when each trusted proxy appends one entry. Its default of zero selects the leftmost entry.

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

Route the public host to the Studio container using Docker labels. Traefik sets the forwarding headers and preserves Host by default.

```yaml
labels:
  - traefik.http.routers.studio.rule=Host(`studio.example.com`)
  - traefik.http.routers.studio.tls=true
  - traefik.http.services.studio.loadbalancer.server.port=3000
```

If a load balancer terminates TLS before Traefik, configure its address on the receiving entry point, for example `--entryPoints.web.forwardedHeaders.trustedIPs=10.0.0.5/32`. The balancer must overwrite forwarding headers with the browser's host, scheme and address. For nginx or HAProxy behind such a balancer, restrict the listener to that balancer and preserve its sanitized scheme instead of calculating the scheme from the internal connection.

## HAProxy

On an HTTP-mode frontend where HAProxy terminates TLS, overwrite the scheme on both branches. Keep the public Host when routing to Studio.

```haproxy
http-request set-header X-Forwarded-Host %[req.hdr(Host)]
http-request set-header X-Forwarded-Proto https if { ssl_fc }
http-request set-header X-Forwarded-Proto http unless { ssl_fc }
http-request set-header X-Forwarded-For %[src]
```

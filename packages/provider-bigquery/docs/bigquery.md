# BigQuery provider package

`@libredb/provider-bigquery` is the BigQuery provider of LibreDB Studio: GoogleSQL jobs over BigQuery's REST API v2, signed in with Google credentials and no Google SDK.
This page covers how a connection signs in; the engine's other facts are the manifest's, `libredb-provider.json`.

## Sign-in

The password field holds the credential.
The package reads four kinds (`src/google-credentials.ts`, `src/credential-policy.ts`):

| Kind | What it is | Where it may come from |
| :--- | :--- | :--- |
| Service-account key JSON | `"type": "service_account"`, with `client_email` and a PKCS #8 `private_key` | Any connection |
| Authorized-user JSON | `"type": "authorized_user"`, gcloud's application default credentials, with an optional `quota_project_id` | Any connection |
| Access token | A bearer token (`ya29.` and its relatives), used as is and never refreshed | Any connection |
| External-account JSON | `"type": "external_account"`, Workload Identity Federation | A server-written connection only |

A server-written connection is one Studio's host opens as managed and not as a row of a seed file read in literal mode (`SEED_LITERAL_VALUES`): a managed row of an operator's seed file read in the normal mode, a connection the governance control plane wrote, or a connection Studio discovered in its cluster.
An empty password field signs in as the server's own Google identity, on a server-written connection only and only when `BIGQUERY_SERVER_CREDENTIALS` is exactly `true`.

## External-account credentials

An external-account JSON is accepted only on a server-written connection.
On a connection typed in the browser, or a literal-mode seed row, it is refused before any of its other fields is read and before any request.
It is never read as the server's own credentials file (`GOOGLE_APPLICATION_CREDENTIALS` or gcloud's well-known file).
It needs no `BIGQUERY_SERVER_CREDENTIALS` opt-in, so a governed connection can carry it.

The accepted config (`src/external-account.ts`):

```json
{
  "type": "external_account",
  "audience": "//iam.googleapis.com/projects/<number>/locations/global/workloadIdentityPools/<pool>/providers/<provider>",
  "subject_token_type": "urn:ietf:params:oauth:token-type:jwt",
  "token_url": "https://sts.googleapis.com/v1/token",
  "credential_source": {
    "url": "https://tokens.example/subject",
    "headers": { "x-pool": "acme" },
    "format": { "type": "json", "subject_token_field_name": "id_token" }
  }
}
```

`subject_token_type` may also be `urn:ietf:params:oauth:token-type:id_token`.
`headers` and `format` are optional; without `format` the whole answer body is the subject token.
`universe_domain` may be present as `googleapis.com`, and `token_info_url` as `https://sts.googleapis.com/v1/introspect`.

On each refresh the package fetches the subject token with one GET to `credential_source.url` and posts it to Google's STS for the BigQuery scope.
The GET carries the URL's query as written and the configured headers, an `authorization` header among them for a token service that asks for its own credential; the STS request carries none of them.
The STS token is used directly and refreshed 60 seconds before it ends; the subject token is fetched again for each refresh and never kept.
Both requests dial through the call's socket egress service, as every request of the package does: a link-local address is always refused, and a non-public one is refused where Studio's private-host block is on.
A redirect from either is refused and never followed.

Refused, each by name and before any request:

- any field the package does not read, `service_account_impersonation_url` among them;
- a workforce pool audience, or any audience not of the form above;
- a `token_url` other than Google's STS URL;
- a `credential_source` with a `file`, an `executable` or a cloud metadata source;
- a subject URL that is not http or https, carries a user, a password or a fragment, or is longer than 2048 characters;
- a subject URL over plain http, unless its host is this machine (`localhost`, `127.0.0.0/8` or `::1`);
- a header that frames the request or governs the connection (`host`, `connection`, `keep-alive`, `transfer-encoding`, `accept-encoding`, `te`, `trailer`, `upgrade`, `expect`, and every `content-` and `proxy-` name), a header name repeated in another letter case, or a value that is not visible ASCII of at most 1024 bytes.

Refused after the requests: a subject answer that is not a 200 or holds no token, and an STS answer without a usable `expires_in`.
No refusal quotes the subject token, a header value or the subject endpoint's answer.

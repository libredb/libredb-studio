/**
 * Studio's own reader of a declared URL form: the paste of an engine whose
 * declaration states `connection.connectionString.paste.urlForm` in place of naming a reader. The form is data, so the
 * reader is built from it alone: it compiles no pattern from a declaration and loads no package code, which is why a
 * provider package's engine can read a pasted URL in the browser and in the VS Code extension's backend.
 *
 * It decodes only the parts the form reads: a form that reads no user must not refuse a paste whose user holds a broken
 * percent escape. Leaf module: it imports `./types`, `./shared` and the composed form's type (../connection-compose)
 * only.
 */
import type { ComposedUrlForm } from "@/lib/db/connection-compose";
import { safeDecodeURIComponent } from "./shared";
import type { ConnectionStringPasteReader, ParsedConnection } from "./types";

/**
 * The reader of `form`, a declared URL form composed (`composeStringEntry`), for engine `type`, built from the data
 * alone, frozen:
 *
 * - `claims` and `names`: whether the text starts with `<scheme>://` for a scheme the form lists. The parser hands
 *   `claims` the paste with its scheme lower-cased and `names` the whole paste lower-cased, and a listed scheme is
 *   lower-case, so both read the same prefix.
 * - `parse`: one `new URL` of the text, then the parts the form names: `host` (the URL's host, the first of a
 *   comma-separated list, since a cluster's URL may name several nodes and the form holds one, `localhost` where empty,
 *   as Studio's generic reader answers), `port` (the URL's, else the scheme's default port; `new URL` drops a special
 *   scheme's own default port, so `https://h:443` answers the form's port), `password` (the first occurrence of the
 *   form's query parameter, decoded, an empty value included, where the query names it in the form's letter case; else
 *   the URL's password, percent-decoded), `user` (the URL's user, percent-decoded) only where the form reads it,
 *   `database` (the path after its first `/`, percent-decoded, a broken escape kept as written) only where the form
 *   reads it, and `sslMode` the scheme's TLS mode where it states one. A member with no value is left out. Null where
 *   `new URL` refuses the text, or a password or user the form reads holds a broken percent escape, as the bundled
 *   readers answer a text they cannot read. A text `claims` refused is no input of `parse`: handed one, it raises by
 *   name.
 */
export function urlFormReader(type: ParsedConnection["type"], form: ComposedUrlForm): ConnectionStringPasteReader {
  const prefixes = form.schemes.map(({ scheme }) => `${scheme}://`);
  const claims = (text: string): boolean => prefixes.some((prefix) => text.startsWith(prefix));
  const parse = (text: string): ParsedConnection | null => {
    let url: URL;
    try {
      url = new URL(text);
    } catch {
      return null;
    }
    const scheme = form.schemes.find(({ scheme: listed }) => `${listed}:` === url.protocol);
    if (scheme === undefined) {
      throw new Error(`${type}'s URL form lists no ${url.protocol} scheme: parse reads only a text claims accepted`);
    }
    const parameter = form.queryParameter;
    const password =
      parameter !== null && url.searchParams.has(parameter)
        ? url.searchParams.get(parameter)
        : url.password
          ? decodedPart(url.password)
          : null;
    const user = form.user && url.username ? decodedPart(url.username) : null;
    if (password === undefined || user === undefined) return null;
    const database = form.database && url.pathname.length > 1 ? safeDecodeURIComponent(url.pathname.slice(1)) : null;
    return {
      type,
      host: url.hostname.split(",")[0] || "localhost",
      port: url.port || String(scheme.defaultPort),
      ...(user === null ? {} : { user }),
      ...(password === null ? {} : { password }),
      ...(database === null ? {} : { database }),
      ...(scheme.tls === null ? {} : { sslMode: scheme.tls }),
    };
  };
  return Object.freeze({ claims, names: claims, parse });
}

/** `part` of a URL percent-decoded, undefined where it holds a broken percent escape (the reader then answers null). */
function decodedPart(part: string): string | undefined {
  try {
    return decodeURIComponent(part);
  } catch {
    return undefined;
  }
}

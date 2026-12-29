import { loginCatalogFacts } from "@/lib/catalog/served-client-catalog";
import { authProvider } from "@/lib/config/auth-provider";
import { passkeySignInOffer } from "@/lib/passkey/config";
import LoginForm from "./login-form";

// Force dynamic rendering so env vars are read at runtime, not build time.
// This is critical for Docker deployments where NEXT_PUBLIC_AUTH_PROVIDER
// is set as a runtime env var (not available during docker build).
export const dynamic = "force-dynamic";

/**
 * The login page. Its engine facts, the counts the hero draws and the wire-compatible names, are composed here on the
 * server from the served records (`loginCatalogFacts`), so the client form imports neither the grant reader nor
 * Studio's wire-compatible rows (src/lib/db/compatibility.ts).
 */
export default function LoginPage() {
  return <LoginForm authProvider={authProvider()} passkey={passkeySignInOffer()} catalog={loginCatalogFacts()} />;
}

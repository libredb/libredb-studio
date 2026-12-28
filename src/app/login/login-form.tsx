"use client";

import { appFetch, withBasePath } from "@/lib/config/base-path";
import { useRef, useState, useSyncExternalStore } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { ExternalLink, Fingerprint, KeyRound, Lock, Mail, ShieldCheck, Shield } from "lucide-react";
import { toast } from "sonner";
import LibreDBLogo from "@/components/libredb-logo";
import { CommunitySection } from "@/components/community-section";
import { ConnectionSignature } from "@/components/login/connection-signature";
import { DatabaseShowcase } from "@/components/login/database-showcase";
import { HeroProof, heroClaims } from "@/components/login/hero-proof";
import { WireCompatibleLine } from "@/components/login/wire-compatible-line";
import type { AuditReason } from "@/lib/audit";
import type { LoginCatalogFacts } from "@/lib/catalog/client-catalog";
import { OPENSHIFT_LOGIN_PATH } from "@/lib/openshift-auth/config";
import type { PasskeySignInOffer } from "@/lib/passkey/api-types";
import { passkeysUsableHere, signInWithPasskey } from "@/lib/passkey/client";
import { RETURN_PATH_PARAM, safeReturnPath } from "@/lib/api/session-ended";

/**
 * One fixed sentence per failure class, keyed by the `?error=` code the OIDC routes redirect with.
 * The page is unauthenticated, so nothing the issuer said is ever rendered here: the code names the
 * class and that is all. A `switch` rather than an object lookup, so an unexpected value (including
 * `constructor` or any other inherited key) always falls through to the generic message. The labels
 * are pinned to the audit union so a renamed reason fails to compile here instead of quietly
 * degrading to the generic sentence.
 */
function oidcErrorMessage(code: string): string {
  switch (code) {
    case "oidc_config" satisfies AuditReason:
      return "Single sign-on is not configured correctly on this server. Contact your administrator.";
    case "oidc_discovery" satisfies AuditReason:
      return "The identity provider could not be reached. Try again later, or contact your administrator if this continues.";
    case "oidc_no_role" satisfies AuditReason:
      return "Your account has no role that allows access to LibreDB Studio. Ask your administrator.";
    case "oidc_domain_not_allowed" satisfies AuditReason:
      return "Your account's email domain is not allowed to sign in to this server. Ask your administrator.";
    case "oidc_role_overflow" satisfies AuditReason:
      return "Your account has too many roles or a role name is too long. Ask your administrator.";
    case "oidc_session_revoked" satisfies AuditReason:
      return "An administrator has ended your sessions. Try again later, or ask your administrator.";
    case "oidc_groups_refused" satisfies AuditReason:
      return "Your account's groups cannot be used for this server's access checks. Ask your administrator.";
    case "oidc_groups_lost" satisfies AuditReason:
      return "This server could not keep your sign-in for its access checks. Sign in again, and ask your administrator if this repeats.";
    default:
      return "Authentication failed. Please try again.";
  }
}

/**
 * One fixed sentence per `openshift_*` code the OpenShift routes redirect with, as `oidcErrorMessage` does for OIDC:
 * nothing the cluster said is shown, an unknown value gets the generic sentence, and the labels are pinned to the audit
 * union.
 */
function openShiftErrorMessage(code: string): string {
  switch (code) {
    case "openshift_config" satisfies AuditReason:
      return "OpenShift sign-in is not configured correctly on this server. Contact your administrator.";
    case "openshift_unreachable" satisfies AuditReason:
      return "The OpenShift API or OAuth server could not be reached. Try again later, or contact your administrator if this continues.";
    case "openshift_external_oidc" satisfies AuditReason:
      return "This cluster signs in through an external identity provider, so OpenShift sign-in cannot run here. Ask your administrator to use OIDC sign-in instead.";
    case "openshift_state_missing" satisfies AuditReason:
    case "openshift_state_invalid" satisfies AuditReason:
      return "Your sign-in expired or was started in another browser. Sign in again.";
    case "openshift_denied" satisfies AuditReason:
      return "You declined the permissions LibreDB Studio asked for. Sign in again and allow them to continue.";
    case "openshift_scope" satisfies AuditReason:
      return "Sign-in needs both permissions on the OpenShift Authorize Access page. Sign in again and keep user:info and user:check-access checked; if the page no longer appears, ask your administrator to delete your oauthclientauthorization for LibreDB Studio.";
    case "openshift_no_uid" satisfies AuditReason:
      return "This OpenShift account cannot sign in to LibreDB Studio because the cluster gives it no user id, as for a virtual account such as kube:admin. Sign in with a regular user.";
    case "openshift_no_access" satisfies AuditReason:
      return "Your OpenShift account has no access to this LibreDB Studio. Ask your administrator.";
    case "openshift_session_lost" satisfies AuditReason:
      return "This server could not keep your sign-in. Sign in again, and ask your administrator if this repeats; Studio must run as one replica.";
    case "openshift_failed" satisfies AuditReason:
    default:
      return "OpenShift sign-in failed. Please try again.";
  }
}

const noSubscription = () => () => {};

interface LoginFormProps {
  authProvider: string;
  /** The server's passkey offer, or null when passkeys are not ready for this deployment. */
  passkey: PasskeySignInOffer | null;
  /** The engine facts the hero and the wire-compatible line draw, composed on the server from the served records. */
  catalog: LoginCatalogFacts;
}

/**
 * No Suspense boundary wraps this form. The page renders on every request (`force-dynamic`), where `useSearchParams`
 * reads the request on the server without suspending, so a boundary bought nothing; and React outlined its large
 * content into a hidden segment that a script moves into place, which on a loaded CI runner left the hidden copy beside
 * the form the client had drawn, two `input#email` (Functional Smoke, run 37022597426).
 */
export default function LoginForm({ authProvider, passkey, catalog }: LoginFormProps) {
  const isOIDC = authProvider === "oidc";
  const isOpenShift = authProvider === "openshift";
  const claims = heroClaims(catalog);
  // The agent half of the mobile summary. Pulled from the hero's claims rather than retyped, so
  // the mobile line states exactly what the desktop figure states about the two modes.
  const agentClaimDetail = claims.find((claim) => claim.key === "agent")?.detail ?? "";
  /**
   * The two credential fields keep their own text, and a submit reads it from them. The server draws them, so a person or
   * a password manager can fill them before the scripts run, and React tells no change of that: a copy in state would stay
   * empty, and the next render would write it over what was typed.
   */
  const emailField = useRef<HTMLInputElement>(null);
  const passwordField = useRef<HTMLInputElement>(null);
  const [totp, setTotp] = useState("");
  /**
   * Set once the server has answered `mfaRequired` for these credentials. The form never guesses
   * at it: whether an account carries a second factor is server-side configuration, and asking
   * the client to know it up front would mean publishing which accounts are protected.
   */
  const [mfaRequired, setMfaRequired] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  /**
   * The server snapshot is false, so the server render and the first client render match; the
   * client snapshot then asks this browser, which alone knows whether it has WebAuthn and sits on
   * the configured origin. Neither changes while the page is open, hence no subscription.
   */
  const passkeyShown = useSyncExternalStore(
    noSubscription,
    () => passkey !== null && passkeysUsableHere(passkey.origin),
    () => false,
  );
  /**
   * False in the server's drawing and true once this page can answer a submit. Before that the browser would send the form
   * itself, which loads the page again and loses what was typed; a disabled submit button stops the click and the Enter key.
   */
  const isLive = useSyncExternalStore(
    noSubscription,
    () => true,
    () => false,
  );
  const router = useRouter();
  const searchParams = useSearchParams();
  const oidcError = searchParams.get("error");
  /**
   * Where the user was when their session ended (#1420), set by the session-ended redirect. Read
   * through safeReturnPath, so a crafted sign-in link cannot send anyone off this application.
   */
  const returnPath = safeReturnPath(searchParams.get(RETURN_PATH_PARAM));
  const landingFor = (role: string) => returnPath ?? (role === "admin" ? "/admin" : "/");

  /**
   * Editing either credential drops the second-factor step. Without this, changing the email
   * after being prompted would submit the new account with a code minted for the previous one -
   * a guaranteed failure that also spends a slot in the per-account rate-limit bucket.
   */
  const resetMfa = () => {
    setMfaRequired(false);
    setTotp("");
  };

  const handleLogin = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();

    const email = emailField.current?.value;
    const password = passwordField.current?.value;
    if (!email || !password) {
      toast.error("Please enter email and password");
      return;
    }

    if (mfaRequired && !totp) {
      toast.error("Please enter your authentication code");
      return;
    }

    setIsLoading(true);
    try {
      const response = await appFetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // `totp` is omitted entirely until the server asks for it, so a deployment without MFA
        // sees exactly the request body it saw before.
        body: JSON.stringify(mfaRequired ? { email, password, totp } : { email, password }),
      });

      const data = await response.json();

      if (data.success) {
        // A browser keeps a Secure cookie only on a secure context, so over plain HTTP on a host that is not
        // loopback it can discard the session cookie of a login POST that succeeded. The page's own context
        // decides, so HTTPS terminated at a reverse proxy skips the check (as passkeyPageBlocker does).
        if (window.isSecureContext === false) {
          const session = await appFetch("/api/auth/me", { cache: "no-store" });
          if (!session.ok) {
            toast.error(
              session.status === 401
                ? "Could not start a session over HTTP. Use HTTPS or ask your administrator to set AUTH_COOKIE_SECURE=false for a trusted HTTP-only deployment."
                : "Could not verify your session. Please try again.",
            );
            return;
          }
        }
        toast.success(`Welcome back, ${data.role}!`);
        router.push(landingFor(data.role));
        router.refresh();
      } else if (data.mfaRequired) {
        // The first prompt needs no toast - the code field appearing IS the message, and an error
        // toast would frame a normal step of the flow as a failure. Being asked a second time
        // does mean the code was rejected, and that is worth saying out loud.
        if (mfaRequired) toast.error(data.message);
        setMfaRequired(true);
        setTotp("");
      } else {
        // data.message is the login route's own body ({ success: false, message }); data.error is
        // everything else that can refuse a login POST before or without reaching that body - the
        // proxy's Origin-mismatch 403 (src/proxy.ts) and the shared 429 envelope
        // (createErrorResponse) both carry `error`, not `message`. Without this fallback, a
        // reverse-proxy Host rewrite or a rate-limited legitimate user both see "Invalid email or
        // password" instead of the actionable text naming ALLOWED_ORIGINS or the retry window.
        toast.error(data.message || data.error || "Invalid email or password");
      }
    } catch {
      toast.error("An error occurred. Please try again.");
    } finally {
      setIsLoading(false);
    }
  };

  /**
   * A failed or cancelled passkey only says so: it never submits the password form or tries any
   * other method, so falling back stays the user's own choice.
   */
  const handlePasskeySignIn = async () => {
    setIsLoading(true);
    try {
      const result = await signInWithPasskey();
      if (result.ok) {
        toast.success(`Welcome back, ${result.role}!`);
        router.push(landingFor(result.role));
        router.refresh();
      } else if (result.message !== null) {
        toast.error(result.message);
      }
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="flex min-h-[100dvh] bg-background">
      {/*
        Left Panel - Branding (hidden on mobile).

        Pinned dark with a nested `dark` class, which re-declares the token
        variables for this subtree only: the panel is a designed dark hero — a
        deep gradient, a dot grid at 4% white, a glow, and a heading that is
        literally `text-white` — and following the theme would put white type on a
        white ground. The sign-in half beside it follows the theme normally.
      */}
      <div className="dark hidden lg:flex lg:w-1/2 xl:w-[55%] relative overflow-hidden">
        <div className="absolute inset-0 bg-surface" />
        <div className="absolute inset-0 bg-gradient-to-b from-blue-950/20 via-transparent to-cyan-950/10" />

        {/* Dot grid pattern */}
        <div
          className="absolute inset-0 opacity-[0.04]"
          style={{
            backgroundImage: "radial-gradient(circle at 1px 1px, white 1px, transparent 0)",
            backgroundSize: "32px 32px",
          }}
        />

        {/* Ambient glow orbs — blue accent family */}
        <div className="absolute top-1/4 -left-20 w-80 h-80 bg-brand-tint/[0.07] rounded-full blur-3xl" />
        <div className="absolute bottom-1/3 right-10 w-64 h-64 bg-hue-cyan-tint/[0.05] rounded-full blur-3xl" />

        {/* Right edge separator */}
        <div className="absolute right-0 top-0 bottom-0 w-px bg-fill-strong" />

        {/*
          Content. 32px above and below rather than the 48px at the sides: the column's height is
          the hero's budget at 1366x768 and 1280x800 (#541, pinned by e2e/login.spec.ts). The
          twenty-second showcase entry (#786) wrapped the engine list into a fourth row at 1366x768
          and scrolled the page by 7px; no column gap that still separates the entries keeps it at
          three rows with room for one more, so the 16px came from the padding instead (48 to 40).
          The thirtieth entry wrapped it into a fifth row at 1366x768 and scrolled the
          page to 781px, with the column gap already at its 6px floor (database-showcase.tsx), so
          another 16px comes from the padding (40 to 32).
          The forty-second entry (#1720) wrapped it into a SEVENTH row at 1280x800 and
          scrolled that size to 802px of its 800. The row gap is at 2px and the column gap at its
          6px floor, so the padding pays again, 32 to 24. Swept in a container at the four sizes,
          with only the one lever moved each time: the row gap at 1px leaves 4px of 800 and at 0px
          10px, the padding at 28px leaves 6px, and at 24px it leaves 14 - which is the slack the
          page had at forty-one entries (784 of 800), so the entry after this one is what spends it.
          The full table is in database-showcase.tsx, beside the gaps it compares against.
        */}
        <div className="relative z-10 flex flex-col px-12 py-6 w-full overflow-y-auto">
          {/* Top: Logo */}
          <a
            href="https://libredb.org"
            target="_blank"
            rel="noopener noreferrer"
            className="flex items-center gap-3 group w-fit"
          >
            <div className="flex h-14 w-14 items-center justify-center rounded-xl bg-fill-strong border border-hairline-strong group-hover:bg-fill-strong group-hover:border-hairline-strong transition-all duration-200">
              <LibreDBLogo className="h-9 w-9 text-brand" />
            </div>
            <span className="text-xl font-semibold text-white tracking-tight group-hover:text-brand transition-colors duration-200">
              LibreDB Studio
            </span>
          </a>

          {/*
            Thesis, then evidence, then the proof numbers - three tiers of weight instead of
            six blocks competing at one weight.

            A single `mt-auto` here, and none below: with `mt-auto` on both the middle and
            the bottom group the column split its free space in two, and once the content
            grew past the viewport the two groups closed up against each other and the panel
            simply overflowed the page (measured at 1294px tall in a 900px viewport, which
            pushed the sign-in card itself below the fold). The content now ends with the
            community row, so one auto margin above it is the whole layout.
          */}
          <div className="space-y-6 mt-auto">
            <div className="space-y-4 max-w-xl">
              <h1 className="text-4xl font-bold text-white tracking-tight leading-none">
                The open-source SQL IDE that
                <span className="bg-gradient-to-r from-blue-400 to-cyan-400 bg-clip-text text-transparent">
                  {" "}
                  deploys next to your data
                </span>
              </h1>
              {/*
                No longer "deploy with Docker in seconds": Docker is one of two dozen live
                channels (distribution/channels.yaml), and half of the rest are installers,
                so the old line was both an undercount and a contradiction of the deb, rpm,
                Snap, winget, Homebrew and AppImage packages this project ships.
              */}
              <p className="text-base text-fg-tertiary leading-relaxed">
                Point it at a database you already run. Query, explore and manage every one of them from a single
                workspace.
              </p>
            </div>

            <ConnectionSignature showcase={catalog.showcase} />

            {/*
              The pills and the relatives line are ONE block with an 8px gap, not two
              siblings in the 32px rhythm above. Two reasons, and the second is a measurement:
              the line is the second half of the engine list rather than a fourth claim, so it
              belongs to the pills; and this column had no room to give. At 1280x800 the hero
              measured exactly 800px before this change - zero slack - so every pixel added
              here scrolls the page. Folding the two into one block buys back most of the 32
              the standalone gap would have cost; issue #541 tightened the fold itself from
              12px to 8px to close the overflow the relatives line later reopened.
            */}
            <div className="space-y-2">
              <DatabaseShowcase variant="desktop" showcase={catalog.showcase} />
              <WireCompatibleLine variant="desktop" names={catalog.wireCompatibleNames} />
            </div>

            <HeroProof catalog={catalog} />
          </div>

          {/* `mt-6`, not `mt-8`: the fifth engine name in the agent claim (#1612)
              had to be paid back somewhere, and the page's 800px budget at
              1280x800 (#541) has no slack of its own. The community block's breathing
              room is the largest honest reserve left in this column; 24px still reads
              as a section break below a three-column figure. */}
          <div className="mt-6">
            <CommunitySection variant="desktop" />
          </div>
        </div>
      </div>

      {/* Right Panel - Login Form */}
      <div className="flex w-full lg:w-1/2 xl:w-[45%] items-center justify-center p-4 sm:p-6 lg:p-8">
        <div className="w-full max-w-md space-y-8">
          {/* Mobile branding (visible only on mobile) */}
          <a
            href="https://libredb.org"
            target="_blank"
            rel="noopener noreferrer"
            aria-label="LibreDB Studio website"
            className="flex flex-col items-center gap-4 lg:hidden group"
          >
            <div className="relative">
              <div className="absolute -inset-2 rounded-full bg-brand-tint/20 blur-lg" />
              <div className="relative flex h-20 w-20 items-center justify-center rounded-2xl bg-raised border border-hairline-strong shadow-lg shadow-blue-500/10 group-hover:border-brand-tint/20 transition-all duration-200">
                <LibreDBLogo className="h-12 w-12 text-brand" />
              </div>
            </div>
            <div className="text-center space-y-1">
              <h2 className="text-2xl font-bold tracking-tight group-hover:text-brand transition-colors duration-200">
                LibreDB Studio
              </h2>
              <p className="text-sm text-muted-foreground">Open-source SQL IDE for cloud-native teams</p>
            </div>
          </a>

          <Card className="border-muted-foreground/10 shadow-2xl transition-all duration-300 hover:shadow-primary/5">
            {/* Desktop header inside card */}
            <CardHeader className="space-y-1 text-center pb-6 lg:pt-8">
              <CardTitle className="text-2xl font-bold tracking-tight">
                <span className="hidden lg:inline">Welcome back</span>
                <span className="lg:hidden">Sign in</span>
              </CardTitle>
              <CardDescription className="text-muted-foreground">
                <span className="hidden lg:inline">Sign in to your LibreDB Studio account</span>
                <span className="lg:hidden">Enter your credentials to continue</span>
              </CardDescription>
            </CardHeader>

            <CardContent className="space-y-6">
              {isOpenShift ? (
                <>
                  {oidcError && (
                    <div className="rounded-md border border-destructive/50 bg-destructive/10 p-3 text-sm text-destructive">
                      {openShiftErrorMessage(oidcError)}
                    </div>
                  )}

                  <div className="flex flex-col items-center text-center space-y-3 py-2">
                    <div className="flex h-12 w-12 items-center justify-center rounded-full bg-primary/10">
                      <ShieldCheck className="h-6 w-6 text-primary" />
                    </div>
                    <div className="space-y-1">
                      <p className="text-sm font-medium text-foreground">OpenShift</p>
                      <p className="text-xs text-muted-foreground">Sign in with your OpenShift account</p>
                    </div>
                  </div>

                  <Button
                    className="w-full h-11 text-base font-medium shadow-lg shadow-primary/20 active:scale-[0.98] transition-all gap-2"
                    onClick={() => {
                      setIsLoading(true);
                      // The return path rides through the cluster in the signed state cookie.
                      window.location.href = withBasePath(
                        returnPath === null
                          ? OPENSHIFT_LOGIN_PATH
                          : `${OPENSHIFT_LOGIN_PATH}?${RETURN_PATH_PARAM}=${encodeURIComponent(returnPath)}`,
                      );
                    }}
                    disabled={isLoading}
                  >
                    <ExternalLink className="h-4 w-4" />
                    {isLoading ? "Redirecting..." : "Sign in with OpenShift"}
                  </Button>
                </>
              ) : isOIDC ? (
                <>
                  {oidcError && (
                    <div className="rounded-md border border-destructive/50 bg-destructive/10 p-3 text-sm text-destructive">
                      {oidcErrorMessage(oidcError)}
                    </div>
                  )}

                  <div className="flex flex-col items-center text-center space-y-3 py-2">
                    <div className="flex h-12 w-12 items-center justify-center rounded-full bg-primary/10">
                      <ShieldCheck className="h-6 w-6 text-primary" />
                    </div>
                    <div className="space-y-1">
                      <p className="text-sm font-medium text-foreground">Single Sign-On</p>
                      <p className="text-xs text-muted-foreground">
                        Sign in securely with your organization&apos;s identity provider
                      </p>
                    </div>
                  </div>

                  <Button
                    className="w-full h-11 text-base font-medium shadow-lg shadow-primary/20 active:scale-[0.98] transition-all gap-2"
                    onClick={() => {
                      setIsLoading(true);
                      // The return path rides through the provider in the signed state cookie.
                      window.location.href = withBasePath(
                        returnPath === null
                          ? "/api/auth/oidc/login"
                          : `/api/auth/oidc/login?${RETURN_PATH_PARAM}=${encodeURIComponent(returnPath)}`,
                      );
                    }}
                    disabled={isLoading}
                  >
                    <ExternalLink className="h-4 w-4" />
                    {isLoading ? "Redirecting..." : "Login with SSO"}
                  </Button>

                  {/*
                    One badge, not two. A lone "Encrypted" used to sit beside this one and named no
                    subject - and on the default STORAGE_PROVIDER=local deployment it had no
                    referent beyond the TLS the browser already indicates: credentials live in the
                    browser's localStorage in plaintext by design, and the at-rest AES-256-GCM in
                    src/lib/storage/encryption.ts covers the server store only.
                    "OIDC Protected" survives because it states something this branch actually does.
                  */}
                  <div className="flex items-center justify-center gap-4 pt-2">
                    <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                      <Shield className="h-3 w-3" />
                      <span>OIDC Protected</span>
                    </div>
                  </div>
                </>
              ) : (
                <>
                  <form onSubmit={handleLogin} className="space-y-4">
                    <div className="space-y-2">
                      <Label htmlFor="email">Email</Label>
                      <div className="relative group">
                        <Mail className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground transition-colors group-focus-within:text-primary" />
                        <Input
                          id="email"
                          type="email"
                          autoComplete="username"
                          placeholder="Enter your email"
                          className="pl-10 h-11 transition-all focus:ring-2 focus:ring-primary/20"
                          ref={emailField}
                          onChange={resetMfa}
                          required
                        />
                      </div>
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="password">Password</Label>
                      <div className="relative group">
                        <Lock className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground transition-colors group-focus-within:text-primary" />
                        <Input
                          id="password"
                          type="password"
                          autoComplete="current-password"
                          placeholder="Enter your password"
                          className="pl-10 h-11 transition-all focus:ring-2 focus:ring-primary/20"
                          ref={passwordField}
                          onChange={resetMfa}
                          required
                        />
                      </div>
                    </div>
                    {mfaRequired && (
                      <div className="space-y-2">
                        <Label htmlFor="totp">Authentication code</Label>
                        <div className="relative group">
                          <KeyRound className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground transition-colors group-focus-within:text-primary" />
                          <Input
                            id="totp"
                            name="totp"
                            /*
                             * `text` with an explicit numeric inputMode, not `number`: a number
                             * input strips a leading zero, and one in six codes starts with one.
                             * `one-time-code` is what lets iOS and macOS offer the code from the
                             * paired authenticator without the user leaving the page.
                             */
                            type="text"
                            inputMode="numeric"
                            autoComplete="one-time-code"
                            pattern="[0-9]*"
                            maxLength={6}
                            /*
                             * The field appears mid-flow in response to the user's own submit, so
                             * moving focus to it is what a sighted user expects and what tells a
                             * screen-reader user the form grew a step.
                             */
                            autoFocus
                            placeholder="123456"
                            className="pl-10 h-11 tracking-[0.4em] font-mono transition-all focus:ring-2 focus:ring-primary/20"
                            value={totp}
                            onChange={(e) => setTotp(e.target.value)}
                            required
                          />
                        </div>
                        <p className="text-xs text-muted-foreground">
                          Open your authenticator app and enter the current 6-digit code for this account.
                        </p>
                      </div>
                    )}
                    <Button
                      className="w-full h-11 text-base font-medium shadow-lg shadow-primary/20 active:scale-[0.98] transition-all"
                      type="submit"
                      disabled={!isLive || isLoading}
                    >
                      {isLoading ? "Authenticating..." : mfaRequired ? "Verify code" : "Sign in"}
                    </Button>
                  </form>
                  {passkeyShown && !mfaRequired && (
                    <>
                      <div className="flex items-center gap-3 text-xs text-muted-foreground">
                        <div className="h-px flex-1 bg-border" />
                        <span>or</span>
                        <div className="h-px flex-1 bg-border" />
                      </div>
                      {/* The name must not contain "sign in": E2E tests locate the password submit by it. */}
                      <Button
                        type="button"
                        variant="outline"
                        className="w-full h-11 gap-2"
                        onClick={handlePasskeySignIn}
                        disabled={isLoading}
                      >
                        <Fingerprint className="h-4 w-4" /> Use a passkey
                      </Button>
                    </>
                  )}
                </>
              )}
            </CardContent>

            <CardFooter className="pt-0 pb-6 flex flex-col items-center gap-2">
              <p className="text-xs text-muted-foreground font-medium text-center max-w-[240px]">
                Enterprise-grade security powered by LibreDB Studio Engine
              </p>
              <span className="text-[10px] text-muted-foreground/60 font-mono">
                v{process.env.NEXT_PUBLIC_APP_VERSION}
              </span>
            </CardFooter>
          </Card>

          {/*
            Mobile showcase: the same three derived sources as the hero, condensed. The
            deploy block collapses to one line and the agent claim to its own paragraph -
            these tokens follow the viewer's theme, unlike the pinned-dark hero above.
          */}
          <div className="lg:hidden space-y-4">
            <DatabaseShowcase variant="mobile" showcase={catalog.showcase} />
            <WireCompatibleLine variant="mobile" names={catalog.wireCompatibleNames} />
            {/*
              The same three claims the desktop hero makes, joined into one line rather than
              re-worded for mobile: `heroClaims` is the single source, so a change to the
              agent copy cannot land on one surface and miss the other.
            */}
            <p
              data-testid="agent-claim"
              className="text-[10px] text-center text-muted-foreground leading-relaxed select-none"
            >
              {claims.map((claim) => `${claim.value} ${claim.unit}`).join(" · ")}: {agentClaimDetail}
            </p>
            <CommunitySection variant="mobile" />
          </div>
        </div>
      </div>
    </div>
  );
}

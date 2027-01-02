"use client";

import { CHANGES_KEPT } from "@/lib/storage/sign-out";
import { usePathname, useRouter } from "next/navigation";
import { type ReactNode, useRef, useState } from "react";
import { AdminLink, type AdminWay, AdminWayContext } from "@/components/admin/AdminLink";
import { type EndedSession, endSession } from "@/components/admin/end-session";
import { EnginesNotice } from "@/components/admin/engines/EnginesNotice";
import { EngineTicksProvider, useEngineTicks } from "@/components/admin/engines/EngineTicks";
import { LeaveConfirm } from "@/components/admin/settings/LeaveConfirm";
import { SettingsDraftsProvider, useSettingsDrafts } from "@/components/admin/settings/SettingsDrafts";
import { useStorageOwners } from "@/components/admin/storage-owners/use-storage-owners";
import { Button } from "@/components/ui/button";
import {
  LogOut,
  ArrowLeft,
  LayoutDashboard,
  Wrench,
  Activity,
  Shield,
  FileText,
  Users,
  Package,
  FolderKey,
  Settings,
} from "lucide-react";
import { toast } from "sonner";
import { heldWorkspaceOwner, reportSessionEnded, reportWorkspaceOwnerMismatch } from "@/lib/config/base-path";
import { readSignedInOwner, SessionEndedError } from "@/lib/storage/workspace-owner";
import { cn } from "@/lib/utils";
import { ADMIN_SECTIONS, adminSectionFromPathname, adminSectionPath, type AdminSection } from "@/lib/admin-sections";

const SECTION_NAV: Record<AdminSection, { label: string; icon: typeof LayoutDashboard }> = {
  overview: { label: "Overview", icon: LayoutDashboard },
  operations: { label: "Operations", icon: Wrench },
  monitoring: { label: "Monitoring", icon: Activity },
  security: { label: "Security", icon: Shield },
  accounts: { label: "Accounts", icon: Users },
  "storage-owners": { label: "Storage owners", icon: FolderKey },
  audit: { label: "Audit", icon: FileText },
  providers: { label: "Engines", icon: Package },
  settings: { label: "Settings", icon: Settings },
};

interface AdminDashboardProps {
  children: ReactNode;
}

/** The frame of Admin. It stays while its sections come and go, and so does what is typed or ticked in them. */
export default function AdminDashboard({ children }: AdminDashboardProps) {
  return (
    <SettingsDraftsProvider>
      <EngineTicksProvider>
        <AdminFrame>{children}</AdminFrame>
      </EngineTicksProvider>
    </SettingsDraftsProvider>
  );
}

/** What is not saved, as the question before leaving starts, or null. */
function unsaved(hasDrafts: boolean, hasTicks: boolean): string | null {
  if (hasDrafts && hasTicks) return "What you typed on Settings and ticked under Engines";
  if (hasDrafts) return "What you typed on Settings";
  return hasTicks ? "What you ticked under Engines" : null;
}

function AdminFrame({ children }: AdminDashboardProps) {
  const router = useRouter();
  const pathname = usePathname();
  const activeSection = adminSectionFromPathname(pathname);
  const { view: owners } = useStorageOwners();
  // Only OIDC sign-in with a server store has earlier keys; a read that failed keeps the link, whose page says why.
  const ownersKept = owners.kind === "ready" || owners.kind === "failed";
  const sections = ADMIN_SECTIONS.filter((section) => section !== "storage-owners" || ownersKept);

  const settings = useSettingsDrafts();
  const ticks = useEngineTicks();
  const hasDrafts = Object.keys(settings.drafts).length > 0;
  const notSaved = unsaved(hasDrafts, ticks.held !== null);
  const [asked, setAsked] = useState<"editor" | "logout" | null>(null);
  /** Counts what was clicked to go somewhere, so that a late answer about an earlier click opens nothing. */
  const clicks = useRef(0);

  function discard() {
    settings.discard();
    ticks.discard();
  }

  function goToEditor() {
    discard();
    router.push("/");
  }

  const handleLogout = async () => {
    let ended: EndedSession;
    try {
      ended = await endSession();
    } catch {
      toast.error("Failed to logout");
      return;
    }
    discard();
    toast.success("Logged out successfully", ended.changesKept ? { description: CHANGES_KEPT } : undefined);

    if (ended.redirectUrl !== null) {
      window.location.href = ended.redirectUrl;
    } else {
      router.push("/login");
      router.refresh();
    }
  };

  function leave(way: "editor" | "logout") {
    setAsked(null);
    if (way === "editor") goToEditor();
    else void handleLogout();
  }

  /**
   * Opens another section while something typed on Settings is not saved. Without a session the server answers with the
   * sign-in page in place of Admin, so that is asked first, and an ended one is said where the person is. Another
   * account takes the page away, as the gate around it does.
   */
  async function openSection(section: AdminSection) {
    const click = ++clicks.current;
    try {
      const signedIn = await readSignedInOwner();
      if (signedIn !== heldWorkspaceOwner()) return reportWorkspaceOwnerMismatch();
    } catch (error) {
      if (error instanceof SessionEndedError) return void reportSessionEnded();
      // Not knowing the account says nothing about the session: the section says itself what it cannot read.
    }
    if (click === clicks.current) router.push(adminSectionPath(section));
  }

  /** Leaves Admin, which asks first while something is not saved. */
  function askToLeave(way: "editor" | "logout") {
    clicks.current++;
    if (notSaved !== null) setAsked(way);
    else leave(way);
  }

  /**
   * A link goes by itself while nothing is typed or ticked; otherwise it goes the ways above. Ticks are quickly made
   * again, so for them alone a section opens without asking for the session.
   */
  function takeOver(to: AdminWay): boolean {
    if (!hasDrafts && !(to === "editor" && notSaved !== null)) return false;
    if (to === "editor") askToLeave(to);
    else void openSection(to);
    return true;
  }

  return (
    <AdminWayContext.Provider value={takeOver}>
      <div className="min-h-screen bg-surface flex flex-col">
        {asked !== null && notSaved !== null && (
          <LeaveConfirm
            what={notSaved}
            action={asked === "editor" ? "Open the editor" : "Log out"}
            onLeave={() => leave(asked)}
            onStay={() => setAsked(null)}
          />
        )}
        <header className="border-b border-hairline bg-surface">
          <div className="mx-auto max-w-7xl px-4 sm:px-6 py-3 flex items-center justify-between">
            <div className="space-y-0.5">
              <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-fg">Admin Dashboard</h1>
              <p className="text-xs text-fg-muted">Manage your application and infrastructure.</p>
            </div>
            <div className="flex gap-2">
              <Button
                variant="outline"
                size="sm"
                className="border-hairline-strong dark:border-hairline-strong text-fg-tertiary hover:text-fg"
                // As the links below: a narrow window hides the word.
                aria-label="Editor"
                onClick={() => askToLeave("editor")}
              >
                <ArrowLeft className="mr-2 h-3.5 w-3.5" />
                <span className="hidden sm:inline">Editor</span>
              </Button>
              <Button
                variant="outline"
                size="sm"
                className="border-danger-tint/20 dark:border-danger-tint/20 text-danger hover:bg-danger-tint/10 dark:hover:bg-danger-tint/10 hover:text-danger-bright"
                aria-label="Logout"
                onClick={() => askToLeave("logout")}
              >
                <LogOut className="mr-2 h-3.5 w-3.5" />
                <span className="hidden sm:inline">Logout</span>
              </Button>
            </div>
          </div>
        </header>

        <div className="border-b border-hairline bg-surface">
          <div className="mx-auto max-w-7xl px-4 sm:px-6">
            <nav
              aria-label="Admin sections"
              className="h-11 flex items-center gap-0 w-full justify-start overflow-x-auto"
            >
              {sections.map((section) => {
                const { label, icon: Icon } = SECTION_NAV[section];
                const isActive = activeSection === section;
                return (
                  <AdminLink
                    key={section}
                    to={section}
                    // Below 640 pixels the label is not drawn, and the link would have no name.
                    aria-label={label}
                    aria-current={isActive ? "page" : undefined}
                    className={cn(
                      // whitespace-nowrap keeps the longest labels on one line inside the
                      // h-11 row; the nav's overflow-x-auto then scrolls instead of wrapping.
                      "flex flex-1 items-center justify-center gap-2 px-3 sm:px-4 h-11 border-b-2 text-xs sm:text-sm whitespace-nowrap transition-colors",
                      "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand/60",
                      isActive ? "border-brand text-brand" : "border-transparent text-fg-muted hover:text-fg-secondary",
                    )}
                  >
                    <Icon className="h-4 w-4" strokeWidth={1.5} />
                    <span className="hidden sm:inline">{label}</span>
                  </AdminLink>
                );
              })}
            </nav>
          </div>
        </div>

        {/* The bar of Engines sticks to the nearest box that could scroll, which has to be the window. */}
        <div className={cn("flex-1", activeSection !== "providers" && "overflow-auto")}>
          {activeSection !== "providers" && <EnginesNotice />}
          {children}
        </div>
      </div>
    </AdminWayContext.Provider>
  );
}

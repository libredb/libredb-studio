"use client";

/**
 * The claim a page is rendered for: the storage mode, and in server mode the account the browser copy belongs to
 * (`WorkspaceClaim`, src/lib/storage/workspace-owner.ts).
 *
 * `WorkspaceOwnerGate` reads the storage mode once, claims the copy, and renders its page inside a
 * `WorkspaceClaimValue`; `useWorkspaceClaim` reads it, so the editor's sync works from the same answer as the gate and
 * never reads the mode a second time. The context holds no default claim: a reader rendered outside a gate is refused
 * by name, never answered with a guessed mode. The claim object is fixed for the life of its value, so an effect that
 * lists it among its dependencies runs once.
 */
import { createContext, createElement, type ReactNode, useContext } from "react";
import type { WorkspaceClaim } from "@/lib/storage/workspace-owner";

const WorkspaceClaimContext = createContext<WorkspaceClaim | null>(null);

/** A reader of the workspace claim rendered outside a `WorkspaceClaimValue`. */
export class WorkspaceClaimOutsideGateError extends Error {
  constructor() {
    super(
      "useWorkspaceClaim was called outside a workspace owner gate: every page that reads this browser's workspace renders inside WorkspaceOwnerGate, so this is a defect of the calling component's place.",
    );
    this.name = "WorkspaceClaimOutsideGateError";
  }
}

/** Renders `children` with `claim` as the page's workspace claim. `WorkspaceOwnerGate` renders it. */
export function WorkspaceClaimValue({ claim, children }: { claim: WorkspaceClaim; children: ReactNode }): ReactNode {
  return createElement(WorkspaceClaimContext.Provider, { value: claim }, children);
}

/**
 * The claim the page is rendered for.
 *
 * @throws {WorkspaceClaimOutsideGateError} Outside a `WorkspaceClaimValue`.
 */
export function useWorkspaceClaim(): WorkspaceClaim {
  const claim = useContext(WorkspaceClaimContext);
  if (claim === null) throw new WorkspaceClaimOutsideGateError();
  return claim;
}

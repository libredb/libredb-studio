/**
 * What this browser remembers of the agent's conversations (#3891): which one is open on each database, what
 * the agent may do on each connection, what the questions on each database are limited to, and the question that is not sent yet. The conversation itself is the server's and is never kept here.
 *
 * Every value names the person it belongs to, because two people can use one browser one after the other: a value of
 * somebody else is read as none. A sign-out removes the keys as well (`local-storage.ts`).
 */
import type { AgentAttachment } from "@/lib/agent/attachments";
import { isAgentPermission } from "@/lib/agent/permission";
import type { AgentPermission } from "@/lib/agent/types";
import { isRecord } from "@/lib/is-record";
import {
  AGENT_CONTAINERS_KEY_PREFIX,
  AGENT_CONVERSATION_KEY_PREFIX,
  AGENT_DRAFT_KEY_PREFIX,
  AGENT_PERMISSION_KEY_PREFIX,
  holdsAccountWorkspace,
} from "@/lib/storage/local-storage";
import type { ContainerChoice } from "./chosen-containers";
import type { ConversationPlace } from "./conversation-wire";

/** A database's part of a key. The connection's id is encoded, so no database's name can read as another place. */
const placeKey = ({ connectionId, catalog }: ConversationPlace): string =>
  `${encodeURIComponent(connectionId)}${catalog === undefined ? "" : `/${encodeURIComponent(catalog)}`}`;

/** What `person` stored under `key`, null for nobody's, somebody else's, and a store that cannot be read. */
function stored(store: () => Storage, key: string, person: string | null): Record<string, unknown> | null {
  if (person === null) return null;
  try {
    const value: unknown = JSON.parse(store().getItem(key) ?? "null");
    return isRecord(value) && value.person === person ? value : null;
  } catch {
    return null;
  }
}

/** Stores `value` for `person`, or removes the key for null. A browser that refuses costs the memory and nothing else. */
function store(
  storage: () => Storage,
  key: string,
  person: string | null,
  value: Record<string, unknown> | null,
): void {
  try {
    if (person === null || !holdsAccountWorkspace()) return;
    if (value === null) storage().removeItem(key);
    else storage().setItem(key, JSON.stringify({ person, ...value }));
  } catch {
    // Storage is blocked or full: the conversation is still on the server, and History has it.
  }
}

const local = () => localStorage;
const session = () => window.sessionStorage;

export function rememberedConversation(person: string | null, place: ConversationPlace): string | null {
  const id = stored(local, `${AGENT_CONVERSATION_KEY_PREFIX}${placeKey(place)}`, person)?.id;
  return typeof id === "string" ? id : null;
}

/** Remembers the conversation that is open on `place`, or with null that none is. */
export function rememberConversation(person: string | null, place: ConversationPlace, id: string | null): void {
  store(local, `${AGENT_CONVERSATION_KEY_PREFIX}${placeKey(place)}`, person, id === null ? null : { id });
}

const permissionKey = (connectionId: string): string =>
  `${AGENT_PERMISSION_KEY_PREFIX}${encodeURIComponent(connectionId)}`;

/** What the person lets the agent do on each connection. Only a choice the browser did not keep is held here. */
export class ChosenPermissions {
  private readonly held = new Map<string, AgentPermission>();

  /** Null while the person has chosen none on this connection. */
  read(person: string | null, connectionId: string): AgentPermission | null {
    const kept = stored(local, permissionKey(connectionId), person)?.permission;
    return this.held.get(connectionId) ?? (isAgentPermission(kept) ? kept : null);
  }

  write(person: string | null, connectionId: string, permission: AgentPermission): void {
    this.held.delete(connectionId);
    store(local, permissionKey(connectionId), person, { permission });
    if (this.read(person, connectionId) !== permission) this.held.set(connectionId, permission);
  }
}

const isNonEmptyList = (value: unknown): value is readonly unknown[] => Array.isArray(value) && value.length > 0;

const isChoice = (value: unknown): value is readonly (readonly string[])[] =>
  isNonEmptyList(value) &&
  value.every((path) => isNonEmptyList(path) && path.every((part) => typeof part === "string" && part !== ""));

/** What each person limits their questions on each database to. Only a choice the browser did not keep is held here. */
export class ChosenContainers {
  private readonly held = new Map<string, ContainerChoice>();
  /** The last choice that was read of each key, by its text, so that the same one is answered as the same object. */
  private readonly known = new Map<string, { readonly text: string; readonly choice: ContainerChoice }>();

  /** Null while the questions are not limited. */
  read(person: string | null, place: ConversationPlace): ContainerChoice {
    const key = `${AGENT_CONTAINERS_KEY_PREFIX}${placeKey(place)}`;
    const own = JSON.stringify([person, key]);
    const held = this.held.get(own);
    if (held !== undefined) return held;
    const kept = stored(local, key, person)?.containers;
    const choice = isChoice(kept) ? kept : null;
    const text = JSON.stringify(choice);
    const known = this.known.get(own);
    if (known?.text === text) return known.choice;
    this.known.set(own, { text, choice });
    return choice;
  }

  write(person: string | null, place: ConversationPlace, choice: ContainerChoice): void {
    const key = `${AGENT_CONTAINERS_KEY_PREFIX}${placeKey(place)}`;
    const own = JSON.stringify([person, key]);
    this.held.delete(own);
    store(local, key, person, choice === null ? null : { containers: choice });
    if (JSON.stringify(this.read(person, place)) !== JSON.stringify(choice)) this.held.set(own, choice);
  }
}

/** A question that is not sent yet. */
export interface Draft {
  readonly text: string;
  readonly attachments: readonly AgentAttachment[];
}

export const EMPTY_DRAFT: Draft = Object.freeze({ text: "", attachments: [] });

/** Where a draft is kept: with its conversation, or with the database while its conversation has no question yet. */
export const draftKey = (conversationId: string | null, place: ConversationPlace): string =>
  conversationId === null ? `new:${placeKey(place)}` : conversationId;

/** Those who are told of a change. */
export class Listeners {
  private readonly held = new Set<() => void>();

  tell(): void {
    for (const listener of this.held) listener();
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.held.add(listener);
    return () => {
      this.held.delete(listener);
    };
  };
}

/** The drafts of this tab. They live here, so they outlast the panel, and in the tab's own store for a reload. */
export class Drafts extends Listeners {
  private readonly drafts = new Map<string, Draft>();

  read(person: string | null, key: string): Draft {
    const held = this.drafts.get(key);
    if (held !== undefined) return held;
    const value = stored(session, `${AGENT_DRAFT_KEY_PREFIX}${key}`, person);
    // Only this file writes the value, and always whole, so its text says that the rest is there.
    const draft = typeof value?.text === "string" ? (value as unknown as Draft) : EMPTY_DRAFT;
    // Nobody's draft is not kept: it is read again once it is known who is signed in.
    if (person !== null) this.drafts.set(key, draft);
    return draft;
  }

  write(person: string | null, key: string, draft: Draft): void {
    this.drafts.set(key, draft);
    const { text, attachments } = draft;
    const empty = text === "" && attachments.length === 0;
    store(session, `${AGENT_DRAFT_KEY_PREFIX}${key}`, person, empty ? null : { text, attachments });
    this.tell();
  }
}

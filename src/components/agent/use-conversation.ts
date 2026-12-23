"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import type { Draft } from "./conversation-memory";
import { type ConversationSettings, ConversationStore } from "./conversation-store";
import type { ConversationShown } from "./conversation-turns";

/**
 * The agent's conversation, called once in the shell above both of the panel's places, so that a change of width loses
 * nothing of it (#3891). The shell does not render when an answer grows: only what reads `useShownConversation` does.
 */
export function useConversation(settings: ConversationSettings): ConversationStore {
  const [store] = useState(() => new ConversationStore(settings));
  // Before `mount` in the order of effects, so the first conversation is read for the person who is known by then.
  useEffect(() => {
    store.use(settings);
  }, [store, settings]);
  useEffect(() => store.mount(), [store]);
  return store;
}

export const useShownConversation = (store: ConversationStore): ConversationShown =>
  useSyncExternalStore(store.subscribe, store.snapshot, store.snapshot);

export const useDraft = (store: ConversationStore): Draft =>
  useSyncExternalStore(store.subscribeToDraft, store.draft, store.draft);

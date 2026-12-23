"use client";

import { useLayoutEffect, useState, useSyncExternalStore } from "react";
import type { Draft } from "./conversation-memory";
import { type ConversationSettings, ConversationStore } from "./conversation-store";
import type { ConversationShown } from "./conversation-turns";

/**
 * The agent's conversation, called once in the shell above both of the panel's places, so that a change of width loses
 * nothing of it (#3891). The shell does not render when an answer grows: only what reads `useShownConversation` does.
 */
export function useConversation(settings: ConversationSettings): ConversationStore {
  const [store] = useState(() => new ConversationStore(settings));
  // In the commit that shows the box, because a person can type before the effects that follow it have run. Before
  // `mount` in their order, so the first conversation is read for the person who is known by then.
  useLayoutEffect(() => {
    store.use(settings);
  }, [store, settings]);
  useLayoutEffect(() => store.mount(), [store]);
  return store;
}

export const useShownConversation = (store: ConversationStore): ConversationShown =>
  useSyncExternalStore(store.subscribe, store.snapshot, store.snapshot);

export const useDraft = (store: ConversationStore): Draft =>
  useSyncExternalStore(store.subscribeToDraft, store.draft, store.draft);

import type { KeyboardEvent } from "react";

/** Safari ends a composition before the Enter that ended it, and still marks that Enter with this code. */
const COMPOSING_KEY_CODE = 229;

/** Whether a key belongs to a word that is being composed, so that an Enter ends the word and sends nothing. */
export const isComposing = ({ nativeEvent, keyCode }: KeyboardEvent): boolean =>
  nativeEvent.isComposing || keyCode === COMPOSING_KEY_CODE;

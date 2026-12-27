const TOUCH_KEYBOARD = "(hover: none) and (pointer: coarse)";

/** Whether the keyboard is one on the glass, which has no Shift+Enter and covers half of the page. */
export const onTouchKeyboard = (): boolean => window.matchMedia(TOUCH_KEYBOARD).matches;

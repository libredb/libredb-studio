import { type RefObject, useCallback, useEffect, useRef, useState } from "react";

/** How far from the end still counts as the end: a line of text. */
const END_PX = 24;

export interface FollowedEnd {
  readonly scroller: RefObject<HTMLDivElement | null>;
  readonly content: RefObject<HTMLDivElement | null>;
  readonly atEnd: boolean;
  readonly onScroll: () => void;
  readonly toEnd: () => void;
}

/**
 * Keeps the end of a growing text in view while the reader is there, and leaves a reader who went up alone. One
 * observer sees both the text that grows and the box that shrinks, as it does over a keyboard on the glass.
 */
export function useFollowEnd(): FollowedEnd {
  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const follows = useRef(true);
  const lastTop = useRef(0);
  const [atEnd, setAtEnd] = useState(true);

  const toEnd = useCallback(() => {
    const box = scroller.current;
    if (box === null) return;
    box.scrollTop = box.scrollHeight;
    lastTop.current = box.scrollTop;
    follows.current = true;
    setAtEnd(true);
  }, []);

  useEffect(() => {
    const [box, text] = [scroller.current, content.current];
    if (box === null || text === null) return;
    const observer = new ResizeObserver(() => {
      if (follows.current) toEnd();
      else setAtEnd(box.scrollHeight - box.scrollTop - box.clientHeight <= END_PX);
    });
    observer.observe(box);
    observer.observe(text);
    return () => observer.disconnect();
  }, [toEnd]);

  const onScroll = useCallback(() => {
    const box = scroller.current;
    if (box === null) return;
    const isAtEnd = box.scrollHeight - box.scrollTop - box.clientHeight <= END_PX;
    // Text that grew between the scrolling to the end and this event is no reader who went up.
    const wentUp = box.scrollTop < lastTop.current;
    lastTop.current = box.scrollTop;
    if (isAtEnd || wentUp) follows.current = isAtEnd;
    setAtEnd(follows.current);
  }, []);

  return { scroller, content, atEnd, onScroll, toEnd };
}

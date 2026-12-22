/**
 * Draws a message Studio did not write, whatever its length: three lines of it, with the whole of it in the `title`
 * (#3765, #3832). A schema read fails with whatever the host or the engine answered, a whole error page included, and
 * drawn whole it pushed the controls beside it out of the window.
 *
 * It starts on a line of its own, under the sentence the caller leads with, and takes the caller's colour. The clamp sets
 * the span's `display`, so no `block` beside it.
 */
export function BoundedMessage({ message }: { message: string }) {
  return (
    <span title={message} className="line-clamp-3 break-words">
      {message}
    </span>
  );
}

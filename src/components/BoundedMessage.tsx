/**
 * Draws the message of a failed read, whatever its length: six lines of it, with the whole of it in the `title`
 * (#3765, #3832). A schema read fails with whatever Studio's server, the host or the engine answered, a whole error page
 * included, and drawn whole it pushed the controls beside it out of the window.
 *
 * Six lines, because the server's own refusals end with what to do: the longest measured, the 264 characters of
 * `assertReadOnlyHonoured` (src/lib/db/open-check.ts), take six in the toast and in Schema Diff at 390 px. A whole error
 * page cut there still leaves Try again in view.
 *
 * It starts on a line of its own, under the sentence the caller leads with, and takes the caller's colour. The clamp sets
 * the span's `display`, so no `block` beside it.
 */
export function BoundedMessage({ message }: { message: string }) {
  return (
    <span title={message} className="line-clamp-6 break-words">
      {message}
    </span>
  );
}

import type { ComponentProps, MouseEvent } from "react";

/**
 * A link to another place of the page: the element with the id `place`, which comes into view and takes the keyboard.
 * It does so itself, because the browser would make a history entry the router does not know: going back to it later
 * changes the address and leaves the section that is shown.
 */
export function PlaceLink({
  place,
  children,
  ...props
}: Omit<ComponentProps<"a">, "href" | "onClick"> & { readonly place: string }) {
  function go(event: MouseEvent) {
    // For a new tab or window the browser follows the address.
    if (event.ctrlKey || event.metaKey || event.shiftKey) return;
    event.preventDefault();
    const target = document.getElementById(place);
    target?.scrollIntoView();
    target?.focus({ preventScroll: true });
  }

  return (
    <a {...props} href={`#${place}`} onClick={go}>
      {children}
    </a>
  );
}

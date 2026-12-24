"use client";

import Link from "next/link";
import { type ComponentProps, createContext, useContext } from "react";
import { type AdminSection, adminSectionPath } from "@/lib/admin-sections";

/** Where a link inside Admin leads: to one of its sections, or out of it to the editor. */
export type AdminWay = AdminSection | "editor";

/**
 * Takes a way over from the link that leads there, and answers whether it did. The frame of Admin gives its own, which
 * asks first while something typed on Settings is not saved; outside the frame every link goes by itself.
 */
export const AdminWayContext = createContext<(to: AdminWay) => boolean>(() => false);

type AdminLinkProps = Omit<ComponentProps<typeof Link>, "href" | "onNavigate"> & {
  readonly to: AdminWay;
};

/** Every link inside Admin that keeps the page; about a link that loads it anew the browser asks by itself. */
export function AdminLink({ to, ...props }: AdminLinkProps) {
  const takeOver = useContext(AdminWayContext);
  return (
    <Link
      {...props}
      href={to === "editor" ? "/" : adminSectionPath(to)}
      onNavigate={(event) => {
        if (takeOver(to)) event.preventDefault();
      }}
    />
  );
}

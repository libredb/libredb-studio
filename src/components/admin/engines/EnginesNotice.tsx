import { useEffect, useState } from "react";
import { AdminLink } from "@/components/admin/AdminLink";
import { BOX } from "@/components/admin/settings/SettingsNotices";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { requestEngines } from "./engines-request";
import { noticeText } from "./engines-texts";
import { isNoticePutAway, putNoticeAway } from "./notice-put-away";

/**
 * On every section of Admin but Engines, for a server nobody chose engines for: that all of them are in use and that
 * fewer can be. It asks once while it stands, and a server that does not answer is one that says nothing here.
 */
export function EnginesNotice() {
  const [text, setText] = useState<string | null>(null);

  useEffect(() => {
    if (isNoticePutAway()) return;
    let isGone = false;
    void (async () => {
      const read = await requestEngines();
      if (!isGone && read.ok) setText(noticeText(read.body));
    })();
    return () => {
      isGone = true;
    };
  }, []);

  if (text === null) return null;
  return (
    <div className="mx-auto w-full max-w-7xl px-4 pt-4 sm:px-6">
      <section
        aria-label="Engines in use"
        className={cn(
          BOX,
          "flex flex-wrap items-center gap-3 space-y-0 border-hairline-strong bg-panel text-fg-secondary",
        )}
      >
        <p className="min-w-0 flex-1 basis-80">{text}</p>
        <div className="flex gap-2">
          <Button asChild size="sm" className="h-11 sm:h-8">
            <AdminLink to="providers">Choose engines</AdminLink>
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-11 sm:h-8"
            onClick={() => {
              putNoticeAway();
              setText(null);
            }}
          >
            Dismiss
          </Button>
        </div>
      </section>
    </div>
  );
}

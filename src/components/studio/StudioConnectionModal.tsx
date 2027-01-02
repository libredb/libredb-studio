"use client";

import { ConnectionModal, type StudioConnectionModalProps } from "@/components/ConnectionModal";
import { AddingAnnouncements, PastedEngine, UnusedEngines } from "@/components/engines-not-in-use/UnusedEngines";
import { useEngineCatalog } from "@/hooks/use-client-catalog";
import { useEngineAdding } from "@/hooks/use-engine-adding";

/**
 * The connection dialog of Studio's own editor: an administrator finds the engines not in use in it and adds one there.
 * What was read and what was added is held here, so it lasts as long as the dialog is open and is read anew after that.
 */
export function StudioConnectionModal({
  isAdmin,
  ...props
}: Omit<StudioConnectionModalProps, "unusedEngines"> & { isAdmin: boolean }) {
  const { notInUse = [] } = useEngineCatalog();
  const adding = useEngineAdding();
  const unusedEngines =
    isAdmin && notInUse.length > 0
      ? {
          list: (query: string) => <UnusedEngines adding={adding} unused={notInUse} query={query} />,
          pasted: (engine: string) => <PastedEngine adding={adding} unused={notInUse} engine={engine} />,
          announcements: <AddingAnnouncements adding={adding} unused={notInUse} />,
        }
      : undefined;
  return <ConnectionModal {...props} unusedEngines={unusedEngines} />;
}

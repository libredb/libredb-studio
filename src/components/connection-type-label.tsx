import { useEngineCatalog } from "@/hooks/use-client-catalog";
import { type EngineRefusal, engineOf, engineRefusal } from "@/lib/catalog/client-catalog";
import { enginePresentation } from "@/lib/engine-presentation";
import { cn } from "@/lib/utils";

/** The refusal's word, with its sentence as its title and as screen-reader text, as the sidebar row draws it. */
function Marker({ refusal, className }: { refusal: EngineRefusal; className?: string }) {
  const { word, sentence } = refusal;
  return (
    <span className={cn("text-xs font-medium text-muted-foreground", className)} title={sentence}>
      {word}
      <span className="sr-only">: {sentence}</span>
    </span>
  );
}

/**
 * The marker a picker outside the editor draws beside a connection whose type no served engine has (FND-1, or an
 * engine only refused packages name or one not in use, with the server's sentence), and nothing for a connection of a
 * served engine.
 */
export function UnavailableTypeMarker({ type, className }: { type: unknown; className?: string }) {
  const refusal = engineRefusal(useEngineCatalog(), type);
  return refusal === null ? null : <Marker refusal={refusal} className={className} />;
}

/**
 * A picker entry's type: the engine's icon and declared display name for a served engine, otherwise the
 * refusal's marker. The raw value of a type no served engine has is never rendered, so one that is not text cannot
 * throw in render. `className` styles the icon and label only: the marker is drawn at every width, since it is the one
 * sign that the entry cannot be opened.
 */
export function ConnectionTypeLabel({ type, className }: { type: unknown; className?: string }) {
  const engine = engineOf(useEngineCatalog(), type);
  // A value no served engine has is refused by the catalog's gate, so the marker draws its refusal.
  if (engine === null) return <UnavailableTypeMarker type={type} />;
  const { icon: Icon, label } = enginePresentation(engine);
  return (
    <span className={cn("inline-flex items-center gap-1 text-xs text-muted-foreground", className)}>
      <Icon aria-hidden="true" className="w-3 h-3" />({label})
    </span>
  );
}

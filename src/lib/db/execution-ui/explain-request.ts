/**
 * The engine an explain request names: the view's connection type, or none when the view has no connection open, so
 * `""` names none too and the request carries no `databaseType`.
 */
export function explainRequestEngine(databaseType: string | undefined): string | undefined {
  return databaseType || undefined;
}

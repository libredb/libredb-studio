// A copy of Studio's src/lib/db/vector/float32.ts at 573a67f6e with its imports pointed at the package; stage 1b of the
// Weaviate move deletes it when #2924 publishes it as `@libredb/provider-sdk/vector`, and it is never merged as a copy.
/**
 * Whether a number survives as a finite float32 (vector-family spec 3.3): `1e39` is finite as a double and
 * infinite once rounded to the float32 that reaches the wire.
 */
export function isFiniteFloat32(value: number): boolean {
  return Number.isFinite(Math.fround(value));
}

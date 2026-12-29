/**
 * One table built from several owners' rows, where no name may be said twice (#1821).
 *
 * A table keyed by a global name, such as a refusal code or a verifier id, is the union of the core's rows and the
 * language packs' rows. A pack row that shadowed a core row would change what the core says without either side
 * seeing it, so a collision is a load-time error naming the table and the key rather than a silent overwrite.
 *
 * A leaf with no imports, so client and server modules alike may build their tables with it.
 */

/** The intersection of every record in a tuple, so a merge keeps each owner's keys in its type. */
type Merged<R extends readonly object[]> = R extends readonly [infer Head, ...infer Tail extends readonly object[]]
  ? Head & Merged<Tail>
  : unknown;

/** The frozen union of `records`, keys in the order given; throws `${what}: ${key} is registered twice` on a collision. */
export function mergeDisjoint<const R extends readonly object[]>(records: R, what: string): Readonly<Merged<R>> {
  const merged: Record<string, unknown> = {};
  for (const record of records) {
    for (const [key, value] of Object.entries(record)) {
      if (Object.hasOwn(merged, key)) throw new Error(`${what}: ${key} is registered twice`);
      merged[key] = value;
    }
  }
  return Object.freeze(merged) as Readonly<Merged<R>>;
}

/** The intersection of the members of a union, so a merge over a record's values keeps each value's keys in its type. */
type Intersection<U> = (U extends unknown ? (member: U) => void : never) extends (member: infer I) => void
  ? I
  : unknown;

/**
 * The frozen union of member `member` of every value of `owners`, in the record's key order, typed as the intersection
 * of each owner's member, so each owner's keys stay in the merged table's type; throws as `mergeDisjoint` does.
 */
export function mergeDisjointMembers<
  const Owners extends Readonly<Record<string, object>>,
  const Member extends keyof Owners[keyof Owners],
>(owners: Owners, member: Member, what: string): Readonly<Intersection<Owners[keyof Owners][Member]>> {
  return mergeDisjoint(
    Object.values(owners).map((owner) => (owner as Owners[keyof Owners])[member] as object),
    what,
  ) as Readonly<Intersection<Owners[keyof Owners][Member]>>;
}

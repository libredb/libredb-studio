/**
 * Every text a thrown error or an answer carries, for the tests that hold a credential out of everything the package
 * hands outward: the value itself when it is text, and, through any object, each own property's value (enumerable or
 * not, symbol keys included), its `message`, `stack` and `cause`, recursively, each object read once.
 */
function textsCarriedBy(value: unknown): string[] {
  const texts: string[] = [];
  const seen = new Set<object>();
  const visit = (item: unknown): void => {
    if (typeof item === "string") {
      texts.push(item);
      return;
    }
    if (typeof item === "number" || typeof item === "bigint" || typeof item === "boolean") {
      texts.push(String(item));
      return;
    }
    if ((typeof item !== "object" && typeof item !== "function") || item === null || seen.has(item)) return;
    seen.add(item);
    if (item instanceof Error) {
      visit(item.message);
      visit(item.stack);
      visit(item.cause);
    }
    for (const key of Reflect.ownKeys(item)) {
      const descriptor = Object.getOwnPropertyDescriptor(item, key);
      if (descriptor !== undefined && "value" in descriptor) visit(descriptor.value);
    }
  };
  visit(value);
  return texts;
}

/** Whether `value` carries `text` anywhere `textsCarriedBy` reads. */
export function carries(value: unknown, text: string): boolean {
  return textsCarriedBy(value).some((carried) => carried.includes(text));
}

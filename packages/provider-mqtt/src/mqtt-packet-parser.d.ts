/**
 * `mqtt-packet`'s parser module, declared by its specifier alone.
 *
 * The driver ships no declarations and there is no `@types/mqtt-packet`. The session types the loaded module itself,
 * by the shape it reads (`newParser` in `session.ts`), so this package's typecheck depends on no other package's
 * declaration and on none of Studio's. A shorthand declaration types the module as `any`, and two packages may each
 * state one without a duplicate identifier.
 */
declare module "mqtt-packet/parser.js";

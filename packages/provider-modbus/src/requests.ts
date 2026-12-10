/**
 * The Modbus dialect's request function, which the manifest names at both `editor.dialect.requestFunctions` slots: a
 * tree click and Generate Query both write the one read request for the clicked point. Studio's host calls it on its
 * server with the clicked path and the columns it holds, which a read request never needs.
 *
 * A point's path is its unit id and its name (`tree.ts`), and the name is the only thing a read needs: the map already
 * holds the unit, the table, the address and the type. Where the path stops at the unit there is no point to name, so
 * the request written is the one shape that needs no map, a range by address, with the unit filled in and the rest
 * left for the reader to say. A segment that is not a whole number writes unit 1 rather than a request that is not
 * JSON. Each text is the console's own JSON, two-space indented, which the console's parser reads as it is.
 */
import type { DialectRequestFunction } from "@libredb/provider-sdk/calls";

export const modbusTreeRequest: DialectRequestFunction = (path) => {
  const unit = path[0];
  const name = path.length > 1 ? path[path.length - 1] : undefined;
  if (name !== undefined) return JSON.stringify({ read: [name] }, null, 2);
  const unitId = unit === undefined || unit === "" ? 1 : Number(unit);
  return JSON.stringify(
    { unit: Number.isInteger(unitId) ? unitId : 1, table: "holding_register", address: 0, count: 1 },
    null,
    2,
  );
};

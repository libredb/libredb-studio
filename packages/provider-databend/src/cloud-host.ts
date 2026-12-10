/**
 * Databend Cloud's hosts (design 6.1, section 4.4 of the provider doc).
 *
 * The gateway answers on `<tenant>.gw.<region>.default.databend.com`, under `databend.cn` in the regions in China, and
 * on an older form that names the warehouse in the host, `<tenant>--<warehouse>.gw.<region>.default.databend.com`,
 * which reaches that warehouse with no warehouse header (measured on the test tenant, 2026-10-08).
 *
 * Which hosts resume a billed warehouse is the manifest's data (`connection.billedCompute`: the Warehouse field, and
 * the three domains BendSQL and databend-jdbc count as Databend Cloud's, `.databend.com`, `.databend.cn` and
 * `.tidbcloud.com`), which Studio reads. Databend's docs show the older host form under the first two domains only, so
 * only they are read for a warehouse.
 *
 * Pure, with no import: the provider reads it for the warehouse its sentences name.
 */

/** The domains Databend Cloud's own gateway answers under, and the only ones the older host form is shown under. */
const DATABEND_DOMAINS: readonly string[] = [".databend.com", ".databend.cn"];

/** The gateway's own label, the second of an older host. */
const GATEWAY_LABEL = "gw";

/** What separates the tenant from the warehouse in the first label of an older host. */
const WAREHOUSE_SEPARATOR = "--";

/** A warehouse as a host label can name it: letters, digits and hyphens, which Databend Cloud's names are made of. */
const HOST_WAREHOUSE = /^[A-Za-z0-9-]{1,63}$/;

/** Whether `host` ends in one of `domains`, in any case and with or without the trailing dot of a full name. */
function underDomain(host: string, domains: readonly string[]): boolean {
  const name = host.toLowerCase().replace(/\.$/, "");
  return domains.some((domain) => name.endsWith(domain));
}

/**
 * The warehouse an older Databend Cloud host names, `<tenant>--<warehouse>.gw...`, as it is written in the host, or
 * undefined for every other host.
 */
export function databendCloudHostWarehouse(host: string): string | undefined {
  if (!underDomain(host, DATABEND_DOMAINS)) return undefined;
  // A host under one of those domains ends in two labels of its domain, so it has a second label.
  const [first, second] = host.split(".");
  if (second.toLowerCase() !== GATEWAY_LABEL) return undefined;
  const separator = first.indexOf(WAREHOUSE_SEPARATOR);
  if (separator < 1) return undefined;
  const warehouse = first.slice(separator + WAREHOUSE_SEPARATOR.length);
  return HOST_WAREHOUSE.test(warehouse) ? warehouse : undefined;
}

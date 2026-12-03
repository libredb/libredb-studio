/** ssh2's client module, which `node-ports.ts` imports alone: its default export is @types/ssh2's `Client`. */
declare module "ssh2/lib/client.js" {
  import { Client } from "ssh2";
  export default Client;
}

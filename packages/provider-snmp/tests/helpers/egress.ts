/**
 * Stand-ins for the call's socket egress service (`ctx.socketEgress`), which Studio's host hands every call.
 *
 * The rule the host's service applies is Studio's and is held by Studio's own tests; here a service only records each
 * host it is asked for and answers as a case needs. `resolverService` is the one over this machine's resolver: like
 * the host's, it answers a lookup that resolves every address of a name and hands the first in the single-answer form
 * a socket calls (`lookup(name, {}, callback)`), and it refuses nothing, so a case reaches a loopback agent by name or
 * by literal.
 */
import { lookup as dnsLookup } from "node:dns";
import { isIP, type LookupFunction } from "node:net";

/** A stand-in service: `lookup(host)` records `host` and answers `answer(host)`. */
export interface StandInService {
  readonly lookup: (host: string) => LookupFunction;
  /** Each host the service was asked for, in order. */
  readonly asked: string[];
}

/** A service that records each host it is asked for and answers `answer(host)`. */
export function standInService(answer: (host: string) => LookupFunction): StandInService {
  const asked: string[] = [];
  return {
    lookup: (host) => {
      asked.push(host);
      return answer(host);
    },
    asked,
  };
}

/** A lookup that answers `address` of `family` for whatever name it is handed, recording each name. */
export function answering(address: string, family: number, called: string[] = []): LookupFunction {
  return (hostname, _options, callback) => {
    called.push(hostname);
    callback(null, address, family);
  };
}

/** A lookup that hands `error` back for whatever name it is handed. */
export function handingBack(error: NodeJS.ErrnoException): LookupFunction {
  return (_hostname, _options, callback) => {
    callback(error, "", 0);
  };
}

/** A service over this machine's resolver that refuses nothing: a literal is answered as itself. */
export function resolverService(): StandInService {
  return standInService(() => (hostname, _options, callback) => {
    const family = isIP(hostname);
    if (family !== 0) {
      callback(null, hostname, family);
      return;
    }
    dnsLookup(hostname, { all: true }, (error, addresses) => {
      if (error) {
        callback(error, "", 0);
        return;
      }
      const [first] = addresses;
      // A resolver that succeeds answers at least one address, so an empty answer is a defect of the stand-in's world.
      if (first === undefined) throw new Error(`The resolver answered ${hostname} with no address and no error.`);
      callback(null, first.address, first.family);
    });
  });
}

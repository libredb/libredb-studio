/**
 * The client transport every OPC UA dial of this package goes through: the library's own TCP transport, with its one
 * socket opened through the call's socket egress service (#1677, the egress rule every package dial meets).
 *
 * WHY A TRANSPORT AND NOT A LOOKUP ON THE CLIENT. `node-opcua-client` dials with `net.createConnection({ host, port,
 * timeout })` inside `node-opcua-transport` and takes no `lookup` of its own, so the library's default transport
 * resolves the host with the runtime's resolver and nothing checks the address. The library's documented extension
 * point for a different transport is `OPCUAClientOptions.transportFactory` ("Optional factory for the underlying client
 * transport ... Consumers that need a different transport ... pass a factory here"), which the client threads to the
 * secure channel of every dial, and `ClientTransportBase` is the class its own transports extend: its abstract
 * `connect` opens the socket and then drives the inherited HEL/ACK handshake. This class is `ClientTCP_transport`'s
 * `connect` with two changes, the socket's `lookup` and the host and port read by the package's own endpoint reader
 * (`endpointSocketTarget`), so the handshake, the settings and every listener are the library's.
 *
 * THE PROTECTED MEMBERS ARE PINNED. `_install_socket`, `_perform_HEL_ACK_transaction` and
 * `_install_post_connect_error_handler` are the members the library's own `ClientTCP_transport` and
 * `ReverseClientTCP_transport` drive, read in node-opcua-transport 2.187.19; the build holds the bundled transport to
 * that version exactly (build-steps.mjs, `TRANSPORT_VERSION`), so a bump is a reviewed change, and the in-process
 * server tests run every dial through this class.
 *
 * A REFUSAL IS PASSED ON AS ITSELF. The service throws its refusal of a literal before any socket exists, which this
 * class hands the callback; an answered lookup hands its refusal of a resolved address to the socket, which errors with
 * it. Either way the library then rejects the connect with a new Error of its own, so each refusal is recorded on the
 * dial (`OpcuaDial`), and the library bridge rethrows the recorded object in place of the library's wrapper.
 */
import type { SocketEgress } from "@libredb/provider-sdk/calls";
import { createConnection } from "node:net";
import {
  ClientTransportBase,
  type IClientTransport,
  type IClientTransportFactory,
  type TransportSettingsOptions,
} from "node-opcua-transport";
import { OPCUA_SCHEME } from "./constants";
import { egressLookup } from "./egress";
import { readEndpointUrl } from "./security";

/**
 * The host and port a socket dials for `endpointUrl`: the ones the package's own endpoint reader reads
 * (`readEndpointUrl`), so what the connection's rules were decided on is what is dialled. That reader is the SDK's, the
 * one Studio's open check reads the connection's host with, so a host it refuses (a name outside ASCII among them) is
 * refused in its own sentence before any socket exists. The library's own URL reader is not used: it
 * drops a typed port 80 as the `http:` default, and it keeps an IPv6 literal's brackets, which no resolver answers.
 * Here the brackets are stripped, so the socket is handed the address and the egress service is asked about that same
 * spelling.
 *
 * The scheme is checked first, by the URL's own reading, so a protocol other than `opc.tcp:` keeps the transport's
 * sentence naming it; the reader then refuses anything else it refuses, in its own words.
 */
export function endpointSocketTarget(endpointUrl: string): { readonly host: string; readonly port: number } {
  const protocol = URL.canParse(endpointUrl) ? new URL(endpointUrl).protocol : undefined;
  if (protocol !== undefined && protocol !== OPCUA_SCHEME) {
    throw new Error(`The OPC UA transport dials ${OPCUA_SCHEME} only, and this endpoint names ${protocol}.`);
  }
  const { host, port } = readEndpointUrl(endpointUrl);
  return { host: host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host, port };
}

/**
 * One dial's record of three facts: the refusal of the egress service that stopped it, if one did, whether its
 * transport was asked to connect at all, and whether its socket failed before it connected. A dial is one client: the
 * GetEndpoints dial and the session's dial each keep their own. A dial whose connect failed before its transport was
 * asked failed in the client's own setup (its certificate and key are loaded first), and a dial whose socket failed
 * before it connected reached no server, which the library bridge tells apart by this record, never by the library's
 * text.
 */
export class OpcuaDial {
  #refusal: Error | undefined;
  #reached = false;
  #socketFailed = false;

  /** Records that the dial's transport was asked to connect. */
  connecting(): void {
    this.#reached = true;
  }

  /** Whether the dial's transport was asked to connect. */
  get reached(): boolean {
    return this.#reached;
  }

  /** Records that the dial's socket failed before it connected: refused, unreachable, or a name no resolver answers. */
  unreached(): void {
    this.#socketFailed = true;
  }

  /** Whether the dial's socket failed before it connected. */
  get socketFailed(): boolean {
    return this.#socketFailed;
  }

  /** Records the service's refusal, the first one only: a socket meets at most one. */
  refused(refusal: Error): void {
    this.#refusal ??= refusal;
  }

  /** What a failed dial rejects with: the service's refusal where one stopped it, else `error` as the library gave it. */
  outcome(error: unknown): unknown {
    return this.#refusal ?? error;
  }
}

/**
 * `ClientTCP_transport` whose socket resolves its host through the call's egress service. `opc.tcp:` is the one
 * protocol it dials; the library's own transport also accepts its in-memory `fake:` protocol, which this package never
 * names, so any other protocol is refused by name.
 */
export class OpcuaEgressTransport extends ClientTransportBase {
  readonly #service: SocketEgress;
  readonly #dial: OpcuaDial;

  constructor(service: SocketEgress, dial: OpcuaDial, settings?: TransportSettingsOptions) {
    super(settings);
    this.#service = service;
    this.#dial = dial;
  }

  connect(endpointUrl: string, callback: (error?: Error) => void): void {
    this.#dial.connecting();
    this.endpointUrl = endpointUrl;
    let socket: ReturnType<typeof createConnection>;
    try {
      const { host, port } = endpointSocketTarget(endpointUrl);
      // The host exactly as the socket dials it, brackets stripped, and the lookup the service answered for it.
      const lookup = egressLookup(this.#service, host, (refusal) => this.#dial.refused(refusal));
      socket = createConnection({ host, port, timeout: this.timeout, lookup });
      socket.setNoDelay(false);
      socket.setKeepAlive(true, this.timeout >> 1);
      socket.setTimeout(this.timeout >> 1, () => {
        this.forceConnectionBreak();
      });
    } catch (error) {
      callback(error instanceof Error ? error : new Error(String(error)));
      return;
    }
    const onConnect = (): void => {
      removeListeners();
      this._perform_HEL_ACK_transaction((error) => {
        if (!error) {
          if (!this._socket) {
            callback(new Error("Abandoned"));
            return;
          }
          this._install_post_connect_error_handler(endpointUrl);
          this.emit("connect");
        }
        callback(error);
      });
    };
    // The socket's error before it connected: it reached no server. A refusal of the egress service also arrives here,
    // and the dial's refusal record answers that one first (`outcome`).
    const onError = (error: unknown): void => {
      removeListeners();
      this.#dial.unreached();
      callback(error instanceof Error ? error : new Error(String(error)));
    };
    const onEnd = (): void => undefined;
    const removeListeners = (): void => {
      socket.removeListener("error", onError);
      socket.removeListener("end", onEnd);
    };
    try {
      this._install_socket(socket);
    } catch (error) {
      socket.destroy();
      callback(error instanceof Error ? error : new Error(String(error)));
      return;
    }
    socket.once("error", onError);
    socket.once("end", onEnd);
    socket.once("connect", onConnect);
  }
}

/** The factory the client takes as `transportFactory`: every transport it creates dials through `service`. */
export function egressTransportFactory(service: SocketEgress, dial: OpcuaDial): IClientTransportFactory {
  return {
    create: (settings?: TransportSettingsOptions): IClientTransport =>
      new OpcuaEgressTransport(service, dial, settings),
  };
}

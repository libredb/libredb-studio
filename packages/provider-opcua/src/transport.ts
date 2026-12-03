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
 * `connect` with one change, the socket's `lookup`, so the handshake, the settings and every listener are the
 * library's.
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
  parseEndpointUrl,
  type TransportSettingsOptions,
} from "node-opcua-transport";
import { egressLookup } from "./egress";

/** The port an endpoint URL without one names, as the library's own transport reads it. */
const OPCUA_DEFAULT_TRANSPORT_PORT = 4840;

/**
 * One dial's record: the refusal of the egress service that stopped it, if one did. A dial is one client: the
 * GetEndpoints dial and the session's dial each keep their own.
 */
export class OpcuaDial {
  #refusal: Error | undefined;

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
    this.endpointUrl = endpointUrl;
    let socket: ReturnType<typeof createConnection>;
    try {
      const endpoint = parseEndpointUrl(endpointUrl);
      if (endpoint.protocol !== "opc.tcp:") {
        throw new Error(`The OPC UA transport dials opc.tcp: only, and this endpoint names ${endpoint.protocol}.`);
      }
      const host = endpoint.hostname;
      const port = Number.parseInt(endpoint.port ?? "", 10) || OPCUA_DEFAULT_TRANSPORT_PORT;
      // The host exactly as the socket dials it, and the lookup the service answered for it.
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
    const onError = (error: unknown): void => {
      removeListeners();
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

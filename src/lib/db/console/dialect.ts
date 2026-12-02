import type { ValidationPhase } from "@libredb/provider-sdk/console";
import { QueryError } from "@/lib/db/errors";

/**
 * A console dialect as data: the SDK's console entry (`@libredb/provider-sdk/console`) states the shapes, re-exported
 * here so core's console modules and the legacy providers keep one import path, and a provider package reads the same
 * shapes from the same entry.
 *
 * Core keeps its own `RequestRefusal`, a `QueryError`, because core answers a legacy provider's error by class; the
 * SDK's is a plain `Error` a provider package raises at its own error edge. Core's console parser module raises the
 * SDK grammar's refusals as core's classes (`ConsoleRefusal` there), and both classes leave with the last legacy
 * console engine.
 */
export type {
  ConsoleDialectSpec,
  QueryKeySpec,
  RouteClass,
  RouteSpec,
  ValidationPhase,
} from "@libredb/provider-sdk/console";

/** A request refused before its execution call, with the phase whose rule refused it. */
export class RequestRefusal extends QueryError {
  constructor(
    message: string,
    public readonly phase: ValidationPhase,
    /** The body key the refusal names, when it names one. */
    public readonly key: string | null = null,
  ) {
    super(message);
    this.name = "RequestRefusal";
    Object.setPrototypeOf(this, RequestRefusal.prototype);
  }
}

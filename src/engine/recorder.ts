import { OPINFO, ERR_HINT } from "./opinfo";
import type { Result } from "./errors";
import type { EventKind, EventStatus, ExecutionEvent, Stage } from "./types";

export const MAX_EVENTS = 1500;
const COLLAPSE_AFTER = 8;

export interface EventSpec {
  stage: Stage;
  kind: EventKind;
  operation: string;
  nativeInterface: string;
  input: string;
  result: string;
  status: EventStatus;
  explanation: string;
  failureCase: string;
  details?: Record<string, unknown>;
  concept?: string;
  pid?: number;
}

/**
 * Records events as the engine performs work. Events for virtual-kernel operations are derived from the
 * operation's actual Result, so a failing operation can never be recorded as a success.
 */
export class EventRecorder {
  private seq = 0;
  private list: ExecutionEvent[] = [];
  private dropped = 0;
  private counts = new Map<string, number>();
  private agg = new Map<string, { count: number; bytes: number; pid?: number }>();

  constructor(
    readonly commandId: string,
    private clock: () => number = () => Date.now(),
  ) {}

  emit(spec: EventSpec): ExecutionEvent | null {
    if (this.list.length >= MAX_EVENTS) {
      this.dropped++;
      return null;
    }
    return this.push(spec);
  }

  private push(spec: EventSpec): ExecutionEvent {
    const sequence = ++this.seq;
    const details = spec.details ?? {};
    const pid = spec.pid ?? (typeof details.pid === "number" ? details.pid : undefined);
    const ev: ExecutionEvent = {
      id: `${this.commandId}-e${sequence}`,
      commandId: this.commandId,
      sequence,
      stage: spec.stage,
      kind: spec.kind,
      operation: spec.operation,
      nativeInterface: spec.nativeInterface,
      input: spec.input,
      result: spec.result,
      status: spec.status,
      explanation: spec.explanation,
      failureCase: spec.failureCase,
      details,
      concept: spec.concept,
      pid,
      timestamp: this.clock(),
    };
    this.list.push(ev);
    return ev;
  }

  /**
   * Record a virtual-kernel operation; status and result text come from `res`.
   * `describe` renders the success value. Failed operations are never collapsed.
   */
  op<T>(operation: string, input: string, res: Result<T>, describe: (v: T) => string, base: Record<string, unknown> = {}, extra?: (v: T) => Record<string, unknown>): Result<T> {
    const info = OPINFO[operation];
    if (!info) throw new Error(`no OPINFO for ${operation}`);
    if (res.ok) {
      const extraD = { ...base, ...(extra ? extra(res.value) : {}) };
      if (info.collapsible) {
        const n = (this.counts.get(operation) ?? 0) + 1;
        this.counts.set(operation, n);
        if (n > COLLAPSE_AFTER) {
          const a = this.agg.get(operation) ?? { count: 0, bytes: 0, pid: undefined };
          a.count++;
          const b = extraD.bytes ?? extraD.returned ?? extraD.written;
          if (typeof b === "number") a.bytes += b;
          this.agg.set(operation, a);
          return res;
        }
      }
      this.emit({
        stage: info.stage,
        kind: "virtual",
        operation,
        nativeInterface: info.native,
        input,
        result: describe(res.value),
        status: "success",
        explanation: info.explain,
        failureCase: info.fail,
        details: extraD,
        concept: info.concept,
      });
    } else {
      this.emit({
        stage: info.stage,
        kind: "virtual",
        operation,
        nativeInterface: info.native,
        input,
        result: `${res.error.code}: ${res.error.message}`,
        status: "error",
        explanation: `${info.explain} This call failed (${ERR_HINT[res.error.code] ?? res.error.message}), so the command cannot continue past this point.`,
        failureCase: info.fail,
        details: { ...base, errno: res.error.code },
        concept: "error-handling",
      });
    }
    return res;
  }

  /** Emit summaries for collapsed events and a notice if the trace hit its size cap. Call once, at the end. */
  flush(): void {
    for (const [op, a] of this.agg) {
      const info = OPINFO[op];
      this.push({
        stage: info.stage,
        kind: "virtual",
        operation: `${op} (aggregated)`,
        nativeInterface: info.native,
        input: `${a.count} more calls`,
        result: `${a.count} more calls${a.bytes ? `, ${a.bytes} bytes` : ""} (all succeeded)`,
        status: "success",
        explanation: "To keep the trace readable, repeated calls after the first few are collapsed into one event. The counts are exact totals of operations performed.",
        failureCase: "Failures are never collapsed: any error is recorded as its own event.",
        details: { count: a.count, bytes: a.bytes, op },
        concept: info.concept,
      });
    }
    this.agg.clear();
    if (this.dropped > 0) {
      this.push({
        stage: "execute",
        kind: "engine",
        operation: "TRACE_TRUNCATED",
        nativeInterface: "(simulator limit)",
        input: `${MAX_EVENTS} events`,
        result: `${this.dropped} further events were not recorded`,
        status: "error",
        explanation: "A single command line may record at most a fixed number of events to bound memory. Later events were counted but not stored, so descriptor tables rebuilt from this trace may be incomplete.",
        failureCase: "Very large recursive commands can hit this limit.",
        details: { dropped: this.dropped, limit: MAX_EVENTS },
        concept: "cleanup",
      });
    }
  }

  get events(): ExecutionEvent[] {
    return [...this.list];
  }
  get droppedCount(): number {
    return this.dropped;
  }
}

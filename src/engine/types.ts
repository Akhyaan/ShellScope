// Shared type contracts for execution events and traces.

export type Stage =
  | "parse"
  | "expand"
  | "validate"
  | "dispatch"
  | "process"
  | "execute"
  | "filesystem"
  | "stream"
  | "complete";

/**
 * engine     - a real step of the ShellScope interpreter (parsing, expansion, validation, ...)
 * virtual    - a real operation of the simulator's virtual kernel: filesystem, descriptor table, pipes, process table
 * conceptual - an explanation of what a native OS would do; NOT observed here
 */
export type EventKind = "engine" | "virtual" | "conceptual";
export type EventStatus = "success" | "error";

export interface ExecutionEvent {
  id: string;
  commandId: string;
  sequence: number;
  stage: Stage;
  kind: EventKind;
  operation: string;
  /** The native interface this operation corresponds to (documentation only). */
  nativeInterface: string;
  input: string;
  result: string;
  status: EventStatus;
  explanation: string;
  failureCase: string;
  details: Record<string, unknown>;
  concept?: string;
  /** Simulated process that performed the operation, when applicable. */
  pid?: number;
  timestamp: number;
}

export interface OutputChunk {
  stream: "out" | "err";
  text: string;
}

export interface CommandResult {
  stdout: string;
  stderr: string;
  /** stdout and stderr in the order they reached the terminal */
  output: OutputChunk[];
  exitCode: number;
  clear?: boolean;
  /** true if the `exit` builtin ended the session */
  exited?: boolean;
  outputTruncated?: boolean;
  events: ExecutionEvent[];
  eventsDropped: number;
}

export interface ParseSummary {
  ok: boolean;
  error?: string;
  position?: number;
}

export interface Trace {
  id: string;
  line: string;
  cwdBefore: string;
  /** names of every command that was dispatched, in order */
  commands: string[];
  /** name of the last dispatched command (null when parsing or lookup failed) */
  commandName: string | null;
  parse: ParseSummary;
  result: CommandResult;
  /** sequence number of the first failing event, if any */
  failedSeq: number | null;
}

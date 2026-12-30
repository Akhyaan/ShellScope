// Rebuilds the process table, descriptor tables and pipeline links purely from RECORDED events up to the playhead.
// Nothing here executes anything, so the Inspector can never disagree with what the engine actually did.
import type { ExecutionEvent, Stage } from "../engine/types";

export interface FdRow {
  fd: number;
  target: string;
  flags: string;
  kind: "file" | "pipe" | "tty";
}

export type ProcState = "READY" | "RUNNING" | "WAITING" | "ZOMBIE" | "REAPED";

export interface ProcView {
  pid: number;
  ppid: number;
  name: string;
  argv: string[];
  kind: string;
  state: ProcState;
  exitCode: number | null;
  signal: string | null;
  fds: FdRow[];
  /** fds that were still open when the process exited (reported as leaked) */
  leaked: number[];
}

export interface PipeView {
  id: number;
  creator: number;
  rfd: number;
  wfd: number;
  writer: number | null;
  reader: number | null;
  status: "open" | "eof" | "broken";
  note: string;
}

export interface Redirection {
  pid: number;
  fd: number;
  target: string;
}

export interface Model {
  procs: ProcView[];
  pipes: PipeView[];
  redirections: Redirection[];
  /** true when the trace hit its size cap, so the reconstruction may be incomplete */
  incomplete: boolean;
}

const kindOf = (label: string): FdRow["kind"] => (label.startsWith("pipe#") ? "pipe" : label.startsWith("terminal") ? "tty" : "file");
const pipeIdOf = (s: unknown): number | null => {
  const m = /pipe#(\d+)/.exec(String(s ?? ""));
  return m ? Number(m[1]) : null;
};

export const STD_FDS: FdRow[] = [
  { fd: 0, target: "terminal input", flags: "O_RDONLY", kind: "tty" },
  { fd: 1, target: "terminal output", flags: "O_WRONLY", kind: "tty" },
  { fd: 2, target: "terminal errors", flags: "O_WRONLY", kind: "tty" },
];

export function buildModel(events: ExecutionEvent[], playhead: number): Model {
  const procs = new Map<number, ProcView>();
  const pipes = new Map<number, PipeView>();
  const redirections: Redirection[] = [];
  procs.set(100, { pid: 100, ppid: 1, name: "shellscope", argv: ["shellscope"], kind: "shell", state: "RUNNING", exitCode: null, signal: null, fds: STD_FDS.map((f) => ({ ...f })), leaked: [] });
  const table = (pid: unknown) => (typeof pid === "number" ? procs.get(pid) : undefined);
  const put = (p: ProcView, row: FdRow) => {
    p.fds = [...p.fds.filter((f) => f.fd !== row.fd), row].sort((a, b) => a.fd - b.fd);
  };
  const upto = events.slice(0, Math.max(0, playhead + 1));
  for (const e of upto) {
    const d = e.details;
    const p = table(d.pid ?? e.pid);
    switch (e.operation) {
      case "PROC_SPAWN": {
        if (e.status !== "success" || typeof d.pid !== "number") break;
        const fds = Array.isArray(d.fds) ? (d.fds as { fd: number; kind: FdRow["kind"]; label: string; flags: string }[]).map((f) => ({ fd: f.fd, target: f.label, flags: f.flags, kind: f.kind })) : [];
        procs.set(d.pid, { pid: d.pid, ppid: Number(d.ppid), name: String(d.name), argv: Array.isArray(d.argv) ? (d.argv as string[]) : [String(d.name)], kind: String(d.kind), state: "READY", exitCode: null, signal: null, fds, leaked: [] });
        break;
      }
      case "PROC_RUN":
        if (p) p.state = "RUNNING";
        break;
      case "PROC_WAIT":
        if (p) p.state = "WAITING";
        break;
      case "PROC_EXIT":
        if (p) {
          p.state = "ZOMBIE";
          p.exitCode = typeof d.exitCode === "number" ? d.exitCode : null;
          p.signal = typeof d.signal === "string" ? d.signal : null;
        }
        break;
      case "PROC_REAP": {
        const child = table(d.pid);
        if (child) {
          child.state = "REAPED";
          child.exitCode = typeof d.exitCode === "number" ? d.exitCode : child.exitCode;
        }
        const shell = procs.get(100);
        if (shell) shell.state = "RUNNING";
        break;
      }
      case "VFS_OPEN":
        if (e.status === "success" && p && typeof d.fd === "number") put(p, { fd: d.fd, target: String(d.path), flags: String(d.flags ?? ""), kind: "file" });
        break;
      case "PIPE_CREATE":
        if (e.status === "success" && p && typeof d.rfd === "number" && typeof d.wfd === "number" && typeof d.pipe === "number") {
          put(p, { fd: d.rfd, target: `pipe#${d.pipe} read end`, flags: "O_RDONLY", kind: "pipe" });
          put(p, { fd: d.wfd, target: `pipe#${d.pipe} write end`, flags: "O_WRONLY", kind: "pipe" });
          pipes.set(d.pipe, { id: d.pipe, creator: p.pid, rfd: d.rfd, wfd: d.wfd, writer: null, reader: null, status: "open", note: "open" });
        }
        break;
      case "FD_DUP": {
        if (e.status !== "success" || !p) break;
        const newfd = typeof d.newfd === "number" ? d.newfd : null;
        if (newfd === null) break;
        const label = String(d.target ?? "");
        const src = typeof d.oldfd === "number" ? p.fds.find((f) => f.fd === d.oldfd) : undefined;
        put(p, { fd: newfd, target: label || src?.target || "?", flags: src?.flags ?? "", kind: kindOf(label || src?.target || "") });
        if (p.pid !== 100 || newfd < 3) {
          const k = kindOf(label);
          if (k === "pipe") {
            const pv = pipes.get(pipeIdOf(label) ?? -1);
            if (pv && newfd === 1 && /write/.test(label)) pv.writer = p.pid;
            if (pv && newfd === 0 && /read/.test(label)) pv.reader = p.pid;
          } else if (k === "file" && newfd <= 2) redirections.push({ pid: p.pid, fd: newfd, target: label });
        }
        break;
      }
      case "VFS_CLOSE":
      case "VFS_ABORT":
      case "FD_CLOSE":
        if (p && typeof d.fd === "number") p.fds = p.fds.filter((f) => f.fd !== d.fd);
        break;
      case "FD_CLEANUP":
        if (p) {
          p.leaked = Array.isArray(d.leaked) ? (d.leaked as number[]) : [];
          p.fds = [];
        }
        break;
      case "STREAM_WRITE": {
        const id = pipeIdOf(d.target);
        const pv = id !== null ? pipes.get(id) : undefined;
        if (pv && e.status === "error" && d.errno === "EPIPE") {
          pv.status = "broken";
          pv.note = "EPIPE: the read end was closed before this write";
        }
        break;
      }
      case "STREAM_READ": {
        const id = pipeIdOf(d.target);
        const pv = id !== null ? pipes.get(id) : undefined;
        if (pv && e.status === "success" && d.eof === true && pv.status === "open") {
          pv.status = "eof";
          pv.note = "end of file: every write end was closed";
        }
        break;
      }
      default:
        break;
    }
  }
  return {
    procs: [...procs.values()].sort((a, b) => a.pid - b.pid),
    pipes: [...pipes.values()],
    redirections,
    incomplete: events.some((e) => e.operation === "TRACE_TRUNCATED"),
  };
}

/** Only the coarse stages of one command line, for the stage strip above the timeline. */
export const STAGES: { id: Stage | "process-group"; label: string; stages: Stage[] }[] = [
  { id: "parse", label: "Parse", stages: ["parse", "expand"] },
  { id: "validate", label: "Validate", stages: ["validate"] },
  { id: "dispatch", label: "Dispatch", stages: ["dispatch"] },
  { id: "process", label: "Process", stages: ["process"] },
  { id: "execute", label: "Execute", stages: ["execute", "filesystem", "stream"] },
  { id: "complete", label: "Report", stages: ["complete"] },
];

export type StageState = "pending" | "ok" | "error";

export function stageStates(events: ExecutionEvent[], playhead: number): Record<string, StageState> {
  const out: Record<string, StageState> = {};
  for (const s of STAGES) out[s.id] = "pending";
  for (const e of events.slice(0, playhead + 1)) {
    const s = STAGES.find((x) => x.stages.includes(e.stage));
    if (!s) continue;
    if (e.status === "error") out[s.id] = "error";
    else if (out[s.id] === "pending") out[s.id] = "ok";
  }
  return out;
}

export const stageLabel = (s: Stage): string => ({ parse: "Parse", expand: "Expand", validate: "Validate", dispatch: "Dispatch", process: "Process", execute: "Execute", filesystem: "Filesystem", stream: "Stream", complete: "Report" })[s];

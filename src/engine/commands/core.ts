import { type Result, fail, ok } from "../errors";
import type { Kernel, Process, Stdio, Sys } from "../kernel";
import type { OptSpec, Parsed } from "../options";
import type { EventRecorder } from "../recorder";
import type { SessionState } from "../session";
import { type Stat, type VirtualFileSystem, modeString } from "../vfs";

export type Category = "files" | "text" | "system" | "shell" | "lab";

export interface HistoryEntry {
  n: number;
  text: string;
}

/** Services the shell offers to commands that need shell-level state. */
export interface ShellApi {
  history(): HistoryEntry[];
  clearHistory(): void;
  requestExit(code: number): void;
  requestClear(): void;
  commands(): CmdSpec[];
  findCommand(name: string): CmdSpec | undefined;
  liveCwds(): string[];
}

export interface Ctx {
  name: string;
  operands: string[];
  /** original arguments after the command name (used by `raw` commands) */
  argv: string[];
  p: Parsed;
  proc: Process;
  sys: Sys;
  io: Stdio;
  k: Kernel;
  fs: VirtualFileSystem;
  rec: EventRecorder;
  state: SessionState;
  sh: ShellApi;
  out(s: string): void;
  err(s: string): void;
  /** write "name: msg" to stderr */
  errln(msg: string): void;
  tick(n?: number): void;
  resolve(arg: string): Result<string>;
  statArg(arg: string): Result<Stat>;
  /** read a whole file operand ("-" means stdin), recording open/read/close events */
  readFile(arg: string): Result<string>;
  readStdin(): Result<string>;
  /** open, write and close a file (used for output operands like sort -o) */
  writeFile(abs: string, text: string, o: { append?: boolean }): Result<number>;
  /** is `abs` the current directory of a live process, or one of its ancestors? */
  isBusy(abs: string): boolean;
  /** path of the file stdout is redirected to, if any */
  stdoutPath(): string | null;
}

export interface CmdSpec {
  name: string;
  usage: string;
  summary: string;
  category: Category;
  /** builtins run inside the shell process when used alone; others are "external programs" */
  builtin: boolean;
  opts: OptSpec[];
  /** key that receives -NUM shorthand (head -5) */
  numeric?: string;
  min: number;
  max: number;
  /** skip option parsing and hand raw arguments to the command (echo, printf, find) */
  raw?: boolean;
  /** does this invocation consume standard input? (used by the pipeline scheduler) */
  readsStdin?: (operands: string[], p: Parsed) => boolean;
  concepts: string[];
  native: string;
  examples?: string[];
  run(ctx: Ctx): number;
}

export const PIPE_NOTE = "";

// ------------------------------------------------------------------------------------------------
// shared formatting helpers
// ------------------------------------------------------------------------------------------------

const pad2 = (n: number) => String(n).padStart(2, "0");

export function fmtDate(ms: number, withSeconds = false): string {
  const d = new Date(ms);
  const base = `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())} ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}`;
  return withSeconds ? `${base}:${pad2(d.getUTCSeconds())}` : base;
}

export function humanSize(bytes: number): string {
  if (bytes < 1024) return String(bytes);
  const units = ["K", "M", "G"];
  let v = bytes / 1024;
  let u = 0;
  while (v >= 1024 && u < units.length - 1) {
    v /= 1024;
    u++;
  }
  return `${v < 10 ? (Math.ceil(v * 10) / 10).toFixed(1) : Math.ceil(v)}${units[u]}`;
}

export const octal = (mode: number): string => mode.toString(8).padStart(4, "0");
export const modeStr = (s: Pick<Stat, "type" | "mode">): string => modeString(s.type, s.mode);

export const joinDisplay = (base: string, name: string): string => (base.endsWith("/") ? base + name : `${base}/${name}`);

export function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** Split text into lines for line-oriented tools. A final line without a newline is still a line. */
export function linesOf(text: string): string[] {
  if (text === "") return [];
  const t = text.endsWith("\n") ? text.slice(0, -1) : text;
  return t.split("\n");
}

export const okExit = 0;
export { fail, ok };

// ------------------------------------------------------------------------------------------------
// traced filesystem helpers shared by commands (each records a real event derived from the Result)
// ------------------------------------------------------------------------------------------------

export function statAbs(c: Ctx, abs: string): Result<Stat> {
  return c.rec.op("VFS_STAT", abs, c.fs.stat(abs), (s) => `${s.type}, ${s.size} bytes, mode ${octal(s.mode)}`, { pid: c.proc.pid, path: abs });
}

export function listAbs(c: Ctx, abs: string) {
  const r = c.rec.op("VFS_READDIR", abs, c.fs.listDir(abs), (l) => `${l.length} entries`, { pid: c.proc.pid, path: abs }, (l) => ({ returned: l.length }));
  return r;
}

/** message text for an errno, in GNU style */
export const errText = (e: { message: string }): string => e.message;

/** Unix mode parsing: octal ("755") or symbolic ("u+x,go-w", "a=r"). Returns the new mode. */
export function parseMode(spec: string, current: number, isDir: boolean): number | null {
  if (/^[0-7]{1,4}$/.test(spec)) return parseInt(spec, 8) & 0o7777 & 0o777;
  let mode = current & 0o777;
  const clauses = spec.split(",");
  for (const cl of clauses) {
    const m = /^([ugoa]*)([-+=])([rwxX]*)$/.exec(cl);
    if (!m) return null;
    const who = m[1] === "" ? "a" : m[1];
    let bits = 0;
    for (const ch of m[3]) {
      if (ch === "r") bits |= 4;
      else if (ch === "w") bits |= 2;
      else if (ch === "x") bits |= 1;
      else if (ch === "X" && (isDir || (current & 0o111) !== 0)) bits |= 1;
    }
    let mask = 0;
    let set = 0;
    for (const w of who) {
      const shifts = w === "u" ? [6] : w === "g" ? [3] : w === "o" ? [0] : [6, 3, 0];
      for (const s of shifts) {
        mask |= 7 << s;
        set |= bits << s;
      }
    }
    // a bare "+" / "-" without who applies the umask in real chmod; the simulator applies it to all classes
    if (m[1] === "" && m[2] !== "=") set &= ~0o022 | (m[2] === "-" ? 0o022 : 0);
    if (m[2] === "+") mode |= set;
    else if (m[2] === "-") mode &= ~set;
    else mode = (mode & ~mask) | set;
  }
  return mode & 0o777;
}

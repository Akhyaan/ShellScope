import { type FsError, type Result, LimitError, SigPipe, fail, ok } from "./errors";
import type { EventRecorder } from "./recorder";
import { SessionState } from "./session";
import type { OutputChunk } from "./types";
import { byteLength, takeBytes } from "./utf8";
import type { VirtualFileSystem } from "./vfs";

export const MAX_FDS = 24;
export const PIPE_CAPACITY = 64 * 1024;
export const MAX_OUTPUT = 16 * 1024;
export const MAX_STEPS = 2_000_000;
export const STDIO_BLOCK = 4096;
export const MAX_INPUT = 256 * 1024;
export const SHELL_PID = 100;

export interface Faults {
  maxReadBytes?: number;
  maxWriteBytes?: number;
  failReadAfterBytes?: number;
  failWriteAfterBytes?: number;
}

export interface OpenFlags {
  read?: boolean;
  write?: boolean;
  create?: boolean;
  excl?: boolean;
  trunc?: boolean;
  append?: boolean;
  /** remove the file again if the descriptor is aborted and this open created it */
  unlinkOnAbort?: boolean;
  mode?: number;
}

export function flagsString(f: OpenFlags): string {
  const parts = [f.write ? "O_WRONLY" : "O_RDONLY"];
  if (f.create) parts.push("O_CREAT");
  if (f.excl) parts.push("O_EXCL");
  if (f.trunc) parts.push("O_TRUNC");
  if (f.append) parts.push("O_APPEND");
  return parts.join("|");
}

// ---------------------------------------------------------------------------------------------
// Terminal, pipes, open file descriptions
// ---------------------------------------------------------------------------------------------

export class Terminal {
  chunks: OutputChunk[] = [];
  bytes = 0;
  truncated = false;
  constructor(readonly cap = MAX_OUTPUT) {}
  write(stream: "out" | "err", text: string): void {
    if (this.truncated) return;
    const room = this.cap - this.bytes;
    let t = text;
    if (byteLength(t) > room) {
      t = takeBytes(t, room);
      this.truncated = true;
    }
    if (t) {
      const last = this.chunks[this.chunks.length - 1];
      if (last && last.stream === stream) last.text += t;
      else this.chunks.push({ stream, text: t });
      this.bytes += byteLength(t);
    }
  }
  reset(): void {
    this.chunks = [];
    this.bytes = 0;
    this.truncated = false;
  }
}

export class Pipe {
  buf = "";
  bytes = 0;
  totalWritten = 0;
  totalRead = 0;
  rOfd!: PipeOfd;
  wOfd!: PipeOfd;
  constructor(
    readonly id: number,
    readonly capacity: number,
  ) {}
}

interface OfdBase {
  id: number;
  refs: number;
  label: string;
}
export interface FileOfd extends OfdBase {
  kind: "file";
  path: string;
  access: "r" | "w";
  append: boolean;
  snapshot: string;
  pos: number;
  bytesRead: number;
  staged: string;
  stagedBytes: number;
  created: boolean;
  unlinkOnAbort: boolean;
  errored: boolean;
  flags: string;
}
export interface PipeOfd extends OfdBase {
  kind: "pipe";
  pipe: Pipe;
  end: "r" | "w";
}
export interface TtyOfd extends OfdBase {
  kind: "tty";
  dir: "in" | "out" | "err";
}
export type Ofd = FileOfd | PipeOfd | TtyOfd;

export type ProcState = "READY" | "RUNNING" | "WAITING" | "ZOMBIE" | "REAPED";
export type ProcKind = "shell" | "external" | "subshell";

export class Process {
  state: ProcState = "RUNNING";
  fds = new Map<number, Ofd>();
  exitCode: number | null = null;
  signal: string | null = null;
  constructor(
    readonly pid: number,
    readonly ppid: number,
    readonly name: string,
    readonly argv: string[],
    readonly kind: ProcKind,
    public session: SessionState,
  ) {}
}

export interface FdInfo {
  fd: number;
  kind: "file" | "pipe" | "tty";
  label: string;
  flags: string;
  ofd: number;
}

export function describeOfd(o: Ofd): { label: string; flags: string } {
  if (o.kind === "file") return { label: o.path, flags: o.flags };
  if (o.kind === "pipe") return { label: `pipe#${o.pipe.id} ${o.end === "r" ? "read" : "write"} end`, flags: o.end === "r" ? "O_RDONLY" : "O_WRONLY" };
  return { label: `terminal ${o.dir === "in" ? "input" : o.dir === "out" ? "output" : "errors"}`, flags: o.dir === "in" ? "O_RDONLY" : "O_WRONLY" };
}

// ---------------------------------------------------------------------------------------------
// Kernel: shared simulated-OS state
// ---------------------------------------------------------------------------------------------

export class Kernel {
  tty = new Terminal();
  faults: Faults = {};
  procs = new Map<number, Process>();
  shell: Process;
  nextPid = SHELL_PID + 1;
  private nextOfd = 1;
  private nextPipe = 1;
  steps = 0;
  stepLimit = MAX_STEPS;
  maxFds = MAX_FDS;
  pipeCapacity = PIPE_CAPACITY;
  /** buffer size (bytes) used by copy loops; at least 4 so a whole UTF-8 character always fits */
  ioBuffer = 256;

  constructor(
    readonly vfs: VirtualFileSystem,
    session: SessionState,
  ) {
    this.shell = new Process(SHELL_PID, 1, "shellscope", ["shellscope"], "shell", session);
    this.procs.set(SHELL_PID, this.shell);
    this.installStd(this.shell);
  }

  private installStd(p: Process): void {
    const mk = (dir: "in" | "out" | "err"): TtyOfd => {
      const o: TtyOfd = { id: this.nextOfd++, refs: 1, kind: "tty", dir, label: "" };
      o.label = describeOfd(o).label;
      return o;
    };
    p.fds.set(0, mk("in"));
    p.fds.set(1, mk("out"));
    p.fds.set(2, mk("err"));
  }

  /** Called at the start of every command line. */
  beginLine(): void {
    this.steps = 0;
    this.tty.reset();
  }

  tick(n = 1): void {
    this.steps += n;
    if (this.steps > this.stepLimit) throw new LimitError("steps", `execution step limit exceeded (${this.stepLimit})`);
  }

  newOfdId(): number {
    return this.nextOfd++;
  }
  newPipe(): Pipe {
    const p = new Pipe(this.nextPipe++, this.pipeCapacity);
    const mk = (end: "r" | "w"): PipeOfd => {
      const o: PipeOfd = { id: this.nextOfd++, refs: 1, kind: "pipe", pipe: p, end, label: "" };
      o.label = describeOfd(o).label;
      return o;
    };
    p.rOfd = mk("r");
    p.wOfd = mk("w");
    return p;
  }

  /** Reset descriptor state after the session is restarted. */
  restartShell(session: SessionState): void {
    this.procs.clear();
    this.shell = new Process(SHELL_PID, 1, "shellscope", ["shellscope"], "shell", session);
    this.procs.set(SHELL_PID, this.shell);
    this.installStd(this.shell);
    this.nextPid = SHELL_PID + 1;
  }
}

// ---------------------------------------------------------------------------------------------
// Sys: the system-call layer for one process. Every call is recorded as an event derived from its Result.
// ---------------------------------------------------------------------------------------------

export interface CloseInfo {
  fd: number;
  path?: string;
  bytes: number;
  committed: boolean;
  removed: boolean;
  refsLeft: number;
}

function firstCodePoint(s: string): string {
  const c = s.codePointAt(0);
  return c === undefined ? "" : String.fromCodePoint(c);
}

export class Sys {
  /** errors from implicit closes (dup2 replacing a descriptor) that must still be reported to the user */
  deferred: FsError[] = [];

  constructor(
    readonly k: Kernel,
    readonly rec: EventRecorder,
    readonly proc: Process,
  ) {}

  private get vfs(): VirtualFileSystem {
    return this.k.vfs;
  }
  private get pid(): number {
    return this.proc.pid;
  }

  lowestFree(min = 0): number {
    for (let i = min; i < this.k.maxFds; i++) if (!this.proc.fds.has(i)) return i;
    return -1;
  }

  table(): FdInfo[] {
    return [...this.proc.fds.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([fd, o]) => ({ fd, kind: o.kind, ofd: o.id, ...describeOfd(o) }));
  }

  leaked(): number[] {
    return [...this.proc.fds.keys()].filter((fd) => fd >= 3).sort((a, b) => a - b);
  }

  // ---------------------------------------------------------------- open
  open(path: string, f: OpenFlags): Result<number> {
    const flagStr = flagsString(f);
    let created = false;
    let truncated = false;
    const res = ((): Result<number> => {
      const fd = this.lowestFree(0);
      if (fd < 0) return fail("EMFILE");
      let ofd: FileOfd;
      if (f.write) {
        const r = this.vfs.openForWrite(path, { create: !!f.create, excl: !!f.excl, trunc: !!f.trunc, mode: f.mode });
        if (!r.ok) return r;
        created = r.value.created;
        truncated = !created && !!f.trunc;
        ofd = { id: this.k.newOfdId(), refs: 1, kind: "file", label: path, path, access: "w", append: !!f.append, snapshot: "", pos: 0, bytesRead: 0, staged: "", stagedBytes: 0, created, unlinkOnAbort: !!f.unlinkOnAbort, errored: false, flags: flagStr };
      } else {
        const r = this.vfs.readContent(path);
        if (!r.ok) return r;
        ofd = { id: this.k.newOfdId(), refs: 1, kind: "file", label: path, path, access: "r", append: false, snapshot: r.value, pos: 0, bytesRead: 0, staged: "", stagedBytes: 0, created: false, unlinkOnAbort: false, errored: false, flags: flagStr };
      }
      this.proc.fds.set(fd, ofd);
      return ok(fd);
    })();
    return this.rec.op("VFS_OPEN", `${path} (${flagStr})`, res, (fd) => `fd ${fd}${created ? " (file created)" : truncated ? " (existing file truncated)" : ""}`, { pid: this.pid, path, flags: flagStr }, (fd) => ({
      fd,
      created,
      truncated,
    }));
  }

  // ---------------------------------------------------------------- read
  read(fd: number, n: number): Result<string> {
    const o = this.proc.fds.get(fd);
    const res = ((): Result<string> => {
      if (!o) return fail("EBADF");
      if (o.kind === "file") {
        if (o.access !== "r") return fail("EBADF", "Bad file descriptor (not open for reading)");
        const limit = Math.min(n, this.k.faults.maxReadBytes ?? n);
        let chunk = takeBytes(o.snapshot.slice(o.pos, o.pos + limit), limit);
        if (chunk === "" && o.pos < o.snapshot.length) chunk = firstCodePoint(o.snapshot.slice(o.pos, o.pos + 2));
        const failAt = this.k.faults.failReadAfterBytes;
        if (failAt !== undefined) {
          if (o.bytesRead >= failAt) return fail("EIO");
          chunk = takeBytes(chunk, failAt - o.bytesRead);
        }
        o.pos += chunk.length;
        o.bytesRead += byteLength(chunk);
        return ok(chunk);
      }
      if (o.kind === "pipe") {
        if (o.end !== "r") return fail("EBADF", "Bad file descriptor (write end of a pipe)");
        const p = o.pipe;
        if (p.buf === "") {
          if (p.wOfd.refs === 0) return ok("");
          return fail("EAGAIN", "read would block: the pipe is empty but a write end is still open");
        }
        const chunk = takeBytes(p.buf, n) || firstCodePoint(p.buf);
        p.buf = p.buf.slice(chunk.length);
        p.bytes -= byteLength(chunk);
        p.totalRead += byteLength(chunk);
        return ok(chunk);
      }
      if (o.dir !== "in") return fail("EBADF", "Bad file descriptor (output stream)");
      return ok(""); // the simulated terminal has no typed input: immediate end-of-file
    })();
    const kind = o?.kind;
    return this.rec.op(kind === "file" ? "VFS_READ" : "STREAM_READ", `fd ${fd}, ${n} bytes requested`, res, (c) => {
      const b = byteLength(c);
      return b === 0 ? "0 bytes returned (end of file)" : `${b} bytes returned${b < n ? " (fewer than requested)" : ""}`;
    }, { pid: this.pid, fd, requested: n, target: o ? describeOfd(o).label : undefined }, (c) => ({ returned: byteLength(c), bytes: byteLength(c), eof: c === "" }));
  }

  // ---------------------------------------------------------------- write
  /** Returns the number of BYTES accepted, which may be fewer than offered (partial write). */
  write(fd: number, data: string): Result<number> {
    const o = this.proc.fds.get(fd);
    const want = byteLength(data);
    const res = ((): Result<number> => {
      if (!o) return fail("EBADF");
      if (o.kind === "file") {
        if (o.access !== "w") return fail("EBADF", "Bad file descriptor (not open for writing)");
        let accepted = takeBytes(data, Math.min(want, this.k.faults.maxWriteBytes ?? want));
        const failAt = this.k.faults.failWriteAfterBytes;
        if (failAt !== undefined) {
          if (o.stagedBytes >= failAt) {
            o.errored = true;
            return fail("EIO");
          }
          accepted = takeBytes(accepted, failAt - o.stagedBytes);
        }
        if (accepted === "" && data !== "") return fail("EIO", "write made no progress");
        const st = this.vfs.stat(o.path);
        const cur = st.ok ? st.value.size : 0;
        const grow = this.vfs.canGrow(o.path, cur + o.stagedBytes + byteLength(accepted));
        if (!grow.ok) {
          o.errored = true;
          return grow;
        }
        o.staged += accepted;
        o.stagedBytes += byteLength(accepted);
        return ok(byteLength(accepted));
      }
      if (o.kind === "pipe") {
        if (o.end !== "w") return fail("EBADF", "Bad file descriptor (read end of a pipe)");
        const p = o.pipe;
        if (p.rOfd.refs === 0) return fail("EPIPE");
        const free = p.capacity - p.bytes;
        if (free <= 0) return fail("EAGAIN", `pipe buffer full (${p.capacity} bytes); a real writer would block until the reader drains it`);
        const accepted = takeBytes(data, free);
        if (accepted === "" && data !== "") return fail("EAGAIN", "pipe buffer full");
        p.buf += accepted;
        p.bytes += byteLength(accepted);
        p.totalWritten += byteLength(accepted);
        return ok(byteLength(accepted));
      }
      if (o.dir === "in") return fail("EBADF", "Bad file descriptor (input stream)");
      this.k.tty.write(o.dir === "err" ? "err" : "out", data);
      return ok(want);
    })();
    const kind = o?.kind;
    return this.rec.op(kind === "file" ? "VFS_WRITE" : "STREAM_WRITE", `fd ${fd}, ${want} bytes`, res, (w) => `${w} of ${want} bytes written${w < want ? " (partial write: the caller must retry the rest)" : ""}`, { pid: this.pid, fd, requested: want, target: o ? describeOfd(o).label : undefined }, (w) => ({
      written: w,
      bytes: w,
      partial: w < want,
    }));
  }

  // ---------------------------------------------------------------- close
  private release(o: Ofd, abort: boolean): Result<{ bytes: number; committed: boolean; removed: boolean }> {
    if (o.kind !== "file" || o.access !== "w") return ok({ bytes: 0, committed: false, removed: false });
    const bytes = o.stagedBytes;
    if (abort || o.errored) {
      let removed = false;
      if (abort && o.created && o.unlinkOnAbort) removed = this.vfs.unlink(o.path).ok;
      o.staged = "";
      o.stagedBytes = 0;
      return ok({ bytes, committed: false, removed });
    }
    if (o.staged === "") return ok({ bytes: 0, committed: true, removed: false });
    const r = this.vfs.appendContent(o.path, o.staged);
    o.staged = "";
    o.stagedBytes = 0;
    if (!r.ok) return r;
    return ok({ bytes, committed: true, removed: false });
  }

  /** Drop one descriptor-table slot without recording an event. */
  private closeQuiet(fd: number, abort = false): Result<CloseInfo> {
    const o = this.proc.fds.get(fd);
    if (!o) return fail("EBADF");
    this.proc.fds.delete(fd);
    o.refs--;
    if (o.refs > 0) return ok({ fd, path: o.kind === "file" ? o.path : undefined, bytes: 0, committed: false, removed: false, refsLeft: o.refs });
    const r = this.release(o, abort);
    if (!r.ok) return r;
    return ok({ fd, path: o.kind === "file" ? o.path : undefined, ...r.value, refsLeft: 0 });
  }

  close(fd: number, opts: { abort?: boolean } = {}): Result<CloseInfo> {
    const o = this.proc.fds.get(fd);
    const res = this.closeQuiet(fd, opts.abort);
    const file = o?.kind === "file";
    const op = file ? (opts.abort ? "VFS_ABORT" : "VFS_CLOSE") : "FD_CLOSE";
    const label = o ? describeOfd(o).label : "?";
    return this.rec.op(op, `fd ${fd}`, res, (c) => {
      if (c.refsLeft > 0) return `fd ${fd} closed (${label}); ${c.refsLeft} other descriptor(s) still share it`;
      if (file && opts.abort) return `fd ${fd} aborted: ${c.bytes} staged bytes discarded${c.removed ? ", partial destination removed" : ""}`;
      if (file && c.committed && c.bytes > 0) return `fd ${fd} closed, ${c.bytes} bytes published to ${c.path}`;
      return `fd ${fd} closed (${label})`;
    }, { pid: this.pid, fd, target: label, path: o?.kind === "file" ? o.path : undefined }, (c) => ({ bytes: c.bytes, committed: c.committed, removed: c.removed, refsLeft: c.refsLeft }));
  }

  // ---------------------------------------------------------------- dup / pipe
  dup2(oldfd: number, newfd: number): Result<number> {
    const o = this.proc.fds.get(oldfd);
    let closedPrev: number | null = null;
    let closeError: string | null = null;
    const res = ((): Result<number> => {
      if (!o) return fail("EBADF");
      if (newfd < 0 || newfd >= this.k.maxFds) return fail("EBADF");
      if (oldfd === newfd) return ok(newfd);
      const prev = this.proc.fds.get(newfd);
      this.proc.fds.set(newfd, o);
      o.refs++;
      if (prev) {
        closedPrev = prev.id;
        prev.refs--;
        if (prev.refs === 0) {
          const r = this.release(prev, false);
          if (!r.ok) {
            closeError = r.error.code;
            this.deferred.push(r.error);
          }
        }
      }
      return ok(newfd);
    })();
    return this.rec.op("FD_DUP", `dup2(${oldfd}, ${newfd})`, res, () => `fd ${newfd} now refers to ${describeOfd(o!).label}${closedPrev !== null ? " (its previous target was closed)" : ""}${closeError ? `; closing the previous target failed: ${closeError}` : ""}`, {
      pid: this.pid,
      oldfd,
      newfd,
      fd: newfd,
      ofd: o?.id,
      target: o ? describeOfd(o).label : undefined,
      closedPrevious: closedPrev,
      closeError,
    });
  }

  /** dup() with a minimum target number, like fcntl(F_DUPFD, min): used to save descriptors out of the way. */
  dupMin(oldfd: number, min: number): Result<number> {
    const target = this.lowestFree(min);
    const o = this.proc.fds.get(oldfd);
    const res = ((): Result<number> => {
      if (!o) return fail("EBADF");
      if (target < 0) return fail("EMFILE");
      this.proc.fds.set(target, o);
      o.refs++;
      return ok(target);
    })();
    return this.rec.op("FD_DUP", `fcntl(${oldfd}, F_DUPFD, ${min})`, res, (t) => `fd ${t} now refers to ${describeOfd(o!).label}`, { pid: this.pid, oldfd, ofd: o?.id, target: o ? describeOfd(o).label : undefined }, (t) => ({
      newfd: t,
      fd: t,
    }));
  }

  pipe(): Result<{ rfd: number; wfd: number; id: number }> {
    const res = ((): Result<{ rfd: number; wfd: number; id: number }> => {
      const rfd = this.lowestFree(0);
      if (rfd < 0) return fail("EMFILE");
      this.proc.fds.set(rfd, { id: -1 } as Ofd); // reserve so the second lookup skips it
      const wfd = this.lowestFree(0);
      this.proc.fds.delete(rfd);
      if (wfd < 0) return fail("EMFILE");
      const p = this.k.newPipe();
      this.proc.fds.set(rfd, p.rOfd);
      this.proc.fds.set(wfd, p.wOfd);
      return ok({ rfd, wfd, id: p.id });
    })();
    return this.rec.op("PIPE_CREATE", "pipe()", res, (v) => `pipe#${v.id}: read end fd ${v.rfd}, write end fd ${v.wfd}`, { pid: this.pid, capacity: this.k.pipeCapacity }, (v) => ({
      pipe: v.id,
      rfd: v.rfd,
      wfd: v.wfd,
    }));
  }

  /**
   * Close every remaining descriptor (process exit). Descriptor 2 is closed last so that `onErrors` can still
   * report commit failures (file too large, disk full) on stderr. One summary event is recorded.
   */
  closeAll(why: string, leakedBefore: number[] = [], onErrors?: (errs: FsError[]) => void): FsError[] {
    const fds = [...this.proc.fds.keys()].sort((a, b) => a - b);
    const errors: FsError[] = [];
    const info: { fd: number; target: string }[] = [];
    const closeOne = (fd: number) => {
      const o = this.proc.fds.get(fd);
      if (!o) return;
      info.push({ fd, target: describeOfd(o).label });
      const r = this.closeQuiet(fd);
      if (!r.ok) errors.push(r.error);
    };
    for (const fd of fds) if (fd !== 2) closeOne(fd);
    errors.push(...this.deferred.splice(0));
    if (errors.length && onErrors) onErrors([...errors]);
    closeOne(2);
    this.rec.emit({
      stage: "process",
      kind: "virtual",
      operation: "FD_CLEANUP",
      nativeInterface: "descriptors closed at process exit",
      input: `pid ${this.pid}: ${why}`,
      result: errors.length ? `closed ${fds.length} descriptor(s); close failed: ${errors.map((e) => e.code).join(", ")}` : `closed ${fds.length} descriptor(s)`,
      status: errors.length ? "error" : "success",
      explanation: "When a process ends the kernel closes every descriptor it still holds. Closing the last reference to a pipe end lets the other side see end-of-file; staged file output is committed here.",
      failureCase: "A commit failure (file too large, disk full) is reported here and the staged data is discarded.",
      details: { pid: this.pid, fds, closed: info, leaked: leakedBefore, errors: errors.map((e) => e.code), errno: errors[0]?.code },
      concept: "cleanup",
    });
    return errors;
  }

  // ---------------------------------------------------------------- processes
  spawn(name: string, argv: string[], kind: ProcKind, session: SessionState): Process {
    const child = new Process(this.k.nextPid++, this.proc.pid, name, argv, kind, session);
    child.state = "READY";
    for (const [fd, o] of this.proc.fds) {
      child.fds.set(fd, o);
      o.refs++;
    }
    this.k.procs.set(child.pid, child);
    const fds = new Sys(this.k, this.rec, child).table();
    this.rec.op("PROC_SPAWN", argv.join(" "), ok(child), () => `pid ${child.pid} created (state READY), child of pid ${this.proc.pid}`, {
      pid: child.pid,
      ppid: this.proc.pid,
      argv,
      name,
      kind,
      state: "READY",
      fds,
    });
    return child;
  }

  run(): void {
    this.proc.state = "RUNNING";
    this.rec.op("PROC_RUN", `pid ${this.pid}`, ok(true), () => `pid ${this.pid} is now RUNNING`, { pid: this.pid, state: "RUNNING", name: this.proc.name });
  }

  exit(code: number, signal?: string): void {
    this.proc.exitCode = code;
    this.proc.signal = signal ?? null;
    this.proc.state = "ZOMBIE";
    this.rec.op("PROC_EXIT", `pid ${this.pid}`, ok(code), () => `pid ${this.pid} exited with status ${code}${signal ? ` (killed by ${signal})` : ""}; state ZOMBIE`, {
      pid: this.pid,
      state: "ZOMBIE",
      exitCode: code,
      signal: signal ?? null,
      name: this.proc.name,
    });
  }

  waiting(children: Process[]): void {
    this.proc.state = "WAITING";
    this.rec.op("PROC_WAIT", `waitpid(${children.map((c) => c.pid).join(", ")})`, ok(true), () => `shell (pid ${this.pid}) is WAITING for ${children.length} child process(es)`, {
      pid: this.pid,
      state: "WAITING",
      children: children.map((c) => c.pid),
    });
  }

  reap(child: Process): void {
    child.state = "REAPED";
    this.k.procs.delete(child.pid);
    this.rec.op("PROC_REAP", `waitpid(${child.pid})`, ok(child.exitCode), () => `pid ${child.pid} reaped; exit status ${child.exitCode}`, {
      pid: child.pid,
      by: this.pid,
      state: "REAPED",
      exitCode: child.exitCode,
      signal: child.signal,
      name: child.name,
    });
  }
}

// ---------------------------------------------------------------------------------------------
// Stdio: user-space buffering on top of Sys (the C library's role)
// ---------------------------------------------------------------------------------------------

export class Stdio {
  private buf = "";
  failure: { fd: number; error: FsError } | null = null;

  constructor(readonly sys: Sys) {}

  private get proc(): Process {
    return this.sys.proc;
  }

  private writeAll(fd: number, s: string): boolean {
    if (this.failure && this.failure.fd === fd) return false;
    let rest = s;
    while (rest.length > 0) {
      const r = this.sys.write(fd, rest);
      if (!r.ok) {
        if (r.error.code === "EPIPE") throw new SigPipe();
        this.failure = { fd, error: r.error };
        return false;
      }
      if (r.value <= 0) {
        this.failure = { fd, error: { code: "EAGAIN", message: "write made no progress" } };
        return false;
      }
      rest = rest.slice(takeBytes(rest, r.value).length);
    }
    return true;
  }

  /** Buffered stdout: line-buffered on a terminal, block-buffered (4096 bytes) for files and pipes. */
  out(s: string): void {
    if (s === "") return;
    this.buf += s;
    const o = this.proc.fds.get(1);
    if (o && o.kind === "tty") {
      const i = this.buf.lastIndexOf("\n");
      if (i >= 0) {
        const part = this.buf.slice(0, i + 1);
        this.buf = this.buf.slice(i + 1);
        this.writeAll(1, part);
      }
      return;
    }
    while (this.buf.length >= STDIO_BLOCK && byteLength(this.buf) >= STDIO_BLOCK) {
      const block = takeBytes(this.buf, STDIO_BLOCK);
      this.buf = this.buf.slice(block.length);
      if (!this.writeAll(1, block)) {
        this.buf = "";
        return;
      }
    }
  }

  flush(): void {
    if (this.buf === "") return;
    const b = this.buf;
    this.buf = "";
    this.writeAll(1, b);
  }

  /** Unbuffered stderr. */
  err(s: string): void {
    if (s !== "") this.writeAll(2, s);
  }

  readAll(fd = 0): Result<string> {
    let out = "";
    for (;;) {
      const r = this.sys.read(fd, 4096);
      if (!r.ok) return r;
      if (r.value === "") return ok(out);
      out += r.value;
      if (out.length > MAX_INPUT) return fail("EFBIG", "input too large");
    }
  }
}

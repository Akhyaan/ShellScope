import { type CmdSpec, type Ctx, type HistoryEntry, type ShellApi } from "./commands/core";
import { ALL_COMMANDS, COMMAND_MAP } from "./commands";
import { type Result, FsError, LimitError, SigPipe, fail, ok } from "./errors";
import { Kernel, Process, Stdio, Sys, type Faults, type ProcKind, SHELL_PID, MAX_INPUT } from "./kernel";
import { type Parsed, parseArgs } from "./options";
import { type Command, type Pipeline, type Redir, type Word, expandWord, parseLine } from "./parser";
import { EventRecorder } from "./recorder";
import { SessionState } from "./session";
import type { CommandResult, EventStatus, Stage, Trace } from "./types";
import { byteLength, takeBytes } from "./utf8";
import { HOME, VirtualFileSystem, isSameOrInside } from "./vfs";

export const MAX_HISTORY = 500;

interface RRedir {
  fd: number;
  kind: Redir["kind"];
  target?: string;
  src?: number;
  raw: string;
}

interface Plan {
  kind: "noop" | "run";
  argv: string[];
  spec?: CmdSpec;
  parsed?: Parsed;
  assigns: [string, string][];
  redirs: RRedir[];
  error?: { msg: string; code: number };
  raw: string;
}

interface Child {
  proc: Process;
  sys: Sys;
  plan: Plan;
  setupError: string | null;
}

interface Line {
  rec: EventRecorder;
  sys: Sys;
  exitReq: number | null;
  clearReq: boolean;
  limit: LimitError | null;
  names: string[];
}

export interface ShellInit {
  fs?: VirtualFileSystem;
  session?: SessionState;
  clock?: () => number;
  history?: HistoryEntry[];
}

export class Shell {
  fs: VirtualFileSystem;
  kernel: Kernel;
  private clock: () => number;
  private hist: HistoryEntry[];
  private histCounter: number;
  private runCounter = 0;
  exited = false;
  private cur: Line | null = null;

  constructor(init: ShellInit = {}) {
    this.clock = init.clock ?? (() => Date.now());
    this.fs = init.fs ?? VirtualFileSystem.fixture(this.clock);
    const session = init.session ?? SessionState.initial();
    this.kernel = new Kernel(this.fs, session);
    this.hist = (init.history ?? []).slice(-MAX_HISTORY);
    this.histCounter = this.hist.length ? this.hist[this.hist.length - 1].n : 0;
  }

  get session(): SessionState {
    return this.kernel.shell.session;
  }
  history(): HistoryEntry[] {
    return [...this.hist];
  }
  setFaults(f: Faults): void {
    this.kernel.faults = f;
  }

  restart(): void {
    this.kernel.faults = {};
    this.kernel.restartShell(SessionState.initial());
    this.exited = false;
  }

  private api: ShellApi = {
    history: () => this.history(),
    clearHistory: () => {
      this.hist = [];
    },
    requestExit: (code) => {
      if (this.cur) this.cur.exitReq = code;
    },
    requestClear: () => {
      if (this.cur) this.cur.clearReq = true;
    },
    commands: () => ALL_COMMANDS,
    findCommand: (n) => COMMAND_MAP.get(n),
    liveCwds: () => [...this.kernel.procs.values()].map((p) => p.session.cwd),
  };

  // ------------------------------------------------------------------------------------------------
  run(line: string): Trace {
    const id = `c${++this.runCounter}`;
    const k = this.kernel;
    k.beginLine();
    const rec = new EventRecorder(id, this.clock);
    const L: Line = { rec, sys: new Sys(k, rec, k.shell), exitReq: null, clearReq: false, limit: null, names: [] };
    const cwdBefore = this.session.cwd;
    let parseSummary: Trace["parse"] = { ok: true };
    let status = 0;
    if (this.exited) {
      k.tty.write("err", "shellscope: the session has ended; restart the shell to continue\n");
      status = 1;
      return this.finish(id, line, cwdBefore, L, { ok: false, error: "session ended" }, status);
    }
    if (line.trim() !== "" && byteLength(line) <= MAX_INPUT) {
      this.hist.push({ n: ++this.histCounter, text: line });
      if (this.hist.length > MAX_HISTORY) this.hist.shift();
    }
    this.cur = L;
    try {
      const parsed = parseLine(line);
      if (!parsed.ok) {
        parseSummary = { ok: false, error: parsed.error, position: parsed.position };
        this.eng(L, "parse", "PARSE", JSON.stringify(line.length > 80 ? line.slice(0, 80) + "…" : line), `syntax error: ${parsed.error}`, "error", "The shell splits the line into words and operators and checks the grammar before running anything. A line it cannot understand is rejected whole, so nothing runs.", "Unterminated quotes, a missing command after | or ;, and unsupported operators are rejected here.", "parsing", { position: parsed.position, error: parsed.error });
        const msg = /^syntax error|^input too long|^NUL/.test(parsed.error) ? parsed.error : `syntax error: ${parsed.error}`;
        k.tty.write("err", `shellscope: ${msg}\n`);
        status = 2;
        this.session.lastStatus = 2;
      } else {
        const ast = parsed.ast;
        this.eng(L, "parse", "PARSE", JSON.stringify(line.length > 80 ? line.slice(0, 80) + "…" : line), `${ast.pipelines.length} pipeline(s), ${ast.pipelines.reduce((n, p) => n + p.commands.length, 0)} command(s)`, "success", "The line was split into words (respecting quotes and escapes), operators (; | < > >> 2>&1) and assignments. Expansion of $VARIABLES happens next, per command.", "A syntax error stops everything before any command runs.", "parsing", { pipelines: ast.pipelines.length });
        for (const pl of ast.pipelines) {
          if (L.limit) break;
          status = this.execPipeline(L, pl);
          this.session.lastStatus = status;
          if (L.exitReq !== null) break;
        }
      }
    } catch (e) {
      status = this.internalFailure(L, e);
    } finally {
      this.cur = null;
    }
    if (L.exitReq !== null) {
      this.exited = true;
      status = L.exitReq;
      this.eng(L, "complete", "SHELL_EXIT", `exit ${status}`, `shell session ended with status ${status}`, "success", "The exit built-in ends the shell process itself. The simulator then refuses further input until it is restarted.", "A non-zero status tells the parent process that something failed.", "exit-status", { exitCode: status }, SHELL_PID);
    }
    this.sweep(L);
    return this.finish(id, line, cwdBefore, L, parseSummary, status);
  }

  /** Make sure nothing survives the command line: stray processes and shell descriptors are cleaned up. */
  private sweep(L: Line): void {
    const k = this.kernel;
    for (const p of [...k.procs.values()]) {
      if (p.pid === SHELL_PID) continue;
      const s = new Sys(k, L.rec, p);
      s.closeAll("sweep after command line", s.leaked());
      k.procs.delete(p.pid);
    }
    const stray = L.sys.leaked();
    if (stray.length) {
      this.eng(L, "process", "FD_LEAK", `shell descriptors ${stray.join(", ")}`, "descriptors left open in the shell were closed", "error", "The shell must not keep descriptors from a finished command line; the simulator closed them.", "A leak in the shell itself would eventually exhaust the descriptor table.", "file-descriptors", { fds: stray }, SHELL_PID);
      L.sys.closeAll("shell cleanup", stray);
      // closeAll closed 0-2 as well; reinstall the terminal descriptors
      k.restartShell(this.session);
    }
  }

  private finish(id: string, line: string, cwdBefore: string, L: Line, parse: Trace["parse"], status: number): Trace {
    L.rec.flush();
    const events = L.rec.events;
    const chunks = this.kernel.tty.chunks.map((c) => ({ ...c }));
    const failed = events.find((e) => e.status === "error");
    const result: CommandResult = {
      stdout: chunks.filter((c) => c.stream === "out").map((c) => c.text).join(""),
      stderr: chunks.filter((c) => c.stream === "err").map((c) => c.text).join(""),
      output: chunks,
      exitCode: status,
      clear: L.clearReq || undefined,
      exited: this.exited || undefined,
      outputTruncated: this.kernel.tty.truncated || undefined,
      events,
      eventsDropped: L.rec.droppedCount,
    };
    const names = L.names;
    return { id, line, cwdBefore, commands: names, commandName: names.length ? names[names.length - 1] : null, parse, result, failedSeq: failed ? failed.sequence : null };
  }

  private internalFailure(L: Line, e: unknown): number {
    if (e instanceof LimitError) {
      L.limit = e;
      this.limitReport(L, e);
      return 1;
    }
    const msg = e instanceof Error ? e.message : String(e);
    this.kernel.tty.write("err", `shellscope: internal error: ${msg}\n`);
    this.eng(L, "complete", "INTERNAL_ERROR", "interpreter", msg, "error", "An unexpected exception was caught; the simulator cleaned up and carried on.", "This indicates a bug in the simulator, not in your command.", "error-handling", {});
    return 70;
  }

  private limitReport(L: Line, e: LimitError): void {
    this.kernel.tty.write("err", `shellscope: limit exceeded: ${e.message}\n`);
    this.eng(L, "execute", "LIMIT_EXCEEDED", e.limit, e.message, "error", "The simulator enforces fixed resource limits (steps, output, descriptors, file sizes) so that no command can run away.", "The command was stopped and its resources were released.", "resource-limits", { limit: e.limit });
  }

  private eng(L: Line, stage: Stage, operation: string, input: string, result: string, status: EventStatus, explanation: string, failureCase: string, concept: string, details: Record<string, unknown> = {}, pid?: number, kind: "engine" | "conceptual" = "engine") {
    return L.rec.emit({ stage, kind, operation, nativeInterface: kind === "conceptual" ? "(conceptual: not executed here)" : "(shell interpreter)", input, result, status, explanation, failureCase, details, concept, pid: pid ?? SHELL_PID });
  }

  // ------------------------------------------------------------------------------------------------ planning
  private plan(L: Line, cmd: Command, inPipe: boolean): Plan {
    const env = { get: (n: string) => this.session.get(n), lastStatus: this.session.lastStatus, shellPid: SHELL_PID, home: this.session.get("HOME") ?? HOME };
    const changes: string[] = [];
    const expand = (w: Word): { text: string; keep: boolean } => {
      const r = expandWord(w, env);
      if (r.changed) changes.push(`${w.raw} -> ${JSON.stringify(r.text)}`);
      const quoted = w.parts.some((p) => (p.t === "lit" && p.quoted) || (p.t === "var" && p.quoted));
      return { text: r.text, keep: quoted || r.text !== "" };
    };
    const argv: string[] = [];
    const assigns: [string, string][] = [];
    for (const a of cmd.assigns) assigns.push([a.name, expand(a.value).text]);
    for (const w of cmd.words) {
      const e = expand(w);
      if (e.keep) argv.push(e.text);
    }
    const redirs: RRedir[] = [];
    let error: Plan["error"];
    for (const r of cmd.redirs) {
      if (r.kind === "dup") redirs.push({ fd: r.fd, kind: "dup", src: r.src, raw: r.raw });
      else {
        const e = r.target ? expand(r.target) : { text: "", keep: false };
        if (!e.keep || e.text === "") error ??= { msg: `${r.target?.raw ?? ""}: ambiguous redirect`, code: 1 };
        redirs.push({ fd: r.fd, kind: r.kind, target: e.text, raw: r.raw });
      }
    }
    if (changes.length) this.eng(L, "expand", "EXPAND", cmd.raw, changes.join("; "), "success", "Variables ($NAME, ${NAME}, $?, $$), and ~ are replaced by their values after parsing and before the command runs. There is no word splitting or globbing in ShellScope.", "An unset variable expands to nothing; an unquoted empty result drops out of the argument list.", "parsing", { changes });
    if (argv.length === 0) return { kind: "noop", argv, assigns, redirs, error, raw: cmd.raw };
    const name = argv[0];
    L.names.push(name);
    const plan: Plan = { kind: "run", argv, assigns, redirs, error, raw: cmd.raw };
    const spec = name.includes("/") ? undefined : COMMAND_MAP.get(name);
    if (!spec) {
      plan.error = plan.error ?? this.notFound(L, name);
      return plan;
    }
    plan.spec = spec;
    this.eng(L, "dispatch", "DISPATCH", name, spec.builtin && !inPipe ? `built-in: runs inside the shell process (pid ${SHELL_PID})` : `external program: needs a child process`, "success", spec.native, "An unknown name is reported as 'command not found' with exit status 127.", "builtin-vs-external", { builtin: spec.builtin, command: name });
    const args = argv.slice(1);
    let parsed: Parsed;
    if (spec.raw) parsed = { flags: new Set(), values: new Map(), operands: args };
    else {
      const r = parseArgs(args, spec.opts, { numeric: spec.numeric });
      if (!r.ok) {
        this.validateFail(L, name, r.error);
        plan.error = plan.error ?? { msg: `${name}: ${r.error}\nTry 'help ${name}' for more information.`, code: 2 };
        return plan;
      }
      parsed = r.parsed;
    }
    const n = parsed.operands.length;
    if (n < spec.min || n > spec.max) {
      const m = n < spec.min ? (n > 0 ? `missing destination operand after '${parsed.operands[n - 1]}'` : "missing operand") : `extra operand '${parsed.operands[spec.max]}'`;
      this.validateFail(L, name, m);
      plan.error = plan.error ?? { msg: `${name}: ${m}\nUsage: ${spec.usage}`, code: 2 };
      return plan;
    }
    plan.parsed = parsed;
    this.eng(L, "validate", "VALIDATE", args.join(" ") || "(no arguments)", `${n} operand(s), options: ${[...parsed.flags].join(" ") || "none"}`, "success", "Options and the number of operands are checked before the command touches any file, so a bad command line fails cleanly.", "Unknown options, missing operands and extra operands are rejected with exit status 2.", "argv", { operands: n });
    return plan;
  }

  private validateFail(L: Line, name: string, msg: string): void {
    this.eng(L, "validate", "VALIDATE", name, msg, "error", "Options and the number of operands are checked before the command touches any file, so a bad command line fails cleanly.", "Unknown options, missing operands and extra operands are rejected with exit status 2.", "argv", { error: msg });
  }

  private notFound(L: Line, name: string): { msg: string; code: number } {
    if (name.includes("/")) {
      const abs = this.fs.resolve(name, this.session.cwd);
      const st = abs.ok ? L.rec.op("VFS_STAT", abs.value, this.fs.stat(abs.value), (s) => `${s.type}, mode ${s.mode.toString(8)}`, { pid: SHELL_PID, path: abs.value }) : abs;
      let res: { msg: string; code: number };
      if (!st.ok) res = { msg: `${name}: ${st.error.message}`, code: 127 };
      else if (st.value.type === "directory") res = { msg: `${name}: Is a directory`, code: 126 };
      else if ((st.value.mode & 0o111) === 0) res = { msg: `${name}: Permission denied`, code: 126 };
      else res = { msg: `${name}: cannot execute: ShellScope does not run scripts or programs stored in the virtual filesystem`, code: 126 };
      this.eng(L, "dispatch", "DISPATCH", name, res.msg, "error", "A name containing '/' is treated as a path to a program, not looked up among the commands.", "Missing file: 127. Found but not runnable: 126.", "builtin-vs-external", { command: name, code: res.code });
      return res;
    }
    this.eng(L, "dispatch", "DISPATCH", name, "command not found", "error", "The shell looks the name up among its built-ins and the programs in $PATH. Nothing matched, so no process will execute it.", "A typo in the command name is the usual cause; the exit status is 127.", "builtin-vs-external", { command: name });
    return { msg: `${name}: command not found`, code: 127 };
  }

  // ------------------------------------------------------------------------------------------------ pipelines
  private execPipeline(L: Line, pl: Pipeline): number {
    const plans = pl.commands.map((c) => this.plan(L, c, pl.commands.length > 1));
    let status: number;
    if (plans.length === 1 && (plans[0].kind === "noop" || (plans[0].spec && plans[0].spec.builtin))) status = this.runInline(L, plans[0]);
    else status = this.runForked(L, plans);
    this.eng(L, "complete", "CMD_EXIT", pl.raw, `exit status ${status}`, status === 0 ? "success" : "error", "The shell stores the exit status of the last command in $?. 0 means success; any other value means failure.", "A pipeline's status is the status of its last stage.", "exit-status", { exitCode: status });
    return status;
  }

  private shellWrite(L: Line, text: string): void {
    L.sys.write(2, text);
  }

  private resolveFor(L: Line, proc: Process, arg: string): Result<string> {
    return L.rec.op("VFS_RESOLVE", arg, this.fs.resolve(arg, proc.session.cwd), (p) => p, { pid: proc.pid, input: arg });
  }

  /** Apply one redirection inside `sys`'s process. Returns an error message or null. */
  private applyRedir(L: Line, sys: Sys, r: RRedir): string | null {
    if (r.kind === "dup") {
      const d = sys.dup2(r.src!, r.fd);
      return d.ok ? null : `${r.src}: ${d.error.message}`;
    }
    const abs = this.resolveFor(L, sys.proc, r.target!);
    if (!abs.ok) return `${r.target}: ${abs.error.message}`;
    const flags = r.kind === "in" ? { read: true } : r.kind === "append" ? { write: true, create: true, append: true, mode: 0o666 } : { write: true, create: true, trunc: true, mode: 0o666 };
    const o = sys.open(abs.value, flags);
    if (!o.ok) return `${r.target}: ${o.error.message}`;
    if (o.value !== r.fd) {
      const d = sys.dup2(o.value, r.fd);
      sys.close(o.value);
      if (!d.ok) return `${r.fd}: ${d.error.message}`;
    }
    return null;
  }

  // ---- inline: built-ins and empty commands run inside the shell process
  private runInline(L: Line, plan: Plan): number {
    const k = this.kernel;
    const sys = L.sys;
    const saved: { fd: number; copy: number | null }[] = [];
    let status = 0;
    let setupErr: string | null = plan.error ? plan.error.msg : null;
    let errCode = plan.error?.code ?? 1;
    if (!setupErr) {
      for (const r of plan.redirs) {
        if (!saved.some((s) => s.fd === r.fd)) {
          const had = sys.proc.fds.has(r.fd);
          const copy = had ? sys.dupMin(r.fd, 10) : null;
          if (had && copy && !copy.ok) {
            setupErr = `${r.fd}: ${copy.error.message}`;
            break;
          }
          saved.push({ fd: r.fd, copy: copy && copy.ok ? copy.value : null });
        }
        const e = this.applyRedir(L, sys, r);
        if (e) {
          setupErr = e;
          errCode = 1;
          break;
        }
      }
    }
    const io = new Stdio(sys);
    const prevVars = new Map<string, { value: string; exported: boolean } | undefined>();
    try {
      if (setupErr) {
        io.err(`shellscope: ${setupErr}\n`);
        status = errCode;
      } else if (plan.kind === "noop") {
        if (plan.redirs.length === 0) for (const [n, v] of plan.assigns) if (!this.session.set(n, v)) {
          io.err(`shellscope: ${n}: cannot set variable (too many variables or value too long)\n`);
          status = 1;
        }
      } else {
        for (const [n, v] of plan.assigns) {
          prevVars.set(n, this.session.vars.get(n) ? { ...this.session.vars.get(n)! } : undefined);
          this.session.set(n, v, true);
        }
        const spec = plan.spec!;
        status = spec.run(this.makeCtx(L, spec, plan, sys, io, this.session));
      }
      io.flush();
    } catch (e) {
      if (e instanceof SigPipe) status = 141;
      else if (e instanceof LimitError) {
        L.limit = e;
        this.limitReport(L, e);
        status = 1;
      } else throw e;
    }
    for (const [n, v] of prevVars) {
      if (v) this.session.vars.set(n, v);
      else this.session.unset(n);
    }
    // restore descriptors in reverse order; commit errors from replaced files surface here
    for (const s of saved.reverse()) {
      if (s.copy !== null) {
        sys.dup2(s.copy, s.fd);
        sys.close(s.copy);
      } else if (sys.proc.fds.has(s.fd)) {
        const c = sys.close(s.fd);
        if (!c.ok) sys.deferred.push(c.error);
      }
    }
    // keep 0,1,2 pointing at the terminal if a failure left them empty
    const errs = sys.deferred.splice(0);
    if (errs.length) {
      this.shellWrite(L, `shellscope: write error: ${errs[0].message}\n`);
      if (status === 0) status = 1;
    }
    if (io.failure && status === 0) {
      this.shellWrite(L, `shellscope: write error: ${io.failure.error.message}\n`);
      status = 1;
    }
    void k;
    return status;
  }

  // ---- forked: external programs and pipelines
  private runForked(L: Line, plans: Plan[]): number {
    const k = this.kernel;
    const sh = L.sys;
    const n = plans.length;
    // 1. pipes
    const pipes: { rfd: number; wfd: number }[] = [];
    for (let i = 0; i < n - 1; i++) {
      const p = sh.pipe();
      if (!p.ok) {
        this.shellWrite(L, `shellscope: pipe: ${p.error.message}\n`);
        for (const q of pipes) {
          sh.close(q.rfd);
          sh.close(q.wfd);
        }
        return 1;
      }
      pipes.push(p.value);
    }
    // 2. fork all children (they inherit copies of every shell descriptor)
    const children: Child[] = plans.map((plan, i) => {
      const kind: ProcKind = plan.spec?.builtin ? "subshell" : "external";
      const name = plan.argv[0] ?? "(empty)";
      const session = this.session.clone();
      for (const [nm, v] of plan.assigns) session.set(nm, v, true);
      const proc = sh.spawn(name, plan.argv.length ? plan.argv : [name], kind, session);
      void i;
      return { proc, sys: new Sys(k, L.rec, proc), plan, setupError: null };
    });
    // 3. child-side descriptor setup: pipe ends onto 0/1, redirections, then close everything else
    children.forEach((ch, i) => {
      const s = ch.sys;
      if (i > 0) s.dup2(pipes[i - 1].rfd, 0);
      if (i < n - 1) s.dup2(pipes[i].wfd, 1);
      if (!ch.plan.error) {
        for (const r of ch.plan.redirs) {
          const e = this.applyRedir(L, s, r);
          if (e) {
            ch.setupError = e;
            break;
          }
        }
      } else if (ch.plan.redirs.length && ch.plan.error.msg.includes("ambiguous redirect")) ch.setupError = ch.plan.error.msg;
      for (const fd of s.leaked()) s.close(fd);
    });
    // 4. the parent closes its own copies of the pipe ends, which is what makes end-of-file possible
    for (const q of pipes) {
      sh.close(q.rfd);
      sh.close(q.wfd);
    }
    // 5. schedule: a stage that never reads its input runs before its producer, so the producer meets a closed pipe
    const order: number[] = [];
    for (let i = 0; i < n; i++) {
      const pl = children[i].plan;
      const reads = i === 0 || !!pl.spec?.readsStdin?.(pl.parsed?.operands ?? [], pl.parsed ?? { flags: new Set(), values: new Map(), operands: [] });
      if (!reads && !pl.error && i > 0 && order.includes(i - 1)) order.splice(order.indexOf(i - 1), 0, i);
      else order.push(i);
    }
    // 6. run to completion, one at a time
    for (const i of order) this.runChild(L, children[i]);
    // 7. wait and reap
    sh.waiting(children.map((c) => c.proc));
    let status = 0;
    children.forEach((ch, i) => {
      sh.reap(ch.proc);
      if (i === n - 1) status = ch.proc.exitCode ?? 1;
    });
    sh.proc.state = "RUNNING";
    return status;
  }

  private runChild(L: Line, ch: Child): void {
    const { proc, sys, plan } = ch;
    const k = this.kernel;
    let code = 0;
    let signal: string | undefined;
    sys.run();
    this.eng(L, "process", "EXECVE", plan.argv.join(" "), plan.error ? "exec failed (nothing to run)" : "(conceptual) the program image would be loaded here", plan.error ? "error" : "success", "On a real system the child now calls execve(), replacing itself with the program. The simulator instead calls the command's JavaScript function inside this process record.", "A command that does not exist makes execve() fail, and the child exits with status 127.", "process-lifecycle", {}, proc.pid, "conceptual");
    const io = new Stdio(sys);
    if (L.limit) {
      code = 1;
    } else {
      try {
        if (ch.setupError) {
          io.err(`shellscope: ${ch.setupError}\n`);
          code = 1;
        } else if (plan.error) {
          io.err(`shellscope: ${plan.error.msg}\n`);
          code = plan.error.code;
        } else if (plan.kind === "run" && plan.spec) {
          code = plan.spec.run(this.makeCtx(L, plan.spec, plan, sys, io, proc.session));
        }
        io.flush();
        if (io.failure && code === 0) {
          sys.write(2, `${plan.argv[0]}: write error: ${io.failure.error.message}\n`);
          code = 1;
        }
      } catch (e) {
        if (e instanceof SigPipe) {
          code = 141;
          signal = "SIGPIPE";
          this.eng(L, "stream", "SIGPIPE", `pid ${proc.pid}`, "write to a pipe with no readers: the process is terminated by SIGPIPE", "error", "Writing to a pipe whose read end is closed raises SIGPIPE. By default it terminates the writer silently, with status 128+13 = 141.", "head and similar programs exit early, which is normal; the producer is simply stopped.", "pipes", {}, proc.pid);
        } else if (e instanceof LimitError) {
          L.limit = e;
          this.limitReport(L, e);
          code = 1;
        } else throw e;
      }
    }
    const leaked = sys.leaked();
    if (leaked.length) {
      const names = leaked.map((fd) => `${fd}`).join(", ");
      this.eng(L, "process", "FD_LEAK", `pid ${proc.pid} (${plan.argv[0]}) exited with descriptor(s) ${names} still open`, "leak detected; the kernel will close them", "error", "A process should close every descriptor it opens. The kernel always closes leftovers at exit, but a long-running program that leaks would eventually hit the descriptor limit (EMFILE).", "Close descriptors on every code path, including error paths.", "file-descriptors", { fds: leaked }, proc.pid);
      k.tty.write("err", `shellscope: warning: pid ${proc.pid} (${plan.argv[0]}) exited with ${leaked.length} open descriptor(s) (${names}); the kernel closed them\n`);
    }
    const errs = sys.closeAll(`pid ${proc.pid} exiting`, leaked, (list: FsError[]) => {
      sys.write(2, `${plan.argv[0] ?? "shellscope"}: write error: ${list[0].message}\n`);
      if (code === 0) code = 1;
    });
    if (errs.length && code === 0) code = 1;
    sys.exit(code, signal);
  }

  // ------------------------------------------------------------------------------------------------ command context
  private makeCtx(L: Line, spec: CmdSpec, plan: Plan, sys: Sys, io: Stdio, state: SessionState): Ctx {
    const proc = sys.proc;
    const fs = this.fs;
    const k = this.kernel;
    const args = plan.argv.slice(1);
    const parsed = plan.parsed ?? { flags: new Set<string>(), values: new Map<string, string[]>(), operands: args };
    const self = this;
    const ctx: Ctx = {
      name: spec.name,
      operands: parsed.operands,
      argv: args,
      p: parsed,
      proc,
      sys,
      io,
      k,
      fs,
      rec: L.rec,
      state,
      sh: this.api,
      out: (s) => io.out(s),
      err: (s) => io.err(s),
      errln: (m) => io.err(`${spec.name}: ${m}\n`),
      tick: (n = 1) => k.tick(n),
      resolve: (arg) => L.rec.op("VFS_RESOLVE", arg, fs.resolve(arg, state.cwd), (p) => p, { pid: proc.pid, input: arg }),
      statArg(arg) {
        const a = ctx.resolve(arg);
        if (!a.ok) return a;
        return L.rec.op("VFS_STAT", a.value, fs.stat(a.value), (s) => `${s.type}, ${s.size} bytes`, { pid: proc.pid, path: a.value });
      },
      readStdin: () => io.readAll(0),
      readFile(arg) {
        if (arg === "-") return ctx.readStdin();
        const abs = ctx.resolve(arg);
        if (!abs.ok) return abs;
        if (abs.value === ctx.stdoutPath() && spec.name === "cat") return fail("EINVAL", "input file is output file");
        const fd = sys.open(abs.value, { read: true });
        if (!fd.ok) return fd;
        let text = "";
        let err: FsError | null = null;
        for (;;) {
          k.tick();
          const r = sys.read(fd.value, 4096);
          if (!r.ok) {
            err = r.error;
            break;
          }
          if (r.value === "") break;
          text += r.value;
          if (text.length > MAX_INPUT) {
            err = { code: "EFBIG", message: "input too large" };
            break;
          }
        }
        sys.close(fd.value);
        return err ? { ok: false, error: err } : ok(text);
      },
      writeFile(abs, text, o) {
        const fd = sys.open(abs, o.append ? { write: true, create: true, append: true } : { write: true, create: true, trunc: true });
        if (!fd.ok) return fd;
        let rest = text;
        while (rest !== "") {
          const w = sys.write(fd.value, rest);
          if (!w.ok || w.value <= 0) {
            sys.close(fd.value, { abort: true });
            return w.ok ? fail("EIO", "write made no progress") : w;
          }
          rest = rest.slice(takeBytes(rest, w.value).length);
        }
        const c = sys.close(fd.value);
        return c.ok ? ok(byteLength(text)) : c;
      },
      isBusy(abs) {
        return self.api.liveCwds().some((c) => isSameOrInside(c, abs));
      },
      stdoutPath() {
        const o = proc.fds.get(1);
        return o && o.kind === "file" ? o.path : null;
      },
    };
    return ctx;
  }
}

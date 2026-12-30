import { STRERROR } from "../errors";
import { VAR_NAME } from "../session";
import { GROUPS, HOME, USERS, canAccess } from "../vfs";
import { type CmdSpec, type Ctx, octal } from "./core";

// ------------------------------------------------------------------------------------------------ pwd
const pwd: CmdSpec = {
  name: "pwd",
  usage: "pwd [-L|-P]",
  summary: "Print the current working directory.",
  category: "shell",
  builtin: true,
  opts: [
    { key: "L", short: "L", desc: "logical path (same as -P: there are no symlinks)" },
    { key: "P", short: "P", desc: "physical path" },
  ],
  min: 0,
  max: 0,
  concepts: ["cwd", "builtin-vs-external", "exit-status"],
  native: "Both a shell built-in and /bin/pwd; it reads the process working directory with getcwd().",
  examples: ["pwd"],
  run(c) {
    c.rec.op("VFS_GETCWD", "(none)", { ok: true as const, value: c.state.cwd }, (v) => v, { pid: c.proc.pid, cwd: c.state.cwd });
    c.out(c.state.cwd + "\n");
    return 0;
  },
};

// ------------------------------------------------------------------------------------------------ cd
const cd: CmdSpec = {
  name: "cd",
  usage: "cd [dir | -]",
  summary: "Change the working directory (no argument: home; '-': previous).",
  category: "shell",
  builtin: true,
  opts: [
    { key: "L", short: "L", desc: "logical (accepted, same as -P)" },
    { key: "P", short: "P", desc: "physical (accepted)" },
  ],
  min: 0,
  max: 1,
  concepts: ["builtin-vs-external", "cwd", "permissions"],
  native: "Shell built-in: it must run inside the shell process because chdir() only affects the calling process.",
  examples: ["cd projects", "cd ..", "cd -"],
  run(c) {
    let arg = c.operands[0];
    let announce = false;
    if (arg === undefined) {
      const home = c.state.get("HOME");
      if (home === undefined || home === "") {
        c.errln("HOME not set");
        return 1;
      }
      arg = home;
    } else if (arg === "-") {
      const old = c.state.get("OLDPWD");
      if (old === undefined || old === "") {
        c.errln("OLDPWD not set");
        return 1;
      }
      arg = old;
      announce = true;
    }
    const abs = c.resolve(arg);
    if (!abs.ok) {
      c.errln(`${arg}: ${abs.error.message}`);
      return 1;
    }
    const before = c.state.cwd;
    const r = c.rec.op("VFS_CHDIR", abs.value, c.fs.chdirCheck(abs.value), (p) => `cwd: ${before} -> ${p}`, { pid: c.proc.pid, before, after: abs.value });
    if (!r.ok) {
      c.errln(`${arg}: ${r.error.message}`);
      return 1;
    }
    c.state.cwd = abs.value;
    c.state.set("OLDPWD", before, true);
    c.state.set("PWD", abs.value, true);
    if (announce) c.out(abs.value + "\n");
    return 0;
  },
};

// ------------------------------------------------------------------------------------------------ exit
const exit: CmdSpec = {
  name: "exit",
  usage: "exit [status]",
  summary: "End the shell session (or the current pipeline stage) with a status.",
  category: "shell",
  builtin: true,
  opts: [],
  raw: true,
  min: 0,
  max: 1,
  concepts: ["exit-status", "builtin-vs-external"],
  native: "Shell built-in: exit() terminates the shell process itself, so it cannot be an external program.",
  examples: ["exit", "exit 3"],
  run(c) {
    if (c.argv.length > 1) {
      c.errln("too many arguments");
      return 1;
    }
    let code = c.state.lastStatus;
    if (c.argv.length === 1) {
      if (!/^[+-]?[0-9]+$/.test(c.argv[0])) {
        c.errln(`${c.argv[0]}: numeric argument required`);
        code = 2;
      } else code = ((Number(c.argv[0]) % 256) + 256) % 256;
    }
    if (c.proc.kind === "shell") c.sh.requestExit(code);
    return code;
  },
};

// ------------------------------------------------------------------------------------------------ history
const history: CmdSpec = {
  name: "history",
  usage: "history [-c] [N]",
  summary: "Show (or clear) the command history.",
  category: "shell",
  builtin: true,
  opts: [{ key: "c", short: "c", desc: "clear the history" }],
  min: 0,
  max: 1,
  concepts: ["builtin-vs-external"],
  native: "Shell built-in: the history list lives inside the shell process.",
  examples: ["history", "history 5"],
  run(c) {
    if (c.p.flags.has("c")) {
      c.sh.clearHistory();
      return 0;
    }
    let list = c.sh.history();
    if (c.operands[0] !== undefined) {
      if (!/^[0-9]+$/.test(c.operands[0])) {
        c.errln(`${c.operands[0]}: numeric argument required`);
        return 1;
      }
      const n = Number(c.operands[0]);
      list = n === 0 ? [] : list.slice(-n);
    }
    const w = Math.max(5, ...list.map((h) => String(h.n).length));
    for (const h of list) c.out(`${String(h.n).padStart(w)}  ${h.text}\n`);
    return 0;
  },
};

// ------------------------------------------------------------------------------------------------ whoami / id / uname
const whoami: CmdSpec = {
  name: "whoami",
  usage: "whoami",
  summary: "Print the current user name.",
  category: "system",
  builtin: false,
  opts: [],
  min: 0,
  max: 0,
  concepts: ["permissions", "builtin-vs-external"],
  native: "External program: it calls geteuid() and looks the number up in /etc/passwd.",
  run(c) {
    c.out(c.fs.user.user + "\n");
    return 0;
  },
};

const id: CmdSpec = {
  name: "id",
  usage: "id [-u|-g|-G] [-n] [user]",
  summary: "Print user and group identity.",
  category: "system",
  builtin: false,
  opts: [
    { key: "u", short: "u", desc: "print only the user ID" },
    { key: "g", short: "g", desc: "print only the group ID" },
    { key: "G", short: "G", desc: "print all group IDs" },
    { key: "n", short: "n", desc: "print names instead of numbers" },
  ],
  min: 0,
  max: 1,
  concepts: ["permissions", "builtin-vs-external"],
  native: "External program: it calls getuid()/getgid()/getgroups() and maps the numbers to names.",
  examples: ["id", "id -un", "id root"],
  run(c) {
    const who = c.operands[0] ?? c.fs.user.user;
    const u = USERS.find((x) => x.name === who);
    if (!u) {
      c.errln(`'${who}': no such user`);
      return 1;
    }
    const gname = GROUPS.find((g) => g.gid === u.gid)!.name;
    const only = ["u", "g", "G"].filter((k) => c.p.flags.has(k));
    if (c.p.flags.has("n") && only.length === 0) {
      c.errln("cannot print only names or real IDs in default format");
      return 1;
    }
    if (only.length > 1) {
      c.errln("cannot print \"only\" of more than one choice");
      return 1;
    }
    const names = c.p.flags.has("n");
    if (only[0] === "u") c.out(`${names ? u.name : u.uid}\n`);
    else if (only[0] === "g") c.out(`${names ? gname : u.gid}\n`);
    else if (only[0] === "G") c.out(`${names ? gname : u.gid}\n`);
    else c.out(`uid=${u.uid}(${u.name}) gid=${u.gid}(${gname}) groups=${u.gid}(${gname})\n`);
    return 0;
  },
};

const uname: CmdSpec = {
  name: "uname",
  usage: "uname [-asnrvmo]",
  summary: "Print system information (of the simulator, not of your computer).",
  category: "system",
  builtin: false,
  opts: [
    { key: "a", short: "a", desc: "all information" },
    { key: "s", short: "s", desc: "kernel name" },
    { key: "n", short: "n", desc: "node (host) name" },
    { key: "r", short: "r", desc: "kernel release" },
    { key: "v", short: "v", desc: "kernel version" },
    { key: "m", short: "m", desc: "machine" },
    { key: "o", short: "o", desc: "operating system" },
  ],
  min: 0,
  max: 0,
  concepts: ["library-vs-syscall", "builtin-vs-external"],
  native: "External program: it calls the uname() system call, which fills a struct utsname.",
  examples: ["uname", "uname -a"],
  run(c) {
    const host = c.state.get("HOSTNAME") ?? "shellscope";
    const all: [string, string][] = [
      ["s", "ShellScope"],
      ["n", host],
      ["r", "2.0.0-sim"],
      ["v", "#1 simulated"],
      ["m", "browser"],
      ["o", "ShellScope-Sim"],
    ];
    const picked = c.p.flags.has("a") ? all : all.filter(([k]) => c.p.flags.has(k));
    const out = (picked.length ? picked : [all[0]]).map(([, v]) => v);
    c.out(out.join(" ") + "\n");
    return 0;
  },
};

// ------------------------------------------------------------------------------------------------ which
const which: CmdSpec = {
  name: "which",
  usage: "which [-a] name...",
  summary: "Show how each command name would be resolved.",
  category: "system",
  builtin: false,
  opts: [{ key: "a", short: "a", desc: "(accepted) print all matches" }],
  min: 1,
  max: Infinity,
  concepts: ["builtin-vs-external", "parsing"],
  native: "External program: it walks the directories listed in $PATH looking for an executable file.",
  examples: ["which ls", "which cd"],
  run(c) {
    const path = (c.state.get("PATH") ?? "").split(":");
    const dir = path.find((d) => d === "/usr/bin" || d === "/bin");
    let status = 0;
    for (const n of c.operands) {
      c.tick();
      if (n.includes("/")) {
        const abs = c.resolve(n);
        const st = abs.ok ? c.fs.stat(abs.value) : null;
        if (st && st.ok && st.value.type === "file" && (st.value.mode & 0o111) !== 0) c.out(n + "\n");
        else status = 1;
        continue;
      }
      const spec = c.sh.findCommand(n);
      if (spec && spec.builtin && spec.category === "shell") c.out(`${n}: shell built-in command\n`);
      else if (spec && dir) c.out(`${dir}/${n}\n`);
      else {
        c.err(`which: no ${n} in (${c.state.get("PATH") ?? ""})\n`);
        status = 1;
      }
    }
    return status;
  },
};

// ------------------------------------------------------------------------------------------------ env / export / unset
const env: CmdSpec = {
  name: "env",
  usage: "env",
  summary: "Print the exported environment variables.",
  category: "system",
  builtin: false,
  opts: [],
  min: 0,
  max: 0,
  concepts: ["parsing", "process-lifecycle"],
  native: "External program: the environment is a block of NAME=value strings the kernel hands to every new process (execve).",
  examples: ["env", "export GREETING=hello; echo $GREETING"],
  run(c) {
    for (const [k, v] of c.state.exported()) c.out(`${k}=${v}\n`);
    return 0;
  },
};

const exportCmd: CmdSpec = {
  name: "export",
  usage: "export [NAME[=value]...]",
  summary: "Set shell variables and mark them for export to child processes.",
  category: "shell",
  builtin: true,
  opts: [],
  min: 0,
  max: Infinity,
  concepts: ["builtin-vs-external", "process-lifecycle"],
  native: "Shell built-in: it edits the shell's own variable table, which a child process could not do.",
  examples: ["export NAME=value", "export"],
  run(c) {
    if (c.operands.length === 0) {
      for (const [k, v] of c.state.exported()) c.out(`declare -x ${k}="${v.replace(/(["\\$`])/g, "\\$1")}"\n`);
      return 0;
    }
    let status = 0;
    for (const a of c.operands) {
      const eq = a.indexOf("=");
      const name = eq === -1 ? a : a.slice(0, eq);
      if (!VAR_NAME.test(name)) {
        c.errln(`'${a}': not a valid identifier`);
        status = 1;
        continue;
      }
      const cur = c.state.get(name);
      if (!c.state.set(name, eq === -1 ? (cur ?? "") : a.slice(eq + 1), true)) {
        c.errln(`${name}: could not set variable (too many variables or value too long)`);
        status = 1;
      }
    }
    return status;
  },
};

const unset: CmdSpec = {
  name: "unset",
  usage: "unset NAME...",
  summary: "Remove shell variables.",
  category: "shell",
  builtin: true,
  opts: [{ key: "v", short: "v", desc: "treat names as variables (default)" }],
  min: 1,
  max: Infinity,
  concepts: ["builtin-vs-external"],
  native: "Shell built-in.",
  run(c) {
    let status = 0;
    for (const n of c.operands) {
      if (!VAR_NAME.test(n)) {
        c.errln(`'${n}': not a valid identifier`);
        status = 1;
      } else c.state.unset(n);
    }
    return status;
  },
};

// ------------------------------------------------------------------------------------------------ true / false
const trueCmd: CmdSpec = {
  name: "true",
  usage: "true",
  summary: "Do nothing, successfully (exit status 0).",
  category: "shell",
  builtin: true,
  opts: [],
  raw: true,
  min: 0,
  max: Infinity,
  concepts: ["exit-status"],
  native: "Shell built-in (also /usr/bin/true).",
  run: () => 0,
};
const falseCmd: CmdSpec = {
  name: "false",
  usage: "false",
  summary: "Do nothing, unsuccessfully (exit status 1).",
  category: "shell",
  builtin: true,
  opts: [],
  raw: true,
  min: 0,
  max: Infinity,
  concepts: ["exit-status"],
  native: "Shell built-in (also /usr/bin/false).",
  run: () => 1,
};

// ------------------------------------------------------------------------------------------------ help / clear
const help: CmdSpec = {
  name: "help",
  usage: "help [command]",
  summary: "List commands, or describe one.",
  category: "shell",
  builtin: true,
  opts: [],
  min: 0,
  max: 1,
  concepts: ["builtin-vs-external", "parsing"],
  native: "Shell built-in in most shells (bash has its own help).",
  run(c) {
    const cmds = c.sh.commands();
    if (c.operands[0]) {
      const s = cmds.find((x) => x.name === c.operands[0]);
      if (!s) {
        c.errln(`no help for '${c.operands[0]}'`);
        return 1;
      }
      c.out(`${s.usage}\n${s.summary}\n`);
      if (s.opts.length) {
        c.out("Options:\n");
        for (const o of s.opts) {
          const flag = [o.short ? `-${o.short}` : "", o.long ? `--${o.long}` : ""].filter(Boolean).join(", ");
          c.out(`  ${(flag + (o.arg ? ` ${o.arg}` : "")).padEnd(22)} ${o.desc}\n`);
        }
      }
      c.out(`Native model: ${s.native}\n`);
      if (s.examples?.length) c.out(`Examples: ${s.examples.join("  |  ")}\n`);
      return 0;
    }
    const groups: [string, string][] = [
      ["files", "Files and directories"],
      ["text", "Text processing (work on files or on a pipe)"],
      ["system", "System information"],
      ["shell", "Shell built-ins"],
      ["lab", "Lab fixtures"],
    ];
    for (const [cat, title] of groups) {
      const list = cmds.filter((x) => x.category === cat);
      if (!list.length) continue;
      c.out(`${title}:\n  ${list.map((x) => x.name).join(" ")}\n`);
    }
    c.out("\nSyntax: quotes, \\ escapes, ';' lists, '|' pipes, < > >> 2> 2>&1 redirection, $VAR, NAME=value, # comments.\nTry 'help cp' for details on one command.\n");
    return 0;
  },
};

const clear: CmdSpec = {
  name: "clear",
  usage: "clear",
  summary: "Clear the visible terminal (files are not deleted).",
  category: "shell",
  builtin: false,
  opts: [],
  min: 0,
  max: 0,
  concepts: ["builtin-vs-external"],
  native: "External program that prints a terminal control sequence. Here it only resets the on-screen scrollback.",
  run(c) {
    c.sh.requestClear();
    return 0;
  },
};

// ------------------------------------------------------------------------------------------------ lab fixtures
const lab: CmdSpec = {
  name: "lab",
  usage: "lab leak [N] | lab emfile",
  summary: "Simulator fixtures that cause failures on purpose (descriptor leak, descriptor exhaustion).",
  category: "lab",
  builtin: false,
  opts: [],
  raw: true,
  min: 1,
  max: 2,
  concepts: ["file-descriptors", "cleanup"],
  native: "Not a real command. It exists so the Error Lab can demonstrate leaks and EMFILE through the real interpreter.",
  examples: ["lab leak 3", "lab emfile"],
  run(c: Ctx) {
    const sub = c.argv[0];
    if (sub === "leak") {
      const n = c.argv[1] === undefined ? 2 : Number(c.argv[1]);
      if (!Number.isInteger(n) || n < 1 || n > 5) {
        c.errln("leak: N must be an integer from 1 to 5");
        return 2;
      }
      let opened = 0;
      for (let i = 0; i < n; i++) if (c.sys.open("/etc/hostname", { read: true }).ok) opened++;
      c.out(`opened ${opened} file(s) and exiting without closing them\n`);
      return 0;
    }
    if (sub === "emfile") {
      const fds: number[] = [];
      let last = "";
      for (;;) {
        const r = c.sys.open("/etc/hostname", { read: true });
        if (!r.ok) {
          last = r.error.message;
          break;
        }
        fds.push(r.value);
        c.tick();
      }
      for (const fd of fds) c.sys.close(fd);
      c.errln(`open failed after ${fds.length} descriptors: ${last}`);
      return 1;
    }
    c.errln("usage: lab leak [N] | lab emfile");
    return 2;
  },
};

export const SYSTEM_COMMANDS: CmdSpec[] = [pwd, cd, exit, history, whoami, id, uname, which, env, exportCmd, unset, trueCmd, falseCmd, help, clear, lab];

export { HOME, STRERROR, canAccess, octal };

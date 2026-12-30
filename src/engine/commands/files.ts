import { matchGlob } from "../glob";
import { lastValue, parseCount } from "../options";
import { byteLength } from "../utf8";
import { type DirEntry, type Stat, basename, dirname, isSameOrInside, joinPath } from "../vfs";
import { type CmdSpec, type Ctx, fmtDate, humanSize, joinDisplay, linesOf, listAbs, modeStr, octal, parseMode, plural, statAbs } from "./core";

const base = (c: Ctx) => ({ pid: c.proc.pid });
const isTty = (c: Ctx) => c.proc.fds.get(1)?.kind === "tty";

// ================================================================================================ ls
function sortEntries(list: DirEntry[], c: Ctx): DirEntry[] {
  const out = [...list];
  if (c.p.flags.has("S")) out.sort((a, b) => b.size - a.size || (a.name < b.name ? -1 : 1));
  else if (c.p.flags.has("t")) out.sort((a, b) => b.mtime - a.mtime || (a.name < b.name ? -1 : 1));
  if (c.p.flags.has("r")) out.reverse();
  return out;
}

const suffix = (c: Ctx, s: Stat): string => (c.p.flags.has("F") ? (s.type === "directory" ? "/" : (s.mode & 0o111) !== 0 ? "*" : "") : "");

function longLines(c: Ctx, items: { name: string; st: Stat }[]): string[] {
  const human = c.p.flags.has("h");
  const sz = (n: number) => (human ? humanSize(n) : String(n));
  const wl = Math.max(1, ...items.map((i) => String(i.st.nlink).length));
  const wo = Math.max(1, ...items.map((i) => i.st.owner.length));
  const wg = Math.max(1, ...items.map((i) => i.st.group.length));
  const ws = Math.max(1, ...items.map((i) => sz(i.st.size).length));
  return items.map((i) => `${modeStr(i.st)} ${String(i.st.nlink).padStart(wl)} ${i.st.owner.padEnd(wo)} ${i.st.group.padEnd(wg)} ${sz(i.st.size).padStart(ws)} ${fmtDate(i.st.mtime)} ${i.name}${suffix(c, i.st)}`);
}

function columns(names: string[]): string[] {
  if (names.length === 0) return [];
  const width = 80;
  const len = (n: string) => [...n].length;
  // like GNU ls: the most columns whose individual widths (+2 spacing) still fit in the line, filled down then across
  for (let cols = names.length; cols >= 1; cols--) {
    const rows = Math.ceil(names.length / cols);
    const used = Math.ceil(names.length / rows);
    const widths: number[] = [];
    for (let col = 0; col < used; col++) {
      let w = 0;
      for (let r = 0; r < rows && col * rows + r < names.length; r++) w = Math.max(w, len(names[col * rows + r]));
      widths.push(w);
    }
    const total = widths.reduce((a, b) => a + b, 0) + 2 * (used - 1);
    if (total > width && cols > 1) continue;
    const out: string[] = [];
    for (let r = 0; r < rows; r++) {
      let line = "";
      for (let col = 0; col < used && col * rows + r < names.length; col++) {
        const n = names[col * rows + r];
        const lastInRow = col === used - 1 || (col + 1) * rows + r >= names.length;
        line += lastInRow ? n : n + " ".repeat(widths[col] + 2 - len(n));
      }
      out.push(line);
    }
    return out;
  }
  return names;
}

const ls: CmdSpec = {
  name: "ls",
  usage: "ls [-aAlRdhrtSF1] [file...]",
  summary: "List directory contents.",
  category: "files",
  builtin: false,
  opts: [
    { key: "a", short: "a", long: "all", desc: "include entries starting with '.'" },
    { key: "A", short: "A", long: "almost-all", desc: "like -a but without '.' and '..'" },
    { key: "l", short: "l", desc: "long listing: permissions, owner, size, time" },
    { key: "d", short: "d", long: "directory", desc: "list directories themselves, not their contents" },
    { key: "R", short: "R", long: "recursive", desc: "list subdirectories recursively" },
    { key: "h", short: "h", long: "human-readable", desc: "with -l, sizes like 1.5K" },
    { key: "r", short: "r", long: "reverse", desc: "reverse the sort order" },
    { key: "t", short: "t", desc: "sort by modification time, newest first" },
    { key: "S", short: "S", desc: "sort by size, largest first" },
    { key: "F", short: "F", long: "classify", desc: "append / to directories and * to executables" },
    { key: "1", short: "1", desc: "one entry per line" },
  ],
  min: 0,
  max: Infinity,
  concepts: ["directories", "permissions", "exit-status"],
  native: "External program: opendir()/readdir() for directories and stat() for the metadata shown by -l.",
  examples: ["ls", "ls -la", "ls -lh data", "ls -R projects"],
  run(c) {
    const ops = c.operands.length ? c.operands : ["."];
    let status = 0;
    const files: { name: string; st: Stat }[] = [];
    const dirs: { disp: string; abs: string }[] = [];
    for (const arg of ops) {
      c.tick();
      const abs = c.resolve(arg);
      if (!abs.ok) {
        c.errln(`cannot access '${arg}': ${abs.error.message}`);
        status = 2;
        continue;
      }
      const st = statAbs(c, abs.value);
      if (!st.ok) {
        c.errln(`cannot access '${arg}': ${st.error.message}`);
        status = 2;
        continue;
      }
      if (st.value.type === "directory" && !c.p.flags.has("d")) dirs.push({ disp: arg, abs: abs.value });
      else files.push({ name: arg, st: st.value });
    }
    const emit = (items: { name: string; st: Stat }[], total?: number) => {
      if (c.p.flags.has("l")) {
        if (total !== undefined) c.out(`total ${total}\n`);
        for (const l of longLines(c, items)) c.out(l + "\n");
      } else {
        const names = items.map((i) => i.name + suffix(c, i.st));
        if (isTty(c) && !c.p.flags.has("1")) for (const l of columns(names)) c.out(l + "\n");
        else for (const n of names) c.out(n + "\n");
      }
    };
    if (files.length) emit(files);
    const showHeaders = ops.length > 1 || c.p.flags.has("R");
    let first = files.length === 0;
    const listDirectory = (disp: string, abs: string, depth: number): void => {
      if (depth > 32) return;
      if (showHeaders) {
        if (!first) c.out("\n");
        c.out(`${disp}:\n`);
      }
      first = false;
      const r = listAbs(c, abs);
      if (!r.ok) {
        c.errln(`cannot open directory '${disp}': ${r.error.message}`);
        status = 2;
        return;
      }
      let entries = r.value;
      const all = c.p.flags.has("a");
      const almost = c.p.flags.has("A");
      const dot: { name: string; st: Stat }[] = [];
      if (all) {
        const self = c.fs.stat(abs);
        const parent = c.fs.stat(dirname(abs));
        if (self.ok) dot.push({ name: ".", st: self.value });
        if (parent.ok) dot.push({ name: "..", st: parent.value });
      }
      if (!all && !almost) entries = entries.filter((e) => !e.name.startsWith("."));
      entries = sortEntries(entries, c);
      const items = [...dot, ...entries.map((e) => ({ name: e.name, st: e as Stat }))];
      const total = items.reduce((n, i) => n + i.st.blocks, 0);
      emit(items, c.p.flags.has("l") ? total : undefined);
      if (c.p.flags.has("R")) for (const e of entries) if (e.type === "directory") listDirectory(joinDisplay(disp, e.name), joinPath(abs, e.name), depth + 1);
    };
    for (const d of dirs) listDirectory(d.disp, d.abs, 0);
    return status;
  },
};

// ================================================================================================ cat
const cat: CmdSpec = {
  name: "cat",
  usage: "cat [-nbEs] [file...]",
  summary: "Print files (or standard input) to standard output.",
  category: "files",
  builtin: false,
  opts: [
    { key: "n", short: "n", long: "number", desc: "number all output lines" },
    { key: "b", short: "b", long: "number-nonblank", desc: "number non-empty output lines" },
    { key: "E", short: "E", long: "show-ends", desc: "show $ at the end of each line" },
    { key: "s", short: "s", long: "squeeze-blank", desc: "squeeze repeated blank lines" },
  ],
  min: 0,
  max: Infinity,
  readsStdin: (ops) => ops.length === 0 || ops.includes("-"),
  concepts: ["file-descriptors", "pipes", "streams"],
  native: "External program: open(), then a loop of read() and write(1, ...), then close().",
  examples: ["cat notes.txt", "cat -n data/words.txt", "echo hi | cat"],
  run(c) {
    let status = 0;
    const ops = c.operands.length ? c.operands : ["-"];
    let num = 0;
    let prevBlank = false;
    for (const arg of ops) {
      c.tick();
      const r = c.readFile(arg);
      if (!r.ok) {
        c.errln(`${arg}: ${r.error.message}`);
        status = 1;
        continue;
      }
      if (!c.p.flags.has("n") && !c.p.flags.has("b") && !c.p.flags.has("E") && !c.p.flags.has("s")) {
        c.out(r.value);
        continue;
      }
      const endsNl = r.value.endsWith("\n");
      for (const line of linesOf(r.value)) {
        c.tick();
        const blank = line === "";
        if (c.p.flags.has("s") && blank && prevBlank) continue;
        prevBlank = blank;
        let s = line;
        if (c.p.flags.has("b") ? !blank : c.p.flags.has("n")) s = `${String(++num).padStart(6)}\t${s}`;
        if (c.p.flags.has("E")) s += "$";
        c.out(s + "\n");
      }
      void endsNl;
    }
    return status;
  },
};

// ================================================================================================ recursion helper
interface Walked {
  abs: string;
  disp: string;
  st: Stat;
}

/** Depth-first (children before parent) list of everything under a directory, with errors collected. */
function walkPost(c: Ctx, abs: string, disp: string, errors: { path: string; msg: string }[], depth = 0): Walked[] {
  const out: Walked[] = [];
  if (depth > 32) return out;
  const l = listAbs(c, abs);
  if (!l.ok) {
    errors.push({ path: disp, msg: l.error.message });
    return out;
  }
  for (const e of l.value) {
    c.tick();
    const cabs = joinPath(abs, e.name);
    const cdisp = joinDisplay(disp, e.name);
    if (e.type === "directory") out.push(...walkPost(c, cabs, cdisp, errors, depth + 1));
    out.push({ abs: cabs, disp: cdisp, st: e });
  }
  return out;
}

const refuseRoot = (abs: string) => abs === "/";

// ================================================================================================ rm
const rm: CmdSpec = {
  name: "rm",
  usage: "rm [-frdv] file...",
  summary: "Remove files (and with -r, directories).",
  category: "files",
  builtin: false,
  opts: [
    { key: "f", short: "f", long: "force", desc: "ignore missing files, never fail for them" },
    { key: "r", short: "r", long: "recursive", desc: "remove directories and their contents" },
    { key: "R", short: "R", desc: "same as -r" },
    { key: "d", short: "d", long: "dir", desc: "remove empty directories" },
    { key: "v", short: "v", long: "verbose", desc: "print each removal" },
  ],
  min: 1,
  max: Infinity,
  concepts: ["directories", "permissions", "exit-status"],
  native: "External program: unlink() for files and rmdir() for directories; recursion walks with opendir()/readdir().",
  examples: ["rm old.txt", "rm -r build", "rm -f missing.txt"],
  run(c) {
    let status = 0;
    const recursive = c.p.flags.has("r") || c.p.flags.has("R");
    const force = c.p.flags.has("f");
    const verbose = c.p.flags.has("v");
    for (const arg of c.operands) {
      c.tick();
      const bn = arg.replace(/\/+$/, "").split("/").pop() ?? "";
      if (bn === "." || bn === "..") {
        c.errln(`refusing to remove '.' or '..' directory: skipping '${arg}'`);
        status = 1;
        continue;
      }
      const abs = c.resolve(arg);
      if (!abs.ok) {
        if (!(force && (abs.error.code === "ENOENT" || abs.error.code === "ENOTDIR"))) {
          c.errln(`cannot remove '${arg}': ${abs.error.message}`);
          status = 1;
        }
        continue;
      }
      if (refuseRoot(abs.value)) {
        c.errln(`it is dangerous to operate recursively on '/'`);
        status = 1;
        continue;
      }
      const st = statAbs(c, abs.value);
      if (!st.ok) {
        if (!(force && st.error.code === "ENOENT")) {
          c.errln(`cannot remove '${arg}': ${st.error.message}`);
          status = 1;
        }
        continue;
      }
      if (c.isBusy(abs.value)) {
        c.errln(`cannot remove '${arg}': Device or resource busy (it contains the shell's working directory)`);
        status = 1;
        continue;
      }
      const rmOne = (a: string, disp: string, isDir: boolean): boolean => {
        const r = isDir
          ? c.rec.op("VFS_RMDIR", a, c.fs.rmdir(a), () => `removed directory ${a}`, { ...base(c), path: a })
          : c.rec.op("VFS_UNLINK", a, c.fs.unlink(a), () => `removed ${a}`, { ...base(c), path: a });
        if (!r.ok) {
          c.errln(`cannot remove '${disp}': ${r.error.message}`);
          status = 1;
          return false;
        }
        if (verbose) c.out(`removed ${isDir ? "directory " : ""}'${disp}'\n`);
        return true;
      };
      if (st.value.type === "file") {
        rmOne(abs.value, arg, false);
      } else if (recursive) {
        const errors: { path: string; msg: string }[] = [];
        const items = walkPost(c, abs.value, arg, errors);
        let failed = errors.length > 0;
        for (const e of errors) {
          c.errln(`cannot remove '${e.path}': ${e.msg}`);
          status = 1;
        }
        for (const it of items) if (!rmOne(it.abs, it.disp, it.st.type === "directory")) failed = true;
        // a directory that still has contents cannot be removed; rmdir reports the reason
        if (!failed) rmOne(abs.value, arg, true);
        else {
          c.errln(`cannot remove '${arg}': Directory not empty`);
          status = 1;
        }
      } else if (c.p.flags.has("d")) {
        rmOne(abs.value, arg, true);
      } else {
        c.errln(`cannot remove '${arg}': Is a directory`);
        status = 1;
      }
    }
    return status;
  },
};

// ================================================================================================ rmdir
const rmdir: CmdSpec = {
  name: "rmdir",
  usage: "rmdir [-pv] dir...",
  summary: "Remove empty directories.",
  category: "files",
  builtin: false,
  opts: [
    { key: "p", short: "p", long: "parents", desc: "also remove empty parent directories" },
    { key: "v", short: "v", long: "verbose", desc: "print each removal" },
  ],
  min: 1,
  max: Infinity,
  concepts: ["directories", "exit-status"],
  native: "External program: rmdir().",
  examples: ["rmdir empty", "rmdir -p a/b/c"],
  run(c) {
    let status = 0;
    for (const arg of c.operands) {
      c.tick();
      let disp = arg.replace(/\/+$/, "") || "/";
      for (;;) {
        const abs = c.resolve(disp);
        if (!abs.ok) {
          c.errln(`failed to remove '${disp}': ${abs.error.message}`);
          status = 1;
          break;
        }
        if (c.isBusy(abs.value)) {
          c.errln(`failed to remove '${disp}': Device or resource busy`);
          status = 1;
          break;
        }
        const r = c.rec.op("VFS_RMDIR", abs.value, c.fs.rmdir(abs.value), () => `removed directory ${abs.value}`, { ...base(c), path: abs.value });
        if (!r.ok) {
          c.errln(`failed to remove '${disp}': ${r.error.message}`);
          status = 1;
          break;
        }
        if (c.p.flags.has("v")) c.out(`rmdir: removing directory, '${disp}'\n`);
        if (!c.p.flags.has("p") || !disp.includes("/")) break;
        const parent = disp.slice(0, disp.lastIndexOf("/"));
        if (parent === "") break;
        disp = parent;
      }
    }
    return status;
  },
};

// ================================================================================================ mkdir
const mkdir: CmdSpec = {
  name: "mkdir",
  usage: "mkdir [-pv] [-m MODE] dir...",
  summary: "Create directories.",
  category: "files",
  builtin: false,
  opts: [
    { key: "p", short: "p", long: "parents", desc: "create parents as needed; no error if it exists" },
    { key: "v", short: "v", long: "verbose", desc: "print each created directory" },
    { key: "m", short: "m", long: "mode", arg: "MODE", desc: "set permission bits (octal or symbolic)" },
  ],
  min: 1,
  max: Infinity,
  concepts: ["directories", "permissions", "exit-status"],
  native: "External program: mkdir(); with -p it repeats mkdir() for each missing component.",
  examples: ["mkdir work", "mkdir -p a/b/c", "mkdir -m 700 private"],
  run(c) {
    let status = 0;
    const modeArg = lastValue(c.p, "m");
    let mode: number | null = null;
    if (modeArg !== undefined) {
      mode = parseMode(modeArg, 0o777, true);
      if (mode === null) {
        c.errln(`invalid mode '${modeArg}'`);
        return 1;
      }
    }
    for (const arg of c.operands) {
      c.tick();
      const abs = c.resolve(arg);
      if (!abs.ok) {
        c.errln(`cannot create directory '${arg}': ${abs.error.message}`);
        status = 1;
        continue;
      }
      if (c.p.flags.has("p")) {
        const existing = c.fs.stat(abs.value);
        if (existing.ok) {
          statAbs(c, abs.value);
          if (existing.value.type === "directory") continue;
          c.errln(`cannot create directory '${arg}': File exists`);
          status = 1;
          continue;
        }
        const r = c.rec.op("VFS_MKDIR_P", abs.value, c.fs.mkdirp(abs.value), (l) => `created ${l.length} director${l.length === 1 ? "y" : "ies"}`, { ...base(c), path: abs.value });
        if (!r.ok) {
          c.errln(`cannot create directory '${arg}': ${r.error.message}`);
          status = 1;
          continue;
        }
        if (mode !== null) c.rec.op("VFS_CHMOD", abs.value, c.fs.chmod(abs.value, mode), (m) => `mode ${octal(m)}`, { ...base(c), path: abs.value });
        if (c.p.flags.has("v")) for (const p of r.value) c.out(`mkdir: created directory '${p}'\n`);
        continue;
      }
      const r = c.rec.op("VFS_MKDIR", abs.value, c.fs.mkdir(abs.value), () => `created directory ${abs.value}`, { ...base(c), path: abs.value });
      if (!r.ok) {
        c.errln(`cannot create directory '${arg}': ${r.error.message}`);
        status = 1;
        continue;
      }
      if (mode !== null) c.rec.op("VFS_CHMOD", abs.value, c.fs.chmod(abs.value, mode), (m) => `mode ${octal(m)}`, { ...base(c), path: abs.value });
      if (c.p.flags.has("v")) c.out(`mkdir: created directory '${arg}'\n`);
    }
    return status;
  },
};

// ================================================================================================ touch
const touch: CmdSpec = {
  name: "touch",
  usage: "touch [-c] file...",
  summary: "Create empty files, or update timestamps of existing ones.",
  category: "files",
  builtin: false,
  opts: [{ key: "c", short: "c", long: "no-create", desc: "do not create missing files" }],
  min: 1,
  max: Infinity,
  concepts: ["file-descriptors", "permissions", "exit-status"],
  native: "External program: utimensat() for existing files, or open(O_CREAT) followed by close() for new ones.",
  examples: ["touch new.txt", "touch -c maybe.txt"],
  run(c) {
    let status = 0;
    for (const arg of c.operands) {
      c.tick();
      const abs = c.resolve(arg);
      if (!abs.ok) {
        c.errln(`cannot touch '${arg}': ${abs.error.message}`);
        status = 1;
        continue;
      }
      const st = statAbs(c, abs.value);
      if (st.ok) {
        const r = c.rec.op("VFS_UTIMES", abs.value, c.fs.utimes(abs.value), () => `timestamps of ${abs.value} updated`, { ...base(c), path: abs.value });
        if (!r.ok) {
          c.errln(`cannot touch '${arg}': ${r.error.message}`);
          status = 1;
        }
        continue;
      }
      if (st.error.code !== "ENOENT") {
        c.errln(`cannot touch '${arg}': ${st.error.message}`);
        status = 1;
        continue;
      }
      if (c.p.flags.has("c")) continue;
      const r = c.rec.op("VFS_CREATE", abs.value, c.fs.createFile(abs.value, ""), () => `created empty file ${abs.value}`, { ...base(c), path: abs.value });
      if (!r.ok) {
        c.errln(`cannot touch '${arg}': ${r.error.message}`);
        status = 1;
      }
    }
    return status;
  },
};

// ================================================================================================ cp
interface CopyCtx {
  c: Ctx;
  force: boolean;
  noClobber: boolean;
  verbose: boolean;
  status: number;
}

function copyFile(k: CopyCtx, src: string, srcDisp: string, dst: string, dstDisp: string, mode: number): boolean {
  const { c } = k;
  const exists = c.fs.stat(dst);
  if (exists.ok && k.noClobber) return true;
  const sfd = c.sys.open(src, { read: true });
  if (!sfd.ok) {
    c.errln(`cannot open '${srcDisp}' for reading: ${sfd.error.message}`);
    k.status = 1;
    return false;
  }
  const dfd = c.sys.open(dst, { write: true, create: true, trunc: true, mode, unlinkOnAbort: true });
  if (!dfd.ok) {
    c.sys.close(sfd.value);
    c.errln(`cannot create regular file '${dstDisp}': ${dfd.error.message}`);
    k.status = 1;
    return false;
  }
  let failed = false;
  for (;;) {
    c.tick();
    const r = c.sys.read(sfd.value, 4096);
    if (!r.ok) {
      c.errln(`error reading '${srcDisp}': ${r.error.message}`);
      failed = true;
      break;
    }
    if (r.value === "") break;
    let rest = r.value;
    while (rest !== "") {
      const w = c.sys.write(dfd.value, rest);
      if (!w.ok || w.value <= 0) {
        c.errln(`error writing '${dstDisp}': ${w.ok ? "No progress" : w.error.message}`);
        failed = true;
        break;
      }
      rest = rest.slice(byteLength(rest) === w.value ? rest.length : sliceBytes(rest, w.value));
    }
    if (failed) break;
  }
  c.sys.close(sfd.value);
  if (failed) {
    c.sys.close(dfd.value, { abort: true });
    k.status = 1;
    return false;
  }
  const cl = c.sys.close(dfd.value);
  if (!cl.ok) {
    c.errln(`error writing '${dstDisp}': ${cl.error.message}`);
    k.status = 1;
    return false;
  }
  if (k.verbose) c.out(`'${srcDisp}' -> '${dstDisp}'\n`);
  return true;
}

function sliceBytes(s: string, bytes: number): number {
  let n = 0;
  let i = 0;
  for (const ch of s) {
    const b = byteLength(ch);
    if (n + b > bytes) break;
    n += b;
    i += ch.length;
  }
  return i;
}

function copyTree(k: CopyCtx, src: string, srcDisp: string, dst: string, dstDisp: string, depth = 0): void {
  const { c } = k;
  c.tick();
  if (depth > 32) {
    c.errln(`cannot copy '${srcDisp}': directory tree too deep`);
    k.status = 1;
    return;
  }
  const st = statAbs(c, src);
  if (!st.ok) {
    c.errln(`cannot stat '${srcDisp}': ${st.error.message}`);
    k.status = 1;
    return;
  }
  if (st.value.type === "file") {
    copyFile(k, src, srcDisp, dst, dstDisp, st.value.mode);
    return;
  }
  const dstStat = c.fs.stat(dst);
  if (!dstStat.ok) {
    const r = c.rec.op("VFS_MKDIR", dst, c.fs.mkdir(dst, st.value.mode | 0o700), () => `created directory ${dst}`, { ...base(c), path: dst });
    if (!r.ok) {
      c.errln(`cannot create directory '${dstDisp}': ${r.error.message}`);
      k.status = 1;
      return;
    }
  } else if (dstStat.value.type !== "directory") {
    c.errln(`cannot overwrite non-directory '${dstDisp}' with directory '${srcDisp}'`);
    k.status = 1;
    return;
  }
  if (k.verbose) c.out(`'${srcDisp}' -> '${dstDisp}'\n`);
  const l = listAbs(c, src);
  if (!l.ok) {
    c.errln(`cannot access '${srcDisp}': ${l.error.message}`);
    k.status = 1;
    return;
  }
  for (const e of l.value) copyTree(k, joinPath(src, e.name), joinDisplay(srcDisp, e.name), joinPath(dst, e.name), joinDisplay(dstDisp, e.name), depth + 1);
}

const cp: CmdSpec = {
  name: "cp",
  usage: "cp [-rfnv] source... dest",
  summary: "Copy files and directories.",
  category: "files",
  builtin: false,
  opts: [
    { key: "r", short: "r", long: "recursive", desc: "copy directories recursively" },
    { key: "R", short: "R", desc: "same as -r" },
    { key: "f", short: "f", long: "force", desc: "(accepted) overwrite without asking" },
    { key: "n", short: "n", long: "no-clobber", desc: "never overwrite an existing file" },
    { key: "v", short: "v", long: "verbose", desc: "print each copy" },
  ],
  min: 2,
  max: Infinity,
  concepts: ["file-descriptors", "permissions", "cleanup", "exit-status"],
  native: "External program: open() the source, open(O_CREAT|O_TRUNC) the target, a read()/write() loop, then close() both.",
  examples: ["cp notes.txt backup.txt", "cp -r projects backup", "cp a.txt b.txt documents"],
  run(c) {
    const k: CopyCtx = { c, force: c.p.flags.has("f"), noClobber: c.p.flags.has("n"), verbose: c.p.flags.has("v"), status: 0 };
    const recursive = c.p.flags.has("r") || c.p.flags.has("R");
    const srcs = c.operands.slice(0, -1);
    const destArg = c.operands[c.operands.length - 1];
    const dest = c.resolve(destArg);
    if (!dest.ok) {
      c.errln(`cannot create regular file '${destArg}': ${dest.error.message}`);
      return 1;
    }
    const dst = c.fs.stat(dest.value);
    const destIsDir = dst.ok && dst.value.type === "directory";
    if (srcs.length > 1 && !destIsDir) {
      c.errln(`target '${destArg}' is not a directory`);
      return 1;
    }
    for (const arg of srcs) {
      c.tick();
      const s = c.resolve(arg);
      if (!s.ok) {
        c.errln(`cannot stat '${arg}': ${s.error.message}`);
        k.status = 1;
        continue;
      }
      const st = statAbs(c, s.value);
      if (!st.ok) {
        c.errln(`cannot stat '${arg}': ${st.error.message}`);
        k.status = 1;
        continue;
      }
      const target = destIsDir ? joinPath(dest.value, basename(s.value)) : dest.value;
      const targetDisp = destIsDir ? joinDisplay(destArg.replace(/\/+$/, "") || "/", basename(s.value)) : destArg;
      if (!destIsDir && /\/$/.test(destArg)) {
        c.errln(`cannot create regular file '${destArg}': ${dst.ok ? "Not a directory" : "Is a directory"}`);
        k.status = 1;
        continue;
      }
      if (s.value === target) {
        c.errln(`'${arg}' and '${targetDisp}' are the same file`);
        k.status = 1;
        continue;
      }
      if (st.value.type === "directory") {
        if (!recursive) {
          c.errln(`-r not specified; omitting directory '${arg}'`);
          k.status = 1;
          continue;
        }
        if (isSameOrInside(target, s.value)) {
          c.errln(`cannot copy a directory, '${arg}', into itself, '${targetDisp}'`);
          k.status = 1;
          continue;
        }
        copyTree(k, s.value, arg, target, targetDisp);
        continue;
      }
      const tstat = c.fs.stat(target);
      if (tstat.ok && tstat.value.type === "directory") {
        c.errln(`cannot overwrite directory '${targetDisp}' with non-directory`);
        k.status = 1;
        continue;
      }
      copyFile(k, s.value, arg, target, targetDisp, st.value.mode);
    }
    return k.status;
  },
};

// ================================================================================================ mv
const mv: CmdSpec = {
  name: "mv",
  usage: "mv [-nfv] source... dest",
  summary: "Move or rename files and directories.",
  category: "files",
  builtin: false,
  opts: [
    { key: "n", short: "n", long: "no-clobber", desc: "never overwrite an existing file" },
    { key: "f", short: "f", long: "force", desc: "(accepted) overwrite without asking" },
    { key: "v", short: "v", long: "verbose", desc: "print each move" },
  ],
  min: 2,
  max: Infinity,
  concepts: ["directories", "permissions", "exit-status"],
  native: "External program: rename(), which atomically relinks a name inside one filesystem.",
  examples: ["mv old.txt new.txt", "mv a.txt b.txt documents", "mv -n a.txt b.txt"],
  run(c) {
    let status = 0;
    const srcs = c.operands.slice(0, -1);
    const destArg = c.operands[c.operands.length - 1];
    const dest = c.resolve(destArg);
    if (!dest.ok) {
      c.errln(`cannot move to '${destArg}': ${dest.error.message}`);
      return 1;
    }
    const dst = c.fs.stat(dest.value);
    statAbs(c, dest.value);
    const destIsDir = dst.ok && dst.value.type === "directory";
    if (srcs.length > 1 && !destIsDir) {
      c.errln(`target '${destArg}' is not a directory`);
      return 1;
    }
    for (const arg of srcs) {
      c.tick();
      const s = c.resolve(arg);
      if (!s.ok) {
        c.errln(`cannot stat '${arg}': ${s.error.message}`);
        status = 1;
        continue;
      }
      const st = statAbs(c, s.value);
      if (!st.ok) {
        c.errln(`cannot stat '${arg}': ${st.error.message}`);
        status = 1;
        continue;
      }
      const target = destIsDir ? joinPath(dest.value, basename(s.value)) : dest.value;
      const targetDisp = destIsDir ? joinDisplay(destArg.replace(/\/+$/, "") || "/", basename(s.value)) : destArg;
      if (!destIsDir && /\/$/.test(destArg)) {
        c.errln(`cannot move '${arg}' to '${destArg}': ${dst.ok ? "Not a directory" : "No such file or directory"}`);
        status = 1;
        continue;
      }
      if (s.value === target) {
        c.errln(`'${arg}' and '${targetDisp}' are the same file`);
        status = 1;
        continue;
      }
      if (st.value.type === "directory" && isSameOrInside(target, s.value)) {
        c.errln(`cannot move '${arg}' to a subdirectory of itself, '${targetDisp}'`);
        status = 1;
        continue;
      }
      if (c.isBusy(s.value)) {
        c.errln(`cannot move '${arg}': Device or resource busy (it contains the shell's working directory)`);
        status = 1;
        continue;
      }
      const tstat = c.fs.stat(target);
      if (tstat.ok && c.p.flags.has("n")) continue;
      if (tstat.ok && tstat.value.type === "file" && st.value.type === "directory") {
        c.errln(`cannot overwrite non-directory '${targetDisp}' with directory '${arg}'`);
        status = 1;
        continue;
      }
      if (tstat.ok && tstat.value.type === "directory" && st.value.type !== "directory") {
        c.errln(`cannot overwrite directory '${targetDisp}' with non-directory`);
        status = 1;
        continue;
      }
      const r = c.rec.op("VFS_RENAME", `${s.value} -> ${target}`, c.fs.rename(s.value, target), () => `${s.value} is now ${target}`, { ...base(c), from: s.value, to: target });
      if (!r.ok) {
        c.errln(`cannot move '${arg}' to '${targetDisp}': ${r.error.message}`);
        status = 1;
        continue;
      }
      if (c.p.flags.has("v")) c.out(`renamed '${arg}' -> '${targetDisp}'\n`);
    }
    return status;
  },
};

// ================================================================================================ chmod
const chmod: CmdSpec = {
  name: "chmod",
  usage: "chmod [-Rv] MODE file...",
  summary: "Change permission bits (octal like 644 or symbolic like u+x).",
  category: "files",
  builtin: false,
  opts: [
    { key: "R", short: "R", long: "recursive", desc: "change files and directories recursively" },
    { key: "v", short: "v", long: "verbose", desc: "describe each change" },
  ],
  min: 2,
  max: Infinity,
  concepts: ["permissions", "exit-status"],
  native: "External program: chmod() (fchmodat), allowed only for the file's owner (or root).",
  examples: ["chmod 600 notes.txt", "chmod u+x script.sh", "chmod -R go-w projects"],
  run(c) {
    const modeArg = c.operands[0];
    if (parseMode(modeArg, 0o644, false) === null) {
      c.errln(`invalid mode: '${modeArg}'`);
      return 1;
    }
    let status = 0;
    const apply = (abs: string, disp: string, st: Stat) => {
      const m = parseMode(modeArg, st.mode, st.type === "directory")!;
      const r = c.rec.op("VFS_CHMOD", abs, c.fs.chmod(abs, m), (v) => `mode ${octal(st.mode)} -> ${octal(v)}`, { ...base(c), path: abs, before: st.mode, after: m });
      if (!r.ok) {
        c.errln(`changing permissions of '${disp}': ${r.error.message}`);
        status = 1;
      } else if (c.p.flags.has("v")) c.out(`mode of '${disp}' changed from ${octal(st.mode)} to ${octal(m)}\n`);
    };
    for (const arg of c.operands.slice(1)) {
      c.tick();
      const abs = c.resolve(arg);
      const st = abs.ok ? statAbs(c, abs.value) : abs;
      if (!abs.ok || !st.ok) {
        c.errln(`cannot access '${arg}': ${(abs.ok ? (st as { error: { message: string } }).error : abs.error).message}`);
        status = 1;
        continue;
      }
      apply(abs.value, arg, st.value);
      if (c.p.flags.has("R") && st.value.type === "directory") {
        const errs: { path: string; msg: string }[] = [];
        const items = walkPost(c, abs.value, arg, errs).reverse();
        for (const e of errs) {
          c.errln(`cannot read directory '${e.path}': ${e.msg}`);
          status = 1;
        }
        for (const it of items) apply(it.abs, it.disp, it.st);
      }
    }
    return status;
  },
};

// ================================================================================================ stat
function statFormat(fmt: string, disp: string, s: Stat): string {
  let out = "";
  for (let i = 0; i < fmt.length; i++) {
    if (fmt[i] !== "%") {
      out += fmt[i];
      continue;
    }
    const ch = fmt[++i];
    switch (ch) {
      case "n": out += disp; break;
      case "s": out += String(s.size); break;
      case "a": out += octal(s.mode).replace(/^0/, ""); break;
      case "A": out += modeStr(s); break;
      case "U": out += s.owner; break;
      case "G": out += s.group; break;
      case "F": out += s.type === "directory" ? "directory" : s.size === 0 ? "regular empty file" : "regular file"; break;
      case "h": out += String(s.nlink); break;
      case "b": out += String(s.blocks * 2); break;
      case "y": out += fmtDate(s.mtime, true) + " +0000"; break;
      case "Y": out += String(Math.floor(s.mtime / 1000)); break;
      case "%": out += "%"; break;
      default: out += "%" + (ch ?? ""); break;
    }
  }
  return out;
}

const stat: CmdSpec = {
  name: "stat",
  usage: "stat [-c FORMAT] file...",
  summary: "Show file metadata: size, permissions, owner, times.",
  category: "files",
  builtin: false,
  opts: [{ key: "c", short: "c", long: "format", arg: "FORMAT", desc: "custom format: %n name %s size %a octal mode %A mode string %U owner %G group %F type %y mtime" }],
  min: 1,
  max: Infinity,
  concepts: ["permissions", "directories"],
  native: "External program: stat() fills a struct stat which the program prints.",
  examples: ["stat notes.txt", "stat -c '%n %s %A' notes.txt"],
  run(c) {
    let status = 0;
    const fmt = lastValue(c.p, "c");
    for (const arg of c.operands) {
      c.tick();
      const abs = c.resolve(arg);
      const st = abs.ok ? statAbs(c, abs.value) : abs;
      if (!abs.ok || !st.ok) {
        c.errln(`cannot statx '${arg}': ${(abs.ok ? (st as { error: { message: string } }).error : abs.error).message}`);
        status = 1;
        continue;
      }
      const s = st.value;
      if (fmt !== undefined) {
        c.out(statFormat(fmt, arg, s) + "\n");
        continue;
      }
      c.out(`  File: ${arg}\n`);
      c.out(`  Size: ${s.size}\tBlocks: ${s.blocks * 2}\t${s.type === "directory" ? "directory" : s.size === 0 ? "regular empty file" : "regular file"}\n`);
      c.out(`Access: (${octal(s.mode)}/${modeStr(s)})  Uid: (${s.owner === "root" ? 0 : 1000}/ ${s.owner})   Gid: (${s.group === "root" ? 0 : 1000}/ ${s.group})\n`);
      c.out(`Links: ${s.nlink}\n`);
      c.out(`Access: ${fmtDate(s.atime, true)}\nModify: ${fmtDate(s.mtime, true)}\nChange: ${fmtDate(s.ctime, true)}\n`);
    }
    return status;
  },
};

// ================================================================================================ file
export function describeContent(name: string, text: string, mode: number): string {
  if (text === "") return "empty";
  const bytes = byteLength(text);
  const ascii = bytes === text.length;
  const kind = ascii ? "ASCII text" : "Unicode text, UTF-8 text";
  const crlf = text.includes("\r\n") ? ", with CRLF line terminators" : "";
  const longLine = linesOf(text).some((l) => l.length > 300) ? ", with very long lines" : "";
  const noNl = text.endsWith("\n") ? "" : ", with no line terminators";
  if (text.startsWith("#!")) {
    const interp = text.split("\n", 1)[0].slice(2).trim();
    return `${interp} script, ${kind}${(mode & 0o111) !== 0 ? " executable" : ""}`;
  }
  if (/\.c$/.test(name)) return `C source, ${kind}${longLine}${crlf}`;
  if (/(^|\/)Makefile$/.test(name)) return `makefile script, ${kind}${longLine}`;
  const lines = text.split("\n").length > 1 ? "" : noNl;
  return `${kind}${longLine}${crlf}${lines}`;
}

const file: CmdSpec = {
  name: "file",
  usage: "file [-b] file...",
  summary: "Guess what kind of data a file contains.",
  category: "files",
  builtin: false,
  opts: [{ key: "b", short: "b", long: "brief", desc: "omit the file name from the output" }],
  min: 1,
  max: Infinity,
  concepts: ["file-descriptors", "permissions"],
  native: "External program: stat() and read() of the first bytes, matched against magic-number rules.",
  examples: ["file notes.txt", "file projects"],
  run(c) {
    let status = 0;
    for (const arg of c.operands) {
      c.tick();
      const abs = c.resolve(arg);
      const st = abs.ok ? statAbs(c, abs.value) : abs;
      if (!abs.ok || !st.ok) {
        const e = abs.ok ? (st as { error: { message: string } }).error : abs.error;
        const line = `cannot open '${arg}' (${e.message})`;
        c.out(c.p.flags.has("b") ? line + "\n" : `${arg}: ${line}\n`);
        status = 1;
        continue;
      }
      let desc: string;
      if (st.value.type === "directory") desc = "directory";
      else {
        const r = c.rec.op("VFS_READ", abs.value, c.fs.readContent(abs.value), (t) => `${byteLength(t)} bytes inspected`, { ...base(c), path: abs.value }, (t) => ({ bytes: byteLength(t) }));
        desc = r.ok ? describeContent(arg, r.value, st.value.mode) : `regular file, no read permission`;
      }
      c.out(c.p.flags.has("b") ? desc + "\n" : `${arg}: ${desc}\n`);
    }
    return status;
  },
};

// ================================================================================================ du
const du: CmdSpec = {
  name: "du",
  usage: "du [-ahsc] [-d N] [file...]",
  summary: "Estimate disk usage (1 KiB blocks).",
  category: "files",
  builtin: false,
  opts: [
    { key: "a", short: "a", long: "all", desc: "show files as well as directories" },
    { key: "h", short: "h", long: "human-readable", desc: "sizes like 1.5K" },
    { key: "s", short: "s", long: "summarize", desc: "only a total for each argument" },
    { key: "c", short: "c", long: "total", desc: "print a grand total" },
    { key: "d", short: "d", long: "max-depth", arg: "N", desc: "print totals only down to N levels" },
  ],
  min: 0,
  max: Infinity,
  concepts: ["directories"],
  native: "External program: walks the tree with opendir()/readdir() and sums st_blocks from stat().",
  examples: ["du -sh projects", "du -a data", "du -d 1 ."],
  run(c) {
    let status = 0;
    const dv = lastValue(c.p, "d");
    let maxDepth = c.p.flags.has("s") ? 0 : Infinity;
    if (dv !== undefined) {
      const n = parseCount(dv, "maximum depth");
      if (!n.ok) {
        c.errln(n.error);
        return 1;
      }
      maxDepth = n.n;
    }
    const fmt = (blocks: number) => (c.p.flags.has("h") ? humanSize(blocks * 1024) : String(blocks));
    let grand = 0;
    const visit = (abs: string, disp: string, depth: number): number => {
      c.tick();
      const st = statAbs(c, abs);
      if (!st.ok) {
        c.errln(`cannot access '${disp}': ${st.error.message}`);
        status = 1;
        return 0;
      }
      if (st.value.type === "file") {
        if (c.p.flags.has("a") && depth <= maxDepth) c.out(`${fmt(st.value.blocks)}\t${disp}\n`);
        return st.value.blocks;
      }
      let total = st.value.blocks;
      if (depth > 32) return total;
      const l = listAbs(c, abs);
      if (!l.ok) {
        c.errln(`cannot read directory '${disp}': ${l.error.message}`);
        status = 1;
      } else for (const e of l.value) total += visit(joinPath(abs, e.name), joinDisplay(disp, e.name), depth + 1);
      if (depth <= maxDepth) c.out(`${fmt(total)}\t${disp}\n`);
      return total;
    };
    for (const arg of c.operands.length ? c.operands : ["."]) {
      const abs = c.resolve(arg);
      if (!abs.ok) {
        c.errln(`cannot access '${arg}': ${abs.error.message}`);
        status = 1;
        continue;
      }
      const stFirst = c.fs.stat(abs.value);
      const t = visit(abs.value, arg, 0);
      if (stFirst.ok && stFirst.value.type === "file" && !c.p.flags.has("a")) c.out(`${fmt(t)}\t${arg}\n`);
      grand += t;
    }
    if (c.p.flags.has("c")) c.out(`${fmt(grand)}\ttotal\n`);
    return status;
  },
};

// ================================================================================================ df
const df: CmdSpec = {
  name: "df",
  usage: "df [-h] [file...]",
  summary: "Show free space on the simulated disk.",
  category: "files",
  builtin: false,
  opts: [{ key: "h", short: "h", long: "human-readable", desc: "sizes like 256K" }],
  min: 0,
  max: Infinity,
  concepts: ["directories"],
  native: "External program: statfs()/statvfs() reports block counts for the filesystem containing each path.",
  examples: ["df", "df -h"],
  run(c) {
    let status = 0;
    for (const arg of c.operands) {
      const abs = c.resolve(arg);
      const st = abs.ok ? statAbs(c, abs.value) : abs;
      if (!abs.ok || !st.ok) {
        c.errln(`${arg}: ${(abs.ok ? (st as { error: { message: string } }).error : abs.error).message}`);
        status = 1;
      }
    }
    if (status) return status;
    const u = c.fs.usage();
    const avail = u.totalBlocks - u.usedBlocks;
    const f = (b: number) => (c.p.flags.has("h") ? humanSize(b * 1024) : String(b));
    const pct = u.totalBlocks === 0 ? 0 : Math.ceil((u.usedBlocks / u.totalBlocks) * 100);
    const rows = [["Filesystem", c.p.flags.has("h") ? "Size" : "1K-blocks", "Used", "Available", "Use%", "Mounted on"], ["shellscope-vfs", f(u.totalBlocks), f(u.usedBlocks), f(avail), `${pct}%`, "/"]];
    const w = [0, 1, 2, 3, 4].map((i) => Math.max(...rows.map((r) => r[i].length)));
    for (const r of rows) c.out(`${r[0].padEnd(w[0])} ${r[1].padStart(w[1])} ${r[2].padStart(w[2])} ${r[3].padStart(w[3])} ${r[4].padStart(w[4])} ${r[5]}\n`);
    return 0;
  },
};

// ================================================================================================ find
type Pred = (e: { st: Stat; name: string; depth: number }) => boolean;

function parseFind(c: Ctx, args: string[]): { ok: true; paths: string[]; test: Pred; maxDepth: number; minDepth: number } | { ok: false; error: string } {
  let i = 0;
  const paths: string[] = [];
  while (i < args.length && !args[i].startsWith("-") && args[i] !== "!" && args[i] !== "(" && args[i] !== ")") paths.push(args[i++]);
  let maxDepth = Infinity;
  let minDepth = 0;
  const needArg = (): string | null => (i < args.length ? args[i++] : null);
  const primary = (): Pred | { error: string } => {
    const tok = args[i++];
    if (tok === "(") {
      const e = orExpr();
      if ("error" in e) return e;
      if (args[i++] !== ")") return { error: "missing closing ')'" };
      return e;
    }
    if (tok === "!" || tok === "-not") {
      const p = primary();
      if ("error" in p) return p;
      return (e) => !p(e);
    }
    switch (tok) {
      case "-name":
      case "-iname": {
        const pat = needArg();
        if (pat === null) return { error: `missing argument to '${tok}'` };
        return (e) => matchGlob(pat, e.name, tok === "-iname");
      }
      case "-type": {
        const t = needArg();
        if (t === null) return { error: "missing argument to '-type'" };
        if (t !== "f" && t !== "d") return { error: `Unknown argument to -type: ${t}` };
        return (e) => e.st.type === (t === "f" ? "file" : "directory");
      }
      case "-size": {
        const s = needArg();
        if (s === null) return { error: "missing argument to '-size'" };
        const m = /^([+-]?)([0-9]+)([ck]?)$/.exec(s);
        if (!m) return { error: `invalid argument '${s}' to '-size'` };
        const n = Number(m[2]) * (m[3] === "k" ? 1024 : 1);
        return (e) => (m[1] === "+" ? e.st.size > n : m[1] === "-" ? e.st.size < n : m[3] === "k" ? Math.ceil(e.st.size / 1024) === Number(m[2]) : e.st.size === n);
      }
      case "-empty":
        return (e) => (e.st.type === "file" ? e.st.size === 0 : emptyDirs.has(e.st.path));
      case "-perm": {
        const s = needArg();
        if (s === null) return { error: "missing argument to '-perm'" };
        if (!/^[0-7]{3,4}$/.test(s)) return { error: `invalid mode '${s}'` };
        const n = parseInt(s, 8) & 0o777;
        return (e) => (e.st.mode & 0o777) === n;
      }
      case "-maxdepth":
      case "-mindepth": {
        const s = needArg();
        if (s === null) return { error: `missing argument to '${tok}'` };
        const n = parseCount(s, "depth");
        if (!n.ok) return { error: `Invalid argument '${s}' to ${tok}` };
        if (tok === "-maxdepth") maxDepth = n.n;
        else minDepth = n.n;
        return () => true;
      }
      case "-print":
        return () => true;
      case "-exec":
      case "-execdir":
      case "-delete":
      case "-ok":
        return { error: `${tok} is not supported in ShellScope (find is read-only here)` };
      default:
        return { error: tok === undefined ? "expected an expression" : `unknown predicate '${tok}'` };
    }
  };
  const andExpr = (): Pred | { error: string } => {
    let left = primary();
    if ("error" in left) return left;
    while (i < args.length && args[i] !== "-o" && args[i] !== ")") {
      if (args[i] === "-a") i++;
      const right = primary();
      if ("error" in right) return right;
      const l = left as Pred;
      left = (e) => l(e) && right(e);
    }
    return left;
  };
  const orExpr = (): Pred | { error: string } => {
    let left = andExpr();
    if ("error" in left) return left;
    while (args[i] === "-o") {
      i++;
      const right = andExpr();
      if ("error" in right) return right;
      const l = left as Pred;
      left = (e) => l(e) || right(e);
    }
    return left;
  };
  let test: Pred = () => true;
  if (i < args.length) {
    const e = orExpr();
    if ("error" in e) return { ok: false, error: e.error };
    if (i < args.length) return { ok: false, error: `unexpected argument '${args[i]}'` };
    test = e;
  }
  void c;
  return { ok: true, paths: paths.length ? paths : ["."], test, maxDepth, minDepth };
}

// directories known to be empty during one find run (filled while walking)
let emptyDirs = new Set<string>();

const find: CmdSpec = {
  name: "find",
  usage: "find [path...] [-name PAT] [-iname PAT] [-type f|d] [-size [+-]N[ck]] [-empty] [-perm MODE] [-maxdepth N] [-mindepth N] [-not|!] [-o]",
  summary: "Search a directory tree for files (read-only: no -exec or -delete).",
  category: "files",
  builtin: false,
  opts: [],
  raw: true,
  min: 0,
  max: Infinity,
  concepts: ["directories", "permissions"],
  native: "External program: a recursive opendir()/readdir()/stat() walk that tests each entry against the expression.",
  examples: ["find . -name '*.c'", "find projects -type d", "find . -size +10k -type f"],
  run(c) {
    const parsed = parseFind(c, c.argv);
    if (!parsed.ok) {
      c.errln(parsed.error);
      return 1;
    }
    let status = 0;
    emptyDirs = new Set();
    const { test, maxDepth, minDepth } = parsed;
    const visit = (abs: string, disp: string, depth: number): void => {
      c.tick();
      const st = statAbs(c, abs);
      if (!st.ok) {
        c.errln(`'${disp}': ${st.error.message}`);
        status = 1;
        return;
      }
      let entries: DirEntry[] = [];
      if (st.value.type === "directory" && depth < maxDepth && depth < 32) {
        const l = listAbs(c, abs);
        if (!l.ok) {
          c.errln(`'${disp}': ${l.error.message}`);
          status = 1;
        } else entries = l.value;
        if (l.ok && entries.length === 0) emptyDirs.add(st.value.path);
      } else if (st.value.type === "directory") {
        const l = c.fs.listDir(abs);
        if (l.ok && l.value.length === 0) emptyDirs.add(st.value.path);
      }
      const name = depth === 0 ? basename(abs) || "/" : basename(abs);
      if (depth >= minDepth && test({ st: st.value, name: depth === 0 ? disp.replace(/\/+$/, "").split("/").pop() || disp : name, depth })) c.out(disp + "\n");
      for (const e of entries) visit(joinPath(abs, e.name), joinDisplay(disp, e.name), depth + 1);
    };
    for (const p of parsed.paths) {
      const abs = c.resolve(p);
      if (!abs.ok) {
        c.errln(`'${p}': ${abs.error.message}`);
        status = 1;
        continue;
      }
      visit(abs.value, p, 0);
    }
    return status;
  },
};

// ================================================================================================ tree
const tree: CmdSpec = {
  name: "tree",
  usage: "tree [-adF] [-L N] [dir...]",
  summary: "Draw a directory tree.",
  category: "files",
  builtin: false,
  opts: [
    { key: "a", short: "a", desc: "include hidden entries" },
    { key: "d", short: "d", desc: "directories only" },
    { key: "F", short: "F", desc: "append / to directories" },
    { key: "L", short: "L", arg: "N", desc: "descend at most N levels" },
  ],
  min: 0,
  max: Infinity,
  concepts: ["directories"],
  native: "External program: recursive opendir()/readdir() with stat() to tell files from directories.",
  examples: ["tree projects", "tree -L 1 .", "tree -d ."],
  run(c) {
    let status = 0;
    let maxLevel = Infinity;
    const lv = lastValue(c.p, "L");
    if (lv !== undefined) {
      const n = parseCount(lv, "level");
      if (!n.ok || n.n < 1) {
        c.errln("Invalid level, must be greater than 0.");
        return 1;
      }
      maxLevel = n.n;
    }
    let dirs = 0;
    let files = 0;
    const walk = (abs: string, prefix: string, level: number): void => {
      if (level > maxLevel || level > 32) return;
      const l = listAbs(c, abs);
      if (!l.ok) {
        c.errln(`${abs}: ${l.error.message}`);
        status = 2;
        return;
      }
      const list = l.value.filter((e) => (c.p.flags.has("a") || !e.name.startsWith(".")) && (!c.p.flags.has("d") || e.type === "directory"));
      list.forEach((e, idx) => {
        c.tick();
        const last = idx === list.length - 1;
        c.out(`${prefix}${last ? "└── " : "├── "}${e.name}${c.p.flags.has("F") && e.type === "directory" ? "/" : ""}\n`);
        if (e.type === "directory") {
          dirs++;
          walk(joinPath(abs, e.name), prefix + (last ? "    " : "│   "), level + 1);
        } else files++;
      });
    };
    for (const arg of c.operands.length ? c.operands : ["."]) {
      const abs = c.resolve(arg);
      const st = abs.ok ? statAbs(c, abs.value) : abs;
      if (!abs.ok || !st.ok) {
        c.errln(`${arg}: ${(abs.ok ? (st as { error: { message: string } }).error : abs.error).message}`);
        status = 2;
        continue;
      }
      c.out(arg + "\n");
      if (st.value.type === "directory") walk(abs.value, "", 1);
    }
    c.out(`\n${plural(dirs, "directory", "directories")}${c.p.flags.has("d") ? "" : `, ${plural(files, "file", "files")}`}\n`);
    return status;
  },
};

export const FILE_COMMANDS: CmdSpec[] = [ls, cat, cp, mv, rm, rmdir, mkdir, touch, chmod, stat, file, du, df, find, tree];

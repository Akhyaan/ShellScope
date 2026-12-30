import { type Errno, type Result, fail, ok } from "./errors";
import { byteLength } from "./utf8";

export const HOME = "/home/student";
export const MAX_FILE_BYTES = 64 * 1024;
export const MAX_NODES = 500;
export const DISK_BYTES = 256 * 1024;
export const BLOCK = 1024;
export const MAX_DEPTH = 32;
export const MAX_NAME_BYTES = 255;
export const MAX_PATH_BYTES = 4096;
export const UMASK = 0o022;

// ---------------------------------------------------------------------------------------------
// Users and permissions
// ---------------------------------------------------------------------------------------------

export interface Cred {
  uid: number;
  gid: number;
  user: string;
  group: string;
  groups: string[];
}

export const STUDENT: Cred = { uid: 1000, gid: 1000, user: "student", group: "student", groups: ["student"] };
export const USERS: { name: string; uid: number; gid: number }[] = [
  { name: "root", uid: 0, gid: 0 },
  { name: "student", uid: 1000, gid: 1000 },
];
export const GROUPS: { name: string; gid: number }[] = [
  { name: "root", gid: 0 },
  { name: "student", gid: 1000 },
];

export interface Meta {
  owner: string;
  group: string;
  mode: number;
  atime: number;
  mtime: number;
  ctime: number;
}
export interface FileNode extends Meta {
  type: "file";
  content: string;
  size: number;
}
export interface DirNode extends Meta {
  type: "directory";
  children: Record<string, FsNode>;
}
export type FsNode = FileNode | DirNode;

export interface Stat {
  type: "file" | "directory";
  path: string;
  size: number;
  mode: number;
  owner: string;
  group: string;
  atime: number;
  mtime: number;
  ctime: number;
  nlink: number;
  blocks: number;
}

export interface DirEntry extends Stat {
  name: string;
}

export function modeString(type: "file" | "directory", mode: number): string {
  const bits = "rwxrwxrwx";
  let s = type === "directory" ? "d" : "-";
  for (let i = 0; i < 9; i++) s += mode & (1 << (8 - i)) ? bits[i] : "-";
  return s;
}

export function canAccess(m: Meta, cred: Cred, want: "r" | "w" | "x"): boolean {
  const mask = want === "r" ? 4 : want === "w" ? 2 : 1;
  if (cred.uid === 0) return want !== "x" || (m.mode & 0o111) !== 0 || "children" in m;
  const shift = m.owner === cred.user ? 6 : cred.groups.includes(m.group) ? 3 : 0;
  return ((m.mode >> shift) & mask) !== 0;
}

const has = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);

export function validName(name: string): boolean {
  if (name.length === 0 || name === "." || name === ".." || name === "__proto__") return false;
  if (byteLength(name) > MAX_NAME_BYTES) return false;
  for (let i = 0; i < name.length; i++) {
    const c = name.charCodeAt(i);
    if (c < 0x20 || c === 0x7f || name[i] === "/") return false;
  }
  return true;
}

export function basename(abs: string): string {
  const parts = abs.split("/").filter(Boolean);
  return parts.length ? parts[parts.length - 1] : "/";
}
export function dirname(abs: string): string {
  const parts = abs.split("/").filter(Boolean);
  parts.pop();
  return "/" + parts.join("/");
}
export function joinPath(base: string, name: string): string {
  return base === "/" ? `/${name}` : `${base}/${name}`;
}
export const isSameOrInside = (path: string, ancestor: string): boolean =>
  path === ancestor || ancestor === "/" || path.startsWith(ancestor + "/");

const blocksOf = (n: FsNode): number => (n.type === "directory" ? 1 : Math.ceil(n.size / BLOCK));

function height(n: FsNode): number {
  if (n.type === "file") return 0;
  let h = 0;
  for (const c of Object.values(n.children)) h = Math.max(h, 1 + height(c));
  return h;
}

export interface TreeEntry {
  name: string;
  path: string;
  type: "file" | "directory";
  size: number;
  mode: number;
  modeStr: string;
  owner: string;
  group: string;
  mtime: number;
  readable: boolean;
  writable: boolean;
  content?: string;
  children?: TreeEntry[];
}

export interface FsUsage {
  nodes: number;
  files: number;
  dirs: number;
  usedBlocks: number;
  totalBlocks: number;
}

// ---------------------------------------------------------------------------------------------
// Virtual filesystem
// ---------------------------------------------------------------------------------------------

export class VirtualFileSystem {
  root: DirNode;
  user: Cred;
  clock: () => number;
  limits = { fileBytes: MAX_FILE_BYTES, nodes: MAX_NODES, diskBytes: DISK_BYTES };

  constructor(root?: DirNode, clock: () => number = () => Date.now(), user: Cred = STUDENT) {
    this.clock = clock;
    this.user = user;
    const t = clock();
    this.root = root ?? { type: "directory", owner: "root", group: "root", mode: 0o755, atime: t, mtime: t, ctime: t, children: {} };
  }

  // ------------------------------------------------------------------------------ fixture
  static fixture(clock: () => number = () => Date.now()): VirtualFileSystem {
    const t = clock();
    const meta = (owner: string, group: string, mode: number): Meta => ({ owner, group, mode, atime: t, mtime: t, ctime: t });
    const file = (content: string, mode = 0o644, owner = "student", group = "student"): FileNode => ({
      type: "file",
      content,
      size: byteLength(content),
      ...meta(owner, group, mode),
    });
    const dir = (children: Record<string, FsNode>, mode = 0o755, owner = "student", group = "student"): DirNode => ({
      type: "directory",
      children,
      ...meta(owner, group, mode),
    });
    const largeText =
      Array.from({ length: 50 }, (_, i) => `line ${String(i + 1).padStart(3, "0")}: the quick brown fox jumps over the lazy dog`).join("\n") + "\n";
    const bigText = Array.from({ length: 1000 }, (_, i) => `row ${String(i + 1).padStart(4, "0")}: abcdefghijklmnopqrstuvwxyz01`).join("\n") + "\n";

    const root = dir(
      {
        etc: dir(
          {
            hostname: file("shellscope\n", 0o644, "root", "root"),
            passwd: file("root:x:0:0:root:/root:/bin/shellscope\nstudent:x:1000:1000:Student:/home/student:/bin/shellscope\n", 0o644, "root", "root"),
            motd: file("Welcome to ShellScope. This is a simulated system.\n", 0o644, "root", "root"),
          },
          0o755,
          "root",
          "root",
        ),
        home: dir(
          {
            student: dir({
              ".profile": file("# sample startup file (not executed by ShellScope)\nexport EDITOR=nano\n"),
              "notes.txt": file("OS lab notes\n- a shell parses a line into an argument vector\n- cd must be a built-in\n- always check return values of read() and write()\n"),
              "readme.txt": file("Welcome to ShellScope.\nTry: cp notes.txt backup.txt\n"),
              "large.txt": file(largeText),
              "big.txt": file(bigText),
              "unicode.txt": file("héllo wörld\n日本語のテキスト\nemoji: 🚀 ok\nнорма\n"),
              "script.sh": file("#!/bin/sh\necho hello from a script\n", 0o755),
              "secret.txt": file("top secret (readable only by root in this scenario)\n", 0o600, "root", "root"),
              projects: dir({
                "hello.c": file('#include <stdio.h>\n\nint main(void) {\n    printf("hello, shell\\n");\n    return 0;\n}\n'),
                Makefile: file("all:\n\tcc -o hello hello.c\n"),
                src: dir({
                  "main.c": file("#include <stdio.h>\nint main(void) { return 0; }\n"),
                  "util.c": file("int add(int a, int b) { return a + b; }\n"),
                }),
                docs: dir({}),
              }),
              documents: dir({
                "os-lab.txt": file("Lab 3: processes, fork(), execve(), waitpid().\n"),
                "my notes.txt": file("A file name with a space in it.\n"),
                "todo.txt": file("write report\nread chapter 4\nwrite report\nsubmit lab\nread chapter 4\nwrite report\n"),
              }),
              data: dir({
                "words.txt": file("banana\napple\ncherry\napple\nbanana\napple\n"),
                "scores.csv": file("name,score,team\nalice,90,red\nbob,72,blue\ncarol,85,red\ndave,72,blue\n"),
                "numbers.txt": file("10\n9\n100\n2\n21\n"),
              }),
              readonly: dir({ "info.txt": file("This directory is owned by root and is not writable by you.\n", 0o644, "root", "student") }, 0o555, "root", "student"),
              empty: dir({}),
            }),
          },
          0o755,
          "root",
          "root",
        ),
        tmp: dir({}, 0o777, "root", "root"),
      },
      0o755,
      "root",
      "root",
    );
    return new VirtualFileSystem(root, clock);
  }

  // ------------------------------------------------------------------------------ paths
  /** Normalises a path. `..` is applied after checking that the directory it leaves exists and is searchable. */
  resolve(input: string, base: string = HOME): Result<string> {
    if (input === "") return fail("ENOENT");
    if (input.includes("\0")) return fail("EINVAL", "path contains a NUL byte");
    if (byteLength(input) > MAX_PATH_BYTES) return fail("ENAMETOOLONG");
    let p = input;
    if (p === "~" || p.startsWith("~/")) p = HOME + p.slice(1);
    const parts: string[] = p.startsWith("/") ? [] : base.split("/").filter(Boolean);
    for (const seg of p.split("/")) {
      if (seg === "" || seg === ".") continue;
      if (seg === "..") {
        if (parts.length > 0) {
          const cur = this.lookup("/" + parts.join("/"));
          if (!cur.ok) return cur;
          if (cur.value.type !== "directory") return fail("ENOTDIR");
          parts.pop();
        }
        continue;
      }
      if (byteLength(seg) > MAX_NAME_BYTES) return fail("ENAMETOOLONG");
      parts.push(seg);
    }
    if (parts.length > MAX_DEPTH) return fail("ENAMETOOLONG", "path too deep");
    return ok("/" + parts.join("/"));
  }

  /** Walks the path, requiring search (x) permission on every directory that is traversed. */
  lookup(abs: string): Result<FsNode> {
    let node: FsNode = this.root;
    for (const seg of abs.split("/").filter(Boolean)) {
      if (node.type !== "directory") return fail("ENOTDIR");
      if (!canAccess(node, this.user, "x")) return fail("EACCES");
      if (!has(node.children, seg)) return fail("ENOENT");
      node = node.children[seg];
    }
    return ok(node);
  }

  /** chdir(2) check: the target must be a directory the user may search (x). */
  chdirCheck(abs: string): Result<string> {
    const n = this.lookup(abs);
    if (!n.ok) return n;
    if (n.value.type !== "directory") return fail("ENOTDIR");
    if (!canAccess(n.value, this.user, "x")) return fail("EACCES");
    return ok(abs);
  }

  private statOf(node: FsNode, path: string): Stat {
    return {
      type: node.type,
      path,
      size: node.type === "file" ? node.size : BLOCK,
      mode: node.mode,
      owner: node.owner,
      group: node.group,
      atime: node.atime,
      mtime: node.mtime,
      ctime: node.ctime,
      nlink: node.type === "file" ? 1 : 2 + Object.values(node.children).filter((c) => c.type === "directory").length,
      blocks: blocksOf(node),
    };
  }

  stat(abs: string): Result<Stat> {
    const n = this.lookup(abs);
    if (!n.ok) return n;
    return ok(this.statOf(n.value, abs));
  }

  private parentOf(abs: string, needWrite: boolean): Result<{ dir: DirNode; name: string; parentPath: string }> {
    const parts = abs.split("/").filter(Boolean);
    if (parts.length === 0) return fail("EEXIST", "File exists (root directory)");
    const name = parts[parts.length - 1];
    if (!validName(name)) return fail(byteLength(name) > MAX_NAME_BYTES ? "ENAMETOOLONG" : "EINVAL", byteLength(name) > MAX_NAME_BYTES ? undefined : "invalid file name");
    const parentPath = "/" + parts.slice(0, -1).join("/");
    const p = this.lookup(parentPath);
    if (!p.ok) return p;
    if (p.value.type !== "directory") return fail("ENOTDIR");
    if (needWrite && (!canAccess(p.value, this.user, "w") || !canAccess(p.value, this.user, "x"))) return fail("EACCES");
    return ok({ dir: p.value, name, parentPath });
  }

  // ------------------------------------------------------------------------------ usage / limits
  nodeCount(n: FsNode = this.root): number {
    if (n.type === "file") return 1;
    let c = 1;
    for (const k of Object.values(n.children)) c += this.nodeCount(k);
    return c;
  }
  usedBlocks(n: FsNode = this.root): number {
    if (n.type === "file") return blocksOf(n);
    let c = 1;
    for (const k of Object.values(n.children)) c += this.usedBlocks(k);
    return c;
  }
  usage(): FsUsage {
    let files = 0;
    let dirs = 0;
    const walk = (n: FsNode) => {
      if (n.type === "file") files++;
      else {
        dirs++;
        Object.values(n.children).forEach(walk);
      }
    };
    walk(this.root);
    return { nodes: files + dirs, files, dirs, usedBlocks: this.usedBlocks(), totalBlocks: Math.floor(this.limits.diskBytes / BLOCK) };
  }

  /** Can this file grow to `newSize` bytes? (Checked before any mutation, so writes are all-or-nothing.) */
  canGrow(abs: string, newSize: number): Result<true> {
    if (newSize > this.limits.fileBytes) return fail("EFBIG", `File too large (limit ${this.limits.fileBytes} bytes)`);
    const n = this.lookup(abs);
    const cur = n.ok && n.value.type === "file" ? n.value.size : 0;
    const delta = Math.ceil(newSize / BLOCK) - Math.ceil(cur / BLOCK);
    if (delta > 0 && (this.usedBlocks() + delta) * BLOCK > this.limits.diskBytes) return fail("ENOSPC");
    return ok(true);
  }

  private canAddNode(blocks: number): Result<true> {
    if (this.nodeCount() >= this.limits.nodes) return fail("ENOSPC", "too many nodes in virtual filesystem");
    if ((this.usedBlocks() + blocks) * BLOCK > this.limits.diskBytes) return fail("ENOSPC");
    return ok(true);
  }

  private touchParent(dir: DirNode): void {
    const t = this.clock();
    dir.mtime = t;
    dir.ctime = t;
  }

  // ------------------------------------------------------------------------------ directories
  listDir(abs: string): Result<DirEntry[]> {
    const n = this.lookup(abs);
    if (!n.ok) return n;
    if (n.value.type !== "directory") return fail("ENOTDIR");
    if (!canAccess(n.value, this.user, "r")) return fail("EACCES");
    const out: DirEntry[] = Object.entries(n.value.children).map(([name, c]) => ({ name, ...this.statOf(c, joinPath(abs, name)) }));
    out.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    return ok(out);
  }

  mkdir(abs: string, mode = 0o777): Result<string> {
    const p = this.parentOf(abs, true);
    if (!p.ok) return p;
    if (has(p.value.dir.children, p.value.name)) return fail("EEXIST");
    const room = this.canAddNode(1);
    if (!room.ok) return room;
    const t = this.clock();
    p.value.dir.children[p.value.name] = {
      type: "directory",
      owner: this.user.user,
      group: this.user.group,
      mode: mode & ~UMASK & 0o777,
      atime: t,
      mtime: t,
      ctime: t,
      children: {},
    };
    this.touchParent(p.value.dir);
    return ok(abs);
  }

  mkdirp(abs: string, mode = 0o777): Result<string[]> {
    const created: string[] = [];
    let cur = "/";
    for (const seg of abs.split("/").filter(Boolean)) {
      cur = joinPath(cur, seg);
      const n = this.lookup(cur);
      if (n.ok) {
        if (n.value.type !== "directory") return fail("ENOTDIR");
        continue;
      }
      if (n.error.code !== "ENOENT") return n;
      const m = this.mkdir(cur, mode);
      if (!m.ok) return m;
      created.push(cur);
    }
    return ok(created);
  }

  rmdir(abs: string): Result<string> {
    if (abs === "/") return fail("EBUSY");
    const n = this.lookup(abs);
    if (!n.ok) return n;
    if (n.value.type !== "directory") return fail("ENOTDIR");
    const p = this.parentOf(abs, true);
    if (!p.ok) return p;
    if (Object.keys(n.value.children).length > 0) return fail("ENOTEMPTY");
    delete p.value.dir.children[p.value.name];
    this.touchParent(p.value.dir);
    return ok(abs);
  }

  // ------------------------------------------------------------------------------ files
  createFile(abs: string, content = "", mode = 0o666): Result<string> {
    const p = this.parentOf(abs, true);
    if (!p.ok) return p;
    if (has(p.value.dir.children, p.value.name)) return fail("EEXIST");
    const size = byteLength(content);
    if (size > this.limits.fileBytes) return fail("EFBIG", `File too large (limit ${this.limits.fileBytes} bytes)`);
    const room = this.canAddNode(Math.ceil(size / BLOCK));
    if (!room.ok) return room;
    const t = this.clock();
    p.value.dir.children[p.value.name] = {
      type: "file",
      owner: this.user.user,
      group: this.user.group,
      mode: mode & ~UMASK & 0o777,
      atime: t,
      mtime: t,
      ctime: t,
      content,
      size,
    };
    this.touchParent(p.value.dir);
    return ok(abs);
  }

  unlink(abs: string): Result<string> {
    const n = this.lookup(abs);
    if (!n.ok) return n;
    if (n.value.type === "directory") return fail("EISDIR");
    const p = this.parentOf(abs, true);
    if (!p.ok) return p;
    delete p.value.dir.children[p.value.name];
    this.touchParent(p.value.dir);
    return ok(abs);
  }

  /** Snapshot of the file's content for a reader (requires read permission). */
  readContent(abs: string): Result<string> {
    const n = this.lookup(abs);
    if (!n.ok) return n;
    if (n.value.type === "directory") return fail("EISDIR");
    if (!canAccess(n.value, this.user, "r")) return fail("EACCES");
    return ok(n.value.content);
  }

  truncate(abs: string): Result<true> {
    const n = this.lookup(abs);
    if (!n.ok) return n;
    if (n.value.type === "directory") return fail("EISDIR");
    if (!canAccess(n.value, this.user, "w")) return fail("EACCES");
    n.value.content = "";
    n.value.size = 0;
    const t = this.clock();
    n.value.mtime = t;
    n.value.ctime = t;
    return ok(true);
  }

  /** Appends data atomically: either the whole chunk is added or nothing changes. */
  appendContent(abs: string, data: string): Result<number> {
    const n = this.lookup(abs);
    if (!n.ok) return n;
    if (n.value.type === "directory") return fail("EISDIR");
    if (!canAccess(n.value, this.user, "w")) return fail("EACCES");
    const add = byteLength(data);
    const grow = this.canGrow(abs, n.value.size + add);
    if (!grow.ok) return grow;
    n.value.content += data;
    n.value.size += add;
    const t = this.clock();
    n.value.mtime = t;
    n.value.ctime = t;
    return ok(n.value.size);
  }

  /** open(2)-style preparation for writing: create / exclusive create / truncate. */
  openForWrite(abs: string, o: { create: boolean; excl: boolean; trunc: boolean; mode?: number }): Result<{ created: boolean }> {
    const n = this.lookup(abs);
    if (n.ok) {
      if (o.create && o.excl) return fail("EEXIST");
      if (n.value.type === "directory") return fail("EISDIR");
      if (!canAccess(n.value, this.user, "w")) return fail("EACCES");
      if (o.trunc) {
        const t = this.truncate(abs);
        if (!t.ok) return t;
      }
      return ok({ created: false });
    }
    if (n.error.code !== "ENOENT" || !o.create) return n;
    const c = this.createFile(abs, "", o.mode ?? 0o666);
    if (!c.ok) return c;
    return ok({ created: true });
  }

  rename(from: string, to: string): Result<string> {
    if (from === "/" || to === "/") return fail("EBUSY");
    const src = this.lookup(from);
    if (!src.ok) return src;
    const sp = this.parentOf(from, true);
    if (!sp.ok) return sp;
    const dp = this.parentOf(to, true);
    if (!dp.ok) return dp;
    if (from === to) return ok(to);
    if (src.value.type === "directory" && to.startsWith(from + "/")) return fail("EINVAL", "cannot move a directory into itself");
    const existing = has(dp.value.dir.children, dp.value.name) ? dp.value.dir.children[dp.value.name] : null;
    if (existing) {
      if (src.value.type === "directory") {
        if (existing.type !== "directory") return fail("ENOTDIR");
        if (Object.keys(existing.children).length > 0) return fail("ENOTEMPTY");
      } else if (existing.type === "directory") return fail("EISDIR");
    }
    const depth = to.split("/").filter(Boolean).length + height(src.value);
    if (depth > MAX_DEPTH) return fail("ENAMETOOLONG", "path too deep");
    delete sp.value.dir.children[sp.value.name];
    dp.value.dir.children[dp.value.name] = src.value;
    this.touchParent(sp.value.dir);
    this.touchParent(dp.value.dir);
    src.value.ctime = this.clock();
    return ok(to);
  }

  chmod(abs: string, mode: number): Result<number> {
    const n = this.lookup(abs);
    if (!n.ok) return n;
    if (n.value.owner !== this.user.user && this.user.uid !== 0) return fail("EPERM");
    n.value.mode = mode & 0o777;
    n.value.ctime = this.clock();
    return ok(n.value.mode);
  }

  /** touch(1) on an existing node: needs write permission or ownership. */
  utimes(abs: string): Result<number> {
    const n = this.lookup(abs);
    if (!n.ok) return n;
    if (!canAccess(n.value, this.user, "w") && n.value.owner !== this.user.user) return fail("EACCES");
    const t = this.clock();
    n.value.atime = t;
    n.value.mtime = t;
    n.value.ctime = t;
    return ok(t);
  }

  // ------------------------------------------------------------------------------ UI snapshot
  tree(): TreeEntry {
    const walk = (n: FsNode, path: string, name: string): TreeEntry => {
      const readable = canAccess(n, this.user, "r");
      const base = {
        name,
        path,
        mode: n.mode,
        modeStr: modeString(n.type, n.mode),
        owner: n.owner,
        group: n.group,
        mtime: n.mtime,
        readable,
        writable: canAccess(n, this.user, "w"),
      };
      if (n.type === "file") return { ...base, type: "file", size: n.size, content: readable ? n.content : undefined };
      const children = Object.entries(n.children)
        .map(([k, c]) => walk(c, joinPath(path, k), k))
        .sort((a, b) => (a.type === b.type ? (a.name < b.name ? -1 : 1) : a.type === "directory" ? -1 : 1));
      return { ...base, type: "directory", size: children.length, children };
    };
    return walk(this.root, "/", "/");
  }

  // ------------------------------------------------------------------------------ persistence
  serialize(): { root: DirNode } {
    const clone = (n: FsNode): FsNode =>
      n.type === "file"
        ? { ...n }
        : { ...n, children: Object.fromEntries(Object.entries(n.children).map(([k, v]) => [k, clone(v)])) };
    return { root: clone(this.root) as DirNode };
  }

  static fromJSON(data: unknown, clock: () => number = () => Date.now()): VirtualFileSystem | null {
    if (typeof data !== "object" || data === null) return null;
    const counter = { n: 0, blocks: 0 };
    const root = validateNode((data as { root?: unknown }).root, 0, counter);
    if (!root || root.type !== "directory") return null;
    if (counter.blocks * BLOCK > DISK_BYTES) return null;
    return new VirtualFileSystem(root, clock);
  }
}

const OWNER_RE = /^[a-z_][a-z0-9_-]{0,31}$/;

function validateNode(raw: unknown, depth: number, counter: { n: number; blocks: number }): FsNode | null {
  if (depth > MAX_DEPTH || ++counter.n > MAX_NODES) return null;
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const { owner, group, mode, atime, mtime, ctime } = r;
  if (typeof owner !== "string" || !OWNER_RE.test(owner) || typeof group !== "string" || !OWNER_RE.test(group)) return null;
  if (typeof mode !== "number" || !Number.isInteger(mode) || mode < 0 || mode > 0o777) return null;
  for (const t of [atime, mtime, ctime]) if (typeof t !== "number" || !Number.isFinite(t) || t < 0) return null;
  const meta: Meta = { owner, group, mode, atime: atime as number, mtime: mtime as number, ctime: ctime as number };
  if (r.type === "file") {
    if (typeof r.content !== "string") return null;
    const size = byteLength(r.content);
    if (size > MAX_FILE_BYTES) return null;
    counter.blocks += Math.ceil(size / BLOCK);
    return { type: "file", content: r.content, size, ...meta };
  }
  if (r.type === "directory") {
    if (typeof r.children !== "object" || r.children === null || Array.isArray(r.children)) return null;
    counter.blocks += 1;
    const children: Record<string, FsNode> = {};
    for (const [k, v] of Object.entries(r.children as Record<string, unknown>)) {
      if (!validName(k)) return null;
      const c = validateNode(v, depth + 1, counter);
      if (!c) return null;
      children[k] = c;
    }
    return { type: "directory", children, ...meta };
  }
  return null;
}

export type { Errno };

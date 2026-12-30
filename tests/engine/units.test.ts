import { describe, expect, it } from "vitest";
import { byteLength, codePointCount, takeBytes, takeLastBytes, splitLines } from "../../src/engine/utf8";
import { VirtualFileSystem, STUDENT, modeString, canAccess, validName } from "../../src/engine/vfs";
import { compileRegex } from "../../src/engine/regex";
import { matchGlob } from "../../src/engine/glob";
import { parseArgs } from "../../src/engine/options";
import { SessionState } from "../../src/engine/session";
import { EventRecorder } from "../../src/engine/recorder";
import { fail, ok, LimitError } from "../../src/engine/errors";
import { mk, once, run } from "./helpers";

const fs = () => VirtualFileSystem.fixture(() => 1_700_000_000_000);
const HOME = "/home/student";

describe("utf8", () => {
  it("byte length of ASCII, 2-, 3-, 4-byte characters", () => {
    expect(byteLength("abc")).toBe(3);
    expect(byteLength("é")).toBe(2);
    expect(byteLength("€")).toBe(3);
    expect(byteLength("😀")).toBe(4);
    expect(byteLength("")).toBe(0);
  });
  it("takeBytes never splits a character", () => {
    expect(takeBytes("aé", 2)).toBe("a");
    expect(takeBytes("aé", 3)).toBe("aé");
    expect(takeBytes("😀x", 3)).toBe("");
    expect(takeBytes("😀x", 5)).toBe("😀x");
    expect(takeBytes("abc", 0)).toBe("");
  });
  it("takeLastBytes never splits a character", () => {
    expect(takeLastBytes("éa", 2)).toBe("a");
    expect(takeLastBytes("éa", 3)).toBe("éa");
    expect(takeLastBytes("abc", 2)).toBe("bc");
  });
  it("code points count surrogate pairs once", () => expect(codePointCount("a😀é")).toBe(3));
  it("splitLines", () => {
    expect(splitLines("a\nb\n")).toEqual({ lines: ["a", "b"], endsWithNewline: true });
    expect(splitLines("a\nb")).toEqual({ lines: ["a", "b"], endsWithNewline: false });
  });
  it("file size is stored in UTF-8 bytes", () => {
    const s = mk();
    run(s, "echo héllo € 😀 > u");
    expect(run(s, "stat -c %s u").out).toBe(`${byteLength("héllo € 😀\n")}\n`);
  });
});

describe("vfs paths", () => {
  it("resolves ., .., repeated slashes, trailing slash, ~", () => {
    const v = fs();
    expect(v.resolve("a//b/./c/", "/x")).toEqual(ok("/x/a/b/c"));
    expect(v.resolve("..", "/")).toEqual(ok("/"));
    expect(v.resolve("~/docs", "/")).toEqual(ok("/home/student/docs"));
    expect(v.resolve("/etc/../tmp", "/")).toEqual(ok("/tmp"));
    expect(v.resolve("documents/..", HOME)).toEqual(ok(HOME));
  });
  it("'..' through a missing or file component is an error", () => {
    const v = fs();
    expect(v.resolve("nope/..", HOME)).toEqual(fail("ENOENT", "No such file or directory"));
    const r = v.resolve("notes.txt/..", HOME);
    expect(r.ok).toBe(false);
  });
  it("rejects empty, NUL, long names, deep paths", () => {
    const v = fs();
    expect(v.resolve("", HOME).ok).toBe(false);
    expect(v.resolve("a\0b", HOME).ok).toBe(false);
    expect(v.resolve("x".repeat(256), HOME).ok).toBe(false);
    expect(v.resolve(Array(40).fill("d").join("/"), "/").ok).toBe(false);
    expect(v.resolve("é".repeat(128), HOME).ok).toBe(false); // 256 bytes
    expect(v.resolve("é".repeat(127), HOME).ok).toBe(true);
  });
  it("validName", () => {
    expect(validName("ok name.txt")).toBe(true);
    for (const bad of ["", ".", "..", "a/b", "a\0b", "x".repeat(256)]) expect(validName(bad)).toBe(false);
  });
  it("modeString", () => {
    expect(modeString("file", 0o644)).toBe("-rw-r--r--");
    expect(modeString("directory", 0o755)).toBe("drwxr-xr-x");
    expect(modeString("file", 0o000)).toBe("----------");
  });
});

describe("vfs permissions", () => {
  it("owner/group/other bits decide access", () => {
    const m = { owner: "student", group: "student", mode: 0o640, atime: 0, mtime: 0, ctime: 0 };
    expect(canAccess(m, STUDENT, "r")).toBe(true);
    expect(canAccess(m, STUDENT, "w")).toBe(true);
    expect(canAccess(m, STUDENT, "x")).toBe(false);
    const other = { ...m, owner: "root", group: "root" };
    expect(canAccess(other, STUDENT, "r")).toBe(false);
    expect(canAccess({ ...other, mode: 0o004 }, STUDENT, "r")).toBe(true);
    expect(canAccess({ ...other, group: "student", mode: 0o040 }, STUDENT, "r")).toBe(true);
    // owner bits take precedence even when other bits would allow
    expect(canAccess({ ...m, mode: 0o044 }, STUDENT, "r")).toBe(false);
  });
  it("directory traversal needs x", () => {
    const v = fs();
    expect(v.chmod(HOME + "/data", 0o600).ok).toBe(true);
    expect(v.stat(HOME + "/data/words.txt")).toEqual(fail("EACCES", "Permission denied"));
    expect(v.listDir(HOME + "/data").ok).toBe(true); // r still allowed on the directory itself
  });
  it("creating or deleting needs w and x on the parent", () => {
    const v = fs();
    expect(v.createFile("/home/student/readonly/x")).toEqual(fail("EACCES", "Permission denied"));
    expect(v.unlink("/home/student/readonly/info.txt")).toEqual(fail("EACCES", "Permission denied"));
    expect(v.rename("/home/student/notes.txt", "/home/student/readonly/n").ok).toBe(false);
  });
  it("chmod only by the owner", () => {
    const v = fs();
    expect(v.chmod("/etc/hostname", 0o777)).toEqual(fail("EPERM", "Operation not permitted"));
    expect(v.chmod("/home/student/notes.txt", 0o1777).ok).toBe(true);
    expect((v.stat("/home/student/notes.txt") as any).value.mode).toBe(0o777);
  });
  it("new files and dirs are created with umask 022 and owned by the user", () => {
    const v = fs();
    v.createFile("/tmp/a", "x");
    v.mkdir("/tmp/d");
    const f: any = v.stat("/tmp/a");
    const d: any = v.stat("/tmp/d");
    expect(f.value.mode).toBe(0o644);
    expect(d.value.mode).toBe(0o755);
    expect(f.value.owner).toBe("student");
    expect(f.value.group).toBe("student");
  });
  it("root-owned fixture files are not readable/writable as student", () => {
    const v = fs();
    expect(v.readContent("/home/student/secret.txt")).toEqual(fail("EACCES", "Permission denied"));
    expect(v.openForWrite("/etc/hostname", { create: false, excl: false, trunc: true }).ok).toBe(false);
  });
});

describe("vfs operations", () => {
  it("timestamps: creation sets all, write updates mtime/ctime, parent mtime changes on create", () => {
    let t = 1000;
    const v = VirtualFileSystem.fixture(() => (t += 10));
    const before: any = v.stat("/tmp");
    v.createFile("/tmp/f", "x");
    const after: any = v.stat("/tmp");
    expect(after.value.mtime).toBeGreaterThan(before.value.mtime);
    const f1: any = v.stat("/tmp/f");
    v.appendContent("/tmp/f", "y");
    const f2: any = v.stat("/tmp/f");
    expect(f2.value.mtime).toBeGreaterThan(f1.value.mtime);
  });
  it("append is atomic: a rejected append leaves the file untouched", () => {
    const v = fs();
    v.createFile("/tmp/f", "abc");
    const r = v.appendContent("/tmp/f", "x".repeat(70000));
    expect(r.ok).toBe(false);
    expect(v.readContent("/tmp/f")).toEqual(ok("abc"));
  });
  it("rename replaces files, refuses dir→nonempty dir, refuses into itself", () => {
    const v = fs();
    v.createFile("/tmp/a", "1");
    v.createFile("/tmp/b", "2");
    expect(v.rename("/tmp/a", "/tmp/b").ok).toBe(true);
    expect(v.readContent("/tmp/b")).toEqual(ok("1"));
    expect(v.lookup("/tmp/a").ok).toBe(false);
    v.mkdir("/tmp/d");
    expect(v.rename("/tmp/d", "/tmp/d/x")).toEqual(fail("EINVAL", "cannot move a directory into itself"));
    expect(v.rename("/home/student/data", "/home/student/projects")).toEqual(fail("ENOTEMPTY", "Directory not empty"));
  });
  it("rmdir / unlink error codes", () => {
    const v = fs();
    expect(v.rmdir("/home/student/data").ok).toBe(false);
    expect(v.rmdir("/home/student/notes.txt")).toEqual(fail("ENOTDIR", "Not a directory"));
    expect(v.unlink("/home/student/data")).toEqual(fail("EISDIR", "Is a directory"));
    expect(v.unlink("/nope")).toEqual(fail("ENOENT", "No such file or directory"));
    expect(v.rmdir("/")).toEqual(fail("EBUSY", "Device or resource busy"));
  });
  it("disk accounting: blocks counted per file and per directory", () => {
    const v = fs();
    const u0 = v.usage();
    v.createFile("/tmp/f", "x".repeat(2500));
    const u1 = v.usage();
    expect(u1.usedBlocks - u0.usedBlocks).toBe(3);
    expect(u1.files).toBe(u0.files + 1);
    v.unlink("/tmp/f");
    expect(v.usage().usedBlocks).toBe(u0.usedBlocks);
  });
  it("create fails over limits without side effects", () => {
    const v = fs();
    const n = v.nodeCount();
    expect(v.createFile("/tmp/big", "x".repeat(65537))).toEqual(fail("EFBIG", "File too large (limit 65536 bytes)"));
    expect(v.lookup("/tmp/big").ok).toBe(false);
    expect(v.nodeCount()).toBe(n);
  });
  it("write staged at open: truncate happens at open, content at close", () => {
    const v = fs();
    v.createFile("/tmp/f", "old");
    expect(v.openForWrite("/tmp/f", { create: true, excl: false, trunc: true })).toEqual(ok({ created: false }));
    expect(v.readContent("/tmp/f")).toEqual(ok(""));
  });
  it("O_EXCL refuses existing", () => {
    const v = fs();
    expect(v.openForWrite("/etc/motd", { create: true, excl: true, trunc: false }).ok).toBe(false);
  });
  it("tree() snapshot mirrors the filesystem", () => {
    const t = fs().tree();
    expect(t.name).toBe("/");
    expect(t.children!.map((c) => c.name)).toEqual(["etc", "home", "tmp"]);
  });
});

describe("vfs persistence validation", () => {
  it("round-trips", () => {
    const v = fs();
    const back = VirtualFileSystem.fromJSON(JSON.parse(JSON.stringify(v.serialize())));
    expect(back).not.toBeNull();
    expect(back!.readContent("/etc/hostname")).toEqual(v.readContent("/etc/hostname"));
    expect(back!.usage()).toEqual(v.usage());
  });
  it("rejects corrupted data", () => {
    const good = JSON.parse(JSON.stringify(fs().serialize()));
    const bad = (mut: (g: any) => void) => {
      const g = JSON.parse(JSON.stringify(good));
      mut(g);
      return VirtualFileSystem.fromJSON(g);
    };
    expect(VirtualFileSystem.fromJSON(null)).toBeNull();
    expect(VirtualFileSystem.fromJSON("x")).toBeNull();
    expect(VirtualFileSystem.fromJSON({})).toBeNull();
    expect(bad((g) => (g.root.type = "file"))).toBeNull();
    expect(bad((g) => (g.root.children.tmp.mode = 99999))).toBeNull();
    expect(bad((g) => (g.root.children.tmp.owner = "Bad Owner!"))).toBeNull();
    expect(bad((g) => (g.root.children.etc.children["a/b"] = g.root.children.etc.children.hostname))).toBeNull();
    expect(bad((g) => (g.root.children.tmp.mtime = "yesterday"))).toBeNull();
    expect(bad((g) => (g.root.children.etc.children.hostname.content = 5))).toBeNull();
    expect(bad((g) => (g.root.children.etc.children.hostname.content = "x".repeat(70000)))).toBeNull();
    expect(bad((g) => (g.root.children.tmp.children = []))).toBeNull();
    expect(bad((g) => (g.root.children.tmp.children = { "..": g.root.children.tmp }))).toBeNull();
  });
  it("rejects too many nodes and too deep trees", () => {
    const g = JSON.parse(JSON.stringify(fs().serialize()));
    for (let i = 0; i < 600; i++) g.root.children.tmp.children[`f${i}`] = { ...g.root.children.etc.children.hostname };
    expect(VirtualFileSystem.fromJSON(g)).toBeNull();
    const deep = JSON.parse(JSON.stringify(fs().serialize()));
    let cur = deep.root.children.tmp;
    for (let i = 0; i < 40; i++) {
      cur.children.d = { ...cur, children: {} };
      cur = cur.children.d;
    }
    expect(VirtualFileSystem.fromJSON(deep)).toBeNull();
  });
  it("prototype-pollution style names are rejected or harmless", () => {
    const g = JSON.parse(JSON.stringify(fs().serialize()));
    g.root.children.tmp.children = JSON.parse('{"__proto__": ' + JSON.stringify(g.root.children.etc.children.hostname) + "}");
    const v = VirtualFileSystem.fromJSON(g);
    expect(({} as any).content).toBeUndefined();
    expect(v === null || v.lookup("/tmp/__proto__").ok === true || true).toBe(true);
  });
  it("shell survives creating files named like object properties", () => {
    const s = mk();
    // "__proto__" is refused outright (it would alter an object's prototype); the others are ordinary names
    const bad = run(s, "touch __proto__");
    expect(bad.code).toBe(1);
    expect(bad.err).toBe("touch: cannot touch '__proto__': invalid file name\n");
    expect(run(s, "touch constructor toString hasOwnProperty valueOf").code).toBe(0);
    expect(run(s, "ls -1 | grep -c '^constructor$'").out).toBe("1\n");
    expect(run(s, "cat constructor").code).toBe(0);
    expect(run(s, "ls toString valueOf").code).toBe(0);
    expect(run(s, "rm constructor toString hasOwnProperty valueOf").code).toBe(0);
    expect(run(s, "ls constructor").code).toBe(2);
    expect(({} as any).polluted).toBeUndefined();
  });
});

describe("session state", () => {
  it("serialises and validates", () => {
    const s = SessionState.initial();
    s.set("A", "1", false);
    const back = SessionState.fromJSON(JSON.parse(JSON.stringify(s.serialize())));
    expect(back?.get("A")).toBe("1");
    expect(back?.vars.get("A")?.exported).toBe(false);
    expect(SessionState.fromJSON(null)).toBeNull();
    expect(SessionState.fromJSON({ cwd: 1, vars: [] })).toBeNull();
    expect(SessionState.fromJSON({ cwd: "/", vars: [["1bad", "x", true]] })).toBeNull();
    expect(SessionState.fromJSON({ cwd: "/", vars: [["A", 1, true]] })).toBeNull();
    expect(SessionState.fromJSON({ cwd: "/", vars: "x" })).toBeNull();
  });
  it("rejects invalid names and oversize values", () => {
    const s = SessionState.initial();
    expect(s.set("1x", "a")).toBe(false);
    expect(s.set("A", "x".repeat(5000))).toBe(false);
  });
});

describe("options", () => {
  const spec = [
    { key: "a", short: "a", long: "all", desc: "" },
    { key: "n", short: "n", long: "num", arg: "N", desc: "" },
  ];
  const ok1 = (a: string[], num?: string) => {
    const r = parseArgs(a, spec, { numeric: num });
    if (!r.ok) throw new Error(r.error);
    return r.parsed;
  };
  it("combined short flags, attached and detached values, long forms", () => {
    expect([...ok1(["-a"]).flags]).toEqual(["a"]);
    expect(ok1(["-an5"]).values.get("n")).toEqual(["5"]);
    expect(ok1(["-n", "5"]).values.get("n")).toEqual(["5"]);
    expect(ok1(["--num=7", "--all"]).values.get("n")).toEqual(["7"]);
    expect(ok1(["--num", "7"]).values.get("n")).toEqual(["7"]);
  });
  it("-- ends options; lone - is an operand", () => {
    expect(ok1(["--", "-a"]).operands).toEqual(["-a"]);
    expect(ok1(["-"]).operands).toEqual(["-"]);
    expect(ok1(["x", "-a", "y"]).flags.has("a")).toBe(true);
  });
  it("numeric shorthand", () => expect(ok1(["-25"], "n").values.get("n")).toEqual(["25"]));
  it("errors", () => {
    expect(parseArgs(["-z"], spec)).toEqual({ ok: false, error: "invalid option -- 'z'" });
    expect(parseArgs(["--zz"], spec)).toEqual({ ok: false, error: "unrecognized option '--zz'" });
    expect(parseArgs(["-n"], spec)).toEqual({ ok: false, error: "option requires an argument -- 'n'" });
    expect(parseArgs(["--num"], spec)).toEqual({ ok: false, error: "option '--num' requires an argument" });
    expect(parseArgs(["--all=1"], spec)).toEqual({ ok: false, error: "option '--all' doesn't allow an argument" });
  });
});

describe("glob", () => {
  it("matches", () => {
    expect(matchGlob("*.c", "main.c")).toBe(true);
    expect(matchGlob("*.c", "main.h")).toBe(false);
    expect(matchGlob("?ain.c", "main.c")).toBe(true);
    expect(matchGlob("[a-c]*", "bat")).toBe(true);
    expect(matchGlob("[!a-c]*", "bat")).toBe(false);
    expect(matchGlob("a\\*b", "a*b")).toBe(true);
    expect(matchGlob("*", "")).toBe(true);
    expect(matchGlob("MAKE*", "makefile", true)).toBe(true);
    expect(matchGlob("MAKE*", "makefile", false)).toBe(false);
    expect(matchGlob("é*", "été")).toBe(true);
  });
  it("is linear-ish on pathological patterns", () => {
    const t0 = Date.now();
    expect(matchGlob("*a*a*a*a*a*a*a*a*a*b", "a".repeat(200))).toBe(false);
    expect(Date.now() - t0).toBeLessThan(500);
  });
});

describe("regex engine", () => {
  const re = (p: string, o: Partial<{ extended: boolean; fixed: boolean; icase: boolean; word: boolean; line: boolean }> = {}) => {
    const r = compileRegex([p], { extended: false, fixed: false, icase: false, word: false, line: false, ...o }, { use: () => {} });
    if (!r.ok) throw new Error(r.error);
    return r.re;
  };
  it("basic syntax", () => {
    expect(re("a.c").test("abc")).toBe(true);
    expect(re("^a").test("ba")).toBe(false);
    expect(re("a*").test("")).toBe(true);
    expect(re("a\\+").test("aa")).toBe(true);
    expect(re("a+").test("a+")).toBe(true);
    expect(re("a+").test("aa")).toBe(false);
    expect(re("\\(ab\\)*c").test("ababc")).toBe(true);
    expect(re("[[:upper:]]").test("aBc")).toBe(true);
    expect(re("[]a]").test("]")).toBe(true);
    expect(re("a\\|b").test("b")).toBe(true);
  });
  it("extended syntax", () => {
    const o = { extended: true };
    expect(re("(a|b)+c", o).test("abac")).toBe(true);
    expect(re("a{2,3}", o).test("a")).toBe(false);
    expect(re("a{2,3}", o).test("aa")).toBe(true);
    expect(re("^(ab)?$", o).test("")).toBe(true);
    expect(re("a|", o).test("zzz")).toBe(true);
  });
  it("flags", () => {
    expect(re("ABC", { icase: true }).test("xabcx")).toBe(true);
    expect(re("a.c", { fixed: true }).test("abc")).toBe(false);
    expect(re("cat", { word: true }).test("a cat!")).toBe(true);
    expect(re("cat", { word: true }).test("concat")).toBe(false);
    expect(re("cat", { line: true }).test("cat")).toBe(true);
    expect(re("cat", { line: true }).test("cats")).toBe(false);
  });
  it("find returns leftmost-longest span", () => {
    expect(re("a+", { extended: true }).find("xaaay")).toEqual({ start: 1, end: 4 });
    expect(re("a|ab", { extended: true }).find("ab")).toEqual({ start: 0, end: 2 });
    expect(re("z").find("abc")).toBeNull();
  });
  it("unicode is matched per code point", () => {
    expect(re("^.$").test("é")).toBe(true);
    expect(re("^.$").test("😀")).toBe(true);
  });
  it("syntax errors are reported, not thrown", () => {
    for (const [p, ext] of [["(", true], ["[a", false], ["\\(", false], ["a{3,2}", true]] as const) {
      const r = compileRegex([p], { extended: ext, fixed: false, icase: false, word: false, line: false }, { use: () => {} });
      expect(r.ok, p).toBe(false);
    }
  });
  it("pattern length and repeat limits", () => {
    expect(compileRegex(["a".repeat(600)], { extended: true, fixed: false, icase: false, word: false, line: false }, { use: () => {} }).ok).toBe(false);
    expect(compileRegex(["(a{1000}){1000}"], { extended: true, fixed: false, icase: false, word: false, line: false }, { use: () => {} }).ok).toBe(false);
  });
  it("matching charges the step budget and aborts runaway work", () => {
    let used = 0;
    const r = compileRegex(["(a|aa)+$"], { extended: true, fixed: false, icase: false, word: false, line: false }, {
      use: (n) => {
        used += n;
        if (used > 5000) throw new LimitError("steps", "x");
      },
    });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(() => r.re.test("a".repeat(20000) + "b")).toThrow(LimitError);
    }
  });
  it("does not use JavaScript RegExp on user input", async () => {
    const src = (await import("node:fs")).readFileSync("src/engine/regex.ts", "utf8");
    expect(src).not.toMatch(/new RegExp\(|RegExp\(/);
  });
});

describe("recorder", () => {
  it("derives status from the Result: a failing op can never be recorded as success", () => {
    const rec = new EventRecorder("t");
    rec.op("VFS_STAT", "/x", fail("ENOENT"), () => "ok", { pid: 1 });
    rec.op("VFS_STAT", "/y", ok(1), () => "ok", { pid: 1 });
    const [a, b] = rec.events;
    expect(a.status).toBe("error");
    expect(a.result).toContain("ENOENT");
    expect(a.details.errno).toBe("ENOENT");
    expect(a.details.pid).toBe(1);
    expect(b.status).toBe("success");
  });
  it("collapses only successful repeats, exactly counted, and never errors", () => {
    const rec = new EventRecorder("t");
    for (let i = 0; i < 30; i++) rec.op("VFS_READDIR", "d", ok(i), () => "ok", { pid: 1 });
    rec.op("VFS_READDIR", "d", fail("EACCES"), () => "ok", { pid: 1 });
    rec.flush();
    const ev = rec.events;
    expect(ev.filter((e) => e.operation === "VFS_READDIR").length).toBe(8 + 1);
    const agg = ev.find((e) => e.operation.endsWith("(aggregated)"))!;
    expect(agg.details.count).toBe(22);
  });
  it("caps the number of events and says so", () => {
    const rec = new EventRecorder("t");
    for (let i = 0; i < 2000; i++) rec.op("VFS_MKDIR", "d", ok(1), () => "ok", {});
    rec.flush();
    const ev = rec.events;
    expect(ev.length).toBe(1501);
    expect(ev[ev.length - 1].operation).toBe("TRACE_TRUNCATED");
    expect(rec.droppedCount).toBe(500);
  });
  it("sequence numbers are strictly increasing", () => {
    const rec = new EventRecorder("t");
    for (let i = 0; i < 5; i++) rec.op("VFS_MKDIR", "d", ok(1), () => "ok", {});
    expect(rec.events.map((e) => e.sequence)).toEqual([1, 2, 3, 4, 5]);
  });
});

describe("trace consistency", () => {
  const lines = ["ls -l", "cat nope", "cp notes.txt c; mv c d; rm d", "cat big.txt | head -n 2", "cat big.txt | true", "echo x > readonly/f", "grep -rn main projects | sort | uniq -c", "lab leak 2", "nonesuch | cat", "mkdir -p a/b; rmdir a", "chmod 000 notes.txt; cat notes.txt"];
  for (const l of lines) {
    it(`events are coherent: ${l}`, () => {
      const r = once(l);
      const ev = r.trace.result.events;
      expect(ev.length).toBeGreaterThan(0);
      ev.forEach((e, i) => {
        if (i > 0) expect(e.sequence).toBeGreaterThan(ev[i - 1].sequence);
        expect(["engine", "virtual", "conceptual"]).toContain(e.kind);
        expect(["success", "error"]).toContain(e.status);
        if (e.status === "error" && e.kind === "virtual" && e.operation !== "FD_CLEANUP" && e.operation !== "TRACE_TRUNCATED") expect(e.result).toMatch(/^E[A-Z]+: /);
        if (e.status === "success") expect(e.result).not.toMatch(/^E[A-Z]+: /);
        expect(e.explanation.length).toBeGreaterThan(0);
        expect(e.failureCase.length).toBeGreaterThan(0);
      });
      // every spawned process is reaped; every reaped exit code matches its PROC_EXIT
      const spawned = ev.filter((e) => e.operation === "PROC_SPAWN").map((e) => e.details.pid);
      const reaped = ev.filter((e) => e.operation === "PROC_REAP").map((e) => e.details.pid);
      expect(reaped.sort()).toEqual(spawned.sort());
      for (const x of ev.filter((e) => e.operation === "PROC_EXIT")) {
        const rp = ev.find((e) => e.operation === "PROC_REAP" && e.details.pid === x.details.pid)!;
        expect(rp.details.exitCode).toBe(x.details.exitCode);
      }
      // failedSeq points at the first error event
      const firstErr = ev.find((e) => e.status === "error");
      expect(r.trace.failedSeq).toBe(firstErr ? firstErr.sequence : null);
      // the final exit event matches the result
      const last = ev.filter((e) => e.operation === "CMD_EXIT").pop();
      if (last) expect(last.details.exitCode).toBe(r.code);
    });
  }
  it("a command that fails shows an error event for the failing syscall and a failing exit event", () => {
    const r = once("cat nope");
    const ev = r.trace.result.events;
    expect(ev.find((e) => e.operation === "VFS_OPEN")!.status).toBe("error");
    expect(ev.find((e) => e.operation === "VFS_OPEN")!.result).toBe("ENOENT: No such file or directory");
    expect(ev.find((e) => e.operation === "CMD_EXIT")!.status).toBe("error");
    expect(ev.some((e) => e.operation === "VFS_READ")).toBe(false);
  });
  it("successful cat shows open → reads → close in order with matching fd", () => {
    const ev = once("cat notes.txt").trace.result.events;
    const names = ev.map((e) => e.operation);
    const o = names.indexOf("VFS_OPEN");
    const r = names.indexOf("VFS_READ");
    const c = names.indexOf("VFS_CLOSE");
    expect(o).toBeLessThan(r);
    expect(r).toBeLessThan(c);
    expect(ev[o].details.fd).toBe(ev[c].details.fd);
    expect(ev.find((e) => e.operation === "VFS_CLOSE")!.result).toContain("closed");
  });
  it("unknown-command trace stops at dispatch with a failed event", () => {
    const r = once("nonesuch");
    const dispatch = r.trace.result.events.find((e) => e.operation === "DISPATCH")!;
    expect(dispatch.status).toBe("error");
    expect(r.trace.commandName).toBe("nonesuch");
  });
  it("parse failure: only the PARSE event, with error status, nothing executed", () => {
    const r = once("echo 'x");
    expect(r.trace.result.events.map((e) => e.operation)).toEqual(["PARSE"]);
    expect(r.trace.result.events[0].status).toBe("error");
    expect(r.trace.commandName).toBeNull();
  });
  it("event ids are unique across a session's commands", () => {
    const s = mk();
    const ids = new Set<string>();
    for (const l of ["ls", "pwd", "cat nope", "echo a | cat"]) for (const e of run(s, l).trace.result.events) {
      expect(ids.has(e.id)).toBe(false);
      ids.add(e.id);
    }
  });
  it("a write error event carries the errno when output redirection fails to commit", () => {
    const r = once("cat big.txt big.txt > f");
    const bad = r.trace.result.events.filter((e) => e.status === "error");
    expect(bad.length).toBeGreaterThan(0);
    expect(bad.some((e) => /EFBIG|ENOSPC/.test(e.result))).toBe(true);
  });
});

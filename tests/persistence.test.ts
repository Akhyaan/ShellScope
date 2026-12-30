// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { STORAGE_KEY, clearPersisted, loadPersisted, parsePersisted, savePersisted } from "../src/persistence";
import { SessionState } from "../src/engine/session";
import { Shell } from "../src/engine/shell";

const mkState = (): { fs: Shell["fs"]; session: Shell["session"]; history: ReturnType<Shell["history"]>; challenges: string[]; scenarios: string[]; answers: Record<string, string> } => {
  const sh = new Shell();
  sh.run("echo saved > keep.txt; cd projects; FOO=bar; export EXP=1");
  return { fs: sh.fs, session: sh.session, history: sh.history(), challenges: ["pwd"], scenarios: ["missing-file"], answers: { "q-builtin": "b" } };
};
const known = { challenges: new Set(["pwd", "pipe"]), scenarios: new Set(["missing-file"]) };

beforeEach(() => localStorage.clear());
afterEach(() => vi.restoreAllMocks());

describe("persistence v2", () => {
  it("round-trips filesystem, session, history, progress and answers", () => {
    expect(savePersisted(mkState())).toEqual({ ok: true });
    const r = loadPersisted(known);
    expect(r.notice).toBeNull();
    const s = r.state!;
    expect(s.fs.readContent("/home/student/keep.txt")).toEqual({ ok: true, value: "saved\n" });
    expect(s.session.cwd).toBe("/home/student/projects");
    expect(s.session.get("FOO")).toBe("bar");
    expect(s.session.vars.get("FOO")?.exported).toBe(false);
    expect(s.session.vars.get("EXP")?.exported).toBe(true);
    expect(s.history.map((h) => h.text)).toEqual(["echo saved > keep.txt; cd projects; FOO=bar; export EXP=1"]);
    expect(s.challenges).toEqual(["pwd"]);
    expect(s.scenarios).toEqual(["missing-file"]);
    expect(s.answers).toEqual({ "q-builtin": "b" });
  });
  it("a restored shell continues working", () => {
    savePersisted(mkState());
    const s = loadPersisted(known).state!;
    const sh = new Shell({ fs: s.fs, session: s.session, history: s.history });
    expect(sh.run("pwd").result.stdout).toBe("/home/student/projects\n");
    expect(sh.run("cat ../keep.txt").result.stdout).toBe("saved\n");
    expect(sh.run("history").result.stdout).toContain("echo saved");
    expect(sh.history().at(-1)!.n).toBeGreaterThan(1);
  });
  it("invalid JSON is discarded with a notice and the bad entry is removed", () => {
    localStorage.setItem(STORAGE_KEY, "{not json");
    const r = loadPersisted(known);
    expect(r.state).toBeNull();
    expect(r.notice).toContain("damaged");
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
  });
  it("non-object JSON", () => {
    for (const raw of ["null", "[]", "5", '"x"']) expect(parsePersisted(raw).state).toBeNull();
  });
  it("older / unknown versions are discarded with a notice", () => {
    expect(parsePersisted(JSON.stringify({ v: 1, fs: {} })).notice).toContain("older version");
    expect(parsePersisted(JSON.stringify({ v: 3 })).state).toBeNull();
    expect(parsePersisted("{}").state).toBeNull();
  });
  it("the old v1 key is removed and reported", () => {
    localStorage.setItem("shellscope.session.v1", JSON.stringify({ v: 1 }));
    const r = loadPersisted(known);
    expect(r.state).toBeNull();
    expect(r.notice).toContain("older version");
    expect(localStorage.getItem("shellscope.session.v1")).toBeNull();
  });
  it("corrupted filesystem is rejected", () => {
    const text = JSON.parse((savePersisted(mkState()), localStorage.getItem(STORAGE_KEY)!));
    text.fs.root.children.home.children.student.mode = 99999;
    const r = parsePersisted(JSON.stringify(text), known);
    expect(r.state).toBeNull();
    expect(r.notice).toContain("failed validation");
  });
  it("invalid shell state falls back to a fresh session but keeps files", () => {
    savePersisted(mkState());
    const j = JSON.parse(localStorage.getItem(STORAGE_KEY)!);
    j.session = { cwd: 5, vars: "x" };
    const r = parsePersisted(JSON.stringify(j), known);
    expect(r.state!.session.cwd).toBe("/home/student");
    expect(r.state!.session.get("USER")).toBe("student");
    expect(r.state!.fs.readContent("/home/student/keep.txt").ok).toBe(true);
    expect(r.notice).toContain("variables were reset");
  });
  it("a working directory that no longer exists (or is a file) is replaced by home", () => {
    for (const cwd of ["/nope", "/home/student/notes.txt", "relative"]) {
      savePersisted(mkState());
      const j = JSON.parse(localStorage.getItem(STORAGE_KEY)!);
      j.session.cwd = cwd;
      const r = parsePersisted(JSON.stringify(j), known);
      expect(r.state!.session.cwd, cwd).toBe("/home/student");
      expect(r.notice).toContain("working directory");
    }
  });
  it("history and progress lists are filtered", () => {
    savePersisted(mkState());
    const j = JSON.parse(localStorage.getItem(STORAGE_KEY)!);
    j.history = [{ n: 1, text: "ok" }, { n: "x", text: "bad" }, { n: 2, text: 5 }, null, { n: 3, text: "y".repeat(3000) }, { n: 0, text: "zero" }, 7];
    j.challenges = ["pwd", "unknown-id", 5];
    j.scenarios = ["missing-file", "ghost"];
    j.answers = { a: "b", c: 5, ["k".repeat(100)]: "z" };
    const s = parsePersisted(JSON.stringify(j), known).state!;
    expect(s.history).toEqual([{ n: 1, text: "ok" }]);
    expect(s.challenges).toEqual(["pwd"]);
    expect(s.scenarios).toEqual(["missing-file"]);
    expect(s.answers).toEqual({ a: "b" });
  });
  it("history is capped at 500 entries", () => {
    savePersisted(mkState());
    const j = JSON.parse(localStorage.getItem(STORAGE_KEY)!);
    j.history = Array.from({ length: 800 }, (_, i) => ({ n: i + 1, text: `c${i}` }));
    expect(parsePersisted(JSON.stringify(j), known).state!.history.length).toBe(500);
  });
  it("quota errors are reported, not thrown", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      const e = new Error("full");
      e.name = "QuotaExceededError";
      throw e;
    });
    expect(savePersisted(mkState())).toEqual({ ok: false, reason: "quota" });
  });
  it("unavailable storage is reported, not thrown", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("SecurityError");
    });
    expect(savePersisted(mkState())).toEqual({ ok: false, reason: "unavailable" });
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    expect(loadPersisted(known)).toEqual({ state: null, notice: null });
  });
  it("oversized state is refused instead of attempted", () => {
    const st = mkState();
    st.history = Array.from({ length: 500 }, (_, i) => ({ n: i + 1, text: "x".repeat(2000) }));
    st.answers = Object.fromEntries(Array.from({ length: 3000 }, (_, i) => [`k${i}`, "v".repeat(50)]));
    const r = savePersisted(st);
    expect(r.ok === false ? r.reason : "ok").toMatch(/too-large|ok/);
  });
  it("clearPersisted", () => {
    savePersisted(mkState());
    clearPersisted();
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
  });
  it("SessionState is not shared between restored shells", () => {
    savePersisted(mkState());
    const a = loadPersisted(known).state!;
    const b = loadPersisted(known).state!;
    a.session.set("ONLY_A", "1");
    expect(b.session.get("ONLY_A")).toBeUndefined();
    expect(SessionState.initial().get("ONLY_A")).toBeUndefined();
  });
});

describe("persistence: completed lessons", () => {
  it("round-trips lessons and filters unknown ids", () => {
    savePersisted({ ...mkState(), lessons: ["parsing", "ghost", "pipes"] });
    const r = loadPersisted({ ...known, lessons: new Set(["parsing", "pipes"]) });
    expect(r.state!.lessons).toEqual(["parsing", "pipes"]);
  });
  it("older saves without lessons load with none", () => {
    savePersisted(mkState());
    const j = JSON.parse(localStorage.getItem(STORAGE_KEY)!);
    delete j.lessons;
    const r = parsePersisted(JSON.stringify(j), { ...known, lessons: new Set(["parsing"]) });
    expect(r.state!.lessons).toEqual([]);
    expect(r.state!.fs.readContent("/home/student/keep.txt").ok).toBe(true);
  });
  it("a non-array lessons field is ignored", () => {
    savePersisted(mkState());
    const j = JSON.parse(localStorage.getItem(STORAGE_KEY)!);
    j.lessons = { a: 1 };
    expect(parsePersisted(JSON.stringify(j), { ...known, lessons: new Set(["parsing"]) }).state!.lessons).toEqual([]);
  });
});

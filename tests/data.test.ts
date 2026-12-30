import { describe, expect, it } from "vitest";
import { SCENARIOS, runRecovery, runScenario } from "../src/data/scenarios";
import { LESSONS } from "../src/data/lessons";
import { CONCEPT_TO_LESSON } from "../src/engine/concepts";
import { ALL_COMMANDS } from "../src/engine/commands";
import { OPINFO } from "../src/engine/opinfo";
import { mk, run } from "./engine/helpers";

describe("Error Lab scenarios run through the real interpreter", () => {
  it("has the required categories and enough scenarios", () => {
    expect(SCENARIOS.length).toBeGreaterThanOrEqual(24);
    const cats = new Set(SCENARIOS.map((s) => s.category));
    for (const c of ["Parsing", "Arguments", "Files", "Existing destinations", "Paths", "Permissions", "Pipes", "Redirection", "Descriptors", "Limits and faults"]) expect(cats.has(c as never), c).toBe(true);
    expect(new Set(SCENARIOS.map((s) => s.id)).size).toBe(SCENARIOS.length);
  });
  for (const sc of SCENARIOS) {
    it(`${sc.id}: expectations hold`, () => {
      const r = runScenario(sc);
      const bad = r.checks.filter((c) => !c.ok);
      expect(bad, JSON.stringify(bad)).toEqual([]);
      expect(r.passed).toBe(true);
    });
    it(`${sc.id}: recovery works`, () => {
      const r = runScenario(sc);
      const rec = runRecovery(sc, r.shell);
      expect(rec.ok, `${sc.recovery.commands.join(" ; ")} -> ${rec.traces.map((t) => t.result.exitCode + ":" + t.result.stderr).join(" | ")}`).toBe(true);
      expect(r.shell.kernel.procs.size).toBe(1);
      expect(r.shell.kernel.shell.fds.size).toBe(3);
    });
  }
  it("a deliberately wrong expectation is detected as a failure (the verifier is not vacuous)", () => {
    const sc = { ...SCENARIOS.find((s) => s.id === "missing-file")!, expect: { exit: 0, events: [{ op: "VFS_OPEN", status: "success" as const }] } };
    const r = runScenario(sc);
    expect(r.passed).toBe(false);
    expect(r.checks.filter((c) => !c.ok).length).toBe(2);
  });
  it("scenarios are isolated: they never touch another shell's filesystem", () => {
    const user = mk();
    run(user, "echo mine > keep.txt");
    runScenario(SCENARIOS.find((s) => s.id === "disk-full")!);
    expect(run(user, "cat keep.txt").out).toBe("mine\n");
    expect(run(user, "ls a1").code).toBe(2);
  });
});

describe("lessons", () => {
  it("cover all required topics", () => {
    const ids = LESSONS.map((l) => l.id);
    for (const id of ["parsing", "argv", "dispatch", "builtins", "syscalls", "process-lifecycle", "file-descriptors", "permissions", "pipes", "redirection", "buffering", "exit-status", "cleanup"]) expect(ids).toContain(id);
  });
  it("every concept id used by events maps to a lesson", () => {
    const ids = new Set(LESSONS.map((l) => l.id));
    for (const l of Object.values(CONCEPT_TO_LESSON)) expect(ids.has(l), l).toBe(true);
    const used = new Set<string>();
    for (const o of Object.values(OPINFO)) used.add(o.concept);
    for (const c of ALL_COMMANDS) c.concepts.forEach((x) => used.add(x));
    for (const c of used) expect(CONCEPT_TO_LESSON[c], c).toBeTruthy();
  });
  it("related lessons and scenario lessons exist", () => {
    const ids = new Set(LESSONS.map((l) => l.id));
    for (const l of LESSONS) for (const r of l.related) expect(ids.has(r), `${l.id}->${r}`).toBe(true);
    for (const s of SCENARIOS) expect(ids.has(s.lesson), s.id).toBe(true);
  });
  for (const l of LESSONS) {
    for (const t of l.tryIt) {
      it(`${l.id}: example "${t.cmd}" behaves as documented (fails flag matches the exit status)`, () => {
        const s = mk();
        const r = run(s, t.cmd);
        expect(r.code !== 0, `${t.cmd}: status ${r.code} ${r.err}`).toBe(!!t.fails);
        expect(r.trace.result.events.some((e) => e.operation === "INTERNAL_ERROR")).toBe(false);
      });
    }
  }
});

describe("command specs", () => {
  it("every command has unique name, usage, summary, native description and concepts", () => {
    const names = ALL_COMMANDS.map((c) => c.name);
    expect(new Set(names).size).toBe(names.length);
    for (const c of ALL_COMMANDS) {
      expect(c.usage.startsWith(c.name), c.name).toBe(true);
      expect(c.summary.length, c.name).toBeGreaterThan(5);
      expect(c.native.length, c.name).toBeGreaterThan(5);
      expect(c.concepts.length, c.name).toBeGreaterThan(0);
    }
  });
  it("all commands required by the specification exist", () => {
    for (const n of "cat rm mv rmdir find tree stat file du df echo printf head tail wc grep sort uniq cut tr diff tee chmod history whoami uname id which exit ls cp cd mkdir touch pwd".split(" ")) expect(names().has(n), n).toBe(true);
  });
  it("documented examples run (unless they intentionally fail)", () => {
    for (const c of ALL_COMMANDS) for (const ex of c.examples ?? []) {
      const s = mk();
      const r = run(s, ex);
      expect(r.trace.result.events.some((e) => e.operation === "INTERNAL_ERROR"), ex).toBe(false);
      expect(r.trace.parse.ok, ex).toBe(true);
    }
  });
});
const names = () => new Set(ALL_COMMANDS.map((c) => c.name));

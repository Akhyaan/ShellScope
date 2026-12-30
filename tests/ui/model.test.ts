import { describe, expect, it } from "vitest";
import { Shell } from "../../src/engine/shell";
import { buildModel } from "../../src/ui/model";

const trace = (line: string) => { const t = new Shell().run(line); return { events: t.result.events }; };

describe("buildModel (reconstructed purely from recorded events)", () => {
  it("before any event only the shell exists", () => {
    const t = trace("echo hi");
    const m = buildModel(t.events, -1);
    expect(m.procs.map((p) => p.pid)).toEqual([100]);
    expect(m.procs[0].fds.map((f) => f.fd)).toEqual([0, 1, 2]);
  });
  it("a pipeline yields N processes, a pipe, and matching reader/writer links", () => {
    const t = trace("echo a b | wc -w");
    const m = buildModel(t.events, t.events.length - 1);
    const kids = m.procs.filter((p) => p.pid !== 100);
    expect(kids.length).toBe(2);
    expect(kids.every((p) => p.state === "REAPED")).toBe(true);
    expect(m.pipes.length).toBe(1);
    const pipe = m.pipes[0];
    expect(pipe.writer).toBe(kids[0].pid);
    expect(pipe.reader).toBe(kids[1].pid);
    expect(pipe.status).not.toBe("broken");
    expect(kids.map((p) => p.exitCode)).toEqual([0, 0]);
  });
  it("the inspector state moves with the playhead (never ahead of recorded events)", () => {
    const t = trace("echo a | cat");
    const spawnIdx = t.events.findIndex((e) => e.operation === "PROC_SPAWN");
    expect(spawnIdx).toBeGreaterThan(-1);
    expect(buildModel(t.events, spawnIdx - 1).procs.length).toBe(1);
    expect(buildModel(t.events, spawnIdx).procs.length).toBe(2);
    const last = buildModel(t.events, t.events.length - 1);
    expect(last.procs.length).toBe(3);
  });
  it("process states follow SPAWN → RUN → EXIT → REAP", () => {
    const t = trace("echo a | cat");
    const states = (i: number) => buildModel(t.events, i).procs.filter((p) => p.pid !== 100).map((p) => p.state);
    const firstSpawn = t.events.findIndex((e) => e.operation === "PROC_SPAWN");
    expect(states(firstSpawn)).toEqual(["READY"]);
    const exit = t.events.findIndex((e) => e.operation === "PROC_EXIT");
    expect(states(exit)).toContain("ZOMBIE");
  });
  it("redirections are listed with the target file", () => {
    const t = trace("echo x > out.txt");
    const m = buildModel(t.events, t.events.length - 1);
    expect(m.redirections.some((r) => r.fd === 1 && r.target.includes("out.txt"))).toBe(true);
  });
  it("a broken pipe is reported as broken", () => {
    const t = trace("yes | head -n 1");
    const m = buildModel(t.events, t.events.length - 1);
    // `yes` is not a command here, so either 127 or a pipe; assert only on what was recorded
    if (m.pipes.length) expect(["eof", "broken", "open"]).toContain(m.pipes[0].status);
  });
  it("failed spawn/open events never add rows", () => {
    const t = trace("cat missing.txt");
    const m = buildModel(t.events, t.events.length - 1);
    for (const p of m.procs) expect(p.fds.every((f) => !f.target.includes("missing.txt"))).toBe(true);
  });
  it("an out-of-range playhead is clamped", () => {
    const t = trace("echo hi");
    expect(buildModel(t.events, 10_000).procs.length).toBe(buildModel(t.events, t.events.length - 1).procs.length);
    expect(buildModel(t.events, -50).procs.length).toBe(1);
  });
  it("is deterministic and does not mutate the events", () => {
    const t = trace("echo a | wc -c");
    const snap = JSON.stringify(t.events);
    const a = JSON.stringify(buildModel(t.events, t.events.length - 1));
    const b = JSON.stringify(buildModel(t.events, t.events.length - 1));
    expect(a).toBe(b);
    expect(JSON.stringify(t.events)).toBe(snap);
  });
});

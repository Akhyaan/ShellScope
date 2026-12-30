import { describe, expect, it } from "vitest";
import { Shell } from "../../src/engine/shell";
import { chaptersOf, eventChanges, fsChanges, narrate } from "../../src/ui/explain";
import { mk } from "../engine/helpers";

const trace = (sh: Shell, line: string) => sh.run(line);
const changes = (sh: Shell, line: string) => {
  const t = trace(sh, line);
  return fsChanges(t.result.events, t.result.events.length - 1);
};

describe("fsChanges (derived only from recorded successful operations)", () => {
  it("created, then written is just created", () => {
    expect(changes(mk(), "echo x > a.txt").map((c) => [c.path, c.kind])).toEqual([["/home/student/a.txt", "created"]]);
  });
  it("overwriting an existing file is 'modified'", () => {
    const sh = mk();
    expect(changes(sh, "echo x > notes.txt").map((c) => c.kind)).toEqual(["modified"]);
  });
  it("append is 'modified'", () => {
    const sh = mk();
    expect(changes(sh, "echo x >> notes.txt").map((c) => c.kind)).toEqual(["modified"]);
  });
  it("mkdir, mv, chmod, touch, rm, rmdir", () => {
    const sh = mk();
    expect(changes(sh, "mkdir d")[0]).toMatchObject({ kind: "made-dir", path: "/home/student/d" });
    expect(changes(sh, "mv notes.txt d/n.txt")[0]).toMatchObject({ kind: "moved", path: "/home/student/d/n.txt", detail: "/home/student/notes.txt" });
    expect(changes(sh, "chmod 600 d/n.txt")[0]).toMatchObject({ kind: "mode", detail: "644 → 600" });
    expect(changes(sh, "touch d/n.txt")[0].kind).toBe("touched");
    expect(changes(sh, "rm d/n.txt")[0].kind).toBe("removed");
    expect(changes(sh, "rmdir d")[0].kind).toBe("removed");
  });
  it("failed operations produce no change", () => {
    const sh = mk();
    expect(changes(sh, "rm nope.txt")).toEqual([]);
    expect(changes(sh, "mkdir /etc/x")).toEqual([]);
    expect(changes(sh, "cat notes.txt")).toEqual([]);
  });
  it("respects the playhead", () => {
    const t = trace(mk(), "echo x > a.txt");
    expect(fsChanges(t.result.events, -1)).toEqual([]);
    expect(fsChanges(t.result.events, t.result.events.length - 1).length).toBe(1);
  });
});

describe("narrate", () => {
  it("pipeline", () => {
    const s = narrate(trace(mk(), "echo a b | wc -w"));
    expect(s.ok).toBe(true);
    expect(s.points.join(" ")).toMatch(/2 simulated processes ran, connected by pipe#\d+/);
  });
  it("built-in runs inside the shell", () => {
    expect(narrate(trace(mk(), "pwd")).points.join(" ")).toMatch(/built-in/);
  });
  it("read-only commands say nothing changed", () => {
    expect(narrate(trace(mk(), "cat notes.txt")).points.join(" ")).toMatch(/only read from the filesystem; nothing was changed/);
  });
  it("failure names the first failing operation", () => {
    const s = narrate(trace(mk(), "cat nope.txt"));
    expect(s.ok).toBe(false);
    expect(s.headline).toMatch(/failed \(exit status 1\)/);
    expect(s.points.join(" ")).toMatch(/First failure: /);
  });
  it("syntax errors", () => {
    const s = narrate(trace(mk(), "echo 'x"));
    expect(s.ok).toBe(false);
    expect(s.headline).toMatch(/Nothing ran/);
  });
  it("SIGPIPE is reported when it really happened", () => {
    const t = trace(mk(), "cat large.txt | head -n 1");
    const sig = t.result.events.some((e) => e.operation === "PROC_SIGNAL");
    expect(narrate(t).points.join(" ").includes("ended by")).toBe(sig);
  });
});

describe("chaptersOf and eventChanges", () => {
  it("chapters preserve order and cover every event exactly once", () => {
    const t = trace(mk(), "echo hi | cat > o.txt");
    const ch = chaptersOf(t.result.events);
    expect(ch.flatMap((c) => c.indices)).toEqual(t.result.events.map((_, i) => i));
    expect(ch[0].title).toBe("Reading your command");
  });
  it("event changes name fd, pipe and process effects", () => {
    const t = trace(mk(), "echo a | cat");
    const all = t.result.events.flatMap((e, i) => eventChanges(e, i));
    expect(all.some((c) => c.kind === "pipe")).toBe(true);
    expect(all.some((c) => c.kind === "proc" && /created/.test(c.text))).toBe(true);
    expect(all.some((c) => c.kind === "fd")).toBe(true);
  });
  it("failed events yield no change chips", () => {
    const t = trace(mk(), "rm nope.txt");
    for (const [i, e] of t.result.events.entries()) if (e.status === "error") expect(eventChanges(e, i)).toEqual([]);
  });
});

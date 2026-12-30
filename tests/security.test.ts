import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Shell } from "../src/engine/shell";

const walk = (d: string): string[] =>
  readdirSync(d).flatMap((n) => {
    const p = join(d, n);
    return statSync(p).isDirectory() ? walk(p) : /\.(ts|tsx)$/.test(n) ? [p] : [];
  });
const files = walk("src");
const src = files.map((f) => [f, readFileSync(f, "utf8")] as const);

describe("source safety scan", () => {
  it("finds source files", () => expect(files.length).toBeGreaterThan(30));
  for (const [name, re] of [
    ["eval", /\beval\s*\(/],
    ["new Function", /new\s+Function\s*\(/],
    ["Function()", /\bFunction\s*\(\s*["'`]/],
    ["dangerouslySetInnerHTML", /dangerouslySetInnerHTML/],
    ["innerHTML assignment", /\.(inner|outer)HTML\s*=/],
    ["document.write", /document\.write/],
    ["string timers", /set(Timeout|Interval)\s*\(\s*["'`]/],
    ["child_process", /child_process/],
    ["dynamic import of data", /import\s*\(\s*[^"'`\s)]/],
  ] as const) {
    it(`no ${name}`, () => {
      const hits = src.filter(([, t]) => re.test(t)).map(([f]) => f);
      expect(hits).toEqual([]);
    });
  }
  it("engine never touches the host (no node:fs, fetch, XMLHttpRequest, WebSocket, process.env)", () => {
    for (const [f, t] of src.filter(([f]) => f.includes("engine") || f.includes("data"))) {
      expect(/from\s+["']node:|require\(|\bfetch\s*\(|XMLHttpRequest|WebSocket|process\.env/.test(t), f).toBe(false);
    }
  });
  it("user input never reaches the RegExp constructor", () => {
    for (const [f, t] of src.filter(([f]) => f.includes("engine"))) expect(/new\s+RegExp\s*\(/.test(t), f).toBe(false);
  });
});

describe("hostile input is inert", () => {
  const sh = new Shell();
  it("shell metacharacters and markup are treated as data", () => {
    const t = sh.run(`echo '<img src=x onerror=alert(1)>' '$(rm -rf /)' '\`id\`' > evil.txt`);
    expect(t.result.exitCode).toBe(0);
    expect(sh.run("cat evil.txt").result.stdout).toBe("<img src=x onerror=alert(1)> $(rm -rf /) `id`\n");
    expect(sh.run("ls").result.stdout).toContain("evil.txt");
  });
  it("unknown / host commands are not executed", () => {
    for (const c of ["curl http://example.com", "bash -c id", "sh", "python3 -c 1", "node -e 1", "sudo ls", "rm -rf /"]) {
      const r = sh.run(c).result;
      expect(r.exitCode, c).not.toBe(0);
    }
    expect(sh.run("ls /home").result.exitCode).toBe(0);
  });
  it("prototype-pollution style names do not break anything", () => {
    for (const n of ["constructor", "toString", "hasOwnProperty", "__proto__"]) {
      sh.run(`touch ${n}`);
      sh.run(`rm -f ${n}`);
    }
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(sh.run("pwd").result.exitCode).toBe(0);
  });
  it("env var names like constructor are safe", () => {
    sh.run("constructor=1; toString=2");
    expect(sh.run("echo $constructor $toString").result.stdout).toBe("1 2\n");
  });
  it("huge, binary-ish and control-character input is handled without throwing", () => {
    for (const l of ["echo " + "a".repeat(5000), "echo \u0000\u0001\u001b[31m", "‮ echo", "echo '" + "x".repeat(300), "|||", ">", "echo > > x", "\n\n"]) {
      expect(() => sh.run(l), l.slice(0, 20)).not.toThrow();
    }
  });
});

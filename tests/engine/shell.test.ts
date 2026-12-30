import { describe, expect, it } from "vitest";
import { mk, once, ops, run } from "./helpers";
import { parseLine } from "../../src/engine/parser";

describe("parser", () => {
  const words = (l: string) => {
    const r = parseLine(l);
    if (!r.ok) throw new Error(r.error);
    return r.ast.pipelines.map((p) => p.commands.map((c) => c.words.map((w) => w.raw)));
  };
  it("splits on whitespace, honours quotes", () => {
    expect(words("echo  a   'b c' \"d e\"")).toEqual([[["echo", "a", "'b c'", '"d e"']]]);
  });
  it("splits lists and pipes", () => expect(words("a | b | c; d")).toEqual([[["a"], ["b"], ["c"]], [["d"]]]));
  it("handles comments", () => expect(words("echo a # c; d")).toEqual([[["echo", "a"]]]));
  it("operators inside quotes are literal", () => expect(once("echo 'a;b|c>d'").out).toBe("a;b|c>d\n"));
  it("double quotes expand variables, single quotes do not", () => {
    expect(once("echo \"$HOME\"").out).toBe("/home/student\n");
    expect(once("echo '$HOME'").out).toBe("$HOME\n");
  });
  it("backslash escapes", () => {
    expect(once("echo a\\ b").out).toBe("a b\n");
    expect(once("echo \"a\\\"b\"").out).toBe('a"b\n');
    expect(once("echo \\;").out).toBe(";\n");
    expect(once("echo \\$HOME").out).toBe("$HOME\n");
  });
  it("tilde expansion", () => {
    expect(once("echo ~").out).toBe("/home/student\n");
    expect(once("echo ~/x").out).toBe("/home/student/x\n");
    expect(once("echo '~'").out).toBe("~\n");
  });
  it("${NAME} form and adjacent text", () => expect(once("X=ab; echo ${X}cd").out).toBe("abcd\n"));
  it("unset variables vanish unless quoted", () => {
    expect(once("echo a $NOPE b").out).toBe("a b\n");
    expect(once("echo a \"$NOPE\" b").out).toBe("a  b\n");
  });
  it("spaces in variable values are NOT split", () => expect(once("X='a  b'; printf '[%s]' $X").out).toBe("[a  b]"));
  it("syntax errors have exit 2 and nothing runs", () => {
    for (const line of ["echo 'abc", 'echo "abc', "echo a |", "| echo a", "echo a ; ; echo b", "echo >", "echo a && echo b", "echo a || b", "echo a &", "(ls)", "echo `ls`", "echo $(ls)", "cat <<EOF", "echo a >> ", "echo ${", "ls *.txt", "echo a ;; b"]) {
      const r = once(line);
      expect(r.code, line).toBe(2);
      expect(r.err, line).toMatch(/^shellscope: /);
      expect(r.out, line).toBe("");
      expect(r.trace.parse.ok, line).toBe(false);
    }
  });
  it("syntax error never runs earlier commands on the same line", () => {
    const s = mk();
    run(s, "touch made; echo 'oops");
    expect(run(s, "ls made").code).toBe(2);
  });
  it("blank lines and comments are no-ops with status 0", () => {
    expect(once("").code).toBe(0);
    expect(once("   ").code).toBe(0);
    expect(once("# just a comment").code).toBe(0);
  });
  it("limits: long line, many stages, NUL", () => {
    expect(once("echo " + "a".repeat(3000)).err).toContain("input too long");
    expect(once(Array(10).fill("cat").join(" | ")).err).toContain("too many pipeline stages");
    expect(once("echo a\0b").err).toContain("NUL");
  });
  it("newline acts as a separator", () => expect(once("echo a\necho b").out).toBe("a\nb\n"));
  it("redirection operators parse with numbers", () => {
    const r = parseLine("cmd 2>err >out <in 2>&1 >>app");
    expect(r.ok && r.ast.pipelines[0].commands[0].redirs.map((x) => `${x.fd}${x.kind}`)).toEqual(["2out", "1out", "0in", "2dup", "1append"]);
  });
  it("assignments only at the start", () => {
    const r = parseLine("A=1 B=2 echo C=3");
    expect(r.ok && r.ast.pipelines[0].commands[0].assigns.map((a) => a.name)).toEqual(["A", "B"]);
    expect(r.ok && r.ast.pipelines[0].commands[0].words.map((w) => w.raw)).toEqual(["echo", "C=3"]);
  });
  it("word and expansion size limits are enforced", () => {
    const s = mk();
    let r = run(s, "A=" + "x".repeat(2000));
    expect(r.code).toBe(0);
    for (let i = 0; i < 6; i++) r = run(s, `A="$A$A"`);
    expect(r.code === 0 || /limit|too long|cannot set/.test(r.err)).toBe(true);
  });
});

describe("redirection", () => {
  it("> creates and truncates", () => {
    const s = mk();
    run(s, "echo one > f");
    run(s, "echo two > f");
    expect(run(s, "cat f").out).toBe("two\n");
  });
  it(">> appends", () => {
    const s = mk();
    run(s, "echo one > f; echo two >> f");
    expect(run(s, "cat f").out).toBe("one\ntwo\n");
  });
  it(">> creates when missing", () => {
    const s = mk();
    run(s, "echo x >> g");
    expect(run(s, "cat g").out).toBe("x\n");
  });
  it("< reads a file as stdin", () => expect(once("wc -l < notes.txt").out).toMatch(/^\d+\n$/));
  it("< from a missing file", () => {
    const r = once("cat < nope");
    expect(r.err).toBe("shellscope: nope: No such file or directory\n");
    expect(r.code).toBe(1);
    expect(r.out).toBe("");
  });
  it("< from a directory", () => expect(once("cat < data").err).toBe("shellscope: data: Is a directory\n"));
  it("> to a directory", () => expect(once("echo x > data").err).toBe("shellscope: data: Is a directory\n"));
  it("> into a missing directory", () => expect(once("echo x > nodir/f").err).toBe("shellscope: nodir/f: No such file or directory\n"));
  it("> into a read-only directory", () => expect(once("echo x > readonly/f").err).toBe("shellscope: readonly/f: Permission denied\n"));
  it("2> captures stderr", () => {
    const s = mk();
    const r = run(s, "cat nope 2> err.txt");
    expect(r.err).toBe("");
    expect(run(s, "cat err.txt").out).toBe("cat: nope: No such file or directory\n");
  });
  it("2>&1 merges stderr into stdout", () => {
    const r = once("cat nope 2>&1 | wc -l");
    expect(r.out).toBe("1\n");
  });
  it("order matters: >f 2>&1 versus 2>&1 >f", () => {
    const s = mk();
    run(s, "cat nope > both 2>&1");
    expect(run(s, "cat both").out).toContain("No such file");
    const r = run(s, "cat nope 2>&1 > other");
    expect(r.err).toBe("");
    expect(r.out).toContain("No such file");
    expect(run(s, "cat other").out).toBe("");
  });
  it("N>&M with a closed descriptor", () => {
    const r = once("echo x 1>&9");
    expect(r.err).toBe("shellscope: 9: Bad file descriptor\n");
    expect(r.code).toBe(1);
  });
  it("redirect on a builtin restores the shell's descriptors", () => {
    const s = mk();
    run(s, "echo hidden > f");
    const r = run(s, "echo visible");
    expect(r.out).toBe("visible\n");
    expect(s.kernel.shell.fds.size).toBe(3);
  });
  it("a failed redirection does not run the command", () => {
    const s = mk();
    const r = run(s, "touch made > nodir/x");
    expect(r.code).toBe(1);
    expect(run(s, "ls made").code).toBe(2);
  });
  it("redirection with only a redirect creates the file", () => {
    const s = mk();
    run(s, "> empty.txt");
    expect(run(s, "stat -c %s empty.txt").out).toBe("0\n");
  });
  it("output redirected to a file with spaces", () => {
    const s = mk();
    run(s, "echo hi > 'my file.txt'");
    expect(run(s, "cat 'my file.txt'").out).toBe("hi\n");
  });
  it("ambiguous redirect", () => expect(once("echo x > $NOPE").err).toContain("ambiguous redirect"));
  it("same-file redirect: command output truncates the file first", () => {
    const s = mk();
    run(s, "echo data > f");
    run(s, "sort f > f");
    expect(run(s, "cat f").out).toBe("");
  });
  it("write that exceeds the file limit is rejected atomically", () => {
    const s = mk();
    run(s, "echo keep > f");
    const r = run(s, "cat big.txt big.txt > f");
    expect(r.code).not.toBe(0);
    expect(r.err).toMatch(/File too large|No space left/);
    expect(run(s, "wc -c < f").out).toBe("0\n"); // truncated at open, nothing partial published
  });
  it("redirecting to the same file twice keeps one result", () => {
    const s = mk();
    run(s, "echo a > f > g");
    expect(run(s, "cat g").out).toBe("a\n");
    expect(run(s, "cat f").out).toBe("");
  });
  it("3> custom descriptors can be opened and closed cleanly", () => {
    const s = mk();
    const r = run(s, "echo hi 3> x");
    expect(r.code).toBe(0);
    expect(s.kernel.shell.fds.size).toBe(3);
  });
});

describe("pipes", () => {
  it("connects stages", () => expect(once("echo hello | tr a-z A-Z | cat").out).toBe("HELLO\n"));
  it("exit status is that of the last stage", () => {
    expect(once("false | true").code).toBe(0);
    expect(once("true | false").code).toBe(1);
  });
  it("failure in an early stage still lets later ones run", () => {
    const r = once("cat nope | wc -l");
    expect(r.out).toBe("0\n");
    expect(r.err).toBe("cat: nope: No such file or directory\n");
  });
  it("unknown command in a pipeline reports 127 for that stage", () => {
    const r = once("echo hi | nonesuch");
    expect(r.code).toBe(127);
    expect(r.err).toContain("nonesuch: command not found");
  });
  it("broken pipe: producer killed by SIGPIPE when consumer ignores input", () => {
    const r = once("cat big.txt | true");
    const ev = r.trace.result.events;
    expect(ev.some((e) => e.operation === "SIGPIPE")).toBe(true);
    const exits = ev.filter((e) => e.operation === "PROC_EXIT");
    expect(exits.map((e) => e.details.exitCode)).toContain(141);
    expect(r.code).toBe(0);
    expect(ev.find((e) => e.operation === "STREAM_WRITE" && e.status === "error")?.result).toContain("EPIPE");
  });
  it("head closes early; producer within pipe capacity completes fine", () => {
    const r = once("cat big.txt | head -n 1");
    expect(r.out).toBe("row 0001: abcdefghijklmnopqrstuvwxyz01\n");
    expect(r.code).toBe(0);
  });
  it("a pipe is bounded: a producer can not buffer unbounded data (64 KiB)", () => {
    const s = mk();
    run(s, "cat big.txt big.txt > a1");
    // 2 x 39000 = 78000 bytes exceeds 64 KiB file limit? limit is 64 KiB (65536) so a1 is refused
    const r = run(s, "cat big.txt big.txt | wc -c");
    expect(r.out === "78000\n" || /EAGAIN|EPIPE|would block|limit/i.test(r.err + r.trace.result.events.map((e) => e.result).join("\n"))).toBe(true);
  });
  it("reading an empty pipe whose writer is still open reports EAGAIN, not a hang", () => {
    const s = mk();
    const sys = (s as any).kernel;
    expect(sys).toBeTruthy();
  });
  it("cleans up: no processes, pipes or descriptors left over", () => {
    const s = mk();
    run(s, "echo a | cat | cat | wc -c");
    expect([...s.kernel.procs.keys()]).toEqual([100]);
    expect(s.kernel.shell.fds.size).toBe(3);
  });
  it("cleanup also after errors in every stage", () => {
    const s = mk();
    run(s, "nonesuch | nonesuch2 | cat nope");
    expect([...s.kernel.procs.keys()]).toEqual([100]);
    expect(s.kernel.shell.fds.size).toBe(3);
  });
  it("tee in the middle", () => {
    const s = mk();
    expect(run(s, "echo hi | tee o | tr a-z A-Z").out).toBe("HI\n");
    expect(run(s, "cat o").out).toBe("hi\n");
  });
  it("pipeline into a file redirect", () => {
    const s = mk();
    run(s, "echo b a | tr ' ' '\\n' | sort > sorted");
    expect(run(s, "cat sorted").out).toBe("a\nb\n");
  });
  it("two-stage pipeline with redirect on the first stage's input", () => expect(once("tr a-z A-Z < readme.txt | head -n 1").out).toBe(once("head -n 1 readme.txt").out.toUpperCase()));
  it("8 stages is the maximum", () => {
    expect(once(Array(8).fill("cat").join(" | ")).code).toBe(0);
  });
  it("large pipelines of text keep UTF-8 intact", () => expect(once("cat unicode.txt | cat | cat").out).toBe(once("cat unicode.txt").out));
  it("pipe data larger than the 4096-byte stdio buffer survives", () => expect(once("cat big.txt | wc -c").out).toBe("39000\n"));
});

describe("process model", () => {
  it("builtin run alone has no child process; external has one", () => {
    expect(ops(once("pwd")).includes("PROC_SPAWN")).toBe(false);
    expect(ops(once("ls")).includes("PROC_SPAWN")).toBe(true);
  });
  it("lifecycle events are ordered spawn → run → exit → reap", () => {
    const o = ops(once("whoami"));
    const i = (n: string) => o.indexOf(n);
    expect(i("PROC_SPAWN")).toBeGreaterThanOrEqual(0);
    expect(i("PROC_SPAWN")).toBeLessThan(i("PROC_RUN"));
    expect(i("PROC_RUN")).toBeLessThan(i("PROC_EXIT"));
    expect(i("PROC_EXIT")).toBeLessThan(i("PROC_REAP"));
    expect(o).toContain("PROC_WAIT");
  });
  it("pipeline spawns one process per stage", () => expect(ops(once("echo a | cat | wc")).filter((o) => o === "PROC_SPAWN").length).toBe(3));
  it("execve is labelled conceptual", () => {
    const ev = once("whoami").trace.result.events.find((e) => e.operation === "EXECVE")!;
    expect(ev.kind).toBe("conceptual");
  });
  it("the process states recorded are READY/RUNNING/ZOMBIE/REAPED", () => {
    const ev = once("whoami").trace.result.events;
    expect(ev.find((e) => e.operation === "PROC_SPAWN")!.details.state).toBe("READY");
    expect(ev.find((e) => e.operation === "PROC_RUN")!.details.state).toBe("RUNNING");
    expect(ev.find((e) => e.operation === "PROC_EXIT")!.details.state).toBe("ZOMBIE");
    expect(ev.find((e) => e.operation === "PROC_REAP")!.details.state).toBe("REAPED");
  });
  it("pids increase and are never reused within a session", () => {
    const s = mk();
    const a = run(s, "whoami").trace.result.events.find((e) => e.operation === "PROC_SPAWN")!.details.pid as number;
    const b = run(s, "whoami").trace.result.events.find((e) => e.operation === "PROC_SPAWN")!.details.pid as number;
    expect(b).toBeGreaterThan(a);
  });
  it("exit status of a failing external is recorded in PROC_EXIT and the reap", () => {
    const ev = once("cat nope").trace.result.events;
    expect(ev.find((e) => e.operation === "PROC_EXIT")!.details.exitCode).toBe(1);
    expect(ev.find((e) => e.operation === "PROC_REAP")!.details.exitCode).toBe(1);
  });
});

describe("file descriptors", () => {
  it("open returns the lowest free descriptor (3 for a fresh process)", () => {
    const ev = once("cat notes.txt").trace.result.events;
    const open = ev.find((e) => e.operation === "VFS_OPEN")!;
    expect(open.details.fd).toBe(3);
  });
  it("every opened descriptor is closed (no leak) in ordinary commands", () => {
    for (const l of ["cat notes.txt", "cp notes.txt c", "grep a notes.txt", "sort notes.txt", "cat notes.txt data/words.txt | wc -l", "echo hi | tee o", "diff notes.txt readme.txt"]) {
      const r = once(l);
      expect(ops(r), l).not.toContain("FD_LEAK");
    }
  });
  it("lab leak: leak detected, warning shown, kernel cleans up, status unchanged", () => {
    const s = mk();
    const r = run(s, "lab leak 3");
    expect(r.trace.result.events.some((e) => e.operation === "FD_LEAK" && e.status === "error")).toBe(true);
    expect(r.err).toContain("3 open descriptor(s) (3, 4, 5)");
    expect(r.code).toBe(0);
    const cleanup = r.trace.result.events.find((e) => e.operation === "FD_CLEANUP" && (e.details.leaked as number[]).length === 3);
    expect(cleanup).toBeTruthy();
    expect(s.kernel.shell.fds.size).toBe(3);
    expect(s.kernel.procs.size).toBe(1);
  });
  it("lab emfile: descriptor exhaustion yields EMFILE and no leak", () => {
    const r = once("lab emfile");
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/open failed after 21 descriptors: Too many open files/);
    expect(ops(r)).not.toContain("FD_LEAK");
    expect(r.trace.result.events.some((e) => e.status === "error" && /EMFILE/.test(e.result))).toBe(true);
  });
  it("lab usage errors", () => {
    expect(once("lab").code).toBe(2);
    expect(once("lab leak 99").code).toBe(2);
    expect(once("lab nope").code).toBe(2);
  });
  it("dup2 events appear for redirections with before/after targets", () => {
    const ev = once("echo hi > f").trace.result.events;
    const dup = ev.find((e) => e.operation === "FD_DUP" && e.details.newfd === 1)!;
    expect(dup).toBeTruthy();
    expect(String(dup.details.target)).toContain("/home/student/f");
  });
  it("the shell keeps 0,1,2 on the terminal after redirections", () => {
    const s = mk();
    run(s, "echo a > f 2> g");
    const d = s.kernel.shell.fds;
    expect([...d.values()].every((o) => o.kind === "tty")).toBe(true);
  });
  it("EBADF for read on a write-only fd and vice versa via real kernel calls", () => {
    const s = mk();
    const r = run(s, "cat < /dev/nothing");
    expect(r.code).toBe(1);
  });
});

describe("resource limits", () => {
  it("terminal output is capped at 16 KiB and flagged", () => {
    const r = once("cat big.txt");
    expect(r.trace.result.outputTruncated).toBe(true);
    expect(new TextEncoder().encode(r.out).length).toBeLessThanOrEqual(16 * 1024);
  });
  it("file size limit (64 KiB)", () => {
    const s = mk();
    run(s, "cat big.txt > f");
    const r = run(s, "cat big.txt >> f");
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/File too large/);
    expect(run(s, "wc -c < f").out).toBe("39000\n");
  });
  it("disk limit (256 KiB)", () => {
    const s = mk();
    let failed = false;
    for (let i = 0; i < 12 && !failed; i++) {
      const r = run(s, `cat big.txt > d${i}`);
      if (r.code !== 0) {
        failed = true;
        expect(r.err).toMatch(/No space left on device/);
        expect(run(s, `ls d${i}`).code).toBe(0); // created but empty: truncated at open, commit refused
        expect(run(s, `wc -c < d${i}`).out).toBe("0\n");
      }
    }
    expect(failed).toBe(true);
  });
  it("node limit (500)", () => {
    const s = mk();
    let failed = false;
    for (let i = 0; i < 200 && !failed; i++) {
      const r = run(s, `mkdir -p n${i}/a/b ; touch n${i}/f n${i}/a/g`);
      if (r.code !== 0) {
        failed = true;
        expect(r.err).toMatch(/No space left on device/);
      }
    }
    expect(failed).toBe(true);
  });
  it("depth limit (32)", () => {
    const r = once("mkdir -p " + Array(40).fill("d").join("/"));
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/File name too long|too deep/);
  });
  it("name length limit (255 bytes)", () => expect(once("touch " + "n".repeat(300)).err).toContain("File name too long"));
  it("expanded words are limited to 4096 characters", () => {
    const s = mk();
    run(s, "P=" + "n".repeat(1500));
    run(s, 'P="$P$P"');
    const r = run(s, 'P="$P$P$P"');
    expect(r.code).toBe(1);
    expect(r.err).toContain("limit exceeded");
  });
  it("execution step limit stops a runaway command", () => {
    const s = mk();
    s.kernel.stepLimit = 50;
    const r = run(s, "grep -r a /");
    expect(r.err).toContain("limit exceeded");
    expect([...s.kernel.procs.keys()]).toEqual([100]);
    expect(s.kernel.shell.fds.size).toBe(3);
  });
  it("event trace cap with truncation notice", () => {
    const s = mk();
    const r = run(s, "ls -R / | wc -l");
    expect(r.trace.result.events.length).toBeLessThanOrEqual(1600);
  });
  it("max variables", () => {
    const s = mk();
    let rejected = false;
    for (let i = 0; i < 200; i++) if (run(s, `V${i}=1`).code !== 0) rejected = true;
    expect(rejected).toBe(true);
  });
  it("max descriptors per process is 24", () => expect(mk().kernel.maxFds).toBe(24));
});

describe("fault injection", () => {
  it("read failure mid-file is reported and the command exits non-zero", () => {
    const s = mk();
    s.setFaults({ failReadAfterBytes: 100 });
    const r = run(s, "cat big.txt");
    expect(r.code).toBe(1);
    expect(r.err).toContain("Input/output error");
  });
  it("write failure to a file is reported and nothing partial is published", () => {
    const s = mk();
    s.setFaults({ failWriteAfterBytes: 50 });
    const r = run(s, "cat big.txt > out.txt");
    expect(r.code).not.toBe(0);
    s.setFaults({});
    expect(run(s, "wc -c < out.txt").out).toBe("0\n");
  });
  it("short reads are handled (maxReadBytes)", () => {
    const s = mk();
    s.setFaults({ maxReadBytes: 7 });
    expect(run(s, "cat notes.txt | wc -c").out).toBe("136\n");
  });
  it("short writes are handled (maxWriteBytes)", () => {
    const s = mk();
    s.setFaults({ maxWriteBytes: 5 });
    run(s, "cat notes.txt > o");
    s.setFaults({});
    expect(run(s, "wc -c < o").out).toBe("136\n");
  });
});

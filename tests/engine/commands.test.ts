import { describe, expect, it } from "vitest";
import { mk, once, run } from "./helpers";

const sh = () => mk();
function seq(lines: string[]) {
  const s = sh();
  return lines.map((l) => run(s, l));
}

describe("pwd / cd", () => {
  it("pwd prints home", () => expect(once("pwd").out).toBe("/home/student\n"));
  it("cd changes directory and pwd follows", () => {
    const [a, b] = seq(["cd projects/src", "pwd"]);
    expect(a.code).toBe(0);
    expect(b.out).toBe("/home/student/projects/src\n");
  });
  it("cd .. and cd - and bare cd", () => {
    const r = seq(["cd projects", "cd ..", "pwd", "cd -", "cd", "pwd"]);
    expect(r[2].out).toBe("/home/student\n");
    expect(r[3].out).toBe("/home/student/projects\n");
    expect(r[5].out).toBe("/home/student\n");
  });
  it("cd to missing dir fails with 1 and keeps cwd", () => {
    const r = seq(["cd nope", "pwd"]);
    expect(r[0].err).toBe("cd: nope: No such file or directory\n");
    expect(r[0].code).toBe(1);
    expect(r[1].out).toBe("/home/student\n");
  });
  it("cd to a file reports Not a directory", () => expect(once("cd notes.txt").err).toBe("cd: notes.txt: Not a directory\n"));
  it("cd into a directory without x permission is denied", () => {
    const r = seq(["chmod 000 empty", "cd empty"]);
    expect(r[1].err).toContain("Permission denied");
  });
  it("cd with too many arguments", () => expect(once("cd a b").code).toBe(2));
  it("cd in a pipeline does not change the shell", () => {
    const r = seq(["cd projects | cat", "pwd"]);
    expect(r[1].out).toBe("/home/student\n");
  });
  it("cd - without OLDPWD", () => expect(once("cd -").err).toBe("cd: OLDPWD not set\n"));
  it("cd .. at root stays at root", () => {
    const r = seq(["cd /", "cd ..", "pwd"]);
    expect(r[2].out).toBe("/\n");
  });
});

describe("ls", () => {
  it("lists non-hidden entries sorted", () => {
    const r = once("ls -1 data");
    expect(r.out).toBe("numbers.txt\nscores.csv\nwords.txt\n");
  });
  it("-a shows hidden and dot entries", () => {
    const r = once("ls -1a");
    expect(r.out.split("\n").slice(0, 3)).toEqual([".", "..", ".profile"]);
  });
  it("-A omits . and ..", () => expect(once("ls -1A").out.startsWith(".profile\n")).toBe(true));
  it("-l shows permissions owner size and name", () => {
    const r = once("ls -l notes.txt");
    expect(r.out).toMatch(/^-rw-r--r-- 1 student student +136 \d{4}-\d\d-\d\d \d\d:\d\d notes\.txt\n$/);
  });
  it("-lh uses human sizes", () => expect(once("ls -lh big.txt").out).toMatch(/ 39K /));
  it("-d lists the directory itself", () => expect(once("ls -d projects").out).toBe("projects\n"));
  it("-R recurses with headers", () => {
    const r = once("ls -1R projects");
    expect(r.out).toContain("projects:\n");
    expect(r.out).toContain("projects/src:\nmain.c\nutil.c\n");
  });
  it("-F marks directories and executables", () => {
    const r = once("ls -1F");
    expect(r.out).toContain("projects/\n");
    expect(r.out).toContain("script.sh*\n");
  });
  it("-S sorts by size and -r reverses", () => {
    const r = once("ls -1S");
    expect(r.out.split("\n")[0]).toBe("big.txt");
    expect(once("ls -1Sr").out.split("\n")[0]).not.toBe("big.txt");
  });
  it("-t sorts newest first", () => {
    const r = seq(["touch new.txt", "ls -1t"]);
    expect(r[1].out.split("\n")[0]).toBe("new.txt");
  });
  it("missing operand gives status 2", () => {
    const r = once("ls nope");
    expect(r.code).toBe(2);
    expect(r.err).toBe("ls: cannot access 'nope': No such file or directory\n");
  });
  it("multiple operands print headers and files first", () => {
    const r = once("ls -1 notes.txt data");
    expect(r.out).toBe("notes.txt\n\ndata:\nnumbers.txt\nscores.csv\nwords.txt\n");
  });
  it("unreadable directory is reported", () => {
    const r = seq(["chmod 000 empty", "ls empty"]);
    expect(r[1].err).toBe("ls: cannot open directory 'empty': Permission denied\n");
    expect(r[1].code).toBe(2);
  });
  it("invalid option", () => {
    const r = once("ls -z");
    expect(r.code).toBe(2);
    expect(r.err).toContain("invalid option -- 'z'");
  });
  it("output to a tty is columnar, to a pipe one per line", () => {
    expect(once("ls data").out).toBe("numbers.txt  scores.csv  words.txt\n");
    expect(once("ls data | cat").out).toBe("numbers.txt\nscores.csv\nwords.txt\n");
  });
  it("handles spaces in names", () => expect(once("ls -1 documents").out).toContain("my notes.txt\n"));
});

describe("cat", () => {
  it("prints a file", () => expect(once("cat readme.txt").out).toContain("ShellScope"));
  it("-n numbers lines", () => expect(once("cat -n data/words.txt").out.split("\n")[0]).toMatch(/^ +1\t/));
  it("-E shows line ends", () => expect(once("cat -E data/words.txt").out.split("\n")[0].endsWith("$")).toBe(true));
  it("missing file", () => {
    const r = once("cat nope.txt");
    expect(r.code).toBe(1);
    expect(r.err).toBe("cat: nope.txt: No such file or directory\n");
  });
  it("directory", () => expect(once("cat projects").err).toBe("cat: projects: Is a directory\n"));
  it("permission denied", () => expect(once("cat secret.txt").err).toBe("cat: secret.txt: Permission denied\n"));
  it("continues after a failure and reports status 1", () => {
    const r = once("cat nope.txt notes.txt");
    expect(r.out).toContain("OS lab notes");
    expect(r.code).toBe(1);
  });
  it("reads a file with spaces in its name", () => expect(once("cat 'documents/my notes.txt'").code).toBe(0));
  it("reads standard input from a pipe", () => expect(once("echo hi | cat").out).toBe("hi\n"));
  it("- means stdin", () => expect(once("echo hi | cat -").out).toBe("hi\n"));
  it("unicode content round-trips", () => expect(once("cat unicode.txt").out).toContain("héllo"));
  it("refuses input file == output file", () => {
    const r = once("cat notes.txt > notes.txt");
    expect(r.err).toContain("input file is output file");
    expect(r.code).toBe(1);
  });
});

describe("mkdir / rmdir / touch", () => {
  it("mkdir creates, ls shows it", () => {
    const r = seq(["mkdir work", "ls -d work"]);
    expect(r[0].code).toBe(0);
    expect(r[1].out).toBe("work\n");
  });
  it("mkdir existing", () => expect(once("mkdir data").err).toBe("mkdir: cannot create directory 'data': File exists\n"));
  it("mkdir missing parent", () => expect(once("mkdir a/b").err).toBe("mkdir: cannot create directory 'a/b': No such file or directory\n"));
  it("mkdir -p makes parents and tolerates existing", () => {
    const r = seq(["mkdir -p a/b/c", "mkdir -p a/b/c", "ls -1R a"]);
    expect(r[0].code).toBe(0);
    expect(r[1].code).toBe(0);
    expect(r[2].out).toContain("a/b:\nc\n");
  });
  it("mkdir -m sets the mode regardless of umask", () => {
    const r = seq(["mkdir -m 700 private", "stat -c %a private"]);
    expect(r[1].out).toBe("700\n");
  });
  it("mkdir in a read-only directory is denied", () => expect(once("mkdir readonly/x").err).toContain("Permission denied"));
  it("mkdir -v", () => expect(once("mkdir -v zz").out).toBe("mkdir: created directory 'zz'\n"));
  it("rmdir removes an empty directory", () => expect(seq(["mkdir x", "rmdir x", "ls -d x"])[2].code).toBe(2));
  it("rmdir non-empty", () => expect(once("rmdir data").err).toBe("rmdir: failed to remove 'data': Directory not empty\n"));
  it("rmdir file", () => expect(once("rmdir notes.txt").err).toBe("rmdir: failed to remove 'notes.txt': Not a directory\n"));
  it("rmdir -p removes parents", () => {
    const r = seq(["mkdir -p a/b", "rmdir -p a/b", "ls -d a"]);
    expect(r[2].code).toBe(2);
  });
  it("rmdir refuses the working directory", () => {
    const r = seq(["mkdir w", "cd w", "rmdir ../w"]);
    expect(r[2].err).toContain("busy");
  });
  it("touch creates an empty file", () => {
    const r = seq(["touch t.txt", "stat -c %s t.txt"]);
    expect(r[1].out).toBe("0\n");
  });
  it("touch updates mtime of an existing file", () => {
    const r = seq(["stat -c %Y notes.txt", "touch notes.txt", "stat -c %Y notes.txt"]);
    expect(Number(r[2].out)).toBeGreaterThan(Number(r[0].out));
  });
  it("touch -c does not create", () => expect(seq(["touch -c q", "ls -d q"])[1].code).toBe(2));
  it("touch in a read-only dir", () => expect(once("touch readonly/x").err).toContain("Permission denied"));
  it("touch with no operand", () => expect(once("touch").err).toContain("missing operand"));
});

describe("cp", () => {
  it("copies a file", () => {
    const r = seq(["cp notes.txt copy.txt", "cmp_ok"]);
    expect(r[0].code).toBe(0);
    const s = sh();
    run(s, "cp notes.txt copy.txt");
    expect(run(s, "diff notes.txt copy.txt").code).toBe(0);
  });
  it("copies into a directory", () => {
    const s = sh();
    run(s, "cp notes.txt documents");
    expect(run(s, "ls -1 documents").out).toContain("notes.txt");
  });
  it("copies several files into a directory", () => {
    const s = sh();
    expect(run(s, "cp notes.txt readme.txt empty").code).toBe(0);
    expect(run(s, "ls -1 empty").out).toBe("notes.txt\nreadme.txt\n");
  });
  it("multiple sources need a directory target", () => expect(once("cp notes.txt readme.txt zzz").err).toBe("cp: target 'zzz' is not a directory\n"));
  it("missing source", () => {
    const r = once("cp nope.txt x");
    expect(r.err).toBe("cp: cannot stat 'nope.txt': No such file or directory\n");
    expect(r.code).toBe(1);
  });
  it("same file", () => expect(once("cp notes.txt notes.txt").err).toBe("cp: 'notes.txt' and 'notes.txt' are the same file\n"));
  it("same file via directory target", () => expect(once("cp notes.txt .").err).toBe("cp: 'notes.txt' and './notes.txt' are the same file\n"));
  it("directory without -r", () => expect(once("cp data copy").err).toBe("cp: -r not specified; omitting directory 'data'\n"));
  it("-r copies a tree", () => {
    const s = sh();
    expect(run(s, "cp -r projects backup").code).toBe(0);
    expect(run(s, "ls -1R backup").out).toContain("backup/src:\nmain.c\nutil.c\n");
  });
  it("-r into itself is refused", () => expect(once("cp -r projects projects/sub").err).toContain("into itself"));
  it("-n does not overwrite", () => {
    const s = sh();
    run(s, "cp -n readme.txt notes.txt");
    expect(run(s, "cat notes.txt").out).toContain("OS lab notes");
  });
  it("overwrites an existing file", () => {
    const s = sh();
    run(s, "cp readme.txt notes.txt");
    expect(run(s, "cat notes.txt").out).toBe(run(s, "cat readme.txt").out);
  });
  it("unreadable source", () => {
    const r = once("cp secret.txt s");
    expect(r.err).toBe("cp: cannot open 'secret.txt' for reading: Permission denied\n");
  });
  it("unwritable destination dir", () => expect(once("cp notes.txt readonly/n").err).toContain("Permission denied"));
  it("destination that is a directory for a file source with trailing slash on missing dest", () => expect(once("cp notes.txt nodir/").code).toBe(1));
  it("-v reports", () => expect(once("cp -v notes.txt c").out).toBe("'notes.txt' -> 'c'\n"));
  it("one operand", () => expect(once("cp a").err).toContain("missing destination operand after 'a'"));
  it("copy that exceeds the disk fails and leaves no partial file", () => {
    const s = sh();
    let last = { code: 0, err: "" };
    for (let i = 0; i < 20; i++) {
      const r = run(s, `cp big.txt big${i}.txt`);
      if (r.code !== 0) {
        last = r;
        const missing = run(s, `ls big${i}.txt`);
        expect(missing.code).toBe(2);
        break;
      }
    }
    expect(last.err).toMatch(/No space left on device|File too large/);
  });
  it("preserves unicode and bytes", () => {
    const s = sh();
    run(s, "cp unicode.txt u2.txt");
    expect(run(s, "stat -c %s u2.txt").out).toBe(run(s, "stat -c %s unicode.txt").out);
  });
});

describe("mv", () => {
  it("renames a file", () => {
    const s = sh();
    expect(run(s, "mv notes.txt n2.txt").code).toBe(0);
    expect(run(s, "ls notes.txt").code).toBe(2);
    expect(run(s, "cat n2.txt").out).toContain("OS lab notes");
  });
  it("moves into a directory", () => {
    const s = sh();
    run(s, "mv notes.txt documents");
    expect(run(s, "ls -1 documents").out).toContain("notes.txt");
  });
  it("moves a directory", () => {
    const s = sh();
    expect(run(s, "mv data documents").code).toBe(0);
    expect(run(s, "ls -1 documents/data").code).toBe(0);
  });
  it("same file", () => expect(once("mv notes.txt notes.txt").err).toBe("mv: 'notes.txt' and 'notes.txt' are the same file\n"));
  it("missing source", () => expect(once("mv nope x").err).toBe("mv: cannot stat 'nope': No such file or directory\n"));
  it("directory into itself", () => expect(once("mv projects projects/src").err).toContain("to a subdirectory of itself"));
  it("-n does not overwrite", () => {
    const s = sh();
    run(s, "mv -n readme.txt notes.txt");
    expect(run(s, "cat notes.txt").out).toContain("OS lab notes");
    expect(run(s, "ls readme.txt").code).toBe(0);
  });
  it("cannot move out of a read-only directory", () => expect(once("mv readonly/info.txt .").err).toContain("Permission denied"));
  it("directory over an existing file refused", () => expect(once("mv data notes.txt").err).toBe("mv: cannot overwrite non-directory 'notes.txt' with directory 'data'\n"));
  it("refuses to move the working directory", () => {
    const s = sh();
    run(s, "cd data");
    expect(run(s, "mv ../data ../x").err).toContain("busy");
  });
  it("many sources need a directory", () => expect(once("mv notes.txt readme.txt zzz").err).toBe("mv: target 'zzz' is not a directory\n"));
});

describe("rm", () => {
  it("removes a file", () => {
    const s = sh();
    expect(run(s, "rm notes.txt").code).toBe(0);
    expect(run(s, "cat notes.txt").code).toBe(1);
  });
  it("missing file", () => expect(once("rm nope").err).toBe("rm: cannot remove 'nope': No such file or directory\n"));
  it("-f ignores missing files", () => {
    const r = once("rm -f nope");
    expect(r.code).toBe(0);
    expect(r.err).toBe("");
  });
  it("directory needs -r", () => expect(once("rm data").err).toBe("rm: cannot remove 'data': Is a directory\n"));
  it("-r removes a tree", () => {
    const s = sh();
    expect(run(s, "rm -r projects").code).toBe(0);
    expect(run(s, "ls projects").code).toBe(2);
  });
  it("-d removes an empty directory", () => expect(seq(["rm -d empty", "ls empty"])[1].code).toBe(2));
  it("refuses . and ..", () => {
    expect(once("rm -r .").err).toContain("refusing to remove '.' or '..'");
    expect(once("rm -r ..").err).toContain("refusing to remove '.' or '..'");
  });
  it("refuses /", () => expect(once("rm -rf /").err).toContain("dangerous to operate recursively on '/'"));
  it("read-only directory: cannot remove its file", () => expect(once("rm readonly/info.txt").err).toBe("rm: cannot remove 'readonly/info.txt': Permission denied\n"));
  it("partial recursive failure leaves a valid tree and reports", () => {
    const s = sh();
    const r = run(s, "rm -r readonly");
    expect(r.code).toBe(1);
    expect(run(s, "ls readonly").out).toContain("info.txt");
  });
  it("-v prints removals", () => expect(once("rm -v notes.txt").out).toBe("removed 'notes.txt'\n"));
  it("refuses to remove the working directory", () => {
    const s = sh();
    run(s, "cd empty");
    expect(run(s, "rm -r ../empty").err).toContain("busy");
  });
  it("no operands", () => expect(once("rm").err).toContain("missing operand"));
});

describe("chmod / stat / file", () => {
  it("chmod octal", () => {
    const s = sh();
    run(s, "chmod 600 notes.txt");
    expect(run(s, "ls -l notes.txt").out).toMatch(/^-rw------- /);
  });
  it("chmod symbolic", () => {
    const s = sh();
    run(s, "chmod u+x,g-r notes.txt");
    expect(run(s, "stat -c %A notes.txt").out).toBe("-rwx---r--\n");
  });
  it("chmod a=r", () => expect(seq(["chmod a=r notes.txt", "stat -c %a notes.txt"])[1].out).toBe("444\n"));
  it("chmod invalid mode", () => expect(once("chmod 999 notes.txt").err).toBe("chmod: invalid mode: '999'\n"));
  it("chmod missing file", () => expect(once("chmod 644 nope").err).toBe("chmod: cannot access 'nope': No such file or directory\n"));
  it("chmod on a file not owned is refused", () => expect(once("chmod 777 secret.txt").err).toBe("chmod: changing permissions of 'secret.txt': Operation not permitted\n"));
  it("chmod -R", () => {
    const s = sh();
    run(s, "chmod -R go-w projects");
    expect(run(s, "stat -c %a projects/src/main.c").out).toBe("644\n");
  });
  it("chmod removes read permission and cat then fails", () => {
    const s = sh();
    run(s, "chmod 000 notes.txt");
    expect(run(s, "cat notes.txt").err).toBe("cat: notes.txt: Permission denied\n");
  });
  it("writing to a read-only file via redirect fails", () => {
    const s = sh();
    run(s, "chmod 444 notes.txt");
    const r = run(s, "echo x > notes.txt");
    expect(r.err).toBe("shellscope: notes.txt: Permission denied\n");
    expect(r.code).toBe(1);
    expect(run(s, "cat notes.txt").out).toContain("OS lab notes");
  });
  it("stat default output", () => {
    const r = once("stat notes.txt");
    expect(r.out).toContain("  File: notes.txt");
    expect(r.out).toContain("Size: 136");
    expect(r.out).toContain("Access: (0644/-rw-r--r--)");
  });
  it("stat -c format", () => expect(once("stat -c '%n %s %A %U %F' notes.txt").out).toBe("notes.txt 136 -rw-r--r-- student regular file\n"));
  it("stat missing", () => expect(once("stat nope").err).toBe("stat: cannot statx 'nope': No such file or directory\n"));
  it("file classifies", () => {
    expect(once("file notes.txt").out).toBe("notes.txt: ASCII text\n");
    expect(once("file projects").out).toBe("projects: directory\n");
    expect(once("file unicode.txt").out).toContain("UTF-8");
    expect(once("file projects/hello.c").out).toContain("C source");
    expect(once("file script.sh").out).toContain("script");
    expect(once("file secret.txt").out).toContain("no read permission");
    expect(once("file nope").out).toBe("nope: cannot open 'nope' (No such file or directory)\n");
    expect(once("file empty").out).toBe("empty: directory\n");
  });
  it("file on an empty file", () => expect(seq(["touch e", "file e"])[1].out).toBe("e: empty\n"));
});

describe("du / df", () => {
  it("du -s counts blocks", () => expect(once("du -s data").out).toMatch(/^\d+\tdata\n$/));
  it("du lists nested directories post-order", () => {
    const lines = once("du projects").out.trim().split("\n");
    expect(lines[lines.length - 1]).toMatch(/\tprojects$/);
    expect(lines.length).toBe(3);
  });
  it("du -a includes files", () => expect(once("du -a data").out).toContain("data/words.txt"));
  it("du -h", () => expect(once("du -sh big.txt").out).toMatch(/^3\dK\tbig\.txt\n$/));
  it("du -d 0", () => expect(once("du -d 0 projects").out.trim().split("\n").length).toBe(1));
  it("du -c total", () => expect(once("du -sc data projects").out).toContain("total"));
  it("du missing", () => expect(once("du nope").err).toBe("du: cannot access 'nope': No such file or directory\n"));
  it("du bad -d value", () => expect(once("du -d x .").err).toContain("invalid maximum depth"));
  it("df reports usage", () => expect(once("df").out).toMatch(/^Filesystem +1K-blocks +Used +Available +Use% +Mounted on\nshellscope-vfs +256 +\d+ +\d+ +\d+% +\/\n$/));
  it("df -h", () => expect(once("df -h").out).toContain("256K"));
  it("df missing path", () => expect(once("df nope").code).toBe(1));
  it("usage changes after writing", () => {
    const s = sh();
    const before = Number(/shellscope-vfs +256 +(\d+)/.exec(run(s, "df").out)![1]);
    run(s, "cp big.txt big2.txt");
    const after = Number(/shellscope-vfs +256 +(\d+)/.exec(run(s, "df").out)![1]);
    expect(after).toBeGreaterThan(before);
  });
});

describe("find / tree", () => {
  it("find by name", () => expect(once("find projects -name '*.c'").out).toBe("projects/hello.c\nprojects/src/main.c\nprojects/src/util.c\n"));
  it("find -type d", () => expect(once("find projects -type d").out).toBe("projects\nprojects/docs\nprojects/src\n"));
  it("find -type f -name", () => expect(once("find . -type f -name 'main.c'").out).toBe("./projects/src/main.c\n"));
  it("find -maxdepth", () => expect(once("find projects -maxdepth 1").out).toBe("projects\nprojects/Makefile\nprojects/docs\nprojects/hello.c\nprojects/src\n"));
  it("find -mindepth", () => expect(once("find projects -mindepth 2").out).toBe("projects/src/main.c\nprojects/src/util.c\n"));
  it("find -empty", () => expect(once("find . -empty -type d").out).toContain("./empty\n"));
  it("find -size", () => expect(once("find . -type f -size +30k").out).toBe("./big.txt\n"));
  it("find -not / -o", () => {
    expect(once("find projects -type f -not -name '*.c'").out).toBe("projects/Makefile\n");
    expect(once("find projects -name Makefile -o -name hello.c").out).toBe("projects/Makefile\nprojects/hello.c\n");
  });
  it("find -iname", () => expect(once("find projects -iname makefile").out).toBe("projects/Makefile\n"));
  it("find missing path", () => {
    const r = once("find nope");
    expect(r.err).toBe("find: 'nope': No such file or directory\n");
    expect(r.code).toBe(1);
  });
  it("find rejects -exec and unknown predicates", () => {
    expect(once("find . -exec ls").err).toContain("not supported");
    expect(once("find . -bogus").err).toContain("unknown predicate '-bogus'");
  });
  it("find unreadable directory", () => {
    const s = sh();
    run(s, "chmod 000 empty");
    const r = run(s, "find empty");
    expect(r.err).toContain("Permission denied");
  });
  it("find -type with bad argument", () => expect(once("find . -type x").err).toContain("Unknown argument to -type"));
  it("tree draws branches", () => {
    expect(once("tree projects").out).toBe("projects\n├── Makefile\n├── docs\n├── hello.c\n└── src\n    ├── main.c\n    └── util.c\n\n2 directories, 4 files\n");
  });
  it("tree -L 1 and -d", () => {
    expect(once("tree -L 1 projects").out).toContain("2 directories, 2 files");
    expect(once("tree -d projects").out).toBe("projects\n├── docs\n└── src\n\n2 directories\n");
  });
  it("tree missing", () => expect(once("tree nope").code).toBe(2));
  it("tree hides dotfiles unless -a", () => {
    expect(once("tree -L 1 .").out).not.toContain(".profile");
    expect(once("tree -a -L 1 .").out).toContain(".profile");
  });
});

describe("echo / printf", () => {
  it("echo joins arguments", () => expect(once("echo a   b").out).toBe("a b\n"));
  it("echo quoted keeps spaces", () => expect(once("echo 'a   b'").out).toBe("a   b\n"));
  it("echo -n", () => expect(once("echo -n hi").out).toBe("hi"));
  it("echo -e escapes", () => expect(once("echo -e 'a\\tb\\nc'").out).toBe("a\tb\nc\n"));
  it("echo without -e keeps backslashes", () => expect(once("echo 'a\\nb'").out).toBe("a\\nb\n"));
  it("echo with no args", () => expect(once("echo").out).toBe("\n"));
  it("echo -- is printed", () => expect(once("echo -x").out).toBe("-x\n"));
  it("printf formats", () => {
    expect(once("printf '%s is %d\\n' age 42").out).toBe("age is 42\n");
    expect(once("printf '%-5s|%5s|\\n' ab cd").out).toBe("ab   |   cd|\n");
    expect(once("printf '%05d\\n' 42").out).toBe("00042\n");
    expect(once("printf '%x %X %o\\n' 255 255 8").out).toBe("ff FF 10\n");
    expect(once("printf '%.2f\\n' 3.14159").out).toBe("3.14\n");
    expect(once("printf '%c\\n' hello").out).toBe("h\n");
    expect(once("printf '100%%\\n'").out).toBe("100%\n");
  });
  it("printf reuses the format for extra arguments", () => expect(once("printf '%s\\n' a b c").out).toBe("a\nb\nc\n"));
  it("printf missing arguments default", () => expect(once("printf '%s|%d\\n'").out).toBe("|0\n"));
  it("printf invalid number", () => {
    const r = once("printf '%d\\n' abc");
    expect(r.out).toBe("0\n");
    expect(r.err).toContain("abc: invalid number");
    expect(r.code).toBe(1);
  });
  it("printf with no format", () => expect(once("printf").code).toBe(2));
  it("printf %b and %5.2s", () => {
    expect(once("printf '%b' 'a\\nb'").out).toBe("a\nb");
    expect(once("printf '[%.2s]\\n' abcdef").out).toBe("[ab]\n");
  });
});

describe("head / tail", () => {
  it("head default 10 lines", () => expect(once("head big.txt").out.split("\n").length).toBe(11));
  it("head -n", () => expect(once("head -n 2 data/words.txt").out.split("\n").length).toBe(3));
  it("head -N shorthand", () => expect(once("head -3 data/words.txt").out.split("\n").length).toBe(4));
  it("head -n 0", () => expect(once("head -n 0 notes.txt").out).toBe(""));
  it("head -n -N drops the last lines", () => {
    const all = once("cat data/numbers.txt").out.split("\n").filter(Boolean).length;
    expect(once("head -n -2 data/numbers.txt").out.split("\n").filter(Boolean).length).toBe(all - 2);
  });
  it("head -c bytes", () => expect(once("head -c 5 notes.txt").out).toBe("OS la"));
  it("head -c respects UTF-8 boundaries", () => expect(once("echo héllo | head -c 2").out).toBe("h"));
  it("head multiple files prints headers", () => expect(once("head -n 1 notes.txt readme.txt").out).toMatch(/^==> notes.txt <==\n.*\n\n==> readme.txt <==\n/));
  it("head -q suppresses headers", () => expect(once("head -q -n 1 notes.txt readme.txt").out).not.toContain("==>"));
  it("head invalid count", () => expect(once("head -n x notes.txt").err).toBe("head: invalid number of lines: 'x'\n"));
  it("head missing file", () => expect(once("head nope").err).toBe("head: cannot open 'nope' for reading: No such file or directory\n"));
  it("head from a pipe", () => expect(once("cat data/words.txt | head -n 1").out.split("\n").length).toBe(2));
  it("tail -n", () => {
    const all = once("cat data/words.txt").out.trimEnd().split("\n");
    expect(once("tail -n 2 data/words.txt").out).toBe(all.slice(-2).join("\n") + "\n");
  });
  it("tail -n +N from line N", () => {
    const all = once("cat data/words.txt").out.trimEnd().split("\n");
    expect(once("tail -n +3 data/words.txt").out).toBe(all.slice(2).join("\n") + "\n");
  });
  it("tail -c", () => expect(once("tail -c 4 readme.txt").out.length).toBe(4));
  it("tail on a pipe", () => expect(once("printf '1\\n2\\n3\\n' | tail -n 2").out).toBe("2\n3\n"));
  it("tail on file without trailing newline", () => expect(once("printf 'a\\nb' | tail -n 1").out).toBe("b"));
  it("tail -f is rejected as an invalid option", () => expect(once("tail -f notes.txt").code).toBe(2));
});

describe("wc", () => {
  it("counts lines words bytes of a file", () => expect(once("wc notes.txt").out).toMatch(/^ *\d+ +\d+ +136 notes.txt\n$/));
  it("-l -w -c individually", () => {
    expect(once("printf 'a b\\nc\\n' | wc -l").out).toBe("2\n");
    expect(once("printf 'a b\\nc\\n' | wc -w").out).toBe("3\n");
    expect(once("printf 'a b\\nc\\n' | wc -c").out).toBe("6\n");
  });
  it("counts UTF-8 bytes vs characters", () => {
    expect(once("echo héllo | wc -c").out).toBe("7\n");
    expect(once("echo héllo | wc -m").out).toBe("6\n");
  });
  it("multiple files get a total", () => expect(once("wc -l notes.txt readme.txt").out).toContain("total"));
  it("missing file", () => {
    const r = once("wc nope");
    expect(r.err).toBe("wc: nope: No such file or directory\n");
    expect(r.code).toBe(1);
  });
  it("directory", () => expect(once("wc projects").err).toBe("wc: projects: Is a directory\n"));
  it("-L max line length", () => expect(once("printf 'ab\\nabcd\\n' | wc -L").out).toBe("4\n"));
  it("empty input", () => expect(once("printf '' | wc").out).toMatch(/^0 0 0\n$/));
});

describe("grep", () => {
  it("matches lines", () => expect(once("grep shell notes.txt").out).toContain("shell"));
  it("exit status 1 when nothing matches", () => {
    const r = once("grep zzzzzz notes.txt");
    expect(r.code).toBe(1);
    expect(r.out).toBe("");
  });
  it("-i -n -c", () => {
    expect(once("grep -ic SHELL notes.txt").out).toMatch(/^\d+\n$/);
    expect(once("grep -n main projects/src/main.c").out).toBe("2:int main(void) { return 0; }\n");
  });
  it("-v inverts", () => {
    const total = Number(once("wc -l < notes.txt").out.trim());
    const m = Number(once("grep -c shell notes.txt").out.trim());
    expect(Number(once("grep -vc shell notes.txt").out.trim())).toBe(total - m);
  });
  it("-E alternation and BRE literal |", () => {
    expect(once("printf 'cat\\ndog\\nbird\\n' | grep -E 'cat|dog'").out).toBe("cat\ndog\n");
    expect(once("printf 'cat\\ndog\\na|b\\n' | grep 'cat|dog'").out).toBe("");
    expect(once("printf 'a|b\\n' | grep 'a|b'").out).toBe("a|b\n");
  });
  it("-F fixed strings", () => expect(once("printf 'a.c\\nabc\\n' | grep -F 'a.c'").out).toBe("a.c\n"));
  it("regex dot matches any char", () => expect(once("printf 'a.c\\nabc\\n' | grep 'a.c'").out).toBe("a.c\nabc\n"));
  it("-w whole words", () => expect(once("printf 'cat\\nconcat\\n' | grep -w cat").out).toBe("cat\n"));
  it("-x whole lines", () => expect(once("printf 'cat\\ncats\\n' | grep -x cat").out).toBe("cat\n"));
  it("-o only matching", () => expect(once("echo 'a1b22c333' | grep -oE '[0-9]+'").out).toBe("1\n22\n333\n"));
  it("-e multiple patterns", () => expect(once("printf 'a\\nb\\nc\\n' | grep -e a -e c").out).toBe("a\nc\n"));
  it("anchors and classes", () => {
    expect(once("printf 'abc\\nxabc\\n' | grep '^abc'").out).toBe("abc\n");
    expect(once("printf 'abc\\nabx\\n' | grep 'c$'").out).toBe("abc\n");
    expect(once("printf 'a1\\nab\\n' | grep '[[:digit:]]'").out).toBe("a1\n");
    expect(once("printf 'a1\\nab\\n' | grep '[^0-9]$'").out).toBe("ab\n");
  });
  it("BRE interval and ERE quantifiers", () => {
    expect(once("printf 'aaa\\na\\n' | grep -E 'a{3}'").out).toBe("aaa\n");
    expect(once("printf 'aaa\\na\\n' | grep 'a\\{3\\}'").out).toBe("aaa\n");
    expect(once("printf 'ab\\nb\\n' | grep -E '^a?b$'").out).toBe("ab\nb\n");
  });
  it("-l and -L", () => {
    expect(once("grep -l shell notes.txt readme.txt").out).toContain("notes.txt");
    expect(once("grep -L zzzz notes.txt").out).toBe("notes.txt\n");
  });
  it("-q is silent", () => {
    const r = once("grep -q shell notes.txt");
    expect(r.out).toBe("");
    expect(r.code).toBe(0);
  });
  it("multiple files prefix names", () => expect(once("grep -n shell notes.txt readme.txt").out).toMatch(/^notes\.txt:\d+:/));
  it("-h removes prefix, -H adds it", () => {
    expect(once("grep -h shell notes.txt readme.txt").out).not.toMatch(/^notes/);
    expect(once("grep -H shell notes.txt").out).toMatch(/^notes\.txt:/);
  });
  it("-r searches directories", () => {
    const r = once("grep -rn main projects");
    expect(r.out).toContain("projects/src/main.c:2:");
    expect(r.out).toContain("projects/hello.c");
  });
  it("directory without -r", () => {
    const r = once("grep x projects");
    expect(r.err).toBe("grep: projects: Is a directory\n");
    expect(r.code).toBe(2);
  });
  it("missing file gives 2, -s hides the message", () => {
    expect(once("grep x nope").code).toBe(2);
    const r = once("grep -s x nope");
    expect(r.err).toBe("");
    expect(r.code).toBe(2);
  });
  it("invalid regex", () => {
    const r = once("grep -E '(' notes.txt");
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/^grep: /);
  });
  it("-m stops after N", () => expect(once("printf 'a\\na\\na\\n' | grep -m 2 a").out).toBe("a\na\n"));
  it("no pattern", () => expect(once("grep").code).toBe(2));
  it("unicode and spaces in patterns", () => {
    expect(once("grep héllo unicode.txt").out).toContain("héllo");
    expect(once("printf 'a b\\nab\\n' | grep 'a b'").out).toBe("a b\n");
  });
  it("catastrophic patterns are bounded by the step budget, not hanging", () => {
    const r = once("printf 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa!\\n' | grep -E '(a*)*b'");
    expect(r.code).toBe(1);
  });
});

describe("sort / uniq / cut / tr", () => {
  it("sort sorts bytewise", () => expect(once("printf 'b\\na\\nB\\n' | sort").out).toBe("B\na\nb\n"));
  it("sort -r", () => expect(once("printf 'a\\nb\\n' | sort -r").out).toBe("b\na\n"));
  it("sort -n", () => expect(once("printf '10\\n9\\n100\\n' | sort -n").out).toBe("9\n10\n100\n"));
  it("sort -nr", () => expect(once("printf '10\\n9\\n100\\n' | sort -nr").out).toBe("100\n10\n9\n"));
  it("sort -u", () => expect(once("printf 'a\\nb\\na\\n' | sort -u").out).toBe("a\nb\n"));
  it("sort -f", () => expect(once("printf 'b\\nA\\n' | sort -f").out).toBe("A\nb\n"));
  it("sort -t -k", () => expect(once("sort -t, -k2 -n data/scores.csv").code).toBe(0));
  it("sort -k2n with comma", () => expect(once("printf 'x,3\\ny,1\\nz,2\\n' | sort -t, -k2n").out).toBe("y,1\nz,2\nx,3\n"));
  it("sort -k2 whitespace fields", () => expect(once("printf 'a 3\\nb 1\\nc 2\\n' | sort -k2").out).toBe("b 1\nc 2\na 3\n"));
  it("sort -c detects disorder", () => {
    expect(once("printf 'a\\nb\\n' | sort -c").code).toBe(0);
    const r = once("printf 'b\\na\\n' | sort -c");
    expect(r.code).toBe(1);
    expect(r.err).toContain("disorder: a");
  });
  it("sort -o writes to a file, even the input file", () => {
    const s = sh();
    run(s, "printf 'b\\na\\n' > t.txt");
    run(s, "sort -o t.txt t.txt");
    expect(run(s, "cat t.txt").out).toBe("a\nb\n");
  });
  it("sort missing file", () => expect(once("sort nope").code).toBe(2));
  it("sort invalid key", () => expect(once("sort -k0 notes.txt").code).toBe(2));
  it("sort unicode by code point", () => expect(once("printf 'é\\nz\\n' | sort").out).toBe("z\né\n"));
  it("sort is stable with -s", () => expect(once("printf 'b 1\\na 1\\n' | sort -s -k2n").out).toBe("b 1\na 1\n"));
  it("uniq collapses adjacent duplicates", () => expect(once("printf 'a\\na\\nb\\na\\n' | uniq").out).toBe("a\nb\na\n"));
  it("uniq -c", () => expect(once("printf 'a\\na\\nb\\n' | uniq -c").out).toBe("      2 a\n      1 b\n"));
  it("uniq -d and -u", () => {
    expect(once("printf 'a\\na\\nb\\n' | uniq -d").out).toBe("a\n");
    expect(once("printf 'a\\na\\nb\\n' | uniq -u").out).toBe("b\n");
  });
  it("uniq -i", () => expect(once("printf 'A\\na\\n' | uniq -i").out).toBe("A\n"));
  it("sort | uniq -c | sort -rn", () => expect(once("printf 'a\\nb\\na\\n' | sort | uniq -c | sort -rn").out).toBe("      2 a\n      1 b\n"));
  it("cut fields", () => {
    expect(once("echo a:b:c | cut -d: -f2").out).toBe("b\n");
    expect(once("echo a:b:c | cut -d: -f1,3").out).toBe("a:c\n");
    expect(once("echo a:b:c:d | cut -d: -f2-").out).toBe("b:c:d\n");
    expect(once("echo a:b:c:d | cut -d: -f-2").out).toBe("a:b\n");
  });
  it("cut -c characters (unicode aware)", () => {
    expect(once("echo abcdef | cut -c2-4").out).toBe("bcd\n");
    expect(once("echo héllo | cut -c1-2").out).toBe("hé\n");
  });
  it("cut -s skips lines without delimiter", () => {
    expect(once("printf 'a:b\\nxyz\\n' | cut -d: -f1").out).toBe("a\nxyz\n");
    expect(once("printf 'a:b\\nxyz\\n' | cut -s -d: -f1").out).toBe("a\n");
  });
  it("cut errors", () => {
    expect(once("echo a | cut").err).toContain("you must specify a list");
    expect(once("echo a | cut -d:: -f1").err).toContain("single character");
    expect(once("echo a | cut -f0").err).toContain("invalid field list");
    expect(once("echo a | cut -f1 -c1").err).toContain("only one type of list");
  });
  it("cut csv from a file", () => expect(once("cut -d, -f1 data/scores.csv").code).toBe(0));
  it("tr translates ranges", () => expect(once("echo hello | tr a-z A-Z").out).toBe("HELLO\n"));
  it("tr sets of different length pad with last char", () => expect(once("echo abc | tr abc x").out).toBe("xxx\n"));
  it("tr -d", () => expect(once("echo abc123 | tr -d 0-9").out).toBe("abc\n"));
  it("tr -s", () => expect(once("echo 'a   b' | tr -s ' '").out).toBe("a b\n"));
  it("tr -c -d", () => expect(once("echo abc123 | tr -cd 0-9").out).toBe("123"));
  it("tr classes", () => expect(once("echo Hello | tr '[:lower:]' '[:upper:]'").out).toBe("HELLO\n"));
  it("tr escapes", () => expect(once("printf 'a b\\n' | tr ' ' '\\n'").out).toBe("a\nb\n"));
  it("tr errors", () => {
    expect(once("echo a | tr a").err).toContain("missing operand after 'a'");
    expect(once("echo a | tr -d a b").err).toContain("extra operand");
    expect(once("echo a | tr z-a x").err).toContain("reverse collating");
    expect(once("echo a | tr '[:bogus:]' x").err).toContain("invalid character class");
    expect(once("tr").code).toBe(2);
  });
  it("tr reads only stdin: with a terminal stdin it sees EOF and prints nothing", () => expect(once("tr a b").out).toBe(""));
});

describe("diff / tee", () => {
  it("identical files: status 0, no output", () => {
    const r = once("diff notes.txt notes.txt");
    expect(r.code).toBe(0);
    expect(r.out).toBe("");
  });
  it("normal format change", () => {
    const s = sh();
    run(s, "printf 'a\\nb\\nc\\n' > x; printf 'a\\nB\\nc\\n' > y");
    const r = run(s, "diff x y");
    expect(r.code).toBe(1);
    expect(r.out).toBe("2c2\n< b\n---\n> B\n");
  });
  it("normal format add/delete", () => {
    const s = sh();
    run(s, "printf 'a\\nb\\n' > x; printf 'a\\nb\\nc\\n' > y");
    expect(run(s, "diff x y").out).toBe("2a3\n> c\n");
    expect(run(s, "diff y x").out).toBe("3d2\n< c\n");
  });
  it("unified format", () => {
    const s = sh();
    run(s, "printf 'a\\nb\\nc\\n' > x; printf 'a\\nB\\nc\\n' > y");
    expect(run(s, "diff -u x y").out).toBe("--- x\n+++ y\n@@ -1,3 +1,3 @@\n a\n-b\n+B\n c\n");
  });
  it("-q", () => {
    const s = sh();
    run(s, "printf 'a\\n' > x; printf 'b\\n' > y");
    expect(run(s, "diff -q x y").out).toBe("Files x and y differ\n");
  });
  it("missing file is status 2", () => {
    const r = once("diff notes.txt nope");
    expect(r.code).toBe(2);
    expect(r.err).toBe("diff: nope: No such file or directory\n");
  });
  it("tee copies to stdout and a file", () => {
    const s = sh();
    expect(run(s, "echo hi | tee out.txt").out).toBe("hi\n");
    expect(run(s, "cat out.txt").out).toBe("hi\n");
  });
  it("tee -a appends", () => {
    const s = sh();
    run(s, "echo a | tee o.txt");
    run(s, "echo b | tee -a o.txt");
    expect(run(s, "cat o.txt").out).toBe("a\nb\n");
  });
  it("tee to an unwritable file keeps going and exits 1", () => {
    const r = once("echo hi | tee readonly/x");
    expect(r.out).toBe("hi\n");
    expect(r.err).toContain("readonly/x: Permission denied");
    expect(r.code).toBe(1);
  });
  it("tee multiple files", () => {
    const s = sh();
    run(s, "echo z | tee a1 a2");
    expect(run(s, "cat a1 a2").out).toBe("z\nz\n");
  });
});

describe("shell builtins and system", () => {
  it("whoami / id / uname", () => {
    expect(once("whoami").out).toBe("student\n");
    expect(once("id").out).toBe("uid=1000(student) gid=1000(student) groups=1000(student)\n");
    expect(once("id -un").out).toBe("student\n");
    expect(once("id -u").out).toBe("1000\n");
    expect(once("id root").out).toContain("uid=0(root)");
    expect(once("id nobody").code).toBe(1);
    expect(once("id -n").code).toBe(1);
    expect(once("uname").out).toBe("ShellScope\n");
    expect(once("uname -a").out).toContain("ShellScope shellscope");
    expect(once("uname -r").out).toBe("2.0.0-sim\n");
  });
  it("which", () => {
    expect(once("which ls").out).toBe("/usr/bin/ls\n");
    expect(once("which cd").out).toBe("cd: shell built-in command\n");
    const r = once("which nonesuch");
    expect(r.code).toBe(1);
    expect(r.err).toContain("no nonesuch in");
  });
  it("env, export, unset and $VAR", () => {
    const s = sh();
    run(s, "export GREETING=hello");
    expect(run(s, "echo $GREETING").out).toBe("hello\n");
    expect(run(s, "env").out).toContain("GREETING=hello\n");
    run(s, "unset GREETING");
    expect(run(s, "echo [$GREETING]").out).toBe("[]\n");
  });
  it("plain assignment is shell-local and not exported", () => {
    const s = sh();
    run(s, "FOO=bar");
    expect(run(s, "echo $FOO").out).toBe("bar\n");
    expect(run(s, "env").out).not.toContain("FOO=");
  });
  it("prefix assignment applies to one command only", () => {
    const s = sh();
    expect(run(s, "FOO=1 env").out).toContain("FOO=1\n");
    expect(run(s, "echo [$FOO]").out).toBe("[]\n");
  });
  it("export invalid identifier", () => expect(once("export 1x=2").err).toBe("export: '1x=2': not a valid identifier\n"));
  it("$? and $$", () => {
    const s = sh();
    run(s, "false");
    expect(run(s, "echo $?").out).toBe("1\n");
    expect(run(s, "echo $$").out).toBe("100\n");
  });
  it("true / false", () => {
    expect(once("true").code).toBe(0);
    expect(once("false").code).toBe(1);
  });
  it("history lists and clears", () => {
    const s = sh();
    run(s, "echo a");
    run(s, "echo b");
    expect(run(s, "history").out).toBe("    1  echo a\n    2  echo b\n    3  history\n");
    expect(run(s, "history 1").out).toBe("    4  history 1\n");
    run(s, "history -c");
    expect(run(s, "history").out).toBe("    1  history\n".replace("1", String(s.history()[0].n)).padStart(1));
  });
  it("history bad count", () => expect(once("history x").err).toBe("history: x: numeric argument required\n"));
  it("exit ends the session; later input refused until restart", () => {
    const s = sh();
    const r = run(s, "exit 3");
    expect(r.code).toBe(3);
    expect(r.trace.result.exited).toBe(true);
    expect(run(s, "echo hi").err).toContain("session has ended");
    s.restart();
    expect(run(s, "echo hi").out).toBe("hi\n");
  });
  it("exit in a pipeline stage does not end the shell", () => {
    const s = sh();
    run(s, "exit 3 | cat");
    expect(s.exited).toBe(false);
  });
  it("exit with non-numeric argument", () => {
    const r = once("exit abc");
    expect(r.code).toBe(2);
    expect(r.err).toContain("numeric argument required");
  });
  it("commands after exit on the same line do not run", () => expect(once("exit 0; echo no").out).toBe(""));
  it("help lists commands and describes one", () => {
    expect(once("help").out).toContain("Text processing");
    expect(once("help cp").out).toContain("cp [-rfnv] source... dest");
    expect(once("help nonesuch").code).toBe(1);
  });
  it("clear sets the clear flag", () => expect(once("clear").trace.result.clear).toBe(true));
  it("unknown command", () => {
    const r = once("frobnicate");
    expect(r.code).toBe(127);
    expect(r.err).toBe("shellscope: frobnicate: command not found\n");
  });
  it("paths with slash", () => {
    expect(once("./script.sh").code).toBe(126);
    expect(once("./nope").code).toBe(127);
    expect(once("./notes.txt").code).toBe(126);
    expect(once("./projects").err).toContain("Is a directory");
  });
  it("missing-operand and extra-operand validation exit 2", () => {
    expect(once("mv a").code).toBe(2);
    expect(once("pwd x").err).toContain("extra operand 'x'");
    expect(once("whoami x").code).toBe(2);
  });
  it("invalid option mentions help", () => expect(once("cat -z").err).toBe("shellscope: cat: invalid option -- 'z'\nTry 'help cat' for more information.\n"));
});

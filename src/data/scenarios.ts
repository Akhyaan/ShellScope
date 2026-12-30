import type { Faults } from "../engine/kernel";
import { Shell } from "../engine/shell";
import type { ExecutionEvent, Trace } from "../engine/types";

export type ScenarioCategory = "Parsing" | "Arguments" | "Files" | "Existing destinations" | "Paths" | "Permissions" | "Pipes" | "Redirection" | "Descriptors" | "Limits and faults";

export interface EventExpect {
  op: string;
  status: "success" | "error";
  /** substring of the event's result text */
  includes?: string;
}

export interface FsCheck {
  label: string;
  check: (sh: Shell) => boolean;
}

export interface Expect {
  exit: number;
  stdout?: string;
  stdoutIncludes?: string;
  stderr?: string;
  stderrIncludes?: string;
  events?: EventExpect[];
  noEvents?: string[];
  fs?: FsCheck[];
}

export interface Scenario {
  id: string;
  title: string;
  category: ScenarioCategory;
  /** commands that prepare the lab (each must succeed) */
  setup: string[];
  command: string;
  faults?: Faults;
  stepLimit?: number;
  expect: Expect;
  /** the lesson that explains this */
  lesson: string;
  explanation: string;
  recovery: { title: string; commands: string[]; exit: number; explanation: string };
}

const out = (sh: Shell, line: string) => sh.run(line).result.stdout;
const exists = (sh: Shell, p: string) => sh.fs.stat(sh.fs.resolve(p, sh.session.cwd).ok ? (sh.fs.resolve(p, sh.session.cwd) as { ok: true; value: string }).value : "/nonexistent").ok;
const size = (sh: Shell, p: string): number => {
  const r = sh.fs.resolve(p, sh.session.cwd);
  if (!r.ok) return -1;
  const s = sh.fs.stat(r.value);
  return s.ok ? s.value.size : -1;
};
const content = (sh: Shell, p: string): string | null => {
  const r = sh.fs.resolve(p, sh.session.cwd);
  if (!r.ok) return null;
  const c = sh.fs.readContent(r.value);
  return c.ok ? c.value : null;
};
const clean: FsCheck = { label: "no stray processes; the shell holds only fds 0, 1, 2", check: (s) => s.kernel.procs.size === 1 && s.kernel.shell.fds.size === 3 };

export const SCENARIOS: Scenario[] = [
  // ------------------------------------------------------------------ parsing
  {
    id: "unknown-command",
    title: "Unknown command",
    category: "Parsing",
    setup: [],
    command: "frobnicate --now",
    expect: { exit: 127, stderr: "shellscope: frobnicate: command not found\n", events: [{ op: "DISPATCH", status: "error", includes: "command not found" }], noEvents: ["VFS_OPEN"] },
    lesson: "dispatch",
    explanation: "The shell looks the name up among its built-ins and the programs on $PATH. Nothing matched, so nothing could be executed and the status is 127.",
    recovery: { title: "Ask the shell what exists", commands: ["help"], exit: 0, explanation: "help lists every command; which tells you how a name resolves." },
  },
  {
    id: "unterminated-quote",
    title: "Unterminated quote",
    category: "Parsing",
    setup: [],
    command: "echo 'hello; touch should-not-exist",
    expect: { exit: 2, stderrIncludes: "unterminated single quote", events: [{ op: "PARSE", status: "error" }], noEvents: ["PROC_SPAWN", "VFS_CREATE"], fs: [{ label: "no command ran: should-not-exist was not created", check: (s) => !exists(s, "should-not-exist") }] },
    lesson: "parsing",
    explanation: "The whole line is parsed before anything runs. The quote never closes, so the line is rejected as one unit: not even the text before the quote is executed.",
    recovery: { title: "Close the quote", commands: ["echo 'hello'; touch made-it"], exit: 0, explanation: "A well-formed line parses, so both commands run." },
  },
  {
    id: "dangling-pipe",
    title: "Pipe with nothing after it",
    category: "Parsing",
    setup: [],
    command: "ls |",
    expect: { exit: 2, stderrIncludes: "syntax error", events: [{ op: "PARSE", status: "error" }], noEvents: ["PIPE_CREATE", "PROC_SPAWN"] },
    lesson: "parsing",
    explanation: "A pipe needs a command on both sides. The parser rejects the line before creating any pipe or process.",
    recovery: { title: "Give the pipe a consumer", commands: ["ls | wc -l"], exit: 0, explanation: "Now both stages exist and the pipe has a reader." },
  },
  {
    id: "unsupported-operator",
    title: "Unsupported operator &&",
    category: "Parsing",
    setup: [],
    command: "mkdir logs && cd logs",
    expect: { exit: 2, stderrIncludes: "'&&' is not supported", events: [{ op: "PARSE", status: "error" }], fs: [{ label: "logs was not created", check: (s) => !exists(s, "logs") }] },
    lesson: "parsing",
    explanation: "ShellScope rejects constructs it does not implement instead of guessing. Rejecting the whole line also means mkdir did not run.",
    recovery: { title: "Use a ';' list", commands: ["mkdir logs; cd logs"], exit: 0, explanation: "';' runs the commands one after another regardless of status." },
  },
  // ------------------------------------------------------------------ arguments
  {
    id: "missing-operand",
    title: "Missing argument",
    category: "Arguments",
    setup: [],
    command: "cp notes.txt",
    expect: { exit: 2, stderrIncludes: "missing destination operand after 'notes.txt'", events: [{ op: "VALIDATE", status: "error" }], noEvents: ["VFS_OPEN", "VFS_CREATE"] },
    lesson: "argv",
    explanation: "Option and operand checks happen before any file is touched. cp needs a destination, so it stops with a usage error (status 2).",
    recovery: { title: "Supply the destination", commands: ["cp notes.txt backup.txt"], exit: 0, explanation: "With two operands validation passes and the copy runs." },
  },
  {
    id: "bad-option",
    title: "Invalid option",
    category: "Arguments",
    setup: [],
    command: "ls -z",
    expect: { exit: 2, stderrIncludes: "invalid option -- 'z'", events: [{ op: "VALIDATE", status: "error" }], noEvents: ["VFS_OPENDIR", "VFS_READDIR"] },
    lesson: "argv",
    explanation: "The kernel does not know about options; ls rejects what it does not recognise before reading the directory.",
    recovery: { title: "Look up the options", commands: ["help ls"], exit: 0, explanation: "help ls lists the options ls accepts." },
  },
  // ------------------------------------------------------------------ files
  {
    id: "missing-file",
    title: "Missing file",
    category: "Files",
    setup: [],
    command: "cat missing.txt",
    expect: { exit: 1, stderr: "cat: missing.txt: No such file or directory\n", events: [{ op: "VFS_OPEN", status: "error", includes: "ENOENT" }], noEvents: ["VFS_READ"] },
    lesson: "syscalls",
    explanation: "open() fails with ENOENT, so there is no descriptor to read from. cat reports the file name and the reason and exits 1.",
    recovery: { title: "Create it, then read it", commands: ["echo found > missing.txt; cat missing.txt"], exit: 0, explanation: "Once the file exists open() succeeds." },
  },
  {
    id: "cp-missing-source",
    title: "Copy a missing source",
    category: "Files",
    setup: [],
    command: "cp missing.txt backup.txt",
    expect: { exit: 1, stderrIncludes: "cannot stat 'missing.txt'", events: [{ op: "VFS_STAT", status: "error", includes: "ENOENT" }], noEvents: ["VFS_OPEN"], fs: [{ label: "backup.txt was not created", check: (s) => !exists(s, "backup.txt") }, clean] },
    lesson: "cleanup",
    explanation: "The source is checked first, so the destination is never opened and no empty backup.txt appears.",
    recovery: { title: "Copy a file that exists", commands: ["cp notes.txt backup.txt"], exit: 0, explanation: "Source exists, destination is created." },
  },
  {
    id: "rm-directory",
    title: "Remove a directory without -r",
    category: "Files",
    setup: [],
    command: "rm data",
    expect: { exit: 1, stderr: "rm: cannot remove 'data': Is a directory\n", noEvents: ["VFS_UNLINK", "VFS_RMDIR"], fs: [{ label: "data is intact", check: (s) => exists(s, "data/words.txt") }] },
    lesson: "syscalls",
    explanation: "unlink() is for files and rmdir() for empty directories. Without -r, rm refuses to descend, so nothing is deleted.",
    recovery: { title: "Ask for recursion explicitly", commands: ["rm -r data"], exit: 0, explanation: "-r removes the contents first, then the directory." },
  },
  {
    id: "rmdir-not-empty",
    title: "Remove a non-empty directory",
    category: "Files",
    setup: [],
    command: "rmdir projects",
    expect: { exit: 1, stderr: "rmdir: failed to remove 'projects': Directory not empty\n", events: [{ op: "VFS_RMDIR", status: "error", includes: "ENOTEMPTY" }], fs: [{ label: "projects still has its files", check: (s) => exists(s, "projects/hello.c") }] },
    lesson: "syscalls",
    explanation: "The kernel refuses to remove a directory that still has entries (ENOTEMPTY), protecting its contents.",
    recovery: { title: "Remove contents first", commands: ["rm -r projects"], exit: 0, explanation: "rm -r empties each directory before removing it." },
  },
  // ------------------------------------------------------------------ existing destinations
  {
    id: "mkdir-exists",
    title: "Create a directory that exists",
    category: "Existing destinations",
    setup: [],
    command: "mkdir data",
    expect: { exit: 1, stderr: "mkdir: cannot create directory 'data': File exists\n", events: [{ op: "VFS_MKDIR", status: "error", includes: "EEXIST" }], fs: [{ label: "data still holds its files", check: (s) => exists(s, "data/words.txt") }] },
    lesson: "syscalls",
    explanation: "mkdir() never replaces anything: EEXIST.",
    recovery: { title: "-p tolerates an existing directory", commands: ["mkdir -p data"], exit: 0, explanation: "With -p, an existing directory is not an error." },
  },
  {
    id: "cp-overwrite",
    title: "cp silently overwrites",
    category: "Existing destinations",
    setup: [],
    command: "cp notes.txt readme.txt",
    expect: { exit: 0, events: [{ op: "VFS_OPEN", status: "success", includes: "existing file truncated" }], fs: [{ label: "readme.txt now holds notes.txt's text (the old text is gone)", check: (s) => content(s, "readme.txt") === content(s, "notes.txt") }] },
    lesson: "redirection",
    explanation: "This is not an error, which is the lesson: cp opens the destination with O_TRUNC, so an existing file is replaced without a warning.",
    recovery: { title: "Protect with -n", commands: ["cp -n readme.txt notes.txt"], exit: 0, explanation: "-n never overwrites: notes.txt keeps its text." },
  },
  {
    id: "same-file",
    title: "Copy a file onto itself",
    category: "Existing destinations",
    setup: [],
    command: "cp notes.txt ./notes.txt",
    expect: { exit: 1, stderr: "cp: 'notes.txt' and './notes.txt' are the same file\n", noEvents: ["VFS_OPEN", "VFS_ABORT"], fs: [{ label: "notes.txt is not truncated", check: (s) => size(s, "notes.txt") === 136 }] },
    lesson: "cleanup",
    explanation: "Opening the destination with O_TRUNC first would destroy the data about to be read. cp checks identity before opening anything.",
    recovery: { title: "Copy to a different name", commands: ["cp notes.txt notes.bak"], exit: 0, explanation: "A distinct destination is safe." },
  },
  {
    id: "mv-into-itself",
    title: "Move a directory into itself",
    category: "Existing destinations",
    setup: [],
    command: "mv projects projects/src",
    expect: { exit: 1, stderrIncludes: "to a subdirectory of itself", noEvents: ["VFS_RENAME"], fs: [{ label: "projects is unchanged", check: (s) => exists(s, "projects/src/main.c") }] },
    lesson: "syscalls",
    explanation: "A directory cannot become its own descendant (it would disconnect from the tree), so the move is refused before rename().",
    recovery: { title: "Move it elsewhere", commands: ["mv projects documents"], exit: 0, explanation: "A different parent is fine." },
  },
  // ------------------------------------------------------------------ paths
  {
    id: "invalid-cd",
    title: "cd to a missing path",
    category: "Paths",
    setup: [],
    command: "cd /home/student/does/not/exist",
    expect: { exit: 1, stderr: "cd: /home/student/does/not/exist: No such file or directory\n", events: [{ op: "VFS_CHDIR", status: "error", includes: "ENOENT" }], fs: [{ label: "the working directory did not change", check: (s) => s.session.cwd === "/home/student" }] },
    lesson: "builtins",
    explanation: "The working directory is only updated after chdir() succeeds, so a failed cd leaves you where you were.",
    recovery: { title: "Create the path with mkdir -p, then enter it", commands: ["mkdir -p does/not/exist; cd does/not/exist"], exit: 0, explanation: "-p creates every missing parent." },
  },
  {
    id: "cd-file",
    title: "cd into a file",
    category: "Paths",
    setup: [],
    command: "cd notes.txt",
    expect: { exit: 1, stderr: "cd: notes.txt: Not a directory\n", events: [{ op: "VFS_CHDIR", status: "error", includes: "ENOTDIR" }] },
    lesson: "builtins",
    explanation: "chdir() needs a directory: ENOTDIR for a regular file.",
    recovery: { title: "Read the file instead", commands: ["cat notes.txt"], exit: 0, explanation: "Files are read, directories are entered." },
  },
  // ------------------------------------------------------------------ permissions
  {
    id: "read-denied",
    title: "Read a file you may not read",
    category: "Permissions",
    setup: [],
    command: "cat secret.txt",
    expect: { exit: 1, stderr: "cat: secret.txt: Permission denied\n", events: [{ op: "VFS_OPEN", status: "error", includes: "EACCES" }], noEvents: ["VFS_READ"] },
    lesson: "permissions",
    explanation: "secret.txt belongs to root with mode 600; as 'student' (other class) you have no read bit, so open() fails with EACCES.",
    recovery: { title: "Inspect the permissions", commands: ["ls -l secret.txt"], exit: 0, explanation: "-rw------- root root: only root may read it. chmod would fail with EPERM because you are not the owner." },
  },
  {
    id: "create-denied",
    title: "Create a file in a read-only directory",
    category: "Permissions",
    setup: [],
    command: "touch readonly/new.txt",
    expect: { exit: 1, stderr: "touch: cannot touch 'readonly/new.txt': Permission denied\n", events: [{ op: "VFS_CREATE", status: "error", includes: "EACCES" }], fs: [{ label: "nothing was created", check: (s) => !exists(s, "readonly/new.txt") }] },
    lesson: "permissions",
    explanation: "Creating an entry needs write and search permission on the directory; readonly/ is mode 555.",
    recovery: { title: "Create it in your own directory", commands: ["touch new.txt"], exit: 0, explanation: "You own your home directory." },
  },
  {
    id: "self-lockout",
    title: "Lock yourself out with chmod",
    category: "Permissions",
    setup: ["chmod 000 notes.txt"],
    command: "cat notes.txt",
    expect: { exit: 1, stderr: "cat: notes.txt: Permission denied\n", events: [{ op: "VFS_OPEN", status: "error", includes: "EACCES" }] },
    lesson: "permissions",
    explanation: "Even the owner is bound by the permission bits. Only the owner can change them, which is the way back.",
    recovery: { title: "Restore the bits as the owner", commands: ["chmod 644 notes.txt", "cat notes.txt"], exit: 0, explanation: "chmod works for the owner regardless of the current bits." },
  },
  {
    id: "chmod-not-owner",
    title: "chmod a file you do not own",
    category: "Permissions",
    setup: [],
    command: "chmod 644 secret.txt",
    expect: { exit: 1, stderr: "chmod: changing permissions of 'secret.txt': Operation not permitted\n", events: [{ op: "VFS_CHMOD", status: "error", includes: "EPERM" }], fs: [{ label: "mode unchanged (600)", check: (s) => out(s, "stat -c %a secret.txt") === "600\n" }] },
    lesson: "permissions",
    explanation: "EPERM, not EACCES: the problem is who you are, not a missing permission bit.",
    recovery: { title: "Change a file you own", commands: ["chmod 600 notes.txt"], exit: 0, explanation: "You are the owner of notes.txt." },
  },
  // ------------------------------------------------------------------ pipes
  {
    id: "broken-pipe",
    title: "Broken pipe",
    category: "Pipes",
    setup: [],
    command: "cat big.txt | true",
    expect: { exit: 0, events: [{ op: "STREAM_WRITE", status: "error", includes: "EPIPE" }, { op: "SIGPIPE", status: "error" }, { op: "PROC_EXIT", status: "success", includes: "status 141" }], fs: [clean] },
    lesson: "pipes",
    explanation: "'true' exits without reading, closing the read end. cat's next write gets EPIPE and cat is killed by SIGPIPE (141). The pipeline's status is the last stage's: 0.",
    recovery: { title: "A consumer that reads only what it needs", commands: ["cat big.txt | head -n 1"], exit: 0, explanation: "head reads one line and exits; the 39 KB fit in the pipe so cat finishes normally." },
  },
  {
    id: "failing-stage",
    title: "A pipeline stage fails",
    category: "Pipes",
    setup: [],
    command: "cat missing.txt | wc -l",
    expect: { exit: 0, stdout: "0\n", stderr: "cat: missing.txt: No such file or directory\n", events: [{ op: "VFS_OPEN", status: "error", includes: "ENOENT" }] },
    lesson: "pipes",
    explanation: "Each stage is its own process. cat fails (status 1) and closes its write end, wc sees end-of-file and prints 0. The pipeline's status is wc's: 0.",
    recovery: { title: "Read a real file", commands: ["cat notes.txt | wc -l"], exit: 0, explanation: "Both stages succeed." },
  },
  // ------------------------------------------------------------------ redirection
  {
    id: "redirect-to-directory",
    title: "Redirect output onto a directory",
    category: "Redirection",
    setup: [],
    command: "echo hello > data",
    expect: { exit: 1, stderr: "shellscope: data: Is a directory\n", events: [{ op: "VFS_OPEN", status: "error", includes: "EISDIR" }], stdout: "" },
    lesson: "redirection",
    explanation: "The redirection is applied before the command starts. It fails, so the command does not run and the status is 1.",
    recovery: { title: "Redirect to a file inside it", commands: ["echo hello > data/hello.txt"], exit: 0, explanation: "A file path works." },
  },
  {
    id: "redirect-missing-dir",
    title: "Redirect into a missing directory",
    category: "Redirection",
    setup: [],
    command: "echo hello > reports/out.txt",
    expect: { exit: 1, stderr: "shellscope: reports/out.txt: No such file or directory\n", events: [{ op: "VFS_OPEN", status: "error", includes: "ENOENT" }] },
    lesson: "redirection",
    explanation: "The shell does not create directories for you.",
    recovery: { title: "Create the directory first", commands: ["mkdir reports; echo hello > reports/out.txt"], exit: 0, explanation: "Now the parent exists." },
  },
  {
    id: "redirect-missing-input",
    title: "Redirect input from a missing file",
    category: "Redirection",
    setup: [],
    command: "wc -l < nothing.txt",
    expect: { exit: 1, stderr: "shellscope: nothing.txt: No such file or directory\n", events: [{ op: "VFS_OPEN", status: "error", includes: "ENOENT" }] },
    lesson: "redirection",
    explanation: "The child could not set up its standard input, so it never ran wc.",
    recovery: { title: "Use an existing file", commands: ["wc -l < notes.txt"], exit: 0, explanation: "Standard input now comes from notes.txt." },
  },
  {
    id: "bad-descriptor-dup",
    title: "Duplicate a descriptor that is not open",
    category: "Redirection",
    setup: [],
    command: "echo hi 1>&9",
    expect: { exit: 1, stderr: "shellscope: 9: Bad file descriptor\n", events: [{ op: "FD_DUP", status: "error", includes: "EBADF" }] },
    lesson: "file-descriptors",
    explanation: "dup2(9, 1) needs descriptor 9 to be open. It is not: EBADF.",
    recovery: { title: "Duplicate an open descriptor", commands: ["echo hi 1>&2"], exit: 0, explanation: "Descriptor 2 is open, so stdout can be pointed at it." },
  },
  // ------------------------------------------------------------------ descriptors
  {
    id: "fd-leak",
    title: "Descriptor leak",
    category: "Descriptors",
    setup: [],
    command: "lab leak 3",
    expect: { exit: 0, stderrIncludes: "3 open descriptor(s) (3, 4, 5)", events: [{ op: "FD_LEAK", status: "error" }, { op: "FD_CLEANUP", status: "success" }], fs: [clean] },
    lesson: "file-descriptors",
    explanation: "The fixture opens three files and exits without closing them. The kernel closes them at exit, and the interpreter reports the leak. The shell itself ends with only fds 0, 1, 2.",
    recovery: { title: "A command that closes what it opens", commands: ["cat notes.txt"], exit: 0, explanation: "Open, read and close: nothing is left behind." },
  },
  {
    id: "fd-exhaustion",
    title: "Too many open files",
    category: "Descriptors",
    setup: [],
    command: "lab emfile",
    expect: { exit: 1, stderrIncludes: "Too many open files", events: [{ op: "VFS_OPEN", status: "error", includes: "EMFILE" }], noEvents: ["FD_LEAK"], fs: [clean] },
    lesson: "file-descriptors",
    explanation: "A process may hold 24 descriptors. The 25th open() fails with EMFILE; the fixture then closes everything it opened.",
    recovery: { title: "Open one file at a time", commands: ["cat notes.txt readme.txt"], exit: 0, explanation: "cat closes each file before opening the next." },
  },
  // ------------------------------------------------------------------ limits and faults
  {
    id: "file-too-large",
    title: "File larger than the limit",
    category: "Limits and faults",
    setup: [],
    command: "cat big.txt big.txt > double.txt",
    expect: { exit: 1, stderrIncludes: "File too large", events: [{ op: "VFS_WRITE", status: "error", includes: "EFBIG" }], fs: [{ label: "double.txt is empty, not half-written", check: (s) => size(s, "double.txt") === 0 }, clean] },
    lesson: "limits",
    explanation: "78,000 bytes exceed the 64 KiB file limit. The write is rejected and nothing partial is published; the redirection had already truncated the file when it was opened.",
    recovery: { title: "Stay within the limit", commands: ["cat big.txt > single.txt"], exit: 0, explanation: "39,000 bytes fit." },
  },
  {
    id: "disk-full",
    title: "Disk full",
    category: "Limits and faults",
    setup: ["cp big.txt a1", "cp big.txt a2", "cp big.txt a3", "cp big.txt a4"],
    command: "cp big.txt a5",
    expect: { exit: 1, stderrIncludes: "No space left on device", events: [{ op: "VFS_ABORT", status: "success", includes: "partial destination removed" }], fs: [{ label: "the partial copy a5 was removed", check: (s) => !exists(s, "a5") }, clean] },
    lesson: "cleanup",
    explanation: "The 256 KiB virtual disk is full. cp aborts, discards the staged data and removes the destination it had created.",
    recovery: { title: "Free space and retry", commands: ["rm a1 a2", "cp big.txt a5"], exit: 0, explanation: "Deleting two copies frees 78 KiB." },
  },
  {
    id: "step-limit",
    title: "Runaway command stopped by the step budget",
    category: "Limits and faults",
    setup: [],
    command: "grep -r a /",
    stepLimit: 150,
    expect: { exit: 1, stderrIncludes: "limit exceeded", events: [{ op: "LIMIT_EXCEEDED", status: "error" }], fs: [clean] },
    lesson: "limits",
    explanation: "Every command has a step budget (lowered here to 150). When it is spent the command is stopped and all its resources are released.",
    recovery: { title: "Narrow the search", commands: ["grep -r main projects"], exit: 0, explanation: "A smaller search finishes within budget." },
  },
  {
    id: "read-error",
    title: "I/O error while reading",
    category: "Limits and faults",
    setup: [],
    command: "cat big.txt",
    faults: { failReadAfterBytes: 5000 },
    expect: { exit: 1, stderrIncludes: "Input/output error", events: [{ op: "VFS_READ", status: "error", includes: "EIO" }, { op: "VFS_CLOSE", status: "success" }], fs: [clean] },
    lesson: "buffering",
    explanation: "Fault injection makes read() fail with EIO after 5,000 bytes. cat prints what it had, reports the error, still closes its descriptor and exits 1.",
    recovery: { title: "Retry without the fault", commands: ["cat notes.txt"], exit: 0, explanation: "The fault is only injected for the demonstration." },
  },
  {
    id: "write-error",
    title: "I/O error while writing",
    category: "Limits and faults",
    setup: [],
    command: "cat notes.txt > out.txt",
    faults: { failWriteAfterBytes: 50 },
    expect: { exit: 1, stderrIncludes: "Input/output error", events: [{ op: "VFS_WRITE", status: "error", includes: "EIO" }], fs: [{ label: "out.txt holds no partial data", check: (s) => size(s, "out.txt") === 0 }, clean] },
    lesson: "redirection",
    explanation: "write() fails with EIO after 50 bytes. Staged output is discarded rather than published, so no half-written file results.",
    recovery: { title: "Retry without the fault", commands: ["cat notes.txt > out.txt"], exit: 0, explanation: "The write succeeds and the file is complete." },
  },
];

// ------------------------------------------------------------------------------------------------ runner

export interface CheckResult {
  label: string;
  ok: boolean;
  detail?: string;
}

export interface ScenarioRun {
  shell: Shell;
  trace: Trace;
  checks: CheckResult[];
  passed: boolean;
  setupFailures: string[];
}

export interface RecoveryRun {
  traces: Trace[];
  ok: boolean;
  exit: number;
}

let labClock = 0;
const newLabShell = (): Shell => {
  const t0 = Date.UTC(2026, 0, 15, 10, 0, 0);
  labClock = t0;
  return new Shell({ clock: () => (labClock += 1000) });
};

const matchEvent = (events: ExecutionEvent[], e: EventExpect) => events.some((x) => x.operation === e.op && x.status === e.status && (e.includes === undefined || x.result.includes(e.includes)));

export function runScenario(sc: Scenario, shell: Shell = newLabShell()): ScenarioRun {
  const setupFailures: string[] = [];
  for (const line of sc.setup) {
    const t = shell.run(line);
    if (t.result.exitCode !== 0) setupFailures.push(`${line} (exit ${t.result.exitCode})`);
  }
  if (sc.stepLimit !== undefined) shell.kernel.stepLimit = sc.stepLimit;
  shell.setFaults(sc.faults ?? {});
  const trace = shell.run(sc.command);
  shell.setFaults({});
  shell.kernel.stepLimit = 2_000_000;
  const r = trace.result;
  const checks: CheckResult[] = [];
  const add = (label: string, ok: boolean, detail?: string) => checks.push({ label, ok, detail: ok ? undefined : detail });
  const e = sc.expect;
  add(`exit status is ${e.exit}`, r.exitCode === e.exit, `got ${r.exitCode}`);
  if (e.stdout !== undefined) add("standard output is exactly as documented", r.stdout === e.stdout, JSON.stringify(r.stdout));
  if (e.stdoutIncludes !== undefined) add(`standard output contains "${e.stdoutIncludes}"`, r.stdout.includes(e.stdoutIncludes), JSON.stringify(r.stdout));
  if (e.stderr !== undefined) add("standard error is exactly as documented", r.stderr === e.stderr, JSON.stringify(r.stderr));
  if (e.stderrIncludes !== undefined) add(`standard error contains "${e.stderrIncludes}"`, r.stderr.includes(e.stderrIncludes), JSON.stringify(r.stderr));
  for (const ev of e.events ?? []) add(`trace has ${ev.op} (${ev.status})${ev.includes ? ` with "${ev.includes}"` : ""}`, matchEvent(r.events, ev), "event not found");
  for (const op of e.noEvents ?? []) add(`trace has no ${op}`, !r.events.some((x) => x.operation === op), "unexpected event present");
  for (const f of e.fs ?? []) add(f.label, f.check(shell), "state differs");
  add("setup commands succeeded", setupFailures.length === 0, setupFailures.join("; "));
  return { shell, trace, checks, passed: checks.every((c) => c.ok), setupFailures };
}

export function runRecovery(sc: Scenario, shell: Shell): RecoveryRun {
  const traces = sc.recovery.commands.map((c) => shell.run(c));
  const last = traces[traces.length - 1];
  return { traces, ok: traces.every((t) => t.result.exitCode === 0 || t === last) && last.result.exitCode === sc.recovery.exit, exit: last.result.exitCode };
}

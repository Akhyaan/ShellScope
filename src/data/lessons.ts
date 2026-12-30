// Learning content. Every example is run through the real interpreter by tests/data.test.ts, so the
// "Try it" commands in the Learn view are guaranteed to work.

export interface Lesson {
  id: string;
  title: string;
  summary: string;
  body: string[];
  /** fails: the example is meant to end with a non-zero status */
  tryIt: { cmd: string; note: string; fails?: boolean }[];
  /** what ShellScope really does vs. what is only explained */
  simulated: string;
  native: string;
  related: string[];
}

export const LESSONS: Lesson[] = [
  {
    id: "parsing",
    title: "Parsing and quoting",
    summary: "The shell turns one line of text into words and operators before anything runs.",
    body: [
      "A shell never passes your raw line to a program. It first splits the line into words and operators. Whitespace separates words, but quotes group characters so that \"my notes.txt\" stays one word, and a backslash makes the next character literal.",
      "Operators are recognised only outside quotes: ';' ends a command, '|' connects two commands, and '<', '>', '>>' redirect streams. A line that does not follow the grammar (an unterminated quote, a pipe with nothing after it) is rejected as a whole, and nothing runs, not even the commands before the mistake.",
      "After parsing, the shell expands $VARIABLES and ~. ShellScope deliberately has no word splitting or wildcards: one word in is one argument out, which keeps what you see equal to what runs.",
    ],
    tryIt: [
      { cmd: "echo 'a  b' \"c;d\" e\\ f", note: "Quotes and backslash keep spaces and ';' inside one word each." },
      { cmd: "echo 'unterminated", fails: true, note: "A syntax error: exit status 2 and the PARSE event is the only event." },
      { cmd: "X='two  words'; printf '[%s]\\n' $X", note: "Variables are not word-split in ShellScope, so one argument." },
    ],
    simulated: "Real: ShellScope's own tokenizer and parser. Rejected on purpose: &&, ||, &, subshells, here-documents, command substitution and wildcards.",
    native: "bash performs the same stages (tokenize, parse, expand) and additionally splits words and expands wildcards after variable expansion.",
    related: ["argv", "dispatch"],
  },
  {
    id: "argv",
    title: "Arguments (argv) and options",
    summary: "A command receives a vector of strings; options are just conventions inside it.",
    body: [
      "After expansion the shell has a list of strings, the argument vector. argv[0] is the command name, the rest are its arguments. The kernel knows nothing about 'options': a leading '-' is a convention each program implements itself.",
      "A well-behaved program validates its argv before touching anything. ShellScope checks the options and the number of operands first and exits with status 2 and a usage line on a mistake, so a malformed command cannot half-run.",
      "'--' ends option parsing, which is how you handle a file literally named '-n'. A lone '-' conventionally means standard input.",
    ],
    tryIt: [
      { cmd: "ls -z", fails: true, note: "Unknown option: exit status 2, only PARSE/DISPATCH/VALIDATE events, no filesystem work." },
      { cmd: "cp notes.txt", fails: true, note: "Missing operand: validated before any file is opened." },
      { cmd: "echo hi | cat -", note: "'-' means read standard input." },
    ],
    simulated: "Real: option parsing and arity checks are real code shared by all commands (GNU-style short and long options).",
    native: "Programs usually use getopt(); the kernel only copies the argv strings into the new process during execve().",
    related: ["parsing", "dispatch"],
  },
  {
    id: "dispatch",
    title: "Dispatch: built-in or external?",
    summary: "The shell decides who runs a command: itself, or a child process.",
    body: [
      "For each command name the shell checks its built-ins first (cd, exit, export...), then searches the programs on $PATH. An unknown name ends in 'command not found' with exit status 127; a path that exists but cannot run gives 126.",
      "An external program runs in a child process created with fork() and execve(). A built-in runs inside the shell process itself, which is mandatory for anything that changes the shell's own state: a child's cd would vanish when the child exits.",
    ],
    tryIt: [
      { cmd: "which cd ls", note: "cd is a shell built-in; ls is an external program." },
      { cmd: "cd projects | cat; pwd", note: "In a pipeline cd runs in a child, so the shell's directory does not change." },
      { cmd: "./script.sh", fails: true, note: "A path is not looked up: exists + executable bit, but ShellScope cannot run scripts (126)." },
    ],
    simulated: "Real: the lookup and the choice. Conceptual: fork() and execve() are explained, the command's code is a JavaScript function.",
    native: "bash uses fork()+execve() for external commands and a hash table of $PATH lookups.",
    related: ["builtins", "process-lifecycle"],
  },
  {
    id: "builtins",
    title: "Built-ins and shell state",
    summary: "cd, export, history and exit change the shell itself.",
    body: [
      "The shell keeps state: a working directory, variables (some exported to children), the history and the exit status of the last command ($?). Only the shell process can change them, so the commands that do must be built in.",
      "Exported variables are copied into every child's environment; plain variables stay private to the shell. A prefix assignment such as FOO=1 env affects one command only.",
    ],
    tryIt: [
      { cmd: "GREETING=hi; env | grep GREETING", fails: true, note: "Not exported: the child never sees it." },
      { cmd: "export GREETING=hi; env | grep GREETING", note: "Exported: now it is in the child's environment." },
      { cmd: "false; echo $?", note: "$? holds the last exit status." },
    ],
    simulated: "Real: variable table, history, exit status and cwd are real state in the simulator's shell process.",
    native: "Same model in bash/dash; the environment is passed as the third argument of execve().",
    related: ["dispatch", "exit-status"],
  },
  {
    id: "syscalls",
    title: "System calls and library calls",
    summary: "Programs ask the kernel for files and processes through a small set of calls.",
    body: [
      "A program cannot touch files or other processes itself. It calls into the kernel: open(), read(), write(), close(), stat(), mkdir(), unlink(), rename(), chdir()... Each call returns a result or an error number (errno) such as ENOENT or EACCES.",
      "Library functions (fopen, printf) are conveniences built on top; they add buffering and formatting but ultimately make the same system calls. The Timeline labels each event with the native call it corresponds to.",
    ],
    tryIt: [
      { cmd: "cat notes.txt", note: "Open the Timeline: VFS_OPEN, VFS_READ (until end of file), VFS_CLOSE." },
      { cmd: "cat missing.txt", fails: true, note: "The failing VFS_OPEN is an error event with ENOENT and no read follows." },
      { cmd: "mkdir a; mkdir a", fails: true, note: "The second mkdir fails with EEXIST." },
    ],
    simulated: "Real: every VFS_* event is an operation on the virtual filesystem that actually happened and returned that result. The native names are documentation.",
    native: "On Linux these are real system calls trapped into the kernel; this simulator has no kernel boundary, only the same contracts.",
    related: ["file-descriptors", "permissions"],
  },
  {
    id: "process-lifecycle",
    title: "Process lifecycle",
    summary: "READY → RUNNING → ZOMBIE → REAPED, and who waits for whom.",
    body: [
      "fork() creates a child that starts with copies of the parent's descriptors. execve() replaces the child's program. When the child finishes it becomes a ZOMBIE: it has exited but its exit status is kept until the parent collects it with waitpid(), which reaps it.",
      "A pipeline creates one child per stage. The shell waits for all of them and reports the status of the last one.",
      "ShellScope runs one process at a time, to completion. fork, execve and waitpid are labelled conceptual; the process table events (spawn, run, exit, reap) are real operations on the simulator's process table.",
    ],
    tryIt: [
      { cmd: "echo a | cat | wc -c", note: "Three processes in the Processes view; watch their states change." },
      { cmd: "false | true; echo $?", note: "The pipeline's status is the last stage's." },
      { cmd: "exit 3 | cat", note: "exit inside a pipeline only ends that child." },
    ],
    simulated: "Real: process table and states. Conceptual: fork/execve/waitpid, signals other than the modelled SIGPIPE, concurrency.",
    native: "A real kernel schedules processes concurrently and preemptively.",
    related: ["dispatch", "pipes"],
  },
  {
    id: "file-descriptors",
    title: "File descriptors",
    summary: "Small integers naming open files, pipes and the terminal.",
    body: [
      "Each process has a table of descriptors. 0 is standard input, 1 standard output, 2 standard error. open() returns the lowest free number, which is why a program's first file is usually fd 3.",
      "Several descriptors can refer to one open file description (dup2 does that), sharing its position and keeping it open until the last one closes. Every descriptor must be closed; a process that forgets leaks it. The kernel closes leftovers at exit, but a long-running program would eventually hit the per-process limit and fail with EMFILE (24 here).",
    ],
    tryIt: [
      { cmd: "cat notes.txt", note: "The Descriptors view shows fd 3 opened and closed." },
      { cmd: "lab leak 3", note: "A fixture that leaks 3 descriptors: the interpreter detects and reports it." },
      { cmd: "lab emfile", fails: true, note: "Opens files until the table is full: EMFILE." },
    ],
    simulated: "Real: per-process descriptor tables, shared open file descriptions with reference counts, the 24-descriptor limit and leak detection.",
    native: "Linux defaults to 1024 per process; the model (table, lowest-free, dup2, close-on-exit) is the same.",
    related: ["redirection", "pipes", "cleanup"],
  },
  {
    id: "permissions",
    title: "Permissions",
    summary: "Owner, group and other bits decide who may read, write or enter.",
    body: [
      "Every file has an owner, a group and nine permission bits: r, w, x for the owner, the group and everyone else. The kernel checks the first class that applies to the caller (owner first, then group, then other). For a directory, r lets you list names, x lets you enter and look things up, and creating or deleting entries needs both w and x on the directory.",
      "Only the owner may change the bits (chmod). You run as 'student'; some files belong to root, and the new files you create are owned by you with mode 666 minus the umask 022, which gives 644 for files and 755 for directories.",
    ],
    tryIt: [
      { cmd: "ls -l secret.txt; cat secret.txt", fails: true, note: "root-owned, mode 600: open fails with EACCES." },
      { cmd: "touch readonly/x", fails: true, note: "The directory has no w bit for you: EACCES." },
      { cmd: "chmod 000 notes.txt; cat notes.txt; chmod 644 notes.txt", note: "You own the file, so you may lock and unlock it." },
    ],
    simulated: "Real: permission checks on every operation in the virtual filesystem for the fixed user 'student'. There is no root session or sudo.",
    native: "Linux additionally has supplementary groups, setuid bits, ACLs and capabilities.",
    related: ["syscalls", "exit-status"],
  },
  {
    id: "pipes",
    title: "Pipes",
    summary: "A bounded byte channel connecting one process's output to another's input.",
    body: [
      "'a | b' creates a pipe and starts both commands: a's descriptor 1 becomes the write end, b's descriptor 0 the read end. Data flows through a bounded kernel buffer (64 KiB here), so a fast writer must wait for a slow reader.",
      "When every write end is closed the reader sees end-of-file. If every read end is closed first, a write fails with EPIPE and the writer is killed by SIGPIPE (status 141). That is why 'cat big | head -n 1' ends quietly.",
      "ShellScope runs the stages one at a time. A stage that never reads its input (like 'true') is run first so the broken-pipe case is deterministic; this is a documented model of a race that real systems resolve by timing.",
    ],
    tryIt: [
      { cmd: "cat data/words.txt | sort | uniq -c", note: "Three processes joined by two pipes." },
      { cmd: "cat big.txt | true", note: "The reader exits at once; look for EPIPE and SIGPIPE in the Timeline." },
      { cmd: "cat nope | wc -l", note: "The first stage fails, the second still runs and counts 0 lines." },
    ],
    simulated: "Real: pipe objects with capacity, reference-counted ends, EOF and EPIPE. Modelled: scheduling (sequential, run-to-completion).",
    native: "Real pipes block writers and readers and have a 64 KiB default capacity on Linux; stages run concurrently.",
    related: ["file-descriptors", "buffering"],
  },
  {
    id: "redirection",
    title: "Redirection",
    summary: "The shell rewires descriptors before the command starts.",
    body: [
      "'> f' opens f for writing and makes it descriptor 1; '>> f' appends; '< f' makes f descriptor 0; '2>' redirects descriptor 2; '2>&1' makes descriptor 2 a copy of whatever descriptor 1 is right now. Redirections apply left to right, which is why 'cmd >f 2>&1' and 'cmd 2>&1 >f' behave differently.",
      "The file is created or truncated at open time, before the command runs. If the redirection fails (missing directory, permission denied, it is a directory) the command does not run and the status is 1.",
      "Output to a file is staged and published when the last descriptor closes, so a failed write (file too large, disk full, I/O error) never leaves a half-written file behind; the truncation at open still happened, exactly as with a real shell.",
    ],
    tryIt: [
      { cmd: "echo one > f; echo two >> f; cat f", note: "Truncate, then append." },
      { cmd: "cat nope > both 2>&1; cat both", note: "stderr follows stdout into the file." },
      { cmd: "cat nope 2>&1 > other; cat other", note: "Reversed order: the error still reaches the terminal." },
    ],
    simulated: "Real: dup2 on the simulated descriptor tables. Simplification: files are written when closed (staged), a durable-commit model.",
    native: "A real shell does the same open+dup2 in the child between fork() and execve().",
    related: ["file-descriptors", "buffering"],
  },
  {
    id: "buffering",
    title: "Buffering and partial I/O",
    summary: "Libraries batch output; read() and write() may transfer less than asked.",
    body: [
      "Standard output is line-buffered on a terminal (you see each line at once) but block-buffered (4096 bytes here) when it goes to a file or a pipe. Standard error is unbuffered. A program that exits normally flushes its buffer; one killed by a signal loses it.",
      "read() and write() return how many bytes they actually moved, which can be fewer than requested (a pipe with little room, a short read). Correct programs loop. ShellScope's commands do, and the fault injection used by the Error Lab shrinks and breaks reads and writes to prove it.",
    ],
    tryIt: [
      { cmd: "cat big.txt | wc -c", note: "39000 bytes cross a pipe in many chunks." },
      { cmd: "cat big.txt > /tmp/copy; wc -c < /tmp/copy", note: "Written in 4096-byte blocks, committed on close." },
    ],
    simulated: "Real: the buffering layer (Stdio) and chunked read/write loops in every command.",
    native: "glibc stdio uses the same line/block policy; sizes differ (usually 4096 or 64 KiB).",
    related: ["pipes", "redirection"],
  },
  {
    id: "exit-status",
    title: "Exit status and errors",
    summary: "0 means success; anything else says what kind of failure.",
    body: [
      "Every process ends with a number 0-255. 0 is success. Conventions used here: 1 general failure, 2 usage or syntax error, 126 found but not executable, 127 command not found, 128+N killed by signal N (141 = SIGPIPE).",
      "Inside a program every failing system call returns an errno: ENOENT (no such file), EACCES (permission denied), EEXIST, EISDIR, ENOTDIR, ENOTEMPTY, ENOSPC (no space), EFBIG (file too large), EMFILE (too many open files), EPIPE (broken pipe). Good programs print a message that names the file and the reason, then exit non-zero.",
      "A failed operation is never shown as a success: ShellScope derives each trace event's status from the operation's actual result.",
    ],
    tryIt: [
      { cmd: "cat nope; echo $?", note: "1." },
      { cmd: "frobnicate; echo $?", note: "127." },
      { cmd: "cat big.txt | true; echo $?", note: "0 for the pipeline although cat died with 141." },
    ],
    simulated: "Real: errno values and exit statuses come from the operations that really failed.",
    native: "Identical numbers and meanings on Linux.",
    related: ["syscalls", "cleanup"],
  },
  {
    id: "cleanup",
    title: "Cleanup",
    summary: "Whatever a command acquires must be released on every path.",
    body: [
      "A command that opens files, creates a destination or holds a pipe must release them whether it succeeds or fails. cp that fails halfway removes the destination it created; every process closes its descriptors; the shell reaps every child.",
      "ShellScope verifies this after every command line: no processes besides the shell, the shell's descriptors are exactly 0, 1 and 2, no staged output remains. Anything the kernel had to clean up for a program is reported as a leak.",
    ],
    tryIt: [
      { cmd: "cat big.txt big.txt > f; ls -l f", note: "The write is rejected; f is empty, not half-written." },
      { cmd: "lab leak 2", note: "Leak detected, reported, then closed by the kernel." },
    ],
    simulated: "Real: per-command invariants are checked by the interpreter after every line.",
    native: "The kernel always closes descriptors and frees memory when a process exits; leaks matter in long-running processes.",
    related: ["file-descriptors", "limits"],
  },
  {
    id: "limits",
    title: "Resource limits",
    summary: "Everything is bounded, so nothing can run away.",
    body: [
      "Files are limited to 64 KiB, the virtual disk to 256 KiB (1 KiB blocks, a directory costs one block), the tree to 500 nodes and 32 levels, names to 255 bytes, terminal output to 16 KiB, a process to 24 descriptors, a pipeline to 8 stages and a command line to 2048 characters. A command also gets a step budget, so even a pathological pattern or a huge recursion stops.",
      "Hitting a limit is a normal error (EFBIG, ENOSPC, ENAMETOOLONG, EMFILE) or a clean 'limit exceeded' stop; in every case the filesystem stays valid and resources are released.",
    ],
    tryIt: [
      { cmd: "cat big.txt big.txt > f", fails: true, note: "78,000 bytes exceed the 64 KiB file limit." },
      { cmd: "df", note: "Shows the simulated disk usage." },
    ],
    simulated: "Real: all limits are enforced by the virtual filesystem, kernel and interpreter.",
    native: "Linux has configurable limits (ulimit, disk quotas, ENOSPC, ENFILE).",
    related: ["cleanup", "exit-status"],
  },
];

export const lessonById = (id: string): Lesson | undefined => LESSONS.find((l) => l.id === id);

/** Suggested order, from a first command to what happens underneath. */
export const LEARNING_PATH: { id: string; title: string; blurb: string; lessons: string[] }[] = [
  { id: "basics", title: "1 · Your first commands", blurb: "How a line of text becomes a running command.", lessons: ["parsing", "argv", "dispatch", "builtins", "exit-status"] },
  { id: "files", title: "2 · Files and permissions", blurb: "Who may do what to which file.", lessons: ["permissions"] },
  { id: "streams", title: "3 · Streams, redirection and pipes", blurb: "Where output goes, and how commands connect.", lessons: ["file-descriptors", "redirection", "pipes", "buffering"] },
  { id: "under", title: "4 · Under the hood", blurb: "Processes, system calls, cleanup and limits.", lessons: ["syscalls", "process-lifecycle", "cleanup", "limits"] },
];

/** Running any of a lesson's examples (from the lesson or typed in the terminal) with the expected outcome completes it. */
export const completesLesson = (l: Lesson, line: string, exitCode: number): boolean => l.tryIt.some((t) => t.cmd === line.trim() && (exitCode !== 0) === !!t.fails);

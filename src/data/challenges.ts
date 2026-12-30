import type { Shell } from "../engine/shell";
import type { Trace } from "../engine/types";

export interface ChallengeContext {
  traces: Trace[];
  shell: Shell;
  inspected: string[];
  answers: Record<string, string>;
}

export interface Question {
  prompt: string;
  options: { id: string; text: string }[];
  correct: string;
  why: string;
  /** explains why a specific wrong option is wrong (shown when that option is picked) */
  wrong?: Record<string, string>;
}

export interface Challenge {
  id: string;
  title: string;
  objective: string;
  hint: string;
  lesson: string;
  kind: "command" | "inspect" | "question";
  question?: Question;
  /** Evaluated against the real traces and filesystem, never against text the user typed. */
  check: (ctx: ChallengeContext) => boolean;
}

const ok = (t: Trace) => t.result.exitCode === 0;
const ev = (t: Trace, op: string, status?: "success" | "error") => t.result.events.some((e) => e.operation === op && (status === undefined || e.status === status));
const errno = (t: Trace, code: string) => t.result.events.some((e) => e.status === "error" && e.details.errno === code);
const spawns = (t: Trace) => t.result.events.filter((e) => e.operation === "PROC_SPAWN").length;
const answered = (id: string, correct: string) => (c: ChallengeContext) => c.answers[id] === correct;

export const CHALLENGES: Challenge[] = [
  { id: "pwd", title: "Where am I?", objective: "Print the working directory.", hint: "The command is short for 'print working directory'.", lesson: "builtins", kind: "command", check: (c) => c.traces.some((t) => t.commandName === "pwd" && ok(t)) },
  { id: "ls-long", title: "Read the permissions", objective: "List files in long format so owners and permission bits are visible.", hint: "ls has a flag for a long listing.", lesson: "permissions", kind: "command", check: (c) => c.traces.some((t) => t.line.includes("ls") && /-\w*l/.test(t.line) && ok(t)) },
  { id: "redirect", title: "Write a file with a redirection", objective: "Create a file by redirecting a command's output with > or >>.", hint: "echo hello > greeting.txt", lesson: "redirection", kind: "command", check: (c) => c.traces.some((t) => ok(t) && ev(t, "VFS_CLOSE", "success") && t.result.events.some((e) => e.operation === "VFS_CLOSE" && e.details.committed === true && Number(e.details.bytes) > 0)) },
  { id: "pipe", title: "Build a pipeline", objective: "Run a successful pipeline of at least two commands.", hint: "ls | wc -l", lesson: "pipes", kind: "command", check: (c) => c.traces.some((t) => ok(t) && ev(t, "PIPE_CREATE", "success") && spawns(t) >= 2) },
  { id: "enoent", title: "Provoke ENOENT", objective: "Make a command fail because a file does not exist.", hint: "cat a file that is not there.", lesson: "syscalls", kind: "command", check: (c) => c.traces.some((t) => !ok(t) && errno(t, "ENOENT")) },
  { id: "eacces", title: "Hit a permission wall", objective: "Trigger a 'Permission denied' error (EACCES).", hint: "There is a file you cannot read; ls -l shows who owns what.", lesson: "permissions", kind: "command", check: (c) => c.traces.some((t) => !ok(t) && errno(t, "EACCES")) },
  { id: "stderr", title: "Separate the error stream", objective: "Redirect standard error (descriptor 2) to a file.", hint: "cat missing 2> errors.txt", lesson: "redirection", kind: "command", check: (c) => c.traces.some((t) => t.result.events.some((e) => e.operation === "FD_DUP" && e.status === "success" && e.details.newfd === 2) && t.line.includes("2>")) },
  { id: "grep", title: "Search with a pattern", objective: "Run grep so that at least one line matches (exit status 0).", hint: "grep shell notes.txt", lesson: "pipes", kind: "command", check: (c) => c.traces.some((t) => t.commands.includes("grep") && ok(t) && t.result.stdout !== "") },
  { id: "sigpipe", title: "Break a pipe", objective: "Produce a SIGPIPE: a writer whose reader has already gone.", hint: "cat big.txt | true", lesson: "pipes", kind: "command", check: (c) => c.traces.some((t) => ev(t, "SIGPIPE")) },
  { id: "leak", title: "Catch a leak", objective: "Run the lab fixture that leaks descriptors and see it detected.", hint: "lab leak 2", lesson: "file-descriptors", kind: "command", check: (c) => c.traces.some((t) => ev(t, "FD_LEAK")) },
  { id: "limit", title: "Hit a resource limit", objective: "Make a write fail because the file or disk limit is reached.", hint: "cat big.txt big.txt > f", lesson: "limits", kind: "command", check: (c) => c.traces.some((t) => !ok(t) && (errno(t, "EFBIG") || errno(t, "ENOSPC"))) },
  { id: "inspect-processes", title: "Inspect the processes", objective: "Open the Processes view in the Inspector for a pipeline.", hint: "Run a pipeline, then choose the Processes tab.", lesson: "process-lifecycle", kind: "inspect", check: (c) => c.inspected.includes("processes") },
  { id: "inspect-fds", title: "Inspect the descriptors", objective: "Open the Descriptors view in the Inspector.", hint: "Run cat notes.txt, then the Descriptors tab.", lesson: "file-descriptors", kind: "inspect", check: (c) => c.inspected.includes("descriptors") },
  {
    id: "q-builtin",
    title: "Why is cd a built-in?",
    objective: "Answer the question.",
    hint: "Think about which process's working directory chdir() changes.",
    lesson: "dispatch",
    kind: "question",
    question: {
      prompt: "Why must cd be a shell built-in instead of an external program?",
      options: [
        { id: "a", text: "External programs cannot read directories." },
        { id: "b", text: "A child process would change only its own working directory and then exit." },
        { id: "c", text: "cd needs root privileges." },
        { id: "d", text: "Built-ins are faster than external programs." },
      ],
      correct: "b",
      why: "chdir() affects the calling process only. If cd ran in a child, the shell's own directory would be unchanged.",
      wrong: {
        a: "Programs read directories all the time (ls does). The issue is whose working directory gets changed, not whether it can be read.",
        c: "chdir() needs no special privilege: any process may change its own directory. Privilege is not the reason.",
        d: "Speed is a side benefit at most. An external cd would work perfectly well, it would just change a directory nobody keeps.",
      },
    },
    check: answered("q-builtin", "b"),
  },
  {
    id: "q-status",
    title: "Reading an exit status",
    objective: "Answer the question.",
    hint: "128 + signal number; SIGPIPE is signal 13.",
    lesson: "exit-status",
    kind: "question",
    question: {
      prompt: "A process ends with status 141. What happened?",
      options: [
        { id: "a", text: "It exited normally." },
        { id: "b", text: "The command was not found." },
        { id: "c", text: "It was killed by SIGPIPE (128 + 13)." },
        { id: "d", text: "It ran out of disk space." },
      ],
      correct: "c",
      why: "Statuses above 128 mean 'killed by signal (status - 128)'. Writing to a pipe with no readers raises SIGPIPE, number 13.",
      wrong: {
        a: "A normal exit is 0 (success) or a small positive number chosen by the command. 141 is above 128, which is the signal range.",
        b: "'Command not found' is status 127, and 126 means found but not executable. Try `nosuchcmd; echo $?` in the Lab.",
        d: "Running out of space makes a command fail with an ordinary error status (usually 1) and an ENOSPC message, not a signal status.",
      },
    },
    check: answered("q-status", "c"),
  },
  {
    id: "q-order",
    title: "Order of redirections",
    objective: "Answer the question.",
    hint: "Redirections apply left to right; 2>&1 copies where fd 1 points at that moment.",
    lesson: "redirection",
    kind: "question",
    question: {
      prompt: "Where does the error message of 'cat nope 2>&1 > out.txt' go?",
      options: [
        { id: "a", text: "Into out.txt." },
        { id: "b", text: "To the terminal: fd 2 was copied from fd 1 before fd 1 was pointed at the file." },
        { id: "c", text: "Nowhere; it is discarded." },
        { id: "d", text: "The command fails to parse." },
      ],
      correct: "b",
      why: "2>&1 duplicates the current target of fd 1 (the terminal). Only afterwards is fd 1 redirected to out.txt.",
      wrong: {
        a: "That is what `> out.txt 2>&1` does, with the two redirections in the opposite order. Order matters because each one is applied left to right.",
        c: "Nothing is discarded here. Error text is only dropped if you redirect fd 2 to something that throws it away.",
        d: "The line parses fine. Reordering redirections changes what they mean, not whether they are valid.",
      },
    },
    check: answered("q-order", "b"),
  },
];

/** Plain-language feedback for a challenge that is not complete yet, built from what the user really ran. */
export function explainMiss(c: Challenge, ctx: ChallengeContext): string {
  if (c.kind === "question") return ctx.answers[c.id] ? "That answer isn't right yet. Read the explanation above, then try another option." : "Pick an answer to check it.";
  if (c.kind === "inspect") return `This one is completed by looking, not typing: ${c.objective.replace(/\.$/, "")}. Run any command in the Lab first so there is something to inspect.`;
  const last = ctx.traces[ctx.traces.length - 1];
  if (!last) return "Nothing has run yet. Open the Lab, run a command, then come back and check.";
  const firstErr = last.result.stderr.split("\n")[0];
  if (last.result.exitCode !== 0) return `Your last command, \`${last.line}\`, ended with exit status ${last.result.exitCode}${firstErr ? ` (${firstErr})` : ""}. Fix that first: a failed command can't satisfy the challenge.`;
  return `\`${last.line}\` worked, but it doesn't do what this challenge asks: ${c.objective.replace(/\.$/, "")}. Hint: ${c.hint}`;
}

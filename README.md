# ShellScope v2: an interactive OS laboratory

ShellScope runs a small Unix-like shell on a **simulated machine inside your browser** and records everything it does as
an inspectable trace: parsing, argv, dispatch, filesystem operations, file descriptors, pipes, processes, exit status
and cleanup. Nothing runs on your computer: no host shell, no `eval`, no network, no backend, no login.

## Install and run

```bash
npm install
npm run dev          # dev server at http://localhost:5173
npm test             # 692 tests (engine, commands, data, UI, learning flow, persistence, security, contrast)
npm run typecheck    # strict TypeScript
npm run build        # typecheck + production build -> dist/index.html (single self-contained file)
npm run preview      # serve the production build
```

`dist/index.html` is fully self-contained (JS and CSS inlined) and works when opened directly from disk.

## What is in the app

| Page | Purpose |
|---|---|
| **Lab** | Terminal-first. Each command gets a plain-language "What happened" story, a data-flow diagram, and a timeline grouped into chapters; selecting an event explains it beside the event and highlights the files it changed. Inspector (event, processes, pipeline, descriptors) holds the details; "Technical details" reveals syscall names, flags and raw data. Starter commands and a "next idea" suggestion guide beginners. |
| **Error Lab** | 28 scenarios across 10 failure categories. Each runs through the *real* interpreter and is checked against verified exit status, output, trace events and filesystem state, with a recovery step. |
| **Learn** | A 4-stage learning path over 14 lessons (first commands, files and permissions, streams/redirection/pipes, under the hood). Each lesson: the idea, runnable examples that show their real result inline (output, file changes, process flow), "what to notice", and optional depth. Running an example completes the lesson; progress is saved. 16 challenges are checked against real traces, with hints, mistake-specific explanations and "Check my work" feedback. You can jump into the Lab from any lesson or challenge and return to the same place. |
| **Reference** | Generated from the command specs: every command, option, syntax rule, limit and documented non-feature. |
| **About** | Fidelity model and what is real vs conceptual. |

Keyboard: `Enter` run, `↑`/`↓` history, `Ctrl+L` clear screen (history and files kept), `Ctrl+C`/`Esc` discard the line.
Timeline: arrow keys step, `Home`/`End` jump. Inspector tabs: `←`/`→`.

## Commands

* **Files:** `ls cat cp mv rm rmdir mkdir touch chmod stat file du df find tree`
* **Text/streams:** `echo printf head tail wc grep sort uniq cut tr diff tee`
* **Shell built-ins:** `cd pwd exit history export unset true false help` (run inline in the shell; inside a pipeline they run as subshell children)
* **System:** `whoami id uname which env clear`
* **Lab helpers:** `lab leak [N]` and `lab emfile` deliberately leak descriptors to demonstrate leak detection and EMFILE.

Run `help`, or see the Reference page, for every option.

## Shell syntax

* Words, single quotes (literal), double quotes (`$VAR` expands; `\" \\ \$` escapes), backslash escapes; spaces in file names via quoting.
* `;` sequencing, `|` pipelines (up to 8 stages), `<` `>` `>>`, descriptor forms such as `2>` `2>>` and `2>&1`. (`&>` is rejected with a hint.)
* Simulated variables: `NAME=value`, `export`, `unset`, `$NAME`, `${NAME}`, `$?`, `$$`, `~`. No word splitting or globbing.
* Malformed input gives a clear message and exit status 2; unknown commands exit 127; non-executable or path-like misuse 126/127.
* A SIGPIPE-terminated writer exits 141, as in a real shell.

## Architecture

```
errors / utf8  ->  vfs  ->  kernel  ->  parser  ->  shell (interpreter)  ->  commands/*  ->  store  ->  UI
```

* **vfs**: in-memory tree with UTF-8 byte sizes, owner/group/rwx permission checks, timestamps, and limits. Writes are *staged and committed at the last close*; a failed command never leaves a partial file.
* **kernel**: per-process descriptor tables, reference-counted open file descriptions, pipes (64 KiB, EOF/EPIPE/SIGPIPE), terminal, processes with lifecycle states, stdio buffering (line-buffered tty, 4 KiB blocks for files and pipes, unbuffered stderr), fd leak detection.
* **parser**: tokenizer and command planner with explicit error codes.
* **shell**: plans each line, forks pipeline stages deterministically, applies redirections via dup2, runs children to completion, reaps them, sweeps resources after *every* line, and catches internal errors.
* **recorder**: events are produced from the *real* result of each operation. Failures are never collapsed or shown as success. Repeated successes are aggregated after 8 occurrences (exact totals kept). A trace is capped at 1500 events.
* **UI**: Zustand store. The Inspector rebuilds process, descriptor and pipe state **only from recorded events** up to the playhead (`src/ui/model.ts`), so timeline, inspector and process views cannot disagree, and playback never re-executes anything.
* **regex / glob / options**: custom NFA regex engine (BRE, ERE, fixed strings) and declarative option parser. User input never reaches `RegExp`, `eval` or `Function`; a test scans the source for this.

### Event kinds (real vs conceptual)

* `REAL · interpreter`: a step ShellScope's interpreter actually performed.
* `REAL · virtual kernel`: an operation actually performed on the simulated machine (fs, fd, pipe, process); it returned the result shown.
* `CONCEPTUAL`: explains what a native OS would do (e.g. `fork`, `execve`, `waitpid`). It was **not** executed or observed.

## Limits (enforced)

File 64 KiB; disk 256 KiB (1 KiB blocks); 500 nodes; depth 32; name 255 bytes; path 4096; terminal output 16 KiB per command;
24 descriptors per process; 8 pipeline stages; line 2048 chars; word 4096; step budget per command. Exceeding a limit returns a
clear error (e.g. `ENOSPC`, `EMFILE`, `File too large`) and the command is cleaned up.

## Persistence

The filesystem, shell variables and cwd, command history (500), completed challenges/scenarios and quiz answers are saved to
`localStorage` under `shellscope.session.v2`. On load, data is fully validated; corrupted or older-version data is discarded
with a visible notice, and a missing or invalid cwd falls back to home. Quota or unavailable storage shows a banner and the
session keeps working in memory. *Reset session* restores the initial machine.

## Known limitations (documented, not hidden)

Unsupported: symbolic and hard links, wildcards/globbing in command lines, `&&` `||` `&`, here-documents, command substitution,
`tail -f`, `cut -b`, grep back-references and context options, `find -exec`/`-delete`, `sudo`/`chown`, real concurrency, and signals
other than SIGPIPE. `__proto__` is not allowed as a file name. Scheduling is deterministic and sequential (each child runs to
completion), which makes traces reproducible but is not how a preemptive kernel interleaves processes. No kernel syscalls are
observed: syscall names in the trace are the simulated kernel's operations and the conceptual native equivalents.

## Tests

`tests/engine` (commands, interpreter, units), `tests/data.test.ts` (every scenario, lesson example and challenge run against the real engine, with a non-vacuity check), `tests/ui` (jsdom app and model tests), `tests/persistence.test.ts`, `tests/security.test.ts` (source scan plus hostile input), `tests/contrast.test.ts` (WCAG AA tokens). The full suite also passed against the built standalone file in headless Chromium at desktop, tablet and mobile sizes.

## Explanations are derived, not invented

The story, chapters, change highlights and flow diagrams are computed from the recorded events only (`src/ui/explain.ts`, `src/ui/model.ts`). Conceptual events are labelled as explanations that were not executed, and the UI never presents simulated operations as real operating-system calls.

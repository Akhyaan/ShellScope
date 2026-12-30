// Plain-language explanations derived ONLY from recorded events. Nothing here executes or guesses:
// if an event was not recorded, it is not narrated.
import type { ExecutionEvent, Trace } from "../engine/types";
import { STAGES } from "./model";

export type FsChangeKind = "created" | "modified" | "removed" | "moved" | "mode" | "touched" | "made-dir";
export interface FsChange {
  path: string;
  kind: FsChangeKind;
  /** for moves: the old path; for mode: "644 → 600" */
  detail?: string;
  /** index of the event that caused it */
  at: number;
}

const oct = (n: unknown) => (typeof n === "number" ? n.toString(8).padStart(3, "0") : "?");

/** What each event did to the filesystem (successful operations only). */
export function fsChangeOf(e: ExecutionEvent, at: number): FsChange | null {
  if (e.status !== "success") return null;
  const d = e.details;
  const path = typeof d.path === "string" ? d.path : "";
  switch (e.operation) {
    case "VFS_OPEN":
      if (d.created === true) return { path, kind: "created", at };
      if (d.truncated === true) return { path, kind: "modified", detail: "emptied before writing", at };
      return null;
    case "VFS_WRITE":
      return typeof d.target === "string" && d.target.startsWith("/") ? { path: d.target, kind: "modified", at } : null;
    case "VFS_MKDIR":
    case "VFS_MKDIR_P":
      return { path, kind: "made-dir", at };
    case "VFS_UNLINK":
    case "VFS_RMDIR":
      return { path, kind: "removed", at };
    case "VFS_RENAME":
      return typeof d.from === "string" && typeof d.to === "string" ? { path: d.to, kind: "moved", detail: d.from, at } : null;
    case "VFS_CHMOD":
      return { path, kind: "mode", detail: `${oct(d.before)} → ${oct(d.after)}`, at };
    case "VFS_UTIMES":
      return { path, kind: "touched", at };
    default:
      return null;
  }
}

/** Net changes up to the playhead, one entry per path (a later change of the same path replaces an earlier "modified"). */
export function fsChanges(events: ExecutionEvent[], playhead: number): FsChange[] {
  const out = new Map<string, FsChange>();
  events.slice(0, Math.max(0, playhead + 1)).forEach((e, i) => {
    const c = fsChangeOf(e, i);
    if (!c || !c.path) return;
    const prev = out.get(c.path);
    if (prev && prev.kind === "created" && c.kind === "modified") return; // creating then writing is just "created"
    if (prev && prev.kind === "created" && c.kind === "removed") {
      out.delete(c.path);
      return;
    }
    out.set(c.path, c);
  });
  return [...out.values()];
}

export const changeVerb: Record<FsChangeKind, string> = {
  created: "created",
  modified: "written",
  removed: "removed",
  moved: "moved here",
  mode: "permissions changed",
  touched: "timestamp updated",
  "made-dir": "directory created",
};

export interface EventChange {
  kind: "fs" | "fd" | "proc" | "pipe";
  text: string;
}

/** The concrete state changes one event caused, for the "what changed" chips. */
export function eventChanges(e: ExecutionEvent, at: number): EventChange[] {
  const out: EventChange[] = [];
  const d = e.details;
  const fc = fsChangeOf(e, at);
  if (fc) out.push({ kind: "fs", text: `${fc.path} ${changeVerb[fc.kind]}${fc.kind === "moved" ? ` (from ${fc.detail})` : fc.detail && fc.kind === "mode" ? ` (${fc.detail})` : ""}` });
  if (e.status !== "success") return out;
  switch (e.operation) {
    case "VFS_OPEN":
      if (typeof d.fd === "number") out.push({ kind: "fd", text: `fd ${d.fd} now refers to ${d.path}` });
      break;
    case "PIPE_CREATE":
      out.push({ kind: "pipe", text: `pipe#${d.pipe} created: read end fd ${d.rfd}, write end fd ${d.wfd}` });
      break;
    case "FD_DUP":
      if (typeof d.newfd === "number") out.push({ kind: "fd", text: `fd ${d.newfd} now points at ${d.target ?? "the same target as fd " + d.oldfd}` });
      break;
    case "FD_CLOSE":
    case "VFS_CLOSE":
      if (typeof d.fd === "number") out.push({ kind: "fd", text: `fd ${d.fd} closed` });
      break;
    case "PROC_SPAWN":
      out.push({ kind: "proc", text: `pid ${d.pid} created (${d.name})` });
      break;
    case "PROC_EXIT":
      out.push({ kind: "proc", text: `pid ${d.pid} exited${typeof d.exitCode === "number" ? ` with status ${d.exitCode}` : ""}` });
      break;
    case "PROC_REAP":
      out.push({ kind: "proc", text: `pid ${d.pid} reaped; its entry is gone` });
      break;
    default:
  }
  return out;
}

export interface Chapter {
  id: string;
  title: string;
  gist: string;
  indices: number[];
}

const CHAPTER_TEXT: Record<string, { title: string; gist: string }> = {
  parse: { title: "Reading your command", gist: "Split the line into words, find operators, expand variables." },
  validate: { title: "Checking it can run", gist: "Confirm the files, permissions and options make sense." },
  dispatch: { title: "Finding the program", gist: "Decide whether it is a built-in or an external command." },
  process: { title: "Creating processes", gist: "Set up the simulated processes, pipes and redirections." },
  execute: { title: "Doing the work", gist: "The command reads, writes and talks to the filesystem." },
  complete: { title: "Reporting the result", gist: "Clean up, collect the exit status, hand control back." },
};

/** Group events into the story chapters of an execution. Chapters repeat only if the stage order does. */
export function chaptersOf(events: ExecutionEvent[]): Chapter[] {
  const out: Chapter[] = [];
  events.forEach((e, i) => {
    const g = STAGES.find((s) => s.stages.includes(e.stage))?.id ?? "execute";
    const last = out[out.length - 1];
    if (last && last.id === g) last.indices.push(i);
    else out.push({ id: g, title: CHAPTER_TEXT[g]?.title ?? g, gist: CHAPTER_TEXT[g]?.gist ?? "", indices: [i] });
  });
  return out;
}

export interface Story {
  headline: string;
  points: string[];
  ok: boolean;
}

const plural = (n: number, w: string) => `${n} ${n === 1 ? w : w.endsWith("s") ? w + "es" : w + "s"}`;

/** "What happened" for a whole command, from its recorded events. */
export function narrate(t: Trace): Story {
  const ev = t.result.events;
  const code = t.result.exitCode;
  if (!t.parse.ok) return { ok: false, headline: "Nothing ran: the line has a syntax error.", points: [`The parser stopped with: ${t.parse.error}`, "A line that can't be parsed is rejected as a whole, so no command started and nothing changed (exit status 2)."] };
  const points: string[] = [];
  const names = t.commands;
  if (names.length === 0) return { ok: true, headline: "Nothing to run.", points: ["The line was empty or only set variables, so no command was dispatched."] };
  points.push(names.length > 1 ? `The shell parsed ${plural(names.length, "command")}: ${names.map((n) => `${n}`).join(", ")}.` : `The shell parsed one command: ${names[0]}.`);
  const spawns = ev.filter((e) => e.operation === "PROC_SPAWN" && e.status === "success").length;
  const pipes = ev.filter((e) => e.operation === "PIPE_CREATE" && e.status === "success");
  if (spawns > 0) points.push(`${plural(spawns, "simulated process")} ran${pipes.length ? `, connected by ${pipes.map((p) => `pipe#${p.details.pipe}`).join(" and ")}: the output of one became the input of the next` : ""}.`);
  else if (names.length > 0) points.push("It is a shell built-in, so it ran inside the shell itself with no new process.");
  const changes = fsChanges(ev, ev.length - 1);
  const shown = changes.slice(0, 4).map((c) => `${c.path} ${changeVerb[c.kind]}`);
  if (shown.length) points.push(`Filesystem: ${shown.join("; ")}${changes.length > 4 ? `; and ${changes.length - 4} more` : ""}.`);
  else if (ev.some((e) => e.operation === "VFS_READ" || e.operation === "VFS_READDIR")) points.push("It only read from the filesystem; nothing was changed.");
  const sig = ev.find((e) => e.operation === "PROC_SIGNAL" && e.status === "success");
  if (sig) points.push(`A process was ended by ${String(sig.details.signal ?? "a signal")}: ${String(sig.result)}.`);
  const failed = ev.find((e) => e.status === "error");
  if (failed) points.push(`First failure: ${failed.operation}: ${failed.result}. ${failed.failureCase}`);
  const headline = code === 0 ? "It worked (exit status 0)." : `It failed (exit status ${code}).`;
  return { ok: code === 0, headline, points };
}

import { create } from "zustand";
import { CHALLENGES } from "./data/challenges";
import { LEARNING_PATH, LESSONS, completesLesson } from "./data/lessons";
import { SCENARIOS } from "./data/scenarios";
import { Shell } from "./engine/shell";
import type { Trace } from "./engine/types";
import { HOME } from "./engine/vfs";
import { clearPersisted, loadPersisted, savePersisted } from "./persistence";

export type Route = "lab" | "errorlab" | "learn" | "reference" | "about";
export type InspectorTab = "event" | "processes" | "pipeline" | "descriptors" | "concept";

export interface TermEntry {
  id: number;
  kind: "cmd" | "out" | "err" | "status" | "sys";
  text: string;
  prompt?: string;
  traceId?: string;
  ok?: boolean;
}

export const MAX_ENTRIES = 600;
export const MAX_TRACES = 100;
const KNOWN = { challenges: new Set(CHALLENGES.map((c) => c.id)), scenarios: new Set(SCENARIOS.map((s) => s.id)), lessons: new Set(LESSONS.map((l) => l.id)) };

/** Where the user came from when they jumped into the Lab, so they can return to exactly that place. */
export type From = { kind: "lesson"; id: string } | { kind: "challenge"; id: string } | null;
export type LearnMode = "lessons" | "challenges";

const ADV_KEY = "shellscope.ui.advanced";
const readAdvanced = (): boolean => {
  try {
    return localStorage.getItem(ADV_KEY) === "1";
  } catch {
    return false;
  }
};

interface Store {
  shell: Shell;
  fsVersion: number;
  entries: TermEntry[];
  traces: Trace[];
  selectedTraceId: string | null;
  /** index of the last event "played" in the selected trace; -1 = before the first */
  playhead: number;
  running: boolean;
  route: Route;
  tab: InspectorTab;
  inspected: string[];
  challenges: string[];
  scenarios: string[];
  lessons: string[];
  answers: Record<string, string>;
  learnMode: LearnMode;
  lessonId: string;
  challengeId: string;
  from: From;
  /** show technical detail (syscall names, flags, raw data) everywhere */
  advanced: boolean;
  announcement: string;
  notice: string | null;
  storageWarning: string | null;

  run: (line: string) => Promise<void>;
  restartShell: () => void;
  resetSession: () => void;
  clearScreen: () => void;
  selectTrace: (id: string) => void;
  addTrace: (t: Trace) => void;
  setPlayhead: (i: number) => void;
  step: (delta: number) => void;
  setRoute: (r: Route) => void;
  setTab: (t: InspectorTab) => void;
  answer: (qid: string, option: string) => void;
  markScenario: (id: string) => void;
  dismissNotice: () => void;
  resetProgress: () => void;
  setLearnMode: (m: LearnMode) => void;
  openLesson: (id: string) => void;
  openChallenge: (id: string) => void;
  /** run an example from a lesson/challenge in the Lab and remember where to return */
  tryInLab: (cmd: string, from: From) => Promise<void>;
  goToLab: (from: From) => void;
  backToLearn: () => void;
  toggleAdvanced: () => void;
}

let nextId = 1;
const entry = (e: Omit<TermEntry, "id">): TermEntry => ({ id: nextId++, ...e });

export const promptFor = (sh: Shell): string => {
  const cwd = sh.session.cwd;
  const shown = cwd === HOME ? "~" : cwd.startsWith(HOME + "/") ? "~" + cwd.slice(HOME.length) : cwd;
  return `student@shellscope:${shown}$`;
};

const LEARNING_FIRST = LEARNING_PATH[0].lessons[0];
const loaded = loadPersisted(KNOWN);
const initialShell = loaded.state ? new Shell({ fs: loaded.state.fs, session: loaded.state.session, history: loaded.state.history }) : new Shell();

const welcome = (restored: boolean): TermEntry[] => [
  entry({ kind: "sys", text: "ShellScope: an OS laboratory. Every command runs on a simulated machine in your browser; nothing touches your computer." }),
  entry({ kind: "sys", text: restored ? "Restored your previous session. Type 'help' to list commands." : "Type 'help' to list commands, or try: ls -l | grep txt" }),
];

function evaluate(s: { traces: Trace[]; shell: Shell; inspected: string[]; answers: Record<string, string>; challenges: string[] }): string[] {
  const done = new Set(s.challenges);
  for (const c of CHALLENGES) if (!done.has(c.id)) {
    try {
      if (c.check({ traces: s.traces, shell: s.shell, inspected: s.inspected, answers: s.answers })) done.add(c.id);
    } catch {
      /* a failing check never breaks the app */
    }
  }
  return CHALLENGES.map((c) => c.id).filter((id) => done.has(id));
}

function persist(get: () => Store, set: (p: Partial<Store>) => void): void {
  const s = get();
  const r = savePersisted({ fs: s.shell.fs, session: s.shell.session, history: s.shell.history(), challenges: s.challenges, scenarios: s.scenarios, lessons: s.lessons, answers: s.answers });
  const msg = r.ok ? null : r.reason === "quota" || r.reason === "too-large" ? "Your browser's storage is full, so this session can't be saved. It keeps working, but will be lost on reload." : "Saving is unavailable in this browser (private mode or blocked storage). The session works but will not persist.";
  if (msg !== s.storageWarning) set({ storageWarning: msg });
}

export const useStore = create<Store>((set, get) => ({
  shell: initialShell,
  fsVersion: 0,
  entries: welcome(loaded.state !== null),
  traces: [],
  selectedTraceId: null,
  playhead: -1,
  running: false,
  route: "lab",
  tab: "event",
  inspected: [],
  challenges: loaded.state?.challenges ?? [],
  scenarios: loaded.state?.scenarios ?? [],
  lessons: loaded.state?.lessons ?? [],
  answers: loaded.state?.answers ?? {},
  learnMode: "lessons",
  lessonId: (LEARNING_FIRST),
  challengeId: CHALLENGES[0].id,
  from: null,
  advanced: readAdvanced(),
  announcement: "",
  notice: loaded.notice,
  storageWarning: null,

  run: async (line) => {
    const { shell } = get();
    if (get().running) return;
    const prompt = promptFor(shell);
    if (line.trim() === "") {
      set((s) => ({ entries: [...s.entries, entry({ kind: "cmd", text: "", prompt })].slice(-MAX_ENTRIES) }));
      return;
    }
    set({ running: true });
    await new Promise<void>((r) => setTimeout(r, 0)); // let the "running" state paint before the engine works
    let t: Trace;
    try {
      t = shell.run(line);
    } catch (e) {
      set((s) => ({ running: false, entries: [...s.entries, entry({ kind: "cmd", text: line, prompt }), entry({ kind: "err", text: `shellscope: internal error: ${e instanceof Error ? e.message : String(e)}` })].slice(-MAX_ENTRIES) }));
      return;
    }
    const added: TermEntry[] = [entry({ kind: "cmd", text: line, prompt, traceId: t.id })];
    for (const c of t.result.output) added.push(entry({ kind: c.stream === "out" ? "out" : "err", text: c.text.replace(/\n$/, "") }));
    if (t.result.outputTruncated) added.push(entry({ kind: "sys", text: "[output truncated at 16 KiB]" }));
    added.push(entry({ kind: "status", text: `exit status ${t.result.exitCode}`, ok: t.result.exitCode === 0 }));
    if (t.result.exited) added.push(entry({ kind: "sys", text: "The shell session ended. Choose “Restart shell” to continue." }));
    set((s) => {
      const traces = [...s.traces, t].slice(-MAX_TRACES);
      const entries = t.result.clear ? [] : [...s.entries, ...added].slice(-MAX_ENTRIES);
      const next = {
        running: false,
        traces,
        entries,
        selectedTraceId: t.id,
        playhead: t.result.events.length - 1,
        fsVersion: s.fsVersion + 1,
        announcement: t.parse.ok ? (t.result.exitCode === 0 ? `Command finished with status 0` : `Command failed with exit status ${t.result.exitCode}`) : "Syntax error: nothing was run",
      };
      const lessons = [...s.lessons];
      for (const l of LESSONS) if (!lessons.includes(l.id) && completesLesson(l, t.line, t.result.exitCode)) lessons.push(l.id);
      return { ...next, lessons, challenges: evaluate({ ...s, ...next }) };
    });
    persist(get, set);
  },

  restartShell: () => {
    get().shell.restart();
    set((s) => ({ entries: [...s.entries, entry({ kind: "sys", text: "New shell started (files were kept; variables reset)." })], fsVersion: s.fsVersion + 1 }));
    persist(get, set);
  },

  resetSession: () => {
    clearPersisted();
    const shell = new Shell();
    set({ shell, fsVersion: get().fsVersion + 1, entries: welcome(false), traces: [], selectedTraceId: null, playhead: -1, inspected: [], from: null, challenges: [], scenarios: [], lessons: [], answers: {}, announcement: "Session reset", notice: null });
    persist(get, set);
  },

  clearScreen: () => set({ entries: [] }),

  selectTrace: (id) => {
    const t = get().traces.find((x) => x.id === id);
    if (t) set({ selectedTraceId: id, playhead: t.result.events.length - 1 });
  },
  addTrace: (t) => {
    set((s) => ({ traces: [...s.traces, t].slice(-MAX_TRACES), selectedTraceId: t.id, playhead: t.result.events.length - 1, route: "lab" }));
  },
  setPlayhead: (i) => {
    const t = get().traces.find((x) => x.id === get().selectedTraceId);
    if (!t) return;
    set({ playhead: Math.max(-1, Math.min(i, t.result.events.length - 1)) });
  },
  step: (d) => get().setPlayhead(get().playhead + d),
  setRoute: (r) => set({ route: r }),
  setTab: (t) => {
    set((s) => {
      const inspected = t === "event" || s.inspected.includes(t) ? s.inspected : [...s.inspected, t];
      const next = { tab: t, inspected };
      return { ...next, challenges: evaluate({ ...s, ...next }) };
    });
    persist(get, set);
  },
  answer: (qid, opt) => {
    set((s) => {
      const answers = { ...s.answers, [qid]: opt };
      return { answers, challenges: evaluate({ ...s, answers }) };
    });
    persist(get, set);
  },
  markScenario: (id) => {
    if (get().scenarios.includes(id)) return;
    set((s) => ({ scenarios: [...s.scenarios, id] }));
    persist(get, set);
  },
  dismissNotice: () => set({ notice: null }),
  resetProgress: () => {
    set({ challenges: [], scenarios: [], lessons: [], answers: {}, inspected: [] });
    persist(get, set);
  },
  setLearnMode: (m) => set({ learnMode: m }),
  openLesson: (id) => set({ lessonId: id, learnMode: "lessons" }),
  openChallenge: (id) => set({ challengeId: id, learnMode: "challenges" }),
  tryInLab: async (cmd, from) => {
    set({ route: "lab", from });
    await get().run(cmd);
  },
  goToLab: (from) => set({ route: "lab", from }),
  backToLearn: () => {
    const f = get().from;
    if (f?.kind === "lesson") set({ route: "learn", learnMode: "lessons", lessonId: f.id, from: null });
    else if (f?.kind === "challenge") set({ route: "learn", learnMode: "challenges", challengeId: f.id, from: null });
    else set({ route: "learn", from: null });
  },
  toggleAdvanced: () => {
    const advanced = !get().advanced;
    set({ advanced });
    try {
      localStorage.setItem(ADV_KEY, advanced ? "1" : "0");
    } catch {
      /* a per-viewer convenience only */
    }
  },
}));

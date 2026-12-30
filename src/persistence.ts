import type { HistoryEntry } from "./engine/commands/core";
import { SessionState } from "./engine/session";
import { HOME, VirtualFileSystem } from "./engine/vfs";

export const STORAGE_KEY = "shellscope.session.v2";
const OLD_KEYS = ["shellscope.session.v1"];
export const MAX_SAVED_BYTES = 4_000_000;

export interface Persisted {
  fs: VirtualFileSystem;
  session: SessionState;
  history: HistoryEntry[];
  /** completed challenge ids */
  challenges: string[];
  /** Error Lab scenarios whose live verification passed */
  scenarios: string[];
  /** lessons completed (optional: older saves simply have none) */
  lessons?: string[];
  answers: Record<string, string>;
}

export interface LoadResult {
  state: Persisted | null;
  /** shown to the user when saved data was discarded */
  notice: string | null;
}

export type SaveResult = { ok: true } | { ok: false; reason: "quota" | "unavailable" | "too-large" };

interface StorageLike {
  getItem(k: string): string | null;
  setItem(k: string, v: string): void;
  removeItem(k: string): void;
}

function storage(): StorageLike | null {
  try {
    return (globalThis as { localStorage?: StorageLike }).localStorage ?? null;
  } catch {
    return null;
  }
}

const strList = (v: unknown, known?: Set<string>): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.length < 100 && (!known || known.has(x))) : []);

/** Validates saved data. Corrupted or incompatible data yields a notice and a fresh session, never an exception. */
export interface Known {
  challenges: Set<string>;
  scenarios: Set<string>;
  lessons?: Set<string>;
}

export function parsePersisted(raw: string | null, known: Known = { challenges: new Set(), scenarios: new Set() }): LoadResult {
  if (raw === null) return { state: null, notice: null };
  let data: Record<string, unknown>;
  try {
    const j = JSON.parse(raw) as unknown;
    if (typeof j !== "object" || j === null || Array.isArray(j)) throw new Error("not an object");
    data = j as Record<string, unknown>;
  } catch {
    return { state: null, notice: "Saved data was damaged and has been discarded. Starting a fresh session." };
  }
  if (data.v !== 2) return { state: null, notice: "Saved data came from an older version and has been discarded. Starting a fresh session." };
  const fs = VirtualFileSystem.fromJSON(data.fs);
  if (!fs) return { state: null, notice: "The saved filesystem failed validation and has been discarded. Starting a fresh session." };
  let session = SessionState.fromJSON(data.session);
  let notice: string | null = null;
  if (!session) {
    session = SessionState.initial();
    notice = "Saved shell state was invalid; variables were reset.";
  } else {
    const c = fs.stat(session.cwd);
    if (!c.ok || c.value.type !== "directory" || !session.cwd.startsWith("/")) {
      session.cwd = HOME;
      notice = "The saved working directory no longer exists; moved to your home directory.";
    }
  }
  const history: HistoryEntry[] = [];
  if (Array.isArray(data.history)) {
    for (const h of data.history.slice(-500)) {
      if (typeof h === "object" && h !== null && Number.isInteger((h as HistoryEntry).n) && (h as HistoryEntry).n > 0 && typeof (h as HistoryEntry).text === "string" && (h as HistoryEntry).text.length <= 2048) history.push({ n: (h as HistoryEntry).n, text: (h as HistoryEntry).text });
    }
  }
  const answers: Record<string, string> = {};
  if (typeof data.answers === "object" && data.answers !== null && !Array.isArray(data.answers)) {
    for (const [k, v] of Object.entries(data.answers as Record<string, unknown>)) if (typeof v === "string" && k.length < 60 && v.length < 60) answers[k] = v;
  }
  return {
    state: { fs, session, history, challenges: strList(data.challenges, known.challenges.size ? known.challenges : undefined), scenarios: strList(data.scenarios, known.scenarios.size ? known.scenarios : undefined), lessons: strList(data.lessons, known.lessons && known.lessons.size ? known.lessons : undefined), answers },
    notice,
  };
}

export function loadPersisted(known?: Known): LoadResult {
  const s = storage();
  if (!s) return { state: null, notice: null };
  try {
    let hadOld = false;
    for (const k of OLD_KEYS) if (s.getItem(k) !== null) {
      hadOld = true;
      s.removeItem(k);
    }
    const raw = s.getItem(STORAGE_KEY);
    const r = parsePersisted(raw, known);
    if (raw !== null && !r.state) s.removeItem(STORAGE_KEY);
    if (!r.state && !r.notice && hadOld) return { state: null, notice: "Saved data came from an older version and has been discarded. Starting a fresh session." };
    return r;
  } catch {
    return { state: null, notice: null };
  }
}

export function savePersisted(p: Persisted): SaveResult {
  const s = storage();
  if (!s) return { ok: false, reason: "unavailable" };
  let text: string;
  try {
    text = JSON.stringify({ v: 2, fs: p.fs.serialize(), session: p.session.serialize(), history: p.history, challenges: p.challenges, scenarios: p.scenarios, lessons: p.lessons ?? [], answers: p.answers });
  } catch {
    return { ok: false, reason: "unavailable" };
  }
  if (text.length > MAX_SAVED_BYTES) return { ok: false, reason: "too-large" };
  try {
    s.setItem(STORAGE_KEY, text);
    return { ok: true };
  } catch (e) {
    const err = e as { name?: string; code?: number };
    const quota = err?.name === "QuotaExceededError" || err?.name === "NS_ERROR_DOM_QUOTA_REACHED" || err?.code === 22 || err?.code === 1014;
    return { ok: false, reason: quota ? "quota" : "unavailable" };
  }
}

export function clearPersisted(): void {
  try {
    storage()?.removeItem(STORAGE_KEY);
  } catch {
    /* ignore */
  }
}

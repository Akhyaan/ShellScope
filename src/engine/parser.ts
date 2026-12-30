import { LimitError } from "./errors";

export const MAX_LINE = 2048;
export const MAX_PIPELINES = 32;
export const MAX_STAGES = 8;
export const MAX_WORDS = 128;
export const MAX_REDIRS = 8;
export const MAX_WORD = 4096;

export type Part =
  | { t: "lit"; s: string; quoted: boolean }
  | { t: "var"; name: string; quoted: boolean }
  | { t: "tilde" };

export interface Word {
  parts: Part[];
  raw: string;
  pos: number;
}

export interface Redir {
  /** descriptor being redirected */
  fd: number;
  kind: "in" | "out" | "append" | "dup";
  target?: Word;
  /** for kind "dup": the descriptor to copy (N>&M) */
  src?: number;
  raw: string;
  pos: number;
}

export interface Assignment {
  name: string;
  value: Word;
}

export interface Command {
  assigns: Assignment[];
  words: Word[];
  redirs: Redir[];
  raw: string;
}

export interface Pipeline {
  commands: Command[];
  raw: string;
}

export interface Ast {
  pipelines: Pipeline[];
}

export type ParseResult = { ok: true; ast: Ast } | { ok: false; error: string; position: number };

type Tok = { k: "word"; word: Word; end: number } | { k: "op"; op: ";" | "|" | "<" | ">" | ">>" | ">&"; pos: number; end: number; ionum?: number };

class SyntaxErr extends Error {
  constructor(
    msg: string,
    readonly position: number,
  ) {
    super(msg);
  }
}

const NAME_START = /[A-Za-z_]/;
const NAME_CHAR = /[A-Za-z0-9_]/;
const WORD_BREAK = new Set([" ", "\t", "\r", "\n", ";", "|", "&", "<", ">", "(", ")"]);

function lex(line: string): Tok[] {
  const toks: Tok[] = [];
  const n = line.length;
  let i = 0;
  let ionum: number | undefined;

  const dollar = (parts: Part[], quoted: boolean): void => {
    // line[i] === "$"
    const next = line[i + 1];
    if (next === "(") {
      throw new SyntaxErr(line[i + 2] === "(" ? "arithmetic expansion `$((...))` is not supported" : "command substitution `$(...)` is not supported", i);
    }
    if (next === "{") {
      const end = line.indexOf("}", i + 2);
      if (end === -1) throw new SyntaxErr("unterminated `${`", i);
      const name = line.slice(i + 2, end);
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) throw new SyntaxErr(`bad substitution: \`\${${name}}' (only \${NAME} is supported)`, i);
      parts.push({ t: "var", name, quoted });
      i = end + 1;
      return;
    }
    if (next !== undefined && NAME_START.test(next)) {
      let j = i + 1;
      while (j < n && NAME_CHAR.test(line[j])) j++;
      parts.push({ t: "var", name: line.slice(i + 1, j), quoted });
      i = j;
      return;
    }
    if (next === "?" || next === "$" || next === "0") {
      parts.push({ t: "var", name: next, quoted });
      i += 2;
      return;
    }
    parts.push({ t: "lit", s: "$", quoted });
    i++;
  };

  const readWord = (): Word => {
    const start = i;
    const parts: Part[] = [];
    let cur = "";
    const flush = () => {
      if (cur !== "") {
        parts.push({ t: "lit", s: cur, quoted: false });
        cur = "";
      }
    };
    while (i < n) {
      const c = line[i];
      if (WORD_BREAK.has(c)) break;
      if (c === "'") {
        const end = line.indexOf("'", i + 1);
        if (end === -1) throw new SyntaxErr("unterminated single quote", i);
        flush();
        parts.push({ t: "lit", s: line.slice(i + 1, end), quoted: true });
        i = end + 1;
      } else if (c === '"') {
        flush();
        const qstart = i;
        i++;
        let lit = "";
        const flushQ = () => {
          if (lit !== "") {
            parts.push({ t: "lit", s: lit, quoted: true });
            lit = "";
          }
        };
        let closed = false;
        while (i < n) {
          const d = line[i];
          if (d === '"') {
            closed = true;
            i++;
            break;
          }
          if (d === "\\" && i + 1 < n && (line[i + 1] === '"' || line[i + 1] === "\\" || line[i + 1] === "$" || line[i + 1] === "`")) {
            lit += line[i + 1];
            i += 2;
          } else if (d === "$") {
            flushQ();
            dollar(parts, true);
          } else if (d === "`") {
            throw new SyntaxErr("command substitution (backticks) is not supported", i);
          } else {
            lit += d;
            i++;
          }
        }
        if (!closed) throw new SyntaxErr("unterminated double quote", qstart);
        flushQ();
        if (parts.length === 0 || parts[parts.length - 1].t === "var") {
          // keep "" as an (empty) quoted argument
          if (line[qstart + 1] === '"') parts.push({ t: "lit", s: "", quoted: true });
        }
      } else if (c === "\\") {
        if (i + 1 >= n) throw new SyntaxErr("unexpected end of input after backslash", i);
        flush();
        parts.push({ t: "lit", s: line[i + 1], quoted: true });
        i += 2;
      } else if (c === "$") {
        flush();
        dollar(parts, false);
      } else if (c === "`") {
        throw new SyntaxErr("command substitution (backticks) is not supported", i);
      } else if (c === "*" || c === "?") {
        throw new SyntaxErr(`wildcard '${c}' is not supported: quote it (for example '*.txt') and use find -name for pattern matching`, i);
      } else if (c === "~" && i === start && parts.length === 0 && cur === "" && (i + 1 >= n || line[i + 1] === "/" || WORD_BREAK.has(line[i + 1]))) {
        parts.push({ t: "tilde" });
        i++;
      } else {
        cur += c;
        i++;
      }
    }
    flush();
    const raw = line.slice(start, i);
    if (raw.length > MAX_WORD) throw new SyntaxErr(`word too long (max ${MAX_WORD} characters)`, start);
    return { parts, raw, pos: start };
  };

  while (i < n) {
    const c = line[i];
    if (c === " " || c === "\t" || c === "\r") {
      i++;
      continue;
    }
    if (c === "\n") {
      const last = toks[toks.length - 1];
      if (last && !(last.k === "op" && last.op === ";")) toks.push({ k: "op", op: ";", pos: i, end: i + 1 });
      i++;
      continue;
    }
    if (c === "#") break; // comment: rest of line
    if (c === ";") {
      if (line[i + 1] === ";") throw new SyntaxErr("syntax error near unexpected token `;;'", i);
      toks.push({ k: "op", op: ";", pos: i, end: i + 1 });
      i++;
      continue;
    }
    if (c === "|") {
      if (line[i + 1] === "|") throw new SyntaxErr("'||' is not supported: chain commands with ';' or use a pipeline", i);
      toks.push({ k: "op", op: "|", pos: i, end: i + 1 });
      i++;
      continue;
    }
    if (c === "&") {
      if (line[i + 1] === "&") throw new SyntaxErr("'&&' is not supported: chain commands with ';'", i);
      if (line[i + 1] === ">") throw new SyntaxErr("'&>' is not supported: write '> file 2>&1' instead", i);
      throw new SyntaxErr("background jobs ('&') are not supported", i);
    }
    if (c === "(" || c === ")") throw new SyntaxErr("subshells and grouping with parentheses are not supported", i);
    if (c === "<") {
      if (line[i + 1] === "<") throw new SyntaxErr("here-documents ('<<') are not supported", i);
      if (line[i + 1] === "(") throw new SyntaxErr("process substitution is not supported", i);
      toks.push({ k: "op", op: "<", pos: i, end: i + 1, ionum });
      ionum = undefined;
      i++;
      continue;
    }
    if (c === ">") {
      let op: ">" | ">>" | ">&" = ">";
      let len = 1;
      if (line[i + 1] === ">") {
        op = ">>";
        len = 2;
      } else if (line[i + 1] === "&") {
        op = ">&";
        len = 2;
      }
      toks.push({ k: "op", op, pos: i, end: i + len, ionum });
      ionum = undefined;
      i += len;
      continue;
    }
    const w = readWord();
    const solo = w.parts.length === 1 && w.parts[0].t === "lit" && !w.parts[0].quoted ? w.parts[0].s : null;
    if (solo !== null && /^\d+$/.test(solo) && (line[i] === "<" || line[i] === ">")) {
      if (solo.length > 1 || Number(solo) > 9) throw new SyntaxErr(`invalid file descriptor '${solo}' (only 0-9 can be redirected)`, w.pos);
      ionum = Number(solo);
      continue;
    }
    toks.push({ k: "word", word: w, end: i });
  }
  return toks;
}

const ASSIGN = /^([A-Za-z_][A-Za-z0-9_]*)=/;

function asAssignment(w: Word): Assignment | null {
  const first = w.parts[0];
  if (!first || first.t !== "lit" || first.quoted) return null;
  const m = ASSIGN.exec(first.s);
  if (!m) return null;
  const rest = first.s.slice(m[0].length);
  const parts: Part[] = [...(rest !== "" ? [{ t: "lit" as const, s: rest, quoted: false }] : []), ...w.parts.slice(1)];
  return { name: m[1], value: { parts, raw: w.raw.slice(m[0].length), pos: w.pos + m[0].length } };
}

export function parseLine(line: string): ParseResult {
  if (line.length > MAX_LINE) return { ok: false, error: `input too long (max ${MAX_LINE} characters)`, position: MAX_LINE };
  if (line.includes("\0")) return { ok: false, error: "NUL byte in input", position: line.indexOf("\0") };
  try {
    const toks = lex(line);
    const pipelines: Pipeline[] = [];
    let cmds: Command[] = [];
    let cmd: Command = { assigns: [], words: [], redirs: [], raw: "" };
    let pStart = -1;
    let pEnd = 0;
    let cStart = -1;
    let cEnd = 0;
    let afterPipe = false;
    const isEmpty = (c: Command) => c.words.length === 0 && c.assigns.length === 0 && c.redirs.length === 0;
    const unexpected = (t: string, pos: number): never => {
      throw new SyntaxErr(`syntax error near unexpected token \`${t}'`, pos);
    };
    const closeCmd = () => {
      cmd.raw = line.slice(cStart, cEnd);
      cmds.push(cmd);
      cmd = { assigns: [], words: [], redirs: [], raw: "" };
      cStart = -1;
    };
    const closePipeline = () => {
      if (pipelines.length >= MAX_PIPELINES) throw new SyntaxErr(`too many commands in one line (max ${MAX_PIPELINES})`, pStart);
      if (cmds.length > MAX_STAGES) throw new SyntaxErr(`too many pipeline stages (max ${MAX_STAGES})`, pStart);
      pipelines.push({ commands: cmds, raw: line.slice(pStart, pEnd) });
      cmds = [];
      pStart = -1;
    };

    for (let ti = 0; ti < toks.length; ti++) {
      const t = toks[ti];
      if (t.k === "word") {
        if (pStart < 0) pStart = t.word.pos;
        if (cStart < 0) cStart = t.word.pos;
        pEnd = t.end;
        cEnd = t.end;
        afterPipe = false;
        const a = cmd.words.length === 0 ? asAssignment(t.word) : null;
        if (a) cmd.assigns.push(a);
        else {
          if (cmd.words.length >= MAX_WORDS) throw new SyntaxErr(`too many words in one command (max ${MAX_WORDS})`, t.word.pos);
          cmd.words.push(t.word);
        }
        continue;
      }
      if (t.op === ";") {
        if (isEmpty(cmd)) {
          if (cmds.length === 0) return unexpected(";", t.pos);
          return unexpected(";", t.pos); // `a | ;`
        }
        closeCmd();
        closePipeline();
        afterPipe = false;
        continue;
      }
      if (t.op === "|") {
        if (isEmpty(cmd)) return unexpected("|", t.pos);
        if (pStart < 0) pStart = t.pos;
        closeCmd();
        afterPipe = true;
        pEnd = t.end;
        continue;
      }
      // redirection operators
      if (pStart < 0) pStart = t.pos;
      if (cStart < 0) cStart = t.pos;
      const nxt = toks[ti + 1];
      if (!nxt || nxt.k !== "word") {
        throw new SyntaxErr(`missing file name after \`${t.op}'${nxt ? ` (found \`${nxt.op}')` : ""}`, t.pos);
      }
      ti++;
      pEnd = nxt.end;
      cEnd = nxt.end;
      afterPipe = false;
      if (cmd.redirs.length >= MAX_REDIRS) throw new SyntaxErr(`too many redirections (max ${MAX_REDIRS})`, t.pos);
      const raw = line.slice(t.pos, nxt.end);
      if (t.op === ">&") {
        const lit = nxt.word.parts.length === 1 && nxt.word.parts[0].t === "lit" ? (nxt.word.parts[0] as { s: string }).s : "";
        if (!/^[0-9]$/.test(lit)) throw new SyntaxErr(`invalid descriptor after \`>&' (expected a single digit such as 2>&1), got '${nxt.word.raw}'`, nxt.word.pos);
        cmd.redirs.push({ fd: t.ionum ?? 1, kind: "dup", src: Number(lit), raw, pos: t.pos });
      } else if (t.op === "<") {
        cmd.redirs.push({ fd: t.ionum ?? 0, kind: "in", target: nxt.word, raw, pos: t.pos });
      } else {
        cmd.redirs.push({ fd: t.ionum ?? 1, kind: t.op === ">>" ? "append" : "out", target: nxt.word, raw, pos: t.pos });
      }
    }
    if (!isEmpty(cmd)) {
      closeCmd();
      closePipeline();
    } else if (afterPipe || cmds.length > 0) {
      throw new SyntaxErr("unexpected end of input after `|'", line.length);
    }
    return { ok: true, ast: { pipelines } };
  } catch (e) {
    if (e instanceof SyntaxErr) return { ok: false, error: e.message, position: e.position };
    throw e;
  }
}

// ---------------------------------------------------------------------------------------------
// Expansion
// ---------------------------------------------------------------------------------------------

export interface ExpandEnv {
  get(name: string): string | undefined;
  lastStatus: number;
  shellPid: number;
  home: string;
}

/** Expands variables and `~` in a word. There is no word splitting or globbing: the result is one argument. */
export function expandWord(w: Word, env: ExpandEnv): { text: string; changed: boolean } {
  let out = "";
  let changed = false;
  for (const p of w.parts) {
    if (p.t === "lit") out += p.s;
    else if (p.t === "tilde") {
      out += env.home;
      changed = true;
    } else {
      changed = true;
      if (p.name === "?") out += String(env.lastStatus);
      else if (p.name === "$") out += String(env.shellPid);
      else if (p.name === "0") out += "shellscope";
      else out += env.get(p.name) ?? "";
    }
    if (out.length > MAX_WORD) throw new LimitError("word", `expanded word too long (max ${MAX_WORD} characters)`);
  }
  return { text: out, changed };
}

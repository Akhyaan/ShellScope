// A small POSIX-style regular-expression engine (BRE / ERE / fixed strings) used by grep.
// It compiles to an NFA and simulates it, so matching is O(text * program) with no catastrophic backtracking,
// and it charges a shared step budget so no pattern can hang the page. User patterns are never passed to RegExp.

import { LimitError } from "./errors";

type Assertion = "bol" | "eol" | "wordb" | "wbeg" | "wend" | "notwordb_before" | "notwordb_after";

type Node =
  | { t: "empty" }
  | { t: "char"; c: number }
  | { t: "any" }
  | { t: "class"; neg: boolean; ranges: [number, number][]; named: string[] }
  | { t: "cat"; a: Node[] }
  | { t: "alt"; a: Node[] }
  | { t: "rep"; n: Node; min: number; max: number }
  | { t: "assert"; k: Assertion };

type Inst =
  | { op: "char"; c: number }
  | { op: "any" }
  | { op: "class"; neg: boolean; ranges: [number, number][]; named: string[] }
  | { op: "split"; x: number; y: number }
  | { op: "jmp"; x: number }
  | { op: "assert"; k: Assertion }
  | { op: "match" };

export interface RegexOptions {
  extended: boolean;
  fixed: boolean;
  icase: boolean;
  word: boolean;
  line: boolean;
}

export interface Budget {
  use(n: number): void;
}

const MAX_PROG = 20000;
const MAX_REP = 255;
export const MAX_PATTERN = 512;

const isWordCp = (c: number): boolean => /[\p{L}\p{N}_]/u.test(String.fromCodePoint(c));

const NAMED: Record<string, (ch: string) => boolean> = {
  alpha: (c) => /\p{L}/u.test(c),
  digit: (c) => /[0-9]/.test(c),
  alnum: (c) => /[\p{L}\p{N}]/u.test(c),
  upper: (c) => /\p{Lu}/u.test(c),
  lower: (c) => /\p{Ll}/u.test(c),
  space: (c) => /\s/.test(c),
  blank: (c) => c === " " || c === "\t",
  punct: (c) => /[!-/:-@[-`{-~]/.test(c),
  xdigit: (c) => /[0-9A-Fa-f]/.test(c),
  word: (c) => /[\p{L}\p{N}_]/u.test(c),
  notword: (c) => !/[\p{L}\p{N}_]/u.test(c),
  notspace: (c) => !/\s/.test(c),
};

class ParseError extends Error {}

class RegexParser {
  private s: number[];
  private i = 0;
  constructor(
    pattern: string,
    private ere: boolean,
  ) {
    this.s = Array.from(pattern).map((c) => c.codePointAt(0)!);
  }
  private peek(o = 0): number | undefined {
    return this.s[this.i + o];
  }
  private isCh(c: number | undefined, ch: string): boolean {
    return c === ch.codePointAt(0);
  }

  parse(): Node {
    const n = this.alt(0);
    if (this.i < this.s.length) throw new ParseError("Unmatched ) or \\)");
    return n;
  }

  private atAltEnd(depth: number): boolean {
    const c = this.peek();
    if (c === undefined) return true;
    if (this.ere) return this.isCh(c, "|") || (this.isCh(c, ")") && depth > 0);
    return this.isCh(c, "\\") && (this.isCh(this.peek(1), "|") || (this.isCh(this.peek(1), ")") && depth > 0));
  }

  private alt(depth: number): Node {
    const branches: Node[] = [this.cat(depth)];
    for (;;) {
      const c = this.peek();
      if (c === undefined) break;
      if (this.ere && this.isCh(c, "|")) {
        this.i++;
        branches.push(this.cat(depth));
      } else if (!this.ere && this.isCh(c, "\\") && this.isCh(this.peek(1), "|")) {
        this.i += 2;
        branches.push(this.cat(depth));
      } else break;
    }
    return branches.length === 1 ? branches[0] : { t: "alt", a: branches };
  }

  private cat(depth: number): Node {
    const items: Node[] = [];
    let start = true;
    while (!this.atAltEnd(depth)) {
      const atom = this.atom(depth, start);
      start = false;
      items.push(this.quantifiers(atom));
    }
    return items.length === 0 ? { t: "empty" } : items.length === 1 ? items[0] : { t: "cat", a: items };
  }

  private interval(): [number, number] | null {
    // at the char after '{' (ERE) or after '\{' (BRE); returns bounds and consumes through the closing brace
    const save = this.i;
    let j = this.i;
    const num = (): number | null => {
      let d = "";
      while (j < this.s.length && this.s[j] >= 48 && this.s[j] <= 57) d += String.fromCharCode(this.s[j++]);
      return d === "" ? null : Number(d);
    };
    const lo = num();
    let hi: number | null = lo;
    let comma = false;
    if (this.s[j] === 44) {
      comma = true;
      j++;
      hi = num();
    }
    const closeOk = this.ere ? this.s[j] === 125 : this.s[j] === 92 && this.s[j + 1] === 125;
    if (lo === null && !(comma && hi !== null) || !closeOk) {
      this.i = save;
      return null;
    }
    j += this.ere ? 1 : 2;
    this.i = j;
    const min = lo ?? 0;
    const max = comma ? (hi ?? Infinity) : (lo as number);
    if (max < min) throw new ParseError("Invalid content of \\{\\}");
    if (min > MAX_REP || (max !== Infinity && max > MAX_REP)) throw new ParseError("Regular expression too big");
    return [min, max];
  }

  private quantifiers(atom: Node): Node {
    let n = atom;
    for (;;) {
      const c = this.peek();
      if (c === undefined) return n;
      if (this.isCh(c, "*")) {
        this.i++;
        n = { t: "rep", n, min: 0, max: Infinity };
      } else if (this.ere && this.isCh(c, "+")) {
        this.i++;
        n = { t: "rep", n, min: 1, max: Infinity };
      } else if (this.ere && this.isCh(c, "?")) {
        this.i++;
        n = { t: "rep", n, min: 0, max: 1 };
      } else if (!this.ere && this.isCh(c, "\\") && this.isCh(this.peek(1), "+")) {
        this.i += 2;
        n = { t: "rep", n, min: 1, max: Infinity };
      } else if (!this.ere && this.isCh(c, "\\") && this.isCh(this.peek(1), "?")) {
        this.i += 2;
        n = { t: "rep", n, min: 0, max: 1 };
      } else if (this.ere && this.isCh(c, "{")) {
        this.i++;
        const iv = this.interval();
        if (!iv) {
          this.i--;
          return n;
        }
        n = { t: "rep", n, min: iv[0], max: iv[1] };
      } else if (!this.ere && this.isCh(c, "\\") && this.isCh(this.peek(1), "{")) {
        this.i += 2;
        const iv = this.interval();
        if (!iv) throw new ParseError("Invalid preceding regular expression");
        n = { t: "rep", n, min: iv[0], max: iv[1] };
      } else return n;
    }
  }

  private bracket(): Node {
    // after '['
    let neg = false;
    if (this.isCh(this.peek(), "^")) {
      neg = true;
      this.i++;
    }
    const ranges: [number, number][] = [];
    const named: string[] = [];
    let first = true;
    for (;;) {
      const c = this.peek();
      if (c === undefined) throw new ParseError("Unmatched [, [^, [:, [., or [=");
      if (this.isCh(c, "]") && !first) {
        this.i++;
        break;
      }
      first = false;
      if (this.isCh(c, "[") && this.isCh(this.peek(1), ":")) {
        let j = this.i + 2;
        let name = "";
        while (j < this.s.length && !(this.s[j] === 58 && this.s[j + 1] === 93)) name += String.fromCodePoint(this.s[j++]);
        if (j >= this.s.length) throw new ParseError("Unmatched [, [^, [:, [., or [=");
        if (!NAMED[name]) throw new ParseError("Invalid character class name");
        named.push(name);
        this.i = j + 2;
        continue;
      }
      this.i++;
      if (this.isCh(this.peek(), "-") && this.peek(1) !== undefined && !this.isCh(this.peek(1), "]")) {
        const hi = this.peek(1)!;
        if (hi < c) throw new ParseError("Invalid range end");
        ranges.push([c, hi]);
        this.i += 2;
      } else ranges.push([c, c]);
    }
    return { t: "class", neg, ranges, named };
  }

  private atom(depth: number, atStart: boolean): Node {
    const c = this.peek()!;
    this.i++;
    const ch = String.fromCodePoint(c);
    if (ch === ".") return { t: "any" };
    if (ch === "[") return this.bracket();
    if (ch === "^") {
      if (this.ere || atStart) return { t: "assert", k: "bol" };
      return { t: "char", c };
    }
    if (ch === "$") {
      if (this.ere || this.atAltEnd(depth)) return { t: "assert", k: "eol" };
      return { t: "char", c };
    }
    if (ch === "*" && atStart) return { t: "char", c };
    if (this.ere) {
      if (ch === "(") {
        const inner = this.alt(depth + 1);
        if (!this.isCh(this.peek(), ")")) throw new ParseError("Unmatched ( or \\(");
        this.i++;
        return inner;
      }
      if (ch === ")") throw new ParseError("Unmatched ) or \\)");
      if ((ch === "+" || ch === "?") && atStart) return { t: "char", c };
    }
    if (ch === "\\") {
      const d = this.peek();
      if (d === undefined) throw new ParseError("Trailing backslash");
      this.i++;
      const e = String.fromCodePoint(d);
      if (!this.ere && e === "(") {
        const inner = this.alt(depth + 1);
        if (!(this.isCh(this.peek(), "\\") && this.isCh(this.peek(1), ")"))) throw new ParseError("Unmatched ( or \\(");
        this.i += 2;
        return inner;
      }
      if (!this.ere && e === ")") throw new ParseError("Unmatched ) or \\)");
      if (e === "w") return { t: "class", neg: false, ranges: [], named: ["word"] };
      if (e === "W") return { t: "class", neg: false, ranges: [], named: ["notword"] };
      if (e === "s") return { t: "class", neg: false, ranges: [], named: ["space"] };
      if (e === "S") return { t: "class", neg: false, ranges: [], named: ["notspace"] };
      if (e === "b") return { t: "assert", k: "wordb" };
      if (e === "<") return { t: "assert", k: "wbeg" };
      if (e === ">") return { t: "assert", k: "wend" };
      if (e >= "1" && e <= "9") throw new ParseError("back-references are not supported");
      return { t: "char", c: d };
    }
    return { t: "char", c };
  }
}

function fixedNode(p: string): Node {
  const cs = Array.from(p).map((c) => ({ t: "char" as const, c: c.codePointAt(0)! }));
  return cs.length === 0 ? { t: "empty" } : cs.length === 1 ? cs[0] : { t: "cat", a: cs };
}

function emit(n: Node, prog: Inst[]): void {
  if (prog.length > MAX_PROG) throw new ParseError("Regular expression too big");
  switch (n.t) {
    case "empty":
      return;
    case "char":
      prog.push({ op: "char", c: n.c });
      return;
    case "any":
      prog.push({ op: "any" });
      return;
    case "class":
      prog.push({ op: "class", neg: n.neg, ranges: n.ranges, named: n.named });
      return;
    case "assert":
      prog.push({ op: "assert", k: n.k });
      return;
    case "cat":
      for (const x of n.a) emit(x, prog);
      return;
    case "alt": {
      const jumps: number[] = [];
      for (let k = 0; k < n.a.length; k++) {
        if (k < n.a.length - 1) {
          const split = prog.length;
          prog.push({ op: "split", x: split + 1, y: -1 });
          emit(n.a[k], prog);
          jumps.push(prog.length);
          prog.push({ op: "jmp", x: -1 });
          (prog[split] as { y: number }).y = prog.length;
        } else emit(n.a[k], prog);
      }
      for (const j of jumps) (prog[j] as { x: number }).x = prog.length;
      return;
    }
    case "rep": {
      for (let k = 0; k < n.min; k++) emit(n.n, prog);
      if (n.max === Infinity) {
        const split = prog.length;
        prog.push({ op: "split", x: split + 1, y: -1 });
        emit(n.n, prog);
        prog.push({ op: "jmp", x: split });
        (prog[split] as { y: number }).y = prog.length;
      } else {
        const splits: number[] = [];
        for (let k = n.min; k < n.max; k++) {
          splits.push(prog.length);
          prog.push({ op: "split", x: prog.length + 1, y: -1 });
          emit(n.n, prog);
        }
        for (const s of splits) (prog[s] as { y: number }).y = prog.length;
      }
      return;
    }
  }
}

export interface CompiledRegex {
  /** does the line contain a match? */
  test(text: string): boolean;
  /** leftmost-longest match at or after code-point index `from` */
  find(text: string, from?: number): { start: number; end: number } | null;
}

export function compileRegex(patterns: string[], o: RegexOptions, budget: Budget): { ok: true; re: CompiledRegex } | { ok: false; error: string } {
  try {
    for (const p of patterns) if (p.length > MAX_PATTERN) throw new ParseError("pattern too long");
    const nodes = patterns.map((p) => (o.fixed ? fixedNode(p) : new RegexParser(p, o.extended).parse()));
    let ast: Node = nodes.length === 1 ? nodes[0] : { t: "alt", a: nodes };
    if (o.line) ast = { t: "cat", a: [{ t: "assert", k: "bol" }, ast, { t: "assert", k: "eol" }] };
    else if (o.word) ast = { t: "cat", a: [{ t: "assert", k: "notwordb_before" }, ast, { t: "assert", k: "notwordb_after" }] };
    const prog: Inst[] = [];
    emit(ast, prog);
    prog.push({ op: "match" });
    return { ok: true, re: new Matcher(prog, o.icase, budget) };
  } catch (e) {
    if (e instanceof ParseError) return { ok: false, error: e.message };
    throw e;
  }
}

class Matcher implements CompiledRegex {
  private mark: Uint32Array;
  private gen = 0;
  constructor(
    private prog: Inst[],
    private icase: boolean,
    private budget: Budget,
  ) {
    this.mark = new Uint32Array(prog.length);
  }

  private lc(c: number): number {
    if (!this.icase) return c;
    const l = String.fromCodePoint(c).toLowerCase();
    return l.codePointAt(0)!;
  }

  private charMatches(inst: Inst, c: number): boolean {
    if (inst.op === "any") return true;
    if (inst.op === "char") return this.icase ? this.lc(inst.c) === this.lc(c) : inst.c === c;
    if (inst.op !== "class") return false;
    const variants = this.icase ? [c, this.lc(c), String.fromCodePoint(c).toUpperCase().codePointAt(0)!] : [c];
    let hit = false;
    outer: for (const v of variants) {
      for (const [lo, hi] of inst.ranges) if (v >= lo && v <= hi) {
        hit = true;
        break outer;
      }
      const ch = String.fromCodePoint(v);
      for (const nm of inst.named) if (NAMED[nm](ch)) {
        hit = true;
        break outer;
      }
    }
    return hit !== inst.neg;
  }

  private assertOk(k: Assertion, t: number[], pos: number): boolean {
    const prevW = pos > 0 && isWordCp(t[pos - 1]);
    const nextW = pos < t.length && isWordCp(t[pos]);
    switch (k) {
      case "bol":
        return pos === 0;
      case "eol":
        return pos === t.length;
      case "wordb":
        return prevW !== nextW;
      case "wbeg":
        return !prevW && nextW;
      case "wend":
        return prevW && !nextW;
      case "notwordb_before":
        return !prevW;
      case "notwordb_after":
        return !nextW;
    }
  }

  /** add pc and its epsilon closure at text position pos */
  private add(list: number[], pc0: number, t: number[], pos: number): void {
    const stack = [pc0];
    while (stack.length) {
      const pc = stack.pop()!;
      if (this.mark[pc] === this.gen) continue;
      this.mark[pc] = this.gen;
      const inst = this.prog[pc];
      if (inst.op === "jmp") stack.push(inst.x);
      else if (inst.op === "split") {
        stack.push(inst.y);
        stack.push(inst.x);
      } else if (inst.op === "assert") {
        if (this.assertOk(inst.k, t, pos)) stack.push(pc + 1);
      } else list.push(pc);
    }
  }

  private run(t: number[], start: number, unanchored: boolean): number {
    // returns the longest match end from `start` (anchored), or any-match position for unanchored mode (-1 if none)
    let clist: number[] = [];
    let nlist: number[] = [];
    let last = -1;
    let work = 0;
    this.gen++;
    this.add(clist, 0, t, start);
    for (let pos = start; ; pos++) {
      for (const pc of clist) if (this.prog[pc].op === "match") {
        last = pos;
        if (unanchored) return pos;
      }
      if (pos >= t.length || clist.length === 0 && !unanchored) break;
      this.gen++;
      nlist = [];
      const c = t[pos];
      for (const pc of clist) {
        const inst = this.prog[pc];
        if ((inst.op === "char" || inst.op === "any" || inst.op === "class") && this.charMatches(inst, c)) this.add(nlist, pc + 1, t, pos + 1);
      }
      if (unanchored) this.add(nlist, 0, t, pos + 1);
      work += clist.length + 1;
      if (work >= 512) {
        this.budget.use(work);
        work = 0;
      }
      clist = nlist;
    }
    this.budget.use(work + 1);
    return last;
  }

  test(text: string): boolean {
    return this.run(Array.from(text).map((c) => c.codePointAt(0)!), 0, true) >= 0;
  }

  find(text: string, from = 0): { start: number; end: number } | null {
    const t = Array.from(text).map((c) => c.codePointAt(0)!);
    for (let s = from; s <= t.length; s++) {
      const e = this.run(t, s, false);
      if (e >= 0) return { start: s, end: e };
      this.budget.use(1);
    }
    return null;
  }
}

export { LimitError };

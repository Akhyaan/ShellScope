// Shell-style glob matching for find -name (supports * ? [set] [!set] and backslash escapes). Linear-time-ish, no RegExp.

type Item = { t: "lit"; c: string } | { t: "any" } | { t: "star" } | { t: "set"; neg: boolean; ranges: [string, string][] };

function compile(pattern: string): Item[] {
  const items: Item[] = [];
  const cs = Array.from(pattern);
  for (let i = 0; i < cs.length; i++) {
    const c = cs[i];
    if (c === "*") {
      if (items[items.length - 1]?.t !== "star") items.push({ t: "star" });
    } else if (c === "?") items.push({ t: "any" });
    else if (c === "\\" && i + 1 < cs.length) items.push({ t: "lit", c: cs[++i] });
    else if (c === "[") {
      let j = i + 1;
      let neg = false;
      if (cs[j] === "!" || cs[j] === "^") {
        neg = true;
        j++;
      }
      const ranges: [string, string][] = [];
      let first = true;
      let closed = false;
      while (j < cs.length) {
        if (cs[j] === "]" && !first) {
          closed = true;
          break;
        }
        first = false;
        if (cs[j + 1] === "-" && j + 2 < cs.length && cs[j + 2] !== "]") {
          ranges.push([cs[j], cs[j + 2]]);
          j += 3;
        } else {
          ranges.push([cs[j], cs[j]]);
          j++;
        }
      }
      if (closed) {
        items.push({ t: "set", neg, ranges });
        i = j;
      } else items.push({ t: "lit", c: "[" });
    } else items.push({ t: "lit", c });
  }
  return items;
}

function itemMatches(it: Item, ch: string, icase: boolean): boolean {
  if (it.t === "any") return true;
  const eq = (a: string, b: string) => (icase ? a.toLowerCase() === b.toLowerCase() : a === b);
  if (it.t === "lit") return eq(it.c, ch);
  if (it.t === "set") {
    const cp = ch.codePointAt(0)!;
    let hit = false;
    for (const [lo, hi] of it.ranges) {
      const l = lo.codePointAt(0)!;
      const h = hi.codePointAt(0)!;
      if ((cp >= l && cp <= h) || (icase && (ch.toLowerCase().codePointAt(0)! >= l && ch.toLowerCase().codePointAt(0)! <= h || ch.toUpperCase().codePointAt(0)! >= l && ch.toUpperCase().codePointAt(0)! <= h))) {
        hit = true;
        break;
      }
    }
    return hit !== it.neg;
  }
  return false;
}

export function matchGlob(pattern: string, text: string, icase = false): boolean {
  const items = compile(pattern);
  const t = Array.from(text);
  let pi = 0;
  let ti = 0;
  let starPi = -1;
  let starTi = 0;
  while (ti < t.length) {
    const it = items[pi];
    if (it && it.t === "star") {
      starPi = pi++;
      starTi = ti;
    } else if (it && itemMatches(it, t[ti], icase)) {
      pi++;
      ti++;
    } else if (starPi >= 0) {
      pi = starPi + 1;
      ti = ++starTi;
    } else return false;
  }
  while (items[pi]?.t === "star") pi++;
  return pi === items.length;
}

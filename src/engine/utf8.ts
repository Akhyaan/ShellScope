// UTF-8 helpers. File contents are JS strings; sizes and byte-oriented operations are computed in UTF-8.

export function byteLength(s: string): number {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
      const d = s.charCodeAt(i + 1);
      if (d >= 0xdc00 && d <= 0xdfff) {
        n += 4;
        i++;
      } else n += 3;
    } else n += 3;
  }
  return n;
}

/** Longest prefix of `s` that is at most `max` bytes, never splitting a character. */
export function takeBytes(s: string, max: number): string {
  if (max <= 0) return "";
  let n = 0;
  let i = 0;
  while (i < s.length) {
    const c = s.charCodeAt(i);
    let w = 1;
    let units = 1;
    if (c >= 0x80 && c < 0x800) w = 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length && s.charCodeAt(i + 1) >= 0xdc00 && s.charCodeAt(i + 1) <= 0xdfff) {
      w = 4;
      units = 2;
    } else if (c >= 0x800) w = 3;
    if (n + w > max) break;
    n += w;
    i += units;
  }
  return s.slice(0, i);
}

/** Longest suffix of `s` that is at most `max` bytes, never splitting a character. */
export function takeLastBytes(s: string, max: number): string {
  if (max <= 0) return "";
  let n = 0;
  let i = s.length;
  while (i > 0) {
    const c = s.charCodeAt(i - 1);
    let w = 1;
    let units = 1;
    if (c >= 0xdc00 && c <= 0xdfff && i - 2 >= 0 && s.charCodeAt(i - 2) >= 0xd800 && s.charCodeAt(i - 2) <= 0xdbff) {
      w = 4;
      units = 2;
    } else if (c >= 0x800) w = 3;
    else if (c >= 0x80) w = 2;
    if (n + w > max) break;
    n += w;
    i -= units;
  }
  return s.slice(i);
}

export const isAscii = (s: string): boolean => {
  for (let i = 0; i < s.length; i++) if (s.charCodeAt(i) > 0x7f) return false;
  return true;
};

/** Number of Unicode code points (what `wc -m` counts). */
export function codePointCount(s: string): number {
  let n = 0;
  for (const _ of s) {
    void _;
    n++;
  }
  return n;
}

/** Split text into lines, keeping the information whether the last line ended with a newline. */
export function splitLines(text: string): { lines: string[]; endsWithNewline: boolean } {
  if (text === "") return { lines: [], endsWithNewline: true };
  const endsWithNewline = text.endsWith("\n");
  const body = endsWithNewline ? text.slice(0, -1) : text;
  return { lines: body.split("\n"), endsWithNewline };
}

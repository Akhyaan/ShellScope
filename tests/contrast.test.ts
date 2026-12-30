import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const css = readFileSync("src/styles.css", "utf8");
const tok = (n: string) => new RegExp(`--${n}:\\s*(#[0-9a-fA-F]{6})`).exec(css)![1];
const lum = (hex: string) => {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
};
const ratio = (a: string, b: string) => {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};

describe("WCAG AA contrast of the colour tokens", () => {
  for (const bg of ["bg", "panel", "panel-2", "sel"]) {
    for (const fg of ["text", "muted", "green", "amber", "red", "blue"]) {
      it(`${fg} on ${bg} >= 4.5:1`, () => expect(ratio(tok(fg), tok(bg))).toBeGreaterThanOrEqual(4.5));
    }
  }
  it("focus outline (blue) on bg >= 3:1", () => expect(ratio(tok("blue"), tok("bg"))).toBeGreaterThanOrEqual(3));
  it("respects reduced motion and has a small-screen layout", () => {
    expect(css).toContain("prefers-reduced-motion: reduce");
    expect(css).toContain("max-width: 700px");
  });
});

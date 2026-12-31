import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, test } from "vitest";

const css = readFileSync(join(process.cwd(), "src/app/globals.css"), "utf8");

describe("globals.css theme wiring", () => {
  test("dark palettes apply to a nested [data-mode] under html.dark", () => {
    // The board sets data-mode on <main>, not <html> — the dark rules must
    // use a descendant combinator, not only the .dark[data-mode] compound.
    for (const mode of ["rpg", "anime", "arcade"]) {
      expect(css).toContain(`.dark [data-mode="${mode}"]`);
      expect(css).toContain(`[data-mode="${mode}"]`);
    }
  });

  test("light and dark token sets both exist with matched color-scheme", () => {
    expect(css).toContain("color-scheme: light");
    expect(css).toContain("color-scheme: dark");
    expect(css).toContain("--background: oklch(1 0 0)");
    expect(css).toContain("--background: oklch(0.145 0 0)");
  });
});

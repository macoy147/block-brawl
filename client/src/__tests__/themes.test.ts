import { describe, expect, it } from "vitest";
import type { PieceType } from "@block-brawl/shared";
import {
  DEFAULT_THEME_ID,
  THEMES,
  THEME_ORDER,
  getTheme,
  resolveThemeId,
  themeBgCss,
} from "../theme/themes.js";

const ALL_PIECES: PieceType[] = ["I", "O", "T", "S", "Z", "J", "L"];
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

describe("theme registry", () => {
  it("contains all five distinct themes in THEME_ORDER", () => {
    expect(THEME_ORDER).toEqual([
      "obsidian",
      "skyline",
      "pop-ink",
      "synth-grid",
      "pocket-mono",
    ]);
    expect(Object.keys(THEMES)).toHaveLength(THEME_ORDER.length);
  });

  it("gives every theme valid 4-swatch preview and 7-piece hex palettes", () => {
    for (const id of THEME_ORDER) {
      const theme = THEMES[id];
      expect(theme.id).toBe(id);
      expect(theme.label.length).toBeGreaterThan(0);
      expect(theme.swatches).toHaveLength(4);
      for (const hex of theme.swatches) {
        expect(hex).toMatch(HEX_COLOR_RE);
      }
      for (const piece of ALL_PIECES) {
        expect(theme.canvas.pieces[piece]).toMatch(HEX_COLOR_RE);
      }
      expect(themeBgCss(theme)).toMatch(HEX_COLOR_RE);
    }
  });

  it("falls back safely to the default theme for unknown or empty values", () => {
    expect(resolveThemeId(undefined)).toBe(DEFAULT_THEME_ID);
    expect(resolveThemeId(null)).toBe(DEFAULT_THEME_ID);
    expect(resolveThemeId("")).toBe(DEFAULT_THEME_ID);
    expect(resolveThemeId("nonexistent-theme")).toBe(DEFAULT_THEME_ID);
    expect(resolveThemeId("skyline")).toBe("skyline");
    expect(resolveThemeId("pop-ink")).toBe("pop-ink");
    expect(getTheme("invalid").id).toBe(DEFAULT_THEME_ID);
  });
});

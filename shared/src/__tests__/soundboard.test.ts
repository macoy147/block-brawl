import { describe, expect, it } from "vitest";
import {
  DEFAULT_SOUNDBOARD_IDS,
  MAX_SOUNDBOARD_SLOTS,
  SOUNDBOARD_CLIPS,
  SOUNDBOARD_PRESETS,
  normalizeRoomCode,
  sanitizeNickname,
  sanitizeSoundboardLoadout,
} from "../index.js";

describe("Soundboard catalog & loadout", () => {
  it("contains 18 unique clips each under 3 seconds", () => {
    expect(SOUNDBOARD_CLIPS).toHaveLength(18);
    const ids = new Set(SOUNDBOARD_CLIPS.map((c) => c.id));
    expect(ids.size).toBe(18);
    for (const clip of SOUNDBOARD_CLIPS) {
      expect(clip.durationMs).toBeLessThanOrEqual(3000);
      expect(clip.file).toMatch(/^sb-\d+\.wav$/);
    }
  });

  it("caps loadout at 10, removes duplicates, and filters invalid IDs", () => {
    expect(sanitizeSoundboardLoadout("bad")).toEqual(DEFAULT_SOUNDBOARD_IDS);
    expect(sanitizeSoundboardLoadout([])).toEqual([]);
    expect(sanitizeSoundboardLoadout([1, 1, 999, 0, -3, "x", 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10,
    ]);
    expect(sanitizeSoundboardLoadout([18, 11, 10])).toEqual([18, 11, 10]);
  });

  it("supports mixing custom string IDs with built-in IDs up to 10 slots", () => {
    const validCustom = new Set(["custom:alpha", "custom:beta"]);
    expect(
      sanitizeSoundboardLoadout(["custom:alpha", "custom:alpha", "custom:missing", 1, "custom:beta", 2], validCustom),
    ).toEqual(["custom:alpha", 1, "custom:beta", 2]);
    // Without allowlist, any custom: prefix is preserved and capped at 10
    expect(
      sanitizeSoundboardLoadout(
        ["custom:a", 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
      ),
    ).toEqual(["custom:a", 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  });

  it("all presets are valid and fit within 10 slots", () => {
    for (const preset of SOUNDBOARD_PRESETS) {
      expect(preset.ids.length).toBeLessThanOrEqual(MAX_SOUNDBOARD_SLOTS);
      expect(sanitizeSoundboardLoadout(preset.ids)).toEqual(preset.ids);
    }
  });

  it("sanitizes nicknames and room codes consistently", () => {
    expect(sanitizeNickname("  Macoy   Jr  ")).toBe("Macoy Jr");
    expect(sanitizeNickname("   ", "Fallback")).toBe("Fallback");
    expect(sanitizeNickname("A".repeat(30)).length).toBe(16);
    expect(normalizeRoomCode("  ab-12  ")).toBe("AB12");
    expect(normalizeRoomCode("xyz!@#9999")).toBe("XYZ999");
  });
});

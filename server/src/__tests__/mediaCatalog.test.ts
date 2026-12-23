import { describe, expect, it } from "vitest";
import { scanMediaCatalog } from "../mediaCatalog.js";

describe("mediaCatalog", () => {
  it("discovers all 8 custom audio files and 10 video clips cleanly without invisible chars", () => {
    const catalog = scanMediaCatalog();
    expect(catalog.audio).toHaveLength(8);
    expect(catalog.videos).toHaveLength(10);

    for (const a of catalog.audio) {
      expect(a.id.startsWith("custom:")).toBe(true);
      expect(a.url.startsWith("/media/AUDIO/")).toBe(true);
      expect(a.name).not.toMatch(/[\u200E\u200F\u202A-\u202E\uFEFF]/);
      expect(a.durationMs).toBeGreaterThan(0);
    }

    for (const v of catalog.videos) {
      expect(v.id.startsWith("video:")).toBe(true);
      expect(v.url.startsWith("/media/VIDEO/")).toBe(true);
      expect(v.url.toLowerCase().endsWith(".mp4")).toBe(true);
      expect(v.name).not.toMatch(/[\u200E\u200F\u202A-\u202E\uFEFF]/);
      expect(v.durationMs).toBeGreaterThanOrEqual(4000);
      expect(v.durationMs).toBeLessThanOrEqual(10_000);
    }
  });
});

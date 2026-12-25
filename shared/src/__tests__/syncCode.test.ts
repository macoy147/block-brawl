import { describe, expect, it } from "vitest";
import {
  SYNC_CODE_ALPHABET,
  generateSyncCode,
  isValidSyncCode,
  normalizeSyncCode,
} from "../constants.js";

describe("Device Sync Code helpers", () => {
  it("generates codes in BB-XXXX-XXXX format using unambiguous alphabet", () => {
    for (let i = 0; i < 20; i++) {
      const code = generateSyncCode();
      expect(code).toMatch(/^BB-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
      expect(isValidSyncCode(code)).toBe(true);
    }

    let n = 0;
    const deterministic = generateSyncCode((max) => n++ % max);
    expect(deterministic).toBe(
      `BB-${SYNC_CODE_ALPHABET.slice(0, 4)}-${SYNC_CODE_ALPHABET.slice(4, 8)}`,
    );
  });

  it("normalizes flexible inputs and rejects invalid codes", () => {
    expect(normalizeSyncCode("BB-7K4M-9P2X")).toBe("BB-7K4M-9P2X");
    expect(normalizeSyncCode("bb7k4m9p2x")).toBe("BB-7K4M-9P2X");
    expect(normalizeSyncCode("  7k4m-9p2x  ")).toBe("BB-7K4M-9P2X");
    expect(normalizeSyncCode("7k4m 9p2x")).toBe("BB-7K4M-9P2X");

    expect(normalizeSyncCode("BB-0O1I-2345")).toBe("");
    expect(normalizeSyncCode("BB-7K4M-9P2")).toBe("");
    expect(normalizeSyncCode("BB-7K4M-9P2XQ")).toBe("");
    expect(normalizeSyncCode("")).toBe("");
    expect(normalizeSyncCode(null)).toBe("");
    expect(isValidSyncCode("invalid")).toBe(false);
  });
});

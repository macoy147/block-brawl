import { describe, expect, it } from "vitest";
import {
  I_KICKS,
  JLSTZ_KICKS,
  MAPS,
  PIECE_SHAPES,
  PIECE_TYPES,
  getKickTests,
  getPieceCells,
  getSpawnPosition,
  rotateState,
} from "../index.js";

describe("SRS definitions", () => {
  it("every piece has exactly 4 unique cells in every rotation state", () => {
    for (const type of PIECE_TYPES) {
      for (const rot of [0, 1, 2, 3] as const) {
        const offsets = PIECE_SHAPES[type][rot];
        expect(offsets).toHaveLength(4);
        const unique = new Set(offsets.map(([dx, dy]) => `${dx},${dy}`));
        expect(unique.size).toBe(4);
      }
    }
  });

  it("spawns every piece centered and inside horizontal bounds on all 3 maps", () => {
    for (const map of Object.values(MAPS)) {
      for (const type of PIECE_TYPES) {
        const pos = getSpawnPosition(type, map.cols);
        const cells = getPieceCells(type, pos.x, pos.y, 0);
        for (const [cx, cy] of cells) {
          expect(cx).toBeGreaterThanOrEqual(0);
          expect(cx).toBeLessThan(map.cols);
          expect(cy).toBeGreaterThanOrEqual(0);
        }
      }
    }
  });

  it("rotateState wraps cleanly in both CW and CCW directions", () => {
    expect(rotateState(0, 1)).toBe(1);
    expect(rotateState(3, 1)).toBe(0);
    expect(rotateState(0, -1)).toBe(3);
    expect(rotateState(1, -1)).toBe(0);
  });

  it("defines 5 kick tests for all 8 transitions on JLSTZ and I", () => {
    const transitions = ["0>1", "1>0", "1>2", "2>1", "2>3", "3>2", "3>0", "0>3"];
    for (const key of transitions) {
      expect(JLSTZ_KICKS[key]).toHaveLength(5);
      expect(I_KICKS[key]).toHaveLength(5);
      expect(JLSTZ_KICKS[key][0]).toEqual([0, 0]);
      expect(I_KICKS[key][0]).toEqual([0, 0]);
    }
    expect(getKickTests("O", 0, 1)).toEqual([[0, 0]]);
  });

  it("screen-coord T-Spin Triple kick moves down (+2 y) on 5th test for 0>1 and 0>3", () => {
    // Guideline 0>1 kick #5 is (-1, -2) with +y up -> (-1, +2) with +y down
    expect(getKickTests("T", 0, 1)[4]).toEqual([-1, 2]);
    // Guideline 0>3 kick #5 is (+1, -2) with +y up -> (+1, +2) with +y down
    expect(getKickTests("T", 0, 3)[4]).toEqual([1, 2]);
  });
});

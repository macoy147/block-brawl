import { describe, expect, it } from "vitest";
import {
  BASE_ATTACK,
  calculateAttack,
  cancelPendingGarbage,
  getComboBonus,
  type PendingGarbageEntry,
} from "../index.js";

describe("Attack rules", () => {
  it("matches exact PRD base attack table", () => {
    expect(BASE_ATTACK.single).toBe(0);
    expect(BASE_ATTACK.double).toBe(1);
    expect(BASE_ATTACK.triple).toBe(2);
    expect(BASE_ATTACK.quad).toBe(4);
    expect(BASE_ATTACK["tspin-single"]).toBe(2);
    expect(BASE_ATTACK["tspin-double"]).toBe(4);
    expect(BASE_ATTACK["tspin-triple"]).toBe(6);
    expect(BASE_ATTACK["tspin-mini-single"]).toBe(0);
    expect(BASE_ATTACK["tspin-mini-double"]).toBe(1);
  });

  it("matches exact PRD combo bonus table", () => {
    const expected = [0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 4, 4];
    for (let combo = 0; combo < expected.length; combo++) {
      expect(getComboBonus(combo)).toBe(expected[combo]);
    }
  });

  it("applies +1 B2B bonus for consecutive Quads/T-Spins and preserves B2B across 0-line locks", () => {
    const first = calculateAttack({
      clearKind: "quad",
      linesCleared: 4,
      wasB2B: false,
      comboCount: 1,
      isPerfectClear: false,
    });
    expect(first.rawAttack).toBe(4);
    expect(first.nextB2B).toBe(true);
    expect(first.isB2BApplied).toBe(false);

    // Zero-line lock keeps B2B active
    const noop = calculateAttack({
      clearKind: "none",
      linesCleared: 0,
      wasB2B: true,
      comboCount: 0,
      isPerfectClear: false,
    });
    expect(noop.rawAttack).toBe(0);
    expect(noop.nextB2B).toBe(true);

    const second = calculateAttack({
      clearKind: "tspin-double",
      linesCleared: 2,
      wasB2B: true,
      comboCount: 1,
      isPerfectClear: false,
    });
    expect(second.rawAttack).toBe(5);
    expect(second.isB2BApplied).toBe(true);

    // Normal single breaks B2B
    const broken = calculateAttack({
      clearKind: "single",
      linesCleared: 1,
      wasB2B: true,
      comboCount: 1,
      isPerfectClear: false,
    });
    expect(broken.rawAttack).toBe(0);
    expect(broken.nextB2B).toBe(false);
  });

  it("adds +10 rows for a Perfect Clear", () => {
    const res = calculateAttack({
      clearKind: "quad",
      linesCleared: 4,
      wasB2B: false,
      comboCount: 1,
      isPerfectClear: true,
    });
    expect(res.rawAttack).toBe(14);
    expect(res.perfectClearBonus).toBe(10);
  });

  it("cancels incoming garbage FIFO before sending remainder", () => {
    const queue: PendingGarbageEntry[] = [
      {
        id: "g1",
        rows: 3,
        gapCols: [1, 4, 7],
        senderId: "a",
        senderName: "Alice",
        senderColorIndex: 0,
        createdAt: 0,
        readyAt: 2000,
      },
      {
        id: "g2",
        rows: 4,
        gapCols: [2, 3, 8, 0],
        senderId: "b",
        senderName: "Bob",
        senderColorIndex: 1,
        createdAt: 100,
        readyAt: 2100,
      },
    ];

    // Partial cancellation inside second entry
    const partial = cancelPendingGarbage(queue, 5);
    expect(partial.cancelled).toBe(5);
    expect(partial.netAttack).toBe(0);
    expect(partial.remainingQueue).toHaveLength(1);
    expect(partial.remainingQueue[0].rows).toBe(2);
    expect(partial.remainingQueue[0].gapCols).toEqual([8, 0]);

    // Overflow sends remainder
    const overflow = cancelPendingGarbage(queue, 10);
    expect(overflow.cancelled).toBe(7);
    expect(overflow.netAttack).toBe(3);
    expect(overflow.remainingQueue).toHaveLength(0);
  });

  it("amplifies line-clear attacks on Ultra maps (1.5x rounded up, Single sends 1)", () => {
    const single = calculateAttack({
      clearKind: "single",
      linesCleared: 1,
      wasB2B: false,
      comboCount: 1,
      isPerfectClear: false,
      attackMultiplier: 1.5,
      ultraSingleAttack: true,
    });
    expect(single.rawAttack).toBe(1);

    const dbl = calculateAttack({
      clearKind: "double",
      linesCleared: 2,
      wasB2B: false,
      comboCount: 1,
      isPerfectClear: false,
      attackMultiplier: 1.5,
      ultraSingleAttack: true,
    });
    expect(dbl.rawAttack).toBe(2);

    const quad = calculateAttack({
      clearKind: "quad",
      linesCleared: 4,
      wasB2B: false,
      comboCount: 1,
      isPerfectClear: false,
      attackMultiplier: 1.5,
      ultraSingleAttack: true,
    });
    expect(quad.rawAttack).toBe(6);

    const b2bQuad = calculateAttack({
      clearKind: "quad",
      linesCleared: 4,
      wasB2B: true,
      comboCount: 1,
      isPerfectClear: false,
      attackMultiplier: 1.5,
      ultraSingleAttack: true,
    });
    expect(b2bQuad.rawAttack).toBe(8);

    const pcQuad = calculateAttack({
      clearKind: "quad",
      linesCleared: 4,
      wasB2B: false,
      comboCount: 1,
      isPerfectClear: true,
      attackMultiplier: 1.5,
      ultraSingleAttack: true,
    });
    expect(pcQuad.rawAttack).toBe(21);
  });
});

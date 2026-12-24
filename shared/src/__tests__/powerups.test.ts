import { describe, expect, it } from "vitest";
import {
  BoardEngine,
  GARBAGE_CELL_BASE,
  HIDDEN_ROWS,
  MAPS,
  POWERUPS,
  POWERUP_ORDER,
  POWERUP_TO_CODE,
  SWAP_SAFETY_CLEAR_ROWS,
  getAmplifiedPowerUpParams,
  isPowerUpId,
  isSabotagePowerUp,
  pickWeightedPowerUp,
  resolveEffectModifiers,
} from "../index.js";

function fillRow(engine: BoardEngine, visRow: number, leaveGapCol = -1, cellValue = 1): void {
  const y = visRow + HIDDEN_ROWS;
  for (let x = 0; x < engine.cols; x++) {
    engine.setCell(x, y, x === leaveGapCol ? 0 : cellValue);
  }
}

describe("powerups shared helpers", () => {
  it("defines all 8 power-ups with unique codes 1..8", () => {
    expect(POWERUP_ORDER).toHaveLength(8);
    const codes = new Set<number>();
    for (const id of POWERUP_ORDER) {
      expect(isPowerUpId(id)).toBe(true);
      codes.add(POWERUPS[id].code);
    }
    expect(codes.size).toBe(8);
    expect(isPowerUpId("invalid")).toBe(false);
    expect(isSabotagePowerUp("surge")).toBe(true);
    expect(isSabotagePowerUp("mirror")).toBe(true);
    expect(isSabotagePowerUp("fog")).toBe(true);
    expect(isSabotagePowerUp("hold_lock")).toBe(true);
    expect(isSabotagePowerUp("slowmo")).toBe(false);
    expect(isSabotagePowerUp("shield")).toBe(false);
    expect(isSabotagePowerUp("sweep")).toBe(false);
    expect(isSabotagePowerUp("swap")).toBe(false);
  });

  it("picks weighted power-ups deterministically and respects pool override", () => {
    expect(pickWeightedPowerUp(() => 0)).toBe("slowmo");
    expect(pickWeightedPowerUp(() => 0.9999)).toBe("swap");
    expect(pickWeightedPowerUp(() => 0.5, ["shield"])).toBe("shield");
  });

  it("resolves active effect modifiers and ignores expired entries", () => {
    const now = 10_000;
    const mods = resolveEffectModifiers(
      [
        { id: "slowmo", expiresAt: now + 500 },
        { id: "mirror", expiresAt: now + 500 },
        { id: "fog", expiresAt: now + 500 },
        { id: "hold_lock", expiresAt: now + 500 },
        { id: "shield", expiresAt: now + 500 },
        { id: "surge", expiresAt: now - 10 }, // expired
      ],
      now,
    );
    expect(mods.gravityMultiplier).toBe(0.5);
    expect(mods.mirrorLateral).toBe(true);
    expect(mods.hidePreview).toBe(true);
    expect(mods.lockHold).toBe(true);
    expect(mods.hasShield).toBe(true);
    expect(mods.hasActiveSabotage).toBe(true);

    const surgeOnly = resolveEffectModifiers([{ id: "surge", expiresAt: now + 500 }], now);
    expect(surgeOnly.gravityMultiplier).toBe(2.5);
    expect(surgeOnly.hasActiveSabotage).toBe(true);

    const neutral = resolveEffectModifiers(
      [
        { id: "slowmo", expiresAt: now + 500 },
        { id: "surge", expiresAt: now + 500 },
      ],
      now,
    );
    expect(neutral.gravityMultiplier).toBe(1);
  });
});

describe("BoardEngine power-up mechanics", () => {
  it("applies slowmo and surge gravity multipliers", () => {
    const eng = new BoardEngine("standard", "normal", 42);
    const base = eng.getGravityIntervalMs(1);
    const slow = eng.getGravityIntervalMs(0.5);
    const fast = eng.getGravityIntervalMs(2.5);
    expect(slow).toBeCloseTo(base * 2, 3);
    expect(fast).toBeCloseTo(base / 2.5, 3);
  });

  it("blocks hold when holdLocked is true", () => {
    const eng = new BoardEngine("standard", "normal", 101);
    eng.spawnNextPiece();
    const first = eng.active!.type;
    expect(eng.holdPiece(true)).toBe(false);
    expect(eng.hold).toBeNull();
    expect(eng.active!.type).toBe(first);
    expect(eng.canHold).toBe(true);

    expect(eng.holdPiece(false)).toBe(true);
    expect(eng.hold).toBe(first);

    // Authoritative lock rejects usedHold when holdLocked
    const snap = eng.serializeSnapshot();
    const res = eng.applyAuthoritativeLock(
      {
        pieceIndex: eng.pieceIndex,
        usedHold: true,
        type: eng.active!.type,
        x: eng.active!.x,
        y: eng.getGhostY(),
        rot: eng.active!.rot,
        lastActionWasRotation: false,
        lastKickIndex: -1,
        hardDropDist: 0,
        softDropCells: 0,
        boardEpoch: eng.boardEpoch,
      },
      1000,
      false,
      { holdLocked: true },
    );
    expect(res.ok).toBe(false);
    expect(res.reason).toBe("hold-locked");
    expect(eng.serializeSnapshot().boardEpoch).toBe(snap.boardEpoch);
  });

  it("collects glowing items deterministically bottom-to-top, left-to-right on line clears", () => {
    const eng = new BoardEngine("standard", "normal", 7);
    // Fill bottom 2 rows except columns 0..3 where we drop an I piece? Even simpler: fill row 19 and row 18 with O piece at cols 4,5
    fillRow(eng, 19, 4, 1);
    eng.setCell(5, 19 + HIDDEN_ROWS, 0);
    fillRow(eng, 18, 4, 1);
    eng.setCell(5, 18 + HIDDEN_ROWS, 0);

    // Place 2 items: bottom row col 2 (shield), upper row col 1 (mirror)
    eng.setItemCell(2, 19 + HIDDEN_ROWS, POWERUP_TO_CODE.shield);
    eng.setItemCell(1, 18 + HIDDEN_ROWS, POWERUP_TO_CODE.mirror);
    eng.setItemCell(7, 19 + HIDDEN_ROWS, POWERUP_TO_CODE.sweep);

    eng.spawnPieceOfType("O");
    eng.active!.x = 4;
    eng.active!.y = 18 + HIDDEN_ROWS;
    const res = eng.lockActivePiece(500, false, 0);
    expect(res.linesCleared).toBe(2);
    expect(res.collectedItems).toEqual(["shield", "sweep", "mirror"]);
    expect(eng.countItemBlocks()).toBe(0);
  });

  it("shifts itemGrid up on garbage rise and skips garbage cells when finding spawn candidates", () => {
    const eng = new BoardEngine("standard", "normal", 19);
    const bottomY = 19 + HIDDEN_ROWS;
    eng.setCell(3, bottomY, 2); // player block
    eng.setItemCell(3, bottomY, POWERUP_TO_CODE.fog);
    eng.setCell(4, bottomY, GARBAGE_CELL_BASE); // enemy garbage block

    const candidates = eng.findValidItemSpawnCells();
    expect(candidates).toEqual([]); // col 3 has item, col 4 is garbage

    eng.queueGarbage({
      id: "g1",
      rows: 2,
      gapCols: [0, 1],
      senderId: "s1",
      senderName: "Enemy",
      senderColorIndex: 1,
      createdAt: 0,
      readyAt: 0,
    });
    const risen = eng.riseReadyGarbage(100);
    expect(risen.risenRows).toBe(2);
    expect(eng.getItemCell(3, bottomY - 2)).toBe(POWERUP_TO_CODE.fog);
    expect(eng.getItemCell(3, bottomY)).toBe(0);
  });

  it("sweeps bottom 3 locked rows without collecting items and bumps boardEpoch", () => {
    const eng = new BoardEngine("standard", "normal", 55);
    const epochBefore = eng.boardEpoch;
    for (let visR = 16; visR <= 19; visR++) {
      fillRow(eng, visR, 0, 3);
    }
    eng.setItemCell(5, 19 + HIDDEN_ROWS, POWERUP_TO_CODE.swap);
    eng.setItemCell(5, 16 + HIDDEN_ROWS, POWERUP_TO_CODE.slowmo);

    const res = eng.sweepBottomRows(3);
    expect(res.sweptRows).toBe(3);
    expect(eng.boardEpoch).toBe(epochBefore + 1);
    // Row 16 shifted down to row 19
    expect(eng.getItemCell(5, 19 + HIDDEN_ROWS)).toBe(POWERUP_TO_CODE.slowmo);
    // Bottom-most row 19 item was swept away without returning anything
    expect(eng.countItemBlocks()).toBe(1);
    expect(eng.getCell(5, 16 + HIDDEN_ROWS)).toBe(0);
  });

  it("swaps boards cleanly, clears top 4 visible rows, and rejects stale boardEpoch locks", () => {
    const a = new BoardEngine("standard", "normal", 1);
    const b = new BoardEngine("standard", "normal", 1);
    a.spawnNextPiece();
    b.spawnNextPiece();

    // Put a marker block high up on B (visible row 1) and low on A (visible row 19)
    a.setCell(0, 19 + HIDDEN_ROWS, 1);
    b.setCell(2, 1 + HIDDEN_ROWS, 4);
    b.setCell(3, 19 + HIDDEN_ROWS, 5);
    const staleEpochA = a.boardEpoch;

    BoardEngine.swapBoards(a, b);

    // A now has B's bottom row block, and top 4 visible rows are cleared for safety
    expect(a.getCell(3, 19 + HIDDEN_ROWS)).toBe(5);
    for (let y = 0; y < HIDDEN_ROWS + SWAP_SAFETY_CLEAR_ROWS; y++) {
      for (let x = 0; x < a.cols; x++) {
        expect(a.getCell(x, y)).toBe(0);
        expect(b.getCell(x, y)).toBe(0);
      }
    }
    expect(b.getCell(0, 19 + HIDDEN_ROWS)).toBe(1);
    expect(a.boardEpoch).toBe(staleEpochA + 1);

    const staleLock = a.applyAuthoritativeLock(
      {
        pieceIndex: a.pieceIndex,
        usedHold: false,
        type: a.active!.type,
        x: a.active!.x,
        y: a.getGhostY(),
        rot: a.active!.rot,
        lastActionWasRotation: false,
        lastKickIndex: -1,
        hardDropDist: 0,
        softDropCells: 0,
        boardEpoch: staleEpochA,
      },
      1000,
      false,
    );
    expect(staleLock.ok).toBe(false);
    expect(staleLock.reason).toBe("stale-epoch");
  });

  it("serializes and restores itemGrid and boardEpoch", () => {
    const eng = new BoardEngine("standard", "normal", 99);
    eng.setItemCell(4, 15 + HIDDEN_ROWS, POWERUP_TO_CODE.surge);
    eng.boardEpoch = 7;
    const snap = eng.serializeSnapshot();

    const copy = new BoardEngine("standard", "normal", 99);
    copy.loadSnapshot(snap);
    expect(copy.boardEpoch).toBe(7);
    expect(copy.getItemCell(4, 15 + HIDDEN_ROWS)).toBe(POWERUP_TO_CODE.surge);
  });

  it("defines Ultra Tall (10x44) and Ultra Wide (22x20) with amplified attacks, rise cap, and power-ups", () => {
    expect(MAPS.ultra_tall.cols).toBe(10);
    expect(MAPS.ultra_tall.rows).toBe(44);
    expect(MAPS.ultra_tall.isUltra).toBe(true);
    expect(MAPS.ultra_tall.maxGarbageRisePerLock).toBe(12);

    expect(MAPS.ultra_wide.cols).toBe(22);
    expect(MAPS.ultra_wide.rows).toBe(20);
    expect(MAPS.ultra_wide.isUltra).toBe(true);
    expect(MAPS.ultra_wide.maxGarbageRisePerLock).toBe(12);

    const std = getAmplifiedPowerUpParams("standard");
    const ut = getAmplifiedPowerUpParams("ultra_tall");
    const uw = getAmplifiedPowerUpParams("ultra_wide");

    expect(std.isUltra).toBe(false);
    expect(std.shieldCharges).toBe(1);
    expect(std.sweepRows).toBe(3);
    expect(std.fogVeilRows).toBe(4);
    expect(std.maxBoardItemBlocks).toBe(2);

    expect(ut.isUltra).toBe(true);
    expect(ut.durationMultiplier).toBe(1.5);
    expect(ut.slowmoGravityMultiplier).toBe(0.35);
    expect(ut.surgeGravityMultiplier).toBe(3.5);
    expect(ut.shieldCharges).toBe(2);
    expect(ut.sweepRows).toBe(5);
    expect(ut.overflowRows).toBe(4);
    expect(ut.fogVeilRows).toBe(8);
    expect(ut.swapSafetyClearRows).toBe(6);
    expect(ut.maxBoardItemBlocks).toBe(3);

    expect(uw.fogVeilRows).toBe(6);
    expect(uw.swapSafetyClearRows).toBe(4);

    // Zero emojis in POWERUPS defs — all use consistent iconId strings
    for (const id of POWERUP_ORDER) {
      expect(POWERUPS[id].iconId).toBe(`ico-pu-${id}`);
    }

    // resolveEffectModifiers uses map amplification & sums shield charges
    const now = 5_000;
    const utSlow = resolveEffectModifiers(
      [{ id: "slowmo", expiresAt: now + 500 }, { id: "shield", expiresAt: now + 500, charges: 2 }, { id: "fog", expiresAt: now + 500 }],
      now,
      "ultra_tall",
    );
    expect(utSlow.gravityMultiplier).toBe(0.35);
    expect(utSlow.shieldCharges).toBe(2);
    expect(utSlow.fogVeilRows).toBe(8);

    const uwSurge = resolveEffectModifiers(
      [{ id: "surge", expiresAt: now + 500 }, { id: "fog", expiresAt: now + 500 }],
      now,
      "ultra_wide",
    );
    expect(uwSurge.gravityMultiplier).toBe(3.5);
    expect(uwSurge.fogVeilRows).toBe(6);

    // Max garbage rise per lock is 12 on Ultra Tall vs 8 on Standard
    const engStd = new BoardEngine("standard", "normal", 1);
    const engUT = new BoardEngine("ultra_tall", "normal", 1);
    const entry = {
      id: "g_big",
      rows: 15,
      gapCols: Array.from({ length: 15 }, (_, i) => i % 10),
      senderId: "s",
      senderName: "S",
      senderColorIndex: 0,
      createdAt: 0,
      readyAt: 0,
    };
    engStd.queueGarbage(entry);
    engUT.queueGarbage(entry);
    expect(engStd.riseReadyGarbage(100).risenRows).toBe(8);
    expect(engUT.riseReadyGarbage(100).risenRows).toBe(12);
  });
});

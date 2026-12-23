import { describe, expect, it } from "vitest";
import {
  BoardEngine,
  GARBAGE_CELL_BASE,
  HIDDEN_ROWS,
  LOCK_DELAY_MS,
  MAX_GARBAGE_RISE_PER_LOCK,
  MAX_LOCK_RESETS,
} from "../index.js";

describe("BoardEngine", () => {
  it("applies 0.5s lock delay and caps resets at 15", () => {
    const engine = new BoardEngine("standard", "easy", 42);
    engine.spawnPieceOfType("T");
    // Drop to floor
    const gy = engine.getGhostY();
    engine.active!.y = gy;
    engine.active!.lowestY = gy;
    expect(engine.isGrounded()).toBe(true);

    // Not locked after 499ms
    const res1 = engine.tick(LOCK_DELAY_MS - 1, 1000, true, false);
    expect(res1.locked).toBeUndefined();

    // Moving left resets lock timer up to MAX_LOCK_RESETS times
    for (let i = 0; i < MAX_LOCK_RESETS; i++) {
      const moved = engine.move(i % 2 === 0 ? -1 : 1, 0);
      expect(moved).toBe(true);
      expect(engine.active!.lockTimerMs).toBe(0);
    }
    expect(engine.active!.lockResets).toBe(MAX_LOCK_RESETS);

    // Now advancing lock delay to 500ms locks even if moved again
    engine.tick(300, 1300, true, false);
    engine.move(-1, 0);
    expect(engine.active!.lockTimerMs).toBe(300); // not reset past cap
    const res2 = engine.tick(200, 1500, true, false);
    expect(res2.locked).toBeDefined();
  });

  it("allows hold only once per drop", () => {
    const engine = new BoardEngine("standard", "normal", 77);
    engine.spawnNextPiece();
    const first = engine.active!.type;
    expect(engine.holdPiece()).toBe(true);
    expect(engine.hold).toBe(first);
    expect(engine.canHold).toBe(false);
    expect(engine.holdPiece()).toBe(false);

    // Locking re-enables hold
    engine.hardDrop(1000, true);
    expect(engine.canHold).toBe(true);
  });

  it("detects a Quad and scores/sends 4 rows (or 0 in solo)", () => {
    const makeBoard = () => {
      const e = new BoardEngine("standard", "normal", 1);
      // Fill bottom 4 rows except column 9
      for (let y = e.totalRows - 4; y < e.totalRows; y++) {
        for (let x = 0; x < 9; x++) {
          e.setCell(x, y, 2);
        }
      }
      e.spawnPieceOfType("I");
      e.active!.rot = 1; // vertical at local x=2
      e.active!.x = 7; // column 9
      e.active!.y = e.totalRows - 6;
      return e;
    };

    const mp = makeBoard();
    const mpRes = mp.hardDrop(1000, false);
    expect(mpRes?.linesCleared).toBe(4);
    expect(mpRes?.clearedRows).toEqual([16, 17, 18, 19]);
    expect(mpRes?.clearKind).toBe("quad");
    expect(mpRes?.isPerfectClear).toBe(true);
    expect(mpRes?.rawAttack).toBe(14);
    expect(mpRes?.netAttack).toBe(14);

    // Add an extra stray block so PC doesn't trigger
    const mp2 = makeBoard();
    mp2.setCell(0, mp2.totalRows - 5, 3);
    const mp2Res = mp2.hardDrop(1000, false);
    expect(mp2Res?.isPerfectClear).toBe(false);
    expect(mp2Res?.rawAttack).toBe(4);
    expect(mp2Res?.netAttack).toBe(4);

    const solo = makeBoard();
    solo.setCell(0, solo.totalRows - 5, 3);
    const soloRes = solo.hardDrop(1000, true);
    expect(soloRes?.linesCleared).toBe(4);
    expect(soloRes?.netAttack).toBe(0);
    expect(soloRes?.scoreDelta).toBeGreaterThan(800);
  });

  it("detects full T-Spin Double correctly", () => {
    const engine = new BoardEngine("standard", "normal", 1);
    const r = engine.totalRows - 1;
    // Build classic T-Spin Double slot
    for (let x = 0; x < 10; x++) {
      if (x !== 4) engine.setCell(x, r, 6);
      if (x < 3 || x > 5) engine.setCell(x, r - 1, 6);
    }
    engine.setCell(3, r - 2, 6); // overhang corner for T-Spin

    engine.spawnPieceOfType("T");
    // Place T upright in slot, then rotate to South (rot=2) with all 3+ corners filled
    engine.active!.x = 3;
    engine.active!.y = r - 2;
    engine.active!.rot = 2;
    engine.active!.lastActionWasRotation = true;
    engine.active!.lastKickIndex = 1;

    const res = engine.lockActivePiece(1000, false, 0);
    expect(res.linesCleared).toBe(2);
    expect(res.clearedRows).toEqual([18, 19]);
    expect(res.clearKind).toBe("tspin-double");
    expect(res.rawAttack).toBe(4);
  });

  it("waits 2 seconds before rising garbage and rises at most 8 rows per lock", () => {
    const engine = new BoardEngine("standard", "normal", 99);
    engine.spawnNextPiece();
    engine.queueGarbage({
      id: "g1",
      rows: 11,
      gapCols: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 0],
      senderId: "macoy",
      senderName: "Macoy",
      senderColorIndex: 2,
      createdAt: 1000,
      readyAt: 3000,
    });

    // Before 2s warning expires -> 0 rows rise
    const early = engine.hardDrop(2999, false);
    expect(early?.risenRows).toBe(0);
    expect(early?.clearedRows).toEqual([]);
    expect(engine.getTotalPendingGarbage()).toBe(11);

    // At 3000ms -> exactly 8 rows rise, 3 remain waiting for next lock
    const rise1 = engine.hardDrop(3000, false);
    expect(rise1?.risenRows).toBe(MAX_GARBAGE_RISE_PER_LOCK);
    expect(engine.getTotalPendingGarbage()).toBe(3);

    // Verify bottom row has sender color cell (10 + 2 = 12) and sender name tag and 1 gap
    const bottomRow = engine.grid.slice((engine.totalRows - 1) * engine.cols);
    const gaps = bottomRow.filter((v) => v === 0);
    const garbage = bottomRow.filter((v) => v === GARBAGE_CELL_BASE + 2);
    expect(gaps).toHaveLength(1);
    expect(garbage).toHaveLength(engine.cols - 1);
    expect(engine.rowSenders[engine.totalRows - 1]).toBe("Macoy");

    // Next lock rises remaining 3 rows
    const rise2 = engine.hardDrop(3001, false);
    expect(rise2?.risenRows).toBe(3);
    expect(engine.getTotalPendingGarbage()).toBe(0);
  });

  it("eliminates player when next piece has no room to spawn", () => {
    const engine = new BoardEngine("standard", "normal", 5);
    // Block spawn zone right above visible row 0
    for (let x = 0; x < engine.cols; x++) {
      engine.setCell(x, HIDDEN_ROWS - 1, 1);
      engine.setCell(x, HIDDEN_ROWS - 2, 1);
    }
    const ok = engine.spawnNextPiece();
    expect(ok).toBe(false);
    expect(engine.alive).toBe(false);
  });

  it("validates authoritative lock on server and rejects ungrounded poses", () => {
    const engine = new BoardEngine("standard", "normal", 10);
    engine.spawnNextPiece();
    const active = engine.active!;

    // Floating pose should be rejected
    const bad = engine.applyAuthoritativeLock(
      {
        pieceIndex: engine.pieceIndex,
        usedHold: false,
        type: active.type,
        x: active.x,
        y: active.y,
        rot: active.rot,
        lastActionWasRotation: false,
        lastKickIndex: -1,
        hardDropDist: 0,
        softDropCells: 0,
      },
      1000,
      false,
    );
    expect(bad.ok).toBe(false);
    expect(bad.reason).toBe("not-grounded");

    // Grounded pose succeeds
    const gy = engine.getGhostY();
    const good = engine.applyAuthoritativeLock(
      {
        pieceIndex: engine.pieceIndex,
        usedHold: false,
        type: active.type,
        x: active.x,
        y: gy,
        rot: active.rot,
        lastActionWasRotation: false,
        lastKickIndex: -1,
        hardDropDist: gy - active.y,
        softDropCells: 0,
      },
      1000,
      false,
    );
    expect(good.ok).toBe(true);
    expect(good.result?.alive).toBe(true);
  });

  it("ramps gravity smoothly and gradually across difficulties without abrupt step jumps", () => {
    const easy = new BoardEngine("standard", "easy", 1);
    const normal = new BoardEngine("standard", "normal", 1);
    const hard = new BoardEngine("standard", "hard", 1);

    expect(easy.getGravityIntervalMs()).toBe(1150);
    expect(normal.getGravityIntervalMs()).toBe(900);
    expect(hard.getGravityIntervalMs()).toBe(600);

    // Continuous gradual progression between speed-up intervals
    normal.elapsedMatchMs = 15_000;
    const at15s = normal.getGravityIntervalMs();
    normal.elapsedMatchMs = 30_000;
    const at30s = normal.getGravityIntervalMs();
    normal.elapsedMatchMs = 45_000;
    const at45s = normal.getGravityIntervalMs();
    expect(at15s).toBeLessThan(900);
    expect(at30s).toBeLessThan(at15s);
    expect(at45s).toBeLessThan(at30s);
    expect(at45s).toBeCloseTo(900 * 0.86, 1);

    // Never falls below minimum gravity floor
    normal.elapsedMatchMs = 60 * 60 * 1000;
    expect(normal.getGravityIntervalMs()).toBe(100);
    easy.elapsedMatchMs = 60 * 60 * 1000;
    expect(easy.getGravityIntervalMs()).toBe(140);
    hard.elapsedMatchMs = 60 * 60 * 1000;
    expect(hard.getGravityIntervalMs()).toBe(70);

    // Controlled soft drop: pressing soft drop with large leftover gravityTimerMs must NOT teleport multiple rows
    const sd = new BoardEngine("standard", "normal", 2);
    sd.spawnPieceOfType("T");
    const startY = sd.active!.y;
    sd.gravityTimerMs = 800; // simulate late press during normal gravity
    sd.tick(16, 1016, true, true);
    expect(sd.active!.y).toBe(startY + 1); // clamped to at most 1 row, never 6-10 rows!

    // Immediate tap step drops exactly 1 row, awards softDropCells, and resets gravity timer
    expect(sd.softDropStep()).toBe(true);
    expect(sd.active!.y).toBe(startY + 2);
    expect(sd.active!.softDropCells).toBe(2);
    expect(sd.gravityTimerMs).toBe(0);

    // Holding soft drop slides smoothly (~130ms per row on Normal)
    sd.tick(60, 1076, true, true);
    expect(sd.active!.y).toBe(startY + 2);
    sd.tick(75, 1151, true, true);
    expect(sd.active!.y).toBe(startY + 3);
  });
});

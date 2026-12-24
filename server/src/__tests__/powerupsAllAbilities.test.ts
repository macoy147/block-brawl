import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Server, WebSocketTransport } from "colyseus";
import { Client as SDKClient, type Room as SDKRoom } from "@colyseus/sdk";
import {
  BoardEngine,
  GARBAGE_CELL_BASE,
  GARBAGE_WARNING_MS,
  HIDDEN_ROWS,
  MAX_BOARD_ITEM_BLOCKS,
  POWERUP_TO_CODE,
  ROOM_NAME,
  SWAP_OFFER_ACCEPT_SCORE,
  SWAP_OFFER_KEEP_SCORE,
  SWAP_SAFETY_CLEAR_ROWS,
  resolveEffectModifiers,
  type BoardSyncMessage,
  type ItemSpawnMessage,
  type PieceLockMessage,
  type PowerUpEventMessage,
  type PowerUpId,
} from "@block-brawl/shared";
import { BrawlRoom, activeRooms } from "../rooms/BrawlRoom.js";

function waitFor(predicate: () => boolean, timeoutMs = 5000, stepMs = 20): Promise<void> {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const timer = setInterval(() => {
      if (predicate()) {
        clearInterval(timer);
        resolve();
      } else if (Date.now() - start > timeoutMs) {
        clearInterval(timer);
        reject(new Error(`waitFor timed out after ${timeoutMs}ms`));
      }
    }, stepMs);
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function buildDropLock(engine: BoardEngine, usedHold = false): PieceLockMessage {
  const active = engine.active!;
  const gy = engine.getGhostY();
  return {
    pieceIndex: engine.pieceIndex,
    usedHold,
    type: active.type,
    x: active.x,
    y: gy,
    rot: active.rot,
    lastActionWasRotation: false,
    lastKickIndex: -1,
    hardDropDist: gy - active.y,
    softDropCells: 0,
    boardEpoch: engine.boardEpoch,
  };
}

describe("All 8 power-up abilities end-to-end", () => {
  const createdRooms: SDKRoom[] = [];
  let server: Server;
  let url = "";

  function track(r: SDKRoom): SDKRoom {
    createdRooms.push(r);
    return r;
  }

  function getServerRoom(roomCode: string): BrawlRoom {
    for (const room of activeRooms) {
      if (room.roomId === roomCode) return room;
    }
    throw new Error(`Room ${roomCode} not found in activeRooms`);
  }

  function getServerEngine(roomCode: string, sessionId: string): BoardEngine {
    const srv = getServerRoom(roomCode) as unknown as { engines: Map<string, BoardEngine> };
    const eng = srv.engines.get(sessionId);
    if (!eng) throw new Error(`Engine for ${sessionId} not found`);
    return eng;
  }

  function grantHeld(roomCode: string, sessionId: string, id: PowerUpId): void {
    const srv = getServerRoom(roomCode);
    const p = srv.state.players.get(sessionId);
    if (!p) throw new Error(`Player ${sessionId} not found`);
    p.heldPowerUp = id;
  }

  function prepareOLineClearWithItem(
    roomCode: string,
    sessionId: string,
    itemId: PowerUpId,
  ): PieceLockMessage {
    const eng = getServerEngine(roomCode, sessionId);
    const bottomY = 19 + HIDDEN_ROWS;
    for (let y = bottomY - 1; y <= bottomY; y++) {
      for (let x = 0; x < eng.cols; x++) {
        eng.setCell(x, y, x === 4 || x === 5 ? 0 : 2);
        eng.setItemCell(x, y, 0);
      }
    }
    eng.setItemCell(1, bottomY, POWERUP_TO_CODE[itemId]);
    eng.spawnPieceOfType("O");
    eng.active!.x = 4;
    eng.active!.y = bottomY - 1;
    return {
      pieceIndex: eng.pieceIndex,
      usedHold: false,
      type: "O",
      x: 4,
      y: bottomY - 1,
      rot: 0,
      lastActionWasRotation: false,
      lastKickIndex: -1,
      hardDropDist: 0,
      softDropCells: 0,
      boardEpoch: eng.boardEpoch,
    };
  }

  function prepareQuadLock(roomCode: string, sessionId: string): PieceLockMessage {
    const eng = getServerEngine(roomCode, sessionId);
    const bottomY = 19 + HIDDEN_ROWS;
    for (let y = bottomY - 3; y <= bottomY; y++) {
      for (let x = 0; x < eng.cols; x++) {
        eng.setCell(x, y, x === 0 ? 0 : 3);
        eng.setItemCell(x, y, 0);
      }
    }
    // Keep one leftover block above so this is a pure Quad (4 rows), not a Perfect Clear (14 rows)
    eng.setCell(9, bottomY - 4, 2);
    // Vertical I piece in rot=1 occupies local x+2 column across 4 rows (y..y+3)
    eng.spawnPieceOfType("I");
    eng.active!.x = -2;
    eng.active!.y = bottomY - 3;
    eng.active!.rot = 1;
    return {
      pieceIndex: eng.pieceIndex,
      usedHold: false,
      type: "I",
      x: -2,
      y: bottomY - 3,
      rot: 1,
      lastActionWasRotation: false,
      lastKickIndex: -1,
      hardDropDist: 0,
      softDropCells: 0,
      boardEpoch: eng.boardEpoch,
    };
  }

  function prepareInstantTopOut(roomCode: string, sessionId: string): PieceLockMessage {
    const eng = getServerEngine(roomCode, sessionId);
    for (let x = 0; x < eng.cols; x++) {
      eng.setCell(x, HIDDEN_ROWS, 2);
    }
    eng.spawnPieceOfType("O");
    return buildDropLock(eng);
  }

  async function startMatch(
    playerCount: 2 | 3,
    opts?: {
      attackMode?: "everyone" | "target";
      _timings?: Record<string, unknown>;
      _forcedPowerUpPool?: PowerUpId[];
    },
  ) {
    const names = ["Alpha", "Beta", "Gamma"].slice(0, playerCount);
    const rooms: SDKRoom[] = [];
    const syncCounts = new Map<string, number>();
    const lastSyncs = new Map<string, BoardSyncMessage>();
    const events: PowerUpEventMessage[] = [];
    const spawns = new Map<string, ItemSpawnMessage[]>();

    for (let i = 0; i < playerCount; i++) {
      const sdk = new SDKClient(url);
      const r =
        i === 0
          ? track(
              await sdk.create(ROOM_NAME, {
                name: names[i],
                _timings: {
                  votingMs: 1200,
                  countdownMs: 60,
                  allVotedDelayMs: 40,
                  playAgainMs: 1500,
                  itemSpawnIntervalMs: 60_000,
                  itemSpawnPieceInterval: 100,
                  pendingOfferMs: 600,
                  debuffImmunityMs: 400,
                  shieldClutchGraceMs: 250,
                  swapTelegraphMs: 220,
                  effectDurations: {
                    slowmo: 220,
                    surge: 220,
                    shield: 240,
                    mirror: 220,
                    fog: 220,
                    hold_lock: 240,
                  },
                  ...opts?._timings,
                },
                _forcedPowerUpPool: opts?._forcedPowerUpPool,
              }),
            )
          : track(await sdk.joinById(rooms[0].roomId, { name: names[i] }));

      spawns.set(r.sessionId, []);
      r.onMessage("item_spawn", (m: ItemSpawnMessage) => {
        spawns.get(r.sessionId)!.push(m);
      });
      r.onMessage("board_sync", (m: BoardSyncMessage) => {
        lastSyncs.set(r.sessionId, m);
        syncCounts.set(r.sessionId, (syncCounts.get(r.sessionId) ?? 0) + 1);
      });
      if (i === 0) {
        r.onMessage("powerup_event", (m: PowerUpEventMessage) => events.push(m));
      }
      rooms.push(r);
    }

    for (const r of rooms) r.send("ready", { ready: true });
    await waitFor(() => rooms.every((r) => r.state.phase === "voting"));

    for (const r of rooms) {
      r.send("vote", {
        mapId: "standard",
        difficultyId: "easy",
        attackMode: opts?.attackMode ?? "everyone",
        flowMode: "down",
        powerUps: "on",
      });
    }
    await waitFor(
      () =>
        rooms.every((r) => r.state.phase === "playing") &&
        rooms.every((r) => (syncCounts.get(r.sessionId) ?? 0) >= 1),
      4000,
    );

    return { rooms, events, spawns, syncCounts, lastSyncs };
  }

  function registerCommonNoopHandlers(r: SDKRoom): void {
    r.onMessage("welcome", () => {});
    r.onMessage("match_start", () => {});
    r.onMessage("lock_ack", () => {});
    r.onMessage("garbage_incoming", () => {});
    r.onMessage("attack_banner", () => {});
    r.onMessage("player_eliminated", () => {});
    r.onMessage("match_showcase", () => {});
  }

  beforeAll(async () => {
    server = new Server({
      transport: new WebSocketTransport({
        pingInterval: 10000,
        pingMaxRetries: 3,
        maxPayload: 64 * 1024,
      }),
    });
    server.define(ROOM_NAME, BrawlRoom);
    await server.listen(0);
    const addr = (server.transport as unknown as { server: { address: () => { port: number } } }).server.address();
    url = `ws://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    for (const r of createdRooms) {
      try {
        await r.leave(true);
      } catch {
        // ignore
      }
    }
    await server.gracefullyShutdown(false);
  });

  it("1. slowmo (Slow-Mo): collects via line clear, halves gravity speed, expires, and cancels surge", async () => {
    const { rooms, events } = await startMatch(2);
    const [p1, p2] = rooms;
    rooms.forEach(registerCommonNoopHandlers);

    // Collect slowmo by clearing a line with a glowing slowmo item
    const lock = prepareOLineClearWithItem(p1.roomId, p1.sessionId, "slowmo");
    p1.send("piece_lock", lock);
    await waitFor(() => p1.state.players.get(p1.sessionId)?.heldPowerUp === "slowmo", 2000);

    // Activate on self
    p1.send("use_powerup");
    await waitFor(
      () => p1.state.players.get(p1.sessionId)?.activeEffects.some((e) => e.id === "slowmo") ?? false,
      2000,
    );

    const eng1 = getServerEngine(p1.roomId, p1.sessionId);
    const now = Date.now();
    const mods = resolveEffectModifiers(p1.state.players.get(p1.sessionId)!.activeEffects, now);
    expect(mods.gravityMultiplier).toBe(0.5);
    expect(eng1.getGravityIntervalMs(mods.gravityMultiplier)).toBeCloseTo(
      eng1.getGravityIntervalMs(1) * 2,
      3,
    );

    // Natural expiry
    await waitFor(() => p1.state.players.get(p1.sessionId)?.activeEffects.length === 0, 1500);

    // Casting slowmo while suffering from surge cancels surge cleanly
    grantHeld(p1.roomId, p2.sessionId, "surge");
    await waitFor(() => p2.state.players.get(p2.sessionId)?.heldPowerUp === "surge");
    p2.send("use_powerup");
    await waitFor(
      () => p1.state.players.get(p1.sessionId)?.activeEffects.some((e) => e.id === "surge") ?? false,
      2000,
    );

    grantHeld(p1.roomId, p1.sessionId, "slowmo");
    await waitFor(() => p1.state.players.get(p1.sessionId)?.heldPowerUp === "slowmo");
    p1.send("use_powerup");
    await waitFor(() => events.some((e) => e.kind === "cancelled" && e.powerUpId === "slowmo"), 2000);
    await waitFor(() => p1.state.players.get(p1.sessionId)?.activeEffects.length === 0, 1500);

    await p1.leave(true);
    await p2.leave(true);
  });

  it("2. surge (Speed Surge): hits only chosen target in Target mode, multiplies gravity 2.5x, expires", async () => {
    const { rooms } = await startMatch(3, { attackMode: "target" });
    const [p1, p2, p3] = rooms;
    rooms.forEach(registerCommonNoopHandlers);

    // Explicitly target P3 (not P2)
    p1.send("set_target", { targetId: p3.sessionId });
    await waitFor(() => p1.state.players.get(p1.sessionId)?.targetId === p3.sessionId, 1500);

    grantHeld(p1.roomId, p1.sessionId, "surge");
    await waitFor(() => p1.state.players.get(p1.sessionId)?.heldPowerUp === "surge");
    p1.send("use_powerup");

    await waitFor(
      () => p3.state.players.get(p3.sessionId)?.activeEffects.some((e) => e.id === "surge") ?? false,
      2000,
    );
    expect(p2.state.players.get(p2.sessionId)?.activeEffects.length).toBe(0);
    expect(p3.state.players.get(p3.sessionId)!.debuffImmuneUntil).toBeGreaterThan(Date.now() - 100);

    const eng3 = getServerEngine(p1.roomId, p3.sessionId);
    const mods = resolveEffectModifiers(p3.state.players.get(p3.sessionId)!.activeEffects, Date.now());
    expect(mods.gravityMultiplier).toBe(2.5);
    expect(eng3.getGravityIntervalMs(mods.gravityMultiplier)).toBeCloseTo(
      eng3.getGravityIntervalMs(1) / 2.5,
      3,
    );

    await waitFor(() => p3.state.players.get(p3.sessionId)?.activeEffects.length === 0, 1500);

    for (const r of rooms) await r.leave(true);
  });

  it("3. shield (Attack Shield): blocks Quad in Everyone mode, sabotage, clutch grace window, expiry, and 1 of 2 concurrent swaps", async () => {
    const { rooms, events } = await startMatch(3, {
      attackMode: "everyone",
      _timings: { shieldClutchGraceMs: 250, swapTelegraphMs: 450, effectDurations: { shield: 260, mirror: 220 } },
    });
    const [p1, p2, p3] = rooms;
    rooms.forEach(registerCommonNoopHandlers);

    // Shield blocks Quad ONLY for shielded P2; unshielded P3 still receives 4 rows
    grantHeld(p1.roomId, p2.sessionId, "shield");
    await waitFor(() => p2.state.players.get(p2.sessionId)?.heldPowerUp === "shield");
    p2.send("use_powerup");
    await waitFor(
      () => p2.state.players.get(p2.sessionId)?.activeEffects.some((e) => e.id === "shield") ?? false,
      2000,
    );

    const quadLock = prepareQuadLock(p1.roomId, p1.sessionId);
    p1.send("piece_lock", quadLock);
    await waitFor(() => events.some((e) => e.kind === "blocked" && e.actorId === p2.sessionId), 2000);
    await waitFor(() => p2.state.players.get(p2.sessionId)?.activeEffects.length === 0, 1500);

    const eng2 = getServerEngine(p1.roomId, p2.sessionId);
    const eng3 = getServerEngine(p1.roomId, p3.sessionId);
    expect(eng2.getTotalPendingGarbage()).toBe(0);
    expect(eng3.getTotalPendingGarbage()).toBe(4);

    // Shield blocks mirror sabotage cleanly
    grantHeld(p1.roomId, p2.sessionId, "shield");
    await waitFor(() => p2.state.players.get(p2.sessionId)?.heldPowerUp === "shield");
    p2.send("use_powerup");
    await waitFor(
      () => p2.state.players.get(p2.sessionId)?.activeEffects.some((e) => e.id === "shield") ?? false,
      2000,
    );
    grantHeld(p1.roomId, p1.sessionId, "mirror");
    await waitFor(() => p1.state.players.get(p1.sessionId)?.heldPowerUp === "mirror");
    p1.send("use_powerup", { targetId: p2.sessionId });
    await waitFor(() => events.some((e) => e.kind === "blocked" && e.note === "Blocked Mirror Controls"), 2000);
    await waitFor(() => p2.state.players.get(p2.sessionId)?.activeEffects.length === 0, 1500);

    // Clutch grace: fresh packet within 250ms IS cancelled
    eng2.queueGarbage({
      id: "fresh_g",
      rows: 2,
      gapCols: [1, 2],
      senderId: p1.sessionId,
      senderName: "Alpha",
      senderColorIndex: 0,
      createdAt: Date.now(),
      readyAt: Date.now() + GARBAGE_WARNING_MS,
    });
    grantHeld(p1.roomId, p2.sessionId, "shield");
    await waitFor(() => p2.state.players.get(p2.sessionId)?.heldPowerUp === "shield");
    p2.send("use_powerup");
    await waitFor(() => eng2.getTotalPendingGarbage() === 0, 2000);

    // Stale packet older than 250ms is NOT cancelled; shield stays active and expires naturally
    eng2.queueGarbage({
      id: "old_g",
      rows: 2,
      gapCols: [3, 4],
      senderId: p1.sessionId,
      senderName: "Alpha",
      senderColorIndex: 0,
      createdAt: Date.now() - 1000,
      readyAt: Date.now() + GARBAGE_WARNING_MS,
    });
    grantHeld(p1.roomId, p2.sessionId, "shield");
    await waitFor(() => p2.state.players.get(p2.sessionId)?.heldPowerUp === "shield");
    p2.send("use_powerup");
    await waitFor(
      () => p2.state.players.get(p2.sessionId)?.activeEffects.some((e) => e.id === "shield") ?? false,
      2000,
    );
    expect(eng2.getTotalPendingGarbage()).toBe(2);
    await waitFor(() => p2.state.players.get(p2.sessionId)?.activeEffects.length === 0, 1500);

    // Shield blocks 1 of 2 concurrent swaps targeting P2 and PRESERVES the 2nd swap's telegraph
    grantHeld(p1.roomId, p1.sessionId, "swap");
    grantHeld(p1.roomId, p3.sessionId, "swap");
    await waitFor(
      () =>
        p1.state.players.get(p1.sessionId)?.heldPowerUp === "swap" &&
        p3.state.players.get(p3.sessionId)?.heldPowerUp === "swap",
    );
    p1.send("use_powerup", { targetId: p2.sessionId });
    await sleep(40);
    p3.send("use_powerup", { targetId: p2.sessionId });
    await waitFor(() => p2.state.players.get(p2.sessionId)!.swapTelegraphEndsAt > 0, 2000);

    grantHeld(p1.roomId, p2.sessionId, "shield");
    await waitFor(() => p2.state.players.get(p2.sessionId)?.heldPowerUp === "shield");
    p2.send("use_powerup");
    await waitFor(() => events.some((e) => e.kind === "blocked" && e.note === "Blocked Swap"), 2000);
    // Remaining 2nd swap telegraph stays visible with Gamma as sender until it fires
    await waitFor(() => p2.state.players.get(p2.sessionId)?.swapTelegraphFrom === "Gamma", 1500);
    expect(p2.state.players.get(p2.sessionId)!.swapTelegraphEndsAt).toBeGreaterThan(Date.now() - 50);

    for (const r of rooms) await r.leave(true);
  });

  it("4. mirror (Mirror Controls): applies mirrorLateral, expires, and overflows follow-up sabotage during immunity", async () => {
    const { rooms, events } = await startMatch(2, {
      _timings: { effectDurations: { mirror: 180, fog: 200 }, debuffImmunityMs: 600 },
    });
    const [p1, p2] = rooms;
    rooms.forEach(registerCommonNoopHandlers);

    grantHeld(p1.roomId, p1.sessionId, "mirror");
    await waitFor(() => p1.state.players.get(p1.sessionId)?.heldPowerUp === "mirror");
    p1.send("use_powerup");
    await waitFor(
      () => p2.state.players.get(p2.sessionId)?.activeEffects.some((e) => e.id === "mirror") ?? false,
      2000,
    );
    expect(
      resolveEffectModifiers(p2.state.players.get(p2.sessionId)!.activeEffects, Date.now()).mirrorLateral,
    ).toBe(true);

    // Wait for mirror to expire, leaving target inside post-expiry immunity window
    await waitFor(() => p2.state.players.get(p2.sessionId)?.activeEffects.length === 0, 1500);
    expect(p2.state.players.get(p2.sessionId)!.debuffImmuneUntil).toBeGreaterThan(Date.now());

    const eng2 = getServerEngine(p1.roomId, p2.sessionId);
    const beforeGarbage = eng2.getTotalPendingGarbage();
    grantHeld(p1.roomId, p1.sessionId, "fog");
    await waitFor(() => p1.state.players.get(p1.sessionId)?.heldPowerUp === "fog");
    p1.send("use_powerup");
    await waitFor(() => events.some((e) => e.kind === "overflow" && e.powerUpId === "fog"), 2000);
    expect(eng2.getTotalPendingGarbage()).toBe(beforeGarbage + 2);

    await p1.leave(true);
    await p2.leave(true);
  });

  it("5. fog (Blindfold): applies hidePreview and expires cleanly", async () => {
    const { rooms } = await startMatch(2, {
      _timings: { effectDurations: { fog: 200 } },
    });
    const [p1, p2] = rooms;
    rooms.forEach(registerCommonNoopHandlers);

    grantHeld(p1.roomId, p1.sessionId, "fog");
    await waitFor(() => p1.state.players.get(p1.sessionId)?.heldPowerUp === "fog");
    p1.send("use_powerup");
    await waitFor(
      () => p2.state.players.get(p2.sessionId)?.activeEffects.some((e) => e.id === "fog") ?? false,
      2000,
    );
    expect(
      resolveEffectModifiers(p2.state.players.get(p2.sessionId)!.activeEffects, Date.now()).hidePreview,
    ).toBe(true);

    await waitFor(() => p2.state.players.get(p2.sessionId)?.activeEffects.length === 0, 1500);

    await p1.leave(true);
    await p2.leave(true);
  });

  it("6. hold_lock (Hold Lock): preserves held piece, rejects usedHold without altering next queue, unlocks on expiry", async () => {
    const { rooms, syncCounts } = await startMatch(2, {
      _timings: { effectDurations: { hold_lock: 240 } },
    });
    const [p1, p2] = rooms;
    rooms.forEach(registerCommonNoopHandlers);

    // P2 holds their first piece before hold_lock hits
    const eng2 = getServerEngine(p1.roomId, p2.sessionId);
    const firstPiece = eng2.active!.type;
    eng2.holdPiece(false);
    expect(eng2.hold).toBe(firstPiece);
    // Drop once so canHold resets to true cleanly
    p2.send("piece_lock", buildDropLock(eng2, false));
    await waitFor(() => eng2.canHold === true && eng2.pieceIndex >= 2, 2000);
    const expectedNext = eng2.peekNext(5);
    const heldBefore = eng2.hold;
    const syncsBefore = syncCounts.get(p2.sessionId) ?? 0;

    grantHeld(p1.roomId, p1.sessionId, "hold_lock");
    await waitFor(() => p1.state.players.get(p1.sessionId)?.heldPowerUp === "hold_lock");
    p1.send("use_powerup");
    await waitFor(
      () => p2.state.players.get(p2.sessionId)?.activeEffects.some((e) => e.id === "hold_lock") ?? false,
      2000,
    );
    expect(
      resolveEffectModifiers(p2.state.players.get(p2.sessionId)!.activeEffects, Date.now()).lockHold,
    ).toBe(true);

    // Next queue is untouched (no forced S/Z pieces)
    expect(eng2.peekNext(5)).toEqual(expectedNext);
    expect(eng2.hold).toBe(heldBefore);

    // Attempt locked hold -> rejected and resynced
    p2.send("piece_lock", buildDropLock(eng2, true));
    await waitFor(() => (syncCounts.get(p2.sessionId) ?? 0) > syncsBefore, 2000);
    expect(eng2.hold).toBe(heldBefore);

    // Wait for expiry -> hold works again
    await waitFor(() => p2.state.players.get(p2.sessionId)?.activeEffects.length === 0, 1500);
    const activeBeforeHold = eng2.active!.type;
    const sim = new BoardEngine(eng2.mapId, eng2.difficultyId, eng2.seed);
    sim.loadSnapshot(eng2.serializeSnapshot());
    expect(sim.holdPiece(false)).toBe(true);
    p2.send("piece_lock", buildDropLock(sim, true));
    await waitFor(() => eng2.hold === activeBeforeHold, 2000);

    await p1.leave(true);
    await p2.leave(true);
  });

  it("7. sweep (Bottom Sweep): no-op on empty board, clears 2-row partial stack w/ garbage & items, caps at 3 of 4+ rows", async () => {
    const { rooms, events } = await startMatch(2);
    const [p1, p2] = rooms;
    rooms.forEach(registerCommonNoopHandlers);

    const eng1 = getServerEngine(p1.roomId, p1.sessionId);
    const bottomY = 19 + HIDDEN_ROWS;

    // Empty board sweep = safe no-op
    const epoch0 = eng1.boardEpoch;
    grantHeld(p1.roomId, p1.sessionId, "sweep");
    await waitFor(() => p1.state.players.get(p1.sessionId)?.heldPowerUp === "sweep");
    p1.send("use_powerup");
    await waitFor(() => events.some((e) => e.powerUpId === "sweep" && e.note === "-0 rows"), 2000);
    expect(eng1.boardEpoch).toBe(epoch0);
    expect(eng1.rowsSent).toBe(0);

    // Partial 2-row stack with garbage sender + glowing item block
    for (let x = 0; x < eng1.cols; x++) {
      eng1.setCell(x, bottomY, x === 0 ? 0 : GARBAGE_CELL_BASE + 1);
      eng1.setCell(x, bottomY - 1, x === 1 ? 0 : 2);
    }
    eng1.rowSenders[bottomY] = "Beta";
    eng1.setItemCell(4, bottomY, POWERUP_TO_CODE.swap);

    grantHeld(p1.roomId, p1.sessionId, "sweep");
    await waitFor(() => p1.state.players.get(p1.sessionId)?.heldPowerUp === "sweep");
    p1.send("use_powerup");
    await waitFor(() => events.some((e) => e.powerUpId === "sweep" && e.note === "-2 rows"), 2000);
    expect(eng1.getCell(3, bottomY)).toBe(0);
    expect(eng1.rowSenders[bottomY]).toBe("");
    expect(eng1.rowsSent).toBe(0);
    await waitFor(() => p1.state.players.get(p1.sessionId)?.heldPowerUp === "", 1500);
    expect(events.some((e) => e.kind === "collected" || e.kind === "offer")).toBe(false);

    // 4-row stack -> sweeps strictly bottom 3 rows, shifting row 4 (marker color 6) down to bottom
    for (let offset = 0; offset < 4; offset++) {
      const val = offset === 3 ? 6 : 2;
      eng1.setCell(0, bottomY - offset, val);
    }
    grantHeld(p1.roomId, p1.sessionId, "sweep");
    await waitFor(() => p1.state.players.get(p1.sessionId)?.heldPowerUp === "sweep");
    p1.send("use_powerup");
    await waitFor(() => events.some((e) => e.powerUpId === "sweep" && e.note === "-3 rows"), 2000);
    expect(eng1.getCell(0, bottomY)).toBe(6);
    expect(eng1.getCell(0, bottomY - 1)).toBe(0);

    await p1.leave(true);
    await p2.leave(true);
  });

  it("8. swap (Board Swap): targets leader in Everyone mode, clears top 4 safety rows, refunds on mid-telegraph elimination or disconnect", async () => {
    const { rooms, events } = await startMatch(3, {
      attackMode: "everyone",
      _timings: { swapTelegraphMs: 260, reconnectGraceMs: 2000 },
    });
    const [p1, p2, p3] = rooms;
    rooms.forEach(registerCommonNoopHandlers);

    const eng1 = getServerEngine(p1.roomId, p1.sessionId);
    const eng2 = getServerEngine(p1.roomId, p2.sessionId);
    const eng3 = getServerEngine(p1.roomId, p3.sessionId);
    const bottomY = 19 + HIDDEN_ROWS;

    // Make P3 the score leader so P1's Swap auto-targets P3
    eng2.score = 100;
    eng3.score = 900;
    getServerRoom(p1.roomId).state.players.get(p2.sessionId)!.score = 100;
    getServerRoom(p1.roomId).state.players.get(p3.sessionId)!.score = 900;
    eng1.setCell(0, bottomY, 1);
    eng3.setCell(2, bottomY, 5);
    eng3.setCell(4, HIDDEN_ROWS + 1, 7); // inside top 4 safety zone -> must be cleared
    const epoch1Before = eng1.boardEpoch;
    const epoch3Before = eng3.boardEpoch;

    grantHeld(p1.roomId, p1.sessionId, "swap");
    await waitFor(() => p1.state.players.get(p1.sessionId)?.heldPowerUp === "swap");
    p1.send("use_powerup"); // no targetId -> leader (P3)
    await waitFor(() => p3.state.players.get(p3.sessionId)?.swapTelegraphFrom === "Alpha", 2000);
    expect(p2.state.players.get(p2.sessionId)!.swapTelegraphEndsAt).toBe(0);

    await waitFor(() => events.some((e) => e.kind === "swap_done"), 2500);
    expect(eng1.getCell(2, bottomY)).toBe(5);
    expect(eng3.getCell(0, bottomY)).toBe(1);
    expect(eng1.boardEpoch).toBe(epoch1Before + 1);
    expect(eng3.boardEpoch).toBe(epoch3Before + 1);
    for (let y = 0; y < HIDDEN_ROWS + SWAP_SAFETY_CLEAR_ROWS; y++) {
      for (let x = 0; x < eng1.cols; x++) {
        expect(eng1.getCell(x, y)).toBe(0);
        expect(eng3.getCell(x, y)).toBe(0);
      }
    }

    // Mid-telegraph target elimination refunds swap to caster
    grantHeld(p1.roomId, p1.sessionId, "swap");
    await waitFor(() => p1.state.players.get(p1.sessionId)?.heldPowerUp === "swap");
    p1.send("use_powerup", { targetId: p2.sessionId });
    await waitFor(() => p2.state.players.get(p2.sessionId)!.swapTelegraphEndsAt > 0, 2000);
    p2.send("piece_lock", prepareInstantTopOut(p1.roomId, p2.sessionId));
    await waitFor(() => events.some((e) => e.kind === "swap_refunded"), 2000);
    await waitFor(() => p1.state.players.get(p1.sessionId)?.heldPowerUp === "swap", 1500);

    // Mid-telegraph target disconnect refunds swap to caster when telegraph fires
    p1.send("use_powerup", { targetId: p3.sessionId });
    await waitFor(() => p3.state.players.get(p3.sessionId)!.swapTelegraphEndsAt > 0, 2000);
    const refundsBefore = events.filter((e) => e.kind === "swap_refunded").length;
    await p3.leave(true);
    await waitFor(() => events.filter((e) => e.kind === "swap_refunded").length > refundsBefore, 2500);
    await waitFor(() => p1.state.players.get(p1.sessionId)?.heldPowerUp === "swap", 1500);

    await p1.leave(true);
    await p2.leave(true);
  });

  it("9. spawn cap (max 2), explicit decline (+200) vs accept (+100), and Play Again vote recycling", async () => {
    const { rooms, spawns } = await startMatch(2, {
      _forcedPowerUpPool: ["sweep"],
      _timings: { itemSpawnPieceInterval: 1, pendingOfferMs: 2000 },
    });
    const [p1, p2] = rooms;
    rooms.forEach(registerCommonNoopHandlers);

    const serverEng1 = getServerEngine(p1.roomId, p1.sessionId);
    const sim1 = new BoardEngine(serverEng1.mapId, serverEng1.difficultyId, serverEng1.seed);
    sim1.loadSnapshot(serverEng1.serializeSnapshot());
    // Drop 4 pieces -> board item count MUST stay capped at MAX_BOARD_ITEM_BLOCKS (2)
    for (let i = 0; i < 4; i++) {
      p1.send("piece_lock", buildDropLock(sim1));
      sim1.hardDrop(Date.now(), false);
      await sleep(35);
    }
    await waitFor(() => (spawns.get(p1.sessionId)?.length ?? 0) >= MAX_BOARD_ITEM_BLOCKS, 2000);
    await sleep(60);
    expect(serverEng1.countItemBlocks()).toBeLessThanOrEqual(MAX_BOARD_ITEM_BLOCKS);

    // Explicit decline (+200)
    grantHeld(p1.roomId, p1.sessionId, "slowmo");
    await waitFor(() => p1.state.players.get(p1.sessionId)?.heldPowerUp === "slowmo");
    p1.send("piece_lock", prepareOLineClearWithItem(p1.roomId, p1.sessionId, "fog"));
    await waitFor(() => p1.state.players.get(p1.sessionId)?.pendingPowerUp === "fog", 2000);
    const scoreBeforeDecline = p1.state.players.get(p1.sessionId)!.score;
    p1.send("replace_powerup", { accept: false });
    await waitFor(() => p1.state.players.get(p1.sessionId)?.pendingPowerUp === "", 1500);
    expect(p1.state.players.get(p1.sessionId)!.heldPowerUp).toBe("slowmo");
    expect(p1.state.players.get(p1.sessionId)!.score).toBe(scoreBeforeDecline + SWAP_OFFER_KEEP_SCORE);

    // Explicit accept (+100)
    p1.send("piece_lock", prepareOLineClearWithItem(p1.roomId, p1.sessionId, "mirror"));
    await waitFor(() => p1.state.players.get(p1.sessionId)?.pendingPowerUp === "mirror", 2000);
    const scoreBeforeAccept = p1.state.players.get(p1.sessionId)!.score;
    p1.send("replace_powerup", { accept: true });
    await waitFor(() => p1.state.players.get(p1.sessionId)?.pendingPowerUp === "", 1500);
    expect(p1.state.players.get(p1.sessionId)!.heldPowerUp).toBe("mirror");
    expect(p1.state.players.get(p1.sessionId)!.score).toBe(scoreBeforeAccept + SWAP_OFFER_ACCEPT_SCORE);

    // Play Again 'same' keeps powerUpsEnabled = true
    p2.send("piece_lock", prepareInstantTopOut(p1.roomId, p2.sessionId));
    await waitFor(() => p1.state.phase === "results", 3000);
    p1.send("play_again", { vote: "same" });
    p2.send("play_again", { vote: "same" });
    await waitFor(() => p1.state.phase === "playing", 3000);
    expect(p1.state.powerUpsEnabled).toBe(true);

    // Play Again 'revote' pre-fills votePowerUps = "on"
    p2.send("piece_lock", prepareInstantTopOut(p1.roomId, p2.sessionId));
    await waitFor(() => p1.state.phase === "results", 3000);
    p1.send("play_again", { vote: "revote" });
    p2.send("play_again", { vote: "revote" });
    await waitFor(() => p1.state.phase === "voting", 3000);
    expect(p1.state.players.get(p1.sessionId)?.votePowerUps).toBe("on");
    expect(p2.state.players.get(p2.sessionId)?.votePowerUps).toBe("on");

    await p1.leave(true);
    await p2.leave(true);
  });

  it("10. Ultra Tall (10x44) & Ultra Wide (22x20): amplified 1.5x durations, 2-charge shield, 5-row sweep, 4-row overflow, 3-item cap, amplified attacks", async () => {
    const startUltra = async (mapId: "ultra_tall" | "ultra_wide") => {
      const sdk1 = new SDKClient(url);
      const sdk2 = new SDKClient(url);
      const events: PowerUpEventMessage[] = [];
      const syncCounts = new Map<string, number>();
      const spawns: ItemSpawnMessage[] = [];

      const p1 = track(
        await sdk1.create(ROOM_NAME, {
          name: "UltraA",
          _timings: { votingMs: 1200, countdownMs: 60, allVotedDelayMs: 40, playAgainMs: 1500 },
          _forcedPowerUpPool: ["shield"],
        }),
      );
      const p2 = track(await sdk2.joinById(p1.roomId, { name: "UltraB" }));
      for (const r of [p1, p2]) {
        registerCommonNoopHandlers(r);
        r.onMessage("board_sync", () => syncCounts.set(r.sessionId, (syncCounts.get(r.sessionId) ?? 0) + 1));
      }
      p1.onMessage("powerup_event", (m: PowerUpEventMessage) => events.push(m));
      p1.onMessage("item_spawn", (m: ItemSpawnMessage) => spawns.push(m));

      p1.send("ready", { ready: true });
      p2.send("ready", { ready: true });
      await waitFor(() => p1.state.phase === "voting");
      for (const r of [p1, p2]) {
        r.send("vote", { mapId, difficultyId: "easy", attackMode: "everyone", flowMode: "down", powerUps: "on" });
      }
      await waitFor(
        () =>
          p1.state.phase === "playing" &&
          (syncCounts.get(p1.sessionId) ?? 0) >= 1 &&
          (syncCounts.get(p2.sessionId) ?? 0) >= 1,
        4000,
      );
      return { p1, p2, events, spawns };
    };

    // --- ULTRA TALL (10 x 44) ---
    {
      const { p1, p2, events, spawns } = await startUltra("ultra_tall");
      expect(p1.state.mapId).toBe("ultra_tall");
      const eng1 = getServerEngine(p1.roomId, p1.sessionId);
      const eng2 = getServerEngine(p1.roomId, p2.sessionId);
      expect(eng1.cols).toBe(10);
      expect(eng1.visibleRows).toBe(44);

      // 1.5x duration on Ultra: Shield lasts 15s instead of 10s, 2 charges!
      grantHeld(p1.roomId, p2.sessionId, "shield");
      await waitFor(() => p2.state.players.get(p2.sessionId)?.heldPowerUp === "shield");
      const tBefore = Date.now();
      p2.send("use_powerup");
      await waitFor(() => p2.state.players.get(p2.sessionId)?.activeEffects.some((e) => e.id === "shield") ?? false);
      const shieldEff = p2.state.players.get(p2.sessionId)!.activeEffects.find((e) => e.id === "shield")!;
      expect(shieldEff.charges).toBe(2);
      expect(shieldEff.expiresAt - tBefore).toBeGreaterThanOrEqual(14_000);

      // Hit #1 consumes 1 charge (1 remaining!)
      grantHeld(p1.roomId, p1.sessionId, "mirror");
      await waitFor(() => p1.state.players.get(p1.sessionId)?.heldPowerUp === "mirror");
      p1.send("use_powerup");
      await waitFor(() => events.some((e) => e.kind === "blocked" && e.note?.includes("1 left")), 2000);
      await waitFor(() => (p2.state.players.get(p2.sessionId)?.activeEffects.find((e) => e.id === "shield")?.charges ?? 0) === 1);

      // Hit #2 consumes final charge (shield removed!)
      grantHeld(p1.roomId, p1.sessionId, "fog");
      await waitFor(() => p1.state.players.get(p1.sessionId)?.heldPowerUp === "fog");
      p1.send("use_powerup");
      await waitFor(() => p2.state.players.get(p2.sessionId)?.activeEffects.length === 0, 2000);

      // 5-row Bottom Sweep on Ultra
      const bottomY = eng1.visibleRows - 1 + HIDDEN_ROWS;
      for (let offset = 0; offset < 6; offset++) {
        eng1.setCell(0, bottomY - offset, offset === 5 ? 6 : 2);
      }
      grantHeld(p1.roomId, p1.sessionId, "sweep");
      await waitFor(() => p1.state.players.get(p1.sessionId)?.heldPowerUp === "sweep");
      p1.send("use_powerup");
      await waitFor(() => events.some((e) => e.powerUpId === "sweep" && e.sweepRows === 5), 2000);
      expect(eng1.getCell(0, bottomY)).toBe(6);

      // 4-row anti-stunlock overflow on Ultra
      grantHeld(p1.roomId, p1.sessionId, "mirror");
      await waitFor(() => p1.state.players.get(p1.sessionId)?.heldPowerUp === "mirror");
      p1.send("use_powerup");
      await waitFor(() => p2.state.players.get(p2.sessionId)?.activeEffects.some((e) => e.id === "mirror") ?? false);
      const beforeOverflow = eng2.getTotalPendingGarbage();
      grantHeld(p1.roomId, p1.sessionId, "fog");
      await waitFor(() => p1.state.players.get(p1.sessionId)?.heldPowerUp === "fog");
      p1.send("use_powerup");
      await waitFor(() => events.some((e) => e.kind === "overflow" && e.note === "+4 rows"), 2000);
      expect(eng2.getTotalPendingGarbage()).toBe(beforeOverflow + 4);

      // Amplified item spawn: piece interval 4, max 3 items on Ultra
      const sim1 = new BoardEngine(eng1.mapId, eng1.difficultyId, eng1.seed);
      sim1.loadSnapshot(eng1.serializeSnapshot());
      for (let i = 0; i < 12; i++) {
        p1.send("piece_lock", buildDropLock(sim1));
        sim1.hardDrop(Date.now(), false);
        await sleep(25);
      }
      await waitFor(() => spawns.length >= 3, 2500);
      expect(eng1.countItemBlocks()).toBeLessThanOrEqual(3);

      await p1.leave(true);
      await p2.leave(true);
    }

    // --- ULTRA WIDE (22 x 20) ---
    {
      const { p1, p2 } = await startUltra("ultra_wide");
      expect(p1.state.mapId).toBe("ultra_wide");
      const eng1 = getServerEngine(p1.roomId, p1.sessionId);
      const eng2 = getServerEngine(p1.roomId, p2.sessionId);
      expect(eng1.cols).toBe(22);
      expect(eng1.visibleRows).toBe(20);

      // Quad on Ultra Wide (with 1 leftover block to avoid PC) sends ceil(4 * 1.5) = 6 rows!
      const bottomY = 19 + HIDDEN_ROWS;
      for (let y = bottomY - 3; y <= bottomY; y++) {
        for (let x = 0; x < eng1.cols; x++) {
          eng1.setCell(x, y, x === 0 ? 0 : 3);
        }
      }
      eng1.setCell(10, bottomY - 4, 2);
      eng1.spawnPieceOfType("I");
      eng1.active!.x = -2;
      eng1.active!.y = bottomY - 3;
      eng1.active!.rot = 1;
      p1.send("piece_lock", {
        pieceIndex: eng1.pieceIndex,
        usedHold: false,
        type: "I",
        x: -2,
        y: bottomY - 3,
        rot: 1,
        lastActionWasRotation: false,
        lastKickIndex: -1,
        hardDropDist: 0,
        softDropCells: 0,
        boardEpoch: eng1.boardEpoch,
      });
      await waitFor(() => eng2.getTotalPendingGarbage() === 6, 2000);

      await p1.leave(true);
      await p2.leave(true);
    }
  });
});

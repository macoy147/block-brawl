import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Server, WebSocketTransport } from "colyseus";
import { Client as SDKClient, type Room as SDKRoom } from "@colyseus/sdk";
import {
  BoardEngine,
  HIDDEN_ROWS,
  POWERUP_TO_CODE,
  ROOM_NAME,
  type PieceLockMessage,
  type PowerUpEventMessage,
} from "@block-brawl/shared";
import { BrawlRoom, activeRooms } from "../rooms/BrawlRoom.js";
import { BotController, chooseBestBotPlacement } from "../bot/BotController.js";

function waitFor(predicate: () => boolean, timeoutMs = 6000, stepMs = 25): Promise<void> {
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

function buildDropLock(engine: BoardEngine): PieceLockMessage {
  const active = engine.active!;
  const gy = engine.getGhostY();
  return {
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
    boardEpoch: engine.boardEpoch,
  };
}

describe("BotController & placement evaluator", () => {
  it("chooses fast, legal placements across standard, ultra_tall, and ultra_wide", () => {
    for (const mapId of ["standard", "ultra_tall", "ultra_wide"] as const) {
      for (const diff of ["easy", "normal", "hard"] as const) {
        const eng = new BoardEngine(mapId, diff, 123);
        eng.spawnNextPiece();
        const t0 = performance.now();
        const plan = chooseBestBotPlacement(eng, diff, { rng: () => 0.99 });
        const dt = performance.now() - t0;
        expect(plan).not.toBeNull();
        expect(eng.canPlace(plan!.type, plan!.targetX, plan!.landingY, plan!.targetRot)).toBe(true);
        expect(dt).toBeLessThan(25);
      }
    }
  });

  it("prioritizes clearing glowing item blocks and obeys hold_lock", () => {
    const eng = new BoardEngine("standard", "hard", 7);
    const bottomY = 19 + HIDDEN_ROWS;
    // Set up a row clearable with an O piece at cols 4..5 containing a glowing Shield item
    for (let y = bottomY - 1; y <= bottomY; y++) {
      for (let x = 0; x < eng.cols; x++) {
        eng.setCell(x, y, x === 4 || x === 5 ? 0 : 2);
      }
    }
    eng.setItemCell(1, bottomY, POWERUP_TO_CODE.shield);
    eng.spawnPieceOfType("O");

    const plan = chooseBestBotPlacement(eng, "hard", { rng: () => 0.99, holdLocked: true });
    expect(plan).not.toBeNull();
    expect(plan!.useHold).toBe(false);
    expect(plan!.targetX).toBe(4);
  });

  it("reacts immediately with Shield under swap telegraph and Sweep on tall stack", () => {
    const bot = new BotController("hard", () => 0.01);
    const eng = new BoardEngine("standard", "hard", 11);
    eng.spawnNextPiece();

    const swapAction = bot.decidePowerUpAction(
      {
        heldPowerUp: "shield",
        pendingPowerUp: "",
        pendingPowerUpExpiresAt: 0,
        swapTelegraphEndsAt: Date.now() + 1000,
        activeEffects: [],
      },
      eng,
      Date.now(),
      "standard",
    );
    expect(swapAction).toEqual({ action: "use" });

    // Fill 5 rows so Sweep triggers quickly
    for (let r = 15; r <= 19; r++) {
      eng.setCell(0, r + HIDDEN_ROWS, 2);
    }
    const now = Date.now();
    bot.decidePowerUpAction(
      { heldPowerUp: "sweep", pendingPowerUp: "", pendingPowerUpExpiresAt: 0, swapTelegraphEndsAt: 0, activeEffects: [] },
      eng,
      now,
      "standard",
    );
    const sweepAction = bot.decidePowerUpAction(
      { heldPowerUp: "sweep", pendingPowerUp: "", pendingPowerUpExpiresAt: 0, swapTelegraphEndsAt: 0, activeEffects: [] },
      eng,
      now + 400,
      "standard",
    );
    expect(sweepAction).toEqual({ action: "use" });
  });
});

describe("Solo Practice with Bots integration", () => {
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
    throw new Error(`Room ${roomCode} not found`);
  }

  function getServerEngine(roomCode: string, sessionId: string): BoardEngine {
    const srv = getServerRoom(roomCode) as unknown as { engines: Map<string, BoardEngine> };
    const eng = srv.engines.get(sessionId);
    if (!eng) throw new Error(`Engine for ${sessionId} not found`);
    return eng;
  }

  function registerNoop(r: SDKRoom): void {
    r.onMessage("welcome", () => {});
    r.onMessage("match_start", () => {});
    r.onMessage("board_sync", () => {});
    r.onMessage("lock_ack", () => {});
    r.onMessage("garbage_incoming", () => {});
    r.onMessage("attack_banner", () => {});
    r.onMessage("item_spawn", () => {});
    r.onMessage("player_eliminated", () => {});
    r.onMessage("match_showcase", () => {});
  }

  beforeAll(async () => {
    server = new Server({
      transport: new WebSocketTransport({ pingInterval: 10000, pingMaxRetries: 3, maxPayload: 64 * 1024 }),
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

  it("keeps pure 1P Solo unchanged when botCount is 0", async () => {
    const sdk = new SDKClient(url);
    const solo = track(
      await sdk.create(ROOM_NAME, {
        name: "PureSolo",
        solo: true,
        _timings: { votingMs: 1200, countdownMs: 50, allVotedDelayMs: 40 },
      }),
    );
    registerNoop(solo);
    solo.onMessage("powerup_event", () => {});
    await waitFor(() => solo.state.phase === "voting");
    solo.send("vote", { mapId: "standard", difficultyId: "normal", flowMode: "down", botCount: 0, powerUps: "on" });
    solo.send("start_solo_now");
    await waitFor(() => solo.state.phase === "playing", 3000);
    expect(solo.state.initialPlayerCount).toBe(1);
    expect(solo.state.powerUpsEnabled).toBe(false);
    expect(solo.state.players.size).toBe(1);
    await solo.leave(true);
  });

  it("spawns 3 Hard bots with Power-Ups On, bots play & use items, ends immediately when human tops out, and recycles on Play Again", async () => {
    const sdk = new SDKClient(url);
    const solo = track(
      await sdk.create(ROOM_NAME, {
        name: "Human",
        solo: true,
        _timings: {
          votingMs: 1200,
          countdownMs: 50,
          allVotedDelayMs: 40,
          playAgainMs: 1500,
          itemSpawnPieceInterval: 1,
        },
      }),
    );
    registerNoop(solo);
    const puEvents: PowerUpEventMessage[] = [];
    solo.onMessage("powerup_event", (m: PowerUpEventMessage) => puEvents.push(m));

    await waitFor(() => solo.state.phase === "voting");
    solo.send("vote", {
      mapId: "standard",
      difficultyId: "hard",
      attackMode: "target",
      flowMode: "down",
      botCount: 3,
      powerUps: "on",
    });
    solo.send("start_solo_now");
    await waitFor(() => solo.state.phase === "playing", 3000);

    expect(solo.state.isSoloRoom).toBe(true);
    expect(solo.state.botCount).toBe(3);
    expect(solo.state.initialPlayerCount).toBe(4);
    expect(solo.state.attackMode).toBe("target");
    expect(solo.state.powerUpsEnabled).toBe(true);

    const botIds: string[] = [];
    solo.state.players.forEach((p, sid) => {
      if (p.isBot) botIds.push(sid);
    });
    expect(botIds).toHaveLength(3);

    // Grant bot_1 a Surge power-up and wait for bot AI to actively play & fire it
    const srvRoom = getServerRoom(solo.roomId);
    srvRoom.state.players.get("bot_1")!.heldPowerUp = "surge";

    await waitFor(
      () =>
        botIds.some((id) => (solo.state.players.get(id)?.score ?? 0) > 0) &&
        puEvents.some((e) => e.kind === "used" && e.actorId === "bot_1" && e.powerUpId === "surge"),
      5000,
    );

    // Eliminate the human -> match must finish immediately with unique ranks 1..4 (no waiting on bots)
    const humanEng = getServerEngine(solo.roomId, solo.sessionId);
    for (let x = 0; x < humanEng.cols; x++) {
      humanEng.setCell(x, HIDDEN_ROWS, 2);
    }
    humanEng.spawnPieceOfType("O");
    solo.send("piece_lock", buildDropLock(humanEng));

    await waitFor(() => solo.state.phase === "results", 3000);
    const placements = new Set<number>();
    solo.state.players.forEach((p) => placements.add(p.placement));
    expect(placements.size).toBe(4);
    expect(solo.state.players.get(solo.sessionId)?.placement).toBeGreaterThanOrEqual(2);

    // Play Again 'same' keeps 3 bots & powerUpsEnabled=true
    solo.send("play_again", { vote: "same" });
    await waitFor(() => solo.state.phase === "playing", 3000);
    expect(solo.state.botCount).toBe(3);
    expect(solo.state.initialPlayerCount).toBe(4);
    expect(solo.state.powerUpsEnabled).toBe(true);

    // Play Again 'revote' removes bots cleanly during voting and recycles botCount + votePowerUps
    const humanEng2 = getServerEngine(solo.roomId, solo.sessionId);
    for (let x = 0; x < humanEng2.cols; x++) {
      humanEng2.setCell(x, HIDDEN_ROWS, 2);
    }
    humanEng2.spawnPieceOfType("O");
    solo.send("piece_lock", buildDropLock(humanEng2));
    await waitFor(() => solo.state.phase === "results", 3000);

    solo.send("play_again", { vote: "revote" });
    await waitFor(() => solo.state.phase === "voting", 3000);
    expect(solo.state.players.size).toBe(1);
    expect(solo.state.botCount).toBe(3);
    expect(solo.state.players.get(solo.sessionId)?.votePowerUps).toBe("on");

    await solo.leave(true);
  });

  it("supports max 7 bots (8 total boards) and lets human decide Chaos flow_pick immediately", async () => {
    const sdk = new SDKClient(url);
    const solo = track(
      await sdk.create(ROOM_NAME, {
        name: "ChaosHuman",
        solo: true,
        _timings: {
          votingMs: 1200,
          countdownMs: 50,
          allVotedDelayMs: 40,
          flowPickMs: 4000,
          flowResumeCountdownMs: 60,
          chaosShiftIntervalMs: 250,
        },
      }),
    );
    registerNoop(solo);
    solo.onMessage("powerup_event", () => {});

    await waitFor(() => solo.state.phase === "voting");
    solo.send("vote", {
      mapId: "standard",
      difficultyId: "easy",
      attackMode: "everyone",
      flowMode: "chaos",
      botCount: 7,
      powerUps: "on",
    });
    solo.send("start_solo_now");
    await waitFor(() => solo.state.phase === "playing", 3000);
    expect(solo.state.initialPlayerCount).toBe(8);

    // Wait for Chaos pause, then human picks 'right' -> resolves immediately without waiting on 7 bots
    await waitFor(() => solo.state.phase === "flow_pick", 3000);
    solo.send("flow_pick", { direction: "right" });
    await waitFor(() => solo.state.phase === "playing" && solo.state.activeFlow === "right", 3000);

    await solo.leave(true);
  });
});

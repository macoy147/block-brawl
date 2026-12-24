import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Server, WebSocketTransport } from "colyseus";
import { Client as SDKClient, type Room as SDKRoom } from "@colyseus/sdk";
import {
  BoardEngine,
  GARBAGE_WARNING_MS,
  HIDDEN_ROWS,
  POWERUP_TO_CODE,
  ROOM_NAME,
  SWAP_OFFER_ACCEPT_SCORE,
  SWAP_OFFER_KEEP_SCORE,
  getPieceCells,
  type AttackBannerMessage,
  type BoardSyncMessage,
  type GarbageIncomingMessage,
  type ItemSpawnMessage,
  type LockAckMessage,
  type MatchShowcaseMessage,
  type PieceLockMessage,
  type PlayerEliminatedMessage,
  type PowerUpEventMessage,
  type PowerUpId,
  type RotationState,
  type SoundboardPlayMessage,
  type VoiceSignalRelayMessage,
} from "@block-brawl/shared";
import { BrawlRoom, activeRooms } from "../rooms/BrawlRoom.js";
import { getMediaCatalog } from "../mediaCatalog.js";

function waitFor(
  predicate: () => boolean,
  timeoutMs = 5000,
  stepMs = 20,
): Promise<void> {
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

function buildLockForDrop(engine: BoardEngine) {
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
  };
}

function scoreBoard(engine: BoardEngine): { holes: number; aggHeight: number; bumpiness: number } {
  const heights = new Array<number>(engine.cols).fill(0);
  let holes = 0;
  for (let x = 0; x < engine.cols; x++) {
    let seenBlock = false;
    for (let y = 0; y < engine.totalRows; y++) {
      const filled = engine.grid[y * engine.cols + x] !== 0;
      if (filled && !seenBlock) {
        heights[x] = engine.totalRows - y;
        seenBlock = true;
      } else if (!filled && seenBlock) {
        holes += 1;
      }
    }
  }
  const aggHeight = heights.reduce((a, b) => a + b, 0);
  let bumpiness = 0;
  for (let x = 0; x < engine.cols - 1; x++) {
    bumpiness += Math.abs(heights[x] - heights[x + 1]);
  }
  return { holes, aggHeight, bumpiness };
}

function pickAttackMove(engine: BoardEngine): { payload: PieceLockMessage; expectedNetAttack: number } {
  const baseSnap = engine.serializeSnapshot();
  const sim = new BoardEngine(engine.mapId, engine.difficultyId, engine.seed);
  let bestScore = -Infinity;
  let bestPayload: PieceLockMessage | null = null;
  let bestAttack = 0;

  for (const usedHold of [false, true]) {
    sim.loadSnapshot(baseSnap);
    if (usedHold) {
      if (!sim.holdPiece() || !sim.active) continue;
    }
    if (!sim.active) continue;

    const afterHoldSnap = sim.serializeSnapshot();
    const pieceType = sim.active.type;
    const pieceIdx = sim.pieceIndex;

    for (const rot of [0, 1, 2, 3] as RotationState[]) {
      for (let x = -2; x < sim.cols; x++) {
        sim.loadSnapshot(afterHoldSnap);
        if (!sim.canPlace(pieceType, x, sim.active!.y, rot)) continue;
        sim.active!.x = x;
        sim.active!.rot = rot;
        const gy = sim.getGhostY();
        const dropDist = gy - sim.active!.y;
        const res = sim.hardDrop(Date.now(), false);
        if (!res || !res.alive) continue;

        const m = scoreBoard(sim);
        // Strongly reward attack clears (>= 1 net attack), discourage wasteful singles while building
        let score = -0.55 * m.aggHeight - 1.2 * m.holes - 0.25 * m.bumpiness;
        if (res.netAttack > 0) {
          score += 500 + res.netAttack * 200;
        } else if (res.linesCleared === 1) {
          score -= 12;
        }

        if (score > bestScore) {
          bestScore = score;
          bestAttack = res.netAttack;
          bestPayload = {
            pieceIndex: pieceIdx,
            usedHold,
            type: pieceType,
            x,
            y: gy,
            rot,
            lastActionWasRotation: false,
            lastKickIndex: -1,
            hardDropDist: dropDist,
            softDropCells: 0,
          };
        }
      }
    }
  }

  if (!bestPayload) {
    return { payload: buildLockForDrop(engine), expectedNetAttack: 0 };
  }
  return { payload: bestPayload, expectedNetAttack: bestAttack };
}

async function driveUntilAttack(
  sender: SDKRoom,
  engine: BoardEngine,
  acks: LockAckMessage[],
  maxPieces = 45,
): Promise<LockAckMessage> {
  for (let i = 0; i < maxPieces; i++) {
    const { payload } = pickAttackMove(engine);
    const ackCountBefore = acks.length;
    sender.send("piece_lock", payload);

    // Mirror locally
    if (payload.usedHold) engine.holdPiece();
    engine.active!.x = payload.x;
    engine.active!.y = payload.y;
    engine.active!.rot = payload.rot;
    engine.lockActivePiece(Date.now(), false, payload.hardDropDist);

    await waitFor(() => acks.length > ackCountBefore, 2000, 10);
    const lastAck = acks[acks.length - 1];
    if (lastAck.netAttack > 0) {
      return lastAck;
    }
  }
  throw new Error(`Failed to generate a net attack within ${maxPieces} pieces`);
}

describe("BrawlRoom integration", () => {
  let server: Server;
  let port: number;
  let url: string;
  const openRooms: SDKRoom[] = [];

  beforeAll(async () => {
    server = new Server({
      transport: new WebSocketTransport({
        pingInterval: 10_000,
        pingMaxRetries: 6,
        maxPayload: 64 * 1024,
      }),
      gracefullyShutdown: false,
      greet: false,
    });
    server.define(ROOM_NAME, BrawlRoom);
    port = 26000 + Math.floor(Math.random() * 1000);
    await server.listen(port, "127.0.0.1");
    url = `ws://127.0.0.1:${port}`;
  });

  afterAll(async () => {
    for (const r of openRooms) {
      try {
        await r.leave(true);
      } catch {
        // ignore
      }
    }
    try {
      await server.gracefullyShutdown(false);
    } catch {
      // ignore
    }
  });

  function track(room: SDKRoom): SDKRoom {
    openRooms.push(room);
    return room;
  }

  it("runs a 1-player practice game from lobby to results and Play Again", async () => {
    const sdk = new SDKClient(url);
    const room = track(
      await sdk.create(ROOM_NAME, {
        name: "Solo",
        _timings: {
          votingMs: 1200,
          countdownMs: 150,
          playAgainMs: 1500,
          allVotedDelayMs: 100,
        },
      }),
    );

    expect(room.roomId).toMatch(/^[A-Z2-9]{4}$/);
    let lastSync: BoardSyncMessage | null = null;
    room.onMessage("board_sync", (msg: BoardSyncMessage) => {
      lastSync = msg;
    });

    // Ready -> voting
    room.send("ready", { ready: true });
    await waitFor(() => room.state.phase === "voting");

    // Vote -> countdown -> playing
    room.send("vote", { mapId: "standard", difficultyId: "normal", attackMode: "everyone" });
    await waitFor(() => room.state.phase === "playing" && lastSync !== null);

    // Mirror engine locally and drop pieces straight down until top-out
    const engine = new BoardEngine("standard", "normal", lastSync!.snapshot.seed);
    engine.loadSnapshot(lastSync!.snapshot);

    for (let i = 0; i < 40 && room.state.phase === "playing"; i++) {
      if (!engine.alive || !engine.active) break;
      const payload = buildLockForDrop(engine);
      room.send("piece_lock", payload);
      engine.hardDrop(Date.now(), true);
      await sleep(20);
    }

    await waitFor(() => room.state.phase === "results", 5000);
    expect(room.state.winnerId).toBe("");

    // Vote Yes to play again -> returns to voting
    room.send("play_again", { vote: "yes" });
    await waitFor(() => room.state.phase === "voting");

    await room.leave(true);
  });

  it("handles 8 players: everyone attacks, soundboard rules, emotes, and rematch voting", async () => {
    const clients = Array.from({ length: 8 }, () => new SDKClient(url));
    const host = track(
      await clients[0].create(ROOM_NAME, {
        name: "Macoy",
        _timings: {
          votingMs: 3000,
          countdownMs: 150,
          playAgainMs: 3000,
          allVotedDelayMs: 80,
          soundboardCooldownMs: 300,
          emoteDurationMs: 250,
        },
      }),
    );

    const others: SDKRoom[] = [];
    for (let i = 1; i < 8; i++) {
      const r = track(await clients[i].joinById(host.roomId, { name: `P${i + 1}` }));
      others.push(r);
    }
    const all = [host, ...others];

    await waitFor(() => host.state.players.size === 8);

    const syncs = new Map<string, BoardSyncMessage>();
    const incoming = new Map<string, GarbageIncomingMessage[]>();
    const banners: AttackBannerMessage[] = [];
    const sounds: SoundboardPlayMessage[] = [];

    for (const r of all) {
      incoming.set(r.sessionId, []);
      r.onMessage("board_sync", (msg: BoardSyncMessage) => {
        syncs.set(r.sessionId, msg);
      });
      r.onMessage("garbage_incoming", (msg: GarbageIncomingMessage) => {
        incoming.get(r.sessionId)!.push(msg);
      });
      if (r === host) {
        r.onMessage("attack_banner", (b: AttackBannerMessage) => banners.push(b));
        r.onMessage("soundboard_play", (s: SoundboardPlayMessage) => sounds.push(s));
      }
    }

    // All 8 mark ready
    for (const r of all) r.send("ready", { ready: true });
    await waitFor(() => all.every((r) => r.state.phase === "voting"));

    // Everyone votes Everyone mode + Standard + Normal
    for (const r of all) {
      r.send("vote", { mapId: "standard", difficultyId: "normal", attackMode: "everyone" });
    }
    await waitFor(() => all.every((r) => r.state.phase === "playing") && syncs.size === 8);

    // Soundboard: alive host sends clip 1, spam blocked by cooldown
    host.send("soundboard", { clipId: 1 });
    host.send("soundboard", { clipId: 2 });
    await waitFor(() => sounds.length === 1);
    expect(sounds[0].senderName).toBe("Macoy");
    expect(sounds[0].clipId).toBe(1);

    // After cooldown expires, custom clip 18 (Gong) broadcasts cleanly; invalid IDs (0, 19) are ignored
    await sleep(340);
    host.send("soundboard", { clipId: 0 });
    host.send("soundboard", { clipId: 19 });
    host.send("soundboard", { clipId: 18 });
    await waitFor(() => sounds.length === 2);
    expect(sounds[1].clipId).toBe(18);
    expect(sounds[1].clipName).toBe("Gong");

    // Alive player CANNOT send emotes
    host.send("emote", { emoteId: 1 });
    await sleep(100);
    expect(host.state.players.get(host.sessionId)!.activeEmote).toBe("");

    // Eliminate P2..P7 to verify last player standing & emote/soundboard swap
    const engines = new Map<string, BoardEngine>();
    for (const r of all) {
      const s = syncs.get(r.sessionId)!;
      const e = new BoardEngine("standard", "normal", s.snapshot.seed);
      e.loadSnapshot(s.snapshot);
      engines.set(r.sessionId, e);
    }

    // Eliminate P2 (others[0]) first by stacking straight down
    const victim = others[0];
    const vEng = engines.get(victim.sessionId)!;
    for (let i = 0; i < 40 && victim.state.players.get(victim.sessionId)?.alive; i++) {
      if (!vEng.alive || !vEng.active) break;
      victim.send("piece_lock", buildLockForDrop(vEng));
      vEng.hardDrop(Date.now(), false);
      await sleep(15);
    }
    await waitFor(() => victim.state.players.get(victim.sessionId)?.alive === false, 5000);

    // Eliminated P2 CANNOT trigger soundboard
    const soundsBefore = sounds.length;
    victim.send("soundboard", { clipId: 3 });
    await sleep(150);
    expect(sounds.length).toBe(soundsBefore);

    // Eliminated P2 CAN send emote; second emote while active is blocked
    victim.send("emote", { emoteId: 1 }); // "GG"
    await waitFor(() => host.state.players.get(victim.sessionId)?.activeEmote === "GG");
    victim.send("emote", { emoteId: 2 }); // blocked while GG is active
    await sleep(80);
    expect(host.state.players.get(victim.sessionId)?.activeEmote).toBe("GG");

    // After emote duration expires, P2 can send a new emote
    await waitFor(() => host.state.players.get(victim.sessionId)?.activeEmote === "", 2000);
    victim.send("emote", { emoteId: 3 }); // "NOOO"
    await waitFor(() => host.state.players.get(victim.sessionId)?.activeEmote === "NOOO");

    // Eliminate remaining 6 opponents so host wins
    for (let k = 1; k < others.length; k++) {
      const r = others[k];
      const eng = engines.get(r.sessionId)!;
      for (let i = 0; i < 45 && r.state.players.get(r.sessionId)?.alive; i++) {
        if (!eng.alive || !eng.active) break;
        r.send("piece_lock", buildLockForDrop(eng));
        eng.hardDrop(Date.now(), false);
        await sleep(10);
      }
      await waitFor(() => r.state.players.get(r.sessionId)?.alive === false, 5000);
    }

    await waitFor(() => host.state.phase === "results", 5000);
    expect(host.state.winnerId).toBe(host.sessionId);

    // Rematch: if 1 player declines, everyone returns to lobby
    all[0].send("play_again", { vote: "yes" });
    all[1].send("play_again", { vote: "no" });
    await waitFor(() => all.every((r) => r.state.phase === "lobby"));

    // Leave cleanly
    for (const r of all) await r.leave(true);
  });

  it("handles Target mode targeting and auto-retargeting when target is eliminated", async () => {
    const sdk1 = new SDKClient(url);
    const sdk2 = new SDKClient(url);
    const sdk3 = new SDKClient(url);
    const p1 = track(
      await sdk1.create(ROOM_NAME, {
        name: "A",
        _timings: { votingMs: 1500, countdownMs: 100, allVotedDelayMs: 60 },
      }),
    );
    const p2 = track(await sdk2.joinById(p1.roomId, { name: "B" }));
    const p3 = track(await sdk3.joinById(p1.roomId, { name: "C" }));
    const all = [p1, p2, p3];

    const syncs = new Map<string, BoardSyncMessage>();
    for (const r of all) {
      r.onMessage("board_sync", (msg: BoardSyncMessage) => syncs.set(r.sessionId, msg));
    }

    for (const r of all) r.send("ready", { ready: true });
    await waitFor(() => all.every((r) => r.state.phase === "voting"));
    for (const r of all) {
      r.send("vote", { mapId: "standard", difficultyId: "normal", attackMode: "target" });
    }
    await waitFor(() => all.every((r) => r.state.phase === "playing") && syncs.size === 3);

    // P1 explicitly targets P2
    p1.send("set_target", { targetId: p2.sessionId });
    await waitFor(() => p1.state.players.get(p1.sessionId)?.targetId === p2.sessionId);

    // Eliminate P2 -> P1's target must auto-move to P3
    const s2 = syncs.get(p2.sessionId)!;
    const e2 = new BoardEngine("standard", "normal", s2.snapshot.seed);
    e2.loadSnapshot(s2.snapshot);
    for (let i = 0; i < 40 && p2.state.players.get(p2.sessionId)?.alive; i++) {
      if (!e2.alive || !e2.active) break;
      p2.send("piece_lock", buildLockForDrop(e2));
      e2.hardDrop(Date.now(), false);
      await sleep(15);
    }

    await waitFor(() => p2.state.players.get(p2.sessionId)?.alive === false, 5000);
    await waitFor(() => p1.state.players.get(p1.sessionId)?.targetId === p3.sessionId, 2000);

    for (const r of all) await r.leave(true);
  });

  it("keeps disconnected player's board running and supports reconnect before timeout", async () => {
    const sdk1 = new SDKClient(url);
    const sdk2 = new SDKClient(url);
    const p1 = track(
      await sdk1.create(ROOM_NAME, {
        name: "Stay",
        _timings: {
          votingMs: 1200,
          countdownMs: 100,
          allVotedDelayMs: 60,
          reconnectGraceMs: 3000,
        },
      }),
    );
    const p2 = track(await sdk2.joinById(p1.roomId, { name: "Drop" }));
    const savedToken = p2.reconnectionToken;

    p1.send("ready", { ready: true });
    p2.send("ready", { ready: true });
    await waitFor(() => p1.state.phase === "voting");
    p1.send("vote", { mapId: "standard", difficultyId: "hard", attackMode: "everyone" });
    p2.send("vote", { mapId: "standard", difficultyId: "hard", attackMode: "everyone" });
    await waitFor(() => p1.state.phase === "playing");

    // Disable auto-retry on p2's old instance and simulate unconsented network drop
    p2.reconnection.enabled = false;
    await p2.leave(false);

    await waitFor(() => p1.state.players.get(p2.sessionId)?.connected === false, 2000);
    expect(p1.state.players.get(p2.sessionId)?.alive).toBe(true);

    // Wait a bit so server simulation ticks p2's falling piece
    await sleep(500);
    const activeYWhileDisconnected = p1.state.players.get(p2.sessionId)?.activeY ?? 0;
    expect(activeYWhileDisconnected).toBeGreaterThanOrEqual(2);

    // Reconnect using the token before grace expires
    let reconnectSync: BoardSyncMessage | null = null;
    const reconnected = track(await sdk2.reconnect(savedToken));
    reconnected.onMessage("board_sync", (msg: BoardSyncMessage) => {
      reconnectSync = msg;
    });

    await waitFor(() => p1.state.players.get(p2.sessionId)?.connected === true, 2000);
    await waitFor(() => reconnectSync !== null && reconnectSync.reason === "reconnect", 2000);

    await p1.leave(true);
    await reconnected.leave(true);
  });

  it("delivers labeled attacks with 2s warning and random gaps to all opponents in Everyone mode", async () => {
    const sdk1 = new SDKClient(url);
    const sdk2 = new SDKClient(url);
    const sdk3 = new SDKClient(url);
    const sender = track(
      await sdk1.create(ROOM_NAME, {
        name: "Sender",
        _timings: { votingMs: 1500, countdownMs: 100, allVotedDelayMs: 60 },
      }),
    );
    const recvA = track(await sdk2.joinById(sender.roomId, { name: "RecvA" }));
    const recvB = track(await sdk3.joinById(sender.roomId, { name: "RecvB" }));
    const all = [sender, recvA, recvB];

    let senderSync: BoardSyncMessage | null = null;
    const senderAcks: LockAckMessage[] = [];
    const recvAGarbage: GarbageIncomingMessage[] = [];
    const recvBGarbage: GarbageIncomingMessage[] = [];
    const banners: AttackBannerMessage[] = [];

    sender.onMessage("board_sync", (msg: BoardSyncMessage) => {
      if (msg.reason === "start") senderSync = msg;
    });
    sender.onMessage("lock_ack", (ack: LockAckMessage) => senderAcks.push(ack));
    sender.onMessage("attack_banner", (b: AttackBannerMessage) => banners.push(b));
    recvA.onMessage("garbage_incoming", (g: GarbageIncomingMessage) => recvAGarbage.push(g));
    recvB.onMessage("garbage_incoming", (g: GarbageIncomingMessage) => recvBGarbage.push(g));

    for (const r of all) r.send("ready", { ready: true });
    await waitFor(() => all.every((r) => r.state.phase === "voting"));
    for (const r of all) {
      r.send("vote", { mapId: "standard", difficultyId: "easy", attackMode: "everyone" });
    }
    await waitFor(() => all.every((r) => r.state.phase === "playing") && senderSync !== null);

    const engine = new BoardEngine("standard", "easy", senderSync!.snapshot.seed);
    engine.loadSnapshot(senderSync!.snapshot);
    const senderColor = sender.state.players.get(sender.sessionId)!.colorIndex;

    const attackAck = await driveUntilAttack(sender, engine, senderAcks);
    await waitFor(() => recvAGarbage.length === 1 && recvBGarbage.length === 1 && banners.length === 1, 2000);

    for (const msg of [recvAGarbage[0], recvBGarbage[0]]) {
      expect(msg.entry.rows).toBe(attackAck.netAttack);
      expect(msg.entry.senderName).toBe("Sender");
      expect(msg.entry.senderColorIndex).toBe(senderColor);
      expect(msg.entry.readyAt - msg.entry.createdAt).toBe(GARBAGE_WARNING_MS);
      expect(msg.entry.gapCols).toHaveLength(attackAck.netAttack);
      for (const col of msg.entry.gapCols) {
        expect(col).toBeGreaterThanOrEqual(0);
        expect(col).toBeLessThan(10);
      }
    }

    expect(banners[0].senderName).toBe("Sender");
    expect(banners[0].rows).toBe(attackAck.netAttack);
    expect(banners[0].targetName).toBe("everyone");

    for (const r of all) await r.leave(true);
  });

  it("delivers attacks only to the selected opponent in Target mode", async () => {
    const sdk1 = new SDKClient(url);
    const sdk2 = new SDKClient(url);
    const sdk3 = new SDKClient(url);
    const sender = track(
      await sdk1.create(ROOM_NAME, {
        name: "Sender",
        _timings: { votingMs: 1500, countdownMs: 100, allVotedDelayMs: 60 },
      }),
    );
    const target = track(await sdk2.joinById(sender.roomId, { name: "Target" }));
    const bystander = track(await sdk3.joinById(sender.roomId, { name: "Bystander" }));
    const all = [sender, target, bystander];

    let senderSync: BoardSyncMessage | null = null;
    const senderAcks: LockAckMessage[] = [];
    const targetGarbage: GarbageIncomingMessage[] = [];
    const bystanderGarbage: GarbageIncomingMessage[] = [];
    const banners: AttackBannerMessage[] = [];

    sender.onMessage("board_sync", (msg: BoardSyncMessage) => {
      if (msg.reason === "start") senderSync = msg;
    });
    sender.onMessage("lock_ack", (ack: LockAckMessage) => senderAcks.push(ack));
    sender.onMessage("attack_banner", (b: AttackBannerMessage) => banners.push(b));
    target.onMessage("garbage_incoming", (g: GarbageIncomingMessage) => targetGarbage.push(g));
    bystander.onMessage("garbage_incoming", (g: GarbageIncomingMessage) => bystanderGarbage.push(g));

    for (const r of all) r.send("ready", { ready: true });
    await waitFor(() => all.every((r) => r.state.phase === "voting"));
    for (const r of all) {
      r.send("vote", { mapId: "standard", difficultyId: "easy", attackMode: "target" });
    }
    await waitFor(() => all.every((r) => r.state.phase === "playing") && senderSync !== null);

    // Explicitly target "Target" (not "Bystander")
    sender.send("set_target", { targetId: target.sessionId });
    await waitFor(() => sender.state.players.get(sender.sessionId)?.targetId === target.sessionId);

    const engine = new BoardEngine("standard", "easy", senderSync!.snapshot.seed);
    engine.loadSnapshot(senderSync!.snapshot);
    const senderColor = sender.state.players.get(sender.sessionId)!.colorIndex;

    const attackAck = await driveUntilAttack(sender, engine, senderAcks);
    await waitFor(() => targetGarbage.length === 1 && banners.length === 1, 2000);
    await sleep(150);

    // Only Target received garbage; Bystander received none
    expect(bystanderGarbage).toHaveLength(0);
    expect(targetGarbage[0].entry.rows).toBe(attackAck.netAttack);
    expect(targetGarbage[0].entry.senderName).toBe("Sender");
    expect(targetGarbage[0].entry.senderColorIndex).toBe(senderColor);
    expect(targetGarbage[0].entry.readyAt - targetGarbage[0].entry.createdAt).toBe(GARBAGE_WARNING_MS);
    expect(targetGarbage[0].entry.gapCols).toHaveLength(attackAck.netAttack);
    for (const col of targetGarbage[0].entry.gapCols) {
      expect(col).toBeGreaterThanOrEqual(0);
      expect(col).toBeLessThan(10);
    }

    expect(banners[0].senderName).toBe("Sender");
    expect(banners[0].rows).toBe(attackAck.netAttack);
    expect(banners[0].targetName).toBe("Target");

    for (const r of all) await r.leave(true);
  });

  it("supports dedicated solo practice mode starting directly on voting and rejecting others", async () => {
    const sdk1 = new SDKClient(url);
    const sdk2 = new SDKClient(url);
    const solo = track(
      await sdk1.create(ROOM_NAME, {
        name: "Soloist",
        solo: true,
        _timings: { votingMs: 5000, countdownMs: 120, playAgainMs: 2000, allVotedDelayMs: 100 },
      }),
    );

    await waitFor(() => solo.state.phase === "voting");
    expect(solo.state.isSoloRoom).toBe(true);

    // Second player cannot join a solo practice room
    await expect(sdk2.joinById(solo.roomId, { name: "Intruder" })).rejects.toThrow();

    // Pick Map + Difficulty and launch immediately via start_solo_now
    let lastSync: BoardSyncMessage | null = null;
    solo.onMessage("board_sync", (msg: BoardSyncMessage) => {
      lastSync = msg;
    });
    solo.send("vote", { mapId: "tall", difficultyId: "hard" });
    await waitFor(() => solo.state.players.get(solo.sessionId)?.voteMap === "tall");
    solo.send("start_solo_now");

    await waitFor(() => solo.state.phase === "playing" && lastSync !== null);
    expect(solo.state.mapId).toBe("tall");
    expect(solo.state.difficultyId).toBe("hard");
    expect(solo.state.attackMode).toBe("everyone");
    expect(solo.state.initialPlayerCount).toBe(1);

    // Top out -> results -> Practice Again returns directly to voting
    const engine = new BoardEngine("tall", "hard", lastSync!.snapshot.seed);
    engine.loadSnapshot(lastSync!.snapshot);
    for (let i = 0; i < 60 && solo.state.phase === "playing"; i++) {
      if (!engine.alive || !engine.active) break;
      solo.send("piece_lock", buildLockForDrop(engine));
      engine.hardDrop(Date.now(), true);
      await sleep(12);
    }
    await waitFor(() => solo.state.phase === "results", 5000);
    solo.send("play_again", { vote: "yes" });
    await waitFor(() => solo.state.phase === "voting");

    await solo.leave(true);
  });

  it("lets every player in a group vote and change votes with zero spurious idle patches", async () => {
    const clients = Array.from({ length: 4 }, () => new SDKClient(url));
    const host = track(
      await clients[0].create(ROOM_NAME, {
        name: "Macoy",
        _timings: { votingMs: 8000, countdownMs: 120, allVotedDelayMs: 150 },
      }),
    );
    const p2 = track(await clients[1].joinById(host.roomId, { name: "Alex" }));
    const p3 = track(await clients[2].joinById(host.roomId, { name: "Priya" }));
    const p4 = track(await clients[3].joinById(host.roomId, { name: "Sam" }));
    const all = [host, p2, p3, p4];

    for (const r of all) r.send("ready", { ready: true });
    await waitFor(() => all.every((r) => r.state.phase === "voting"));

    // Verify no spurious state patches fire while idle during voting
    await sleep(150);
    let idlePatches = 0;
    const unsub = host.onStateChange(() => {
      idlePatches += 1;
    });
    await sleep(350);
    unsub.remove();
    expect(idlePatches).toBe(0);

    // Every player votes independently and switches choices; all clients see live votes
    host.send("vote", { mapId: "standard", difficultyId: "easy", attackMode: "everyone", flowMode: "down" });
    p2.send("vote", { mapId: "tall", difficultyId: "normal", attackMode: "target", flowMode: "up" });
    p3.send("vote", { mapId: "wide", difficultyId: "hard", attackMode: "target", flowMode: "chaos" });
    await waitFor(() => host.state.players.get(p3.sessionId)?.voteMap === "wide");

    // Host switches their vote to Wide/Hard/Target/Chaos; P4 votes Wide/Hard/Target/Chaos
    host.send("vote", { mapId: "wide", difficultyId: "hard", attackMode: "target", flowMode: "chaos" });
    p4.send("vote", { mapId: "wide", difficultyId: "hard", attackMode: "target", flowMode: "chaos" });

    await waitFor(() => all.every((r) => r.state.phase === "playing"), 3000);
    expect(host.state.mapId).toBe("wide");
    expect(host.state.difficultyId).toBe("hard");
    expect(host.state.attackMode).toBe("target");
    expect(host.state.flowMode).toBe("chaos");
    expect(host.state.activeFlow).toBe("down");

    for (const r of all) await r.leave(true);
  });

  it("keeps match running when a loser leaves and preserves loser state on rejoin", async () => {
    const sdk1 = new SDKClient(url);
    const sdk2 = new SDKClient(url);
    const sdk3 = new SDKClient(url);
    const p1 = track(
      await sdk1.create(ROOM_NAME, {
        name: "P1",
        playerId: "pid-1",
        _timings: { votingMs: 1500, countdownMs: 100, allVotedDelayMs: 60, reconnectGraceMs: 2000 },
      }),
    );
    const p2 = track(await sdk2.joinById(p1.roomId, { name: "Loser", playerId: "pid-loser" }));
    const p3 = track(await sdk3.joinById(p1.roomId, { name: "P3", playerId: "pid-3" }));

    const syncs = new Map<string, BoardSyncMessage>();
    for (const r of [p1, p2, p3]) {
      r.onMessage("board_sync", (msg: BoardSyncMessage) => syncs.set(r.sessionId, msg));
    }

    for (const r of [p1, p2, p3]) r.send("ready", { ready: true });
    await waitFor(() => p1.state.phase === "voting");
    for (const r of [p1, p2, p3]) {
      r.send("vote", { mapId: "standard", difficultyId: "easy", attackMode: "everyone" });
    }
    await waitFor(() => p1.state.phase === "playing" && syncs.size === 3);

    // Eliminate P2 (pid-loser) -> alive: false, placement: 3
    const s2 = syncs.get(p2.sessionId)!;
    const e2 = new BoardEngine("standard", "easy", s2.snapshot.seed);
    e2.loadSnapshot(s2.snapshot);
    for (let i = 0; i < 45 && p2.state.players.get(p2.sessionId)?.alive; i++) {
      if (!e2.alive || !e2.active) break;
      p2.send("piece_lock", buildLockForDrop(e2));
      e2.hardDrop(Date.now(), false);
      await sleep(12);
    }
    await waitFor(() => p1.state.players.get(p2.sessionId)?.alive === false, 5000);
    expect(p1.state.players.get(p2.sessionId)?.placement).toBe(3);

    // P2 intentionally leaves! P1 & P3 remain unaffected in "playing"
    await p2.leave(true);
    await sleep(150);
    expect(p1.state.phase).toBe("playing");
    expect(p3.state.phase).toBe("playing");

    // Stranger cannot join mid-match
    const strangerSdk = new SDKClient(url);
    await expect(
      strangerSdk.joinById(p1.roomId, { name: "Stranger", playerId: "pid-stranger" }),
    ).rejects.toThrow();

    // P2 rejoins by room code with same playerId -> STILL eliminated (loser state preserved!)
    let rejoinedSync: BoardSyncMessage | null = null;
    const p2Rejoined = track(
      await sdk2.joinById(p1.roomId, { name: "Loser", playerId: "pid-loser" }),
    );
    p2Rejoined.onMessage("board_sync", (msg: BoardSyncMessage) => {
      rejoinedSync = msg;
    });

    await waitFor(() => rejoinedSync !== null, 2000);
    expect(rejoinedSync!.snapshot.alive).toBe(false);
    expect(p2Rejoined.state.players.get(p2Rejoined.sessionId)?.alive).toBe(false);
    expect(p2Rejoined.state.players.get(p2Rejoined.sessionId)?.placement).toBe(3);
    expect(p2Rejoined.state.players.get(p2Rejoined.sessionId)?.connected).toBe(true);

    // Rejoined loser can send emotes, NOT soundboard
    p2Rejoined.send("emote", { emoteId: 1 });
    await waitFor(() => p1.state.players.get(p2Rejoined.sessionId)?.activeEmote === "GG", 2000);

    for (const r of [p1, p3, p2Rejoined]) await r.leave(true);
  });

  it("saves alive player state on leave, restores on rejoin, or forfeits after grace expires", async () => {
    const sdk1 = new SDKClient(url);
    const sdk2 = new SDKClient(url);
    const sdk3 = new SDKClient(url);

    // Part A: Alive leave & rejoin before timeout restores exact pieceIndex/score
    const a1 = track(
      await sdk1.create(ROOM_NAME, {
        name: "A1",
        playerId: "a-1",
        _timings: { votingMs: 1500, countdownMs: 100, allVotedDelayMs: 60, reconnectGraceMs: 4000 },
      }),
    );
    const a2 = track(await sdk2.joinById(a1.roomId, { name: "A2", playerId: "a-2" }));
    const a3 = track(await sdk3.joinById(a1.roomId, { name: "A3", playerId: "a-3" }));

    let a2Start: BoardSyncMessage | null = null;
    a2.onMessage("board_sync", (msg: BoardSyncMessage) => {
      if (msg.reason === "start") a2Start = msg;
    });

    for (const r of [a1, a2, a3]) r.send("ready", { ready: true });
    await waitFor(() => a1.state.phase === "voting");
    for (const r of [a1, a2, a3]) {
      r.send("vote", { mapId: "standard", difficultyId: "easy", attackMode: "everyone" });
    }
    await waitFor(() => a1.state.phase === "playing" && a2Start !== null);

    // A2 locks 1 piece so score > 0 and pieceIndex advances
    const eng = new BoardEngine("standard", "easy", a2Start!.snapshot.seed);
    eng.loadSnapshot(a2Start!.snapshot);
    a2.send("piece_lock", buildLockForDrop(eng));
    await waitFor(() => a2.state.players.get(a2.sessionId)!.score > 0, 2000);
    const savedScore = a2.state.players.get(a2.sessionId)!.score;

    await a2.leave(true);
    await sleep(150);
    expect(a1.state.phase).toBe("playing");

    let restoredSync: BoardSyncMessage | null = null;
    const a2Back = track(await sdk2.joinById(a1.roomId, { name: "A2", playerId: "a-2" }));
    a2Back.onMessage("board_sync", (msg: BoardSyncMessage) => {
      restoredSync = msg;
    });
    await waitFor(() => restoredSync !== null, 2000);
    expect(restoredSync!.snapshot.alive).toBe(true);
    expect(restoredSync!.snapshot.score).toBeGreaterThanOrEqual(savedScore);

    for (const r of [a1, a2Back, a3]) await r.leave(true);

    // Part B: 2 players, alive leaver never returns -> forfeited after grace so remaining player wins
    const b1 = track(
      await sdk1.create(ROOM_NAME, {
        name: "B1",
        playerId: "b-1",
        _timings: { votingMs: 1500, countdownMs: 100, allVotedDelayMs: 60, reconnectGraceMs: 450 },
      }),
    );
    const b2 = track(await sdk2.joinById(b1.roomId, { name: "B2", playerId: "b-2" }));
    for (const r of [b1, b2]) r.send("ready", { ready: true });
    await waitFor(() => b1.state.phase === "voting");
    for (const r of [b1, b2]) {
      r.send("vote", { mapId: "standard", difficultyId: "easy", attackMode: "everyone" });
    }
    await waitFor(() => b1.state.phase === "playing");

    await b2.leave(true);
    await waitFor(() => b1.state.phase === "results", 2500);
    expect(b1.state.winnerId).toBe(b1.sessionId);
    await b1.leave(true);
  });

  function pickQuadBuilderMove(engine: BoardEngine, isSolo: boolean): PieceLockMessage {
    const baseSnap = engine.serializeSnapshot();
    const sim = new BoardEngine(engine.mapId, engine.difficultyId, engine.seed);
    let bestScore = -Infinity;
    let bestPayload: PieceLockMessage | null = null;
    const wellCol = sim.cols - 1;

    for (const usedHold of [false, true]) {
      sim.loadSnapshot(baseSnap);
      if (usedHold) {
        if (!sim.holdPiece() || !sim.active) continue;
      }
      if (!sim.active) continue;
      const afterHoldSnap = sim.serializeSnapshot();
      const pieceType = sim.active.type;
      const pieceIdx = sim.pieceIndex;

      for (const rot of [0, 1, 2, 3] as RotationState[]) {
        for (let x = -2; x < sim.cols; x++) {
          sim.loadSnapshot(afterHoldSnap);
          if (!sim.canPlace(pieceType, x, sim.active!.y, rot)) continue;
          sim.active!.x = x;
          sim.active!.rot = rot;
          const gy = sim.getGhostY();
          const dropDist = gy - sim.active!.y;
          const cells = getPieceCells(pieceType, x, gy, rot);
          const touchesWell = cells.some(([cx]) => cx === wellCol);

          const res = sim.hardDrop(Date.now(), isSolo);
          if (!res || !res.alive) continue;

          // Immediate Quad!
          if (res.clearKind === "quad" || res.linesCleared >= 4) {
            return {
              pieceIndex: pieceIdx,
              usedHold,
              type: pieceType,
              x,
              y: gy,
              rot,
              lastActionWasRotation: false,
              lastKickIndex: -1,
              hardDropDist: dropDist,
              softDropCells: 0,
            };
          }

          // Compute heights/holes/bumpiness excluding the empty well column
          const heights = new Array<number>(sim.cols).fill(0);
          let holes = 0;
          for (let col = 0; col < sim.cols; col++) {
            let seen = false;
            for (let row = 0; row < sim.totalRows; row++) {
              const filled = sim.grid[row * sim.cols + col] !== 0;
              if (filled && !seen) {
                heights[col] = sim.totalRows - row;
                seen = true;
              } else if (!filled && seen) {
                holes += 1;
              }
            }
          }
          const aggHeight = heights.slice(0, wellCol).reduce((a, b) => a + b, 0);
          const maxCol = Math.max(...heights);
          let bumpiness = 0;
          for (let col = 0; col < wellCol - 1; col++) {
            bumpiness += Math.abs(heights[col] - heights[col + 1]);
          }

          let score = -0.3 * aggHeight - 10 * holes - 1.2 * bumpiness - res.linesCleared * 6;
          if (touchesWell) score -= 80;
          if (maxCol > 12) score -= (maxCol - 12) * 5;
          if (sim.hold === "I") score += 6;

          if (score > bestScore) {
            bestScore = score;
            bestPayload = {
              pieceIndex: pieceIdx,
              usedHold,
              type: pieceType,
              x,
              y: gy,
              rot,
              lastActionWasRotation: false,
              lastKickIndex: -1,
              hardDropDist: dropDist,
              softDropCells: 0,
            };
          }
        }
      }
    }

    return bestPayload ?? buildLockForDrop(engine);
  }

  async function driveUntilQuad(
    sender: SDKRoom,
    engine: BoardEngine,
    acks: LockAckMessage[],
    isSolo: boolean,
    maxPieces = 60,
  ): Promise<LockAckMessage> {
    for (let i = 0; i < maxPieces; i++) {
      const payload = pickQuadBuilderMove(engine, isSolo);
      const before = acks.length;
      sender.send("piece_lock", payload);

      if (payload.usedHold) engine.holdPiece();
      engine.active!.x = payload.x;
      engine.active!.y = payload.y;
      engine.active!.rot = payload.rot;
      engine.lockActivePiece(Date.now(), isSolo, payload.hardDropDist);

      await waitFor(() => acks.length > before, 2000, 10);
      const last = acks[acks.length - 1];
      if (last.clearKind === "quad") {
        return last;
      }
    }
    throw new Error(`Failed to clear a Quad within ${maxPieces} pieces`);
  }

  it("pauses on Quad in Chaos mode, lets players pick next flow, and resumes with flow-shift sync", async () => {
    const sdk1 = new SDKClient(url);
    const sdk2 = new SDKClient(url);
    const p1 = track(
      await sdk1.create(ROOM_NAME, {
        name: "ChaosHost",
        _seed: 42,
        _timings: {
          votingMs: 2000,
          countdownMs: 100,
          allVotedDelayMs: 60,
          flowPickMs: 4000,
          flowResumeCountdownMs: 150,
          allFlowPickedDelayMs: 80,
        },
      }),
    );
    const p2 = track(await sdk2.joinById(p1.roomId, { name: "ChaosOpp" }));

    const syncs1: BoardSyncMessage[] = [];
    const acks1: LockAckMessage[] = [];
    p1.onMessage("board_sync", (msg: BoardSyncMessage) => syncs1.push(msg));
    p1.onMessage("lock_ack", (ack: LockAckMessage) => acks1.push(ack));

    p1.send("ready", { ready: true });
    p2.send("ready", { ready: true });
    await waitFor(() => p1.state.phase === "voting");
    p1.send("vote", { mapId: "standard", difficultyId: "easy", attackMode: "everyone", flowMode: "chaos" });
    p2.send("vote", { mapId: "standard", difficultyId: "easy", attackMode: "everyone", flowMode: "chaos" });
    await waitFor(() => p1.state.phase === "playing" && syncs1.length >= 1);

    expect(p1.state.flowMode).toBe("chaos");
    expect(p1.state.activeFlow).toBe("down");

    const startSync = syncs1[0];
    const engine = new BoardEngine("standard", "easy", startSync.snapshot.seed);
    engine.loadSnapshot(startSync.snapshot);

    const quadAck = await driveUntilQuad(p1, engine, acks1, false);
    expect(quadAck.clearKind).toBe("quad");

    await waitFor(() => p1.state.phase === "flow_pick" && p2.state.phase === "flow_pick", 2000);
    expect(p1.state.flowTriggerName).toBe("ChaosHost");
    expect(p1.state.flowTriggerReason).toBe("quad");
    expect(p1.state.nextFlowShiftAt).toBe(0);

    // Voting for current flow ("down") is rejected
    p1.send("flow_pick", { direction: "down" });
    await sleep(100);
    expect(p1.state.players.get(p1.sessionId)?.voteFlowPick).toBe("");

    // Both players vote for "right"
    const syncCountDuringPause = syncs1.length;
    p1.send("flow_pick", { direction: "right" });
    p2.send("flow_pick", { direction: "right" });

    await waitFor(() => p1.state.activeFlow === "right" && p1.state.flowShiftCount === 1, 2000);
    await waitFor(() => p1.state.phase === "playing" && syncs1.length > syncCountDuringPause, 2000);
    expect(p1.state.nextFlowShiftAt).toBeGreaterThan(Date.now());

    const shiftSync = syncs1[syncs1.length - 1];
    expect(shiftSync.reason).toBe("flow-shift");
    expect(shiftSync.snapshot.score).toBe(engine.score);

    // 2nd Quad while in "right" flow triggers Chaos flow_pick AGAIN!
    engine.loadSnapshot(shiftSync.snapshot);
    const secondQuadAck = await driveUntilQuad(p1, engine, acks1, false, 80);
    expect(secondQuadAck.clearKind).toBe("quad");
    await waitFor(() => p1.state.phase === "flow_pick" && p2.state.phase === "flow_pick", 2000);
    expect(p1.state.flowTriggerReason).toBe("quad");
    expect(p1.state.activeFlow).toBe("right");

    // Current flow ("right") is now rejected, while "down" is accepted again
    p1.send("flow_pick", { direction: "right" });
    await sleep(80);
    expect(p1.state.players.get(p1.sessionId)?.voteFlowPick).toBe("");
    p1.send("flow_pick", { direction: "down" });
    await waitFor(() => p1.state.players.get(p1.sessionId)?.voteFlowPick === "down", 1000);

    // Change to "up" and finish 2nd shift
    p1.send("flow_pick", { direction: "up" });
    p2.send("flow_pick", { direction: "up" });
    await waitFor(() => p1.state.activeFlow === "up" && p1.state.flowShiftCount === 2, 2000);
    await waitFor(() => p1.state.phase === "playing", 2000);
    expect(p1.state.nextFlowShiftAt).toBeGreaterThan(Date.now());

    await p1.leave(true);
    await p2.leave(true);
  });

  it("auto-pauses on Chaos timer repeatedly and handles mid-pause disconnect cleanly", async () => {
    const sdk1 = new SDKClient(url);
    const sdk2 = new SDKClient(url);
    const p1 = track(
      await sdk1.create(ROOM_NAME, {
        name: "TimerA",
        _timings: {
          votingMs: 2000,
          countdownMs: 100,
          allVotedDelayMs: 60,
          chaosShiftIntervalMs: 420,
          flowPickMs: 3000,
          flowResumeCountdownMs: 120,
          allFlowPickedDelayMs: 60,
          reconnectGraceMs: 250,
        },
      }),
    );
    const p2 = track(await sdk2.joinById(p1.roomId, { name: "TimerB" }));

    p1.send("ready", { ready: true });
    p2.send("ready", { ready: true });
    await waitFor(() => p1.state.phase === "voting");
    p1.send("vote", { mapId: "standard", difficultyId: "easy", attackMode: "everyone", flowMode: "chaos" });
    p2.send("vote", { mapId: "standard", difficultyId: "easy", attackMode: "everyone", flowMode: "chaos" });
    await waitFor(() => p1.state.phase === "playing");
    expect(p1.state.nextFlowShiftAt).toBeGreaterThan(Date.now());

    // 1st automatic timer pause (no Quad cleared)
    await waitFor(() => p1.state.phase === "flow_pick", 2000);
    expect(p1.state.flowTriggerReason).toBe("timer");
    expect(p1.state.flowTriggerName).toBe("");
    expect(p1.state.nextFlowShiftAt).toBe(0);

    p1.send("flow_pick", { direction: "left" });
    p2.send("flow_pick", { direction: "left" });
    await waitFor(() => p1.state.phase === "playing" && p1.state.activeFlow === "left", 2000);
    expect(p1.state.flowShiftCount).toBe(1);
    expect(p1.state.nextFlowShiftAt).toBeGreaterThan(Date.now());

    // 2nd automatic timer pause; p2 leaves mid-pause so p1 alone completes the pick
    await waitFor(() => p1.state.phase === "flow_pick", 2000);
    expect(p1.state.flowTriggerReason).toBe("timer");
    await p2.leave(true);
    p1.send("flow_pick", { direction: "up" });

    // Resumes cleanly and then p2 forfeits after reconnectGraceMs expires during playing
    await waitFor(() => p1.state.activeFlow === "up" && p1.state.flowShiftCount === 2, 2000);
    await waitFor(() => p1.state.phase === "results", 2500);
    expect(p1.state.winnerId).toBe(p1.sessionId);
    await p1.leave(true);
  });

  it("supports Chaos mode in Solo Practice and ignores Quads in fixed flows", async () => {
    const sdk = new SDKClient(url);

    // Part A: Solo Chaos shifts immediately on pick
    const solo = track(
      await sdk.create(ROOM_NAME, {
        name: "SoloChaos",
        solo: true,
        _seed: 42,
        _timings: {
          votingMs: 3000,
          countdownMs: 100,
          flowPickMs: 4000,
          flowResumeCountdownMs: 120,
        },
      }),
    );
    const soloSyncs: BoardSyncMessage[] = [];
    const soloAcks: LockAckMessage[] = [];
    solo.onMessage("board_sync", (msg: BoardSyncMessage) => soloSyncs.push(msg));
    solo.onMessage("lock_ack", (ack: LockAckMessage) => soloAcks.push(ack));

    await waitFor(() => solo.state.phase === "voting");
    solo.send("vote", { mapId: "standard", difficultyId: "easy", flowMode: "chaos" });
    await waitFor(() => solo.state.players.get(solo.sessionId)?.voteFlowMode === "chaos");
    solo.send("start_solo_now");
    await waitFor(() => solo.state.phase === "playing" && soloSyncs.length >= 1);

    const e1 = new BoardEngine("standard", "easy", soloSyncs[0].snapshot.seed);
    e1.loadSnapshot(soloSyncs[0].snapshot);
    await driveUntilQuad(solo, e1, soloAcks, true);
    await waitFor(() => solo.state.phase === "flow_pick", 2000);
    solo.send("flow_pick", { direction: "up" });
    await waitFor(() => solo.state.phase === "playing" && solo.state.activeFlow === "up", 2000);
    await solo.leave(true);

    // Part B: Fixed flow "left" does NOT pause on Quad
    const fixed = track(
      await sdk.create(ROOM_NAME, {
        name: "FixedLeft",
        solo: true,
        _seed: 42,
        _timings: {
          votingMs: 3000,
          countdownMs: 100,
        },
      }),
    );
    const fixedSyncs: BoardSyncMessage[] = [];
    const fixedAcks: LockAckMessage[] = [];
    fixed.onMessage("board_sync", (msg: BoardSyncMessage) => fixedSyncs.push(msg));
    fixed.onMessage("lock_ack", (ack: LockAckMessage) => fixedAcks.push(ack));

    await waitFor(() => fixed.state.phase === "voting");
    fixed.send("vote", { mapId: "standard", difficultyId: "easy", flowMode: "left" });
    await waitFor(() => fixed.state.players.get(fixed.sessionId)?.voteFlowMode === "left");
    fixed.send("start_solo_now");
    await waitFor(() => fixed.state.phase === "playing" && fixedSyncs.length >= 1);
    expect(fixed.state.activeFlow).toBe("left");

    const e2 = new BoardEngine("standard", "easy", fixedSyncs[0].snapshot.seed);
    e2.loadSnapshot(fixedSyncs[0].snapshot);
    await driveUntilQuad(fixed, e2, fixedAcks, true);
    await sleep(150);
    expect(fixed.state.phase).toBe("playing");
    expect(fixed.state.flowShiftCount).toBe(0);
    await fixed.leave(true);
  });

  it("assigns exact 1st/2nd/3rd placements and syncs final scores in a 3-player group battle", async () => {
    const sdk1 = new SDKClient(url);
    const sdk2 = new SDKClient(url);
    const sdk3 = new SDKClient(url);
    const p1 = track(
      await sdk1.create(ROOM_NAME, {
        name: "Champ",
        _timings: { votingMs: 1500, countdownMs: 100, allVotedDelayMs: 60, playAgainMs: 2000 },
      }),
    );
    const p2 = track(await sdk2.joinById(p1.roomId, { name: "RunnerUp" }));
    const p3 = track(await sdk3.joinById(p1.roomId, { name: "Third" }));
    const all = [p1, p2, p3];

    const syncs = new Map<string, BoardSyncMessage>();
    for (const r of all) {
      r.onMessage("board_sync", (msg: BoardSyncMessage) => {
        if (msg.reason === "start") syncs.set(r.sessionId, msg);
      });
    }

    for (const r of all) r.send("ready", { ready: true });
    await waitFor(() => all.every((r) => r.state.phase === "voting"));
    for (const r of all) {
      r.send("vote", { mapId: "standard", difficultyId: "easy", attackMode: "everyone", flowMode: "down" });
    }
    await waitFor(() => all.every((r) => r.state.phase === "playing") && syncs.size === 3);

    // P1 drops one piece so winner definitely has score > 0
    const e1 = new BoardEngine("standard", "easy", syncs.get(p1.sessionId)!.snapshot.seed);
    e1.loadSnapshot(syncs.get(p1.sessionId)!.snapshot);
    p1.send("piece_lock", buildLockForDrop(e1));
    await waitFor(() => p1.state.players.get(p1.sessionId)!.score > 0, 2000);
    const p1ExpectedScore = p1.state.players.get(p1.sessionId)!.score;

    // Eliminate P3 first -> 3rd place
    const e3 = new BoardEngine("standard", "easy", syncs.get(p3.sessionId)!.snapshot.seed);
    e3.loadSnapshot(syncs.get(p3.sessionId)!.snapshot);
    for (let i = 0; i < 45 && p3.state.players.get(p3.sessionId)?.alive; i++) {
      if (!e3.alive || !e3.active) break;
      p3.send("piece_lock", buildLockForDrop(e3));
      e3.hardDrop(Date.now(), false);
      await sleep(12);
    }
    await waitFor(() => p3.state.players.get(p3.sessionId)?.alive === false, 5000);
    expect(p3.state.players.get(p3.sessionId)?.placement).toBe(3);

    // Eliminate P2 second -> 2nd place; P1 wins -> 1st place
    const e2 = new BoardEngine("standard", "easy", syncs.get(p2.sessionId)!.snapshot.seed);
    e2.loadSnapshot(syncs.get(p2.sessionId)!.snapshot);
    for (let i = 0; i < 45 && p2.state.players.get(p2.sessionId)?.alive; i++) {
      if (!e2.alive || !e2.active) break;
      p2.send("piece_lock", buildLockForDrop(e2));
      e2.hardDrop(Date.now(), false);
      await sleep(12);
    }
    await waitFor(() => all.every((r) => r.state.phase === "results"), 5000);

    expect(p1.state.winnerId).toBe(p1.sessionId);
    expect(p1.state.winnerName).toBe("Champ");
    expect(p1.state.players.get(p1.sessionId)?.placement).toBe(1);
    expect(p1.state.players.get(p2.sessionId)?.placement).toBe(2);
    expect(p1.state.players.get(p3.sessionId)?.placement).toBe(3);
    expect(p1.state.players.get(p1.sessionId)?.score).toBe(p1ExpectedScore);
    expect(p1.state.players.get(p2.sessionId)?.score).toBeGreaterThan(0);
    expect(p1.state.players.get(p3.sessionId)?.score).toBeGreaterThan(0);
    expect(p1.state.players.get(p1.sessionId)?.survivalMs).toBeGreaterThan(0);

    for (const r of all) await r.leave(true);
  });

  it("broadcasts custom audio soundboard clips, mid-match KO videos, and dual-screen match_showcase", async () => {
    const catalog = getMediaCatalog(true);
    expect(catalog.audio.length).toBeGreaterThan(0);
    expect(catalog.videos.length).toBeGreaterThanOrEqual(3);
    const customAudio = catalog.audio[0];
    const [vid1, vid2, vid3] = catalog.videos;

    const sdk1 = new SDKClient(url);
    const sdk2 = new SDKClient(url);
    const sdk3 = new SDKClient(url);
    const p1 = track(
      await sdk1.create(ROOM_NAME, {
        name: "WinStar",
        videoId: vid1.id,
        _timings: {
          votingMs: 1500,
          countdownMs: 100,
          allVotedDelayMs: 60,
          playAgainMs: 2000,
          soundboardCooldownMs: 200,
        },
      }),
    );
    const p2 = track(await sdk2.joinById(p1.roomId, { name: "SecondStar", videoId: vid2.id }));
    const p3 = track(await sdk3.joinById(p1.roomId, { name: "ThirdStar", videoId: vid3.id }));
    const all = [p1, p2, p3];

    const syncs = new Map<string, BoardSyncMessage>();
    const sounds: SoundboardPlayMessage[] = [];
    const elims: PlayerEliminatedMessage[] = [];
    const showcases: MatchShowcaseMessage[] = [];

    for (const r of all) {
      r.onMessage("board_sync", (msg: BoardSyncMessage) => {
        if (msg.reason === "start") syncs.set(r.sessionId, msg);
      });
    }
    p1.onMessage("soundboard_play", (msg: SoundboardPlayMessage) => sounds.push(msg));
    p1.onMessage("player_eliminated", (msg: PlayerEliminatedMessage) => elims.push(msg));
    p1.onMessage("match_showcase", (msg: MatchShowcaseMessage) => showcases.push(msg));

    // Confirm player can update video choice in lobby via set_video
    p1.send("set_video", { videoId: vid1.id });
    for (const r of all) r.send("ready", { ready: true });
    await waitFor(() => all.every((r) => r.state.phase === "voting"));
    for (const r of all) {
      r.send("vote", { mapId: "standard", difficultyId: "easy", attackMode: "everyone", flowMode: "down" });
    }
    await waitFor(() => all.every((r) => r.state.phase === "playing") && syncs.size === 3);

    // Custom audio soundboard broadcasts clipUrl and clean name
    p1.send("soundboard", { clipId: customAudio.id });
    await waitFor(() => sounds.length === 1, 2000);
    expect(sounds[0].clipId).toBe(customAudio.id);
    expect(sounds[0].clipName).toBe(customAudio.name);
    expect(sounds[0].clipUrl).toBe(customAudio.url);

    // Eliminate P3 first -> automatic crying emote, no KO video
    const e3 = new BoardEngine("standard", "easy", syncs.get(p3.sessionId)!.snapshot.seed);
    e3.loadSnapshot(syncs.get(p3.sessionId)!.snapshot);
    for (let i = 0; i < 45 && p3.state.players.get(p3.sessionId)?.alive; i++) {
      if (!e3.alive || !e3.active) break;
      p3.send("piece_lock", buildLockForDrop(e3));
      e3.hardDrop(Date.now(), false);
      await sleep(12);
    }
    await waitFor(
      () => elims.length === 1 && p1.state.players.get(p3.sessionId)?.activeEmote === "😭",
      5000,
    );
    expect(elims[0].placement).toBe(3);
    expect(elims[0].isFinalElimination).toBe(false);
    expect(elims[0].videoId).toBe("");
    expect(elims[0].videoUrl).toBe("");
    expect(p1.state.players.get(p3.sessionId)?.activeEmote).toBe("😭");

    // Eliminate P2 second -> final elimination + Winner-only match_showcase (vid1), losers cry
    const e2 = new BoardEngine("standard", "easy", syncs.get(p2.sessionId)!.snapshot.seed);
    e2.loadSnapshot(syncs.get(p2.sessionId)!.snapshot);
    for (let i = 0; i < 45 && p2.state.players.get(p2.sessionId)?.alive; i++) {
      if (!e2.alive || !e2.active) break;
      p2.send("piece_lock", buildLockForDrop(e2));
      e2.hardDrop(Date.now(), false);
      await sleep(12);
    }
    await waitFor(() => elims.length === 2 && showcases.length === 1 && p1.state.hasShowcase, 5000);
    expect(elims[1].placement).toBe(2);
    expect(elims[1].isFinalElimination).toBe(true);
    expect(showcases[0].isSolo).toBe(false);
    expect(showcases[0].winner?.videoId).toBe(vid1.id);
    expect(showcases[0].winner?.videoUrl).toBe(vid1.url);
    expect(showcases[0].runnerUp).toBeNull();
    expect(showcases[0].soloPlayer).toBeNull();
    expect(p1.state.hasShowcase).toBe(true);
    expect(p1.state.players.get(p2.sessionId)?.activeEmote).toBe("😭");
    expect(p1.state.players.get(p3.sessionId)?.activeEmote).toBe("😭");

    for (const r of all) await r.leave(true);
  });

  it("supports Play Again 'same' rematch shortcut and 'revote' with recycled previous votes", async () => {
    const sdk1 = new SDKClient(url);
    const sdk2 = new SDKClient(url);
    const sdk3 = new SDKClient(url);
    const p1 = track(
      await sdk1.create(ROOM_NAME, {
        name: "RematchA",
        videoId: "none",
        _timings: {
          votingMs: 2500,
          countdownMs: 100,
          allVotedDelayMs: 60,
          playAgainMs: 3000,
        },
      }),
    );
    const p2 = track(await sdk2.joinById(p1.roomId, { name: "RematchB", videoId: "none" }));
    const p3 = track(await sdk3.joinById(p1.roomId, { name: "RematchC", videoId: "none" }));
    const all = [p1, p2, p3];

    const startSyncs = new Map<string, BoardSyncMessage>();
    for (const r of all) {
      r.onMessage("board_sync", (msg: BoardSyncMessage) => {
        if (msg.reason === "start") startSyncs.set(r.sessionId, msg);
      });
    }

    const eliminate = async (room: SDKRoom) => {
      const snap = startSyncs.get(room.sessionId)!.snapshot;
      const eng = new BoardEngine(snap.mapId, snap.difficultyId, snap.seed);
      eng.loadSnapshot(snap);
      for (let i = 0; i < 60 && room.state.players.get(room.sessionId)?.alive; i++) {
        if (!eng.alive || !eng.active) break;
        room.send("piece_lock", buildLockForDrop(eng));
        eng.hardDrop(Date.now(), false);
        await sleep(10);
      }
      await waitFor(() => room.state.players.get(room.sessionId)?.alive === false, 5000);
    };

    // Match 1: vote Tall / Easy / Target / Up
    for (const r of all) r.send("ready", { ready: true });
    await waitFor(() => all.every((r) => r.state.phase === "voting"));
    for (const r of all) {
      r.send("vote", { mapId: "tall", difficultyId: "easy", attackMode: "target", flowMode: "up" });
    }
    await waitFor(() => all.every((r) => r.state.phase === "playing") && startSyncs.size === 3);
    const firstSeed = p1.state.matchSeed;

    await eliminate(p3);
    await eliminate(p2);
    await waitFor(() => all.every((r) => r.state.phase === "results"), 5000);
    expect(p1.state.hasShowcase).toBe(false);

    // Mixed tie: p1='same', p2='same', p3='revote' -> majority 'same' skips voting!
    startSyncs.clear();
    p1.send("play_again", { vote: "same" });
    p2.send("play_again", { vote: "same" });
    p3.send("play_again", { vote: "revote" });
    await waitFor(() => all.every((r) => r.state.phase === "countdown" || r.state.phase === "playing"), 3000);
    await waitFor(() => all.every((r) => r.state.phase === "playing") && startSyncs.size === 3, 3000);
    expect(p1.state.mapId).toBe("tall");
    expect(p1.state.difficultyId).toBe("easy");
    expect(p1.state.attackMode).toBe("target");
    expect(p1.state.flowMode).toBe("up");
    expect(p1.state.activeFlow).toBe("up");
    expect(p1.state.matchSeed).not.toBe(firstSeed);

    // End match 2 -> majority 'revote' returns to voting with recycled previous votes pre-filled
    await eliminate(p3);
    await eliminate(p2);
    await waitFor(() => all.every((r) => r.state.phase === "results"), 5000);

    p1.send("play_again", { vote: "revote" });
    p2.send("play_again", { vote: "revote" });
    p3.send("play_again", { vote: "same" });
    await waitFor(() => all.every((r) => r.state.phase === "voting"), 3000);

    // Verify recycled votes are pre-populated on every player AND voting does NOT auto-finish before confirmation
    for (const r of all) {
      const me = r.state.players.get(r.sessionId)!;
      expect(me.voteMap).toBe("tall");
      expect(me.voteDifficulty).toBe("easy");
      expect(me.voteAttackMode).toBe("target");
      expect(me.voteFlowMode).toBe("up");
    }
    await sleep(220);
    expect(p1.state.phase).toBe("voting");

    // Once all players confirm (or update) their votes, voting finishes promptly
    p1.send("vote", { mapId: "wide" });
    p2.send("vote", { mapId: "wide" });
    p3.send("vote", { mapId: "tall" });
    await waitFor(() => all.every((r) => r.state.phase === "playing"), 3000);
    expect(p1.state.mapId).toBe("wide");
    expect(p1.state.difficultyId).toBe("easy");
    expect(p1.state.attackMode).toBe("target");
    expect(p1.state.flowMode).toBe("up");

    for (const r of all) await r.leave(true);
  });

  it("persists mid-game set_video changes into both the current match showcase and Lobby", async () => {
    const catalog = getMediaCatalog(true);
    expect(catalog.videos.length).toBeGreaterThanOrEqual(3);
    const [vid1, vid2, vid3] = catalog.videos;

    const sdk1 = new SDKClient(url);
    const sdk2 = new SDKClient(url);
    const p1 = track(
      await sdk1.create(ROOM_NAME, {
        name: "MidWin",
        videoId: vid1.id,
        _timings: { votingMs: 1500, countdownMs: 100, allVotedDelayMs: 60, playAgainMs: 2000 },
      }),
    );
    const p2 = track(await sdk2.joinById(p1.roomId, { name: "MidLose", videoId: vid2.id }));

    const startSyncs = new Map<string, BoardSyncMessage>();
    const showcases: MatchShowcaseMessage[] = [];
    for (const r of [p1, p2]) {
      r.onMessage("board_sync", (msg: BoardSyncMessage) => {
        if (msg.reason === "start") startSyncs.set(r.sessionId, msg);
      });
    }
    p1.onMessage("match_showcase", (msg: MatchShowcaseMessage) => showcases.push(msg));

    p1.send("ready", { ready: true });
    p2.send("ready", { ready: true });
    await waitFor(() => p1.state.phase === "voting");
    p1.send("vote", { mapId: "standard", difficultyId: "easy", attackMode: "everyone", flowMode: "down" });
    p2.send("vote", { mapId: "standard", difficultyId: "easy", attackMode: "everyone", flowMode: "down" });
    await waitFor(() => p1.state.phase === "playing" && startSyncs.size === 2);

    // Mid-game: P1 (who will win) switches video from vid1 -> vid3, and P2 switches vid2 -> vid1
    p1.send("set_video", { videoId: vid3.id });
    p2.send("set_video", { videoId: vid1.id });
    await waitFor(
      () =>
        p1.state.players.get(p1.sessionId)?.videoId === vid3.id &&
        p2.state.players.get(p2.sessionId)?.videoId === vid1.id,
      1500,
    );

    // Eliminate P2 -> Winner-only showcase should play P1's updated vid3, and P2 cries
    const snap = startSyncs.get(p2.sessionId)!.snapshot;
    const eng = new BoardEngine(snap.mapId, snap.difficultyId, snap.seed);
    eng.loadSnapshot(snap);
    for (let i = 0; i < 60 && p2.state.players.get(p2.sessionId)?.alive; i++) {
      if (!eng.alive || !eng.active) break;
      p2.send("piece_lock", buildLockForDrop(eng));
      eng.hardDrop(Date.now(), false);
      await sleep(10);
    }
    await waitFor(() => showcases.length === 1 && p1.state.phase === "results", 5000);
    expect(showcases[0].winner?.videoId).toBe(vid3.id);
    expect(showcases[0].runnerUp).toBeNull();
    expect(p2.state.players.get(p2.sessionId)?.activeEmote).toBe("😭");

    // Returning to lobby preserves both mid-game video choices
    p1.send("play_again", { vote: "no" });
    await waitFor(() => p1.state.phase === "lobby", 2000);
    expect(p1.state.players.get(p1.sessionId)?.videoId).toBe(vid3.id);
    expect(p2.state.players.get(p2.sessionId)?.videoId).toBe(vid1.id);

    await p1.leave(true);
    await p2.leave(true);
  });

  it("voice_state updates schema and voice_signal relays >4KB SDP strictly to recipient", async () => {
    const sdk1 = new SDKClient(url);
    const sdk2 = new SDKClient(url);
    const sdk3 = new SDKClient(url);
    const p1 = track(await sdk1.create(ROOM_NAME, { name: "VoiceA" }));
    const p2 = track(await sdk2.joinById(p1.roomId, { name: "VoiceB" }));
    const p3 = track(await sdk3.joinById(p1.roomId, { name: "VoiceC" }));

    const p2Signals: VoiceSignalRelayMessage[] = [];
    const p3Signals: VoiceSignalRelayMessage[] = [];
    p2.onMessage("voice_signal", (msg: VoiceSignalRelayMessage) => p2Signals.push(msg));
    p3.onMessage("voice_signal", (msg: VoiceSignalRelayMessage) => p3Signals.push(msg));

    p1.send("voice_state", { joined: true, muted: false, speaking: true });
    await waitFor(
      () =>
        p2.state.players.get(p1.sessionId)?.voiceJoined === true &&
        p2.state.players.get(p1.sessionId)?.voiceSpeaking === true &&
        p2.state.players.get(p1.sessionId)?.voiceMuted === false,
      2000,
    );

    // Send a realistic >4KB SDP offer (would have crashed default 4KB WebSocketTransport!)
    const largeSdp = `v=0\r\n${"a=candidate:mock 1 udp 2122260223 192.168.1.5 54321 typ host\r\n".repeat(90)}`;
    expect(largeSdp.length).toBeGreaterThan(4096);

    p1.send("voice_signal", { toSessionId: p2.sessionId, kind: "offer", sdp: largeSdp });
    p1.send("voice_signal", {
      toSessionId: p2.sessionId,
      kind: "ice",
      candidate: { candidate: "candidate:1 1 UDP 2122252543 10.0.0.1 12345 typ host", sdpMid: "0", sdpMLineIndex: 0 },
    });

    await waitFor(() => p2Signals.length === 2, 2000);
    expect(p2Signals[0].fromSessionId).toBe(p1.sessionId);
    expect(p2Signals[0].kind).toBe("offer");
    expect(p2Signals[0].sdp).toBe(largeSdp);
    expect(p2Signals[1].kind).toBe("ice");
    expect(p2Signals[1].candidate?.sdpMid).toBe("0");
    // Must NOT leak to third player
    await sleep(60);
    expect(p3Signals.length).toBe(0);

    // Muting forces speaking to false server-side
    p1.send("voice_state", { joined: true, muted: true, speaking: true });
    await waitFor(
      () =>
        p2.state.players.get(p1.sessionId)?.voiceMuted === true &&
        p2.state.players.get(p1.sessionId)?.voiceSpeaking === false,
      2000,
    );

    await p1.leave(true);
    await p2.leave(true);
    await p3.leave(true);
  });

  it("allows immediate reconnect cleanly via token or playerId when dropped right after join", async () => {
    const sdk1 = new SDKClient(url);
    const sdk2 = new SDKClient(url);
    const p1 = track(
      await sdk1.create(ROOM_NAME, {
        name: "StayHost",
        _timings: { votingMs: 1500, countdownMs: 80, allVotedDelayMs: 60, reconnectGraceMs: 4000 },
      }),
    );
    const p2 = track(
      await sdk2.joinById(p1.roomId, {
        name: "FlakyFriend",
        playerId: "flaky-player-id-1",
      }),
    );

    let reconnectedCount = 0;
    p2.onReconnect(() => {
      reconnectedCount += 1;
    });

    p1.send("ready", { ready: true });
    p2.send("ready", { ready: true });
    await waitFor(() => p1.state.phase === "voting");
    p1.send("vote", { mapId: "standard", difficultyId: "easy", attackMode: "everyone", flowMode: "down" });
    p2.send("vote", { mapId: "standard", difficultyId: "easy", attackMode: "everyone", flowMode: "down" });
    await waitFor(() => p1.state.phase === "playing");

    // Simulate abrupt socket drop (no consent) right after join with minUptime=0 like NetworkClient
    p2.reconnection.minUptime = 0;
    p2.reconnection.minDelay = 100;
    void p2.leave(false);
    await waitFor(
      () => reconnectedCount >= 1 && p1.state.players.get(p2.sessionId)?.connected === true,
      4000,
    );
    expect(reconnectedCount).toBe(1);
    expect(p2.roomId).toBe(p1.roomId);

    await p1.leave(true);
    await p2.leave(true);
  });
});

describe("BrawlRoom power-ups integration", () => {
  const createdRooms: SDKRoom[] = [];
  let puServer: Server;
  let puPort = 0;
  let puUrl = "";

  function trackPu(r: SDKRoom): SDKRoom {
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

  async function startTwoPlayerMatch(opts?: {
    powerUpsVote?: "on" | "off";
    omitPowerUpsVote?: boolean;
    attackMode?: "everyone" | "target";
    flowMode?: "down" | "chaos";
    _timings?: Record<string, unknown>;
    _forcedPowerUpPool?: PowerUpId[];
  }) {
    const sdk1 = new SDKClient(puUrl);
    const sdk2 = new SDKClient(puUrl);
    const p1 = trackPu(
      await sdk1.create(ROOM_NAME, {
        name: "Alpha",
        _timings: {
          votingMs: 1200,
          countdownMs: 60,
          allVotedDelayMs: 40,
          playAgainMs: 1500,
          itemSpawnIntervalMs: 60_000,
          itemSpawnPieceInterval: 5,
          pendingOfferMs: 350,
          debuffImmunityMs: 600,
          shieldClutchGraceMs: 250,
          swapTelegraphMs: 220,
          ...opts?._timings,
        },
        _forcedPowerUpPool: opts?._forcedPowerUpPool,
      }),
    );
    const p2 = trackPu(await sdk2.joinById(p1.roomId, { name: "Beta" }));

    const syncs = new Map<string, BoardSyncMessage>();
    const puEvents: PowerUpEventMessage[] = [];
    const spawns1: ItemSpawnMessage[] = [];
    p1.onMessage("item_spawn", (m: ItemSpawnMessage) => spawns1.push(m));
    p1.onMessage("powerup_event", (m: PowerUpEventMessage) => puEvents.push(m));
    for (const r of [p1, p2]) {
      r.onMessage("board_sync", (m: BoardSyncMessage) => syncs.set(r.sessionId, m));
    }

    p1.send("ready", { ready: true });
    p2.send("ready", { ready: true });
    await waitFor(() => p1.state.phase === "voting");

    const voteBase = {
      mapId: "standard",
      difficultyId: "easy",
      attackMode: opts?.attackMode ?? "everyone",
      flowMode: opts?.flowMode ?? "down",
      ...(opts?.omitPowerUpsVote ? {} : { powerUps: opts?.powerUpsVote ?? "on" }),
    };
    p1.send("vote", voteBase);
    p2.send("vote", voteBase);
    await waitFor(() => p1.state.phase === "playing" && syncs.size === 2, 4000);
    return { p1, p2, syncs, puEvents, spawns1 };
  }

  function grantHeld(roomCode: string, sessionId: string, id: PowerUpId): void {
    const srv = getServerRoom(roomCode);
    const player = srv.state.players.get(sessionId)!;
    player.heldPowerUp = id;
  }

  function setupLineClearWithItem(
    roomCode: string,
    sessionId: string,
    itemId: PowerUpId,
  ): { lock: PieceLockMessage; client: BoardEngine } {
    const eng = getServerEngine(roomCode, sessionId);
    const bottomY = 19 + HIDDEN_ROWS;
    // Clear bottom row and fill everything except an O-piece footprint (Wait: O needs 2 rows)
    for (let y = bottomY - 1; y <= bottomY; y++) {
      for (let x = 0; x < eng.cols; x++) {
        eng.setCell(x, y, x === 4 || x === 5 ? 0 : 2);
        eng.setItemCell(x, y, 0);
      }
    }
    eng.setItemCell(2, bottomY, POWERUP_TO_CODE[itemId]);
    eng.spawnPieceOfType("O");
    eng.active!.x = 4;
    eng.active!.y = bottomY - 1;
    const copy = new BoardEngine(eng.mapId, eng.difficultyId, eng.seed);
    copy.loadSnapshot(eng.serializeSnapshot());
    return {
      client: copy,
      lock: {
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
      },
    };
  }

  beforeAll(async () => {
    puServer = new Server({
      transport: new WebSocketTransport({ pingInterval: 10000, pingMaxRetries: 3, maxPayload: 64 * 1024 }),
    });
    puServer.define(ROOM_NAME, BrawlRoom);
    await puServer.listen(0);
    const addr = (puServer.transport as unknown as { server: { address: () => { port: number } } }).server.address();
    puPort = addr.port;
    puUrl = `ws://127.0.0.1:${puPort}`;
  });

  afterAll(async () => {
    for (const r of createdRooms) {
      try { await r.leave(true); } catch { /* ignore */ }
    }
    await puServer.gracefullyShutdown(false);
  });

  it("defaults Power-Ups to Off when omitted and keeps Solo Practice disabled", async () => {
    const { p1, p2 } = await startTwoPlayerMatch({ omitPowerUpsVote: true });
    expect(p1.state.powerUpsEnabled).toBe(false);
    await p1.leave(true);
    await p2.leave(true);

    const sdkSolo = new SDKClient(puUrl);
    const solo = trackPu(
      await sdkSolo.create(ROOM_NAME, {
        name: "SoloPU",
        solo: true,
        _timings: { votingMs: 1200, countdownMs: 60, allVotedDelayMs: 40 },
      }),
    );
    await waitFor(() => solo.state.phase === "voting");
    solo.send("vote", { mapId: "standard", difficultyId: "easy", flowMode: "down", powerUps: "on" });
    solo.send("start_solo_now");
    await waitFor(() => solo.state.phase === "playing", 3000);
    expect(solo.state.powerUpsEnabled).toBe(false);
    await solo.leave(true);
  });

  it("spawns items, collects via line clear, and handles 2nd-item Swap Offer (accept vs expire)", async () => {
    const { p1, p2, puEvents, spawns1 } = await startTwoPlayerMatch({
      powerUpsVote: "on",
      _forcedPowerUpPool: ["shield"],
      _timings: { itemSpawnPieceInterval: 1, pendingOfferMs: 250 },
    });
    expect(p1.state.powerUpsEnabled).toBe(true);

    // First drop locks blocks onto board, triggering item_spawn on piece interval 1
    const eng1 = getServerEngine(p1.roomId, p1.sessionId);
    p1.send("piece_lock", buildLockForDrop(eng1));
    await waitFor(() => spawns1.length >= 1, 2000);
    expect(spawns1[0].powerUpId).toBe("shield");

    // Clear row holding slowmo -> fills empty slot
    const c1 = setupLineClearWithItem(p1.roomId, p1.sessionId, "slowmo");
    p1.send("piece_lock", c1.lock);
    await waitFor(() => p1.state.players.get(p1.sessionId)?.heldPowerUp === "slowmo", 2000);

    // Clear row holding surge while holding slowmo -> opens Swap Offer
    const scoreBeforeAccept = p1.state.players.get(p1.sessionId)!.score;
    const c2 = setupLineClearWithItem(p1.roomId, p1.sessionId, "surge");
    p1.send("piece_lock", c2.lock);
    await waitFor(() => p1.state.players.get(p1.sessionId)?.pendingPowerUp === "surge", 2000);
    const scoreAfterClear = p1.state.players.get(p1.sessionId)!.score;
    expect(scoreAfterClear).toBeGreaterThanOrEqual(scoreBeforeAccept);

    // Accept offer via replace_powerup(true) -> replaces held item +100 score
    p1.send("replace_powerup", { accept: true });
    await waitFor(
      () =>
        p1.state.players.get(p1.sessionId)?.heldPowerUp === "surge" &&
        p1.state.players.get(p1.sessionId)?.pendingPowerUp === "",
      2000,
    );
    expect(p1.state.players.get(p1.sessionId)!.score).toBe(scoreAfterClear + SWAP_OFFER_ACCEPT_SCORE);

    // Open another offer and let it expire -> keeps surge +200 score
    const c3 = setupLineClearWithItem(p1.roomId, p1.sessionId, "fog");
    p1.send("piece_lock", c3.lock);
    await waitFor(() => p1.state.players.get(p1.sessionId)?.pendingPowerUp === "fog", 2000);
    const scoreBeforeExpire = p1.state.players.get(p1.sessionId)!.score;
    await waitFor(() => p1.state.players.get(p1.sessionId)?.pendingPowerUp === "", 1500);
    expect(p1.state.players.get(p1.sessionId)!.heldPowerUp).toBe("surge");
    expect(p1.state.players.get(p1.sessionId)!.score).toBe(scoreBeforeExpire + SWAP_OFFER_KEEP_SCORE);
    expect(puEvents.some((e) => e.kind === "kept")).toBe(true);

    await p1.leave(true);
    await p2.leave(true);
  });

  it("handles slowmo/surge cancellation, mirror/fog/hold_lock, and anti-stunlock +2 overflow", async () => {
    const { p1, p2, puEvents } = await startTwoPlayerMatch({ powerUpsVote: "on" });

    // Slowmo on P2, then P1 fires Surge -> cancels Slow-Mo cleanly
    grantHeld(p1.roomId, p2.sessionId, "slowmo");
    await waitFor(() => p2.state.players.get(p2.sessionId)?.heldPowerUp === "slowmo");
    p2.send("use_powerup");
    await waitFor(() => p2.state.players.get(p2.sessionId)?.activeEffects.length === 1);

    grantHeld(p1.roomId, p1.sessionId, "surge");
    await waitFor(() => p1.state.players.get(p1.sessionId)?.heldPowerUp === "surge");
    p1.send("use_powerup");
    await waitFor(() => puEvents.some((e) => e.kind === "cancelled"), 2000);
    await waitFor(() => p2.state.players.get(p2.sessionId)?.activeEffects.length === 0, 1500);

    // P1 casts hold_lock on P2 -> P2's hold is rejected, and a follow-up mirror overflows to +2 rows!
    grantHeld(p1.roomId, p1.sessionId, "hold_lock");
    await waitFor(() => p1.state.players.get(p1.sessionId)?.heldPowerUp === "hold_lock");
    p1.send("use_powerup");
    await waitFor(() => p2.state.players.get(p2.sessionId)?.activeEffects.some((e) => e.id === "hold_lock"), 2000);

    const eng2 = getServerEngine(p1.roomId, p2.sessionId);
    const prevType = eng2.active!.type;
    p2.send("piece_lock", {
      ...buildLockForDrop(eng2),
      usedHold: true,
      boardEpoch: eng2.boardEpoch,
    });
    await sleep(60);
    expect(eng2.hold).toBeNull();
    expect(eng2.active!.type).toBe(prevType);

    // Anti-stunlock: casting mirror while hold_lock active -> +2 garbage rows
    const beforeGarbage = eng2.getTotalPendingGarbage();
    grantHeld(p1.roomId, p1.sessionId, "mirror");
    await waitFor(() => p1.state.players.get(p1.sessionId)?.heldPowerUp === "mirror");
    p1.send("use_powerup");
    await waitFor(() => puEvents.some((e) => e.kind === "overflow"), 2000);
    expect(eng2.getTotalPendingGarbage()).toBe(beforeGarbage + 2);

    await p1.leave(true);
    await p2.leave(true);
  });

  it("handles Shield blocking, 250ms clutch grace, Sweep, and Swap telegraph/block/exec/refund", async () => {
    const { p1, p2, puEvents } = await startTwoPlayerMatch({
      powerUpsVote: "on",
      _timings: { shieldClutchGraceMs: 400, swapTelegraphMs: 220 },
    });

    // Shield blocks sabotage
    grantHeld(p1.roomId, p2.sessionId, "shield");
    await waitFor(() => p2.state.players.get(p2.sessionId)?.heldPowerUp === "shield");
    p2.send("use_powerup");
    await waitFor(() => p2.state.players.get(p2.sessionId)?.activeEffects.some((e) => e.id === "shield"));

    grantHeld(p1.roomId, p1.sessionId, "fog");
    await waitFor(() => p1.state.players.get(p1.sessionId)?.heldPowerUp === "fog");
    p1.send("use_powerup");
    await waitFor(() => puEvents.some((e) => e.kind === "blocked" && e.note === "Blocked Blindfold"), 2000);
    await waitFor(() => p2.state.players.get(p2.sessionId)?.activeEffects.length === 0, 1500);

    // Shield 250ms clutch grace cancels freshly arrived garbage packet
    const eng2 = getServerEngine(p1.roomId, p2.sessionId);
    eng2.queueGarbage({
      id: "clutch_g1",
      rows: 4,
      gapCols: [1, 2, 3, 4],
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

    // Sweep removes bottom 3 rows with 0 attacks sent
    const eng1 = getServerEngine(p1.roomId, p1.sessionId);
    for (let r = 17; r <= 19; r++) {
      for (let x = 0; x < eng1.cols; x++) eng1.setCell(x, r + HIDDEN_ROWS, 3);
    }
    const epochBeforeSweep = eng1.boardEpoch;
    grantHeld(p1.roomId, p1.sessionId, "sweep");
    await waitFor(() => p1.state.players.get(p1.sessionId)?.heldPowerUp === "sweep");
    p1.send("use_powerup");
    await waitFor(() => eng1.boardEpoch > epochBeforeSweep, 2000);
    expect(eng1.getCell(0, 19 + HIDDEN_ROWS)).toBe(0);
    expect(eng1.rowsSent).toBe(0);

    // Swap telegraph blocked by Shield during telegraph window
    grantHeld(p1.roomId, p1.sessionId, "swap");
    await waitFor(() => p1.state.players.get(p1.sessionId)?.heldPowerUp === "swap");
    p1.send("use_powerup");
    await waitFor(() => p2.state.players.get(p2.sessionId)?.swapTelegraphEndsAt > 0, 2000);
    grantHeld(p1.roomId, p2.sessionId, "shield");
    await waitFor(() => p2.state.players.get(p2.sessionId)?.heldPowerUp === "shield");
    p2.send("use_powerup");
    await waitFor(() => puEvents.some((e) => e.kind === "blocked" && e.note === "Blocked Swap"), 2000);

    // Real Swap executes after telegraph and clears top 4 visible rows
    eng1.setCell(0, 19 + HIDDEN_ROWS, 1);
    eng2.setCell(2, 19 + HIDDEN_ROWS, 5);
    grantHeld(p1.roomId, p1.sessionId, "swap");
    await waitFor(() => p1.state.players.get(p1.sessionId)?.heldPowerUp === "swap");
    p1.send("use_powerup");
    await waitFor(() => puEvents.some((e) => e.kind === "swap_done"), 2500);
    expect(eng1.getCell(2, 19 + HIDDEN_ROWS)).toBe(5);
    expect(eng2.getCell(0, 19 + HIDDEN_ROWS)).toBe(1);

    await p1.leave(true);
    await p2.leave(true);
  });

  it("shifts active effects during Chaos pause and clears power-up state on return to lobby", async () => {
    const { p1, p2 } = await startTwoPlayerMatch({
      powerUpsVote: "on",
      flowMode: "chaos",
      _timings: { flowPickMs: 200, flowResumeCountdownMs: 60, chaosShiftIntervalMs: 300 },
    });

    grantHeld(p1.roomId, p1.sessionId, "shield");
    await waitFor(() => p1.state.players.get(p1.sessionId)?.heldPowerUp === "shield");
    p1.send("use_powerup");
    await waitFor(() => p1.state.players.get(p1.sessionId)?.activeEffects.length === 1);
    const expiryBefore = p1.state.players.get(p1.sessionId)!.activeEffects[0].expiresAt;

    // Wait for Chaos timer to pause & resume
    await waitFor(() => p1.state.phase === "flow_pick", 2000);
    await waitFor(() => p1.state.phase === "playing" && p1.state.flowShiftCount >= 1, 2000);
    const expiryAfter = p1.state.players.get(p1.sessionId)!.activeEffects[0]?.expiresAt ?? 0;
    expect(expiryAfter).toBeGreaterThan(expiryBefore);

    // Eliminate P2 -> Results -> Lobby clears all power-up fields (skip Chaos pauses safely)
    await waitFor(() => p1.state.phase === "playing", 2000);
    const eng2 = getServerEngine(p1.roomId, p2.sessionId);
    // Block top visible row and spawn O directly in the spawn column so P2 tops out on the next lock
    for (let x = 0; x < eng2.cols; x++) {
      eng2.setCell(x, HIDDEN_ROWS, 2);
    }
    eng2.spawnPieceOfType("O");
    p2.send("piece_lock", { ...buildLockForDrop(eng2), boardEpoch: eng2.boardEpoch });
    await waitFor(() => p1.state.phase === "results", 4000);
    expect(p1.state.players.get(p1.sessionId)?.activeEffects.length).toBe(0);
    expect(p1.state.players.get(p1.sessionId)?.heldPowerUp).toBe("");

    p1.send("play_again", { vote: "no" });
    await waitFor(() => p1.state.phase === "lobby", 2000);
    expect(p1.state.players.get(p1.sessionId)?.votePowerUps).toBe("");

    await p1.leave(true);
    await p2.leave(true);
  });
});

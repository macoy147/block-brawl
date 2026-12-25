import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Server, WebSocketTransport } from "colyseus";
import { Client as SDKClient, type Room as SDKRoom } from "@colyseus/sdk";
import {
  BoardEngine,
  KICK_CLOSE_CODE,
  ROOM_NAME,
  type BoardSyncMessage,
  type KickedMessage,
  type PieceLockMessage,
  type PlayerKickedMessage,
} from "@block-brawl/shared";
import { BrawlRoom, activeRooms } from "../rooms/BrawlRoom.js";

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

function buildLockForDrop(engine: BoardEngine): PieceLockMessage {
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

function getServerRoom(roomId: string): BrawlRoom | undefined {
  for (const r of activeRooms) {
    if (r.roomId === roomId) return r;
  }
  return undefined;
}

describe("BrawlRoom host kick", () => {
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
    port = 27000 + Math.floor(Math.random() * 1000);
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

  it("allows host to kick a player in lobby, notifies peers, closes with KICK_CLOSE_CODE, and advances ready cascade", async () => {
    const sdk = new SDKClient(url);
    const host = track(
      await sdk.create(ROOM_NAME, {
        name: "Macoy",
        playerId: "host-kick-1",
        profileKey: "BB-AAAA-1111",
        _timings: { votingMs: 10_000, countdownMs: 300, playAgainMs: 10_000 },
      }),
    );
    const stay = track(
      await sdk.joinById(host.roomId, {
        name: "Ana",
        playerId: "stay-kick-1",
        profileKey: "BB-BBBB-2222",
      }),
    );
    const target = track(
      await sdk.joinById(host.roomId, {
        name: "Bob",
        playerId: "target-kick-1",
        profileKey: "BB-CCCC-3333",
      }),
    );

    const serverRoom = getServerRoom(host.roomId)!;
    await waitFor(() => serverRoom.state.players.size === 3);

    let kickedPayload: KickedMessage | null = null;
    let closeCode: number | null = null;
    let peerNotice: PlayerKickedMessage | null = null;

    target.onMessage("kicked", (msg: KickedMessage) => {
      kickedPayload = msg;
    });
    target.onLeave((code) => {
      closeCode = code;
    });
    stay.onMessage("player_kicked", (msg: PlayerKickedMessage) => {
      peerNotice = msg;
    });

    // Host and Ana are ready; only Bob isn't ready
    host.send("ready", { ready: true });
    stay.send("ready", { ready: true });
    await waitFor(() => {
      const h = serverRoom.state.players.get(host.sessionId);
      const a = serverRoom.state.players.get(stay.sessionId);
      return Boolean(h?.ready && a?.ready);
    });
    expect(serverRoom.state.phase).toBe("lobby");

    host.send("kick_player", { targetSessionId: target.sessionId });

    await waitFor(() => kickedPayload !== null && closeCode !== null && peerNotice !== null);
    expect(kickedPayload!.kickedBy).toBe("Macoy");
    expect(kickedPayload!.reason).toContain("Macoy");
    expect(closeCode).toBe(KICK_CLOSE_CODE);
    expect(peerNotice!.name).toBe("Bob");
    expect(peerNotice!.kickedBy).toBe("Macoy");
    expect(serverRoom.state.players.has(target.sessionId)).toBe(false);
    expect(serverRoom.state.phase).toBe("voting");
  });

  it("ignores kick requests from non-hosts and self-kick attempts", async () => {
    const sdk = new SDKClient(url);
    const host = track(
      await sdk.create(ROOM_NAME, {
        name: "Macoy",
        playerId: "host-guard-1",
        profileKey: "BB-DDDD-1111",
      }),
    );
    const guest = track(
      await sdk.joinById(host.roomId, {
        name: "Guest",
        playerId: "guest-guard-1",
        profileKey: "BB-EEEE-2222",
      }),
    );

    const serverRoom = getServerRoom(host.roomId)!;
    await waitFor(() => serverRoom.state.players.size === 2);

    let hostKicked = false;
    let guestKicked = false;
    host.onMessage("kicked", () => {
      hostKicked = true;
    });
    guest.onMessage("kicked", () => {
      guestKicked = true;
    });

    // Non-host tries to kick host
    guest.send("kick_player", { targetSessionId: host.sessionId });
    // Host tries to kick self
    host.send("kick_player", { targetSessionId: host.sessionId });
    await sleep(150);

    expect(hostKicked).toBe(false);
    expect(guestKicked).toBe(false);
    expect(serverRoom.state.players.size).toBe(2);
  });

  it("blocks kicked player from rejoining with same playerId or profileKey", async () => {
    const sdk = new SDKClient(url);
    const host = track(
      await sdk.create(ROOM_NAME, {
        name: "Macoy",
        playerId: "host-ban-1",
        profileKey: "BB-FFFF-1111",
      }),
    );
    const target = track(
      await sdk.joinById(host.roomId, {
        name: "Troll",
        playerId: "target-ban-1",
        profileKey: "BB-GGGG-2222",
      }),
    );

    const serverRoom = getServerRoom(host.roomId)!;
    await waitFor(() => serverRoom.state.players.size === 2);

    let closeCode: number | null = null;
    target.onLeave((code) => {
      closeCode = code;
    });
    host.send("kick_player", { targetSessionId: target.sessionId });
    await waitFor(() => closeCode === KICK_CLOSE_CODE);

    await expect(
      sdk.joinById(host.roomId, {
        name: "TrollAgain",
        playerId: "target-ban-1",
        profileKey: "BB-HHHH-9999",
      }),
    ).rejects.toThrow(/kicked/i);

    await expect(
      sdk.joinById(host.roomId, {
        name: "TrollNewTab",
        playerId: "target-ban-fresh-pid",
        profileKey: "BB-GGGG-2222",
      }),
    ).rejects.toThrow(/kicked/i);
  });

  it("does not ban a shared profileKey when another connected tab shares it", async () => {
    const sdk = new SDKClient(url);
    const sharedKey = "BB-SHRD-4444";
    const host = track(
      await sdk.create(ROOM_NAME, {
        name: "Macoy",
        playerId: "host-shared-1",
        profileKey: sharedKey,
      }),
    );
    const guest = track(
      await sdk.joinById(host.roomId, {
        name: "TabTwo",
        playerId: "guest-shared-2",
        profileKey: sharedKey,
      }),
    );

    const serverRoom = getServerRoom(host.roomId)!;
    await waitFor(() => serverRoom.state.players.size === 2);

    let closeCode: number | null = null;
    guest.onLeave((code) => {
      closeCode = code;
    });
    host.send("kick_player", { targetSessionId: guest.sessionId });
    await waitFor(() => closeCode === KICK_CLOSE_CODE);

    // Kicked tab's playerId is still blocked
    await expect(
      sdk.joinById(host.roomId, {
        name: "TabTwo",
        playerId: "guest-shared-2",
        profileKey: sharedKey,
      }),
    ).rejects.toThrow(/kicked/i);

    // A fresh playerId sharing the host's profileKey is allowed
    const third = track(
      await sdk.joinById(host.roomId, {
        name: "TabThree",
        playerId: "third-shared-3",
        profileKey: sharedKey,
      }),
    );
    await waitFor(() => serverRoom.state.players.has(third.sessionId));
    expect(serverRoom.state.players.size).toBe(2);
  });

  it("blocks kick during active playing phase, and allows kick in results while preserving ranking and triggering play again consensus", async () => {
    const sdk = new SDKClient(url);
    const host = track(
      await sdk.create(ROOM_NAME, {
        name: "Macoy",
        playerId: "host-match-1",
        profileKey: "BB-MTCH-1111",
        _seed: 424242,
        _timings: {
          votingMs: 5_000,
          allVotedDelayMs: 50,
          countdownMs: 80,
          playAgainMs: 15_000,
        },
      }),
    );
    const guest = track(
      await sdk.joinById(host.roomId, {
        name: "Bob",
        playerId: "guest-match-1",
        profileKey: "BB-MTCH-2222",
      }),
    );

    const serverRoom = getServerRoom(host.roomId)!;
    await waitFor(() => serverRoom.state.players.size === 2);

    const guestEngine = new BoardEngine("standard", "easy", 424242);
    guest.onMessage("board_sync", (msg: BoardSyncMessage) => {
      guestEngine.loadSnapshot(msg.snapshot);
    });

    host.send("ready", { ready: true });
    guest.send("ready", { ready: true });
    await waitFor(() => serverRoom.state.phase === "voting");

    host.send("vote", { mapId: "standard", difficultyId: "easy", attackMode: "everyone", flowMode: "down" });
    guest.send("vote", { mapId: "standard", difficultyId: "easy", attackMode: "everyone", flowMode: "down" });
    await waitFor(() => serverRoom.state.phase === "playing", 4000);

    // Mid-match kick must be ignored
    let guestKickedDuringMatch = false;
    guest.onMessage("kicked", () => {
      guestKickedDuringMatch = true;
    });
    host.send("kick_player", { targetSessionId: guest.sessionId });
    await sleep(150);
    expect(guestKickedDuringMatch).toBe(false);
    expect(serverRoom.state.phase).toBe("playing");
    expect(serverRoom.state.players.get(guest.sessionId)?.alive).toBe(true);

    // Top out Bob cleanly to enter results phase
    for (let i = 0; i < 40 && serverRoom.state.phase === "playing"; i++) {
      const payload = buildLockForDrop(guestEngine);
      guest.send("piece_lock", payload);
      const res = guestEngine.hardDrop(Date.now(), false);
      if (!res || !res.alive) break;
      await sleep(15);
    }
    await waitFor(() => serverRoom.state.phase === "results", 5000);

    const bobPlacement = serverRoom.state.players.get(guest.sessionId)?.placement;
    expect(bobPlacement).toBe(2);

    // Host votes Play Again (same), Bob is AFK; kicking Bob should preserve Bob's rank and start rematch countdown
    let closeCode: number | null = null;
    let kickedMsg: KickedMessage | null = null;
    guest.onMessage("kicked", (msg: KickedMessage) => {
      kickedMsg = msg;
    });
    guest.onLeave((code) => {
      closeCode = code;
    });

    host.send("play_again", { vote: "same" });
    await sleep(60);
    expect(serverRoom.state.phase).toBe("results");

    host.send("kick_player", { targetSessionId: guest.sessionId });
    await waitFor(() => closeCode === KICK_CLOSE_CODE && kickedMsg !== null);
    expect(kickedMsg!.kickedBy).toBe("Macoy");
    // Consensus triggered immediately -> leaves results into countdown
    await waitFor(() => serverRoom.state.phase === "countdown" || serverRoom.state.phase === "playing", 3000);
    // Kicked player should not be carried into the rematch
    expect(serverRoom.state.players.has(guest.sessionId)).toBe(false);
    expect(serverRoom.state.players.has(host.sessionId)).toBe(true);
  });
});

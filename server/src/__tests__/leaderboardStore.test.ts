import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { Server, WebSocketTransport } from "colyseus";
import { Client as SDKClient, type Room as SDKRoom } from "@colyseus/sdk";
import { BoardEngine, HIDDEN_ROWS, ROOM_NAME, type PieceLockMessage } from "@block-brawl/shared";
import { BrawlRoom, activeRooms } from "../rooms/BrawlRoom.js";
import { LeaderboardStore, leaderboardStore } from "../leaderboardStore.js";
import type { LeaderboardRunInput, LeaderboardScoreEntry, LeaderboardWinsEntry } from "@block-brawl/shared";

const tempDirs: string[] = [];

async function makeTempFilePath(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "bb-lb-test-"));
  tempDirs.push(dir);
  return path.join(dir, "leaderboards.json");
}

afterEach(async () => {
  leaderboardStore.clearMemoryForTests();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});

describe("LeaderboardStore (local JSON backend)", () => {
  it("persists runs to disk, deduplicates (matchId, playerKey), and reloads cleanly", async () => {
    const filePath = await makeTempFilePath();
    const store1 = new LeaderboardStore({ localFilePath: filePath, supabaseUrl: "", supabaseSecretKey: "" });

    expect(store1.getBackend()).toBe("local");

    const runA: LeaderboardRunInput = {
      matchId: "m1",
      playerKey: "p_alice",
      nickname: "Alice",
      mode: "solo",
      mapId: "standard",
      difficultyId: "normal",
      attackMode: "everyone",
      flowMode: "down",
      powerUpsEnabled: false,
      botCount: 0,
      playerCount: 1,
      score: 5200,
      linesCleared: 18,
      rowsSent: 0,
      placement: 1,
      won: true,
      survivalMs: 60_000,
      createdAt: "2026-12-25T01:00:00.000Z",
    };

    await store1.recordMatchRuns([runA, { ...runA, score: 999999 }]); // duplicate match+player must be ignored

    // Reload with a fresh instance pointing at the same file
    const store2 = new LeaderboardStore({ localFilePath: filePath, supabaseUrl: "", supabaseSecretKey: "" });
    const res = await store2.queryLeaderboard({ tab: "solo", playerKey: "p_alice" });
    expect(res.backend).toBe("local");
    expect(res.totalPlayers).toBe(1);
    const entries = res.entries as LeaderboardScoreEntry[];
    expect(entries[0].score).toBe(5200);
    expect(entries[0].nickname).toBe("Alice");
    expect(entries[0].isMe).toBe(true);
    expect("playerKey" in entries[0]).toBe(false);
    expect(res.myEntry?.rank).toBe(1);
  });

  it("keeps personal best per player per filter slice and filters map/difficulty/flow/powerUps", async () => {
    const store = new LeaderboardStore({ localFilePath: null, supabaseUrl: "", supabaseSecretKey: "" });

    await store.recordMatchRuns([
      {
        matchId: "b1",
        playerKey: "p_alice",
        nickname: "Alice",
        mode: "bots",
        mapId: "standard",
        difficultyId: "easy",
        attackMode: "everyone",
        flowMode: "down",
        powerUpsEnabled: true,
        botCount: 3,
        playerCount: 4,
        score: 4000,
        linesCleared: 12,
        rowsSent: 5,
        placement: 1,
        won: true,
        survivalMs: 40_000,
        createdAt: "2026-12-25T01:00:00.000Z",
      },
      {
        matchId: "b2",
        playerKey: "p_alice",
        nickname: "Alice2",
        mode: "bots",
        mapId: "standard",
        difficultyId: "easy",
        attackMode: "everyone",
        flowMode: "down",
        powerUpsEnabled: true,
        botCount: 3,
        playerCount: 4,
        score: 9500,
        linesCleared: 28,
        rowsSent: 14,
        placement: 1,
        won: true,
        survivalMs: 75_000,
        createdAt: "2026-12-25T01:05:00.000Z",
      },
      {
        matchId: "b3",
        playerKey: "p_bob",
        nickname: "Bob",
        mode: "bots",
        mapId: "ultra_tall",
        difficultyId: "hard",
        attackMode: "target",
        flowMode: "chaos",
        powerUpsEnabled: false,
        botCount: 2,
        playerCount: 3,
        score: 14000,
        linesCleared: 45,
        rowsSent: 22,
        placement: 1,
        won: true,
        survivalMs: 120_000,
        createdAt: "2026-12-25T01:10:00.000Z",
      },
    ]);

    const allBots = await store.queryLeaderboard({ tab: "bots" });
    expect(allBots.totalPlayers).toBe(2);
    expect((allBots.entries as LeaderboardScoreEntry[]).map((e) => [e.nickname, e.score])).toEqual([
      ["Bob", 14000],
      ["Alice2", 9500],
    ]);

    const puOn = await store.queryLeaderboard({
      tab: "bots",
      mapId: "standard",
      difficultyId: "easy",
      flowMode: "down",
      powerUps: "on",
    });
    expect(puOn.totalPlayers).toBe(1);
    expect((puOn.entries as LeaderboardScoreEntry[])[0].score).toBe(9500);

    const ultra = await store.queryLeaderboard({ tab: "bots", mapId: "ultra_tall", powerUps: "off" });
    expect(ultra.totalPlayers).toBe(1);
    expect((ultra.entries as LeaderboardScoreEntry[])[0].nickname).toBe("Bob");
  });

  it("aggregates multiplayer wins with latest nickname, win rate, and myEntry beyond limit", async () => {
    const store = new LeaderboardStore({ localFilePath: null, supabaseUrl: "", supabaseSecretKey: "" });

    await store.recordMatchRuns([
      {
        matchId: "mp1",
        playerKey: "p1",
        nickname: "OldName",
        mode: "multiplayer",
        mapId: "standard",
        difficultyId: "normal",
        attackMode: "everyone",
        flowMode: "down",
        powerUpsEnabled: false,
        botCount: 0,
        playerCount: 2,
        score: 6000,
        linesCleared: 20,
        rowsSent: 8,
        placement: 1,
        won: true,
        survivalMs: 50_000,
        createdAt: "2026-12-25T01:00:00.000Z",
      },
      {
        matchId: "mp1",
        playerKey: "p2",
        nickname: "Bravo",
        mode: "multiplayer",
        mapId: "standard",
        difficultyId: "normal",
        attackMode: "everyone",
        flowMode: "down",
        powerUpsEnabled: false,
        botCount: 0,
        playerCount: 2,
        score: 4000,
        linesCleared: 14,
        rowsSent: 4,
        placement: 2,
        won: false,
        survivalMs: 50_000,
        createdAt: "2026-12-25T01:00:00.000Z",
      },
      {
        matchId: "mp2",
        playerKey: "p1",
        nickname: "NewName",
        mode: "multiplayer",
        mapId: "standard",
        difficultyId: "normal",
        attackMode: "everyone",
        flowMode: "down",
        powerUpsEnabled: false,
        botCount: 0,
        playerCount: 2,
        score: 3000,
        linesCleared: 10,
        rowsSent: 3,
        placement: 2,
        won: false,
        survivalMs: 45_000,
        createdAt: "2026-12-25T02:00:00.000Z",
      },
      {
        matchId: "mp2",
        playerKey: "p2",
        nickname: "Bravo",
        mode: "multiplayer",
        mapId: "standard",
        difficultyId: "normal",
        attackMode: "everyone",
        flowMode: "down",
        powerUpsEnabled: false,
        botCount: 0,
        playerCount: 2,
        score: 9000,
        linesCleared: 30,
        rowsSent: 15,
        placement: 1,
        won: true,
        survivalMs: 45_000,
        createdAt: "2026-12-25T02:00:00.000Z",
      },
    ]);

    const res = await store.queryLeaderboard({ tab: "multiplayer_wins", limit: 1, playerKey: "p1" });
    expect(res.totalPlayers).toBe(2);
    expect(res.entries).toHaveLength(1);
    const first = (res.entries as LeaderboardWinsEntry[])[0];
    expect(first.nickname).toBe("Bravo");
    expect(first.wins).toBe(1);
    expect(first.winRate).toBe(50);
    expect(first.bestScore).toBe(9000);
    expect(first.totalRowsSent).toBe(19);
    expect(first.isMe).toBe(false);
    expect("playerKey" in first).toBe(false);

    const me = res.myEntry as LeaderboardWinsEntry;
    expect(me).not.toBeNull();
    expect(me.rank).toBe(2);
    expect(me.isMe).toBe(true);
    expect("playerKey" in me).toBe(false);
    expect(me.nickname).toBe("NewName");
    expect(me.wins).toBe(1);
    expect(me.matchesPlayed).toBe(2);
  });
});

describe("LeaderboardStore (Supabase REST backend)", () => {
  it("uses apikey only for opaque sb_secret_ keys and maps RPC responses", async () => {
    const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      if (u.includes("/rest/v1/leaderboard_runs")) {
        return new Response("", { status: 201 });
      }
      if (u.includes("/rest/v1/rpc/get_leaderboard_wins")) {
        return new Response(
          JSON.stringify([
            {
              player_key: "p_win",
              nickname: "Champ",
              wins: 4,
              matches_played: 5,
              best_score: 18500,
              total_rows_sent: 62,
              total_lines: 120,
              last_played_at: "2026-12-25T02:00:00.000Z",
            },
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (u.includes("/rest/v1/rpc/get_leaderboard_scores")) {
        return new Response(
          JSON.stringify([
            {
              player_key: "p_solo",
              nickname: "Ace",
              score: 24000,
              lines_cleared: 88,
              rows_sent: 0,
              survival_ms: 180000,
              placement: 1,
              won: true,
              map_id: "ultra_wide",
              difficulty_id: "hard",
              flow_mode: "left",
              powerups_enabled: false,
              bot_count: 0,
              player_count: 1,
              created_at: "2026-12-25T02:05:00.000Z",
            },
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      throw new Error(`Unexpected URL ${u} (${init?.method})`);
    });

    const store = new LeaderboardStore({
      supabaseUrl: "https://example.supabase.co/",
      supabaseSecretKey: "sb_secret_test_opaque_key",
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    expect(store.getBackend()).toBe("supabase");

    await store.recordMatchRuns([
      {
        matchId: "m1",
        playerKey: "p_win",
        nickname: "Champ",
        mode: "multiplayer",
        mapId: "standard",
        difficultyId: "normal",
        attackMode: "everyone",
        flowMode: "down",
        powerUpsEnabled: false,
        botCount: 0,
        playerCount: 2,
        score: 12000,
        linesCleared: 40,
        rowsSent: 18,
        placement: 1,
        won: true,
        survivalMs: 90000,
      },
    ]);

    const firstHeaders = (fetchMock.mock.calls[0][1]?.headers ?? {}) as Record<string, string>;
    expect(firstHeaders.apikey).toBe("sb_secret_test_opaque_key");
    expect(firstHeaders.Authorization).toBeUndefined();

    const wins = await store.queryLeaderboard({ tab: "multiplayer_wins", playerKey: "p_win" });
    expect(wins.backend).toBe("supabase");
    const winEntry = (wins.entries as LeaderboardWinsEntry[])[0];
    expect(winEntry.winRate).toBe(80);
    expect(winEntry.isMe).toBe(true);
    expect("playerKey" in winEntry).toBe(false);
    expect(wins.myEntry?.rank).toBe(1);

    const solo = await store.queryLeaderboard({ tab: "solo", powerUps: "on", mapId: "ultra_wide" });
    const scoreRpcBody = JSON.parse(String(fetchMock.mock.calls[2][1]?.body));
    expect(scoreRpcBody.p_powerups).toBeNull();
    expect(scoreRpcBody.p_map_id).toBe("ultra_wide");
    expect((solo.entries as LeaderboardScoreEntry[])[0].score).toBe(24000);
  });

  it("includes Authorization Bearer for legacy service_role JWT keys", async () => {
    const fetchMock = vi.fn(async () => new Response("[]", { status: 200 }));
    const store = new LeaderboardStore({
      supabaseUrl: "https://example.supabase.co",
      supabaseSecretKey: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.legacy.sig",
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    await store.queryLeaderboard({ tab: "solo" });
    const headers = (fetchMock.mock.calls[0][1]?.headers ?? {}) as Record<string, string>;
    expect(headers.apikey).toBe("eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.legacy.sig");
    expect(headers.Authorization).toBe("Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.legacy.sig");
  });
});

describe("BrawlRoom leaderboard recording integration", () => {
  let server: Server;
  let url = "";
  const openRooms: SDKRoom[] = [];

  beforeAll(async () => {
    server = new Server({ transport: new WebSocketTransport() });
    server.define(ROOM_NAME, BrawlRoom);
    const port = 2595;
    await server.listen(port, "127.0.0.1");
    url = `http://127.0.0.1:${port}`;
  });

  afterAll(async () => {
    for (const r of openRooms) {
      await r.leave(true).catch(() => {});
    }
    await server.gracefullyShutdown(false).catch(() => {});
  });

  it("records human players only (excludes bots) when a match finishes", async () => {
    leaderboardStore.clearMemoryForTests();
    const sdk = new SDKClient(url);
    const solo = await sdk.create(ROOM_NAME, {
      name: "HumanAce",
      playerId: "tab_ephemeral_id",
      profileKey: "BB-7K4M-9P2X",
      solo: true,
      _timings: { votingMs: 1200, countdownMs: 40, allVotedDelayMs: 40, playAgainMs: 5000 },
    });
    openRooms.push(solo);
    for (const ev of ["match_start", "board_sync", "lock_ack", "garbage_incoming", "attack_banner", "player_eliminated", "powerup_event"]) {
      solo.onMessage(ev, () => {});
    }

    const waitUntil = (pred: () => boolean, ms = 4000) =>
      new Promise<void>((resolve, reject) => {
        const start = Date.now();
        const t = setInterval(() => {
          if (pred()) {
            clearInterval(t);
            resolve();
          } else if (Date.now() - start > ms) {
            clearInterval(t);
            reject(new Error("timeout"));
          }
        }, 25);
      });

    await waitUntil(() => solo.state.phase === "voting");
    // Ensure Sync Code is never exposed via Colyseus PlayerState
    const myState = solo.state.players.get(solo.sessionId);
    expect(myState?.playerId).toBe("tab_ephemeral_id");
    expect(JSON.stringify(myState)).not.toContain("BB-7K4M-9P2X");
    // Test live Sync Code update before match finishes
    solo.send("set_profile_key", { profileKey: "BB-9P2X-7K4M" });
    solo.send("vote", {
      mapId: "standard",
      difficultyId: "normal",
      attackMode: "everyone",
      flowMode: "down",
      botCount: 2,
      powerUps: "off",
    });
    solo.send("start_solo_now");
    await waitUntil(() => solo.state.phase === "playing");

    const room = Array.from(activeRooms).find((r) => r.roomId === solo.roomId)!;
    const engines = (room as unknown as { engines: Map<string, BoardEngine> }).engines;
    const humanEng = engines.get(solo.sessionId)!;
    for (let x = 0; x < humanEng.cols; x++) {
      humanEng.setCell(x, HIDDEN_ROWS, 2);
    }
    humanEng.spawnPieceOfType("O");
    const active = humanEng.active!;
    const gy = humanEng.getGhostY();
    const lockMsg: PieceLockMessage = {
      pieceIndex: humanEng.pieceIndex,
      usedHold: false,
      type: active.type,
      x: active.x,
      y: gy,
      rot: active.rot,
      lastActionWasRotation: false,
      lastKickIndex: -1,
      hardDropDist: gy - active.y,
      softDropCells: 0,
      boardEpoch: humanEng.boardEpoch,
    };
    solo.send("piece_lock", lockMsg);
    await waitUntil(() => solo.state.phase === "results");
    await waitUntil(() => {
      // Allow fire-and-forget recordMatchRuns microtask to complete
      return true;
    });
    await new Promise((r) => setTimeout(r, 50));

    const res = await leaderboardStore.queryLeaderboard({
      tab: "bots",
      mapId: "standard",
      playerKey: "BB-9P2X-7K4M",
    });
    expect(res.totalPlayers).toBe(1);
    const entry = (res.entries as LeaderboardScoreEntry[])[0];
    expect(entry.isMe).toBe(true);
    expect("playerKey" in entry).toBe(false);
    expect(entry.nickname).toBe("HumanAce");
    expect(entry.botCount).toBe(2);

    await solo.leave(true);
  });
});

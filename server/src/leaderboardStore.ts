import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  sanitizeNickname,
  type AttackMode,
  type DifficultyId,
  type FlowMode,
  type LeaderboardMode,
  type LeaderboardQueryFilters,
  type LeaderboardResponse,
  type LeaderboardRunInput,
  type LeaderboardScoreEntry,
  type LeaderboardTab,
  type LeaderboardWinsEntry,
  type MapId,
} from "@block-brawl/shared";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_LOCAL_FILE = path.resolve(__dirname, "..", "data", "leaderboards.json");
const MAX_LOCAL_RUNS = 5_000;
const RPC_FETCH_LIMIT = 500;
const MAX_QUERY_LIMIT = 100;
const DEFAULT_QUERY_LIMIT = 50;

export interface LeaderboardStoreOptions {
  supabaseUrl?: string;
  supabaseSecretKey?: string;
  /** Pass null for pure in-memory mode; omit to use default disk file outside tests. */
  localFilePath?: string | null;
  fetchImpl?: typeof fetch;
}

interface StoredRun {
  matchId: string;
  playerKey: string;
  nickname: string;
  mode: LeaderboardMode;
  mapId: MapId;
  difficultyId: DifficultyId;
  attackMode: AttackMode;
  flowMode: FlowMode;
  powerUpsEnabled: boolean;
  botCount: number;
  playerCount: number;
  score: number;
  linesCleared: number;
  rowsSent: number;
  placement: number;
  won: boolean;
  survivalMs: number;
  createdAt: string;
}

interface SupabaseScoreRow {
  player_key: string;
  nickname: string;
  score: number;
  lines_cleared: number;
  rows_sent: number;
  survival_ms: number;
  placement: number;
  won: boolean;
  map_id: MapId;
  difficulty_id: DifficultyId;
  flow_mode: FlowMode;
  powerups_enabled: boolean;
  bot_count: number;
  player_count: number;
  created_at: string;
}

interface SupabaseWinsRow {
  player_key: string;
  nickname: string;
  wins: number;
  matches_played: number;
  best_score: number;
  total_rows_sent: number;
  total_lines: number;
  last_played_at: string;
}

function clampNonNegInt(n: number, max = 2_000_000_000): number {
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(max, Math.trunc(n)));
}

function normalizeRun(input: LeaderboardRunInput): StoredRun | null {
  const matchId = typeof input.matchId === "string" ? input.matchId.trim().slice(0, 80) : "";
  const playerKey = typeof input.playerKey === "string" ? input.playerKey.trim().slice(0, 80) : "";
  if (!matchId || !playerKey) return null;

  const nickname = sanitizeNickname(input.nickname, "Player").slice(0, 24) || "Player";
  const createdAt =
    typeof input.createdAt === "string" && !Number.isNaN(Date.parse(input.createdAt))
      ? new Date(input.createdAt).toISOString()
      : new Date().toISOString();

  return {
    matchId,
    playerKey,
    nickname,
    mode: input.mode,
    mapId: input.mapId,
    difficultyId: input.difficultyId,
    attackMode: input.attackMode,
    flowMode: input.flowMode,
    powerUpsEnabled: Boolean(input.powerUpsEnabled),
    botCount: clampNonNegInt(input.botCount, 7),
    playerCount: Math.max(1, Math.min(8, clampNonNegInt(input.playerCount, 8))),
    score: clampNonNegInt(input.score),
    linesCleared: clampNonNegInt(input.linesCleared),
    rowsSent: clampNonNegInt(input.rowsSent),
    placement: Math.max(1, Math.min(8, clampNonNegInt(input.placement, 8))),
    won: Boolean(input.won),
    survivalMs: clampNonNegInt(input.survivalMs),
    createdAt,
  };
}

function isTestEnv(): boolean {
  return process.env.VITEST === "true" || process.env.NODE_ENV === "test";
}

function tabToMode(tab: LeaderboardTab): LeaderboardMode {
  if (tab === "solo") return "solo";
  if (tab === "bots") return "bots";
  return "multiplayer";
}

function buildSupabaseHeaders(secretKey: string, extra?: Record<string, string>): Record<string, string> {
  const headers: Record<string, string> = {
    apikey: secretKey,
    "Content-Type": "application/json",
    ...extra,
  };
  // Opaque sb_secret_* keys go solely in apikey; legacy service_role JWTs also need Bearer
  if (!secretKey.startsWith("sb_secret_")) {
    headers.Authorization = `Bearer ${secretKey}`;
  }
  return headers;
}

export class LeaderboardStore {
  private readonly opts: LeaderboardStoreOptions;
  private localLoaded = false;
  private localRuns: StoredRun[] = [];
  private localWriteChain: Promise<void> = Promise.resolve();

  constructor(options: LeaderboardStoreOptions = {}) {
    this.opts = options;
  }

  private resolveSupabaseConfig(): { url: string; secretKey: string } | null {
    const rawUrl = (this.opts.supabaseUrl ?? process.env.SUPABASE_URL ?? "").trim();
    const rawKey = (
      this.opts.supabaseSecretKey ??
      process.env.SUPABASE_SECRET_KEY ??
      process.env.SUPABASE_SERVICE_ROLE_KEY ??
      ""
    ).trim();
    if (!rawUrl || !rawKey) return null;
    return {
      url: rawUrl.replace(/\/+$/, ""),
      secretKey: rawKey,
    };
  }

  private resolveLocalFilePath(): string | null {
    if (this.opts.localFilePath !== undefined) {
      return this.opts.localFilePath;
    }
    return isTestEnv() ? null : DEFAULT_LOCAL_FILE;
  }

  private getFetch(): typeof fetch {
    return this.opts.fetchImpl ?? globalThis.fetch;
  }

  getBackend(): "supabase" | "local" {
    return this.resolveSupabaseConfig() ? "supabase" : "local";
  }

  getBackendLabel(): string {
    const supa = this.resolveSupabaseConfig();
    if (supa) {
      try {
        return `Supabase (${new URL(supa.url).host})`;
      } catch {
        return "Supabase";
      }
    }
    const file = this.resolveLocalFilePath();
    if (file) {
      return `local file (${path.relative(process.cwd(), file) || file})`;
    }
    return "in-memory";
  }

  async recordMatchRuns(runs: LeaderboardRunInput[]): Promise<void> {
    if (!Array.isArray(runs) || runs.length === 0) return;
    const normalized: StoredRun[] = [];
    for (const raw of runs) {
      const n = normalizeRun(raw);
      if (n) normalized.push(n);
    }
    if (normalized.length === 0) return;

    const supa = this.resolveSupabaseConfig();
    if (supa) {
      await this.recordToSupabase(supa.url, supa.secretKey, normalized);
      return;
    }
    await this.recordToLocal(normalized);
  }

  private async recordToSupabase(baseUrl: string, secretKey: string, runs: StoredRun[]): Promise<void> {
    const rows = runs.map((r) => ({
      match_id: r.matchId,
      player_key: r.playerKey,
      nickname: r.nickname,
      mode: r.mode,
      map_id: r.mapId,
      difficulty_id: r.difficultyId,
      attack_mode: r.attackMode,
      flow_mode: r.flowMode,
      powerups_enabled: r.powerUpsEnabled,
      bot_count: r.botCount,
      player_count: r.playerCount,
      score: r.score,
      lines_cleared: r.linesCleared,
      rows_sent: r.rowsSent,
      placement: r.placement,
      won: r.won,
      survival_ms: r.survivalMs,
      created_at: r.createdAt,
    }));

    const res = await this.getFetch()(
      `${baseUrl}/rest/v1/leaderboard_runs?on_conflict=match_id,player_key`,
      {
        method: "POST",
        headers: buildSupabaseHeaders(secretKey, {
          Prefer: "resolution=ignore-duplicates,return=minimal",
        }),
        body: JSON.stringify(rows),
      },
    );

    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new Error(`Supabase insert failed (${res.status}): ${body.slice(0, 300)}`);
    }
  }

  private async ensureLocalLoaded(): Promise<void> {
    if (this.localLoaded) return;
    this.localLoaded = true;
    const filePath = this.resolveLocalFilePath();
    if (!filePath) return;
    try {
      const raw = await fs.readFile(filePath, "utf8");
      const parsed = JSON.parse(raw) as unknown;
      if (Array.isArray(parsed)) {
        const cleaned: StoredRun[] = [];
        for (const item of parsed) {
          if (item && typeof item === "object") {
            const n = normalizeRun(item as LeaderboardRunInput);
            if (n) cleaned.push(n);
          }
        }
        this.localRuns = cleaned.slice(-MAX_LOCAL_RUNS);
      }
    } catch (err: unknown) {
      const code = (err as { code?: string })?.code;
      if (code !== "ENOENT") {
        console.warn("[leaderboard] failed to load local file, starting empty:", err);
      }
    }
  }

  private async recordToLocal(runs: StoredRun[]): Promise<void> {
    const task = this.localWriteChain.then(async () => {
      await this.ensureLocalLoaded();
      const seen = new Set<string>();
      for (const existing of this.localRuns) {
        seen.add(`${existing.matchId}::${existing.playerKey}`);
      }
      let added = false;
      for (const run of runs) {
        const key = `${run.matchId}::${run.playerKey}`;
        if (seen.has(key)) continue;
        seen.add(key);
        this.localRuns.push(run);
        added = true;
      }
      if (!added) return;
      if (this.localRuns.length > MAX_LOCAL_RUNS) {
        this.localRuns = this.localRuns.slice(-MAX_LOCAL_RUNS);
      }
      const filePath = this.resolveLocalFilePath();
      if (!filePath) return;
      await fs.mkdir(path.dirname(filePath), { recursive: true });
      const tmpPath = `${filePath}.tmp`;
      await fs.writeFile(tmpPath, JSON.stringify(this.localRuns), "utf8");
      await fs.rename(tmpPath, filePath);
    });
    this.localWriteChain = task.catch(() => {});
    await task;
  }

  async queryLeaderboard(filters: LeaderboardQueryFilters): Promise<LeaderboardResponse> {
    const tab: LeaderboardTab = filters.tab;
    const mode = tabToMode(tab);
    const limit = Math.max(1, Math.min(MAX_QUERY_LIMIT, Math.trunc(filters.limit ?? DEFAULT_QUERY_LIMIT)));
    const mapId = filters.mapId && filters.mapId !== "all" ? filters.mapId : null;
    const difficultyId =
      filters.difficultyId && filters.difficultyId !== "all" ? filters.difficultyId : null;
    const flowMode = filters.flowMode && filters.flowMode !== "all" ? filters.flowMode : null;
    // 1P Solo Practice has no power-ups toggle
    const powerUps: boolean | null =
      tab === "solo" || !filters.powerUps || filters.powerUps === "all"
        ? null
        : filters.powerUps === "on";
    const playerKey = typeof filters.playerKey === "string" ? filters.playerKey.trim() : "";

    const supa = this.resolveSupabaseConfig();
    if (supa) {
      return this.querySupabase(supa.url, supa.secretKey, {
        tab,
        mode,
        mapId,
        difficultyId,
        flowMode,
        powerUps,
        limit,
        playerKey,
      });
    }
    return this.queryLocal({
      tab,
      mode,
      mapId,
      difficultyId,
      flowMode,
      powerUps,
      limit,
      playerKey,
    });
  }

  private async querySupabase(
    baseUrl: string,
    secretKey: string,
    params: {
      tab: LeaderboardTab;
      mode: LeaderboardMode;
      mapId: MapId | null;
      difficultyId: DifficultyId | null;
      flowMode: FlowMode | null;
      powerUps: boolean | null;
      limit: number;
      playerKey: string;
    },
  ): Promise<LeaderboardResponse> {
    const rpcBody = {
      p_mode: params.mode,
      p_map_id: params.mapId,
      p_difficulty_id: params.difficultyId,
      p_flow_mode: params.flowMode,
      p_powerups: params.powerUps,
      p_limit: RPC_FETCH_LIMIT,
    };

    if (params.tab === "multiplayer_wins") {
      const res = await this.getFetch()(`${baseUrl}/rest/v1/rpc/get_leaderboard_wins`, {
        method: "POST",
        headers: buildSupabaseHeaders(secretKey),
        body: JSON.stringify(rpcBody),
      });
      if (!res.ok) {
        const body = await res.text().catch(() => "");
        throw new Error(`Supabase RPC get_leaderboard_wins failed (${res.status}): ${body.slice(0, 300)}`);
      }
      const rows = (await res.json()) as SupabaseWinsRow[];
      const ranked: LeaderboardWinsEntry[] = rows.map((row, i) => ({
        rank: i + 1,
        isMe: Boolean(params.playerKey && row.player_key === params.playerKey),
        nickname: row.nickname,
        wins: row.wins,
        matchesPlayed: row.matches_played,
        winRate: row.matches_played > 0 ? Math.round((row.wins / row.matches_played) * 100) : 0,
        bestScore: row.best_score,
        totalRowsSent: row.total_rows_sent,
        totalLines: row.total_lines,
        lastPlayedAt: row.last_played_at,
      }));
      const myEntry = ranked.find((e) => e.isMe) ?? null;
      return {
        ok: true,
        backend: "supabase",
        tab: params.tab,
        entries: ranked.slice(0, params.limit),
        myEntry,
        totalPlayers: ranked.length,
      };
    }

    const res = await this.getFetch()(`${baseUrl}/rest/v1/rpc/get_leaderboard_scores`, {
      method: "POST",
      headers: buildSupabaseHeaders(secretKey),
      body: JSON.stringify(rpcBody),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new Error(`Supabase RPC get_leaderboard_scores failed (${res.status}): ${body.slice(0, 300)}`);
    }
    const rows = (await res.json()) as SupabaseScoreRow[];
    const ranked: LeaderboardScoreEntry[] = rows.map((row, i) => ({
      rank: i + 1,
      isMe: Boolean(params.playerKey && row.player_key === params.playerKey),
      nickname: row.nickname,
      score: row.score,
      linesCleared: row.lines_cleared,
      rowsSent: row.rows_sent,
      survivalMs: row.survival_ms,
      placement: row.placement,
      won: row.won,
      mapId: row.map_id,
      difficultyId: row.difficulty_id,
      flowMode: row.flow_mode,
      powerUpsEnabled: row.powerups_enabled,
      botCount: row.bot_count,
      playerCount: row.player_count,
      createdAt: row.created_at,
    }));
    const myEntry = ranked.find((e) => e.isMe) ?? null;
    return {
      ok: true,
      backend: "supabase",
      tab: params.tab,
      entries: ranked.slice(0, params.limit),
      myEntry,
      totalPlayers: ranked.length,
    };
  }

  private async queryLocal(params: {
    tab: LeaderboardTab;
    mode: LeaderboardMode;
    mapId: MapId | null;
    difficultyId: DifficultyId | null;
    flowMode: FlowMode | null;
    powerUps: boolean | null;
    limit: number;
    playerKey: string;
  }): Promise<LeaderboardResponse> {
    await this.ensureLocalLoaded();
    const filtered = this.localRuns.filter((r) => {
      if (r.mode !== params.mode) return false;
      if (params.mapId && r.mapId !== params.mapId) return false;
      if (params.difficultyId && r.difficultyId !== params.difficultyId) return false;
      if (params.flowMode && r.flowMode !== params.flowMode) return false;
      if (params.powerUps !== null && r.powerUpsEnabled !== params.powerUps) return false;
      return true;
    });

    if (params.tab === "multiplayer_wins") {
      const agg = new Map<
        string,
        {
          nickname: string;
          wins: number;
          matchesPlayed: number;
          bestScore: number;
          totalRowsSent: number;
          totalLines: number;
          lastPlayedAt: string;
        }
      >();
      for (const r of filtered) {
        const cur = agg.get(r.playerKey);
        if (!cur) {
          agg.set(r.playerKey, {
            nickname: r.nickname,
            wins: r.won ? 1 : 0,
            matchesPlayed: 1,
            bestScore: r.score,
            totalRowsSent: r.rowsSent,
            totalLines: r.linesCleared,
            lastPlayedAt: r.createdAt,
          });
        } else {
          cur.matchesPlayed += 1;
          if (r.won) cur.wins += 1;
          if (r.score > cur.bestScore) cur.bestScore = r.score;
          cur.totalRowsSent += r.rowsSent;
          cur.totalLines += r.linesCleared;
          if (r.createdAt >= cur.lastPlayedAt) {
            cur.lastPlayedAt = r.createdAt;
            cur.nickname = r.nickname;
          }
        }
      }
      const rows = Array.from(agg.entries())
        .filter(([, v]) => v.wins > 0)
        .sort(([, a], [, b]) => {
          if (b.wins !== a.wins) return b.wins - a.wins;
          if (b.bestScore !== a.bestScore) return b.bestScore - a.bestScore;
          if (b.totalRowsSent !== a.totalRowsSent) return b.totalRowsSent - a.totalRowsSent;
          return a.lastPlayedAt.localeCompare(b.lastPlayedAt);
        });
      const ranked: LeaderboardWinsEntry[] = rows.map(([key, v], i) => ({
        rank: i + 1,
        isMe: Boolean(params.playerKey && key === params.playerKey),
        nickname: v.nickname,
        wins: v.wins,
        matchesPlayed: v.matchesPlayed,
        winRate: v.matchesPlayed > 0 ? Math.round((v.wins / v.matchesPlayed) * 100) : 0,
        bestScore: v.bestScore,
        totalRowsSent: v.totalRowsSent,
        totalLines: v.totalLines,
        lastPlayedAt: v.lastPlayedAt,
      }));
      const myEntry = ranked.find((e) => e.isMe) ?? null;
      return {
        ok: true,
        backend: "local",
        tab: params.tab,
        entries: ranked.slice(0, params.limit),
        myEntry,
        totalPlayers: ranked.length,
      };
    }

    const bestByPlayer = new Map<string, StoredRun>();
    const isBetter = (candidate: StoredRun, current: StoredRun): boolean => {
      if (candidate.score !== current.score) return candidate.score > current.score;
      if (candidate.linesCleared !== current.linesCleared) return candidate.linesCleared > current.linesCleared;
      if (candidate.survivalMs !== current.survivalMs) return candidate.survivalMs > current.survivalMs;
      return candidate.createdAt < current.createdAt;
    };
    for (const r of filtered) {
      const prev = bestByPlayer.get(r.playerKey);
      if (!prev || isBetter(r, prev)) {
        bestByPlayer.set(r.playerKey, r);
      }
    }
    const sorted = Array.from(bestByPlayer.values()).sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      if (b.linesCleared !== a.linesCleared) return b.linesCleared - a.linesCleared;
      if (b.survivalMs !== a.survivalMs) return b.survivalMs - a.survivalMs;
      return a.createdAt.localeCompare(b.createdAt);
    });
    const ranked: LeaderboardScoreEntry[] = sorted.map((r, i) => ({
      rank: i + 1,
      isMe: Boolean(params.playerKey && r.playerKey === params.playerKey),
      nickname: r.nickname,
      score: r.score,
      linesCleared: r.linesCleared,
      rowsSent: r.rowsSent,
      survivalMs: r.survivalMs,
      placement: r.placement,
      won: r.won,
      mapId: r.mapId,
      difficultyId: r.difficultyId,
      flowMode: r.flowMode,
      powerUpsEnabled: r.powerUpsEnabled,
      botCount: r.botCount,
      playerCount: r.playerCount,
      createdAt: r.createdAt,
    }));
    const myEntry = ranked.find((e) => e.isMe) ?? null;
    return {
      ok: true,
      backend: "local",
      tab: params.tab,
      entries: ranked.slice(0, params.limit),
      myEntry,
      totalPlayers: ranked.length,
    };
  }

  /** Test helper to reset in-memory state cleanly between cases. */
  clearMemoryForTests(): void {
    this.localRuns = [];
    this.localLoaded = false;
  }
}

export const leaderboardStore = new LeaderboardStore();

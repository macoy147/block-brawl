import { Server, WebSocketTransport } from "colyseus";
import express from "express";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import {
  DIFFICULTY_ORDER,
  FLOW_MODES,
  MAP_ORDER,
  ROOM_NAME,
  type DifficultyId,
  type FlowMode,
  type LeaderboardTab,
  type MapId,
} from "@block-brawl/shared";
import { BrawlRoom, activeRooms } from "./rooms/BrawlRoom.js";
import { getMediaCatalog, resolveMediaDir } from "./mediaCatalog.js";
import { parseCookies, playerProfileStore } from "./profileStore.js";
import { leaderboardStore } from "./leaderboardStore.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function loadOptionalEnvFiles(): void {
  const candidates = [
    path.resolve(process.cwd(), ".env"),
    path.resolve(__dirname, "..", "..", ".env"),
  ];
  const seen = new Set<string>();
  for (const filePath of candidates) {
    if (seen.has(filePath)) continue;
    seen.add(filePath);
    try {
      if (!fs.existsSync(filePath)) continue;
      const content = fs.readFileSync(filePath, "utf8");
      for (const rawLine of content.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || line.startsWith("#")) continue;
        const eq = line.indexOf("=");
        if (eq <= 0) continue;
        const key = line.slice(0, eq).trim();
        if (!key || process.env[key] !== undefined) continue;
        let val = line.slice(eq + 1).trim();
        if (
          (val.startsWith('"') && val.endsWith('"')) ||
          (val.startsWith("'") && val.endsWith("'"))
        ) {
          val = val.slice(1, -1);
        }
        process.env[key] = val;
      }
    } catch {
      // Ignore unreadable optional .env file
    }
  }
}

loadOptionalEnvFiles();

const LEADERBOARD_TABS: readonly LeaderboardTab[] = [
  "multiplayer_wins",
  "multiplayer_score",
  "bots",
  "solo",
];
const PORT = Number(process.env.PORT) || 2567;
const HOST = "0.0.0.0";

function detectLanAddresses(port: number): string[] {
  const candidates: Array<{ url: string; priority: number }> = [];
  const virtualNameRe = /vbox|virtual|vmware|hyper-v|vethernet|wsl|docker|loopback|tunnel|tap|tun/i;
  const nets = os.networkInterfaces();
  for (const [ifaceName, list] of Object.entries(nets)) {
    if (!list) continue;
    for (const net of list) {
      if (net.family === "IPv4" && !net.internal) {
        const isVirtual = virtualNameRe.test(ifaceName) || net.address.startsWith("192.168.56.");
        const isWifiOrEth = /wi-?fi|wlan|ethernet|eth|en\d/i.test(ifaceName);
        const priority = isVirtual ? 3 : isWifiOrEth ? 0 : net.address.startsWith("192.168.") ? 1 : 2;
        candidates.push({ url: `http://${net.address}:${port}`, priority });
      }
    }
  }
  candidates.sort((a, b) => a.priority - b.priority || a.url.localeCompare(b.url));
  return candidates.map((c) => c.url);
}

const clientDistDir = path.resolve(__dirname, "..", "..", "client", "dist");
const hasClientDist = fs.existsSync(path.join(clientDistDir, "index.html"));
const mediaDir = resolveMediaDir();
const hasMediaDir = fs.existsSync(mediaDir);

const server = new Server({
  transport: new WebSocketTransport({
    pingInterval: 8_000,
    pingMaxRetries: 3,
    maxPayload: 64 * 1024,
  }),
  gracefullyShutdown: false,
  greet: false,
  express: (app) => {
    app.use(express.json());

    app.get("/api/health", (_req, res) => {
      res.json({
        ok: true,
        rooms: activeRooms.size,
        database: leaderboardStore.getBackend(),
        timestamp: Date.now(),
      });
    });

    app.get("/api/leaderboards", async (req, res) => {
      try {
        const rawTab = String(req.query.tab || "multiplayer_wins");
        const tab: LeaderboardTab = LEADERBOARD_TABS.includes(rawTab as LeaderboardTab)
          ? (rawTab as LeaderboardTab)
          : "multiplayer_wins";

        const rawMap = String(req.query.mapId || "all");
        const mapId: MapId | "all" =
          rawMap !== "all" && MAP_ORDER.includes(rawMap as MapId) ? (rawMap as MapId) : "all";

        const rawDiff = String(req.query.difficultyId || "all");
        const difficultyId: DifficultyId | "all" =
          rawDiff !== "all" && DIFFICULTY_ORDER.includes(rawDiff as DifficultyId)
            ? (rawDiff as DifficultyId)
            : "all";

        const rawFlow = String(req.query.flowMode || "all");
        const flowMode: FlowMode | "all" =
          rawFlow !== "all" && FLOW_MODES.includes(rawFlow as FlowMode)
            ? (rawFlow as FlowMode)
            : "all";

        const rawPowerUps = String(req.query.powerUps || "all");
        const powerUps: "all" | "on" | "off" =
          rawPowerUps === "on" || rawPowerUps === "off" ? rawPowerUps : "all";

        const rawLimit = Number(req.query.limit);
        const limit = Number.isFinite(rawLimit) ? rawLimit : 50;

        const cookies = parseCookies(req.headers.cookie);
        const playerKey = String(req.query.playerKey || cookies.bb_client_key || "").trim();

        const data = await leaderboardStore.queryLeaderboard({
          tab,
          mapId,
          difficultyId,
          flowMode,
          powerUps,
          limit,
          playerKey,
        });
        res.json(data);
      } catch (err) {
        console.error("[leaderboard] query failed:", err);
        res.status(503).json({
          ok: false,
          error: "Leaderboard temporarily unavailable.",
        });
      }
    });

    app.get("/api/network-info", (_req, res) => {
      res.json({
        port: PORT,
        lanAddresses: detectLanAddresses(PORT),
      });
    });

    app.get("/api/media", (_req, res) => {
      res.json(getMediaCatalog(true));
    });

    app.get("/api/profile", (req, res) => {
      const cookies = parseCookies(req.headers.cookie);
      const clientKey = String(req.query.clientKey || cookies.bb_client_key || "").trim();
      const profile = playerProfileStore.get(clientKey, req.ip);
      if (clientKey) {
        res.setHeader(
          "Set-Cookie",
          `bb_client_key=${encodeURIComponent(clientKey)}; Path=/; Max-Age=2592000; SameSite=Lax`,
        );
      }
      res.json({
        nickname: profile?.nickname ?? "",
        videoId: profile?.videoId ?? "",
        themeId: profile?.themeId ?? "",
      });
    });

    app.post("/api/profile", (req, res) => {
      const cookies = parseCookies(req.headers.cookie);
      const body = (req.body ?? {}) as {
        clientKey?: string;
        nickname?: string;
        videoId?: string;
        themeId?: string;
      };
      const clientKey = String(body.clientKey || cookies.bb_client_key || "").trim();
      const profile = playerProfileStore.save({
        clientKey,
        ip: req.ip,
        nickname: body.nickname,
        videoId: body.videoId,
        themeId: body.themeId,
      });
      if (clientKey) {
        res.setHeader(
          "Set-Cookie",
          `bb_client_key=${encodeURIComponent(clientKey)}; Path=/; Max-Age=2592000; SameSite=Lax`,
        );
      }
      res.json({ ok: true, profile });
    });

    if (hasMediaDir) {
      app.use("/media", express.static(mediaDir));
    }

    if (hasClientDist) {
      app.use(express.static(clientDistDir));
      // Express 5 wildcard syntax for SPA fallback
      app.get("/{*splat}", (req, res, next) => {
        if (
          req.path.startsWith("/api/") ||
          req.path.startsWith("/media/") ||
          req.path.startsWith("/matchmake")
        ) {
          next();
          return;
        }
        res.sendFile(path.join(clientDistDir, "index.html"));
      });
    }
  },
});

server.define(ROOM_NAME, BrawlRoom);

await server.listen(PORT, HOST);

const lanAddresses = detectLanAddresses(PORT);
console.log("");
console.log("  Block Brawl Server is running");
console.log(`  Local:   http://localhost:${PORT}`);
if (lanAddresses.length > 0) {
  for (const url of lanAddresses) {
    console.log(`  LAN:     ${url}`);
  }
} else {
  console.log("  LAN:     (no external IPv4 interface detected)");
}
console.log(`  Client:  ${hasClientDist ? "serving client/dist" : "dev mode (run client on :5173)"}`);
const mediaCatalog = getMediaCatalog(true);
console.log(`  Media:    ${mediaCatalog.audio.length} custom audio, ${mediaCatalog.videos.length} videos`);
console.log(`  Database: ${leaderboardStore.getBackendLabel()}`);
console.log("");

let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`\nReceived ${signal}, notifying ${activeRooms.size} active room(s)...`);

  for (const room of activeRooms) {
    try {
      room.notifyServerClosing("The server restarted or was closed by the host. Create or join a room again.");
    } catch {
      // Ignore already-closing sockets
    }
  }

  // Wait briefly so WebSocket frames flush before teardown
  await new Promise((resolve) => setTimeout(resolve, 180));

  try {
    await server.gracefullyShutdown(false);
  } catch {
    // Ignore errors during shutdown
  }
  process.exit(0);
}

process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));

import { Server, WebSocketTransport } from "colyseus";
import express from "express";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { ROOM_NAME } from "@block-brawl/shared";
import { BrawlRoom, activeRooms } from "./rooms/BrawlRoom.js";
import { getMediaCatalog, resolveMediaDir } from "./mediaCatalog.js";
import { parseCookies, playerProfileStore } from "./profileStore.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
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
    pingInterval: 10_000,
    pingMaxRetries: 6,
    maxPayload: 64 * 1024,
  }),
  gracefullyShutdown: false,
  greet: false,
  express: (app) => {
    app.use(express.json());

    app.get("/api/health", (_req, res) => {
      res.json({ ok: true, rooms: activeRooms.size, timestamp: Date.now() });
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
console.log(`  Media:   ${mediaCatalog.audio.length} custom audio, ${mediaCatalog.videos.length} videos`);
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

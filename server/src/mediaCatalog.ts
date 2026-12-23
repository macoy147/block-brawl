import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { CustomAudioClip, MediaCatalog, VideoClip } from "@block-brawl/shared";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const AUDIO_EXTS = new Set([".mp3", ".wav", ".ogg", ".m4a", ".webm"]);
const VIDEO_EXTS = new Set([".mp4", ".webm"]);
const INVISIBLE_MARKS_RE = /[\u200E\u200F\u202A-\u202E\uFEFF]/g;
const CACHE_TTL_MS = 3_000;

let cachedCatalog: MediaCatalog | null = null;
let cachedAt = 0;

export function resolveMediaDir(): string {
  return path.resolve(__dirname, "..", "media");
}

export function cleanDisplayName(raw: string): string {
  const withoutExt = raw.replace(/\.[^.]+$/, "");
  return withoutExt
    .replace(INVISIBLE_MARKS_RE, "")
    .replace(/\s+/g, " ")
    .trim();
}

function toSlug(raw: string): string {
  const cleaned = cleanDisplayName(raw)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return cleaned || "clip";
}

function encodeMediaUrl(relPath: string): string {
  const parts = relPath.split(/[\\/]/).filter(Boolean).map(encodeURIComponent);
  return `/media/${parts.join("/")}`;
}

export function parseMp4DurationMs(filePath: string): number {
  try {
    const fd = fs.openSync(filePath, "r");
    try {
      const stat = fs.fstatSync(fd);
      const readLen = Math.min(stat.size, 256 * 1024);
      const head = Buffer.alloc(readLen);
      fs.readSync(fd, head, 0, readLen, 0);
      let idx = head.indexOf(Buffer.from("mvhd"));
      let source = head;

      // Some MP4s store moov/mvhd at the end of the file
      if (idx === -1 && stat.size > readLen) {
        const tailLen = Math.min(stat.size, 256 * 1024);
        const tail = Buffer.alloc(tailLen);
        fs.readSync(fd, tail, 0, tailLen, stat.size - tailLen);
        idx = tail.indexOf(Buffer.from("mvhd"));
        source = tail;
      }
      if (idx === -1 || idx + 24 >= source.length) return 7500;

      const version = source[idx + 4];
      let timescale = 0;
      let duration = 0;
      if (version === 0 && idx + 24 <= source.length) {
        timescale = source.readUInt32BE(idx + 16);
        duration = source.readUInt32BE(idx + 20);
      } else if (version === 1 && idx + 36 <= source.length) {
        timescale = source.readUInt32BE(idx + 24);
        duration = Number(source.readBigUInt64BE(idx + 28));
      }
      if (timescale <= 0 || duration <= 0) return 7500;
      const ms = Math.round((duration / timescale) * 1000);
      return Math.max(1500, Math.min(30_000, ms));
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return 7500;
  }
}

export function scanMediaCatalog(mediaDir = resolveMediaDir()): MediaCatalog {
  const audio: CustomAudioClip[] = [];
  const videos: VideoClip[] = [];
  const usedAudioIds = new Set<string>();
  const usedVideoIds = new Set<string>();

  const uniqueId = (prefix: string, name: string, used: Set<string>): string => {
    const base = `${prefix}:${toSlug(name)}`;
    let id = base;
    let n = 2;
    while (used.has(id)) {
      id = `${base}-${n++}`;
    }
    used.add(id);
    return id;
  };

  // AUDIO/
  const audioDir = path.join(mediaDir, "AUDIO");
  if (fs.existsSync(audioDir)) {
    for (const entry of fs.readdirSync(audioDir, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const ext = path.extname(entry.name).toLowerCase();
      if (!AUDIO_EXTS.has(ext)) continue;
      const name = cleanDisplayName(entry.name) || "Custom Sound";
      const id = uniqueId("custom", name, usedAudioIds);
      audio.push({
        id,
        name,
        url: encodeMediaUrl(`AUDIO/${entry.name}`),
        durationMs: 3000,
      });
    }
  }

  // VIDEO/ (supports both flat video files and nested subfolders containing a video file)
  const videoDir = path.join(mediaDir, "VIDEO");
  if (fs.existsSync(videoDir)) {
    for (const entry of fs.readdirSync(videoDir, { withFileTypes: true })) {
      if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if (!VIDEO_EXTS.has(ext)) continue;
        const fullPath = path.join(videoDir, entry.name);
        const name = cleanDisplayName(entry.name) || "Video Clip";
        const id = uniqueId("video", name, usedVideoIds);
        videos.push({
          id,
          name,
          url: encodeMediaUrl(`VIDEO/${entry.name}`),
          durationMs: ext === ".mp4" ? parseMp4DurationMs(fullPath) : 7500,
        });
      } else if (entry.isDirectory()) {
        const subDir = path.join(videoDir, entry.name);
        const files = fs.readdirSync(subDir, { withFileTypes: true });
        const vidFile = files.find(
          (f) => f.isFile() && VIDEO_EXTS.has(path.extname(f.name).toLowerCase()),
        );
        if (!vidFile) continue;
        const ext = path.extname(vidFile.name).toLowerCase();
        const fullPath = path.join(subDir, vidFile.name);
        const name = cleanDisplayName(entry.name) || cleanDisplayName(vidFile.name) || "Video Clip";
        const id = uniqueId("video", name, usedVideoIds);
        videos.push({
          id,
          name,
          url: encodeMediaUrl(`VIDEO/${entry.name}/${vidFile.name}`),
          durationMs: ext === ".mp4" ? parseMp4DurationMs(fullPath) : 7500,
        });
      }
    }
  }

  audio.sort((a, b) => a.name.localeCompare(b.name));
  videos.sort((a, b) => a.name.localeCompare(b.name));
  return { audio, videos };
}

export function getMediaCatalog(forceRefresh = false): MediaCatalog {
  const now = Date.now();
  if (!forceRefresh && cachedCatalog && now - cachedAt < CACHE_TTL_MS) {
    return cachedCatalog;
  }
  cachedCatalog = scanMediaCatalog();
  cachedAt = now;
  return cachedCatalog;
}

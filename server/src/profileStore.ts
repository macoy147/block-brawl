import { sanitizeNickname } from "@block-brawl/shared";

export interface PlayerProfile {
  nickname: string;
  videoId?: string;
  themeId?: string;
  updatedAt: number;
}

export interface SaveProfileInput {
  clientKey?: string;
  ip?: string;
  nickname?: string;
  videoId?: string;
  themeId?: string;
}

const MAX_PROFILES = 500;
const MAX_KEY_LEN = 64;
const MAX_VIDEO_LEN = 80;
const MAX_THEME_LEN = 32;

function normalizeIp(raw: string | undefined): string {
  if (!raw) return "";
  const trimmed = raw.trim();
  if (trimmed.startsWith("::ffff:")) {
    return trimmed.slice(7);
  }
  return trimmed;
}

export function isPrivateOrLoopbackIp(raw: string | undefined): boolean {
  const ip = normalizeIp(raw);
  if (!ip) return false;
  if (ip === "::1" || ip === "localhost") return true;
  if (ip.startsWith("127.")) return true;
  if (ip.startsWith("10.")) return true;
  if (ip.startsWith("192.168.")) return true;
  const m = /^172\.(\d{1,3})\./.exec(ip);
  if (m) {
    const second = Number(m[1]);
    if (second >= 16 && second <= 31) return true;
  }
  return false;
}

export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim();
    const rawVal = part.slice(eq + 1).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(rawVal);
    } catch {
      out[key] = rawVal;
    }
  }
  return out;
}

function setBounded(map: Map<string, PlayerProfile>, key: string, value: PlayerProfile): void {
  if (map.has(key)) {
    map.delete(key);
  } else if (map.size >= MAX_PROFILES) {
    const oldestKey = map.keys().next().value;
    if (oldestKey !== undefined) {
      map.delete(oldestKey);
    }
  }
  map.set(key, value);
}

export class PlayerProfileStore {
  private byKey = new Map<string, PlayerProfile>();
  private byLanIp = new Map<string, PlayerProfile>();

  private normalizeKey(raw: string | undefined): string {
    if (!raw || typeof raw !== "string") return "";
    return raw.trim().slice(0, MAX_KEY_LEN);
  }

  get(clientKey: string | undefined, ip?: string): PlayerProfile | null {
    const key = this.normalizeKey(clientKey);
    if (key) {
      const hit = this.byKey.get(key);
      if (hit) return { ...hit };
    }
    if (ip && isPrivateOrLoopbackIp(ip)) {
      const normIp = normalizeIp(ip);
      const ipHit = this.byLanIp.get(normIp);
      if (ipHit) return { ...ipHit };
    }
    return null;
  }

  save(input: SaveProfileInput): PlayerProfile {
    const key = this.normalizeKey(input.clientKey);
    const normIp = isPrivateOrLoopbackIp(input.ip) ? normalizeIp(input.ip) : "";

    const base: PlayerProfile =
      (key ? this.byKey.get(key) : undefined) ??
      (normIp ? this.byLanIp.get(normIp) : undefined) ?? {
        nickname: "",
        updatedAt: 0,
      };

    const next: PlayerProfile = { ...base, updatedAt: Date.now() };

    if (typeof input.nickname === "string") {
      const trimmed = input.nickname.trim();
      if (trimmed.length > 0) {
        next.nickname = sanitizeNickname(trimmed, "");
      }
    }
    if (typeof input.videoId === "string") {
      const vid = input.videoId.trim().slice(0, MAX_VIDEO_LEN);
      if (vid.length > 0) next.videoId = vid;
    }
    if (typeof input.themeId === "string") {
      const theme = input.themeId.trim().slice(0, MAX_THEME_LEN);
      if (theme.length > 0) next.themeId = theme;
    }

    if (key) {
      setBounded(this.byKey, key, next);
    }
    if (normIp) {
      setBounded(this.byLanIp, normIp, next);
    }
    return { ...next };
  }

  clear(): void {
    this.byKey.clear();
    this.byLanIp.clear();
  }
}

export const playerProfileStore = new PlayerProfileStore();

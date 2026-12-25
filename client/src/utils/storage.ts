import { generateSyncCode, normalizeSyncCode } from "@block-brawl/shared";

export const STORAGE_KEYS = {
  NICKNAME: "bb_nickname",
  CLIENT_KEY: "bb_client_key",
  PLAYER_ID: "bb_player_id",
  ROOM_IDENTITIES: "bb_room_identities",
  RECONNECT_TOKEN: "bb_reconnect_token",
  SB_VOL: "bb_sb_vol",
  SB_MUTE: "bb_sb_mute",
  SFX_VOL: "bb_sfx_vol",
  SFX_MUTE: "bb_sfx_mute",
  SB_LOADOUT: "bb_sb_loadout",
  TOUCH_MODE: "bb_touch_mode",
  VIDEO_PREF: "bb_video_pref",
  VIDEO_VOL: "bb_video_vol",
  VIDEO_MUTE: "bb_video_mute",
  THEME: "bb_theme",
  VOICE_MODE: "bb_voice_mode",
  VOICE_VOL: "bb_voice_vol",
  VOICE_DEAFEN: "bb_voice_deafen",
  KEYBINDINGS: "bb_keybindings",
} as const;

const ROOM_IDENTITY_TTL_MS = 2 * 60 * 60 * 1000;

interface StoredIdentityEntry {
  playerId: string;
  savedAt: number;
}

export function readLocal(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function writeLocal(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // ignore storage errors
  }
}

export function removeLocal(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch {
    // ignore storage errors
  }
}

export function readSession(key: string): string | null {
  try {
    return sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

export function writeSession(key: string, value: string): void {
  try {
    sessionStorage.setItem(key, value);
  } catch {
    // ignore storage errors
  }
}

export function removeSession(key: string): void {
  try {
    sessionStorage.removeItem(key);
  } catch {
    // ignore storage errors
  }
}

function generateId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `p_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
}

export function getClientKey(): string {
  const existing = readLocal(STORAGE_KEYS.CLIENT_KEY);
  const normalized = normalizeSyncCode(existing);
  if (normalized) {
    if (existing !== normalized) {
      writeLocal(STORAGE_KEYS.CLIENT_KEY, normalized);
    }
    return normalized;
  }
  const created = generateSyncCode();
  writeLocal(STORAGE_KEYS.CLIENT_KEY, created);
  return created;
}

export function setClientKey(rawCode: string): string | null {
  const normalized = normalizeSyncCode(rawCode);
  if (!normalized) return null;
  writeLocal(STORAGE_KEYS.CLIENT_KEY, normalized);
  return normalized;
}

export function regenerateClientKey(): string {
  const created = generateSyncCode();
  writeLocal(STORAGE_KEYS.CLIENT_KEY, created);
  return created;
}

/**
 * Stable per-tab identity (sessionStorage) so two tabs on the same browser don't collide.
 */
export function getTabPlayerId(): string {
  const existing = readSession(STORAGE_KEYS.PLAYER_ID);
  if (existing && existing.length > 0) return existing;
  const created = generateId();
  writeSession(STORAGE_KEYS.PLAYER_ID, created);
  return created;
}

function readIdentityMap(): Record<string, StoredIdentityEntry> {
  const raw = readLocal(STORAGE_KEYS.ROOM_IDENTITIES);
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as Record<string, StoredIdentityEntry>;
    const now = Date.now();
    const pruned: Record<string, StoredIdentityEntry> = {};
    for (const [code, entry] of Object.entries(parsed)) {
      if (entry && typeof entry.playerId === "string" && now - Number(entry.savedAt) < ROOM_IDENTITY_TTL_MS) {
        pruned[code] = entry;
      }
    }
    return pruned;
  } catch {
    return {};
  }
}

/**
 * Remember the server-assigned playerId for a specific room inside this tab's sessionStorage,
 * keeping same-browser multi-tab identities distinct even when localStorage is shared.
 */
export function rememberTabRoomPlayerId(roomCode: string, playerId: string): void {
  const key = roomCode.trim().toUpperCase();
  if (!key || !playerId) return;
  writeSession(`bb_room_tab_pid_${key}`, playerId);
}

/**
 * Remember playerId per room code in localStorage so even closing a mobile browser tab
 * and re-entering the room code rebinds the player's saved match state.
 */
export function rememberRoomIdentity(roomCode: string, playerId: string): void {
  const key = roomCode.trim().toUpperCase();
  if (!key || !playerId) return;
  const map = readIdentityMap();
  map[key] = { playerId, savedAt: Date.now() };
  writeLocal(STORAGE_KEYS.ROOM_IDENTITIES, JSON.stringify(map));
  writeSession(STORAGE_KEYS.PLAYER_ID, playerId);
}

export function getPlayerIdForRoom(roomCode: string): string {
  const key = roomCode.trim().toUpperCase();
  if (key) {
    const tabRoomPid = readSession(`bb_room_tab_pid_${key}`);
    if (tabRoomPid) return tabRoomPid;
    const map = readIdentityMap();
    const remembered = map[key]?.playerId;
    if (remembered) return remembered;
  }
  return getTabPlayerId();
}

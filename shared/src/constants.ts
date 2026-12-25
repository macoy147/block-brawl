import type {
  AttackMode,
  DifficultyConfig,
  DifficultyId,
  EmoteDef,
  FlowDirection,
  FlowMode,
  MapConfig,
  MapId,
  PieceType,
  SoundboardClip,
  SoundboardClipId,
} from "./types.js";

export const GAME_TITLE = "Block Brawl";
export const ROOM_NAME = "brawl";
export const MAX_PLAYERS = 8;
export const PLAYER_ID_MAX_LEN = 64;
export const SYNC_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export function normalizeSyncCode(raw: unknown): string {
  if (typeof raw !== "string") return "";
  let cleaned = raw.trim().toUpperCase().replace(/[\s-]+/g, "");
  if (cleaned.length === 10 && cleaned.startsWith("BB")) {
    cleaned = cleaned.slice(2);
  }
  if (cleaned.length !== 8) return "";
  for (let i = 0; i < cleaned.length; i++) {
    if (!SYNC_CODE_ALPHABET.includes(cleaned[i])) return "";
  }
  return `BB-${cleaned.slice(0, 4)}-${cleaned.slice(4, 8)}`;
}

export function isValidSyncCode(raw: unknown): boolean {
  return normalizeSyncCode(raw).length > 0;
}

export function generateSyncCode(randomIndex?: (max: number) => number): string {
  const len = SYNC_CODE_ALPHABET.length; // 32
  let chars = "";
  if (randomIndex) {
    for (let i = 0; i < 8; i++) {
      chars += SYNC_CODE_ALPHABET[randomIndex(len) % len];
    }
  } else if (
    typeof globalThis.crypto !== "undefined" &&
    typeof globalThis.crypto.getRandomValues === "function"
  ) {
    const bytes = new Uint8Array(8);
    globalThis.crypto.getRandomValues(bytes);
    for (let i = 0; i < 8; i++) {
      // 32 divides 256 evenly: zero modulo bias
      chars += SYNC_CODE_ALPHABET[bytes[i] & 31];
    }
  } else {
    for (let i = 0; i < 8; i++) {
      chars += SYNC_CODE_ALPHABET[Math.floor(Math.random() * len)];
    }
  }
  return `BB-${chars.slice(0, 4)}-${chars.slice(4, 8)}`;
}

export function sanitizeNickname(raw: unknown, fallback = "Player"): string {
  const cleaned = String(raw ?? "")
    .trim()
    .replace(/\s+/g, " ")
    .slice(0, 16);
  return cleaned || fallback;
}

export function normalizeRoomCode(raw: unknown): string {
  return String(raw ?? "")
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .slice(0, 6);
}

export function formatOrdinal(place: number): string {
  if (!Number.isInteger(place) || place <= 0) return "-";
  const mod100 = place % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${place}th`;
  switch (place % 10) {
    case 1:
      return `${place}st`;
    case 2:
      return `${place}nd`;
    case 3:
      return `${place}rd`;
    default:
      return `${place}th`;
  }
}

export const HIDDEN_ROWS = 4;
export const LOCK_DELAY_MS = 500;
export const MAX_LOCK_RESETS = 15;
export const VOTING_DURATION_MS = 20_000;
export const COUNTDOWN_DURATION_MS = 3_000;
export const FLOW_PICK_DURATION_MS = 8_000;
export const FLOW_RESUME_COUNTDOWN_MS = 2_000;
export const CHAOS_SHIFT_INTERVAL_MS = 30_000;
export const PLAY_AGAIN_DURATION_MS = 20_000;
export const GARBAGE_WARNING_MS = 2_000;
export const MAX_GARBAGE_RISE_PER_LOCK = 8;
export const SOUNDBOARD_COOLDOWN_MS = 5_000;
export const EMOTE_DURATION_MS = 3_000;
export const RECONNECT_GRACE_MS = 30_000;
export const KICK_CLOSE_CODE = 4001;

export const MAP_ORDER: MapId[] = ["standard", "tall", "wide", "ultra_tall", "ultra_wide"];
export const MAPS: Record<MapId, MapConfig> = {
  standard: {
    id: "standard",
    label: "Standard",
    cols: 10,
    rows: 20,
    description: "Classic-length match (10 × 20)",
    attackMultiplier: 1,
    maxGarbageRisePerLock: 8,
    abilityAmplifier: 1,
  },
  tall: {
    id: "tall",
    label: "Tall",
    cols: 10,
    rows: 32,
    description: "More room before topping out (10 × 32)",
    attackMultiplier: 1,
    maxGarbageRisePerLock: 8,
    abilityAmplifier: 1,
  },
  wide: {
    id: "wide",
    label: "Wide",
    cols: 16,
    rows: 20,
    description: "Wider rows, more room to build (16 × 20)",
    attackMultiplier: 1,
    maxGarbageRisePerLock: 8,
    abilityAmplifier: 1,
  },
  ultra_tall: {
    id: "ultra_tall",
    label: "Ultra Tall",
    cols: 10,
    rows: 44,
    description: "Sky-high marathon · 1.5× attacks & abilities (10 × 44)",
    isUltra: true,
    attackMultiplier: 1.5,
    maxGarbageRisePerLock: 12,
    abilityAmplifier: 1.5,
  },
  ultra_wide: {
    id: "ultra_wide",
    label: "Ultra Wide",
    cols: 22,
    rows: 20,
    description: "Massive arena · 1.5× attacks & abilities (22 × 20)",
    isUltra: true,
    attackMultiplier: 1.5,
    maxGarbageRisePerLock: 12,
    abilityAmplifier: 1.5,
  },
};

export const DIFFICULTY_ORDER: DifficultyId[] = ["easy", "normal", "hard"];
export const DIFFICULTIES: Record<DifficultyId, DifficultyConfig> = {
  easy: {
    id: "easy",
    label: "Easy",
    baseGravityMs: 1150,
    speedUpIntervalSec: 60,
    speedDecayFactor: 0.88,
    minGravityMs: 140,
    nextCount: 5,
  },
  normal: {
    id: "normal",
    label: "Normal",
    baseGravityMs: 900,
    speedUpIntervalSec: 45,
    speedDecayFactor: 0.86,
    minGravityMs: 100,
    nextCount: 3,
  },
  hard: {
    id: "hard",
    label: "Hard",
    baseGravityMs: 600,
    speedUpIntervalSec: 30,
    speedDecayFactor: 0.85,
    minGravityMs: 70,
    nextCount: 1,
  },
};

export const ATTACK_MODES: AttackMode[] = ["everyone", "target"];
export const ATTACK_MODE_LABELS: Record<AttackMode, { label: string; description: string }> = {
  everyone: {
    label: "Everyone",
    description: "Free-for-all: rows go to every opponent still playing",
  },
  target: {
    label: "Target",
    description: "Choose one opponent (Tab or click their board)",
  },
};

export const FLOW_DIRECTIONS: FlowDirection[] = ["down", "up", "right", "left"];
export const FLOW_MODES: FlowMode[] = ["down", "up", "right", "left", "chaos"];

export const FLOW_DIRECTION_INFO: Record<
  FlowDirection,
  { label: string; arrow: string; shortLabel: string; description: string }
> = {
  down: {
    label: "Top → Bottom",
    arrow: "↓",
    shortLabel: "↓ Normal",
    description: "Classic gravity",
  },
  up: {
    label: "Bottom → Top",
    arrow: "↑",
    shortLabel: "↑ Reverse",
    description: "Pieces rise to the ceiling",
  },
  right: {
    label: "Left → Right",
    arrow: "→",
    shortLabel: "→ Right",
    description: "Sideways — clears columns",
  },
  left: {
    label: "Right → Left",
    arrow: "←",
    shortLabel: "← Left",
    description: "Reverse sideways — clears columns",
  },
};

export const FLOW_MODE_LABELS: Record<
  FlowMode,
  { label: string; arrow: string; shortLabel: string; description: string }
> = {
  down: {
    label: "Normal ↓",
    arrow: "↓",
    shortLabel: "↓ Normal",
    description: "Classic top-to-bottom gravity",
  },
  up: {
    label: "Reverse ↑",
    arrow: "↑",
    shortLabel: "↑ Reverse",
    description: "Pieces float bottom-to-top",
  },
  right: {
    label: "Left → Right",
    arrow: "→",
    shortLabel: "→ Right",
    description: "Sideways flow toward right wall",
  },
  left: {
    label: "Right → Left",
    arrow: "←",
    shortLabel: "← Left",
    description: "Sideways flow toward left wall",
  },
  chaos: {
    label: "Chaos ✦",
    arrow: "✦",
    shortLabel: "✦ Chaos",
    description: "Quads or every 30s pause the match to pick the next flow",
  },
};

export const PIECE_TYPES: PieceType[] = ["I", "O", "T", "S", "Z", "J", "L"];

export const PIECE_TO_CELL: Record<PieceType, number> = {
  I: 1,
  O: 2,
  T: 3,
  S: 4,
  Z: 5,
  J: 6,
  L: 7,
};

export const CELL_TO_PIECE: Record<number, PieceType | undefined> = {
  1: "I",
  2: "O",
  3: "T",
  4: "S",
  5: "Z",
  6: "J",
  7: "L",
};

export const GARBAGE_CELL_BASE = 10;

export const PIECE_COLORS: Record<PieceType, string> = {
  I: "#2ec4d6",
  O: "#f2c14e",
  T: "#a855f7",
  S: "#34d399",
  Z: "#f43f5e",
  J: "#3b82f6",
  L: "#fb923c",
};

export const PLAYER_COLORS: string[] = [
  "#e11d48",
  "#2563eb",
  "#16a34a",
  "#d97706",
  "#9333ea",
  "#0891b2",
  "#db2777",
  "#65a30d",
];

export const MAX_SOUNDBOARD_SLOTS = 10;
export const SOUNDBOARD_SLOT_KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "0"] as const;
export const VIDEO_PREF_RANDOM = "random";
export const VIDEO_PREF_NONE = "none";
export const MAX_SHOWCASE_VIDEO_MS = 10_000;

export const SOUNDBOARD_CLIPS: SoundboardClip[] = [
  { id: 1, key: "1", name: "Airhorn", file: "sb-1.wav", durationMs: 1350 },
  { id: 2, key: "2", name: "Sad Horn", file: "sb-2.wav", durationMs: 1750 },
  { id: 3, key: "3", name: "Boing", file: "sb-3.wav", durationMs: 750 },
  { id: 4, key: "4", name: "Rimshot", file: "sb-4.wav", durationMs: 1050 },
  { id: 5, key: "5", name: "Klaxon", file: "sb-5.wav", durationMs: 1250 },
  { id: 6, key: "6", name: "Oof", file: "sb-6.wav", durationMs: 550 },
  { id: 7, key: "7", name: "Taunt", file: "sb-7.wav", durationMs: 1450 },
  { id: 8, key: "8", name: "Laser", file: "sb-8.wav", durationMs: 850 },
  { id: 9, key: "9", name: "Quack", file: "sb-9.wav", durationMs: 650 },
  { id: 10, key: "0", name: "Bell Ding", file: "sb-10.wav", durationMs: 950 },
  { id: 11, key: "", name: "Vine Boom", file: "sb-11.wav", durationMs: 1150 },
  { id: 12, key: "", name: "Whistle", file: "sb-12.wav", durationMs: 1050 },
  { id: 13, key: "", name: "Power Up", file: "sb-13.wav", durationMs: 950 },
  { id: 14, key: "", name: "Scratch", file: "sb-14.wav", durationMs: 700 },
  { id: 15, key: "", name: "Buzzer", file: "sb-15.wav", durationMs: 900 },
  { id: 16, key: "", name: "Clap", file: "sb-16.wav", durationMs: 1150 },
  { id: 17, key: "", name: "Cricket", file: "sb-17.wav", durationMs: 1250 },
  { id: 18, key: "", name: "Gong", file: "sb-18.wav", durationMs: 1750 },
];

export const DEFAULT_SOUNDBOARD_IDS: number[] = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];

export const SOUNDBOARD_PRESETS: Array<{ id: string; label: string; ids: number[] }> = [
  { id: "classic", label: "Classic", ids: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] },
  { id: "comedy", label: "Comedy", ids: [2, 3, 4, 6, 7, 9, 11, 14, 15, 17] },
  { id: "arcade", label: "Arcade", ids: [1, 5, 8, 10, 12, 13, 14, 15, 16, 18] },
  { id: "drama", label: "Drama", ids: [1, 2, 5, 6, 11, 12, 15, 16, 17, 18] },
];

const VALID_SOUNDBOARD_ID_SET = new Set(SOUNDBOARD_CLIPS.map((c) => c.id));

export function sanitizeSoundboardLoadout(
  ids: unknown,
  validCustomIds?: ReadonlySet<string>,
): SoundboardClipId[] {
  if (!Array.isArray(ids)) {
    return [...DEFAULT_SOUNDBOARD_IDS];
  }
  const out: SoundboardClipId[] = [];
  const seen = new Set<string>();
  for (const raw of ids) {
    if (typeof raw === "string" && raw.startsWith("custom:")) {
      if (validCustomIds && !validCustomIds.has(raw)) continue;
      if (seen.has(raw)) continue;
      seen.add(raw);
      out.push(raw);
    } else {
      const id = Number(raw);
      if (!Number.isInteger(id) || !VALID_SOUNDBOARD_ID_SET.has(id)) {
        continue;
      }
      const key = `num:${id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(id);
    }
    if (out.length >= MAX_SOUNDBOARD_SLOTS) break;
  }
  return out;
}

export const EMOTES: EmoteDef[] = [
  { id: 1, key: "1", label: "GG" },
  { id: 2, key: "2", label: "NICE!" },
  { id: 3, key: "3", label: "NOOO" },
  { id: 4, key: "4", label: "CLUTCH" },
  { id: 5, key: "5", label: "OOPS" },
  { id: 6, key: "6", label: "WHOA" },
  { id: 7, key: "7", label: "RIP" },
  { id: 8, key: "8", label: "HYPE" },
  { id: 9, key: "9", label: "EZ?" },
];

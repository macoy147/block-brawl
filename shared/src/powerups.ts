import { MAPS } from "./constants.js";
import type { MapId } from "./types.js";

export type PowerUpId =
  | "slowmo"
  | "surge"
  | "shield"
  | "mirror"
  | "fog"
  | "hold_lock"
  | "sweep"
  | "swap";

export type PowerUpIconId =
  | "ico-pu-slowmo"
  | "ico-pu-surge"
  | "ico-pu-shield"
  | "ico-pu-mirror"
  | "ico-pu-fog"
  | "ico-pu-hold_lock"
  | "ico-pu-sweep"
  | "ico-pu-swap";

export type PowerUpTarget = "self" | "opponent";
export type PowerUpCategory = "defense" | "sabotage" | "wildcard";

export interface PowerUpDef {
  id: PowerUpId;
  code: number; // 1..8 stored in BoardEngine.itemGrid
  name: string;
  shortLabel: string;
  iconId: PowerUpIconId;
  target: PowerUpTarget;
  category: PowerUpCategory;
  durationMs: number; // 0 = instant
  weight: number;
  color: string;
  description: string;
}

export const POWERUP_ORDER: readonly PowerUpId[] = [
  "slowmo",
  "surge",
  "shield",
  "mirror",
  "fog",
  "hold_lock",
  "sweep",
  "swap",
] as const;

export const POWERUPS: Record<PowerUpId, PowerUpDef> = {
  slowmo: {
    id: "slowmo",
    code: 1,
    name: "Slow-Mo",
    shortLabel: "SLOW",
    iconId: "ico-pu-slowmo",
    target: "self",
    category: "defense",
    durationMs: 6_000,
    weight: 14,
    color: "#38bdf8",
    description: "Halves your gravity speed for 6s (0.35x for 9s on Ultra)",
  },
  surge: {
    id: "surge",
    code: 2,
    name: "Speed Surge",
    shortLabel: "SURGE",
    iconId: "ico-pu-surge",
    target: "opponent",
    category: "sabotage",
    durationMs: 6_000,
    weight: 14,
    color: "#f59e0b",
    description: "2.5x gravity speed on an opponent for 6s (3.5x for 9s on Ultra)",
  },
  shield: {
    id: "shield",
    code: 3,
    name: "Attack Shield",
    shortLabel: "SHIELD",
    iconId: "ico-pu-shield",
    target: "self",
    category: "defense",
    durationMs: 10_000,
    weight: 14,
    color: "#22c55e",
    description: "Blocks next attack or sabotage (2 charges for 15s on Ultra)",
  },
  mirror: {
    id: "mirror",
    code: 4,
    name: "Mirror Controls",
    shortLabel: "MIRROR",
    iconId: "ico-pu-mirror",
    target: "opponent",
    category: "sabotage",
    durationMs: 5_000,
    weight: 13,
    color: "#ec4899",
    description: "Reverses an opponent's lateral controls for 5s (7.5s on Ultra)",
  },
  fog: {
    id: "fog",
    code: 5,
    name: "Blindfold",
    shortLabel: "FOG",
    iconId: "ico-pu-fog",
    target: "opponent",
    category: "sabotage",
    durationMs: 6_000,
    weight: 13,
    color: "#a855f7",
    description: "Hides Next & ghost and veils bottom rows (6-8 rows on Ultra)",
  },
  hold_lock: {
    id: "hold_lock",
    code: 6,
    name: "Hold Lock",
    shortLabel: "NO HOLD",
    iconId: "ico-pu-hold_lock",
    target: "opponent",
    category: "sabotage",
    durationMs: 8_000,
    weight: 13,
    color: "#f97316",
    description: "Locks an opponent's Hold slot for 8s (12s on Ultra)",
  },
  sweep: {
    id: "sweep",
    code: 7,
    name: "Bottom Sweep",
    shortLabel: "SWEEP",
    iconId: "ico-pu-sweep",
    target: "self",
    category: "defense",
    durationMs: 0,
    weight: 14,
    color: "#14b8a6",
    description: "Clears your bottom 3 locked rows (5 rows on Ultra, 0 attack)",
  },
  swap: {
    id: "swap",
    code: 8,
    name: "Board Swap",
    shortLabel: "SWAP",
    iconId: "ico-pu-swap",
    target: "opponent",
    category: "wildcard",
    durationMs: 0,
    weight: 5,
    color: "#ef4444",
    description: "Swaps boards after 1.5s warning (top 4-6 rows cleared)",
  },
};

export const POWERUP_TO_CODE: Record<PowerUpId, number> = {
  slowmo: 1,
  surge: 2,
  shield: 3,
  mirror: 4,
  fog: 5,
  hold_lock: 6,
  sweep: 7,
  swap: 8,
};

export const CODE_TO_POWERUP: Record<number, PowerUpId> = {
  1: "slowmo",
  2: "surge",
  3: "shield",
  4: "mirror",
  5: "fog",
  6: "hold_lock",
  7: "sweep",
  8: "swap",
};

export const ITEM_SPAWN_INTERVAL_MS = 14_000;
export const ITEM_SPAWN_PIECE_INTERVAL = 5;
export const MAX_BOARD_ITEM_BLOCKS = 2;
export const PENDING_POWERUP_OFFER_MS = 5_000;
export const DEBUFF_IMMUNITY_MS = 4_000;
export const SHIELD_CLUTCH_GRACE_MS = 250;
export const OVERFLOW_SABOTAGE_ROWS = 2;
export const SWEEP_ROWS_COUNT = 3;
export const SWAP_TELEGRAPH_MS = 1_500;
export const SWAP_SAFETY_CLEAR_ROWS = 4;
export const SWAP_OFFER_ACCEPT_SCORE = 100;
export const SWAP_OFFER_KEEP_SCORE = 200;

export const SLOWMO_GRAVITY_MULTIPLIER = 0.5;
export const SURGE_GRAVITY_MULTIPLIER = 2.5;
export const ULTRA_SLOWMO_GRAVITY_MULTIPLIER = 0.35;
export const ULTRA_SURGE_GRAVITY_MULTIPLIER = 3.5;

export interface AmplifiedPowerUpParams {
  isUltra: boolean;
  durationMultiplier: number;
  slowmoGravityMultiplier: number;
  surgeGravityMultiplier: number;
  shieldCharges: number;
  fogVeilRows: number;
  sweepRows: number;
  overflowRows: number;
  swapSafetyClearRows: number;
  itemSpawnIntervalMs: number;
  itemSpawnPieceInterval: number;
  maxBoardItemBlocks: number;
}

export function getAmplifiedPowerUpParams(mapId: MapId): AmplifiedPowerUpParams {
  const cfg = MAPS[mapId] ?? MAPS.standard;
  if (!cfg.isUltra) {
    return {
      isUltra: false,
      durationMultiplier: 1,
      slowmoGravityMultiplier: SLOWMO_GRAVITY_MULTIPLIER,
      surgeGravityMultiplier: SURGE_GRAVITY_MULTIPLIER,
      shieldCharges: 1,
      fogVeilRows: 4,
      sweepRows: SWEEP_ROWS_COUNT,
      overflowRows: OVERFLOW_SABOTAGE_ROWS,
      swapSafetyClearRows: SWAP_SAFETY_CLEAR_ROWS,
      itemSpawnIntervalMs: ITEM_SPAWN_INTERVAL_MS,
      itemSpawnPieceInterval: ITEM_SPAWN_PIECE_INTERVAL,
      maxBoardItemBlocks: MAX_BOARD_ITEM_BLOCKS,
    };
  }
  return {
    isUltra: true,
    durationMultiplier: 1.5,
    slowmoGravityMultiplier: ULTRA_SLOWMO_GRAVITY_MULTIPLIER,
    surgeGravityMultiplier: ULTRA_SURGE_GRAVITY_MULTIPLIER,
    shieldCharges: 2,
    fogVeilRows: mapId === "ultra_tall" ? 8 : 6,
    sweepRows: 5,
    overflowRows: 4,
    swapSafetyClearRows: mapId === "ultra_tall" ? 6 : 4,
    itemSpawnIntervalMs: 10_000,
    itemSpawnPieceInterval: 4,
    maxBoardItemBlocks: 3,
  };
}

export interface ActiveEffectRef {
  id: string;
  expiresAt: number;
  charges?: number;
}

export interface EffectModifiers {
  gravityMultiplier: number;
  mirrorLateral: boolean;
  hidePreview: boolean;
  fogVeilRows: number;
  lockHold: boolean;
  hasShield: boolean;
  shieldCharges: number;
  hasActiveSabotage: boolean;
}

export function isPowerUpId(value: unknown): value is PowerUpId {
  return typeof value === "string" && value in POWERUPS;
}

export function isSabotagePowerUp(id: PowerUpId): boolean {
  return POWERUPS[id].category === "sabotage";
}

export function pickWeightedPowerUp(
  rng: () => number,
  pool?: readonly PowerUpId[],
): PowerUpId {
  const candidates = pool && pool.length > 0 ? pool : POWERUP_ORDER;
  let totalWeight = 0;
  for (const id of candidates) {
    totalWeight += POWERUPS[id].weight;
  }
  if (totalWeight <= 0) return candidates[0];
  let roll = rng() * totalWeight;
  for (const id of candidates) {
    roll -= POWERUPS[id].weight;
    if (roll < 0) return id;
  }
  return candidates[candidates.length - 1];
}

export function resolveEffectModifiers(
  effects: Iterable<ActiveEffectRef>,
  nowMs: number,
  mapId: MapId = "standard",
): EffectModifiers {
  const amp = getAmplifiedPowerUpParams(mapId);
  let hasSlowmo = false;
  let hasSurge = false;
  let mirrorLateral = false;
  let hidePreview = false;
  let lockHold = false;
  let shieldCharges = 0;
  let hasActiveSabotage = false;

  for (const eff of effects) {
    if (eff.expiresAt <= nowMs) continue;
    switch (eff.id) {
      case "slowmo":
        hasSlowmo = true;
        break;
      case "surge":
        hasSurge = true;
        hasActiveSabotage = true;
        break;
      case "shield": {
        const c = typeof eff.charges === "number" ? eff.charges : 1;
        if (c > 0) shieldCharges += c;
        break;
      }
      case "mirror":
        mirrorLateral = true;
        hasActiveSabotage = true;
        break;
      case "fog":
        hidePreview = true;
        hasActiveSabotage = true;
        break;
      case "hold_lock":
        lockHold = true;
        hasActiveSabotage = true;
        break;
      default:
        break;
    }
  }

  let gravityMultiplier = 1;
  if (hasSlowmo && !hasSurge) {
    gravityMultiplier = amp.slowmoGravityMultiplier;
  } else if (hasSurge && !hasSlowmo) {
    gravityMultiplier = amp.surgeGravityMultiplier;
  }

  return {
    gravityMultiplier,
    mirrorLateral,
    hidePreview,
    fogVeilRows: hidePreview ? amp.fogVeilRows : 0,
    lockHold,
    hasShield: shieldCharges > 0,
    shieldCharges,
    hasActiveSabotage,
  };
}

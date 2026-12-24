import type { PowerUpId } from "./powerups.js";

export type MapId = "standard" | "tall" | "wide" | "ultra_tall" | "ultra_wide";
export type DifficultyId = "easy" | "normal" | "hard";
export type AttackMode = "everyone" | "target";
export type FlowDirection = "down" | "up" | "right" | "left";
export type FlowMode = FlowDirection | "chaos";
export type RoomPhase = "lobby" | "voting" | "countdown" | "playing" | "flow_pick" | "results";
export type PieceType = "I" | "O" | "T" | "S" | "Z" | "J" | "L";
export type RotationState = 0 | 1 | 2 | 3;

export interface MapConfig {
  id: MapId;
  label: string;
  cols: number;
  rows: number;
  description: string;
  isUltra?: boolean;
  attackMultiplier: number;
  maxGarbageRisePerLock: number;
  abilityAmplifier: number;
}

export interface DifficultyConfig {
  id: DifficultyId;
  label: string;
  baseGravityMs: number;
  speedUpIntervalSec: number;
  speedDecayFactor: number;
  minGravityMs: number;
  nextCount: number;
}

export interface SoundboardClip {
  id: number;
  key: string;
  name: string;
  file: string;
  durationMs: number;
}

export type SoundboardClipId = number | string;

export interface CustomAudioClip {
  id: string;
  name: string;
  url: string;
  durationMs: number;
}

export interface VideoClip {
  id: string;
  name: string;
  url: string;
  durationMs: number;
}

export interface MediaCatalog {
  audio: CustomAudioClip[];
  videos: VideoClip[];
}

export interface EmoteDef {
  id: number;
  key: string;
  label: string;
}

export type ClearKind =
  | "none"
  | "single"
  | "double"
  | "triple"
  | "quad"
  | "tspin-zero"
  | "tspin-single"
  | "tspin-double"
  | "tspin-triple"
  | "tspin-mini-zero"
  | "tspin-mini-single"
  | "tspin-mini-double";

export interface PendingGarbageEntry {
  id: string;
  rows: number;
  gapCols: number[];
  senderId: string;
  senderName: string;
  senderColorIndex: number;
  createdAt: number;
  readyAt: number;
}

export interface ActivePiece {
  type: PieceType;
  x: number;
  y: number;
  rot: RotationState;
  lastActionWasRotation: boolean;
  lastKickIndex: number;
  lowestY: number;
  lockTimerMs: number;
  lockResets: number;
  softDropCells: number;
}

export interface LockResult {
  linesCleared: number;
  clearedRows: number[];
  clearKind: ClearKind;
  isB2B: boolean;
  comboCount: number;
  isPerfectClear: boolean;
  rawAttack: number;
  cancelled: number;
  netAttack: number;
  risenRows: number;
  alive: boolean;
  scoreDelta: number;
  overflowed: boolean;
  collectedItems: PowerUpId[];
}

export interface BoardSnapshot {
  mapId: MapId;
  difficultyId: DifficultyId;
  seed: number;
  grid: number[];
  itemGrid: number[];
  rowSenders: string[];
  boardEpoch: number;
  pieceIndex: number;
  active: ActivePiece | null;
  hold: PieceType | null;
  canHold: boolean;
  alive: boolean;
  b2bActive: boolean;
  comboCount: number;
  score: number;
  linesCleared: number;
  rowsSent: number;
  quads: number;
  tSpins: number;
  elapsedMatchMs: number;
  pendingGarbage: PendingGarbageEntry[];
}

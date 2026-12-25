import type { PowerUpId } from "./powerups.js";
import type {
  AttackMode,
  BoardSnapshot,
  ClearKind,
  DifficultyId,
  FlowDirection,
  FlowMode,
  MapId,
  PendingGarbageEntry,
  PieceType,
  RotationState,
  SoundboardClipId,
} from "./types.js";

export interface ReadyMessage {
  ready: boolean;
}

export interface VoteMessage {
  mapId?: MapId;
  difficultyId?: DifficultyId;
  attackMode?: AttackMode;
  flowMode?: FlowMode;
  powerUps?: "on" | "off";
  botCount?: number;
}

export interface FlowPickMessage {
  direction: FlowDirection;
}

export interface PiecePoseMessage {
  type: PieceType;
  x: number;
  y: number;
  rot: RotationState;
}

export interface PieceLockMessage {
  pieceIndex: number;
  usedHold: boolean;
  type: PieceType;
  x: number;
  y: number;
  rot: RotationState;
  lastActionWasRotation: boolean;
  lastKickIndex: number;
  hardDropDist: number;
  softDropCells: number;
  boardEpoch?: number;
}

export interface UsePowerUpMessage {
  targetId?: string;
}

export interface ReplacePowerUpMessage {
  accept: boolean;
}

export interface ItemSpawnMessage {
  cellX: number;
  cellY: number; // totalRows coordinate (includes HIDDEN_ROWS)
  powerUpId: PowerUpId;
  boardEpoch: number;
}

export interface PowerUpEventMessage {
  kind:
    | "collected"
    | "offer"
    | "replaced"
    | "kept"
    | "used"
    | "blocked"
    | "cancelled"
    | "overflow"
    | "swap_telegraph"
    | "swap_done"
    | "swap_refunded";
  powerUpId: PowerUpId;
  actorId: string;
  actorName: string;
  actorColorIndex: number;
  targetId?: string;
  targetName?: string;
  targetColorIndex?: number;
  note?: string;
  amplified?: boolean;
  sweepRows?: number;
}

export interface SetTargetMessage {
  targetId: string;
}

export interface SoundboardMessage {
  clipId: SoundboardClipId;
}

export interface SetVideoMessage {
  videoId: string;
}

export interface SetProfileKeyMessage {
  profileKey: string;
}

export interface KickPlayerMessage {
  targetSessionId: string;
}

export interface KickedMessage {
  reason: string;
  kickedBy: string;
}

export interface PlayerKickedMessage {
  sessionId: string;
  name: string;
  kickedBy: string;
}

export interface EmoteMessage {
  emoteId: number;
}

export type PlayAgainVote = "same" | "revote" | "yes" | "no";

export interface PlayAgainMessage {
  vote: PlayAgainVote;
}

export type VoiceSignalKind = "offer" | "answer" | "ice";

export interface VoiceIceCandidatePayload {
  candidate: string;
  sdpMid?: string | null;
  sdpMLineIndex?: number | null;
}

export interface VoiceStateMessage {
  joined: boolean;
  muted: boolean;
  speaking: boolean;
}

export interface VoiceSignalMessage {
  toSessionId: string;
  kind: VoiceSignalKind;
  sdp?: string;
  candidate?: VoiceIceCandidatePayload;
}

export interface VoiceSignalRelayMessage {
  fromSessionId: string;
  kind: VoiceSignalKind;
  sdp?: string;
  candidate?: VoiceIceCandidatePayload;
}

// Server -> Client messages

export interface WelcomeMessage {
  sessionId: string;
  serverNow: number;
  roomCode: string;
  playerId?: string;
}

export interface BoardSyncMessage {
  snapshot: BoardSnapshot;
  serverNow: number;
  reason: "start" | "resync" | "reconnect" | "garbage-rise" | "flow-shift";
}

export interface LockAckMessage {
  pieceIndex: number;
  ok: boolean;
  risenRows: number;
  netAttack: number;
  clearKind: ClearKind;
  isB2B: boolean;
  comboCount: number;
  isPerfectClear: boolean;
}

export interface GarbageIncomingMessage {
  entry: PendingGarbageEntry;
  serverNow: number;
}

export interface AttackBannerMessage {
  senderId: string;
  senderName: string;
  senderColorIndex: number;
  rows: number;
  targetId: string; // "" for everyone
  targetName: string; // "everyone" or target name
  clearKind: ClearKind;
  isB2B: boolean;
  isPerfectClear: boolean;
  comboCount: number;
}

export interface SoundboardPlayMessage {
  senderId: string;
  senderName: string;
  senderColorIndex: number;
  clipId: SoundboardClipId;
  clipName: string;
  clipUrl?: string;
  durationMs: number;
  cooldownUntil: number;
}

export interface PlayerEliminatedMessage {
  sessionId: string;
  name: string;
  colorIndex: number;
  placement: number;
  score: number;
  videoId: string;
  videoName: string;
  videoUrl: string;
  videoDurationMs: number;
  isFinalElimination: boolean;
}

export interface PodiumShowcaseEntry {
  sessionId: string;
  name: string;
  colorIndex: number;
  placement: number;
  score: number;
  videoId: string;
  videoName: string;
  videoUrl: string;
  videoDurationMs: number;
}

export interface MatchShowcaseMessage {
  isSolo: boolean;
  winner: PodiumShowcaseEntry | null;
  runnerUp: PodiumShowcaseEntry | null;
  soloPlayer: PodiumShowcaseEntry | null;
}

export interface ServerClosingMessage {
  reason: string;
}

export interface MatchStartMessage {
  mapId: MapId;
  difficultyId: DifficultyId;
  attackMode: AttackMode;
  flowMode: FlowMode;
  activeFlow: FlowDirection;
  seed: number;
  matchStartedAt: number;
  isSolo: boolean;
}

export interface JoinRoomOptions {
  name?: string;
  playerId?: string;
  profileKey?: string;
  solo?: boolean;
  videoId?: string;
}

export interface GarbagePreviewView {
  id: string;
  rows: number;
  senderName: string;
  senderColorIndex: number;
  readyAt: number;
}

export interface PlayerStateView {
  sessionId: string;
  playerId: string;
  name: string;
  colorIndex: number;
  seatIndex: number;
  isHost: boolean;
  isBot?: boolean;
  connected: boolean;
  reconnectDeadline: number;
  ready: boolean;
  voteMap: string;
  voteDifficulty: string;
  voteAttackMode: string;
  voteFlowMode: string;
  voteFlowPick: string;
  playAgainVote: string;
  alive: boolean;
  placement: number;
  score: number;
  linesCleared: number;
  rowsSent: number;
  survivalMs: number;
  targetId: string;
  boardCells: string;
  activeType: string;
  activeX: number;
  activeY: number;
  activeRot: number;
  pendingGarbageCount: number;
  pendingGarbage: Iterable<GarbagePreviewView> & { forEach: (cb: (g: GarbagePreviewView) => void) => void };
  activeEmote: string;
  emoteExpiresAt: number;
  soundCooldownUntil: number;
  videoId: string;
  voiceJoined: boolean;
  voiceMuted: boolean;
  voiceSpeaking: boolean;
  votePowerUps: string;
  heldPowerUp: string;
  pendingPowerUp: string;
  pendingPowerUpExpiresAt: number;
  debuffImmuneUntil: number;
  swapTelegraphEndsAt: number;
  swapTelegraphFrom: string;
  activeEffects: Iterable<ActiveEffectView> & { forEach: (cb: (e: ActiveEffectView) => void) => void };
}

export interface ActiveEffectView {
  id: string;
  expiresAt: number;
  sourceName: string;
  charges?: number;
}

export interface PlayerMapView {
  size: number;
  get(sessionId: string): PlayerStateView | undefined;
  forEach(cb: (player: PlayerStateView, sessionId: string) => void): void;
}

export interface RoomStateView {
  roomCode: string;
  isSoloRoom: boolean;
  botCount?: number;
  phase: string;
  phaseEndsAt: number;
  serverNow: number;
  mapId: string;
  difficultyId: string;
  attackMode: string;
  flowMode: string;
  activeFlow: string;
  powerUpsEnabled: boolean;
  countdownKind: string;
  flowTriggerName: string;
  flowTriggerColorIndex: number;
  flowTriggerReason: string;
  flowShiftCount: number;
  nextFlowShiftAt: number;
  matchSeed: number;
  matchStartedAt: number;
  initialPlayerCount: number;
  winnerId: string;
  winnerName: string;
  hasShowcase: boolean;
  players: PlayerMapView;
}

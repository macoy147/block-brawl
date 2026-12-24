import { schema, t, type SchemaType } from "@colyseus/schema";

export const GarbagePreviewState = schema(
  {
    id: t.string().default(""),
    rows: t.number().default(0),
    senderName: t.string().default(""),
    senderColorIndex: t.number().default(0),
    readyAt: t.number().default(0),
  },
  "GarbagePreviewState",
);

export type GarbagePreviewState = SchemaType<typeof GarbagePreviewState>;

export const ActiveEffectState = schema(
  {
    id: t.string().default(""),
    expiresAt: t.number().default(0),
    sourceName: t.string().default(""),
    charges: t.number().default(1),
  },
  "ActiveEffectState",
);

export type ActiveEffectState = SchemaType<typeof ActiveEffectState>;

export const PlayerState = schema(
  {
    sessionId: t.string().default(""),
    playerId: t.string().default(""),
    name: t.string().default(""),
    colorIndex: t.number().default(0),
    seatIndex: t.number().default(0),
    isHost: t.boolean().default(false),
    isBot: t.boolean().default(false),

    connected: t.boolean().default(true),
    reconnectDeadline: t.number().default(0),

    ready: t.boolean().default(false),

    voteMap: t.string().default(""),
    voteDifficulty: t.string().default(""),
    voteAttackMode: t.string().default(""),
    voteFlowMode: t.string().default(""),
    votePowerUps: t.string().default(""),
    voteFlowPick: t.string().default(""),

    playAgainVote: t.string().default(""),

    alive: t.boolean().default(true),
    placement: t.number().default(0),
    score: t.number().default(0),
    linesCleared: t.number().default(0),
    rowsSent: t.number().default(0),
    survivalMs: t.number().default(0),

    targetId: t.string().default(""),

    boardCells: t.string().default(""),
    activeType: t.string().default(""),
    activeX: t.number().default(0),
    activeY: t.number().default(0),
    activeRot: t.number().default(0),

    pendingGarbageCount: t.number().default(0),
    pendingGarbage: t.array(GarbagePreviewState),

    activeEmote: t.string().default(""),
    emoteExpiresAt: t.number().default(0),

    soundCooldownUntil: t.number().default(0),
    videoId: t.string().default("random"),
    voiceJoined: t.boolean().default(false),
    voiceMuted: t.boolean().default(true),
    voiceSpeaking: t.boolean().default(false),

    heldPowerUp: t.string().default(""),
    pendingPowerUp: t.string().default(""),
    pendingPowerUpExpiresAt: t.number().default(0),
    debuffImmuneUntil: t.number().default(0),
    swapTelegraphEndsAt: t.number().default(0),
    swapTelegraphFrom: t.string().default(""),
    activeEffects: t.array(ActiveEffectState),
  },
  "PlayerState",
);

export type PlayerState = SchemaType<typeof PlayerState>;

export const BrawlRoomState = schema(
  {
    roomCode: t.string().default(""),
    isSoloRoom: t.boolean().default(false),
    botCount: t.number().default(0),
    phase: t.string().default("lobby"),
    phaseEndsAt: t.number().default(0),
    serverNow: t.number().default(0),

    mapId: t.string().default("standard"),
    difficultyId: t.string().default("normal"),
    attackMode: t.string().default("everyone"),
    flowMode: t.string().default("down"),
    activeFlow: t.string().default("down"),
    powerUpsEnabled: t.boolean().default(false),
    countdownKind: t.string().default(""),
    flowTriggerName: t.string().default(""),
    flowTriggerColorIndex: t.number().default(0),
    flowTriggerReason: t.string().default(""),
    flowShiftCount: t.number().default(0),
    nextFlowShiftAt: t.number().default(0),
    matchSeed: t.number().default(0),
    matchStartedAt: t.number().default(0),
    initialPlayerCount: t.number().default(0),

    winnerId: t.string().default(""),
    winnerName: t.string().default(""),
    hasShowcase: t.boolean().default(false),

    players: t.map(PlayerState),
  },
  "BrawlRoomState",
);

export type BrawlRoomState = SchemaType<typeof BrawlRoomState>;

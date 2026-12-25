import { Room, type Client } from "colyseus";
import { randomInt, randomUUID } from "node:crypto";
import {
  ATTACK_MODES,
  BoardEngine,
  CHAOS_SHIFT_INTERVAL_MS,
  COUNTDOWN_DURATION_MS,
  DEBUFF_IMMUNITY_MS,
  DIFFICULTY_ORDER,
  EMOTES,
  EMOTE_DURATION_MS,
  FLOW_DIRECTIONS,
  FLOW_MODES,
  FLOW_PICK_DURATION_MS,
  FLOW_RESUME_COUNTDOWN_MS,
  GARBAGE_WARNING_MS,
  ITEM_SPAWN_INTERVAL_MS,
  ITEM_SPAWN_PIECE_INTERVAL,
  KICK_CLOSE_CODE,
  MAPS,
  MAP_ORDER,
  MAX_PLAYERS,
  MAX_SHOWCASE_VIDEO_MS,
  PENDING_POWERUP_OFFER_MS,
  PLAYER_ID_MAX_LEN,
  PLAY_AGAIN_DURATION_MS,
  POWERUPS,
  POWERUP_TO_CODE,
  RECONNECT_GRACE_MS,
  SHIELD_CLUTCH_GRACE_MS,
  SOUNDBOARD_CLIPS,
  SOUNDBOARD_COOLDOWN_MS,
  SWAP_OFFER_ACCEPT_SCORE,
  SWAP_OFFER_KEEP_SCORE,
  SWAP_TELEGRAPH_MS,
  VIDEO_PREF_NONE,
  VIDEO_PREF_RANDOM,
  VOTING_DURATION_MS,
  getAllowedNextFlows,
  getAmplifiedPowerUpParams,
  isPowerUpId,
  isSabotagePowerUp,
  pickWeightedPowerUp,
  resolveEffectModifiers,
  sanitizeNickname,
  type AttackBannerMessage,
  type AttackMode,
  type BoardSyncMessage,
  type DifficultyId,
  type EmoteMessage,
  type FlowDirection,
  type FlowMode,
  type FlowPickMessage,
  type GarbageIncomingMessage,
  type ItemSpawnMessage,
  type JoinRoomOptions,
  type KickPlayerMessage,
  type KickedMessage,
  type LeaderboardMode,
  type LeaderboardRunInput,
  type LockAckMessage,
  type MapId,
  type MatchShowcaseMessage,
  type MatchStartMessage,
  type PendingGarbageEntry,
  type PieceLockMessage,
  type PiecePoseMessage,
  type PlayAgainMessage,
  type PlayerEliminatedMessage,
  type PlayerKickedMessage,
  type PodiumShowcaseEntry,
  type PowerUpEventMessage,
  type PowerUpId,
  type ReadyMessage,
  type ReplacePowerUpMessage,
  type SetProfileKeyMessage,
  type SetTargetMessage,
  type SetVideoMessage,
  type SoundboardMessage,
  type SoundboardPlayMessage,
  type UsePowerUpMessage,
  type VideoClip,
  type VoiceSignalMessage,
  type VoiceSignalRelayMessage,
  type VoiceStateMessage,
  type VoteMessage,
  type WelcomeMessage,
} from "@block-brawl/shared";
import {
  ActiveEffectState,
  BrawlRoomState,
  GarbagePreviewState,
  PlayerState,
} from "../schema/BrawlRoomState.js";
import { getMediaCatalog } from "../mediaCatalog.js";
import { BotController } from "../bot/BotController.js";
import { leaderboardStore } from "../leaderboardStore.js";

const BOT_NAMES = [
  "Bot Nova",
  "Bot Pixel",
  "Bot Blitz",
  "Bot Echo",
  "Bot Volt",
  "Bot Apex",
  "Bot Flux",
] as const;

const ROOM_CODES_CHANNEL = "$brawl_room_codes";
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export interface BrawlRoomCreateOptions {
  /** Dedicated single-player practice room (skips Lobby, goes straight to Voting) */
  solo?: boolean;
  /** Optional overrides used only by automated tests */
  _timings?: {
    votingMs?: number;
    countdownMs?: number;
    flowPickMs?: number;
    flowResumeCountdownMs?: number;
    chaosShiftIntervalMs?: number;
    allFlowPickedDelayMs?: number;
    playAgainMs?: number;
    reconnectGraceMs?: number;
    soundboardCooldownMs?: number;
    emoteDurationMs?: number;
    allVotedDelayMs?: number;
    itemSpawnIntervalMs?: number;
    itemSpawnPieceInterval?: number;
    pendingOfferMs?: number;
    debuffImmunityMs?: number;
    shieldClutchGraceMs?: number;
    swapTelegraphMs?: number;
    effectDurations?: Partial<Record<PowerUpId, number>>;
  };
  /** Optional deterministic match seed used only by automated tests */
  _seed?: number;
  /** Optional forced power-up pool used only by automated tests */
  _forcedPowerUpPool?: PowerUpId[];
}

interface RoomTimings {
  votingMs: number;
  countdownMs: number;
  flowPickMs: number;
  flowResumeCountdownMs: number;
  chaosShiftIntervalMs: number;
  allFlowPickedDelayMs: number;
  playAgainMs: number;
  reconnectGraceMs: number;
  soundboardCooldownMs: number;
  emoteDurationMs: number;
  allVotedDelayMs: number;
  itemSpawnIntervalMs: number;
  itemSpawnPieceInterval: number;
  pendingOfferMs: number;
  debuffImmunityMs: number;
  shieldClutchGraceMs: number;
  swapTelegraphMs: number;
  effectDurations?: Partial<Record<PowerUpId, number>>;
}

interface PendingSwapEntry {
  id: string;
  casterId: string;
  targetId: string;
  execAt: number;
}

export const activeRooms = new Set<BrawlRoom>();

export class BrawlRoom extends Room<{ state: BrawlRoomState }> {
  override maxClients = MAX_PLAYERS;
  override autoDispose = true;

  private engines = new Map<string, BoardEngine>();
  private lastGarbageSigs = new Map<string, string>();
  private matchVideos = new Map<string, VideoClip | null>();
  private profileKeys = new Map<string, string>();
  private kickedPlayerIds = new Set<string>();
  private kickedProfileKeys = new Set<string>();
  private kickedSessionIds = new Set<string>();
  private pendingKickTimers = new Set<ReturnType<typeof setTimeout>>();
  private lastPlayerVotes = new Map<
    string,
    {
      mapId?: MapId;
      difficultyId?: DifficultyId;
      attackMode?: AttackMode;
      flowMode?: FlowMode;
      powerUps?: "on" | "off";
      botCount?: number;
    }
  >();
  private botControllers = new Map<string, BotController>();
  private itemSpawnTrackers = new Map<string, { lastSpawnAt: number; piecesSinceSpawn: number }>();
  private pendingSwaps = new Map<string, PendingSwapEntry>();
  private swapSeq = 0;
  private forcedPowerUpPool: PowerUpId[] | null = null;
  private confirmedVoteThisRound = new Set<string>();
  private phaseTimer: ReturnType<typeof setTimeout> | null = null;
  private forfeitTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private garbageSeq = 0;
  private nextSeatIndex = 0;
  private isSoloRoom = false;
  private hasCustomPlayAgainTiming = false;
  private hasCustomItemSpawnInterval = false;
  private hasCustomItemSpawnPieceInterval = false;
  private timings: RoomTimings = {
    votingMs: VOTING_DURATION_MS,
    countdownMs: COUNTDOWN_DURATION_MS,
    flowPickMs: FLOW_PICK_DURATION_MS,
    flowResumeCountdownMs: FLOW_RESUME_COUNTDOWN_MS,
    chaosShiftIntervalMs: CHAOS_SHIFT_INTERVAL_MS,
    allFlowPickedDelayMs: 450,
    playAgainMs: PLAY_AGAIN_DURATION_MS,
    reconnectGraceMs: RECONNECT_GRACE_MS,
    soundboardCooldownMs: SOUNDBOARD_COOLDOWN_MS,
    emoteDurationMs: EMOTE_DURATION_MS,
    allVotedDelayMs: 1200,
    itemSpawnIntervalMs: ITEM_SPAWN_INTERVAL_MS,
    itemSpawnPieceInterval: ITEM_SPAWN_PIECE_INTERVAL,
    pendingOfferMs: PENDING_POWERUP_OFFER_MS,
    debuffImmunityMs: DEBUFF_IMMUNITY_MS,
    shieldClutchGraceMs: SHIELD_CLUTCH_GRACE_MS,
    swapTelegraphMs: SWAP_TELEGRAPH_MS,
  };
  private votingShortened = false;
  private flowPickShortened = false;
  private flowPauseStartedAt = 0;
  private fixedTestSeed: number | null = null;
  private currentMatchId = "";

  private generateCode(): string {
    let code = "";
    for (let i = 0; i < 4; i++) {
      code += CODE_ALPHABET[randomInt(0, CODE_ALPHABET.length)];
    }
    return code;
  }

  private async allocateRoomCode(): Promise<string> {
    const existing = await this.presence.smembers(ROOM_CODES_CHANNEL);
    let code = "";
    let attempts = 0;
    do {
      code = this.generateCode();
      attempts += 1;
    } while (existing.includes(code) && attempts < 200);
    await this.presence.sadd(ROOM_CODES_CHANNEL, code);
    return code;
  }

  override async onCreate(options: BrawlRoomCreateOptions = {}): Promise<void> {
    if (options._timings) {
      this.timings = { ...this.timings, ...options._timings };
      if (options._timings.playAgainMs !== undefined) {
        this.hasCustomPlayAgainTiming = true;
      }
      if (options._timings.itemSpawnIntervalMs !== undefined) {
        this.hasCustomItemSpawnInterval = true;
      }
      if (options._timings.itemSpawnPieceInterval !== undefined) {
        this.hasCustomItemSpawnPieceInterval = true;
      }
    }
    if (typeof options._seed === "number") {
      this.fixedTestSeed = options._seed >>> 0;
    }
    if (Array.isArray(options._forcedPowerUpPool) && options._forcedPowerUpPool.length > 0) {
      this.forcedPowerUpPool = options._forcedPowerUpPool.filter((id) => isPowerUpId(id));
    }
    if (options.solo) {
      this.isSoloRoom = true;
      this.maxClients = 1;
    }

    const code = await this.allocateRoomCode();
    this.roomId = code;

    const state = new BrawlRoomState();
    state.roomCode = code;
    state.isSoloRoom = this.isSoloRoom;
    state.phase = "lobby";
    state.serverNow = Date.now();
    this.state = state;

    activeRooms.add(this);
    this.registerMessages();
    this.setTimestep((dtMs) => this.onSimulationTick(dtMs), 50);
  }

  private registerMessages(): void {
    this.onMessage<ReadyMessage>("ready", (client, msg) => {
      if (this.kickedSessionIds.has(client.sessionId)) return;
      const player = this.state.players.get(client.sessionId);
      if (!player || this.state.phase !== "lobby") return;
      player.ready = Boolean(msg?.ready);
      this.checkAllReady();
    });

    this.onMessage<VoteMessage>("vote", (client, msg) => {
      if (this.kickedSessionIds.has(client.sessionId)) return;
      const player = this.state.players.get(client.sessionId);
      if (!player || this.state.phase !== "voting") return;
      const saved = { ...(this.lastPlayerVotes.get(player.playerId) ?? {}) };
      if (msg.mapId && MAP_ORDER.includes(msg.mapId)) {
        player.voteMap = msg.mapId;
        saved.mapId = msg.mapId;
      }
      if (msg.difficultyId && DIFFICULTY_ORDER.includes(msg.difficultyId)) {
        player.voteDifficulty = msg.difficultyId;
        saved.difficultyId = msg.difficultyId;
      }
      if (msg.attackMode && ATTACK_MODES.includes(msg.attackMode)) {
        player.voteAttackMode = msg.attackMode;
        saved.attackMode = msg.attackMode;
      }
      if (msg.flowMode && FLOW_MODES.includes(msg.flowMode)) {
        player.voteFlowMode = msg.flowMode;
        saved.flowMode = msg.flowMode;
      }
      if (this.isSoloRoom && typeof msg.botCount === "number" && Number.isFinite(msg.botCount)) {
        const clamped = Math.max(0, Math.min(MAX_PLAYERS - 1, Math.trunc(msg.botCount)));
        this.state.botCount = clamped;
        saved.botCount = clamped;
        if (clamped === 0) {
          player.votePowerUps = "";
          saved.powerUps = undefined;
        }
      }
      if ((!this.isSoloRoom || this.state.botCount > 0) && (msg.powerUps === "on" || msg.powerUps === "off")) {
        player.votePowerUps = msg.powerUps;
        saved.powerUps = msg.powerUps;
      }
      this.lastPlayerVotes.set(player.playerId, saved);
      this.confirmedVoteThisRound.add(client.sessionId);
      this.checkAllVoted();
    });

    this.onMessage<FlowPickMessage>("flow_pick", (client, msg) => {
      if (this.state.phase !== "flow_pick") return;
      const player = this.state.players.get(client.sessionId);
      if (!player || !player.alive || !player.connected) return;
      const dir = msg?.direction;
      if (!dir || !FLOW_DIRECTIONS.includes(dir) || dir === this.state.activeFlow) return;
      player.voteFlowPick = dir;
      this.checkAllFlowPicked();
    });

    this.onMessage("start_solo_now", () => {
      if (this.state.phase !== "voting") return;
      let connectedHumans = 0;
      this.state.players.forEach((p) => {
        if (p.connected && !p.isBot) connectedHumans += 1;
      });
      if (connectedHumans === 1) {
        this.finishVoting();
      }
    });

    this.onMessage<PiecePoseMessage>("piece_pose", (client, msg) => {
      if (this.state.phase !== "playing") return;
      const player = this.state.players.get(client.sessionId);
      if (!player || !player.alive) return;
      if (!msg || typeof msg.type !== "string") return;
      const nextX = Math.trunc(msg.x);
      const nextY = Math.trunc(msg.y);
      const nextRot = ((msg.rot | 0) % 4 + 4) % 4;
      if (
        player.activeType === msg.type &&
        player.activeX === nextX &&
        player.activeY === nextY &&
        player.activeRot === nextRot
      ) {
        return;
      }
      player.activeType = msg.type;
      player.activeX = nextX;
      player.activeY = nextY;
      player.activeRot = nextRot;
    });

    this.onMessage<PieceLockMessage>("piece_lock", (client, msg) => {
      if (this.state.phase !== "playing") return;
      const player = this.state.players.get(client.sessionId);
      const engine = this.engines.get(client.sessionId);
      if (!player || !engine || !player.alive || !msg) return;

      const now = Date.now();
      const isSolo = this.state.initialPlayerCount <= 1;
      engine.elapsedMatchMs = Math.max(0, now - this.state.matchStartedAt);
      this.pruneExpiredEffects(player, now);
      const mods = resolveEffectModifiers(player.activeEffects, now, this.state.mapId as MapId);

      const applied = engine.applyAuthoritativeLock(msg, now, isSolo, {
        holdLocked: mods.lockHold,
      });
      if (!applied.ok || !applied.result) {
        this.sendBoardSync(client, engine, "resync", now);
        return;
      }

      const result = applied.result;
      this.syncPlayerFromEngine(player, engine);

      const ack: LockAckMessage = {
        pieceIndex: msg.pieceIndex,
        ok: true,
        risenRows: result.risenRows,
        netAttack: result.netAttack,
        clearKind: result.clearKind,
        isB2B: result.isB2B,
        comboCount: result.comboCount,
        isPerfectClear: result.isPerfectClear,
      };
      client.send("lock_ack", ack);

      if (result.risenRows > 0) {
        this.sendBoardSync(client, engine, "garbage-rise", now);
      }

      if (!isSolo && this.state.powerUpsEnabled && result.alive) {
        this.handleCollectedItems(player, result.collectedItems, now);
        this.onPieceLockedItemSpawn(player, engine, now);
      }

      if (!isSolo && result.netAttack > 0) {
        this.routeAttack(player, result.netAttack, result.clearKind, result.isB2B, result.isPerfectClear, result.comboCount, now);
      }

      if (!result.alive) {
        this.handleElimination(client.sessionId, now);
      }

      if (
        this.state.phase === "playing" &&
        this.state.flowMode === "chaos" &&
        (result.clearKind === "quad" || result.linesCleared >= 4)
      ) {
        this.startFlowPick(player, "quad", now);
      }
    });

    this.onMessage<SetTargetMessage>("set_target", (client, msg) => {
      if (this.state.phase !== "playing" || this.state.attackMode !== "target") return;
      const player = this.state.players.get(client.sessionId);
      if (!player || !player.alive || !msg?.targetId) return;
      if (msg.targetId === client.sessionId) return;
      const target = this.state.players.get(msg.targetId);
      if (!target || !target.alive) return;
      player.targetId = target.sessionId;
    });

    this.onMessage<UsePowerUpMessage>("use_powerup", (client, msg) => {
      this.handleUsePowerUp(client.sessionId, msg?.targetId, Date.now());
    });

    this.onMessage<ReplacePowerUpMessage>("replace_powerup", (client, msg) => {
      this.handleReplacePowerUp(client.sessionId, Boolean(msg?.accept), Date.now());
    });

    this.onMessage<SoundboardMessage>("soundboard", (client, msg) => {
      if (this.state.phase !== "playing") return;
      const player = this.state.players.get(client.sessionId);
      if (!player || !player.alive) return; // Eliminated players cannot use soundboard
      const rawId = msg?.clipId;
      let resolvedId: number | string = "";
      let clipName = "";
      let clipUrl: string | undefined;
      let durationMs = 3000;

      if (typeof rawId === "string" && rawId.startsWith("custom:")) {
        const custom = getMediaCatalog().audio.find((c) => c.id === rawId);
        if (!custom) return;
        resolvedId = custom.id;
        clipName = custom.name;
        clipUrl = custom.url;
        durationMs = custom.durationMs;
      } else {
        const clipId = Number(rawId);
        const clip = SOUNDBOARD_CLIPS.find((c) => c.id === clipId);
        if (!clip) return;
        resolvedId = clip.id;
        clipName = clip.name;
        durationMs = clip.durationMs;
      }

      const now = Date.now();
      if (now < player.soundCooldownUntil) return;

      const cooldownUntil = now + this.timings.soundboardCooldownMs;
      player.soundCooldownUntil = cooldownUntil;

      const payload: SoundboardPlayMessage = {
        senderId: player.sessionId,
        senderName: player.name,
        senderColorIndex: player.colorIndex,
        clipId: resolvedId,
        clipName,
        clipUrl,
        durationMs,
        cooldownUntil,
      };
      this.broadcast("soundboard_play", payload);
    });

    this.onMessage<SetVideoMessage>("set_video", (client, msg) => {
      const player = this.state.players.get(client.sessionId);
      if (!player) return;
      player.videoId = this.sanitizeVideoPref(msg?.videoId);
      if (
        this.state.phase === "countdown" ||
        this.state.phase === "playing" ||
        this.state.phase === "flow_pick"
      ) {
        this.matchVideos.set(
          player.sessionId,
          this.resolveSinglePlayerVideo(player.sessionId, player.videoId),
        );
      }
    });

    this.onMessage<SetProfileKeyMessage>("set_profile_key", (client, msg) => {
      const player = this.state.players.get(client.sessionId);
      if (!player) return;
      const key = this.sanitizeProfileKey(msg?.profileKey);
      if (key) {
        this.profileKeys.set(player.playerId, key);
      }
    });

    this.onMessage<EmoteMessage>("emote", (client, msg) => {
      if (this.state.phase !== "playing") return;
      const player = this.state.players.get(client.sessionId);
      if (!player || player.alive) return; // Only eliminated players can send emotes
      const emoteId = Number(msg?.emoteId);
      const emote = EMOTES.find((e) => e.id === emoteId);
      if (!emote) return;

      const now = Date.now();
      if (now < player.emoteExpiresAt && player.activeEmote !== "😭") return; // Cannot overwrite active 3s manual emote

      player.activeEmote = emote.label;
      player.emoteExpiresAt = now + this.timings.emoteDurationMs;
    });

    this.onMessage<PlayAgainMessage>("play_again", (client, msg) => {
      if (this.kickedSessionIds.has(client.sessionId)) return;
      if (this.state.phase !== "results") return;
      const player = this.state.players.get(client.sessionId);
      if (!player) return;
      if (msg?.vote === "no") {
        player.playAgainVote = "no";
        if (this.isSoloRoom) {
          void this.disconnect(1000);
          return;
        }
        this.returnToLobby();
        return;
      }
      if (msg?.vote === "same" || msg?.vote === "revote" || msg?.vote === "yes") {
        player.playAgainVote = msg.vote;
        this.checkPlayAgainConsensus();
      }
    });

    this.onMessage<VoiceStateMessage>("voice_state", (client, msg) => {
      if (this.isSoloRoom || this.kickedSessionIds.has(client.sessionId)) return;
      const player = this.state.players.get(client.sessionId);
      if (!player) return;
      const joined = Boolean(msg?.joined);
      const muted = joined ? Boolean(msg?.muted) : true;
      const speaking = joined && !muted && Boolean(msg?.speaking);
      player.voiceJoined = joined;
      player.voiceMuted = muted;
      player.voiceSpeaking = speaking;
    });

    this.onMessage<VoiceSignalMessage>("voice_signal", (client, msg) => {
      if (this.isSoloRoom || this.kickedSessionIds.has(client.sessionId) || !msg || typeof msg !== "object") return;
      const toSessionId = typeof msg.toSessionId === "string" ? msg.toSessionId : "";
      if (!toSessionId || toSessionId === client.sessionId) return;
      if (!this.state.players.has(toSessionId)) return;
      const kind = msg.kind;
      if (kind !== "offer" && kind !== "answer" && kind !== "ice") return;

      if (kind === "offer" || kind === "answer") {
        if (typeof msg.sdp !== "string" || msg.sdp.length === 0 || msg.sdp.length > 32_768) {
          return;
        }
      } else if (
        !msg.candidate ||
        typeof msg.candidate.candidate !== "string" ||
        msg.candidate.candidate.length > 2_048
      ) {
        return;
      }

      const targetClient = this.clients.find((c) => c.sessionId === toSessionId);
      if (!targetClient) return;

      const relay: VoiceSignalRelayMessage = {
        fromSessionId: client.sessionId,
        kind,
        sdp: kind === "ice" ? undefined : msg.sdp,
        candidate: kind === "ice" ? msg.candidate : undefined,
      };
      targetClient.send("voice_signal", relay);
    });

    this.onMessage<KickPlayerMessage>("kick_player", (client, msg) => {
      if (this.isSoloRoom || this.kickedSessionIds.has(client.sessionId)) return;
      if (
        this.state.phase !== "lobby" &&
        this.state.phase !== "voting" &&
        this.state.phase !== "results"
      ) {
        return;
      }

      const host = this.state.players.get(client.sessionId);
      if (!host || !host.isHost || !host.connected) return;

      const targetSessionId =
        typeof msg?.targetSessionId === "string" ? msg.targetSessionId.trim() : "";
      if (!targetSessionId || targetSessionId === client.sessionId) return;

      const target = this.state.players.get(targetSessionId);
      if (!target || target.isBot) return;
      if (this.state.phase === "results" && !target.connected) return;

      this.kickedSessionIds.add(targetSessionId);
      if (target.playerId) {
        this.kickedPlayerIds.add(target.playerId);
      }

      const targetProfileKey = this.profileKeys.get(target.playerId) || "";
      if (targetProfileKey) {
        let sharedWithOtherConnected = false;
        this.state.players.forEach((p, sid) => {
          if (sid !== targetSessionId && p.connected && this.profileKeys.get(p.playerId) === targetProfileKey) {
            sharedWithOtherConnected = true;
          }
        });
        if (!sharedWithOtherConnected) {
          this.kickedProfileKeys.add(targetProfileKey);
        }
      }

      this.cancelForfeitTimer(target.playerId);
      this.confirmedVoteThisRound.delete(targetSessionId);

      const targetName = target.name;
      if (this.state.phase === "lobby" || this.state.phase === "voting") {
        this.profileKeys.delete(target.playerId);
        this.state.players.delete(targetSessionId);
        this.engines.delete(targetSessionId);
        this.lastGarbageSigs.delete(targetSessionId);
        this.matchVideos.delete(targetSessionId);
      } else {
        target.connected = false;
        target.voiceJoined = false;
        target.voiceMuted = true;
        target.voiceSpeaking = false;
        target.reconnectDeadline = 0;
        target.playAgainVote = "";
      }

      const targetClient = this.clients.find((c) => c.sessionId === targetSessionId);
      const kickedMsg: KickedMessage = {
        reason: `You were kicked from the room by ${host.name}.`,
        kickedBy: host.name,
      };
      const noticeMsg: PlayerKickedMessage = {
        sessionId: targetSessionId,
        name: targetName,
        kickedBy: host.name,
      };

      if (targetClient) {
        targetClient.send("kicked", kickedMsg);
        this.broadcast("player_kicked", noticeMsg, { except: targetClient });
        const kickTimer = setTimeout(() => {
          this.pendingKickTimers.delete(kickTimer);
          try {
            targetClient.leave(KICK_CLOSE_CODE);
          } catch {
            this.kickedSessionIds.delete(targetSessionId);
          }
        }, 40);
        this.pendingKickTimers.add(kickTimer);
      } else {
        this.kickedSessionIds.delete(targetSessionId);
        this.broadcast("player_kicked", noticeMsg);
      }

      if (this.state.phase === "lobby") {
        this.checkAllReady();
      } else if (this.state.phase === "voting") {
        this.checkAllVoted();
      } else if (this.state.phase === "results") {
        this.checkPlayAgainConsensus();
      }
    });
  }

  override onAuth(_client: Client, options: JoinRoomOptions = {}): { returning: boolean; oldSessionId?: string } {
    const reqPlayerId = this.normalizePlayerId(options?.playerId);
    const reqProfileKey = this.sanitizeProfileKey(options?.profileKey);
    if (
      (reqPlayerId && this.kickedPlayerIds.has(reqPlayerId)) ||
      (reqProfileKey && this.kickedProfileKeys.has(reqProfileKey))
    ) {
      throw new Error("You were kicked from this room.");
    }

    if (this.isSoloRoom && this.state.players.size >= 1) {
      throw new Error("This is a solo practice room.");
    }

    if (this.state.phase === "lobby") {
      if (this.state.players.size >= MAX_PLAYERS) {
        throw new Error("Room is full.");
      }
      return { returning: false };
    }

    const playerId = this.normalizePlayerId(options?.playerId);
    if (playerId) {
      const existing = this.findParticipantByPlayerId(playerId);
      if (existing && !existing.connected) {
        return { returning: true, oldSessionId: existing.sessionId };
      }
    }

    throw new Error("Match already in progress.");
  }

  override onJoin(
    client: Client,
    options: JoinRoomOptions = {},
    auth?: { returning?: boolean; oldSessionId?: string },
  ): void {
    const requestedPlayerId = this.normalizePlayerId(options?.playerId);

    // Returning participant path (re-enters with exact saved state, including if already eliminated)
    if (this.state.phase !== "lobby") {
      const existing =
        (auth?.oldSessionId ? this.state.players.get(auth.oldSessionId) : undefined) ??
        (requestedPlayerId ? this.findParticipantByPlayerId(requestedPlayerId) : undefined);

      if (!existing || existing.connected) {
        throw new Error("Match already in progress.");
      }

      this.cancelForfeitTimer(existing.playerId);
      const returningProfileKey = this.sanitizeProfileKey(options?.profileKey);
      if (returningProfileKey) {
        this.profileKeys.set(existing.playerId, returningProfileKey);
      }
      const rebound = this.rebindParticipantSession(
        existing.sessionId,
        client.sessionId,
        options?.name ? sanitizeNickname(options.name, existing.name) : undefined,
      );

      this.sendWelcome(client);

      if (this.state.phase === "playing" || this.state.phase === "countdown" || this.state.phase === "flow_pick") {
        const startMsg: MatchStartMessage = {
          mapId: this.state.mapId as MapId,
          difficultyId: this.state.difficultyId as DifficultyId,
          attackMode: this.state.attackMode as AttackMode,
          flowMode: this.state.flowMode as FlowMode,
          activeFlow: this.state.activeFlow as FlowDirection,
          seed: this.state.matchSeed,
          matchStartedAt: this.state.matchStartedAt,
          isSolo: this.state.initialPlayerCount <= 1,
        };
        client.send("match_start", startMsg);

        const engine = this.engines.get(client.sessionId);
        if (engine) {
          this.sendBoardSync(client, engine, "reconnect", Date.now());
        }
      }

      if (rebound && this.state.phase === "playing" && rebound.alive && this.state.attackMode === "target") {
        const target = this.state.players.get(rebound.targetId);
        if (!target || !target.alive || target.sessionId === rebound.sessionId) {
          this.assignNextTarget(rebound);
        }
      }

      if (this.getConnectedPlayers().length === 1) {
        this.reassignHost();
      }
      return;
    }

    if (this.isSoloRoom && this.state.players.size >= 1) {
      throw new Error("This is a solo practice room.");
    }
    if (this.state.players.size >= MAX_PLAYERS) {
      throw new Error("Room is full.");
    }

    const usedColors = new Set<number>();
    let hasHost = false;
    this.state.players.forEach((p) => {
      usedColors.add(p.colorIndex);
      if (p.isHost && p.connected) hasHost = true;
    });

    let colorIndex = 0;
    while (usedColors.has(colorIndex) && colorIndex < MAX_PLAYERS) {
      colorIndex += 1;
    }

    const sanitizedName = sanitizeNickname(options?.name, `Player ${this.state.players.size + 1}`);

    // Prevent two active lobby tabs sharing storage from colliding on playerId
    let assignedPlayerId = requestedPlayerId || client.sessionId;
    const colliding = this.findParticipantByPlayerId(assignedPlayerId);
    if (colliding && colliding.connected) {
      assignedPlayerId = client.sessionId;
    }

    const player = new PlayerState();
    player.sessionId = client.sessionId;
    player.playerId = assignedPlayerId;
    const newProfileKey = this.sanitizeProfileKey(options?.profileKey);
    if (newProfileKey) {
      this.profileKeys.set(assignedPlayerId, newProfileKey);
    }
    player.name = sanitizedName;
    player.colorIndex = colorIndex % MAX_PLAYERS;
    player.seatIndex = this.nextSeatIndex++;
    player.isHost = !hasHost;
    player.connected = true;
    player.ready = false;
    player.alive = true;
    player.videoId = this.sanitizeVideoPref(options?.videoId);

    this.state.players.set(client.sessionId, player);
    this.sendWelcome(client);

    if (this.isSoloRoom) {
      player.ready = true;
      this.startVoting();
    }
  }

  override async onDrop(client: Client): Promise<void> {
    if (this.kickedSessionIds.has(client.sessionId)) return;
    const player = this.state.players.get(client.sessionId);
    if (!player) return;

    player.connected = false;
    player.voiceSpeaking = false;
    const graceSec = Math.max(0.05, this.timings.reconnectGraceMs / 1000);
    player.reconnectDeadline = Date.now() + this.timings.reconnectGraceMs;

    try {
      await this.allowReconnection(client, graceSec);
    } catch {
      // Timed out or rejected — onLeave will run next
    }
  }

  override onReconnect(client: Client): void {
    const player = this.state.players.get(client.sessionId);
    if (!player) return;

    this.cancelForfeitTimer(player.playerId);
    player.connected = true;
    player.reconnectDeadline = 0;
    this.sendWelcome(client);

    if (this.state.phase === "playing" || this.state.phase === "countdown" || this.state.phase === "flow_pick") {
      const startMsg: MatchStartMessage = {
        mapId: this.state.mapId as MapId,
        difficultyId: this.state.difficultyId as DifficultyId,
        attackMode: this.state.attackMode as AttackMode,
        flowMode: this.state.flowMode as FlowMode,
        activeFlow: this.state.activeFlow as FlowDirection,
        seed: this.state.matchSeed,
        matchStartedAt: this.state.matchStartedAt,
        isSolo: this.state.initialPlayerCount <= 1,
      };
      client.send("match_start", startMsg);

      const engine = this.engines.get(client.sessionId);
      if (engine) {
        this.sendBoardSync(client, engine, "reconnect", Date.now());
      }
    }
  }

  override onLeave(client: Client): void {
    if (this.kickedSessionIds.has(client.sessionId)) {
      this.kickedSessionIds.delete(client.sessionId);
      return;
    }
    const player = this.state.players.get(client.sessionId);
    if (!player) return;

    const wasHost = player.isHost;
    const now = Date.now();

    if (this.state.phase === "playing") {
      player.connected = false;
      player.voiceJoined = false;
      player.voiceMuted = true;
      player.voiceSpeaking = false;
      if (player.alive) {
        // If reconnect grace from an unexpected drop already expired, eliminate immediately;
        // otherwise keep their board saved/running and start a forfeit timer so remaining players proceed unaffected.
        if (player.reconnectDeadline > 0 && now >= player.reconnectDeadline) {
          player.reconnectDeadline = 0;
          this.cancelForfeitTimer(player.playerId);
          this.handleElimination(client.sessionId, now);
        } else {
          player.reconnectDeadline = now + this.timings.reconnectGraceMs;
          this.scheduleForfeitIfAlive(player.playerId);
        }
      } else {
        player.reconnectDeadline = 0;
        this.cancelForfeitTimer(player.playerId);
      }
      if (wasHost) this.reassignHost(client.sessionId);
      return;
    }

    if (this.state.phase === "countdown" || this.state.phase === "flow_pick") {
      player.connected = false;
      player.voiceJoined = false;
      player.voiceMuted = true;
      player.voiceSpeaking = false;
      // Forfeit grace begins fresh once play starts/resumes (or stays 0 if already eliminated)
      player.reconnectDeadline = 0;
      if (wasHost) this.reassignHost(client.sessionId);
      if (this.state.phase === "flow_pick") {
        this.checkAllFlowPicked();
      }
      return;
    }

    if (this.state.phase === "results") {
      player.connected = false;
      player.voiceJoined = false;
      player.voiceMuted = true;
      player.voiceSpeaking = false;
      player.reconnectDeadline = 0;
      if (wasHost) this.reassignHost(client.sessionId);
      this.checkPlayAgainConsensus();
      return;
    }

    // In lobby/voting remove cleanly
    this.cancelForfeitTimer(player.playerId);
    this.profileKeys.delete(player.playerId);
    this.state.players.delete(client.sessionId);
    this.engines.delete(client.sessionId);
    this.lastGarbageSigs.delete(client.sessionId);
    if (wasHost) this.reassignHost();

    if (this.state.phase === "lobby") {
      this.checkAllReady();
    } else if (this.state.phase === "voting") {
      this.checkAllVoted();
    }
  }

  override async onDispose(): Promise<void> {
    this.clearPhaseTimer();
    this.clearAllForfeitTimers();
    for (const timer of this.pendingKickTimers) {
      clearTimeout(timer);
    }
    this.pendingKickTimers.clear();
    this.kickedPlayerIds.clear();
    this.kickedProfileKeys.clear();
    this.kickedSessionIds.clear();
    this.botControllers.clear();
    this.lastGarbageSigs.clear();
    this.profileKeys.clear();
    activeRooms.delete(this);
    await this.presence.srem(ROOM_CODES_CHANNEL, this.roomId);
  }

  notifyServerClosing(reason = "The host closed the server. The match has ended."): void {
    this.broadcast("server_closing", { reason });
  }

  private normalizePlayerId(raw: unknown): string {
    if (typeof raw !== "string") return "";
    return raw.trim().slice(0, PLAYER_ID_MAX_LEN);
  }

  private sanitizeProfileKey(raw: unknown): string {
    if (typeof raw !== "string") return "";
    return raw.trim().slice(0, PLAYER_ID_MAX_LEN);
  }

  private sendWelcome(client: Client): void {
    const player = this.state.players.get(client.sessionId);
    const welcome: WelcomeMessage = {
      sessionId: client.sessionId,
      serverNow: Date.now(),
      roomCode: this.state.roomCode,
      playerId: player?.playerId,
    };
    client.send("welcome", welcome);
  }

  private findParticipantByPlayerId(playerId: string): PlayerState | null {
    if (!playerId) return null;
    let found: PlayerState | null = null;
    this.state.players.forEach((p) => {
      if (!found && p.playerId === playerId) found = p;
    });
    return found;
  }

  private getConnectedPlayers(): PlayerState[] {
    const list: PlayerState[] = [];
    this.state.players.forEach((p) => {
      if (p.connected) list.push(p);
    });
    return list;
  }

  private getAlivePlayers(): PlayerState[] {
    const list: PlayerState[] = [];
    this.state.players.forEach((p) => {
      if (p.alive) list.push(p);
    });
    return list;
  }

  private sanitizeVideoPref(raw: unknown): string {
    if (typeof raw !== "string") return VIDEO_PREF_RANDOM;
    const trimmed = raw.trim();
    if (!trimmed || trimmed === VIDEO_PREF_RANDOM) return VIDEO_PREF_RANDOM;
    if (trimmed === VIDEO_PREF_NONE) return VIDEO_PREF_NONE;
    const found = getMediaCatalog().videos.find((v) => v.id === trimmed);
    return found ? found.id : VIDEO_PREF_RANDOM;
  }

  private resolveSinglePlayerVideo(sessionId: string, pref: string): VideoClip | null {
    const videos = getMediaCatalog().videos;
    if (pref === VIDEO_PREF_NONE) return null;
    if (pref && pref !== VIDEO_PREF_RANDOM) {
      const exact = videos.find((v) => v.id === pref);
      if (exact) return exact;
    }
    if (videos.length === 0) return null;
    const usedIds = new Set<string>();
    for (const [sid, clip] of this.matchVideos.entries()) {
      if (sid !== sessionId && clip) usedIds.add(clip.id);
    }
    const available = videos.filter((v) => !usedIds.has(v.id));
    const pool = available.length > 0 ? available : videos;
    return pool[randomInt(0, pool.length)];
  }

  private resolveMatchVideos(players: PlayerState[]): void {
    this.matchVideos.clear();
    const videos = getMediaCatalog().videos;
    const usedIds = new Set<string>();

    // First assign explicit picks so random picks can avoid duplicates
    for (const p of players) {
      if (p.videoId === VIDEO_PREF_NONE) {
        this.matchVideos.set(p.sessionId, null);
      } else if (p.videoId && p.videoId !== VIDEO_PREF_RANDOM) {
        const clip = videos.find((v) => v.id === p.videoId) ?? null;
        if (clip) {
          this.matchVideos.set(p.sessionId, clip);
          usedIds.add(clip.id);
        }
      }
    }

    // Assign remaining players (random or missing clip fallback)
    for (const p of players) {
      if (this.matchVideos.has(p.sessionId)) continue;
      if (videos.length === 0) {
        this.matchVideos.set(p.sessionId, null);
        continue;
      }
      const available = videos.filter((v) => !usedIds.has(v.id));
      const pool = available.length > 0 ? available : videos;
      const chosen = pool[randomInt(0, pool.length)];
      usedIds.add(chosen.id);
      this.matchVideos.set(p.sessionId, chosen);
    }
  }

  private toShowcaseEntry(player: PlayerState): PodiumShowcaseEntry {
    const clip = this.matchVideos.get(player.sessionId) ?? null;
    return {
      sessionId: player.sessionId,
      name: player.name,
      colorIndex: player.colorIndex,
      placement: player.placement,
      score: player.score,
      videoId: clip?.id ?? "",
      videoName: clip?.name ?? "",
      videoUrl: clip?.url ?? "",
      videoDurationMs: clip?.durationMs ?? 0,
    };
  }

  private clonePlayerState(src: PlayerState, newSessionId: string, overrideName?: string): PlayerState {
    const next = new PlayerState();
    next.sessionId = newSessionId;
    next.playerId = src.playerId;
    next.name = overrideName || src.name;
    next.colorIndex = src.colorIndex;
    next.seatIndex = src.seatIndex;
    next.isHost = src.isHost;
    next.connected = true;
    next.reconnectDeadline = 0;
    next.ready = src.ready;
    next.voteMap = src.voteMap;
    next.voteDifficulty = src.voteDifficulty;
    next.voteAttackMode = src.voteAttackMode;
    next.voteFlowMode = src.voteFlowMode;
    next.voteFlowPick = src.voteFlowPick;
    next.playAgainVote = src.playAgainVote;
    next.alive = src.alive;
    next.placement = src.placement;
    next.score = src.score;
    next.linesCleared = src.linesCleared;
    next.rowsSent = src.rowsSent;
    next.survivalMs = src.survivalMs;
    next.targetId = src.targetId;
    next.boardCells = src.boardCells;
    next.activeType = src.activeType;
    next.activeX = src.activeX;
    next.activeY = src.activeY;
    next.activeRot = src.activeRot;
    next.pendingGarbageCount = src.pendingGarbageCount;
    src.pendingGarbage.forEach((g) => {
      const gp = new GarbagePreviewState();
      gp.id = g.id;
      gp.rows = g.rows;
      gp.senderName = g.senderName;
      gp.senderColorIndex = g.senderColorIndex;
      gp.readyAt = g.readyAt;
      next.pendingGarbage.push(gp);
    });
    next.activeEmote = src.activeEmote;
    next.emoteExpiresAt = src.emoteExpiresAt;
    next.soundCooldownUntil = src.soundCooldownUntil;
    next.videoId = src.videoId;
    // Force clean WebRTC peer re-negotiation under the new sessionId
    next.voiceJoined = false;
    next.voiceMuted = true;
    next.voiceSpeaking = false;
    next.votePowerUps = src.votePowerUps;
    next.heldPowerUp = src.heldPowerUp;
    next.pendingPowerUp = src.pendingPowerUp;
    next.pendingPowerUpExpiresAt = src.pendingPowerUpExpiresAt;
    next.debuffImmuneUntil = src.debuffImmuneUntil;
    next.swapTelegraphEndsAt = src.swapTelegraphEndsAt;
    next.swapTelegraphFrom = src.swapTelegraphFrom;
    src.activeEffects.forEach((e) => {
      const ae = new ActiveEffectState();
      ae.id = e.id;
      ae.expiresAt = e.expiresAt;
      ae.sourceName = e.sourceName;
      ae.charges = typeof e.charges === "number" ? e.charges : 1;
      next.activeEffects.push(ae);
    });
    return next;
  }

  private rebindParticipantSession(
    oldSessionId: string,
    newSessionId: string,
    overrideName?: string,
  ): PlayerState | null {
    const oldPlayer = this.state.players.get(oldSessionId);
    if (!oldPlayer) return null;

    if (oldSessionId === newSessionId) {
      oldPlayer.connected = true;
      oldPlayer.reconnectDeadline = 0;
      if (overrideName) oldPlayer.name = overrideName;
      return oldPlayer;
    }

    const fresh = this.clonePlayerState(oldPlayer, newSessionId, overrideName);
    this.state.players.delete(oldSessionId);
    this.state.players.set(newSessionId, fresh);

    const engine = this.engines.get(oldSessionId);
    if (engine) {
      this.engines.delete(oldSessionId);
      this.engines.set(newSessionId, engine);
    }
    if (this.lastGarbageSigs.has(oldSessionId)) {
      const sig = this.lastGarbageSigs.get(oldSessionId)!;
      this.lastGarbageSigs.delete(oldSessionId);
      this.lastGarbageSigs.set(newSessionId, sig);
    }
    if (this.matchVideos.has(oldSessionId)) {
      const clip = this.matchVideos.get(oldSessionId) ?? null;
      this.matchVideos.delete(oldSessionId);
      this.matchVideos.set(newSessionId, clip);
    }
    if (this.confirmedVoteThisRound.has(oldSessionId)) {
      this.confirmedVoteThisRound.delete(oldSessionId);
      this.confirmedVoteThisRound.add(newSessionId);
    }
    if (this.itemSpawnTrackers.has(oldSessionId)) {
      const tracker = this.itemSpawnTrackers.get(oldSessionId)!;
      this.itemSpawnTrackers.delete(oldSessionId);
      this.itemSpawnTrackers.set(newSessionId, tracker);
    }
    for (const swap of this.pendingSwaps.values()) {
      if (swap.casterId === oldSessionId) swap.casterId = newSessionId;
      if (swap.targetId === oldSessionId) swap.targetId = newSessionId;
    }

    this.state.players.forEach((p) => {
      if (p.targetId === oldSessionId) {
        p.targetId = newSessionId;
      }
    });

    if (this.state.winnerId === oldSessionId) {
      this.state.winnerId = newSessionId;
    }

    return fresh;
  }

  private scheduleForfeitIfAlive(playerId: string, overrideDelayMs?: number): void {
    this.cancelForfeitTimer(playerId);
    const delayMs = Math.max(50, overrideDelayMs ?? this.timings.reconnectGraceMs);
    const timer = setTimeout(() => {
      this.forfeitTimers.delete(playerId);
      if (this.state.phase !== "playing") return;
      const player = this.findParticipantByPlayerId(playerId);
      if (!player || player.connected || !player.alive) return;
      player.reconnectDeadline = 0;
      this.handleElimination(player.sessionId, Date.now());
    }, delayMs);
    this.forfeitTimers.set(playerId, timer);
  }

  private cancelForfeitTimer(playerId: string): void {
    const timer = this.forfeitTimers.get(playerId);
    if (timer) {
      clearTimeout(timer);
      this.forfeitTimers.delete(playerId);
    }
  }

  private clearAllForfeitTimers(): void {
    for (const timer of this.forfeitTimers.values()) {
      clearTimeout(timer);
    }
    this.forfeitTimers.clear();
  }

  private reassignHost(excludeId?: string): void {
    let nextHost: PlayerState | null = null;
    this.state.players.forEach((p) => {
      p.isHost = false;
      if (!nextHost && p.connected && p.sessionId !== excludeId) {
        nextHost = p;
      }
    });
    if (nextHost) {
      (nextHost as PlayerState).isHost = true;
    }
  }

  private clearPhaseTimer(): void {
    if (this.phaseTimer) {
      clearTimeout(this.phaseTimer);
      this.phaseTimer = null;
    }
  }

  private setPhaseTimer(ms: number, fn: () => void): void {
    this.clearPhaseTimer();
    this.phaseTimer = setTimeout(() => {
      this.phaseTimer = null;
      fn();
    }, Math.max(0, ms));
  }

  private checkAllReady(): void {
    if (this.state.phase !== "lobby") return;
    let count = 0;
    let allReady = true;
    this.state.players.forEach((p) => {
      if (!p.connected || p.isBot) return;
      count += 1;
      if (!p.ready) allReady = false;
    });
    if (count >= 1 && allReady) {
      this.startVoting();
    }
  }

  private startVoting(recycleVotes = false): void {
    if (this.isSoloRoom) {
      this.lock().catch(() => {});
    }
    this.clearAllForfeitTimers();
    this.votingShortened = false;
    this.confirmedVoteThisRound.clear();
    this.removeAllBots();

    // Remove disconnected players left over from prior match
    const toRemove: string[] = [];
    this.state.players.forEach((p, sid) => {
      if (!p.connected) toRemove.push(sid);
    });
    for (const sid of toRemove) {
      this.state.players.delete(sid);
      this.engines.delete(sid);
      this.lastGarbageSigs.delete(sid);
    }

    const now = Date.now();
    this.state.phase = "voting";
    this.state.phaseEndsAt = now + this.timings.votingMs;
    this.state.serverNow = now;
    this.state.winnerId = "";
    this.state.winnerName = "";
    this.state.hasShowcase = false;

    this.state.players.forEach((p) => {
      p.ready = false;
      if (recycleVotes) {
        const prev = this.lastPlayerVotes.get(p.playerId);
        if (this.isSoloRoom && typeof prev?.botCount === "number") {
          this.state.botCount = Math.max(0, Math.min(MAX_PLAYERS - 1, prev.botCount));
        }
        p.voteMap = prev?.mapId ?? this.state.mapId;
        p.voteDifficulty = prev?.difficultyId ?? this.state.difficultyId;
        p.voteAttackMode = prev?.attackMode ?? this.state.attackMode;
        p.voteFlowMode = prev?.flowMode ?? this.state.flowMode;
        p.votePowerUps =
          this.isSoloRoom && this.state.botCount <= 0
            ? ""
            : (prev?.powerUps ?? (this.state.powerUpsEnabled ? "on" : "off"));
      } else {
        p.voteMap = "";
        p.voteDifficulty = "";
        p.voteAttackMode = "";
        p.voteFlowMode = "";
        p.votePowerUps = "";
      }
      p.voteFlowPick = "";
      p.playAgainVote = "";
      p.activeEmote = "";
      p.emoteExpiresAt = 0;
      p.pendingGarbage.clear();
      p.pendingGarbageCount = 0;
      this.clearPlayerPowerUpState(p);
    });
    this.itemSpawnTrackers.clear();
    this.pendingSwaps.clear();

    this.setPhaseTimer(this.timings.votingMs, () => this.finishVoting());
  }

  private startRematchSameSettings(): void {
    if (this.isSoloRoom) {
      this.lock().catch(() => {});
    }
    this.clearAllForfeitTimers();
    this.confirmedVoteThisRound.clear();

    const toRemove: string[] = [];
    this.state.players.forEach((p, sid) => {
      if (!p.connected) toRemove.push(sid);
    });
    for (const sid of toRemove) {
      this.state.players.delete(sid);
      this.engines.delete(sid);
      this.lastGarbageSigs.delete(sid);
    }

    this.state.activeFlow = this.state.flowMode === "chaos" ? "down" : this.state.flowMode;
    this.state.flowShiftCount = 0;
    this.state.flowTriggerName = "";
    this.state.flowTriggerColorIndex = 0;
    this.state.flowTriggerReason = "";
    this.state.nextFlowShiftAt = 0;
    this.flowPauseStartedAt = 0;
    this.state.winnerId = "";
    this.state.winnerName = "";
    this.state.hasShowcase = false;
    this.state.matchSeed = this.fixedTestSeed ?? randomInt(1, 0xffffffff);

    this.state.players.forEach((p) => {
      p.ready = false;
      p.voteFlowPick = "";
      p.playAgainVote = "";
      p.activeEmote = "";
      p.emoteExpiresAt = 0;
      p.pendingGarbage.clear();
      p.pendingGarbageCount = 0;
      this.clearPlayerPowerUpState(p);
    });
    this.itemSpawnTrackers.clear();
    this.pendingSwaps.clear();

    this.startCountdown();
  }

  private checkAllVoted(): void {
    if (this.state.phase !== "voting" || this.votingShortened) return;
    let count = 0;
    let allVoted = true;
    this.state.players.forEach((p) => {
      if (!p.connected || p.isBot) return;
      count += 1;
      if (
        !p.voteMap ||
        !p.voteDifficulty ||
        !p.voteAttackMode ||
        !p.voteFlowMode ||
        !this.confirmedVoteThisRound.has(p.sessionId)
      ) {
        allVoted = false;
      }
    });
    if (count > 0 && allVoted) {
      const remaining = this.state.phaseEndsAt - Date.now();
      const shortDelay = Math.min(remaining, this.timings.allVotedDelayMs);
      if (shortDelay >= 0) {
        this.votingShortened = true;
        this.state.phaseEndsAt = Date.now() + shortDelay;
        this.setPhaseTimer(shortDelay, () => this.finishVoting());
      }
    }
  }

  private pickWinner<T extends string>(options: readonly T[], votes: string[]): T {
    const counts = new Map<T, number>();
    for (const opt of options) counts.set(opt, 0);
    for (const v of votes) {
      if (counts.has(v as T)) {
        counts.set(v as T, (counts.get(v as T) ?? 0) + 1);
      }
    }
    let bestCount = -1;
    let tied: T[] = [];
    for (const opt of options) {
      const c = counts.get(opt) ?? 0;
      if (c > bestCount) {
        bestCount = c;
        tied = [opt];
      } else if (c === bestCount) {
        tied.push(opt);
      }
    }
    return tied[randomInt(0, tied.length)];
  }

  private finishVoting(): void {
    if (this.state.phase !== "voting") return;

    const mapVotes: string[] = [];
    const diffVotes: string[] = [];
    const modeVotes: string[] = [];
    const flowVotes: string[] = [];
    const powerUpVotes: string[] = [];

    let connectedCount = 0;
    this.state.players.forEach((p) => {
      if (p.connected && !p.isBot) connectedCount += 1;
      if (p.voteMap) mapVotes.push(p.voteMap);
      if (p.voteDifficulty) diffVotes.push(p.voteDifficulty);
      if (p.voteAttackMode) modeVotes.push(p.voteAttackMode);
      if (p.voteFlowMode) flowVotes.push(p.voteFlowMode);
      if ((!this.isSoloRoom || this.state.botCount > 0) && p.votePowerUps) {
        powerUpVotes.push(p.votePowerUps);
      }
    });

    const hasBots = this.isSoloRoom && this.state.botCount > 0;
    this.state.mapId = this.pickWinner(MAP_ORDER, mapVotes);
    this.state.difficultyId = this.pickWinner(DIFFICULTY_ORDER, diffVotes);
    this.state.attackMode =
      !hasBots && connectedCount === 1 && modeVotes.length === 0
        ? "everyone"
        : hasBots && modeVotes.length === 0
          ? "everyone"
          : this.pickWinner(ATTACK_MODES, modeVotes);
    const winningFlowMode =
      flowVotes.length === 0 ? "down" : this.pickWinner(FLOW_MODES, flowVotes);
    this.state.flowMode = winningFlowMode;
    this.state.activeFlow = winningFlowMode === "chaos" ? "down" : winningFlowMode;
    this.state.powerUpsEnabled =
      (this.isSoloRoom && !hasBots) || powerUpVotes.length === 0
        ? false
        : this.pickWinner(["off", "on"] as const, powerUpVotes) === "on";
    this.state.flowShiftCount = 0;
    this.state.flowTriggerName = "";
    this.state.flowTriggerColorIndex = 0;
    this.state.flowTriggerReason = "";
    this.state.nextFlowShiftAt = 0;
    this.flowPauseStartedAt = 0;
    this.state.matchSeed = this.fixedTestSeed ?? randomInt(1, 0xffffffff);

    this.startCountdown();
  }

  private startCountdown(): void {
    const mapId = this.state.mapId as MapId;
    const difficultyId = this.state.difficultyId as DifficultyId;
    const seed = this.state.matchSeed;

    this.engines.clear();
    this.lastGarbageSigs.clear();
    this.removeAllBots();
    if (this.isSoloRoom && this.state.botCount > 0) {
      this.spawnBotsForMatch(this.state.botCount);
    }
    const orderedPlayers: PlayerState[] = [];
    this.state.players.forEach((p) => orderedPlayers.push(p));
    orderedPlayers.sort((a, b) => a.seatIndex - b.seatIndex);

    this.state.initialPlayerCount = orderedPlayers.length;
    this.resolveMatchVideos(orderedPlayers);

    for (let i = 0; i < orderedPlayers.length; i++) {
      const p = orderedPlayers[i];
      const engine = new BoardEngine(mapId, difficultyId, seed);
      this.engines.set(p.sessionId, engine);

      p.alive = true;
      p.placement = 0;
      p.score = 0;
      p.linesCleared = 0;
      p.rowsSent = 0;
      p.survivalMs = 0;
      p.activeType = "";
      p.activeX = 0;
      p.activeY = 0;
      p.activeRot = 0;
      p.activeEmote = "";
      p.emoteExpiresAt = 0;
      p.soundCooldownUntil = 0;
      p.pendingGarbage.clear();
      p.pendingGarbageCount = 0;
      this.clearPlayerPowerUpState(p);
      p.boardCells = engine.encodeVisibleBoard();

      if (this.state.attackMode === "target" && orderedPlayers.length > 1) {
        p.targetId = orderedPlayers[(i + 1) % orderedPlayers.length].sessionId;
      } else {
        p.targetId = "";
      }
    }

    const now = Date.now();
    this.state.phase = "countdown";
    this.state.countdownKind = "start";
    this.state.hasShowcase = false;
    this.state.phaseEndsAt = now + this.timings.countdownMs;
    this.state.serverNow = now;

    this.setPhaseTimer(this.timings.countdownMs, () => this.startMatch());
  }

  private startMatch(): void {
    if (this.state.phase !== "countdown" || this.state.countdownKind !== "start") return;
    const now = Date.now();
    this.currentMatchId = randomUUID();
    this.state.phase = "playing";
    this.state.countdownKind = "";
    this.state.flowTriggerReason = "";
    this.state.phaseEndsAt = 0;
    this.state.matchStartedAt = now;
    this.state.nextFlowShiftAt =
      this.state.flowMode === "chaos" ? now + this.timings.chaosShiftIntervalMs : 0;
    this.state.serverNow = now;

    const isSolo = this.state.initialPlayerCount <= 1;

    const startMsg: MatchStartMessage = {
      mapId: this.state.mapId as MapId,
      difficultyId: this.state.difficultyId as DifficultyId,
      attackMode: this.state.attackMode as AttackMode,
      flowMode: this.state.flowMode as FlowMode,
      activeFlow: this.state.activeFlow as FlowDirection,
      seed: this.state.matchSeed,
      matchStartedAt: now,
      isSolo,
    };
    this.broadcast("match_start", startMsg);

    this.botControllers.clear();
    this.state.players.forEach((p, sid) => {
      const engine = this.engines.get(sid);
      if (!engine) return;
      this.itemSpawnTrackers.set(sid, { lastSpawnAt: now, piecesSinceSpawn: 0 });
      engine.spawnNextPiece();
      this.syncPlayerFromEngine(p, engine);
      if (p.isBot) {
        this.botControllers.set(sid, new BotController(this.state.difficultyId as DifficultyId));
        return;
      }
      const client = this.clients.find((c) => c.sessionId === sid);
      if (client) {
        this.sendBoardSync(client, engine, "start", now);
      } else if (!p.connected && p.alive) {
        p.reconnectDeadline = now + this.timings.reconnectGraceMs;
        this.scheduleForfeitIfAlive(p.playerId);
      }
    });
  }

  private onSimulationTick(dtMs: number): void {
    if (this.state.phase !== "playing") return;
    const now = Date.now();
    if (
      this.state.flowMode === "chaos" &&
      this.state.nextFlowShiftAt > 0 &&
      now >= this.state.nextFlowShiftAt
    ) {
      this.startFlowPick(null, "timer", now);
      return;
    }
    const isSolo = this.state.initialPlayerCount <= 1;

    this.state.players.forEach((player, sid) => {
      if (player.activeEmote && now >= player.emoteExpiresAt) {
        player.activeEmote = "";
      }

      if (!isSolo && this.state.powerUpsEnabled) {
        this.pruneExpiredEffects(player, now);
        if (player.pendingPowerUp && now >= player.pendingPowerUpExpiresAt) {
          this.handleReplacePowerUp(sid, false, now);
        }
        if (player.alive && player.connected) {
          const tracker = this.itemSpawnTrackers.get(sid);
          const engine = this.engines.get(sid);
          const amp = this.getMapPowerUpParams();
          const spawnIntervalMs = this.hasCustomItemSpawnInterval
            ? this.timings.itemSpawnIntervalMs
            : amp.itemSpawnIntervalMs;
          if (
            tracker &&
            engine &&
            engine.countItemBlocks() < amp.maxBoardItemBlocks &&
            now - tracker.lastSpawnAt >= spawnIntervalMs
          ) {
            this.trySpawnItemOnBoard(player, engine, now);
          }
        }
      }

      // Server-controlled Practice Bots
      if (player.isBot && player.alive) {
        const engine = this.engines.get(sid);
        const bot = this.botControllers.get(sid);
        if (!engine || !bot) return;
        engine.elapsedMatchMs = Math.max(0, now - this.state.matchStartedAt);
        const mods = resolveEffectModifiers(player.activeEffects, now, this.state.mapId as MapId);
        const step = bot.tick(engine, dtMs, now, isSolo, mods);
        this.syncPlayerFromEngine(player, engine);
        if (step.locked) {
          if (!isSolo && this.state.powerUpsEnabled && step.locked.alive) {
            this.handleCollectedItems(player, step.locked.collectedItems, now);
            this.onPieceLockedItemSpawn(player, engine, now);
          }
          if (!isSolo && step.locked.netAttack > 0) {
            this.routeAttack(
              player,
              step.locked.netAttack,
              step.locked.clearKind,
              step.locked.isB2B,
              step.locked.isPerfectClear,
              step.locked.comboCount,
              now,
            );
          }
          if (!step.locked.alive) {
            this.handleElimination(sid, now);
          } else if (this.state.attackMode === "target") {
            const curT = this.state.players.get(player.targetId);
            if (!curT || !curT.alive || curT.sessionId === sid) {
              this.assignNextTarget(player);
            }
          }

          if (
            this.state.phase === "playing" &&
            this.state.flowMode === "chaos" &&
            (step.locked.clearKind === "quad" || step.locked.linesCleared >= 4)
          ) {
            this.startFlowPick(player, "quad", now);
          }
        }
        if (this.state.phase === "playing" && this.state.powerUpsEnabled && player.alive) {
          const decision = bot.decidePowerUpAction(player, engine, now, this.state.mapId as MapId);
          if (decision?.action === "replace") {
            this.handleReplacePowerUp(sid, decision.accept, now);
          } else if (decision?.action === "use") {
            this.handleUsePowerUp(sid, undefined, now);
          }
        }
        return;
      }

      // Disconnected players' boards keep running on the server until they reconnect or time out
      if (!player.connected && player.alive) {
        const engine = this.engines.get(sid);
        if (!engine) return;
        engine.elapsedMatchMs = Math.max(0, now - this.state.matchStartedAt);
        const mods = resolveEffectModifiers(player.activeEffects, now, this.state.mapId as MapId);
        const step = engine.tick(dtMs, now, isSolo, false, mods.gravityMultiplier);
        this.syncPlayerFromEngine(player, engine);
        if (step.locked) {
          if (!isSolo && this.state.powerUpsEnabled && step.locked.alive) {
            this.handleCollectedItems(player, step.locked.collectedItems, now);
            this.onPieceLockedItemSpawn(player, engine, now);
          }
          if (!isSolo && step.locked.netAttack > 0) {
            this.routeAttack(
              player,
              step.locked.netAttack,
              step.locked.clearKind,
              step.locked.isB2B,
              step.locked.isPerfectClear,
              step.locked.comboCount,
              now,
            );
          }
          if (!step.locked.alive) {
            this.handleElimination(sid, now);
          }

          if (
            this.state.phase === "playing" &&
            this.state.flowMode === "chaos" &&
            (step.locked.clearKind === "quad" || step.locked.linesCleared >= 4)
          ) {
            this.startFlowPick(player, "quad", now);
          }
        }
      }
    });

    if (!isSolo && this.state.powerUpsEnabled && this.pendingSwaps.size > 0) {
      this.processPendingSwaps(now);
    }
  }

  private startFlowPick(
    triggerPlayer: PlayerState | null,
    reason: "quad" | "timer",
    now: number,
  ): void {
    this.flowPauseStartedAt = now;
    this.flowPickShortened = false;
    this.clearAllForfeitTimers();
    this.state.nextFlowShiftAt = 0;

    this.state.phase = "flow_pick";
    this.state.phaseEndsAt = now + this.timings.flowPickMs;
    this.state.serverNow = now;
    this.state.flowTriggerReason = reason;
    this.state.flowTriggerName = triggerPlayer ? triggerPlayer.name : "";
    this.state.flowTriggerColorIndex = triggerPlayer ? triggerPlayer.colorIndex : 0;

    this.state.players.forEach((p, sid) => {
      p.voteFlowPick = "";
      const engine = this.engines.get(sid);
      if (engine) {
        this.syncPlayerFromEngine(p, engine);
        const client = this.clients.find((c) => c.sessionId === sid);
        if (client) {
          this.sendBoardSync(client, engine, "flow-shift", now);
        }
      }
    });

    this.setPhaseTimer(this.timings.flowPickMs, () => this.finishFlowPick());
  }

  private checkAllFlowPicked(): void {
    if (this.state.phase !== "flow_pick" || this.flowPickShortened) return;
    let aliveConnected = 0;
    let allPicked = true;
    this.state.players.forEach((p) => {
      if (!p.connected || !p.alive || p.isBot) return;
      aliveConnected += 1;
      if (!p.voteFlowPick) allPicked = false;
    });
    if (aliveConnected > 0 && allPicked) {
      this.flowPickShortened = true;
      const isInstant = this.state.initialPlayerCount <= 1 || aliveConnected === 1;
      const delay = isInstant
        ? 0
        : Math.min(Math.max(0, this.state.phaseEndsAt - Date.now()), this.timings.allFlowPickedDelayMs);
      if (delay <= 0) {
        this.finishFlowPick();
      } else {
        this.state.phaseEndsAt = Date.now() + delay;
        this.setPhaseTimer(delay, () => this.finishFlowPick());
      }
    }
  }

  private finishFlowPick(): void {
    if (this.state.phase !== "flow_pick") return;
    const allowed = getAllowedNextFlows(this.state.activeFlow as FlowDirection);
    const votes: string[] = [];
    this.state.players.forEach((p) => {
      if (p.alive && !p.isBot && p.voteFlowPick && allowed.includes(p.voteFlowPick as FlowDirection)) {
        votes.push(p.voteFlowPick);
      }
    });

    const nextFlow = this.pickWinner(allowed, votes);
    this.state.activeFlow = nextFlow;
    this.state.flowShiftCount += 1;

    const now = Date.now();
    this.state.phase = "countdown";
    this.state.countdownKind = "flow";
    this.state.phaseEndsAt = now + this.timings.flowResumeCountdownMs;
    this.state.serverNow = now;

    this.setPhaseTimer(this.timings.flowResumeCountdownMs, () => this.resumeFromFlowShift());
  }

  private resumeFromFlowShift(): void {
    if (this.state.phase !== "countdown" || this.state.countdownKind !== "flow") return;
    const now = Date.now();
    const pausedMs = this.flowPauseStartedAt > 0 ? Math.max(0, now - this.flowPauseStartedAt) : 0;
    this.flowPauseStartedAt = 0;

    this.state.matchStartedAt += pausedMs;
    this.state.phase = "playing";
    this.state.phaseEndsAt = 0;
    this.state.countdownKind = "";
    this.state.flowTriggerReason = "";
    this.state.nextFlowShiftAt =
      this.state.flowMode === "chaos" ? now + this.timings.chaosShiftIntervalMs : 0;
    this.state.serverNow = now;

    this.state.players.forEach((player, sid) => {
      player.voteFlowPick = "";
      if (player.emoteExpiresAt > 0) {
        player.emoteExpiresAt += pausedMs;
      }
      if (player.soundCooldownUntil > 0) {
        player.soundCooldownUntil += pausedMs;
      }
      if (player.pendingPowerUpExpiresAt > 0) {
        player.pendingPowerUpExpiresAt += pausedMs;
      }
      if (player.debuffImmuneUntil > 0) {
        player.debuffImmuneUntil += pausedMs;
      }
      if (player.swapTelegraphEndsAt > 0) {
        player.swapTelegraphEndsAt += pausedMs;
      }
      player.activeEffects.forEach((eff) => {
        if (eff.expiresAt > 0) eff.expiresAt += pausedMs;
      });
      const tracker = this.itemSpawnTrackers.get(sid);
      if (tracker && tracker.lastSpawnAt > 0) {
        tracker.lastSpawnAt += pausedMs;
      }
      if (!player.connected && player.alive) {
        if (player.reconnectDeadline > 0) {
          player.reconnectDeadline += pausedMs;
          this.scheduleForfeitIfAlive(player.playerId, Math.max(50, player.reconnectDeadline - now));
        } else {
          player.reconnectDeadline = now + this.timings.reconnectGraceMs;
          this.scheduleForfeitIfAlive(player.playerId, this.timings.reconnectGraceMs);
        }
      }

      const engine = this.engines.get(sid);
      if (engine) {
        for (const g of engine.pendingGarbage) {
          g.createdAt += pausedMs;
          g.readyAt += pausedMs;
        }
        engine.gravityTimerMs = 0;
        if (engine.active) {
          engine.active.lockTimerMs = 0;
        }
        this.syncPlayerFromEngine(player, engine);
        const client = this.clients.find((c) => c.sessionId === sid);
        if (client) {
          this.sendBoardSync(client, engine, "flow-shift", now);
        }
      }
    });
    for (const swap of this.pendingSwaps.values()) {
      swap.execAt += pausedMs;
    }
  }

  private syncPlayerFromEngine(player: PlayerState, engine: BoardEngine): void {
    player.boardCells = engine.encodeVisibleBoard();
    player.score = engine.score;
    player.linesCleared = engine.linesCleared;
    player.rowsSent = engine.rowsSent;
    if (engine.active && engine.alive) {
      player.activeType = engine.active.type;
      player.activeX = engine.active.x;
      player.activeY = engine.active.y;
      player.activeRot = engine.active.rot;
    } else {
      player.activeType = "";
    }
    this.syncPendingGarbage(player, engine);
  }

  private syncPendingGarbage(player: PlayerState, engine: BoardEngine): void {
    const nextCount = engine.getTotalPendingGarbage();
    const sig = engine.pendingGarbage.map((e) => `${e.id}:${e.rows}:${e.readyAt}`).join("|");
    if (player.pendingGarbageCount === nextCount && this.lastGarbageSigs.get(player.sessionId) === sig) {
      return;
    }
    this.lastGarbageSigs.set(player.sessionId, sig);
    player.pendingGarbageCount = nextCount;
    player.pendingGarbage.clear();
    for (const entry of engine.pendingGarbage) {
      const gp = new GarbagePreviewState();
      gp.id = entry.id;
      gp.rows = entry.rows;
      gp.senderName = entry.senderName;
      gp.senderColorIndex = entry.senderColorIndex;
      gp.readyAt = entry.readyAt;
      player.pendingGarbage.push(gp);
    }
  }

  private sendBoardSync(
    client: Client,
    engine: BoardEngine,
    reason: BoardSyncMessage["reason"],
    serverNow: number,
  ): void {
    const sync: BoardSyncMessage = {
      snapshot: engine.serializeSnapshot(),
      serverNow,
      reason,
    };
    client.send("board_sync", sync);
  }

  private routeAttack(
    sender: PlayerState,
    rows: number,
    clearKind: AttackBannerMessage["clearKind"],
    isB2B: boolean,
    isPerfectClear: boolean,
    comboCount: number,
    now: number,
  ): void {
    const cols = MAPS[this.state.mapId as MapId].cols;
    const receivers: PlayerState[] = [];

    if (this.state.attackMode === "target") {
      let target = this.state.players.get(sender.targetId);
      if (!target || !target.alive || target.sessionId === sender.sessionId) {
        this.assignNextTarget(sender);
        target = this.state.players.get(sender.targetId);
      }
      if (target && target.alive && target.sessionId !== sender.sessionId) {
        receivers.push(target);
      }
    } else {
      this.state.players.forEach((p) => {
        if (p.alive && p.sessionId !== sender.sessionId) {
          receivers.push(p);
        }
      });
    }

    if (receivers.length === 0) return;

    for (const receiver of receivers) {
      const engine = this.engines.get(receiver.sessionId);
      if (!engine) continue;

      if (this.state.powerUpsEnabled) {
        this.pruneExpiredEffects(receiver, now);
        const shieldRes = this.consumeShieldCharge(receiver);
        if (shieldRes.blocked) {
          this.emitPowerUpEvent({
            kind: "blocked",
            powerUpId: "shield",
            actorId: receiver.sessionId,
            actorName: receiver.name,
            actorColorIndex: receiver.colorIndex,
            targetId: sender.sessionId,
            targetName: sender.name,
            targetColorIndex: sender.colorIndex,
            note: shieldRes.remaining > 0 ? `${rows} rows · ${shieldRes.remaining} left` : `${rows} rows`,
            amplified: this.getMapPowerUpParams().isUltra,
          });
          continue;
        }
      }

      const gapCols: number[] = [];
      for (let i = 0; i < rows; i++) {
        gapCols.push(randomInt(0, cols));
      }

      const entry: PendingGarbageEntry = {
        id: `g_${++this.garbageSeq}`,
        rows,
        gapCols,
        senderId: sender.sessionId,
        senderName: sender.name,
        senderColorIndex: sender.colorIndex,
        createdAt: now,
        readyAt: now + GARBAGE_WARNING_MS,
      };

      engine.queueGarbage(entry);
      this.syncPendingGarbage(receiver, engine);

      const client = this.clients.find((c) => c.sessionId === receiver.sessionId);
      if (client) {
        const msg: GarbageIncomingMessage = { entry, serverNow: now };
        client.send("garbage_incoming", msg);
      }
    }

    const banner: AttackBannerMessage = {
      senderId: sender.sessionId,
      senderName: sender.name,
      senderColorIndex: sender.colorIndex,
      rows,
      targetId: this.state.attackMode === "target" ? receivers[0].sessionId : "",
      targetName: this.state.attackMode === "target" ? receivers[0].name : "everyone",
      clearKind,
      isB2B,
      isPerfectClear,
      comboCount,
    };
    this.broadcast("attack_banner", banner);
  }

  private assignNextTarget(player: PlayerState): void {
    const alive: PlayerState[] = [];
    this.state.players.forEach((p) => {
      if (p.alive && p.sessionId !== player.sessionId) alive.push(p);
    });
    if (alive.length === 0) {
      player.targetId = "";
      return;
    }
    alive.sort((a, b) => a.seatIndex - b.seatIndex);
    const nextAfter = alive.find((p) => p.seatIndex > player.seatIndex);
    player.targetId = (nextAfter ?? alive[0]).sessionId;
  }

  private handleElimination(sessionId: string, now: number): void {
    const player = this.state.players.get(sessionId);
    if (!player || !player.alive) return;

    this.cancelForfeitTimer(player.playerId);
    player.alive = false;
    player.activeType = "";
    player.targetId = "";
    player.survivalMs = Math.max(0, now - this.state.matchStartedAt);
    this.clearPlayerPowerUpState(player);
    this.cancelPendingSwapsForPlayer(sessionId, now);

    const alivePlayers = this.getAlivePlayers();

    player.placement = alivePlayers.length + 1;
    player.activeEmote = "😭";
    player.emoteExpiresAt = now + this.timings.emoteDurationMs;

    // Retarget any player who was targeting the eliminated player
    if (this.state.attackMode === "target") {
      for (const other of alivePlayers) {
        if (other.targetId === sessionId) {
          this.assignNextTarget(other);
        }
      }
    }

    const isSolo = this.state.initialPlayerCount <= 1;
    const willEndMatch = isSolo ? alivePlayers.length === 0 : alivePlayers.length <= 1;

    const elimMsg: PlayerEliminatedMessage = {
      sessionId: player.sessionId,
      name: player.name,
      colorIndex: player.colorIndex,
      placement: player.placement,
      score: player.score,
      videoId: "",
      videoName: "",
      videoUrl: "",
      videoDurationMs: 0,
      isFinalElimination: willEndMatch,
    };
    this.broadcast("player_eliminated", elimMsg);

    if (isSolo && alivePlayers.length === 0) {
      this.finishMatch(null, now);
    } else if (this.isSoloRoom && this.state.botCount > 0) {
      const aliveHumans = alivePlayers.filter((p) => !p.isBot);
      if (aliveHumans.length === 0 && alivePlayers.length > 0) {
        // Human topped out against bots — rank surviving bots immediately so user sees results
        const rankedBots = [...alivePlayers].sort((a, b) => {
          if (b.score !== a.score) return b.score - a.score;
          return b.linesCleared - a.linesCleared;
        });
        for (let i = 0; i < rankedBots.length; i++) {
          rankedBots[i].placement = i + 1;
          rankedBots[i].survivalMs = Math.max(0, now - this.state.matchStartedAt);
        }
        this.finishMatch(rankedBots[0], now);
      } else if (alivePlayers.length <= 1) {
        const winner = alivePlayers[0] ?? null;
        if (winner) {
          winner.placement = 1;
          winner.survivalMs = Math.max(0, now - this.state.matchStartedAt);
        }
        this.finishMatch(winner, now);
      }
    } else if (!isSolo && alivePlayers.length <= 1) {
      const winner = alivePlayers[0] ?? null;
      if (winner) {
        winner.placement = 1;
        winner.survivalMs = Math.max(0, now - this.state.matchStartedAt);
      }
      this.finishMatch(winner, now);
    }
  }

  private finishMatch(winner: PlayerState | null, now: number): void {
    if (this.state.phase === "results") return;
    this.clearPhaseTimer();

    // Ensure every participant's final score, lines, rows sent, and survival time are synced
    const allPlayers: PlayerState[] = [];
    this.state.players.forEach((p, sid) => {
      const engine = this.engines.get(sid);
      if (engine) {
        this.syncPlayerFromEngine(p, engine);
      }
      if (p.survivalMs <= 0 && this.state.matchStartedAt > 0) {
        p.survivalMs = Math.max(0, now - this.state.matchStartedAt);
      }
      allPlayers.push(p);
    });

    // Guarantee valid unique placements 1..N for every player
    const usedRanks = new Set<number>();
    if (winner) {
      winner.placement = 1;
      usedRanks.add(1);
    }
    for (const p of allPlayers) {
      if (p.placement > 0) {
        usedRanks.add(p.placement);
      }
    }
    const unranked = allPlayers
      .filter((p) => p.placement <= 0)
      .sort((a, b) => {
        if (a.alive !== b.alive) return a.alive ? -1 : 1;
        if (a.survivalMs !== b.survivalMs) return b.survivalMs - a.survivalMs;
        if (a.score !== b.score) return b.score - a.score;
        return b.linesCleared - a.linesCleared;
      });
    let nextRank = 1;
    for (const p of unranked) {
      while (usedRanks.has(nextRank)) nextRank += 1;
      p.placement = nextRank;
      usedRanks.add(nextRank);
    }

    const isSolo = this.state.initialPlayerCount <= 1;

    // Only the multiplayer Winner earns a Victory Video spotlight
    const showcase: MatchShowcaseMessage = {
      isSolo,
      winner: !isSolo && winner ? this.toShowcaseEntry(winner) : null,
      runnerUp: null,
      soloPlayer: null,
    };

    let showcaseAllowanceMs = 0;
    if (!this.hasCustomPlayAgainTiming && !isSolo && showcase.winner?.videoUrl) {
      showcaseAllowanceMs = Math.min(MAX_SHOWCASE_VIDEO_MS, showcase.winner.videoDurationMs) + 1500;
    }
    const effectivePlayAgainMs = this.timings.playAgainMs + showcaseAllowanceMs;
    const willShowcase = !isSolo && Boolean(showcase.winner?.videoUrl);

    this.state.phase = "results";
    this.state.phaseEndsAt = now + effectivePlayAgainMs;
    this.state.nextFlowShiftAt = 0;
    this.state.flowTriggerReason = "";
    this.state.serverNow = now;
    this.state.winnerId = winner ? winner.sessionId : "";
    this.state.winnerName = winner ? winner.name : "";
    this.state.hasShowcase = willShowcase;

    // Keep automatic crying emote visible on all eliminated losers' boards during the Winner's Victory Video
    const cryUntil = now + Math.max(this.timings.emoteDurationMs, effectivePlayAgainMs);
    this.state.players.forEach((p) => {
      p.playAgainVote = "";
      this.clearPlayerPowerUpState(p);
      if (!p.alive || (winner && p.sessionId !== winner.sessionId)) {
        p.activeEmote = "😭";
        p.emoteExpiresAt = cryUntil;
      }
    });
    this.itemSpawnTrackers.clear();
    this.pendingSwaps.clear();

    if (willShowcase) {
      this.broadcast("match_showcase", showcase);
    }

    const leaderboardMode: LeaderboardMode =
      this.isSoloRoom && this.state.botCount > 0
        ? "bots"
        : isSolo
          ? "solo"
          : "multiplayer";
    const matchId = this.currentMatchId || randomUUID();
    const runs: LeaderboardRunInput[] = [];
    for (const p of allPlayers) {
      if (p.isBot || !p.playerId) continue;
      if (leaderboardMode === "solo" && p.score <= 0 && p.linesCleared <= 0) continue;
      const leaderboardKey = this.profileKeys.get(p.playerId) || p.playerId;
      runs.push({
        matchId,
        playerKey: leaderboardKey,
        nickname: p.name,
        mode: leaderboardMode,
        mapId: this.state.mapId as MapId,
        difficultyId: this.state.difficultyId as DifficultyId,
        attackMode: this.state.attackMode as AttackMode,
        flowMode: this.state.flowMode as FlowMode,
        powerUpsEnabled: Boolean(this.state.powerUpsEnabled),
        botCount: this.isSoloRoom ? this.state.botCount : 0,
        playerCount: this.state.initialPlayerCount,
        score: p.score,
        linesCleared: p.linesCleared,
        rowsSent: p.rowsSent,
        placement: p.placement || 1,
        won: Boolean(winner && winner.sessionId === p.sessionId),
        survivalMs: p.survivalMs,
      });
    }
    runs.sort((a, b) => b.score - a.score);
    if (runs.length > 0) {
      void leaderboardStore.recordMatchRuns(runs).catch((err) => {
        console.error("[leaderboard] failed to record match:", err);
      });
    }

    this.setPhaseTimer(effectivePlayAgainMs, () => {
      if (this.allConnectedVotedPlayAgain()) {
        this.resolvePlayAgainAction();
      } else {
        this.returnToLobby();
      }
    });
  }

  private allConnectedVotedPlayAgain(): boolean {
    let connected = 0;
    let allAgreed = true;
    this.state.players.forEach((p) => {
      if (!p.connected || p.isBot) return;
      connected += 1;
      if (p.playAgainVote !== "same" && p.playAgainVote !== "revote" && p.playAgainVote !== "yes") {
        allAgreed = false;
      }
    });
    return connected > 0 && allAgreed;
  }

  private resolvePlayAgainAction(): void {
    let sameCount = 0;
    let revoteCount = 0;
    this.state.players.forEach((p) => {
      if (!p.connected || p.isBot) return;
      if (p.playAgainVote === "same") sameCount += 1;
      else if (p.playAgainVote === "revote" || p.playAgainVote === "yes") revoteCount += 1;
    });
    if (sameCount > 0 && sameCount >= revoteCount) {
      this.startRematchSameSettings();
    } else {
      this.startVoting(true);
    }
  }

  private checkPlayAgainConsensus(): void {
    if (this.state.phase !== "results") return;
    if (this.allConnectedVotedPlayAgain()) {
      this.resolvePlayAgainAction();
    }
  }

  private returnToLobby(): void {
    this.clearPhaseTimer();
    this.clearAllForfeitTimers();
    this.engines.clear();
    this.lastGarbageSigs.clear();
    this.matchVideos.clear();
    this.removeAllBots();

    const toRemove: string[] = [];
    this.state.players.forEach((p, sid) => {
      if (!p.connected) toRemove.push(sid);
    });
    for (const sid of toRemove) {
      const removed = this.state.players.get(sid);
      if (removed) this.profileKeys.delete(removed.playerId);
      this.state.players.delete(sid);
    }

    this.state.phase = "lobby";
    this.state.phaseEndsAt = 0;
    this.state.countdownKind = "";
    this.state.flowTriggerName = "";
    this.state.flowTriggerColorIndex = 0;
    this.state.flowTriggerReason = "";
    this.state.flowShiftCount = 0;
    this.state.nextFlowShiftAt = 0;
    this.flowPauseStartedAt = 0;
    this.state.winnerId = "";
    this.state.winnerName = "";
    this.state.hasShowcase = false;
    this.confirmedVoteThisRound.clear();
    this.state.players.forEach((p) => {
      p.ready = false;
      p.alive = true;
      p.placement = 0;
      p.voteMap = "";
      p.voteDifficulty = "";
      p.voteAttackMode = "";
      p.voteFlowMode = "";
      p.voteFlowPick = "";
      p.playAgainVote = "";
      p.activeType = "";
      p.activeEmote = "";
      p.emoteExpiresAt = 0;
      p.targetId = "";
      p.boardCells = "";
      p.pendingGarbage.clear();
      p.pendingGarbageCount = 0;
      p.votePowerUps = "";
      this.clearPlayerPowerUpState(p);
    });
    this.itemSpawnTrackers.clear();
    this.pendingSwaps.clear();

    this.reassignHost();
    this.unlock().catch(() => {});
  }

  // ==================== Practice Bots ====================

  private removeAllBots(): void {
    const botIds: string[] = [];
    this.state.players.forEach((p, sid) => {
      if (p.isBot) botIds.push(sid);
    });
    for (const sid of botIds) {
      this.state.players.delete(sid);
      this.engines.delete(sid);
      this.lastGarbageSigs.delete(sid);
      this.itemSpawnTrackers.delete(sid);
      this.botControllers.delete(sid);
    }
    this.botControllers.clear();
  }

  private spawnBotsForMatch(count: number): void {
    const safeCount = Math.max(0, Math.min(MAX_PLAYERS - 1, Math.trunc(count)));
    if (safeCount <= 0) return;

    const usedColors = new Set<number>();
    this.state.players.forEach((p) => {
      usedColors.add(p.colorIndex);
    });

    for (let i = 0; i < safeCount; i++) {
      let colorIndex = 0;
      while (usedColors.has(colorIndex) && colorIndex < MAX_PLAYERS) {
        colorIndex += 1;
      }
      usedColors.add(colorIndex);

      const sid = `bot_${i + 1}`;
      const bot = new PlayerState();
      bot.sessionId = sid;
      bot.playerId = sid;
      bot.name = BOT_NAMES[i % BOT_NAMES.length];
      bot.colorIndex = colorIndex % MAX_PLAYERS;
      bot.seatIndex = this.nextSeatIndex++;
      bot.isHost = false;
      bot.isBot = true;
      bot.connected = true;
      bot.ready = true;
      bot.alive = true;
      bot.videoId = VIDEO_PREF_NONE;
      this.state.players.set(sid, bot);
    }
  }

  // ==================== Power-Ups Pipeline ====================

  private getMapPowerUpParams() {
    return getAmplifiedPowerUpParams(this.state.mapId as MapId);
  }

  private getEffectDurationMs(id: PowerUpId): number {
    const override = this.timings.effectDurations?.[id];
    if (typeof override === "number" && override >= 0) return override;
    const amp = this.getMapPowerUpParams();
    return Math.round(POWERUPS[id].durationMs * amp.durationMultiplier);
  }

  private clearPlayerPowerUpState(player: PlayerState): void {
    player.heldPowerUp = "";
    player.pendingPowerUp = "";
    player.pendingPowerUpExpiresAt = 0;
    player.debuffImmuneUntil = 0;
    player.swapTelegraphEndsAt = 0;
    player.swapTelegraphFrom = "";
    player.activeEffects.clear();
  }

  private pruneExpiredEffects(player: PlayerState, now: number): void {
    for (let i = player.activeEffects.length - 1; i >= 0; i--) {
      const eff = player.activeEffects[i];
      if (!eff || eff.expiresAt <= now) {
        player.activeEffects.splice(i, 1);
      }
    }
  }

  private consumeActiveEffect(player: PlayerState, id: PowerUpId): boolean {
    for (let i = player.activeEffects.length - 1; i >= 0; i--) {
      if (player.activeEffects[i]?.id === id) {
        player.activeEffects.splice(i, 1);
        return true;
      }
    }
    return false;
  }

  private consumeShieldCharge(player: PlayerState): { blocked: boolean; remaining: number } {
    for (let i = player.activeEffects.length - 1; i >= 0; i--) {
      const eff = player.activeEffects[i];
      if (eff?.id === "shield") {
        const cur = typeof eff.charges === "number" && eff.charges > 0 ? eff.charges : 1;
        if (cur > 1) {
          eff.charges = cur - 1;
          return { blocked: true, remaining: eff.charges };
        }
        player.activeEffects.splice(i, 1);
        return { blocked: true, remaining: 0 };
      }
    }
    return { blocked: false, remaining: 0 };
  }

  private upsertActiveEffect(
    player: PlayerState,
    id: PowerUpId,
    expiresAt: number,
    sourceName: string,
    charges = 1,
  ): void {
    for (let i = 0; i < player.activeEffects.length; i++) {
      const existing = player.activeEffects[i];
      if (existing && existing.id === id) {
        existing.expiresAt = expiresAt;
        existing.sourceName = sourceName;
        existing.charges = charges;
        return;
      }
    }
    const ae = new ActiveEffectState();
    ae.id = id;
    ae.expiresAt = expiresAt;
    ae.sourceName = sourceName;
    ae.charges = charges;
    player.activeEffects.push(ae);
  }

  private emitPowerUpEvent(msg: PowerUpEventMessage): void {
    this.broadcast("powerup_event", msg);
  }

  private onPieceLockedItemSpawn(player: PlayerState, engine: BoardEngine, now: number): void {
    let tracker = this.itemSpawnTrackers.get(player.sessionId);
    if (!tracker) {
      tracker = { lastSpawnAt: now, piecesSinceSpawn: 0 };
      this.itemSpawnTrackers.set(player.sessionId, tracker);
    }
    tracker.piecesSinceSpawn += 1;
    const amp = this.getMapPowerUpParams();
    if (engine.countItemBlocks() >= amp.maxBoardItemBlocks) return;
    const spawnPieceInterval = this.hasCustomItemSpawnPieceInterval
      ? this.timings.itemSpawnPieceInterval
      : amp.itemSpawnPieceInterval;
    const spawnIntervalMs = this.hasCustomItemSpawnInterval
      ? this.timings.itemSpawnIntervalMs
      : amp.itemSpawnIntervalMs;
    if (
      tracker.piecesSinceSpawn >= spawnPieceInterval ||
      now - tracker.lastSpawnAt >= spawnIntervalMs
    ) {
      this.trySpawnItemOnBoard(player, engine, now);
    }
  }

  private trySpawnItemOnBoard(player: PlayerState, engine: BoardEngine, now: number): boolean {
    const candidates = engine.findValidItemSpawnCells();
    if (candidates.length === 0) return false;
    const cell = candidates[randomInt(0, candidates.length)];
    const powerUpId = pickWeightedPowerUp(
      () => randomInt(0, 1_000_000) / 1_000_000,
      this.forcedPowerUpPool ?? undefined,
    );
    engine.setItemCell(cell.x, cell.y, POWERUP_TO_CODE[powerUpId]);

    const tracker = this.itemSpawnTrackers.get(player.sessionId);
    if (tracker) {
      tracker.lastSpawnAt = now;
      tracker.piecesSinceSpawn = 0;
    } else {
      this.itemSpawnTrackers.set(player.sessionId, { lastSpawnAt: now, piecesSinceSpawn: 0 });
    }

    const client = this.clients.find((c) => c.sessionId === player.sessionId);
    if (client) {
      const msg: ItemSpawnMessage = {
        cellX: cell.x,
        cellY: cell.y,
        powerUpId,
        boardEpoch: engine.boardEpoch,
      };
      client.send("item_spawn", msg);
    }
    return true;
  }

  private handleCollectedItems(player: PlayerState, items: PowerUpId[], now: number): void {
    for (const itemId of items) {
      if (!player.heldPowerUp) {
        player.heldPowerUp = itemId;
        this.emitPowerUpEvent({
          kind: "collected",
          powerUpId: itemId,
          actorId: player.sessionId,
          actorName: player.name,
          actorColorIndex: player.colorIndex,
        });
      } else {
        player.pendingPowerUp = itemId;
        player.pendingPowerUpExpiresAt = now + this.timings.pendingOfferMs;
        this.emitPowerUpEvent({
          kind: "offer",
          powerUpId: itemId,
          actorId: player.sessionId,
          actorName: player.name,
          actorColorIndex: player.colorIndex,
        });
      }
    }
  }

  private handleReplacePowerUp(sessionId: string, accept: boolean, _now: number): void {
    if (this.state.phase !== "playing" || !this.state.powerUpsEnabled) return;
    const player = this.state.players.get(sessionId);
    const engine = this.engines.get(sessionId);
    if (!player || !player.alive || !player.pendingPowerUp || !isPowerUpId(player.pendingPowerUp)) {
      return;
    }
    const offeredId = player.pendingPowerUp;
    player.pendingPowerUp = "";
    player.pendingPowerUpExpiresAt = 0;

    if (accept) {
      player.heldPowerUp = offeredId;
      if (engine) {
        engine.score += SWAP_OFFER_ACCEPT_SCORE;
        player.score = engine.score;
      }
      this.emitPowerUpEvent({
        kind: "replaced",
        powerUpId: offeredId,
        actorId: player.sessionId,
        actorName: player.name,
        actorColorIndex: player.colorIndex,
      });
    } else {
      if (engine) {
        engine.score += SWAP_OFFER_KEEP_SCORE;
        player.score = engine.score;
      }
      this.emitPowerUpEvent({
        kind: "kept",
        powerUpId: offeredId,
        actorId: player.sessionId,
        actorName: player.name,
        actorColorIndex: player.colorIndex,
      });
    }
  }

  private resolvePowerUpTarget(caster: PlayerState, requestedId: string | undefined, powerUpId: PowerUpId): PlayerState | null {
    const isValid = (p: PlayerState | undefined): p is PlayerState =>
      Boolean(p && p.alive && p.sessionId !== caster.sessionId);

    if (requestedId) {
      const req = this.state.players.get(requestedId);
      if (isValid(req)) return req;
    }
    if (this.state.attackMode === "target" && caster.targetId) {
      const cur = this.state.players.get(caster.targetId);
      if (isValid(cur)) return cur;
    }
    const aliveOpponents: PlayerState[] = [];
    this.state.players.forEach((p) => {
      if (p.alive && p.sessionId !== caster.sessionId) aliveOpponents.push(p);
    });
    if (aliveOpponents.length === 0) return null;

    if (powerUpId === "swap") {
      // Target the leader in Everyone mode
      aliveOpponents.sort((a, b) => {
        if (b.score !== a.score) return b.score - a.score;
        if (b.linesCleared !== a.linesCleared) return b.linesCleared - a.linesCleared;
        return a.seatIndex - b.seatIndex;
      });
      return aliveOpponents[0];
    }
    return aliveOpponents[randomInt(0, aliveOpponents.length)];
  }

  private queueOverflowGarbage(caster: PlayerState, target: PlayerState, powerUpId: PowerUpId, now: number): void {
    const engine = this.engines.get(target.sessionId);
    if (!engine) return;
    const cols = MAPS[this.state.mapId as MapId].cols;
    const amp = this.getMapPowerUpParams();
    const overflowRows = amp.overflowRows;
    const gapCols: number[] = [];
    for (let i = 0; i < overflowRows; i++) {
      gapCols.push(randomInt(0, cols));
    }
    const entry: PendingGarbageEntry = {
      id: `g_${++this.garbageSeq}`,
      rows: overflowRows,
      gapCols,
      senderId: caster.sessionId,
      senderName: caster.name,
      senderColorIndex: caster.colorIndex,
      createdAt: now,
      readyAt: now + GARBAGE_WARNING_MS,
    };
    engine.queueGarbage(entry);
    this.syncPendingGarbage(target, engine);
    const targetClient = this.clients.find((c) => c.sessionId === target.sessionId);
    if (targetClient) {
      const msg: GarbageIncomingMessage = { entry, serverNow: now };
      targetClient.send("garbage_incoming", msg);
    }
    this.emitPowerUpEvent({
      kind: "overflow",
      powerUpId,
      actorId: caster.sessionId,
      actorName: caster.name,
      actorColorIndex: caster.colorIndex,
      targetId: target.sessionId,
      targetName: target.name,
      targetColorIndex: target.colorIndex,
      note: `+${overflowRows} rows`,
      amplified: amp.isUltra,
    });
  }

  private handleUsePowerUp(sessionId: string, requestedTargetId: string | undefined, now: number): void {
    if (this.state.phase !== "playing" || !this.state.powerUpsEnabled) return;
    const isSolo = this.state.initialPlayerCount <= 1;
    if (isSolo) return;

    const caster = this.state.players.get(sessionId);
    const casterEngine = this.engines.get(sessionId);
    if (!caster || !casterEngine || !caster.alive) return;
    if (!isPowerUpId(caster.heldPowerUp)) return;

    const powerUpId = caster.heldPowerUp;
    const def = POWERUPS[powerUpId];
    this.pruneExpiredEffects(caster, now);

    // Self power-ups
    if (def.target === "self") {
      caster.heldPowerUp = "";
      if (powerUpId === "slowmo") {
        if (this.consumeActiveEffect(caster, "surge")) {
          this.emitPowerUpEvent({
            kind: "cancelled",
            powerUpId: "slowmo",
            actorId: caster.sessionId,
            actorName: caster.name,
            actorColorIndex: caster.colorIndex,
            note: "Cancelled Surge",
          });
        } else {
          this.upsertActiveEffect(caster, "slowmo", now + this.getEffectDurationMs("slowmo"), caster.name);
          this.emitPowerUpEvent({
            kind: "used",
            powerUpId: "slowmo",
            actorId: caster.sessionId,
            actorName: caster.name,
            actorColorIndex: caster.colorIndex,
          });
        }
        return;
      }

      if (powerUpId === "shield") {
        const amp = this.getMapPowerUpParams();
        // Clutch block #1: cancel an incoming Board Swap telegraph targeting caster
        let cancelledSwapKey: string | null = null;
        for (const [key, swap] of this.pendingSwaps.entries()) {
          if (swap.targetId === caster.sessionId) {
            cancelledSwapKey = key;
            break;
          }
        }
        if (cancelledSwapKey) {
          const swap = this.pendingSwaps.get(cancelledSwapKey)!;
          this.pendingSwaps.delete(cancelledSwapKey);
          let nextSwap: PendingSwapEntry | null = null;
          for (const remaining of this.pendingSwaps.values()) {
            if (remaining.targetId === caster.sessionId) {
              if (!nextSwap || remaining.execAt < nextSwap.execAt) {
                nextSwap = remaining;
              }
            }
          }
          if (nextSwap) {
            caster.swapTelegraphEndsAt = nextSwap.execAt;
            caster.swapTelegraphFrom = this.state.players.get(nextSwap.casterId)?.name ?? "";
          } else {
            caster.swapTelegraphEndsAt = 0;
            caster.swapTelegraphFrom = "";
          }
          if (amp.shieldCharges > 1) {
            this.upsertActiveEffect(
              caster,
              "shield",
              now + this.getEffectDurationMs("shield"),
              caster.name,
              amp.shieldCharges - 1,
            );
          }
          const attacker = this.state.players.get(swap.casterId);
          this.emitPowerUpEvent({
            kind: "blocked",
            powerUpId: "shield",
            actorId: caster.sessionId,
            actorName: caster.name,
            actorColorIndex: caster.colorIndex,
            targetId: attacker?.sessionId,
            targetName: attacker?.name,
            targetColorIndex: attacker?.colorIndex,
            note: amp.shieldCharges > 1 ? `Blocked Swap · ${amp.shieldCharges - 1} left` : "Blocked Swap",
            amplified: amp.isUltra,
          });
          return;
        }

        // Clutch block #2: cancel the most recent incoming garbage packet within 250ms grace window
        for (let i = casterEngine.pendingGarbage.length - 1; i >= 0; i--) {
          const entry = casterEngine.pendingGarbage[i];
          if (now - entry.createdAt <= this.timings.shieldClutchGraceMs) {
            casterEngine.pendingGarbage.splice(i, 1);
            this.syncPendingGarbage(caster, casterEngine);
            const client = this.clients.find((c) => c.sessionId === caster.sessionId);
            if (client) this.sendBoardSync(client, casterEngine, "resync", now);
            if (amp.shieldCharges > 1) {
              this.upsertActiveEffect(
                caster,
                "shield",
                now + this.getEffectDurationMs("shield"),
                caster.name,
                amp.shieldCharges - 1,
              );
            }
            this.emitPowerUpEvent({
              kind: "blocked",
              powerUpId: "shield",
              actorId: caster.sessionId,
              actorName: caster.name,
              actorColorIndex: caster.colorIndex,
              targetId: entry.senderId,
              targetName: entry.senderName,
              targetColorIndex: entry.senderColorIndex,
              note: amp.shieldCharges > 1 ? `${entry.rows} rows · ${amp.shieldCharges - 1} left` : `${entry.rows} rows`,
              amplified: amp.isUltra,
            });
            return;
          }
        }

        // Otherwise hold active Shield (1 charge normal, 2 charges on Ultra maps)
        this.upsertActiveEffect(
          caster,
          "shield",
          now + this.getEffectDurationMs("shield"),
          caster.name,
          amp.shieldCharges,
        );
        this.emitPowerUpEvent({
          kind: "used",
          powerUpId: "shield",
          actorId: caster.sessionId,
          actorName: caster.name,
          actorColorIndex: caster.colorIndex,
          amplified: amp.isUltra,
        });
        return;
      }

      if (powerUpId === "sweep") {
        const amp = this.getMapPowerUpParams();
        const res = casterEngine.sweepBottomRows(amp.sweepRows);
        this.botControllers.get(caster.sessionId)?.clearPlan();
        this.syncPlayerFromEngine(caster, casterEngine);
        const client = this.clients.find((c) => c.sessionId === caster.sessionId);
        if (client) this.sendBoardSync(client, casterEngine, "resync", now);
        this.emitPowerUpEvent({
          kind: "used",
          powerUpId: "sweep",
          actorId: caster.sessionId,
          actorName: caster.name,
          actorColorIndex: caster.colorIndex,
          note: `-${res.sweptRows} rows`,
          amplified: amp.isUltra,
          sweepRows: res.sweptRows,
        });
        return;
      }
      return;
    }

    // Opponent-targeted power-ups
    const target = this.resolvePowerUpTarget(caster, requestedTargetId, powerUpId);
    if (!target) return;

    caster.heldPowerUp = "";
    this.pruneExpiredEffects(target, now);

    // Shield blocks any sabotage or Board Swap
    const targetShield = this.consumeShieldCharge(target);
    if (targetShield.blocked) {
      this.emitPowerUpEvent({
        kind: "blocked",
        powerUpId: "shield",
        actorId: target.sessionId,
        actorName: target.name,
        actorColorIndex: target.colorIndex,
        targetId: caster.sessionId,
        targetName: caster.name,
        targetColorIndex: caster.colorIndex,
        note: targetShield.remaining > 0 ? `Blocked ${def.name} · ${targetShield.remaining} left` : `Blocked ${def.name}`,
        amplified: this.getMapPowerUpParams().isUltra,
      });
      return;
    }

    if (powerUpId === "swap") {
      const swapId = `sw_${++this.swapSeq}`;
      const execAt = now + this.timings.swapTelegraphMs;
      this.pendingSwaps.set(swapId, {
        id: swapId,
        casterId: caster.sessionId,
        targetId: target.sessionId,
        execAt,
      });
      target.swapTelegraphEndsAt = execAt;
      target.swapTelegraphFrom = caster.name;
      this.emitPowerUpEvent({
        kind: "swap_telegraph",
        powerUpId: "swap",
        actorId: caster.sessionId,
        actorName: caster.name,
        actorColorIndex: caster.colorIndex,
        targetId: target.sessionId,
        targetName: target.name,
        targetColorIndex: target.colorIndex,
      });
      return;
    }

    if (powerUpId === "surge" && this.consumeActiveEffect(target, "slowmo")) {
      this.emitPowerUpEvent({
        kind: "cancelled",
        powerUpId: "surge",
        actorId: caster.sessionId,
        actorName: caster.name,
        actorColorIndex: caster.colorIndex,
        targetId: target.sessionId,
        targetName: target.name,
        targetColorIndex: target.colorIndex,
        note: "Cancelled Slow-Mo",
      });
      return;
    }

    // Anti-stunlock: if target already has an active sabotage or immunity window, overflow to garbage rows
    if (isSabotagePowerUp(powerUpId)) {
      const targetMods = resolveEffectModifiers(target.activeEffects, now, this.state.mapId as MapId);
      if (targetMods.hasActiveSabotage || now < target.debuffImmuneUntil) {
        this.queueOverflowGarbage(caster, target, powerUpId, now);
        return;
      }
      const dur = this.getEffectDurationMs(powerUpId);
      this.upsertActiveEffect(target, powerUpId, now + dur, caster.name);
      target.debuffImmuneUntil = now + dur + this.timings.debuffImmunityMs;
      this.emitPowerUpEvent({
        kind: "used",
        powerUpId,
        actorId: caster.sessionId,
        actorName: caster.name,
        actorColorIndex: caster.colorIndex,
        targetId: target.sessionId,
        targetName: target.name,
        targetColorIndex: target.colorIndex,
        amplified: this.getMapPowerUpParams().isUltra,
      });
    }
  }

  private cancelPendingSwapsForPlayer(sessionId: string, now: number): void {
    for (const [key, swap] of Array.from(this.pendingSwaps.entries())) {
      if (swap.casterId === sessionId || swap.targetId === sessionId) {
        this.pendingSwaps.delete(key);
        const target = this.state.players.get(swap.targetId);
        if (target && target.swapTelegraphEndsAt > 0) {
          target.swapTelegraphEndsAt = 0;
          target.swapTelegraphFrom = "";
        }
        // Refund caster if the target died/disconnected mid-telegraph
        if (swap.targetId === sessionId) {
          const caster = this.state.players.get(swap.casterId);
          if (caster && caster.alive) {
            this.refundSwapToCaster(caster, now);
          }
        }
      }
    }
  }

  private refundSwapToCaster(caster: PlayerState, now: number): void {
    if (!caster.heldPowerUp) {
      caster.heldPowerUp = "swap";
    } else {
      caster.pendingPowerUp = "swap";
      caster.pendingPowerUpExpiresAt = now + this.timings.pendingOfferMs;
    }
    this.emitPowerUpEvent({
      kind: "swap_refunded",
      powerUpId: "swap",
      actorId: caster.sessionId,
      actorName: caster.name,
      actorColorIndex: caster.colorIndex,
    });
  }

  private processPendingSwaps(now: number): void {
    for (const [key, swap] of Array.from(this.pendingSwaps.entries())) {
      if (now < swap.execAt) continue;
      this.pendingSwaps.delete(key);

      const caster = this.state.players.get(swap.casterId);
      const target = this.state.players.get(swap.targetId);
      if (target) {
        target.swapTelegraphEndsAt = 0;
        target.swapTelegraphFrom = "";
      }

      if (!caster || !caster.alive) continue;

      if (!target || !target.alive || !target.connected) {
        this.refundSwapToCaster(caster, now);
        continue;
      }

      this.pruneExpiredEffects(target, now);
      const swapShield = this.consumeShieldCharge(target);
      if (swapShield.blocked) {
        this.emitPowerUpEvent({
          kind: "blocked",
          powerUpId: "shield",
          actorId: target.sessionId,
          actorName: target.name,
          actorColorIndex: target.colorIndex,
          targetId: caster.sessionId,
          targetName: caster.name,
          targetColorIndex: caster.colorIndex,
          note: swapShield.remaining > 0 ? `Blocked Swap · ${swapShield.remaining} left` : "Blocked Swap",
          amplified: this.getMapPowerUpParams().isUltra,
        });
        continue;
      }

      const casterEngine = this.engines.get(caster.sessionId);
      const targetEngine = this.engines.get(target.sessionId);
      if (!casterEngine || !targetEngine) {
        this.refundSwapToCaster(caster, now);
        continue;
      }

      const amp = this.getMapPowerUpParams();
      BoardEngine.swapBoards(casterEngine, targetEngine, amp.swapSafetyClearRows);
      this.botControllers.get(caster.sessionId)?.clearPlan();
      this.botControllers.get(target.sessionId)?.clearPlan();
      this.syncPlayerFromEngine(caster, casterEngine);
      this.syncPlayerFromEngine(target, targetEngine);

      const casterClient = this.clients.find((c) => c.sessionId === caster.sessionId);
      const targetClient = this.clients.find((c) => c.sessionId === target.sessionId);
      if (casterClient) this.sendBoardSync(casterClient, casterEngine, "resync", now);
      if (targetClient) this.sendBoardSync(targetClient, targetEngine, "resync", now);

      this.emitPowerUpEvent({
        kind: "swap_done",
        powerUpId: "swap",
        actorId: caster.sessionId,
        actorName: caster.name,
        actorColorIndex: caster.colorIndex,
        targetId: target.sessionId,
        targetName: target.name,
        targetColorIndex: target.colorIndex,
      });
    }
  }
}

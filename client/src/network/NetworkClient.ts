import { Client, type Room } from "@colyseus/sdk";
import {
  KICK_CLOSE_CODE,
  ROOM_NAME,
  normalizeRoomCode,
  type AttackBannerMessage,
  type BoardSyncMessage,
  type EmoteMessage,
  type FlowDirection,
  type FlowPickMessage,
  type GarbageIncomingMessage,
  type ItemSpawnMessage,
  type KickPlayerMessage,
  type KickedMessage,
  type LockAckMessage,
  type MatchShowcaseMessage,
  type MatchStartMessage,
  type PieceLockMessage,
  type PiecePoseMessage,
  type PlayAgainMessage,
  type PlayAgainVote,
  type PlayerEliminatedMessage,
  type PlayerKickedMessage,
  type PowerUpEventMessage,
  type ReplacePowerUpMessage,
  type RoomStateView,
  type ServerClosingMessage,
  type SetTargetMessage,
  type SetVideoMessage,
  type SoundboardClipId,
  type SoundboardMessage,
  type SoundboardPlayMessage,
  type UsePowerUpMessage,
  type VoiceSignalMessage,
  type VoiceSignalRelayMessage,
  type VoiceStateMessage,
  type VoteMessage,
  type WelcomeMessage,
} from "@block-brawl/shared";
import {
  STORAGE_KEYS,
  getClientKey,
  getPlayerIdForRoom,
  getTabPlayerId,
  readSession,
  rememberRoomIdentity,
  rememberTabRoomPlayerId,
  removeSession,
  writeSession,
} from "../utils/storage.js";

export interface NetworkEvents {
  onStateChange: (state: RoomStateView) => void;
  onWelcome: (msg: WelcomeMessage) => void;
  onMatchStart: (msg: MatchStartMessage) => void;
  onBoardSync: (msg: BoardSyncMessage) => void;
  onLockAck: (msg: LockAckMessage) => void;
  onGarbageIncoming: (msg: GarbageIncomingMessage) => void;
  onAttackBanner: (msg: AttackBannerMessage) => void;
  onSoundboardPlay: (msg: SoundboardPlayMessage) => void;
  onItemSpawn: (msg: ItemSpawnMessage) => void;
  onPowerUpEvent: (msg: PowerUpEventMessage) => void;
  onPlayerEliminated: (msg: PlayerEliminatedMessage) => void;
  onPlayerKicked?: (msg: PlayerKickedMessage) => void;
  onMatchShowcase: (msg: MatchShowcaseMessage) => void;
  onVoiceSignal: (msg: VoiceSignalRelayMessage) => void;
  onDrop: (code: number) => void;
  onReconnect: () => void;
  onLeave: (code: number, serverClosed: boolean, reason: string) => void;
}

interface LastJoinParams {
  roomCode: string;
  name: string;
  videoId?: string;
  isSolo: boolean;
}

function waitMs(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

export function isRoomGoneError(err: unknown): boolean {
  const code = (err as { code?: number } | null)?.code;
  if (code === 522 || code === 4212 || code === 404) return true;
  const msg = err instanceof Error ? err.message : String(err ?? "");
  return /\b522\b|not found|disposed|is locked|already in progress|kicked/i.test(msg);
}

export function formatJoinError(err: unknown, fallback: string): string {
  const msg = err instanceof Error ? err.message : String(err ?? "");
  if (/kicked/i.test(msg)) {
    return "You were kicked from this room.";
  }
  if (/\b522\b|not found|disposed/i.test(msg)) {
    return "Room not found or has already ended. Check the code or create a new room.";
  }
  if (/already in progress/i.test(msg)) {
    return "That match is already in progress.";
  }
  if (/full/i.test(msg)) {
    return "That room is full (8 / 8 players).";
  }
  return msg || fallback;
}

export class NetworkClient {
  private readonly sdk: Client;
  private room: Room | null = null;
  private intentionalLeave = false;
  private serverClosed = false;
  private wasKicked = false;
  private serverCloseReason = "";
  private lastJoinParams: LastJoinParams | null = null;
  private keepaliveTimer: number | null = null;
  private pingCheckTimer: number | null = null;
  private lastRxAt = 0;
  private missedPongs = 0;
  private recovering = false;
  private readonly boundWakePing: () => void;
  public serverClockOffsetMs = 0;

  constructor() {
    const isViteDev = window.location.port === "5173";
    const wsProto = window.location.protocol === "https:" ? "wss:" : "ws:";
    const endpoint = isViteDev
      ? `${wsProto}//${window.location.hostname}:2567`
      : `${wsProto}//${window.location.host}`;
    this.sdk = new Client(endpoint);

    this.boundWakePing = () => {
      if (typeof document !== "undefined" && document.hidden) return;
      if (!this.room || this.recovering) return;
      if (Date.now() - this.lastRxAt > 4_000) {
        this.sendPingCheck();
      }
    };
    window.addEventListener("online", this.boundWakePing);
    document.addEventListener("visibilitychange", this.boundWakePing);
  }

  private sendPingCheck(): void {
    const room = this.room;
    if (!room || this.recovering) return;
    if (this.pingCheckTimer !== null) {
      window.clearTimeout(this.pingCheckTimer);
      this.pingCheckTimer = null;
    }
    const pingSentAt = Date.now();
    try {
      room.ping(() => {
        this.lastRxAt = Date.now();
        this.missedPongs = 0;
        if (this.pingCheckTimer !== null) {
          window.clearTimeout(this.pingCheckTimer);
          this.pingCheckTimer = null;
        }
      });
    } catch {
      return;
    }
    this.pingCheckTimer = window.setTimeout(() => {
      this.pingCheckTimer = null;
      if (!this.room || this.room !== room || this.recovering || this.intentionalLeave) return;
      if (this.lastRxAt >= pingSentAt) {
        this.missedPongs = 0;
        return;
      }
      this.missedPongs += 1;
      if (this.missedPongs >= 2) {
        // Zombie half-open WebSocket detected: force non-consented drop to trigger auto-reconnect + board_sync
        this.missedPongs = 0;
        void room.leave(false).catch(() => {});
      }
    }, 5_000);
  }

  private startKeepalive(): void {
    this.stopKeepalive();
    this.lastRxAt = Date.now();
    this.missedPongs = 0;
    this.keepaliveTimer = window.setInterval(() => {
      if (!this.room || this.recovering) return;
      this.sendPingCheck();
    }, 8_000);
  }

  private stopKeepalive(): void {
    if (this.keepaliveTimer !== null) {
      window.clearInterval(this.keepaliveTimer);
      this.keepaliveTimer = null;
    }
    if (this.pingCheckTimer !== null) {
      window.clearTimeout(this.pingCheckTimer);
      this.pingCheckTimer = null;
    }
    this.missedPongs = 0;
  }

  get currentRoom(): Room | null {
    return this.room;
  }

  get sessionId(): string {
    return this.room?.sessionId ?? "";
  }

  get roomCode(): string {
    return this.room?.roomId ?? "";
  }

  getLastRoomCode(): string {
    return this.lastJoinParams?.roomCode ?? "";
  }

  canRetryLastRoom(): boolean {
    return Boolean(this.lastJoinParams && !this.lastJoinParams.isSolo && this.lastJoinParams.roomCode);
  }

  wasExplicitServerClose(): boolean {
    return this.serverClosed;
  }

  wasKickedFromRoom(): boolean {
    return this.wasKicked;
  }

  async retryJoinLastRoom(events: NetworkEvents): Promise<Room> {
    if (!this.lastJoinParams || this.lastJoinParams.isSolo || !this.lastJoinParams.roomCode) {
      throw new Error("No previous room to rejoin.");
    }
    const { roomCode, name, videoId } = this.lastJoinParams;
    return this.joinRoom(roomCode, name, events, videoId);
  }

  serverNow(): number {
    return Date.now() + this.serverClockOffsetMs;
  }

  async createRoom(name: string, events: NetworkEvents, videoId?: string): Promise<Room> {
    this.intentionalLeave = false;
    this.serverClosed = false;
    this.wasKicked = false;
    this.serverCloseReason = "";
    this.recovering = false;
    const playerId = getTabPlayerId();
    const room = await this.sdk.create(ROOM_NAME, {
      name,
      playerId,
      profileKey: getClientKey(),
      videoId,
    });
    rememberRoomIdentity(room.roomId, playerId);
    this.lastJoinParams = { roomCode: room.roomId, name, videoId, isSolo: false };
    this.attachRoom(room, events);
    return room;
  }

  async createSoloRoom(name: string, events: NetworkEvents, videoId?: string): Promise<Room> {
    this.intentionalLeave = false;
    this.serverClosed = false;
    this.wasKicked = false;
    this.serverCloseReason = "";
    this.recovering = false;
    const playerId = getTabPlayerId();
    const room = await this.sdk.create(ROOM_NAME, {
      name,
      solo: true,
      playerId,
      profileKey: getClientKey(),
      videoId,
    });
    rememberRoomIdentity(room.roomId, playerId);
    this.lastJoinParams = { roomCode: room.roomId, name, videoId, isSolo: true };
    this.attachRoom(room, events);
    return room;
  }

  async joinRoom(
    code: string,
    name: string,
    events: NetworkEvents,
    videoId?: string,
  ): Promise<Room> {
    this.intentionalLeave = false;
    this.serverClosed = false;
    this.wasKicked = false;
    this.serverCloseReason = "";
    this.recovering = false;
    const normalizedCode = normalizeRoomCode(code);
    const playerId = getPlayerIdForRoom(normalizedCode);
    const room = await this.sdk.joinById(normalizedCode, {
      name,
      playerId,
      profileKey: getClientKey(),
      videoId,
    });
    rememberRoomIdentity(room.roomId, playerId);
    this.lastJoinParams = { roomCode: room.roomId, name, videoId, isSolo: false };
    this.attachRoom(room, events);
    return room;
  }

  async tryAutoReconnect(events: NetworkEvents): Promise<Room | null> {
    const token = readSession(STORAGE_KEYS.RECONNECT_TOKEN);
    if (!token) return null;

    this.intentionalLeave = false;
    this.serverClosed = false;
    this.wasKicked = false;
    this.serverCloseReason = "";
    try {
      const room = await this.sdk.reconnect(token);
      this.attachRoom(room, events);
      return room;
    } catch {
      removeSession(STORAGE_KEYS.RECONNECT_TOKEN);
      return null;
    }
  }

  private attachRoom(room: Room, events: NetworkEvents): void {
    this.room = room;
    room.reconnection.minUptime = 0;
    room.reconnection.minDelay = 300;
    room.reconnection.maxDelay = 2500;
    room.reconnection.maxRetries = 15;
    writeSession(STORAGE_KEYS.RECONNECT_TOKEN, room.reconnectionToken);
    this.startKeepalive();

    room.onStateChange((state) => {
      if (this.room !== room) return;
      this.lastRxAt = Date.now();
      this.missedPongs = 0;
      events.onStateChange(state as RoomStateView);
    });

    room.onMessage("welcome", (msg: WelcomeMessage) => {
      if (this.room !== room) return;
      this.lastRxAt = Date.now();
      this.missedPongs = 0;
      this.serverClockOffsetMs = msg.serverNow - Date.now();
      if (msg.playerId && msg.roomCode) {
        rememberTabRoomPlayerId(msg.roomCode, msg.playerId);
      }
      events.onWelcome(msg);
    });

    room.onMessage("match_start", (msg: MatchStartMessage) => {
      if (this.room !== room) return;
      this.lastRxAt = Date.now();
      this.missedPongs = 0;
      events.onMatchStart(msg);
    });

    room.onMessage("board_sync", (msg: BoardSyncMessage) => {
      if (this.room !== room) return;
      this.lastRxAt = Date.now();
      this.missedPongs = 0;
      this.serverClockOffsetMs = msg.serverNow - Date.now();
      events.onBoardSync(msg);
    });

    room.onMessage("lock_ack", (msg: LockAckMessage) => {
      if (this.room !== room) return;
      this.lastRxAt = Date.now();
      this.missedPongs = 0;
      events.onLockAck(msg);
    });

    room.onMessage("garbage_incoming", (msg: GarbageIncomingMessage) => {
      if (this.room !== room) return;
      this.lastRxAt = Date.now();
      this.missedPongs = 0;
      this.serverClockOffsetMs = msg.serverNow - Date.now();
      events.onGarbageIncoming(msg);
    });

    room.onMessage("attack_banner", (msg: AttackBannerMessage) => {
      if (this.room !== room) return;
      this.lastRxAt = Date.now();
      this.missedPongs = 0;
      events.onAttackBanner(msg);
    });

    room.onMessage("soundboard_play", (msg: SoundboardPlayMessage) => {
      if (this.room !== room) return;
      this.lastRxAt = Date.now();
      this.missedPongs = 0;
      events.onSoundboardPlay(msg);
    });

    room.onMessage("item_spawn", (msg: ItemSpawnMessage) => {
      if (this.room !== room) return;
      this.lastRxAt = Date.now();
      this.missedPongs = 0;
      events.onItemSpawn(msg);
    });

    room.onMessage("powerup_event", (msg: PowerUpEventMessage) => {
      if (this.room !== room) return;
      this.lastRxAt = Date.now();
      this.missedPongs = 0;
      events.onPowerUpEvent(msg);
    });

    room.onMessage("player_eliminated", (msg: PlayerEliminatedMessage) => {
      if (this.room !== room) return;
      this.lastRxAt = Date.now();
      this.missedPongs = 0;
      events.onPlayerEliminated(msg);
    });

    room.onMessage("match_showcase", (msg: MatchShowcaseMessage) => {
      if (this.room !== room) return;
      this.lastRxAt = Date.now();
      this.missedPongs = 0;
      events.onMatchShowcase(msg);
    });

    room.onMessage("voice_signal", (msg: VoiceSignalRelayMessage) => {
      if (this.room !== room) return;
      this.lastRxAt = Date.now();
      this.missedPongs = 0;
      events.onVoiceSignal(msg);
    });

    room.onMessage("kicked", (msg: KickedMessage) => {
      if (this.room !== room) return;
      this.wasKicked = true;
      this.serverClosed = true;
      this.serverCloseReason = msg?.reason || "You were kicked from the room by the host.";
      this.lastJoinParams = null;
      removeSession(STORAGE_KEYS.RECONNECT_TOKEN);
    });

    room.onMessage("player_kicked", (msg: PlayerKickedMessage) => {
      if (this.room !== room) return;
      this.lastRxAt = Date.now();
      this.missedPongs = 0;
      events.onPlayerKicked?.(msg);
    });

    room.onMessage("server_closing", (msg: ServerClosingMessage) => {
      if (this.room !== room) return;
      this.serverClosed = true;
      this.serverCloseReason =
        msg?.reason || "The server restarted or was closed by the host. Create or join a room again.";
    });

    room.onDrop((code) => {
      if (this.room !== room || this.serverClosed || this.wasKicked || code === KICK_CLOSE_CODE || this.intentionalLeave) return;
      events.onDrop(code);
    });

    room.onReconnect(() => {
      if (this.room !== room) return;
      if (room.reconnectionToken) {
        writeSession(STORAGE_KEYS.RECONNECT_TOKEN, room.reconnectionToken);
      }
      this.startKeepalive();
      events.onReconnect();
    });

    room.onLeave((code) => {
      if (this.room !== room) return;
      this.stopKeepalive();
      const wasIntentional = this.intentionalLeave;
      const savedToken = room.reconnectionToken || readSession(STORAGE_KEYS.RECONNECT_TOKEN) || "";
      const joinParams = this.lastJoinParams;
      this.room = null;

      if (code === KICK_CLOSE_CODE) {
        this.wasKicked = true;
        this.serverClosed = true;
        this.lastJoinParams = null;
        removeSession(STORAGE_KEYS.RECONNECT_TOKEN);
        if (!this.serverCloseReason) {
          this.serverCloseReason = "You were kicked from the room by the host.";
        }
      }

      if (wasIntentional) {
        this.lastJoinParams = null;
        removeSession(STORAGE_KEYS.RECONNECT_TOKEN);
        return;
      }

      if (
        !this.serverClosed &&
        !this.wasKicked &&
        code !== 1000 &&
        code !== 4000 &&
        joinParams &&
        !joinParams.isSolo &&
        !this.recovering
      ) {
        events.onDrop(code);
        void this.attemptFallbackRecovery(savedToken, joinParams, events, code);
        return;
      }

      const wasServerClosed = this.serverClosed || (code !== 1000 && code !== 4000);
      const reason =
        this.serverCloseReason || "Connection lost. The server may have restarted or closed.";
      removeSession(STORAGE_KEYS.RECONNECT_TOKEN);
      events.onLeave(code, wasServerClosed, reason);
    });
  }

  private async attemptFallbackRecovery(
    savedToken: string,
    joinParams: LastJoinParams,
    events: NetworkEvents,
    code: number,
  ): Promise<void> {
    this.recovering = true;

    const finishSuccess = (recovered: Room) => {
      if (this.intentionalLeave) {
        this.recovering = false;
        void recovered.leave(true).catch(() => {});
        return;
      }
      this.recovering = false;
      this.serverClosed = false;
      this.serverCloseReason = "";
      rememberRoomIdentity(recovered.roomId, getPlayerIdForRoom(joinParams.roomCode));
      this.attachRoom(recovered, events);
      events.onReconnect();
    };

    try {
      if (savedToken) {
        try {
          const recovered = await this.sdk.reconnect(savedToken);
          finishSuccess(recovered);
          return;
        } catch {
          // Fall through to joinById returning-participant recovery
        }
      }

      let roomGone = false;
      const delays = [1000, 1500];
      for (const delayMs of delays) {
        if (this.intentionalLeave || this.serverClosed) {
          this.recovering = false;
          return;
        }
        await waitMs(delayMs);
        if (this.intentionalLeave || this.serverClosed) {
          this.recovering = false;
          return;
        }
        try {
          const playerId = getPlayerIdForRoom(joinParams.roomCode);
          const recovered = await this.sdk.joinById(joinParams.roomCode, {
            name: joinParams.name,
            playerId,
            profileKey: getClientKey(),
            videoId: joinParams.videoId,
          });
          finishSuccess(recovered);
          return;
        } catch (err: unknown) {
          if (isRoomGoneError(err)) {
            roomGone = true;
            break;
          }
          // Retry once more or surface modal
        }
      }
      if (roomGone) {
        this.lastJoinParams = null;
      }
    } finally {
      if (this.recovering) {
        this.recovering = false;
      }
    }

    if (this.intentionalLeave) return;
    removeSession(STORAGE_KEYS.RECONNECT_TOKEN);
    const reason =
      this.serverCloseReason ||
      (this.lastJoinParams === null
        ? "This room has ended. Create a new room or join another code."
        : "Connection lost and the room could not be reached. The server may have restarted or the room ended.");
    events.onLeave(code, true, reason);
  }

  async leaveRoom(): Promise<void> {
    this.intentionalLeave = true;
    this.wasKicked = false;
    this.recovering = false;
    this.stopKeepalive();
    this.lastJoinParams = null;
    const room = this.room;
    this.room = null;
    removeSession(STORAGE_KEYS.RECONNECT_TOKEN);
    if (room) {
      const leaveTask = Promise.resolve()
        .then(() => room.leave(true))
        .catch(() => undefined);
      await Promise.race([leaveTask, waitMs(600)]);
      try {
        room.removeAllListeners?.();
      } catch {
        // ignore
      }
    }
  }

  sendReady(ready: boolean): void {
    this.room?.send("ready", { ready });
  }

  sendVote(msg: VoteMessage): void {
    this.room?.send("vote", msg);
  }

  sendFlowPick(direction: FlowDirection): void {
    const msg: FlowPickMessage = { direction };
    this.room?.send("flow_pick", msg);
  }

  sendStartSoloNow(): void {
    this.room?.send("start_solo_now");
  }

  sendPiecePose(msg: PiecePoseMessage): void {
    this.room?.send("piece_pose", msg);
  }

  sendPieceLock(msg: PieceLockMessage): void {
    this.room?.send("piece_lock", msg);
  }

  sendSetTarget(targetId: string): void {
    const msg: SetTargetMessage = { targetId };
    this.room?.send("set_target", msg);
  }

  sendUsePowerUp(targetId?: string): void {
    const msg: UsePowerUpMessage = targetId ? { targetId } : {};
    this.room?.send("use_powerup", msg);
  }

  sendReplacePowerUp(accept: boolean): void {
    const msg: ReplacePowerUpMessage = { accept };
    this.room?.send("replace_powerup", msg);
  }

  sendSoundboard(clipId: SoundboardClipId): void {
    const msg: SoundboardMessage = { clipId };
    this.room?.send("soundboard", msg);
  }

  sendSetVideo(videoId: string): void {
    const msg: SetVideoMessage = { videoId };
    this.room?.send("set_video", msg);
  }

  sendProfileKey(profileKey: string): void {
    this.room?.send("set_profile_key", { profileKey });
  }

  sendEmote(emoteId: number): void {
    const msg: EmoteMessage = { emoteId };
    this.room?.send("emote", msg);
  }

  sendPlayAgain(vote: PlayAgainVote): void {
    const msg: PlayAgainMessage = { vote };
    this.room?.send("play_again", msg);
  }

  sendVoiceState(msg: VoiceStateMessage): void {
    this.room?.send("voice_state", msg);
  }

  sendVoiceSignal(msg: VoiceSignalMessage): void {
    this.room?.send("voice_signal", msg);
  }

  sendKickPlayer(targetSessionId: string): void {
    const msg: KickPlayerMessage = { targetSessionId };
    this.room?.send("kick_player", msg);
  }
}

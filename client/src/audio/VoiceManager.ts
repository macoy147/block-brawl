import type {
  RoomStateView,
  VoiceSignalMessage,
  VoiceSignalRelayMessage,
  VoiceStateMessage,
} from "@block-brawl/shared";
import { STORAGE_KEYS, readLocal, writeLocal } from "../utils/storage.js";

export type VoiceMode = "open" | "ptt";

export interface VoiceUiSnapshot {
  joined: boolean;
  muted: boolean;
  speaking: boolean;
  mode: VoiceMode;
  pttActive: boolean;
  volume: number;
  deafened: boolean;
  error: string;
  peerCount: number;
}

export interface VoiceManagerCallbacks {
  sendVoiceState: (msg: VoiceStateMessage) => void;
  sendVoiceSignal: (msg: VoiceSignalMessage) => void;
  onUiChange: (snap: VoiceUiSnapshot) => void;
  getAudioContext?: () => AudioContext | null;
}

interface PeerEntry {
  sessionId: string;
  pc: RTCPeerConnection;
  polite: boolean;
  makingOffer: boolean;
  ignoreOffer: boolean;
  pendingIce: RTCIceCandidateInit[];
  audioEl: HTMLAudioElement;
  iceRestartAttempted: boolean;
  disconnectedSince: number;
  recoveryAttempts: number;
  lastRecoveryAt: number;
  negotiateTimer: number | null;
}

const RTC_ICE_SERVERS: RTCIceServer[] = [
  { urls: "stun:stun.l.google.com:19302" },
  { urls: "stun:stun1.l.google.com:19302" },
  { urls: "stun:stun.cloudflare.com:3478" },
];

const VAD_POLL_MS = 200;
const VAD_RMS_THRESHOLD = 0.038;
const VAD_HOLD_MS = 450;
const VOICE_STATE_MIN_GAP_MS = 350;
const VOICE_MAX_BITRATE_BPS = 32_000;

export function computeEffectiveVoiceMuted(
  joined: boolean,
  mode: VoiceMode,
  openMuted: boolean,
  pttActive: boolean,
): boolean {
  if (!joined) return true;
  if (mode === "ptt") return !pttActive;
  return openMuted;
}

export function computePeerOutputMuted(
  deafened: boolean,
  peerMuted: boolean,
  volume: number,
): boolean {
  return deafened || peerMuted || volume <= 0;
}

/** Deterministic tie-breaker so exactly one peer in every pair is polite. */
export function isPolitePeer(mySessionId: string, peerSessionId: string): boolean {
  return mySessionId > peerSessionId;
}

/**
 * Lightweight WebRTC peer-to-peer voice chat manager for 2–8 player rooms.
 * Supports both Open Mic (mute/unmute toggle) and Push-to-Talk (hold V or Talk button).
 * Uses the Colyseus room purely for signaling (SDP/ICE) and speaking indicators.
 */
export class VoiceManager {
  private readonly callbacks: VoiceManagerCallbacks;
  private mode: VoiceMode = "open";
  private volume = 0.9;
  private deafened = false;

  private mySessionId = "";
  private localStream: MediaStream | null = null;
  private micJoined = false;
  private joinPromise: Promise<boolean> | null = null;
  private joinGen = 0;
  private openMuted = false;
  private pttActive = false;
  private pttPendingAfterJoin = false;
  private speaking = false;
  private error = "";

  private peers = new Map<string, PeerEntry>();
  private mutedPeers = new Set<string>();
  private lastRoomState: RoomStateView | null = null;
  private healthTimer: number | null = null;

  private vadCtx: AudioContext | null = null;
  private vadOwnsCtx = false;
  private vadAnalyser: AnalyserNode | null = null;
  private vadSource: MediaStreamAudioSourceNode | null = null;
  private vadTimer: number | null = null;
  private vadBuf: Uint8Array<ArrayBuffer> | null = null;
  private lastLoudAt = 0;

  private lastSentSig = "";
  private lastSpeakingSentAt = 0;
  private lastDesiredPeersSig = "";

  constructor(callbacks: VoiceManagerCallbacks) {
    this.callbacks = callbacks;

    const savedMode = readLocal(STORAGE_KEYS.VOICE_MODE);
    if (savedMode === "open" || savedMode === "ptt") {
      this.mode = savedMode;
    }
    const savedVol = readLocal(STORAGE_KEYS.VOICE_VOL);
    if (savedVol !== null) {
      const parsed = Number(savedVol);
      if (Number.isFinite(parsed)) {
        this.volume = Math.max(0, Math.min(1, parsed));
      }
    }
    const savedDeafen = readLocal(STORAGE_KEYS.VOICE_DEAFEN);
    if (savedDeafen === "1") {
      this.deafened = true;
    }
  }

  getMode(): VoiceMode {
    return this.mode;
  }

  getVolume(): number {
    return this.volume;
  }

  isDeafened(): boolean {
    return this.deafened;
  }

  isJoined(): boolean {
    return this.micJoined;
  }

  isEffectivelyMuted(): boolean {
    return computeEffectiveVoiceMuted(this.micJoined, this.mode, this.openMuted, this.pttActive);
  }

  isPeerMuted(sessionId: string): boolean {
    return this.mutedPeers.has(sessionId);
  }

  getSnapshot(): VoiceUiSnapshot {
    const muted = this.isEffectivelyMuted();
    return {
      joined: this.micJoined,
      muted,
      speaking: this.micJoined && !muted && this.speaking,
      mode: this.mode,
      pttActive: this.micJoined && this.mode === "ptt" && this.pttActive,
      volume: this.volume,
      deafened: this.deafened,
      error: this.error,
      peerCount: this.peers.size,
    };
  }

  private emitUi(): void {
    this.callbacks.onUiChange(this.getSnapshot());
  }

  sendCurrentState(force = false): void {
    const muted = this.isEffectivelyMuted();
    const speaking = this.micJoined && !muted && this.speaking;
    const sig = `${this.micJoined}|${muted}|${speaking}`;
    if (!force && sig === this.lastSentSig) return;
    const now = performance.now();
    // Rate-limit speaking-only flickers so we never spam Colyseus state patches
    const prevParts = this.lastSentSig.split("|");
    const onlySpeakingChanged =
      !force &&
      prevParts.length === 3 &&
      prevParts[0] === String(this.micJoined) &&
      prevParts[1] === String(muted);
    if (onlySpeakingChanged && now - this.lastSpeakingSentAt < VOICE_STATE_MIN_GAP_MS) {
      return;
    }
    if (onlySpeakingChanged) {
      this.lastSpeakingSentAt = now;
    }
    this.lastSentSig = sig;
    this.callbacks.sendVoiceState({ joined: this.micJoined, muted, speaking });
  }

  private applyLocalTrackEnabled(): void {
    const enabled = !this.isEffectivelyMuted();
    if (this.localStream) {
      for (const track of this.localStream.getAudioTracks()) {
        track.enabled = enabled;
      }
    }
    if (!enabled && this.speaking) {
      this.speaking = false;
    }
  }

  async joinMic(): Promise<boolean> {
    this.unlockPlayback();
    this.error = "";

    if (this.micJoined && this.localStream) {
      this.openMuted = false;
      this.applyLocalTrackEnabled();
      this.sendCurrentState(true);
      this.emitUi();
      return true;
    }

    if (this.joinPromise) {
      return this.joinPromise;
    }

    if (typeof window !== "undefined" && window.isSecureContext === false) {
      this.error = "Microphone requires HTTPS (use the online link or localhost).";
      this.emitUi();
      return false;
    }

    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      this.error = "Microphone is not available in this browser.";
      this.emitUi();
      return false;
    }

    if (typeof RTCPeerConnection === "undefined") {
      this.error = "Voice chat (WebRTC) is not supported in this browser.";
      this.emitUi();
      return false;
    }

    const myGen = ++this.joinGen;
    const task = (async (): Promise<boolean> => {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          },
          video: false,
        });

        // If leaveMic()/disconnectAll() ran while waiting for permission, stop immediately
        if (myGen !== this.joinGen) {
          for (const track of stream.getTracks()) {
            try {
              track.stop();
            } catch {
              // ignore
            }
          }
          return false;
        }

        for (const track of stream.getAudioTracks()) {
          track.onended = () => {
            if (this.localStream === stream) {
              this.leaveMic();
              this.error = "Microphone disconnected.";
              this.emitUi();
            }
          };
        }

        this.localStream = stream;
        this.micJoined = true;
        this.openMuted = false;
        if (this.mode === "ptt") {
          this.pttActive = this.pttPendingAfterJoin;
        } else {
          this.pttActive = false;
        }
        this.pttPendingAfterJoin = false;
        this.applyLocalTrackEnabled();
        this.startVad(stream);

        // Attach local audio track to any already-open peer connections
        await this.attachLocalTrackToAllPeers();

        if (this.lastRoomState && this.mySessionId) {
          this.syncRoomPeers(this.lastRoomState, this.mySessionId);
        }

        this.sendCurrentState(true);
        this.emitUi();
        return true;
      } catch (err: unknown) {
        if (myGen !== this.joinGen) {
          return false;
        }
        this.pttPendingAfterJoin = false;
        const name = err instanceof Error ? err.name : "";
        if (name === "NotAllowedError" || name === "PermissionDeniedError") {
          this.error = "Mic permission denied. Allow microphone access in your browser settings.";
        } else if (name === "NotFoundError" || name === "DevicesNotFoundError") {
          this.error = "No microphone detected on this device.";
        } else if (name === "NotReadableError" || name === "TrackStartError") {
          this.error = "Microphone is busy in another app.";
        } else {
          this.error = "Could not start microphone.";
        }
        this.emitUi();
        return false;
      } finally {
        if (myGen === this.joinGen) {
          this.joinPromise = null;
        }
      }
    })();
    this.joinPromise = task;
    return task;
  }

  leaveMic(): void {
    this.joinGen += 1;
    this.joinPromise = null;
    this.pttPendingAfterJoin = false;
    this.stopVad();
    if (this.localStream) {
      for (const track of this.localStream.getTracks()) {
        try {
          track.onended = null;
          track.stop();
        } catch {
          // ignore
        }
      }
      this.localStream = null;
    }
    this.micJoined = false;
    this.openMuted = false;
    this.pttActive = false;
    this.speaking = false;
    this.error = "";

    // Keep receiving remote speakers even after muting/leaving our own mic
    for (const entry of this.peers.values()) {
      for (const sender of entry.pc.getSenders()) {
        if (sender.track && sender.track.kind === "audio") {
          void sender.replaceTrack(null).catch(() => {});
        }
      }
    }

    if (this.lastRoomState && this.mySessionId) {
      this.lastDesiredPeersSig = "";
      this.syncRoomPeers(this.lastRoomState, this.mySessionId);
    }

    this.sendCurrentState(true);
    this.emitUi();
  }

  resetPeerSyncCache(): void {
    this.lastDesiredPeersSig = "";
  }

  async toggleMic(): Promise<void> {
    this.unlockPlayback();
    if (!this.micJoined) {
      await this.joinMic();
      return;
    }
    if (this.mode === "open") {
      this.openMuted = !this.openMuted;
      this.applyLocalTrackEnabled();
      this.sendCurrentState();
      this.emitUi();
    } else {
      // In Push-to-Talk mode, clicking the mic toggle enables/disables PTT mic access
      this.leaveMic();
    }
  }

  setMode(mode: VoiceMode): void {
    if (this.mode === mode) return;
    this.mode = mode;
    writeLocal(STORAGE_KEYS.VOICE_MODE, mode);
    this.pttActive = false;
    this.pttPendingAfterJoin = false;
    this.error = "";
    if (mode === "open") {
      this.openMuted = false;
    }
    this.applyLocalTrackEnabled();
    this.sendCurrentState();
    this.emitUi();
  }

  setPttPressed(pressed: boolean): void {
    if (this.mode !== "ptt") return;
    if (pressed) {
      this.unlockPlayback();
      if (!this.micJoined) {
        this.pttPendingAfterJoin = true;
        void this.joinMic();
        return;
      }
      if (this.pttActive) return;
      this.pttActive = true;
    } else {
      this.pttPendingAfterJoin = false;
      if (!this.pttActive) return;
      this.pttActive = false;
    }
    this.applyLocalTrackEnabled();
    this.sendCurrentState();
    this.emitUi();
  }

  setVolume(vol: number): void {
    const clamped = Math.max(0, Math.min(1, Number.isFinite(vol) ? vol : 0.9));
    this.volume = clamped;
    writeLocal(STORAGE_KEYS.VOICE_VOL, String(clamped));
    this.applyAllRemoteAudioPrefs();
    this.emitUi();
  }

  setDeafened(deafened: boolean): void {
    this.deafened = Boolean(deafened);
    writeLocal(STORAGE_KEYS.VOICE_DEAFEN, this.deafened ? "1" : "0");
    this.applyAllRemoteAudioPrefs();
    this.emitUi();
  }

  togglePeerMute(sessionId: string): void {
    if (this.mutedPeers.has(sessionId)) {
      this.mutedPeers.delete(sessionId);
    } else {
      this.mutedPeers.add(sessionId);
    }
    const entry = this.peers.get(sessionId);
    if (entry) {
      entry.audioEl.muted = computePeerOutputMuted(
        this.deafened,
        this.mutedPeers.has(sessionId),
        this.volume,
      );
    }
    this.emitUi();
  }

  unlockPlayback(): void {
    for (const entry of this.peers.values()) {
      if (entry.audioEl.srcObject && entry.audioEl.paused) {
        void entry.audioEl.play().catch(() => {});
      }
    }
  }

  private applyAllRemoteAudioPrefs(): void {
    for (const [sid, entry] of this.peers) {
      entry.audioEl.volume = this.volume;
      entry.audioEl.muted = computePeerOutputMuted(
        this.deafened,
        this.mutedPeers.has(sid),
        this.volume,
      );
    }
  }

  private startVad(stream: MediaStream): void {
    this.stopVad();
    if (typeof window === "undefined") return;

    try {
      // Reuse the game's existing AudioContext to avoid opening a second OS audio stream
      const sharedCtx = this.callbacks.getAudioContext?.() ?? null;
      let ctx: AudioContext | null = sharedCtx;
      let ownsCtx = false;
      if (!ctx) {
        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!AudioCtx) return;
        ctx = new AudioCtx();
        ownsCtx = true;
      }
      if (ctx.state === "suspended") {
        void ctx.resume().catch(() => {});
      }
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      source.connect(analyser);

      this.vadCtx = ctx;
      this.vadOwnsCtx = ownsCtx;
      this.vadSource = source;
      this.vadAnalyser = analyser;
      this.vadBuf = new Uint8Array(new ArrayBuffer(analyser.fftSize));
      this.lastLoudAt = 0;

      this.vadTimer = window.setInterval(() => {
        if (!this.vadAnalyser || !this.vadBuf) return;
        const muted = this.isEffectivelyMuted();
        if (muted) {
          if (this.speaking) {
            this.speaking = false;
            this.sendCurrentState();
            this.emitUi();
          }
          return;
        }
        this.vadAnalyser.getByteTimeDomainData(this.vadBuf);
        let sumSq = 0;
        for (let i = 0; i < this.vadBuf.length; i++) {
          const sample = (this.vadBuf[i] - 128) / 128;
          sumSq += sample * sample;
        }
        const rms = Math.sqrt(sumSq / this.vadBuf.length);
        const now = performance.now();
        if (rms >= VAD_RMS_THRESHOLD) {
          this.lastLoudAt = now;
        }
        const nextSpeaking = now - this.lastLoudAt <= VAD_HOLD_MS && this.lastLoudAt > 0;
        if (nextSpeaking !== this.speaking) {
          this.speaking = nextSpeaking;
          this.sendCurrentState();
          this.emitUi();
        }
      }, VAD_POLL_MS);
    } catch {
      // VAD is strictly optional — voice audio still streams without it
    }
  }

  private stopVad(): void {
    if (this.vadTimer !== null) {
      window.clearInterval(this.vadTimer);
      this.vadTimer = null;
    }
    try {
      this.vadSource?.disconnect();
    } catch {
      // ignore
    }
    try {
      this.vadAnalyser?.disconnect();
    } catch {
      // ignore
    }
    if (this.vadCtx && this.vadOwnsCtx) {
      void this.vadCtx.close().catch(() => {});
    }
    this.vadCtx = null;
    this.vadOwnsCtx = false;
    this.vadSource = null;
    this.vadAnalyser = null;
    this.vadBuf = null;
  }

  syncRoomPeers(state: RoomStateView | null, mySessionId: string): void {
    this.lastRoomState = state;
    if (!state || state.isSoloRoom || !mySessionId) {
      if (this.peers.size > 0 || this.micJoined) {
        this.disconnectAll(false);
      }
      this.lastDesiredPeersSig = "";
      return;
    }

    if (this.mySessionId && this.mySessionId !== mySessionId) {
      for (const sid of Array.from(this.peers.keys())) {
        this.closePeer(sid);
      }
      this.lastDesiredPeersSig = "";
    }
    this.mySessionId = mySessionId;
    const desiredIds: string[] = [];
    state.players.forEach((p) => {
      if (p.connected && p.sessionId !== mySessionId && (this.micJoined || p.voiceJoined)) {
        desiredIds.push(p.sessionId);
      }
    });
    desiredIds.sort();
    const desiredSig = `${mySessionId}|${this.micJoined}|${desiredIds.join(",")}`;
    if (desiredSig === this.lastDesiredPeersSig) {
      return;
    }
    this.lastDesiredPeersSig = desiredSig;

    const desired = new Set<string>(desiredIds);
    let changed = false;
    for (const sid of Array.from(this.peers.keys())) {
      if (!desired.has(sid)) {
        this.closePeer(sid);
        changed = true;
      }
    }

    for (const sid of desired) {
      if (!this.peers.has(sid)) {
        this.ensurePeer(sid);
        changed = true;
      }
    }

    this.syncHealthWatchdog();
    if (changed) {
      this.emitUi();
    }
  }

  private syncHealthWatchdog(): void {
    if (typeof window === "undefined") return;
    if (this.peers.size > 0 && this.healthTimer === null) {
      this.healthTimer = window.setInterval(() => {
        this.ensureHealthyPlayback();
      }, 4_000);
    } else if (this.peers.size === 0 && this.healthTimer !== null) {
      window.clearInterval(this.healthTimer);
      this.healthTimer = null;
    }
  }

  /**
   * Re-unlocks paused remote <audio> elements, resumes suspended AudioContext,
   * re-applies volume/mute prefs, and recovers any failed/stale peer connections.
   */
  ensureHealthyPlayback(): void {
    if (this.vadCtx && this.vadCtx.state === "suspended") {
      void this.vadCtx.resume().catch(() => {});
    }
    this.applyAllRemoteAudioPrefs();
    this.unlockPlayback();

    const now = Date.now();
    for (const [sid, entry] of Array.from(this.peers.entries())) {
      const conn = entry.pc.connectionState;
      const ice = entry.pc.iceConnectionState;
      if (conn === "failed" || ice === "failed" || conn === "closed") {
        this.recoverPeer(sid);
      } else if (entry.disconnectedSince > 0 && now - entry.disconnectedSince >= 4_000) {
        this.recoverPeer(sid);
      }
    }
  }

  /**
   * Rebuilds all peer RTCPeerConnections while keeping local mic stream,
   * mute/PTT state, and VAD active (used after room reconnects).
   */
  rebuildPeers(): void {
    for (const sid of Array.from(this.peers.keys())) {
      this.closePeer(sid);
    }
    this.lastDesiredPeersSig = "";
    if (this.lastRoomState && this.mySessionId) {
      this.syncRoomPeers(this.lastRoomState, this.mySessionId);
    }
    this.syncHealthWatchdog();
    this.emitUi();
  }

  private recoverPeer(peerSessionId: string): void {
    const existing = this.peers.get(peerSessionId);
    if (!existing) return;
    const now = Date.now();
    if (existing.recoveryAttempts >= 3 || now - existing.lastRecoveryAt < 3_000) {
      return;
    }
    const nextAttempts = existing.recoveryAttempts + 1;
    this.closePeer(peerSessionId);
    const fresh = this.ensurePeer(peerSessionId, false);
    fresh.recoveryAttempts = nextAttempts;
    fresh.lastRecoveryAt = now;
    this.syncHealthWatchdog();
  }

  private handlePeerConnectionHealth(entry: PeerEntry): void {
    const conn = entry.pc.connectionState;
    const ice = entry.pc.iceConnectionState;
    if (conn === "connected" || ice === "connected" || ice === "completed") {
      entry.disconnectedSince = 0;
      entry.iceRestartAttempted = false;
      entry.recoveryAttempts = 0;
      return;
    }
    if (conn === "disconnected" || ice === "disconnected") {
      if (!entry.disconnectedSince) {
        entry.disconnectedSince = Date.now();
      }
      return;
    }
    if (conn === "failed" || ice === "failed") {
      if (!entry.iceRestartAttempted) {
        entry.iceRestartAttempted = true;
        try {
          entry.pc.restartIce();
        } catch {
          // ignore
        }
        this.scheduleNegotiation(entry);
      } else {
        this.recoverPeer(entry.sessionId);
      }
    }
  }

  private async attachLocalTrackToAllPeers(): Promise<void> {
    const track = this.localStream?.getAudioTracks()[0];
    if (!track) return;
    for (const entry of this.peers.values()) {
      await this.attachLocalTrackToPeer(entry, track);
    }
  }

  private capSenderBitrate(sender: RTCRtpSender): void {
    try {
      const params = sender.getParameters();
      if (!params.encodings || params.encodings.length === 0) {
        params.encodings = [{}];
      }
      params.encodings[0].maxBitrate = VOICE_MAX_BITRATE_BPS;
      void sender.setParameters(params).catch(() => {});
    } catch {
      // Optional optimization; ignore unsupported browsers
    }
  }

  private scheduleNegotiation(entry: PeerEntry): void {
    const pc = entry.pc;
    if (entry.makingOffer || pc.signalingState === "closed") return;
    if (entry.negotiateTimer !== null) return;
    // Coalesce bursty track/direction changes into a single clean SDP offer
    entry.negotiateTimer = window.setTimeout(async () => {
      entry.negotiateTimer = null;
      if (
        entry.makingOffer ||
        pc.signalingState === "closed" ||
        !this.peers.has(entry.sessionId)
      ) {
        return;
      }
      try {
        entry.makingOffer = true;
        await pc.setLocalDescription();
        if (pc.localDescription?.sdp) {
          this.callbacks.sendVoiceSignal({
            toSessionId: entry.sessionId,
            kind: "offer",
            sdp: pc.localDescription.sdp,
          });
        }
      } catch {
        // Ignore transient negotiation race; polite glare handling resolves it
      } finally {
        entry.makingOffer = false;
      }
    }, 90);
  }

  private async attachLocalTrackToPeer(entry: PeerEntry, track: MediaStreamTrack): Promise<void> {
    const audioTransceiver = entry.pc
      .getTransceivers()
      .find(
        (t) =>
          t.currentDirection !== "stopped" &&
          (t.sender?.track?.kind === "audio" || t.receiver?.track?.kind === "audio"),
      );
    if (audioTransceiver) {
      const needsRenegotiation =
        audioTransceiver.currentDirection !== "sendrecv" &&
        audioTransceiver.currentDirection !== "sendonly";
      if (audioTransceiver.direction === "recvonly") {
        audioTransceiver.direction = "sendrecv";
      } else if (audioTransceiver.direction === "inactive") {
        audioTransceiver.direction = "sendonly";
      }
      await audioTransceiver.sender.replaceTrack(track);
      this.capSenderBitrate(audioTransceiver.sender);
      if (needsRenegotiation) {
        this.scheduleNegotiation(entry);
      }
      return;
    }
    const sender = entry.pc.addTrack(track, this.localStream!);
    this.capSenderBitrate(sender);
  }

  private ensurePeer(peerSessionId: string, forIncomingOffer = false): PeerEntry {
    const existing = this.peers.get(peerSessionId);
    if (existing) return existing;

    const audioEl = document.createElement("audio");
    audioEl.autoplay = true;
    audioEl.setAttribute("playsinline", "true");
    // Use off-screen styling instead of display:none so mobile/desktop browsers never suspend audio
    audioEl.className = "voice-remote-audio";
    audioEl.volume = this.volume;
    audioEl.muted = computePeerOutputMuted(
      this.deafened,
      this.mutedPeers.has(peerSessionId),
      this.volume,
    );
    document.body.appendChild(audioEl);

    const pc = new RTCPeerConnection({ iceServers: RTC_ICE_SERVERS });
    const entry: PeerEntry = {
      sessionId: peerSessionId,
      pc,
      polite: isPolitePeer(this.mySessionId, peerSessionId),
      makingOffer: false,
      ignoreOffer: false,
      pendingIce: [],
      audioEl,
      iceRestartAttempted: false,
      disconnectedSince: 0,
      recoveryAttempts: 0,
      lastRecoveryAt: 0,
      negotiateTimer: null,
    };
    this.peers.set(peerSessionId, entry);

    const localTrack = this.localStream?.getAudioTracks()[0];
    if (localTrack && this.localStream) {
      const sender = pc.addTrack(localTrack, this.localStream);
      this.capSenderBitrate(sender);
    } else if (!forIncomingOffer) {
      // Allow both polite and impolite listeners to initiate a recvonly offer;
      // Perfect Negotiation glare handling resolves simultaneous offers cleanly.
      pc.addTransceiver("audio", { direction: "recvonly" });
    }

    pc.onicecandidate = (ev) => {
      if (!ev.candidate || !ev.candidate.candidate) return;
      this.callbacks.sendVoiceSignal({
        toSessionId: peerSessionId,
        kind: "ice",
        candidate: {
          candidate: ev.candidate.candidate,
          sdpMid: ev.candidate.sdpMid,
          sdpMLineIndex: ev.candidate.sdpMLineIndex,
        },
      });
    };

    pc.ontrack = (ev) => {
      const stream = ev.streams[0] ?? new MediaStream([ev.track]);
      if (entry.audioEl.srcObject !== stream) {
        entry.audioEl.srcObject = stream;
      }
      entry.audioEl.volume = this.volume;
      entry.audioEl.muted = computePeerOutputMuted(
        this.deafened,
        this.mutedPeers.has(peerSessionId),
        this.volume,
      );
      void entry.audioEl.play().catch(() => {});
    };

    pc.onnegotiationneeded = () => {
      this.scheduleNegotiation(entry);
    };

    pc.onconnectionstatechange = () => {
      this.handlePeerConnectionHealth(entry);
    };

    pc.oniceconnectionstatechange = () => {
      this.handlePeerConnectionHealth(entry);
    };

    this.syncHealthWatchdog();
    return entry;
  }

  private closePeer(peerSessionId: string): void {
    const entry = this.peers.get(peerSessionId);
    if (!entry) return;
    this.peers.delete(peerSessionId);
    if (entry.negotiateTimer !== null) {
      window.clearTimeout(entry.negotiateTimer);
      entry.negotiateTimer = null;
    }
    try {
      entry.pc.onicecandidate = null;
      entry.pc.ontrack = null;
      entry.pc.onnegotiationneeded = null;
      entry.pc.onconnectionstatechange = null;
      entry.pc.oniceconnectionstatechange = null;
      entry.pc.close();
    } catch {
      // ignore
    }
    try {
      entry.audioEl.pause();
      entry.audioEl.srcObject = null;
      entry.audioEl.remove();
    } catch {
      // ignore
    }
    this.syncHealthWatchdog();
  }

  async handleSignal(msg: VoiceSignalRelayMessage): Promise<void> {
    if (!msg || !msg.fromSessionId || msg.fromSessionId === this.mySessionId) return;
    if (typeof RTCPeerConnection === "undefined") return;
    if (this.lastRoomState?.isSoloRoom) return;

    const existing = this.peers.get(msg.fromSessionId);
    if (
      msg.kind === "offer" &&
      existing &&
      (existing.pc.connectionState === "failed" ||
        existing.pc.connectionState === "closed" ||
        existing.pc.iceConnectionState === "failed")
    ) {
      this.closePeer(msg.fromSessionId);
    }

    const hadExisting = this.peers.has(msg.fromSessionId);
    let entry = this.ensurePeer(msg.fromSessionId, msg.kind === "offer");
    let pc = entry.pc;
    if (pc.signalingState === "closed") return;

    try {
      if (msg.kind === "offer" || msg.kind === "answer") {
        if (!msg.sdp) return;
        const description: RTCSessionDescriptionInit = { type: msg.kind, sdp: msg.sdp };
        const offerCollision =
          description.type === "offer" &&
          (entry.makingOffer || pc.signalingState !== "stable");

        entry.ignoreOffer = !entry.polite && offerCollision;
        if (entry.ignoreOffer) return;

        if (description.type === "offer" && entry.negotiateTimer !== null) {
          window.clearTimeout(entry.negotiateTimer);
          entry.negotiateTimer = null;
        }

        try {
          await pc.setRemoteDescription(description);
        } catch {
          // If an incoming offer failed on a stale peer (e.g., DTLS fingerprint or m-line mismatch),
          // rebuild the peer connection once cleanly and retry.
          if (description.type === "offer" && hadExisting) {
            this.closePeer(msg.fromSessionId);
            entry = this.ensurePeer(msg.fromSessionId, true);
            pc = entry.pc;
            await pc.setRemoteDescription(description);
          } else {
            return;
          }
        }
        await this.flushPendingIce(entry);

        if (description.type === "offer") {
          await pc.setLocalDescription();
          if (pc.localDescription?.sdp) {
            this.callbacks.sendVoiceSignal({
              toSessionId: msg.fromSessionId,
              kind: "answer",
              sdp: pc.localDescription.sdp,
            });
          }
        }
      } else if (msg.kind === "ice" && msg.candidate) {
        if (!pc.remoteDescription) {
          entry.pendingIce.push(msg.candidate);
          return;
        }
        try {
          await pc.addIceCandidate(msg.candidate);
        } catch {
          if (!entry.ignoreOffer) {
            // Ignore late/incompatible ICE candidates from prior network path
          }
        }
      }
    } catch {
      // Keep match stable if a peer's WebRTC signal is malformed or stale
    }
  }

  private async flushPendingIce(entry: PeerEntry): Promise<void> {
    if (entry.pendingIce.length === 0) return;
    const queued = entry.pendingIce.splice(0, entry.pendingIce.length);
    for (const ice of queued) {
      try {
        await entry.pc.addIceCandidate(ice);
      } catch {
        // ignore stale candidate
      }
    }
  }

  disconnectAll(notifyServer = true): void {
    this.joinGen += 1;
    this.joinPromise = null;
    this.pttPendingAfterJoin = false;
    this.stopVad();
    if (typeof window !== "undefined" && this.healthTimer !== null) {
      window.clearInterval(this.healthTimer);
      this.healthTimer = null;
    }
    for (const sid of Array.from(this.peers.keys())) {
      this.closePeer(sid);
    }
    if (this.localStream) {
      for (const track of this.localStream.getTracks()) {
        try {
          track.onended = null;
          track.stop();
        } catch {
          // ignore
        }
      }
      this.localStream = null;
    }
    const wasJoined = this.micJoined;
    this.micJoined = false;
    this.openMuted = false;
    this.pttActive = false;
    this.speaking = false;
    this.error = "";
    this.mutedPeers.clear();
    this.lastSentSig = "";
    this.lastDesiredPeersSig = "";

    if (notifyServer && wasJoined) {
      this.callbacks.sendVoiceState({ joined: false, muted: true, speaking: false });
    }
    this.emitUi();
  }
}

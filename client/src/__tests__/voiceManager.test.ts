import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RoomStateView } from "@block-brawl/shared";
import {
  VoiceManager,
  computeEffectiveVoiceMuted,
  computePeerOutputMuted,
  isPolitePeer,
} from "../audio/VoiceManager.js";

class FakeAudioTrack {
  kind = "audio";
  enabled = true;
  stopped = false;
  onended: (() => void) | null = null;
  stop(): void {
    this.stopped = true;
  }
}

class FakeMediaStream {
  readonly tracks: FakeAudioTrack[];
  constructor(tracks: FakeAudioTrack[] = [new FakeAudioTrack()]) {
    this.tracks = tracks;
  }
  getTracks(): FakeAudioTrack[] {
    return this.tracks;
  }
  getAudioTracks(): FakeAudioTrack[] {
    return this.tracks;
  }
}

interface FakeTransceiver {
  direction: string;
  currentDirection: string | null;
  sender: {
    track: FakeAudioTrack | null;
    replaceTrack: ReturnType<typeof vi.fn>;
    getParameters: () => { encodings: Array<{ maxBitrate?: number }> };
    setParameters: ReturnType<typeof vi.fn>;
  };
  receiver: {
    track: { kind: string };
  };
}

class FakeRTCPeerConnection {
  static instances: FakeRTCPeerConnection[] = [];
  signalingState = "stable";
  connectionState = "new";
  iceConnectionState = "new";
  localDescription: { type: string; sdp: string } | null = null;
  remoteDescription: { type: string; sdp: string } | null = null;
  onicecandidate: ((ev: unknown) => void) | null = null;
  ontrack: ((ev: unknown) => void) | null = null;
  onnegotiationneeded: (() => void) | null = null;
  onconnectionstatechange: (() => void) | null = null;
  oniceconnectionstatechange: (() => void) | null = null;
  addTransceiver = vi.fn((_kind: string, init?: { direction?: string }) => {
    const t: FakeTransceiver = {
      direction: init?.direction ?? "sendrecv",
      currentDirection: init?.direction ?? "recvonly",
      sender: {
        track: null,
        replaceTrack: vi.fn(async (track: FakeAudioTrack | null) => {
          t.sender.track = track;
        }),
        getParameters: () => ({ encodings: [{}] }),
        setParameters: vi.fn(async () => {}),
      },
      receiver: { track: { kind: "audio" } },
    };
    this.transceivers.push(t);
    return t;
  });
  addTrack = vi.fn((track: FakeAudioTrack) => {
    const t: FakeTransceiver = {
      direction: "sendrecv",
      currentDirection: "sendrecv",
      sender: {
        track,
        replaceTrack: vi.fn(async (next: FakeAudioTrack | null) => {
          t.sender.track = next;
        }),
        getParameters: () => ({ encodings: [{}] }),
        setParameters: vi.fn(async () => {}),
      },
      receiver: { track: { kind: "audio" } },
    };
    this.transceivers.push(t);
    return t.sender;
  });
  setRemoteDescription = vi.fn(async (desc: { type: string; sdp: string }) => {
    this.remoteDescription = desc;
  });
  setLocalDescription = vi.fn(async () => {
    this.localDescription = { type: "offer", sdp: "v=0\r\nfake" };
  });
  addIceCandidate = vi.fn(async () => {});
  getSenders = vi.fn(() => this.transceivers.map((t) => t.sender));
  getTransceivers = vi.fn(() => this.transceivers);
  close = vi.fn(() => {
    this.signalingState = "closed";
  });
  restartIce = vi.fn();
  transceivers: FakeTransceiver[] = [];

  constructor() {
    FakeRTCPeerConnection.instances.push(this);
  }
}

function makeFakeRoomState(players: Array<{ sessionId: string; connected?: boolean; voiceJoined?: boolean }>): RoomStateView {
  const map = new Map<string, { sessionId: string; connected: boolean; voiceJoined: boolean }>();
  for (const p of players) {
    map.set(p.sessionId, {
      sessionId: p.sessionId,
      connected: p.connected ?? true,
      voiceJoined: p.voiceJoined ?? false,
    });
  }
  return {
    isSoloRoom: false,
    players: map,
  } as unknown as RoomStateView;
}

const createdAudioEls: Array<{
  autoplay: boolean;
  className: string;
  volume: number;
  muted: boolean;
  srcObject: unknown;
  paused: boolean;
  setAttribute: ReturnType<typeof vi.fn>;
  play: ReturnType<typeof vi.fn>;
  pause: ReturnType<typeof vi.fn>;
  remove: ReturnType<typeof vi.fn>;
}> = [];

function installFakeBrowserDom(): void {
  createdAudioEls.length = 0;
  vi.stubGlobal("document", {
    createElement: () => {
      const el = {
        autoplay: false,
        className: "",
        volume: 1,
        muted: false,
        srcObject: null as unknown,
        paused: false,
        setAttribute: vi.fn(),
        play: vi.fn(async () => { el.paused = false; }),
        pause: vi.fn(() => { el.paused = true; }),
        remove: vi.fn(),
      };
      createdAudioEls.push(el);
      return el;
    },
    body: {
      appendChild: vi.fn(),
    },
  });
  vi.stubGlobal("RTCPeerConnection", FakeRTCPeerConnection);
}

function createMemoryStorage() {
  const store = new Map<string, string>();
  return {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      store.set(k, String(v));
    },
    removeItem: (k: string) => {
      store.delete(k);
    },
    clear: () => {
      store.clear();
    },
  };
}

describe("VoiceManager pure helpers", () => {
  it("computes effective mic mute state for open mic and push-to-talk", () => {
    expect(computeEffectiveVoiceMuted(false, "open", false, true)).toBe(true);
    expect(computeEffectiveVoiceMuted(true, "open", false, false)).toBe(false);
    expect(computeEffectiveVoiceMuted(true, "open", true, false)).toBe(true);
    expect(computeEffectiveVoiceMuted(true, "ptt", false, false)).toBe(true);
    expect(computeEffectiveVoiceMuted(true, "ptt", true, true)).toBe(false);
  });

  it("computes peer output muted state from deafen, per-peer mute, and volume", () => {
    expect(computePeerOutputMuted(false, false, 0.8)).toBe(false);
    expect(computePeerOutputMuted(true, false, 0.8)).toBe(true);
    expect(computePeerOutputMuted(false, true, 0.8)).toBe(true);
    expect(computePeerOutputMuted(false, false, 0)).toBe(true);
  });

  it("breaks WebRTC polite tie deterministically between any two session IDs", () => {
    expect(isPolitePeer("sessionB", "sessionA")).not.toBe(
      isPolitePeer("sessionA", "sessionB"),
    );
  });
});

describe("VoiceManager controls", () => {
  beforeEach(() => {
    const storage = createMemoryStorage();
    vi.stubGlobal("localStorage", storage);
    vi.stubGlobal("sessionStorage", storage);
    vi.stubGlobal("window", { isSecureContext: true });
    vi.stubGlobal("navigator", {});
  });

  it("persists mode, volume, deafen, and per-peer mute toggles", () => {
    const sendVoiceState = vi.fn();
    const sendVoiceSignal = vi.fn();
    const onUiChange = vi.fn();
    const vm = new VoiceManager({ sendVoiceState, sendVoiceSignal, onUiChange });

    expect(vm.getMode()).toBe("open");
    vm.setMode("ptt");
    expect(vm.getMode()).toBe("ptt");
    expect(localStorage.getItem("bb_voice_mode")).toBe("ptt");

    vm.setVolume(0.45);
    expect(vm.getVolume()).toBe(0.45);
    vm.setVolume(9);
    expect(vm.getVolume()).toBe(1);

    vm.setDeafened(true);
    expect(vm.isDeafened()).toBe(true);

    expect(vm.isPeerMuted("peer-1")).toBe(false);
    vm.togglePeerMute("peer-1");
    expect(vm.isPeerMuted("peer-1")).toBe(true);
    vm.togglePeerMute("peer-1");
    expect(vm.isPeerMuted("peer-1")).toBe(false);
  });

  it("reports a clear error instead of throwing when microphone API is unavailable", async () => {
    const sendVoiceState = vi.fn();
    const vm = new VoiceManager({
      sendVoiceState,
      sendVoiceSignal: vi.fn(),
      onUiChange: vi.fn(),
    });

    const ok = await vm.joinMic();
    expect(ok).toBe(false);
    expect(vm.getSnapshot().error).toMatch(/microphone/i);
    expect(vm.isJoined()).toBe(false);
  });

  it("reports HTTPS error when page is not in a secure context", async () => {
    vi.stubGlobal("window", { isSecureContext: false });
    const vm = new VoiceManager({
      sendVoiceState: vi.fn(),
      sendVoiceSignal: vi.fn(),
      onUiChange: vi.fn(),
    });

    const ok = await vm.joinMic();
    expect(ok).toBe(false);
    expect(vm.getSnapshot().error).toMatch(/HTTPS/i);
  });

  it("supports PTT press/release without leaking hot mic when mode switches", () => {
    const sendVoiceState = vi.fn();
    const vm = new VoiceManager({
      sendVoiceState,
      sendVoiceSignal: vi.fn(),
      onUiChange: vi.fn(),
    });

    vm.setMode("ptt");
    expect(vm.getSnapshot().muted).toBe(true);
    vm.setMode("open");
    vm.setPttPressed(true); // ignored in open mode
    expect(vm.getSnapshot().pttActive).toBe(false);
  });
});

describe("VoiceManager WebRTC lifecycle & race safety", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    FakeRTCPeerConnection.instances.length = 0;
  });

  beforeEach(() => {
    const storage = createMemoryStorage();
    vi.stubGlobal("localStorage", storage);
    vi.stubGlobal("sessionStorage", storage);
    vi.stubGlobal("window", {
      isSecureContext: true,
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
      setInterval: globalThis.setInterval.bind(globalThis),
      clearInterval: globalThis.clearInterval.bind(globalThis),
    });
    installFakeBrowserDom();
  });

  it("coalesces concurrent joinMic() calls and cancels cleanly if leaveMic() runs mid-flight", async () => {
    let resolveStream!: (stream: FakeMediaStream) => void;
    const getUserMedia = vi.fn(
      () => new Promise<FakeMediaStream>((resolve) => { resolveStream = resolve; }),
    );
    vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });

    const vm = new VoiceManager({
      sendVoiceState: vi.fn(),
      sendVoiceSignal: vi.fn(),
      onUiChange: vi.fn(),
    });

    const p1 = vm.joinMic();
    const p2 = vm.joinMic();
    expect(getUserMedia).toHaveBeenCalledTimes(1);

    vm.leaveMic();
    const stream = new FakeMediaStream();
    resolveStream(stream);

    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1).toBe(false);
    expect(r2).toBe(false);
    expect(stream.tracks[0].stopped).toBe(true);
    expect(vm.isJoined()).toBe(false);
  });

  it("handles hardware track.onended by leaving mic and reporting disconnect error", async () => {
    const stream = new FakeMediaStream();
    vi.stubGlobal("navigator", {
      mediaDevices: { getUserMedia: vi.fn(async () => stream) },
    });

    const vm = new VoiceManager({
      sendVoiceState: vi.fn(),
      sendVoiceSignal: vi.fn(),
      onUiChange: vi.fn(),
    });

    expect(await vm.joinMic()).toBe(true);
    expect(vm.isJoined()).toBe(true);

    stream.tracks[0].onended?.();
    expect(vm.isJoined()).toBe(false);
    expect(vm.getSnapshot().error).toBe("Microphone disconnected.");

    // Switching modes clears stale error
    vm.setMode("ptt");
    expect(vm.getSnapshot().error).toBe("");
  });

  it("does not add a duplicate recvonly transceiver when answering an incoming offer as impolite peer", async () => {
    vi.stubGlobal("navigator", {});
    const sendVoiceSignal = vi.fn();
    const vm = new VoiceManager({
      sendVoiceState: vi.fn(),
      sendVoiceSignal,
      onUiChange: vi.fn(),
    });

    // mySessionId "a" < peer "z" => I am impolite
    vm.syncRoomPeers(makeFakeRoomState([{ sessionId: "a", voiceJoined: false }]), "a");
    await vm.handleSignal({
      fromSessionId: "z",
      kind: "offer",
      sdp: "v=0\r\nremote-offer",
    });

    expect(FakeRTCPeerConnection.instances).toHaveLength(1);
    const pc = FakeRTCPeerConnection.instances[0];
    expect(pc.addTransceiver).not.toHaveBeenCalled();
    expect(pc.setRemoteDescription).toHaveBeenCalledTimes(1);
    expect(sendVoiceSignal).toHaveBeenCalledWith(
      expect.objectContaining({ toSessionId: "z", kind: "answer" }),
    );
  });

  it("upgrades recvonly transceiver to sendrecv and renegotiates when late-joiner enables mic", async () => {
    vi.useFakeTimers();
    const storage = createMemoryStorage();
    vi.stubGlobal("localStorage", storage);
    vi.stubGlobal("sessionStorage", storage);
    vi.stubGlobal("window", {
      isSecureContext: true,
      setTimeout: (cb: TimerHandler, ms?: number) => globalThis.setTimeout(cb, ms),
      clearTimeout: (id?: number) => globalThis.clearTimeout(id),
      setInterval: (cb: TimerHandler, ms?: number) => globalThis.setInterval(cb, ms),
      clearInterval: (id?: number) => globalThis.clearInterval(id),
    });
    const stream = new FakeMediaStream();
    vi.stubGlobal("navigator", {
      mediaDevices: { getUserMedia: vi.fn(async () => stream) },
    });
    const sendVoiceSignal = vi.fn();
    const vm = new VoiceManager({
      sendVoiceState: vi.fn(),
      sendVoiceSignal,
      onUiChange: vi.fn(),
    });

    // Peer "z" is already in voice; I am impolite ("a") so I create a recvonly transceiver
    vm.syncRoomPeers(
      makeFakeRoomState([
        { sessionId: "a", voiceJoined: false },
        { sessionId: "z", voiceJoined: true },
      ]),
      "a",
    );
    expect(FakeRTCPeerConnection.instances).toHaveLength(1);
    const pc = FakeRTCPeerConnection.instances[0];
    expect(pc.addTransceiver).toHaveBeenCalledWith("audio", { direction: "recvonly" });

    // Now I join mic later
    await vm.joinMic();
    expect(pc.transceivers[0].direction).toBe("sendrecv");
    expect(pc.transceivers[0].sender.replaceTrack).toHaveBeenCalledWith(stream.tracks[0]);

    await vi.advanceTimersByTimeAsync(120);
    expect(sendVoiceSignal).toHaveBeenCalledWith(
      expect.objectContaining({ toSessionId: "z", kind: "offer" }),
    );
  });

  it("closes old peers cleanly when mySessionId changes on reconnect", () => {
    vi.stubGlobal("navigator", {});
    const vm = new VoiceManager({
      sendVoiceState: vi.fn(),
      sendVoiceSignal: vi.fn(),
      onUiChange: vi.fn(),
    });

    vm.syncRoomPeers(
      makeFakeRoomState([
        { sessionId: "old_me", voiceJoined: false },
        { sessionId: "peer_1", voiceJoined: true },
      ]),
      "old_me",
    );
    expect(FakeRTCPeerConnection.instances).toHaveLength(1);
    const firstPc = FakeRTCPeerConnection.instances[0];

    vm.syncRoomPeers(
      makeFakeRoomState([
        { sessionId: "new_me", voiceJoined: false },
        { sessionId: "peer_1", voiceJoined: true },
      ]),
      "new_me",
    );
    expect(firstPc.close).toHaveBeenCalledTimes(1);
    expect(FakeRTCPeerConnection.instances).toHaveLength(2);
  });

  it("allows polite listener to initiate recvonly transceiver toward an active speaker", () => {
    vi.stubGlobal("navigator", {});
    const vm = new VoiceManager({
      sendVoiceState: vi.fn(),
      sendVoiceSignal: vi.fn(),
      onUiChange: vi.fn(),
    });

    // mySessionId "z" > peer "a" => I am polite
    vm.syncRoomPeers(
      makeFakeRoomState([
        { sessionId: "z", voiceJoined: false },
        { sessionId: "a", voiceJoined: true },
      ]),
      "z",
    );

    expect(FakeRTCPeerConnection.instances).toHaveLength(1);
    const pc = FakeRTCPeerConnection.instances[0];
    expect(pc.addTransceiver).toHaveBeenCalledWith("audio", { direction: "recvonly" });
    expect(createdAudioEls[0].className).toBe("voice-remote-audio");
  });

  it("rebuilds stale peer connection automatically when setRemoteDescription fails on incoming offer", async () => {
    vi.stubGlobal("navigator", {});
    const sendVoiceSignal = vi.fn();
    const vm = new VoiceManager({
      sendVoiceState: vi.fn(),
      sendVoiceSignal,
      onUiChange: vi.fn(),
    });

    vm.syncRoomPeers(
      makeFakeRoomState([
        { sessionId: "a", voiceJoined: false },
        { sessionId: "z", voiceJoined: true },
      ]),
      "a",
    );
    const stalePc = FakeRTCPeerConnection.instances[0];
    stalePc.setRemoteDescription.mockRejectedValueOnce(new Error("DTLS fingerprint mismatch"));

    await vm.handleSignal({
      fromSessionId: "z",
      kind: "offer",
      sdp: "v=0\r\nnew-offer",
    });

    expect(stalePc.close).toHaveBeenCalledTimes(1);
    expect(FakeRTCPeerConnection.instances).toHaveLength(2);
    const freshPc = FakeRTCPeerConnection.instances[1];
    expect(freshPc.setRemoteDescription).toHaveBeenCalledTimes(1);
    expect(sendVoiceSignal).toHaveBeenCalledWith(
      expect.objectContaining({ toSessionId: "z", kind: "answer" }),
    );
  });

  it("rebuildPeers() replaces peer connections while keeping local mic joined", async () => {
    const stream = new FakeMediaStream();
    vi.stubGlobal("navigator", {
      mediaDevices: { getUserMedia: vi.fn(async () => stream) },
    });
    const vm = new VoiceManager({
      sendVoiceState: vi.fn(),
      sendVoiceSignal: vi.fn(),
      onUiChange: vi.fn(),
    });

    vm.syncRoomPeers(
      makeFakeRoomState([
        { sessionId: "a", voiceJoined: false },
        { sessionId: "z", voiceJoined: true },
      ]),
      "a",
    );
    await vm.joinMic();
    const oldPc = FakeRTCPeerConnection.instances[0];

    vm.rebuildPeers();
    expect(vm.isJoined()).toBe(true);
    expect(stream.tracks[0].stopped).toBe(false);
    expect(oldPc.close).toHaveBeenCalledTimes(1);
    expect(FakeRTCPeerConnection.instances).toHaveLength(2);
    expect(FakeRTCPeerConnection.instances[1].addTrack).toHaveBeenCalledWith(
      stream.tracks[0],
      stream,
    );
  });

  it("ensureHealthyPlayback() resumes paused remote audio and recovers failed peers", () => {
    vi.stubGlobal("navigator", {});
    const vm = new VoiceManager({
      sendVoiceState: vi.fn(),
      sendVoiceSignal: vi.fn(),
      onUiChange: vi.fn(),
    });

    vm.syncRoomPeers(
      makeFakeRoomState([
        { sessionId: "a", voiceJoined: false },
        { sessionId: "z", voiceJoined: true },
      ]),
      "a",
    );
    const el = createdAudioEls[0];
    el.srcObject = {};
    el.paused = true;

    const failedPc = FakeRTCPeerConnection.instances[0];
    failedPc.connectionState = "failed";

    vm.ensureHealthyPlayback();
    expect(el.play).toHaveBeenCalledTimes(1);
    expect(failedPc.close).toHaveBeenCalledTimes(1);
    expect(FakeRTCPeerConnection.instances).toHaveLength(2);
  });
});

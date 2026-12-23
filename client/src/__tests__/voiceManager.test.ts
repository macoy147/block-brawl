import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  VoiceManager,
  computeEffectiveVoiceMuted,
  computePeerOutputMuted,
  isPolitePeer,
} from "../audio/VoiceManager.js";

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

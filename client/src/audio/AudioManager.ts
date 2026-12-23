import {
  DEFAULT_SOUNDBOARD_IDS,
  SOUNDBOARD_CLIPS,
  sanitizeSoundboardLoadout,
  type CustomAudioClip,
  type SoundboardClipId,
} from "@block-brawl/shared";
import { STORAGE_KEYS, readLocal, writeLocal } from "../utils/storage.js";

export const SFX_KEYS = [
  "sfx-move",
  "sfx-rotate",
  "sfx-drop",
  "sfx-clear",
  "sfx-quad",
  "sfx-warning",
  "sfx-garbage",
  "sfx-countdown",
  "sfx-go",
  "sfx-ko",
  "sfx-win",
] as const;

export type SfxKey = (typeof SFX_KEYS)[number];

/**
 * Manages separate Soundboard and Game SFX volumes/mutes.
 * Uses Web Audio API directly so muting stops playing soundboard clips immediately,
 * clips from the same sender never overlap, and everything works cleanly in Phaser 4.
 */
export class AudioManager {
  private ctx: AudioContext | null = null;
  private sbGain: GainNode | null = null;
  private sfxGain: GainNode | null = null;
  private buffers = new Map<string, AudioBuffer>();
  private loadingPromise: Promise<void> | null = null;
  private customClips: CustomAudioClip[] = [];
  private activeBySender = new Map<string, AudioBufferSourceNode>();
  private activeSoundboardSources = new Set<AudioBufferSourceNode>();
  private activePreview: AudioBufferSourceNode | null = null;

  public sbVolume = 0.7;
  public sbMuted = false;
  public sfxVolume = 0.6;
  public sfxMuted = false;
  public videoVolume = 0.8;
  public videoMuted = false;
  public soundboardLoadout: SoundboardClipId[] = [...DEFAULT_SOUNDBOARD_IDS];

  constructor() {
    const sv = readLocal(STORAGE_KEYS.SB_VOL);
    if (sv !== null) this.sbVolume = Math.max(0, Math.min(1, Number(sv)));
    const sm = readLocal(STORAGE_KEYS.SB_MUTE);
    if (sm !== null) this.sbMuted = sm === "1";
    const fv = readLocal(STORAGE_KEYS.SFX_VOL);
    if (fv !== null) this.sfxVolume = Math.max(0, Math.min(1, Number(fv)));
    const fm = readLocal(STORAGE_KEYS.SFX_MUTE);
    if (fm !== null) this.sfxMuted = fm === "1";
    const vv = readLocal(STORAGE_KEYS.VIDEO_VOL);
    if (vv !== null) this.videoVolume = Math.max(0, Math.min(1, Number(vv)));
    const vm = readLocal(STORAGE_KEYS.VIDEO_MUTE);
    if (vm !== null) this.videoMuted = vm === "1";
    const rawLoadout = readLocal(STORAGE_KEYS.SB_LOADOUT);
    if (rawLoadout) {
      try {
        this.soundboardLoadout = sanitizeSoundboardLoadout(JSON.parse(rawLoadout));
      } catch {
        this.soundboardLoadout = [...DEFAULT_SOUNDBOARD_IDS];
      }
    }
  }

  private bufferKeyForClip(clipId: SoundboardClipId): string {
    return typeof clipId === "string" && clipId.startsWith("custom:") ? clipId : `sb-${clipId}`;
  }

  private getCustomClipUrl(clipId: SoundboardClipId): string | undefined {
    if (typeof clipId !== "string") return undefined;
    return this.customClips.find((c) => c.id === clipId)?.url;
  }

  getCustomClips(): CustomAudioClip[] {
    return this.customClips;
  }

  setCustomAudioClips(clips: CustomAudioClip[]): void {
    this.customClips = [...clips];
    const validCustomIds = new Set(this.customClips.map((c) => c.id));
    this.soundboardLoadout = sanitizeSoundboardLoadout(this.soundboardLoadout, validCustomIds);
    writeLocal(STORAGE_KEYS.SB_LOADOUT, JSON.stringify(this.soundboardLoadout));
    if (this.ctx) {
      for (const c of this.customClips) {
        if (!this.buffers.has(c.id)) {
          void this.fetchAndDecode(c.id, c.url);
        }
      }
    }
  }

  getSoundboardDisplayName(clipId: SoundboardClipId): string | null {
    if (typeof clipId === "string" && clipId.startsWith("custom:")) {
      return this.customClips.find((c) => c.id === clipId)?.name ?? null;
    }
    const id = Number(clipId);
    return SOUNDBOARD_CLIPS.find((c) => c.id === id)?.name ?? null;
  }

  private async fetchAndDecode(key: string, url: string): Promise<AudioBuffer | null> {
    if (this.buffers.has(key)) return this.buffers.get(key) ?? null;
    const ctx = this.ensureContext();
    if (!ctx) return null;
    try {
      const res = await fetch(url);
      if (!res.ok) return null;
      const buf = await res.arrayBuffer();
      const decoded = await ctx.decodeAudioData(buf);
      this.buffers.set(key, decoded);
      return decoded;
    } catch {
      return null;
    }
  }

  private ensureContext(): AudioContext | null {
    if (this.ctx) {
      if (this.ctx.state === "suspended") {
        void this.ctx.resume().catch(() => {});
      }
      return this.ctx;
    }
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return null;

    const ctx = new AudioCtx();
    this.ctx = ctx;

    this.sbGain = ctx.createGain();
    this.sbGain.gain.value = this.sbMuted ? 0 : this.sbVolume;
    this.sbGain.connect(ctx.destination);

    this.sfxGain = ctx.createGain();
    this.sfxGain.gain.value = this.sfxMuted ? 0 : this.sfxVolume;
    this.sfxGain.connect(ctx.destination);

    return ctx;
  }

  unlock(): void {
    this.ensureContext();
    void this.preloadAll();
  }

  getAudioContext(): AudioContext | null {
    return this.ensureContext();
  }

  preloadAll(): Promise<void> {
    if (this.loadingPromise) return this.loadingPromise;
    const ctx = this.ensureContext();
    if (!ctx) return Promise.resolve();

    const entries: Array<{ key: string; url: string }> = [
      ...SOUNDBOARD_CLIPS.map((c) => ({ key: `sb-${c.id}`, url: `/sounds/${c.file}` })),
      ...this.customClips.map((c) => ({ key: c.id, url: c.url })),
      ...SFX_KEYS.map((k) => ({ key: k, url: `/sounds/${k}.wav` })),
    ];

    this.loadingPromise = Promise.all(
      entries.map(({ key, url }) => this.fetchAndDecode(key, url)),
    ).then(() => undefined);

    return this.loadingPromise;
  }

  setSoundboardVolume(vol: number): void {
    this.sbVolume = Math.max(0, Math.min(1, vol));
    if (this.sbGain) this.sbGain.gain.value = this.sbMuted ? 0 : this.sbVolume;
    writeLocal(STORAGE_KEYS.SB_VOL, String(this.sbVolume));
  }

  setSoundboardMuted(muted: boolean): void {
    this.sbMuted = muted;
    if (this.sbGain) this.sbGain.gain.value = muted ? 0 : this.sbVolume;
    if (muted) {
      this.stopAllSoundboard();
    }
    writeLocal(STORAGE_KEYS.SB_MUTE, muted ? "1" : "0");
  }

  setSfxVolume(vol: number): void {
    this.sfxVolume = Math.max(0, Math.min(1, vol));
    if (this.sfxGain) this.sfxGain.gain.value = this.sfxMuted ? 0 : this.sfxVolume;
    writeLocal(STORAGE_KEYS.SFX_VOL, String(this.sfxVolume));
  }

  setSfxMuted(muted: boolean): void {
    this.sfxMuted = muted;
    if (this.sfxGain) this.sfxGain.gain.value = muted ? 0 : this.sfxVolume;
    writeLocal(STORAGE_KEYS.SFX_MUTE, muted ? "1" : "0");
  }

  setVideoVolume(vol: number): void {
    this.videoVolume = Math.max(0, Math.min(1, vol));
    writeLocal(STORAGE_KEYS.VIDEO_VOL, String(this.videoVolume));
  }

  setVideoMuted(muted: boolean): void {
    this.videoMuted = muted;
    writeLocal(STORAGE_KEYS.VIDEO_MUTE, muted ? "1" : "0");
  }

  setSoundboardLoadout(ids: SoundboardClipId[]): SoundboardClipId[] {
    const validCustomIds =
      this.customClips.length > 0 ? new Set(this.customClips.map((c) => c.id)) : undefined;
    this.soundboardLoadout = sanitizeSoundboardLoadout(ids, validCustomIds);
    writeLocal(STORAGE_KEYS.SB_LOADOUT, JSON.stringify(this.soundboardLoadout));
    return this.soundboardLoadout;
  }

  async previewSoundboard(clipId: SoundboardClipId, clipUrl?: string): Promise<void> {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const key = this.bufferKeyForClip(clipId);
    let buf = this.buffers.get(key) ?? null;
    if (!buf) {
      const url =
        clipUrl ??
        this.getCustomClipUrl(clipId) ??
        SOUNDBOARD_CLIPS.find((c) => c.id === Number(clipId))?.file.replace(/^/, "/sounds/");
      if (url) {
        buf = await this.fetchAndDecode(key, url);
      } else {
        await this.preloadAll();
        buf = this.buffers.get(key) ?? null;
      }
    }
    if (!buf) return;

    if (this.activePreview) {
      try {
        this.activePreview.stop();
      } catch {
        // ignore
      }
      this.activePreview = null;
    }

    const previewGain = ctx.createGain();
    previewGain.gain.value = Math.max(0.25, this.sbVolume);
    previewGain.connect(ctx.destination);

    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.connect(previewGain);
    this.activePreview = src;
    src.onended = () => {
      if (this.activePreview === src) this.activePreview = null;
      previewGain.disconnect();
    };
    src.start(0);
  }

  stopAllSoundboard(): void {
    for (const src of this.activeSoundboardSources) {
      try {
        src.stop();
      } catch {
        // ignore already stopped
      }
    }
    this.activeSoundboardSources.clear();
    this.activeBySender.clear();
  }

  playSoundboard(clipId: SoundboardClipId, senderId: string, clipUrl?: string): void {
    if (this.sbMuted || this.sbVolume <= 0) return;
    const ctx = this.ensureContext();
    if (!ctx || !this.sbGain) return;
    const key = this.bufferKeyForClip(clipId);
    const buf = this.buffers.get(key);
    if (!buf) {
      const url = clipUrl ?? this.getCustomClipUrl(clipId);
      if (url) {
        void this.fetchAndDecode(key, url).then((loaded) => {
          if (loaded && !this.sbMuted && this.sbVolume > 0) {
            this.playSoundboard(clipId, senderId);
          }
        });
      }
      return;
    }

    // Never allow a player's new clip to overlap their previous clip
    const prev = this.activeBySender.get(senderId);
    if (prev) {
      try {
        prev.stop();
      } catch {
        // ignore
      }
      this.activeBySender.delete(senderId);
      this.activeSoundboardSources.delete(prev);
    }

    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.connect(this.sbGain);
    this.activeBySender.set(senderId, src);
    this.activeSoundboardSources.add(src);
    src.onended = () => {
      if (this.activeBySender.get(senderId) === src) {
        this.activeBySender.delete(senderId);
      }
      this.activeSoundboardSources.delete(src);
    };
    src.start(0);
  }

  playSfx(key: SfxKey): void {
    if (this.sfxMuted || this.sfxVolume <= 0) return;
    const ctx = this.ensureContext();
    if (!ctx || !this.sfxGain) return;
    const buf = this.buffers.get(key);
    if (!buf) return;

    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.connect(this.sfxGain);
    src.start(0);
  }
}

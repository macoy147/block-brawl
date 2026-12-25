import {
  MAX_SHOWCASE_VIDEO_MS,
  PLAYER_COLORS,
  formatOrdinal,
  type MatchShowcaseMessage,
  type PlayerEliminatedMessage,
  type PodiumShowcaseEntry,
} from "@block-brawl/shared";
import {
  computeBoardVideoBox,
  type BoardAnchorResult,
  type BoardCardRole,
} from "./videoLayout.js";

export type { BoardAnchorResult };

export interface VideoShowcaseElements {
  // Board-anchored video layer (inside #phaser-mount)
  boardVideoCards: HTMLElement;
  showcaseBar: HTMLElement;
  showcaseBarLabel: HTMLElement;
  showcaseMuteBtn: HTMLButtonElement;
  showcaseNextBtn: HTMLButtonElement;

  // Post-match dual-screen podium showcase (for Replay Videos from Results screen)
  overlay: HTMLElement;
  phaseLabel: HTMLElement;
  muteBtn: HTMLButtonElement;
  nextBtn: HTMLButtonElement;
  grid: HTMLElement;

  winnerStage: HTMLElement;
  winnerBadge: HTMLElement;
  winnerName: HTMLElement;
  winnerScore: HTMLElement;
  winnerVideo: HTMLVideoElement;
  winnerSlate: HTMLElement;
  winnerTapSoundBtn: HTMLButtonElement;

  runnerStage: HTMLElement;
  runnerBadge: HTMLElement;
  runnerName: HTMLElement;
  runnerScore: HTMLElement;
  runnerVideo: HTMLVideoElement;
  runnerSlate: HTMLElement;
  runnerTapSoundBtn: HTMLButtonElement;
}

export interface VideoShowcaseCallbacks {
  getVolume: () => number;
  isMuted: () => boolean;
  setMuted: (muted: boolean) => void;
  onMuteSync: () => void;
  getBoardAnchorRect: (sessionId: string) => BoardAnchorResult | null;
  onPostMatchShowcaseDone: () => void;
  onVideoStopped?: () => void;
}

interface ActiveBoardCard {
  key: string;
  sessionId: string;
  role: BoardCardRole;
  el: HTMLDivElement;
  videoEl: HTMLVideoElement;
  muteBtn?: HTMLButtonElement;
  tapSoundBtn: HTMLButtonElement;
  forceMuted: boolean;
  videoAspect: number | null;
  timer: number | null;
}

export class VideoShowcaseController {
  private els: VideoShowcaseElements;
  private cb: VideoShowcaseCallbacks;
  private boardCards = new Map<string, ActiveBoardCard>();
  private postMatchActive = false;

  private showcaseTimer: number | null = null;
  private currentShowcase: MatchShowcaseMessage | null = null;
  private lastShowcase: MatchShowcaseMessage | null = null;
  private showcaseStep: "idle" | "runner" | "winner" | "solo" = "idle";

  constructor(els: VideoShowcaseElements, cb: VideoShowcaseCallbacks) {
    this.els = els;
    this.cb = cb;
    this.bindEvents();
  }

  private bindEvents(): void {
    // Board-anchored showcase bar
    this.els.showcaseMuteBtn.addEventListener("click", () => {
      this.cb.setMuted(!this.cb.isMuted());
      this.applyAudioPrefs();
      this.cb.onMuteSync();
    });
    this.els.showcaseNextBtn.addEventListener("click", () => {
      this.advancePostMatchOnBoard();
    });

    // Replay modal controls
    this.els.muteBtn.addEventListener("click", () => {
      this.cb.setMuted(!this.cb.isMuted());
      this.applyAudioPrefs();
      this.cb.onMuteSync();
    });
    this.els.nextBtn.addEventListener("click", () => this.advanceReplayShowcase());
    this.els.overlay.addEventListener("click", (e) => {
      if (e.target === this.els.overlay) this.closeShowcase();
    });

    this.els.runnerVideo.addEventListener("ended", () => {
      if (this.showcaseStep === "runner") this.playReplayWinnerStage();
    });
    this.els.runnerVideo.addEventListener("error", () => {
      if (this.showcaseStep === "runner") this.playReplayWinnerStage();
    });
    this.els.winnerVideo.addEventListener("ended", () => {
      if (this.showcaseStep === "winner" || this.showcaseStep === "solo") this.closeShowcase();
    });
    this.els.winnerVideo.addEventListener("error", () => {
      if (this.showcaseStep === "winner" || this.showcaseStep === "solo") this.closeShowcase();
    });

    this.els.winnerTapSoundBtn.addEventListener("click", () => {
      this.unmuteVideo(this.els.winnerVideo, this.els.winnerTapSoundBtn);
    });
    this.els.runnerTapSoundBtn.addEventListener("click", () => {
      this.unmuteVideo(this.els.runnerVideo, this.els.runnerTapSoundBtn);
    });
  }

  private unmuteVideo(video: HTMLVideoElement, btn: HTMLButtonElement): void {
    this.cb.setMuted(false);
    video.muted = false;
    video.volume = this.cb.getVolume();
    btn.classList.add("hidden");
    void video.play().catch(() => {});
    this.syncMuteButtons();
    this.cb.onMuteSync();
  }

  private syncMuteButtons(): void {
    const muted = this.cb.isMuted();
    const label = muted ? "MUTED" : "SOUND";
    this.els.showcaseMuteBtn.textContent = label;
    this.els.showcaseMuteBtn.classList.toggle("muted", muted);
    this.els.muteBtn.textContent = label;
    this.els.muteBtn.classList.toggle("muted", muted);
    for (const card of this.boardCards.values()) {
      if (card.muteBtn) {
        card.muteBtn.textContent = label;
        card.muteBtn.classList.toggle("muted", muted);
      }
    }
  }

  public applyAudioPrefs(): void {
    const muted = this.cb.isMuted();
    const vol = this.cb.getVolume();
    for (const card of this.boardCards.values()) {
      if (!card.forceMuted) {
        card.videoEl.muted = muted;
        card.videoEl.volume = vol;
      }
    }
    this.els.winnerVideo.muted = muted;
    this.els.winnerVideo.volume = vol;
    this.els.runnerVideo.muted = muted;
    this.els.runnerVideo.volume = vol;
    this.syncMuteButtons();
  }

  public hasLastShowcase(): boolean {
    const s = this.lastShowcase;
    if (!s || s.isSolo) return false;
    return Boolean(s.winner?.videoUrl);
  }

  public isShowcaseOpen(): boolean {
    return !this.els.overlay.classList.contains("hidden");
  }

  public isPostMatchActive(): boolean {
    return this.postMatchActive;
  }

  // --- Board-Anchored Positioning ---

  public repositionBoardVideos(): void {
    for (const card of this.boardCards.values()) {
      this.positionCard(card);
    }
  }

  private positionCard(card: ActiveBoardCard): void {
    const anchor = this.cb.getBoardAnchorRect(card.sessionId);
    const mountW = anchor?.mountW || this.els.boardVideoCards.clientWidth || window.innerWidth;
    const mountH =
      anchor?.mountH || this.els.boardVideoCards.clientHeight || Math.max(260, window.innerHeight - 90);
    const box = computeBoardVideoBox({
      role: card.role,
      anchor,
      mountW,
      mountH,
      postMatchActive: this.postMatchActive,
      videoAspect: card.videoAspect,
    });
    if (!box) {
      this.removeBoardCard(card.key);
      return;
    }

    card.el.style.left = `${box.left}px`;
    card.el.style.top = `${box.top}px`;
    card.el.style.width = `${box.width}px`;
    card.el.style.height = `${box.height}px`;
    card.el.classList.toggle("is-compact-card", box.compactHeader);
  }

  private removeBoardCard(key: string): void {
    const existing = this.boardCards.get(key);
    if (!existing) return;
    if (existing.timer !== null) {
      window.clearTimeout(existing.timer);
      existing.timer = null;
    }
    this.resetVideo(existing.videoEl);
    existing.el.remove();
    this.boardCards.delete(key);
  }

  private clearAllBoardCards(): void {
    for (const key of Array.from(this.boardCards.keys())) {
      this.removeBoardCard(key);
    }
  }

  private createBoardCard(opts: {
    key: string;
    sessionId: string;
    role: BoardCardRole;
    colorIndex: number;
    title: string;
    badge?: string;
    videoUrl: string;
    videoDurationMs: number;
    forceMuted: boolean;
    showClose: boolean;
    onDone: () => void;
    maxMs: number;
  }): ActiveBoardCard {
    this.removeBoardCard(opts.key);

    const el = document.createElement("div");
    el.className = `board-video-card is-${opts.role}`;

    const head = document.createElement("div");
    head.className = "board-video-head";

    const titleWrap = document.createElement("div");
    titleWrap.className = "board-video-title-wrap";

    const dot = document.createElement("span");
    dot.className = "color-dot";
    dot.style.background = PLAYER_COLORS[(opts.colorIndex || 0) % PLAYER_COLORS.length];
    titleWrap.appendChild(dot);

    if (opts.badge) {
      const badgeEl = document.createElement("span");
      badgeEl.className = `board-video-badge ${opts.role === "winner" ? "is-gold" : opts.role === "runner" ? "is-silver" : ""}`;
      badgeEl.textContent = opts.badge;
      titleWrap.appendChild(badgeEl);
    }

    const titleEl = document.createElement("span");
    titleEl.className = "board-video-title";
    titleEl.textContent = opts.title;
    titleWrap.appendChild(titleEl);

    const actions = document.createElement("div");
    actions.className = "board-video-actions";

    let muteBtn: HTMLButtonElement | undefined;
    if (!opts.forceMuted && (opts.role === "mid-self")) {
      muteBtn = document.createElement("button");
      muteBtn.type = "button";
      muteBtn.className = "icon-btn";
      muteBtn.textContent = this.cb.isMuted() ? "MUTED" : "SOUND";
      muteBtn.classList.toggle("muted", this.cb.isMuted());
      muteBtn.addEventListener("click", () => {
        this.cb.setMuted(!this.cb.isMuted());
        this.applyAudioPrefs();
        this.cb.onMuteSync();
      });
      actions.appendChild(muteBtn);
    }

    if (opts.showClose) {
      const closeBtn = document.createElement("button");
      closeBtn.type = "button";
      closeBtn.className = "icon-btn";
      closeBtn.setAttribute("aria-label", "Dismiss video");
      closeBtn.textContent = "✕";
      closeBtn.addEventListener("click", () => {
        this.removeBoardCard(opts.key);
      });
      actions.appendChild(closeBtn);
    }

    head.append(titleWrap, actions);

    const body = document.createElement("div");
    body.className = "board-video-body";

    const videoEl = document.createElement("video");
    videoEl.playsInline = true;
    videoEl.preload = "auto";
    videoEl.src = opts.videoUrl;
    videoEl.currentTime = 0;
    videoEl.volume = this.cb.getVolume();
    videoEl.muted = opts.forceMuted || this.cb.isMuted();

    const tapSoundBtn = document.createElement("button");
    tapSoundBtn.type = "button";
    tapSoundBtn.className = "tap-sound-pill hidden";
    tapSoundBtn.textContent = "🔊 Tap for Sound";
    tapSoundBtn.addEventListener("click", () => {
      this.unmuteVideo(videoEl, tapSoundBtn);
    });

    body.append(videoEl, tapSoundBtn);
    el.append(head, body);
    this.els.boardVideoCards.appendChild(el);

    const card: ActiveBoardCard = {
      key: opts.key,
      sessionId: opts.sessionId,
      role: opts.role,
      el,
      videoEl,
      muteBtn,
      tapSoundBtn,
      forceMuted: opts.forceMuted,
      videoAspect: null,
      timer: null,
    };
    this.boardCards.set(opts.key, card);

    videoEl.addEventListener("loadedmetadata", () => {
      if (!this.boardCards.has(opts.key) || this.boardCards.get(opts.key) !== card) return;
      if (videoEl.videoWidth > 0 && videoEl.videoHeight > 0) {
        card.videoAspect = videoEl.videoWidth / videoEl.videoHeight;
        this.positionCard(card);
      }
    });

    let finished = false;
    const finishOnce = () => {
      if (finished) return;
      finished = true;
      if (!this.boardCards.has(opts.key) || this.boardCards.get(opts.key) !== card) return;
      opts.onDone();
    };

    videoEl.addEventListener("ended", finishOnce);
    videoEl.addEventListener("error", finishOnce);
    card.timer = window.setTimeout(finishOnce, opts.maxMs + 450);

    this.positionCard(card);
    this.syncMuteButtons();
    void this.tryAutoplay(videoEl, opts.forceMuted ? null : tapSoundBtn, opts.forceMuted);

    return card;
  }

  // --- Mid-match KO directly over defeated player's board ---

  public playMidMatchKo(msg: PlayerEliminatedMessage, isSelf: boolean): void {
    if (msg.isFinalElimination || !msg.videoUrl) return;
    if (this.postMatchActive || this.isShowcaseOpen()) return;

    const role: BoardCardRole = isSelf ? "mid-self" : "mid-opp";
    if (!isSelf) {
      const anchor = this.cb.getBoardAnchorRect(msg.sessionId);
      const mountW = anchor?.mountW || this.els.boardVideoCards.clientWidth || window.innerWidth;
      const mountH =
        anchor?.mountH || this.els.boardVideoCards.clientHeight || Math.max(260, window.innerHeight - 90);
      if (
        !computeBoardVideoBox({
          role,
          anchor,
          mountW,
          mountH,
          postMatchActive: this.postMatchActive,
        })
      ) {
        return;
      }
    }

    const ord = formatOrdinal(msg.placement).toUpperCase();
    const title = isSelf
      ? `${ord} PLACE · ${msg.videoName || "KO CLIP"}`
      : `KO · ${ord} · ${msg.name}`;
    const maxMs = isSelf
      ? Math.min(MAX_SHOWCASE_VIDEO_MS, msg.videoDurationMs || MAX_SHOWCASE_VIDEO_MS)
      : Math.min(8_000, msg.videoDurationMs || 8_000);

    const key = `mid:${msg.sessionId}`;
    this.createBoardCard({
      key,
      sessionId: msg.sessionId,
      role,
      colorIndex: msg.colorIndex,
      title,
      videoUrl: msg.videoUrl,
      videoDurationMs: msg.videoDurationMs,
      forceMuted: !isSelf,
      showClose: true,
      maxMs,
      onDone: () => this.removeBoardCard(key),
    });
  }

  // --- Post-match Winner-Only Victory Video directly on the Match screen ---

  public playPostMatchOnBoard(msg: MatchShowcaseMessage): void {
    const hasWinnerVideo = !msg.isSolo && Boolean(msg.winner?.videoUrl);
    this.lastShowcase = hasWinnerVideo ? msg : null;

    if (!hasWinnerVideo || !msg.winner) {
      this.cb.onPostMatchShowcaseDone();
      return;
    }

    this.clearAllBoardCards();
    this.postMatchActive = true;
    this.els.showcaseBar.classList.remove("hidden");
    this.syncMuteButtons();
    this.playBoardWinner(msg.winner);
  }

  private playBoardWinner(entry: PodiumShowcaseEntry): void {
    this.els.showcaseBarLabel.textContent = `🏆 WINNER · ${entry.name.toUpperCase()}`;
    this.els.showcaseNextBtn.textContent = "View Rankings →";
    const maxMs = Math.min(MAX_SHOWCASE_VIDEO_MS, entry.videoDurationMs || MAX_SHOWCASE_VIDEO_MS);
    this.createBoardCard({
      key: "post:winner",
      sessionId: entry.sessionId,
      role: "winner",
      colorIndex: entry.colorIndex,
      badge: "WINNER",
      title: entry.name,
      videoUrl: entry.videoUrl,
      videoDurationMs: entry.videoDurationMs,
      forceMuted: false,
      showClose: false,
      maxMs,
      onDone: () => this.finishPostMatchOnBoard(),
    });
  }

  private advancePostMatchOnBoard(): void {
    if (!this.postMatchActive) return;
    this.finishPostMatchOnBoard();
  }

  public finishPostMatchOnBoard(): void {
    if (!this.postMatchActive && this.boardCards.size === 0) return;
    this.postMatchActive = false;
    this.clearAllBoardCards();
    this.els.showcaseBar.classList.add("hidden");
    this.cb.onVideoStopped?.();
    this.cb.onPostMatchShowcaseDone();
  }

  // --- Replay Winner Victory Video Modal (from Results screen button) ---

  public playMatchShowcase(msg: MatchShowcaseMessage): void {
    if (msg.isSolo || !msg.winner?.videoUrl) return;

    this.clearAllBoardCards();
    this.lastShowcase = msg;
    this.currentShowcase = msg;
    this.syncMuteButtons();
    this.els.overlay.classList.remove("hidden");

    this.resetVideo(this.els.winnerVideo);
    this.resetVideo(this.els.runnerVideo);
    this.els.winnerTapSoundBtn.classList.add("hidden");
    this.els.runnerTapSoundBtn.classList.add("hidden");
    this.els.winnerStage.classList.remove("is-playing", "is-finished");
    this.els.runnerStage.classList.remove("is-playing", "is-finished");

    this.els.grid.classList.add("is-solo");
    this.els.runnerStage.classList.add("hidden");
    this.populateStageHeader(
      msg.winner,
      this.els.winnerBadge,
      this.els.winnerName,
      this.els.winnerScore,
      "🏆 WINNER · 1ST PLACE",
    );
    this.els.winnerSlate.classList.add("hidden");
    this.els.phaseLabel.textContent = "VICTORY VIDEO";
    this.els.nextBtn.textContent = "Back to Rankings →";
    this.showcaseStep = "winner";
    this.startStageVideo(
      this.els.winnerVideo,
      this.els.winnerStage,
      this.els.winnerTapSoundBtn,
      msg.winner,
      () => this.closeShowcase(),
    );
  }

  private playReplayWinnerStage(): void {
    this.clearShowcaseTimer();
    const msg = this.currentShowcase;
    if (!msg) {
      this.closeShowcase();
      return;
    }

    this.els.runnerStage.classList.remove("is-playing");
    if (msg.runnerUp?.videoUrl) {
      this.els.runnerVideo.pause();
      this.els.runnerStage.classList.add("is-finished");
    }

    if (!msg.winner?.videoUrl) {
      this.closeShowcase();
      return;
    }

    this.showcaseStep = "winner";
    this.els.phaseLabel.textContent = "PODIUM · WINNER SPOTLIGHT";
    this.els.nextBtn.textContent = "View Rankings →";
    this.els.winnerSlate.classList.add("hidden");

    this.startStageVideo(
      this.els.winnerVideo,
      this.els.winnerStage,
      this.els.winnerTapSoundBtn,
      msg.winner,
      () => this.closeShowcase(),
    );
  }

  private advanceReplayShowcase(): void {
    if (this.showcaseStep === "runner") {
      this.playReplayWinnerStage();
    } else {
      this.closeShowcase();
    }
  }

  private populateStageHeader(
    entry: PodiumShowcaseEntry,
    badgeEl: HTMLElement,
    nameEl: HTMLElement,
    scoreEl: HTMLElement,
    badgeText: string,
  ): void {
    badgeEl.textContent = badgeText;
    nameEl.textContent = entry.name;
    scoreEl.textContent = `${entry.score.toLocaleString()} pts`;
  }

  private startStageVideo(
    video: HTMLVideoElement,
    stage: HTMLElement,
    tapSoundBtn: HTMLButtonElement,
    entry: PodiumShowcaseEntry,
    onTimeout: () => void,
  ): void {
    this.clearShowcaseTimer();
    stage.classList.add("is-playing");
    tapSoundBtn.classList.add("hidden");

    video.src = entry.videoUrl;
    video.currentTime = 0;
    video.volume = this.cb.getVolume();
    video.muted = this.cb.isMuted();

    const maxMs = Math.min(MAX_SHOWCASE_VIDEO_MS, entry.videoDurationMs || MAX_SHOWCASE_VIDEO_MS);
    this.showcaseTimer = window.setTimeout(onTimeout, maxMs + 500);

    void this.tryAutoplay(video, tapSoundBtn, false);
  }

  private async tryAutoplay(
    video: HTMLVideoElement,
    tapSoundBtn: HTMLButtonElement | null,
    forceMuted: boolean,
  ): Promise<void> {
    try {
      await video.play();
    } catch {
      if (!forceMuted) {
        video.muted = true;
        if (tapSoundBtn && !this.cb.isMuted()) {
          tapSoundBtn.classList.remove("hidden");
        }
        void video.play().catch(() => {});
      }
    }
  }

  public replayLastShowcase(): void {
    if (this.lastShowcase) {
      this.playMatchShowcase(this.lastShowcase);
    }
  }

  public closeShowcase(): void {
    this.clearShowcaseTimer();
    this.showcaseStep = "idle";
    this.currentShowcase = null;
    this.resetVideo(this.els.winnerVideo);
    this.resetVideo(this.els.runnerVideo);
    this.els.winnerTapSoundBtn.classList.add("hidden");
    this.els.runnerTapSoundBtn.classList.add("hidden");
    this.els.winnerStage.classList.remove("is-playing", "is-finished");
    this.els.runnerStage.classList.remove("is-playing", "is-finished");
    this.els.overlay.classList.add("hidden");
    this.cb.onVideoStopped?.();
  }

  public stopAll(): void {
    this.postMatchActive = false;
    this.clearAllBoardCards();
    this.els.showcaseBar.classList.add("hidden");
    this.closeShowcase();
  }

  private clearShowcaseTimer(): void {
    if (this.showcaseTimer !== null) {
      window.clearTimeout(this.showcaseTimer);
      this.showcaseTimer = null;
    }
  }

  private resetVideo(video: HTMLVideoElement): void {
    try {
      video.pause();
      video.removeAttribute("src");
      video.load();
    } catch {
      // ignore
    }
  }
}

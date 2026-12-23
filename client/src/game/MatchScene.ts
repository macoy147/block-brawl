import Phaser from "phaser";
import {
  BoardEngine,
  CELL_TO_PIECE,
  DIFFICULTIES,
  FLOW_DIRECTION_INFO,
  GARBAGE_CELL_BASE,
  GARBAGE_WARNING_MS,
  HIDDEN_ROWS,
  MAPS,
  PIECE_COLORS,
  PIECE_SHAPES,
  PLAYER_COLORS,
  formatOrdinal,
  getClearLabel,
  getPieceCells,
  getTouchMoveCanonicalDx,
  getVisualDimensions,
  isHorizontalFlow,
  logicalToVisualCell,
  mapKeyCodeToFlowAction,
  rotatePieceOffsetForFlow,
  type BoardSnapshot,
  type DifficultyId,
  type FlowDirection,
  type FlowMode,
  type LockResult,
  type MapId,
  type PendingGarbageEntry,
  type PieceLockMessage,
  type PiecePoseMessage,
  type PieceType,
  type PlayerStateView,
  type RoomStateView,
  type RotationState,
} from "@block-brawl/shared";
import { computeMatchLayout, type MatchLayout, type Rect } from "./Layout.js";
import { DEFAULT_THEME_ID, getTheme, type GameTheme, type ThemeId } from "../theme/themes.js";

export interface OpponentView {
  sessionId: string;
  name: string;
  colorIndex: number;
  seatIndex: number;
  connected: boolean;
  alive: boolean;
  targetId: string;
  boardCells: string;
  activeType: string;
  activeX: number;
  activeY: number;
  activeRot: number;
  pendingGarbage: Array<{
    id: string;
    rows: number;
    senderName: string;
    senderColorIndex: number;
    readyAt: number;
  }>;
  activeEmote: string;
  emoteExpiresAt: number;
  placement: number;
  voiceJoined: boolean;
  voiceMuted: boolean;
  voiceSpeaking: boolean;
}

export interface MatchSceneCallbacks {
  getServerNow: () => number;
  getMySessionId: () => string;
  getRoomState: () => RoomStateView | null;
  isModalOpen: () => boolean;
  isHoldingMatchScreen: () => boolean;
  onPiecePose: (msg: PiecePoseMessage) => void;
  onPieceLock: (msg: PieceLockMessage) => void;
  onSetTarget: (targetId: string) => void;
  onSoundboardKey: (slotIndex: number) => void;
  onEmoteKey: (emoteId: number) => void;
  onPlaySfx: (key:
    | "sfx-move"
    | "sfx-rotate"
    | "sfx-drop"
    | "sfx-clear"
    | "sfx-quad"
    | "sfx-warning"
    | "sfx-garbage"
    | "sfx-countdown"
    | "sfx-go"
    | "sfx-ko"
    | "sfx-win") => void;
  onLocalStatusChange: (alive: boolean) => void;
}

const DAS_MS = 133;
const ARR_MS = 33;
const POSE_INTERVAL_MS = 80;

interface RowClearEffect {
  rows: number[];
  startedAt: number;
  durationMs: number;
  color: number;
  isSpecial: boolean;
}

interface DrawCellOpts {
  isPiece?: boolean;
  isGarbage?: boolean;
}

function hexToInt(hex: string): number {
  return parseInt(hex.replace("#", ""), 16);
}

function mixColor(color: number, target: number, amount: number): number {
  const r1 = (color >> 16) & 0xff;
  const g1 = (color >> 8) & 0xff;
  const b1 = color & 0xff;
  const r2 = (target >> 16) & 0xff;
  const g2 = (target >> 8) & 0xff;
  const b2 = target & 0xff;
  const r = Math.round(r1 + (r2 - r1) * amount);
  const g = Math.round(g1 + (g2 - g1) * amount);
  const b = Math.round(b1 + (b2 - b1) * amount);
  return (r << 16) | (g << 8) | b;
}

export class MatchScene extends Phaser.Scene {
  private callbacks: MatchSceneCallbacks;
  private g!: Phaser.GameObjects.Graphics;
  private theme: GameTheme = getTheme(DEFAULT_THEME_ID);

  private localEngine: BoardEngine | null = null;
  private mapId: MapId = "standard";
  private difficultyId: DifficultyId = "normal";
  private attackMode: "everyone" | "target" = "everyone";
  private flowMode: FlowMode = "down";
  private activeFlow: FlowDirection = "down";
  private countdownKind: "" | "start" | "flow" = "";
  private isSolo = true;
  private phase: string = "lobby";
  private phaseEndsAt = 0;
  private usedHoldThisDrop = false;
  private lastCountdownShown = -1;
  private lastPoseSentAt = 0;
  private lastPoseSig = "";
  private slidePieceIndex = -1;
  private slideLastY = -1;
  private slideOffset = 0;
  private lastAliveReported = true;
  private textCache = new WeakMap<
    Phaser.GameObjects.Text,
    { text?: string; fontSize?: string; color?: string; bg?: string }
  >();

  // Input state (canonical lateral axis: -1 or +1)
  private heldNegLateral = false;
  private heldPosLateral = false;
  private heldSoftDrop = false;
  private moveDir: -1 | 0 | 1 = 0;
  private dasTimer = 0;
  private arrTimer = 0;

  // Layout cache
  private opponentHitboxes: Array<{ sessionId: string; rect: Rect }> = [];
  private lastLayout: MatchLayout | null = null;
  private lastOpponentOrder: string[] = [];

  // Pooled text objects (avoid per-frame allocations)
  private holdLabel!: Phaser.GameObjects.Text;
  private nextLabel!: Phaser.GameObjects.Text;
  private myHeaderLabel!: Phaser.GameObjects.Text;
  private flowBadgeText!: Phaser.GameObjects.Text;
  private statsText!: Phaser.GameObjects.Text;
  private clearCallout!: Phaser.GameObjects.Text;
  private clearCalloutUntil = 0;
  private rowClearEffects: RowClearEffect[] = [];
  private flowBannerText!: Phaser.GameObjects.Text;
  private countdownText!: Phaser.GameObjects.Text;
  private myEmoteText!: Phaser.GameObjects.Text;
  private myElimSubText!: Phaser.GameObjects.Text;

  private oppNameTexts: Phaser.GameObjects.Text[] = [];
  private oppTagTexts: Phaser.GameObjects.Text[] = [];
  private oppEmoteTexts: Phaser.GameObjects.Text[] = [];
  private oppOverlayTexts: Phaser.GameObjects.Text[] = [];
  private garbageTagTexts: Phaser.GameObjects.Text[] = [];

  private boundKeyDown: (e: KeyboardEvent) => void;
  private boundKeyUp: (e: KeyboardEvent) => void;
  private boundBlur: () => void;

  constructor(callbacks: MatchSceneCallbacks) {
    super("MatchScene");
    this.callbacks = callbacks;
    this.boundKeyDown = (e) => this.handleKeyDown(e);
    this.boundKeyUp = (e) => this.handleKeyUp(e);
    this.boundBlur = () => this.resetHeldKeys();
  }

  create(): void {
    this.cameras.main.setBackgroundColor(this.theme.canvas.bg);
    this.g = this.add.graphics();

    const fontFamily = 'system-ui, -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif';
    const tc = this.theme.canvas;
    const makeLabel = (size: number, color: string, bold = true) =>
      this.add
        .text(0, 0, "", {
          fontFamily,
          fontSize: `${size}px`,
          color,
          fontStyle: bold ? "bold" : "normal",
        })
        .setVisible(false);

    this.holdLabel = makeLabel(10, tc.textMuted);
    this.holdLabel.setText("HOLD");
    this.nextLabel = makeLabel(10, tc.textMuted);
    this.nextLabel.setText("NEXT");
    this.myHeaderLabel = makeLabel(12, tc.textPrimary);
    this.flowBadgeText = makeLabel(10, tc.accentText).setOrigin(1, 0);
    this.statsText = makeLabel(11, tc.textStats, false);
    this.clearCallout = makeLabel(13, tc.textPrimary).setOrigin(0.5, 0.5).setDepth(15);
    this.flowBannerText = this.add
      .text(0, 0, "", {
        fontFamily,
        fontSize: "16px",
        color: tc.goldText,
        fontStyle: "bold",
        backgroundColor: tc.bannerBg,
        padding: { x: 10, y: 4 },
      })
      .setOrigin(0.5, 0.5)
      .setDepth(20)
      .setVisible(false);
    this.countdownText = makeLabel(56, tc.textPrimary).setOrigin(0.5, 0.5).setDepth(20);
    this.myEmoteText = this.add
      .text(0, 0, "", {
        fontFamily,
        fontSize: "18px",
        color: tc.emoteText,
        backgroundColor: tc.emoteBg,
        fontStyle: "bold",
        padding: { x: 12, y: 6 },
      })
      .setOrigin(0.5, 0.5)
      .setDepth(15)
      .setVisible(false);
    this.myElimSubText = this.add
      .text(0, 0, "", {
        fontFamily,
        fontSize: "12px",
        color: tc.elimSubText,
        backgroundColor: tc.elimSubBg,
        fontStyle: "bold",
        padding: { x: 8, y: 3 },
      })
      .setOrigin(0.5, 0.5)
      .setDepth(15)
      .setVisible(false);

    for (let i = 0; i < 7; i++) {
      this.oppNameTexts.push(makeLabel(11, tc.textPrimary));
      this.oppTagTexts.push(makeLabel(9, tc.dangerText).setOrigin(1, 0));
      this.oppEmoteTexts.push(
        this.add
          .text(0, 0, "", {
            fontFamily,
            fontSize: "12px",
            color: tc.emoteText,
            backgroundColor: tc.emoteBg,
            fontStyle: "bold",
            padding: { x: 6, y: 3 },
          })
          .setOrigin(0.5, 0.5)
          .setVisible(false),
      );
      this.oppOverlayTexts.push(makeLabel(10, tc.textMuted).setOrigin(0.5, 0.5));
    }

    for (let i = 0; i < 10; i++) {
      this.garbageTagTexts.push(
        this.add
          .text(0, 0, "", {
            fontFamily,
            fontSize: "10px",
            color: tc.garbageTagText,
            fontStyle: "bold",
            backgroundColor: tc.garbageTagBg,
            padding: { x: 4, y: 1 },
          })
          .setOrigin(0.5, 0.5)
          .setVisible(false),
      );
    }

    this.input.on("pointerdown", (pointer: Phaser.Input.Pointer) => {
      if (this.phase !== "playing" || this.attackMode !== "target") return;
      if (!this.localEngine || !this.localEngine.alive) return;
      for (const hb of this.opponentHitboxes) {
        const r = hb.rect;
        if (pointer.x >= r.x && pointer.x <= r.x + r.w && pointer.y >= r.y && pointer.y <= r.y + r.h) {
          this.callbacks.onSetTarget(hb.sessionId);
          return;
        }
      }
    });

    window.addEventListener("keydown", this.boundKeyDown);
    window.addEventListener("keyup", this.boundKeyUp);
    window.addEventListener("blur", this.boundBlur);

    if (this.cameras?.main) {
      this.cameras.main.setViewport(0, 0, this.scale.width, this.scale.height);
    }

    this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => {
      window.removeEventListener("keydown", this.boundKeyDown);
      window.removeEventListener("keyup", this.boundKeyUp);
      window.removeEventListener("blur", this.boundBlur);
    });
  }

  private syncText(
    obj: Phaser.GameObjects.Text,
    opts: { text?: string; fontSize?: string; color?: string; bg?: string },
  ): Phaser.GameObjects.Text {
    let cached = this.textCache.get(obj);
    if (!cached) {
      cached = {};
      this.textCache.set(obj, cached);
    }
    if (opts.text !== undefined && cached.text !== opts.text) {
      cached.text = opts.text;
      obj.setText(opts.text);
    }
    if (opts.fontSize !== undefined && cached.fontSize !== opts.fontSize) {
      cached.fontSize = opts.fontSize;
      obj.setFontSize(opts.fontSize);
    }
    if (opts.color !== undefined && cached.color !== opts.color) {
      cached.color = opts.color;
      obj.setColor(opts.color);
    }
    if (opts.bg !== undefined && cached.bg !== opts.bg) {
      cached.bg = opts.bg;
      obj.setBackgroundColor(opts.bg);
    }
    return obj;
  }

  public setTheme(themeId: ThemeId): void {
    this.theme = getTheme(themeId);
    const tc = this.theme.canvas;
    if (this.cameras?.main) {
      this.cameras.main.setBackgroundColor(tc.bg);
    }
    this.textCache = new WeakMap();
    if (!this.holdLabel) return;
    this.syncText(this.holdLabel, { color: tc.textMuted });
    this.syncText(this.nextLabel, { color: tc.textMuted });
    this.syncText(this.myHeaderLabel, { color: tc.textPrimary });
    this.syncText(this.flowBadgeText, { color: tc.accentText });
    this.syncText(this.statsText, { color: tc.textStats });
    this.syncText(this.clearCallout, { color: tc.textPrimary });
    this.syncText(this.flowBannerText, { color: tc.goldText, bg: tc.bannerBg });
    this.syncText(this.countdownText, { color: tc.textPrimary });
    this.syncText(this.myEmoteText, { color: tc.emoteText, bg: tc.emoteBg });
    this.syncText(this.myElimSubText, { color: tc.elimSubText, bg: tc.elimSubBg });
    for (let i = 0; i < 7; i++) {
      this.syncText(this.oppEmoteTexts[i], { color: tc.emoteText, bg: tc.emoteBg });
      this.syncText(this.oppOverlayTexts[i], { color: tc.textMuted });
    }
    for (const t of this.garbageTagTexts) {
      this.syncText(t, { color: tc.garbageTagText, bg: tc.garbageTagBg });
    }
  }

  public reset(): void {
    this.phase = "lobby";
    this.phaseEndsAt = 0;
    this.flowMode = "down";
    this.activeFlow = "down";
    this.countdownKind = "";
    this.localEngine = null;
    this.rowClearEffects = [];
    this.lastCountdownShown = -1;
    this.lastPoseSentAt = 0;
    this.lastPoseSig = "";
    this.slidePieceIndex = -1;
    this.slideLastY = -1;
    this.slideOffset = 0;
    this.usedHoldThisDrop = false;
    this.clearCalloutUntil = 0;
    this.lastAliveReported = true;
    this.opponentHitboxes = [];
    this.lastLayout = null;
    this.lastOpponentOrder = [];
    this.resetHeldKeys();
  }

  public getBoardAnchorRect(
    sessionId: string,
  ): { rect: Rect; cardRect: Rect; mountW: number; mountH: number; isSelf: boolean; isCompact: boolean } | null {
    if (!this.lastLayout || !this.scale) return null;
    const mountW = this.scale.width;
    const mountH = this.scale.height;
    if (sessionId === this.callbacks.getMySessionId()) {
      return {
        rect: this.lastLayout.myBoard,
        cardRect: this.lastLayout.myBoard,
        mountW,
        mountH,
        isSelf: true,
        isCompact: this.lastLayout.isCompact,
      };
    }
    const idx = this.lastOpponentOrder.indexOf(sessionId);
    if (idx >= 0 && this.lastLayout.opponents[idx]) {
      const slot = this.lastLayout.opponents[idx];
      return {
        rect: slot.board,
        cardRect: slot.card,
        mountW,
        mountH,
        isSelf: false,
        isCompact: this.lastLayout.isCompact,
      };
    }
    return null;
  }

  public syncRoomMeta(state: RoomStateView | null): void {
    if (!state) return;
    const prevPhase = this.phase;
    const prevFlow = this.activeFlow;
    this.phase = state.phase;
    this.phaseEndsAt = state.phaseEndsAt;
    this.mapId = (state.mapId || "standard") as MapId;
    this.difficultyId = (state.difficultyId || "normal") as DifficultyId;
    this.attackMode = state.attackMode === "target" ? "target" : "everyone";
    this.flowMode = (state.flowMode || "down") as FlowMode;
    this.activeFlow = (state.activeFlow || "down") as FlowDirection;
    this.countdownKind =
      state.countdownKind === "flow"
        ? "flow"
        : state.countdownKind === "start"
          ? "start"
          : "";
    this.isSolo = (state.initialPlayerCount ?? 1) <= 1;

    if (prevFlow !== this.activeFlow) {
      this.rowClearEffects = [];
      this.resetHeldKeys();
    }

    if (prevPhase !== "countdown" && this.phase === "countdown") {
      this.lastCountdownShown = -1;
      if (this.countdownKind !== "flow") {
        this.localEngine = new BoardEngine(this.mapId, this.difficultyId, state.matchSeed || 1);
        this.usedHoldThisDrop = false;
        this.lastPoseSig = "";
        this.rowClearEffects = [];
        this.lastAliveReported = true;
        this.callbacks.onLocalStatusChange(true);
      }
      this.resetHeldKeys();
    }

    if (prevPhase !== "flow_pick" && this.phase === "flow_pick") {
      this.resetHeldKeys();
      this.callbacks.onPlaySfx(state.flowTriggerReason === "timer" ? "sfx-warning" : "sfx-quad");
    }

    if (prevPhase !== "playing" && this.phase === "playing") {
      this.callbacks.onPlaySfx("sfx-go");
    }

    if (this.phase === "results" && prevPhase === "playing") {
      const myId = this.callbacks.getMySessionId();
      if (state.winnerId && state.winnerId === myId) {
        this.callbacks.onPlaySfx("sfx-win");
      }
      this.resetHeldKeys();
    }

    if (this.phase === "lobby" || this.phase === "voting") {
      this.rowClearEffects = [];
      this.resetHeldKeys();
    }
  }

  public applyBoardSync(snapshot: BoardSnapshot, reason: string): void {
    this.mapId = snapshot.mapId;
    this.difficultyId = snapshot.difficultyId;
    const engine = new BoardEngine(snapshot.mapId, snapshot.difficultyId, snapshot.seed);
    engine.loadSnapshot(snapshot);
    this.localEngine = engine;
    if (reason === "start" || reason === "reconnect" || reason === "resync" || reason === "flow-shift") {
      this.usedHoldThisDrop = false;
      this.lastPoseSig = "";
      this.slidePieceIndex = -1;
      this.slideLastY = -1;
      this.slideOffset = 0;
    }
    if (engine.alive !== this.lastAliveReported) {
      this.lastAliveReported = engine.alive;
      this.callbacks.onLocalStatusChange(engine.alive);
    }
  }

  public applyIncomingGarbage(entry: PendingGarbageEntry): void {
    if (!this.localEngine) return;
    this.localEngine.queueGarbage(entry);
    this.callbacks.onPlaySfx("sfx-warning");
  }

  public resetHeldKeys(): void {
    this.heldNegLateral = false;
    this.heldPosLateral = false;
    this.heldSoftDrop = false;
    this.moveDir = 0;
    this.dasTimer = 0;
    this.arrTimer = 0;
  }

  private setCanonicalLateral(dir: -1 | 1, down: boolean): void {
    if (this.phase !== "playing" || !this.localEngine?.alive || !this.localEngine.active) {
      if (dir === -1) this.heldNegLateral = false;
      else this.heldPosLateral = false;
      if (!down && this.moveDir === dir) {
        this.moveDir = dir === -1 ? (this.heldPosLateral ? 1 : 0) : (this.heldNegLateral ? -1 : 0);
      }
      return;
    }
    if (down) {
      const already = dir === -1 ? this.heldNegLateral : this.heldPosLateral;
      if (!already) {
        if (dir === -1) this.heldNegLateral = true;
        else this.heldPosLateral = true;
        this.moveDir = dir;
        this.dasTimer = 0;
        this.arrTimer = 0;
        if (this.localEngine.move(dir, 0)) this.callbacks.onPlaySfx("sfx-move");
      }
    } else {
      if (dir === -1) this.heldNegLateral = false;
      else this.heldPosLateral = false;
      this.moveDir = dir === -1 ? (this.heldPosLateral ? 1 : 0) : (this.heldNegLateral ? -1 : 0);
      this.dasTimer = 0;
      this.arrTimer = 0;
    }
  }

  // Virtual touch-control API (shares identical local prediction path with keyboard)
  public setVirtualMoveSlot(slot: "first" | "second", down: boolean): void {
    const dx = getTouchMoveCanonicalDx(slot, this.activeFlow);
    this.setCanonicalLateral(dx, down);
  }

  public setVirtualSoftDrop(down: boolean): void {
    const active = down && this.phase === "playing" && Boolean(this.localEngine?.alive);
    if (active && !this.heldSoftDrop && this.localEngine?.softDropStep()) {
      this.callbacks.onPlaySfx("sfx-move");
    }
    this.heldSoftDrop = active;
  }

  public triggerRotate(dir: 1 | -1): void {
    if (this.phase !== "playing" || !this.localEngine?.alive || !this.localEngine.active) return;
    if (this.localEngine.rotate(dir)) this.callbacks.onPlaySfx("sfx-rotate");
  }

  public triggerHold(): void {
    if (this.phase !== "playing" || !this.localEngine?.alive || !this.localEngine.active) return;
    if (this.localEngine.holdPiece()) {
      this.usedHoldThisDrop = true;
      this.slidePieceIndex = -1;
      this.slideLastY = -1;
      this.slideOffset = 0;
      this.callbacks.onPlaySfx("sfx-rotate");
    }
  }

  public triggerHardDrop(): void {
    if (this.phase !== "playing" || !this.localEngine?.alive || !this.localEngine.active) return;
    this.performHardDrop();
  }

  public triggerCycleTarget(): void {
    if (this.phase !== "playing" || this.attackMode !== "target" || !this.localEngine?.alive) return;
    this.cycleTarget();
  }

  private getSlotIndexFromEvent(e: KeyboardEvent): number | null {
    if (e.code.startsWith("Digit")) {
      const n = Number(e.code.slice(5));
      if (n >= 1 && n <= 9) return n - 1;
      if (n === 0) return 9;
    }
    if (e.code.startsWith("Numpad")) {
      const n = Number(e.code.slice(6));
      if (n >= 1 && n <= 9) return n - 1;
      if (n === 0) return 9;
    }
    return null;
  }

  private handleKeyDown(e: KeyboardEvent): void {
    if (this.phase !== "playing" || this.callbacks.isModalOpen()) return;
    const target = e.target as HTMLElement | null;
    if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) {
      return;
    }

    // Soundboard (alive: 1..9, 0 -> slots 0..9) or Emotes (eliminated: 1..9 -> ids 1..9)
    const slotIdx = this.getSlotIndexFromEvent(e);
    if (slotIdx !== null) {
      e.preventDefault();
      if (e.repeat) return;
      if (this.localEngine && this.localEngine.alive) {
        this.callbacks.onSoundboardKey(slotIdx);
      } else if (slotIdx < 9) {
        this.callbacks.onEmoteKey(slotIdx + 1);
      }
      return;
    }

    // Target cycling in Target mode
    if (e.code === "Tab" && this.attackMode === "target") {
      e.preventDefault();
      if (!e.repeat && this.localEngine?.alive) {
        this.cycleTarget();
      }
      return;
    }

    if (!this.localEngine || !this.localEngine.alive || !this.localEngine.active) return;

    const action = mapKeyCodeToFlowAction(e.code, this.activeFlow);
    if (!action) return;

    e.preventDefault();
    switch (action) {
      case "lateral-neg":
        this.setCanonicalLateral(-1, true);
        break;
      case "lateral-pos":
        this.setCanonicalLateral(1, true);
        break;
      case "soft-drop":
        if (!this.heldSoftDrop && this.localEngine.softDropStep()) {
          this.callbacks.onPlaySfx("sfx-move");
        }
        this.heldSoftDrop = true;
        break;
      case "rotate-cw":
        if (!e.repeat && this.localEngine.rotate(1)) {
          this.callbacks.onPlaySfx("sfx-rotate");
        }
        break;
      case "rotate-ccw":
        if (!e.repeat && this.localEngine.rotate(-1)) {
          this.callbacks.onPlaySfx("sfx-rotate");
        }
        break;
      case "hold":
        if (!e.repeat && this.localEngine.holdPiece()) {
          this.usedHoldThisDrop = true;
          this.slidePieceIndex = -1;
          this.slideLastY = -1;
          this.slideOffset = 0;
          this.callbacks.onPlaySfx("sfx-rotate");
        }
        break;
      case "hard-drop":
        if (!e.repeat) {
          this.performHardDrop();
        }
        break;
    }
  }

  private handleKeyUp(e: KeyboardEvent): void {
    const action = mapKeyCodeToFlowAction(e.code, this.activeFlow);
    switch (action) {
      case "lateral-neg":
        this.setCanonicalLateral(-1, false);
        break;
      case "lateral-pos":
        this.setCanonicalLateral(1, false);
        break;
      case "soft-drop":
        this.heldSoftDrop = false;
        break;
    }
  }

  private cycleTarget(): void {
    const state = this.callbacks.getRoomState();
    if (!state) return;
    const myId = this.callbacks.getMySessionId();
    const me = state.players.get(myId);
    if (!me) return;

    const aliveOpps = this.getOpponents(state).filter((o) => o.alive);
    if (aliveOpps.length === 0) return;

    const idx = aliveOpps.findIndex((o) => o.sessionId === me.targetId);
    const next = aliveOpps[(idx + 1) % aliveOpps.length];
    this.callbacks.onSetTarget(next.sessionId);
  }

  private performHardDrop(): void {
    const engine = this.localEngine;
    if (!engine || !engine.alive || !engine.active) return;

    const pieceIndex = engine.pieceIndex;
    const usedHold = this.usedHoldThisDrop;
    const type = engine.active.type;
    const x = engine.active.x;
    const gy = engine.getGhostY();
    const dropDist = gy - engine.active.y;
    const rot = engine.active.rot;
    const lastActionWasRotation = dropDist === 0 ? engine.active.lastActionWasRotation : false;
    const lastKickIndex = dropDist === 0 ? engine.active.lastKickIndex : -1;
    const softDropCells = engine.active.softDropCells;

    const res = engine.hardDrop(this.callbacks.getServerNow(), this.isSolo);
    this.usedHoldThisDrop = false;
    this.lastPoseSig = "";
    this.slidePieceIndex = -1;
    this.slideLastY = -1;
    this.slideOffset = 0;
    this.callbacks.onPlaySfx("sfx-drop");

    this.callbacks.onPieceLock({
      pieceIndex,
      usedHold,
      type,
      x,
      y: gy,
      rot,
      lastActionWasRotation,
      lastKickIndex,
      hardDropDist: dropDist,
      softDropCells,
    });

    if (res) this.handleLockFeedback(res);
  }

  private handleLockFeedback(res: LockResult): void {
    if (res.linesCleared > 0) {
      const label = getClearLabel(res.clearKind);
      const tags: string[] = [];
      if (label) tags.push(label.toUpperCase());
      if (res.isB2B) tags.push("B2B");
      if (res.isPerfectClear) tags.push("PERFECT CLEAR");
      if (res.comboCount >= 3) tags.push(`${res.comboCount} COMBO`);

      if (tags.length > 0) {
        this.clearCallout.setText(tags.join(" · "));
        this.clearCalloutUntil = performance.now() + 1400;
      }

      const isSpecial =
        res.clearKind === "quad" || res.clearKind.startsWith("tspin") || res.isPerfectClear;

      if (res.clearedRows.length > 0) {
        const tc = this.theme.canvas;
        this.rowClearEffects.push({
          rows: [...res.clearedRows],
          startedAt: performance.now(),
          durationMs: isSpecial ? 320 : 240,
          color: isSpecial ? tc.clearSpecialColor : tc.clearNormalColor,
          isSpecial,
        });
        if (this.rowClearEffects.length > 6) {
          this.rowClearEffects.shift();
        }
      }

      if (isSpecial) {
        this.callbacks.onPlaySfx("sfx-quad");
      } else {
        this.callbacks.onPlaySfx("sfx-clear");
      }
    }

    if (res.risenRows > 0) {
      this.callbacks.onPlaySfx("sfx-garbage");
    }

    if (!res.alive && this.lastAliveReported) {
      this.lastAliveReported = false;
      this.callbacks.onLocalStatusChange(false);
      this.callbacks.onPlaySfx("sfx-ko");
    }
  }

  private getOpponents(state: RoomStateView | null): OpponentView[] {
    if (!state || !state.players) return [];
    const myId = this.callbacks.getMySessionId();
    if (!myId) return [];
    const list: OpponentView[] = [];
    state.players.forEach((p: PlayerStateView, sid: string) => {
      if (sid === myId) return;
      const pending: OpponentView["pendingGarbage"] = [];
      if (p.pendingGarbage) {
        p.pendingGarbage.forEach((g) => {
          pending.push({
            id: g.id,
            rows: g.rows,
            senderName: g.senderName,
            senderColorIndex: g.senderColorIndex,
            readyAt: g.readyAt,
          });
        });
      }
      list.push({
        sessionId: sid,
        name: p.name,
        colorIndex: p.colorIndex,
        seatIndex: p.seatIndex,
        connected: p.connected,
        alive: p.alive,
        targetId: p.targetId,
        boardCells: p.boardCells,
        activeType: p.activeType,
        activeX: p.activeX,
        activeY: p.activeY,
        activeRot: p.activeRot,
        pendingGarbage: pending,
        activeEmote: p.activeEmote,
        emoteExpiresAt: p.emoteExpiresAt,
        placement: p.placement,
        voiceJoined: Boolean(p.voiceJoined),
        voiceMuted: Boolean(p.voiceMuted),
        voiceSpeaking: Boolean(p.voiceSpeaking),
      });
    });
    list.sort((a, b) => a.seatIndex - b.seatIndex);
    return list;
  }

  override update(_time: number, rawDelta: number): void {
    const dt = Math.min(rawDelta, 50);
    const state = this.callbacks.getRoomState();
    const myId = this.callbacks.getMySessionId();
    const shouldRender =
      state &&
      Boolean(myId) &&
      (this.phase === "playing" ||
        this.phase === "countdown" ||
        this.phase === "flow_pick" ||
        (this.phase === "results" && this.callbacks.isHoldingMatchScreen()));
    if (!shouldRender) {
      this.g.clear();
      this.hideAllText();
      return;
    }

    const serverNow = this.callbacks.getServerNow();

    // Update local engine smoothly with zero input latency
    if (this.phase === "playing" && this.localEngine && this.localEngine.alive && this.localEngine.active) {
      // DAS / ARR lateral repeat
      if (this.moveDir !== 0) {
        this.dasTimer += dt;
        if (this.dasTimer >= DAS_MS) {
          this.arrTimer += dt;
          while (this.arrTimer >= ARR_MS) {
            this.arrTimer -= ARR_MS;
            if (this.localEngine.move(this.moveDir, 0)) {
              this.callbacks.onPlaySfx("sfx-move");
            } else {
              break;
            }
          }
        }
      }

      // Capture pre-tick pose in case gravity triggers lock-delay lock
      const pre = this.localEngine.active;
      const preIndex = this.localEngine.pieceIndex;
      const preType = pre.type;
      const preX = pre.x;
      const preY = pre.y;
      const preRot = pre.rot;
      const preWasRot = pre.lastActionWasRotation;
      const preKick = pre.lastKickIndex;
      const preSoft = pre.softDropCells;

      const step = this.localEngine.tick(dt, serverNow, this.isSolo, this.heldSoftDrop);
      if (step.locked) {
        const usedHold = this.usedHoldThisDrop;
        this.usedHoldThisDrop = false;
        this.lastPoseSig = "";
        this.callbacks.onPieceLock({
          pieceIndex: preIndex,
          usedHold,
          type: preType,
          x: preX,
          y: preY,
          rot: preRot,
          lastActionWasRotation: preWasRot,
          lastKickIndex: preKick,
          hardDropDist: 0,
          softDropCells: preSoft,
        });
        this.handleLockFeedback(step.locked);
      } else if (this.localEngine.active) {
        const a = this.localEngine.active;
        // Track downward 1-cell steps for smooth sub-cell visual glide
        if (
          this.localEngine.pieceIndex === this.slidePieceIndex &&
          a.y === this.slideLastY + 1
        ) {
          this.slideOffset = 0.72;
        } else if (
          this.localEngine.pieceIndex !== this.slidePieceIndex ||
          a.y !== this.slideLastY
        ) {
          this.slideOffset = 0;
        }
        this.slidePieceIndex = this.localEngine.pieceIndex;
        this.slideLastY = a.y;
        if (this.localEngine.isGrounded()) {
          this.slideOffset = 0;
        } else if (this.slideOffset > 0) {
          this.slideOffset = Math.max(0, this.slideOffset - dt / 85);
        }

        const poseSig = `${a.type}|${a.x}|${a.y}|${a.rot}`;
        const nowPerf = performance.now();
        if (poseSig !== this.lastPoseSig && nowPerf - this.lastPoseSentAt >= POSE_INTERVAL_MS) {
          this.lastPoseSig = poseSig;
          this.lastPoseSentAt = nowPerf;
          this.callbacks.onPiecePose({
            type: a.type,
            x: a.x,
            y: a.y,
            rot: a.rot,
          });
        }
      }
    }

    this.renderFrame(state, serverNow);
  }

  private hideAllText(): void {
    this.holdLabel.setVisible(false);
    this.nextLabel.setVisible(false);
    this.myHeaderLabel.setVisible(false);
    this.flowBadgeText.setVisible(false);
    this.statsText.setVisible(false);
    this.clearCallout.setVisible(false);
    this.flowBannerText.setVisible(false);
    this.countdownText.setVisible(false);
    this.myEmoteText.setVisible(false);
    this.myElimSubText.setVisible(false);
    for (let i = 0; i < 7; i++) {
      this.oppNameTexts[i].setVisible(false);
      this.oppTagTexts[i].setVisible(false);
      this.oppEmoteTexts[i].setVisible(false);
      this.oppOverlayTexts[i].setVisible(false);
    }
    for (const t of this.garbageTagTexts) t.setVisible(false);
  }

  private renderFrame(state: RoomStateView, serverNow: number): void {
    const map = MAPS[this.mapId];
    const diff = DIFFICULTIES[this.difficultyId];
    const opponents = this.getOpponents(state);
    const myId = this.callbacks.getMySessionId();
    const me = state.players?.get(myId);
    const flow = this.activeFlow;
    const visDims = getVisualDimensions(map.cols, map.rows, flow);
    const horiz = isHorizontalFlow(flow);

    const w = this.scale.width;
    const h = this.scale.height;

    const layout = computeMatchLayout({
      canvasW: w,
      canvasH: h,
      mapCols: visDims.cols,
      mapRows: visDims.rows,
      nextCount: diff.nextCount,
      opponentCount: opponents.length,
      isHorizontal: horiz,
    });

    const g = this.g;
    const tc = this.theme.canvas;
    g.clear();
    this.hideAllText();
    this.opponentHitboxes = [];
    this.lastLayout = layout;
    this.lastOpponentOrder = opponents.map((o) => o.sessionId);

    // Theme-specific subtle canvas backdrop
    this.drawCanvasBackdrop(w, h);

    // Divider line between own area and opponents grid (desktop side-by-side only)
    if (layout.opponentsArea && !layout.isCompact) {
      g.lineStyle(1, tc.dividerColor, tc.dividerAlpha);
      g.lineBetween(layout.opponentsArea.x - 11, 14, layout.opponentsArea.x - 11, h - 14);
    }

    // --- OWN BOARD ---
    this.renderOwnBoard(layout, me, serverNow, diff.nextCount, map.cols, map.rows, flow);

    // --- COUNTDOWN ---
    if (this.phase === "countdown") {
      const remMs = Math.max(0, this.phaseEndsAt - serverNow);
      const maxSec = this.countdownKind === "flow" ? 2 : 3;
      const sec = Math.max(1, Math.min(maxSec, Math.ceil(remMs / 1000)));
      if (sec !== this.lastCountdownShown) {
        this.lastCountdownShown = sec;
        this.callbacks.onPlaySfx("sfx-countdown");
      }
      const centerX = layout.myBoard.x + layout.myBoard.w / 2;
      const centerY = layout.myBoard.y + layout.myBoard.h / 2;
      if (this.countdownKind === "flow") {
        const info = FLOW_DIRECTION_INFO[flow];
        const b = layout.myBoard;
        const bannerText =
          b.w < 210
            ? `FLOW ${info.shortLabel.toUpperCase()}`
            : `FLOW ${info.arrow} ${info.label.toUpperCase()}`;
        const bannerOffsetY = Math.min(36, Math.max(20, Math.floor(b.h * 0.24)));
        const countOffsetY = Math.min(14, Math.floor(b.h * 0.14));
        const countFontSize = b.h < 130 ? "30px" : layout.isCompact ? "40px" : "56px";
        g.fillStyle(tc.overlayDimColor, tc.overlayDimAlpha);
        g.fillRect(b.x, b.y, b.w, b.h);
        this.syncText(this.flowBannerText, {
          text: bannerText,
          fontSize: b.w < 210 || layout.isCompact ? "11px" : "15px",
        })
          .setPosition(centerX, centerY - bannerOffsetY)
          .setVisible(true);
        this.syncText(this.countdownText, {
          color: "#ffffff",
          fontSize: countFontSize,
          text: String(sec),
        })
          .setPosition(centerX, centerY + countOffsetY)
          .setVisible(true);
      } else {
        this.syncText(this.countdownText, {
          color: tc.textPrimary,
          fontSize: "56px",
          text: String(sec),
        })
          .setPosition(centerX, centerY)
          .setVisible(true);
      }
    }

    // --- CLEAR CALLOUT (small, above board — never covers board) ---
    if (performance.now() < this.clearCalloutUntil && this.clearCallout.text) {
      this.syncText(this.clearCallout, { color: tc.textPrimary })
        .setPosition(layout.myBoard.x + layout.myBoard.w / 2, layout.myBoard.y - 11)
        .setVisible(true);
    }

    // --- OPPONENTS ---
    const myTargetId = me?.targetId ?? "";
    const landingColor = this.flowMode === "chaos" ? tc.landingChaos : tc.landingDefault;
    for (let i = 0; i < opponents.length; i++) {
      const opp = opponents[i];
      const slot = layout.opponents[i];
      if (!slot) continue;

      this.opponentHitboxes.push({ sessionId: opp.sessionId, rect: slot.card });

      const isMyTarget = this.attackMode === "target" && myTargetId === opp.sessionId && opp.alive;
      const isTargetingMe = this.attackMode === "target" && opp.targetId === myId && opp.alive;

      // Card background
      if (this.theme.blockStyle === "pop-ink") {
        g.fillStyle(tc.inkColor, 1);
        g.fillRoundedRect(slot.card.x + 2, slot.card.y + 2, slot.card.w, slot.card.h, tc.cardCornerRadius);
      }
      g.fillStyle(tc.cardBg, 1);
      g.fillRoundedRect(slot.card.x, slot.card.y, slot.card.w, slot.card.h, tc.cardCornerRadius);
      const cardStrokeW = this.theme.blockStyle === "pop-ink" || this.theme.blockStyle === "pocket" ? 1.5 : 1;
      if (isMyTarget) {
        g.lineStyle(2, tc.targetColor, 1);
      } else if (isTargetingMe) {
        g.lineStyle(2, tc.incomingTargetColor, 0.9);
      } else {
        g.lineStyle(cardStrokeW, tc.borderColor, 1);
      }
      g.strokeRoundedRect(slot.card.x, slot.card.y, slot.card.w, slot.card.h, tc.cardCornerRadius);

      // Header color swatch + name
      const pColor = PLAYER_COLORS[opp.colorIndex % PLAYER_COLORS.length];
      const swatchSize = layout.isCompact ? 6 : 8;
      g.fillStyle(hexToInt(pColor), opp.alive ? 1 : 0.4);
      g.fillRect(slot.header.x, slot.header.y + (layout.isCompact ? 2 : 3), swatchSize, swatchSize);

      const maxNameLen = slot.header.w < 70 ? 5 : slot.header.w < 130 ? 8 : 13;
      const shortName = opp.name.length > maxNameLen ? `${opp.name.slice(0, maxNameLen - 1)}…` : opp.name;
      this.syncText(this.oppNameTexts[i], {
        fontSize: layout.isCompact ? "9px" : "11px",
        text: shortName,
        color: opp.alive ? tc.textPrimary : tc.textDim,
      })
        .setPosition(slot.header.x + swatchSize + 3, slot.header.y)
        .setVisible(true);

      const hasOppRightTag =
        (!layout.isCompact || slot.header.w >= 82) && (isMyTarget || isTargetingMe);
      if (opp.voiceJoined && slot.header.w >= 55) {
        const dotR = layout.isCompact ? 2.5 : 3;
        const maxDotX = slot.header.x + slot.header.w - (hasOppRightTag ? (layout.isCompact ? 26 : 46) : 5);
        const dotX = Math.min(maxDotX, this.oppNameTexts[i].x + this.oppNameTexts[i].width + 7);
        const dotY = slot.header.y + (layout.isCompact ? 5 : 7);
        if (dotX > this.oppNameTexts[i].x + 6) {
          this.drawVoiceDot(dotX, dotY, dotR, opp.voiceMuted, opp.voiceSpeaking);
        }
      }

      if (!layout.isCompact || slot.header.w >= 82) {
        if (isMyTarget) {
          this.syncText(this.oppTagTexts[i], {
            text: layout.isCompact ? "TGT" : "TARGET",
            color: tc.dangerText,
          })
            .setPosition(slot.header.x + slot.header.w, slot.header.y + 1)
            .setVisible(true);
        } else if (isTargetingMe) {
          this.syncText(this.oppTagTexts[i], {
            text: "YOU",
            color: tc.goldText,
          })
            .setPosition(slot.header.x + slot.header.w, slot.header.y + 1)
            .setVisible(true);
        }
      }

      // Opponent warning bar
      this.renderWarningBar(slot.warningBar, opp.pendingGarbage, map.rows, serverNow, flow);

      // Opponent board background & grid
      const b = slot.board;
      const cs = slot.cellSize;
      g.fillStyle(tc.boardBg, 1);
      g.fillRect(b.x, b.y, b.w, b.h);
      g.lineStyle(1, tc.gridColor, tc.gridAlpha * 0.8);
      for (let c = 1; c < visDims.cols; c++) {
        g.lineBetween(b.x + c * cs, b.y, b.x + c * cs, b.y + b.h);
      }
      for (let r = 1; r < visDims.rows; r++) {
        g.lineBetween(b.x, b.y + r * cs, b.x + b.w, b.y + r * cs);
      }

      // Opponent locked blocks
      const cells = opp.boardCells;
      if (cells && cells.length >= map.cols * map.rows) {
        for (let r = 0; r < map.rows; r++) {
          for (let c = 0; c < map.cols; c++) {
            const ch = cells[r * map.cols + c];
            if (ch === ".") continue;
            const decoded = BoardEngine.decodeCellChar(ch);
            let colorInt = tc.garbageBaseColor;
            if (decoded.kind === "piece" && decoded.piece) {
              colorInt = hexToInt(tc.pieces[decoded.piece]);
            } else if (decoded.kind === "garbage" && decoded.colorIndex !== undefined) {
              colorInt = hexToInt(PLAYER_COLORS[decoded.colorIndex % PLAYER_COLORS.length]);
            }
            const { vc, vr } = logicalToVisualCell(c, r, map.cols, map.rows, flow);
            this.drawStyledCell(
              b.x + vc * cs,
              b.y + vr * cs,
              cs,
              colorInt,
              opp.alive ? 1 : 0.35,
              { isPiece: decoded.kind === "piece", isGarbage: decoded.kind === "garbage" },
            );
          }
        }
      }

      // Opponent active piece
      if (opp.alive && opp.activeType && (opp.activeType in PIECE_COLORS)) {
        const pType = opp.activeType as PieceType;
        const pRot = (((opp.activeRot | 0) % 4) + 4) % 4 as RotationState;
        const pieceCells = getPieceCells(pType, opp.activeX, opp.activeY, pRot);
        const pColorInt = hexToInt(tc.pieces[pType]);
        for (const [cx, cy] of pieceCells) {
          const visY = cy - HIDDEN_ROWS;
          if (visY < 0 || visY >= map.rows || cx < 0 || cx >= map.cols) continue;
          const { vc, vr } = logicalToVisualCell(cx, visY, map.cols, map.rows, flow);
          this.drawStyledCell(b.x + vc * cs, b.y + vr * cs, cs, pColorInt, 1, {
            isPiece: true,
          });
        }
      }

      // Board outline & subtle landing-wall accent
      g.lineStyle(1, tc.borderColor, 1);
      g.strokeRect(b.x, b.y, b.w, b.h);
      if (flow !== "down" || this.flowMode === "chaos") {
        this.drawLandingEdgeAccent(b, flow, landingColor, 1, 0.85);
      }

      // Eliminated / Disconnected overlay
      if (!opp.alive) {
        g.fillStyle(tc.overlayDimColor, tc.overlayDimAlpha);
        g.fillRect(b.x, b.y, b.w, b.h);
        const cx = b.x + b.w / 2;
        const cy = b.y + b.h / 2;
        const placeText = opp.placement > 0 ? formatOrdinal(opp.placement) : "KO";
        if (opp.activeEmote && serverNow < opp.emoteExpiresAt) {
          if (opp.activeEmote === "😭") {
            const crySize = b.w < 70 ? 18 : b.w < 130 ? 24 : 32;
            this.syncText(this.oppEmoteTexts[i], {
              text: "😭",
              bg: "rgba(0,0,0,0)",
              fontSize: `${crySize}px`,
            })
              .setPosition(cx, b.h >= 80 ? cy - 12 : cy)
              .setVisible(true);
            if (b.h >= 80) {
              this.syncText(this.oppOverlayTexts[i], {
                color: "#ffffff",
                text: placeText,
              })
                .setPosition(cx, cy + Math.round(crySize * 0.65))
                .setVisible(true);
            }
          } else {
            this.syncText(this.oppEmoteTexts[i], {
              text: opp.activeEmote,
              bg: tc.emoteBg,
              color: tc.emoteText,
              fontSize: "12px",
            })
              .setPosition(cx, cy)
              .setVisible(true);
          }
        } else {
          this.syncText(this.oppOverlayTexts[i], {
            color: "#ffffff",
            text: placeText,
          })
            .setPosition(cx, cy)
            .setVisible(true);
        }
      } else if (!opp.connected) {
        this.syncText(this.oppOverlayTexts[i], {
          color: tc.textMuted,
          text: "DC",
        })
          .setPosition(b.x + b.w / 2, b.y + 12)
          .setVisible(true);
      }
    }
  }

  private drawCanvasBackdrop(w: number, h: number): void {
    const g = this.g;
    const style = this.theme.blockStyle;

    if (style === "skyline") {
      // Soft morning sky horizontal gradient bands
      const bands = [
        { y: 0, h: h * 0.28, color: 0xcfe8fa },
        { y: h * 0.28, h: h * 0.28, color: 0xddf0fc },
        { y: h * 0.56, h: h * 0.24, color: 0xebf6fe },
        { y: h * 0.8, h: h * 0.22, color: 0xf6fbff },
      ];
      for (const band of bands) {
        g.fillStyle(band.color, 1);
        g.fillRect(0, band.y, w, band.h);
      }
      // Subtle cream sun disc in upper-left corner
      const sunX = Math.max(46, Math.round(w * 0.08));
      const sunY = Math.max(46, Math.round(h * 0.12));
      const sunR = Math.max(20, Math.min(36, Math.round(Math.min(w, h) * 0.052)));
      g.fillStyle(0xfffbe8, 0.92);
      g.fillCircle(sunX, sunY, sunR);

      // Two soft blocky pastel clouds (minimal geometric cluster)
      const drawCloud = (cx: number, cy: number, unit: number) => {
        g.fillStyle(0xffffff, 0.72);
        g.fillRect(cx, cy, unit * 3, unit);
        g.fillRect(cx + unit, cy - unit, unit, unit);
        g.fillStyle(0xb6c8ec, 0.42);
        g.fillRect(cx + unit * 2, cy, unit, unit);
        g.fillRect(cx + unit * 3, cy - unit, unit, unit);
      };
      const u = Math.max(8, Math.min(13, Math.round(w / 96)));
      drawCloud(sunX + Math.round(sunR * 0.4), sunY + Math.round(sunR * 0.25), u);
      if (w >= 620) {
        drawCloud(Math.round(w * 0.86), Math.round(h * 0.14), Math.max(7, u - 2));
      }
      // Ground horizon line
      g.fillStyle(0xd8e8f5, 0.9);
      g.fillRect(0, h - 10, w, 10);
      return;
    }

    if (style === "synth") {
      // Subtle retro horizon glow & perspective grid on bottom quarter
      const horizonY = Math.round(h * 0.74);
      g.fillStyle(0x160e36, 0.55);
      g.fillRect(0, horizonY, w, h - horizonY);
      g.lineStyle(1, 0x8b5cf6, 0.28);
      g.lineBetween(0, horizonY, w, horizonY);
      g.lineStyle(1, 0x5b34b8, 0.18);
      for (let i = 1; i <= 5; i++) {
        const y = horizonY + Math.pow(i / 5, 1.55) * (h - horizonY);
        g.lineBetween(0, y, w, y);
      }
      const cx = w / 2;
      for (let i = -6; i <= 6; i++) {
        g.lineBetween(cx + i * 38, horizonY, cx + i * 190, h);
      }
      return;
    }

    if (style === "pop-ink") {
      // Sparse flat geometric accent dots near outer margins only
      if (w < 540) return;
      const dots = [
        { x: 0.04, y: 0.16, c: 0xffcb19, r: 4 },
        { x: 0.065, y: 0.78, c: 0x2cb8ff, r: 4 },
        { x: 0.955, y: 0.2, c: 0xff4747, r: 4 },
        { x: 0.93, y: 0.82, c: 0x34d058, r: 4 },
      ];
      for (const d of dots) {
        g.lineStyle(1.5, d.c, 0.55);
        g.strokeCircle(Math.round(w * d.x), Math.round(h * d.y), d.r);
      }
    }
  }

  private drawStyledCell(
    x: number,
    y: number,
    size: number,
    colorInt: number,
    alpha: number,
    opts?: DrawCellOpts,
  ): void {
    const g = this.g;
    const style = this.theme.blockStyle;
    const tc = this.theme.canvas;
    const inner = Math.max(1, size - 1);
    const isGarbage = Boolean(opts?.isGarbage);
    const cellColor = isGarbage
      ? mixColor(colorInt, this.theme.isLight ? 0x334155 : 0x0b0f19, this.theme.isLight ? 0.34 : 0.42)
      : colorInt;

    const applyGarbageShadow = () => {
      if (!isGarbage || size < 6) return;
      const sx = x + 1;
      const sy = y + 1;
      g.fillStyle(0x000000, this.theme.isLight ? 0.16 : 0.24);
      g.fillRect(sx, sy, inner, inner);
      const edgeW = Math.max(1, Math.min(2, Math.floor(size * 0.12)));
      g.fillStyle(0x000000, alpha * 0.38);
      g.fillRect(sx, sy, inner, edgeW);
      g.fillRect(sx, sy, edgeW, inner);
      g.lineStyle(1, 0x000000, alpha * 0.32);
      g.strokeRect(sx + 0.5, sy + 0.5, Math.max(1, inner - 1), Math.max(1, inner - 1));
      if (size >= 12) {
        const inset = Math.max(3, Math.round(inner * 0.24));
        const box = Math.max(2, inner - inset * 2);
        g.fillStyle(0x000000, alpha * 0.18);
        g.fillRect(sx + inset, sy + inset, box, box);
      }
    };

    if (style === "flat" || size < 5) {
      g.fillStyle(cellColor, alpha);
      g.fillRect(x + 1, y + 1, inner, inner);
      applyGarbageShadow();
      return;
    }

    if (style === "skyline") {
      // Soft beveled architectural block
      const hi = mixColor(cellColor, 0xffffff, 0.34);
      const lo = mixColor(cellColor, 0x3f4c6b, 0.22);
      g.fillStyle(cellColor, alpha);
      g.fillRect(x + 1, y + 1, inner, inner);
      const bev = Math.max(1, Math.min(2, Math.floor(size * 0.12)));
      g.fillStyle(hi, alpha * 0.9);
      g.fillRect(x + 1, y + 1, inner, bev);
      g.fillRect(x + 1, y + 1, bev, inner);
      g.fillStyle(lo, alpha * 0.8);
      g.fillRect(x + 1, y + inner - bev + 1, inner, bev);
      g.fillRect(x + inner - bev + 1, y + 1, bev, inner);

      // Consistent miniature twin windows on all piece cells (falling, locked, and preview)
      if (opts?.isPiece && size >= 11) {
        const ww = Math.max(2, Math.round(inner * 0.15));
        const wh = Math.max(3, Math.round(inner * 0.3));
        const wy = y + 1 + Math.round((inner - wh) / 2);
        const gap = Math.max(2, Math.round(inner * 0.14));
        const wx = x + 1 + Math.round((inner - (ww * 2 + gap)) / 2);
        g.fillStyle(0xffffff, alpha * 0.92);
        g.fillRect(wx, wy, ww, wh);
        g.fillRect(wx + ww + gap, wy, ww, wh);
      }
      applyGarbageShadow();
      return;
    }

    if (style === "pop-ink") {
      const hi = mixColor(cellColor, 0xffffff, 0.42);
      const lo = mixColor(cellColor, 0x000000, 0.18);
      const borderW = size >= 18 ? 2 : 1;
      g.fillStyle(tc.inkColor, alpha);
      g.fillRect(x, y, size + 0.5, size + 0.5);
      const bx = x + borderW;
      const by = y + borderW;
      const bs = Math.max(1, size + 0.5 - borderW * 2);
      g.fillStyle(cellColor, alpha);
      g.fillRect(bx, by, bs, bs);
      if (bs >= 6) {
        const bev = Math.max(1, Math.min(2, Math.floor(bs * 0.16)));
        g.fillStyle(hi, alpha * 0.88);
        g.fillRect(bx, by, bs, bev);
        g.fillRect(bx, by, bev, bs);
        g.fillStyle(lo, alpha * 0.55);
        g.fillRect(bx, by + bs - bev, bs, bev);
        g.fillRect(bx + bs - bev, by, bev, bs);
      }
      // Consistent pixel-dot face on all piece cells (falling, locked, and preview)
      if (opts?.isPiece && size >= 14) {
        const cx = x + size / 2;
        const cy = y + size / 2;
        const eyeOffX = Math.max(2.5, size * 0.18);
        const eyeY = cy - Math.max(0.5, size * 0.04);
        const eyeSize = Math.max(2, Math.round(size * 0.11));
        g.fillStyle(tc.inkColor, alpha);
        g.fillRect(Math.round(cx - eyeOffX - eyeSize / 2), Math.round(eyeY - eyeSize / 2), eyeSize, eyeSize);
        g.fillRect(Math.round(cx + eyeOffX - eyeSize / 2), Math.round(eyeY - eyeSize / 2), eyeSize, eyeSize);
        // Little curved pixel smile
        const mW = Math.max(3, Math.round(size * 0.2));
        const mH = Math.max(1, Math.round(size * 0.08));
        const my = Math.round(cy + size * 0.13);
        g.fillRect(Math.round(cx - mW / 2), my, mW, mH);
        if (size >= 20) {
          g.fillStyle(0xff8fa3, alpha * 0.72);
          const cheek = Math.max(2, Math.round(size * 0.09));
          g.fillRect(Math.round(cx - eyeOffX - eyeSize - 1), Math.round(eyeY + 2), cheek, Math.max(1, cheek - 1));
          g.fillRect(Math.round(cx + eyeOffX + eyeSize - 1), Math.round(eyeY + 2), cheek, Math.max(1, cheek - 1));
        }
      }
      applyGarbageShadow();
      return;
    }

    if (style === "synth") {
      // Dark jewel core + bright neon outline + tiny gleam
      const core = mixColor(cellColor, 0x090617, 0.54);
      g.fillStyle(core, alpha);
      g.fillRect(x + 1, y + 1, inner, inner);
      g.lineStyle(size >= 14 ? 1.5 : 1, cellColor, alpha);
      g.strokeRect(x + 1.5, y + 1.5, Math.max(1, inner - 1), Math.max(1, inner - 1));
      if (size >= 10) {
        const gleam = Math.max(2, Math.round(size * 0.18));
        g.fillStyle(mixColor(cellColor, 0xffffff, 0.55), alpha * 0.85);
        g.fillRect(x + 3, y + 3, gleam, Math.max(1, Math.round(gleam * 0.5)));
      }
      applyGarbageShadow();
      return;
    }

    // "pocket" — warm handheld LCD with sharp ink outline & inner step motif
    g.fillStyle(cellColor, alpha);
    g.fillRect(x + 1, y + 1, inner, inner);
    g.lineStyle(1, tc.inkColor, alpha * 0.92);
    g.strokeRect(x + 1, y + 1, inner, inner);
    if (size >= 10) {
      const pad = Math.max(2, Math.round(size * 0.22));
      const ms = Math.max(2, inner - pad * 2);
      g.fillStyle(mixColor(cellColor, 0xd3dcb4, 0.48), alpha * 0.82);
      g.fillRect(x + 1 + pad, y + 1 + pad, ms, ms);
      if (size >= 14) {
        const dot = Math.max(2, Math.round(ms * 0.45));
        g.fillStyle(tc.inkColor, alpha * 0.6);
        g.fillRect(
          x + 1 + pad + Math.round((ms - dot) / 2),
          y + 1 + pad + Math.round((ms - dot) / 2),
          dot,
          dot,
        );
      }
    }
    applyGarbageShadow();
  }

  private drawPopInkTrail(
    board: Rect,
    cs: number,
    pieceCells: Array<[number, number]>,
    colorInt: number,
    mapCols: number,
    mapRows: number,
    flow: FlowDirection,
  ): void {
    if (this.theme.blockStyle !== "pop-ink" || cs < 10 || pieceCells.length === 0) return;
    const g = this.g;
    const horiz = isHorizontalFlow(flow);
    const tailLenBase = Math.min(cs * 2.6, Math.max(cs * 1.4, 30));

    for (let i = 0; i < pieceCells.length; i++) {
      const [cx, cy] = pieceCells[i];
      const visY = cy - HIDDEN_ROWS;
      if (visY < 0 || visY >= mapRows) continue;
      const { vc, vr } = logicalToVisualCell(cx, visY, mapCols, mapRows, flow);
      const px = board.x + vc * cs;
      const py = board.y + vr * cs;
      const lenFactor = i % 2 === 0 ? 1 : 0.68;
      const len = tailLenBase * lenFactor;
      const thick = Math.max(4, Math.round(cs * 0.34));
      const radius = Math.floor(thick / 2);

      // Opposite of fall direction
      if (horiz) {
        const yMid = py + (cs - thick) / 2;
        if (flow === "right") {
          const sx = Math.max(board.x + 2, px - len);
          const sw = Math.max(0, px - sx);
          if (sw > 4) {
            g.fillStyle(colorInt, 0.32);
            g.fillRoundedRect(sx, yMid, sw, thick, radius);
          }
        } else {
          const sx = px + cs;
          const sw = Math.max(0, Math.min(board.x + board.w - 2, sx + len) - sx);
          if (sw > 4) {
            g.fillStyle(colorInt, 0.32);
            g.fillRoundedRect(sx, yMid, sw, thick, radius);
          }
        }
      } else {
        const xMid = px + (cs - thick) / 2;
        if (flow === "down") {
          const sy = Math.max(board.y + 2, py - len);
          const sh = Math.max(0, py - sy);
          if (sh > 4) {
            g.fillStyle(colorInt, 0.32);
            g.fillRoundedRect(xMid, sy, thick, sh, radius);
          }
        } else {
          const sy = py + cs;
          const sh = Math.max(0, Math.min(board.y + board.h - 2, sy + len) - sy);
          if (sh > 4) {
            g.fillStyle(colorInt, 0.32);
            g.fillRoundedRect(xMid, sy, thick, sh, radius);
          }
        }
      }
    }
  }

  private drawVoiceDot(x: number, y: number, radius: number, muted: boolean, speaking: boolean): void {
    const g = this.g;
    if (speaking && !muted) {
      const pulse = (Math.sin(performance.now() * 0.014) + 1) * 0.5;
      g.fillStyle(0x22c55e, 0.25 + pulse * 0.22);
      g.fillCircle(x, y, radius + 2 + pulse * 2);
      g.fillStyle(0x22c55e, 1);
      g.fillCircle(x, y, radius);
    } else if (!muted) {
      g.fillStyle(0x22c55e, 0.8);
      g.fillCircle(x, y, Math.max(2, radius - 0.6));
    } else {
      g.fillStyle(0xf43f5e, 0.72);
      g.fillCircle(x, y, Math.max(2, radius - 0.7));
    }
  }

  private drawLandingEdgeAccent(
    rect: Rect,
    flow: FlowDirection,
    color: number,
    thickness: number,
    alpha: number,
  ): void {
    const g = this.g;
    g.lineStyle(thickness, color, alpha);
    switch (flow) {
      case "down":
        g.lineBetween(rect.x, rect.y + rect.h, rect.x + rect.w, rect.y + rect.h);
        break;
      case "up":
        g.lineBetween(rect.x, rect.y, rect.x + rect.w, rect.y);
        break;
      case "right":
        g.lineBetween(rect.x + rect.w, rect.y, rect.x + rect.w, rect.y + rect.h);
        break;
      case "left":
        g.lineBetween(rect.x, rect.y, rect.x, rect.y + rect.h);
        break;
    }
  }

  private renderOwnBoard(
    layout: MatchLayout,
    me: PlayerStateView | undefined,
    serverNow: number,
    nextCount: number,
    mapCols: number,
    mapRows: number,
    flow: FlowDirection,
  ): void {
    const g = this.g;
    const tc = this.theme.canvas;
    const boxRadius = tc.cardCornerRadius;
    const boxStrokeW = this.theme.blockStyle === "pop-ink" || this.theme.blockStyle === "pocket" ? 2 : 1;
    const engine = this.localEngine;
    const b = layout.myBoard;
    const cs = layout.myCellSize;
    const calloutShowing = performance.now() < this.clearCalloutUntil;

    const showFlowBadge = !calloutShowing && (this.flowMode === "chaos" || flow !== "down");
    // My header above board
    if (me) {
      const pColor = PLAYER_COLORS[me.colorIndex % PLAYER_COLORS.length];
      g.fillStyle(hexToInt(pColor), 1);
      g.fillRect(b.x, b.y - (layout.isCompact ? 13 : 16), layout.isCompact ? 8 : 10, layout.isCompact ? 8 : 10);
      const maxOwnName = showFlowBadge
        ? b.w < 190
          ? 7
          : b.w < 260
            ? 11
            : 16
        : 16;
      const displayName =
        me.name.length > maxOwnName ? `${me.name.slice(0, maxOwnName - 1)}…` : me.name;
      this.syncText(this.myHeaderLabel, {
        color: tc.textPrimary,
        fontSize: layout.isCompact ? "10px" : "12px",
        text: displayName,
      })
        .setPosition(b.x + (layout.isCompact ? 12 : 15), b.y - (layout.isCompact ? 15 : 19))
        .setVisible(!calloutShowing);
      if (!this.isSolo && !calloutShowing && me.voiceJoined) {
        const dotX = this.myHeaderLabel.x + this.myHeaderLabel.width + 8;
        const dotY = b.y - (layout.isCompact ? 9 : 11);
        const limitX = showFlowBadge ? b.x + b.w - 64 : b.x + b.w - 6;
        if (dotX <= limitX) {
          this.drawVoiceDot(dotX, dotY, layout.isCompact ? 2.8 : 3.4, me.voiceMuted, me.voiceSpeaking);
        }
      }
    }

    if (showFlowBadge) {
      const info = FLOW_DIRECTION_INFO[flow];
      const prefix = this.flowMode === "chaos" ? "✦ " : "";
      this.syncText(this.flowBadgeText, {
        fontSize: layout.isCompact ? "9px" : "10px",
        color: this.flowMode === "chaos" ? tc.goldText : tc.accentText,
        text: `${prefix}${info.shortLabel.toUpperCase()}`,
      })
        .setPosition(b.x + b.w, b.y - (layout.isCompact ? 13 : 16))
        .setVisible(true);
    }

    const drawSideBox = (rect: Rect) => {
      if (this.theme.blockStyle === "pop-ink") {
        g.fillStyle(tc.inkColor, 1);
        g.fillRoundedRect(rect.x + 3, rect.y + 3, rect.w, rect.h, boxRadius);
      }
      g.fillStyle(tc.cardBg, 1);
      g.fillRoundedRect(rect.x, rect.y, rect.w, rect.h, boxRadius);
      g.lineStyle(boxStrokeW, tc.borderColor, 1);
      g.strokeRoundedRect(rect.x, rect.y, rect.w, rect.h, boxRadius);
    };

    // HOLD box
    drawSideBox(layout.myHold);
    this.syncText(this.holdLabel, {
      color: tc.textMuted,
      fontSize: layout.isCompact ? "9px" : "10px",
    })
      .setPosition(layout.myHold.x + (layout.isCompact ? 5 : 8), layout.myHold.y + (layout.isCompact ? 4 : 6))
      .setVisible(true);
    if (engine?.hold) {
      const holdMini = layout.isHorizontal
        ? Math.max(4, Math.min(layout.isCompact ? 9 : 13, Math.floor((layout.myHold.h - 18) / 3.2)))
        : Math.max(4, Math.min(layout.isCompact ? 10 : 15, Math.floor(layout.myHold.w / 5.2)));
      this.drawMiniPiece(
        engine.hold,
        layout.myHold.x + layout.myHold.w / 2,
        layout.myHold.y + layout.myHold.h / 2 + (layout.isCompact ? 6 : 7),
        holdMini,
        engine.canHold ? 1 : 0.35,
        flow,
      );
    }

    // Compact stats box
    if (layout.isHorizontal) {
      drawSideBox(layout.myStats);
    }
    if (engine) {
      const lines = layout.isCompact
        ? [
            `L ${engine.linesCleared}`,
            this.isSolo ? `S ${engine.score}` : `A ${engine.rowsSent}`,
          ]
        : [
            `LINES  ${engine.linesCleared}`,
            this.isSolo ? `SCORE  ${engine.score}` : `SENT   ${engine.rowsSent}`,
          ];
      if (engine.b2bActive) lines.push("B2B");
      if (engine.comboCount >= 2) lines.push(layout.isCompact ? `${engine.comboCount}x` : `COMBO  ${engine.comboCount}`);
      this.syncText(this.statsText, {
        color: tc.textStats,
        fontSize: layout.isCompact ? "10px" : "11px",
        text: lines.join("\n"),
      })
        .setPosition(
          layout.myStats.x + (layout.isHorizontal ? 7 : 3),
          layout.myStats.y + (layout.isHorizontal ? 8 : 0),
        )
        .setVisible(true);
    }

    // NEXT box (vertical stack on vertical flows, horizontal strip on sideways flows)
    drawSideBox(layout.myNext);
    this.syncText(this.nextLabel, {
      color: tc.textMuted,
      fontSize: layout.isCompact ? "9px" : "10px",
    })
      .setPosition(layout.myNext.x + (layout.isCompact ? 5 : 8), layout.myNext.y + (layout.isCompact ? 4 : 6))
      .setVisible(true);
    if (engine) {
      const nextPieces = engine.peekNext(nextCount);
      if (layout.isHorizontal) {
        const innerPadX = 6;
        const innerW = Math.max(20, layout.myNext.w - innerPadX * 2);
        const slotW = innerW / Math.max(1, nextCount);
        const miniSize = Math.max(
          3,
          Math.min(
            layout.isCompact ? 8 : 12,
            Math.floor(slotW / 4.2),
            Math.floor((layout.myNext.h - 20) / 3.4),
          ),
        );
        for (let i = 0; i < nextPieces.length; i++) {
          this.drawMiniPiece(
            nextPieces[i],
            layout.myNext.x + innerPadX + slotW * (i + 0.5),
            layout.myNext.y + layout.myNext.h / 2 + (layout.isCompact ? 6 : 7),
            miniSize,
            1,
            flow,
          );
        }
      } else {
        const topPad = layout.isCompact ? 18 : 24;
        const slotH = (layout.myNext.h - (topPad + 2)) / Math.max(1, nextCount);
        const miniSize = Math.max(
          3,
          Math.min(layout.isCompact ? 9 : 14, Math.floor(layout.myNext.w / 5.5), Math.floor(slotH / 2.6)),
        );
        for (let i = 0; i < nextPieces.length; i++) {
          this.drawMiniPiece(
            nextPieces[i],
            layout.myNext.x + layout.myNext.w / 2,
            layout.myNext.y + topPad + slotH * (i + 0.5),
            miniSize,
            1,
            flow,
          );
        }
      }
    }

    // Warning bar
    this.renderWarningBar(layout.myWarningBar, engine?.pendingGarbage ?? [], mapRows, serverNow, flow);

    // Board offset shadow for bold ink themes
    if (this.theme.blockStyle === "pop-ink") {
      g.fillStyle(tc.inkColor, 1);
      g.fillRect(b.x + 4, b.y + 4, b.w, b.h);
    }

    // Board background & thin grid
    g.fillStyle(tc.boardBg, 1);
    g.fillRect(b.x, b.y, b.w, b.h);
    g.lineStyle(1, tc.gridColor, tc.gridAlpha);
    for (let c = 1; c < layout.mapCols; c++) {
      g.lineBetween(b.x + c * cs, b.y, b.x + c * cs, b.y + b.h);
    }
    for (let r = 1; r < layout.mapRows; r++) {
      g.lineBetween(b.x, b.y + r * cs, b.x + b.w, b.y + r * cs);
    }

    if (engine) {
      // Locked cells
      for (let visR = 0; visR < engine.visibleRows; visR++) {
        const gridR = visR + HIDDEN_ROWS;
        for (let c = 0; c < engine.cols; c++) {
          const val = engine.grid[gridR * engine.cols + c];
          if (val === 0) continue;
          let colorInt = tc.garbageBaseColor;
          let isGarbage = false;
          if (val >= GARBAGE_CELL_BASE && val < GARBAGE_CELL_BASE + 8) {
            colorInt = hexToInt(PLAYER_COLORS[(val - GARBAGE_CELL_BASE) % PLAYER_COLORS.length]);
            isGarbage = true;
          } else {
            const p = CELL_TO_PIECE[val];
            if (p) colorInt = hexToInt(tc.pieces[p]);
          }
          const { vc, vr } = logicalToVisualCell(c, visR, mapCols, mapRows, flow);
          this.drawStyledCell(
            b.x + vc * cs,
            b.y + vr * cs,
            cs,
            colorInt,
            engine.alive ? 1 : 0.38,
            { isPiece: !isGarbage, isGarbage },
          );
        }
      }

      // Sender name tags on contiguous garbage bands
      let tagIdx = 0;
      let visR = 0;
      while (visR < engine.visibleRows && tagIdx < this.garbageTagTexts.length) {
        const gridR = visR + HIDDEN_ROWS;
        const sender = engine.rowSenders[gridR];
        if (!sender) {
          visR += 1;
          continue;
        }
        let endR = visR;
        while (
          endR + 1 < engine.visibleRows &&
          engine.rowSenders[endR + 1 + HIDDEN_ROWS] === sender
        ) {
          endR += 1;
        }
        const midVisR = (visR + endR) / 2;
        const p1 = logicalToVisualCell(0, midVisR, mapCols, mapRows, flow);
        const p2 = logicalToVisualCell(mapCols - 1, midVisR, mapCols, mapRows, flow);
        const midX = b.x + ((p1.vc + p2.vc) / 2 + 0.5) * cs;
        const midY = b.y + ((p1.vr + p2.vr) / 2 + 0.5) * cs;
        this.syncText(this.garbageTagTexts[tagIdx], { text: sender })
          .setRotation(layout.isHorizontal ? -Math.PI / 2 : 0)
          .setPosition(midX, midY)
          .setAlpha(engine.alive ? 0.92 : 0.45)
          .setVisible(true);
        tagIdx += 1;
        visR = endR + 1;
      }

      // Ghost (landing preview)
      if (engine.alive && engine.active) {
        const gy = engine.getGhostY();
        const ghostCells = getPieceCells(engine.active.type, engine.active.x, gy, engine.active.rot);
        const color = hexToInt(tc.pieces[engine.active.type]);
        g.fillStyle(color, this.theme.isLight ? 0.14 : 0.16);
        g.lineStyle(1, color, this.theme.isLight ? 0.65 : 0.55);
        for (const [cx, cy] of ghostCells) {
          const visY = cy - HIDDEN_ROWS;
          if (visY < 0 || visY >= engine.visibleRows) continue;
          const { vc, vr } = logicalToVisualCell(cx, visY, mapCols, mapRows, flow);
          g.fillRect(b.x + vc * cs + 1, b.y + vr * cs + 1, cs - 1, cs - 1);
          g.strokeRect(b.x + vc * cs + 1.5, b.y + vr * cs + 1.5, cs - 2, cs - 2);
        }

        // Active piece (+ Pop Ink flat rounded pill speed-trail behind it + smooth sub-cell glide)
        const activeCells = getPieceCells(engine.active.type, engine.active.x, engine.active.y, engine.active.rot);
        this.drawPopInkTrail(b, cs, activeCells, color, mapCols, engine.visibleRows, flow);
        const glide = engine.isGrounded() ? 0 : this.slideOffset;
        for (const [cx, cy] of activeCells) {
          const visY = cy - HIDDEN_ROWS;
          if (visY < 0 || visY >= engine.visibleRows) continue;
          const glidedY = Math.max(0, visY - glide);
          const { vc, vr } = logicalToVisualCell(cx, glidedY, mapCols, mapRows, flow);
          this.drawStyledCell(b.x + vc * cs, b.y + vr * cs, cs, color, 1, {
            isPiece: true,
          });
        }
      }

      // Subtle flat line-clear flash effects (horizontal on ↓/↑, vertical on →/←)
      let specialBorderAlpha = 0;
      if (this.rowClearEffects.length > 0) {
        const nowPerf = performance.now();
        const activeEffects: RowClearEffect[] = [];
        const horiz = isHorizontalFlow(flow);
        for (const eff of this.rowClearEffects) {
          const elapsed = nowPerf - eff.startedAt;
          if (elapsed >= eff.durationMs) continue;
          activeEffects.push(eff);
          const p = Math.min(1, Math.max(0, elapsed / eff.durationMs));
          const ease = 1 - (1 - p) * (1 - p);
          const fade = (1 - p) * (1 - p);
          const bandThick = Math.max(1.5, cs * (1 - ease * 0.85));
          const bandAlpha = (eff.isSpecial ? 0.62 : 0.45) * fade;
          const lineAlpha = (eff.isSpecial ? 0.8 : 0.55) * fade;
          for (const visRow of eff.rows) {
            if (visRow < 0 || visRow >= engine.visibleRows) continue;
            const { vc, vr } = logicalToVisualCell(0, visRow, mapCols, mapRows, flow);
            if (horiz) {
              const centerX = b.x + (vc + 0.5) * cs;
              g.fillStyle(eff.color, bandAlpha);
              g.fillRect(centerX - bandThick / 2, b.y + 1, bandThick, b.h - 2);
              g.fillStyle(eff.color, lineAlpha);
              g.fillRect(centerX - 1, b.y + 1, 2, b.h - 2);
            } else {
              const centerY = b.y + (vr + 0.5) * cs;
              g.fillStyle(eff.color, bandAlpha);
              g.fillRect(b.x + 1, centerY - bandThick / 2, b.w - 2, bandThick);
              g.fillStyle(eff.color, lineAlpha);
              g.fillRect(b.x + 1, centerY - 1, b.w - 2, 2);
            }
          }
          if (eff.isSpecial) {
            specialBorderAlpha = Math.max(specialBorderAlpha, 0.5 * (1 - p));
          }
        }
        this.rowClearEffects = activeEffects;
      }

      // Eliminated overlay & own emote / placement pill
      if (!engine.alive) {
        g.fillStyle(tc.overlayDimColor, tc.overlayDimAlpha);
        g.fillRect(b.x, b.y, b.w, b.h);
        const cx = b.x + b.w / 2;
        const cy = b.y + b.h / 2;
        const activeEmote = me?.activeEmote && serverNow < me.emoteExpiresAt ? me.activeEmote : "";
        if (activeEmote && activeEmote !== "😭") {
          this.syncText(this.myEmoteText, {
            text: activeEmote,
            bg: tc.emoteBg,
            color: tc.emoteText,
            fontSize: layout.isCompact ? "15px" : "18px",
          })
            .setPosition(cx, cy)
            .setVisible(true);
        } else if (!this.isSolo && me && me.placement > 0) {
          const placeBg =
            me.placement === 2 ? tc.place2Bg : me.placement === 3 ? tc.place3Bg : tc.placeOtherBg;
          const placeLabel =
            activeEmote === "😭"
              ? `😭 ${formatOrdinal(me.placement).toUpperCase()} PLACE`
              : `${formatOrdinal(me.placement).toUpperCase()} PLACE`;
          this.syncText(this.myEmoteText, {
            text: placeLabel,
            bg: placeBg,
            color: tc.placeText,
            fontSize: layout.isCompact ? "14px" : "17px",
          })
            .setPosition(cx, cy - 14)
            .setVisible(true);
          this.syncText(this.myElimSubText, {
            text: `SCORE ${engine.score.toLocaleString()}`,
            fontSize: layout.isCompact ? "11px" : "12px",
          })
            .setPosition(cx, cy + 16)
            .setVisible(true);
        } else {
          this.syncText(this.myEmoteText, {
            text: activeEmote === "😭" ? "😭 ELIMINATED" : "ELIMINATED",
            bg: tc.emoteBg,
            color: tc.emoteText,
            fontSize: layout.isCompact ? "15px" : "18px",
          })
            .setPosition(cx, cy)
            .setVisible(true);
        }
      }

      // Board outline + landing edge indicator + subtle brief accent pulse on special clears
      g.lineStyle(boxStrokeW, tc.borderColor, 1);
      g.strokeRect(b.x, b.y, b.w, b.h);
      const landingColor = this.flowMode === "chaos" ? tc.landingChaos : tc.landingDefault;
      this.drawLandingEdgeAccent(b, flow, landingColor, 2.5, this.flowMode === "chaos" || flow !== "down" ? 0.95 : 0.45);
      if (specialBorderAlpha > 0) {
        g.lineStyle(2, tc.clearSpecialColor, specialBorderAlpha);
        g.strokeRect(b.x - 1, b.y - 1, b.w + 2, b.h + 2);
      }
    } else {
      g.lineStyle(boxStrokeW, tc.borderColor, 1);
      g.strokeRect(b.x, b.y, b.w, b.h);
    }
  }

  private renderWarningBar(
    rect: Rect,
    queue: Array<{ rows: number; senderColorIndex: number; readyAt: number }>,
    mapRows: number,
    serverNow: number,
    flow: FlowDirection,
  ): void {
    const g = this.g;
    const tc = this.theme.canvas;
    g.fillStyle(tc.warningBg, 1);
    g.fillRect(rect.x, rect.y, rect.w, rect.h);
    g.lineStyle(1, tc.warningBorder, 0.85);
    g.strokeRect(rect.x, rect.y, rect.w, rect.h);

    if (queue.length === 0) return;

    if (flow === "right") {
      const unitW = rect.w / mapRows;
      let cursorX = rect.x + rect.w;
      for (const entry of queue) {
        const segW = Math.min(cursorX - rect.x, entry.rows * unitW);
        if (segW <= 0) break;
        const color = hexToInt(PLAYER_COLORS[entry.senderColorIndex % PLAYER_COLORS.length]);
        const isReady = serverNow >= entry.readyAt;
        const remaining = Math.max(0, entry.readyAt - serverNow);
        const progress = isReady ? 1 : 1 - Math.min(1, remaining / GARBAGE_WARNING_MS);

        g.fillStyle(color, isReady ? 1 : 0.42);
        g.fillRect(cursorX - segW, rect.y + 1, Math.max(2, segW - 1), Math.max(1, rect.h - 2));
        if (!isReady) {
          const fillW = segW * progress;
          g.fillStyle(color, 1);
          g.fillRect(cursorX - fillW, rect.y + 1, Math.max(1, fillW - 1), Math.max(1, rect.h - 2));
        }
        cursorX -= segW;
      }
      return;
    }

    if (flow === "left") {
      const unitW = rect.w / mapRows;
      let cursorX = rect.x;
      for (const entry of queue) {
        const segW = Math.min(rect.x + rect.w - cursorX, entry.rows * unitW);
        if (segW <= 0) break;
        const color = hexToInt(PLAYER_COLORS[entry.senderColorIndex % PLAYER_COLORS.length]);
        const isReady = serverNow >= entry.readyAt;
        const remaining = Math.max(0, entry.readyAt - serverNow);
        const progress = isReady ? 1 : 1 - Math.min(1, remaining / GARBAGE_WARNING_MS);

        g.fillStyle(color, isReady ? 1 : 0.42);
        g.fillRect(cursorX + 1, rect.y + 1, Math.max(2, segW - 1), Math.max(1, rect.h - 2));
        if (!isReady) {
          const fillW = segW * progress;
          g.fillStyle(color, 1);
          g.fillRect(cursorX + 1, rect.y + 1, Math.max(1, fillW - 1), Math.max(1, rect.h - 2));
        }
        cursorX += segW;
      }
      return;
    }

    if (flow === "up") {
      const unitH = rect.h / mapRows;
      let cursorY = rect.y;
      for (const entry of queue) {
        const segH = Math.min(rect.y + rect.h - cursorY, entry.rows * unitH);
        if (segH <= 0) break;
        const color = hexToInt(PLAYER_COLORS[entry.senderColorIndex % PLAYER_COLORS.length]);
        const isReady = serverNow >= entry.readyAt;
        const remaining = Math.max(0, entry.readyAt - serverNow);
        const progress = isReady ? 1 : 1 - Math.min(1, remaining / GARBAGE_WARNING_MS);

        g.fillStyle(color, isReady ? 1 : 0.42);
        g.fillRect(rect.x + 1, cursorY + 1, rect.w - 2, Math.max(2, segH - 1));
        if (!isReady) {
          const fillH = segH * progress;
          g.fillStyle(color, 1);
          g.fillRect(rect.x + 1, cursorY + 1, rect.w - 2, Math.max(1, fillH - 1));
        }
        cursorY += segH;
      }
      return;
    }

    // Default: "down" (fills bottom -> top)
    const unitH = rect.h / mapRows;
    let cursorY = rect.y + rect.h;
    for (const entry of queue) {
      const segH = Math.min(cursorY - rect.y, entry.rows * unitH);
      if (segH <= 0) break;
      const color = hexToInt(PLAYER_COLORS[entry.senderColorIndex % PLAYER_COLORS.length]);
      const isReady = serverNow >= entry.readyAt;
      const remaining = Math.max(0, entry.readyAt - serverNow);
      const progress = isReady ? 1 : 1 - Math.min(1, remaining / GARBAGE_WARNING_MS);

      g.fillStyle(color, isReady ? 1 : 0.42);
      g.fillRect(rect.x + 1, cursorY - segH, rect.w - 2, Math.max(2, segH - 1));
      if (!isReady) {
        const fillH = segH * progress;
        g.fillStyle(color, 1);
        g.fillRect(rect.x + 1, cursorY - fillH, rect.w - 2, Math.max(1, fillH - 1));
      }
      cursorY -= segH;
    }
  }

  private drawMiniPiece(
    type: PieceType,
    cx: number,
    cy: number,
    cell: number,
    alpha: number,
    flow: FlowDirection,
  ): void {
    const offsets = PIECE_SHAPES[type][0].map(([dx, dy]) =>
      rotatePieceOffsetForFlow(dx, dy, flow),
    );
    let minX = 99;
    let maxX = -99;
    let minY = 99;
    let maxY = -99;
    for (const [dx, dy] of offsets) {
      if (dx < minX) minX = dx;
      if (dx > maxX) maxX = dx;
      if (dy < minY) minY = dy;
      if (dy > maxY) maxY = dy;
    }
    const w = (maxX - minX + 1) * cell;
    const h = (maxY - minY + 1) * cell;
    const startX = cx - w / 2 - minX * cell;
    const startY = cy - h / 2 - minY * cell;

    const colorInt = hexToInt(this.theme.canvas.pieces[type]);
    for (const [dx, dy] of offsets) {
      this.drawStyledCell(startX + dx * cell, startY + dy * cell, cell, colorInt, alpha, {
        isPiece: true,
      });
    }
  }
}

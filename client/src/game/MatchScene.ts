import Phaser from "phaser";
import {
  BoardEngine,
  CELL_TO_PIECE,
  CODE_TO_POWERUP,
  DIFFICULTIES,
  FLOW_DIRECTION_INFO,
  GARBAGE_CELL_BASE,
  GARBAGE_WARNING_MS,
  HIDDEN_ROWS,
  MAPS,
  PIECE_COLORS,
  PIECE_SHAPES,
  PLAYER_COLORS,
  POWERUPS,
  POWERUP_TO_CODE,
  formatOrdinal,
  getClearLabel,
  getPieceCells,
  getTouchMoveCanonicalDx,
  getVisualDimensions,
  isHorizontalFlow,
  logicalToVisualCell,
  mapKeyCodeToFlowAction,
  resolveEffectModifiers,
  rotatePieceOffsetForFlow,
  type BoardSnapshot,
  type DifficultyId,
  type EffectModifiers,
  type FlowDirection,
  type FlowMode,
  type ItemSpawnMessage,
  type LockResult,
  type MapId,
  type PendingGarbageEntry,
  type PieceLockMessage,
  type PiecePoseMessage,
  type PieceType,
  type PlayerStateView,
  type PowerUpEventMessage,
  type PowerUpId,
  type RoomStateView,
  type RotationState,
} from "@block-brawl/shared";
import { computeMatchLayout, type MatchLayout, type Rect } from "./Layout.js";
import type { KeybindingsManager } from "../input/Keybindings.js";
import { DEFAULT_THEME_ID, getTheme, type GameTheme, type ThemeId } from "../theme/themes.js";

export interface OpponentView {
  sessionId: string;
  name: string;
  colorIndex: number;
  seatIndex: number;
  isBot: boolean;
  connected: boolean;
  alive: boolean;
  score: number;
  rowsSent: number;
  linesCleared: number;
  inDanger: boolean;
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
  statusId: PowerUpId | "";
  hasFog: boolean;
  swapTelegraphEndsAt: number;
}

export interface MatchSceneCallbacks {
  getServerNow: () => number;
  getMySessionId: () => string;
  getRoomState: () => RoomStateView | null;
  getKeybindings: () => KeybindingsManager;
  isModalOpen: () => boolean;
  isHoldingMatchScreen: () => boolean;
  onPiecePose: (msg: PiecePoseMessage) => void;
  onPieceLock: (msg: PieceLockMessage) => void;
  onSetTarget: (targetId: string) => void;
  onUsePowerUp: () => void;
  onReplacePowerUp: (accept: boolean) => void;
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

interface AbilityBurst {
  kind: "sweep" | "swap_done" | "shield_block" | "hold_reject";
  color: number;
  startedAt: number;
  durationMs: number;
  rows?: number;
  sessionId?: string;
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
  private lastMirrorLateral = false;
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
  private myYouBadgeText!: Phaser.GameObjects.Text;
  private flowBadgeText!: Phaser.GameObjects.Text;
  private statsLabel!: Phaser.GameObjects.Text;
  private statsText!: Phaser.GameObjects.Text;
  private myWarnCountText!: Phaser.GameObjects.Text;
  private clearCallout!: Phaser.GameObjects.Text;
  private clearCalloutUntil = 0;
  private rowClearEffects: RowClearEffect[] = [];
  private abilityBursts: AbilityBurst[] = [];
  private flowBannerText!: Phaser.GameObjects.Text;
  private countdownText!: Phaser.GameObjects.Text;
  private myEmoteText!: Phaser.GameObjects.Text;
  private myElimSubText!: Phaser.GameObjects.Text;

  private oppNameTexts: Phaser.GameObjects.Text[] = [];
  private oppTagTexts: Phaser.GameObjects.Text[] = [];
  private oppStatTexts: Phaser.GameObjects.Text[] = [];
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
    this.myHeaderLabel = makeLabel(13, tc.textPrimary);
    this.myYouBadgeText = this.add
      .text(0, 0, "YOU", {
        fontFamily,
        fontSize: "9px",
        color: "#ffffff",
        fontStyle: "bold",
        backgroundColor: "#e11d48",
        padding: { x: 5, y: 1 },
      })
      .setVisible(false);
    this.flowBadgeText = makeLabel(10, tc.accentText).setOrigin(1, 0);
    this.statsLabel = makeLabel(10, tc.textMuted);
    this.statsLabel.setText("STATS");
    this.statsText = makeLabel(10, tc.textStats, false);
    this.myWarnCountText = this.add
      .text(0, 0, "", {
        fontFamily,
        fontSize: "10px",
        color: "#ffffff",
        fontStyle: "bold",
        backgroundColor: "#ef4444",
        padding: { x: 4, y: 1 },
      })
      .setOrigin(0.5, 1)
      .setDepth(12)
      .setVisible(false);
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
      this.oppStatTexts.push(makeLabel(9, tc.textMuted, false));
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
    this.abilityBursts = [];
    this.lastCountdownShown = -1;
    this.lastPoseSentAt = 0;
    this.lastPoseSig = "";
    this.slidePieceIndex = -1;
    this.slideLastY = -1;
    this.slideOffset = 0;
    this.usedHoldThisDrop = false;
    this.clearCalloutUntil = 0;
    this.lastAliveReported = true;
    this.lastMirrorLateral = false;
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

  public applyItemSpawn(msg: ItemSpawnMessage): void {
    if (!this.localEngine) return;
    if (msg.boardEpoch !== this.localEngine.boardEpoch) return;
    const code = POWERUP_TO_CODE[msg.powerUpId];
    if (code) {
      this.localEngine.setItemCell(msg.cellX, msg.cellY, code);
    }
  }

  public triggerAbilityFeedback(msg: PowerUpEventMessage): void {
    const myId = this.callbacks.getMySessionId();
    const nowPerf = performance.now();
    if (msg.kind === "used" && msg.powerUpId === "sweep" && msg.actorId === myId) {
      this.abilityBursts.push({
        kind: "sweep",
        color: 0x14b8a6,
        startedAt: nowPerf,
        durationMs: 480,
        rows: Math.max(1, msg.sweepRows ?? (msg.amplified ? 5 : 3)),
      });
    } else if (msg.kind === "blocked") {
      this.abilityBursts.push({
        kind: "shield_block",
        color: 0x22c55e,
        startedAt: nowPerf,
        durationMs: 420,
        sessionId: msg.actorId,
      });
    } else if (msg.kind === "swap_done") {
      this.abilityBursts.push({
        kind: "swap_done",
        color: 0xef4444,
        startedAt: nowPerf,
        durationMs: 450,
      });
    }
    if (this.abilityBursts.length > 8) {
      this.abilityBursts.shift();
    }
  }

  private getMyActiveModifiers(serverNow: number): EffectModifiers {
    const state = this.callbacks.getRoomState();
    const myId = this.callbacks.getMySessionId();
    const me = state && myId ? state.players?.get(myId) : undefined;
    if (!me || !me.activeEffects) {
      return {
        gravityMultiplier: 1,
        mirrorLateral: false,
        hidePreview: false,
        fogVeilRows: 0,
        lockHold: false,
        hasShield: false,
        shieldCharges: 0,
        hasActiveSabotage: false,
      };
    }
    const list: Array<{ id: string; expiresAt: number; charges?: number }> = [];
    me.activeEffects.forEach((e) => {
      list.push({ id: e.id, expiresAt: e.expiresAt, charges: e.charges });
    });
    return resolveEffectModifiers(list, serverNow, this.mapId);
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
    const mods = this.getMyActiveModifiers(this.callbacks.getServerNow());
    const effDir: -1 | 1 = mods.mirrorLateral ? (dir === -1 ? 1 : -1) : dir;
    if (this.phase !== "playing" || !this.localEngine?.alive || !this.localEngine.active) {
      if (effDir === -1) this.heldNegLateral = false;
      else this.heldPosLateral = false;
      if (!down && this.moveDir === effDir) {
        this.moveDir = effDir === -1 ? (this.heldPosLateral ? 1 : 0) : (this.heldNegLateral ? -1 : 0);
      }
      return;
    }
    if (down) {
      const already = effDir === -1 ? this.heldNegLateral : this.heldPosLateral;
      if (!already) {
        if (effDir === -1) this.heldNegLateral = true;
        else this.heldPosLateral = true;
        this.moveDir = effDir;
        this.dasTimer = 0;
        this.arrTimer = 0;
        if (this.localEngine.move(effDir, 0)) this.callbacks.onPlaySfx("sfx-move");
      }
    } else {
      if (effDir === -1) this.heldNegLateral = false;
      else this.heldPosLateral = false;
      this.moveDir = effDir === -1 ? (this.heldPosLateral ? 1 : 0) : (this.heldNegLateral ? -1 : 0);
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
    const mods = this.getMyActiveModifiers(this.callbacks.getServerNow());
    if (mods.lockHold) {
      this.abilityBursts.push({
        kind: "hold_reject",
        color: 0xf97316,
        startedAt: performance.now(),
        durationMs: 260,
      });
      return;
    }
    if (this.localEngine.holdPiece(mods.lockHold)) {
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

  private getDefaultEmoteSlot(code: string): number | null {
    if (code.startsWith("Digit") && code.length === 6) {
      const n = Number(code.slice(5));
      if (n >= 1 && n <= 9) return n - 1;
    }
    if (code.startsWith("Numpad") && code.length === 7) {
      const n = Number(code.slice(6));
      if (n >= 1 && n <= 9) return n - 1;
    }
    return null;
  }

  private handleKeyDown(e: KeyboardEvent): void {
    if (this.phase !== "playing" || this.callbacks.isModalOpen()) return;
    const target = e.target as HTMLElement | null;
    if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) {
      return;
    }

    const kb = this.callbacks.getKeybindings();

    // 1) Soundboard (alive: custom slots 0..9) or Emotes (eliminated: 1..9)
    const slotIdx = kb.resolveSoundboardSlot(e.code);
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

    // Eliminated fallback so Digit/Numpad 1..9 still fire emotes even if soundboard keys moved
    if (this.localEngine && !this.localEngine.alive) {
      const emoteSlot = this.getDefaultEmoteSlot(e.code);
      if (emoteSlot !== null && !kb.isCodeAssigned(e.code)) {
        e.preventDefault();
        if (!e.repeat) {
          this.callbacks.onEmoteKey(emoteSlot + 1);
        }
        return;
      }
    }

    // 2) Custom actions (Hold, Hard Drop, Rotate, Use Item, Swap Offer, Switch Target)
    const boundAction = kb.resolveAction(e.code);
    if (boundAction === "usePowerUp") {
      e.preventDefault();
      if (!e.repeat && this.localEngine?.alive) {
        this.callbacks.onUsePowerUp();
      }
      return;
    }
    if (boundAction === "swapOffer") {
      e.preventDefault();
      if (!e.repeat && this.localEngine?.alive) {
        this.callbacks.onReplacePowerUp(true);
      }
      return;
    }
    if (boundAction === "cycleTarget" && this.attackMode === "target") {
      e.preventDefault();
      if (!e.repeat && this.localEngine?.alive) {
        this.cycleTarget();
      }
      return;
    }

    if (!this.localEngine || !this.localEngine.alive || !this.localEngine.active) return;

    if (boundAction) {
      switch (boundAction) {
        case "rotateCw":
          e.preventDefault();
          if (!e.repeat && this.localEngine.rotate(1)) {
            this.callbacks.onPlaySfx("sfx-rotate");
          }
          return;
        case "rotateCcw":
          e.preventDefault();
          if (!e.repeat && this.localEngine.rotate(-1)) {
            this.callbacks.onPlaySfx("sfx-rotate");
          }
          return;
        case "hold": {
          e.preventDefault();
          const mods = this.getMyActiveModifiers(this.callbacks.getServerNow());
          if (!e.repeat && mods.lockHold) {
            this.abilityBursts.push({
              kind: "hold_reject",
              color: 0xf97316,
              startedAt: performance.now(),
              durationMs: 260,
            });
            return;
          }
          if (!e.repeat && !mods.lockHold && this.localEngine.holdPiece(mods.lockHold)) {
            this.usedHoldThisDrop = true;
            this.slidePieceIndex = -1;
            this.slideLastY = -1;
            this.slideOffset = 0;
            this.callbacks.onPlaySfx("sfx-rotate");
          }
          return;
        }
        case "hardDrop":
          e.preventDefault();
          if (!e.repeat) {
            this.performHardDrop();
          }
          return;
      }
    }

    // 3) Directional flow arrows only (prevents old hard-coded defaults from double-firing after rebind)
    if (!e.code.startsWith("Arrow")) return;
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
    }
  }

  private handleKeyUp(e: KeyboardEvent): void {
    if (!e.code.startsWith("Arrow")) return;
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
    const boardEpoch = engine.boardEpoch;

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
      boardEpoch,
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
      const now = this.callbacks.getServerNow();
      let statusId: PowerUpId | "" = "";
      let hasFog = false;
      if (p.alive) {
        if (p.swapTelegraphEndsAt > now) {
          statusId = "swap";
        }
        if (p.activeEffects) {
          let fallbackId: PowerUpId | "" = "";
          p.activeEffects.forEach((eff) => {
            if (eff.expiresAt <= now) return;
            const pid = eff.id as PowerUpId;
            const def = POWERUPS[pid];
            if (!def) return;
            if (pid === "fog") hasFog = true;
            if (!statusId && def.category === "sabotage") {
              statusId = pid;
            } else if (!fallbackId) {
              fallbackId = pid;
            }
          });
          if (!statusId) statusId = fallbackId;
        }
      }
      const mapCols = MAPS[this.mapId].cols;
      let inDanger = false;
      if (p.alive && p.boardCells && p.boardCells.length >= mapCols * 4) {
        const dangerLen = mapCols * 4;
        for (let k = 0; k < dangerLen; k++) {
          if (p.boardCells[k] !== ".") {
            inDanger = true;
            break;
          }
        }
      }
      list.push({
        sessionId: sid,
        name: p.name,
        colorIndex: p.colorIndex,
        seatIndex: p.seatIndex,
        isBot: Boolean(p.isBot),
        connected: p.connected,
        alive: p.alive,
        score: p.score ?? 0,
        rowsSent: p.rowsSent ?? 0,
        linesCleared: p.linesCleared ?? 0,
        inDanger,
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
        statusId,
        hasFog,
        swapTelegraphEndsAt: p.swapTelegraphEndsAt,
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
      const mods = this.getMyActiveModifiers(serverNow);
      if (mods.mirrorLateral !== this.lastMirrorLateral) {
        this.lastMirrorLateral = mods.mirrorLateral;
        this.resetHeldKeys();
      }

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
      const preEpoch = this.localEngine.boardEpoch;

      const step = this.localEngine.tick(
        dt,
        serverNow,
        this.isSolo,
        this.heldSoftDrop,
        mods.gravityMultiplier,
      );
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
          boardEpoch: preEpoch,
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
          const glideMs = this.heldSoftDrop ? 45 : 85;
          this.slideOffset = Math.max(0, this.slideOffset - dt / glideMs);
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
    this.myYouBadgeText.setVisible(false);
    this.flowBadgeText.setVisible(false);
    this.statsLabel.setVisible(false);
    this.statsText.setVisible(false);
    this.myWarnCountText.setVisible(false);
    this.clearCallout.setVisible(false);
    this.flowBannerText.setVisible(false);
    this.countdownText.setVisible(false);
    this.myEmoteText.setVisible(false);
    this.myElimSubText.setVisible(false);
    for (let i = 0; i < 7; i++) {
      this.oppNameTexts[i].setVisible(false);
      this.oppTagTexts[i].setVisible(false);
      this.oppStatTexts[i].setVisible(false);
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

    // Subtle divider lines between the centered player area and left/right opponent wings
    if (!layout.isCompact) {
      g.lineStyle(1, tc.dividerColor, tc.dividerAlpha);
      if (layout.leftOpponentsArea) {
        const lx = layout.leftOpponentsArea.x + layout.leftOpponentsArea.w + 7;
        g.lineBetween(lx, 14, lx, h - 14);
      }
      if (layout.rightOpponentsArea) {
        const rx = layout.rightOpponentsArea.x - 7;
        g.lineBetween(rx, 14, rx, h - 14);
      }
    }

    // --- OWN BOARD ---
    this.renderOwnBoard(layout, me, serverNow, diff.nextCount, map.cols, map.rows, flow, state.matchStartedAt || 0);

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
      } else if (opp.alive && opp.inDanger) {
        const dangerPulse = 0.45 + Math.sin(performance.now() * 0.012) * 0.35;
        g.lineStyle(1.8, 0xef4444, dangerPulse);
      } else {
        g.lineStyle(cardStrokeW, tc.borderColor, 1);
      }
      g.strokeRoundedRect(slot.card.x, slot.card.y, slot.card.w, slot.card.h, tc.cardCornerRadius);

      // Corner target reticle brackets on active target
      if (isMyTarget) {
        const br = 7;
        const c = slot.card;
        g.lineStyle(2.2, tc.targetColor, 1);
        g.lineBetween(c.x - 1, c.y + br, c.x - 1, c.y - 1);
        g.lineBetween(c.x - 1, c.y - 1, c.x + br, c.y - 1);
        g.lineBetween(c.x + c.w + 1 - br, c.y - 1, c.x + c.w + 1, c.y - 1);
        g.lineBetween(c.x + c.w + 1, c.y - 1, c.x + c.w + 1, c.y + br);
        g.lineBetween(c.x - 1, c.y + c.h + 1 - br, c.x - 1, c.y + c.h + 1);
        g.lineBetween(c.x - 1, c.y + c.h + 1, c.x + br, c.y + c.h + 1);
        g.lineBetween(c.x + c.w + 1 - br, c.y + c.h + 1, c.x + c.w + 1, c.y + c.h + 1);
        g.lineBetween(c.x + c.w + 1, c.y + c.h + 1, c.x + c.w + 1, c.y + c.h + 1 - br);
      }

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

      let shownRightTag = false;
      if (!layout.isCompact || slot.header.w >= 82) {
        if (isMyTarget) {
          this.syncText(this.oppTagTexts[i], {
            text: layout.isCompact ? "TGT" : "TARGET",
            color: tc.dangerText,
          })
            .setPosition(slot.header.x + slot.header.w, slot.header.y + 1)
            .setVisible(true);
          shownRightTag = true;
        } else if (isTargetingMe) {
          this.syncText(this.oppTagTexts[i], {
            text: "YOU",
            color: tc.goldText,
          })
            .setPosition(slot.header.x + slot.header.w, slot.header.y + 1)
            .setVisible(true);
          shownRightTag = true;
        }
      }
      if (opp.statusId) {
        const puColor = hexToInt(POWERUPS[opp.statusId].color);
        const pillSize = layout.isCompact ? 11 : 14;
        const rightEdge = shownRightTag
          ? slot.header.x + slot.header.w - this.oppTagTexts[i].width - 5
          : slot.header.x + slot.header.w;
        const minRoomX = this.oppNameTexts[i].x + this.oppNameTexts[i].width + (opp.voiceJoined ? 14 : 4);
        if (!shownRightTag || rightEdge - pillSize >= minRoomX) {
          const pcx = rightEdge - pillSize / 2;
          const pcy = slot.header.y + (layout.isCompact ? 5.5 : 6.5);
          const pulse = 0.65 + Math.sin(performance.now() * 0.01) * 0.3;
          g.fillStyle(puColor, 0.25 * pulse);
          g.fillCircle(pcx, pcy, pillSize * 0.72);
          g.fillStyle(0x0b0f19, 0.78);
          g.fillCircle(pcx, pcy, pillSize * 0.5);
          g.lineStyle(1.2, puColor, 0.95);
          g.strokeCircle(pcx, pcy, pillSize * 0.5);
          this.drawPowerUpIcon(opp.statusId, pcx, pcy, pillSize * 0.62, puColor, 1);
        }
      }

      // Opponent warning bar
      this.renderWarningBar(slot.warningBar, opp.pendingGarbage, map.rows, serverNow, flow);

      // Opponent board background & quiet grid
      const b = slot.board;
      const cs = slot.cellSize;
      g.fillStyle(tc.boardBg, 1);
      g.fillRect(b.x, b.y, b.w, b.h);
      g.lineStyle(1, tc.gridColor, tc.gridAlpha * 0.52);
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

      // Opponent fog mist veil
      if (opp.alive && opp.hasFog) {
        const veilH = Math.min(b.h, cs * 4);
        g.fillStyle(0x2e1065, 0.42);
        if (flow === "up") {
          g.fillRect(b.x, b.y, b.w, veilH);
        } else if (flow === "right") {
          g.fillRect(b.x + b.w - veilH, b.y, veilH, b.h);
        } else if (flow === "left") {
          g.fillRect(b.x, b.y, veilH, b.h);
        } else {
          g.fillRect(b.x, b.y + b.h - veilH, b.w, veilH);
        }
      }

      // Board outline & subtle landing-wall accent + active ability aura
      g.lineStyle(1, tc.borderColor, 1);
      g.strokeRect(b.x, b.y, b.w, b.h);
      if (flow !== "down" || this.flowMode === "chaos") {
        this.drawLandingEdgeAccent(b, flow, landingColor, 1, 0.85);
      }
      if (opp.alive && opp.statusId) {
        const auraColor = hexToInt(POWERUPS[opp.statusId].color);
        const speed = opp.swapTelegraphEndsAt > serverNow ? 0.018 : 0.008;
        const aPulse = 0.55 + Math.sin(performance.now() * speed) * 0.35;
        this.drawGlowRect(b, auraColor, opp.swapTelegraphEndsAt > serverNow ? 2.2 : 1.5, aPulse);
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

      // Live mini-stats footer on desktop opponent cards
      if (slot.footer.h > 0) {
        const statLine =
          slot.footer.w >= 118
            ? `${opp.score.toLocaleString()} pts · ${opp.rowsSent} sent`
            : `${opp.score.toLocaleString()} pts`;
        this.syncText(this.oppStatTexts[i], {
          fontSize: "9px",
          color: opp.alive ? tc.textMuted : tc.textDim,
          text: statLine,
        })
          .setPosition(slot.footer.x, slot.footer.y)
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
    matchStartedAt: number,
  ): void {
    const g = this.g;
    const tc = this.theme.canvas;
    const boxRadius = tc.cardCornerRadius;
    const boxStrokeW = this.theme.blockStyle === "pop-ink" || this.theme.blockStyle === "pocket" ? 2 : 1;
    const engine = this.localEngine;
    const b = layout.myBoard;
    const cs = layout.myCellSize;
    const calloutShowing = performance.now() < this.clearCalloutUntil;
    const myMods = this.getMyActiveModifiers(serverNow);
    const myPlayerColor = me
      ? PLAYER_COLORS[me.colorIndex % PLAYER_COLORS.length]
      : "#3b82f6";
    const myPlayerColorInt = hexToInt(myPlayerColor);

    const showFlowBadge = !calloutShowing && (this.flowMode === "chaos" || flow !== "down");
    // My header above board (+ prominent YOU badge)
    if (me) {
      g.fillStyle(myPlayerColorInt, 1);
      g.fillRect(b.x, b.y - (layout.isCompact ? 13 : 17), layout.isCompact ? 8 : 10, layout.isCompact ? 8 : 10);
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
        fontSize: layout.isCompact ? "10px" : "13px",
        text: displayName,
      })
        .setPosition(b.x + (layout.isCompact ? 12 : 15), b.y - (layout.isCompact ? 15 : 21))
        .setVisible(!calloutShowing);
      let afterNameX = this.myHeaderLabel.x + this.myHeaderLabel.width + 6;
      if (!calloutShowing) {
        const badgeLimitX = showFlowBadge ? b.x + b.w - 64 : b.x + b.w - 4;
        if (afterNameX + 26 <= badgeLimitX) {
          this.syncText(this.myYouBadgeText, {
            text: "YOU",
            color: "#ffffff",
            bg: myPlayerColor,
            fontSize: layout.isCompact ? "8px" : "9px",
          })
            .setPosition(afterNameX, b.y - (layout.isCompact ? 14 : 18))
            .setVisible(true);
          afterNameX += this.myYouBadgeText.width + 6;
        }
      }
      if (!this.isSolo && !calloutShowing && me.voiceJoined) {
        const dotX = afterNameX + 3;
        const dotY = b.y - (layout.isCompact ? 9 : 12);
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

    // HOLD box (+ Hold Lock glowing bars & padlock vector icon)
    drawSideBox(layout.myHold);
    const nowPerfFx = performance.now();
    const hasHoldRejectBurst = this.abilityBursts.some(
      (ab) => ab.kind === "hold_reject" && nowPerfFx - ab.startedAt < ab.durationMs,
    );
    if (myMods.lockHold) {
      const lockPulse = 0.65 + Math.sin(nowPerfFx * 0.012) * 0.3;
      this.drawGlowRect(
        layout.myHold,
        hasHoldRejectBurst ? 0xffffff : 0xf97316,
        2,
        hasHoldRejectBurst ? 1 : lockPulse,
      );
      // Subtle diagonal lock bars inside Hold box
      g.lineStyle(1.5, 0xf97316, hasHoldRejectBurst ? 0.55 : 0.25);
      const hr = layout.myHold;
      g.lineBetween(hr.x + 6, hr.y + hr.h - 6, hr.x + hr.w - 6, hr.y + 18);
      g.lineBetween(hr.x + 6, hr.y + hr.h - 18, hr.x + hr.w - 18, hr.y + 18);
    }
    this.syncText(this.holdLabel, {
      color: myMods.lockHold ? "#f97316" : tc.textMuted,
      text: myMods.lockHold ? "LOCK" : "HOLD",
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
        engine.canHold && !myMods.lockHold ? 1 : 0.26,
        flow,
      );
    }
    if (myMods.lockHold) {
      const hcx = layout.myHold.x + layout.myHold.w / 2;
      const hcy = layout.myHold.y + layout.myHold.h / 2 + 5;
      const iconSz = Math.max(16, Math.min(28, layout.myHold.w * 0.42));
      g.fillStyle(0xf97316, hasHoldRejectBurst ? 0.42 : 0.22);
      g.fillCircle(hcx, hcy, iconSz * 0.65);
      this.drawPowerUpIcon("hold_lock", hcx, hcy, iconSz, hasHoldRejectBurst ? 0xffffff : 0xfb923c, 1);
    }

    // Structured stats panel (boxed on all non-compact layouts)
    if (!layout.isCompact || layout.isHorizontal) {
      drawSideBox(layout.myStats);
    }
    if (engine) {
      const elapsedMs =
        this.phase === "countdown" && this.countdownKind !== "flow"
          ? 0
          : Math.max(0, serverNow - (matchStartedAt || serverNow));
      const totalSec = Math.floor(elapsedMs / 1000);
      const timeStr = `${Math.floor(totalSec / 60)}:${String(totalSec % 60).padStart(2, "0")}`;
      const speedLv =
        1 + Math.floor((engine.elapsedMatchMs ?? 0) / (DIFFICULTIES[this.difficultyId].speedUpIntervalSec * 1000));

      let lines: string[];
      if (layout.isCompact) {
        lines = [
          `T ${timeStr}`,
          `L ${engine.linesCleared}`,
          this.isSolo ? `S ${engine.score}` : `A ${engine.rowsSent}`,
        ];
      } else if (layout.isHorizontal) {
        lines = [
          `TIME  ${timeStr}`,
          `SCORE ${engine.score.toLocaleString()}`,
          this.isSolo ? `LINES ${engine.linesCleared}` : `SENT  ${engine.rowsSent}`,
        ];
        if (engine.b2bActive || engine.comboCount >= 2) {
          const extras: string[] = [];
          if (engine.b2bActive) extras.push("B2B");
          if (engine.comboCount >= 2) extras.push(`${engine.comboCount}x`);
          lines.push(extras.join(" · "));
        }
      } else {
        this.syncText(this.statsLabel, {
          color: tc.textMuted,
          fontSize: "10px",
          text: "STATS",
        })
          .setPosition(layout.myStats.x + 8, layout.myStats.y + 6)
          .setVisible(true);
        lines = [
          `TIME  ${timeStr}`,
          `SCR   ${engine.score.toLocaleString()}`,
          `LINES ${engine.linesCleared}`,
          ...(this.isSolo ? [] : [`SENT  ${engine.rowsSent}`]),
          `LV    ${speedLv}`,
        ];
        if (engine.b2bActive) lines.push("B2B");
        if (engine.comboCount >= 2) lines.push(`COMBO ×${engine.comboCount}`);
      }

      this.syncText(this.statsText, {
        color: tc.textStats,
        fontSize: layout.isCompact ? "9px" : "10px",
        text: lines.join("\n"),
      })
        .setPosition(
          layout.myStats.x + (layout.isCompact ? 3 : 8),
          layout.myStats.y + (layout.isCompact ? 0 : layout.isHorizontal ? 8 : 22),
        )
        .setVisible(true);
    }

    // NEXT box (vertical stack on vertical flows, horizontal strip on sideways flows)
    drawSideBox(layout.myNext);
    this.syncText(this.nextLabel, {
      color: myMods.hidePreview ? "#a855f7" : tc.textMuted,
      text: myMods.hidePreview ? "FOG" : "NEXT",
      fontSize: layout.isCompact ? "9px" : "10px",
    })
      .setPosition(layout.myNext.x + (layout.isCompact ? 5 : 8), layout.myNext.y + (layout.isCompact ? 4 : 6))
      .setVisible(true);
    if (engine && !myMods.hidePreview) {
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
    } else if (myMods.hidePreview) {
      const nr = layout.myNext;
      const fogPulse = 0.65 + Math.sin(nowPerfFx * 0.009) * 0.3;
      g.fillStyle(0x1e1038, 0.82);
      g.fillRoundedRect(
        nr.x + 2,
        nr.y + 18,
        Math.max(4, nr.w - 4),
        Math.max(4, nr.h - 20),
        Math.max(2, boxRadius - 2),
      );
      this.drawGlowRect(nr, 0xa855f7, 1.8, fogPulse);
      const ncx = nr.x + nr.w / 2;
      const ncy = nr.y + 18 + Math.max(10, (nr.h - 20) / 2);
      const iconSz = Math.max(16, Math.min(28, Math.min(nr.w, nr.h - 20) * 0.52));
      g.fillStyle(0xa855f7, 0.24 * fogPulse);
      g.fillCircle(ncx, ncy, iconSz * 0.72);
      this.drawPowerUpIcon("fog", ncx, ncy, iconSz, 0xd8b4fe, 0.96);
    }

    // Warning bar (+ radiant Shield barrier, charge pips, & numeric row counter)
    const pendingList = engine?.pendingGarbage ?? [];
    this.renderWarningBar(layout.myWarningBar, pendingList, mapRows, serverNow, flow);
    const pendingTotal = engine ? engine.getTotalPendingGarbage() : 0;
    if (pendingTotal > 0) {
      const hasReady = pendingList.some((entry) => serverNow >= entry.readyAt);
      const warn = layout.myWarningBar;
      this.syncText(this.myWarnCountText, {
        text: `+${pendingTotal}`,
        color: "#ffffff",
        bg: hasReady ? "#ef4444" : "#d97706",
        fontSize: layout.isCompact ? "9px" : "10px",
      })
        .setOrigin(layout.isHorizontal ? 1 : 0.5, 1)
        .setPosition(layout.isHorizontal ? warn.x + warn.w : warn.x + warn.w / 2, warn.y - 2)
        .setVisible(true);
    }
    if (myMods.hasShield) {
      const pulse = 0.6 + Math.sin(nowPerfFx * 0.01) * 0.35;
      this.drawGlowRect(layout.myWarningBar, 0x22c55e, 2.2, pulse);
      // Charge pips (1 normal, 2 on Ultra maps)
      const pipCount = Math.min(3, Math.max(1, myMods.shieldCharges));
      for (let p = 0; p < pipCount; p++) {
        const pipR = layout.isCompact ? 3 : 4;
        const px = layout.isHorizontal
          ? layout.myWarningBar.x + 8 + p * (pipR * 2 + 4)
          : layout.myWarningBar.x + layout.myWarningBar.w / 2;
        const py = layout.isHorizontal
          ? layout.myWarningBar.y + layout.myWarningBar.h / 2
          : layout.myWarningBar.y + 8 + p * (pipR * 2 + 4);
        g.fillStyle(0x4ade80, 0.35 * pulse);
        g.fillCircle(px, py, pipR + 2.5);
        g.fillStyle(0x22c55e, 1);
        g.fillCircle(px, py, pipR);
        g.fillStyle(0xffffff, 0.9);
        g.fillCircle(px, py, Math.max(1, pipR * 0.42));
      }
    }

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

      // Glowing item blocks on own board only (multi-layer bloom + procedural vector icon)
      const itemPulse = 0.62 + (Math.sin(nowPerfFx * 0.0085) + 1) * 0.19;
      for (let visR = 0; visR < engine.visibleRows; visR++) {
        const gridR = visR + HIDDEN_ROWS;
        for (let c = 0; c < engine.cols; c++) {
          const itemCode = engine.itemGrid[gridR * engine.cols + c];
          if (itemCode === 0) continue;
          const puId = CODE_TO_POWERUP[itemCode];
          const def = puId ? POWERUPS[puId] : undefined;
          if (!def || !puId) continue;
          const { vc, vr } = logicalToVisualCell(c, visR, mapCols, mapRows, flow);
          const ix = b.x + vc * cs;
          const iy = b.y + vr * cs;
          const puColor = hexToInt(def.color);
          const alphaScale = engine.alive ? 1 : 0.4;

          // Concentric outer glow bloom
          g.fillStyle(puColor, 0.16 * itemPulse * alphaScale);
          g.fillRoundedRect(ix - 4, iy - 4, cs + 8, cs + 8, 5);
          g.fillStyle(puColor, 0.28 * itemPulse * alphaScale);
          g.fillRoundedRect(ix - 2, iy - 2, cs + 4, cs + 4, 3);
          // Rich tinted core
          g.fillStyle(mixColor(puColor, 0x0b0f19, 0.35), 0.92 * alphaScale);
          g.fillRect(ix + 1, iy + 1, Math.max(1, cs - 2), Math.max(1, cs - 2));
          // Crisp specular inner highlight & white outline
          g.lineStyle(1.8, 0xffffff, (0.72 + itemPulse * 0.28) * alphaScale);
          g.strokeRect(ix + 1, iy + 1, Math.max(1, cs - 2), Math.max(1, cs - 2));
          if (cs >= 11) {
            // Animated corner ticks
            const tick = Math.max(2, Math.round(cs * 0.18));
            g.lineStyle(1.5, puColor, alphaScale);
            g.lineBetween(ix - 2, iy - 2, ix - 2 + tick, iy - 2);
            g.lineBetween(ix - 2, iy - 2, ix - 2, iy - 2 + tick);
            g.lineBetween(ix + cs + 2, iy + cs + 2, ix + cs + 2 - tick, iy + cs + 2);
            g.lineBetween(ix + cs + 2, iy + cs + 2, ix + cs + 2, iy + cs + 2 - tick);
            this.drawPowerUpIcon(
              puId,
              ix + cs / 2,
              iy + cs / 2,
              Math.max(8, cs * 0.62),
              0xffffff,
              alphaScale,
            );
          }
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

      // Ghost (landing preview — hidden under Blindfold / Fog)
      if (engine.alive && engine.active) {
        if (!myMods.hidePreview) {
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
        }
        const color = hexToInt(tc.pieces[engine.active.type]);

        // Active piece (+ Pop Ink flat rounded pill speed-trail behind it + smooth sub-cell glide)
        const activeCells = getPieceCells(engine.active.type, engine.active.x, engine.active.y, engine.active.rot);
        this.drawPopInkTrail(b, cs, activeCells, color, mapCols, engine.visibleRows, flow);
        const glide = engine.isGrounded() ? 0 : this.slideOffset;
        const hasSurgeFx = myMods.gravityMultiplier > 1;
        for (const [cx, cy] of activeCells) {
          const visY = cy - HIDDEN_ROWS;
          if (visY < 0 || visY >= engine.visibleRows) continue;
          const glidedY = Math.max(0, visY - glide);
          const { vc, vr } = logicalToVisualCell(cx, glidedY, mapCols, mapRows, flow);
          const px = b.x + vc * cs;
          const py = b.y + vr * cs;
          if (hasSurgeFx) {
            g.fillStyle(0xf59e0b, 0.24);
            g.fillRect(px - 2, py - 2, cs + 4, cs + 4);
          }
          this.drawStyledCell(px, py, cs, color, 1, {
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

      // Drifting layered Blindfold / Fog veil (4 rows normal, 6–8 rows on Ultra maps)
      if (myMods.hidePreview && engine.alive) {
        const veilRows = Math.min(myMods.fogVeilRows || 4, engine.visibleRows);
        const veilPx = veilRows * cs;
        const drift = Math.sin(nowPerfFx * 0.004) * 3;
        const drawVeilBand = (vx: number, vy: number, vw: number, vh: number, alpha: number) => {
          g.fillStyle(0x2e1065, alpha);
          g.fillRect(vx, vy, vw, vh);
        };
        if (flow === "up") {
          drawVeilBand(b.x, b.y, b.w, veilPx, 0.56);
          drawVeilBand(b.x, b.y, b.w, veilPx * 0.65, 0.34);
          g.lineStyle(2, 0xa855f7, 0.72);
          g.lineBetween(b.x, b.y + veilPx + drift, b.x + b.w, b.y + veilPx - drift);
        } else if (flow === "right") {
          drawVeilBand(b.x + b.w - veilPx, b.y, veilPx, b.h, 0.56);
          drawVeilBand(b.x + b.w - veilPx * 0.65, b.y, veilPx * 0.65, b.h, 0.34);
          g.lineStyle(2, 0xa855f7, 0.72);
          g.lineBetween(b.x + b.w - veilPx + drift, b.y, b.x + b.w - veilPx - drift, b.y + b.h);
        } else if (flow === "left") {
          drawVeilBand(b.x, b.y, veilPx, b.h, 0.56);
          drawVeilBand(b.x, b.y, veilPx * 0.65, b.h, 0.34);
          g.lineStyle(2, 0xa855f7, 0.72);
          g.lineBetween(b.x + veilPx + drift, b.y, b.x + veilPx - drift, b.y + b.h);
        } else {
          drawVeilBand(b.x, b.y + b.h - veilPx, b.w, veilPx, 0.56);
          drawVeilBand(b.x, b.y + b.h - veilPx * 0.65, b.w, veilPx * 0.65, 0.34);
          g.lineStyle(2, 0xa855f7, 0.72);
          g.lineBetween(b.x, b.y + b.h - veilPx + drift, b.x + b.w, b.y + b.h - veilPx - drift);
        }
      }

      // Active ability ambient in-board motion cues
      if (engine.alive) {
        if (myMods.gravityMultiplier < 1) {
          // Slow-Mo cyan time-dilation scanlines drifting gently downward
          const step = Math.max(24, Math.floor(b.h / 7));
          const offset = (nowPerfFx * 0.018) % step;
          g.lineStyle(1, 0x38bdf8, 0.16);
          for (let ly = b.y + offset; ly < b.y + b.h; ly += step) {
            g.lineBetween(b.x + 2, ly, b.x + b.w - 2, ly);
          }
        } else if (myMods.gravityMultiplier > 1) {
          // Speed Surge electric vertical streaks along inner walls
          const speedOffset = (nowPerfFx * 0.24) % 36;
          g.lineStyle(2, 0xf59e0b, 0.38);
          for (let sy = b.y + speedOffset - 18; sy < b.y + b.h; sy += 36) {
            const y1 = Math.max(b.y + 1, sy);
            const y2 = Math.min(b.y + b.h - 1, sy + 14);
            if (y2 > y1) {
              g.lineBetween(b.x + 3, y1, b.x + 3, y2);
              g.lineBetween(b.x + b.w - 3, y1, b.x + b.w - 3, y2);
            }
          }
        }

        if (myMods.mirrorLateral) {
          // Opposing pulsing magenta chevrons along left & right walls
          const mp = 0.45 + Math.sin(nowPerfFx * 0.014) * 0.35;
          const cy = b.y + b.h / 2;
          g.lineStyle(2.5, 0xec4899, mp);
          g.lineBetween(b.x + 12, cy - 10, b.x + 5, cy);
          g.lineBetween(b.x + 5, cy, b.x + 12, cy + 10);
          g.lineBetween(b.x + b.w - 12, cy - 10, b.x + b.w - 5, cy);
          g.lineBetween(b.x + b.w - 5, cy, b.x + b.w - 12, cy + 10);
        }
      }

      // Board Swap telegraph warning overlay (shrinking progress bar + closing corner brackets)
      const swapRemMs = me ? me.swapTelegraphEndsAt - serverNow : 0;
      if (engine.alive && swapRemMs > 0) {
        const sp = 0.65 + Math.sin(nowPerfFx * 0.022) * 0.32;
        const frac = Math.min(1, swapRemMs / 1500);
        g.fillStyle(0xef4444, 0.24 * sp);
        g.fillRect(b.x, b.y, b.w * frac, 5);
        const br = 12 + (1 - frac) * 14;
        g.lineStyle(3, 0xef4444, sp);
        g.lineBetween(b.x + 4, b.y + 4, b.x + 4 + br, b.y + 4);
        g.lineBetween(b.x + 4, b.y + 4, b.x + 4, b.y + 4 + br);
        g.lineBetween(b.x + b.w - 4, b.y + 4, b.x + b.w - 4 - br, b.y + 4);
        g.lineBetween(b.x + b.w - 4, b.y + 4, b.x + b.w - 4, b.y + 4 + br);
        g.lineBetween(b.x + 4, b.y + b.h - 4, b.x + 4 + br, b.y + b.h - 4);
        g.lineBetween(b.x + 4, b.y + b.h - 4, b.x + 4, b.y + b.h - 4 - br);
        g.lineBetween(b.x + b.w - 4, b.y + b.h - 4, b.x + b.w - 4 - br, b.y + b.h - 4);
        g.lineBetween(b.x + b.w - 4, b.y + b.h - 4, b.x + b.w - 4, b.y + b.h - 4 - br);
      }

      // Instant ability burst animations (sweep wave, shield shockwave, swap flash)
      if (this.abilityBursts.length > 0) {
        const nextBursts: AbilityBurst[] = [];
        for (const ab of this.abilityBursts) {
          const elapsed = nowPerfFx - ab.startedAt;
          if (elapsed >= ab.durationMs) continue;
          nextBursts.push(ab);
          const p = Math.min(1, elapsed / ab.durationMs);
          const fade = 1 - p;
          if (ab.kind === "sweep") {
            const h = Math.min(b.h, (ab.rows ?? 3) * cs);
            g.fillStyle(0x14b8a6, 0.36 * fade);
            g.fillRect(b.x, b.y + b.h - h, b.w, h);
            const sweepY = b.y + b.h - h * (1 - p);
            g.fillStyle(0xffffff, 0.72 * fade);
            g.fillRect(b.x, sweepY - 2, b.w, 4);
            this.drawGlowRect(b, 0x14b8a6, 2.5, 0.9 * fade);
          } else if (ab.kind === "shield_block" && ab.sessionId === this.callbacks.getMySessionId()) {
            const exp = p * 10;
            g.lineStyle(3, 0x22c55e, 0.9 * fade);
            g.strokeRect(b.x - exp, b.y - exp, b.w + exp * 2, b.h + exp * 2);
          } else if (ab.kind === "swap_done") {
            g.fillStyle(0xef4444, 0.25 * fade);
            g.fillRect(b.x, b.y, b.w, b.h);
            this.drawGlowRect(b, 0xef4444, 3, fade);
          }
        }
        this.abilityBursts = nextBursts;
      }

      // Hero board accented outer frame + landing edge indicator + glowing active-ability aura rings
      const heroFrameColor = mixColor(myPlayerColorInt, tc.borderColor, 0.45);
      if (!layout.isCompact) {
        g.lineStyle(1, myPlayerColorInt, 0.25);
        g.strokeRect(b.x - 2, b.y - 2, b.w + 4, b.h + 4);
      }
      g.lineStyle(Math.max(2, boxStrokeW), heroFrameColor, 1);
      g.strokeRect(b.x, b.y, b.w, b.h);
      const landingColor = this.flowMode === "chaos" ? tc.landingChaos : tc.landingDefault;
      this.drawLandingEdgeAccent(b, flow, landingColor, 2.5, this.flowMode === "chaos" || flow !== "down" ? 0.95 : 0.45);
      if (engine.alive) {
        if (swapRemMs > 0) {
          this.drawGlowRect(b, 0xef4444, 3, 0.65 + Math.sin(nowPerfFx * 0.022) * 0.3);
        } else if (myMods.mirrorLateral) {
          this.drawGlowRect(b, 0xec4899, 2.8, 0.62 + Math.sin(nowPerfFx * 0.012) * 0.28);
        } else if (myMods.gravityMultiplier > 1) {
          this.drawGlowRect(b, 0xf59e0b, 2.6, 0.6 + Math.sin(nowPerfFx * 0.016) * 0.3);
        } else if (myMods.hidePreview) {
          this.drawGlowRect(b, 0xa855f7, 2.4, 0.56 + Math.sin(nowPerfFx * 0.008) * 0.24);
        } else if (myMods.gravityMultiplier < 1) {
          this.drawGlowRect(b, 0x38bdf8, 2.4, 0.52 + Math.sin(nowPerfFx * 0.006) * 0.25);
        } else if (myMods.hasShield) {
          this.drawGlowRect(b, 0x22c55e, 2, 0.4 + Math.sin(nowPerfFx * 0.008) * 0.2);
        } else if (me && me.debuffImmuneUntil > serverNow) {
          this.drawGlowRect(b, 0x38bdf8, 1.5, 0.35 + Math.sin(nowPerfFx * 0.01) * 0.2);
        }
      }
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

  private drawGlowRect(rect: Rect, colorInt: number, thickness: number, alpha: number): void {
    const g = this.g;
    g.lineStyle(thickness + 5, colorInt, alpha * 0.14);
    g.strokeRect(rect.x - 2.5, rect.y - 2.5, rect.w + 5, rect.h + 5);
    g.lineStyle(thickness + 2, colorInt, alpha * 0.34);
    g.strokeRect(rect.x - 1.5, rect.y - 1.5, rect.w + 3, rect.h + 3);
    g.lineStyle(thickness, colorInt, alpha);
    g.strokeRect(rect.x - 0.5, rect.y - 0.5, rect.w + 1, rect.h + 1);
  }

  private drawPowerUpIcon(
    id: PowerUpId,
    cx: number,
    cy: number,
    size: number,
    colorInt: number,
    alpha: number,
  ): void {
    const g = this.g;
    const r = size / 2;
    const lw = Math.max(1.2, Math.min(2.2, size * 0.11));
    g.lineStyle(lw, colorInt, alpha);

    switch (id) {
      case "slowmo": {
        // Hourglass vector
        g.lineBetween(cx - r * 0.65, cy - r * 0.78, cx + r * 0.65, cy - r * 0.78);
        g.lineBetween(cx - r * 0.65, cy + r * 0.78, cx + r * 0.65, cy + r * 0.78);
        g.lineBetween(cx - r * 0.55, cy - r * 0.78, cx + r * 0.55, cy + r * 0.78);
        g.lineBetween(cx + r * 0.55, cy - r * 0.78, cx - r * 0.55, cy + r * 0.78);
        break;
      }
      case "surge": {
        // Lightning bolt vector
        g.beginPath();
        g.moveTo(cx + r * 0.18, cy - r * 0.85);
        g.lineTo(cx - r * 0.55, cy + r * 0.08);
        g.lineTo(cx + r * 0.08, cy + r * 0.08);
        g.lineTo(cx - r * 0.18, cy + r * 0.85);
        g.lineTo(cx + r * 0.55, cy - r * 0.08);
        g.lineTo(cx - r * 0.08, cy - r * 0.08);
        g.closePath();
        g.strokePath();
        break;
      }
      case "shield": {
        // Shield crest + check
        g.beginPath();
        g.moveTo(cx, cy - r * 0.82);
        g.lineTo(cx + r * 0.72, cy - r * 0.45);
        g.lineTo(cx + r * 0.58, cy + r * 0.25);
        g.lineTo(cx, cy + r * 0.85);
        g.lineTo(cx - r * 0.58, cy + r * 0.25);
        g.lineTo(cx - r * 0.72, cy - r * 0.45);
        g.closePath();
        g.strokePath();
        g.lineBetween(cx - r * 0.25, cy, cx - r * 0.03, cy + r * 0.24);
        g.lineBetween(cx - r * 0.03, cy + r * 0.24, cx + r * 0.34, cy - r * 0.2);
        break;
      }
      case "mirror": {
        // Opposing horizontal arrows
        g.lineBetween(cx - r * 0.78, cy - r * 0.35, cx + r * 0.28, cy - r * 0.35);
        g.lineBetween(cx - r * 0.78, cy - r * 0.35, cx - r * 0.4, cy - r * 0.68);
        g.lineBetween(cx - r * 0.78, cy - r * 0.35, cx - r * 0.4, cy - r * 0.02);
        g.lineBetween(cx + r * 0.78, cy + r * 0.35, cx - r * 0.28, cy + r * 0.35);
        g.lineBetween(cx + r * 0.78, cy + r * 0.35, cx + r * 0.4, cy + r * 0.02);
        g.lineBetween(cx + r * 0.78, cy + r * 0.35, cx + r * 0.4, cy + r * 0.68);
        break;
      }
      case "fog": {
        // Slashed eye
        g.strokeEllipse(cx, cy, size * 0.88, size * 0.52);
        g.fillStyle(colorInt, alpha);
        g.fillCircle(cx, cy, Math.max(1.2, r * 0.2));
        g.lineBetween(cx - r * 0.72, cy - r * 0.72, cx + r * 0.72, cy + r * 0.72);
        break;
      }
      case "hold_lock": {
        // Padlock vector
        const bw = size * 0.7;
        const bh = size * 0.5;
        g.strokeRect(cx - bw / 2, cy - r * 0.05, bw, bh);
        g.beginPath();
        g.arc(cx, cy - r * 0.05, bw * 0.3, Math.PI, 0, false);
        g.strokePath();
        g.fillStyle(colorInt, alpha);
        g.fillCircle(cx, cy + bh * 0.42, Math.max(1, r * 0.14));
        break;
      }
      case "sweep": {
        // Triple sweep bars + upward chevron
        g.lineBetween(cx - r * 0.75, cy + r * 0.15, cx + r * 0.75, cy + r * 0.15);
        g.lineBetween(cx - r * 0.55, cy + r * 0.5, cx + r * 0.55, cy + r * 0.5);
        g.lineBetween(cx - r * 0.35, cy + r * 0.8, cx + r * 0.35, cy + r * 0.8);
        g.lineBetween(cx - r * 0.38, cy - r * 0.3, cx, cy - r * 0.78);
        g.lineBetween(cx, cy - r * 0.78, cx + r * 0.38, cy - r * 0.3);
        break;
      }
      case "swap": {
        // Opposing circular swap arrows
        g.beginPath();
        g.arc(cx, cy, r * 0.58, Math.PI * 1.15, Math.PI * 1.9, false);
        g.strokePath();
        g.beginPath();
        g.arc(cx, cy, r * 0.58, Math.PI * 0.15, Math.PI * 0.9, false);
        g.strokePath();
        g.lineBetween(cx + r * 0.58, cy - r * 0.15, cx + r * 0.28, cy - r * 0.5);
        g.lineBetween(cx - r * 0.58, cy + r * 0.15, cx - r * 0.28, cy + r * 0.5);
        break;
      }
    }
  }
}

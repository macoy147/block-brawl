import {
  CELL_TO_PIECE,
  DIFFICULTIES,
  GARBAGE_CELL_BASE,
  HIDDEN_ROWS,
  LOCK_DELAY_MS,
  MAPS,
  MAX_LOCK_RESETS,
  PIECE_TO_CELL,
} from "./constants.js";
import {
  calculateAttack,
  cancelPendingGarbage,
  resolveClearKind,
} from "./attacks.js";
import { SevenBagSequence } from "./rng.js";
import {
  T_SPIN_CORNERS,
  getKickTests,
  getPieceCells,
  getSpawnPosition,
  rotateState,
} from "./srs.js";
import {
  CODE_TO_POWERUP,
  SWAP_SAFETY_CLEAR_ROWS,
  type PowerUpId,
} from "./powerups.js";
import type {
  ActivePiece,
  BoardSnapshot,
  DifficultyId,
  LockResult,
  MapId,
  PendingGarbageEntry,
  PieceType,
  RotationState,
} from "./types.js";

export interface AuthoritativeLockPayload {
  pieceIndex: number;
  usedHold: boolean;
  type: PieceType;
  x: number;
  y: number;
  rot: RotationState;
  lastActionWasRotation: boolean;
  lastKickIndex: number;
  hardDropDist: number;
  softDropCells: number;
  boardEpoch?: number;
}

export interface AuthoritativeLockOptions {
  holdLocked?: boolean;
}

export class BoardEngine {
  readonly mapId: MapId;
  readonly difficultyId: DifficultyId;
  readonly seed: number;
  readonly cols: number;
  readonly visibleRows: number;
  readonly totalRows: number;
  readonly bag: SevenBagSequence;

  grid: number[];
  itemGrid: number[];
  rowSenders: string[];
  boardEpoch = 0;
  pieceIndex = 0;
  active: ActivePiece | null = null;
  hold: PieceType | null = null;
  canHold = true;
  alive = true;
  b2bActive = false;
  comboCount = 0;
  score = 0;
  linesCleared = 0;
  rowsSent = 0;
  quads = 0;
  tSpins = 0;
  gravityTimerMs = 0;
  elapsedMatchMs = 0;
  pendingGarbage: PendingGarbageEntry[] = [];

  constructor(mapId: MapId, difficultyId: DifficultyId, seed: number) {
    this.mapId = mapId;
    this.difficultyId = difficultyId;
    this.seed = seed >>> 0;
    const map = MAPS[mapId];
    this.cols = map.cols;
    this.visibleRows = map.rows;
    this.totalRows = map.rows + HIDDEN_ROWS;
    this.bag = new SevenBagSequence(this.seed);
    this.grid = new Array<number>(this.cols * this.totalRows).fill(0);
    this.itemGrid = new Array<number>(this.cols * this.totalRows).fill(0);
    this.rowSenders = new Array<string>(this.totalRows).fill("");
  }

  getItemCell(x: number, y: number): number {
    if (x < 0 || x >= this.cols || y < 0 || y >= this.totalRows) return 0;
    return this.itemGrid[y * this.cols + x];
  }

  setItemCell(x: number, y: number, code: number): void {
    if (x < 0 || x >= this.cols || y < 0 || y >= this.totalRows) return;
    this.itemGrid[y * this.cols + x] = code;
  }

  countItemBlocks(): number {
    let count = 0;
    for (let i = 0; i < this.itemGrid.length; i++) {
      if (this.itemGrid[i] !== 0) count += 1;
    }
    return count;
  }

  findValidItemSpawnCells(): Array<{ x: number; y: number }> {
    const candidates: Array<{ x: number; y: number }> = [];
    for (let y = HIDDEN_ROWS; y < this.totalRows; y++) {
      const rowStart = y * this.cols;
      for (let x = 0; x < this.cols; x++) {
        const idx = rowStart + x;
        const val = this.grid[idx];
        if (val > 0 && val < GARBAGE_CELL_BASE && this.itemGrid[idx] === 0) {
          candidates.push({ x, y });
        }
      }
    }
    return candidates;
  }

  getCell(x: number, y: number): number {
    if (x < 0 || x >= this.cols || y < 0 || y >= this.totalRows) return -1;
    return this.grid[y * this.cols + x];
  }

  setCell(x: number, y: number, value: number): void {
    if (x < 0 || x >= this.cols || y < 0 || y >= this.totalRows) return;
    this.grid[y * this.cols + x] = value;
  }

  canPlace(type: PieceType, x: number, y: number, rot: RotationState): boolean {
    const cells = getPieceCells(type, x, y, rot);
    for (const [cx, cy] of cells) {
      if (cx < 0 || cx >= this.cols || cy < 0 || cy >= this.totalRows) {
        return false;
      }
      if (this.grid[cy * this.cols + cx] !== 0) {
        return false;
      }
    }
    return true;
  }

  isGrounded(): boolean {
    if (!this.active) return false;
    return !this.canPlace(this.active.type, this.active.x, this.active.y + 1, this.active.rot);
  }

  spawnPieceOfType(type: PieceType): boolean {
    const pos = getSpawnPosition(type, this.cols);
    if (!this.canPlace(type, pos.x, pos.y, 0)) {
      this.alive = false;
      this.active = null;
      return false;
    }
    this.active = {
      type,
      x: pos.x,
      y: pos.y,
      rot: 0,
      lastActionWasRotation: false,
      lastKickIndex: -1,
      lowestY: pos.y,
      lockTimerMs: 0,
      lockResets: 0,
      softDropCells: 0,
    };
    this.gravityTimerMs = 0;
    return true;
  }

  spawnNextPiece(): boolean {
    const type = this.bag.pieceAt(this.pieceIndex);
    this.pieceIndex += 1;
    return this.spawnPieceOfType(type);
  }

  peekNext(count: number): PieceType[] {
    return this.bag.peek(this.pieceIndex, count);
  }

  getGravityIntervalMs(gravityMultiplier = 1): number {
    const diff = DIFFICULTIES[this.difficultyId];
    const steps = Math.max(0, this.elapsedMatchMs) / (diff.speedUpIntervalSec * 1000);
    const interval = diff.baseGravityMs * Math.pow(diff.speedDecayFactor, steps);
    const clampedBase = Math.max(diff.minGravityMs, interval);
    const mult = gravityMultiplier > 0 && Number.isFinite(gravityMultiplier) ? gravityMultiplier : 1;
    // Higher multiplier = faster falling = smaller interval
    return Math.max(25, clampedBase / mult);
  }

  private onSuccessfulMoveOrRotate(wasGroundedBefore: boolean): void {
    if (!this.active) return;
    if (this.active.y > this.active.lowestY) {
      this.active.lowestY = this.active.y;
      this.active.lockResets = 0;
      this.active.lockTimerMs = 0;
    } else if (wasGroundedBefore && this.active.lockResets < MAX_LOCK_RESETS) {
      this.active.lockTimerMs = 0;
      this.active.lockResets += 1;
    }
  }

  move(dx: number, dy: number): boolean {
    if (!this.active || !this.alive) return false;
    const nx = this.active.x + dx;
    const ny = this.active.y + dy;
    if (!this.canPlace(this.active.type, nx, ny, this.active.rot)) {
      return false;
    }
    const wasGrounded = this.isGrounded();
    this.active.x = nx;
    this.active.y = ny;
    this.active.lastActionWasRotation = false;
    this.active.lastKickIndex = -1;
    this.onSuccessfulMoveOrRotate(wasGrounded);
    return true;
  }

  rotate(dir: 1 | -1): boolean {
    if (!this.active || !this.alive) return false;
    const nextRot = rotateState(this.active.rot, dir);
    const kicks = getKickTests(this.active.type, this.active.rot, nextRot);
    const wasGrounded = this.isGrounded();
    for (let i = 0; i < kicks.length; i++) {
      const [kx, ky] = kicks[i];
      const nx = this.active.x + kx;
      const ny = this.active.y + ky;
      if (this.canPlace(this.active.type, nx, ny, nextRot)) {
        this.active.x = nx;
        this.active.y = ny;
        this.active.rot = nextRot;
        this.active.lastActionWasRotation = true;
        this.active.lastKickIndex = i;
        this.onSuccessfulMoveOrRotate(wasGrounded);
        return true;
      }
    }
    return false;
  }

  holdPiece(holdLocked = false): boolean {
    if (holdLocked || !this.active || !this.alive || !this.canHold) return false;
    const currentType = this.active.type;
    this.canHold = false;
    if (this.hold === null) {
      this.hold = currentType;
      return this.spawnNextPiece();
    }
    const swapType = this.hold;
    this.hold = currentType;
    return this.spawnPieceOfType(swapType);
  }

  getGhostY(): number {
    if (!this.active) return 0;
    let gy = this.active.y;
    while (this.canPlace(this.active.type, this.active.x, gy + 1, this.active.rot)) {
      gy += 1;
    }
    return gy;
  }

  hardDrop(nowMs: number, isSolo: boolean): LockResult | null {
    if (!this.active || !this.alive) return null;
    const gy = this.getGhostY();
    const dropDist = gy - this.active.y;
    if (dropDist > 0) {
      this.active.y = gy;
      this.active.lastActionWasRotation = false;
      this.active.lastKickIndex = -1;
    }
    return this.lockActivePiece(nowMs, isSolo, dropDist);
  }

  detectTSpin(): "none" | "mini" | "full" {
    if (!this.active || this.active.type !== "T" || !this.active.lastActionWasRotation) {
      return "none";
    }
    const corners = T_SPIN_CORNERS[this.active.rot];
    const isOccupied = (dx: number, dy: number): boolean => {
      const cx = this.active!.x + dx;
      const cy = this.active!.y + dy;
      if (cx < 0 || cx >= this.cols || cy < 0 || cy >= this.totalRows) return true;
      return this.grid[cy * this.cols + cx] !== 0;
    };
    const frontFilled =
      (isOccupied(corners.front[0][0], corners.front[0][1]) ? 1 : 0) +
      (isOccupied(corners.front[1][0], corners.front[1][1]) ? 1 : 0);
    const backFilled =
      (isOccupied(corners.back[0][0], corners.back[0][1]) ? 1 : 0) +
      (isOccupied(corners.back[1][0], corners.back[1][1]) ? 1 : 0);

    if (frontFilled + backFilled < 3) {
      return "none";
    }
    // 5th SRS kick test (index 4) upgrades Mini T-Spin to full T-Spin
    if (frontFilled === 2 || this.active.lastKickIndex === 4) {
      return "full";
    }
    return "mini";
  }

  softDropStep(): boolean {
    if (!this.active || !this.alive || this.isGrounded()) return false;
    if (!this.move(0, 1)) return false;
    this.active.softDropCells += 1;
    this.gravityTimerMs = 0;
    return true;
  }

  tick(
    dtMs: number,
    nowMs: number,
    isSolo: boolean,
    softDropHeld: boolean,
    gravityMultiplier = 1,
  ): { locked?: LockResult; movedDown: boolean } {
    if (!this.alive || !this.active) return { movedDown: false };
    this.elapsedMatchMs += dtMs;

    const baseInterval = this.getGravityIntervalMs(gravityMultiplier);
    const interval = softDropHeld
      ? Math.min(baseInterval, Math.max(40, Math.min(baseInterval / 10, 55)))
      : baseInterval;
    let movedDown = false;

    if (!this.isGrounded()) {
      this.gravityTimerMs += dtMs;
      // Never dump leftover normal-gravity time into multiple soft-drop rows in one frame
      if (softDropHeld && this.gravityTimerMs > interval) {
        this.gravityTimerMs = interval;
      }
      while (this.gravityTimerMs >= interval) {
        this.gravityTimerMs -= interval;
        if (this.canPlace(this.active.type, this.active.x, this.active.y + 1, this.active.rot)) {
          this.active.y += 1;
          this.active.lastActionWasRotation = false;
          this.active.lastKickIndex = -1;
          if (softDropHeld) {
            this.active.softDropCells += 1;
          }
          if (this.active.y > this.active.lowestY) {
            this.active.lowestY = this.active.y;
            this.active.lockResets = 0;
            this.active.lockTimerMs = 0;
          }
          movedDown = true;
        } else {
          this.gravityTimerMs = 0;
          break;
        }
      }
    } else {
      this.gravityTimerMs = 0;
      this.active.lockTimerMs += dtMs;
      if (this.active.lockTimerMs >= LOCK_DELAY_MS) {
        const locked = this.lockActivePiece(nowMs, isSolo, 0);
        return { locked, movedDown };
      }
    }

    return { movedDown };
  }

  lockActivePiece(nowMs: number, isSolo: boolean, hardDropDist: number): LockResult {
    if (!this.active) {
      return {
        linesCleared: 0,
        clearedRows: [],
        clearKind: "none",
        isB2B: this.b2bActive,
        comboCount: this.comboCount,
        isPerfectClear: false,
        rawAttack: 0,
        cancelled: 0,
        netAttack: 0,
        risenRows: 0,
        alive: this.alive,
        scoreDelta: 0,
        overflowed: false,
        collectedItems: [],
      };
    }

    const tSpinStatus = this.detectTSpin();
    const pieceColorCell = PIECE_TO_CELL[this.active.type];
    const softDropCells = this.active.softDropCells;
    const cells = getPieceCells(this.active.type, this.active.x, this.active.y, this.active.rot);
    for (const [cx, cy] of cells) {
      this.setCell(cx, cy, pieceColorCell);
    }
    this.active = null;

    // Scan and clear full rows
    let cleared = 0;
    const clearedRows: number[] = [];
    const fullRowIndices: number[] = [];
    const newGrid: number[] = [];
    const newItemGrid: number[] = [];
    const newRowSenders: string[] = [];

    for (let y = 0; y < this.totalRows; y++) {
      let full = true;
      const rowStart = y * this.cols;
      for (let x = 0; x < this.cols; x++) {
        if (this.grid[rowStart + x] === 0) {
          full = false;
          break;
        }
      }
      if (full) {
        cleared += 1;
        fullRowIndices.push(y);
        const visY = y - HIDDEN_ROWS;
        if (visY >= 0) clearedRows.push(visY);
      } else {
        for (let x = 0; x < this.cols; x++) {
          newGrid.push(this.grid[rowStart + x]);
          newItemGrid.push(this.itemGrid[rowStart + x]);
        }
        newRowSenders.push(this.rowSenders[y]);
      }
    }

    // Collect items deterministically bottom-to-top, left-to-right
    const collectedItems: PowerUpId[] = [];
    for (let r = fullRowIndices.length - 1; r >= 0; r--) {
      const rowStart = fullRowIndices[r] * this.cols;
      for (let x = 0; x < this.cols; x++) {
        const code = this.itemGrid[rowStart + x];
        if (code !== 0) {
          const id = CODE_TO_POWERUP[code];
          if (id) collectedItems.push(id);
        }
      }
    }

    if (cleared > 0) {
      const emptyPrefix = new Array<number>(cleared * this.cols).fill(0);
      const emptyItemPrefix = new Array<number>(cleared * this.cols).fill(0);
      const senderPrefix = new Array<string>(cleared).fill("");
      this.grid = emptyPrefix.concat(newGrid);
      this.itemGrid = emptyItemPrefix.concat(newItemGrid);
      this.rowSenders = senderPrefix.concat(newRowSenders);
    }

    const isPerfectClear = cleared > 0 && this.grid.every((v) => v === 0);
    const clearKind = resolveClearKind(cleared, tSpinStatus);

    this.comboCount = cleared > 0 ? this.comboCount + 1 : 0;
    const mapCfg = MAPS[this.mapId];
    const attackInfo = calculateAttack({
      clearKind,
      linesCleared: cleared,
      wasB2B: this.b2bActive,
      comboCount: this.comboCount,
      isPerfectClear,
      attackMultiplier: mapCfg.attackMultiplier,
      ultraSingleAttack: Boolean(mapCfg.isUltra),
    });

    this.b2bActive = attackInfo.nextB2B;
    const dropBonus = softDropCells + hardDropDist * 2;
    const scoreDelta = attackInfo.scoreDelta + dropBonus;
    this.score += scoreDelta;
    this.linesCleared += cleared;
    if (clearKind === "quad") this.quads += 1;
    if (
      clearKind === "tspin-single" ||
      clearKind === "tspin-double" ||
      clearKind === "tspin-triple"
    ) {
      this.tSpins += 1;
    }

    let cancelled = 0;
    let netAttack = 0;
    let risenRows = 0;
    let overflowed = false;

    if (!isSolo) {
      if (attackInfo.rawAttack > 0) {
        const res = cancelPendingGarbage(this.pendingGarbage, attackInfo.rawAttack);
        this.pendingGarbage = res.remainingQueue;
        cancelled = res.cancelled;
        netAttack = res.netAttack;
        this.rowsSent += netAttack;
      }

      // Incoming rows rise only when the player locks a piece without clearing lines
      if (cleared === 0) {
        const riseRes = this.riseReadyGarbage(nowMs);
        risenRows = riseRes.risenRows;
        overflowed = riseRes.overflowed;
      }
    }

    this.canHold = true;

    if (overflowed) {
      this.alive = false;
    } else {
      this.spawnNextPiece();
    }

    return {
      linesCleared: cleared,
      clearedRows,
      clearKind,
      isB2B: attackInfo.isB2BApplied,
      comboCount: this.comboCount,
      isPerfectClear,
      rawAttack: attackInfo.rawAttack,
      cancelled,
      netAttack,
      risenRows,
      alive: this.alive,
      scoreDelta,
      overflowed,
      collectedItems,
    };
  }

  sweepBottomRows(count: number): { sweptRows: number } {
    const safeCount = Math.max(0, Math.min(this.visibleRows, count | 0));
    if (safeCount === 0) return { sweptRows: 0 };

    // Remove the bottom-most non-empty rows up to safeCount (never collects items or sends attacks)
    let sweptRows = 0;
    let bottom = this.totalRows - 1;
    while (sweptRows < safeCount && bottom >= 0) {
      let hasBlock = false;
      const rowStart = bottom * this.cols;
      for (let x = 0; x < this.cols; x++) {
        if (this.grid[rowStart + x] !== 0) {
          hasBlock = true;
          break;
        }
      }
      if (!hasBlock) {
        bottom -= 1;
        continue;
      }
      this.grid.splice(rowStart, this.cols);
      this.itemGrid.splice(rowStart, this.cols);
      this.rowSenders.splice(bottom, 1);
      this.grid.unshift(...new Array<number>(this.cols).fill(0));
      this.itemGrid.unshift(...new Array<number>(this.cols).fill(0));
      this.rowSenders.unshift("");
      sweptRows += 1;
      // Keep `bottom` index at same slot since rows shifted down by 1
    }

    if (sweptRows > 0) {
      this.boardEpoch += 1;
    }
    return { sweptRows };
  }

  static swapBoards(
    a: BoardEngine,
    b: BoardEngine,
    safetyClearRows = SWAP_SAFETY_CLEAR_ROWS,
  ): void {
    const tmpGrid = a.grid;
    const tmpItemGrid = a.itemGrid;
    const tmpSenders = a.rowSenders;

    a.grid = b.grid;
    a.itemGrid = b.itemGrid;
    a.rowSenders = b.rowSenders;

    b.grid = tmpGrid;
    b.itemGrid = tmpItemGrid;
    b.rowSenders = tmpSenders;

    const clearTopSafety = (eng: BoardEngine): void => {
      const clearRows = Math.min(eng.totalRows, HIDDEN_ROWS + Math.max(0, safetyClearRows | 0));
      for (let y = 0; y < clearRows; y++) {
        const rowStart = y * eng.cols;
        for (let x = 0; x < eng.cols; x++) {
          eng.grid[rowStart + x] = 0;
          eng.itemGrid[rowStart + x] = 0;
        }
        eng.rowSenders[y] = "";
      }
      eng.boardEpoch += 1;
      if (eng.alive) {
        const pieceType = eng.active?.type ?? null;
        if (pieceType) {
          eng.spawnPieceOfType(pieceType);
        } else {
          eng.spawnNextPiece();
        }
      }
    };

    clearTopSafety(a);
    clearTopSafety(b);
  }

  riseReadyGarbage(nowMs: number): { risenRows: number; overflowed: boolean } {
    let risenRows = 0;
    let overflowed = false;
    const maxRise = MAPS[this.mapId].maxGarbageRisePerLock;

    while (risenRows < maxRise && this.pendingGarbage.length > 0) {
      const head = this.pendingGarbage[0];
      if (head.readyAt > nowMs) break;

      const gapCol =
        head.gapCols.length > 0
          ? head.gapCols.shift()!
          : Math.floor(this.cols / 2);

      // Check if top row of hidden buffer has blocks that would be pushed out
      for (let x = 0; x < this.cols; x++) {
        if (this.grid[x] !== 0) {
          overflowed = true;
          break;
        }
      }

      // Shift grid, itemGrid, and rowSenders up by 1 row
      this.grid.splice(0, this.cols);
      this.itemGrid.splice(0, this.cols);
      this.rowSenders.shift();

      const cellValue = GARBAGE_CELL_BASE + (head.senderColorIndex % 8);
      for (let x = 0; x < this.cols; x++) {
        this.grid.push(x === gapCol ? 0 : cellValue);
        this.itemGrid.push(0);
      }
      this.rowSenders.push(head.senderName);

      head.rows -= 1;
      risenRows += 1;

      if (head.rows <= 0) {
        this.pendingGarbage.shift();
      }
    }

    return { risenRows, overflowed };
  }

  queueGarbage(entry: PendingGarbageEntry): void {
    this.pendingGarbage.push({
      ...entry,
      gapCols: [...entry.gapCols],
    });
  }

  getTotalPendingGarbage(): number {
    let total = 0;
    for (const entry of this.pendingGarbage) {
      total += entry.rows;
    }
    return total;
  }

  /**
   * Authoritatively validates and applies a client-reported piece lock.
   * Returns ok=false if the client's pieceIndex/pose does not match the server's state
   * (e.g., race with rising garbage or tampered message), so caller should send board_sync.
   */
  applyAuthoritativeLock(
    payload: AuthoritativeLockPayload,
    nowMs: number,
    isSolo: boolean,
    opts?: AuthoritativeLockOptions,
  ): { ok: boolean; result?: LockResult; reason?: string } {
    if (!this.alive || !this.active) {
      return { ok: false, reason: "not-alive" };
    }

    if (payload.boardEpoch !== undefined && payload.boardEpoch !== this.boardEpoch) {
      return { ok: false, reason: "stale-epoch" };
    }

    if (payload.usedHold && opts?.holdLocked) {
      return { ok: false, reason: "hold-locked" };
    }

    // Save snapshot so we can roll back cleanly if validation fails
    const backup = this.serializeSnapshot();

    if (payload.usedHold) {
      const heldOk = this.holdPiece(opts?.holdLocked ?? false);
      if (!heldOk || !this.active) {
        this.loadSnapshot(backup);
        return { ok: false, reason: "invalid-hold" };
      }
    }

    if (this.pieceIndex !== payload.pieceIndex) {
      this.loadSnapshot(backup);
      return { ok: false, reason: "piece-index-mismatch" };
    }

    if (this.active.type !== payload.type) {
      this.loadSnapshot(backup);
      return { ok: false, reason: "piece-type-mismatch" };
    }

    if (!this.canPlace(payload.type, payload.x, payload.y, payload.rot)) {
      this.loadSnapshot(backup);
      return { ok: false, reason: "collision" };
    }

    // Must be resting on a surface or floor
    if (this.canPlace(payload.type, payload.x, payload.y + 1, payload.rot)) {
      this.loadSnapshot(backup);
      return { ok: false, reason: "not-grounded" };
    }

    this.active.x = payload.x;
    this.active.y = payload.y;
    this.active.rot = payload.rot;
    this.active.lastActionWasRotation = payload.lastActionWasRotation;
    this.active.lastKickIndex = payload.lastKickIndex;
    this.active.softDropCells = Math.max(0, Math.min(this.totalRows, payload.softDropCells | 0));

    const safeHardDropDist = Math.max(0, Math.min(this.totalRows, payload.hardDropDist | 0));
    const result = this.lockActivePiece(nowMs, isSolo, safeHardDropDist);
    return { ok: true, result };
  }

  encodeVisibleBoard(): string {
    const startRow = HIDDEN_ROWS;
    const chars: string[] = [];
    for (let y = startRow; y < this.totalRows; y++) {
      const rowOffset = y * this.cols;
      for (let x = 0; x < this.cols; x++) {
        const val = this.grid[rowOffset + x];
        if (val === 0) {
          chars.push(".");
        } else if (val >= GARBAGE_CELL_BASE && val < GARBAGE_CELL_BASE + 8) {
          chars.push(String(val - GARBAGE_CELL_BASE));
        } else {
          chars.push(CELL_TO_PIECE[val] ?? ".");
        }
      }
    }
    return chars.join("");
  }

  serializeSnapshot(): BoardSnapshot {
    return {
      mapId: this.mapId,
      difficultyId: this.difficultyId,
      seed: this.seed,
      grid: [...this.grid],
      itemGrid: [...this.itemGrid],
      rowSenders: [...this.rowSenders],
      boardEpoch: this.boardEpoch,
      pieceIndex: this.pieceIndex,
      active: this.active ? { ...this.active } : null,
      hold: this.hold,
      canHold: this.canHold,
      alive: this.alive,
      b2bActive: this.b2bActive,
      comboCount: this.comboCount,
      score: this.score,
      linesCleared: this.linesCleared,
      rowsSent: this.rowsSent,
      quads: this.quads,
      tSpins: this.tSpins,
      elapsedMatchMs: this.elapsedMatchMs,
      pendingGarbage: this.pendingGarbage.map((g) => ({ ...g, gapCols: [...g.gapCols] })),
    };
  }

  loadSnapshot(snap: BoardSnapshot): void {
    this.grid = [...snap.grid];
    this.itemGrid =
      Array.isArray(snap.itemGrid) && snap.itemGrid.length === this.cols * this.totalRows
        ? [...snap.itemGrid]
        : new Array<number>(this.cols * this.totalRows).fill(0);
    this.rowSenders = [...snap.rowSenders];
    this.boardEpoch = typeof snap.boardEpoch === "number" ? snap.boardEpoch : 0;
    this.pieceIndex = snap.pieceIndex;
    this.active = snap.active ? { ...snap.active } : null;
    this.hold = snap.hold;
    this.canHold = snap.canHold;
    this.alive = snap.alive;
    this.b2bActive = snap.b2bActive;
    this.comboCount = snap.comboCount;
    this.score = snap.score;
    this.linesCleared = snap.linesCleared;
    this.rowsSent = snap.rowsSent;
    this.quads = snap.quads;
    this.tSpins = snap.tSpins;
    this.elapsedMatchMs = snap.elapsedMatchMs;
    this.pendingGarbage = snap.pendingGarbage.map((g) => ({ ...g, gapCols: [...g.gapCols] }));
  }

  static decodeCellChar(ch: string): { kind: "empty" | "piece" | "garbage"; piece?: PieceType; colorIndex?: number } {
    if (ch === ".") return { kind: "empty" };
    if (ch >= "0" && ch <= "7") {
      return { kind: "garbage", colorIndex: ch.charCodeAt(0) - 48 };
    }
    if (
      ch === "I" || ch === "O" || ch === "T" ||
      ch === "S" || ch === "Z" || ch === "J" || ch === "L"
    ) {
      return { kind: "piece", piece: ch };
    }
    return { kind: "empty" };
  }
}

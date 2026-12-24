import {
  BoardEngine,
  HIDDEN_ROWS,
  POWERUPS,
  getAmplifiedPowerUpParams,
  getPieceCells,
  getSpawnPosition,
  isPowerUpId,
  type DifficultyId,
  type EffectModifiers,
  type LockResult,
  type MapId,
  type PieceType,
  type PowerUpId,
  type RotationState,
} from "@block-brawl/shared";

export interface BotSkillProfile {
  stepIntervalMs: number;
  postPlanDelayMs: number;
  dropChancePerStep: number;
  mistakeRate: number;
  useHoldChance: number;
  powerUpDelayMinMs: number;
  powerUpDelayMaxMs: number;
  swapClutchChance: number;
  itemClearBonus: number;
  quadBonus: number;
}

export const BOT_SKILL_PROFILES: Record<DifficultyId, BotSkillProfile> = {
  easy: {
    stepIntervalMs: 260,
    postPlanDelayMs: 350,
    dropChancePerStep: 0.35,
    mistakeRate: 0.28,
    useHoldChance: 0.2,
    powerUpDelayMinMs: 1800,
    powerUpDelayMaxMs: 3200,
    swapClutchChance: 0.35,
    itemClearBonus: 4.5,
    quadBonus: 1.5,
  },
  normal: {
    stepIntervalMs: 130,
    postPlanDelayMs: 160,
    dropChancePerStep: 0.65,
    mistakeRate: 0.1,
    useHoldChance: 0.75,
    powerUpDelayMinMs: 900,
    powerUpDelayMaxMs: 1600,
    swapClutchChance: 0.7,
    itemClearBonus: 7.5,
    quadBonus: 4.5,
  },
  hard: {
    stepIntervalMs: 65,
    postPlanDelayMs: 60,
    dropChancePerStep: 0.95,
    mistakeRate: 0.02,
    useHoldChance: 1.0,
    powerUpDelayMinMs: 350,
    powerUpDelayMaxMs: 750,
    swapClutchChance: 0.92,
    itemClearBonus: 9.0,
    quadBonus: 7.0,
  },
};

export interface BotPlacement {
  useHold: boolean;
  type: PieceType;
  targetX: number;
  targetRot: RotationState;
  landingY: number;
  score: number;
}

export interface BotPlacementOptions {
  holdLocked?: boolean;
  isFogged?: boolean;
  rng?: () => number;
  mistakeBoost?: number;
}

export interface BotPowerUpPlayerRef {
  heldPowerUp: string;
  pendingPowerUp: string;
  pendingPowerUpExpiresAt: number;
  swapTelegraphEndsAt: number;
  activeEffects: Iterable<{ id: string; expiresAt: number }>;
}

export type BotPowerUpDecision =
  | { action: "use" }
  | { action: "replace"; accept: boolean }
  | null;

const POWERUP_PRIORITY: Record<PowerUpId, number> = {
  shield: 95,
  swap: 90,
  sweep: 80,
  surge: 72,
  mirror: 68,
  fog: 62,
  hold_lock: 55,
  slowmo: 45,
};

function getUniqueRotations(type: PieceType): RotationState[] {
  if (type === "O") return [0];
  if (type === "I" || type === "S" || type === "Z") return [0, 1];
  return [0, 1, 2, 3];
}

function canShiftHorizontallyAtSpawn(
  engine: BoardEngine,
  type: PieceType,
  spawnX: number,
  spawnY: number,
  targetX: number,
  rot: RotationState,
): boolean {
  if (!engine.canPlace(type, spawnX, spawnY, rot)) return false;
  const step = targetX >= spawnX ? 1 : -1;
  for (let x = spawnX; x !== targetX; x += step) {
    if (!engine.canPlace(type, x + step, spawnY, rot)) return false;
  }
  return true;
}

function evaluateBoardPlacement(
  engine: BoardEngine,
  type: PieceType,
  x: number,
  y: number,
  rot: RotationState,
  profile: BotSkillProfile,
  pendingGarbage: number,
): number {
  const cols = engine.cols;
  const totalRows = engine.totalRows;
  const visRows = engine.visibleRows;
  const cells = getPieceCells(type, x, y, rot);

  // Track which cells are added by this piece using small numeric keys
  const added = new Set<number>();
  let minPlacedY = totalRows;
  let maxPlacedY = 0;
  for (const [cx, cy] of cells) {
    added.add(cy * cols + cx);
    if (cy < minPlacedY) minPlacedY = cy;
    if (cy > maxPlacedY) maxPlacedY = cy;
  }

  // Detect full rows & glowing items cleared without copying the whole grid
  let linesCleared = 0;
  let itemsCleared = 0;
  const clearedSet = new Set<number>();
  for (let r = Math.max(0, minPlacedY); r <= Math.min(totalRows - 1, maxPlacedY); r++) {
    let full = true;
    const rowStart = r * cols;
    for (let c = 0; c < cols; c++) {
      const idx = rowStart + c;
      if (engine.grid[idx] === 0 && !added.has(idx)) {
        full = false;
        break;
      }
    }
    if (full) {
      linesCleared += 1;
      clearedSet.add(r);
      for (let c = 0; c < cols; c++) {
        if (engine.itemGrid[rowStart + c] !== 0) {
          itemsCleared += 1;
        }
      }
    }
  }

  // Compute column heights & holes after removing full rows (virtual scan bottom-to-top)
  let aggregateHeight = 0;
  let holes = 0;
  let bumpiness = 0;
  let prevHeight = -1;
  let maxHeight = 0;

  for (let c = 0; c < cols; c++) {
    let colHeight = 0;
    let seenBlock = false;
    let virtualRow = 0;
    for (let r = totalRows - 1; r >= 0; r--) {
      if (clearedSet.has(r)) continue;
      const idx = r * cols + c;
      const filled = engine.grid[idx] !== 0 || added.has(idx);
      if (filled) {
        colHeight = virtualRow + 1;
        seenBlock = true;
      }
      virtualRow += 1;
    }

    // Re-scan top-down for holes underneath highest filled cell in column
    let foundTop = false;
    for (let r = 0; r < totalRows; r++) {
      if (clearedSet.has(r)) continue;
      const idx = r * cols + c;
      const filled = engine.grid[idx] !== 0 || added.has(idx);
      if (filled) {
        foundTop = true;
      } else if (foundTop) {
        holes += 1;
      }
    }

    if (seenBlock && colHeight > maxHeight) maxHeight = colHeight;
    aggregateHeight += colHeight;
    if (prevHeight >= 0) {
      bumpiness += Math.abs(colHeight - prevHeight);
    }
    prevHeight = colHeight;
  }

  // Scale height penalties cleanly for Tall/Ultra Tall & Wide/Ultra Wide
  const widthScale = 10 / Math.max(10, cols);
  const heightScale = 20 / Math.max(20, visRows);
  const dangerUrgency = pendingGarbage > 0 || maxHeight > visRows * 0.65 ? 1.8 : 1.0;

  let lineReward = 0;
  if (linesCleared === 1) lineReward = 1.6 * dangerUrgency;
  else if (linesCleared === 2) lineReward = 4.2 * dangerUrgency;
  else if (linesCleared === 3) lineReward = 7.8 * dangerUrgency;
  else if (linesCleared >= 4) lineReward = (10.5 + profile.quadBonus) * dangerUrgency;

  const landingHeight = Math.max(0, totalRows - minPlacedY - linesCleared);

  // Subtle top-out avoidance when stack nears spawn zone
  const topOutPenalty = minPlacedY < HIDDEN_ROWS + 1 && linesCleared === 0 ? 18 : 0;

  return (
    lineReward +
    itemsCleared * profile.itemClearBonus -
    aggregateHeight * 0.51 * widthScale * heightScale -
    holes * 3.8 * widthScale -
    bumpiness * 0.32 * widthScale -
    landingHeight * 0.22 * heightScale -
    topOutPenalty
  );
}

function collectPlacementsForPiece(
  engine: BoardEngine,
  type: PieceType,
  useHold: boolean,
  profile: BotSkillProfile,
  pendingGarbage: number,
  out: BotPlacement[],
): void {
  const spawn = getSpawnPosition(type, engine.cols);
  const rots = getUniqueRotations(type);

  for (const rot of rots) {
    // Allow trying standard spawn x..edges within board bounds
    const minX = -3;
    const maxX = engine.cols + 1;
    for (let x = minX; x <= maxX; x++) {
      if (!canShiftHorizontallyAtSpawn(engine, type, spawn.x, spawn.y, x, rot)) {
        continue;
      }
      let y = spawn.y;
      while (engine.canPlace(type, x, y + 1, rot)) {
        y += 1;
      }
      const score = evaluateBoardPlacement(engine, type, x, y, rot, profile, pendingGarbage);
      out.push({ useHold, type, targetX: x, targetRot: rot, landingY: y, score });
    }
  }
}

export function chooseBestBotPlacement(
  engine: BoardEngine,
  difficulty: DifficultyId,
  opts: BotPlacementOptions = {},
): BotPlacement | null {
  if (!engine.alive || !engine.active) return null;
  const profile = BOT_SKILL_PROFILES[difficulty] ?? BOT_SKILL_PROFILES.normal;
  const rng = opts.rng ?? Math.random;
  const pendingGarbage = engine.getTotalPendingGarbage();
  const candidates: BotPlacement[] = [];

  collectPlacementsForPiece(engine, engine.active.type, false, profile, pendingGarbage, candidates);

  // Also consider Hold piece if allowed and not fogged/locked
  if (engine.canHold && !opts.holdLocked && !opts.isFogged && rng() <= profile.useHoldChance) {
    const altType = engine.hold ?? engine.peekNext(1)[0] ?? null;
    if (altType && altType !== engine.active.type) {
      collectPlacementsForPiece(engine, altType, true, profile, pendingGarbage, candidates);
    }
  }

  if (candidates.length === 0) return null;
  candidates.sort((a, b) => b.score - a.score);

  const effMistake = Math.min(0.65, profile.mistakeRate + (opts.mistakeBoost ?? 0));
  if (candidates.length >= 2 && rng() < effMistake) {
    const topK = Math.min(3, candidates.length);
    return candidates[1 + Math.floor(rng() * (topK - 1))];
  }
  return candidates[0];
}

export function getEngineStackHeight(engine: BoardEngine): number {
  for (let r = 0; r < engine.totalRows; r++) {
    const rowStart = r * engine.cols;
    for (let c = 0; c < engine.cols; c++) {
      if (engine.grid[rowStart + c] !== 0) {
        return engine.totalRows - r;
      }
    }
  }
  return 0;
}

export class BotController {
  readonly difficulty: DifficultyId;
  readonly profile: BotSkillProfile;
  private rng: () => number;

  private plan: BotPlacement | null = null;
  private plannedPieceIndex = -1;
  private plannedBoardEpoch = -1;
  private stepAccumMs = 0;
  private holdApplied = false;
  private readyToDropAt = 0;

  private heldSeenAt = 0;
  private heldSeenId = "";
  private heldActDelayMs = 0;
  private offerSeenAt = 0;
  private offerSeenId = "";
  private offerActDelayMs = 0;

  constructor(difficulty: DifficultyId, rng: () => number = Math.random) {
    this.difficulty = difficulty;
    this.profile = BOT_SKILL_PROFILES[difficulty] ?? BOT_SKILL_PROFILES.normal;
    this.rng = rng;
  }

  clearPlan(): void {
    this.plan = null;
    this.plannedPieceIndex = -1;
    this.plannedBoardEpoch = -1;
    this.holdApplied = false;
    this.readyToDropAt = 0;
  }

  private randomRange(minMs: number, maxMs: number): number {
    return minMs + Math.round(this.rng() * Math.max(0, maxMs - minMs));
  }

  tick(
    engine: BoardEngine,
    dtMs: number,
    nowMs: number,
    isSolo: boolean,
    mods: EffectModifiers,
  ): { locked?: LockResult; moved: boolean } {
    if (!engine.alive || !engine.active) return { moved: false };
    engine.elapsedMatchMs += dtMs;

    // Re-plan whenever a new piece spawns or the board epoch changes (swap/sweep/garbage)
    if (
      !this.plan ||
      this.plannedPieceIndex !== engine.pieceIndex ||
      this.plannedBoardEpoch !== engine.boardEpoch
    ) {
      this.plan = chooseBestBotPlacement(engine, this.difficulty, {
        holdLocked: mods.lockHold,
        isFogged: mods.hidePreview,
        rng: this.rng,
        mistakeBoost: (mods.gravityMultiplier > 1 ? 0.14 : 0) + (mods.hidePreview ? 0.12 : 0),
      });
      this.plannedPieceIndex = engine.pieceIndex;
      this.plannedBoardEpoch = engine.boardEpoch;
      this.holdApplied = false;
      this.readyToDropAt = nowMs + this.profile.postPlanDelayMs;
    }

    const mult = Math.max(0.35, Math.min(2.5, mods.gravityMultiplier || 1));
    const mirrorPenalty = mods.mirrorLateral ? 1.5 : 1;
    const stepMs = (this.profile.stepIntervalMs / mult) * mirrorPenalty;
    this.stepAccumMs += dtMs;

    let moved = false;
    if (this.stepAccumMs >= stepMs) {
      this.stepAccumMs -= stepMs;
      if (this.stepAccumMs > stepMs) this.stepAccumMs = 0;

      if (this.plan) {
        // Apply hold swap once if planned and allowed
        if (this.plan.useHold && !this.holdApplied) {
          this.holdApplied = true;
          if (!mods.lockHold && engine.holdPiece(false)) {
            this.plannedPieceIndex = engine.pieceIndex;
            moved = true;
            return { moved };
          }
          // Hold failed (e.g. locked mid-step) -> re-plan immediately without hold
          this.plan = chooseBestBotPlacement(engine, this.difficulty, {
            holdLocked: true,
            isFogged: mods.hidePreview,
            rng: this.rng,
          });
          this.plannedPieceIndex = engine.pieceIndex;
        }

        if (engine.active && this.plan) {
          // Rotate one step toward target orientation
          if (engine.active.rot !== this.plan.targetRot) {
            const diff = (this.plan.targetRot - engine.active.rot + 4) % 4;
            const dir: 1 | -1 = diff === 3 ? -1 : 1;
            if (engine.rotate(dir)) {
              moved = true;
            } else {
              // Blocked rotation — fall back to dropping safely
              const locked = engine.hardDrop(nowMs, isSolo);
              this.clearPlan();
              return { locked: locked ?? undefined, moved: true };
            }
          } else if (engine.active.x !== this.plan.targetX) {
            const dx = this.plan.targetX > engine.active.x ? 1 : -1;
            if (mods.mirrorLateral && this.rng() < 0.25) {
              // Occasional harmless fumble when hit by Mirror Controls
              if (engine.move(-dx, 0)) moved = true;
            } else if (engine.move(dx, 0)) {
              moved = true;
            } else {
              // Path blocked (e.g. garbage rose) — drop immediately
              const locked = engine.hardDrop(nowMs, isSolo);
              this.clearPlan();
              return { locked: locked ?? undefined, moved: true };
            }
          } else if (nowMs >= this.readyToDropAt && this.rng() <= this.profile.dropChancePerStep) {
            const locked = engine.hardDrop(nowMs, isSolo);
            this.clearPlan();
            return { locked: locked ?? undefined, moved: true };
          }
        }
      }
    }

    // Advance gravity & lock delay normally so bots fall & top out authentically
    const gStep = engine.tick(dtMs, nowMs, isSolo, false, mods.gravityMultiplier);
    if (gStep.locked) {
      this.clearPlan();
      return { locked: gStep.locked, moved: true };
    }
    return { moved: moved || gStep.movedDown };
  }

  decidePowerUpAction(
    player: BotPowerUpPlayerRef,
    engine: BoardEngine,
    nowMs: number,
    mapId: MapId,
  ): BotPowerUpDecision {
    // 1. Decide on 2nd-item Swap Offer
    if (player.pendingPowerUp && isPowerUpId(player.pendingPowerUp)) {
      if (this.offerSeenId !== player.pendingPowerUp) {
        this.offerSeenId = player.pendingPowerUp;
        this.offerSeenAt = nowMs;
        this.offerActDelayMs = this.randomRange(450, 850);
      }
      if (nowMs - this.offerSeenAt >= this.offerActDelayMs) {
        const curId = isPowerUpId(player.heldPowerUp) ? player.heldPowerUp : null;
        const offeredId = player.pendingPowerUp;
        const curScore = curId ? POWERUPS[curId] ? POWERUP_PRIORITY[curId] : 0 : 0;
        const offScore = POWERUP_PRIORITY[offeredId];
        this.offerSeenId = "";
        this.offerSeenAt = 0;
        return { action: "replace", accept: offScore > curScore };
      }
    } else {
      this.offerSeenId = "";
      this.offerSeenAt = 0;
    }

    // 2. Decide on Held Power-Up
    if (!player.heldPowerUp || !isPowerUpId(player.heldPowerUp)) {
      this.heldSeenId = "";
      this.heldSeenAt = 0;
      return null;
    }
    const id = player.heldPowerUp;
    if (this.heldSeenId !== id) {
      this.heldSeenId = id;
      this.heldSeenAt = nowMs;
      this.heldActDelayMs = this.randomRange(
        this.profile.powerUpDelayMinMs,
        this.profile.powerUpDelayMaxMs,
      );
    }

    const amp = getAmplifiedPowerUpParams(mapId);
    const stackH = getEngineStackHeight(engine);
    const hasSurge = (() => {
      for (const eff of player.activeEffects) {
        if (eff.id === "surge" && eff.expiresAt > nowMs) return true;
      }
      return false;
    })();

    // Reactive defenses
    if (id === "shield") {
      const incomingSwap = player.swapTelegraphEndsAt > nowMs;
      const freshGarbage = engine.pendingGarbage.some((g) => nowMs - g.createdAt <= 250);
      if (incomingSwap && this.rng() <= this.profile.swapClutchChance) {
        this.heldSeenId = "";
        return { action: "use" };
      }
      if (freshGarbage && stackH >= 4) {
        this.heldSeenId = "";
        return { action: "use" };
      }
      if (nowMs - this.heldSeenAt >= this.heldActDelayMs) {
        this.heldSeenId = "";
        return { action: "use" };
      }
      return null;
    }

    if (id === "sweep") {
      const minHeight = amp.isUltra ? 6 : 4;
      if (stackH >= minHeight && nowMs - this.heldSeenAt >= Math.min(350, this.heldActDelayMs)) {
        this.heldSeenId = "";
        return { action: "use" };
      }
      if (stackH >= 2 && nowMs - this.heldSeenAt >= this.heldActDelayMs * 2) {
        this.heldSeenId = "";
        return { action: "use" };
      }
      return null;
    }

    if (id === "slowmo" && hasSurge) {
      this.heldSeenId = "";
      return { action: "use" };
    }

    if (nowMs - this.heldSeenAt >= this.heldActDelayMs) {
      this.heldSeenId = "";
      return { action: "use" };
    }
    return null;
  }
}

import type { ClearKind, PendingGarbageEntry } from "./types.js";

export const BASE_ATTACK: Record<ClearKind, number> = {
  none: 0,
  single: 0,
  double: 1,
  triple: 2,
  quad: 4,
  "tspin-zero": 0,
  "tspin-single": 2,
  "tspin-double": 4,
  "tspin-triple": 6,
  "tspin-mini-zero": 0,
  "tspin-mini-single": 0,
  "tspin-mini-double": 1,
};

export const BASE_SCORE: Record<ClearKind, number> = {
  none: 0,
  single: 100,
  double: 300,
  triple: 500,
  quad: 800,
  "tspin-zero": 400,
  "tspin-single": 800,
  "tspin-double": 1200,
  "tspin-triple": 1600,
  "tspin-mini-zero": 100,
  "tspin-mini-single": 200,
  "tspin-mini-double": 400,
};

export function isDifficultClear(clearKind: ClearKind): boolean {
  return (
    clearKind === "quad" ||
    clearKind === "tspin-single" ||
    clearKind === "tspin-double" ||
    clearKind === "tspin-triple" ||
    clearKind === "tspin-mini-single" ||
    clearKind === "tspin-mini-double"
  );
}

/**
 * Combo bonus table per PRD:
 * 3rd–4th clear: +1
 * 5th–6th clear: +2
 * 7th–8th clear: +3
 * 9th+ clear: +4
 */
export function getComboBonus(comboCount: number): number {
  if (comboCount <= 2) return 0;
  if (comboCount <= 4) return 1;
  if (comboCount <= 6) return 2;
  if (comboCount <= 8) return 3;
  return 4;
}

export function getClearLabel(clearKind: ClearKind): string {
  switch (clearKind) {
    case "single": return "Single";
    case "double": return "Double";
    case "triple": return "Triple";
    case "quad": return "Quad";
    case "tspin-zero": return "T-Spin";
    case "tspin-single": return "T-Spin Single";
    case "tspin-double": return "T-Spin Double";
    case "tspin-triple": return "T-Spin Triple";
    case "tspin-mini-zero": return "T-Spin Mini";
    case "tspin-mini-single": return "T-Spin Mini Single";
    case "tspin-mini-double": return "T-Spin Mini Double";
    default: return "";
  }
}

export function resolveClearKind(
  linesCleared: number,
  tSpinStatus: "none" | "mini" | "full",
): ClearKind {
  if (tSpinStatus === "full") {
    if (linesCleared === 0) return "tspin-zero";
    if (linesCleared === 1) return "tspin-single";
    if (linesCleared === 2) return "tspin-double";
    return "tspin-triple";
  }
  if (tSpinStatus === "mini") {
    if (linesCleared === 0) return "tspin-mini-zero";
    if (linesCleared === 1) return "tspin-mini-single";
    return "tspin-mini-double";
  }
  if (linesCleared === 1) return "single";
  if (linesCleared === 2) return "double";
  if (linesCleared === 3) return "triple";
  if (linesCleared >= 4) return "quad";
  return "none";
}

export interface AttackCalculationInput {
  clearKind: ClearKind;
  linesCleared: number;
  wasB2B: boolean;
  comboCount: number;
  isPerfectClear: boolean;
  attackMultiplier?: number;
  ultraSingleAttack?: boolean;
}

export interface AttackCalculationOutput {
  rawAttack: number;
  isDifficult: boolean;
  isB2BApplied: boolean;
  nextB2B: boolean;
  comboBonus: number;
  perfectClearBonus: number;
  scoreDelta: number;
}

export function calculateAttack(input: AttackCalculationInput): AttackCalculationOutput {
  const {
    clearKind,
    linesCleared,
    wasB2B,
    comboCount,
    isPerfectClear,
    attackMultiplier = 1,
    ultraSingleAttack = false,
  } = input;
  const difficult = isDifficultClear(clearKind);

  if (linesCleared === 0) {
    return {
      rawAttack: 0,
      isDifficult: false,
      isB2BApplied: false,
      // Zero-line locks (including T-Spin Zero) preserve B2B state
      nextB2B: wasB2B,
      comboBonus: 0,
      perfectClearBonus: 0,
      scoreDelta: BASE_SCORE[clearKind],
    };
  }

  const isB2BApplied = difficult && wasB2B;
  const comboBonus = getComboBonus(comboCount);
  const perfectClearBonus = isPerfectClear ? 10 : 0;
  let rawAttack =
    BASE_ATTACK[clearKind] +
    (isB2BApplied ? 1 : 0) +
    comboBonus +
    perfectClearBonus;

  if (ultraSingleAttack && rawAttack === 0) {
    rawAttack = 1;
  } else if (attackMultiplier && attackMultiplier !== 1 && rawAttack > 0) {
    rawAttack = Math.ceil(rawAttack * attackMultiplier);
  }

  let scoreDelta = BASE_SCORE[clearKind];
  if (isB2BApplied) scoreDelta = Math.round(scoreDelta * 1.5);
  if (comboCount > 1) scoreDelta += 50 * (comboCount - 1);
  if (isPerfectClear) scoreDelta += 2000;

  return {
    rawAttack,
    isDifficult: difficult,
    isB2BApplied,
    nextB2B: difficult,
    comboBonus,
    perfectClearBonus,
    scoreDelta,
  };
}

export function cancelPendingGarbage(
  queue: readonly PendingGarbageEntry[],
  rawAttack: number,
): { remainingQueue: PendingGarbageEntry[]; cancelled: number; netAttack: number } {
  if (rawAttack <= 0 || queue.length === 0) {
    return {
      remainingQueue: queue.map((e) => ({ ...e, gapCols: [...e.gapCols] })),
      cancelled: 0,
      netAttack: Math.max(0, rawAttack),
    };
  }

  let remainingAttack = rawAttack;
  let cancelled = 0;
  const remainingQueue: PendingGarbageEntry[] = [];

  for (const entry of queue) {
    if (remainingAttack <= 0) {
      remainingQueue.push({ ...entry, gapCols: [...entry.gapCols] });
      continue;
    }
    if (entry.rows <= remainingAttack) {
      cancelled += entry.rows;
      remainingAttack -= entry.rows;
    } else {
      const keep = entry.rows - remainingAttack;
      cancelled += remainingAttack;
      remainingQueue.push({
        ...entry,
        rows: keep,
        gapCols: entry.gapCols.slice(remainingAttack),
      });
      remainingAttack = 0;
    }
  }

  return {
    remainingQueue,
    cancelled,
    netAttack: remainingAttack,
  };
}

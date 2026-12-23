import { HIDDEN_ROWS } from "./constants.js";
import type { PieceType, RotationState } from "./types.js";

export type CellOffset = readonly [dx: number, dy: number];

/**
 * Super Rotation System (SRS) shapes in screen coordinates (+x right, +y down).
 * Rotation states: 0 = spawn (North), 1 = East, 2 = South, 3 = West.
 */
export const PIECE_SHAPES: Record<PieceType, Record<RotationState, readonly CellOffset[]>> = {
  I: {
    0: [[0, 1], [1, 1], [2, 1], [3, 1]],
    1: [[2, 0], [2, 1], [2, 2], [2, 3]],
    2: [[0, 2], [1, 2], [2, 2], [3, 2]],
    3: [[1, 0], [1, 1], [1, 2], [1, 3]],
  },
  O: {
    0: [[0, 0], [1, 0], [0, 1], [1, 1]],
    1: [[0, 0], [1, 0], [0, 1], [1, 1]],
    2: [[0, 0], [1, 0], [0, 1], [1, 1]],
    3: [[0, 0], [1, 0], [0, 1], [1, 1]],
  },
  T: {
    0: [[1, 0], [0, 1], [1, 1], [2, 1]],
    1: [[1, 0], [1, 1], [2, 1], [1, 2]],
    2: [[0, 1], [1, 1], [2, 1], [1, 2]],
    3: [[1, 0], [0, 1], [1, 1], [1, 2]],
  },
  S: {
    0: [[1, 0], [2, 0], [0, 1], [1, 1]],
    1: [[1, 0], [1, 1], [2, 1], [2, 2]],
    2: [[1, 1], [2, 1], [0, 2], [1, 2]],
    3: [[0, 0], [0, 1], [1, 1], [1, 2]],
  },
  Z: {
    0: [[0, 0], [1, 0], [1, 1], [2, 1]],
    1: [[2, 0], [1, 1], [2, 1], [1, 2]],
    2: [[0, 1], [1, 1], [1, 2], [2, 2]],
    3: [[1, 0], [0, 1], [1, 1], [0, 2]],
  },
  J: {
    0: [[0, 0], [0, 1], [1, 1], [2, 1]],
    1: [[1, 0], [2, 0], [1, 1], [1, 2]],
    2: [[0, 1], [1, 1], [2, 1], [2, 2]],
    3: [[1, 0], [1, 1], [0, 2], [1, 2]],
  },
  L: {
    0: [[2, 0], [0, 1], [1, 1], [2, 1]],
    1: [[1, 0], [1, 1], [1, 2], [2, 2]],
    2: [[0, 1], [1, 1], [2, 1], [0, 2]],
    3: [[0, 0], [1, 0], [1, 1], [1, 2]],
  },
};

/**
 * Standard SRS wall kick tables converted to screen coordinates (+x right, +y down).
 * Guideline dy values are negated so positive kick dy moves down.
 */
export const JLSTZ_KICKS: Record<string, readonly CellOffset[]> = {
  "0>1": [[0, 0], [-1, 0], [-1, -1], [0, 2], [-1, 2]],
  "1>0": [[0, 0], [1, 0], [1, 1], [0, -2], [1, -2]],
  "1>2": [[0, 0], [1, 0], [1, 1], [0, -2], [1, -2]],
  "2>1": [[0, 0], [-1, 0], [-1, -1], [0, 2], [-1, 2]],
  "2>3": [[0, 0], [1, 0], [1, -1], [0, 2], [1, 2]],
  "3>2": [[0, 0], [-1, 0], [-1, 1], [0, -2], [-1, -2]],
  "3>0": [[0, 0], [-1, 0], [-1, 1], [0, -2], [-1, -2]],
  "0>3": [[0, 0], [1, 0], [1, -1], [0, 2], [1, 2]],
};

export const I_KICKS: Record<string, readonly CellOffset[]> = {
  "0>1": [[0, 0], [-2, 0], [1, 0], [-2, 1], [1, -2]],
  "1>0": [[0, 0], [2, 0], [-1, 0], [2, -1], [-1, 2]],
  "1>2": [[0, 0], [-1, 0], [2, 0], [-1, -2], [2, 1]],
  "2>1": [[0, 0], [1, 0], [-2, 0], [1, 2], [-2, -1]],
  "2>3": [[0, 0], [2, 0], [-1, 0], [2, -1], [-1, 2]],
  "3>2": [[0, 0], [-2, 0], [1, 0], [-2, 1], [1, -2]],
  "3>0": [[0, 0], [1, 0], [-2, 0], [1, 2], [-2, -1]],
  "0>3": [[0, 0], [-1, 0], [2, 0], [-1, -2], [2, 1]],
};

const O_KICKS: readonly CellOffset[] = [[0, 0]];

export function getKickTests(
  type: PieceType,
  from: RotationState,
  to: RotationState,
): readonly CellOffset[] {
  if (type === "O") return O_KICKS;
  const key = `${from}>${to}`;
  if (type === "I") return I_KICKS[key] ?? O_KICKS;
  return JLSTZ_KICKS[key] ?? O_KICKS;
}

export function rotateState(rot: RotationState, dir: 1 | -1): RotationState {
  return (((rot + dir) % 4) + 4) % 4 as RotationState;
}

export function getPieceCells(
  type: PieceType,
  x: number,
  y: number,
  rot: RotationState,
): Array<[number, number]> {
  return PIECE_SHAPES[type][rot].map(([dx, dy]) => [x + dx, y + dy]);
}

export function getSpawnPosition(type: PieceType, cols: number): { x: number; y: number } {
  if (type === "I") {
    return { x: Math.floor((cols - 4) / 2), y: HIDDEN_ROWS - 2 };
  }
  if (type === "O") {
    return { x: Math.floor((cols - 2) / 2), y: HIDDEN_ROWS - 2 };
  }
  return { x: Math.floor((cols - 3) / 2), y: HIDDEN_ROWS - 2 };
}

/**
 * Corner indices for T-Spin detection around T center (x+1, y+1).
 * Ordered as [frontLeft, frontRight, backLeft, backRight] relative to each rotation state.
 */
export const T_SPIN_CORNERS: Record<RotationState, {
  front: readonly [CellOffset, CellOffset];
  back: readonly [CellOffset, CellOffset];
}> = {
  0: { front: [[0, 0], [2, 0]], back: [[0, 2], [2, 2]] },
  1: { front: [[2, 0], [2, 2]], back: [[0, 0], [0, 2]] },
  2: { front: [[0, 2], [2, 2]], back: [[0, 0], [2, 0]] },
  3: { front: [[0, 0], [0, 2]], back: [[2, 0], [2, 2]] },
};

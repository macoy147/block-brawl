import { FLOW_DIRECTIONS } from "./constants.js";
import type { FlowDirection } from "./types.js";

export function isHorizontalFlow(flow: FlowDirection): boolean {
  return flow === "right" || flow === "left";
}

export function getVisualDimensions(
  cols: number,
  rows: number,
  flow: FlowDirection,
): { cols: number; rows: number } {
  if (isHorizontalFlow(flow)) {
    return { cols: rows, rows: cols };
  }
  return { cols, rows };
}

/**
 * Pure rigid 2D rotation (det = +1) mapping canonical visible cell (cx, visR)
 * to screen grid cell (vc, vr) so SRS rotations stay visually clockwise in every flow.
 * Canonical coordinates: 0 <= cx < cols, 0 <= visR < rows (visR = 0 spawn, rows - 1 floor/garbage).
 */
export function logicalToVisualCell(
  cx: number,
  visR: number,
  cols: number,
  rows: number,
  flow: FlowDirection,
): { vc: number; vr: number } {
  switch (flow) {
    case "down":
      return { vc: cx, vr: visR };
    case "up":
      return { vc: cols - 1 - cx, vr: rows - 1 - visR };
    case "right":
      return { vc: visR, vr: cols - 1 - cx };
    case "left":
      return { vc: rows - 1 - visR, vr: cx };
  }
}

/**
 * Rotates a piece's local cell offset [dx, dy] with the same det = +1 rotation as logicalToVisualCell.
 */
export function rotatePieceOffsetForFlow(
  dx: number,
  dy: number,
  flow: FlowDirection,
): [number, number] {
  const clean = (v: number) => (v === 0 ? 0 : v);
  switch (flow) {
    case "down":
      return [clean(dx), clean(dy)];
    case "up":
      return [clean(-dx), clean(-dy)];
    case "right":
      return [clean(dy), clean(-dx)];
    case "left":
      return [clean(-dy), clean(dx)];
  }
}

export function getAllowedNextFlows(current: FlowDirection): FlowDirection[] {
  return FLOW_DIRECTIONS.filter((d) => d !== current);
}

export type FlowControlAction =
  | "lateral-neg"
  | "lateral-pos"
  | "soft-drop"
  | "rotate-cw"
  | "rotate-ccw"
  | "hold"
  | "hard-drop"
  | null;

export function mapKeyCodeToFlowAction(code: string, flow: FlowDirection): FlowControlAction {
  switch (code) {
    case "KeyX":
      return "rotate-cw";
    case "KeyZ":
    case "ControlLeft":
    case "ControlRight":
      return "rotate-ccw";
    case "KeyC":
    case "ShiftLeft":
    case "ShiftRight":
      return "hold";
    case "Space":
      return "hard-drop";
  }

  switch (flow) {
    case "down":
      if (code === "ArrowLeft") return "lateral-neg";
      if (code === "ArrowRight") return "lateral-pos";
      if (code === "ArrowDown") return "soft-drop";
      if (code === "ArrowUp") return "rotate-cw";
      break;
    case "up":
      if (code === "ArrowLeft") return "lateral-pos";
      if (code === "ArrowRight") return "lateral-neg";
      if (code === "ArrowUp") return "soft-drop";
      if (code === "ArrowDown") return "rotate-cw";
      break;
    case "right":
      if (code === "ArrowUp") return "lateral-pos";
      if (code === "ArrowDown") return "lateral-neg";
      if (code === "ArrowRight") return "soft-drop";
      if (code === "ArrowLeft") return "rotate-cw";
      break;
    case "left":
      if (code === "ArrowUp") return "lateral-neg";
      if (code === "ArrowDown") return "lateral-pos";
      if (code === "ArrowLeft") return "soft-drop";
      if (code === "ArrowRight") return "rotate-cw";
      break;
  }

  return null;
}

export function getTouchMoveCanonicalDx(slot: "first" | "second", flow: FlowDirection): -1 | 1 {
  switch (flow) {
    case "down":
      return slot === "first" ? -1 : 1;
    case "up":
      return slot === "first" ? 1 : -1;
    case "right":
      return slot === "first" ? 1 : -1;
    case "left":
      return slot === "first" ? -1 : 1;
  }
}

export interface TouchFlowLabels {
  first: string;
  firstAria: string;
  soft: string;
  softAria: string;
  second: string;
  secondAria: string;
  drop: string;
  dropAria: string;
}

export function getTouchLabelsForFlow(flow: FlowDirection): TouchFlowLabels {
  switch (flow) {
    case "down":
      return {
        first: "◀",
        firstAria: "Move left",
        soft: "▼",
        softAria: "Soft drop down",
        second: "▶",
        secondAria: "Move right",
        drop: "⤓ DROP",
        dropAria: "Hard drop down",
      };
    case "up":
      return {
        first: "◀",
        firstAria: "Move left",
        soft: "▲",
        softAria: "Soft drop up",
        second: "▶",
        secondAria: "Move right",
        drop: "⤒ DROP",
        dropAria: "Hard drop up",
      };
    case "right":
      return {
        first: "▲",
        firstAria: "Move up",
        soft: "▶",
        softAria: "Soft drop right",
        second: "▼",
        secondAria: "Move down",
        drop: "⇥ DROP",
        dropAria: "Hard drop right",
      };
    case "left":
      return {
        first: "▲",
        firstAria: "Move up",
        soft: "◀",
        softAria: "Soft drop left",
        second: "▼",
        secondAria: "Move down",
        drop: "⇤ DROP",
        dropAria: "Hard drop left",
      };
  }
}

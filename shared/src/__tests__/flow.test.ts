import { describe, expect, it } from "vitest";
import {
  FLOW_DIRECTIONS,
  MAPS,
  PIECE_SHAPES,
  getAllowedNextFlows,
  getTouchLabelsForFlow,
  getTouchMoveCanonicalDx,
  getVisualDimensions,
  isHorizontalFlow,
  logicalToVisualCell,
  mapKeyCodeToFlowAction,
  rotatePieceOffsetForFlow,
  type FlowDirection,
} from "../index.js";

describe("flow geometry and controls", () => {
  it("maps every cell bijectively and in-bounds across all 4 flows and all 3 maps", () => {
    for (const map of Object.values(MAPS)) {
      for (const flow of FLOW_DIRECTIONS) {
        const dims = getVisualDimensions(map.cols, map.rows, flow);
        const seen = new Set<string>();
        for (let r = 0; r < map.rows; r++) {
          for (let c = 0; c < map.cols; c++) {
            const { vc, vr } = logicalToVisualCell(c, r, map.cols, map.rows, flow);
            expect(vc).toBeGreaterThanOrEqual(0);
            expect(vc).toBeLessThan(dims.cols);
            expect(vr).toBeGreaterThanOrEqual(0);
            expect(vr).toBeLessThan(dims.rows);
            seen.add(`${vc},${vr}`);
          }
        }
        expect(seen.size).toBe(map.cols * map.rows);
      }
    }
  });

  it("maps logical gravity (+visR) to the exact visual direction", () => {
    const cols = 10;
    const rows = 20;
    const delta = (flow: FlowDirection) => {
      const a = logicalToVisualCell(4, 5, cols, rows, flow);
      const b = logicalToVisualCell(4, 6, cols, rows, flow);
      return [b.vc - a.vc, b.vr - a.vr];
    };
    expect(delta("down")).toEqual([0, 1]);
    expect(delta("up")).toEqual([0, -1]);
    expect(delta("right")).toEqual([1, 0]);
    expect(delta("left")).toEqual([-1, 0]);
  });

  it("preserves clockwise rotation (det = +1) for all piece offsets in every flow", () => {
    for (const flow of FLOW_DIRECTIONS) {
      const [e1x, e1y] = rotatePieceOffsetForFlow(1, 0, flow);
      const [e2x, e2y] = rotatePieceOffsetForFlow(0, 1, flow);
      const det = e1x * e2y - e1y * e2x;
      expect(det).toBe(1);
    }

    // Visual T-piece CW step matches logical rot 0 -> rot 1 rotated for each flow
    for (const flow of FLOW_DIRECTIONS) {
      const r0 = PIECE_SHAPES.T[0].map(([dx, dy]) => rotatePieceOffsetForFlow(dx, dy, flow));
      const r1 = PIECE_SHAPES.T[1].map(([dx, dy]) => rotatePieceOffsetForFlow(dx, dy, flow));
      const cx0 = r0.reduce((s, p) => s + p[0], 0) / 4;
      const cy0 = r0.reduce((s, p) => s + p[1], 0) / 4;
      const cx1 = r1.reduce((s, p) => s + p[0], 0) / 4;
      const cy1 = r1.reduce((s, p) => s + p[1], 0) / 4;
      // Rotate r0 around T center (1,1) CW in screen coords: (x, y) -> (-y, x)
      const [ccx, ccy] = rotatePieceOffsetForFlow(1, 1, flow);
      const rotatedR0 = r0
        .map(([x, y]) => {
          const rx = x - ccx;
          const ry = y - ccy;
          return [ccx - ry || 0, ccy + rx || 0];
        })
        .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
      const sortedR1 = r1.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
      expect(rotatedR0).toEqual(sortedR1);
      expect(Math.hypot(cx1 - cx0, cy1 - cy0)).toBeLessThan(1.5);
    }
  });

  it("maps arrow keys and touch slots to exact visual directions in all 4 flows", () => {
    const moveVisualDelta = (flow: FlowDirection, dx: number): [number, number] => {
      const a = logicalToVisualCell(5, 5, 10, 20, flow);
      const b = logicalToVisualCell(5 + dx, 5, 10, 20, flow);
      return [b.vc - a.vc, b.vr - a.vr];
    };

    const actionToDx = (action: string | null) =>
      action === "lateral-neg" ? -1 : action === "lateral-pos" ? 1 : 0;

    // Vertical flows: ArrowLeft moves (-1, 0), ArrowRight moves (+1, 0)
    for (const flow of ["down", "up"] as FlowDirection[]) {
      expect(moveVisualDelta(flow, actionToDx(mapKeyCodeToFlowAction("ArrowLeft", flow)))).toEqual([-1, 0]);
      expect(moveVisualDelta(flow, actionToDx(mapKeyCodeToFlowAction("ArrowRight", flow)))).toEqual([1, 0]);
      expect(moveVisualDelta(flow, getTouchMoveCanonicalDx("first", flow))).toEqual([-1, 0]);
      expect(moveVisualDelta(flow, getTouchMoveCanonicalDx("second", flow))).toEqual([1, 0]);
    }
    expect(mapKeyCodeToFlowAction("ArrowDown", "down")).toBe("soft-drop");
    expect(mapKeyCodeToFlowAction("ArrowUp", "down")).toBe("rotate-cw");
    expect(mapKeyCodeToFlowAction("ArrowUp", "up")).toBe("soft-drop");
    expect(mapKeyCodeToFlowAction("ArrowDown", "up")).toBe("rotate-cw");

    // Horizontal flows: ArrowUp moves (0, -1), ArrowDown moves (0, +1)
    for (const flow of ["right", "left"] as FlowDirection[]) {
      expect(isHorizontalFlow(flow)).toBe(true);
      expect(moveVisualDelta(flow, actionToDx(mapKeyCodeToFlowAction("ArrowUp", flow)))).toEqual([0, -1]);
      expect(moveVisualDelta(flow, actionToDx(mapKeyCodeToFlowAction("ArrowDown", flow)))).toEqual([0, 1]);
      expect(moveVisualDelta(flow, getTouchMoveCanonicalDx("first", flow))).toEqual([0, -1]);
      expect(moveVisualDelta(flow, getTouchMoveCanonicalDx("second", flow))).toEqual([0, 1]);
    }
    expect(mapKeyCodeToFlowAction("ArrowRight", "right")).toBe("soft-drop");
    expect(mapKeyCodeToFlowAction("ArrowLeft", "right")).toBe("rotate-cw");
    expect(mapKeyCodeToFlowAction("ArrowLeft", "left")).toBe("soft-drop");
    expect(mapKeyCodeToFlowAction("ArrowRight", "left")).toBe("rotate-cw");

    // Touch labels reflect active flow
    expect(getTouchLabelsForFlow("right").soft).toBe("▶");
    expect(getTouchLabelsForFlow("left").soft).toBe("◀");
    expect(getTouchLabelsForFlow("up").soft).toBe("▲");
    expect(getTouchLabelsForFlow("down").soft).toBe("▼");
  });

  it("returns strictly the 3 other flows in getAllowedNextFlows", () => {
    for (const flow of FLOW_DIRECTIONS) {
      const next = getAllowedNextFlows(flow);
      expect(next).toHaveLength(3);
      expect(next).not.toContain(flow);
    }
  });
});

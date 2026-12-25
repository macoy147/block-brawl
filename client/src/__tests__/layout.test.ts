import { describe, expect, it } from "vitest";
import { MAPS } from "@block-brawl/shared";
import { computeMatchLayout, type Rect } from "../game/Layout.js";

function rectsOverlap(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

describe("computeMatchLayout", () => {
  const CANVAS_W = 1280;
  const CANVAS_H = 646; // 720 - 40px top bar - 34px bottom bar

  it("keeps your own board size identical across 0..7 opponents for every map", () => {
    for (const map of Object.values(MAPS)) {
      const baseline = computeMatchLayout({
        canvasW: CANVAS_W,
        canvasH: CANVAS_H,
        mapCols: map.cols,
        mapRows: map.rows,
        nextCount: 5,
        opponentCount: 0,
      });

      for (let oppCount = 1; oppCount <= 7; oppCount++) {
        const layout = computeMatchLayout({
          canvasW: CANVAS_W,
          canvasH: CANVAS_H,
          mapCols: map.cols,
          mapRows: map.rows,
          nextCount: 5,
          opponentCount: oppCount,
        });
        expect(layout.myCellSize).toBe(baseline.myCellSize);
        expect(layout.myBoard.w).toBe(baseline.myBoard.w);
        expect(layout.myBoard.h).toBe(baseline.myBoard.h);
      }
    }
  });

  it("fits all 8 boards (you + 7 opponents) inside 1280x720 with zero overlap on all 5 maps", () => {
    for (const map of Object.values(MAPS)) {
      for (let oppCount = 0; oppCount <= 7; oppCount++) {
        const layout = computeMatchLayout({
          canvasW: CANVAS_W,
          canvasH: CANVAS_H,
          mapCols: map.cols,
          mapRows: map.rows,
          nextCount: 5,
          opponentCount: oppCount,
        });

        // Your board inside canvas
        expect(layout.myBoard.x).toBeGreaterThanOrEqual(0);
        expect(layout.myBoard.y).toBeGreaterThanOrEqual(0);
        expect(layout.myBoard.x + layout.myBoard.w).toBeLessThanOrEqual(CANVAS_W);
        expect(layout.myBoard.y + layout.myBoard.h).toBeLessThanOrEqual(CANVAS_H);

        // Opponent cards inside canvas and readable (>= 7px cells)
        expect(layout.opponents).toHaveLength(oppCount);
        for (let i = 0; i < layout.opponents.length; i++) {
          const opp = layout.opponents[i];
          expect(opp.cellSize).toBeGreaterThanOrEqual(7);
          expect(opp.card.x).toBeGreaterThanOrEqual(0);
          expect(opp.card.y).toBeGreaterThanOrEqual(0);
          expect(opp.card.x + opp.card.w).toBeLessThanOrEqual(CANVAS_W + 0.01);
          expect(opp.card.y + opp.card.h).toBeLessThanOrEqual(CANVAS_H + 0.01);
          expect(rectsOverlap(layout.myBoard, opp.card)).toBe(false);
          expect(rectsOverlap(layout.myNext, opp.card)).toBe(false);

          for (let j = i + 1; j < layout.opponents.length; j++) {
            expect(rectsOverlap(opp.card, layout.opponents[j].card)).toBe(false);
          }
        }
      }
    }
  });

  it("fits all 5 maps and 0..7 opponents cleanly on portrait phone canvases with zero overlap", () => {
    const viewports = [
      { w: 390, h: 480 },
      { w: 360, h: 440 },
    ];
    for (const vp of viewports) {
      for (const map of Object.values(MAPS)) {
        for (let oppCount = 0; oppCount <= 7; oppCount++) {
          const layout = computeMatchLayout({
            canvasW: vp.w,
            canvasH: vp.h,
            mapCols: map.cols,
            mapRows: map.rows,
            nextCount: 5,
            opponentCount: oppCount,
          });
          expect(layout.isCompact).toBe(true);
          expect(layout.myCellSize).toBeGreaterThanOrEqual(4);
          expect(layout.myBoard.x).toBeGreaterThanOrEqual(0);
          expect(layout.myBoard.y).toBeGreaterThanOrEqual(0);
          expect(layout.myBoard.x + layout.myBoard.w).toBeLessThanOrEqual(vp.w + 0.01);
          expect(layout.myBoard.y + layout.myBoard.h).toBeLessThanOrEqual(vp.h + 0.01);
          expect(layout.myHold.x).toBeGreaterThanOrEqual(0);
          expect(layout.myNext.x + layout.myNext.w).toBeLessThanOrEqual(vp.w + 0.01);

          for (let i = 0; i < layout.opponents.length; i++) {
            const opp = layout.opponents[i];
            expect(opp.card.x).toBeGreaterThanOrEqual(0);
            expect(opp.card.y).toBeGreaterThanOrEqual(0);
            expect(opp.card.x + opp.card.w).toBeLessThanOrEqual(vp.w + 0.01);
            expect(opp.card.y + opp.card.h).toBeLessThanOrEqual(vp.h + 0.01);
            expect(rectsOverlap(layout.myBoard, opp.card)).toBe(false);
            for (let j = i + 1; j < layout.opponents.length; j++) {
              expect(rectsOverlap(opp.card, layout.opponents[j].card)).toBe(false);
            }
          }
        }
      }
    }
  });

  it("keeps own board size identical and fits all 8 horizontal boards inside 1280x720 with zero overlap", () => {
    for (const map of Object.values(MAPS)) {
      const visCols = map.rows;
      const visRows = map.cols;
      const baseline = computeMatchLayout({
        canvasW: CANVAS_W,
        canvasH: CANVAS_H,
        mapCols: visCols,
        mapRows: visRows,
        nextCount: 5,
        opponentCount: 0,
        isHorizontal: true,
      });

      for (let oppCount = 0; oppCount <= 7; oppCount++) {
        const layout = computeMatchLayout({
          canvasW: CANVAS_W,
          canvasH: CANVAS_H,
          mapCols: visCols,
          mapRows: visRows,
          nextCount: 5,
          opponentCount: oppCount,
          isHorizontal: true,
        });

        expect(layout.isHorizontal).toBe(true);
        expect(layout.myCellSize).toBe(baseline.myCellSize);
        expect(layout.myBoard.w).toBe(baseline.myBoard.w);
        expect(layout.myBoard.h).toBe(baseline.myBoard.h);
        expect(layout.myBoard.x).toBeGreaterThanOrEqual(0);
        expect(layout.myBoard.y).toBeGreaterThanOrEqual(0);
        expect(layout.myBoard.x + layout.myBoard.w).toBeLessThanOrEqual(CANVAS_W);
        expect(layout.myBoard.y + layout.myBoard.h).toBeLessThanOrEqual(CANVAS_H);
        expect(layout.myWarningBar.y).toBeGreaterThanOrEqual(layout.myBoard.y + layout.myBoard.h);

        expect(layout.opponents).toHaveLength(oppCount);
        for (let i = 0; i < layout.opponents.length; i++) {
          const opp = layout.opponents[i];
          expect(opp.cellSize).toBeGreaterThanOrEqual(7);
          expect(opp.card.x).toBeGreaterThanOrEqual(0);
          expect(opp.card.y).toBeGreaterThanOrEqual(0);
          expect(opp.card.x + opp.card.w).toBeLessThanOrEqual(CANVAS_W + 0.01);
          expect(opp.card.y + opp.card.h).toBeLessThanOrEqual(CANVAS_H + 0.01);
          expect(rectsOverlap(layout.myBoard, opp.card)).toBe(false);
          expect(rectsOverlap(layout.myNext, opp.card)).toBe(false);
          for (let j = i + 1; j < layout.opponents.length; j++) {
            expect(rectsOverlap(opp.card, layout.opponents[j].card)).toBe(false);
          }
        }
      }
    }
  });

  it("fits all 5 horizontal maps and 0..7 opponents cleanly on portrait phone canvases", () => {
    const viewports = [
      { w: 390, h: 480 },
      { w: 360, h: 440 },
    ];
    for (const vp of viewports) {
      for (const map of Object.values(MAPS)) {
        const visCols = map.rows;
        const visRows = map.cols;
        for (let oppCount = 0; oppCount <= 7; oppCount++) {
          const layout = computeMatchLayout({
            canvasW: vp.w,
            canvasH: vp.h,
            mapCols: visCols,
            mapRows: visRows,
            nextCount: 5,
            opponentCount: oppCount,
            isHorizontal: true,
          });
          expect(layout.isCompact).toBe(true);
          expect(layout.isHorizontal).toBe(true);
          expect(layout.myCellSize).toBeGreaterThanOrEqual(4);
          expect(layout.myBoard.x).toBeGreaterThanOrEqual(0);
          expect(layout.myBoard.y).toBeGreaterThanOrEqual(0);
          expect(layout.myBoard.x + layout.myBoard.w).toBeLessThanOrEqual(vp.w + 0.01);
          expect(layout.myBoard.y + layout.myBoard.h).toBeLessThanOrEqual(vp.h + 0.01);
          expect(layout.myNext.x + layout.myNext.w).toBeLessThanOrEqual(vp.w + 0.01);
          expect(layout.myWarningBar.y + layout.myWarningBar.h).toBeLessThanOrEqual(vp.h + 0.01);

          for (let i = 0; i < layout.opponents.length; i++) {
            const opp = layout.opponents[i];
            expect(opp.card.x).toBeGreaterThanOrEqual(0);
            expect(opp.card.y).toBeGreaterThanOrEqual(0);
            expect(opp.card.x + opp.card.w).toBeLessThanOrEqual(vp.w + 0.01);
            expect(opp.card.y + opp.card.h).toBeLessThanOrEqual(vp.h + 0.01);
            expect(rectsOverlap(layout.myBoard, opp.card)).toBe(false);
            for (let j = i + 1; j < layout.opponents.length; j++) {
              expect(rectsOverlap(opp.card, layout.opponents[j].card)).toBe(false);
            }
          }
        }
      }
    }
  });

  it("centers own board horizontally and flanks opponents left/right with uniform cell sizes on desktop", () => {
    for (const isHorizontal of [false, true]) {
      for (const map of Object.values(MAPS)) {
        const visCols = isHorizontal ? map.rows : map.cols;
        const visRows = isHorizontal ? map.cols : map.rows;
        for (let oppCount = 0; oppCount <= 7; oppCount++) {
          const layout = computeMatchLayout({
            canvasW: CANVAS_W,
            canvasH: CANVAS_H,
            mapCols: visCols,
            mapRows: visRows,
            nextCount: 5,
            opponentCount: oppCount,
            isHorizontal,
          });

          const clusterLeft = layout.myHold.x;
          const clusterRight = layout.myNext.x + layout.myNext.w;
          const clusterCenter = (clusterLeft + clusterRight) / 2;
          expect(Math.abs(clusterCenter - CANVAS_W / 2)).toBeLessThanOrEqual(2);

          const expectedLeft = Math.floor(oppCount / 2);
          const expectedRight = oppCount - expectedLeft;
          const leftOpps = layout.opponents.filter((o) => o.card.x + o.card.w <= clusterLeft + 0.01);
          const rightOpps = layout.opponents.filter((o) => o.card.x >= clusterRight - 0.01);
          expect(leftOpps).toHaveLength(expectedLeft);
          expect(rightOpps).toHaveLength(expectedRight);

          if (oppCount >= 2) {
            const firstCell = layout.opponents[0].cellSize;
            for (const opp of layout.opponents) {
              expect(opp.cellSize).toBe(firstCell);
            }
          }
        }
      }
    }
  });

  it("always keeps own hero board strictly larger than opponent mini-boards across maps, flows, and screen sizes", () => {
    const desktopViewports = [
      { w: 1280, h: 646 },
      { w: 1536, h: 710 },
      { w: 1920, h: 980 },
    ];
    for (const vp of desktopViewports) {
      for (const isHorizontal of [false, true]) {
        for (const map of Object.values(MAPS)) {
          const visCols = isHorizontal ? map.rows : map.cols;
          const visRows = isHorizontal ? map.cols : map.rows;
          for (let oppCount = 1; oppCount <= 7; oppCount++) {
            const layout = computeMatchLayout({
              canvasW: vp.w,
              canvasH: vp.h,
              mapCols: visCols,
              mapRows: visRows,
              nextCount: 5,
              opponentCount: oppCount,
              isHorizontal,
            });
            const maxAllowedOppCell = Math.max(7, Math.floor(layout.myCellSize * 0.65));
            for (const opp of layout.opponents) {
              expect(opp.cellSize).toBeLessThan(layout.myCellSize);
              expect(opp.board.w).toBeLessThan(layout.myBoard.w);
              expect(opp.board.h).toBeLessThan(layout.myBoard.h);
              expect(opp.cellSize).toBeLessThanOrEqual(maxAllowedOppCell);
              if (vp.w === 1280) {
                expect(opp.cellSize).toBeGreaterThanOrEqual(7);
              }
            }
          }
        }
      }
    }

    const mobileViewports = [
      { w: 390, h: 480 },
      { w: 360, h: 440 },
    ];
    for (const vp of mobileViewports) {
      for (const isHorizontal of [false, true]) {
        for (const map of Object.values(MAPS)) {
          const visCols = isHorizontal ? map.rows : map.cols;
          const visRows = isHorizontal ? map.cols : map.rows;
          for (let oppCount = 1; oppCount <= 7; oppCount++) {
            const layout = computeMatchLayout({
              canvasW: vp.w,
              canvasH: vp.h,
              mapCols: visCols,
              mapRows: visRows,
              nextCount: 5,
              opponentCount: oppCount,
              isHorizontal,
            });
            for (const opp of layout.opponents) {
              expect(opp.cellSize).toBeLessThan(layout.myCellSize);
              expect(opp.board.w).toBeLessThan(layout.myBoard.w);
              expect(opp.board.h).toBeLessThan(layout.myBoard.h);
            }
          }
        }
      }
    }
  });
});

import { describe, expect, it } from "vitest";
import { computeMatchLayout } from "../game/Layout.js";
import { computeBoardVideoBox, type BoardVideoBox } from "../media/videoLayout.js";

function boxesOverlap(a: BoardVideoBox, b: BoardVideoBox): boolean {
  return (
    a.left < b.left + b.width &&
    a.left + a.width > b.left &&
    a.top < b.top + b.height &&
    a.top + a.height > b.top
  );
}

describe("computeBoardVideoBox", () => {
  it("keeps all 7 opponent mid-match KO videos strictly inside their cards with 0 overlaps on 8-player desktop maps", () => {
    const maps = [
      { name: "standard", cols: 10, rows: 20 },
      { name: "tall", cols: 10, rows: 32 },
      { name: "wide", cols: 16, rows: 20 },
    ];
    const aspects = [1080 / 1612, 1620 / 1080, null];

    for (const map of maps) {
      const layout = computeMatchLayout({
        canvasW: 1280,
        canvasH: 646,
        mapCols: map.cols,
        mapRows: map.rows,
        nextCount: 3,
        opponentCount: 7,
      });

      for (const aspect of aspects) {
        const boxes: BoardVideoBox[] = [];
        for (const opp of layout.opponents) {
          const box = computeBoardVideoBox({
            role: "mid-opp",
            anchor: {
              rect: opp.board,
              cardRect: opp.card,
              mountW: 1280,
              mountH: 646,
              isSelf: false,
              isCompact: layout.isCompact,
            },
            mountW: 1280,
            mountH: 646,
            postMatchActive: false,
            videoAspect: aspect,
          });
          expect(box, `${map.name} opp ${opp.index}`).not.toBeNull();
          expect(box!.left).toBeGreaterThanOrEqual(Math.floor(opp.card.x));
          expect(box!.top).toBeGreaterThanOrEqual(Math.floor(opp.card.y));
          expect(box!.left + box!.width).toBeLessThanOrEqual(Math.ceil(opp.card.x + opp.card.w));
          expect(box!.top + box!.height).toBeLessThanOrEqual(Math.ceil(opp.card.y + opp.card.h));
          boxes.push(box!);
        }

        for (let i = 0; i < boxes.length; i++) {
          for (let j = i + 1; j < boxes.length; j++) {
            expect(boxesOverlap(boxes[i], boxes[j]), `${map.name} overlap ${i}/${j}`).toBe(false);
          }
        }
      }
    }
  });

  it("skips tiny mobile opponent KO strips and keeps post-match videos cleanly inside 390×696", () => {
    const layout = computeMatchLayout({
      canvasW: 390,
      canvasH: 696,
      mapCols: 10,
      mapRows: 20,
      nextCount: 3,
      opponentCount: 7,
    });
    expect(layout.isCompact).toBe(true);

    const opp0 = layout.opponents[0];
    const oppBox = computeBoardVideoBox({
      role: "mid-opp",
      anchor: {
        rect: opp0.board,
        cardRect: opp0.card,
        mountW: 390,
        mountH: 696,
        isSelf: false,
        isCompact: true,
      },
      mountW: 390,
      mountH: 696,
      postMatchActive: false,
      videoAspect: 0.67,
    });
    expect(oppBox).toBeNull();

    for (const role of ["mid-self", "runner", "winner", "solo"] as const) {
      const postMatchActive = role !== "mid-self";
      const anchor =
        role === "runner"
          ? {
              rect: opp0.board,
              cardRect: opp0.card,
              mountW: 390,
              mountH: 696,
              isSelf: false,
              isCompact: true,
            }
          : {
              rect: layout.myBoard,
              cardRect: layout.myBoard,
              mountW: 390,
              mountH: 696,
              isSelf: true,
              isCompact: true,
            };

      const box = computeBoardVideoBox({
        role,
        anchor,
        mountW: 390,
        mountH: 696,
        postMatchActive,
        videoAspect: 0.67,
      });
      expect(box).not.toBeNull();
      expect(box!.left).toBeGreaterThanOrEqual(8);
      expect(box!.top).toBeGreaterThanOrEqual(postMatchActive ? 48 : 8);
      expect(box!.left + box!.width).toBeLessThanOrEqual(382);
      expect(box!.top + box!.height).toBeLessThanOrEqual(688);
    }
  });

  it("keeps Winner compact (<=430px wide on desktop) yet strictly larger than Runner-Up", () => {
    const desk = computeMatchLayout({
      canvasW: 1280,
      canvasH: 646,
      mapCols: 10,
      mapRows: 20,
      nextCount: 3,
      opponentCount: 1,
    });
    const mob = computeMatchLayout({
      canvasW: 390,
      canvasH: 696,
      mapCols: 10,
      mapRows: 20,
      nextCount: 3,
      opponentCount: 1,
    });

    for (const aspect of [1080 / 1612, 1620 / 1080]) {
      for (const layout of [desk, mob]) {
        const opp = layout.opponents[0];
        const runner = computeBoardVideoBox({
          role: "runner",
          anchor: {
            rect: layout.myBoard,
            cardRect: layout.myBoard,
            mountW: layout.canvasW,
            mountH: layout.canvasH,
            isSelf: true,
            isCompact: layout.isCompact,
          },
          mountW: layout.canvasW,
          mountH: layout.canvasH,
          postMatchActive: true,
          videoAspect: aspect,
        })!;
        const winner = computeBoardVideoBox({
          role: "winner",
          anchor: {
            rect: opp.board,
            cardRect: opp.card,
            mountW: layout.canvasW,
            mountH: layout.canvasH,
            isSelf: false,
            isCompact: layout.isCompact,
          },
          mountW: layout.canvasW,
          mountH: layout.canvasH,
          postMatchActive: true,
          videoAspect: aspect,
        })!;

        if (!layout.isCompact) {
          expect(winner.width).toBeLessThanOrEqual(430);
        }
        expect(winner.width * winner.height).toBeGreaterThan(runner.width * runner.height);
      }
    }
  });
});

import { describe, expect, it } from "vitest";
import { THEME_ORDER } from "../theme/themes.js";
import { createHomeScene } from "../home/createHomeScene.js";
import type { OffscreenFactory } from "../home/types.js";

function createFakeContext(): CanvasRenderingContext2D {
  const stubGradient = { addColorStop() {} };
  const stubPattern = {};
  const noop = () => {};
  const proxy = new Proxy(
    {},
    {
      get(_target, prop) {
        if (prop === "createLinearGradient" || prop === "createRadialGradient") {
          return () => stubGradient;
        }
        if (prop === "createPattern") {
          return () => stubPattern;
        }
        return noop;
      },
      set() {
        return true;
      },
    },
  );
  return proxy as unknown as CanvasRenderingContext2D;
}

const nullOffscreen: OffscreenFactory = () => null;

describe("home interactive background scenes", () => {
  for (const themeId of THEME_ORDER) {
    it(`renders, reacts to pointer/taps, and respects pool caps for ${themeId}`, () => {
      const ctx = createFakeContext();
      const scene = createHomeScene(themeId, nullOffscreen);
      scene.resize(1280, 720, 1);

      let t = 0;
      for (let i = 0; i < 240; i++) {
        t += 33;
        const px = 640 + Math.sin(i * 0.08) * 520;
        const py = 360 + Math.cos(i * 0.06) * 280;
        scene.update(33, t, { x: px, y: py, active: true });
        scene.draw(ctx);
      }

      // Spam 20 taps across the viewport
      for (let i = 0; i < 20; i++) {
        const tx = ((i * 197) % 1200) + 40;
        const ty = ((i * 131) % 640) + 40;
        scene.onTap(tx, ty);
      }

      const countsAfterSpam = scene.debugCounts?.() ?? {};
      if (countsAfterSpam.ripples !== undefined) {
        expect(countsAfterSpam.ripples).toBeLessThanOrEqual(6);
      }
      if (countsAfterSpam.sparkles !== undefined) {
        expect(countsAfterSpam.sparkles).toBeLessThanOrEqual(40);
      }
      if (countsAfterSpam.stars !== undefined) {
        expect(countsAfterSpam.stars).toBeLessThanOrEqual(90);
      }
      if (countsAfterSpam.pieces !== undefined) {
        expect(countsAfterSpam.pieces).toBeLessThanOrEqual(22);
      }
      if (countsAfterSpam.falling !== undefined) {
        expect(countsAfterSpam.falling).toBeLessThanOrEqual(4);
      }

      for (let i = 0; i < 60; i++) {
        t += 33;
        scene.update(33, t, { x: 200, y: 200, active: true });
        scene.draw(ctx);
      }

      // Portrait phone resize must not throw
      scene.resize(360, 640, 1);
      scene.update(33, t + 33, { x: 180, y: 320, active: true });
      scene.draw(ctx);

      scene.dispose?.();
    });
  }
});

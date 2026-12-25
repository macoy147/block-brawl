import { DEFAULT_THEME_ID, type ThemeId } from "../theme/themes.js";
import { createHomeScene } from "./createHomeScene.js";
import type { HomeScene, OffscreenFactory, PointerState } from "./types.js";

const TARGET_FRAME_MS = 1000 / 30;
const MAX_DT_MS = 50;
const IDLE_DELAY_MS = 4000;
const RESIZE_DEBOUNCE_MS = 120;
const HIGH_RES_PIXEL_THRESHOLD = 2_500_000;

function createDomOffscreenFactory(): OffscreenFactory {
  return (w: number, h: number) => {
    if (typeof document === "undefined" || w <= 0 || h <= 0) return null;
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    const ctx = c.getContext("2d");
    if (!ctx) return null;
    return { canvas: c, ctx };
  };
}

export class HomeBackground {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D | null;
  private readonly makeOffscreen: OffscreenFactory;
  private readonly reducedMotionQuery: MediaQueryList | null;
  private readonly noHoverQuery: MediaQueryList | null;

  private themeId: ThemeId = DEFAULT_THEME_ID;
  private scene: HomeScene | null = null;
  private active = false;
  private reducedMotion = false;
  private rafId: number | null = null;
  private lastRafTime = 0;
  private accumMs = 0;
  private elapsedMs = 0;
  private resizeTimer: number | null = null;
  private width = 1280;
  private height = 720;
  private dpr = 1;

  private targetX = 640;
  private targetY = 360;
  private lastMoveAt = 0;
  private readonly pointer: PointerState = { x: 640, y: 360, active: true };

  private readonly onResize = (): void => {
    if (this.resizeTimer !== null) window.clearTimeout(this.resizeTimer);
    this.resizeTimer = window.setTimeout(() => {
      this.resizeTimer = null;
      this.applySize();
      this.drawSingleFrame();
    }, RESIZE_DEBOUNCE_MS);
  };

  private readonly onPointerMove = (e: PointerEvent): void => {
    if (this.reducedMotion || !this.active) return;
    this.targetX = e.clientX;
    this.targetY = e.clientY;
    this.lastMoveAt = performance.now();
  };

  private readonly onPointerDown = (e: PointerEvent): void => {
    if (this.reducedMotion || !this.active || !this.scene) return;
    const target = e.target as HTMLElement | null;
    if (
      target &&
      typeof target.closest === "function" &&
      target.closest(".home-card, .card, .lobby-header, .modal-backdrop")
    ) {
      return;
    }
    this.targetX = e.clientX;
    this.targetY = e.clientY;
    this.lastMoveAt = performance.now();
    this.scene.onTap(e.clientX, e.clientY);
  };

  private readonly onVisibilityChange = (): void => {
    if (document.visibilityState === "visible" && this.active && !this.reducedMotion) {
      this.startLoop();
    } else {
      this.stopLoop();
    }
  };

  private readonly onMotionChange = (e: MediaQueryListEvent): void => {
    this.reducedMotion = e.matches;
    if (this.reducedMotion) {
      this.stopLoop();
      this.pointer.active = false;
      this.drawSingleFrame();
    } else {
      this.pointer.active = true;
      if (this.active) this.startLoop();
    }
  };

  private readonly tick = (now: number): void => {
    this.rafId = null;
    if (!this.active || this.reducedMotion || document.visibilityState !== "visible") {
      return;
    }

    const rawDt = this.lastRafTime > 0 ? now - this.lastRafTime : TARGET_FRAME_MS;
    this.lastRafTime = now;
    const dt = Math.min(MAX_DT_MS, Math.max(0, rawDt));
    this.accumMs += dt;
    this.elapsedMs += dt;

    if (this.accumMs >= TARGET_FRAME_MS) {
      const stepDt = Math.min(MAX_DT_MS, this.accumMs);
      this.accumMs = 0;

      // Update smoothed pointer (or gentle Lissajous drift when idle / no-hover)
      const isIdle =
        Boolean(this.noHoverQuery?.matches) ||
        this.lastMoveAt === 0 ||
        now - this.lastMoveAt > IDLE_DELAY_MS;
      let goalX = this.targetX;
      let goalY = this.targetY;
      if (isIdle) {
        const t = this.elapsedMs * 0.00038;
        goalX = this.width * (0.5 + 0.32 * Math.sin(t * 1.3));
        goalY = this.height * (0.5 + 0.24 * Math.sin(t * 0.9 + 1.1));
      }
      const lerp = 1 - Math.pow(0.001, stepDt / 1000);
      this.pointer.x += (goalX - this.pointer.x) * lerp;
      this.pointer.y += (goalY - this.pointer.y) * lerp;
      this.pointer.active = !this.reducedMotion;

      if (this.scene && this.ctx) {
        this.scene.update(stepDt, this.elapsedMs, this.pointer);
        this.scene.draw(this.ctx);
      }
    }

    this.rafId = window.requestAnimationFrame(this.tick);
  };

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.makeOffscreen = createDomOffscreenFactory();
    this.reducedMotionQuery =
      typeof window.matchMedia === "function"
        ? window.matchMedia("(prefers-reduced-motion: reduce)")
        : null;
    this.noHoverQuery =
      typeof window.matchMedia === "function" ? window.matchMedia("(hover: none)") : null;
    this.reducedMotion = Boolean(this.reducedMotionQuery?.matches);
    this.pointer.active = !this.reducedMotion;

    this.applySize();
    this.scene = createHomeScene(this.themeId, this.makeOffscreen);
    this.scene.resize(this.width, this.height, this.dpr);

    window.addEventListener("resize", this.onResize);
    window.addEventListener("pointermove", this.onPointerMove, { passive: true });
    window.addEventListener("pointerdown", this.onPointerDown, { passive: true });
    document.addEventListener("visibilitychange", this.onVisibilityChange);
    this.reducedMotionQuery?.addEventListener("change", this.onMotionChange);
  }

  private applySize(): void {
    const w = Math.max(1, window.innerWidth || 1280);
    const h = Math.max(1, window.innerHeight || 720);
    const rawDpr = window.devicePixelRatio || 1;
    const dpr = w * h > HIGH_RES_PIXEL_THRESHOLD ? 1 : Math.min(rawDpr, 1.5);
    this.width = w;
    this.height = h;
    this.dpr = dpr;

    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(h * dpr);
    if (this.ctx) {
      this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    if (this.scene) {
      this.scene.resize(w, h, dpr);
    }
    if (this.lastMoveAt === 0) {
      this.targetX = w * 0.5;
      this.targetY = h * 0.5;
      this.pointer.x = w * 0.5;
      this.pointer.y = h * 0.5;
    }
  }

  private drawSingleFrame(): void {
    if (!this.scene || !this.ctx) return;
    this.pointer.active = !this.reducedMotion;
    this.scene.update(0, this.elapsedMs, this.pointer);
    this.scene.draw(this.ctx);
  }

  private startLoop(): void {
    if (this.rafId !== null || this.reducedMotion || document.visibilityState !== "visible") {
      return;
    }
    this.lastRafTime = 0;
    this.accumMs = TARGET_FRAME_MS; // draw promptly on resume
    this.rafId = window.requestAnimationFrame(this.tick);
  }

  private stopLoop(): void {
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  setTheme(id: ThemeId): void {
    if (this.scene && id === this.themeId) {
      this.drawSingleFrame();
      return;
    }
    this.scene?.dispose?.();
    this.themeId = id;
    this.scene = createHomeScene(id, this.makeOffscreen);
    this.scene.resize(this.width, this.height, this.dpr);
    this.drawSingleFrame();
    if (this.active && !this.reducedMotion) {
      this.startLoop();
    }
  }

  setActive(active: boolean): void {
    this.active = active;
    this.canvas.classList.toggle("is-active", active);
    if (active) {
      this.applySize();
      this.drawSingleFrame();
      if (!this.reducedMotion && document.visibilityState === "visible") {
        this.startLoop();
      }
    } else {
      this.stopLoop();
    }
  }

  destroy(): void {
    this.stopLoop();
    if (this.resizeTimer !== null) {
      window.clearTimeout(this.resizeTimer);
      this.resizeTimer = null;
    }
    this.scene?.dispose?.();
    this.scene = null;
    window.removeEventListener("resize", this.onResize);
    window.removeEventListener("pointermove", this.onPointerMove);
    window.removeEventListener("pointerdown", this.onPointerDown);
    document.removeEventListener("visibilitychange", this.onVisibilityChange);
    this.reducedMotionQuery?.removeEventListener("change", this.onMotionChange);
  }
}

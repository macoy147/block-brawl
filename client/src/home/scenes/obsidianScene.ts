import type { PieceType } from "@block-brawl/shared";
import type { GameTheme } from "../../theme/themes.js";
import { PIECE_BOUNDS, PIECE_CELLS, PIECE_TYPES, hexToRgba, seededRandom } from "../shapes.js";
import type { HomeScene, OffscreenFactory, OffscreenSurface, PointerState } from "../types.js";

const DOT_SPACING = 28;
const SPOT_RADIUS = 220;
const SPOT_RADIUS_SQ = SPOT_RADIUS * SPOT_RADIUS;
const MAX_PIECES = 20;
const MAX_RIPPLES = 6;
const RIPPLE_DURATION_MS = 650;

interface DriftPiece {
  type: PieceType;
  color: string;
  x: number;
  y: number;
  vx: number;
  vy: number;
  rot: number;
  vRot: number;
  cellSize: number;
  baseAlpha: number;
  alpha: number;
  pushX: number;
  pushY: number;
}

interface Ripple {
  active: boolean;
  x: number;
  y: number;
  elapsed: number;
}

export function createObsidianScene(theme: GameTheme, makeOffscreen: OffscreenFactory): HomeScene {
  let width = 1280;
  let height = 720;
  let dpr = 1;
  let baseLayer: OffscreenSurface | null = null;
  let ptrX = 640;
  let ptrY = 360;
  let ptrActive = true;

  const pieces: DriftPiece[] = [];
  const ripples: Ripple[] = [];
  for (let i = 0; i < MAX_RIPPLES; i++) {
    ripples.push({ active: false, x: 0, y: 0, elapsed: 0 });
  }
  let rippleCursor = 0;

  const bgHex = `#${theme.canvas.bg.toString(16).padStart(6, "0")}`;
  const accentHex = theme.canvas.pieces.I;
  const spotColorInner = hexToRgba(theme.swatches[0], 0.08);
  const spotColorMid = hexToRgba("#3b82f6", 0.04);
  const spotColorZero = "rgba(59,130,246,0)";
  const baseDotColor = "rgba(148,163,184,0.12)";
  const brightDotColor = "rgba(147,197,253,0.48)";

  function initPieces(): void {
    pieces.length = 0;
    const rng = seededRandom(0x0b51d1a);
    const count = Math.min(MAX_PIECES, Math.max(14, Math.round((width * height) / 55_000)));
    for (let i = 0; i < count; i++) {
      const type = PIECE_TYPES[Math.floor(rng() * PIECE_TYPES.length)];
      const cellSize = Math.round(14 + rng() * 14);
      pieces.push({
        type,
        color: theme.canvas.pieces[type],
        x: rng() * width,
        y: rng() * height,
        vx: (rng() - 0.5) * 8,
        vy: 12 + rng() * 18,
        rot: rng() * Math.PI * 2,
        vRot: (rng() - 0.5) * 0.25,
        cellSize,
        baseAlpha: 0.1 + rng() * 0.12,
        alpha: 0.14,
        pushX: 0,
        pushY: 0,
      });
    }
  }

  function bakeBaseLayer(): void {
    baseLayer = makeOffscreen(Math.ceil(width * dpr), Math.ceil(height * dpr));
    if (!baseLayer) return;
    const bctx = baseLayer.ctx;
    bctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    bctx.fillStyle = bgHex;
    bctx.fillRect(0, 0, width, height);
    bctx.fillStyle = baseDotColor;
    bctx.beginPath();
    for (let y = DOT_SPACING * 0.5; y < height; y += DOT_SPACING) {
      for (let x = DOT_SPACING * 0.5; x < width; x += DOT_SPACING) {
        bctx.moveTo(x + 1.2, y);
        bctx.arc(x, y, 1.2, 0, Math.PI * 2);
      }
    }
    bctx.fill();
  }

  function drawDirectBase(ctx: CanvasRenderingContext2D): void {
    ctx.fillStyle = bgHex;
    ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = baseDotColor;
    ctx.beginPath();
    for (let y = DOT_SPACING * 0.5; y < height; y += DOT_SPACING) {
      for (let x = DOT_SPACING * 0.5; x < width; x += DOT_SPACING) {
        ctx.moveTo(x + 1.2, y);
        ctx.arc(x, y, 1.2, 0, Math.PI * 2);
      }
    }
    ctx.fill();
  }

  return {
    resize(w: number, h: number, nextDpr: number): void {
      width = Math.max(1, w);
      height = Math.max(1, h);
      dpr = Math.max(1, nextDpr);
      ptrX = width * 0.5;
      ptrY = height * 0.5;
      bakeBaseLayer();
      initPieces();
    },

    update(dtMs: number, _timeMs: number, pointer: PointerState): void {
      const dt = dtMs / 1000;
      ptrX = pointer.x;
      ptrY = pointer.y;
      ptrActive = pointer.active;

      const decay = Math.pow(0.08, dt);
      for (let i = 0; i < pieces.length; i++) {
        const p = pieces[i];
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.rot += p.vRot * dt;

        const pad = p.cellSize * 4;
        if (p.y > height + pad) {
          p.y = -pad;
          p.x = ((p.x + width * 0.37) % width + width) % width;
        }
        if (p.x < -pad) p.x = width + pad;
        else if (p.x > width + pad) p.x = -pad;

        let targetAlpha = p.baseAlpha;
        if (ptrActive) {
          const dx = p.x - ptrX;
          const dy = p.y - ptrY;
          const distSq = dx * dx + dy * dy;
          if (distSq < SPOT_RADIUS_SQ && distSq > 1) {
            const dist = Math.sqrt(distSq);
            const t = 1 - dist / SPOT_RADIUS;
            const ease = t * t;
            targetAlpha = p.baseAlpha + (0.55 - p.baseAlpha) * ease;
            const push = ease * 34;
            p.pushX += ((dx / dist) * push - p.pushX) * Math.min(1, dt * 6);
            p.pushY += ((dy / dist) * push - p.pushY) * Math.min(1, dt * 6);
          } else {
            p.pushX *= decay;
            p.pushY *= decay;
          }
        } else {
          p.pushX *= decay;
          p.pushY *= decay;
        }
        p.alpha += (targetAlpha - p.alpha) * Math.min(1, dt * 5);
      }

      for (let i = 0; i < ripples.length; i++) {
        const r = ripples[i];
        if (!r.active) continue;
        r.elapsed += dtMs;
        if (r.elapsed >= RIPPLE_DURATION_MS) {
          r.active = false;
        }
      }
    },

    draw(ctx: CanvasRenderingContext2D): void {
      if (baseLayer) {
        ctx.drawImage(baseLayer.canvas, 0, 0, width, height);
      } else {
        drawDirectBase(ctx);
      }

      if (ptrActive) {
        // Soft radial spotlight
        const grad = ctx.createRadialGradient(ptrX, ptrY, 0, ptrX, ptrY, SPOT_RADIUS);
        grad.addColorStop(0, spotColorInner);
        grad.addColorStop(0.55, spotColorMid);
        grad.addColorStop(1, spotColorZero);
        ctx.fillStyle = grad;
        ctx.fillRect(ptrX - SPOT_RADIUS, ptrY - SPOT_RADIUS, SPOT_RADIUS * 2, SPOT_RADIUS * 2);

        // Brighten dots strictly within the spotlight bounding box
        const minCol = Math.max(0, Math.floor((ptrX - SPOT_RADIUS - DOT_SPACING * 0.5) / DOT_SPACING));
        const maxCol = Math.ceil((ptrX + SPOT_RADIUS) / DOT_SPACING);
        const minRow = Math.max(0, Math.floor((ptrY - SPOT_RADIUS - DOT_SPACING * 0.5) / DOT_SPACING));
        const maxRow = Math.ceil((ptrY + SPOT_RADIUS) / DOT_SPACING);
        ctx.fillStyle = brightDotColor;
        for (let r = minRow; r <= maxRow; r++) {
          const dy = r * DOT_SPACING + DOT_SPACING * 0.5;
          if (dy > height) break;
          for (let c = minCol; c <= maxCol; c++) {
            const dx = c * DOT_SPACING + DOT_SPACING * 0.5;
            if (dx > width) break;
            const ox = dx - ptrX;
            const oy = dy - ptrY;
            const dSq = ox * ox + oy * oy;
            if (dSq < SPOT_RADIUS_SQ) {
              const t = 1 - Math.sqrt(dSq) / SPOT_RADIUS;
              const rad = 1.2 + t * 1.4;
              ctx.globalAlpha = 0.25 + t * 0.75;
              ctx.beginPath();
              ctx.arc(dx, dy, rad, 0, Math.PI * 2);
              ctx.fill();
            }
          }
        }
        ctx.globalAlpha = 1;
      }

      // Drifting flat outlined piece silhouettes
      ctx.lineWidth = 1.6;
      for (let i = 0; i < pieces.length; i++) {
        const p = pieces[i];
        const cells = PIECE_CELLS[p.type];
        const bounds = PIECE_BOUNDS[p.type];
        const halfW = (bounds.w * p.cellSize) * 0.5;
        const halfH = (bounds.h * p.cellSize) * 0.5;
        const s = p.cellSize;

        ctx.save();
        ctx.translate(p.x + p.pushX, p.y + p.pushY);
        ctx.rotate(p.rot);
        ctx.fillStyle = hexToRgba(p.color, p.alpha * 0.28);
        ctx.strokeStyle = hexToRgba(p.color, p.alpha);
        for (let j = 0; j < 4; j++) {
          const cx = cells[j][0] * s - halfW + 1;
          const cy = cells[j][1] * s - halfH + 1;
          ctx.fillRect(cx, cy, s - 2, s - 2);
          ctx.strokeRect(cx, cy, s - 2, s - 2);
        }
        ctx.restore();
      }

      // Click ripples + horizontal line-clear sweep bar
      for (let i = 0; i < ripples.length; i++) {
        const r = ripples[i];
        if (!r.active) continue;
        const t = r.elapsed / RIPPLE_DURATION_MS;
        const ease = 1 - (1 - t) * (1 - t);
        const alpha = 1 - t;

        // Expanding ring
        ctx.strokeStyle = hexToRgba(accentHex, alpha * 0.75);
        ctx.lineWidth = 2.5 - t * 1.5;
        ctx.beginPath();
        ctx.arc(r.x, r.y, 10 + ease * 130, 0, Math.PI * 2);
        ctx.stroke();

        // Horizontal line-clear sweep bar
        const sweepW = Math.min(width, 160 + ease * width * 0.9);
        const barH = Math.max(2, (1 - t) * 14);
        ctx.fillStyle = hexToRgba("#93c5fd", alpha * 0.24);
        ctx.fillRect(r.x - sweepW * 0.5, r.y - barH * 0.5, sweepW, barH);
        ctx.fillStyle = hexToRgba("#eef1f5", alpha * 0.5);
        ctx.fillRect(r.x - sweepW * 0.5, r.y - 1, sweepW, 2);
      }
    },

    onTap(x: number, y: number): void {
      const slot = ripples[rippleCursor];
      rippleCursor = (rippleCursor + 1) % MAX_RIPPLES;
      slot.active = true;
      slot.x = x;
      slot.y = y;
      slot.elapsed = 0;
    },

    dispose(): void {
      baseLayer = null;
    },

    debugCounts(): Record<string, number> {
      let activeRipples = 0;
      for (let i = 0; i < ripples.length; i++) {
        if (ripples[i].active) activeRipples++;
      }
      return { pieces: pieces.length, ripples: activeRipples };
    },
  };
}

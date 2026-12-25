import type { PieceType } from "@block-brawl/shared";
import type { GameTheme } from "../../theme/themes.js";
import { PIECE_BOUNDS, PIECE_CELLS, PIECE_TYPES, seededRandom } from "../shapes.js";
import type { HomeScene, OffscreenFactory, OffscreenSurface, PointerState } from "../types.js";

const DOT_SPACING = 26;
const BASE_DOT_R = 2.1;
const LENS_RADIUS = 160;
const LENS_RADIUS_SQ = LENS_RADIUS * LENS_RADIUS;
const MAX_PIECES = 8;
const MAX_BURSTS = 6;
const BURST_DURATION_MS = 550;

interface BouncingPiece {
  type: PieceType;
  color: string;
  x: number;
  y: number;
  vx: number;
  vy: number;
  rot: number;
  vRot: number;
  cellSize: number;
}

interface ComicBurst {
  active: boolean;
  x: number;
  y: number;
  elapsed: number;
  rotOffset: number;
}

export function createPopInkScene(theme: GameTheme, makeOffscreen: OffscreenFactory): HomeScene {
  let width = 1280;
  let height = 720;
  let dpr = 1;
  let baseLayer: OffscreenSurface | null = null;
  let ptrX = 640;
  let ptrY = 360;
  let ptrActive = true;

  const pieces: BouncingPiece[] = [];
  const bursts: ComicBurst[] = [];
  for (let i = 0; i < MAX_BURSTS; i++) {
    bursts.push({ active: false, x: 0, y: 0, elapsed: 0, rotOffset: 0 });
  }
  let burstCursor = 0;
  let tapRng = seededRandom(0x9091a1);

  const paperHex = "#fafaf5";
  const inkHex = "#18181b";
  const dotFill = "rgba(24,24,27,0.10)";
  const dotLensFill = "rgba(24,24,27,0.18)";
  const burstYellow = "#ffcb19";

  function initPieces(): void {
    pieces.length = 0;
    const rng = seededRandom(0x20919c);
    const count = Math.min(MAX_PIECES, Math.max(5, Math.round(width / 200)));
    for (let i = 0; i < count; i++) {
      const type = PIECE_TYPES[i % PIECE_TYPES.length];
      const cellSize = 18 + Math.floor(rng() * 10);
      const speed = 22 + rng() * 24;
      const angle = rng() * Math.PI * 2;
      pieces.push({
        type,
        color: theme.canvas.pieces[type],
        x: 60 + rng() * Math.max(40, width - 120),
        y: 60 + rng() * Math.max(40, height - 120),
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed,
        rot: rng() * Math.PI * 2,
        vRot: (rng() - 0.5) * 0.5,
        cellSize,
      });
    }
  }

  function bakeBaseLayer(): void {
    baseLayer = makeOffscreen(Math.ceil(width * dpr), Math.ceil(height * dpr));
    if (!baseLayer) return;
    const bctx = baseLayer.ctx;
    bctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    drawBaseDirect(bctx);
  }

  function drawBaseDirect(ctx: CanvasRenderingContext2D): void {
    ctx.fillStyle = paperHex;
    ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = dotFill;
    ctx.beginPath();
    let row = 0;
    for (let y = DOT_SPACING * 0.5; y < height + DOT_SPACING; y += DOT_SPACING) {
      const xOff = (row & 1) * (DOT_SPACING * 0.5);
      for (let x = DOT_SPACING * 0.5 - xOff; x < width + DOT_SPACING; x += DOT_SPACING) {
        ctx.moveTo(x + BASE_DOT_R, y);
        ctx.arc(x, y, BASE_DOT_R, 0, Math.PI * 2);
      }
      row++;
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

      for (let i = 0; i < pieces.length; i++) {
        const p = pieces[i];
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.rot += p.vRot * dt;

        const pad = p.cellSize * 2.2;
        if (p.x < pad) {
          p.x = pad;
          p.vx = Math.abs(p.vx);
        } else if (p.x > width - pad) {
          p.x = width - pad;
          p.vx = -Math.abs(p.vx);
        }
        if (p.y < pad) {
          p.y = pad;
          p.vy = Math.abs(p.vy);
        } else if (p.y > height - pad) {
          p.y = height - pad;
          p.vy = -Math.abs(p.vy);
        }
      }

      for (let i = 0; i < bursts.length; i++) {
        const b = bursts[i];
        if (!b.active) continue;
        b.elapsed += dtMs;
        if (b.elapsed >= BURST_DURATION_MS) {
          b.active = false;
        }
      }
    },

    draw(ctx: CanvasRenderingContext2D): void {
      if (baseLayer) {
        ctx.drawImage(baseLayer.canvas, 0, 0, width, height);
      } else {
        drawBaseDirect(ctx);
      }

      // Halftone magnifier lens: only overdraw dots inside the pointer bounding box
      if (ptrActive) {
        const minRow = Math.max(0, Math.floor((ptrY - LENS_RADIUS - DOT_SPACING * 0.5) / DOT_SPACING));
        const maxRow = Math.ceil((ptrY + LENS_RADIUS) / DOT_SPACING);
        ctx.fillStyle = dotLensFill;
        for (let r = minRow; r <= maxRow; r++) {
          const dy = r * DOT_SPACING + DOT_SPACING * 0.5;
          if (dy > height + DOT_SPACING) break;
          const xOff = (r & 1) * (DOT_SPACING * 0.5);
          const minCol = Math.max(0, Math.floor((ptrX - LENS_RADIUS + xOff) / DOT_SPACING));
          const maxCol = Math.ceil((ptrX + LENS_RADIUS + xOff) / DOT_SPACING);
          for (let c = minCol; c <= maxCol; c++) {
            const dx = c * DOT_SPACING + DOT_SPACING * 0.5 - xOff;
            if (dx > width + DOT_SPACING) break;
            const ox = dx - ptrX;
            const oy = dy - ptrY;
            const dSq = ox * ox + oy * oy;
            if (dSq < LENS_RADIUS_SQ) {
              const t = 1 - Math.sqrt(dSq) / LENS_RADIUS;
              const smooth = t * t * (3 - 2 * t);
              const rad = BASE_DOT_R * (1 + smooth * 2.2); // up to 3.2x base
              ctx.beginPath();
              ctx.arc(dx, dy, rad, 0, Math.PI * 2);
              ctx.fill();
            }
          }
        }
      }

      // Bouncing comic pieces with speed lines and hard 3px offset ink shadows
      for (let i = 0; i < pieces.length; i++) {
        const p = pieces[i];
        const vLen = Math.hypot(p.vx, p.vy) || 1;
        const nx = p.vx / vLen;
        const ny = p.vy / vLen;
        const px = -ny;
        const py = nx;

        // 3 short speed lines behind piece
        ctx.strokeStyle = "rgba(24,24,27,0.22)";
        ctx.lineWidth = 2;
        ctx.lineCap = "round";
        ctx.beginPath();
        for (let k = -1; k <= 1; k++) {
          const lat = k * p.cellSize * 0.65;
          const backStart = p.cellSize * 1.4 + Math.abs(k) * 5;
          const backEnd = backStart + 18 + (k === 0 ? 10 : 0);
          ctx.moveTo(p.x - nx * backStart + px * lat, p.y - ny * backStart + py * lat);
          ctx.lineTo(p.x - nx * backEnd + px * lat, p.y - ny * backEnd + py * lat);
        }
        ctx.stroke();

        const cells = PIECE_CELLS[p.type];
        const bounds = PIECE_BOUNDS[p.type];
        const halfW = (bounds.w * p.cellSize) * 0.5;
        const halfH = (bounds.h * p.cellSize) * 0.5;
        const s = p.cellSize;

        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rot);

        // Hard 3px offset ink shadow
        ctx.fillStyle = inkHex;
        for (let j = 0; j < 4; j++) {
          ctx.fillRect(cells[j][0] * s - halfW + 3, cells[j][1] * s - halfH + 3, s, s);
        }

        // Colored bold-outlined cells (2.5px ink)
        ctx.fillStyle = p.color;
        ctx.strokeStyle = inkHex;
        ctx.lineWidth = 2.5;
        ctx.lineJoin = "miter";
        for (let j = 0; j < 4; j++) {
          const cx = cells[j][0] * s - halfW;
          const cy = cells[j][1] * s - halfH;
          ctx.fillRect(cx, cy, s, s);
          ctx.strokeRect(cx, cy, s, s);
        }
        ctx.restore();
      }

      // Comic 10-point starbursts (yellow fill, ink outline, radiating lines — NO text)
      for (let i = 0; i < bursts.length; i++) {
        const b = bursts[i];
        if (!b.active) continue;
        const t = b.elapsed / BURST_DURATION_MS;
        const scale = t < 0.28 ? 0.35 + (t / 0.28) * 0.85 : 1.2 + (t - 0.28) * 0.3;
        const alpha = t < 0.45 ? 1 : 1 - (t - 0.45) / 0.55;
        const outerR = 46 * scale;
        const innerR = 20 * scale;

        ctx.save();
        ctx.translate(b.x, b.y);
        ctx.rotate(b.rotOffset);
        ctx.globalAlpha = Math.max(0, alpha);

        // Radiating ink lines
        ctx.strokeStyle = inkHex;
        ctx.lineWidth = 2.4;
        ctx.lineCap = "round";
        ctx.beginPath();
        for (let k = 0; k < 10; k++) {
          const a = (k / 10) * Math.PI * 2;
          const r0 = outerR + 8;
          const r1 = outerR + 22 + t * 18;
          ctx.moveTo(Math.cos(a) * r0, Math.sin(a) * r0);
          ctx.lineTo(Math.cos(a) * r1, Math.sin(a) * r1);
        }
        ctx.stroke();

        // 10-point starburst polygon
        ctx.beginPath();
        for (let k = 0; k < 20; k++) {
          const a = (k / 20) * Math.PI * 2;
          const r = (k & 1) === 0 ? outerR : innerR;
          const vx = Math.cos(a) * r;
          const vy = Math.sin(a) * r;
          if (k === 0) ctx.moveTo(vx, vy);
          else ctx.lineTo(vx, vy);
        }
        ctx.closePath();
        ctx.fillStyle = burstYellow;
        ctx.fill();
        ctx.lineWidth = 2.8;
        ctx.strokeStyle = inkHex;
        ctx.stroke();

        ctx.restore();
      }
      ctx.globalAlpha = 1;
    },

    onTap(x: number, y: number): void {
      const slot = bursts[burstCursor];
      burstCursor = (burstCursor + 1) % MAX_BURSTS;
      slot.active = true;
      slot.x = x;
      slot.y = y;
      slot.elapsed = 0;
      slot.rotOffset = tapRng() * Math.PI;
    },

    dispose(): void {
      baseLayer = null;
    },

    debugCounts(): Record<string, number> {
      let activeBursts = 0;
      for (let i = 0; i < bursts.length; i++) {
        if (bursts[i].active) activeBursts++;
      }
      return { pieces: pieces.length, ripples: activeBursts };
    },
  };
}

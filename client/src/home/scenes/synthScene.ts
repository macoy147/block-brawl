import type { GameTheme } from "../../theme/themes.js";
import { hexToRgba, seededRandom } from "../shapes.js";
import type { HomeScene, OffscreenFactory, OffscreenSurface, PointerState } from "../types.js";

const MAX_STARS = 90;
const MAX_PULSES = 6;
const PULSE_DURATION_MS = 800;

interface Star {
  x: number;
  y: number;
  phase: number;
  speed: number;
  size: number;
}

interface FloorPulse {
  active: boolean;
  u: number; // normalized offset from vanishing point (-1..1-ish)
  depth: number; // 0 = horizon, 1 = bottom
  elapsed: number;
}

export function createSynthScene(theme: GameTheme, makeOffscreen: OffscreenFactory): HomeScene {
  let width = 1280;
  let height = 720;
  let dpr = 1;
  let skyLayer: OffscreenSurface | null = null;
  let sunLayer: OffscreenSurface | null = null;
  let sunSize = 240;
  let ptrX = 640;
  let ptrY = 360;
  let scrollOffset = 0;
  let gridFlash = 0;
  let timeSec = 0;

  const stars: Star[] = [];
  const pulses: FloorPulse[] = [];
  for (let i = 0; i < MAX_PULSES; i++) {
    pulses.push({ active: false, u: 0, depth: 0.5, elapsed: 0 });
  }
  let pulseCursor = 0;

  const cyanHex = theme.canvas.pieces.I; // #00e5ff
  const magentaHex = theme.canvas.pieces.Z; // #ff3b8d
  const violetHex = "#7c3aed";

  function initStars(): void {
    stars.length = 0;
    const rng = seededRandom(0x57a75);
    const horizonY = height * 0.56;
    const count = Math.min(MAX_STARS, Math.max(45, Math.round((width * horizonY) / 7000)));
    for (let i = 0; i < count; i++) {
      stars.push({
        x: rng() * width,
        y: rng() * (horizonY - 12),
        phase: rng() * Math.PI * 2,
        speed: 1.2 + rng() * 2.4,
        size: rng() > 0.72 ? 2 : 1.5,
      });
    }
  }

  function bakeSky(): void {
    skyLayer = makeOffscreen(Math.ceil(width * dpr), Math.ceil(height * dpr));
    if (!skyLayer) return;
    const sctx = skyLayer.ctx;
    sctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    drawSkyDirect(sctx);
  }

  function drawSkyDirect(ctx: CanvasRenderingContext2D): void {
    const horizonY = height * 0.56;
    const sky = ctx.createLinearGradient(0, 0, 0, horizonY);
    sky.addColorStop(0, "#070515");
    sky.addColorStop(0.55, "#190d40");
    sky.addColorStop(0.88, "#3e1268");
    sky.addColorStop(1, "#6b1866");
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, width, horizonY + 4);

    // Dark indigo ground beneath horizon
    const ground = ctx.createLinearGradient(0, horizonY, 0, height);
    ground.addColorStop(0, "#140933");
    ground.addColorStop(1, "#080514");
    ctx.fillStyle = ground;
    ctx.fillRect(0, horizonY, width, height - horizonY);
  }

  function bakeSun(): void {
    const r = Math.min(130, Math.max(66, Math.min(width, height) * 0.16));
    sunSize = Math.ceil(r * 2 + 24);
    sunLayer = makeOffscreen(Math.ceil(sunSize * dpr), Math.ceil(sunSize * dpr));
    if (!sunLayer) return;
    const sctx = sunLayer.ctx;
    sctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    drawSunDirect(sctx, sunSize * 0.5, sunSize * 0.5, r);
  }

  function drawSunDirect(ctx: CanvasRenderingContext2D, cx: number, cy: number, r: number): void {
    ctx.save();
    // Clip to sun circle
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.clip();

    const grad = ctx.createLinearGradient(cx, cy - r, cx, cy + r);
    grad.addColorStop(0, "#fde047");
    grad.addColorStop(0.35, "#fb923c");
    grad.addColorStop(0.7, "#ff3b8d");
    grad.addColorStop(1, "#b4187a");
    ctx.fillStyle = grad;
    ctx.fillRect(cx - r, cy - r, r * 2, r * 2);

    // Horizontal cut bands widening toward bottom (destination-out when offscreen)
    const canErase = sunLayer !== null;
    ctx.globalCompositeOperation = canErase ? "destination-out" : "source-over";
    ctx.fillStyle = canErase ? "#000" : "#1d0e46";
    let sy = cy + r * 0.04;
    let bandH = Math.max(2, r * 0.025);
    const step = r * 0.115;
    while (sy < cy + r) {
      ctx.fillRect(cx - r - 2, sy, r * 2 + 4, bandH);
      sy += step;
      bandH += r * 0.022;
    }
    ctx.restore();
  }

  return {
    resize(w: number, h: number, nextDpr: number): void {
      width = Math.max(1, w);
      height = Math.max(1, h);
      dpr = Math.max(1, nextDpr);
      ptrX = width * 0.5;
      ptrY = height * 0.5;
      bakeSky();
      bakeSun();
      initStars();
    },

    update(dtMs: number, timeMs: number, pointer: PointerState): void {
      const dt = dtMs / 1000;
      timeSec = timeMs / 1000;
      ptrX = pointer.x;
      ptrY = pointer.y;
      scrollOffset = (scrollOffset + dt * 0.65) % 1;
      if (gridFlash > 0) {
        gridFlash = Math.max(0, gridFlash - dt * 2.2);
      }

      for (let i = 0; i < pulses.length; i++) {
        const p = pulses[i];
        if (!p.active) continue;
        p.elapsed += dtMs;
        if (p.elapsed >= PULSE_DURATION_MS) {
          p.active = false;
        }
      }
    },

    draw(ctx: CanvasRenderingContext2D): void {
      if (skyLayer) {
        ctx.drawImage(skyLayer.canvas, 0, 0, width, height);
      } else {
        drawSkyDirect(ctx);
      }

      const normX = width > 0 ? (ptrX / width - 0.5) * 2 : 0;
      const normY = height > 0 ? (ptrY / height - 0.5) * 2 : 0;
      const horizonY = height * 0.56 + normY * 8;

      // Twinkling 2px stars
      ctx.fillStyle = "#f1eeff";
      for (let i = 0; i < stars.length; i++) {
        const s = stars[i];
        if (s.y > horizonY - 4) continue;
        const a = 0.25 + 0.65 * (0.5 + 0.5 * Math.sin(timeSec * s.speed + s.phase));
        ctx.globalAlpha = a;
        ctx.fillRect(s.x, s.y, s.size, s.size);
      }
      ctx.globalAlpha = 1;

      // Striped neon sun offset left on wide viewports so the Home card doesn't cover it
      const baseSunX = width >= 820 ? width * 0.19 : width * 0.5;
      const sunX = baseSunX + normX * 10;
      const sunY = horizonY - sunSize * 0.22;
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, width, horizonY);
      ctx.clip();
      if (sunLayer) {
        ctx.drawImage(sunLayer.canvas, sunX - sunSize * 0.5, sunY - sunSize * 0.5, sunSize, sunSize);
      } else {
        drawSunDirect(ctx, sunX, sunY, Math.min(130, Math.max(66, Math.min(width, height) * 0.16)));
      }
      ctx.restore();

      // Receding perspective floor grid
      const floorH = Math.max(40, height - horizonY);
      const vpX = width * 0.5 + normX * (width * 0.12);
      const gridBoost = gridFlash * 0.4;

      ctx.strokeStyle = hexToRgba(magentaHex, 0.36 + gridBoost);
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      // Horizontal depth lines (perspective curve z^2.2)
      const hRows = 14;
      for (let i = 0; i < hRows; i++) {
        const t = (i + scrollOffset) / hRows;
        const y = horizonY + Math.pow(t, 2.2) * floorH;
        ctx.moveTo(0, y);
        ctx.lineTo(width, y);
      }
      ctx.stroke();

      // Converging vertical rails
      ctx.strokeStyle = hexToRgba(violetHex, 0.45 + gridBoost * 0.8);
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      const vCols = 14;
      for (let i = -vCols; i <= vCols; i++) {
        const topX = vpX + i * (width / 22);
        const botX = vpX + i * (width / 5.2);
        ctx.moveTo(topX, horizonY);
        ctx.lineTo(botX, height + 2);
      }
      ctx.stroke();

      // Single horizon glow pass (shadowBlur <= 8, immediately reset to 0)
      ctx.save();
      ctx.shadowColor = cyanHex;
      ctx.shadowBlur = 8;
      ctx.strokeStyle = hexToRgba(cyanHex, 0.72 + gridFlash * 0.25);
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(0, horizonY);
      ctx.lineTo(width, horizonY);
      ctx.stroke();
      ctx.shadowBlur = 0;
      ctx.restore();

      // Click pulses: squashed perspective cyan rings along floor plane
      for (let i = 0; i < pulses.length; i++) {
        const p = pulses[i];
        if (!p.active) continue;
        const t = p.elapsed / PULSE_DURATION_MS;
        const ease = 1 - (1 - t) * (1 - t);
        const alpha = 1 - t;
        const cx = vpX + p.u * width * 0.5;
        const cy = horizonY + p.depth * floorH;
        const rx = 18 + ease * (140 + p.depth * 220);
        const ry = rx * (0.16 + p.depth * 0.14);

        ctx.strokeStyle = hexToRgba(cyanHex, alpha * 0.85);
        ctx.lineWidth = 2.6 - t * 1.4;
        ctx.beginPath();
        ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
        ctx.stroke();
      }
    },

    onTap(x: number, y: number): void {
      const horizonY = height * 0.56;
      const floorH = Math.max(40, height - horizonY);
      const slot = pulses[pulseCursor];
      pulseCursor = (pulseCursor + 1) % MAX_PULSES;
      slot.active = true;
      slot.u = width > 0 ? (x - width * 0.5) / (width * 0.5) : 0;
      slot.depth = Math.max(0.08, Math.min(0.95, (y - horizonY) / floorH));
      slot.elapsed = 0;
      gridFlash = 1;
    },

    dispose(): void {
      skyLayer = null;
      sunLayer = null;
    },

    debugCounts(): Record<string, number> {
      let activePulses = 0;
      for (let i = 0; i < pulses.length; i++) {
        if (pulses[i].active) activePulses++;
      }
      return { stars: stars.length, ripples: activePulses };
    },
  };
}

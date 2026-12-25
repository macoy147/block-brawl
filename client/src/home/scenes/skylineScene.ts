import type { GameTheme } from "../../theme/themes.js";
import { PIECE_TYPES, seededRandom } from "../shapes.js";
import type { HomeScene, OffscreenFactory, OffscreenSurface, PointerState } from "../types.js";

const MAX_SPARKLES = 40;
const WIN_LIGHT_RADIUS = 120;
const WIN_LIGHT_RADIUS_SQ = WIN_LIGHT_RADIUS * WIN_LIGHT_RADIUS;
const LAYER_PARALLAX_X = [8, 18, 32];
const LAYER_PARALLAX_Y = [2, 4, 6];

interface BuildingWin {
  lx: number;
  ly: number;
  lit: boolean;
  toggled: boolean;
}

interface Building {
  x: number;
  wCells: number;
  hCells: number;
  color: string;
  windows: BuildingWin[];
}

interface CityLayer {
  cell: number;
  buildings: Building[];
  baked: OffscreenSurface | null;
  padX: number;
  baseY: number;
}

interface Cloud {
  x: number;
  y: number;
  speed: number;
  scale: number;
  pattern: ReadonlyArray<readonly [number, number]>;
}

interface Sparkle {
  active: boolean;
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  elapsed: number;
  life: number;
  color: string;
}

const CLOUD_PATTERNS: ReadonlyArray<ReadonlyArray<readonly [number, number]>> = [
  [
    [1, 0], [2, 0], [0, 1], [1, 1], [2, 1], [3, 1],
  ],
  [
    [1, 0], [2, 0], [3, 0], [0, 1], [1, 1], [2, 1], [3, 1], [4, 1],
  ],
  [
    [0, 1], [1, 1], [2, 1], [1, 0],
  ],
];

export function createSkylineScene(theme: GameTheme, makeOffscreen: OffscreenFactory): HomeScene {
  let width = 1280;
  let height = 720;
  let dpr = 1;
  let skyLayer: OffscreenSurface | null = null;
  let ptrX = 640;
  let ptrY = 360;
  let ptrActive = true;

  const layers: CityLayer[] = [
    { cell: 18, buildings: [], baked: null, padX: 48, baseY: 720 },
    { cell: 24, buildings: [], baked: null, padX: 48, baseY: 720 },
    { cell: 32, buildings: [], baked: null, padX: 48, baseY: 720 },
  ];
  const clouds: Cloud[] = [];
  const sparkles: Sparkle[] = [];
  for (let i = 0; i < MAX_SPARKLES; i++) {
    sparkles.push({ active: false, x: 0, y: 0, vx: 0, vy: 0, size: 5, elapsed: 0, life: 700, color: "#fff3c4" });
  }
  let sparkleCursor = 0;

  const piecePalette = PIECE_TYPES.map((t) => theme.canvas.pieces[t]);
  const sparkleColors = ["#fff3c4", "#ffffff", theme.swatches[2], theme.swatches[1]];
  let tapRng = seededRandom(0x54a7b1);

  function buildCity(): void {
    const rng = seededRandom(0x51a11e);
    const heightBands = [
      { min: 8, max: 18, gapMax: 2 },
      { min: 5, max: 13, gapMax: 1 },
      { min: 3, max: 8, gapMax: 1 },
    ];
    for (let li = 0; li < layers.length; li++) {
      const layer = layers[li];
      const cfg = heightBands[li];
      layer.buildings.length = 0;
      layer.baseY = height;
      const cell = layer.cell;
      let cx = -layer.padX;
      const endX = width + layer.padX + cell * 2;
      while (cx < endX) {
        const wCells = 2 + Math.floor(rng() * 4);
        const hCells = cfg.min + Math.floor(rng() * (cfg.max - cfg.min + 1));
        const color = piecePalette[Math.floor(rng() * piecePalette.length)];
        const windows: BuildingWin[] = [];
        for (let row = 1; row < hCells - 1; row++) {
          for (let col = 0; col < wCells; col++) {
            if (rng() > 0.34) {
              windows.push({
                lx: col * cell,
                ly: row * cell,
                lit: rng() > 0.82,
                toggled: false,
              });
            }
          }
        }
        layer.buildings.push({ x: cx, wCells, hCells, color, windows });
        const gap = rng() > 0.68 ? Math.floor(rng() * (cfg.gapMax + 1)) * cell : 0;
        cx += wCells * cell + gap;
      }
      bakeCityLayer(layer, li);
    }

    clouds.length = 0;
    const cloudCount = Math.max(4, Math.min(8, Math.round(width / 220)));
    for (let i = 0; i < cloudCount; i++) {
      clouds.push({
        x: rng() * (width + 200) - 100,
        y: 40 + rng() * Math.max(120, height * 0.34),
        speed: 6 + rng() * 10,
        scale: 12 + Math.floor(rng() * 10),
        pattern: CLOUD_PATTERNS[i % CLOUD_PATTERNS.length],
      });
    }
  }

  function bakeSky(): void {
    skyLayer = makeOffscreen(Math.ceil(width * dpr), Math.ceil(height * dpr));
    if (!skyLayer) return;
    drawSkyDirect(skyLayer.ctx, true);
  }

  function drawSkyDirect(ctx: CanvasRenderingContext2D, applyTransform: boolean): void {
    if (applyTransform) {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    const grad = ctx.createLinearGradient(0, 0, 0, height);
    grad.addColorStop(0, "#cde7fa");
    grad.addColorStop(0.58, "#e7f4fd");
    grad.addColorStop(1, "#f7fbff");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, width, height);

    // Pale sun disc top-left
    const sunX = Math.max(88, width * 0.14);
    const sunY = Math.max(82, height * 0.16);
    const sunR = Math.min(54, Math.max(34, width * 0.042));
    ctx.fillStyle = "rgba(255,252,232,0.52)";
    ctx.beginPath();
    ctx.arc(sunX, sunY, sunR * 1.45, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#fffdf0";
    ctx.beginPath();
    ctx.arc(sunX, sunY, sunR, 0, Math.PI * 2);
    ctx.fill();
  }

  function bakeCityLayer(layer: CityLayer, li: number): void {
    const bw = Math.ceil((width + layer.padX * 2) * dpr);
    const bh = Math.ceil(height * dpr);
    layer.baked = makeOffscreen(bw, bh);
    if (!layer.baked) return;
    const bctx = layer.baked.ctx;
    bctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    bctx.clearRect(0, 0, width + layer.padX * 2, height);
    bctx.translate(layer.padX, 0);
    drawBuildingsGeometry(bctx, layer, li);
  }

  function drawBuildingsGeometry(ctx: CanvasRenderingContext2D, layer: CityLayer, li: number): void {
    const cell = layer.cell;
    const alpha = li === 0 ? 0.55 : li === 1 ? 0.78 : 0.96;
    const strokeAlpha = li === 0 ? 0.12 : li === 1 ? 0.18 : 0.24;
    ctx.globalAlpha = alpha;

    for (let i = 0; i < layer.buildings.length; i++) {
      const b = layer.buildings[i];
      const topY = layer.baseY - b.hCells * cell;
      ctx.fillStyle = b.color;
      ctx.fillRect(b.x, topY, b.wCells * cell, b.hCells * cell);

      // Subtle bevel edge per cell
      ctx.strokeStyle = `rgba(255,255,255,${strokeAlpha + 0.18})`;
      ctx.lineWidth = 1;
      for (let row = 0; row < b.hCells; row++) {
        const y = topY + row * cell;
        for (let col = 0; col < b.wCells; col++) {
          const x = b.x + col * cell;
          ctx.strokeRect(x + 0.5, y + 0.5, cell - 1, cell - 1);
        }
      }
      ctx.strokeStyle = `rgba(75,92,122,${strokeAlpha})`;
      ctx.strokeRect(b.x + 0.5, topY + 0.5, b.wCells * cell - 1, b.hCells * cell - 1);

      // Base unlit 2-dot windows
      const winW = Math.max(2, Math.floor(cell * 0.14));
      const winH = Math.max(4, Math.floor(cell * 0.34));
      const winGap = Math.max(2, Math.floor(cell * 0.12));
      const totalWinW = winW * 2 + winGap;
      ctx.fillStyle = "rgba(255,255,255,0.62)";
      for (let w = 0; w < b.windows.length; w++) {
        const win = b.windows[w];
        const wx = b.x + win.lx + Math.floor((cell - totalWinW) * 0.5);
        const wy = topY + win.ly + Math.floor((cell - winH) * 0.5);
        ctx.fillRect(wx, wy, winW, winH);
        ctx.fillRect(wx + winW + winGap, wy, winW, winH);
      }
    }
    ctx.globalAlpha = 1;
  }

  return {
    resize(w: number, h: number, nextDpr: number): void {
      width = Math.max(1, w);
      height = Math.max(1, h);
      dpr = Math.max(1, nextDpr);
      ptrX = width * 0.5;
      ptrY = height * 0.5;
      bakeSky();
      buildCity();
    },

    update(dtMs: number, _timeMs: number, pointer: PointerState): void {
      const dt = dtMs / 1000;
      ptrX = pointer.x;
      ptrY = pointer.y;
      ptrActive = pointer.active;

      for (let i = 0; i < clouds.length; i++) {
        const c = clouds[i];
        c.x += c.speed * dt;
        if (c.x > width + 140) {
          c.x = -c.scale * 6;
        }
      }

      for (let i = 0; i < sparkles.length; i++) {
        const s = sparkles[i];
        if (!s.active) continue;
        s.elapsed += dtMs;
        if (s.elapsed >= s.life) {
          s.active = false;
          continue;
        }
        s.x += s.vx * dt;
        s.y += s.vy * dt;
        s.vy -= 18 * dt; // gently float upward
      }
    },

    draw(ctx: CanvasRenderingContext2D): void {
      if (skyLayer) {
        ctx.drawImage(skyLayer.canvas, 0, 0, width, height);
      } else {
        drawSkyDirect(ctx, false);
      }

      const normX = width > 0 ? (ptrX / width - 0.5) * 2 : 0;
      const normY = height > 0 ? (ptrY / height - 0.5) * 2 : 0;

      // Drifting pixel clouds
      ctx.fillStyle = "rgba(255,255,255,0.78)";
      for (let i = 0; i < clouds.length; i++) {
        const c = clouds[i];
        const px = c.x - normX * 10;
        const py = c.y - normY * 3;
        const sz = c.scale;
        for (let k = 0; k < c.pattern.length; k++) {
          ctx.fillRect(px + c.pattern[k][0] * sz, py + c.pattern[k][1] * sz, sz - 1, sz - 1);
        }
      }

      // 3 parallax pastel apartment layers + warm lit windows near pointer
      for (let li = 0; li < layers.length; li++) {
        const layer = layers[li];
        const offX = -normX * LAYER_PARALLAX_X[li];
        const offY = Math.max(0, -normY * LAYER_PARALLAX_Y[li] + 6);
        if (layer.baked) {
          ctx.drawImage(layer.baked.canvas, offX - layer.padX, offY, width + layer.padX * 2, height);
        } else {
          ctx.save();
          ctx.translate(offX, offY);
          drawBuildingsGeometry(ctx, layer, li);
          ctx.restore();
        }

        // Dynamic warm lit windows (always-lit, toggled, or within pointer radius)
        const cell = layer.cell;
        const winW = Math.max(2, Math.floor(cell * 0.14));
        const winH = Math.max(4, Math.floor(cell * 0.34));
        const winGap = Math.max(2, Math.floor(cell * 0.12));
        const totalWinW = winW * 2 + winGap;

        ctx.fillStyle = "#fff3c4";
        for (let i = 0; i < layer.buildings.length; i++) {
          const b = layer.buildings[i];
          const topY = layer.baseY - b.hCells * cell + offY;
          const bx = b.x + offX;
          for (let w = 0; w < b.windows.length; w++) {
            const win = b.windows[w];
            const wx = bx + win.lx + Math.floor((cell - totalWinW) * 0.5);
            const wy = topY + win.ly + Math.floor((cell - winH) * 0.5);
            let show = win.lit !== win.toggled;
            if (!show && ptrActive) {
              const dx = wx + totalWinW * 0.5 - ptrX;
              const dy = wy + winH * 0.5 - ptrY;
              if (dx * dx + dy * dy <= WIN_LIGHT_RADIUS_SQ) {
                show = true;
              }
            }
            if (show) {
              ctx.fillRect(wx, wy, winW, winH);
              ctx.fillRect(wx + winW + winGap, wy, winW, winH);
            }
          }
        }
      }

      // Soft square sparkles from taps
      for (let i = 0; i < sparkles.length; i++) {
        const s = sparkles[i];
        if (!s.active) continue;
        const alpha = 1 - s.elapsed / s.life;
        ctx.globalAlpha = alpha;
        ctx.fillStyle = s.color;
        ctx.fillRect(s.x - s.size * 0.5, s.y - s.size * 0.5, s.size, s.size);
      }
      ctx.globalAlpha = 1;
    },

    onTap(x: number, y: number): void {
      const count = 6 + Math.floor(tapRng() * 5); // 6–10 sparkles
      for (let i = 0; i < count; i++) {
        const slot = sparkles[sparkleCursor];
        sparkleCursor = (sparkleCursor + 1) % MAX_SPARKLES;
        const angle = -Math.PI * 0.85 + tapRng() * Math.PI * 0.7;
        const speed = 28 + tapRng() * 58;
        slot.active = true;
        slot.x = x + (tapRng() - 0.5) * 18;
        slot.y = y + (tapRng() - 0.5) * 12;
        slot.vx = Math.cos(angle) * speed;
        slot.vy = Math.sin(angle) * speed - 12;
        slot.size = 4 + Math.floor(tapRng() * 5);
        slot.elapsed = 0;
        slot.life = 550 + tapRng() * 350;
        slot.color = sparkleColors[Math.floor(tapRng() * sparkleColors.length)];
      }

      // Toggle 3–5 windows near click
      const normX = width > 0 ? (ptrX / width - 0.5) * 2 : 0;
      const normY = height > 0 ? (ptrY / height - 0.5) * 2 : 0;
      let toggled = 0;
      const target = 3 + Math.floor(tapRng() * 3);
      for (let li = layers.length - 1; li >= 0 && toggled < target; li--) {
        const layer = layers[li];
        const offX = -normX * LAYER_PARALLAX_X[li];
        const offY = Math.max(0, -normY * LAYER_PARALLAX_Y[li] + 6);
        const cell = layer.cell;
        for (let i = 0; i < layer.buildings.length && toggled < target; i++) {
          const b = layer.buildings[i];
          const bx = b.x + offX;
          const topY = layer.baseY - b.hCells * cell + offY;
          for (let w = 0; w < b.windows.length && toggled < target; w++) {
            const win = b.windows[w];
            const wx = bx + win.lx + cell * 0.5;
            const wy = topY + win.ly + cell * 0.5;
            const dx = wx - x;
            const dy = wy - y;
            if (dx * dx + dy * dy <= 160 * 160 && tapRng() > 0.35) {
              win.toggled = !win.toggled;
              toggled++;
            }
          }
        }
      }
    },

    dispose(): void {
      skyLayer = null;
      for (let i = 0; i < layers.length; i++) {
        layers[i].baked = null;
      }
    },

    debugCounts(): Record<string, number> {
      let activeSparkles = 0;
      for (let i = 0; i < sparkles.length; i++) {
        if (sparkles[i].active) activeSparkles++;
      }
      return { sparkles: activeSparkles, clouds: clouds.length };
    },
  };
}

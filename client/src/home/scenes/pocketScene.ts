import type { PieceType } from "@block-brawl/shared";
import type { GameTheme } from "../../theme/themes.js";
import { PIECE_BOUNDS, PIECE_CELLS, PIECE_TYPES, seededRandom } from "../shapes.js";
import type { HomeScene, OffscreenFactory, OffscreenSurface, PointerState } from "../types.js";

const CELL = 12;
const MAX_FALLING = 4;
const MAX_TRAIL = 3;
const TRAIL_LIFE_MS = 300;

interface FallingPiece {
  type: PieceType;
  col: number;
  row: number; // float in grid rows
  speed: number; // rows/sec
  tone: number; // 2 or 3
}

interface TrailCell {
  active: boolean;
  col: number;
  row: number;
  elapsed: number;
}

export function createPocketScene(theme: GameTheme, makeOffscreen: OffscreenFactory): HomeScene {
  let width = 1280;
  let height = 720;
  let dpr = 1;
  let cols = 80;
  let rows = 45;
  let gridLayer: OffscreenSurface | null = null;
  let stack = new Uint8Array(0);
  let flashRows = new Uint8Array(0);
  let flashTimerMs = 0;
  let spawnTimerMs = 0;
  let lastPtrCol = -1;
  let lastPtrRow = -1;

  const falling: FallingPiece[] = [];
  const trail: TrailCell[] = [];
  for (let i = 0; i < MAX_TRAIL; i++) {
    trail.push({ active: false, col: 0, row: 0, elapsed: 0 });
  }
  let trailCursor = 0;
  const rng = seededRandom(0x90c4e7);

  // 4-tone sage LCD palette derived from theme swatches
  const tone0 = "#c6d0a4"; // unlit LCD background
  const tone1 = "#a2b07c"; // faint matrix / light shadow
  const tone2 = theme.swatches[1] || "#4d6138"; // mid-dark block tone
  const tone3 = "#1c2a17"; // darkest pixel tone

  function bakeBaseLayer(): void {
    gridLayer = makeOffscreen(Math.ceil(width * dpr), Math.ceil(height * dpr));
    if (!gridLayer) return;
    const gctx = gridLayer.ctx;
    gctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    drawBaseDirect(gctx);
  }

  function drawBaseDirect(ctx: CanvasRenderingContext2D): void {
    ctx.fillStyle = tone0;
    ctx.fillRect(0, 0, width, height);

    // Faint unlit-pixel matrix
    ctx.fillStyle = "rgba(77,97,56,0.12)";
    for (let r = 0; r < rows; r++) {
      const y = r * CELL + 1;
      for (let c = 0; c < cols; c++) {
        ctx.fillRect(c * CELL + 1, y, CELL - 2, CELL - 2);
      }
    }

    // Subtle horizontal LCD scanlines baked once
    ctx.fillStyle = "rgba(28,42,23,0.06)";
    for (let y = 0; y < height; y += 3) {
      ctx.fillRect(0, y, width, 1);
    }
  }

  function resetStack(): void {
    cols = Math.max(8, Math.ceil(width / CELL));
    rows = Math.max(12, Math.ceil(height / CELL));
    stack = new Uint8Array(cols * rows);
    flashRows = new Uint8Array(rows);
    flashTimerMs = 0;
    falling.length = 0;

    // Seed a modest nostalgic stack along the bottom 3–5 rows
    for (let r = rows - 4; r < rows; r++) {
      if (r < 0) continue;
      for (let c = 0; c < cols; c++) {
        if (rng() > 0.36) {
          stack[r * cols + c] = rng() > 0.45 ? 2 : 1;
        }
      }
    }
    spawnAtColumn(Math.floor(cols * 0.25));
    spawnAtColumn(Math.floor(cols * 0.72));
  }

  function spawnAtColumn(rawCol: number): void {
    if (falling.length >= MAX_FALLING) return;
    const type = PIECE_TYPES[Math.floor(rng() * PIECE_TYPES.length)];
    const bw = PIECE_BOUNDS[type].w;
    const col = Math.max(0, Math.min(Math.max(0, cols - bw), rawCol));
    falling.push({
      type,
      col,
      row: -PIECE_BOUNDS[type].h,
      speed: 2.6 + rng() * 1.4,
      tone: rng() > 0.45 ? 3 : 2,
    });
  }

  function canFit(p: FallingPiece, testRow: number): boolean {
    const cells = PIECE_CELLS[p.type];
    for (let i = 0; i < 4; i++) {
      const c = p.col + cells[i][0];
      const r = Math.floor(testRow) + cells[i][1];
      if (c < 0 || c >= cols || r >= rows) return false;
      if (r >= 0 && stack[r * cols + c] > 0) return false;
    }
    return true;
  }

  function lockPiece(p: FallingPiece): void {
    const cells = PIECE_CELLS[p.type];
    const baseR = Math.floor(p.row);
    for (let i = 0; i < 4; i++) {
      const c = p.col + cells[i][0];
      const r = baseR + cells[i][1];
      if (r >= 0 && r < rows && c >= 0 && c < cols) {
        stack[r * cols + c] = p.tone;
      }
    }

    // Check for full rows to flash & clear (or trim if stack climbs near the top)
    let foundFull = 0;
    for (let r = rows - 1; r >= 0; r--) {
      let full = true;
      for (let c = 0; c < cols; c++) {
        if (stack[r * cols + c] === 0) {
          full = false;
          break;
        }
      }
      if (full) {
        flashRows[r] = 1;
        foundFull++;
      }
    }
    if (foundFull > 0) {
      flashTimerMs = 260;
      return;
    }

    // Keep attract mode tidy: if stack reaches top 40%, gently clear bottom 4 rows
    const trimThreshold = Math.max(2, Math.floor(rows * 0.42));
    for (let c = 0; c < cols; c++) {
      if (stack[trimThreshold * cols + c] > 0) {
        for (let r = rows - 1; r >= rows - 4; r--) {
          if (r >= 0) flashRows[r] = 1;
        }
        flashTimerMs = 260;
        break;
      }
    }
  }

  function clearFlashedRows(): void {
    let writeRow = rows - 1;
    for (let r = rows - 1; r >= 0; r--) {
      if (flashRows[r]) {
        flashRows[r] = 0;
        continue;
      }
      if (writeRow !== r) {
        for (let c = 0; c < cols; c++) {
          stack[writeRow * cols + c] = stack[r * cols + c];
        }
      }
      writeRow--;
    }
    for (let r = writeRow; r >= 0; r--) {
      for (let c = 0; c < cols; c++) {
        stack[r * cols + c] = 0;
      }
    }
  }

  function drawLcdCell(ctx: CanvasRenderingContext2D, c: number, r: number, color: string): void {
    const x = c * CELL + 1;
    const y = r * CELL + 1;
    const sz = CELL - 2;
    ctx.fillStyle = color;
    ctx.fillRect(x, y, sz, sz);
    ctx.fillStyle = tone0;
    ctx.fillRect(x + 2, y + 2, 2, 2);
  }

  return {
    resize(w: number, h: number, nextDpr: number): void {
      width = Math.max(1, w);
      height = Math.max(1, h);
      dpr = Math.max(1, nextDpr);
      resetStack();
      bakeBaseLayer();
    },

    update(dtMs: number, _timeMs: number, pointer: PointerState): void {
      const dt = dtMs / 1000;

      // Update 3-cell pixel cursor trail
      if (pointer.active) {
        const pc = Math.floor(pointer.x / CELL);
        const pr = Math.floor(pointer.y / CELL);
        if (pc !== lastPtrCol || pr !== lastPtrRow) {
          lastPtrCol = pc;
          lastPtrRow = pr;
          const slot = trail[trailCursor];
          trailCursor = (trailCursor + 1) % MAX_TRAIL;
          slot.active = true;
          slot.col = pc;
          slot.row = pr;
          slot.elapsed = 0;
        }
      }
      for (let i = 0; i < trail.length; i++) {
        const t = trail[i];
        if (!t.active) continue;
        t.elapsed += dtMs;
        if (t.elapsed >= TRAIL_LIFE_MS) t.active = false;
      }

      if (flashTimerMs > 0) {
        flashTimerMs -= dtMs;
        if (flashTimerMs <= 0) {
          flashTimerMs = 0;
          clearFlashedRows();
        }
        return;
      }

      spawnTimerMs += dtMs;
      if (spawnTimerMs >= 1650 && falling.length < 3) {
        spawnTimerMs = 0;
        spawnAtColumn(Math.floor(rng() * Math.max(1, cols - 3)));
      }

      for (let i = falling.length - 1; i >= 0; i--) {
        const p = falling[i];
        const nextRow = p.row + p.speed * dt;
        if (canFit(p, nextRow)) {
          p.row = nextRow;
        } else {
          lockPiece(p);
          falling.splice(i, 1);
        }
      }
    },

    draw(ctx: CanvasRenderingContext2D): void {
      if (gridLayer) {
        ctx.drawImage(gridLayer.canvas, 0, 0, width, height);
      } else {
        drawBaseDirect(ctx);
      }

      const blinkOn = flashTimerMs > 0 && Math.floor(flashTimerMs / 65) % 2 === 0;

      // Stacked LCD pixels
      for (let r = 0; r < rows; r++) {
        const isFlashing = flashRows[r] === 1;
        for (let c = 0; c < cols; c++) {
          const val = stack[r * cols + c];
          if (val === 0) continue;
          if (isFlashing) {
            ctx.fillStyle = blinkOn ? tone3 : tone1;
            ctx.fillRect(c * CELL + 1, r * CELL + 1, CELL - 2, CELL - 2);
            continue;
          }
          drawLcdCell(ctx, c, r, val === 3 ? tone3 : val === 2 ? tone2 : tone1);
        }
      }

      // Active falling pieces
      for (let i = 0; i < falling.length; i++) {
        const p = falling[i];
        const cells = PIECE_CELLS[p.type];
        const baseR = Math.floor(p.row);
        const colColor = p.tone === 3 ? tone3 : tone2;
        for (let j = 0; j < 4; j++) {
          const r = baseR + cells[j][1];
          if (r < 0 || r >= rows) continue;
          drawLcdCell(ctx, p.col + cells[j][0], r, colColor);
        }
      }

      // 3-cell decaying pixel cursor trail
      for (let i = 0; i < trail.length; i++) {
        const t = trail[i];
        if (!t.active) continue;
        const alpha = 1 - t.elapsed / TRAIL_LIFE_MS;
        ctx.globalAlpha = alpha * 0.85;
        drawLcdCell(ctx, t.col, t.row, tone3);
      }
      ctx.globalAlpha = 1;
    },

    onTap(x: number, _y: number): void {
      spawnAtColumn(Math.floor(x / CELL));
    },

    dispose(): void {
      gridLayer = null;
    },

    debugCounts(): Record<string, number> {
      return { falling: falling.length, trail: MAX_TRAIL };
    },
  };
}

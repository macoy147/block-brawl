import type { Rect } from "../game/Layout.js";

export type BoardCardRole = "mid-self" | "mid-opp" | "runner" | "winner" | "solo";

export interface BoardAnchorResult {
  rect: Rect;
  cardRect: Rect;
  mountW: number;
  mountH: number;
  isSelf: boolean;
  isCompact: boolean;
}

export interface BoardVideoBox {
  left: number;
  top: number;
  width: number;
  height: number;
  compactHeader: boolean;
}

export interface ComputeBoardVideoBoxInput {
  role: BoardCardRole;
  anchor: BoardAnchorResult | null;
  mountW: number;
  mountH: number;
  postMatchActive: boolean;
  videoAspect?: number | null;
}

function clamp(value: number, min: number, max: number): number {
  if (max < min) return min;
  return Math.max(min, Math.min(max, value));
}

function fitAspect(
  maxW: number,
  maxH: number,
  headerH: number,
  aspect: number | null | undefined,
  minW: number,
): { w: number; h: number } {
  const safeMaxW = Math.max(40, maxW);
  const safeMaxH = Math.max(headerH + 36, maxH);
  const maxBodyH = Math.max(36, safeMaxH - headerH);
  const a = aspect && Number.isFinite(aspect) && aspect > 0.25 && aspect < 4 ? aspect : 0.78;

  let bodyW = safeMaxW;
  let bodyH = bodyW / a;
  if (bodyH > maxBodyH) {
    bodyH = maxBodyH;
    bodyW = bodyH * a;
  }

  // Keep card wide enough for header text when aspect is extremely tall, without exceeding slot bounds
  const finalW = Math.min(safeMaxW, Math.max(Math.min(safeMaxW, minW), Math.round(bodyW)));
  const finalH = Math.min(safeMaxH, Math.round(bodyH) + headerH);
  return { w: finalW, h: finalH };
}

/**
 * Computes a compact, aspect-ratio-fitted video card box anchored to the player's board.
 * Returns `null` when a mid-match opponent video should be skipped (tiny mobile opponent strips)
 * so neighboring boards and the active player's board are never covered.
 */
export function computeBoardVideoBox(input: ComputeBoardVideoBoxInput): BoardVideoBox | null {
  const { role, anchor, postMatchActive, videoAspect } = input;
  const mountW = anchor?.mountW || input.mountW;
  const mountH = anchor?.mountH || input.mountH;
  const isCompact = anchor ? anchor.isCompact : mountW < 720 || mountH > mountW * 1.15;

  const pad = 8;
  const topPad = postMatchActive ? 48 : 8;
  const availW = Math.max(100, mountW - pad * 2);
  const availH = Math.max(100, mountH - topPad - pad);

  if (role === "mid-opp") {
    if (!anchor) {
      const fitted = fitAspect(Math.min(180, availW), Math.min(200, availH), 26, videoAspect, 110);
      return {
        left: Math.round(clamp((mountW - fitted.w) / 2, pad, Math.max(pad, mountW - pad - fitted.w))),
        top: Math.round(clamp(topPad + (availH - fitted.h) / 2, topPad, Math.max(topPad, mountH - pad - fitted.h))),
        width: fitted.w,
        height: fitted.h,
        compactHeader: fitted.w < 155,
      };
    }

    // On mobile / compact opponent strips, skip floating opponent videos so gameplay stays clear
    if (isCompact && (anchor.cardRect.w < 110 || anchor.cardRect.h < 100)) {
      return null;
    }

    const inset = 2;
    const minLeft = anchor.cardRect.x + inset;
    const minTop = anchor.cardRect.y + inset;
    const slotW = Math.max(40, anchor.cardRect.w - inset * 2);
    const slotH = Math.max(40, anchor.cardRect.h - inset * 2);
    const maxW = Math.min(slotW, 240, availW);
    const maxH = Math.min(slotH, 300, availH);
    const compactHeader = maxW < 155;
    const headerH = compactHeader ? 24 : 28;
    const fitted = fitAspect(maxW, maxH, headerH, videoAspect, Math.min(maxW, 74));

    const maxLeft = Math.max(minLeft, anchor.cardRect.x + anchor.cardRect.w - inset - fitted.w);
    const maxTop = Math.max(minTop, anchor.cardRect.y + anchor.cardRect.h - inset - fitted.h);
    const cx = anchor.cardRect.x + anchor.cardRect.w / 2;
    const cy = anchor.cardRect.y + anchor.cardRect.h / 2;

    const slotLeft = clamp(cx - fitted.w / 2, minLeft, maxLeft);
    const slotTop = clamp(cy - fitted.h / 2, minTop, maxTop);

    return {
      left: Math.round(clamp(slotLeft, pad, Math.max(pad, mountW - pad - fitted.w))),
      top: Math.round(clamp(slotTop, topPad, Math.max(topPad, mountH - pad - fitted.h))),
      width: fitted.w,
      height: fitted.h,
      compactHeader: fitted.w < 155,
    };
  }

  let maxW = availW;
  let maxH = availH;
  let headerH = 28;
  let minW = 160;
  let cx = mountW / 2;
  let cy = topPad + availH / 2;

  if (anchor) {
    cx = anchor.rect.x + anchor.rect.w / 2;
    cy = anchor.rect.y + anchor.rect.h / 2;
  }

  switch (role) {
    case "mid-self": {
      if (isCompact) {
        maxW = Math.min(Math.max(anchor?.rect.w ?? 200, 190), mountW * 0.78, availW);
        maxH = Math.min(Math.max((anchor?.rect.h ?? 260) * 0.72, 200), mountH * 0.56, availH);
      } else {
        maxW = Math.min(Math.max(anchor?.rect.w ?? 240, 210), 290, availW);
        maxH = Math.min(Math.max((anchor?.rect.h ?? 360) * 0.72, 230), 360, availH);
      }
      headerH = 28;
      minW = Math.min(maxW, 160);
      break;
    }

    case "runner": {
      if (isCompact) {
        maxW = Math.min(230, mountW * 0.66, availW);
        maxH = Math.min(270, availH * 0.56);
        if (anchor && !anchor.isSelf) {
          cx = mountW / 2;
          cy = topPad + availH * 0.48;
        }
      } else {
        maxW = Math.min(280, mountW * 0.34, availW);
        maxH = Math.min(310, availH * 0.62);
      }
      headerH = 28;
      minW = Math.min(maxW, 155);
      break;
    }

    case "winner": {
      if (isCompact) {
        maxW = Math.min(320, mountW * 0.86, availW);
        maxH = Math.min(390, availH * 0.76);
        cx = mountW / 2;
        cy = topPad + availH / 2;
      } else {
        maxW = Math.min(430, mountW * 0.46, availW);
        maxH = Math.min(430, availH * 0.78);
      }
      headerH = 30;
      minW = Math.min(maxW, 195);
      break;
    }

    case "solo": {
      if (isCompact) {
        maxW = Math.min(290, mountW * 0.8, availW);
        maxH = Math.min(340, availH * 0.68);
        cx = mountW / 2;
        cy = topPad + availH / 2;
      } else {
        maxW = Math.min(360, mountW * 0.44, availW);
        maxH = Math.min(380, availH * 0.72);
      }
      headerH = 28;
      minW = Math.min(maxW, 180);
      break;
    }
  }

  const fitted = fitAspect(maxW, maxH, headerH, videoAspect, minW);
  const left = clamp(cx - fitted.w / 2, pad, Math.max(pad, mountW - pad - fitted.w));
  const top = clamp(cy - fitted.h / 2, topPad, Math.max(topPad, mountH - pad - fitted.h));

  return {
    left: Math.round(left),
    top: Math.round(top),
    width: fitted.w,
    height: fitted.h,
    compactHeader: fitted.w < 155,
  };
}

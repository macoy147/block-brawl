export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface OpponentSlotLayout {
  index: number;
  card: Rect;
  header: Rect;
  footer: Rect;
  warningBar: Rect;
  board: Rect;
  cellSize: number;
}

export interface MatchLayout {
  isCompact: boolean;
  isHorizontal: boolean;
  canvasW: number;
  canvasH: number;
  mapCols: number;
  mapRows: number;
  myCellSize: number;
  myHold: Rect;
  myWarningBar: Rect;
  myBoard: Rect;
  myNext: Rect;
  myStats: Rect;
  opponentsArea: Rect | null;
  leftOpponentsArea: Rect | null;
  rightOpponentsArea: Rect | null;
  opponents: OpponentSlotLayout[];
}

export interface LayoutInput {
  canvasW: number;
  canvasH: number;
  mapCols: number;
  mapRows: number;
  nextCount: number;
  opponentCount: number;
  isHorizontal?: boolean;
}

const OUTER_PAD = 10;
const PANEL_GAP = 8;
const WARN_W = 12;
const WARN_GAP = 5;
const OPP_WARN_W = 5;
const OPP_WARN_GAP = 3;
const OPP_WARN_H_HORIZ = 5;
const OPP_WARN_GAP_HORIZ = 3;
const OPP_HEADER_H = 19;
const OPP_FOOTER_H = 14;
const OPP_CARD_PAD = 5;
const OPP_CARD_GAP = 8;
const DIVIDER_GAP = 14;

function computeCompactHorizontalLayout(input: LayoutInput): MatchLayout {
  const { canvasW, canvasH, mapCols, mapRows, opponentCount } = input;
  const pad = 8;
  const hudH = 50;
  const hudGap = 6;
  const warnH = 6;
  const warnGap = 4;
  const headerReserve = 16;
  const isSolo = opponentCount <= 0;

  let opponentsArea: Rect | null = null;
  const opponents: OpponentSlotLayout[] = [];
  let ownTop = pad;

  const gridRows = opponentCount <= 4 ? 1 : 2;
  const gridCols = Math.ceil(opponentCount / Math.max(1, gridRows));
  const maxStripH = gridRows === 1 ? Math.floor(canvasH * 0.21) : Math.floor(canvasH * 0.30);
  const stripH = Math.max(66, Math.min(126, maxStripH));

  if (!isSolo) {
    opponentsArea = { x: pad, y: pad, w: canvasW - pad * 2, h: stripH };
    ownTop = opponentsArea.y + opponentsArea.h + 8;
  }

  const availW = Math.max(80, canvasW - pad * 2);
  const availH = Math.max(60, canvasH - ownTop - pad - hudH - hudGap - headerReserve - warnH - warnGap);
  const myCellSize = Math.max(4, Math.floor(Math.min(availW / mapCols, availH / mapRows)));
  const myBoardW = myCellSize * mapCols;
  const myBoardH = myCellSize * mapRows;

  if (!isSolo && opponentsArea) {
    const cardGap = 5;
    const cardPad = 3;
    const oppHeaderH = 13;
    const oppWarnH = 3;
    const oppWarnGap = 2;

    const cardW = (opponentsArea.w - cardGap * (gridCols - 1)) / gridCols;
    const cardH = (opponentsArea.h - cardGap * (gridRows - 1)) / gridRows;
    const availBW = Math.max(4, cardW - cardPad * 2);
    const availBH = Math.max(4, cardH - cardPad * 2 - oppHeaderH - oppWarnH - oppWarnGap);
    const rawOppCell = Math.max(1, Math.min(availBW / mapCols, availBH / mapRows));
    const oppCell = Math.max(1, Math.min(rawOppCell, myCellSize - 0.5, myCellSize * 0.75));

    for (let i = 0; i < opponentCount; i++) {
      const r = Math.floor(i / gridCols);
      const c = i % gridCols;
      const cx = opponentsArea.x + c * (cardW + cardGap);
      const cy = opponentsArea.y + r * (cardH + cardGap);
      const boardW = oppCell * mapCols;
      const boardH = oppCell * mapRows;
      const boardX = cx + (cardW - boardW) / 2;
      const boardY = cy + cardPad + oppHeaderH;

      opponents.push({
        index: i,
        card: { x: cx, y: cy, w: cardW, h: cardH },
        header: { x: cx + cardPad, y: cy + 2, w: Math.max(10, cardW - cardPad * 2), h: oppHeaderH - 2 },
        footer: { x: 0, y: 0, w: 0, h: 0 },
        board: { x: boardX, y: boardY, w: boardW, h: boardH },
        warningBar: { x: boardX, y: boardY + boardH + oppWarnGap, w: boardW, h: oppWarnH },
        cellSize: oppCell,
      });
    }
  }

  const hudW = availW;
  const holdW = 52;
  const statsW = 60;
  const hudItemGap = 6;
  const nextW = Math.max(60, hudW - holdW - statsW - hudItemGap * 2);

  const totalOwnH = hudH + hudGap + headerReserve + myBoardH + warnGap + warnH;
  const hudY = ownTop + Math.max(0, Math.floor((canvasH - ownTop - pad - totalOwnH) / 2));
  const boardX = Math.floor((canvasW - myBoardW) / 2);
  const boardY = hudY + hudH + hudGap + headerReserve;

  return {
    isCompact: true,
    isHorizontal: true,
    canvasW,
    canvasH,
    mapCols,
    mapRows,
    myCellSize,
    myHold: { x: pad, y: hudY, w: holdW, h: hudH },
    myStats: { x: pad + holdW + hudItemGap, y: hudY, w: statsW, h: hudH },
    myNext: { x: pad + holdW + statsW + hudItemGap * 2, y: hudY, w: nextW, h: hudH },
    myBoard: { x: boardX, y: boardY, w: myBoardW, h: myBoardH },
    myWarningBar: { x: boardX, y: boardY + myBoardH + warnGap, w: myBoardW, h: warnH },
    opponentsArea,
    leftOpponentsArea: null,
    rightOpponentsArea: null,
    opponents,
  };
}

function computeHorizontalWingGrid(
  count: number,
  area: Rect,
  mapCols: number,
  mapRows: number,
  maxAllowedCell?: number,
): { cols: number; rows: number; cellSize: number; cardW: number; cardH: number } {
  let best = {
    cols: 1,
    rows: count,
    cellSize: 1,
    cardW: area.w,
    cardH: area.h / Math.max(1, count),
  };

  for (let gridCols = 1; gridCols <= count; gridCols++) {
    const gridRows = Math.ceil(count / gridCols);
    const maxCardW = (area.w - OPP_CARD_GAP * (gridCols - 1)) / gridCols;
    const maxCardH = (area.h - OPP_CARD_GAP * (gridRows - 1)) / gridRows;
    const availBoardW = maxCardW - OPP_CARD_PAD * 2;
    const availBoardH = maxCardH - OPP_CARD_PAD * 2 - OPP_HEADER_H - OPP_WARN_H_HORIZ - OPP_WARN_GAP_HORIZ - OPP_FOOTER_H;
    if (availBoardW <= 0 || availBoardH <= 0) continue;

    const maxCell = Math.floor(Math.min(availBoardW / mapCols, availBoardH / mapRows));
    const cell = maxAllowedCell !== undefined ? Math.min(maxAllowedCell, maxCell) : maxCell;
    if (cell <= 0) continue;

    const neededBoardW = cell * mapCols;
    const neededBoardH = cell * mapRows;
    const cardW = Math.min(maxCardW, Math.max(neededBoardW + OPP_CARD_PAD * 2, 96));
    const cardH = Math.min(
      maxCardH,
      neededBoardH + OPP_CARD_PAD * 2 + OPP_HEADER_H + OPP_WARN_H_HORIZ + OPP_WARN_GAP_HORIZ + OPP_FOOTER_H,
    );

    const emptySlots = gridCols * gridRows - count;
    const bestEmpty = best.cols * best.rows - count;
    if (cell > best.cellSize || (cell === best.cellSize && emptySlots < bestEmpty)) {
      best = { cols: gridCols, rows: gridRows, cellSize: cell, cardW, cardH };
    }
  }

  return best;
}

function populateHorizontalWing(
  opponents: OpponentSlotLayout[],
  startIndex: number,
  count: number,
  area: Rect,
  grid: { cols: number; rows: number; cellSize: number; cardW: number; cardH: number },
  mapCols: number,
  mapRows: number,
  alignX: number,
): void {
  const totalGridW = grid.cols * grid.cardW + (grid.cols - 1) * OPP_CARD_GAP;
  const totalGridH = grid.rows * grid.cardH + (grid.rows - 1) * OPP_CARD_GAP;
  const startX = area.x + Math.floor((area.w - totalGridW) * alignX);
  const startY = area.y + Math.floor((area.h - totalGridH) / 2);

  for (let i = 0; i < count; i++) {
    const r = Math.floor(i / grid.cols);
    const c = i % grid.cols;
    const cx = startX + c * (grid.cardW + OPP_CARD_GAP);
    const cy = startY + r * (grid.cardH + OPP_CARD_GAP);
    const card: Rect = { x: cx, y: cy, w: grid.cardW, h: grid.cardH };
    const header: Rect = {
      x: cx + OPP_CARD_PAD,
      y: cy + OPP_CARD_PAD - 1,
      w: grid.cardW - OPP_CARD_PAD * 2,
      h: OPP_HEADER_H - 2,
    };

    const boardW = grid.cellSize * mapCols;
    const boardH = grid.cellSize * mapRows;
    const oppBoardX = cx + Math.floor((grid.cardW - boardW) / 2);
    const oppBoardY = cy + OPP_CARD_PAD + OPP_HEADER_H;

    opponents.push({
      index: startIndex + i,
      card,
      header,
      footer: {
        x: cx + OPP_CARD_PAD,
        y: oppBoardY + boardH + OPP_WARN_GAP_HORIZ + OPP_WARN_H_HORIZ + 2,
        w: grid.cardW - OPP_CARD_PAD * 2,
        h: OPP_FOOTER_H - 2,
      },
      board: { x: oppBoardX, y: oppBoardY, w: boardW, h: boardH },
      warningBar: {
        x: oppBoardX,
        y: oppBoardY + boardH + OPP_WARN_GAP_HORIZ,
        w: boardW,
        h: OPP_WARN_H_HORIZ,
      },
      cellSize: grid.cellSize,
    });
  }
}

function computeDesktopHorizontalLayout(input: LayoutInput): MatchLayout {
  const { canvasW, canvasH, mapCols, mapRows, opponentCount } = input;
  const hudH = 74;
  const hudGap = 10;
  const headerReserve = 20;
  const warnH = 10;
  const warnGap = 6;
  const maxOwnBoardW = Math.max(480, Math.floor(canvasW * 0.375));

  const availBoardH = Math.max(
    80,
    canvasH - OUTER_PAD * 2 - headerReserve - hudH - hudGap - warnH - warnGap,
  );
  const myCellSize = Math.max(6, Math.floor(Math.min(availBoardH / mapRows, maxOwnBoardW / mapCols)));
  const myBoardW = myCellSize * mapCols;
  const myBoardH = myCellSize * mapRows;

  const ownColumnW = Math.max(myBoardW, 290);
  const isSolo = opponentCount <= 0;
  const colX = Math.floor((canvasW - ownColumnW) / 2);

  const totalOwnH = hudH + hudGap + headerReserve + myBoardH + warnGap + warnH;
  const hudY = Math.max(OUTER_PAD, Math.floor((canvasH - totalOwnH) / 2));
  const boardX = colX + Math.floor((ownColumnW - myBoardW) / 2);
  const boardY = hudY + hudH + hudGap + headerReserve;

  const holdW = 78;
  const statsW = 96;
  const hudItemGap = 8;
  const nextW = Math.max(96, ownColumnW - holdW - statsW - hudItemGap * 2);

  const myHold: Rect = { x: colX, y: hudY, w: holdW, h: hudH };
  const myStats: Rect = { x: colX + holdW + hudItemGap, y: hudY, w: statsW, h: hudH };
  const myNext: Rect = { x: colX + holdW + statsW + hudItemGap * 2, y: hudY, w: nextW, h: hudH };
  const myBoard: Rect = { x: boardX, y: boardY, w: myBoardW, h: myBoardH };
  const myWarningBar: Rect = { x: boardX, y: boardY + myBoardH + warnGap, w: myBoardW, h: warnH };

  if (isSolo) {
    return {
      isCompact: false,
      isHorizontal: true,
      canvasW,
      canvasH,
      mapCols,
      mapRows,
      myCellSize,
      myHold,
      myWarningBar,
      myBoard,
      myNext,
      myStats,
      opponentsArea: null,
      leftOpponentsArea: null,
      rightOpponentsArea: null,
      opponents: [],
    };
  }

  const leftCount = Math.floor(opponentCount / 2);
  const rightCount = opponentCount - leftCount;
  const leftRightEdge = colX - DIVIDER_GAP;
  const rightStartX = colX + ownColumnW + DIVIDER_GAP;

  const leftOpponentsArea: Rect | null =
    leftCount > 0
      ? {
          x: OUTER_PAD,
          y: OUTER_PAD,
          w: Math.max(100, leftRightEdge - OUTER_PAD),
          h: Math.max(120, canvasH - OUTER_PAD * 2),
        }
      : null;

  const rightOpponentsArea: Rect | null =
    rightCount > 0
      ? {
          x: rightStartX,
          y: OUTER_PAD,
          w: Math.max(100, canvasW - rightStartX - OUTER_PAD),
          h: Math.max(120, canvasH - OUTER_PAD * 2),
        }
      : null;

  const oppMaxCell = Math.max(7, Math.min(myCellSize - 2, Math.floor(myCellSize * 0.64)));

  const leftBest = leftOpponentsArea
    ? computeHorizontalWingGrid(leftCount, leftOpponentsArea, mapCols, mapRows, oppMaxCell)
    : null;
  const rightBest = rightOpponentsArea
    ? computeHorizontalWingGrid(rightCount, rightOpponentsArea, mapCols, mapRows, oppMaxCell)
    : null;

  let uniformCell = oppMaxCell;
  if (leftBest && rightBest) {
    uniformCell = Math.min(oppMaxCell, leftBest.cellSize, rightBest.cellSize);
  } else if (leftBest) {
    uniformCell = Math.min(oppMaxCell, leftBest.cellSize);
  } else if (rightBest) {
    uniformCell = Math.min(oppMaxCell, rightBest.cellSize);
  }

  const opponents: OpponentSlotLayout[] = [];
  if (leftOpponentsArea && leftBest) {
    const grid =
      leftBest.cellSize !== uniformCell
        ? computeHorizontalWingGrid(leftCount, leftOpponentsArea, mapCols, mapRows, uniformCell)
        : leftBest;
    populateHorizontalWing(opponents, 0, leftCount, leftOpponentsArea, grid, mapCols, mapRows, 0.72);
  }
  if (rightOpponentsArea && rightBest) {
    const grid =
      rightBest.cellSize !== uniformCell
        ? computeHorizontalWingGrid(rightCount, rightOpponentsArea, mapCols, mapRows, uniformCell)
        : rightBest;
    populateHorizontalWing(opponents, leftCount, rightCount, rightOpponentsArea, grid, mapCols, mapRows, 0.28);
  }

  return {
    isCompact: false,
    isHorizontal: true,
    canvasW,
    canvasH,
    mapCols,
    mapRows,
    myCellSize,
    myHold,
    myWarningBar,
    myBoard,
    myNext,
    myStats,
    opponentsArea: rightOpponentsArea,
    leftOpponentsArea,
    rightOpponentsArea,
    opponents,
  };
}

function computeBestOpponentGrid(
  count: number,
  area: Rect,
  mapCols: number,
  mapRows: number,
  maxAllowedCell?: number,
): { cols: number; rows: number; cellSize: number; cardW: number; cardH: number } {
  let best = {
    cols: 1,
    rows: count,
    cellSize: 1,
    cardW: area.w,
    cardH: area.h / Math.max(1, count),
  };

  for (let gridCols = 1; gridCols <= count; gridCols++) {
    const gridRows = Math.ceil(count / gridCols);
    const maxCardW = (area.w - OPP_CARD_GAP * (gridCols - 1)) / gridCols;
    const maxCardH = (area.h - OPP_CARD_GAP * (gridRows - 1)) / gridRows;
    const availBoardW = maxCardW - OPP_CARD_PAD * 2 - OPP_WARN_W - OPP_WARN_GAP;
    const availBoardH = maxCardH - OPP_CARD_PAD * 2 - OPP_HEADER_H - OPP_FOOTER_H;
    if (availBoardW <= 0 || availBoardH <= 0) continue;

    const maxCell = Math.floor(Math.min(availBoardW / mapCols, availBoardH / mapRows));
    const cell = maxAllowedCell !== undefined ? Math.min(maxAllowedCell, maxCell) : maxCell;
    if (cell <= 0) continue;

    const neededBoardW = cell * mapCols;
    const neededBoardH = cell * mapRows;
    const cardW = Math.min(maxCardW, Math.max(neededBoardW + OPP_CARD_PAD * 2 + OPP_WARN_W + OPP_WARN_GAP, 96));
    const cardH = Math.min(maxCardH, neededBoardH + OPP_CARD_PAD * 2 + OPP_HEADER_H + OPP_FOOTER_H);

    // Prefer largest cell size; tie-break by fewer wasted empty slots / wider aspect
    const emptySlots = gridCols * gridRows - count;
    const bestEmpty = best.cols * best.rows - count;
    if (cell > best.cellSize || (cell === best.cellSize && emptySlots < bestEmpty)) {
      best = { cols: gridCols, rows: gridRows, cellSize: cell, cardW, cardH };
    }
  }

  return best;
}

function populateVerticalWing(
  opponents: OpponentSlotLayout[],
  startIndex: number,
  count: number,
  area: Rect,
  grid: { cols: number; rows: number; cellSize: number; cardW: number; cardH: number },
  mapCols: number,
  mapRows: number,
  alignX: number,
): void {
  const totalGridW = grid.cols * grid.cardW + (grid.cols - 1) * OPP_CARD_GAP;
  const totalGridH = grid.rows * grid.cardH + (grid.rows - 1) * OPP_CARD_GAP;
  const startX = area.x + Math.floor((area.w - totalGridW) * alignX);
  const startY = area.y + Math.floor((area.h - totalGridH) / 2);

  for (let i = 0; i < count; i++) {
    const r = Math.floor(i / grid.cols);
    const c = i % grid.cols;
    const cx = startX + c * (grid.cardW + OPP_CARD_GAP);
    const cy = startY + r * (grid.cardH + OPP_CARD_GAP);
    const card: Rect = { x: cx, y: cy, w: grid.cardW, h: grid.cardH };
    const header: Rect = {
      x: cx + OPP_CARD_PAD,
      y: cy + OPP_CARD_PAD - 1,
      w: grid.cardW - OPP_CARD_PAD * 2,
      h: OPP_HEADER_H - 2,
    };

    const boardW = grid.cellSize * mapCols;
    const boardH = grid.cellSize * mapRows;
    const innerW = OPP_WARN_W + OPP_WARN_GAP + boardW;
    const innerX = cx + Math.floor((grid.cardW - innerW) / 2);
    const innerY = cy + OPP_CARD_PAD + OPP_HEADER_H;

    opponents.push({
      index: startIndex + i,
      card,
      header,
      footer: {
        x: cx + OPP_CARD_PAD,
        y: innerY + boardH + 2,
        w: grid.cardW - OPP_CARD_PAD * 2,
        h: OPP_FOOTER_H - 2,
      },
      warningBar: { x: innerX, y: innerY, w: OPP_WARN_W, h: boardH },
      board: { x: innerX + OPP_WARN_W + OPP_WARN_GAP, y: innerY, w: boardW, h: boardH },
      cellSize: grid.cellSize,
    });
  }
}

function computeCompactLayout(input: LayoutInput): MatchLayout {
  const { canvasW, canvasH, mapCols, mapRows, opponentCount } = input;
  const pad = 8;
  const gap = 5;
  const warnW = 7;
  const warnGap = 4;
  const headerReserve = 18;
  const isSolo = opponentCount <= 0;

  let opponentsArea: Rect | null = null;
  const opponents: OpponentSlotLayout[] = [];
  let ownTop = pad + headerReserve;

  const gridRows = opponentCount <= 4 ? 1 : 2;
  const gridCols = Math.ceil(opponentCount / Math.max(1, gridRows));
  const maxStripH = gridRows === 1 ? Math.floor(canvasH * 0.21) : Math.floor(canvasH * 0.30);
  const stripH = Math.max(66, Math.min(126, maxStripH));

  if (!isSolo) {
    opponentsArea = { x: pad, y: pad, w: canvasW - pad * 2, h: stripH };
    ownTop = opponentsArea.y + opponentsArea.h + 6 + headerReserve;
  }

  const availH = Math.max(80, canvasH - ownTop - pad);
  const sideBoxW = Math.max(40, Math.min(64, Math.floor(canvasW * 0.135)));
  const availBoardW = Math.max(80, canvasW - pad * 2 - sideBoxW * 2 - gap * 2 - warnW - warnGap);

  const myCellSize = Math.max(4, Math.floor(Math.min(availH / mapRows, availBoardW / mapCols)));
  const myBoardW = myCellSize * mapCols;
  const myBoardH = myCellSize * mapRows;

  if (!isSolo && opponentsArea) {
    const cardGap = 5;
    const cardPad = 3;
    const oppHeaderH = 13;
    const oppWarnW = 3;
    const oppWarnGap = 2;

    const cardW = (opponentsArea.w - cardGap * (gridCols - 1)) / gridCols;
    const cardH = (opponentsArea.h - cardGap * (gridRows - 1)) / gridRows;
    const availBW = Math.max(4, cardW - cardPad * 2 - oppWarnW - oppWarnGap);
    const availBH = Math.max(4, cardH - cardPad * 2 - oppHeaderH);
    const rawOppCell = Math.max(1, Math.min(availBW / mapCols, availBH / mapRows));
    const oppCell = Math.max(1, Math.min(rawOppCell, myCellSize - 0.5, myCellSize * 0.75));

    for (let i = 0; i < opponentCount; i++) {
      const r = Math.floor(i / gridCols);
      const c = i % gridCols;
      const cx = opponentsArea.x + c * (cardW + cardGap);
      const cy = opponentsArea.y + r * (cardH + cardGap);
      const boardW = oppCell * mapCols;
      const boardH = oppCell * mapRows;
      const innerW = oppWarnW + oppWarnGap + boardW;
      const innerX = cx + (cardW - innerW) / 2;
      const innerY = cy + cardPad + oppHeaderH;

      opponents.push({
        index: i,
        card: { x: cx, y: cy, w: cardW, h: cardH },
        header: { x: cx + cardPad, y: cy + 2, w: Math.max(10, cardW - cardPad * 2), h: oppHeaderH - 2 },
        footer: { x: 0, y: 0, w: 0, h: 0 },
        warningBar: { x: innerX, y: innerY, w: oppWarnW, h: boardH },
        board: { x: innerX + oppWarnW + oppWarnGap, y: innerY, w: boardW, h: boardH },
        cellSize: oppCell,
      });
    }
  }

  const clusterW = sideBoxW + gap + warnW + warnGap + myBoardW + gap + sideBoxW;
  const startX = Math.floor((canvasW - clusterW) / 2);
  const boardY = ownTop + Math.floor((availH - myBoardH) / 2);

  const holdX = startX;
  const warnX = holdX + sideBoxW + gap;
  const boardX = warnX + warnW + warnGap;
  const nextX = boardX + myBoardW + gap;

  const myHold: Rect = {
    x: holdX,
    y: boardY,
    w: sideBoxW,
    h: Math.min(58, Math.max(46, myBoardH)),
  };

  const myStats: Rect = {
    x: holdX,
    y: myHold.y + myHold.h + 8,
    w: sideBoxW,
    h: Math.max(46, myBoardH - myHold.h - 8),
  };

  const nextH = Math.min(myBoardH, Math.max(60, input.nextCount * 36 + 20));
  const myNext: Rect = {
    x: nextX,
    y: boardY,
    w: sideBoxW,
    h: nextH,
  };

  return {
    isCompact: true,
    isHorizontal: false,
    canvasW,
    canvasH,
    mapCols,
    mapRows,
    myCellSize,
    myHold,
    myWarningBar: { x: warnX, y: boardY, w: warnW, h: myBoardH },
    myBoard: { x: boardX, y: boardY, w: myBoardW, h: myBoardH },
    myNext,
    myStats,
    opponentsArea,
    leftOpponentsArea: null,
    rightOpponentsArea: null,
    opponents,
  };
}

export function computeMatchLayout(input: LayoutInput): MatchLayout {
  const { canvasW, canvasH, mapCols, mapRows, opponentCount } = input;
  const isCompactViewport = canvasW < 720 || canvasH > canvasW * 1.15;
  if (input.isHorizontal) {
    return isCompactViewport
      ? computeCompactHorizontalLayout(input)
      : computeDesktopHorizontalLayout(input);
  }
  if (isCompactViewport) {
    return computeCompactLayout(input);
  }
  const sideBoxW = Math.max(70, Math.min(86, Math.floor(canvasW * 0.056)));

  // Your own board size depends ONLY on canvas height/width cap and map size — NEVER opponentCount!
  const headerReserve = 26;
  const availH = Math.max(120, canvasH - OUTER_PAD * 2 - headerReserve);
  const maxOwnBoardW =
    mapCols > 18
      ? Math.max(352, Math.floor(canvasW * 0.275))
      : mapCols > 12
        ? Math.max(432, Math.floor(canvasW * 0.34))
        : Math.max(300, Math.floor(canvasW * 0.26));
  const myCellSize = Math.max(
    6,
    Math.floor(Math.min(availH / mapRows, maxOwnBoardW / mapCols)),
  );
  const myBoardW = myCellSize * mapCols;
  const myBoardH = myCellSize * mapRows;

  const ownClusterW = sideBoxW + PANEL_GAP + WARN_W + WARN_GAP + myBoardW + PANEL_GAP + sideBoxW;
  const boardY = Math.floor((canvasH - headerReserve - myBoardH) / 2) + headerReserve;

  const isSolo = opponentCount <= 0;
  // Player's board is ALWAYS centered horizontally on desktop
  const clusterX = Math.floor((canvasW - ownClusterW) / 2);

  const holdX = clusterX;
  const warnX = holdX + sideBoxW + PANEL_GAP;
  const boardX = warnX + WARN_W + WARN_GAP;
  const nextX = boardX + myBoardW + PANEL_GAP;

  const myHold: Rect = {
    x: holdX,
    y: boardY,
    w: sideBoxW,
    h: Math.min(86, Math.max(64, myBoardH)),
  };

  const myWarningBar: Rect = {
    x: warnX,
    y: boardY,
    w: WARN_W,
    h: myBoardH,
  };

  const myBoard: Rect = {
    x: boardX,
    y: boardY,
    w: myBoardW,
    h: myBoardH,
  };

  const nextHeight = Math.min(myBoardH, Math.max(88, input.nextCount * 54 + 28));
  const myNext: Rect = {
    x: nextX,
    y: boardY,
    w: sideBoxW,
    h: nextHeight,
  };

  const myStats: Rect = {
    x: holdX,
    y: myHold.y + myHold.h + 10,
    w: sideBoxW,
    h: Math.min(136, Math.max(84, myBoardH - myHold.h - 10)),
  };

  if (isSolo) {
    return {
      isCompact: false,
      isHorizontal: false,
      canvasW,
      canvasH,
      mapCols,
      mapRows,
      myCellSize,
      myHold,
      myWarningBar,
      myBoard,
      myNext,
      myStats,
      opponentsArea: null,
      leftOpponentsArea: null,
      rightOpponentsArea: null,
      opponents: [],
    };
  }

  const leftCount = Math.floor(opponentCount / 2);
  const rightCount = opponentCount - leftCount;
  const leftRightEdge = clusterX - DIVIDER_GAP;
  const rightStartX = nextX + sideBoxW + DIVIDER_GAP;

  const leftOpponentsArea: Rect | null =
    leftCount > 0
      ? {
          x: OUTER_PAD,
          y: OUTER_PAD,
          w: Math.max(100, leftRightEdge - OUTER_PAD),
          h: Math.max(120, canvasH - OUTER_PAD * 2),
        }
      : null;

  const rightOpponentsArea: Rect | null =
    rightCount > 0
      ? {
          x: rightStartX,
          y: OUTER_PAD,
          w: Math.max(100, canvasW - rightStartX - OUTER_PAD),
          h: Math.max(120, canvasH - OUTER_PAD * 2),
        }
      : null;

  const oppMaxCell = Math.max(7, Math.min(myCellSize - 2, Math.floor(myCellSize * 0.64)));

  const leftBest = leftOpponentsArea
    ? computeBestOpponentGrid(leftCount, leftOpponentsArea, mapCols, mapRows, oppMaxCell)
    : null;
  const rightBest = rightOpponentsArea
    ? computeBestOpponentGrid(rightCount, rightOpponentsArea, mapCols, mapRows, oppMaxCell)
    : null;

  let uniformCell = oppMaxCell;
  if (leftBest && rightBest) {
    uniformCell = Math.min(oppMaxCell, leftBest.cellSize, rightBest.cellSize);
  } else if (leftBest) {
    uniformCell = Math.min(oppMaxCell, leftBest.cellSize);
  } else if (rightBest) {
    uniformCell = Math.min(oppMaxCell, rightBest.cellSize);
  }

  const opponents: OpponentSlotLayout[] = [];
  if (leftOpponentsArea && leftBest) {
    const grid =
      leftBest.cellSize !== uniformCell
        ? computeBestOpponentGrid(leftCount, leftOpponentsArea, mapCols, mapRows, uniformCell)
        : leftBest;
    populateVerticalWing(opponents, 0, leftCount, leftOpponentsArea, grid, mapCols, mapRows, 0.72);
  }
  if (rightOpponentsArea && rightBest) {
    const grid =
      rightBest.cellSize !== uniformCell
        ? computeBestOpponentGrid(rightCount, rightOpponentsArea, mapCols, mapRows, uniformCell)
        : rightBest;
    populateVerticalWing(opponents, leftCount, rightCount, rightOpponentsArea, grid, mapCols, mapRows, 0.28);
  }

  return {
    isCompact: false,
    isHorizontal: false,
    canvasW,
    canvasH,
    mapCols,
    mapRows,
    myCellSize,
    myHold,
    myWarningBar,
    myBoard,
    myNext,
    myStats,
    opponentsArea: rightOpponentsArea,
    leftOpponentsArea,
    rightOpponentsArea,
    opponents,
  };
}

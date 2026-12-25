export interface PointerState {
  x: number;
  y: number;
  active: boolean;
}

export interface OffscreenSurface {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
}

export type OffscreenFactory = (w: number, h: number) => OffscreenSurface | null;

export interface HomeScene {
  resize(width: number, height: number, dpr: number): void;
  update(dtMs: number, timeMs: number, pointer: PointerState): void;
  draw(ctx: CanvasRenderingContext2D): void;
  onTap(x: number, y: number): void;
  dispose?(): void;
  debugCounts?(): Record<string, number>;
}

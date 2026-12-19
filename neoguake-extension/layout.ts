export type ScreenEdge = 'top' | 'bottom' | 'left' | 'right';
export type Alignment = 'start' | 'center' | 'end';
export type MonitorMode = 'cursor' | 'primary' | 'fixed';

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface LayoutConfig {
  heightPct: number;
  widthPct: number;
  edge: ScreenEdge;
  alignment: Alignment;
  duration: number;
  fullscreen: boolean;
}

export interface Layout extends Rect {
  duration: number;
  edge: ScreenEdge;
}

export interface Translation {
  x: number;
  y: number;
}

const MIN_HEIGHT_PCT = 15;
const MAX_HEIGHT_PCT = 100;
const MIN_WIDTH_PCT = 20;
const MAX_WIDTH_PCT = 100;
const MIN_HEIGHT_PX = 120;
const MIN_WIDTH_PX = 200;

export const SCREEN_EDGES: readonly ScreenEdge[] = ['top', 'bottom', 'left', 'right'];
export const ALIGNMENTS: readonly Alignment[] = ['start', 'center', 'end'];
export const MONITOR_MODES: readonly MonitorMode[] = ['cursor', 'primary', 'fixed'];

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export function normalizeEdge(value: string): ScreenEdge {
  return SCREEN_EDGES.includes(value as ScreenEdge) ? (value as ScreenEdge) : 'top';
}

export function normalizeAlignment(value: string): Alignment {
  return ALIGNMENTS.includes(value as Alignment) ? (value as Alignment) : 'center';
}

export function normalizeMonitorMode(value: string): MonitorMode {
  return MONITOR_MODES.includes(value as MonitorMode) ? (value as MonitorMode) : 'cursor';
}

export function alignOffset(containerSize: number, itemSize: number, alignment: Alignment): number {
  const slack = Math.max(0, containerSize - itemSize);
  switch (alignment) {
    case 'start':
      return 0;
    case 'end':
      return slack;
    case 'center':
      return Math.floor(slack / 2);
  }
}

export function resolveMonitorIndex(
  mode: MonitorMode,
  fixedIndex: number,
  cursorMonitor: number,
  primaryMonitor: number,
  monitorCount: number,
): number {
  if (monitorCount <= 0) return 0;
  const maxIdx = monitorCount - 1;
  switch (mode) {
    case 'primary':
      return clamp(primaryMonitor, 0, maxIdx);
    case 'fixed':
      return clamp(fixedIndex, 0, maxIdx);
    case 'cursor':
      return clamp(cursorMonitor, 0, maxIdx);
  }
}

export function computeLayout(workArea: Rect, cfg: LayoutConfig): Layout {
  if (cfg.fullscreen) {
    return {
      x: workArea.x,
      y: workArea.y,
      width: workArea.width,
      height: workArea.height,
      duration: cfg.duration,
      edge: cfg.edge,
    };
  }

  const widthPct = clamp(cfg.widthPct, MIN_WIDTH_PCT, MAX_WIDTH_PCT);
  const heightPct = clamp(cfg.heightPct, MIN_HEIGHT_PCT, MAX_HEIGHT_PCT);
  const width = clamp(
    Math.floor((workArea.width * widthPct) / 100),
    Math.min(MIN_WIDTH_PX, workArea.width),
    workArea.width,
  );
  const height = clamp(
    Math.floor((workArea.height * heightPct) / 100),
    Math.min(MIN_HEIGHT_PX, workArea.height),
    workArea.height,
  );

  switch (cfg.edge) {
    case 'top':
      return {
        x: workArea.x + alignOffset(workArea.width, width, cfg.alignment),
        y: workArea.y,
        width,
        height,
        duration: cfg.duration,
        edge: cfg.edge,
      };
    case 'bottom':
      return {
        x: workArea.x + alignOffset(workArea.width, width, cfg.alignment),
        y: workArea.y + workArea.height - height,
        width,
        height,
        duration: cfg.duration,
        edge: cfg.edge,
      };
    case 'left':
      return {
        x: workArea.x,
        y: workArea.y + alignOffset(workArea.height, height, cfg.alignment),
        width,
        height,
        duration: cfg.duration,
        edge: cfg.edge,
      };
    case 'right':
      return {
        x: workArea.x + workArea.width - width,
        y: workArea.y + alignOffset(workArea.height, height, cfg.alignment),
        width,
        height,
        duration: cfg.duration,
        edge: cfg.edge,
      };
  }
}

export function hiddenTranslation(layout: Layout): Translation {
  switch (layout.edge) {
    case 'top':
      return { x: 0, y: -layout.height };
    case 'bottom':
      return { x: 0, y: layout.height };
    case 'left':
      return { x: -layout.width, y: 0 };
    case 'right':
      return { x: layout.width, y: 0 };
  }
}

export function isHorizontalEdge(edge: ScreenEdge): boolean {
  return edge === 'left' || edge === 'right';
}

export function computeClipRect(layout: Layout, tx: number, ty: number): Rect {
  switch (layout.edge) {
    case 'top': {
      const clipTop = clamp(-ty, 0, layout.height);
      return {
        x: 0,
        y: clipTop,
        width: layout.width,
        height: Math.max(0, layout.height - clipTop),
      };
    }
    case 'bottom': {
      const clipBottom = clamp(ty, 0, layout.height);
      return { x: 0, y: 0, width: layout.width, height: Math.max(0, layout.height - clipBottom) };
    }
    case 'left': {
      const clipLeft = clamp(-tx, 0, layout.width);
      return {
        x: clipLeft,
        y: 0,
        width: Math.max(0, layout.width - clipLeft),
        height: layout.height,
      };
    }
    case 'right': {
      const clipRight = clamp(tx, 0, layout.width);
      return { x: 0, y: 0, width: Math.max(0, layout.width - clipRight), height: layout.height };
    }
  }
}

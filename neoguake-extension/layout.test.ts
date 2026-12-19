import { describe, expect, it } from 'bun:test';

import {
  computeClipRect,
  computeLayout,
  hiddenTranslation,
  resolveMonitorIndex,
} from './layout.js';

const WORK_AREA = { x: 100, y: 32, width: 1920, height: 1048 };

describe('computeLayout', () => {
  it('docks top-center by default proportions', () => {
    const layout = computeLayout(WORK_AREA, {
      heightPct: 50,
      widthPct: 80,
      edge: 'top',
      alignment: 'center',
      duration: 180,
      fullscreen: false,
    });
    expect(layout).toEqual({
      x: 100 + Math.floor((1920 - 1536) / 2),
      y: 32,
      width: 1536,
      height: 524,
      duration: 180,
      edge: 'top',
    });
  });

  it('docks bottom-end flush to the bottom right corner', () => {
    const layout = computeLayout(WORK_AREA, {
      heightPct: 40,
      widthPct: 60,
      edge: 'bottom',
      alignment: 'end',
      duration: 120,
      fullscreen: false,
    });
    expect(layout).toEqual({
      x: 100 + (1920 - 1152),
      y: 32 + (1048 - 419),
      width: 1152,
      height: 419,
      duration: 120,
      edge: 'bottom',
    });
  });

  it('docks left and right edges with vertical alignment', () => {
    const left = computeLayout(WORK_AREA, {
      heightPct: 75,
      widthPct: 35,
      edge: 'left',
      alignment: 'start',
      duration: 180,
      fullscreen: false,
    });
    expect(left.x).toBe(100);
    expect(left.y).toBe(32);
    expect(left.width).toBe(672);
    expect(left.height).toBe(786);

    const right = computeLayout(WORK_AREA, {
      heightPct: 50,
      widthPct: 30,
      edge: 'right',
      alignment: 'end',
      duration: 180,
      fullscreen: false,
    });
    expect(right.x).toBe(100 + 1920 - 576);
    expect(right.y).toBe(32 + 1048 - 524);
  });

  it('fills the entire work area when fullscreen is enabled', () => {
    const layout = computeLayout(WORK_AREA, {
      heightPct: 30,
      widthPct: 50,
      edge: 'bottom',
      alignment: 'start',
      duration: 0,
      fullscreen: true,
    });
    expect(layout).toEqual({
      x: 100,
      y: 32,
      width: 1920,
      height: 1048,
      duration: 0,
      edge: 'bottom',
    });
  });

  it('clamps extreme percentages safely', () => {
    const tiny = computeLayout(WORK_AREA, {
      heightPct: 1,
      widthPct: 1,
      edge: 'top',
      alignment: 'center',
      duration: 0,
      fullscreen: false,
    });
    expect(tiny.width).toBe(384);
    expect(tiny.height).toBe(157);
  });
});

describe('slide translations and clip rects', () => {
  it('computes offscreen translations per edge', () => {
    const base = { x: 0, y: 0, width: 800, height: 400, duration: 150 };
    expect(hiddenTranslation({ ...base, edge: 'top' })).toEqual({ x: 0, y: -400 });
    expect(hiddenTranslation({ ...base, edge: 'bottom' })).toEqual({ x: 0, y: 400 });
    expect(hiddenTranslation({ ...base, edge: 'left' })).toEqual({ x: -800, y: 0 });
    expect(hiddenTranslation({ ...base, edge: 'right' })).toEqual({ x: 800, y: 0 });
  });

  it('clips only the offscreen portion along each edge', () => {
    const base = { x: 0, y: 0, width: 800, height: 400, duration: 150 };
    expect(computeClipRect({ ...base, edge: 'top' }, 0, -120)).toEqual({
      x: 0,
      y: 120,
      width: 800,
      height: 280,
    });
    expect(computeClipRect({ ...base, edge: 'bottom' }, 0, 120)).toEqual({
      x: 0,
      y: 0,
      width: 800,
      height: 280,
    });
    expect(computeClipRect({ ...base, edge: 'left' }, -200, 0)).toEqual({
      x: 200,
      y: 0,
      width: 600,
      height: 400,
    });
    expect(computeClipRect({ ...base, edge: 'right' }, 200, 0)).toEqual({
      x: 0,
      y: 0,
      width: 600,
      height: 400,
    });
  });
});

describe('resolveMonitorIndex', () => {
  it('selects cursor, primary, or clamped fixed monitor', () => {
    expect(resolveMonitorIndex('cursor', 0, 2, 0, 3)).toBe(2);
    expect(resolveMonitorIndex('primary', 2, 1, 0, 3)).toBe(0);
    expect(resolveMonitorIndex('fixed', 5, 1, 0, 2)).toBe(1);
    expect(resolveMonitorIndex('fixed', -1, 1, 0, 2)).toBe(0);
    expect(resolveMonitorIndex('cursor', 0, 0, 0, 0)).toBe(0);
  });
});

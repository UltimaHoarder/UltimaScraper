import { useEffect, useRef, useState, type RefObject } from 'react';

/** One concept's drawing surface: built once, then driven frame by frame. */
export interface SchematicRenderer {
  resize(width: number, height: number): void;
  /** `time` in ms. `moving` is false while paused or when the user prefers reduced motion. */
  frame(time: number, moving: boolean): void;
  /** Id of the node under a point in CSS pixels relative to the host, if any. */
  pick?(x: number, y: number): string | null;
  dispose(): void;
}

export type SchematicFactory<M> = (
  host: HTMLElement,
  onLost: () => void,
  getModel: () => M,
) => SchematicRenderer | null;

/** Atlas colours read from the theme tokens so canvases match the page. */
export interface SchematicPalette {
  surface: string; base: string; raised: string; line: string; lineStrong: string;
  text: string; muted: string; dim: string; accent: string; warning: string; error: string;
}

export function readPalette(host: HTMLElement): SchematicPalette {
  const style = getComputedStyle(host);
  const token = (name: string, fallback: string) => style.getPropertyValue(name).trim() || fallback;
  return {
    surface: token('--atlas-surface', '#202526'),
    base: token('--color-bg-primary', '#1a1f20'),
    raised: token('--color-bg-tertiary', '#272d2e'),
    line: token('--atlas-line', '#343a3b'),
    lineStrong: '#596566',
    text: token('--color-text-primary', '#f4f4f2'),
    muted: token('--color-text-secondary', '#bec8c9'),
    dim: token('--atlas-muted', '#9caeaf'),
    accent: token('--color-accent-primary', '#24aac3'),
    warning: token('--color-warning', '#ffd303'),
    error: token('--color-error', '#ff0037'),
  };
}

/** Animation time that only advances while moving, so Pause freezes the scene in place. */
export function createClock() {
  let previous: number | null = null;
  let elapsed = 0;
  return (time: number, moving: boolean) => {
    const delta = previous == null ? 0 : Math.min(100, Math.max(0, time - previous));
    previous = time;
    if (moving) elapsed += delta;
    return { elapsed, delta: moving ? delta : 0 };
  };
}

/** A device-pixel-ratio aware 2D canvas appended to `host`. */
export function createCanvas2D(host: HTMLElement) {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  host.appendChild(canvas);
  const size = { width: 0, height: 0 };
  return {
    canvas,
    ctx,
    size,
    resize(width: number, height: number) {
      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      size.width = width;
      size.height = height;
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    },
    remove() { canvas.remove(); },
  };
}

/**
 * Runs a concept's renderer: about 20 fps while moving, about 1 fps when still (so data
 * changes still show), and nothing while off screen, in a hidden tab or after context loss.
 */
export function useSchematicLoop<M>(
  host: RefObject<HTMLElement | null>,
  create: SchematicFactory<M>,
  model: M,
  motion: boolean,
  onPick?: (id: string | null) => void,
) {
  const [unavailable, setUnavailable] = useState(false);
  const motionRef = useRef(motion);
  const modelRef = useRef(model);
  const pickRef = useRef(onPick);
  useEffect(() => { pickRef.current = onPick; }, [onPick]);
  useEffect(() => { motionRef.current = motion; }, [motion]);
  useEffect(() => { modelRef.current = model; }, [model]);

  useEffect(() => {
    const element = host.current;
    if (!element) return;
    let lost = false;
    let renderer: SchematicRenderer | null = null;
    try {
      renderer = create(element, () => { lost = true; setUnavailable(true); }, () => modelRef.current);
    } catch {
      renderer = null;
    }
    if (!renderer) {
      queueMicrotask(() => setUnavailable(true));
      return;
    }
    const active = renderer;
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    let visible = true;
    let frameId = 0;
    let last = -Infinity;
    let wasMoving: boolean | null = null;

    const resize = () => {
      const { clientWidth, clientHeight } = element;
      if (!clientWidth || !clientHeight) return;
      active.resize(clientWidth, clientHeight);
      last = -Infinity;
    };
    const resizeObserver = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(resize);
    resizeObserver?.observe(element);
    const intersection = typeof IntersectionObserver === 'undefined'
      ? null
      : new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; });
    intersection?.observe(element);

    const pointAt = (event: PointerEvent | MouseEvent) => {
      const rect = element.getBoundingClientRect();
      return active.pick?.(event.clientX - rect.left, event.clientY - rect.top) ?? null;
    };
    const click = (event: MouseEvent) => { if (active.pick) pickRef.current?.(pointAt(event)); last = -Infinity; };
    const hover = (event: PointerEvent) => { if (active.pick) element.style.cursor = pointAt(event) ? 'pointer' : ''; };
    element.addEventListener('click', click);
    element.addEventListener('pointermove', hover);

    const tick = (time: number) => {
      frameId = requestAnimationFrame(tick);
      if (!visible || document.hidden || lost) return;
      const moving = motionRef.current && !reduced?.matches;
      const interval = moving ? 50 : 1000;
      if (moving === wasMoving && time - last < interval) return;
      wasMoving = moving;
      last = time;
      active.frame(time, moving);
    };
    resize();
    frameId = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frameId);
      element.removeEventListener('click', click);
      element.removeEventListener('pointermove', hover);
      resizeObserver?.disconnect();
      intersection?.disconnect();
      active.dispose();
    };
    // The renderer is built once per concept mount; data flows in through refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return unavailable;
}

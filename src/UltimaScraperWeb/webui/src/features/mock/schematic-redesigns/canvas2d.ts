import type { SceneInput } from '../../dashboard/schematic/SchematicStage';
import { createCanvas2D, createClock, readPalette, type SchematicFactory, type SchematicPalette } from '../../dashboard/schematic/useSchematicLoop';

export interface Frame2D { elapsed: number; delta: number; moving: boolean; time: number; width: number; height: number; }
export interface Concept2D {
  frame(input: SceneInput, t: Frame2D): void;
  /** Node id under a point in CSS pixels, if any. */
  pick?(x: number, y: number): string | null;
}

/** Wraps a 2D canvas concept: DPR-aware canvas, clock, picking and disposal. */
export function scene2D(setup: (ctx: CanvasRenderingContext2D, palette: SchematicPalette) => Concept2D): SchematicFactory<SceneInput> {
  return (host, _onLost, getModel) => {
    const surface = createCanvas2D(host);
    if (!surface) return null;
    const palette = readPalette(host);
    const concept = setup(surface.ctx, palette);
    const clock = createClock();
    return {
      resize: surface.resize,
      pick: (x, y) => concept.pick?.(x, y) ?? null,
      frame(time, moving) {
        const { elapsed, delta } = clock(time, moving);
        const { width, height } = surface.size;
        surface.ctx.fillStyle = palette.surface;
        surface.ctx.fillRect(0, 0, width, height);
        concept.frame(getModel(), { elapsed, delta, moving, time, width, height });
      },
      dispose: surface.remove,
    };
  };
}

/** Point along a polyline at 0..1 of its length. */
export function along(points: Array<[number, number]>, t: number): [number, number] {
  const lengths = points.slice(1).map((p, i) => Math.hypot(p[0] - points[i][0], p[1] - points[i][1]));
  let remaining = t * lengths.reduce((a, b) => a + b, 0);
  for (let i = 0; i < lengths.length; i++) {
    if (remaining <= lengths[i] || i === lengths.length - 1) {
      const f = lengths[i] ? Math.min(1, remaining / lengths[i]) : 0;
      return [points[i][0] + (points[i + 1][0] - points[i][0]) * f, points[i][1] + (points[i + 1][1] - points[i][1]) * f];
    }
    remaining -= lengths[i];
  }
  return points[points.length - 1];
}

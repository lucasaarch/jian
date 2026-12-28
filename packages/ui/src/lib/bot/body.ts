import {
  BufferAttribute,
  type BufferGeometry,
  IcosahedronGeometry,
  MathUtils,
  Vector3,
} from 'three';
import { mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { Bot } from './descriptor';

const { clamp, lerp, smoothstep } = MathUtils;
const bump = (angle: number, width: number) => Math.exp(-((angle / width) ** 2));
const apart = (a: Vector3, x: number, y: number, z: number) =>
  Math.acos(clamp(a.x * x + a.y * y + a.z * z, -1, 1));

const ears = [-1, 1].map((side) => new Vector3(side * 0.6, 0.8, 0.02).normalize());
const puffs = Array.from({ length: 26 }, (_, i) => {
  const y = 1 - (2 * i + 1) / 26;
  const turn = i * Math.PI * (3 - Math.sqrt(5));
  return new Vector3(
    Math.cos(turn) * Math.sqrt(1 - y * y),
    y,
    Math.sin(turn) * Math.sqrt(1 - y * y),
  );
});

// Elliptical depth sections round the sides. Ease toward a sphere at both poles
// so corners and notches fade before they can crease the eyes or the back.
function rounded(edge: number, z: number) {
  return lerp(1 / Math.hypot(edge, z / 0.91), 0.91, z * z);
}

function polygon(sides: number, rotation: number) {
  const normals = Array.from({ length: sides }, (_, i) => {
    const angle = rotation + (2 * Math.PI * i) / sides;
    return [Math.sin(angle), Math.cos(angle)] as const;
  });
  const inset = 1.09 * Math.cos(Math.PI / sides);
  return (x: number, y: number, z: number) => {
    let sum = 0;
    for (const [nx, ny] of normals) sum += Math.max(0, (nx * x + ny * y) / inset) ** 10;
    return rounded(sum ** 0.1, z);
  };
}

/** Each body as its radius in a direction, a unit vector with `z` towards the viewer. */
const forms: Record<Bot['shape'], (x: number, y: number, z: number) => number> = {
  orb: () => 1,
  hexagon: polygon(6, 0),
  pentagon: polygon(5, Math.PI / 5),
  heart: (x, vertical, z) => {
    // The lobes and the rounded tip share diagonal tangents, so the sides
    // meet both arcs without a corner even when the heart turns.
    const y = vertical * 1.04;
    const width = Math.hypot(x, 0.12 * z);
    const planar = width ** 2 + y ** 2;
    const lobeX = 0.44;
    const lobeY = 0.25;
    const lobeRadius = 0.61;
    const side = lobeX - lobeY + Math.SQRT2 * lobeRadius;
    const tipRadius = 0.36;
    const center = side - Math.SQRT2 * tipRadius;
    const tangent = tipRadius / Math.SQRT2;
    let edge = (width - y) / side;
    if (y * (lobeX + lobeRadius / Math.SQRT2) > width * (lobeY - lobeRadius / Math.SQRT2)) {
      const projection = lobeX * width + lobeY * y;
      const offset = lobeRadius ** 2 - lobeX ** 2 - lobeY ** 2;
      edge = planar / (projection + Math.sqrt(projection ** 2 + offset * planar));
    } else if (width * (center + tangent) < -y * tangent) {
      edge = planar / (-center * y + Math.sqrt(tipRadius ** 2 * planar - (center * width) ** 2));
    }
    return rounded(edge, z);
  },
  house: (x, y, z) => {
    const roof = (y + 0.8 * Math.hypot(x, 0.19 * y, 0.25 * z)) / 1.21;
    const edge = ((x / 0.89) ** 10 + Math.max(0, -y / 0.83) ** 10 + Math.max(0, roof) ** 10) ** 0.1;
    return rounded(edge, z);
  },
  // Keep the stored triangle ID. Revolve the rounded profile around the vertical axis.
  triangle: (x, y, z) => {
    const radial = Math.hypot(x, z);
    const side = (1.8 * Math.hypot(radial, 0.3 * y) + y) / 1.6;
    const base = Math.hypot(Math.max(0, -y) / 0.8, radial * 0.48);
    return (Math.max(0, side) ** 4 + base ** 4) ** (-1 / 4);
  },
  cylinder: (x, y, z) => {
    // Turn the axis slightly toward the viewer so the circular end is visible at rest.
    const axial = x * Math.cos(0.32) + z * Math.sin(0.32);
    const radial = Math.hypot(y, z * Math.cos(0.32) - x * Math.sin(0.32));
    return ((axial / 1.04) ** 4 + (radial / 0.73) ** 4) ** (-1 / 4);
  },
  squircle: (x, y, z) => rounded((Math.abs(x) ** 3.4 + Math.abs(y) ** 3.4) ** (1 / 3.4) / 0.9, z),
  cat: (x, y, z) =>
    0.94 +
    ears.reduce((sum, ear) => sum + 0.42 * Math.exp(-((apart(ear, x, y, z) / 0.21) ** 1.25)), 0),
  ghost: (x, y, z) => {
    const around = Math.hypot(x, z);
    if (y >= 0) return 1 / Math.hypot(around / 0.88, y);
    const wall = 1 / ((around / 0.88) ** 5 + (-y / 0.95) ** 5) ** 0.2;
    const hem = smoothstep(-y, 0.35, 0.75) * smoothstep(around, 0.15, 0.6);
    return wall * (1 + 0.075 * hem * Math.cos(6 * Math.atan2(x, z)));
  },
  drop: (_x, y) => 0.91 + 0.36 * bump(Math.acos(clamp(y, -1, 1)), 0.4),
  cloud: (x, y, z) =>
    0.9 +
    0.15 *
      (1 - smoothstep(z, 0.35, 0.8)) *
      puffs.reduce((most, puff) => Math.max(most, bump(apart(puff, x, y, z), 0.3)), 0),
  flower: (x, y, z) => {
    const petal = Math.cos(2.5 * Math.atan2(x, y));
    const radius = 0.8 + 0.24 * Math.hypot(petal, 0.55 * z) ** 0.7;
    return rounded(Math.hypot(x, y) / radius, z);
  },
};

export function radiusAt(shape: Bot['shape'], x: number, y: number, z: number): number {
  const length = Math.hypot(x, y, z);
  return forms[shape](x / length, y / length, z / length);
}

/** The widest of a body's lobes at each angle from its top, going all around. */
const widest = new Map<Bot['shape'], number[]>();
const STEPS = 120;
function hull(shape: Bot['shape'], polar: number): number {
  let rows = widest.get(shape);
  if (!rows) {
    rows = Array.from({ length: STEPS + 1 }, (_, i) => {
      const a = (i / STEPS) * Math.PI;
      const around = Array.from({ length: 48 }, (__, turn) => {
        const t = (turn / 48) * Math.PI * 2;
        return radiusAt(shape, Math.sin(a) * Math.sin(t), Math.cos(a), Math.sin(a) * Math.cos(t));
      });
      return Math.max(...around);
    });
    widest.set(shape, rows);
  }
  const at = (polar / Math.PI) * STEPS;
  const row = Math.min(Math.floor(at), STEPS - 1);
  return lerp(rows[row] ?? 1, rows[row + 1] ?? 1, at - row);
}

/**
 * The head a hat goes around: without the ears and the fluff, which stick out of it, and round
 * where the body has lobes, which would come through a hat that followed only some of them.
 */
export function skullAt(shape: Bot['shape'], x: number, y: number, z: number): number {
  if (shape === 'cat') return 0.94;
  if (shape === 'cloud') return 1.02;
  if (shape !== 'flower') return radiusAt(shape, x, y, z);
  return hull(shape, Math.acos(clamp(y / Math.hypot(x, y, z), -1, 1)));
}

/** The point of the head in a direction, this far off it. */
export function onSkull(shape: Bot['shape'], direction: Vector3, lift: number): Vector3 {
  const { x, y, z } = direction;
  const r = skullAt(shape, x, y, z);
  return direction.clone().setLength(r + lift);
}

/** A direction by its angle from straight up and its turn from the front. */
export const toward = (polar: number, turn: number) =>
  new Vector3(Math.sin(polar) * Math.sin(turn), Math.cos(polar), Math.sin(polar) * Math.cos(turn));

/** How far the skin is along one axis where the two others are known. */
function reach(radius: (along: number) => number, a: number, b: number): number {
  let along = 0.9;
  for (let i = 0; i < 12; i += 1) {
    along = Math.sqrt(Math.max(radius(along) ** 2 - a * a - b * b, 0.0025));
  }
  return along;
}

/** How far forward the skin is at a point of the face, so what is worn there rests on it. */
export const frontAt = (shape: Bot['shape'], x: number, y: number) =>
  reach((z) => radiusAt(shape, x, y, z), x, y);

/** How far out to the side the skin is at a height and a depth. */
export const sideAt = (shape: Bot['shape'], y: number, z: number) =>
  reach((x) => radiusAt(shape, x, y, z), y, z);

/** Which way the head faces at a point of it, so what lies there can lie flat. */
export function facing(shape: Bot['shape'], polar: number, turn: number): Vector3 {
  const step = 0.06;
  const at = (dp: number, dt: number) => onSkull(shape, toward(polar + dp, turn + dt), 0);
  const down = at(step, 0).sub(at(-step, 0));
  const across = at(0, step).sub(at(0, -step));
  return down.cross(across).normalize();
}

/** How high the head is at a distance from its axis, in the direction of `turn`. */
export const heightAt = (shape: Bot['shape'], distance: number, turn: number) => {
  const x = distance * Math.sin(turn);
  const z = distance * Math.cos(turn);
  return reach((y) => skullAt(shape, x, y, z), x, z);
};

/** The angle from the top of the head down to a height, in the direction of `turn`. */
export const polarAt = (shape: Bot['shape'], y: number, turn: number) =>
  Math.atan2(
    reach((g) => skullAt(shape, g * Math.sin(turn), y, g * Math.cos(turn)), y, 0),
    y,
  );

/** How far the body is from its axis at a height, in the direction of `turn`. */
export function girthAt(shape: Bot['shape'], y: number, turn: number): number {
  return reach((g) => radiusAt(shape, g * Math.sin(turn), y, g * Math.cos(turn)), y, 0);
}

let template: BufferGeometry | undefined;
function sphere(): BufferGeometry {
  if (!template) {
    const facets = new IcosahedronGeometry(1, 26);
    facets.deleteAttribute('uv');
    facets.deleteAttribute('normal');
    // Merged, or every facet would have its own corners and show its edges.
    template = mergeVertices(facets, 1e-4);
  }
  return template;
}

const known = new Map<Bot['shape'], Float32Array>();

/** A body whose skin melts from shape to shape, and breathes. */
export class Skin {
  readonly geometry: BufferGeometry;
  private readonly directions: Float32Array;
  private readonly radii: Float32Array;
  private target: Float32Array;

  constructor(shape: Bot['shape']) {
    this.geometry = sphere().clone();
    this.directions = Float32Array.from(this.geometry.getAttribute('position').array);
    this.target = this.radiiOf(shape);
    this.radii = this.target.slice();
    this.geometry.setAttribute('position', new BufferAttribute(this.directions.slice(), 3));
    // Where the skin is undisturbed, which is where the face is drawn on it.
    this.geometry.setAttribute('rest', new BufferAttribute(this.directions.slice(), 3));
    this.settle();
    this.deform(0, 0);
  }

  private radiiOf(shape: Bot['shape']): Float32Array {
    const d = this.directions;
    const radii =
      known.get(shape) ??
      Float32Array.from({ length: d.length / 3 }, (_, i) =>
        radiusAt(shape, d[3 * i] ?? 0, d[3 * i + 1] ?? 0, d[3 * i + 2] ?? 0),
      );
    known.set(shape, radii);
    return radii;
  }

  private settle() {
    const rest = this.geometry.getAttribute('rest') as BufferAttribute;
    const out = rest.array as Float32Array;
    for (let i = 0; i < out.length; i += 1) {
      out[i] = (this.directions[i] ?? 0) * (this.radii[Math.floor(i / 3)] ?? 1);
    }
    rest.needsUpdate = true;
  }

  become(shape: Bot['shape']) {
    this.target = this.radiiOf(shape);
  }

  /** Moves this share of the way to the shape it is becoming. */
  melt(share: number) {
    for (let i = 0; i < this.radii.length; i += 1) {
      const now = this.radii[i] ?? 0;
      this.radii[i] = now + ((this.target[i] ?? now) - now) * share;
    }
    this.settle();
  }

  deform(time: number, wobble: number) {
    const position = this.geometry.getAttribute('position') as BufferAttribute;
    const out = position.array as Float32Array;
    for (let i = 0; i < this.radii.length; i += 1) {
      const x = this.directions[3 * i] ?? 0;
      const y = this.directions[3 * i + 1] ?? 0;
      const z = this.directions[3 * i + 2] ?? 0;
      let r = this.radii[i] ?? 1;
      r += wobble * (Math.sin(3 * x + time * 1.7) + Math.sin(2.6 * y - time * 1.3 + 2 * z));
      out[3 * i] = x * r;
      out[3 * i + 1] = y * r;
      out[3 * i + 2] = z * r;
    }
    position.needsUpdate = true;
  }
}

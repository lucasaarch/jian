import {
  BufferGeometry,
  CatmullRomCurve3,
  ExtrudeGeometry,
  Float32BufferAttribute,
  Group,
  LatheGeometry,
  type Material,
  Mesh,
  type Object3D,
  Shape,
  SphereGeometry,
  SplineCurve,
  TorusGeometry,
  TubeGeometry,
  Vector2,
  type Vector3,
} from 'three';

export type Point = readonly [number, number, number];

export function mesh(geometry: BufferGeometry, material: Material, at: Point = [0, 0, 0]): Mesh {
  const made = new Mesh(geometry, material);
  made.position.set(...at);
  made.castShadow = !material.transparent;
  return made;
}

export function group(...children: Object3D[]): Group {
  const made = new Group();
  if (children.length > 0) made.add(...children);
  return made;
}

export const ball = (radius: number) => new SphereGeometry(radius, 32, 24);
export const ring = (radius: number, tube: number) => new TorusGeometry(radius, tube, 16, 64);

/** A solid turned around the vertical axis from its profile, bottom first. */
export const turned = (...profile: [number, number][]) =>
  new LatheGeometry(
    profile.map(([r, y]) => new Vector2(r, y)),
    64,
  );

/** The same, smoothed through its points. */
export const turnedSoft = (...profile: [number, number][]) =>
  turned(
    ...new SplineCurve(profile.map(([r, y]) => new Vector2(r, y)))
      .getPoints(48)
      .map((p): [number, number] => [Math.max(p.x, 0), p.y]),
  );

/** A sheet from a function of two numbers from 0 to 1. */
export function sheet(
  at: (u: number, v: number) => Vector3,
  columns = 72,
  rows = 14,
): BufferGeometry {
  const positions: number[] = [];
  const faces: number[] = [];
  for (let row = 0; row <= rows; row += 1) {
    for (let column = 0; column <= columns; column += 1) {
      positions.push(...at(column / columns, row / rows).toArray());
      if (row === rows || column === columns) continue;
      const a = row * (columns + 1) + column;
      const b = a + columns + 1;
      faces.push(a, b, a + 1, b, b + 1, a + 1);
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
  geometry.setIndex(faces);
  geometry.computeVertexNormals();
  return geometry;
}

export const slab = (shape: Shape, depth: number, bevel = 0.02) =>
  new ExtrudeGeometry(shape, {
    depth,
    bevelEnabled: true,
    bevelSize: bevel,
    bevelThickness: bevel,
    bevelSegments: 4,
    curveSegments: 20,
  });

export const rod = (points: Vector3[], radius: number, closed = false) =>
  new TubeGeometry(new CatmullRomCurve3(points, closed), closed ? 120 : 64, radius, 14, closed);

export function starShape(radius: number, inner = 0.5): Shape {
  const shape = new Shape();
  for (let i = 0; i < 10; i += 1) {
    const r = i % 2 === 0 ? radius : radius * inner;
    const a = (i / 10) * Math.PI * 2;
    if (i === 0) shape.moveTo(0, r);
    else shape.lineTo(Math.sin(a) * r, Math.cos(a) * r);
  }
  shape.closePath();
  return shape;
}

export function heartShape(s: number): Shape {
  const shape = new Shape();
  shape.moveTo(0, -s);
  shape.bezierCurveTo(-0.4 * s, -0.6 * s, -1.25 * s, -0.1 * s, -1.15 * s, 0.45 * s);
  shape.bezierCurveTo(-1.05 * s, s, -0.3 * s, 1.05 * s, 0, 0.5 * s);
  shape.bezierCurveTo(0.3 * s, 1.05 * s, 1.05 * s, s, 1.15 * s, 0.45 * s);
  shape.bezierCurveTo(1.25 * s, -0.1 * s, 0.4 * s, -0.6 * s, 0, -s);
  return shape;
}

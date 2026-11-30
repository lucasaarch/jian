import {
  DataTexture,
  DoubleSide,
  LinearFilter,
  type Material,
  MeshBasicMaterial,
  MeshToonMaterial,
  RedFormat,
} from 'three';

/** From the side away from the light to the side in it: soft, and with no highlight anywhere. */
export const ramp = (() => {
  const steps = 128;
  const shade = Uint8Array.from({ length: steps }, (_, i) => {
    const t = i / (steps - 1);
    return Math.round(255 * (0.5 + 0.5 * t * t * (3 - 2 * t)));
  });
  const texture = new DataTexture(shade, steps, 1, RedFormat);
  texture.minFilter = texture.magFilter = LinearFilter;
  texture.needsUpdate = true;
  return texture;
})();

const made = new Map<string, Material>();
function once<M extends Material>(key: string, make: () => M): M {
  const material = (made.get(key) as M | undefined) ?? make();
  made.set(key, material);
  return material;
}

// Shared by every bot and never disposed: there are only as many as the catalogue has.
export const clay = (color: string) =>
  once(`clay${color}`, () => new MeshToonMaterial({ color, gradientMap: ramp, side: DoubleSide }));
export const flat = (color: string) =>
  once(`flat${color}`, () => new MeshBasicMaterial({ color, side: DoubleSide }));
/** Coloured by its vertices. */
export const tinted = () =>
  once(
    'tinted',
    () =>
      new MeshBasicMaterial({
        vertexColors: true,
        transparent: true,
        opacity: 0.94,
        side: DoubleSide,
      }),
  );
export const glass = (color: string, opacity: number) =>
  once(
    `glass${color}${opacity}`,
    () =>
      new MeshBasicMaterial({
        color,
        transparent: true,
        opacity,
        depthWrite: false,
        side: DoubleSide,
      }),
  );

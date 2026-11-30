import { CylinderGeometry, Group, MathUtils, Matrix4, Vector3 } from 'three';
import type { Bot } from '../../lib/botAvatar';
import { facing, heightAt, onSkull, polarAt, sideAt, skullAt, toward } from './body';
import { clay, flat } from './palette';
import { ball, group, mesh, ring, rod, sheet, slab, starShape, turned, turnedSoft } from './parts';

type Shape = Bot['shape'];
const TURN = Math.PI * 2;
const TURNS = Array.from({ length: 24 }, (_, i) => (i / 24) * TURN);

/** Cloth laid over the head itself, from its top down to a height, so no head shows through it. */
const cloth = (shape: Shape, y: number, lift: number, from = 0, to = TURN) =>
  sheet((u, v) => {
    const turn = from + u * (to - from);
    return onSkull(shape, toward(v * polarAt(shape, y, turn) + 1e-4, turn), lift);
  });

/** A rolled edge around the head at a height. */
const hem = (shape: Shape, y: number, lift: number, thickness: number) =>
  rod(
    Array.from({ length: 48 }, (_, i) => {
      const turn = (i / 48) * TURN;
      return onSkull(shape, toward(polarAt(shape, y, turn), turn), lift);
    }),
    thickness,
    true,
  );

/** The height from which a stiff hat holds the whole head, given its room at each distance. */
const perch = (shape: Shape, radius: number, room: (distance: number) => number) =>
  Math.max(
    ...[0, 0.2, 0.4, 0.6, 0.8, 0.92, 1].flatMap((share) =>
      TURNS.map((turn) => heightAt(shape, share * radius, turn) - room(share * radius)),
    ),
  );

/** A brim that falls outward from a hat, and never through the head. */
const brim = (shape: Shape, from: number, to: number, y: number, fall: number) =>
  sheet((u, v) => {
    const turn = u * TURN;
    const r = from + (to - from) * v;
    const free = y - fall * ((r - from) / (to - from)) ** 2;
    return new Vector3(
      Math.sin(turn) * r,
      Math.max(free, heightAt(shape, r, turn) + 0.035),
      Math.cos(turn) * r,
    );
  });

const edge = (shape: Shape, r: number, y: number, fall: number, thickness: number) =>
  rod(
    Array.from({ length: 48 }, (_, i) => {
      const turn = (i / 48) * TURN;
      return new Vector3(
        Math.sin(turn) * r,
        Math.max(y - fall, heightAt(shape, r, turn) + 0.035),
        Math.cos(turn) * r,
      );
    }),
    thickness,
    true,
  );

const lying = (radius: number, tube: number, y: number, color: string) => {
  const made = mesh(ring(radius, tube), clay(color), [0, y, 0]);
  made.rotation.x = Math.PI / 2;
  return made;
};

const hats: Record<Exclude<Bot['hat'], 'none'>, (shape: Shape) => Group> = {
  beanie: (shape) =>
    group(
      mesh(cloth(shape, 0.56, 0.06), clay('#e4572e')),
      mesh(hem(shape, 0.56, 0.07, 0.115), clay('#ff8a5c')),
      mesh(ball(0.17), clay('#fff1e0'), [0, skullAt(shape, 0, 1, 0) + 0.16, 0]),
    ),
  crown: (shape) => {
    const r = 0.52;
    const y = perch(shape, r, (d) => (d < r * 0.95 ? 0.24 : 0)) - 0.03;
    const tip = (turn: number) => Math.abs((((turn / TURN) * 5) % 1) - 0.5) * 2;
    const wall = sheet((u, v) => {
      const turn = u * TURN;
      const rise = v * (0.2 + 0.28 * tip(turn));
      const wide = r + rise * 0.18;
      return new Vector3(Math.sin(turn) * wide, y + rise, Math.cos(turn) * wide);
    }, 160);
    const colors = ['#ff4d5a', '#4fb3f6', '#4fd6a6', '#ff7dbb', '#8b6cf6'];
    const jewels = colors.map((color, i) => {
      const turn = (i / 5) * TURN;
      const wide = r + 0.48 * 0.18;
      return mesh(ball(0.065), clay(color), [
        Math.sin(turn) * wide,
        y + 0.5,
        Math.cos(turn) * wide,
      ]);
    });
    return group(mesh(wall, clay('#ffc93c')), lying(r, 0.045, y, '#f0b429'), ...jewels);
  },
  party: (shape) => {
    const r = 0.4;
    const y = perch(shape, r, (d) => 1.02 * (1 - d / r)) - 0.02;
    const cone = turned([r, 0], [0, 1.02]);
    const stripes = [0.08, 0.33, 0.58].map((at) =>
      lying(r * (1 - at / 1.02) + 0.004, 0.034, y + at, '#ffd43d'),
    );
    return group(
      mesh(cone, clay('#ff5fa2'), [0, y, 0]),
      ...stripes,
      mesh(ball(0.12), clay('#7be0ff'), [0, y + 1.02, 0]),
    );
  },
  tophat: (shape) => {
    const y = perch(shape, 0.44, (d) => (d < 0.43 ? 0.7 : 0)) - 0.02;
    const crown = turned([0.46, 0], [0.45, 0.3], [0.49, 0.74], [0.46, 0.78], [0, 0.78]);
    return group(
      mesh(crown, clay('#2d2f3b'), [0, y, 0]),
      mesh(new CylinderGeometry(0.462, 0.476, 0.17, 64, 1, true), clay('#e0324a'), [
        0,
        y + 0.12,
        0,
      ]),
      mesh(brim(shape, 0.44, 0.8, y + 0.02, 0.06), clay('#2d2f3b')),
      mesh(edge(shape, 0.8, y + 0.02, 0.06, 0.03), clay('#2d2f3b')),
    );
  },
  wizard: (shape) => {
    const y = perch(shape, 0.48, (d) => 1.1 * (1 - d / 0.5)) - 0.02;
    const cone = turnedSoft(
      [0.5, 0],
      [0.39, 0.28],
      [0.27, 0.62],
      [0.14, 0.98],
      [0.04, 1.22],
      [0, 1.26],
    );
    const at = cone.getAttribute('position');
    // Bent by its own weight.
    for (let i = 0; i < at.count; i += 1) at.setX(i, at.getX(i) + 0.26 * at.getY(i) ** 2);
    cone.computeVertexNormals();
    const star = mesh(slab(starShape(0.11), 0.012, 0.01), flat('#ffe58a'), [0.06, y + 0.42, 0.335]);
    star.rotation.x = -0.34;
    star.castShadow = false;
    return group(
      mesh(brim(shape, 0.46, 0.98, y + 0.03, 0.12), clay('#4c5fc9')),
      mesh(edge(shape, 0.98, y + 0.03, 0.12, 0.028), clay('#4c5fc9')),
      mesh(cone, clay('#3a4ab4'), [0, y, 0]),
      lying(0.475, 0.045, y + 0.06, '#ffc93c'),
      star,
    );
  },
  propeller: (shape) => {
    const top = skullAt(shape, 0, 1, 0);
    const panels = Array.from({ length: 6 }, (_, i) =>
      mesh(
        cloth(shape, 0.68, 0.045, (i / 6) * TURN, ((i + 1) / 6) * TURN),
        clay(i % 2 ? '#ffd43d' : '#ff5a5f'),
      ),
    );
    const blades = [-1, 1].map((side) => {
      const blade = mesh(ball(1), clay(side < 0 ? '#4fb3f6' : '#4fd6a6'), [side * 0.25, 0, 0]);
      blade.scale.set(0.27, 0.03, 0.1);
      blade.rotation.x = side * 0.4;
      return blade;
    });
    const spin = group(...blades);
    spin.name = 'spin';
    spin.position.y = top + 0.26;
    return group(
      ...panels,
      mesh(hem(shape, 0.68, 0.04, 0.028), clay('#ff5a5f')),
      mesh(new CylinderGeometry(0.026, 0.026, 0.24, 12), clay('#9aa0b5'), [0, top + 0.14, 0]),
      spin,
      mesh(ball(0.052), clay('#e6e8f2'), [0, top + 0.27, 0]),
    );
  },
  headphones: (shape) => {
    const y = 0.04;
    // The furthest out the head is under a pad, flat or round as it may be there.
    const side = Math.max(
      ...TURNS.map((a) => sideAt(shape, y + Math.cos(a) * 0.23, Math.sin(a) * 0.23)),
      sideAt(shape, y, 0),
    );
    const top = skullAt(shape, 0, 1, 0) + 0.1;
    const band = Array.from({ length: 41 }, (_, i) => {
      const a = (i / 40) * Math.PI;
      const [x, up] = [Math.cos(a), Math.sin(a)];
      const oval = 1 / Math.hypot(x / (side + 0.16), up / top);
      // Around the corners of a head that has them.
      const r = Math.max(oval, skullAt(shape, x, up, 0) + 0.1);
      return new Vector3(x * r, y * (1 - up) + up * r, 0);
    });
    const cups = [-1, 1].flatMap((turn) => {
      const cup = mesh(new CylinderGeometry(0.27, 0.32, 0.15, 40), clay('#4a4f66'), [
        turn * (side + 0.19),
        y,
        0,
      ]);
      cup.rotation.z = (-turn * Math.PI) / 2;
      const pad = mesh(ring(0.23, 0.09), clay('#4fd6a6'), [turn * (side + 0.07), y, 0]);
      pad.rotation.y = Math.PI / 2;
      return [cup, pad];
    });
    return group(mesh(rod(band, 0.06), clay('#4a4f66')), ...cups);
  },
  sprout: (shape) => {
    const top = skullAt(shape, 0, 1, 0);
    const leaf = (side: number, size: number, color: string) => {
      const made = mesh(ball(1), clay(color), [side * 0.27 * size, top + 0.4, 0]);
      made.scale.set(0.3 * size, 0.05, 0.17 * size);
      made.rotation.set(0.25, side * 0.3, side * 0.5);
      return made;
    };
    const stem = [-0.06, 0.16, 0.36].map((y, i) => new Vector3(i === 1 ? 0.04 : 0, top + y, 0));
    return group(
      mesh(rod(stem, 0.035), clay('#3f9a3a')),
      leaf(-1, 1, '#6fcf4f'),
      leaf(1, 1.15, '#8ee06a'),
    );
  },
  bow: (shape) => {
    const loops = [-1, 1].map((side) => {
      const loop = mesh(ball(1), clay('#ff6fb0'), [side * 0.21, 0, 0]);
      loop.scale.set(0.23, 0.17, 0.1);
      loop.rotation.z = side * 0.3;
      return loop;
    });
    const bow = group(...loops, mesh(ball(0.09), clay('#e03e86')));
    const [polar, turn] = [0.66, 0.72];
    const out = facing(shape, polar, turn);
    // Pinned to the head, but standing up from it to be seen from the front.
    const front = out
      .clone()
      .multiplyScalar(0.5)
      .add(new Vector3(0.12, 0.1, 1))
      .normalize();
    bow.position.copy(onSkull(shape, toward(polar, turn), 0)).addScaledVector(out, 0.12);
    const along = new Vector3(0, 1, 0).cross(front).normalize();
    bow.setRotationFromMatrix(new Matrix4().makeBasis(along, front.clone().cross(along), front));
    bow.rotateZ(-0.3);
    return group(bow);
  },
  beret: (shape) => {
    const y = 0.7;
    const top = skullAt(shape, 0, 1, 0);
    const felt = clay('#8c2f4a');
    const puff = mesh(ball(1), felt, [0.1, top - 0.04, 0.02]);
    puff.scale.set(0.84, 0.3, 0.8);
    puff.rotation.z = -0.16;
    const stem = mesh(
      rod(
        [0, 0.06, 0.13].map((up) => new Vector3(0.1, top + 0.2 + up, 0)),
        0.03,
      ),
      felt,
    );
    return group(
      mesh(cloth(shape, y, 0.05), felt),
      mesh(hem(shape, y, 0.045, 0.045), clay('#6d2038')),
      puff,
      stem,
    );
  },
  helmet: (shape) => {
    // Open over the face, and down over the ears.
    const lowest = (turn: number) => {
      const away = Math.abs(((turn + Math.PI) % TURN) - Math.PI);
      return 0.54 - 0.84 * MathUtils.smoothstep(away, 0.62, 1.15);
    };
    const at = (turn: number, share: number, lift: number) =>
      onSkull(shape, toward(share * polarAt(shape, lowest(turn), turn) + 1e-4, turn), lift);
    const shell = sheet((u, v) => at(u * TURN, v, 0.1), 120, 28);
    const trim = Array.from({ length: 96 }, (_, i) => at((i / 96) * TURN, 1, 0.1));
    const front = at(0, 1, 0.1);
    const peak = mesh(ball(1), clay('#f3e6cf'), [0, front.y + 0.02, front.z + 0.06]);
    peak.scale.set(0.5, 0.035, 0.26);
    peak.rotation.x = 0.22;
    return group(mesh(shell, clay('#1f8f8a')), mesh(rod(trim, 0.045, true), clay('#f3e6cf')), peak);
  },
  halo: (shape) => {
    const halo = mesh(ring(0.5, 0.045), flat('#ffe08a'), [0, skullAt(shape, 0, 1, 0) + 0.3, 0]);
    halo.rotation.x = Math.PI / 2 - 0.28;
    halo.castShadow = false;
    return group(halo);
  },
};

const built = new Map<string, Group>();

/** A hat cut for a shape. Cut once: the next bot to wear it shares its geometry. */
export function hatOf({ hat: kind, shape }: Bot): Group {
  if (kind === 'none') return new Group();
  const key = `${kind} ${shape}`;
  const hat = built.get(key) ?? hats[kind](shape);
  built.set(key, hat);
  return hat.clone(true);
}

import {
  BoxGeometry,
  Color,
  Float32BufferAttribute,
  type Group,
  Shape,
  ShapeGeometry,
  Vector3,
} from 'three';
import type { Bot } from '../../lib/botAvatar';
import { frontAt, girthAt, onSkull, radiusAt } from './body';
import { clay, flat, glass, tinted } from './palette';
import { ball, group, heartShape, mesh, ring, rod, sheet, starShape, turned } from './parts';

/** Where the skin's shader draws the eyes; what is worn on them is put there too. */
const EYE_Y = 0.08;
const eyeSpots = (eyes: Bot['eyes']): number[] => (eyes === 'cyclops' ? [0] : [-0.3, 0.3]);

type Framed = 'round' | 'heart' | 'star' | 'monocle';
const frames: Record<Framed, string> = {
  round: '#2a2b36',
  heart: '#ff3d7f',
  star: '#ffc93c',
  monocle: '#ffc93c',
};

function lensShape(kind: Framed): Shape {
  if (kind === 'heart') return heartShape(0.24);
  if (kind === 'star') return starShape(0.34, 0.56);
  return new Shape().absarc(0, 0, 0.275, 0, Math.PI * 2, false) as Shape;
}

/** Glasses stand off the face on their bridge, with arms that go back around the head. */
function framed(kind: Framed, { shape, eyes }: Bot): Group {
  const frame = clay(frames[kind]);
  const spots = eyeSpots(eyes);
  const single = spots.length === 1;
  const size = single ? 1.5 : 1;
  const worn = kind === 'monocle' ? spots.slice(-1) : spots;
  const outline = lensShape(kind);
  const rim = outline.getSpacedPoints(80).map((p) => new Vector3(p.x, p.y, 0));
  rim.pop();
  const tint =
    kind === 'heart'
      ? glass('#ff4f92', 0.5)
      : kind === 'star'
        ? glass('#ffd24d', 0.45)
        : glass('#e4f3ff', 0.18);
  const z = frontAt(shape, single ? 0 : 0.22, EYE_Y) + 0.1;
  const made = group(
    ...worn.map((x) => {
      const lens = group(
        mesh(rod(rim, 0.036, true), frame),
        mesh(new ShapeGeometry(outline, 24), tint),
      );
      lens.position.set(x, EYE_Y, z);
      lens.rotation.y = x * 0.4;
      lens.scale.setScalar(size);
      return lens;
    }),
  );
  if (kind === 'monocle') {
    const x = (worn[0] ?? 0) + 0.2 * size;
    const chain = [
      new Vector3(x, EYE_Y - 0.2, z),
      new Vector3(x + 0.14, -0.4, frontAt(shape, x + 0.14, -0.4) + 0.05),
      new Vector3(x + 0.06, -0.62, frontAt(shape, x + 0.06, -0.62) + 0.03),
    ];
    made.add(mesh(rod(chain, 0.014), frame));
    return made;
  }
  if (!single) {
    const bridge = [-0.05, 0, 0.05].map(
      (x) => new Vector3(x, EYE_Y + (x === 0 ? 0.08 : 0.04), z + (x === 0 ? 0.04 : 0.02)),
    );
    made.add(mesh(rod(bridge, 0.034), frame));
  }
  const temple = radiusAt(shape, 1, EYE_Y, 0.1) + 0.02;
  for (const side of [-1, 1]) {
    const arm = [
      new Vector3(side * (single ? 0.4 : 0.56), EYE_Y + 0.04, z - 0.07),
      onSkull(shape, new Vector3(side * 0.82, EYE_Y, 0.58).normalize(), 0.05),
      new Vector3(side * temple, EYE_Y + 0.02, 0.1),
      new Vector3(side * temple * 0.97, EYE_Y - 0.1, -0.22),
    ];
    made.add(mesh(rod(arm, 0.034), frame));
  }
  return made;
}

const glare = ['#ff3fd8', '#8a5cff', '#2fb8ff', '#3dffd8'].map((color) => new Color(color));

/** One mirrored shield around the face, its colours running across it. */
function futuristic({ shape, eyes }: Bot): Group {
  const single = eyes === 'cyclops';
  const tall = single ? 1.45 : 1;
  const span = 1.28;
  const side = girthAt(shape, EYE_Y, Math.PI / 2) + 0.05;
  const front = frontAt(shape, 0, EYE_Y) + 0.13;
  // An oval around the head, pushed out wherever the head is wider than it.
  const wrap = (turn: number, y: number, lift = 0) => {
    const oval = 1 / Math.hypot(Math.sin(turn) / side, Math.cos(turn) / front);
    const r = Math.max(oval, girthAt(shape, y, turn) + 0.06) + lift;
    return new Vector3(Math.sin(turn) * r, y, Math.cos(turn) * r);
  };
  const turnOf = (u: number) => (u * 2 - 1) * span;
  const top = (u: number) => {
    const t = Math.abs(u * 2 - 1);
    // A single eye is tall: the brow rises over the middle of it.
    const brow = single ? 0.13 * (1 - t * t) : 0;
    return EYE_Y + tall * (0.2 + brow + 0.05 * t - 0.12 * t ** 4);
  };
  const bottom = (u: number) => {
    const t = Math.abs(u * 2 - 1);
    const nose = single ? 0 : 0.13 * Math.exp(-((t / 0.13) ** 2));
    return EYE_Y - tall * (0.27 - nose - 0.33 * t ** 2.4);
  };
  const shield = sheet((u, v) => wrap(turnOf(u), bottom(u) + (top(u) - bottom(u)) * v), 96, 20);
  const at = shield.getAttribute('position');
  const colors: number[] = [];
  for (let i = 0; i < at.count; i += 1) {
    const u = (i % 97) / 96;
    const v = Math.floor(i / 97) / 20;
    const along = Math.min(Math.max(u * 0.8 + v * 0.2, 0), 0.999) * (glare.length - 1);
    const from = glare[Math.floor(along)] ?? new Color();
    const to = glare[Math.floor(along) + 1] ?? from;
    const color = from
      .clone()
      .lerp(to, along % 1)
      .multiplyScalar(0.42 + 0.58 * v);
    // Two slanted glints.
    const slant = u + v * 0.07;
    const glint =
      Math.exp(-(((slant - 0.3) / 0.022) ** 2)) * 0.75 +
      Math.exp(-(((slant - 0.365) / 0.009) ** 2)) * 0.6;
    color.lerp(new Color('#ffffff'), Math.min(glint, 1));
    colors.push(color.r, color.g, color.b);
  }
  shield.setAttribute('color', new Float32BufferAttribute(colors, 3));
  const along = (edge: (u: number) => number, lift: number) =>
    Array.from({ length: 40 }, (_, i) => wrap(turnOf(i / 39), edge(i / 39), lift));
  const made = group(
    mesh(shield, tinted()),
    mesh(rod(along(top, 0.005), 0.032), clay('#1b1c25')),
    mesh(rod(along(bottom, 0.004), 0.012), flat('#8ffcff')),
  );
  for (const turn of [-1, 1]) {
    const start = wrap(turn * span, EYE_Y + tall * 0.11, 0.005);
    const girth = girthAt(shape, EYE_Y, Math.PI / 2) + 0.03;
    const arm = [
      start,
      new Vector3(turn * Math.max(girth, Math.abs(start.x)), EYE_Y + 0.09, start.z * 0.3),
      new Vector3(turn * girth, EYE_Y + 0.06, -0.2),
    ];
    made.add(mesh(rod(arm, 0.032), clay('#1b1c25')));
  }
  return made;
}

/** Workshop goggles: a deep metal cup over each eye, on a strap that goes around the head. */
function goggles({ shape, eyes }: Bot): Group {
  const single = eyes === 'cyclops';
  const y = single ? 0.1 : EYE_Y;
  const inner = single ? 0.37 : 0.235;
  const outer = inner + (single ? 0.1 : 0.075);
  const steel = clay('#9aa3b3');
  const cups = eyeSpots(eyes).map((x) => {
    const front = frontAt(shape, x, y) + 0.17;
    const lowest = Math.min(
      ...[
        [outer, 0],
        [-outer, 0],
        [0, outer],
        [0, -outer],
      ].map(([dx = 0, dy = 0]) => frontAt(shape, x + dx, y + dy)),
    );
    // Deep enough to meet the skin all the way around.
    const deep = front - lowest + 0.12;
    const cup = turned(
      [inner + 0.03, -deep],
      [outer - 0.035, -deep],
      [outer - 0.03, -0.085],
      [outer, -0.07],
      [outer + 0.008, -0.03],
      [outer - 0.008, 0],
      [inner + 0.016, 0.004],
      [inner, -0.014],
      [inner, -0.09],
    );
    cup.rotateX(Math.PI / 2);
    const lens = new ShapeGeometry(
      new Shape().absarc(0, 0, inner, 0, Math.PI * 2, false) as Shape,
      48,
    );
    const shine = Array.from({ length: 12 }, (_, i) => {
      const a = Math.PI * 0.6 + (i / 11) * 0.75;
      return new Vector3(Math.cos(a) * inner * 0.82, Math.sin(a) * inner * 0.82, -0.02);
    });
    const face = rod(
      Array.from({ length: 48 }, (_, i) => {
        const a = (i / 48) * Math.PI * 2;
        const r = (inner + outer) / 2 + 0.004;
        return new Vector3(Math.cos(a) * r, Math.sin(a) * r, -0.002);
      }),
      (outer - inner) * 0.34,
      true,
    );
    face.scale(1, 1, 0.4);
    const made = group(
      mesh(cup, steel),
      mesh(face, clay('#c9d0db')),
      mesh(lens, glass('#dff1ff', 0.14), [0, 0, -0.03]),
      mesh(rod(shine, inner * 0.06), glass('#ffffff', 0.6)),
    );
    made.position.set(x, y, front);
    made.rotation.y = x * 0.4;
    return made;
  });
  const reach = (single ? 0 : 0.3) + outer - 0.05;
  const from = Math.atan2(reach, frontAt(shape, reach, y));
  const height = single ? 0.22 : 0.17;
  return group(strap(shape, y, height, from, '#30313c', '#9aa3b3'), ...cups);
}

/** A strap around the back of the head, from one side of the face to the other. */
function strap(
  shape: Bot['shape'],
  y: number,
  height: number,
  from: number,
  color: string,
  metal: string,
): Group {
  const around = (u: number) => from + u * (2 * Math.PI - 2 * from);
  // The widest the head is within the strap's height, so no bump of it comes through.
  const girth = (turn: number) =>
    Math.max(...[-0.5, 0, 0.5].map((t) => girthAt(shape, y + t * height, turn)));
  const at = (turn: number, dy: number, lift: number) => {
    const r = girth(turn) + lift;
    return new Vector3(Math.sin(turn) * r, y + dy, Math.cos(turn) * r);
  };
  const band = sheet((u, v) => at(around(u), (v - 0.5) * height, 0.035), 120, 4);
  const buckles = [from + 0.16, 2 * Math.PI - from - 0.16].map((turn) => {
    const buckle = mesh(new BoxGeometry(0.06, height + 0.05, 0.035), clay(metal));
    buckle.position.copy(at(turn, 0, 0.045));
    buckle.rotation.y = turn;
    return buckle;
  });
  return group(mesh(band, clay(color)), ...buckles);
}

/** A dive mask over the eyes, with its snorkel up one side. */
function diver({ shape, eyes }: Bot): Group {
  const single = eyes === 'cyclops';
  const [half, tall] = single ? [0.6, 0.43] : [0.74, 0.29];
  const y = single ? 0.12 : EYE_Y;
  const front = frontAt(shape, 0, y);
  // A window bent around the face, its corners as round as a pebble's.
  const at = (a: number, size: number, lift: number) => {
    const [c, s] = [Math.cos(a), Math.sin(a)];
    const round = 1 / (Math.abs(c) ** 3.2 + Math.abs(s) ** 3.2) ** (1 / 3.2);
    const turn = c * round * half * size;
    const height = y + s * round * tall * size;
    const skin = girthAt(shape, height, turn);
    const r = Math.max(skin, front * 0.94) + lift;
    return new Vector3(Math.sin(turn) * r, height, Math.cos(turn) * r);
  };
  const loop = (size: number, lift: number) =>
    Array.from({ length: 64 }, (_, i) => at((i / 64) * Math.PI * 2, size, lift));
  const side = girthAt(shape, y, Math.PI / 2);
  const pipe = [
    new Vector3(0.62, -0.42, frontAt(shape, 0.62, -0.42) + 0.1),
    new Vector3(side * 0.86 + 0.1, -0.34, 0.46),
    new Vector3(side + 0.16, -0.02, 0.2),
    new Vector3(side + 0.17, 0.5, 0.1),
    new Vector3(side + 0.1, 1.08, 0.04),
  ];
  const cap = mesh(ring(0.075, 0.03), clay('#ff7a2f'), [side + 0.1, 1.08, 0.04]);
  cap.rotation.x = Math.PI / 2;
  return group(
    mesh(
      sheet((u, v) => at(u * Math.PI * 2, v, 0.1), 64, 10),
      glass('#7fd8ff', 0.28),
    ),
    mesh(
      sheet((u, v) => at(u * Math.PI * 2, 1, 0.02 + v * 0.1), 64, 2),
      clay('#24407a'),
    ),
    mesh(rod(loop(1, 0.12), 0.055, true), clay('#ff7a2f')),
    mesh(rod(pipe, 0.065), clay('#24407a')),
    mesh(ball(0.085), clay('#ff7a2f'), [0.62, -0.42, frontAt(shape, 0.62, -0.42) + 0.1]),
    cap,
    strap(shape, y, 0.15, half - 0.04, '#24407a', '#ff7a2f'),
  );
}

export function glassesOf(bot: Bot): Group {
  const { glasses: kind } = bot;
  const made =
    kind === 'none'
      ? group()
      : kind === 'futuristic'
        ? futuristic(bot)
        : kind === 'goggles'
          ? goggles(bot)
          : kind === 'diver'
            ? diver(bot)
            : framed(kind, bot);
  // A thin frame's shadow only dirties the face.
  made.traverse((part) => {
    part.castShadow = false;
  });
  return made;
}

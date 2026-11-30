import { Color, MeshToonMaterial, Vector2 } from 'three';
import type { Bot } from '../../lib/botAvatar';
import { inkOf, irises, skins } from './colors';
import { ramp } from './palette';

const KINDS: Bot['eyes'][] = ['pill', 'dot', 'wide', 'sparkle', 'sleepy', 'cyclops', 'button'];

/** What moves in a face. */
export interface Expression {
  gazeX: number;
  gazeY: number;
  /** 1 is shut. */
  blink: number;
  /** Each from 0 to 1: the eyes' arcs and the open mouth, the eyes screwed up, the blush. */
  joy: number;
  squeeze: number;
  blush: number;
  /** How far the mouth is open for a sound, and how round it is for it. */
  talk: number;
  round: number;
}

// The face, drawn on the skin as shapes by their distance: sharp at any size, with no thickness,
// and where the skin goes it goes too. `p` is a point of the face seen from the front.
const FACE = `
uniform vec3 ink, base, iris;
uniform vec2 gaze;
uniform int kind;
uniform float blink, joy, squeeze, blush, talk, round_;
varying vec3 vRest;

float fill(float d) { float w = fwidth(d) * 0.75 + 1e-5; return 1.0 - smoothstep(-w, w, d); }
// True to the first order, so a line of some width keeps it all around even a very flat one.
float oval(vec2 p, vec2 r) {
  float k = length(p / r);
  return k * (k - 1.0) / max(length(p / (r * r)), 1e-4);
}
float bar(vec2 p, vec2 a, vec2 b) {
  vec2 pa = p - a, ba = b - a;
  return length(pa - ba * clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0));
}
// The part of a circle within \`half_\` radians of straight up, with round ends.
float arc(vec2 p, float r, float half_) {
  p.x = abs(p.x);
  vec2 end = vec2(sin(half_), cos(half_));
  return end.y * p.x > end.x * p.y ? length(p - end * r) : abs(length(p) - r);
}
void paint(inout vec3 under, vec3 color, float amount) { under = mix(under, color, amount); }

void drawEye(inout vec3 c, vec2 p, float side) {
  if (squeeze > 0.5) {
    float s = kind == 5 ? 1.7 : 1.0;
    vec2 q = vec2(p.x * (kind == 5 ? 1.0 : side), p.y) / s;
    float d = min(bar(q, vec2(0.085, 0.085), vec2(-0.06, 0.0)), bar(q, vec2(0.085, -0.085), vec2(-0.06, 0.0)));
    paint(c, ink, fill(d - 0.03));
    return;
  }
  if (joy > 0.5) {
    float r = kind == 5 ? 0.24 : 0.125;
    paint(c, ink, fill(arc(p + vec2(0.0, r * 0.45), r, 1.35) - 0.032));
    return;
  }
  if (blink > 0.8) {
    // Shut, it is a stroke like the mouth's. An oval this flat has no distance worth drawing by.
    float half_ = kind == 5 ? 0.27 : kind == 2 || kind == 4 ? 0.16 : kind == 0 ? 0.058 : kind == 1 ? 0.078 : 0.11;
    paint(c, ink, fill(bar(p, vec2(-half_, 0.0), vec2(half_, 0.0)) - 0.026));
    return;
  }
  float open = 1.0 - blink;
  vec2 q = vec2(p.x, p.y / open);
  vec2 look = gaze * vec2(0.075, -0.07);
  vec3 white = vec3(1.0), line = mix(base, vec3(0.008), 0.4);
  if (kind == 0) {
    vec2 b = abs(q - look * 0.5) - vec2(0.0, 0.105);
    paint(c, ink, fill((length(vec2(b.x, max(b.y, 0.0))) - 0.085) * open));
  } else if (kind == 1) {
    paint(c, ink, fill(oval(q - look * 0.5, vec2(0.105, 0.13)) * open));
  } else if (kind == 3) {
    float ball = oval(q, vec2(0.165, 0.2)) * open;
    float inside = fill(ball);
    vec3 spark = 1.0 - ink;
    paint(c, ink, inside);
    paint(c, mix(ink, base, 0.07), min(inside, fill(oval(q - vec2(0.0, -0.1), vec2(0.11, 0.075)))));
    vec2 at = q - look * 0.35;
    paint(c, spark, min(inside, fill(oval(at - vec2(-0.05, 0.075), vec2(0.06)))));
    paint(c, spark, min(inside, fill(oval(at - vec2(0.06, -0.05), vec2(0.028)))));
  } else if (kind == 6) {
    float button = oval(p, vec2(0.16, 0.16 * open));
    paint(c, ink, fill(button));
    vec3 pale = mix(ink, vec3(0.5), 0.35);
    paint(c, pale, fill(abs(button + 0.032) - 0.009));
    vec2 hole = abs(q - look * 0.25) - vec2(0.04);
    paint(c, base, min(fill(button), fill(oval(hole, vec2(0.02)))));
  } else {
    // Wide, sleepy and cyclops: a white, an iris with its colour, and a pupil in it.
    float s = kind == 5 ? 1.6 : 1.0;
    float ball = oval(p, vec2(0.215, 0.215 * open) * s);
    float inside = fill(ball);
    paint(c, line, fill(ball - 0.016));
    paint(c, white, inside);
    vec2 at = q - look * s - vec2(0.0, kind == 4 ? -0.03 : 0.0);
    float disc = oval(at, vec2(0.128 * s));
    paint(c, iris, min(inside, fill(disc)));
    paint(c, iris * 0.5, min(inside, fill(abs(disc + 0.008 * s) - 0.008 * s)));
    paint(c, vec3(0.006, 0.006, 0.01), min(inside, fill(oval(at, vec2(0.068 * s)))));
    paint(c, white, min(inside, fill(oval(at - vec2(0.042, 0.048) * s, vec2(0.034 * s)))));
    if (kind == 4) {
      float lid = min(fill(ball - 0.016), fill(0.015 - q.y));
      paint(c, mix(base, vec3(0.008), 0.2), lid);
      paint(c, line, min(fill(ball - 0.016), fill(abs(q.y - 0.015) - 0.014)));
    }
  }
}

// Painted everywhere and kept in front: leaving early would break the derivatives at the edge.
void drawFace(inout vec3 skin) {
  vec3 c = skin;
  vec2 p = vRest.xy;
  vec2 cheek = vec2(abs(p.x) - 0.52, p.y + 0.14);
  paint(c, vec3(1.0, 0.18, 0.36), 0.55 * blush * (1.0 - smoothstep(0.35, 1.0, length(cheek / vec2(0.17, 0.11)))));
  float side = p.x < 0.0 ? -1.0 : 1.0;
  if (kind == 5) drawEye(c, p - vec2(0.0, 0.1), 1.0);
  else drawEye(c, p - vec2(side * 0.3, 0.08), side);

  vec2 m = p - vec2(0.0, kind == 5 ? -0.44 : -0.31);
  vec3 dark = vec3(0.05, 0.008, 0.016);
  if (squeeze > 0.5) {
    paint(c, dark, fill(oval(m - vec2(0.0, -0.02), vec2(0.06, 0.07))));
  } else if (talk > 0.02 && joy < 0.5) {
    // Drawn large: it has to be read on a face no bigger than a thumb.
    vec2 size = vec2(mix(0.185, 0.105, round_) * mix(0.8, 1.0, talk), 0.028 + 0.165 * talk);
    float mouth = oval(m - vec2(0.0, -0.035), size) - 0.012;
    paint(c, dark, fill(mouth));
    float tongue = oval(m - vec2(0.0, -0.035 - size.y * 0.75), vec2(size.x * 0.66, size.y * 0.5));
    paint(c, vec3(1.0, 0.22, 0.34), min(fill(tongue), fill(mouth + 0.014)));
  } else if (joy > 0.04) {
    vec2 size = vec2(mix(0.11, 0.175, joy), 0.02 + 0.17 * joy);
    float mouth = max(oval(m - vec2(0.0, 0.03), size), m.y - 0.03) - 0.012;
    paint(c, dark, fill(mouth));
    float tongue = oval(m - vec2(0.0, 0.03 - size.y * 0.95), vec2(size.x * 0.62, size.y * 0.5));
    paint(c, vec3(1.0, 0.22, 0.34), min(fill(tongue), fill(mouth + 0.012)));
  } else {
    paint(c, ink, fill(arc(vec2(m.x, -(m.y - 0.07)), 0.115, 0.95) - 0.024));
  }
  skin = mix(skin, c, smoothstep(0.0, 0.08, vRest.z));
}
`;

/** A bot's skin: soft clay with its face drawn on it. Each bot has its own. */
export function skinMaterial() {
  const uniforms = {
    ink: { value: new Color() },
    base: { value: new Color() },
    iris: { value: new Color() },
    gaze: { value: new Vector2() },
    kind: { value: 0 },
    blink: { value: 0 },
    joy: { value: 0 },
    squeeze: { value: 0 },
    blush: { value: 0 },
    talk: { value: 0 },
    round_: { value: 0 },
  };
  const material = new MeshToonMaterial({ gradientMap: ramp });
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = `attribute vec3 rest;\nvarying vec3 vRest;\n${shader.vertexShader.replace(
      '#include <begin_vertex>',
      '#include <begin_vertex>\nvRest = rest;',
    )}`;
    shader.fragmentShader = `${FACE}\n${shader.fragmentShader
      .replace('#include <map_fragment>', '#include <map_fragment>\ndrawFace(diffuseColor.rgb);')
      // A breath of light around the edge, or a dark bot would be lost on a dark page.
      .replace(
        '#include <opaque_fragment>',
        `float edge = pow(1.0 - clamp(dot(normal, normalize(vViewPosition)), 0.0, 1.0), 3.0);
        outgoingLight += mix(base, vec3(1.0), 0.35) * edge * 0.16;
        #include <opaque_fragment>`,
      )}`;
  };
  // One program for all of them; only the uniforms differ.
  material.customProgramCacheKey = () => 'bot-skin';

  return {
    material,
    paint(bot: Bot) {
      material.color.set(skins[bot.color]);
      uniforms.base.value.set(skins[bot.color]);
      uniforms.ink.value.set(inkOf(bot.color));
      uniforms.iris.value.set(irises[bot.iris]);
      uniforms.kind.value = KINDS.indexOf(bot.eyes);
    },
    express({ gazeX, gazeY, blink, joy, squeeze, blush, talk, round }: Expression) {
      uniforms.talk.value = talk;
      uniforms.round_.value = round;
      uniforms.gaze.value.set(gazeX, gazeY);
      uniforms.blink.value = blink;
      uniforms.joy.value = joy;
      uniforms.squeeze.value = squeeze;
      uniforms.blush.value = blush;
    },
  };
}

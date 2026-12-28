import { Color, MeshBasicMaterial, Vector2 } from 'three';
import { inkOf, irises, skins } from './colors';
import type { Bot } from './descriptor';

const KINDS: Bot['eyes'][] = ['pill', 'dot', 'wide', 'sparkle', 'sleepy', 'cyclops', 'button'];

/** What moves in a face. */
export interface Expression {
  gazeX: number;
  gazeY: number;
  /** 1 is shut. */
  blink: number;
}

// The face, drawn on the skin as shapes by their distance: sharp at any size, with no thickness,
// and where the skin goes it goes too. `p` is a point of the face seen from the front.
const FACE = `
uniform vec3 ink, base, iris;
uniform vec2 gaze;
uniform int kind;
uniform float blink;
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
void paint(inout vec3 under, vec3 color, float amount) { under = mix(under, color, amount); }

void drawEye(inout vec3 c, vec2 p) {
  if (blink > 0.8) {
    // An oval this flat has no distance worth drawing by.
    float half_ = kind == 5 ? 0.27 : kind == 2 || kind == 4 ? 0.16 : kind == 0 ? 0.076 : kind == 1 ? 0.078 : 0.11;
    paint(c, ink, fill(bar(p, vec2(-half_, 0.0), vec2(half_, 0.0)) - 0.026));
    return;
  }
  float open = 1.0 - blink;
  vec2 q = vec2(p.x, p.y / open);
  vec2 look = gaze * vec2(0.075, -0.07);
  vec3 white = vec3(1.0), line = mix(base, vec3(0.008), 0.4);
  if (kind == 0) {
    vec2 b = abs(q - look * 0.5) - vec2(0.0, 0.135);
    paint(c, ink, fill((length(vec2(b.x, max(b.y, 0.0))) - 0.102) * open));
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
  float side = p.x < 0.0 ? -1.0 : 1.0;
  if (kind == 5) drawEye(c, p - vec2(0.0, 0.1));
  else drawEye(c, p - vec2(side * (kind == 0 ? 0.24 : 0.3), 0.08));

  skin = mix(skin, c, smoothstep(0.0, 0.08, vRest.z));
}
`;

/** Keep the palette color constant as the bot moves through the scene. */
export function skinMaterial() {
  const uniforms = {
    ink: { value: new Color() },
    base: { value: new Color() },
    iris: { value: new Color() },
    gaze: { value: new Vector2() },
    kind: { value: 0 },
    blink: { value: 0 },
  };
  const material = new MeshBasicMaterial({ toneMapped: false });
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = `attribute vec3 rest;\nvarying vec3 vRest;\n${shader.vertexShader.replace(
      '#include <begin_vertex>',
      '#include <begin_vertex>\nvRest = rest;',
    )}`;
    shader.fragmentShader = `${FACE}\n${shader.fragmentShader.replace(
      '#include <map_fragment>',
      '#include <map_fragment>\ndrawFace(diffuseColor.rgb);',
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
    express({ gazeX, gazeY, blink }: Expression) {
      uniforms.gaze.value.set(gazeX, gazeY);
      uniforms.blink.value = blink;
    },
  };
}

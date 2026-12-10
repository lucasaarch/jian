import { type RefObject, useEffect, useRef } from 'react';

const VERTEX = `#version 300 es
in vec2 at;
void main() { gl_Position = vec4(at, 0.0, 1.0); }`;

// The surface of deep water after a drop falls in it (Cauchy–Poisson): at radius R and time t the
// local wave number is g·t²/4R², so long waves lead, short ones trail, and crests drift apart as
// they leave. Only the light on the slopes is drawn; flat water is transparent.
const FRAGMENT = `#version 300 es
precision highp float;
uniform vec2 origin;
uniform float scale, time, dark;
out vec4 color;

const float G = 320.0; // Sets the speed: the front crosses about nine face radii in two seconds.
const float DROP = 0.2; // The drop's width in face radii, which sets the length of the waves.

void main() {
  vec2 p = (gl_FragCoord.xy - origin) / scale;
  float angle = atan(p.y, p.x);
  float r = length(p);
  // Water is never a perfect circle.
  float R = max(r + 0.035 * sin(angle * 3.0 + 1.7) + 0.02 * sin(angle * 5.0 - 0.6), 0.05);
  float k = G * time * time / (4.0 * R * R);
  float ka = k * DROP;
  float amplitude = pow(ka, 1.5) * exp(-1.5 * (ka - 1.0)) / sqrt(1.0 + 0.6 * R) * exp(-0.6 * time);
  float slope = amplitude * min(ka, 2.0) * sin(k * R);

  vec3 normal = normalize(vec3(-(p / max(r, 0.001)) * slope * 1.3, 1.0));
  vec3 light = normalize(vec3(-0.5, 0.7, 0.75));
  vec3 halfway = normalize(light + vec3(0.0, 0.0, 1.0));
  float shade = dot(normal, light) - light.z;
  float glint = max(pow(max(dot(normal, halfway), 0.0), 40.0) - pow(halfway.z, 40.0), 0.0);

  float lit = 0.55 * glint + 0.3 * max(shade, 0.0);
  float shadow = 0.34 * max(-shade, 0.0) + 0.06 * glint;
  float alpha = mix(shadow, lit, dark);
  alpha *= smoothstep(0.0, 0.12, time) * (1.0 - smoothstep(7.0, 13.0, r));
  // A little noise, or the faint gradients show bands.
  float grain = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - 0.5;
  alpha = clamp(alpha + grain / 255.0, 0.0, 1.0);
  color = vec4(vec3(dark) * alpha, alpha);
}`;

const DURATION_S = 4;
/** Sharper than this costs a large screen's GPU more than the soft waves show. */
const MAX_PIXEL_RATIO = 1.5;

function compile(gl: WebGL2RenderingContext): WebGLProgram | null {
  const program = gl.createProgram();
  if (!program) return null;
  for (const [type, source] of [
    [gl.VERTEX_SHADER, VERTEX],
    [gl.FRAGMENT_SHADER, FRAGMENT],
  ] as const) {
    const shader = gl.createShader(type);
    if (!shader) {
      gl.deleteProgram(program);
      return null;
    }
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if (gl.getProgramParameter(program, gl.LINK_STATUS)) return program;
  console.error('The ripple could not be drawn.', gl.getProgramInfoLog(program));
  gl.deleteProgram(program);
  return null;
}

/**
 * One wave train over its positioned parent, from the middle of `source` after `delay` seconds.
 * A decoration: without WebGL 2 it draws nothing.
 */
export function Ripple({
  source,
  delay,
}: {
  source: RefObject<HTMLElement | null>;
  delay: number;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const element = canvas.current;
    const gl = element?.getContext('webgl2', { antialias: false });
    const program = gl ? compile(gl) : null;
    if (!element || !gl || !program) return;

    const buffer = gl.createBuffer();
    if (!buffer) {
      gl.deleteProgram(program);
      return;
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    // One triangle that covers the whole canvas.
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const at = gl.getAttribLocation(program, 'at');
    gl.enableVertexAttribArray(at);
    gl.vertexAttribPointer(at, 2, gl.FLOAT, false, 0, 0);
    // biome-ignore lint/correctness/useHookAtTopLevel: a WebGL call, not a hook.
    gl.useProgram(program);
    const uniform = (name: string) => gl.getUniformLocation(program, name);
    const uniforms = {
      origin: uniform('origin'),
      scale: uniform('scale'),
      time: uniform('time'),
      dark: uniform('dark'),
    };

    const begun = performance.now();
    let frame = requestAnimationFrame(function draw(now) {
      const time = (now - begun) / 1000 - delay;
      if (time > 0 && source.current) {
        const ratio = Math.min(window.devicePixelRatio, MAX_PIXEL_RATIO);
        const box = element.getBoundingClientRect();
        const face = source.current.getBoundingClientRect();
        const width = Math.round(box.width * ratio);
        const height = Math.round(box.height * ratio);
        if (element.width !== width) element.width = width;
        if (element.height !== height) element.height = height;
        gl.viewport(0, 0, width, height);
        gl.uniform2f(
          uniforms.origin,
          (face.x + face.width / 2 - box.x) * ratio,
          height - (face.y + face.height / 2 - box.y) * ratio,
        );
        gl.uniform1f(uniforms.scale, (face.width / 2) * ratio);
        gl.uniform1f(uniforms.time, time);
        gl.uniform1f(uniforms.dark, document.documentElement.classList.contains('dark') ? 1 : 0);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      }
      if (time < DURATION_S) frame = requestAnimationFrame(draw);
    });

    return () => {
      cancelAnimationFrame(frame);
      gl.deleteBuffer(buffer);
      gl.deleteProgram(program);
    };
  }, [delay, source]);

  return (
    // Fades towards the toolbar, whose edge would cut the waves in a straight line.
    <div
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 [mask-image:linear-gradient(to_bottom,transparent,black_9rem)]"
    >
      <canvas ref={canvas} className="size-full" />
    </div>
  );
}

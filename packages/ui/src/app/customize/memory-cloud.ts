import type { MemoryMap } from '@jian/contracts';
import {
  BufferAttribute,
  BufferGeometry,
  Color,
  LineBasicMaterial,
  LineSegments,
  type PerspectiveCamera,
  Points,
  Scene,
  ShaderMaterial,
  WebGLRenderer,
} from 'three';
import { type MemoryTheme, memoryColors } from './memory-colors';
import type { Strands } from './memory-strands';
import type { Cloud } from './memory-topics';

function wires(cloud: Cloud, paths: Strands, colors: Float32Array) {
  const geometry = new BufferGeometry();
  const { points, indices, steps } = paths;
  const shades = steps === 1 ? colors : new Float32Array(points.length);
  if (steps > 1) {
    for (let i = 0; i < cloud.links.length; i += 2) {
      const a = cloud.links[i],
        b = cloud.links[i + 1];
      for (let j = 0; j <= steps; j++) {
        const t = j / steps;
        const offset = ((i / 2) * (steps + 1) + j) * 3;
        for (let axis = 0; axis < 3; axis++) {
          shades[offset + axis] = colors[a * 3 + axis] * (1 - t) + colors[b * 3 + axis] * t;
        }
      }
    }
  }
  geometry.setIndex(new BufferAttribute(indices, 1));
  geometry.setAttribute('position', new BufferAttribute(points, 3));
  geometry.setAttribute('color', new BufferAttribute(shades, 3));
  return geometry;
}

export function cloudRenderer(
  canvas: HTMLCanvasElement,
  cloud: Cloud,
  map: MemoryMap,
  paths: Strands,
  sizes: Float32Array,
  density: number,
  theme: MemoryTheme,
) {
  const colors = new Float32Array(cloud.positions.length);
  const color = new Color();
  const colorsByKind = memoryColors(theme);
  const hues = map.nodes.map((node, i) => {
    const hue = colorsByKind[node.kind];
    color.set(hue).toArray(colors, i * 3);
    return hue;
  });
  const opacity = Math.max(
    0.026,
    density * Math.min(0.55, (1.15 * map.nodes.length) / Math.max(1, map.edges.length)),
  );
  const gl = canvas.getContext('webgl2', { antialias: true, alpha: true });
  if (!gl) return software(canvas, cloud, hues, sizes, paths, opacity);
  const renderer = new WebGLRenderer({ canvas, context: gl, alpha: true, antialias: true });
  const scene = new Scene();
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(cloud.positions, 3));
  geometry.setAttribute('tint', new BufferAttribute(colors, 3));
  geometry.setAttribute('diameter', new BufferAttribute(sizes, 1));
  const uniforms = {
    pixel: { value: 1 },
    distance: { value: 1 },
  };
  const material = new ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms,
    vertexShader: `
      attribute vec3 tint;
      attribute float diameter;
      uniform float pixel, distance;
      varying vec3 shade;

      void main(){
        vec4 eye=modelViewMatrix*vec4(position,1.);
        gl_Position=projectionMatrix*eye;

        float depth=clamp(distance/max(.001,-eye.z),.5,2.8);
        gl_PointSize=pixel*max(3.,diameter*depth)*3.5;
        shade=tint;
      }`,
    fragmentShader: `
      varying vec3 shade;

      void main(){
        float d=length(gl_PointCoord-.5)*7.;
        if(d>3.5)discard;
        float core=1.-smoothstep(.76,.95,d);

        float glow=.32*exp(-d*d*.36)*smoothstep(.94,1.27,d);
        vec3 rgb=mix(shade,vec3(1.),.6*exp(-d*d*3.));
        gl_FragColor=vec4(rgb,max(core,glow));
        #include <colorspace_fragment>
      }`,
  });
  const links = wires(cloud, paths, colors);
  const wire = new LineBasicMaterial({
    vertexColors: true,
    transparent: true,
    depthWrite: false,
    opacity,
  });
  const stars = new Points(geometry, material);
  stars.renderOrder = 1;
  scene.add(new LineSegments(links, wire), stars);
  return {
    resize(w: number, h: number, pixel: number) {
      renderer.setPixelRatio(pixel);
      renderer.setSize(w, h, false);
      uniforms.pixel.value = pixel;
    },
    draw(camera: PerspectiveCamera, distance: number) {
      uniforms.distance.value = distance;

      renderer.render(scene, camera);
    },
    dispose() {
      geometry.dispose();
      material.dispose();
      links.dispose();
      wire.dispose();
      renderer.dispose();
    },
  };
}

// Some desktop GPUs have WebGL disabled. Keep the same 3D camera and input controls.
function software(
  canvas: HTMLCanvasElement,
  cloud: Cloud,
  hues: string[],
  sizes: Float32Array,
  paths: Strands,
  opacity: number,
) {
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas unavailable');

  let width = 0,
    height = 0;
  return {
    resize(w: number, h: number, pixel: number) {
      width = w;
      height = h;
      canvas.width = w * pixel;
      canvas.height = h * pixel;
      ctx.setTransform(pixel, 0, 0, pixel, 0, 0);
    },
    draw(_camera: PerspectiveCamera, distance: number, points: Float32Array, curves: Float32Array) {
      ctx.clearRect(0, 0, width, height);
      ctx.globalAlpha = opacity;
      for (let i = 0; i < cloud.links.length; i += 2) {
        ctx.strokeStyle = hues[cloud.links[i]];
        ctx.beginPath();
        for (let j = 0; j < paths.steps; j++) {
          const k = i * paths.steps + j * 2;
          const a = paths.indices[k] * 3,
            b = paths.indices[k + 1] * 3;
          if (curves[a + 2] <= 0 || curves[b + 2] <= 0) continue;
          ctx.moveTo(curves[a], curves[a + 1]);
          ctx.lineTo(curves[b], curves[b + 1]);
        }
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
      for (let i = 0; i < hues.length; i++) {
        const depth = points[i * 3 + 2];
        if (depth <= 0) continue;
        const r = Math.max(2, sizes[i] * 0.45 * Math.min(2.8, distance / depth));
        ctx.fillStyle = hues[i];
        ctx.beginPath();
        ctx.arc(points[i * 3], points[i * 3 + 1], r, 0, Math.PI * 2);
        ctx.fill();
      }
    },
    dispose() {
      ctx.clearRect(0, 0, width, height);
    },
  };
}

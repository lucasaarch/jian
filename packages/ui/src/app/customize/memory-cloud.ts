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
  Vector3,
  WebGLRenderer,
} from 'three';
import { memoryColors } from './memory-colors';
import type { Cloud } from './memory-topics';

function strands(cloud: Cloud, colors: Float32Array) {
  const { positions, centers, groups, links } = cloud;
  const geometry = new BufferGeometry();
  // Keep large maps linear in GPU memory by sharing endpoint vertices.
  if (links.length > 80000) {
    geometry.setAttribute('position', new BufferAttribute(positions, 3));
    geometry.setAttribute('color', new BufferAttribute(colors, 3));
    geometry.setIndex(new BufferAttribute(links, 1));
    return geometry;
  }
  let count = 0;
  for (let i = 0; i < links.length; i += 2)
    count += groups[links[i] ?? 0] === groups[links[i + 1] ?? 0] ? 2 : 18;
  const coordinates = new Float32Array(count * 3);
  const shades = new Float32Array(count * 3);
  const indices = new Uint32Array((count - links.length / 2) * 2);
  let vertex = 0,
    offset = 0;
  for (let i = 0; i < links.length; i += 2) {
    const a = links[i] ?? 0,
      b = links[i + 1] ?? 0;
    const source = groups[a] ?? 0,
      target = groups[b] ?? 0;
    const steps = source === target ? 1 : 17;
    for (let j = 0; j <= steps; j++) {
      const t = j / steps;
      // Cross-cluster edges converge into a narrow bundle halfway across.
      const pull = Math.sin(t * Math.PI) ** 2 * 0.94;
      for (let axis = 0; axis < 3; axis++) {
        const left = a * 3 + axis,
          right = b * 3 + axis;
        const straight = (positions[left] ?? 0) * (1 - t) + (positions[right] ?? 0) * t;
        const spine =
          (centers[source * 3 + axis] ?? 0) * (1 - t) + (centers[target * 3 + axis] ?? 0) * t;
        coordinates[vertex * 3 + axis] = straight * (1 - pull) + spine * pull;
        shades[vertex * 3 + axis] = (colors[left] ?? 0) * (1 - t) + (colors[right] ?? 0) * t;
      }
      if (j) {
        indices[offset++] = vertex - 1;
        indices[offset++] = vertex;
      }
      vertex++;
    }
  }
  geometry.setIndex(new BufferAttribute(indices, 1));
  geometry.setAttribute('position', new BufferAttribute(coordinates, 3));
  geometry.setAttribute('color', new BufferAttribute(shades, 3));
  return geometry;
}

export function cloudRenderer(canvas: HTMLCanvasElement, cloud: Cloud, map: MemoryMap) {
  const colors = new Float32Array(cloud.positions.length);
  const sizes = new Float32Array(map.nodes.length);
  const small = map.nodes.length <= 12;
  const color = new Color();
  const hues = map.nodes.map((node, i) => {
    const hue = memoryColors[node.kind];
    color.set(hue).toArray(colors, i * 3);
    sizes[i] = small
      ? 14 + node.importance * 6
      : 2.4 + node.importance * 2.6 + Math.min(7, Math.sqrt(cloud.degree[i] ?? 0) * 0.86);
    return hue;
  });
  const gl = canvas.getContext('webgl2', { antialias: true, alpha: true });
  if (!gl) return software(canvas, cloud, hues, sizes);
  const renderer = new WebGLRenderer({ canvas, context: gl, alpha: true, antialias: true });
  const scene = new Scene();
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(cloud.positions, 3));
  geometry.setAttribute('tint', new BufferAttribute(colors, 3));
  geometry.setAttribute('diameter', new BufferAttribute(sizes, 1));
  const uniforms = {
    pixel: { value: 1 },
    distance: { value: 1 },
    selected: { value: -1 },
    hovered: { value: -1 },
  };
  const material = new ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms,
    vertexShader: `
      attribute vec3 tint;
      attribute float diameter;
      uniform float pixel, distance, selected, hovered;
      varying vec3 shade;
      varying float lit;
      void main(){
        vec4 eye=modelViewMatrix*vec4(position,1.);
        gl_Position=projectionMatrix*eye;
        lit=(float(gl_VertexID)==selected || float(gl_VertexID)==hovered)?1.:0.;
        float depth=clamp(distance/max(.001,-eye.z),.5,2.8);
        gl_PointSize=pixel*max(3.,diameter*depth+lit*6.)*3.5;
        shade=tint;
      }`,
    fragmentShader: `
      varying vec3 shade;
      varying float lit;
      void main(){
        float d=length(gl_PointCoord-.5)*7.;
        if(d>3.5)discard;
        float core=1.-smoothstep(.76,.95,d);
        float ring=lit*(1.-smoothstep(.035,.11,abs(d-1.46)));
        float glow=.32*exp(-d*d*.36)*smoothstep(.94,1.27,d);
        vec3 rgb=mix(shade,vec3(1.),.6*exp(-d*d*3.));
        gl_FragColor=vec4(rgb,max(core,max(ring,glow)));
        #include <colorspace_fragment>
      }`,
  });
  const links = strands(cloud, colors);
  const wire = new LineBasicMaterial({
    vertexColors: true,
    transparent: true,
    depthWrite: false,
    opacity: small
      ? 0.66
      : Math.max(0.045, Math.min(0.38, (1.2 * map.nodes.length) / Math.max(map.edges.length, 1))),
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
    draw(camera: PerspectiveCamera, distance: number, selected: number, hovered: number) {
      uniforms.distance.value = distance;
      uniforms.selected.value = selected;
      uniforms.hovered.value = hovered;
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
function software(canvas: HTMLCanvasElement, cloud: Cloud, hues: string[], sizes: Float32Array) {
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas unavailable');
  const points = hues.map(() => new Vector3());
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
    draw(camera: PerspectiveCamera, distance: number, selected: number, hovered: number) {
      ctx.clearRect(0, 0, width, height);
      for (const [i, p] of points.entries()) {
        p.fromArray(cloud.positions, i * 3).project(camera);
        p.x = ((1 + p.x) * width) / 2;
        p.y = ((1 - p.y) * height) / 2;
      }
      ctx.globalAlpha = 0.32;
      for (let j = 0; j < cloud.links.length; j += 2) {
        const a = cloud.links[j] ?? 0,
          b = cloud.links[j + 1] ?? 0;
        const start = points[a],
          end = points[b];
        if (!start || !end || Math.abs(start.z) > 1 || Math.abs(end.z) > 1) continue;
        ctx.strokeStyle = hues[a] ?? 'white';
        ctx.beginPath();
        ctx.moveTo(start.x, start.y);
        ctx.lineTo(end.x, end.y);
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
      const v = new Vector3();
      for (const [i, p] of points.entries()) {
        if (Math.abs(p.z) > 1) continue;
        const depth = -v.fromArray(cloud.positions, i * 3).applyMatrix4(camera.matrixWorldInverse)
          .z;
        const r = Math.max(3, (sizes[i] ?? 8) * 0.5 * Math.min(2.8, distance / depth));
        ctx.fillStyle = hues[i] ?? 'white';
        ctx.beginPath();
        ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
        ctx.fill();
        if (i === selected || i === hovered) {
          ctx.strokeStyle = ctx.fillStyle;
          ctx.beginPath();
          ctx.arc(p.x, p.y, r + 5, 0, Math.PI * 2);
          ctx.stroke();
        }
      }
    },
    dispose() {
      ctx.clearRect(0, 0, width, height);
    },
  };
}

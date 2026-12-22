import type { MemoryMap } from '@jian/contracts';
import { Box3, MOUSE, PerspectiveCamera, Vector3 } from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { cloudRenderer } from './memory-cloud';
import type { Cloud } from './memory-topics';

export type MemoryHover = { node: MemoryMap['nodes'][number]; x: number; y: number };

export function explore(
  canvas: HTMLCanvasElement,
  preview: (hover: MemoryHover | null) => void,
  cloud: Cloud,
  map: MemoryMap,
  select: (key: string) => void,
) {
  const renderer = cloudRenderer(canvas, cloud, map);
  const camera = new PerspectiveCamera(46, 1, 0.002, 10000);
  const orbit = new OrbitControls(camera, canvas);
  orbit.mouseButtons.MIDDLE = MOUSE.PAN;
  orbit.rotateSpeed = 0.48;
  orbit.zoomToCursor = false;
  orbit.screenSpacePanning = true;
  orbit.minDistance = 0.025;
  orbit.zoomSpeed = 1.25;
  const { positions } = cloud;
  const point = new Vector3();
  const bounds = new Box3().setFromArray(positions);
  const center = bounds.getCenter(new Vector3());
  const pivot = new Vector3();
  const shift = new Vector3();
  let interacting = false;
  const projected = new Float32Array(positions.length);
  let w = 0,
    h = 0,
    home = 1,
    selected = -1,
    hover = -1,
    frame = 0;
  let target: Vector3 | undefined;
  let destination: Vector3 | undefined;
  let last = 0;
  let dirty = true;
  const project = () => {
    camera.updateMatrixWorld();
    for (let i = 0; i < positions.length; i += 3) {
      point.fromArray(positions, i).applyMatrix4(camera.matrixWorldInverse);
      const depth = -point.z;
      point.applyMatrix4(camera.projectionMatrix);
      projected[i] = (1 + point.x) * w * 0.5;
      projected[i + 1] = (1 - point.y) * h * 0.5;
      projected[i + 2] = depth;
    }
  };
  const pick = (x: number, y: number) => {
    let closest = -1,
      min = Infinity;
    for (let i = 0; i < projected.length; i += 3) {
      const depth = projected[i + 2] ?? 0;
      if (depth < camera.near) continue;
      const d = ((projected[i] ?? 0) - x) ** 2 + ((projected[i + 1] ?? 0) - y) ** 2;
      const radius = Math.max(13, Math.min(34, ((map.nodes.length < 13 ? 11 : 6) * home) / depth));
      if (d <= radius ** 2 && d < min) {
        closest = i / 3;
        min = d;
      }
    }
    return closest;
  };
  function paint(time: number) {
    frame = 0;
    if (target && destination) {
      const t = window.matchMedia('(prefers-reduced-motion: reduce)').matches
        ? 1
        : 1 - Math.exp(-Math.max(1, time - last) / 76);
      orbit.target.lerp(target, t);
      camera.position.lerp(destination, t);
      last = time;
      if (
        camera.position.distanceToSquared(destination) + orbit.target.distanceToSquared(target) <
        0.000001
      ) {
        orbit.target.copy(target);
        camera.position.copy(destination);
        target = destination = undefined;
      }
      orbit.update();
      dirty = true;
      if (target) schedule();
    }
    if (dirty) {
      project();
      dirty = false;
    }
    renderer.draw(camera, home, selected, hover);
  }
  function schedule() {
    if (!frame) frame = requestAnimationFrame(paint);
  }
  function changed() {
    dirty = true;
    schedule();
  }
  // A pan shifts the projection in pixels. Keep the orbit centered on the same
  // point in the cloud even when that point is no longer at the screen center.
  function navigate() {
    if (interacting && !orbit.target.equals(pivot)) {
      shift.subVectors(orbit.target, pivot);
      camera.position.sub(shift);
      orbit.target.copy(pivot);
      const pixels = h / (2 * orbit.getDistance() * Math.tan((camera.fov * Math.PI) / 360));
      const x = shift.dot(point.setFromMatrixColumn(camera.matrix, 0)) * pixels;
      const y = shift.dot(point.setFromMatrixColumn(camera.matrix, 1)) * pixels;
      camera.setViewOffset(
        w,
        h,
        (camera.view?.offsetX ?? 0) + x,
        (camera.view?.offsetY ?? 0) - y,
        w,
        h,
      );
    }
    changed();
  }
  function end() {
    interacting = false;
  }
  function start() {
    stop();
    leave();
    pivot.copy(orbit.target);
    interacting = true;
  }
  function clearPan() {
    camera.setViewOffset(w, h, 0, 0, w, h);
  }
  function stop() {
    target = destination = undefined;
  }
  function fly(to: Vector3, delta: Vector3) {
    leave();
    target = to.clone();
    destination = to.clone().add(delta);
    last = performance.now();
    schedule();
  }
  function resetView() {
    clearPan();
    fly(center, new Vector3(0, 0, home));
  }
  function zoom(factor: number) {
    const dir = camera.position.clone().sub(orbit.target);
    fly(
      orbit.target,
      dir.setLength(
        Math.min(orbit.maxDistance, Math.max(orbit.minDistance, dir.length() * factor)),
      ),
    );
  }
  function focus(key: string) {
    leave();
    const was = selected;
    selected = map.nodes.findIndex((n) => n.key === key);
    if (selected >= 0 && map.nodes.length > 4) {
      clearPan();
      const dir = camera.position.clone().sub(orbit.target);
      const distance = Math.min(dir.length(), Math.max(1.3, Math.min(home * 0.6, 4)));
      fly(point.fromArray(positions, selected * 3), dir.setLength(distance));
    } else if (was >= 0) resetView();
    schedule();
  }
  function resize() {
    if (w === canvas.clientWidth && h === canvas.clientHeight) return;
    leave();
    const direction = camera.position.clone().sub(orbit.target).normalize();
    if (!direction.lengthSq()) direction.z = 1;
    w = canvas.clientWidth;
    h = canvas.clientHeight;
    if (!w || !h) return;
    renderer.resize(w, h, Math.min(2, window.devicePixelRatio || 1));
    clearPan();
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    const slope = Math.tan((camera.fov * Math.PI) / 360);
    home = 2.6;
    for (let i = 0; i < positions.length; i += 3) {
      point.fromArray(positions, i).sub(center);
      home = Math.max(
        home,
        point.z + (Math.max(Math.abs(point.x) / camera.aspect, Math.abs(point.y)) * 1.3) / slope,
      );
    }
    orbit.maxDistance = home * 5;
    camera.far = Math.max(1000, home * 10);
    camera.updateProjectionMatrix();
    stop();
    camera.position.copy(center).addScaledVector(direction, home);
    orbit.target.copy(center);
    orbit.update();
    if (selected >= 0) focus(map.nodes[selected]?.key ?? '');
    changed();
  }
  let press: { x: number; y: number; id: number } | undefined;
  const down = (e: PointerEvent) => {
    if (e.button === 1) e.preventDefault();
    press =
      e.isPrimary && e.button === 0 ? { x: e.clientX, y: e.clientY, id: e.pointerId } : undefined;
    leave();
  };
  let timer: number | undefined;
  function leave() {
    if (hover < 0) return;
    window.clearTimeout(timer);
    preview(null);
    hover = -1;
    canvas.style.cursor = '';
    schedule();
  }
  const move = (e: PointerEvent) => {
    if (press && Math.hypot(e.clientX - press.x, e.clientY - press.y) > 4) press = undefined;
    if (e.buttons || e.pointerType === 'touch' || interacting || target || dirty) return;
    const next = pick(e.offsetX, e.offsetY);
    if (hover === next) return;
    leave();
    const node = map.nodes[next];
    if (!node) return;
    hover = next;
    canvas.style.cursor = 'pointer';
    schedule();
    timer = window.setTimeout(() => {
      preview({ node, x: projected[next * 3] ?? 0, y: projected[next * 3 + 1] ?? 0 });
    }, 1500);
  };
  const up = (e: PointerEvent) => {
    if (press?.id === e.pointerId && Math.hypot(e.clientX - press.x, e.clientY - press.y) < 5) {
      const hit = pick(e.offsetX, e.offsetY);
      if (hit >= 0) select(map.nodes[hit]?.key ?? '');
    }
    press = undefined;
  };
  const observer = new ResizeObserver(resize);
  resize();
  observer.observe(canvas);
  orbit.addEventListener('change', navigate);
  orbit.addEventListener('start', start);
  orbit.addEventListener('end', end);
  canvas.addEventListener('pointerdown', down);
  canvas.addEventListener('pointermove', move);
  canvas.addEventListener('pointerup', up);
  canvas.addEventListener('pointerleave', leave);
  canvas.addEventListener('pointercancel', leave);
  return {
    fit: resetView,
    zoom,
    focus,
    dispose() {
      observer.disconnect();
      cancelAnimationFrame(frame);
      canvas.removeEventListener('pointerdown', down);
      canvas.removeEventListener('pointermove', move);
      canvas.removeEventListener('pointerup', up);
      canvas.removeEventListener('pointerleave', leave);
      canvas.removeEventListener('pointercancel', leave);
      window.clearTimeout(timer);
      canvas.style.cursor = '';
      orbit.dispose();
      renderer.dispose();
    },
  };
}

import type { MemoryMap } from '@jian/contracts';
import { Box3, MOUSE, PerspectiveCamera, Vector3 } from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { cloudRenderer } from './memory-cloud';
import type { MemoryTheme } from './memory-colors';
import { memoryHover } from './memory-hover';
import { lighting } from './memory-light';
import { pickStrand, strands } from './memory-strands';
import type { Cloud } from './memory-topics';

export type MemoryHover = { node: MemoryMap['nodes'][number]; x: number; y: number };

export function explore(
  canvas: HTMLCanvasElement,
  overlay: HTMLCanvasElement,
  viewport: HTMLDivElement,
  preview: (hover: MemoryHover | null) => void,
  cloud: Cloud,
  map: MemoryMap,
  select: (key: string) => void,
  theme: MemoryTheme = 'dark',
) {
  const paths = strands(cloud);
  // Reduce screen coverage smoothly as the map fills up, then recover detail on zoom.
  const density = Math.max(0.28, Math.min(1, Math.sqrt(260 / map.nodes.length)));
  const sizes = Float32Array.from(
    map.nodes,
    (n, i) =>
      density *
      (3 +
        9 / Math.sqrt(1 + map.nodes.length / 45) +
        n.importance * 4 +
        Math.min(7, Math.sqrt(cloud.degree[i]) * 1.4)),
  );
  const renderer = cloudRenderer(canvas, cloud, map, paths, sizes, density, theme);
  const lights = lighting(canvas, overlay, map, cloud.links, paths, sizes, theme);
  const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const camera = new PerspectiveCamera(46, 1, 0.002, 10000);
  const orbit = new OrbitControls(camera, canvas);
  orbit.mouseButtons.MIDDLE = MOUSE.PAN;
  orbit.rotateSpeed = 0.48;
  orbit.zoomToCursor = true;
  orbit.screenSpacePanning = true;
  orbit.minDistance = 0.025;
  orbit.zoomSpeed = 1.25;
  const { positions } = cloud;
  const point = new Vector3();
  const bounds = new Box3().setFromArray(positions);
  const center = bounds.getCenter(new Vector3());
  const pivot = new Vector3();
  const shift = new Vector3();
  const anchor = new Vector3();
  const localPivot = new Vector3();
  function rememberPivot() {
    pivot.copy(orbit.target);
    orbitDistance = orbit.getDistance();
    localPivot.subVectors(pivot, anchor).applyQuaternion(camera.quaternion.clone().invert());
  }
  let interacting = false;
  let orbitDistance = 0;
  const projected = new Float32Array(positions.length);
  const curves = paths.steps === 1 ? projected : new Float32Array(paths.points.length);
  let line = -1;
  let pinned = -1;
  let w = 0,
    h = 0,
    home = 1,
    selected = -1,
    hover = -1,
    frame = 0;
  let target: Vector3 | undefined;
  let destination: Vector3 | undefined;
  let last = 0;
  let panX = 0,
    panY = 0;
  let overview: { pivot: Vector3; distance: number; x: number; y: number } | undefined;
  const offset = () => ({ x: camera.view?.offsetX ?? 0, y: camera.view?.offsetY ?? 0 });
  let dirty = true;
  const project = (positions: Float32Array, projected: Float32Array) => {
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
      const t = motion.matches ? 1 : 1 - Math.exp(-Math.max(1, time - last) / 76);
      const { x, y } = offset();
      camera.setViewOffset(w, h, x + (panX - x) * t, y + (panY - y) * t, w, h);
      orbit.target.lerp(target, t);
      camera.position.lerp(destination, t);
      last = time;
      if (
        camera.position.distanceToSquared(destination) + orbit.target.distanceToSquared(target) <
          0.000001 &&
        Math.abs(panX - x) + Math.abs(panY - y) < 0.1
      ) {
        camera.setViewOffset(w, h, panX, panY, w, h);
        orbit.target.copy(target);
        camera.position.copy(destination);
        target = destination = undefined;
      }
      orbit.update();
      dirty = true;
      if (target) schedule();
    }
    if (dirty) {
      camera.updateMatrixWorld();
      project(positions, projected);
      if (paths.steps !== 1) project(paths.points, curves);
      renderer.draw(camera, home, projected, curves);
      dirty = false;
    }
    if (
      lights.draw(
        time,
        motion.matches,
        selected,
        hover,
        hover < 0 && line < 0 ? pinned : line,
        home,
        projected,
        curves,
      )
    )
      schedule();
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
    // Cursor zoom moves both camera and target along the pointer ray. Treating
    // that shift as a pan would undo the anchor for nodes outside the pivot plane.
    if (interacting && Math.abs(orbit.getDistance() - orbitDistance) > 1e-8) {
      rememberPivot();
    } else if (interacting && orbit.target.distanceToSquared(pivot) > 1e-16) {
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
    } else if (interacting) {
      // Wheel zoom can move the optical target off the anchor. Rotate that
      // offset with the camera so the anchor stays at the same screen pixel.
      shift.copy(localPivot).applyQuaternion(camera.quaternion).add(anchor).sub(pivot);
      camera.position.add(shift);
      orbit.target.add(shift);
      pivot.copy(orbit.target);
    }
    changed();
  }
  function end() {
    interacting = false;
  }
  function start() {
    stop();
    leave();
    if (selected >= 0) anchor.fromArray(positions, selected * 3);
    else anchor.copy(center);
    rememberPivot();
    interacting = true;
  }
  function clearPan() {
    camera.setViewOffset(w, h, 0, 0, w, h);
  }
  function stop() {
    target = destination = undefined;
  }
  function fly(to: Vector3, delta: Vector3, pan = offset()) {
    panX = pan.x;
    panY = pan.y;
    leave();
    target = to.clone();
    destination = to.clone().add(delta);
    last = performance.now();
    schedule();
  }
  function resetView() {
    pinned = -1;
    const width = Math.max(1, viewport.clientWidth),
      height = Math.max(1, viewport.clientHeight);
    const scale = Math.max(w / width, h / height);
    fly(center, new Vector3(0, 0, home * scale), { x: (w - width) / 2, y: (h - height) / 2 });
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
  let closeUp: { index: number; distance: number } | undefined;
  function focus(key: string) {
    leave();
    pinned = -1;
    // Move the optical center without changing the canvas size or the orbit.
    // Keep the pre-selection view across hops between connected memories.
    const dir = camera.position.clone().sub(orbit.target);
    if (key && !overview)
      overview = { pivot: orbit.target.clone(), distance: dir.length(), ...offset() };
    selected = map.nodes.findIndex((n) => n.key === key);
    const width = Math.max(1, viewport.clientWidth),
      height = Math.max(1, viewport.clientHeight);
    const frameOffset = { x: (w - width) / 2, y: (h - height) / 2 };
    if (selected < 0) closeUp = undefined;
    if (selected >= 0) {
      // Fit the direct neighbors in camera space, including after the side panel
      // changes the aspect ratio. Keep the selected node as the orbit pivot.
      const origin = new Vector3().fromArray(positions, selected * 3);
      if (closeUp?.index === selected) {
        fly(origin, dir.setLength(closeUp.distance), frameOffset);
        return;
      }
      closeUp = undefined;
      const inverse = camera.quaternion.clone().invert();
      const slope = Math.tan((camera.fov * Math.PI) / 360);
      let distance = Math.max(2.1, Math.min(home * 0.66, 4));
      for (let i = 0; i < cloud.links.length; i += 2) {
        const a = cloud.links[i],
          b = cloud.links[i + 1];
        if (a !== selected && b !== selected) continue;
        point
          .fromArray(positions, 3 * (a === selected ? b : a))
          .sub(origin)
          .applyQuaternion(inverse);
        const extent = Math.max((Math.abs(point.x) * h) / width, (Math.abs(point.y) * h) / height);
        distance = Math.max(distance, point.z + (1.22 * extent) / slope);
      }
      fly(origin, dir.setLength(distance), frameOffset);
    } else if (key) {
      fly(orbit.target, dir, frameOffset);
    } else if (overview) {
      fly(overview.pivot, dir.setLength(overview.distance), overview);
      overview = undefined;
    }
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
    const pixel = Math.min(2, window.devicePixelRatio || 1);
    renderer.resize(w, h, pixel);
    lights.resize(w, h, pixel);
    clearPan();
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    const slope = Math.tan((camera.fov * Math.PI) / 360);
    home = 3.6;
    for (let i = 0; i < positions.length; i += 3) {
      point.fromArray(positions, i).sub(center);
      home = Math.max(
        home,
        point.z + (Math.max(Math.abs(point.x) / camera.aspect, Math.abs(point.y)) * 1.5) / slope,
      );
    }
    orbit.maxDistance = home * 5;
    camera.far = Math.max(1000, home * 10);
    camera.updateProjectionMatrix();
    stop();
    camera.position.copy(center).addScaledVector(direction, home);
    orbit.target.copy(center);
    orbit.update();
    overview = undefined;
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
  const intent = memoryHover(
    (node, edge) => {
      hover = node;
      line = edge;
      schedule();
    },
    (index) => {
      const node = map.nodes[index];
      preview(node ? { node, x: projected[index * 3], y: projected[index * 3 + 1] } : null);
    },
  );
  function leave() {
    intent.leave();
    canvas.style.cursor = '';
  }
  const move = (e: PointerEvent) => {
    if (press && Math.hypot(e.clientX - press.x, e.clientY - press.y) > 4) press = undefined;
    if (e.buttons || e.pointerType === 'touch' || interacting || target || dirty) return;
    const next = pick(e.offsetX, e.offsetY);
    const edge = next < 0 ? pickStrand(paths, curves, e.offsetX, e.offsetY) : -1;
    canvas.style.cursor = next >= 0 || (edge >= 0 && selected < 0) ? 'pointer' : '';
    intent.move(next, edge);
  };
  let clicked = false;
  let firstHit = -1;
  let firstDepth = 0;
  const up = (e: PointerEvent) => {
    clicked = press?.id === e.pointerId && Math.hypot(e.clientX - press.x, e.clientY - press.y) < 5;
    press = undefined;
  };
  const click = (e: MouseEvent) => {
    if (!clicked) return;
    clicked = false;
    // The first click starts a camera flight. The same pixel can already
    // contain a different node by the time the browser reports click two.
    if (e.detail === 2 && firstHit >= 0) {
      const distance = Math.max(orbit.minDistance, Math.min(firstDepth * 0.48, home * 0.28, 1.5));
      closeUp = { index: firstHit, distance };
      if (selected === firstHit) focus(map.nodes[firstHit].key);
      firstHit = -1;
      return;
    }
    firstHit = pick(e.offsetX, e.offsetY);
    if (firstHit >= 0) {
      pinned = -1;
      firstDepth = projected[firstHit * 3 + 2];
      select(map.nodes[firstHit].key);
    } else if (selected < 0) {
      const edge = pickStrand(paths, curves, e.offsetX, e.offsetY);
      pinned = edge === pinned ? -1 : edge;
      schedule();
    }
  };
  const clearLinkSelection = (event: KeyboardEvent) => {
    if (event.key === 'Escape' && pinned >= 0) {
      pinned = -1;
      leave();
      schedule();
    }
  };
  window.addEventListener('keydown', clearLinkSelection);
  const observer = new ResizeObserver(resize);
  resize();
  observer.observe(canvas);
  orbit.addEventListener('change', navigate);
  orbit.addEventListener('start', start);
  orbit.addEventListener('end', end);
  canvas.addEventListener('pointerdown', down);
  canvas.addEventListener('pointermove', move);
  canvas.addEventListener('pointerup', up);
  canvas.addEventListener('click', click);
  canvas.addEventListener('pointerleave', leave);
  canvas.addEventListener('pointercancel', leave);
  return {
    fit: resetView,
    zoom,
    focus,
    dispose() {
      window.removeEventListener('keydown', clearLinkSelection);
      observer.disconnect();
      cancelAnimationFrame(frame);
      canvas.removeEventListener('pointerdown', down);
      canvas.removeEventListener('pointermove', move);
      canvas.removeEventListener('pointerup', up);
      canvas.removeEventListener('click', click);
      canvas.removeEventListener('pointerleave', leave);
      canvas.removeEventListener('pointercancel', leave);
      intent.dispose();
      canvas.style.cursor = '';
      orbit.dispose();
      lights.dispose();
      renderer.dispose();
    },
  };
}

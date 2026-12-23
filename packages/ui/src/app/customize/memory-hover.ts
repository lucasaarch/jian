// Crossing a dense cluster should not start a pulse for every line along the way.
// Hold the current light across short gaps, but never indefinitely during a sweep.
const NODE_DELAY = 180;
const EDGE_DELAY = 250;
const RELEASE_DELAY = 270;

export function memoryHover(
  light: (node: number, edge: number) => void,
  preview: (node: number) => void,
) {
  let candidate = -1;
  let strand = -1;
  let active = -1;
  let link = -1;
  let dwell: number | undefined;
  let release: number | undefined;
  let tooltip: number | undefined;

  function show(node: number, edge: number) {
    window.clearTimeout(release);
    release = undefined;
    if (active === node && link === edge) return;
    active = node;
    link = edge;
    light(node, edge);
  }

  function cancel() {
    window.clearTimeout(dwell);
    window.clearTimeout(tooltip);
    window.clearTimeout(release);
    release = undefined;
    candidate = strand = -1;
  }

  return {
    move(node: number, edge: number) {
      if (candidate === node && strand === edge) return;
      window.clearTimeout(dwell);
      window.clearTimeout(tooltip);
      if (candidate >= 0) preview(-1);
      candidate = node;
      strand = edge;
      // The preview's 1.5 seconds start on entry, independent of the light.
      if (node >= 0) tooltip = window.setTimeout(() => preview(node), 1500);
      if (active === node && link === edge && (node >= 0 || edge >= 0)) {
        show(node, edge);
        return;
      }
      if ((active >= 0 || link >= 0) && release === undefined) {
        release = window.setTimeout(() => show(-1, -1), RELEASE_DELAY);
      }
      if (node >= 0 || edge >= 0) {
        dwell = window.setTimeout(() => show(node, edge), node >= 0 ? NODE_DELAY : EDGE_DELAY);
      }
    },
    leave() {
      cancel();
      preview(-1);
      show(-1, -1);
    },
    dispose: cancel,
  };
}

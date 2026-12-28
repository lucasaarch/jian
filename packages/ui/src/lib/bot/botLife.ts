import { MathUtils } from 'three';
import { BotModel, type Pose, restPose } from './BotModel';
import { botStage, STAGE_SCALE } from './botStage';
import type { Bot } from './descriptor';

/** How near the pointer must come to be looked at: this far from the bot, in pixels, plus its size. */
const SIGHT_PX = 220;
/** Below this size the finer motion does not show, and every other frame is enough. */
const SMALL_PX = 56;
type Tick = (now: number, dt: number) => void;
const ticks = new Set<Tick>();
const pointer = { x: 0, y: 0, here: false };
let frame = 0;
let last = 0;

const onMove = (event: PointerEvent) => {
  pointer.x = event.clientX;
  pointer.y = event.clientY;
  pointer.here = true;
};
const onLeave = () => {
  pointer.here = false;
};

function run(now: number) {
  // A tab that was away comes back with one long frame, which would throw the springs.
  const dt = Math.min((now - last) / 1000, 1 / 30);
  last = now;
  for (const tick of ticks) tick(now / 1000, dt);
  frame = requestAnimationFrame(run);
}

/** Every bot on screen shares one frame loop and one pointer. */
function join(tick: Tick): () => void {
  if (ticks.size === 0) {
    window.addEventListener('pointermove', onMove, { passive: true });
    document.documentElement.addEventListener('pointerleave', onLeave);
    last = performance.now();
    frame = requestAnimationFrame(run);
  }
  ticks.add(tick);
  return () => {
    ticks.delete(tick);
    if (ticks.size > 0) return;
    cancelAnimationFrame(frame);
    window.removeEventListener('pointermove', onMove);
    document.documentElement.removeEventListener('pointerleave', onLeave);
  };
}

const { clamp, smoothstep } = MathUtils;
const between = (low: number, high: number) => low + Math.random() * (high - low);

class Spring {
  velocity = 0;
  constructor(public value = 0) {}
  step(target: number, stiffness: number, damping: number, dt: number) {
    this.velocity += ((target - this.value) * stiffness - this.velocity * damping) * dt;
    this.value += this.velocity * dt;
  }
}

/** What a bot is about. `idle` is its own life; the others are what its agent is doing. */
export type Mood = 'idle' | 'thinking' | 'reading' | 'talking' | 'down';

export interface BotHandle {
  feel: (mood: Mood) => void;
  dress: (bot: Bot) => void;
  stop: () => void;
}

/** Leaves only the 2D portrait in an idle row after the shared stage has drawn it. */
export function portray(
  canvas: HTMLCanvasElement,
  bot: Bot,
  onError: (error: unknown) => void,
  tilted = false,
): BotHandle {
  let dressed = bot;
  let width = 0;
  const draw = () => {
    const pixels = canvas.offsetWidth;
    if (pixels === 0) return;
    const model = new BotModel(dressed);
    try {
      model.pose(restPose);
      if (tilted) model.head.rotateZ(0.37).rotateX(-0.14).rotateY(0.37);
      botStage().draw(model, canvas, pixels);
      width = pixels;
    } finally {
      model.dispose();
    }
  };

  draw();
  // The sidebar can start hidden. Draw once its canvas has a size, or when that size changes.
  let frame: number | undefined;
  const observer = new ResizeObserver(() => {
    if (frame !== undefined || canvas.offsetWidth === width) return;
    frame = requestAnimationFrame(() => {
      frame = undefined;
      try {
        draw();
      } catch (error) {
        observer.disconnect();
        onError(error);
      }
    });
  });
  observer.observe(canvas);

  return {
    dress: (next) => {
      if (next === dressed) return;
      dressed = next;
      width = 0;
      draw();
    },
    feel: () => {},
    stop: () => {
      observer.disconnect();
      if (frame !== undefined) cancelAnimationFrame(frame);
    },
  };
}

/** Live bots breathe, blink and follow nearby pointers without capturing input. */
export function enliven(canvas: HTMLCanvasElement, bot: Bot, calm: boolean): BotHandle {
  const model = new BotModel(bot);
  let shape = bot.shape;
  let melting = 0;
  const phase = between(0, 20);
  const roll = new Spring();
  const squash = new Spring(1);
  const gazeX = new Spring();
  const gazeY = new Spring();
  const talk = new Spring();
  const speech = new Spring();
  let sound = { open: 0, until: 0 };
  let wander = { x: 0, y: 0, until: 0 };
  let blinkAt = 0;
  let blinks = 1;
  let spin = 0;
  let skipped = false;
  let mood: Mood = 'idle';

  const tick: Tick = (now, dt) => {
    const box = canvas.getBoundingClientRect();
    if (!box.width || box.bottom < 0 || box.top > window.innerHeight) return;
    const size = box.width / STAGE_SCALE;
    const small = size < SMALL_PX;

    // Gaze: the pointer when it is near, or somewhere of its own.
    const dx = pointer.x - (box.left + box.width / 2);
    const dy = pointer.y - (box.top + box.height / 2);
    const away = Math.hypot(dx, dy);
    const range = SIGHT_PX + size;
    const sees = pointer.here ? 1 - smoothstep(away, range * 0.8, range) : 0;
    if (now > wander.until) {
      const rest = calm || Math.random() < 0.4;
      wander = {
        x: rest ? 0 : between(-0.75, 0.75),
        y: rest ? 0 : between(-0.5, 0.4),
        until: now + between(1.1, 3.4),
      };
    }
    const reach = Math.max(away, size * 0.7);
    // Thinking, it looks up and about, and only half minds the pointer. Down, it looks at its feet.
    const mind =
      mood === 'reading'
        ? { x: calm ? 0 : Math.sin(now * 3.8) * 0.72, y: 0.32, share: 0 }
        : mood === 'thinking'
          ? { x: calm ? 0.35 : Math.sin(now * 1.5) * 0.55, y: -0.62, share: sees * 0.3 }
          : mood === 'down'
            ? { x: wander.x * 0.4, y: 0.6, share: sees * 0.5 }
            : mood === 'talking'
              ? // To whoever reads, with a nod to it.
                { x: wander.x * 0.45, y: calm ? 0 : Math.sin(now * 3.1) * 0.16, share: sees * 0.5 }
              : { ...wander, share: sees };
    gazeX.step((dx / reach) * mind.share + mind.x * (1 - mind.share), 110, 16, dt);
    gazeY.step((dy / reach) * mind.share + mind.y * (1 - mind.share), 110, 16, dt);

    const breath = calm ? 0 : Math.sin(now * 2.1 + phase) * 0.016;
    const sway = calm ? 0 : Math.sin(now * 0.9 + phase) * 0.018;
    // As it talks, all of it does.
    speech.step(mood === 'talking' && !calm ? 1 : 0, 60, 14, dt);
    const lean = Math.sin(now * 2.3 + phase) * 0.055 * speech.value;
    const bounce = (talk.value - 0.45) * 0.07 * speech.value;
    // Follow the eyes slightly, with the spring softening changes between activities.
    const tilt = mood === 'reading' || mood === 'thinking' ? gazeX.value * 0.14 : 0;
    roll.step(calm ? 0 : lean + tilt, 90, 9, dt);
    const slump = mood === 'down' ? 0.07 : 0;
    squash.step(calm ? 1 : 1 + breath + bounce - slump, 230, 12, dt);

    if (now > blinkAt + 0.17) {
      if (blinkAt > 0 && blinks > 0) {
        blinks -= 1;
        blinkAt = now + 0.06;
      } else {
        blinks = Math.random() < 0.2 ? 1 : 0;
        blinkAt = now + between(1.6, 4.8);
      }
    }
    const shut = now > blinkAt ? Math.sin(clamp((now - blinkAt) / 0.17, 0, 1) * Math.PI) : 0;

    const busy = mood === 'thinking' ? 9 : mood === 'talking' ? 5 : 0;
    if (!calm) spin += dt * (4 + busy);

    const speaks = mood === 'talking';
    // A sound after another, each of its own shape, and now and then a breath between two words.
    if (speaks && now > sound.until) {
      sound =
        Math.random() < 0.14
          ? { open: 0.04, until: now + between(0.08, 0.16) }
          : { open: between(0.35, 1), until: now + between(0.075, 0.15) };
    }
    const open = calm ? 0.35 : sound.open;
    talk.step(speaks ? open : 0, 760, 42, dt);
    const pose: Pose = {
      gazeX: gazeX.value,
      gazeY: gazeY.value,
      roll: roll.value + sway,
      squash: clamp(squash.value, 0.62, 1.4),
      blink: calm ? 0 : shut,
      spin,
    };

    skipped = small && !skipped;
    if (skipped) return;
    if (melting > 0) {
      model.melt(calm ? 1 : 1 - Math.exp(-dt * (small ? 16 : 8)));
      melting -= dt;
    }
    const moves = !calm && !small;
    if (moves || melting > 0) model.deform(now + phase, moves ? 0.006 : 0);
    model.pose(pose);
    botStage().draw(model, canvas);
  };

  // Now, and not a frame later: it may be taking another's place.
  model.pose(restPose);
  botStage().draw(model, canvas);
  const leave = join(tick);
  return {
    dress: (next) => {
      if (next.shape !== shape) {
        shape = next.shape;
        melting = 1.2;
        if (!calm) squash.velocity -= 2.4;
      }
      model.dress(next);
    },
    feel: (next) => {
      mood = next;
    },
    stop: () => {
      leave();
      model.dispose();
    },
  };
}

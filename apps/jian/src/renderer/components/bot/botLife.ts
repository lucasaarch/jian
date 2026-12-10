import { MathUtils, Vector3 } from 'three';
import type { Bot } from '../../lib/botAvatar';
import { BotModel, type Pose, restPose } from './BotModel';
import type { Dent } from './body';
import { botStage, STAGE_SCALE } from './botStage';

/** How near the pointer must come to be looked at: this far from the bot, in pixels, plus its size. */
const SIGHT_PX = 220;
/** Below this size the finer motion does not show, and every other frame is enough. */
const SMALL_PX = 56;
/** Pokes this close together, in seconds, count as one game. */
const GAME_S = 1.1;
const HEART_S = 1.3;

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
export type Mood = 'idle' | 'thinking' | 'talking' | 'down';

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
): BotHandle {
  let dressed = bot;
  let width = 0;
  const draw = () => {
    const pixels = canvas.offsetWidth;
    if (pixels === 0) return;
    const model = new BotModel(dressed);
    try {
      model.pose(restPose);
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

/**
 * Brings a bot to life: it breathes, blinks, glances about, looks at a pointer that comes near and
 * leans into being stroked. Pressed, its skin gives way under the finger for as long as it is held;
 * let go, it springs up delighted, and a third time in a row it twirls. `calm` (reduced motion)
 * keeps only what answers the person, without the bounce.
 */
export function enliven(
  canvas: HTMLCanvasElement,
  hearts: SVGElement[],
  touch: HTMLElement | null,
  bot: Bot,
  calm: boolean,
): BotHandle {
  const model = new BotModel(bot);
  let shape = bot.shape;
  let melting = 0;
  const phase = between(0, 20);
  const roll = new Spring();
  const squash = new Spring(1);
  const hop = new Spring();
  const gazeX = new Spring();
  const gazeY = new Spring();
  const twirl = new Spring();
  const press = new Spring();
  const grin = new Spring();
  const talk = new Spring();
  const round = new Spring();
  const speech = new Spring();
  let sound = { open: 0, round: 0, until: 0 };
  const dent: Dent = { at: new Vector3(0, 0, 1), depth: 0, ripple: 0, age: 10 };
  let turns = 0;
  let held = false;
  let wander = { x: 0, y: 0, until: 0 };
  let blinkAt = 0;
  let blinks = 1;
  let love = 0;
  let strokedAt = -10;
  let strokeX = 0;
  let releasedAt = -10;
  let pokes = 0;
  let heartAt = 0;
  let spin = 0;
  let skipped = false;
  let floating: { x: number; y: number; drift: number; born: number }[] = [];
  let time = 0;
  let mood: Mood = 'idle';

  const launch = (count: number) => {
    for (let i = 0; i < count; i += 1) {
      floating.push({
        x: between(-26, 26),
        y: between(-34, -18),
        drift: between(-14, 14),
        born: time + i * 0.07,
      });
    }
  };

  const tick: Tick = (now, dt) => {
    time = now;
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
      mood === 'thinking'
        ? { x: calm ? 0.35 : Math.sin(now * 1.5) * 0.55, y: -0.62, share: sees * 0.3 }
        : mood === 'down'
          ? { x: wander.x * 0.4, y: 0.6, share: sees * 0.5 }
          : mood === 'talking'
            ? // To whoever reads, with a nod to it.
              { x: wander.x * 0.45, y: calm ? 0 : Math.sin(now * 3.1) * 0.16, share: sees * 0.5 }
            : { ...wander, share: sees };
    gazeX.step((dx / reach) * mind.share + mind.x * (1 - mind.share), 110, 16, dt);
    gazeY.step((dy / reach) * mind.share + mind.y * (1 - mind.share), 110, 16, dt);

    // Affection: strokes add to it, and it fades once they stop.
    const stroked = now - strokedAt < 0.25 && !held;
    if (!stroked) love = Math.max(0, love - dt * 0.5);
    strokeX *= Math.exp(-dt * 9);
    const joy = smoothstep(love, 0.18, 0.5);
    const delighted = now - releasedAt < 0.75;

    const breath = calm ? 0 : Math.sin(now * 2.1 + phase) * 0.016;
    const purr = calm ? 0 : Math.sin(now * 38) * 0.011 * joy * (stroked ? 1 : 0.3);
    const sway = calm ? 0 : Math.sin(now * 0.9 + phase) * 0.018;
    // As it talks, all of it does.
    speech.step(mood === 'talking' && !held && !calm ? 1 : 0, 60, 14, dt);
    const lean = Math.sin(now * 2.3 + phase) * 0.055 * speech.value;
    const bounce = (talk.value - 0.45) * 0.07 * speech.value;
    roll.step(calm ? 0 : clamp(-strokeX, -0.24, 0.24) + lean, 90, 9, dt);
    const slump = mood === 'down' ? 0.07 : 0;
    squash.step(
      calm ? 1 : 1 + breath + bounce - slump - (held ? 0.13 : stroked ? 0.05 : 0),
      230,
      12,
      dt,
    );
    hop.step(0, 150, 11, dt);
    twirl.step(turns * Math.PI * 2, 46, 9.5, dt);
    press.step(held && !calm ? 0.3 : 0, held ? 260 : 340, held ? 24 : 11, dt);
    dent.depth = press.value;
    dent.age += dt;
    dent.ripple = 0.075 * Math.exp(-dent.age * 2.8) * (dent.age < 2 && !held ? 1 : 0);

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

    const happy = !held && (joy > 0.5 || delighted);
    const busy = mood === 'thinking' ? 9 : mood === 'talking' ? 5 : 0;
    if (!calm) spin += dt * (4 + joy * 16 + busy + (delighted ? 18 : 0));

    const speaks = mood === 'talking' && !held;
    // A sound after another, each of its own shape, and now and then a breath between two words.
    if (speaks && now > sound.until) {
      sound =
        Math.random() < 0.14
          ? { open: 0.04, round: sound.round, until: now + between(0.08, 0.16) }
          : { open: between(0.35, 1), round: between(0, 1), until: now + between(0.075, 0.15) };
    }
    const open = calm ? 0.35 : sound.open;
    talk.step(speaks ? open : 0, 760, 42, dt);
    round.step(calm ? 0.4 : sound.round, 420, 34, dt);
    grin.step(happy ? 1 : 0, happy ? 190 : 420, happy ? 20 : 30, dt);
    const pose: Pose = {
      gazeX: gazeX.value,
      gazeY: gazeY.value,
      twirl: twirl.value,
      roll: roll.value + purr + sway,
      squash: clamp(squash.value, 0.62, 1.4),
      hop: Math.max(hop.value, -0.06),
      blink: shut,
      joy: clamp(grin.value, 0, 1),
      // Screwed up under a finger, as anyone's eyes would be.
      squeeze: held ? 1 : 0,
      talk: clamp(talk.value, 0, 1),
      round: clamp(round.value, 0, 1),
      blush: Math.max(joy, delighted ? 0.8 : 0),
      spin,
    };

    drawHearts(now);
    skipped = small && !skipped;
    if (skipped) return;
    if (melting > 0) {
      model.melt(calm ? 1 : 1 - Math.exp(-dt * (small ? 16 : 8)));
      melting -= dt;
    }
    const moves = !calm && !small;
    if (moves || melting > 0)
      model.deform(now + phase, moves ? 0.006 : 0, moves ? dent : undefined);
    model.pose(pose);
    botStage().draw(model, canvas);

    if (!calm && joy > 0.6 && stroked && now > heartAt) {
      heartAt = now + between(0.22, 0.4);
      launch(1);
    }
  };

  const drawHearts = (now: number) => {
    floating = floating.filter((heart) => now - heart.born < HEART_S).slice(-hearts.length);
    hearts.forEach((element, index) => {
      const heart = floating[index];
      const age = heart ? (now - heart.born) / HEART_S : -1;
      element.setAttribute('opacity', `${age > 0 ? Math.sin(age * Math.PI) : 0}`);
      if (!heart || age <= 0) return;
      element.setAttribute(
        'transform',
        `translate(${heart.x + heart.drift * age + Math.sin(age * 7) * 2} ${heart.y - age * 36}) rotate(${heart.drift * age * 1.6}) scale(${0.35 + Math.min(age * 2, 0.45)})`,
      );
    });
  };

  let from: { x: number; y: number } | null = null;
  const point = (event: PointerEvent) => {
    const box = canvas.getBoundingClientRect();
    // The stage's height is STAGE_SCALE squares of 2.36 units, and the body's middle is 0.1 low.
    const unit = box.width / (STAGE_SCALE * 2.36);
    const x = (event.clientX - box.left - box.width / 2) / unit;
    const y = -(event.clientY - box.top - box.height / 2) / unit + 0.1;
    const flat = Math.min(Math.hypot(x, y), 0.95);
    const scale = flat / Math.max(Math.hypot(x, y), 0.001);
    const at = new Vector3(x * scale, y * scale, Math.sqrt(1 - flat * flat));
    return at.applyQuaternion(model.head.quaternion.clone().invert());
  };
  const move = (event: PointerEvent) => {
    if (held) {
      // The dent follows the finger, like a thumb in clay.
      dent.at.lerp(point(event), 0.35).normalize();
    } else if (from) {
      const size = canvas.getBoundingClientRect().width / STAGE_SCALE || 1;
      const x = event.clientX - from.x;
      love = Math.min(1, love + Math.hypot(x, event.clientY - from.y) / (size * 4.5));
      strokeX = clamp(strokeX + (x / size) * 0.6, -0.3, 0.3);
      strokedAt = time;
    }
    from = { x: event.clientX, y: event.clientY };
  };
  const leaveTouch = () => {
    from = null;
  };
  const down = (event: PointerEvent) => {
    touch?.setPointerCapture(event.pointerId);
    held = true;
    dent.at.copy(point(event)).normalize();
    dent.age = 10;
    pokes = time - releasedAt < GAME_S ? pokes : 0;
    if (calm) return;
    // Knocked back from where the finger lands.
    const front = dent.at.clone().applyQuaternion(model.head.quaternion);
    gazeX.velocity -= front.x * 7;
    gazeY.velocity += front.y * 7;
    roll.velocity += front.x * 1.1;
  };
  const up = () => {
    if (!held) return;
    held = false;
    releasedAt = time;
    dent.age = 0;
    pokes += 1;
    if (calm) return;
    squash.velocity += 3.4;
    hop.velocity += 2.6;
    if (pokes >= 3) {
      pokes = 0;
      turns += dent.at.x < 0 ? -1 : 1;
      hop.velocity += 2.8;
      launch(5);
    }
  };

  touch?.addEventListener('pointermove', move);
  touch?.addEventListener('pointerleave', leaveTouch);
  touch?.addEventListener('pointerdown', down);
  touch?.addEventListener('pointerup', up);
  touch?.addEventListener('pointercancel', up);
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
      touch?.removeEventListener('pointermove', move);
      touch?.removeEventListener('pointerleave', leaveTouch);
      touch?.removeEventListener('pointerdown', down);
      touch?.removeEventListener('pointerup', up);
      touch?.removeEventListener('pointercancel', up);
    },
  };
}

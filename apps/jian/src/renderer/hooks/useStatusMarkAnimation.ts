import { animate, useMotionValue, useReducedMotion } from 'motion/react';
import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';

const UI = { type: 'spring' as const, duration: 0.3, bounce: 0 };
const MORPH = { duration: 0.3, ease: [0.77, 0, 0.175, 1] as [number, number, number, number] };
const IDLE_DASH = 0.3;

interface StatusMarkAnimation {
  circumference: number;
  dashPeriod: number;
  determinate: boolean;
  indeterminate: boolean;
  solid: boolean;
  targetArc: number;
  spinDuration: number;
}

export function useStatusMarkAnimation({
  circumference,
  dashPeriod,
  determinate,
  indeterminate,
  solid,
  targetArc,
  spinDuration,
}: StatusMarkAnimation) {
  const reduce = useReducedMotion();
  const mode = useMotionValue(solid ? 1 : 0);
  const arc = useMotionValue(targetArc);
  const travel = useMotionValue(0);
  const ringRef = useRef<SVGCircleElement>(null);

  const writeDash = useCallback(() => {
    const modeValue = mode.get();
    const arcValue = arc.get();
    const dash =
      IDLE_DASH * dashPeriod + (arcValue * circumference - IDLE_DASH * dashPeriod) * modeValue;
    const gap =
      (1 - IDLE_DASH) * dashPeriod +
      ((1 - arcValue) * circumference - (1 - IDLE_DASH) * dashPeriod) * modeValue;
    ringRef.current?.setAttribute('stroke-dasharray', `${Math.max(0, dash)} ${Math.max(0, gap)}`);
  }, [arc, circumference, dashPeriod, mode]);

  useLayoutEffect(() => {
    writeDash();
    ringRef.current?.setAttribute('stroke-dashoffset', String(travel.get()));
  }, [travel, writeDash]);

  useEffect(() => {
    const unsubscribe = [
      mode.on('change', writeDash),
      arc.on('change', writeDash),
      travel.on('change', (value: number) =>
        ringRef.current?.setAttribute('stroke-dashoffset', String(value)),
      ),
    ];
    return () => {
      for (const off of unsubscribe) {
        off();
      }
    };
  }, [arc, mode, travel, writeDash]);

  useEffect(() => {
    let active = true;
    const stop = () => {
      active = false;
      mode.stop();
      arc.stop();
      travel.stop();
    };
    if (reduce) {
      mode.jump(solid ? 1 : 0);
      arc.jump(targetArc);
      travel.jump(0);
      return stop;
    }
    if (mode.get() === 0) arc.jump(targetArc);
    animate(mode, solid ? 1 : 0, MORPH);
    animate(arc, targetArc, UI);
    if (indeterminate) {
      const start = travel.get();
      animate(travel, [start, start - circumference], {
        duration: spinDuration / 1000,
        ease: 'linear',
        repeat: Infinity,
      });
      return stop;
    }
    const unit = determinate ? circumference : dashPeriod;
    const target = Math.floor(travel.get() / unit) * unit;
    animate(travel, target, UI).then(() => {
      if (active) travel.jump(0);
    });
    return stop;
  }, [
    determinate,
    indeterminate,
    solid,
    targetArc,
    reduce,
    circumference,
    dashPeriod,
    spinDuration,
    arc,
    mode,
    travel,
  ]);

  return ringRef;
}

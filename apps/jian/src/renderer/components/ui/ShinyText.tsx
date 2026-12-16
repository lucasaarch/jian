import { type CSSProperties, type ReactNode, useRef } from 'react';
import { type SweepOptions, useTextSweep } from './useTextSweep';
import './shiny-text.css';

interface ShinyTextProps extends Partial<SweepOptions> {
  text?: string;
  children?: ReactNode;
  color?: string;
  shineColor?: string;
  shineWidth?: number;
  softness?: number;
  bands?: number;
  glow?: number;
  className?: string;
  style?: CSSProperties;
}

export function ShinyText({
  text,
  children,
  color = 'var(--muted)',
  shineColor = 'var(--ink)',
  shineWidth = 40,
  softness = 0.8,
  bands = 1,
  glow = 0,
  speed = 2,
  delay = 0,
  angle = 120,
  direction = 'left',
  easing = 'smooth',
  trigger = 'loop',
  yoyo = false,
  followPointer = false,
  pauseOnHover = false,
  disabled = false,
  className = '',
  style,
}: ShinyTextProps) {
  const elementRef = useRef<HTMLSpanElement>(null);
  const width = Math.min(200, Math.max(2, shineWidth));
  const bandCount = Math.min(3, Math.max(1, Math.round(bands)));
  const spacing = width * 1.25;
  const halfWidth = width / 2;
  const plateau = halfWidth * (1 - Math.min(1, Math.max(0, softness)));
  const travelMargin = halfWidth + (bandCount - 1) * spacing + 4;
  const content = children ?? text;
  const glowText = typeof content === 'string' || typeof content === 'number' ? content : null;

  useTextSweep(elementRef, travelMargin, {
    speed,
    delay,
    angle,
    direction,
    easing,
    trigger,
    yoyo,
    followPointer,
    pauseOnHover,
    disabled,
  });

  const sheen = Array.from({ length: bandCount }, (_, index) => {
    const center = `var(--jian-shine-position) - ${index * spacing}%`;
    const highlight = `color-mix(in srgb, var(--jian-shine-ink) ${100 - index * 25}%, transparent)`;
    return `linear-gradient(${angle}deg,
      transparent calc(${center} - ${halfWidth}%),
      ${highlight} calc(${center} - ${plateau}%),
      ${highlight} calc(${center} + ${plateau}%),
      transparent calc(${center} + ${halfWidth}%))`;
  }).join(', ');

  return (
    <span
      ref={elementRef}
      className={`shiny-text ${className}`}
      data-disabled={disabled || undefined}
      style={
        {
          color,
          '--jian-shine-ink': shineColor,
          '--jian-shine-layers': sheen,
          ...style,
        } as CSSProperties
      }
    >
      {content}
      {glow > 0 && glowText !== null ? (
        <span
          className="shiny-text__glow"
          style={{ opacity: Math.min(1, glow) }}
          aria-hidden="true"
        >
          {glowText}
        </span>
      ) : null}
    </span>
  );
}

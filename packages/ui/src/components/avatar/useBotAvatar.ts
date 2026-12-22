import { useReducedMotion } from 'motion/react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { BotHandle, Mood } from '../../lib/bot/botLife';
import type { Bot } from '../../lib/bot/descriptor';
import { type BotLife, botLife, loadBotLife } from '../../lib/bot/loadBots';

/** Attach the renderer to the canvas and release its resources when it is replaced or removed. */
export function useBotAvatar({ bot, live, mood }: { bot: Bot; live: boolean; mood: Mood }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const hearts = useRef<SVGSVGElement>(null);
  const touch = useRef<HTMLDivElement>(null);
  const handle = useRef<BotHandle>(undefined);
  const wanted = useRef(bot);
  const feeling = useRef(mood);
  const calm = useReducedMotion() ?? false;
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    wanted.current = bot;
    handle.current?.dress(bot);
  }, [bot]);

  useEffect(() => {
    feeling.current = mood;
    handle.current?.feel(mood);
  }, [mood]);

  // Before the paint: a bot that takes another's place must not leave a blank frame between them.
  useLayoutEffect(() => {
    let gone = false;
    const fail = (error: unknown) => {
      console.error('The bot could not be drawn.', error);
      if (!gone) setFailed(true);
    };
    const start = ({ enliven, portray }: BotLife) => {
      if (gone || !canvas.current) return;
      handle.current = live
        ? enliven(
            canvas.current,
            [...(hearts.current?.querySelectorAll<SVGElement>('[data-float]') ?? [])],
            touch.current,
            wanted.current,
            calm,
          )
        : portray(canvas.current, wanted.current, fail);
      handle.current.feel(feeling.current);
      setFailed(false);
    };
    const ready = botLife();
    if (ready) {
      try {
        start(ready);
      } catch (error) {
        fail(error);
      }
    } else {
      loadBotLife().then(start).catch(fail);
    }
    return () => {
      gone = true;
      handle.current?.stop();
      handle.current = undefined;
    };
  }, [live, calm]);

  return { canvas, hearts, touch, failed };
}

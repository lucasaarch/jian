import { botDescriptor, embedBotDescriptor } from '@jian/contracts';

/**
 * Only shape and color can be customized. The other slots keep older avatar descriptors readable.
 */
const botParts = {
  shape: {
    orb: 'Orb',
    squircle: 'Pebble',
    cat: 'Kitty',
    ghost: 'Ghost',
    drop: 'Drop',
    cloud: 'Cloud',
    flower: 'Flower',
    triangle: 'Cone',
    cylinder: 'Horizontal cylinder',
    hexagon: 'Hexagon',
    heart: 'Heart',
    pentagon: 'Pentagon',
    house: 'House',
  },
  color: {
    pearl: 'White',
    violet: 'Violet',
    sky: 'Sky',
    mint: 'Mint',
    lime: 'Lime',
    lemon: 'Lemon',
    tangerine: 'Tangerine',
    coral: 'Coral',
    rose: 'Rose',
    graphite: 'Graphite',
    red: 'Red',
    brown: 'Brown',
    green: 'Green',
  },
  eyes: {
    pill: 'Pills',
    dot: 'Dots',
    wide: 'Wide',
    sparkle: 'Sparkle',
    sleepy: 'Sleepy',
    cyclops: 'Cyclops',
    button: 'Buttons',
  },
  iris: {
    black: 'Black',
    brown: 'Brown',
    amber: 'Amber',
    green: 'Green',
    teal: 'Teal',
    blue: 'Blue',
    violet: 'Violet',
    pink: 'Pink',
    red: 'Red',
    gray: 'Gray',
  },
  hat: {
    none: 'None',
    beanie: 'Beanie',
    crown: 'Crown',
    party: 'Party',
    tophat: 'Top hat',
    wizard: 'Wizard',
    propeller: 'Propeller',
    headphones: 'Headphones',
    sprout: 'Sprout',
    bow: 'Bow',
    halo: 'Halo',
    beret: 'Beret',
    helmet: 'Helmet',
  },
  glasses: {
    none: 'None',
    round: 'Round',
    heart: 'Hearts',
    star: 'Stars',
    monocle: 'Monocle',
    futuristic: 'Futuristic',
    goggles: 'Goggles',
    diver: 'Dive mask',
  },
} as const;

export type BotSlot = keyof typeof botParts;
export type Bot = { [Slot in BotSlot]: keyof (typeof botParts)[Slot] };

const botSlots = Object.keys(botParts) as BotSlot[];

export const optionsOf = <Slot extends BotSlot>(slot: Slot) =>
  Object.entries(botParts[slot]) as [Bot[Slot], string][];

const PREFIX = 'bot:';

/** The default bot has the fixed face and no accessories. */
export const defaultBot: Bot = {
  shape: 'orb',
  color: 'pearl',
  eyes: 'pill',
  iris: 'black',
  hat: 'none',
  glasses: 'none',
};

/** A bot as an agent's avatar: `bot:shape=cat&color=mint&…`. */
export const encodeBot = (bot: Bot): string =>
  embedBotDescriptor(
    `${PREFIX}${new URLSearchParams({
      shape: bot.shape,
      color: bot.color,
      eyes: 'pill',
      iris: 'black',
      hat: 'none',
      glasses: 'none',
    })}`,
  );

/**
 * The bot in an avatar, or null when it is none. A part this build does not know
 * (from a newer one, or written by hand) falls back to the default's.
 */
export function decodeBot(avatar: string | null | undefined): Bot | null {
  const descriptor = avatar ? (botDescriptor(avatar) ?? avatar) : null;
  if (!descriptor?.startsWith(PREFIX)) return null;
  const stored = new URLSearchParams(descriptor.slice(PREFIX.length));
  const part = (slot: BotSlot) => {
    const id = stored.get(slot);
    return id !== null && Object.hasOwn(botParts[slot], id) ? id : defaultBot[slot];
  };
  return {
    ...Object.fromEntries(botSlots.map((slot) => [slot, part(slot)])),
    eyes: 'pill',
    iris: 'black',
    hat: 'none',
    glasses: 'none',
  } as Bot;
}

/** The bot of an agent that has none of its own: one picked by its name, the same every time. */
export function botOf({ avatar, name }: { avatar: string | null; name: string }): Bot {
  const own = decodeBot(avatar);
  if (own) return own;
  let hash = 0;
  for (const letter of name) hash = (hash * 31 + (letter.codePointAt(0) ?? 0)) >>> 0;
  const pick = <Slot extends BotSlot>(slot: Slot, by: number): Bot[Slot] => {
    const ids = optionsOf(slot).map(([id]) => id);
    return ids[Math.floor(hash / by) % ids.length] as Bot[Slot];
  };
  return {
    ...defaultBot,
    // Only replace the retired Kitty slot so other name-based avatars stay stable.
    shape:
      (['orb', 'squircle', 'triangle', 'ghost', 'drop', 'cloud', 'flower'] as const)[hash % 7] ??
      'orb',
    color: pick('color', 7),
    eyes: pick('eyes', 101),
  };
}

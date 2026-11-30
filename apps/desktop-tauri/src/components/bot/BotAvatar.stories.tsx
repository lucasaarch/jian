import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect } from 'storybook/test';
import { type Bot, decodeBot, encodeBot, lovesBananas, optionsOf } from '../../lib/botAvatar';
import { BotAvatar } from './BotAvatar';

const bot: Bot = {
  shape: 'cat',
  color: 'mint',
  eyes: 'wide',
  iris: 'black',
  hat: 'beanie',
  glasses: 'none',
};

const meta = {
  title: 'Components/Bot/Avatar',
  component: BotAvatar,
  args: { bot, live: true, pettable: true },
  render: (args) => (
    <div className="size-48 p-4">
      <BotAvatar {...args} />
    </div>
  ),
} satisfies Meta<typeof BotAvatar>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Alive: Story = {};

/** As it is while its words come in, at the size it has over the composer and larger. */
export const Talking: Story = {
  args: { mood: 'talking', bot: { ...bot, hat: 'none' } },
  render: (args) => (
    <div className="flex items-end gap-10 p-6">
      <div className="size-14">
        <BotAvatar {...args} />
      </div>
      <div className="size-14">
        <BotAvatar
          {...args}
          bot={{
            ...bot,
            shape: 'orb',
            color: 'lemon',
            eyes: 'cyclops',
            hat: 'none',
            glasses: 'goggles',
          }}
        />
      </div>
      <div className="size-40">
        <BotAvatar {...args} />
      </div>
    </div>
  ),
};

export const Shapes: Story = {
  render: (args) => (
    <div className="grid grid-cols-4 gap-10 p-6">
      {optionsOf('shape').map(([shape], index) => (
        <div key={shape} className="size-24">
          <BotAvatar
            {...args}
            bot={{ ...bot, shape, color: optionsOf('color')[index]?.[0] ?? 'mint', hat: 'none' }}
          />
        </div>
      ))}
    </div>
  ),
};

export const Bananas: Story = {
  args: {
    bot: { ...bot, shape: 'orb', color: 'lemon', eyes: 'cyclops', hat: 'none', glasses: 'goggles' },
  },
  play: async ({ args }) => {
    await expect(lovesBananas(args.bot)).toBe(true);
    await expect(lovesBananas({ ...args.bot, eyes: 'wide' })).toBe(true);
    await expect(lovesBananas({ ...args.bot, eyes: 'sleepy' })).toBe(false);
    await expect(lovesBananas({ ...args.bot, color: 'pearl' })).toBe(false);
    await expect(lovesBananas({ ...args.bot, glasses: 'round' })).toBe(false);
  },
};

/** Every hat on every shape: no head may show through one. */
export const Hats: Story = {
  render: () => (
    <div className="grid grid-cols-12 gap-x-6 gap-y-10 p-8">
      {optionsOf('shape').flatMap(([shape]) =>
        optionsOf('hat')
          .filter(([hat]) => hat !== 'none')
          .map(([hat]) => (
            <div key={`${shape} ${hat}`} className="size-18">
              <BotAvatar bot={{ ...bot, shape, hat, color: 'graphite', eyes: 'pill' }} />
            </div>
          )),
      )}
    </div>
  ),
};

export const Glasses: Story = {
  render: () => (
    <div className="grid grid-cols-14 gap-x-6 gap-y-8 p-8">
      {optionsOf('shape').flatMap(([shape]) =>
        (['wide', 'cyclops'] as const).flatMap((eyes) =>
          optionsOf('glasses')
            .filter(([glasses]) => glasses !== 'none')
            .map(([glasses]) => (
              <div key={`${shape} ${eyes} ${glasses}`} className="size-18">
                <BotAvatar bot={{ ...bot, shape, eyes, glasses, hat: 'none', color: 'lemon' }} />
              </div>
            )),
        ),
      )}
    </div>
  ),
};

export const Colors: Story = {
  render: () => (
    <div className="grid grid-cols-5 gap-10 p-8">
      {optionsOf('color').map(([color]) => (
        <div key={color} className="size-20">
          <BotAvatar bot={{ ...bot, color, shape: 'orb', eyes: 'button', hat: 'none' }} />
        </div>
      ))}
    </div>
  ),
};

/** Every eye in every iris, on a light skin and on the dark one. */
export const Eyes: Story = {
  render: () => (
    <div className="grid grid-cols-10 gap-x-6 gap-y-8 p-8">
      {(['pearl', 'graphite'] as const).flatMap((color) =>
        optionsOf('eyes').flatMap(([eyes]) =>
          optionsOf('iris').map(([iris]) => (
            <div key={`${color} ${eyes} ${iris}`} className="size-18">
              <BotAvatar bot={{ ...bot, color, eyes, iris, shape: 'orb', hat: 'none' }} />
            </div>
          )),
        ),
      )}
    </div>
  ),
};

/** What is stored may be from a newer build or written by hand. */
export const StoredForm: Story = {
  play: async () => {
    await expect(decodeBot(encodeBot(bot))).toEqual(bot);
    await expect(decodeBot('bot:shape=cat&color=plaid&hat=__proto__')).toEqual({
      shape: 'cat',
      color: 'pearl',
      eyes: 'pill',
      iris: 'black',
      hat: 'none',
      glasses: 'none',
    });
    await expect(decodeBot('bot:')?.shape).toBe('orb');
    await expect(decodeBot('data:image/png;base64,AAAA')).toBeNull();
    await expect(decodeBot(null)).toBeNull();
  },
};

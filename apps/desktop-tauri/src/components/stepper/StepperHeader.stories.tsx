import type { Meta, StoryObj } from '@storybook/react-vite';
import type { ReactElement } from 'react';
import { expect, fn, screen, userEvent } from 'storybook/test';
import { StepperHeader } from './StepperHeader';
import type { StepProps } from './types';

const Step = (_: StepProps) => null;
const steps: ReactElement<StepProps>[] = [
  <Step key="1" title="Provider" description="Who answers" />,
  <Step key="2" title="Identity" description="Who it is" />,
  <Step key="3" title="Channels" description="Where it is reached" />,
];

const meta = {
  title: 'Components/Stepper/Header',
  component: StepperHeader,
  args: {
    steps,
    currentStep: 2,
    kind: 'bars',
    rail: false,
    tight: false,
    disableStepIndicators: false,
    linear: true,
    maxReached: 2,
    onStepClick: fn(),
    setTrackRef: () => {},
    setGliderRef: () => {},
    setMarkerRef: () => {},
    setTitleRef: () => {},
  },
  decorators: [
    (Story) => (
      <div className="w-[32rem] max-w-full text-ink">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof StepperHeader>;

export default meta;
type Story = StoryObj<typeof meta>;

const step = (name: string) => screen.getByRole('button', { name });

/** One may go back, and not further than one has been. */
export const Bars: Story = {
  play: async ({ args }) => {
    await expect(step('Step 2: Identity')).toHaveAttribute('aria-current', 'step');
    await expect(step('Step 3: Channels')).toBeDisabled();
    await userEvent.click(step('Step 1: Provider'));
    await expect(args.onStepClick).toHaveBeenCalledWith(1);
  },
};

export const Dots: Story = { args: { kind: 'dots' } };
export const Numbers: Story = { args: { kind: 'numbers' } };
export const Rail: Story = { args: { kind: 'numbers', rail: true } };

/** In any order, where that is allowed. */
export const AnyOrder: Story = {
  args: { linear: false },
  play: async () => {
    await expect(step('Step 3: Channels')).toBeEnabled();
  },
};

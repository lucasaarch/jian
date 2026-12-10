import type { Meta, StoryObj } from '@storybook/react-vite';
import { useRef } from 'react';
import { expect, waitFor } from 'storybook/test';
import { Step, Stepper } from './Stepper';

const meta = {
  title: 'Components/Stepper',
  component: Stepper,
} satisfies Meta<typeof Stepper>;

export default meta;
type Story = StoryObj<typeof meta>;

function RetryableSteps() {
  const tried = useRef(false);

  return (
    <Stepper
      aria-label="Setup"
      frame={false}
      indicator="bars"
      indicatorPosition="bottom"
      linear
      onNext={async () => {
        if (tried.current) return true;
        tried.current = true;
        throw new Error('Could not save this step.');
      }}
    >
      <Step title="Account">Connect an account.</Step>
      <Step title="Details">Enter the details.</Step>
    </Stepper>
  );
}

export const BottomBars: Story = {
  render: () => <RetryableSteps />,
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.getByRole('button', { name: 'Step 2: Details' })).toBeDisabled();
    await userEvent.click(canvas.getByRole('button', { name: 'Continue' }));
    await expect(await canvas.findByRole('alert')).toHaveTextContent('Could not save this step.');
    await expect(canvas.getByRole('button', { name: 'Step 2: Details' })).toBeDisabled();

    await userEvent.click(canvas.getByRole('button', { name: 'Continue' }));
    await waitFor(
      () => {
        const pane = canvas.getByText('Enter the details.');
        expect(pane).toBeVisible();
        expect(pane.getAnimations().some(({ playState }) => playState === 'running')).toBe(false);
      },
      { timeout: 3_000 },
    );
    await expect(canvas.getByRole('button', { name: 'Step 2: Details' })).toHaveAttribute(
      'aria-current',
      'step',
    );
  },
};

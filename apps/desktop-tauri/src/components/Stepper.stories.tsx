import type { Meta, StoryObj } from '@storybook/react-vite';
import { Sparkles } from 'lucide-react';
import { Step, Stepper } from './Stepper';

const meta = {
  title: 'Components/Stepper',
  component: Stepper,
  parameters: {
    layout: 'fullscreen',
  },
} satisfies Meta<typeof Stepper>;

export default meta;

type Story = StoryObj<typeof meta>;

function StepperPreview({
  indicator = 'numbers',
  indicatorPosition = 'top',
  centerNextButton = false,
  orientation = 'horizontal',
  transition = 'slide',
  frame = true,
  width = 800,
}: {
  indicator?: 'numbers' | 'dots' | 'bars';
  indicatorPosition?: 'top' | 'bottom';
  centerNextButton?: boolean;
  orientation?: 'horizontal' | 'vertical';
  transition?: 'slide' | 'fade' | 'none';
  frame?: boolean;
  width?: number;
}) {
  return (
    <main className="grid min-h-screen place-items-center bg-canvas p-6 text-ink">
      <Stepper
        indicator={indicator}
        indicatorPosition={indicatorPosition}
        centerNextButton={centerNextButton}
        orientation={orientation}
        transition={transition}
        frame={frame}
        className={indicatorPosition === 'bottom' ? 'min-h-[calc(100vh-3rem)]' : undefined}
        width={width}
        completedContent={<p className="py-8 text-center">Setup is complete.</p>}
      >
        <Step title="Welcome" description="A calm place to begin.">
          <div className="py-8 text-center">
            <h1 className="text-2xl font-medium">Meet your agent</h1>
            <p className="mt-2 text-sm text-muted">Set up a workspace in a few quick steps.</p>
          </div>
        </Step>
        <Step title="Provider" description="Connect the model your agent will use.">
          <div className="rounded-2xl border border-glass-edge bg-glass-hover p-5 text-sm text-muted">
            Provider setup goes here.
          </div>
        </Step>
        <Step title="Agent" description="Give your agent a name and a purpose.">
          <div className="rounded-2xl border border-glass-edge bg-glass-hover p-5 text-sm text-muted">
            Agent details go here.
          </div>
        </Step>
      </Stepper>
    </main>
  );
}

export const SetupFlow: Story = {
  render: () => <StepperPreview />,
};

export const DotIndicators: Story = {
  render: () => <StepperPreview indicator="dots" />,
};

export const BarIndicators: Story = {
  render: () => <StepperPreview indicator="bars" />,
};

export const BottomBarIndicators: Story = {
  render: () => <StepperPreview indicator="bars" indicatorPosition="bottom" frame={false} />,
};

export const CenteredContinue: Story = {
  render: () => (
    <StepperPreview indicator="bars" indicatorPosition="bottom" frame={false} centerNextButton />
  ),
};

export const VerticalRail: Story = {
  render: () => <StepperPreview orientation="vertical" width={640} />,
};

export const FadeTransition: Story = {
  render: () => <StepperPreview transition="fade" />,
};

export const LinearProgress: Story = {
  render: () => (
    <main className="grid min-h-screen place-items-center bg-canvas p-6 text-ink">
      <Stepper linear>
        <Step title="Welcome">Meet your agent.</Step>
        <Step title="Provider">Connect a model provider.</Step>
        <Step title="Agent">Choose an identity.</Step>
      </Stepper>
    </main>
  ),
};

export const IconIndicator: Story = {
  render: () => (
    <main className="grid min-h-screen place-items-center bg-canvas p-6 text-ink">
      <Stepper>
        <Step title="Welcome" icon={<Sparkles size={14} />}>
          Meet your agent.
        </Step>
        <Step title="Provider">Connect a model provider.</Step>
        <Step title="Agent">Choose an identity.</Step>
      </Stepper>
    </main>
  ),
};

export const Frameless: Story = {
  render: () => <StepperPreview frame={false} />,
};

export const FinalStep: Story = {
  render: () => (
    <main className="grid min-h-screen place-items-center bg-canvas p-6 text-ink">
      <Stepper
        initialStep={4}
        completedContent={<p className="py-8 text-center">Setup is complete.</p>}
      >
        <Step title="Welcome">Welcome</Step>
        <Step title="Provider">Provider</Step>
        <Step title="Agent">Review your agent.</Step>
        <Step title="Finish">Complete setup to open your workspace.</Step>
      </Stepper>
    </main>
  ),
};

export const Completed: Story = {
  render: () => (
    <main className="grid min-h-screen place-items-center bg-canvas p-6 text-ink">
      <Stepper
        initialStep={4}
        completedContent={<p className="py-8 text-center">Setup is complete.</p>}
      >
        <Step title="Welcome">Welcome</Step>
        <Step title="Provider">Provider</Step>
        <Step title="Agent">Agent</Step>
      </Stepper>
    </main>
  ),
};

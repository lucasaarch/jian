import type {
  ButtonHTMLAttributes,
  CSSProperties,
  HTMLAttributes,
  ReactElement,
  ReactNode,
} from 'react';

export interface StepProps {
  children?: ReactNode;
  title?: ReactNode;
  description?: ReactNode;
  icon?: ReactNode;
}

export interface StepIndicatorProps {
  step: number;
  currentStep: number;
  onStepClick: (step: number) => void;
}

export interface StepperHeaderProps {
  steps: ReactElement<StepProps>[];
  currentStep: number;
  kind: 'numbers' | 'dots' | 'bars';
  rail: boolean;
  tight: boolean;
  disableStepIndicators: boolean;
  linear: boolean;
  maxReached: number;
  renderStepIndicator?: (props: StepIndicatorProps) => ReactNode;
  onStepClick: (step: number) => void;
  setTrackRef: (element: HTMLDivElement | null) => void;
  setGliderRef: (element: HTMLSpanElement | null) => void;
  setMarkerRef: (index: number, element: HTMLElement | null) => void;
  setTitleRef: (index: number, element: HTMLSpanElement | null) => void;
}

export interface StepperProps
  extends Omit<HTMLAttributes<HTMLElement>, 'children' | 'className' | 'style'> {
  children?: ReactNode;
  step?: number;
  initialStep?: number;
  onStepChange?: (step: number) => void;
  onNext?: (step: number) => boolean | undefined | Promise<boolean | undefined>;
  onFinalStepCompleted?: () => void;
  /** Leaves the stepper from its first step, which then has a button for it. */
  onCancel?: () => void;
  indicator?: 'numbers' | 'dots' | 'bars';
  indicatorPosition?: 'top' | 'bottom';
  orientation?: 'horizontal' | 'vertical';
  transition?: 'slide' | 'fade' | 'none';
  linear?: boolean;
  disableStepIndicators?: boolean;
  renderStepIndicator?: (props: StepIndicatorProps) => ReactNode;
  showFooter?: boolean;
  centerNextButton?: boolean;
  backButtonText?: string;
  nextButtonText?: string;
  completeButtonText?: string;
  backButtonProps?: ButtonHTMLAttributes<HTMLButtonElement>;
  nextButtonProps?: ButtonHTMLAttributes<HTMLButtonElement>;
  completedContent?: ReactNode;
  nextDisabled?: boolean;
  busy?: boolean;
  frame?: boolean;
  radius?: number;
  width?: number | string;
  className?: string;
  stepCircleContainerClassName?: string;
  stepContainerClassName?: string;
  contentClassName?: string;
  footerClassName?: string;
  style?: CSSProperties;
}

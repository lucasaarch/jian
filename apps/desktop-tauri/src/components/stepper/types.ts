import type { ReactElement, ReactNode } from 'react';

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

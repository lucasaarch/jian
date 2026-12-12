'use client';

import { Toaster } from '../../kit/toaster';
import { useThemeChoice } from './theme';

export function Notifications() {
  const { theme } = useThemeChoice();
  return <Toaster theme={theme} />;
}

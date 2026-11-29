import type { ReactNode } from 'react';
import type { TrainingAccess } from '../app/subscription';

export function Advertising({ access, render }: { access: TrainingAccess; render?: () => ReactNode }) {
  return access.subscription === 'free' && render ? render() : null;
}

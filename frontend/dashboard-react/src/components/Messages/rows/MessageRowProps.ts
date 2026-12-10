import type { ReactNode } from 'react';

export interface MessageRowProps {
  id: string;
  isOwn: boolean;
  isHighlighted: boolean;
  children: ReactNode;
}

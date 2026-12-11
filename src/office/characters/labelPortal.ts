import { createContext, useContext, type RefObject } from 'react';

export interface LabelPortalValue {
  portal: RefObject<HTMLElement | null>;
  /** Bumps when the host mounts so consumers re-render with portal.current set. */
  epoch: number;
}

/** Stable DOM host for drei <Html> portals (avoids empty roots when events.connected flips). */
export const LabelPortalContext = createContext<LabelPortalValue | null>(null);

export function useLabelPortal(): LabelPortalValue | null {
  return useContext(LabelPortalContext);
}

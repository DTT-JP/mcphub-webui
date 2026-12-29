import { useEffect, useState } from 'react';

/** Tailwind `sm` breakpoint: below 640px is the mobile (1-column, bottom-nav) layout (#16). */
export const MOBILE_MAX_WIDTH_PX = 639;
export const MOBILE_MEDIA_QUERY = `(max-width: ${MOBILE_MAX_WIDTH_PX}px)`;

function readMatch(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia(MOBILE_MEDIA_QUERY).matches;
}

/** True while the viewport is narrower than 640px (mobile-first layout, #16). */
export function useIsMobile(): boolean {
  const [isMobile, setIsMobile] = useState<boolean>(readMatch);
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia(MOBILE_MEDIA_QUERY);
    const onChange = () => setIsMobile(mq.matches);
    onChange();
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);
  return isMobile;
}

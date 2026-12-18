import { useEffect, useState } from 'react';

export type ViewportMode = 'mobile' | 'tablet' | 'desktop';

function detectMode(): ViewportMode {
  if (typeof window === 'undefined') return 'desktop';
  const w = window.innerWidth;
  if (w < 768) return 'mobile';
  if (w < 1200) return 'tablet';
  return 'desktop';
}

export function useViewportMode(): ViewportMode {
  const [mode, setMode] = useState<ViewportMode>(detectMode);

  useEffect(() => {
    const mqMobile = window.matchMedia('(max-width: 767px)');
    const mqTablet = window.matchMedia('(min-width: 768px) and (max-width: 1199px)');
    const update = () => setMode(detectMode());
    mqMobile.addEventListener('change', update);
    mqTablet.addEventListener('change', update);
    window.addEventListener('resize', update);
    update();
    return () => {
      mqMobile.removeEventListener('change', update);
      mqTablet.removeEventListener('change', update);
      window.removeEventListener('resize', update);
    };
  }, []);

  return mode;
}

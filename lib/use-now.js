// asentum-explorer · Re-render every `ms` so relative ages ("4s ago") tick
// between data polls. Returns the current time, corrected to the server clock.
//
// milkie · 2026

import { useEffect, useState } from 'react';
import { nowMs } from './format';

export function useNow(ms = 1000) {
  const [now, setNow] = useState(() => nowMs());
  useEffect(() => {
    const t = setInterval(() => setNow(nowMs()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

import type { Checked } from '@dg/shared/client';
import { useEffect, useState } from 'react';

/** The value, once it has stopped changing for a moment (for checks while typing). */
export function useDebounced<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const t = window.setTimeout(() => setSettled(value), ms);
    return () => window.clearTimeout(t);
  }, [value, ms]);
  return settled;
}

/** What's wrong with a value, from one of the shared checks; null when it's fine. */
export function problemWith(result: Checked): string | null {
  return result.ok ? null : result.error;
}

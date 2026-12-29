import { useCallback, useEffect, useRef, useState } from 'react';
import { loadUncategorizedTransactions } from '../data/categorizationRepository';

/** Counts only when asked, from the history on this device: opening the timeline does not need it. */
export function useUncategorizedCount() {
  const [uncategorizedCount, setUncategorizedCount] = useState(0);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const refreshUncategorizedCount = useCallback(() => {
    loadUncategorizedTransactions()
      .then(({ groups }) => { if (mounted.current) setUncategorizedCount(groups.length); })
      .catch((error) => console.warn('Could not count uncategorized entries', error));
  }, []);

  return { uncategorizedCount, refreshUncategorizedCount };
}

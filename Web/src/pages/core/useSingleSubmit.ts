import { useCallback, useRef } from "react";

/**
 * Ignores new submits while one is saving and after it saved, when the form is about to close.
 * Return `false` from `submit` when nothing was saved, so that the user can try again.
 */
export function useSingleSubmit<Args extends unknown[]>(
  submit: (...args: Args) => Promise<false | void>
): (...args: Args) => Promise<void> {
  const submitted = useRef(false);
  const latest = useRef(submit);
  latest.current = submit;

  return useCallback(async (...args: Args) => {
    if (submitted.current) return;
    submitted.current = true;
    let saved = false;
    try {
      saved = await latest.current(...args) !== false;
    } finally {
      submitted.current = saved;
    }
  }, []);
}

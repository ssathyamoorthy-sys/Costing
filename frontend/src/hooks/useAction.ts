import { useRef, useState } from 'react';
import { errorMessage } from '../api';

/** Runs one save at a time: a second click while the first is still on its way does nothing, and a failure
 * is kept as a readable message. Give a dialog its own, so its error shows inside it. */
export function useAction() {
  const running = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run(action: () => Promise<unknown>): Promise<boolean> {
    if (running.current) return false;
    running.current = true;
    setBusy(true);
    setError(null);
    try {
      await action();
      return true;
    } catch (e) {
      setError(errorMessage(e));
      return false;
    } finally {
      running.current = false;
      setBusy(false);
    }
  }
  return { busy, error, setError, run };
}

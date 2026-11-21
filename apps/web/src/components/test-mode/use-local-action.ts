import { useState } from "react";

import { testModeFailure } from "#src/lib/local/test-mode";

/**
 * An action of the test mode on Local: whether it is on its way, and why the last one failed, in
 * French: what the project said, or `fallback`. `run` never throws.
 */
export function useLocalAction(fallback: string) {
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string>();
  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    setFailure(undefined);
    try {
      await action();
    } catch (error) {
      setFailure(testModeFailure(error, fallback));
    } finally {
      setBusy(false);
    }
  };
  return { busy, failure, run };
}

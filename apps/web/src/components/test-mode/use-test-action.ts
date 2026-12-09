import { useState } from "react";

import { type TestedApi, type TestedEnvironment, testFailure } from "#src/lib/test-mode";

/**
 * An action of the test mode on an API of the environment tested: whether it is on its way, and
 * why the last one failed, in French: what the project or the tool said, or `fallback`. `run`
 * never throws.
 */
export function useTestAction(environment: TestedEnvironment, fallback: string) {
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string>();
  const run = async (api: TestedApi, action: () => Promise<unknown>) => {
    setBusy(true);
    setFailure(undefined);
    try {
      await action();
    } catch (error) {
      setFailure(testFailure(error, api, environment, fallback));
    } finally {
      setBusy(false);
    }
  };
  return { busy, failure, run };
}

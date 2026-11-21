import { useRouter } from "@tanstack/react-router";
import { useEffect, useRef } from "react";

/**
 * Whether the viewer is still on the page an action started from, for an answer that may come
 * once they left: `here()` reads its address as the action starts, and `stays(from)` says they
 * are still on the page at `from`. The page is mounted, and the router is not on its way to
 * another, which it draws only once its code is loaded (the page left stays mounted until then).
 * An answer that comes once they left neither sends nor moves them.
 *
 * The address is the one of the action, not of the mount: a link by ids is written again with
 * the identifiers once the page is drawn, and it stays the same page. A change of the hash alone
 * keeps the viewer on it.
 */
export function useStaysOn() {
  const router = useRouter();
  // Set in the effect, which StrictMode runs twice, not where the ref is made.
  const alive = useRef(false);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const here = () => router.state.location.pathname;
  return { here, stays: (from: string) => alive.current && here() === from };
}

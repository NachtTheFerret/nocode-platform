import { useEffect } from "react";

/** While `when` holds, closing or reloading the browser tab asks first. */
export function useHoldUnload(when: boolean) {
  useEffect(() => {
    if (!when) return;
    const hold = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", hold);
    return () => window.removeEventListener("beforeunload", hold);
  }, [when]);
}

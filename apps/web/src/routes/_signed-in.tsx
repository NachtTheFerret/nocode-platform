import { createFileRoute, Outlet, redirect, useRouter } from "@tanstack/react-router";
import { useEffect } from "react";

import { authClient, dataOf } from "#src/auth/client";
import { LoadError } from "#src/components/load-state";

/** The pages under this layout need a session: without one, the sign-in page, then back. */
export const Route = createFileRoute("/_signed-in")({
  beforeLoad: async ({ location }) => {
    // A failed check is not a signed-out user: it throws, and shows as an error with a retry.
    const session = await dataOf(authClient.getSession());
    if (!session) {
      throw redirect({ to: "/sign-in", search: { redirect: location.href } });
    }
    return { session };
  },
  component: SignedIn,
  errorComponent: SessionError,
});

/**
 * The private pages, for the user of the session: signed out in another tab, back to the
 * sign-in page; signed in there as someone else, the pages follow, and act for that user.
 */
function SignedIn() {
  const router = useRouter();
  const { session } = Route.useRouteContext();
  const { data, isPending, error } = authClient.useSession();
  // Unknown while a check runs, or when it fails.
  const current = isPending || error ? undefined : (data?.user.id ?? null);
  useEffect(() => {
    if (current !== undefined && current !== session.user.id) {
      void router.invalidate();
    }
  }, [current, session.user.id, router]);
  return <Outlet />;
}

function SessionError() {
  const router = useRouter();
  return (
    <LoadError onRetry={() => router.invalidate()}>Your session could not be checked.</LoadError>
  );
}

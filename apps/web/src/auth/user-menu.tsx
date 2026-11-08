import { useQueryClient } from "@tanstack/react-query";
import { Link, useRouter } from "@tanstack/react-router";
import { useEffect, useRef } from "react";

import { authClient, can, useAuthAction } from "#src/auth/client";
import { errorMessage } from "#src/components/form";
import { Button } from "#src/components/ui/button";

/** Who is signed in, with their pages; or the way to sign in. */
export function UserMenu() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { data: session, isPending, error } = authClient.useSession();
  const signOut = useAuthAction();

  // Another user, or none: what the queries hold was the previous one's, whatever ended the
  // session (a sign-out here or in another tab, a revocation). Unknown while a check runs.
  const known = isPending || error ? undefined : (session?.user.id ?? null);
  const seen = useRef<string | null>(undefined);
  useEffect(() => {
    if (known === undefined) {
      return;
    }
    if (seen.current !== undefined && seen.current !== known) {
      void queryClient.resetQueries();
    }
    seen.current = known;
  }, [known, queryClient]);

  // Always there, so that the page does not move as the session is checked again.
  return (
    <nav className="flex min-h-7 flex-wrap items-center justify-end gap-x-4 gap-y-2 text-sm">
      {session ? (
        <>
          {can(session.user, { user: ["list"] }) && (
            <Link to="/admin" className="underline-offset-4 hover:underline">
              Admin
            </Link>
          )}
          <Link to="/account" className="max-w-48 truncate underline-offset-4 hover:underline">
            {session.user.name}
          </Link>
          <Button
            variant="ghost"
            size="sm"
            disabled={signOut.isPending}
            onClick={() =>
              signOut.mutate(() => authClient.signOut(), {
                onSuccess: () => router.navigate({ to: "/" }),
              })
            }
          >
            Sign out
          </Button>
          {signOut.error && (
            <span role="alert" className="text-destructive">
              The sign-out failed: {errorMessage(signOut.error)}
            </span>
          )}
        </>
      ) : isPending || error ? null : (
        // Not while unknown: a failed check is not a signed-out user, and the page tells.
        <Link to="/sign-in" className="underline-offset-4 hover:underline">
          Sign in
        </Link>
      )}
    </nav>
  );
}

import { type Role, roles } from "@repo/auth";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";

import { authClient, can, dataOf, useAuthAction } from "#src/auth/client";
import { errorMessage, FormError } from "#src/components/form";
import { LoadError, Loading } from "#src/components/load-state";
import { Button } from "#src/components/ui/button";
import { Input } from "#src/components/ui/input";

export const Route = createFileRoute("/_signed-in/admin")({
  head: () => ({ meta: [{ title: "Accounts" }] }),
  component: AdminPage,
});

/** The accounts shown at once; a search finds the others. */
const PAGE_SIZE = 50;

function AdminPage() {
  const { session } = Route.useRouteContext();
  // The API refuses the calls anyway; this spares a page of errors.
  if (!can(session.user, { user: ["list"] })) {
    return (
      <>
        <h1 tabIndex={-1}>Accounts</h1>
        <p>This page is for admins.</p>
      </>
    );
  }
  return <Users me={session.user.id} />;
}

/**
 * The role of an account, saved by its button: on Windows, each arrow key on a select changes
 * it, and would grant a role on the way to another.
 */
function RoleField({
  email,
  role,
  pending,
  onSave,
}: {
  email: string;
  role: string;
  pending: boolean;
  onSave: (role: Role) => void;
}) {
  const [chosen, setChosen] = useState(role);
  // Saved since by another admin, or by this one: the choice starts again from it.
  const [saved, setSaved] = useState(role);
  if (role !== saved) {
    setSaved(role);
    setChosen(role);
  }
  return (
    <>
      <select
        aria-label={`Role of ${email}`}
        className="h-8 rounded-lg border border-input bg-transparent px-2 text-sm"
        value={chosen}
        onChange={(event) => setChosen(event.target.value)}
      >
        {Object.keys(roles).map((name) => (
          <option key={name}>{name}</option>
        ))}
      </select>
      {/* Always there: gone after a save, it would take the focus with it. */}
      <Button
        variant="outline"
        size="sm"
        aria-label={`Save the role of ${email}`}
        disabled={pending || chosen === role}
        onClick={() => onSave(chosen as Role)}
      >
        Save
      </Button>
    </>
  );
}

/** `value`, once it stops changing for `delay` ms. */
function useSettled<T>(value: T, delay: number) {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), delay);
    return () => clearTimeout(timer);
  }, [value, delay]);
  return settled;
}

function Users({ me }: { me: string }) {
  const [input, setInput] = useState("");
  // One search once the typing stops, not one per key.
  const search = useSettled(input.trim().toLowerCase(), 300);
  const users = useQuery({
    queryKey: ["auth", "users", search],
    queryFn: () =>
      dataOf(
        authClient.admin.listUsers({
          query: {
            limit: PAGE_SIZE,
            sortBy: "createdAt",
            sortDirection: "desc",
            ...(search && {
              searchField: "email",
              searchOperator: "contains",
              searchValue: search,
            }),
          },
        }),
      ),
    // The list stays while the next search loads.
    placeholderData: keepPreviousData,
  });
  const action = useAuthAction(() => users.refetch());

  return (
    <>
      <h1 tabIndex={-1}>Accounts</h1>
      <Input
        type="search"
        placeholder="Search by email"
        aria-label="Search by email"
        value={input}
        onChange={(event) => setInput(event.target.value)}
      />
      <FormError message={action.error && errorMessage(action.error)} />
      {!users.data ? (
        users.isError ? (
          <LoadError onRetry={users.refetch}>The accounts could not be loaded.</LoadError>
        ) : (
          <Loading />
        )
      ) : users.data.users.length === 0 ? (
        <p>No account matches.</p>
      ) : (
        <>
          <ul className="divide-y">
            {users.data.users.map((user) => (
              <li key={user.id} className="flex flex-wrap items-center gap-3 py-3">
                <span className="min-w-0 flex-1">
                  {user.name} <span className="text-muted-foreground">{user.email}</span>
                  {user.banned && <span className="text-destructive"> · banned</span>}
                </span>
                {/* An admin does not lock themself out. */}
                {user.id !== me && (
                  <>
                    <RoleField
                      email={user.email}
                      role={user.role ?? "user"}
                      pending={action.isPending}
                      onSave={(role) =>
                        action.mutate(() => authClient.admin.setRole({ userId: user.id, role }))
                      }
                    />
                    <Button
                      variant="outline"
                      size="sm"
                      aria-label={`${user.banned ? "Unban" : "Ban"} ${user.email}`}
                      disabled={action.isPending}
                      onClick={() =>
                        action.mutate(() =>
                          user.banned
                            ? authClient.admin.unbanUser({ userId: user.id })
                            : authClient.admin.banUser({ userId: user.id }),
                        )
                      }
                    >
                      {user.banned ? "Unban" : "Ban"}
                    </Button>
                  </>
                )}
              </li>
            ))}
          </ul>
          {users.data.total > users.data.users.length && (
            <p className="text-sm text-muted-foreground">
              The {users.data.users.length} newest of {users.data.total}: search to find the others.
            </p>
          )}
        </>
      )}
    </>
  );
}

import type { OAuthMethod } from "@repo/auth";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute, useRouter } from "@tanstack/react-router";
import { type ReactNode, useRef, useState } from "react";
import { z } from "zod";

import {
  authClient,
  dataOf,
  describeProviderError,
  providerError,
  type Session,
  useAuthAction,
} from "#src/auth/client";
import { OAUTH_LABELS, oauthMethods, useSignInMethods } from "#src/auth/methods";
import { errorMessage, FormError, useAppForm } from "#src/components/form";
import { LoadError, Loading } from "#src/components/load-state";
import { Button } from "#src/components/ui/button";

export const Route = createFileRoute("/_signed-in/account")({
  head: () => ({ meta: [{ title: "Your account" }] }),
  validateSearch: z.object({
    /** Set by Better Auth when the link of an account fails. */
    error: providerError,
  }),
  component: AccountPage,
});

/** The OAuth accounts and the password (`credential`) of the user. */
function useAccounts(userId: string) {
  return useQuery({
    // By user: another one may sign in on this page.
    queryKey: ["auth", userId, "accounts"],
    queryFn: () => dataOf(authClient.listAccounts()),
  });
}

function AccountPage() {
  const { session } = Route.useRouteContext();
  return (
    <>
      <h1 tabIndex={-1}>Your account</h1>
      {/* Another user: the forms start again from that user's values. */}
      <AccountSections key={session.user.id} />
    </>
  );
}

/** What the user can change, for the sign-in methods on. */
function AccountSections() {
  const { session } = Route.useRouteContext();
  const methods = useSignInMethods();
  const accounts = useAccounts(session.user.id);

  // Data first: a later check that fails keeps the page, and what is typed in it.
  if (!methods.data || !accounts.data) {
    return methods.isError || accounts.isError ? (
      <LoadError onRetry={() => Promise.all([methods.refetch(), accounts.refetch()])}>
        Your account could not be loaded.
      </LoadError>
    ) : (
      <Loading />
    );
  }
  const enabled = methods.data.methods;
  const providers = oauthMethods(enabled);

  return (
    <>
      <Profile user={session.user} usernames={enabled.includes("username")} />
      {accounts.data.some((account) => account.providerId === "credential") && <PasswordChange />}
      {enabled.includes("passkey") && <Passkeys userId={session.user.id} />}
      {providers.length > 0 && (
        <LinkedAccounts
          providers={providers}
          accounts={accounts.data}
          refresh={() => accounts.refetch()}
        />
      )}
    </>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-3">
      {/* Focusable: a retry that loads the section gives it the focus. */}
      <h2 tabIndex={-1} className="font-heading text-lg font-semibold">
        {title}
      </h2>
      {children}
    </section>
  );
}

function Profile({ user, usernames }: { user: Session["user"]; usernames: boolean }) {
  const router = useRouter();
  const [saved, setSaved] = useState(false);
  const form = useAppForm({
    defaultValues: { name: user.name, username: user.displayUsername ?? "" },
    validators: {
      onSubmit: z.object({
        name: z.string().trim().min(1, "Enter your name."),
        // Better Auth changes a username, but cannot remove it.
        username: user.displayUsername ? z.string().trim().min(1, "Enter a username.") : z.string(),
      }),
    },
    onSubmit: async ({ value }) => {
      setSaved(false);
      const name = value.name.trim();
      const username = value.username.trim();
      // Only what changed: another tab may have changed the rest since this one loaded.
      const changes = {
        ...(name !== user.name && { name }),
        ...(usernames && username && username !== user.displayUsername && { username }),
      };
      if (Object.keys(changes).length > 0) {
        await dataOf(authClient.updateUser(changes));
        // The session of the route context holds the old name.
        await router.invalidate();
      }
      setSaved(true);
    },
  });

  return (
    <Section title="Profile">
      <p className="text-sm text-muted-foreground">{user.email}</p>
      <form.AppForm>
        <form.Form>
          <form.AppField name="name">
            {(field) => <field.TextField label="Name" autoComplete="name" />}
          </form.AppField>
          {usernames && (
            <form.AppField name="username">
              {(field) => <field.TextField label="Username" autoComplete="username" />}
            </form.AppField>
          )}
          {saved && <p role="status">Saved.</p>}
          <form.SubmitButton>Save</form.SubmitButton>
        </form.Form>
      </form.AppForm>
    </Section>
  );
}

function PasswordChange() {
  const [changed, setChanged] = useState(false);
  const form = useAppForm({
    defaultValues: { currentPassword: "", newPassword: "" },
    validators: {
      onSubmit: z.object({
        currentPassword: z.string().min(1, "Enter your current password."),
        newPassword: z.string().min(8, "At least 8 characters."),
      }),
    },
    onSubmit: async ({ value, formApi }) => {
      // Only what the last attempt gave shows.
      setChanged(false);
      // The other devices sign in again: one of them may be why the password changes.
      await dataOf(authClient.changePassword({ ...value, revokeOtherSessions: true }));
      setChanged(true);
      formApi.reset();
    },
  });

  return (
    <Section title="Password">
      <form.AppForm>
        <form.Form>
          <form.AppField name="currentPassword">
            {(field) => (
              <field.TextField
                label="Current password"
                type="password"
                autoComplete="current-password"
              />
            )}
          </form.AppField>
          <form.AppField name="newPassword">
            {(field) => (
              <field.TextField
                label="New password"
                description="At least 8 characters."
                type="password"
                autoComplete="new-password"
              />
            )}
          </form.AppField>
          {changed && <p role="status">Your password is changed.</p>}
          <form.SubmitButton>Change my password</form.SubmitButton>
        </form.Form>
      </form.AppForm>
    </Section>
  );
}

function Passkeys({ userId }: { userId: string }) {
  const passkeys = useQuery({
    queryKey: ["auth", userId, "passkeys"],
    queryFn: () => dataOf(authClient.passkey.listUserPasskeys()),
  });
  const action = useAuthAction(() => passkeys.refetch());
  const add = useRef<HTMLButtonElement>(null);

  return (
    <Section title="Passkeys">
      {!passkeys.data ? (
        passkeys.isError ? (
          <LoadError onRetry={passkeys.refetch}>Your passkeys could not be loaded.</LoadError>
        ) : (
          <Loading />
        )
      ) : passkeys.data.length === 0 ? (
        <p>No passkey yet: add one to sign in without a password.</p>
      ) : (
        <ul className="space-y-2">
          {passkeys.data.map((passkey) => {
            const name = `${passkey.name ?? "Passkey"}, added on ${passkey.createdAt.toLocaleDateString()}`;
            return (
              <li key={passkey.id} className="flex items-center justify-between gap-4">
                <span>{name}</span>
                <Button
                  variant="outline"
                  size="sm"
                  aria-label={`Remove ${name}`}
                  disabled={action.isPending}
                  onClick={() =>
                    action.mutate(() => authClient.passkey.deletePasskey({ id: passkey.id }), {
                      onSuccess: () => add.current?.focus(),
                    })
                  }
                >
                  Remove
                </Button>
              </li>
            );
          })}
        </ul>
      )}
      <FormError message={action.error && errorMessage(action.error)} />
      <Button
        ref={add}
        variant="outline"
        disabled={action.isPending}
        onClick={() => action.mutate(() => authClient.passkey.addPasskey())}
      >
        Add a passkey
      </Button>
    </Section>
  );
}

function LinkedAccounts({
  providers,
  accounts,
  refresh,
}: {
  providers: readonly OAuthMethod[];
  accounts: readonly { id: string; providerId: string }[];
  refresh: () => unknown;
}) {
  const { error } = Route.useSearch();
  const action = useAuthAction(refresh);

  return (
    <Section title="Linked accounts">
      <ul className="space-y-2">
        {providers.map((method) => {
          const linked = accounts.find((account) => account.providerId === method);
          const label = OAUTH_LABELS[method];
          return (
            <li key={method} className="flex items-center justify-between gap-4">
              <span>{label}</span>
              <Button
                variant="outline"
                size="sm"
                aria-label={`${linked ? "Unlink" : "Link"} ${label}`}
                disabled={action.isPending}
                onClick={() =>
                  action.mutate(() =>
                    linked
                      ? // Better Auth refuses to unlink the last account, password or
                        // provider: passkeys do not count.
                        authClient.unlinkAccount({ accountId: linked.id })
                      : // Off to the provider, then back here, with an `error` if it failed.
                        authClient.linkSocial({
                          provider: method,
                          callbackURL: "/account",
                          errorCallbackURL: "/account",
                        }),
                  )
                }
              >
                {linked ? "Unlink" : "Link"}
              </Button>
            </li>
          );
        })}
      </ul>
      <FormError
        message={
          action.error
            ? errorMessage(action.error)
            : action.isIdle && error
              ? describeProviderError(error)
              : null
        }
      />
    </Section>
  );
}

import { createFileRoute, Link, useRouter } from "@tanstack/react-router";
import { z } from "zod";

import {
  authClient,
  dataOf,
  describeProviderError,
  providerError,
  useAuthAction,
} from "#src/auth/client";
import { OAUTH_LABELS, oauthMethods, useSignInMethods } from "#src/auth/methods";
import { errorMessage, FormError, useAppForm } from "#src/components/form";
import { LoadError, Loading } from "#src/components/load-state";
import { Button } from "#src/components/ui/button";

export const Route = createFileRoute("/sign-in")({
  head: () => ({ meta: [{ title: "Sign in" }] }),
  validateSearch: z.object({
    /** Where to go once signed in: a path of the site, never another site (`//` or `/\`). */
    redirect: z
      .string()
      .regex(/^\/(?![/\\])/)
      .optional()
      .catch(undefined),
    /** Set by Better Auth when a sign-in through a provider, or a confirmation link, fails. */
    error: providerError,
    // feature:email
    /** Set by the link of a confirmation email, which signs no one in; the router reads JSON. */
    confirmed: z.boolean().optional().catch(undefined),
    // end feature:email
  }),
  component: SignInPage,
});

function SignInPage() {
  return (
    <>
      <h1 tabIndex={-1}>Sign in</h1>
      <SignInOptions />
    </>
  );
}

/** The methods that AUTH_METHODS lists, once known. */
function SignInOptions() {
  const search = Route.useSearch();
  const { redirect = "/" } = search;
  let failure = search.error && describeProviderError(search.error);
  // feature:email
  // The link of a confirmation email failed, whatever its code: a sign-in sends another.
  if (search.confirmed && search.error) {
    failure =
      "The link of the email is not valid, or has expired: sign in, and a new one goes out.";
  }
  // end feature:email
  const router = useRouter();
  const { data, isError, refetch } = useSignInMethods();
  const action = useAuthAction();

  // Data first: a later check that fails keeps the form, and what is typed in it.
  if (!data) {
    return isError ? (
      <LoadError onRetry={refetch}>The sign-in methods could not be loaded.</LoadError>
    ) : (
      <Loading />
    );
  }
  const { methods } = data;
  const signedIn = () => router.history.replace(redirect);

  return (
    <>
      {/* feature:email */}
      {search.confirmed && !search.error && (
        <p role="status">Your address is confirmed: sign in.</p>
      )}
      {/* end feature:email */}
      <FormError message={action.error ? errorMessage(action.error) : failure} />
      {methods.includes("email") && (
        <PasswordForm usernames={methods.includes("username")} onSignedIn={signedIn} />
      )}
      <div className="flex flex-col items-start gap-2">
        {methods.includes("passkey") && (
          <Button
            variant="outline"
            disabled={action.isPending}
            onClick={() =>
              action.mutate(() => authClient.signIn.passkey(), { onSuccess: signedIn })
            }
          >
            Sign in with a passkey
          </Button>
        )}
        {oauthMethods(methods).map((method) => (
          <Button
            key={method}
            variant="outline"
            disabled={action.isPending}
            onClick={() =>
              // Off to the provider; back to `redirect` signed in, or here with an `error`.
              action.mutate(() =>
                authClient.signIn.social({
                  provider: method,
                  callbackURL: redirect,
                  errorCallbackURL: `/sign-in?${new URLSearchParams({ redirect })}`,
                }),
              )
            }
          >
            Sign in with {OAUTH_LABELS[method]}
          </Button>
        ))}
      </div>
      {methods.includes("email") && (
        <p className="text-sm">
          No account yet?{" "}
          <Link to="/sign-up" className="underline underline-offset-4">
            Sign up
          </Link>
          {/* feature:email */}
          {" · "}
          <Link to="/forgot-password" className="underline underline-offset-4">
            Forgot your password?
          </Link>
          {/* end feature:email */}
        </p>
      )}
    </>
  );
}

function PasswordForm({ usernames, onSignedIn }: { usernames: boolean; onSignedIn: () => void }) {
  const form = useAppForm({
    defaultValues: { login: "", password: "" },
    validators: {
      onSubmit: z.object({
        login: usernames
          ? z.string().min(1, "Enter your email or username.")
          : z.email("Enter your email."),
        password: z.string().min(1, "Enter your password."),
      }),
    },
    onSubmit: async ({ value: { password, ...value } }) => {
      const login = value.login.trim();
      // A username has no @.
      if (login.includes("@")) {
        await dataOf(authClient.signIn.email({ email: login, password }));
      } else {
        await dataOf(authClient.signIn.username({ username: login, password }));
      }
      onSignedIn();
    },
  });

  return (
    <form.AppForm>
      <form.Form>
        <form.AppField name="login">
          {(field) => (
            <field.TextField
              label={usernames ? "Email or username" : "Email"}
              type={usernames ? "text" : "email"}
              autoComplete="username"
            />
          )}
        </form.AppField>
        <form.AppField name="password">
          {(field) => (
            <field.TextField label="Password" type="password" autoComplete="current-password" />
          )}
        </form.AppField>
        <form.SubmitButton>Sign in</form.SubmitButton>
      </form.Form>
    </form.AppForm>
  );
}

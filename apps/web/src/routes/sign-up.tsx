import { createFileRoute, Link, useRouter } from "@tanstack/react-router";
import { useState } from "react";
import { z } from "zod";

import { authClient, dataOf } from "#src/auth/client";
import { useSignInMethods } from "#src/auth/methods";
import { FormDone, useAppForm } from "#src/components/form";
import { LoadError, Loading } from "#src/components/load-state";

export const Route = createFileRoute("/sign-up")({
  head: () => ({ meta: [{ title: "Sign up" }] }),
  component: SignUpPage,
});

function SignUpPage() {
  return (
    <>
      <h1 tabIndex={-1}>Sign up</h1>
      <SignUpOptions />
    </>
  );
}

/** The form, if accounts are made by email, then what to do next. */
function SignUpOptions() {
  const { data, isError, refetch } = useSignInMethods();
  const [sentTo, setSentTo] = useState<string>();

  // Data first: a later check that fails keeps the form, and what is typed in it.
  if (!data) {
    return isError ? (
      <LoadError onRetry={refetch}>The sign-in methods could not be loaded.</LoadError>
    ) : (
      <Loading />
    );
  }
  return !data.methods.includes("email") ? (
    <p>
      Accounts are made on the first{" "}
      <Link to="/sign-in" className="underline underline-offset-4">
        sign-in
      </Link>{" "}
      with a provider.
    </p>
  ) : sentTo ? (
    <FormDone>To finish, open the link we sent to {sentTo}.</FormDone>
  ) : (
    <SignUpForm usernames={data.methods.includes("username")} onSent={setSentTo} />
  );
}

function SignUpForm({
  usernames,
  onSent,
}: {
  usernames: boolean;
  onSent: (email: string) => void;
}) {
  const router = useRouter();
  const form = useAppForm({
    defaultValues: { name: "", email: "", username: "", password: "" },
    validators: {
      onSubmit: z.object({
        name: z.string().trim().min(1, "Enter your name."),
        email: z.email("Enter your email."),
        // Better Auth checks the rest: length and characters.
        username: z.string(),
        password: z.string().min(8, "At least 8 characters."),
      }),
    },
    onSubmit: async ({ value: { email, password, ...value } }) => {
      // As the schema checked them; an email field drops the spaces itself.
      const name = value.name.trim();
      const username = value.username.trim();
      const { token } = await dataOf(
        authClient.signUp.email({
          name,
          email,
          password,
          ...(username && { username }),
        }),
      );
      if (token) {
        await router.navigate({ to: "/", replace: true });
      } else {
        // No session yet: the address is confirmed first, by the link of an email.
        onSent(email);
      }
    },
  });

  return (
    <form.AppForm>
      <form.Form>
        <form.AppField name="name">
          {(field) => <field.TextField label="Name" autoComplete="name" />}
        </form.AppField>
        <form.AppField name="email">
          {(field) => <field.TextField label="Email" type="email" autoComplete="email" />}
        </form.AppField>
        {usernames && (
          <form.AppField name="username">
            {(field) => <field.TextField label="Username (optional)" autoComplete="username" />}
          </form.AppField>
        )}
        <form.AppField name="password">
          {(field) => (
            <field.TextField
              label="Password"
              description="At least 8 characters."
              type="password"
              autoComplete="new-password"
            />
          )}
        </form.AppField>
        <form.SubmitButton>Sign up</form.SubmitButton>
      </form.Form>
    </form.AppForm>
  );
}

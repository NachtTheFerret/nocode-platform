import { createFileRoute, Link } from "@tanstack/react-router";
import { useState } from "react";
import { z } from "zod";

import { authClient, dataOf } from "#src/auth/client";
import { FormDone, useAppForm } from "#src/components/form";

export const Route = createFileRoute("/reset-password")({
  head: () => ({ meta: [{ title: "Choose a new password" }] }),
  // Better Auth sends the link of the email here, with a token or the error of an expired one.
  validateSearch: z.object({ token: z.string().optional(), error: z.string().optional() }),
  component: ResetPasswordPage,
});

function ResetPasswordPage() {
  const { token, error: linkError } = Route.useSearch();
  const [done, setDone] = useState(false);

  return (
    <>
      <h1 tabIndex={-1}>Choose a new password</h1>
      {!token || linkError ? (
        <p role="alert">
          This link is invalid or has expired.{" "}
          <Link to="/forgot-password" className="underline underline-offset-4">
            Ask for a new one
          </Link>
        </p>
      ) : done ? (
        <FormDone>
          Your password is changed.{" "}
          <Link to="/sign-in" className="underline underline-offset-4">
            Sign in
          </Link>
        </FormDone>
      ) : (
        <ResetPasswordForm token={token} onDone={() => setDone(true)} />
      )}
    </>
  );
}

function ResetPasswordForm({ token, onDone }: { token: string; onDone: () => void }) {
  const form = useAppForm({
    defaultValues: { newPassword: "" },
    validators: {
      onSubmit: z.object({ newPassword: z.string().min(8, "At least 8 characters.") }),
    },
    onSubmit: async ({ value: { newPassword } }) => {
      await dataOf(authClient.resetPassword({ newPassword, token }));
      onDone();
    },
  });

  return (
    <form.AppForm>
      <form.Form>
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
        <form.SubmitButton>Change my password</form.SubmitButton>
      </form.Form>
    </form.AppForm>
  );
}

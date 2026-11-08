import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { z } from "zod";

import { authClient, dataOf } from "#src/auth/client";
import { FormDone, useAppForm } from "#src/components/form";

export const Route = createFileRoute("/forgot-password")({
  head: () => ({ meta: [{ title: "Forgot your password?" }] }),
  component: ForgotPasswordPage,
});

function ForgotPasswordPage() {
  const [sentTo, setSentTo] = useState<string>();
  const form = useAppForm({
    defaultValues: { email: "" },
    validators: { onSubmit: z.object({ email: z.email("Enter your email.") }) },
    onSubmit: async ({ value: { email } }) => {
      await dataOf(
        authClient.requestPasswordReset({
          email,
          // Where the link of the email leads, with its token.
          redirectTo: "/reset-password",
        }),
      );
      setSentTo(email);
    },
  });

  return (
    <>
      <h1 tabIndex={-1}>Forgot your password?</h1>
      {sentTo ? (
        // The same answer whether the account exists or not.
        <FormDone>
          If an account uses {sentTo}, a link to choose a new password is on its way.
        </FormDone>
      ) : (
        <form.AppForm>
          <form.Form>
            <form.AppField name="email">
              {(field) => <field.TextField label="Email" type="email" autoComplete="email" />}
            </form.AppField>
            <form.SubmitButton>Send me a link</form.SubmitButton>
          </form.Form>
        </form.AppForm>
      )}
    </>
  );
}

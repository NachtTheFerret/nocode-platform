import { createFormHook, createFormHookContexts } from "@tanstack/react-form";
import { type ComponentProps, type ReactNode, useId, useState } from "react";

import { errorMessage, FormError } from "#src/components/form";
import { Button } from "#src/components/ui/button";
import { Field, FieldDescription, FieldError, FieldLabel } from "#src/components/ui/field";
import { Input } from "#src/components/ui/input";

// Forms: TanStack Form with the field components of shadcn/ui. Apart from form.tsx, so that only
// a page that uses it loads it.

const { fieldContext, formContext, useFieldContext, useFormContext } = createFormHookContexts();

/** An input with its label, what it expects if `description` says, and its errors once checked. */
function TextField({
  label,
  description,
  ...props
}: { label: string; description?: string } & ComponentProps<typeof Input>) {
  const field = useFieldContext<string>();
  const id = useId();
  const invalid = field.state.meta.isTouched && !field.state.meta.isValid;
  const describedBy = [description && `${id}-description`, invalid && `${id}-error`]
    .filter(Boolean)
    .join(" ");
  return (
    <Field data-invalid={invalid}>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <Input
        id={id}
        name={field.name}
        value={field.state.value}
        onBlur={field.handleBlur}
        onChange={(event) => field.handleChange(event.target.value)}
        aria-invalid={invalid}
        aria-describedby={describedBy || undefined}
        {...props}
      />
      {description && <FieldDescription id={`${id}-description`}>{description}</FieldDescription>}
      {invalid && <FieldError id={`${id}-error`} errors={field.state.meta.errors} />}
    </Field>
  );
}

/**
 * The `<form>` element, which sends the form instead of reloading the page, and says what its
 * `onSubmit` throws: why the server refused (an error with a `status`), or that it could not be
 * reached.
 */
function Form({ children }: { children: ReactNode }) {
  const form = useFormContext();
  const [error, setError] = useState<string>();
  return (
    <form
      noValidate
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        setError(undefined);
        form.handleSubmit().catch((failure: Error & { status?: number }) => {
          if (failure.status === undefined) {
            // A failed fetch, or a bug, which the console keeps.
            console.error(failure);
          }
          setError(errorMessage(failure));
        });
      }}
    >
      {children}
      <FormError message={error} />
    </form>
  );
}

/** Off while the form is being sent. */
function SubmitButton({ children }: { children: ReactNode }) {
  const form = useFormContext();
  return (
    <form.Subscribe selector={(state) => state.isSubmitting}>
      {(isSubmitting) => (
        <Button type="submit" disabled={isSubmitting} className="self-start">
          {children}
        </Button>
      )}
    </form.Subscribe>
  );
}

export const { useAppForm } = createFormHook({
  fieldContext,
  formContext,
  fieldComponents: { TextField },
  formComponents: { Form, SubmitButton },
});

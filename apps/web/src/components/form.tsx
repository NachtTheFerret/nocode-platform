import { i18n } from "#src/i18n/i18n";
// What the forms of the console say of a failure. TanStack Form is in app-form.tsx: a page that
// imports only these does not load it.

/** What a form says when the server cannot be reached. */
export function unreachable() {
  return i18n.t("common:failed.unreachable");
}

/** The message of an error of the API, which the generated client keeps as `info`. */
function apiMessage(info: unknown) {
  const message = (info as { message?: unknown } | undefined)?.message;
  return [message]
    .flat()
    .filter((part) => typeof part === "string")
    .join(" ");
}

/**
 * What to say of a failure: why the server refused (an error with a `status`, as the generated
 * client and `dataOf` throw), or that it could not be reached (a failed fetch, a bug).
 */
export function errorMessage(error: Error & { status?: number; info?: unknown }) {
  if (error.status === undefined) {
    return unreachable();
  }
  return (
    error.message ||
    apiMessage(error.info) ||
    i18n.t("common:failed.status", { status: error.status })
  );
}

/** What the server refused, said next to the form. */
export function FormError({ message }: { message: string | null | undefined }) {
  return message ? (
    <p role="alert" className="text-sm text-destructive">
      {message}
    </p>
  ) : null;
}

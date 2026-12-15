import type { CodeRule, RuleEdit } from "@repo/element-index";
import { Plus, Trash2 } from "lucide-react";
import { type KeyboardEvent, useCallback, useId, useRef, useState } from "react";
import { useTranslation, Trans } from "react-i18next";

import { ExpressionField } from "#src/components/organigram/expression-field";
import { SettingField, useCommit, writeFailed } from "#src/components/organigram/part-settings";
import { Button } from "#src/components/ui/button";
import { Field, FieldDescription, FieldError, FieldLabel } from "#src/components/ui/field";
import { IconButton } from "#src/components/ui/icon-button";
import { cn } from "#src/lib/utils";

// The rules in code of a field or of a schema (G3, « Contraintes en code »). A rule that only
// checks (`.refine`, `.superRefine`) shows its check as code, in the colours of the editor, and a
// `.refine` its message: each is written in its place when its field is left or on Entrée, as the
// settings of a drawer are, and « Retirer » takes the rule off. A rule that changes the value
// (`.trim()`, `.transform`) shows its code: it changes in the Code view. The button after them
// adds a `.refine` with the check typed. element-index's writer writes each (edit-rules.ts).

/** Writes an edit of a rule in code: why it could not, or nothing. */
export type EditRule = (edit: RuleEdit) => Promise<string | undefined>;

/** Adds a rule with that check: why it could not, or nothing. */
export type AddRule = (check: string) => Promise<string | undefined>;

/** What zod says when a `.refine` gives no message. */
const ZOD_MESSAGE = "Invalid input";

/** A `.superRefine` says its messages in its check: it has no message of its own. */
const saysItsMessages = (rule: CodeRule) => /^\.\s*superRefine\b/.test(rule.code);

/**
 * The keys of a check: Entrée writes it (Maj Entrée starts a line, which the field makes), Échap
 * puts it back, or `onEscape` when there is nothing to put back.
 */
function checkKeys(
  event: KeyboardEvent<HTMLTextAreaElement>,
  write: () => void,
  escape: (() => void) | undefined,
) {
  if (event.key === "Enter") {
    event.preventDefault();
    write();
  } else if (event.key === "Escape" && escape) {
    // The first Échap puts the check back; the next closes the popover.
    event.preventDefault();
    event.stopPropagation();
    escape();
  }
}

/** The check of a rule, written in its place when it changes. */
function CheckField({
  current,
  disabled,
  onCommit,
}: {
  current: string;
  disabled: boolean;
  onCommit: (check: string) => Promise<string | undefined>;
}) {
  const { t } = useTranslation("fields");
  const id = useId();
  const [draft, setDraft] = useState(current);
  const { error, setError, commit, putBack, fieldProps } = useCommit<string>({
    current,
    disabled,
    onCommit,
    onSync: () => setDraft(current),
  });
  const field = fieldProps(id, false);
  // The key of a write is the check itself, as `current` is.
  const write = () => commit(draft.trim(), draft.trim());
  return (
    <Field data-invalid={error ? true : undefined} className="gap-1">
      <FieldLabel htmlFor={id} className="text-xs text-muted-foreground">
        {t("rules.check")}
      </FieldLabel>
      <ExpressionField
        {...field}
        id={id}
        label={t("rules.check")}
        value={draft}
        complete={undefined}
        readOnly={disabled || field.readOnly}
        onValue={(next) => {
          setDraft(next);
          setError(undefined);
        }}
        onBlur={write}
        onKeyDown={(event) =>
          checkKeys(event, write, draft !== current || error ? putBack : undefined)
        }
      />
      <FieldError id={`${id}-error`} className="text-xs">
        {error}
      </FieldError>
    </Field>
  );
}

/** A rule in code: its check and its message when it only checks, else its code, read only. */
function Rule({
  rule,
  number,
  disabled,
  onRule,
}: {
  rule: CodeRule;
  /** Its place among the rules, from 1: what names it. */
  number: number;
  disabled: boolean;
  onRule: EditRule | undefined;
}) {
  const { t } = useTranslation("fields");
  const where = { at: rule.at.from, code: rule.code };
  const [removing, setRemoving] = useState(false);
  const [removeError, setRemoveError] = useState<string>();
  const remove = async () => {
    if (!onRule) return;
    setRemoving(true);
    setRemoveError(undefined);
    try {
      setRemoveError(await onRule({ kind: "rule-remove", ...where }));
    } catch (failure) {
      console.error(failure);
      setRemoveError(writeFailed());
    } finally {
      setRemoving(false);
    }
  };
  // Only a rule that checks changes here: the others change the value.
  const checking = onRule && rule.check !== undefined ? { onRule, check: rule.check } : undefined;
  return (
    <li
      role="group"
      aria-label={t("rules.rule", { number, name: rule.name })}
      className="flex flex-col gap-1.5 rounded-md border bg-muted/30 p-2"
    >
      <div className="flex min-h-6 items-center justify-between gap-2">
        <span className="truncate font-mono text-xs">{rule.name}</span>
        {checking && (
          <IconButton
            label={t("rules.remove", { number })}
            className="size-6 shrink-0"
            disabled={disabled || removing}
            onClick={() => void remove()}
          >
            <Trash2 className="size-3.5" />
          </IconButton>
        )}
      </div>
      {checking === undefined ? (
        <>
          <code className="font-mono text-xs break-all text-muted-foreground">{rule.code}</code>
          {onRule && (
            <span className="text-xs text-muted-foreground">{t("rules.changeInCode")}</span>
          )}
        </>
      ) : (
        <>
          <CheckField
            current={checking.check}
            disabled={disabled}
            onCommit={(next) => checking.onRule({ kind: "rule-check", ...where, check: next })}
          />
          {saysItsMessages(rule) ? (
            <span className="text-xs text-muted-foreground">{t("rules.superRefine")}</span>
          ) : rule.messageCode === undefined ? (
            <SettingField
              label={t("rules.message")}
              value={rule.message}
              placeholder={ZOD_MESSAGE}
              disabled={disabled}
              onCommit={(message) => checking.onRule({ kind: "rule-message", ...where, message })}
            />
          ) : (
            <p className="text-xs break-all text-muted-foreground">
              <Trans
                t={t}
                i18nKey="rules.messageInCode"
                values={{ code: rule.messageCode }}
                components={{ code: <code className="font-mono" /> }}
              />
            </p>
          )}
        </>
      )}
      <FieldError className="text-xs">{removeError}</FieldError>
    </li>
  );
}

/**
 * The check of a new rule: written on Entrée or when the field is left, then the rule shows with
 * the others; left empty, or on Échap, nothing is written.
 */
function NewRule({
  label,
  disabled,
  onAdd,
  onDone,
}: {
  label: string;
  disabled: boolean;
  onAdd: AddRule;
  /** The rule is written, or given up: whether the focus goes back to the button. */
  onDone: (refocus: boolean) => void;
}) {
  const { t } = useTranslation("fields");
  const id = useId();
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  // The check on its way, and the last one refused: neither is written again when the field is
  // left, nor once the rule is written and the field goes.
  const flying = useRef(false);
  const refused = useRef<string | undefined>(undefined);
  const done = useRef(false);
  const write = async (leaving: boolean) => {
    const check = draft.trim();
    if (done.current || flying.current || disabled) return;
    if (check === "") {
      done.current = true;
      onDone(!leaving);
      return;
    }
    if (check === refused.current) return;
    flying.current = true;
    setBusy(true);
    let why: string | undefined;
    try {
      why = await onAdd(check);
    } catch (failure) {
      console.error(failure);
      why = writeFailed();
    }
    flying.current = false;
    setBusy(false);
    if (why === undefined) {
      done.current = true;
      onDone(!leaving);
    } else {
      refused.current = check;
      setError(why);
    }
  };
  const giveUp = () => {
    done.current = true;
    onDone(true);
  };
  return (
    <Field data-invalid={error ? true : undefined} className="gap-1">
      <FieldLabel htmlFor={id} className="text-xs text-muted-foreground">
        {label}
      </FieldLabel>
      <ExpressionField
        id={id}
        label={label}
        value={draft}
        complete={undefined}
        placeholder="(value) => …"
        // oxlint-disable-next-line jsx-a11y/no-autofocus -- opened by its button, to be typed in
        autoFocus
        readOnly={disabled || busy}
        aria-busy={busy || undefined}
        aria-invalid={error ? true : undefined}
        aria-describedby={`${id}-hint${error ? ` ${id}-error` : ""}`}
        onValue={(next) => {
          setDraft(next);
          setError(undefined);
        }}
        onBlur={() => void write(true)}
        onKeyDown={(event) => checkKeys(event, () => void write(false), giveUp)}
      />
      <FieldDescription id={`${id}-hint`} className="text-xs">
        {t("rules.checkHint")}
      </FieldDescription>
      <FieldError id={`${id}-error`} className="text-xs">
        {error}
      </FieldError>
    </Field>
  );
}

/**
 * The rules in code under `label`, then, with `onAdd`, the button `addLabel` that adds one. With
 * `onRule`, the check and the message of each rule that only checks change, and it is taken off.
 * Nothing is drawn when there is no rule and none to add.
 */
export function CodeRules({
  label,
  addLabel,
  newLabel,
  rules = [],
  disabled,
  onRule,
  onAdd,
}: {
  label: string;
  addLabel: string;
  /** The name of the field a new rule is typed in. */
  newLabel: string;
  rules?: readonly CodeRule[] | undefined;
  disabled: boolean;
  onRule?: EditRule | undefined;
  onAdd?: AddRule | undefined;
}) {
  const { t } = useTranslation("fields");
  const id = useId();
  const [adding, setAdding] = useState(false);
  // The new rule written or given up with the keyboard: the focus goes back to the button, once
  // it is drawn again in the place of the field.
  const refocus = useRef(false);
  const focusBack = useCallback((button: HTMLButtonElement | null) => {
    if (!button || !refocus.current) return;
    refocus.current = false;
    button.focus();
  }, []);
  if (rules.length === 0 && !onAdd) return null;
  return (
    <div role="group" aria-labelledby={id} className="flex flex-col gap-1.5">
      {/* With only its button, the button says it: the label still names the group. */}
      <span
        id={id}
        className={cn(
          "text-xs font-medium text-muted-foreground",
          rules.length === 0 && !adding && "sr-only",
        )}
      >
        {label}
      </span>
      {rules.length > 0 && (
        <ul className="flex flex-col gap-1.5">
          {rules.map((rule, index) => (
            <Rule
              // A rule stays the rule of its place while it is changed: the focus stays in it.
              // oxlint-disable-next-line react/no-array-index-key -- two rules may share a method
              key={index}
              rule={rule}
              number={index + 1}
              disabled={disabled}
              onRule={onRule}
            />
          ))}
        </ul>
      )}
      {!onRule && rules.length > 0 && (
        <span className="text-xs text-muted-foreground">{t("rules.allInCode")}</span>
      )}
      {onAdd &&
        (adding ? (
          <NewRule
            label={newLabel}
            disabled={disabled}
            onAdd={onAdd}
            onDone={(focus) => {
              refocus.current = focus;
              setAdding(false);
            }}
          />
        ) : (
          <Button
            ref={focusBack}
            variant="outline"
            size="sm"
            className="self-start"
            disabled={disabled}
            onClick={() => setAdding(true)}
          >
            <Plus aria-hidden /> {addLabel}
          </Button>
        ))}
    </div>
  );
}

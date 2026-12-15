import type { Edit, OutlineNode } from "@repo/element-index";
import { Minus, Plus } from "lucide-react";
import { type ReactNode, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { useTranslation, Trans } from "react-i18next";

import { renamable } from "#src/components/organigram/outline-words";
import { Field, FieldDescription, FieldError, FieldLabel } from "#src/components/ui/field";
import { IconButton } from "#src/components/ui/icon-button";
import { Input } from "#src/components/ui/input";
import { Segmented } from "#src/components/ui/segmented";
import { Select } from "#src/components/ui/select";
import { i18n } from "#src/i18n/i18n";
import { cn } from "#src/lib/utils";

// The settings of a part in its drawer (F-tiroirs-controle): what the drawer changes, written in
// the code at once by the writer (ADR 0019, revised), the file then formatted as its project does.

/** Makes an edit; gives why it could not be made, in French, or nothing. */
export type MakeEdit = (edit: Edit) => Promise<string | undefined>;

/** The part an edit names: where it starts, and whether it is the step that undoes the one there. */
export interface PartAt {
  at: number;
  undo?: true;
}

/** A duration as the engine reads it: a number, then its unit. */
const DURATION = /^(\d+(?:\.\d+)?)(ms|s|m|h|d)$/;

/** The units of a duration, as the drawer names them: « min » and « j » for the engine's m and d. */
const UNITS = [
  { value: "ms", label: "ms" },
  { value: "s", label: "s" },
  { value: "m", label: "min" },
  { value: "h", label: "h" },
  {
    value: "d",
    get label() {
      return i18n.t("parts:settings.days");
    },
  },
];

/**
 * What a duration field writes: its number in its unit. A duration typed whole in the number
 * (« 2h »), or anything else, is written as it is: the writer refuses what the engine would not
 * read, and says why.
 */
function durationOf(number: string, unit: string) {
  const typed = number.trim();
  if (typed === "") return "";
  // A comma, as French writes a decimal.
  const decimal = typed.replace(",", ".");
  return /^\d+(?:\.\d+)?$/.test(decimal) ? `${decimal}${unit}` : typed;
}

/**
 * Said of a setting written in another form than the one the drawer reads: the code is shown, not
 * put in a field, where an edit of it would be written as a value (a template as a text); `then`
 * says what changes it.
 */
const writtenInCode = (code: string, then: string) => (
  <Trans
    ns="parts"
    i18nKey="inCode.written"
    values={{ code, next: then }}
    components={{ code: <code className="font-mono break-all" /> }}
  />
);

/** Said of a setting written in code, which the drawer or the tab leaves to the Code view. */
export function InCode({ code, then }: { code: string; then: string }) {
  return <p className="text-xs text-muted-foreground">{writtenInCode(code, then)}</p>;
}

/** Said when an edit failed without a word from the writer: an error of the console. */
export const writeFailed = () => i18n.t("parts:writeFailed");

/** A write on its way, or the one given while it is: what is written, and how. */
interface Write<T> {
  next: T;
  key: string;
  onCommit: (next: T) => Promise<string | undefined>;
}

/**
 * How a field of the drawer writes what is typed in it: once at a time, not twice the same, nor
 * what the code already says. A value given while a write is on its way is written after it, the
 * last one only. When the code says something new, `onSync` puts the drafts back to it, and the
 * error goes; `putBack` does the same on Échap.
 */
export function useCommit<T>({
  current,
  disabled,
  onCommit,
  onSync,
}: {
  /** What the code says, as a key: `next` is not written when its key is that one. */
  current: string;
  disabled: boolean;
  onCommit: (next: T) => Promise<string | undefined>;
  /** Puts the drafts back to what the code says. */
  onSync: () => void;
}) {
  const [shown, setShown] = useState(current);
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  // What was written last, until the code is read again with it: not written twice.
  const [sent, setSent] = useState<string>();
  // The key of the write on its way, set in the same event: two commits of one key press see each
  // other, and the value on its way given again meanwhile is not written twice.
  const flying = useRef<string | undefined>(undefined);
  const queued = useRef<Write<T> | undefined>(undefined);
  if (current !== shown) {
    setShown(current);
    setError(undefined);
    setSent(undefined);
    onSync();
  }
  const write = async (first: Write<T>) => {
    flying.current = first.key;
    setBusy(true);
    let now: Write<T> | undefined = first;
    let written: string | undefined;
    try {
      while (now !== undefined) {
        try {
          const why = await now.onCommit(now.next);
          setError(why);
          if (why === undefined) {
            setSent(now.key);
            written = now.key;
          }
        } catch (failure) {
          console.error(failure);
          setError(writeFailed());
        }
        const after: Write<T> | undefined = queued.current;
        queued.current = undefined;
        // Against what the code holds now: the last written, else what it said before.
        now = after && after.key !== (written ?? current) ? after : undefined;
        if (now) flying.current = now.key;
      }
    } finally {
      flying.current = undefined;
      setBusy(false);
    }
  };
  /**
   * Writes `next`, unless there is nothing to write; after the write on its way, if one is. Says
   * whether it is written, now or then.
   */
  const commit = (next: T | undefined, key = JSON.stringify(next)) => {
    if (disabled || next === undefined) return false;
    // Against what the code will hold, not what it held: given back to what the code said while
    // another is written, it is written after it.
    if (flying.current !== undefined) {
      const again = key === flying.current;
      queued.current = again ? undefined : { next, key, onCommit };
      return !again;
    }
    // Written, and not read again yet: the code holds it.
    if (key === (sent ?? current)) return false;
    void write({ next, key, onCommit });
    return true;
  };
  const putBack = () => {
    queued.current = undefined;
    setError(undefined);
    onSync();
  };
  /** What says the state of the field to whoever is in it. */
  const fieldProps = (id: string, hasHint: boolean) => {
    const describedBy = [hasHint && `${id}-hint`, error && `${id}-error`].filter(Boolean).join(" ");
    return {
      // While it is written: read only, not disabled, so that it keeps the focus.
      readOnly: busy,
      "aria-busy": busy || undefined,
      "aria-invalid": error ? true : undefined,
      "aria-describedby": describedBy || undefined,
    };
  };
  return { busy, error, setError, commit, putBack, fieldProps };
}

/**
 * A choice written in the code when it changes: it shows at once, and until the code reads it.
 * One chosen while another is written is written after it, the last one only.
 */
export function usePendingChoice<Value extends string | boolean>(
  value: Value,
  onChange: (next: Value) => Promise<string | undefined>,
) {
  const [pending, setPending] = useState<Value>();
  const [writing, setWriting] = useState(false);
  const [error, setError] = useState<string>();
  const [shown, setShown] = useState(value);
  // The choice on its way: chosen again meanwhile, it is not written twice.
  const flying = useRef<Value | undefined>(undefined);
  const queued = useRef<Value | undefined>(undefined);
  // The code reads the choice again: it shows what the code says from then on. Not when the edit
  // lands, a reading before the code has it, or the choice would flip back for a moment; nor
  // while another choice is written.
  if (value !== shown) {
    setShown(value);
    setError(undefined);
    if (!writing) setPending(undefined);
  }
  const write = async (first: Value) => {
    flying.current = first;
    setWriting(true);
    let now: Value | undefined = first;
    while (now !== undefined) {
      let why: string | undefined;
      try {
        why = await onChange(now);
      } catch (failure) {
        console.error(failure);
        why = writeFailed();
      }
      now = queued.current;
      queued.current = undefined;
      flying.current = now;
      if (why !== undefined) {
        setError(why);
        if (now === undefined) setPending(undefined);
      }
    }
    setWriting(false);
  };
  const choose = (next: Value) => {
    if (next === (pending ?? value)) return;
    setPending(next);
    setError(undefined);
    if (flying.current === undefined) void write(next);
    else queued.current = next === flying.current ? undefined : next;
  };
  return { choice: pending ?? value, error, choose };
}

/** The keys that move the choice of a closed select, at each key on Windows. */
const BROWSING = new Set([
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "Home",
  "End",
  "PageUp",
  "PageDown",
]);

/**
 * How long the keys rest on a choice of a closed select before it is written. The choices passed
 * on the way are not written: each would be a change of the code (test of 2026-12-13, J17).
 */
export const RESTED_MS = 500;

/**
 * The handlers of a select of the system whose choice is written: a pick in its list writes it
 * at once (`write` true); the keys that move the choice of the closed select show it, written
 * once they rest on it, on Entrée, or when the select is left, whichever comes first. A key that
 * moves nothing changes nothing.
 */
export function useSelectChoice(onPick: (value: string, write: boolean) => void) {
  const browsing = useRef(false);
  // The choice the keys moved to, written once they rest on it; and what the rest wrote, which
  // leaving the select does not write again.
  const resting = useRef<ReturnType<typeof setTimeout>>(undefined);
  const rested = useRef<string>(undefined);
  // The rest ends after a render: it writes with the callback of the latest one.
  const latest = useRef(onPick);
  useLayoutEffect(() => {
    latest.current = onPick;
  });
  useEffect(() => () => clearTimeout(resting.current), []);
  const stopResting = () => {
    clearTimeout(resting.current);
    resting.current = undefined;
    rested.current = undefined;
  };
  return {
    onKeyDown: (event: React.KeyboardEvent<HTMLSelectElement>) => {
      if (event.key === "Enter") {
        event.preventDefault();
        browsing.current = false;
        stopResting();
        onPick(event.currentTarget.value, true);
        return;
      }
      // A letter goes to the option it starts; a space or Alt opens the list.
      browsing.current =
        !event.altKey && (BROWSING.has(event.key) || (event.key.length === 1 && event.key !== " "));
      // Only the change the key makes itself, at once in its default action: after a key that
      // moves nothing (the last option, a letter no option starts) or that opens the list (an
      // arrow on macOS), a pick in the list, or with the mouse, is written.
      if (browsing.current) {
        setTimeout(() => {
          browsing.current = false;
        });
      }
    },
    onPointerDown: () => {
      browsing.current = false;
    },
    onChange: (event: React.ChangeEvent<HTMLSelectElement>) => {
      const write = !browsing.current;
      browsing.current = false;
      const { value } = event.target;
      stopResting();
      onPick(value, write);
      if (!write) {
        resting.current = setTimeout(() => {
          resting.current = undefined;
          rested.current = value;
          latest.current(value, true);
        }, RESTED_MS);
      }
    },
    onBlur: (event: React.FocusEvent<HTMLSelectElement>) => {
      browsing.current = false;
      const { value } = event.currentTarget;
      const written = resting.current === undefined && rested.current === value;
      stopResting();
      if (!written) onPick(value, true);
    },
  };
}

/**
 * A choice in a list of the system, written in the code: picked in the list, it is written at
 * once; the arrow keys of the closed list move it, written once they rest on it, on Entrée, or
 * when the list is left. It shows until the code reads it, and a value written outside the list shows as it is.
 */
export function ChoiceSelect({
  label,
  value,
  options,
  disabled,
  className,
  hideLabel = false,
  title,
  tone,
  onChoose,
}: {
  label: string;
  /** What the code says; undefined when it says nothing. */
  value: string | undefined;
  options: readonly string[];
  disabled: boolean;
  className?: string;
  /** Its label for a screen reader only: the select says enough where it stands. */
  hideLabel?: boolean;
  title?: string;
  /** The classes of the text of a choice: a method in its colour (P15). */
  tone?: (choice: string) => string | undefined;
  onChoose: (next: string) => Promise<string | undefined>;
}) {
  const id = useId();
  const { choice, error, choose } = usePendingChoice(value ?? "", onChoose);
  // Moved to with the keys, not written yet.
  const [browsed, setBrowsed] = useState<string>();
  const select = useSelectChoice((next, written) => {
    if (!written) {
      setBrowsed(next);
      return;
    }
    setBrowsed(undefined);
    if (next !== "") choose(next);
  });
  return (
    <div className="flex flex-col gap-1" data-invalid={error ? true : undefined}>
      <label
        htmlFor={id}
        className={cn("text-xs font-medium text-muted-foreground", hideLabel && "sr-only")}
      >
        {label}
      </label>
      <Select
        id={id}
        value={browsed ?? choice}
        disabled={disabled}
        title={title}
        className={tone?.(browsed ?? choice)}
        wrapperClassName={className}
        aria-describedby={error ? `${id}-error` : undefined}
        {...select}
      >
        {value === undefined && <option value="">—</option>}
        {value !== undefined && !options.includes(value) && <option>{value}</option>}
        {options.map((option) => (
          <option key={option}>{option}</option>
        ))}
      </Select>
      <FieldError id={`${id}-error`} className="text-xs">
        {error}
      </FieldError>
    </div>
  );
}

/**
 * A setting written in a field: it is written in the code when the field is left or on Entrée,
 * and says there why it could not be; Échap puts back what the code says. A new value from the
 * code puts the field back, in the same input, which keeps the focus.
 */
export function SettingField({
  label,
  value,
  asCode,
  placeholder,
  hint,
  mono = false,
  inputMode,
  stepper,
  disabled,
  onCommit,
}: {
  label: string;
  /** What the code says, as the drawer reads it; undefined when it is not said that way. */
  value: string | undefined;
  /**
   * The setting as written, when it is written in another form (a constant, a template): said
   * under the field, which starts empty.
   */
  asCode?: string | undefined;
  /** What applies when the code says nothing. */
  placeholder?: string;
  hint?: ReactNode;
  mono?: boolean;
  inputMode?: "numeric" | "text";
  /**
   * A count (P15): − and + beside the field, which write at once, the names of the two buttons
   * given. − stops at `min`; neither moves a setting written as code, nor what is no count.
   */
  stepper?: { min: number; less: string; more: string };
  disabled: boolean;
  onCommit: (next: string) => Promise<string | undefined>;
}) {
  const { t } = useTranslation("parts");
  const id = useId();
  const written = value === undefined ? asCode : undefined;
  // A setting written as code starts empty: what is typed is a value of its own.
  const current = value ?? "";
  const [draft, setDraft] = useState(current);
  const { error, setError, commit, putBack, fieldProps } = useCommit<string>({
    current: current.trim(),
    disabled,
    onCommit,
    onSync: () => setDraft(current),
  });
  const hasHint = written !== undefined || hint !== undefined;
  // What − and + start from: the count typed, else the one that applies when the code says none.
  const counted =
    draft.trim() === ""
      ? written === undefined && placeholder !== undefined
        ? integer(placeholder)
        : Number.NaN
      : integer(draft.trim());
  const step = (by: number) => {
    const next = String(counted + by);
    setDraft(next);
    setError(undefined);
    commit(next, next);
  };
  const input = (
    <Input
      id={id}
      value={draft}
      placeholder={value === undefined && asCode === undefined ? placeholder : undefined}
      inputMode={inputMode}
      disabled={disabled}
      {...fieldProps(id, hasHint)}
      className={cn(mono && "font-mono", stepper && "w-20 text-center")}
      onChange={(event) => {
        setDraft(event.target.value);
        setError(undefined);
      }}
      onBlur={() => commit(draft.trim(), draft.trim())}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          commit(draft.trim(), draft.trim());
        } else if (event.key === "Escape" && draft !== current) {
          // The first Échap puts the field back; the next closes the drawer.
          event.preventDefault();
          event.stopPropagation();
          putBack();
        }
      }}
    />
  );
  return (
    <Field data-invalid={error ? true : undefined} className="gap-1">
      <FieldLabel htmlFor={id} className="text-xs text-muted-foreground">
        {label}
      </FieldLabel>
      {stepper ? (
        <div className="flex items-center gap-1">
          <IconButton
            label={stepper.less}
            variant="outline"
            size="icon"
            disabled={disabled || !Number.isInteger(counted) || counted - 1 < stepper.min}
            onClick={() => step(-1)}
          >
            <Minus />
          </IconButton>
          {input}
          <IconButton
            label={stepper.more}
            variant="outline"
            size="icon"
            disabled={disabled || !Number.isInteger(counted)}
            onClick={() => step(1)}
          >
            <Plus />
          </IconButton>
        </div>
      ) : (
        input
      )}
      {hasHint && (
        <FieldDescription id={`${id}-hint`} className="text-xs">
          {written !== undefined && writtenInCode(written, t("inCode.replaces"))}
          {written !== undefined && hint !== undefined && " "}
          {hint}
        </FieldDescription>
      )}
      <FieldError id={`${id}-error`} className="text-xs">
        {error}
      </FieldError>
    </Field>
  );
}

/** A duration's props: those of a field of text, which shows one the engine would not read. */
type DurationProps = Omit<Parameters<typeof SettingField>[0], "mono" | "inputMode" | "stepper">;

/**
 * A duration in a drawer (P15): a number and its unit side by side, the field named by `label`
 * and its unit « label : unité ». A duration written in the code that the engine would not read
 * shows as it is, in a field of text.
 */
export function DurationField(props: DurationProps) {
  const written = props.value?.trim() ?? "";
  if (written !== "" && !DURATION.test(written)) return <SettingField {...props} mono />;
  return <NumberAndUnit {...props} />;
}

function NumberAndUnit({
  label,
  value,
  asCode,
  placeholder,
  hint,
  disabled,
  onCommit,
}: DurationProps) {
  const { t } = useTranslation("parts");
  const id = useId();
  const written = value === undefined ? asCode : undefined;
  const current = value?.trim() ?? "";
  // What applies when the code says nothing, read the same way: the number is its placeholder,
  // and its unit the one offered first.
  const fallback = placeholder === undefined ? null : DURATION.exec(placeholder);
  const read = () => {
    const parts = DURATION.exec(current);
    return parts
      ? { number: parts[1]!, unit: parts[2]! }
      : { number: "", unit: fallback?.[2] ?? "s" };
  };
  const [drafts, setDrafts] = useState(read);
  const { error, setError, commit, putBack, fieldProps } = useCommit<string>({
    current,
    disabled,
    onCommit,
    onSync: () => setDrafts(read()),
  });
  const write = (next: { number: string; unit: string }) => {
    const duration = durationOf(next.number, next.unit);
    commit(duration, duration);
  };
  const changed = () => {
    const shown = read();
    return drafts.number !== shown.number || drafts.unit !== shown.unit;
  };
  // The first Échap puts the field back; the next closes the drawer.
  const escape = (event: React.KeyboardEvent) => {
    if (event.key !== "Escape" || !changed()) return false;
    event.preventDefault();
    event.stopPropagation();
    putBack();
    return true;
  };
  const select = useSelectChoice((unit, written) => {
    const next = { ...drafts, unit };
    setDrafts(next);
    setError(undefined);
    if (written) write(next);
  });
  const hasHint = written !== undefined || hint !== undefined;
  const field = fieldProps(id, hasHint);
  return (
    <Field data-invalid={error ? true : undefined} className="gap-1">
      <FieldLabel htmlFor={id} className="text-xs text-muted-foreground">
        {label}
      </FieldLabel>
      <div className="flex items-center gap-2">
        <Input
          id={id}
          value={drafts.number}
          placeholder={
            value === undefined && asCode === undefined ? (fallback?.[1] ?? placeholder) : undefined
          }
          inputMode="decimal"
          disabled={disabled}
          {...field}
          className="w-24 font-mono"
          onChange={(event) => {
            setDrafts({ ...drafts, number: event.target.value });
            setError(undefined);
          }}
          onBlur={() => write(drafts)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              write(drafts);
            } else escape(event);
          }}
        />
        <Select
          aria-label={t("settings.unit", { name: label })}
          value={drafts.unit}
          disabled={disabled}
          wrapperClassName="w-24 shrink-0"
          aria-invalid={field["aria-invalid"]}
          aria-describedby={error ? `${id}-error` : undefined}
          {...select}
          onKeyDown={(event) => {
            if (!escape(event)) select.onKeyDown(event);
          }}
        >
          {UNITS.map((unit) => (
            <option key={unit.value} value={unit.value}>
              {unit.label}
            </option>
          ))}
        </Select>
      </div>
      {hasHint && (
        <FieldDescription id={`${id}-hint`} className="text-xs">
          {written !== undefined && writtenInCode(written, t("inCode.replaces"))}
          {written !== undefined && hint !== undefined && " "}
          {hint}
        </FieldDescription>
      )}
      <FieldError id={`${id}-error`} className="text-xs">
        {error}
      </FieldError>
    </Field>
  );
}

/**
 * A choice between two, written in the code when it changes: the choice shows at once, and until
 * the code reads it.
 */
export function SettingChoice<Value extends string>({
  label,
  value,
  options,
  disabled,
  onChange,
}: {
  label: string;
  value: Value;
  options: { value: Value; label: string }[];
  disabled: boolean;
  onChange: (next: Value) => Promise<string | undefined>;
}) {
  const id = useId();
  const { choice, error, choose } = usePendingChoice(value, onChange);
  return (
    // Not a Field: it stretches what it holds, and the choice keeps the width of its options.
    <div data-invalid={error ? true : undefined} className="flex flex-col gap-1">
      <span aria-hidden className="text-xs font-medium text-muted-foreground">
        {label}
      </span>
      <Segmented
        label={label}
        size="sm"
        value={choice}
        options={options}
        disabled={disabled}
        aria-describedby={error ? `${id}-error` : undefined}
        className="self-start"
        onChange={choose}
      />
      <FieldError id={`${id}-error`} className="text-xs">
        {error}
      </FieldError>
    </div>
  );
}

/** A number as typed: digits only, or NaN, which the writer refuses with its reason. */
export const integer = (text: string) => (/^\d+$/.test(text) ? Number(text) : Number.NaN);

/**
 * The settings a part has, as fields of its drawer; none for a part whose settings are not
 * written here (a block, an emission, code).
 */
export function PartSettings({
  node,
  part,
  disabled,
  onEdit,
}: {
  node: OutlineNode;
  /** How its edits name it. */
  part: PartAt;
  disabled: boolean;
  onEdit: MakeEdit;
}) {
  const { t } = useTranslation("parts");
  const named = renamable(node);
  return (
    <>
      <Settings node={node} part={part} disabled={disabled} onEdit={onEdit} />
      {named && (
        <SettingField
          label={t("settings.identifier")}
          value={node.key}
          mono
          hint={t("settings.identifierHint")}
          disabled={disabled}
          onCommit={(name) => onEdit({ kind: "rename", ...part, name })}
        />
      )}
    </>
  );
}

/** The settings of a part, its name aside. */
function Settings({
  node,
  part,
  disabled,
  onEdit,
}: {
  node: OutlineNode;
  part: PartAt;
  disabled: boolean;
  onEdit: MakeEdit;
}) {
  const { t } = useTranslation("parts");
  switch (node.kind) {
    case "step": {
      if (node.calls) {
        return <p className="text-sm text-muted-foreground">{t("settings.ofFunction")}</p>;
      }
      const skips = node.skipWith !== undefined;
      return (
        <div className="flex flex-col gap-4">
          <SettingField
            label={t("settings.attempts")}
            value={node.attempts === undefined ? undefined : String(node.attempts)}
            asCode={node.asCode?.attempts}
            placeholder="1"
            inputMode="numeric"
            stepper={{ min: 1, less: t("settings.fewer"), more: t("settings.more") }}
            hint={t("settings.attemptsHint")}
            disabled={disabled}
            onCommit={(next) =>
              onEdit({
                kind: "attempts",
                ...part,
                attempts: next === "" ? undefined : integer(next),
              })
            }
          />
          <DurationField
            label={t("settings.backoff")}
            value={node.backoff}
            asCode={node.asCode?.backoff}
            placeholder="1s"
            hint={t("settings.backoffHint")}
            disabled={disabled}
            onCommit={(next) =>
              onEdit({ kind: "backoff", ...part, backoff: next === "" ? undefined : next })
            }
          />
          <SettingChoice
            label={t("settings.onFailure")}
            value={skips ? "skip" : "stop"}
            options={[
              { value: "stop", label: t("settings.stop") },
              { value: "skip", label: t("settings.goOn") },
            ]}
            disabled={disabled}
            onChange={(next) =>
              onEdit({
                kind: "on-failure",
                ...part,
                skipWith: next === "skip" ? "null" : undefined,
              })
            }
          />
          {skips && (
            <SettingField
              label={t("settings.skipWith")}
              value={node.skipWith}
              mono
              hint={t("settings.skipWithHint")}
              disabled={disabled}
              onCommit={(next) => onEdit({ kind: "on-failure", ...part, skipWith: next })}
            />
          )}
        </div>
      );
    }
    case "sleep":
      return (
        <DurationField
          label={t("settings.duration")}
          value={node.duration}
          asCode={node.asCode?.duration}
          disabled={disabled}
          onCommit={(next) => onEdit({ kind: "duration", ...part, duration: next })}
        />
      );
    case "wait": {
      const absent = node.timeout === undefined && node.asCode?.timeout === undefined;
      return (
        <DurationField
          label={t("settings.timeout")}
          value={node.timeout}
          asCode={node.asCode?.timeout}
          placeholder={t("settings.noTimeout")}
          hint={t(absent ? "settings.timeoutHintAbsent" : "settings.timeoutHint")}
          disabled={disabled}
          onCommit={(next) =>
            onEdit({ kind: "timeout", ...part, timeout: next === "" ? undefined : next })
          }
        />
      );
    }
    case "fail":
      return (
        <div className="flex flex-col gap-4">
          <SettingField
            label={t("fail.code")}
            value={node.status === undefined ? undefined : String(node.status)}
            asCode={node.asCode?.status}
            inputMode="numeric"
            hint={t("fail.statusHint")}
            disabled={disabled}
            // Only the status: the message stays as the code writes it.
            onCommit={(next) => onEdit({ kind: "failure", ...part, status: integer(next) })}
          />
          <SettingField
            label={t("fail.message")}
            value={node.message}
            asCode={node.asCode?.message}
            disabled={disabled}
            onCommit={(next) => onEdit({ kind: "failure", ...part, message: next })}
          />
        </div>
      );
    case "rollback":
      return (
        <SettingChoice
          label={t("settings.scope")}
          value={node.scope}
          options={[
            { value: "block", label: t("settings.block") },
            { value: "run", label: t("settings.run") },
          ]}
          disabled={disabled}
          onChange={(scope) => onEdit({ kind: "scope", ...part, scope })}
        />
      );
    default:
      return null;
  }
}

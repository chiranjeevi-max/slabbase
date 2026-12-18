import { useEffect, useRef, useState } from "react";
import type { Column, Value } from "../bindings";
import { RelationField, useParent } from "./RelationField";
import { useStore } from "../store";
import {
  cellText,
  inputText,
  isComputedColumn,
  isNumericColumn,
  parseInput,
  valueText,
} from "../types";

interface FieldInputProps {
  column: Column;
  value: Value | null | undefined;
  onCommit: (value: Value) => Promise<boolean>;
  onCancel?: () => void;
  compact?: boolean;
  autoFocus?: boolean;
  multiline?: boolean;
  onEdit?: () => void;
}

export function FieldInput({
  column,
  value,
  onCommit,
  onCancel,
  compact = false,
  autoFocus = false,
  multiline = false,
  onEdit,
}: FieldInputProps) {
  const stored = inputText(column, value);
  const [text, setText] = useState(stored);
  // A previous save can refresh the bundle while the next edit is in progress.
  const editing = useRef(false);
  const attempt = useRef(0);
  const cancelling = useRef(false);
  const [invalid, setInvalid] = useState(false);
  const edit = (next: string) => {
    editing.current = true;
    setText(next);
    setInvalid(false);
    onEdit?.();
  };
  const inputRef = useRef<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(null);

  useEffect(() => {
    if (!editing.current) setText(stored);
  }, [stored]);

  const parent = useParent(column);
  if (parent) {
    return <RelationField table={parent} column={column} value={value} autoFocus={autoFocus}
      onCommit={onCommit} onEdit={onEdit} onCancel={onCancel} />;
  }

  if (isComputedColumn(column)) {
    const numeric = value && typeof value === "object" && ("Integer" in value || "Decimal" in value || "Currency" in value);
    const display = compact || numeric ? cellText(value) : valueText(value);
    return (
      <ComputedValue display={display} numeric={Boolean(numeric)} hint={columnHint(column)} />
    );
  }

  const commit = async () => {
    if (cancelling.current) return;
    if (!editing.current || text === stored) {
      editing.current = false;
      onCancel?.();
      return;
    }
    const parsed = parseInput(column, text);
    if (parsed === null) {
      useStore.getState().notify("error", `${column.name} expects a valid ${column.ty.kind} value`);
      setInvalid(true);
      return;
    }
    editing.current = false;
    const token = ++attempt.current;
    const ok = await onCommit(parsed);
    if (!ok && !editing.current && token === attempt.current) setText(stored);
  };

  const cancel = () => {
    // blur dispatches synchronously, before React applies the restored value.
    cancelling.current = true;
    editing.current = false;
    setText(stored);
    setInvalid(false);
    inputRef.current?.blur();
    cancelling.current = false;
    onCancel?.();
  };

  const handleKeyDown = (event: React.KeyboardEvent) => {
    // IME composition owns Enter until compositionend. Committing here would
    // close the editor mid-word for Japanese, Chinese, Korean, and Vietnamese
    // input methods.
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Enter") {
      event.preventDefault();
      inputRef.current?.blur();
      if (column.ty.kind === "select") onCancel?.();
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      cancel();
    }
  };

  const handleTextareaKeyDown = (event: React.KeyboardEvent) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      cancel();
    } else if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      inputRef.current?.blur();
    }
  };

  if (column.ty.kind === "select") {
    return (
      <select
        ref={inputRef as React.RefObject<HTMLSelectElement>}
        className={`field-input field-select ${compact ? "compact" : ""} ${
          text === "" ? "is-empty" : ""
        }`}
        value={text}
        autoFocus={autoFocus}
        aria-label={column.name}
        onChange={(event) => {
          const next = event.target.value;
          setText(next);
          if (next === "") {
            void onCommit("Null");
            return;
          }
          const parsed = parseInput(column, next);
          if (parsed !== null) void onCommit(parsed);
        }}
        onKeyDown={handleKeyDown}
      >
        <option value="">—</option>
        {column.ty.options.map((option) => (
          <option key={option} value={option}>
            {option}
          </option>
        ))}
      </select>
    );
  }

  if (column.ty.kind === "boolean") {
    const checked = value !== null && value !== undefined && typeof value === "object" && "Boolean" in value
      ? value.Boolean
      : false;
    return (
      <label className={`field-check ${compact ? "compact" : ""}`}>
        <input
          type="checkbox"
          aria-label={column.name}
          checked={checked}
          onChange={(event) => {
            void onCommit({ Boolean: event.target.checked });
          }}
        />
        <span>{checked ? "Yes" : "No"}</span>
      </label>
    );
  }

  if (multiline && column.ty.kind === "text") {
    return (
      <textarea
        ref={inputRef as React.RefObject<HTMLTextAreaElement>}
        className={`field-input field-textarea`}
        rows={3}
        value={text}
        autoFocus={autoFocus}
        aria-label={column.name}
        dir="auto"
        spellCheck={false}
        onChange={(event) => edit(event.target.value)}
        onBlur={() => void commit()}
        onKeyDown={handleTextareaKeyDown}
      />
    );
  }

  const type =
    column.ty.kind === "date"
      ? compact
        ? "text"
        : "date"
      : "text";
  return (
    <span
      className={`field-shell ${compact ? "compact" : ""} ${
        column.ty.kind === "currency" && !compact ? "has-suffix" : ""
      }`}
    >
      <input
        ref={inputRef as React.RefObject<HTMLInputElement>}
        className={`field-input ${compact ? "compact" : ""} ${
          isNumericColumn(column) ? "numeric" : ""
        }`}
        type={type}
        aria-invalid={invalid}
        title={invalid ? "Enter a valid " + column.ty.kind + " value" : undefined}
        inputMode={isNumericColumn(column) ? "decimal" : undefined}
        value={text}
        autoFocus={autoFocus}
        aria-label={column.name}
        dir="auto"
        placeholder={
          column.ty.kind === "timestamp"
            ? "YYYY-MM-DDTHH:MM:SSZ"
            : column.ty.kind === "currency"
              ? "0.00"
              : undefined
        }
        onChange={(event) => edit(event.target.value)}
        onBlur={() => void commit()}
        onKeyDown={handleKeyDown}
      />
      {column.ty.kind === "currency" && !compact && (
        <span className="field-suffix">{currencyLabel(column)}</span>
      )}
    </span>
  );
}

function ComputedValue({ display, numeric, hint }: { display: string; numeric: boolean; hint: string }) {
  const [previous, setPrevious] = useState(display);
  const [changed, setChanged] = useState(false);
  if (display !== previous) {
    setPrevious(display);
    setChanged(true);
  }
  return (
    <div className={`field-value readonly ${numeric ? "numeric" : ""}`} title={hint}>
      {display === "" ? <span className="dash">—</span> : display}
      {changed && (
        <span key={display} className="calculation-flash" aria-hidden="true"
          onAnimationEnd={() => setChanged(false)} />
      )}
    </div>
  );
}

function currencyLabel(column: Column): string {
  return column.ty.kind === "currency" ? column.ty.currency : "USD";
}

function columnHint(column: Column): string {
  return column.ty.kind === "formula" ? column.ty.expression : "Rollup";
}

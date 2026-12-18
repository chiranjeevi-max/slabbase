import { useEffect, useState } from "react";
import { RelationField, useParent } from "./RelationField";
import type { Column, Value } from "../bindings";
import {
  columnTypeLabel,
  defaultValue,
  isComputedColumn,
  isMultilineField,
  isNumericColumn,
  parseInput,
} from "../types";

export function currencyFor(column: Column): string {
  return column.ty.kind === "currency" ? column.ty.currency : "USD";
}

export function fallbackValue(column: Column): Value {
  if (column.default !== null && column.default !== undefined) return column.default;
  switch (column.ty.kind) {
    case "text":
      return { Text: "" };
    case "integer":
      return { Integer: 0 };
    case "decimal":
      return { Decimal: "0.00" };
    case "currency":
      return { Currency: { currency: column.ty.currency, amount: "0.00" } };
    case "boolean":
      return { Boolean: false };
    case "date":
      return { Date: formatTodayIso() };
    case "timestamp":
      return { Timestamp: new Date().toISOString() };
    case "select":
      return column.ty.options[0] ? { Select: column.ty.options[0] } : "Null";
    case "attachmentRef":
      return "Null";
    default:
      return defaultValue(column);
  }
}

function formatTodayIso(): string {
  const now = new Date();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${now.getFullYear()}-${month}-${day}`;
}

export interface DraftFieldProps {
  column: Column;
  value: Value | null;
  onChange: (value: Value) => void;
  invalidText?: string;
  onInvalid: (text: string | null) => void;
}

export function DraftField({ column, value, onChange, invalidText, onInvalid }: DraftFieldProps) {
  const [text, setText] = useState(() => textFor(column, value));

  useEffect(() => {
    setText(textFor(column, value));
  }, [column, value]);

  const parent = useParent(column);
  if (parent) return <RelationField table={parent} column={column} value={value}
    onCommit={onChange} onInvalid={onInvalid} invalidText={invalidText} />;
  if (isComputedColumn(column)) return null;
  if (column.ty.kind === "boolean") {
    const checked =
      value !== null && typeof value === "object" && "Boolean" in value ? value.Boolean : false;
    return (
      <label className="draft-check">
        <input
          type="checkbox"
          checked={checked}
          onChange={(event) => onChange({ Boolean: event.target.checked })}
        />
        <span>{checked ? "Yes" : "No"}</span>
      </label>
    );
  }
  if (column.ty.kind === "select") {
    const current =
      value !== null && typeof value === "object" && "Select" in value ? value.Select : "";
    return (
      <select
        className={`field-input field-select ${current === "" ? "is-empty" : ""}`}
        value={current}
        aria-label={column.name}
        onChange={(event) =>
          onChange(event.target.value === "" ? "Null" : { Select: event.target.value })
        }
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
  if (isMultilineField(column)) {
    return (
      <textarea
        className="field-input field-textarea"
        rows={3}
        value={text}
        aria-label={column.name}
        spellCheck={false}
        onChange={(event) => {
          const next = event.target.value;
          setText(next);
          const parsed = parseInput(column, next);
          if (parsed !== null) onChange(parsed);
          else onInvalid(next);
        }}
        onBlur={() => setText(textFor(column, value))}
      />
    );
  }
  const type = column.ty.kind === "date" ? "date" : "text";
  return (
    <span className={`field-shell ${column.ty.kind === "currency" ? "has-suffix" : ""}`}>
      <input
        className={`field-input ${isNumericColumn(column) ? "numeric" : ""}`}
        type={type}
        inputMode={isNumericColumn(column) ? "decimal" : undefined}
        value={invalidText ?? text}
        aria-invalid={invalidText !== undefined}
        dir="auto"
        aria-label={column.name}
        placeholder={column.ty.kind === "timestamp" ? "YYYY-MM-DDTHH:MM:SSZ" : undefined}
        onChange={(event) => {
          const next = event.target.value;
          setText(next);
          const parsed = parseInput(column, next);
          if (parsed !== null) onChange(parsed);
          else onInvalid(next);
        }}
        onBlur={() => setText(textFor(column, value))}
      />
      {invalidText !== undefined && <small role="alert">Enter a whole number.</small>}
      {column.ty.kind === "currency" && (
        <span className="field-suffix">{currencyFor(column)}</span>
      )}
    </span>
  );
}

export function DraftFieldLabel({ column }: { column: Column }) {
  const parent = useParent(column);
  return (
    <span className="field-label">
      {column.name}
      <span className="field-type">{parent ? "Linked record" : columnTypeLabel(column.ty)}</span>
    </span>
  );
}

function textFor(column: Column, value: Value | null): string {
  if (value === null || value === "Null") {
    if (column.ty.kind === "date") return formatTodayIso();
    return "";
  }
  if (typeof value === "string") return "";
  if ("Text" in value) return value.Text;
  if ("Integer" in value) return String(value.Integer);
  if ("Decimal" in value) return value.Decimal;
  if ("Currency" in value) return value.Currency.amount;
  if ("Date" in value) return value.Date;
  if ("Timestamp" in value) return value.Timestamp;
  if ("Select" in value) return value.Select;
  if ("Boolean" in value) return value.Boolean ? "true" : "false";
  if ("AttachmentRef" in value) return value.AttachmentRef;
  return "";
}

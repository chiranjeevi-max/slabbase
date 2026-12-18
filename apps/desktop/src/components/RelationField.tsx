import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { api, frameRecords } from "../api";
import type { Column, Cursor, Record as Row, Table, Value } from "../bindings";
import { valueText, titleColumn } from "../types";
import { useStore } from "../store";

export function useParent(column: Column) {
  return useStore(({ schema }) => {
    const relation = schema?.relations.find(
      (item) => item.child_table === column.table && item.child_column === column.name,
    );
    return schema?.tables.find((table) => table.name === relation?.parent_table);
  });
}

function label(table: Table, row: Row) {
  const column = titleColumn(table);
  const title = column && valueText(row.values[column.name]);
  return title ? title + " · #" + row.id : "#" + row.id;
}

interface Props {
  table: Table;
  column: Column;
  value: Value | null | undefined;
  onCommit: (value: Value) => void | Promise<boolean>;
  onCancel?: () => void;
  onEdit?: () => void;
  onInvalid?: (text: string | null) => void;
  invalidText?: string;
  autoFocus?: boolean;
}

export function RelationField({
  table,
  column,
  value,
  onCommit,
  onCancel,
  onEdit,
  onInvalid,
  invalidText,
  autoFocus,
}: Props) {
  const id = value && typeof value === "object" && "Integer" in value ? value.Integer : null;
  const cancelling = useRef(false);
  const lookup = useRef<Promise<Row> | null>(null);
  const pendingCommit = useRef(0);
  useLayoutEffect(() => () => { pendingCommit.current++; }, [table.name, id]);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const listId = useId();
  const [current, setCurrent] = useState<Row | null>(null);
  const [open, setOpen] = useState(false);
  const [text, setText] = useState<string | null>(invalidText ?? null);
  const [highlight, setIndex] = useState<number | null>(null);
  const [cursor, setCursor] = useState<Cursor | null>(null);
  const [page, setPage] = useState<{ rows: Row[]; next: Cursor | null } | null>(null);
  const [error, setError] = useState("");
  const [invalid, setInvalid] = useState(invalidText !== undefined);
  const term = text?.trim() ?? "";
  const direct = /^#?\d+$/.test(term) ? Number(term.replace("#", "")) : null;
  const malformed = direct !== null && (!Number.isSafeInteger(direct) || direct < 1);
  const display = id === null ? "" : current?.id === id ? label(table, current) : "#" + id;

  useEffect(() => {
    let active = true;
    if (id === null) setCurrent(null);
    else {
      void api
        .readRecord(table.name, id)
        .then((row) => {
          if (active) setCurrent(row);
        })
        .catch(() => {
          /* The stored ID remains readable if lookup fails. */
        });
    }
    return () => {
      active = false;
    };
  }, [id, table]);

  useEffect(() => {
    if (!open) return;
    let active = true;
    setError("");
    const load = async () => {
      try {
        if (malformed) {
          setError("Check the record ID.");
          return;
        }
        if (direct !== null) {
          lookup.current = api.readRecord(table.name, direct);
          const row = await lookup.current;
          if (active) setPage({ rows: [row], next: null });
        } else {
          const title = titleColumn(table);
          const frame = await api.pageRows({
            table: table.name,
            cursor,
            limit: 20,
            sort: [],
            filters:
              title && term ? [{ column: title.name, op: "contains", value: { Text: term } }] : [],
            search: !title && term ? term : null,
          });
          if (active) setPage({ rows: frameRecords(frame), next: frame.next_cursor });
        }
      } catch {
        if (active)
          setError(direct === null ? "Couldn’t load records. Try again." : "Check the record ID.");
      }
    };
    const timer = window.setTimeout(() => void load(), term ? 120 : 0);
    return () => {
      active = false;
      lookup.current = null;
      window.clearTimeout(timer);
    };
  }, [open, table, term, direct, cursor, malformed]);

  useLayoutEffect(() => {
    if (!open) return;
    const position = () => {
      const rect = input.current?.getBoundingClientRect();
      const node = list.current;
      if (!node || !rect) return;
      const width = Math.min(Math.max(260, rect.width), window.innerWidth - 16);
      const above = window.innerHeight - rect.bottom < 240 && rect.top > window.innerHeight / 2;
      Object.assign(node.style, {
        width: width + "px",
        left: Math.max(8, Math.min(rect.left, window.innerWidth - width - 8)) + "px",
        top: above ? "auto" : rect.bottom + 4 + "px",
        bottom: above ? window.innerHeight - rect.top + 4 + "px" : "auto",
        maxHeight: Math.min(240, (above ? rect.top : window.innerHeight - rect.bottom) - 12) + "px",
      });
    };
    position();
    window.addEventListener("resize", position);
    window.addEventListener("scroll", position, true);
    return () => {
      window.removeEventListener("resize", position);
      window.removeEventListener("scroll", position, true);
    };
  }, [open]);

  const rows = page?.rows ?? [];
  // Until the user navigates or searches, Enter preserves the existing link.
  const index = highlight ?? rows.findIndex((row) => row.id === id);

  useEffect(() => {
    list.current?.children[index]?.scrollIntoView({ block: "nearest" });
  }, [index]);

  const reset = () => {
    pendingCommit.current++;
    setOpen(false);
    setText(null);
    setPage(null);
    setCursor(null);
    setIndex(null);
    setError("");
    setInvalid(false);
    onInvalid?.(null);
  };
  const choose = (row: Row | null) => {
    reset();
    setCurrent(row);
    void onCommit(row ? { Integer: row.id } : "Null");
  };
  const nextPage = () => {
    if (!page?.next) return;
    setCursor(page.next);
    setPage(null);
    setIndex(0);
    list.current?.scrollTo(0, 0);
  };
  const finish = () => {
    if (cancelling.current) return;
    setOpen(false);
    if (text === null) {
      setCursor(null);
      setPage(null);
      setIndex(null);
      onCancel?.();
      return;
    }
    if (term === "" && !column.required) choose(null);
    else if (direct !== null && !malformed) {
      if (rows[0]?.id === direct) return choose(rows[0]);
      // Tab may land before the debounce or while the exact lookup is running.
      const attempt = ++pendingCommit.current;
      void (lookup.current ?? api.readRecord(table.name, direct)).then(
        (row) => { if (attempt === pendingCommit.current) choose(row); },
        () => { if (attempt === pendingCommit.current) setInvalid(true); },
      );
    } else setInvalid(true);
  };

  return (
    <span className="relation-field">
      <input
        ref={input}
        className="field-input"
        autoFocus={autoFocus}
        role="combobox"
        aria-label={column.name}
        aria-expanded={open}
        aria-autocomplete="list"
        aria-controls={open ? listId : undefined}
        aria-activedescendant={open && rows[index] ? listId + "-" + index : undefined}
        aria-invalid={invalid}
        dir="auto"
        autoComplete="off"
        placeholder={table.name + " or #ID"}
        value={text ?? display}
        onFocus={(event) => {
          pendingCommit.current++;
          event.target.select();
          setOpen(true);
        }}
        onClick={() => setOpen(true)}
        onChange={(event) => {
          pendingCommit.current++;
          const next = event.target.value;
          if (next.trim() !== term || cursor) setPage(null);
          setText(next);
          setIndex(next.trim() ? 0 : null);
          setCursor(null);
          setInvalid(false);
          setError("");
          setOpen(true);
          onEdit?.();
          onInvalid?.(next);
        }}
        onBlur={finish}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            cancelling.current = true;
            reset();
            input.current?.blur();
            cancelling.current = false;
            onCancel?.();
          } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            setOpen(true);
            if (event.key === "ArrowDown" && index === rows.length - 1 && page?.next) nextPage();
            else
              setIndex(
                Math.max(0, Math.min(rows.length - 1, index + (event.key === "ArrowDown" ? 1 : -1))),
              );
          } else if (event.key === "Enter") {
            event.preventDefault();
            if (!open) setOpen(true);
            else if (text === null && (highlight === null || rows[index]?.id === id))
              input.current?.blur();
            else if (text !== null && !term && !column.required) choose(null);
            else if (rows[index]) choose(rows[index]);
            else if (direct !== null) finish();
          }
        }}
      />
      {invalid && <small role="alert">Choose a matching record or enter a valid ID.</small>}
      {open &&
        createPortal(
          <div
            ref={list}
            id={listId}
            className="relation-list"
            role="listbox"
            aria-label={table.name}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => event.stopPropagation()}
            onMouseDown={(event) => {
              event.stopPropagation();
              event.preventDefault();
            }}
          >
            {rows.map((row, i) => (
              <div
                role="option"
                key={row.id}
                id={listId + "-" + i}
                aria-selected={index === i}
                onMouseMove={() => setIndex(i)}
                onClick={() => choose(row)}
              >
                {label(table, row)}
              </div>
            ))}
            {page?.next && (
              <div role="option" aria-selected={false} onClick={nextPage}>
                More records…
              </div>
            )}
            {!rows.length && <div>{error || (page ? "No matching records" : "Searching…")}</div>}
          </div>,
          document.body,
        )}
    </span>
  );
}

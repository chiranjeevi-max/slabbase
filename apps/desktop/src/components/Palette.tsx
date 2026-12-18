import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { SearchHit } from "../bindings";
import { api, isCancelledError } from "../api";
import { useFocusTrap } from "../focus";
import { usePresence } from "../presence";
import { errorText, useStore, useUndoState } from "../store";
import { Icon } from "./Icons";

interface Command {
  id: string;
  label: string;
  hint: string;
  run: () => void;
}

export function Palette({ showTableNavigation }: { showTableNavigation: boolean }) {
  const open = useStore((state) => state.paletteOpen);
  const setOpen = useStore((state) => state.setPaletteOpen);
  const notify = useStore((state) => state.notify);
  const [query, setQuery] = useState("");
  const [result, setResult] = useState<{ term: string; hits: SearchHit[] } | null>(null);
  const searching = Boolean(query.trim() && result?.term !== query.trim());
  const hits = searching ? [] : result?.hits ?? [];
  const [index, setIndex] = useState(0);
  const dialogRef = useRef<HTMLDivElement>(null);
  const activeRowRef = useRef<HTMLButtonElement>(null);
  const presence = usePresence(open, dialogRef);
  useFocusTrap(open, dialogRef, presence.mounted);

  useLayoutEffect(() => {
    if (open || !presence.mounted) {
      setQuery("");
      setResult(null);
      setIndex(0);
    }
  }, [open, presence.mounted]);

  useEffect(() => {
    if (!open) return;
    const term = query.trim();
    if (term.length === 0) {
      setResult(null);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void api.cancelSearch().catch(() => undefined);
      api
        .search(term, 8)
        .then((results) => {
          if (!cancelled) setResult({ term, hits: results });
        })
        .catch((error) => {
          if (cancelled) return;
          setResult({ term, hits: [] });
          if (isCancelledError(error)) return;
          notify("error", errorText(error));
        });
    }, 140);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [query, open, notify]);

  const schema = useStore((state) => state.schema);
  const activeTable = useStore((state) => state.activeTable);
  const schemaSelection = useStore((state) => state.view === "schema" ? state.schemaSelection : null);
  const target = schema?.tables.some((table) => table.name === schemaSelection) ? schemaSelection : activeTable;
  const showTables = showTableNavigation || query.trim().length > 0;
  const undoState = useUndoState();
  const commands = useMemo(
    () => paletteCommands(schema, target, undoState, showTables),
    [schema, target, undoState, showTables],
  );

  useEffect(() => {
    activeRowRef.current?.scrollIntoView({ block: "nearest" });
  }, [index]);

  if (!presence.mounted) return null;

  const filtered = commands.filter((command) =>
    command.label.toLowerCase().includes(query.trim().toLowerCase()),
  );
  const total = filtered.length + hits.length;
  // Search results arrive after the query changes, so a kept index can point
  // past the new list. Clamp it rather than reset the user's place.
  const active = Math.min(index, Math.max(total - 1, 0));

  const choose = (position: number) => {
    if (position < filtered.length) {
      const command = filtered[position];
      if (command) {
        setOpen(false);
        command.run();
      }
      return;
    }
    const hit = hits[position - filtered.length];
    if (hit) {
      setOpen(false);
      void useStore.getState().jumpToRecord(hit.table, hit.row_id);
    }
  };

  return (
    <div
      className={`palette-backdrop ${presence.className}`}
      inert={presence.closing}
      onMouseDown={() => setOpen(false)}
    >
      <div
        ref={dialogRef}
        className={`palette ${presence.className}`}
        onMouseDown={(event) => event.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        data-testid="command-palette"
        tabIndex={-1}
      >
        <div className="palette-input">
          <Icon name="search" size={16} />
          <input
            autoFocus
            value={query}
            role="combobox"
            aria-label="Search records and commands"
            aria-expanded={total > 0}
            aria-controls="palette-results"
            aria-autocomplete="list"
            aria-activedescendant={total > 0 ? `palette-option-${active}` : undefined}
            placeholder="Search records or run a command…"
            onChange={(event) => {
              setQuery(event.target.value);
              setIndex(0);
            }}
            onKeyDown={(event) => {
              // WebKit delivers the composition-committing Enter after
              // compositionend, with keyCode 229 and isComposing already false.
              if (event.nativeEvent.isComposing || event.keyCode === 229) return;
              if (event.key === "Escape") {
                // The window handler closes one layer per Escape; without this
                // it would see the palette already closed and close the next.
                event.stopPropagation();
                setOpen(false);
              } else if (event.key === "ArrowDown") {
                event.preventDefault();
                setIndex(total === 0 ? 0 : (active + 1) % total);
              } else if (event.key === "ArrowUp") {
                event.preventDefault();
                setIndex(total === 0 ? 0 : (active - 1 + total) % total);
              } else if (event.key === "Enter") {
                event.preventDefault();
                choose(active);
              }
            }}
          />
          <span className="palette-esc">esc</span>
        </div>
        <span className="sr-only" role="status">
          {searching ? "Searching…" : total === 0 ? "No results" : `${total} ${total === 1 ? "result" : "results"}`}
        </span>
        <div
          className="palette-results"
          id="palette-results"
          role={total > 0 ? "listbox" : undefined}
          aria-label={total > 0 ? "Results" : undefined}
        >
          {filtered.length > 0 && (
            <div role="group" aria-labelledby="palette-group-commands">
              <span className="palette-group" id="palette-group-commands">
                Commands
              </span>
              {filtered.map((command, position) => (
                <button
                  type="button"
                  key={command.id}
                  id={`palette-option-${position}`}
                  role="option"
                  aria-selected={active === position}
                  tabIndex={-1}
                  ref={active === position ? activeRowRef : null}
                  className={`palette-row ${active === position ? "active" : ""}`}
                  onMouseMove={() => setIndex(position)}
                  onClick={() => choose(position)}
                >
                  <span>{command.label}</span>
                  <kbd>{command.hint}</kbd>
                </button>
              ))}
            </div>
          )}
          {hits.length > 0 && (
            <div role="group" aria-labelledby="palette-group-records">
              <span className="palette-group" id="palette-group-records">
                Records
              </span>
              {hits.map((hit, hitIndex) => {
                const position = filtered.length + hitIndex;
                return (
                  <button
                    type="button"
                    key={`${hit.table}-${hit.row_id}`}
                    id={`palette-option-${position}`}
                    role="option"
                    aria-selected={active === position}
                    tabIndex={-1}
                    ref={active === position ? activeRowRef : null}
                    className={`palette-row ${active === position ? "active" : ""}`}
                    onMouseMove={() => setIndex(position)}
                    onClick={() => choose(position)}
                  >
                    <span className="hit-table">{hit.table}</span>
                    <span className="hit-snippet">
                      <Highlight snippet={hit.snippet} />
                    </span>
                    <span className="hit-id">#{hit.row_id}</span>
                  </button>
                );
              })}
            </div>
          )}
          {searching && total === 0 && <div className="palette-empty">Searching…</div>}
          {!searching && total === 0 && (
            <div className="palette-empty">
              <Icon name="search" size={18} />
              <p>No records or commands match “{query}”.</p>
              <span>Try a table name, a column, or a value in a record.</span>
            </div>
          )}
        </div>
        <div className="palette-footer">
          <span>
            <kbd>↑</kbd>
            <kbd>↓</kbd> navigate
          </span>
          <span>
            <kbd>↵</kbd> open
          </span>
        </div>
      </div>
    </div>
  );
}

function paletteCommands(
  schema: ReturnType<typeof useStore.getState>["schema"],
  activeTable: string | null,
  undoState: ReturnType<typeof useStore.getState>["undoState"],
  showTableNavigation: boolean,
): Command[] {
  const state = useStore.getState();
  const tables = showTableNavigation
    ? (schema?.tables ?? []).map((table) => ({
        id: `go-${table.name}`,
        label: `Go to ${table.name}`,
        hint: table.name === activeTable ? "current" : "",
        run: () => {
          void state.selectTable(table.name);
        },
      }))
    : [];
  const hasTables = (schema?.tables.length ?? 0) > 0;
  return [
    ...(hasTables
      ? [
          {
            id: "new-record",
            label: "New record",
            hint: "⌘N",
            run: () => state.beginCreate(),
          },
        ]
      : []),
    // History outlives the tables: undoing the first table leaves none.
    ...(undoState.can_undo
      ? [
          {
            id: "undo",
            label: undoState.undo_label === "form edit" ? "Undo form edit" : "Undo last change",
            hint: "⌘Z",
            run: () => void state.undo(),
          },
        ]
      : []),
    ...(undoState.can_redo
      ? [
          {
            id: "redo",
            label: undoState.redo_label === "form edit" ? "Redo form edit" : "Redo last change",
            hint: "⇧⌘Z",
            run: () => void state.redo(),
          },
        ]
      : []),
    ...(hasTables
      ? [
          {
            id: "import",
            label: "Import CSV or JSON",
            hint: "⇧⌘I",
            run: () => state.setImportOpen(true),
          },
          {
            id: "print",
            label: "Print or export PDF",
            hint: "⌘P",
            run: () => state.setPrintOpen(true),
          },
          {
            id: "form",
            label: "Open Form Studio",
            hint: "⌘2",
            run: () => state.setView("form"),
          },
          {
            id: "inspector",
            label: "Toggle Inspector",
            hint: "⌥⌘I",
            run: () => state.toggleInspector(),
          },
        ]
      : [
          {
            id: "load-sample",
            label: "Load sample workspace",
            hint: "",
            run: () => void state.loadSample(),
          },
        ]),
    {
      id: "schema",
      label: "Open Relations & Schema",
      hint: "⌘3",
      run: () => state.setView("schema"),
    },
    {
      id: "audit",
      label: "Audit Log",
      hint: "⌘4",
      run: () => void state.openAudit(),
    },
    {
      id: "new-table",
      label: "New table",
      hint: "",
      run: () => state.openSchema("table"),
    },
    ...((schema?.tables.length ?? 0) >= 2
      ? [
          {
            id: "new-relation",
            label: "New relation",
            hint: "",
            run: () => state.openSchema("relation", activeTable ?? undefined),
          },
        ]
      : []),
    ...(activeTable && hasTables
      ? [
          {
            id: "new-column",
            label: `Add column to ${activeTable}`,
            hint: "",
            run: () => state.openSchema("column", activeTable),
          },
        ]
      : []),
    ...tables,
    {
      id: "appearance",
      label: "Appearance…",
      hint: "⌘,",
      run: () => state.setAppearanceOpen(true),
    },
  ];
}

function Highlight({ snippet }: { snippet: string }) {
  const parts = snippet.split(/(<mark>|<\/mark>)/);
  let marked = false;
  return (
    <>
      {parts.map((part, index) => {
        if (part === "<mark>") {
          marked = true;
          return null;
        }
        if (part === "</mark>") {
          marked = false;
          return null;
        }
        return marked ? <mark key={index}>{part}</mark> : <span key={index}>{part}</span>;
      })}
    </>
  );
}

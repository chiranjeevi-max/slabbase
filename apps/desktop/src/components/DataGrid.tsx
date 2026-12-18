import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";
import { save } from "@tauri-apps/plugin-dialog";
import type { Column, Table } from "../bindings";
import { api } from "../api";
import { DENSITY_ROW_HEIGHT } from "../appearance";
import { appliedFilterText, exportQuery, filterColumnFor, rowTotal, useStore } from "../store";
import { usePresence } from "../presence";
import { useMenuKeyboard } from "../focus";
import { confirmDestructive } from "../native";
import { cellText, columnTypeGlyph, isComputedColumn, isLongField, isNull, isNumericColumn } from "../types";
import { ContextMenu, type ContextMenuItem } from "./ContextMenu";
import { FieldInput } from "./FieldInput";
import { Icon } from "./Icons";

const HEADER_HEIGHT = 28;
// Flexible tracks can start outside the manual resize range. Allow movement
// back toward the range without snapping to a bound on the first step.
function resizedWidth(start: number, delta: number) {
  const min = Math.min(88, start);
  const max = Math.max(960, start);
  return Math.max(min, Math.min(max, start + delta));
}

function columnTrack(column: Column) {
  if (isLongField(column)) return "minmax(228px, 1.6fr)";
  if (column.ty.kind === "integer" || column.ty.kind === "boolean") return "minmax(96px, 0.6fr)";
  if (column.ty.kind === "text") return "minmax(184px, 1fr)";
  return "minmax(144px, 0.8fr)";
}

export function DataGrid() {
  const schema = useStore((state) => state.schema);
  const activeTable = useStore((state) => state.activeTable);
  const openSchema = useStore((state) => state.openSchema);
  const density = useStore((state) => state.appearance.density);
  const rowHeight = DENSITY_ROW_HEIGHT[density];

  const table = schema?.tables.find((candidate) => candidate.name === activeTable);
  const columns = table?.columns ?? [];

  const [exportOpen, setExportOpen] = useState(false);
  const pageError = useStore((state) => state.pageError);
  const rowCount = useStore((state) => state.rows.length);
  const viewport = useGridViewport(rowHeight);
  const { filterDraft, setFilterDraft, contextMenu, setContextMenu } = viewport;

  const exportTable = async (kind: "csv" | "json" | "sql") => {
    setExportOpen(false);
    if (!activeTable) return;
    const extension = kind === "sql" ? "sql" : kind;
    const path = await save({
      defaultPath: `${activeTable}.${extension}`,
      filters: [{ name: extension.toUpperCase(), extensions: [extension] }],
    });
    if (!path) return;
    const state = useStore.getState();
    const query = exportQuery(state);
    try {
      if (kind === "csv") await api.exportCsv(path, query);
      else if (kind === "json") await api.exportJson(path, query);
      else await api.exportSql(path);
      state.notify("success", `${extension.toUpperCase()} export written`);
    } catch (error) {
      state.notify("error", error instanceof Error ? error.message : "Export failed");
    }
  };

  if (!table) {
    return (
      <div className="canvas-empty">
        <span className="empty-glyph">
          <Icon name="table" size={32} strokeWidth={1.2} />
        </span>
        <h2>No table selected</h2>
        <p>Choose a table in the sidebar, or create one to begin.</p>
        <div className="empty-actions">
          <button type="button" className="button primary" aria-haspopup="dialog" onClick={() => openSchema("table")}>
            New Table
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="data-grid" data-testid="grid-pane">
      <GridToolbar
        columns={columns}
        filterDraft={filterDraft}
        setFilterDraft={setFilterDraft}
        exportOpen={exportOpen}
        setExportOpen={setExportOpen}
        exportTable={exportTable}
      />

      {pageError && rowCount > 0 && (
        <div className="grid-error-bar" role="alert">
          <span>Couldn&apos;t refresh records. {pageError}</span>
          <button
            type="button"
            className="button compact"
            onClick={() => void useStore.getState().refreshRows()}
          >
            Retry
          </button>
        </div>
      )}

      <GridViewport table={table} columns={columns} rowHeight={rowHeight} viewport={viewport} />

      {contextMenu && (
        <ContextMenu
          key={`${contextMenu.id}:${contextMenu.x}:${contextMenu.y}`}
          x={contextMenu.x}
          y={contextMenu.y}
          onClose={() => setContextMenu(null)}
          items={recordMenuItems(contextMenu.id)}
        />
      )}
    </div>
  );
}

function useGridViewport(rowHeight: number) {
  const activeTable = useStore((state) => state.activeTable);
  const filterText = useStore(appliedFilterText);
  const queryGeneration = useStore((state) => state.queryGeneration);
  const rows = useStore((state) => state.rows);
  const selectRow = useStore((state) => state.selectRow);
  const inspectorOpen = useStore((state) => state.inspectorOpen);
  const scrollRef = useRef<HTMLDivElement>(null);
  const selectTimer = useRef<number | null>(null);
  const wasInspectorOpen = useRef(inspectorOpen);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewport, setViewport] = useState(600);
  const [editing, setEditing] = useState<{ id: number; column: string } | null>(null);
  // The active cell names its record, not a row index: a refresh under the
  // same sort (an undo, a save) can move records to other indexes.
  const [active, setActive] = useState<{ id: number; column: number } | null>(null);
  const [filterDraft, setFilterDraft] = useState(filterText);
  const [overflowRight, setOverflowRight] = useState(false);
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    id: number;
  } | null>(null);

  const refreshOverflow = useCallback(() => {
    const element = scrollRef.current;
    if (!element) return;
    setOverflowRight(
      element.scrollLeft + element.clientWidth < element.scrollWidth - 1,
    );
  }, []);

  useEffect(() => {
    // A delayed inspector select carries a row id from the previous table or
    // filter. Cancel it before the window changes underneath it.
    if (selectTimer.current !== null) {
      window.clearTimeout(selectTimer.current);
      selectTimer.current = null;
    }
    // A Query change replaces the loaded rows and returns to the top, so the
    // active cell starts over. A Refresh keeps both.
    setEditing(null);
    setActive(null);
    setScrollTop(0);
    scrollRef.current?.scrollTo({ top: 0 });
  }, [queryGeneration]);

  // An undo or refresh can remove the active record while the grid keeps
  // focus, and no focus event follows. Move the cell to the first fully
  // visible row so the keyboard keeps working and its editor can render;
  // without focus, the next focus seeds it.
  useEffect(() => {
    setActive((current) => {
      if (!current || rows.some((record) => record.id === current.id)) return current;
      const element = scrollRef.current;
      if (!element?.contains(document.activeElement)) return null;
      const index = Math.min(rows.length - 1, Math.ceil(element.scrollTop / rowHeight));
      const replacement = rows[index];
      return replacement ? { ...current, id: replacement.id } : null;
    });
  }, [rows, rowHeight]);

  // Only an applied filter replaces the box's text. A sort must not wipe a
  // query the user is still typing.
  // The applied text is trimmed; keep the draft's spaces while they mean the
  // same query, or typing "a b" would lose its space mid-word.
  useEffect(() => {
    setFilterDraft((draft) => (draft.trim() === filterText ? draft : filterText));
  }, [activeTable, filterText]);

  useEffect(() => {
    // Focus can open the inspector immediately while the single-click timer is
    // still pending. If the user closes the inspector, that timer must not
    // reopen it half a beat later.
    if (wasInspectorOpen.current && !inspectorOpen && selectTimer.current !== null) {
      window.clearTimeout(selectTimer.current);
      selectTimer.current = null;
    }
    wasInspectorOpen.current = inspectorOpen;
  }, [inspectorOpen]);

  useEffect(
    () => () => {
      if (selectTimer.current !== null) window.clearTimeout(selectTimer.current);
    },
    [],
  );

  const selectSoon = (id: number) => {
    if (selectTimer.current !== null) window.clearTimeout(selectTimer.current);
    // A double-click must reach the cell before the inspector opens and
    // narrows the grid, otherwise horizontally scrolled columns move between
    // the two clicks and the edit never starts.
    if (useStore.getState().inspectorOpen) {
      selectTimer.current = null;
      void selectRow(id);
      return;
    }
    selectTimer.current = window.setTimeout(() => {
      selectTimer.current = null;
      if (useStore.getState().selectedId === id) void selectRow(id);
    }, 180);
  };

  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (entry) setViewport(entry.contentRect.height);
      refreshOverflow();
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [refreshOverflow]);

  useEffect(() => {
    const frame = window.requestAnimationFrame(refreshOverflow);
    return () => window.cancelAnimationFrame(frame);
  }, [rows.length, activeTable, filterText, refreshOverflow]);

  const bodyScroll = Math.max(0, scrollTop - HEADER_HEIGHT);
  const start = Math.max(0, Math.floor(bodyScroll / rowHeight) - 6);
  const visibleCount = Math.ceil(viewport / rowHeight) + 12;
  const end = Math.min(rows.length, start + visibleCount);
  const visibleRows = rows.slice(start, end);

  return {
    scrollRef,
    selectTimer,
    setScrollTop,
    refreshOverflow,
    overflowRight,
    editing,
    setEditing,
    active,
    setActive,
    filterDraft,
    setFilterDraft,
    contextMenu,
    setContextMenu,
    selectSoon,
    start,
    visibleRows,
    scrollTop,
    viewportHeight: viewport,
  };
}

function GridViewport({
  table,
  columns,
  rowHeight,
  viewport,
}: {
  table: Table;
  columns: Column[];
  rowHeight: number;
  viewport: ReturnType<typeof useGridViewport>;
}) {
  const rows = useStore((state) => state.rows);
  const hasMore = useStore((state) => state.hasMore);
  const loadMore = useStore((state) => state.loadMore);
  const selectRow = useStore((state) => state.selectRow);
  const loadingRows = useStore((state) => state.loadingRows);
  const pageError = useStore((state) => state.pageError);
  const selectedId = useStore((state) => state.selectedId);
  const totalRows = useStore(rowTotal);
  const updateCell = useStore((state) => state.updateCell);
  const pointerFocus = useRef(false);
  const [widths, setWidths] = useState<Record<string, number>>({});
  const gridTemplate = useMemo(
    () => "56px " + columns.map((column) => {
      const width = widths[column.id];
      return width ? width + "px" : columnTrack(column);
    }).join(" "),
    [columns, widths],
  );

  const {
    scrollRef,
    selectTimer,
    setScrollTop,
    refreshOverflow,
    overflowRight,
    editing,
    setEditing,
    active,
    setActive,
    setContextMenu,
    selectSoon,
    start,
    visibleRows,
    scrollTop,
    viewportHeight,
  } = viewport;

  useEffect(() => { refreshOverflow(); }, [gridTemplate, refreshOverflow]);

  const finishEdit = () => {
    setEditing(null);
    if (document.activeElement === document.body || scrollRef.current?.contains(document.activeElement)) {
      scrollRef.current?.focus({ preventScroll: true });
    }
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (editing || !active) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const direction = event.key === "ArrowDown" ? 1 : -1;
      const row = rows.findIndex((record) => record.id === active.id);
      const nextRow = Math.max(0, Math.min(rows.length - 1, row + direction));
      const record = rows[nextRow];
      if (!record) return;
      setActive({ ...active, id: record.id });
      void selectRow(record.id);

      const element = event.currentTarget;
      const top = HEADER_HEIGHT + nextRow * rowHeight;
      if (top < element.scrollTop + HEADER_HEIGHT) {
        element.scrollTo({ top: top - HEADER_HEIGHT });
      } else if (top + rowHeight > element.scrollTop + viewportHeight) {
        element.scrollTo({ top: top + rowHeight - viewportHeight + 12 });
      }
      if (nextRow > rows.length - 10 && hasMore) void loadMore();
    } else if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
      event.preventDefault();
      const direction = event.key === "ArrowRight" ? 1 : -1;
      const nextColumn = Math.max(0, Math.min(columns.length - 1, active.column + direction));
      setActive({ ...active, column: nextColumn });
      const grid = event.currentTarget;
      const cell = document.getElementById(`grid-cell-${active.id}-${nextColumn}`);
      if (cell) {
        const bounds = grid.getBoundingClientRect();
        const target = cell.getBoundingClientRect();
        const left = grid.querySelector(".id-header")?.getBoundingClientRect().right ?? bounds.left;
        const zoom = bounds.width / grid.offsetWidth;
        if (target.left < left) grid.scrollLeft -= Math.ceil((left - target.left) / zoom);
        else if (target.right > bounds.right) grid.scrollLeft += Math.ceil((target.right - bounds.right) / zoom);
      }
    } else if (event.key === "Enter") {
      const record = rows.find((candidate) => candidate.id === active.id);
      const column = columns[active.column];
      if (record && column && !isComputedColumn(column)) {
        event.preventDefault();
        setEditing({ id: record.id, column: column.name });
      }
    }
  };

  const activeRecord = active ? rows.find((record) => record.id === active.id) : undefined;
  const activeColumn = active ? columns[active.column] : undefined;
  const activeVisible =
    active !== null &&
    activeRecord !== undefined &&
    visibleRows.some((row) => row.id === activeRecord.id);
  const activeCellId =
    activeVisible && activeRecord && activeColumn
      ? `grid-cell-${activeRecord.id}-${active!.column}`
      : undefined;

  return (
    <div className="grid-frame">
      <div
      ref={scrollRef}
      className="grid-viewport"
      data-testid="grid-scroll"
      role={rows.length > 0 ? "grid" : "region"}
      aria-label={`${table.name} records`}
      // -1 tells assistive technology the filtered count is not known yet.
      aria-rowcount={rows.length > 0 ? (totalRows === null ? -1 : totalRows + 1) : undefined}
      aria-colcount={rows.length > 0 ? columns.length + 1 : undefined}
      aria-multiselectable={rows.length > 0 ? false : undefined}
      aria-activedescendant={activeCellId}
      aria-busy={loadingRows}
      tabIndex={0}
      onMouseDown={(event) => {
        // Arm only when this press will move focus in; otherwise no focus
        // event follows to disarm it.
        pointerFocus.current = !event.currentTarget.contains(document.activeElement);
      }}
      onFocus={(event) => {
        // Seed the active cell only for keyboard or programmatic focus on the
        // grid itself. Focus also bubbles up from the sort buttons and the
        // inline editor, and a pointer press (a row, the scrollbar) arrives
        // here before the row's own active cell has rendered.
        const fromPointer = pointerFocus.current;
        pointerFocus.current = false;
        if (fromPointer || event.target !== event.currentTarget) return;
        if (!active && rows.length > 0) {
          setActive({ id: rows[0]!.id, column: 0 });
          void selectRow(rows[0]!.id);
        }
      }}
      onKeyDown={handleKeyDown}
      onScroll={(event) => {
        const element = event.currentTarget;
        setScrollTop(element.scrollTop);
        refreshOverflow();
        if (
          hasMore &&
          !loadingRows &&
          element.scrollTop + element.clientHeight >= rows.length * rowHeight - 240
        ) {
          void loadMore();
        }
      }}
    >
      <div className="grid-inner" role="presentation">
        <GridHeader
          columns={columns}
          scrollTop={scrollTop}
          gridTemplate={gridTemplate}
          resize={(id, width) => setWidths((current) => ({ ...current, [id]: width }))}
          semantic={rows.length > 0}
        />

        <div
          className="grid-body"
          role={rows.length > 0 ? "rowgroup" : undefined}
          style={{ height: rows.length * rowHeight }}
        >
          {visibleRows.map((record, offset) => {
            const index = start + offset;
            return (
              <div
                className={`grid-row ${selectedId === record.id ? "selected" : ""}`}
                key={record.id}
                role="row"
                aria-rowindex={index + 2}
                aria-selected={selectedId === record.id}
                data-testid="grid-row"
                data-record-id={record.id}
                style={{
                  gridTemplateColumns: gridTemplate,
                  transform: `translateY(${index * rowHeight}px)`,
                }}
                onMouseDown={(event) => {
                  // A secondary press only opens the context menu. Moving the
                  // selection here would strand the inspector on a record
                  // whose bundle never loads.
                  if (event.button !== 0) return;
                  // aria-colindex 1 is the id cell, which is not navigable; a
                  // press there keeps the current column.
                  const colindex = Number(
                    (event.target as Element)
                      .closest("[aria-colindex]")
                      ?.getAttribute("aria-colindex"),
                  );
                  setActive({
                    id: record.id,
                    column: colindex >= 2 ? colindex - 2 : (active?.column ?? 0),
                  });
                  void selectRow(record.id, "highlight");
                }}
                onClick={() => selectSoon(record.id)}
                onContextMenu={(event) => {
                  event.preventDefault();
                  setContextMenu({ x: event.clientX, y: event.clientY, id: record.id });
                }}
              >
                <div
                  className="grid-cell id-cell"
                  role="gridcell"
                  aria-colindex={1}
                  data-column="id"
                >
                  <span className="cell-text">{record.id}</span>
                </div>
                {columns.map((column, columnIndex) => {
                  const isEditing =
                    editing?.id === record.id && editing.column === column.name;
                  const value = record.values[column.name] ?? "Null";
                  return (
                    <div
                      key={column.name}
                      className={`grid-cell ${
                        isNumericColumn(column) ? "numeric" : ""
                      } ${isComputedColumn(column) ? "computed" : ""} ${
                        active?.id === record.id && active.column === columnIndex
                          ? "focused"
                          : ""
                      }`}
                      id={`grid-cell-${record.id}-${columnIndex}`}
                      role="gridcell"
                      aria-colindex={columnIndex + 2}
                      data-column={column.name}
                      data-numeric={isNumericColumn(column) ? "true" : "false"}
                      onDoubleClick={() => {
                        if (isComputedColumn(column)) return;
                        if (selectTimer.current !== null) {
                          window.clearTimeout(selectTimer.current);
                          selectTimer.current = null;
                        }
                        if (useStore.getState().inspectorOpen) void selectRow(record.id);
                        setEditing({ id: record.id, column: column.name });
                      }}
                    >
                      {isEditing ? (
                        <FieldInput
                          autoFocus
                          column={column}
                          value={value}
                          onCancel={finishEdit}
                          onCommit={async (next) => {
                            const ok = await updateCell(
                              table.name,
                              record.id,
                              column.name,
                              next,
                            );
                            if (ok) finishEdit();
                            return ok;
                          }}
                        />
                      ) : isNull(value) ? (
                        <span className="cell-null">NULL</span>
                      ) : (
                        <span
                          className="cell-text"
                          dir="auto"
                          title={cellText(value)}
                        >
                          {cellText(value)}
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>
            );
          })}
        </div>
      </div>
      <GridStatus
        empty={rows.length === 0}
        tableName={table.name}
        loading={loadingRows}
        error={pageError}
      />
      </div>
      {overflowRight && <div className="grid-fade" aria-hidden="true" />}
    </div>
  );
}

function GridStatus({
  empty,
  tableName,
  loading,
  error,
}: {
  empty: boolean;
  tableName: string;
  loading: boolean;
  error: string | null;
}) {
  const beginCreate = useStore((state) => state.beginCreate);
  const filterText = useStore(appliedFilterText);
  const clearFilter = useStore((state) => state.clearFilter);
  const refreshRows = useStore((state) => state.refreshRows);
  const rowCount = useStore((state) => state.rows.length);

  return (
    <>
      {empty && loading && !error && (
        <div className="grid-empty-state" role="status" aria-live="polite">
          <span className="loader" />
          <p>Loading records in {tableName}…</p>
        </div>
      )}
      {empty && !loading && error && (
        <div className="grid-empty-state grid-error-state" role="alert">
          <Icon name="alert" size={22} strokeWidth={1.4} />
          <p>Couldn&apos;t load records</p>
          <span className="grid-error-detail">{error}</span>
          <button
            type="button"
            className="button primary"
            onClick={() => void refreshRows()}
          >
            Try Again
          </button>
        </div>
      )}
      {empty && !loading && !error && filterText && (
        <div className="grid-empty-state">
          <Icon name="search" size={22} strokeWidth={1.3} />
          <p>No records match “{filterText}”</p>
          <button type="button" className="button" onClick={() => void clearFilter()}>
            Clear Filter
          </button>
        </div>
      )}
      {empty && !loading && !error && !filterText && (
        <div className="grid-empty-state">
          <Icon name="table" size={22} strokeWidth={1.3} />
          <p>No records in {tableName}</p>
          <button type="button" className="button primary" onClick={beginCreate}>
            + New Record
          </button>
        </div>
      )}
      {loading && rowCount > 0 && (
        <div className="grid-loading" role="presentation">
          <span className="loader" /> Loading rows
        </div>
      )}
    </>
  );
}

function GridHeader({
  columns,
  scrollTop,
  gridTemplate,
  resize,
  semantic,
}: {
  columns: Column[];
  scrollTop: number;
  gridTemplate: string;
  resize: (id: string, width: number) => void;
  semantic: boolean;
}) {
  const drag = useRef<{ id: number; x: number; width: number; zoom: number } | null>(null);
  const sortSpec = useStore((state) => state.sort[0]);
  const setSort = useStore((state) => state.setSort);

  return (
    <div
      className={`grid-header ${scrollTop > 0 ? "scrolled" : ""}`}
      role={semantic ? "row" : undefined}
      aria-rowindex={semantic ? 1 : undefined}
      style={{ gridTemplateColumns: gridTemplate }}
      data-testid="grid-header"
    >
      <div
        className="grid-head-cell id-header"
        role={semantic ? "columnheader" : undefined}
        aria-colindex={semantic ? 1 : undefined}
        data-column="id"
      >
        <span className="type-glyph" aria-hidden="true">
          #
        </span>
        <span>ID</span>
      </div>
      {columns.map((column, columnIndex) => {
        const sorted = sortSpec?.column === column.name;
        const numeric = isNumericColumn(column);
        return (
          <button
            type="button"
            className={`grid-head-cell column-header ${numeric ? "numeric" : ""} ${
              sorted ? "sorted" : ""
            }`}
            key={column.name}
            role={semantic ? "columnheader" : undefined}
            aria-colindex={semantic ? columnIndex + 2 : undefined}
            aria-sort={
              semantic
                ? sorted
                  ? sortSpec.direction === "asc"
                    ? "ascending"
                    : "descending"
                  : "none"
                : undefined
            }
            data-column={column.name}
            data-numeric={numeric ? "true" : "false"}
            data-type={column.ty.kind}
            onClick={() => void setSort(column.name)}
            onKeyDown={(event) => {
              const reset = event.code === "Digit0" || event.code === "Numpad0" || event.key === "0";
              if (!event.altKey || (!reset && !["ArrowLeft", "ArrowRight"].includes(event.key))) return;
              event.preventDefault();
              event.stopPropagation();
              const delta = event.key === "ArrowRight" ? 16 : -16;
              resize(column.id, reset ? 0 : resizedWidth(event.currentTarget.offsetWidth, delta));
            }}
            title={`Sort by ${column.name} · ${kindLabel(column)}`}
          >
            <span className="type-glyph" aria-hidden="true">
              {columnTypeGlyph(column.ty)}
            </span>
            <span className="column-name">{column.name}</span>
            <span className="column-grip" aria-hidden="true" title="Drag to resize · Double-click to reset"
              onPointerDown={(event) => {
                if (event.button !== 0 || drag.current) return;
                event.preventDefault();
                const header = event.currentTarget.parentElement!;
                const width = header.offsetWidth;
                drag.current = { id: event.pointerId, x: event.clientX, width, zoom: header.getBoundingClientRect().width / width };
                event.currentTarget.setPointerCapture(event.pointerId);
              }}
              onPointerMove={(event) => {
                const start = drag.current;
                if (!start || start.id !== event.pointerId) return;
                resize(column.id, resizedWidth(start.width, (event.clientX - start.x) / start.zoom));
              }}
              onLostPointerCapture={() => { drag.current = null; }}
              onClick={(event) => event.stopPropagation()}
              onDoubleClick={() => resize(column.id, 0)}
            />
            <Icon
              name={
                sorted
                  ? sortSpec.direction === "asc"
                    ? "arrowUp"
                    : "arrowDown"
                  : "arrowUp"
              }
              size={10}
              className={`sort-chevron ${sorted ? "" : "sort-hint"}`}
            />
          </button>
        );
      })}
    </div>
  );
}

function GridToolbar({
  columns,
  filterDraft,
  setFilterDraft,
  exportOpen,
  setExportOpen,
  exportTable,
}: {
  columns: Column[];
  filterDraft: string;
  setFilterDraft: (value: string) => void;
  exportOpen: boolean;
  setExportOpen: Dispatch<SetStateAction<boolean>>;
  exportTable: (kind: "csv" | "json" | "sql") => Promise<void>;
}) {
  const filterText = useStore(appliedFilterText);
  const filterColumn = useStore(filterColumnFor);
  const setFilterColumn = useStore((state) => state.setFilterColumn);
  const applyFilter = useStore((state) => state.applyFilter);
  const clearFilter = useStore((state) => state.clearFilter);
  const openSchema = useStore((state) => state.openSchema);
  const beginCreate = useStore((state) => state.beginCreate);
  const [compactMenuOpen, setCompactMenuOpen] = useState(false);
  const [composing, setComposing] = useState(false);
  const compactMenu = usePresence(compactMenuOpen);
  const exportMenu = usePresence(exportOpen);
  const moreButtonRef = useRef<HTMLButtonElement>(null);
  const exportButtonRef = useRef<HTMLButtonElement>(null);
  const compactAnchorRef = useRef<HTMLDivElement>(null);
  const exportAnchorRef = useRef<HTMLDivElement>(null);

  useMenuKeyboard(exportOpen, exportAnchorRef, exportButtonRef, () => setExportOpen(false));
  useMenuKeyboard(compactMenuOpen, compactAnchorRef, moreButtonRef, () =>
    setCompactMenuOpen(false),
  );

  useEffect(() => {
    if (!compactMenuOpen && !exportOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (
        compactAnchorRef.current?.contains(target) ||
        exportAnchorRef.current?.contains(target)
      ) {
        return;
      }
      setCompactMenuOpen(false);
      setExportOpen(false);
    };
    window.addEventListener("pointerdown", onPointerDown);
    return () => window.removeEventListener("pointerdown", onPointerDown);
  }, [compactMenuOpen, exportOpen, setExportOpen]);

  // Apply as the user types. Enter still commits immediately; the 240 ms
  // window keeps a fast typist from issuing one query per keystroke.
  useEffect(() => {
    if (composing || filterDraft.trim() === filterText.trim()) return;
    const timer = window.setTimeout(() => {
      void applyFilter(filterDraft);
    }, 240);
    return () => window.clearTimeout(timer);
  }, [filterDraft, filterText, applyFilter, composing]);

  return (
    <div className="table-toolbar" data-testid="sub-toolbar">
      <div className="table-filter">
        <Icon name="search" size={13} strokeWidth={1.5} />
        <input
          value={filterDraft}
          placeholder={`Search ${filterColumn}…`}
          aria-label={`Filter by ${filterColumn}`}
          autoComplete="off"
          spellCheck={false}
          onCompositionStart={() => setComposing(true)}
          onCompositionEnd={(event) => {
            setComposing(false);
            setFilterDraft(event.currentTarget.value);
          }}
          onChange={(event) => setFilterDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === "Enter") void applyFilter(filterDraft);
            if (event.key === "Escape") {
              setFilterDraft("");
              void clearFilter();
            }
          }}
        />
        {filterDraft && (
          <button
            type="button"
            className="icon-control micro"
            title="Clear filter"
            aria-label="Clear filter"
            onClick={() => {
              setFilterDraft("");
              void clearFilter();
            }}
          >
            <Icon name="x" size={10} />
          </button>
        )}
      </div>
      <span className="filter-in" aria-hidden="true">
        in
      </span>
      <select
        className="select toolbar-select"
        value={filterColumn}
        aria-label="Filter column"
        onChange={(event) => {
          setFilterColumn(event.target.value);
          if (filterDraft.trim()) void applyFilter(filterDraft);
        }}
      >
        {columns
          .filter((column) => !isComputedColumn(column))
          .map((column) => (
            <option key={column.name} value={column.name}>
              {column.name}
            </option>
          ))}
      </select>
      <span className="toolbar-spacer" />
      <button
        type="button"
        className="button compact desktop-only"
        aria-haspopup="dialog"
        onClick={() => openSchema("column")}
      >
        + Column
      </button>
      <div className="menu-anchor desktop-only" ref={exportAnchorRef}>
        <button
          type="button"
          ref={exportButtonRef}
          className="button compact"
          aria-haspopup="menu"
          aria-expanded={exportOpen}
          onClick={() => setExportOpen((open) => !open)}
        >
          Export
          <Icon name="chevronDown" size={10} />
        </button>
        {exportMenu.mounted && (
          <div ref={exportMenu.ref} className={`menu ${exportMenu.className}`} inert={exportMenu.closing} role="menu">
            <button type="button" role="menuitem" onClick={() => void exportTable("csv")}>
              CSV
            </button>
            <button type="button" role="menuitem" onClick={() => void exportTable("json")}>
              JSON
            </button>
            <button type="button" role="menuitem" onClick={() => void exportTable("sql")}>
              SQL Script
            </button>
          </div>
        )}
      </div>
      <div className="menu-anchor compact-only" ref={compactAnchorRef}>
        <button
          type="button"
          ref={moreButtonRef}
          className="icon-control"
          aria-label="More table actions"
          title="More table actions"
          aria-haspopup="menu"
          aria-expanded={compactMenuOpen}
          onClick={() => setCompactMenuOpen((open) => !open)}
        >
          <Icon name="more" size={15} />
        </button>
        {compactMenu.mounted && (
          <div
            ref={compactMenu.ref}
            className={`menu ${compactMenu.className}`}
            inert={compactMenu.closing}
            role="menu"
          >
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setCompactMenuOpen(false);
                openSchema("column");
              }}
            >
              Add column…
            </button>
            <div className="menu-separator" />
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setCompactMenuOpen(false);
                void exportTable("csv");
              }}
            >
              Export CSV…
            </button>
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setCompactMenuOpen(false);
                void exportTable("json");
              }}
            >
              Export JSON…
            </button>
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setCompactMenuOpen(false);
                void exportTable("sql");
              }}
            >
              Export SQL…
            </button>
          </div>
        )}
      </div>
      <button type="button" className="button primary compact" onClick={beginCreate}>
        + New Record
      </button>
    </div>
  );
}

function recordMenuItems(id: number): ContextMenuItem[] {
  const state = useStore.getState();
  return [
    {
      label: "Inspect Record",
      icon: "panelRight",
      onSelect: () => void state.selectRow(id),
    },
    {
      label: "Copy Record ID",
      icon: "copy",
      onSelect: () => {
        void navigator.clipboard
          .writeText(String(id))
          .then(() => state.notify("success", "Record ID copied"))
          .catch(() => state.notify("error", "Could not copy record ID"));
      },
    },
    {
      label: "Delete Record…",
      icon: "trash",
      danger: true,
      separatorBefore: true,
      onSelect: () => {
        void (async () => {
          const ok = await confirmDestructive(
            "Delete this record and its child rows? Undo can restore it.",
            "Delete Record",
            "Delete",
          );
          if (ok) await state.deleteRecord(id);
        })();
      },
    },
  ];
}

function kindLabel(column: Column): string {
  const kind = column.ty.kind;
  if (kind === "formula" || kind === "lookup") return "computed";
  if (kind === "currency") return column.ty.currency;
  if (kind === "decimal") return `decimal ${column.ty.scale}`;
  return kind;
}

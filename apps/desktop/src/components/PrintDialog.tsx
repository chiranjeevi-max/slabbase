import { useEffect, useRef, useState } from "react";
import { save as saveDialog } from "@tauri-apps/plugin-dialog";
import type { Layout, PrintOptionsDto, Table } from "../bindings";
import { api } from "../api";
import { useFocusTrap } from "../focus";
import { usePresence } from "../presence";
import { errorText, exportQuery, rowTotal, useStore } from "../store";
import { Icon } from "./Icons";

const TABLE_LIMIT = 25_000;
const limitLabel = TABLE_LIMIT.toLocaleString("en-US");

export function PrintDialog() {
  const open = useStore((state) => state.printOpen);
  const schema = useStore((state) => state.schema);
  const activeTable = useStore((state) => state.activeTable);
  const selectedId = useStore((state) => state.selectedId);
  const setOpen = useStore((state) => state.setPrintOpen);
  const notify = useStore((state) => state.notify);

  const workspace = useStore((state) => state.workspaceGeneration);
  const [mode, setMode] = useState<"record" | "table">("record");
  const [layoutId, setLayoutId] = useState<string>("");
  const [options, setOptions] = useState<PrintOptionsDto>({
    pageSize: "letter",
    title: null,
    subtitle: null,
    includePortals: true,
    includeEmptyFields: true,
    marginPt: null,
  });
  useEffect(() => {
    setOptions((current) => ({ ...current, title: null, subtitle: null }));
  }, [workspace, activeTable]);
  const filters = useStore((state) => state.filters);
  const sort = useStore((state) => state.sort);
  const revision = useStore((state) => state.historyTick + state.saveTick);
  const request = useRef(0);
  const [html, setHtml] = useState<string>("");
  const [warning, setWarning] = useState<string>("");
  const [busy, setBusy] = useState(false);
  const [exporting, setExporting] = useState(false);

  const layouts = schema?.layouts.filter((layout) => layout.table === activeTable) ?? [];

  useEffect(() => {
    if (!open) return;
    setMode(selectedId !== null ? "record" : "table");
    setWarning("");
    const current = schema?.layouts.filter((layout) => layout.table === activeTable) ?? [];
    setLayoutId(current[0]?.id ?? "");
    setHtml("");
  }, [open, selectedId, activeTable, schema]);

  useEffect(() => {
    request.current++;
    setHtml("");
    setWarning("");
    setBusy(false);
  }, [open, mode, selectedId, layoutId, activeTable, schema, options, filters, sort, revision]);

  const modalRef = useRef<HTMLDivElement>(null);
  const presence = usePresence(open, modalRef);
  useFocusTrap(open, modalRef, presence.mounted);

  if (!presence.mounted) return null;

  const table = schema?.tables.find((candidate) => candidate.name === activeTable);

  const renderPreview = async () => {
    if (!activeTable) return;
    const token = ++request.current;
    setBusy(true);
    try {
      if (mode === "record" && selectedId !== null) {
        const result = await api.renderFormHtml(activeTable, selectedId, layoutId || null, options);
        if (request.current !== token) return;
        setHtml(result);
        setWarning("");
      } else {
        const result = await api.renderTableHtml(activeTable, exportQuery(useStore.getState()), options);
        if (request.current !== token) return;
        setHtml(result.html);
        setWarning(
          result.truncated
            ? `Preview stopped at the ${limitLabel}-row safety ceiling (${result.rows.toLocaleString()} rows). Filter the table to continue.`
            : "",
        );
      }
    } catch (error) {
      if (request.current === token) notify("error", errorText(error));
    } finally {
      if (request.current === token) setBusy(false);
    }
  };

  const exportPdf = async () => {
    if (!activeTable) return;
    const scope = request.current;
    const path = await saveDialog({
      defaultPath: `${activeTable}.pdf`,
      filters: [{ name: "PDF", extensions: ["pdf"] }],
    });
    if (!path || scope !== request.current) return;
    const token = ++request.current;
    setExporting(true);
    try {
      if (mode === "record" && selectedId !== null) {
        await api.exportFormPdf(path, activeTable, selectedId, layoutId || null, options);
        if (request.current === token) notify("success", "PDF written");
      } else {
        const result = await api.exportTablePdf(
          path,
          activeTable,
          exportQuery(useStore.getState()),
          options,
        );
        if (request.current !== token) return;
        if (result.truncated) {
          setWarning(
            `PDF stopped at the ${limitLabel}-row safety ceiling after ${result.rows.toLocaleString()} rows across ${result.pages.toLocaleString()} pages. Filter the table to continue.`,
          );
          notify("error", `PDF written with an explicit ${limitLabel}-row ceiling`);
        } else {
          notify("success", `PDF written · ${result.rows.toLocaleString()} rows`);
        }
      }
    } catch (error) {
      // Closing the preview cannot cancel a write owned by the native shell.
      notify("error", errorText(error));
    } finally {
      setExporting(false);
    }
  };

  return (
    <div
      className={`modal-backdrop ${presence.className}`}
      inert={presence.closing}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) setOpen(false);
      }}
    >
      <div
        ref={modalRef}
        className={`modal print-modal ${presence.className}`}
        role="dialog"
        aria-modal="true"
        aria-label="Print"
        data-testid="print-dialog"
        tabIndex={-1}
      >
        <header className="modal-header">
          <div>
            <span className="eyebrow">Print</span>
            <h2>{table?.name ?? "Report"}</h2>
          </div>
          <button
            type="button"
            className="icon-button"
            aria-label="Close print dialog"
            onClick={() => setOpen(false)}
          >
            <Icon name="x" size={15} />
          </button>
        </header>
        <div className="print-body">
          <PrintOptions
            mode={mode}
            setMode={setMode}
            layouts={layouts}
            layoutId={layoutId}
            setLayoutId={setLayoutId}
            options={options}
            setOptions={setOptions}
            busy={busy}
            exporting={exporting}
            renderPreview={renderPreview}
            exportPdf={exportPdf}
            selectedId={selectedId}
            table={table}
          />
          <PrintPreview warning={warning} html={html} />
        </div>
      </div>
    </div>
  );
}

function PrintOptions({
  mode,
  setMode,
  layouts,
  layoutId,
  setLayoutId,
  options,
  setOptions,
  busy,
  exporting,
  renderPreview,
  exportPdf,
  selectedId,
  table,
}: {
  mode: "record" | "table";
  setMode: (mode: "record" | "table") => void;
  layouts: Layout[];
  layoutId: string;
  setLayoutId: (id: string) => void;
  options: PrintOptionsDto;
  setOptions: (options: PrintOptionsDto) => void;
  busy: boolean;
  exporting: boolean;
  renderPreview: () => Promise<void>;
  exportPdf: () => Promise<void>;
  selectedId: number | null;
  table: Table | undefined;
}) {
  const count = useStore(rowTotal);
  const filtered = useStore((state) => state.filters.length > 0);
  const tooMany = mode === "table" && count !== null && count > TABLE_LIMIT;
  return (
    <aside className="print-options">
      <div className="segmented">
        <button
          type="button"
          aria-pressed={mode === "record"}
          disabled={selectedId === null}
          onClick={() => setMode("record")}
        >
          Record
        </button>
        <button type="button" aria-pressed={mode === "table"} onClick={() => setMode("table")}>
          Table
        </button>
      </div>
      {mode === "record" && (
        <label className="field-label">
          Form layout
          <select
            className="select"
            value={layoutId}
            onChange={(event) => setLayoutId(event.target.value)}
          >
            {layouts.length === 0 && <option value="">Default layout</option>}
            {layouts.map((layout) => (
              <option key={layout.id} value={layout.id}>
                {layout.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <label className="field-label">
        Paper
        <select
          className="select"
          value={options.pageSize}
          onChange={(event) => setOptions({ ...options, pageSize: event.target.value })}
        >
          <option value="letter">US Letter</option>
          <option value="a4">A4</option>
        </select>
      </label>
      <label className="field-label">
        Title
        <input
          className="field-input"
          placeholder={table?.name ?? "Report"}
          value={options.title ?? ""}
          onChange={(event) => setOptions({ ...options, title: event.target.value || null })}
        />
      </label>
      <label className="field-label">
        Subtitle
        <input
          className="field-input"
          placeholder="Prepared for the client"
          value={options.subtitle ?? ""}
          onChange={(event) => setOptions({ ...options, subtitle: event.target.value || null })}
        />
      </label>
      {mode === "record" && (
        <>
          <label className="inline-check">
            <input
              type="checkbox"
              checked={options.includePortals}
              onChange={(event) => setOptions({ ...options, includePortals: event.target.checked })}
            />
            Include child portals
          </label>
          <label className="inline-check">
            <input
              type="checkbox"
              checked={options.includeEmptyFields}
              onChange={(event) => setOptions({ ...options, includeEmptyFields: event.target.checked })}
            />
            Include empty fields
          </label>
        </>
      )}
      <p className="muted print-note" role="status">
        {mode === "record"
          ? `${table?.name} · Record #${selectedId}`
          : `${count === null ? "Count unavailable" : count.toLocaleString() + (filtered ? " matching" : "") + (count === 1 ? " row" : " rows")} · ${limitLabel} maximum`}
        {tooMany && " · Filter the table before exporting."}
      </p>
      <div className="print-actions">
        <button type="button" className="button" onClick={() => void renderPreview()} disabled={busy}>
          {busy ? "Rendering…" : "Preview"}
        </button>
        <button
          type="button"
          className="button primary"
          onClick={() => void exportPdf()}
          disabled={busy || exporting || tooMany || (mode === "table" && count === null)}
        >
          <Icon name="download" size={14} /> {exporting ? "Exporting…" : "Export PDF"}
        </button>
      </div>
    </aside>
  );
}

function PrintPreview({ warning, html }: { warning: string; html: string }) {
  return (
    <div className="print-preview">
      {warning && <div className="print-warning">{warning}</div>}
      {html ? (
        <iframe title="Print preview" srcDoc={html} sandbox="" />
      ) : (
        <div className="print-placeholder">
          <Icon name="printer" size={24} />
          <p>Choose Preview to check the report before exporting.</p>
        </div>
      )}
    </div>
  );
}

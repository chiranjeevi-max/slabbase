import { useEffect, useRef, useState } from "react";
import { rowTotal, useStore } from "../store";
import { usePresence } from "../presence";
import { formatTimestamp } from "../types";
import { Icon } from "./Icons";

export function Statusbar() {
  const info = useStore((state) => state.info);
  const integrity = useStore((state) => state.integrity);
  const report = useStore((state) => state.integrityReport);
  const checkedAt = useStore((state) => state.integrityCheckedAt);
  const checkIntegrity = useStore((state) => state.checkIntegrity);
  const indexHint = useStore((state) => state.indexHint);
  const applyIndexHint = useStore((state) => state.applyIndexHint);
  const dismissIndexHint = useStore((state) => state.dismissIndexHint);

  const [detailsOpen, setDetailsOpen] = useState(false);
  const details = usePresence(detailsOpen);
  const trigger = useRef<HTMLButtonElement>(null);
  const anchorRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!detailsOpen) return;
    const close = (event: MouseEvent) => {
      if (!anchorRef.current?.contains(event.target as Node)) setDetailsOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      const state = useStore.getState();
      if (state.appearanceOpen || state.paletteOpen || state.schemaOpen || state.importOpen || state.printOpen || state.auditOpen) return;
      event.preventDefault();
      event.stopPropagation();
      setDetailsOpen(false);
      trigger.current?.focus();
    };
    window.addEventListener("keydown", escape, true);
    window.addEventListener("mousedown", close);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("keydown", escape, true);
    };
  }, [detailsOpen]);

  const status = integrity === "checking" ? "Checking…" :
    integrity === "failed" ? "Retry Check" : !report ? "Check Integrity" :
    integrity === "ok" ? "Integrity OK" : "Integrity issue";
  const tone = !report ? "" : integrity === "ok" ? "ok" : "warn";

  return (
    <footer className="statusbar" data-testid="status-bar" aria-label="Status">
      <WorkspaceStatus />
      <div className="status-right">
        {indexHint && (
          <div className="index-hint" data-testid="index-hint">
            <button
              type="button"
              className="index-hint-action"
              title={`Create index ${indexHint.suggestedIndex}`}
              onClick={() => void applyIndexHint()}
            >
              Full scan ({Math.round(indexHint.elapsedMs)} ms) · Index &quot;
              {indexHint.column}&quot;
            </button>
            <button
              type="button"
              className="index-hint-dismiss"
              aria-label="Dismiss index suggestion"
              onClick={dismissIndexHint}
            >
              <Icon name="x" size={10} strokeWidth={1.6} />
            </button>
          </div>
        )}
        <div className="status-anchor" ref={anchorRef}>
          <button
            type="button"
            ref={trigger}
            aria-haspopup="dialog"
            aria-expanded={detailsOpen}
            className="integrity-button"
            onClick={() => {
              if (integrity === "checking") return;
              if (report) setDetailsOpen((open) => !open);
              else
                void checkIntegrity().then(() => {
                  if (useStore.getState().integrityReport) setDetailsOpen(true);
                });
            }}
            aria-label={status}
            aria-disabled={integrity === "checking"}
            title={checkedAt ? "Last checked " + formatTimestamp(checkedAt) : "Run SQLite integrity check"}
          >
            <span className={`status-dot ${tone}`} />
            <span role="status">{status}</span>
          </button>
          {details.mounted && (
            <div ref={details.ref} className={`integrity-popover ${details.className}`} inert={details.closing} role="dialog" aria-label="Integrity details">
              <div className="integrity-popover-head">
                <span>Integrity</span>
                <button
                  type="button"
                  className="icon-control tiny"
                  aria-label="Close"
                  onClick={() => { setDetailsOpen(false); trigger.current?.focus(); }}
                >
                  <Icon name="x" size={11} />
                </button>
              </div>
              <dl>
                <div>
                  <dt>SQLite</dt>
                  <dd>{report?.integrity ?? "Not run"}</dd>
                </div>
                <div>
                  <dt>Foreign keys</dt>
                  <dd>{report ? `${report.foreignKeyViolations} violations` : "Not run"}</dd>
                </div>
                <div>
                  <dt>Pages</dt>
                  <dd>{report ? report.pageCount.toLocaleString() : "…"}</dd>
                </div>
                <div>
                  <dt>Audit chain</dt>
                  <dd>
                    {report
                      ? report.auditChain
                        ? `${report.auditEntries.toLocaleString()} entries`
                        : (report.auditTamper ?? "broken")
                      : "Not run"}
                  </dd>
                </div>
                <div>
                  <dt>Journal</dt>
                  <dd>
                    {report
                      ? report.journalMode.toUpperCase()
                      : info?.journalMode.toUpperCase() ?? "WAL"}
                  </dd>
                </div>
                {checkedAt && (
                  <div>
                    <dt>Checked</dt>
                    <dd>{formatTimestamp(checkedAt)}</dd>
                  </div>
                )}
              </dl>
              <button
                type="button"
                className="button"
                disabled={integrity === "checking"}
                onClick={() => void checkIntegrity()}
              >
                {integrity === "checking" ? "Checking…" : "Run Again"}
              </button>
            </div>
          )}
        </div>
        <span className="status-mono">SQLite WAL</span>
      </div>
    </footer>
  );
}

function WorkspaceStatus() {
  const info = useStore((state) => state.info);
  const view = useStore((state) => state.view);
  const schema = useStore((state) => state.schema);
  const activeTable = useStore((state) => state.activeTable);
  const activeLayoutId = useStore((state) => state.activeLayoutId);
  const formStatus = useStore((state) => state.formStatus);
  const auditOpen = useStore((state) => state.auditOpen);
  const audit = useStore((state) => state.audit);
  const auditHasMore = useStore((state) => state.auditHasMore);
  const rows = useStore((state) => state.rows);
  const total = useStore(rowTotal);
  const hasMore = useStore((state) => state.hasMore);
  const filters = useStore((state) => state.filters);
  const loadingRows = useStore((state) => state.loadingRows);
  const elapsedMs = useStore((state) => state.elapsedMs);

  const count = activeTable ? total : 0;
  const countLabel =
    count === null
      ? loadingRows
        ? "Filtering…"
        : null
      : filters.length > 0
        ? `${count.toLocaleString()} ${count === 1 ? "match" : "matches"}`
        : `${count.toLocaleString()} ${count === 1 ? "row" : "rows"}`;
  const showLatency = rows.length > 0 && elapsedMs > 0;
  const formLayout =
    schema?.layouts.find((layout) => layout.id === activeLayoutId) ??
    schema?.layouts.find((layout) => layout.table === activeTable) ??
    null;
  const formName = formStatus?.name ?? formLayout?.name ?? "Form Studio";
  const formItems = formStatus?.items ?? formLayout?.items.length ?? 0;

  return (
    <div className="status-left">
      {!info ? (
        <span>Empty workspace</span>
      ) : auditOpen ? (
        <span>
          {audit.length.toLocaleString()}
          {auditHasMore ? "+" : ""} audit entries
        </span>
      ) : view === "form" ? (
        <>
          <span className="status-table">{formName}</span>
          <span className="status-separator" aria-hidden="true">
            ·
          </span>
          <span>{formItems.toLocaleString()} items</span>
        </>
      ) : view === "schema" ? (
        <>
          <span>{(schema?.tables.length ?? 0).toLocaleString()} tables</span>
          <span className="status-separator" aria-hidden="true">
            ·
          </span>
          <span>{(schema?.relations.length ?? 0).toLocaleString()} relations</span>
        </>
      ) : activeTable ? (
        <>
          <span className="status-table">{activeTable}</span>
          {countLabel !== null && (
            <>
              <span className="status-separator" aria-hidden="true">
                ·
              </span>
              <span aria-live="polite">{countLabel}</span>
            </>
          )}
          {hasMore && (
            <>
              <span className="status-separator" aria-hidden="true">
                ·
              </span>
              <span>{rows.length.toLocaleString()} loaded</span>
            </>
          )}
          {showLatency && (
            <span className="status-latency" title="Last page read">
              <span className="status-separator" aria-hidden="true">
                ·
              </span>
              <span className="status-mono">{elapsedMs.toFixed(1)} ms</span>
            </span>
          )}
        </>
      ) : (
        <span>No tables yet</span>
      )}
    </div>
  );
}

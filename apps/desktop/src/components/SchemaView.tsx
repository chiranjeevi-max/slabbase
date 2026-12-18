import { useEffect, useState } from "react";
import { useStore } from "../store";
import { Icon } from "./Icons";
import { SchemaManage } from "./SchemaManage";
import { RelationGraph } from "./RelationGraph";

export function SchemaView() {
  const schema = useStore((state) => state.schema);
  const activeTable = useStore((state) => state.activeTable);
  const openSchema = useStore((state) => state.openSchema);
  const loadSample = useStore((state) => state.loadSample);
  const busy = useStore((state) => state.busy);
  const [hovered, setHovered] = useState<string[]>([]);
  const [focused, setFocused] = useState<string[]>([]);
  const highlight = hovered.length ? hovered : focused;
  const [selectedTable, setSelectedTable] = useState(activeTable ?? "");

  useEffect(() => {
    useStore.setState({ schemaSelection: selectedTable });
    return () => { useStore.setState({ schemaSelection: null }); };
  }, [selectedTable]);

  useEffect(() => {
    if (activeTable) setSelectedTable(activeTable);
  }, [activeTable]);

  useEffect(() => {
    const names = schema?.tables.map((table) => table.name) ?? [];
    if (selectedTable && names.includes(selectedTable)) return;
    setSelectedTable(activeTable ?? names[0] ?? "");
  }, [schema, activeTable, selectedTable]);

  if ((schema?.tables.length ?? 0) === 0) {
    return (
      <div className="schema-view">
        <div className="schema-toolbar">
          <span className="toolbar-spacer" />
          <button
            type="button"
            className="button compact"
            aria-haspopup="dialog"
            onClick={() => openSchema("table")}
          >
            + Table
          </button>
        </div>
        <div className="canvas-empty" data-testid="empty-schema">
          <span className="empty-glyph">
            <Icon name="grid" size={32} strokeWidth={1.2} />
          </span>
          <h2>No tables to relate</h2>
          <p>
            Create a table first. Relations connect two tables, and columns hold
            each record&apos;s fields.
          </p>
          <div className="empty-actions">
            <button
              type="button"
              className="button primary"
              aria-haspopup="dialog"
              onClick={() => openSchema("table")}
            >
              New Table
            </button>
            <button
              type="button"
              className="button"
              disabled={busy}
              onClick={() => void loadSample()}
            >
              Load Sample Workspace
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="schema-view">
      <div className="schema-toolbar">
        <span className="toolbar-spacer" />
        <button type="button" className="button compact" aria-haspopup="dialog" onClick={() => openSchema("table")}>
          + Table
        </button>
        <button
          type="button"
          className="button compact"
          aria-haspopup="dialog"
          onClick={() => openSchema("column", selectedTable)}
        >
          + Column
        </button>
        <button
          type="button"
          className="button compact"
          aria-haspopup="dialog"
          disabled={(schema?.tables.length ?? 0) < 2}
          title={(schema?.tables.length ?? 0) < 2 ? "Relations require two tables" : undefined}
          onClick={() => openSchema("relation", selectedTable)}
        >
          Add Relation
        </button>
      </div>
      <div className="schema-body">
        <section className="schema-manage-pane" aria-label="Schema management">
          <SchemaManage
            schema={schema}
            activeTable={selectedTable}
            highlight={highlight}
            setHovered={setHovered}
            setFocused={setFocused}
            onTableSelected={setSelectedTable}
          />
        </section>
        <section className="schema-graph-pane" aria-label="Relation graph">
          <RelationGraph
            highlight={highlight}
            setHovered={setHovered}
            setFocused={setFocused}
            schema={schema}
            activeTable={selectedTable}
            onSelect={setSelectedTable}
          />
        </section>
      </div>
    </div>
  );
}

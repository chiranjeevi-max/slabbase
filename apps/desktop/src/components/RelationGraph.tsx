import { useRef, useState } from "react";
import type { Schema } from "../bindings";
import { useStore } from "../store";

type Point = { x: number; y: number };
const W = 126;
const H = 80;
const GAP = 42;

// Keep the default routes in the gutters between rows. A non-adjacent
// connection needs a separate lane to clear intervening tables.
function connection(a: Point, b: Point, lane: number) {
  const ax = a.x + W / 2;
  const bx = b.x + W / 2 + (a.x === b.x ? 0 : Math.sign(a.x - b.x) * 18);
  const ay = a.y + H / 2;
  const by = b.y + H / 2;
  if (a === b) return `M${ax} ${a.y} v-18 H${a.x + W + 18} V${ay} h-18`;
  if (Math.abs(a.x - b.x) <= W + GAP && Math.abs(ay - by) < H && Math.abs(a.x - b.x) >= W) {
    const side = Math.sign(bx - ax);
    return `M${ax + (side * W) / 2} ${ay} H${(ax + bx) / 2} V${by} H${b.x + (side < 0 ? W : 0)}`;
  }
  const down = by >= ay;
  const start = down ? a.y + H : a.y;
  const end = down ? b.y : b.y + H;
  const offset = 14 + (lane % 5) * 4;
  if (Math.abs(by - ay) < H) {
    return `M${ax} ${a.y} V${Math.min(a.y, b.y) - offset} H${bx} V${b.y}`;
  }
  const bend = start + (down ? offset : -offset);
  const gutter = b.x - 20;
  const approach = Math.abs(by - ay) <= H + GAP ? "" : `H${gutter} V${end - (down ? offset : -offset)}`;
  return `M${ax} ${start} V${bend} ${approach} H${bx} V${end}`;
}

export function RelationGraph({
  schema,
  activeTable,
  onSelect,
  highlight,
  setHovered,
  setFocused,
}: {
  schema: Schema | null;
  activeTable: string;
  onSelect: (name: string) => void;
  highlight: string[];
  setHovered: (ids: string[]) => void;
  setFocused: (ids: string[]) => void;
}) {
  const viewport = useRef<HTMLDivElement>(null);
  const positions = useStore((state) => state.graphPositions);
  const [scale, setScale] = useState(1);
  const [dragging, setDragging] = useState<string>();
  const [anchorWidth, setAnchorWidth] = useState<number>();
  const drag = useRef<{
    pointer: number;
    node?: string;
    start: Point;
    origin: Point;
    zoom: number;
  } | null>(null);
  const moved = useRef(false);
  if (!schema || !schema.tables.length) return null;
  const columns = Math.ceil(Math.sqrt(schema.tables.length));
  const nodes = schema.tables.map((table, i) => ({
    table,
    position: positions[table.id] ?? {
      x: 20 + (i % columns) * (W + GAP),
      y: 32 + Math.floor(i / columns) * (H + GAP),
    },
  }));
  const byName = new Map(nodes.map(({ table, position }) => [table.name, position]));
  const width = Math.max(...nodes.map(({ position }) => position.x + W + 20));
  const height = Math.max(...nodes.map(({ position }) => position.y + H + 32));
  const fit = () => {
    const el = viewport.current;
    if (!el || el.clientWidth <= 4 || el.clientHeight <= 4) return;
    setAnchorWidth(undefined);
    setScale(Math.min(1, (el.clientWidth - 4) / width, (el.clientHeight - 4) / height));
    el.scrollTo(0, 0);
  };
  const links = (name: string) =>
    schema.relations.filter((r) => r.parent_table === name || r.child_table === name).map((r) => r.id);
  const begin = (event: React.PointerEvent, node?: string, position?: Point) => {
    const el = viewport.current;
    if (!el || drag.current || event.button !== 0) return;
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    moved.current = false;
    setDragging(node);
    drag.current = {
      pointer: event.pointerId,
      node,
      start: { x: event.clientX, y: event.clientY },
      origin: position ?? { x: el.scrollLeft, y: el.scrollTop },
      zoom: el.getBoundingClientRect().width / el.offsetWidth,
    };
  };
  const move = (event: React.PointerEvent) => {
    const d = drag.current;
    if (!d || event.pointerId !== d.pointer) return;
    const dx = (event.clientX - d.start.x) / d.zoom;
    const dy = (event.clientY - d.start.y) / d.zoom;
    if (!moved.current && Math.hypot(dx, dy) < 3) return;
    moved.current = true;
    if (!d.node) {
      viewport.current?.scrollTo(d.origin.x - dx, d.origin.y - dy);
      return;
    }
    // Keep the original centering offset as the dragged node grows the map.
    setAnchorWidth((previous) => previous ?? width);
    const point = {
      x: Math.max(20, d.origin.x + dx / scale),
      y: Math.max(32, d.origin.y + dy / scale),
    };
    useStore.setState({ graphPositions: { ...positions, [d.node]: point } });
  };

  return (
    <>
      <div className="schema-pane-head">
        <span>Relation Graph</span>
        <div className="graph-tools">
          <button
            type="button"
            className="icon-control"
            aria-label="Zoom out graph"
            disabled={scale <= 0.25}
            onClick={() => setScale(Math.max(0.25, scale - 0.2))}
          >
            −
          </button>
          <button
            type="button"
            className="icon-control"
            aria-label="Zoom in graph"
            disabled={scale >= 2}
            onClick={() => setScale(Math.min(2, scale + 0.2))}
          >
            +
          </button>
          <button type="button" className="text-button" aria-label="Fit graph" onClick={fit}>
            Fit
          </button>
          <button
            type="button"
            className="text-button"
            title="Reset table positions"
            onClick={() => {
              useStore.setState({ graphPositions: {} });
              setAnchorWidth(undefined);
              setScale(1);
              viewport.current?.scrollTo(0, 0);
            }}
          >
            Arrange
          </button>
        </div>
      </div>
      <div
        ref={viewport}
        className="schema-map-wrap"
        onPointerDown={(event) => begin(event)}
        onPointerMove={move}
        onLostPointerCapture={(event) => {
          if (drag.current?.pointer !== event.pointerId) return;
          drag.current = null;
          setDragging(undefined);
        }}
      >
        <div style={{
          width: width * scale,
          height: height * scale,
          overflow: "hidden",
          marginInlineStart: anchorWidth ? `max(0px, 50% - ${anchorWidth * scale / 2}px)` : undefined,
        }}>
          <div
            className="schema-map"
            data-scale={scale}
            style={{ width, height, transform: `scale(${scale})` }}
          >
            <svg className="schema-lines" aria-hidden="true">
              <defs>
                <marker
                  id="schema-arrow"
                  markerWidth="6"
                  markerHeight="6"
                  refX="5"
                  refY="3"
                  orient="auto"
                >
                  <path d="M0,0 L6,3 L0,6 Z" fill="var(--text-tertiary)" />
                </marker>
              </defs>
              {schema.relations.map((r, i) => {
                const from = byName.get(r.parent_table);
                const to = byName.get(r.child_table);
                return (
                  from &&
                  to && (
                    <path
                      key={r.id}
                      d={connection(from, to, i)}
                      className={highlight.includes(r.id) ? "schema-line linked" : "schema-line"}
                      markerEnd="url(#schema-arrow)"
                    />
                  )
                );
              })}
            </svg>
            {nodes.map(({ table, position }) => {
              const ids = links(table.name);
              const outgoing = schema.relations.filter((r) => r.parent_table === table.name).length;
              const incoming = schema.relations.filter((r) => r.child_table === table.name).length;
              return (
                <button
                  type="button"
                  key={table.id}
                  title={table.name}
                  aria-pressed={activeTable === table.name}
                  className={`schema-node ${dragging === table.id ? "dragging" : ""} ${activeTable === table.name ? "active" : ""} ${ids.some((id) => highlight.includes(id)) ? "linked" : ""}`}
                  style={{ left: position.x, top: position.y, width: W, height: H }}
                  onPointerDown={(event) => begin(event, table.id, position)}
                  onMouseEnter={() => setHovered(ids)}
                  onMouseLeave={() => setHovered([])}
                  onFocus={() => setFocused(ids)}
                  onBlur={() => setFocused([])}
                  onClick={(event) => {
                    if (!moved.current || !event.detail) onSelect(table.name);
                  }}
                >
                  <span className="schema-node-name">{table.name}</span>
                  <span className="schema-node-meta">
                    <span>{table.columns.length} columns</span>
                    <span className="schema-node-links">
                      {outgoing} out
                      <span className="dot-sep" />
                      {incoming} in
                    </span>
                  </span>
                </button>
              );
            })}
          </div>
        </div>
        {!schema.relations.length && <p className="schema-map-empty">No relations yet</p>}
      </div>
    </>
  );
}

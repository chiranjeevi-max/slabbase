# SlabBase Design Contract

Status: normative. This document defines the desktop visual and interaction baseline. Any change to these values updates this file and `apps/desktop/tests/ui-audit.spec.ts` in the same change.

Scope: `apps/desktop` in browser and Tauri macOS modes. Rust domain crates (`crates/*`) and workspace storage formats are outside this contract.

## 1. Spatial rhythm and breathing room

The layout uses a 4px base unit and an 8px grouping rhythm.

| Surface | Height | Outer padding | Gap | Control height |
| --- | ---: | ---: | ---: | ---: |
| Main toolbar | 48px | 16px horizontal | 8px inside groups, 16px between groups | 28px |
| Table sub-toolbar | 44px | 16px horizontal | 8px to 10px | 28px |
| Status bar | 26px | 16px horizontal | 12px between items | none |
| Sidebar rows | 30px | 12px sidebar horizontal, 10px row horizontal | 8px icon to label | 30px |
| Inspector | full body height | 16px | 16px section, 12px field | 28px |

Toolbar geometry:

- 48px total height leaves 10px above and below 28px controls.
- The workspace switcher starts 16px from the main pane's left edge.
- The sidebar header is 48px tall and holds the macOS traffic-light reserve on the left plus the sidebar toggle on the right.
- Sidebar section groups (`TABLES`, `FORMS`, `WORKSPACE`) have 20px of vertical separation.
- The sidebar `+` button's visible glyph right edge and the row count right edge share one 10px inset axis.
- Numeric and currency column headers right-align to the same 9px inset as their cell values. The `ID` header and `ID` cell use the same 9px inset.
- The sidebar is 240px by default and resizes from 200px to 300px. The record inspector is 360px by default and resizes from 320px to 480px.
- When both panes are docked, the inspector's effective maximum shrinks first so the workspace keeps at least 540px. This keeps the sub-toolbar intact while preserving the sidebar's 200px to 300px range.

## 2. Viewport and containment laws

- The root shell is exactly `100vw × 100vh`, with `max-width: 100vw`, `max-height: 100vh`, `overflow: hidden`.
- `box-sizing: border-box` applies to every element.
- Every flex or grid parent that holds dynamic content sets `min-width: 0` and `min-height: 0`.
- No chrome container may produce an unintended horizontal scrollbar. This covers the toolbar, sidebar, table sub-toolbar, inspector, status bar, command palette, context menu, and appearance popover.
- Data grids may scroll inside their own viewport when columns exceed the pane. Portal grids may scroll inside their own bordered viewport when columns exceed the inspector. The surrounding chrome must not scroll or clip content outside its bounds.
- Below 1080px viewport width the sidebar becomes a fixed overlay drawer with a scrim, outside-click dismissal, Escape dismissal, and focus return. The main pane keeps its full width.
- Below 1200px viewport width the record inspector becomes a fixed elevated sheet above the grid. The docked inspector appears at 1200px and wider. Above 800px the grid pane keeps at least 480px of width in both modes. Below 800px the sheet leaves a 24px dimmed edge and adds an `.inspector-scrim`; click-outside, the close button, and Escape dismiss it.
- At 800px and narrower the toolbar keeps the sidebar toggle, workspace name, and a 28px search trigger; the view switcher and right toolbar move into `⌘K`. The table sub-toolbar keeps the filter, column select, a 28px `More table actions` menu, and `+ New Record`; `+ Column` and `Export` live in that menu. The status bar hides latency and the journal label. Form Studio and Schema render a width notice with `Back to Table`. The native Tauri minimum width remains 1080px; compact mode is a browser/future-floor contract.
- The containment, overflow, alignment, and virtualization laws are verified at `390x844` and `768x1024` for compact chrome, and at `820x840`, `1024x680`, `1440x900`, `2560x1440`, and `3440x1440` (21:9), with a `5120x1440` super-ultrawide spot check. Layout decisions use the effective width after app zoom, not the raw window width.
- On wide and ultra-wide displays, non-grid content keeps a readable measure: the schema `COLUMNS`/`RELATIONS` editor caps at 960px, form canvases at 920px, modals at 660px to 980px by kind, and empty-state copy at 460px. `DataGrid` uses the full available width so wide tables stay useful.
- Control boundaries meet at least 3:1 in both themes at default contrast: `rgba(0,0,0,0.45)` over the light field resolves to ~3.36:1; `rgba(255,255,255,0.38)` over the dark field resolves to ~3.57:1. Structural hairlines remain below that; they divide rather than identify controls.
- At `prefers-contrast: more`, borders strengthen further and secondary/tertiary text tokens meet at least 4.5:1 against their surfaces.
- Text columns omit the repeated `Aa` type glyph in the grid header. The type remains in the sort tooltip; non-text columns keep a visible glyph. The label aligns with the cell text below it.
- App zoom shortcuts (`⌘+`, `⌘-`, `⌘0`) scale the whole shell in 25% steps from 100% to 200%. The scaled shell still occupies exactly one viewport; media-style layout thresholds follow `window.innerWidth / zoom`, and so do sizes that track the window, such as the compact sheet width. Compact mode starts at an effective width of 800px, including in a workspace with no tables.
- The sidebar hairline runs from `y = 0` to the window bottom. The status bar belongs to the main pane and never cuts through the sidebar.

## 3. Native macOS interaction checklist

### Keyboard focus

- Pointer focus does not draw a ring: `:focus:not(:focus-visible) { outline: none; }`.
- Keyboard focus draws a crisp 2px accent ring on `:focus-visible`. A focused checkbox keeps its ring through the sheet’s exit.
- Active grid and portal cells use a 1.5px inset accent border and do not shift layout. At every app zoom, arrow navigation keeps the active cell clear of the sticky ID column.
- Modals, sheets, the audit drawer, and `⌘K` trap Tab. Dismissal restores focus to the element that opened the surface.
- The sidebar drawer's header close button returns focus to the toolbar toggle.
- In Form Studio the palette supports Tab to focus and Enter or Space to add an item. Palette items also support drag and drop.
- Tab reaches existing Form Studio canvas items. Enter or Space selects the focused item and opens its inspector.
- Icon controls expose the action in their accessible name. Undo and redo read `Undo <action>` and `Redo <action>`, never the bare action label. The search trigger reads `Search records or run a command` at every width.
- Menus close on Escape and outside pointer down, and Escape returns focus to the trigger without closing the layer underneath. When `⌘K` opens over an open menu, the palette owns Escape and the menu stays open. Opening a menu focuses its first item; the arrow keys, Home, and End move between items, Tab closes the menu, and focus follows the pointer. A keyboard-focused item takes the same fill as a hovered one, and only one item is highlighted at a time.
- The view switcher is one tab stop. The arrow keys, Home, and End select and focus a view.
- `⌘K` is a combobox: the input owns focus, names the active option through `aria-activedescendant`, and announces the result count in a polite live region. Escape closes only the palette. Enter that commits an IME composition never runs a result. Undo and redo stay listed while they are available, even in a workspace with no tables.
- Typing in `⌘K` includes table matches at every width. Only the current query may supply record hits. In Schema, toolbar and palette commands use the same selected table.
- Arrow navigation reveals the active grid cell on both axes. A focused column header accepts Option–Left and Option–Right in 16px increments. Option–0 or double-clicking the resize handle restores the type-based width. Dragging the handle never sorts. Columns starting at or below 960px stop at that width. Wider flexible columns resize in both directions by the requested distance.
- A pointer press makes the pressed grid cell active. Focus that bubbles from a sort header or the inline editor never selects a row, and a new sort clears the active cell. A refresh under the same sort, such as an undo that restores an earlier row, keeps the active cell on its record. When that record is removed, the active cell moves to the first fully visible row if the grid has focus; otherwise the next keyboard focus picks it.

### Inactive window

- The app listens to window `focus` and `blur` and writes `data-window-focused="true|false"` on `<html>`.
- When the window is unfocused, active sidebar and grid row tints become neutral macOS gray, `rgba(128, 128, 128, 0.16)`.
- When the window regains focus, the accent tint returns.

### Context menus

- macOS native `NSMenu` is the preferred platform path. This build ships the DOM fallback because the Tauri scope is limited to window chrome and traffic lights.
- The fallback clamps at least 8px from every viewport edge.
- Minimum width is 180px. Row height is 24px. Corner radius is 7px.
- Escape, outside pointer down, and pane scroll dismiss the menu.
- A 1px separator precedes destructive actions.
- A secondary press on a grid row opens the menu without selecting the row or changing the open record.

### Motion

- Sheets enter in 160ms with `cubic-bezier(0.2, 0, 0, 1)`, moving from `opacity: 0; translateY(-6px) scale(0.985)` to identity. Dismissal completes within 110ms.
- `⌘K` and popovers enter in 120ms. Dismissal completes within 110ms.
- The backdrop fades independently behind each sheet. A closing surface becomes inert immediately and stays mounted through its CSS exit. Reopening cancels pending removal. An exiting sheet keeps its last field ring painted as keyboard focus returns to the opener. Toasts stay centered throughout.
- Row selection is immediate. During a read the inspector identifies the requested record and withholds stale inputs. New fields fade in over 100ms. A reserved status slot shows Saved with a 120ms fade after confirmation and clears on edit. Edited text stays still. Only changed computed values in the current record receive a 240ms fading inset highlight.
- Form Studio previews snapped dimensions on the canvas and in the inspector as the pointer moves. Release commits a changed size as one undo step. Escape and pointer cancellation discard the preview. The size guide fades out over 100ms.
- Menu navigation supports arrow keys, Home and End. Escape dismisses the active layer and returns focus to its opener. Tab dismisses menus. Moving the pointer outside an open toolbar menu leaves it open until dismissal or selection.
- Animate `transform` and `opacity` only.
- Under `prefers-reduced-motion: reduce`, transitions last at most 40ms and animate opacity only. Press scaling and spinner rotation stop. App zoom and the corresponding layout change take effect in the same frame.

### Text entry

- Inline grid editors and inspector fields set `dir="auto"` so mixed Arabic/Hebrew and Latin text isolate correctly.
- Enter during IME composition is owned by the input method and never commits or dismisses an editor. Commit resumes after `compositionend`.
- Escape restores the last committed text without writing on blur. Enter completes single-line edits and Command–Enter completes multiline edits. Inline grid editing returns focus to the grid.
- Whole-number input must parse completely and fit the safe integer range. Preserve invalid text for correction. A relation editor searches parent titles in keyset pages of 20 or looks up an exact positive ID with an optional `#`. Choices include the ID to distinguish duplicate titles. Enter preserves an untouched relationship. New relations start empty unless the schema supplies a default.
- Table filtering applies 240ms after typing stops, or immediately on Enter. Escape clears. Leading and trailing spaces are ignored. A sort change never replaces text the user is still typing. The debounce never fires during IME composition; it resumes on `compositionend`.
- Form Studio shows `Unsaved` while the draft differs from the saved layout. A dirty draft survives leaving Form view, switching tables, and the compact-window notice, and is restored with `Unsaved` on return; saving clears it. `New Form` asks before discarding a dirty draft, and so does choosing the saved layout over an unsaved new form. When no item is selected, the form inspector shows a prompt to select one.
- Date-only values round-trip as stored `YYYY-MM-DD` strings in every timezone; rendering never constructs a local `Date` for a calendar-only value.

### Data states and feedback

- Empty workspace: `Create your first table` with `New Table` and `Load Sample Workspace`, plus one sentence explaining tables, columns, and records. The status bar reads `No tables yet`.
- Empty schema: `No tables to relate` with `New Table` and `Load Sample Workspace`.
- Empty table: `No records in <table>` with `+ New Record`. Filtered empty: `No records match “<query>”` with `Clear Filter`.
- Initial load: centered `Loading records in <table>…`; subsequent loads use a `Loading rows` pill. The scroll viewport carries `aria-busy`.
- Page failure with rows: a persistent inline bar `Couldn't refresh records. <plain cause>` with `Retry`; rows stay. The inline bar is the single error surface. A failure with no rows uses a centered `Couldn't load records` + `Try Again` state.
- Inspector autosave reports `Saving…`, then `✓ Saved` or `Not saved` in a polite live region. A saved state persists until the next edit or record change; a failure persists with a `Retry` that replays every field that failed. A later save of another field does not clear that state, and a failed save that a newer save of the same field has superseded offers no retry. A new save of a failed field replaces its failure, and the state reads `Saving…` until every pending save lands. The draft record reports `Couldn't create record. Try again.` in its footer.
- Filtered counts read `1 match` / `0 matches`; unfiltered counts read `3 rows`; a partial keyset read adds `200 loaded`.
- Counts and filtered counts come from the page's `total_rows`, never from the unfiltered table metadata.
- The grid exposes `role=grid`, `rowgroup`, `row`, `columnheader`, and `gridcell`; headers carry `aria-sort`; the viewport carries `aria-rowcount`, `aria-colcount`, and `aria-activedescendant`. Initial empty/loading states are a labelled region, never a grid with non-row children; the page-load pill inside a populated grid is presentational.
- A 24px right-edge fade marks grid overflow until the scroll reaches the end.

### Schema management

- The active table name is a 15px semibold title that is borderless at rest and shows a control border on hover/focus. Select the active table from the relation graph; the schema manager uses the active table name as its title.
- Dragging a node keeps its grab point under the pointer as the map grows. Drag the background to pan. Fit includes every table, even below 25% scale. Arrange resets the positions. Hover highlights linked rows, nodes and paths. Moving the pointer away restores the keyboard highlight.
- Adding a column requires one table. A relation requires two distinct tables. A relation without an eligible child key offers an integer column. Table and column names require visible text.
- One `INDEX` label sits above the checkbox column; each checkbox keeps an `Index <column>` accessible name.
- Column names are borderless at rest and show a control border on hover/focus. Schema rows are 34px.
- `Delete Table…` and `Delete relation …` are neutral at rest and danger on hover. The destructive confirmation remains.
- `No relations yet` is the empty copy; section counts are not repeated in the editor.

### Selection and drafts

- The inspector shows only the record that is currently selected. A read that resolves after a table switch or a newer selection is discarded, and a pending row selection is cancelled by a table switch.
- Double-clicking another row while the inspector is open loads that row into the inspector.
- A visible New Record draft owns the inspector. Grid focus, a delayed single click, and double-click editing must leave its values intact. Hiding the inspector allows row selection again. Keep edits in memory by table and column ID across view and table switches. New Record resumes a hidden draft. Focus the first field on creation and the last edited field on resume. Tab stays inside compact draft sheets.
- Cancel discards the active record draft. A pending draft stays locked across table switches. Storage confirmation clears the submitted draft. If the inspector no longer shows the new record, the confirmation names its table and ID. A failed refresh reports the error separately. Closing the workspace clears all drafts and graph positions.
- With an active form draft, toolbar, menu, palette and keyboard Undo and Redo operate on up to 80 local changes. Exhausting this history never undoes data. Focused text keeps native undo. The audit drawer uses workspace history.
- Form Studio allows the palette to collapse. Arrow keys move the selected item on the layout grid. Resize guides show the pending bounds and release commits a single edit. Read-only Preview follows saves, schema changes, Undo and Redo for the selected or first loaded record. Each portal shows its configured number of rows up to five. An empty column list includes every stored child column.
- A schema refresh preserves local edits. The unsaved indicator compares editable content with the latest saved layout. Each edit made during a save remains a separate Undo step.
- A first save attaches the assigned layout ID to the draft and keeps edits made while the save was pending. Reopening Form before it finishes still shows `Saving…` and prevents a second submission. Selecting another form keeps that form active when an earlier save completes.
- Returning to a saved layout while its write is in progress still shows `Saving…`, even after starting and discarding a new form. Other forms remain editable and saveable. Workspace Undo and Redo are unavailable until all form writes settle.
- A failed save leaves the same edits available for discard. A confirmation applies only to the version of the draft shown when the prompt opened, in the same workspace, table, and layout.
- A save or rename that completes after a table switch preserves the newer table view and record selection.
- A first form save that completes after the user leaves Form view still moves the draft to the saved layout, and Form view reopens on that layout unless the user picked another form; the form never saves twice. A discard confirmed while the save is in flight keeps the saved form's later edits where they are.
- Undo or redo closes the inspector when it removes the selected record. A schema change that moves to another table ends an open New Record draft.
- Sort and filter state never names a column the active table no longer has: a schema change drops it, and a move to another table clears it. The filter column defaults to the first column that can be filtered.
- A filtered grid reports the match count from storage on every page; table metadata counts only an unfiltered view. Until a new filter's first page lands, the status bar reads `Filtering…` instead of a count, and a filter whose page failed shows no count.
- Choosing the active table, a palette record hit, or `⌘N` from Form or Schema view returns to Table view.
- Opening or closing a workspace dismisses the previous workspace's overlays and integrity result. Open, Create, and Load Sample report success only after loading the schema and undo state. A metadata failure leaves the launcher showing the error without adding a recent path. Page errors stay in the grid with Retry.
- Workspace switches run in request order. Only the latest request may show a workspace, update the recent path, or report the outcome. Closing a workspace also supersedes pending loads. A switch waits for submitted table writes and blocks new table submissions until it settles. A previous workspace’s table creation cannot change the selection or show a notification in the current workspace.
- The audit log reloads after undo or redo and loads older entries on request; the status bar shows `100+` while older entries remain. A reload never reopens a drawer the user closed or replaces a newer reload's page, and older pages skip entries that newer changes pushed down. The drawer footer reads `Every change is recorded here.`
- Once a newer read starts for the same record, an older read cannot clear that record's inspector.
- Snap previews use the same grid position and size as the final drop. The inspector and canvas share the layout's row and height limits.
- When a portal switches to another relation, its column list resets to the new child table's defaults.

### Verification, import and reports

- A pending record selection identifies the requested row. A later response cannot replace newer input or report that uncommitted typing was saved.
- Integrity begins at `Check Integrity`, shows progress and allows retry. Only a completed check for the current workspace supplies a result and its timestamp. Audit history buttons include the action when available.
- Import keeps inference and batch controls under Advanced. CSV options disappear for JSON. A change to source options clears preview and validation. Mapping and target changes invalidate validation. Only a nonempty, fully valid report without issues enables import. Reopening starts a new import. An earlier import cannot reset its file or validation. A failed refresh after a committed import reports the number of rows imported.
- Print distinguishes a record ID from a table row count and reflects filtering. A change to scope, layout, options or query invalidates the proof and any pending preview. Table PDF export requires a known count at or below 25,000 rows. Record-only choices appear only for record reports. Only one PDF write may run at a time. Changing the report clears outdated warnings. Closing the sheet never hides a failed write.

### Scroll surfaces

- Scrollbars are thin and overlay-style. The thumb is a translucent neutral token.
- Every scroll pane sets `overscroll-behavior: contain`.
- The sticky grid header and sticky portal header have no shadow at `scrollTop === 0`. Once scrolled, they show a 1px bottom hairline. The surface itself has no permanent heavy border.
- The record history sheet is inline and non-modal inside the inspector. It uses the inspector's 16px padding, caps at 42% of the inspector height, and scrolls inside itself. It never traps focus or dismisses the record.
- The Index Advisor pill is a 20px capsule in the status bar with 11px status typography, one action, and one dismiss control. Long column names ellipsize; the pill never widens the status bar.
- The `⌘K` results list scrolls the active row into view on arrow navigation. A resting pointer never changes the active row; only pointer movement does. The list caps at `min(500px, 100vh - 220px)` and rows are 28px. It has 12 commands when the sidebar is docked and 16 when the sidebar is an overlay; `Undo` and `Redo` are positions 2–3.
- At 390x844 and 768x1024, the shell, toolbar, sub-toolbar, status bar, palette, and inspector sheet stay inside the viewport with no document scroll. The grid may scroll horizontally inside its own viewport.

### Dark mode surfaces

The dark theme steps luminance in this order:

| Surface | Value |
| --- | --- |
| Backdrop | `#0E0E10` |
| Grid and content | `#141416` |
| Sidebar | `#1C1C1F` |
| Toolbar | `#202024` |
| Elevated popover or sheet | `#26262B` |

- Pane separators use `rgba(255, 255, 255, 0.09)`.
- Floating dark surfaces use a 1px outer border of `rgba(255, 255, 255, 0.12)` and a top specular inset of `rgba(255, 255, 255, 0.07)`.

## 4. Theme and customization contract

The `<html>` element carries these attributes:

| Attribute | Values |
| --- | --- |
| `data-theme` | `light`, `dark` (resolved from `system`, `light`, or `dark`) |
| `data-surface` | `solid`, `glass` |
| `data-accent` | `blue`, `graphite`, `indigo`, `teal`, `green`, `orange`, `rose`, `custom` |
| `data-density` | `compact`, `default`, `comfortable` |
| `data-window-focused` | `true`, `false` |
| `data-native` | `true` when the Tauri internals bridge is present |

Component CSS uses semantic variables only. Literal colors live in `apps/desktop/src/styles/tokens.css`.

| Family | Variables |
| --- | --- |
| Backgrounds | `--bg-backdrop`, `--bg-grid`, `--bg-sidebar`, `--bg-toolbar`, `--bg-sheet`, `--bg-elevated`, `--bg-popover`, `--bg-field`, `--bg-control`, `--bg-hover`, `--bg-search`, `--bg-segmented`, `--bg-paper` |
| Borders | `--border-hairline`, `--border-control`, `--border-grid`, `--border-elevated`, `--glass-edge` |
| Glass | `--glass-blur`, `--glass-sheen` |
| Text | `--text-primary`, `--text-secondary`, `--text-tertiary`, `--text-on-accent`, `--text-on-danger` |
| Accent | `--accent`, `--accent-hover`, `--accent-soft`, `--accent-ring`, `--accent-text`, `--accent-on-solid`, `--accent-foreground` |
| Geometry | `--toolbar-h`, `--subtoolbar-h`, `--statusbar-h`, `--sidebar-row-h`, `--grid-header-h`, `--row-h`, `--sidebar-w`, `--inspector-w` |
| Motion | `--ease`, `--motion-sheet-in`, `--motion-sheet-out`, `--motion-popover-in`, `--motion-popover-out`, `--motion-exit`, `--motion-feedback`, `--motion-detail`, `--motion-calculation`, `--motion-reduced` |

### Theme resolution

The default preference is `system`. It follows `prefers-color-scheme` and writes the resolved value to `data-theme`. Explicit `light` and `dark` ignore the media query.

### Surfaces

Solid is the default. Glass changes only chrome: sidebar, main toolbar, status bar, table sub-toolbar, popovers, `⌘K`, appearance popover, context menus, toasts, and overlay drawers. Data grids, paper, and form sheets stay opaque with alpha at or above 0.96.

On macOS, Glass is native window vibrancy, not just CSS alpha:

- `macOSPrivateApi: true` and `transparent: true` are required. The Tauri shell enables the `macos-private-api` feature.
- `set_window_surface("glass")` applies `NSVisualEffectView` with the UnderWindowBackground material and `FollowsWindowActiveState`, so the desktop wallpaper reads through the chrome tints in both themes.
- The native toolbar does not create its own CSS backdrop root, so floating panels can blur the content beneath them.
- `set_window_surface("solid")` clears window effects.
- The native window appearance follows the resolved light or dark theme so the material matches.
- Light Glass chrome tints: sidebar `rgba(245, 245, 247, 0.32)`, toolbar `rgba(251, 251, 253, 0.52)`.
- Dark Glass chrome tints: sidebar `rgba(28, 28, 31, 0.38)`, toolbar `rgba(32, 32, 36, 0.56)`.
- Native Glass popovers and drawers: `rgba(255, 255, 255, 0.64)` Light and `rgba(34, 34, 40, 0.62)` Dark.
- Glass chrome uses `backdrop-filter: blur(28px) saturate(200%)`, a 1px specular border, and an inner top highlight bevel.

Browser Glass has no OS vibrancy. It uses a frosted tint, a subtle sheen gradient, the same 28px blur, and crisp specular edges so Solid and Glass remain clearly distinct.

Under `prefers-reduced-transparency: reduce`, Glass reverts chrome tokens to Solid, removes the filter and sheen, and sends `set_window_surface("solid")` to clear native effects.

### Accent

Seven presets ship with light and dark values. A custom hex picker accepts `#RGB` and `#RRGGBB`. The hex field displays the resolved preset hex for the active theme, and keeps the custom hex value when the custom accent is active.

Derived values:

- `--accent-hover`: `color-mix()` of the accent with black in light mode and white in dark mode.
- `--accent-soft`: translucent accent tint for selection.
- `--accent-ring`: translucent accent ring for focus shadows.
- `--accent-text`: accent mixed with the theme text color for readable selection text.
- `--accent-on-solid`: the more legible of black and white, chosen by relative luminance contrast against `--accent`.
- `--accent-foreground`: alias of `--accent-on-solid` for foreground use on accent fills.

### Density

| Mode | Row height |
| --- | ---: |
| Compact | 26px |
| Default | 29px |
| Comfortable | 34px |

Both table and portal virtualizers derive their row math from the active density value. CSS rows use `--row-h`.

### Persistence

Appearance preferences persist in `localStorage` under `slabbase.appearance.v1` with `version: 1`. The legacy `slabbase.theme` key migrates into the new schema once.

## 5. Enforcement map

| Rule | Playwright check |
| --- | --- |
| Editing safety | `Escape cancels grid and inspector writes and Enter restores grid focus`, `a late write cannot erase newer text or label it saved` |
| Draft ownership | `record drafts survive switching views and tables until cancelled`, `a compact draft traps Tab and restores its values and focus`, `one undo restores a removed form item without undoing data` |
| Search and relationships | `search never activates the previous term`, `relationship fields search labels and reject fractional IDs`, `a relation can be set by ID, cancelled and reopened by label` |
| Grid and design tools | `column edges resize without sorting and reset on double click`, `keyboard navigation keeps the whole active cell in view`, `studio preview shows record data and arrows nudge the design`, `schema keyboard and pointer targets agree` |
| Relationship and history safety | `a grid relationship can be cancelled or chosen without opening the inspector`, `long audit actions keep both history controls inside the drawer` |
| Import | `import keeps advanced settings out of the initial choice`, `CSV changes after validation require another preview` |
| Report scope and status | `integrity starts unchecked and print changes invalidate proof`, `save confirmation clears on edit and delayed proof cannot replace new scope` |
| Shell fits viewport | `shell has no viewport overflow` |
| Chrome containment and scroll width | `chrome containers stay contained` |
| Clipped text and sibling overlap | `chrome text and spacing are clean` |
| Toolbar, sidebar, inspector, status rhythm | `shell rhythm matches the contract` |
| Workspace switcher position | `workspace switcher clears the sidebar divider` |
| Sidebar glyph and count axis | `sidebar plus glyphs share the count axis` |
| Numeric header and cell axis | `numeric headers share the cell axis` |
| Focus rings and trap | `focus rings follow keyboard intent` |
| Inactive window tint | `window blur neutralizes active tints` |
| Context menu clamping | `context menu clamps and dismisses` |
| Motion, resize, feedback and focus | `motion and polish`, `context menu clamps and dismisses`, `every overlay returns focus to its opener after Escape` |
| Reduced motion | `reduced motion collapses surfaces`, `dismissal fades the scrim and releases focus`, `overlay behavior follows viewport budgets` |
| Dark luminance and bevels | `dark surfaces step and bevel` |
| Glass surfaces and native tokens | `glass keeps chrome translucent and grids opaque` |
| Accent hex follows the resolved theme | `accent hex follows the resolved theme` |
| Density virtualizer alignment | `density keeps virtual rows aligned` |
| Theme and preference persistence | `appearance controls persist` |
| Native traffic-light reserve | `native chrome reserves traffic lights` |
| Wide and ultrawide containment | `wide table and long values stay inside the grid viewport` |
| Rapid appearance changes | `rapid density, surface, theme, and inspector bursts keep scroll stable` |
| Record history sheet containment | `record time-travel drawer shows diffs and restores a revision` |
| Index Advisor pill containment | `index advisor pill creates an index and refreshes quietly` |
| Portal density alignment | `portal rows keep density alignment during rapid appearance changes` |
| Destructive error and recovery | `dropping a formula column reports an inline error and keeps state`, `relation-protected table drop, relation drop, and undo restore everything` |
| Overlay focus return | `every overlay returns focus to its opener after Escape` |
| Keyboard-only traversal | `keyboard-only navigation, malformed search, and undo routing` |
| IME and bidi safety | `IME composition Enter does not commit inline or inspector editors`, `mixed RTL and LTR text round-trips without clipping` |
| App zoom and scaling | `125% and 150% app zoom keep every chrome surface contained` |
| High contrast tokens | `high contrast preference strengthens borders and text contrast` |
| Ultrawide readable measure | `ultra-wide forms stay readable while grids use full width` |
| Air-gap boot | `air-gapped boot makes zero external http(s) requests` |
| HiDPI parity | `hidpi borders stay crisp and layout does not drift` |
| Date-only timezone invariance | `calendar dates never shift on display or edit` |
| WCAG 2.2 AA | `axe WCAG 2.2 AA scan finds no serious violations` |
| Stale inspector reads | `a stale inspector read cannot replace a newer table selection`, `a delayed row select is cancelled by a table switch`, `a delayed undo read cannot close a record restored by redo` |
| Inspector follows double-click | `double-clicking another row refreshes an open inspector` |
| Draft isolation | `a delayed grid click preserves a typed New Record draft`, `a grid double-click does not steal an open draft` |
| Form Studio edit retention | `unsaved item edits survive a schema refresh` |
| Form Studio palette | `form palette items support keyboard activation and pointer dragging` |
| Form Studio canvas | `canvas items support keyboard selection and visible focus`, `the snap preview matches palette drops and canvas moves at the right edge`, `the form inspector accepts vertical grid values above 40` |
| Form Studio portals | `changing the portal relation uses columns from the new child table` |
| Form Studio save ownership | `the first form save keeps later Clients edits`, `the first form save keeps later Line Items edits`, `a delayed form save keeps the newer form selection on the same table`, `returning to Form before the first save finishes keeps one layout` |
| Table switches during edits | `a delayed form save keeps the newer table view`, `a delayed table rename keeps the newer table and record selection` |
| Compact window chrome | `compact windows keep chrome contained and actions reachable @compact` |
| Compact Form/Schema guard | `compact windows keep chrome contained and actions reachable @compact` |
| Grid semantics | `the grid exposes row, column, sort, and active-cell semantics` |
| Failed save recovery | `a failed field save keeps the failure visible and retries` |
| Horizontal overflow cue | `horizontal overflow shows a fade until the end` |
| Form dirty guard | `form studio warns before discarding a dirty draft`, `discard after a failed save opens the saved layout`, `discard after a failed save opens the new form`, `a discard prompt cannot replace later form edits` |
| Pending form writes and history | `returning to a saved layout keeps its write pending after discard` |
| Compact WCAG scan | `axe WCAG 2.2 AA scan passes in a compact window @compact` |
| Live filter and filtered counts | `filtering applies while typing and reports matches` |
| Filter IME safety | `filter waits for IME composition to finish` |
| Empty workspace command surface | `an empty workspace never offers table-only commands` |
| Page error recovery | `a failed page read keeps the rows and offers retry` |
| Autosave feedback | `inspector reports a completed autosave` |
| 10,000-row virtualization and cursor paging | `ten thousand rows stay virtualized and page by cursor` |
| Control border and body text contrast | `control borders and body text meet contrast` |
| Grid active cell and sort reset | `a pointer click makes the clicked cell active`, `sorting from a header does not select a row`, `a new sort order clears the stale active cell` |
| Schema changes keep the query valid | `dropping the sorted and filtered column keeps the grid readable`, `the filter column skips a leading computed column` |
| Table view routing | `choosing the active table from Schema view returns to its grid`, `a palette record hit in the active table opens it from Schema view`, `New Record from Schema view opens the draft beside the grid` |
| Layered Escape and palette IME | `Escape in the palette leaves the audit drawer open`, `IME composition Enter does not run a palette command` |
| Workspace-scoped state | `a schema error clears when another table is chosen`, `a record draft ends when an undo removes its table`, `closing the workspace dismisses its overlays and integrity result`, `only a workspace that opened becomes the recent one`, `a schema read failure keeps the launcher error instead of reporting success` |
| Form draft persistence | `an unsaved form survives leaving Form view`, `an unsaved form survives the compact-window notice`, `a saved form clears its draft`, `choosing the saved layout over a new form asks, then restores it` |
| Audit log freshness and paging | `undo inside the audit log reloads its entries`, `older audit entries load on request` |
| Menu, tab, and palette keyboard models | `Escape returns focus to the export button`, `the workspace menu takes focus and supports arrow keys`, `the export menu moves focus with arrow keys`, `the view switcher is one tab stop with arrow-key selection`, `the palette is a combobox that announces its active option` |
| Review edge cases | `a first form save that lands after leaving Form view keeps one layout`, `a failed field stays retryable after another field saves`, `an older select save that fails late offers no stale retry`, `a right-click on another row keeps the open record`, `a filter with a leading space matches like the trimmed text`, `sorting while a filter is pending keeps the typed text`, `a filtered count stays exact after the next page loads`, `closing the audit log while undo reloads it keeps it closed`, `older audit entries keep paging after new changes arrive` |
| Refresh and save ordering | `edits made during a first save return with the new layout`, `a discarded new form's late save leaves the saved form's edits alone`, `undo that restores an earlier row keeps the active cell on its record`, `the palette offers redo after undoing the first table`, `a save started before reselecting a record cannot claim a newer save`, `a field's new save replaces its old failure`, `a failed reload after clearing a filter drops the filtered total`, `a new filter shows no count until its own page lands`, `refocusing the grid after deleting its active record picks a new cell`, `Enter still edits after an undo removes the focused grid's active record`, `a scrolled grid replaces a removed active record with a visible row`, `an older audit reload cannot replace a newer one` |
| Width tiers and zoom | `the compact contract starts at exactly 800px`, `an empty workspace shows the compact notice for Schema`, `app zoom applies the compact layout at the effective width`, `a zoomed compact record sheet stays inside the window`, `the INDEX label stays above the index checkboxes at narrow widths` |
| Inspector after undo and redo | `undo closes the inspector when its selected record is removed`, `redo closes the inspector when its selected record is removed` |

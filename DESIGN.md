# SlabBase Design System

## Overview

SlabBase is a native macOS database, form studio, and report workbench for people who keep operational data in one SQLite file. Its users are studio owners, data stewards, and auditors. They work in long sessions and need to trust what they see.

Its design has one job. Make the data feel calm, exact, and legible. The records are the subject. The interface is the instrument around them.

SlabBase should read like a well-kept ledger: precise alignment, honest structure, and no decoration that competes with the work. It is a professional Mac application.

Four ideas govern the interface:

- **One signal.** Blue marks selection, focus, and the primary action. Nothing else competes. Other accent colors are a deliberate user choice.
- **Structure with hairlines.** Dividers separate without boxing everything in. Cards are reserved for genuinely separate objects: a child portal, a revision, a floating surface.
- **Hierarchy through weight and space.** One UI family, one data face. Size, weight, alignment, and rhythm do the work that borders and color otherwise would.
- **Every state is explained.** Empty, loading, filtered-empty, partial, error, saved, and high-density states all have a clear sentence and a next action.

The visual personality is precise, calm, and native: paper-neutral surfaces, ink typography, one blue, tabular figures, and the rhythm of macOS. Decoration stays out of the data.

## Colors

Light and dark are two surface ladders. Each step has a job: the backdrop recedes, the grid carries the work, the sidebar provides context, the toolbar frames the workspace, and sheets lift only when something floats.

| Role | Light | Dark |
| --- | --- | --- |
| Backdrop | `#F0F1F4` | `#0E0E10` |
| Grid and content | `#FFFFFF` | `#141416` |
| Sidebar | `#F5F5F7` | `#1C1C1F` |
| Toolbar | `#FBFBFD` | `#202024` |
| Sheet, elevated, popover | `#FFFFFF` | `#26262B` |
| Field | `#FFFFFF` | `#1A1A1D` |
| Hover | `#F2F3F5` | `#232328` |
| Code and paper | `#F6F6F8` | `#19191C` |

Ink has three readable levels. Primary is for content, secondary for context, and tertiary for metadata that should recede without disappearing.

| Role | Light | Dark |
| --- | --- | --- |
| Primary text | `#1D1D1F` | `#F2F2F7` |
| Secondary text | `#646469` | `#B0B0B7` |
| Tertiary text | `#6B6B70` | `#9A9AA1` |
| Blue | `#0066CC` | `#148AFF` |
| Accent foreground | `#FFFFFF` | `#000000` |
| Success | `#15803D` | `#4ADE80` |
| Warning | `#9A5B00` | `#FBBF24` |
| Danger | `#D92D20` | `#FF453A` |

Hairlines are faint enough to divide without drawing attention. Control borders are stronger because they identify interactive boundaries: 45% black in light mode and 38% white in dark mode, which resolves to 3.36:1 and 3.57:1 against their surfaces.

Body text reaches 16.8:1 in light mode and 16.5:1 in dark mode. Secondary text reaches 5.7:1 and 7.9:1; tertiary text reaches 4.9:1 and 6.6:1; the accent reaches 5.6:1 and 5.4:1 on the grid. When the system asks for more contrast, borders strengthen and tertiary text darkens.

Blue is the default, but the app ships with Graphite, Indigo, Teal, Green, Orange, and Rose. A custom accent is welcome; the foreground flips to whichever of black or white is more legible against it. The accent is the user's identity on their data, never a second decorative color.

Glass is macOS vibrancy. It belongs to the chrome: sidebar, toolbars, menus, popovers, palette, toasts, drawers. The grid, paper, and form sheets stay opaque so records never sit behind a blur. When the system asks for reduced transparency, Glass becomes solid.

## Typography

One UI family, one data face. Interface text uses the macOS system stack: SF Pro on macOS, with the platform fallbacks. Identifiers, money, counts, shortcuts, and technical values use SF Mono.

| Role | Size | Use |
| --- | ---: | --- |
| Micro | 10px | Eyebrows, uppercase labels, keycaps, type marks |
| Caption | 11px | Metadata, status text, compact controls |
| Small | 12px | Buttons, menus, form labels |
| Body | 13px | Reading text, grid cells, inspector values |
| Title | 15px | Panel and record titles |
| Display | 20px | Empty-state and dialog titles |
| Hero | 28px | Launcher only |

Use regular, medium, and semibold weights. Reserve bold for rare emphasis. Line height is tight for display, snug for labels, and normal for reading. Uppercase labels take generous tracking; display text takes a slight negative track.

Numbers in tables and money are tabular and right-aligned. The decimal points and currency symbols should line up down the column, and the header should share that axis. A number that moves when its value changes is a bug in the reading experience.

## Layout & Spacing

The base unit is 4px, grouped in 8px rhythm. The scale is 4, 8, 12, 16, 20, 24, 32, 40, 48, 64. Those values turn up everywhere: a 16px inspector inset, an 8px gap between icon groups, 12px between fields, 20px between sections.

The shell has a fixed rhythm. A 48px toolbar, 44px table sub-toolbar, 26px status bar, 28px grid header, and 30px sidebar rows. The sidebar is 240px, the inspector 360px, and the grid takes everything else. Rows are 26px compact, 29px default, and 34px comfortable; the user chooses the density and every data view follows it.

## Elevation & Depth

Elevation is functional: a popover lifts, a sheet lifts, a modal lifts. Flat content stays flat, and floating dark surfaces get a thin light edge and a top specular bevel.

## Shapes

Corners are quiet: 4px for small controls, 6px for fields and segments, 10px for sheets and dialogs, full for capsules. Menus use 7px.

## Motion

Motion confirms a change and then gets out of the way. Micro-interactions run in 120ms. Sheets enter in 160ms and leave in 110ms. The command palette enters in 120ms. Use a crisp ease that starts quickly and settles gently, and animate only transform and opacity.

Selection responds immediately. The inspector keeps its frame and fades in the new fields over 100ms. A reserved status slot shows confirmation after a write. When a calculation changes, its inset highlight fades over 240ms while the digits stay still. Form Studio follows the pointer directly and fades the size guide over 100ms after release.

A closing sheet gives keyboard focus back immediately. Its last field ring and backdrop fade with the sheet. When the system asks for reduced motion, every transition collapses to 40ms or less and animates opacity only.

## Accessibility

Accessibility belongs to the visual language. Body text meets 4.5:1 and interface boundaries meet 3:1. Keyboard focus is a 2px accent ring with a soft halo; pointer focus does not draw a ring. Grid cells use an inset ring so text never shifts when navigation moves.

The grid exposes its rows and columns to assistive technology, including sort state, selection, and the active cell. Sheets, dialogs, the audit drawer, and the command palette trap focus, and dismissal returns focus to the control that opened them. The compact inspector dims the workspace and can be dismissed with a click, the close control, or Escape.

Every icon has an accessible name that includes the action. A failed save stays visible and can be retried. A page that fails to load keeps the last good rows and offers a retry. Errors say what happened, what is safe, and what to do next.

## Keyboard

Keyboard navigation is a first-class path through the application.

- `⌘K` opens search and commands.
- `⌘1`, `⌘2`, `⌘3`, `⌘4` move between Table, Form, Schema, and Audit.
- `⌘N` starts or resumes a record draft. `⌘Z` and `⇧⌘Z` undo and redo within the focused text field, active form draft or workspace.
- `⇧⌘I` imports, `⌘P` prints, `⌘,` opens appearance.
- `⌘⌥S` toggles the sidebar; `⌘⌥I` toggles the inspector.
- Arrow keys move through the grid. Enter edits. Escape cancels. On a column header, `⌥←` and `⌥→` resize the column and `⌥0` restores its default width.
- `⌘+`, `⌘−`, and `⌘0` zoom the workspace.

## Voice

Title Case for buttons, menu items, and dialog titles, following macOS convention. Sentence case for prose, status, guidance, and inline feedback. Address the person using the app.

Name the object: table, column, record, relation, form, portal, revision. Use `NULL` only inside a cell; say “empty” in prose. Avoid “please,” “simply,” “just,” “oops,” and exclamation marks. An error says what happened, what is safe, and the next action.

A label names what the person can do. A status names what happened. The filter reads `Search Name…`; the column control beside it reads `in Name`.

## Components

### Shell

The shell is a sidebar, a main column, and an inspector. The sidebar holds tables, forms, and workspace tools; it can collapse, and on a narrow window it becomes an overlay. The inspector docks beside the grid when there is room, becomes a sheet below 1200px, and becomes a near-full-width sheet below 800px. The compact window trades the view switcher and secondary toolbar for the command palette and a small More menu.

### Table

The table is the center of the product. A filter sits above the grid, scoped to a named column, and applies as the user types. The active filter reports matching records. Loaded rows and total rows are separate facts.

The header is quiet: text columns do not repeat a type icon, the type is available in the sort tooltip, and the sort mark appears on intent. Rows are compact, selected rows carry a light accent, and the focused cell has an inset ring. Empty space below the last row belongs to the table.

Column widths follow the field type. Drag the edge of a header to resize it or double-click the edge to reset it. When columns exceed the pane, the grid scrolls inside itself and a soft fade marks the hidden edge. When a page fails, the rows stay and an inline bar offers a retry. When a filter finds nothing, the empty state offers to clear it.

### Inspector

The inspector is a record surface. Its header carries the table, the record id, the record title, the save state, and the tools for history, deletion, and closing. A saved record says `✓ Saved`; a failure says `Not saved` and offers a retry. The state belongs to the record, so it changes when the record does.

Sections are uppercase labels with a hairline rule. Short fields pair on a line; long fields take the full width. Child records appear as bordered portals with a count and a direct add action. A new record uses the same surface, with Cancel and Create at the foot.

Linked fields offer a searchable list with both the title and record ID. A user can type a title or paste an ID. The invoice inspector places amounts on a common right edge and separates the total with a rule. Navigation keeps new record drafts in memory until creation, cancellation or workspace closure.

### Schema

Schema is a first-class surface beside the table. The active table name is the title; the column editor and the relation graph sit side by side. Column names are text at rest and gain a control edge only on hover or focus. One Index label heads the checkbox column. Relationships read `Parent → Child.Column`, and every destructive action is quiet until hover and confirmed before it commits.

Hovering or focusing a relationship highlights its path and tables. Drag a table to reposition it or drag empty space to pan. Fit shows the graph at a smaller scale if needed. Arrange returns to the default positions.

### Form Studio

Form Studio is a drafting surface: a 12-column grid with a field palette, a canvas, and an inspector for position and binding. Fields, sections, labels, and child portals are placed directly. The snap preview matches the final drop. A dirty draft says `Unsaved` and is kept while the person looks elsewhere: leaving Form view, switching tables, or narrowing the window brings it back unchanged. Starting a new form, or returning to the saved one, asks before discarding it.

Design mode supports a collapsible palette and arrow-key nudging. Resize handles show a guide until release. Preview shows the draft with real data in a read-only surface, including up to five rows per portal.

### Command palette

The palette gives the keyboard one place to search commands, tables, and records. It is 540px wide on a full window and narrows with the window. The active row stays in view as the arrows move, and a resting pointer never steals the selection. Focus stays in the search field; assistive technology hears the active result and the result count. In an empty workspace it offers only what can actually be done.

### Import, print and integrity

Import leads with the file and format. Advanced holds the inference and batch settings. Changes that affect parsing require a fresh preview and validation. Print identifies the selected record or the number of rows and clears the preview when its inputs change. The status bar offers Check Integrity until the first check completes. Result details include the time of the check.

### Recovery

If the interface fails to render, the window becomes a calm recovery page with Reload and Copy Details. The workspace file stays safe.

## Do's and Don'ts

**Do** keep one primary action per surface. Align column labels with their cells. Right-align numbers. Show what is loaded and what is total. Use hairlines to divide; use a box only for a separate object. Keep hover and focus changes under 120ms. Let the user choose density.

**Don't** add a dashboard of KPI cards. Don't use decorative purple or indigo gradients. Don't put cards inside cards. Don't repeat the same type icon on every column. Don't hide the only navigation behind hover. Don't make a destructive action the most saturated thing on screen. Don't animate layout properties. Don't use glass behind data. Don't add a second accent for decoration.

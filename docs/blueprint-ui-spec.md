# Blueprint UI redesign — spec

Redesign of the sysdes visual identity, chosen from three mockup directions
(mockups: https://claude.ai/code/artifact/cc674446-83bc-48d6-b15e-43eaed09256b —
the "Revised — your pick" mockup at the top is the target).

**Concept:** the architecture reads as a cyanotype engineering drawing —
prussian-blue drafting sheet, fine grid, thin light "ink" linework, monospaced
uppercase labels, corner ticks on components, a title block on the sheet, and
SLOs as PASS/FAIL inspection stamps — with two deliberate departures from pure
blueprint monochrome:

1. **Traffic-class lines** (borrowed from the transit-map option): every edge
   is drawn in the color of the traffic class flowing over it, with a legend
   overlay on the canvas.
2. **Legible components** (borrowed from the whiteboard option): nodes keep
   their emoji icon and full plain label ("Load Balancer", "App Service") —
   no drafting codes like SV-01. Type identification stays at a glance.

This is a pure UI change. No engine, worker, persistence, or problem-schema
changes, with one small exception: a read-only helper to resolve effective
classes per edge (see §4).

---

## 1. Design tokens (`src/index.css`)

Replace the current dark-slate palette:

```css
:root {
  --bg: #0e3355;          /* prussian sheet ground */
  --bg-deep: #0b2a47;     /* vignette edge / recessed surfaces */
  --panel: #0d2f4f;       /* side panels, topbar, transport */
  --panel-2: #164a73;     /* raised surfaces, hover, inputs */
  --border: rgba(216, 233, 244, 0.55);  /* panel seams: 1px "ink" lines */
  --border-dim: rgba(216, 233, 244, 0.25);
  --text: #d8e9f4;        /* ink */
  --muted: #8fb3c9;       /* dim ink */
  --accent: #6fd0ff;      /* interactive highlight (matches read-line blue) */
  --green: #a9d7b8;       /* PASS stamp */
  --amber: #ffb84d;       /* caution / warnings */
  --red: #e8a9a9;         /* FAIL stamp */
  --edge: rgba(216, 233, 244, 0.6);  /* fallback edge ink */
}
```

Class-line palette (new, see §4): `#6fd0ff` (light blue), `#ffb84d` (amber),
`#c9a2f5` (lilac), `#8fe3c0` (mint), `#f5a2c0` (pink), `#e8d98a` (sand) —
assigned to a problem's traffic classes in definition order, cycling if >6.
Chosen to stay distinguishable on the prussian ground; keep ≥3:1 contrast
against `--bg`.

Typography: monospace everywhere — the drafting character comes from the type.

```css
font-family: ui-monospace, "SF Mono", Menlo, Consolas, "Liberation Mono", monospace;
```

- Panel headings / group titles / SLO stamps / buttons: uppercase,
  `letter-spacing: 0.14em`, 10–11px, `--muted`.
- Node labels: uppercase, `letter-spacing: 0.06em`, 600 weight.
- Numbers keep `font-variant-numeric: tabular-nums` (already present).
- No webfonts; system monospace stack only.

Shape language: **square corners.** Remove border-radius from buttons, inputs,
panels, nodes, chips, modals (radius 0 everywhere; the current 6–12px radii
go away). Buttons become 1px ink outlines on transparent ground with a
`2px 2px 0` hard shadow in dim ink; `button.primary` is inverted (ink
background, `--bg` text).

## 2. Canvas as drafting sheet (`DesignCanvas.tsx`, `index.css`)

- Background grid: replace the dot `<Background gap={24} />` with two stacked
  React Flow `<Background variant="lines" />` layers — minor grid 12px at
  `rgba(216,233,244,0.055)`, major grid 60px at `rgba(216,233,244,0.09)`.
- Sheet ground: subtle radial lift toward one corner
  (`radial-gradient(ellipse at 30% 20%, #164a73 → #0e3355 → #0b2a47)`) on
  `.canvas-wrap`.
- **Title block** (new overlay component, bottom-right of the canvas): a small
  bordered table — project name, "SHEET 1/1 · SCALE NTS", and in sim mode the
  sim clock (`T+HH:MM:SS`). Purely decorative; hidden below ~700px canvas
  width.
- React Flow `Controls` restyled to match (transparent, ink borders).
- Selection marquee: dashed ink border, `rgba(111,208,255,0.08)` fill.

## 3. Nodes (`SysNode.tsx`, `index.css`)

Keep the existing DOM (icon + label + statline + extraLine). Restyle:

- Card: `background: rgba(11,42,71,0.72)` (readable over grid), 1px solid
  ink border, no radius, `position: relative`.
- **Corner ticks**: two 7px L-shaped marks on opposite corners via
  `::before`/`::after` (top-left: right+bottom ink borders at -4px; bottom-right
  mirrored) — the drafting-registration-mark look from the mockup.
- Label row: emoji icon at 15px, then the node's full label, uppercase.
- Statline / extraLine: `--muted`, 10.5px, uppercase.
- States:
  - selected: `box-shadow: 0 0 0 1px var(--accent)` plus accent border.
  - has-issue: amber border (keep) + existing `!` badge, badge squared.
  - sim heat: keep the `heatColor()` border ramp but retune the stops so the
    calm end is dim ink rather than green — heat < 0.5 shows no tint (border
    stays ink), then ramps ink → amber → red. Optionally add a cross-hatch
    fill (repeating-linear-gradient at 45°) whose opacity scales with heat ≥
    0.9 — the "hot component gets dense hatching" idea; keep it subtle.
  - dead: keep 0.45 opacity + 💀; dropping: keep pulse, retint to `--red`.
- Handles: 6px squares (not circles), ink fill, accent on hover.
- GroupNode region/note boxes: dashed ink borders, uppercase letterspaced
  labels; region tint keeps the group's color at low opacity.

## 4. Edges — traffic-class lines

The centerpiece. Each edge renders in the color(s) of the traffic classes it
carries.

**Resolving effective classes per edge** (new helper, suggested home
`src/engine/graph.ts` or `src/ui/canvas/classFlow.ts`):
`edgeClassIds(graph, problemClasses): Map<edgeId, string[]>`. An edge with
non-empty `classIds` carries exactly those; an edge with empty `classIds`
carries every class that *reaches* `e.from`. Compute reachability per class by
BFS from the source nodes that emit it, following the same carries-class rule
already used by `edgesFor()` in `graph.ts:102`. Memoize in `DesignCanvas`
alongside the existing `compileGraph` memo.

**Color assignment** (new module `src/ui/classColors.ts`):
`classColor(classId, problem)` → hex from the class-line palette (§1) by index
of the class in the problem's class list. Deterministic across sessions.
Sandbox mode with no classes: fall back to `--edge` ink.

**Rendering** (custom edge type in `DesignCanvas.tsx`, e.g. `ClassEdge`):
- 1 class → single bezier path in that class's color.
- 2 classes → two parallel paths offset ~±2.5px perpendicular to the path
  (React Flow custom edge; reuse the same `getBezierPath` with shifted
  source/target y, or render two `<path>`s with `transform`).
- ≥3 classes → single neutral ink path (avoid spaghetti), tooltip/label still
  lists classes.
- Edit mode: keep the current routing label (class ids, probability %, ↻, ⛉)
  but render class ids in their line colors.
- Sim mode: keep rps→width scaling and animated dashes; the dash animation on
  a colored line is the "trains on the line" effect. Sim-state overrides trump
  class color for the whole edge: breaker open → `--red` + "⛔ open"; breaker
  probe / retries → `--amber` (existing logic in `DesignCanvas.tsx:150-160`
  keeps precedence, just with the new base stroke).
- Edge labels: uppercase mono 9px, dim ink, `--bg` text background.

**Legend** (new overlay component, bottom-left of canvas, above the changes
log): bordered box titled "TRAFFIC CLASSES", one row per class — a short
colored line swatch + class name (+ current class rps in sim mode). Hidden
when the problem has no classes.

## 5. Panels & chrome (`index.css`, minor component tweaks)

- **Topbar / palette / inspector / metrics drawer / transport**: `--panel`
  ground, 1px ink seam borders, uppercase letterspaced section headings with a
  dashed underline (`border-bottom: 1px dashed var(--border-dim)`).
- Palette items: emoji icon + full name (unchanged content), hover = 1px ink
  outline, no fill shift.
- Inspector fields: label left in dim ink, value inputs right; inputs
  transparent with 1px ink border, square. Field-group titles per heading
  style above.
- **SLO ticker** (`SloTicker.tsx` styles): chips become inspection stamps —
  square, 1px border, uppercase 10px letterspaced, `--panel` fill. `ok` =
  green ink with a double-struck inset border
  (`box-shadow: inset 0 0 0 2px var(--bg), inset 0 0 0 3px var(--green)`);
  `amber` = amber, tilted ~-2°; `fail` = red, tilted, 600 weight. (Tilt on
  non-passing stamps only — a stamp slammed on the sheet.)
- **Transport bar**: ink-outline play button, speed buttons as a squared
  segmented control (active = inverted ink), range input restyled with a thin
  ink track and a small diamond (rotated square) thumb, clock in dim ink as
  `T+HH:MM:SS / 24:00:00`.
- **Changes log**: same panel treatment; detail values stay amber.
- **Charts** (`Chart.tsx` / `.chart-svg`): plot ground `--bg-deep`, faint ink
  gridlines, series in ink/accent, threshold line dashed `--red` (keep),
  breach shading keep. Where a chart is per-class, use the class line colors.
- **Scorecard modal**: styled as the drawing's inspection report — square
  modal, ink border, grade rendered as a big stamped letter (double-struck
  border like SLO pass stamps; red for D/F), rows keep pass/fail tinting.
- **Home screen**: same tokens; problem cards as bordered "drawing index"
  cards — square, ink borders, uppercase titles, difficulty as tick marks,
  grade chip as a mini stamp. Keep layout/grid as is.

## 6. Out of scope / invariants

- No changes to: engine semantics, sim worker, persistence format, problem
  definitions, tests under `tests/` (except UI snapshots if any).
- Emoji icons stay (they're the type identifier); no icon redraw in this pass.
- `colorMode="dark"` stays; the app remains single-theme (the blueprint IS the
  theme). `color-scheme: dark` stays so native inputs render correctly.
- Keep all existing interactions (drag, connect, marquee, multi-select,
  sim-mode locking) untouched.

## 7. Acceptance checklist

Implemented 2026-07-07; verified via Playwright screenshots of home, editor,
sim, and scorecard views. One deviation: the traffic-class legend sits
**top-left** of the canvas (bottom-left is occupied by the zoom controls and
the cost/changes corner panels). Grid amendment honored: the drafting grid is
drawn only by the React Flow Background layers, so it exists solely on the
diagram canvas — panels, topbar, and home screen are flat blueprint surfaces.

- [x] Editor reads as a blueprint: prussian ground, two-level grid, ink
      panels, mono uppercase labels, title block bottom-right.
- [x] Every node shows emoji + full name, corner ticks, and is identifiable
      by type at a glance. No abbreviation codes anywhere.
- [x] With the URL-shortener problem loaded, read and write edges render in
      two distinct line colors end-to-end (source → LB → service → cache/SQL),
      and the legend (top-left) matches.
- [x] An edge restricted via `classIds` shows only that class's color; an
      unrestricted edge downstream of both classes shows parallel lines
      (2 classes) or neutral ink (3+).
- [x] Sim mode: line width still scales with rps, animation runs along class
      colors, breaker/partition/retry states override to red/amber, heat ramps
      node borders ink→amber→red, PASS/FAIL stamps update.
- [x] Home screen, scorecard, changes log, traffic editor, and metrics drawer
      all use the new tokens (no leftover slate `#161b24`-era colors).
- [x] `npm run check` passes (146 tests).

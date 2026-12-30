# Figtree Design System

The editor UI is built on a small, token-driven design system inspired by
[Astryx](https://astryx.atmeta.com/): warm paper surfaces, a monochrome ink
accent, one blue brand hue, generous radii, soft layered shadows, and
Figtree / JetBrains Mono typography.

Everything lives in two places:

- **Tokens & base styles** — `src/styles/tokens.css`, `src/styles/base.css`
- **React primitives** — `src/components/ui/` (import from `./ui/index.js`)

`src/main.jsx` imports `tokens.css → base.css → ui.css` once, at the top of
the app. Component stylesheets consume the tokens; they never redefine
colors, spacing, or radii locally.

## Theming

All color tokens use CSS `light-dark()`, so a single definition flips with
`color-scheme`:

- Default: follows the OS (`prefers-color-scheme`).
- Pinned: `<html data-theme="light|dark">`, managed by `src/hooks/useTheme.js`
  and persisted to `localStorage["figtree-theme"]`. The header theme button
  cycles light → dark → system.

Third-party renderers that cannot consume CSS variables are themed in JS:
`src/hooks/useResolvedTheme.js` reactively reports the resolved scheme for
Mermaid (`theme: "neutral" | "dark"`) and ReactFlow (`colorMode`).

## Tokens (subset)

| Group | Examples |
| --- | --- |
| Surfaces | `--color-background-body / -card / -subtle / -inset / -hover / -popover / -code` |
| Text | `--color-text-primary / -secondary / -tertiary / -disabled / -inverted` |
| Borders | `--color-border / -strong / -subtle`, `--border-width` |
| Accent | `--color-accent / -hover / -active / -muted`, `--color-on-accent` (monochrome ink) |
| Brand | `--color-brand / -hover / -muted`, `--color-on-brand` (single blue) |
| Status | `--color-{success,danger,warning,info}` + `-muted` variants, `--color-on-*` |
| Code | `--color-code-{text,keyword,string,number,function,comment,punctuation}` |
| Spacing | `--space-1 … --space-10` (4px base) |
| Radius | `--radius-xs/sm/md/lg/xl/full` (6 → 9999px) |
| Type | `--text-2xs … --text-3xl`, `--font-weight-*`, `--leading-*`, `--font-sans`, `--font-mono` |
| Elevation | `--shadow-xs … --shadow-xl`, `--shadow-focus` |
| Motion | `--duration-{fast,normal,slow}`, `--ease-{out,in-out,spring}` |
| Focus | `--focus-width`, `--focus-offset` |
| Layers | `--z-{base,raised,dropdown,sticky,modal,toast,tooltip}` |

Shadows compose from `--shadow-tint` (the per-scheme shadow hue) so light
mode stays airy and dark mode stays deep without duplicating every token.

## Primitives (`src/components/ui/`)

| Component | Key props |
| --- | --- |
| `Button` | `variant: primary\|secondary\|tertiary\|danger`, `size: sm\|md`, `loading`, `icon`, plus button props |
| `IconButton` | `icon`, `label` (required; drives aria-label + title), `variant`, `size`, `loading` |
| `Badge` | `tone: neutral\|brand\|success\|warning\|danger\|info` |
| `Card` | `as`, `padded`, `interactive` |
| `SegmentedControl` | `options: [{value,label,icon?}]`, `value`, `onChange`, `size`, `ariaLabel` |
| `Tabs` | `items: [{value,label,icon?,badge?}]`, `value`, `onChange`, `ariaLabel` |
| `Switch` | `checked`, `onChange(checked)`, `label`/`description` (row mode), `inputClassName` |
| `Select` | native `<select>` wrapper; `options` or children, `size`, spread props (`aria-label`, …) |
| `TextInput` | native `<input>` wrapper; `leading`/`trailing` slots, `size` |
| `Modal` | `open`, `onClose`, `title`, `width: sm\|md\|lg`, `footer`; Escape + scrim close, focus restore |
| `EmptyState` | `icon`, `title`, `hint`, `action` |
| `Spinner` | `size` |
| `Icon` | `name` (see `Icon.jsx` glyph map), `size`, `strokeWidth` |

Conventions:

- Prefer primitives over hand-rolled markup; prefer tokens over literals.
- `SegmentedControl`/`Tabs` render plain buttons with `aria-pressed`
  (deliberately not `role="tab"` — tests query by button role).
- `Switch` renders a real `input[type=checkbox]` so form semantics and test
  selectors (`input[type="checkbox"].schema-toggle`) keep working.

## Third-party integration notes

- **vanilla-jsoneditor** (`CodeMirrorEditor.jsx`): every `--jse-*` variable is
  remapped to Figtree tokens in `CodeMirrorEditor.css`. The library injects
  svelte-scoped styles at runtime whose selectors out-specify plain rules, so
  the chrome overrides use narrowly-scoped `!important` (vendor overriding).
  Use `createJSONEditor`, not the deprecated constructor.
- **@xyflow/react** (`ERDiagramPanel.css`): canvas theming is done entirely
  through `--xy-*` variables mapped to tokens; `colorMode` follows
  `useResolvedTheme()`.
- **graphql-voyager** (`VoyagerPanel.css`): ships fixed light colors; a scoped
  dark-scheme override set (pinned + system) retunes its panels/text.
- **Mermaid**: initialized per resolved theme (`neutral` / `dark`).
- **@graphql-codegen**: Node-only; aliased to `src/lib/browser-stubs/` in
  `vite.config.js` so the converter barrel can be evaluated in the browser.
  The web app never calls `generateTypeScript`.

## Preserved test contracts

The Jest suite (200 tests) depends on these hooks — keep them when restyling:

- Classes: `.schema-manager`, `.sidebar`, `.schema-item-content`,
  `input[type="checkbox"].schema-toggle`, `.sdl-display` (overflow auto),
  `.stats-display` (overflow-y auto, has children), `.section-header`,
  `.voyager-legend` (absent in per-subgraph mode).
- Accessible names: `/generate/i` button; `Diagram`, `Mermaid`,
  `Export Mermaid`, `Export D2`; `Supergraph`, `Per-Subgraph`;
  `Select subgraph` (select label).
- Exact strings: `No supergraph available. Generate subgraphs first.`,
  `No subgraph selected.`
- Avoid the word "generate" in always-visible copy other than the Generate
  button (a test falls back to `queryByText(/generate/i)`).

## Dev commands

```sh
pnpm dev        # vite dev server (port 5176)
pnpm build      # production build → dist/
pnpm test       # jest (200 tests)
```

Preview a production build without stale-cache surprises:

```sh
node ../../.cache/serve-nocache.mjs   # serves dist/ with Cache-Control: no-store on :5199
```
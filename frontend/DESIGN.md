# Giga-Vox Design System Specification (`DESIGN.md`)

> Single source of truth for visual direction, OKLCH semantic tokens, typography, spacing, and canonical UI primitives in `frontend/`. Read before creating or modifying any screen or component.

## 1. Aesthetic Direction & Density
- **Product Domain & Tone**: Professional CPU-only audio transcription & speech-studio workspace («Acoustic Obsidian» dark studio default + «Studio Paper» warm light parity). Crisp, high-precision, tactile, calm utilitarian tooling inspired by mastering consoles and modern developer workspaces.
- **Density Tier**: `comfortable` on primary studio workflow (Transcription), `compact` on operational views (Tasks table, Workers telemetry, Tokens).
- **Theme Support**: `dark-first + light parity` (`html.dark` default; `html.light` toggled via header/sidebar control, persisted in `localStorage['gv_theme']`).
- **Signature Accent**: Warm Studio Amber-Copper (`oklch(0.755 0.155 68)` in dark / `oklch(0.56 0.155 58)` in light) reserved strictly for primary CTAs, audio playhead, active nav indicator, and `:focus-visible` rings. Semantic status hues (emerald = online/completed, sky = processing/client, amber = queued/warning, coral-red = failed/destructive) carry functional meaning only.

## 2. Typography Scale & Font Stack
- **Sans / UI**: `--font-sans: 'Plus Jakarta Sans', 'Inter', system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif`
- **Monospace (timecodes, RTF, IDs, code, metrics)**: `--font-mono: 'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace`
- **Scale & Rules**:
  - Page Title (`h1`): `24px / 1.25`, `600`, `tracking: -0.02em`
  - Section Header (`h2`): `16–18px / 1.35`, `600`, `tracking: -0.015em`
  - Card / Control Title (`h3`): `14–15px / 1.4`, `600`
  - Body / Transcript Copy: `14–15px / 1.6`, `400` (`max-w-[72ch]` on reading prose)
  - Secondary / Table / Metadata: `12–13px / 1.4`, `500` (never below `12px`)
  - **Numeric Rule**: `font-variant-numeric: tabular-nums` (`tabular-nums`) is mandatory on all timestamps, audio durations, RTF, progress %, CPU/RAM figures, counters, and numeric table columns.

## 3. Semantic Color Tokens (OKLCH / CSS Variables)

| Token | Dark (`.dark`, default) | Light (`.light`) | Usage |
|---|---|---|---|
| `--background` | `oklch(0.145 0.008 255)` | `oklch(0.975 0.005 80)` | Application canvas |
| `--surface` | `oklch(0.185 0.009 255)` | `oklch(0.995 0.003 80)` | Primary panels, cards, drawers |
| `--surface-raised` | `oklch(0.225 0.010 255)` | `oklch(0.955 0.006 80)` | Inputs, interactive hover states |
| `--surface-subtle` | `oklch(0.165 0.008 255)` | `oklch(0.945 0.006 80)` | Sidebar, table headers, quiet inner bands |
| `--foreground` | `oklch(0.955 0.006 255)` | `oklch(0.180 0.012 255)` | Primary text (WCAG AAA/AA $\ge 11:1$) |
| `--muted-foreground` | `oklch(0.685 0.012 255)` | `oklch(0.450 0.014 255)` | Secondary labels, hints, metadata ($\ge 5:1$) |
| `--border` | `oklch(0.285 0.010 255)` | `oklch(0.880 0.008 80)` | `1px` structural hairlines |
| `--border-strong` | `oklch(0.365 0.012 255)` | `oklch(0.780 0.012 80)` | Focused/hovered borders |
| `--primary` | `oklch(0.755 0.155 68)` | `oklch(0.560 0.155 58)` | Single primary CTA, playhead, active nav |
| `--primary-hover` | `oklch(0.805 0.145 68)` | `oklch(0.500 0.155 58)` | Primary button hover |
| `--primary-foreground` | `oklch(0.155 0.015 68)` | `oklch(0.990 0.004 80)` | Text on `--primary` ($\ge 4.6:1$) |
| `--primary-soft` | `oklch(0.260 0.045 68)` | `oklch(0.940 0.040 68)` | Subtle active highlight / operator role tint |
| `--success` / `--success-soft` | `oklch(0.73 0.15 155)` / `oklch(0.23 0.04 155)` | `oklch(0.45 0.14 155)` / `oklch(0.93 0.035 155)` | Online workers, completed tasks |
| `--info` / `--info-soft` | `oklch(0.72 0.13 230)` / `oklch(0.23 0.04 230)` | `oklch(0.47 0.14 235)` / `oklch(0.93 0.035 235)` | Processing state, client speaker role |
| `--warning` / `--warning-soft` | `oklch(0.78 0.15 80)` / `oklch(0.25 0.045 80)` | `oklch(0.53 0.15 72)` / `oklch(0.94 0.04 75)` | Pending queue, degraded cluster |
| `--destructive` / `--destructive-soft` | `oklch(0.66 0.19 25)` / `oklch(0.24 0.055 25)` | `oklch(0.53 0.20 25)` / `oklch(0.94 0.04 25)` | Errors, failed tasks, delete confirmation |
| `--ring` | `oklch(0.755 0.155 68)` | `oklch(0.560 0.155 58)` | `:focus-visible` 2px focus ring |

## 4. Spacing, Radius & Elevation Scale
- **Spacing Grid**: Strict `4px` / `8px` rhythm (`4, 8, 12, 16, 24, 32, 48px`). Internal card padding (`16px`–`20px`) is always tighter than outer section gaps (`24px`).
- **Border Radius**:
  - Controls / inputs / buttons: `8px` (`--radius-sm`)
  - Cards / panels / modals / drawers: `12px` (`--radius-md`)
  - Status pills / toggle tracks: `9999px`
- **Elevation**: Rely on `1px solid var(--border)` and subtle surface luminance shifts in dark mode; crisp low-alpha elevation shadow only on floating overlays (`Modal`, `Drawer`, `Toast`).

## 5. Canonical UI Primitives & Architecture Map
- **Primitives (`src/components/ui/`)**:
  - `Button`, `Card`, `Badge`, `Input`, `Select`, `Switch`, `Dropzone`, `Toast` (`ToastProvider` + `useToast`), `Skeleton`, `EmptyState`, `Modal`, `Drawer`, `Tabs`.
- **Layout & Shell (`src/components/`)**:
  - `Layout` (desktop `248px` sidebar + live cluster indicator + theme toggle + mobile `390px` header & slide-over navigation drawer), `ProtectedRoute`.
- **Feature Modules (`src/features/`)**:
  - `auth/` — `LoginView`
  - `transcription/` — `TranscriptionWorkspace`, `AudioUploadPanel`, `StageStepper`, `InteractiveAudioPlayer`, `TranscriptResultPanel`, `RecentHistoryStrip`, `utils/export.ts` (`.txt`, `.srt`, `.vtt`, `.json`)
  - `tasks/` — `TasksView`, `TaskDetailDrawer`, `TaskEventTimeline`
  - `workers/` — `WorkersMonitoringView`, `WorkerCard`, `ClusterStatusIndicator`
  - `tokens/` — `TokensAdminView` (modal create, one-time reveal + copy, confirm-delete modal)
  - `statistics/` — `StatisticsView` (KPI cards + Recharts charts)
  - `docs/` — `DocsView` (GigaAM v4 `curl`, JS, Python, Go snippets with copy)
- **Icons**: `lucide-react`, `16px` (`w-4 h-4`, `strokeWidth={1.75}`) inside buttons/inputs; `aria-hidden="true"` on decorative icons, explicit `aria-label` on icon-only buttons.

## 6. Hard Constraints ("Never Do")
- Never introduce raw `#hex` colors or arbitrary palette classes (`bg-purple-600`, `text-gray-400`) outside `src/index.css` token definitions.
- Never nest bordered cards inside bordered cards — separate inner sections with `divide-y divide-border`, `space-y-4`, or flat `bg-surface-subtle` bands.
- Never use gradient headings (`bg-clip-text`), glowing neon shadows, decorative `border-l-4` stripes, `window.confirm`, or `transition-all`.
- Never put JWT/tokens in URL query strings (use `fetch()` + `Authorization: Bearer` for SSE and audio endpoints).
- Never allow horizontal document overflow at `390×844` mobile or `1440×900` desktop (`min-w-0`, `truncate`, `overflow-x-auto` on tables).

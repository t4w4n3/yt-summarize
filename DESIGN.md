# Design System: Summarize YT

> Reference for UI tokens and components, plus the principles behind them. Normative when changing the UI; see [README.md](README.md) for product docs and [AGENTS.md](AGENTS.md) for contributor tasks.

## Overview

### Creative North Star: "The One-Bit Study Workstation"

Summarize YT is a small, tactile desktop for one serious task: turning a video into a study artifact worth keeping. The interface borrows from early one-bit desktops and HyperCard-like work surfaces: black-and-white pixels, stippled grays, title bars, windows, and inverse pressed states. The visual language makes the pipeline feel inspectable rather than magical.

The system is intentionally flat, high-contrast, and slightly physical without becoming nostalgic decoration. The acid-lime accent marks live state and the next useful action; it is never used as general ornament. Content remains the product: the input window gives the source and pipeline priority, while the note window is ready to become the largest reading surface.

**Key Characteristics:**

- Black ink, paper white, ordered dither, and one acid-lime live state.
- One-pixel desktop geometry: rectangular windows, title bars, square controls.
- Monospace operational copy paired with a pixel display face for window titles.
- Status is explicit: queued, working, done, and error states are named in place.

## Colors

The palette is restrained and binary first; lime is the single signal color and red is reserved for recovery.

### Primary

- **Acid Lime** (`#d9ff3f`): Primary action, active pipeline step, live status LED, and selected output state.

### Neutral

- **Workstation Paper** (`#f4f4f0`): Dithered desktop ground.
- **Window White** (`#fbfbf8`): App surfaces, inputs, and raised paper windows.
- **Black Ink** (`#11110f`): Text, rules, borders, pressed controls, and high-salience status.
- **Muted Graphite** (`#5c5c55`): Supporting copy and metadata; never used for essential text.
- **Dither Gray** (`#d3d3cc`): Status bars, disabled/loading blocks, and tonal texture.
- **Deep Dither Gray** (`#a8a8a0`): Background dot/line texture and low-contrast dividers.
- **Recovery Red** (`#b11818`): Invalid URL and failed worker states only.

### Named Rules

**The One Signal Rule.** Lime means current, ready, or actionable. It does not decorate inactive surfaces.

## Typography

**Display Font:** Press Start 2P (with IBM Plex Mono, Courier New, monospace)
**Body Font:** IBM Plex Mono (with Courier New, monospace)
**Label/Mono Font:** IBM Plex Mono

**Character:** Operational copy is compact, legible, and machine-like. Pixel titles are reserved for window names and important section headings, creating a clear layer above the readable workhorse text.

### Hierarchy

- **Display** (regular, 12px, 1.2): Window titles and compact section headings.
- **Title** (600, 15px, 1.3): Rendered note title.
- **Body** (regular, 13px, 1.45): Instructions, supporting explanation, and note prose; keep reading blocks around 65–75ch.
- **Label** (600, 10px, 1.2, tracked uppercase): Field labels, stage names, metadata, and status text.

### Named Rules

**The Readable Machine Rule.** Pixel type establishes the workstation; body copy stays in the monospace workhorse face and does not sacrifice legibility for theme.

## Layout

The desktop is a full-bleed dithered work surface beneath a sticky menu bar. The primary window is centered with generous breathing room and a slight shadow offset. There is a single window: decorative notes, fake menus, and demo content were removed because they added surface without a job behind them.

The primary app window uses a two-column split: source, four-stage pipeline, single status line, and history on the left, rendered note on the right. A title bar frames the window; there is no status bar — the status line under the pipeline is the only textual job state. The desktop form uses 30px internal padding; mobile reduces this to 18px and stacks source over output. At 500px and below, the URL field and action stack, and output content remains naturally scrollable.

The history is a plain list under the source column: finished notes only, newest first by default, with a keyword search over titles and note bodies. Selecting an entry opens that note in the output column; job identifiers are never shown.

## Elevation & Depth

Depth is structural and pixel-native, not glossy. Surfaces are flat at rest and gain a soft offset shadow to separate the central window from the stippled desktop. Title-bar hatching and borders carry most of the hierarchy.

### Shadow Vocabulary

- **Primary window lift** (`7px 7px 0 rgba(17, 17, 15, .18)`): Separates the app window from the desktop.
- **Action hover lift** (`3px 3px 0 #11110f`): A short state response on interactive buttons only.

### Named Rules

**The Window Rule.** A shadow belongs to a window or a direct action state; never add floating-card shadows to ordinary content blocks.

## Shapes

All controls and windows use square corners (`0`). Borders are black and generally 1–2px. Window title bars have a decorative square at left, centered title, and a small grip at right — the square is not a button. Inputs are large enough to read and operate, with a 2px ink stroke and no browser-default rounding.

## Components

### Buttons

- **Shape:** Square, bordered, tactile (`0` radius, 2px ink border).
- **Primary:** Acid-lime surface with ink text; `42px` minimum height and compact horizontal padding.
- **Hover / Focus:** Hover lifts by one pixel with a small black offset shadow; focus uses a 3px lime outline with 3px offset.
- **Active / Disabled:** Active inverts to black and removes the offset; disabled uses dither gray and does not move.

### Cards / Containers

- **Corner Style:** Square, no rounding.
- **Background:** Window White on the paper desktop.
- **Shadow Strategy:** Use the window shadow vocabulary only for actual windows.
- **Border:** 2px ink outer frame; 1px internal rules.
- **Internal Padding:** 30px desktop, 18px mobile.

### Inputs / Fields

- **Style:** Window White fill, 2px ink stroke, square corners, monospace 12px text.
- **Focus:** White surface with a 3px lime keyboard outline and 3px offset.
- **Error / Disabled:** Error switches the stroke and message to Recovery Red; busy inputs disable without changing their geometry.

### Navigation

- **Style:** Sticky, 43px menu bar with a bottom ink rule, the product name, and a workstation LED. There are no menus: every control on the bar must do the thing it says.
- **State:** The status area remains quiet and informational; the only job state text lives in the single status line under the pipeline.
- **Mobile:** The product name and local-workstation status stay visible.

### History List

- **Style:** Square list items (1px ink border) with the note title and its date/language as muted metadata; hover paints the item lime. Search results add one muted excerpt per matched body keyword, with the matched word highlighted.
- **State:** An empty history says `NO NOTES YET`; a search with no match says `NO MATCHING NOTES`, and a search with common words only says `ONLY COMMON WORDS`. Titles and excerpts render as text, never as HTML. The search field filters by keywords in the title or the note body through the `?q=` query parameter; results rank by title matches, then newest first.
- **Pagination:** The list loads 10 notes at a time; a square `LOAD MORE` button under the list appends the next page and hides when the last page is reached, with a muted `N OF M` count next to it. Searching restarts at the first filtered page.

### Pipeline Track

The four stages are a horizontal line of numbered square nodes: Download, Convert, Transcribe, Summarize. The current node becomes lime and underlines its label; completed nodes invert to black. Stage names only — no technical descriptions (`16 kHz mono`, …), which say nothing to the reader.

## Do's and Don'ts

### Do

- **Do** use the black/white/dither foundation before reaching for lime.
- **Do** make the current pipeline stage and recovery message explicit in words, not only color.
- **Do** preserve the square window grammar across forms, buttons, inputs, and status surfaces.
- **Do** keep note content readable and let the Markdown become the densest surface when it exists.
- **Do** use the lime accent for action, selection, and live state.

### Don't

- **Don't** introduce gradients, rounded cards, glass effects, or soft dashboard tiles.
- **Don't** use pixel type for long-form note copy, helper text, or error explanations.
- **Don't** use acid lime as ambient decoration or apply it to inactive controls.
- **Don't** hide failed pipeline stages behind an indefinite spinner.
- **Don't** replace real note content with decorative metrics or invented claims.

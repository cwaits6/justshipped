---
name: Just Shipped studio
description: The local launch kit where a release's finished material is seen, refined and shared as drafts.
colors:
  canvas: "#f5f3ef"
  surface: "#ffffff"
  surface-2: "#faf9f6"
  sunken: "#eeebe5"
  line: "#e3dfd7"
  line-strong: "#cfcac0"
  control-line: "#8d877b"
  hover: "#f4f1ec"
  text: "#191b1d"
  muted: "#5b5e5a"
  faint: "#6b6e6a"
  deep-mint: "#0a7f4a"
  deep-mint-hover: "#086b3e"
  on-accent: "#ffffff"
  selection: "#cfe8d9"
  rail-ink: "#101214"
  rail-hover: "#1a1e21"
  rail-on: "#23292d"
  rail-line: "#262c30"
  rail-text: "#c1c6cb"
  rail-muted: "#9aa2a8"
  rail-strong: "#f5f6f7"
  mint: "#3ee08f"
  ok-bg: "#e5eee7"
  ok-text: "#24503a"
  edited-bg: "#e5edf8"
  edited-text: "#23476e"
  look-bg: "#fbefd6"
  look-text: "#6f4500"
  error: "#b3261e"
  bar-1: "#2b2f31"
  bar-2: "#7b8084"
  bar-3: "#b9bcbc"
  bar-4: "#dedad2"
  pv-frame: "#efede8"
  pv-bg: "#ffffff"
  pv-line: "#e2dfd8"
  pv-text: "#1d1d1d"
  pv-muted: "#5e5e5e"
  canvas-dark: "#121416"
  surface-dark: "#1a1d20"
  surface-2-dark: "#16191c"
  sunken-dark: "#0f1113"
  line-dark: "#2a2f33"
  line-strong-dark: "#3a4045"
  text-dark: "#eef0f1"
  muted-dark: "#a9b0b5"
  accent-dark-hover: "#66e8a6"
  on-accent-dark: "#0b0d0e"
  rail-ink-dark: "#0b0c0e"
  ok-text-dark: "#8fd9ad"
  edited-text-dark: "#a3c6ef"
  look-text-dark: "#f0c46a"
  error-dark: "#ff8a80"
  pv-frame-dark: "#0f1113"
  pv-bg-dark: "#1e2226"
typography:
  display:
    fontFamily: "Onest, system-ui, sans-serif"
    fontSize: "30px"
    fontWeight: 700
    lineHeight: 1.2
    letterSpacing: "-0.025em"
  headline:
    fontFamily: "Onest, system-ui, sans-serif"
    fontSize: "26px"
    fontWeight: 700
    lineHeight: 1.2
    letterSpacing: "-0.025em"
  title:
    fontFamily: "Onest, system-ui, sans-serif"
    fontSize: "17px"
    fontWeight: 650
    lineHeight: 1.2
    letterSpacing: "-0.01em"
  title-sm:
    fontFamily: "Onest, system-ui, sans-serif"
    fontSize: "15px"
    fontWeight: 600
    lineHeight: 1.2
    letterSpacing: "-0.01em"
  body:
    fontFamily: "Onest, system-ui, sans-serif"
    fontSize: "15px"
    fontWeight: 400
    lineHeight: 1.5
  control:
    fontFamily: "Onest, system-ui, sans-serif"
    fontSize: "14px"
    fontWeight: 500
    lineHeight: 1.3
  small:
    fontFamily: "Onest, system-ui, sans-serif"
    fontSize: "13px"
    fontWeight: 400
    lineHeight: 1.45
  label:
    fontFamily: "Onest, system-ui, sans-serif"
    fontSize: "12px"
    fontWeight: 600
  version:
    fontFamily: "JetBrains Mono, ui-monospace, SFMono-Regular, Menlo, monospace"
    fontSize: "0.92em"
    fontWeight: 700
    letterSpacing: "-0.01em"
  mark:
    fontFamily: "JetBrains Mono, ui-monospace, SFMono-Regular, Menlo, monospace"
    fontSize: "17px"
    fontWeight: 700
    letterSpacing: "-0.02em"
rounded:
  sm: "8px"
  md: "10px"
  lg: "14px"
  pill: "999px"
spacing:
  s-1: "4px"
  s-2: "8px"
  s-3: "12px"
  s-4: "16px"
  s-5: "20px"
  s-6: "24px"
  s-7: "32px"
components:
  button:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.text}"
    typography: "{typography.control}"
    rounded: "{rounded.md}"
    padding: "9px 15px"
  button-hover:
    backgroundColor: "{colors.hover}"
  button-primary:
    backgroundColor: "{colors.deep-mint}"
    textColor: "{colors.on-accent}"
    typography: "{typography.control}"
    rounded: "{rounded.md}"
    padding: "9px 15px"
  button-primary-hover:
    backgroundColor: "{colors.deep-mint-hover}"
  button-ghost:
    backgroundColor: "transparent"
    textColor: "{colors.text}"
    rounded: "{rounded.md}"
    padding: "9px 15px"
  button-sm:
    rounded: "{rounded.sm}"
    padding: "6px 10px"
  input:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.text}"
    rounded: "{rounded.sm}"
    padding: "8px 11px"
  chip-ready:
    backgroundColor: "{colors.ok-bg}"
    textColor: "{colors.ok-text}"
    typography: "{typography.label}"
    rounded: "{rounded.pill}"
    padding: "3px 9px 3px 8px"
  chip-edited:
    backgroundColor: "{colors.edited-bg}"
    textColor: "{colors.edited-text}"
    typography: "{typography.label}"
    rounded: "{rounded.pill}"
    padding: "3px 9px 3px 8px"
  chip-look:
    backgroundColor: "{colors.look-bg}"
    textColor: "{colors.look-text}"
    typography: "{typography.label}"
    rounded: "{rounded.pill}"
    padding: "3px 9px 3px 8px"
  card:
    backgroundColor: "{colors.surface}"
    rounded: "{rounded.lg}"
  preview-frame:
    backgroundColor: "{colors.pv-frame}"
    rounded: "{rounded.md}"
    padding: "10px"
  rail:
    backgroundColor: "{colors.rail-ink}"
    textColor: "{colors.rail-text}"
    width: "232px"
  rail-item:
    textColor: "{colors.rail-text}"
    typography: "{typography.control}"
    padding: "9px 10px"
  rail-item-active:
    backgroundColor: "{colors.rail-on}"
    textColor: "{colors.rail-strong}"
---

# Design System: Just Shipped studio

## Overview

**Creative North Star: "The Launch Kit on the Desk"**

The studio lays a release out as finished material: a warm off-white desk with a dark ink rail down its left side, and on it one white card per medium, each holding its piece drawn inside the platform's own frame. The person's branded content is the hero. The chrome stays quiet: hairline borders, one soft step of depth, plain words, and a single deep-mint action per view. It reads as a calm work surface for someone who has just cut a release, not a dashboard watching one.

Density is moderate. Cards pack into masonry columns so pieces of different lengths sit without holes, and screens that need focus (refine, review, settings) narrow to a readable column or a stage-and-panel split. Light is the opening theme; dark keeps the same structure and token names on ink, with the accent brightening to mint. The rail is ink in both.

The world rejects the category default of a dark developer dashboard organized as tabs and a kanban board. It keeps the tool's terminal heritage in exactly two places: the `> justshipped_` mark and version numbers set in JetBrains Mono.

**Key Characteristics:**
- Warm-neutral canvas, white cards, ink rail carrying the mark.
- Deep mint (mint on dark) only for the primary action, selection, focus and the mark.
- Onest for every word of interface; JetBrains Mono only for versions, code and the mark.
- Every piece previewed faithfully inside its own platform frame.
- Status always shown as a dot plus a word on a tinted pill.
- Flat-adjacent depth: one soft resting shadow, one lifted shadow for floating things.

## Colors

One warm-neutral ramp, one ink rail, one green accent, and a small set of muted status tints; every value is a custom property in `src/theme.css`, redefined under `[data-theme="dark"]`.

### Primary
- **Deep Mint** (`deep-mint`): the primary button (Share…, Save), selected segmented-control outline, focus rings, text caret, links and the check in the "nothing is posted" pill on light. Its hover is the darker `deep-mint-hover`. On dark the accent becomes **Mint**, with `on-accent-dark` ink text on it.
- **Mint** (`mint`): the rail's accent in both themes: the `>` and `_` of the mark, the release dot, and focus rings inside the rail. Also the dark theme's accent.
- **Selection Wash** (`selection`): text selection only.

### Neutral
- **Warm Canvas** (`canvas`): the page behind everything, and the background of sticky footers (refine, settings save) so they read as part of the desk.
- **Card White** (`surface`): cards, panels, popovers, buttons and inputs.
- **Soft Paper** (`surface-2`): quiet inset bars that summarize rather than hold content: "What's in this release", the share popover's push row, the review rewrite bar, the "why" note.
- **Sunken Stone** (`sunken`): wells: segmented-control track, platform icon tiles, count pills.
- **Hairline** (`line`) and **Firm Line** (`line-strong`): card and divider borders; button borders. **Control Line** (`control-line`) outlines inputs and a hovered button so form fields meet contrast.
- **Ink Text** (`text`), **Muted** (`muted`), **Faint** (`faint`): body copy, secondary lines, placeholders.
- **Rail Ink** (`rail-ink`) with `rail-hover`, `rail-on`, `rail-line`, `rail-text`, `rail-muted`, `rail-strong`: the left rail and the bottom status toast.
- **Proportion Grays** (`bar-1` to `bar-4`): the "What's in this release" bar, darkest first; `bar-2` also fills character-limit meters.

### Status
- **Ready** (`ok-bg` / `ok-text`), **Edited** (`edited-bg` / `edited-text`), **Needs a look** (`look-bg` / `look-text`): status chips and badges. `look-text` also marks over-limit meters, card notes and an unsaved-changes dot.
- **Error** (`error`): error text and invalid field borders.

### Platform previews
- **Preview Frame** (`pv-frame`), **Preview Page** (`pv-bg`), `pv-line`, `pv-text`, `pv-muted`: a separate, neutral set used only inside platform previews, so the frame reads as the platform and not the studio. The preview avatar takes the user's brand ink, with white or ink text chosen by a 4.5:1 contrast check.

### Named Rules
**The Mint Is Earned Rule.** The accent marks the main action, selection and focus, and nothing else. One primary button per view; status, decoration and success never borrow it.

**The Ink Rail Rule.** The rail is ink in both themes and is the only place the mark appears. Its focus rings switch to Mint.

**The Their Brand Leads Rule.** Inside a platform frame, only `pv-*` tokens and the user's own brand values paint. Studio chrome colors never enter a preview.

## Typography

**Body Font:** Onest (with system-ui, sans-serif), variable 100 to 900, vendored as Latin and Latin Extended subsets.
**Label/Mono Font:** JetBrains Mono (with ui-monospace, SFMono-Regular, Menlo, monospace), 400 and 700.

**Character:** Onest is a friendly, open grotesque that keeps a dense tool approachable to a non-developer teammate; JetBrains Mono is the terminal accent, held back to versions and the mark so it signals "this is the release" rather than "this is a developer tool".

### Hierarchy
- **Display** (700, 30px, 1.2, -0.025em): the one page title, such as "Pebble 2.0.0 launch kit". Drops to 26px under 760px.
- **Headline** (700, 26px, 1.2): the refine screen's title bar.
- **Title** (650, 17px, 1.2): section headings (review groups, settings sections, "Your kit").
- **Title Small** (600, 15px): card names, panel headings, popover headings, settings legends (650).
- **Body** (400, 15px, 1.5): running text.
- **Control** (500, 14px, 1.3): buttons, inputs, rail items, summary lines. Primary buttons step to 600.
- **Small** (13px): previews, hints, secondary metadata, field labels (600).
- **Label** (600, 12px): chips, badges, counts, rail labels (500). Sentence case, no tracking.
- **Version** (JetBrains Mono 700, 0.92em of its line): every version number, inline in titles and labels.
- **Mark** (JetBrains Mono 700, 17px, -0.02em): `> justshipped_` in the rail.

### Named Rules
**The Two Voices Rule.** Onest says everything. JetBrains Mono appears only for version numbers, code and the mark; a mono heading, button or label is off-system.

**The Sentence Case Rule.** Every label, chip and heading is sentence case at its natural tracking. Small text gets weight, not capitals.

## Layout

A two-column shell: a fixed 232px ink rail (sticky, full height) and a main column. Pages pad 30px 40px 64px with a 1240px cap; the kit lays cards in three masonry columns with a 20px gap (`column-count`, cards never break). The refine screen widens to 1320px and splits into a stage and a 380px side panel (340px under 1340px) with a sticky footer for save state. Review caps at 880px and settings at 760px: focused screens are single readable columns.

Spacing runs on a 4px base (`s-1` to `s-7`: 4 to 32px); component interiors use tighter literal values (9 to 14px) where optical balance asks for it.

Breakpoints: at 1340px pages tighten to 26px 28px; at 1100px the kit drops to two columns and refine stacks its panel under the stage; at 760px the rail becomes a wrapping top bar (releases scroll horizontally, the local note and labels hide), the kit goes to one column, and header rows stack.

## Elevation & Depth

Mostly flat with one soft step. Resting containers (kit cards, refine stage and panels, the review list, settings sections) carry a single quiet two-layer shadow over a hairline border. Floating things (the share popover, the status toast) lift higher. Nothing else casts a shadow; hover changes background and border, never depth. The dark theme uses the same shapes with deeper black shadows.

### Shadow Vocabulary
- **Resting** (`box-shadow: 0 1px 2px rgba(25, 27, 29, 0.05), 0 6px 20px -8px rgba(25, 27, 29, 0.12)`): every card-like container at rest.
- **Lifted** (`box-shadow: 0 18px 50px -12px rgba(25, 27, 29, 0.28)`): popovers and the toast only.

### Named Rules
**The One-Step Depth Rule.** A surface is either resting or floating. No third level, no hover lift, no shadow on buttons or chips.

## Shapes

Soft, consistent corners in three steps: 8px for small controls, inputs, preview pages and icon tiles; 10px for buttons, inset bars, the segmented track and preview frames; 14px for cards, panels and popovers. Pills (999px) are reserved for chips, badges, counts and the "nothing is posted" note. Borders are 1px hairlines everywhere; dividers inside cards and lists are top borders, never boxes. Status dots are 6 to 7px circles. Preview avatars are 7px-rounded squares, round where the platform draws them round.

## Components

### Buttons
Quiet, bordered and confident; the label does the work.
- **Shape:** gently rounded (10px), small variant 8px.
- **Default:** white with a firm hairline border, 14px medium text, 9px 15px padding, an optional 15 to 16px line icon at an 8px gap.
- **Primary:** deep mint fill and border, white 600 text (mint with ink text on dark). One per view.
- **Hover / Focus:** background shifts to `hover` and border to `control-line` over 0.12s; primary darkens to `deep-mint-hover`. Focus is a 2px accent outline at 2px offset. Disabled drops to 55% opacity.
- **Ghost:** transparent until hovered; card footers' Copy text and Image actions, rail items.
- **Small:** 6px 10px, 13px text; card-footer Refine and similar.

### Chips
- **Style:** pill, 12px 600 text, a 6px dot in the text color before the word, tinted background per status: Ready, Edited, Needs a look.
- **State:** status only; chips are never interactive. Settings badges reuse the Ready and Needs-a-look tints without the dot.

### Cards / Containers
- **Corner Style:** 14px.
- **Background:** white (`surface`) on the warm canvas.
- **Shadow Strategy:** Resting (see Elevation & Depth).
- **Border:** 1px `line`.
- **Internal Padding:** kit card header 13px 14px 12px, a 30px platform icon tile on `sunken`, title and a 12px muted meta line, status chip right; then the preview frame inset 12px; then a ghost-button footer with Refine at 600.

### Inputs / Fields
- **Style:** white, 1px `control-line` border, 8px radius, 8px 11px padding, 14px text; textareas 1.55 line height and vertical resize. Labels sit above at 13px 600 with a 6px gap.
- **Focus:** the global 2px accent outline; caret in the accent.
- **Error / Disabled:** invalid fields take an `error` border. Unset colors show an empty swatch with a diagonal slash, never the picker's default gray.
- **Limit meter:** a 3px track under the text with a `bar-2` fill and an "N of M" count; over the limit the fill and text turn `look-text` and bold.

### Navigation
- **Rail:** ink, 232px, 22px 14px 18px padding. The mark at top, a 12px muted "Releases" label, release items (name with mono version in 600, then a Mint dot and status line in 12px), then at the bottom Brand kit, Settings and theme toggle, and a "Runs on this computer" note above a `rail-line` divider. Items are 9px-rounded, 14px regular; hover `rail-hover`, current item `rail-on` with `rail-strong` text.
- **Mobile:** under 760px the rail becomes a wrapping top bar; releases scroll horizontally.
- **Back link:** 14px 500 muted with a chevron, darkening to text on hover.

### Segmented control
A `sunken` track at 10px radius with 3px padding; options are borderless 13px muted text at 8px radius. The pressed option turns white with text color and a 1px accent ring. Used to switch a preview's view, not to organize the app.

### Platform preview frame (signature)
Each piece sits inside its platform's own frame: a `pv-frame` well (10px radius, 10px padding) holding a white page with a `pv-line` hairline, built per platform (feed post with avatar, handle, network name and action row; email with envelope header; store listing with "What's new" heading and limit meter; changelog document; site feed). Text is 13px at 1.45; the full refine view grows to 14px and caps at 520px for posts, 640px for documents. Image badges are small ink pills over the image corner.

### Summary bar
"What's in this release": a `surface-2` inset bar with a 150px four-step proportion bar, a muted 14px sentence with bold counts, and an accent "Review →" link at 600 on the right.

### Status toast
A Rail Ink toast, gently rounded (10px), fixed at the bottom center, `rail-strong` 14px text, Lifted shadow; hidden when empty.

## Do's and Don'ts

### Do:
- **Do** take every color, type size, radius and shadow from a `theme.css` custom property, and give each new token a dark-theme value in the same change.
- **Do** keep one primary (deep mint) button per view; everything else is default or ghost.
- **Do** show status as a dot plus a word on a tinted pill (Ready, Edited, Needs a look); never color alone.
- **Do** set every version number in JetBrains Mono 700, inline with its Onest line.
- **Do** draw a new medium inside its own platform frame with `pv-*` tokens, so the kit reads as the launch itself.
- **Do** head and space groups inside a settings section with a legend; never box them.
- **Do** use inline line icons (24px grid, 1.8 stroke, round caps) beside words, decorative and `aria-hidden`.

### Don't:
- **Don't** organize the studio as a tabbed dark dashboard or a kanban board; a segmented control that switches one preview's view is fine.
- **Don't** use the accent for status, decoration or success chips; Ready uses its own muted green.
- **Don't** put Mint text on white or the light canvas (1.7:1); use Deep Mint on light.
- **Don't** let studio chrome colors or shadows into a platform preview.
- **Don't** add a third elevation, a hover lift, or shadows on buttons and chips.
- **Don't** set headings, buttons or labels in JetBrains Mono, or set small labels in tracked capitals.

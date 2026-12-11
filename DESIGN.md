---
name: Jobfill
description: A calm, dark command surface for one job search, shared by the web app and the browser extension.
colors:
  ground-sidebar: "#08090a"
  ground-canvas: "#0d0e10"
  ground-raised: "#15161a"
  ground-hover: "#1b1c21"
  ground-active: "#22232a"
  ground-input: "#0a0b0d"
  text: "#ececef"
  text-muted: "#a0a3ad"
  text-faint: "#7d818c"
  accent: "#5c7cfa"
  accent-text: "#a5b6ff"
  accent-fill: "#4560e0"
  accent-fill-hover: "#4a69e8"
  accent-fill-active: "#3f5bd9"
  on-accent: "#ffffff"
  attention: "#f5b544"
  danger: "#f2727f"
  success: "#4cc38a"
  status-saved: "#8b8f9a"
  status-filled: "#a48bfa"
  status-applied: "#5c9dfa"
  status-interviewing: "#4cc0d9"
  status-offer: "#4cc38a"
  status-rejected: "#f2727f"
  status-withdrawn: "#5d616b"
typography:
  headline:
    fontFamily: "Geist Variable, ui-sans-serif, system-ui, sans-serif"
    fontSize: "24px"
    fontWeight: 600
    lineHeight: 1.25
    letterSpacing: "-0.02em"
  title:
    fontFamily: "Geist Variable, ui-sans-serif, system-ui, sans-serif"
    fontSize: "15px"
    fontWeight: 600
    lineHeight: 1.25
    letterSpacing: "-0.011em"
  body:
    fontFamily: "Geist Variable, ui-sans-serif, system-ui, sans-serif"
    fontSize: "14px"
    fontWeight: 400
    lineHeight: 1.5
    fontFeature: "'ss01', 'cv11'"
  label:
    fontFamily: "Geist Variable, ui-sans-serif, system-ui, sans-serif"
    fontSize: "13px"
    fontWeight: 500
    lineHeight: 1.4
  caption:
    fontFamily: "Geist Variable, ui-sans-serif, system-ui, sans-serif"
    fontSize: "12.5px"
    fontWeight: 400
    lineHeight: 1.4
  stat:
    fontFamily: "Geist Mono Variable, ui-monospace, SF Mono, monospace"
    fontSize: "22px"
    fontWeight: 500
    lineHeight: 1.2
    letterSpacing: "-0.02em"
  count:
    fontFamily: "Geist Mono Variable, ui-monospace, SF Mono, monospace"
    fontSize: "12px"
    fontWeight: 500
    lineHeight: 1
rounded:
  sm: "6px"
  md: "8px"
  lg: "12px"
  pill: "99px"
spacing:
  xs: "4px"
  sm: "8px"
  md: "12px"
  lg: "16px"
  xl: "24px"
  xxl: "36px"
components:
  button-primary:
    backgroundColor: "{colors.accent-fill}"
    textColor: "{colors.on-accent}"
    typography: "{typography.label}"
    rounded: "{rounded.sm}"
    padding: "0 12px"
    height: "32px"
  button-primary-hover:
    backgroundColor: "{colors.accent-fill-hover}"
  button-primary-active:
    backgroundColor: "{colors.accent-fill-active}"
  button-default:
    backgroundColor: "{colors.ground-raised}"
    textColor: "{colors.text}"
    typography: "{typography.label}"
    rounded: "{rounded.sm}"
    padding: "0 12px"
    height: "32px"
  button-default-hover:
    backgroundColor: "{colors.ground-hover}"
  button-quiet:
    backgroundColor: "transparent"
    textColor: "{colors.text-muted}"
    rounded: "{rounded.sm}"
    padding: "0 8px"
    height: "32px"
  input:
    backgroundColor: "{colors.ground-input}"
    textColor: "{colors.text}"
    rounded: "{rounded.sm}"
    padding: "0 10px"
    height: "34px"
  nav-item:
    textColor: "{colors.text-muted}"
    typography: "{typography.label}"
    rounded: "{rounded.sm}"
    padding: "0 8px"
    height: "32px"
  nav-item-active:
    backgroundColor: "{colors.ground-active}"
    textColor: "{colors.text}"
  card:
    backgroundColor: "{colors.ground-raised}"
    rounded: "{rounded.md}"
    padding: "11px 12px"
  panel:
    backgroundColor: "{colors.ground-raised}"
    rounded: "{rounded.lg}"
    padding: "18px 20px"
  badge-attention:
    textColor: "{colors.attention}"
    typography: "{typography.count}"
    rounded: "{rounded.pill}"
    height: "18px"
    padding: "0 6px"
---

# Design System: Jobfill

## Overview

**Creative North Star: "The Quiet Command Surface"**

Jobfill is one person's job-search desk rendered as a dark SaaS app, finished to the Linear and Vercel dashboard bar. It is an Operate-mode product: daily, short sessions, many repeats. The interface stays calm and dense so the only loud thing on screen is whatever needs the owner now. Everything else recedes into graphite grounds and hairline borders.

The system is dark only (an owner decision, not a theme toggle waiting to happen) and is shared by the private web app and the browser extension's dashboard and popup through one token file (`src/ui/tokens.css`, imported by the web app as `@shared-ui/tokens.css`). The extension's pages add `src/ui/base.css`; the web app has its own `web/app/globals.css` instead. Depth comes from three stepped grounds and white-alpha hairlines, not from shadows or gradients. Status is never a filled badge: it is a coloured dot plus a text label.

It refuses the marketing-dashboard template: no hero metrics, no gradient cards, no decorative colour. Anything coloured is carrying meaning.

**Key Characteristics:**
- Near-black graphite grounds in steps (sidebar, canvas, raised, hover, active); hairline `rgb(255 255 255 / 0.07)` borders.
- One brand blue for actions and selection; amber reserved for "needs you".
- Geist Variable for all UI text; Geist Mono Variable only for numeric counts and stats.
- 6px controls, 8px cards, 12px panels; 32px control height.
- Status as a coloured dot plus label, never a filled pill.
- 232px sidebar shell with a sticky 52px topbar; bottom tab bar on phones.

## Colors

A restrained graphite palette with a single cool accent and a single warm signal. Text sits on three ground steps; colour appears only as accent, attention, status, or error.

### Primary
- **Signal Blue** (#5c7cfa): the only accent. Focus ring, selected and drag-over states, checkbox/range accent and switches. Links and the toast action use **Signal Blue Text** (#a5b6ff), a lighter tint chosen for legibility on dark grounds. The soft tint `rgb(92 124 250 / 0.14)` backs focus glows and drop targets.
- **Signal Blue Fill** (#4560e0, `--accent-fill`): the fill behind white button text. White 13px text on Signal Blue itself is only 3.67:1, so primary buttons use this deeper step of the same hue (5.25:1 with `--on-accent`, white). Hover is **Fill Lifted** (#4a69e8, `--accent-fill-hover`, 4.69:1) and pressed is **Fill Pressed** (#3f5bd9, `--accent-fill-active`, 5.66:1). Hover must stay above 4.5:1, so it lifts only slightly; do not brighten it toward the old #6f8bff (3.08:1). Use these only behind button text; every non-text accent keeps Signal Blue.

### Secondary
- **Attention Amber** (#f5b544): reserved for "needs you": the Today count badge, loud stat values, quiet (overdue) wait tracks and day counts. The soft tint `rgb(245 181 68 / 0.12)` backs the badge.

### Tertiary
- **Danger Coral** (#f2727f): destructive actions, error text, and the "rejected" status. Soft tint `rgb(242 114 127 / 0.12)` for destructive hover.
- **Success Green** (#4cc38a): confirmation and the "offer" status.

### Status
Dot colours: saved #8b8f9a, filled #a48bfa, applied #5c9dfa, interviewing #4cc0d9, offer #4cc38a, rejected #f2727f, withdrawn #5d616b. A status always renders as an 8px dot (with an 18% halo in the web app) next to its label.

### Neutral
- **Sidebar Black** (#08090a): sidebar, extension popup header and footer.
- **Canvas Graphite** (#0d0e10): page ground.
- **Raised Graphite** (#15161a): cards, panels, lists, stat strip, default buttons.
- **Hover Graphite** (#1b1c21): hover on rows, nav items, buttons.
- **Active Graphite** (#22232a): selected nav item, pressed state, toast.
- **Input Well** (#0a0b0d): form fields, darker than the canvas so they read as inset.
- **Text** (#ececef), **Text Muted** (#a0a3ad), **Text Faint** (#7d818c): primary, secondary, tertiary copy. Faint is the floor for any readable text.
- **Lines:** `--line` 7% white (hairlines), `--line-strong` 13% (control borders), `--line-focus` 24% (hover border).

### Named Rules
**The One Blue Rule.** Blue means "you can act on this" or "this is selected". Never use it for decoration, status, or emphasis.

**The Amber Is Attention Rule.** Amber means the owner has to do something. If it is not an unread reply, a quiet application, or a count of them, it is not amber.

**The Dot And Label Rule.** Status is a coloured dot beside a text label. Never a solid filled badge, never colour alone.

## Typography

**UI Font:** Geist Variable (with ui-sans-serif, system-ui, sans-serif), stylistic sets `ss01` and `cv11` on.
**Mono Font:** Geist Mono Variable (with ui-monospace, SF Mono, monospace), numerals only.

**Character:** One neutral, precise family does all the work; weight and colour step (text, muted, faint) carry hierarchy rather than size jumps. Mono appears only where digits must align.

### Hierarchy
- **Headline** (600, 24px, 1.25, -0.02em): the Today sentence and job-page title. One per screen. Sign-in and base `h1` use 22px.
- **Title** (600, 15px, 1.25, -0.011em): section and setting headings, wordmark, reply subject.
- **Body** (400, 14px, 1.5): default text. Prose is capped at 70ch (reply excerpts 76ch).
- **Label** (500, 13px): buttons, nav items, status labels, group headings (600, muted).
- **Caption** (400, 12.5px): field labels (500, muted), hints, timestamps, sender lines.
- **Stat** (Geist Mono 500, 22px, -0.02em, tabular): the four-cell stat strip values.
- **Count** (Geist Mono 500, 12px, tabular): sidebar and column counts; the amber badge uses 600 at 11.5px.

### Named Rules
**The Mono Is For Numbers Rule.** Geist Mono is used only for counts and stats. Names, dates in prose, and labels stay in Geist; use `font-variant-numeric: tabular-nums` for dates and day tallies.

**The Weight Ladder Rule.** Only 400, 500, and 600 are used. 600 for headings and emphasis, 500 for controls and labels, 400 for reading text.

## Layout

An app shell: a fixed 232px sidebar (sticky, full height) beside a fluid canvas. The canvas begins with a sticky 52px topbar (breadcrumb or page name left, actions right, translucent canvas colour with a 10px blur and a hairline below). Content sits below in a centred column: 1040px max (wide pages use the full canvas, forms 720px), padded 32px top and 24px sides, with 36px between sections and 12px inside a section. The extension dashboard uses the same shell with a 1280px main column.

Spacing is a 4px-based rhythm (4, 8, 12, 16, 24, 36) used consistently; lists use 52px minimum row height, controls 32-34px. The Today page leads with one headline sentence and a four-cell stat strip, then the replies queue, then waiting and in-conversation lists in a two-up grid that collapses under 380px columns. The Jobs board is five equal columns (To send, Applied, Interviewing, Offer, Rejected), with Withdrawn in a collapsible section below.

Responsive: at 1100px the board becomes two columns and the job page stacks. At 760px and below the sidebar becomes a sticky brand bar, navigation moves to a fixed bottom tab bar (52px tabs, icon over label, 92% black with blur, safe-area aware), the board collapses to a single stage shown via a segmented tab control, stats become a 2x2 grid, and forms go single column. On coarse pointers, controls grow to 44px minimum (40px for in-card selects and chips). The extension popup is a fixed 340px column.

## Elevation & Depth

Flat and tonal. Depth is conveyed by stepping the ground (sidebar black, canvas, raised, hover, active) and by hairline borders, not shadows. Raised surfaces differ from the canvas by about 8 points of luminance plus a 7% white border.

### Shadow Vocabulary
- **Pop** (`box-shadow: 0 12px 32px -8px rgb(0 0 0 / 0.6), 0 2px 6px rgb(0 0 0 / 0.35)`): floating things only: toast and the dashboard drawer.
- **Card lift** (`box-shadow: 0 4px 14px -6px rgb(0 0 0 / 0.6)`): board card hover, alongside a stronger border.
- **Primary inset** (`inset 0 1px 0 rgb(255 255 255 / 0.14)`): a top highlight on the primary button.
- **Focus glow** (`0 0 0 3px rgb(92 124 250 / 0.14)`): field focus, with a blue border.

### Named Rules
**The Flat At Rest Rule.** Surfaces carry no shadow at rest. A shadow appears only when something floats (toast, drawer) or is being lifted (card hover).

## Shapes

Small, even radii, no pills except for deliberate chips. Controls and nav items use 6px; cards and menus 8px; panels, lists, the stat strip, and board columns 12px; stage chips and badges are fully round (99px); status dots are circles. Borders are always 1px hairlines in the line tokens, with the dashed `--line-strong` border reserved for empty states. Icons are one stroke set on a 16px grid: 1.5 stroke, round caps and joins, `currentColor`, with the wordmark in a 24px grid at 2.2 stroke.

## Components

### Buttons
- **Shape:** 6px radius, 32px high, 13px label at weight 500, 12px side padding, 7px icon gap (36px in the popup's primary action; 38px on sign-in).
- **Default:** raised graphite with a strong hairline; hover steps to hover graphite and a focus-strength border; active to active graphite.
- **Primary:** Signal Blue Fill, white text (`--on-accent`), top inset highlight; hover Fill Lifted, pressed Fill Pressed, each at 4.5:1 or better against the text. One primary per view.
- **Quiet / Danger:** quiet is transparent with muted text, 8px padding; danger text is Danger Coral and tints its background on hover. Disabled is 45% opacity.
- **Motion:** 120ms background and border transitions.

### Inputs / Fields
- **Style:** Input Well fill, strong hairline, 6px radius, 34px high, 10px padding; labels sit above at 12.5px weight 500 muted, 6px gap. Selects use a custom 16px chevron in faint text. Placeholder is faint.
- **Focus:** border turns Signal Blue with a 3px soft-blue glow; hover lifts the border to focus-strength. Keyboard focus elsewhere is a 2px Signal Blue outline with 2px offset.
- **Error:** text in Danger Coral at 13px.

### Navigation
- **Sidebar:** 32px items, 8px padding, 10px icon gap, muted text; hover on hover graphite; current page on active graphite with full-strength text. Counts sit right in mono; the Today count is the amber badge. The add-job button sits at the top, a settings link anchors the bottom.
- **Topbar:** breadcrumb in muted links with a current item at weight 600; search field 32px high, up to 320px.
- **Phone:** tabs along the bottom, icon over a 11.5px label, badge pinned to the icon.

### Cards, Lists, and Panels
- **Board card:** raised graphite, 8px radius, hairline border, grab cursor; the link area carries company (500) and role (muted), footer carries an inline status select. Drag-over columns tint soft blue with a blue border.
- **List:** one raised container, 12px radius, rows divided by hairlines, 52px minimum row, hover graphite.
- **Panel / Setting:** raised, 12px radius, 18-20px padding; settings add a faintly lighter footer bar for actions.

### Pick Box and Selection Bar
A 16px checkbox in a 28px hit area (44px on coarse pointers), 4px radius, Signal Blue when checked or partly checked. On board cards it appears on hover, focus, once anything is picked, and always where there is no hover; on reply and found cards it is always there. A picked card gets a Signal Blue border and a 9% blue wash: blue means selected. While anything is picked, a floating bar (active graphite, strong hairline, Pop shadow, bottom-centred in the canvas) shows the count, an optional note about rows an action will leave alone, the actions, and Select all and Clear. The primary action carries its count ("Accept 5"). Shortcuts: Escape clears, Ctrl or Cmd+A picks the focused list. A toast that arrives while the bar is up sits above it.

### Fold
A section heading is a button with a chevron that turns 90 degrees when open and `aria-expanded`; whether it is open is remembered per browser. Board columns fold to a 48px strip on wide screens only.

### Status
Dot (8px) and label (13px, 500, muted), coloured via a `--s` custom property per status. The inline status select shows the dot absolutely positioned inside the control and goes borderless until hover.

### Stat Strip
A single bordered raised container of four cells separated by hairlines. Value in mono 22px above a 12.5px faint label; a cell flips its value to amber when it signals something needing action.

### Reply Card
Raised 12px card: meta row (source, time), subject at 600, quoted excerpt clamped to two lines, then a hairline-separated decision row with a field and accept actions inline. This is the primary action surface on Today.

### Wait Track
A 4px bar from translucent to full status-blue; a hairline tick marks the follow-up threshold. Quiet entries switch the bar and day count to amber.

### Toast
Active graphite, strong hairline, 8px radius, Pop shadow, bottom-centred in the canvas; the action is accent text. Rises 8px over 220ms (`cubic-bezier(0.16, 1, 0.3, 1)`), disabled under reduced motion.

### Timeline
A vertical hairline joining 9px status-coloured dots; email entries use an empty (ring) dot. Dates are faint and tabular.

## Do's and Don'ts

### Do:
- **Do** step ground colour (sidebar, canvas, raised, hover, active) and use hairline borders to create depth.
- **Do** keep amber for items that need the owner; keep blue for actions and selection.
- **Do** show status as a coloured dot plus a text label, and keep mono for counts and stats.
- **Do** keep controls at 32px (34px inputs), radii at 6/8/12px, and transitions at 120ms.
- **Do** honour `prefers-reduced-motion` and the 44px coarse-pointer target size.
- **Do** put new shared colour, radius, and font values in `src/ui/tokens.css` so the extension and the web app stay identical.

### Don't:
- **Don't** add a light theme, a theme toggle, or any light-ground surface.
- **Don't** use gradient cards, hero metrics, big decorative numbers, or coloured card backgrounds.
- **Don't** fill status badges with solid colour or rely on colour alone.
- **Don't** use blue or amber for decoration, or introduce a second accent.
- **Don't** use shadows on resting surfaces, or side-stripe borders as accents.
- **Don't** set Geist Mono on prose, names, or labels.

## Not Canonized

Observed defects, recorded so they are not inherited as house style: the dashboard's sidebar uses `.rail` while the web app uses `.sidebar` for the same pattern (two parallel class vocabularies), and the web `.btn.danger` is ghost-style while the extension's base `.btn.danger` only recolours text.

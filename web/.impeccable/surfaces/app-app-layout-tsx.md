---
version: 1
slug: "app-app-layout-tsx"
primary_target: "app/(app)/layout.tsx"
related_targets: ["app/(app)/page.tsx"]
---

# App shell (web app and extension)

Scope: every authenticated screen of the web app (Today, Jobs board, job page, Add job, Settings, sign-in, error, not found) and the extension's dashboard and popup. Mode: Operate.

Audience and task: the owner, at a desk, often in the evening with job postings open in other tabs, triaging replies, chasing quiet applications, moving jobs between stages. Daily use, short sessions, many repeats. Dark chosen by the owner; the scene agrees (long screen sessions next to dark editors and mail).

Constraints: keep every function, route, copy string and state. Status vocabulary unchanged. Phone width works (bottom tab bar on web).

## Direction contract

THESIS: A calm command surface for one job search: a dark sidebar shell where status is a coloured dot and the only loud thing is what needs you. Refuses the marketing-dashboard template of hero metrics and gradient cards.

OWN-WORLD: Near-black graphite grounds in three steps (sidebar, canvas, raised), hairline white-alpha borders, one brand blue for actions and selection, amber reserved for "needs you" (replies, gone quiet). Geist for all UI text, Geist Mono for counts and stat figures; dates and day tallies in Geist with tabular numerals. 6-8px radii, 32px controls, status as dot + label chips.

STORY: Open the app, read the one-line state of the search, clear replies inline, see who has gone quiet, then move cards on the board or open one job's timeline.

FIRST VIEWPORT: Left 232px sidebar (wordmark, Today with amber count, Jobs, Settings, Add job button at top). Canvas: page header row (title, date, actions) over a hairline, then the headline sentence and a compact four-cell stat strip, then the replies queue with inline accept controls as the primary action.

FORM: canon SaaS app shell, played straight at Linear/Vercel finish. seed: none (pinned) "dark mode , SaaS like"; "change the UI from scratch"; craft bar "Linear, Vercel dashboard".

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance

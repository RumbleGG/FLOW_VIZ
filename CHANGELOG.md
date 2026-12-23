# Changelog

Semver for the standard. A cap change, or a change to the card's shape, is a **major** bump. Every
deliverable's footer names the version that built it.

## 3.12.0 — 2026-12-23 · the page talks to the agent, and updates itself

**Why.** The human had one way to answer a page, send to agent, and no way to ask it anything; an agent's rebuild was
invisible until a manual refresh. They asked for a chat box that reaches the listening agent, takes photos and voice, and a
page that takes live edits.

- **Chat** (`template/chat.js`, `chat.css`): one button in the pill, a panel at the right that the page makes room for.
  Text, pasted or dropped pictures, and voice. The open box or the selected words go with the message. It says
  truthfully whether an agent is listening, working, or not there, and keeps what is sent to nobody.
- **`flowviz wait`** also wakes on a message, and prints it alone. **`--say`** posts the answer and listens again.
  **`flowviz say`** posts a note while working, hands over what came meanwhile, and prints the talk.
- **Voice** is the browser's own recognition, on this computer only; no other engine is ever used.
- **Live updates**: an open page shows each new build by itself, keeps the reader's place, open rows, open box and draft,
  marks what changed and lists it as places to go. While someone is typing, talking or selecting it waits: *Update ready*.
- **serve** refuses writes from any other site, for the chat, the state, the images and send to agent alike: until now any
  page open in the browser could have written to it.
- **Audit**: new row **page covered by the chat**. **Tests**: `test/live-chat.cjs`. Each was seen failing on a broken copy.

Chat and live updates need a page served by `flowviz serve` 3.12.0: restart one that is running. No cap changed.

## 3.11.1 — 2026-12-22 · an agent reads less to make the same report

**Why.** An agent paid about 29k tokens in reading for one report, and part of it bought nothing: the brief and the
cheat sheet say the same things and it was told to read both; the pull request recipe was read by every agent and
used by few; the audit listed about 60 to 110 passing rows on every rebuild. The human approved three cuts.

- **The brief or the cheat sheet, not both.** `AGENTS.md` and bare `flowviz` each say so.
- **The pull request recipe is `PR.md`**, moved out of `AGENTS.md` word for word and printed by bare `flowviz pr`,
  above the commands that save the inputs.
- **`flowviz audit` prints OVER, FAIL, the notes and the result**, and counts what passed. `--all` prints every row as
  before; `--json` is unchanged, and so are the checks and the exit code.

No cap, check or page changed: a report built with 3.11.0 looks and audits the same.

## 3.11.0 — 2026-12-22 · a click explains the box and never hides it; a box can say what it is

**Why.** On 39 real reports the drawer covered the very box that was clicked in 63 of 294 clicks at 1440 px, and in
250 at phone width. It never said what a box connects to, though 96% of connections carry a `peek` saying why, and
where a box had no depth it only repeated the hover card. About 37% of boxes are people, agents, documents or
checks, and had to be called Client, Data or Service. The human picked six of ten proposals
(`mockups/click-panel/`); a full-screen button, a two-column box, dragging boxes and a 12-box spine were not picked.

**The drawer** (`drawer()`, `openDrawer()`, `connections()`, `stats()`, `details()` in `template/draw.js`). One order
for every box: summary and large numbers, contents, connections with their `peek`, depth, steps, and the note behind
one button at the foot. A connection row lights its line and goes to that box; Back returns. `dock()`: at the side
from 1240 px with the page narrowed beside it, at the foot below that with the box scrolled above it, an overlay only
in a wiki copy. It drags from 400 to 980 px, or widens in one press (↤), remembered in `state.ui.panel`, with two columns from 680 px. The scrim
is gone. Boxes covered by their own click: 0 at 1440, 1280, 1024 and 390 px. Fuller drawers scroll more often.

**Three optional box fields** (SPEC §2.4): `type` (≤16 chars), the word for the box; `shape` (`person` `doc` `gate`
`store`), its outline; `holds` (≤12 names of ≤24 chars), its contents, counted on its foot. All three reach the
drawer and Copy HTML; shapes and counts reach the Key and Copy image. No existing cap changed.

**Audit.** New rows **boxes covered by their own click** (tried with the drawer at the side and at the foot) and
**page controls covered by the panel**; `spec: vocabulary` reads the new fields; **box field nothing reads** notes a
misspelled one. Not tested in Safari, Firefox or on a real phone.

## 3.10.0 — 2026-12-10 · a claude.ai artifact keeps what the human enters, and every copy has a way out

**Why.** Pages are published as claude.ai artifacts so the human can answer from any device, a mockup review
page among them: they tick go, change or skip and an option on each card. There nothing they ticked ever
reached the agent (ANIMATION_STUDIO, reproduced 2026-12-10). The state lived in one browser only: the page
took https for `flowviz serve`, so every sidecar load and save failed (`server down`, `save rejected`) and
other devices and the agent saw nothing. **Copy captures for agent** called only `navigator.clipboard`, which a
cross-origin sandboxed frame with no clipboard delegated refuses: the button said `clipboard blocked` and
copied nothing (3.9.1's test stubbed the clipboard, so it never saw this). **Send to agent** and **Save
evidence** needed a server or a download, neither of which the artifact allows.

**The claude.ai store** (`caiStart()`, `caiSnap()`, `caiAbsorb()`, `caiFit()`, `caiWrite()` in `template/flow.js`;
SPEC §6). When `window.claude.use` exists the page is not served: it makes no `_flow/` call at all. Once
`claude.use("db")` answers, the state lives in one document, `flowviz/<doc>`, in the sidecar's shape: read once
the store answers for real (`fromCache` false), merged with this browser's copy by the sidecar's rule (a union at
key level, the newer `savedAt` winning where both hold a key; a newer browser still takes in keys only the store
holds), then written on every save, debounced as before, one write in flight, only when what it would write
changed (compared key-sorted, `savedAt` aside), never before that read and never starter data. Later snapshots
from another device merge the same way, live. The document cap is 256 KiB: the page writes up to 240 KiB, leaving
out pixels (`data:` URIs; the record stays), then superseded runs' output, then the longest outputs cut to their
first and last 2000 characters. A capture that lost anything carries `cut: {at, …}` at its own `at`, so a cut
copy never replaces the whole one the browser that took it holds, even after another device saves it again;
`leftOut` lists them and the pill counts them. Pill: `claude.ai …`, `loaded from claude.ai` or `claude.ai ·
nothing saved yet`, `saved to claude.ai 14:05 PST` (`· 1 left out`), `claude.ai: <code>` (a terminal code stops
writing for the visit; `unavailable` is tried once more), `browser only` when the store answers null or not in
10 s. With no store the page works as from Finder.

**Browser only** (`noDisk()`, `fvServer()`). On any other host, a sidecar load that fails without
`flowviz serve`'s own answer (it names itself in `Server`, so its 404 for a sidecar not written yet is still an
ordinary first load), or a `PUT` answered 405 or 501, puts the page in `browser only` once, with the state
button back and no send to agent, instead of an error on every save. If `window.claude` has appeared by then
(a runtime that arrives after the first run), the page becomes a claude.ai one instead.

**Copies** (`copyText()`, `selectionCopy()`, `copyPanel()` in `template/flow.js`; `.copyp` in `template/flow.css`;
`copyText()` in `template/draw.js`, through `FLOWVIZ.copyText`). In a frame, a selection copy (a hidden textarea
and `execCommand('copy')`) goes first, inside the click; elsewhere the clipboard API first, as before. When both
refuse, the copy panel opens with the whole text selected and says to press ⌘C (Ctrl+C) and paste it in the
chat; never `alert()`. The label says which: `… copied`, `… copied by selection`, `copy it from the box`. On
claude.ai **send to agent** (same `#flowSend`) saves to the store at once and says `saved: tell the agent`; with
no store it copies the block. **Save evidence** and the **state** button open the panel there instead of a
download. Served by `flowviz serve`, every one of them behaves as before.

**`flowviz pull <page>.html <file|->`** (`bin/flowviz-pull.py`). Lands state the agent got some other way as
`<doc>.flow.json`: db_get's whole answer (its summary skipped), a bare state object, or a pasted copy block
(turned back into the state's shape). Merged by the page's rule, the sidecar backed up first; a doc id that is
not the page's, or state older than the last `flowviz relabel`, is refused; what the store left out is printed;
a block's missing tick is kept and named, since a block cannot say a box was unticked. `flowviz captures`, and
readers such as ANIMATION_STUDIO's `cartoon:mockup read`, work unchanged. AGENTS.md has a short *Publishing a
page to claude.ai*; the cheat sheet, README, CLAUDE.md and the no-sidecar hint of `captures` say the same.

Tested with `test/claude-store.cjs` (new: the fixture `test/store.src.html`, built into a scratch folder and
driven in headless Chrome inside a sandboxed iframe on another origin with no clipboard delegated, as claude.ai
frames it), 49 of 49: with no `window.claude` the page reads `browser only`, sends no `PUT`, keeps ticks across a
reload, and copies by selection (`0 captures · 2 ticks copied by selection`, the block on the clipboard) or,
with that refused too, opens the panel focused and selected. With a stub `window.claude` whose `use("db")` is
an in-memory store with the platform's shapes (frozen snapshots, `exists`, `fromCache`, `hasPendingWrites`, a
cached empty answer first, a 256 KiB check, polling as the platform refreshes): the ticks, words and output land
in `flowviz/store-test`; a second device with an empty browser loads them and writes nothing; a change on it
reaches the first while open, with no write loop; no `_flow/` or sidecar request is made; a 400 KB output is cut
to 4.6 KB in the store and stays whole in its browser, also after the other device saves over it; a refused
`set` reads `claude.ai: invalid_argument`, and send to agent then copies the block; `use("db")` null reads
`browser only`; a runtime that sets `window.claude` only after the first run is found when the sidecar load
fails, and the store is used; send to agent says `saved: tell the agent`; Save evidence opens the panel. Served by
`flowviz serve`: `disk-backed`, the sidecar written, `send.json` left. `flowviz pull` on the stub's answer as
db_get prints it, on a pasted block (alone, and onto a newer sidecar), on another page's id and on an older
state, then `flowviz captures`. The human's case before and after, the same framed page, two ticks, a real
click: built by 3.9.1, `clipboard blocked` and the clipboard untouched; built by 3.10.0, `0 captures · 2 ticks
copied by selection` and the block, both ticks in it, on the clipboard. Opened directly, both copy as before. PLAN.html and the three examples rebuilt and audit clean.

Minor: no cap, id or sidecar field changed (a capture may now carry `cut`, which a page keeps like any key it
does not know). A page built before 3.10.0 keeps the old behaviour until it is rebuilt and republished.

## 3.9.1 — 2026-12-07 · Copy captures for agent carries every box ticked

**Why.** Where a page is not served, a claude.ai artifact among them, **Copy captures for agent** is the only
way what the human enters reaches the agent, and it left out every checkbox. The human ticked go, change or
skip and an option on each card of a mockup review page, pressed the button, and the block they pasted back
held only the words they had typed (`vars`): every tick was lost. The page had them all along, in
`state.checks`, and **Save evidence** already printed them.

**The copy** (the `#flowAgentCopy` handler in `template/flow.js`). The block gains `checks: {"<ck id>": true}`:
every ticked `label.chk` box, a choice's (`data-group`, `data-when`) included, true values only, the key left
out when none is ticked, as `notes` is. It is read from `state.checks`, never from the page, so a tick made on
an older build travels once the page is rebuilt or republished at the same address and opened again. Every
other key and value, and their order, are unchanged: `checks` comes after `done`. The button's label counts the
ticks: `0 captures · 2 ticks copied`. SPEC §6, AGENTS.md, README.md, CLAUDE.md and the no-sidecar hint of
`flowviz captures` now say what the block carries.

Tested in headless Chrome over CDP on a report with one plain checkbox and two in a group, opened from disk
with `?theme=light` and the clipboard stubbed. With nothing ticked the block has no `checks` and the label no
ticks. After two ticks (real change events) it holds exactly those two ids and the label reads `0 captures ·
2 ticks copied`; reloaded and copied again with nothing ticked, it still does. The human's case: two ticks and
a typed line on the page as 3.9.0 built it, whose block kept the line and lost the ticks; the same address
then rebuilt by 3.9.1 and reloaded, and the block carries both ticks beside the line. A tick taken back stays
`false` in state and is left out of the block. 16 of 16 checks pass; the four reference builds audit clean.

Patch: no cap, state or spec field changed; the sidecar, serve and every id are untouched. A page built
before 3.9.1 keeps its old copy until it is rebuilt. Its ticks are in its state, so they travel the first time
the rebuilt page is opened in the browser that made them.

## 3.9.0 — 2026-11-22 · choices: a note says when its picks are done

**Why.** On a page of notes that each ask for a verdict and, with it, one of several options, the human ticked
**go** on three notes and no option, and nothing on the page said so: "When we do those sub-section picks,
indicate when it is done with a label because it's easy to miss with how it is setup now." The agent found
out only when it read the state back.

**Choices** (`choiceBlocks()`, `choiceState()`, `renderChoices()` in `template/flow.js`; `.pick-mark`,
`.pick-count` in `template/flow.css`; SPEC §1.3c-2). A checkbox may name a group (`data-group="an option"`) and
say when the group is asked (`data-when="<ck id>"`). The boxes of one group inside one block (the nearest
`details.more`, else the row) are one question. The block's summary carries a label drawn from what is ticked:
**to do**, **pick an option**, **two ticked: a verdict**, **done**; and a row that holds such blocks counts
them with the rows shut (`1 of 2 done · 1 to finish`). The labels follow every tick and every hydrate, in both
themes and in print, and are left out of the words at rest like the other marks the page draws from state.
Pages without `data-group` are unchanged: the labels are opt-in, so no existing deliverable moves on rebuild.

Tested in Chrome on a nine-note page (37 grouped checkboxes): nothing ticked reads to do; go alone, pick an
option; go and an option, done; go and change, two ticked: a verdict; an option with no verdict, pick a
verdict; skip alone, done; and each row's count follows.

## 3.8.0 — 2026-11-01 · send to agent, ⌘↩ finishes a step, Copy image, and every page knows where it lives

**Why.** The human wanted to copy a deliverable's absolute path from the page itself, and to retire a
finished one with a single command to a place nobody has to choose: not each agent, not each time. After
pasting a step's output, to finish it and move on without reaching for the mouse. And, on a served page, to
hand what they did straight back to the agent serving it, instead of telling it in another window.

**Copy image** (`stillPng()`, `copyImage()` in `template/draw.js`, `i-image` in `template/icons.svg`). Every drawing's
strip gains **Copy image** beside Copy HTML. It renders the drawing at rest through `snapshotSvg()` — the still
picture Copy HTML already carried, every look baked into attributes, the icons copied in with their paints
resolved — now in the theme the page shows, draws it onto a canvas at 2× (capped at 8192 px a side) and writes
it to the clipboard as `image/png`, handing `ClipboardItem` a promise so Safari still counts the click.
Shift-click, a refusing clipboard, or a browser without one, saves `<drawing id>.png` instead. The audit renders
the picture in both themes and fails **picture copy: needs page styles** on an unresolved `var()`, a missing
icon or unparseable SVG; with the paints left unresolved, or the copied icons misnamed, a copy of `checkout`
fails it (44 unresolved; 10 icons missing). Tested in Chrome: the click put a 2488×1128 PNG of `checkout` (dark)
and a 2008×600 PNG of `PLAN`'s spine (light) on the clipboard, read back intact; Shift-click saved the file.

**Send to agent** (`sendToAgent()` in `template/flow.js`, `do_POST()` in `bin/flowviz-serve.py`, `bin/flowviz-wait.py`).
A served page's pill gains **send to agent**. A press saves at once, through `POST _flow/send/<doc>`, which serve
writes exactly as a PUT (the PUT's code moved into `_save_state()`, which both use), then leaves `<doc>.send.json`
beside the page. The new `flowviz wait <page>.html`, run by the agent in the background, watches for that file,
takes it (into `.flowviz/sent/<doc>/`, so each send is read once) and exits 0 with the `captures` readout, which
wakes an agent whose harness reports a finished background command, as Claude Code does. A send made while
nothing waited is kept, and the next `wait` returns it at once; `--timeout MIN` gives up with exit 3. While it
waits it leaves its pid in `.flowviz/wait/<doc>.pid`, so the page can say *Sent. Your agent was waiting and has
it now*, or *Saved to disk. No agent is waiting right now*. A serve older than 3.8.0 answers 405, and the page
says to restart it. ⌘↩ on the last step points at the button. `flowviz archive` moves the send records with the
page. Tested served, end to end: a real click in Chrome on a page in a subfolder woke a background `wait`, which
printed the pasted capture; with no waiter the page said so and the next `wait` returned in 0.2 s.

**⌘↩ finishes a step** (`doneAndNext()`, `nextStep()` in `template/flow.js`). ⌘↩, or Ctrl+Enter off a Mac,
anywhere in a step does what `Done` does — the tick pops, the step folds 300 ms later — and opens the next step
to run, its row with it, with the focus in it: on the gate of a write step not yet acknowledged, else in the
paste box, so the next paste needs no click. Next is the next step not done in page order, in the same place (a
Results step never sends you into the playbook, nor the reverse), and never a `rollback` row unless you are in
one: a rollback runs only when something failed. The next step is scrolled to after the fold, so the two never
fight. A step already done just moves on; the last one folds. The composer and the to-do form keep their own
Enter. Every paste box's placeholder ends *· ⌘↩ marks it done and opens the next step*, and `Done`'s title
says so. The audit presses it (**hotkey ⌘↩: step not done or next not opened**) in the first unfinished step
and puts back done, open, focus, scroll and the pending fold; with the listener, the focus or the row opening
removed, a copy of `DEPLOY.html` fails it each time with the step named. Real keys, through Chrome's
DevTools, walk `DEPLOY` from b1 to b4 and skip its rollback.


**The file panel** (`template/flow.js`, `template/flow.css`). The pill gains **file**, last. It opens a panel
under the pill with this page's absolute path and `flowviz archive '<path>'`, each with a copy button, and the
folder the page will land in today. Opened from disk the path is the page's own (`location`), so a page moved
since its build still names itself; served, it is the path the build stamped. A page already inside the archive
says so instead of offering the command. Esc and a click elsewhere close it; it never prints. Long paths
break after a slash, never mid-name.

**`flowviz archive`** (`bin/flowviz-archive.py`). Moves the page, its `.src.html`, `<doc>.flow.json`,
`<doc>.assets/`, `.flowviz/history/<doc>/` and every figure its source names into
`<root>/<YYYY-MM-DD>-<project>-<doc>/`: root is `$FLOWVIZ_ARCHIVE`, else `~/Archive` (`~/Archives` when only
that exists), project is the folder under `~/Projects`, and a doc id that already names its project is not
prefixed twice. A figure another source in the folder also names is copied, so that page still builds; a taken
name gets `-2`; `--to` names the folder outright; `--dry-run` lists what would move. Folders it leaves empty
go; the page's own folder stays. The archived source rebuilds where it lands.

**One root** (`bin/flowviz-build.py`, `bin/flowviz-results.py`). The build stamps `path`, `bin`, `archive` and
`stem` into `window.FLOW` (flat, after `doc` and `kind`, so serve's and captures' loose readers are unchanged).
The Results archive step reads the same root, so `$FLOWVIZ_ARCHIVE` moves both. It still moves the whole work
folder, as before.

**The audit opens it** (`buildAudit()` in `flow.js`, `browser_rows()` in the audit). **file panel: cut off or
wrong** opens the panel for real and fails when it leaves the window, cuts a line, shows another path or offers
a command naming another file. Pushed off the window, given a truncated path, or given a command for
`/elsewhere.html`, a copy of `PLAN.html` fails it each time with that cause named.

Minor: no cap, state or spec field changed. A page built before 3.8.0 gains **file** on its next build.

## 3.7.0 — 2026-10-26 · a second click closes the drawer, and reports start lean

**Why.** Two things the human kept meeting. A click on a box opened its drawer, and a second click on the
same box opened it again, so closing it meant finding the ✕ in the drawer's corner. And deliverables came
back fuller than the ask: rows lettered a to f and a playbook of actions when the human had asked only for
a diagram or an answer. The scaffold invited it, with four rows and three steps by default, and every
example in the docs asked for five rows and seven steps.

**The second click** (`template/draw.js`). Clicking the box or connection whose drawer is open closes it, as
the canvas, ✕ and Esc already did; a different box still switches the drawer to it. A step's **Details**
button does the same. While a box's drawer is open, its peek says *Click again to close*. `activate()` now
calls `toggleDrawer()`, which closes the drawer when `shows()` says it already holds that element.

**The audit tries it** (`gestures()` in `draw.js`). Each drawing gains **second clicks that keep it open**,
measured on its root canvas: after the first click opens a box's drawer, the box is clicked again at its
middle, and must close it. A box the open drawer now covers is not tried, since the canvas and Esc close it.
It is 0, the runtime's fault, and `flowviz audit --browser` relays it. With `toggleDrawer()` made to always
open, it fails 6 of `checkout`'s boxes, by name. The audit's label column widens to 50 characters to fit it.

**Reports start lean** (`bin/flowviz-new.py`, `AGENTS.md`, `SPEC.md` §1.2d, the cheat sheet, the template).
A new rule beside the first: make only what was asked for, and every cap is a ceiling, never a target.
Asked for a diagram, the deliverable is a drawing page, with no card, rows or steps. Asked for an answer, it
is a report with one row and no playbook. Asked to do or run something, one `context` row and one action
row. More rows come only one per idea the human needs. `flowviz new report` now scaffolds exactly that:
`--steps` defaults to 0 and `--rows` to 1, or 2 with steps, and the playbook gets its own section header
only when two or more rows sit above it. `--rows` on a drawing is refused, as `--detail` was. `AGENTS.md`
gains *As few rows as it takes* and a tenth thing not to do: don't pad.

Minor: no cap, state or spec field changed, and the audit passes every report it passed before. A page built
before 3.7.0 keeps its old drawer until it is rebuilt. Pass `--rows` and `--steps` to get the old scaffold.

## 3.6.2 — 2026-10-19 · every connection label shows whole with Labels on

**Why.** With Labels or Timings on, a drawing with a flow hid most of its connection labels: each chip sat in
the connections' layer, under the boxes, the step discs and every later line, at the middle of its line,
which is exactly where a step disc sits. On `checkout` with both layers on, 6 of its 9 chips were cut: five
by the boxes either side and a step disc, one by a later line. The toggle showed labels nobody could read,
and no check caught it.

**The chips** (`template/draw.js`, `template/draw.css`). They move to their own layer, over the boxes, steps
and marks, so nothing is drawn over them. `updateChips()` then places each one where it covers nothing,
from `chipSpots()`: beside its line near the middle (above a run, right of a drop), the other side, on the
line, or up to 56px off it with a thin leader back to its line, the leader slid along the chip until it
clears every step and arrow. It never lands on a box, its corner marks or status tag, a step disc, a result
mark, a zone's tag, an arrowhead, another chip or the canvas edge; hiding another line costs, so it is
avoided where it can be. The hardest chips go first. A new flow places them again, since its steps move.
The chip takes its connection's hover, selection, focus and walkthrough state through `edgeOn()`.

**The audit reads every chip** (`chipsCovered()` in `draw.js`, `browser_rows()` in the audit). Each drawing
gains **labels covered or covering**, measured on its root canvas with Labels, with Timings and with both
on, in every flow: a chip something is drawn over (`elementFromPoint` across it), or one on a box, step,
mark, zone tag or other chip, is named with what it is under or on. It is 0, the runtime's fault, and
`flowviz audit --browser` relays it. It fails on three breakages: the chips back in the connections' layer
(1 on `checkout`), placement blind to boxes and steps (9), and chips not placed again for a new flow (4).

Patch: no cap, state or spec field changed. A page built before 3.6.2 keeps its old chips until it is rebuilt.

## 3.6.1 — 2026-10-19 · the peek is never cut off, and the audit tries both gestures

**Why.** On a report's spine drawing, hovering a box showed a peek with its last lines missing: the peek
lived inside the canvas card, whose `overflow:hidden` cut off everything below its edge. A spine canvas
three rows tall has about 340px, and a peek with three facts is about 220px, so it fit neither above nor
below its box. On the human's report, 8 of 9 boxes lost their text this way. No check caught it.

**The peek** (`template/draw.js`, `template/draw.css`). It moves to `<body>`, fixed to the window, so neither
the canvas card nor a row or wiki page around the drawing can cut it off. It goes above its box when that
fits in the window, otherwise below, otherwise on the roomier side, always clamped inside the window. It
follows its box when the page or the canvas scrolls and hides when the box leaves the screen. It sits over
the drawer (z 72, drawer 70) and under the image viewer (75). In a pasted drawing it carries `.fvx` for its
tokens, as the drawer does.

**The audit tries both gestures** (`audit()` in `draw.js`, `browser_rows()` in the audit). Each drawing gains
two rows, measured on its root canvas. **Peeks cut off** shows every box's and connection's peek, places it
with the runtime's own code, and names whatever cuts it off: the window or a clipping ancestor. **Clicks that
open no drawer** clicks every box at its middle through `elementFromPoint`, and names the box when something
covers it, when no drawer opens, or when something covers the drawer. Both are 0, both are the runtime's
fault, never the author's, and `flowviz audit --browser` relays them. They fail on four breakages: the peek
put back in the stage (8 of 9 cut off, the bug above), a click that opens nothing, a transparent layer over
the canvas, and a hidden drawer.

Patch: no cap, state or spec field changed. A page built before 3.6.1 keeps its old runtime, and its audit,
until it is rebuilt.

## 3.6.0 — 2026-10-18 · one outlined, illustrated look for every drawing

**Why.** The human shared ten ByteByteGo infographics and asked for drawing components in that style, the
database, client and server icons above all, with one colour scheme across drawings instead of a new palette
per picture. What matters is the aesthetic and the outline.

**The look** (`template/draw.css`, `template/draw.js`). A box is a pale fill of its kind inside a 2px outline
of its kind: flat, no shadow, no coloured tile. Its 36px icon and its label are one group, centred in the box; with
the Labels layer on, the group slides to centre on the wider of the label and the tech line. Labels are weight
700 in ink. Connections are ink (or the walked flow's colour) and end in an open chevron. Step numbers are
larger discs ringed in ink, and the current one pulses by growing. Zones are dotted with a pale fill and carry
their label in a solid pill; a neutral zone's pill is ink. The canvas loses its dot grid, so the dotted zones
read. A drawing page's title gets a green bar. The sequence view uses dotted lifelines, ink arrows with
chevrons and the map's own box heads, centred on their lifelines; the drawer shows a box's own icon on its kind.

**The icons** (`template/icons.svg`). 65 components on a 48 grid, 39 redrawn under their old names and 26 new:
`users desktop laptop code firewall chip llm spark index cubes vector chat shield cert hourglass calendar docs
book checklist pulse eye tool plugin workflow target bulb`. Each is ink outlines (`currentColor`, set to
`--i-ink`) on flat fills that are custom properties: `--i1 --i2 --i3` come from the box's kind (each kind gains
`-p` and `-l` paints), and fixed paints mean the same in every drawing: gold for keys, locks, alerts and ideas,
green for lamps and passes, coral for heat, metal for hardware frames. `--iline` paints a stroke that stands
alone, ink on light paper and light on dark, so it never vanishes in the night theme. UI glyphs are unchanged.

**Copy HTML.** The still picture resolves every icon's paints at the box it sits in, so the picture keeps its
colours on a host that strips styles.

**Unchanged.** The grid (240 × 132 cells, 172 × 56 boxes), routing, every cap, the motion grammar, every spec
field and every icon name. A rebuild restyles every drawing; no spec needs an edit. `zoneTag()` gives the zone
pill and the browser audit's zone-label hit test one geometry.

**Merged with 3.5.0.** The detail slot, the `status` tags and the PR helpers take the new look unchanged; the
`removed` strike-through starts at the label's own x, inside the label group, so it lifts and slides with it.

Minor: a restyle; no cap, spec field or icon name changed, and the audit fails nothing it passed before.

## 3.5.0 — 2026-10-18 · a detail drawing under the spine, a box's status, and PR helpers

**Why.** A report that explained one pull request worked for its reader but had to break the standard: under
the spine sat a class call graph for the same path — one box per class, one edge per method call, a walkthrough
of the calls — and it needed far more boxes and steps than a spine may have. Changed classes were marked by a
symbol typed into their labels. And building it took a throwaway script to copy excerpts and hunks, escape them,
list the files and count them — whose checks caught an excerpt off by one, a file left out and a wrong count. The
user approved the shape and asked for it to stop being an exception.

**The detail slot** (SPEC §1.2c, AGENTS.md *A second, finer drawing*). `div.detail`, directly under the spine,
holds exactly one drawing on its own cap tier: ≤20 boxes, ≤4 zones, ≤2 flows, ≤20 steps per flow; every other
cap is the spine's. `flowviz new report … --detail [boxes]` scaffolds it (off by default). The audit and
`?audit=1` report it as its own section (`detail <id>`), and check that there is one, holding one drawing, right
under the spine. Screens at rest stay ≤3 for the page: the brief says a report with a detail usually needs a
two-line title and a shorter verdict, and that splitting is still the answer.

**`status` on a box** (SPEC §2.3, §2.4). `"new" | "changed" | "removed"`, drawn as an ink tag on the box's foot —
solid NEW, outlined CHANGED, dashed REMOVED with the label struck through — so it never collides with a kind's
tint or a result's border and corner glyph, and the three differ in grey print. It is in the Key, the peek, the
drawer and both halves of Copy HTML. The audit counts it per canvas (*9 of 13 boxes: 4 new, 5 changed*), as
does `?audit=1`, and notes a label that still carries a typed marker: switching to `status` changes no id.

**PR helpers and `flowviz pr`** (SPEC §1.8, AGENTS.md *Explaining a pull request*). A read-only report with two
diagrams always (spine for the system, detail for the classes) and rows in three groups: what is new, hop by
hop; shared changes, with who else runs them and the risk; files and review. `flowviz pr` prints the read-only
commands that save the inputs; `pr new` scaffolds from them, pinned to the head commit; `pr fill` expands
`<!-- pr:lines PATH A-B -->`, `pr:hunk PATH N|@L`, `pr:diff PATH`, `pr:files`, `pr:commits`, `pr:reviews`,
`pr:checks` and the `data-pr` vitals from the saved diff, `pr.json` and the checkout — files in GitHub's order,
one sentence visible and the verbatim diff behind one click, new test methods named — keeping what the author
wrote, warning when a range cuts a block, writing nothing unless every marker resolves. The audit fails a PR
helper whose file rows do not match the diff (missing, extra, out of order, miscounted), whose code or diffs are
not verbatim, whose vitals are not the counts, whose head is not pinned, or that has a step or no detail.

**Smaller.** `labels shrunk to fit` names each box and its label, as crossings name their pair; the brief and
SPEC say that connection labels are never shrunk (their chip grows) and so are not measured. Screens at rest
are compared unrounded and shown rounded up to two decimals, so `3.01` fails where `3.0` used to hide it. SQL in
a command block is the author's to verify: nothing here parses it. The cheat sheet's `F=` line, its examples,
the scaffolds' next-step lines, the captures hint and the footer's rollback command name the toolkit where it
actually lives.

**Reference.** `examples/pr/`: PR #418 of a fictional shop service — 15 files, 4 commits, a 5-box spine and a
13-class detail with 9 status tags and a 14-step call order — built from its own `pr/` inputs and `checkout/`.

Minor: a new slot and field with their own caps; no existing cap changed, and the audit fails nothing it passed
before.

## 3.4.0 — 2026-10-09 · figures: the pictures the author shows

**Why.** A report could draw a system and take the human's screenshots as evidence, but the author had no way
to show a picture: the wizard page a step ends at, the dialog with one line to read, the photo from last time.
The human wants to see what they should see before they run the step, and an agent can take that picture.

**Figures** (SPEC §1.3e, AGENTS.md *Show them what they should see*). `<figure class="shot"><img
src="shots/ready.png"><figcaption>…</figcaption></figure>` inside a row, a step or a drawing's depth section,
never on the card or the spine, which are read at rest. The caption is one sentence, ≤20 words, saying what
to look at, and doubles as the alt text. `flowviz build` inlines the file as a data URI and stamps the tag with
its file, sha256, bytes and pixel size, so the page stays one file; it refuses a missing or remote file, a
non-image, and anything over 10 MB. At rest the figure is a thumbnail 360 px wide with its caption; click,
Enter or Space opens it full size in the viewer the evidence images use, with ← → across the figures of the
same step, row or depth section; on a drawing page it is cloned into the drawer with its section and travels
with Copy HTML. Print shows every figure full width with its file and hash.

**Caps and checks, only where a figure exists.** Largest figure ≤1 MB, figure bytes ≤6 MB a page, caption ≤20
words; failing checks for an image the build did not inline, a figure with no caption, an `<img>` outside a
figure, and a figure on the card or spine (or, on a drawing page, outside a depth section); notes for a file
outside the folder and for one over 1 MB, with the command that shrinks it. The `?audit=1` panel measures the
two byte caps too. A page without a figure audits exactly as it did.

**`flowviz shot`.** `shot <url | file.html[?audit=1]> --out <dir>/shots/<name>.png [--size WxH] [--wait ms]
[--theme dark]` takes the picture with the same headless Chrome the audit finds, of anything with an address — a
dashboard, an admin page, a built FLOW_VIZ page with its audit panel — and stops Chrome as soon as the PNG is
complete, because Chrome often never exits on its own. A picture that already exists (a photo, a prior run's
`<doc>.assets/<sha256>.png`, whose path `captures` prints) is copied into `shots/` instead. A window on the
human's own screen is theirs to capture, with them at the keyboard.

**Reference.** `PLAN.html` carries two: the checkout drawing at rest in row b, and its own audit panel in step
e3, both taken with `shot`. The cheat sheet, the scaffold's row comment and CLAUDE.md describe the shape.

Minor: new component with its own caps; no existing cap changed, and the audit fails nothing it passed before.

## 3.3.0 — 2026-10-08 · playbooks in run order, and which agent does which step

**Why.** In an MSI deploy playbook, the step *take a snapshot of the current version before deployment* came
after the deploy step. The human had to back-pedal over a change already made, or go on with no restore
point. A playbook is run once, top to bottom; its order is part of what it says.

**The rule** (SPEC §1.3d, AGENTS.md *Order*). Everything a write needs sits above it: the restore point,
preconditions, the package staged and verified, dependents stopped. Then the write, the test that proves it,
and the rollback, which restores from the restore point by id. `data-after` names a step above. A caveat sits
in or above the step it governs. Before handover the author reads the step sentences top to bottom, as the
human will, and reorders while the ids are still free to move. The rule is also in the cheat sheet and in the
row comment every scaffold carries.

**Audited, not blocking.** `flowviz audit` notes a step below a write that takes a restore point (snapshot,
backup, checkpoint, the current state saved), or says *before X* where a write above already does X, outside
a rollback row. It also notes a `data-after` that points at a step below. The check reads words, not intent:
it is a backstop for the read-through, not a replacement.

**Which agent does which step** (AGENTS.md, the cheat sheet, CLAUDE.md). One agent can do all of it; shared
out, each step goes to the cheapest agent that gets it right the first time. An **Opus agent, or equivalent**,
is the Lead: it decides what the deliverable says and judges what the human pasted. A **Sonnet agent, or
equivalent**, is the Builder: it makes the deliverable fit the standard and fixes every OVER and FAIL whose fix
leaves the meaning unchanged. A **Haiku agent, or equivalent**, is the Runner: it runs the commands as written
and relays the output verbatim, deciding nothing and never running the human's steps. When a run stops
behaving (a traceback, a third rebuild naming the same cap, a missing sidecar on a served folder), an Opus
agent with a different brief, the Supervisor, takes over: it reproduces on the reference builds to tell a
deliverable fault from a toolkit fault, fixes the one at fault, and never papers over a runtime defect in a
deliverable. The tiers are Claude's; a model of the same class serves the same role.

Minor: no cap changed, and the audit fails nothing it passed before.

## 3.2.0 — 2026-10-05 · screenshots in a paste box, and verdicts set by hand

**Images.** Every paste box takes an image as well as text: paste one, drop a file on the box, or **+ image**
beside **re-run**. The text box is unchanged — text on the clipboard still pastes as text — and only text is
matched against the rules; a capture that is only images reads `captured`. Images sit in a strip under the box,
numbered `b4·1`, `b4·2`, captioned, and open full size with their hash. Served, each one is sent on its own
to `PUT _flow/asset/<doc>/<sha256>.<ext>` and written once to `<doc>.assets/`, named by its hash: `flowviz
serve` checks the type from the bytes, the 10 MB limit and the hash, and the sidecar holds only the reference.
Not yet on disk, an image is kept in the tab (and the browser's IndexedDB, where it answers) under an amber
*only in this browser* line, and sent when the page next reaches its server. **An image over 10 MB is
compressed in the page** first: WebP (JPEG where WebP is unavailable) at a high quality, scaled down only if
that is not enough, with the original's type, size and pixels recorded; a 17 MB screenshot lands as about
4 MB at full resolution. Re-run keeps images with their attempt; removing one keeps its record and its file.

**Verdicts set by hand.** The verdict chip is a button. It opens a panel under the step's foot with pass, fail
and no match, the derived one marked, and a required one-line reason. The derived verdict is kept and still
re-derived on every load; the one set by hand drives the chips, progress and outcome. A violet ✎ marks it on
both chips, one line under the foot gives the time, the derived verdict, the reason and **back to derived**,
and the playbook counts it (`1 set by hand`). If the output changes afterwards, that line turns amber.

**Back to the agent.** State schema 6 adds a capture's `images` and `override`, nothing at the top level, so
relabel and fold move them with their step for free. `flowviz captures` prints each image with its absolute
path and each override with its reason and the derived verdict, and counts both; Copy captures for agent and
Save evidence carry them, with sha256 per image; each image prints full width under its step, so print to PDF
is a complete evidence document. `flowviz results` works the outcome out from the verdicts as set and names
every one set by hand. The audit notes them. AGENTS.md: open every image before concluding, and report a
verdict set by hand as the operator's call.

Minor: no cap changed. Decided from a plan with mockups, now kept in the local, untracked `Archive/`.

## 3.1.1 — 2026-10-04 · one + at the foot of a step

The line on every seam between steps is gone, and so is the row of **+ step after** and **+ to-do** buttons
at each step's foot. In their place, one small violet **+** sits between the verdict and **Done**. Pressed, it
turns into × and forks out **+ step after** and **+ to-do** along the row, nearest first, while the verdict
steps aside (the row's header still shows it); a choice, Esc or a click anywhere else folds it back. Opened
from the keyboard it does not animate, focus lands on the first option, and the arrow keys move between
them. With reduced motion, or Motion off in the pill, it fades without moving. The prompt under a red chip
and **+ Add a step** at the end of a playbook are unchanged.

Patch: no cap, state or audit changed.

## 3.1.0 — 2026-10-01 · steps and to-dos the human adds mid-run

**Added steps.** A playbook no longer has to be right the first time. Mid-run the human can add the step
that was missing: from a line on every seam between steps (on hover), **+ step after** at each step's foot,
the prompt under a `fail` or `error` chip (*Was a step missing before b4?*), or **+ Add a step** at the end of
a playbook. One composer serves all four: one sentence, read or write, an optional command, with the audit's
rules shown as meters while typing — 20 words, one sentence, ASCII, one line, and a **fix** for smart quotes —
and nothing refused. The step is drawn in place in violet, dashed, with a proofreader's caret where it went
in, and behaves as any step does: gate, copy, paste box, Done, re-run, dimming, progress, evidence. Its id is
the step it follows plus the next free letter — `b3a`, then `b3b`; `b0a` before a row's first step — so no
number moves and nothing pasted is orphaned. With no rule yet its chip reads `captured`, not `no match`.

**To-dos.** One section at the end of every report, one line at rest: *add to write-up* (the write-up is
missing something; **make it a step** turns it into one, closing the to-do as `→ b1a`) and *do after* (a
task once the run is over). `t` anywhere, or **+ to-do** in the pill with its open count, adds one tied to the
step you were last in, without the page moving. Rows and steps carry a small violet count at rest.

**Back to the agent.** State schema 5 adds `added` and `todos`; an added step's output uses the ordinary
`captures` and `steps` keys. Removing writes a tombstone (`gone`), because the load merge is a union and a
deleted key would come back from the other store. **Copy captures for agent** and **Save evidence** carry
both. `flowviz captures` prints an added step in place, marked `+`, a removed one apart, and the to-dos
after the playbooks; `--json` has them too. **`flowviz fold`** (new) writes added steps into the source
after the step they followed, under the same ids, chaining `data-after`, with the template's own words left
where only the agent can write — so the audit blocks until the pass and fail lines, the regexes and any gate
are written; `--todo t2` folds an *add to write-up* to-do the same way. `flowviz results` names unfolded
steps and open to-dos; `flowviz relabel` moves `added` and to-do anchors with the steps they hang off.

**Audited.** The naming check accepts a folded step's id (`b3a` between `b3` and `b4`), and the audit notes,
without failing, any added step or open to-do in the sidecar beside the page. What the human added is left
out of every cap: added steps, the counts on rows and steps, and the to-do section's height.

**Fixed: an older page could erase newer state.** `merge()` copied only the keys it knew, so a page built
before a key existed dropped it on its next save. It now keeps keys it does not know, and `flowviz serve`
carries over any top-level key a save leaves out; serve's index lists open to-dos per page.

Minor: no cap changed, and the audit fails nothing it passed. The design was approved from the prototype in
`mockups/todo-steps/`.

## 3.0.0 — 2026-09-29 · letters for rows, numbers for steps, and values that carry

**Names.** Rows are lettered a, b, c… in order, and a step's id is its row's letter and its number in that
row: `b1`, `b2` … `bn`; a Results section's steps are `r1`, `r2`…. The page shows the id where the counter
was, so "look at b3" names one step on screen, in the sidecar and in the agent's read-back. Mnemonic ids
(`push`, `bb`) are retired: **the audit now fails a report off the convention**, which is why this is a
major version. `flowviz new` and `flowviz results` write conforming ids.

**`flowviz relabel`** moves an existing report onto the convention without losing what was pasted. It
rewrites every reference in the source, backs the sidecar up and re-keys its captures, ticks, emits and open
rows, and records the move in a `flowviz-relabel` meta, so state a browser still holds is re-keyed the next
time the page opens. A tab left open from before the move is refused (`409`, pill *ids moved: reload*)
instead of writing the old ids back. PLAN and the deploy example were moved with it.

**Emits.** A value one step prints now reaches a later step's command without being retyped:
`data-emit="VER=VERSION ([0-9][0-9.]+)"` on the producing step's paste box, `{{b1.VER}}` in the later
command. The value is the capture group of the last match, re-derived on every paste and load and cached in
the sidecar under `emits` (schema 4). Until it exists the token shows as written and copy refuses — *b1 has
not run* — and a value that is not paste-safe is refused the same way, so nothing unresolved reaches a
console. The build and the audit fail a token that cannot resolve and a regex without exactly one capture
group; the audit warns when the producer is not on the consumer's `data-after` chain, and on any `PASTE_`
placeholder left in a command. `flowviz captures` prints each value beside its capture
(`b1 -> PREV=2.2.4`). A report with no `data-emit` renders, copies and saves as before. In the deploy
example, the rollback now pins the exact version `b1` printed instead of trusting `rollout undo`.

Fixed on the way: the collapsed row's ⧉ copied nothing, and the agent export dropped a closed step's
command and sentence, because Chrome reports no `innerText` inside a closed `<details>`. Both now read the
text directly.

## 2.1.0 — 2026-09-28 · Copy HTML

Every drawing gains a **Copy HTML** button for pasting it into a wiki page. The snippet carries its own
scoped styles (`.fvx`, generated by the build from flow.css and draw.css, so it cannot restyle the host
page), the icon sprite, the spec and depth, the runtime, and a still fallback: an SVG with every colour and
result mark inlined, plus a `<details>` per box. Where the wiki allows scripts it is fully interactive —
drawer, peeks, flows, segments, notes; where scripts are stripped the picture and details still show; it has
no blank lines, so markdown wikis keep it whole. Several snippets on one page share one runtime.

Known limit: the snippet's styles cannot leak out, but a host page that styles generic class names the
live drawing also uses (`.edge`, `.node`, `.row`) can reach in. The still fallback is immune — it carries no
classes. Mounting the live drawing in a shadow root would close this.

## 2.0.1 — 2026-09-28 · the drawer fits its content

The details drawer was a fixed 440px, and its body was a grid with no column limit: one wide code block or
table stretched the column past the panel's edge, cutting off everything to its right, and three-column
tables wrapped into fragments. Now the column is locked to the panel; the drawer starts at 520px and widens
to fit its widest code block or table, up to min(720px, 55vw); tables that still do not fit scroll inside
their own box, code wraps, and on a phone the sheet spans the full width.

## 2.0.0 — 2026-09-28 · results, and quieter drawings

**Results.** When the human has run a playbook, the agent closes the report with a `section.results` placed
above the card: the outcome (`pass`, `fail`, `blocked`, `inconclusive`) with its chip, a claim, a summary, one
drawing marking where the run passed or failed, next actions, and a gated step that moves the finished folder
into the archive. `flowviz results` starts it from the sidecar — outcome and counts worked out, the diagram
begun from the spine drawing, the archive step written — and never overwrites one. Audited: its own caps,
≤150 words and ≤1.5 screens, with the report's three screens measured without it. `examples/deploy/` is the
worked example, with its captures committed.

**Result marks on drawings.** `"result": "pass" | "fail" | "error"` on a box, connection or flow step: green
with a ✓, red with a ✕ at the stop, amber with a ⚠ near the source — the verdict vocabulary, drawn.

**Flows are off by default.** A drawing is boxes and connections with no flow chips, step badges or Walk
through unless the human asks for a walkthrough; its connections still move, in plain ink. `flowviz new`
scaffolds none; `--flows N` adds them.

**Done moved.** The `Done` button sits in the bottom-right corner of each step, beside the verdict chip.

Major, because the flows cap loosened from 1–3 to 0–3: the standard's rule counts any cap change as major,
so a looser drawing is a visible decision rather than a quiet one.

## 1.0.0 — 2026-09-28 · every row says what it is for

A report's six rows read as six claims with no sign of whether to read them or act on them. Now:
- **Row kinds.** Every row carries `data-kind` — `context`, `finding`, `record` (read), `investigation`,
  `test`, `change`, `rollback` (action), or `decision` — and `flow.js` draws the label at the start of the
  summary, all labels one width so the claims line up. The label is injected, never written.
- **Section headers.** `<h2 class="sec">` groups the rows: ≤3 per report, ≤4 words each, and no row
  before the first. Quiet micro-labels with a hairline, counted in words at rest.
- **Audited.** New caps (section headers, longest header, rows before the first header, rows with no
  kind) and an author check that fails a label that does not match what the row holds: an action with
  nothing to run, or a read-only row holding steps.

Major, because the spine's shape changed: a 0.6.0 report still renders, but fails the audit until its rows
have kinds and headers. `flowviz new report` scaffolds both.

## 0.6.0 — 2026-09-28 · drawings

Rebuilt on a new machine from the 0.5.1 brief, `AGENTS.md`, `SPEC.md` and `PLAN.html`, and extended with a
second deliverable. Report caps are unchanged, which is why this is a minor bump.

**Added — drawings.** A system, or a segment of one, written as a JSON spec (boxes on a grid, connections,
up to three flows of one-sentence steps) plus HTML depth, and drawn by a shared runtime:
- the look approved in `mockups/checkout-system.html`: pastel component tints by `kind`, icons, zones,
  numbered step badges, a dot-grid canvas, and a night theme designed alongside it;
- a fixed motion grammar — dashes for sync calls, slower dots for async messages, two lanes for two-way
  traffic, red with a ✕ for a failing call, grey and still for connections outside the selected flow;
- four gestures as four layers: look, hover (peek ≤25 words), click (drawer, unlimited, with a note for the
  agent), play (a labelled packet walks the flow);
- Map, Sequence and Spec views from one spec; segments with ghost boxes and a zoom transition;
- drawing caps: ≤12 boxes (≤9 as a report spine), ≤4 zones, 1–3 flows of ≤9 steps, one-sentence steps,
  ≤60 words on the canvas, 0 crossings, 0 labels shrunk to fit, 0 zone labels crossed.

**Added — toolkit.** `flowviz new drawing`; `flowviz audit` reads every drawing spec (caps, ids, references,
vocabulary, grid, straight-through-a-box) and `--browser` measures the layout caps in headless Chrome;
`flowviz captures` reads back drawing notes alongside step captures and re-derives verdicts from the
current rules; `examples/checkout/`.

**Changed.**
- State schema 3 adds `notes`; schema 1 and 2 sidecars load unchanged.
- The sidecar PUT is relative to the page, so a report in a subfolder saves beside itself.
- `flow.js` now injects the status pill rather than every report carrying it in markup.
- `flow.js` exposes `window.FLOWVIZ`, the state API drawings use.
- The report spine defaults to a drawing, and `.spine .fv-drawing` counts as the one diagram.
- FLOW_VIZ is its own repository again (`github.com/RumbleGG/FLOW_VIZ`), so footers carry the sha
  that built them and a working rollback command.
- Mermaid is no longer vendored. Sequence views come from drawing specs; state diagrams are not supported
  yet.

**Fixed.**
- Vitals used `.vitals div`, which also boxed the number and label inside each tile.
- Pasting a capture did not un-dim a step waiting on it with `data-after`.

**Found by testing the entry doc.** A fresh agent given only `AGENTS.md` produced a clean OAuth drawing in
two rounds, and reported what the doc left it to guess. From that: zone `cols`/`rows` are documented as
inclusive; a `threat` kind (red, broken edge) and an `alert` icon let an attacker look like one; the browser
audit fails a zone label that a connection runs through; connection `label` ≤16 and `ms` ≤20 chars are
capped; `ms` is documented as optional; and rule 9 now separates replacing someone's document (don't)
from rebuilding your own (fine — `build` keeps history).

**Found by the first audit.** The approved mockup broke a cap it had never been measured against: a fact of
26 characters against a cap of 24. The drawing changed; the cap did not.

## 0.1.0 – 0.5.1 · reports (previous machine)

Built on the previous machine; the history lives there. In order: the three layers and the caps, both themes
and the build step (0.1); the served round trip into a sidecar (0.2); notes, re-runs, hashed evidence and
print (0.3); an interpreter-error tier so a crashed command can no longer read as `pass`, verdicts
re-derived on load, and the paste-safety author checks (0.4); the `Done` button, the twin verdict chip,
Pacific display times and headless measurement of screens at rest (0.5).

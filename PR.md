# Explaining a pull request

Printed by `flowviz pr`. It adds to `AGENTS.md`, which covers everything a PR helper shares with any other report:
the caps, the rows, the drawings, the hand-over. `F=~/Projects/FLOW_VIZ/bin/flowviz`.

A **PR helper** explains one pull request to the person reviewing it: what is new, what else the change
runs, and every changed file with its exact diff. It is a report — the same caps — with a fixed shape, and
it is **read-only**: no playbook steps, and the card says so. They will be made often, so the toolkit does
the copying: nothing a reviewer reads as code, diff or count is typed by hand.

**1 · Save the inputs, read-only.** The commands are at the end of what `$F pr` prints. Into `<dir>/pr/`: `pr.json` (`gh pr view
--json …`: GitHub's file order and counts, the commits with dates, the reviews, the CI checks), `pr.diff`
(`gh pr diff`), `review-comments.json` (the line comments, for you to read). Then a local checkout of the
PR head, anywhere: every line number in the report is pinned to that commit.

**2 · Scaffold.** `$F pr new "<claim>" --dir <dir> --pr <dir>/pr/pr.json --diff <dir>/pr/pr.diff --checkout
<path>` writes the report and fills it: the head commit on the card's meta line, the counted vitals, the
per-file list, the commits, the reviews and the checks.

**3 · Write it.** Two diagrams, always:

- **Spine** — the path through the system, within the spine caps: a zone around what the PR touches, a
  flow for the happy path and one for the main rejection path.
- **Detail** — the class call graph for that path: one box per class, one connection per method call, one
  call-order flow, `"status"` on every class the PR adds or changes. Fold an unchanged helper class into
  its caller's box when it would only add crossings, and say so in that box's depth section. Each box's
  depth section holds its code: `<!-- pr:lines shop/refunds/handler.py 6-33 -->`.

Rows, in three groups, under these three headers:

| Header | Row | Holds |
|---|---|---|
| What is new | `context` | the new path, hop by hop: one disclosure per hop, a one-line summary visible, the exact excerpt inside |
| Shared changes | `finding` | every change that also runs outside the PR's stated feature: a table of the change (a disclosure holding its hunk), **who else runs it**, and **risk**. This is the row a reviewer reads before approving: keep it apart from the new feature |
| Files and review | `record` × 3 | the per-file list; a reviewer table (who asked what, and whether it is **fixed**, **disputed with evidence**, or **open** at the pinned head) above the generated reviews and CI; the commit table |

**The per-file list** follows two rules, and `pr fill` keeps both: **GitHub's order, strictly** — the order
of the Files changed tab, which `pr.json` carries; never alphabetized, never regrouped by source, config or
test — and **one sentence visible, the exact diff behind one click**: the name, `+added −removed` and your
one plain sentence at rest; inside, your few bullets, the new test methods for a test file, then the file's
hunks verbatim. You write only the sentence and the bullets. **Never paraphrase a diff.**

**Markers.** `pr fill` expands each one after it, up to `<!-- /pr -->`, and replaces that on every re-fill:

| Marker | Becomes |
|---|---|
| `<!-- pr:lines PATH A-B -->` | lines A–B of PATH at the pinned head, numbered |
| `<!-- pr:hunk PATH N -->` | the Nth hunk of PATH's diff, verbatim (`@L`: the hunk holding new line L) |
| `<!-- pr:diff PATH -->` | every hunk of PATH's diff, verbatim |
| `<!-- pr:files -->` | the per-file list, in GitHub's order |
| `<!-- pr:commits -->` · `pr:reviews` · `pr:checks` | one row per commit (sha, date, what it did) · each reviewer's latest review · the CI checks at the head |
| `data-pr="files\|lines\|commits\|tests"` on a vital's number | the count |

What you write survives a re-fill: a file's sentence, its notes between `<!-- pr:notes -->` and `<!--
/pr:notes -->`, a commit's *what it did*. Fill writes nothing unless every marker resolves, warns when a
range cuts a block in two (the off-by-one at a method boundary), and keeps the old source in
`.flowviz/history/`. Write no marker inside a file's notes.

**Also on the card:** vitals for files changed, lines added and removed, commits, new tests, and the PR's
own unit of change (*1 new endpoint*, *2 new tables*). If a broader tracker report exists for the feature,
link each finding to its row id (`TRACKER.html#c`) and name this report in that row, both ways.

**The audit** fails a PR helper whose file rows do not match the diff — a file missing, an extra one, one
out of GitHub's order, a count that disagrees — and one whose excerpts or hunks no longer match the
checkout and the diff, whose vitals are not the counts, whose head is not on the card or not the one in
`pr.json`, that has a step or no detail drawing, or a marker still reading `PATH`. **When the PR moves**,
save the inputs again, re-read what changed, then `$F pr fill <NAME>.src.html --repin`: every line number
moves with the head.

**Who does what.** The Lead reads the diff and the comments and decides the claim, the hops, which changes
are shared and how risky, each file's sentence and every review status. The Builder writes the markers and
the spec, runs `pr fill`, `build` and `audit --browser`. The worked example is
`~/Projects/FLOW_VIZ/examples/pr/PR-418.html`.

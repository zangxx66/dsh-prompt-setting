# `/prompt-setting` REST contract (frozen)

Stage 1B freeze. Stage 1C (the settings UI) may build against every field and
every status code below; changing any of them is a contract change, not an
implementation detail.

- **Prefix**: `/prompt-setting` — one `webServer` route of kind `prefix`, owned
  by this plugin. Nothing else may claim the prefix.
- **Encoding**: every response is JSON (`application/json; charset=utf-8`) with
  `cache-control: no-store`. The only non-JSON responses are the empty-body
  `405` and the bare status-code replies from the trust fence.
- **Trust fence** (0.2.3+, Revision 58): the route is registered with an
  explicit `auth: 'required'` policy; the carrier runs `webserver/authorize`
  (Connection answers it) and writes `401`/`403`/`503` with an empty body
  **before** the handler. `connection.requestRejection` was removed from the
  Host API and is not called. The handler keeps one fail-closed check: when the
  `connection` service is absent it answers `503 trust-fence-unavailable`
  rather than serving an unauthenticated route from a carrier that ignored its
  own policy.
- **Session id**: a session is identified by `Agent.id`, which the Host shares
  with the session log. It is passed as `?session=<id>`; it is never used to
  build a filesystem path directly (see §4.2). It also selects the **scope** the
  snapshot is probed under (§2.4).

**Revision 2 (review fix).** Two defects found in review changed the snapshot's
semantics; both are reflected below and are breaking for anyone who had already
built on revision 1:

- the snapshot now probes the **session's own scope**, not the unscoped assembly,
  and reports which scope the verdict describes via the new `frozenScope` /
  `frozenScopeReason` fields (§2.4, §5.8). A preset that freezes a session with
  `{complete: true}` is now detected for that session;
- each probe's config is matched to its own `AssembleContext` by **object
  identity**, so a concurrent assembly by any other caller (including a real turn
  for the same session) can never receive the probe's synthetic section (§2.6).

**Revision 3 (live-machine fixes).** Two defects the real machine exposed:

- **`frozen` is now decided solely by whether this plugin's probe section
  survived** (§2.4). The previous rule also treated "the result is not
  `registered.length + 1` sections" as a freeze, which misfired on the entirely
  normal case of another plugin appending a section — it reported
  `frozen: true` and marked **every** section non-overridable, i.e. a read-only
  panel. Nothing about `frozen` or `overridable` is derived from a section count
  any more;
- **`rendered` never renders a missing variable value as a bare `undefined`,
  and `renderedResolved` / `unresolvedVariables` report it instead** (§2.3).

Also new: `effective[].origin` marks a section another listener added after the
waterfall, so the browser can label it instead of reading it as our override or
as an anomaly (§2.2).

**Revision 4 (stage 2 — history, diff, export/import).** Additive only: every
path, field and status code frozen in revisions 1–3 keeps its exact meaning and
its exact bytes. Concretely, the `PUT` and `DELETE /overrides` response bodies
are **byte-identical** to revision 3 — the new change log is read through its own
route, never smuggled into a frozen body. New in this revision:

- `GET /prompt-setting/history` — one layer's bounded change log (§8);
- `GET /prompt-setting/diff` — section-level and line-level comparison of two
  versions of one layer (§9);
- `GET /prompt-setting/export` — a schema-versioned JSON document (§10);
- `POST /prompt-setting/import` — the same document applied **atomically**, with
  a `dryRun` preview (§11);
- `DELETE /prompt-setting/overrides?reset=true` — whole-layer reset, as a new
  mode of the existing route and method (§12).

The three new error statuses an import can produce are `409` (an existing layer
file that cannot be read), `413` (a body over the import cap) and `500` (a staged
file that failed its own re-validation); a rejected import always leaves the
existing configuration byte-identical (§11.5).

**Revision 5 (refresh semantics — both layers, on the request path).** Revisions
1–4 refreshed the workspace layers only where a route happened to ask for one,
and read the user layer once at mount and thereafter only from this plugin's own
save paths. An external edit to `$DSH_HOME/prompt-setting/overrides.json` — a
hand edit, a config-sync tool, another process — was therefore invisible to a
running mount until it was reloaded. Revision 5 removes that asymmetry:

- one `refreshLayers()` re-reads the user layer **and** every known workspace
  layer as the first statement of every handled route request, before anything
  in that request can fail (§5.5). An external edit is visible to the very next
  request, with no remount and no file watcher;
- a request that then fails (any `4xx`/`5xx` a write path can produce, the
  rejected import included) still refreshed first, so a failed write can never
  desync memory from disk for longer than the request that failed;
- the assembly path is unchanged and still performs **no IO at all**: the
  waterfall listener reads the in-memory cache those refreshes maintain, so a
  change on disk is never observed *during* an assembly.

No response body and no status code changes: every shape frozen in revisions 1–4
keeps its exact bytes. Two layer-status refinements ride along, both expressed
inside the existing `enabled` / `reason` fields (§5.6):

- a user-layer file that this mount has read and that has since disappeared is
  reported `enabled: false` with `missing-file: … was removed after it had been
  read`, rather than degrading into "this layer holds no overrides";
- a file that has **never** existed is unchanged — an empty, `enabled: true`
  layer — which is the honest state of a profile that was never configured, and
  is what revisions 1–4 always reported.

**Revision 6 (client build stamp).** Additive, with exactly one new field: `GET
/prompt-setting/ping` now answers `clientBuild`, and the browser half renders the
comparison. The question this settles is「the tab I am looking at — which
`client.js` is it running?」, which until now could only be guessed at (a stale
tab keeps running the bundle it was loaded with; the host keeps serving the new
bytes, so both are "working" and they disagree).

- `clientBuild` — `{hash, size, mtime}`, computed **on every request** by reading
  the `client.js` this process publishes, or `null` when that file cannot be read
  or its marker region is unusable (§14.2);
- the page fingerprints **itself**, from the running factory's own source, and
  publishes `data-build` / `data-build-server` / `data-build-match`
  (`true` \| `false` \| `unknown`), rendering
  `data-warning="client-build-stale"` only when both digests really answered and
  really differ (§14.3).

Everything else is untouched: no other route, field, status code or response byte
changes, and the `E1–E5` probe, the snapshot, both override layers and every
stage-2 route keep their exact shapes.

**Revision 7 (one owned prompt section, and a write face narrowed to it).** The
plugin stops being a general "override any section" editor and becomes **one
prompt section of its own plus a read-only view of everything else**. This
revision is **breaking for the write routes** — deliberately, and it is the only
revision that narrows rather than adds:

- the Host half registers one section of its own during `apply`, with the
  reserved name `prompt-setting:custom-prompt`, `order: 1000000` (past every
  placement the shipped package defines), `text: ''` and `interpolate: false`
  (§15.1–§15.3);
- `PUT /overrides` accepts **one name and one action**: the reserved name with
  `action: "replace"`. Any other name is `403 write-locked`; any other action on
  the reserved name is `400 unsupported-action`. Both verdicts are reached
  before the layer is resolved and before anything is written, so a rejected
  write leaves every file byte-identical (§4.1, §15.5);
- the single-name `DELETE` accepts the reserved name only, and answers
  `403 write-locked` **before** it would answer `404 override-not-found` (§4.3);
- `DELETE ?legacy=true` is new: it removes the layer's frozen overrides and keeps
  the reserved one. `?reset=true` keeps its exact Revision 4 meaning — the whole
  layer, reserved entry included — and the two flags together are
  `400 conflicting-query` (§12.2, §15.6);
- `POST /import` refuses a document that carries any non-reserved section name
  with `403 write-locked`, in a dry run as well as in a real import (§11.1).
  **(Revision 7; withdrawn in Revision 53 — see below.)**
- `GET /export` carries only the reserved entry of each layer and declares what
  it dropped, per layer and in total, as `exportScope` (§10).
  **(Revision 7; withdrawn in Revision 53 — see below.)**
- an existing override of any other name keeps working **exactly** as it did in
  Revision 6 — same assembly result, byte for byte — but no **write** route can
  create or update one any more *(Revision 7–52 also said no route **imports**
  one; Revision 53 (g-074) withdrew that half — §15.7)*. It is *frozen
  read-only* against the write face, and a hand edit of the layer's file remains
  the escape hatch (§15.8).

**Revision 53 (g-074) withdraws the migration half of three of those bullets,
and nothing else.** The import bullet (a document carrying a non-reserved name),
the export bullet (`GET /export` carries only the reserved entry) and the
「no route can … import one any more」 clause of the last bullet describe the
「导得出去、导不回来」
shape the owner retired on 2026-10-16. §10 and §11.7 now say that an export is
the whole installation and an import restores it, with `version: 2` written and
`version: 1` still read for the backups that already exist. The `PUT` bullet, the
single-name `DELETE` bullet, `?legacy=true` / `?reset=true`, and「an existing
override keeps working exactly as it did」are **unchanged**: a frozen override is
still frozen against the write face, it is only no longer frozen against a
backup.

One consequence is stated rather than left to be discovered: the plugin's own
section is always registered, so it is always visible in `base`/`effective` and
counts as one more entry there — while contributing **zero bytes** to the
rendered prompt until a user writes something (§15.2). And a scope with an active
`complete: true` section still collapses to that one section, which means the
reserved section (and therefore the user's text) does not reach the prompt at all
in such a scope; the snapshot reports that, and the UI must say so (§15.4).

**Revision 8 (the reserved section is kept last — 「我的 Prompt」真·排最后).**
Strictly additive, and it changes no route, field, status code or response byte.
The live machine showed that `order: 1000000` does not actually put the user's
text last: another plugin (`dsh-expression`) registers its own
`system-prompt/assemble` listener **before** this one, appends
`dsh-expression:companion` after `next()` returns, and is therefore *outer* to
this plugin — its post-`next()` step runs later. What Revision 8 adds:

- a second `system-prompt/assemble` listener, registered `{prepend: true}` so it
  is outer to every listener registered **before** it (a later `{prepend: true}`
  registration would be outer to it in turn — §6·E2, §15.10 residual 2). Its single
  job: after `await next()`, if the reserved section exists, carries non-empty text
  and is not the last entry, move it to the end; otherwise return the downstream
  value **by reference** (§15.10);
- the **existing** override listener is untouched: same registration, same
  position, same `base` record, same probe consumption, same `detectFrozen`, same
  `applyOverrides` and same identity rule (§5.3). Nothing about the snapshot
  changes;
- the scope of the promise is stated exactly: **when the section has text**, it is
  the last entry of the final `assembly.sections` — past sections other listeners
  append in the waterfall — **except** in the three residual cases §15.10 and §7
  record (a `complete: true` scope, a listener prepended after this mount, and any
  reordering of sections this plugin does not own).

An empty reserved section is deliberately **not** moved: it renders zero bytes
(§15.2), so its position is unobservable in the prompt, while moving it would
break the identity rule of §5.3 and the zero-diff guarantee that rests on it. The
whole listener therefore does nothing at all until a user writes something.

**Revision 9 (a frozen scope is a block, not a footnote).** Client-half only, and
strictly additive to this document: no route, field, status code or response byte
changes. The panel that owns the write face (§15.4) used to state a frozen scope
in one red line while its save button stayed enabled and its success copy stayed
unconditional, so a stored write could be read as an effective one — the exact
misreading §15.4 exists to prevent. What Revision 9 fixes:

- the frozen block carries both `data-warning="mine-frozen"` (kept) and the
  boolean `data-mine-frozen="true"`, states three things — the reason, where the
  text went (the selected layer's configuration), and that it does **not** reach
  the assembly the verdict describes — and names what the user can do about it
  (switch to an agent preset that does not declare `complete`, or drop the
  declaration, then reload the session);
- the block also carries `data-mine-frozen-certainty`: `"certain"` for a certain
  frozen snapshot (`frozenScope: "session"` with `frozen: true`, or
  `frozenScope: "global"` with no session selected), `"unknown"` for the
  `frozenScope: "global"` + session case §2.4/§7.2 forbids presenting as frozen.
  Those two cases render their own copy (`mineFrozenWarn`/`mineFrozenBody` vs
  `mineFrozenUnknownWarn`/`mineFrozenUnknownBody`); the shared
  `mineFrozenHowTo` is the actionable half in both. The verdict is the
  snapshot's own `frozen`/`frozenScope` and nothing else — a reserved entry
  arriving as `applied: false` is **not** a freeze signal (issue #1: a section
  with no override is `applied: false` with `reason: null` per §15.3, so an
  unconfigured install renders no block at all);
- the state line carries `data-mine-effect`: `"none"` for a certain freeze,
  `"unknown"` for that unknown case, `"next-turn"` otherwise — so the pair
  (`data-mine-state="saved"`, `data-mine-effect="none"`) is assertable offline
  without reading any copy;
- the copy shown after a successful write while the scope is frozen is the
  conditional form (`mineSavedFrozen`, `savedNoticeFrozen`; `mineSavedUnknown`,
  `savedNoticeUnknown` for the unknown case) and never the bare `mineSaved` /
  `savedNotice` wording. The delete path keeps `deletedNotice` unconditioned:
  this revision is scoped to the success wording of the write that §15.4 is about;
- the write stays **enabled**: a frozen scope blocks the effect, not the
  configuration, and no path clears what the user typed — the draft survives the
  freeze, tab switches and layer switches, and saves normally once the scope is
  not frozen.

The three-state `frozenScope` semantics of §2.4 and §7.2 are untouched: a global
freeze with a selected session still reports **unknown**, never "not frozen" —
and the panel does not relabel that case as a frozen session either.

**Revision 10 (graded unresolved consequences — g-025).** Additive: two new
snapshot fields, `unresolvedThrowing` and `unresolvedLiteral`, and new client
copy. No existing field, route, status code or value changes: `rendered`,
`renderedResolved` and `unresolvedVariables` keep the exact meaning and bytes
they had in Revision 3 (§2.3).

The reason is that one sentence — "an unresolved `{{reference}}` is left
literal" — was hiding two very different outcomes. The shipped renderer
**throws** on an unresolved reference in a section that interpolates, so that
session's prompt cannot be assembled at all; in a section with
`interpolate: false` it hands the braces through untouched, so the preview **is**
the real prompt. The panel said the same cautious thing about both, which
alarmed the harmless case and understated the fatal one. What Revision 10 adds:

- `unresolvedThrowing` and `unresolvedLiteral` split the unresolved names by the
  section that carried them (§2.3), so the browser states the consequence
  instead of guessing it;
- the warning card for a throwing reference now says the **real assembly will
  fail** — the prompt cannot be built, and this text is not it — and names the
  literal half separately when both kinds are present in one render;
- a literal-only unresolved reference renders a **non-warning** card
  (`data-note="rendered-literal"`) that says the preview is the real prompt;
- the preview stays read-only throughout: nothing is written back into the
  assembly, no user section's `interpolate` is ever flipped on, and the prompt a
  turn actually receives is still produced by the shipped `renderPrompt` alone.

**Revision 11 (the「我的 Prompt」variable-substitution switch — g-026).** The
gate §15.3 installed becomes a switch the user can open. Revision 11 justified
that by teaching the write face to answer the renderer's own question; Revision 15
(§16.9) made the justification unnecessary — the section never interpolates, so
opening the switch cannot expose the session to the renderer at all. Every
Revision 1–10 field, route, status code and byte keeps its exact meaning; the
switch is **absent by default**, so an install that never opens it behaves
byte-for-byte as it did before.

- `interpolateCustom` is a **config-level** field of either layer (§16.1). Absent
  means OFF; the workspace layer wins over the user layer on *statedness* — a
  workspace layer that states nothing inherits the user layer, one that states
  `false` does not;
- `GET`/`PUT /prompt-setting/interpolate` read and write it (§16.4), and
  `GET /snapshot` reports it under `layers.interpolate` (§2.3a);
- with the switch ON, `PUT /overrides` and `POST /import` refuse text whose
  references could never expand, with `400 unresolvable-variable` and **zero bytes
  written** (§16.4). The judgement is a pure transcription of the shipped
  `interpolate()`: malformed group, illegal name, unregistered name
  (`dsh-system-prompt/lib/index.js:157-176`). Since Revision 15 this is a UX
  guard rather than a safety gate (§16.9) — the conditions it refuses are
  unchanged, the reason it refuses them is;
- opening the switch validates the text **already stored** in both layers
  (§16.5). Revisions 11–14 also degraded an armed layer found on disk; Revision 15
  removed that pass, because a layer's text can no longer break an assembly and
  degrading it would silently discard the user's prompt;
- Revisions 11–14 flipped the **live section definition object** the service was
  handed. **Revision 15 does not, and never will** (§16.2): `interpolate: false` is
  structural. The switch takes effect on the next turn by changing what the plugin
  expands, with no re-registration and no restart.

Two deliberate softenings, both stated rather than hidden:

- a reference whose name **is** registered but whose value is `undefined` in the
  probed assembly is a **warning**, not a refusal (§16.3). The value belongs to
  the session, not to the text: a probe with no active agent leaves agent-scoped
  providers valueless, and refusing the save would make the switch unusable
  whenever nothing is running. The strict reading is still implemented and
  asserted (`scanThrowingReference`, `test/interpolate.test.mjs`);
- the renderer's malformed-group condition is now also reported by the **preview**
  `unresolvedThrowing`, where the earlier reading called it prose (§16.6). It is
  reported with the same 16-character excerpt the Host's own message quotes.

**Revision 12 (the independent audit of Revision 11 — g-026).** Four findings,
two of them pure-UI reachable bypasses of the switch's one invariant ("no stored
text may make a real assembly throw"), are fixed here. Every Revision 1–11 field,
route, status code and byte keeps its exact meaning, and the two-valued
`PUT /interpolate` body keeps its exact spelling and effect:

- **F1 — the write verdict is about the text, not about the write target.** The
  old check asked "does the layer being written interpolate?" and let a text in
  through a layer that was closed *at that moment*, after which flipping **another**
  layer's switch armed it. The verdict is now `armedLayers` (§16.4): text is
  validated whenever some assembly that renders it has its switch ON. The audit's
  two-step bypass, its reverse direction (a write into the user layer while a
  workspace is armed) and its `import`/`dryRun` twin are all refusals now;
- **F3 — the assembly decides on its own context.** The process-wide flag the
  request path used to write is gone from the assembly path: the decision is
  taken per dispatch, from the config that dispatch resolved, and applied to the
  `sections` that dispatch renders (§16.2). A session-less request (the ping is
  one) can no longer move any session's behaviour. Revision 15 keeps this rule
  unchanged while deleting the field it used to write;
- **F2 — the advisories are on the wire.** The `undefined`-value warning the
  validator always computed was being discarded; it now rides the write, arming
  and import responses as an additive `warnings` array and is rendered in
  「我的 Prompt」 (§16.3);
- **F4 — the switch has three states.** `inherit` (the key is absent), `on`
  (`true`) and `off` (`false`), spelled `{"state": …}` on `PUT`; the legacy
  `{"enabled": false}` still means "back to unstated", byte for byte (§16.8).
  Without explicit OFF a workspace layer could not close a switch the user layer
  opened, so the panel showed OFF while the session really inherited ON;
- **F5 — a degraded layer is perceivable.** The load-time degradation keeps the
  `missing-file` shape (the whole layer contributes nothing), and the reason plus
  the recovery path are now rendered where the text box is, not only in 「高级」
  (§16.5).

The audit's four route-level reproductions are frozen as regressions in
`test/route.test.mjs` (§16.4, §16.5), and the differential fuzz against the real
`renderPrompt` keeps its 0-miss / 0-false-positive result.

**Revision 13 (the second independent audit of Revision 12 — g-026).** That audit
cleared F2–F5 and kept F1 blocked: the cross-layer rule was right, but two ways of
**taking its verdict from data other than the data the decision uses** were left
open. Both are closed here, under one standing rule:

> **Whenever the data a verdict needs is missing, or a verdict is taken from a
> source other than the one the decision actually uses, the outcome is
> fail-closed** — refuse the write, do not participate in interpolation, or
> degrade explicitly with a reason. There is no fail-open case.

- **D1 — the judged set and the write target now have one source.** The F1 verdict
  ranged over `state.workspaces` (the cache built by `refreshLayers()` at the top
  of the request) while the write target was resolved through
  `workspaceRegistry.list()` — so a workspace the registry started listing later
  in the same request was missing from the judged set, and
  `armedLayers(...).some((layer) => layer.root === target.root)` was `false` by
  construction. The write was then stored **unverified** and returned 200, and the
  session really did throw on its next turn. `targetFor` now loads the resolved
  root into the cache before any verdict is taken, and
  `assertTargetJudged` refuses (`400 write-target-unverified`) a target that is
  still not in the judged set (§16.4);
- **D2 (Revision 13; superseded by Revision 15, §16.9) — an unverifiable assembly
  renders literally instead of throwing.** The
  load-time self-check can only check names when it holds a variable table, and
  the table arrives with the first HTTP request — so between `mount` and that
  request a hand-armed layer carrying `{{nope}}` slipped through and took the
  first real turn of the session down. The assembly path now takes its verdict
  from **the variable table that assembly itself carries**
  (`assembly.variables`), not from the cached one, and holds substitution back
  for that turn when the text cannot be resolved: the text renders literally, the
  reason was recorded per scope and exposed as
  `layers.interpolationHold` on the snapshot (§16.5, now deleted). The window's
  **real** consequence was one literal turn, never a throw and never a silent
  acceptance — and Revision 15 closed the window by construction instead
  (§16.9).

Both reproductions are frozen as regressions — the timing one in
`test/route.test.mjs` (a registry that lists the workspace only while the body is
being read) and the first-turn one against the **real** `renderPrompt` in
`test/integration.test.mjs`.

**Revision 14 (the third independent audit of Revision 13 — g-026).** That audit
kept F1/F3–F5 and the D1 half of the verdict closed, and found that the
**assembly** half of the verdict was still taken from the wrong data — twice over
— plus one bookkeeping defect. The standing rule of Revision 13 is applied one
level deeper: *the assembly's verdict must be taken from the very objects the
renderer will read, at the very point after which nothing can change them.*

- **E1 (Revision 14; superseded by Revision 15) — an `undefined` value is a throw
  condition, and the assembly treated it as one.** `interpolateHoldReason` used `lintPromptText().errors`, which routes
  `undefined` to `warnings` (§16.3's write-face reading) — so `{{cwd}}` with no
  value in this very assembly was interpolated anyway and `renderPrompt` threw
  `prompt variable "{{cwd}}" has no value for this assembly`, with no hold and no
  reason. The reachability was demonstrated, not theorised: DSH's shipped sections
  carry no `{{...}}` at all (the persona text comes from deployment config), so
  for a name with no shipped reference the reserved section is the *only* thing
  that can throw, and the panel explicitly invites the user to write
  `provider`/`model`/`cwd`. The assembly now judges with the **strict**
  transcription (`scanThrowingReference`); the write face keeps the soft reading
  on purpose, because its table is a probe's, not the session's (§16.3);
- **E2 (Revision 14; superseded by Revision 15) — the verdict was taken from the
  finished assembly, at the outermost point.** It ran inside `assembleHandler` and read `customTextOf(resolved)` — the
  config on disk. A listener that rewrote the reserved section after `next()`
  returned was therefore judged by text that is no longer rendered (a throwing
  final text could slip through), and a listener outer to that point could change
  the section or the table after the verdict was taken. The verdict now runs in
  the `{prepend: true}` listener's post-`next()` step — which Revision 14 believed
  was the last point at which this plugin could change the assembly — over the
  **final** `sections` text and the **final** `variables` table. (Revision 15
  deleted the whole verdict; the admission that the position was only believed,
  never guaranteed, is why.) The config one dispatch resolved is carried
  across the waterfall by object identity (`state.resolvedByContext`, a `WeakMap`
  keyed by the assembly context), so the probe slot is still consumed exactly
  where it must be and two concurrent dispatches cannot be confused for each
  other;
- **E3 (Revision 14; superseded by Revision 15) — the hold record was the current
  state, not a log.** `state.interpolationHolds` was append-only, so a snapshot kept returning a reason (and
  a timestamp) from a turn that no longer existed — after the text was made safe,
  after the section stopped rendering, after the switch was closed. A turn that
  does not hold now **deletes** its scope's key, so `null` means "not holding
  right now" (§2.3b). The clear route is the one this revision takes — the panel
  is not asked to render an explanation for a turn that no longer needs one;
- **E4 — `assertTargetJudged` stays as a defensive guard, and §16.4 now records
  why it is normally unreachable.** `targetFor` loads the target into the cache
  before any verdict, so the guard's branch is only reachable if a future refactor
  removes that step; it is kept because the direction it can be wrong in is
  over-refusal, which is explainable and repairable.

Every Revision 1–13 field, route, status code and byte keeps its meaning; the
only wire-visible changes are the two documented above (§2.3b's `null` semantics
and the fourth row of §16.3's table).

**Revision 15 (the final rework, design A — g-026; §16.9 is the authority).**
The fourth audit falsified the position premise the Revision 14 verdict rested on
(`{prepend: true}` is an `unshift`, so a listener registered **after** this plugin
can still be outer to it, and a host that drops the options object removes the
outermost slot entirely). Rather than patch the premise again, the section stopped
being an interpolated section at all:

- the reserved section stays `interpolate: false` **at every assembly** — the
  strict renderer can never see the text, so the four throw conditions above are
  unreachable through it. This is the design's whole value: the failure mode is
  structurally impossible, not prevented;
- the switch now means "the plugin expands the text itself", leniently, from the
  variable table the assembly carries; a reference that cannot resolve stays
  literal, and the answer never throws and never prints a bare `undefined`;
- `interpolateHoldReason`, the hold map, `layers.interpolationHold`,
  `resolvedByContext`, the load-time self-check and the layer degradation it drove
  are all **deleted** (D2, E1, E2, E3 above describe machinery that no longer
  exists, kept in this history because the audits and the regressions they
  produced are still the evidence for why the new design is shaped this way);
- the write face is unchanged in what it refuses — it is now a UX guard, and its
  messages say so. §16.10 lists every assertion this rewrite changed and what
  carries the coverage. The three reproductions are frozen in
`test/route.test.mjs` (a valueless name held with a reason; a final-section
rewrite held while a final-table registration is not; the record cleared by fixed
text and by a closed switch) and against the **real** `renderPrompt` in
`test/integration.test.mjs` (the 0-miss/0-false-positive differential corpus with
the `undefined` class required to be held, and a real first turn whose arming
layer names a registered-but-valueless provider).

---

**Revision 16 (the plugin version on the settings page — g-029).** Additive, and
the **client half only**: the settings page now states which version of this
plugin the host is running, read from the `version` field the ping has answered
since stage 1A (filled from `PLUGIN_VERSION`). No route, field, status code or
response byte changes; what is new is that the page consumes a field it used to
ignore:

- the root container publishes `data-plugin-version="<version>"` — the ping's
  value verbatim, or the string `unknown`. Every root container publishes it,
  including both failure cards (always `unknown`: neither can have reached the
  host);
- the status line adds the `stPluginVersion` tag (`插件版本: v<version>` /
  `Plugin version: v<version>`), beside the build stamp it shares that answer
  with (§13.8);
- `unknown` covers a failed or unreachable ping, a body without `version`, a
  non-string value and a string that declares nothing (`''`, whitespace only) —
  rendered as「版本未知」, never as a number. A value that carries text is shown
  byte for byte. It is the same asymmetry §14.3 applies to the build stamp, for
  the same reason: an invented answer is worse than an honest「未知」.

The client half carries **no version literal of its own**, and `package.json`'s
`version` is asserted equal to `index.js`'s `PLUGIN_VERSION` by reading both
files, so the one copy the page displays can no longer drift from the one the
host publishes.

---

**Revision 17 (the version moves beside the title, and links to the repository —
g-029).** Additive on the wire, and a placement change on the page:

- `GET /prompt-setting/ping` answers one more field, **`repositoryUrl`** —
  derived at import time from this package's own `package.json` by
  `repositoryUrlOf(manifest)`, in npm's order of authority: `repository.url`
  (trailing slashes folded first, then the `git+` prefix and a trailing `.git`
  stripped), else a bare `repository` string treated the same way, else
  `homepage` with its `#…` fragment dropped, else `null`. What survives must be
  `http://` or `https://`: an SSH spelling (`git@host:path`, `ssh://…`) is **not**
  rewritten into https — that would be guessing a different address — so it
  answers `null` and lets `homepage` (or plain text) answer instead. Never
  throws: an unreadable or field-less manifest answers `null`;
- the version **moves from the status line to the page title**: it renders in the
  heading's own row as `data-role="plugin-version"`, and the status line no
  longer renders a version node at all. The root container keeps
  `data-plugin-version`, and both failure cards keep their `unknown` (§13.8);
- with a `repositoryUrl` the node is an `a` element (`target="_blank"`,
  `rel="noreferrer noopener"`) whose `href` is that URL; with `null` it is a
  `span` marked `data-plugin-repository="unknown"` — **plain text, not a link**;
- neither half writes a repository URL (or a version) down: the URL is the
  ping's, the version is the ping's, and the manifest is the only place either
  can be edited.

---

**Revision 18 (timestamps are rendered in the reader's time zone).** Display-only:
**no wire field, no route and no stored byte changes.** The host keeps answering
UTC ISO 8601 (`…Z`) everywhere it already did — `snapshot.generatedAt`, a history
record's `at`, `exportedAt`, `checkedAt`, the install's `startedAt`/`finishedAt` —
and the page now **renders** what it shows to a human in the browser's own zone,
with the zone named:

- `snapshot.generatedAt` (the「快照生成时间」 in `data-region="status-detail"`) and
  a history record's `at` (`data-history-row`'s time node) both render as
  `YYYY-MM-DD HH:mm:ss GMT±h[:mm]` — e.g. a stored `2024-01-02T10:00:00.000Z`
  reads `2024-01-02 18:00:00 GMT+8` for a reader at UTC+8;
- the **export file name** (§13.3a) is a stamp too, and the one the user keeps on
  disk, so it is named in the same zone: `dsh-prompt-setting-YYYY-MM-DD-HH-mm-ss.json`
  — e.g. `dsh-prompt-setting-2024-01-02-18-00-00.json` for the same stored value.
  It carries **no zone label** (`:` folded to `-` because it is illegal in a
  Windows name, `+` doubtful in any name; the milliseconds are dropped), keeps the
  fixed-width fields that make it sort in exactly the order it reads, and derives
  from the **same** `exportedAt` the document carries — no second time source;
- the **shape is fixed, the zone is not**: the skeleton does not follow the
  locale (no 12-hour clock, no re-ordered fields), because what differs per
  reader is the zone and only the zone — two people comparing notes still read
  the same shape;
- the **stored UTC string stays reachable** as the node's `title`, so the value a
  host log shows is one hover away rather than lost;
- the renderer **degrades, never throws**: a value no `Date` can parse is echoed
  with the pre-Revision-18 `T`/millisecond fix-ups (and, for the file name, the
  pre-Revision-18 UTC spelling), an engine without `Intl` (or without
  `timeZoneName`) falls back to the UTC string or to no zone label, and a
  non-string/empty `at` renders nothing — exactly the input set the old helper
  accepted;
- the `?before=` bound and the log's own ordering are untouched: the server still
  filters and sorts on the stored strings (`seq` descending, `at < before`), so
  a `TZ` change on the reader's machine can never reorder or hide a record.

---

**Revision 19 (the version history stands alone — g-038).** Three changes, and
one of them is a **defect fix** rather than a feature: the settings page had one
tab that was both a read-only log and the page's way to overwrite every file, and
the log it showed was sliced by the page-level「查看范围」.

- **The tab is split in two (§13.0).** The first-level tabs are now five, in this
  fixed order: 「我的 Prompt」 / 「提示词总览」 / **「版本历史」** / **「备份与恢复」**
  / 「高级」. 「我的 Prompt」 is still the default. The export/import surface
  (`data-region="transfer"`, its export scope, import file, dry-run plan and
  second confirmation) moved **whole** into 「备份与恢复」, and 「版本历史」 renders
  no export/import entry point of any kind.
- **The history scope is decoupled from「查看范围」(§8, §13.3).** A history request
  is now `layer` + `offset`, plus the scope that *locates* the file: `session`
  filters **only when it is explicitly supplied and non-empty**, and the new
  `workspace` parameter locates a workspace's log **without** narrowing it to the
  writes of the one session that located it. The user layer is global: its log is
  the layer's whole log, whatever session wrote each record. 「版本历史」 has its
  own scope selector (workspace dimension, default = the current workspace) which
  the page-level「查看范围」does not touch — and which does not touch it.
- **The list is paged and bounded (§8.2, §13.3).** `GET /history` takes an
  `offset` (clamped, never an error) and answers `offset` / `pageCount` /
  `hasMore` beside the existing `pageLimit` and `total`; the page renders exactly
  one page of records inside a fixed-height, internally scrolling box, with
  「上一页」/「下一页」 disabled at the two ends. The page size is the **host's**
  (`pageLimit`): the bundle carries no page-size literal, and the first request
  sends no `limit` at all.
- Every Revision 1–18 field, route, status code and byte keeps its meaning. The
  `?session=` filter, the `?before=` bound, the `.jsonl` format, the retention
  bound, the corrupt-line tolerance and the lazy-fetch rule all survive; what
  changed is that a *reader* no longer has to know a session to see a layer's log,
  and that a log is no longer able to grow the page.
- `.jsonl` records are unchanged: a record still carries the `session` id of the
  write that produced it (`null` for a global write). Revision 19 changes who may
  **filter** by that field, not what is stored.

---

**Revision 20 (the scope becomes a disclosure, and a new file resets the view —
g-038 rework).** Client-half only: **no route, no query parameter and no stored
byte changes**, so `?workspace=` / `?session=` / `?offset=` keep their Revision 19
meaning exactly.

- **The version-history scope is no longer a wall of tabs.** Revision 19 rendered
  one tab per workspace, which grows a row at a time as workspaces appear. It is
  now a **disclosure**: one summary row (the current scope's name + 「更改」) with
  `data-scope-open`, and a picker rendered only while open — a search box over a
  fixed-height, internally scrolling candidate list, which collapses again the
  moment a candidate is picked (§13.3). Same interaction and copy as the
  page-level「查看范围」(§13.7, g-016), including the reused `scopeEdit` /
  `scopeCollapse` labels; only the label, the search placeholder
  (`histScopeSearch`) and the no-match line (`histScopeNoMatch`) are new. The
  「用户级 / 工作区级」layer selector is untouched: it has exactly two values, so
  it stays a segmented control.
- **A layer or scope change now clears the comparison state.** `diffSel` holds
  history ids, and an id means nothing outside the file it came from; changing
  either the layer or the scope used to leave the old selection highlighted and
  the old comparison on screen. Both paths now reset the offset to `0`, the
  selection to its default and the comparison to its empty state together
  (§13.3). **Paging deliberately does not reset it** — it moves inside one file —
  and that difference is pinned by a test.
- **The invariants of Revision 19 are untouched**: the history scope is still
  independent of「查看范围」, the user layer is still asked for globally, the
  workspace layer is still located-and-not-filtered by `?workspace=`, and
  `?session=` still filters only when explicitly supplied and non-empty.

---

## 1. Routes and methods

| Path | Methods | Purpose |
| --- | --- | --- |
| `/prompt-setting/ping` | `GET` | Stage 1A liveness probe. Behaviour unchanged, plus `clientBuild` since Revision 6 (§14.2), the page's own `version` read since Revision 16, `repositoryUrl` since Revision 17 (§13.8) and `launchKind` since g-036 (§14.2, §18.8). |
| `/prompt-setting/snapshot` | `GET` | Base + effective section views, frozen verdict, layering. |
| `/prompt-setting/overrides` | `GET` | Both layers and the merged list. |
| `/prompt-setting/overrides` | `PUT` | Upsert **the reserved section** into one layer, in one of its two modes (`replace` / `append`, Revision 36); any other name is `403` (Revision 7, §4.1). |
| `/prompt-setting/overrides` | `DELETE` | Drop the **reserved** override; `?reset=true` clears the whole layer (§12); `?legacy=true` clears only its frozen overrides (§12.2). |
| `/prompt-setting/history` | `GET` | One layer's bounded change log, newest first (Revision 4, §8); paged by `offset` and scoped by `session` / `workspace` since Revision 19. |
| `/prompt-setting/diff` | `GET` | Section + line comparison of two versions of one layer (Revision 4, §9); same scope as §8 since Revision 19. |
| `/prompt-setting/rollback` | `POST` | Move the **reserved section** back to a recorded version, appending a section-level `rollback` record (Revision 21; narrowed to that one section in Revision 22, §19). |
| `/prompt-setting/export` | `GET` | The **whole installation** as a schema-versioned JSON document: both layer views, every registered workspace layer, the preset library and the preferences (Revision 4; full backup since Revision 53, §10). |
| `/prompt-setting/import` | `POST` | Apply such a document atomically, with a `dryRun` preview — and restore that whole installation (Revision 4; the name-based write lock was removed in Revision 53, §11). |
| `/prompt-setting/interpolate` | `GET` | The「我的 Prompt」variable-substitution switch, per layer and effective (Revision 11, §16.4). |
| `/prompt-setting/interpolate` | `PUT` | Set that switch for one layer: `{"enabled": bool}` (Revision 11) or `{"state": "inherit"|"on"|"off"}` (Revision 12, §16.8). |
| `/prompt-setting/update-check` | `GET` | The upstream release check: is a newer release published, and is checking on at all? Always `200`, failures included (g-030, §17). |
| `/prompt-setting/update-check` | `PUT` | Record the on/off switch for that check: `{"enabled": bool}` (g-030, §17.4). |
| `/prompt-setting/update-apply` | `POST` | Start installing the release the last check named, through the official `pluginManager`, and answer a `requestId` immediately: §18.2. Carries `launchKind` (g-036, §18.8). |
| `/prompt-setting/update-apply` | `GET` | The phase of one tracked install (`?requestId=`), or — with no id — this mount's oldest **running** install: §18.3. Carries `launchKind` (g-036, §18.8). |
| `/prompt-setting/update-apply/cancel` | `POST` | Stop a running install: `{"requestId": string}` (§18.4). Carries `launchKind` (g-036, §18.8). |
| `/prompt-setting/download-region` | `GET` | Which update source is in force, and — with nothing stored — the availability decision that sets it (g-043, §17.7). Always `200`. |
| `/prompt-setting/download-region` | `PUT` | Record the choice: `{"region": "default"\|"cn"\|"custom", "registry"?: string}`, a custom address validated first (g-043, §17.8). |
| `/prompt-setting/presets` | `GET` | The preset library: the stored presets and the records of where they are applied (g-060, §20.2). Always `200`. |
| `/prompt-setting/presets` | `PUT` | Insert one preset (no `id`, the Host mints it) or edit one by `id` (§20.3). |
| `/prompt-setting/presets` | `DELETE` | Remove one preset **and cancel every application of it** — `?id=` (§20.4). Each affected workspace layer is restored before the library is written; a workspace that cannot be restored refuses the whole deletion. |
| `/prompt-setting/presets/tags` | `PUT` | Insert one tag (no `id`, the Host mints it) or edit one by `id` (§20.3.1, g-082). |
| `/prompt-setting/presets/tags` | `DELETE` | Remove one tag **and strip it from every preset that carries it** — `?id=` (§20.3.2). One atomic write; no dangling `tagId` survives. |
| `/prompt-setting/presets/apply` | `POST` | Write one preset into the workspace layer that owns `session`, snapshotting what that layer held (`{presetId, session}`, §20.5). |
| `/prompt-setting/presets/unapply` | `POST` | Put that workspace layer back to the snapshot `apply` took, and drop the record (`{session}`, §20.6). |
| `/prompt-setting/assembly-status` | `GET` | The in-session assembly-status notice for one session (`?session=`): the last key node with its assembly-layer and delivery-layer verdicts, plus the switch's state (g-062, §21). The same answer carries the **incremental feed** (`?since=<seq>`, §21.6) the shell-overlay toaster reads. Always `200`; an unknown session answers `record: null`. |
| `/prompt-setting/assembly-status` | `PUT` | Record the notice switch: `{"enabled": bool}` (g-062, §21.2). |

- An unknown path under the prefix is `404` with
  `{ "code": "not-found", "message": "no route for <path>" }` (no `ok` key —
  this is the stage 1A shape, preserved on purpose).
- A known path with an unsupported method is `405` with an `allow` header
  listing the supported methods and an **empty** body. `/prompt-setting/ping`
  answers `allow: GET`; `/prompt-setting/overrides` answers
  `allow: GET, PUT, DELETE`; `history`, `diff` and `export` answer `allow: GET`;
  `import` and `rollback` answer `allow: POST`; `interpolate`, `update-check`,
  `download-region` and `assembly-status` answer `allow: GET, PUT`; `update-apply` answers
  `allow: GET, POST` and `update-apply/cancel` answers `allow: POST`; `presets`
  answers `allow: GET, PUT, DELETE`, `presets/tags` answers `allow: PUT, DELETE`,
  and `presets/apply` and `presets/unapply` answer `allow: POST`.
- The fence runs **before** the method check and before any route logic.

## 2. `GET /prompt-setting/snapshot`

Query: `session` (optional). `session` selects **both** the workspace layer and
the **scope** the assembly is probed under (§2.4). Without it the workspace layer
is inactive and the verdict describes the global assembly.

```json
{
  "ok": true,
  "mounted": true,
  "generatedAt": "2024-01-01T00:00:00.000Z",
  "frozen": false,
  "frozenSection": null,
  "frozenReason": null,
  "frozenScope": "global",
  "frozenScopeReason": null,
  "completeSections": [],
  "multipleComplete": false,
  "probeCrossCheck": "survived",
  "base":      { "sections": [ { "name": "harness:identity", "index": 0, "text": "…", "complete": false } ] },
  "effective": { "sections": [ { "name": "harness:identity", "index": 0, "text": "…", "applied": false,
                                 "overridable": true, "reason": null,
                                 "overrideLayer": null, "action": null } ] },
  "contexts": { "sections": [ { "name": "runtime:model", "order": 10, "text": "deepseek-flash", "required": false } ] },
  "committed": {
    "available": true,
    "reason": null,
    "sections": [ { "name": "harness:identity", "order": -1000, "text": "…", "state": "active" } ],
    "complete": false,
    "needsRebuild": false,
    "messages": [ { "seq": 7, "turn": 1, "step": 1, "surfaceOp": "append", "reset": false, "complete": false,
                    "sections": [ { "name": "harness:identity", "state": "active", "order": -1000,
                                    "contentIndex": 0, "noticeIndex": [], "text": "…", "notices": [] } ],
                    "text": "…" } ]
  },
  "rendered": "…",
  "layers": {
    "user":      { "enabled": true,  "path": "/home/u/.dsh/prompt-setting/overrides.json", "reason": null },
    "workspace": { "enabled": false, "path": null, "reason": "no ?session= was supplied, so the workspace layer is inactive for this view" },
    "interpolate": { "effective": false, "user": null, "workspace": null }
  },
  "experiments": { "E1": "…", "E2": "…", "E3": "…", "E4": "…", "E5": "…" }
}
```

### 2.1 `base.sections[]`

The sections **as registered, before the waterfall** — the input the override
engine saw, not the output.

| Field | Type | Meaning |
| --- | --- | --- |
| `name` | string | The registered section name. |
| `index` | integer | Position in this array. **This is the order.** The assembly carries no `order` field and `getSectionOrder()` accepts only a closed enum of repository names, so no numeric order is ever invented. |
| `text` | string | The registered text, before interpolation. |
| `complete` | `true` \| `false` \| `"unknown"` | `true` only when the frozen probe proved this section is the active `complete: true` section; `false` only when the same probe proved no complete section is active; `"unknown"` otherwise. |

### 2.2 `effective.sections[]`

One entry per rendered section, in render order, followed by every registered
section or override that produced **no** rendered section.

| Field | Type | Meaning |
| --- | --- | --- |
| `name` | string | Section name. |
| `index` | integer \| null | Position in the rendered array. `null` means the section is not in the rendered prompt at all. |
| `text` | string | The text in the result. For an `index: null` entry it is the suppressed original text where one exists (a successful `hide`), otherwise `""`. |
| `origin` | `"registered"` \| `"appended"` \| `"downstream-added"` \| `"unmatched-override"` | Where the entry came from — see below. |
| `applied` | boolean | Whether the override for this name achieved what it asked for. `false` for a section with no override. |
| `overridable` | boolean | Whether this plugin can change the section at all. `false` for every section of a frozen scope, and `false` where a change was observed to be reverted. When nothing is frozen, a section with no override is `true`. |
| `reason` | string \| null | Human-readable explanation whenever `applied` is `false` or `overridable` is `false`; `null` when there is nothing to explain. |
| `overrideLayer` | `"user"` \| `"workspace"` \| null | Which layer supplied the override, `null` when none did. |
| `action` | `"replace"` \| `"hide"` \| `"append"` \| null | The requested action, `null` when no override targets this name. |

**`origin` — why `base` and `effective` can differ by name.** `base` is the
pre-waterfall registered sections; `effective` is the final result. Another
plugin may add or remove sections in its own `system-prompt/assemble` listener
(a live profile had a plugin append a companion section), so the two name sets
legitimately differ. `origin` is how the browser tells those apart instead of
reading them as an override or a fault:

| Value | Meaning | UI treatment |
| --- | --- | --- |
| `registered` | The name was in `base`. | A normal, editable row. |
| `appended` | This plugin's own `append` override introduced it. | An override row (`action: "append"`). |
| `downstream-added` | Neither of the above: it entered the result after the waterfall, contributed by another listener. | **"Added by another plugin"** — not an override, not an anomaly. It is still overridable: this plugin applies its overrides on top of the downstream result, so a `replace`/`hide` targeting it works. |
| `unmatched-override` | An override whose target exists neither in `base` nor in the result. | An override that had nothing to act on; `reason` says so. |

### 2.2a `committed` — the second view (Revision 58, DSH 0.2.3+)

`effective` is what the **next** assembly would render. It is not what the
session's log says the model was given. Since 0.2.3 a `system/message` is a
per-source delta (`source.sections[]` with `contentIndex` / `noticeIndex`), an
unchanged step commits **no** message at all, and a compaction rebuilds the head.
`committed` folds the session's system messages with the same admission
semantics as the Host's `systemSections` projection, and it also folds a
`compaction/summary` event into `needsRebuild` (the projection does the same; the
next attempt rebuilds the head). The one stated difference is display order:
`sections[]` is sorted by `order` for a stable panel, while the projection keeps
insertion order.

The snapshot build reads `session.surface.systemNodes`, which only exposes
`system/message` nodes. A compaction event is therefore **not** wired into the
snapshot's `needsRebuild`: it stays `false` there unless the session log can
expose that event through this source. The assembly watch's own fold does consume
`compaction/summary` and reports `record.committed.needsRebuild`.

Event reads are capability-detected: the snapshot prefers `session.readonlyView()`
(the read-only data view's `eventAt`, not deprecated) and falls back to
`Session.eventAt()` on 0.2.3 alpha builds that predate the data view; when neither
exists the fold sees an empty set instead of guessing. DSH 0.2.3-alpha.3 marks the
synchronous `Session.eventAt` / `snapshotEvents` / `ownEvents` readers deprecated
(g-103).

A section record is admitted with the Host's own `text.trim()`. When that trimmed
text is empty the Host still writes a non-retired record whose content block is
`''` and whose name is kept; the fold reports it as `state: "revoked"` — a third
state beside `active` / `retired` — instead of an active body with no text, so
「清空=撤销」stays readable and is never confused with `retired`「注册销毁」
(g-108). The blank test is exactly the Host's `String.prototype.trim()`: `""`,
spaces, tabs, CR/LF, mixed whitespace and full-width spaces (`\u3000`) are all
emptiness, while any visible character keeps the section `active`. `text` stays
`""` for a revoked entry, so the delivery comparison (`committedTextOf`) still
sees an empty committed text and no verdict changes. `retired` is untouched: it
removes the name from `sections[]` entirely.

- `sections[]` — `{name, order, text, state}`, sorted by `order` for display;
  `state` is `"active"` or `"revoked"`. A `retired` record removes the name
  from `sections[]` entirely.
  `source.reset` clears the set first; an empty non-reset delta leaves the state
  unchanged; a message without `source.sections` (legacy whole prompt) drops the
  set and sets `needsRebuild: true`;
- `complete` — the last message's `source.complete`;
- `messages[]` — one entry per system message, newest last: `seq`, `turn`, `step`,
  `surfaceOp` (`append` \| `replace` \| `null`), `reset`, `complete`, its
  `sections[]` records (with `state` `"active"` \| `"revoked"` \| `"retired"`,
  `contentIndex`, `noticeIndex`, the instruction text and the notice texts) and
  the concatenated `text`;
- `available` / `reason` / `code` — `false` when the profile exposes no
  `sessions` service or the session is not in the store; the view never guesses.
  `code` is the machine-readable half of `reason` and is **appended after
  `messages`** so every pre-existing field keeps its position: `no-session` (no
  `?session=`), `no-service` (the profile exposes no `sessions` service),
  `not-in-store` (**transient**: the session exists in the log but its
  asynchronous resume has not completed — `sessions.get()` only sees live
  Sessions), or `fold-failed` (an unexpected fold error). Only `not-in-store`
  is retryable.

### 2.2b `contexts` — a separate presentation part (Revision 58)

0.2.3's `PromptPresentation` also carries `contexts` (durable user-role runtime
snapshots produced by `systemPrompt.context()`). They are **not** system
sections and are never counted as such: the snapshot reports them in their own
`contexts.sections[]` (`{name, order, text, required}`) column, straight from the
effective probe.

### 2.3 `rendered`, `renderedResolved`, `unresolvedVariables`, `unresolvedThrowing`, `unresolvedLiteral`

`rendered` is `effective`'s text: each section interpolated and dropped when
empty, the rest joined with a blank line.

**Documented difference from the shipped `renderPrompt`**: an unresolved
`{{reference}}` is left literal instead of throwing, because the snapshot is a
read-only view that must never fail on provider text, and this module cannot
import the shipped renderer (it is not resolvable from a linked plugin package).

A reference is **unresolved** when the variable is absent, or present with an
`undefined`/`null` value. That really happens: the shipped renderer documents
that a provider may return `undefined`, and a probe without an agent leaves
agent-scoped providers valueless. Two rules follow, and they are what the UI
must rely on:

- `rendered` **never contains a bare `undefined`** produced from a missing value;
- the reference stays literal as `{{name}}` and its inner text is listed in
  `unresolvedVariables` (sorted, deduplicated), with
  `renderedResolved: unresolvedVariables.length === 0`.

`unresolvedVariables` also carries malformed-but-complete groups such as
`{{Upper}}`, since the shipped renderer treats those as errors too. A lone `{{`
with no closing group is prose, exactly as the shipped renderer treats it, and
is not listed.

**The consequence of an unresolved reference depends on the section that carried
it, and the two fields keep them apart** (Revision 10). "Left literal" describes
what the *preview* does; what the *real* assembly does is decided by the
section's `interpolate`:

| Field | Reference sits in a section with | What the real assembly does | What the preview is worth |
| --- | --- | --- | --- |
| `unresolvedVariables`, `unresolvedThrowing` | `interpolate` not `false` | **Throws on every turn** — that session's prompt cannot be assembled | Not the real prompt; that session has no prompt |
| `unresolvedLiteral` | `interpolate: false` | Hands the text through untouched — the braces **are** what the model reads | The real prompt, exactly as shown |

- `unresolvedThrowing` carries the same sorted, deduplicated list as
  `unresolvedVariables`; the second name exists so a reader (and the UI) never
  has to infer the grading from the older field. Both are unchanged in meaning
  from Revision 3: they name the references that make the real render fail.
- `unresolvedLiteral` is sorted and deduplicated in the same way, and is
  **disjoint** from them — a reference belongs to exactly one section, so it
  appears in exactly one list. A resolvable reference in a non-interpolated
  section appears in **neither**: its value exists, it is simply never
  substituted, which is why the literal braces are not a fault.
- `renderedResolved` keeps its original definition
  (`unresolvedVariables.length === 0`), so an assembly whose only unresolved
  references are literal still reports `renderedResolved: true` together with a
  non-empty `unresolvedLiteral`: nothing there can fail the assembly, and the
  preview really is the prompt. The UI **must not** present that case as a
  warning — it is a statement of fact, not a defect.

**This section is read-only, and none of it changes what the model receives.**
`rendered` and both graded lists are computed for the browser from the probe
assembly. Nothing is written back into the assembly, and the prompt a real turn
receives is still produced by the shipped `renderPrompt` alone. The grading
exists so the UI can say what that renderer *will do* with the text it is showing
— including that it will throw.

**Revision 11 amended one clause of the paragraph above; Revision 15 removed the
amendment again.** For three revisions the one section this plugin owns had its
`interpolate` flipped at runtime when the user turned the switch on. Under
Revision 15 (design A, §16.9) that never happens: `prompt-setting:custom-prompt`
is registered `interpolate: false` and stays that way at every assembly, so the
paragraph above holds **verbatim and unconditionally** — no user section's
`interpolate` is ever turned on, by this plugin or by anything else it does. What
the switch turns on is the plugin's own expansion of that section's text, which
is a change to the **text**, not to the section's interpolation flag.

**A session-scope probe resolves agent-scoped variables; the global one cannot.**
Measured: a provider that returns a value only when `context.agent` is present
resolves under `?session=<active>` (the probe passes `{agent, scope: agent}`) and
returns `undefined` without a session. So:

- `frozenScope: "session"` ⇒ `renderedResolved` should be `true` for ordinary
  compositions;
- `frozenScope: "global"` ⇒ agent-scoped values are absent, `renderedResolved`
  may be `false`, and the UI should label the full-text view as partial rather
  than show placeholders as if they were the real prompt. Every shipped section
  interpolates, so those absent values are graded into `unresolvedThrowing`: the
  warning is then the literal truth rather than a hedge — a real turn composed
  the same way would throw.

### 2.3a `layers.interpolate` (Revision 11)

```json
"interpolate": { "effective": false, "user": null, "workspace": null }
```

- `user` / `workspace` are the value each layer **states**: `true`, `false`, or
  `null` for "states nothing". `null` is not `false` — it is what makes "the
  workspace layer inherits the user layer" observable to the browser (§16.1);
- `effective` is what this request's assembly will actually do, resolved the way
  the merge resolves it: workspace-stated, else user-stated, else OFF;
- the field sits **under `layers`** rather than at the top level on purpose: a
  Revision 10 client asserts the snapshot body's exact top-level key set, and
  Revision 11 may not break it. It is additive inside a container whose keys were
  never enumerated.

### 2.3b `layers.interpolationHold` — **removed in Revision 15**

Revisions 13 and 14 exposed a per-scope hold here:

```json
"interpolationHold": { "at": "2026-10-02T00:00:00.000Z", "reason": "the reserved section references `{{nope}}`, …" }
```

It recorded why an assembly had rendered the reserved section literally instead of
interpolating it. Revision 15 deleted the mechanism it described, and the key with
it: the section is never interpolated, so no turn is ever "held back", and the
reason a reference did not substitute is the plain one g-025 already grades —
`unresolvedLiteral`. `test/route.test.mjs` and `test/integration.test.mjs` assert
that `layers` carries **no** `interpolationHold` key at all, in both switch states
and after a hand-armed file. The three-key shape of the sibling `interpolate`
object (§2.3a) is unchanged.

The key used to be a sibling of `interpolate` rather than a field inside it, because that
object's three-key shape is frozen by the Revision 12 assertions.

### 2.4 `frozen` and `frozenScope`

`frozen: true` means the assembled scope no longer reflects the registered
sections. The UI **must** disable editing on such a scope and say why; a
silently failing edit is the failure mode this field exists to prevent.

**`complete` is a per-scope fact, so the verdict must name its scope.**
`Scoped` registrations are inherited through the scope's parent chain, so a
`complete: true` section registered by a preset's standing scope freezes every
session composed under it while the unscoped assembly stays unfrozen. Probing
globally would therefore report `frozen: false` and `overridable: true` for a
scope where no edit can take effect — the exact silent failure this field
exists to prevent.

| `frozenScope` | The probed scope | When |
| --- | --- | --- |
| `"session"` | `assemble({agent, scope: agent})` — the **same context object shape** a real turn uses, with the session's live `Agent` as the scope key | `?session=` was supplied and `ctx.agents.get(sessionId)` returned an active Agent |
| `"global"` | `assemble({scope: PROBE_SCOPE})`, this plugin's private object with no scoped registrations, which resolves exactly the global sections | `?session=` was absent, **or** it named a session with no active Agent |

`frozenScopeReason` is `null` for the two intended cases and a sentence
otherwise. A session that names no active Agent is **never** silently reported
as global: `frozenScope` is `"global"` and `frozenScopeReason` says the verdict
describes the unscoped assembly because the session's scope could not be probed
(a complete section registered there would not be visible). The UI should treat
that as "unknown for this session", not as "not frozen".

The verdict never claims more than it observed. Since Revision 58 (DSH 0.2.3+)
it is decided from the service's own `complete` field, with the probe as a
cross-check:

1. The snapshot runs a **frozen probe**: an `assemble()` **under the target
   scope** with the single synthetic append `__dsh-prompt-setting-probe__`.
2. **`completeSections`** is every effective section whose `complete === true`
   (the probe result's own field; no inference from array length):
   - **one** ⇒ `frozen: true`, `frozenSection` names it: the scope collapsed
     onto its single complete section, using its **original registered text**;
   - **two or more** ⇒ the independent **multiple-complete error state**:
     `frozen: true`, `multipleComplete: true`, `frozenSection: null`, and
     `frozenReason` names every one. The service refuses multiple *registered*
     complete sections before the waterfall, but a listener may add another; that
     is an error state, not an ordinary freeze;
   - **none** ⇒ the probe's survival is the cross-check: it survived ⇒
     `frozen: false` (another plugin adding/removing sections is normal and is
     **not** a freeze); it was removed ⇒ `frozen: true` with the wording "this
     plugin's appended probe section was removed after the waterfall", and the
     verdict does **not** claim a `complete` section did it.
3. `probeCrossCheck` states what the probe observed (`survived` / `removed` /
   `not-probed`) so the two signals are visibly reconciled rather than blended.
4. The only other input is the degenerate case where a registered section
   already owns the probe name, so no marker is available; there the two
   observations are compared directly.

`frozenSection` names the single section the scope collapsed to when that is
what happened (the complete one), otherwise `null`. `frozenReason` is always a
sentence naming what was observed.

`complete: true` semantics measured in E3: with such a section registered, the
Host replaces the entire scope's `sections` with that one section **after** the
waterfall, using its **original registered text**. The listener loses for every
section, not just the complete one, and rewriting that section's text is
reverted too.

**The probe plumbing is per invocation (g-112 F1).** `probe()` allocates one
slot in `state.probeSlots` (a WeakMap keyed by the exact `AssembleContext`
object it hands to `assemble()`) holding `{resolved, observed, registered,
downstream}`. The waterfall handler reads only that context's slot and records
the probe's own pre-waterfall `registered` plus the post-`next()` `downstream`;
`resolvedFor()` reads only that slot's `resolved`; the slot is deleted in
`finally` after the assembly resolves **or rejects**. Two concurrent snapshot
requests (including different `dir`s) therefore cannot overwrite or consume
each other's config or observation and each keeps its own `frozen` /
`probeCrossCheck` verdict. A real turn for the same Agent carries a different
context object, so it cannot receive the synthetic probe section or overwrite
a probe's observation.

### 2.5 `mounted`

`true` only when this plugin's own waterfall listener actually observed both
probes. Because the listener and the routes are registered by the same plugin,
a reachable `/prompt-setting/snapshot` normally implies `mounted: true`; the
flag makes the fact observable rather than assumed. When the plugin is disabled
or unloaded, its routes are unregistered with it, so the UI observes an
unreachable endpoint rather than `mounted: false` (E5).

### 2.6 Cost and probe correlation

The snapshot runs **two** `assemble()` calls, both under the target scope:

1. the **frozen probe** (config = the single synthetic append) — the sole input
   to the `frozen` verdict;
2. the **override probe** (config = this session's merged layers) — the input to
   `base`/`effective`/`rendered`.

Both results are discarded apart from their section lists. This is an on-demand
settings route, not a per-turn path.

Each probe's config is handed to the waterfall listener only for the exact
`AssembleContext` object this plugin passed to `assemble()`, matched by
**object identity**. Matching on a scope value instead would not be safe:
a real turn for the same session passes a different context object that carries
the *same* `Agent` as its scope, so a scope-keyed match would let that turn
consume the probe's synthetic append and receive
`__dsh-prompt-setting-probe__` in its own prompt. Identity matching makes that
impossible — no other caller can hold this plugin's context object — and the
consumption still happens synchronously, before the listener's first `await`.

## 3. `GET /prompt-setting/overrides`

Query: `session` (optional, selects the workspace layer).

```json
{
  "ok": true,
  "user":      { "layer": "user", "enabled": true, "path": "…", "reason": null,
                 "overrides": [ { "name": "project:alpha", "action": "replace", "text": "…" } ] },
  "workspace": { "layer": "workspace", "enabled": false, "path": null, "reason": "…", "overrides": [] },
  "merged":    { "overrides": [ { "name": "project:alpha", "action": "replace", "text": "…", "layer": "workspace" } ] }
}
```

`merged` is exactly the list the assembly handler applies for this session, and
it is the list that **deduplicates** a same-named section across layers
(workspace wins, §3 semantics of `mergeLayers`). `user` / `workspace` are the
per-layer views of the two files: a surface that describes **one layer's own**
stored value reads that layer's view, never `merged` (§13.1, g-054).
`enabled: false` always carries a `reason`; the layer still reports its `path`
when one could be resolved.

Because `merged` *is* the assembly's list, the reserved-section rule of
Revision 35 shows up here **as a consequence, not as a field change**: a blank
`replace` of `prompt-setting:custom-prompt` in one layer is "that layer states
nothing" for that section, so it is not in `merged` at all and the other layer's
non-empty entry is. Every other section keeps the plain dedup above.

Revision 36 shows up the same way, and this is the shape the field exists for:
when the upper layer's reserved entry is an `append` (「叠加」), `merged` holds
**one** entry whose `action` is `replace` and whose `text` is the lower layer's
text, one blank line, the upper layer's text — `layer: "workspace"`, at the
position the dedup above would have given it. The per-layer views are untouched
by the mode: `user.overrides` / `workspace.overrides` report each file's own
stored word, `append` included (§13.1, g-054).

## 4. `PUT` and `DELETE /prompt-setting/overrides`

### 4.1 `PUT` (Revision 7: the reserved section only; Revision 36: two modes, `replace` and `append`)

Body:

```json
{ "layer": "user" | "workspace", "session": "<id>", "section": { "name": "prompt-setting:custom-prompt", "action": "replace" | "append", "text": "…" } }
```

**The write face is one name wide.** `section.name` must be exactly
`prompt-setting:custom-prompt` (§15.1) and `section.action` must be one of that
name's two writable actions: `replace` (覆盖) or, since Revision 36, `append`
(叠加 — the other layer's text first, this layer's after it, Revision 36). The
policy is evaluated in this order, before the target layer is resolved and before
the current config is read — i.e. before any byte could be written:

1. `layer` must be `user` \| `workspace`, else `400 unknown-layer`;
2. a `name` that is a non-empty string other than the reserved one is
   **`403 write-locked`**. This is a wall, not a field error: the name is legal,
   this route simply may not write it any more. The message names both the
   refused name and the one writable name;
3. the reserved name accepts **exactly** `action: "replace"` or
   `action: "append"`. Anything else — including an absent or unknown action, and
   `hide`, which keeps working in assembly (§15.5) but has no control here — is
   **`400 unsupported-action`**. The action is therefore never validated by the
   field validator on this route, which is what makes the narrowing two codes
   instead of a soup of field errors;
4. an `order` field on the reserved name is **`400 unexpected-order`**. `order`
   is what `append` means for every other section — a target index (§5.1) — but
   the reserved `append` stacks after the other layer, which has no index. The
   field is refused rather than stored and ignored;
5. only then are the text fields validated (`400 missing-text`,
   `413 text-too-large`) and the layer resolved (`400 workspace-unresolved`,
   `409 layer-not-writable`).

A request with no usable `name` at all (absent, empty, not a string) is **not** a
policy question: it is a malformed override, so the policy does not fire and the
field validator still answers `400 missing-name` / `400 invalid-override`.

Other rules, unchanged from Revision 6:

- `session` may be given in the body or as `?session=`; the body wins.
- Upsert keyed by `name`, so saving the reserved section twice replaces rather
  than duplicates, and a frozen entry in the same layer is never touched. The
  mode is part of that one entry: switching modes is an ordinary upsert of it.
- **The write touches one layer and one entry, whatever the mode.** The other
  layer's file is not read for a decision and never written, so a save, a mode
  switch, a `DELETE` or an import can only change the layer it names
  (`test/route.test.mjs` hashes both files around each path).

Response `200` (byte-identical in shape to Revision 6; `action` echoes what was
stored, so it may be `append`):

```json
{ "ok": true, "saved": { "name": "prompt-setting:custom-prompt", "action": "replace", "text": "…", "layer": "user" }, "effectiveFrom": "next-turn" }
```

### 4.2 Target paths — the client never supplies one

| Layer | Path | Resolved from |
| --- | --- | --- |
| `user` | `$DSH_HOME/prompt-setting/overrides.json` | `process.env.DSH_HOME`, else `~/.dsh`. |
| `workspace` | `<workspaceRoot>/.dsh-prompt-setting/overrides.json` | `ctx.workspaceRegistry.list()` filtered by `sessionIds.includes(sessionId)`. |

`process.cwd()` is never used. A client-supplied path is not a parameter of any
route, so an attacker cannot redirect a write.

### 4.3 `DELETE` (Revision 7: the reserved name only)

Query: `layer` (required), `name` (required), `session` (required for the
`workspace` layer).

The order of the checks is part of the contract:

1. `layer` must be `user` \| `workspace`, else `400 unknown-layer`;
2. request shape: `400 missing-name` when `?name=` is absent or empty, and
   `400 name-too-long` when it is over 200 characters — a name this route could
   not act on under any policy;
3. **`403 write-locked`** when the name is not the reserved one. This verdict is
   reached **before** the presence lookup, so "this name is frozen" is never
   reported as `404 override-not-found` — those are different facts, and only one
   of them is true;
4. `404 override-not-found` when the reserved override is not in that layer.

Response `200` (unchanged): `{ "ok": true, "removed": true, "layer": "…", "name": "prompt-setting:custom-prompt", "effectiveFrom": "next-turn" }`.

### 4.4 Errors

Every rejection is `{ "ok": false, "code": "…", "message": "…" }` with a
human-readable `message`.

| Status | `code` | Cause |
| --- | --- | --- |
| `400` | `invalid-json` | The `PUT` body is not valid JSON. |
| `400` | `invalid-override` | `section` is missing or not an object. |
| `400` | `missing-name` | `name` missing/empty (PUT `section`, or DELETE `?name=`). |
| `400` | `name-too-long` | `name` longer than 200 characters. |
| `400` | `invalid-name` | `name` contains control characters. |
| `400` | `unknown-action` | `action` is not `replace` \| `hide` \| `append`. |
| `400` | `missing-text` | `replace`/`append` without a string `text`. |
| `400` | `unexpected-text` | `hide` carrying `text`. |
| `400` | `invalid-order` | `order` is not a non-negative integer. |
| `400` | `unexpected-order` | `order` on a `replace`/`hide`. |
| `400` | `unknown-layer` | `layer` is not `user` \| `workspace` (also for a missing `layer`). |
| `400` | `workspace-unresolved` | `layer=workspace` with no session, or a session no workspace owns. |
| `403` | `write-locked` | **Revision 7.** `PUT`/single-name `DELETE` named a section other than the reserved one, or an import document carried one. Nothing was written (§15.5, §15.7). |
| `400` | `unsupported-action` | **Revision 7.** The reserved name was written with an action other than `replace` — including an absent or unknown one (§4.1). |
| `400` | `conflicting-query` | **Revision 7.** `?reset=true` and `?legacy=true` were both supplied (§12.2). |
| `404` | `override-not-found` | `DELETE` for the reserved name that layer does not hold. |
| `405` | — (empty body + `allow`) | Unsupported method on a known path. |
| `409` | `layer-not-writable` | The target file exists but is not a valid config; it is never overwritten. |
| `413` | `text-too-large` | `text` over 200 KiB (204800 UTF-8 **bytes**). |
| `413` | `body-too-large` | The whole request body over 256 KiB. |
| `503` | `assemble-failed` | `systemPrompt.assemble()` threw while building the snapshot. |
| `503` | `trust-fence-unavailable` | No `connection` service to run the fence. |
| `400` | `invalid-export` | The import body is not a JSON object. |
| `400` | `unknown-export-schema` | `schema` is not `dsh-prompt-setting/export`. |
| `400` | `missing-export-version` | The document has no integer `version`. |
| `400` | `unsupported-export-version` | `version` is not a version this build accepts — **Revision 53** writes `2` and reads `2` and `1` (§10, §11.1). |
| `400` | `missing-export-layers` | `layers` is absent, not an object, or carries no known layer. |
| `400` | `missing-export-layer` | `?layer=` names a layer the document does not carry. |
| `400` | `invalid-export-layer` | A layer is not an object, or `overrides` is not an array. |
| `400` | `unknown-import-mode` | `mode` is not `merge` or `replace`. |
| `400` | `missing-diff-selector` | `diff` was called with neither `?from=` nor `?to=`. |
| `400` | `invalid-diff-selector` | A selector is neither `current` nor a history id. |
| `404` | `history-not-found` | `diff` named a history id that layer's log does not hold. |
| `500` | `import-verify-failed` | A staged temp file failed its own read-back validation; nothing was replaced. |
| `500` | `import-staging-failed` | A staged temp file could not be written; nothing was replaced. |
| `500` | `import-commit-failed` | A rename failed during the commit; the message says how many **file(s)** were already replaced (Revision 53: the batch covers layer configs, workspace configs, the library and the preferences). |
| `400` | `unknown-export-layer` | **Revision 53.** A `layers` key other than `user`/`workspace` (§11.1). |
| `400` | `unexpected-export-field` | **Revision 53.** A version 1 document carries `workspaces`/`presets`/`preferences`. A field that is `null` counts as **not carried**, so `{"version":1,"presets":null}` is a version 1 document like any other. |
| `400` | `invalid-export-workspaces` / `invalid-export-workspace` | **Revision 53.** `workspaces` is not an array, or an entry is not `{root, enabled?, reason?, overrides?}`. |
| `400` | `duplicate-workspace-root` | **Revision 53.** Two entries name the same workspace root. |
| `400` | `invalid-workspace-root` | **Revision 53.** A root — `workspaces[].root` **or** `presets.applied[].workspaceRoot` (R1) — is not an absolute path, or carries a `..` segment / a control character, or is a volume root (a POSIX `/` or a bare drive such as `C:\`; a UNC share root is treated as an ordinary directory, §11.7). |
| `400` | `unknown-workspace-root` | **Revision 53; narrowed in Revision 54.** A legal absolute path that this profile's registry does not list. *(Revision 53 answered this on the import face; **Revision 54 (g-074 att-002) removed it from the import** — such an entry is now skipped and declared in `skipped`, §11.7 — so the code survives where a writer may not skip: since R1 an `applied` record the delete-preset route is about to restore into.)* |
| `400` | `conflicting-import-target` | **Revision 53.** Two parts of the document carry different override lists for the same file. |
| `409` | `presets-not-writable` / `preferences-not-writable` | **Revision 53.** The existing library / preference file is unusable; it is never overwritten. |
| `400` | `invalid-presets`, `unsupported-presets-version`, `invalid-preset-id`, `duplicate-preset-id`, `invalid-applied` | **Revision 53.** The library document is malformed; the codes are §20's own. |
| `400` | `invalid-preferences`, `unknown-preference`, `invalid-preference` | **Revision 53.** The preference document is not an object, carries an unknown key, or breaks a known key's type or value domain. |

**Revision 53 note on `write-locked`.** The row it has above is unchanged for
`PUT` and the single-name `DELETE`; an **import** no longer answers it.
`write-locked` was Revision 7's import write lock, and Revision 53 removed that
lock on the owner's requirement that a backup be restorable (§11.1, §15.7).

An import **reuses** the stage 1B field-validation codes verbatim for a bad
entry inside the document (`invalid-override`, `missing-name`, `name-too-long`,
`invalid-name`, `unknown-action`, `missing-text`, `unexpected-text`,
`invalid-order`, `unexpected-order`, `duplicate-name`, `text-too-large`), with
the exact location in `message` (`layers.user.overrides[1]: …`). `unknown-layer`,
`workspace-unresolved` and `layer-not-writable` keep their meaning for every
stage 2 route as well. `body-too-large` keeps its `413` status; its message
names the cap that applied (256 KiB for `PUT`, 4 MiB for `import`).

Since Revision 7 the order between the document's own validation and the write
lock is fixed: the document is schema- and field-validated **first**, so a
malformed entry answers its field code, and only a *well-formed* entry with a
frozen name reaches `403 write-locked` (§11.1). On `PUT` the order is the
opposite by design — the name is the subject of that request, so the wall comes
before every field rule except `layer` and the absence of a name (§4.1).

**Revision 53 (g-074): the paragraph above is now a history note.** The document
is still schema- and field-validated first — the codes listed above, plus the
layer-name whitelist, the workspace roots and the two installation documents —
but there is no longer a name-based wall for a well-formed entry to reach. On
`PUT` the order is unchanged.

Two writes deliberately refuse rather than guess: an unreadable layer file is
`409` and is left untouched, and a workspace that cannot be resolved is `400`
rather than a fallback path.

## 5. Semantics

### 5.1 `order` is an array index

`PromptAssembly.sections` is already in canonical order and carries no `order`
field; `getSectionOrder(name)` accepts only a closed enum of repository names
and returns `undefined` for a third-party section. The contract therefore
exposes `index` (the array position) everywhere and treats `append`'s `order` as
a target index. **No numeric order is ever fabricated.**

### 5.2 Two layers, workspace wins

`user` and `workspace` are merged before application. A workspace override wins
over a user override for the same `name` and keeps the user entry's position, so
switching layers never reshuffles. A workspace-only override is appended after
the user entries, in file order.

The reserved section is the one exception, and only when the workspace layer asks
for it (Revision 36): a workspace `append` keeps **both** texts and combines them
into the single entry the merge produces, lower layer first — `user` is always the
lower layer and `workspace` the upper one, so the order is a property of the
layers and never of who edited last. Every other name, and a `replace`/`hide` on
this one, keeps the plain rule above.

### 5.3 Zero-diff without overrides

With no override resolving for a scope, the waterfall listener returns the
downstream assembly **by identity** — the same object the Host would have
returned. With overrides, only the `sections` array is replaced; nothing else in
the assembly is touched. The listener always calls `next()`, so it never vetoes
another listener.

Revision 7 adds one always-present empty section to the *registered* list
(§15.2), which does not affect this rule: identity is decided by whether an
override resolved, never by a section count. The stronger claim this revision adds
is about the **rendered prompt**: unconfigured, it is byte-identical to the prompt
of a profile without this plugin, asserted against the shipped renderer in
`test/integration.test.mjs`.

Revision 8 adds a second listener on the same event, and it obeys this rule twice
over: it returns the downstream value **by identity** unless it actually moves the
reserved section, and the move itself replaces only `sections` (§15.10). So "no
override configured" still means the same object comes back, and "nothing to move"
means it comes back even when an override *was* applied.

### 5.4 Effect boundary

`effectiveFrom: "next-turn"` is literal: config is held in memory and read by
the listener, so a save affects the **next** assembly (next turn / next
session). A turn already assembling is unaffected.

### 5.5 Refresh semantics and no IO on the assembly path

Layers are read when the plugin mounts and then re-read — **both of them**, as
peers — by `refreshLayers()`, the first statement of every handled route request
and therefore before anything in that request can fail (Revision 5):

- an external edit (a hand edit, a config-sync tool, another process) is visible
  to the very next request, with no remount and no file watcher;
- a request that fails refreshed first too, so a failed write or a rejected
  import leaves the cache no further behind the files than that single request.
  Every write path reaches the cache only after its own file write returned, so
  a failure cannot reach it at all;
- the waterfall listener performs **no IO whatsoever**: it reads the in-memory
  cache these refreshes maintain and nothing else. A change on disk is never
  observed *during* an assembly — it is observed by the next request, and a real
  turn picks it up from there.

A workspace created after mount is picked up by the next handled request; until
that request its layer contributes nothing (it is not silently guessed). The same
now holds for a workspace or user file edited outside this plugin.

Requests that never reach a handler — a fence rejection, an unknown path, a wrong
method — perform no IO and answer exactly as they did before.

### 5.6 Failure isolation

A layer that cannot be read or validated is reported as `enabled: false` with a
`reason` and contributes nothing. An error inside the override application fails
**open** (the assembly is returned unchanged) so a broken override can never
break a user's turn.

An absent file is not a failure. A file that has never existed is an empty,
`enabled: true` layer (and this is what a fresh install reports). The one absence
reported as a failure is a **user-layer file this mount read and that has since
been removed**: `enabled: false` with a `missing-file: …` reason, so "the file is
gone" can never be read as "this layer holds no overrides" (§5.5). Either way the
layer contributes nothing, so an override can never stay alive on a file that is
no longer there.

### 5.7 Per-turn workspace selection

Real turns dispatch `assemble()` with `AssembleContext = { agent, scope: agent }`
(`dsh-agent`'s `assembleContextFor`), and `Agent.id` is the session id. The
listener reads `context.agent.id` (falling back to `context.scope.id`) to choose
the cached workspace layer — still zero IO.

### 5.8 Scope of the snapshot

The snapshot describes the assembly **under the requested scope**: the session's
own `Agent` scope when `?session=` names a live agent, otherwise the global view
via this plugin's private probe scope. `base`/`effective` therefore contain the
scoped sections a real turn for that session would see, and `frozenScope` always
says which of the two the verdict is about (§2.4).

Two consequences worth stating:

- the same mount can legitimately report `frozen: true` for one session and
  `frozen: false` for the global view — that is the point, not an inconsistency;
- a session that supplies no workspace row still gets a scope-correct verdict;
  the two selectors are independent.

The override handler itself is scope-correct for every scope it sees, including
any scope this plugin never probes.

## 6. E1–E5: measured conclusions

Every line is an observation from `test/integration.test.mjs`, which runs the
real `@deepseek-ai/dsh-system-prompt` and `@deepseek-ai/cordis` packages in a
real Cordis context. The snapshot republishes the same text in `experiments`.

- **E1** — `assemble()` with no argument is legal and returns the registered
  global sections already in canonical order (`harness:identity`,
  `deployment:persona-prefix`, custom sections by their `order`,
  `deployment:persona-suffix`). Each section is `{name, text}` only: no `order`
  and no `complete`. Their position **is** the order.
- **E2** — `system-prompt/assemble` is an outermost-first waterfall. Listeners
  run in registration order (`outer:in → inner:in → inner:out → outer:out`),
  `next()` resolves the downstream value, a listener that never calls `next()`
  vetoes every later listener and its return value becomes authoritative, and a
  listener may `await next()` to transform the downstream result. Registration
  order is not the whole story: a listener with `{prepend: true}` is **unshifted**
  to the front (the platform itself registers this way), so it is outer to every
  listener that was already registered — and, symmetrically, a listener registered
  **after** it with the same option becomes outer to it. `prepend` is therefore a
  relative ordering, not a promise of being the outermost listener in the
  waterfall. Revision 8's keeper is such a listener; it is outer to every listener
  registered before this plugin, which is what lets it run after their
  post-`next()` steps (§15.10). Revision 15's expansion does not depend on this
  position at all (§16.9.4).
- **E3** — a registered `complete: true` section overrides the whole scope: even
  with the section list rewritten inside a listener, the final assembly is
  exactly `[that section]` with its **original registered text** (a rewritten
  copy is reverted). The listener loses for every section, not just that one.
  Without a complete section the same edit survives.
- **E4** — a scoped section shadows a global section of the same name within its
  scope while the global view is unchanged, and a listener registered on the
  **root** context does receive scoped dispatches (a listener tagged below the
  dispatch scope would not).
- **E5** — the snapshot reports `mounted: true` only when this plugin's listener
  observed the probes. When the plugin is disabled or unloaded its routes are
  unregistered with it, so the UI observes the absence as an unreachable
  endpoint rather than as `mounted: false`. **This is an inference from the
  plugin lifecycle, not a live observation of a disabled plugin** — the
  integration checkpoint (supervisor-side) is what would confirm the disabled
  case end to end.

## 7. Known limitations (stated, not hidden)

1. **`rendered` interpolates differently from a real turn** for unresolved
   `{{references}}` (§2.3). Deliberate: the snapshot must not throw, and it must
   never show a value that does not exist. `renderedResolved` /
   `unresolvedVariables` are how the UI stays honest about it, and since
   Revision 10 `unresolvedThrowing` / `unresolvedLiteral` say whether the real
   assembly would throw or would read the braces as written.
2. **A session with no active Agent gets a `frozenScope: "global"` verdict, not
   a session one** (§2.4). The response says so in `frozenScopeReason`; the UI
   must present that as unknown-for-this-session rather than as "not frozen".
   Probing a session whose Agent has not been created yet is not possible through
   this API.
3. **A workspace the Host has not published yet contributes nothing.** The
   plugin re-reads `workspaceRegistry.list()` — and every layer file — at the
   start of every handled request (§5.5), so a workspace created after mount
   becomes visible at the next request: never mid-request, and never through a
   watcher. A workspace the registry has not listed yet is invisible until it
   does; the plugin never guesses a path.
4. **A scope whose registered sections change between the two probes** could
   make `base` reflect the first probe while `effective` reflects the second.
   Both probes are `assemble()` calls microseconds apart; the frozen verdict
   itself depends only on the first probe, so this cannot corrupt it.
5. **`complete` is `"unknown"`** when no probe can prove it. It is never
   guessed.
6. **The probed context is not byte-identical to a real turn's**: this plugin
   passes `{agent, scope: agent}` (no `signal`), so a section or variable
   provider that branches on `context.signal` would see a difference. No shipped
   provider reads it.
7. **`unresolvedVariables` cannot distinguish "no such variable" from "the
   provider returned `undefined`"** — the assembly only carries the value. Both
   are reported the same way, and both mean the same thing to a reader: the
   value had no context here.

Stage 2 (Revision 4) adds these:

8. **A history record carries full text**, so one record can hold up to two
   200 KiB bodies. The file is bounded by `retentionLimit` records, not by
   bytes; lowering `historyLimit` is the only way to bound it further.
9. **The history log is per directory and outlives the config it describes.**
   Deleting `overrides.json` by hand does not clear `history.jsonl`, and a layer
   whose config file is invalid (`409 layer-not-writable`) can still have a
   readable log.
10. **An import commits per file, not across layers** (§11.6). The renames are
    atomic individually; a filesystem failure between them can leave one layer
    replaced. Everything before the renames is all-or-nothing.
11. **`sections` in a diff carries no text.** Two versions are compared from
    their `{name, action, hash, bytes}` snapshots, so a name that differs is
    reported — with its actions and digests — but its text is only available for
    the one section the comparison focuses on (§9.3).
12. **`hash` is not text equality across unrelated writes**: it is a SHA-256 of
    the UTF-8 text, so equal hashes mean equal text, but a `hide` has no hash at
    all and therefore compares by action only.
13. **The fallback diff renderer shows at most 400 ops** and says so. The host's
    op list is capped at 4000 entries with `truncated: true`; neither cap loses
    the counts, only the rendered rows.
14. **The client's import file picker uses `File.text()`**. A browser without it
    gets the paste-the-JSON path (and the panel says so) rather than a second
    reading implementation.

Stage 3 (Revision 5) adds one:

15. **The refresh bounds a desync to one request; it does not explain an
    observation already made.** A measured session showed an override in effect
    at one turn and absent at a later one with its file byte-identical, after a
    rejected import. Revision 5 makes a *stale cache* (an override that keeps
    applying to a file that no longer says so) impossible beyond one request,
    and its tests pin that no write path — the rejected import included — can
    leave the cache disagreeing with the files. It does **not** claim to explain
    an override that *stops* applying while its file is intact: the desync that
    can be constructed and pinned here is the opposite direction.

Revision 7 adds these:

16. **A frozen override is writable only by hand — and, since Revision 53, by
    importing a backup that carries it.** No **write** route creates or
    updates one *(Revision 7–52 also said no route **imports** one; Revision 53
    (g-074) withdrew that half — an import may carry a frozen override, §15.7)*;
    `?legacy=true` removes the whole frozen half and `?reset=true`
    removes everything. That is a policy choice with a cost, stated here rather
    than discovered: a user who wants to change one frozen entry must edit the
    layer's file (§15.6, §15.8).
17. **The plugin's own section is visible in `base`/`effective` even when empty**
    (§15.2). The rendered prompt is unaffected, but any consumer that compares
    those arrays to a Revision 6 baseline will see one extra entry.
18. **A `complete: true` scope discards the user's text** (§15.4). Reported as
    `frozen` with a reason and `applied: false` on the reserved entry, but it is
    not prevented: this plugin does not (and cannot) outrank a complete section.
19. **The registered section's effect on a *real* `dsh web` process is not
    verified here** — observing it needs a Host restart. Everything observable
    offline is verified against the real service and the real renderer (§15.9).
20. **`order: 1000000` is not a guarantee against a third party** (§15.1). It
    sorts after every section the DSH repository defines; another plugin may
    still legitimately register a larger finite order and sort after this one.
21. **Resolved in g-015: the client no longer offers the Revision 6 editor.**
    The settings page is the first-level tabs of §13 (six since Revision 38,
    five between Revision 19 and Revision 37),
    and its only write surface is
    「我的 Prompt」, which writes the reserved name with `replace` — so no UI
    path can ask for a write the Host would refuse. What remains a *limitation*
    of the narrowed write face is recorded in §15.8: a frozen override can only
    be removed by the layer-wide `?legacy=true` clear (§12.2), by hand, or —
    since Revision 53 (g-074) — by importing a backup that carries the layer
    without that entry (`mode=replace`, §11.4).
    The tab order, defaults and markers are specified in §13.0; the client
    cannot enforce the freeze, only state it.

Revision 8 adds these — the three residuals of the lastness promise (§15.10),
stated here because none of them can be fixed from inside this plugin:

22. **A `complete: true` scope still discards the whole section list, the keeper's
    move included** (§15.4, §15.10 residual 1). The user's text does not reach the
    prompt in such a scope. The snapshot reports the freeze rather than hiding it,
    but the outcome is not prevented: a complete section outranks every listener.
23. **A listener that registers with `{prepend: true}` *after* this mount can still
    append a section after ours** (§15.10 residual 2). `prepend` is first-come,
    first-served at the front of the list, so a later prepend outranks the keeper;
    whatever such a listener appends really is last. The plugin cannot claim
    otherwise, and does not try to re-order sections it does not own.
24. **The keeper is not verified on a live `dsh web`** (§15.10). It is a Host-half
    change, so observing it needs a Host restart, which Revision 8 did not do —
    exactly the same standing limitation item 19 records for the registration
    itself. What is verified against the real service, the real renderer and a
    `dsh-expression`-shaped listener is in `test/integration.test.mjs`.

## 8. `GET /prompt-setting/history` (Revision 4; scope and paging in Revision 19)

Query: `layer` (**required** — a log lives beside one layer's config file, so
there is no meaningful default), `session` (optional), `workspace` (optional,
Revision 19), `name` (optional filter), `limit` (optional page size), `offset`
(optional page start, Revision 19), `before` (optional **exclusive** ISO upper
bound on `at`).

`session` and `workspace` are both session ids, and the difference between them
is the point of Revision 19:

| Parameter | Meaning |
| --- | --- |
| `session` | **Explicit filter.** Absent or empty ⇒ the layer's **whole** log, which is what the user layer always is. Present ⇒ the log is narrowed to the records that session wrote (and, as before, it locates the workspace root for `layer=workspace`). |
| `workspace` | **Resolution scope only.** A session id that says *which workspace* the reader is looking at: it locates that workspace's `history.jsonl` and **never** narrows the records. This is what 「版本历史」's own workspace selector sends, so choosing a workspace shows that workspace's whole log rather than the slice written by the one session that happened to resolve it. |

Neither parameter is ever a path: a workspace root still comes from the Host's own
session index (§4.2). When both are supplied, `session` resolves and filters while
`workspace` is only consulted if `session` could not resolve a root.

### 8.1 Where the log lives

| Layer | Path |
| --- | --- |
| `user` | `$DSH_HOME/prompt-setting/history.jsonl` |
| `workspace` | `<workspaceRoot>/.dsh-prompt-setting/history.jsonl` |

One JSON object per line, appended. A client-supplied path is still not a
parameter of any route (§4.2).

### 8.2 Response

```json
{
  "ok": true,
  "layer": "user",
  "session": null,
  "scopeSession": null,
  "path": "/home/u/.dsh/prompt-setting/history.jsonl",
  "enabled": true,
  "reason": null,
  "retentionLimit": 100,
  "pageLimit": 50,
  "offset": 0,
  "total": 3,
  "pageCount": 1,
  "hasMore": false,
  "corrupt": 0,
  "unreadable": null,
  "lastError": null,
  "records": [
    {
      "id": "3", "seq": 3, "at": "2024-01-02T10:00:00.000Z",
      "layer": "user", "session": null,
      "action": "replace", "name": "project:alpha", "origin": "ui",
      "before": { "text": "alpha base", "hash": "…", "bytes": 10 },
      "after":  { "text": "alpha overridden", "hash": "…", "bytes": 16 },
      "entries": null,
      "snapshot": [ { "name": "project:alpha", "action": "replace", "hash": "…", "bytes": 16 } ],
      "note": null
    }
  ]
}
```

| Field | Meaning |
| --- | --- |
| `id` | `String(seq)`. **The stable handle** a client passes back as `?from=` / `?to=`. It survives trimming; an array index would not. |
| `seq` | Per-file monotonic counter, assigned at append time. |
| `at` | ISO timestamp of the write. |
| `action` | `replace` \| `hide` \| `append` \| `remove` \| `reset-layer`. |
| `name` | The targeted section; `null` **only** for `reset-layer`, whose subject is the whole layer. |
| `origin` | `ui` (the settings page) \| `import` (`POST /import`). |
| `before` / `after` | `{text, hash, bytes}` or `null`. `hash` is the SHA-256 of the UTF-8 text, `bytes` its UTF-8 length. `null` means "no value": a `hide` has no text, the first write of a name has no `before`, a removal has no `after`. |
| `entries` | Only on a `reset-layer` record: the removed overrides with their **full text** (`{name, action, text?, order?}`), so a reset is reconstructible from the log alone. |
| `snapshot` | The layer's override list **after** that write, as `{name, action, hash, bytes}` — no text. This is what makes §9 possible without loading N prompt bodies. |
| `note` | Free-form provenance (`import mode=merge status=replaced`), or `null`. |

Top-level fields beyond §8.2's original set:

| Field | Meaning |
| --- | --- |
| `session` | The **filter** actually applied: the explicit `?session=` value, or `null` when none was supplied (or it was empty). A `null` here means "this layer's whole log". |
| `scopeSession` | The session id that **located** the file (`?session=` if it was given, else `?workspace=`, else `null`). Independent of `session`: `?layer=workspace&workspace=s1` answers `scopeSession: "s1"` with `session: null`, i.e. that workspace's whole log. |
| `offset` | The page start **actually used**, after clamping (Revision 19). |
| `pageCount` | `ceil(total / pageLimit)`, or `0` when `pageLimit` is `0` (the counts-only request). |
| `hasMore` | Whether a page after this one exists: `pageLimit > 0 && offset + pageLimit < total`. |

Records are returned **newest first** (`seq` descending) and the page is a window
into that ordered, filtered list: `total` counts every match before paging, and
`offset`/`limit` select the window. `limit` is clamped to `[0, 500]` and `0` is a
legal request for the counts alone; an unusable `limit` falls back to `50`. An
**unusable** `offset` (absent, empty, negative, fractional, unparsable) means `0`,
and an `offset` **past the end** is clamped to the start of the last page — so a
stale page number renders the newest records rather than an empty window, and no
page number is ever an error (Revision 19).

### 8.3 Bounded by construction

- The newest **N** records of each layer are kept. `N` is 100 by default and is
  configurable — `apply(ctx, {historyLimit})`, or the environment variable
  `DSH_PROMPT_SETTING_HISTORY_LIMIT` when config does not say — clamped to
  `[10, 10000]`. An unusable value is ignored, never fatal.
- Appending is one `appendFileSync`: the existing bytes are a prefix of the new
  file. The file is rewritten only when it must be — when the append would pass
  the bound, or to heal a line that could not be parsed.
- Reading is tolerant: a corrupt line is counted in `corrupt` and skipped. An
  unreadable file answers `unreadable` with the records it could still parse,
  and the route still returns `200`.
- `lastError` carries the most recent **failed append** (`{at, reason}`) for this
  file, or `null`. This is where a history write failure becomes observable: a
  successful write's own response body is frozen (§8.4), so the failure cannot
  be reported there.

### 8.4 A history failure never changes a write's outcome

`PUT` and `DELETE /prompt-setting/overrides` keep their revision 3 response
bodies **byte for byte** — no new field, no new key. The config file is written
first, then the record is appended; if the append fails, the write still
succeeds and the failure appears as `lastError` on the next `GET /history`.
History is a log, not the source of truth (same isolation rule as §5.6).
`DELETE …&reset=true` is new in this revision, so its body *does* report the
history outcome (§12).

## 9. `GET /prompt-setting/diff` (Revision 4; scope in Revision 19)

Query: `layer` (required), `session` / `workspace` (the scope, read exactly as
§8 reads it since Revision 19 — `workspace` locates, `session` filters, so a
comparison always describes the same file the log beside it lists), `from` and
`to` (each a history id or the literal `current`), `name` (optional: which
section to compare line by line).

Exactly one of `from`/`to` may be omitted, and the omitted one means `current`.
Omitting **both** is `400 missing-diff-selector`: there is nothing to compare.

### 9.1 Response

```json
{
  "ok": true,
  "layer": "user",
  "session": null,
  "scopeSession": null,
  "historyPath": "/home/u/.dsh/prompt-setting/history.jsonl",
  "scope": "layer",
  "from": { "kind": "history", "label": "#1", "layer": "user", "session": null,
            "id": "1", "seq": 1, "at": "…", "action": "replace", "name": "project:alpha" },
  "to":   { "kind": "current", "label": "current", "layer": "user", "session": null,
            "id": null, "seq": null, "at": null, "action": null, "name": null },
  "sections": [
    { "name": "project:alpha", "status": "changed",
      "before": { "action": "replace", "hash": "…", "bytes": 10 },
      "after":  { "action": "replace", "hash": "…", "bytes": 16 } }
  ],
  "sectionsCounts": { "total": 1, "changed": 1, "added": 0, "removed": 0, "same": 0 },
  "lines": {
    "name": "project:alpha",
    "ops": [ { "type": "equal",  "text": "alpha", "beforeLine": 1, "afterLine": 1 },
             { "type": "delete", "text": "base",  "beforeLine": 2, "afterLine": null },
             { "type": "insert", "text": "overridden", "beforeLine": null, "afterLine": 2 } ],
    "stats": { "added": 1, "removed": 1, "same": 1 },
    "mode": "lcs",
    "crlfNormalized": false,
    "truncated": false,
    "textBefore": "alpha\nbase",
    "textAfter": "alpha\noverridden"
  },
  "lineReason": null,
  "stats": { "added": 0, "removed": 0, "changed": 1, "same": 0, "lineAdded": 1, "lineRemoved": 1 }
}
```

### 9.2 Section level

`sections` compares the two versions' `snapshot` lists by name:

| `status` | Meaning |
| --- | --- |
| `same` | Present in both with the same `action`, `hash` and `bytes`. |
| `changed` | Present in both, but the action or the content digest differs. |
| `added` | Only in the newer version. |
| `removed` | Only in the older version. |

A version's snapshot is the layer's override list **after** that write (`current`
is the layer's live list). Rows keep the older version's order, then the
newer-only names.

### 9.3 Line level

The comparison picks **one** section to compare text by text, in this order:
the explicit `?name=`; then the section both versions are about (when `from` and
`to` name the same one); then the single differing section; then the section one
side is about; otherwise `lines` is `null` and `lineReason` says why (`more than
one section differs; pass ?name= to compare one of them`).

- `textBefore` / `textAfter` are that section's two values (`null` when a side
  holds no text, e.g. the section did not exist) and are what a renderer such as
  the primitives `DiffBlock` consumes. Each is bounded by the 200 KiB
  per-override cap.
- `ops` is the diff itself: `equal` carries both line numbers, `delete` only
  `beforeLine`, `insert` only `afterLine`; every op carries its `text`.
- `mode` is `"lcs"` when the exact comparison ran and `"bounded"` when the input
  exceeded the budget (`2000` lines per side, `1 000 000` table cells). A bounded
  result keeps the shared prefix and suffix as `equal` rows and reports the
  differing middle as one delete block followed by one insert block — it is
  labelled, never passed off as exact.
- Line ending handling is explicit: `\r\n` and `\r` both split lines, so two
  texts that differ only in line endings compare equal, and `crlfNormalized:
  true` says the difference was ignored rather than hidden.
- `ops` is capped at 4000 entries with `truncated: true`; `stats` still
  describes the whole change.

## 10. `GET /prompt-setting/export` (Revision 4; narrowed in Revision 7; **full backup in Revision 53**)

Query: `layer` (optional — limit the document to one **layer view**), `session`
(to resolve the `workspace` layer).

**Revision 53 (g-074) shape — this is what the route answers today.** The
document is the whole installation and `version` is `2`; the Revision 7 shape it
replaced is described further down, under its own heading.

```json
{
  "ok": true,
  "schema": "dsh-prompt-setting/export",
  "version": 2,
  "exportedAt": "2024-01-02T10:00:00.000Z",
  "plugin": { "name": "dsh-prompt-setting", "version": "0.3.3" },
  "pluginVersion": "0.3.3",
  "layers": {
    "user":      { "layer": "user", "enabled": true,
                   "reason": null,
                   "overrides": [ { "name": "prompt-setting:custom-prompt", "action": "replace", "text": "…" },
                                  { "name": "project:alpha", "action": "replace", "text": "…" } ] },
    "workspace": { "layer": "workspace", "enabled": false,
                   "reason": "no ?session= was supplied, so the workspace layer is inactive for this view",
                   "overrides": [] }
  },
  "workspaces": [
    { "root": "/abs/path/to/workspace", "enabled": true, "reason": null,
      "overrides": [ { "name": "prompt-setting:custom-prompt", "action": "append", "text": "…" } ] }
  ],
  "presets": {
    "version": 1,
    "presets": [ { "id": "0f9c1c62-…", "name": "短答", "action": "replace", "text": "Be brief.",
                   "createdAt": "2024-01-01T00:00:00.000Z", "updatedAt": null } ],
    "applied": [ { "workspaceRoot": "/abs/path/to/workspace", "base": null,
                   "stack": [ { "presetId": "0f9c1c62-…", "appliedAt": null, "action": "replace", "text": "Be brief." } ] } ]
  },
  "preferences": { "updateCheck": true, "downloadRegion": "cn" },
  "exportScope": {
    "full": true,
    "only": null,
    "layers": { "user": 2, "workspace": 0 },
    "workspaces": 1,
    "presets": 1,
    "preferences": true,
    "omittedApplied": 0,
    "omitted": { "user": 0, "workspace": 0, "total": 0 },
    "unavailable": { "presets": null, "preferences": null }
  }
}
```

`ok` is this plugin's liveness flag; the rest of the body **is** the document and
is what a client should save. The layer views carry no path; the absolute paths
the document does carry are the workspace `root`s, which is what makes a full
backup restorable at all — a version 2 document is a **machine-local backup**
(see the Revision 53 note at the end of this section, and §11.7). With
`?layer=user` only that layer **view** is present: `workspaces[]`, `presets` and
`preferences` are installation-level and are not narrowed by `?layer=`. An export
taken without a session carries an empty, disabled `workspace` layer, and that
same document can be re-imported without a session (§11.3).

**Revision 7 — the document is the reserved section only, and it says so.**
*Superseded by Revision 53 (g-074); kept as the history of where `exportScope`
came from. The paragraphs and the table below describe the Revision 7 document,
so read them as that and not as current behaviour — in particular
`exportScope.only` is `null` today, never a section name.*

`layers.<layer>.overrides` holds at most the reserved override, because that is
the only entry an import would accept again (§15.7). Frozen entries are **not
silently dropped**: `exportScope` is a new top-level field of the response that
declares the scope of this export.

| Field | Meaning |
| --- | --- |
| `exportScope.only` | **Revision 7 only.** The one section name the document carried — `prompt-setting:custom-prompt`. Since Revision 53 the field is `null`: no section is singled out, because nothing is filtered. |
| `exportScope.omitted.<layer>` | **Revision 7 only.** How many overrides that layer held but that export left out. Always `0` since Revision 53. |
| `exportScope.omitted.total` | **Revision 7 only.** The sum over the layers that export covered. Always `0` since Revision 53. |

`omitted` is keyed by exactly the layers the response carries (so
`?layer=user` yields `{ "user": n, "total": n }`), and a layer whose config is
unusable contributes `0` with its own `reason` — `0` means "none readable", not a
claim that the file is empty. The `schema`, `version`, `plugin`, `pluginVersion`
and `layers.*.layer/enabled/reason` fields are byte-identical to Revision 6; a
consumer that ignores `exportScope` reads exactly what it read before, minus the
entries it could no longer import.

**Revision 36 — the entry is exported whole, mode included.** *(The「one override
per layer」in the first sentence is a Revision 7–52 statement: since Revision 53
the route copies **every** entry of each layer under this same「as stored」rule —
see the Revision 53 note next.)* The one override
per layer is copied as stored, so its `action` may be `append` (「叠加」): a backup
restored on another machine reproduces the same assembly rather than quietly
downgrading to「覆盖」. Nothing else about the document changes — the mode is not a
new field, it is the entry's own `action`, which this route already carried.

**Revision 53 (g-074) — the document is the whole installation, and `version` is 2.**

The owner's requirement (2026-10-16) was that「备份与恢复」export *every* setting,
so the Revision 7 narrowing is withdrawn. The document now carries:

| Field | What it holds |
| --- | --- |
| `layers.user` / `layers.workspace` | **Every** override of that layer view — frozen entries included, copied as stored (`action` and all, Revision 36). Nothing is filtered; `customOverridesOnly` is gone. |
| `workspaces[]` | One entry per workspace layer **the Host registers**, as `{root, enabled, reason, overrides}`. This is what makes「所有工作区层」true: the exported set no longer depends on which session asked. Sorted by `root`, so two exports of an unchanged installation agree byte for byte. |
| `presets` | The whole preset library (§20) — or `null` when this process could not read it. Since R1 an `applied` record whose `workspaceRoot` this profile does not register is **not carried**: it could not be restored here, so carrying it would produce a backup this plugin's own reader rejects. *(In Revision 53 the reason given was that「the import refuses such a document」; Revision 54 replaced that refusal with drop-and-declare on the import side, and the export still omits the record — the property「the plugin's own backup is always readable by its own import」now holds from both ends.)* |
| `preferences` | The preference document (§17) — or `null` when this process could not read it **or** when the import would refuse it (R2: a `downloadRegionRegistry` the download-region route would answer `400 registry-invalid` for is not carried either). |

`version` is `2`. A **version 1** document (one reserved entry per layer, no
`workspaces`/`presets`/`preferences`) is still accepted on import, which is what
keeps a pre-g-074 backup restorable; a version 1 document that *does* carry those
fields is refused (`400 unexpected-export-field`) rather than half-read.

The layer views stay path-free — `buildExport` copies only
`{layer, enabled, reason, overrides}`. The **one** absolute path a version 2
document carries is a workspace's own `root`, and it carries it deliberately: a
backup that did not name its workspaces could not put them back. A document's
**layer views** are therefore still portable in the Revision 4 sense (and a
version 1 document is entirely so); a version 2 document taken as a whole is a
**machine-local backup**, and §11.7 says what an import does with a root this
machine does not register.

`exportScope` keeps its name and changes its meaning: it now **declares what the
document holds**, and every count that used to report an omission is truthfully
zero.

| Field | Meaning |
| --- | --- |
| `full` | `true`. This document is not narrowed. |
| `only` | `null`. No section is singled out any more. |
| `layers.<layer>` | How many overrides this export carried for that layer view. |
| `workspaces` | How many workspace entries the document carries. |
| `presets` | How many presets the library carried (`0` when it was not carried). |
| `preferences` | Whether the preference document was carried. |
| `omittedApplied` | **R1.** How many stored `applied` records were left out because their workspace is not registered here (`0` in every ordinary installation). Declared rather than dropped silently. |
| `omitted.<layer>` / `omitted.total` | Always `0` — a full export drops nothing **of a layer**. Kept so a pre-Revision-53 reader reads「complete」instead of finding a field missing. |
| `unavailable.presets` / `unavailable.preferences` | Why a document was **not** carried (`invalid-json: …`, or since R2 a validation reason such as `invalid-preference: …`), or `null`. An unreadable library is never exported as an empty one: restoring that would clear the user's real catalogue — and a document the import would refuse is never carried either, so「the plugin's own backup is always readable by the plugin's own import」holds on both halves (R1 for `applied` records, R2 for the preference document). |

`?layer=` still limits the **layer views** the document carries. It never
narrowed, and does not narrow, the installation-level half.

## 11. `POST /prompt-setting/import` (Revision 4; narrowed in Revision 7; **write lock removed in Revision 53**)

Query: `dryRun` (exactly `true` to preview), `mode` (`merge` | `replace`),
`layer` (optional — import only that layer), `session`. Body: one export
document. Body cap: **4 MiB** (`413 body-too-large` beyond it).

### 11.1 The order is the contract

1. **parse** the body as JSON (`400 invalid-json`), and cap its size;
2. **validate** the document: schema, version, layers, and every override field
   through the same validator `PUT` uses (§4.4);
3. **apply the write lock** (Revision 7 — **this step is gone in Revision 53**,
   see the note under this list): the document must carry no section name
   other than the reserved one, **in any layer**, else `403 write-locked`. This
   step sits before the dry-run branch on purpose — a dry run answers the same
   question the real run would answer, and neither may touch a byte (§15.7);
4. **resolve** every target — the layer, and the workspace root for
   `workspace` (`400 workspace-unresolved`) — and refuse to overwrite a config
   file that cannot be read (`409 layer-not-writable`);
5. **apply the conflict strategy** in memory and compute the plan;
6. on `dryRun`, **return the plan and stop** — nothing has been opened for
   writing;
7. **stage** each target: write a uniquely named temp file in the target's
   directory, then **read it back and validate it**;
8. **commit**: `rename` each staged temp file over its target (atomic per file).

A failure in steps 1–5 or 7 removes every temp file and throws. The real config
files were never opened for writing before step 8, so they are **byte-identical**
to what they were — this is asserted in `test/stage2.test.mjs` with a SHA-256 of
each file, not merely with a 4xx status.

**Revision 53 (g-074): step 3 is gone, and its weight moved into step 2.** The
owner's requirement is that a backup be restorable, so an import no longer
refuses a document for naming a frozen section — that is the whole point of a
full backup. **Removing the lock removed no check.** The refusals that took its
place all happen before anything is staged, and each still answers one stable
code:

- the **layer-name whitelist**: `layers` may carry `user` and `workspace` only
  (`400 unknown-export-layer`) — an unknown key is refused, not ignored;
- every override field, through the same validator `PUT` uses (`name`, `action`,
  `text`, `order`, uniqueness) — the stage 1 codes, with the location in the
  message;
- every **workspace root**: an absolute path with no `..` segment, no control
  character and not a volume root — a POSIX `/` or a bare drive such as `C:\`
  (`400 invalid-workspace-root`). *(Revision 53 also listed `400
  unknown-workspace-root` here, for a legal path this profile's
  `workspaceRegistry` does not list. **Revision 54 (g-074 att-002) removed that
  refusal from the import**: such an entry is now **skipped and declared** in
  `skipped` — the cross-machine case — and the code survives only on the
  delete-preset route. The shape half above is untouched, and it is still
  refused whole. See §11.7 and the Revision 54 note at the end of this list.)*
- the **library** and the **preference document**, each validated by the module
  that owns its schema (`invalid-presets`, `unsupported-presets-version`,
  `invalid-preset-id`, `duplicate-preset-id`, `invalid-applied`,
  `unknown-preference`, `invalid-preference`, `invalid-preferences`) — and every
  `presets.applied[].workspaceRoot` it carries is put through the **shape** half
  of the root rule above, exactly like `workspaces[].root` (g-074 R1). Since
  Revision 54 a record that passes the shape rule but names an unregistered
  workspace is **dropped from the library being written and declared in
  `skipped`**, never carried and never written into (§11.7).

**Revision 54 (g-074 att-002): the registry half of the root rule becomes a
skip on the import face.** The owner's instruction (2026-10-16) is
「如果不是本机已注册的则跳过」. The two halves of the rule are disjoint and must
never be conflated:

| The root is | What the import does |
| --- | --- |
| malformed — not absolute, a `..` segment, a control character, a volume root | **refused whole**, `400 invalid-workspace-root`, nothing staged, every file byte-identical (unchanged from Revision 53) |
| a legal absolute path this profile's registry does not list | that **entry is skipped**: it is not written, it is reported in `skipped` (`{layer, reason, entries}`, §11.2), and every other part of the document — the layer views, the registered workspace layers, the library, the preferences — is imported normally |
| a legal absolute path this profile's registry does list | imported, exactly as in Revision 53 |

Step 4 also resolves the document's `workspaces[]` entries (not only the two
layer views), and marks a local `presets.json` / `preferences.json` this process
cannot understand as `409 presets-not-writable` / `409 preferences-not-writable`.
`?dryRun=true` answers every one of these exactly as the real run would, and
neither touches a byte.

### 11.2 Response

```json
{
  "ok": true, "dryRun": false, "mode": "merge", "session": null,
  "layers": {
    "user": { "counts": { "added": 1, "replaced": 1, "unchanged": 0, "removed": 0, "kept": 1 },
              "changes": [ { "name": "project:alpha", "status": "replaced", "action": "replace" } ],
              "path": "…", "enabled": true }
  },
  "workspaces": [
    { "root": "/abs/path/to/workspace",
      "counts": { "added": 1, "replaced": 0, "unchanged": 0, "removed": 0, "kept": 1 },
      "changes": [ { "name": "prompt-setting:custom-prompt", "status": "added", "action": "append" } ],
      "path": "…/.dsh-prompt-setting/overrides.json", "enabled": true }
  ],
  "presets": { "path": "…/presets.json", "changed": true, "presets": 3, "applied": 1 },
  "preferences": { "path": "…/preferences.json", "changed": false, "keys": ["updateCheck", "downloadRegion"] },
  "imported": ["user"],
  "importedWorkspaces": ["/abs/path/to/workspace"],
  "skipped": [ { "layer": "workspace", "reason": "layer \"workspace\" requires a \"session\" id to resolve the workspace root", "entries": 0 } ],
  "totals": { "added": 1, "replaced": 1, "unchanged": 0, "removed": 0, "kept": 1 },
  "workspaceTotals": { "added": 1, "replaced": 0, "unchanged": 0, "removed": 0, "kept": 1 },
  "unchanged": false,
  "applied": true,
  "written": ["/home/u/.dsh/prompt-setting/overrides.json"],
  "history": { "user": [ { "name": "project:alpha", "status": "replaced", "ok": true, "id": "4", "seq": 4, "dropped": 0, "rewritten": false } ] }
}
```

The keys above are the Revision 53 (g-074) shape of a **real** import
(`dryRun: false`). Two sets are conditional: `schema` / `exportedAt` are echoed
on the `?dryRun=true` answer **only**, and `written` / `history` appear on a real
import **only** — the example above carries the latter pair and not the former.
The installation-level half (`workspaces`, `presets`, `preferences`,
`importedWorkspaces`, `workspaceTotals`) is present on both — see §11.7 for what
each field means. A version 1 document carries none of the installation half, so
those fields come back empty. `totals` sums the **layer views**; the workspace
entries are summed separately in `workspaceTotals`.

`skipped[]` is `{layer, reason, entries}[]`: one object per thing the import did
**not** apply. There are **six** sources since Revision 54, and `layer` says
which. One of the `layer` values is a **formal** member of the domain rather
than a reachable one, and the table says which:

| `layer` | Source | `entries` |
| --- | --- | --- |
| `workspace` — and `user` as a **formal** member (`targetFor('user')` resolves without throwing, so this route can produce only the `workspace` row today) | a layer view the document carries but that cannot be resolved while holding nothing — refusing it would fail an export → import round trip for a reason the user cannot act on (§11.3) | `0` |
| `workspace:<root>` | a `workspaces[]` entry whose `overrides` is empty: there is nothing to write for that workspace layer (§11.7) | `0` |
| `workspace:<root>` | a `workspaces[]` entry naming a file another part of the **same** document already claimed, with identical entries (a session-resolved `workspace` layer view and a `workspaces[]` entry naming that same workspace, §11.7); `reason` is the `already covered by "…"` sentence | the override count that entry carries |
| `workspace:<root>` (**Revision 54**) | a `workspaces[]` entry whose root is a legal absolute path but **not** a workspace this profile registers — the cross-machine case (§11.7); the entry is skipped, nothing is written for it | the override count that entry carries |
| `presets.applied:<root>` (**Revision 54**) | a `presets.applied[]` record whose `workspaceRoot` is a legal absolute path but **not** a workspace this profile registers; the record is **dropped** from the library being written (§11.7) | `1` — one dropped record |
| `installation` | the installation-level half (`workspaces[]`, `presets`, `preferences`) that a `?layer=` request deliberately left alone (§11.7) | how many **items** were left alone: `workspaces.length` + `presets.presets.length` + `1` when `preferences` is carried |

`reason` is one human-readable sentence naming the source, and it is never empty.

`entries` is **not one number with one meaning** — the two readings are:

- for a **layer view** or a **workspace layer** (the first four rows): the number
  of overrides that layer would have contributed, `0` when the document asked for
  nothing in it;
- for the **`installation`** and **`presets.applied:<root>`** rows: a count of
  **items**, not overrides — `workspaces[]` entries + presets + `1` for a carried
  `preferences`, and `1` for a dropped applied record. The fake-Host contract test
  for the `installation` reading is `test/stage2.test.mjs`'s「an installation-level
  half left alone is counted by items, not by overrides (R6)」.

§11.7's「reports it in `skipped` with the count it left alone」 is the same口径
read the other way. Those three field names are what this contract fixes;
**Revision 54 (g-074 att-002) is the panel-side「what was skipped」declaration
this paragraph promised**: the preview renders one row per entry from exactly
this shape — `layer`, `reason` and `entries` — instead of joining them into a
single sentence, and the 「整份替换」 warning beside it is built from the same dry-run
response (§11.8).

`counts.kept` is the number of local entries the document does not mention and
that survive the strategy. `unchanged: true` means the plan changes nothing: no
file is written, no history is appended, `applied: false`. `changes[].name` is
reported with `status` `added` \| `replaced` \| `unchanged` \| `removed`; the
body never carries prompt text.

### 11.3 Which layers an import touches

- Without `?layer=`, the layers the document carries.
- A layer the document carries that **cannot be resolved** (a `workspace` layer
  with no session/workspace) is **skipped** and reported in `skipped` when the
  document asks for nothing in it (`entries: 0`). When the document *does* carry
  entries for it, the import fails with `400 workspace-unresolved` **before
  anything is staged** — a silent partial import is the failure mode this rule
  exists to prevent.

### 11.4 Conflict strategy

| `mode` | Rule |
| --- | --- |
| `merge` (**default**) | The imported entry wins on a name clash; a local entry the document does not mention is kept, in place. |
| `replace` | The layer becomes exactly what the document says, so a local entry the document omits is **removed** (its `status` is `removed`). |

`mode` may be given as `?mode=` or as a `mode` field in the body; the query wins.
An unknown value is `400 unknown-import-mode` rather than a silent fallback (the
pure kernel falls back to `merge` only when called without a mode at all).

### 11.5 What an import records

Every changed section gets one history record with `origin: "import"`, its
`action` (`replace`/`hide`/`append`, or `remove` for a `replace`-mode deletion),
its `before`/`after` text and a synthetic `note` (`import mode=… status=…`). The
snapshot on each record is the layer as it stands **after** the import. The
`history` map in the response reports the append outcome per layer; as in §8.4, a
history failure does not undo the import.

### 11.6 Residual risk, stated

The commit is atomic **per file**, not across layers. A filesystem failure
between two `rename` calls leaves the earlier file replaced and the later one
untouched; the thrown `500 import-commit-failed` message says how many **files**
were already replaced. No stage before the renames can leave a partial state.
Since Revision 53 the same sentence covers four kinds of file (layer configs,
workspace configs, the library, the preferences) rather than one, so it says
"file(s)" where it used to say "layer(s)".

### 11.7 The full backup: workspace layers, the library, the preferences (Revision 53)

**Which files an import may write.** Exactly two shapes, both derived by the
Host and never named by the document:

- a workspace layer at `workspaceConfigPath(root)` —
  `<root>/.dsh-prompt-setting/overrides.json` — and only for a `root` that
  `workspaceRegistry.list()` returned for this profile;
- the installation documents at the fixed `userPresetsPath()` and
  `userPreferencesPath()` under `$DSH_HOME`.

No field of the document can name a path *this profile does not own*. A root
that passes the shape checks but is not registered was, in Revision 53, `400
unknown-workspace-root`, and the **whole** import was refused: nothing staged,
every file byte-identical. *(**Revision 54 (g-074 att-002) replaced that refusal
with a skip** — the owner's 2026-10-16 rule is「如果不是本机已注册的则跳过」 — so
read the rest of this paragraph as the *shape* half it still describes for those
roots, and read the Revision 54 note at the end of this section for what happens
to a legal-but-unregistered one.)* That is the security boundary this revision
draws in place of the old name lock — an import may write into a workspace the
user has *here*, and nowhere else. A backup taken on another machine therefore
restores the workspaces it names only after they have been opened here once;
since Revision 54 the backup's layer views, library and preferences are restored
**immediately** instead of waiting for that, and the workspaces this machine does
not have are the rows reported in `skipped`.

(g-074 R1 corrected the first sentence of that paragraph, which as written said
"no field can name a path" while two fields do — `workspaces[].root` and
`presets.applied[].workspaceRoot`. What the boundary forbids is naming a path
**this profile does not own**, and both fields are now held to it; see the R1
note at the end of this section.)

**One file, one plan.** The `workspace` layer view and a `workspaces[]` entry may
name the same workspace (a session-resolved export does exactly that). When they
carry the same entries the second is de-duplicated and reported in `skipped`;
when they carry different ones the import is `400 conflicting-import-target`
rather than an order-dependent surprise.

**The two installation documents are replaced, not merged.** A library and a
preference set have no per-entry merge semantics, and the document an export
produced is the authoritative snapshot; a local `presets.json` or
`preferences.json` this process cannot understand is `409 presets-not-writable` /
`409 preferences-not-writable` and is never overwritten. `?layer=` narrows the
import to the named layer view: the installation half is then **not applied at
all**, and the response reports it in `skipped` with the count it left alone.

**Everything is staged before anything is renamed**, in one
`writeDocumentsAtomically` batch — layer configs, workspace configs,
`presets.json` and `preferences.json` are each written to a temp file beside
their target and read back through their own reader, and only then are they
renamed into place. The per-file atomicity and the residual above are unchanged;
what changed is that one rejection now covers the whole backup instead of one
file family.

**The response says what it did.** `layers` and its `totals` are unchanged in
shape; a `workspaces[]` array reports each restored workspace layer
(`{root, counts, changes, path, enabled}`), `importedWorkspaces` lists the roots
that were planned, `workspaceTotals` sums them, and `presets` / `preferences`
report `{path, changed, …}` for the two installation documents. `written` names
every file the commit replaced. A version 1 document carries none of the
installation half, so all of those fields are present and empty — a client that
ignores them reads exactly what it read before.

**Revision 53 / g-074 R1 — `presets.applied[].workspaceRoot` is the same field,
and it is held to the same rule.** The first cut of this revision checked the
shape of `workspaces[].root` and left the applied record's own root judged by
nothing but "a non-empty string", and the delete-preset route (`DELETE
/prompt-setting/presets?id=`) restored every workspace its `applied` record named
without ever asking the registry. The review's PoC turned that into a write
primitive: an imported library could name `/etc` (or any directory holding a
`.dsh-prompt-setting/overrides.json`), and deleting the preset wrote into it.
Three things close it, and all three are asserted:

- **one shape rule, shared.** `workspaces[].root` and
  `presets.applied[].workspaceRoot` are validated by the very same
  `validateWorkspaceRoot` (`core/workspace-root.js`, a module of its own so
  `core/presets.js` can import it without a cycle): a non-empty absolute path, no
  `..` segment, no control character, not a volume root. Either field answers
  `400 invalid-workspace-root`. The two roots the rule refuses are the **POSIX
  root** (`/`) and a **bare drive** (`C:\`, `C:/`): both would place the plugin's
  directory at the top of a volume. A **UNC share root** (`\\server\share`) is
  *not* refused — it is an ordinary directory path as far as this rule is
  concerned, and what keeps it honest is the registry rule below (since
  Revision 54 a share this profile does not register is **skipped and declared**
  on the import face, §11.2, and `unknown-workspace-root` on the delete-preset
  route);
- **one registry rule, applied at every writer.** `assertKnownWorkspaceRoot` is
  the **refusal** face, and every writer that is not an import still goes through
  it: every applied root the delete-preset route is about to write. An
  unregistered root there is `400 unknown-workspace-root`, decided before phase 1
  of the deletion reads a layer, so a refusal leaves the library and every layer
  byte-identical. *(Revision 53 also routed `workspaces[].root` and
  `presets.applied[].workspaceRoot` **on an import** through this function;
  Revision 54 sends those two through `workspaceRootSkipReason` instead — the
  same registry question asked as a question — and reports a non-`null` answer in
  `skipped`. Nothing is written for such an entry, so the boundary this item
  states is unchanged: a path *can* be named, and it is never written unless this
  profile owns it.)*
- **an export never publishes what it could not restore.** A stored `applied`
  record whose workspace this profile does not register is not carried, and
  `exportScope.omittedApplied` counts what was left out — so the plugin's own
  backup can always be read back by the plugin's own import, which is the
  property the review's second PoC showed was missing.

A backup that names a workspace this machine does not have was, in Revision 53,
still refused whole, with a message naming which workspace to open first. The
alternative then rejected was「dropping the unrecognized record silently」 — and
that is still rejected today: **Revision 54 drops such an entry *loudly***, in
`skipped`, with its own `layer`, a sentence in `reason` and its count in
`entries`. What changed is the granularity, not the honesty: one entry this
machine cannot restore no longer costs the user the whole backup.

**Revision 54 (g-074 att-002) — cross-machine restore skips, and says so.** The
owner's instruction (2026-10-16) is「如果不是本机已注册的则跳过」. Concretely,
on `POST /prompt-setting/import`:

- `workspaces[].root` — a legal absolute path this profile's registry does not
  list is **skipped**: no `workspaceConfigPath(root)` is even computed for it, no
  file is created, and the entry appears in `skipped` as
  `{layer: "workspace:<root>", reason: "…", entries: <override count>}`;
- `presets.applied[].workspaceRoot` — a record naming such a root is **dropped
  from the library being written** and appears in `skipped` as
  `{layer: "presets.applied:<root>", reason: "…", entries: 1}`. It is never
  persisted, which is what keeps R1's hole closed: the delete-preset route
  restores the workspaces its stored records name, so a record this machine
  cannot own must not reach the library at all;
- everything else in the document — the layer views, the **registered** workspace
  layers, `presets`, `preferences` — is imported normally, and
  `presets`/`preferences` are still replaced as a whole (see
  「The two installation documents are replaced, not merged」 above);
- a **malformed** root is untouched by all of this: it fails
  `validateWorkspaceRoot` in `parseExport`, whole-document, with
  `400 invalid-workspace-root` and zero writes (§11.1). 「Skip」 is the answer to
  a cross-machine difference, never to a malformed input;
- both branches are asserted against a real file's SHA-256 in
  `test/stage2.test.mjs`: the skipped entry's target is byte-identical (or still
  absent), and the registered half of the same document really was written.

The panel half of this revision — the import preview that must warn that the
installation documents are replaced as a whole and show what was skipped — is
§11.8.

**Revision 53 / g-074 R2 — one semantic, one rule, on every face.**

- **The preference document is held to the download-region route's own rule.**
  `validatePreferencesDocument` validates `downloadRegionRegistry` with
  `validateRegistryAddress` — the very function `PUT
  /prompt-setting/download-region` uses — so an address that route would answer
  `400 registry-invalid` for (`file:///etc`, `ftp://…`, credentials, a query
  string, a fragment) cannot be persisted through an import either. The import
  applies **no URL normalization of its own** — it never rewrites a trailing
  slash, so the address is written as the document carried it (trimmed) and an
  export/import round trip is stable for that address. What is stored is still
  `normalizePreferences`' output, so this is「the address is not rewritten by the
  import」, not byte-for-byte equality with an arbitrary document: an omitted
  `updateCheck` comes back as the documented default `true`, and the address is
  trimmed. An export
  applies the same rule from the other side: a preference document the import
  would refuse is **not carried**, and `exportScope.unavailable.preferences`
  says why (§10). Both halves of §11.7's「the plugin's own backup is always
  readable by the plugin's own import」are therefore checked, not asserted: R1
  covers `applied` records, R2 covers the preference document.
- **The read face stays lenient, and every writer stays strict.** A *stored*
  `applied[].workspaceRoot` is only checked for being a usable string
  (`normalizeStoredApplied`), because a library holding one bad historical record
  must keep reading — the page must not go blank because of a record some earlier
  build or another machine wrote. What makes that safe is a consumer invariant,
  and it is a requirement on any future reader of the field:

  > **the read face is lenient; every consumer of a stored `workspaceRoot` must
  > pass it through the registry whitelist before it can become a path.**

  It holds for all three consumers today — `appliedRootsOf` feeds the
  delete-preset route (whitelist, above), the same function feeds
  `planPresetRemoval`, whose `currentOf` is only reached from that route, and
  `publicApplied` merely reports the string. Tightening `normalizeStoredApplied`
  instead would trade this for a worse failure: a library with one unreadable
  record would stop loading altogether.

### 11.8 The panel's import preview (Revision 54 / g-074 att-002)

The「备份与恢复」tab previews an import by POSTing the pasted document to
`…?dryRun=true` and rendering **that response** — the preview never computes a
plan of its own, so what it shows is exactly what the real run would do (§11.1
step 6). Until Revision 54 it rendered the layer views only (`layers`, `totals`,
`changes`), which said nothing about the two installation documents being
replaced as a whole and nothing about the entries the import would skip. Since
Revision 54 the preview (`client.transfer.js`) adds three blocks, each keyed to a
field the route already returned:

| Block | Field it reads | What it says |
| --- | --- | --- |
| `data-import-replaces="true"` | `presets`, `preferences` | 「整份替换，不是合并」 in words (`importReplaceWarning`), then one line per carried document: the preset count and applied count (`importReplacePresets`), and the number of known preference keys (`importReplacePreferences`). It is not conditional on a local file existing — a carried document **is** replaced, and that consequence is what the confirmation is about |
| `data-import-workspaces="<n>"` | `workspaces[]` | one row per restored workspace layer — `data-import-workspace="<root>"` and `data-import-workspace-changed="true\|false"` — so the user sees which workspace layers this document touches and whether each one really changes anything |
| `data-import-skipped="<n>"` | `skipped[]` | one row per skipped entry: `data-import-skipped-row="<layer>"`, `data-import-skipped-entries="<n>"`, the sentence from `reason` verbatim, and the count from `entries`. The `layer`/`reason`/`entries` shape is the one §11.2 fixes; the panel adds no field of its own |

The labels use the same `{…}` placeholders as the copy they fill, both
dictionaries (`locale/zh.json`, `locale/en.json`) carry every added key in the
same order, and `client.js`'s generated dictionary block is written only by
`node scripts/locale-pack.mjs --write` (§14.5). The English render sweep walks
the new branches (`data-import-replaces=true`,
`data-import-skipped-row=workspace`), so a key that renders as its own identifier
or as non-English prose still fails `test/client.test.mjs`.

## 12. `DELETE /prompt-setting/overrides` (Revision 4; `legacy` added in Revision 7)

### 12.1 `?reset=true` — clear the whole layer

Clears one whole layer. `layer` is required, `session` as for a write. The value
must be exactly `true`: any other value (including `reset=1`) is **not** the
reset switch and falls through to the single-name semantics, which then requires
`name` (§4.3).

```json
{
  "ok": true, "reset": true, "layer": "user",
  "removed": ["project:alpha", "prompt-setting:custom-prompt"],
  "count": 2,
  "entries": [ { "name": "project:alpha", "action": "replace", "text": "…" },
               { "name": "prompt-setting:custom-prompt", "action": "replace", "text": "…" } ],
  "effectiveFrom": "next-turn",
  "history": { "ok": true, "id": "5", "seq": 5, "dropped": 0, "rewritten": false }
}
```

- The layer's file is rewritten as an empty, valid config (`{"version":1,
  "overrides":[]}`), so a reset is observable on disk rather than implied.
- **Revision 7 does not change this**: a reset clears everything, the reserved
  override included. It is the one write that still removes the reserved entry.
- **Revision 57 (g-084) clarifies only the copy**: the「整层重置」confirmation
  and the panel's description now state that the whole layer is cleared
  *including*「我的 Prompt」, and contrast it with「清除全部覆盖」, which keeps
  「我的 Prompt」. `reset=true` semantics and every route below are unchanged.
- The removed content is written to history **first-class**: one record with
  `action: "reset-layer"`, `name: null` and `entries` holding every removed
  override with its full text. A reset is therefore reconstructible.
- Resetting an already-empty layer is a success with `count: 0`, `removed: []`,
  `history: null` and no log entry — there was no change to record.
- `effectiveFrom: "next-turn"` is literal (§5.4): the next assembly sees the
  cleared layer; a turn already assembling is unaffected.
- A section-level "restore default" is **not** a route of its own: it is the
  existing single-name `DELETE` applied to each layer that holds the name — which
  since Revision 7 means the reserved section only. For a frozen entry the escape
  hatch is a hand edit of the file (§15.8). The UI performs the second
  confirmation (§13.5) and the host keeps one single-layer write.

### 12.2 `?legacy=true` — clear only the frozen overrides (Revision 7)

Removes every override of the layer whose name is not the reserved one, and keeps
the reserved override. This is the way back from "frozen read-only" to a clean
layer without hand-editing anything.

```json
{
  "ok": true, "legacy": true, "layer": "user",
  "removed": ["project:alpha", "project:beta"],
  "count": 2,
  "entries": [ { "name": "project:alpha", "action": "replace", "text": "…" },
               { "name": "project:beta", "action": "hide" } ],
  "effectiveFrom": "next-turn",
  "history": { "ok": true, "id": "6", "seq": 6, "dropped": 0, "rewritten": false }
}
```

- The response is the reset response with `legacy` in place of `reset`: same
  keys, same types, one flag swapped, so a client that renders one renders the
  other.
- `count: 0` means the layer held nothing frozen. Then **no file is written at
  all** (`history: null`, no log entry, `entries` absent) — "there was nothing to
  remove" must not be recorded as a write, and the file's bytes are left exactly
  as they were.
- The removal is logged as `action: "legacy-clear"`, `name: null`, with every
  removed override and its full text in `entries` and the surviving layer in
  `snapshot`. It is deliberately **not** a `reset-layer` record: the layer still
  holds the reserved override afterwards, and a reader must be able to tell the
  two apart.
- `reset=true` and `legacy=true` together are **`400 conflicting-query`**, with
  nothing read and nothing written.
- The value must be exactly `true`: `legacy=1` is not the legacy switch and falls
  through to the single-name semantics, exactly as `reset=1` does — which then
  requires `name`, and answers `403 write-locked` for any name but the reserved
  one.
- Like every other write, it needs a resolvable layer: `400 unknown-layer` /
  `400 workspace-unresolved`.

### 12.3 The history action vocabulary (Revision 7; `rollback` in Revision 21, narrowed in Revision 22)

`HISTORY_ACTIONS` is now `replace`, `hide`, `append`, `remove`, `reset-layer`,
`legacy-clear`, `rollback`. The first five are Revision 6's set, unchanged and in
the same order, so every existing history file still reads; `rollback` was
appended in Revision 21, so an old reader's vocabulary is a prefix of the new
one. `reset-layer` and `legacy-clear` are the *layer-wide* actions: their subject
is the whole layer, so they are the only records that carry `name: null` and the
only ones rejected when they name a section. **`rollback` is the opposite shape
(Revision 22): it adjusts the reserved section — the only name the write face
accepts (§4.1, §15.7) — so it is an ordinary section record, with `name` =
`prompt-setting:custom-prompt`, `before` / `after` = that section's text and
`entries: null`.** It is deliberately *not* in `LAYER_WIDE_ACTIONS`: a
layer-wide rollback would be a fourth write path around the write lock (§19.1).
`GET /history`
and `GET /diff` report the action verbatim; a client with no label for it must
render the raw value rather than guess. The shipped client has had a label for
every action in this list since g-015 (`histAction.legacy-clear`, and
`histAction.rollback` since g-039), and §13.3 asserts the label reaches the screen
instead of the raw enum.

Revision 36 gives `append` one more producer and no new word: saving the reserved
section with the「叠加」mode records `action: "append"` exactly as any other
`append` write does (the mode **is** the action, Revision 36). That is what lets
a rollback restore the mode: `actionOf` already reports the entry's action, and a
snapshot already stores `{name, action}` (§19.4, §19.7).

## 13. Client-side contract (Revision 4; re-ordered in Revision 7, g-015; collapsed scope in g-016)

### 13.0 The six first-level tabs

Since g-015 the settings page is a fixed, ordered set of first-level tabs with
the first one open by default; Revision 19 (g-038) split the old
「历史与备份」 into 「版本历史」 and 「备份与恢复」, so there were five; Revision 38
(g-060) adds 「我的预设」 — the preset catalogue of §20 — **directly after**
「我的 Prompt」, so there are six. Above them
there are exactly **two** things: the
title line — which carries the plugin version beside the heading since Revision
17 (§13.8) — and one line of deciding facts. Since g-071 the session selector is
**not** one of them: it renders inside「我的 Prompt」, the only surface it writes,
and no other tab carries a scope surface of its own (Revision 52; the read-only
line g-071 first gave them was withdrawn in R4 — §13.7). **Revision 55 (g-073)**
completes that reading: the page value scopes「我的 Prompt」alone, and the two
tabs that need a scope state their own (§13.2, §13.4, §13.10).

**g-055/g-071: the scope card is one block inside「我的 Prompt」** (§13.7,
`data-region="prompt-block"`). The block wraps the selector in one container and
states in one sentence what the scope decides. It has **no heading of its own** —
the mine panel owns `mineHeading`, and a second copy would list the same title
twice — and it renders as the panel's first block, under that title, so the
selector reads as part of the write surface rather than as a page-wide setting of
its own. The selector is still **one instance** and still the only place the scope
is changed; only its position changed (g-055 put the block above the tab bar,
g-071 is the owner's correction of that position).

| order | `data-tab-value` | tab | what it is |
| --- | --- | --- | --- |
| 1 (default) | `mine` | 「我的 Prompt」 | the **only** write surface for the reserved section's text |
| 2 | `presets` | 「我的预设」 | the preset catalogue, and the two layer actions it can start (§20) |
| 3 | `overview` | 「提示词总览」 | strictly read-only |
| 4 | `history` | 「版本历史」 | the log, its own scope and the comparison |
| 5 | `backup` | 「备份与恢复」 | export / import, and nothing else |
| 6 | `advanced` | 「高级」 | legacy list, the two layer-wide clears, full status |

Markers, on top of the Revision 3/4 ones this revision keeps:

- the tab list is `data-region="tabs"` with `data-active-tab="<value>"`, and the
  root container carries the same `data-active-tab`;
- each tab control carries `data-tab-value="<value>"` and its group
  (`data-tab-key="main"`), and the group's container carries the same
  `data-tab-group="main"`. Both markers are written by the hand-built tab list,
  which is the **only** one this page renders under either renderer (g-063's
  third real-machine round removed the official `SegmentedTabs` branch and the
  `display: contents` wrapper that used to carry the group marker for it — §13.4
  Revision 49);
- the first-level bar's two decorations are machine-readable too (Revision 51,
  g-070): the selected tab carries `data-role="tab-indicator"` with
  `data-tab-indicator="<value>"` (the 2px underline), 「我的预设」carries
  `data-role="tab-count"` when — and only when — the library's size is actually
  known, and 「高级」carries `data-role="tab-update-dot"` when a newer release is
  on offer (independent of the banner's dismissal). All three live **inside** the
  tab buttons, so the tablist's own markers are untouched;
- exactly **one** tab panel is rendered: `data-region="tab-panel"` with
  `data-tab-value="<value>"`. Switching a tab renders that tab's panel and no
  other tab's top-level regions. In particular the export/import actions
  (`data-action="export"` / `"import-preview"` / `"import-apply"`, the
  `data-role="import-file"` input and the whole `data-region="transfer"` block)
  exist **only** in the `backup` panel, the log's own regions
  (`data-region="history"`, `"history-list"`) exist **only** in the `history`
  panel, and the preset catalogue (`data-region="presets"`, its list, and the two
  dialogs of §20.9) exists **only** in the `presets` panel.
- the tabs other than「我的 Prompt」render **no scope surface of the page's**
  (Revision 52 / R4): the one-line read-only statement of the page scope that
  g-071 first gave them was **withdrawn** after the owner's real-machine review,
  because each of those tabs has its own scope semantics — 「提示词总览」will get
  its own switcher, 「备份与恢复」should export the whole configuration, 「高级」is
  not scope-dependent, and 「我的预设」is not tied to this scope either.
  **Revision 55 (g-073) is that decoupling**, and it is asserted by direct marker
  rather than by structure: in `presets` / `overview` / `backup` / `advanced`
  (and `history`) the tree holds **zero** nodes with `data-region="session"`,
  `data-region="scope-summary"` or `data-action="scope-toggle"` — the page scope
  is drawn in「我的 Prompt」and nowhere else. What those tabs have instead is
  stated where it belongs: 「提示词总览」carries its own by-workspace, per-session
  switcher (§13.2), 「高级」carries its own workspace selector (§13.4),
  「备份与恢复」exports the whole configuration (§10, Revision 53) and is read
  without a page scope (§13.3a), 「我的预设」is read without one too (§20), and
  「版本历史」has had its own since Revision 19 (§13.3, §13.7). The model is
  summarised in §13.10.

**Revision 29 (the client half ships as an entry plus chunks — internal
structure only).** Nothing above changes: the same tabs, the same order, the
same markers, the same interaction, the same copy. What changes is *where the
bytes live* and *when they arrive*:

- `client.js` is the entry (the `load({id, factory})` registration, the page's
  state machine, the fingerprint) and one or more `client.*.js` **chunks** sit
  beside it as flat siblings; the module loader serves them on demand
  (`require.async('./client.history.js')`), so a tab that is never opened costs
  nothing. The first one is 「版本历史」: its renderer moved into
  `client.history.js`, mounted through `React.lazy` + `React.Suspense`;
- the chunk is a **DAG edge, never a cycle**: the entry asks for the chunk
  asynchronously, and the chunk asks the entry for the page's shared facilities
  through `require('dsh-prompt-setting')` (one `React`, one `createElement`, one
  token table — the chunk holds no copy);
- **while the chunk is in flight** the tab renders a sized placeholder
  (`data-region="history-chunk-loading"`) rather than an empty panel: "no history
  recorded" and "not loaded yet" must not look the same;
- **if the chunk cannot be loaded** (a 404, an entry missing from the published
  `files`, an offline host) the tab renders a readable card
  (`data-region="chunk-failure"`, `data-chunk="client.history.js"`,
  `data-chunk-state="error"`, carrying the file name and the reason) instead of
  throwing: a failed chunk is one tab's problem, and the rest of the page — the
  other four tabs included — keeps rendering. `React.lazy` would otherwise
  re-throw during render and take the whole settings subtree down;
- **the stamp covers the chunks** (§14.3, §14.4), because the entry's own digest
  cannot see them;
- `data-build-loaded` (§14.3) is the machine-readable answer to "which chunks has
  this tab really run", and it updates the moment a chunk arrives;
- **the chunk manifest is checked on the publish path too**: `scripts/prepare.mjs`
  fails a checkout whose `client.js` `CHUNK_STAMPS` no longer matches the chunk
  files — a manifest that lies is a fingerprint that cannot be trusted, and
  "edited a chunk, forgot `--write`" is the mistake this mechanism invites
  (`node scripts/client-chunks.mjs --write` repairs it).

The one visible cost is the loading placeholder on a cold open of a chunked tab;
the one development-time caveat is §14.5's chunk-rev binding, recorded in
`NOTES.md` as well.

**Revision 30 (g-046: the remaining three tabs are chunks too — internal
structure only).** Revision 29 built the mechanism and moved one tab out; this
revision uses it for the rest of the tab surface. Nothing above changes again:
the same five tabs, the same order, the same markers, the same copy, the same
interaction.

- the entry now ships **four** flat siblings — `client.history.js`
  (「版本历史」), `client.overview.js` (「提示词总览」), `client.transfer.js`
  (「备份与恢复」) and `client.advanced.js` (「高级」) — each mounted through
  `React.lazy` + `React.Suspense` behind a `require.async('./client.<name>.js')`;
- **the first screen still fetches the entry alone.** 「我的 Prompt」 is the tab the
  settings page opens on, so its renderer stays in `client.js` **by design**: a
  chunk there would put a round trip in front of first-screen code and turn a
  failed fetch into a blank default tab. The other four tabs — the three above,
  plus history — are only ever reached by a click, which is exactly the case a
  lazy boundary is for;
- **while a chunk is in flight** the tab renders its own sized placeholder
  (`data-region="<tab>-chunk-loading"`), and **if it cannot be loaded** the same
  readable card as Revision 29 (`data-region="chunk-failure"`,
  `data-chunk="client.<name>.js"`) replaces **that tab alone**: the page and the
  other four tabs keep rendering, and `data-render-state` stays `ok`;
- `__internals.shared` grew by what those renderers call (constants, style tables,
  pure helpers). It is still **one instance per facility**: a chunk takes each name
  off `__internals.shared` under its own name, and `test/client.test.mjs` asserts
  both that every name it asks for is really exposed and that no chunk names or
  fetches another one — the split stays a DAG. That guard is mechanical but
  **shape-level**: every `shared.<name>` reference and every destructuring form is
  checked against the exposed keys, and no chunk may redefine an exposed name
  locally; a full free-variable analysis would need a parser this zero-dependency
  package does not have. The gap that leaves — a name referenced but never taken —
  is covered at run time, where an undeclared identifier throws (`NOTES.md` §123).
  **Revision 42** states the rule that keeps the surface from becoming a
  graveyard: a name is added only when ≥2 consumers ask for the same thing, and
  the name a merge retires (the label-only half of the two region-key families)
  is **gone** rather than kept as an alias — an alias would be a second spelling
  of one rule, which is the drift the surface exists to prevent;
- **Revision 43** adds the four **render facilities** the entry and the tab
  chunks draw with — `scrimStyle(zIndex)`, `errorLine({…})`,
  `emptyCard(marker, children)` and `monoTextBox({…})` — under the same rule
  (each has ≥2 consumers, and each difference the call sites really have is a
  required or explicit parameter rather than a default). The Revision 43 entry
  below lists, family by family, which differences were kept;
- **Revision 44** adds the dialog shell, the ghost-button families, the session
  row and the search comparison — `dialogCardStyle({…})`,
  `dialogTitleStyle({…})`, `dialogActionsStyle({…})`, `chipButtonStyle({…})`,
  `miniButtonStyle({…})`, `sessionRowStyle({…})`, `normalizeNeedle(query)` and
  `matchesNeedle(values, needle, {cached})` — under the same rule. It **keeps**
  five reviewed inconsistencies with their neighbours, each as an explicit
  argument rather than a default: converging them would be a visible change. The
  Revision 44 entry below lists them, family by family;
- **Revision 45** adds the in-session **assembly-status notice** (g-062, §21): one
  new route pair (`GET`/`PUT /prompt-setting/assembly-status`), one new
  `preferences.json` key (`assemblyNotice`, stated-only), and one new block at the
  top of the「我的 Prompt」panel (since **g-065** that block, and the read that
  feeds it, live at the top of「高级」instead — §21.5). It changes no existing route, no existing
  response field and no existing stored byte;
- **Revision 46** makes that notice **proactive** (g-062, §21.6): the same `GET`
  answers an incremental feed (`?since=<seq>`), and a resident `shell.overlay`
  entry renders the official `Toast` at each key node. Additive only — two new
  response fields on the read (`notifications`, and `seq` inside a notice), two
  new `counts` fields (`history`, `bootId`), two new page markers
  (`data-assembly-toast-seat` and, when the seat is not `ready`,
  `data-assembly-note="no-toast"`). No existing field changes meaning, no
  existing route changes shape, and no new runtime dependency or build step is
  introduced. On a Host without the `Toast` primitive, or without the
  `shell.overlay` slot, nothing is registered and the Revision 45 behaviour is
  exactly what remains — with the page saying so (review C4);
- the measured effect (see `NOTES.md` §123 for the migration record): `client.js`
  **9584 → 8575 lines / 456680 → 411979 bytes**, with `client.overview.js` 577,
  `client.transfer.js` 264 and `client.advanced.js` 502 lines now fetched on
  demand. The entry is still the larger file, and that is by construction rather
  than by leaving work undone: the state machine, the two dictionaries, the token
  table and the pure helpers are one **synchronous** body, and the default tab is
  first-screen code. `NOTES.md` §123 lists each block that stayed and the
  criterion that keeps it there.

**Revision 31 (g-047: the「查看范围」search box holds the user's query, never the
selection — client-half behaviour change).** One visible interaction fix; no
route, no query parameter, no stored byte, no marker and no copy key changes.

- **Selecting a session no longer rewrites the search box.** `pickSession` (a row
  click), `useCurrent` (the pinned 「当前会话」 entry) and the Enter branch over a
  highlighted row used to write the readable title into it
  (`setSessionQuery(sessionLabelOf(...))`, self-described as *"the box reflects the
  selection"*). All three writes are gone: the box keeps **exactly what the user
  typed**, so the list keeps being narrowed by the user's own words. The three
  「当前选中」 displays remain the whole answer to "which scope am I in" —
  `data-role="scope-summary-label"`, the `data-role="session-current"` line and
  the pinned entry's selected state (§13.7) — and none of them is weakened;
- **the placeholder is copy again, not a status field.** It is `sessionSearch` in
  every state; the `sessionCurrentLabel`-filled placeholder is retired along with
  the writes above;
- **the knock-on bug goes with them.** That value participates in
  `filterSessions(...)` and, when no row matches, in the「按该 id 查看」branch
  (Revision 3's `useTypedId`): a polluted box meant a **title could be read as a
  session id**. The user's own query is now the only thing that reaches either;
- **`useGlobal` is deliberately untouched.** The「全局」entry still clears the
  query — "back to the global scope" means dropping the filter — and so does
  `Esc`; only the *selection* paths lost their write;
- **the history scope (§13.3) was checked and does not share the defect**: its
  picker writes no label into its box (`data-role="history-scope-search"`, whose
  placeholder is the fixed `histScopeSearch`), and `setHistoryScope` only clears
  it while collapsing the picker. Nothing there changed.

**Revision 32 (g-050: an operation that changes the stored text reconciles the
editor's draft — client-half behaviour change).** No route, query parameter,
stored byte or marker changes; one new copy key (`mineDraftKept`) is added to
both dictionaries.

- **the editor can no longer show text the layer no longer holds.** The box
  renders the draft while one exists, so a rollback, a whole-layer reset and an
  applied import used to leave it showing the pre-operation text while the host,
  the log and the prompt assembly had all moved on — the operation read as
  «nothing happened». All three now call one reconciliation helper (§13.1);
- **only a draft that holds nothing new is dropped.** A draft equal to the stored
  text *before* the operation is discarded, and the editor follows the new value;
  a draft that differs is unsaved work and survives, with `mineDraftKept`
  appended to the success notice. §15.4's「no path clears what the user typed」is
  exactly this second case, and is why the two branches differ;
- **`clearLegacy` (`legacy=true`) is deliberately unchanged**: it keeps the
  reserved section (§12.2), so this panel's text cannot change under the editor;
- **`data-mine-state` follows the reconciliation**: dropping the draft returns the
  panel to the stored value's own state, while keeping it leaves the panel
  `dirty` — which is what「取消」(§13.1) is offered for.

**Revision 33 (g-054: the layer editor reads that layer's own list — client-half
behaviour change; no route, field or stored byte changes).** `GET /overrides`
answers with the same fields as before (§3); what changes is which of them
§13.1 names as the read source.

- **the box showed another layer's absence as this layer's emptiness.** The
  reserved text for the selected layer was read out of `merged.overrides`, which
  deduplicates by section name across layers (workspace wins). Whenever the
  workspace layer held a same-named entry, the user layer's entry was not in that
  list at all, so the user-layer box rendered as 「未配置」 — while the user file,
  its history and its rollback all held the text. Saving the box then wrote what
  the box showed, which is how a saved prompt could read back as lost;
- **the read source is now the layer's own view** (`user.overrides` /
  `workspace.overrides`, §3), so each layer's box describes that layer's file.
  `merged` remains the assembly's list (§3) and its meaning is unchanged:
  `mergeLayers`' precedence, the interpolation merge and every assembly result
  are untouched;
- **no wire change**: `GET /overrides` keeps its fields and their meanings; the
  fix is which list the client reads. The `null` / `""` distinction is kept **in
  what the reader returns**: an absent entry is `null`, an entry with empty text
  is `''`. What the panel renders for those two is unchanged — both read as
  「未配置」, as before this revision (and as §13.1 states below).

**Revision 34 (g-056: the editor's draft belongs to the write target, not to the
view — client-half behaviour change).** No route, query parameter, stored byte or
existing marker changes; four copy keys are added to both dictionaries
(`mineDraftScope`, `mineDraftElsewhere`, `mineDraftElsewhereDrop`,
`mineSaveBlockedDraftElsewhere`) and three markers are added to the panel
(`data-mine-text-source` on the box, `data-mine-draft-scope` on the line naming
the draft's owner, and `data-warning="mine-draft-elsewhere"` carrying
`data-mine-draft-scope` / `data-mine-draft-chars` with
`data-action="mine-drop-foreign-draft"` /
`data-mine-drop-scope` on the warning and its button).

- **the draft key is the file a save lands in** (§4.2). The old key was
  `layer|session`, so any「查看范围」change — session data arriving, a row being
  picked, 「全局」 being chosen — missed the key, the box silently fell back to
  that target's stored text (usually `""`), and a save then wrote that empty
  string while reporting success. The key is now `user` (the session never
  chooses that file: `targetFor('user', …)` ignores it) and
  `workspace|<workspace root>` (the resolved root, falling back to the session id
  only when no listed workspace owns that session — a narrower identity, never a
  different file);
- **the drafts are one entry per target, and only *unsaved* work is reported.**
  Typing in one target never replaces another target's draft, and every local
  reset — 「取消」, 「恢复默认」, the g-050 reconciliation and「放弃那份草稿」 —
  removes the draft of exactly one target. A draft of another target counts as
  unsaved work only when its text differs from (a) what this save would write,
  (b) what this page last **wrote** to that target (§13.1 keeps a draft after a
  save, so a successful save followed by a layer or scope switch is not a
  warning), and (c) that target's own stored text, read from the layer's own view
  (`payload[layer].overrides`, never `merged`). When that target is a workspace
  this request never read, (b) and (c) cannot be decided: the draft is reported —
  warning about text that may already be saved is the tolerable error, silently
  overwriting it is not;
- **a draft that belongs to another target is stated, and blocks the save.** The
  box reports which side it is showing (`data-mine-text-source="draft" |
  "stored"`) and, while showing a draft, which scope that draft belongs to
  (`data-mine-draft-scope`; read from the draft, never from the current view, so
  changing the view cannot make the box look like it owns what it just moved
  away from). While the reader has unsaved text in **another** target,
  `data-warning="mine-draft-elsewhere"` names that scope and its character count,
  and 「保存」 sends **no request at all**, with the notice carrying
  `mineSaveBlockedDraftElsewhere`. The way out is explicit and local:
  `data-action="mine-drop-foreign-draft"` (with `data-mine-drop-scope`)
  discards that one draft, or the reader switches back to the scope that holds
  it — where the text is still waiting;
- **「取消」 keeps its meaning** (§13.1, g-027): it drops the draft of the target
  being shown, writes nothing, and is still offered only while the panel is
  `dirty`;
- **Revision 32 (g-050) is unchanged**: an operation that changes the stored text
  still reconciles the draft by A's rule — equal to the stored text ⇒ follow the
  new value, different ⇒ keep it and say `mineDraftKept`.

**Revision 35 (g-057: a blank reserved section in one layer states nothing —
host-half behaviour change; no wire, storage, field or interpolation change).**
The reserved section `prompt-setting:custom-prompt` now merges across layers by
*statedness* instead of by "the entry exists". `GET /overrides`, the stored
files, the response fields and their meanings are all unchanged; what changes is
**which of two same-named reserved entries the assembly applies** when one of
them carries no text.

- **what was wrong.** `mergeLayers` deduplicated by name alone, so a workspace
  entry `{name: "prompt-setting:custom-prompt", action: "replace", text: ""}`
  replaced the user layer's entry wholesale. The merged list then held one blank
  entry, the assembly wrote `""` into the reserved section, and the user layer's
  real text (384 characters on the machine where this was found) never reached a
  prompt in that workspace — with no notice anywhere, because "an entry exists"
  read as "this layer has decided";
- **the rule.** While resolving the reserved section, a layer whose
  `prompt-setting:custom-prompt` entry is a `replace` with **no text** counts as
  **that layer stating nothing** for this one section, and does not take part in
  the section's value. The 口径 (the exact test, matching `statesNoReservedText`
  in `core/overrides.js`) is: the name is exactly the reserved one; the action is
  exactly `replace`; and the text is `undefined`, `null`, a missing field, or a
  **string** whose `trim()` is empty — so `""`, `"   "` and `"\n\t"` are all
  emptiness, and a value that only differs by surrounding whitespace cannot blank
  a layer by accident. The trim test is applied to strings only, exactly as
  implemented: a `text` that is neither a string nor `null`/`undefined` (a
  hand-edited `text: 5`, say) is **not** read as emptiness — it is left alone
  and reaches the section as the value it is, which keeps this rule from quietly
  widening into "any unusable value means unstated";
- **the consequences.** User layer non-empty + workspace layer blank ⇒ the user
  text is what the assembly applies (`layer: "user"`); user blank + workspace
  non-empty ⇒ the workspace text, as before; **both blank ⇒ the section is not in
  the merged list at all**, so nothing is applied to it and it keeps the empty
  text it was registered with (§15.2's "zero contribution" is preserved; an
  unconfigured install and a two-blank install stay byte-identical). Layer
  precedence, the entry's position in the list and the interpolation merge are
  untouched: a non-empty workspace text still overrides a non-empty user text;
- **reserved section only.** Every other section keeps the older semantics, in
  which `action: "replace"` with `text: ""` is an **explicit instruction to blank
  that section** — that capability is a feature, not an accident, and it is
  asserted in `test/overrides.test.mjs` so a later change cannot widen this rule
  by accident. `action: "hide"` is likewise an explicit declaration (it carries
  no `text` at all by validation) and keeps hiding the section, in either layer:
  the new rule applies to a blank **`replace`** and to nothing else. An `append`
  of the reserved name is refused by the write face (§4.1, §12.1) and is not
  re-interpreted here;
- **where it is implemented.** One predicate in `core/overrides.js`
  (`statesNoReservedText`), applied while each layer is assembled into its tagged
  list, so it behaves identically whether one layer is present or two. Every
  caller of `mergeLayers` therefore gets the new semantics with no per-call-site
  code: `resolvedFor` (the real turn, §15.1), the snapshot probe (§11.3), and
  `GET /overrides`'s `merged` (§3);
- **no wire change.** No route, query parameter, response field, config key,
  stored byte or marker is added, removed or re-typed. `merged` follows the new
  rule **because it is defined as the list the assembly applies** (§3) — that is
  the field doing its job, not a new field. Each layer's own view keeps showing
  what that layer's file stores, blank entry included (§13.1, g-054), and the
  write face keeps storing what the user typed (g-056). `reservedTextOf`'s
  per-layer read is untouched.

**Revision 36 (g-058: the reserved「我的 Prompt」section gains a second mode —
「叠加」/stack; host-half behaviour change, one narrow widening of the write face,
and one client control).**
The reserved section `prompt-setting:custom-prompt` now carries an **explicit
mode** in each layer: `replace` (覆盖 — this layer's text is the section's text,
the behaviour every earlier revision had) or `append` (叠加 — this layer's text is
stacked after the other layer's). Nothing else in the pipeline moves: the merged
list keeps naming **one** reserved section, `applyOverrides` sees the `replace` it
always saw, and no other section's `append` changes meaning.

- **what was wrong.** Two layers that both hold the reserved section produced
  **one** of them in the prompt, because `mergeLayers` deduplicated by name
  (workspace wins, §3). On the machine where this was found the user layer held
  343 characters of language/identity rules and the workspace layer 39 characters
  of status reminder, and only the 39 reached the model — with no way to ask for
  both. Revision 35 fixed the *blank* half of that problem; Revision 36 fixes the
  *non-blank* half;
- **the representation.** The stored word is the entry's existing `action` field,
  and for this one name it says what the layer does with the **other layer's**
  text rather than what the pipeline does with a section:

  | `action` | mode | meaning for the reserved section |
  | --- | --- | --- |
  | `replace` | 覆盖 | this layer's text is the section's text (default; unchanged) |
  | `append` | 叠加 | this layer's text is stacked after the other layer's |

  A **separate field was rejected**: it would have to be merged, validated,
  exported, imported and shown beside an `action` that already spells "what this
  entry does with its target" — two fields encoding one enum. Reusing
  `applyOverrides`' own `append` semantics was rejected as well: there `append`
  means "insert a NEW section at `order`" (§5.1) and a name that is already
  registered is skipped as `name-already-present`, so it can never join two texts;
- **where the stack is built.** `mergeLayers` (`core/overrides.js`, one helper:
  `resolveReservedSection`) resolves the two layers into the single entry the rest
  of the pipeline sees. With an upper `append` and two non-empty halves that entry
  is `{name, action: "replace", text: <lower> + "\n\n" + <upper>, layer:
  "workspace"}`. Each layer's file keeps the word the panel wrote for it; nothing
  ever rewrites one file from the other;
- **order and separator.** The user layer is the lower one and the workspace layer
  the upper one — fixed by §5.2, never by which layer the user happened to be
  editing. Two non-empty halves are joined by **exactly one blank line**
  (`"\n\n"`, exported as `RESERVED_STACK_SEPARATOR`), the same separator the
  shipped renderer puts between two sections. One empty half inserts nothing: no
  leading, trailing or doubled blank line. A `hide` below contributes no text and
  does not veto the upper stack; a `hide` above still wins outright (Revision 35);
- **emptiness stays Revision 35's rule.** A blank reserved entry states nothing,
  and Revision 36 widens that 口径 from `replace` to `replace` **or** `append` for
  this one name: an `append` with no text would otherwise contribute an empty half
  plus a separator, i.e. a blank line nobody asked for. The spellings are
  unchanged (`""`, `"   "`, `"\n\t"`, `null`, `undefined`, a missing field — the
  trim test still applies to strings only). A user-layer `append` has no layer
  under it and is flattened to `replace`; a hand-edited `order` on the reserved
  stack is dropped rather than smuggled into the resolved list;
- **the write face (§4.1, §15.5).** `PUT /prompt-setting/overrides` accepts
  `action: "append"` for the reserved name, which is what makes the mode
  persistable per layer. Two rules are unchanged and one is added: the name wall
  (`403 write-locked`), the action wall (`400 unsupported-action` for anything
  other than the two actions — `hide` is still refused, the panel has no control
  for it), and `400 unexpected-order`, because the reserved `append` is a stack
  and not a target index;
- **no wire change beyond that.** No route, query parameter, response field or
  config key is added: the mode **is** the entry's existing `action` field, which
  `GET /overrides` already reports per layer and `merged` already resolves.
  Export and import carry it because they carry overrides whole, and a history
  rollback restores it because a snapshot already records `{name, action}`. Each
  layer's own file still stores exactly what the panel sent for **that** layer —
  asserted byte-for-byte in `test/route.test.mjs` around every write path
  (save, mode switch, 「恢复默认」, import, rollback);
- **client surface (§13.1).** One control: `data-region="mine-mode"`, with
  `data-action="mine-mode"` buttons carrying `data-mine-mode-choice`
  (`replace` | `append`) and `data-mine-mode-active`; the region reports the mode
  on screen (`data-mine-mode`) and the one the file stores
  (`data-mine-mode-stored`, `none` when the layer holds no entry). It edits **this
  write target's** draft (g-056) — the draft carries the mode beside the text —
  and it is not a second scope entrance (g-055);
- **where it is implemented.** `core/overrides.js` (the resolver and the widened
  emptiness predicate), `core/custom.js` (`RESERVED_WRITABLE_ACTIONS`) and
  `client.js` (the control, the draft field, the save body). `index.js` stores the
  word and resolves nothing: the stack is built once, in the merge kernel.

---

**Revision 37 (g-060: the preset library — a user's own catalogue of texts for
the reserved section, five routes, and a sixth first-level tab).**
A **preset** is a named `{action, text}` pair for `prompt-setting:custom-prompt`
(§13.1). The user keeps a library of them and **applies** one to a **workspace**:
the workspace layer's reserved entry becomes the preset's, and「取消应用」puts that
layer back to exactly what it held before. Five routes are added (§1, §20), the
schema of nothing else moves, and the assembly path gains no read.

- **why a third file.** The library lives in
  `<DSH_HOME>/prompt-setting/presets.json`, its own document read and written by
  its own routes. Folding it into `overrides.json` was rejected because that file
  is inside the history / snapshot schemas (§8, §2), and a preset is none of those
  things — it is the machine owner's catalogue, not one layer's override.
  *(Revision 37–52 also rejected carrying it in the **export document**, on the
  ground that「a backup is portable and a catalogue is not」; **Revision 53
  (g-074) reversed that half** — the export carries the library as its own
  top-level `presets` field and an import replaces `presets.json` from it. The
  catalogue is still never folded into a layer, and the replacement is explicit
  rather than silent (`presets.changed`, §10, §11.7). The third file stays for
  the reason above, not for that one.)*
- **applying reuses the one write face.** `POST /presets/apply` resolves the
  workspace exactly as `PUT /overrides` does (`targetFor` + `writableConfig`),
  rebuilds the layer with the reserved entry upserted, validates it with
  `validateConfig`, and writes it with the same atomic `writeConfig` +
  `cacheWritten` pair. No second write path exists, the layer's other entries and
  its `interpolateCustom` switch are carried across untouched, and a refusal at
  any step before the write leaves every file byte-identical. **A preset carries
  no `action` outside `replace` / `append`**: `hide` is not a preset (§15.5,
  Revision 36), and a preset never carries `order`;
- **cancelling restores content, not a version.** The record stores the snapshot
  `before` the application took from the config that request had just read:
  `null` when the layer held no reserved entry at all, otherwise its
  `{action, text}`. `POST /presets/unapply` writes that value back through the
  same path — a `null` snapshot removes the entry, a non-null one restores
  `action`/`text` — and drops the record. It is deliberately **not** a history
  rollback: a rollback walks a log and can restore a version the user never had
  here, while this route restores the one value the application overwrote. The
  workspace layer's other entries, its switch, the user layer and every other
  workspace are untouched (§20.6);
- **deleting an applied preset changes no layer.** The record survives, the
  workspace keeps the text it was given, and `GET /presets` reports the record as
  an `orphan` (`presetName: null`) —「来源已删除」in the page. Rewriting a
  workspace the request never named would be a write nothing asked for, and
  silently dropping the record would lose the snapshot the user still needs;
- **what this revision deliberately does not do.** No preset travels in
  `GET /export` (the document's fields are unchanged, §20.8) *(**superseded by
  Revision 53 (g-074)**: the library is now a top-level `presets` field of the
  export document — see §20.8)*, no preset is applied
  to more than one workspace per request, and the library keeps no version
  history — one record per workspace root, one level deep: applying a second
  preset replaces the first record, so「取消应用」goes back to the state before the
  **latest** application (§20.5);
- **client surface (§13.1, §20.9).** A sixth first-level tab「预设」sits directly
  after「我的 Prompt」, in the on-demand chunk `client.presets.js`. It lists the
  presets, creates/edits/deletes them, offers「从当前文本另存为预设」, applies one to
  a workspace chosen by that workspace's session, cancels an application, and
  shows each workspace's applied state (including the orphan marker). The tab is
  a catalogue view plus two layer actions — it is **not** a second text editor for
  the reserved section, and it never writes a layer from the catalogue routes;
- **where it is implemented.** `core/presets.js` (pure: validation,
  normalization, the apply/unapply decisions), `core/store.js`
  (`userPresetsPath` / `readPresets` / `writePresets`, atomic write),
  `index.js` (the five route adapters), `client.js` + `client.presets.js` (the
  tab and its chunk), `CONTRACT.md` §1/§20 and `test/presets.test.mjs`.

---

**Revision 38 (g-060 review R3: the preset tab becomes dialog-based).**
Client-half only: **no route, no query parameter, no response field and no stored
byte changes** — §20.2–§20.7 keep their shapes exactly, and both layer writes still
go through `POST /presets/apply` / `POST /presets/unapply` with the same bodies.
What changes is *where* the tab's two writes are made, and what the page promises
while a draft is unsaved.

- **the catalogue is the tab.** The inline editor form and the bottom workspace
  picker are gone from the tab body (§20.9): it is now a heading, a state line and
  one row per preset — mode tag, text preview, and 「编辑」/「删除」/「应用到工作区」
  — plus the two entrances beside the list heading (`preset-new`,
  `preset-save-as-current`).
- **two overlays.** Creating/editing happens in `preset-editor-dialog`, the layer
  action in `preset-apply-dialog`, both laid out like the page's existing
  `renderRegionDialog` (a scrim plus a card, `role="dialog"`,
  `aria-modal="true"`). A refusal is rendered **inside** the open dialog on its own
  marked line and never through the page-level notice (which would sit behind the
  scrim), a failure never closes the dialog, and closing is always an explicit
  act.
- **an unsaved draft is never discarded silently.** While the editor's draft
  differs from what the library holds, the dialog states it
  (`data-role="preset-dialog-dirty"`) and its close control is labelled
  「放弃修改」/「Discard changes」 — the act that throws work away is named as such,
  and it carries `data-preset-dirty`.
- **the apply dialog applies the stored version.** It is opened from **one row**
  and names that row's preset (`data-preset-dialog-preset`), and it says in words
  that the library's stored text is what gets written. Revision 37's "an unsaved
  edit disables「应用」" was a consequence of both surfaces living on one screen;
  with the draft in a different dialog the block is no longer needed, and the
  invariant it protected is kept by the two facts above instead — the draft cannot
  reach a layer write, and it cannot vanish unannounced.
- **client-only, and pinned by `test/client.test.mjs`**: the tab's order and
  on-demand chunk, the row entrances, the editor dialog's fields and modes, a
  refused save staying inside the dialog, an empty name never becoming a round
  trip (zero requests), the dirty-close label and warning, the apply dialog's rows
  and both POST bodies, and both dictionaries.

---

**Revision 39 (g-060 review R4: 「叠加」 is a real stack, and the two destructive
acts ask first).** The owner's acceptance pass found three things — two
behaviour, one copy.

- **`append` stacks (host + policy; no wire shape changes).** `planApply`
  (`core/presets.js`) now composes the entry: `replace` is the preset's text as
  the section's text, `append` is *the layer's existing text + the stack
  separator + the preset's text* — the very `RESERVED_STACK_SEPARATOR` the
  two-layer stack uses (§13.1, Revision 36), inserted only when there was text to
  stack onto. The composition is **idempotent**: a text that already is the
  preset's, or already ends with `SEP` + it, is left untouched and the answer
  carries `alreadyApplied: true` — no layer write, no history record, and the
  page says「该预设已在此工作区生效」. Nothing else changes either: the library file
  is not written, and the `applied` record keeps the snapshot the **first**
  application took — review R5 found that overwriting it with the layer's current
  text turned「取消应用」into a no-op, which is exactly the promise the record exists
  to keep.
- **The snapshot keeps the mode.** `before` already recorded `{action, text}`;
  §20.6 now says in words that an `append` snapshot is restored as `append`,
  never flattened to `replace`.
- **The two destructive acts ask first, through the page's one confirmation
  overlay** (g-031's rule — `renderConfirm`, not a bespoke dialog): deleting a
  preset (`data-confirm-kind="preset-delete"`, whose question names it) and
  closing a **dirty** editor (`data-confirm-kind="preset-discard"`). A clean
  editor still closes on the spot: a confirmation for a no-op is noise.
- **Copy.** The first-level tab is 「我的预设」/「My presets」 (§13.0, §20.9).
- Nothing else moved: the five routes, their bodies, their codes and every stored
  byte keep their Revision 37/38 meanings.

---

**Revision 40 (g-060 review R6: one restore point per workspace, and the
confirmation is drawn above every tab dialog).**

- **one restore point per workspace (host half).** `planApply` no longer
  recomputes the record's `before` on every application: when a record already
  exists for that root, the new application keeps its snapshot and only updates
  `presetId` / `appliedAt` (§20.5).「取消应用」therefore restores the state before
  the **first** application. The owner's acceptance found that applying two
  presets in a row and then cancelling left the first preset in the layer, which
  is not what「取消应用」means. Revision 39's idempotent branch is untouched: it
  changes nothing at all, record included.
- **the confirmation sits above every tab dialog (client half).** The shared
  confirmation overlay is `zIndex: 1200`; the tab-owned dialogs (「自定义镜像源」,
  the history comparison modal and the two preset dialogs of §20.9) stay at
  `1000`. The ordering is now **stated** instead of inherited from tree order: at
  equal z-index the tab panel — appended after the confirmation card — covered the
  question completely on the「我的预设」tab, leaving it invisible and unanswerable.
- Nothing else moved: the five routes, their bodies, their codes, the library's
  shape and every stored byte keep their Revision 37–39 meanings.

---

**Revision 41 (g-060 review R7: one base plus an application stack per
workspace).** The owner's acceptance pass found that a single `before` snapshot
could only ever be all-or-nothing: applying two presets and then cancelling left
the first one in the layer, because one record described one application. The
record is now a **base plus a stack**, and「取消应用」is per application.

- **the record (§20.1).** `{workspaceRoot, base, stack[]}`: `base` is the reserved
  entry as it stood before the first application (`null` = there was none), and
  each link is `{presetId, appliedAt}` plus **the `{action, text}` it wrote** —
  that snapshot is what lets the text be recomposed, and one link cancelled, after
  its preset has been deleted. One record per root; an empty stack is not a record.
- **the text is always a recomposition** of `base` plus the links, joined by
  `RESERVED_STACK_SEPARATOR` (§20.5). Both routes recompute it rather than
  appending to (or subtracting from) the layer's current bytes, which is what makes
  cancelling one application possible at all — and it means a hand edit made
  between two applications is overwritten. Stated, not hidden.
- **apply is idempotent per link** (§20.5): a preset already on the stack is not
  pushed twice, and that request writes no layer, no history and no library file.
- **unapply names its target** (§20.6): `{session, presetId}`; a workspace with no
  record, or a preset that is not on its stack, is `404 not-applied`.
- **`GET /presets` answers the stack** (§20.2): `applied[].stack` carries every
  application in order, each with `presetName` / `orphan`, so a page can list them.
- **the client renders it** (§20.9): every workspace row lists its applications,
  each with its own「取消」, and「应用」is `disabled` for a preset already on that
  stack.
- **old records migrate** (§20.1): a Revision 37–40 record is read as a one-link
  stack, its `before` becoming `base`.
- Nothing else moved: the five routes, their codes, the export/import/history
  schemas and every byte of a layer file keep their Revision 37–40 meanings.

**Revision 42 (g-061 batch 1: the mechanical reuses — internal structure only).**
Four duplicates the g-061 inventory card named are each one implementation now.
No route, no query parameter, no stored byte, no marker and no copy key changes:
the tab trees, their interaction and their markers are the ones Revisions 29–41
already describe.

- **one props adapter for the five tab chunks.** `renderChunkTab` mounts a chunk's
  default export as `h(Component, { t, m, a })`, and each chunk's export unpacked
  that object back into its renderer's three positional arguments — five copies of
  the same one-liner under five function names. The unpacking is now
  `__internals.shared.chunkTab(render, name)`; the component keeps its own `name`
  (`HistoryTab`, `OverviewTab`, …), so what React reports is unchanged. It does
  **not** replace `renderChunkTab`: that one still builds the `Suspense` boundary
  and the「chunk unavailable」card, and takes the lazy component — the two are the
  two halves of one mount, and only the halves with ≥2 copies were merged;
- **one region-key rule for the two families.** The「查看范围」label
  (`updateRegionCn` …) and its one-line note (`updateRegionCnNote` …) were two
  local ternaries of the same shape; both are `shared.regionKey(id, family)` now
  (`family: ''` / `'Note'`), so the unknown-id fallback to「默认」is one rule in
  both families. `regionLabelKey` is **gone** from the surface — a label-only name
  would be a second spelling of it;
- **`importStatusLabel` stays local, and says why.** Same *kind* of helper, not
  the same shape: four members whose key suffix varies while the prefix is fixed
  (`importStatusAdded` …), one of which doubles as the fallback, and its result is
  the translated string rather than a key. Folding it into `regionKey` would need
  a member-table abstraction whose only variation is one consumer's — the batch's
  rule is ≥2 consumers of the *same* shape, and it holds for this one;
- **one workspace derivation, two published shapes.** The version-history scope
  selector (§13.3, g-038) and the preset layer picker (§20.9, g-060) each derived
  one row per workspace — same seat, same「first session id, title or directory
  name」rule, same session-catalog fallback — written twice. It is
  `workspaceRows(wsSeat, seat, {withRoot})` now: the selector reads
  `{value, label, workspaceId, sessionIds}`, the picker reads
  `{session, root, label}`. Both published shapes, both empty-value shapes
  (`{mode: 'none', options: []}` versus `[]`), the fields' names and the `root`
  null-versus-path rule are exactly what they were — only the derivation moved;
- **the guards moved with it.** `test/client.test.mjs` asserts the merged
  behaviours (the six keys of the two families, the unknown-id fallback in both,
  the adapter's name and argument order, both workspace shapes and both
  fallbacks) and, mechanically, that no chunk keeps a local copy of any of it: no
  `updateRegion…` literal, no `regionNoteKey`, no local props adapter, and no
  inlined `'ovWorkspace'` ternary in `client.advanced.js`. `CHUNK_STAMPS` was
  recomputed with `scripts/client-chunks.mjs --write`.

**Revision 43 (g-061 batch 2: the four style families — internal structure only).**
The second batch of the g-061 inventory card folds four duplicated render
facilities into the shared surface (`__internals.shared`). No route, no query
parameter, no stored byte, no marker and no copy key changes: every `data-*`
marker, every font size, every layer and every box measurement is the value it
already was, and `test/client.test.mjs` asserts each of them point by point.

- **one scrim, four dialogs.** `renderConfirm` (the entry), `renderRegionDialog`
  (the entry), the preset dialogs' `OVERLAY_STYLE` (`client.presets.js`) and
  `modalShell` (`client.history.js`) each spelled out the same full-screen
  backdrop. It is `scrimStyle(zIndex)` now, and the layer is a **required**
  argument with no default: `renderConfirm` passes **1200** — the confirmation
  is raised on top of every tab-owned dialog (review R6), and that ordering is
  asserted against the rendered overlay — while the other three pass 1000. A
  default would be exactly the way a forgotten argument becomes a silent
  restack, so `scrimStyle(undefined).zIndex` is asserted to be `undefined`;
- **one error line, three call sites.** The「自定义」dialog's
  `data-role="region-error"` line, the preset dialog's
  `data-role="preset-dialog-error"` line and the render-failure card's
  paragraph were the same red line written three times. It is
  `errorLine({tag, role, probe, code, text, fontSize, wrap, margin})` now, with
  every difference stated by the caller: the tag (`div` / `p`), the probe
  marker (`data-region-error` / `data-preset-dialog-error` / none), the
  paragraph reset (`margin: 0` on the failure card only), the break
  (`wordBreak: 'break-word'` on the preset line and the failure card only), the
  font size (13 at all three today — a fact asserted, not a default hidden in
  the factory) and the text in front of the host's message (none /
  `presetFailed` / `renderErrorLabel`). `client.presets.js` keeps its
  `dialogError(t, m)` adapter — reading `m.presetStatus` is that chunk's own
  business — but it builds the element with the shared factory;
- **one carded empty state, and two that stay apart.** `client.advanced.js`'s
  override list and `client.overview.js`'s section list both rendered
  `div[data-empty="…"]` under `cardStyle`; that container is
  `emptyCard(marker, children)`. The other two empty states are deliberately
  **not** merged, because they are a different shape rather than a different
  string: 「版本历史」prints one `metaStyle` line in a `div[data-empty]` with no
  card at all, and「我的预设」prints a bare `p[data-region="presets-empty"]`
  with `margin: 0` in front of `metaStyle`. Merging either would add a box the
  reader does not have today or restate a marker family that means something
  else. The tests assert the two that moved **and** the two that stayed, so a
  later batch cannot quietly "finish" the job by changing what the page looks
  like;
- **one pre-wrap text box, five boxes.** The history preview's box, the three
  overview boxes (the expanded section body, the full text, the diff detail)
  and the preset preview shared a typesetting skeleton — `margin: 0`, 12px,
  `white-space: pre-wrap` and `word-break: break-word` — and nothing else. It is
  `monoTextBox({maxHeight, mono, border, padding, radius, lineHeight, color,
  scroll})`, and every one of those is an explicit argument with no default,
  because every one of them really differs: `maxHeight` 200 / 220 / 320 / 460,
  `padding` `'4px 6px'` / `'6px 8px'` / `'8px 10px'` / `'10px 12px'`, `radius` 6
  or 8, `border` `borderL1` / `borderL2` / none, `lineHeight` only where the
  text is read line by line, `color` only where the box is not the primary
  reading surface, and `scroll` as `'overflow'` or `'overflowY'` (the history
  box scrolls on one axis only). The font family is the one **three-state**
  parameter, because「states none」is a state the page really has: `mono: true`
  writes the theme's stack (the three overview boxes), `mono: false` writes
  `inherit` (the preset preview, which follows the page font on purpose), and
  **omitting it writes no `fontFamily` key at all** — the history preview's box
  has never named a family, and its pre element takes the browser's own default. A
  two-state parameter would have moved that box onto the theme's stack, which is
  a visible change this batch may not make. The diff-op row keeps only its two
  break rules: it is a line of text, not a box;
- **the guards moved with it.** `test/client.test.mjs` asserts the four
  factories field for field (including the negative: no argument, no value), the
  call-site count of each name, and that no chunk keeps a local copy — no
  `zIndex` literal, no copied `rgba(0, 0, 0, 0.45)` backdrop, no `fontFamily:`
  decision of its own — plus the rendered style of the confirmation overlay
  (1200), the region dialog's error line, both carded empty states, all three
  overview boxes, the preset preview and the history preview's two boxes (which
  are asserted to carry **no** `fontFamily` key). `CHUNK_STAMPS` was recomputed
  with `scripts/client-chunks.mjs --write`.

**Revision 44 (g-061 batch 3: the dialog shell, the ghost buttons, the session
row and the search — internal structure only).** The third batch of the g-061
inventory card folds the last five duplicated families into
`__internals.shared`. No route, no query parameter, no stored byte, no marker, no
ARIA attribute and no copy key changes: every `data-*` value, every `role` and
`aria-*`, every font size, every padding, every radius and every measurement the
page draws is the value it already was, and `test/client.test.mjs` asserts each of
them point by point.

**This revision repairs no drift, on purpose.** Five values in these families
disagree with their neighbours — the preset dialogs' `maxWidth` **520** against
the region dialog's 480, their `overflow: 'auto'` against the other dialogs'
`overflowY: 'auto'`, the region dialog's **missing** `maxHeight` and `overflow`,
the history pager's `padding: '2px 10px'` against its family's `'2px 8px'`, and
the preset titles' **15** against the confirmation's 14. All five were reviewed,
and the decision is to keep every one of them: converging them would change what
the page looks like, and this batch may not. Each is now an **explicit argument
at its own call site**, which is also what keeps a later「cleanup」from happening
by accident — the tests assert the values rather than the family's agreement.

- **one dialog card, four call sites.** `renderConfirm` and `renderRegionDialog`
  (the entry), the preset dialogs' `DIALOG_STYLE` (`client.presets.js`) and
  `modalShell` (`client.history.js`) each spelled out the same box under
  `cardStyle`. It is `dialogCardStyle({width, maxWidth, maxHeight, height,
  overflow, gap, position})` now, and every one of those is stated by the caller:
  the width (`'100%'` on three, `min(1040px, 92vw)` on the history modal), the
  `maxWidth` (480 / 480 / **520** / `'92vw'`), the height and maxHeight (the
  history modal states both as `min(82vh, 900px)`; the confirmation and the preset
  dialogs state `maxHeight: '80vh'`; the「自定义」dialog states **neither**), the
  `gap` (10 on three, and **none** on the confirmation — its grouping is the
  `marginTop` spacing §13.5 describes), the `position` (`'relative'` on the
  history modal alone, because its close button is anchored to that corner) and
  the `overflow`, which is the **property name** rather than a value, so
  `'overflowY'` and `'overflow'` stay two different declarations. The padding
  (`'16px 18px'`), the shadow (`0 12px 32px`) and the card's own stroke, surface
  and radius are the shell, because all four state them identically. The
  confirmation's `borderColor: stateWarn` stays its own and is declared after the
  factory, so that the warning is the stroke that wins;
- **one title line and one actions row.** `confirmTitleStyle` /
  `confirmActionsStyle` and the preset dialogs' `DIALOG_TITLE_STYLE` /
  `DIALOG_ACTIONS_STYLE` are `dialogTitleStyle({fontSize, tone, lineHeight})` and
  `dialogActionsStyle({align, divider, wrap})`. The confirmation's title is 14
  under the warning colour with a stated `lineHeight: 1.4`; the preset dialogs'
  is **15**, inherited, and states no line height. The confirmation's actions row
  carries the top divider §13.5 names (a 16px gap, a 12px inset, the L1 rule); the
  preset row is right-aligned and keeps its `flexWrap`, which its single button
  never needs but which is a declared value. **The「自定义」dialog keeps taking
  the confirmation's two constants**, so the two remain one binding and cannot
  drift apart; the history modal's head — a flex row holding a title beside an
  absolutely positioned close button — is a different shape and takes neither
  factory;
- **three ghost-button families, and the row family with them.**
  `chipButtonStyle({cursor, color, background, border})` is the pill (a 999
  radius, `'3px 10px'`): the hand-built `tabs()` control, the two pinned entries
  and the「使用这串 id」fallback. The unselected text colour really differs —
  `labelSecondary` on `tabs()`, `labelPrimary` on the other two — so it is an
  argument, and so are the selected fill and the stroke. (Revision 51 moved the
  first-level tab bar off `tabs()`, which is unchanged and still draws the chip
  family for its eight sub-group selectors — see §13.4.)
  `miniButtonStyle({padding, color, background, border, lineHeight, textAlign})`
  is the radius-6 tool-strip button:「显示更多」, the history row's side buttons,
  the pager, the overview's expand toggle and one option row of the history scope
  list. **Three of those state no `lineHeight`** and the factory writes none for
  them, so those rows keep the height they have; the pager's `'2px 10px'` is that
  family's odd value and is kept; the 18px belongs to the two call sites that
  already stated it. Every padding is the caller's as well — `'2px 8px'` on three,
  `'2px 8px 2px 20px'` on「显示更多」, `'4px 8px'` on the history scope option row and
  `'2px 10px'` on the pager — because a padding is a measurement, not a default.
  **That two-renderer caveat is gone as of g-063's third real-machine round**: the
  tab strip is hand-built under **both** renderers (the Host's `SegmentedTabs`
  divides its own width into equal fractions, which six long Chinese labels do not
  fit — §13.4 Revision 49), so both renderers draw the same strip and the tabs do
  look alike. Revision 51 added a second hand-built renderer for the first-level
  bar alone — `mainTabStrip()`, plain text with an underlined selection — while
  `tabs()` keeps drawing the chip family for every sub-group selector in the entry
  and the chunks (`mine-layer`, `advanced-layer`, `history-layer`, `view` and the
  overview filter groups, `full-origin`, `import-mode`, `preset-mode`); both are
  still hand-built, so the exemption is unchanged;
- **one session row, with its ARIA left exactly where it was.**
  `sessionRowStyle({padding, hovered, focused, selected, active})` is the paint
  the windowed tree row and the flat fallback row share: the 12px/18px type over
  a left-aligned flex line, the radius-6 hover and focus treatment, the primary
  text colour and the three-state fill (the business fill when the row is selected
  or keyboard-highlighted, the hover fill on hover, transparent otherwise).
  `padding` is the caller's, because the tree row carries its 20px indent inside
  it (`'3px 8px 3px 20px'`) and the flat row does not (`'4px 8px'`). **Nothing
  else about those nodes moved**: the tree row is still a level-2 `treeitem`
  marked `data-role="session-row"` carrying `data-scope-parent` and
  `data-session-running`, the flat row is still an `option` inside a `listbox`
  marked `data-role="session-option"`, a selected row still takes its left bar and
  its stroke, and the four ARIA cases in `test/client.test.mjs` are unchanged. The
  one behaviour that did move is internal: **`data-session-active` is now computed
  from the highlighted row's id on both sides** rather than from its index on the
  flat side, and the rendered attribute is asserted to be value-for-value what the
  index form produced (including `-1` and an index past the end);
- **one search comparison, two search semantics.** `normalizeNeedle(query)` is
  the trim-and-lowercase both boxes already did, at three call sites (the flat
  filter, the tree derivation and the history scope list), and
  `matchesNeedle(values, needle, {cached})` is the comparison they share. **The
  two sides keep asking different questions, and the factory does not converge
  them**: the session list is lowercased once, into `row.haystack` (one joined
  string covering id, title and directory), because it can hold thousands of rows,
  while the history scope list is compared field by field with no cache. The
  shared function therefore **never joins the fields itself** — joining would let
  a match span a field boundary, which is a **new** hit on the history side and
  would move the `data-history-scope-shown` count and the assertions that read it.
  The empty-query behaviours are unchanged too: the flat filter still returns a
  copy of its list, and the history scope still returns its own array;
- **the guards moved with it.** `test/client.test.mjs` asserts the four
  factories field for field (including the negatives: an argument nobody states
  is a key nobody writes), each name's call-site count, and each call site's
  rendered measurements — the confirmation, the「自定义」dialog, the preset
  editor, the history comparison modal, the fallback tab, both pinned entries,
  the「显示更多」row, the overview's expand toggle and a history side button —
  plus both trees' `role` / `aria-*` / `data-*` markers and the search semantics
  on both sides (a cross-field needle the cached session haystack finds and the
  field-by-field scope list does not). `CHUNK_STAMPS` was recomputed with
  `scripts/client-chunks.mjs --write`.

### 13.1 「我的 Prompt」 — the one write surface

- The panel is `data-region="mine"`, the layer control is
  `data-region="mine-layer"` (group `mine-layer`, values `user` / `workspace`),
  the text box is `data-role="mine-text"`, and the three controls are
  `data-action="mine-save"`, `data-action="mine-cancel"` and
  `data-action="mine-reset"`. The mode control of Revision 36 is
  `data-region="mine-mode"` with `data-action="mine-mode"` buttons (see the
  Revision 36 entry above for its full marker set).
- The value shown is the reserved section's stored text **for the selected
  layer**, read from **that layer's own** view of `GET /overrides`
  (`user.overrides` / `workspace.overrides`, §3) — the file that layer holds.
  It is deliberately not the `merged` list: `merged` is the *assembly's* list and
  deduplicates by section name across layers, so it names at most one layer per
  section and cannot answer "what did *this* layer store" (g-054 — reading it
  here left the user-layer box empty whenever the workspace layer held a
  same-named entry). An absent entry means "unconfigured", and the panel says so
  in words; it never shows a blank box as if the layer held `""`.
- Saving is exactly `PUT /prompt-setting/overrides` with
  `section: { name: "prompt-setting:custom-prompt", action: <mode>, text }`
  (§4.1) and, when a session is selected, `session`. The text is sent verbatim;
  since Revision 36 the mode travels in the same entry — one layer, one entry,
  never the other layer's file.
- **The mode (Revision 36, g-058).** The panel offers「覆盖」(`replace`) and
  「叠加」(`append`), and it shows the mode **this layer's file stores** — read
  from that layer's own view, like the text (g-054), with「未设置」stated in
  words rather than as「覆盖」. The control is
  `data-region="mine-mode"`; each button is `data-action="mine-mode"` carrying
  `data-mine-mode-choice` and `data-mine-mode-active`, the region carries
  `data-mine-mode` (what the box shows) and `data-mine-mode-stored`
  (`replace` | `append` | `none`), and the read-only target line carries the same
  two facts as `data-mine-target-mode` / `data-mine-target-mode-stored`. The mode
  is part of the **draft** (g-056): it is keyed by the same write target, the
  panel is `dirty` while text **or** mode differs from that file's stored entry,
  「取消」 drops both back to the stored pair, and choosing a mode writes nothing
  until「保存」 — so a mode switch alone is one ordinary save of one entry. The
  user layer is the lowest one, and the panel says in words that「叠加」there is
  equivalent to「覆盖」.
- 「恢复默认」 is the single-name `DELETE` (§12.1) for the reserved name and the
  selected layer, behind a second confirmation of kind `mine-reset`. Since
  Revision 57 (g-084) its title and body say explicitly that **only** this
  layer's「我的 Prompt」entry is deleted and that the layer's other overrides are
  kept — the copy clarification the owner asked for; the write itself is the
  same single-name delete as before.
- 「取消」 (g-027) is the non-destructive counterpart of 「恢复默认」: it drops the
  panel's **unsaved draft** and falls back to the selected layer's stored text
  — one client-side state reset, no request of any kind, no disk byte, and
  **no** second confirmation (nothing that was ever stored is destroyed). It is
  offered exactly while the panel is `data-mine-state="dirty"` (i.e. while
  there is a draft to drop) and is `disabled` otherwise; the stored value, the
  layer's configuration and 「保存」 / 「恢复默认」 are untouched. Both cancel and
  the drafts it drops are scoped to one **write-target** key (Revision 34,
  g-056: `user`, or `workspace|<workspace root>`), so cancelling in one layer
  never discards another layer's draft, and a「查看范围」change that does not move
  that target (the same workspace, or any session on the user layer) does not
  take the text off the screen.
- The draft's key is the **file** a save would write, not the view it was typed
  in (Revision 34, g-056, §4.2), and there is one draft per such key — typing in
  one target never replaces another's. While the panel shows the stored side of a
  target and the reader still has *unsaved* text in another target, the panel
  renders `data-warning="mine-draft-elsewhere"` (carrying
  `data-mine-draft-scope` and `data-mine-draft-chars`), 「保存」 sends no request
  at all, and the notice carries `mineSaveBlockedDraftElsewhere`;
  `data-action="mine-drop-foreign-draft"` (carrying `data-mine-drop-scope`) is
  the explicit, request-free way to discard that one draft. The box itself
  reports which side it is showing with `data-mine-text-source` (`draft` |
  `stored`) and, while it shows a draft, the scope that draft belongs to with
  `data-mine-draft-scope`. A draft kept after a successful save (§13.1) is
  stored text and is therefore never reported as unsaved work — except for the
  one case Revision 34 names: a draft whose target is a **workspace this request
  never read**, where that target's stored text cannot be checked, so the draft
  is reported conservatively (warning about text that may already be saved is the
  tolerable error; silently overwriting it is not) and「放弃那份草稿」 or switching
  back to that scope clears it. Every local reset
  — 「取消」, 「恢复默认」, the reconciliation below and「放弃那份草稿」 — clears one
  target's draft and leaves the others.
- An operation that changes the stored text **behind the editor's back**
  (Revision 32, g-050: `history-rollback`, the whole-layer `reset=true` delete and
  an applied `import`) reconciles the draft rather than leaving the box showing
  text the layer no longer holds. A draft whose text still equals the stored text
  **before** the operation held nothing the reader typed: it is dropped silently
  and the editor follows the new value. A draft that differs is unsaved work — it
  is kept, the success notice carries the extra sentence `mineDraftKept`, and the
  panel stays `dirty` (so「取消」is still the way to drop it). `clearLegacy`
  (§12.2) is deliberately not in this set: it never removes the reserved section,
  so nothing changes under the editor.
- `data-mine-state` is the machine-readable state: `unconfigured` | `dirty` |
  `saving` | `saved` | `error`. A failed write renders a full
  `data-mine-error="true"` banner (`data-error-code`, the mapped copy, the
  host's own `message`) — a failed save is never rendered as `saved`.
- A scope where the text cannot take effect renders
  `data-warning="mine-frozen"` with the reason: `frozenScope: "session"` with
  `frozen: true`, or `frozenScope: "global"` with `frozen: true` while a session
  is selected (the unknown case of §2.4/§7.2). The verdict is the snapshot's
  `frozen`/`frozenScope` **alone** — the reserved entry arriving as
  `applied: false` is not a freeze signal (issue #1): §15.3 defines that as the
  normal state of a section with no override (`reason: null`), and the
  non-frozen failures of the same section — a `replace` that did not stick, a
  `hide` that did not stick, an entry the pipeline dropped — carry
  `applied: false` with a reason too. The write is still allowed (the text is
  stored and takes effect when the freeze lifts); what is forbidden is letting
  it look effective.
- Writing to `workspace` without a session is refused locally, with the same
  `error.workspace-unresolved` copy the host would answer, and sends nothing.

### 13.2 「提示词总览」 is read-only

- The tab renders **no** `data-region="editor"` and **no** write action: the
  strings `edit`, `append-new`, `delete`, `save`, `cancel`, `undo` and
  `reset-section` never appear as a `data-action` in its tree, in either
  renderer branch and in either inner view. This is structural — the row
  builder takes no form and no caller builds one — not a runtime check.
- The Revision 3/4 read-only markers are unchanged: `data-region="sections"`
  with per-row `data-section-row` / `data-origin` / `data-layer` /
  `data-overridable` / `data-applied` / `data-index`, `data-region="filters"`,
  `data-region="full"` with `data-full-text`, `data-region="diff"` with
  `data-diff-*`, plus `data-action="expand"` (full-text disclosure) and
  `data-action="copy"`.
- A row additionally carries the state the applied action produced
  (replace/hide/append) as a tag, and the `editGate` verdict as a read-only
  `data-warning="edit-disabled"` note rather than as a disabled control.
- The reserved section listed in §15.1 is **not** rendered here (it belongs to
  「我的 Prompt」); a `data-note="reserved-own-tab"` line says so. The list and
  the counts therefore exclude it.
- The two inner views (`data-region="view-tabs"`, group `view`, values
  `sections` / `full`) keep their Revision 3 meaning; the Revision 6
  `overrides` view no longer exists.
- **Revision 55 (g-073): the tab has its own scope, and it is not the page's.**
  `data-region="overview-scope"` carries `data-overview-scope-mode`
  (`workspaces` | `sessions` | `none`), `data-overview-scope-value` (the session
  id the snapshot is read in, `''` for the global scope),
  `data-overview-scope-options` (how many candidates exist) and
  `data-scope-open` — the same fixed-height disclosure the version history's own
  selector uses (§13.3): a summary row
  (`data-region="overview-scope-summary"`, `data-role="overview-scope-summary-label"`,
  the switch `data-action="overview-scope-toggle"` with `data-expanded` /
  `aria-expanded`), and, only while open, `data-region="overview-scope-picker"`
  with `data-role="overview-scope-search"`, a scrolling
  `data-overview-scope-list="scroll"` carrying `data-overview-scope-shown`, the
  workspace groups (`data-overview-scope-group="<workspaceId>"`, `sessions` for
  the sessions no workspace claims) and one button per **session**
  (`data-role="overview-scope-option"`, `data-overview-scope-option="<sessionId>"`,
  `data-overview-scope-workspace`, `data-selected`; the pick *is* the click, so
  the row states no `data-action`), plus `data-action="overview-scope-auto"` for
  「跟随当前会话」. Picking one collapses the picker and drops the search box.
  **The dimension is a workspace group, but the value is a session, never the
  workspace's first one**: `/snapshot` reads `?session=` twice — it locates the
  workspace layer file *and* probes the assembly in that session's own scope —
  and the frozen verdict and the variable resolution are per-scope facts (§2.4),
  so 「该工作区首个会话」would show a verdict that is not the reader's session's.
  The tab therefore reads the snapshot in **its own** scope, on its first open /
  scope change / reload (§13.10, precised in review R3: coming back to the tab
  reuses the read it already has), because every
  `/snapshot` costs two `assemble()` runs (§2.6); the sections, the full text,
  the diff, `editGate` and the ineffective-cause note all come from that read
  (`m.overview*`), never from the page-scoped one. Moving the page's「查看范围」
  changes none of it.

### 13.3 「版本历史」(Revision 19: its own scope, paging and a two-column layout; scope disclosure and state resets in Revision 20; record preview and rollback in Revision 21; preview policy and the narrowed rollback in Revision 22; viewport-sized layout, row picking and clearing in Revision 23; the panel height measured at run time in Revision 24; one column and viewport modals in Revision 25; the modal details settled in Revision 26; the row's section name removed and the panel's chrome tightened in Revision 27)

- The panel is `data-region="history"` (with `data-history-layer`,
  `data-history-state`, `data-history-total`, `data-history-corrupt`,
  `data-history-unreadable`, `data-history-last-error` as before) and the
  comparison is `data-region="history-diff"` with its `data-diff-*` markers. Both
  keep their Revision 4–18 meaning.
- **The log's own scope.** `data-region="history-scope"` carries
  `data-history-scope-mode` (`workspaces` | `sessions` | `none`),
  `data-history-scope-value` (the session id that locates the file, `''` for
  none), `data-history-scope-options` (how many candidates exist in total) and
  `data-history-scope-applies` (`true` only for the workspace layer — the user
  layer is global). A visible sentence states what is on screen right now:
  `data-role="history-scope-note"` with `data-history-note="global"` (user layer:
  the whole layer, no session filter), `"workspace"` (the named workspace's log,
  with the session that located it) or `"no-session"` (no scope could be
  resolved, so nothing is asked for). When the workspace list is unavailable the
  scope degrades to the session catalog and says so:
  `data-warning="history-scope-degraded"`.
- **The scope is a collapsed disclosure (Revision 20).** It is **one summary
  row** — `data-region="history-scope-summary"` holding
  `data-role="history-scope-summary-label"` (the current scope's name) and one
  switch `data-action="history-scope-toggle"` labelled with the shared
  `scopeEdit` / `scopeCollapse` copy — so the panel's height does not depend on
  how many workspaces exist. `data-scope-open="true" | "false"` on
  `data-region="history-scope"` reports the disclosure, `aria-expanded` /
  `data-expanded` repeat it on the switch, and the picker's body exists **only**
  while it is open. There is no scope control at all when
  `data-history-scope-options` is `0`: the summary row then holds
  `data-role="history-scope-empty"` with the `histScopeNone` copy and renders no
  switch.
- **The open picker.** `data-region="history-scope-picker"` holds a search box
  `data-role="history-scope-search"` and a **fixed-height, internally scrolling**
  candidate list `data-history-scope-list="scroll"` (height = `maxHeight`,
  `overflowY: auto`; `data-history-scope-shown` = how many candidates the search
  left). Each candidate is a `button` with `data-role="history-scope-option"`,
  `data-history-scope-option="<session id>"` and `data-selected="true" | "false"`.
  A search that matches nothing renders `data-role="history-scope-no-match"`
  instead of an empty box. Picking a candidate **finishes the interaction**: the
  scope applies, the picker collapses (`data-scope-open="false"`, the picker and
  the search box are gone) and the search text is dropped — the same
  one-click-closes-it rule as the page-level picker (§13.7).
- **A new file voids every reference into the old one (Revision 20; the preview
  joins it in Revision 21).**
  `diffSel` holds history ids, and an id is only meaningful inside one
  `history.jsonl`. Changing the **layer** (`user` ↔ `workspace`) or the
  **scope** (one workspace → another) changes which file that is, so both paths
  reset the view together: the offset returns to `0`, `diffSel` returns to its
  default (`data-history-selected` empty on every record row, the 「当前生效值」
  row back to `"to"`), the preview record is dropped and **any open modal is
  closed** (Revision 25): no `data-region="history-modal-overlay"`, no
  `data-region="history-preview"`, no `data-region="history-diff"` and no
  `data-diff-sections`.
  **Paging does not reset it**: `data-action="history-prev"` / `"history-next"`
  move inside one file, so the reader's selection and its result stay — and are
  not re-requested.
- **This scope is independent of「查看范围」(§13.7).** The history request is
  built from it, never from the page-level session: changing the page scope
  changes no history request, re-slices no list and re-renders no record. The
  user layer is asked for by `layer=user` **alone** — no `session` at all.
- **Paging.** The pager is `data-region="history-pager"` with
  `data-history-page` (1-based), `data-history-pages` (the response's
  `pageCount`), `data-history-page-size` (the response's `pageLimit`),
  `data-history-offset` (the offset really used, after the host's clamping) and
  the two controls `data-action="history-prev"` / `"history-next"` with
  `data-role="history-page-label"` between them reading「第 x / y 页 · 共 N 条」.
  「上一页」 is `disabled` on the first page, 「下一页」 on the last
  (`hasMore: false`). The bundle carries **no** page-size literal: the first
  request sends no `limit`, and every later step is `pageLimit` from the last
  response. A response whose offset is past the end is clamped into the pages
  that exist, so the label can never read「page 6 / 3」.
- **Bounded rendering (Revision 23: a filled box, not a fixed one).** Records
  render inside an internally scrolling box `data-region="history-list"`
  (`data-history-list="scroll"`, `data-history-box-height="viewport"`,
  `flex: 1 1 auto`, `minHeight: 0`, `overflowY: auto`), so exactly the current
  page's records are in the DOM and the box **fills what the panel leaves**
  instead of being a fixed 320px tall. The 「当前生效值」 row stays the last row of
  that box. `data-history-box-height` is the string `"viewport"`, not a number:
  the bound comes from the panel (below), not from this box.
- **One column (Revision 25; the two-column layout of Revision 23 is gone).**
  `data-region="history-tab"` is a single `column` flex container
  (`data-history-layout="single"`) whose only child is the list panel
  `data-region="history"`. There is **no** `data-history-columns`, no
  `data-region="history-list-column"`, no `data-region="history-detail"` and no
  `data-region="history-detail-box"`: the record list owns the panel's full
  width. Revision 23's two columns put the list at about half the settings
  dialog's width and made every row cramped to read — which is what a second
  column beside a list of records costs — so the preview and the comparison moved
  into viewport modals (below) instead.
- **The panel height is measured at run time (Revision 23; measured instead of
  guessed in Revision 24).** `history-tab` carries a px `height` / `maxHeight`
  and a px `minHeight` floor for a very short window. Revision 23 computed the
  height as the constant `calc(100vh - <offset>px)`, where the offset was an
  **estimate** of the room the settings page spends above this card — a guess
  about someone else's dialog, and a guess that is too small puts the panel past
  the visible area (the page scrollbar this layout exists to remove, back again).
  Revision 24 measures it instead:
  - **boundary** = the bottom of the nearest **scrollable ancestor** (the first
    parent whose computed `overflow-y` is `auto` or `scroll` — the thing that
    would actually scroll, read through `getComputedStyle` so a stylesheet
    counts), or `window.innerHeight` when there is no such ancestor;
  - **height** = `clamp(minHeight, boundary − panelTop − gap)`, with the px floor
    `HISTORY_PANEL_MIN_HEIGHT` (320) and a `gap` of `HISTORY_PANEL_GAP` (8 since
    Revision 27; it was 16 — the gap is subtracted from a *measured* room, so
    halving it only hands the list those pixels);
  - the measurement is the pure function `historyPanelHeight(inputs)` →
    `{height, source}`, and it is **total**: a missing/zero/`NaN` `panelTop`, a
    boundary that is not below the panel, or no usable boundary at all (no
    observable ancestor *and* no `window`) yields
    `{height: null, source: 'fallback'}`, and the renderer then uses the constant
    `calc(100vh − HISTORY_VIEWPORT_OFFSET)` string. `panelTop <= 0` counts as
    "not measured": an unlaid-out element reports all zeros.
  - It runs in `useLayoutEffect` (so the panel is sized before the paint), once on
    mount and again on `window.resize`; a `ResizeObserver` on the parent is added
    when the runtime has one. The same value never calls `setState`, so a
    measurement cannot feed itself a render loop.
  - The decision is reported on the panel: `data-history-height-source` is
    `"measured"` | `"fallback"` and `data-history-panel-height` is the px number
    or the string `"fallback"` — the first thing to read on a real page when the
    panel looks the wrong size. `data-history-viewport-offset` still reports the
    fallback constant, and a runtime without any measured geometry (a test
    double, a server render, a zero-sized rect) renders the constant path exactly
    as Revision 23 did.
  Below the panel, the record box is `flex: 1 1 auto; minHeight: 0`, so the list
  takes exactly the height that is left. **Revision 27:** how much that is also
  depends on the panel's own chrome, which is therefore part of this contract —
  one heading, the layer tabs, one collapsed notes disclosure and the pager row
  (which now carries the clear control and the record count), with a `gap: 4`
  between them; a 31px record row that never wraps at the dialog's width. The
  page's own height is therefore
  independent of how much history exists — and, since Revision 25, independent of
  how long a preview or a comparison is: those render in modals (below), which are
  capped to the viewport and scroll internally. The **reset rules are untouched** by any of this: changing the
  layer or the scope still resets the offset, the selection, the comparison and
  the preview, and paging still does not (§13.3, Revision 20/21) — the panel's
  height is not part of the file-scoped state.
- **Preview and comparison are viewport modals, and at most one is open
  (Revision 25).** One state picks at most one of them, so they are mutually
  exclusive by construction; there is no `data-history-detail` marker and no
  inline detail pane any more. Each is:
  - an overlay `data-region="history-modal-overlay"` with
    `data-history-modal` = `"history-preview-modal"` | `"history-diff-modal"`,
    `position: fixed`, centred, on a dimmed backdrop;
  - a dialog `data-region="history-preview-modal"` |
    `data-region="history-diff-modal"` with `role="dialog"` +
    `aria-modal="true"` + `aria-label`, `width: min(1040px, 92vw)`,
    `height: maxHeight: min(82vh, 900px)` and `overflow-y: auto`, so a long
    preview or comparison scrolls **inside the dialog**;
  - closed by a button anchored in the dialog's **top-right corner**
    (`data-action="history-modal-close"`, `position: absolute` with `top`/`right`,
    inside a `position: relative` dialog, with an `aria-label` / `title` of
    `histModalClose`) **and** by `Esc`, which the page binds while one is open.
    Both close only the modal: the selection survives. The dialog itself explains
    nothing about how to build a comparison — that sentence belongs to the list.
  - While one is open the page behind it is locked
    (`document.body.style.overflow = 'hidden'`, restored to its exact previous
    value on close), so the overlay cannot scroll the page underneath it.
  The preview dialog contains `data-region="history-preview"` (whose
  `data-preview-state` is `"ready"` | `"missing"`), and the comparison dialog
  contains `data-region="history-diff"` with its `data-diff-*` markers. A
  comparison that is still `loading`, or that failed, renders in the same dialog.
- **Picking a comparison by clicking rows (Revision 23).** A record row is itself
  a control (`data-action="history-row-pick"`, `data-history-row`, `title` /
  `data-history-pick-hint` = `histRowPickHint`, `cursor: pointer`). Clicking rows
  builds the pair in order: the first row picked becomes `from` (nothing is
  requested — one side is not a comparison), the second becomes `to` **and that is
  what fires `GET /diff`**, and from the third on it is a sliding window — the old
  `to` becomes `from` and the clicked row becomes `to`. Clicking the row that
  currently holds `from` clears the pair; clicking the one holding `to` steps back
  to `from` alone. **There are no per-row `from`/`to` buttons** (Revision 26
  removed them, and with them `pickDiffSide` and the `histPickFrom` / `histPickTo`
  copy): the row *is* the control, and the two buttons left on a row are the ones
  that open something. The 「当前生效值」 row is picked the same way
  (`data-action="history-row-pick"` + `data-history-row="current"`), so it stays
  comparable with a record without a pair of buttons of its own. **A completed
  pair opens the comparison modal by itself** (Revision 25), and closing that modal
  keeps the pair, so the reader can put the comparison away without losing it; a
  third row slides the window and re-opens the modal on the new pair.
- **Clearing the comparison (Revision 23; moved out of the dialog in
  Revision 26).** The control is `data-action="diff-clear"` (disabled while there
  is nothing to clear) and it lives in the **list**, in
  `data-region="history-diff-tools"` — **never inside a dialog**: what acts on the
  list's selection belongs to the list. It restores the default pair
  (`from: null`, `to: "current"` — the same pair a layer/scope reset installs, so
  "cleared" and "just opened" cannot drift apart), drops the comparison **and
  closes the modal**: with no pair there is nothing to show, and a dialog left open
  on an empty state is how a stale result gets read as a current one.
- **The list says how to compare (Revision 26).** Right below the scope sentence
  (`data-role="history-scope-note"`) sits `data-role="history-compare-hint"` with
  the `histCompareHint` copy — the one place that explains the row-picking
  interaction. The comparison dialog carries no such sentence (and no
  `histDiffHint` copy exists any more). **Revision 27:** both sentences, the
  retention sentence and the scope sentence, live inside the collapsed
  `data-role="history-notes-toggle"` disclosure — still rendered, still in this
  order, no longer occupying the list's height by default.
- **Record preview (Revision 21; the policy line in Revision 22).** Every record
  row carries
  `data-action="history-preview"` (with `data-history-id`), and the panel it opens
  is `data-region="history-preview"` with `data-preview-state`
  (`"ready"` | `"missing"`), `data-preview-id` and `data-preview-snapshot-count`.
  A ready panel carries `data-preview-field` for `action` / `at` / `layer` /
  `origin` / `note` — the facts that say *which* version this is (Revision 27
  dropped `name` from this list; see the Revision 27 paragraph) — the two
  texts `data-preview-text="before"` / `"after"` (`data-preview-bytes` = the stored
  byte count, the text itself being the node's content), and one
  `data-preview-snapshot="<name>"` per snapshot entry with its
  `data-preview-snapshot-action`. The `at` **value** is Revision 18's rendering of
  the stored timestamp — the reader's own zone, `YYYY-MM-DD HH:mm:ss GMT±h[:mm]` —
  produced by the same `stampOf` a list row uses, with the record's raw UTC string
  on the node's `title`; the dialog and the row can therefore never disagree about
  what time a version was written. The preview lives in the modal described above
  (Revision 25), closed by `data-action="history-modal-close"` or `Esc`; opening it
  is always one click on the row's preview button, with no toggle to reason
  about.
  **A preview issues no request at all.** Everything it shows already arrived with
  the page it was rendered from, so "preview writes nothing" is structural rather
  than a promise: `test/client.test.mjs` asserts that the preview path leaves the
  router with zero non-GET calls and never touches `POST /rollback`.
- **What a rollback would touch is stated before the click (Revision 22).** A ready
  preview carries `data-preview-policy="reserved-only"` with the `histPreviewPolicy`
  sentence — preview and rollback concern the reserved section only — and, when the
  previewed version's snapshot names any *other* section,
  `data-preview-foreign="<n>"` with the `histRollbackForeign` sentence saying those
  `n` sections are not restored. The same two sentences are repeated in the
  confirmation body (`histRollbackScope`, and `histRollbackForeign` when
  `n > 0`): a user must be able to see what the write does **and** what it
  deliberately leaves alone, before confirming it.
- **Preview and paging (Revision 21).** Paging does **not** clear the preview, the
  same rule the comparison selection follows above. A page that does not hold the
  previewed record therefore renders `data-preview-state="missing"` with
  `data-preview-missing="true"` inside the still-open dialog (plus the
  `histPreviewMissingHint` line) instead of an empty one. Changing the **layer**
  or the **scope** does clear it, together with everything else that points into
  the file that just left the screen.
- **One-click rollback (Revision 21; narrowed to the reserved section in
  Revision 22).** Every record row carries
  `data-action="history-rollback"`, which **only asks**: it opens the shared
  confirmation overlay (§13.5) with `data-confirm-kind="rollback"`, naming the
  version, stating the scope (above) and carrying the standard
  `data-role="confirm-irreversible"` line. No
  request is made until `data-action="confirm-yes"` is clicked. Confirming sends
  exactly one `POST /prompt-setting/rollback` (§19) whose body is
  `{layer, seq}` — the version-history scope travels in the query string, exactly
  as it does for `GET /history` and `GET /diff`. The write restores **the reserved
  section only**: every other entry of the layer, present or historical, is left
  exactly as it is (§19.3). On success the page **re-reads**
  rather than patches: the offset returns to `0`, the selection, the comparison
  and the preview are reset, and the log, the current value and both layer views
  are re-fetched from the host, so the list and the「当前生效值」reflect the write
  without a manual refresh. A refusal renders the ordinary error notice and
  resets nothing.
- **The lazy rule now keys off this tab**, and only this tab: a page that never
  opens it issues exactly the baseline requests (ping, snapshot, overrides and —
  g-030 — update-check, the last one only while the check is on). Opening it asks
  for one page: `…?layer=user&offset=0` (Revision 19 — no `session`, no `limit`),
  or `…?layer=workspace&workspace=<session>&offset=0` for the workspace layer.
- **Revision 18:** a row's time node renders the record's stored `at` in the
  **browser's own zone** (`YYYY-MM-DD HH:mm:ss GMT±h[:mm]`), keeping the raw UTC
  string on the node's `title`. The panel's markers and ordering are otherwise
  unchanged.

**Revision 23 (a viewport-sized, never-stacking layout; row picking; clearing —
g-039 third round).** Client-half only: **no route, no query parameter and no
stored byte changes**, so every host behaviour above keeps its meaning exactly
(including §19's narrowed rollback and the §13.3 reset rules).

- **What was wrong.** Revision 19's two-column row wrapped (`flexWrap: wrap`) with
  `1 1 420px` + `1 1 360px` bases, and each box was a fixed `320px` tall. At the
  settings dialog's width (~700px) the columns therefore **stacked**, and the
  panel's own chrome pushed the page past the viewport: picking a record and
  reading the result were one page-scroll apart, which is precisely the defect
  g-039 was opened to fix. Revision 19's "stack on a narrow screen" rule is
  withdrawn — a narrower panel narrows the columns, it never stacks them.
- **Now.** The row is `flexWrap: nowrap`, both columns are `flex: 1 1 0` with
  `minWidth: 0`, the panel is `calc(100vh − offset)` tall with a px floor, and both
  scroll boxes are `flex: 1 1 auto; minHeight: 0`. The page's own vertical
  scrollbar is therefore not something this tab can produce; the only scroll is
  inside a column.
- **Interaction (as of Revision 23; Revision 25/26 replaced the pane with modals
  and removed the per-row side buttons).** Clicking a row is the primary way to
  build a comparison (first = `from`, second = `to` and the request fires, then a
  sliding window), and `data-action="diff-clear"` clears the pair and the result.

**Revision 24 (the panel height is measured, not guessed — g-039 fourth round).**
Client-half only: **no route, no query parameter and no stored byte changes**, and
the layout and interaction rules above are unchanged (`flexWrap: nowrap`, both
columns `1 1 0`, both boxes `1 1 auto; minHeight: 0`).

- **Why.** Revision 23's `calc(100vh − 260px)` made the panel's height depend on a
  **guessed** offset. This card renders inside the DSH settings dialog, whose own
  padding and height rules are the shell's business: an offset a few dozen pixels
  too small puts the panel past the visible area and the page scrolls again —
  exactly the symptom the layout was introduced to remove.
- **Now.** The available room is measured at run time against the nearest
  scrollable ancestor (or the viewport), the result is clamped to a px floor, and
  the panel renders that px height. A measurement that is unusable in any way
  falls back to the Revision 23 constant, so an environment with no layout
  behaves exactly as before.
- **Diagnostics.** `data-history-height-source` and `data-history-panel-height`
  report which path is in use and what was measured. `data-history-viewport-offset`
  keeps reporting the fallback constant.
- **Unit tests.** The resolver is a pure function exported through the bundle's
  documented test handle (`__internals.historyPanelHeight` on the factory's
  return value): clamping, the viewport boundary, `gap`, and every fallback input
  are asserted directly, plus two rendered cases (measured and re-measured on
  resize) that hand the page a fake element to measure.
- **Unchanged invariants.** The file-scoped reset rules are untouched: a layer or
  scope change still resets offset + selection + comparison + preview, paging
  still resets nothing, and §19's rollback is still the reserved section only.

**Revision 25 (one column, and the preview/comparison as viewport modals —
g-039 fifth round).** Client-half only: **no route, no query parameter and no
stored byte changes**, and §19's narrowed rollback is untouched.

- **Why.** The two-column row of Revision 23 put the record list at roughly half
  the settings dialog's width. Every row carries an id, an action tag, a section
  name, a timestamp and four buttons, so half a dialog's width made the list
  cramped to read — the reviewer's report — and the second column was only ever
  showing one of two things anyway.
- **Now.** `history-tab` is a single column (`data-history-layout="single"`) whose
  only child is the list panel; the record list owns the panel's full width. The
  preview and the comparison moved into modals: `position: fixed`, centred,
  `role="dialog"` + `aria-modal="true"`, `min(1040px, 92vw)` wide,
  `min(82vh, 900px)` tall, internally scrolling, with a close button and `Esc`.
  At most one is open at a time, by construction.
- **Removed with the layout.** `data-history-columns`,
  `data-region="history-list-column"`, `data-region="history-detail"`,
  `data-region="history-detail-box"`, `data-history-detail`, the
  `history-detail-pending` idle note and `data-action="preview-close"`. Nothing
  half-built is left behind: the list's box, its pager, the scope disclosure and
  the panel-height measurement are exactly as Revision 24 left them.
- **Interaction, made explicit.** Clicking rows still builds the pair (first =
  `from`, second = `to`, then a sliding window), and a **completed** pair opens the
  comparison modal by itself; closing that modal keeps the pair, and a third row
  re-opens it on the new pair. The preview button opens the preview modal. The
  modal's close button and `Esc` are the only ways out (there is no
  click-the-record-again toggle).
- **Reset rules.** A layer or scope change still resets offset + selection +
  comparison + preview — and now closes the modal too, since a modal describes a
  record of the file that just left the screen. Paging still resets nothing. The
  panel height is still measured at run time (Revision 24) and is not part of the
  file-scoped state.
- **Page scroll.** While a modal is open the page behind it is locked
  (`document.body.style.overflow = 'hidden'`; the previous value is restored
  exactly on close, and on unmount), so the overlay cannot scroll the page
  underneath it.

**Revision 26 (six modal and row details settled — g-039 sixth round).**
Client-half only: **no route, no query parameter and no stored byte changes**, and
none of the invariants above move (single column, measured panel height, modal
mutual exclusion, close-keeps-the-selection, the file-scoped resets, §19's narrowed
rollback).

- **The close button sits in the dialog's top-right corner.** The dialog is
  `position: relative`; the button is `position: absolute` with `top` / `right`, so
  it cannot drift with the title's length or the scroll position. Ids, label and
  the `Esc` path are unchanged.
- **Clearing moved out of the dialog**, into the list's tool row
  (`data-region="history-diff-tools"`, `data-action="diff-clear"`, same disabled
  rule). No dialog contains a `diff-clear` control any more.
- **Timestamps inside a dialog are localized** by the same `stampOf` a row uses;
  the raw UTC string is only the node's `title`.
- **The how-to sentence moved to the list**: `data-role="history-compare-hint"`
  (`histCompareHint`) renders right below the scope sentence, and no dialog
  explains the interaction. `histDiffHint` is gone **with the copy key**, alongside
  `histPickFrom` / `histPickTo`.
- **The per-row `from`/`to` buttons are gone**, and so is the `pickDiffSide`
  action. The 「当前生效值」 row is picked by clicking it like any record row, so it
  remains comparable. The two buttons left on a row are `history-preview` and
  `history-rollback`.

**Revision 27 (the row loses its section name, and the panel stops spending its
height on chrome — g-044).** Client-half only: **no route, no query parameter and
no stored byte changes**, and none of the invariants above move (single column,
measured panel height, modal mutual exclusion, close-keeps-the-selection, the
file-scoped resets, §19's narrowed rollback).

- **Why.** Two defects a reader sees on a normal desktop window. First, at the
  settings dialog's height the panel rendered **one** record. Measured on a real
  page (1440px wide, 757px high) the cause was neither the measurement nor the
  boundary — `data-history-height-source` said `measured`, and the number was
  right — but what the panel spent its height on: the panel had 389px, its own
  chrome (heading + retention sentence + layer tabs + scope block + tool row +
  count) took 268 of them, and a record row was **65px** tall because it carried
  the id, the action tag, **the section name**, the timestamp and two buttons, and
  at the dialog's width those wrapped onto three lines. 268px of chrome plus one
  65px row is the whole panel. Second, the row and the preview both displayed the
  record's **section name** (`prompt-setting:custom-prompt`, and the
  `stage2-e2e` / `ui-e2e-ok` names left over from the era when a reader could add
  sections by hand). The write surface has since narrowed to the single reserved
  section, so the name says nothing a reader can act on.
- **The row renders no section name.** `#id`, the action tag, the timestamp,
  `entries` when the record carries them, and the two buttons remain; the node
  that held `record.name` — and the `histWholeLayer` placeholder a `name === null`
  record used there — is gone, and both copy keys (`histWholeLayer`,
  `histPreviewName`) are deleted rather than left dead. The name itself is still
  the row's `data-history-name` (`''` for a null name), which is what tests and
  diagnostics read. **Records are not filtered**: a log holding hand-written names
  still lists every one of them, it just no longer says what they are.
- **The preview follows the row.** `data-preview-field="name"` is gone, and a
  snapshot entry renders `{action} · {bytes}` (`histPreviewSnapshotEntry` no
  longer carries `{name}`); the entry's `data-preview-snapshot="<name>"` marker
  stays.
- **The panel stops spending its height on chrome.** The retention sentence, the
  scope sentence, the "this scope belongs to this tab" sentence and the picking
  rule now live in one **collapsed** `data-region="history-notes"` disclosure
  behind `data-role="history-notes-toggle"` (the new `histNotesToggle` copy);
  their nodes and `data-role`s are still rendered inside it, so nothing promised
  about them above changes — only their default visibility does.
  `data-region="history-diff-tools"` (`data-action="diff-clear"`) and the record
  count (`data-history-total` / `data-history-corrupt`) moved into the **pager
  row** (`data-region="history-pager"`) instead of a row of their own.
- **What this is worth on a real page.** Measured with headless Chrome against
  this bundle at a 1440px-wide viewport: chrome above the list fell 268 → 118px, a
  row 65 → 31px, and the visible record rows in the list box went 1 → **6** at a
  757px-high viewport, **9** at 900px and **9** at 1080px (the dialog stops
  growing at 800px tall, so the last two agree). The panel is still measured at
  run time (Revision 24) and grew 340 → 440 → 488px as the viewport went
  700 → 800 → 956px; no page-level scrollbar appeared in any of those runs. The
  fallback path was measured too (a panel whose own rect is unusable ⇒
  `source: "fallback"`, `calc(100vh − 260px)` = 640px at a 900px viewport):
  **13** visible rows, so a runtime without geometry never falls back to the
  one-row panel.
- **Unit tests.** The row case asserts the new shape directly: the legacy names
  `stage2-e2e` / `ui-e2e-ok` are on `data-history-name` and in **no** rendered
  text, every record is still listed, the whole-layer placeholder copy is unused,
  and the row carries the tightened padding/gap. The preview case asserts the
  missing field, the missing copy key and a snapshot entry that renders no name;
  the two panel-height cases moved 684 → 692 and 484 → 492 with
  `HISTORY_PANEL_GAP`.

**Revision 28 (「下载区域」: the update source is a choice, decided once by
availability — g-043).** One new route pair, one new preference field group and
one new card row; **no existing response field, status code or stored byte
changes meaning**, and the version history / rollback / write surface are
untouched (g-044's Revision 27 block above stands as written).

**Revision 28, corrected (owner ruling, 2026-10-08).** The goal's own wording was
wrong in two places, and a real-machine measurement found both. Neither was an
implementation defect; both were requirements, so the correction changes what the
code means rather than how it is written:

- **The mainland source is `https://registry.npmmirror.com/`, not the Tsinghua
  TUNA mirror the requirement first named.** Measured on this machine:
  `mirrors.tuna.tsinghua.edu.cn/npm/` answers **`404` for every package**
  (`dsh-prompt-setting` *and* `express`), and `/npmjs/`, `/npm-registry/` and
  `/help/npm/` are `404` as well — that host serves no npm registry at all, so the
  address could never have been a source. `registry.npmmirror.com` serves this
  package (measured `200`, `dist-tags.latest` = `0.1.5`, 64–210 ms). The constant
  is therefore `CN_NPM_REGISTRY`, named for the **region** rather than for a host,
  so a further correction cannot leave a name behind that points at the wrong
  thing;
- **The detection asks a different question.** It is no longer "is the host
  reachable" (`/-/ping`, any HTTP answer counted) but "**can this source actually
  serve this package**": `GET <registry>dsh-prompt-setting` must answer 2xx **and**
  carry `dist-tags.latest` (§17.9). The old rule read a host that 404s everything
  as the *best* available source; the probe now asks exactly what the check itself
  asks, so「可用」and「不可用」are the same fact for both.

- **What a user gets.** In the「检查更新」card (§13.4, §17.10), a「下载区域」
  dropdown with exactly three options — 「默认」(npm first, GitHub Releases as the
  degradation path), 「中国大陆」(the npmmirror registry) and 「自定义」(a mirror
  address they type). Changing it persists in the same `preferences.json` as the
  update-check switch, and takes effect on the next check **and** the next
  install.
- **The first-run default is availability, never location.** With nothing stored,
  the Host asks npmjs for this package (2.5 s, §17.9) and, only if it is not
  served, asks npmmirror; the verdict is written as an explicit choice flagged
  `downloadRegionAuto: true` and reported as `detected: true`, which the page
  renders as「已自动判定（该源能取到本包）」. **No IP lookup, no third-party geolocation
  service, no new dependency.** A user behind a proxy is served by npmjs ⇒
  「默认」, which is the proxy false-positive the probe is designed to avoid.
- **A chosen mirror is never silently replaced.** With「中国大陆」or「自定义」
  selected, a registry that cannot answer is `200 {ok:false, code:
  "registry-unavailable"}` (or `registry-invalid` for an unusable saved address) —
  GitHub and npmjs.org are not asked behind the user's back, and the answer names
  the region, the address and the underlying reason.
- **A typed address is validated before anything is written**: `http(s)`, a host,
  no credentials, no query string and no fragment (trailing `/` normalized), then
  one bounded `GET` of `<registry>dsh-prompt-setting` that must answer 2xx **and**
  carry `dist-tags.latest`. The four failures are four codes, and each one leaves
  the dialog open with a red line and the effective source untouched.
- **Bounded, cached, off the critical path.** 2.5 s per probe, 6 h per verdict,
  one in-flight probe shared by concurrent asks, the detection runs inside its own
  request (never at mount), and with the update-check switch **off** it does not
  run at all — §17.4's「off means zero outbound requests」keeps holding.
- **Review fixes (second round).** Two defects the independent review blocked on,
  both fixed here and frozen by tests: ① an explicitly refused registry (`null`)
  was substituted by npmjs.org — see §17.2/§17.6; ② a probe that found no usable
  source was still written as `downloadRegionAuto: true`, freezing「默认」for good
  and making the card claim an automatic decision that never happened — see §17.7.
- **Unit tests.** 54 new cases across `test/update.test.mjs`,
  `test/client.test.mjs`, `test/install.test.mjs` and `test/route.test.mjs`: the
  three regions × the registry serving/failing, an **answered `404` that is not
  availability** (the discriminator the correction exists for), the three
  validation failures, the detection branches (npmjs serves ⇒ 默认, npmjs 404 +
  npmmirror serves ⇒ 中国大陆, neither ⇒ 默认), the proxy case, the probe timeout
  and its cache, the no-write-on-refusal rule, the dialog that stays open, the
  mount that asks nobody, the install that follows the chosen mirror, and the
  measured facts about both upstreams (§17.9).

### 13.3a 「备份与恢复」(Revision 19)

- The tab is `data-region="backup-tab"` and contains the transfer panel
  `data-region="transfer"` **and nothing else**: the export button and its scope,
  the export preview (`data-role="export-text"`, `data-export-name`), the import
  text box and file input (`data-role="import-text"` / `"import-file"`), the
  conflict-strategy control (`data-tab-group="import-mode"`), the dry-run plan
  (`data-import-plan`, `data-import-change`, `data-import-counts`,
  `data-import-skipped`, `data-import-unchanged`) and the `import` second
  confirmation all keep their Revision 4–18 behaviour and markers, and all of
  them live here.
- Nothing of the log is rendered here: no `data-region="history"`, no
  `data-history-row`, and opening this tab issues no history request. The reverse
  holds too (§13.0): the log's tab shows no export/import entry point at all —
  the two surfaces cannot be reached from one another's tab.
- Revision 18's export file name rule is unchanged
  (`dsh-prompt-setting-YYYY-MM-DD-HH-mm-ss.json`, the reader's zone, derived from
  the document's own `exportedAt`).
- **Revision 55 (g-073): the tab carries no page scope.** `GET /export` and
  `POST /import` (dry run and apply alike) are sent **without** `?session=`: a
  backup is the whole installation (§10, Revision 53), so the page's「查看范围」
  has no business in it and `data-region="mine"` is the only surface that
  changes what those two requests carry. The host still accepts `?session=`
  (it locates one workspace layer view); the page simply never supplies it, and
  an import of a document whose workspace layer view is empty is answered with a
  `skipped` entry rather than a refusal (§11.1).

### 13.4 「高级」

- The legacy override list is `data-region="overrides"` with the Revision 6
  per-row markers (`data-override-row`, `-layer`, `-action`, `-applied`,
  `-reason`, `data-overrides-total`), plus `data-override-reserved` marking the
  reserved entry, and it is **read-only**: it offers no `undo` and no
  `reset-section`. A `data-note="overrides-read-only"` line states that the
  generic per-name write no longer exists.
- The two layer-wide clears are `data-region="layer-reset"` (with
  `data-reset-layer`, `data-reset-count`, `data-reset-frozen-count`,
  `data-reset-reserved-count` and its own `data-region="advanced-layer"`
  selector): `data-action="legacy-clear"` sends `DELETE …&legacy=true` (§12.2)
  and **keeps** the reserved override, while `data-action="reset-layer"` sends
  `DELETE …&reset=true` (§12.1) and clears the whole layer. Since Revision 57
  (g-084) the description above them and both confirmations say which one keeps
  「我的 Prompt」and which one clears it — a copy clarification only; neither
  button moved, merged or changed its request.
- **Revision 55 (g-073): the tab's own workspace selector, and what it aims at.**
  `data-region="advanced-scope"` carries `data-advanced-scope-mode`
  (`workspaces` | `sessions` | `none`), `data-advanced-scope-value` (a session
  id that resolves the workspace, `''` for none), `data-advanced-scope-options`
  and `data-scope-open`; it is the same disclosure family as §13.2/§13.3
  (`data-region="advanced-scope-summary"`,
  `data-role="advanced-scope-summary-label"`,
  `data-action="advanced-scope-toggle"`, and, while open,
  `data-region="advanced-scope-picker"`, `data-role="advanced-scope-search"`, a
  scrolling `data-advanced-scope-list="scroll"` with
  `data-advanced-scope-shown`, `data-role="advanced-scope-option"` rows carrying
  `data-advanced-scope-option`, and `data-action="advanced-scope-auto"`). The
  dimension is a **workspace**, because that is what the two clears act on:
  `?reset=true` / `?legacy=true` on the workspace layer clear the whole workspace
  file, which every session of that workspace shares (§12.1) — so the choice never
  was a session choice. The value is a session id only because the host resolves a
  workspace root from a session and a client never supplies a path (§4.2); the
  default is the **current session itself** (not the workspace's first one),
  because the same value names the assembly record the status block above reads
  and records are keyed by session id. Both reads of this tab are made in this
  scope and only while the tab is open: the legacy list, its two counts and its
  `applied` verdict come from `?session=<scope>` reads of `/overrides` and
  `/snapshot`, and `GET /assembly-status` is asked for the same session. The two
  clears send `layer=<layer>&session=<scope>`; the user layer is global and the
  host ignores the session there. Moving the page's「查看范围」changes none of it.
- **Revision 28:** the「检查更新」card also carries the「下载区域」row
  (`data-region="download-region"`, `data-action="update-region-select"`) and the
  「自定义镜像源」dialog overlay (`data-region="region-overlay"` /
  `data-region="region-dialog"`). Both are specified in §17.10.
- The full status block is `data-region="status-detail"`: mounted, frozen,
  `generatedAt`, both layers' `enabled`/`path`/`reason`, the build stamp
  (`data-region="build"`), every frozen/build explanation, and the renderer
  self-check (`data-region="renderer-info"`, `data-primitives-failure` when the
  primitives module was unavailable). The one-line summary at the top carries
  the three verdicts as `data-status-mount` / `data-status-frozen` /
  `data-status-build` on `data-region="status"`. **Revision 18:** `generatedAt`
  renders in the browser's own zone, with the stored UTC string on the node's
  `title` (see the Revision 18 paragraph above).
  **Revision 47 (g-062 fix round):** `data-region="renderer-info"` also carried
  three diagnostic rows, so the fallback-without-a-reason pair the real machine
  reported could never be read as "not working": `data-primitives-detail="true"`
  (whether the `require` threw, its error text, the returned value's `typeof`,
  whether it is an object, and the first ≤8 key names),
  `data-primitives-members="true"` (`typeof` of `Button` and `Toast` before and
  after unwrapping a `module.default` wrapper), and
  `data-primitives-toast-source="module" | "default" | "none"` (which namespace
  the **toast** capability decision used). The renderer decision
  (`RENDERER` / `data-renderer`) still keys on the raw module's `Button` only;
  only the toast probe may unwrap.
  **Revision 49, wrap-up (g-063):** the first two of those three rows were
  **removed**, by the operator's request, together with their copy keys and the
  probe fields only they printed
  (`primitivesDetail*` / `primitivesMembers*`, `threw` / `error` / `moduleType` /
  `isObject` / `keys` / `hasDefault` / `defaultKeys` / `buttonBefore` /
  `buttonAfter` / `toastBefore` / `toastAfter` / `buttonComponent`, and the
  `namespaceKeyPrefix` / `namespaceMemberType` helpers). They were diagnostics
  added by the g-062 fix round to locate the `forwardRef` defect on a real
  machine; that job is done, and they only ever printed in the 「高级」 status
  block. **Kept:** the `渲染分支` line, the toast-namespace row
  (`data-primitives-toast-source`, which is what the surviving
  `primitivesProbe.toastSource` field feeds), and the two rows that render
  **only when something went wrong** — `data-primitives-failure` (the `require`
  failed) and `data-primitives-render-error` (the error boundary caught a
  render-time throw, beside `data-primitives-render-failed="true"`). The
  real-machine readings this contract is checked against are therefore
  `data-renderer` / the `渲染分支` line / `data-primitives-toast-source`.
  **Revision 49 (g-063):** the `Button` question is no longer
  `typeof === 'function'`. The Host ships `Button` and `Input` as
  `React.forwardRef(...)` products, whose `typeof` is `'object'`, so the old
  judge read a fully-stocked Host as empty and pinned this page to the fallback
  renderer for its whole life. "Usable" now means: a function, **or** an object
  carrying a React component brand (`forwardRef` → `{ $$typeof, render }`,
  `memo` → `{ $$typeof, type }`) whose structural field is present and valid;
  the brand is read off this Host's own `forwardRef` / `memo` where they exist,
  with `Symbol.for('react.forward_ref' | 'react.memo')` as the documented
  fallback, and an unknown brand, a missing field or a throwing getter means
  **not usable** (fallback, never a blank panel). The same judge is used for
  `iconSource()`, `diffBlockUsable()`, `UI.Input` / `UI.Tag`, the toast `Toast`
  probe **and the toaster's own
  render-time guard** (`AssemblyToaster` returns `null` unless
  `hasComponentExport(toastPrimitives, 'Toast')`) — a capability probe that
  says yes while the renderer says no would register an overlay that can never
  draw a notice. The one deliberate exception is the tab strip: `tabs()` no longer
  asks this judge about `SegmentedTabs` at all, because it does not render that
  atom under any renderer (see the real-machine follow-up below).
  `writeClipboard` keeps `typeof === 'function'` because it is
  called, not rendered.
  The probe only guards `require` and building elements; React calls the Host's
  atoms during **render**, and that path became reachable the moment this
  revision activated the branch. `PrimitivesErrorBoundary` catches such a throw
  and rebuilds the same page with the hand-built atoms (`renderFallback()`), and
  `getDerivedStateFromError` flips `primitivesActive()` **before** that rebuild —
  the flip is **module-instance-wide and one-way**: one Host atom throwing
  during render settles this whole settings page on the hand-built atoms until
  the bundle is reloaded. The `shell.overlay` toaster is inside that same
  instance-wide rule, and once the flip has happened its entry renders
  **`null`** rather than dropping back to a bare Host `Toast` — re-rendering the
  atom that threw, wrapped or unwrapped, is exactly what must not happen again.
  Because of that flip, `iconSource()`, `diffBlockUsable()` and the atoms are all
  resolved **per render** — that is why two of them are functions rather than
  constants, and why the version-history chunk asks `diffBlockUsable()` per
  render instead of caching it. Page readings: `data-renderer` (and the diagnosis
  line) names the branch **really in use** through `activeRenderer()`;
  `data-region="renderer-info"` carries
  `data-primitives-render-failed="true" | "false"` and, when true, a
  `data-primitives-render-error="true"` row with the error text. (The
  `data-primitives-button-component` marker that used to ride on the removed
  key-typeof row is gone with it — the decision is read from `data-renderer`.)
  **Revision 49, real-machine follow-up — the tab strip is hand-built on purpose:**
  the official `SegmentedTabs` sets
  `gridTemplateColumns: repeat(items.length, minmax(0, 1fr))` **inline** on its
  root (`lib/index.js:3312`), i.e. it divides its own width into n equal
  fractions. That premise assumes short labels and a wide container; this page
  has six Chinese labels and the settings panel's content width. Two real-machine
  readings, recorded as **observations**:
  - untouched, `minmax(0, 1fr)`'s `0` minimum lets a column shrink below its
    label → the labels **wrapped inside their cells** (read straight off the
    inline style; the mechanism is not in doubt);
  - forced wide with `min-width: max-content`, every `1fr` track resolves to the
    **widest** label, so all tabs inflated, and the operator saw the strip run
    **out of the page**. **Why the `overflow-x: auto` on our own container did
    not absorb that is not established.** The explanation once written here — the
    control's `max-content` minimum propagating up a flex item and widening an
    ancestor column — does not survive a read of the Host's
    `SettingsRoot.module.css`: `settings.section` is a list slot with no DOM
    wrapper, `.options` is a **block-level scrolling container** (`display`
    default), so this plugin's root is an ordinary block child and `min-width:
    auto` does not apply to it, and `.content` already carries `min-width: 0`.
    Overflowing content should scroll inside `.options` rather than widen an
    ancestor. The symptom is real; the cause is **unproven** pending a
    real-machine DOM inspection.

  Therefore the tab strip is **always hand-built** and the official
  `SegmentedTabs` is deliberately **exempt** here: `flex-wrap` sizes every button
  to its own label and moves a row that does not fit to the next line, which is
  the layout this page used before g-063 and the only one that drew no complaint.
  That choice does not depend on the unexplained part: it removes the failed
  repair and returns to a layout with no complaint against it. Every other Host
  atom — `Button`, `Input`, `Tag`, `DiffBlock`, the sidebar icons and `Toast` —
  still comes from the official module. The injected tab style and the strip's
  `overflow-x` are **removed**; two rules were no-ops under that inline column
  definition anyway (`grid-auto-flow`, `grid-auto-columns`), and no test may claim
  otherwise. Lesson kept for the future: **an equal-fraction control assumes short
  labels**; long localized labels need a content-sized layout. Rejected
  repairs, on the record: `min-width: max-content` (inflated tabs, plus an
  overflow whose path is unexplained), `white-space: nowrap` alone (labels
  overflow or overlap their cells), and leaving the official equal fractions as
  they are (labels wrapped).
  **Revision 51 (g-070) — two renderers, and the first-level bar is plain text:**
  `tabs()` drew the whole page's tab strips until this revision, and it still
  draws every **sub-group** strip: `mainTabStrip()` is added for the first-level
  bar alone, while `tabs()` keeps drawing the chip family for its sub-group
  selectors — `mine-layer`, `advanced-layer`, `history-layer`, `view` and the
  overview filter groups, `full-origin`, `import-mode` and `preset-mode` (eight
  rendered call sites across the entry and the chunks, read off the source, not
  assumed). The split is deliberate: one function carrying two visual languages is
  the drift it prevents, and no sub-group selector moves.
  What the first-level bar is, and why:
  - **Plain text.** No fill, no stroke, no radius — the chip's selected
    fill/stroke pair belongs to the other family. Unselected labels take
    `labelSecondary`, the selected one `labelPrimary` plus a stronger weight.
  - **A 2px underline indicator on the selected tab**, drawn `bottom: 0` inside
    that button (the button's own bottom padding is the gap) and in
    `stateBusiness`, the accent token the sidebar already tints active rows with.
    It is marked `data-role="tab-indicator"` with `data-tab-indicator="<value>"`,
    so a test asserts both its existence and *which* tab it belongs to.
  - **A faint rule under the whole bar**: the strip's own `borderBottom`, taken
    from the weakest border token on the page (`borderL1`). Everything here is a
    theme token; there is no literal colour in the bar.
  - **Single line, scrollable — not wrapping, and still not equal fractions.**
    The bar is `flex-wrap: nowrap` + `overflow-x: auto`, and every button is
    `flex: 0 0 auto` at its own label's width. There is **no** `flex: 1`, no
    `grid`, no `repeat(n, …)` and no `min-width: max-content`: those are the two
    shapes g-063 caught (labels wrapped; the strip then inflated the row). A
    block-level scroll container is only as wide as its parent allocates and the
    CSS automatic minimum size does not apply to it, so the widest label cannot
    reach an ancestor — which is why this buys the same safety `flex-wrap` did,
    on one line instead of two. `tabs()` keeps its `flex-wrap` for the chip
    family, where the labels are two short ones.
  - **A count on「我的预设」, and only there.** The visible text is
    `我的预设 (N)` / `My presets (N)` — the label, then a slightly smaller,
    slightly weaker ` (N)` span marked `data-role="tab-count"`. `N` is the
    library's **real** entry count, read from the main entry's own `m.presets`
    slot, which g-060 already loads on mount with the same `?session=` as the
    snapshot (§20.2): the count therefore costs **no** extra request, no second
    read and no polling. `N` is drawn only when the read really landed
    (`phase === 'ready'`, a payload that is not a library error, an actual
    `presets` array). 「还在加载」/「请求失败」/「库文件读不出来」 all draw **no**
    suffix at all: **a `(0)` this page cannot stand behind must never appear**,
    and `(0)` is reserved for a library that really came back empty.
  - **A red dot on「高级」, and only there.** A 7px dot in `stateError` (the
    danger token; no literal red), marked `data-role="tab-update-dot"`, sitting
    after the label in the button's flex line. It carries **both** a `title` and
    an `aria-label` — the localized `tabUpdateBadge`（有可用更新 / Update
    available）— so the dot has a readable description and the tab's accessible
    name degrades to 「高级 有可用更新」 rather than to a bare glyph. Its
    condition is the update banner's own test — `update.latest` is a non-empty
    string (§17.2) — **minus one term**: `dismissed` is deliberately *not*
    consulted. Dismissing closes the banner (§17.10); it cannot un-happen the
    release, so the dot survives the dismissal on purpose (asserted both ways).
  - **What did not move.** The markers the tests and the panel binding read are
    unchanged: `role="tablist"` / `role="tab"` / `aria-selected` / `tabIndex` /
    `data-tab-group` / `data-tab-key` / `data-tab-value`, the six values and
    their order, `data-active-tab`, the panel binding, and every sub-group
    selector `tabs()` still draws — each keeps its own `data-tab-group`/`data-tab-key`
    and its chip look. The focus ring is left to the Host's default
    with `outline-offset: -2px` (the shell's own inset offset), so it stays
    visible inside the scrolling box.

### 13.5 Second confirmation is required

Every destructive action renders a `data-region="confirm"` card first, carrying
`data-confirm-kind` (`mine-reset` | `legacy-clear` | `reset-layer` | `import`),
naming the affected layer or the change counts, stating that the action cannot
be undone, and offering `data-action="confirm-yes"` / `data-action="confirm-no"`.
No request is sent before `confirm-yes` — asserted for all four kinds.

The card is a **viewport-anchored modal**, not a card in the page flow: it
renders inside `data-region="confirm-overlay"` (`position: fixed`, all four
insets `0`, `display: flex` centering its child both ways, `z-index: 1000`), and
carries `role="dialog"` and `aria-modal="true"` itself. The trigger can sit
anywhere on a long panel —「恢复默认」 is at the bottom of「我的 Prompt」— and an
inline card landed *above* the trigger, off-screen for a scrolled page and
pushing the panel down as it appeared. The overlay is a backdrop only: it closes
nothing by itself, so the exits are exactly `confirm-yes` and `confirm-no`, and
the panel never carries the card.

The dialog's copy is set in **three levels**, and the grouping is structural
rather than one uniform `gap`: `data-role="confirm-body"` holds the lead
sentence (the action itself — 13px, `fontWeight: 500`, `labelPrimary`) above the
sentence that explains it (13px, `labelSecondary`), both at `lineHeight: 1.6`
because zh and en sentences wrap inside the 480px card;
`data-role="confirm-irreversible"` is the warning strip (12px,
`lineHeight: 1.5`, `stateError`, a 3px left border) and states the
irreversibility **once** — the sentences no longer repeat it; and
`data-role="confirm-actions"` holds the two buttons behind a top divider. The
card states its own padding (`16px 18px`).

An import always previews first: `import-apply` is disabled until a `dryRun`
plan is on screen, and the click opens the confirmation card rather than writing.

### 13.6 The reserved name is asserted against the host constant

The client hardcodes `prompt-setting:custom-prompt` (a browser module cannot
import host code), and `test/client.test.mjs` imports `CUSTOM_SECTION_NAME`
from `core/custom.js` and asserts that the name in the save body and in the
delete URL equals it **character for character**. The two copies cannot drift
apart silently.

### 13.7 The「查看范围」picker is collapsed by default, and lives inside「我的 Prompt」since Revision 52 (g-016; the search box holds the user's own query since Revision 31, g-047)

Measured in the real settings shell at 1440×900 before this revision: the
expanded selector was ~500px tall (search box + the grouped tree + paging +
pinned rows + four lines of help), which pushed `data-region="tabs"` to
`y≈789` and `data-region="tab-panel"` past the 900px fold — the page opened
with **no tab content visible**. The selector is therefore a disclosure.

**The card is one block, rendered inside「我的 Prompt」(g-055; moved there by
g-071).** The card is rendered inside `data-region="prompt-block"`, which carries
one sentence saying what the scope decides. The block has **no heading of its
own**: `mineHeading` is rendered once, by the mine panel, so the same title is not
listed twice — that panel's `h3` is still its first child, and the block follows
it. The 3px leading rule is stated **once**, by the panel that contains the block
(g-071: two nested copies would draw two parallel bars a few pixels apart and read
as two blocks — the reading the rule was introduced to prevent). The mine panel
states its own write target as a **read-only** line (`data-region="mine-target"`,
`data-mine-target-layer` / `data-mine-target-scope`) directly below the block. The
collapse rule and every frozen marker below are exactly as they were, the card is
still one instance, and the panel gained **no** second way to change the scope.

**The picker moved into the mine panel, and the other tabs carry no scope surface
(Revision 52, g-071; the read-only echoes withdrawn in R4).** g-055 kept the block
above the tab bar and fixed the *reading* instead; the owner then corrected the
position itself. Where the block renders is where it belongs:「我的 Prompt」is the
only surface this scope writes to. Consequently:

- the chrome above the tab bar holds **two** things now (the title row and the
  status line) and no scope-shaped node at all. `data-region="prompt-block"` exists
  **only** inside `data-region="mine"`, and the first-screen budget was re-derived
  from the smaller spend (128px above the tab bar, asserted by
  `chromeAboveTabsPx`; the hard first-screen ceiling is unchanged);
- **R4 withdrew the read-only scope notice this revision first gave the other
  tabs.** g-071 had rendered one line, at the top of its own panel, on
  `presets` / `overview` / `backup` / `advanced`; the owner's real-machine review
  ruled that the page-level scope is not a shared state of those tabs at all —
  each has its own scope semantics (「提示词总览」will carry its own switcher;
  「备份与恢复」should export the whole configuration rather than a range; 「高级」
  is not scope-dependent; 「我的预设」is not tied to this scope either). A line
  none of them may legitimately claim would have shipped a surface the owner
  refused. Decoupling those tabs from this page-level value is **g-073**, and
  until then they keep taking their numbers in the page scope exactly as they did
  before g-071. So the page states the scope in **exactly one** place again — the
  block inside「我的 Prompt」— and no other tab renders any scope node at all;
- 「版本历史」never carried such a line, and that remains true: since Revision 19
  (g-038) that tab has its **own** scope, stated a few lines further down by
  `data-region="history-scope-summary"`. A page-scope line there would claim a
  range the log below it was not read in;
- nothing about the **value** changed: `m.sessionArg` still scopes the snapshot,
  the override reads, the export/import range, the presets request and which layer
  a save lands in (§13.7's last paragraph below is unchanged). Only the picker's
  position changed.

**Collapsed (the default).** The card is `data-region="session"` with
`data-scope-open="false"` and renders **exactly one row**:
`data-region="scope-summary"`, holding the heading, the readable name of the
current scope (`data-role="scope-summary-label"`: `sessionGlobal` for the
global scope, `sessionCurrentLabel` for a session, filled with the session's
readable title — or the raw id when no session service is available), an
optional one-word degradation hint (`data-role="scope-summary-hint"`:
`scopeSummaryManual` when `useSessions` is absent/threw, `scopeSummaryFlat`
when `useWorkspaces` is absent/threw), and **one** switch.

**The switch.** `data-action="scope-toggle"` is the same button in both
directions: `aria-expanded` and `data-expanded` report `m.scopeOpen`, its label
is `scopeEdit` (「更改」) when shut and `scopeCollapse` (「收起」) when open.
This is the row-expansion convention of DSH's own settings rows and of this
plugin's workspace header (§13 of g-012's work, `NOTES.md` §90).

**Expanded.** Only then are the Revision 3/4 selector body nodes rendered:
`data-region="session-pinned"`, the search box (`data-role="session-search"`),
the count line (`data-session-shown` / `-matched` / `-total`), the ARIA tree
(`data-region="session-tree"`, unchanged shape) or the flat
`data-region="session-list"`, paging (`data-action="scope-more"`), the notices
and the help copy. Their behaviour, markers and bounds are **unchanged**; the
collapse only decides whether they are rendered at all. While collapsed, none
of those nodes exists (`session-tree` / `session-pinned` / the search input are
asserted absent, not merely hidden).

**Picking a scope closes the picker.** `pickSession` (a row click or Enter on
the highlighted row), `useCurrent` (the pinned current-view entry),
`useTypedId` (「按该 id 查看」), `useGlobal` (the pinned global entry) and
`applyManual` all set the disclosure back to collapsed, and the summary label
follows the new scope in the same render. Browsing actions — typing in the
search box, toggling a workspace group,「显示更多」 — deliberately do **not**
close it: they do not finish the choice.

**The search box belongs to the user (Revision 31, g-047).** `data-role="session-search"`
holds the query the user typed and nothing else: `pickSession`, `useCurrent` and
the Enter-over-a-highlighted-row branch all move the **selection** without
writing a label into it. Its `placeholder` is `sessionSearch` in every state (the
`sessionCurrentLabel`-filled placeholder is retired), and its value is what
`filterSessions(...)` reads, so the candidate list is only ever narrowed by the
user's own words. 「当前选中」 is answered where it belongs — the summary label
`data-role="scope-summary-label"`, the `data-role="session-current"` line and the
pinned entry's selected state — never by overwriting the box. The「全局」entry and
`Esc` still clear the query (Revision 31 leaves that alone).

**This picker no longer feeds the version history (Revision 19).** It scopes the
snapshot and the override reads of **「我的 Prompt」**; the version history reads
its own scope (§13.3) and is not a consumer of this one. Before Revision 19 the
same value was appended to the history request as `?session=`, which is exactly
why the log looked like it lost records when the scope moved.

**Revision 55 (g-073) narrows that sentence to what it now means.** At
Revision 55 the value scoped two reads — `GET /snapshot` and `GET /overrides`,
both asked for the write target's own workspace; Revision 57 adds the summary's
`GET /assembly-status`, and nothing else follows the value any more:

- `GET /presets` is read **without** `?session=` (§20.2): the library is one
  global file plus per-workspace records, and this panel's scope never described
  it. Its apply / unapply actions are unchanged — those name a workspace from
  their own dialog rows, which was true before this revision too;
- 「提示词总览」reads the snapshot in its **own** scope (§13.2) and 「高级」reads
  `/overrides`, `/snapshot` and `/assembly-status` in its own (§13.4);
- `GET /export` and `POST /import` carry **no** page scope: a backup is the whole
  installation (§10, Revision 53), so which session happened to be selected has
  no business in it (and an import document that names no session is handled —
  an empty workspace layer view is reported as `skipped`, not refused, §11.1);
- the version history keeps its own scope (§13.3).

**Revision 57 (g-084) adds the panel's read-only status summary.** Directly
below the write-target line (`data-region="mine-target"`) and above the note, the
panel renders `data-region="mine-status"` with **two fixed lines**: the latest key
node's two assembly verdicts, and the selected layer's coverage count
(`mineStatusCoverage`; a global scope cannot locate the workspace layer, so its counts are the user layer's). The summary reads `GET /assembly-status` in **this
panel's** scope (`?session=<page scope>`), its own read with its own `{scope,
reload}` cache — never「高级」's selector and never its cache (§13.10). There is
**no** switch in it: `data-action="assembly-toggle"` stays inside「高级」alone.
Its「详情」entry (`data-action="mine-status-detail"`) switches to「高级」and
**pins that tab's selector to this panel's session**, so the destination opens on
the same record; a global page scope carries no session and therefore leaves
「高级」on its own follow-the-current-session default. A global scope issues **no**
`/assembly-status` request at all (the Host keys records by session id) and says
`sessionGlobal` instead. The summary expands nothing: no per-entry reason and no
`data-region="overrides"` list.

So the value is consumed in exactly three places: the snapshot, the override and
the assembly-status reads of this panel, plus the panel's own display of the write
target (`data-region="mine-target"`) and the layer a save lands in. These trees
state it as `data-region="session"` / `data-region="scope-summary"` /
`data-action="scope-toggle"` **inside `data-region="mine"` only** — the other
five tabs render none of those three markers, asserted by direct marker count
(§13.10).

### 13.8 The plugin version on the page (g-029)

The page states **which version of this plugin the host is running**, and takes
it from exactly one place: the `version` field of the ping it already sends
(`GET /prompt-setting/ping`, §1). The client half carries **no version literal of
its own** — asserted against the real file, by quoting the current version and
requiring its absence — because a second copy is a second thing to keep in sync,
which is the drift this display exists to end. The repository URL it links to
comes from that **same** answer (`repositoryUrl`, Revision 17), so neither half
writes one down either.

- **Where it renders (Revision 17):** in the page's **title row**, as a sibling
  of the `h2` heading, marked `data-role="plugin-version"` — the page's identity,
  not a status chip. The **status line renders no version node at all**
  (`data-region="status"` carries the mounted/frozen/build verdicts only), so in
  the **normal render** the placement is unique: exactly one
  `data-role="plugin-version"` node. The two failure cards render **no** such node
  — they have no title row — which is precisely why the machine-readable version
  lives on the **root container** instead: `data-plugin-version` is present in
  **every** render state, so a probe reads one attribute and never has to know
  which state it got;
- **the text** is `v` + the version (`v0.3.3`), or `stPluginVersionUnknown`
  (「版本未知」 / `Version unknown`) when the ping carried no usable one. The
  node's `title` is `stPluginVersion` (「插件版本」 / `Plugin version`);
- **the link:** with a `repositoryUrl` the node is an `a` element whose `href` is
  exactly that URL, with `target="_blank"` and `rel="noreferrer noopener"`, and
  `data-plugin-repository` carries the same URL. With `null` it is a `span`
  marked `data-plugin-repository="unknown"` — **plain text, not clickable** — and
  the version text renders just the same. An unseen URL is never guessed and an
  empty `href` is never emitted: both would send the reader somewhere no manifest
  names. A known URL with an unknown version is still a link. The host only ever
  reports an `http(s)` address (§14.2), so the `href` is always one a browser
  will open;
- **the root container** carries `data-plugin-version="<version>"`: the ping's
  `version` verbatim, or the string `unknown`. **Every** root container carries
  it, in every render state — the real page, the render-failure card
  (`data-renderer="fallback"`, `data-render-state="error"`) and the load-failure
  card (`data-renderer="none"`), the last two always `unknown` — so a probe reads
  one attribute instead of knowing which state is supposed to carry which marker;
- the version (and the URL) come from the **same answer** as the build stamp
  (`data-build`, `data-build-server`, `data-build-match`, §14.3; plus
  `data-build-loaded`, Revision 29): one ping, one host boot, so the facts on
  screen can never describe two different hosts;
- **`unknown`** — the same asymmetry as the build stamp, for the same reason: a
  failed or unreachable ping, a body without `version`, a non-string value
  (`42`, `{}`, `null`), or a string that declares nothing (the empty string, or
  only whitespace). A version no host answered with is **never** rendered: an
  invented number is worse than an honest「未知」;
- a value that **does** carry text is published and rendered **byte for byte**:
  `'   '` is not a version, but trimming the padding off a real one is not this
  page's decision either — only the emptiness check looks at whitespace, and the
  value that is kept and rendered is the ping's own string.

The cost is one attribute, one node and one extra ping field on a request the page
already makes: no new route and no new request.

### 13.9 The upstream update banner and its switch (g-030)

Two surfaces, both fed by `GET /prompt-setting/update-check` (§17):

- **the banner** — rendered above the tab bar (`data-region="update-notice"`) with
  `data-update-available="true"` and `data-update-latest="<version>"`, the
  `<version>` being the host's normalized `latest` verbatim. Inside it: the
  sentence naming both versions, the release link (`data-update-release-link`,
  `href` = the host's `releaseUrl`, `target="_blank"`,
  `rel="noreferrer noopener"` — the `rel` is required, not decorative: without it
  the opened page gets a `window.opener` back into this settings page) and the
  dismissal button `data-action="update-dismiss"`. **Dismissal is view state**:
  it renders `null` afterwards, sends nothing, and writes nothing;
- **the banner exists only for a confirmed newer release.** No update
  (`hasUpdate:false`), no usable information (`hasUpdate:null`: no release yet, an
  unparsable tag, an absent `tag_name`) and every failure (`ok:false`) render
  **nothing at all on the main page** — no banner, no error banner, no red text and
  no notice. This is a background question the user did not ask, so it may only
  ever be silent or useful. Inside the「高级」card the two *undecided* kinds are
  told apart, which is the opposite of blurring them: `hasUpdate:null` — upstream
  answered, there was just nothing comparable — renders one neutral line
  (`data-update-state="unknown"`, `data-update-unknown="true"`, text
  `updateUnknown`), while a **failed** check renders no such line at all. A
  confirmed release renders the version line instead
  (`data-update-state="available"`), and "up to date" renders no line either, so
  the two states are mutually exclusive and the four upstream facts cannot be
  misread as "the plugin cannot reach the network";
- **the switch** — in 「高级」, `data-region="update-setting"` carrying
  `data-update-enabled="true"|"false"`, with `data-action="update-toggle"`
  (`aria-pressed` mirrors the state) and, only while it is on,
  `data-action="update-recheck"`. The state it shows is the **host's**
  `enabled`, never the page's optimism: a `GET` that failed leaves the last known
  state alone, and a refused `PUT` is reported in the existing error notice while
  the switch stays where the host says it is. Turning it on asks once immediately
  (`?force=1`); turning it off sends the `PUT` and stops;
- **zero requests while it is off** (criterion 4). The page keeps a
  `localStorage` mirror (`dsh-prompt-setting.updateCheck` = `'on'`/`'off'`) purely
  so a closed switch survives a reload without a round trip: on mount, a mirror
  reading `'off'` means the page issues **no** update-check request at all, and
  the host's own `check()` reads `preferences.json` first, so a closed switch
  performs no outbound request even if a request does arrive (`?force=1`
  included). Anything other than `'off'` — a missing `localStorage`, a privacy
  mode that throws, a hand-edited value — means "ask once", never "assume off";
- **the mirror's drift is an accepted trade, and it trades in the safe
  direction.** The mirror can disagree with the host: a hand edit of
  `preferences.json` back to `true`, or the same install opened in another browser
  (empty mirror, or still `'off'`), leaves「高级」showing「已关闭」while the
  preference file says otherwise — until the user clicks the switch once, at which
  point the write plus the fresh answer settle both sides. The page does not spend
  a request on mount to reconcile them, because the mirror exists precisely so a
  closed switch costs **zero** requests: **consistency of the display yields to the
  zero-request guarantee**. Neither direction of the drift can produce an unwanted
  outbound request, and both are asserted:
  - mirror `'off'` while the file says `true` — the page asks nothing (a *missed*
    check, never an extra one) and shows「已关闭」until the next click. This is the
    one direction the display can be wrong in, and its cost is display-only;
  - mirror `'on'`/absent while the file says `false` — the page may send the `GET`,
    and the **host** reads `preferences.json` first and answers `enabled:false`
    with **zero** outbound requests; the page then writes `'off'` into the mirror
    from that answer, so the next mount is silent as well;
- the switch renders as a **card in 「高级」**, on by default, next to the
  read-out. It is real UI rather than a documented config file because the owner
  rejected the degradation explicitly: a privacy switch nobody can find is not a
  switch.

`test/client.test.mjs` freezes every branch above, including the two negative
ones that matter most: a failed check paints no error, and a mirrored `'off'`
makes the mount request nothing.

### 13.10 The scope model (Revision 55, g-073)

Before this revision the page had **one** scope and five tabs read it. The
owner's rule (2026-10-16) is that the page-level「查看范围」serves「我的 Prompt」
alone, so the value was narrowed and the two tabs that genuinely need a scope
were given their own. The whole model, in one place:

| surface | what scopes it | marker |
| --- | --- | --- |
| 「我的 Prompt」 | the page's「查看范围」(`m.sessionArg`) | `data-region="session"` inside `data-region="mine"` (§13.7) |
| 「我的 Prompt」 status summary (Revision 57) | the same page scope | `data-region="mine-status"` after `data-region="mine-target"` |
| 「提示词总览」 | its **own** by-workspace, per-session selector | `data-region="overview-scope"` (§13.2) |
| 「高级」 | its **own** workspace selector | `data-region="advanced-scope"` (§13.4) |
| 「版本历史」 | its **own** workspace selector (Revision 19) | `data-region="history-scope"` (§13.3) |
| 「我的预设」 | **no scope** — the library is read without `?session=` | — (§20.2) |
| 「备份与恢复」 | **no scope** — a backup is the whole installation | — (§13.3a, §10) |

Invariants, each asserted in `test/client.test.mjs`:

- **the page scope is consumed by three reads** — `GET /snapshot`,
  `GET /overrides` and (since Revision 57) `GET /assembly-status`, all for
  「我的 Prompt」 — plus that panel's own display of the write target and the layer
  a save lands in. Moving it re-reads neither the preset library nor the
  overview's snapshot, and carries no page scope into `/export` or `/import`;
  `/assembly-status` is now read **twice, each in its own scope**: the summary in
  the page scope (and **not at all** for a global scope), the 「高级」block in its
  workspace selector's scope. The two slots and their `{scope, reload}` caches are
  separate, so neither read can overwrite or re-point the other (Revision 57);
- **a tab-owned scope is read on its first open, on a scope change and on a
  reload — and not when the reader merely comes back** (precised in review R3):
  each such read is keyed by its own scope, and the tab that finds its scope
  already recorded reuses what is on screen. Switching away and back therefore
  sends no request **and** draws no loading frame — the panel keeps its content
  until a genuinely new answer replaces it. A read that was cancelled by a tab
  switch is never recorded as done, so coming back retries instead of resting on
  a stale loading state; a reload of the **same** scope keeps the old content
  visible while the fresh answer is in flight, while a **different** scope drops
  it (another scope's assembly must never look like this one's). Every
  `/snapshot` costs the host two `assemble()` runs (§2.6), so no scope re-reads
  on render;
- **a scope selector is a disclosure** in all three tabs that have one
  (`data-scope-open`, collapsed by default, `data-action="…-scope-toggle"`), and
  picking a value finishes the interaction and drops the search box (§13.7's
  convention);
- **「提示词总览」's dimension is a workspace group, but its value is a session**
  — never the workspace's first one: `/snapshot`'s `session` locates the
  workspace layer file *and* probes the assembly in that session's own scope, and
  the frozen verdict and the variable resolution are per-scope facts (§2.4);
- **「高级」's dimension is a workspace**, because `?reset=true` / `?legacy=true`
  clear a whole workspace file that every session in it shares (§12.1); its
  default value is the current session itself, because the same value names the
  assembly record the status block reads and records are keyed by session id;
- **the other tabs render no page-scope node**, asserted by direct marker count:
  in `presets`, `overview`, `history`, `backup` and `advanced` the tree holds
  **zero** nodes with `data-region="session"`, `data-region="scope-summary"` or
  `data-action="scope-toggle"`;
- **each tab's panel gate follows that tab's own data source** (added in review
  R1-2, and just as binding as the reads above). 「我的 Prompt」 is gated on
  `m.snap`; 「提示词总览」 on `m.overviewSnap`; 「高级」 on `m.advancedSnap`; and
  「我的预设」/「版本历史」/「备份与恢复」 on **no snapshot at all** — the library,
  the log and the transfer document are their own reads, and each renders its own
  phase (the first two show the loading line while their own read is in flight,
  the third issues none until a button is pressed). A page-scoped `/snapshot`
  that fails therefore blanks 「我的 Prompt」 and **nothing else**: gates are
  per tab, never borrowed from another tab's read;
- **the summary's「详情」carries the page scope into「高级」** (Revision 57): the
  entry switches tabs and pins `advancedScope` to `m.sessionArg` when there is
  one, so the destination's `?session=` equals the one the summary was reading.
  With the global page scope there is no session to carry and 「高级」keeps its
  own default (`follow the current session`). The summary itself never renders an
  assembly switch, never lists per-entry override reasons, and never draws
  `data-region="overrides"`.

---

### 13.11 The prompt-injection inspector (g-097)

Two client entries surface the plugin's own read-only injection summary at the
conversation composer. Both are **list** registrations beside the shipped
entries — never a DOM enhancement and never a shadow of the composer:

| Slot | Entry | What it is |
| --- | --- | --- |
| `conversation.input.left` | `order: 10`, id `prompt-setting-prompt-inspector` | One compact icon button in the composer tool row, right of the shipped permission/plan controls. Read-only; it opens the panel. |
| `shell.overlay` | `order: 10`, id `prompt-setting-prompt-inspector-panel` | The frame-level dialog (`role="dialog"`, `data-region="composer-prompt-inspector"`). It lives in the shell overlay, **not** `conversation.input.overlay`: the composer card carries `will-change: transform`, so a `fixed` panel inside it would resolve against the composer and be clipped. The shell overlay layer is click-through (`pointer-events: none`), so the scrim and the panel both opt back in explicitly. |

Both entries read the same three existing `GET`s (`snapshot` / `overrides` /
`assembly-status`); without a Session no request is issued, and nothing here
writes. The panel lists one row per `effective.sections` (payload order,
`index: null` included, characters = `text.length`), expands a row's effective
text in place, reports each layer's coverage and the injection instant, and
closes through the close button, the scrim click or Escape — focus returns to the
composer editor. Per-row `data-section-*` / `data-inspector-*` attributes are the
probe surface; no class name is part of the contract.

**g-101 — the body is four tabs plus a standing conclusion block.** The panel
renders a `role="tablist"` (`data-inspector-tablist`) as a sibling **above** the
scrolling body, so a long list scrolls without taking the tabs away. The
tablist's `aria-label` is the dedicated `inspTabsLabel` key (g-102) — "Assembly"
names the whole panel, not what these four controls switch between; it holds
four `role="tab"` controls — 分段 / 已提交 / 上下文 / 累计 system/message —
labelled by the existing `viewSections` / `inspCommitted` / `inspContexts` /
`inspMessages` keys: the tab labels add no string of their own, and carry no
count. Each tab has `data-inspector-tab` (its key), `data-inspector-tab-active`
(`"true"` only for the active one), an `id`, `aria-selected`, and a roving
`tabIndex`; **only the active tab carries `aria-controls`**, pointing at the one
mounted panel. Exactly one `role="tabpanel"` (`data-inspector-tabpanel`,
`aria-labelledby` = the active tab's `id`, `tabIndex="0"` so a panel without
focusable content is still reachable by Tab) is mounted at a time, and it keeps
that view's existing `data-inspector-block` value (`sections` / `committed` /
`contexts` / `messages`) together with its empty-state and committed-unavailable
semantics. The three inactive tabs have no `aria-controls` at all: their panels
are not mounted, so pointing at them would dangle. The active indicator is a **separate, conditionally rendered element**
(`data-inspector-tab-underline`: absolutely positioned at the tab's bottom, 2px
high, business colour), mounted only inside the active tab; an inactive tab
therefore has no underline element and no border, ring or marker at all. 分段 is
the default on every open — the choice is not persisted. The reset is
**render-time**: the choice is stamped with the seat's `openEpoch`, which every
open bumps, so the very first painted frame after a close→open is already 分段.
An effect-based reset would paint the previous tab for one frame first, which is
why the panel does not use one (g-102). Click and ←/→/Home/End switch tabs (the
arrows wrap; Home/End jump to the ends); a switch is local state only, so it
issues **no** request and does not re-read the three `GET`s. Below
the tab content, `data-inspector-conclusion` always carries the unchanged
`layers` + `assembly` blocks, the frozen fact and the injection time; it never
switches with the tab. The top summary and the panel-root
`data-inspector-total-*` keep reporting **all** views' totals regardless of
which tab is showing.

> **Never paint tab state with `border*` (0.3.0 rework).** React removes a
> per-state longhand (`borderBottomColor`) from the inline style when the tab
> loses `aria-selected`; once the shorthand has been expanded into longhands,
> the `transparent` it once carried is not remembered, so the colour falls back
> to `currentColor` and a stray 2px line is drawn under the previously active
> tab (the 630363e white line). The indicator is an element for exactly this
> reason — do not reintroduce a border, shorthand or longhand, for it.

## 14. Client build stamp (Revision 6; the bundle ships chunks in Revision 29)

### 14.1 The problem this answers

A settings tab runs the `client.js` it was handed when its module was loaded. In
DSH 0.1.7-rc.2 that is **not** normally the end of the story: the client half
carries an HMR path for plugins (`@deepseek-ai/dsh-client-hmr` subscribes to the
SSE channel `/plugins/events` and, on a `rebuilt` frame for this plugin id, calls
`ctx.modules.entries.reload(id, rev)`; `@deepseek-ai/dsh-client-modules`'
`replace()` then prefetches, tears the entry fiber down, re-`import`s and refreshes
it). A rebuild therefore usually reaches an open tab within milliseconds, **without
reloading the document**.

What is left, and what this stamp is for, is the case where that did not happen:
the page is running bytes that are not what the file says, because the HMR path did
not do its job for this tab (the event stream is broken, blocked, or was unhealthy
when the tab booted) or because the write has happened and the `rebuilt` event has
not arrived yet. In exactly those cases "the fix is not visible" and "the page is
not the current bytes" look identical on screen, and until Revision 6 nothing on
the page said which bytes it was running. (On this machine `Cmd+Shift+R` is taken
over by DSH, which removed the easy manual check as well.)

### 14.2 `clientBuild` in the ping

`GET /prompt-setting/ping` answers the stage 1A shape plus the fields added since
(`clientBuild` here; `repositoryUrl` in Revision 17, §13.8; `launchKind` in
g-036, §18.8). The body
below is a **shape example**: `hash`, `size` and `mtime` all move with the
bundle's bytes and the file's timestamp, so the numbers in it are placeholders —
not this machine's (and not any machine's) current values. Comparing them with a
live probe would read a normal rebuild as a defect.

```json
{
  "ok": true,
  "plugin": "dsh-prompt-setting",
  "version": "0.3.3",
  "repositoryUrl": "https://github.com/zangxx66/dsh-prompt-setting",
  "time": "2026-09-28T12:00:00.000Z",
  "clientRenderer": "fallback",
  "clientReportedAt": "2026-09-28T12:00:00.000Z",
  "clientBuild": {
    "hash": "7065b7d2",
    "size": 240949,
    "mtime": "2026-09-28T11:58:31.000Z",
    "chunks": [
      { "name": "client.advanced.js", "hash": "523d25ee", "size": 21505, "mtime": "2026-09-28T11:58:31.000Z" },
      { "name": "client.history.js", "hash": "2887cc6c", "size": 48609, "mtime": "2026-09-28T11:58:31.000Z" },
      { "name": "client.overview.js", "hash": "f66cd1b0", "size": 23533, "mtime": "2026-09-28T11:58:31.000Z" },
      { "name": "client.transfer.js", "hash": "c8af8793", "size": 9759, "mtime": "2026-09-28T11:58:31.000Z" }
    ]
  },
  "launchKind": "cli"
}
```

The real values come from the probe itself (or `clientBuildInfo(path)`) against the
file in question. As a reference point, this package at the commit that introduced
§14 recomputed offline to `hash: "63cf17c0"`, `size: 248093`
([`NOTES.md`](./NOTES.md) §82); any later edit of `client.js` is expected to move
both.

- `hash` — 8 lowercase hex digits: **FNV-1a 32** of the marker region (§14.4);
- `size` — the length of that region in **UTF-16 code units** (not bytes: see
  §14.4 for why the browser and the host can only agree on this length);
- `mtime` — the file's modification time as an ISO 8601 string;
- `chunks` — **Revision 29**: the host's digests for **every chunk file this
  bundle serves**, in file-name order, each `{name, hash, size, mtime}` carrying
  the same three fields with the same meaning as the entry's (the chunk's own
  marker region, its code-unit length, its mtime). The set is exactly the flat
  siblings of `client.js` whose name matches the module loader's own `client.*.js`
  pattern (`core/store.js` `CLIENT_CHUNK_PATTERN`). A chunk whose markers are
  unusable is **omitted** rather than reported with a fabricated digest, and an
  unreadable directory answers `[]` — never a guess (§14.4). `[]` is also the
  honest answer for a host that serves no chunk, and the page reads it as
  "nothing beyond the entry to check";
- `repositoryUrl` — **Revision 17**: this package's own repository, derived at
  import time from its `package.json` (`repositoryUrlOf`: `repository.url`, else a
  bare `repository` string, else `homepage` — each with its git decoration
  `git+…​.git` or `#fragment` removed, trailing slashes folded), or `null` when the
  manifest declares none **or** declares something that is not an `http(s)`
  address (an SSH remote is not rewritten; see §13.8). It is answered here so the
  page can link the version without either half writing a URL down;
- `clientBuild` is **`null`**, with the rest of the response unchanged and the
  status still `200`, when the bundle cannot be read, or when it is readable but
  its marker region is unusable (markers removed, duplicated or reversed). A
  fabricated digest here would be read as「过期」, so「unknown」is the answer;
- `launchKind` — **g-036**: `"cli"`, `"desktop"` or `"unknown"`, the shape this
  Host was started in, judged from the official `profileContext.name` (§18.8).
  It is the field the page selects its restart copy with; `"unknown"` is also
  what a **pre-g-036 Host's absence of the field** means to the page, so both
  halves agree on the three states without a version check.

**How it is computed is part of the contract: on every request,** by reading the
file this process publishes (`fileURLToPath(new URL('./client.js', import.meta.url))`
of the installed package), never from a cache, a constant or a build-time value.
A cached stamp would keep claiming「一致」after the file changed — i.e. it would
lie exactly when it matters. The read is one `readFileSync` per probe and the
probe is never on the assembly path, so this costs nothing per turn.

Reading a file per request is the deliberate exception to §5.5's "read once, hold
in memory": the override layers are configuration, where a stale cache is a bug;
the stamp is a claim about *the bytes on disk right now*, where a cache would be
the bug.

### 14.3 The three states, and why the third exists

The page fingerprints itself — the running factory's own source, via
`factory.toString()` — and compares it with the field above. It publishes the
result on the root container:

| `data-build-match` | When | What the page renders |
| --- | --- | --- |
| `"true"` | both digests answered and are equal, **and** the chunk half agrees | tag「与宿主一致」 |
| `"false"` | both digests answered and differ, **or** a chunk disagrees | tag「页面版本已过期」 + `data-warning="client-build-stale"` |
| `"unknown"` | anything else — including an incomplete chunk comparison | tag「构建戳未知」 + `data-warning="client-build-unknown"` |

- `data-build` — the page's **own** digest (or the string `unknown` when it could
  not compute one);
- `data-build-server` — the host's digest as reported (or `unknown`);
- `data-build-match` — the verdict above;
- `data-build-loaded` — **Revision 29**: the chunks this page has **really
  loaded**, as `<name>:<hash>` pairs joined with `,`, or the string `none` before
  the first one. Each hash is what that chunk computed from its own
  `chunkFactory.toString()` (its own marker region, §14.4), so a probe can read
  which parts of the split bundle have actually run in this tab without asking
  the page to render a tab. The attribute follows a chunk **as soon as it
  arrives** — the page subscribes to the load and re-renders its root container
  for it — so a reader sitting on the tab that fetched the chunk never sees
  `none`, and the third check below runs without any tab switch. That is a
  behaviour and not an implementation note: it was a real defect before it was
  asserted (`NOTES.md` §122).

**The chunk half of the verdict (Revision 29).** The entry digest alone cannot
see a chunk, so the verdict compares three things, in this order:

1. the entry's own digest against the host's (`data-build` vs `data-build-server`)
   — a difference is `"false"`;
2. the **manifest** written inside the entry's region
   (`client.js` `CHUNK_STAMPS`, so it is part of `data-build`) against the host's
   `clientBuild.chunks` — item by item, both ways. A digest that differs is
   `"false"`; a chunk one side knows and the other does not is `"unknown"` (the
   comparison is incomplete, and an incomplete comparison may never be rendered
   as「一致」);
3. the digest every chunk this page has **really loaded** reported of itself
   against the host's list — a difference is `"false"`.

A host that sends **no** `chunks` field at all, **or sends `null` for it**, is a
pre-Revision-29 host as far as this page is concerned — the two spellings mean the
same thing ("I have no chunk list to offer"), because a host that predates the
split omits the field and a host that cannot answer should not have to invent an
empty list. It is met with the old answer: equality of the entry digests is
「一致」, because there is nothing on either side to contradict it. Once this page
has loaded a chunk, though, an answer that says nothing about that chunk is no
longer enough — the verdict becomes「未知」, never「一致」. An **empty array** is
different: it is a claim ("I serve no chunk"), so it is compared like any other
list and an entry that declares a chunk becomes「未知」against it. A `chunks` value
that is neither absent/`null` nor an array of `{name, hash}` strings is refused
**whole** and reads as「未知」: a half-read list could hide the one chunk that
changed.

`"unknown"` covers: an older host that does not send `clientBuild`; a host whose
bundle is unreadable (`clientBuild: null`); a `client.js` whose markers were
edited away; a failed or unreachable ping; and — since Revision 29 — a chunk list
the two sides do not share. **None of those may ever be rendered as
「过期」**: the whole point is to stop chasing a bundle that is fine. The
asymmetry is deliberate —「一致」 and「过期」 each require a real digest on both
sides, so the only unsupported verdicts degrade to「未知」, and the page's own
digest is reported even then (the page always knows what it is running, even when
it cannot compare).

The comparison cannot say which side is *newer*; `false` means "these are
different bytes", and it is a statement about **this page against the file on
disk**, nothing more. What to do about it follows from §14.1 rather than from the
digest alone:

- `"true"` — normal. The tab is running the bytes the host is publishing;
- `"false"` — the tab really is not on those bytes. First action: reload the page.
  Because `clientBuild` is re-read from disk and DSH's reload trigger is not
  (§14.5), a `false` that survives a reload means the DSH side did not rebuild/notify
  — a broken or blocked `/plugins/events` stream, an unhealthy watch, or the window
  before `rebuilt` — and that is not something this plugin can fix;
- `"unknown"` — not comparable. Nothing is claimed, and nothing should be concluded.

The page's copy says「页面版本已过期」for `false` because that is the ordinary case
(a tab that missed the reload), but the honest reading is「本页不是当前字节」, and
the reader is told to reload rather than told a story about why.

### 14.4 The region, the normalization, and what this cannot claim

**Every file in the bundle carries exactly one pair of marker comments, inside
its own factory body:** `/* @build-fingerprint:begin */` and
`/* @build-fingerprint:end */` — `client.js` and every `client.*.js` chunk it
loads (Revision 29). The region is the text **between** them and it must cover
*that* factory's entire body — anything outside it could change without moving
that digest, which would be a silently false「一致」. Both flags are test-asserted
against the real files (`test/build.test.mjs`), as is the requirement that each
marker occurs exactly once **in its file**: two markers would make the region
ambiguous, and an ambiguous region is refused (`null` ⇒「未知」) rather than
resolved arbitrarily. (The entry file assembles the marker text from two string
pieces for exactly this reason: a literal copy of the marker inside the region
would be that second occurrence.)

Before hashing, both sides apply the same normalization: drop one leading BOM,
and fold `\r\n`/`\r` to `\n`. Without it, any hop that rewrites line endings
between disk and browser would fabricate a mismatch out of a non-difference.

The digest is FNV-1a 32 over **UTF-16 code units** of the normalized region, not
over UTF-8 bytes, and `size` is that code-unit count. That is the only length
both halves can compute: the browser has no `Buffer`, and `readFileSync(path,
'utf8')` plus `charCodeAt` reproduces the server side exactly. The algorithm is
pinned by its official test vectors in `test/build.test.mjs`, so a change to the
prime, the offset or the order cannot pass by agreeing with itself.

**The transport assumption, checked as far as static reading goes (see NOTES.md
§81.1):** the browser must run the same region text that is on disk. The bundle the
client actually evaluates is not the raw file — `@deepseek-ai/dsh-client-modules`
concatenates the enabled plugins' bundles and, per resource, strips a trailing
`//# sourceURL=` / `//# sourceMappingURL=` trailer and appends a newline if the file
does not end in one (`prepareSource`), then separates resources with `;\n`
(`buildComboScript`). Every one of those edits is applied **outside** the marker
region — at the very end of the file or between files — so the region survives
verbatim and the self-digest still matches. What has *not* been observed is the
payload a real browser receives, byte for byte, so this stays an item in NOTES.md
§81.1 rather than a verified claim here. Should any transform ever touch the region
(minification, comment stripping, rewriting), the two digests would differ and the
page would show「过期」: the visibly wrong direction — a rewrite can never be
reported as「一致」 — but wrong all the same.

**Accepted limitation, also stated rather than hidden: the region is one
function's *body*.** `begin` has to be the body's first statement and `end` its
last, so everything that wraps the function — the file header comment, the
`window.__ModuleLoader__.load({` call, the `id:` line, the `factory:` line and the
closing `};` / `},` / `});` — sits **outside** it. Editing only those lines
therefore does not move the digest, and a tab running the older bytes would report
`data-build-match: "true"` (a false「一致」; never a false「过期」). The alternative
does not exist: the page's only access to its own bytes is `factory.toString()`, so
markers moved outside the function would simply not be seen by the self-check. The
boundary is acceptable because what lives outside is comments and binding lines —
the registration surface — whose edits are both rare and loud. See NOTES.md §81.5.

**Revision 29: what covers the chunks.** A chunk's bytes are not in
`promptSettingFactory.toString()`, so "the region is the whole implementation" is
no longer true and cannot be made true — the page still has no way to read a file
it has not run. The coverage is therefore explicit and threefold, and each layer
has a negative control in `test/build.test.mjs` / `test/client.test.mjs`:

1. **Each source file carries its own one ordered marker pair** — the entry, and
   every `client.*.js` chunk, with the markers inside *that* factory's body. A
   chunk's digest is computed by the host from the file and by the page from
   `chunkFactory.toString()`, over the same region text, exactly as for the entry.
   The uniqueness requirement is per file: two markers in one file are refused
   (`null` ⇒「未知」) rather than resolved arbitrarily.
2. **The entry's region carries the manifest** `CHUNK_STAMPS` — the file names
   and digests the entry was written against. Because the manifest is inside the
   region, it is part of `data-build`: adding, renaming, dropping or re-declaring
   a chunk moves the *entry's* own digest, even before any comparison. The
   manifest is kept true by `scripts/client-chunks.mjs` (a dev-time tool, not a
   build step: it rewrites one array in `client.js`, and the published artifacts
   are the same files that were edited) and is asserted against the bytes by
   `test/build.test.mjs`.
3. **The host reports every chunk it serves** (`clientBuild.chunks`, §14.2) and
   the page compares that list with the manifest and with the digest each
   *loaded* chunk reported of itself (§14.3).

That is what makes the hard invariant hold after the split: **every source file
that can change the running page moves a digest the comparison looks at.** The
entry moving is the ordinary case; a chunk changing moves the host's per-chunk
digest, which the manifest then contradicts; a manifest edited by hand moves the
entry's digest. There is no path in which a file changes and the page still reads
「一致」 — the worst case is「未知」(an incomplete comparison), which is the safe
direction. What is *not* covered is still the wrapper text of each file (the
header comment, the `load({` call, the closing braces): the boundary above applies
per file, unchanged.

### 14.5 What this stamp is not: content fingerprint vs. DSH's served artifact

The two digests being compared do **not** come from the same mechanism, and the
difference matters in one window:

- `clientBuild` is a **content fingerprint**: the host re-reads the file on every
  probe, so it always describes the bytes on disk *right now* (§14.2);
- what the page is running is whatever DSH last handed it. On the host side
  `@deepseek-ai/dsh-client-modules` captures the bundle when it publishes a
  generation — `rebuilt(id)` computes
  `artifactRevision(baseline) = framedHash("plugin-artifact", [String(mtimeMs), String(ctimeMs), String(size)])`
  and **returns without reading or notifying when the rev is unchanged**; only a
  changed rev makes it re-read the file and notify the SSE channel, after which the
  client reloads that entry (§14.1). The trigger is therefore **metadata**
  (mtime/ctime/size), and the bytes the page gets are the ones captured at that
  moment.

Consequences, stated rather than discovered later:

- between a write and the `rebuilt` that follows it, the two can legitimately
  disagree. Reporting `false` there is **correct**, not a false alarm: the page
  really is not running the current file.
- a `false` does **not** promise that reloading the page will fix it. If DSH has
  not rebuilt (watch unhealthy, event stream blocked, a rev it considers unchanged),
  a reload can be served the same older artifact. "Refresh and it will be new" is
  not something this stamp — or this plugin — can claim; that is DSH's cache and
  watch semantics, and the honest instruction is §14.3's: reload first, and treat a
  surviving `false` as a DSH-side condition to investigate.
- conversely, `true` says nothing about HMR health: it only says that at the moment
  of the probe the running bytes and the file agreed.

**Revision 29: a chunk's URL is bound to the *entry's* rev.** The loader builds a
chunk URL as `/plugins/<pkg>/<file>?rev=<the entry row's rev>`
(`@deepseek-ai/dsh-client-modules` `chunkUrl`), and that rev is DSH's artifact
revision of **`client.js`** alone — `framedHash("plugin-artifact",
[mtimeMs, ctimeMs, size])` over the entry file's metadata. Two consequences, both
stated rather than discovered in the field:

- **Editing a chunk without touching `client.js` does not make an open tab fetch
  the new chunk.** The served URL is byte-identical (same path, same rev) and the
  response is `immutable`, so nothing re-fetches it. During development: touch
  `client.js` — or restart the Host — after a chunk-only edit. In a release this
  cannot happen, because a changed chunk always comes with a changed entry (the
  manifest is inside the entry's region, §14.4).
- **`clientBuild.chunks` is still read from disk on every ping**, so the *stamp*
  does move on a chunk-only edit even when the tab cannot: the page then reads
  「不一致」, which is the correct verdict — the running chunk really is not the
  served one.

This is a DSH-side mechanism, not something this plugin can change; it is recorded
here and in `NOTES.md` so the next person to edit a chunk does not spend an
afternoon on a cache that is behaving as documented.

## 15. The owned prompt section and the write lock (Revision 7; lastness added in Revision 8)

### 15.1 The reserved name and the registration

The Host half registers **one** prompt section of its own during `apply`, through
`ctx.systemPrompt.section({...})`:

```js
{ name: 'prompt-setting:custom-prompt', order: 1000000, text: '', interpolate: false }
```

- **Transition notices.** On DSH 0.3.0+ the definition also carries
  `replacement` and `retirement` (enumerable getters, resolved from the Host's
  language when read). They are not part of the four frozen fields above and are
  ignored by older hosts; §15.11 is the authority for their copy, their fallback
  and the waterfall that picks replacement vs retraction.
- **Reserved name.** `prompt-setting:custom-prompt` is simultaneously the name of
  the registered section and the name of the one override every write route
  accepts (§15.5). It is namespaced on purpose: the shipped section names are the
  unprefixed `harness:` / `deployment:` / `tool:` families (a preset may add
  `preset:*` / `session:*`), and `systemPrompt.section()` refuses a duplicate name
  within a layer, so a `prompt-setting:`-prefixed name cannot collide with a
  section this repository ships.
- **`order: 1000000`.** The shipped package's own placement table
  (`@deepseek-ai/dsh-system-prompt`, the `SECTION_ORDERS` table at the top of
  `lib/index.js`) defines its maximum as `DEPLOYMENT_PERSONA_SUFFIX = 10200`. The
  promise this value buys is exactly: **this plugin's section sorts after every
  section the DSH repository defines.** Another plugin may legitimately register a
  larger finite order — the platform documents external contributions as free to
  place themselves anywhere — and when one does, its section sorts after ours.
  That is the documented boundary of what an `order` value can promise, not a
  violated invariant. Revision 8 closes the **practical** half of that gap — a
  third party that appends its section in an outer waterfall listener — without
  changing what `order` promises; see §15.10.
- **`text: ''`.** Empty at registration (§15.2).
- **The user's text is never read on the assembly path.** It reaches the section
  through the existing override engine — a `replace` whose name is the reserved
  one, applied by the one `system-prompt/assemble` listener — so this revision adds
  no configuration read, no IO and no new branch to that path.
- **The disposer is accounted for like the other two effects.** Registration goes
  through the same `registerEffect` guard as the route and the listener, so
  unloading the plugin, or a later step of the same mount failing, removes the
  registration instead of leaving a name in the global layer that a remount would
  collide with (§15.9). The registration is the **last** of the three effects: the
  rule is most-likely-failure-first, so the failure a real profile actually hits
  (a duplicate route prefix) happens with the least to undo.

### 15.2 Zero contribution when unconfigured

An empty section survives into `assembly.sections` — a waterfall listener can see
it — but the shipped `renderPrompt` drops it in its
`.filter((text) => text.length > 0)` pass. So **an unconfigured install renders a
prompt byte-identical to a profile without this plugin**, which
`test/integration.test.mjs` asserts against the real renderer rather than against
our own copy of it.

Two consequences to plan for, both intended:

- `base.sections` and `effective.sections` in the snapshot **do** gain one entry
  (ours, empty, last). Anything comparing those arrays to a Revision 6 baseline
  must expect it; anything comparing the **prompt** must not see a difference.
- The section is always registered, so a `complete: true` collapse (§15.4) can
  throw it away — see that subsection.

### 15.3 Why `interpolate: false` is a requirement

The shipped renderer scans every section that does not carry `interpolate: false`
and **throws** on an unknown variable name, on a variable whose provider returned
`undefined`, on a `{{...}}` group whose inner text is not a valid variable name,
and on a malformed group that has a later `}}`. A provider throwing fails the
whole pre-step — there is no per-section fallback.

User text is arbitrary, so a user who typed one `{{reference}}` would otherwise
break **every subsequent turn** of that session, not just the turn that wrote it.
With `interpolate: false` the renderer hands the text back byte for byte: no scan,
no substitution, no throw. `test/integration.test.mjs` asserts both halves — the
literal round trip *and*, as a control, that the very same text in an
interpolating section does throw.

The price is stated plainly: with this flag, a reference a user writes into their
own prompt is **never** substituted, so `{{model}}` in「我的 Prompt」reaches the
model as those literal characters. That is the default trade — the field is free
text, not a template language.

**Revision 11 made the flag a choice; Revision 15 made the flag permanent
again — and moved the choice somewhere safe.** The default is still `false` and
the section is still registered with `false`; what Revision 15 removed is the
runtime flip, so the strict renderer can never be aimed at this text at all
(§16.9). The user's choice now governs the plugin's own expansion of the text,
which the write face still validates (§16). Nothing in this section changes while
the switch is off, and nothing in it can change while the switch is on: the flag
itself is constant.

### 15.4 `complete: true` still wins, and the snapshot says so

The reserved section is an ordinary section: it is registered in the global layer,
and a scope that has an active `complete: true` section collapses to that one
section after the waterfall. In such a scope:

- the user's text does **not** reach the prompt, because the entire section list is
  replaced by the complete section;
- the snapshot reports it rather than hiding it: `frozen: true` with the
  `frozenSection` and `frozenReason` Revision 3 already defines (the verdict is
  proven by the survival probe, not guessed), the reserved override appears in
  `effective.sections` with `applied: false` and
  `reason: "the section was removed from the assembled result"`, and every entry
  is `overridable: false`.

This is the same degradation §2.4 and §7 already describe for any section, applied
to ours; the UI half must state it in the「我的 Prompt」panel rather than let a
user write text that silently does nothing. Revision 9 pins that half down: the
blocking block carries `data-warning="mine-frozen"` **and**
`data-mine-frozen="true"` with its `data-mine-frozen-certainty`, the state line
carries `data-mine-effect` (`"none"` for a certain freeze, `"unknown"` for the
§2.4/§7.2 unknown case, `"next-turn"` otherwise), and every success wording in a
frozen scope is the conditional form — a stored write can never read as an
effective one, and an unknown verdict is never relabelled as a frozen session.

### 15.5 The write lock, precisely

The complete matrix for `PUT /prompt-setting/overrides`:

| `section.name` | `section.action` | Result |
| --- | --- | --- |
| a non-empty string ≠ reserved | anything | `403 write-locked` |
| reserved | `replace` | validated (`missing-text`, `text-too-large`) and written |
| reserved | `append` (Revision 36) | the same validation and write; the stored mode is「叠加」 |
| reserved, with an `order` field | either | `400 unexpected-order` — for this name a stack position is not a target index |
| reserved | `hide` \| unknown \| absent | `400 unsupported-action` |
| absent / empty / not a string | anything | the field validator answers (`400 missing-name`, `400 invalid-override`) |

And for the single-name `DELETE`:

| `?name=` | Result |
| --- | --- |
| a non-empty string ≠ reserved | `403 write-locked` (before the presence lookup) |
| reserved, the layer holds it | `200`, removed |
| reserved, the layer does not hold it | `404 override-not-found` |
| absent / empty | `400 missing-name` |
| longer than 200 characters | `400 name-too-long` |

**Nothing is written on any refusal.** The policy runs before the layer is
resolved, before the current config is read and before any write call, so a
rejected `PUT`/`DELETE` leaves the layer's file byte-identical — asserted with a
SHA-256 of the file in `test/route.test.mjs`, not merely with a status code.

One ordering note worth keeping: on `PUT` the name wall precedes *every* field
rule except `layer` and a missing name, so `{name: "a", action: "explode"}` is
`403`, not `400 unknown-action`. `unknown-action`, `unexpected-text` and
`invalid-order` remain reachable exactly where they belong — in the override
validator (`test/overrides.test.mjs`) and through `import`'s document validation
(§11.1). `unexpected-order` is the one code this route also answers itself, and
only for the reserved name (Revision 36): its field-level form in the validator is
`order` on a non-`append` entry, which this route can never reach because it
writes no other name.

### 15.6 `?legacy=true` and the frozen state

See §12.2 for the shape and §12.3 for the history action. The state this operation
exists for:

- an override whose name is not the reserved one was written by Revision 6 or
  earlier, by hand, or by a config-sync tool. It **keeps working**: the override
  engine, `mergeLayers`, `buildEffective` and `detectFrozen` are unchanged by this
  revision, so the assembly result for such a layer is byte-for-byte what it was.
- no **write** route can create or update one any more *(Revision 7–52; the
  import half of this bullet was withdrawn in Revision 53 — an import may carry a
  frozen override, §15.7)*. It is therefore *frozen read-only* against the write
  face: visible in `GET /overrides` and in every snapshot view, removable as a
  whole with `?legacy=true`, removable one name at a time only by…
- …**hand-editing the layer's file**. That is the documented escape hatch: the
  file stays the source of truth, every route request re-reads it before doing
  anything else (§5.5), and an external edit is visible to the very next request
  with no remount. There is deliberately no route that reopens the write face.
  *(An **import** can still bring a frozen override in — or drop one in
  `mode=replace` — because that is a restore of a document the user chose, not a
  reopened write face; §11.7.)*

### 15.7 Import: the write lock is gone, the checks are not (Revision 7; **lock removed in Revision 53**)

*The **three paragraphs** below describe the **Revision 7** lock (the first two
state the rule, the third restates it after Revision 36), which **Revision 53
(g-074) removed**: an import no longer refuses a document for carrying a
non-reserved name — that is what makes a full backup restorable. They are kept as
the history of the boundary, and the「Revision 53」note at the end of this section
states what replaced them. Read the current rule in §11.1 and §11.7.*

The import write lock is on **names**: a document carrying any entry whose `name`
is not the reserved one is refused with `403 write-locked`, in **any** layer of
the document (including a layer this request would not import), under `dryRun` as
well as a real run. Nothing is written, no temp file is left, and every file's
SHA-256 is unchanged — the same assertion the rest of the import atomicity tests
use (§11.1).

The **action** of a reserved-name entry is *not* additionally constrained: the
document is applied as it stands. That is deliberate. The name is the security
boundary this revision draws (an import may not create, resurrect or modify a
frozen override); constraining actions as well would break the round trip for a
hand-edited layer that, say, hides the reserved section — an export of it could
not be re-imported. Such an entry is applied exactly as `planImport` always
applied it (§11.4).

Revision 36 gains from that rule rather than changing it: the「叠加」mode is an
`action`, so an export taken on one machine re-imports as the same mode on
another, and a rollback restores it from the recorded snapshot.

*（Revision 7–52 continued here:「The lock still refuses new **names** only, so
nothing here widens what an import may touch — one entry, in the one layer the
document names, with the other layer's file byte-identical (§4.1).」**Withdrawn
in Revision 53 (g-074)**: the name lock is gone, so a document may carry any
number of entries under any names, and the refusals that replaced the lock are
listed in §11.1 and §11.7.)*

Because an export now carries at most one entry per layer, the multi-entry plan
shapes (`replaced`, `kept`, and `removed` in `merge` mode) are exercised at the
route level through `mode=replace` plus a seeded frozen entry rather than through
several imported names; the multi-name kernel behaviour itself is unchanged and
pinned in `test/transfer.test.mjs`. *(Revision 7–52; since Revision 53 an export
carries every name again, so these shapes are reachable through a plain full
backup too — see the Revision 53 note below.)*

**Revision 53 (g-074) — the import lock is removed, and says what replaced it.**
The owner's requirement (2026-10-16) is that「备份与恢复」restore what it exported,
and the lock was the half that made a full backup unrestorable. So an import no
longer refuses a document for carrying a frozen name: it applies it. Two things
this does **not** change:

- **the checks are not relaxed, they are moved.** Everything the lock used to
  stand in front of — schema, version, the layer-name whitelist, every override
  field, every workspace root, the library and the preference document — is
  validated before a byte is staged, and §11.1 lists the codes. The number of
  refusals an import can answer **grew** in this revision; the one thing it
  stopped answering is「this name is frozen」. *(**Revision 54 (g-074 att-002)**
  moved one answer off this list: a **legal** root this profile does not register
  is no longer refused on the import face — it is skipped and declared in
  `skipped` (§11.7). Every check named here still runs, the shape half of the
  root rule included; what changed is that a cross-machine difference costs the
  user one entry instead of the whole backup.)*
- **the write face is untouched.** `PUT /prompt-setting/overrides` and the
  single-name `DELETE` still refuse a non-reserved name with `403 write-locked`
  (§4.1, §12.3). Editing a frozen override from the panel is still impossible;
  importing a backup that contains one is now possible, which is exactly the
  asymmetry a backup needs.

The「the action of a reserved-name entry is not additionally constrained」
paragraph above stands, and now applies to every imported entry: an import
applies the document as it stands (`planImport`, §11.4), having first proved the
document *is* one.

Because an export carries every name again, the multi-entry plan shapes are
reachable through a plain full backup once more — the `mode=replace` route above
is still valid, and is still what the older assertions use.

### 15.8 What a frozen override is, and is not

| | Frozen override (any other name) | Reserved override |
| --- | --- | --- |
| Applies to the prompt | yes, exactly as in Revision 6 | yes, via the registered section |
| `PUT` | `403 write-locked` | `200` (with `replace` only) |
| `DELETE` (single name) | `403 write-locked` | `200` / `404` |
| `DELETE ?legacy=true` | removed | kept |
| `DELETE ?reset=true` | removed | removed |
| Exported | yes — the whole layer travels (§10) | yes |
| Imported | yes — the lock is gone (§15.7) | yes |
| Editable by hand | yes (the file is the source of truth) | yes |

**Revision 53 (g-074) changed two rows of that table, and only those two** — the
`Exported` and `Imported` rows above. Their Revision 7 values (`no — counted in
exportScope.omitted` and `403 write-locked`) are gone, replaced by `yes`. A
frozen override is **Exported** because it is part of the layer, and a backup
that dropped it could not restore it; it is **Imported** because the lock is gone
(§15.7). Its `PUT` and single-name `DELETE` rows are **unchanged** (`403
write-locked`), and so is「editable by hand」. The `exportScope.omitted` count a
pre-Revision-53 reader used to see for such an entry is `0`; §10's `exportScope`
table says why.

### 15.9 Failure behaviour of the registration

Registration failure follows the g-013 resilience rule exactly like the route and
the listener, and the failure modes are asserted offline in
`test/boot.test.mjs`:

- `ctx.systemPrompt.section` missing, or throwing (a name already registered in
  the global layer, a non-finite order — the platform validates both), or
  returning something that is not a disposer: **one readable line** on the
  terminal and on `ctx.logger`, every earlier effect unwound, and **no boot
  failure**. `apply` never throws outward;
- the registration is the last of the four effects (Revision 8 added the keeper),
  so a failure there unwinds the route and both listeners with it. A mount
  therefore either registers all four or registers none;
- the one residual this cannot fix is the same one §7 already records for the
  route: a host that accepts the registration and hands back no remover leaves
  that half beyond any plugin's reach. It is reported rather than hidden, because a
  surviving registration would make a remount collide with the name it still owns.
- the keeper is the same `ctx.on` effect as the override listener, on the same
  g-013 ledger: a host where `ctx.on` is unavailable or throws fails the mount with
  one readable line and unwinds everything, exactly as before. A host whose
  `ctx.on` ignores the third argument still registers the listener (it just does not
  get the front slot) — a degraded order, never a failed mount.

**Not verified in this revision.** Whether a real `dsh web` process picks the
registered section up into the final prompt can only be observed after a Host
restart, which was out of scope here. What *is* verified: the registration is made
against the real `@deepseek-ai/dsh-system-prompt` service in a real Cordis context,
the real `renderPrompt` renders the section's text byte for byte and drops it when
empty, and disposing the mount removes the registration (all in
`test/integration.test.mjs`). See NOTES.md §93.

### 15.10 Lastness: order, not an array move (Revision 8; superseded in Revision 58)

Revision 8's `{prepend:true}` keeper moved the reserved section past sections an
**outer** listener appended after `next()` returned. **Revision 58 removes the
keeper**, because DSH 0.2.3 sorts the waterfall result by `order`
(`comparePromptSections`) **after** the waterfall: a listener that moves an array
entry is undone by that sort, so the move no longer promises anything.

What remains is the only mechanism that survives:

- the registered section carries `order: 1000000` (§15.1), strictly above every
  order the shipped repository defines (its table's maximum is 10200);
- lastness is therefore **relative to registered orders**: another plugin that
  registers a larger finite order sorts after this one. That is the documented
  boundary of what `order` can promise, not a violated invariant;
- the override engine never rewrites `order`; it rewrites `text` only. An
  appended section gets a numeric `order` derived from its neighbours (§5.4), so
  the sort and the projection schema always have a number;
- `complete: true` scopes still replace the whole list after the waterfall and
  discard every listener edit, the reserved section included; the snapshot
  reports `frozen` (§2.4) and the UI must say so.

Historically (Revision 8 through 57) the keeper and `reservedSectionLast` were
tested for identity preservation, outer-appender behaviour and rollback. Those
tests were removed with the listener; the tests that remain assert the order
value and the absence of any array-position promise.

### 15.11 The transition notices: replacement / retraction / retirement (g-106, Revision 60)

DSH 0.3.0 added per-source incremental admission to the system prompt: an
admitted section whose **text changes** is followed by a *replacement notice*, an
admitted section whose text becomes **empty** by a *retraction notice*, and a
**disposed registration** (no visible registration left) by a *retirement notice*.
`@deepseek-ai/dsh-system-prompt` writes those sentences itself when the section
does not supply them — in English, naming the section:

- `The following replaces the earlier instructions from <name>.`
- `The earlier instructions from <name> no longer apply.`

A Chinese user who edits, clears or uninstalls this plugin would therefore see an
English system instruction in the conversation. Since g-106 the copy comes from
this plugin's own dictionaries and follows the Host's language.

#### Where the language comes from (measured on `0.3.0-rc.1`)

1. **There is no host-side `locale` service.** Only the *browser* context provides
   `locale` (`@deepseek-ai/dsh-client-locale/lib/client.js`,
   `ctx.provide('locale', locale)`); `ctx.get('locale')` on the Host is
   undefined. Claiming otherwise would be a fabricated answer.
2. **The browser's `navigator.languages` never reaches the Host.** It seeds the
   client runtime only.
3. The Host *does* hold the persisted choice: the same package's Host half
   (`lib/index.js`) owns a settings namespace named `locale` with one field,
   `preference` (`LOCALE_SETTINGS_NAMESPACE` / `LOCALE_PREFERENCE_FIELD`), and the
   browser writes the user's selection into it through `settings.update()`.

The one host-observable source is therefore
`ctx.get('settings').describe()` → the descriptor whose `ns` is `locale` → its
`value.preference`. This is the same read other profile plugins use for their own
settings rows; it is synchronous, and it is re-read on **every** notice read
(never cached) so a language switch reaches a notice rendered afterwards —
including a retirement notice read after the switch. A missing settings service,
a `describe()` that throws, a profile without the `locale` entry, a non-string
preference, a malformed tag and an unknown language all resolve to the declared
fallback instead of throwing (`CONTRACT.md` §5.3's fail-open discipline, applied
to copy).

#### Dictionaries and the declared fallback

- `locale/host/zh.json` and `locale/host/en.json` are the **only** human source
  of this copy; keys are `replacement` / `retraction` / `retirement`, each a
  string containing `{name}`, and each is substituted with the section name by
  `core/host-locale.js`.
- The `en` values are **byte-identical to the Host defaults** above, so an
  English user sees exactly what a profile without this plugin would show.
  `test/host-locale.test.mjs` retypes the defaults and pins that equality.
- The six other interface languages the Host ships (`ja es fr de ru pt`) have
  **no** host dictionary and fall back to **`en`**. That is deliberate: `en` is
  the Host's own default for these notices and the browser locale runtime's last
  resort (`FALLBACK_LOCALE`), whereas falling back to `zh` would put Chinese text
  in front of a German or Russian user. One language list or one fallback written
  anywhere else would be a second source of truth; `core/host-locale.js` is it.
- The dictionaries are read by the **host half** at import time (`import … with
  { type: 'json' }`, Node ≥22), which is why they are not generated into a
  segment: §22.2's "JSON is not read at runtime" applies to the **browser**
  bundle, whose bytes cannot carry ESM. `locale/host/*.json` is not part of the
  client bundle and is not registered with `ctx.locale`.

#### The two injection paths

**1. The registration definition** (`customSection(hostNotices)`). The host reads
`replacement` and `retirement` off the definition; `core/custom.js` exposes both
as **getters**, so the value is resolved when the host reads it — once per
assembly for `replacement`, and once when a disposed registration is compared for
`retirement`. Two consequences worth stating explicitly:

- `replacement` carries the **retraction** copy at registration. With no override
  resolving, this section's body is always empty (the registered text is empty
  and the flag is false), so a retraction is the only notice such an assembly can
  need — and it is exactly the notice produced when the user deletes the override
  (§15.5's `DELETE`). The waterfall chooses between both copies once the final
  text is known.
- a language switch followed by an unload/hot reload still writes the retirement
  notice in the language that is current **when the disposal is admitted**, not
  the one at registration time.

**2. The `system-prompt/assemble` waterfall** (`attachSectionNotice`). The host
uses one `replacement` string for both "the text changed" and "the text became
empty" when the field is present (`src/admission.ts`: its `text.length === 0`
branch runs only when the field is absent). Only the waterfall knows the
post-override text, so it attaches the **retraction** copy for an empty (or
whitespace-only) body and the **replacement** copy otherwise. The attachment
changes only the reserved section's `replacement` field, and only when the value
differs: an untouched assembly already carries the registration's retraction copy,
so §5.3's "no override → the same object comes back by identity" still holds.

Both paths are fail-open: a broken notice source, an empty dictionary string or
any thrown error returns the assembly/definition unchanged, and the host then
falls back to its own default sentence. Copy must never fail a turn.

#### Compatibility and known limits

- On a host **before** 0.3.0 the two extra fields are ignored (the old service
  never reads them), so loading this version there behaves exactly as before.
- The notices are not translated for messages already written into a session's
  history; only admissions after the change are affected.
- With no persisted `preference` (the user never picked a language; the browser
  auto-detection answered), the Host cannot see that detection and the declared
  fallback (`en`) applies. That is stated rather than guessed, and it is the one
  case where a Chinese browser can still see an English notice.
- **Measured on `0.3.0-rc.1`:** an empty body withdrawal keeps the source record
  `active` with a canonical **empty** text block (the host README: "An active
  entry requires `contentIndex` pointing to its canonical text block, even when
  that text is empty; a retired entry omits it"). The committed *instructions*
  are gone (`committedTextOf` is `''`) while the *name* remains in the projection
  until the registration is disposed. A retirement — the branch above — is what
  removes the name. `test/integration.test.mjs` asserts this against the real
  admission kernel rather than a reimplementation.



---

## 16. The「我的 Prompt」variable-substitution switch (Revisions 11–15, g-026)

**Revision 15 (design A) re-founded this feature, and §16.9 is the authority for
it.** The reserved section is registered `interpolate: false` and never changes,
so DSH's strict interpolator can never see its text; the switch means "this plugin
expands the `{{...}}` itself, leniently, during the assembly". The verdict, the
hold map and the load-time degradation that Revisions 12–14 built around the old
design are deleted. §16.1–§16.8 keep their numbering and describe the parts that
survive (config semantics, the routes, the write-face validation, preview
grading, reversibility, the three states); §16.10 lists every assertion this
rewrite changed and what carries its coverage; §16.11 lists what the feature still
does not do.

### 16.1 Where the switch lives, and what "absent" means

The switch is the config-level boolean `interpolateCustom`, valid in **either**
layer's `overrides.json`:

```json
{ "version": 1, "interpolateCustom": true, "overrides": [ … ] }
```

- **Absent means OFF**, and an absent key is the only shape a config written by
  any earlier revision has. `PUT` writes OFF as the **absence** of the key, so
  opening and closing the switch restores the file byte for byte (§16.7);
- `null` also means "states nothing"; a present non-boolean value is
  `400 invalid-interpolate-flag` from `validateConfig`, and the layer is disabled
  with that reason on the load path. `"false"` is rejected rather than read:
  a truthy string is exactly how a safety switch becomes a bomb;
- the layers merge on **statedness**, not on truthiness: a workspace layer that
  states a boolean wins; otherwise the user layer's stated boolean applies;
  otherwise the merged config states nothing, which is OFF. A workspace layer
  that states nothing therefore **inherits** the user layer instead of silently
  turning the switch off;
- `interpolateCustom` is a config-level field, not an override field, and it is
  carried across every rebuild (`upsertOverride`, `removeOverride`,
  `legacyPlan`, `planImport`) so that saving a prompt, clearing a layer or
  importing a document never turns the switch off by accident.

### 16.2 Runtime switching: the definition is never touched

The reserved section is registered with `interpolate: false` and **stays that
way**. Revision 15 (design A) deleted the old runtime switching — the code that
pushed `interpolate: true` onto the live definition object — together with the
`state.customDefinition` reference it needed. The definition object the service
holds is a constant as far as this plugin is concerned; only unloading the plugin
disposers it.

The switch is therefore applied **per assembly**, on the assembly's own context,
and it decides **whether the plugin expands the text**, not whether DSH does:

- `assembleHandler` already resolves the config this dispatch must apply —
  `mergeLayers(userLayer, workspaceLayerOf(session))` for a real turn, the probe's
  own config for the snapshot — and `mergeLayers` carries the statedness-merged
  flag on it. That single value is what `GET /snapshot` reports as
  `layers.interpolate.effective`, and what gates the expansion a few lines later
  (§16.9);
- no process-wide field is read on the assembly path, so two sessions with
  different flags cannot describe each other and a session-less ping cannot move a
  session's behaviour (Revision 12's F3, unchanged and still asserted).

This is strictly simpler than what it replaces. Revisions 11–14 needed three
measured Host properties — that `NamedEntries` stores the definition by reference,
that `assemble()` copies `section.interpolate` before any listener runs, and that
`renderPrompt` reads the field off the sections it is given — to argue that
mutating the definition at the right moment was observable, and that the right
moment was the outermost listener's post-`next()` step. Under design A none of
that matters: the field is never mutated, and the expansion's correctness does not
depend on where in the waterfall it runs (§16.9.4). The F1/F2 regressions in
`test/integration.test.mjs` measure the two ways that assumption used to be
falsifiable — a `{prepend: true}` listener registered after the mount, and a host
that drops the options object — and both now cost at most an unexpanded turn.

### 16.3 What the validator answers, and what it no longer decides

`core/interpolate.js` transcribes the shipped `interpolate()` line by line, with
the Host's own `VARIABLE_NAME` and `GROUP_AT` expressions. Revision 15 (design A)
leaves that transcription alone and changes **who is asked what**: the reserved
section never interpolates, so the assembly no longer "holds anything back" — the
plugin's own lenient expansion (§16.9) decides, per reference, whether it
substitutes or stays literal.

| Condition | Shipped behaviour (strict section) | Write face | Reserved section (Revision 15: `interpolate: false`, plugin expansion) |
| --- | --- | --- | --- |
| a `{{` with no complete group **and a later `}}`** | throws `malformed prompt variable reference` | `400 unresolvable-variable` | stays literal; the two braces are written out and the scan continues |
| inner text not matching `^[a-z][a-z0-9_]*$` | throws `malformed prompt variable reference "…"` | `400 unresolvable-variable` | stays literal |
| name not registered in `assembly.variables` | throws `unknown prompt variable` | `400 unresolvable-variable` | stays literal |
| registered name whose value is `undefined` | throws `prompt variable "…" has no value` | **warning, save proceeds** | stays literal (Revisions 13–14 held the turn back instead) |
| registered name whose value is `null` | renders the string `null` | accepted, not reported | rendered as `null` — identical |
| a `{{` with **no** later `}}` | literal prose | accepted, not reported | literal prose — identical |
| a substituted value | never re-scanned | never re-scanned | never re-scanned — identical |
| no variable table available while the text carries `{{` | would throw on the first reference | `503 variable-lookup-failed` | everything stays literal |

Only one row is a real asymmetry, and it is the `undefined` value:

- the **write face** asks "would this text ever expand for *some* session?", and
  the table it holds is a probe's table, not the session's. `undefined` is a
  property of the **assembly that was probed**, not of the text: the shipped
  renderer documents that a provider may return `undefined`, and a probe with no
  active agent leaves agent-scoped providers valueless. Refusing the save would
  make the switch unusable whenever nothing is running, and the same text can be
  perfectly fine in a live session. So the save proceeds and the advisory rides
  the response;
- the **reserved section** asks nothing at all. Its expansion resolves what this
  turn's table can resolve and leaves the rest literal, so an `undefined` value
  costs one unsubstituted reference — never a turn (§16.9).

Two functions survive, and Revision 15 gives each a different job than it had:

- `scanThrowingReference` — the strict transcription, all four throw conditions,
  `undefined` included, a missing table read as "every name is unknown". No
  decision path calls it any more; it is the **oracle** the tests diff the
  expansion against, so "we still know exactly what the shipped renderer would do"
  stays measurable (§16.9.1);
- `lintPromptText` — the same walk with `undefined` routed to `warnings`, still
  the write face's only judge.

Both are pinned against the real `renderPrompt` in `test/interpolate.test.mjs` and
`test/integration.test.mjs`.

**Revision 12 (audit F2): the warning is on the wire.****Revision 12 (audit F2): the warning is on the wire.** Until Revision 12 the
validator returned it and the routes threw it away, so the one user who needed it
— the one whose reference is registered but valueless in the probed assembly —
could not see it at all. Now `PUT /overrides`, `PUT /interpolate` (arming) and
`POST /import` attach it as an additive, **conditional** field:

```json
"warnings": [
  { "name": "model", "kind": "undefined-value", "code": "unresolved-at-save",
    "message": "the user layer (…) references `{{model}}`, which is registered but has no value …" }
]
```

- the field is present exactly when there is something to say (at most three
  entries, in scan order), so a response with nothing to report is byte-identical
  to the one earlier revisions returned;
- it is **not** an error: the write did happen, and the panel renders it as an
  advisory next to the switch, not inside a failure banner;
- `test/route.test.mjs` asserts both directions (a valueless reference is saved
  and reported; a clean text carries no field), and
  `test/client.test.mjs` asserts it reaches the screen and is cleared by the next
  write.

The variable table is obtained from a real `assemble()` under this plugin's own
private scope (`probe`, the same mechanism the snapshot uses), cached per mount,
and **re-probed on every write validation** so a name registered after the mount
started is never refused on a stale reading. A profile where that probe fails
answers `503 variable-lookup-failed` rather than guessing — a guess of "safe"
is how a bomb gets in.

Two guards exist because the probe is a snapshot of a live object:

- the condition list above is checked for **fatal** faults only, and a table that
  could not be obtained at all is read as "every name is unknown" on the write
  path (fail closed). Revision 15 removed the load-path reading entirely: it
  existed so that one failed probe would not disable a layer, and no layer is
  disabled for its text any more (§16.5);
- substituted values are not re-scanned, because only the input is walked — the
  same guarantee the shipped renderer makes, and the reason a variable whose
  value contains `{{…}}` is not a bomb.

### 16.4 `GET` and `PUT /prompt-setting/interpolate`

`GET` (query `session`, optional) answers:

```json
{
  "ok": true,
  "interpolateCustom": false,
  "layers": { "user": null, "workspace": null },
  "variables": ["model", "provider"],
  "variablesError": null
}
```

`variables` is the assembled table's key set, or `null` with a reason in
`variablesError` when this mount could not obtain one. Its **order is not part
of the contract** (it follows registration order; the panel sorts the names it
renders). (The example is the DSH 0.2.1 line; a host that still registers `cwd`
answers a three-name list including `["cwd"]` — the field's shape is unchanged,
§16.12.)

**The panel consumes `variables` (g-080).** Each mount/reload reads this `GET`
and renders the names in the「我的 Prompt」switch's note; `null` renders `?`
rather than an inferred list. This is the plugin's compatibility probe for the
`cwd` retirement: a DSH that still registers `cwd` shows it, a DSH that dropped
it (0.2.1-rc.1 and later) does not, and no version string is consulted. The
write face already uses the same table for its refusal (§16.3, §16.12); the
read is advisory only and changes no route, field or stored byte.

`PUT` takes `{ enabled: boolean, layer?: "user" | "workspace", session?: string }`
(`layer` defaults to `user`; `session` may also be `?session=`), or the
Revision 12 three-valued spelling `{ state: "inherit" | "on" | "off", … }`
(§16.8).

- one of the two spellings must be present: a body with neither is
  **`400 invalid-enabled`**, and a `state` outside the three is
  **`400 invalid-state`**. An unknown layer is `400 unknown-layer`, the same code
  every other route answers;
- **a transition to ON** validates the text already stored in every layer whose
  text this change would arm (§16.5's rule, below). A refusal is
  `400 unresolvable-variable` and names the file and the way out;
- **`off` and `inherit`** validate nothing: they can only ever make text safer;
- the write is `writeConfig` + the in-memory cache. Nothing else has to be
  refreshed: the definition is never flipped, and the expansion is derived per
  assembly from the config that assembly resolves (§16.2, §16.9). The answer is
  `{ "ok": true, "interpolateCustom": true, "layer": "user", "state": "on", "saved": { "enabled": true, "state": "on" }, "effectiveFrom": "next-turn" }`
  plus `warnings` when there is something to report;
- a refusal leaves **both layer files byte-identical**: the shape check, the
  target resolution, the stored-text check and the variable probe all run before
  the first `writeConfig`, and `test/route.test.mjs` hashes the files around
  every one of them.

**The F1 rule (Revision 12): what decides whether a text is validated.** Not "the
layer being written", which was the bypass, but whether the text can reach an
assembly whose switch is ON (`armedLayers`, `index.js`) — i.e. an assembly whose
turn would expand it:

- the **user** text is merged into every session that carries no workspace entry
  of its own, so it is validated as soon as the user layer or **any** visible
  workspace layer states ON. (Slightly conservative on purpose: a workspace that
  states ON *and* carries its own text does not in fact use the user's, and the
  write is refused anyway — this is the audit's "write the user layer while a
  workspace is armed" case);
- a **workspace** text is rendered only for that workspace's sessions, where the
  merge decides: it is validated exactly when `effectiveInterpolate(user,
  workspace)` is ON. An explicitly closed workspace is therefore the one
  configuration whose literal braces provably reach no expansion, and it is not
  refused — which is what makes §16.8's explicit OFF worth having;
- the verdict is computed on the **post-write** view, so the change being
  requested is what is judged.

The audit text also suggests the blunt "if any layer is ON, validate every
visible layer". That variant is **not** used: it would refuse the writes that make
explicit OFF useful. Every case the audit reproduced is refused by the rule
above — `test/route.test.mjs` freezes all of them (the two-step
bypass, the reverse direction, `import` with and without `dryRun`) and one
counter-case (a closed workspace keeps its literal braces):

| Route | What is validated | On failure |
| --- | --- | --- |
| `PUT /overrides` | the text about to be stored, when it is armed after the write | `400 unresolvable-variable`, zero bytes |
| `POST /import` | the document's reserved-section text, when it is armed after the write | `400 unresolvable-variable`, zero bytes, dry run included |
| `PUT /interpolate` | every stored text this change arms | `400 unresolvable-variable`, zero bytes |

Each of the three routes attaches `warnings` (§16.3) to a successful answer.

**D1 (Revision 13): the judged set and the write target are one source.** The F1
rule above is only as good as the set it ranges over, and Revision 12 took that
set from the cache (`state.workspaces`) while `targetFor` resolved the target
through `workspaceRegistry.list()`. A workspace the registry starts listing
*after* the request's `refreshLayers()` is absent from the cache, so
`armedLayers(next, target).some((layer) => layer.root === target.root)` could not
be true — the write was accepted unverified, and `cacheWritten` then put the
layer into the cache so the session really did interpolate the bomb. Two
independent guards now hold, and both are fail-closed:

- `targetFor` loads the resolved root through `loadWorkspace` — the same reader
  the refresh uses — before any verdict is taken, so the two sources cannot
  disagree about which layers exist;
- `assertTargetJudged` then refuses the write with
  **`400 write-target-unverified`** if the target is nevertheless not in the
  judged set. It is deliberately a refusal and not a silent skip: a text whose
  participation could not be judged is exactly the text the switch exists to
  stop. The code is new, the status is the same `400` every other shape refusal
  uses, and the file is left byte-identical.

  **Normally unreachable, kept on purpose (Revision 14, audit E4).** With the
  `targetFor` guard above in place, the target is always in the judged set by the
  time this runs — the audit confirmed the D1 reproduction is closed and could not
  reach it. It stays as a belt-and-braces guard rather than being deleted: it is
  the only thing that stands between a future refactor of `targetFor` and a
  fail-open write, it costs one `Array.some` over the layers, and the direction it
  can be wrong in (over-refusal, `400`, no bytes) is explainable and repairable.
  Nothing in the contract depends on it firing.

`test/route.test.mjs` freezes the audit's timing — `registry.list()` returns `[]`
for the request's cache refresh and the workspace for the `targetFor` that runs
after `readJsonBody` — and asserts the refusal plus zero bytes.

### 16.5 Historical text: what is checked, and what is deliberately not

Opening the switch still validates what is **already stored** before it writes
anything (§16.4), and the refusal is still actionable: it names the references,
the layer file, the registered variable names, and the ways out (delete the
reference, use a registered name, or keep the switch off).

What Revision 15 changed is **why**. With the section permanently
`interpolate: false`, an old `{{typo}}` is no longer a per-turn throw, so that
check is a courtesy which stops the user from arming text that will never
substitute — not a safety gate. Two consequences, both deliberate:

- **No load-time degradation.** `selfCheckConfig`, `enforceVisibleTextsSafe` and
  the `unresolvable-variable` degradation are deleted. A config that reaches disk
  armed — a hand edit, a config-sync tool, a file written while the plugin was
  down — is read as written: the layer stays `enabled`, its text reaches the
  prompt, and its dead references render literally (graded `unresolvedLiteral`,
  §2.3). Disabling the layer would have deleted the user's prompt in order to
  prevent a failure that can no longer happen;
- **No cross-layer pass and no timing window.** Revision 12's F1 pass existed to
  catch text that *another* layer's flag armed, and Revision 13's D2 found the
  window between `mount` and the first request, when the variable table was still
  missing. Both problems were about *when a verdict could be taken*; with no
  verdict to take, there is no window. The first assembly after a hand edit is as
  safe as the thousandth, and `test/integration.test.mjs` asserts exactly that
  (no route request has run; the real `renderPrompt` must not throw), including
  the `undefined`-value variant (`cwd` registered with a provider that returns
  `undefined`, `Object.hasOwn(variables, 'cwd')` asserted true so the case cannot
  silently degrade into the unregistered one).

The F1 rule survives **only** on the write face, where it is unchanged in effect
(§16.4): the question there is still "does this text reach an assembly whose
switch is ON?", because that is the text a user would be misled about. F5's panel
half — a disabled layer is named, explained and given a way out
(`data-warning="mine-layer-disabled"`) — is untouched; it now applies to
file-level problems (invalid JSON, an invalid field, a deleted file) and to
`invalid-interpolate-flag`, which are the only reasons a layer can be disabled any
more. `test/client.test.mjs` still freezes that path.

### 16.6 The preview agrees with the behaviour

`rendered`, `renderedResolved`, `unresolvedThrowing` and `unresolvedLiteral`
(§2.3) are computed from the section list the snapshot's own probe produced — and
that probe runs the real waterfall, so the reserved section it sees is the one the
plugin has already expanded (or deliberately left alone) for that assembly. There
is no separate "preview rule" that could drift:

- switch OFF (default): the reserved section is `interpolate: false` and its text
  is untouched, so its unresolved references are graded `unresolvedLiteral` and
  `renderedResolved` stays `true` — the braces in the preview are the real prompt;
- switch ON: the preview carries the **substituted** bytes exactly as the real
  turn does. A reference that resolved is gone from the preview (so it cannot be
  reported as unresolved, correctly); a reference that did not resolve is still
  there, still `interpolate: false`, and still graded `unresolvedLiteral` — which
  under Revision 15 is the truth for the real renderer as well, because the
  section is never interpolated;
- a **throwing** reserved section is therefore unreachable as a preview state —
  not because a hold hides it, but because nothing about this section can throw.
  `unresolvedThrowing` still describes every **other** section in the assembly,
  which is what it was always about, and the reserved section's own dead
  references are exactly the literals the user wrote.

Revision 11's grading correction stands and Revision 15 does not touch it: a
malformed group (a `{{` with a later `}}` that no group matches) is reported as
**throwing** in a section that interpolates, rather than called prose, with the
same 16-character excerpt the Host's own message quotes.
`test/interpolate.test.mjs` asserts the correction *and* the old reading's miss,
so the difference cannot regress silently.

### 16.7 Reversibility

- closing the switch removes the key from the config file, restoring the
  pre-switch bytes exactly (asserted with SHA-256 over the whole file);
- the same request makes the next assembly literal again: with the key gone the
  effective value is OFF and `assembleHandler` performs no expansion, so the
  `{{...}}` reach the model exactly as written. There is no definition to restore,
  because none is ever moved (Revision 15);
- ON → OFF → ON is idempotent in both directions: a repeated ON rewrites the same
  bytes, and the expansion is a pure function of (text, table), so nothing
  accumulates anywhere;
- a hand-edited file is picked up by the next request (the layers are re-read at
  the top of every handled request and the expansion is derived from that read)
  and by mount, so a restart is never required to observe the switch.

### 16.8 The three states (Revision 12, audit F4)

The switch is not a boolean, it is a three-valued field, and the distinction is
what the merge rule rests on:

| State | On disk | Merged meaning |
| --- | --- | --- |
| `inherit` | the key is **absent** | this layer states nothing: the other layer's stated value applies |
| `on` | `"interpolateCustom": true` | this layer states ON |
| `off` | `"interpolateCustom": false` | this layer states OFF, and the other layer's ON cannot override it |

`GET /interpolate` and `GET /snapshot` have always reported it that way
(`true` / `false` / `null`).

`PUT` accepts both spellings, and they are deliberately **not** the same thing:

- `{"enabled": true}` → `on`; `{"enabled": false}` → `inherit`, i.e. the key is
  **deleted**. That is the Revision 11 spelling and it keeps its exact effect, so
  an on→off cycle on a layer that never declared the field is still a
  byte-for-byte revert (§16.7);
- `{"state": "on" | "off" | "inherit"}` is the three-valued spelling. `off`
  writes the boolean, which `enabled` cannot express — and without it a workspace
  layer could not close a switch the user layer had opened: the write would
  delete nothing (the key was already absent), the layer would keep inheriting
  ON, and the panel would say OFF while the session interpolated.

The browser presents all three side by side (`data-action="mine-interpolate-state"`)
and keeps the two-valued toggle as the shortcut between ON and "unstated"; when a
layer inherits ON it says so and points at 「显式关」, because turning such a layer
"off" with the two-valued spelling only keeps it unstated. An unknown `state` is
`400 invalid-state` with zero bytes written.

### 16.9 Revision 15 (design A): the section never interpolates, the plugin expands it

Revisions 11–14 tried to earn the right to let DSH interpolate the reserved
section, and paid for it with a verdict, a hold map and a position assumption.
Revision 15 removes the failure mode structurally instead:

1. **The reserved section is `interpolate: false` forever.** It is registered that
   way (`core/custom.js`) and **nothing ever flips it** — not a route, not a mount
   step, not an assembly. DSH's strict interpolator therefore never sees this
   text, so "an unknown, valueless or malformed reference throws every turn" is
   not prevented, it is impossible. This restores and strengthens g-014's gate;
2. **The switch now means "this plugin expands the text itself".** With it ON,
   `assembleHandler` substitutes `{{name}}` in the reserved section's text during
   the assembly, using the variable table **that assembly carries**
   (`downstream.variables ?? assembly.variables`) — never a cached probe reading
   and never a config reading;
3. **The expansion is lenient** (`expandPromptText`, `core/interpolate.js`). It
   walks the text with the shipped renderer's own scan (the `{{` search,
   `VARIABLE_GROUP` at the scan position, the "lone `{{` with no later `}}` is
   prose" rule, and "a substituted value is never scanned again"):
   - a **registered name with a value** becomes `String(value)` — byte-identical
     to what the strict renderer produces for the same text;
   - an **unregistered name**, an **`undefined` value** and a **malformed group**
     stay **literal**. It never throws, and it never writes a bare `undefined`;
   - every shape the shipped renderer throws on is therefore a shape this function
     accepts, and §16.9.1 states each difference exactly;
4. **Position does not matter.** The expansion runs right after `applyOverrides`
   inside the ordinary `assembleHandler`. It does not rely on `{prepend: true}`
   and it does not claim to be the outermost listener. If a listener outer to it
   rewrites the sections afterwards, the worst outcome is **"this turn was not
   expanded"** — the user sees the literal braces — and never a failed assembly.
   That is the whole point of the design;
5. **The hold mechanism is gone.** `interpolateHoldReason`, the per-scope hold
   map, `layers.interpolationHold` and the Revision 14 `resolvedByContext`
   hand-off were all machinery for "judge whether this turn would throw". There is
   nothing to judge any more. A reference this assembly cannot resolve is reported
   exactly where g-025 already reports it: `unresolvedLiteral` (§2.3), because the
   section is `interpolate: false`;
6. **The load-time interpolation self-check is gone too.** `selfCheckConfig`,
   `enforceVisibleTextsSafe` and the `unresolvable-variable` degradation of a
   layer are deleted: nothing stored in a layer can break an assembly, so
   disabling a layer for its text would only discard the user's prompt. A
   hand-armed file is loaded as written, and its dead references render literally;
7. **The write face is unchanged in what it refuses** (§16.3, §16.4, §16.5): an
   armed text whose reference could never expand is still
   `400 unresolvable-variable`, and a registered-but-valueless name is still saved
   with a warning. It is no longer a safety requirement — it is UX, so that a user
   does not save text which will silently never substitute. The messages say that
   now, instead of promising a throw that cannot happen.

#### 16.9.1 The deliberate differences from the shipped renderer

| Shape | Shipped `interpolate()` (strict section) | This plugin's expansion (reserved section) |
| --- | --- | --- |
| registered name with a value | `String(value)` | `String(value)` — **identical** |
| registered name whose value is `null` | renders `null` | renders `null` — **identical** |
| a substituted value containing `{{…}}` | never re-scanned | never re-scanned — **identical** |
| a `{{` with no later `}}` | prose | prose — **identical** |
| unregistered name | **throws** `unknown prompt variable` | stays literal |
| illegal name (`{{Upper}}`, `{{a b}}`) | **throws** | stays literal |
| malformed group (`{{ lone {{c}}`, `{{{{a}}}}`) | **throws** | the two braces are written out and the scan continues from there, so a well-formed group later in the same string still resolves |
| registered name whose value is `undefined` | **throws** `has no value` | stays literal |
| no variable table available | would throw on the first reference | everything stays literal |

`test/integration.test.mjs` pins the first four rows differentially against the
real `renderPrompt` over an enumerated corpus (every pairing of the shapes the
shipped scanner branches on): **on the resolvable subset the plugin's bytes are
the renderer's bytes**, and for every other shape the renderer really does throw
while the expansion does not. `test/interpolate.test.mjs` pins the same table in
the small, and `test/route.test.mjs` / `test/integration.test.mjs` pin the two
position regressions — F1, a `{prepend: true}` listener registered **after** the
mount; F2, a host that ignores listener options — where the real `renderPrompt`
must not throw and "not expanded" is the accepted degradation.

#### 16.9.4 Where the expansion runs, and the one premise a later listener must keep

The expansion is **position-independent**: it runs inside this plugin's own
`assembleHandler`, after `applyOverrides` has written the stored text into the
reserved section, and it needs nothing from any other listener. That is the whole
point of Revision 15 — the safety of「我的 Prompt」no longer depends on this plugin
being the last (or the outermost) listener. Cordis implements `{prepend: true}` as
`unshift`, so a listener registered **later** with `{prepend: true}` runs *outside*
this one; the order is a property of registration time, not a promise this plugin
can make.

Two consequences, both accepted and both measured:

- if a later listener rewrites the section's **text**, the expansion has already
  run and the rewrite wins: that turn renders the rewritten text, and the worst
  case is **one unexpanded turn** — never a throw;
- if a later listener rebuilds the reserved section as a fresh object (for example
  `{ name, text }`), it must carry the `interpolate` field over. That field is what
  the shipped renderer branches on: `renderPrompt` interpolates unless the value is
  exactly `false`, so **dropping the field is equivalent to turning interpolation
  on** and re-introduces the strict path this revision removes. This plugin's three
  rebuild sites all spread the original section (`{ ...sections[at], text }`), and
  `test/integration.test.mjs` asserts the field survives every assembled shape it
  constructs; a third-party rebuilder that drops it owns that outcome.

### 16.10 Assertion rewrites in Revision 15 (each one, and why)

The rewrite policy for this goal: assertions written before g-026 are untouchable;
assertions this goal added and this design disproves may be rewritten minimally,
in the direction of **tighter or equivalent**, with the coverage carried by a
replacement case. Every changed assertion is listed here.

| Rewritten assertion (Revisions 11–14) | Why it had to change | What replaces it (tighter or equal) |
| --- | --- | --- |
| "enabling flips the LIVE definition to `true`" (`test/route.test.mjs`) | the definition is never flipped | the definition and the registration snapshot stay `false` through ON, **and** the next assembly's text is asserted expanded — strictly more than the old flag check |
| "the switch survives a remount because mount flips the definition" | mount writes nothing any more | the remount is asserted to restore the **expanded render**, which is the behaviour that mattered |
| "a layer that arms a bomb on disk is degraded" | nothing is degraded any more | the same file is asserted **enabled**, its text present, and its dead reference graded `unresolvedLiteral` with zero throwing references |
| "a hand-armed layer degrades the unstated layer it arms" (cross-layer pass) | the pass is deleted | both layers stay enabled and the dead reference is asserted literal in the scoped preview |
| "the assembly holds an `undefined` value back" / "`interpolationHold` carries the reason" | the hold field and the strict holding rule are gone | the same turn is asserted **literal** (`interpolate: false`, text unchanged), and `layers` is asserted to have **no** `interpolationHold` key at all |
| "the hold verdict is exact against the renderer — 0 misses, 0 false positives" (two differential tests) | there is no hold verdict | replaced by the **expansion** differential over the same enumerated corpus: byte-identical on the resolvable subset, no-throw on the rest (stronger — it compares bytes, not verdicts) |
| "the first turn of an armed layer with a valueless name holds instead of throwing" | replaced by the same literal-turn assertion | the first turn after mount is asserted to render literally, and `renderPrompt` is asserted not to throw |
| "E2: the verdict reads the final sections and the final variable table" | the verdict is gone; the expansion is position-independent | three listener shapes (inner rewrite, late `prepend` rewrite, late variable) are each asserted to keep `interpolate: false` and to leave the real renderer un-thrown |
| "E3: a hold is the current state — fixing the text or closing the switch clears it" | the hold record is deleted | ON expands / OFF is literal, and the snapshot is asserted to carry no hold key in either state |
| the shipped-vs-plugin validator table (§16.3) | the assembly column no longer "holds back" | the table now reads "stays literal", and §16.9.1 states the intended differences explicitly |

Nothing was weakened: every rewrite either adds an assertion (the render half) or
replaces a "verdict" assertion with a "byte" assertion, and the exhaustive
differential corpus from Revisions 13/14 is kept and re-aimed rather than dropped.
The validator section of `test/interpolate.test.mjs`, the warning and
degraded-layer paths of `test/client.test.mjs`, and every assertion written before
g-026 are untouched.

### 16.11 What Revisions 11–15 do not do

- They do not add an escape syntax. DSH has none, so with the switch ON a literal
  `{{...}}` cannot be written in「我的 Prompt」 — the panel says so next to the
  switch rather than letting the save fail mysteriously. The one exception is a
  layer that explicitly states OFF: its text reaches no expansion, so its braces
  are storable (§16.4);
- they do not make the switch per-section or per-text. It is one field per layer,
  and it governs the one section this plugin owns;
- they do not check other plugins' sections, and they do not turn anybody else's
  interpolation on or off;
- Revision 15 does **not** change the write face's conditions: unregistered,
  illegal and malformed references stayed `400 unresolvable-variable`, and a
  registered-but-valueless name stayed a warning (§16.3). Only the wording now
  says the truth — nothing throws;
- Revision 15 does **not** claim the expansion is the last word on the assembly.
  A later listener may overwrite it (§16.9.4); that is accepted, and the price is
  one unexpanded turn;
- they do not claim anything about a running `dsh web`: like every revision
  before them, the Host half needs the process to pick the new code up, and what
  is verified here is verified offline against the real
  `@deepseek-ai/dsh-system-prompt` in a real Cordis context.

### 16.12 The `cwd` retirement is detected, never version-guessed (g-080)

DSH `0.2.1-rc.1` removed the loop's `cwd` prompt variable: its shipped presets
stopped emitting `Your working directory is {{cwd}}.`, and
`@deepseek-ai/dsh-agent-loop` stopped registering the variable (the working
directory now reaches the model as runtime context, not as a `{{…}}`
substitution). The plugin therefore treats `cwd` as **data**, not as a release
number:

- **read face** — `GET /interpolate.variables` is the live assembly table, and
  §16.4's client half renders exactly that list in the switch's note. A host that
  registers `cwd` lists it; one that dropped it does not; `null` prints `?`.
  Nothing in the browser or the host infers a table from the DSH version;
- **write face** — an `{{cwd}}` this assembly does not register is
  `400 unresolvable-variable`, exactly like any other unknown name, with the
  same zero-byte guarantee (§16.3, §16.4). The message gains **one sentence**
  naming the retirement and the replacement (runtime context) *only* when the
  refused reference is `cwd` **and** the table lacks it; a table that still
  registers `cwd` gets no sentence. Code, status and the "Fix: …" tail are
  unchanged. The sentence is bounded, lives in `describeInterpolateErrors`, and
  is pinned by `test/interpolate.test.mjs`;
- **expansion** — unchanged and still lenient: on a new DSH, a stored
  `{{cwd}}` stays literal for that turn (the section never interpolates, §16.9),
  so an upgrade can never take a session's prompt down. The switch's note says
  both consequences next to the list;
- **compatibility direction** — an older DSH keeps the exact pre-g-080 list,
  note and behaviour; the probe is read-only, adds no route and no field, and
  the only new network traffic is one `GET /interpolate` per page load/reload
  (the host has already cached the table, so it costs no `assemble()`);
- **not claimed** — the plugin cannot stop a user from storing `{{cwd}}` in a
  layer that explicitly states the switch OFF (§16.4), and does not rewrite
  stored text on upgrade. It reports the state where the user writes, and
  refuses only the armed writes the existing rules already refuse.

---

## 17. The upstream update check (g-030; npm first in Revision 27, g-042; the download region in Revision 28, g-043)

**Revision 27 (npm is the primary source, GitHub Releases the fallback — g-042).**
The check used to ask the GitHub Releases API and nothing else. It now asks the
**npm registry** first (`<registry>/dsh-prompt-setting`, read for
`dist-tags.latest`) and falls back to the GitHub Releases API only when npm could
not answer. Every answer carries a new **`source`** marker (`"npm"` / `"github"` /
`null`) and, for an npm answer, the packument's own **`versions[<version>].dist.tarball`** —
which §18.2 then installs from. The registry base address is **injectable**
(`updateCheck.registry`, default `https://registry.npmjs.org/`); that one slot is
what g-043's download-region choice wires into. **No route, no query parameter,
no preference-file byte and no existing field changes meaning**: `source` and
`tarball` are additive, so a pre-g-042 client renders exactly as it did.

**Revision 28 (the download region, decided once by availability — g-043).** The
check's source is now the user's choice: 「默认」(npm first, GitHub as the
fallback) / 「中国大陆」(the npmmirror registry) / 「自定义」(an address they
typed, validated before it is saved). The choice lives in the same
`preferences.json` as the switch, is resolved **per check** (§17.6), and the
first-ever default is decided by a bounded reachability probe of the two
registries — **never by an IP lookup** (§17.9). Two new methods
(`GET`/`PUT /prompt-setting/download-region`, §17.7/§17.8), one new card row
(§17.10), six new codes and **no changed byte** in any existing response field:
`region` and `registry` are additive on the check payload, and every pre-g-043
client renders exactly as it did.

### 17.1 Why a Host route, and why npm first

This plugin is installed as a tarball or a `link:`, so nothing in npm's own
tooling ever tells a user that upstream moved on. The check exists to answer that,
and it asks the address the package is actually **published** to: the owner's
original decision (2026-10-03) was one `GET` against the **GitHub Releases API**;
g-042 re-founded it on the **npm registry** — the registry is where
`dsh plugin add dsh-prompt-setting` resolves from and the one address a mirror can
be pointed at — and kept GitHub Releases as the **degradation path**, so a profile
behind a registry that does not carry the package still gets an answer. The request
is made by the **Host**, not the page: Node has no CORS wall, the answer can be
cached, the request can time out, and the whole feature can be switched off
server-side. The page only ever reads the result.

Four properties are contract, not implementation:

- **never a false positive.** `hasUpdate: true` is emitted only when both
  versions parse and `latest > current`. Every undecidable case is
  `hasUpdate: null`;
- **a failure is a value.** The route answers `200` for every outcome it can
  have — including a network error, a timeout and an HTTP error from either
  upstream. Only a malformed `PUT` body is an ordinary `400` (§17.4). No update
  check can produce a `5xx`, and none can paint the settings page red;
- **npm first, GitHub only as the fallback.** The fallback runs when npm **could
  not answer** — never because its answer was inconvenient: a registry that says
  "you are up to date" *is* the answer (§17.2);
- **one identifiable request per upstream, no user data, and the answer names its
  source.** At most one `GET` per upstream, `user-agent:
  dsh-prompt-setting/<version>`, `accept: application/json` for the registry and
  `accept: application/vnd.github+json` for GitHub. No body, no cookies, no query
  derived from this machine, this session or this workspace — and `source` says
  which upstream produced the payload the page is reading.

### 17.2 `GET /prompt-setting/update-check`

Query: `force` (optional). The **npm** URL is `updateCheck.registry` plus the
package name. That option has **three states**, and the first two may not be
collapsed into one (g-043 review fix):

| `updateCheck.registry` | Means | Effect |
| --- | --- | --- |
| absent, `undefined`, blank | "unstated" | the shipped default, `https://registry.npmjs.org/` |
| `null` | "**this source is refused**" | the npm path is disabled **and the GitHub fallback is not taken either**: `200 {ok:false, code: "registry-invalid"}`, `source: null`, **zero outbound requests**. This is what `resolveDownloadRegion()` answers for a `custom` region whose address is unusable (§17.6) |
| a string | the configured base | normalized; an unusable string (a bare host, `file:`, junk) disables the npm path and GitHub answers, with the npm reason beside it — Revision 27's behaviour, kept |

A resolver that **throws** counts as unstated, never as a refusal: a broken
preferences getter must degrade to the shipped default rather than silently
disabling the npm path.
The **GitHub** URL is the fallback's: `package.json`'s `repository.url`, parsed
once per check by `parseRepositorySlug` into `{owner, repo}`; nothing is hardcoded
a second time and no request input reaches either URL. The accepted manifest
spellings are `git+https://…`, `https://…`, `git://…`, `git+ssh://git@…`, the
scp-style `git@github.com:owner/repo.git` and the `github:owner/repo` shorthand;
anything that is not `github.com` with exactly two path segments is refused
(`200`, `ok:false`, `error.code: "no-repository"`).

**Decision order, and it is the whole of g-042's change:**

| # | Asked | Outcome |
| --- | --- | --- |
| 1 | the switch (§17.4) | off ⇒ `hasUpdate: false`, **zero requests**, `source: null` |
| 2 | the cache (§17.3) | fresh ⇒ the cached payload with `cached: true`, `source` preserved |
| 3 | the npm registry | a `dist-tags.latest` that parses ⇒ **that is the answer**, `source: "npm"`, GitHub is not asked |
| 4 | the npm registry | impossible to answer (see below) ⇒ go to 5 |
| 5 | the GitHub Releases API | a 2xx release ⇒ the answer, `source: "github"` |
| 4b | the **region's** registry (§17.6), or an explicitly refused source | step 5 is **skipped** when the region is `cn`/`custom` **or** the option is an explicit `null`. A mirror that cannot answer is `ok:false` with `error.code: "registry-unavailable"`; a source that could not even be asked (an unusable saved address, a refused `null`) is `registry-invalid` with `source: null` and no request at all. Either way `error.region` / `error.registry` / `error.reason` name what was involved, and nothing is cached |
| 6 | — | neither answered ⇒ `ok:false`, `source: "github"`, `error` naming the GitHub attempt and `error.npm` naming the npm attempt |

The npm attempt is **unusable** — and the check goes on to GitHub — when: there is
no usable registry, the transport throws, the request times out, the status is not
2xx (including `404`: this registry does not carry the package), the body is not a
package document, `dist-tags` or `dist-tags.latest` is missing, or
`dist-tags.latest` is not a version. Not one of those is reported as "upstream
says nothing": they are npm's silence, and the fallback exists for exactly them.

The body of an **npm** answer:

```json
{
  "ok": true,
  "enabled": true,
  "current": "0.3.3",
  "latest": "0.3.4",
  "latestTag": "0.3.4",
  "hasUpdate": true,
  "releaseUrl": null,
  "publishedAt": "2026-09-25T00:00:00.000Z",
  "source": "npm",
  "tarball": "https://registry.npmjs.org/dsh-prompt-setting/-/dsh-prompt-setting-0.3.4.tgz",
  "region": "default",
  "registry": "https://registry.npmjs.org/",
  "checkedAt": "2026-10-08T09:00:00.000Z",
  "cached": false,
  "error": null
}
```

`region` and `registry` (**Revision 28**, additive) name the download region this
answer was produced under and the base address the npm path asked — `registry` is
`null` when it could not be asked at all. They are what makes「which source
answered」readable off the payload instead of inferred from the settings page. A
pre-Revision-28 client ignores both and renders exactly as it did.

The body of a **GitHub** answer (the pre-Revision-27 shape, plus `source`):

```json
{
  "ok": true,
  "enabled": true,
  "current": "0.3.3",
  "latest": "0.3.4",
  "latestTag": "v0.3.4",
  "hasUpdate": true,
  "releaseUrl": "https://github.com/zangxx66/dsh-prompt-setting/releases/tag/v0.3.4",
  "publishedAt": "2026-10-01T00:00:00Z",
  "source": "github",
  "tarball": null,
  "region": "default",
  "registry": "https://registry.npmjs.org/",
  "checkedAt": "2026-10-08T09:00:00.000Z",
  "cached": false,
  "error": null
}
```

| Field | Meaning |
| --- | --- |
| `ok` | `true` when the check produced a decidable or explicitly undecidable answer; `false` on a failure, with `error` set. |
| `enabled` | The switch as persisted (§17.4). Answered on both verbs so the page needs one round trip, not two. |
| `current` | This package's `PLUGIN_VERSION` (the same constant the ping reports). |
| `latest` | The normalized `major.minor.patch` of the reported version, or `null` when there is nothing usable. The raw string is never echoed as a version. |
| `hasUpdate` | `true` only for a confirmed newer version; `false` when the current version is equal or newer; `null` when it cannot be decided. |
| `latestTag` | The version **as published**, verbatim, for the same version as `latest` — the GitHub release tag, or npm's `dist-tags.latest` — or `null` when the answer is not about a published version. `latest` is canonicalized (`v0.1.2` → `0.1.2`) and is therefore the wrong string for a release **asset** path; both travel on one payload, from one request, so「install this version」can never name a tag the check did not see (g-032, §18.2). |
| `releaseUrl` | GitHub: the release's `html_url`, else `https://github.com/{owner}/{repo}/releases/tag/{tag}`, else `null`. npm: always `null` — the page's one link is labelled for a release page, and pointing that label at a registry URL is g-043's copy to write. |
| `publishedAt` | GitHub: the release's `published_at`. npm: the registry document's `time[<latest>]`. Either way `null` when upstream did not say. |
| `source` | **Which upstream produced this payload**: `"npm"`, `"github"`, or `null` when no upstream was consulted at all (the switch is off, or the runtime has no `fetch`). Additive, for display and diagnostics. |
| `tarball` | **The npm answer's install spec**: the packument's `versions[<version>].dist.tarball`, verbatim — or `null` on any answer that is not an npm one, and `null` when the document carried no usable string. What the field *is* is upstream's word; whether it may be handed to pnpm is decided in §18.2. |

**Where the tarball is read from (revision 27 review fix).** A real npm packument
has **no top-level `dist`** — full (`application/json`) and abbreviated
(`application/vnd.npm.install-v1+json`) documents alike put every version's
artifact at **`versions[<version>].dist.tarball`**; the top level carries `name`,
`dist-tags`, `versions`, `time` and friends. The first revision of §17 read
`body.dist` and answered `tarball: null` for **every real check** while passing its
own tests — the defect the owner's real-machine review caught, and the reason the
lookup below is stated as contract:

1. `versions[dist-tags.latest]` — the dist-tag **verbatim** (`v0.2.0`);
2. `versions[<canonical version>]` — the same version canonicalized (`0.2.0`), for a
   dist-tag that carries a `v` the version keys do not;
3. a top-level `dist.tarball` — a **tolerance** for a non-standard registry, never
   the primary source.

The request keeps `accept: application/json` (the full packument, whose `time`
object is what `publishedAt` reads). Switching to the abbreviated document would
not move the tarball path at all, but it would drop `publishedAt`; that is a
deliberate non-change, not an oversight.
| `checkedAt` | When this answer was produced (ISO 8601), including a cached one — it names the check, not the read. |
| `cached` | `true` when the answer comes from the cache rather than a fresh request. |
| `error` | `null`, or `{code, message}` plus `status` for an HTTP error. Codes: `no-repository`, `fetch-unavailable`, `network-error`, `timeout`, `http-error`, `invalid-response`, `no-release`, `unparsable-tag`, `uncomparable-version`. When **both** upstreams failed, the payload carries the GitHub attempt's code/message and the npm attempt's own reason as `error.npm` (`{code, message, status?}`, present only when the npm path really ran). |

The decision table, which is the whole point:

| Situation | `ok` | `hasUpdate` | `error.code` | `source` |
| --- | --- | --- | --- | --- |
| npm `latest > current` | `true` | `true` | — | `npm` |
| npm equal, or `current` newer | `true` | `false` | — | `npm` |
| npm unusable, GitHub `latest > current` | `true` | `true` | — | `github` |
| npm unusable, GitHub equal/newer | `true` | `false` | — | `github` |
| npm unusable, GitHub 404 (no release yet) | `true` | `null` | `no-release` | `github` |
| npm unusable, GitHub tag is not a version (`nightly`, `1.2`, `1.2.3.4`) | `true` | `null` | `unparsable-tag` | `github` |
| npm unusable, GitHub body is not a release object / has no `tag_name` | `true` | `null` | `invalid-response` | `github` |
| npm version parses, this package's own does not | `true` | `null` | `uncomparable-version` | `npm` |
| both fail to answer (network error, timeout, HTTP ≠ 2xx) | `false` | `null` | `network-error` / `timeout` / `http-error` (+ `error.npm`) | `github` |
| npm unusable, no usable repository URL either | `false` | `null` | `no-repository` | `github` |
| no `fetch` at all | `false` | `null` | `fetch-unavailable` | `null` |
| switch off (`enabled: false`) | `true` | `false` | — | `null` |

`hasUpdate: null` renders **nothing on the main page** (no banner, no error — §13.9);
inside 「高级」 it gets one neutral sentence (「上游暂时没有可用的版本信息」), because it
is a *fact about upstream* rather than a failure of the check. The distinction is
deliberate and asserted both ways: a **failed** check (`ok:false`) renders no such
sentence and no red line either. The two used to share one condition, which read
the sentence on failure and hid it for the four upstream cases it was written for.

Semver parsing tolerates a leading `v`/`V` and a `-prerelease`/`+build` suffix, and
**compares only the core triple** — a documented simplification with a known
direction:

- `1.0.0` and `1.0.0-rc.1` compare **equal**, so `hasUpdate` is `false`. That is a
  **missed** update (a prerelease is never reported as newer), never a false
  positive: the rule "never claim an update that is not one" outranks "never miss
  one", and a missed prerelease costs nothing here because `/releases/latest`
  excludes prereleases upstream by definition and this package ships stable
  releases. Making `1.0.0-rc.1 < 1.0.0` would mean implementing full semver
  precedence for a case the data source cannot produce;
- comparison is numeric per segment, so `0.10.0` is newer than `0.9.9`;
- an npm `dist-tags.latest` that carries npm's own `v`-less spelling is compared
  the same way; a `latest` that reads `beta`/`next`-style is not a version and
  sends the check to the fallback rather than being guessed at.

### 17.3 Cache, timeout, and what is never cached

- **TTL 6 hours** (`UPDATE_CHECK_TTL_MS`). A repeat inside the window answers the
  cached payload with `cached: true` and performs **no** request — including a
  payload whose `source` is `github`, which is **not** re-opened by asking npm
  again. The cache lives on the mount, so a `dsh web` restart starts fresh;
- **`?force=1`** skips the cache — the「立即重查」button and the tests — and
  skips **only** the cache: a closed switch still answers without asking;
- **decidable answers are cached, failures are not.** `hasUpdate: true|false` and
  the determinate "nothing usable" answers (a GitHub 404, an unparsable tag) are
  cached, so an upstream without releases does not get re-asked on every page
  load. A network error, a timeout and an HTTP error are never cached: the next
  request starts at npm again;
- **timeout 5 s** (`UPDATE_CHECK_TIMEOUT_MS`), enforced with both an
  `AbortController` signal and an internal race, so even a transport double that
  ignores the signal cannot wedge a page. It is **per upstream attempt**: a check
  that has to fall back costs at most two timeouts, and a fallback is never
  retried inside one check;
- the transport, the clock, the two bounds **and the registry base address** are
  injectable through the plugin config
  (`updateCheck: {fetch, registry, now, ttlMs, timeoutMs}`), which is how the
  tests drive the real route offline. A profile that declares nothing gets the
  shipped defaults (`https://registry.npmjs.org/`). Revision 28 shares that
  **same transport** with the download-region probe (so a profile — or a test —
  that stubs one `fetch` stubs every outbound request this plugin can make), and
  adds the probe's own optional bounds
  (`downloadRegion: {probeTimeoutMs, checkTimeoutMs, ttlMs}`).

### 17.4 `PUT /prompt-setting/update-check`, and the preference file

Body: `{"enabled": boolean}`. Anything else is **`400 invalid-enabled`** — the
same code and the same shape-refusal rule as `PUT /interpolate` — and no file is
written.

The answer is always `200`:
`{"ok": true, "enabled": false, "saved": {"enabled": false}, "effectiveFrom": "immediate", "error": null}`.
A write that cannot be persisted (an unwritable `$DSH_HOME`) answers
`200 {"ok": false, "enabled": <unchanged>, "error": {"code": "preferences-unwritable", …}}`
rather than a `5xx`: this feature's promise not to break the settings page covers
its own configuration too.

The preference lives in **its own file**, `<DSH_HOME>/prompt-setting/preferences.json`:

```json
{ "updateCheck": false }
```

**This file is also carried by a full backup (Revision 53, §11.7)**: `GET
/export` copies the whole document into its top-level `preferences` field, and
`POST /prompt-setting/import` **replaces this file as a whole** from that field —
so the routes in this chapter are no longer its only writer.

**Revision 28** adds the download region to the **same** document and the same
atomic write path (§17.6): the keys are `downloadRegion`, `downloadRegionRegistry`
(only meaningful for `custom`) and `downloadRegionAuto` (`true` when the value was
decided by the availability probe rather than by the user):

```json
{
  "updateCheck": true,
  "downloadRegion": "custom",
  "downloadRegionRegistry": "https://mirror.example/npm/",
  "downloadRegionAuto": false
}
```

A document that states none of the three normalizes **byte-identically** to what
it did before this revision (the region keys are carried through only when the
document states them), an unknown region id or a junk address is dropped rather
than repaired, and the switch's own write is **merged** into the document — an
atomic write replaces the whole file, so writing only `{updateCheck}` would
silently erase the user's region.

- **not** in `overrides.json`. The switch is a fact about this installation's
  behaviour, not an override of any prompt section, and putting it in the layer
  config would drag it through the export / import / history / snapshot schemas —
  every one of which is a frozen contract that must not grow a field because a
  switch was added;
- **default `true`** (checking on). A missing, unreadable or malformed file all
  answer "on", and a malformed one is reported (`error.code: "invalid-json"`)
  rather than silently rewritten — the next save repairs it;
- **only the boolean `false` closes the switch.** `"false"`, `0`, `null` and
  anything else fall back to the documented default rather than being
  truthy-coerced into a privacy decision;
- `enabled:false` means **zero outbound requests**, including on page mount
  (§13.9) and including `?force=1`.

### 17.5 What this does not do

- no automatic download and no automatic install **by this check**: it reports,
  and the user follows the link. Installing is a separate, explicitly confirmed
  route added by g-032 (§18) — and that one never restarts anything either;
- no DSH platform version check — that is `scripts/check-compat.mjs` (g-013);
- ~~no mirror choice and no region detection~~ **(Revision 27; superseded by
  §17.6–§17.9 in Revision 28).** Revision 27 made the registry base address
  injectable and stopped there. Revision 28 wires the「下载区域」preference into
  that slot, and the detection that decides a first-visit default is
  **availability**, never location: no IP lookup, no third-party geolocation
  service, no dependency. The historical note is kept because it records what
  that revision deliberately did not do;
- no new runtime dependency: Node's built-in `fetch`, nothing else;
- no change to any existing route's response shape. `ping`, `snapshot`,
  `overrides`, `history`, `diff`, `export`, `import` and `interpolate` answer
  exactly what they answered before; the eighth route is additive, and the
  fields Revision 27 and Revision 28 add to it (`source`, `tarball`, `region`,
  `registry`) are additive too;
- no user data on the wire, and no per-session/per-workspace variation: the
  answer is the same for every session of one install.

### 17.6 「下载区域」: the three sources, and the order they are resolved in

**Revision 28 (the download region, and the first-visit detection — g-043).** The
owner asked for a choice of update **source**, in the「检查更新」card, with a
sensible first-run default. This revision adds the preference, the two methods
that read and write it, the detection that decides it once, and the strict
validation of a typed mirror address. **The update check's own response shape and
the install route's behaviour for the default source are unchanged**; what a
region changes is *which registry the npm path asks*, which the check already
carries (`registry`, §17.2) and the install already follows (§18.2).

Three ids, and only three — `default` / `cn` / `custom` (`DOWNLOAD_REGIONS`):

| `region` | The source it means | `registry` |
| --- | --- | --- |
| `default` | npm first, GitHub Releases when npm cannot answer — the shipped order (§17.1) | `https://registry.npmjs.org/` |
| `cn` | The npmmirror registry | `https://registry.npmmirror.com/` (`CN_NPM_REGISTRY`, a **constant**: the option's whole promise is that this exact address is what gets asked). **Corrected 2026-10-08** — the requirement first named `mirrors.tuna.tsinghua.edu.cn/npm/`, which serves no npm registry at all (§17.9) |
| `custom` | A base address the user typed and the Host validated | the stored address, normalized |

**Source resolution order** (per check, per install — so a switch takes effect on
the next one, with no remount):

1. **`config.updateCheck.registry`** — an operator-declared base (Revision 27's
   injectable slot). When a profile declares it, it **pins the npm base and the
   fallback policy**: the pre-Revision-28 order stands (npm, then GitHub), because
   a deployment-level declaration outranks a per-user UI choice;
2. otherwise the **stored `downloadRegion`** — the user's, or a probe's;
3. otherwise the **shipped default** (npmjs, with the GitHub fallback).

The effective pair is also the **cache key** of the check: switching a region
invalidates the cached answer, because a six-hour-old answer from the *previous*
source being served while the card says「中国大陆」is exactly the confusion
criterion 7 forbids.

`custom` with an address that cannot be used resolves to `registry: null`, which
**disables the npm path** rather than substituting npmjs.org — the one thing a
silent fallback may never do. That `null` is a *statement*, and §17.2 makes it one:
an explicitly refused source is answered as `200 {ok:false, code:
"registry-invalid"}` with **zero outbound requests**, and the GitHub fallback is
not taken either (g-043 review fix: `null` used to fall through
`normalizeRegistry`'s "not a string ⇒ the default" branch and quietly ask
npmjs.org, so the page said「自定义」while the request went to the public
registry).

**Where a `custom` address may come from.** Only from a person typing it into this
settings page on this machine, and only through `PUT /prompt-setting/download-region`
(§17.8). It is never read from a workspace file, an override, an exported document
or any other per-project artifact, so a cloned repository cannot point this
install's update traffic at an attacker's host. This is stated as a **boundary**,
not as a mitigation: the address is validated for shape and availability, but the
defence is that the set of people who can supply one is exactly the set of people
who can use this machine (a single-user, local-only surface).

### 17.7 `GET /prompt-setting/download-region`

Reads the choice. No request is made to any registry when a region is already
stored; with nothing stored this method also *decides* it (§17.9). Always `200`:

```json
{
  "ok": true,
  "region": "default",
  "registry": "https://registry.npmjs.org/",
  "custom": null,
  "detected": false,
  "stored": true,
  "error": null,
  "probed": false
}
```

- `region` / `registry` are what the check will use, resolved by §17.6;
- `custom` is the **stored** custom address whatever it resolves to (`null` for
  the other two regions), and `error` is `{"code": "registry-invalid"}` when a
  stored custom address is unusable — the one case the card reports as a
  standing condition rather than a page notice;
- **`detected: true` means the Host decided this value by the availability probe** on the
  first visit, not the user (§17.9). It is the marker the page renders as
  「已自动判定（该源能取到本包）」, and it may never be claimed by the client;
- `stored` is about the **document**, not the value: an explicit「默认」has been
  decided and is never re-decided by a later probe;
- `probed: true` reports that this request ran the detection; a `GET` that
  skipped it while the switch is off also carries `"skipped": true`;
- **only a verdict that found a usable source is stored** (g-043 review fix).
  When neither registry served the package — a timeout, a network error, a runtime
  with no `fetch`, an offline first visit — the answer is still the conservative
  `default`, but with `detected: false`, `stored: false`, `written: false` and
  `"undecided": true`, and **nothing is written**: the next process probes again.
  Persisting such a run would freeze「默认」for good (a stored region short-circuits
  every later `GET`, past even the in-process cache) and would let the page claim
  an automatic decision it never made. The 6 h in-process cache is unaffected and
  is what spares one process a probe per request — it is not a decision;
- a write that fails during the first-visit detection answers the probe's own
  verdict plus `written: false` and `writeError` — the read never becomes an
  error page, and nothing is re-decided from a failed write.

### 17.8 `PUT /prompt-setting/download-region`, and its codes

Body: `{"region": "default" | "cn" | "custom", "registry": "<address, for custom>"}`.

`region` is a **shape** fact, so anything else is the route's ordinary
**`400 invalid-region`** and nothing is written. A `custom` **address** is
*content under validation* — one class of which is decided by a network round
trip — so every validation failure is a **`200`** with `{ok: false, code, …}`
for the dialog's red line, exactly like an unwritable preference file:

| `code` | Meaning | What it cost |
| --- | --- | --- |
| `registry-invalid` | The address is not `http(s)`, or has an empty host, credentials, a query string or a fragment (§17.8.1). Also when a stored custom address is unusable. | nothing was asked |
| `registry-unreachable` | Nothing answered within the bound — a timeout or a network error (`reason.code` says which) | one `GET` |
| `registry-http-error` | Something answered, with a non-2xx status (`status` carries it) | one `GET` |
| `registry-not-npm` | A 2xx whose body is not a **packument** (no `dist-tags.latest`) | one `GET` |
| `preferences-unwritable` | The choice validated but could not be persisted | the write |

A successful write answers
`{"ok": true, "region": …, "registry": …, "saved": {…}, "effectiveFrom": "immediate", "error": null}`.
**A refusal writes nothing**: the effective source is whatever it was, which is
also why the page's control may not move to the option that was clicked
(§17.10).

#### 17.8.1 What a custom address must look like

Strict, and deliberately stricter than the lenient normalization an injected
profile value gets (`normalizeRegistry`), because this one gates a text field:

- `http(s)://` only — a bare host, `file:`, `ftp:` and junk are refused;
- **a host, as typed** (`http:///npm` is refused: the URL parser would otherwise
  read `npm` as the host, a different address from the one in the field);
- **no credentials** (`https://user:pw@mirror/`) — the host would receive them on
  every check, and this page may not become a way to make the plugin transmit a
  password;
- **no query string and no fragment** — refused rather than silently stripped: a
  user who typed one meant something by it;
- otherwise the same address with **exactly one** trailing `/`.

Availability is then decided by one bounded `GET` of `<registry>dsh-prompt-setting`
(5 s, `REGISTRY_CHECK_TIMEOUT_MS`), which must answer 2xx **and** carry
`dist-tags.latest` as a non-empty string. The shape checked is the real packument
shape: there is **no top-level `dist`** in a registry document (that lesson is
Revision 27's, §17.2, and it is why the availability probe reads `dist-tags`
rather than a flattened field).

### 17.9 The first-visit default is an availability probe, never a location

With **nothing stored** — and only then — `GET /download-region` decides, in this
order:

1. one bounded `GET` of `https://registry.npmjs.org/dsh-prompt-setting`
   (`REGION_PROBE_TIMEOUT_MS` = 2.5 s). The document must answer **2xx** *and*
   carry a non-empty `dist-tags.latest`; a `404`, an HTML error page, a login
   page, a timeout and a connection error are all "no". ⇒ `default`;
2. only if npmjs did not serve the package, the same request against
   `https://registry.npmmirror.com/dsh-prompt-setting` ⇒ `cn`;
3. neither served it ⇒ `default`, the conservative fallback.

Then the verdict is **written as an explicit choice** with
`downloadRegionAuto: true`, so the next visit — and the next restart — reads a
decision instead of re-deciding. A user's own choice is never overwritten.

**The question is availability, not reachability, and that distinction is the
whole of the 2026-10-08 correction.** The probe used to read
`https://registry.npmjs.org/-/ping` and count *any* HTTP answer as success, which
means a host that answers `404` for every package — a host with no npm registry
behind it at all — was read as the *best* available source. The probe now issues
the same request the check itself issues, against the same package, and applies
the same shape rule (`dist-tags.latest`), so「这个源可用」means exactly one thing
in both places. It also has one fewer moving part: there is no `/-/ping` path, no
liveness constant and no second notion of "the registry is fine" anywhere in this
module.

2.5 s per probe, not 1.5 s, because a **packument is heavier than a ping**: measured
on this machine, npmjs answers the document in ~0.9 s warm (1.5 s cold) and
npmmirror in ~0.2 s. The cap still satisfies「短超时」, and the worst case — both
probes timing out one after the other — is 5 s, on a request the page is not
waiting to paint for (§17.10).

Five properties are part of the contract, not of the implementation:

- **no IP lookup and no third-party service.** The only two addresses the
  detection can ask are the two registries themselves; there is no dependency,
  no geo database and no request to a location API. (A user behind a proxy is
  served by npmjs, so「默认」is both the safe and the correct answer there — the
  false-positive case a location guess would get wrong.)
- **bounded.** Each probe is capped at 2.5 s, so the worst case is 5 s, and
  validating a typed address is capped at 5 s. `AbortController` plus an internal
  race, exactly as the check does (§17.3): even a transport that ignores the
  signal cannot wedge the request.
- **cached, and one probe at a time.** A verdict is reused for 6 h
  (`REGION_PROBE_TTL_MS`) and concurrent asks share the single in-flight probe.
  The probe deliberately does **not** touch the check's own 6 h answer cache
  (§17.3): the two answer different questions, and a probe is not a check.
- **never on the page's critical path.** The detection runs inside its own
  request, never during mount, so the settings page paints first and the verdict
  arrives asynchronously — and with the update-check switch **off** it does not
  run at all: no stored region, switch off ⇒ no outbound request, the
  conservative `default` answered and **not persisted** (there is nothing
  detected to write). §17.4's「off means zero outbound requests」keeps holding.
- **a failure is always a value.** A timeout, a network error, a runtime with no
  `fetch` and an unwritable preference file all degrade to `default` with
  `ok: true`. Nothing here throws at a route.

**Measured on this machine (2026-10-08), across candidate mirror hosts.** These are
facts about the upstreams, not about the implementation, and the first two are why
the requirement itself was corrected:

| Source | `GET <host>/dsh-prompt-setting` | Time | Serves this package |
| --- | --- | --- | --- |
| `registry.npmjs.org` | `200`, `dist-tags.latest` = `0.1.5` | 937 ms–1.5 s | ✅ |
| `registry.npmmirror.com` | `200`, `dist-tags.latest` = `0.1.5` | 64–210 ms | ✅ |
| `mirrors.tuna.tsinghua.edu.cn/npm` | **`404`** | 346 ms | ❌ — and `express` is `404` too |
| `mirrors.ustc.edu.cn/npm` | **`404`** | — | ❌ |
| `mirrors.cloud.tencent.com/npm` / `repo.huaweicloud.com/repository/npm` | `200` | 509 ms / 712 ms | ✅ (candidates, not chosen) |

- **The Tsinghua host is not a mirror of anything npm-shaped.** `/npm/`,
  `/npmjs/` and `/npm-registry/` all answer `404`, `/help/npm/` is `404`, and the
  site's remaining npm-era path is `/nodejs-release/`. It is therefore not "a
  mirror that has not picked this package up" — it is a host that serves no npm
  registry, which is why §17.6's `cn` registry is `registry.npmmirror.com`: a
  source has to be able to answer the check, and "reachable" alone was never
  evidence that it could;
- **the discriminator is the package document, and the ping-era rule failed it.**
  `mirrors.tuna.tsinghua.edu.cn/npm/-/ping` answers `404` (nginx), i.e. a host
  that serves nothing still *answers* — so under「any HTTP answer counts」it read
  as the best available source and would have been chosen as「中国大陆」. That is
  the defect this correction removes, and `test/update.test.mjs` freezes it: a
  probe transport that answers `404` for the document must decide `cn` when the
  mirror serves it, never `default`;
- **「中国大陆」now works end to end.** With `PUT {region:"cn"}` stored, the live
  check answered `200 {ok:true, source:"npm", region:"cn", latest:"0.1.5",
  tarball:"https://registry.npmmirror.com/dsh-prompt-setting/-/dsh-prompt-setting-0.1.5.tgz"}`
  — the npmmirror registry serves this package, so both the check and the install
  now take the mirror's own artifact. The same address passed the custom-address
  validation (`200 {ok:true}`), while `https://mirrors.tuna.tsinghua.edu.cn/npm`
  was refused there with `registry-http-error` (`status: 404`) — the validation and
  the probe apply the *same* rule, so a source that cannot serve the package
  cannot be selected either way;
- **what an unusable chosen source does** (the rule, not the Tsinghua case). With
  「中国大陆」or「自定义」selected and the source unable to serve the package, the
  check answers `200 {ok:false, error.code: "registry-unavailable"}` with the
  region, the address and the underlying reason — the structured error of §17.6,
  with **no** fallback to npmjs.org or to GitHub. That is the intended behaviour
  (the user asked for that source), and it is why the card reports a mirror's
  failure instead of quietly showing the default's answer;
- **live run of the review fix.** With `downloadRegion: "custom"` and an unusable
  saved address (`mirror.example`) in `preferences.json`, a real mount answered
  `200 {ok:false, error.code:"registry-invalid", source:null, region:"custom",
  registry:null}` with **zero outbound requests** (a counting wrapper around the
  real `fetch` recorded none) — the refusal reaches nobody, not npmjs.org and not
  GitHub;
- **live runs.** `detect()` against the real network decided `default`
  (`npmReachable: true`) in **866 ms**; the same detector with npmjs made
  unreachable decided `cn` (`cnReachable: true`) in **82 ms**; a first visit on a
  fresh `$DSH_HOME` answered `200 {"region":"default","detected":true}` in
  **565–1170 ms** and wrote
  `{"updateCheck":true,"downloadRegion":"default","downloadRegionAuto":true}`.

### 17.10 Client surface

In the「检查更新」card (`data-region="update-setting"`, §17.2), one more row:
`data-region="download-region"`, carrying `data-download-region="<id>"`,
`data-download-region-detected="true|false"` and
`data-download-region-stored="true|false"`, with the control
`data-action="update-region-select"` — a native `select` over exactly the three
ids (`默认` / `中国大陆` / `自定义`) and nothing else. Choosing `default` or `cn`
sends the `PUT` immediately; choosing `custom` opens the dialog and **writes
nothing** until it is submitted.

- the value shown is the **Host's** stored region, never the option that was just
  clicked: a refused write visibly leaves the old source in force;
- `detected: true` renders `data-role="update-region-auto"` — the
  「已自动判定（该源能取到本包）」line — so a default the page chose never looks like one
  the user chose;
- a stored `custom` address the Host cannot use renders
  `data-role="update-region-unusable"` (`data-update-region-error="<code>"`)
  beside the control. It raises **no** page notice: it is a standing condition,
  not the outcome of an action;
- the「自定义」dialog is `data-region="region-dialog"` with the field
  `data-role="region-input"`, the actions `data-action="region-save"` /
  `data-action="region-cancel"`, and — only while a validation failed —
  `data-role="region-error"` carrying `data-region-error="<code>"` rendered in
  the error colour. **The dialog stays open on a refusal**, the saved value is
  untouched, and the failure is never reported through the page notice, which
  would render behind the overlay;
- a successful switch **drops the previous check's fact** (the banner) and
  re-checks once: the old answer came from the old source, and leaving it up
  would let 「立即更新」install an artifact the new source may not carry.

## 18. 「立即更新」— installing a release through the official plugin manager (g-032; the npm install spec in Revision 27, g-042)

### 18.1 What it is, and what it deliberately is not

The update check (§17) tells a user that upstream moved on; it does not act.
This revision adds the one action the owner asked for (2026-10-03): a
「立即更新」button that has the **Host** install the release it just named, using
the official `pluginManager` service — and then asks the user to restart the
thing they actually started (g-036: `dsh web` from a terminal, or the DeepSeek
Harness application; §18.8).

The shape of the promise is the contract, and every negative is as load-bearing
as the positive:

- **the Host installs, the page only asks.** The page never runs a package
  manager, never downloads a tarball and never writes a file;
- **never a restart.** No route, no `inject`ed service call and no client code
  restarts `dsh web`. `ChangeResult.application === 'restart-required'` is a
  **success**, and its instruction —「已安装 vX.Y.Z」followed by what *this*
  launch shape has to do — is what reaches the page. The sentence is chosen from
  `launchKind` (§18.8) and is never written into a route: which launch shape the
  Host has is a fact about the Host, not about the request;
- **never a 5xx.** Every outcome is a `200`: a refusal
  (`{ok:false, code, message}`), a running install, a finished one, a failed one.
  Only a request whose **shape** is wrong is an ordinary `400`;
- **never an unapproved build script.** `installBundle` is called without
  `approvedBuilds`, so nothing writes the profile's `allowBuilds`. Approving a
  build script is a decision that must be made by a person looking at the script,
  not a side effect of pressing an update button;
- **never an unvetted spec.** The install spec comes from the check's own answer
  and from nowhere else; on the npm branch it must also pass an explicit
  `http(s)`/`.tgz` gate before pnpm ever sees it, and on the GitHub branch it is
  built from the checked tag and version (§18.2). A value that fails the gate is a
  named refusal, not an install;
- **never a `link:` overwrite.** A profile whose `dsh-prompt-setting` dependency
  is a local path is a development working copy; installing over it would replace
  that link with a published package and leave no way back. That case is refused
  with `development-link` and a manual route (owner's decision A1,
  2026-10-04);
- **never a second install.** While one install of this mount is live, a new
  `POST` answers the **running** request's id (`reused: true`) instead of starting
  a second `pnpm add` that would queue on the profile lock behind the first.

### 18.2 `POST /prompt-setting/update-apply`

Body (optional): `{"tag": string}`.

The tag is a **guard**, not an input: when it is present it must equal the tag
the current update check reported, and a mismatch is `400 invalid-request`. The
install spec is always derived from the checker's own answer — the same cached
answer the banner rendered — so「提示的版本 = 安装的版本」holds even though the
browser is untrusted. **Revision 27: which spec that is now follows the check's
`source` (§17.2) — and neither branch is ever taken from the request:**

| `source` | Install spec | Rule |
| --- | --- | --- |
| `"npm"` | the check payload's `tarball` — the packument's `versions[<version>].dist.tarball` (§17.2), verbatim | it must be a string that parses as an absolute `http(s)` URL whose path ends in `.tgz`. A payload that names **nothing** is refused `asset-missing`; a value that is present but is not such a URL (`file:`, `ftp:`, `data:`, `javascript:`, a `.zip`/`.tar.gz`, a relative path) is refused `asset-unverified`. **Neither is ever handed to pnpm** |
| `"github"`, or absent (a pre-Revision-27 Host) | the release asset | `https://github.com/zangxx66/dsh-prompt-setting/releases/download/<tag>/dsh-prompt-setting-<version>.tgz` |

**Revision 28: the spec follows the download region too.** The check's payload is
produced under the region in force (§17.6), so with 「中国大陆」or a valid
「自定义」selected, the `tarball` above is the **mirror's** own
`dist.tarball` — the install asks the source the user chose, and no second
resolution happens here. A mirror that cannot answer produces the check's
structured `registry-unavailable` and no version at all, so the install refuses
with the existing `no-update` sentence rather than installing from somewhere the
user did not pick: nothing is ever silently re-sourced.

**Both npm refusals still carry a clickable manual route** (revision 27 review
fix). An npm answer's `releaseUrl` is always `null` (§17.2), so a refusal that only
echoed it would leave the person with nothing to click. The `manual.releaseUrl` of
these two refusals is therefore, in order: the check's own `releaseUrl` when it has
one, else `https://github.com/{owner}/{repo}/releases/tag/{tag}`, else the
package's npm page (`https://www.npmjs.com/package/dsh-prompt-setting`). The first
two are exactly what a GitHub-branch refusal has always sent, so no client copy
changes and g-043's labelling work is unaffected.

The `.tgz` requirement is not decoration in either branch: DSH refuses a URL that
is neither a git host nor a tarball, and pnpm needs the extension to treat it as
one. In the GitHub branch `<tag>` is used verbatim (it is a path segment, and
`v0.1.2` and `0.1.2` are different asset paths) and every segment is
`encodeURIComponent`-ed before the result is parsed as a `URL`, so no request
input can escape its segment. In the npm branch the URL is upstream's own string:
it is validated and then passed through unchanged, and the profile's literal
"already installed" comparison (§18.2, below) works on that same string.

**Why a tarball.** This repository's package carries a `prepare` script, and
pnpm's build-script approval gate is enforced on the **git** fetch path
(`ERR_PNPM_GIT_DEP_PREPARE_NOT_ALLOWED`, measured on pnpm 12.3.4). The tarball
path does not execute `prepare` on the consumer side, so this route needs no
build approval at all. Two long-term constraints follow, and both are release
process:

- **every release must upload its `npm pack` asset**, named exactly
  `dsh-prompt-setting-<version>.tgz`. Until it does, the button answers the
  named `asset-missing` failure for that release — which is the *expected*
  outcome for any release published before this feature existed, and is why that
  branch must never be silent;
- **this package must not add `postinstall`/`install` scripts.** A tarball
  carrying one is stopped by `ERR_PNPM_IGNORED_BUILDS` (measured). `prepare` may
  stay as it is: the tarball path does not run it.

**The one shortcut that is not an install.** Before the manager is called, the
spec this install would use is compared **literally** with the profile's own
`dependencies['dsh-prompt-setting']` (the same read A1 uses). If they are
identical, the answer is a **finished success**:

```json
{ "ok": true, "reused": false, "alreadyInstalled": true, "launchKind": "cli", "status": { "phase": "done", "status": "done", "application": "restart-required", "restartRequired": true, "installed": true, "error": null, "…": "…" } }
```

Nothing was installed and nothing needs to be, so the page's remaining step is the
manual restart it was going to ask for anyway. This is not politeness: `pnpm add`
on an unchanged dependency reports no new dependency, and the official manager
then throws `ambiguous-install` (`dsh-plugin-manager/lib/index.js:1782`,
`installed.length !== 1`). Letting that happen turned a user's second click into
「安装失败」 on a real desktop profile and spent a pnpm round trip to learn
something this plugin reads from one file. A **different** spec — an older tarball
URL, an npm version, a registry range, a `link:` — still installs normally.

Otherwise, the answer:

```json
{
  "ok": true,
  "reused": false,
  "launchKind": "cli",
  "status": {
    "requestId": "i1-7f3k2a9c",
    "phase": "installing",
    "status": "running",
    "known": true,
    "application": null,
    "version": "0.3.4",
    "tag": "v0.3.4",
    "startedAt": "2026-10-04T09:00:00.000Z",
    "finishedAt": null,
    "cancelRequested": false,
    "cancellable": true,
    "restartRequired": false,
    "installed": false,
    "error": null
  }
}
```

A refusal — nothing was started, so there is no request to track:

```json
{
  "ok": false,
  "code": "development-link",
  "message": "this profile installs dsh-prompt-setting from a local path (link:../x), which is a development working copy: …",
  "launchKind": "cli",
  "manual": {
    "releaseUrl": "https://github.com/zangxx66/dsh-prompt-setting/releases/tag/0.3.4",
    "releaseLink": "open the 0.3.4 release page",
    "command": "dsh plugin add <tarball-or-path>",
    "current": "link:../x"
  }
}
```

Every `update-apply` answer — the started install, the no-op success and the
refusal alike — carries **`launchKind`** (g-036, §18.8): the same enum the ping
reports, read from the Host context while the response is assembled. It is
additive, so a client that ignores it renders exactly as before, and it is a fact
about the Host: no request body or query can set it.

| Refusal code | Meaning |
| --- | --- |
| `installer-unavailable` | No `pluginManager` service in this profile, the profile directory could not be resolved, or the profile's `package.json` could not be read/parsed (so the install form cannot be checked). Nothing was installed, and nothing was written. |
| `development-link` | The profile holds this package as `link:`/`file:`/a path (§18.1, A1). |
| `no-update` | The last check confirmed no newer version, or could not decide. |
| `invalid-request` | The body's `tag` disagrees with the check's tag, or a `requestId` is missing/empty/absurdly long. |
| `asset-missing` | The artifact the check named is not there: the release asset (`404`/`410` from the probe, or pnpm's `ERR_PNPM_FETCH_404`/`E404`), **or** an npm document that names no `dist.tarball` at all (Revision 27). |
| `asset-unverified` | The artifact could not be confirmed: the asset probe answered `401`/`403`, **or** — Revision 27 — the npm document's `dist.tarball` is not an `http(s)` `.tgz` URL. Nothing was installed either way. |

The two artifact codes keep their meanings and their sentences; Revision 27 only
widens *which upstream artifact* they can be about, and the sentence names that
upstream (a registry tarball reads "the npm registry's tarball for vX.Y.Z …"
instead of "the release has no … asset").

**Why the route answers before the install settles.** One install can block for
the profile lock (measured worst case ~2 minutes) plus pnpm's silence timeout
(10 minutes). A settings page cannot hold a request open for that, so the route
returns a `requestId` as soon as the install is *started*, and the page polls
§18.3. The player is the **Host's own** request table (§18.5) because the
official manager deletes a settled request.

**What is checked before anything is started**, in order: the update check's
answer (cached, so zero outbound requests), the install spec's own admissibility
(Revision 27: the npm `dist.tarball` gate above), the tag guard, whether an
install is already running, the plugin manager's presence, the profile directory,
the profile manifest (readable? which install form?), and one `HEAD` against that
spec.

Two of those checks **fail closed**, because "I could not find out" is not
evidence that installing is safe:

- a profile manifest that exists but cannot be read or parsed refuses with
  `installer-unavailable` — it is **not** treated as "this profile does not
  declare the package" (which would skip the A1 check on a profile that was never
  inspected). A manifest that is simply **absent** is different: that is a real,
  readable answer, and the install proceeds (it is what restoring a real install
  means);
- the `HEAD` is a **shortcut, never a gate**. Only two answers refuse:
  **`404`/`410` ⇒ `asset-missing`** (the artifact is not there — the state of
  every release published before this feature existed) and **`401`/`403` ⇒
  `asset-unverified`** (it cannot be fetched anonymously). **Every other answer —
  `500`, `429`, `405`, a redirect that never resolved, a throw, no `fetch` at
  all — means "I could not find out" and must not block an install**: the install
  runs and pnpm's own verdict is the answer. The probe exists to turn the
  *expected* case into a named answer in seconds, not to become a refusal the
  person cannot act on.

The probe reuses the same injected transport as the update check, so a profile
(or a test) that stubs one cannot accidentally reach the network through the
other.

### 18.3 `GET /prompt-setting/update-apply`

Query: `requestId` (optional).

- with a `requestId` this mount knows: the tracked request's phase, its
  application verdict and its structured error (the shape in §18.2);
- with a `requestId` it does not know (or one evicted from the table): `200`
  with `{ "ok": true, "status": { …, "known": false, "status": "unknown", … } }`.
  The official manager deletes a settled request, so "this page no longer knows"
  is a real answer, and it is deliberately not a `404`: nothing about the server
  went wrong, and the client has one branch to render;
- **with no `requestId` at all**: `200` with
  `{ "ok": true, "status": <the oldest running install> | null }`. This is the
  fresh-page question — a browser reloaded mid-install has no id in memory — and
  it can only ever name an install **this mount** started.

Only an empty or absurdly long id is a `400 invalid-request`; the bare `GET` is a
question, not a shape mistake.

Every one of those answers carries `launchKind` beside `ok`/`status` (g-036,
§18.8) — including the `status: null` one, so a client never has to branch on the
field being present.

The `status` values the page branches on are `running`, `done`, `failed` and
`cancelled`, plus `unknown`. `phase` is the finer host-side step
(`installing`/`cancelling`/`done`/`failed`/`cancelled`) and is reported only
through the `data-update-apply-phase` marker (§18.7); the page branches on
`status`, so the two names cannot silently swap roles. Every field is present on
every answer, including the unknown-request one.

### 18.4 `POST /prompt-setting/update-apply/cancel`

Body: `{"requestId": string}`.

The host records the cancel intent in its table — that is what the page's next
poll reads — and forwards it to the manager's `cancelInstall` **without
awaiting** it: the official call resolves only after the install has settled and
its files are restored, which can be minutes, and a cancel button may not hang
for that.

- a live request: `200` `{ "ok": true, "code": "cancelling", "launchKind": "cli", "status": {…} }`;
- a settled, unknown or absent request: `200`
  `{ "ok": false, "code": "not-running", "launchKind": "cli", "status": {…} }`.
  Nothing was stopped;
  that is a fact about the request, not a server error.

A cancel that **races a success** is not reported as a cancellation: if the
install reached the apply step, the settled row says `done` and the page shows
the installed version. Claiming otherwise would be a lie the next poll would
contradict. — The `already-installed` row (§18.2) is settled the moment it is
created, so cancelling it is `not-running` for the same reason: there is nothing
running to stop, and the outcome it already reported stands.

### 18.5 The host's request table

The official manager keeps `requestId → control` only while the install is live
and deletes it when it settles (`installBundle`'s own `finally`), so the state a
page polls must be the Host's. `core/install.js` owns that table as pure policy
(no IO, no clock of its own beyond an injected one):

- bounded at `INSTALL_REQUEST_LIMIT` (20) entries, with the settled entries
  beyond `INSTALL_SETTLED_RETENTION` (10) newest evicted oldest-first;
- a **live** entry is never evicted, even when that leaves the table above its
  cap: the page must be able to keep polling something that is still changing the
  profile;
- an evicted entry answers `status: "unknown"`, which is distinguishable from an
  id that was never issued (`known: false` in both cases, `status: "unknown"` in
  both — the two are the same sentence on purpose: "this page cannot look that
  up any more");
- one retained diagnostic per request, clamped by `INSTALL_MESSAGE_MAX` (240
  chars, one line): pnpm output is a log, not a payload.

### 18.6 Failure classification

`classifyInstallFailure` names every failure, and each name has a sentence and a
manual route. It reads **both** places the official manager reports a reason, in
this order:

1. the probe's own answer, when it is the thing being classified
   (`404`/`410` ⇒ `asset-missing`, `401`/`403` ⇒ `asset-unverified`);
2. **`changeResult.error.code`** — the official `ManagementError.code`. This is
   the most specific fact available (the manager named the case itself), so it
   decides before any text matching, which also keeps a `stale-approval` whose
   diagnostic mentions `prepare` from being read as `build-blocked`;
3. **`changeResult.packageResult.kind`** — pnpm's `PluginInstallFailureKind`;
4. the diagnostic text (an `ERR_PNPM_*` code, an errno);
5. only then `unknown`.

`operation-error` is a **wrapper**, not a reason: the manager puts a
non-`ManagementFailure` (in practice pnpm's output) there, so it is deliberately
never returned as a code — steps 3–4 decide. Every other code is returned
verbatim, and every one has its own sentence:

| Code | When |
| --- | --- |
| `asset-missing` | A `404`/`410` (from the probe or from pnpm's `ERR_PNPM_FETCH_404`/`E404`), or an npm document that names no `dist.tarball` (Revision 27). **The expected outcome for a release with no asset** — e.g. a release published before this feature. |
| `build-blocked` | pnpm's build-script gate: `ERR_PNPM_IGNORED_BUILDS`, "Ignored build scripts". |
| `network` | `ENOTFOUND`/`ECONNRESET`/`ETIMEDOUT`/`ECONNREFUSED`/`EAI_AGAIN`/`ERR_PNPM_META_FETCH_FAIL`/… or a probe that could not answer. |
| `pnpm-missing` | The manager reported `pnpm-missing` (`ENOENT` running pnpm). |
| `asset-unverified` | A `401`/`403` from the probe. |
| `ambiguous-install` | `pnpm add` changed no dependency, so the manager found no new dependency to report: the thing being installed is already what the profile holds. Answered as a **success** before the manager is ever called (§18.2); this code remains for the case where a *different* spec still produces no change. |
| `stale-approval` | pnpm asked for a build-script approval that is no longer valid. |
| `incompatible-version` | The new version's peer range rejects this DSH version. |
| `not-bundle` | The package declares no `dsh.bundle`. |
| `not-removable`, `stop-profile`, `bundle-in-use` | The bundle cannot be removed / the profile must be stopped / the bundle is in use. |
| `management-required` | The plugin is supplied by the DSH installation itself. |
| `unaddressable`, `unknown-plugin` | The manager could not address or find this profile's entry. |
| `invalid-spec` | The manager refused the install spec (this button cannot produce one). |
| `operation-error` | Only when pnpm's `kind` and log said nothing either. |
| `timeout`, `not-found`, `no-matching-version`, `integrity`, `permission`, `disk-full`, `unknown` | The remaining categories, each keeping its own name and sentence. |

**About rollbacks.** A sentence may say the profile's files were restored **only**
for a failure where the official manager really did run its restore
(`timeout`, and the pnpm-run failures). The management-code sentences — including
`ambiguous-install`, which changed nothing at all — do **not** claim a rollback:
"nothing changed" and "everything was put back" are different facts.

**`unknown` says what it is.** Its sentence is "the install failed and the host
reported no reason for it; update by hand" — it is reachable only when **neither**
source named a reason, and it never claims a cause or a rollback.

Nothing retries automatically. A failure is a state with a manual link, and a
**retry button only when the classified failure is `retryable`** (the host says
so per code); the only automatic action anywhere in this feature is the page's own
poll of a running install, which is bounded by
`UPDATE_APPLY_POLL_BUDGET_MS` (16 min, the host's own worst case plus margin).

### 18.7 Client surface (g-032)

| Marker | Where | Meaning |
| --- | --- | --- |
| `data-region="update-notice"` `data-update-available="true"` | the banner (g-030) | A confirmed newer release is known. |
| `data-update-latest` | the banner | The version the button would install. |
| `data-update-apply` | the banner | `idle` before anything is started, otherwise the **`status`** the page branches on: `running`/`done`/`failed`/`cancelled`/`unknown`. (A payload that carried no `status` falls back to its `phase`; the host always sends one, so the two enumerations agree in practice — the guard test asserts it.) |
| `data-update-apply-status` | the status row | The same **`status`**: `running`/`done`/`failed`/`cancelled`/`unknown`. The row itself only exists once there is an install, so `idle` — which only the banner can be — never appears here. |
| `data-update-apply-phase` | the status row | The host's finer `phase`: `installing`/`cancelling`/`done`/`failed`/`cancelled`/`unknown` — never the branch value. |
| `data-action="update-apply"` | the banner **and** 「高级」 | Opens the second confirmation. Absent once the announced version **is** the installed one; disabled while an install runs. |
| `data-action="update-apply-cancel"` | the status row | Cancels a running install. |
| `data-action="update-apply-retry"` | the status row | Re-opens the confirmation after a failure. |
| `data-region="update-apply-status"` | the banner and 「高级」 | The install's own line(s). |
| `data-update-apply-manual` | the status row | A link to the release page, for a failure with a manual route. |
| `data-confirm-kind="update-apply"` | the confirm modal | The second confirmation, which states the version, that the restart is the user's to do, and **how** to do it for this launch shape (g-036, §18.8). |
| `data-launch-kind` | the root container | `cli`/`desktop`/`unknown` (g-036, §18.8): the shape every restart sentence on the page was selected for. On the root so a real-machine check reads one attribute instead of matching sentences. |

`status` and `phase` are two names for two different facts and are never
interchanged: the page **branches on `status`**, `phase` is reported only through
`data-update-apply-phase`. `status` is also what `data-update-apply` carries, so
the banner's marker and the status row can never disagree about what is
happening. The three enumerations above are the **complete** set a rendered page
can carry, and `test/client.test.mjs` asserts exactly that (including that `idle`
appears only on the banner): a marker value the contract does not list cannot be
produced without turning that test red.

- The install state is rendered in **both** the banner and 「高级」: neither
  dismissing the banner nor turning the update-check switch off may take away the
  only place a running install can be cancelled or a failed one retried. The
  switch only gates the button that **starts** an install, so an install that was
  started while the switch was on stays controllable after it is turned off;
- 「立即更新」 is hidden once the announced version **is** the installed one (that
  is what `restart-required` means) and returns when a later release is
  announced: a button that reinstalls what is already installed is the「我是不是
  点了两次」confusion this banner must not create;
- while an install is live the banner shows the install, **not**「有新版本」: two
  competing statements about one version is what makes a user press the button
  twice;
- the page remembers the `requestId` in `sessionStorage` (per tab, 30 min) and
  falls back to the bare `GET` (§18.3) if that is gone. The mirror is an
  optimisation: the install state itself always comes from the Host.

### 18.8 The restart copy is partitioned by launch shape (g-036)

The install ends at a restart, and until g-036 the page said so with one
hardcoded sentence —「请手动重启 dsh web 生效」— which only a user who started the
Host from a terminal can carry out. The official desktop application
(`/Applications/DeepSeek Harness.app`, Electron) never shows that terminal: those
users quit and reopen the app, and the old sentence named an action they do not
have.

**Where the shape comes from.** The Host judges it from the official
`profileContext` service's `name` (`core/launch-kind.js`: a pure function, no IO,
no DSH import, exhaustively enumerated by `test/launch-kind.test.mjs`):

| `profileContext.name` | `launchKind` |
| --- | --- |
| `"desktop"` | `"desktop"` |
| any other non-blank string (`"web"`, `"tui"`, …) | `"cli"` |
| missing, non-string, blank, an unreadable service, or a lookup that throws | `"unknown"` |

- the lookup is the **optional** `ctx.get('profileContext')`, never an entry in
  this plugin's `inject`: a profile without the service still serves every route,
  and the fact degrades to `"unknown"` instead of failing the mount;
- the official web-app patches read the same field
  (`ctx.get('profileContext')?.name !== 'desktop'`), and `dsh`'s CLI refuses the
  `desktop` profile outright — so a command-line Host cannot claim to be the
  desktop one, and the judgement has no false positive in the direction that
  matters;
- the environment markers the desktop app also happens to set
  (`ELECTRON_RUN_AS_NODE`, `DSH_CLIENT_VERSION`) are deliberately **not** used:
  the first is true of any Electron Node Host, and the second is a variable the
  user can set. `"unknown"` stays honest instead of being guessed;
- `"unknown"` is **never** folded into `"cli"`. A desktop user shown the
  command-line copy is the defect this section removes.

**Where it is reported.** The ping (§14.2) and all three `update-apply` answers
(§18.2–§18.4) carry `launchKind`, always one of the three strings. It is read while
a response is assembled, so no request input can influence it, and it is additive:
a pre-g-036 Host simply omits the field.

**What the page does with it.** Four copy families — `updateApplyRestartNote`,
`updateApplyDone`, `updateApplyAlready`, `updateApplyUnknown` — exist in three
spellings in both dictionaries: the bare key (the shape-neutral fallback), `…Cli`
and `…Desktop`. The page selects by `launchKind`, and a missing or unrecognized
value selects the bare key:

| `launchKind` | Copy | Marker |
| --- | --- | --- |
| `"cli"` | names re-running `dsh web` | `data-launch-kind="cli"` |
| `"desktop"` | says to quit and reopen DeepSeek Harness, and **must not contain `dsh web`** | `data-launch-kind="desktop"` |
| `"unknown"` (or the field absent) | names no launch form, so both readers can act | `data-launch-kind="unknown"` |

The desktop copy deliberately promises no in-app restart button: the shipped
application has none (and on macOS closing the window does not quit it), so the
instruction is to quit the app completely and reopen it.

**Backward compatibility.** An old Host answers without `launchKind`, which the
page reads as `"unknown"` and renders with the shape-neutral copy: the same render
points, the same non-empty sentences, no new error and no blank. What changes for
such a Host is only that the fallback no longer asserts a command line —
deliberate, because a desktop user behind an old Host is exactly the reader it
must not mislead.

## 19. `POST /prompt-setting/rollback` (Revision 21; narrowed to the reserved section in Revision 22, g-039)

Move the **reserved section** back to a version the layer's own log already
describes, and log that move as a new version.

### 19.1 Why one section, and not the layer

Since Revision 7 the write face *is* the reserved section (§4.1, §15.7):
`PUT /prompt-setting/overrides` and the single-name `DELETE` refuse any other
name, and that write lock is pinned by SHA-256 in `test/route.test.mjs` and
`test/stage2.test.mjs`. (`POST /prompt-setting/import` was part of that list
until Revision 53 (g-074) removed its name lock so a full backup is restorable —
§15.7; the lock on the two write routes, and everything below, is unchanged.) A
whole-layer rollback would be a **fourth write path** around that policy: it
would put a non-reserved override back into the assembly — one the user has no
page control to create or remove — and change the next turn's prompt through a
route the policy says does not exist.

Revision 21 shipped that shape. Revision 22 replaced it with this one, and the
restriction is therefore not a presentation choice but the write face applied to
a new route. What a rollback may touch is the reserved section, full stop.

### 19.2 Request

`{ "layer": "user" | "workspace", "seq": positive integer, "session"?: string,
"workspace"?: string }`. `seq` is a record's stable history id (`GET /history`'s
`id` / `seq`). Scope is read exactly as §8 and §9 read it: `session` filters,
`workspace` only **locates** the file, and `session` wins when both are given —
the same `readScopeOf` rule, so the file that is written is the file that was
listed. Either value may also be supplied in the query string; the body wins.
Because a rollback writes, the layer must be **resolvable** (`workspace` needs a
session id, §4.2).

### 19.3 What is written

The layer's **current** override list with exactly one entry adjusted:

- the target version's `snapshot` **holds** the reserved section ⇒ that entry is
  set to the text that version held;
- the target version's `snapshot` **does not hold** it ⇒ the entry is **removed**
  from the layer (back to "not configured");
- **every other entry is carried through untouched, in place** — including a
  non-reserved entry a hand-edited or pre-Revision-7 file still carries. A
  rollback never adds, removes, reorders or edits one, whether or not the target
  version named it. `test/stage2.test.mjs` cuts those entries out of the
  formatted config file by name and compares their bytes before and after the
  write.

### 19.4 Where the text comes from

A `snapshot` entry is `{name, action, hash, bytes}` and carries **no text**
(§8), so it says which section a version held — that is the *only* thing it is
used for here. The text comes from the record chain: every record carries the
text of the one section it touched (`before` / `after`), so the records that
mention the reserved section are walked **backwards** from the newest one and
each write is undone, which lands that one entry exactly where the target record
left it. A whole-layer `reset-layer` record is undone from its `entries`
(which is where the reserved section's text is when a clear removed it); a
`legacy-clear` record cannot have moved the reserved section at all and is
skipped; records for any other section are skipped, because they cannot have
moved this one.

If the target version claims the section held text the chain cannot supply, the
request is **refused** (`history-rollback-unavailable`) rather than written
approximately. A target whose section was hidden needs no text at all.

Two limits are worth stating:

- a record whose `snapshot` is **absent or empty** is refused
  (`history-snapshot-missing`). Old records predate the field, and a whole-layer
  clear legitimately snapshots `[]`; neither says what structure the version had,
  and "back to an empty layer" is what `DELETE …?reset=true` (§12.1) already
  does, with a record that says so;
- `append`'s `order` (a target index, §5.1) is not part of a snapshot and is not
  part of any record: it survives only for a section still in the current config,
  and is otherwise dropped. Rebuilding a position out of nothing would be a guess
  about a value no version ever recorded.

### 19.5 Order is the contract

Resolve the layer → read the layer's current config (`writableConfig`; an
unusable file is `409 layer-not-writable`) → read its log → rebuild that one
entry → validate the rebuilt config → **only then** write, and finally append the
record. Every refusal happens before the first write, so a rejected rollback
leaves the layer's file byte-identical. `test/stage2.test.mjs` checks that with a
SHA-256 of the file around every failure, not merely with a status code.

### 19.6 Response

```json
{
  "ok": true,
  "rolledBack": true,
  "layer": "user",
  "session": null,
  "seq": 7,
  "section": "prompt-setting:custom-prompt",
  "restored": true,
  "skipped": 2,
  "count": 3,
  "overrides": [{ "name": "…", "action": "replace", "text": "…" }],
  "effectiveFrom": "next-turn",
  "history": { "ok": true, "id": "12", "seq": 12, "dropped": 0, "rewritten": false }
}
```

- `section` is the one section the write adjusted;
- `restored` says whether the target version held it at all (`false` = the
  entry was removed);
- `skipped` counts the **other** sections the target version overrode, which are
  deliberately not restored — this is the number a client puts in front of the
  user before the write (see §13.3), and it is the response's own statement of
  the policy rather than something a client has to re-derive;
- `count` and `overrides` are the layer **after** the write, so a caller can
  render the new state without a second read;
- `history` is the §8.4 shape: a history failure is reported and never undoes or
  blocks the config write that already happened;
- `effectiveFrom: "next-turn"` is the same promise every write makes (§5.4): the
  next assembly sees the new value, because the config cache is updated with the
  file.

### 19.7 What is recorded

A `rollback` record (§12.3) that is an ordinary **section record**: `name` = the
reserved section, `before` / `after` = its text on either side of the write,
`entries: null`, `snapshot` = the layer it produced, `note` = `"rollback to
#<seq>"`, `origin: "ui"`. Nothing about it is layer-wide, so the replay above
undoes it through exactly the same branch as any other section write — which is
what keeps a rollback reversible: it can be diffed, previewed and rolled back
again.

### 19.8 Errors

All are `OverrideError` shapes (`{ok: false, code, message}`, §4.4):

| Code | Status | When |
| --- | --- | --- |
| `unknown-layer` | 400 | `layer` is neither `user` nor `workspace`. |
| `invalid-seq` | 400 | `seq` is missing, not an integer, or `< 1`. |
| `workspace-unresolved` | 400 | `layer: "workspace"` with no session id that resolves a root. |
| `history-not-found` | 404 | No record with that `seq` exists in the layer's log. |
| `layer-not-writable` | 409 | The layer's own file exists but is not a valid config. |
| `history-snapshot-missing` | 409 | The record carries no (or an empty) whole-layer snapshot. |
| `invalid-history-snapshot` | 409 | The snapshot is not an array of unique `{name, action}`, with `action` one of §4.1's. |
| `history-replay-unavailable` | 409 | A record the replay needs cannot be undone (a `reset-layer` record with no `entries`). |
| `history-rollback-unavailable` | 409 | The target version requires text of the reserved section that the chain cannot supply. |

### 19.9 Why this is safe by construction

Every check runs on data read *before* the write, and the only write is a single
`writeConfig` of a config `validateConfig` has already accepted. There is no path
that writes a partially rebuilt layer, no path that invents text, and no path
that adds, removes or edits a non-reserved entry — a version is either exactly
what the log records for the one section this route owns, or the request is
refused.

**Revision 22 is a narrowing, not a new feature.** A Host running Revision 21's
implementation is the one this replaces; the response gains `section`,
`restored` and `skipped`, and the `rollback` record changes shape from
layer-wide to section-level. A log written by Revision 21 (a `rollback` record
with `name: null`) no longer validates and is counted as a corrupt line by §8's
tolerant reader, which is the documented behaviour for a record this contract
does not describe.

---

## 20. The preset library (g-060, Revision 37; g-069/Revision 50: a deletion cancels its applications; g-082/Revision 56: tags)

A **preset** is a named `{action, text}` pair for the reserved section
`prompt-setting:custom-prompt` (§13.1). The library is a per-installation
document; **applying** a preset writes one **workspace** layer (never the user
layer), and「取消应用」puts that layer back to what it held before.

### 20.1 The stored document

`<DSH_HOME>/prompt-setting/presets.json` — one file per installation, written
atomically (§5.5's rule: temp file next to the target, then `rename`), read on
every preset route and never on the assembly path:

```json
{
  "version": 2,
  "tags": [
    { "id": "6d1f0a2c-…", "name": "短答", "createdAt": "2024-01-01T00:00:00.000Z", "updatedAt": "2024-01-01T00:00:00.000Z" }
  ],
  "presets": [
    {
      "id": "0f9c1c62-...",
      "name": "短答",
      "action": "replace",
      "text": "Be brief.",
      "tagIds": ["6d1f0a2c-…"],
      "createdAt": "2024-01-01T00:00:00.000Z",
      "updatedAt": "2024-01-01T00:00:00.000Z"
    }
  ],
  "applied": [
    {
      "workspaceRoot": "/abs/path/to/workspace",
      "base": { "action": "replace", "text": "MINE" },
      "stack": [
        { "presetId": "0f9c1c62-...", "appliedAt": "2024-01-02T00:00:00.000Z", "action": "append", "text": "ONE" },
        { "presetId": "7c2a1b04-...", "appliedAt": "2024-01-03T00:00:00.000Z", "action": "replace", "text": "TWO" }
      ]
    }
  ]
}
```

- `version` is `2` since Revision 56 (g-082). A version **1** file is read
  losslessly as `tags: []` with every preset's `tagIds: []`, and is only ever
  written back as version 2; a file stating any other version is refused (`400
  unsupported-presets-version` on the write face, reported by §20.2's `error` on
  the read face). A missing `tags` / `presets` / `applied` is an empty list.
- **`tags` is the library's own tag set (g-082)**: `{id, name, createdAt,
  updatedAt}` objects. `id` is minted by the **Host** and matches the preset id
  shape below. `name` is 1–40 characters, trimmed before it is stored, with no
  control characters, and unique in the library (compared by trimmed value;
  editing a tag excludes itself). The library holds at most **50** tags. A
  hand-edited entry this revision cannot use is dropped on read; an imported one
  is refused (§20.1's tolerance bullet, §11.7).
- **`tagIds` is a preset's tag set (g-082)**: zero to **20** ids, in the user's
  order, without repeats, and every id must be one of `tags`. No dangling
  `tagId` is ever written: `PUT /presets` refuses an unknown id, `DELETE
  /presets/tags` cascades, and a read drops what a hand edit left dangling.
  Order is meaningful (the page renders it as stored), so it is preserved rather
  than sorted.
- `id` is minted by the **Host** (one UUID per new preset) and matches
  `[A-Za-z0-9][A-Za-z0-9._-]{0,63}`. The client sends an id only to address an
  existing preset; a malformed id is `400 invalid-id` and never reaches the file.
- `name` is 1–120 characters with no control characters. `action` is `replace`
  or `append` — the reserved name's two writable actions (§4.1) and nothing else.
  `text` is a string of at most 200 KiB (`MAX_TEXT_BYTES`), and `""` is a legal
  value (Revision 35's blank rule applies when it is assembled).
- **One record per `workspaceRoot`, and it is a base plus a stack (Revision 41).**
  - `base` is the reserved entry as it stood **before the first application** on
    that workspace (`null` = the layer held none then). It is taken once and is
    never rewritten by a later application.
  - `stack` holds every preset applied since, **oldest first**. The layer's text
    is the recomposition of `base` plus the links, joined by
    `RESERVED_STACK_SEPARATOR`; a part that is empty (or whitespace-only)
    contributes nothing and no separator (Revision 35's rule, applied per link).
  - each link also carries the `{action, text}` it wrote **at the time**. That
    snapshot is what lets the text be recomposed — and one link cancelled — after
    its preset has been deleted from the library.
  - a link whose `presetId` is no longer in `presets` is an **orphan**: reported,
    kept, and still cancellable (§20.2). Since Revision 50 an **ordinary**
    deletion produces none — it cancels every application first (§20.4) — so an
    orphan is the signature of a **hand-edited file or a document written by
    Revisions 37–49**, where a link outlived its preset. That shape stays
    readable, reportable and cancellable; it is simply no longer something this
    plugin creates.
  - an **empty stack is not a record**: cancelling the last link removes the
    record and leaves the layer at `base`.
- **Migration.** A document written by Revisions 37–40 (one
  `{workspaceRoot, presetId, before, appliedAt}` record) is read as a one-link
  stack: `before` becomes `base`, the preset becomes the only link, and the text
  snapshot that shape never carried is taken from the library entry of the same
  id when the document still has one. Nothing is dropped for being old, and no
  write route rewrites the file merely to change its shape.
- **Tolerance.** An individual entry this revision cannot use is dropped when the
  file is read (one bad line must not hide every other preset); a file that is
  not a JSON object at all, or that states another version, is **not** rewritten
  by any write route — those answer `409 presets-not-writable` (§20.7) and leave
  it byte-identical.
- **Read face vs import face (g-082).** The two answers to「what is a usable
  tag?」are deliberately different. On **read**, an unusable tag entry, a
  repeated tag id or name, and a `tagId` that names no held tag are dropped or
  filtered out, so a hand-edited file keeps every other preset reachable. On
  **import**, the same document is **refused** (`400 invalid-tag`,
  `invalid-tag-id`, `invalid-tag-name`, `tag-name-too-long`,
  `duplicate-tag-id`, `duplicate-tag-name`, `unknown-tag`,
  `too-many-preset-tags`), because an import replaces the whole file and must
  never quietly delete what it could not understand. An old document with no
  `tags` field is accepted by both faces and means「no tags」.

### 20.2 `GET /prompt-setting/presets`

Query: `session` (optional). It is **resolution only**, exactly like
`?workspace=` in §8: a session id that lets the answer name the workspace the
caller is looking at. It never filters the library (the library is global).
**Revision 55 (g-073): the page's「我的预设」never sends it.** The route keeps
accepting the parameter (the answer's `workspaceRoot` is its only reader, and it
is the host's own resolution, not a filter), but the client stopped supplying it
— the page-level scope serves「我的 Prompt」alone (§13.10) and the library is not
one of that scope's reads. Its `apply` / `unapply` actions are untouched: they
name a workspace from their own dialog rows (§20.5, §20.6).

```json
{
  "ok": true,
  "path": "/home/user/.dsh/prompt-setting/presets.json",
  "version": 2,
  "tags": [{ "id": "…", "name": "…", "createdAt": "…", "updatedAt": "…" }],
  "presets": [{ "id": "…", "name": "…", "action": "replace", "text": "…", "tagIds": ["…"], "createdAt": "…", "updatedAt": "…" }],
  "applied": [
    {
      "workspaceRoot": "/abs/path",
      "base": { "action": "replace", "text": "MINE" },
      "stack": [
        { "presetId": "…", "presetName": "…", "orphan": false, "appliedAt": "…" },
        { "presetId": "…", "presetName": null, "orphan": true, "appliedAt": "…" }
      ]
    }
  ],
  "workspaceRoot": "/abs/path",
  "error": null
}
```

- `version` is the shape actually answered: always `2` (§20.1).
- `tags` is the library's tag set (g-082) and every preset's `tagIds` is its
  stored, filtered set — always present as an array, so a page never has to ask
  which document version it is reading. `tagIds` may name only ids in `tags`.

- Always `200`, failures included: an unreadable or unusable library answers an
  empty `presets`/`applied` beside `error: {code, message}` — the page then says
  so, and the write routes refuse. A read never rewrites the file.
- `workspaceRoot` is the root the `session` resolved to, or `null` when no
  session was supplied or it does not resolve. It is not an error.
- **`applied[]` is one entry per workspace** (Revision 41): its `base` (as stored)
  plus its `stack`, in application order, so a page can list **every** preset a
  workspace holds — which is what its「取消」buttons act on (§20.9). A link carries
  its `presetName` when the library still has it and `orphan: true` when it does
  not; the link's own text snapshot is not public, because a page never renders it.
- The response carries no layer text and never reads a workspace layer.

### 20.3 `PUT /prompt-setting/presets`

Body: `{name, action, text}` to insert, or `{id, name, action, text}` to edit;
both accept an optional `tagIds` (g-082).

- Without `id`, the Host mints one and the answer is `created: true`. With an
  `id`, that preset must exist: `404 preset-not-found` otherwise —「编辑」 never
  becomes「新建」, so a stale page reports its missing target instead of
  duplicating it.
- `tagIds` is the preset's **whole** tag set: an array (order preserved), with
  repeats collapsed, every id required to exist in `tags` (`400 unknown-tag`),
  and at most 20 ids (`400 too-many-preset-tags`). An omitted field is an empty
  set — this body states the whole entry, so a save that leaves tags out clears
  them. A `tagIds` that is not an array is `400 invalid-tag-ids`.
- Order is the contract, as on every other write route (§4.1): the body is read,
  the current library is read (`409` when it is unusable), the body is validated
  **against that library's tags** (every field-level mistake is a `400` and
  writes nothing), and only then is the whole document written atomically.
- Response `200`:

```json
{ "ok": true, "created": true, "preset": { "id": "…", "name": "…", "action": "replace", "text": "…", "tagIds": [], "createdAt": "…", "updatedAt": "…" },
  "tags": [ … ], "presets": [ … ], "applied": [ … ] }
```

- An edit keeps `createdAt` and moves `updatedAt`, and it keeps the tag set it
  states (or clears it when the body states none). Unknown body fields are
  ignored (a future client's extra key is not a `400`); unknown **preset** fields
  are dropped, never persisted.

### 20.3.1 `PUT /prompt-setting/presets/tags` (g-082)

Body: `{name}` to insert, `{id, name}` to edit.

- Without `id`, the Host mints the tag id and the answer is `created: true`. With
  an `id`, that tag must exist: `404 tag-not-found` otherwise. A malformed id is
  `400 invalid-tag-id`.
- `name` is trimmed, then must be 1–40 characters with no control characters
  (`400 invalid-tag-name` / `tag-name-too-long`), and must not equal another
  tag's trimmed name (`400 duplicate-tag-name`; editing a tag excludes itself).
  Creating past the library's 50-tag ceiling is `400 tag-limit-reached`; editing
  never grows the set.
- Same order as §20.3: read the body, read the library (`409
  presets-not-writable`), validate against that library's tags, then write the
  whole document atomically. Every refusal leaves the file byte-identical.
- Response `200` carries the written tag plus the whole public surface, so the
  page can refresh from the answer alone:

```json
{ "ok": true, "created": true, "tag": { "id": "…", "name": "…", "createdAt": "…", "updatedAt": "…" },
  "tags": [ … ], "presets": [ … ], "applied": [ … ] }
```

- An edit keeps the tag's `createdAt` and moves `updatedAt`.

### 20.3.2 `DELETE /prompt-setting/presets/tags?id=` (g-082)

- `id` is required (`400 missing-id`) and must be well-formed (`400
  invalid-tag-id`); an id that names nothing is `404 tag-not-found`. Every refusal
  leaves the file byte-identical.
- **The deletion cascades in one atomic write**: the tag leaves `tags`, and the
  same id is stripped from **every** preset's `tagIds` in the same document, its
  other tags keeping their order. After the request the library holds no
  `tagIds` entry for the deleted id — that is the §20.1 invariant, decided by the
  same write rather than by a follow-up cleanup.
- Tags are catalogue metadata: this route touches **no workspace layer**, writes
  no history record, and never changes the text an application left there.
- Response `200`:

```json
{ "ok": true, "removed": true, "id": "…", "tag": { … }, "affectedPresets": 2,
  "tags": [ … ], "presets": [ … ], "applied": [ … ] }
```

- `affectedPresets` is the number of presets that carried the tag (the read
  payload lets the page show the same count **before** asking; the answer states
  what really happened).

### 20.4 `DELETE /prompt-setting/presets?id=` (Revision 50: the deletion cancels; g-074 R1: an unregistered applied root refuses it)

- `id` is required (`400 missing-id`) and must be well-formed (`400 invalid-id`);
  an id that names nothing is `404 preset-not-found`. Every refusal leaves the
  file byte-identical.
- **A deletion cancels every application of that preset.** Each workspace whose
  `applied` record holds it is taken off its stack first, with §20.6's own
  semantics — the remaining links are recomposed over `base`, an empty stack
  restores `base` itself (`null` ⇒ the reserved entry is removed), and the
  layer's `interpolateCustom` switch and its other entries are untouched — and
  each restore is written **and registered like `unapply`** (a history record,
  and a prompt-write note for that workspace). Only then is the entry dropped
  from the library, so an ordinary deletion leaves **no orphan** (§20.1).
- **Order, and what a refusal means.** Every affected layer is read and planned
  **before** the first write. A workspace whose layer is unusable (`409`
  `layer-not-writable`) refuses the whole request as `preset-unapply-failed`
  (§20.7): the preset stays in the library and **no** workspace is rewritten. A
  failure inside the commit loop (an I/O error after some layers were already
  restored) also leaves the preset in the library; the refusal names the
  workspaces that were restored and the ones that were not, so「the preset is
  gone and the layer is not」cannot happen. The residual risk is the other
  direction, stated rather than hidden: that second failure can leave some
  workspaces restored with the preset still in the library — the recoverable
  side of the trade (delete again, or cancel the remaining applications by hand).
- **Nothing applied it: nothing else happens.** With no `applied` record naming
  the preset, the deletion is the catalogue write it always was — no workspace
  layer is opened, and every layer file stays byte-identical.
- **An `applied` root this profile does not register refuses the deletion (g-074
  R1).** The roots this route writes come from the stored library, not from a
  document the request validated, so each one is put through
  `assertKnownWorkspaceRoot` before phase 1 reads a single layer: an unregistered
  root is `400 unknown-workspace-root`, the library and every layer stay
  byte-identical, and the preset is **not** deleted. Before R1 the route called
  `workspaceConfigPath(applied.workspaceRoot)` directly, which made an imported
  library a write primitive for any directory on the disk (the review's PoC).
  The refusal names the workspace to open, and it is decided here — **before**
  the `missing: true` skip below, which describes a workspace this profile *does*
  own whose file is gone. *(**Revision 54**: unchanged. The import face now
  **skips** a legal root this profile does not register instead of refusing the
  document (§11.7) — this route still refuses, because it is the writer that turns
  a stored record into a path, and an import must never hand it one this machine
  cannot restore.)*
- **A layer that is gone is skipped, never recreated (g-069 review A).** When an
  `applied` record names a workspace root whose layer file does not exist
  (`ENOENT`), there is **no text to restore**: that workspace is not written, not
  cached, and gets neither a history record nor a prompt-write note — the request
  must not `mkdirSync` back the `.dsh-prompt-setting` tree of a workspace the user
  deleted. `ENOENT` is therefore **not an error code**: the links of that record
  are still cancelled with the preset (so the deletion leaves no orphan behind),
  and the answer reports that workspace as `missing: true` with `restored: false`.
  A layer file that **exists but cannot be read or parsed** is the opposite case:
  it refuses the whole deletion (§20.7 `preset-unapply-failed`) with the library
  and every layer file byte-identical.
- Response `200`:

```json
{ "ok": true, "removed": true, "id": "…", "preset": { … },
  "restoredWorkspaces": 1, "links": 3,
  "workspaces": [
    { "workspaceRoot": "…", "links": 1, "restored": true, "missing": false },
    { "workspaceRoot": "…", "links": 2, "restored": false, "missing": true }
  ],
  "presets": [ … ], "applied": [ … ] }
```

- `restoredWorkspaces` counts only the workspaces whose layer was **really
  written** (a `missing` one is not among them), `links` counts every stack link
  cancelled across all of them, and `workspaces[]` names each affected workspace
  with its own link count, whether the layer went all the way back to `base`
  (`restored`, the same boolean §20.6 reports), and whether its layer file was
  absent (`missing`, §20.4's `ENOENT` rule). `presets`/`applied` are §20.2's
  shapes, so the page can refresh from the answer alone.
- A refused deletion's message names the workspace whose restore **really failed**
  (`restoring workspace "<root>" failed`) and lists `restored:`, `not restored:`,
  plus `no layer to restore:` when some were skipped. A workspace the loop had not
  reached yet is never reported as failed.
- `?session=` is **resolution only**, as on the read face (§20.2): when the
  caller names one, the workspace it resolves to is the one whose history record
  carries that session; every other restored workspace is logged without one.

### 20.5 `POST /prompt-setting/presets/apply`

Body: `{presetId, session}` (`session` may also come from `?session=`).

- The session resolves the workspace root through `workspaceRegistry` exactly as
  §4.2 requires; a request without one, or with one that resolves nothing, is
  `400 workspace-unresolved` and writes nothing.
- The write is `PUT /overrides`' own path with the same guarantees: the layer's
  current config is read first (`409 layer-not-writable` when it is unusable), the
  reserved entry is rebuilt, the rebuilt config is validated, and only then is it
  written atomically and cached. The layer's other entries and its
  `interpolateCustom` switch are carried across.
- **The stack (Revision 41).** Applying pushes one link onto that workspace's
  stack and recomposes the reserved entry from `base` plus the links:
  - `base` is snapshotted **once**, by the first application on that root, from
    the config this request just read; a later application keeps it (Revisions
    40/R6).
  - the composed text is `base.text` and every link's text, in application order,
    joined by `RESERVED_STACK_SEPARATOR`, with empty parts contributing nothing;
  - the entry's `action` is the **newest link's** action: that is the intent most
    recently stated about how this text relates to the other layer (§13.1).
- **Recomposition is authoritative.** The text is rebuilt from the stack rather
  than appended to whatever the layer currently holds, so an edit made to that
  entry by hand between two applications is overwritten. That is the price of
  being able to cancel one preset out of several, and it is what this route
  promises.
- **Idempotent.** A preset already on the stack is not pushed twice: the route
  writes **no layer**, no history record and **not even the library file**, and
  answers `alreadyApplied: true` (Revisions 39/R5).
- A history record is appended exactly as `PUT /overrides` does it (a section
  record: `name` = the reserved name, `before`/`after` = its text on either side,
  `origin: "ui"`, `action` from the ordinary `actionOf` rule) — only when the layer
  really changed. **No history shape changes** (§8) and no new action or origin is
  introduced.
- Response `200`:

```json
{ "ok": true, "applied": true, "alreadyApplied": false, "preset": { … },
  "record": { "workspaceRoot": "…", "base": { "action": "replace", "text": "MINE" },
              "stack": [{ "presetId": "…", "presetName": "…", "orphan": false, "appliedAt": "…" }] },
  "workspaceRoot": "…",
  "base": { "action": "replace", "text": "MINE" },
  "before": { "action": "replace", "text": "MINE" },
  "after": { "action": "append", "text": "MINE\n\nONE" },
  "stack": [ … ], "effectiveFrom": "next-turn", "history": { … }, "appliedRecords": [ … ] }
```

- `before` and `base` carry the same value: the snapshot §20.6 restores when the
  stack empties. `after` is what this request left in the layer.
- Applying a **different** preset is a real write: the stack grows, the base does
  not move, and the history record describes this write alone.
- **Order of the two writes, and its residual risk.** The workspace layer is
  written first and the library record second, because a record must describe a
  write that really happened; if the library write then fails, the answer is a
  `500` and the layer holds the preset text with no record of how to undo it. The
  opposite order would record an application that never happened, which is worse
  (the page would then offer to cancel a workspace it never touched).

### 20.6 `POST /prompt-setting/presets/unapply`

Body: `{session, presetId}` (`session` may also come from `?session=`).

- `presetId` is **required** (`400 missing-preset-id`) and must be well-formed
  (`400 invalid-id`). A workspace with no record, or one whose stack does not hold
  that preset, is `404 not-applied` — there is nothing to remove, and answering
  `200` would claim a write that did not happen.
- **One application at a time (Revision 41).** The named link is removed from the
  stack and the layer's text is **recomposed** from `base` plus what is left: every
  other application stays exactly as it was. The layer's other entries and its
  `interpolateCustom` switch are untouched.
- **When the stack empties**, the layer returns to `base`: a non-null base is
  written back with its own `action`/`text`, a `null` base removes the reserved
  entry, and the record itself is removed (there is nothing left to cancel).
- As on apply, the text is recomposed from `base` + the links rather than
  "un-appended" from the current bytes, so a hand edit made between two
  applications is overwritten here as well. That trade is the same one §20.5
  states.
- An ordinary section history record is appended, as in §20.5.
- Response `200`:

```json
{ "ok": true, "unapplied": true, "presetId": "…",
  "removed": { "presetId": "…", "appliedAt": "…" },
  "record": { "workspaceRoot": "…", "base": { … }, "stack": [ … ] },
  "workspaceRoot": "…", "restored": false,
  "base": { … }, "stack": [ … ], "before": { … }, "after": { … },
  "effectiveFrom": "next-turn", "history": { … }, "appliedRecords": [ … ] }
```

- `stack` is what remains on that workspace, and `presetId` names the link this
  request removed. `restored` is `true` exactly when the stack is now empty **and**
  `base` is not `null` — the layer is back to text it held, rather than back to
  "no entry at all".

### 20.7 Errors

All are `OverrideError` shapes (`{ok: false, code, message}`, §4.4):

| Code | Status | When |
| --- | --- | --- |
| `invalid-preset` | 400 | The body is not a JSON object. |
| `invalid-name` | 400 | `name` is missing, not a string, empty/whitespace-only, or carries a control character. |
| `name-too-long` | 400 | `name` exceeds 120 characters. |
| `unsupported-action` | 400 | `action` is absent or is neither `replace` nor `append`. |
| `missing-text` | 400 | A present `action` carries no string `text`. |
| `text-too-large` | 400 | `text` exceeds 200 KiB of UTF-8. |
| `invalid-id` | 400 | An `id` is present but does not match the documented shape. |
| `missing-id` | 400 | `DELETE` carries no `id`. |
| `preset-not-found` | 404 | `PUT` with an unknown `id`, `DELETE` of an unknown `id`, or `apply` of an unknown `presetId`. |
| `missing-preset-id` | 400 | `apply` or `unapply` carries no `presetId` (both name the preset they act on). |
| `workspace-unresolved` | 400 | `apply`/`unapply` with no session, or one that resolves no workspace. |
| `not-applied` | 404 | `unapply` for a workspace with no record, or for a preset that is not on that workspace's stack (Revision 41). |
| `presets-not-writable` | 409 | The library file exists but is not a valid document (§20.1). |
| `layer-not-writable` | 409 | The workspace layer's own file is not a valid config (§4.4, unchanged). |
| `unknown-workspace-root` | 400 | **g-074 R1.** A `DELETE` found an `applied` record naming a workspace this profile does not register. The deletion is refused whole, the preset survives and every file stays byte-identical (§20.4, §11.7). |
| `preset-unapply-failed` | 409 / 500 | A `DELETE` could not restore one of the workspaces the preset was applied to (§20.4). The status is the failing read's own when the refusal is decided before any write (`409` for a layer that exists but is unusable), `500` when a write failed mid-commit. The message names the workspace whose restore really failed and lists `restored:` / `not restored:` (plus `no layer to restore:` for skipped ones); **the preset is not deleted**, and no workspace is rewritten on the pre-write path. A **missing** layer file (`ENOENT`) is not this error — it is skipped, never recreated (§20.4). |
| `invalid-tag` | 400 | **g-082.** The tag body/entry is not a JSON object (or a stored tag entry carries an unknown key on import). |
| `invalid-tag-id` | 400 | A tag id is malformed, or a `tagIds` entry is not a tag id. |
| `invalid-tag-name` | 400 | A tag name is empty/whitespace-only or carries a control character. |
| `tag-name-too-long` | 400 | A tag name exceeds 40 characters. |
| `duplicate-tag-name` | 400 | Another tag already holds that (trimmed) name; editing a tag excludes itself. On an import, two tags share a name. |
| `duplicate-tag-id` | 400 | A document names the same tag id twice, or one preset's `tagIds` repeats an id. |
| `tag-limit-reached` | 400 | Creating a tag past the library's 50-tag ceiling. |
| `too-many-preset-tags` | 400 | One preset would carry more than 20 tags. |
| `unknown-tag` | 400 | A preset body or an import states a `tagId` the library does not hold. |
| `invalid-tag-ids` | 400 | `tagIds` is present but is not an array. |
| `tag-not-found` | 404 | A tag edit or deletion names an id that exists nowhere in `tags`. |
| `missing-id` | 400 | **g-082 extends it**: `DELETE /presets/tags` carries no `id` (the preset routes' `missing-id` is unchanged; `missing-preset-id` remains the `apply`/`unapply` one). |

Every one of them is decided **before** any file is written — `preset-unapply-failed`
included on the pre-write path, which is the only path it is expected to take — so
a rejected request leaves `presets.json` and the layer byte-identical. The one
failure that can land after some bytes moved is `preset-unapply-failed` raised
inside §20.4's commit loop; it still leaves the **preset** in the library (the
library is written last) and reports exactly which workspaces were restored.

### 20.8 What this revision does not do

- **No preset travels in an export.** *(Revision 37–52; **superseded by
  Revision 53 (g-074)** — see the note below this list.)* `GET /export`'s fields
  and `overrides.json`'s schema are unchanged (§10, §4); an export taken before
  this revision re-imports byte-for-byte, and the new library is not a backup
  format.
- **No cross-workspace application.** One request names one session and writes
  one layer.
- **No preset version history.** The library keeps the current value of each
  preset; the applied record is one level deep (§20.5). The existing history
  (§8) still records every layer write these routes make, in its existing shape.
- **No second write path and no new writable section.** Both layer actions write
  the reserved entry and nothing else; a non-reserved name is still `403`
  `write-locked` (§4.1) and no preset route can reach one.
- **Tags stay a flat catalogue (g-082).** No colors, no groups, no drag
  ordering, no nesting; no per-tag default text and no inheritance into a
  preset's text; the tag set is installation-global (one `presets.json`), never
  scoped to a workspace. Tags classify presets; they never reach a layer.

**Revision 53 (g-074) withdraws the first bullet of「20.8」, and only that one.**
The library now **is** part of a backup: `GET /export` carries it as the
top-level `presets` field, and an import replaces `presets.json` from it (§10,
§11.7). Nothing else about this chapter changed — the five preset routes, the
stored document's shape and `overrides.json`'s schema are exactly what
Revision 37–50 left them at, and a version 1 export (which carries no library)
still re-imports byte-for-byte. The reason for keeping the library in its own
file also survives the change: it is still not folded into a layer's
`overrides`, so the import reader validates it as a document of its own
(`validatePresetsDocument`) rather than as loose entries.

### 20.9 Client surface (g-060; the tab became dialog-based in Revision 38)

- **The tab.** `MAIN_TABS` gains `presets` **directly after** `mine`, making six
  first-level tabs in this order: 「我的 Prompt」 / **「我的预设」** / 「提示词总览」 /
  「版本历史」 / 「备份与恢复」 / 「高级」. Its panel is the on-demand chunk
  `client.presets.js` (the g-045/g-046 lazy boundary, `CHUNK_STAMPS` re-run), and
  the tab label key is `tabPresets` in both dictionaries.
- **The tab body is the catalogue** (`data-region="presets"`): a heading, a state
  line, and `data-region="presets-list"` — one row per preset carrying
  `data-preset-id` and `data-preset-selected`, with the mode tag, a text preview
  (`data-role="preset-preview"`) and exactly three actions:
  `data-action="preset-edit"`, `data-action="preset-delete"` and
  `data-action="preset-apply-to"` (each carrying `data-preset-id`). Two entrances
  sit beside the list heading: `data-action="preset-new"` (an empty draft) and
  `data-action="preset-save-as-current"` (a **new** draft seeded with the text the
  「我的 Prompt」 panel currently shows — it writes nothing by itself).
- **The editor is a dialog** (`data-region="preset-editor-dialog"` inside
  `data-region="preset-editor-overlay"`), `role="dialog"` + `aria-modal="true"`,
  laid out like the page's other overlay (`renderRegionDialog`, §13.5): a
  full-screen scrim, then the card. It carries `data-preset-dialog="edit"` and
  `data-preset-editing` (`new` or the preset's id), and holds
  `data-role="preset-name"`, `data-role="preset-text"` and the `replace` /
  `append` control (§13.1's two words). Its buttons are
  `data-action="preset-save"` (insert when the draft has no id, edit when it has
  one, §20.3) and `data-action="preset-dialog-close"`.
- **A refusal stays inside the editor dialog.** The last write's failure is
  rendered on the dialog's own line — `data-role="preset-dialog-error"` carrying
  `data-preset-dialog-error="<code>"` and the page's own localized copy for that
  code — the dialog is **not** closed by it, and the page-level notice is never
  used as a substitute (it would sit behind the scrim and read as "nothing
  happened"). The same rule applies to the apply dialog.
- **An unsaved draft is never discarded silently, and never applied (review
  R1, re-pointed by R3).** While the draft differs from what the library holds,
  the dialog carries `data-preset-dirty="true"`, renders a visible warning
  (`data-role="preset-dialog-dirty"`, `presetDialogDirtyHint`) and labels its
  close control 「放弃修改」 (`presetDialogDiscard`) instead of 「关闭」; the close
  control itself carries `data-preset-dirty` so both the label and the state are
  machine-readable. Discarding is therefore an explicit, *named* act. And because
  `POST /presets/apply` resolves the preset **by id out of the library**, the
  apply dialog never sends an editor draft at all: it applies the **stored**
  version and says so in words (`presetApplyToNote`).
- **The apply dialog** (`data-region="preset-apply-dialog"` inside
  `data-region="preset-apply-overlay"`, `role="dialog"` + `aria-modal="true"`) is
  opened from **one list row** and carries `data-preset-dialog="apply"` and
  `data-preset-dialog-preset="<id>"`; its title is `presetApplyToTitle` with that
  preset's name. It lists the sessions this page already knows
  (`data-preset-session`), because the Host has no workspace list route (§4.2)
  and applying needs a session.
- **Each row renders that workspace's whole stack (Revision 41).** The row carries
  `data-preset-applied="true|false"` and `data-preset-stack="<n>"`, and — when the
  stack is not empty — a `data-preset-stack-list="<session>"` group holding one
  entry per application, in order: `data-preset-link="<presetId>"` with
  `data-preset-name` and `data-preset-orphan`, and **its own**
  `data-action="preset-unapply"` carrying that link's `data-preset-id` and the
  row's `data-preset-session`. There is no all-or-nothing「取消应用」button any
  more: cancelling one application keeps the others composed (§20.6).
- The row's `data-action="preset-apply"` (carrying the dialog's `data-preset-id`
  and the row's `data-preset-session`) is **`disabled`** — and the row carries
  `data-preset-applied-here="true"` — exactly when that preset is already on that
  workspace's stack, so the reader sees the state instead of clicking a no-op
  (§20.5). A successful apply/unapply keeps the dialog open — the refreshed stack
  is what the reader is looking at — so leaving is one more explicit
  `data-action="preset-dialog-close"`.
- **Reads and writes.** The tab reads `GET /presets` (with `?session=`, §20.2) and
  writes through §20.3–§20.6 only. It never touches `PUT /overrides`, and it never
  sends a layer name: the layer is implied by the preset routes themselves.
- **The deletion confirmation states the restore (Revision 50).** The row's
  `data-action="preset-delete"` still only *asks* — the `DELETE` is sent by
  `data-action="confirm-yes"`, through the page's one confirmation surface
  (§13.5, `data-confirm-kind="preset-delete"`). When the preset is applied
  anywhere in `GET /presets`' `applied`, the question adds
  `data-role="confirm-preset-workspaces"` carrying
  `data-preset-workspace-count="<n>"` and renders the affected workspaces by
  count **and** label (the page's own workspace label when it has one, the root
  otherwise): the reader is agreeing to a restore, not to a catalogue edit. A
  preset nothing applied shows the plain sentence and **no** such node. The
  success notice reports `restoredWorkspaces` from the answer rather than
  claiming a workspace「still holds the text」. The list is what the `applied`
  records hold — the read face cannot say whether a layer file still exists, and
  the Host skips a workspace whose layer is gone (§20.4), so the notice (which
  comes from the answer) is the exact half.
- **State.** The tab carries `data-preset-state` (`idle` / `saving` / `saved` /
  `error`) in the shape the other tabs use (§13.1's `mine-state`). A host that
  answers `error` on the read (§20.2) is shown as a library problem, not
  as「没有预设」 — and an empty catalogue is stated separately
  (`data-region="presets-empty"`).
- **The tag surface (g-082).** Three additions, all inside the tab's existing
  cards and dialogs:
  - **The filter bar** is `data-region="preset-tags-bar"`, above the list and
    below the library error: one chip `data-action="preset-tag-filter"` with
    `data-preset-tag-filter="*"` (「全部」) plus one per stored tag carrying that
    tag's id, each with `aria-pressed`; the selected chip is primary. Clicking a
    chip selects it, clicking the selected one (or「全部」) clears the filter —
    a single-select filter, never a multi-select. It also carries
    `data-action="preset-tags-manage"`. Selecting a tag filters the rendered
    rows to presets whose `tagIds` contain it; a tag under which there are none
    renders `data-region="presets-filtered-empty"` (`presetFilteredEmpty`),
    never an empty catalogue. A filter naming a tag the answer no longer holds
    is ignored (the list shows everything, as if「全部」).
  - **The rows** carry their preset's tags as chips inside
    `data-role="preset-tag-chips"` (`data-preset-tag-chip="<id>"`); a tag the
    library does not hold renders no chip, so a stale id is never shown.
  - **The editor dialog** gains `data-region="preset-tag-picker"`: one button
    per stored tag, `data-action="preset-tag-toggle"` with
    `data-preset-tag="<id>"` and `aria-pressed`, toggling the draft's tag set.
    A library with no tags renders `data-region="preset-tag-picker-empty"`
    (`presetTagNone`) instead. The chosen set is saved with the rest of the
    entry (§20.3), and selecting a tag marks the draft dirty like typing does.
  - **The tag manager** is a dialog (`data-region="preset-tag-dialog"` inside
    `data-region="preset-tag-overlay"`, `role="dialog"` + `aria-modal="true"`)
    opened by `data-action="preset-tags-manage"`; it carries
    `data-preset-tag-dialog="new"|"edit"` and `data-preset-tag-editing="<id>"`.
    It lists `data-preset-tag-row="<id>"` rows with `data-action="tag-edit"` /
    `data-action="tag-delete"` (each carrying `data-preset-tag`), one name field
    (`data-role="preset-tag-name"`) and `data-action="tag-save"` /
    `data-action="tag-new"` (clear the draft) / `data-action="tag-dialog-close"`.
    A refusal stays on its own line: `data-role="tag-dialog-error"` with
    `data-tag-dialog-error="<code>"`, and the dialog stays open.
    `data-action="tag-delete"` only **asks**: the DELETE is sent by
    `data-action="confirm-yes"` through the page's one confirmation surface
    (`data-confirm-kind="tag-delete"`), whose body states
    `presetTagDeleteConfirmBody` with the number of presets that will lose the
    tag; `confirm-no` sends nothing. The cascade is visible afterwards — the
    refreshed `GET /presets` no longer carries the tag or the reference.

**Revision 50 (g-069: deleting a preset cancels every application of it).** An
applied preset used to be deletable in a way that left the workspace holding text
whose source no longer existed — the record survived as an orphan and the page
could only say「来源已删除」. The deletion now means what the button says: every
application is cancelled (each affected layer restored through §20.6's own
semantics), and only then is the entry dropped.

- **the route (§20.4).** `DELETE /presets?id=` reads and plans every affected
  layer **first**, then writes each layer, then writes the library — so a
  workspace that cannot be restored refuses the whole request (`409`/`500`
  `preset-unapply-failed`) and the preset survives. The answer reports
  `restoredWorkspaces`, `links` and `workspaces[]`; the Revision 49 `orphaned`
  count is gone, because the links it counted no longer exist.
- **the registration is the same one.** Each restore appends a history record and
  takes a prompt-write note for its workspace, exactly as `POST /presets/unapply`
  does (§20.6, Revision 48 included: restoring *nothing* counts).
- **a gone layer is skipped, not created (review A).** A record pointing at a
  workspace whose layer file no longer exists (`ENOENT`) is cleaned up without a
  write: its links are cancelled with the preset and it is reported `missing:
  true` / `restored: false`, never counted in `restoredWorkspaces`. Recreating
  the deleted workspace through `writeConfig`'s `mkdirSync` was the defect this
  rule closes. A layer that exists but is unusable still refuses the whole
  deletion, and a refusal names the workspace whose restore really failed — not
  the ones the loop had not reached (review B).
- **orphans are now only an inherited shape (§20.1).** A hand-edited file, or one
  written by Revisions 37–49, still reads, reports and cancels an orphan link;
  no write route of this revision creates one.
- **the client (§20.9).** The confirmation names the workspaces it will restore,
  and the success notice reports how many were restored; the copy promises no
  workspace「still holds its text」any more.
- **superseded wording.** Revision 37's bullet「deleting an applied preset changes
  no layer」and the `orphaned` field of Revision 41's §20.4 answer are the two
  statements this revision replaces; everything else in §20 keeps its meaning,
  its markers and its stored bytes.

**Revision 56 (g-082: the preset library gains its own tag set).** The library
now classifies presets. One stored document, no new file: `version` becomes 2,
`tags` is a top-level array, and every preset carries `tagIds`.

- **the document (§20.1).** A version 1 file reads losslessly (`tags: []`, every
  `tagIds: []`) and is written back as version 2; no migration write is needed
  and no old field moved. The read face drops what it cannot use; the import face
  refuses it (`unknown-tag` for a dangling reference), and an old backup with no
  `tags` imports as an empty tag set (§10, §11.7).
- **the routes (§20.3, §20.3.1, §20.3.2).** `PUT /presets` takes `tagIds`;
  `PUT /presets/tags` is the tag upsert and `DELETE /presets/tags?id=` deletes a
  tag **and** strips the id from every preset in the same atomic write. No tag
  write touches a layer or writes history: tags are catalogue metadata, and the
  text an application wrote stays exactly where §20.5 put it.
- **the caps and refusals.** Name rules (trimmed, 1–40, no control characters,
  unique) are a `400`; so are the 50-tag and 20-tags-per-preset ceilings; an
  unknown tag id is `400 unknown-tag` on a preset write, an unknown tag target is
  `404 tag-not-found`. Every refusal leaves `presets.json` byte-identical.
- **the client (§20.9).** A single-select filter bar, tag chips on every row, a
  multi-select tag picker in the preset editor, and a tag manager dialog whose
  deletion asks first and states how many presets lose the tag.
- **what does not change.** §20.2's `applied[]`, §20.4's restore semantics,
  §20.5/§20.6's layer writes, the orphan rules and every history shape are
  untouched. Revision 37's「No preset travels in an export」was already
  superseded by Revision 53, and the library (tags included) still travels as
  the export's own top-level `presets` document.

## 21. The in-session assembly-status notice (g-062, Revision 45; toasts added in Revision 46; workspace-root broadcast in g-091; latest-round/historical visibility in g-100)

DSH re-assembles the system prompt on **every** model step (`AgentLoop.preStep()`
→ `systemPrompt.assemble()`), but "assembled" is not "delivered":
`SystemPromptProjection.project()` deduplicates, so an unchanged prompt commits
**zero** `system/message` events. A user who edits their prompt therefore has no
way to tell whether the change reached the model. This section defines the
observation that answers that question — rendered in the settings page, and (from
Revision 46) toasted at the key node by a resident `shell.overlay` entry, so the
user does not have to go looking for it.

### 21.1 `GET /prompt-setting/assembly-status`

Query: `session` (optional). With a session the route answers that session's
observation; with none it answers `record: null` and the switch's state. `since`
(optional, Revision 46) selects the **incremental feed** the toaster reads; the
answer always carries `notifications`, and its meaning is defined in §21.6.

```json
{
  "ok": true,
  "enabled": true,
  "session": "s1",
  "record": {
    "session": "s1",
    "firstNoticeDone": true,
    "lastAssembly": {
      "at": 1700000000000,
      "digest": "abcd1234",
      "length": 4,
      "configured": true,
      "assemblyState": "assembled",
      "deliveryState": "delivered",
      "deliveryBasis": "committed",
      "textMatched": true,
      "name": "prompt-setting:custom-prompt",
      "turn": 2,
      "step": 1,
      "surfaceOp": null
    },
    "notice": {
      "id": "n2",
      "seq": 2,
      "kind": "first-assembly",
      "at": 1700000000000,
      "turn": 1,
      "step": 1,
      "configured": true,
      "assembly": { "state": "assembled", "assembled": true, "digest": "abcd1234", "length": 4, "expectedDigest": "abcd1234" },
      "delivery": { "state": "delivered", "basis": "system-message", "at": 1700000000100, "seq": 12, "surfaceOp": "append", "textMatched": true },
      "assemblyBasis": "plugin-return",
      "probe": false
    },
    "notices": [],
    "dropped": 0,
    "committed": { "sections": [], "complete": false, "needsRebuild": false }
  },
  "committed": { "available": true, "reason": null, "sections": [], "complete": false, "needsRebuild": false, "messages": [], "code": null },
  "counts": { "sessions": 1, "notices": 1, "droppedNotices": 0, "writes": 1, "rejectedProbes": 0, "noticeSeq": 2, "history": 1, "bootId": "m1-ab12cd" },
  "notifications": { "bootId": "m1-ab12cd", "cursor": 2, "stale": false, "notices": [] },
  "basis": { "assembly": "plugin-return", "delivery": "committed-sections", "httpObservable": false, "outerRewritePossible": true, "postWaterfallResort": true, "postWaterfallCollapse": true }
}
```

- **Always `200`.** A session this mount has not observed answers
  `record: null`; "nothing observed yet" is a fact, not an error. The read never
  assembles, never probes and never writes a notice.
- **`notice` is the last key node** (newest first in `notices`, capped at 6 per
  session with `dropped` counting what fell off). `kind` is `first-assembly` or
  `prompt-change`; the two kinds use different keys for the same two layers on
  purpose (§21.3). `seq` (Revision 46) is the numeric half of `id` and the cursor
  a client keeps; it is monotone within one mount only, which is what `bootId`
  states.
- **`lastAssembly` is the latest round, not the latest key node (g-100).**
  `record.lastAssembly` keeps `{at, digest, length, configured}` and adds
  `assemblyState` (`assembled` | `empty`), `deliveryState` (`waiting` |
  `delivered` | `unconfirmed` | `not-applicable` | `unknown`), `deliveryBasis`
  (`system-message` | `committed` | `null`), `textMatched` (`true` | `false` |
  `null`), `name` (the reserved section) and the round's `turn` / `step` /
  `surfaceOp`. It is written on **every** assembly and settled at that round's
  boundary — never by a page read. §21.8 states the full state machine.
- **A historical or restarted conversation still has state (g-100).** A
  conversation created before this plugin was mounted — or one reopened after a
  Host restart — answers `record: null` (the watch lives in memory) while the
  session log still folds into `committed`. Both surfaces render the same
  priority chain: `notice` → `record.lastAssembly` → `committed.sections.length
  > 0` (「历史已提交 N 段（来自会话日志）；本轮送达未观察」) → the old empty state.
  `assembly-status` hands the folded section text to `status()` **only to settle
  the returned copy**; the record keeps its own verdict (a boundary-converged
  `unknown` included), so a later event still owns the real verdict. **No
  observation is ever persisted**: no state file exists and a read writes
  nothing — a restart loses the live observation by design, and the page says
  which fact came from the session log instead of passing it off as live.
- **Nothing of the user's prompt text travels.** Only lengths and FNV-1a 32
  digests (`assembly.digest`, `assembly.expectedDigest`).
- `expected` is present on a `prompt-change` notice: `{length, layer, action}` —
  what the save wrote, still without its text.
- `basis` states the口径 as data so the page renders its own language:
  `assembly: "plugin-return"` (the recorded text is the section list **this
  plugin** returned) and `delivery: "committed-sections"` (the verdict compares
  the committed section text, not "this step had an event"); `httpObservable:
  false`, `outerRewritePossible: true`, `postWaterfallResort: true` (the service
  re-sorts by `order`) and `postWaterfallCollapse: true` (a complete scope
  replaces the list) are the stated limits (§21.4). `committed` is the
  authoritative whole-log fold for the selected session, the same shape as the
  snapshot's; `record.committed` is the mount's own observed subset.

### 21.2 `PUT /prompt-setting/assembly-status`

Body `{"enabled": bool}`. A non-boolean is the existing `400 invalid-enabled`;
an unwritable preference file is `200 {ok:false, code:'preferences-unwritable'}`,
exactly like the update switch. The key is `assemblyNotice` in the **same**
`preferences.json`, written through the same merge (so this write cannot erase
`updateCheck` or `downloadRegion`), and it is carried through
`normalizePreferences` only when the document states a boolean — a pre-g-062
file stays byte-identical. An absent key means **on**. *(Since Revision 53 this
key also travels in a full backup, and `POST /prompt-setting/import` replaces
the whole `preferences.json` — see §17.4 and §11.7.)*

### 21.3 The two verdicts, and where each comes from

| Layer | Question | Observation | Values |
| --- | --- | --- | --- |
| assembly | Did this step's assembly read the (changed) plugin-section text? | the section list `assembleHandler` returns, read in the same listener | `first-assembly`: `assembled` \| `empty` (the section text is `''`); `prompt-change`: `read` \| `not-read` (digest equal, or the stored text is a substring of what was assembled when the ON-switch expanded variables) |
| delivery | Is that text in the request's committed system instructions? | the committed fold of `session/event` `system/message` records, compared with the notice's expected text/digest | `waiting` \| `delivered` (with `basis`: `system-message` when a delta arrived, `committed` when an unchanged step committed no message but the committed text already matches; `surfaceOp` and `textMatched` when observable) \| `unconfirmed` (the step ended, or a later step started, with a **mismatch**) \| `not-applicable` (the round's plugin section was empty — nothing could be delivered) \| `unknown` (the round ended and this mount could not read the committed section at all; the route may re-open this read-only from the session log, §21.8) |

- **Delivery is not "the HTTP request was sent".** That is not observable from a
  plugin, and neither the route nor the page claims it. Since 0.2.3 the evidence
  is the **committed section text**: a changed section arrives as a delta, and an
  unchanged step legitimately commits **no** event at all — that case is
  `delivered` with `basis: "committed"`, never `unconfirmed`. Only a known
  mismatch is `unconfirmed`.
- **Alignment is required, never assumed.** A notice is settled only by a
  `system/message` carrying the same `turn`/`step`. A notice that has no label
  refuses to settle at all (§21.4) — reporting "delivered" off an unrelated step
  is the one mistake this feature must not make.
- **Only events settle a verdict; a read never does.** `status()` — and therefore
  every poll the page makes — is a pure read and cannot rewrite a delivery state
  (review W4). A still `waiting` notice is settled by an event: its own step's
  `step/end` (an exact fact: the step is over, so no further `system/message` can
  belong to it), or a later `agent/pre-step` (the step that was running is over).
  No deadline is applied to a read, so a slow streaming step is never judged
  early and a late projection of the same step still settles as `delivered`.
- **New-conversation signal.** `request/header` with `reason === 'initial'`
  (resume/fork answer `'resume'`) is what turns a pending first assembly into a
  `first-assembly` notice; turn/step numbers are never the signal (they restart
  after a Host restart).
- **Every notice is born with the same-step projection already folded in.** The
  newest `system/message` of the session is cached, and **every** notice birth
  point — the `initial` header, a non-`initial` header, and an assembly-path
  change — settles itself from that cache when the cached event carries exactly
  the notice's own `turn`/`step`. Otherwise a projection that really was
  committed would be reported as unconfirmed, which is a false statement (review
  R3 for the first assembly, review W1 for the resume path).

### 21.4 Key nodes, probes, bounds and fail-open

- **One notice per key node, per session.** A conversation gets at most one
  `first-assembly` notice; a save produces at most one `prompt-change` notice
  **per session**, consumed by that session's next assembly that sees it. The
  consumption record is per session, so one write can be reported once in several
  conversations (exactly what a shared workspace layer needs) while a single
  conversation never reports it twice. Repeated assemblies with no change add
  nothing.
- **The new-conversation question is answered once, by a header.** A save
  observed before that answer is **held**, not consumed: an `initial` header makes
  it the prompt the new conversation starts with (scenario A, the write consumed
  as an already-done fact), while any other header — or the next assembly, if no
  header ever arrives — resolves it as an **existing** conversation and the save
  is reported as the `prompt-change` it is. A conversation this mount merely sees
  for the first time is not automatically a new one.
- **Which sessions a save addresses — the layer decides, never the query string
  (g-091).** A `user`-layer save addresses **every** session, even when the page
  sent a `?session=` (it does whenever the scope picker has one, review W3). A
  `workspace`-layer save addresses **every session of the workspace root it
  wrote** — the shared `.dsh-prompt-setting/overrides.json`, not the one session
  the page happened to have selected. Each such write records the root it
  modified, each assembly records the root it resolved (from the Host's
  `workspaceRegistry`, never from the client), and the notice is matched on that
  root: a sibling session that never sent a request still reports the change on
  its next run, while a session of **another** root hears nothing. Every write
  point passes the root it wrote — `PUT /overrides`, `DELETE /overrides`
  (including `reset=true`), `POST /rollback`, `POST /import` (the
  `layers.workspace` unit and every `workspaces[]` entry), preset apply/unapply
  and `DELETE /presets` (once per restored root) — while `PUT`/`DELETE`/`reset`
  normalize the `user` layer exactly like `rollback`, `import` and the preset
  actions. A workspace entry whose root is absent (a pre-g-091 shape, or a caller
  that could not resolve one) keeps the reach it always had — the named session
  exactly, or every session when it names none — so it is never silently lost.
- **Every write path that changes the reserved section's stored text is
  recorded**, not just the editor's save: `PUT /overrides`, preset
  apply/unapply (§20.5–§20.6), `POST /import`, `POST /rollback` and
  `DELETE /overrides` (including `reset=true`). Each is noted **after** its write
  succeeded.
- **"Changes the stored text" includes clearing it** (Revision 48, g-062 fix
  round): a write that leaves the layer with **no** reserved entry —
  `DELETE /overrides`, `reset=true`, and a preset unapply whose base was「there
  was none」— is recorded exactly like a text edit, spelled `action: 'hide'` with
  an empty text, and therefore reports a `prompt-change` on that layer's next run.
  A registration is conditioned on the write having happened, never on an `after`
  entry existing; the mirror rule is that a **no-op** (an `alreadyApplied` preset
  application, a `reset` of a layer that held no reserved entry, a `legacy=true`
  clear, which touches no reserved entry at all) is **not** recorded, because
  nothing changed.
- **Stated blind spot: `PUT /interpolate` is not recorded.** Flipping the
  variable-substitution switch can change the text an assembly finally renders
  (with it ON, this plugin expands `{{…}}` during assembly) while no stored
  prompt text changes, so it produces no `prompt-change` notice. It changes *how*
  the stored text is rendered, not the prompt the user wrote; reporting it as a
  prompt edit would mix the two. Stated here so the contract and the
  implementation agree — `NOTES.md` §141 records the same, together with what a
  future coverage would have to do if the口径 ever widens.
- **Probes are excluded by object identity.** The `AssembleContext` object
  `probe()` handed to `assemble()` is what marks a probe
  (`state.probeSlots`, a WeakMap keyed by that context object — §2.4), because
  `probeTarget()` supplies the **real** Agent for a live session —
  `context.agent === undefined` cannot tell them apart. An unscoped assembly
  (no session id) is excluded by the same path. Both are counted in
  `counts.rejectedProbes`.
- **Bounded and cleaned up.** At most 6 notices per session, at most 64 tracked
  sessions (least-recently-touched dropped), at most 8 retained writes, and
  `session/disposed` drops that session's record.
- **Fail-open, and out of the hot path.** Every method of the watch swallows its
  own errors, the listeners contain themselves, and the write paths note a save
  **after** the write succeeded. The notice switch is read from
  `preferences.json` only where a notice may actually be born — a steady-state
  step (no pending save, question already answered) performs **no** preference IO
  at all. No observation can fail a turn, and none can change the sections an
  assembly returns.

### 21.5 Page surface

The block lives at the top of the「高级」panel (g-065 moved it there from
「我的 Prompt」; the block, its markers, its switch and its read schedule are
otherwise unchanged). 「我的 Prompt」 keeps **none of the block** — no container,
no heading, no switch — and since Revision 57 renders only its own read-only
summary at `data-region="mine-status"` (§13.7), which shares the same route but
not this block's scope or cache. The block carries
`data-region="assembly-status"` with `data-assembly-phase`
(`idle`/`ready`/`error`), `data-assembly-enabled`
(`true`/`false`/`unknown` — unknown until the Host answers),
`data-assembly-switch-state` (`on`/`off`/`unknown`), `data-assembly-session`
(`yes`/`none`), `data-notice-kind`, `data-assembly-state` and
`data-delivery-state`. The notice itself is `data-region="assembly-notice"` with
`data-assembly-kind`, `data-assembly-layer` and `data-delivery-layer`; the
stated limits are `data-region="assembly-limitation"`. `data-action="assembly-toggle"`
is the switch. Reads happen only while that tab is open.

**Follow-up reads (g-100, bounded in the B1 rework; resume case added in g-100
resume).** A read is followed by one more (2.5 s) for exactly four reasons, and
**all four share one bounded window** (`ASSEMBLY_HISTORY_POLL_LIMIT` = 8 reads
≈ 20 s):
  - a notice whose delivery is still `waiting`;
  - a latest round that is `assembled` and still `waiting` **while a committed
    view is readable** — an empty section (`not-applicable`) and an unreadable
    committed fold (`unknown`) can never resolve, so they earn no read;
  - a **historical/restarted** conversation — `record: null` while the session
    log already exposes committed sections;
  - a **historical conversation whose resume is still in flight** —
    `record: null` with `committed.code === "not-in-store"` (§21.9). This is the
    first read after the user opens a historical conversation: `sessions.get()`
    only sees live Sessions, and resume is asynchronous.

The first two exist because a verdict is settled by an event after the assembly;
the third lets the first message sent from that conversation become visible
without a tab switch; the fourth covers the resume race above. When the window
is exhausted the chain stops and the surface says「不可用（原因）」— it never
fabricates a committed set. A tab switch or reload starts a fresh window **only
while the cached answer still wanted evidence** (`follow: true`); a terminal
answer keeps the g-073 R3 reuse and costs no request. The block carries
`data-assembly-round` (`notice` | `last` | `history` | `none`);
`data-region="assembly-last-round"` is the latest-round block and
`data-assembly-note="history-committed"` is the session-log sentence, rendered
when the watch has no record at all; `data-assembly-note="history-unavailable"`
is the transient-unavailable sentence and always carries the Host's `reason`.

Revision 46 adds one marker and one attribute to this block and nothing else.
`data-assembly-toast-seat` is `ready` (an overlay entry is registered), `absent`
(the Host has no `Toast` primitive), `pending` (the primitive exists but the
`shell.overlay` slot was never declared) or `failed` (declared and refused). When
it is **anything but `ready`**, `data-assembly-note="no-toast"` states the
degradation — keyed on the **seat**, not on the capability probe, because a Host
with the primitive and without the slot would otherwise show nothing at all while
also toasting nothing (review C4). The three non-`ready` seats have **three
different sentences** (review R1): `absent`, `pending` and `failed` name the
missing primitive, the undeclared slot and the refused registration respectively,
so the page never tells a user that a slot their own Host declared is missing. The
block, its switch and its read schedule are otherwise unchanged — the toast is
**additional**, never a replacement.

**Revision 57 (g-084): the same route also feeds「我的 Prompt」's summary.** The
summary's read is tab-gated on `mine`, uses the page scope
(`?session=<m.sessionArg>`) and its own `{scope, reload}` cache, and is skipped
entirely for a global scope (the Host keys one record per session; there is no
"no session" record to borrow). The block's own read is untouched: it still
follows「高级」's workspace selector and its own cache, and the two never share a
slot. Neither read may write to a session, change an assembly or reach the model
— the whole feature remains observer-only and fail-open.

### 21.6 The incremental feed and the shell-overlay toast (Revision 46)

The notice used to be visible only to a user who opened this panel. Revision 46
makes it proactive: a resident client entry in the `shell.overlay` slot renders
the official `Toast` primitive at each key node. The口径 does not change — the
two layers are still the two layers, one notice per key node, observer only, no
token cost, no build step — and neither does the data: a toast renders exactly the
verdicts §21.3 defines.

**Why the feed exists.** The `shell.overlay` entry lives outside the settings
page, so it has no `?session=` to ask about and no session picker to read. It also
cannot be handed a notice push: DSH exposes no plugin `EventSource`, and the one
WebSocket the page owns is the Host's own RPC mux. What it can do is keep a
**cursor** and ask what is new — which is also the only way to keep "同一事实不
得弹两次" true on the client, because a re-read of the same record would otherwise
re-report it.

**The answer.**

| Field | Meaning |
| --- | --- |
| `bootId` | This Host mount's identity — **reported, not enforced**: the route takes no `bootId` and compares nothing (it parses `since` only, §21.6). A cursor is comparable with notices of the same mount only, because a restart empties the watch and restarts `noticeSeq` at 0; the client is what re-anchors on this field instead of comparing two incomparable numberings. |
| `cursor` | The newest `seq` this mount has produced. A client keeps it and sends it back as `?since=`. |
| `stale` | `true` when the notice **after** the cursor has already been dropped from the bounded birth log (24 entries) — i.e. there is a gap between the cursor and the oldest retained notice (`oldest > cursor + 1`; the boundary case `oldest === cursor + 1` is a contiguous window and stays `false`). The answer then carries the **newest** notice only, never a burst of half-remembered ones. |
| `notices[]` | `{session, notice}` for every notice with `seq` **strictly above** the cursor, oldest first. `notice` is the same public shape as `record.notice` (§21.1) — lengths and digests, never the user's prompt. |

**Cursor rules.**

- An **absent or malformed** `since` means *start from now*: the answer still
  carries `bootId` and `cursor` (that is how a fresh tab learns where "now" is)
  with an empty `notices`. A fresh tab must never replay history.
- A cursor from **another mount** is **not detected by this route** — it parses
  `since` and answers by the numbers it holds, so a new mount whose `noticeSeq`
  has already passed the old value will hand back notices for it. That is by
  design: the client sees the different `bootId` and re-anchors instead of
  comparing (`planToasts`). The route states the identity; the client honours it.
- The comparison is **exclusive**: `seq === cursor` is the notice the client is
  already showing, so it is never sent again. This is the host half of "同一事实
  不得弹两次"; the boundary has its own case in
  `test/assembly-watch.test.mjs` (review C3a).
- The route is a **pure read**: it repeats whatever the cursor asks for. The
  client advancing its kept cursor is what turns "no repeat" into a property.
- With the switch **off** the watch produces no new notice at all (§21.2), so the
  feed has nothing to hand out: closing the switch neither toasts nor queues a
  backlog. A notice that already exists is still readable through `record`.
- `stale` never hides a fact: the newest notice still travels, and the client
  reports it like any other.

**The toaster, and its degradations.**

- It is registered only when the Host really exposes `Toast` (probed separately
  from the `Button` probe that selects the renderer) **and** declares the
  `shell.overlay` slot. Without either, **nothing is registered** and the settings
  block is the whole surface. The page reports which of the two happened through
  `data-assembly-toast-seat` (§21.5) — the **seat**, never the capability probe,
  because "has the primitive" and "has a registered overlay" are different facts
  (review C4), and each non-`ready` seat has its own sentence (review R1).
- Registration itself is guarded by `slots.inject('shell.overlay', …)`, which runs
  its callback only once the Host has declared the slot — on a Host that predates
  the slot nothing is registered, the seat stays `pending`, and the plugin is
  otherwise unaffected.
- The toast draws through the primitive's own body portal (click-through, the
  host stylesheet's z-index); the plugin ships no CSS. Its text is composed from
  the same dictionary keys the block uses, in the Host's current language (one of
  its eight, §22).
- One toast at a time; the queue drains on the primitive's `onDone`, up to 4
  notices. Each toast is keyed by its notice `id`, so a **new** fact with the same
  words re-mounts and replays, while the same fact never does.
- **Closing the switch is silent immediately**: the next read reports `muted`, and
  the toaster drops whatever it had already queued instead of playing it out
  (review C5). The cursor still advances, so re-opening the switch releases no
  backlog.
- The tab's cursor lives in `sessionStorage` (per tab, surviving a reload):
  `localStorage` would let one tab advance another's cursor — one lost toast —
  or let both replay one, which is the one thing this must not do.
- Read cadence: the primary trigger is a change in the session-status map the
  shell hands a `shell.overlay` entry (a step ended somewhere, which is exactly
  when a delivery verdict settles), throttled to one read per 3 s; a 20 s
  visibility-aware timer is the fallback when that hook is absent or an event is
  dropped. Both paths have their own case in `test/client.test.mjs` (review C3b).
  A hidden tab does not read and reads once when it becomes visible again.
  **Stated limitation:** browser timers are throttled in a background tab, so a
  toast is seen when the user returns to the page — this is not a real-time
  channel and does not claim to be.

### 21.7 Notice semantics are unchanged (g-100)

The latest round is **additional** state, never a replacement for the notice
chain. A key node still produces exactly one notice (§21.4), the feed still
carries only notices (`notifications.notices`), the switch still gates **new**
notices, and the toast still renders the two verdicts of that notice with the
same dedupe keyed on its `id`. Nothing about `first-assembly` / `prompt-change`
birth, the cursor, or the toast's queue moved.

The page's priority chain (§21.5) is a **rendering** rule: a notice, when one
exists, always wins over the latest round — a user who saves a prompt sees the
change notice, never a generic round summary. Conversely, a latest round is never
toasted: it exists because the user is looking at the page, not because a key
node happened.

### 21.8 The latest round's state machine (g-100 B1)

`record.lastAssembly.deliveryState` has five values, and `waiting` is the only
transient one:

| State | When | Terminal |
| --- | --- | --- |
| `waiting` | The round was assembled and its boundary — its own `step/end`, or the next `agent/pre-step` when that end was missed — has not been observed yet. A read never settles it: inventing a verdict from an older committed text is the mistake §21.3 forbids. | no |
| `delivered` | At the boundary (or from a same-step `system/message`): the committed reserved text matches the round's digest. `basis: "committed"` when the step legitimately committed no message; `basis: "system-message"` only when that very event carried this section. | yes |
| `unconfirmed` | The boundary saw a committed text that **differs** from this round's. | yes |
| `not-applicable` | The round's plugin section was empty (`assemblyState: "empty"`): there was nothing to deliver. Settled at the boundary; a same-step `system/message` agrees (one shared judge, below), and a read also collapses a still-waiting empty round. | yes |
| `unknown` | The boundary arrived while this mount could not read the committed section at all. No later event can fill the gap, so `waiting` would hang forever. | yes |

Rules that follow from the table:

- **Every assembly re-opens `waiting`.** A new round has no evidence yet; the
  previous round's verdict is never reused.
- **A boundary always ends the wait.** Both boundary events call the same settle
  function, so a Host that loses `step/end` is still covered by the next
  `pre-step`.
- **A read never writes a verdict.** `status()` re-opens `unknown` **in the
  returned copy only** when the route passes the session log's fold; the record
  keeps `unknown`. A non-empty `waiting` round is left alone — it is genuinely in
  flight. (A matching `committedText` handed to a read of an in-flight round is
  therefore **not** used: it would turn "not ended yet" into a verdict.)
- **One judge for messages and boundaries.** A same-step `system/message` and
  both boundary events call the same settle function. The consequence worth
  stating: an empty round stays `not-applicable` even when a complete/rebuild
  message writes an empty text block for this section — matching digests do not
  turn "nothing to deliver" into `delivered`.
- **The follow-up window still matters** (§21.5): an empty or unreadable round
  never triggers another request, and every follow-up reason shares the 8-read
  cap, so no surface can poll a quiet conversation forever.

The page renders the two new terminal states with their own sentences
(`assemblyDeliveryNotApplicable` / `assemblyDeliveryUnknown`; the bar's short
form is `barSummaryUnknown`).「等待」is used only for `waiting`.

### 21.9 Historical resume timing (g-100 resume)

Opening a historical conversation is a **two-step** fact on the Host side, and
the read must state both steps honestly:

1. The user opens the conversation. The Web controller starts an **asynchronous**
   resume. Until it completes, `sessions.get(id)` returns `undefined` — the
   session exists only in the log, not in the live store — so `committed` answers
   `available: false` with `code: "not-in-store"` and a human-readable `reason`.
2. Resume completes and the session enters the store. The **next** read folds its
   `system/message` records and answers `available: true` with `sections[]`.

Neither step writes anything: `assembly-status` remains a pure read, and no
observation is persisted (§21.1). The two surfaces handle the gap identically:

- the read earns the same bounded follow-up window as §21.5 (2.5 s, at most 8
  reads); the advanced block's read and the resident bar's own retry chain both
  use `code === "not-in-store"` as the **only** trigger — `no-service` and
  `fold-failed` are terminal and are not retried;
- while unavailable, the block renders `data-assembly-note="history-unavailable"`
  and the bar renders its short form, both carrying the Host's `reason`; the page
  never shows a bare「暂无」for a session whose log it could not read, and never
  invents a committed set;
- when the window is exhausted and the session is still not in the store, the
  same「不可用（原因）」stays on screen. The resident bar keeps its existing 20 s
  fallback poll (a low-frequency read, not a retry loop); the settings block
  stops until the next reload (or a scope change), while a plain tab switch keeps
  the cached terminal answer (the g-073 R3 reuse, §21.5).

Terminal codes are stated for completeness: `no-session` (the page has no
session selected), `no-service` (the profile exposes no `sessions` service),
`fold-failed` (the fold threw).

## 22. The locale dictionaries (g-066, Revision 49)

Every user-visible string this plugin renders — **624** keys per language in
0.3.0 (g-102 added `inspTabsLabel`, the inspector tablist's own label; Revision 59 added the 7 latest-round/historical-session keys, **the B1
rework added 3 terminal delivery-state keys** — `assemblyDeliveryNotApplicable`,
`assemblyDeliveryUnknown`, `barSummaryUnknown` — **and the resume rework added 2
more** — `assemblyHistoryUnavailable`, `barHistoryUnavailable`; Revision 58 added
13 inspector/committed/delivery-basis keys; g-108 added `inspSectionRevoked`, the
「已销毁」marker the committed view draws; 597 since g-084) — used to
be hardcoded inside `client.js`: a 513-key `zh` object, a 513-key `en` object,
and an `ERROR_TEXT` table of 51 `code → [zh, en]` rows that a loop expanded into
`error.<code>` entries. The copy now lives in JSON files, and the inlined
objects are a generated artifact.

Since **g-092** the same copy ships in the **eight interface languages the Host
itself carries** (`@deepseek-ai/dsh-client-locale` 0.2.2: `zh`, `en`, `ja`, `es`,
`fr`, `de`, `ru`, `pt`; the last six fall back to `en` in the Host). The six new
dictionaries are real translations, key-for-key and line-count-for-line-count
with `en`: only values differ, never keys, never the 628-line block shape. The
translation gate keeps `en` as the baseline: every `{placeholder}` set must match
`en` verbatim, no non-`zh` file may carry CJK, and `ja` values must carry
Japanese script (or be an untranslated technical skeleton).

### 22.1 Source of truth

- `locale/<language>.json` — eight files, one per Host language — are the
  **only** human source. Each holds exactly 624 string values: the 573 main keys
  plus 51 `error.<code>` keys. Keys are identical across all eight files, **in
  the same order** (the order is what the generated block follows, so a
  reordered file is a 546-line diff rather than a copy change).
- `scripts/locale-pack.mjs`'s `LOCALES` is the **single truth source for the
  language list**: `zh, en, ja, es, fr, de, ru, pt` (zh/en first — the Host's
  object form requires that baseline). Nothing else carries a language list.
  From it the script derives (a) the JSON files it reads, (b) the generated
  segment groups — **one language per segment** since Revision 58: 610 keys × 2
  languages + two headers used to be 1220 lines, over the 1200-line segment
  budget, so each dictionary now owns its slice (628 lines) — and (c) the boot
  segment's index (`19 + segments - 1`; slot 18 is the plugin's
  prompt-inspector slice, so 0.3.0's boot is `26-boot.js`). Adding a ninth
  language therefore means one entry in `LOCALES` + one JSON; a test pins that
  (`--write` derives the new segment and renumbers boot).
- Nothing else in the package is hand-edited for copy. `client.js` carries the
  generated blocks (`const zh = {` … `const pt = {`) inside the eight carrying
  `src/` segments — `02-locale.js` (zh) plus `19`–`25-locale-*.js`; each
  segment's header line states its JSON sources and that
  `locale-pack.mjs --write` is the only writer. A hand edit there is overwritten
  by the next `--write` and reported by `--check`. (Revision 57 reduced the old
  `// #region generated … // #endregion` markers to that one line; g-092 kept
  that shape and made the block layout deterministic — no blank line between
  blocks; since Revision 58 each segment holds one dictionary.)

### 22.2 The blocks are generated, not loaded

`locale/*.json` is **not** read at runtime, and cannot be:

- the client bundle is a classic `<script>` self-registering a CJS factory, and
  the Host applies **no transpilation** to those bytes — ESM syntax inside would
  be a syntax error in the browser;
- the plugin route serves the combo entry (`client.js`, `client.js.map`) and
  **bundle-root** `client.*.js` chunks only; it does not serve subdirectories,
  so `locale/*.json` is a 404 from the page;
- the Host has no file-level language-pack convention to inherit (its README's
  "language pack" is a *runtime* `register` call, which is what this plugin
  already does).

Therefore registration stays **synchronous and inline**: no `await`, no
`fetch`, no import — the first frame is localized and there is no network
surface. What changed is only who maintains the bytes (`ctx.locale.register`
forms and the g-092 compatibility ladder are §22.6).

### 22.3 Tools and gates

| Where | What it guarantees |
| --- | --- |
| `scripts/locale-pack.mjs --write` | Re-renders every segment from the JSON (creates a missing language segment, renumbers boot if the group count grew). Idempotent: a second run changes nothing. |
| `scripts/locale-pack.mjs --check` | Fails (exit 1) when a segment is not byte-for-byte what `--write` would produce, or when one language's block appears in two segments. |
| `scripts/prepare.mjs` → `LOCALE-SYNC` | The same check on the **install/publish** path, plus a `files` allowlist test for all eight JSONs (a source that does not ship cannot be re-derived from the installed package). |
| `test/locale.test.mjs` | Key parity across all eight files, the 572 + 51 split, no placeholder drift, byte equality with `--write`, a negative control (one drifted character is refused), non-zh copy carrying no CJK, the `ja` stage hook (placeholder == en, translation must carry Japanese script), the derived segment table (every language once, one per segment, boot index), and that adding a ninth language needs no other edit. |
| `test/client.test.mjs` | The registration shape: baseline object form first, then one single-language call per extra locale; two compatibility seats (an old Host refusing the single-language form keeps zh/en; a Host rejecting one locale id drops only that language) still apply without a white screen. |

### 22.4 Error codes

`error.<code>` is now an ordinary dictionary key; the `ERROR_TEXT` table and its
injection loop are gone, and consumers resolve copy through
`errorText(t, error)` → `t('error.' + code)` — the same runtime semantics, one
source. `errorText` treats "the lookup answered with the key itself" as a miss
(the locale lookup's last resort is the key) and falls back to the localized
`errUnknown`, so a code with no entry can never render a bare identifier; the
raw code still reaches the UI through the banner's own `data-error-code` /
`errCode` line.

### 22.5 Publishing

`files` includes `locale`; `test/host.test.mjs` pins that allowlist exactly;
`npm pack` ships all eight JSONs (36 files before g-092 was measured with
`npm pack --dry-run`; g-092 adds six `locale/*.json`, and `src/` still ships as
one allowlisted directory).

### 22.6 Registration and the compatibility ladder (g-092)

`26-boot.js` registers the dictionaries inside one guarded `ctx.effect` (the
guarded-locale discipline of §13 still applies to every locale call):

1. **Baseline first, object form**: `ctx.locale.register(NS, { zh, en })`. That is
   the only shape every Host since 0.2.1 understands, and its failure fails
   `apply` exactly as before g-092 — without a baseline there is nothing to
   degrade *to*.
2. **Every other language, one call each**:
   `ctx.locale.register(NS, name, dict)` for each entry of `LOCALE_DICTS`, each
   wrapped in its own `try`. A Host that rejects the single-language form, or one
   that refuses a particular locale id, loses those languages only: the plugin
   still applies, the panel still renders, and zh/en stay intact. A white screen
   is the one outcome this may never cause.

`LOCALE_DICTS` is emitted by `locale-pack.mjs`, never hand-written:
`const LOCALE_DICTS = { zh, en };` ends the first segment and
`Object.assign(LOCALE_DICTS, { … });` ends each later one. `26-boot.js` therefore
iterates a generated object — registration order is `LOCALES` order, and there is
no second language list to drift.

### 22.7 The host-side notice namespace (g-106, Revision 60)

`locale/*.json` (the eight files of §22.1) carries the **browser** copy and is
generated into the bundle. The **host** notices of §15.11 are a separate,
deliberately smaller namespace inside the same directory:

| Path | Role |
| --- | --- |
| `locale/host/zh.json` | The three transition-notice strings, Chinese. |
| `locale/host/en.json` | The same three keys, English; byte-identical to the Host defaults. |

Properties this namespace relies on:

- **No generated block, no bundle bytes.** The host half runs in Node and imports
  the JSON directly (`import en from '../locale/host/en.json' with { type: 'json'
  }`), so `locale-pack.mjs`, `client-build.mjs` and the eight-language key-parity
  gate are untouched — this namespace has three keys, not 623, and only two
  languages. §22.2's "the JSON is not read at runtime" remains true of the
  **browser** dictionaries.
- **The Host's own discovery ignores it.** The plugin-page metadata reader scans
  `locale/` one level deep for `*.json`; a subdirectory entry (`host`) is skipped,
  so the two files cannot collide with the eight language ids.
- **It ships.** `files: ['locale']` already includes subdirectories, so
  `npm pack` carries `locale/host/*.json`; `prepare`'s locale gate still measures
  only the eight client dictionaries and is unaffected.
- **Adding a language** to this namespace means adding
  `locale/host/<language>.json` and one entry to `HOST_NOTICE_DICTIONARIES`
  (`core/host-locale.js`). Until then that language takes the declared `en`
  fallback (§15.11), which is the intended default rather than a hole.

`test/host-locale.test.mjs` pins the dictionaries, the fallback table, the
settings read, the section getters and the waterfall attachment;
`test/integration.test.mjs` pins the same copy against the real
`@deepseek-ai/dsh-system-prompt` admission kernel.

---

## 23. Client source layout (「客户端源码布局」, g-075; `client.js` is generated)

`client.js` is a **build artifact of this repository**, not a hand-edited entry.
Its source of truth is the `src/` directory: every `src/NN-name.js` file is one
**contiguous slice** of `client.js`, and `scripts/client-build.mjs` concatenates
the slices in file-name order. The zero-padded numeric prefix makes file-name
order == code order, so "the order" is a property of the naming rule rather than
a hand-maintained manifest (§5.1 of `docs/refactor-plan.md`).

**Coordinate convention.** Every `file:line` reference to `client.js` in this
repository — the §1.3 / §5.1 tables of `docs/refactor-plan.md`, its evidence
index, and `docs/architecture-map.md` — is written in **slice-source
coordinates**: the line number that byte would have with the generated banner
removed. The banner is a pure prefix emitted by the builder and belongs to no
segment, so

```
generated line  ==  slice-source line  +  the banner's line count
```

`docs/check-refs.mjs` applies exactly this shift (`CLIENT_HEAD_LINES`, derived
from the banner itself), which is why rewording the banner cannot silently
invalidate a hundred references — and why a reader must add that offset before
looking a documented line number up in the generated file.

### 23.1 The commands that guard it

| Command | What it guarantees |
| --- | --- |
| `node scripts/client-build.mjs --write` | Rebuilds `client.js` from `src/`. It writes **only when the bytes differ**, so a routine run does not touch mtime — and mtime is what changes the DSH artifact revision and reloads an open page. |
| `node scripts/client-build.mjs --check` | The read-only form, with a non-zero exit code when `src/` and `client.js` disagree. |
| `node scripts/locale-pack.mjs --write` | Re-renders the eight dictionary blocks from `locale/*.json` into the four slices that carry them (creating a missing language slice, renumbering the boot slice when the group count grew), **then** rebuilds `client.js` — one run, both sides current (§22). |
| `node scripts/prepare.mjs` → `CLIENT-SRC*` | The publish gate, tri-state like `LOCALE-*`: `src/` must exist with usable slices **and** be covered by the `files` allowlist, or an installed package carries only an artifact that can no longer be regenerated or diffed. Since g-077 the **segment set is no longer checked against a hand-kept list**: the gate re-renders `src/` with `renderClient()` and compares it **byte for byte** with the shipped `client.js` (`CLIENT-SRC-DRIFT`; on failure it names the actionable `node scripts/client-build.mjs --write` command plus the first differing line). The artifact is the only anchor for "which slices should exist" — a list derived from `src/` always agrees with itself (delete a slice, re-run `--write`, and the derived list loses that slice too), so this single comparison catches a **missing slice**, an **extra, unknown slice** and **in-slice drift** (an edited line nobody rebuilt), with no checklist to keep in sync. |

`CHUNK_STAMPS` keeps its single writer: the builder calls
`scripts/client-chunks.mjs` (`readDeclaredStamps` / `writeDeclaredStamps` →
`renderStampRows`) instead of re-implementing the block. The copy of that block
which sits **inside the slice** (`src/11-chunks.js`) is a **derived copy, not a
second source of truth**: the truth is the `client.*.js` files on disk, and
every `--write` path recomputes the rows from them. The recomputed rows are what
lands in `client.js` — the builder overwrites the block as it concatenates the
slices — so the slice's own rows are never what ships, and a slice whose rows
lag behind the disk is expected and harmless between a chunk change and the next
`--write`. `client-build.mjs --check` accordingly compares the **artifact's**
rows against the disk, which is the comparison the fingerprint depends on
(g-076 item 3).

### 23.2 Invariants (what a change to `src/` may and may not do)

1. **Contiguous slices only.** Each segment is a contiguous range of
   `client.js`, and segment numbers increase in code order. A change may move a
   cut-off point *inside* an existing range, or merge adjacent segments; it may
   **not** move a code block across segments.
2. **Why that rule is hard**: the slices are one factory body. Moving a block
   changes the TDZ boundary of `const`/`class` declarations and the visibility
   of hoisted function declarations, and no existing test proves such a move
   harmless. The machine proof that nothing moved is the refactor plan's stage-2
   criterion 8 — the generated `client.js` with its banner stripped is
   **byte-for-byte identical** to the pre-rearrangement artifact.
3. **No separators, no normalization.** The builder strips the per-segment
   declaration line and concatenates. It inserts no comment and no blank line,
   and trims/normalizes nothing: either would change `fingerprintOf`'s UTF-16
   length and hash.
4. **One functionality per segment.** A change to one feature should touch
   exactly one `src/` file. Needing two is a signal that the cut is in the wrong
   place, not that the rule should be relaxed.
5. **The generated banner stays outside the fingerprint.** The "generated file,
   do not edit" banner is emitted by the builder and sits **before** the
   `@build-fingerprint:begin` marker, so it never moves the hash/size the host
   reports for this bundle (§14) — a hand edit of `client.js`, banner included,
   is rejected by `client:check`.
6. **The per-segment declaration line does not ship.** Each `src/*.js` starts
   with a one-line comment saying it is a slice of `client.js` rather than a
   module; the builder strips it before concatenation, and a set of segments
   that is only half declared is refused ("all or nothing"). Line budgets count
   the slice **after** that strip, so `wc -l src/*.js` shows one extra line per
   file (the largest segment reads 1201) while the 1200-line budget in §5.1
   applies to the 1200 lines that actually land in `client.js`.
7. **Exception — the locale region.** The generated locale region is still owned
   by `scripts/locale-pack.mjs --write`, but since g-075 stage 2 that script
   writes **the slice that carries it** — located by scanning `src/` for the
   `zh` / `en` block headers, never hard-coded, with an ambiguous or missing
   match refused — and then rebuilds `client.js`. A single `--write` therefore
   leaves the source and the artifact in sync, and `--check` compares **both**
   (§22).
8. **The slice set is anchored on the artifact, not on a checklist.** There is
   no hand-kept list of segment names anywhere in `scripts/`, and adding,
   re-cutting or merging a slice therefore requires **no manifest edit**: "which
   slices should exist" cannot be derived from `src/` itself (delete a slice,
   re-run `--write`, and any list derived from the directory loses that slice
   too and still agrees with itself), so the anchor is the shipped `client.js`.
   `prepare` re-renders `src/` and compares it byte for byte
   (`CLIENT-SRC-DRIFT`), which catches a missing slice, an extra slice and
   in-slice drift alike; a re-cut is made green by one
   `node scripts/client-build.mjs --write`. `docs/check-refs.mjs` separately
   pins "the §5.1 table == the slice names on disk, order included".

### 23.3 What does not change

The published artifact is still the same single `client.js`, registered through
`window.__ModuleLoader__.load({...})`: `exports["./client"]`, the fingerprint
region, `CHUNK_STAMPS`, the chunk protocol and every `data-*` marker are
untouched. There is no bundler, no JSX and no TypeScript — the package stays
**zero-compilation**, and only the client entry becomes a **generated** file
whose source lives in `src/`. `docs/architecture-map.md` maps each domain to its
`client.js` range, entry functions, contract section and tests.

### 23.4 Rollback

Reverting `src/` (or the builder) restores the previous layout with no product
behaviour change: the generator only rearranges **where** the bytes live on
disk, never **which** bytes exist.



---

## 24. DSH 0.2.3+ single-path migration (Revision 58; plugin 0.3.0)

Revision 58 is the contract migration that makes this plugin load and behave
correctly on DSH **0.2.3+**. It is a breaking change for the plugin (0.2.7 →
0.3.0): the Host removed or re-shaped four things the plugin had built on, and
there is **one** code path now — no 0.2.1/0.2.2 compatibility branch.

### 24.1 What changed in the Host

1. **`system/message` is a per-source delta.** A message carries
   `source.sections[]` records (`state: "active"` with `order` + `contentIndex`,
   or `state: "retired"` with `noticeIndex`), not the whole prompt. An unchanged
   step commits **no** message; a compaction/retry rebuild uses `replace` on the
   head. The feed is cumulative: consumers fold `contentIndex` blocks and retire
   sources by name.
2. **The waterfall result is re-sorted by `order`** after the waterfall, and an
   effective `complete: true` section is restored from its registered definition
   (all listener edits discarded).
3. **`connection.requestRejection` is gone**; admission moved to
   `ctx.connection.admit()` and to `webServer.register({ auth })` (default
   `required`).
4. **`systemPrompt.context()`** joined `PromptPresentation` as a separate
   user-role runtime snapshot (`contexts`), not a section.

### 24.2 What this plugin does now (the eight changes)

| # | Area | 0.2.7 behaviour | 0.3.0 behaviour |
| --- | --- | --- | --- |
| 1 | trust fence | called `connection.requestRejection(req)` in the handler | route declares `auth: "required"`; carrier answers 401/403/503 before the handler; no `requestRejection` call; missing `connection` still fails closed with `503 trust-fence-unavailable` |
| 2 | route auth | implicit "public, fence inside" | explicit `auth: "required"` on the one prefix registration |
| 3 | `hide` | removed the section from the list (`splice`) | sets `text: ""` — 0.2.3's only retraction; the service emits the source-associated retirement notice |
| 4 | `append` | `{name, text}` with no `order` | numeric `order` derived from neighbours (`appendedOrderAt`), finite and JSON-safe |
| 5 | lastness | `{prepend:true}` keeper moved the section to the array end | keeper and `reservedSectionLast` removed; lastness is `order` alone (`1000000`) |
| 6 | delivery verdict | any `system/message` in the step ⇒ delivered | committed fold of `source.sections[].contentIndex`; unchanged steps are `delivered` with `basis: "committed"`, never `unconfirmed` |
| 7 | snapshot/panel | one `effective` view | `effective` + `committed` + `contexts`; the prompt-injection panel renders the cumulative `system/message` list (seq, source, replacement/retirement notices, body, committed active set) |
| 8 | manifest | peer `>=0.2.1-0 <0.3.0-0`, `dsh-client-runtime` in `inject` | peer and `engines.dsh` `>=0.2.3-0 <0.5.0-0` (g-111 moved the ceiling off the 0.4 line); version 0.3.0; `dsh-client-runtime` removed, `dsh-client-ui-primitives` added |

### 24.3 Delivery semantics (replaces §21.3's event-count rule)

A notice is **delivered** when the committed text of the reserved section —
folded from `system/message` records exactly like the Host's `systemSections`
projection — matches the notice's expected text (digest equality, or `includes`
on the expanded form). Two bases are distinguished:

- `basis: "system-message"` — this step committed a delta that carried/confirmed
  the section;
- `basis: "committed"` — the step committed **no** message because nothing
  changed, and the committed text already equals the expectation. This is the
  case 0.2.3 makes normal; calling it `unconfirmed` was the migration bug.

`unconfirmed` now means a **known mismatch** by the time the step ends (or a
later step starts). `textMatched` carries that verdict when the mount can see the
committed state; `null` means "cannot know" (no `sessions` service, no observed
message), never a guess. A mount that started mid-session cannot know pre-mount
history; the state is reported unknown until a message is observed.

### 24.4 Snapshot/panel fields (additive; old fields keep their bytes)

- `completeSections: string[]`, `multipleComplete: boolean`,
  `probeCrossCheck: "survived" | "removed" | "not-probed"` — §2.4.
- `contexts: { sections: [{name, order, text, required}] }` — §2.2b.
- `committed: {available, reason, sections[], complete, needsRebuild, messages[]}`
  — §2.2a; `messages[]` is what the panel's cumulative list renders. g-108 adds
  `state: "active" | "revoked"` to each `sections[]` entry (additive: a payload
  without the field keeps reading as active, and `retired` still removes the
  name) and the panel draws a revoked row as「已销毁」without a text body.
- `assembly-status` adds the same `committed` fold and changes `basis.delivery`
  to `"committed-sections"`, adds `postWaterfallResort: true` (§21.1).
- The prompt-injection panel keeps its effective-section list byte-identically
  and adds three read-only blocks: committed, contexts, and the cumulative
  `system/message` list.

### 24.5 Compatibility and packaging

- Supported runtime: `engines.dsh` and `peerDependencies["@deepseek-ai/dsh"]`
  are both `>=0.2.3-0 <0.5.0-0` (g-111; §26); the platform's preflight reads
  `engines.dsh` first, so 0.2.1/0.2.2 and the `0.5.x` line are refused before a
  line of this package is imported. Every `0.2.3+`, `0.2.x`, `0.3.x` and `0.4.x`
  release (prereleases included, `0.4.0-alpha.1` among them) is in range.
- Plugin version: **0.3.3** (`index.js` `PLUGIN_VERSION`, `package.json`).
- `dsh.client.inject`: `@deepseek-ai/dsh-client-ui-primitives`,
  `@deepseek-ai/dsh-client-connection`, `@deepseek-ai/dsh-client-locale`,
  `@deepseek-ai/dsh-client-ui-settings`.
- Locale layout: one dictionary per generated segment (624 keys each), segments
  `02-locale.js` + `19`–`25`; boot is `26-boot.js` (§22).

### 24.6 Real-machine verification recipe

The commands below are the ones that were actually run against `0.2.3-alpha.2`
for this revision (with `/ABS/PATH` and the token replaced). They never touch the
user's real `~/.dsh`: `DSH_HOME` is a throwaway directory.

```sh
# 1. a throwaway profile — never the user's ~/.dsh.
# Use a dedicated variable: do NOT export DSH_HOME globally, and never
# `rm -rf "$DSH_HOME"` — an inherited DSH_HOME may point at the real profile.
VERIFY_HOME=$(mktemp -d)
DSH_HOME="$VERIFY_HOME" dsh --profile verify --from-default-profile web --dump-config >/dev/null
DSH_HOME="$VERIFY_HOME" dsh plugin --profile verify add file:/ABS/PATH/to/packages/dsh-prompt-setting
DSH_HOME="$VERIFY_HOME" dsh --profile verify --port 3199 --no-open   # keep it running; use a second terminal
# 2. copy TOKEN from the printed boot line:  dsh web: http://127.0.0.1:3199/?token=...
TOKEN='paste-the-token-here'
curl -c /tmp/prompt-setting.jar -o /dev/null "http://127.0.0.1:3199/?token=$TOKEN"
# 3. authenticated: the route serves (200), and the second view is explicit
curl -b /tmp/prompt-setting.jar -o /dev/null -w '%{http_code}\n' \
  http://127.0.0.1:3199/prompt-setting/ping                                   # 200
curl -b /tmp/prompt-setting.jar \
  'http://127.0.0.1:3199/prompt-setting/snapshot?session=none'                 # 200 + committed.available:false
                                                                              #   + committed.reason (session not in the store)
# 4. unauthenticated: the carrier refuses before the handler (401)
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:3199/prompt-setting/ping   # 401
# 5. optional: the plugin_manager entry must be active
curl -s -b /tmp/prompt-setting.jar -X POST \
  http://127.0.0.1:3199/api/pluginManager/listPlugins \
  -H 'content-type: application/json' \
  -d '{"type":"client-request","rpcId":"r1","method":"pluginManager/listPlugins","payload":{"args":{}}}'
#   → result.value[...].fiberPhase === "active" for moduleName "dsh-prompt-setting"
# 6. cleanup
lsof -ti tcp:3199 | xargs kill 2>/dev/null || true
rm -rf "$VERIFY_HOME" /tmp/prompt-setting.jar
```

**Reading the status codes** (the whole point of the recipe):

| Status | Meaning |
| --- | --- |
| `200` | Authenticated and the route served. `ping` returns `version: "0.3.3"`; `snapshot` returns the two views. |
| `401` | Mounted and `auth: "required"` is in force — the correct unauthenticated answer. |
| `404` | The route is not mounted: the bundle is absent from the profile's `dsh.profile.bundles`, or the plugin did not load. |
| `400` **plus a terminal `warn`** | The handler threw after admission — the old `connection.requestRejection` fence is still being called somewhere. |
| `503 authentication unavailable` (plain carrier body) | The webServer has no Connection service at all: `webserver/authorize` cannot authenticate, so the carrier refuses before the route runs. |
| `503 {"code":"trust-fence-unavailable"}` (JSON) | The carrier admitted the request but the handler cannot see the Connection service (a restricted/test host shape); this is the plugin's own fail-closed guard. |

The migration deliberately does **not** edit any real profile: restoring the
bundle row in `~/.dsh/profiles/web/package.json` is the owner's action, and the
plugin's own docs state the copyable command instead of touching it.

### 24.7 g-104 — the 0.3 line is declarable again

`<0.3.0-0` was a *decision*, not a fact about the code, and on 0.3.0 it became
the bug: the platform's preflight reads `engines.dsh` **alone**, so a 0.3 host
skipped the entire bundle (`skipping profile bundle "dsh-prompt-setting"`)
before importing one line — no route, no settings section, not even the
plugin's own boot warning. g-104 re-declared the interval as
`>=0.2.3-0 <0.4.0-0` (single source: `package.json`; `index.js`
`DSH_PEER_RANGE_FALLBACK` is byte-equal and asserted by `test/boot.test.mjs`).

The re-declaration was preceded by an audit against the installed
`0.3.0-alpha.1` runtime (NOTES.md §183). Every Host/client face this plugin
uses is unchanged or a superset: `webServer.register({kind,path,auth,handler})`
still returns the route disposer; `connection` and `systemPrompt` are still the
service names; `systemPrompt.section()` still returns the registration
disposer and `PromptSection` gained fields only (`retirement` / `replacement` /
`complete`); the `system-prompt/assemble` waterfall is still
`(assembly, context, next)` with `AssembleContext.agent` and `.scope` intact
(`.session` was added); `agent/pre-step` still carries the fused `agent` plus
`turn`/`step`; `session/event` and `session/disposed` are unchanged;
`sessions.get(id)` still yields the Session whose `readonlyView().eventAt()`
and `surface.systemNodes` the committed fold reads (the g-103 dual-form reader
is a no-op change here); the client's `settings.section`,
`settings.section.icon`, `shell.overlay`, `conversation.input.left` and
`conversation.input.dock` slots, the `locale` `bind`/`register`/`subscribe`/
`getSnapshot` face, and every primitives export the page probes (`Button`,
`Input`, `Tag`, `Toast`, `writeClipboard`, the three folder/triangle icons)
still exist. No breaking difference was found, so **no behavioural code
change** was needed beyond the range itself — the audit outcome and its
real-machine evidence are in NOTES.md §183.

## 25. Composer assembly bar mobile layout (g-109)

The bar above the composer (`data-region="composer-assembly-bar"`) gains a third
density tier. The tier is decided from the **bar root's own measured width**
(the same `barWidth` state fed by the bar's `ResizeObserver` that already picks
`compact`; `props.barWidth` substitutes in tests), never from the viewport or
the user agent. Thresholds, with the g-086 values unchanged:

| `barWidth` (CSS px) | density | default | surface | action buttons |
|---|---|---|---|---|
| `< 480` | `mobile` | collapsed single-line summary | one summary row (toggle + settings); details on demand | 44 × 44 hit box |
| `480–639` | `compact` (g-086) | — | single row, `nowrap`, ellipsis, labels hidden | 16 × 16 glyph only |
| `>= 640` | `full` (g-086) | — | single row, `nowrap`, labels + brand shown | 16 × 16 glyph only |

- **Why 480 / stable measurement (R3)**: unchanged from the first g-109
  design; the phone-class composers this goal covers are 320–430 wide,
  `barWidth === 480` is still `compact` (`480–639`) and only measured widths
  *below* 480 are `mobile`. `barWidth` is the root's `contentRect` width, and
  the root's horizontal padding is **density-independent** for every tier:
  `0 var(--dsh-composer-dock-inset, 8px)` (8px per side by default). The R2
  `mobile ? '0 4px' : …` difference fed the content-box width back into the
  density: root border-box widths 488–495px oscillated forever (compact → pad
  8×2 → content 472–479 → mobile → pad 4×2 → content 480–487 → compact). With
  the fixed padding, border-box 488–495px has content 472–479 → stable
  `mobile`, and 496px has content 480 → stable `compact`. An unmeasured width
  (`null`/0) stays `full`.
- **Collapsed default (R2)**: the mobile surface is a two-column CSS grid
  (`grid-template-columns: minmax(0, 1fr) auto`, `gap: 6px 4px`,
  `padding: 4px 6px`, `border-radius: 16`, `min-height: 44`). The gap uses the
  shorthand on purpose: setting `columnGap`/`rowGap` longhands made React's
  style diff drop the base `gap: 12px` when resizing back from `mobile` to
  `full`/`compact`; the shorthand keeps the g-086 gap. Row 1, column 1 is the
  `data-composer-bar-summary` span (tone-coloured, `min-width: 0`,
  `white-space: normal`, `overflow-wrap: anywhere`, **no ellipsis**). It uses
  `assemblyValue.short` when present — the bare `barSummaryDelivered` /
  `Unconfirmed` / `Unknown` / `NotAssembled` verdict derived for
  `record.lastAssembly` by `composerBarAsideValue` (`04-helpers-a.js`, which
  also keeps the full `text = barLastSummary` for the expanded region and
  desktop) — or the short failure verdict `t('errTitle')` added to the
  `read.assembly === null` (`loadFailed`) branch — and falls back to
  `assemblyValue.text` otherwise. R4 completes the collapsed-state budget:
  every collapsed-reachable state now renders a locale short summary; the
  full `loadFailed` sentence stays in `assemblyValue.text` for the expanded
  `bar-assembly` region and desktop (not changed). At 320px the summary box is
  143px and may wrap to at most two 16px lines inside the 44px row (surface
  stays 54px): German `Zusammengestellt · zugestellt` (29 chars) wraps to two
  lines, and German `errTitle` (`Anfrage fehlgeschlagen`, 22 chars) is one
  line (the old `loadFailed` was three lines / surface 58px). The
  `Letzte Runde · …` prefix and the full failure sentence remain in
  expanded/desktop. Row 1, column 2 is the `bar-settings` cell holding the
  expand toggle and the settings button. The collapsed surface is 44px row +
  2×4px padding + 2×1px border = **54px** (≤56px; the root's 6px bottom margin
  is excluded). The four data regions (`bar-sections`, `bar-user-layer`,
  `bar-workspace-layer`, `bar-assembly`) and the refresh entry are **not
  rendered** while collapsed.
- **Expand/collapse**: a visible native `<button type="button"
  data-action="composer-bar-toggle">` carrying a 16px chevron; 44×44 hit box;
  `aria-expanded` true/false; `aria-controls` = the details wrapper's id
  (`data-composer-bar-details="collapsed" | "expanded"`). Its `aria-label` and
  `title` reuse the existing 8-language `expand` / `collapse` keys (switched on
  state) — no new locale key and no key-count change. Expanded, the details
  wrapper (`display: flex`; row 2 of the grid, spanning both columns) renders
  the four data regions as the g-109 mobile grid rows (existing labels,
  `white-space: normal`, `overflow: visible`, `text-overflow: clip`,
  `overflow-wrap: anywhere`, value `grid-column: 1 / -1`) plus the refresh
  entry; the settings button stays in the summary row. Collapsing hides the
  wrapper and unmounts its children (no hidden focusable refresh entry).
- **State**: component-local `{sessionId, open}` state. A fresh mount starts
  collapsed; a Session change (including switching back to the old Session)
  resets to collapsed. Not persisted.
- **Touch targets**: toggle, refresh and settings all have `padding: 14px`,
  `min-width/min-height: 44px`, `box-sizing: border-box` (16px glyph + 2×14 =
  44×44); refresh and settings keep their localized `aria-label`s
  (`refresh` / `nav`). No other part of the bar is made clickable.
- **Semantics preserved**: `role="status"`, `aria-live="polite"`, the five
  `data-region` keys (expanded order unchanged: four data regions then
  `bar-settings`), `data-tone`, `data-bar-hue` and the hue tokens are intact.
  The data layer (`17-composer-bar-live.js`) is not modified: read triggers,
  coalescing/throttling, the 20 s fallback poll, the off ⇒ zero requests rule
  and the settings-entry fallback hint are unchanged.
- **No regression**: every mobile-only rule is a conditional branch on
  `density === 'mobile'`; `full` (≥640) and `compact` (480–639) render the same
  DOM and styles as g-086. `16-composer-bar.js` stays at 1161 lines (1160 body
  lines) and the architecture-map anchors are unchanged, so no segment table
  moved.
- **Tests**: the g-109 region in `test/client.test.mjs` has 11 cases: density
  boundaries (479/480/639/640 and unknown width), a ResizeObserver-driven
  width switch, the collapsed default at 320, 360, 375, 390, 414 and 430 (no
  four detail regions, summary equals the desktop verdict, 54px height budget,
  no ellipsis styling), the expand/collapse round-trip (aria-sync, four
  labelled full-value regions in order, refresh entry, collapse unmounts the
  details), the ≥44px hit boxes and localized aria-labels for toggle, refresh
  and settings, default-collapsed on mount and on Session switch, a
  content-box feedback simulation over root border-box 488–496px (root padding
  must be density-independent and the observed content width must reach a
  fixed point), the German `lastAssembly` short summary (delivered and
  unconfirmed; expanded keeps the full `barLastSummary`; desktop unchanged),
  the 320px German `loadFailed` state (collapsed summary is the short
  `errTitle`, expanded detail and desktop keep the full `loadFailed`), a
  data-driven assertion over all 8 locale JSONs (every collapsed-reachable
  summary — `barNoSession`, `loading`, `errTitle`, the four `barSummary*`
  keys, `barHistoryUnavailable`, `barHistoryCommitted` with a 4-digit section
  count — fits the 143px/two-line budget in the conservative width model),
  and the unchanged full/compact styles. `composerBarAsideValue` gained the
  `short` field on its existing return line (both `04-helpers-a.js` and
  `16-composer-bar.js` keep their line counts, 952 and 1161).

## 26. g-111 — DSH 0.4 line re-declared and workspace environments adapted

`engines.dsh` and `peerDependencies["@deepseek-ai/dsh"]` are both
`>=0.2.3-0 <0.5.0-0` (single source: `package.json`; `index.js`
`DSH_PEER_RANGE_FALLBACK` is byte-equal and asserted by `test/boot.test.mjs`).
The audited interval admits the whole `0.3.x` and `0.4.x` line (prereleases
included; `0.4.0-alpha.1` among them) and refuses the next minor `0.5.0-0`.
NOTES.md §189 records the 0.4.0-alpha.1 plus v0.3.0-rc.1..rc.4 audit.

Workspace store v3 (DSH 0.4.0-alpha.1) removed `Workspace.path`: a
`workspaceRegistry.list()` row now carries `defaultEnvironmentId`, and the
directory is `ctx.workspaceRegistry.environments.mainDirectory(
workspace.defaultEnvironmentId)` (the same value the Host exposes as
`WorkspaceView.path`). `core/workspace-root.js` `workspaceRootOf(row, registry)`
reads that first and falls back to the legacy `workspace.path` row
(0.2.3–0.3.x) — both shapes share one path. `workspaceRootFor`,
`refreshWorkspaces` and `registeredWorkspaceRoots` all call it, so session
assembly, snapshot/overrides reads and writes, export and import root validation
resolve the same directory.

Semantics and residuals:

- the plugin layer belongs to the **default environment's main directory**
  (matching `WorkspaceView.path`); additional directories of a multi-directory
  environment, and any future non-default environment, are not separately
  layered;
- several workspaces may share one main directory (the Host allows it); they
  share that directory's single `.dsh-prompt-setting/overrides.json`;
- a row whose `defaultEnvironmentId` is missing, whose `environments` face (or
  `mainDirectory`) is missing, or whose `mainDirectory(id)` throws is skipped:
  no throw, workspace layer disabled, `layers.workspace.reason` / the
  `workspace-unresolved` write error names the cause, and no other directory is
  guessed, read or written;
- the client half keeps reading `WorkspaceView.path` (still present in 0.4 and
  now the main directory), so it needs no change.

Tests: `test/route.test.mjs` covers a 0.4 row (no `path`) resolving through
`environments.mainDirectory` with a snapshot/overrides read + write round-trip,
a legacy `workspace.path` row alongside an `environments` face, the fail-safe
degradations (missing defaultEnvironmentId / environments / mainDirectory
throws / mainDirectory returns nothing) and "a broken row never borrows another
root"; `test/stage2.test.mjs` covers export/import root validation through
`mainDirectory`. `test/boot.test.mjs` pins `0.4.0-alpha.1` in and `0.5.0-0` out.

## 27. g-112 — DSH 0.4 workspace environments: ordered multi-directory prompt layers

DSH 0.4.0-alpha.1's workspace store v3 lets one Session follow an environment
whose `resources` array is an **ordered** list of local directories. §26 layered
only the default environment's main directory; this section layers every
directory of the environment the Session actually follows.

### 27.1 Source of the directory list

The environment id comes from the Session log's **last** `environment/change`
record. On the live path the Host-only `environment` projection is the normal
reader: `getState('environment')` returning `{value: {id}}` records it, while
`null` is a registered projection's authoritative "no record" and takes the
default path below. `undefined` means the key is not registered, so the reader
falls back to the last committed `environment/change` event — the same
fallback used when an old host's readonlyView has no state reader. A
projection read error is `unavailable`, never a silent default. A record
whose id is not a non-empty string is a named refusal, never a fallback to
another environment. With no record, the owning workspace's
`defaultEnvironmentId` environment is used (the same default-follow rule
`dsh-session-environment` applies).

Cold (persisted, not live) Sessions are covered too: `sessions.get()` only
returns a live Session, so member enumeration also uses the workspace's
`getSessionHeaders()` and reads the persisted `environment` state from
`sessionData.getStatesFromCache(header, ['environment'])`. A cache miss is
**not** "no record": it falls through to `sessionQuery.readSession(sessionId)`
(without making the Session live), whose last `environment/change` event is the
record. A request hydrates only the Session it actually references
(`ensureColdSessionEnvironment`); full-root entry points (export, import,
delete-preset) hydrate every cold member once. Session headers are indexed once
per refresh (`sessionId → header`) so the per-session lookup is O(1). A read
failure (`getStatesFromCache` / `readSession` throws, or a cold Session has no
readable source) is `kind:'unavailable'` with a named reason and never silently
falls back to the default environment. Only a Session whose log really has no
`environment/change` record (`kind:'none'`) falls back.

`workspaceRegistry.environments.get(id).resources` is read in order (the first
resource is the main directory). DSH 0.2.3–0.3.x and the g-111 environment face
have no `get`: `environments.mainDirectory(id)` supplies one directory exactly
as §26 defined, and a row with neither `defaultEnvironmentId` nor an
environments face still falls back to `workspace.path`. Those legacy paths are
byte-for-byte the g-111 results. `workspaceDirectoriesOf(workspace, registry,
environmentId)` in `core/workspace-root.js` is the one resolver; `workspaceRootOf`
keeps the g-111 single-root answer (the primary directory).

### 27.2 Layer order and merge

The order, lowest to highest, is **user layer → `resources` order directories**.
A later directory overrides an earlier one for the same ordinary section name
(and keeps the position the earlier entry held). The reserved 「我的 Prompt」
section is folded through the existing append/replace semantics in that same
order: an `append` at a higher directory stacks after the text derived from
everything below it, a `replace` takes over, `hide` still wins. The
interpolation switch follows the same statedness rule: the last layer that
states a boolean wins, an unstated layer inherits, and no statement is OFF.
`core/overrides.js` `mergeLayerStack(userConfig, workspaceConfigs)` and
`core/interpolate.js` `effectiveInterpolateStack` are these two folds; for one
workspace config they equal `mergeLayers` / `effectiveInterpolate`.

### 27.3 Directory layers in the responses and selecting one

Both read faces list the session environment's **ordered** directory layers:

- `GET /prompt-setting/snapshot` → `layers.workspaceLayers`
- `GET /prompt-setting/overrides` → `workspaceLayers` (top level)

Each entry is `{id, root, path, enabled, reason, overrides, primary}`: `id` is
the directory root (an opaque identifier to the client — it is only ever matched
against this session's resolved list), `root` is the directory, `path` is that
directory's `.dsh-prompt-setting/overrides.json`, `primary` marks `resources[0]`,
and `enabled` / `reason` / `overrides` are the layer's own state. `id` is `null`
for an unusable entry, so a client cannot select it.

The optional **`dir`** request parameter (JSON body or query string; `directory`
is accepted as an alias) selects one of those entries for the request. Without
it the main directory (`resources[0]`) is the selected layer — g-111's default
view. The selection applies uniformly to snapshot, overrides read/write/delete,
history, diff, rollback, interpolate read/write, import and preset apply /
unapply. `snapshot.layers.workspace`, `overrides.workspace`,
`overrides.workspace.path`, `history/diff` layer views and the write target all
describe the selected directory's own file; a write with `dir` writes only that
directory's `overrides.json`. An id that is not in the session's current
directory list is `400 workspace-unresolved` naming the reason and writes
nothing. `dir` is never a path trusted from the client: it must match an id the
Host itself just resolved.

The user layer is untouched by `dir`. The legacy `layers.workspace` view stays
the selected layer's g-111 shape; a client that does not send `dir` and does not
read `workspaceLayers` sees the previous behaviour exactly. `layers.interpolate`
keeps `effective` for the stack and states the selected layer's own flag in
`workspace`; `interpolate`'s read face reports the same.

### 27.4 Failure isolation

Every failure below is reported on the affected entry as `enabled:false` plus a
`reason`, does not throw, does not contribute to assembly, and never guesses,
reads or writes another directory:

- `environments.get(id)` throws, returns no environment, or the environment's
  `resources` is missing/not an array/empty;
- a resource is not an object, has a `kind` other than `"dir"`, or lacks a
  non-empty `path`; a path is not absolute, contains `..` or a control character,
  or names a filesystem root;
- a 0.4 environment directory does not exist, is not a directory, or cannot be
  inspected.

The filesystem check applies only to directories that came from
`environments.get(...).resources`; the legacy `workspace.path` and
`mainDirectory` paths keep the exact g-111 behaviour (a missing config file is
an empty enabled layer). A directory repeated in `resources` (also with a
redundant trailing separator) participates once, at its first position; the
order is otherwise exactly the environment's order. A throwing `get` does not
fall back to the legacy row. `workspaceLayerExports` and
`registeredWorkspaceRoots` cover every environment directory of every listed
workspace (its default environment and any environment a listed Session
records), so export returns those roots, import restores them, and
`presets.applied[].workspaceRoot` validation accepts them. Unregistered roots
remain skipped by import (with the existing `skipped` explanation) and a
malformed root is still `400 invalid-workspace-root`; old export documents keep
importing.

The in-memory layer cache is still keyed by directory root, so two workspaces
sharing one directory see one layer record and one `.dsh-prompt-setting/
overrides.json`. `refreshWorkspaces` loads every directory of each workspace's
default environment plus directories of environments recorded by its Sessions.
The assembly path (`resolvedFor`) reads that cache only via
`sessionWorkspaceLayers(sessionId, {cacheOnly: true})` — CONTRACT §5.5 still
holds: no IO in the waterfall listener.

### 27.5 Client 「查看范围」

When the selected session is on DSH 0.4 and its environment has directory
layers, the「查看范围」picker body lists one selectable option per layer
(`data-region="workspace-directories"`, `data-action="select-workspace-directory"`,
`data-workspace-directory="<id>"`). The option's label is the directory's full
root path (so two directories of one workspace are distinguishable), with the
primary option also marked「主目录 / Main directory」. An unusable layer stays
visible, is disabled, and shows its reason. Selecting an option moves 「我的
Prompt」's write target to the workspace layer and sends `dir=<id>` on the
snapshot / overrides reads, the save, restore-default and interpolate writes;
selecting the primary option returns to the no-`dir` (g-111) requests. The
existing user/workspace layer tabs and the main-directory option keep their
previous behaviour. Drafts are keyed by the selected directory root, and
switching the session scope resets the selection to the main directory. New UI
copy uses three locale keys in all eight dictionaries (`workspaceDirHeading`,
`workspaceDirAria`, `workspaceDirPrimary`). The selected `dir` is forwarded
to the history, diff, rollback and「高级」tab's snapshot / overrides /
`reset=true` / `legacy=true` requests **only when that tab's own workspace
scope** (`historyScopeArg` / `advancedScopeArg`, independent of the page's
「查看范围」session by g-073) names a session of the same workspace as the
page scope that selected the directory (`sameWorkspaceScope`). In that case
the scope's layer list contains it; for another workspace, or a global/user
layer, the request omits `dir` and falls back to that scope's main directory.
`mineDir === null` keeps the old requests byte-identical. The history / diff /
advanced read caches key on the effective directory argument
(`historyDirArg` / `advancedDirArg`), so what is listed and what is rolled
back or reset is the same directory layer. Selecting a different workspace
directory calls `resetHistoryView()`, clearing `historyOffset`, `diffSel`,
`diff`, `previewId` and `historyModal`: a seq or preview chosen against one
file never survives into another.

**The selected directory is visible when the picker is collapsed (g-112
N1).** `scopeName()` — used by the always-visible「查看范围」summary and the
`mine-target` write-target line — appends ` · <full root>` to the session
title whenever `mineDir !== null` (the additional layer), and adds the existing
main-directory marker if that layer is primary; it falls back to the raw id if
the layer list does not describe it. This is the same full-path label the
picker uses, so a fresh session whose title equals the main directory's
basename no longer looks unchanged after switching. `mineDir === null` keeps
the old session-title text byte-identical.

### 27.6 Tests

`test/workspace-directories.test.mjs` covers the pure resolver (order, dedupe,
malformed resources, explicit-vs-default environment, legacy fallbacks,
fail-safe reasons) and the two stack folds. `test/route.test.mjs` covers the
multi-directory snapshot/assembly merge, session-recorded environment selection
(projection and last-event), directed reads/writes with unknown ids refused, the
fail-safe resource matrix, a shared directory across two workspaces,
export/import round-trip and unregistered-root skip. `test/client.test.mjs`
covers the directory options in「查看范围」, the selected option's `dir` query and
the `dir` on the save body. `test/client-source.test.mjs`'s segment table and
the docs' line tables are re-synchronised to the new 27-segment layout (the
`13/14/15` boundaries were shifted to keep every segment ≤1200 lines).

### 27.7 Verification-round rework and remaining residual

The verdict-round rework closed the non-blocking notes from the review:

- **Client `dir` propagation, conditional on the target workspace scope**:
  history, diff and rollback pass the page's `mineDir` to `historyScopeQuery`;
  「高级」passes it to its snapshot / overrides reads and to `reset=true` /
  `legacy=true`. The `dir` is sent only when the target tab's **own** workspace
  scope (`historyScopeArg` / `advancedScopeArg`, g-073) names a session of the
  same workspace as the page scope that selected the directory
  (`sameWorkspaceScope`); otherwise the request omits `dir` and uses that
  scope's main directory. `mineDir === null` leaves every request
  byte-identical to before. The read cache keys (`historyReadRef`,
  `advancedReadRef`) and effect dependencies use the effective directory
  argument, so the list, diff, rollback and reset always name one layer.
- **A directory switch resets the history selection**: selecting another
  workspace directory calls `resetHistoryView()`, clearing `historyOffset`,
  `diffSel`, `diff`, `previewId` and `historyModal` just as a layer / scope
  change does. A seq, offset or preview chosen against one file cannot leak
  into another.
- **Notice root matching**: `observeUserAssembly` passes the session's whole
  `workspaceRoots` collection (from `sessionWorkspaceLayers(..., {cacheOnly:
  true})`) and `assembly-watch`'s `writeFor` matches a root-scoped write against
  any of those roots; a single-root caller keeps its old behaviour.
- **Performance / memory**: `refreshWorkspaces`, `registeredWorkspaceRoots` and
  the cold hydrator build the `sessionId → SessionHeader` index once per refresh
  (`indexSessionHeaders`), so `sessionHeaderFor` is O(1) rather than scanning
  every workspace per session. A normal route hydrates only the Session it
  references; export / import / delete-preset (the full-root entries) hydrate
  all members once. `state.sessionEnvironments` is pruned on every layer
  refresh for removed members and on `session/disposed`; the header index is
  rebuilt (and the disposed entry dropped) so neither map grows forever.
- **Directory dedupe**: `directoryKeyOf` now normalises both separators,
  repeated and trailing separators, `.` segments and a Windows drive-letter's
  case. It remains a **shape** key, not `fs.realpath`/inode identity: symlink
  aliases and case-insensitive-filesystem aliases outside the drive letter are
  not collapsed (DSH stores environment resources as physical paths).
- **Deprecated event reads**: the normal live path reads only
  `readonlyView().getState('environment')`. `snapshotEvents()` / `eventAt()`
  remain only as the fallback for an old host / test double whose readonlyView
  has no state reader. A registered projection returning `null` is
  authoritative and does not re-read the deprecated event stream; returning
  `undefined` means the projection key is not registered, so the reader still
  falls back to the last committed `environment/change` event.
- **Turn start**: `agent/inbox/claimed` still calls `refreshLayers()` before the
  step's `systemPrompt.assemble()`, and the assembly listener itself still does
  no IO (CONTRACT §5.5). A `resources` change is picked up at that next
  claim event or the next handled prompt-setting request, whichever comes first.

**Remaining residual (deliberate)**: the cold fast path trusts a persisted
`environment` projection cache hit without comparing its `asOfSeq` with the log
tail. There is no cheap tail-seq field in the session-list metadata, and
checking would require `sessionQuery.readSession` (the full log read + replay
validation) for every cache hit — the cost this rework removes. A crash window
that leaves the persisted projection one `environment/change` behind may thus
show the previous record until the cache catches up or misses. The cache miss
path (`readSession`) reads the actual last event.

Two pre-existing residuals also remain: the `state.workspaces` layer cache is
not pruned when a workspace directory leaves the registry (only
`state.sessionEnvironments` member records are pruned); and when
`registry.list()` throws, `refreshWorkspaces` returns before re-indexing or
pruning, so the previous header / environment indexes stay in place until a
later successful refresh.

The verdict-rework tests in `test/route.test.mjs` are: `g-112 rework: a write in
session A to an additional directory matches session B next assembly`,
`g-112 rework: a turn-start refresh indexes session headers linearly, not per
session`, `g-112 rework: a request hydrates only its own cold session; export
hydrates every member`, `g-112 rework: session/disposed and member removal drop
cached cold environment records`, `g-112 rework: the live environment
projection uses readonlyView.getState, not the old event readers`, and `g-112
rework: an unregistered environment projection key falls back to the last
committed event`. `test/client.test.mjs` adds `client: g-112 an additional
directory also scopes history, diff, rollback and advanced reset/legacy`,
`client: g-112 a directory is only sent to history/advanced scopes of its own
workspace`, and `client: g-112 switching the workspace directory clears history
and diff selection state`; `test/workspace-directories.test.mjs` adds the shape
dedupe case.

### 27.8 0.4 Web E2E round: probe concurrency and directory visibility

The 0.4 Web E2E round found two issues and both are fixed here:

- **F1 — concurrent snapshots no longer share probe state.** A mount-wide
  `pendingProbe` / `records` pair was overwritten by a second snapshot (or a
  real turn) while the first probe was suspended in `await assemble()`. The
  state is now `state.probeSlots`, a WeakMap keyed by each probe's exact
  `AssembleContext`; `resolvedFor()` and the handler's probe flag / observation
  read only that context's slot, which `probe()` deletes in `finally` on both
  success and failure (§2.4). Two concurrent snapshot requests — including the
  page's post-save pair `?session=…` and `?session=…&dir=…` — each keep their
  own resolved config and observation, so both report their own
  `frozen:false` / `probeCrossCheck:"survived"`; a real turn for the same Agent
  cannot receive a probe section or overwrite a probe observation.
- **N1 — the collapsed scope names the selected directory.** When
  `mineDir !== null`, `scopeName()` appends the selected layer's full root to
  the「查看范围」summary and to the `mine-target` write-target line (plus the
  existing main-directory marker for a primary layer). The expanded picker
  already used the same root label; the collapsed view no longer shows only a
  session title that may equal the main directory's basename. Also recorded in
  §27.5.

`test/route.test.mjs` adds three F1 cases: `g-112 verdict F1: concurrent
snapshots with different dirs each keep their own probe verdict`, `g-112
verdict F1: a real turn interleaved inside a probe cannot overwrite the probe
observation`, and `g-112 verdict F1: a failed probe removes its slot and a
later snapshot is clean`. `test/client.test.mjs` adds `client: g-112 the
collapsed scope and write target name the selected directory layer`.

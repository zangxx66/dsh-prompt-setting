/**
 * The reserved prompt section this plugin owns, and the write policy that
 * protects it (g-014, CONTRACT.md Revision 7).
 *
 * Pure like `core/overrides.js`: constants plus functions over plain data — no
 * `fs`, no `ctx`, no clock, no import of the Host. That is deliberate. The Host
 * process can only be exercised by restarting `dsh web`, so every decision this
 * revision adds (which name may be written, which may be deleted, what a
 * `legacy=true` clear removes, what a document may carry, what an export
 * carries) lives here where `node --test` pins it down offline, and `index.js`
 * stays an adapter.
 *
 * Vocabulary
 * - *reserved name*: {@link CUSTOM_SECTION_NAME}. It is simultaneously the name
 *   of the section the Host half registers with `systemPrompt.section()` and
 *   the name of the one override the write routes accept.
 * - *custom override*: an override whose `name` is the reserved name.
 * - *legacy override*: any override whose `name` is not. Revision 7 freezes
 *   these: they keep working in assembly, but no route creates, updates or
 *   imports one any more (`DELETE ...&legacy=true` is the one route that
 *   removes them).
 *
 * @module dsh-prompt-setting/core/custom
 */

import { CONFIG_VERSION, fail, withInterpolate } from './overrides.js';

/*
 * The reserved section's transition copy lives in its own module (one JSON
 * dictionary per language, plus the Host preference reader); it is re-exported
 * from here so the adapter imports everything about the reserved section from
 * one place, and so `core/host-locale.js` never has to import this module back
 * (no cycle: the section name is passed to it, never read from it).
 */
export { createHostNoticeSource } from './host-locale.js';

/**
 * The one section name this plugin owns, and the one override name every write
 * route accepts.
 *
 * Namespaced deliberately: `systemPrompt.section()` refuses a duplicate name
 * within a layer, and the shipped section names are the unprefixed
 * `harness:*` / `deployment:*` / `tool:*` families (a preset may add its own
 * `preset:*` / `session:*`), so a `prompt-setting:` prefix cannot collide with
 * a section this repository ships.
 */
export const CUSTOM_SECTION_NAME = 'prompt-setting:custom-prompt';

/**
 * The registration order. Strictly greater than every order the shipped
 * package's own placement table defines — its maximum is
 * `DEPLOYMENT_PERSONA_SUFFIX = 10200` (`@deepseek-ai/dsh-system-prompt`,
 * `lib/index.js`, the `SECTION_ORDERS` table at the top of the module; read
 * back from the installed 0.1.7-rc.2 build).
 *
 * The promise this buys is narrow, and stated that way on purpose: **this
 * plugin's section sorts after every section the DSH repository defines.**
 * Another plugin may legitimately register a larger finite order — the
 * platform documents external contributions as free to place themselves
 * anywhere — and when it does, its section sorts after ours. That is not a
 * violated invariant; it is the documented boundary of what an `order` value
 * can promise.
 */
export const CUSTOM_SECTION_ORDER = 1000000;

/** The largest `order` in the shipped placement table (see above). */
export const REPO_MAX_SECTION_ORDER = 10200;

/**
 * The section's interpolation flag. `false` is a safety requirement, not a
 * style choice: the shipped renderer *throws* on a section whose text
 * references a variable that is not registered, is `undefined`, or is written
 * malformed (`CONTRACT.md` §15.3). User text is arbitrary, so a user who typed
 * a single unknown `{{reference}}` would otherwise break every later assembly
 * of the session. With `interpolate: false` the shipped renderer hands the
 * text back byte for byte.
 */
export const CUSTOM_SECTION_INTERPOLATE = false;

/**
 * The text the section is registered with: empty.
 *
 * An empty section survives into `assembly.sections` (so a waterfall listener
 * can see it) but the shipped `renderPrompt` drops it with its
 * `.filter((text) => text.length > 0)` pass, so an unconfigured install
 * contributes exactly nothing to the final prompt. That is the property
 * `CONTRACT.md` §15.2 calls "zero contribution"; it is asserted against the
 * shipped renderer in `test/integration.test.mjs`.
 */
export const CUSTOM_SECTION_TEXT = '';

/**
 * The definition handed to `ctx.systemPrompt.section()`.
 *
 * A fresh object per call: the service keeps the object it is given, and a
 * shared frozen one would be a trap for any future caller that mutates it.
 *
 * DSH 0.3.0 accepts two optional transition notices on a prompt section
 * (`replacement` / `retirement`). They are supplied here through `notices`,
 * never as inline copy: `index.js` passes the mount's
 * `createHostNoticeSource()` reader, and each field is a **getter** so the
 * language is resolved when the host actually reads it — once per assembly for
 * `replacement`, and once when a disposed registration is compared for
 * `retirement`. A language switch therefore reaches a retirement notice that
 * happens afterwards without re-registering anything (CONTRACT §15.11).
 *
 * The `replacement` field carries the **retraction** copy, not the replacement
 * one: with no override resolving, this section's body is always empty (the
 * registration text is empty and the flag is false), so a retraction is the only
 * notice such an assembly can need — and it is the notice a deleted override
 * produces. Once an override resolves, `attachSectionNotice` chooses between
 * both copies from the final text. This keeps the zero-diff identity rule of
 * `CONTRACT.md` §5.3 intact: an untouched assembly already carries the exact
 * value the waterfall would attach, so the attachment returns it unchanged.
 *
 * `notices` is optional so the bare definition stays available to tests and to
 * a future caller that does not want the host defaults replaced; omitting it
 * changes nothing about the four frozen fields.
 * @param notices - a `{notices(name)}` source (e.g. `createHostNoticeSource`'s
 *   value), or undefined for the bare definition.
 * @returns `{name, order, text, interpolate}`, plus enumerable
 *   `replacement` / `retirement` getters when `notices` is supplied.
 */
export function customSection(notices) {
  const section = {
    name: CUSTOM_SECTION_NAME,
    order: CUSTOM_SECTION_ORDER,
    text: CUSTOM_SECTION_TEXT,
    interpolate: CUSTOM_SECTION_INTERPOLATE,
  };
  if (notices === undefined || notices === null || typeof notices.notices !== 'function') return section;
  Object.defineProperties(section, {
    replacement: {
      enumerable: true,
      configurable: true,
      get: () => notices.notices(CUSTOM_SECTION_NAME).retraction,
    },
    retirement: {
      enumerable: true,
      configurable: true,
      get: () => notices.notices(CUSTOM_SECTION_NAME).retirement,
    },
  });
  return section;
}

/**
 * Attach the reserved section's transition notice to one finished assembly.
 *
 * The host decides *when* a notice is needed by comparing the committed text
 * with this assembly's text, but a plugin can only supply one `replacement`
 * string — and 0.3.0-rc.1 uses that same string for both "the instructions
 * changed" and "the instructions became empty" (`src/admission.ts`: the
 * `text.length === 0 ? retraction : replacement` branch runs only when the
 * field is absent). Attaching the right one therefore has to happen here, in
 * the waterfall, where the post-override text is known:
 *
 * - empty (or whitespace-only) text → the **retraction** copy;
 * - non-empty text → the **replacement** copy.
 *
 * The host trims section text before admission, so the emptiness test trims too;
 * a whitespace-only body is a retraction in the host's own comparison. A
 * section that is not present (a `complete: true` collapse happens *after* the
 * waterfall, so it is still present here), or an assembly that is not shaped
 * like one, is returned untouched by identity. Every error path returns the
 * input value: this is rendering copy and must never break an assembly.
 * @param value - the assembly object a waterfall listener is about to return.
 * @param notices - the mount's notice source (`{notices(name)}`).
 * @returns `value` unchanged, or a copy whose reserved section carries the
 *   notice for its own text.
 */
export function attachSectionNotice(value, notices) {
  try {
    if (value === null || typeof value !== 'object' || typeof notices?.notices !== 'function') return value;
    const sections = Array.isArray(value.sections) ? value.sections : null;
    if (sections === null) return value;
    const at = sections.findIndex((section) => section !== null && typeof section === 'object' && section.name === CUSTOM_SECTION_NAME);
    if (at < 0) return value;
    const current = sections[at];
    if (current.retire === true) return value;
    const empty = typeof current.text !== 'string' || current.text.trim().length === 0;
    const texts = notices.notices(CUSTOM_SECTION_NAME);
    const replacement = empty ? texts.retraction : texts.replacement;
    if (typeof replacement !== 'string' || replacement.length === 0) return value;
    if (current.replacement === replacement) return value;
    const next = sections.slice();
    next[at] = { ...current, replacement };
    return { ...value, sections: next };
  } catch {
    return value;
  }
}

/**
 * Whether a name is the reserved one.
 * @param name - any candidate name.
 * @returns whether it is exactly {@link CUSTOM_SECTION_NAME}.
 */
export function isCustomSectionName(name) {
  return name === CUSTOM_SECTION_NAME;
}

/**
 * Read one override list, tolerating any shape.
 * @param overrides - a config's `overrides`, or anything else.
 * @returns a fresh array (empty when the input is not an array).
 */
function listOf(overrides) {
  return Array.isArray(overrides) ? overrides.slice() : [];
}

/**
 * The actions the reserved name accepts on `PUT /prompt-setting/overrides`,
 * in contract order (Revision 36).
 *
 * `replace` (覆盖) and `append` (叠加) are both modes of the *same* single
 * section: the write face stores the word, and `mergeLayers` resolves it
 * (`core/overrides.js`, Revision 36). `hide` stays refused — the panel has no
 * control for it, and a section the user is typing into is not one they mean to
 * remove; a hand-edited `hide` keeps working in assembly (Revision 35).
 */
export const RESERVED_WRITABLE_ACTIONS = Object.freeze(['replace', 'append']);

/**
 * Enforce the write lock for `PUT /prompt-setting/overrides`.
 *
 * Two independent rules, checked in this order and **before anything else the
 * route does** — before the target layer is resolved, before the current config
 * is read, and therefore before any byte could be written:
 *
 * 1. a name that is a non-empty string other than the reserved one is
 *    `403 write-locked`. This is a wall, not a validation error: the name is
 *    perfectly legal, this route simply may not write it any more;
 * 2. the reserved name accepts exactly the actions of
 *    {@link RESERVED_WRITABLE_ACTIONS} — `replace` (Revision 7) and, since
 *    Revision 36, `append`. Anything else, **including an absent or unknown
 *    action**, is `400 unsupported-action`. The action is therefore not
 *    validated by `validateOverride` on this route: `unsupported-action` is the
 *    one code the write face answers for it, which is what makes the narrowing a
 *    two-code policy rather than a soup of field-level errors. (`unknown-action`,
 *    `unexpected-text` and `invalid-order` stay reachable exactly where they
 *    belong — in `validateOverride`, pinned by `test/overrides.test.mjs`;
 *    `missing-text` and `text-too-large` stay reachable through this route too,
 *    because they are about the fields both writing actions use.)
 *
 * Revision 36 adds one more rule for the reserved name alone, after the two
 * above: an `order` field is `400 unexpected-order`. For every other section
 * `order` is *what `append` means* — where to insert the new section — but on
 * the reserved name `append` means「stack after the other layer」, which has no
 * index. Refusing the field here is what keeps a meaningless value out of the
 * stored file instead of persisting one the merge kernel would then drop.
 *
 * A request with no usable `name` at all is *not* a policy question: it is a
 * malformed override, and it is left to `validateOverride` so it still answers
 * `400 missing-name`. A non-string `name` (a number, an object) takes the same
 * path.
 * @param section - the `section` field of the PUT body.
 * @throws {OverrideError} 403 `write-locked`, 400 `unsupported-action`, or 400
 *   `unexpected-order`.
 */
export function assertWritableSection(section) {
  const name = section?.name;
  if (typeof name === 'string' && name.length > 0 && !isCustomSectionName(name)) {
    throw fail(
      'write-locked',
      `${JSON.stringify(name)} is frozen read-only: ${JSON.stringify(CUSTOM_SECTION_NAME)} is the only section this route may write`,
      403,
    );
  }
  if (!isCustomSectionName(name)) return;
  if (!RESERVED_WRITABLE_ACTIONS.includes(section?.action)) {
    throw fail(
      'unsupported-action',
      `${JSON.stringify(CUSTOM_SECTION_NAME)} accepts only the `
      + `${RESERVED_WRITABLE_ACTIONS.map((action) => JSON.stringify(action)).join(' and ')} actions, not `
      + `${section?.action === undefined ? 'an absent action' : JSON.stringify(section.action)}`,
    );
  }
  if (section?.order !== undefined && section?.order !== null) {
    throw fail(
      'unexpected-order',
      `${JSON.stringify(CUSTOM_SECTION_NAME)} must not carry "order": its "append" stacks after the other layer, it does not name a position`,
    );
  }
}

/**
 * Enforce the write lock for the single-name form of
 * `DELETE /prompt-setting/overrides`.
 *
 * A non-reserved name is `403 write-locked`. The check runs **before** the
 * `404 override-not-found` lookup, so "this name is frozen" is never reported
 * as "no such override" — those are different facts and only one of them is
 * true.
 *
 * It is evaluated after the request's own shape checks (`missing-name`,
 * `name-too-long`), which answer `400` for a name this route could not act on
 * under any policy.
 * @param name - the `?name=` value.
 * @throws {OverrideError} 403 `write-locked`.
 */
export function assertDeletableName(name) {
  if (typeof name === 'string' && name.length > 0 && !isCustomSectionName(name)) {
    throw fail(
      'write-locked',
      `${JSON.stringify(name)} is frozen read-only: ${JSON.stringify(CUSTOM_SECTION_NAME)} is the only section this route may delete`,
      403,
    );
  }
}

/**
 * Split one layer's overrides for `DELETE /prompt-setting/overrides&legacy=true`.
 *
 * `legacy=true` is the one write that still touches legacy entries, and it only
 * ever *removes* them: the reserved override survives, the layer's own
 * `enabled`/`version` shape is untouched, and the surviving list keeps file
 * order. The optional `flag` carries the layer's config-level interpolation
 * switch (Revision 9) across the rebuild; a caller that omits it gets the
 * pre-Revision-9 shape, byte for byte.
 * @param overrides - the layer's current override list.
 * @param flag - the layer's `interpolateCustom` value, when it states one.
 * @returns `{kept, removed, next}` where `next` is the config to write (or to
 *   discard when `removed` is empty — a no-op must not touch the file).
 */
export function legacyPlan(overrides, flag) {
  const all = listOf(overrides);
  const removed = all.filter((entry) => !isCustomSectionName(entry?.name));
  const kept = all.filter((entry) => isCustomSectionName(entry?.name));
  return { kept, removed, next: withInterpolate({ version: CONFIG_VERSION, overrides: kept }, flag) };
}

/**
 * Declare the scope of an export: what it carried.
 *
 * Revision 53 replaced the narrowed export with a **full** one, so this
 * function no longer counts what was left behind — nothing is left behind. It
 * still exists, and still on the response, because "a backup states what it
 * holds" is the property that made the field worth having: a reader can tell
 * that a document carries three user overrides, two workspace layers, four
 * presets and the preferences, without parsing the whole body.
 *
 * The keys a pre-Revision-53 reader looked at are kept and are now trivially
 * truthful: `only` is `null` (no section is singled out any more) and every
 * `omitted` count is `0` (nothing is dropped) — including `omitted.total`, so
 * an old client reads「a complete backup」rather than a changed shape.
 *
 * A layer whose config is unusable contributes `0` with its own `reason` on
 * the layer view — `0` means "none readable", not a claim that the file is
 * empty. The same honesty covers the two installation-level documents: a
 * `presets.json` or `preferences.json` this process could not read is reported
 * in `unavailable` and is **not** carried, so a restore never clears a library
 * the export could not see.
 *
 * g-074 R1 adds `omittedApplied`: an `applied` record whose `workspaceRoot` is
 * not a workspace **this profile registers** is not carried either. It could
 * not be restored here (the import route refuses such a document, §11.7), so
 * carrying it would produce a backup this plugin's own reader rejects — the
 * 「导得出去、导不回来」 shape this revision exists to remove. The count is
 * declared rather than the record being dropped silently.
 * @param inputs - `{layers, workspaceLayers, presets, preferences, unavailable, omittedApplied}`.
 * @param layerNames - the layers this export covers, in order.
 * @returns the `exportScope` fragment.
 */
export function exportScope(inputs = {}, layerNames = []) {
  const counts = {};
  const omitted = {};
  for (const name of layerNames) {
    const list = listOf(inputs.layers?.[name]?.overrides);
    counts[name] = list.length;
    omitted[name] = 0;
  }
  omitted.total = 0;
  const workspaceLayers = Array.isArray(inputs.workspaceLayers) ? inputs.workspaceLayers : [];
  const presets = inputs.presets ?? null;
  return {
    full: true,
    only: null,
    layers: counts,
    workspaces: workspaceLayers.length,
    presets: Array.isArray(presets?.presets) ? presets.presets.length : 0,
    preferences: inputs.preferences !== null && inputs.preferences !== undefined,
    // How many `applied` records were left out because their workspace is not
    // registered here (0 in every ordinary installation).
    omittedApplied: Number.isInteger(inputs.omittedApplied) && inputs.omittedApplied > 0 ? inputs.omittedApplied : 0,
    omitted,
    unavailable: {
      presets: inputs.unavailable?.presets ?? null,
      preferences: inputs.unavailable?.preferences ?? null,
    },
  };
}

/*
 * Revision 53 (g-074) removed `assertImportableDocument` from this module.
 *
 * It was the import write lock: `403 write-locked` for any document carrying a
 * frozen name. The lock and the narrowed export were two halves of one design
 * —「导出只带 reserved，所以导入也只收 reserved」— and the owner's requirement
 * (2026-10-16) retired both: a backup must carry everything and must be
 * restorable. What replaces it is **not** "no checks": `parseExport`
 * (`core/transfer.js`) validates the schema, the version, the layer-name
 * whitelist, every override field, every workspace root (absolute path, no
 * `..`, not a volume root) and the preset / preference documents, and
 * `index.js` refuses a workspace root the Host does not register — all of it
 * before a single byte is staged (§11.1, §11.7, §15.7).
 *
 * The write locks that remain are the ones that were never about backups:
 * `PUT`/single-name `DELETE` still refuse a non-reserved name
 * ({@link assertWritableSection}, {@link assertDeletableName}).
 */

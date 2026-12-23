/**
 * Pure override kernel for `dsh-prompt-setting`.
 *
 * Everything in this module is a pure function over plain data: no `fs`, no
 * `ctx`, no clock, no process state. That is deliberate — the Host process can
 * only be exercised by restarting it, so all of the interesting logic lives
 * here where `node --test` can pin it down directly, and `index.js` stays a
 * thin adapter around these functions.
 *
 * Vocabulary
 * - *section*: one `{name, text, interpolate?}` entry of the pre-waterfall
 *   `PromptAssembly.sections`. The Host service sorts these before the
 *   waterfall, so array ORDER is the canonical order; `order` is never
 *   invented here.
 * - *override*: one `{name, action, text?, order?}` record persisted by the
 *   user, where `action` is `replace` | `hide` | `append`.
 * - *resolved config*: the merged, layer-tagged override list (`mergeLayers`)
 *   that the assembly handler actually applies.
 *
 * @module dsh-prompt-setting/core/overrides
 */

import { CUSTOM_SECTION_NAME } from './custom.js';

/** The only accepted `action` values, in contract order. */
export const ACTIONS = Object.freeze(['replace', 'hide', 'append']);
/** The only accepted `layer` values. `workspace` wins over `user` on a name clash. */
export const LAYERS = Object.freeze(['user', 'workspace']);
/** Upper bound on an override `name`, in UTF-16 code units. */
export const MAX_NAME_LENGTH = 200;
/** Upper bound on an override `text`, in UTF-8 bytes (200 KiB). */
export const MAX_TEXT_BYTES = 200 * 1024;
/** The persisted config schema version. A different version disables the layer. */
export const CONFIG_VERSION = 1;
/**
 * Where an `effective` entry came from. The pre-waterfall registered sections
 * and the final result legitimately differ, because another plugin may add or
 * remove sections in its own `system-prompt/assemble` listener; this is how the
 * browser tells those apart instead of reading them as an override or a fault.
 * - `registered` — the name was in the pre-waterfall sections;
 * - `appended` — this plugin's own `append` override introduced it;
 * - `downstream-added` — neither of the above: it entered the result after the
 *   waterfall, contributed by another listener;
 * - `unmatched-override` — an override whose target exists neither in the
 *   registered sections nor in the result.
 */
export const ORIGINS = Object.freeze(['registered', 'appended', 'downstream-added', 'unmatched-override']);

/** Rejected in section names: C0/C1 controls, DEL, and the Unicode line separators. */
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;
/**
 * The prompt-variable name grammar the Host renderer enforces (`VARIABLE_NAME`
 * in `@deepseek-ai/dsh-system-prompt/lib/index.js`). Exported so the write-side
 * validator in `core/interpolate.js` uses the very same expression instead of a
 * hand-typed copy (Revision 9).
 */
export const VARIABLE_NAME = /^[a-z][a-z0-9_]*$/;
/**
 * Matches one complete `{{name}}` group at the scan position. Byte-for-byte the
 * Host's `GROUP_AT`, so "does this text throw?" is decided by the same grammar
 * the renderer will apply.
 */
export const VARIABLE_GROUP = /^\{\{([^{}]*)\}\}/;
/**
 * The config key that carries「我的 Prompt」's interpolation switch (Revision 9).
 *
 * It is a **config-level** field, not an override field, and it is **absent by
 * default**: a config written by any earlier revision reloads unchanged and the
 * absent key reads as `false` (the switch is off). That is what keeps every
 * pre-Revision-9 assertion and every existing `overrides.json` byte-compatible.
 */
export const INTERPOLATE_FLAG = 'interpolateCustom';
/**
 * Revision 36 (g-058): the separator two **stacked** reserved texts are joined
 * with — one blank line, i.e. the same `"\n\n"` the shipped renderer puts
 * between two sections. Exported so the host, the contract's examples and the
 * tests all name the one literal instead of each typing their own.
 */
export const RESERVED_STACK_SEPARATOR = '\n\n';
const encoder = new TextEncoder();

/**
 * A rejected input. Carries the machine-readable `code` and the HTTP `status`
 * the route should answer with, so the route layer never re-derives either.
 */
export class OverrideError extends Error {
  /**
   * @param code - stable machine-readable error code.
   * @param message - human-readable, safe to return to the browser.
   * @param status - the HTTP status this error should answer with.
   */
  constructor(code, message, status = 400) {
    super(message);
    this.name = 'OverrideError';
    this.code = code;
    this.status = status;
  }
}

/**
 * Build an {@link OverrideError}.
 * @param code - stable machine-readable error code.
 * @param message - human-readable message.
 * @param status - HTTP status to answer with.
 * @returns the error, ready to throw.
 */
export function fail(code, message, status = 400) {
  return new OverrideError(code, message, status);
}

/**
 * The empty, valid config — the shape a missing or absent layer resolves to.
 * @returns a fresh empty config.
 */
export function emptyConfig() {
  return { version: CONFIG_VERSION, overrides: [] };
}

/**
 * Normalize and validate one override record (a config-file entry or a `PUT`
 * body's `section`). Unknown extra keys are dropped rather than persisted.
 * @param raw - the candidate record.
 * @returns the normalized `{name, action, text?, order?}`.
 * @throws {OverrideError} with a stable `code` for every rejection.
 */
export function validateOverride(raw) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw fail('invalid-override', 'an override must be a JSON object');
  }
  const name = raw.name;
  if (typeof name !== 'string' || name.length === 0) {
    throw fail('missing-name', 'an override requires a non-empty string "name"');
  }
  if (name.length > MAX_NAME_LENGTH) {
    throw fail('name-too-long', `"name" exceeds ${MAX_NAME_LENGTH} characters`);
  }
  if (CONTROL_CHARACTERS.test(name)) {
    throw fail('invalid-name', '"name" must not contain control characters');
  }
  const action = raw.action;
  if (typeof action !== 'string' || !ACTIONS.includes(action)) {
    throw fail('unknown-action', `"action" must be one of ${ACTIONS.join(', ')}`);
  }

  let text;
  if (action === 'hide') {
    if (raw.text !== undefined && raw.text !== null) {
      throw fail('unexpected-text', 'a "hide" override must not carry "text"');
    }
  } else {
    if (typeof raw.text !== 'string') {
      throw fail('missing-text', `a "${action}" override requires a string "text"`);
    }
    if (encoder.encode(raw.text).length > MAX_TEXT_BYTES) {
      throw fail('text-too-large', `"text" exceeds ${MAX_TEXT_BYTES} UTF-8 bytes`, 413);
    }
    text = raw.text;
  }

  let order;
  if (raw.order !== undefined && raw.order !== null) {
    if (action !== 'append') {
      throw fail('unexpected-order', `a "${action}" override must not carry "order"`);
    }
    if (!Number.isInteger(raw.order) || raw.order < 0) {
      throw fail('invalid-order', '"order" must be a non-negative integer (a target index)');
    }
    order = raw.order;
  }

  return {
    name,
    action,
    ...(text === undefined ? {} : { text }),
    ...(order === undefined ? {} : { order }),
  };
}

/**
 * Validate the optional interpolation switch field.
 *
 * `undefined` and `null` both mean "this layer does not state a preference",
 * which is distinct from the boolean `false` ("this layer states OFF"): the
 * layers are merged on that difference, so the distinction has to survive the
 * round trip. Anything else is a rejected config — a string `"false"` would
 * otherwise read as truthy, which is exactly the class of bug that turns a
 * safety switch into a bomb.
 * @param raw - the `interpolateCustom` field, or anything else.
 * @returns the boolean, or `undefined` when the layer states no preference.
 * @throws {OverrideError} for a present but non-boolean value.
 */
export function validateInterpolateFlag(raw) {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'boolean') {
    throw fail('invalid-interpolate-flag', `"${INTERPOLATE_FLAG}" must be a boolean when present`);
  }
  return raw;
}

/**
 * Read one config's stated interpolation preference.
 * @param config - a validated config, or anything else.
 * @returns the boolean, or `undefined` when the config states none.
 */
export function interpolateFlagOf(config) {
  const value = config?.[INTERPOLATE_FLAG];
  return typeof value === 'boolean' ? value : undefined;
}

/**
 * Carry one config's stated interpolation preference onto a rebuilt config.
 *
 * The switch lives at config level while every mutation helper
 * ({@link upsertOverride}, `removeOverride`, `legacyPlan`) rebuilds the
 * `{version, overrides}` pair. Without this the flag would be silently dropped
 * by the next override save — the switch would flip itself off.
 * @param config - the rebuilt config.
 * @param flag - the boolean to carry, or `undefined`/`null` for none.
 * @returns a config that keeps the flag when there is one.
 */
export function withInterpolate(config, flag) {
  if (typeof flag !== 'boolean') return config;
  return { ...config, [INTERPOLATE_FLAG]: flag };
}

/**
 * Validate a whole persisted config document.
 * @param raw - the parsed JSON value.
 * @returns the normalized `{version, overrides}`, plus `interpolateCustom` when
 *   the document states one.
 * @throws {OverrideError} when the document is not a valid config.
 */
export function validateConfig(raw) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw fail('invalid-config', 'a config file must contain a JSON object');
  }
  if (raw.version !== undefined && raw.version !== CONFIG_VERSION) {
    throw fail('unsupported-version', `unsupported config version ${JSON.stringify(raw.version)}`);
  }
  const flag = validateInterpolateFlag(raw[INTERPOLATE_FLAG]);
  if (raw.overrides === undefined) return withInterpolate(emptyConfig(), flag);
  if (!Array.isArray(raw.overrides)) {
    throw fail('invalid-config', '"overrides" must be an array');
  }
  const seen = new Set();
  const overrides = raw.overrides.map((entry) => {
    const override = validateOverride(entry);
    if (seen.has(override.name)) {
      throw fail('duplicate-name', `duplicate override for section ${JSON.stringify(override.name)}`);
    }
    seen.add(override.name);
    return override;
  });
  return withInterpolate({ version: CONFIG_VERSION, overrides }, flag);
}

/**
 * Merge the two layers into the list the assembly handler applies.
 *
 * Precedence: a workspace override wins over a user override for the same
 * section name and keeps the user entry's position, so a layer switch never
 * reshuffles the list. Workspace-only entries are appended in file order.
 *
 * The interpolation switch (Revision 9) merges on the same rule, and on
 * *statedness* rather than truthiness: a workspace layer that states a boolean
 * wins, otherwise the user layer's stated boolean applies, otherwise the merged
 * config states nothing at all (which reads as OFF). A workspace layer that
 * states nothing therefore inherits the user layer instead of silently turning
 * the switch off.
 *
 * The reserved「我的 Prompt」section merges on statedness too (Revision 35):
 * a layer whose `replace` carries no text at all (`""`, only whitespace, `null`,
 * `undefined`, a missing `text` field) counts as *that layer stating nothing*
 * for this one section, so the other layer's non-empty text survives instead of
 * being blanked. Only the reserved section name is treated that way; every
 * other section keeps the older "a text, however short, is a decision"
 * semantics, which is what lets an empty `text` still blank a section on
 * purpose.
 *
 * Revision 36 (g-058) adds the **stack** mode to that one section, and the rule
 * is symmetrical with Revision 35 rather than layered on top of it: for the
 * reserved name an `append` **from a layer** means *this layer's text goes
 * after the other layer's text*, not "insert a new section" (the `append`
 * meaning every other section keeps). The two layers are therefore resolved
 * into **one** entry right here — a `replace` whose text is the lower layer's
 * text, one blank line, this layer's text — so the rest of the pipeline still
 * sees a single reserved section and the generic name-clash loop below is never
 * consulted for it. See {@link resolveReservedSection}.
 *
 * An `append` layer whose text is blank states nothing, exactly like a blank
 * `replace` (§Revision 35): stacking nothing would otherwise turn "this layer
 * has no text" into an extra blank line.
 * @param userConfig - the user layer (already validated), or null.
 * @param workspaceConfig - the workspace layer (already validated), or null.
 * @returns `{version, overrides}` where every entry carries its `layer`, plus
 *   `interpolateCustom` when either layer states one.
 */
export function mergeLayers(userConfig, workspaceConfig) {
  const user = toOverrides(userConfig, 'user');
  const workspace = toOverrides(workspaceConfig, 'workspace');
  // The reserved section is resolved from both layers at once (Revision 36), so
  // the stack has both texts to work with. It keeps the position the generic
  // loop below would have given it — the user layer's own slot when that layer
  // declares one, the end otherwise — so a layer switch still never reshuffles
  // the list.
  const reserved = resolveReservedSection(
    user.find((entry) => entry.name === CUSTOM_SECTION_NAME) ?? null,
    workspace.find((entry) => entry.name === CUSTOM_SECTION_NAME) ?? null,
  );
  const merged = [];
  let placed = false;
  for (const entry of user) {
    if (entry.name === CUSTOM_SECTION_NAME) {
      if (reserved !== null) {
        merged.push(reserved);
        placed = true;
      }
      continue;
    }
    merged.push(entry);
  }
  for (const entry of workspace) {
    if (entry.name === CUSTOM_SECTION_NAME) continue;
    const at = merged.findIndex((candidate) => candidate.name === entry.name);
    if (at === -1) merged.push(entry);
    else merged[at] = entry;
  }
  if (reserved !== null && !placed) merged.push(reserved);
  const stated = interpolateFlagOf(workspaceConfig) ?? interpolateFlagOf(userConfig);
  return withInterpolate({ version: CONFIG_VERSION, overrides: merged }, stated);
}

/**
 * Merge the user layer with an **ordered stack** of workspace directory layers.
 *
 * g-112: a DSH 0.4 environment carries several local directories, and each one
 * can hold its own `.dsh-prompt-setting/overrides.json`. The order is the
 * environment's `resources` order: a later directory overrides an earlier one
 * for the same ordinary section name, exactly like a workspace layer overrides
 * the user layer. The reserved「我的 Prompt」section is folded layer by layer
 * through {@link resolveReservedSection}, so `append` keeps stacking above the
 * text derived so far and `replace` takes over; the fold's first step is the
 * user layer.
 *
 * With no (or one) workspace config this is byte-for-byte {@link mergeLayers};
 * it exists as a separate function so the two-layer entry point and every
 * existing caller keep their exact contract.
 * @param userConfig - the user layer (already validated), or null.
 * @param workspaceConfigs - the workspace directory configs, lowest first.
 * @returns `{version, overrides}` exactly shaped like {@link mergeLayers}'s.
 */
export function mergeLayerStack(userConfig, workspaceConfigs) {
  const configs = Array.isArray(workspaceConfigs) ? workspaceConfigs : [];
  const user = toOverrides(userConfig, 'user');
  let reserved = user.find((entry) => entry.name === CUSTOM_SECTION_NAME) ?? null;
  const merged = [];
  let reservedSlot = null;
  for (const entry of user) {
    if (entry.name === CUSTOM_SECTION_NAME) {
      reservedSlot = merged.length;
      continue;
    }
    merged.push(entry);
  }
  let stated = interpolateFlagOf(userConfig);
  for (const config of configs) {
    const layer = toOverrides(config, 'workspace');
    for (const entry of layer) {
      if (entry.name === CUSTOM_SECTION_NAME) {
        reserved = resolveReservedSection(reserved, entry);
        continue;
      }
      const at = merged.findIndex((candidate) => candidate.name === entry.name);
      if (at === -1) merged.push(entry);
      else merged[at] = entry;
    }
    const flag = interpolateFlagOf(config);
    if (flag !== undefined) stated = flag;
  }
  if (reserved !== null && reserved.action === 'append') {
    // Nothing above this layer stated a reserved entry: an append with no
    // lower text to stack after is the plain replacement it always was.
    reserved = { name: CUSTOM_SECTION_NAME, action: 'replace', text: reserved.text, layer: reserved.layer };
  }
  if (reserved !== null) {
    if (reservedSlot !== null) merged.splice(reservedSlot, 0, reserved);
    else merged.push(reserved);
  }
  return withInterpolate({ version: CONFIG_VERSION, overrides: merged }, stated);
}

/**
 * Resolve the reserved「我的 Prompt」section across the two layers (Revision 36).
 *
 * The vocabulary is the point. For the reserved name only, `action` says what a
 * layer does with the **other** layer's text, not what the pipeline does with a
 * section:
 *
 * - `replace` (覆盖) — this layer's text is the section's text; the other layer
 *   does not contribute. Unchanged behaviour, and still the default;
 * - `append` (叠加) — this layer's text is stacked after the other layer's; both
 *   reach the prompt. The write face stores the word `append`, and this function
 *   is where it is translated into the single `replace` the assembly applies.
 *
 * Which layer is "the other" is fixed by §5.2 and never by who asked: the user
 * layer is the lower one and the workspace layer the upper one. So a workspace
 * `append` stacks after the user text, and a user `append` has nothing under it
 * — it is flattened to `replace`, which is what "no lower layer" means.
 *
 * A `hide` in the upper layer still wins outright (it is an explicit
 * declaration, Revision 35), and a `hide` in the lower layer contributes no text
 * to a stack rather than blocking it: hiding a section that the same request
 * stacks text onto would contradict the request.
 * @param userEntry - the user layer's reserved entry, or null.
 * @param workspaceEntry - the workspace layer's reserved entry, or null.
 * @returns the one resolved `{name, action: 'replace'|'hide', text?, layer}`
 *   entry, or null when neither layer states anything.
 */
function resolveReservedSection(userEntry, workspaceEntry) {
  if (userEntry === null) return workspaceEntry === null ? null : flattened(workspaceEntry);
  if (workspaceEntry === null) return flattened(userEntry);
  // The upper layer wins unless it explicitly asks to stack.
  if (workspaceEntry.action !== 'append') return workspaceEntry;
  const under = stackableTextOf(userEntry);
  const text = under === '' ? workspaceEntry.text : `${under}${RESERVED_STACK_SEPARATOR}${workspaceEntry.text}`;
  return { name: CUSTOM_SECTION_NAME, action: 'replace', text, layer: workspaceEntry.layer };
}

/**
 * Reduce a reserved entry that is alone in its stack to the action the assembly
 * reads.
 *
 * An `append` with nothing beneath it is a `replace`: there is no lower text to
 * go after. `order` is dropped rather than carried, because a stack position is
 * not a target index — the write face refuses the field for the reserved name
 * (`core/custom.js`), and a hand-edited one may not smuggle it into the
 * resolved list.
 * @param entry - the entry that survives.
 * @returns a `replace` entry, or the entry unchanged when it already is one.
 */
function flattened(entry) {
  if (entry.action !== 'append') return entry;
  return { name: entry.name, action: 'replace', text: entry.text, layer: entry.layer };
}

/**
 * The text one layer contributes as the **lower** half of a stack.
 *
 * `hide` contributes nothing — it declares the section out of the prompt, and
 * there is no text to stack onto — but it does not veto the other layer's
 * `append`, because the request being honoured is the upper layer's. A blank
 * text is nothing too, the same 口径 Revision 35 uses for statedness.
 * @param entry - the lower layer's reserved entry (never null here).
 * @returns the lower text, or `''` when the layer contributes none.
 */
function stackableTextOf(entry) {
  if (entry.action === 'hide') return '';
  const text = entry.text;
  return typeof text === 'string' && text.trim() !== '' ? text : '';
}

/**
 * Tag one layer's validated overrides with their layer name.
 *
 * Revision 35: a reserved-section entry that states no text is dropped right
 * here, before any cross-layer comparison can see it, so it can neither win a
 * name clash nor count as a workspace-only entry. Dropping it at the per-layer
 * step (rather than inside the merge loop) is what makes a layer-emptiness rule
 * behave identically whether one layer or both are present.
 * @param config - the validated layer config, or null.
 * @param layer - the layer name to tag with.
 * @returns the layer-tagged override list (a fresh array).
 */
function toOverrides(config, layer) {
  const list = Array.isArray(config?.overrides) ? config.overrides : [];
  return list
    .filter((override) => !statesNoReservedText(override))
    .map((override) => ({ ...override, layer }));
}

/**
 * Whether an entry states *nothing* for the reserved「我的 Prompt」section.
 *
 * The判定口径 (Revision 35, widened by Revision 36) is deliberately narrow,
 * because it changes what the assembly applies:
 * - the name must be exactly {@link CUSTOM_SECTION_NAME};
 * - the action must be `replace` or `append`. `hide` is an *explicit*
 *   declaration ("take the section out of the prompt") and carries no `text`
 *   field by validation, so treating its missing text as emptiness would
 *   silently undo an explicit hide — it is never dropped here;
 * - the text must be `null` / `undefined` / a missing field, or a string that
 *   is empty after `String(text).trim()`, so `"   "` and `"\n\t"` are emptiness
 *   too and cannot blank a layer by accident.
 *
 * Revision 36 extends the rule to `append` for this one section because
 * `append` on the reserved name means「stack after the other layer」(see
 * {@link resolveReservedSection}): an `append` with no text would otherwise
 * contribute an empty half plus a separator — a blank line the user never asked
 * for. Every other name keeps the older semantics untouched.
 *
 * A non-empty text is a decision even for the reserved section, so this is the
 * ONLY rule that may drop an entry; nothing else about `mergeLayers` changes.
 * @param override - a validated override record (untagged).
 * @returns whether the entry must be read as "this layer states nothing".
 */
function statesNoReservedText(override) {
  if (override?.name !== CUSTOM_SECTION_NAME) return false;
  if (override.action !== 'replace' && override.action !== 'append') return false;
  const text = override.text;
  if (text === undefined || text === null) return true;
  return typeof text === 'string' && text.trim() === '';
}

/**
 * Compare two section lists by name, text and interpolation flag.
 * @param left - first list.
 * @param right - second list.
 * @returns whether the two lists render identically.
 */
export function sameSections(left, right) {
  const a = Array.isArray(left) ? left : [];
  const b = Array.isArray(right) ? right : [];
  if (a.length !== b.length) return false;
  for (let index = 0; index < a.length; index += 1) {
    if (a[index]?.name !== b[index]?.name) return false;
    if (a[index]?.text !== b[index]?.text) return false;
    if ((a[index]?.interpolate === false) !== (b[index]?.interpolate === false)) return false;
  }
  return true;
}

/**
 * The numeric `order` an appended section receives at one target index.
 *
 * 0.2.3 re-sorts the waterfall result by `order` (`comparePromptSections`) and
 * persists it as a number, so an append without one is not a cosmetic gap: the
 * section would sort unpredictably and could disappear from the projection
 * schema on reload. The value is derived from the neighbours the caller asked to
 * sit between — midpoint when both exist, one step outside when only one does —
 * and falls back to the index itself for a legacy list whose entries carry no
 * `order`. Always a finite number, never `undefined`.
 * @param sections - the list the new entry is about to enter.
 * @param index - the insertion index in `[0, sections.length]`.
 * @returns a finite `order` for the new entry.
 */
export function appendedOrderAt(sections, index) {
  const list = Array.isArray(sections) ? sections : [];
  const before = index > 0 ? list[index - 1] : undefined;
  const after = index < list.length ? list[index] : undefined;
  const beforeOrder = Number.isFinite(before?.order) ? before.order : undefined;
  const afterOrder = Number.isFinite(after?.order) ? after.order : undefined;
  if (beforeOrder !== undefined && afterOrder !== undefined) {
    if (afterOrder > beforeOrder) return (beforeOrder + afterOrder) / 2;
    return beforeOrder + 0.5;
  }
  if (beforeOrder !== undefined) return beforeOrder + 0.5;
  if (afterOrder !== undefined) return afterOrder - 0.5;
  return index;
}

/**
 * Apply the resolved override list to a section list.
 *
 * Returns the INPUT array by identity when nothing changed, which is what lets
 * the assembly handler hand the untouched assembly straight back (the
 * "no overrides ⇒ byte-identical assembly" guarantee).
 *
 * Per-action semantics:
 * - `replace` rewrites the matching section's text in place; a name that is
 *   not registered is reported as `section-not-present` and changes nothing.
 * - `hide` clears the matching section's body (`text: ''`) instead of removing
 *   it: 0.2.3 retracts committed instructions only through an empty body, and
 *   omitting a source does not retract it. Reported as `section-not-present`
 *   when the name is not registered.
 * - `append` inserts `{name, text, order}` at `order` (a target index, clamped to
 *   `[0, length]`) or at the end when `order` is absent; the new section always
 *   gets a finite numeric `order` derived from its neighbours. An `append` whose
 *   name is already registered is reported as `name-already-present` and
 *   changes nothing, because two sections may not share a name.
 * @param sections - the pre-waterfall section list.
 * @param resolved - the merged override list from {@link mergeLayers}.
 * @returns `{sections, changed, report}`.
 */
export function applyOverrides(sections, resolved) {
  const input = Array.isArray(sections) ? sections : [];
  const overrides = Array.isArray(resolved?.overrides) ? resolved.overrides : [];
  const applied = [];
  const skipped = [];
  if (overrides.length === 0) return { sections: input, changed: false, report: { applied, skipped } };

  const output = input.slice();
  for (const override of overrides) {
    const at = output.findIndex((section) => section?.name === override.name);
    if (override.action === 'replace') {
      if (at === -1) {
        skipped.push(skipOf(override, 'section-not-present', `no section named ${JSON.stringify(override.name)} is registered`));
        continue;
      }
      output[at] = { ...output[at], text: override.text };
      applied.push(appliedOf(override));
    } else if (override.action === 'hide') {
      if (at === -1) {
        skipped.push(skipOf(override, 'section-not-present', `no section named ${JSON.stringify(override.name)} is registered`));
        continue;
      }
      // 0.2.3 admission model: omitting a section does NOT retract its previously
      // committed instructions. The only retraction the service understands is an
      // empty body, which it turns into the source-associated retirement notice.
      output[at] = { ...output[at], text: '' };
      applied.push(appliedOf(override));
    } else {
      if (at !== -1) {
        skipped.push(skipOf(override, 'name-already-present', `section ${JSON.stringify(override.name)} is already registered`));
        continue;
      }
      const index = override.order === undefined
        ? output.length
        : Math.max(0, Math.min(override.order, output.length));
      output.splice(index, 0, {
        name: override.name,
        text: override.text,
        // `AssembledSection.order` is required by 0.2.3: it is the sort key the
        // service applies after the waterfall and the field the projection/cache
        // schema stores as a number. Leaving it undefined would make
        // `a.order - b.order` NaN and drop it on JSON serialization.
        order: appendedOrderAt(output, index),
      });
      applied.push(appliedOf(override));
    }
  }

  const changed = !sameSections(input, output);
  return { sections: changed ? output : input, changed, report: { applied, skipped } };
}

/**
 * Build one `report.applied` entry.
 * @param override - the override that took effect.
 * @returns the report entry.
 */
function appliedOf(override) {
  return { name: override.name, action: override.action, layer: override.layer ?? null };
}

/**
 * Build one `report.skipped` entry.
 * @param override - the override that could not take effect.
 * @param code - why it was skipped.
 * @param message - human-readable explanation.
 * @returns the report entry.
 */
function skipOf(override, code, message) {
  return { name: override.name, action: override.action, layer: override.layer ?? null, code, message };
}

/**
 * The section name the frozen probe appends.
 *
 * Frozen detection cannot rely on the user having configured an override: a
 * scope whose only registered section is itself `complete` returns exactly what
 * it was given for ANY real config, so the collapse is invisible. Appending a
 * section that no real config would contain makes the collapse observable —
 * if the probe section is missing from the result, the scope's whole `sections`
 * array was replaced after the waterfall.
 */
export const PROBE_SECTION_NAME = '__dsh-prompt-setting-probe__';
/**
 * The probe section's text; never rendered, only observed. */
const PROBE_SECTION_TEXT = 'dsh-prompt-setting assemble probe';
/** Shared verdict for a scope nothing froze. */
const NO_FREEZE = Object.freeze({ frozen: false, frozenSection: null, frozenReason: null });

/**
 * The config used by the frozen probe: one append of {@link PROBE_SECTION_NAME}.
 * @returns a resolved-config-shaped object with a single `user`-layer append.
 */
export function probeConfig() {
  return {
    version: CONFIG_VERSION,
    overrides: [{ name: PROBE_SECTION_NAME, action: 'append', text: PROBE_SECTION_TEXT, layer: 'user' }],
  };
}

/**
 * The names of the sections one assembly marks `complete`.
 *
 * 0.2.3 exposes `complete` on every assembled section (`AssembledSection`), so
 * the frozen verdict no longer has to be inferred from a probe's survival — the
 * field is the direct evidence. The service refuses more than one *registered*
 * complete section before the waterfall, but a later listener may add one, and
 * then the result can carry several: that is a distinct error state, not a
 * normal freeze, and it is reported as such.
 * @param sections - one assembly's section list (post-waterfall).
 * @returns the complete section names, in list order.
 */
export function completeSectionsOf(sections) {
  return (Array.isArray(sections) ? sections : [])
    .filter((section) => section !== null && typeof section === 'object' && section.complete === true)
    .map((section) => section.name);
}

/**
 * Detect the independent "more than one complete section" error state.
 * @param sections - one assembly's section list (post-waterfall).
 * @returns `{multiple, names}`; `multiple` is true for two or more.
 */
export function detectMultipleComplete(sections) {
  const names = completeSectionsOf(sections);
  return { multiple: names.length > 1, names };
}

/**
 * Decide whether the assembled scope is frozen.
 *
 * THE signal is now the service's own answer: an effective `complete: true`
 * section means the scope was collapsed onto it after the waterfall, so no
 * plugin edit can take effect. The probe is kept as a **cross-check**, not as
 * the verdict: this plugin's appended probe section survives exactly when no
 * complete section is active, and the returned `probeCrossCheck` states whether
 * the two observations agree (`survived` / `removed` / `not-probed`).
 *
 * Three branches:
 * - one effective complete section ⇒ frozen on it (the pre-0.2.3 wording is kept
 *   for the snapshot's existing reader);
 * - two or more ⇒ the independent multiple-complete error state (`multipleComplete`);
 * - none ⇒ the probe survives (`frozen: false`), or it was removed after the
 *   waterfall for a reason this function does not claim to be `complete`.
 *
 * Nothing compares section counts or the whole list against the registered
 * sections except in the degenerate case where the probe name is already taken
 * and no marker is available.
 * @param probes - `{registered, probe}`: the pre-waterfall sections and the
 *   frozen probe's assembled result.
 * @returns `{frozen, frozenSection, frozenReason, completeSections, multipleComplete, probeCrossCheck}`.
 */
export function detectFrozen({ registered, probe }) {
  const list = Array.isArray(probe) ? probe : [];
  const complete = completeSectionsOf(list);
  const survived = list.some((section) => section?.name === PROBE_SECTION_NAME);
  const probeAttempt = applyOverrides(registered, probeConfig());
  const probeCrossCheck = probeAttempt.changed ? (survived ? 'survived' : 'removed') : 'not-probed';
  if (complete.length > 1) {
    return {
      frozen: true,
      frozenSection: null,
      frozenReason: `multiple complete prompt sections are active: ${complete.map((name) => JSON.stringify(name)).join(', ')}`,
      completeSections: complete,
      multipleComplete: true,
      probeCrossCheck,
    };
  }
  if (complete.length === 1) {
    return {
      frozen: true,
      frozenSection: complete[0],
      frozenReason: `the assembly was replaced by a single complete section ${JSON.stringify(complete[0])}`,
      completeSections: complete,
      multipleComplete: false,
      probeCrossCheck,
    };
  }
  if (probeAttempt.changed) {
    if (survived) return NO_FREEZE;
    const collapsed = list.length === 1;
    return {
      frozen: true,
      frozenSection: collapsed ? list[0].name : null,
      frozenReason: collapsed
        ? `the assembly was replaced by a single complete section ${JSON.stringify(list[0].name)}`
        : "this plugin's appended probe section was removed after the waterfall, so the assembled sections are not the ones this plugin returned",
      completeSections: [],
      multipleComplete: false,
      probeCrossCheck,
    };
  }
  // Degenerate: a registered section already owns the probe name, so the marker
  // cannot be used. Fall back to comparing the two observations.
  if (!sameSections(registered, probe)) {
    return {
      frozen: true,
      frozenSection: list.length === 1 ? list[0].name : null,
      frozenReason: 'the assembled sections differ from the registered sections even with no override applied',
      completeSections: [],
      multipleComplete: false,
      probeCrossCheck,
    };
  }
  return NO_FREEZE;
}

/**
 * Map each registered section to its `complete` flag.
 *
 * The assembled result's own `complete` field is authoritative when present. A
 * section the result dropped is `false` unless it is the frozen section named by
 * {@link detectFrozen}; anything the result cannot prove stays `"unknown"`
 * rather than being guessed.
 * @param registered - the registered sections (pre-waterfall).
 * @param probe - the frozen probe's assembled result.
 * @param frozen - the {@link detectFrozen} verdict.
 * @param frozenSection - the section named by that verdict.
 * @returns a `Map<name, true|false|"unknown">`.
 */
export function completeFlags(registered, probe, frozen, frozenSection) {
  const flags = new Map();
  const list = Array.isArray(registered) ? registered : [];
  const byName = new Map(
    (Array.isArray(probe) ? probe : [])
      .filter((section) => section !== null && typeof section === 'object')
      .map((section) => [section.name, section]),
  );
  for (const section of list) {
    const hit = byName.get(section.name);
    if (hit !== undefined && typeof hit.complete === 'boolean') {
      flags.set(section.name, hit.complete);
    } else if (frozen === true && frozenSection === section.name) {
      flags.set(section.name, true);
    } else if (hit !== undefined) {
      flags.set(section.name, false);
    } else {
      // Frozen with no name to blame is the only shape that proves nothing.
      flags.set(section.name, frozen === true && frozenSection === null ? 'unknown' : false);
    }
  }
  return flags;
}

/**
 * Project the registered sections into the snapshot's `base` view.
 * @param registered - the registered sections (pre-waterfall), in canonical order.
 * @param flags - the {@link completeFlags} map.
 * @returns `[{name, index, text, complete}]`.
 */
export function buildBase(registered, flags) {
  const list = Array.isArray(registered) ? registered : [];
  return list.map((section, index) => ({
    name: section.name,
    index,
    text: section.text,
    complete: flags.get(section.name) ?? 'unknown',
  }));
}

/**
 * Project the assembled result plus the override intent into the snapshot's
 * `effective` view — one entry per rendered section, then one entry per
 * registered section or override that produced no rendered section.
 *
 * `index` is the entry's position in the RENDERED array. An entry with
 * `index: null` is not in the rendered prompt at all (a successful `hide`, a
 * name that was never registered, a section the pipeline dropped, or an
 * `append` that was discarded); its `text` is the suppressed original where one
 * exists, otherwise `""`.
 *
 * `origin` says where the entry came from, which is what lets the browser tell
 * a section this plugin can edit from one another plugin contributed during the
 * waterfall — see {@link ORIGINS}.
 * @param view - the projection inputs.
 * @returns the `effective` array.
 */
export function buildEffective({ base, after, resolved, report, frozen, frozenReason }) {
  const rendered = Array.isArray(after) ? after : [];
  const overrides = Array.isArray(resolved?.overrides) ? resolved.overrides : [];
  const byName = new Map(overrides.map((override) => [override.name, override]));
  const baseByName = new Map((Array.isArray(base) ? base : []).map((entry) => [entry.name, entry]));
  const skippedByName = new Map((report?.skipped ?? []).map((entry) => [entry.name, entry]));
  /** Where a name in the result came from. */
  const originOf = (name) => {
    if (baseByName.has(name)) return 'registered';
    return byName.get(name)?.action === 'append' ? 'appended' : 'downstream-added';
  };
  const seen = new Set();
  const out = [];

  rendered.forEach((section, index) => {
    seen.add(section.name);
    const override = byName.get(section.name);
    if (override === undefined) {
      out.push({
        name: section.name,
        index,
        text: section.text,
        origin: originOf(section.name),
        applied: false,
        overridable: !frozen,
        reason: frozen ? frozenReason : null,
        overrideLayer: null,
        action: null,
      });
      return;
    }
    const entry = {
      name: section.name,
      index,
      text: section.text,
      origin: originOf(section.name),
      applied: false,
      overridable: true,
      reason: null,
      overrideLayer: override.layer ?? null,
      action: override.action,
    };
    if (override.action === 'replace') {
      entry.applied = section.text === override.text;
      if (!entry.applied) {
        entry.overridable = false;
        entry.reason = frozen
          ? frozenReason
          : (baseByName.has(section.name) && section.text === baseByName.get(section.name).text
            ? 'the section text was restored to its pre-waterfall value'
            : 'the section text differs from both the registered text and the requested text');
      }
    } else if (override.action === 'hide') {
      // 0.2.3 retracts instructions with an empty body, not with omission: a
      // hidden section therefore stays in the list with `text: ''`, and that is
      // what "the hide took effect" now looks like.
      entry.applied = section.text === '';
      if (!entry.applied) {
        entry.overridable = false;
        entry.reason = frozen ? frozenReason : 'the section text was not cleared by the hide request';
      }
    } else {
      entry.applied = section.text === override.text;
      if (!entry.applied) {
        entry.overridable = false;
        entry.reason = frozen ? frozenReason : 'the appended text was replaced further down the assembly pipeline';
      }
    }
    out.push(entry);
  });

  // A registered section that the assembled result dropped without an override
  // asking for it (a frozen scope collapses to its complete section, or another
  // listener removed it) is still reported, so the loss is visible rather than
  // an unexplained absence.
  for (const entry of Array.isArray(base) ? base : []) {
    if (seen.has(entry.name) || byName.has(entry.name)) continue;
    out.push({
      name: entry.name,
      index: null,
      text: entry.text,
      origin: 'registered',
      applied: false,
      overridable: false,
      reason: frozen ? frozenReason : 'the section is not present in the assembled result',
      overrideLayer: null,
      action: null,
    });
  }

  for (const override of overrides) {
    if (seen.has(override.name)) continue;
    const baseEntry = baseByName.get(override.name);
    const skipped = skippedByName.get(override.name);
    let reason = null;
    let overridable = !frozen;
    let applied = false;
    if (override.action === 'hide' && skipped === undefined) {
      // The hide took effect: the section is gone from the result, which is
      // exactly what was asked for.
      applied = true;
    } else if (baseEntry !== undefined) {
      // It WAS registered but is absent from the result: report the loss, not
      // the (inaccurate) "no such section is registered".
      overridable = false;
      reason = 'the section was removed from the assembled result';
    } else if (skipped !== undefined) {
      reason = skipped.message;
      overridable = false;
    } else if (override.action === 'replace') {
      overridable = false;
      reason = `no section named ${JSON.stringify(override.name)} is registered`;
    } else {
      overridable = false;
      reason = 'the appended section is not present in the assembled result';
    }
    out.push({
      name: override.name,
      index: null,
      text: override.action === 'hide' ? (baseEntry?.text ?? '') : '',
      origin: baseEntry !== undefined ? 'registered' : 'unmatched-override',
      applied,
      overridable,
      reason,
      overrideLayer: override.layer ?? null,
      action: override.action,
    });
  }

  return out;
}

/**
 * Render a section list the way the Host renders the prompt: interpolate each
 * section, drop empty ones, join the rest with a blank line.
 *
 * Deliberate difference from the shipped `renderPrompt`: an unresolved
 * `{{reference}}` is left LITERAL here instead of throwing. The snapshot is a
 * read-only view and must never fail because of provider text, and this module
 * may not import the shipped renderer (it is not resolvable from a linked
 * plugin package).
 *
 * A reference is unresolved when the variable is absent, or present with an
 * `undefined`/`null` value — which really happens: the shipped renderer
 * documents that a provider may return `undefined`, and a probe context without
 * an agent leaves agent-scoped providers valueless. Rendering `String(undefined)`
 * would put a bare `undefined` into the "full prompt" the UI shows, i.e. a
 * prompt that never existed. Instead the reference stays literal and its name is
 * reported, so the browser can say the value had no context.
 *
 * **The consequence of an unresolved reference depends on its section**, and the
 * two outcomes are not comparable, so they are collected separately:
 * - a section that interpolates (`interpolate !== false`) makes the shipped
 *   renderer **throw** on that reference — the real assembly of that session
 *   fails every turn, its prompt cannot be built at all;
 * - a section that does not interpolate (`interpolate === false`, e.g. this
 *   plugin's own reserved section) is handed to the model verbatim, so the
 *   literal braces in the preview **are** the real prompt.
 * Only the first kind can go into `unresolved`: that field's meaning ("this is
 * why the real prompt is not what you see") and its value are unchanged.
 * @param sections - the sections to render.
 * @param variables - the assembly's resolved variable values.
 * @returns `{text, resolved, unresolved, literal}` where `unresolved` is the
 *   sorted, deduplicated inner text of every reference left literal in a section
 *   that interpolates (the references that make the real assembly throw), and
 *   `literal` is the same for references in sections that do not interpolate
 *   (those reach the model exactly as written).
 */
export function renderSections(sections, variables) {
  const list = Array.isArray(sections) ? sections : [];
  const values = variables !== null && typeof variables === 'object' ? variables : {};
  const unresolved = new Set();
  const literal = new Set();
  const text = list
    .map((section) => {
      if (section?.interpolate === false) {
        const raw = String(section.text);
        collectUnresolved(raw, values, literal);
        return raw;
      }
      return interpolate(String(section?.text ?? ''), values, unresolved);
    })
    .filter((part) => part.length > 0)
    .join('\n\n');
  return { text, resolved: unresolved.size === 0, unresolved: [...unresolved].sort(), literal: [...literal].sort() };
}

/**
 * Look up one reference name in the assembly's variables.
 * @param name - the reference's inner text.
 * @param variables - the resolved variable values.
 * @returns the value, or `undefined` when the name is malformed, absent, or
 *   carries no usable value (`undefined`/`null`).
 */
function lookup(name, variables) {
  const value = VARIABLE_NAME.test(name) && Object.hasOwn(variables, name) ? variables[name] : undefined;
  return value === undefined || value === null ? undefined : value;
}

/**
 * Record every reference in `text` that has no usable value, without changing
 * the text. Used for sections the Host never interpolates: their braces reach
 * the model as written, so nothing is substituted — but a reference with no
 * value is still worth naming, because the preview then shows a placeholder the
 * reader may mistake for a resolved value.
 * @param text - the raw section text.
 * @param variables - the resolved variable values.
 * @param sink - collector for the names with no usable value.
 */
function collectUnresolved(text, variables, sink) {
  let cursor = 0;
  for (let open = text.indexOf('{{'); open >= 0; open = text.indexOf('{{', cursor)) {
    const group = VARIABLE_GROUP.exec(text.slice(open));
    if (group === null) {
      // A lone `{{` with no closing group is prose here too.
      cursor = open + 2;
      continue;
    }
    const name = group[0].slice(2, -2);
    if (lookup(name, variables) === undefined) sink.add(name);
    cursor = open + group[0].length;
  }
}

/**
 * Substitute every well-formed `{{name}}` whose value is usable, and record
 * every reference left literal.
 *
 * Revision 9 tightened one branch: a `{{` that no group matches **and** that has
 * a later `}}` is a malformed reference, which the shipped renderer throws on —
 * so it is reported as throwing instead of being called prose. It is recorded
 * with the same 16-character excerpt the Host's own message quotes. A `{{` with
 * no later `}}` stays prose, exactly as the shipped renderer treats it, and a
 * substituted value is never scanned again (only the input is walked).
 * @param text - the raw section text.
 * @param variables - the resolved variable values.
 * @param unresolved - collector for the names left literal.
 * @returns the text with usable references substituted and the rest literal.
 */
function interpolate(text, variables, unresolved) {
  let result = '';
  let cursor = 0;
  for (let open = text.indexOf('{{'); open >= 0; open = text.indexOf('{{', cursor)) {
    const group = VARIABLE_GROUP.exec(text.slice(open));
    if (group === null) {
      // A lone `{{` with no later `}}` is prose, exactly as the shipped renderer
      // treats it — not an unresolved reference. With a later `}}` it is
      // malformed, and the shipped renderer throws.
      if (text.indexOf('}}', open + 2) >= 0) unresolved.add(text.slice(open, open + 16));
      result += text.slice(cursor, open + 2);
      cursor = open + 2;
      continue;
    }
    const name = group[0].slice(2, -2);
    const value = lookup(name, variables);
    if (value === undefined) {
      unresolved.add(name);
      result += text.slice(cursor, open + group[0].length);
      cursor = open + group[0].length;
      continue;
    }
    result += text.slice(cursor, open) + String(value);
    cursor = open + group[0].length;
  }
  return result + text.slice(cursor);
}

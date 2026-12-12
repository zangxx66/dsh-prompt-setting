/**
 * The reserved section's transition notices, resolved from the Host's own
 * language preference (g-106, DSH 0.3.0-rc.1).
 *
 * DSH 0.3.0 introduced per-source incremental admission for the system prompt:
 * an admitted section whose text changes is followed by a host-authored
 * *replacement notice*, an admitted section whose text becomes empty by a
 * *retraction notice*, and a disposed registration by a *retirement notice*
 * (`@deepseek-ai/dsh-system-prompt`, `src/admission.ts` + `src/index.ts`). The
 * package's defaults are English sentences naming the section:
 *
 * - `The following replaces the earlier instructions from <name>.`
 * - `The earlier instructions from <name> no longer apply.`
 *
 * A plugin that registers a section may supply `replacement` / `retirement`,
 * but the host picks *which* of those defaults applies at admission time — it
 * cannot tell a replacement from a retraction through one field. This module is
 * the single source of the copy; `core/custom.js` turns it into the section
 * definition and the waterfall attachment, and `index.js` is the adapter that
 * hands in the Host services.
 *
 * ## Where the language comes from (measured on 0.3.0-rc.1)
 *
 * 1. There is **no** host-side `locale` service. Only the browser context
 *    provides `locale` (`@deepseek-ai/dsh-client-locale/lib/client.js`,
 *    `ctx.provide('locale', locale)`); `ctx.get('locale')` on the Host side is
 *    undefined and would be a fabricated answer.
 * 2. The browser languages (`navigator.languages`) never reach the Host. They
 *    seed the *client* runtime only.
 * 3. What the Host does have is the **persisted preference**: the same package's
 *    Host half (`lib/index.js`) registers a settings namespace named `locale`
 *    with one field, `preference` (`LOCALE_SETTINGS_NAMESPACE` /
 *    `LOCALE_PREFERENCE_FIELD`), and the browser writes the user's choice into
 *    it through `settings.update()`.
 *
 * Therefore the one host-observable, non-fabricated source is
 * `ctx.get('settings').describe()` → the row whose `ns` is `locale` → its
 * `value.preference`. This is the same read other profile plugins use for
 * their own settings rows, and it is what `localePreferenceOf()` below does.
 * The browser half's own fallback chain ends at `en` (`FALLBACK_LOCALE = 'en'`),
 * so absence/login-time silence cannot be resolved here and is treated as the
 * declared fallback instead of a guess.
 *
 * ## Declared fallback rule
 *
 * `zh` and `en` are shipped (`locale/host/<language>.json`); the six other
 * interface languages the Host carries (`ja es fr de ru pt`) have **no** host
 * dictionary and fall back to **`en`**, deliberately:
 *
 * - `en` is the Host's own default for these notices, so an English user sees
 *   byte-identical sentences to a profile without this plugin;
 * - `en` is the browser locale runtime's last resort (`FALLBACK_LOCALE`);
 * - falling back to `zh` would put Chinese text in front of a German or Russian
 *   user, the exact confusion this revision removes.
 *
 * An unknown or malformed preference, a missing `settings` service, a throwing
 * `describe()`, and a non-string `preference` all take the same `en` fallback.
 * Nothing here throws: a notice is rendering copy, and copy must never break an
 * assembly (fail-open, `CONTRACT.md` §15.11).
 *
 * @module dsh-prompt-setting/core/host-locale
 */

import en from '../locale/host/en.json' with { type: 'json' };
import zh from '../locale/host/zh.json' with { type: 'json' };

/**
 * The host notice dictionaries, keyed by base language id.
 *
 * Only the two dictionaries that exist are listed; a language absent from this
 * map is what "the six other languages fall back" means, and the fallback is
 * applied by {@link hostLanguageOf}, never by a missing key at lookup time.
 */
export const HOST_NOTICE_DICTIONARIES = Object.freeze({ en, zh });

/** The language every missing/unknown/unresolvable preference falls back to. */
export const HOST_NOTICE_FALLBACK = 'en';

/** The three notice kinds in one place; also the dictionaries' key names. */
export const HOST_NOTICE_KINDS = Object.freeze(['replacement', 'retraction', 'retirement']);

/** The settings namespace owned by `@deepseek-ai/dsh-client-locale`'s host half. */
export const LOCALE_SETTINGS_NAMESPACE = 'locale';

/** The field of that namespace that carries the user's language choice. */
export const LOCALE_PREFERENCE_FIELD = 'preference';

/** The placeholder the dictionaries use for the section name. */
export const HOST_NOTICE_NAME_PLACEHOLDER = '{name}';

/** A BCP 47-style base tag (`zh`, `en`, `pt-BR`). */
const BASE_TAG = /^[a-z]{2,8}$/u;

/** A full BCP 47-style tag, the shape the Host's locale setting accepts. */
const LANGUAGE_TAG = /^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/u;

/**
 * Read one language preference out of the Host settings service.
 *
 * The shape read is the one `@deepseek-ai/dsh-settings`'s `describe()` returns:
 * one descriptor per configurable plugin entry, `{ns, value, ...}`, where `ns`
 * is the entry id (`locale` for the bundled locale plugin) and `value` is the
 * projected form value. Only `preference` is read.
 *
 * Every failure returns `null` instead of throwing: a Host without the settings
 * service, a settings service that is not ready yet, a profile whose locale
 * entry is absent (a stripped profile, an older DSH), a throwing `describe()`,
 * a non-array result, a malformed row, or a non-string field. `null` is the
 * caller's "use the declared fallback" signal.
 * @param settings - the value of `ctx.get('settings')`, or anything else.
 * @returns the persisted preference string, or `null`.
 */
export function localePreferenceOf(settings) {
  try {
    if (settings === null || typeof settings !== 'object' || typeof settings.describe !== 'function') return null;
    const rows = settings.describe();
    if (!Array.isArray(rows)) return null;
    const row = rows.find((candidate) => candidate !== null && typeof candidate === 'object' && candidate.ns === LOCALE_SETTINGS_NAMESPACE);
    const value = row?.value;
    if (value === null || typeof value !== 'object') return null;
    const preference = value[LOCALE_PREFERENCE_FIELD];
    return typeof preference === 'string' ? preference : null;
  } catch {
    return null;
  }
}

/**
 * The base language a preference resolves to, with the declared fallback.
 *
 * `zh-CN` / `zh-Hans` → `zh` (the dictionaries are per base language, and the
 * client runtime does the same primary-subtag match). A tag that is not a
 * dictionary language — including one that is malformed, empty, or not a string
 * at all — resolves to {@link HOST_NOTICE_FALLBACK}. This function never
 * throws, so an unknown language can never fail a registration or an assembly.
 * @param preference - a persisted preference, or anything else.
 * @returns `'zh'`, `'en'` (the fallback), or another key of the dictionary map.
 */
export function hostLanguageOf(preference) {
  if (typeof preference !== 'string' || !LANGUAGE_TAG.test(preference.trim())) return HOST_NOTICE_FALLBACK;
  const primary = preference.trim().split('-')[0].toLowerCase();
  if (!BASE_TAG.test(primary)) return HOST_NOTICE_FALLBACK;
  return Object.hasOwn(HOST_NOTICE_DICTIONARIES, primary) ? primary : HOST_NOTICE_FALLBACK;
}

/**
 * One notice text for one language, with the section name substituted.
 *
 * The lookup is `language` → dictionary → key. A dictionary or key missing at
 * runtime (a foreign build, a corrupted file) yields `''`, which the host reads
 * as "no notice supplied" and replaces with its own default: the degradation is
 * a notice in the host language, never an empty/garbled string and never a
 * throw. A non-string `name` is rendered as the empty string.
 * @param kind - one of {@link HOST_NOTICE_KINDS}.
 * @param language - a base language id (`hostLanguageOf` output preferred).
 * @param name - the section name the notice names.
 * @returns the notice text, or `''` when the copy is unavailable.
 */
export function noticeTextOf(kind, language, name) {
  const dictionary = HOST_NOTICE_DICTIONARIES[language] ?? HOST_NOTICE_DICTIONARIES[HOST_NOTICE_FALLBACK];
  const template = dictionary?.[kind];
  if (typeof template !== 'string' || template.length === 0) return '';
  return template.split(HOST_NOTICE_NAME_PLACEHOLDER).join(typeof name === 'string' ? name : '');
}

/**
 * The three notice texts for one language and one section name.
 * @param language - a base language id.
 * @param name - the section name.
 * @returns `{replacement, retraction, retirement}`; values may be `''` only for
 *   a corrupt dictionary (see {@link noticeTextOf}).
 */
export function hostNoticesFor(language, name) {
  return {
    replacement: noticeTextOf('replacement', language, name),
    retraction: noticeTextOf('retraction', language, name),
    retirement: noticeTextOf('retirement', language, name),
  };
}

/**
 * Build this mount's notice source: language resolution plus the three texts.
 *
 * Deliberately **uncached**: `notices()` re-reads the preference on every call,
 * one `settings.describe()` per assembly. That is the price of a language
 * change reaching a notice that is rendered *now* (including a retirement
 * notice produced after the user switched the interface language, which is read
 * when the disposed registration is compared — see `core/custom.js`); a cached
 * language would silently keep the old copy until a remount. `describe()` is a
 * synchronous read this profile already performs for its own settings rows, and
 * a failure inside it degrades to {@link HOST_NOTICE_FALLBACK}.
 *
 * `getSettings` is a thunk because the Host service registry is lazy: a plugin
 * mounted before `settings` activates must not capture `undefined` forever.
 * @param getSettings - returns the Host settings service (or undefined).
 * @returns `{language(), notices(name)}`, both fail-open.
 */
export function createHostNoticeSource(getSettings) {
  const language = () => {
    let settings;
    try {
      settings = typeof getSettings === 'function' ? getSettings() : undefined;
    } catch {
      settings = undefined;
    }
    return hostLanguageOf(localePreferenceOf(settings));
  };
  return Object.freeze({
    /** @returns the base language id this mount currently resolves to. */
    language,
    /** @returns the three notice texts for `name` in that language. */
    notices: (name) => hostNoticesFor(language(), name),
  });
}

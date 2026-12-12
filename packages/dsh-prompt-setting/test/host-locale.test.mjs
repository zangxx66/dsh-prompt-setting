/**
 * Host-side notice copy for the reserved section (g-106, DSH 0.3.0-rc.1).
 *
 * These are pure assertions: the dictionaries, the language resolution rule, the
 * settings read, the section getters and the waterfall attachment are all
 * functions over plain data, so the four behavioural branches the task names —
 * replacement / retraction / retirement / fallback — are pinned here without a
 * Host. The real-Host half (a real `SystemPrompt`, real admission, the actual
 * `system/message` notice blocks) lives in `test/integration.test.mjs`.
 *
 * The route/help side of the same contract is documented in `CONTRACT.md`
 * §15.11 and §22.7; this file is the executable half.
 *
 * Run: `node --test test/`
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  CUSTOM_SECTION_NAME,
  attachSectionNotice,
  customSection,
} from '../core/custom.js';
import {
  HOST_NOTICE_DICTIONARIES,
  HOST_NOTICE_FALLBACK,
  HOST_NOTICE_KINDS,
  HOST_NOTICE_NAME_PLACEHOLDER,
  LOCALE_PREFERENCE_FIELD,
  LOCALE_SETTINGS_NAMESPACE,
  createHostNoticeSource,
  hostLanguageOf,
  hostNoticesFor,
  localePreferenceOf,
  noticeTextOf,
} from '../core/host-locale.js';

/** The eight interface languages the Host carries (client-locale 0.3.0-rc.1). */
const HOST_LANGUAGES = ['zh', 'en', 'ja', 'es', 'fr', 'de', 'ru', 'pt'];

/** A settings-service double exposing one descriptor. */
function settingsWith(preference, ns = LOCALE_SETTINGS_NAMESPACE) {
  return { describe: () => [{ ns, value: { preference } }] };
}

/** The English host default templates, retyped so the dictionary is checked against them. */
const EN_DEFAULTS = Object.freeze({
  replacement: 'The following replaces the earlier instructions from {name}.',
  retraction: 'The earlier instructions from {name} no longer apply.',
  retirement: 'The earlier instructions from {name} no longer apply.',
});

/** One English notice, already substituted for the reserved section. */
function enNotice(kind) {
  return noticeTextOf(kind, 'en', CUSTOM_SECTION_NAME);
}

test('host-locale: zh and en ship every notice; the other six Host languages are absent and fall back', () => {
  assert.deepEqual(Object.keys(HOST_NOTICE_DICTIONARIES), ['en', 'zh']);
  assert.equal(HOST_NOTICE_FALLBACK, 'en');
  assert.deepEqual([...HOST_NOTICE_KINDS], ['replacement', 'retraction', 'retirement']);
  for (const language of ['en', 'zh']) {
    const dictionary = HOST_NOTICE_DICTIONARIES[language];
    assert.deepEqual(Object.keys(dictionary), [...HOST_NOTICE_KINDS], `${language}: the three notice keys`);
    for (const kind of HOST_NOTICE_KINDS) {
      assert.equal(typeof dictionary[kind], 'string', `${language}.${kind} is a string`);
      assert.ok(dictionary[kind].trim().length > 0, `${language}.${kind} is non-empty`);
      assert.ok(dictionary[kind].includes(HOST_NOTICE_NAME_PLACEHOLDER), `${language}.${kind} names the section`);
    }
  }
  // English is byte-identical to the Host's own defaults, so an English user
  // cannot tell this plugin supplied the copy (CONTRACT §15.11).
  assert.deepEqual(HOST_NOTICE_DICTIONARIES.en, EN_DEFAULTS);
  // Chinese is the point of the revision: it must actually be Chinese.
  for (const kind of HOST_NOTICE_KINDS) assert.match(HOST_NOTICE_DICTIONARIES.zh[kind], /[\u3400-\u9fff]/u);
  // The six other host languages are not "translated by accident": they are
  // absent, which is what the declared fallback rule covers.
  for (const language of HOST_LANGUAGES) {
    if (language === 'zh' || language === 'en') continue;
    assert.equal(Object.hasOwn(HOST_NOTICE_DICTIONARIES, language), false, `${language} has no host dictionary`);
  }
});

test('host-locale: a preference resolves to its base language, and everything unresolvable is en', () => {
  for (const preference of ['zh', 'zh-CN', 'zh-Hans', 'ZH', ' zh ']) {
    assert.equal(hostLanguageOf(preference), 'zh', `${JSON.stringify(preference)} → zh`);
  }
  for (const preference of ['en', 'en-US', 'en-GB']) assert.equal(hostLanguageOf(preference), 'en');
  // The six shipped-but-host-copy-less languages fall back explicitly.
  for (const preference of ['ja', 'ja-JP', 'es', 'fr', 'de', 'ru', 'pt', 'pt-BR']) {
    assert.equal(hostLanguageOf(preference), 'en', `${preference} → the declared fallback`);
  }
  // Unknown, malformed, empty and non-string preferences take the same path.
  for (const preference of ['it', 'zh_CN', 'zh--CN', '12', '', '   ', null, undefined, 42, true, {}, [], () => 'zh']) {
    assert.equal(hostLanguageOf(preference), 'en', `${String(preference)} → en`);
  }
});

test('host-locale: the preference is read from the settings descriptor named "locale"', () => {
  assert.equal(LOCALE_SETTINGS_NAMESPACE, 'locale');
  assert.equal(LOCALE_PREFERENCE_FIELD, 'preference');
  assert.equal(localePreferenceOf(settingsWith('zh')), 'zh');
  // A different namespace is not this plugin's business, and the raw tag is
  // returned (normalization is `hostLanguageOf`'s job, one step later).
  assert.equal(localePreferenceOf(settingsWith('zh-CN')), 'zh-CN');
  assert.equal(localePreferenceOf(settingsWith('zh', 'ui-theme')), null);
  assert.equal(localePreferenceOf({ describe: () => [{ ns: 'locale', value: { preference: 42 } }] }), null);
  assert.equal(localePreferenceOf({ describe: () => [{ ns: 'locale', value: {} }] }), null);
  assert.equal(localePreferenceOf({ describe: () => [{ ns: 'locale', value: null }] }), null);
  assert.equal(localePreferenceOf({ describe: () => [{ ns: 'locale' }] }), null);
  assert.equal(localePreferenceOf({ describe: () => null }), null);
  // Fail-open: no service, wrong shape, or a throwing read all answer null.
  for (const settings of [null, undefined, 'settings', {}, { describe: 'nope' }, { describe: () => [] }]) {
    assert.equal(localePreferenceOf(settings), null, JSON.stringify(settings));
  }
  assert.equal(localePreferenceOf({ describe: () => { throw new Error('not ready'); } }), null);
});

test('host-locale: notice text substitutes the section name and degrades to no notice', () => {
  const text = noticeTextOf('replacement', 'zh', CUSTOM_SECTION_NAME);
  assert.match(text, /以下内容将替换/);
  assert.ok(text.includes(CUSTOM_SECTION_NAME), 'the section name is attributed');
  assert.equal(text.includes(HOST_NOTICE_NAME_PLACEHOLDER), false, 'no placeholder survives');
  // A missing dictionary language falls back to en, not to an empty string.
  assert.equal(noticeTextOf('replacement', 'ja', 'x'), noticeTextOf('replacement', 'en', 'x'));
  // Unknown kind / non-string name are safe, never template artifacts.
  assert.equal(noticeTextOf('unknown', 'zh', 'x'), '');
  assert.equal(noticeTextOf('replacement', 'zh', 42), noticeTextOf('replacement', 'zh', ''));
  const notices = hostNoticesFor('zh', CUSTOM_SECTION_NAME);
  assert.deepEqual(Object.keys(notices), [...HOST_NOTICE_KINDS]);
  for (const kind of HOST_NOTICE_KINDS) assert.equal(typeof notices[kind], 'string');
  assert.deepEqual(hostNoticesFor('ja', CUSTOM_SECTION_NAME), hostNoticesFor('en', CUSTOM_SECTION_NAME));
});

test('host-locale: the source follows the Live preference on every read, and fails open', () => {
  let preference = 'zh';
  const source = createHostNoticeSource(() => settingsWith(preference));
  assert.equal(source.language(), 'zh');
  assert.equal(source.notices(CUSTOM_SECTION_NAME).replacement, hostNoticesFor('zh', CUSTOM_SECTION_NAME).replacement);
  // No caching: a language switch reaches the very next read (this is what makes
  // a retirement notice rendered after the switch come out in the new language).
  preference = 'en';
  assert.equal(source.language(), 'en');
  assert.equal(source.notices(CUSTOM_SECTION_NAME).retraction, enNotice('retraction'));
  preference = undefined;
  assert.equal(source.language(), 'en', 'an unset preference is the declared fallback');
  // A throwing service thunk, a throwing settings service, or no thunk at all.
  const brokenThunk = createHostNoticeSource(() => { throw new Error('registry closed'); });
  assert.equal(brokenThunk.language(), 'en');
  assert.equal(brokenThunk.notices(CUSTOM_SECTION_NAME).retirement, enNotice('retirement'));
  const brokenSettings = createHostNoticeSource(() => ({ describe: () => { throw new Error('boom'); } }));
  assert.equal(brokenSettings.language(), 'en');
  assert.equal(createHostNoticeSource().language(), 'en');
  assert.equal(createHostNoticeSource('not a function').language(), 'en');
});

test('custom: customSection() stays the bare definition; with a source it carries Live notice getters', () => {
  // Back-compat: the four frozen fields, nothing else, when no source is given.
  assert.deepEqual(customSection(), {
    name: CUSTOM_SECTION_NAME,
    order: 1000000,
    text: '',
    interpolate: false,
  });
  assert.deepEqual(Object.keys(customSection()).sort(), ['interpolate', 'name', 'order', 'text']);

  let preference = 'zh';
  const source = createHostNoticeSource(() => settingsWith(preference));
  const section = customSection(source);
  // The two notice fields are enumerable (the host reads them like data)…
  assert.deepEqual(Object.keys(section).sort(), ['interpolate', 'name', 'order', 'replacement', 'retirement', 'text']);
  // …and the registration's `replacement` is the retraction copy, because with
  // no override this section's body is always empty: the waterfall replaces it
  // with the matching copy once the final text is known (CONTRACT §15.11).
  assert.equal(section.replacement, hostNoticesFor('zh', CUSTOM_SECTION_NAME).retraction);
  assert.equal(section.retirement, hostNoticesFor('zh', CUSTOM_SECTION_NAME).retirement);
  // …but they are getters, so the value is resolved when the host reads it. The
  // same registration object therefore follows a language switch, which is the
  // property a retirement notice (read after the switch) depends on.
  preference = 'en';
  assert.equal(section.replacement, enNotice('retraction'));
  assert.equal(section.retirement, enNotice('retirement'));
  preference = 'ja';
  assert.equal(section.replacement, enNotice('retraction'), 'missing language → en');
  // Two calls are still independent objects.
  assert.notEqual(customSection(source), customSection(source));
});

test('custom: attachSectionNotice picks the replacement or the retraction copy from the final text', () => {
  const source = createHostNoticeSource(() => settingsWith('zh'));
  const zh = hostNoticesFor('zh', CUSTOM_SECTION_NAME);
  const assemblyOf = (text, extra = {}) => ({
    sections: [
      { name: 'harness:identity', order: -1000, text: 'ID' },
      { name: CUSTOM_SECTION_NAME, order: 1000000, text },
    ],
    contexts: [],
    variables: {},
    ...extra,
  });

  // Branch 1: a non-empty body is a text change → replacement notice.
  const input = assemblyOf('MINE');
  const changed = attachSectionNotice(input, source);
  assert.equal(changed.sections[1].replacement, zh.replacement);
  assert.equal(changed.sections[1].text, 'MINE');
  assert.equal(changed.sections[0], input.sections[0], 'other sections are untouched (same objects)');
  // Immutability: the input is never mutated, and the result is a new object.
  attachSectionNotice(input, source);
  assert.equal(input.sections[1].replacement, undefined);
  assert.notEqual(attachSectionNotice(input, source), input);

  // Branch 2: an empty body is a withdrawal → the retraction copy (not the
  // "replacement" one the host would otherwise reuse).
  for (const text of ['', '   ', '\n\t']) {
    const withdrawn = attachSectionNotice(assemblyOf(text), source);
    assert.equal(withdrawn.sections[1].replacement, zh.retraction, JSON.stringify(text));
  }
  // A missing/non-string body is treated as empty, never as text.
  assert.equal(attachSectionNotice(assemblyOf(undefined), source).sections[1].replacement, zh.retraction);

  // Branch 3 (en): the same attachment follows the Host language.
  const english = createHostNoticeSource(() => settingsWith('en'));
  assert.equal(attachSectionNotice(assemblyOf('MINE'), english).sections[1].replacement, enNotice('replacement'));
  assert.equal(attachSectionNotice(assemblyOf(''), english).sections[1].replacement, enNotice('retraction'));

  // Nothing to attach: no section, a non-assembly value, a retired record, an
  // already-correct notice, and a broken source all return the input by identity
  // (fail-open — a notice bug must never fail someone's turn).
  const absent = { sections: [{ name: 'harness:identity', order: -1000, text: 'ID' }] };
  assert.equal(attachSectionNotice(absent, source), absent);
  const bare = { contexts: [] };
  assert.equal(attachSectionNotice(bare, source), bare);
  assert.equal(attachSectionNotice(null, source), null);
  assert.equal(attachSectionNotice('assembly', source), 'assembly');
  const retired = { sections: [{ name: CUSTOM_SECTION_NAME, order: 1000000, text: 'RETIRED', retire: true }] };
  assert.equal(attachSectionNotice(retired, source), retired);
  const already = attachSectionNotice(assemblyOf('MINE'), source);
  assert.equal(attachSectionNotice(already, source), already);
  // The zero-diff identity rule (§5.3) in its realistic shape: an assembly with
  // no override carries the registration's retraction copy and an empty body, so
  // the attachment has nothing to change and returns the very same object.
  const untouched = {
    sections: [{ name: CUSTOM_SECTION_NAME, order: 1000000, text: '', replacement: zh.retraction }],
  };
  assert.equal(attachSectionNotice(untouched, source), untouched);
  const noSource = assemblyOf('MINE');
  assert.equal(attachSectionNotice(noSource, undefined), noSource);
  const broken = { notices: () => { throw new Error('boom'); } };
  const healthy = assemblyOf('MINE');
  assert.equal(attachSectionNotice(healthy, broken), healthy);
  const emptyCopy = { notices: () => ({ replacement: '', retraction: '', retirement: '' }) };
  assert.equal(attachSectionNotice(healthy, emptyCopy), healthy);
});

test('custom: a retirement notice is current at the moment the disposed registration is compared', () => {
  // The host reads `retirement` when no live registration remains — which can be
  // long after the section was registered. The getter makes that read resolve
  // the language then, so the notice is never stale.
  let preference = 'zh';
  const section = customSection(createHostNoticeSource(() => settingsWith(preference)));
  assert.equal(section.retirement, hostNoticesFor('zh', CUSTOM_SECTION_NAME).retirement);
  preference = 'en';
  assert.equal(section.retirement, enNotice('retirement'));
});

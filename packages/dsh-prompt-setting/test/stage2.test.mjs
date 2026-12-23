/**
 * Route assertions for stage 2: history, diff, export, import and the layer
 * reset, driven through the same kind of fake Host `route.test.mjs` uses (the
 * stage 1B routes stay covered there).
 *
 * The load-bearing tests are the atomicity ones: every rejected import is
 * checked with a SHA-256 of the **existing config files**, not merely with a
 * 4xx status, because "the file was not touched" is the actual guarantee.
 *
 * Run: `node --test test/`
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { afterEach, beforeEach } from 'node:test';

import { DEFAULT_HISTORY_LIMIT, DEFAULT_HISTORY_PAGE, MIN_HISTORY_LIMIT } from '../core/history.js';
import { apply, CUSTOM_SECTION_NAME } from '../index.js';

const OVERRIDES_PATH = '/prompt-setting/overrides';
const HISTORY_PATH = '/prompt-setting/history';
const DIFF_PATH = '/prompt-setting/diff';
const ROLLBACK_PATH = '/prompt-setting/rollback';
const EXPORT_PATH = '/prompt-setting/export';
const IMPORT_PATH = '/prompt-setting/import';

let home;
let previousHome;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'dsh-prompt-setting-stage2-'));
  previousHome = process.env.DSH_HOME;
  process.env.DSH_HOME = home;
  delete process.env.DSH_PROMPT_SETTING_HISTORY_LIMIT;
});

afterEach(() => {
  rmSync(home, { recursive: true, force: true });
  if (previousHome === undefined) delete process.env.DSH_HOME;
  else process.env.DSH_HOME = previousHome;
  delete process.env.DSH_PROMPT_SETTING_HISTORY_LIMIT;
});

/** Minimal Node response double. */
function makeResponse() {
  return {
    statusCode: 0,
    headers: {},
    body: '',
    setHeader(name, value) {
      this.headers[String(name).toLowerCase()] = String(value);
    },
    end(chunk) {
      this.body = chunk === undefined || chunk === null ? '' : String(chunk);
    },
  };
}

/** Minimal Node request double, body stream included. */
function makeRequest({ method = 'GET', url = HISTORY_PATH, body } = {}) {
  const chunks = body === undefined ? [] : [Buffer.from(body)];
  return {
    method,
    url,
    headers: {},
    destroy() {},
    async *[Symbol.asyncIterator]() {
      for (const chunk of chunks) yield chunk;
    },
  };
}

/**
 * Mount the plugin against a fake Host.
 * @param options - `config`, `workspaces`, `sections`, `omitWorkspaceRegistry`,
 *   `admit` (0.2.3 Connection; the route's auth is carrier-enforced).
 * @returns the captured route and the harness handles.
 */
function mount(options = {}) {
  const routes = [];
  const registry = options.workspaces === undefined
    ? undefined
    : {
      list: () => options.workspaces,
      ...(options.environments === undefined ? {} : { environments: options.environments }),
    };
  const agents = new Map(
    (options.workspaces ?? []).flatMap((workspace) => (workspace.sessionIds ?? []).map((id) => [id, { id }])),
  );
  const ctx = {
    connection: options.omitConnection === true
      ? undefined
      : { admit: options.admit ?? (() => ({ peer: { id: 'test-peer' } })) },
    webServer: {
      register(route) {
        routes.push(route);
      },
    },
    systemPrompt: {
      async assemble() {
        return { sections: options.sections ?? [{ name: 'harness:identity', text: 'identity' }], variables: {} };
      },
      /**
       * The registration surface the plugin uses since Revision 7. It only has
       * to hand back a disposer: this suite never assembles through the fake.
       */
      section() {
        return () => {};
      },
    },
    get(name) {
      if (name === 'workspaceRegistry') return options.omitWorkspaceRegistry === true ? undefined : registry;
      if (name === 'agents') return { get: (id) => agents.get(id) };
      return undefined;
    },
    on: () => () => {},
    effect: (factory) => factory(),
  };
  apply(ctx, options.config);
  return { ctx, routes, route: routes[0] };
}

/** Call the prefix route. */
async function call(route, options = {}) {
  const res = makeResponse();
  await route.handler(makeRequest(options), res);
  return res;
}

/** Parse a JSON response body. */
function json(res) {
  return JSON.parse(res.body);
}

/** The user layer's config path. */
function userPath() {
  return join(home, 'prompt-setting', 'overrides.json');
}

/** The user layer's history path. */
function userHistoryPath() {
  return join(home, 'prompt-setting', 'history.jsonl');
}

/** Create one workspace directory and return its registry row. */
function workspaceWith(id, sessionId) {
  const root = join(home, id);
  mkdirSync(join(root, '.dsh-prompt-setting'), { recursive: true });
  return { id, path: root, title: id, sessionIds: [sessionId] };
}

/** The workspace layer's config path. */
function workspacePath(id) {
  return join(home, id, '.dsh-prompt-setting', 'overrides.json');
}

/** The workspace layer's history path. */
function workspaceHistoryPath(id) {
  return join(home, id, '.dsh-prompt-setting', 'history.jsonl');
}

/** SHA-256 of a file, or `missing` — the atomicity assertion's only currency. */
function fingerprint(path) {
  return existsSync(path) ? createHash('sha256').update(readFileSync(path)).digest('hex') : 'missing';
}

/** Fingerprint several files at once. */
function fingerprints(paths) {
  return Object.fromEntries(paths.map((path) => [path, fingerprint(path)]));
}

/** Every leftover temp file under a directory tree. */
function tempFiles(root) {
  const found = [];
  const walk = (directory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.name.endsWith('.tmp')) found.push(path);
    }
  };
  walk(root);
  return found;
}

/**
 * Put one user-layer override.
 *
 * Since Revision 7 the only writable name is the reserved one, so this helper
 * always targets it; a legacy entry is produced by {@link seedUser} instead
 * (the documented escape hatch, which is also how every pre-Revision-7 layer
 * looks on disk).
 * @param route - the captured route.
 * @param section - the override body (its `name` is overwritten).
 * @param query - an extra query string, e.g. `?session=s1`.
 * @returns the response double.
 */
function put(route, section, query = '') {
  return call(route, {
    method: 'PUT',
    url: `${OVERRIDES_PATH}${query}`,
    body: JSON.stringify({ layer: 'user', section: { ...section, name: CUSTOM_SECTION_NAME } }),
  });
}

/**
 * Write the user layer's config file by hand — a hand edit, a config-sync tool,
 * or (for these tests) the way a frozen override comes to exist at all. The
 * next handled request re-reads it; the assembly path still reads only cache.
 * @param overrides - the override list.
 */
function seedUser(overrides) {
  mkdirSync(join(home, 'prompt-setting'), { recursive: true });
  writeFileSync(userPath(), `${JSON.stringify({ version: 1, overrides }, null, 2)}\n`, 'utf8');
}

/**
 * Write one workspace layer's config file by hand.
 * @param id - the workspace directory name.
 * @param overrides - the override list.
 */
function seedWorkspace(id, overrides) {
  const directory = join(home, id, '.dsh-prompt-setting');
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, 'overrides.json'), `${JSON.stringify({ version: 1, overrides }, null, 2)}\n`, 'utf8');
}

/** The preset library's path (Revision 53: exported and imported as a document). */
function presetsPath() {
  return join(home, 'prompt-setting', 'presets.json');
}

/** The preference document's path. */
function preferencesPath() {
  return join(home, 'prompt-setting', 'preferences.json');
}

/**
 * Write the preset library by hand, exactly as `core/store.js` would.
 * @param document - the library document.
 */
function seedPresets(document) {
  mkdirSync(join(home, 'prompt-setting'), { recursive: true });
  writeFileSync(presetsPath(), `${JSON.stringify(document, null, 2)}\n`, 'utf8');
}

/**
 * Write the preference document by hand.
 * @param preferences - the preference object.
 */
function seedPreferences(preferences) {
  mkdirSync(join(home, 'prompt-setting'), { recursive: true });
  writeFileSync(preferencesPath(), `${JSON.stringify(preferences, null, 2)}\n`, 'utf8');
}

/**
 * Append hand-written records to a layer's history file.
 *
 * Route writes can only ever name the reserved section now, so a log that
 * covers several names is the log a pre-Revision-7 layer already has. Every
 * field here is validated on read (`core/history.js`), so a mistake in this
 * helper fails loudly rather than silently.
 * @param path - the history file.
 * @param entries - `[seq, name, action]` triples, oldest first.
 */
function seedHistory(path, entries) {
  const lines = entries.map(([seq, name, action]) => JSON.stringify({
    seq,
    at: `2024-01-0${seq}T00:00:0${seq}.000Z`,
    layer: 'user',
    session: null,
    action,
    name,
    origin: 'ui',
    before: null,
    after: { text: `v${seq}`, hash: 'f'.repeat(64), bytes: 2 },
    entries: null,
    snapshot: [{ name, action, hash: 'f'.repeat(64), bytes: 2 }],
    note: null,
  }));
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, `${lines.join('\n')}\n`, 'utf8');
}

/** Read the user layer's history records. */
async function history(route, query = '') {
  const res = await call(route, { url: `${HISTORY_PATH}?layer=user${query}` });
  assert.equal(res.statusCode, 200);
  return json(res);
}

/**
 * Write a layer's history file whose records carry **distinct** session ids.
 *
 * The route can only ever write the current session's id into a record (it
 * stamps `session` from the request), so a log that spans sessions — the log a
 * reader who switches sessions really has on disk — is seeded directly here.
 * @param path - the history file.
 * @param sessions - the `session` value of each record, oldest first.
 * @param layer - the record's layer name.
 */
function seedSessionHistory(path, sessions, layer = 'user') {
  const lines = sessions.map((session, index) => JSON.stringify({
    seq: index + 1,
    at: `2024-01-0${index + 1}T00:00:0${index + 1}.000Z`,
    layer,
    session,
    action: 'replace',
    name: CUSTOM_SECTION_NAME,
    origin: 'ui',
    before: null,
    after: { text: `v${index + 1}`, hash: 'f'.repeat(64), bytes: 2 },
    entries: null,
    snapshot: [],
    note: null,
  }));
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, `${lines.join('\n')}\n`, 'utf8');
}

// #region dispatch

test('stage2: the new routes answer 405 with their own allow list, unchanged for the old ones', async () => {
  const { route } = mount();
  const cases = [
    [{ method: 'POST', url: HISTORY_PATH }, 'GET'],
    [{ method: 'GET', url: DIFF_PATH }, 'GET', 200],
    [{ method: 'GET', url: ROLLBACK_PATH }, 'POST'],
    [{ method: 'PUT', url: ROLLBACK_PATH }, 'POST'],
    [{ method: 'POST', url: EXPORT_PATH }, 'GET'],
    [{ method: 'GET', url: IMPORT_PATH }, 'POST'],
  ];
  for (const [request, allow, expected] of cases) {
    const res = await call(route, request);
    if (expected === undefined) {
      assert.equal(res.statusCode, 405, `${request.method} ${request.url}`);
      assert.equal(res.headers.allow, allow);
      assert.equal(res.body, '', 'a 405 has an empty body');
    }
  }
  const import405 = await call(route, { method: 'GET', url: IMPORT_PATH });
  assert.equal(import405.headers.allow, 'POST');
  // The frozen stage 1B table is untouched.
  assert.equal((await call(route, { method: 'POST', url: OVERRIDES_PATH })).headers.allow, 'GET, PUT, DELETE');
  assert.equal((await call(route, { url: '/prompt-setting/nope' })).statusCode, 404);
  assert.equal((await call(route, { url: `${HISTORY_PATH}?layer=nope` })).statusCode, 400);
  assert.equal(json(await call(route, { url: `${HISTORY_PATH}?layer=nope` })).code, 'unknown-layer');
});

test('stage2: the auth dependency fails closed for every new route too', async () => {
  // One prefix registration covers every route under /prompt-setting, so one
  // `auth: 'required'` policy protects history, diff, rollback, export and
  // import alike. With the Connection service absent, the handler's fail-closed
  // guard answers 503 for each path before any layer/file work could run.
  const { route } = mount({ omitConnection: true });
  assert.equal(route.auth, 'required');
  assert.equal(route.path, '/prompt-setting');
  for (const url of [HISTORY_PATH, DIFF_PATH, ROLLBACK_PATH, EXPORT_PATH, IMPORT_PATH]) {
    const res = await call(route, { url });
    assert.equal(res.statusCode, 503, `${url} is refused when the fence is unavailable`);
    assert.equal(json(res).code, 'trust-fence-unavailable');
  }
});

// #endregion

// #region history

test('stage2: a successful PUT and DELETE each append one history record, newest first', async () => {
  const { route } = mount();
  const first = await put(route, { action: 'replace', text: 'A1' });
  assert.equal(first.statusCode, 200);
  assert.deepEqual(Object.keys(json(first)).sort(), ['effectiveFrom', 'ok', 'saved'], 'the PUT body is still the stage 1B shape');

  await put(route, { action: 'replace', text: 'A2\nsecond line' });
  const deleted = await call(route, { method: 'DELETE', url: `${OVERRIDES_PATH}?layer=user&name=${encodeURIComponent(CUSTOM_SECTION_NAME)}` });
  assert.deepEqual(Object.keys(json(deleted)).sort(), ['effectiveFrom', 'layer', 'name', 'ok', 'removed'], 'so is the DELETE body');

  const page = await history(route);
  assert.equal(page.total, 3);
  assert.deepEqual(page.records.map((record) => [record.id, record.action, record.name, record.origin]), [
    ['3', 'remove', CUSTOM_SECTION_NAME, 'ui'],
    ['2', 'replace', CUSTOM_SECTION_NAME, 'ui'],
    ['1', 'replace', CUSTOM_SECTION_NAME, 'ui'],
  ]);
  assert.equal(page.retentionLimit, DEFAULT_HISTORY_LIMIT);
  assert.equal(page.corrupt, 0);

  const second = page.records[1];
  assert.equal(second.before.text, 'A1');
  assert.equal(second.after.text, 'A2\nsecond line');
  assert.equal(second.before.bytes, 2);
  assert.equal(second.after.bytes, 14, 'A2 + newline + second line');
  assert.match(second.before.hash, /^[0-9a-f]{64}$/);
  assert.equal(Number.isNaN(Date.parse(second.at)), false);
  assert.equal(second.layer, 'user');
  assert.equal(second.session, null);
  assert.deepEqual(second.snapshot.map((entry) => entry.name), [CUSTOM_SECTION_NAME], 'the snapshot holds no text');
  assert.equal(JSON.stringify(second.snapshot).includes('A2'), false);

  const removed = page.records[0];
  assert.equal(removed.after, null);
  assert.equal(removed.before.text, 'A2\nsecond line');
  assert.deepEqual(removed.snapshot, []);
});

test('stage2: a hide override records no text on the after side', async () => {
  // `hide` is no longer writable through `PUT` (Revision 7 narrows the action to
  // `replace`), but it is still representable — an import document may carry the
  // action for the reserved name, and the log must handle a text-less write.
  const { route } = mount();
  const document = {
    schema: 'dsh-prompt-setting/export',
    version: 1,
    layers: { user: { layer: 'user', overrides: [{ name: CUSTOM_SECTION_NAME, action: 'hide' }] } },
  };
  const res = await call(route, { method: 'POST', url: IMPORT_PATH, body: JSON.stringify(document) });
  assert.equal(res.statusCode, 200);
  assert.equal(json(res).applied, true);
  const page = await history(route);
  assert.equal(page.records[0].action, 'hide');
  assert.equal(page.records[0].name, CUSTOM_SECTION_NAME);
  assert.equal(page.records[0].before, null);
  assert.equal(page.records[0].after, null);
});

test('stage2: history pages and filters by name, and by an exclusive before bound', async () => {
  const { route } = mount();
  // A log that spans several names is what a layer written by an earlier
  // revision already has on disk; the reserved write is appended to it.
  seedHistory(userHistoryPath(), [[1, 'a', 'replace'], [2, 'b', 'replace']]);
  await put(route, { action: 'replace', text: '3' });

  const all = await history(route);
  assert.deepEqual(all.records.map((record) => record.id), ['3', '2', '1']);

  const named = await history(route, '&name=a');
  assert.deepEqual(named.records.map((record) => record.id), ['1']);
  assert.equal(named.total, 1);
  const mine = await history(route, `&name=${encodeURIComponent(CUSTOM_SECTION_NAME)}`);
  assert.deepEqual(mine.records.map((record) => record.id), ['3']);
  assert.equal(mine.total, 1);

  const paged = await history(route, '&limit=1');
  assert.deepEqual(paged.records.map((record) => record.id), ['3']);
  assert.equal(paged.total, 3, 'total counts every match, not the page');
  assert.equal(paged.pageLimit, 1);

  const clamped = await history(route, '&limit=99999');
  assert.equal(clamped.pageLimit, 500);

  // `before` is exclusive, and two writes can share a millisecond, so the
  // expectation is derived from the records themselves rather than guessed.
  const newest = all.records[0].at;
  const older = all.records.filter((record) => record.at < newest);
  const bounded = await history(route, `&before=${encodeURIComponent(newest)}`);
  assert.deepEqual(bounded.records.map((record) => record.id), older.map((record) => record.id));
  assert.equal(bounded.total, older.length);
});

test('stage2: the user layer log is whole without ?session=, and ?session= still filters (g-038)', async () => {
  const { route } = mount();
  // Three writes, three sessions (one of them global) — the log a reader who
  // switches sessions really has. Before g-038 the page always sent `?session=`,
  // so only one column of this file was ever visible.
  seedSessionHistory(userHistoryPath(), ['s1', 's2', null]);

  const all = await history(route);
  assert.deepEqual(all.records.map((record) => record.id), ['3', '2', '1'], 'the whole layer, newest first');
  assert.equal(all.total, 3);
  assert.equal(all.session, null, 'nothing was filtered');
  assert.equal(all.scopeSession, null, 'and no scope was named');

  // The explicit filter is kept, and still means what it always meant.
  const filtered = await history(route, '&session=s1');
  assert.deepEqual(filtered.records.map((record) => record.id), ['1']);
  assert.equal(filtered.total, 1);
  assert.equal(filtered.session, 's1');
  assert.equal(filtered.scopeSession, 's1', 'an explicit session resolves and filters');

  // An explicitly empty session is "no filter", never "records whose session is ''".
  const empty = await history(route, '&session=');
  assert.equal(empty.total, 3);
  assert.equal(empty.session, null);

  // The filter composes with paging: the page count describes the matches.
  const paged = await history(route, '&session=s1&limit=1&offset=0');
  assert.equal(paged.total, 1);
  assert.equal(paged.pageCount, 1);
  assert.equal(paged.hasMore, false);
});

test('stage2: ?offset= pages the log, clamps an unusable page and reports the page (g-038)', async () => {
  const { route } = mount();
  seedHistory(userHistoryPath(), [[1, 'a', 'replace'], [2, 'b', 'replace'], [3, 'a', 'replace']]);

  const first = await history(route, '&limit=1&offset=0');
  assert.deepEqual(first.records.map((record) => record.id), ['3']);
  assert.equal(first.offset, 0);
  assert.equal(first.pageLimit, 1);
  assert.equal(first.total, 3);
  assert.equal(first.pageCount, 3);
  assert.equal(first.hasMore, true);

  const second = await history(route, '&limit=1&offset=1');
  assert.deepEqual(second.records.map((record) => record.id), ['2']);
  assert.equal(second.offset, 1);
  assert.equal(second.hasMore, true);

  const third = await history(route, '&limit=1&offset=2');
  assert.deepEqual(third.records.map((record) => record.id), ['1']);
  assert.equal(third.offset, 2);
  assert.equal(third.hasMore, false, 'the last page says so');

  // An **unusable** page number is page one, never an error.
  for (const raw of ['-5', 'abc', '', ' ']) {
    const page = await history(route, `&limit=1&offset=${encodeURIComponent(raw)}`);
    assert.equal(page.offset, 0, `offset=${JSON.stringify(raw)} is page one`);
    assert.deepEqual(page.records.map((record) => record.id), ['3']);
    assert.equal(page.pageCount, 3);
    assert.equal(page.hasMore, true);
  }

  // A page **past the end** (or a fractional one, floored) is clamped to the
  // last page that exists, so the reader still sees records rather than nothing.
  for (const raw of ['3', '999', '2.7']) {
    const page = await history(route, `&limit=1&offset=${encodeURIComponent(raw)}`);
    assert.equal(page.offset, 2, `offset=${JSON.stringify(raw)} lands on the last page`);
    assert.deepEqual(page.records.map((record) => record.id), ['1']);
    assert.equal(page.pageCount, 3);
    assert.equal(page.hasMore, false);
  }

  // `limit=0` is the documented counts-only request: no records, no pages.
  const counts = await history(route, '&limit=0&offset=3');
  assert.deepEqual(counts.records, []);
  assert.equal(counts.total, 3);
  assert.equal(counts.pageCount, 0);
  assert.equal(counts.hasMore, false);
  assert.equal(counts.offset, 0);

  // No `limit` at all is the host's own default, and one page of it.
  const dflt = await history(route);
  assert.equal(dflt.pageLimit, DEFAULT_HISTORY_PAGE);
  assert.equal(dflt.offset, 0);
  assert.equal(dflt.pageCount, 1);
  assert.equal(dflt.hasMore, false);
});

test('stage2: a workspace log is located by ?workspace= and is not narrowed by it (g-038)', async () => {
  const workspaces = [workspaceWith('ws-one', 's1')];
  const { route } = mount({ workspaces });
  // One workspace, two sessions writing into it (plus a global write): the log
  // belongs to the workspace, so all three records are one log.
  seedSessionHistory(workspaceHistoryPath('ws-one'), ['s1', 's2', 's1'], 'workspace');

  const located = json(await call(route, { url: `${HISTORY_PATH}?layer=workspace&workspace=s1` }));
  assert.equal(located.path, workspaceHistoryPath('ws-one'), 'the workspace root came from the session index');
  assert.equal(located.scopeSession, 's1');
  assert.equal(located.session, null, '`workspace=` locates a file; it does not filter records');
  assert.equal(located.total, 3, 'the whole workspace log');
  assert.equal(located.records.some((record) => record.session === 's2'), true, "another session's record is shown");
  assert.equal(located.enabled, true);

  // The explicit filter still narrows the same file.
  const filtered = json(await call(route, { url: `${HISTORY_PATH}?layer=workspace&session=s1` }));
  assert.equal(filtered.path, workspaceHistoryPath('ws-one'));
  assert.equal(filtered.total, 2);
  assert.equal(filtered.session, 's1');

  // And paging applies to the located file.
  const paged = json(await call(route, { url: `${HISTORY_PATH}?layer=workspace&workspace=s1&limit=2&offset=2` }));
  assert.equal(paged.total, 3);
  assert.equal(paged.pageCount, 2);
  assert.equal(paged.records.length, 1);
  assert.equal(paged.hasMore, false);

  // An unknown workspace/session is still the ordinary refusal, not a crash.
  const unknown = await call(route, { url: `${HISTORY_PATH}?layer=workspace&workspace=nobody` });
  assert.equal(unknown.statusCode, 200);
  assert.equal(json(unknown).enabled, false);
  assert.equal(json(unknown).reason.includes('nobody'), true);

  // A comparison reads the very same file through the same scope (g-038).
  const diff = json(await call(route, { url: `${DIFF_PATH}?layer=workspace&workspace=s1&from=1&to=current` }));
  assert.equal(diff.historyPath, workspaceHistoryPath('ws-one'));
  assert.equal(diff.scopeSession, 's1');
  assert.equal(diff.session, null);
});

test('stage2: a workspace layer keeps its own separate history file', async () => {
  const workspaces = [workspaceWith('ws-one', 's1')];
  const { route } = mount({ workspaces });
  await put(route, { action: 'replace', text: 'W' }, '?session=s1');
  await call(route, {
    method: 'PUT',
    url: `${OVERRIDES_PATH}?session=s1`,
    body: JSON.stringify({ layer: 'workspace', session: 's1', section: { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'W2' } }),
  });

  const userPage = await history(route);
  assert.equal(userPage.total, 1);
  const workspacePage = json(await call(route, { url: `${HISTORY_PATH}?layer=workspace&session=s1` }));
  assert.equal(workspacePage.records.length, 1);
  assert.equal(workspacePage.records[0].session, 's1');
  assert.equal(workspacePage.path, workspaceHistoryPath('ws-one'));
  assert.equal(existsSync(workspaceHistoryPath('ws-one')), true);
  assert.equal(existsSync(userHistoryPath()), true);
  assert.equal(existsSync(join(home, 'ws-one', '.dsh-prompt-setting', 'history.jsonl')), true);
});

test('stage2: the retention bound is configurable and enforced on disk', async () => {
  const limit = MIN_HISTORY_LIMIT;
  const { route } = mount({ config: { historyLimit: limit } });
  for (let index = 0; index < limit + 2; index += 1) {
    await put(route, { action: 'replace', text: `v${index}` });
  }
  const page = await history(route);
  assert.equal(page.retentionLimit, limit);
  assert.equal(page.records.length, limit);
  assert.equal(page.total, limit);
  assert.equal(page.records[0].after.text, `v${limit + 1}`, 'the newest record survives');
  assert.equal(page.records[page.records.length - 1].after.text, 'v2', 'the oldest two were trimmed');
  assert.equal(readFileSync(userHistoryPath(), 'utf8').split('\n').filter((line) => line.length > 0).length, limit);
});

test('stage2: the environment can set the retention bound when config does not', async () => {
  process.env.DSH_PROMPT_SETTING_HISTORY_LIMIT = '12';
  const { route } = mount();
  const page = await history(route);
  assert.equal(page.retentionLimit, 12);
});

test('stage2: an unreadable history file is reported, never fatal to the config write', async () => {
  const { route } = mount();
  // A directory where the history file belongs: readable config, hopeless log.
  mkdirSync(userHistoryPath(), { recursive: true });
  const page = await history(route);
  assert.equal(page.records.length, 0);
  assert.match(page.unreadable, /unreadable-file/);
  assert.equal(page.lastError, null, 'nothing has failed to append yet');

  // The write succeeds and the file it wrote is real; only the log failed, and
  // the failure becomes observable on the next history read (CONTRACT §8.4).
  assert.equal((await put(route, { action: 'replace', text: 'MINE' })).statusCode, 200);
  assert.deepEqual(JSON.parse(readFileSync(userPath(), 'utf8')).overrides, [
    { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'MINE' },
  ]);
  const after = await history(route);
  assert.match(after.lastError.reason, /history-unusable/);
  assert.equal(Number.isNaN(Date.parse(after.lastError.at)), false);
});

// #endregion

// #region reset

test('stage2: resetting a layer clears it, records the removed list and takes effect next turn', async () => {
  const { route } = mount();
  // The layer holds one frozen entry and one reserved one, in file order.
  seedUser([
    { name: 'a', action: 'replace', text: 'A' },
    { name: 'b', action: 'hide' },
    { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'MINE' },
  ]);

  const res = await call(route, { method: 'DELETE', url: `${OVERRIDES_PATH}?layer=user&reset=true` });
  assert.equal(res.statusCode, 200);
  const payload = json(res);
  assert.equal(payload.ok, true);
  assert.equal(payload.reset, true);
  assert.equal(payload.count, 3);
  assert.deepEqual(payload.removed, ['a', 'b', CUSTOM_SECTION_NAME], 'a reset still clears the whole layer, reserved entry included');
  assert.equal(payload.effectiveFrom, 'next-turn');
  assert.deepEqual(payload.entries, [
    { name: 'a', action: 'replace', text: 'A' },
    { name: 'b', action: 'hide' },
    { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'MINE' },
  ]);
  assert.deepEqual(JSON.parse(readFileSync(userPath(), 'utf8')), { version: 1, overrides: [] });
  assert.equal((await call(route, { url: OVERRIDES_PATH })).body.includes('"a"'), false, 'the read view agrees');

  const page = await history(route);
  const reset = page.records[0];
  assert.equal(reset.action, 'reset-layer');
  assert.equal(reset.name, null);
  assert.deepEqual(reset.entries, [
    { name: 'a', action: 'replace', text: 'A' },
    { name: 'b', action: 'hide' },
    { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'MINE' },
  ]);
  assert.deepEqual(reset.snapshot, []);
  assert.equal(reset.id, payload.history.id);

  // Resetting an already-empty layer is a success that writes nothing.
  const again = json(await call(route, { method: 'DELETE', url: `${OVERRIDES_PATH}?layer=user&reset=true` }));
  assert.equal(again.count, 0);
  assert.deepEqual(again.removed, []);
  assert.equal(again.history, null);
  assert.equal((await history(route)).total, 1, 'no second reset record for a no-op');
});

test('stage2: a reset needs a resolvable layer, and a non-raw "true" is not a reset', async () => {
  const { route } = mount();
  const unresolved = await call(route, { method: 'DELETE', url: `${OVERRIDES_PATH}?layer=workspace&reset=true` });
  assert.equal(unresolved.statusCode, 400);
  assert.equal(json(unresolved).code, 'workspace-unresolved');

  await put(route, { action: 'replace', text: 'MINE' });
  const notReset = await call(route, { method: 'DELETE', url: `${OVERRIDES_PATH}?layer=user&reset=1&name=${encodeURIComponent(CUSTOM_SECTION_NAME)}` });
  assert.equal(notReset.statusCode, 200, 'reset=1 is not the reset switch; the name path runs');
  assert.equal(json(notReset).removed, true);

  const missingName = await call(route, { method: 'DELETE', url: `${OVERRIDES_PATH}?layer=user&reset=1` });
  assert.equal(missingName.statusCode, 400);
  assert.equal(json(missingName).code, 'missing-name', 'the single-name semantics still apply');
});

// #endregion

// #region legacy clear (Revision 7)

test('stage2: legacy=true clears only the frozen overrides and keeps the reserved one', async () => {
  const { route } = mount();
  seedUser([
    { name: 'a', action: 'replace', text: 'A' },
    { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'MINE' },
    { name: 'b', action: 'append', text: 'B', order: 1 },
  ]);

  const res = await call(route, { method: 'DELETE', url: `${OVERRIDES_PATH}?layer=user&legacy=true` });
  assert.equal(res.statusCode, 200);
  const payload = json(res);
  assert.equal(payload.ok, true);
  assert.equal(payload.legacy, true);
  assert.equal(payload.layer, 'user');
  assert.deepEqual(payload.removed, ['a', 'b']);
  assert.equal(payload.count, 2);
  assert.equal(payload.effectiveFrom, 'next-turn');
  assert.deepEqual(payload.entries, [
    { name: 'a', action: 'replace', text: 'A' },
    { name: 'b', action: 'append', text: 'B', order: 1 },
  ]);
  // The response is the reset response with `legacy` in place of `reset`: same
  // keys, one flag swapped.
  assert.deepEqual(Object.keys(payload).sort(), [
    'count', 'effectiveFrom', 'entries', 'history', 'layer', 'legacy', 'ok', 'removed',
  ]);
  const noop = json(await call(route, { method: 'DELETE', url: `${OVERRIDES_PATH}?layer=user&legacy=true` }));
  assert.equal(noop.count, 0, 'the reserved entry survived, so a second clear finds nothing');

  // The reserved entry is untouched and still applies.
  assert.deepEqual(JSON.parse(readFileSync(userPath(), 'utf8')).overrides, [
    { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'MINE' },
  ]);
  const page = await history(route);
  assert.equal(page.records[0].action, 'legacy-clear');
  assert.equal(page.records[0].name, null, 'a layer-wide action names no section');
  assert.equal(page.records[0].origin, 'ui');
  assert.deepEqual(page.records[0].entries, [
    { name: 'a', action: 'replace', text: 'A' },
    { name: 'b', action: 'append', text: 'B', order: 1 },
  ]);
  assert.deepEqual(page.records[0].snapshot.map((entry) => entry.name), [CUSTOM_SECTION_NAME]);
  assert.match(page.records[0].note, /legacy clear removed 2/);
  assert.equal(page.records[0].id, payload.history.id);
});

test('stage2: legacy=true on a layer with no frozen override writes nothing at all', async () => {
  const { route } = mount();
  await put(route, { action: 'replace', text: 'MINE' });
  const before = fingerprints([userPath(), userHistoryPath()]);

  const payload = json(await call(route, { method: 'DELETE', url: `${OVERRIDES_PATH}?layer=user&legacy=true` }));
  assert.equal(payload.ok, true);
  assert.equal(payload.legacy, true);
  assert.deepEqual(payload.removed, []);
  assert.equal(payload.count, 0);
  assert.equal(payload.entries, undefined, 'the zero-count body mirrors the zero-count reset body');
  assert.equal(payload.history, null);
  assert.deepEqual(fingerprints([userPath(), userHistoryPath()]), before, 'a no-op must not rewrite the file it did not change');
  assert.equal((await history(route)).total, 1, 'and it logs nothing');

  // A layer with no file at all is the same no-op, and still creates nothing.
  rmSync(userPath(), { force: true });
  rmSync(userHistoryPath(), { force: true });
  const fresh = mount();
  const empty = json(await call(fresh.route, { method: 'DELETE', url: `${OVERRIDES_PATH}?layer=user&legacy=true` }));
  assert.equal(empty.count, 0);
  assert.equal(empty.history, null);
  assert.throws(() => readFileSync(userPath(), 'utf8'), /ENOENT/, 'a clear that found nothing writes nothing');
});

test('stage2: legacy=true and reset=true are mutually exclusive, and neither flag is guessed', async () => {
  const { route } = mount();
  seedUser([{ name: 'a', action: 'hide' }]);
  const before = fingerprint(userPath());

  const conflict = await call(route, { method: 'DELETE', url: `${OVERRIDES_PATH}?layer=user&reset=true&legacy=true` });
  assert.equal(conflict.statusCode, 400);
  assert.equal(json(conflict).code, 'conflicting-query');
  assert.equal(fingerprint(userPath()), before, 'a refused clear touches nothing');

  const conflictReversed = await call(route, { method: 'DELETE', url: `${OVERRIDES_PATH}?layer=user&legacy=true&reset=true` });
  assert.equal(conflictReversed.statusCode, 400);
  assert.equal(json(conflictReversed).code, 'conflicting-query');

  // A non-raw value is not the switch (the §4.3 rule `reset` already follows):
  // `legacy=1` falls through to the single-name semantics, which needs a name.
  const loose = await call(route, { method: 'DELETE', url: `${OVERRIDES_PATH}?layer=user&legacy=1` });
  assert.equal(loose.statusCode, 400);
  assert.equal(json(loose).code, 'missing-name');
  assert.equal(fingerprint(userPath()), before);

  // `legacy=1` with a name is simply the single-name path — for the reserved
  // name it removes that one entry and nothing else.
  await put(route, { action: 'replace', text: 'MINE' });
  const named = await call(route, { method: 'DELETE', url: `${OVERRIDES_PATH}?layer=user&legacy=1&name=${encodeURIComponent(CUSTOM_SECTION_NAME)}` });
  assert.equal(named.statusCode, 200);
  assert.equal(json(named).removed, true);
  assert.deepEqual(JSON.parse(readFileSync(userPath(), 'utf8')).overrides, [{ name: 'a', action: 'hide' }], 'the frozen entry is still there');

  // Both flags need a resolvable layer, exactly like reset.
  const unresolved = await call(route, { method: 'DELETE', url: `${OVERRIDES_PATH}?layer=workspace&legacy=true` });
  assert.equal(unresolved.statusCode, 400);
  assert.equal(json(unresolved).code, 'workspace-unresolved');
  const unknown = await call(route, { method: 'DELETE', url: `${OVERRIDES_PATH}?legacy=true` });
  assert.equal(unknown.statusCode, 400);
  assert.equal(json(unknown).code, 'unknown-layer');
});

// #endregion

// #region rollback (Revision 21; narrowed to the reserved section in Revision 22, g-039)

/** The reserved section's entry in a layer file, or `null` when it is absent. */
function reservedEntryOf(path) {
  const parsed = JSON.parse(readFileSync(path, 'utf8'));
  return (Array.isArray(parsed.overrides) ? parsed.overrides : []).find((entry) => entry.name === CUSTOM_SECTION_NAME) ?? null;
}

/**
 * The exact bytes of one override's block inside a formatted config file.
 *
 * `writeConfig` serializes with `JSON.stringify(config, null, 2)`, so an entry's
 * block is reproducible: this function cuts it out by name and lets a test
 * compare it before and after a write. That is a byte-level assertion about the
 * *whole* entry — key order and formatting included — which is what "the
 * rollback did not touch this section" has to mean.
 * @param text - the file contents.
 * @param name - the section name to cut out.
 * @returns the block, or `null` when the section is not in the file.
 */
function entryBlock(text, name) {
  const start = text.indexOf(`"name": ${JSON.stringify(name)}`);
  if (start < 0) return null;
  const end = text.indexOf('}', start);
  return text.slice(start, end + 1);
}

/** One hand-written history line, the shape `core/history.js` validates. */
function logLine({ seq, name, action, before = null, after = null, snapshot }) {
  return JSON.stringify({
    seq,
    at: `2024-01-0${seq}T00:00:0${seq}.000Z`,
    layer: 'user',
    session: null,
    action,
    name,
    origin: 'ui',
    before,
    after,
    entries: null,
    snapshot,
    note: null,
  });
}

/** `{name, action, hash, bytes}`, the snapshot shape. */
function snapOf(name, action) {
  return { name, action, hash: 'f'.repeat(64), bytes: 2 };
}

test('stage2: a rollback adjusts the reserved section only, and logs a section-level record (g-039)', async () => {
  const { route } = mount();
  await put(route, { action: 'replace', text: 'A1' });
  await put(route, { action: 'replace', text: 'A2' });
  assert.deepEqual((await history(route)).records.map((record) => record.seq), [2, 1], 'newest first');

  const res = await call(route, {
    method: 'POST',
    url: ROLLBACK_PATH,
    body: JSON.stringify({ layer: 'user', seq: 1 }),
  });
  assert.equal(res.statusCode, 200);
  const payload = json(res);
  assert.equal(payload.ok, true);
  assert.equal(payload.rolledBack, true);
  assert.equal(payload.seq, 1);
  assert.equal(payload.section, CUSTOM_SECTION_NAME, 'the response names the one section it adjusted');
  assert.equal(payload.restored, true);
  assert.equal(payload.skipped, 0);
  assert.equal(payload.count, 1);
  assert.equal(payload.effectiveFrom, 'next-turn');
  assert.deepEqual(
    JSON.parse(readFileSync(userPath(), 'utf8')).overrides,
    [{ name: CUSTOM_SECTION_NAME, action: 'replace', text: 'A1' }],
    'the reserved section IS the recorded version',
  );

  const after = await history(route);
  assert.deepEqual(after.records.map((record) => record.seq), [3, 2, 1]);
  const rollbackRecord = after.records[0];
  assert.equal(rollbackRecord.action, 'rollback');
  assert.equal(rollbackRecord.name, CUSTOM_SECTION_NAME, 'a rollback is a section record, not a layer-wide one');
  assert.equal(rollbackRecord.origin, 'ui');
  assert.equal(rollbackRecord.note, 'rollback to #1');
  assert.equal(rollbackRecord.entries, null, 'no layer-wide payload is written');
  assert.equal(rollbackRecord.before.text, 'A2', 'the text it replaced');
  assert.equal(rollbackRecord.after.text, 'A1', 'the text it restored');
  assert.deepEqual(
    rollbackRecord.snapshot.map((entry) => [entry.name, entry.action]),
    [[CUSTOM_SECTION_NAME, 'replace']],
  );

  // Rolling back again — this time to the version the rollback replaced — proves
  // the section-level record replays like any other write.
  const again = await call(route, {
    method: 'POST',
    url: ROLLBACK_PATH,
    body: JSON.stringify({ layer: 'user', seq: 2 }),
  });
  assert.equal(again.statusCode, 200);
  assert.deepEqual(reservedEntryOf(userPath()), { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'A2' });
  assert.deepEqual(
    (await history(route)).records.map((record) => record.action),
    ['rollback', 'rollback', 'replace', 'replace'],
    'every rollback is logged, and the log stays a chain',
  );
});

test('stage2: a rollback never revives a non-reserved section, and drops one the version did not hold (g-039)', async () => {
  const { route } = mount();
  // The layer holds only the reserved section; the log remembers a version that
  // also overrode a non-reserved one — exactly the shape a pre-Revision-7 file
  // has, and the shape a whole-layer rebuild used to revive.
  seedUser([{ name: CUSTOM_SECTION_NAME, action: 'replace', text: 'MINE' }]);
  mkdirSync(join(home, 'prompt-setting'), { recursive: true });
  writeFileSync(
    userHistoryPath(),
    `${[
      logLine({
        seq: 1,
        name: 'project:alpha',
        action: 'replace',
        after: { text: 'OLD TEXT FROM 2024', hash: 'h', bytes: 18 },
        snapshot: [snapOf('project:alpha', 'replace')],
      }),
      logLine({
        seq: 2,
        name: CUSTOM_SECTION_NAME,
        action: 'replace',
        after: { text: 'MINE', hash: 'h', bytes: 4 },
        snapshot: [snapOf('project:alpha', 'replace'), snapOf(CUSTOM_SECTION_NAME, 'replace')],
      }),
    ].join('\n')}\n`,
    'utf8',
  );

  // Version #2 held the reserved section AND one other: the reserved text comes
  // back, the other section does not exist in the layer before or after.
  const restored = await call(route, {
    method: 'POST',
    url: ROLLBACK_PATH,
    body: JSON.stringify({ layer: 'user', seq: 2 }),
  });
  assert.equal(restored.statusCode, 200);
  assert.equal(json(restored).restored, true);
  assert.equal(json(restored).skipped, 1, 'the response says how many sections were not restored');
  assert.deepEqual(
    JSON.parse(readFileSync(userPath(), 'utf8')).overrides,
    [{ name: CUSTOM_SECTION_NAME, action: 'replace', text: 'MINE' }],
    'the non-reserved section is not revived',
  );

  // Version #1 held only the other section: the reserved entry is dropped, and
  // the other one is still not revived.
  const dropped = await call(route, {
    method: 'POST',
    url: ROLLBACK_PATH,
    body: JSON.stringify({ layer: 'user', seq: 1 }),
  });
  assert.equal(dropped.statusCode, 200);
  assert.equal(json(dropped).restored, false);
  assert.equal(json(dropped).skipped, 1);
  assert.deepEqual(
    JSON.parse(readFileSync(userPath(), 'utf8')).overrides,
    [],
    'a version without the reserved section leaves the layer without it',
  );
});

test('stage2: a non-reserved entry the layer already carries is byte-identical across a rollback (g-039)', async () => {
  const { route } = mount();
  // A hand-edited / pre-Revision-7 layer: two entries the write face would now
  // refuse to create, kept exactly as they are.
  seedUser([
    { name: 'project:alpha', action: 'replace', text: 'LEGACY TEXT' },
    { name: 'project:beta', action: 'hide' },
  ]);
  await put(route, { action: 'replace', text: 'A1' });
  await put(route, { action: 'replace', text: 'A2' });

  const before = readFileSync(userPath(), 'utf8');
  const blocks = ['project:alpha', 'project:beta'].map((name) => [name, entryBlock(before, name)]);
  for (const [name, block] of blocks) {
    assert.equal(typeof block === 'string' && block.length > 0, true, `${name} is in the file before the rollback`);
  }

  const res = await call(route, {
    method: 'POST',
    url: ROLLBACK_PATH,
    body: JSON.stringify({ layer: 'user', seq: 1 }),
  });
  assert.equal(res.statusCode, 200);
  assert.equal(json(res).skipped, 2, 'both non-reserved sections are reported as not restored');

  const after = readFileSync(userPath(), 'utf8');
  for (const [name, block] of blocks) {
    assert.equal(entryBlock(after, name), block, `${name} is byte-identical after the rollback`);
  }
  assert.deepEqual(
    JSON.parse(after).overrides.map((entry) => entry.name),
    ['project:alpha', 'project:beta', CUSTOM_SECTION_NAME],
    'their content AND their position are untouched',
  );
  assert.deepEqual(reservedEntryOf(userPath()), { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'A1' });
});

test('stage2: a rollback that cannot be rebuilt answers a stable code and leaves the file byte-identical (g-039)', async () => {
  const { route } = mount();
  await put(route, { action: 'replace', text: 'A1' });
  const before = fingerprint(userPath());

  for (const [body, status, code] of [
    [{ layer: 'user', seq: 99 }, 404, 'history-not-found'],
    [{ layer: 'user', seq: 0 }, 400, 'invalid-seq'],
    [{ layer: 'user', seq: 'x' }, 400, 'invalid-seq'],
    [{ layer: 'user' }, 400, 'invalid-seq'],
    [{ layer: 'nope', seq: 1 }, 400, 'unknown-layer'],
    [{ layer: 'workspace', seq: 1 }, 400, 'workspace-unresolved'],
  ]) {
    const res = await call(route, { method: 'POST', url: ROLLBACK_PATH, body: JSON.stringify(body) });
    assert.equal(res.statusCode, status, JSON.stringify(body));
    assert.equal(json(res).code, code, JSON.stringify(body));
    assert.equal(fingerprint(userPath()), before, `a refused rollback (${code}) touches nothing`);
  }

  // An empty snapshot — the version a whole-layer clear left behind. There is no
  // structure to rebuild, so the refusal is explicit; `?reset=true` is the
  // documented way to reach an empty layer.
  await call(route, { method: 'DELETE', url: `${OVERRIDES_PATH}?layer=user&reset=true` });
  const afterReset = fingerprint(userPath());
  const emptySnapshot = await call(route, {
    method: 'POST',
    url: ROLLBACK_PATH,
    body: JSON.stringify({ layer: 'user', seq: 2 }),
  });
  assert.equal(emptySnapshot.statusCode, 409);
  assert.equal(json(emptySnapshot).code, 'history-snapshot-missing');
  assert.equal(fingerprint(userPath()), afterReset);

  // A record that is readable but whose structure is unusable (a hand-edited
  // log): the snapshot entries are checked before anything is written.
  mkdirSync(join(home, 'prompt-setting'), { recursive: true });
  const seedLog = (snapshot, name = CUSTOM_SECTION_NAME) => writeFileSync(
    userHistoryPath(),
    `${logLine({
      seq: 1,
      name,
      action: 'replace',
      after: { text: 'A1', hash: 'h', bytes: 2 },
      snapshot,
    })}\n`,
    'utf8',
  );

  // The version asks for text of the reserved section that the chain cannot
  // supply (the config was edited by hand): refuse rather than guess — and the
  // same is true whether the missing text is the reserved section's or nobody's.
  seedLog([snapOf(CUSTOM_SECTION_NAME, 'replace')]);
  writeFileSync(userPath(), '{"version":1,"overrides":[]}\n', 'utf8');
  const unavailable = await call(route, {
    method: 'POST',
    url: ROLLBACK_PATH,
    body: JSON.stringify({ layer: 'user', seq: 1 }),
  });
  assert.equal(unavailable.statusCode, 409);
  assert.equal(json(unavailable).code, 'history-rollback-unavailable');
  assert.equal(JSON.parse(readFileSync(userPath(), 'utf8')).overrides.length, 0);

  // A snapshot whose entries are malformed is refused by the same rule.
  seedLog([{ name: CUSTOM_SECTION_NAME, action: 'nope' }]);
  const seeded = fingerprint(userPath());
  const malformed = await call(route, {
    method: 'POST',
    url: ROLLBACK_PATH,
    body: JSON.stringify({ layer: 'user', seq: 1 }),
  });
  assert.equal(malformed.statusCode, 409);
  assert.equal(json(malformed).code, 'invalid-history-snapshot');
  assert.equal(fingerprint(userPath()), seeded);

  // A layer whose own file is unusable is not writable at all (§4.4).
  writeFileSync(userPath(), '{not json', 'utf8');
  const corrupt = fingerprint(userPath());
  const notWritable = await call(route, {
    method: 'POST',
    url: ROLLBACK_PATH,
    body: JSON.stringify({ layer: 'user', seq: 1 }),
  });
  assert.equal(notWritable.statusCode, 409);
  assert.equal(json(notWritable).code, 'layer-not-writable');
  assert.equal(fingerprint(userPath()), corrupt);
});

test('stage2: a workspace rollback is located by workspace=, and the body wins over the query (g-039)', async () => {
  const { route } = mount({ workspaces: [workspaceWith('ws1', 's1')] });
  const write = (text) => call(route, {
    method: 'PUT',
    url: `${OVERRIDES_PATH}?session=s1`,
    body: JSON.stringify({ layer: 'workspace', session: 's1', section: { name: CUSTOM_SECTION_NAME, action: 'replace', text } }),
  });
  assert.equal((await write('W1')).statusCode, 200);
  assert.equal((await write('W2')).statusCode, 200);

  const res = await call(route, {
    method: 'POST',
    url: ROLLBACK_PATH,
    body: JSON.stringify({ layer: 'workspace', workspace: 's1', seq: 1 }),
  });
  assert.equal(res.statusCode, 200);
  assert.equal(json(res).session, 's1');
  assert.equal(json(res).section, CUSTOM_SECTION_NAME);
  assert.deepEqual(
    JSON.parse(readFileSync(workspacePath('ws1'), 'utf8')).overrides,
    [{ name: CUSTOM_SECTION_NAME, action: 'replace', text: 'W1' }],
  );
  const log = await call(route, { url: `${HISTORY_PATH}?layer=workspace&workspace=s1` });
  assert.equal(log.statusCode, 200);
  assert.deepEqual(
    json(log).records.map((record) => record.seq),
    [3, 2, 1],
    'the workspace layer keeps its own log',
  );
});

// #endregion

// #region diff

test('stage2: two history records of one section diff at section and line level', async () => {
  const { route } = mount();
  await put(route, { action: 'replace', text: 'one\ntwo' });
  await put(route, { action: 'replace', text: 'one\nTWO\nthree' });
  // A frozen entry in the live layer must not appear in either history version.
  seedUser([
    { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'one\nTWO\nthree' },
    { name: 'b', action: 'hide' },
  ]);

  const res = await call(route, { url: `${DIFF_PATH}?layer=user&from=1&to=2` });
  assert.equal(res.statusCode, 200);
  const payload = json(res);
  assert.equal(payload.ok, true);
  assert.equal(payload.scope, 'layer');
  assert.equal(payload.from.id, '1');
  assert.equal(payload.to.id, '2');
  assert.equal(payload.from.kind, 'history');
  assert.equal(payload.from.at, (await history(route)).records.find((record) => record.id === '1').at);
  assert.deepEqual(payload.sectionsCounts, { total: 1, changed: 1, added: 0, removed: 0, same: 0 },
    'records 1 and 2 both concern the reserved section only');
  assert.equal(payload.lines.name, CUSTOM_SECTION_NAME);
  assert.equal(payload.lines.mode, 'lcs');
  assert.deepEqual(payload.lines.stats, { added: 2, removed: 1, same: 1 });
  assert.deepEqual(payload.lines.ops.map((op) => [op.type, op.text]), [
    ['equal', 'one'],
    ['delete', 'two'],
    ['insert', 'TWO'],
    ['insert', 'three'],
  ]);
  assert.deepEqual(payload.stats, { added: 0, removed: 0, changed: 1, same: 0, lineAdded: 2, lineRemoved: 1 });
  assert.equal(JSON.stringify(payload.from).includes('texts'), false, 'the response never dumps both texts');
});

test('stage2: a history version can be compared with the live value', async () => {
  const { route } = mount();
  await put(route, { action: 'replace', text: 'first' });
  await put(route, { action: 'replace', text: 'second' });

  const payload = json(await call(route, { url: `${DIFF_PATH}?layer=user&from=1` }));
  assert.equal(payload.from.kind, 'history');
  assert.equal(payload.to.kind, 'current');
  assert.equal(payload.to.label, 'current');
  assert.equal(payload.to.at, null);
  assert.equal(payload.lines.name, CUSTOM_SECTION_NAME);
  assert.deepEqual(payload.lines.stats, { added: 1, removed: 1, same: 0 });
  assert.equal(payload.lines.ops.find((op) => op.type === 'delete').text, 'first');
  assert.equal(payload.lines.ops.find((op) => op.type === 'insert').text, 'second');

  const reversed = json(await call(route, { url: `${DIFF_PATH}?layer=user&to=1` }));
  assert.equal(reversed.from.kind, 'current');
  assert.equal(reversed.to.id, '1');
  assert.equal(reversed.lines.ops.find((op) => op.type === 'insert').text, 'first');
});

test('stage2: the diff selector is strict and says which input was wrong', async () => {
  const { route } = mount();
  await put(route, { action: 'replace', text: 'x' });

  const missing = await call(route, { url: `${DIFF_PATH}?layer=user` });
  assert.equal(missing.statusCode, 400);
  assert.equal(json(missing).code, 'missing-diff-selector');

  const badId = await call(route, { url: `${DIFF_PATH}?layer=user&from=abc` });
  assert.equal(badId.statusCode, 400);
  assert.equal(json(badId).code, 'invalid-diff-selector');

  const notFound = await call(route, { url: `${DIFF_PATH}?layer=user&from=99` });
  assert.equal(notFound.statusCode, 404);
  assert.equal(json(notFound).code, 'history-not-found');

  const unknownLayer = await call(route, { url: `${DIFF_PATH}?layer=nope&from=1` });
  assert.equal(unknownLayer.statusCode, 400);

  const ambiguous = await call(route, { url: `${DIFF_PATH}?layer=user&from=current&to=current` });
  assert.equal(ambiguous.statusCode, 200);
  assert.equal(json(ambiguous).lines, null);
  assert.match(json(ambiguous).lineReason, /identical/);
});

test('stage2: a reset record diffs against the live layer as a set of additions', async () => {
  const { route } = mount();
  await put(route, { action: 'replace', text: 'A' });
  // A frozen entry the reset will also remove, seeded as a hand edit.
  seedUser([
    { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'A' },
    { name: 'a', action: 'replace', text: 'A' },
  ]);
  await call(route, { method: 'DELETE', url: `${OVERRIDES_PATH}?layer=user&reset=true` });
  await put(route, { action: 'replace', text: 'B' });

  const payload = json(await call(route, { url: `${DIFF_PATH}?layer=user&from=1` }));
  assert.equal(payload.from.action, 'replace', 'record 1 is the write that came before the reset');
  assert.equal(payload.from.name, CUSTOM_SECTION_NAME);
  assert.equal(payload.from.label, '#1');
  const payload2 = json(await call(route, { url: `${DIFF_PATH}?layer=user&from=2` }));
  assert.equal(payload2.from.action, 'reset-layer');
  assert.equal(payload2.from.name, null);
  assert.deepEqual(payload2.sectionsCounts, { total: 1, changed: 0, added: 1, removed: 0, same: 0 });
  // The reset version holds no text, so the section that appeared after it is
  // reported as pure insertion rather than as a rewrite.
  assert.equal(payload2.lines.name, CUSTOM_SECTION_NAME);
  assert.equal(payload2.lineReason, null);
  assert.equal(payload2.lines.ops.filter((op) => op.type === 'insert')[0].text, 'B');
  assert.equal(payload2.lines.ops.filter((op) => op.type === 'delete')[0].text, '');
});

// #endregion

// #region export

test('stage2: export is a FULL backup — both layer views, every workspace layer, the library and the preferences', async () => {
  const workspaces = [workspaceWith('ws-one', 's1'), workspaceWith('ws-two', 's2')];
  const { route } = mount({ workspaces });
  await put(route, { action: 'replace', text: 'A' });
  await call(route, {
    method: 'PUT',
    url: `${OVERRIDES_PATH}?session=s2`,
    body: JSON.stringify({ layer: 'workspace', session: 's2', section: { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'W2' } }),
  });
  seedPresets({
    version: 1,
    presets: [{ id: 'p1', name: 'P', action: 'replace', text: 'PRESET TEXT', createdAt: null, updatedAt: null }],
    applied: [],
  });
  seedPreferences({ updateCheck: false, downloadRegion: 'cn' });

  const res = await call(route, { url: EXPORT_PATH });
  assert.equal(res.statusCode, 200);
  const payload = json(res);
  assert.equal(payload.ok, true);
  assert.equal(payload.schema, 'dsh-prompt-setting/export');
  assert.equal(payload.version, 2, 'Revision 53 writes the full-backup version');
  assert.equal(payload.pluginVersion, '0.3.2');
  assert.deepEqual(payload.plugin, { name: 'dsh-prompt-setting', version: '0.3.2' });
  assert.equal(Number.isNaN(Date.parse(payload.exportedAt)), false);
  assert.deepEqual(Object.keys(payload.layers), ['user', 'workspace']);
  assert.deepEqual(payload.layers.user.overrides, [{ name: CUSTOM_SECTION_NAME, action: 'replace', text: 'A' }]);
  assert.equal(payload.layers.workspace.enabled, false);
  assert.match(payload.layers.workspace.reason, /no \?session=/);

  // Every workspace layer, not just the one a session would have resolved.
  assert.deepEqual(payload.workspaces.map((entry) => entry.root), [join(home, 'ws-one'), join(home, 'ws-two')]);
  assert.deepEqual(payload.workspaces[1].overrides, [{ name: CUSTOM_SECTION_NAME, action: 'replace', text: 'W2' }]);
  assert.deepEqual(payload.workspaces[0].overrides, []);
  // The library and the preferences travel whole.
  assert.deepEqual(payload.presets.presets.map((preset) => preset.name), ['P']);
  assert.deepEqual(payload.preferences, { updateCheck: false, downloadRegion: 'cn' });

  // The layer views stay path-free; the only absolute path the document carries
  // is a workspace's own root, which is what makes the backup restorable.
  assert.equal(JSON.stringify(payload.layers).includes(home), false, 'a layer view carries no absolute path');
  assert.equal(JSON.stringify(payload.workspaces).includes(join(home, 'ws-one', '.dsh')), false, 'and no config path');

  // The scope declaration now says what the document HOLDS, and that nothing
  // was dropped — `omitted` stays, truthfully zero.
  assert.deepEqual(payload.exportScope, {
    full: true,
    only: null,
    layers: { user: 1, workspace: 0 },
    workspaces: 2,
    presets: 1,
    preferences: true,
    omittedApplied: 0,
    omitted: { user: 0, workspace: 0, total: 0 },
    unavailable: { presets: null, preferences: null },
  });

  const usersOnly = json(await call(route, { url: `${EXPORT_PATH}?layer=user` }));
  assert.deepEqual(Object.keys(usersOnly.layers), ['user']);
  assert.deepEqual(usersOnly.exportScope.layers, { user: 1 }, 'the declaration covers the layer views exported');
  assert.equal(usersOnly.exportScope.workspaces, 2, '?layer= never narrowed the workspace half');

  const bad = await call(route, { url: `${EXPORT_PATH}?layer=nope` });
  assert.equal(bad.statusCode, 400);
  assert.equal(json(bad).code, 'unknown-layer');
});

test('stage2: export carries the frozen overrides too, and the document re-imports unchanged', async () => {
  const workspaces = [workspaceWith('ws-export', 's-export')];
  const { route } = mount({ workspaces });
  seedUser([
    { name: 'legacy:one', action: 'replace', text: 'ONE' },
    { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'MINE' },
    { name: 'legacy:two', action: 'hide' },
  ]);
  seedWorkspace('ws-export', [{ name: 'legacy:three', action: 'replace', text: 'THREE' }]);

  const payload = json(await call(route, { url: `${EXPORT_PATH}?session=s-export` }));
  assert.deepEqual(payload.layers.user.overrides.map((entry) => entry.name), ['legacy:one', CUSTOM_SECTION_NAME, 'legacy:two']);
  assert.deepEqual(payload.layers.workspace.overrides, [{ name: 'legacy:three', action: 'replace', text: 'THREE' }]);
  assert.deepEqual(payload.exportScope.omitted, { user: 0, workspace: 0, total: 0 },
    'a full export drops nothing, and says so');

  // The document it produced re-imports as a no-op: every entry, frozen ones
  // included, is already what the layers hold. The workspace layer view and the
  // `workspaces` entry name the same file, so the second is de-duplicated
  // rather than planned twice.
  const document = {
    schema: payload.schema,
    version: payload.version,
    layers: payload.layers,
    workspaces: payload.workspaces,
    presets: payload.presets,
    preferences: payload.preferences,
  };
  const dry = json(await call(route, {
    method: 'POST',
    url: `${IMPORT_PATH}?dryRun=true&session=s-export`,
    body: JSON.stringify(document),
  }));
  assert.equal(dry.unchanged, true);
  assert.deepEqual(dry.totals, { added: 0, replaced: 0, unchanged: 4, removed: 0, kept: 0 },
    'the three frozen entries and the reserved one are recognised, not rewritten');
  assert.deepEqual(dry.importedWorkspaces, [], 'the workspace entry was covered by the layer view');
  assert.equal(dry.skipped.some((entry) => /already covered by "workspace"/.test(entry.reason)), true);
});

test('stage2: an export of the workspace layer needs a resolvable session', async () => {
  const workspaces = [workspaceWith('ws-two', 's2')];
  const { route } = mount({ workspaces });
  await call(route, {
    method: 'PUT',
    url: `${OVERRIDES_PATH}?session=s2`,
    body: JSON.stringify({ layer: 'workspace', session: 's2', section: { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'W' } }),
  });
  const payload = json(await call(route, { url: `${EXPORT_PATH}?session=s2` }));
  assert.equal(payload.layers.workspace.enabled, true);
  assert.deepEqual(payload.layers.workspace.overrides, [{ name: CUSTOM_SECTION_NAME, action: 'replace', text: 'W' }]);
});

test('stage2: an export taken without ?session= still carries every workspace layer (g-073)', async () => {
  // g-073 sends `GET /export` with **no page scope**, so this is the request the
  // page really makes and the document shape a user's backup really has: the
  // workspace **layer view** is empty (and declared as such), while
  // `workspaces[]` still carries every registered workspace layer — the data a
  // restore needs. Every other export case here passes `?session=` explicitly,
  // which is why this one exists.
  const workspaces = [workspaceWith('ws-noscope', 's-noscope'), workspaceWith('ws-noscope-2', 's-noscope-2')];
  const { route } = mount({ workspaces });
  seedUser([{ name: 'legacy:one', action: 'replace', text: 'ONE' }]);
  seedWorkspace('ws-noscope', [{ name: 'legacy:two', action: 'replace', text: 'TWO' }]);
  seedWorkspace('ws-noscope-2', [{ name: 'legacy:three', action: 'hide' }]);

  const res = await call(route, { url: EXPORT_PATH });
  assert.equal(res.statusCode, 200, 'an export needs no session');
  const payload = json(res);
  assert.deepEqual(
    payload.layers.user.overrides.map((entry) => entry.name),
    ['legacy:one'],
    'the user layer is global, so it is full with or without a session',
  );
  assert.equal(payload.layers.workspace.enabled, false, 'no session ⇒ no workspace layer view');
  assert.deepEqual(payload.layers.workspace.overrides, []);
  assert.equal(payload.workspaces.length, 2, 'every registered workspace layer is still carried');
  assert.deepEqual(
    payload.workspaces.map((entry) => entry.overrides.map((override) => override.name)).sort(),
    [['legacy:two'], ['legacy:three']].sort(),
    'with each workspace layer’s own overrides intact',
  );
  assert.equal(payload.exportScope.workspaces, 2, 'and the declaration counts them');
});

// #endregion

// #region import

test('stage2: a dry run reports the plan and writes nothing at all', async () => {
  const { route } = mount();
  // Two frozen entries in the layer; the document brings one reserved entry.
  seedUser([
    { name: 'a', action: 'replace', text: 'LOCAL' },
    { name: 'b', action: 'hide' },
  ]);
  const document = json(await call(route, { url: EXPORT_PATH }));
  document.layers.user.overrides = [{ name: CUSTOM_SECTION_NAME, action: 'replace', text: 'IMPORTED' }];
  const before = fingerprints([userPath(), userHistoryPath()]);

  const res = await call(route, { method: 'POST', url: `${IMPORT_PATH}?dryRun=true`, body: JSON.stringify(document) });
  assert.equal(res.statusCode, 200);
  const payload = json(res);
  assert.equal(payload.ok, true);
  assert.equal(payload.dryRun, true);
  assert.equal(payload.applied, false);
  assert.equal(payload.mode, 'merge');
  assert.deepEqual(payload.totals, { added: 1, replaced: 0, unchanged: 0, removed: 0, kept: 2 });
  assert.deepEqual(payload.layers.user.counts, { added: 1, replaced: 0, unchanged: 0, removed: 0, kept: 2 });
  assert.deepEqual(payload.layers.user.changes, [
    { name: CUSTOM_SECTION_NAME, status: 'added', action: 'replace' },
  ]);
  assert.deepEqual(payload.imported, ['user']);
  assert.deepEqual(payload.skipped, [{ layer: 'workspace', reason: 'layer "workspace" requires a "session" id to resolve the workspace root', entries: 0 }]);
  assert.equal(payload.unchanged, false);
  assert.deepEqual(fingerprints([userPath(), userHistoryPath()]), before, 'a dry run touches nothing');

  // The other half of the plan shape — `removed` and `kept` — is reachable
  // through `mode=replace`, which is the only way this narrowed write face can
  // still remove anything.
  const replace = json(await call(route, { method: 'POST', url: `${IMPORT_PATH}?dryRun=true&mode=replace`, body: JSON.stringify(document) }));
  assert.deepEqual(replace.totals, { added: 1, replaced: 0, unchanged: 0, removed: 2, kept: 0 });
  assert.deepEqual(replace.layers.user.changes.map((change) => [change.name, change.status]), [
    [CUSTOM_SECTION_NAME, 'added'],
    ['a', 'removed'],
    ['b', 'removed'],
  ]);
  assert.deepEqual(fingerprints([userPath(), userHistoryPath()]), before, 'and so does the replace dry run');
});

test('stage2: re-importing an unchanged export is recognised as a no-op', async () => {
  const { route } = mount();
  await put(route, { action: 'replace', text: 'A' });
  const document = json(await call(route, { url: `${EXPORT_PATH}?layer=user` }));
  const before = fingerprints([userPath(), userHistoryPath()]);
  const payload = json(await call(route, { method: 'POST', url: IMPORT_PATH, body: JSON.stringify(document) }));
  assert.equal(payload.unchanged, true);
  assert.equal(payload.applied, false);
  assert.deepEqual(payload.written, []);
  assert.deepEqual(payload.totals, { added: 0, replaced: 0, unchanged: 1, removed: 0, kept: 0 });
  assert.deepEqual(fingerprints([userPath(), userHistoryPath()]), before, 'nothing was rewritten and no history was appended');
});

test('stage2: a real import applies both layers and logs every write as origin "import"', async () => {
  const workspaces = [workspaceWith('ws-three', 's3')];
  const { route } = mount({ workspaces });
  // The workspace layer's frozen entry, as a hand edit; the import below must
  // keep it and append its own after it.
  seedWorkspace('ws-three', [{ name: 'keep', action: 'hide' }]);
  const document = {
    schema: 'dsh-prompt-setting/export',
    version: 1,
    exportedAt: '2024-01-01T00:00:00.000Z',
    layers: {
      user: { layer: 'user', overrides: [{ name: CUSTOM_SECTION_NAME, action: 'replace', text: 'A' }] },
      workspace: { layer: 'workspace', overrides: [{ name: CUSTOM_SECTION_NAME, action: 'replace', text: 'W' }] },
    },
  };
  const res = await call(route, {
    method: 'POST',
    url: `${IMPORT_PATH}?session=s3`,
    body: JSON.stringify(document),
  });
  assert.equal(res.statusCode, 200);
  const payload = json(res);
  assert.equal(payload.applied, true);
  assert.equal(payload.unchanged, false);
  assert.deepEqual(payload.imported, ['user', 'workspace']);
  assert.deepEqual(payload.totals, { added: 2, replaced: 0, unchanged: 0, removed: 0, kept: 1 });
  assert.deepEqual(payload.written.sort(), [userPath(), workspacePath('ws-three')].sort());
  assert.deepEqual(JSON.parse(readFileSync(userPath(), 'utf8')).overrides, [
    { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'A' },
  ]);
  assert.deepEqual(
    JSON.parse(readFileSync(workspacePath('ws-three'), 'utf8')).overrides.map((entry) => entry.name),
    ['keep', CUSTOM_SECTION_NAME],
    'merge keeps the local entry\'s position and appends the imported one',
  );
  assert.equal(payload.history.user[0].ok, true);
  assert.equal(payload.history.workspace[0].ok, true);

  const userPage = await history(route);
  assert.equal(userPage.records[0].origin, 'import');
  assert.equal(userPage.records[0].action, 'replace');
  assert.equal(userPage.records[0].name, CUSTOM_SECTION_NAME);
  assert.equal(userPage.records[0].before, null);
  assert.equal(userPage.records[0].after.text, 'A');
  assert.match(userPage.records[0].note, /import mode=merge status=added/);

  const workspacePage = json(await call(route, { url: `${HISTORY_PATH}?layer=workspace&session=s3` }));
  assert.equal(workspacePage.records[0].origin, 'import');
  assert.deepEqual(workspacePage.records[0].snapshot.map((entry) => entry.name), ['keep', CUSTOM_SECTION_NAME]);
});

test('stage2: mode=replace removes local extras and logs the removals', async () => {
  const { route } = mount();
  seedUser([
    { name: 'a', action: 'replace', text: 'LOCAL' },
    { name: 'b', action: 'hide' },
  ]);
  const document = {
    schema: 'dsh-prompt-setting/export',
    version: 1,
    layers: { user: { layer: 'user', overrides: [{ name: CUSTOM_SECTION_NAME, action: 'replace', text: 'IMPORTED' }] } },
  };
  const dry = json(await call(route, { method: 'POST', url: `${IMPORT_PATH}?dryRun=true&mode=replace`, body: JSON.stringify(document) }));
  assert.equal(dry.mode, 'replace');
  assert.deepEqual(dry.totals, { added: 1, replaced: 0, unchanged: 0, removed: 2, kept: 0 });
  assert.deepEqual(dry.layers.user.changes.map((change) => [change.name, change.status]), [
    [CUSTOM_SECTION_NAME, 'added'],
    ['a', 'removed'],
    ['b', 'removed'],
  ]);

  const applied = json(await call(route, { method: 'POST', url: `${IMPORT_PATH}?mode=replace`, body: JSON.stringify(document) }));
  assert.equal(applied.applied, true);
  assert.deepEqual(JSON.parse(readFileSync(userPath(), 'utf8')).overrides, [
    { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'IMPORTED' },
  ]);
  const page = await history(route);
  assert.deepEqual(page.records.map((record) => [record.action, record.name, record.origin]), [
    ['remove', 'b', 'import'],
    ['remove', 'a', 'import'],
    ['replace', CUSTOM_SECTION_NAME, 'import'],
  ]);
  assert.equal(page.records[0].before, null, 'a hidden section has no text to record');
});

test('stage2: a body-supplied mode is honoured, and the query wins', async () => {
  const { route } = mount();
  seedUser([{ name: 'local', action: 'hide' }]);
  const document = {
    schema: 'dsh-prompt-setting/export',
    version: 1,
    layers: { user: { layer: 'user', overrides: [] } },
  };
  const body = { ...document, mode: 'replace' };
  const byBody = json(await call(route, { method: 'POST', url: `${IMPORT_PATH}?dryRun=true`, body: JSON.stringify(body) }));
  assert.equal(byBody.mode, 'replace');
  assert.equal(byBody.totals.removed, 1);
  const byQuery = json(await call(route, { method: 'POST', url: `${IMPORT_PATH}?dryRun=true&mode=merge`, body: JSON.stringify(body) }));
  assert.equal(byQuery.mode, 'merge');
  assert.equal(byQuery.totals.removed, 0);
  const unknown = await call(route, { method: 'POST', url: `${IMPORT_PATH}?dryRun=true&mode=overwrite`, body: JSON.stringify(document) });
  assert.equal(unknown.statusCode, 400);
  assert.equal(json(unknown).code, 'unknown-import-mode');
});

test('stage2: the layer filter imports one layer and leaves the other alone', async () => {
  const workspaces = [workspaceWith('ws-four', 's4')];
  const { route } = mount({ workspaces });
  seedUser([{ name: 'existing', action: 'hide' }]);
  const document = {
    schema: 'dsh-prompt-setting/export',
    version: 1,
    layers: {
      user: { layer: 'user', overrides: [{ name: CUSTOM_SECTION_NAME, action: 'hide' }] },
      workspace: { layer: 'workspace', overrides: [{ name: CUSTOM_SECTION_NAME, action: 'hide' }] },
    },
  };
  const payload = json(await call(route, {
    method: 'POST',
    url: `${IMPORT_PATH}?session=s4&layer=user`,
    body: JSON.stringify(document),
  }));
  assert.deepEqual(payload.imported, ['user']);
  assert.equal(payload.written.length, 1);
  assert.equal(existsSync(workspacePath('ws-four')), false, 'the workspace layer was never created');

  const missing = await call(route, {
    method: 'POST',
    url: `${IMPORT_PATH}?session=s4&layer=workspace`,
    body: JSON.stringify({ ...document, layers: { user: document.layers.user } }),
  });
  assert.equal(missing.statusCode, 400);
  assert.equal(json(missing).code, 'missing-export-layer');
});

// #endregion

// #region the full backup round trip (g-074 / Revision 53)

/** The four parts of a document a round trip must preserve exactly. */
function backupParts(payload) {
  return {
    layers: payload.layers,
    workspaces: payload.workspaces,
    presets: payload.presets,
    preferences: payload.preferences,
  };
}

test('stage2: export -> import -> export is equivalent, for every layer, the library and the preferences', async () => {
  const workspaces = [workspaceWith('ws-a', 'sa'), workspaceWith('ws-b', 'sb')];
  const { route } = mount({ workspaces });
  seedUser([
    { name: CUSTOM_SECTION_NAME, action: 'append', text: 'MINE' },
    { name: 'legacy:frozen', action: 'replace', text: 'FROZEN' },
  ]);
  seedWorkspace('ws-a', [{ name: 'legacy:wa', action: 'hide' }]);
  seedWorkspace('ws-b', [{ name: CUSTOM_SECTION_NAME, action: 'replace', text: 'WB' }]);
  seedPresets({
    version: 1,
    presets: [{ id: 'p1', name: 'P1', action: 'replace', text: 'T1', createdAt: '2024-01-01T00:00:00.000Z', updatedAt: null }],
    applied: [{
      workspaceRoot: join(home, 'ws-b'),
      base: null,
      stack: [{ presetId: 'p1', appliedAt: null, action: 'replace', text: 'T1' }],
    }],
  });
  seedPreferences({
    updateCheck: false,
    assemblyNotice: true,
    downloadRegion: 'custom',
    downloadRegionRegistry: 'https://mirror.example/',
  });

  const before = json(await call(route, { url: `${EXPORT_PATH}?session=sa` }));
  const backup = {
    schema: before.schema,
    version: before.version,
    layers: before.layers,
    workspaces: before.workspaces,
    presets: before.presets,
    preferences: before.preferences,
  };
  assert.equal(before.workspaces.length, 2, 'both workspaces travel in one backup');

  // Wreck the whole installation the way a user would: rewrite the user layer,
  // empty both workspaces, drop the library and flip a preference.
  seedUser([{ name: CUSTOM_SECTION_NAME, action: 'replace', text: 'WRECKED' }]);
  seedWorkspace('ws-a', []);
  seedWorkspace('ws-b', []);
  seedPresets({ version: 1, presets: [], applied: [] });
  seedPreferences({ updateCheck: true });
  assert.equal(json(await call(route, { url: `${EXPORT_PATH}?session=sa` })).presets.presets.length, 0);

  const applied = json(await call(route, {
    method: 'POST',
    url: `${IMPORT_PATH}?session=sa`,
    body: JSON.stringify(backup),
  }));
  assert.equal(applied.applied, true);
  assert.equal(applied.unchanged, false);
  assert.deepEqual(applied.importedWorkspaces, [join(home, 'ws-b')], 'the layer view already covered ws-a');
  assert.equal(applied.presets.changed, true);
  assert.equal(applied.preferences.changed, true);
  assert.deepEqual(
    applied.written.slice().sort(),
    [userPath(), workspacePath('ws-a'), workspacePath('ws-b'), presetsPath(), preferencesPath()].sort(),
  );

  // The second export is the first one, part for part.
  const after = json(await call(route, { url: `${EXPORT_PATH}?session=sa` }));
  assert.deepEqual(backupParts(after), backupParts(before), 'export -> import -> export changes nothing');
  assert.deepEqual(JSON.parse(readFileSync(workspacePath('ws-a'), 'utf8')).overrides, [{ name: 'legacy:wa', action: 'hide' }]);
  assert.deepEqual(JSON.parse(readFileSync(workspacePath('ws-b'), 'utf8')).overrides, [{ name: CUSTOM_SECTION_NAME, action: 'replace', text: 'WB' }]);
});

test('stage2: the import write lock is gone — a frozen name is written, and the older format still imports', async () => {
  const { route } = mount();
  seedUser([{ name: 'local', action: 'hide' }]);
  // A version 1 backup, carrying a frozen name. Revision 7 answered 403 here;
  // Revision 53 applies it, because a backup that cannot be restored is not a
  // backup — while every field, layer name and path check still runs.
  const document = {
    schema: 'dsh-prompt-setting/export',
    version: 1,
    exportedAt: '2024-01-01T00:00:00.000Z',
    layers: {
      user: {
        overrides: [
          { name: 'project:alpha', action: 'replace', text: 'UNLOCKED' },
          { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'MINE' },
        ],
      },
    },
  };
  const before = fingerprints([userPath(), userHistoryPath()]);
  const dry = json(await call(route, { method: 'POST', url: `${IMPORT_PATH}?dryRun=true`, body: JSON.stringify(document) }));
  assert.deepEqual(dry.totals, { added: 2, replaced: 0, unchanged: 0, removed: 0, kept: 1 });
  assert.deepEqual(fingerprints([userPath(), userHistoryPath()]), before, 'the dry run still writes nothing');

  const res = await call(route, { method: 'POST', url: IMPORT_PATH, body: JSON.stringify(document) });
  assert.equal(res.statusCode, 200);
  const applied = json(res);
  assert.equal(applied.applied, true);
  assert.deepEqual(JSON.parse(readFileSync(userPath(), 'utf8')).overrides, [
    { name: 'local', action: 'hide' },
    { name: 'project:alpha', action: 'replace', text: 'UNLOCKED' },
    { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'MINE' },
  ]);
  const page = json(await call(route, { url: `${HISTORY_PATH}?layer=user` }));
  assert.deepEqual(page.records.map((record) => [record.name, record.origin]), [
    [CUSTOM_SECTION_NAME, 'import'],
    ['project:alpha', 'import'],
  ], 'an imported frozen entry is logged like any other write');
});

test('stage2: a workspace layer this profile does not register is skipped and declared, and the rest imports (R8)', async () => {
  // The registry lists one workspace, so「this root is not mine」is the answer
  // for the stranger — not「this profile has no workspaces」. Revision 54
  // (g-074 att-002): the owner's rule for a *shape-legal* root this machine has
  // never opened is「跳过」, so the rest of the document must still land.
  const registered = workspaceWith('ws-registered', 's1');
  const { route } = mount({ workspaces: [registered] });
  seedUser([{ name: 'local', action: 'hide' }]);
  seedPresets({ version: 1, presets: [], applied: [] });

  const stranger = join(home, 'stranger-workspace');
  const strangerPath = join(stranger, '.dsh-prompt-setting', 'overrides.json');
  const registeredPath = workspacePath('ws-registered');
  // A real layer file under a root this profile does not register: the skipped
  // entry must leave it byte-identical, which is the SHA-256 form of「zero
  // writes」and catches both "created" and "rewritten".
  mkdirSync(join(stranger, '.dsh-prompt-setting'), { recursive: true });
  writeFileSync(strangerPath, `${JSON.stringify({ version: 1, overrides: [{ name: 'keep-me', action: 'hide' }] }, null, 2)}\n`, 'utf8');
  const strangerBefore = fingerprint(strangerPath);

  const document = {
    schema: 'dsh-prompt-setting/export',
    version: 2,
    layers: { user: { overrides: [{ name: CUSTOM_SECTION_NAME, action: 'replace', text: 'FROM-BACKUP' }] } },
    workspaces: [
      { root: stranger, enabled: true, reason: null, overrides: [{ name: 'x', action: 'hide' }] },
      { root: registered.path, enabled: true, reason: null, overrides: [{ name: CUSTOM_SECTION_NAME, action: 'replace', text: 'WS-FROM-BACKUP' }] },
    ],
    presets: {
      version: 1,
      presets: [{ id: 'p1', name: 'P', action: 'replace', text: 'T', createdAt: null, updatedAt: null }],
      applied: [
        { workspaceRoot: stranger, base: null, stack: [{ presetId: 'p1', appliedAt: null, action: 'replace', text: 'T' }] },
        { workspaceRoot: registered.path, base: null, stack: [{ presetId: 'p1', appliedAt: null, action: 'replace', text: 'T' }] },
      ],
    },
    preferences: { updateCheck: false },
  };

  const res = await call(route, { method: 'POST', url: `${IMPORT_PATH}?session=s1`, body: JSON.stringify(document) });
  assert.equal(res.statusCode, 200, JSON.stringify(json(res)));
  const body = json(res);
  assert.deepEqual(
    body.skipped.map((entry) => [entry.layer, entry.entries]),
    [[`workspace:${stranger}`, 1], [`presets.applied:${stranger}`, 1]],
    'both unregistered roots are declared, with the R6 shape',
  );
  for (const entry of body.skipped) assert.ok(entry.reason.length > 0, 'every skip carries a sentence');

  // The rest of the document imported normally.
  assert.deepEqual(JSON.parse(readFileSync(userPath(), 'utf8')).overrides, [
    { name: 'local', action: 'hide' },
    { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'FROM-BACKUP' },
  ]);
  assert.deepEqual(JSON.parse(readFileSync(registeredPath, 'utf8')).overrides, [
    { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'WS-FROM-BACKUP' },
  ]);
  assert.deepEqual(
    JSON.parse(readFileSync(presetsPath(), 'utf8')).applied.map((record) => record.workspaceRoot),
    [registered.path],
    'the applied record that names a registered workspace survives the drop',
  );
  assert.equal(JSON.parse(readFileSync(preferencesPath(), 'utf8')).updateCheck, false);

  // Zero writes for the skipped entries: the stranger's own layer file is
  // byte-identical, and no temp file was left behind.
  assert.equal(fingerprint(strangerPath), strangerBefore, 'the skipped workspace layer was not touched');
  assert.deepEqual(
    JSON.parse(readFileSync(strangerPath, 'utf8')).overrides,
    [{ name: 'keep-me', action: 'hide' }],
    'and its text is the machine-local one, not the document\'s',
  );
  assert.deepEqual(tempFiles(home), []);

  // A dry run answers the same document the same way, and still writes nothing.
  const dry = await call(route, { method: 'POST', url: `${IMPORT_PATH}?session=s1&dryRun=true`, body: JSON.stringify(document) });
  assert.equal(dry.statusCode, 200);
  assert.deepEqual(
    json(dry).skipped.map((entry) => [entry.layer, entry.entries]),
    [[`workspace:${stranger}`, 1], [`presets.applied:${stranger}`, 1]],
  );
  assert.equal(fingerprint(strangerPath), strangerBefore);
});

test('stage2: a profile with no workspaceRegistry service skips the workspace entries instead of failing (R8)', async () => {
  // The other half of「not a workspace this profile registers」: this profile
  // cannot register any workspace at all. The document is still importable —
  // its user layer, library and preferences land — and the workspace-bound
  // entries are declared in `skipped` for the same reason as the cross-machine
  // case, with a reason that says which of the two happened.
  const { route } = mount({ omitWorkspaceRegistry: true });
  seedUser([{ name: 'local', action: 'hide' }]);
  seedPresets({ version: 1, presets: [], applied: [] });
  const stranger = join(home, 'no-registry-workspace');
  const strangerPath = join(stranger, '.dsh-prompt-setting', 'overrides.json');

  const document = {
    schema: 'dsh-prompt-setting/export',
    version: 2,
    layers: { user: { overrides: [{ name: CUSTOM_SECTION_NAME, action: 'replace', text: 'MINE' }] } },
    workspaces: [{
      root: stranger,
      enabled: true,
      reason: null,
      overrides: [{ name: CUSTOM_SECTION_NAME, action: 'replace', text: 'X' }],
    }],
    presets: {
      version: 1,
      presets: [{ id: 'p1', name: 'P', action: 'replace', text: 'T', createdAt: null, updatedAt: null }],
      applied: [{ workspaceRoot: stranger, base: null, stack: [{ presetId: 'p1', appliedAt: null, action: 'replace', text: 'T' }] }],
    },
  };
  const res = await call(route, { method: 'POST', url: IMPORT_PATH, body: JSON.stringify(document) });
  assert.equal(res.statusCode, 200, JSON.stringify(json(res)));
  const body = json(res);
  assert.deepEqual(body.skipped.map((entry) => entry.layer), [`workspace:${stranger}`, `presets.applied:${stranger}`]);
  for (const entry of body.skipped) {
    assert.match(entry.reason, /no workspaceRegistry service/, 'the reason names the real cause');
  }
  assert.deepEqual(JSON.parse(readFileSync(userPath(), 'utf8')).overrides, [
    { name: 'local', action: 'hide' },
    { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'MINE' },
  ], 'the user layer still imported');
  assert.deepEqual(
    JSON.parse(readFileSync(presetsPath(), 'utf8')).applied,
    [],
    'the applied record was dropped, not written',
  );
  assert.equal(fingerprint(strangerPath), 'missing', 'and nothing was created under the skipped root');
});

test('stage2: an unusable library or preference file is refused, never overwritten', async () => {
  // The library first.
  const first = mount();
  seedUser([{ name: 'local', action: 'hide' }]);
  mkdirSync(join(home, 'prompt-setting'), { recursive: true });
  writeFileSync(presetsPath(), '{ not json', 'utf8');
  const before = fingerprints([userPath(), userHistoryPath(), presetsPath()]);
  const refused = await call(first.route, {
    method: 'POST',
    url: IMPORT_PATH,
    body: JSON.stringify({
      schema: 'dsh-prompt-setting/export',
      version: 2,
      layers: { user: { overrides: [] } },
      presets: { version: 1, presets: [], applied: [] },
    }),
  });
  assert.equal(refused.statusCode, 409);
  assert.equal(json(refused).code, 'presets-not-writable');
  assert.deepEqual(fingerprints([userPath(), userHistoryPath(), presetsPath()]), before, 'nothing was written at all');

  // Then the preferences, in a mount of its own.
  const second = mount();
  seedUser([{ name: 'local', action: 'hide' }]);
  mkdirSync(join(home, 'prompt-setting'), { recursive: true });
  writeFileSync(preferencesPath(), '{ not json', 'utf8');
  const secondBefore = fingerprints([userPath(), userHistoryPath(), preferencesPath()]);
  const refusedToo = await call(second.route, {
    method: 'POST',
    url: IMPORT_PATH,
    body: JSON.stringify({
      schema: 'dsh-prompt-setting/export',
      version: 2,
      layers: { user: { overrides: [] } },
      preferences: { updateCheck: false },
    }),
  });
  assert.equal(refusedToo.statusCode, 409);
  assert.equal(json(refusedToo).code, 'preferences-not-writable');
  assert.deepEqual(fingerprints([userPath(), userHistoryPath(), preferencesPath()]), secondBefore);
});

test('stage2: a library this process cannot read is declared in exportScope instead of exported as empty', async () => {
  const { route } = mount();
  mkdirSync(join(home, 'prompt-setting'), { recursive: true });
  writeFileSync(presetsPath(), '{ not json', 'utf8');
  const payload = json(await call(route, { url: EXPORT_PATH }));
  assert.equal(payload.version, 2);
  assert.equal(payload.presets, null, 'an unreadable library is not carried as an empty one');
  assert.match(payload.exportScope.unavailable.presets, /invalid-json/);
  assert.equal(payload.exportScope.unavailable.preferences, null);
});

// #endregion

// #region g-074 R1 — `presets.applied[].workspaceRoot` is a path too

/**
 * A directory that looks like a workspace but is **not** in the registry, with a
 * real layer file in it — the victim of the review's PoC.
 * @param id - the directory name under the temp home.
 * @returns `{root, config, path}` for the victim.
 */
function unregisteredVictim(id = 'victim-not-registered') {
  const root = join(home, id);
  const directory = join(root, '.dsh-prompt-setting');
  mkdirSync(directory, { recursive: true });
  const path = join(directory, 'overrides.json');
  writeFileSync(path, `${JSON.stringify({
    version: 1,
    overrides: [{ name: CUSTOM_SECTION_NAME, action: 'replace', text: 'VICTIM-ORIGINAL' }],
  }, null, 2)}\n`, 'utf8');
  return { root, path };
}

/** The registered row the PoCs mount, so「not in the registry」is meaningful. */
function registeredRow() {
  return workspaceWith('ws-registered', 's1');
}

test('stage2: an imported library naming an unregistered workspace drops that record and writes nothing there (R1 PoC, R8)', async () => {
  const victim = unregisteredVictim();
  const { route } = mount({ workspaces: [registeredRow()] });
  seedPresets({ version: 1, presets: [], applied: [] });
  const victimBefore = fingerprint(victim.path);

  const document = {
    schema: 'dsh-prompt-setting/export',
    version: 2,
    layers: { user: { overrides: [] } },
    workspaces: [],
    presets: {
      version: 1,
      presets: [{ id: 'p1', name: 'P', action: 'replace', text: 'T', createdAt: null, updatedAt: null }],
      applied: [{ workspaceRoot: victim.root, base: null, stack: [{ presetId: 'p1', appliedAt: null, action: 'replace', text: 'T' }] }],
    },
  };
  const res = await call(route, { method: 'POST', url: IMPORT_PATH, body: JSON.stringify(document) });
  assert.equal(res.statusCode, 200, 'Revision 54 accepts the document; it skips the record');
  const body = json(res);
  assert.deepEqual(body.skipped.map((entry) => [entry.layer, entry.entries]), [[`presets.applied:${victim.root}`, 1]]);

  // The library is replaced as a whole, and the record the profile cannot
  // restore is not part of what is written — which is what keeps the
  // delete-preset route from ever being aimed at the victim later.
  const library = JSON.parse(readFileSync(presetsPath(), 'utf8'));
  assert.deepEqual(library.applied, [], 'the record is dropped, not carried');
  assert.deepEqual(library.presets.map((preset) => preset.id), ['p1'], 'the presets themselves are carried');
  assert.equal(fingerprint(victim.path), victimBefore, 'the unregistered layer was not touched');
  assert.deepEqual(tempFiles(home), []);

  // The dry run answers the same question, and still writes nothing.
  seedPresets({ version: 1, presets: [], applied: [] });
  const libraryBefore = fingerprint(presetsPath());
  const dry = await call(route, { method: 'POST', url: `${IMPORT_PATH}?dryRun=true`, body: JSON.stringify(document) });
  assert.equal(dry.statusCode, 200);
  assert.deepEqual(json(dry).skipped.map((entry) => [entry.layer, entry.entries]), [[`presets.applied:${victim.root}`, 1]]);
  assert.equal(fingerprint(presetsPath()), libraryBefore, 'a dry run wrote nothing');
  assert.equal(fingerprint(victim.path), victimBefore);
  assert.deepEqual(tempFiles(home), []);
});

test('stage2: deleting a preset never writes into an applied root the profile does not register (R1 PoC)', async () => {
  const victim = unregisteredVictim();
  const { route } = mount({ workspaces: [registeredRow()] });
  // Hand-written library, the shape the PoC's import produced before the fix:
  // one preset applied to a workspace this profile has never heard of. The read
  // face tolerates it (`normalizePresets`), so it reaches the delete route.
  seedPresets({
    version: 1,
    presets: [{ id: 'p1', name: 'P', action: 'replace', text: 'T', createdAt: null, updatedAt: null }],
    applied: [{ workspaceRoot: victim.root, base: null, stack: [{ presetId: 'p1', appliedAt: null, action: 'replace', text: 'T' }] }],
  });
  const libraryBefore = fingerprint(presetsPath());
  const victimBefore = fingerprint(victim.path);

  const res = await call(route, { method: 'DELETE', url: '/prompt-setting/presets?id=p1' });
  assert.equal(res.statusCode, 400, 'the delete is refused before phase 1 reads a layer');
  assert.equal(json(res).code, 'unknown-workspace-root');
  assert.equal(fingerprint(victim.path), victimBefore, 'the unregistered layer was NOT rewritten');
  assert.equal(fingerprint(presetsPath()), libraryBefore, 'and the preset is still in the library');
  assert.deepEqual(JSON.parse(readFileSync(presetsPath(), 'utf8')).presets.map((preset) => preset.id), ['p1']);
  assert.deepEqual(tempFiles(home), []);

  // A malformed root is refused the same way, without a shape check ever having
  // been applied to the stored record.
  seedPresets({
    version: 1,
    presets: [{ id: 'p1', name: 'P', action: 'replace', text: 'T', createdAt: null, updatedAt: null }],
    applied: [{ workspaceRoot: 'relative/dir', base: null, stack: [{ presetId: 'p1', appliedAt: null, action: 'replace', text: 'T' }] }],
  });
  const relative = await call(route, { method: 'DELETE', url: '/prompt-setting/presets?id=p1' });
  assert.equal(relative.statusCode, 400);
  assert.equal(json(relative).code, 'unknown-workspace-root');
  assert.equal(fingerprint(victim.path), victimBefore);
});

test('stage2: an export never publishes an unregistered applied root, and its own backup imports back (R1 PoC2)', async () => {
  const victim = unregisteredVictim();
  const registered = registeredRow();
  const { route } = mount({ workspaces: [registered] });
  seedUser([{ name: CUSTOM_SECTION_NAME, action: 'replace', text: 'MINE' }]);
  const victimBefore = fingerprint(victim.path);
  seedPresets({
    version: 1,
    presets: [{ id: 'p1', name: 'P', action: 'replace', text: 'T', createdAt: null, updatedAt: null }],
    applied: [
      { workspaceRoot: victim.root, base: null, stack: [{ presetId: 'p1', appliedAt: null, action: 'replace', text: 'T' }] },
      { workspaceRoot: registered.path, base: null, stack: [{ presetId: 'p1', appliedAt: null, action: 'replace', text: 'T' }] },
    ],
  });

  const payload = json(await call(route, { url: EXPORT_PATH }));
  assert.deepEqual(payload.workspaces.map((entry) => entry.root), [registered.path],
    'only a workspace the registry lists is published as a workspace layer');
  assert.deepEqual(payload.presets.applied.map((record) => record.workspaceRoot), [registered.path],
    'an applied record this profile cannot restore is not carried');
  assert.equal(payload.exportScope.omittedApplied, 1, 'and the omission is declared, not silent');
  assert.equal(fingerprint(victim.path), victimBefore, 'nothing the export did touched the victim');

  // The self-consistency the review asked for: the plugin's own backup is
  // accepted by the plugin's own import.
  const backup = {
    schema: payload.schema,
    version: payload.version,
    layers: payload.layers,
    workspaces: payload.workspaces,
    presets: payload.presets,
    preferences: payload.preferences,
  };
  const applied = await call(route, { method: 'POST', url: `${IMPORT_PATH}?session=s1`, body: JSON.stringify(backup) });
  assert.equal(applied.statusCode, 200, JSON.stringify(json(applied)));
  // The stored library still held the unrestorable record, so the import does
  // write — and what it writes is the record-free version the export produced.
  assert.equal(json(applied).presets.changed, true);
  assert.deepEqual(
    JSON.parse(readFileSync(presetsPath(), 'utf8')).applied.map((record) => record.workspaceRoot),
    [registered.path],
    'the record the profile cannot restore is gone after a round trip',
  );
  assert.equal(fingerprint(victim.path), victimBefore, 'the victim is still untouched');
});


// #region g-111 — a 0.4 workspace row (no path) resolves through environments.mainDirectory

test('stage2 g-111: export and import recognise a 0.4 workspace root through environments.mainDirectory', async () => {
  const root = join(home, 'ws-env');
  const rootPath = join(root, '.dsh-prompt-setting', 'overrides.json');
  mkdirSync(join(root, '.dsh-prompt-setting'), { recursive: true });
  writeFileSync(
    rootPath,
    `${JSON.stringify({ version: 1, overrides: [{ name: CUSTOM_SECTION_NAME, action: 'replace', text: 'ENV MINE' }] }, null, 2)}\n`,
    'utf8',
  );
  const row = { id: 'ws-env', title: 'ws-env', defaultEnvironmentId: 'env-1', sessionIds: ['s-env'] };
  const environments = { mainDirectory: (id) => (id === 'env-1' ? root : undefined) };
  const { route } = mount({ workspaces: [row], environments });

  const exported = json(await call(route, { url: EXPORT_PATH }));
  assert.deepEqual(exported.workspaces.map((entry) => entry.root), [root]);
  assert.deepEqual(exported.workspaces[0].overrides, [
    { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'ENV MINE' },
  ]);

  const document = {
    schema: exported.schema,
    version: exported.version,
    layers: { user: { overrides: [] } },
    workspaces: [{
      root,
      enabled: true,
      reason: null,
      overrides: [{ name: CUSTOM_SECTION_NAME, action: 'replace', text: 'ENV RESTORED' }],
    }],
    presets: exported.presets,
    preferences: exported.preferences,
  };
  const res = await call(route, { method: 'POST', url: `${IMPORT_PATH}?session=s-env`, body: JSON.stringify(document) });
  assert.equal(res.statusCode, 200, JSON.stringify(json(res)));
  assert.deepEqual(json(res).skipped, [], 'the 0.4 root is a registered root');
  assert.deepEqual(JSON.parse(readFileSync(rootPath, 'utf8')).overrides, [
    { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'ENV RESTORED' },
  ]);

  const stranger = join(home, 'stranger-env');
  const strangerPath = join(stranger, '.dsh-prompt-setting', 'overrides.json');
  const foreign = await call(route, {
    method: 'POST',
    url: IMPORT_PATH,
    body: JSON.stringify({
      schema: exported.schema,
      version: exported.version,
      layers: { user: { overrides: [] } },
      workspaces: [{ root: stranger, enabled: true, reason: null, overrides: [{ name: CUSTOM_SECTION_NAME, action: 'replace', text: 'NO' }] }],
    }),
  });
  assert.equal(foreign.statusCode, 200, JSON.stringify(json(foreign)));
  assert.deepEqual(json(foreign).skipped.map((entry) => entry.layer), [`workspace:${stranger}`]);
  assert.equal(existsSync(strangerPath), false, 'a root no mainDirectory names is skipped and never written');
});

// #endregion

// #region g-074 R2 — the preference half is held to the route's own rule

test('stage2: a registry address the route would refuse is not carried, and a document carrying one is refused (R2)', async () => {
  const { route } = mount();
  // A hand-edited preference file holding an address the download-region route
  // answers `400 registry-invalid` for. The export must not carry it: a value
  // the plugin refuses to store cannot become storable through a backup.
  seedPreferences({ updateCheck: false, downloadRegion: 'custom', downloadRegionRegistry: 'file:///etc' });
  const payload = json(await call(route, { url: EXPORT_PATH }));
  assert.equal(payload.preferences, null, 'the unusable preference document is not carried');
  assert.match(payload.exportScope.unavailable.preferences, /invalid-preference/);
  assert.equal(payload.exportScope.preferences, false);

  // The other direction: an incoming document carrying such an address is
  // `400 invalid-preference`, and nothing is written.
  const paths = [preferencesPath(), presetsPath(), userPath()];
  const before = fingerprints(paths);
  const refused = await call(route, {
    method: 'POST',
    url: IMPORT_PATH,
    body: JSON.stringify({
      schema: 'dsh-prompt-setting/export',
      version: 2,
      layers: { user: { overrides: [] } },
      preferences: { updateCheck: true, downloadRegionRegistry: 'file:///etc' },
    }),
  });
  assert.equal(refused.statusCode, 400);
  assert.equal(json(refused).code, 'invalid-preference');
  assert.deepEqual(fingerprints(paths), before);

  // A legal address still round-trips, verbatim: what the export carries is
  // what the import accepts and writes.
  seedPreferences({ updateCheck: false, downloadRegion: 'custom', downloadRegionRegistry: 'https://mirror.example/' });
  const legal = json(await call(route, { url: EXPORT_PATH }));
  assert.equal(legal.preferences.downloadRegionRegistry, 'https://mirror.example/');
  assert.equal(legal.exportScope.unavailable.preferences, null);
  const backup = {
    schema: legal.schema,
    version: legal.version,
    layers: legal.layers,
    workspaces: legal.workspaces,
    presets: legal.presets,
    preferences: legal.preferences,
  };
  const applied = await call(route, { method: 'POST', url: IMPORT_PATH, body: JSON.stringify(backup) });
  assert.equal(applied.statusCode, 200, JSON.stringify(json(applied)));
  assert.equal(json(applied).preferences.changed, false, 'a document this plugin produced is already what is stored');
});

// #endregion

// #region g-074 R6 — the `skipped` shape is contract (att-002 reads it)

test('stage2: an installation-level half left alone is counted by items, not by overrides (R6)', async () => {
  const workspaces = [workspaceWith('ws-a', 'sa'), workspaceWith('ws-b', 'sb')];
  const { route } = mount({ workspaces });
  const document = {
    schema: 'dsh-prompt-setting/export',
    version: 2,
    layers: { user: { overrides: [{ name: CUSTOM_SECTION_NAME, action: 'replace', text: 'X' }] } },
    workspaces: [
      {
        root: workspaces[0].path,
        enabled: true,
        reason: null,
        // Three overrides, so「entries === 3」would be the wrong reading of the
        // installation row below.
        overrides: [
          { name: 'a', action: 'replace', text: '1' },
          { name: 'b', action: 'hide' },
          { name: 'c', action: 'replace', text: '3' },
        ],
      },
      { root: workspaces[1].path, enabled: true, reason: null, overrides: [] },
    ],
    presets: {
      version: 1,
      presets: [
        { id: 'p1', name: 'P1', action: 'replace', text: 'T1', createdAt: null, updatedAt: null },
        { id: 'p2', name: 'P2', action: 'replace', text: 'T2', createdAt: null, updatedAt: null },
      ],
      applied: [],
    },
    preferences: { updateCheck: false },
  };

  const res = await call(route, {
    method: 'POST',
    url: `${IMPORT_PATH}?layer=user&dryRun=true&session=sa`,
    body: JSON.stringify(document),
  });
  assert.equal(res.statusCode, 200, JSON.stringify(json(res)));
  const payload = json(res);
  const installation = payload.skipped.find((entry) => entry.layer === 'installation');
  assert.ok(installation !== undefined, 'the installation half is reported in skipped');
  // 2 workspaces + 2 presets + 1 carried preferences = 5 items — NOT the 3
  // overrides the first workspace layer holds.
  assert.equal(installation.entries, 5, 'items left alone, not overrides');
  assert.match(installation.reason, /\?layer= limits this import/);
  assert.deepEqual(Object.keys(installation).sort(), ['entries', 'layer', 'reason'],
    'the three field names are the contract');

  // The three **reachable** sources each keep their own `layer` value, so the
  // domain exercised here is workspace | workspace:<root> | installation. (§11.2
  // also names `user`, which is a formal member only: `targetFor('user')`
  // resolves without throwing, so that row cannot be produced — see R7-4.)
  const noSession = await call(route, {
    method: 'POST',
    url: `${IMPORT_PATH}?dryRun=true`,
    body: JSON.stringify({
      schema: 'dsh-prompt-setting/export',
      version: 2,
      layers: { user: { overrides: [] }, workspace: { overrides: [] } },
    }),
  });
  const noSessionSkipped = json(noSession).skipped;
  assert.deepEqual(noSessionSkipped, [{
    layer: 'workspace',
    reason: 'layer "workspace" requires a "session" id to resolve the workspace root',
    entries: 0,
  }]);

  // A `workspaces[]` entry that carries no override is skipped on its own — it
  // is NOT a de-duplication, and it is the source the R6 case had left
  // unasserted.
  const emptyWorkspace = await call(route, {
    method: 'POST',
    url: `${IMPORT_PATH}?dryRun=true`,
    body: JSON.stringify({
      schema: 'dsh-prompt-setting/export',
      version: 2,
      layers: { user: { overrides: [] } },
      workspaces: [{ root: workspaces[1].path, enabled: true, reason: null, overrides: [] }],
    }),
  });
  assert.deepEqual(json(emptyWorkspace).skipped, [{
    layer: `workspace:${workspaces[1].path}`,
    reason: 'the document carries no override for this workspace layer',
    entries: 0,
  }]);

  // A session-resolved `workspace` view and a `workspaces[]` entry naming the
  // same file de-duplicate: the second is reported under `workspace:<root>`.
  const dedupe = await call(route, {
    method: 'POST',
    url: `${IMPORT_PATH}?dryRun=true&session=sa`,
    body: JSON.stringify({
      schema: 'dsh-prompt-setting/export',
      version: 2,
      layers: { user: { overrides: [] }, workspace: { overrides: [{ name: 'a', action: 'hide' }] } },
      workspaces: [{
        root: workspaces[0].path,
        enabled: true,
        reason: null,
        overrides: [{ name: 'a', action: 'hide' }],
      }],
    }),
  });
  assert.deepEqual(json(dedupe).skipped, [{
    layer: `workspace:${workspaces[0].path}`,
    reason: 'already covered by "workspace" in this document',
    entries: 1,
  }], 'the de-duplicated entry carries the override count it would have contributed');
});

// #endregion

// #region import atomicity — every rejection is proven with a hash

/** Documents that must all be refused, with the code each one must answer. */
function rejectedDocuments() {
  const shell = (over) => JSON.stringify({
    schema: 'dsh-prompt-setting/export',
    version: 2,
    layers: { user: { overrides: [] } },
    ...over,
  });
  return [
    ['not an object', JSON.stringify([1, 2, 3]), 'invalid-export'],
    ['wrong schema', JSON.stringify({ schema: 'nope', version: 1, layers: {} }), 'unknown-export-schema'],
    ['missing version', JSON.stringify({ schema: 'dsh-prompt-setting/export', layers: {} }), 'missing-export-version'],
    ['future version', JSON.stringify({ schema: 'dsh-prompt-setting/export', version: 99, layers: {} }), 'unsupported-export-version'],
    ['no layers', JSON.stringify({ schema: 'dsh-prompt-setting/export', version: 1 }), 'missing-export-layers'],
    [
      'bad action',
      JSON.stringify({ schema: 'dsh-prompt-setting/export', version: 1, layers: { user: { overrides: [{ name: CUSTOM_SECTION_NAME, action: 'delete', text: 'x' }] } } }),
      'unknown-action',
    ],
    [
      'missing text',
      JSON.stringify({ schema: 'dsh-prompt-setting/export', version: 1, layers: { user: { overrides: [{ name: CUSTOM_SECTION_NAME, action: 'replace' }] } } }),
      'missing-text',
    ],
    [
      'duplicate name',
      JSON.stringify({
        schema: 'dsh-prompt-setting/export',
        version: 1,
        layers: {
          user: {
            overrides: [
              { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'x' },
              { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'y' },
            ],
          },
        },
      }),
      'duplicate-name',
    ],
    [
      'oversized text',
      JSON.stringify({
        schema: 'dsh-prompt-setting/export',
        version: 1,
        layers: { user: { overrides: [{ name: CUSTOM_SECTION_NAME, action: 'replace', text: 'x'.repeat(200 * 1024 + 1) }] } },
      }),
      'text-too-large',
    ],
    // Revision 53 replaced the name-based write lock with validation. These are
    // the refusals that took its place: the layer-name whitelist, a path that
    // escapes, a path this profile does not own, and the two installation
    // documents' own schemas.
    ['an unknown layer name', shell({ layers: { user: { overrides: [] }, project: { overrides: [] } } }), 'unknown-export-layer'],
    ['a workspace root with a .. segment', shell({ workspaces: [{ root: '/tmp/../etc', overrides: [] }] }), 'invalid-workspace-root'],
    ['a relative workspace root', shell({ workspaces: [{ root: 'relative/dir', overrides: [] }] }), 'invalid-workspace-root'],
    ['the filesystem root', shell({ workspaces: [{ root: '/', overrides: [] }] }), 'invalid-workspace-root'],
    // Revision 54 (g-074 att-002) removed one entry from this list on purpose:
    // a root this profile does not *register* is no longer a rejection — it is
    // skipped and declared. What stays here is the **shape** half, which is
    // still refused whole; the cross-machine skip has its own cases above and
    // below, and the two must never be conflated.
    ['a workspace root with a control character', shell({ workspaces: [{ root: '/tmp/ctrl\u0001dir', overrides: [] }] }), 'invalid-workspace-root'],
    ['an unknown key on a workspace entry', shell({ workspaces: [{ root: '/tmp/elsewhere', overrides: [], extra: 1 }] }), 'invalid-export-workspace'],
    [
      'a malformed preset entry',
      shell({ presets: { version: 1, presets: [{ id: 'p1', name: 'P', action: 'hide', text: 'x' }], applied: [] } }),
      'unsupported-action',
    ],
    ['a duplicate preset id', shell({ presets: { version: 1, presets: [{ id: 'p1', name: 'P', action: 'replace', text: 'x' }, { id: 'p1', name: 'Q', action: 'replace', text: 'y' }], applied: [] } }), 'duplicate-preset-id'],
    ['an unknown preference key', shell({ preferences: { nope: true } }), 'unknown-preference'],
    ['a mistyped preference', shell({ preferences: { updateCheck: 'false' } }), 'invalid-preference'],
    [
      'a version 1 document carrying version 2 fields',
      JSON.stringify({
        schema: 'dsh-prompt-setting/export',
        version: 1,
        layers: { user: { overrides: [] } },
        presets: { version: 1, presets: [], applied: [] },
      }),
      'unexpected-export-field',
    ],
  ];
}

test('stage2: every rejected import leaves BOTH config files, the library and the history byte-identical', async () => {
  const workspaces = [workspaceWith('ws-five', 's5')];
  const { route } = mount({ workspaces });
  seedUser([{ name: 'local', action: 'replace', text: 'LOCAL TEXT' }]);
  seedWorkspace('ws-five', [{ name: 'w', action: 'hide' }]);
  seedPresets({ version: 1, presets: [{ id: 'p1', name: 'P', action: 'replace', text: 'LIB', createdAt: null, updatedAt: null }], applied: [] });
  seedPreferences({ updateCheck: false });
  const paths = [
    userPath(),
    userHistoryPath(),
    workspacePath('ws-five'),
    workspaceHistoryPath('ws-five'),
    presetsPath(),
    preferencesPath(),
  ];
  const before = fingerprints(paths);

  for (const [what, body, code] of rejectedDocuments()) {
    const res = await call(route, { method: 'POST', url: `${IMPORT_PATH}?session=s5`, body });
    assert.ok(res.statusCode >= 400 && res.statusCode < 500, `${what} must be a 4xx, got ${res.statusCode}`);
    assert.equal(json(res).code, code, `${what} must answer ${code}`);
    assert.deepEqual(fingerprints(paths), before, `${what} must not touch any file`);
    assert.deepEqual(tempFiles(home), [], `${what} must leave no temp file`);
    // A dry run refuses the very same document, with the same code: a dry run
    // answers the question the real run would answer (§11.1).
    const dry = await call(route, { method: 'POST', url: `${IMPORT_PATH}?session=s5&dryRun=true`, body });
    assert.equal(dry.statusCode, res.statusCode, `${what} must be refused by a dry run too`);
    assert.equal(json(dry).code, code, `${what} must answer ${code} on a dry run too`);
    assert.deepEqual(fingerprints(paths), before, `${what} must not be touched by the dry run either`);
  }

  // An unparsable body is refused by the JSON reader, before the document is
  // even looked at.
  const broken = await call(route, { method: 'POST', url: IMPORT_PATH, body: '{ not json' });
  assert.equal(broken.statusCode, 400);
  assert.equal(json(broken).code, 'invalid-json');
  assert.deepEqual(fingerprints(paths), before);
});

test('stage2: an over-large import body is a 413 and the existing config is untouched', async () => {
  const { route } = mount();
  seedUser([{ name: 'local', action: 'hide' }]);
  const before = fingerprints([userPath(), userHistoryPath()]);
  const oversize = JSON.stringify({
    schema: 'dsh-prompt-setting/export',
    version: 1,
    pad: 'x'.repeat(4 * 1024 * 1024 + 16),
    layers: { user: { overrides: [] } },
  });
  const res = await call(route, { method: 'POST', url: IMPORT_PATH, body: oversize });
  assert.equal(res.statusCode, 413);
  assert.equal(json(res).code, 'body-too-large');
  assert.deepEqual(fingerprints([userPath(), userHistoryPath()]), before);
  // The PUT cap is unchanged, and it is smaller than the import cap. The size
  // cap is checked while reading the body, so it wins over any write policy.
  const putTooLarge = await call(route, {
    method: 'PUT',
    url: OVERRIDES_PATH,
    body: JSON.stringify({ layer: 'user', section: { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'x' }, pad: 'y'.repeat(300 * 1024) }),
  });
  assert.equal(putTooLarge.statusCode, 413);
});

test('stage2: a layer that cannot be read is never overwritten by an import', async () => {
  const { route } = mount();
  mkdirSync(join(home, 'prompt-setting'), { recursive: true });
  writeFileSync(userPath(), '{ this is not json', 'utf8');
  const before = fingerprint(userPath());
  const res = await call(route, {
    method: 'POST',
    url: IMPORT_PATH,
    body: JSON.stringify({
      schema: 'dsh-prompt-setting/export',
      version: 1,
      layers: { user: { overrides: [{ name: CUSTOM_SECTION_NAME, action: 'replace', text: 'x' }] } },
    }),
  });
  assert.equal(res.statusCode, 409);
  assert.equal(json(res).code, 'layer-not-writable');
  assert.equal(fingerprint(userPath()), before);
});

test('stage2: an unresolvable workspace aborts the whole import, user layer included', async () => {
  const { route } = mount();
  seedUser([{ name: 'local', action: 'hide' }]);
  const before = fingerprints([userPath(), userHistoryPath()]);
  const res = await call(route, {
    method: 'POST',
    url: IMPORT_PATH,
    body: JSON.stringify({
      schema: 'dsh-prompt-setting/export',
      version: 1,
      layers: {
        user: { overrides: [{ name: CUSTOM_SECTION_NAME, action: 'replace', text: 'x' }] },
        workspace: { overrides: [{ name: CUSTOM_SECTION_NAME, action: 'replace', text: 'y' }] },
      },
    }),
  });
  assert.equal(res.statusCode, 400);
  assert.equal(json(res).code, 'workspace-unresolved');
  assert.deepEqual(fingerprints([userPath(), userHistoryPath()]), before, 'the user layer was not written either');
  assert.deepEqual(tempFiles(home), []);
});

test('stage2: an empty workspace layer with no session is skipped, not a failure', async () => {
  const { route } = mount();
  const res = await call(route, {
    method: 'POST',
    url: `${IMPORT_PATH}?dryRun=true`,
    body: JSON.stringify({
      schema: 'dsh-prompt-setting/export',
      version: 1,
      layers: {
        user: { overrides: [] },
        workspace: { overrides: [] },
      },
    }),
  });
  assert.equal(res.statusCode, 200);
  const payload = json(res);
  assert.deepEqual(payload.imported, ['user']);
  assert.equal(payload.skipped.length, 1);
  assert.equal(payload.skipped[0].layer, 'workspace');
  assert.match(payload.skipped[0].reason, /requires a "session"/);
});

// #endregion

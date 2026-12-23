/**
 * Route assertions for stage 1B, driven through a fake Host whose
 * `system-prompt` service reproduces the REAL semantics that matter here:
 * canonical ordering by `order`, an outermost-first waterfall whose `next()`
 * resolves the downstream value, and the post-waterfall `complete` collapse.
 *
 * These tests are the offline half of the acceptance evidence: they exercise
 * the whole host surface (fence, dispatch, 4xx/405, both layers, frozen
 * detection) without a Host restart.
 *
 * Run: `node --test test/`
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test, { afterEach, beforeEach } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { apply, inject, CUSTOM_SECTION_NAME } from '../index.js';
import { renderSections } from '../core/overrides.js';

const here = dirname(fileURLToPath(import.meta.url));
const PACKAGE_ROOT = join(here, '..');
/** The published bundle whose bytes the ping must fingerprint. */
const CLIENT_PATH = join(PACKAGE_ROOT, 'client.js');

const PING_PATH = '/prompt-setting/ping';
const SNAPSHOT_PATH = '/prompt-setting/snapshot';
const OVERRIDES_PATH = '/prompt-setting/overrides';
const IMPORT_PATH = '/prompt-setting/import';
const EXPORT_PATH = '/prompt-setting/export';
const UPDATE_CHECK_PATH = '/prompt-setting/update-check';
const UPDATE_APPLY_PATH = '/prompt-setting/update-apply';
const UPDATE_APPLY_CANCEL_PATH = '/prompt-setting/update-apply/cancel';
/** g-043:「下载区域」— the update source the user picks. */
const DOWNLOAD_REGION_PATH = '/prompt-setting/download-region';
/** g-060 (Revision 37): the preset library and its two workspace actions. */
const PRESETS_PATH = '/prompt-setting/presets';
const PRESETS_TAGS_PATH = '/prompt-setting/presets/tags';
const PRESETS_APPLY_PATH = '/prompt-setting/presets/apply';
const PRESETS_UNAPPLY_PATH = '/prompt-setting/presets/unapply';
/** g-062: the assembly-status notice and its switch. */
const ASSEMBLY_STATUS_PATH = '/prompt-setting/assembly-status';
/** g-042: the npm document, the GitHub fallback, and the registry's install spec. */
const REGISTRY_URL = 'https://registry.npmjs.org/dsh-prompt-setting';
const GITHUB_URL = 'https://api.github.com/repos/zangxx66/dsh-prompt-setting/releases/latest';
const TARBALL_URL = 'https://registry.npmjs.org/dsh-prompt-setting/-/dsh-prompt-setting-0.3.4.tgz';

/** Markers as documented in CONTRACT.md §14, written out independently. */
const BUILD_BEGIN = '/* @build-fingerprint:begin */';
const BUILD_END = '/* @build-fingerprint:end */';

/**
 * Independent recomputation of the build digest from the contract text.
 *
 * Deliberately **not** imported from `core/build.js`: this file is the oracle
 * for what the host answers, so it may not share the code under test. It is a
 * fresh FNV-1a 32 over the marker region, normalized the documented way.
 * @param text - the bundle text.
 * @returns `{hash, size}` or `null` when the markers are unusable.
 */
function independentBuildFingerprint(text) {
  let value = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  value = value.replace(/\r\n?/g, '\n');
  const from = value.indexOf(BUILD_BEGIN);
  const to = value.indexOf(BUILD_END);
  if (from === -1 || to === -1 || from >= to) return null;
  const region = value.slice(from + BUILD_BEGIN.length, to);
  let hash = 0x811c9dc5;
  for (let index = 0; index < region.length; index += 1) {
    hash = Math.imul(hash ^ region.charCodeAt(index), 0x01000193) >>> 0;
  }
  return { hash: hash.toString(16).padStart(8, '0'), size: region.length };
}

/** The sections a fresh fake Host registers, in registration order. */
const DEFAULT_SECTIONS = [
  { name: 'harness:identity', order: -1000, text: 'You are an AI agent powered by DeepSeek Harness.' },
  { name: 'deployment:persona-prefix', order: 0, text: '' },
  { name: 'project:alpha', order: 1000, text: 'ALPHA BODY' },
  { name: 'project:beta', order: 2000, text: 'BETA BODY' },
  { name: 'deployment:persona-suffix', order: 10200, text: '' },
];

/**
 * The section names an assembly of a mounted fake Host carries: the fixture
 * plus the one section the plugin registers for itself (Revision 7). Its order
 * (1000000) sorts it after every fixture entry, so it is always last.
 * @param extra - further names to append (an `append` override, a scoped
 *   section registered before it, …).
 * @returns the names in canonical order.
 */
function globalNames(extra = []) {
  return [...DEFAULT_SECTIONS.map((section) => section.name), ...extra, CUSTOM_SECTION_NAME];
}

let home;
let previousHome;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'dsh-prompt-setting-route-'));
  previousHome = process.env.DSH_HOME;
  process.env.DSH_HOME = home;
});

afterEach(() => {
  rmSync(home, { recursive: true, force: true });
  if (previousHome === undefined) delete process.env.DSH_HOME;
  else process.env.DSH_HOME = previousHome;
});

/** Minimal Node response double: records status, headers and body. */
function makeResponse() {
  return {
    statusCode: 0,
    headers: {},
    body: '',
    ended: false,
    setHeader(name, value) {
      this.headers[String(name).toLowerCase()] = String(value);
    },
    end(chunk) {
      this.body = chunk === undefined || chunk === null ? '' : String(chunk);
      this.ended = true;
    },
  };
}

/** Minimal Node request double: the handler reads these fields and the body stream. */
function makeRequest({ method = 'GET', url = PING_PATH, headers = {}, body } = {}) {
  const chunks = body === undefined ? [] : [Buffer.from(body)];
  return {
    method,
    url,
    headers,
    destroy() {},
    async *[Symbol.asyncIterator]() {
      for (const chunk of chunks) yield chunk;
    },
  };
}

/**
 * Mount the plugin against a fake Host.
 *
 * The fake `systemPrompt` reproduces the parts of the real service that matter
 * here: canonical ordering by `order`, scoped layers merged along a parent
 * chain (`complete` is a per-scope fact, so the chain matters), an
 * outermost-first waterfall, and the post-waterfall `complete` collapse.
 * @param options.sections - registered GLOBAL sections (defaults to {@link DEFAULT_SECTIONS}).
 * @param options.scopes - `[{key, parent?, sections}]` scoped registrations.
 * @param options.workspaces - `list()` rows for the fake workspace registry.
 * @param options.environments - the 0.4 `workspaceRegistry.environments` double, when a case needs it.
 * @param options.agents - Agent objects (each with an `id`); when omitted, one
 *   is derived for every session id the workspace rows declare.
 * @param options.omitAgents - mount in a profile with no `agents` service.
 * @param options.omitWorkspaceRegistry - mount in a profile with no workspace service.
 * @param options.omitConnection - mount without a connection service.
 * @param options.variables - the fake assembly's resolved variables.
 * @param options.beforeDispatch - awaited before each waterfall dispatch: the
 *   window in which a concurrent assembly could run.
 * @param options.host - the `apply` to mount; defaults to this package's. The
 *   build-stamp liveness test mounts a *copy* of the package so it can change
 *   the bundle on disk without touching the real `client.js`.
 * @param options.config - the loose plugin config handed to `apply`. Only the
 *   update routes read it (`updateCheck: {fetch, registry, …}`), which is how the
 *   g-042 route cases drive the real route offline.
 * @param options.sessions - a `sessions` service double (`get(id) → Session`).
 *   The snapshot's `committed` view reads `surface.systemNodes` + `eventAt`.
 * @param options.sessionData - a `sessionData` service double exposing
 *   `getStatesFromCache(header, keys)` (g-112 cold-session cache path).
 * @param options.sessionQuery - a `sessionQuery` service double exposing
 *   `readSession(sessionId)` (g-112 cold-session persisted-log path).
 * @returns the captured route plus the harness handles.
 */
function mount(options = {}) {
  const registered = (options.sections ?? DEFAULT_SECTIONS).map((section) => ({ ...section }));
  const scopes = new Map(
    (options.scopes ?? []).map((entry) => [entry.key, { parent: entry.parent, sections: entry.sections }]),
  );
  const agents = new Map(
    (
      options.agents ??
      (options.workspaces ?? []).flatMap((workspace) =>
        (workspace.sessionIds ?? []).map((id) => ({ id })),
      )
    ).map((agent) => [agent.id, agent]),
  );
  const listeners = [];
  const routes = [];
  /** Every `systemPrompt.section()` this mount registered, with its disposer. */
  const sectionRegistrations = [];
  /** Every effect disposer this mount handed back, in registration order. */
  const cleanups = [];
  let disposed = 0;
  let sectionsDisposed = 0;
  const registry = options.workspaces === undefined ? undefined : {
    list: () => options.workspaces,
    ...(options.environments === undefined ? {} : { environments: options.environments }),
  };
  const agentRegistry = options.omitAgents === true ? undefined : { get: (id) => agents.get(id) };

  const systemPrompt = {
    /**
     * Reproduces the shipped `section()`: a live registration in the global
     * layer plus its own disposer. Since Revision 7 the plugin registers one
     * section during `apply`, and `close()` below is how a test observes that
     * registration being undone.
     *
     * Revision 9 note: `registered` keeps the definition **by reference**,
     * because the shipped `NamedEntries` does (`insert(name, section)` stores
     * the object it was handed) and every `assemble` re-reads
     * `section.interpolate` off it. A shallow copy here would make the fake host
     * insensitive to the one mutation the switch performs, i.e. it would let a
     * broken runtime toggle pass. `sectionRegistrations` still snapshots the
     * value as registered, so "registered with interpolate:false" stays
     * assertable after the switch has flipped.
     */
    section(definition) {
      sectionRegistrations.push({ ...definition });
      registered.push(definition);
      return () => {
        const at = registered.findIndex((entry) => entry.name === definition.name);
        if (at >= 0) registered.splice(at, 1);
        sectionsDisposed += 1;
      };
    },
    /** Reproduces the shipped assemble(): scope merge, order, waterfall, collapse. */
    async assemble(context = {}) {
      if (typeof options.beforeDispatch === 'function') await options.beforeDispatch(context);
      // Scoped layers along the parent chain, nearest scope last, exactly like
      // ScopedLayers.merge — which is what makes `complete` a per-scope fact.
      const chain = [];
      for (let cursor = context?.scope; cursor !== undefined && cursor !== null; cursor = scopes.get(cursor)?.parent) {
        chain.push(cursor);
      }
      const merged = new Map(registered.map((section) => [section.name, section]));
      for (const key of chain.reverse()) {
        for (const section of scopes.get(key)?.sections ?? []) merged.set(section.name, section);
      }
      const sorted = [...merged.values()].sort(
        (left, right) => left.order - right.order || (left.name < right.name ? -1 : left.name > right.name ? 1 : 0),
      );
      const completeSection = sorted.find((section) => section.complete === true);
      const assembly = {
        sections: sorted.map((section) => ({
          name: section.name,
          // 0.2.3: `order` is required on every assembled section and is the
          // sort key the service applies after the waterfall.
          order: section.order,
          text: typeof section.text === 'function' ? section.text(context) : section.text,
          ...(section.interpolate === undefined ? {} : { interpolate: section.interpolate }),
          // 0.3.0: the shipped assemble copies a registration's transition
          // notices onto the assembled section too (`if (section.replacement
          // !== void 0) assembled.replacement = section.replacement`); g-106
          // relies on that copy, so the double has to carry it as well.
          ...(section.replacement === undefined ? {} : { replacement: section.replacement }),
          ...(section.complete === true ? { complete: true } : {}),
        })),
        contexts: options.contexts ?? [],
        tools: [],
        variables: options.variables ?? {},
      };
      // Only the assemble waterfall's own listeners take part. Since g-062 the
      // plugin also listens to `agent/pre-step`, `session/event` and
      // `session/disposed`; the shipped dispatcher routes an event to the
      // listeners registered for **its** name, so a harness that queued every
      // callback would hand an agent event the waterfall's `(assembly, context,
      // next)` arguments.
      const queue = listeners
        .filter((listener) => listener.name === 'system-prompt/assemble')
        .map((listener) => listener.callback);
      const inner = () => Promise.resolve(assembly);
      const next = () => {
        const callback = queue.shift() ?? inner;
        return callback(assembly, context, next);
      };
      const transformed = await next();
      if (completeSection === undefined) return transformed;
      // 0.2.3 restores the registered complete section (order and complete flag
      // included) and re-sorts the surviving sections by `order`.
      return {
        ...transformed,
        sections: [{
          name: completeSection.name,
          order: completeSection.order,
          text: completeSection.text,
          complete: true,
        }],
      };
    },
  };

  const ctx = {
    // The snapshot's `committed` view reads the session log through this service.
    sessions: options.sessions,
    // 0.2.3's Connection has `admit()`, not `requestRejection()`. The route's
    // auth is declared on `webServer.register`; the handler only checks the
    // service exists. Deliberately no `requestRejection` member: a regression
    // that calls it throws, which is what the route tests would catch.
    connection:
      options.omitConnection === true
        ? undefined
        : { admit: options.admit ?? (() => ({ peer: { id: 'test-peer' } })) },
    webServer: {
      register(route) {
        routes.push(route);
        return () => {
          disposed += 1;
        };
      },
    },
    systemPrompt,
    get(name) {
      if (name === 'workspaceRegistry') return registry;
      if (name === 'agents') return agentRegistry;
      if (name === 'sessionData') return options.sessionData;
      if (name === 'sessionQuery') return options.sessionQuery;
      return undefined;
    },
    on(name, callback, listenerOptions) {
      // Emulates the shipped `ctx.on`: registration order IS waterfall order
      // (outermost first), except that `{prepend: true}` unshifts the listener
      // into the front — which is how Revision 8's keeper becomes the outermost
      // one without touching the listener registered before it.
      const listener = { name, callback, options: listenerOptions };
      if (listenerOptions?.prepend === true) listeners.unshift(listener);
      else listeners.push(listener);
      return () => {
        const at = listeners.indexOf(listener);
        if (at >= 0) listeners.splice(at, 1);
      };
    },
    effect(factory) {
      const disposer = factory();
      cleanups.push(disposer);
      return disposer;
    },
  };
  (options.host ?? apply)(ctx, options.config);
  return {
    ctx,
    routes,
    route: routes[0],
    disposedCount: () => disposed,
    listeners,
    agents,
    registered,
    systemPrompt,
    sectionRegistrations,
    sectionsDisposedCount: () => sectionsDisposed,
    /**
     * Dispatch one host event to this mount's listeners, by event name — the
     * shipped dispatcher's routing rule (`agent/pre-step`, `session/event`,
     * `session/disposed` since g-062).
     * @param name - the event name.
     * @param args - the listener arguments, after the event name.
     */
    emit(name, ...args) {
      const matched = listeners.filter((listener) => listener.name === name);
      for (const listener of matched) listener.callback(...args);
      return matched.length;
    },
    /**
     * Undo every effect this mount registered, newest first — the unmount path
     * cordis takes when the plugin's fiber is disposed. It exists so a test can
     * assert "nothing this mount registered outlives the unmount", which is
     * criterion 1 of g-014 for the section registration.
     */
    unmount() {
      for (const disposer of cleanups.splice(0).reverse()) disposer();
    },
  };
}

/** Call the prefix route with a request double. */
async function call(route, options = {}) {
  const res = makeResponse();
  await route.handler(makeRequest(options), res);
  return res;
}

/** Parse a response body. */
function json(res) {
  return JSON.parse(res.body);
}

/** The user layer's config path for the current temp DSH_HOME. */
function userPath() {
  return join(home, 'prompt-setting', 'overrides.json');
}

/** Write a raw file, creating its directory. */
function writeRaw(path, text) {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, text, 'utf8');
}

/** SHA-256 of a file, or `missing` — the byte-identity assertion's currency. */
function sha256(path) {
  return existsSync(path) ? createHash('sha256').update(readFileSync(path)).digest('hex') : 'missing';
}

/** Create one workspace directory with a config file and return its registry row. */
function workspaceWith(id, sessionId, config) {
  const root = join(home, id);
  mkdirSync(root, { recursive: true });
  if (config !== undefined) {
    mkdirSync(join(root, '.dsh-prompt-setting'), { recursive: true });
    writeFileSync(
      join(root, '.dsh-prompt-setting', 'overrides.json'),
      JSON.stringify(config),
      { encoding: 'utf8', flag: 'w' },
    );
  }
  return { id, path: root, title: id, createdAt: '2024-01-01T00:00:00.000Z', updatedAt: '2024-01-01T00:00:00.000Z', sessionIds: [sessionId] };
}

/**
 * One workspace row whose root lists **several** sessions (g-091).
 *
 * The everyday shape: one workspace directory hosts many conversations, all of
 * them reading the same `.dsh-prompt-setting/overrides.json`.
 * @param id - the workspace id and directory name.
 * @param sessionIds - every session the root lists.
 * @returns the registry row.
 */
function workspaceWithSessions(id, sessionIds) {
  const root = join(home, id);
  mkdirSync(root, { recursive: true });
  return {
    id,
    path: root,
    title: id,
    createdAt: '2024-01-01T00:00:00.000Z',
    updatedAt: '2024-01-01T00:00:00.000Z',
    sessionIds: [...sessionIds],
  };
}

test('host: injects webServer, connection and the hard systemPrompt dependency', () => {
  assert.deepEqual(inject, ['webServer', 'connection', 'systemPrompt']);
});

test('host: one prefix route owns the /prompt-setting prefix and both effects dispose', () => {
  const harness = mount();
  assert.equal(harness.routes.length, 1);
  assert.equal(harness.route.kind, 'prefix');
  assert.equal(harness.route.path, '/prompt-setting');
});

test('host: GET /prompt-setting/ping reports the renderer and the live client build stamp', async () => {
  const { route } = mount();
  const res = await call(route);
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers['content-type'], 'application/json; charset=utf-8');
  assert.equal(res.headers['cache-control'], 'no-store');
  const payload = json(res);
  assert.deepEqual(Object.keys(payload).sort(), [
    'clientBuild',
    'clientRenderer',
    'clientReportedAt',
    // g-036: the launch shape the page selects its restart copy with. This
    // mount names no profile, so the enum's third state is the honest one.
    'launchKind',
    'ok',
    'plugin',
    // Revision 17: the repository URL the page links the version to, derived
    // from this package's own manifest.
    'repositoryUrl',
    'time',
    'version',
  ]);
  assert.equal(payload.ok, true);
  assert.equal(payload.clientRenderer, null);
  assert.equal(payload.launchKind, 'unknown');

  // The stamp is the digest of the bytes on disk *now*, so an independent
  // recomputation of the real file must agree field for field — a constant, a
  // stale copy or a different algorithm would all show up here.
  const bytes = readFileSync(CLIENT_PATH, 'utf8');
  const oracle = independentBuildFingerprint(bytes);
  assert.notEqual(oracle, null, 'the published bundle carries a usable marker region');
  // g-045: the main digest cannot see a chunk — those bytes are not in the main
  // factory's `toString()` — so the same answer carries the host's digest for
  // every chunk file it really serves. Independently recomputed here, in
  // file-name order, because a manifest the host got wrong would be read by the
  // page as a stale bundle.
  const chunkFiles = readdirSync(PACKAGE_ROOT)
    .filter((name) => /^client\.[A-Za-z0-9][A-Za-z0-9._-]*\.js$/.test(name))
    .sort();
  assert.ok(chunkFiles.includes('client.history.js'), 'the 「版本历史」 chunk is part of the published set');
  assert.deepEqual(payload.clientBuild, {
    hash: oracle.hash,
    size: oracle.size,
    mtime: statSync(CLIENT_PATH).mtime.toISOString(),
    chunks: chunkFiles.map((name) => {
      const path = join(PACKAGE_ROOT, name);
      const chunkOracle = independentBuildFingerprint(readFileSync(path, 'utf8'));
      assert.notEqual(chunkOracle, null, `${name} carries a usable marker region`);
      return {
        name,
        hash: chunkOracle.hash,
        size: chunkOracle.size,
        mtime: statSync(path).mtime.toISOString(),
      };
    }),
  });
  assert.match(payload.clientBuild.hash, /^[0-9a-f]{8}$/);
  // Two probes answer the same thing while the file is unchanged.
  assert.deepEqual(json(await call(route)).clientBuild, payload.clientBuild);

  const reported = json(await call(route, { url: `${PING_PATH}?renderer=primitives` }));
  assert.equal(reported.clientRenderer, 'primitives');
  assert.equal(json(await call(route, { url: `${PING_PATH}?renderer=../../etc/passwd` })).clientRenderer, 'primitives');
});

test('host: the build stamp is re-read on every ping, and is null when the bundle is unreadable', async () => {
  // Mount a *copy* of the package: the only honest way to prove "no cache" is
  // to change the bytes the host serves between two probes, and the real
  // `client.js` must never be edited by a test.
  const copyRoot = mkdtempSync(join(tmpdir(), 'dsh-prompt-setting-build-'));
  try {
    for (const file of ['index.js', 'client.js', 'package.json']) {
      copyFileSync(join(PACKAGE_ROOT, file), join(copyRoot, file));
    }
    // `core/` and `locale/` are part of the runtime module graph (g-106: the
    // host notice dictionaries are imported from `locale/host/`), so the copy
    // must carry them or the copied entry cannot even be imported.
    for (const directory of ['core', 'locale']) {
      cpSync(join(PACKAGE_ROOT, directory), join(copyRoot, directory), { recursive: true });
    }
    const copiedClient = join(copyRoot, 'client.js');
    const copiedHost = await import(pathToFileURL(join(copyRoot, 'index.js')).href);
    const { route } = mount({ host: copiedHost.apply });

    const first = json(await call(route));
    const bytes = readFileSync(copiedClient, 'utf8');
    assert.deepEqual(first.clientBuild.hash, independentBuildFingerprint(bytes).hash);

    // One character, same length, inside the region.
    const at = bytes.indexOf(BUILD_BEGIN) + BUILD_BEGIN.length + 100;
    const edited = `${bytes.slice(0, at)}${bytes[at] === 'x' ? 'y' : 'x'}${bytes.slice(at + 1)}`;
    writeFileSync(copiedClient, edited, 'utf8');
    const second = json(await call(route));
    assert.equal(second.clientBuild.size, first.clientBuild.size, 'the edit is length-preserving');
    assert.notEqual(
      second.clientBuild.hash,
      first.clientBuild.hash,
      'a changed bundle must change the next ping: a cached stamp would not',
    );
    assert.equal(second.clientBuild.hash, independentBuildFingerprint(edited).hash);

    // A bundle that cannot be read is「未知」— a 200 with `clientBuild: null`,
    // never a 500 and never a fabricated digest (which would read as「过期」).
    rmSync(copiedClient);
    const missing = await call(route);
    assert.equal(missing.statusCode, 200);
    assert.equal(json(missing).clientBuild, null);
    assert.equal(json(missing).ok, true);
  } finally {
    rmSync(copyRoot, { recursive: true, force: true });
  }
});

test('host: method, path and fence failure modes are unchanged for every route', async () => {
  const { route } = mount();
  const rejected = await call(route, { method: 'POST' });
  assert.equal(rejected.statusCode, 405);
  assert.equal(rejected.headers.allow, 'GET');

  const unknown = await call(route, { url: '/prompt-setting/nope' });
  assert.equal(unknown.statusCode, 404);
  assert.equal(json(unknown).code, 'not-found');

  // 0.2.3 moved admission to the carrier: the route declares `auth: 'required'`
  // explicitly (the default, stated as contract) and the carrier answers 401/403
  // before the handler. `requestRejection` is not part of the route's world any
  // more — the mount's Connection exposes only `admit`, so a regression that
  // calls the removed method would throw a TypeError here.
  assert.equal(route.auth, 'required', 'the route states its auth policy, never inherits it silently');
  assert.equal(typeof route.handler, 'function');
  // Carrier semantics, modelled around this very registration: no authenticated
  // peer for a route that requires one ⇒ 401; the handler is not entered.
  const gated = (candidate, authenticated) => async (options) => {
    if (candidate.auth === 'required' && authenticated !== true) {
      return { statusCode: 401, headers: {}, body: 'unauthorized' };
    }
    return call(candidate, options);
  };
  const unauthenticated = await gated(route, false)({});
  assert.equal(unauthenticated.statusCode, 401, 'an unauthenticated request is refused by the carrier');
  assert.equal(unauthenticated.body, 'unauthorized');
  const authenticated = await gated(route, true)({});
  assert.equal(authenticated.statusCode, 200, 'an authenticated request reaches the handler');

  // Fail closed when the service the auth depends on is absent: the carrier
  // cannot authenticate, so the handler refuses with 503 instead of serving.
  const unfenced = await call(mount({ omitConnection: true }).route);
  assert.equal(unfenced.statusCode, 503);
  assert.equal(json(unfenced).code, 'trust-fence-unavailable');

  // A wrong method never records a renderer report.
  const bad = await call(route, { method: 'POST', url: `${PING_PATH}?renderer=fallback` });
  assert.equal(bad.statusCode, 405);
  assert.equal(json(await call(route)).clientRenderer, null);
});

test('host: wrong methods on the new routes answer 405 with the full allow list', async () => {
  const { route } = mount();
  const snapshot = await call(route, { method: 'POST', url: SNAPSHOT_PATH });
  assert.equal(snapshot.statusCode, 405);
  assert.equal(snapshot.headers.allow, 'GET');
  const overrides = await call(route, { method: 'POST', url: OVERRIDES_PATH });
  assert.equal(overrides.statusCode, 405);
  assert.equal(overrides.headers.allow, 'GET, PUT, DELETE');
  // The two update routes (g-030/g-032) keep their own method tables — asserted
  // here, on a host with no transport at all, so the 405 really is decided before
  // any check could run.
  const check = await call(route, { method: 'POST', url: UPDATE_CHECK_PATH });
  assert.equal(check.statusCode, 405);
  assert.equal(check.headers.allow, 'GET, PUT');
  const apply = await call(route, { method: 'DELETE', url: UPDATE_APPLY_PATH });
  assert.equal(apply.statusCode, 405);
  assert.equal(apply.headers.allow, 'GET, POST');
  const cancel = await call(route, { method: 'GET', url: UPDATE_APPLY_CANCEL_PATH });
  assert.equal(cancel.statusCode, 405);
  assert.equal(cancel.headers.allow, 'POST');
  // g-043: the download-region route has its own table, and — like the check's —
  // the 405 is decided before any probe could run (this mount has no transport).
  const region = await call(route, { method: 'DELETE', url: DOWNLOAD_REGION_PATH });
  assert.equal(region.statusCode, 405);
  assert.equal(region.headers.allow, 'GET, PUT');
  // g-060: the preset library's three paths, on the same rule — the method table
  // is decided before any library or layer file could be read, so a wrong method
  // costs nothing and touches nothing.
  const presets = await call(route, { method: 'POST', url: PRESETS_PATH });
  assert.equal(presets.statusCode, 405);
  assert.equal(presets.headers.allow, 'GET, PUT, DELETE');
  const presetsApply = await call(route, { method: 'DELETE', url: PRESETS_APPLY_PATH });
  assert.equal(presetsApply.statusCode, 405);
  assert.equal(presetsApply.headers.allow, 'POST');
  const presetsUnapply = await call(route, { method: 'GET', url: PRESETS_UNAPPLY_PATH });
  assert.equal(presetsUnapply.statusCode, 405);
  assert.equal(presetsUnapply.headers.allow, 'POST');
  // g-082: the library's tag set is a fourth path on the same rule.
  const presetsTags = await call(route, { method: 'GET', url: PRESETS_TAGS_PATH });
  assert.equal(presetsTags.statusCode, 405);
  assert.equal(presetsTags.headers.allow, 'PUT, DELETE');
});

// #region the update routes take the npm path first (g-042)

/**
 * A stub transport that tells the two upstreams apart by URL and records what it
 * was asked — the offline evidence for which path a route really took.
 *
 * The default body is the **real packument shape** (measured 2026-10-08): no
 * top-level `dist`, the artifact at `versions[<version>].dist.tarball`.
 * @param handler - `(url) => body`; the default is the canonical npm document.
 * @returns `{fetch, calls}`.
 */
function updateTransport(handler) {
  const calls = [];
  const fetch = async (url) => {
    const target = String(url);
    calls.push(target);
    const body = typeof handler === 'function'
      ? handler(target)
      : {
          'dist-tags': { latest: '0.3.4' },
          versions: { '0.3.4': { version: '0.3.4', dist: { tarball: TARBALL_URL } } },
        };
    return { ok: true, status: 200, json: async () => body };
  };
  return { fetch, calls };
}

test('update route: the check answers from npm, and names its source', async () => {
  const transport = updateTransport();
  const { route } = mount({ config: { updateCheck: { fetch: transport.fetch } } });
  const res = await call(route, { url: UPDATE_CHECK_PATH });
  assert.equal(res.statusCode, 200);
  const body = json(res);
  assert.equal(body.source, 'npm');
  assert.equal(body.hasUpdate, true, 'this package is 0.3.3 and the registry says 0.3.4');
  assert.equal(body.latest, '0.3.4');
  assert.equal(body.tarball, TARBALL_URL);
  assert.deepEqual(transport.calls, [REGISTRY_URL], 'GitHub is not asked while npm answers');
});

test('update route: a registry that cannot answer falls back to GitHub, still 200', async () => {
  const calls = [];
  const failing = async (url) => {
    const target = String(url);
    calls.push(target);
    // A *failure* on the registry is what makes the fallback run; GitHub then
    // answers the release the check reports.
    if (target === REGISTRY_URL) return { ok: false, status: 503, json: async () => ({ message: 'down' }) };
    return { ok: true, status: 200, json: async () => ({ tag_name: 'v0.3.4', html_url: null }) };
  };
  const { route } = mount({ config: { updateCheck: { fetch: failing } } });
  const res = await call(route, { url: UPDATE_CHECK_PATH });
  assert.equal(res.statusCode, 200);
  const body = json(res);
  assert.equal(body.source, 'github');
  assert.equal(body.hasUpdate, true);
  assert.equal(body.latest, '0.3.4');
  assert.equal(body.tarball, null);
  assert.deepEqual(calls, [REGISTRY_URL, GITHUB_URL], 'npm first, GitHub second');
});

test('update route: an untrustworthy registry tarball is refused before any package manager', async () => {
  // The refusal is decided from the check payload alone, so this mount has no
  // `pluginManager` at all: if the route needed one it would answer
  // `installer-unavailable`, which is exactly what this asserts it does not do.
  const transport = updateTransport(() => ({
    'dist-tags': { latest: '0.3.4' },
    versions: { '0.3.4': { version: '0.3.4', dist: { tarball: 'https://evil.test/pkg.zip' } } },
  }));
  const { route } = mount({ config: { updateCheck: { fetch: transport.fetch } } });
  const res = await call(route, {
    method: 'POST',
    url: UPDATE_APPLY_PATH,
    headers: { 'content-type': 'application/json' },
    body: '{}',
  });
  assert.equal(res.statusCode, 200);
  const body = json(res);
  assert.equal(body.ok, false);
  assert.equal(body.code, 'asset-unverified');
  assert.match(body.message, /dist\.tarball/);
  // An npm answer's `releaseUrl` is null, so the refusal itself has to carry a
  // clickable manual route (g-042 review fix) — the release page, which is the
  // same shape and the same label a GitHub refusal has always used.
  assert.equal(body.manual.releaseUrl, 'https://github.com/zangxx66/dsh-prompt-setting/releases/tag/0.3.4');
  assert.deepEqual(transport.calls, [REGISTRY_URL], 'nothing was probed and nothing was installed');
});

test('snapshot: reports the base and effective sections in the real assembly order', async () => {
  const { route } = mount();
  const res = await call(route, { url: SNAPSHOT_PATH });
  assert.equal(res.statusCode, 200);
  const payload = json(res);
  assert.equal(payload.ok, true);
  assert.equal(payload.mounted, true);
  assert.equal(Number.isNaN(Date.parse(payload.generatedAt)), false);
  assert.deepEqual(Object.keys(payload).sort(), [
    'base', 'committed', 'completeSections', 'contexts', 'effective', 'experiments', 'frozen',
    'frozenReason', 'frozenScope', 'frozenScopeReason', 'frozenSection', 'generatedAt', 'layers',
    'mounted', 'multipleComplete', 'ok', 'probeCrossCheck', 'rendered', 'renderedResolved',
    'unresolvedLiteral', 'unresolvedThrowing', 'unresolvedVariables',
  ]);
  // 0.2.3's second view: without a sessions service the committed fold is
  // explicitly unavailable, never silently empty.
  assert.equal(payload.committed.available, false);
  assert.match(payload.committed.reason, /no session/);
  assert.deepEqual(payload.contexts, { sections: [] });
  assert.deepEqual(payload.completeSections, []);
  assert.equal(payload.multipleComplete, false);
  // No ?session=: the verdict describes the unscoped assembly, and it says so.
  assert.equal(payload.frozenScope, 'global');
  assert.equal(payload.frozenScopeReason, null);

  assert.deepEqual(payload.base.sections.map((section) => section.name), globalNames());
  assert.deepEqual(payload.base.sections.map((section) => section.index), [0, 1, 2, 3, 4, 5]);
  // No override is registered, so the effective view mirrors the base and every
  // section is overridable. `complete: false` is PROVEN here: a multi-section
  // assembly means no complete section is active (one would collapse it to one).
  // The plugin's own section is part of the view — it renders to nothing, which
  // is exactly why the `rendered` assertion below is unchanged by Revision 7.
  assert.deepEqual(payload.effective.sections.map((section) => [section.name, section.index, section.applied, section.action]), [
    ['harness:identity', 0, false, null],
    ['deployment:persona-prefix', 1, false, null],
    ['project:alpha', 2, false, null],
    ['project:beta', 3, false, null],
    ['deployment:persona-suffix', 4, false, null],
    [CUSTOM_SECTION_NAME, 5, false, null],
  ]);
  assert.deepEqual(payload.base.sections.map((section) => section.complete), [false, false, false, false, false, false]);
  assert.equal(payload.effective.sections.every((section) => section.overridable === true), true);
  assert.equal(payload.effective.sections.every((section) => section.reason === null), true);
  assert.equal(payload.rendered, 'You are an AI agent powered by DeepSeek Harness.\n\nALPHA BODY\n\nBETA BODY');
  assert.equal(payload.frozen, false);
  assert.equal(payload.frozenSection, null);
  assert.equal(payload.frozenReason, null);
});

test('snapshot: no ?session= disables the workspace layer with an explained reason', async () => {
  const { route } = mount({ workspaces: [workspaceWith('ws', 's1', { version: 1, overrides: [{ name: 'project:alpha', action: 'hide' }] })] });
  const payload = json(await call(route, { url: SNAPSHOT_PATH }));
  assert.deepEqual(payload.layers.user.enabled, true);
  assert.equal(payload.layers.user.path, userPath());
  assert.equal(payload.layers.user.reason, null);
  assert.equal(payload.layers.workspace.enabled, false);
  assert.equal(payload.layers.workspace.path, null);
  assert.match(payload.layers.workspace.reason, /no \?session=/);
  assert.equal(payload.effective.sections.some((section) => section.name === 'project:alpha' && section.applied), false);
});

test('snapshot: an unresolvable session explains the workspace layer instead of guessing a path', async () => {
  const { route } = mount({ workspaces: [workspaceWith('ws', 's1', { version: 1, overrides: [] })] });
  const payload = json(await call(route, { url: `${SNAPSHOT_PATH}?session=ghost` }));
  assert.equal(payload.layers.workspace.enabled, false);
  assert.match(payload.layers.workspace.reason, /no workspace owns session "ghost"/);
});

test('D1: a complete section registered in the SESSION scope freezes that session, not the global view', async () => {
  // The real shape: a preset registers a standing scope, the session's agent
  // scope is composed under it, and `complete` is inherited through the chain.
  const presetScope = {};
  const agent = { id: 'locked-session' };
  const { route } = mount({
    agents: [agent],
    scopes: [
      { key: presetScope, sections: [{ name: 'preset:locked', order: 500, text: 'LOCKED BODY', complete: true }] },
      { key: agent, parent: presetScope, sections: [{ name: 'session:own', order: 600, text: 'SESSION BODY' }] },
    ],
  });

  const session = json(await call(route, { url: `${SNAPSHOT_PATH}?session=locked-session` }));
  assert.equal(session.frozenScope, 'session');
  assert.equal(session.frozenScopeReason, null);
  assert.equal(session.frozen, true);
  assert.equal(session.frozenSection, 'preset:locked');
  assert.match(session.frozenReason, /single complete section "preset:locked"/);
  assert.equal(session.rendered, 'LOCKED BODY');
  // The scoped sections are visible, and none claims to be overridable.
  assert.equal(session.base.sections.some((section) => section.name === 'preset:locked'), true);
  assert.equal(session.base.sections.some((section) => section.name === 'session:own'), true);
  assert.equal(session.base.sections.find((section) => section.name === 'preset:locked').complete, true);
  assert.equal(session.effective.sections.every((section) => section.overridable === false), true);

  // The SAME mount, without ?session=, must NOT report the session's freeze.
  const global = json(await call(route, { url: SNAPSHOT_PATH }));
  assert.equal(global.frozenScope, 'global');
  assert.equal(global.frozen, false);
  assert.equal(global.frozenSection, null);
  assert.equal(global.rendered.includes('LOCKED BODY'), false);
  assert.equal(global.base.sections.some((section) => section.name === 'preset:locked'), false);
  assert.equal(global.effective.sections.every((section) => section.overridable === true), true);
});

test('D1: a session whose agent is not active says so instead of silently reporting the global view', async () => {
  const presetScope = {};
  const { route } = mount({
    agents: [],
    scopes: [{ key: presetScope, sections: [{ name: 'preset:locked', order: 500, text: 'LOCKED', complete: true }] }],
  });
  const payload = json(await call(route, { url: `${SNAPSHOT_PATH}?session=gone` }));
  assert.equal(payload.frozenScope, 'global');
  assert.equal(payload.frozen, false);
  assert.match(payload.frozenScopeReason, /no active agent/);
  assert.match(payload.frozenScopeReason, /would not be visible here/);
});

test('D1: a profile with no agents service also says so', async () => {
  const { route } = mount({ omitAgents: true });
  const payload = json(await call(route, { url: `${SNAPSHOT_PATH}?session=s1` }));
  assert.equal(payload.frozenScope, 'global');
  assert.match(payload.frozenScopeReason, /agents service is not available/);
});

test('D2a: a concurrent UNSCOPED assembly cannot steal the probe config', async () => {
  let nested = null;
  let armed = false;
  const harness = mount({
    beforeDispatch: async () => {
      // Run once, in the window between arming the probe and its dispatch.
      if (armed) return;
      armed = true;
      nested = await harness.ctx.systemPrompt.assemble();
    },
  });
  const payload = json(await call(harness.route, { url: SNAPSHOT_PATH }));

  assert.notEqual(nested, null, 'the concurrent assembly must actually have run');
  assert.deepEqual(nested.sections.map((section) => section.name), globalNames());
  assert.equal(
    nested.sections.some((section) => section.name.startsWith('__dsh-prompt-setting-probe__')),
    false,
    'the probe section must never leak into another caller assembly',
  );
  // And the probe's own observation is unaffected.
  assert.equal(payload.mounted, true);
  assert.equal(payload.frozen, false);
  assert.equal(payload.base.sections.length, globalNames().length);
});

test('D2b: a concurrent turn for the SAME agent cannot steal the session probe config', async () => {
  const agent = { id: 's1' };
  let nested = null;
  let armed = false;
  const harness = mount({
    agents: [agent],
    beforeDispatch: async (context) => {
      // A real turn for the same session: same scope object, NEW context object.
      if (armed || context?.scope !== agent) return;
      armed = true;
      nested = await harness.ctx.systemPrompt.assemble({ agent, scope: agent });
    },
  });
  const payload = json(await call(harness.route, { url: `${SNAPSHOT_PATH}?session=s1` }));

  assert.notEqual(nested, null, 'the concurrent turn must actually have run');
  assert.deepEqual(nested.sections.map((section) => section.name), globalNames());
  assert.equal(
    nested.sections.some((section) => section.name.startsWith('__dsh-prompt-setting-probe__')),
    false,
    'a real turn sharing the scope object must not receive the probe section',
  );
  assert.equal(payload.frozenScope, 'session');
  assert.equal(payload.mounted, true);
  assert.equal(payload.frozen, false);
  assert.equal(payload.base.sections.length, globalNames().length);
});

test('D2c: the probe consumes exactly one config, and only for its own context', async () => {
  const harness = mount();
  // Two sequential probes (as one snapshot runs) must not leak into a third,
  // unconsumed assembly.
  json(await call(harness.route, { url: SNAPSHOT_PATH }));
  const plain = await harness.ctx.systemPrompt.assemble();
  assert.deepEqual(plain.sections.map((section) => section.name), globalNames());
  const withEmptyContext = await harness.ctx.systemPrompt.assemble({});
  assert.deepEqual(
    withEmptyContext.sections.map((section) => section.name),
    globalNames(),
  );
});

test('snapshot: a profile with no workspaceRegistry disables only the workspace layer', async () => {
  const { route } = mount({ omitWorkspaceRegistry: true });
  const payload = json(await call(route, { url: `${SNAPSHOT_PATH}?session=s1` }));
  assert.equal(payload.layers.workspace.enabled, false);
  assert.match(payload.layers.workspace.reason, /workspaceRegistry service is not available/);
  assert.equal(payload.layers.user.enabled, true);
  assert.equal(payload.mounted, true);
});

test('snapshot: the workspace layer is applied and marked with its layer', async () => {
  const workspace = workspaceWith('ws', 's1', {
    version: 1,
    overrides: [{ name: 'project:alpha', action: 'replace', text: 'WS ALPHA' }],
  });
  const { route } = mount({ workspaces: [workspace] });
  const payload = json(await call(route, { url: `${SNAPSHOT_PATH}?session=s1` }));
  assert.equal(payload.layers.workspace.enabled, true);
  assert.equal(payload.layers.workspace.path, join(workspace.path, '.dsh-prompt-setting', 'overrides.json'));
  assert.equal(payload.layers.workspace.reason, null);
  const alpha = payload.effective.sections.find((section) => section.name === 'project:alpha');
  assert.deepEqual([alpha.text, alpha.applied, alpha.action, alpha.overrideLayer, alpha.overridable], [
    'WS ALPHA', true, 'replace', 'workspace', true,
  ]);
  assert.match(payload.rendered, /WS ALPHA/);
  assert.doesNotMatch(payload.rendered, /ALPHA BODY/);
});


/**
 * One DSH 0.4.0-alpha.1 workspace row: no `path`, only `defaultEnvironmentId`.
 * Its directory is the default environment's main directory, provided by the
 * `environments` face of the same registry (workspace store v3).
 * @param id - the workspace id and directory name.
 * @param sessionId - the session the workspace owns.
 * @param environmentId - the default environment id the row points at.
 * @returns `{row, environments, root}`.
 */
function workspaceWithEnvironment(id, sessionId, environmentId = `${id}-env`) {
  const root = join(home, id);
  mkdirSync(root, { recursive: true });
  return {
    root,
    row: { id, title: id, defaultEnvironmentId: environmentId, sessionIds: [sessionId] },
    environments: {
      mainDirectory(wanted) {
        if (wanted !== environmentId) throw new Error(`unknown environment ${wanted}`);
        return root;
      },
    },
  };
}

test('g-111 snapshot/overrides: a 0.4 row (no path) resolves the default environment main directory and round-trips', async () => {
  const fixture = workspaceWithEnvironment('ws-env', 's-env');
  const overridesPath = join(fixture.root, '.dsh-prompt-setting', 'overrides.json');
  mkdirSync(dirname(overridesPath), { recursive: true });
  writeFileSync(
    overridesPath,
    `${JSON.stringify({ version: 1, overrides: [{ name: CUSTOM_SECTION_NAME, action: 'replace', text: 'ENV MINE' }] }, null, 2)}\n`,
    'utf8',
  );
  const { route } = mount({ workspaces: [fixture.row], environments: fixture.environments });

  const snapshot = json(await call(route, { url: `${SNAPSHOT_PATH}?session=s-env` }));
  assert.equal(snapshot.layers.workspace.enabled, true);
  assert.equal(snapshot.layers.workspace.path, overridesPath, 'mainDirectory replaces the removed workspace.path');
  assert.equal(snapshot.layers.workspace.reason, null);
  const before = snapshot.effective.sections.find((section) => section.name === CUSTOM_SECTION_NAME);
  assert.equal(before.text, 'ENV MINE');
  assert.equal(before.applied, true);
  assert.equal(before.overrideLayer, 'workspace');
  assert.match(snapshot.rendered, /ENV MINE/);

  const read = json(await call(route, { url: `${OVERRIDES_PATH}?session=s-env` }));
  assert.equal(read.workspace.path, overridesPath);
  assert.deepEqual(read.workspace.overrides, [
    { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'ENV MINE' },
  ]);
  assert.deepEqual(read.merged.overrides.map((entry) => [entry.name, entry.layer, entry.text]), [
    [CUSTOM_SECTION_NAME, 'workspace', 'ENV MINE'],
  ]);

  const saved = await call(route, {
    method: 'PUT',
    url: OVERRIDES_PATH,
    body: JSON.stringify({
      layer: 'workspace',
      session: 's-env',
      section: { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'ENV ROUNDTRIP' },
    }),
  });
  assert.equal(saved.statusCode, 200);
  assert.deepEqual(JSON.parse(readFileSync(overridesPath, 'utf8')).overrides, [
    { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'ENV ROUNDTRIP' },
  ]);
  const afterSnapshot = json(await call(route, { url: `${SNAPSHOT_PATH}?session=s-env` }));
  assert.equal(
    afterSnapshot.effective.sections.find((section) => section.name === CUSTOM_SECTION_NAME).text,
    'ENV ROUNDTRIP',
  );
  const afterRead = json(await call(route, { url: `${OVERRIDES_PATH}?session=s-env` }));
  assert.deepEqual(afterRead.workspace.overrides, [
    { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'ENV ROUNDTRIP' },
  ]);
});

test('g-111 workspace: the legacy workspace.path row still resolves when the 0.4 environments face exists', async () => {
  const workspace = workspaceWith('ws-legacy', 's-legacy', {
    version: 1,
    overrides: [{ name: CUSTOM_SECTION_NAME, action: 'replace', text: 'LEGACY MINE' }],
  });
  let calls = 0;
  const environments = { mainDirectory() { calls += 1; return '/should/not/be/used'; } };
  const { route } = mount({ workspaces: [workspace], environments });
  const payload = json(await call(route, { url: `${SNAPSHOT_PATH}?session=s-legacy` }));
  assert.equal(payload.layers.workspace.enabled, true);
  assert.equal(payload.layers.workspace.path, join(workspace.path, '.dsh-prompt-setting', 'overrides.json'));
  assert.equal(calls, 0, 'no defaultEnvironmentId: the new API is never consulted for a legacy row');
});

test('g-111 workspace: missing defaultEnvironmentId / environments / mainDirectory failures degrade with the cause and write nothing', async () => {
  const base = { id: 'ws-env', title: 'ws-env', sessionIds: ['s-env'] };
  const cases = [
    ['no defaultEnvironmentId', { ...base }, { mainDirectory: () => { throw new Error('must not be called'); } }, /defaultEnvironmentId/],
    ['no environments face', { ...base, defaultEnvironmentId: 'env-1' }, undefined, /workspaceRegistry\.environments/],
    ['mainDirectory throws', { ...base, defaultEnvironmentId: 'env-1' }, { mainDirectory: () => { throw new Error('env lookup exploded'); } }, /mainDirectory.*env lookup exploded/],
    ['mainDirectory returns no directory', { ...base, defaultEnvironmentId: 'env-1' }, { mainDirectory: () => undefined }, /returned no directory/],
    ['environments has no mainDirectory', { ...base, defaultEnvironmentId: 'env-1' }, {}, /mainDirectory/],
  ];
  for (const [label, row, environments, pattern] of cases) {
    const { route } = mount(environments === undefined ? { workspaces: [row] } : { workspaces: [row], environments });
    const snapshot = json(await call(route, { url: `${SNAPSHOT_PATH}?session=s-env` }));
    assert.equal(snapshot.layers.workspace.enabled, false, label);
    assert.equal(snapshot.layers.workspace.path, null, label);
    assert.match(snapshot.layers.workspace.reason, pattern, label);
    const put = await call(route, {
      method: 'PUT',
      url: OVERRIDES_PATH,
      body: JSON.stringify({
        layer: 'workspace',
        session: 's-env',
        section: { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'SHOULD NOT LAND' },
      }),
    });
    assert.equal(put.statusCode, 400, label);
    assert.equal(json(put).code, 'workspace-unresolved', label);
    assert.match(json(put).message, pattern, label);
    assert.equal(existsSync(join(home, 'ws-env', '.dsh-prompt-setting')), false, `${label}: no guessed directory was written`);
    assert.equal(readdirSync(home).length, 0, `${label}: nothing was created under DSH_HOME`);
  }
});

test('g-111 workspace: an unresolved 0.4 row never borrows or writes another registered root', async () => {
  const other = workspaceWith('ws-other', 's-other', {
    version: 1,
    overrides: [{ name: CUSTOM_SECTION_NAME, action: 'replace', text: 'OTHER' }],
  });
  const brokenRow = { id: 'ws-broken', title: 'ws-broken', defaultEnvironmentId: 'env-broken', sessionIds: ['s-broken'] };
  const environments = { mainDirectory() { throw new Error('environment missing'); } };
  const { route } = mount({ workspaces: [brokenRow, other], environments });
  const otherPath = join(other.path, '.dsh-prompt-setting', 'overrides.json');
  const before = readFileSync(otherPath, 'utf8');
  const snapshot = json(await call(route, { url: `${SNAPSHOT_PATH}?session=s-broken` }));
  assert.equal(snapshot.layers.workspace.enabled, false);
  assert.equal(snapshot.layers.workspace.path, null);
  assert.match(snapshot.layers.workspace.reason, /environment missing/);
  assert.match(snapshot.rendered, /ALPHA BODY/, 'the other workspace override was not applied');
  const put = await call(route, {
    method: 'PUT',
    url: OVERRIDES_PATH,
    body: JSON.stringify({
      layer: 'workspace',
      session: 's-broken',
      section: { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'BAD' },
    }),
  });
  assert.equal(put.statusCode, 400);
  assert.equal(json(put).code, 'workspace-unresolved');
  assert.equal(readFileSync(otherPath, 'utf8'), before, 'the other workspace layer is byte-identical');
});

test('snapshot: replace, hide and append all show up in the effective view', async () => {
  const workspace = workspaceWith('ws', 's1', {
    version: 1,
    overrides: [
      { name: 'project:alpha', action: 'replace', text: 'NEW ALPHA' },
      { name: 'project:beta', action: 'hide' },
      { name: 'project:gamma', action: 'append', text: 'GAMMA', order: 0 },
    ],
  });
  const { route } = mount({ workspaces: [workspace] });
  const payload = json(await call(route, { url: `${SNAPSHOT_PATH}?session=s1` }));
  assert.deepEqual(payload.effective.sections.map((section) => [section.name, section.index, section.applied, section.action]), [
    ['project:gamma', 0, true, 'append'],
    ['harness:identity', 1, false, null],
    ['deployment:persona-prefix', 2, false, null],
    ['project:alpha', 3, true, 'replace'],
    // 0.2.3 retracts with an empty body, so the hidden section keeps its slot.
    ['project:beta', 4, true, 'hide'],
    ['deployment:persona-suffix', 5, false, null],
    // The plugin's own section is registered last and no override targets it,
    // so it sits at its real index, empty and unapplied.
    [CUSTOM_SECTION_NAME, 6, false, null],
  ]);
  assert.equal(payload.effective.sections.find((section) => section.name === 'project:beta').text, '');
  assert.equal(payload.rendered.includes('BETA BODY'), false);
  assert.match(payload.rendered, /^GAMMA\n\nYou are an AI agent/);
});

test('snapshot: the workspace layer overrides the user layer for the same section', async () => {
  const workspace = workspaceWith('ws', 's1', {
    version: 1,
    overrides: [{ name: 'project:alpha', action: 'replace', text: 'WS ALPHA' }],
  });
  // The user layer's `project:alpha` entry can only be a pre-Revision-7 one, so
  // it is seeded the way the escape hatch documents: a hand edit of the file.
  // The write route still sees it (read-only) and a reserved-name write joins it.
  writeUserConfig([{ name: 'project:alpha', action: 'replace', text: 'USER ALPHA' }]);
  const { route } = mount({ workspaces: [workspace] });
  const put = await call(route, {
    method: 'PUT',
    url: OVERRIDES_PATH,
    body: JSON.stringify({ layer: 'user', section: { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'MINE' } }),
  });
  assert.equal(put.statusCode, 200);

  const read = json(await call(route, { url: `${OVERRIDES_PATH}?session=s1` }));
  assert.deepEqual(read.merged.overrides.map((entry) => [entry.name, entry.layer, entry.text]), [
    ['project:alpha', 'workspace', 'WS ALPHA'],
    [CUSTOM_SECTION_NAME, 'user', 'MINE'],
  ]);
  assert.deepEqual(read.user.overrides, [
    { name: 'project:alpha', action: 'replace', text: 'USER ALPHA' },
    { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'MINE' },
  ]);
  assert.deepEqual(read.workspace.overrides, [{ name: 'project:alpha', action: 'replace', text: 'WS ALPHA' }]);

  const alpha = json(await call(route, { url: `${SNAPSHOT_PATH}?session=s1` }))
    .effective.sections.find((section) => section.name === 'project:alpha');
  assert.deepEqual([alpha.text, alpha.overrideLayer], ['WS ALPHA', 'workspace']);

  // Without a session the same user-layer override is the one that applies.
  const alone = json(await call(route, { url: SNAPSHOT_PATH }))
    .effective.sections.find((section) => section.name === 'project:alpha');
  assert.deepEqual([alone.text, alone.overrideLayer], ['USER ALPHA', 'user']);
});

test('snapshot: a complete section is reported as frozen, with no silent failure', async () => {
  const sections = [...DEFAULT_SECTIONS, { name: 'preset:locked', order: 500, text: 'LOCKED BODY', complete: true }];
  const workspace = workspaceWith('ws', 's1', {
    version: 1,
    overrides: [
      { name: 'preset:locked', action: 'replace', text: 'IGNORED' },
      { name: 'project:alpha', action: 'hide' },
    ],
  });
  const { route } = mount({ sections, workspaces: [workspace] });
  const payload = json(await call(route, { url: `${SNAPSHOT_PATH}?session=s1` }));
  assert.equal(payload.frozen, true);
  assert.equal(payload.frozenSection, 'preset:locked');
  assert.match(payload.frozenReason, /single complete section "preset:locked"/);
  assert.equal(payload.rendered, 'LOCKED BODY');
  // Every registered section is still listed — the fixture's five, the complete
  // one, and the plugin's own registration — and none claims to be overridable.
  assert.equal(payload.base.sections.length, sections.length + 1);
  assert.equal(payload.base.sections.at(-1).name, CUSTOM_SECTION_NAME);
  assert.equal(payload.effective.sections.every((section) => section.overridable === false), true);
  // The discarded replace is explicit, not silent.
  const locked = payload.effective.sections.find((section) => section.name === 'preset:locked');
  assert.deepEqual([locked.text, locked.applied, locked.action, locked.overrideLayer], ['LOCKED BODY', false, 'replace', 'workspace']);
  assert.match(locked.reason, /single complete section/);
  // `complete` is now proven, not guessed.
  assert.equal(payload.base.sections.find((section) => section.name === 'preset:locked').complete, true);
  assert.equal(payload.base.sections.find((section) => section.name === 'project:alpha').complete, false);
});

test('snapshot: a scope whose only section is complete is caught by the probe alone', async () => {
  const sections = [{ name: 'preset:only', order: 100, text: 'ONLY BODY', complete: true }];
  const { route } = mount({ sections });
  const clean = json(await call(route, { url: SNAPSHOT_PATH }));
  assert.equal(clean.frozen, true);
  assert.equal(clean.frozenSection, 'preset:only');
  assert.match(clean.frozenReason, /single complete section "preset:only"/);
  const only = clean.effective.sections.find((section) => section.name === 'preset:only');
  assert.deepEqual([only.text, only.applied, only.overridable], ['ONLY BODY', false, false]);
  assert.equal(clean.base.sections.find((section) => section.name === 'preset:only').complete, true);
});

test('snapshot: the probe section never leaks into the rendered prompt', async () => {
  const { route } = mount();
  const payload = json(await call(route, { url: SNAPSHOT_PATH }));
  assert.equal(payload.rendered.includes('probe'), false);
  assert.equal(payload.base.sections.some((section) => section.name.includes('probe')), false);
  assert.equal(payload.effective.sections.some((section) => section.name.includes('probe')), false);
  // The probe is a read-only observation: nothing was written for it.
  assert.deepEqual(json(await call(route, { url: OVERRIDES_PATH })).user.overrides, []);
  assert.throws(() => readFileSync(userPath(), 'utf8'), /ENOENT/);
});

test('snapshot: sections missing from the render are listed instead of silently vanishing', async () => {
  const sections = [{ name: 'preset:only', order: 100, text: 'ONLY BODY', complete: true }];
  const { route } = mount({ sections: [...sections, { name: 'twin', order: 200, text: 'TWIN' }] });
  const payload = json(await call(route, { url: SNAPSHOT_PATH }));
  const twin = payload.effective.sections.find((section) => section.name === 'twin');
  assert.equal(twin.index, null);
  assert.equal(twin.overridable, false);
  assert.match(twin.reason, /single complete section "preset:only"/);
});

test('overrides GET: both layers plus the merged list', async () => {
  const workspace = workspaceWith('ws', 's1', {
    version: 1,
    overrides: [{ name: 'project:beta', action: 'hide' }],
  });
  const { route } = mount({ workspaces: [workspace] });
  const payload = json(await call(route, { url: `${OVERRIDES_PATH}?session=s1` }));
  assert.equal(payload.ok, true);
  assert.deepEqual(payload.user, { layer: 'user', enabled: true, path: userPath(), reason: null, overrides: [] });
  assert.equal(payload.workspace.enabled, true);
  assert.deepEqual(payload.workspace.overrides, [{ name: 'project:beta', action: 'hide' }]);
  assert.deepEqual(payload.merged.overrides.map((entry) => [entry.name, entry.layer]), [['project:beta', 'workspace']]);
});

test('g-054 overrides GET: each layer view keeps its own entry when both name the same section', async () => {
  // Both files hold the reserved section, and the fixture has no per-layer view
  // that leaks. The merged list deduplicates by name (workspace wins) — that is
  // the *assembly's* list — while `user.overrides` / `workspace.overrides` are
  // what 「我的 Prompt」 reads to describe each layer's own file.
  const workspace = workspaceWith('ws', 's1');
  const { route } = mount({ workspaces: [workspace] });
  const put = (layer, text, session) =>
    call(route, {
      method: 'PUT',
      url: OVERRIDES_PATH,
      body: JSON.stringify({
        layer,
        ...(session === undefined ? {} : { session }),
        section: { name: CUSTOM_SECTION_NAME, action: 'replace', text },
      }),
    });
  assert.equal((await put('user', 'USER MINE')).statusCode, 200);
  assert.equal((await put('workspace', 'WS MINE', 's1')).statusCode, 200);

  const payload = json(await call(route, { url: `${OVERRIDES_PATH}?session=s1` }));
  assert.deepEqual(payload.user.overrides, [
    { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'USER MINE' },
  ]);
  assert.deepEqual(payload.workspace.overrides, [
    { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'WS MINE' },
  ]);
  // One entry per section name in the assembly's list, and it is the workspace's.
  assert.deepEqual(
    payload.merged.overrides.map((entry) => [entry.name, entry.layer, entry.text]),
    [[CUSTOM_SECTION_NAME, 'workspace', 'WS MINE']],
  );

  // Without a session the workspace layer is inactive; the user view is
  // unaffected, so the user-layer box still has its text to read.
  const alone = json(await call(route, { url: OVERRIDES_PATH }));
  assert.deepEqual(alone.user.overrides, [
    { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'USER MINE' },
  ]);
  assert.deepEqual(alone.workspace.overrides, []);
});

test('g-057 snapshot: a blank workspace reserved section does not blank the user layer text', async () => {
  // THE production bug, at the assembly layer: the user file holds the real
  // text and the workspace file holds the same name with `text: ""`. Before
  // Revision 35 the workspace entry blanked the section and the user's text
  // never reached a prompt in that workspace.
  const workspace = workspaceWith('ws', 's1');
  const { route } = mount({ workspaces: [workspace] });
  const put = (layer, text, session) =>
    call(route, {
      method: 'PUT',
      url: OVERRIDES_PATH,
      body: JSON.stringify({
        layer,
        ...(session === undefined ? {} : { session }),
        section: { name: CUSTOM_SECTION_NAME, action: 'replace', text },
      }),
    });
  assert.equal((await put('user', 'USER MINE')).statusCode, 200);
  assert.equal((await put('workspace', '', 's1')).statusCode, 200);

  // Both files really are on disk in the two-layer shape (the fixture, not a
  // hand-built merge) — this is what makes the payload below evidence.
  assert.deepEqual(JSON.parse(readFileSync(userPath(), 'utf8')).overrides, [
    { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'USER MINE' },
  ]);
  const wsPath = join(workspace.path, '.dsh-prompt-setting', 'overrides.json');
  assert.deepEqual(JSON.parse(readFileSync(wsPath, 'utf8')).overrides, [
    { name: CUSTOM_SECTION_NAME, action: 'replace', text: '' },
  ]);

  const payload = json(await call(route, { url: `${SNAPSHOT_PATH}?session=s1` }));
  const custom = payload.effective.sections.find((section) => section.name === CUSTOM_SECTION_NAME);
  assert.equal(custom.text, 'USER MINE', 'the blank workspace layer states nothing, so the user text applies');
  assert.equal(custom.overrideLayer, 'user');
  assert.equal(custom.applied, true);
  assert.equal(payload.rendered.endsWith('\n\nUSER MINE'), true);

  // `merged` is "the list the assembly would apply", so it follows: one entry,
  // the user's, and no workspace blank competing with it.
  const overrides = json(await call(route, { url: `${OVERRIDES_PATH}?session=s1` }));
  assert.deepEqual(overrides.merged.overrides.map((entry) => [entry.name, entry.layer, entry.text]), [
    [CUSTOM_SECTION_NAME, 'user', 'USER MINE'],
  ]);
  // Each layer view still describes its OWN file (g-054), blank entry included:
  // the write face keeps storing what the user typed.
  assert.deepEqual(overrides.workspace.overrides, [
    { name: CUSTOM_SECTION_NAME, action: 'replace', text: '' },
  ]);
});

test('g-057 snapshot: a non-empty workspace reserved text still wins, and two blanks apply nothing', async () => {
  const workspace = workspaceWith('ws', 's1');
  const { route } = mount({ workspaces: [workspace] });
  const put = (layer, text, session) =>
    call(route, {
      method: 'PUT',
      url: OVERRIDES_PATH,
      body: JSON.stringify({
        layer,
        ...(session === undefined ? {} : { session }),
        section: { name: CUSTOM_SECTION_NAME, action: 'replace', text },
      }),
    });
  // Precedence is untouched: a non-empty workspace text overrides. Position too.
  assert.equal((await put('user', 'USER MINE')).statusCode, 200);
  assert.equal((await put('workspace', 'WS MINE', 's1')).statusCode, 200);
  const won = json(await call(route, { url: `${SNAPSHOT_PATH}?session=s1` }));
  const customWon = won.effective.sections.find((section) => section.name === CUSTOM_SECTION_NAME);
  assert.deepEqual([customWon.text, customWon.overrideLayer], ['WS MINE', 'workspace']);
  assert.equal(won.base.sections.at(-1).name, CUSTOM_SECTION_NAME, 'the reserved section stays last');
  assert.equal(won.rendered.endsWith('\n\nWS MINE'), true);

  // Both layers blank ⇒ nothing is applied to the section at all: it keeps the
  // text it was registered with (empty), so the renderer drops it and the
  // prompt is byte-identical to an unconfigured install's.
  const bare = workspaceWith('bare', 's2');
  const second = mount({ workspaces: [bare] });
  const userPut = (layer, text, session) =>
    call(second.route, {
      method: 'PUT',
      url: OVERRIDES_PATH,
      body: JSON.stringify({
        layer,
        ...(session === undefined ? {} : { session }),
        section: { name: CUSTOM_SECTION_NAME, action: 'replace', text },
      }),
    });
  assert.equal((await userPut('user', '', undefined)).statusCode, 200);
  assert.equal((await userPut('workspace', '   ', 's2')).statusCode, 200);
  const both = json(await call(second.route, { url: `${SNAPSHOT_PATH}?session=s2` }));
  const customBoth = both.effective.sections.find((section) => section.name === CUSTOM_SECTION_NAME);
  assert.deepEqual([customBoth.text, customBoth.applied, customBoth.overrideLayer], ['', false, null]);
  assert.equal(both.rendered.endsWith('\n\n'), false, 'no empty section may reach the rendered prompt');
});

test('overrides PUT: writes the reserved section atomically and takes effect on the next assembly', async () => {
  const { route } = mount();
  const res = await call(route, {
    method: 'PUT',
    url: OVERRIDES_PATH,
    body: JSON.stringify({ layer: 'user', section: { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'EDITED' } }),
  });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(json(res), {
    ok: true,
    saved: { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'EDITED', layer: 'user' },
    effectiveFrom: 'next-turn',
  });
  // The file on disk is the durable truth.
  assert.deepEqual(JSON.parse(readFileSync(userPath(), 'utf8')), {
    version: 1,
    overrides: [{ name: CUSTOM_SECTION_NAME, action: 'replace', text: 'EDITED' }],
  });
  // And the very next assembly sees it, from the in-memory cache: the section
  // carries the text byte for byte and sits LAST in the assembly, because its
  // registered order (1000000) is above every fixture order.
  const payload = json(await call(route, { url: SNAPSHOT_PATH }));
  const custom = payload.effective.sections.find((section) => section.name === CUSTOM_SECTION_NAME);
  assert.deepEqual([custom.text, custom.applied, custom.overrideLayer], ['EDITED', true, 'user']);
  assert.equal(payload.base.sections.at(-1).name, CUSTOM_SECTION_NAME);
  assert.equal(payload.rendered.endsWith('\n\nEDITED'), true, 'the text lands at the very end of the prompt');
});

test('overrides PUT: a second save upserts the reserved entry and never disturbs a frozen one', async () => {
  // A pre-Revision-7 entry is in the layer. The narrowed write face can neither
  // update nor delete it, and must not disturb it.
  writeUserConfig([{ name: 'project:beta', action: 'hide' }]);
  const { route } = mount();
  const put = (section) => call(route, { method: 'PUT', url: OVERRIDES_PATH, body: JSON.stringify({ layer: 'user', section }) });
  assert.equal((await put({ name: CUSTOM_SECTION_NAME, action: 'replace', text: 'ONE' })).statusCode, 200);
  assert.equal((await put({ name: CUSTOM_SECTION_NAME, action: 'replace', text: 'TWO' })).statusCode, 200);
  assert.deepEqual(JSON.parse(readFileSync(userPath(), 'utf8')).overrides, [
    { name: 'project:beta', action: 'hide' },
    { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'TWO' },
  ]);
});

test('overrides PUT: workspace layer resolves through the Host session index, never a client path', async () => {
  const workspace = workspaceWith('ws', 's1');
  const { route } = mount({ workspaces: [workspace] });
  const res = await call(route, {
    method: 'PUT',
    url: OVERRIDES_PATH,
    body: JSON.stringify({ layer: 'workspace', session: 's1', section: { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'WS MINE' } }),
  });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(json(res).saved, { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'WS MINE', layer: 'workspace' });
  const written = join(workspace.path, '.dsh-prompt-setting', 'overrides.json');
  assert.deepEqual(JSON.parse(readFileSync(written, 'utf8')).overrides, [
    { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'WS MINE' },
  ]);

  // A client-supplied path is not a parameter at all: an unknown session fails.
  const ghost = await call(route, {
    method: 'PUT',
    url: OVERRIDES_PATH,
    body: JSON.stringify({ layer: 'workspace', session: 'ghost', section: { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'x' } }),
  });
  assert.equal(ghost.statusCode, 400);
  assert.equal(json(ghost).code, 'workspace-unresolved');
});

test('overrides PUT: every rejection is a readable 4xx and never touches the disk', async () => {
  const { route } = mount();
  const put = (body) => call(route, { method: 'PUT', url: OVERRIDES_PATH, body });
  const reserved = CUSTOM_SECTION_NAME;
  const cases = [
    // Request shape: the same 400s as Revision 6, evaluated identically.
    ['{ not json', 400, 'invalid-json'],
    [JSON.stringify({ section: { name: reserved, action: 'replace', text: 'x' } }), 400, 'unknown-layer'],
    [JSON.stringify({ layer: 'global', section: { name: reserved, action: 'replace', text: 'x' } }), 400, 'unknown-layer'],
    [JSON.stringify({ layer: 'user' }), 400, 'invalid-override'],
    [JSON.stringify({ layer: 'user', section: { action: 'replace', text: 'x' } }), 400, 'missing-name'],
    [JSON.stringify({ layer: 'user', section: { name: reserved, action: 'replace' } }), 400, 'missing-text'],
    [JSON.stringify({ layer: 'workspace', section: { name: reserved, action: 'replace', text: 'x' } }), 400, 'workspace-unresolved'],
    [JSON.stringify({ layer: 'user', section: { name: reserved, action: 'replace', text: 'x'.repeat(204801) } }), 413, 'text-too-large'],
    ['x'.repeat(300 * 1024), 413, 'body-too-large'],
    // Revision 7's write lock: any other name, whatever else the body says. The
    // name check precedes every field-level rule, so a legacy name never answers
    // a field error — it answers the wall.
    [JSON.stringify({ layer: 'user', section: { name: 'a', action: 'replace', text: 'x' } }), 403, 'write-locked'],
    [JSON.stringify({ layer: 'user', section: { name: 'a', action: 'hide' } }), 403, 'write-locked'],
    [JSON.stringify({ layer: 'user', section: { name: 'a', action: 'explode' } }), 403, 'write-locked'],
    [JSON.stringify({ layer: 'user', section: { name: 'a', action: 'replace' } }), 403, 'write-locked'],
    [JSON.stringify({ layer: 'user', section: { name: 'a', action: 'hide', text: 'x' } }), 403, 'write-locked'],
    [JSON.stringify({ layer: 'user', section: { name: 'a', action: 'append', text: 'x', order: -2 } }), 403, 'write-locked'],
    [JSON.stringify({ layer: 'user', section: { name: 'a'.repeat(201), action: 'hide' } }), 403, 'write-locked'],
    // … and the reserved name accepts exactly two actions (Revision 36).
    [JSON.stringify({ layer: 'user', section: { name: reserved, action: 'hide' } }), 400, 'unsupported-action'],
    [JSON.stringify({ layer: 'user', section: { name: reserved, action: 'explode', text: 'x' } }), 400, 'unsupported-action'],
    [JSON.stringify({ layer: 'user', section: { name: reserved } }), 400, 'unsupported-action'],
    // The reserved `append` stacks after the other layer, which is not an index.
    [JSON.stringify({ layer: 'user', section: { name: reserved, action: 'append', text: 'x', order: 2 } }), 400, 'unexpected-order'],
  ];
  for (const [body, status, code] of cases) {
    const res = await put(body);
    assert.equal(res.statusCode, status, `body ${body.slice(0, 40)}`);
    const payload = json(res);
    assert.equal(payload.ok, false);
    assert.equal(payload.code, code);
    assert.equal(typeof payload.message, 'string');
    assert.ok(payload.message.length > 0);
  }
  assert.throws(() => readFileSync(userPath(), 'utf8'), /ENOENT/, 'no rejected write may create a file');
  // The 403 message names the one writable section, so a caller can act on it.
  const locked = json(await put(JSON.stringify({ layer: 'user', section: { name: 'a', action: 'replace', text: 'x' } })));
  assert.ok(locked.message.includes(reserved), `the write-lock message names ${reserved}: ${locked.message}`);
});

test('overrides DELETE: removes the reserved override, and reports a miss as 404', async () => {
  const { route } = mount();
  await call(route, {
    method: 'PUT',
    url: OVERRIDES_PATH,
    body: JSON.stringify({ layer: 'user', section: { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'MINE' } }),
  });
  const res = await call(route, { method: 'DELETE', url: `${OVERRIDES_PATH}?layer=user&name=${encodeURIComponent(CUSTOM_SECTION_NAME)}` });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(json(res), { ok: true, removed: true, layer: 'user', name: CUSTOM_SECTION_NAME, effectiveFrom: 'next-turn' });
  assert.deepEqual(JSON.parse(readFileSync(userPath(), 'utf8')).overrides, []);

  const again = await call(route, { method: 'DELETE', url: `${OVERRIDES_PATH}?layer=user&name=${encodeURIComponent(CUSTOM_SECTION_NAME)}` });
  assert.equal(again.statusCode, 404);
  assert.equal(json(again).code, 'override-not-found');

  // A legacy name is refused by the write lock, and that verdict is reached
  // BEFORE the presence lookup: the entry below really does exist, so a 404
  // would be a lie about why nothing was removed.
  writeUserConfig([{ name: 'a', action: 'hide' }]);
  const locked = await call(route, { method: 'DELETE', url: `${OVERRIDES_PATH}?layer=user&name=a` });
  assert.equal(locked.statusCode, 403);
  assert.equal(json(locked).code, 'write-locked');
  assert.deepEqual(JSON.parse(readFileSync(userPath(), 'utf8')).overrides, [{ name: 'a', action: 'hide' }], 'and it removed nothing');
  const lockedMiss = await call(route, { method: 'DELETE', url: `${OVERRIDES_PATH}?layer=user&name=never-existed` });
  assert.equal(lockedMiss.statusCode, 403, '403 before 404, present or not');
  assert.equal(json(lockedMiss).code, 'write-locked');

  const noName = await call(route, { method: 'DELETE', url: `${OVERRIDES_PATH}?layer=user` });
  assert.equal(noName.statusCode, 400);
  assert.equal(json(noName).code, 'missing-name');

  const tooLong = await call(route, { method: 'DELETE', url: `${OVERRIDES_PATH}?layer=user&name=${'a'.repeat(201)}` });
  assert.equal(tooLong.statusCode, 400, 'a name this route could never act on is still a shape error');
  assert.equal(json(tooLong).code, 'name-too-long');

  const noLayer = await call(route, { method: 'DELETE', url: `${OVERRIDES_PATH}?name=a` });
  assert.equal(noLayer.statusCode, 400);
  assert.equal(json(noLayer).code, 'unknown-layer');
});

test('overrides: the write lock is checked before anything can be written, proven by SHA-256', async () => {
  // A layer with content, so "unchanged" is a claim about real bytes rather
  // than about the absence of a file.
  writeUserConfig([
    { name: 'project:alpha', action: 'replace', text: 'KEEP ME' },
    { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'MINE' },
  ]);
  const workspace = workspaceWith('ws-lock', 's-lock', {
    version: 1,
    overrides: [{ name: 'project:beta', action: 'hide' }],
  });
  const { route } = mount({ workspaces: [workspace] });
  const workspaceFile = join(workspace.path, '.dsh-prompt-setting', 'overrides.json');
  const paths = [userPath(), workspaceFile];
  const before = Object.fromEntries(paths.map((path) => [path, sha256(path)]));

  const rejected = [
    ['PUT', OVERRIDES_PATH, JSON.stringify({ layer: 'user', section: { name: 'project:alpha', action: 'replace', text: 'HIJACK' } }), 403],
    ['PUT', OVERRIDES_PATH, JSON.stringify({ layer: 'user', section: { name: 'project:alpha', action: 'hide' } }), 403],
    ['PUT', OVERRIDES_PATH, JSON.stringify({ layer: 'workspace', session: 's-lock', section: { name: 'project:beta', action: 'replace', text: 'HIJACK' } }), 403],
    ['PUT', OVERRIDES_PATH, JSON.stringify({ layer: 'user', section: { name: CUSTOM_SECTION_NAME, action: 'append', text: 'x', order: 1 } }), 400],
    ['PUT', OVERRIDES_PATH, JSON.stringify({ layer: 'workspace', session: 's-lock', section: { name: CUSTOM_SECTION_NAME, action: 'hide' } }), 400],
    ['DELETE', `${OVERRIDES_PATH}?layer=user&name=project%3Aalpha`, undefined, 403],
    ['DELETE', `${OVERRIDES_PATH}?layer=user&name=never-existed`, undefined, 403],
    ['DELETE', `${OVERRIDES_PATH}?layer=workspace&session=s-lock&name=project%3Abeta`, undefined, 403],
    ['DELETE', `${OVERRIDES_PATH}?layer=user&reset=true&legacy=true`, undefined, 400],
  ];
  for (const [method, url, body, status] of rejected) {
    const res = await call(route, { method, url, body });
    assert.equal(res.statusCode, status, `${method} ${url}`);
    assert.deepEqual(
      Object.fromEntries(paths.map((path) => [path, sha256(path)])),
      before,
      `${method} ${url} must leave both layers byte-identical`,
    );
  }

  // The reserved name still writes, and only its own entry changes.
  const ok = await call(route, {
    method: 'PUT',
    url: OVERRIDES_PATH,
    body: JSON.stringify({ layer: 'user', section: { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'NEW' } }),
  });
  assert.equal(ok.statusCode, 200);
  assert.notEqual(sha256(userPath()), before[userPath()], 'a legal write does change the file');
  assert.equal(sha256(workspaceFile), before[workspaceFile], 'and only the layer it targeted');
  assert.deepEqual(JSON.parse(readFileSync(userPath(), 'utf8')).overrides, [
    { name: 'project:alpha', action: 'replace', text: 'KEEP ME' },
    { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'NEW' },
  ]);
});

test('layers: a corrupt user file disables that layer, is explained, and never breaks assembly', async () => {
  writeRaw(userPath(), '{ this is not json');
  const { route } = mount();
  const payload = json(await call(route, { url: SNAPSHOT_PATH }));
  assert.equal(payload.mounted, true, 'the engine still runs');
  assert.equal(payload.layers.user.enabled, false);
  assert.equal(payload.layers.user.path, userPath());
  assert.match(payload.layers.user.reason, /invalid-json/);
  assert.deepEqual(payload.base.sections.length, globalNames().length, 'the assembly is untouched');

  const refused = await call(route, {
    method: 'PUT',
    url: OVERRIDES_PATH,
    body: JSON.stringify({ layer: 'user', section: { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'x' } }),
  });
  assert.equal(refused.statusCode, 409);
  assert.equal(json(refused).code, 'layer-not-writable');
  assert.equal(readFileSync(userPath(), 'utf8'), '{ this is not json', 'the unreadable file is preserved');
});

test('layers: a corrupt workspace file disables only that workspace layer', async () => {
  const workspace = workspaceWith('ws', 's1');
  mkdirSync(join(workspace.path, '.dsh-prompt-setting'), { recursive: true });
  writeFileSync(join(workspace.path, '.dsh-prompt-setting', 'overrides.json'), 'nope', 'utf8');
  const { route } = mount({ workspaces: [workspace] });
  const payload = json(await call(route, { url: `${SNAPSHOT_PATH}?session=s1` }));
  assert.equal(payload.layers.workspace.enabled, false);
  assert.match(payload.layers.workspace.reason, /invalid-json/);
  assert.equal(payload.layers.user.enabled, true);
  assert.deepEqual(payload.base.sections.length, globalNames().length);
});

test('assembly: a real scoped turn resolves its workspace layer from the agent scope, with no route involved', async () => {
  const workspace = workspaceWith('ws', 's1', {
    version: 1,
    overrides: [{ name: 'project:beta', action: 'hide' }],
  });
  const other = workspaceWith('other', 's2', {
    version: 1,
    overrides: [{ name: 'project:alpha', action: 'hide' }],
  });
  const { ctx } = mount({ workspaces: [workspace, other] });

  const scoped = await ctx.systemPrompt.assemble({ agent: { id: 's1' }, scope: { marker: 'a' } });
  // 0.2.3: a hide sends an empty body, so the section is still present but
  // contributes nothing.
  assert.equal(scoped.sections.find((section) => section.name === 'project:beta').text, '');
  assert.equal(scoped.sections.some((section) => section.name === 'project:alpha'), true);

  const second = await ctx.systemPrompt.assemble({ agent: { id: 's2' }, scope: { marker: 'b' } });
  assert.equal(second.sections.find((section) => section.name === 'project:alpha').text, '');
  assert.equal(second.sections.some((section) => section.name === 'project:beta'), true);

  const anonymous = await ctx.systemPrompt.assemble();
  assert.deepEqual(anonymous.sections.map((section) => section.name), globalNames());
});

test('assembly: with no overrides configured the assembly comes back BY IDENTITY', async () => {
  const { ctx, listeners } = mount();
  // One assemble listener: 0.2.3 sorts the waterfall result by `order` after the
  // waterfall, so the g-017 "keep the reserved section last" keeper was removed.
  // g-062's observers listen on **other** event names and are not part of this
  // waterfall.
  assert.deepEqual(
    listeners
      .filter((listener) => listener.name === 'system-prompt/assemble')
      .map((listener) => [listener.name, listener.options?.prepend === true]),
    [['system-prompt/assemble', false]],
  );
  // The innermost listener is handed the raw assembly the service built and
  // gives it straight back; the value the caller receives is therefore the very
  // same object only if neither listener copied it on the way out.
  let innermost = null;
  ctx.on('system-prompt/assemble', (assembly, context, next) => {
    innermost = assembly;
    return next();
  });
  const plain = await ctx.systemPrompt.assemble();
  assert.notEqual(innermost, null, 'the observer really ran');
  assert.equal(plain, innermost, 'the untouched assembly arrives by identity, through both listeners');
  assert.deepEqual(plain.sections.map((section) => section.name), globalNames());
  assert.equal(Object.hasOwn(plain, 'order'), false);
});

test('snapshot: a failed assembly is a 503 with a code, not an empty success', async () => {
  const { ctx, route } = mount();
  const original = ctx.systemPrompt.assemble;
  ctx.systemPrompt.assemble = async () => {
    throw new Error('registry is broken');
  };
  try {
    const res = await call(route, { url: SNAPSHOT_PATH });
    assert.equal(res.statusCode, 503);
    assert.equal(json(res).code, 'assemble-failed');
    assert.match(json(res).message, /registry is broken/);
  } finally {
    ctx.systemPrompt.assemble = original;
  }
});

test('snapshot: experiments carries the measured E1-E5 conclusions, not placeholders', async () => {
  const { route } = mount();
  const payload = json(await call(route, { url: SNAPSHOT_PATH }));
  assert.deepEqual(Object.keys(payload.experiments), ['E1', 'E2', 'E3', 'E4', 'E5']);
  for (const value of Object.values(payload.experiments)) {
    assert.equal(typeof value, 'string');
    assert.ok(value.length > 40, 'each conclusion must actually say something');
  }
  assert.match(payload.experiments.E3, /complete:true/);
  assert.match(payload.experiments.E4, /scoped/);
});

test('F1: a third-party listener that appends a section is NOT read as a freeze', async () => {
  // Reproduces the live machine: registered=5, our probe appends one, and
  // another plugin appends a companion in its own listener. The old rule
  // ("the result is not registered.length + 1") called that a freeze and marked
  // every section non-overridable, so the whole panel became read-only.
  const { ctx, route, listeners } = mount();
  assert.equal(
    listeners.filter((listener) => listener.name === 'system-prompt/assemble').length,
    1,
    'the override listener is mounted (0.2.3 removed the keeper)',
  );
  // Register the third party AFTER this plugin, so it runs inside our next().
  ctx.on('system-prompt/assemble', (assembly) => ({
    ...assembly,
    sections: [...assembly.sections, { name: 'dsh-expression:companion', order: 2000, text: 'COMPANION' }],
  }));

  const payload = json(await call(route, { url: SNAPSHOT_PATH }));
  assert.equal(payload.mounted, true);
  assert.equal(payload.frozen, false, 'another plugin adding a section is normal');
  assert.equal(payload.frozenSection, null);
  assert.equal(payload.frozenReason, null);

  // Every untouched registered section must stay editable.
  const registered = payload.effective.sections.filter((section) => section.origin === 'registered');
  assert.equal(registered.length, globalNames().length);
  assert.equal(registered.every((section) => section.overridable === true), true);
  assert.equal(registered.every((section) => section.reason === null), true);

  // And the third-party section is distinguishable, at its real position.
  const companion = payload.effective.sections.find((section) => section.name === 'dsh-expression:companion');
  assert.deepEqual(
    [companion.index, companion.origin, companion.action, companion.applied, companion.overridable, companion.reason],
    [globalNames().length, 'downstream-added', null, false, true, null],
  );
  assert.equal(payload.base.sections.some((section) => section.name === 'dsh-expression:companion'), false);
  assert.equal(payload.base.sections.length, globalNames().length);
  assert.match(payload.rendered, /COMPANION$/);
});

test('F1: a third-party listener that also removes a section is still not a freeze', async () => {
  const { ctx, route } = mount();
  ctx.on('system-prompt/assemble', (assembly) => ({
    ...assembly,
    sections: assembly.sections.filter((section) => section.name !== 'project:beta'),
  }));
  const payload = json(await call(route, { url: SNAPSHOT_PATH }));
  assert.equal(payload.frozen, false);
  const removed = payload.effective.sections.find((section) => section.name === 'project:beta');
  assert.deepEqual([removed.index, removed.origin, removed.overridable], [null, 'registered', false]);
  assert.match(removed.reason, /not present in the assembled result/);
});

test('F1: the real complete collapse is still reported after the survival-only rule', async () => {
  const sections = [...DEFAULT_SECTIONS, { name: 'preset:locked', order: 500, text: 'LOCKED', complete: true }];
  const { route } = mount({ sections });
  const payload = json(await call(route, { url: SNAPSHOT_PATH }));
  assert.equal(payload.frozen, true);
  assert.equal(payload.frozenSection, 'preset:locked');
  assert.match(payload.frozenReason, /single complete section "preset:locked"/);
  assert.equal(payload.effective.sections.every((section) => section.overridable === false), true);
});

test('F2: unresolved variables are reported instead of rendered as "undefined"', async () => {
  const { route } = mount({
    sections: [
      { name: 'agent:identity', order: 100, text: 'You are a coding agent powered by the {{model}} model.' },
      { name: 'env:cwd', order: 200, text: 'Your working directory is {{cwd}}.' },
    ],
    variables: { model: undefined, cwd: undefined },
  });
  const payload = json(await call(route, { url: SNAPSHOT_PATH }));
  assert.equal(payload.rendered.includes('undefined'), false);
  assert.equal(payload.rendered, 'You are a coding agent powered by the {{model}} model.\n\nYour working directory is {{cwd}}.');
  assert.equal(payload.renderedResolved, false);
  assert.deepEqual(payload.unresolvedVariables, ['cwd', 'model']);
});

test('F2: variables a provider did resolve render normally and are not reported', async () => {
  const { route } = mount({
    sections: [{ name: 'agent:identity', order: 100, text: 'powered by the {{model}} model in {{cwd}}' }],
    variables: { model: 'deepseek-flash', cwd: '/repo' },
  });
  const payload = json(await call(route, { url: SNAPSHOT_PATH }));
  assert.equal(payload.rendered, 'powered by the deepseek-flash model in /repo');
  assert.equal(payload.renderedResolved, true);
  assert.deepEqual(payload.unresolvedVariables, []);
  assert.deepEqual(payload.unresolvedThrowing, []);
  assert.deepEqual(payload.unresolvedLiteral, []);
});

test('snapshot: an unresolved reference is graded by the section that carries it', async () => {
  const { route } = mount({
    sections: [
      { name: 'agent:identity', order: 100, text: 'powered by the {{model}} model' },
      { name: 'plugin:reserved', order: 900, text: 'keep {{not_registered}} literal', interpolate: false },
    ],
    variables: { model: undefined },
  });
  const payload = json(await call(route, { url: SNAPSHOT_PATH }));
  // The interpolating section THROWS in the real assembly; the reserved one is
  // handed to the model as written, so the two consequences are not the same.
  assert.deepEqual(payload.unresolvedThrowing, ['model']);
  assert.deepEqual(payload.unresolvedLiteral, ['not_registered']);
  assert.deepEqual(payload.unresolvedVariables, ['model'], 'the legacy field keeps its old value: the throwing set');
  assert.equal(payload.renderedResolved, false);
  assert.equal(payload.rendered.includes('undefined'), false);
  assert.equal(payload.rendered, 'powered by the {{model}} model\n\nkeep {{not_registered}} literal');
});

test('snapshot: a literal-only unresolved reference is graded literal and leaves resolved true', async () => {
  const { route } = mount({
    sections: [
      { name: 'agent:identity', order: 100, text: 'powered by the {{model}} model' },
      { name: 'plugin:reserved', order: 900, text: 'cwd is {{cwd}}', interpolate: false },
    ],
    variables: { model: 'deepseek-flash', cwd: undefined },
  });
  const payload = json(await call(route, { url: SNAPSHOT_PATH }));
  assert.deepEqual(payload.unresolvedThrowing, [], 'nothing here can take the real assembly down');
  assert.deepEqual(payload.unresolvedLiteral, ['cwd']);
  assert.equal(payload.renderedResolved, true, 'the legacy verdict is unchanged: no throwing reference');
  assert.deepEqual(payload.unresolvedVariables, []);
  assert.equal(payload.rendered, 'powered by the deepseek-flash model\n\ncwd is {{cwd}}');
});

// #region external refresh (Revision 5)

/**
 * Both layers are re-read at the start of every handled route request
 * (CONTRACT §5.5): an external edit — a hand edit, a config-sync tool, another
 * process — is visible to the next request with no remount, while the assembly
 * path stays IO-free and reads only the cache those refreshes maintain.
 *
 * The failure-path half of this region exists because a real session showed an
 * override in effect at one turn and gone at a later one with the file
 * untouched. Nothing here claims to explain that observation (NOTES.md §13.7);
 * what it pins is that no request — successful or rejected — can leave the
 * in-memory cache disagreeing with the files for longer than that request.
 */
const ALPHA = 'project:alpha';
/** The import body cap from `index.js`; one byte over it is the 413 case. */
const IMPORT_CAP = 4 * 1024 * 1024;

/** Write the user layer's file the way an external writer would. */
function writeUserConfig(overrides) {
  writeRaw(userPath(), `${JSON.stringify({ version: 1, overrides }, null, 2)}\n`);
}

/** One override that replaces `project:alpha`. */
function alphaOverride(text) {
  return { name: ALPHA, action: 'replace', text };
}

/** The effective `project:alpha` entry of a snapshot payload. */
function effectiveAlpha(payload) {
  return payload.effective.sections.find((section) => section.name === ALPHA);
}

/**
 * Read what one assembly renders for `project:alpha` with no route involved.
 * The waterfall listener reads the in-memory cache and nothing else, so this is
 * the cache observed directly: no refresh runs on this path.
 */
async function assembleDirectly(ctx) {
  const assembly = await ctx.systemPrompt.assemble({ scope: {} });
  return assembly.sections.find((section) => section.name === ALPHA).text;
}

test('refresh: an external edit of the user layer reaches the very next request', async () => {
  const { route } = mount();
  assert.deepEqual(json(await call(route, { url: OVERRIDES_PATH })).user.overrides, []);

  // An external writer adds one override: no PUT, no remount, no watcher.
  writeUserConfig([alphaOverride('EXTERNAL EDIT')]);
  const snapshot = json(await call(route, { url: SNAPSHOT_PATH }));
  assert.deepEqual(
    [snapshot.layers.user.enabled, snapshot.layers.user.reason, effectiveAlpha(snapshot).text, effectiveAlpha(snapshot).applied],
    [true, null, 'EXTERNAL EDIT', true],
  );
  assert.deepEqual(json(await call(route, { url: OVERRIDES_PATH })).user.overrides, [alphaOverride('EXTERNAL EDIT')]);

  // A second edit is seen too: the layer is re-read, not read once.
  writeUserConfig([alphaOverride('SECOND EDIT')]);
  assert.equal(effectiveAlpha(json(await call(route, { url: SNAPSHOT_PATH }))).text, 'SECOND EDIT');
});

test('refresh: the assembly path opens no file, so an external edit waits for a request', async () => {
  writeUserConfig([alphaOverride('FROM FILE')]);
  const { ctx, route } = mount();
  assert.equal(await assembleDirectly(ctx), 'FROM FILE');

  // The file changes on disk. Memory does not, because nothing on the assembly
  // path opens it — that is the invariant §5.5 states.
  writeUserConfig([alphaOverride('NEWER ON DISK')]);
  assert.equal(await assembleDirectly(ctx), 'FROM FILE', 'the listener must read the cache, never the file');

  // One handled request refreshes the cache. It does not have to succeed:
  // the refresh happens before the request can fail, which is what bounds a
  // desync to the request that failed.
  const refused = await call(route, { method: 'PUT', url: OVERRIDES_PATH, body: '{ not json' });
  assert.equal(refused.statusCode, 400);
  assert.equal(await assembleDirectly(ctx), 'NEWER ON DISK');
  assert.equal(effectiveAlpha(json(await call(route, { url: SNAPSHOT_PATH }))).text, 'NEWER ON DISK');
});

test('refresh: a failed write never leaves the cache at odds with the file', async () => {
  writeUserConfig([alphaOverride('FROM FILE')]);
  const { ctx, route } = mount();
  assert.equal(await assembleDirectly(ctx), 'FROM FILE');

  const exportDocument = JSON.stringify({
    schema: 'dsh-prompt-setting/export',
    version: 1,
    layers: { user: { layer: 'user', overrides: [{ name: 'a', action: 'nope', text: 'X' }] } },
  });
  const failures = [
    ['PUT', OVERRIDES_PATH, '{ not json', 400, 'invalid-json'],
    ['PUT', OVERRIDES_PATH, JSON.stringify({ layer: 'nope', section: { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'x' } }), 400, 'unknown-layer'],
    ['PUT', OVERRIDES_PATH, JSON.stringify({ layer: 'user', section: { name: 'project:alpha', action: 'replace', text: 'x' } }), 403, 'write-locked'],
    ['PUT', OVERRIDES_PATH, JSON.stringify({ layer: 'user', section: { name: CUSTOM_SECTION_NAME, action: 'replace' } }), 400, 'missing-text'],
    ['PUT', OVERRIDES_PATH, JSON.stringify({ layer: 'workspace', section: { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'x' } }), 400, 'workspace-unresolved'],
    ['DELETE', `${OVERRIDES_PATH}?layer=user&name=absent`, undefined, 403, 'write-locked'],
    ['DELETE', `${OVERRIDES_PATH}?layer=user&name=${encodeURIComponent(CUSTOM_SECTION_NAME)}`, undefined, 404, 'override-not-found'],
    ['DELETE', `${OVERRIDES_PATH}?layer=nope&name=a`, undefined, 400, 'unknown-layer'],
    ['DELETE', `${OVERRIDES_PATH}?layer=nope&reset=true`, undefined, 400, 'unknown-layer'],
    ['POST', IMPORT_PATH, '{ not json', 400, 'invalid-json'],
    ['POST', IMPORT_PATH, JSON.stringify({ layers: { user: { overrides: [] } } }), 400, 'unknown-export-schema'],
    ['POST', IMPORT_PATH, exportDocument, 400, 'unknown-action'],
    ['POST', IMPORT_PATH, 'x'.repeat(IMPORT_CAP + 1), 413, 'body-too-large'],
  ];

  for (const [method, url, body, status, code] of failures) {
    const res = await call(route, { method, url, body });
    assert.equal(res.statusCode, status, `${method} ${url} must be rejected`);
    assert.equal(json(res).code, code, `${method} ${url} must carry ${code}`);
    // The rejected request changed nothing observable: the cache still holds
    // exactly what the file says, so a real turn still gets the override.
    assert.equal(await assembleDirectly(ctx), 'FROM FILE', `${method} ${url} desynced the cache`);
    const snapshot = json(await call(route, { url: SNAPSHOT_PATH }));
    assert.deepEqual(
      [snapshot.layers.user.enabled, snapshot.layers.user.reason, effectiveAlpha(snapshot).text],
      [true, null, 'FROM FILE'],
      `${method} ${url} left the snapshot stale or disabled`,
    );
  }
});

test('refresh: a write rejected because the target layer is unusable leaves the other layer alone', async () => {
  const workspace = workspaceWith('ws-bad', 's-bad');
  mkdirSync(join(workspace.path, '.dsh-prompt-setting'), { recursive: true });
  writeFileSync(join(workspace.path, '.dsh-prompt-setting', 'overrides.json'), 'nope', 'utf8');
  writeUserConfig([alphaOverride('FROM FILE')]);
  const { route } = mount({ workspaces: [workspace] });

  const refused = await call(route, {
    method: 'PUT',
    url: `${OVERRIDES_PATH}?session=s-bad`,
    body: JSON.stringify({ layer: 'workspace', session: 's-bad', section: { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'x' } }),
  });
  assert.equal(refused.statusCode, 409);
  assert.equal(json(refused).code, 'layer-not-writable');

  const snapshot = json(await call(route, { url: `${SNAPSHOT_PATH}?session=s-bad` }));
  assert.deepEqual([snapshot.layers.user.enabled, snapshot.layers.user.reason], [true, null]);
  assert.equal(effectiveAlpha(snapshot).text, 'FROM FILE', 'the user layer still contributes');
  assert.equal(snapshot.layers.workspace.enabled, false);
  assert.match(snapshot.layers.workspace.reason, /invalid-json/);
});

test('refresh: every write path caches only after its own file write returned', () => {
  // The runtime matrix above reaches every failure a caller can trigger. The
  // two remaining import failures — `import-staging-failed` and
  // `import-verify-failed` — need an artificial filesystem fault (`core/store.js`
  // validates the staged file by reading it back, so a staged file that fails
  // to validate cannot be produced by a well-formed plan). They are covered
  // here instead, by the structure that makes them safe: in all four write
  // paths nothing before the successful write names the observable state at
  // all, so no early exit or throw can reach the cache.
  const source = readFileSync(new URL('../index.js', import.meta.url), 'utf8');
  const writePaths = [
    ['handleWriteOverride', 'async function handleWriteOverride(req, url, res) {'],
    ['handleDeleteOverride', 'function handleDeleteOverride(url, res) {'],
    ['handleResetLayer', 'function handleResetLayer(layer, sessionId, res) {'],
    ['handleLegacyClear', 'function handleLegacyClear(layer, sessionId, res) {'],
    ['handleImport', 'async function handleImport(req, url, res) {'],
  ];
  for (const [name, signature] of writePaths) {
    const start = source.indexOf(signature);
    assert.equal(start > 0, true, `${name} is still declared`);
    const commitAt = source.indexOf('cacheWritten(', start);
    assert.equal(commitAt > start, true, `${name} still caches what it wrote`);
    const before = source.slice(start, commitAt);
    assert.equal(before.includes('state.'), false, `${name} must not touch the cache before its write returns`);
    // Revision 53 generalized the atomic writer for `handleImport` (a full
    // import stages layer configs, workspace configs, the library and the
    // preferences in one batch), so both names are the same guarantee.
    assert.match(before, /(?:writeConfig|writeConfigsAtomically|writeDocumentsAtomically)\(/, `${name} writes the file before caching it`);
  }
});

test('refresh: deleting the user layer file disables it with a reason, and restoring it recovers', async () => {
  writeUserConfig([alphaOverride('WILL VANISH')]);
  const { route } = mount();
  const before = json(await call(route, { url: SNAPSHOT_PATH }));
  assert.deepEqual([before.layers.user.enabled, effectiveAlpha(before).text], [true, 'WILL VANISH']);

  rmSync(userPath(), { force: true });
  const after = json(await call(route, { url: SNAPSHOT_PATH }));
  assert.equal(after.mounted, true, 'the engine still runs');
  assert.equal(after.layers.user.enabled, false);
  assert.equal(after.layers.user.path, userPath(), 'the layer still reports where it looked');
  assert.match(after.layers.user.reason, /missing-file/);
  assert.match(after.layers.user.reason, /was removed after it had been read/);
  assert.equal(effectiveAlpha(after).text, 'ALPHA BODY', 'a vanished file keeps no override alive');
  assert.equal(after.base.sections.length, globalNames().length);
  assert.equal(json(await call(route, { url: OVERRIDES_PATH })).user.enabled, false);

  // Re-creating it by hand recovers on the next request, with no remount.
  writeUserConfig([alphaOverride('RESTORED')]);
  const restored = json(await call(route, { url: SNAPSHOT_PATH }));
  assert.deepEqual([restored.layers.user.enabled, effectiveAlpha(restored).text], [true, 'RESTORED']);
});

test('refresh: a file that never existed is an empty enabled layer, not a vanished one', async () => {
  // The distinction matters and is deliberate: a profile that has never been
  // configured (and a fresh install) reports an empty, enabled layer — exactly
  // what the mount path has always done — while a file this mount has read and
  // that then disappeared is reported disabled with `missing-file`.
  const { route } = mount();
  const snapshot = json(await call(route, { url: SNAPSHOT_PATH }));
  assert.deepEqual(snapshot.layers.user, { enabled: true, path: userPath(), reason: null });
  assert.deepEqual(json(await call(route, { url: OVERRIDES_PATH })).user, {
    layer: 'user',
    enabled: true,
    path: userPath(),
    reason: null,
    overrides: [],
  });
});

test('refresh: a user file corrupted after mount disables it, and a repaired one recovers', async () => {
  const { route } = mount();
  writeRaw(userPath(), '{ this is not json');
  const broken = json(await call(route, { url: SNAPSHOT_PATH }));
  assert.equal(broken.mounted, true);
  assert.equal(broken.layers.user.enabled, false);
  assert.match(broken.layers.user.reason, /invalid-json/);
  assert.equal(broken.base.sections.length, globalNames().length, 'the assembly is untouched');
  assert.equal(json(await call(route, { url: OVERRIDES_PATH })).user.enabled, false);

  // Well-formed JSON that fails the schema is the same story, with the
  // validator's own code.
  writeUserConfig([{ name: ALPHA, action: 'nope', text: 'X' }]);
  const invalid = json(await call(route, { url: SNAPSHOT_PATH }));
  assert.deepEqual([invalid.layers.user.enabled, /unknown-action/.test(invalid.layers.user.reason)], [false, true]);
  assert.equal(effectiveAlpha(invalid).text, 'ALPHA BODY');

  writeUserConfig([alphaOverride('REPAIRED')]);
  const fixed = json(await call(route, { url: SNAPSHOT_PATH }));
  assert.deepEqual([fixed.layers.user.enabled, effectiveAlpha(fixed).text], [true, 'REPAIRED']);
});

test('refresh: the route handler re-reads both layers before its first branch', () => {
  // A structural assertion for the invariant the behavioural tests above
  // exercise: the IO sits in `refreshLayers()`, at the top of the handler, and
  // the waterfall listener's own source contains no read at all.
  const source = readFileSync(new URL('../index.js', import.meta.url), 'utf8');

  const assemblyStart = source.indexOf('function resolvedFor(');
  const assemblyEnd = source.indexOf('async function probe(', assemblyStart);
  assert.equal(assemblyStart > 0 && assemblyEnd > assemblyStart, true, 'the listener block is still contiguous');
  const assemblyPath = source.slice(assemblyStart, assemblyEnd);
  for (const forbidden of ['readConfig(', 'loadWorkspace(', 'refreshUser(', 'refreshWorkspaces(', 'refreshLayers(', 'readFileSync(']) {
    assert.equal(assemblyPath.includes(forbidden), false, `the assembly path must not contain ${forbidden}`);
  }

  const handler = source.slice(source.indexOf('handler: async (req, res) => {'));
  const refreshedAt = handler.indexOf('refreshLayers();');
  assert.equal(refreshedAt > 0, true, 'the handler refreshes the layers');
  for (const branch of ['if (url.pathname === PING_PATH)', 'if (url.pathname === SNAPSHOT_PATH)', 'if (req.method === \'GET\')']) {
    assert.equal(refreshedAt < handler.indexOf(branch), true, `the refresh precedes ${branch}`);
  }
});

// #endregion

// ---------------------------------------------------------------------------
// Revision 9 (g-026): the「我的 Prompt」variable-substitution switch.
//
// The switch is the only thing in this package that can turn user text into a
// per-turn throw, so the assertions below are the safety half of the feature:
// every refusal is checked for a 400 with the right code AND for zero bytes
// written (a SHA-256 around the whole layer file), and the switch itself is
// checked to flip the LIVE definition object rather than to re-register.
// ---------------------------------------------------------------------------

const INTERPOLATE_PATH = '/prompt-setting/interpolate';
/** The variable table a healthy fake host assembles. */
const SWITCH_VARIABLES = { model: 'deepseek-flash', cwd: '/work', provider: 'deepseek' };

/** The definition the fake host is holding for the reserved section. */
function reservedDefinition(harness) {
  return harness.registered.find((section) => section.name === CUSTOM_SECTION_NAME);
}

/** Parse one layer file, or null when it does not exist. */
function readLayer(path) {
  return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null;
}

/** Call the switch route. */
function setSwitch(route, body) {
  return call(route, {
    method: 'PUT',
    url: INTERPOLATE_PATH,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

/** Call the override route with the reserved section. */
function putText(route, text, extra = {}) {
  return call(route, {
    method: 'PUT',
    url: OVERRIDES_PATH,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      layer: 'user',
      section: { name: CUSTOM_SECTION_NAME, action: 'replace', text },
      ...extra,
    }),
  });
}

test('g-026 switch: OFF by default, and the reserved section still registers interpolate:false', async () => {
  const harness = mount({ variables: SWITCH_VARIABLES });
  assert.equal(reservedDefinition(harness).interpolate, false);
  assert.equal(harness.sectionRegistrations.length, 1);
  assert.equal(harness.sectionRegistrations[0].interpolate, false, 'the registration value is contract');

  const payload = json(await call(harness.route, { url: SNAPSHOT_PATH }));
  assert.deepEqual(payload.layers.interpolate, { effective: false, user: null, workspace: null });
  // Reading reports OFF; it does not invent a config file.
  assert.equal(existsSync(userPath()), false);

  const read = await call(harness.route, { url: INTERPOLATE_PATH });
  assert.equal(read.statusCode, 200);
  assert.equal(json(read).interpolateCustom, false);
  assert.deepEqual(json(read).layers, { user: null, workspace: null });
  assert.deepEqual(json(read).variables.sort(), ['cwd', 'model', 'provider']);
  // The route table is real: another method is a 405, not a 404.
  assert.equal((await call(harness.route, { method: 'DELETE', url: INTERPOLATE_PATH })).statusCode, 405);
});

test('g-026 rev15 switch: enabling never flips the LIVE definition — it drives the plugin\'s own expansion', async () => {
  const harness = mount({ variables: SWITCH_VARIABLES, agents: [{ id: 'session-a' }] });
  assert.equal(reservedDefinition(harness).interpolate, false);
  assert.equal((await putText(harness.route, 'I am {{model}}')).statusCode, 200);

  // OFF: the section text is handed over exactly as written.
  const closed = await assembleFor(harness, 'session-a');
  assert.equal(reservedOf(closed).text, 'I am {{model}}');
  assert.equal(reservedOf(closed).interpolate, false);

  const res = await setSwitch(harness.route, { enabled: true });
  assert.equal(res.statusCode, 200);
  const payload = json(res);
  assert.equal(payload.interpolateCustom, true);
  assert.equal(payload.layer, 'user');
  assert.equal(payload.effectiveFrom, 'next-turn');

  // Revision 15 (design A): the live definition object is NOT touched. The
  // `interpolate: false` field is structural, not a switch position, so the
  // strict renderer can never be pointed at this text — no re-registration and
  // no second name in the global layer either.
  assert.equal(reservedDefinition(harness).interpolate, false, 'the definition never moves');
  assert.equal(harness.sectionRegistrations.length, 1);
  assert.equal(harness.registered.filter((section) => section.name === CUSTOM_SECTION_NAME).length, 1);
  assert.equal(harness.sectionRegistrations[0].interpolate, false, 'and the registration value stays false');

  // What the switch DOES do: the next assembly's text arrives expanded, and the
  // section still says `interpolate: false`.
  const open = await assembleFor(harness, 'session-a');
  assert.equal(reservedOf(open).text, 'I am deepseek-flash');
  assert.equal(reservedOf(open).interpolate, false, 'DSH still never interpolates this section');

  assert.equal(readLayer(userPath()).interpolateCustom, true);
  assert.equal(json(await call(harness.route, { url: SNAPSHOT_PATH })).layers.interpolate.effective, true);
});

test('g-026 switch: it survives a remount, which is what "no restart" would otherwise cost', async () => {
  const first = mount({ variables: SWITCH_VARIABLES, agents: [{ id: 'session-a' }] });
  assert.equal((await setSwitch(first.route, { enabled: true })).statusCode, 200);
  assert.equal((await putText(first.route, 'M={{model}}')).statusCode, 200);

  const second = mount({ variables: SWITCH_VARIABLES, agents: [{ id: 'session-a' }] });
  const restored = await assembleFor(second, 'session-a');
  assert.equal(reservedOf(restored).text, 'M=deepseek-flash', 'mount applies what the layers already state');
  assert.equal(reservedDefinition(second).interpolate, false, 'and still flips nothing');
  assert.equal(json(await call(second.route, { url: SNAPSHOT_PATH })).layers.interpolate.effective, true);
});

test('g-026 switch: closing restores the file byte for byte, and ON→OFF→ON leaves no residue', async () => {
  const harness = mount({ variables: SWITCH_VARIABLES, agents: [{ id: 'session-a' }] });
  assert.equal((await putText(harness.route, 'hello {{model}}')).statusCode, 200);
  const before = sha256(userPath());
  assert.equal(readLayer(userPath()).interpolateCustom, undefined, 'OFF is absence, not false');
  assert.equal(reservedOf(await assembleFor(harness, 'session-a')).text, 'hello {{model}}');

  await setSwitch(harness.route, { enabled: true });
  assert.equal(reservedOf(await assembleFor(harness, 'session-a')).text, 'hello deepseek-flash');
  const on = sha256(userPath());
  assert.notEqual(on, before);
  // Repeating ON is a no-op, and the expansion it drives is idempotent.
  assert.equal((await setSwitch(harness.route, { enabled: true })).statusCode, 200);
  assert.equal(sha256(userPath()), on, 'a repeated ON rewrites the same bytes');
  assert.equal(reservedDefinition(harness).interpolate, false);

  await setSwitch(harness.route, { enabled: false });
  assert.equal(sha256(userPath()), before, 'the pre-switch bytes are back exactly');
  assert.equal(reservedOf(await assembleFor(harness, 'session-a')).text, 'hello {{model}}', 'and the braces are literal again');

  await setSwitch(harness.route, { enabled: true });
  await setSwitch(harness.route, { enabled: false });
  assert.equal(sha256(userPath()), before, 'the cycle is idempotent in both directions');
  assert.equal(reservedDefinition(harness).interpolate, false);
  assert.equal(json(await call(harness.route, { url: SNAPSHOT_PATH })).layers.interpolate.effective, false);
});

test('g-026 switch: the request shape is validated before anything is read or written', async () => {
  const harness = mount({ variables: SWITCH_VARIABLES });
  const before = sha256(userPath());
  for (const body of [{}, { enabled: 'true' }, { enabled: 1 }, { enabled: null }]) {
    const res = await setSwitch(harness.route, body);
    assert.equal(res.statusCode, 400, JSON.stringify(body));
    assert.equal(json(res).code, 'invalid-enabled', JSON.stringify(body));
  }
  const bad = await setSwitch(harness.route, { enabled: true, layer: 'nope' });
  assert.equal(bad.statusCode, 400);
  assert.equal(json(bad).code, 'unknown-layer');
  assert.equal(sha256(userPath()), before, 'no byte moved');
});

test('g-026 write face: with the switch ON a throwing reference is refused, and zero bytes move', async () => {
  const harness = mount({ variables: SWITCH_VARIABLES });
  await setSwitch(harness.route, { enabled: true });
  const before = sha256(userPath());

  for (const text of ['keep {{nope}}', 'keep {{Upper}}', 'keep {{ lone {{c}}', 'keep {{{{model}}}}', 'keep {{a b}}']) {
    const res = await putText(harness.route, text);
    assert.equal(res.statusCode, 400, text);
    assert.equal(json(res).code, 'unresolvable-variable', text);
    assert.match(json(res).message, /Fix:/, text);
    assert.equal(sha256(userPath()), before, `zero bytes written for ${JSON.stringify(text)}`);
  }

  // The legal text still saves, and it is the switch being ON that gates this.
  const ok = await putText(harness.route, 'I am {{model}} in {{cwd}} via {{provider}}');
  assert.equal(ok.statusCode, 200);
  assert.equal(readLayer(userPath()).overrides[0].text, 'I am {{model}} in {{cwd}} via {{provider}}');
  assert.equal(readLayer(userPath()).interpolateCustom, true, 'saving the text does not turn the switch off');
});

test('g-026 write face: with the switch OFF every one of those texts is accepted, exactly as before', async () => {
  const harness = mount({ variables: SWITCH_VARIABLES });
  for (const text of ['keep {{nope}}', 'keep {{Upper}}', 'keep {{ lone {{c}}', 'keep {{{{model}}}}']) {
    assert.equal((await putText(harness.route, text)).statusCode, 200, text);
  }
  assert.equal(readLayer(userPath()).overrides[0].text, 'keep {{{{model}}}}');
});

test('g-026 write face: a registered name whose value is undefined here is saved, not refused', async () => {
  // The value belongs to the session, not to the text: a probe with no active
  // agent leaves agent-scoped providers valueless, and refusing the save would
  // make the switch unusable whenever no session is running (§16.3).
  const harness = mount({ variables: { model: undefined } });
  assert.equal((await setSwitch(harness.route, { enabled: true })).statusCode, 200);
  const res = await putText(harness.route, 'hi {{model}}');
  assert.equal(res.statusCode, 200);
  assert.equal(readLayer(userPath()).overrides[0].text, 'hi {{model}}');
});

test('g-026 write face: an import carrying a throwing reference is refused, dry run included', async () => {
  const harness = mount({ variables: SWITCH_VARIABLES });
  await setSwitch(harness.route, { enabled: true });
  const before = sha256(userPath());

  const document = {
    schema: 'dsh-prompt-setting/export',
    version: 1,
    layers: { user: { overrides: [{ name: CUSTOM_SECTION_NAME, action: 'replace', text: 'imported {{nope}}' }] } },
  };
  for (const suffix of ['', '?dryRun=true']) {
    const res = await call(harness.route, {
      method: 'POST',
      url: `${IMPORT_PATH}${suffix}`,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(document),
    });
    assert.equal(res.statusCode, 400, suffix);
    assert.equal(json(res).code, 'unresolvable-variable', suffix);
  }
  assert.equal(sha256(userPath()), before, 'the refused import wrote nothing, dry run or not');

  const good = {
    ...document,
    layers: { user: { overrides: [{ name: CUSTOM_SECTION_NAME, action: 'replace', text: 'imported {{model}}' }] } },
  };
  const ok = await call(harness.route, {
    method: 'POST',
    url: IMPORT_PATH,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(good),
  });
  assert.equal(ok.statusCode, 200);
  assert.equal(readLayer(userPath()).overrides[0].text, 'imported {{model}}');
  assert.equal(readLayer(userPath()).interpolateCustom, true, 'the switch survives the import');

  // The same document imports fine once the switch is closed — OFF is what makes
  // arbitrary braces legal again.
  await setSwitch(harness.route, { enabled: false });
  const closed = await call(harness.route, {
    method: 'POST',
    url: IMPORT_PATH,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(document),
  });
  assert.equal(closed.statusCode, 200);
  assert.equal(readLayer(userPath()).overrides[0].text, 'imported {{nope}}');
  assert.equal(readLayer(userPath()).interpolateCustom, undefined);
});

test('g-026 history check: opening the switch validates what is ALREADY stored and refuses with a fix', async () => {
  const harness = mount({ variables: SWITCH_VARIABLES });
  // Legal while the switch is closed: nothing interpolates, so nothing throws.
  assert.equal((await putText(harness.route, 'bomb {{nope}}')).statusCode, 200);
  const before = sha256(userPath());

  const res = await setSwitch(harness.route, { enabled: true });
  assert.equal(res.statusCode, 400);
  assert.equal(json(res).code, 'unresolvable-variable');
  assert.match(json(res).message, /Fix:/);
  assert.match(json(res).message, /nope/);
  assert.equal(sha256(userPath()), before, 'the switch was not written');
  assert.equal(reservedDefinition(harness).interpolate, false, 'and the live definition stays closed');
});

test('g-026 history check: a bomb in the WORKSPACE layer also blocks opening the user layer', async () => {
  // The switch is inherited: a workspace layer that states nothing inherits the
  // user layer, so opening the user layer arms every such workspace.
  const workspace = workspaceWith('ws-bomb', 'session-a', {
    version: 1,
    overrides: [{ name: CUSTOM_SECTION_NAME, action: 'replace', text: 'ws {{nope}}' }],
  });
  const harness = mount({ variables: SWITCH_VARIABLES, workspaces: [workspace] });
  const res = await setSwitch(harness.route, { enabled: true });
  assert.equal(res.statusCode, 400);
  assert.match(json(res).message, /workspace layer/);

  // A workspace layer that explicitly states OFF cannot throw, so it no longer
  // blocks the user layer.
  const off = workspaceWith('ws-off', 'session-b', {
    version: 1,
    interpolateCustom: false,
    overrides: [{ name: CUSTOM_SECTION_NAME, action: 'replace', text: 'ws {{nope}}' }],
  });
  const second = mount({ variables: SWITCH_VARIABLES, workspaces: [workspace, off] });
  // Both are visible; the still-unstated bomb keeps the refusal honest.
  assert.equal((await setSwitch(second.route, { enabled: true })).statusCode, 400);
});

test('g-026 rev15 load time: a hand-armed layer with a dead reference is NOT degraded any more', async () => {
  // Revision 15 (design A) deletes the load-time interpolation self-check. It
  // used to disable a layer whose stored text would throw if the section
  // interpolated — but the section never interpolates, so the text is harmless,
  // and disabling it would silently discard the user's prompt. What replaces the
  // assertion is stronger: the layer is fully enabled, its text reaches the
  // prompt, and the dead reference is graded literal exactly as g-025 grades it.
  writeRaw(userPath(), JSON.stringify({
    version: 1,
    interpolateCustom: true,
    overrides: [{ name: CUSTOM_SECTION_NAME, action: 'replace', text: 'x {{nope}}' }],
  }));
  const harness = mount({ variables: SWITCH_VARIABLES });
  const payload = json(await call(harness.route, { url: SNAPSHOT_PATH }));
  assert.equal(payload.layers.user.enabled, true, 'the layer contributes everything');
  assert.equal(payload.layers.user.reason, null);
  assert.equal(payload.layers.interpolate.user, true, 'the switch it states is read as stated');
  assert.equal(payload.layers.interpolate.effective, true);
  assert.equal(payload.rendered.endsWith('x {{nope}}'), true, 'the braces reach the model literally');
  assert.equal(payload.renderedResolved, true);
  assert.deepEqual(payload.unresolvedThrowing, []);
  assert.deepEqual(payload.unresolvedLiteral, ['nope'], 'graded where it belongs: literal, not throwing');
});

test('g-026 load time: the same file loads untouched while the switch is closed', async () => {
  writeRaw(userPath(), JSON.stringify({
    version: 1,
    overrides: [{ name: CUSTOM_SECTION_NAME, action: 'replace', text: 'x {{nope}}' }],
  }));
  const harness = mount({ variables: SWITCH_VARIABLES });
  const payload = json(await call(harness.route, { url: SNAPSHOT_PATH }));
  assert.equal(payload.layers.user.enabled, true);
  assert.equal(payload.layers.user.reason, null);
  assert.equal(payload.rendered.endsWith('x {{nope}}'), true, 'the braces reach the model literally');
});

test('g-026 rev15: a valueless reference stays literal whether the switch is open or closed', async () => {
  // `model` is registered but has no value in this assembly, so the text is
  // storable (a warned reference) and the two gradings are directly comparable.
  // Revision 14 held such a turn back; Revision 15 (design A) does not have to,
  // because the section never interpolates — the reference is simply left
  // literal by the plugin's own lenient expansion, and the preview says so.
  const harness = mount({ variables: { model: undefined }, agents: [{ id: 'session-a' }] });
  assert.equal((await putText(harness.route, 'I am {{model}}')).statusCode, 200);

  const closed = json(await call(harness.route, { url: SNAPSHOT_PATH }));
  assert.equal(closed.rendered.endsWith('I am {{model}}'), true);
  assert.equal(closed.renderedResolved, true);
  assert.deepEqual(closed.unresolvedThrowing, []);
  assert.deepEqual(closed.unresolvedLiteral, ['model'], 'closed: literal, not a fault');
  assert.equal(Object.hasOwn(closed.layers, 'interpolationHold'), false, 'rev15: the hold field is gone');

  await setSwitch(harness.route, { enabled: true });
  const open = json(await call(harness.route, { url: SNAPSHOT_PATH }));
  assert.equal(open.rendered.endsWith('I am {{model}}'), true, 'a value this assembly lacks is left literal');
  assert.equal(open.renderedResolved, true);
  assert.deepEqual(open.unresolvedThrowing, [], 'nothing about this turn can throw');
  assert.deepEqual(open.unresolvedLiteral, ['model']);
  assert.equal(open.layers.interpolate.effective, true);
  assert.equal(Object.hasOwn(open.layers, 'interpolationHold'), false);

  // The real assembly of a session agrees, and DSH is still never handed the
  // text as an interpolating section.
  const assembly = await assembleFor(harness, 'session-a');
  assert.equal(reservedOf(assembly).text, 'I am {{model}}');
  assert.equal(reservedOf(assembly).interpolate, false);
});

test('g-026 scope: the workspace layer states its own value and wins over the user layer', async () => {
  const workspace = workspaceWith('ws-off-2', 'session-a', {
    version: 1,
    interpolateCustom: false,
    overrides: [{ name: CUSTOM_SECTION_NAME, action: 'replace', text: 'ws {{nope}}' }],
  });
  const harness = mount({ variables: SWITCH_VARIABLES, workspaces: [workspace] });
  assert.equal((await setSwitch(harness.route, { enabled: true })).statusCode, 200);

  const scoped = json(await call(harness.route, { url: `${SNAPSHOT_PATH}?session=session-a` }));
  assert.deepEqual(scoped.layers.interpolate, { effective: false, user: true, workspace: false });
  assert.equal(scoped.rendered.includes('ws {{nope}}'), true, 'the workspace text stays literal');

  const global = json(await call(harness.route, { url: SNAPSHOT_PATH }));
  assert.deepEqual(global.layers.interpolate, { effective: true, user: true, workspace: null });
});

test('g-026 scope: writing into a workspace layer is gated by that layer, not by the user layer', async () => {
  const workspace = workspaceWith('ws-write', 'session-a', {
    version: 1,
    interpolateCustom: false,
    overrides: [],
  });
  const harness = mount({ variables: SWITCH_VARIABLES, workspaces: [workspace] });
  const path = join(workspace.path, '.dsh-prompt-setting', 'overrides.json');
  const body = {
    layer: 'workspace',
    session: 'session-a',
    section: { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'ws {{nope}}' },
  };
  const put = (text) => call(harness.route, {
    method: 'PUT',
    url: OVERRIDES_PATH,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...body, section: { ...body.section, text } }),
  });

  // Workspace OFF while the user layer is ON: the workspace text is not
  // validated, because in that scope the section does not interpolate.
  assert.equal((await setSwitch(harness.route, { enabled: true })).statusCode, 200);
  assert.equal((await put('ws {{nope}}')).statusCode, 200);
  assert.equal(readLayer(path).overrides[0].text, 'ws {{nope}}');
  assert.equal(readLayer(path).interpolateCustom, false, 'writing text never writes the switch');

  // ...and that stored text is exactly what blocks opening THIS layer: the same
  // historical-text check, aimed at the workspace layer.
  const blocked = await setSwitch(harness.route, { enabled: true, layer: 'workspace', session: 'session-a' });
  assert.equal(blocked.statusCode, 400);
  assert.match(json(blocked).message, /workspace layer/);

  // Make the stored text safe, then open the layer for real.
  assert.equal((await put('ws {{model}}')).statusCode, 200);
  assert.equal((await setSwitch(harness.route, { enabled: true, layer: 'workspace', session: 'session-a' })).statusCode, 200);
  assert.equal(readLayer(path).interpolateCustom, true);

  // Now this layer's own writes are gated by this layer's own switch.
  const before = sha256(path);
  const refused = await put('ws2 {{also_nope}}');
  assert.equal(refused.statusCode, 400);
  assert.equal(json(refused).code, 'unresolvable-variable');
  assert.equal(sha256(path), before);
});

test('g-026 switch: an unreadable variable table refuses the write instead of guessing', async () => {
  // A profile whose assemble throws cannot answer "is this name registered?".
  // Guessing "yes" is how a bomb gets in, so the write answers 503.
  const harness = mount({
    variables: SWITCH_VARIABLES,
    beforeDispatch: () => {
      throw new Error('assembly exploded');
    },
  });
  // The probe for the switch itself fails, so even opening is refused — and it
  // is refused as a failure of this process, not as a fault in the user's text.
  const res = await setSwitch(harness.route, { enabled: true });
  assert.equal(res.statusCode, 503);
  assert.equal(json(res).code, 'variable-lookup-failed');
  assert.equal(sha256(userPath()), 'missing');
});

// ---------------------------------------------------------------------------
// Revision 12 (g-026 att-002): the independent audit's four findings, frozen as
// regressions.
//
// F1 — the write/enable/import verdict is about the TEXT, not about the write
// target: a reference is refused whenever it can reach an assembly that
// interpolates. The audit's two-step bypass is the first test below; the
// reverse direction (a write into the user layer while a workspace is armed) is
// the second and third.
// F2 — the advisories travel on the response.
// F3 — the assembly decides on its OWN context; no process-wide field, and a
// session-less ping cannot move a session's behaviour.
// F4 — three states, with explicit OFF able to close over an ON user layer and
// the legacy close still reverting byte for byte.
// ---------------------------------------------------------------------------

/** The workspace layer's config path, from its registry row. */
function layerPath(workspace) {
  return join(workspace.path, '.dsh-prompt-setting', 'overrides.json');
}

/** Call the override route for one layer. */
function putLayer(route, layer, text, session) {
  return call(route, {
    method: 'PUT',
    url: OVERRIDES_PATH,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      layer,
      section: { name: CUSTOM_SECTION_NAME, action: 'replace', text },
      ...(session === undefined ? {} : { session }),
    }),
  });
}

/** One real assembly for a session, through the fake host's own `assemble`. */
async function assembleFor(harness, sessionId) {
  const agent = harness.agents.get(sessionId);
  return harness.systemPrompt.assemble({ agent, scope: agent });
}

/** The reserved section of an assembly, or undefined. */
function reservedOf(assembly) {
  return assembly.sections.find((section) => section.name === CUSTOM_SECTION_NAME);
}

test('g-026 rev12 F1: a bomb stored while everything is closed cannot be armed by another layer', async () => {
  const workspace = workspaceWith('ws-arm', 'session-a', { version: 1, overrides: [] });
  const path = join(workspace.path, '.dsh-prompt-setting', 'overrides.json');
  const harness = mount({ variables: SWITCH_VARIABLES, workspaces: [workspace] });

  // Step 1 of the audit's bypass: legal while nothing interpolates — and it must
  // stay 200, because that is the closed-state contract the switch rests on.
  assert.equal((await putText(harness.route, 'x {{nope}}')).statusCode, 200);
  const userHash = sha256(userPath());
  const wsHash = sha256(path);

  // Step 2: arming the WORKSPACE layer would render that user text through this
  // workspace (this workspace carries no entry of its own, so the merge picks the
  // user's). The old check only looked at the layer being written and let this
  // through, after which every turn of session-a threw.
  const res = await setSwitch(harness.route, { enabled: true, layer: 'workspace', session: 'session-a' });
  assert.equal(res.statusCode, 400);
  assert.equal(json(res).code, 'unresolvable-variable');
  assert.match(json(res).message, /user layer/);
  assert.equal(sha256(userPath()), userHash, 'zero bytes in the user layer');
  assert.equal(sha256(path), wsHash, 'zero bytes in the workspace layer');
  assert.equal(Object.hasOwn(readLayer(path), 'interpolateCustom'), false, 'and the switch did not move');

  // The same arming write succeeds once the stored text is safe.
  assert.equal((await putText(harness.route, 'x {{model}}')).statusCode, 200);
  assert.equal((await setSwitch(harness.route, { enabled: true, layer: 'workspace', session: 'session-a' })).statusCode, 200);
});

test('g-026 rev12 F1: with a workspace armed, the user layer text is gated as well', async () => {
  const workspace = workspaceWith('ws-rev', 'session-a', { version: 1, overrides: [] });
  const harness = mount({ variables: SWITCH_VARIABLES, workspaces: [workspace] });
  assert.equal((await setSwitch(harness.route, { enabled: true, layer: 'workspace', session: 'session-a' })).statusCode, 200);

  // The reverse bypass: the user layer's own flag is off, but its text is merged
  // into every session of this armed workspace, so this write really would arm a
  // per-turn throw. The old per-layer check answered 200.
  const before = sha256(userPath());
  const res = await putText(harness.route, 'y {{also_nope}}');
  assert.equal(res.statusCode, 400);
  assert.equal(json(res).code, 'unresolvable-variable');
  assert.match(json(res).message, /user layer/);
  assert.equal(sha256(userPath()), before, 'zero bytes written');
  assert.equal(existsSync(userPath()), false, 'and the file was never created');

  // Writing the same bomb into the armed workspace is refused by the same rule.
  const wsBefore = sha256(layerPath(workspace));
  const ws = await putLayer(harness.route, 'workspace', 'z {{also_nope}}', 'session-a');
  assert.equal(ws.statusCode, 400);
  assert.equal(sha256(layerPath(workspace)), wsBefore);
});

test('g-026 rev12 F1: the same verdict covers import, dry run included', async () => {
  const workspace = workspaceWith('ws-imp', 'session-a', { version: 1, overrides: [] });
  const harness = mount({ variables: SWITCH_VARIABLES, workspaces: [workspace] });
  assert.equal((await setSwitch(harness.route, { enabled: true, layer: 'workspace', session: 'session-a' })).statusCode, 200);
  const before = sha256(userPath());

  const document = {
    schema: 'dsh-prompt-setting/export',
    version: 1,
    layers: { user: { overrides: [{ name: CUSTOM_SECTION_NAME, action: 'replace', text: 'imported {{nope}}' }] } },
  };
  for (const suffix of ['', '?dryRun=true']) {
    const res = await call(harness.route, {
      method: 'POST',
      url: `${IMPORT_PATH}${suffix}`,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(document),
    });
    assert.equal(res.statusCode, 400, suffix);
    assert.equal(json(res).code, 'unresolvable-variable', suffix);
    assert.match(json(res).message, /user layer/, suffix);
  }
  assert.equal(sha256(userPath()), before, 'the refused import wrote nothing, dry run or not');

  // An import of safe text still lands, and does not disturb the armed layer.
  const good = {
    ...document,
    layers: { user: { overrides: [{ name: CUSTOM_SECTION_NAME, action: 'replace', text: 'imported {{model}}' }] } },
  };
  const ok = await call(harness.route, {
    method: 'POST',
    url: IMPORT_PATH,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(good),
  });
  assert.equal(ok.statusCode, 200);
  assert.equal(readLayer(userPath()).overrides[0].text, 'imported {{model}}');
});

test('g-026 rev12 F1: an explicitly closed workspace is the one place literal braces stay storable', async () => {
  // The rule is per-text participation, not "any layer armed", and this is the
  // case that tells them apart: a workspace that states OFF renders its own text
  // literally in every session it owns, so its braces provably cannot throw and
  // are not refused. (It is also why F4's explicit OFF is worth having.)
  const workspace = workspaceWith('ws-closed', 'session-a', {
    version: 1,
    interpolateCustom: false,
    overrides: [],
  });
  const path = layerPath(workspace);
  const harness = mount({ variables: SWITCH_VARIABLES, workspaces: [workspace] });
  assert.equal((await setSwitch(harness.route, { enabled: true })).statusCode, 200);

  assert.equal((await putLayer(harness.route, 'workspace', 'ws {{nope}}', 'session-a')).statusCode, 200);
  assert.equal(readLayer(path).overrides[0].text, 'ws {{nope}}');

  const scoped = json(await call(harness.route, { url: `${SNAPSHOT_PATH}?session=session-a` }));
  assert.deepEqual(scoped.layers.interpolate, { effective: false, user: true, workspace: false });
  assert.equal(scoped.rendered.includes('ws {{nope}}'), true, 'the real render for that session is literal');
  const global = json(await call(harness.route, { url: SNAPSHOT_PATH }));
  assert.deepEqual(global.layers.interpolate, { effective: true, user: true, workspace: null });

  // ...but arming THAT layer is refused while its own text is a bomb, because
  // after the change it is the layer's text that interpolates.
  const blocked = await setSwitch(harness.route, { enabled: true, layer: 'workspace', session: 'session-a' });
  assert.equal(blocked.statusCode, 400);
  assert.match(json(blocked).message, /workspace layer/);
});

test('g-026 rev15 F1 at load: a hand-armed pair of layers is left enabled, and the dead reference stays literal', async () => {
  // The Revision 12 load-time half, re-stated for the design that removed it: the
  // user layer states ON, the workspace layer states nothing and carries a dead
  // reference. Revision 15 does not degrade it — nothing about the text can break
  // an assembly — so the assertion is that both layers keep contributing and the
  // reference is graded literal.
  writeRaw(userPath(), JSON.stringify({ version: 1, interpolateCustom: true, overrides: [] }));
  const workspace = workspaceWith('ws-load', 'session-a', {
    version: 1,
    overrides: [{ name: CUSTOM_SECTION_NAME, action: 'replace', text: 'ws {{nope}}' }],
  });
  const harness = mount({ variables: SWITCH_VARIABLES, workspaces: [workspace] });

  const scoped = json(await call(harness.route, { url: `${SNAPSHOT_PATH}?session=session-a` }));
  assert.equal(scoped.layers.workspace.enabled, true, 'nothing is taken out of the assembly any more');
  assert.equal(scoped.layers.workspace.reason, null);
  assert.equal(scoped.rendered.includes('ws {{nope}}'), true, 'the dead reference is the literal the user wrote');
  assert.deepEqual(scoped.unresolvedThrowing, []);
  assert.deepEqual(scoped.unresolvedLiteral, ['nope']);
  // The user layer keeps contributing as well: this is not a degradation of the
  // profile, and there is no other layer to degrade.
  const global = json(await call(harness.route, { url: SNAPSHOT_PATH }));
  assert.deepEqual([global.layers.user.enabled, global.layers.interpolate.user], [true, true]);
  // A workspace whose text resolves expands it, in that workspace's own scope.
  const safe = workspaceWith('ws-safe', 'session-b', {
    version: 1,
    overrides: [{ name: CUSTOM_SECTION_NAME, action: 'replace', text: 'ws {{model}}' }],
  });
  const second = mount({ variables: SWITCH_VARIABLES, workspaces: [workspace, safe] });
  const both = json(await call(second.route, { url: `${SNAPSHOT_PATH}?session=session-b` }));
  assert.equal(both.layers.workspace.enabled, true);
  assert.equal(both.rendered.includes('ws deepseek-flash'), true);
});

test('g-026 rev12 F2: a registered-but-valueless reference is saved AND reported', async () => {
  const harness = mount({ variables: { model: undefined, cwd: '/work' } });
  assert.equal((await setSwitch(harness.route, { enabled: true })).statusCode, 200);

  const saved = await putText(harness.route, 'hi {{model}}');
  assert.equal(saved.statusCode, 200);
  assert.equal(json(saved).warnings.length, 1);
  assert.equal(json(saved).warnings[0].name, 'model');
  assert.equal(json(saved).warnings[0].kind, 'undefined-value');
  assert.match(json(saved).warnings[0].message, /no value/);
  assert.equal(readLayer(userPath()).overrides[0].text, 'hi {{model}}', 'the save still happened');

  // A safe text reports nothing at all — the field is additive, not decorative.
  const clean = await putText(harness.route, 'hi {{cwd}}');
  assert.equal(clean.statusCode, 200);
  assert.equal(Object.hasOwn(json(clean), 'warnings'), false);

  // Closing warns about nothing, and re-arming re-reports what is stored: the
  // advisory is a property of the text, so it comes back with the arming write.
  assert.equal(Object.hasOwn(json(await setSwitch(harness.route, { enabled: false })), 'warnings'), false);
  assert.equal((await putText(harness.route, 'hi {{model}}')).statusCode, 200);
  const reopened = await setSwitch(harness.route, { enabled: true });
  assert.equal(reopened.statusCode, 200);
  assert.equal(json(reopened).warnings[0].name, 'model');
  assert.match(json(reopened).warnings[0].message, /user layer/);
});

test('g-026 rev12 F3: the assembly decides on its own context, so a session-less ping cannot move it', async () => {
  const workspace = workspaceWith('ws-f3', 'session-a', {
    version: 1,
    interpolateCustom: true,
    overrides: [{ name: CUSTOM_SECTION_NAME, action: 'replace', text: 'A={{model}}' }],
  });
  const harness = mount({ variables: SWITCH_VARIABLES, workspaces: [workspace] });

  const first = await assembleFor(harness, 'session-a');
  assert.equal(reservedOf(first).interpolate, false, 'the section is never handed to the strict interpolator');
  assert.equal(reservedOf(first).text, 'A=deepseek-flash', 'the armed workspace layer expands for its own session');
  assert.equal(
    renderSections(first.sections, first.variables).text.includes('A=deepseek-flash'),
    true,
    'and the rendered assembly carries the value',
  );

  // The ping carries no session. Historically it recomputed the global view and
  // wrote it onto the one live flag, which turned this session's next turn
  // literal even though nothing about the session had changed.
  assert.equal((await call(harness.route, { url: PING_PATH })).statusCode, 200);
  const afterPing = await assembleFor(harness, 'session-a');
  assert.equal(reservedOf(afterPing).text, 'A=deepseek-flash', 'the ping cannot disarm a session that states ON');
  assert.equal(renderSections(afterPing.sections, afterPing.variables).text.includes('A=deepseek-flash'), true);

  // The unscoped assembly is a different context and stays closed: nobody armed
  // the user layer, and the workspace override is not merged into it at all.
  const global = await harness.systemPrompt.assemble();
  assert.equal(reservedOf(global).interpolate, false);
  assert.equal(renderSections(global.sections, global.variables).text.includes('A='), false);

  // The mirror the routes read still answers "the unscoped view", which is what
  // makes a session-less request a no-op on the live definition.
  assert.equal(reservedDefinition(harness).interpolate, false);
});

test('g-026 rev12 F3: interleaved sessions keep the reported effective and the real render in step', async () => {
  const armed = workspaceWith('ws-i-on', 'session-a', {
    version: 1,
    interpolateCustom: true,
    overrides: [{ name: CUSTOM_SECTION_NAME, action: 'replace', text: 'A={{model}}' }],
  });
  const closed = workspaceWith('ws-i-off', 'session-b', {
    version: 1,
    overrides: [{ name: CUSTOM_SECTION_NAME, action: 'replace', text: 'B={{model}}' }],
  });
  const harness = mount({ variables: SWITCH_VARIABLES, workspaces: [armed, closed] });

  const view = async (session) => json(await call(harness.route, { url: `${SNAPSHOT_PATH}?session=${session}` }));
  const before = { a: await view('session-a'), b: await view('session-b') };
  // Interleave a session-less request between the two sessions' views: this is
  // the sequence that made a single global flag report one thing and render
  // another.
  await call(harness.route, { url: PING_PATH });
  const after = { a: await view('session-a'), b: await view('session-b') };

  for (const [key, session] of [['a', 'session-a'], ['b', 'session-b']]) {
    assert.deepEqual(after[key].layers.interpolate, before[key].layers.interpolate, `${session} view is stable`);
  }
  assert.equal(after.a.layers.interpolate.effective, true);
  assert.equal(after.b.layers.interpolate.effective, false);

  const a = await assembleFor(harness, 'session-a');
  const b = await assembleFor(harness, 'session-b');
  assert.equal(reservedOf(a).interpolate, false, 'A: the section is never interpolated by DSH');
  assert.equal(reservedOf(b).interpolate, false);
  assert.equal(reservedOf(a).text, 'A=deepseek-flash', 'A: reported effective = expanded for real');
  assert.equal(reservedOf(b).text, 'B={{model}}', 'B: reported effective OFF = left literal');
  assert.equal(renderSections(a.sections, a.variables).text.endsWith('A=deepseek-flash'), true);
  assert.equal(renderSections(b.sections, b.variables).text.endsWith('B={{model}}'), true);
  // The snapshot's own bytes agree with the real renderer of each session.
  assert.equal(after.a.rendered.endsWith('A=deepseek-flash'), true);
  assert.equal(after.b.rendered.endsWith('B={{model}}'), true);
});

test('g-026 rev12 F4: three states, and an explicit OFF closes over an ON user layer', async () => {
  const workspace = workspaceWith('ws-three', 'session-a', { version: 1, overrides: [] });
  const path = layerPath(workspace);
  const harness = mount({ variables: SWITCH_VARIABLES, workspaces: [workspace] });
  assert.equal((await setSwitch(harness.route, { enabled: true })).statusCode, 200);

  // Unstated: it inherits ON. That is the state the old two-valued write could
  // not leave, and the state the UI used to render as OFF while the session
  // really interpolated.
  const inherited = json(await call(harness.route, { url: `${SNAPSHOT_PATH}?session=session-a` }));
  assert.deepEqual(inherited.layers.interpolate, { effective: true, user: true, workspace: null });

  // Explicit OFF: the boolean is written, which `enabled:false` cannot express.
  const off = await setSwitch(harness.route, { state: 'off', layer: 'workspace', session: 'session-a' });
  assert.equal(off.statusCode, 200);
  assert.equal(json(off).state, 'off');
  assert.deepEqual(json(off).saved, { enabled: false, state: 'off' });
  assert.equal(readLayer(path).interpolateCustom, false, 'the key is present and false');
  assert.deepEqual(
    json(await call(harness.route, { url: `${SNAPSHOT_PATH}?session=session-a` })).layers.interpolate,
    { effective: false, user: true, workspace: false },
  );
  // The real assembly agrees with the report.
  assert.equal(reservedOf(await assembleFor(harness, 'session-a')).interpolate, false);

  // Back to unstated: the key is DELETED, not written as a third value.
  assert.equal((await setSwitch(harness.route, { state: 'inherit', layer: 'workspace', session: 'session-a' })).statusCode, 200);
  assert.equal(Object.hasOwn(readLayer(path), 'interpolateCustom'), false);

  // Explicit ON, then the legacy close: byte-for-byte back to unstated.
  assert.equal((await setSwitch(harness.route, { state: 'on', layer: 'workspace', session: 'session-a' })).statusCode, 200);
  assert.equal(readLayer(path).interpolateCustom, true);
  assert.equal((await setSwitch(harness.route, { enabled: false, layer: 'workspace', session: 'session-a' })).statusCode, 200);
  assert.equal(Object.hasOwn(readLayer(path), 'interpolateCustom'), false, 'the legacy close still reverts exactly');

  // Shape: anything that is not one of the three states is refused, zero bytes.
  const hash = sha256(path);
  for (const state of ['maybe', '', 1, true, {}]) {
    const res = await setSwitch(harness.route, { state, layer: 'workspace', session: 'session-a' });
    assert.equal(res.statusCode, 400, JSON.stringify(state));
    assert.equal(json(res).code, 'invalid-state', JSON.stringify(state));
  }
  assert.equal(sha256(path), hash, 'no byte moved');
  // And a body with neither spelling keeps the pre-Revision-12 answer.
  const empty = await setSwitch(harness.route, { layer: 'workspace', session: 'session-a' });
  assert.equal(empty.statusCode, 400);
  assert.equal(json(empty).code, 'invalid-enabled');
});

// ---------------------------------------------------------------------------
// Revision 13 (g-026): the two fail-opens the second independent audit found.
// Both are one rule — a verdict may not be taken from data other than the data
// the decision actually uses — so each test moves the two sources apart and
// asserts the write (D1) or the turn (D2) fails closed instead of open.
// ---------------------------------------------------------------------------

test('g-026 rev13 D1: a workspace the registry only lists mid-request cannot slip past the F1 verdict', async () => {
  const workspace = workspaceWith('ws-late', 'session-late', { version: 1, overrides: [] });
  const path = layerPath(workspace);
  // `registry.list()` reads this binding on every call, so the test can move the
  // registry between the two moments the audit separated: the cache refresh at
  // the top of the request (workspace not listed yet) and `targetFor` after the
  // body was read (workspace listed). That is the disagreement — the F1 verdict
  // ranged over `state.workspaces`, the write target over `registry.list()`.
  let rows = [];
  const options = { variables: SWITCH_VARIABLES };
  Object.defineProperty(options, 'workspaces', { get: () => rows, configurable: true });
  const harness = mount(options);
  // Arm the USER layer while no workspace exists at all, so the user's flag is
  // what arms the late workspace layer — and only the cross-layer rule can see it.
  assert.equal((await setSwitch(harness.route, { enabled: true })).statusCode, 200);
  const before = sha256(path);

  const body = JSON.stringify({
    layer: 'workspace',
    session: 'session-late',
    section: { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'bomb {{nope}}' },
  });
  const res = makeResponse();
  await harness.route.handler({
    method: 'PUT',
    url: OVERRIDES_PATH,
    headers: { 'content-type': 'application/json' },
    destroy() {},
    async *[Symbol.asyncIterator]() {
      // The body appears only after `refreshLayers()` has already run for this
      // request, i.e. after the cache was built without the workspace in it.
      rows = [workspace];
      yield Buffer.from(body);
    },
  }, res);

  assert.equal(res.statusCode, 400, 'the target is judged, never skipped because the cache had not seen it');
  assert.equal(json(res).code, 'unresolvable-variable');
  assert.equal(sha256(path), before, 'zero bytes written');
  assert.equal(readLayer(path).overrides.length, 0);

  // The next request sees the same workspace through the normal path, and the
  // same text is refused there too — the verdict does not depend on the timing.
  assert.equal((await putLayer(harness.route, 'workspace', 'bomb {{nope}}', 'session-late')).statusCode, 400);
  assert.equal(sha256(path), before, 'still zero bytes');
});

test('g-026 rev15 D2: a layer that states ON with an unregistered name cannot fail the first turn', async () => {
  // Cross-process residue or a hand edit: the layer states ON and carries a name
  // nothing registers. The Revision 13 exploit was that the first turn after
  // mount ran before any variable table existed, so the name half of the check
  // slipped through and the turn threw. Under design A there is no window at
  // all: the section is never interpolated, so the first turn is literal and
  // safe by construction.
  writeRaw(userPath(), JSON.stringify({
    version: 1,
    interpolateCustom: true,
    overrides: [{ name: CUSTOM_SECTION_NAME, action: 'replace', text: 'x {{nope}}' }],
  }));
  const agent = { id: 'session-a' };
  const harness = mount({ variables: SWITCH_VARIABLES, agents: [agent] });

  // Not one route request has run: `state.variables` is still null, and that no
  // longer matters to the assembly path.
  const first = await assembleFor(harness, 'session-a');
  const reserved = reservedOf(first);
  assert.equal(reserved.text, 'x {{nope}}', 'the dead reference is left exactly as written');
  assert.equal(reserved.interpolate, false, 'and the strict interpolator is never pointed at it');

  const scoped = json(await call(harness.route, { url: `${SNAPSHOT_PATH}?session=session-a` }));
  assert.equal(Object.hasOwn(scoped.layers, 'interpolationHold'), false, 'rev15: no hold state exists');
  assert.equal(scoped.layers.user.enabled, true, 'the layer is not degraded — it has nothing to be degraded for');
  assert.equal(scoped.layers.user.reason, null);
  assert.equal(scoped.rendered.endsWith('x {{nope}}'), true);
  assert.deepEqual(scoped.unresolvedLiteral, ['nope']);
});

test('g-026 rev15 E1: a registered-but-valueless name is left literal, not "held"', async () => {
  // The write face is soft (the save is accepted with a warning, because the
  // probe table is not the session's table), and Revision 15 makes the assembly
  // soft in the same way: this very table has no value for this very name, so
  // the reference is left literal by the lenient expansion. There is no throw to
  // hold back and no hold state to report.
  writeRaw(userPath(), JSON.stringify({
    version: 1,
    interpolateCustom: true,
    overrides: [{ name: CUSTOM_SECTION_NAME, action: 'replace', text: 'hi {{model}}' }],
  }));
  const agent = { id: 'session-u' };
  const harness = mount({ variables: { model: undefined }, agents: [agent] });

  const first = await assembleFor(harness, 'session-u');
  assert.equal(reservedOf(first).text, 'hi {{model}}', 'no value in this assembly ⇒ the reference stays literal');
  assert.equal(reservedOf(first).interpolate, false);

  const snap = json(await call(harness.route, { url: `${SNAPSHOT_PATH}?session=session-u` }));
  assert.equal(Object.hasOwn(snap.layers, 'interpolationHold'), false);
  assert.equal(snap.layers.user.enabled, true, 'the write/load face still warns instead of refusing the layer');
  assert.equal(snap.rendered.endsWith('hi {{model}}'), true);
  assert.deepEqual(snap.unresolvedLiteral, ['model']);
  assert.deepEqual(snap.unresolvedThrowing, []);
});

test('g-026 rev15 E2/F1: a listener that rewrites the reserved section cannot arm a throw', async () => {
  // The audit's E2 asked where the verdict is taken. Revision 15 removes the
  // verdict entirely: the expansion reads the section list `applyOverrides`
  // produced and the table this assembly carries, and it is lenient — so every
  // rewrite another listener can perform costs at most "this turn was not
  // expanded", never a failed turn.

  // Direction A — an INNER listener (registered after this plugin, without
  // `prepend`) rewrites the reserved text into a dead reference. The expansion
  // runs after it, cannot resolve the name, and leaves it literal.
  writeRaw(userPath(), JSON.stringify({ version: 1, interpolateCustom: true, overrides: [] }));
  const inner = mount({ variables: {}, agents: [{ id: 'session-e2a' }] });
  inner.ctx.on('system-prompt/assemble', async (assembly, context, next) => {
    const result = await next();
    return {
      ...result,
      sections: result.sections.map((section) => (section.name === CUSTOM_SECTION_NAME
        ? { ...section, text: 'boom {{missing}}' }
        : section)),
    };
  });
  const caught = reservedOf(await assembleFor(inner, 'session-e2a'));
  assert.equal(caught.text, 'boom {{missing}}', 'the final section text is what this turn renders');
  assert.equal(caught.interpolate, false, 'and it is never handed to the strict interpolator');
  const caughtSnap = json(await call(inner.route, { url: `${SNAPSHOT_PATH}?session=session-e2a` }));
  assert.equal(Object.hasOwn(caughtSnap.layers, 'interpolationHold'), false);

  // Direction B — an OUTER listener registered AFTER this plugin's mount: the F1
  // shape, where `{prepend: true}` makes a late registration the outermost one.
  // It rewrites the finished value, so the plugin's expansion is overwritten —
  // and that is the whole point. The section still says `interpolate: false`, so
  // the worst case is "not expanded", never a throw.
  const outer = mount({ variables: {}, agents: [{ id: 'session-e2b' }] });
  outer.ctx.on('system-prompt/assemble', async (assembly, context, next) => {
    const result = await next();
    return {
      ...result,
      sections: result.sections.map((section) => (section.name === CUSTOM_SECTION_NAME
        ? { ...section, text: 'late {{nope}}' }
        : section)),
    };
  }, { prepend: true });
  const overwritten = reservedOf(await assembleFor(outer, 'session-e2b'));
  assert.equal(overwritten.text, 'late {{nope}}', 'the outer rewrite wins, as it must');
  assert.equal(overwritten.interpolate, false, 'and it is still never interpolated by DSH');

  // Direction C — an outer listener that only ADDS a value afterwards. The
  // expansion ran a moment earlier with the table it had, so this turn is not
  // expanded: the user sees the literal braces, and the turn is still safe.
  writeRaw(userPath(), JSON.stringify({
    version: 1,
    interpolateCustom: true,
    overrides: [{ name: CUSTOM_SECTION_NAME, action: 'replace', text: 'late is {{late}}' }],
  }));
  const recovered = mount({ variables: {}, agents: [{ id: 'session-e2c' }] });
  recovered.ctx.on('system-prompt/assemble', async (assembly, context, next) => {
    const result = await next();
    return { ...result, variables: { ...result.variables, late: 'L' } };
  }, { prepend: true });
  const safe = reservedOf(await assembleFor(recovered, 'session-e2c'));
  assert.equal(safe.text, 'late is {{late}}', 'the value arrived too late: unexpanded, not broken');
  assert.equal(safe.interpolate, false);
});

test('g-026 rev15: the switch is the only state — ON expands, OFF is literal, and nothing is remembered', async () => {
  // The audit's E3 was about a hold map that remembered stale reasons. Revision
  // 15 deletes the map, so the assertion becomes the stronger one: the switch is
  // the only state that exists, ON expands, OFF is literal, and there is nothing
  // left to go stale.
  const harness = mount({ variables: { model: 'M' }, agents: [{ id: 'session-e3' }] });
  assert.equal((await setSwitch(harness.route, { enabled: true })).statusCode, 200);
  assert.equal((await putText(harness.route, 'I am {{model}}')).statusCode, 200);

  assert.equal(reservedOf(await assembleFor(harness, 'session-e3')).text, 'I am M');
  const live = json(await call(harness.route, { url: `${SNAPSHOT_PATH}?session=session-e3` }));
  assert.equal(live.rendered.includes('I am M'), true);
  assert.equal(Object.hasOwn(live.layers, 'interpolationHold'), false, 'rev15 removed the hold record entirely');

  // Fixing the text needs no bookkeeping, because there is none.
  assert.equal((await putText(harness.route, 'I am a coding agent')).statusCode, 200);
  const fixed = json(await call(harness.route, { url: `${SNAPSHOT_PATH}?session=session-e3` }));
  assert.equal(fixed.rendered.includes('I am a coding agent'), true);
  assert.equal(Object.hasOwn(fixed.layers, 'interpolationHold'), false);

  // Closing the switch takes the expansion away, and the braces are literal
  // again — the OFF promise, with no residual state anywhere.
  assert.equal((await putText(harness.route, 'I am {{model}}')).statusCode, 200);
  assert.equal(reservedOf(await assembleFor(harness, 'session-e3')).text, 'I am M');
  await setSwitch(harness.route, { enabled: false });
  const closed = json(await call(harness.route, { url: `${SNAPSHOT_PATH}?session=session-e3` }));
  assert.equal(closed.rendered.includes('I am {{model}}'), true, 'the braces are literal again, as OFF promises');
  assert.equal(closed.layers.interpolate.effective, false);
  assert.equal(reservedOf(await assembleFor(harness, 'session-e3')).text, 'I am {{model}}');
});

test('g-058 PUT: the「叠加」mode lives in one layer and stacks in the assembly', async () => {
  // The shape the real machine has: the user layer holds「我的 Prompt」and the
  // workspace layer holds its own same-named entry. Choosing「叠加」on the
  // workspace layer has to put BOTH into the prompt — and must not rewrite the
  // user layer to do it.
  writeUserConfig([{ name: CUSTOM_SECTION_NAME, action: 'replace', text: 'USER 343' }]);
  const workspace = workspaceWith('ws-stack', 's-stack', {
    version: 1,
    overrides: [{ name: CUSTOM_SECTION_NAME, action: 'replace', text: 'WS 39' }],
  });
  const { route } = mount({ workspaces: [workspace] });
  const workspaceFile = join(workspace.path, '.dsh-prompt-setting', 'overrides.json');
  const userBefore = sha256(userPath());

  const put = await call(route, {
    method: 'PUT',
    url: OVERRIDES_PATH,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      layer: 'workspace',
      session: 's-stack',
      section: { name: CUSTOM_SECTION_NAME, action: 'append', text: 'WS 39' },
    }),
  });
  assert.equal(put.statusCode, 200);
  assert.deepEqual(json(put).saved, { name: CUSTOM_SECTION_NAME, action: 'append', text: 'WS 39', layer: 'workspace' });
  // The word is stored in the layer that was written...
  assert.deepEqual(JSON.parse(readFileSync(workspaceFile, 'utf8')).overrides, [
    { name: CUSTOM_SECTION_NAME, action: 'append', text: 'WS 39' },
  ]);
  // ...and the other layer was not touched, byte for byte.
  assert.equal(sha256(userPath()), userBefore, 'switching the mode never rewrites the other layer');
  assert.deepEqual(JSON.parse(readFileSync(userPath(), 'utf8')).overrides, [
    { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'USER 343' },
  ]);

  // The per-layer views report each file's own stored word; `merged` is what the
  // assembly applies, i.e. the two halves joined by exactly one blank line.
  const payload = json(await call(route, { url: `${OVERRIDES_PATH}?session=s-stack` }));
  assert.deepEqual(payload.workspace.overrides, [{ name: CUSTOM_SECTION_NAME, action: 'append', text: 'WS 39' }]);
  assert.deepEqual(payload.user.overrides, [{ name: CUSTOM_SECTION_NAME, action: 'replace', text: 'USER 343' }]);
  assert.deepEqual(payload.merged.overrides, [
    { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'USER 343\n\nWS 39', layer: 'workspace' },
  ]);

  // ...and the assembled snapshot really carries it, as ONE section.
  const snapshot = json(await call(route, { url: `${SNAPSHOT_PATH}?session=s-stack` }));
  const reserved = snapshot.effective.sections.filter((section) => section.name === CUSTOM_SECTION_NAME);
  assert.equal(reserved.length, 1, 'one reserved section, never two');
  assert.equal(reserved[0].text, 'USER 343\n\nWS 39');
  assert.equal(reserved[0].applied, true);
  assert.equal(snapshot.rendered.includes('USER 343\n\nWS 39'), true);

  // Switching the mode back to「覆盖」overwrites that one entry — still one
  // layer, still nothing else touched.
  const back = await call(route, {
    method: 'PUT',
    url: OVERRIDES_PATH,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      layer: 'workspace',
      session: 's-stack',
      section: { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'WS 39' },
    }),
  });
  assert.equal(back.statusCode, 200);
  assert.deepEqual(JSON.parse(readFileSync(workspaceFile, 'utf8')).overrides, [
    { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'WS 39' },
  ]);
  assert.equal(sha256(userPath()), userBefore, 'and switching back does not either');
  assert.deepEqual(JSON.parse(readFileSync(userPath(), 'utf8')).overrides, [
    { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'USER 343' },
  ], 'the user layer is still exactly what it was');
});

test('g-058: 「恢复默认」deletes that one entry in that one layer', async () => {
  writeUserConfig([{ name: CUSTOM_SECTION_NAME, action: 'replace', text: 'USER' }]);
  const workspace = workspaceWith('ws-reset', 's-reset', {
    version: 1,
    overrides: [{ name: CUSTOM_SECTION_NAME, action: 'append', text: 'WS' }],
  });
  const { route } = mount({ workspaces: [workspace] });
  const workspaceFile = join(workspace.path, '.dsh-prompt-setting', 'overrides.json');
  const userBefore = sha256(userPath());
  const workspaceBefore = sha256(workspaceFile);

  const del = await call(route, {
    method: 'DELETE',
    url: `${OVERRIDES_PATH}?layer=workspace&session=s-reset&name=${encodeURIComponent(CUSTOM_SECTION_NAME)}`,
  });
  assert.equal(del.statusCode, 200);
  assert.deepEqual(JSON.parse(readFileSync(workspaceFile, 'utf8')).overrides, []);
  assert.equal(sha256(userPath()), userBefore, 'the user layer is byte-identical');
  assert.notEqual(sha256(workspaceFile), workspaceBefore, 'and the layer it targeted did change');

  // The surviving layer alone is what the assembly applies now.
  const payload = json(await call(route, { url: `${OVERRIDES_PATH}?session=s-reset` }));
  assert.deepEqual(payload.merged.overrides, [
    { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'USER', layer: 'user' },
  ]);
});

test('g-058: export, import and a history rollback all carry the mode', async () => {
  const workspace = workspaceWith('ws-mode', 's-mode', {
    version: 1,
    overrides: [{ name: CUSTOM_SECTION_NAME, action: 'append', text: 'WS' }],
  });
  const { route } = mount({ workspaces: [workspace] });
  const workspaceFile = join(workspace.path, '.dsh-prompt-setting', 'overrides.json');
  const workspaceBefore = sha256(workspaceFile);

  // An export carries the stored word, not a resolved text: a backup restored on
  // another machine has to produce the same assembly.
  const exported = json(await call(route, { url: '/prompt-setting/export?layer=workspace&session=s-mode' }));
  assert.deepEqual(exported.layers.workspace.overrides, [
    { name: CUSTOM_SECTION_NAME, action: 'append', text: 'WS' },
  ]);

  // Importing a document that carries `append` stores `append` — in the one
  // layer it names, and nowhere else.
  const imported = await call(route, {
    method: 'POST',
    url: `${IMPORT_PATH}?layer=user`,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      schema: 'dsh-prompt-setting/export',
      version: 1,
      exportedAt: '2026-10-10T00:00:00.000Z',
      layers: { user: { layer: 'user', overrides: [{ name: CUSTOM_SECTION_NAME, action: 'append', text: 'MINE' }] } },
    }),
  });
  assert.equal(imported.statusCode, 200);
  assert.deepEqual(JSON.parse(readFileSync(userPath(), 'utf8')).overrides, [
    { name: CUSTOM_SECTION_NAME, action: 'append', text: 'MINE' },
  ]);
  assert.equal(sha256(workspaceFile), workspaceBefore, 'an import into `user` never rewrites `workspace`');

  // A `replace` write is the next version; rolling back to the `append` one
  // restores the mode as well as the text.
  const put = await call(route, {
    method: 'PUT',
    url: OVERRIDES_PATH,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ layer: 'user', section: { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'MINE' } }),
  });
  assert.equal(put.statusCode, 200);
  const rolled = await call(route, {
    method: 'POST',
    url: '/prompt-setting/rollback',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ layer: 'user', seq: 1 }),
  });
  assert.equal(rolled.statusCode, 200);
  assert.deepEqual(JSON.parse(readFileSync(userPath(), 'utf8')).overrides, [
    { name: CUSTOM_SECTION_NAME, action: 'append', text: 'MINE' },
  ], 'the rollback restores the mode, not just the text');
  assert.equal(sha256(workspaceFile), workspaceBefore, 'and never the other layer');
});

// ---------------------------------------------------------------------------
// g-062: the in-session assembly-status notice.
//
// The watch itself is asserted in `test/assembly-watch.test.mjs`; what is pinned
// here is the **host wiring**: the route (one path, two methods), the two
// verdicts end to end through a real assembly and real session events, the probe
// exclusion, the bounded cleanup and the observer-only promise.
// ---------------------------------------------------------------------------

/** PUT one reserved-section override through the real write route. */
async function savePrompt(route, { layer = 'user', session = 's1', text, action = 'replace' } = {}) {
  return call(route, {
    method: 'PUT',
    url: OVERRIDES_PATH,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ layer, session, section: { name: CUSTOM_SECTION_NAME, action, text } }),
  });
}

/** GET the assembly-status notice for one session. */
async function readStatus(route, session) {
  const suffix = session === undefined ? '' : `?session=${encodeURIComponent(session)}`;
  return json(await call(route, { url: `${ASSEMBLY_STATUS_PATH}${suffix}` }));
}

/** One committed `system/message` event, as the host would dispatch it. */
function systemMessageEvent({ text, turn, step, seq = 9, surfaceOp = 'append' }) {
  return {
    type: 'system/message',
    seq,
    time: 0,
    surfaceOp,
    data: {
      turn,
      step,
      message: {
        role: 'system',
        content: [{ type: 'text', text }],
        // 0.2.3's delivery evidence: a per-source admission record.
        source: {
          kind: 'system-prompt',
          sections: [{ name: CUSTOM_SECTION_NAME, state: 'active', order: 1000000, contentIndex: 0 }],
        },
      },
    },
  };
}

test('g-062: GET /assembly-status is a pure read — an unknown session is a fact, not an error', async () => {
  const { route } = mount();
  const res = await call(route, { url: `${ASSEMBLY_STATUS_PATH}?session=nobody` });
  assert.equal(res.statusCode, 200);
  const payload = json(res);
  assert.equal(payload.ok, true);
  assert.equal(payload.enabled, true, 'the switch defaults to on');
  assert.equal(payload.session, 'nobody');
  assert.equal(payload.record, null, 'nothing observed for that session');
  assert.equal(payload.counts.sessions, 0);
  // The two stated limits travel as data, so the page renders its own language.
  assert.deepEqual(payload.basis, {
    assembly: 'plugin-return',
    delivery: 'committed-sections',
    httpObservable: false,
    outerRewritePossible: true,
    postWaterfallResort: true,
    postWaterfallCollapse: true,
  });
  // No `session` at all is the same shape with `session: null`.
  const global = await readStatus(route);
  assert.equal(global.session, null);
  assert.equal(global.record, null);
});

test('g-062: the notice switch persists into the shared preference document, and validates its body', async () => {
  const { route } = mount();
  const put = await call(route, {
    method: 'PUT',
    url: ASSEMBLY_STATUS_PATH,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ enabled: false }),
  });
  assert.equal(put.statusCode, 200);
  assert.deepEqual(json(put), {
    ok: true,
    enabled: false,
    saved: { enabled: false },
    effectiveFrom: 'next-run',
    error: null,
  });
  // Read back: the answer comes from the file, not from a memory mirror.
  assert.equal((await readStatus(route)).enabled, false);
  const stored = JSON.parse(readFileSync(join(home, 'prompt-setting', 'preferences.json'), 'utf8'));
  assert.equal(stored.assemblyNotice, false);
  assert.equal(stored.updateCheck, true, 'the sibling switch is preserved by the merge');

  // A non-boolean is the existing shape refusal (400), and the wrong method is a
  // 405 with the full allow list.
  const bad = await call(route, {
    method: 'PUT',
    url: ASSEMBLY_STATUS_PATH,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ enabled: 'yes' }),
  });
  assert.equal(bad.statusCode, 400);
  assert.equal(json(bad).code, 'invalid-enabled');
  const wrong = await call(route, { method: 'POST', url: ASSEMBLY_STATUS_PATH });
  assert.equal(wrong.statusCode, 405);
  assert.equal(wrong.headers.allow, 'GET, PUT');
});

test('g-062: a new conversation reports its first assembly once, with the assembly-layer verdict', async () => {
  const harness = mount({ agents: [{ id: 's1' }] });
  const { ctx, route } = harness;
  assert.equal((await savePrompt(route, { text: 'MINE' })).statusCode, 200);

  const assembly = await ctx.systemPrompt.assemble({ agent: { id: 's1' }, scope: { marker: 'g062' } });
  assert.equal(assembly.sections.find((section) => section.name === CUSTOM_SECTION_NAME).text, 'MINE');
  harness.emit('agent/pre-step', { agent: { id: 's1' }, turn: 1, step: 1, messages: [] });
  harness.emit('session/event', { id: 's1' }, { type: 'request/header', seq: 1, time: 0, data: { reason: 'initial', header: {} } });

  const payload = await readStatus(route, 's1');
  const notice = payload.record.notice;
  assert.equal(notice.kind, 'first-assembly');
  assert.equal(notice.configured, true, 'the user set a prompt in this plugin');
  assert.equal(notice.assembly.state, 'assembled');
  assert.equal(notice.assembly.assembled, true);
  assert.equal(notice.turn, 1);
  assert.equal(notice.step, 1);
  assert.equal(notice.delivery.state, 'waiting', 'the projection has not run yet');
  // The user's text never travels: lengths and digests only.
  assert.equal(JSON.stringify(payload).includes('MINE'), false);

  // A second assembly of the same conversation reports nothing new.
  await ctx.systemPrompt.assemble({ agent: { id: 's1' }, scope: { marker: 'g062' } });
  assert.equal((await readStatus(route, 's1')).record.notice.kind, 'first-assembly');
  assert.equal((await readStatus(route, 's1')).counts.sessions, 1);
});

test('g-062: a configured prompt that never reached the section is reported as "not assembled"', async () => {
  // The reserved section is not in the assembly's section list (its registration
  // is gone), so `applyOverrides` skips the stored prompt with
  // `section-not-present`: the section this plugin returns is empty while the
  // user really does have a prompt stored. That is scenario A's other half.
  const harness = mount({ agents: [{ id: 's1' }] });
  const { ctx, route } = harness;
  assert.equal((await savePrompt(route, { text: 'MINE' })).statusCode, 200);
  const at = harness.registered.findIndex((section) => section.name === CUSTOM_SECTION_NAME);
  assert.notEqual(at, -1, 'the plugin registered its section');
  harness.registered.splice(at, 1);

  const assembly = await ctx.systemPrompt.assemble({ agent: { id: 's1' }, scope: { marker: 'g062' } });
  assert.equal(assembly.sections.some((section) => section.name === CUSTOM_SECTION_NAME), false);
  harness.emit('agent/pre-step', { agent: { id: 's1' }, turn: 1, step: 1, messages: [] });
  harness.emit('session/event', { id: 's1' }, { type: 'request/header', seq: 1, time: 0, data: { reason: 'initial', header: {} } });

  const notice = (await readStatus(route, 's1')).record.notice;
  assert.equal(notice.kind, 'first-assembly');
  assert.equal(notice.configured, true, 'the prompt is still stored in this plugin');
  assert.equal(notice.assembly.state, 'empty');
  assert.equal(notice.assembly.assembled, false);
});

test('g-062: a saved prompt reports both layers on the next run, and only for its own step', async () => {
  const harness = mount({ agents: [{ id: 's1' }] });
  const { ctx, route } = harness;
  // The conversation is already established: its first assembly under this mount
  // is answered by a `resume` header — the everyday Host-restart path, and the
  // one review R1 found swallowed the save.
  await ctx.systemPrompt.assemble({ agent: { id: 's1' }, scope: { marker: 'g062' } });
  harness.emit('agent/pre-step', { agent: { id: 's1' }, turn: 1, step: 1, messages: [] });
  harness.emit('session/event', { id: 's1' }, { type: 'request/header', seq: 1, time: 0, data: { reason: 'resume', header: {} } });
  assert.equal(
    (await readStatus(route, 's1')).record.notice,
    null,
    'an existing conversation gets no first-assembly notice',
  );
  assert.equal((await savePrompt(route, { text: 'NEW' })).statusCode, 200);

  // Next run: turn 2, step 1.
  await ctx.systemPrompt.assemble({ agent: { id: 's1' }, scope: { marker: 'g062' } });
  harness.emit('agent/pre-step', { agent: { id: 's1' }, turn: 2, step: 1, messages: [] });
  const notice = (await readStatus(route, 's1')).record.notice;
  assert.equal(notice.kind, 'prompt-change');
  assert.equal(notice.assembly.state, 'read', 'assembly layer: the change was read');
  assert.equal(notice.assembly.expectedDigest.length > 0, true);
  assert.equal(notice.expected.layer, 'user');
  assert.equal(notice.turn, 2, 'and the notice carries the step it belongs to');
  assert.equal(notice.step, 1);
  assert.equal(notice.delivery.state, 'waiting', 'delivery layer waits for the projection');

  // A system/message from ANOTHER step must not settle this notice.
  harness.emit('session/event', { id: 's1' }, systemMessageEvent({ text: 'SYSTEM NEW', turn: 1, step: 7 }));
  assert.equal((await readStatus(route, 's1')).record.notice.delivery.state, 'waiting');

  // The step's own projection does.
  harness.emit('session/event', { id: 's1' }, systemMessageEvent({ text: 'SYSTEM NEW', turn: 2, step: 1, seq: 12 }));
  const settled = (await readStatus(route, 's1')).record.notice;
  assert.equal(settled.delivery.state, 'delivered');
  assert.equal(settled.delivery.seq, 12);
  assert.equal(settled.delivery.surfaceOp, 'append');
  assert.equal(settled.delivery.textMatched, true);

  // The step's end is the exact deadline: a new change whose own step commits no
  // projection settles as unconfirmed rather than staying "waiting" forever.
  assert.equal((await savePrompt(route, { text: 'NEWER' })).statusCode, 200);
  await ctx.systemPrompt.assemble({ agent: { id: 's1' }, scope: { marker: 'g062' } });
  harness.emit('agent/pre-step', { agent: { id: 's1' }, turn: 3, step: 1, messages: [] });
  assert.equal((await readStatus(route, 's1')).record.notice.delivery.state, 'waiting');
  harness.emit('session/event', { id: 's1' }, { type: 'step/end', seq: 13, time: 0, data: { turn: 3, step: 1 } });
  assert.equal((await readStatus(route, 's1')).record.notice.delivery.state, 'unconfirmed');
});

test('g-062: the plugin\'s own probe assembly never enters a session notice', async () => {
  const harness = mount({ agents: [{ id: 's1' }], workspaces: [workspaceWith('w1', 's1')] });
  const { route } = harness;
  assert.equal((await savePrompt(route, { text: 'MINE' })).statusCode, 200);

  // Before any user assembly the snapshot route probes this session's own scope
  // — with the **real Agent** in the context, which is exactly why
  // `context.agent === undefined` cannot be the exclusion test. A recorded probe
  // would create the session's record right here.
  const snapshot = json(await call(route, { url: `${SNAPSHOT_PATH}?session=s1` }));
  assert.equal(snapshot.ok, true);
  assert.equal(snapshot.mounted, true, 'the probe really did assemble this session');

  const probed = await readStatus(route, 's1');
  assert.equal(probed.counts.sessions, 0, 'a probe creates no session record');
  assert.equal(probed.record, null, 'and therefore no notice');
  assert.equal(probed.counts.rejectedProbes >= 1, true, 'the exclusion is visible in the counters');

  // The user's own assembly does create the record — the exclusion is specific
  // to the probe, not to the session.
  await harness.ctx.systemPrompt.assemble({ agent: { id: 's1' }, scope: { marker: 'g062' } });
  const real = await readStatus(route, 's1');
  assert.equal(real.counts.sessions, 1);
  assert.equal(real.record.lastAssembly.configured, true);
});

test('g-062: a disposed session drops its record, and the switch silences new notices', async () => {
  const harness = mount({ agents: [{ id: 's1' }, { id: 's2' }] });
  const { ctx, route } = harness;
  assert.equal((await savePrompt(route, { text: 'MINE' })).statusCode, 200);
  await ctx.systemPrompt.assemble({ agent: { id: 's1' }, scope: { marker: 'g062' } });
  harness.emit('session/event', { id: 's1' }, { type: 'request/header', seq: 1, time: 0, data: { reason: 'initial', header: {} } });
  assert.notEqual((await readStatus(route, 's1')).record, null);

  harness.emit('session/disposed', { id: 's1' });
  assert.equal((await readStatus(route, 's1')).record, null, 'the bounded record does not outlive the session');
  assert.equal((await readStatus(route, 's1')).counts.sessions, 0);

  // Switch off: the observation still happens (the assembly is on record), but
  // no notice is produced.
  await call(route, {
    method: 'PUT',
    url: ASSEMBLY_STATUS_PATH,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ enabled: false }),
  });
  await ctx.systemPrompt.assemble({ agent: { id: 's2' }, scope: { marker: 'g062' } });
  harness.emit('agent/pre-step', { agent: { id: 's2' }, turn: 1, step: 1, messages: [] });
  harness.emit('session/event', { id: 's2' }, { type: 'request/header', seq: 1, time: 0, data: { reason: 'initial', header: {} } });
  const silenced = await readStatus(route, 's2');
  assert.equal(silenced.enabled, false);
  assert.equal(silenced.record.notice, null);
  assert.equal(silenced.record.lastAssembly.length > 0, true, 'the observation itself continues');
});

test('g-062: observer only — the sections an assembly returns do not depend on the watch', async () => {
  const harness = mount({ agents: [{ id: 's1' }] });
  const { ctx, route } = harness;
  assert.equal((await savePrompt(route, { text: 'MINE' })).statusCode, 200);
  const before = await ctx.systemPrompt.assemble({ agent: { id: 's1' }, scope: { marker: 'g062' } });
  const snapshotBefore = JSON.parse(JSON.stringify(before.sections));
  // A full key node: assembly, step label, first header, delivery.
  harness.emit('agent/pre-step', { agent: { id: 's1' }, turn: 1, step: 1, messages: [] });
  harness.emit('session/event', { id: 's1' }, { type: 'request/header', seq: 1, time: 0, data: { reason: 'initial', header: {} } });
  harness.emit('session/event', { id: 's1' }, systemMessageEvent({ text: 'SYSTEM MINE', turn: 1, step: 1 }));
  assert.equal((await readStatus(route, 's1')).record.notice.delivery.state, 'delivered');

  const after = await ctx.systemPrompt.assemble({ agent: { id: 's1' }, scope: { marker: 'g062' } });
  assert.deepEqual(after.sections, snapshotBefore, 'the watch changed nothing the model receives');
  // And the same holds with the notice switched off.
  await call(route, {
    method: 'PUT',
    url: ASSEMBLY_STATUS_PATH,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ enabled: false }),
  });
  const off = await ctx.systemPrompt.assemble({ agent: { id: 's1' }, scope: { marker: 'g062' } });
  assert.deepEqual(off.sections, snapshotBefore);
});

test('g-062: the step-alignment listener is a waterfall pass-through — it never vetoes a step', async () => {
  // `agent/pre-step` is a **waterfall**: `AgentLoop.preStep()` consumes the
  // decision its own listener builds. An observer that returned `undefined`
  // without calling `next()` would break every step in a real profile, which is
  // exactly what this case pins.
  const harness = mount({ agents: [{ id: 's1' }] });
  const { ctx, route } = harness;
  assert.equal((await savePrompt(route, { text: 'MINE' })).statusCode, 200);
  await ctx.systemPrompt.assemble({ agent: { id: 's1' }, scope: { marker: 'g062' } });
  const listener = harness.listeners.find((entry) => entry.name === 'agent/pre-step');
  assert.notEqual(listener, undefined, 'the alignment listener is mounted');
  let called = 0;
  const decision = { kind: 'enter', messages: [] };
  const returned = listener.callback({ agent: { id: 's1' }, turn: 4, step: 2, messages: [] }, () => {
    called += 1;
    return decision;
  });
  assert.equal(called, 1, 'next() is called');
  assert.equal(returned, decision, 'and the downstream decision is returned unchanged');

  // The same call labelled the node this step belongs to.
  harness.emit('session/event', { id: 's1' }, { type: 'request/header', seq: 1, time: 0, data: { reason: 'initial', header: {} } });
  const notice = (await readStatus(route, 's1')).record.notice;
  assert.equal(notice.turn, 4);
  assert.equal(notice.step, 2);

  // A double that hands no `next` (an emit-shaped caller) must not throw: the
  // listener then has nothing to pass on.
  assert.equal(listener.callback({ agent: { id: 's1' }, turn: 5, step: 1 }), undefined);
});

/** Bring one session past its new-conversation question with a `resume` header. */
async function establishConversation(harness, sessionId) {
  // The record is created by the first assembly, so that has to come first — a
  // header for a session this mount has never assembled for is not observed.
  await harness.ctx.systemPrompt.assemble({ agent: { id: sessionId }, scope: { marker: 'g062' } });
  harness.emit('agent/pre-step', { agent: { id: sessionId }, turn: 1, step: 1, messages: [] });
  harness.emit('session/event', { id: sessionId }, { type: 'request/header', seq: 1, time: 0, data: { reason: 'resume', header: {} } });
}

test('g-062: a save landing before the first assembly of an existing conversation reports delivered (review R1/W2)', async () => {
  const harness = mount({ agents: [{ id: 's1' }] });
  const { ctx, route } = harness;
  // The Host restarted; the user saves a prompt first, then sends a message.
  assert.equal((await savePrompt(route, { text: 'NEW' })).statusCode, 200);
  await ctx.systemPrompt.assemble({ agent: { id: 's1' }, scope: { marker: 'g062' } });
  harness.emit('agent/pre-step', { agent: { id: 's1' }, turn: 1, step: 1, messages: [] });
  // The Host's real order: the step's projection commits BEFORE the header.
  harness.emit('session/event', { id: 's1' }, systemMessageEvent({ text: 'SYSTEM NEW', turn: 1, step: 1, seq: 31 }));
  // The conversation already exists, so its header answers `resume`.
  harness.emit('session/event', { id: 's1' }, { type: 'request/header', seq: 1, time: 0, data: { reason: 'resume', header: {} } });
  const record = (await readStatus(route, 's1')).record;
  assert.equal(record.notice.kind, 'prompt-change', 'the save is not swallowed by the open scenario-A question');
  assert.equal(record.notice.assembly.state, 'read');
  assert.equal(record.notice.turn, 1);
  assert.equal(record.notice.delivery.state, 'delivered', 'and the step\'s own projection is not lost (review W1)');
  assert.equal(record.notice.delivery.seq, 31);
  assert.equal(record.notices.length, 1, 'and no phantom first-assembly notice exists');
  // The step ending afterwards must not undo a delivered verdict.
  harness.emit('session/event', { id: 's1' }, { type: 'step/end', seq: 32, time: 0, data: { turn: 1, step: 1 } });
  assert.equal((await readStatus(route, 's1')).record.notice.delivery.state, 'delivered');
});

test('g-062: a first assembly whose projection committed before the header is delivered (review R3)', async () => {
  const harness = mount({ agents: [{ id: 's1' }] });
  const { ctx, route } = harness;
  assert.equal((await savePrompt(route, { text: 'MINE' })).statusCode, 200);
  await ctx.systemPrompt.assemble({ agent: { id: 's1' }, scope: { marker: 'g062' } });
  harness.emit('agent/pre-step', { agent: { id: 's1' }, turn: 1, step: 1, messages: [] });
  // The projection commits BEFORE the header that creates the notice.
  harness.emit('session/event', { id: 's1' }, systemMessageEvent({ text: 'SYSTEM MINE', turn: 1, step: 1, seq: 21 }));
  harness.emit('session/event', { id: 's1' }, { type: 'request/header', seq: 1, time: 0, data: { reason: 'initial', header: {} } });
  const notice = (await readStatus(route, 's1')).record.notice;
  assert.equal(notice.kind, 'first-assembly');
  assert.equal(notice.delivery.state, 'delivered', 'a guaranteed first projection must not read as unconfirmed');
  assert.equal(notice.delivery.seq, 21);
  assert.equal(notice.delivery.surfaceOp, 'append');
});

test('g-062: import, rollback and DELETE each report the prompt change they make (review R4)', async () => {
  // --- import -----------------------------------------------------------------
  const imported = mount({ agents: [{ id: 's1' }] });
  await establishConversation(imported, 's1');
  const document = JSON.stringify({
    schema: 'dsh-prompt-setting/export',
    version: 1,
    exportedAt: '2024-01-01T00:00:00.000Z',
    layers: { user: { layer: 'user', overrides: [{ name: CUSTOM_SECTION_NAME, action: 'replace', text: 'IMPORTED' }] } },
  });
  const applied = await call(imported.route, {
    method: 'POST',
    url: IMPORT_PATH,
    headers: { 'content-type': 'application/json' },
    body: document,
  });
  assert.equal(applied.statusCode, 200);
  await imported.ctx.systemPrompt.assemble({ agent: { id: 's1' }, scope: { marker: 'g062' } });
  const afterImport = (await readStatus(imported.route, 's1')).record.notice;
  assert.equal(afterImport.kind, 'prompt-change', 'an import is a prompt change');
  assert.equal(afterImport.assembly.state, 'read');

  // --- rollback ---------------------------------------------------------------
  const rolled = mount({ agents: [{ id: 's1' }] });
  await establishConversation(rolled, 's1');
  assert.equal((await savePrompt(rolled.route, { text: 'FIRST' })).statusCode, 200);
  await rolled.ctx.systemPrompt.assemble({ agent: { id: 's1' }, scope: { marker: 'g062' } });
  assert.equal((await readStatus(rolled.route, 's1')).record.notice.kind, 'prompt-change');
  assert.equal((await savePrompt(rolled.route, { text: 'SECOND' })).statusCode, 200);
  const back = await call(rolled.route, {
    method: 'POST',
    url: '/prompt-setting/rollback',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ layer: 'user', seq: 1 }),
  });
  assert.equal(back.statusCode, 200);
  await rolled.ctx.systemPrompt.assemble({ agent: { id: 's1' }, scope: { marker: 'g062' } });
  const afterRollback = (await readStatus(rolled.route, 's1')).record.notice;
  assert.equal(afterRollback.kind, 'prompt-change', 'a rollback is a prompt change');
  assert.equal(afterRollback.assembly.state, 'read');

  // --- DELETE -----------------------------------------------------------------
  const deleted = mount({ agents: [{ id: 's1' }] });
  await establishConversation(deleted, 's1');
  assert.equal((await savePrompt(deleted.route, { text: 'MINE' })).statusCode, 200);
  await deleted.ctx.systemPrompt.assemble({ agent: { id: 's1' }, scope: { marker: 'g062' } });
  assert.equal((await readStatus(deleted.route, 's1')).record.notice.kind, 'prompt-change');
  const dropped = await call(deleted.route, {
    method: 'DELETE',
    url: `${OVERRIDES_PATH}?layer=user&name=${encodeURIComponent(CUSTOM_SECTION_NAME)}`,
  });
  assert.equal(dropped.statusCode, 200);
  await deleted.ctx.systemPrompt.assemble({ agent: { id: 's1' }, scope: { marker: 'g062' } });
  const afterDelete = (await readStatus(deleted.route, 's1')).record.notice;
  assert.equal(afterDelete.kind, 'prompt-change', 'clearing the reserved entry is a prompt change');
  assert.equal(afterDelete.configured, false, 'and the plugin no longer has a prompt configured');
});

test('g-062: a user-layer save addresses every session, while a workspace save stays scoped (review W3)', async () => {
  // The page carries `?session=` whenever the scope picker has a session, even
  // for a save that writes the global user layer (review W3) — so the recorded
  // scope must follow the **layer**, never the query string.
  const global = mount({ agents: [{ id: 'a' }, { id: 'b' }] });
  for (const id of ['a', 'b']) await establishConversation(global, id);
  const saved = await call(global.route, {
    method: 'PUT',
    url: `${OVERRIDES_PATH}?session=a`,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      layer: 'user',
      session: 'a',
      section: { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'GLOBAL' },
    }),
  });
  assert.equal(saved.statusCode, 200);
  await global.ctx.systemPrompt.assemble({ agent: { id: 'a' }, scope: { marker: 'g062' } });
  assert.equal((await readStatus(global.route, 'a')).record.notice.kind, 'prompt-change');
  // Session B never sent a request, yet its next run reports the same change.
  await global.ctx.systemPrompt.assemble({ agent: { id: 'b' }, scope: { marker: 'g062' } });
  assert.equal(
    (await readStatus(global.route, 'b')).record.notice.kind,
    'prompt-change',
    'a user-layer save is global, whatever ?session= the page sent',
  );

  // The workspace layer stays scoped to the workspace root it was written under
  // (g-091: the root, not the session the page happened to name).
  const scoped = mount({
    agents: [{ id: 'a' }, { id: 'b' }],
    workspaces: [workspaceWith('w1', 'a'), workspaceWith('w2', 'b')],
  });
  for (const id of ['a', 'b']) await establishConversation(scoped, id);
  const written = await call(scoped.route, {
    method: 'PUT',
    url: OVERRIDES_PATH,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      layer: 'workspace',
      session: 'a',
      section: { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'ONLY-A' },
    }),
  });
  assert.equal(written.statusCode, 200);
  await scoped.ctx.systemPrompt.assemble({ agent: { id: 'a' }, scope: { marker: 'g062' } });
  assert.equal((await readStatus(scoped.route, 'a')).record.notice.kind, 'prompt-change');
  await scoped.ctx.systemPrompt.assemble({ agent: { id: 'b' }, scope: { marker: 'g062' } });
  assert.equal(
    (await readStatus(scoped.route, 'b')).record.notice,
    null,
    'a workspace-layer save does not leak into another workspace root',
  );
});

test('g-091: deleting a preset tells every session of the workspace it restored', async () => {
  // The live-machine case, end to end: one workspace root hosts two
  // conversations, the deletion is made while `a` is selected in the page, and
  // the user keeps talking in `b` — which must still get the notice, because it
  // reads the very same restored workspace layer. A third session in another
  // root must hear nothing.
  const harness = mount({
    agents: [{ id: 'a' }, { id: 'b' }, { id: 'c' }],
    workspaces: [workspaceWithSessions('shared', ['a', 'b']), workspaceWithSessions('other', ['c'])],
  });
  const { ctx, route } = harness;
  for (const id of ['a', 'b', 'c']) await establishConversation(harness, id);

  const presetId = await createPreset(route, { name: '短答', text: 'BE BRIEF' });
  await presetsAction(route, PRESETS_APPLY_PATH, presetId, 'a');
  const removed = await call(route, {
    method: 'DELETE',
    url: `${PRESETS_PATH}?id=${encodeURIComponent(presetId)}&session=a`,
  });
  assert.equal(removed.statusCode, 200);
  assert.equal(json(removed).removed, true);

  // `b` never sent a request in this flow, yet its next assembly reports the
  // restore — the gap this round closes.
  await ctx.systemPrompt.assemble({ agent: { id: 'b' }, scope: { marker: 'g091' } });
  const sibling = (await readStatus(route, 'b')).record.notice;
  assert.equal(sibling.kind, 'prompt-change');
  assert.equal(sibling.expected.layer, 'workspace');
  // A second assembly consumes nothing more (one notice per write per session).
  await ctx.systemPrompt.assemble({ agent: { id: 'b' }, scope: { marker: 'g091' } });
  assert.equal(
    (await readStatus(route, 'b')).record.notices.filter((notice) => notice.kind === 'prompt-change').length,
    1,
  );

  // The other root is untouched by a write it never read.
  await ctx.systemPrompt.assemble({ agent: { id: 'c' }, scope: { marker: 'g091' } });
  assert.equal((await readStatus(route, 'c')).record.notice, null);
});

// ---------------------------------------------------------------------------
// g-062 (Revision 46): the incremental feed behind the shell-overlay toaster.
//
// The toaster lives outside the settings page and therefore has no `?session=`
// to ask about: it reads `?since=<cursor>` and gets the notices born after it.
// What is pinned here is the host wiring — a fresh client is told where "now" is
// without being told what happened before, a consumed cursor is what stops a
// repeat, and the plugin's own probe assembly is not a user event.
// ---------------------------------------------------------------------------

/** GET the incremental assembly-notice feed, optionally from one cursor. */
async function readFeed(route, since) {
  const suffix = since === undefined ? '' : `?since=${encodeURIComponent(String(since))}`;
  return json(await call(route, { url: `${ASSEMBLY_STATUS_PATH}${suffix}` }));
}

test('g-062 (R46): the feed needs no session, hands out one cursor, and never repeats a notice', async () => {
  const harness = mount({ agents: [{ id: 's1' }] });
  const { ctx, route } = harness;
  // A fresh client is told where "now" is, and nothing else: replaying the
  // retained history into a page that has just opened is exactly the double
  // report the goal forbids.
  const opening = await readFeed(route);
  assert.equal(opening.session, null, 'the feed is not a session view');
  assert.equal(typeof opening.notifications.bootId, 'string');
  assert.equal(Number.isSafeInteger(opening.notifications.cursor), true);
  assert.deepEqual(opening.notifications.notices, []);
  assert.equal(opening.notifications.stale, false);
  const start = opening.notifications.cursor;

  assert.equal((await savePrompt(route, { text: 'MINE' })).statusCode, 200);
  await ctx.systemPrompt.assemble({ agent: { id: 's1' }, scope: { marker: 'g062' } });
  harness.emit('agent/pre-step', { agent: { id: 's1' }, turn: 1, step: 1, messages: [] });
  harness.emit('session/event', { id: 's1' }, { type: 'request/header', seq: 1, time: 0, data: { reason: 'initial', header: {} } });
  harness.emit('session/event', { id: 's1' }, systemMessageEvent({ text: 'SYSTEM MINE', turn: 1, step: 1 }));

  const first = await readFeed(route, start);
  assert.equal(first.notifications.notices.length, 1);
  const entry = first.notifications.notices[0];
  assert.equal(entry.session, 's1', 'each notice names the conversation it belongs to');
  assert.equal(entry.notice.kind, 'first-assembly');
  assert.equal(entry.notice.assembly.assembled, true);
  assert.equal(entry.notice.delivery.state, 'delivered', 'both layers travel on the feed');
  assert.equal(entry.notice.seq > start, true, 'the cursor is the notice seq, not an index');
  assert.equal(JSON.stringify(first).includes('MINE'), false, 'never the prompt text');

  // The cursor the client kept is what makes the answer empty the second time:
  // the route itself is a pure read and repeats whatever the cursor asks for.
  const consumed = first.notifications.cursor;
  assert.deepEqual((await readFeed(route, consumed)).notifications.notices, []);

  // The plugin's own probe assembly is not a user key node, so it adds nothing
  // to the feed either — the `pendingProbe` exclusion reaches this channel too.
  assert.equal((await call(route, { url: '/prompt-setting/snapshot' })).statusCode, 200);
  assert.deepEqual((await readFeed(route, consumed)).notifications.notices, []);

  // A session-shaped read answers the same feed alongside the record, and a
  // malformed cursor reads as "start from now" rather than as an error.
  const shaped = json(await call(route, { url: `${ASSEMBLY_STATUS_PATH}?session=s1&since=not-a-number` }));
  assert.equal(shaped.record.session, 's1');
  assert.deepEqual(shaped.notifications.notices, []);
  assert.equal(shaped.notifications.cursor, consumed);
});

test('g-062 (R46): the feed carries the next run\'s change notice, and the switch off supplies none', async () => {
  const harness = mount({ agents: [{ id: 's1' }] });
  const { ctx, route } = harness;
  await establishConversation(harness, 's1');
  const start = (await readFeed(route)).notifications.cursor;

  assert.equal((await savePrompt(route, { text: 'NEW' })).statusCode, 200);
  await ctx.systemPrompt.assemble({ agent: { id: 's1' }, scope: { marker: 'g062' } });
  const changed = await readFeed(route, start);
  assert.equal(changed.notifications.notices.length, 1);
  assert.equal(changed.notifications.notices[0].notice.kind, 'prompt-change');
  assert.equal(changed.notifications.notices[0].notice.assembly.state, 'read');

  // With the switch off the observation itself continues, but no notice is born
  // — so the feed has nothing to hand out, which is what "关闭后不产生新提示"
  // means on this channel.
  const cursor = changed.notifications.cursor;
  const refused = await call(route, {
    method: 'PUT',
    url: ASSEMBLY_STATUS_PATH,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ enabled: false }),
  });
  assert.equal(refused.statusCode, 200);
  assert.equal((await savePrompt(route, { text: 'NEWER' })).statusCode, 200);
  await ctx.systemPrompt.assemble({ agent: { id: 's1' }, scope: { marker: 'g062' } });
  assert.deepEqual((await readFeed(route, cursor)).notifications.notices, []);
  assert.equal(
    (await readStatus(route, 's1')).record.lastAssembly.length > 0,
    true,
    'the observation itself continues while the switch is off',
  );
});

// ---------------------------------------------------------------------------
// g-062 (Revision 48): the preset panel's two workspace actions.
//
// The live machine reported them silent —「应用到工作区」and「取消应用」produced
// no toast while「我的 Prompt」saving did — because both handlers registered the
// change only when the **after** entry existed. The unapply of a workspace whose
// layer never held a reserved entry restores *nothing*, i.e. it really clears the
// prompt, and that clearing was skipped by the `after !== null` guard. These cases
// walk the live sequence (layer starts with no reserved entry) through the real
// routes and the real feed, so a guard that drops a write shows up here.
// ---------------------------------------------------------------------------

/** PUT one preset into the library and answer its Host id. */
async function createPreset(route, { name, action = 'replace', text }) {
  const created = json(await call(route, {
    method: 'PUT',
    url: PRESETS_PATH,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name, action, text }),
  }));
  assert.equal(created.ok, true, 'the preset library accepted the preset');
  return created.preset.id;
}

/** POST one of the two workspace actions for one session. */
async function presetsAction(route, path, presetId, session) {
  const res = await call(route, {
    method: 'POST',
    url: path,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ presetId, session }),
  });
  assert.equal(res.statusCode, 200, `${path} answered 200`);
  return json(res);
}

test('g-062 (R48): a first「应用到工作区」whose layer held no reserved entry reports the change', async () => {
  const workspace = workspaceWith('w1', 's1');
  const harness = mount({ agents: [{ id: 's1' }], workspaces: [workspace] });
  const { ctx, route } = harness;
  await establishConversation(harness, 's1');
  // The live machine's state: the workspace layer exists (or is empty) and holds
  // **no** reserved entry, so this application is the first thing that puts one
  // there.
  assert.equal(existsSync(join(workspace.path, '.dsh-prompt-setting', 'overrides.json')), false);

  const presetId = await createPreset(route, { name: '短答', text: 'BE BRIEF' });
  let cursor = (await readFeed(route)).notifications.cursor;

  // --- apply (first time) ------------------------------------------------------
  const applied = await presetsAction(route, PRESETS_APPLY_PATH, presetId, 's1');
  assert.equal(applied.alreadyApplied, false, 'this application really did write');
  assert.equal(applied.after.text, 'BE BRIEF');
  await ctx.systemPrompt.assemble({ agent: { id: 's1' }, scope: { marker: 'g062' } });
  const afterApply = await readFeed(route, cursor);
  assert.equal(afterApply.notifications.notices.length, 1, 'the next assembly of this session reports the change');
  assert.equal(afterApply.notifications.notices[0].notice.kind, 'prompt-change');
  assert.equal(afterApply.notifications.notices[0].notice.assembly.state, 'read', 'assembly layer: the agent read it');
  assert.equal(afterApply.notifications.notices[0].notice.expected.layer, 'workspace');
  cursor = afterApply.notifications.cursor;

  // --- apply again (no-op) -----------------------------------------------------
  // `alreadyApplied === true` means no byte moved, so there is nothing to report;
  // a notice here would be the mirror-image defect of the one above.
  const again = await presetsAction(route, PRESETS_APPLY_PATH, presetId, 's1');
  assert.equal(again.alreadyApplied, true);
  await ctx.systemPrompt.assemble({ agent: { id: 's1' }, scope: { marker: 'g062' } });
  assert.deepEqual(
    (await readFeed(route, cursor)).notifications.notices,
    [],
    'a re-application writes nothing and therefore reports nothing',
  );

  // --- unapply (restores a non-empty base) -------------------------------------
  // The base was「there was a reserved entry」— the hand-written one — so this
  // unapply restores that text rather than clearing the section.
  const withBase = mount({
    agents: [{ id: 's2' }],
    workspaces: [workspaceWith('w2', 's2', {
      version: 1,
      overrides: [{ name: CUSTOM_SECTION_NAME, action: 'replace', text: 'MINE' }],
    })],
  });
  await establishConversation(withBase, 's2');
  const secondId = await createPreset(withBase.route, { name: '短答', action: 'append', text: 'MORE' });
  let secondCursor = (await readFeed(withBase.route)).notifications.cursor;
  await presetsAction(withBase.route, PRESETS_APPLY_PATH, secondId, 's2');
  await withBase.ctx.systemPrompt.assemble({ agent: { id: 's2' }, scope: { marker: 'g062' } });
  secondCursor = (await readFeed(withBase.route, secondCursor)).notifications.cursor;
  const dropped = await presetsAction(withBase.route, PRESETS_UNAPPLY_PATH, secondId, 's2');
  assert.equal(dropped.after.text, 'MINE', 'the base text comes back');
  await withBase.ctx.systemPrompt.assemble({ agent: { id: 's2' }, scope: { marker: 'g062' } });
  const afterUnapply = await readFeed(withBase.route, secondCursor);
  assert.equal(afterUnapply.notifications.notices.length, 1, 'the unapply is a prompt change too');
  assert.equal(afterUnapply.notifications.notices[0].notice.kind, 'prompt-change');
  assert.equal(afterUnapply.notifications.notices[0].notice.assembly.state, 'read');
});

test('g-062 (R48):「取消应用」of the only application clears the section — and that clearing is reported', async () => {
  const workspace = workspaceWith('w1', 's1');
  const harness = mount({ agents: [{ id: 's1' }], workspaces: [workspace] });
  const { ctx, route } = harness;
  await establishConversation(harness, 's1');

  const presetId = await createPreset(route, { name: '短答', text: 'BE BRIEF' });
  let cursor = (await readFeed(route)).notifications.cursor;
  const applied = await presetsAction(route, PRESETS_APPLY_PATH, presetId, 's1');
  assert.equal(applied.base, null, 'there was no reserved entry before this application');
  await ctx.systemPrompt.assemble({ agent: { id: 's1' }, scope: { marker: 'g062' } });
  cursor = (await readFeed(route, cursor)).notifications.cursor;

  // Cancelling the only link restores "there was none": the reserved entry is
  // removed, which is a real change to what the model is sent, not a no-op.
  const cancelled = await presetsAction(route, PRESETS_UNAPPLY_PATH, presetId, 's1');
  assert.equal(cancelled.restored, false, 'the base was「there was none」');
  assert.equal(cancelled.after, null, 'so the workspace layer carries no reserved entry again');
  const assembly = await ctx.systemPrompt.assemble({ agent: { id: 's1' }, scope: { marker: 'g062' } });
  assert.equal(
    assembly.sections.find((section) => section.name === CUSTOM_SECTION_NAME).text,
    '',
    'the section really is empty again',
  );

  const feed = await readFeed(route, cursor);
  assert.equal(feed.notifications.notices.length, 1, 'clearing the prompt is a prompt change');
  const notice = feed.notifications.notices[0].notice;
  assert.equal(notice.kind, 'prompt-change');
  assert.equal(notice.assembly.state, 'read', 'assembly layer: the empty text really was read');
  assert.equal(notice.configured, false, 'this plugin no longer has a prompt configured');
  assert.equal(notice.expected.length, 0, 'the change is a clearing, so it carries no text');
  assert.equal(notice.expected.action, 'hide');
});


// ---------------------------------------------------------------------------
// 0.2.3: the snapshot's two views. `effective` is what the next assembly would
// render; `committed` is what the session log says the model was given. They are
// different facts and both are reported, plus the runtime `contexts` column.
// ---------------------------------------------------------------------------

/**
 * One session double with a system surface, as the snapshot route reads it.
 * @param events - `[{seq, event}]` pairs the surface should expose.
 * @param options.directReader - expose the deprecated `session.eventAt` reader (default true).
 * @param options.dataView - expose `session.readonlyView()` (default true).
 * @returns a sessions service plus per-reader call counters.
 */
function sessionsWith(events, options = {}) {
  const bySeq = new Map(events.map((entry) => [entry.seq, entry.event]));
  const calls = { readonlyView: 0, eventAt: 0 };
  const session = {
    id: 's1',
    surface: { systemNodes: events.map((entry) => ({ seq: entry.seq, isEmpty: false })) },
    deriveMessages: () => [],
  };
  if (options.directReader !== false) {
    session.eventAt = (seq) => {
      calls.eventAt += 1;
      return bySeq.get(seq);
    };
  }
  if (options.dataView !== false) {
    session.readonlyView = () => {
      calls.readonlyView += 1;
      return { eventAt: (seq) => bySeq.get(seq) };
    };
  }
  return { get: (id) => (id === 's1' ? session : undefined), calls };
}

/** A 0.2.3 system/message event with two attributed sources. */
function committedEvent(seq, sections, texts) {
  return {
    type: 'system/message',
    seq,
    time: 0,
    surfaceOp: 'append',
    data: {
      turn: 1,
      step: 1,
      message: {
        role: 'system',
        content: texts.map((text) => ({ type: 'text', text })),
        source: { kind: 'system-prompt', sections },
      },
    },
  };
}

test('snapshot 0.2.3: effective and committed are separate views, and contexts get their own column', async () => {
  const sessions = sessionsWith([
    {
      seq: 3,
      event: committedEvent(3, [
        { name: 'harness:identity', state: 'active', order: -1000, contentIndex: 0 },
        { name: CUSTOM_SECTION_NAME, state: 'active', order: 1000000, contentIndex: 1 },
      ], ['You are an AI agent powered by DeepSeek Harness.', 'MINE']),
    },
  ]);
  const { route } = mount({ agents: [{ id: 's1' }], sessions });
  const payload = json(await call(route, { url: `${SNAPSHOT_PATH}?session=s1` }));
  assert.equal(payload.committed.available, true);
  assert.equal(payload.committed.reason, null);
  assert.deepEqual(payload.committed.sections.map((section) => [section.name, section.order, section.text]), [
    ['harness:identity', -1000, 'You are an AI agent powered by DeepSeek Harness.'],
    [CUSTOM_SECTION_NAME, 1000000, 'MINE'],
  ]);
  assert.equal(payload.committed.complete, false);
  assert.equal(payload.committed.needsRebuild, false);
  assert.equal(payload.committed.messages.length, 1);
  assert.equal(payload.committed.messages[0].seq, 3);
  assert.deepEqual(payload.committed.messages[0].sections.map((section) => section.contentIndex), [0, 1]);
  // The effective view is the probe's own assembly (the next render), not the log.
  assert.equal(payload.effective.sections.length > 0, true);
  assert.equal(Array.isArray(payload.contexts.sections), true);
});

test('g-103: committed prefers the read-only data view and falls back to the deprecated direct reader', async () => {
  const events = [
    {
      seq: 3,
      event: committedEvent(3, [
        { name: 'harness:identity', state: 'active', order: -1000, contentIndex: 0 },
        { name: CUSTOM_SECTION_NAME, state: 'active', order: 1000000, contentIndex: 1 },
      ], ['You are an AI agent powered by DeepSeek Harness.', 'MINE']),
    },
  ];

  const modern = sessionsWith(events);
  const modernRoute = mount({ agents: [{ id: 's1' }], sessions: modern }).route;
  const modernCommitted = json(await call(modernRoute, { url: `${SNAPSHOT_PATH}?session=s1` })).committed;
  assert.equal(modern.calls.readonlyView > 0, true, 'the read-only data view is used');
  assert.equal(modern.calls.eventAt, 0, 'the deprecated direct reader is not touched');

  const legacy = sessionsWith(events, { dataView: false });
  const legacyRoute = mount({ agents: [{ id: 's1' }], sessions: legacy }).route;
  const legacyCommitted = json(await call(legacyRoute, { url: `${SNAPSHOT_PATH}?session=s1` })).committed;
  assert.equal(legacy.calls.eventAt > 0, true, 'the fallback reader still works');
  assert.deepEqual(legacyCommitted, modernCommitted, 'both readers fold the same committed view');

  const bare = sessionsWith(events, { dataView: false, directReader: false });
  const bareRoute = mount({ agents: [{ id: 's1' }], sessions: bare }).route;
  const bareCommitted = json(await call(bareRoute, { url: `${SNAPSHOT_PATH}?session=s1` })).committed;
  assert.equal(bareCommitted.available, true, 'no reader is not an error');
  assert.deepEqual(bareCommitted.sections, []);
  assert.deepEqual(bareCommitted.messages, []);
});

test('snapshot 0.2.3: a retired source leaves the committed set and keeps its notice', async () => {
  const sessions = sessionsWith([
    {
      seq: 3,
      event: committedEvent(3, [{ name: CUSTOM_SECTION_NAME, state: 'active', order: 1000000, contentIndex: 0 }], ['MINE']),
    },
    {
      seq: 4,
      event: committedEvent(4, [
        { name: CUSTOM_SECTION_NAME, state: 'retired', noticeIndex: [1] },
      ], ['', 'The earlier instructions no longer apply.']),
    },
  ]);
  const { route } = mount({ agents: [{ id: 's1' }], sessions });
  const payload = json(await call(route, { url: `${SNAPSHOT_PATH}?session=s1` }));
  assert.deepEqual(payload.committed.sections, []);
  assert.equal(payload.committed.messages.length, 2);
  assert.equal(payload.committed.messages[1].sections[0].state, 'retired');
  assert.deepEqual(payload.committed.messages[1].sections[0].notices, ['The earlier instructions no longer apply.']);
});

test('snapshot 0.2.3 g-108: an active-but-blank section projects as revoked, and the request still answers 200', async () => {
  const sessions = sessionsWith([
    {
      seq: 3,
      event: committedEvent(
        3,
        [{ name: CUSTOM_SECTION_NAME, state: 'active', order: 1000000, contentIndex: 0 }],
        ['\u3000 \n'],
      ),
    },
  ]);
  const { route } = mount({ agents: [{ id: 's1' }], sessions });
  const res = await call(route, { url: `${SNAPSHOT_PATH}?session=s1` });
  assert.equal(res.statusCode, 200, 'a revoked projection is a normal view, never a 500');
  const payload = json(res);
  assert.deepEqual(payload.committed.sections, [
    { name: CUSTOM_SECTION_NAME, order: 1000000, text: '', state: 'revoked' },
  ]);
  // The per-message record carries the same third state; only retirement removes
  // a name, so the revoked one is still there under its own name.
  assert.equal(payload.committed.messages[0].sections[0].state, 'revoked');
  assert.equal(payload.committed.messages[0].sections[0].text, '');
});

test('snapshot 0.2.3: more than one effective complete section is an independent error state', async () => {
  const { ctx, route } = mount({ agents: [{ id: 's1' }] });
  ctx.on('system-prompt/assemble', (assembly, context, next) => next().then((downstream) => ({
    ...downstream,
    sections: [
      ...downstream.sections,
      { name: 'third:complete-a', order: 100, text: 'A', complete: true },
      { name: 'third:complete-b', order: 200, text: 'B', complete: true },
    ],
  })));
  const payload = json(await call(route, { url: `${SNAPSHOT_PATH}?session=s1` }));
  assert.equal(payload.frozen, true);
  assert.equal(payload.multipleComplete, true);
  assert.deepEqual(payload.completeSections, ['third:complete-a', 'third:complete-b']);
  assert.match(payload.frozenReason, /^multiple complete prompt sections are active/);
  assert.equal(payload.frozenSection, null);
});

test('assembly-status 0.2.3: the committed fold is the authoritative session view', async () => {
  const sessions = sessionsWith([
    {
      seq: 7,
      event: committedEvent(7, [{ name: CUSTOM_SECTION_NAME, state: 'active', order: 1000000, contentIndex: 0 }], ['MINE']),
    },
  ]);
  const { route } = mount({ sessions });
  const payload = json(await call(route, { url: `${ASSEMBLY_STATUS_PATH}?session=s1` }));
  assert.equal(payload.committed.available, true);
  assert.equal(payload.committed.sections[0].text, 'MINE');
});

// ---------------------------------------------------------------------------
// g-100: the latest round, and the historical/restarted conversation.
//
// The watch is in-memory: a Host restart empties it while the session's own
// `system/message` records survive. These cases pin what the route answers in
// that state — a committed set from the session log, never an invented live
// observation — and that the read itself writes nothing.
// ---------------------------------------------------------------------------

test('assembly-status g-100: a restarted mount answers the session log, then a latest round after one message', async () => {
  const sessions = sessionsWith([
    {
      seq: 7,
      event: committedEvent(7, [{ name: CUSTOM_SECTION_NAME, state: 'active', order: 1000000, contentIndex: 0 }], ['MINE']),
    },
  ]);
  const harness = mount({ agents: [{ id: 's1' }], sessions });
  const { ctx, route } = harness;
  // The prompt this plugin will assemble is the one the session log already
  // carries — the restart did not change it.
  assert.equal((await savePrompt(route, { text: 'MINE' })).statusCode, 200);

  // A fresh mount has observed nothing: `record: null`, but the committed set
  // is folded from the session log, which is what the page must show instead
  // of「暂无」.
  const cold = await readStatus(route, 's1');
  assert.equal(cold.record, null);
  assert.equal(cold.committed.available, true);
  assert.equal(cold.committed.sections.find((section) => section.name === CUSTOM_SECTION_NAME).text, 'MINE');

  // Send one message. The assembly runs, the prompt is unchanged, so the Host
  // commits no `system/message` at all.
  await ctx.systemPrompt.assemble({ agent: { id: 's1' }, scope: { marker: 'g100' } });
  harness.emit('agent/pre-step', { agent: { id: 's1' }, turn: 1, step: 1, messages: [] });
  harness.emit('session/event', { id: 's1' }, { type: 'step/end', seq: 8, time: 0, data: { turn: 1, step: 1 } });

  const warm = await readStatus(route, 's1');
  assert.equal(warm.record.notice, null, 'a message is not a key node');
  assert.equal(warm.record.lastAssembly.assemblyState, 'assembled');
  assert.equal(warm.record.lastAssembly.deliveryState, 'delivered', 'the session log supplies the verdict');
  assert.equal(warm.record.lastAssembly.deliveryBasis, 'committed');
  assert.equal(warm.record.lastAssembly.name, CUSTOM_SECTION_NAME);
  assert.equal(warm.record.lastAssembly.turn, 1);
  assert.equal(warm.record.lastAssembly.step, 1);
  assert.equal(warm.counts.notices, 0, 'the latest round produces no notice and no toast');
});

test('assembly-status g-100: the read is pure — repeated reads are identical and no file is written', async () => {
  const sessions = sessionsWith([
    {
      seq: 7,
      event: committedEvent(7, [{ name: CUSTOM_SECTION_NAME, state: 'active', order: 1000000, contentIndex: 0 }], ['MINE']),
    },
  ]);
  const { route } = mount({ agents: [{ id: 's1' }], sessions });
  const before = readdirSync(home).sort();
  const first = await readStatus(route, 's1');
  const second = await readStatus(route, 's1');
  assert.deepEqual(second, first, 'the route is a pure read');
  assert.deepEqual(readdirSync(home).sort(), before, 'no observation record or state file appears on disk');
});

test('assembly-status g-100 resume: a historical session is `not-in-store` first, then folds once its resume completes', async () => {
  const base = sessionsWith([
    {
      seq: 7,
      event: committedEvent(7, [{ name: CUSTOM_SECTION_NAME, state: 'active', order: 1000000, contentIndex: 0 }], ['MINE']),
    },
  ]);
  let resumed = false;
  const sessions = { get: (id) => (resumed ? base.get(id) : undefined) };
  const { route } = mount({ agents: [{ id: 's1' }], sessions });

  // First read: `sessions.get()` returns undefined until the controller's
  // asynchronous resume finishes. The answer must be an *identified* transient
  // state, not a bare「暂无」— the client uses `code` to decide the bounded retry.
  const cold = await readStatus(route, 's1');
  assert.equal(cold.record, null);
  assert.equal(cold.committed.available, false);
  assert.equal(cold.committed.code, 'not-in-store');
  assert.equal(typeof cold.committed.reason, 'string');
  assert.deepEqual(
    Object.keys(cold.committed).slice(-1),
    ['code'],
    'the new field is appended after the pre-existing ones (old field positions unchanged)',
  );

  // Resume completes; the very same read now returns the session log's fold.
  resumed = true;
  const warm = await readStatus(route, 's1');
  assert.equal(warm.record, null, 'no assembly was observed — the record is still absent');
  assert.equal(warm.committed.available, true);
  assert.equal(warm.committed.code, null);
  assert.deepEqual(Object.keys(warm.committed).slice(-1), ['code'], 'the available view appends it too');
  assert.equal(warm.committed.sections.find((section) => section.name === CUSTOM_SECTION_NAME).text, 'MINE');
});

test('assembly-status g-100 resume: terminal unavailable codes are distinguishable from `not-in-store`', async () => {
  // No sessions service at all: the answer must not claim a retryable shape.
  const { route } = mount({ agents: [{ id: 's1' }] });
  const payload = await readStatus(route, 's1');
  assert.equal(payload.committed.available, false);
  assert.equal(payload.committed.code, 'no-service');
  assert.notEqual(payload.committed.code, 'not-in-store');
});

// ───── g-112: DSH 0.4 workspace environments with several local directories ─────

/** Create one directory layer with an optional config file. */
function g112Directory(root, overrides) {
  mkdirSync(root, { recursive: true });
  if (overrides !== undefined) {
    mkdirSync(join(root, '.dsh-prompt-setting'), { recursive: true });
    writeFileSync(
      join(root, '.dsh-prompt-setting', 'overrides.json'),
      JSON.stringify({ version: 1, overrides }),
      'utf8',
    );
  }
  return root;
}

/** One 0.4 `DirectoryResource`. */
function g112Resource(path) {
  return { kind: 'dir', path };
}

/** A minimal 0.4 `workspaceRegistry.environments` double: `get(id)` only. */
function g112EnvironmentStore(environments) {
  return {
    get(id) {
      if (!Object.prototype.hasOwnProperty.call(environments, id)) return undefined;
      return {
        id,
        resources: environments[id],
        createdAt: '2024-01-01T00:00:00.000Z',
        updatedAt: '2024-01-01T00:00:00.000Z',
      };
    },
  };
}

/** A Session double whose Host-only `environment` projection holds `id`. */
function g112ProjectionSession(environmentId) {
  return {
    surface: { systemNodes: [] },
    readonlyView() {
      return {
        getState(key) {
          if (key !== 'environment') return undefined;
          return { value: environmentId === null ? null : { id: environmentId }, meta: {} };
        },
        snapshotEvents() {
          return [];
        },
      };
    },
  };
}

/** A Session double that only exposes committed `environment/change` events. */
function g112EventsSession(events) {
  return {
    surface: { systemNodes: [] },
    readonlyView() {
      return {
        snapshotEvents() {
          return events;
        },
      };
    },
  };
}

function g112Alpha(payload) {
  return payload.effective.sections.find((section) => section.name === ALPHA)?.text;
}

test('g-112 workspace: ordered environment directories merge user → R0 → R1', async () => {
  const r0 = g112Directory(join(home, 'g112-order-r0'), [
    { name: ALPHA, action: 'replace', text: 'R0 ALPHA' },
    { name: CUSTOM_SECTION_NAME, action: 'append', text: 'R0 MINE' },
  ]);
  const r1 = g112Directory(join(home, 'g112-order-r1'), [
    { name: ALPHA, action: 'replace', text: 'R1 ALPHA' },
    { name: 'project:beta', action: 'replace', text: 'R1 BETA' },
    { name: CUSTOM_SECTION_NAME, action: 'append', text: 'R1 MINE' },
  ]);
  writeUserConfig([{ name: CUSTOM_SECTION_NAME, action: 'replace', text: 'USER MINE' }]);
  const environments = g112EnvironmentStore({ 'g112-order-env': [g112Resource(r0), g112Resource(r1)] });
  const row = {
    id: 'g112-order-ws',
    title: 'g112-order-ws',
    defaultEnvironmentId: 'g112-order-env',
    sessionIds: ['g112-order-s'],
  };
  const harness = mount({ workspaces: [row], environments });
  const snapshot = json(await call(harness.route, { url: `${SNAPSHOT_PATH}?session=g112-order-s` }));
  assert.equal(snapshot.layers.workspaceLayers.length, 2);
  assert.deepEqual(snapshot.layers.workspaceLayers.map((layer) => layer.root), [r0, r1]);
  assert.deepEqual(snapshot.layers.workspaceLayers.map((layer) => layer.primary), [true, false]);
  assert.deepEqual(snapshot.layers.workspaceLayers.map((layer) => layer.id), [r0, r1]);
  assert.deepEqual(snapshot.layers.workspaceLayers.map((layer) => layer.enabled), [true, true]);
  assert.equal(g112Alpha(snapshot), 'R1 ALPHA', 'a later directory overrides an earlier same-name section');
  assert.equal(
    snapshot.effective.sections.find((section) => section.name === 'project:beta').text,
    'R1 BETA',
    'an undefeated section from the later directory survives',
  );
  assert.equal(
    snapshot.effective.sections.find((section) => section.name === CUSTOM_SECTION_NAME).text,
    'USER MINE\n\nR0 MINE\n\nR1 MINE',
    'the reserved section is derived user → R0 → R1 with the existing append semantics',
  );
  assert.equal(
    snapshot.layers.workspace.path,
    join(r0, '.dsh-prompt-setting', 'overrides.json'),
    'the legacy workspace view stays the main (lowest) directory',
  );

  // The real assembly path (not just the snapshot) resolves the same stack.
  const assembly = await harness.ctx.systemPrompt.assemble({
    agent: { id: 'g112-order-s' },
    scope: { g112: 'scope' },
  });
  assert.equal(assembly.sections.find((section) => section.name === ALPHA).text, 'R1 ALPHA');
  assert.match(
    assembly.sections.find((section) => section.name === CUSTOM_SECTION_NAME).text,
    /USER MINE\n\nR0 MINE\n\nR1 MINE/,
  );
});

test('g-112 environment: a session environment/change record, not the default, selects the layer stack', async () => {
  const d0 = g112Directory(join(home, 'g112-def-0'), [{ name: ALPHA, action: 'replace', text: 'DEFAULT R0' }]);
  const d1 = g112Directory(join(home, 'g112-def-1'), [{ name: ALPHA, action: 'replace', text: 'DEFAULT R1' }]);
  const a0 = g112Directory(join(home, 'g112-alt-0'), [{ name: ALPHA, action: 'replace', text: 'ALT R0' }]);
  const a1 = g112Directory(join(home, 'g112-alt-1'), [{ name: ALPHA, action: 'replace', text: 'ALT R1' }]);
  const environments = g112EnvironmentStore({
    'g112-def-env': [g112Resource(d0), g112Resource(d1)],
    'g112-alt-env': [g112Resource(a0), g112Resource(a1)],
  });
  const sessions = {
    get(id) {
      if (id === 'g112-alt-s') return g112ProjectionSession('g112-alt-env');
      if (id === 'g112-none-s') return g112ProjectionSession(null);
      if (id === 'g112-events-s') {
        return g112EventsSession([
          { type: 'environment/change', data: { id: 'g112-def-env' } },
          { type: 'environment/change', data: { id: 'g112-alt-env' } },
        ]);
      }
      return undefined;
    },
  };
  const row = {
    id: 'g112-env-ws',
    title: 'g112-env-ws',
    defaultEnvironmentId: 'g112-def-env',
    sessionIds: ['g112-alt-s', 'g112-none-s', 'g112-events-s'],
  };
  const { route } = mount({ workspaces: [row], environments, sessions });

  const recorded = json(await call(route, { url: `${SNAPSHOT_PATH}?session=g112-alt-s` }));
  assert.equal(g112Alpha(recorded), 'ALT R1');
  assert.deepEqual(recorded.layers.workspaceLayers.map((layer) => layer.root), [a0, a1]);

  const fallback = json(await call(route, { url: `${SNAPSHOT_PATH}?session=g112-none-s` }));
  assert.equal(g112Alpha(fallback), 'DEFAULT R1', 'no record falls back to defaultEnvironmentId');
  assert.deepEqual(fallback.layers.workspaceLayers.map((layer) => layer.root), [d0, d1]);

  const fromEvents = json(await call(route, { url: `${SNAPSHOT_PATH}?session=g112-events-s` }));
  assert.equal(g112Alpha(fromEvents), 'ALT R1', 'the last committed environment/change event wins');
  assert.deepEqual(fromEvents.layers.workspaceLayers.map((layer) => layer.root), [a0, a1]);
});

test('g-112 selection: a directory `id` reads and writes only that layer', async () => {
  const r0 = g112Directory(join(home, 'g112-sel-r0'), [
    { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'R0 MINE' },
  ]);
  const r1 = g112Directory(join(home, 'g112-sel-r1'), []);
  const otherRoot = g112Directory(join(home, 'g112-sel-other'), [
    { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'OTHER MINE' },
  ]);
  const environments = g112EnvironmentStore({
    'g112-sel-env': [g112Resource(r0), g112Resource(r1)],
    'g112-sel-other-env': [g112Resource(otherRoot)],
  });
  const workspaces = [
    {
      id: 'g112-sel-ws',
      title: 'g112-sel-ws',
      defaultEnvironmentId: 'g112-sel-env',
      sessionIds: ['g112-sel-s'],
    },
    {
      id: 'g112-sel-other-ws',
      title: 'g112-sel-other-ws',
      defaultEnvironmentId: 'g112-sel-other-env',
      sessionIds: ['g112-sel-other-s'],
    },
  ];
  const { route } = mount({ workspaces, environments });
  const r0Path = join(r0, '.dsh-prompt-setting', 'overrides.json');
  const r1Path = join(r1, '.dsh-prompt-setting', 'overrides.json');
  const before0 = readFileSync(r0Path, 'utf8');
  const listing = json(await call(route, { url: `${OVERRIDES_PATH}?session=g112-sel-s` }));
  assert.deepEqual(listing.workspaceLayers.map((layer) => layer.id), [r0, r1]);
  const r1Id = listing.workspaceLayers[1].id;

  const saved = await call(route, {
    method: 'PUT',
    url: OVERRIDES_PATH,
    body: JSON.stringify({
      layer: 'workspace',
      session: 'g112-sel-s',
      dir: r1Id,
      section: { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'R1 MINE' },
    }),
  });
  assert.equal(saved.statusCode, 200);
  assert.equal(readLayer(r1Path).overrides[0].text, 'R1 MINE');
  assert.equal(readFileSync(r0Path, 'utf8'), before0, 'the other directory file is byte-identical');

  const read = json(await call(route, {
    url: `${OVERRIDES_PATH}?session=g112-sel-s&dir=${encodeURIComponent(r1Id)}`,
  }));
  assert.equal(read.workspace.path, r1Path);
  assert.deepEqual(read.workspace.overrides, [
    { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'R1 MINE' },
  ]);
  assert.equal(read.workspaceLayers.length, 2);

  const after = json(await call(route, { url: `${SNAPSHOT_PATH}?session=g112-sel-s` }));
  assert.equal(
    after.effective.sections.find((section) => section.name === CUSTOM_SECTION_NAME).text,
    'R1 MINE',
    'the selected directory then participates in the next assembly',
  );
  assert.equal(after.layers.workspace.path, r0Path, 'without dir the main directory is still the default view');

  // A write without `dir` goes to the main directory, never the selected extra one.
  const savedMain = await call(route, {
    method: 'PUT',
    url: OVERRIDES_PATH,
    body: JSON.stringify({
      layer: 'workspace',
      session: 'g112-sel-s',
      section: { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'R0 REWRITTEN' },
    }),
  });
  assert.equal(savedMain.statusCode, 200);
  assert.equal(readLayer(r0Path).overrides[0].text, 'R0 REWRITTEN');
  assert.equal(readLayer(r1Path).overrides[0].text, 'R1 MINE', 'the extra directory was not overwritten');

  // An unknown id (including another workspace's root) is refused, not guessed.
  for (const dir of [join(home, 'g112-sel-unknown'), otherRoot]) {
    const refused = await call(route, {
      method: 'PUT',
      url: OVERRIDES_PATH,
      body: JSON.stringify({
        layer: 'workspace',
        session: 'g112-sel-s',
        dir,
        section: { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'SHOULD NOT LAND' },
      }),
    });
    assert.equal(refused.statusCode, 400);
    assert.equal(json(refused).code, 'workspace-unresolved');
  }
  assert.equal(existsSync(join(home, 'g112-sel-unknown')), false, 'no guessed directory was created');
  assert.equal(readLayer(join(otherRoot, '.dsh-prompt-setting', 'overrides.json')).overrides[0].text, 'OTHER MINE');
});

test('g-112 fail-safe: malformed resources and missing directories do not participate or throw', async () => {
  const valid = g112Directory(join(home, 'g112-bad-valid'), [
    { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'VALID MINE' },
  ]);
  const missing = join(home, 'g112-bad-missing');
  const notDir = join(home, 'g112-bad-file');
  mkdirSync(dirname(notDir), { recursive: true });
  writeFileSync(notDir, 'not a directory', 'utf8');
  const control = `${join(home, 'g112-bad-control')}\u0001`;
  const environments = g112EnvironmentStore({
    'g112-bad-env': [
      g112Resource(missing),
      g112Resource(valid),
      g112Resource(valid),
      g112Resource(notDir),
      g112Resource(control),
      { kind: 'dir' },
      { kind: 'file', path: join(home, 'g112-bad-other') },
    ],
  });
  const row = {
    id: 'g112-bad-ws',
    title: 'g112-bad-ws',
    defaultEnvironmentId: 'g112-bad-env',
    sessionIds: ['g112-bad-s'],
  };
  const { route } = mount({ workspaces: [row], environments });
  const response = await call(route, { url: `${SNAPSHOT_PATH}?session=g112-bad-s` });
  assert.equal(response.statusCode, 200);
  const snapshot = json(response);
  const layers = snapshot.layers.workspaceLayers;
  assert.equal(layers.filter((layer) => layer.enabled === true).length, 1, 'only the valid directory participates');
  assert.equal(layers.filter((layer) => layer.root === valid).length, 1, 'a repeated directory is listed once');
  assert.equal(layers.length, 6, 'missing / not-a-dir / control / malformed resources are still reported');
  assert.match(layers[0].reason, /does not exist|not a directory/);
  assert.match(layers.find((layer) => layer.root === notDir).reason, /not a directory/);
  assert.match(layers.find((layer) => layer.root === null && /control characters/.test(layer.reason ?? '')).reason, /control characters/);
  assert.equal(
    snapshot.effective.sections.find((section) => section.name === CUSTOM_SECTION_NAME).text,
    'VALID MINE',
    'the remaining valid directory still layers normally',
  );

  const unchanged = readFileSync(join(valid, '.dsh-prompt-setting', 'overrides.json'), 'utf8');
  const refused = await call(route, {
    method: 'PUT',
    url: OVERRIDES_PATH,
    body: JSON.stringify({
      layer: 'workspace',
      session: 'g112-bad-s',
      dir: missing,
      section: { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'SHOULD NOT LAND' },
    }),
  });
  assert.equal(refused.statusCode, 400);
  assert.equal(json(refused).code, 'workspace-unresolved');
  assert.match(json(refused).message, /does not exist/);
  assert.equal(existsSync(missing), false, 'the missing directory was not created');
  assert.equal(readFileSync(join(valid, '.dsh-prompt-setting', 'overrides.json'), 'utf8'), unchanged);
});

test('g-112 fail-safe: environments.get throws / resources are missing and no other directory is guessed', async () => {
  const row = {
    id: 'g112-throw-ws',
    title: 'g112-throw-ws',
    defaultEnvironmentId: 'g112-throw-env',
    sessionIds: ['g112-throw-s'],
  };
  const throwing = mount({
    workspaces: [row],
    environments: { get() { throw new Error('environment lookup exploded'); } },
  });
  const thrown = json(await call(throwing.route, { url: `${SNAPSHOT_PATH}?session=g112-throw-s` }));
  assert.equal(thrown.layers.workspace.enabled, false);
  assert.deepEqual(thrown.layers.workspaceLayers, []);
  assert.match(thrown.layers.workspace.reason, /environment lookup exploded/);
  const refused = await call(throwing.route, {
    method: 'PUT',
    url: OVERRIDES_PATH,
    body: JSON.stringify({
      layer: 'workspace',
      session: 'g112-throw-s',
      section: { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'NOPE' },
    }),
  });
  assert.equal(refused.statusCode, 400);
  assert.equal(json(refused).code, 'workspace-unresolved');
  assert.equal(readdirSync(home).length, 0, 'a broken environment never falls back to a guessed directory');

  const missingResources = mount({
    workspaces: [{ ...row, id: 'g112-nores-ws', sessionIds: ['g112-nores-s'] }],
    environments: {
      get(id) {
        return id === 'g112-throw-env' ? { id, createdAt: 'x', updatedAt: 'x' } : undefined;
      },
    },
  });
  const noResources = json(await call(missingResources.route, { url: `${SNAPSHOT_PATH}?session=g112-nores-s` }));
  assert.equal(noResources.layers.workspace.enabled, false);
  assert.deepEqual(noResources.layers.workspaceLayers, []);
  assert.match(noResources.layers.workspace.reason, /resources is not an array/);

  const unknown = mount({
    workspaces: [{ ...row, id: 'g112-unknown-ws', sessionIds: ['g112-unknown-s'] }],
    environments: { get: () => undefined },
  });
  const noEnvironment = json(await call(unknown.route, { url: `${SNAPSHOT_PATH}?session=g112-unknown-s` }));
  assert.equal(noEnvironment.layers.workspace.enabled, false);
  assert.match(noEnvironment.layers.workspace.reason, /returned no environment/);
});

test('g-112 shared directory: two workspaces read and write one file', async () => {
  const shared = g112Directory(join(home, 'g112-shared'), [
    { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'SHARED MINE' },
  ]);
  const wa = g112Directory(join(home, 'g112-shared-a'), []);
  const wb = g112Directory(join(home, 'g112-shared-b'), []);
  const environments = g112EnvironmentStore({
    'g112-shared-env-a': [g112Resource(shared), g112Resource(wa)],
    'g112-shared-env-b': [g112Resource(shared), g112Resource(wb)],
  });
  const workspaces = [
    {
      id: 'g112-shared-ws-a',
      title: 'g112-shared-ws-a',
      defaultEnvironmentId: 'g112-shared-env-a',
      sessionIds: ['g112-shared-sa'],
    },
    {
      id: 'g112-shared-ws-b',
      title: 'g112-shared-ws-b',
      defaultEnvironmentId: 'g112-shared-env-b',
      sessionIds: ['g112-shared-sb'],
    },
  ];
  const { route } = mount({ workspaces, environments });
  const beforeA = json(await call(route, { url: `${OVERRIDES_PATH}?session=g112-shared-sa` }));
  const beforeB = json(await call(route, { url: `${OVERRIDES_PATH}?session=g112-shared-sb` }));
  assert.equal(beforeA.workspaceLayers[0].path, beforeB.workspaceLayers[0].path);
  assert.deepEqual(beforeA.workspaceLayers[0].overrides, beforeB.workspaceLayers[0].overrides);

  const saved = await call(route, {
    method: 'PUT',
    url: OVERRIDES_PATH,
    body: JSON.stringify({
      layer: 'workspace',
      session: 'g112-shared-sa',
      dir: shared,
      section: { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'SHARED REWRITTEN' },
    }),
  });
  assert.equal(saved.statusCode, 200);
  const afterB = json(await call(route, { url: `${SNAPSHOT_PATH}?session=g112-shared-sb` }));
  assert.equal(
    afterB.effective.sections.find((section) => section.name === CUSTOM_SECTION_NAME).text,
    'SHARED REWRITTEN',
    'the other workspace sees the same shared directory file',
  );
  const exported = json(await call(route, { url: EXPORT_PATH }));
  const sharedEntries = exported.workspaces.filter((entry) => entry.root === shared);
  assert.equal(sharedEntries.length, 1, 'a shared directory is exported once');
  assert.deepEqual(sharedEntries[0].overrides, [
    { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'SHARED REWRITTEN' },
  ]);
});

test('g-112 export/import: both directory roots round-trip and an unregistered root is still skipped', async () => {
  const r0 = g112Directory(join(home, 'g112-io-r0'), [
    { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'R0 IO' },
  ]);
  const r1 = g112Directory(join(home, 'g112-io-r1'), [
    { name: CUSTOM_SECTION_NAME, action: 'append', text: 'R1 IO' },
  ]);
  const environments = g112EnvironmentStore({ 'g112-io-env': [g112Resource(r0), g112Resource(r1)] });
  const row = {
    id: 'g112-io-ws',
    title: 'g112-io-ws',
    defaultEnvironmentId: 'g112-io-env',
    sessionIds: ['g112-io-s'],
  };
  const { route } = mount({ workspaces: [row], environments });
  const res = await call(route, { url: EXPORT_PATH });
  assert.equal(res.statusCode, 200);
  const document = json(res);
  assert.deepEqual(
    document.workspaces.map((entry) => entry.root),
    [r0, r1],
    'export carries both directory layers',
  );
  assert.deepEqual(document.workspaces.map((entry) => entry.overrides), [
    [{ name: CUSTOM_SECTION_NAME, action: 'replace', text: 'R0 IO' }],
    [{ name: CUSTOM_SECTION_NAME, action: 'append', text: 'R1 IO' }],
  ]);

  rmSync(join(r0, '.dsh-prompt-setting'), { recursive: true, force: true });
  rmSync(join(r1, '.dsh-prompt-setting'), { recursive: true, force: true });
  const imported = await call(route, {
    method: 'POST',
    url: IMPORT_PATH,
    body: JSON.stringify(document),
  });
  assert.equal(imported.statusCode, 200);
  assert.equal(readLayer(join(r0, '.dsh-prompt-setting', 'overrides.json')).overrides[0].text, 'R0 IO');
  assert.equal(readLayer(join(r1, '.dsh-prompt-setting', 'overrides.json')).overrides[0].text, 'R1 IO');

  const stranger = join(home, 'g112-io-stranger');
  const withStranger = {
    ...document,
    workspaces: [...document.workspaces, { root: stranger, overrides: [] }],
  };
  const skipped = json(await call(route, {
    method: 'POST',
    url: IMPORT_PATH,
    body: JSON.stringify(withStranger),
  }));
  assert.equal(skipped.skipped.some((entry) => String(entry.layer).includes(stranger)), true);
  assert.equal(existsSync(stranger), false, 'an unregistered root is not created');

  const illegal = await call(route, {
    method: 'POST',
    url: IMPORT_PATH,
    body: JSON.stringify({
      ...document,
      workspaces: [...document.workspaces, { root: '../g112-illegal', overrides: [] }],
    }),
  });
  assert.equal(illegal.statusCode, 400);
  assert.equal(json(illegal).code, 'invalid-workspace-root');
});

test('g-112 compat: a 0.4 single-resource environment resolves the existing overrides.json unchanged', async () => {
  const root = g112Directory(join(home, 'g112-single'), [
    { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'SINGLE MINE' },
  ]);
  const path = join(root, '.dsh-prompt-setting', 'overrides.json');
  const environments = g112EnvironmentStore({ 'g112-single-env': [g112Resource(root)] });
  const row = {
    id: 'g112-single-ws',
    title: 'g112-single-ws',
    defaultEnvironmentId: 'g112-single-env',
    sessionIds: ['g112-single-s'],
  };
  const { route } = mount({ workspaces: [row], environments });
  const snapshot = json(await call(route, { url: `${SNAPSHOT_PATH}?session=g112-single-s` }));
  assert.equal(snapshot.layers.workspace.path, path);
  assert.equal(snapshot.layers.workspace.enabled, true);
  assert.equal(snapshot.layers.workspace.reason, null);
  assert.equal(snapshot.layers.workspaceLayers.length, 1);
  assert.equal(snapshot.layers.workspaceLayers[0].id, root);
  assert.equal(snapshot.layers.workspaceLayers[0].primary, true);
  assert.equal(
    snapshot.effective.sections.find((section) => section.name === CUSTOM_SECTION_NAME).text,
    'SINGLE MINE',
  );
  const read = json(await call(route, { url: `${OVERRIDES_PATH}?session=g112-single-s` }));
  assert.equal(read.workspace.path, path);
  assert.deepEqual(read.workspace.overrides, [
    { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'SINGLE MINE' },
  ]);
  const saved = await call(route, {
    method: 'PUT',
    url: OVERRIDES_PATH,
    body: JSON.stringify({
      layer: 'workspace',
      session: 'g112-single-s',
      section: { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'SINGLE ROUNDTRIP' },
    }),
  });
  assert.equal(saved.statusCode, 200);
  assert.equal(readLayer(path).overrides[0].text, 'SINGLE ROUNDTRIP');
  const after = json(await call(route, { url: `${SNAPSHOT_PATH}?session=g112-single-s` }));
  assert.equal(
    after.effective.sections.find((section) => section.name === CUSTOM_SECTION_NAME).text,
    'SINGLE ROUNDTRIP',
  );
});

// ───── g-112 rework: cold sessions and next-turn environment refresh ─────

test('g-112 BLOCK-1: a cold session with a persisted environment/change layers the alt environment', async () => {
  const d0 = g112Directory(join(home, 'g112-cold-d0'), [
    { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'DEFAULT MINE' },
  ]);
  const a0 = g112Directory(join(home, 'g112-cold-a0'), [
    { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'COLD A0' },
  ]);
  const a1 = g112Directory(join(home, 'g112-cold-a1'), [
    { name: CUSTOM_SECTION_NAME, action: 'append', text: 'COLD A1' },
  ]);
  const environments = g112EnvironmentStore({
    'g112-cold-default': [g112Resource(d0)],
    'g112-cold-alt': [g112Resource(a0), g112Resource(a1)],
  });
  const reads = [];
  const row = {
    id: 'g112-cold-ws',
    title: 'g112-cold-ws',
    defaultEnvironmentId: 'g112-cold-default',
    sessionIds: ['g112-cold-s'],
    getSessionHeaders() {
      return [{ id: 'g112-cold-s' }];
    },
  };
  const sessionQuery = {
    async readSession(id) {
      reads.push(id);
      if (id !== 'g112-cold-s') throw new Error(`unknown session ${id}`);
      return {
        session: { id },
        events: [{ type: 'environment/change', data: { id: 'g112-cold-alt' } }],
      };
    },
  };
  const { route } = mount({
    workspaces: [row],
    environments,
    sessions: { get: () => undefined },
    sessionQuery,
  });
  const snapshot = json(await call(route, { url: `${SNAPSHOT_PATH}?session=g112-cold-s` }));
  assert.equal(
    snapshot.effective.sections.find((section) => section.name === CUSTOM_SECTION_NAME).text,
    'COLD A0\n\nCOLD A1',
    'the cold log selects the alt environment; the default directory is not layered instead',
  );
  assert.deepEqual(snapshot.layers.workspaceLayers.map((layer) => layer.root), [a0, a1]);
  assert.equal(snapshot.layers.workspace.path, join(a0, '.dsh-prompt-setting', 'overrides.json'));
  assert.ok(reads.includes('g112-cold-s'), 'the persisted log was read without making the session live');

  const read = json(await call(route, { url: `${OVERRIDES_PATH}?session=g112-cold-s` }));
  assert.equal(read.workspace.path, join(a0, '.dsh-prompt-setting', 'overrides.json'));
  assert.equal(read.workspace.overrides[0].text, 'COLD A0');
  assert.deepEqual(read.workspaceLayers.map((layer) => layer.root), [a0, a1]);

  const exported = json(await call(route, { url: EXPORT_PATH }));
  const roots = exported.workspaces.map((entry) => entry.root);
  assert.equal(roots.includes(a0), true, 'export carries the cold environment additional root');
  assert.equal(roots.includes(a1), true, 'export carries every cold environment root');
});

test('g-112 BLOCK-1: a cold session environment record may come from sessionData cache', async () => {
  const d0 = g112Directory(join(home, 'g112-cold-cache-d0'), [
    { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'CACHE DEFAULT' },
  ]);
  const a0 = g112Directory(join(home, 'g112-cold-cache-a0'), [
    { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'CACHE ALT' },
  ]);
  const environments = g112EnvironmentStore({
    'g112-cold-cache-default': [g112Resource(d0)],
    'g112-cold-cache-alt': [g112Resource(a0)],
  });
  let cacheCalls = 0;
  const sessionData = {
    getStatesFromCache(header, keys) {
      cacheCalls += 1;
      assert.equal(header.id, 'g112-cold-cache-s');
      assert.deepEqual(keys, ['environment']);
      return { states: { environment: { id: 'g112-cold-cache-alt' } }, meta: {} };
    },
  };
  const row = {
    id: 'g112-cold-cache-ws',
    title: 'g112-cold-cache-ws',
    defaultEnvironmentId: 'g112-cold-cache-default',
    sessionIds: ['g112-cold-cache-s'],
    getSessionHeaders() {
      return [{ id: 'g112-cold-cache-s' }];
    },
  };
  const { route } = mount({
    workspaces: [row],
    environments,
    sessions: { get: () => undefined },
    sessionData,
  });
  const snapshot = json(await call(route, { url: `${SNAPSHOT_PATH}?session=g112-cold-cache-s` }));
  assert.equal(
    snapshot.effective.sections.find((section) => section.name === CUSTOM_SECTION_NAME).text,
    'CACHE ALT',
  );
  assert.deepEqual(snapshot.layers.workspaceLayers.map((layer) => layer.root), [a0]);
  assert.ok(cacheCalls > 0, 'the persisted projection cache was consulted');
});

test('g-112 BLOCK-1: an unreadable cold environment record is named, never defaulted', async () => {
  const d0 = g112Directory(join(home, 'g112-cold-fail-d0'), [
    { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'FAIL DEFAULT' },
  ]);
  const environments = g112EnvironmentStore({ 'g112-cold-fail-default': [g112Resource(d0)] });
  const row = {
    id: 'g112-cold-fail-ws',
    title: 'g112-cold-fail-ws',
    defaultEnvironmentId: 'g112-cold-fail-default',
    sessionIds: ['g112-cold-fail-s'],
    getSessionHeaders() {
      return [{ id: 'g112-cold-fail-s' }];
    },
  };
  const { route } = mount({
    workspaces: [row],
    environments,
    sessions: { get: () => undefined },
    sessionQuery: {
      async readSession() {
        throw new Error('persisted log is unreadable');
      },
    },
  });
  const snapshot = json(await call(route, { url: `${SNAPSHOT_PATH}?session=g112-cold-fail-s` }));
  assert.equal(snapshot.layers.workspace.enabled, false);
  assert.match(snapshot.layers.workspace.reason, /persisted log is unreadable/);
  assert.deepEqual(snapshot.layers.workspaceLayers, []);
  assert.doesNotMatch(
    snapshot.effective.sections.find((section) => section.name === CUSTOM_SECTION_NAME)?.text ?? '',
    /FAIL DEFAULT/,
    'a read failure does not fall back to the default environment layer',
  );
});

test('g-112 BLOCK-1: a cold session with no environment/change really falls back to the default environment', async () => {
  const d0 = g112Directory(join(home, 'g112-cold-none-d0'), [
    { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'COLD DEFAULT' },
  ]);
  const environments = g112EnvironmentStore({ 'g112-cold-none-default': [g112Resource(d0)] });
  const row = {
    id: 'g112-cold-none-ws',
    title: 'g112-cold-none-ws',
    defaultEnvironmentId: 'g112-cold-none-default',
    sessionIds: ['g112-cold-none-s'],
    getSessionHeaders() {
      return [{ id: 'g112-cold-none-s' }];
    },
  };
  const { route } = mount({
    workspaces: [row],
    environments,
    sessions: { get: () => undefined },
    sessionQuery: {
      async readSession(id) {
        return { session: { id }, events: [{ type: 'turn/start', data: {} }] };
      },
    },
  });
  const snapshot = json(await call(route, { url: `${SNAPSHOT_PATH}?session=g112-cold-none-s` }));
  assert.equal(
    snapshot.effective.sections.find((section) => section.name === CUSTOM_SECTION_NAME).text,
    'COLD DEFAULT',
    'with genuinely no record the default environment is the documented fallback',
  );
  assert.deepEqual(snapshot.layers.workspaceLayers.map((layer) => layer.root), [d0]);
});

test('g-112 BLOCK-2: an environment change or resource change reaches the next assembly via agent/inbox/claimed', async () => {
  const d0 = g112Directory(join(home, 'g112-turn-d0'), [
    { name: ALPHA, action: 'replace', text: 'DEFAULT ALPHA' },
  ]);
  const a0 = g112Directory(join(home, 'g112-turn-a0'), [
    { name: ALPHA, action: 'replace', text: 'ALT A0' },
  ]);
  const a1 = g112Directory(join(home, 'g112-turn-a1'), [
    { name: ALPHA, action: 'replace', text: 'ALT A1' },
  ]);
  const envResources = {
    'g112-turn-default': [g112Resource(d0)],
    'g112-turn-alt': [g112Resource(a0), g112Resource(a1)],
  };
  const environments = g112EnvironmentStore(envResources);
  let environmentId = null;
  const session = {
    surface: { systemNodes: [] },
    readonlyView() {
      return {
        getState(key) {
          if (key !== 'environment') return undefined;
          return { value: environmentId === null ? null : { id: environmentId }, meta: {} };
        },
        snapshotEvents() {
          return [];
        },
      };
    },
  };
  const row = {
    id: 'g112-turn-ws',
    title: 'g112-turn-ws',
    defaultEnvironmentId: 'g112-turn-default',
    sessionIds: ['g112-turn-s'],
  };
  const harness = mount({
    workspaces: [row],
    environments,
    sessions: { get: (id) => (id === 'g112-turn-s' ? session : undefined) },
  });
  const context = { agent: { id: 'g112-turn-s' }, scope: { g112: 'turn' } };
  const before = await harness.ctx.systemPrompt.assemble(context);
  assert.equal(before.sections.find((section) => section.name === ALPHA).text, 'DEFAULT ALPHA');

  // No /prompt-setting request: change only the session's environment, then
  // fire the event that precedes the very next step's assemble().
  environmentId = 'g112-turn-alt';
  harness.emit('agent/inbox/claimed', { agent: { id: 'g112-turn-s' }, message: {}, turn: 1 });
  const after = await harness.ctx.systemPrompt.assemble(context);
  assert.equal(
    after.sections.find((section) => section.name === ALPHA).text,
    'ALT A1',
    'the first assembly of the next turn sees the new environment layers',
  );

  // A resources change appends a new directory without any session event;
  // the same pre-assembly refresh notices it.
  const a2 = g112Directory(join(home, 'g112-turn-a2'), [
    { name: ALPHA, action: 'replace', text: 'ALT A2' },
  ]);
  envResources['g112-turn-alt'].push(g112Resource(a2));
  harness.emit('agent/inbox/claimed', { agent: { id: 'g112-turn-s' }, message: {}, turn: 2 });
  const afterResources = await harness.ctx.systemPrompt.assemble(context);
  assert.equal(afterResources.sections.find((section) => section.name === ALPHA).text, 'ALT A2');
});

// ───── g-112 verdict rework: notice root, performance guards, cache lifetime ─────

test('g-112 rework: a write in session A to an additional directory matches session B next assembly', async () => {
  const r0 = g112Directory(join(home, 'g112-notice-r0'), []);
  const r1 = g112Directory(join(home, 'g112-notice-r1'), []);
  const environments = g112EnvironmentStore({
    'g112-notice-env': [g112Resource(r0), g112Resource(r1)],
  });
  const row = {
    id: 'g112-notice-ws',
    title: 'g112-notice-ws',
    defaultEnvironmentId: 'g112-notice-env',
    sessionIds: ['g112-notice-a', 'g112-notice-b'],
  };
  const harness = mount({ workspaces: [row], environments });
  await establishConversation(harness, 'g112-notice-a');
  await establishConversation(harness, 'g112-notice-b');
  const put = await call(harness.route, {
    method: 'PUT',
    url: OVERRIDES_PATH,
    body: JSON.stringify({
      layer: 'workspace',
      session: 'g112-notice-a',
      dir: r1,
      section: { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'ADDITIONAL DIR PROMPT' },
    }),
  });
  assert.equal(put.statusCode, 200);
  // Session B never wrote anything: its only match is the directory root the
  // write carries in the shared workspace-root tier (the regression this pins).
  await harness.ctx.systemPrompt.assemble({
    agent: { id: 'g112-notice-b' },
    scope: { marker: 'g112-notice' },
  });
  const status = await readStatus(harness.route, 'g112-notice-b');
  assert.equal(status.record.notice?.kind, 'prompt-change');
  assert.equal(status.record.notice?.expected.layer, 'workspace');
});

test('g-112 rework: a turn-start refresh indexes session headers linearly, not per session', async () => {
  const sessionIds = Array.from({ length: 300 }, (_, index) => `g112-perf-s${index}`);
  let headerCalls = 0;
  const row = {
    id: 'g112-perf-ws',
    title: 'g112-perf-ws',
    sessionIds,
    getSessionHeaders() {
      headerCalls += 1;
      return sessionIds.map((id) => ({ id }));
    },
  };
  const harness = mount({ workspaces: [row] });
  headerCalls = 0;
  harness.emit('agent/inbox/claimed', {
    agent: { id: sessionIds[0] },
    message: {},
    turn: 1,
  });
  // The old lookup called getSessionHeaders() once per session (300 here);
  // the index + id union calls it a constant number of times per workspace.
  assert.ok(headerCalls <= 4, `header access should be linear (got ${headerCalls} calls for 300 sessions)`);
});

test('g-112 rework: a request hydrates only its own cold session; export hydrates every member', async () => {
  const ids = Array.from({ length: 12 }, (_, index) => `g112-only-cold-${index}`);
  const r0 = g112Directory(join(home, 'g112-only-cold-r0'), []);
  const r1 = g112Directory(join(home, 'g112-only-cold-r1'), []);
  const environments = g112EnvironmentStore({
    'g112-only-default': [g112Resource(r0)],
    'g112-only-alt': [g112Resource(r1)],
  });
  const row = {
    id: 'g112-only-ws',
    title: 'g112-only-ws',
    defaultEnvironmentId: 'g112-only-default',
    sessionIds: ids,
    getSessionHeaders() {
      return ids.map((id) => ({ id }));
    },
  };
  const reads = [];
  const sessionQuery = {
    async readSession(id) {
      reads.push(id);
      return { session: { id }, events: [{ type: 'environment/change', data: { id: 'g112-only-alt' } }] };
    },
  };
  const { route } = mount({ workspaces: [row], environments, sessionQuery });
  reads.length = 0;

  await call(route, { url: `${SNAPSHOT_PATH}?session=${ids[0]}` });
  assert.deepEqual(reads, [ids[0]], 'only the session named by the snapshot is read');
  await call(route, { url: `${OVERRIDES_PATH}?session=${ids[0]}` });
  assert.deepEqual(reads, [ids[0]], 'its hydrated record is cached for the next request');

  await call(route, { url: EXPORT_PATH });
  assert.deepEqual([...new Set(reads)].sort(), [...ids].sort(), 'export (a full-root entry) hydrates every cold member');
});

test('g-112 rework: session/disposed and member removal drop cached cold environment records', async () => {
  const ids = ['g112-cache-s-a', 'g112-cache-s-b'];
  const r0 = g112Directory(join(home, 'g112-cache-r0'), []);
  const r1 = g112Directory(join(home, 'g112-cache-r1'), []);
  const environments = g112EnvironmentStore({
    'g112-cache-default': [g112Resource(r0)],
    'g112-cache-alt': [g112Resource(r1)],
  });
  const row = {
    id: 'g112-cache-ws',
    title: 'g112-cache-ws',
    defaultEnvironmentId: 'g112-cache-default',
    sessionIds: ids,
    getSessionHeaders() {
      return ids.map((id) => ({ id }));
    },
  };
  const reads = [];
  const sessionQuery = {
    async readSession(id) {
      reads.push(id);
      return { session: { id }, events: [{ type: 'environment/change', data: { id: 'g112-cache-alt' } }] };
    },
  };
  const harness = mount({ workspaces: [row], environments, sessionQuery });
  reads.length = 0;

  await call(harness.route, { url: `${SNAPSHOT_PATH}?session=g112-cache-s-a` });
  assert.equal(reads.length, 1);
  await call(harness.route, { url: `${SNAPSHOT_PATH}?session=g112-cache-s-a` });
  assert.equal(reads.length, 1, 'the cached record is reused');

  harness.emit('session/disposed', { id: 'g112-cache-s-a' });
  await call(harness.route, { url: `${SNAPSHOT_PATH}?session=g112-cache-s-a` });
  assert.equal(reads.length, 2, 'session/disposed dropped the cached environment record');

  ids.splice(0, 1);
  await call(harness.route, { url: `${PING_PATH}?renderer=fallback` });
  ids.push('g112-cache-s-a');
  await call(harness.route, { url: `${SNAPSHOT_PATH}?session=g112-cache-s-a` });
  assert.equal(reads.length, 3, 'a member removed by the registry refresh is dropped as well');
});

test('g-112 rework: the live environment projection uses readonlyView.getState, not the old event readers', async () => {
  const d0 = g112Directory(join(home, 'g112-proj-d0'), [
    { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'PROJECTION DEFAULT' },
  ]);
  const alt = g112Directory(join(home, 'g112-proj-alt'), [
    { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'EVENT ONLY ALT' },
  ]);
  const environments = g112EnvironmentStore({
    'g112-proj-default': [g112Resource(d0)],
    'g112-proj-alt': [g112Resource(alt)],
  });
  let snapshotCalls = 0;
  let eventAtCalls = 0;
  const session = {
    surface: { systemNodes: [] },
    readonlyView() {
      return {
        getState(key) {
          if (key !== 'environment') return undefined;
          // A registered projection with no record. Under the new rule this is
          // authoritative: the deprecated event readers are not consulted.
          return { value: null, meta: {} };
        },
        snapshotEvents() {
          snapshotCalls += 1;
          return [{ type: 'environment/change', data: { id: 'g112-proj-alt' } }];
        },
        eventAt() {
          eventAtCalls += 1;
          return undefined;
        },
      };
    },
  };
  const row = {
    id: 'g112-proj-ws',
    title: 'g112-proj-ws',
    defaultEnvironmentId: 'g112-proj-default',
    sessionIds: ['g112-proj-s'],
  };
  const { route } = mount({
    workspaces: [row],
    environments,
    sessions: { get: (id) => (id === 'g112-proj-s' ? session : undefined) },
  });
  const snapshot = json(await call(route, { url: `${SNAPSHOT_PATH}?session=g112-proj-s` }));
  assert.equal(
    snapshot.effective.sections.find((section) => section.name === CUSTOM_SECTION_NAME).text,
    'PROJECTION DEFAULT',
    'a null projection state is authoritative, so the default environment is used',
  );
  assert.equal(snapshotCalls, 0, 'deprecated snapshotEvents() is not read on the projection path');
  assert.equal(eventAtCalls, 0, 'deprecated eventAt() is not read on the projection path');
});

test('g-112 rework: an unregistered environment projection key falls back to the last committed event', async () => {
  const d0 = g112Directory(join(home, 'g112-unreg-d0'), [
    { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'UNREG DEFAULT' },
  ]);
  const alt = g112Directory(join(home, 'g112-unreg-alt'), [
    { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'UNREG EVENT ALT' },
  ]);
  const environments = g112EnvironmentStore({
    'g112-unreg-default': [g112Resource(d0)],
    'g112-unreg-alt': [g112Resource(alt)],
  });
  let eventScans = 0;
  const session = {
    surface: { systemNodes: [] },
    readonlyView() {
      return {
        getState() {
          // The `environment` projection key is not registered in this profile.
          return undefined;
        },
        snapshotEvents() {
          eventScans += 1;
          return [{ type: 'environment/change', data: { id: 'g112-unreg-alt' } }];
        },
      };
    },
  };
  const row = {
    id: 'g112-unreg-ws',
    title: 'g112-unreg-ws',
    defaultEnvironmentId: 'g112-unreg-default',
    sessionIds: ['g112-unreg-s'],
  };
  const { route } = mount({
    workspaces: [row],
    environments,
    sessions: { get: (id) => (id === 'g112-unreg-s' ? session : undefined) },
  });
  const snapshot = json(await call(route, { url: `${SNAPSHOT_PATH}?session=g112-unreg-s` }));
  assert.equal(
    snapshot.effective.sections.find((section) => section.name === CUSTOM_SECTION_NAME).text,
    'UNREG EVENT ALT',
    'undefined means the key is not registered; the last committed event is still read',
  );
  assert.ok(eventScans > 0, 'the committed-event fallback ran');
  assert.deepEqual(snapshot.layers.workspaceLayers.map((layer) => layer.root), [alt]);
});

// ───── g-112 verdict F1: probe state is per invocation, not a mount singleton ─────

test('g-112 verdict F1: concurrent snapshots with different dirs each keep their own probe verdict', async () => {
  const r0 = g112Directory(join(home, 'g112-f1-r0'), [
    { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'F1 R0 TEXT' },
  ]);
  const r1 = g112Directory(join(home, 'g112-f1-r1'), [
    { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'F1 R1 TEXT' },
  ]);
  const environments = g112EnvironmentStore({ 'g112-f1-env': [g112Resource(r0), g112Resource(r1)] });
  const row = {
    id: 'g112-f1-ws',
    title: 'g112-f1-ws',
    defaultEnvironmentId: 'g112-f1-env',
    sessionIds: ['g112-f1-s'],
  };
  // Hold the first probe of each request inside assemble() until both requests
  // have armed it: exactly the overlap the real Web page creates after a save.
  let arrived = 0;
  let openGate;
  const gate = new Promise((resolve) => { openGate = resolve; });
  const harness = mount({
    workspaces: [row],
    environments,
    beforeDispatch: async () => {
      arrived += 1;
      if (arrived <= 2) {
        if (arrived === 2) openGate();
        await gate;
      }
    },
  });
  const [firstRes, secondRes] = await Promise.all([
    call(harness.route, { url: `${SNAPSHOT_PATH}?session=g112-f1-s` }),
    call(harness.route, { url: `${SNAPSHOT_PATH}?session=g112-f1-s&dir=${encodeURIComponent(r1)}` }),
  ]);
  assert.equal(firstRes.statusCode, 200);
  assert.equal(secondRes.statusCode, 200);
  const first = json(firstRes);
  const second = json(secondRes);
  for (const [label, snapshot] of [['main directory', first], ['additional directory', second]]) {
    assert.equal(snapshot.frozen, false, `${label}: concurrent snapshot is not frozen`);
    assert.equal(snapshot.probeCrossCheck, 'survived', `${label}: its own probe section survived`);
    assert.equal(snapshot.mounted, true, `${label}: both probes were observed`);
  }
  assert.equal(
    first.layers.workspace.path,
    join(r0, '.dsh-prompt-setting', 'overrides.json'),
    'the main-directory request keeps its own selected layer',
  );
  assert.equal(
    second.layers.workspace.path,
    join(r1, '.dsh-prompt-setting', 'overrides.json'),
    'the additional-directory request keeps its own selected layer',
  );
});

test('g-112 verdict F1: a real turn interleaved inside a probe cannot overwrite the probe observation', async () => {
  const agent = { id: 'g112-f1-turn-s' };
  const harness = mount({ agents: [agent] });
  let reached;
  const reachedProbe = new Promise((resolve) => { reached = resolve; });
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let paused = false;
  // Registered AFTER the plugin, so this is downstream of its assemble handler:
  // the probe has already recorded its start and is awaiting next() here.
  harness.ctx.on('system-prompt/assemble', async (assembly, context, next) => {
    const downstream = await next();
    if (!paused) {
      paused = true;
      reached();
      await gate;
    }
    return downstream;
  });
  const pending = call(harness.route, { url: `${SNAPSHOT_PATH}?session=g112-f1-turn-s` });
  await reachedProbe;
  const turn = await harness.ctx.systemPrompt.assemble({ agent, scope: agent });
  release();
  const response = await pending;
  assert.equal(response.statusCode, 200);
  const snapshot = json(response);
  assert.equal(snapshot.frozen, false, 'the turn inside the probe window is not a frozen verdict');
  assert.equal(snapshot.probeCrossCheck, 'survived');
  assert.equal(snapshot.mounted, true);
  assert.equal(
    turn.sections.some((section) => String(section.name).startsWith('__dsh-prompt-setting-probe__')),
    false,
    'the real turn never receives the probe section',
  );
});

test('g-112 verdict F1: a failed probe removes its slot and a later snapshot is clean', async () => {
  const harness = mount({ agents: [{ id: 'g112-f1-throw-s' }] });
  const warm = await call(harness.route, { url: PING_PATH });
  assert.equal(warm.statusCode, 200, 'the variable-table probe is warmed before the failing snapshot');
  const original = harness.ctx.systemPrompt.assemble;
  let failOnce = true;
  harness.ctx.systemPrompt.assemble = async (...args) => {
    if (failOnce) {
      failOnce = false;
      throw new Error('assemble exploded');
    }
    return original(...args);
  };
  const failed = await call(harness.route, { url: `${SNAPSHOT_PATH}?session=g112-f1-throw-s` });
  assert.equal(failed.statusCode, 503);
  assert.equal(json(failed).code, 'assemble-failed');
  const retried = json(await call(harness.route, { url: `${SNAPSHOT_PATH}?session=g112-f1-throw-s` }));
  assert.equal(retried.frozen, false, 'the failed snapshot left no dirty probe slot behind');
  assert.equal(retried.probeCrossCheck, 'survived');
  assert.equal(retried.mounted, true);
});

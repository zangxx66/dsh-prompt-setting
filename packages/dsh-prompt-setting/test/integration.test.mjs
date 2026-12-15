/**
 * E1-E4 control experiments, run against the REAL `@deepseek-ai/dsh-system-prompt`
 * and `@deepseek-ai/cordis` packages in a real Cordis context — not against a
 * double. Every conclusion published in CONTRACT.md §5 and in the snapshot's
 * `experiments` field is measured here.
 *
 * Resolution is best-effort on purpose: the packages live in the DSH global
 * install (a pnpm store this repository does not depend on), so a machine
 * without DSH skips this file instead of failing. `node --test` therefore stays
 * green everywhere, and on a machine that HAS DSH these tests must PASS, not
 * skip — a skip there is a missing-evidence bug, not a pass.
 *
 * Run: `node --test test/`
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import test, { afterEach, beforeEach } from 'node:test';

import { CUSTOM_SECTION_NAME } from '../index.js';
import { committedTextOf, foldSystemMessages } from '../core/committed.js';
import { hostNoticesFor } from '../core/host-locale.js';
import { expandPromptText, scanThrowingReference } from '../core/interpolate.js';
import { lintPromptText } from '../core/interpolate.js';

/** Directory names under `node_modules/.pnpm` that carry the Host peers we need. */
const ANCHOR_PACKAGES = ['@deepseek-ai+dsh-web-app@', '@deepseek-ai+dsh-base@'];

/**
 * List `node_modules` directories that may hold resolvable copies of the Host
 * packages: the obvious env-var anchors first, then the pnpm global store
 * (whose layout nests the store one or two levels under the global root).
 * @returns candidate absolute directory paths, most specific first.
 */
function candidateDirectories() {
  const directories = [];
  const push = (value) => {
    if (typeof value === 'string' && value.length > 0) directories.push(value);
  };
  push(process.env.DSH_INSTALL_ROOT);
  push(process.env.DSH_PROFILE_DIR);
  push(process.cwd());

  const bases = [];
  if (typeof process.env.PNPM_HOME === 'string' && process.env.PNPM_HOME.length > 0) {
    bases.push(join(process.env.PNPM_HOME, 'global'));
  }
  if (typeof process.env.DSH_HOME === 'string' && process.env.DSH_HOME.length > 0) {
    bases.push(join(process.env.DSH_HOME, 'profiles'));
  }
  bases.push(join(homedir(), '.local', 'share', 'pnpm', 'global'));

  for (const base of bases) {
    for (const entry of safeReaddir(base)) {
      const first = join(base, entry);
      push(join(first, 'node_modules'));
      for (const nested of safeReaddir(first)) {
        push(join(first, nested, 'node_modules'));
      }
    }
  }
  return directories;
}

/**
 * Read a directory, tolerating absence.
 * @param path - the directory.
 * @returns its entry names, or an empty list.
 */
function safeReaddir(path) {
  try {
    return readdirSync(path);
  } catch {
    return [];
  }
}

/**
 * Resolve one real Host package, directly or through the pnpm store's
 * peer-keyed package directories (where DSH's own bundle dependencies live).
 * @param name - the bare package specifier.
 * @returns an importable file URL, or null when it cannot be found.
 */
function resolveReal(name) {
  for (const directory of candidateDirectories()) {
    const anchors = [directory];
    const pnpm = join(directory, '.pnpm');
    for (const pkg of safeReaddir(pnpm)) {
      if (ANCHOR_PACKAGES.some((prefix) => pkg.startsWith(prefix))) {
        anchors.push(join(pnpm, pkg, 'node_modules'));
      }
    }
    for (const anchor of anchors) {
      try {
        return new URL(`file://${createRequire(join(anchor, '__dsh_resolve_anchor__.js')).resolve(name)}`).href;
      } catch {
        // Try the next anchor: a package can be installed per-profile or only
        // under one peer key.
      }
    }
  }
  return null;
}

const SYSTEM_PROMPT_URL = resolveReal('@deepseek-ai/dsh-system-prompt');
const CORDIS_URL = resolveReal('@deepseek-ai/cordis');
const SCOPE_URL = resolveReal('@deepseek-ai/dsh-scope');

const REAL_PACKAGES = SYSTEM_PROMPT_URL !== null && CORDIS_URL !== null;
const SKIP_REASON = REAL_PACKAGES
  ? false
  : 'the DSH global install was not found (set DSH_INSTALL_ROOT to point at it); E1-E4 need the real @deepseek-ai/dsh-system-prompt and @deepseek-ai/cordis packages';

/** Guard so a skipped suite says WHY, not just "skipped". */
const suite = { skip: SKIP_REASON };

/**
 * Boot a real Cordis context with the real system-prompt service.
 * @param sections - optional global sections to register through an injecting plugin.
 * @returns `{ctx, service}`.
 */
/**
 * A minimal `sessionProjections` service.
 *
 * 0.2.3's SystemPrompt injects it (`static inject = ['sessionProjections']`) and
 * registers its own admissions projection; without the service the plugin never
 * activates and `ctx.get('systemPrompt')` is undefined. These integration tests
 * exercise assembly/snapshot order, not the log fold, so a read-only empty state
 * is enough — every delivered-act test lives in the route/watch suites.
 * @returns the service double.
 */
function stubSessionProjections(stateOf = () => ({ sections: [], complete: false, needsRebuild: false })) {
  return {
    async register() {
      return {
        stateOf,
        readerFor: () => stateOf,
        async dispose() {},
      };
    },
  };
}

async function boot(sections = []) {
  const { Context } = await import(CORDIS_URL);
  const { default: SystemPrompt } = await import(SYSTEM_PROMPT_URL);
  const ctx = new Context();
  ctx.provide('sessionProjections', stubSessionProjections());
  await ctx.plugin(SystemPrompt);
  const service = ctx.get('systemPrompt', false);
  if (sections.length > 0) {
    await ctx.plugin({
      name: 'test-sections',
      inject: ['systemPrompt'],
      apply(scope) {
        for (const section of sections) scope.systemPrompt.section(section);
      },
    });
  }
  return { ctx, service };
}

/** The section names, in the order the assembly returned them. */
function names(assembly) {
  return assembly.sections.map((section) => section.name);
}

const CUSTOM = [
  { name: 'test:one', order: 100, text: 'ONE' },
  { name: 'test:two', order: 200, text: 'TWO' },
];

test('E1: assemble() with no argument is legal and returns the registered global sections in canonical order', suite, async () => {
  const { service } = await boot(CUSTOM);
  const assembly = await service.assemble();

  assert.deepEqual(names(assembly), [
    'harness:identity',
    'deployment:persona-prefix',
    'test:one',
    'test:two',
    'deployment:persona-suffix',
  ]);
  // The claim the whole snapshot rests on: sections arrive pre-sorted, and their
  // position IS the order — the entries carry no order field at all.
  assert.deepEqual(names(assembly), [...names(assembly)]);
  for (const section of assembly.sections) {
    // 0.2.3: every assembled section carries its numeric `order` (the sort key
    // the service applies after the waterfall). `complete` is only present on a
    // section that declared it.
    assert.deepEqual(Object.keys(section).sort(), ['name', 'order', 'text']);
    assert.equal(typeof section.order, 'number');
    assert.equal(Object.hasOwn(section, 'complete'), false);
  }
  assert.deepEqual(assembly.contexts, []);
  assert.deepEqual(assembly.tools, []);
  assert.deepEqual(assembly.variables, {});
  // And it is re-runnable: the order is stable across calls.
  assert.deepEqual(names(await service.assemble()), names(assembly));
});

test('E2: the assemble waterfall is outermost-first, next() resolves downstream, and the return value is authoritative', suite, async () => {
  const { ctx, service } = await boot([{ name: 'test:one', order: 100, text: 'ONE' }]);
  const trace = [];

  ctx.on('system-prompt/assemble', async (assembly, context, next) => {
    trace.push('outer:in');
    const downstream = await next();
    trace.push('outer:out');
    return { ...downstream, sections: downstream.sections.map((section) => (section.name === 'test:one' ? { ...section, text: 'FROM-OUTER' } : section)) };
  });
  ctx.on('system-prompt/assemble', (assembly, context, next) => {
    trace.push('inner:in');
    const downstream = next();
    trace.push('inner:out');
    return downstream;
  });

  const composed = await service.assemble();
  assert.deepEqual(trace, ['outer:in', 'inner:in', 'inner:out', 'outer:out']);
  assert.equal(composed.sections.find((section) => section.name === 'test:one').text, 'FROM-OUTER');

  // A listener that never calls next() vetoes everything registered after it.
  const vetoed = await boot([{ name: 'test:one', order: 100, text: 'ONE' }]);
  const calls = [];
  vetoed.ctx.on('system-prompt/assemble', (assembly) => {
    calls.push('first');
    return { ...assembly, sections: [{ name: 'VETO', text: 'VETO' }] };
  });
  vetoed.ctx.on('system-prompt/assemble', (assembly, context, next) => {
    calls.push('second');
    return next();
  });
  const vetoResult = await vetoed.service.assemble();
  assert.deepEqual(calls, ['first']);
  assert.deepEqual(names(vetoResult), ['VETO']);

  // The innermost listener's returned value is what the caller receives.
  const last = await boot([{ name: 'test:one', order: 100, text: 'ONE' }]);
  last.ctx.on('system-prompt/assemble', (assembly, context, next) => next());
  last.ctx.on('system-prompt/assemble', (assembly) => ({ ...assembly, sections: [{ name: 'LAST', text: 'LAST' }] }));
  assert.deepEqual(names(await last.service.assemble()), ['LAST']);
});

test('E3: a complete section replaces the WHOLE scope, reverting listener edits to its own text too', suite, async () => {
  const complete = { name: 'test:complete', order: 1000, text: 'COMPLETE-ORIGINAL', complete: true };
  const { ctx, service } = await boot([complete, { name: 'test:other', order: 2000, text: 'OTHER' }]);

  const preWaterfall = [];
  ctx.on('system-prompt/assemble', (assembly, context, next) => {
    preWaterfall.push(names(assembly));
    return next();
  });
  // Try to rewrite the complete section AND drop another one.
  ctx.on('system-prompt/assemble', (assembly) => ({
    ...assembly,
    sections: assembly.sections
      .map((section) => (section.name === 'test:complete' ? { ...section, text: 'HACKED' } : section))
      .filter((section) => section.name !== 'test:other'),
  }));

  const result = await service.assemble();
  assert.equal(preWaterfall.length, 1);
  assert.equal(preWaterfall[0].length > 1, true, 'the registered scope has several sections');
  // The listener loses for EVERY section, not just the complete one, and the
  // complete section comes back with its original registered text.
  assert.deepEqual(result.sections, [{ name: 'test:complete', order: 1000, text: 'COMPLETE-ORIGINAL', complete: true }]);

  // Contrast: with no complete section present, the same edit survives.
  const control = await boot([{ name: 'test:other', order: 2000, text: 'OTHER' }]);
  control.ctx.on('system-prompt/assemble', (assembly) => ({
    ...assembly,
    sections: assembly.sections.filter((section) => section.name !== 'test:other'),
  }));
  assert.equal(names(await control.service.assemble()).includes('test:other'), false);
});

test('E4: a scoped section shadows a global one, and a root listener DOES observe scoped dispatches', suite, async () => {
  const { Context } = await import(CORDIS_URL);
  const { default: SystemPrompt } = await import(SYSTEM_PROMPT_URL);
  const scopeUrl = SCOPE_URL ?? resolveReal('@deepseek-ai/dsh-scope');
  if (scopeUrl === null) return; // Covered by the file-level skip when DSH is absent.

  const { createScope, scopeOf } = await import(scopeUrl);
  const ctx = new Context();
  ctx.provide('sessionProjections', stubSessionProjections());
  await ctx.plugin(SystemPrompt);
  const service = ctx.get('systemPrompt', false);
  await ctx.plugin({
    name: 'global-sections',
    inject: ['systemPrompt'],
    apply(c) {
      c.systemPrompt.section({ name: 'test:global', order: 100, text: 'GLOBAL' });
      c.systemPrompt.section({ name: 'test:shared', order: 200, text: 'SHARED-GLOBAL' });
    },
  });

  const key = {};
  const scope = createScope(ctx, key);
  assert.equal(scopeOf(scope.ctx), key);
  await scope.ctx.plugin({
    name: 'scoped-sections',
    inject: ['systemPrompt'],
    apply(c) {
      c.systemPrompt.section({ name: 'test:shared', order: 200, text: 'SHARED-SCOPED' });
      c.systemPrompt.section({ name: 'test:scoped', order: 150, text: 'SCOPED-ONLY' });
    },
  });

  // The global view is unchanged by the scoped registrations.
  assert.deepEqual(names(await service.assemble()).includes('test:scoped'), false);
  assert.equal(
    (await service.assemble()).sections.find((section) => section.name === 'test:shared').text,
    'SHARED-GLOBAL',
  );

  // The scoped view shadows the same name and inherits the global entries.
  const scoped = await service.assemble({ scope: key });
  assert.equal(scoped.sections.find((section) => section.name === 'test:shared').text, 'SHARED-SCOPED');
  assert.equal(names(scoped).includes('test:scoped'), true);
  assert.equal(names(scoped).includes('test:global'), true);
  assert.ok(names(scoped).indexOf('test:scoped') < names(scoped).indexOf('test:shared'));

  // Dispatch: an untagged (root-registered) listener sees scoped dispatches,
  // which is the fact the snapshot's `mounted` flag and handler rely on.
  const observed = [];
  ctx.on('system-prompt/assemble', (assembly, context, next) => {
    observed.push(context?.scope === key ? 'scoped' : 'global');
    return next();
  });
  await service.assemble({ scope: key });
  await service.assemble();
  assert.deepEqual(observed, ['scoped', 'global']);

  await scope.dispose();
});

// ---------------------------------------------------------------------------
// The same experiments, but through THIS plugin's real routes and handler,
// mounted on a real Cordis context with the real systemPrompt service. This is
// what proves the snapshot's order and frozen verdict come from real assembly.
// ---------------------------------------------------------------------------

let home;
let previousHome;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'dsh-prompt-setting-integration-'));
  previousHome = process.env.DSH_HOME;
  process.env.DSH_HOME = home;
});

afterEach(() => {
  rmSync(home, { recursive: true, force: true });
  if (previousHome === undefined) delete process.env.DSH_HOME;
  else process.env.DSH_HOME = previousHome;
});

/**
 * Write the user layer's config file by hand — the escape hatch for a frozen
 * (non-reserved) override, which no route accepts since Revision 7. The next
 * handled request re-reads it, so no remount is needed.
 * @param overrides - the override list to write.
 */
function writeUserConfigFile(overrides) {
  const directory = join(home, 'prompt-setting');
  mkdirSync(directory, { recursive: true });
  writeFileSync(
    join(directory, 'overrides.json'),
    `${JSON.stringify({ version: 1, overrides }, null, 2)}\n`,
    'utf8',
  );
}

/**
 * Mount the real plugin on a real Cordis context with the real prompt service.
 * @param sections - global sections to register before the plugin mounts.
 * @param sections - global sections to register before the plugin mounts.
 * @param options.agents - Agent objects exposed through a fake `agents` service.
 * @param options.omitAgents - mount without an `agents` service.
 * @param options.settings - a `settings` service double (omitted = no service,
 *   which is how the "no locale source" fallback is exercised).
 * @param options.committed - the committed admission state the session
 *   projection stub reports, for tests that need a visible text change.
 * @param options.beforePlugin - awaited after the Host stub, before this plugin.
 * @param options.ignoreListenerOptions - mount onto a host that DROPS the
 *   options object passed to `ctx.on`, so `{prepend: true}` has no effect. This
 *   is the F2 degradation, and it is implemented on this plugin's own scope
 *   because patching the class would also rewire cordis's internal listeners.
 * @returns `{ctx, service, route, call}`.
 */
async function mountRealPlugin(sections = [], options = {}) {
  const { Context } = await import(CORDIS_URL);
  const { default: SystemPrompt } = await import(SYSTEM_PROMPT_URL);
  const plugin = await import('../index.js');

  const routes = [];
  const ctx = new Context();
  ctx.provide(
    'sessionProjections',
    stubSessionProjections(options.committed === undefined ? undefined : () => options.committed),
  );
  await ctx.plugin(SystemPrompt);
  const agents = new Map((options.agents ?? []).map((agent) => [agent.id, agent]));
  await ctx.plugin({
    name: 'host-stub',
    apply(c) {
      c.provide('webServer', {
        register(route) {
          routes.push(route);
          return () => {};
        },
      });
      c.provide('connection', { admit: () => ({ peer: { id: 'test-peer' } }) });
      if (options.settings !== undefined) c.provide('settings', options.settings);
      if (options.omitAgents !== true) {
        c.provide('agents', { get: (id) => agents.get(id) });
      }
    },
  });
  if (sections.length > 0) {
    await ctx.plugin({
      name: 'test-sections',
      inject: ['systemPrompt'],
      apply(scope) {
        for (const section of sections) scope.systemPrompt.section(section);
      },
    });
  }
  if (typeof options.beforePlugin === 'function') await options.beforePlugin(ctx);
  const applyPlugin = options.ignoreListenerOptions === true
    ? (scope) => {
      const originalOn = scope.on;
      Object.defineProperty(scope, 'on', {
        value: (name, callback) => originalOn.call(scope, name, callback),
        configurable: true,
        writable: true,
      });
      return plugin.apply(scope);
    }
    : plugin.apply;
  const pluginFiber = await ctx.plugin({ name: 'dsh-prompt-setting', inject: plugin.inject, apply: applyPlugin });

  const service = ctx.get('systemPrompt', false);
  assert.equal(routes.length, 1);
  const route = routes[0];
  const call = async ({ method = 'GET', url = '/prompt-setting/snapshot', body } = {}) => {
    const res = {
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
    const chunks = body === undefined ? [] : [Buffer.from(body)];
    const req = {
      method,
      url,
      headers: {},
      destroy() {},
      async *[Symbol.asyncIterator]() {
        for (const chunk of chunks) yield chunk;
      },
    };
    await route.handler(req, res);
    return { status: res.statusCode, payload: JSON.parse(res.body) };
  };
  return { ctx, service, route, call, pluginFiber };
}

test('integration: the snapshot order matches the real assembly, section for section', suite, async () => {
  const { service, call } = await mountRealPlugin(CUSTOM);
  const assembly = await service.assemble();
  const snapshot = await call({});

  assert.equal(snapshot.status, 200);
  assert.equal(snapshot.payload.mounted, true);
  assert.deepEqual(snapshot.payload.base.sections.map((section) => section.name), names(assembly));
  // Revision 7 adds one section to both views: the plugin's own registration,
  // sorted last by its order (1000000 > every shipped order).
  assert.equal(snapshot.payload.base.sections.at(-1).name, CUSTOM_SECTION_NAME);
  assert.deepEqual(
    snapshot.payload.base.sections.map((section) => section.index),
    names(assembly).map((_, index) => index),
  );
  assert.deepEqual(
    snapshot.payload.base.sections.map((section) => section.text),
    assembly.sections.map((section) => section.text),
  );
  assert.equal(snapshot.payload.rendered, assembly.sections.map((section) => section.text).filter((text) => text.length > 0).join('\n\n'));
  assert.equal(snapshot.payload.frozen, false);
  // `complete: false` is proven by the surviving probe section.
  assert.deepEqual(snapshot.payload.base.sections.map((section) => section.complete), names(assembly).map(() => false));
});

test('integration: a real complete section is reported as frozen through the real routes', suite, async () => {
  const { ctx, call } = await mountRealPlugin([
    ...CUSTOM,
    { name: 'test:complete', order: 5000, text: 'LOCKED', complete: true },
  ]);
  // The override on the complete section itself can only be a pre-Revision-7
  // one, so it is seeded the way the escape hatch documents: a hand edit of the
  // layer's file. The narrowed route below then writes the reserved section into
  // the same layer, which is what proves the two coexist.
  writeUserConfigFile([{ name: 'test:complete', action: 'replace', text: 'DISCARDED' }]);
  const put = await call({
    method: 'PUT',
    url: '/prompt-setting/overrides',
    body: JSON.stringify({ layer: 'user', section: { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'MINE' } }),
  });
  assert.equal(put.status, 200);
  assert.deepEqual(put.payload.saved, { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'MINE', layer: 'user' });

  const snapshot = await call({ url: '/prompt-setting/snapshot' });
  assert.equal(snapshot.status, 200);
  assert.equal(snapshot.payload.mounted, true);
  assert.equal(snapshot.payload.frozen, true);
  assert.equal(snapshot.payload.frozenSection, 'test:complete');
  assert.match(snapshot.payload.frozenReason, /single complete section "test:complete"/);
  assert.equal(snapshot.payload.rendered, 'LOCKED');
  assert.equal(snapshot.payload.effective.sections.every((section) => section.overridable === false), true);
  assert.equal(snapshot.payload.base.sections.length, 7, 'five fixture sections + the complete one + ours');
  assert.equal(
    snapshot.payload.base.sections.find((section) => section.name === 'test:complete').complete,
    true,
  );
  // The discarded override is reported explicitly, never silently.
  const locked = snapshot.payload.effective.sections.find((section) => section.name === 'test:complete');
  assert.deepEqual([locked.text, locked.applied, locked.action, locked.overrideLayer], [
    'LOCKED', false, 'replace', 'user',
  ]);
  assert.match(locked.reason, /complete section/);
  // … and so is the reserved section the freeze threw away whole: the collapse
  // keeps one section, so the user's text never reaches the prompt. That is the
  // documented degradation (§15.4) and it must be visible, not silent.
  const mine = snapshot.payload.effective.sections.find((section) => section.name === CUSTOM_SECTION_NAME);
  assert.deepEqual([mine.applied, mine.action, mine.overrideLayer], [false, 'replace', 'user']);
  assert.match(mine.reason, /removed from the assembled result/);
  assert.equal(ctx.get('systemPrompt', false).name, 'systemPrompt');

  // The override file itself is durable, so a fresh mount reproduces the verdict.
  const remounted = await mountRealPlugin([
    ...CUSTOM,
    { name: 'test:complete', order: 5000, text: 'LOCKED', complete: true },
  ]);
  const again = await remounted.call({ url: '/prompt-setting/snapshot' });
  assert.equal(again.payload.frozen, true);
  assert.equal(again.payload.frozenSection, 'test:complete');
});

test('integration: PROBE_SCOPE resolves exactly the unscoped view, so the base view is unchanged', suite, async () => {
  const plugin = await import('../index.js');
  const { service } = await mountRealPlugin(CUSTOM);
  const unscoped = await service.assemble();
  const privateScoped = await service.assemble({ scope: plugin.PROBE_SCOPE });
  // A private object with no scoped registrations resolves the global sections,
  // which is what lets the probe be scope-keyed without changing `base`.
  assert.deepEqual(names(privateScoped), names(unscoped));
  assert.deepEqual(
    privateScoped.sections.map((section) => section.text),
    unscoped.sections.map((section) => section.text),
  );
  // And it is genuinely private: it carries no layer of its own.
  assert.equal(Object.keys(plugin.PROBE_SCOPE).length, 0);
});

test('integration D1: a complete section in a PRESET scope freezes its sessions, but not the global view', suite, async () => {
  const scopeUrl = SCOPE_URL ?? resolveReal('@deepseek-ai/dsh-scope');
  if (scopeUrl === null) return;
  const { createScope } = await import(scopeUrl);

  // The real liangshen shape: a preset registers `{complete: true}` on its own
  // standing scope, and each session's agent scope is composed UNDER it.
  const presetKey = {};
  const agent = { id: 'locked-session' };
  const { call } = await mountRealPlugin(
    [{ name: 'test:global', order: 100, text: 'GLOBAL' }],
    {
      agents: [agent],
      beforePlugin: async (ctx) => {
        const preset = createScope(ctx, presetKey);
        await preset.ctx.plugin({
          name: 'preset-persona',
          inject: ['systemPrompt'],
          apply(c) {
            c.systemPrompt.section({ name: 'preset:locked', order: 500, text: 'LOCKED BODY', complete: true });
          },
        });
        const session = createScope(ctx, agent, { parent: presetKey });
        await session.ctx.plugin({
          name: 'session-sections',
          inject: ['systemPrompt'],
          apply(c) {
            c.systemPrompt.section({ name: 'session:own', order: 600, text: 'SESSION BODY' });
          },
        });
      },
    },
  );

  // Under the session's own scope, the inherited complete section freezes it.
  const session = await call({ url: '/prompt-setting/snapshot?session=locked-session' });
  assert.equal(session.status, 200);
  assert.equal(session.payload.frozenScope, 'session');
  assert.equal(session.payload.frozen, true);
  assert.equal(session.payload.frozenSection, 'preset:locked');
  assert.match(session.payload.frozenReason, /single complete section "preset:locked"/);
  assert.equal(session.payload.rendered, 'LOCKED BODY');
  assert.equal(session.payload.base.sections.some((section) => section.name === 'session:own'), true);
  assert.equal(session.payload.effective.sections.every((section) => section.overridable === false), true);

  // The global view is NOT frozen: probing globally would have reported
  // `frozen: false, overridable: true` for a scope no edit can change.
  const global = await call({ url: '/prompt-setting/snapshot' });
  assert.equal(global.payload.frozenScope, 'global');
  assert.equal(global.payload.frozen, false);
  assert.equal(global.payload.rendered.includes('LOCKED BODY'), false);
  assert.equal(global.payload.base.sections.some((section) => section.name === 'preset:locked'), false);
  assert.equal(global.payload.effective.sections.every((section) => section.overridable === true), true);
});

test('integration D1: an inactive session reports frozenScope "global" with a reason, never a silent guess', suite, async () => {
  const { call } = await mountRealPlugin([{ name: 'test:global', order: 100, text: 'GLOBAL' }], { agents: [] });
  const payload = await call({ url: '/prompt-setting/snapshot?session=not-running' });
  assert.equal(payload.status, 200);
  assert.equal(payload.payload.frozenScope, 'global');
  assert.equal(payload.payload.frozen, false);
  assert.match(payload.payload.frozenScopeReason, /no active agent/);
});

test('integration D2: a concurrent unscoped assembly during a snapshot is never handed the probe section', suite, async () => {
  let nested = null;
  let armed = false;
  let service = null;
  const mounted = await mountRealPlugin([{ name: 'test:global', order: 100, text: 'GLOBAL' }], {
    // `assemble()` reaches the last await only after dispatching the waterfall,
    // so wrapping the service is how this test creates the concurrency window
    // without touching the plugin.
    beforePlugin: async (ctx) => {
      service = ctx.get('systemPrompt', false);
      const original = service.assemble.bind(service);
      service.assemble = async (...args) => {
        if (!armed) {
          armed = true;
          nested = await original();
        }
        return original(...args);
      };
    },
  });
  const snapshot = await mounted.call({ url: '/prompt-setting/snapshot' });

  assert.notEqual(nested, null, 'the concurrent assembly must actually have run');
  assert.deepEqual(names(nested), ['harness:identity', 'deployment:persona-prefix', 'test:global', 'deployment:persona-suffix', CUSTOM_SECTION_NAME]);
  assert.equal(snapshot.payload.mounted, true);
  assert.equal(snapshot.payload.frozen, false);
  assert.equal(service !== null, true);
});

test('integration F1: a real third-party assemble listener that appends a section does not freeze the scope', suite, async () => {
  // Reproduces the live machine exactly: dsh-expression appends a companion
  // section in its own listener. The scope has no complete section, so the
  // snapshot must report frozen:false and leave every section editable.
  const mounted = await mountRealPlugin([{ name: 'test:global', order: 100, text: 'GLOBAL' }], {
    beforePlugin: async (ctx) => {
      // Registered BEFORE this plugin, i.e. outermost: it transforms the result
      // this plugin returns, which is the harshest ordering.
      // It calls next() like any well-behaved listener — one that does not
      // would veto this plugin entirely (measured in E2).
      ctx.on('system-prompt/assemble', async (assembly, context, next) => {
        const downstream = await next();
        return { ...downstream, sections: [...downstream.sections, { name: 'dsh-expression:companion', text: 'COMPANION' }] };
      });
    },
  });
  const snapshot = await mounted.call({ url: '/prompt-setting/snapshot' });

  assert.equal(snapshot.status, 200);
  assert.equal(snapshot.payload.mounted, true);
  assert.equal(snapshot.payload.frozen, false);
  assert.equal(snapshot.payload.frozenSection, null);
  assert.equal(snapshot.payload.frozenReason, null);
  assert.equal(snapshot.payload.renderedResolved, true);

  const registered = snapshot.payload.effective.sections.filter((section) => section.origin === 'registered');
  assert.equal(registered.length, snapshot.payload.base.sections.length);
  assert.equal(registered.every((section) => section.overridable === true), true);
  assert.equal(registered.every((section) => section.reason === null), true);

  const companion = snapshot.payload.effective.sections.find((section) => section.name === 'dsh-expression:companion');
  assert.deepEqual([companion.origin, companion.overridable, companion.overrideLayer], ['downstream-added', true, null]);
  assert.equal(snapshot.payload.base.sections.some((section) => section.name === 'dsh-expression:companion'), false);
  assert.match(snapshot.payload.rendered, /COMPANION/);

  // A real complete section must STILL be caught — the fix must not have made
  // the detector blind.
  const frozenMount = await mountRealPlugin([
    { name: 'test:global', order: 100, text: 'GLOBAL' },
    { name: 'preset:locked', order: 500, text: 'LOCKED', complete: true },
  ], {
    beforePlugin: async (ctx) => {
      // It calls next() like any well-behaved listener — one that does not
      // would veto this plugin entirely (measured in E2).
      ctx.on('system-prompt/assemble', async (assembly, context, next) => {
        const downstream = await next();
        return { ...downstream, sections: [...downstream.sections, { name: 'dsh-expression:companion', text: 'COMPANION' }] };
      });
    },
  });
  const frozenSnapshot = await frozenMount.call({ url: '/prompt-setting/snapshot' });
  assert.equal(frozenSnapshot.payload.frozen, true);
  assert.equal(frozenSnapshot.payload.frozenSection, 'preset:locked');
  assert.match(frozenSnapshot.payload.frozenReason, /single complete section "preset:locked"/);
  assert.equal(frozenSnapshot.payload.effective.sections.every((section) => section.overridable === false), true);
});

test('integration F2: a session-scope probe resolves agent-dependent variables; the global probe cannot', suite, async () => {
  // Answers the review question empirically: the probe context for a session
  // carries `{agent, scope: agent}`, so an agent-scoped variable provider IS
  // evaluated; the global probe has no agent and cannot resolve it.
  const agent = { id: 'var-session' };
  const { call } = await mountRealPlugin([], {
    agents: [agent],
    beforePlugin: async (ctx) => {
      await ctx.plugin({
        name: 'agent-variables',
        inject: ['systemPrompt'],
        apply(c) {
          c.systemPrompt.variable('model', (context) => (context?.agent === undefined ? undefined : 'deepseek-flash'));
          c.systemPrompt.section({ name: 'agent:identity', order: 100, text: 'powered by the {{model}} model' });
        },
      });
    },
  });

  // ANSWER to the review question: YES. A session-scope probe passes
  // `{agent, scope: agent}`, so an agent-scoped variable provider IS evaluated
  // and the value is resolved. (`harness:identity` is the service's own section,
  // which is why the rendered text is not only our section.)
  const session = await call({ url: '/prompt-setting/snapshot?session=var-session' });
  assert.equal(session.payload.frozenScope, 'session');
  assert.equal(session.payload.renderedResolved, true);
  assert.deepEqual(session.payload.unresolvedVariables, []);
  assert.match(session.payload.rendered, /powered by the deepseek-flash model$/);
  assert.equal(session.payload.rendered.includes('{{model}}'), false);

  // Without a session there is no agent, the provider returns undefined, and the
  // value must be reported rather than rendered as a bare `undefined`.
  const global = await call({ url: '/prompt-setting/snapshot' });
  assert.equal(global.payload.frozenScope, 'global');
  assert.equal(global.payload.renderedResolved, false);
  assert.deepEqual(global.payload.unresolvedVariables, ['model']);
  assert.equal(global.payload.rendered.includes('undefined'), false);
  assert.match(global.payload.rendered, /powered by the \{\{model\}\} model$/);
});

// ---------------------------------------------------------------------------
// Revision 7: the plugin's own prompt section, measured against the REAL
// shipped renderer. These are the assertions that need the actual
// `@deepseek-ai/dsh-system-prompt` — an offline double would prove nothing
// about byte-for-byte text and about `interpolate: false`.
// ---------------------------------------------------------------------------

test('integration R7: the plugin registers one reserved section, and disposing the mount removes it', suite, async () => {
  const { Context } = await import(CORDIS_URL);
  const { default: SystemPrompt } = await import(SYSTEM_PROMPT_URL);
  const plugin = await import('../index.js');

  const ctx = new Context();
  ctx.provide('sessionProjections', stubSessionProjections());
  await ctx.plugin(SystemPrompt);
  await ctx.plugin({
    name: 'host-stub',
    apply(c) {
      c.provide('webServer', { register: () => () => {} });
      c.provide('connection', { admit: () => ({ peer: { id: 'test-peer' } }) });
    },
  });
  const service = ctx.get('systemPrompt', false);

  const before = await service.assemble();
  assert.equal(
    before.sections.some((section) => section.name === CUSTOM_SECTION_NAME),
    false,
    'nothing is registered before the plugin mounts',
  );

  const fiber = ctx.plugin({ name: 'dsh-prompt-setting', inject: plugin.inject, apply: plugin.apply });
  await fiber;

  const mounted = await service.assemble();
  const section = mounted.sections.find((entry) => entry.name === CUSTOM_SECTION_NAME);
  assert.ok(section, 'the plugin registered its section');
  assert.equal(section.text, '', 'registered empty: an unconfigured install contributes nothing');
  assert.equal(section.interpolate, false, 'and never interpolates user text');
  // 0.2.3 carries the numeric `order`; lastness is order's promise alone (the
  // g-017 keeper is gone). Our 1000000 is past every shipped section.
  assert.equal(section.order, 1000000);
  assert.equal(mounted.sections.at(-1).name, CUSTOM_SECTION_NAME);

  // Disposing the mount must leave no residual registration, or the next mount
  // would collide with the name it already owns.
  await fiber.dispose();
  const after = await service.assemble();
  assert.equal(
    after.sections.some((entry) => entry.name === CUSTOM_SECTION_NAME),
    false,
    'the registration went with the mount',
  );
  assert.deepEqual(names(after), names(before), 'and the assembly is exactly what it was');
});

test('integration R7: with nothing configured the real rendered prompt is byte-identical to no plugin at all', suite, async () => {
  const { renderPrompt } = await import(SYSTEM_PROMPT_URL);
  // The baseline is a real context with the same fixture sections but WITHOUT
  // this plugin mounted, so the comparison is against a genuinely different mount.
  const baseline = await boot(CUSTOM);
  const mounted = await mountRealPlugin(CUSTOM);

  const baselineAssembly = await baseline.service.assemble();
  const mountedAssembly = await mounted.service.assemble();
  const without = baselineAssembly.sections;
  const with_ = mountedAssembly.sections;
  assert.equal(with_.length, without.length + 1, 'the only difference is our empty section');
  assert.equal(names(mountedAssembly).slice(0, without.length).join(','), names(baselineAssembly).join(','));
  assert.equal(with_.at(-1).name, CUSTOM_SECTION_NAME);

  const baselinePrompt = renderPrompt(baselineAssembly);
  const mountedPrompt = renderPrompt(mountedAssembly);
  assert.ok(baselinePrompt.length > 0, 'the baseline is a real prompt, not an empty string');
  assert.equal(mountedPrompt, baselinePrompt, 'the empty section contributes zero bytes');
  assert.equal(renderPrompt({ sections: without, variables: {} }), baselinePrompt, 'and the renderer is deterministic');
});

test('integration R7: a reserved replace lands LAST, byte for byte, in the real rendered prompt', suite, async () => {
  const { renderPrompt } = await import(SYSTEM_PROMPT_URL);
  const { service, call } = await mountRealPlugin(CUSTOM);
  // Deliberately awkward text: a trailing newline, tabs, double spaces and CRLF,
  // so "byte for byte" is a real claim rather than a trimmed one.
  const text = 'MY OWN PROMPT\n\tindented  line\r\n\ntrailing  \n';
  const put = await call({
    method: 'PUT',
    url: '/prompt-setting/overrides',
    body: JSON.stringify({ layer: 'user', section: { name: CUSTOM_SECTION_NAME, action: 'replace', text } }),
  });
  assert.equal(put.status, 200);

  const assembly = await service.assemble();
  const last = assembly.sections.at(-1);
  assert.equal(last.name, CUSTOM_SECTION_NAME);
  assert.equal(last.text, text, 'byte for byte, whitespace included');
  assert.equal(last.interpolate, false, 'the flag survived the transform');
  assert.equal(Buffer.from(last.text, 'utf8').equals(Buffer.from(text, 'utf8')), true);

  const prompt = renderPrompt(assembly);
  // 0.2.3 trims each rendered section before joining; the byte claim is about the
  // text the plugin returned (asserted above), and the position is order's.
  assert.equal(prompt.endsWith(`\n\n${text.trim()}`), true, 'the user text is what the model reads last');
  assert.equal(prompt.includes('MY OWN PROMPT'), true);

  // Removing it restores the unconfigured prompt exactly: the empty section
  // cannot leave a trace behind.
  const deleted = await call({
    method: 'DELETE',
    url: `/prompt-setting/overrides?layer=user&name=${encodeURIComponent(CUSTOM_SECTION_NAME)}`,
  });
  assert.equal(deleted.status, 200);
  const cleared = renderPrompt(await service.assemble());
  assert.equal(cleared.includes('MY OWN PROMPT'), false);
  assert.equal(cleared, renderPrompt(await (await boot(CUSTOM)).service.assemble()));
});

test('integration R7: an unknown {{reference}} in user text is never interpolated and never throws', suite, async () => {
  const { renderPrompt } = await import(SYSTEM_PROMPT_URL);
  const { service, call } = await mountRealPlugin(CUSTOM);
  // Three shapes: an unknown (but well-formed) name, a malformed name, and a
  // lone `{{`. The shipped renderer throws on the first two and treats the
  // third as prose — in a section that interpolates.
  const text = 'keep {{not_registered}} and {{NotValid}} and {{ lone\nand a real {{}} pair';
  const put = await call({
    method: 'PUT',
    url: '/prompt-setting/overrides',
    body: JSON.stringify({ layer: 'user', section: { name: CUSTOM_SECTION_NAME, action: 'replace', text } }),
  });
  assert.equal(put.status, 200);

  const assembly = await service.assemble();
  let prompt = null;
  assert.doesNotThrow(() => {
    prompt = renderPrompt(assembly);
  }, 'the real pre-step must not fail because of user text');
  assert.equal(prompt.endsWith(`\n\n${text}`), true, 'the text is handed back untouched');

  // The control that makes the requirement concrete: the same text in a section
  // that DOES interpolate takes the whole render down.
  assert.throws(
    () => renderPrompt({ sections: [{ name: 'control', text: 'keep {{not_registered}}' }], variables: {} }),
    /unknown prompt variable/,
  );
  assert.throws(
    () => renderPrompt({ sections: [{ name: 'control', text: 'keep {{NotValid}}' }], variables: {} }),
    /malformed prompt variable/,
  );
});

// ---------------------------------------------------------------------------
// g-025: the consequence of an unresolved reference is graded by its section,
// measured against the REAL renderer. The legal cases must agree byte for byte;
// the illegal ones must differ in exactly the documented way — the real
// renderer throws, the read-only snapshot keeps the braces and says which kind
// of section carried them.
// ---------------------------------------------------------------------------

test('integration g-025: renderSections matches the real renderPrompt byte for byte on legal input', suite, async () => {
  const { renderPrompt } = await import(SYSTEM_PROMPT_URL);
  const { renderSections } = await import('../core/overrides.js');
  // Substitution, a lone `{{` treated as prose, and a section with
  // interpolation off — the three legal shapes, in one assembly.
  const sections = [
    { name: 'a', text: 'powered by the {{model}} model in {{cwd}}' },
    { name: 'b', text: 'a lone {{ is prose' },
    { name: 'c', text: 'reserved {{model}} stays', interpolate: false },
  ];
  const variables = { model: 'deepseek-flash', cwd: '/repo' };
  const ours = renderSections(sections, variables);
  assert.equal(ours.text, renderPrompt({ sections, variables }), 'same bytes as the real renderer');
  assert.equal(ours.resolved, true);
  assert.deepEqual(ours.unresolved, []);
  assert.deepEqual(ours.literal, [], 'a resolvable reference in a literal section is not unresolved');
  // And the same holds when every section is empty: both render ''.
  assert.equal(renderSections([{ name: 'e', text: '' }], {}).text, renderPrompt({ sections: [{ name: 'e', text: '' }], variables: {} }));
});

test('integration g-025: an unresolved reference in an interpolating section throws for real, and is graded throwing', suite, async () => {
  const { renderPrompt } = await import(SYSTEM_PROMPT_URL);
  const { renderSections } = await import('../core/overrides.js');
  const variables = { model: 'deepseek-flash' };

  // `undefined` value, unknown name, malformed name: all three take the real
  // render down, and all three must be reported as throwing references.
  const cases = [
    { name: 'undefined-value', text: 'powered by the {{cwd}} model', vars: { ...variables, cwd: undefined }, expected: 'cwd' },
    { name: 'unknown-name', text: 'keep {{not_registered}}', vars: { ...variables }, expected: 'not_registered' },
    { name: 'malformed-name', text: 'keep {{Upper}}', vars: { ...variables }, expected: 'Upper' },
  ];
  for (const item of cases) {
    const sections = [{ name: item.name, text: item.text }];
    assert.throws(
      () => renderPrompt({ sections, variables: item.vars }),
      /prompt variable/,
      `the real renderer must throw for ${item.name}`,
    );
    const ours = renderSections(sections, item.vars);
    assert.equal(ours.text, item.text, `${item.name}: the braces stay literal`);
    assert.equal(ours.text.includes('undefined'), false, `${item.name}: never a bare undefined`);
    assert.deepEqual(ours.unresolved, [item.expected], `${item.name}: graded as throwing`);
    assert.deepEqual(ours.literal, []);
    assert.equal(ours.resolved, false);
  }
});

test('integration g-025: the same unresolved reference in a non-interpolated section cannot throw, and is graded literal', suite, async () => {
  const { renderPrompt } = await import(SYSTEM_PROMPT_URL);
  const { renderSections } = await import('../core/overrides.js');
  const sections = [{ name: 'reserved', text: 'keep {{not_registered}} and {{Upper}}', interpolate: false }];
  const variables = { model: 'deepseek-flash' };
  // The real renderer hands the section through untouched: no reference in it is
  // ever looked up, so an unknown or malformed name is harmless there.
  const real = renderPrompt({ sections, variables });
  assert.equal(real, 'keep {{not_registered}} and {{Upper}}', 'the real prompt IS the literal text');
  const ours = renderSections(sections, variables);
  assert.equal(ours.text, real);
  assert.equal(ours.resolved, true, 'nothing here can take the real assembly down');
  assert.deepEqual(ours.unresolved, [], 'so nothing is a fault');
  assert.deepEqual(ours.literal, ['Upper', 'not_registered'], 'but they are named as literal placeholders');
  // The control that makes the grading meaningful: the same bytes in an
  // interpolating section throw.
  assert.throws(() => renderPrompt({ sections: [{ name: 'control', text: sections[0].text }], variables }), /prompt variable/);
});

// ---------------------------------------------------------------------------
// Revision 8: the outermost listener that keeps the reserved section last.
//
// These run against the real service and the real renderer, because the claim
// they measure — "the last thing in the prompt the model reads is the user's
// text, even when a listener registered before this plugin appends its own
// section" — is a claim about the ORDER the real waterfall hands back, and
// about the real `renderPrompt`'s bytes. A double would prove neither.
// ---------------------------------------------------------------------------

/** The section the live `dsh-expression` listener appends. */
const COMPANION_SECTION = { name: 'dsh-expression:companion', order: 2000000, text: 'COMPANION' };

/**
 * Register the live machine's other plugin, faithfully: a listener that is
 * registered **before** this plugin (so it is outer to the override listener),
 * calls `next()` like a well-behaved listener, and appends its own section once
 * `next()` has returned. `dsh-expression` does exactly this with
 * `dsh-expression:companion`, which is what puts a third party's text after
 * 「我的 Prompt」 and is why Revision 8 exists.
 *
 * What this listener returns is recorded, so a test can compare references and
 * tell "the keeper moved something" from "the keeper returned this by identity".
 * @param ctx - a real Cordis context.
 * @param sink - an object the returned objects are recorded on.
 * @returns the `sink`.
 */
function appendCompanion(ctx, sink = {}) {
  ctx.on('system-prompt/assemble', async (assembly, context, next) => {
    const downstream = await next();
    sink.downstream = downstream;
    sink.appended = { ...downstream, sections: [...downstream.sections, COMPANION_SECTION] };
    return sink.appended;
  });
  return sink;
}

/**
 * Register an observer that sits **outside** the keeper, which is the only way
 * to hold the value the keeper returned: `prepend` puts it in front of a
 * listener that is itself prepended, and registering after the mount is what
 * makes that possible (the residual boundary CONTRACT §15.10 records).
 * @param ctx - the context the plugin was mounted on.
 * @param seen - a one-element array the observed value is written into.
 */
function observeOutermost(ctx, seen) {
  ctx.on('system-prompt/assemble', async (assembly, context, next) => {
    seen[0] = await next();
    return seen[0];
  }, { prepend: true });
}

test('integration R8: order alone decides lastness — an outer appender with a larger order ends the prompt, and nothing is moved', suite, async () => {
  const { renderPrompt } = await import(SYSTEM_PROMPT_URL);
  // The no-plugin baseline, with the SAME appender registered, so the byte
  // comparison below is against a genuinely different mount.
  const baseline = await boot(CUSTOM);
  appendCompanion(baseline.ctx);
  const baselinePrompt = renderPrompt(await baseline.service.assemble());

  const text = 'MY OWN PROMPT\n\tindented  line\r\n\ntrailing  \n';
  const mounted = await mountRealPlugin(CUSTOM, {
    beforePlugin: async (ctx) => appendCompanion(ctx, {}),
  });
  const put = await mounted.call({
    method: 'PUT',
    url: '/prompt-setting/overrides',
    body: JSON.stringify({ layer: 'user', section: { name: CUSTOM_SECTION_NAME, action: 'replace', text } }),
  });
  assert.equal(put.status, 200);

  const assembly = await mounted.service.assemble();
  // 0.2.3 sorts the waterfall result by `order` AFTER the waterfall; the g-017
  // keeper was removed because a move would be undone. Lastness is the order
  // value alone: our 1000000 sorts before the companion's 2000000.
  assert.deepEqual(names(assembly), [
    'harness:identity',
    'deployment:persona-prefix',
    'test:one',
    'test:two',
    'deployment:persona-suffix',
    CUSTOM_SECTION_NAME,
    'dsh-expression:companion',
  ]);
  const orders = assembly.sections.map((section) => section.order);
  assert.equal(orders.every((order) => typeof order === 'number'), true, 'every section carries a numeric order');
  assert.deepEqual(orders, [...orders].sort((left, right) => left - right), 'the service re-sorted by order');
  const mine = assembly.sections.find((section) => section.name === CUSTOM_SECTION_NAME);
  assert.equal(mine.text, text, 'byte for byte, whitespace included');
  assert.equal(mine.interpolate, false, 'and the flag survived the waterfall');
  assert.deepEqual(Buffer.from(mine.text, 'utf8'), Buffer.from(text, 'utf8'));

  const prompt = renderPrompt(assembly);
  assert.equal(prompt.endsWith('COMPANION'), true, 'the companion, with the larger order, is what the model reads last');
  assert.equal(prompt.includes(text.trim()), true);
  assert.ok(prompt.indexOf(text.trim()) < prompt.indexOf('COMPANION'));
  assert.notEqual(prompt, baselinePrompt, 'the configured text really changed the prompt');

  // Removing it restores the no-plugin bytes exactly, appender included.
  const deleted = await mounted.call({
    method: 'DELETE',
    url: `/prompt-setting/overrides?layer=user&name=${encodeURIComponent(CUSTOM_SECTION_NAME)}`,
  });
  assert.equal(deleted.status, 200);
  assert.equal(renderPrompt(await mounted.service.assemble()), baselinePrompt);
});

test('integration R8: a complete scope still collapses the whole list, appender and plugin section included', suite, async () => {
  const text = 'MINE';
  const mounted = await mountRealPlugin([
    ...CUSTOM,
    { name: 'preset:locked', order: 5000, text: 'LOCKED', complete: true },
  ], {
    beforePlugin: async (ctx) => appendCompanion(ctx),
  });
  const put = await mounted.call({
    method: 'PUT',
    url: '/prompt-setting/overrides',
    body: JSON.stringify({ layer: 'user', section: { name: CUSTOM_SECTION_NAME, action: 'replace', text } }),
  });
  assert.equal(put.status, 200);

  // The platform restores the complete section AFTER the waterfall, replacing the
  // whole list — the appender's section and the plugin's own alike.
  const assembly = await mounted.service.assemble();
  assert.deepEqual(assembly.sections, [{ name: 'preset:locked', order: 5000, text: 'LOCKED', complete: true }]);

  const snapshot = await mounted.call({ url: '/prompt-setting/snapshot' });
  assert.equal(snapshot.status, 200);
  assert.equal(snapshot.payload.frozen, true);
  assert.equal(snapshot.payload.frozenSection, 'preset:locked');
  assert.match(snapshot.payload.frozenReason, /single complete section "preset:locked"/);
  // 0.2.3's direct evidence travels in the snapshot too.
  assert.deepEqual(snapshot.payload.completeSections, ['preset:locked']);
  assert.equal(snapshot.payload.multipleComplete, false);
  assert.equal(snapshot.payload.rendered, 'LOCKED');
  assert.equal(snapshot.payload.effective.sections.every((section) => section.overridable === false), true);
  const mine = snapshot.payload.effective.sections.find((section) => section.name === CUSTOM_SECTION_NAME);
  assert.deepEqual([mine.applied, mine.action, mine.overrideLayer], [false, 'replace', 'user']);
  assert.match(mine.reason, /removed from the assembled result/);
  assert.equal(snapshot.payload.base.sections.at(-1).name, CUSTOM_SECTION_NAME);
});

test('integration R8: a hand-edited hide clears the text (0.2.3 retraction) and never throws', suite, async () => {
  const { renderPrompt } = await import(SYSTEM_PROMPT_URL);
  // `hide` is the escape hatch's action: no route can write it any more. In
  // 0.2.3 it clears the body instead of removing the source, because omission
  // does not retract already-committed instructions.
  writeUserConfigFile([{ name: CUSTOM_SECTION_NAME, action: 'hide' }]);
  const baseline = await boot(CUSTOM);
  const mounted = await mountRealPlugin(CUSTOM);

  // `await` is the assertion that it did not throw.
  const assembly = await mounted.service.assemble();
  const hidden = assembly.sections.find((section) => section.name === CUSTOM_SECTION_NAME);
  assert.ok(hidden, 'the source is still present');
  assert.equal(hidden.text, '', 'with an empty body — the only retraction the service understands');
  assert.equal(renderPrompt(assembly), renderPrompt(await baseline.service.assemble()), 'and it contributes zero bytes');

  const snapshot = await mounted.call({ url: '/prompt-setting/snapshot' });
  assert.equal(snapshot.status, 200);
  assert.equal(snapshot.payload.frozen, false);
  const entry = snapshot.payload.effective.sections.find((section) => section.name === CUSTOM_SECTION_NAME);
  assert.deepEqual([entry.applied, entry.origin], [true, 'registered']);
  assert.equal(entry.text, '');
  assert.equal(typeof entry.index, 'number', 'the section keeps its slot; a hide is not a removal');
});

test('integration R8: disposing the mount removes the section and leaves no listener behind', suite, async () => {
  const { Context } = await import(CORDIS_URL);
  const { default: SystemPrompt } = await import(SYSTEM_PROMPT_URL);
  const { customSection } = await import('../core/custom.js');
  const plugin = await import('../index.js');

  const ctx = new Context();
  ctx.provide('sessionProjections', stubSessionProjections());
  await ctx.plugin(SystemPrompt);
  await ctx.plugin({
    name: 'host-stub',
    apply(c) {
      c.provide('webServer', { register: () => () => {} });
      c.provide('connection', { admit: () => ({ peer: { id: 'test-peer' } }) });
    },
  });
  appendCompanion(ctx);
  const service = ctx.get('systemPrompt', false);
  writeUserConfigFile([{ name: CUSTOM_SECTION_NAME, action: 'replace', text: 'MINE' }]);

  const fiber = ctx.plugin({ name: 'dsh-prompt-setting', inject: plugin.inject, apply: plugin.apply });
  await fiber;

  const mounted = await service.assemble();
  assert.equal(mounted.sections.find((section) => section.name === CUSTOM_SECTION_NAME).text, 'MINE');
  assert.equal(names(mounted).at(-1), 'dsh-expression:companion', 'the larger order is last, no keeper involved');

  await fiber.dispose();
  const after = await service.assemble();
  assert.equal(names(after).includes(CUSTOM_SECTION_NAME), false, 'the registration went with the mount');
  assert.equal(after.sections.at(-1).name, 'dsh-expression:companion');

  // The strongest half of "no residual listener": register the reserved section
  // again BY HAND, with text. Order decides (1e6 < 2e6), so the appender stays
  // last; a survived keeper could only have moved something, which is gone.
  await ctx.plugin({
    name: 'hand-registered',
    inject: ['systemPrompt'],
    apply(c) {
      c.systemPrompt.section({ ...customSection(), text: 'MINE' });
    },
  });
  const reregistered = await service.assemble();
  assert.deepEqual(names(reregistered), [
    'harness:identity',
    'deployment:persona-prefix',
    'deployment:persona-suffix',
    CUSTOM_SECTION_NAME,
    'dsh-expression:companion',
  ]);
  assert.equal(reregistered.sections.at(-1).name, 'dsh-expression:companion');
});

// ---------------------------------------------------------------------------
// Revision 9 (g-026): the switch against the REAL renderer.
//
// These are the strongest assertions in the feature. "The validator predicts the
// renderer" and "the snapshot's rendering is the renderer's output" are both
// claims about `@deepseek-ai/dsh-system-prompt`'s own bytes, and a double would
// prove neither — so they run against the installed package, and the whole point
// of the transcription in `core/interpolate.js` is measured here.
// ---------------------------------------------------------------------------

test('integration g-026: the strict validator predicts the real renderer, including the two shapes the old reading missed', suite, async () => {
  const { renderPrompt } = await import(SYSTEM_PROMPT_URL);
  const variables = { model: 'M', cwd: null, n: 0 };
  for (const text of ['{{ lone {{c}}', '{{{{model}}}}', 'keep {{nope}}', 'keep {{Upper}}', 'keep {{a{b}}']) {
    // The validator says "this throws"...
    assert.notEqual(scanThrowingReference(text, variables), null, text);
    // ...and the real renderer does throw, with its own message.
    assert.throws(
      () => renderPrompt({ sections: [{ name: 'control', text }], variables }),
      /prompt variable/,
      text,
    );
  }

  // The readings the validator and the renderer must AGREE on:
  // a `null` value renders (as the string "null") and never throws;
  assert.equal(scanThrowingReference('{{cwd}}', variables), null);
  assert.equal(renderPrompt({ sections: [{ name: 'control', text: 'cwd={{cwd}}' }], variables }), 'cwd=null');
  assert.equal(scanThrowingReference('{{n}}', variables), null);
  assert.equal(renderPrompt({ sections: [{ name: 'control', text: 'n={{n}}' }], variables }), 'n=0');
  // a lone `{{` is prose;
  assert.equal(scanThrowingReference('{{unclosed', variables), null);
  assert.equal(renderPrompt({ sections: [{ name: 'control', text: '{{unclosed' }], variables }), '{{unclosed');
  // a substituted value is not scanned again;
  assert.equal(scanThrowingReference('{{alias}}', { alias: '{{nope}}' }), null);
  assert.equal(renderPrompt({ sections: [{ name: 'control', text: '{{alias}}' }], variables: { alias: '{{nope}}' } }), '{{nope}}');
  // and a section that does not interpolate is handed back byte for byte.
  assert.equal(
    renderPrompt({ sections: [{ name: 'control', text: 'keep {{nope}}', interpolate: false }], variables }),
    'keep {{nope}}',
  );
});

test('integration g-026 rev15: the switch expands the section, and the section never interpolates', suite, async () => {
  const { renderPrompt } = await import(SYSTEM_PROMPT_URL);
  const { ctx, service, call } = await mountRealPlugin(CUSTOM);
  assert.equal(typeof ctx.systemPrompt.variable, 'function');
  ctx.systemPrompt.variable('model', () => 'deepseek-flash');

  const saved = await call({
    method: 'PUT',
    url: '/prompt-setting/overrides',
    body: JSON.stringify({
      layer: 'user',
      section: { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'M={{model}}' },
    }),
  });
  assert.equal(saved.status, 200);

  // OFF (the default): registered with interpolate:false, so the braces reach
  // the model exactly as written.
  const closed = await service.assemble();
  assert.equal(closed.sections.find((section) => section.name === CUSTOM_SECTION_NAME).interpolate, false);
  assert.equal(renderPrompt(closed).endsWith('M={{model}}'), true);

  const opened = await call({
    method: 'PUT',
    url: '/prompt-setting/interpolate',
    body: JSON.stringify({ enabled: true }),
  });
  assert.equal(opened.status, 200);
  assert.equal(opened.payload.effectiveFrom, 'next-turn');

  // Revision 15 (design A): the very next assembly carries the SUBSTITUTED text,
  // and the section still says `interpolate: false` — the definition object is
  // never touched, so DSH's strict interpolator is never involved. No
  // re-registration, no remount, no restart, and no way for a reference to take
  // the prompt down.
  const open = await service.assemble();
  assert.equal(
    open.sections.find((section) => section.name === CUSTOM_SECTION_NAME).interpolate,
    false,
    'the live flag is never flipped',
  );
  assert.equal(renderPrompt(open).endsWith('M=deepseek-flash'), true, 'expanded by the plugin, not by DSH');
});

test('integration g-026: with the switch on, the snapshot rendering IS the real renderPrompt, byte for byte', suite, async () => {
  const { renderPrompt } = await import(SYSTEM_PROMPT_URL);
  const { ctx, service, call } = await mountRealPlugin(CUSTOM);
  ctx.systemPrompt.variable('model', () => 'deepseek-flash');
  ctx.systemPrompt.variable('cwd', () => '/work/dir');

  const off = await call({});
  assert.equal(off.payload.layers.interpolate.effective, false);

  assert.equal((await call({
    method: 'PUT',
    url: '/prompt-setting/interpolate',
    body: JSON.stringify({ enabled: true }),
  })).status, 200);

  const text = 'I am {{model}} in {{cwd}}.';
  assert.equal((await call({
    method: 'PUT',
    url: '/prompt-setting/overrides',
    body: JSON.stringify({ layer: 'user', section: { name: CUSTOM_SECTION_NAME, action: 'replace', text } }),
  })).status, 200);

  const snapshot = await call({});
  const real = renderPrompt(await service.assemble());
  assert.equal(snapshot.payload.rendered, real, 'the preview and the real prompt are the same bytes');
  assert.equal(real.includes('I am deepseek-flash in /work/dir.'), true);
  assert.equal(snapshot.payload.layers.interpolate.effective, true);
  assert.equal(snapshot.payload.renderedResolved, true, 'every reference resolved');
  assert.deepEqual(snapshot.payload.unresolvedThrowing, []);
  assert.deepEqual(snapshot.payload.unresolvedLiteral, []);

  // And the refusal the write face promises is the renderer's own behaviour:
  // the text it refuses really would take every assembly of the session down.
  const refused = await call({
    method: 'PUT',
    url: '/prompt-setting/overrides',
    body: JSON.stringify({
      layer: 'user',
      section: { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'boom {{ lone {{c}}' },
    }),
  });
  assert.equal(refused.status, 400);
  assert.equal(refused.payload.code, 'unresolvable-variable');
  assert.throws(
    () => renderPrompt({ sections: [{ name: CUSTOM_SECTION_NAME, text: 'boom {{ lone {{c}}' }], variables: {} }),
    /prompt variable/,
  );
  // The refused write changed nothing: the real prompt is still the good one.
  assert.equal(renderPrompt(await service.assemble()), real);
});

test('integration g-026 rev15: a hand-armed layer with a dead reference renders literally on the very first turn', suite, async () => {
  const { renderPrompt } = await import(SYSTEM_PROMPT_URL);
  // The residue the D2 audit described: a layer written by hand (or left by
  // another process) that states the switch ON and carries a name nothing
  // registers. Under design A there is no window to exploit — the section is
  // registered `interpolate: false` and the plugin's own expansion leaves the
  // name literal — so the first turn is safe before any route request has run.
  mkdirSync(join(home, 'prompt-setting'), { recursive: true });
  writeFileSync(join(home, 'prompt-setting', 'overrides.json'), JSON.stringify({
    version: 1,
    interpolateCustom: true,
    overrides: [{ name: CUSTOM_SECTION_NAME, action: 'replace', text: 'x {{nope}}' }],
  }), 'utf8');

  const { service, call } = await mountRealPlugin(CUSTOM);
  // NOT ONE route request has run: this is exactly the mount → first request
  // window the audit exploited.
  const assembly = await service.assemble();
  const ours = assembly.sections.find((section) => section.name === CUSTOM_SECTION_NAME);
  assert.equal(ours.interpolate, false, 'the strict interpolator is never pointed at this section');
  assert.equal(ours.text, 'x {{nope}}', 'the dead reference reaches the model as written');
  assert.doesNotThrow(() => renderPrompt(assembly));
  assert.equal(renderPrompt(assembly).endsWith('x {{nope}}'), true);

  // The negative control that makes the guarantee meaningful: the same bytes in
  // an interpolating section really do take the real renderer down.
  const variables = assembly.variables !== null && typeof assembly.variables === 'object' ? assembly.variables : {};
  assert.throws(
    () => renderPrompt({ sections: [{ name: CUSTOM_SECTION_NAME, text: 'x {{nope}}' }], variables }),
    /prompt variable/,
  );

  // A route request changes nothing: the layer stays enabled (nothing is
  // degraded any more) and the reference is graded literal, exactly as g-025
  // grades it.
  const snapshot = await call({});
  assert.equal(snapshot.payload.layers.user.enabled, true);
  assert.equal(snapshot.payload.rendered.endsWith('x {{nope}}'), true);
  assert.deepEqual(snapshot.payload.unresolvedLiteral, ['nope']);
  assert.deepEqual(snapshot.payload.unresolvedThrowing, []);
  assert.equal(Object.hasOwn(snapshot.payload.layers, 'interpolationHold'), false);
});

test('integration g-026 rev15: the plugin expansion is byte-identical to the real renderer on the resolvable subset', suite, async () => {
  const { renderPrompt } = await import(SYSTEM_PROMPT_URL);
  // The differential corpus is enumerated, not sampled, so a failure names a
  // shape rather than a seed. Every piece is a shape the shipped `interpolate()`
  // branches on, and pairing them exercises the scan cursor too (a `{{` from one
  // piece closing a group opened by the other).
  const variables = { a: 'A', n: 0, f: false, e: '', cwd: null, maybe: undefined };
  const PIECES = ['', 'ok ', '}}', '{{a}}', '{{n}}', '{{f}}', '{{e}}', '{{cwd}}', '{{maybe}}', '{{nope}}', '{{Upper}}', '{{}}', '{{a b}}', '{{ lone {{a}}', '{{{{a}}}}', '{{unclosed'];
  let resolvable = 0;
  let lenient = 0;
  for (const left of PIECES) {
    for (const right of PIECES) {
      const text = `${left}${right}`;
      const ours = expandPromptText(text, variables);
      // Never a bare `undefined`, whatever the shape.
      assert.equal(ours.includes('undefined'), false, JSON.stringify(text));
      const strict = scanThrowingReference(text, variables);
      if (strict === null) {
        // The resolvable subset: the shipped renderer renders this text, and the
        // plugin's own expansion must produce its bytes exactly.
        assert.equal(
          ours.trim(),
          // 0.2.3 trims each section before rendering; the plugin's expansion is
          // compared after the same trim so the claim stays "same bytes".
          renderPrompt({ sections: [{ name: 'control', text }], variables }),
          JSON.stringify(text),
        );
        resolvable += 1;
      } else {
        // Everything else: the shipped renderer throws, the plugin's expansion
        // cannot, and the section the plugin actually registers
        // (`interpolate: false`) is handed through by the real renderer.
        lenient += 1;
        assert.throws(
          () => renderPrompt({ sections: [{ name: 'control', text }], variables }),
          /prompt variable/,
          JSON.stringify(text),
        );
        assert.doesNotThrow(
          () => renderPrompt({ sections: [{ name: 'control', text, interpolate: false }], variables }),
          JSON.stringify(text),
        );
      }
    }
  }
  assert.notEqual(resolvable, 0, 'the corpus reached the resolvable branch');
  assert.notEqual(lenient, 0, 'the corpus reached the lenient branch');
  // The class the design exists for, stated on its own.
  assert.equal(expandPromptText('keep {{nope}}', variables), 'keep {{nope}}');
  assert.equal(expandPromptText('keep {{maybe}}', variables), 'keep {{maybe}}');
  assert.equal(expandPromptText('cwd={{cwd}}', variables), 'cwd=null', 'a null value renders as the renderer renders it');
});

test('integration g-026 rev15 F1: a prepend listener registered after the mount cannot make renderPrompt throw', suite, async () => {
  const { renderPrompt } = await import(SYSTEM_PROMPT_URL);
  // The first audit finding, re-measured under design A. `{prepend: true}` is an
  // `unshift` (cordis `lib/index.js`), so a listener registered AFTER this plugin
  // is still outer to it and can still rewrite the finished assembly. Under the
  // old design that broke the verdict/render identity; under this one the worst
  // outcome is an unexpanded turn. The three rewrites below are the audit's own
  // shapes.
  for (const shape of ['rewrite-into-bomb', 'drop-the-variable', 'inject-the-variable']) {
    const { ctx, service, call } = await mountRealPlugin(CUSTOM);
    ctx.systemPrompt.variable('model', () => 'deepseek-flash');
    assert.equal((await call({
      method: 'PUT',
      url: '/prompt-setting/interpolate',
      body: JSON.stringify({ enabled: true }),
    })).status, 200);
    assert.equal((await call({
      method: 'PUT',
      url: '/prompt-setting/overrides',
      body: JSON.stringify({
        layer: 'user',
        section: { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'M={{model}}' },
      }),
    })).status, 200);

    ctx.on('system-prompt/assemble', async (assembly, context, next) => {
      const result = await next();
      if (shape === 'rewrite-into-bomb') {
        return {
          ...result,
          sections: result.sections.map((section) => (section.name === CUSTOM_SECTION_NAME
            ? { ...section, text: 'outer {{nope}}' }
            : section)),
        };
      }
      if (shape === 'drop-the-variable') return { ...result, variables: {} };
      return {
        ...result,
        variables: { ...result.variables, late: 'L' },
        sections: result.sections.map((section) => (section.name === CUSTOM_SECTION_NAME
          ? { ...section, text: 'outer {{late}}' }
          : section)),
      };
    }, { prepend: true });

    const assembly = await service.assemble();
    const ours = assembly.sections.find((section) => section.name === CUSTOM_SECTION_NAME);
    assert.equal(ours.interpolate, false, `${shape}: the section is never interpolated`);
    assert.doesNotThrow(() => renderPrompt(assembly), `${shape}: the real renderer must not throw`);
    // The accepted degradations, stated rather than hidden: an outer rewrite wins
    // (so that turn is simply not expanded), and a value that arrives after the
    // expansion is not used.
    if (shape === 'rewrite-into-bomb') {
      assert.equal(renderPrompt(assembly).endsWith('outer {{nope}}'), true);
    }
    if (shape === 'inject-the-variable') {
      assert.equal(renderPrompt(assembly).endsWith('outer {{late}}'), true);
    }
  }
});

test('integration g-026 rev15 F2: a host that ignores listener options cannot make renderPrompt throw', suite, async () => {
  const { renderPrompt } = await import(SYSTEM_PROMPT_URL);
  // The second audit finding: a host that drops the options object leaves the
  // keeper inside the waterfall instead of outside it. Revision 15 assumes
  // nothing about position — the expansion lives in the override listener — so
  // it still happens and nothing throws.
  {
    const { ctx, service, call } = await mountRealPlugin(CUSTOM, { ignoreListenerOptions: true });
    ctx.systemPrompt.variable('model', () => 'deepseek-flash');
    assert.equal((await call({
      method: 'PUT',
      url: '/prompt-setting/interpolate',
      body: JSON.stringify({ enabled: true }),
    })).status, 200);
    assert.equal((await call({
      method: 'PUT',
      url: '/prompt-setting/overrides',
      body: JSON.stringify({
        layer: 'user',
        section: { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'M={{model}}' },
      }),
    })).status, 200);

    const assembly = await service.assemble();
    const ours = assembly.sections.find((section) => section.name === CUSTOM_SECTION_NAME);
    assert.equal(ours.interpolate, false);
    assert.equal(ours.text, 'M=deepseek-flash', 'the expansion does not depend on the prepend slot');
    assert.doesNotThrow(() => renderPrompt(assembly));
    assert.equal(renderPrompt(assembly).endsWith('M=deepseek-flash'), true);
  }
});

// ---------------------------------------------------------------------------
// g-106: the reserved section's transition notices, through the REAL Host.
//
// `locale/host/*.json` is the only copy, and the two injection paths the task
// names are both exercised here: the registration definition (`replacement` /
// `retirement` getters on `customSection()`) and the `system-prompt/assemble`
// waterfall attachment. What the assertions read is the **Host's own**
// `systemUpdates()` output — the message, its content blocks and the source
// records the projection will fold — not a reimplementation of it.
// ---------------------------------------------------------------------------

/** A `settings` service double exposing the bundled locale plugin's row. */
function settingsWithLocale(preference) {
  return {
    describe: () => [{
      ns: 'locale',
      value: preference === undefined ? {} : { preference },
    }],
  };
}

/** The committed admission state a session carried before this plugin's write. */
function committedWith(text) {
  return {
    sections: [{ name: CUSTOM_SECTION_NAME, order: 1000000, text }],
    complete: false,
    needsRebuild: false,
  };
}

/** One `system/message` event carrying a committed body the fold can read. */
function priorMessageEvent(text) {
  return {
    type: 'system/message',
    seq: 1,
    surfaceOp: 'append',
    data: {
      message: {
        role: 'system',
        content: [{ type: 'text', text }],
        source: {
          kind: 'system-prompt',
          sections: [{ name: CUSTOM_SECTION_NAME, order: 1000000, state: 'active', contentIndex: 0 }],
        },
      },
    },
  };
}

/** The text blocks of the one `system/message` write `systemUpdates()` returned. */
function noticeBlocksOf(updates) {
  assert.equal(Array.isArray(updates) && updates.length, 1, 'exactly one system/message write');
  const content = updates[0].message.content;
  return (Array.isArray(content) ? content : []).map((block) => (typeof block?.text === 'string' ? block.text : ''));
}

/** The source record for this plugin's section in that write. */
function ownSectionRecordOf(updates) {
  const records = updates[0]?.message?.source?.sections;
  return (Array.isArray(records) ? records : []).find((record) => record.name === CUSTOM_SECTION_NAME);
}

test('integration g-106: a zh preference → the REAL admission emits the Chinese replacement notice', suite, async () => {
  const zh = hostNoticesFor('zh', CUSTOM_SECTION_NAME);
  writeUserConfigFile([{ name: CUSTOM_SECTION_NAME, action: 'replace', text: 'MINE' }]);
  const { service } = await mountRealPlugin([], {
    settings: settingsWithLocale('zh'),
    committed: committedWith('OLD'),
  });
  const session = { id: 'g106-replacement-zh', surface: { nodes: [] } };
  const assembly = await service.assemble({ session });

  const ours = assembly.sections.find((section) => section.name === CUSTOM_SECTION_NAME);
  assert.equal(ours.text, 'MINE');
  assert.equal(ours.replacement, zh.replacement, 'the waterfall attached the zh replacement copy');

  const updates = assembly.systemUpdates(false);
  const blocks = noticeBlocksOf(updates);
  // The notice is the dictionary text, not a sentence written in this repository.
  assert.equal(blocks.includes(zh.replacement), true, `notice blocks: ${JSON.stringify(blocks)}`);
  const record = ownSectionRecordOf(updates);
  assert.equal(record.state, 'active');
  assert.equal(blocks[record.contentIndex], 'MINE', 'the new body follows the notice');
  assert.deepEqual(record.noticeIndex.map((index) => blocks[index]), [zh.replacement]);

  // The same mount shape with an English preference: same code path, the en key.
  writeUserConfigFile([{ name: CUSTOM_SECTION_NAME, action: 'replace', text: 'MINE' }]);
  const english = await mountRealPlugin([], {
    settings: settingsWithLocale('en'),
    committed: committedWith('OLD'),
  });
  const enSession = { id: 'g106-replacement-en', surface: { nodes: [] } };
  const enAssembly = await english.service.assemble({ session: enSession });
  const enOurs = enAssembly.sections.find((section) => section.name === CUSTOM_SECTION_NAME);
  const en = hostNoticesFor('en', CUSTOM_SECTION_NAME);
  assert.equal(enOurs.replacement, en.replacement);
  const enBlocks = noticeBlocksOf(enAssembly.systemUpdates(false));
  assert.equal(enBlocks.includes(en.replacement), true);
  assert.equal(en.replacement, 'The following replaces the earlier instructions from prompt-setting:custom-prompt.',
    'en is byte-identical to the Host default, so an English user sees no change');
});

test('integration g-106: clearing the section → the REAL admission emits the Chinese retraction notice', suite, async () => {
  const zh = hostNoticesFor('zh', CUSTOM_SECTION_NAME);
  // `hide` is the plugin's「清空」: it keeps the source registered and sets the
  // body to the empty string, which the Host turns into a retraction notice.
  writeUserConfigFile([{ name: CUSTOM_SECTION_NAME, action: 'hide' }]);
  const { service } = await mountRealPlugin([], {
    settings: settingsWithLocale('zh'),
    committed: committedWith('MINE'),
  });
  const session = { id: 'g106-retraction-zh', surface: { nodes: [] } };
  const assembly = await service.assemble({ session });

  const ours = assembly.sections.find((section) => section.name === CUSTOM_SECTION_NAME);
  assert.equal(ours.text, '', 'the body is withdrawn');
  assert.equal(ours.replacement, zh.retraction, 'the waterfall attached the retraction copy, not the replacement one');

  const updates = assembly.systemUpdates(false);
  const blocks = noticeBlocksOf(updates);
  assert.equal(blocks.includes(zh.retraction), true, `notice blocks: ${JSON.stringify(blocks)}`);
  const record = ownSectionRecordOf(updates);
  assert.equal(record.state, 'active', 'the source stays active; only its instructions are withdrawn');
  assert.deepEqual(record.noticeIndex.map((index) => blocks[index]), [zh.retraction]);
  assert.equal(blocks[record.contentIndex], '');
  // The committed instruction text is gone. 0.3.0-rc.1 keeps the source record
  // (README: "An active entry requires contentIndex pointing to its canonical
  // text block, even when that text is empty; a retired entry omits it"), so the
  // projection keeps the *name* and drops the *instructions*; a retirement —
  // asserted below — is the path that removes the name.
  const folded = foldSystemMessages([
    priorMessageEvent('MINE'),
    { type: 'system/message', seq: 2, surfaceOp: 'append', data: { message: updates[0].message } },
  ]);
  assert.equal(committedTextOf(folded, CUSTOM_SECTION_NAME), '');
  assert.equal(folded.sections.some((section) => section.name === CUSTOM_SECTION_NAME), true);
  assert.equal(
    folded.sections.find((section) => section.name === CUSTOM_SECTION_NAME).state,
    'revoked',
    'g-108: the real admitted empty body projects as revoked, not as an active empty body',
  );
});

test('integration g-106: disposing the registration → the retirement notice in the CURRENT language', suite, async () => {
  let preference = 'zh';
  const settings = { describe: () => [{ ns: 'locale', value: { preference } }] };
  const { service, pluginFiber } = await mountRealPlugin([], { settings, committed: committedWith('MINE') });
  const session = { id: 'g106-retirement', surface: { nodes: [] } };
  // One assembly while registered: this is what makes the Host retain the
  // registration for this session, so its disposal is observable later.
  await service.assemble({ session });

  // The user switches the interface language, then the plugin is unloaded/hot
  // reloaded: the notice is read at admission time, so it must be the new one.
  preference = 'en';
  await pluginFiber.dispose();
  const retiredAssembly = await service.assemble({ session });
  const retired = retiredAssembly.sections.find((section) => section.name === CUSTOM_SECTION_NAME);
  assert.equal(retired.retire, true);
  assert.equal(retired.text, hostNoticesFor('en', CUSTOM_SECTION_NAME).retirement,
    'the getter resolved the language at disposal time, not at registration time');

  const updates = retiredAssembly.systemUpdates(false);
  const blocks = noticeBlocksOf(updates);
  assert.equal(blocks.includes(retired.text), true, `retirement notice: ${JSON.stringify(blocks)}`);
  const record = ownSectionRecordOf(updates);
  assert.equal(record.state, 'retired');
  assert.deepEqual(record.noticeIndex.map((index) => blocks[index]), [retired.text]);
  // A retirement is the branch that leaves the committed projection entirely.
  const folded = foldSystemMessages([
    priorMessageEvent('MINE'),
    { type: 'system/message', seq: 2, surfaceOp: 'append', data: { message: updates[0].message } },
  ]);
  assert.equal(folded.sections.some((section) => section.name === CUSTOM_SECTION_NAME), false);
  assert.equal(committedTextOf(folded, CUSTOM_SECTION_NAME), null);
});

test('integration g-106: no locale service or an unknown language → en, fail-open, never throws', suite, async () => {
  const en = hostNoticesFor('en', CUSTOM_SECTION_NAME);
  writeUserConfigFile([{ name: CUSTOM_SECTION_NAME, action: 'replace', text: 'MINE' }]);
  for (const [label, options] of [
    ['no settings service', {}],
    ['no locale namespace', { settings: { describe: () => [] } }],
    ['unknown language', { settings: settingsWithLocale('it') }],
    ['malformed language', { settings: settingsWithLocale('zh_CN') }],
  ]) {
    const { service } = await mountRealPlugin([], { ...options, committed: committedWith('OLD') });
    // The mount must not have failed: a missing/unusable locale source can never
    // stop the section from being registered or an assembly from returning.
    const session = { id: `g106-fallback-${label}`, surface: { nodes: [] } };
    const assembly = await service.assemble({ session });
    const ours = assembly.sections.find((section) => section.name === CUSTOM_SECTION_NAME);
    assert.equal(ours.replacement, en.replacement, `${label}: the declared fallback is en`);
    const blocks = noticeBlocksOf(assembly.systemUpdates(false));
    assert.equal(blocks.includes(en.replacement), true, `${label}: the English notice still reaches admission`);
  }
});

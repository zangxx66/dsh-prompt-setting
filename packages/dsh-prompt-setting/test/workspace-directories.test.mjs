/**
 * g-112 kernel assertions: the ordered directory resolver of a DSH 0.4
 * workspace environment and the matching layer-stack merge.
 *
 * Run: `node --test`
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { effectiveInterpolate, effectiveInterpolateStack } from '../core/interpolate.js';
import { mergeLayerStack, mergeLayers } from '../core/overrides.js';
import { workspaceDirectoriesOf, workspaceRootOf } from '../core/workspace-root.js';

const CUSTOM = 'prompt-setting:custom-prompt';

function environment(id, resources) {
  return { id, resources, createdAt: 'c', updatedAt: 'u' };
}

test('g-112 kernel: environment resources are ordered, de-duplicated and validated per entry', () => {
  const registry = {
    environments: {
      get(id) {
        if (id !== 'env-a') return undefined;
        return environment(id, [
          { kind: 'dir', path: '/a' },
          { kind: 'dir', path: '/a/' },
          { kind: 'dir', path: '/b' },
          { kind: 'dir' },
          { kind: 'file', path: '/c' },
          { kind: 'dir', path: 'relative' },
          { kind: 'dir', path: '/bad\u0001dir' },
        ]);
      },
    },
  };
  const workspace = { id: 'w', defaultEnvironmentId: 'env-a', sessionIds: [] };
  const resolved = workspaceDirectoriesOf(workspace, registry);
  assert.equal(resolved.environmentId, 'env-a');
  assert.equal(resolved.source, 'environment');
  assert.deepEqual(resolved.directories.map((entry) => entry.root), ['/a', '/b', null, null, null, null]);
  assert.equal(resolved.directories[2].problem, 'resources[3].path is not a non-empty string');
  assert.match(resolved.directories[3].problem, /kind .* not "dir"/);
  assert.match(resolved.directories[4].problem, /absolute path/);
  assert.match(resolved.directories[5].problem, /control characters/);
});

test('g-112 kernel: an explicit session environment id wins over the default environment', () => {
  const registry = {
    environments: {
      get(id) {
        return environment(id, [{ kind: 'dir', path: `/dirs/${id}` }]);
      },
    },
  };
  const workspace = { id: 'w', defaultEnvironmentId: 'env-default', sessionIds: [] };
  const explicit = workspaceDirectoriesOf(workspace, registry, 'env-session');
  assert.equal(explicit.environmentId, 'env-session');
  assert.deepEqual(explicit.directories.map((entry) => entry.root), ['/dirs/env-session']);
  const fallback = workspaceDirectoriesOf(workspace, registry);
  assert.equal(fallback.environmentId, 'env-default');
  assert.deepEqual(fallback.directories.map((entry) => entry.root), ['/dirs/env-default']);
});

test('g-112 kernel: g-111 compatibility — mainDirectory and legacy workspace.path still resolve', () => {
  const mainOnly = {
    environments: {
      mainDirectory(id) {
        if (id !== 'env-1') throw new Error('unknown');
        return '/main';
      },
    },
  };
  const old = workspaceDirectoriesOf({ defaultEnvironmentId: 'env-1' }, mainOnly);
  assert.equal(old.source, 'mainDirectory');
  assert.deepEqual(old.directories.map((entry) => entry.root), ['/main']);

  const legacyRow = { path: '/legacy', sessionIds: [] };
  const legacy = workspaceDirectoriesOf(legacyRow, mainOnly);
  assert.equal(legacy.source, 'legacy');
  assert.deepEqual(legacy.directories.map((entry) => entry.root), ['/legacy']);
  assert.equal(workspaceRootOf(legacyRow, mainOnly).root, '/legacy');

  // An environments face that cannot answer falls back to the legacy row exactly
  // as g-111's workspaceRootOf did; a throwing get() does NOT guess another root.
  const throwingMain = { environments: { mainDirectory() { throw new Error('boom'); } } };
  const viaLegacy = workspaceDirectoriesOf({ path: '/legacy', defaultEnvironmentId: 'env-x' }, throwingMain);
  assert.equal(viaLegacy.source, 'legacy');
  const throwingGet = { environments: { get() { throw new Error('get boom'); } } };
  const noGuess = workspaceDirectoriesOf({ path: '/legacy', defaultEnvironmentId: 'env-x' }, throwingGet);
  assert.deepEqual(noGuess.directories, []);
  assert.match(noGuess.reason, /get boom/);
});

test('g-112 kernel: missing fields and throwing faces degrade with a named cause, never a throw', () => {
  const nullRow = workspaceDirectoriesOf(null, {});
  assert.deepEqual(nullRow.directories, []);
  assert.match(nullRow.reason, /not an object/);

  const legacy = workspaceDirectoriesOf({ defaultEnvironmentId: 'env-1', path: '/legacy' }, {});
  assert.equal(legacy.directories.length, 1, 'legacy still resolves');
  assert.equal(legacy.source, 'legacy');
  assert.deepEqual(legacy.directories.map((entry) => entry.root), ['/legacy']);
  const noEnv = workspaceDirectoriesOf({ defaultEnvironmentId: 'env-1' }, {});
  assert.deepEqual(noEnv.directories, []);
  assert.match(noEnv.reason, /environments is not available/);

  const noDefault = workspaceDirectoriesOf({ sessionIds: [] }, {});
  assert.deepEqual(noDefault.directories, []);
  assert.match(noDefault.reason, /defaultEnvironmentId/);

  const noResources = workspaceDirectoriesOf(
    { defaultEnvironmentId: 'env-1' },
    { environments: { get: () => ({ id: 'env-1' }) } },
  );
  assert.deepEqual(noResources.directories, []);
  assert.match(noResources.reason, /resources is not an array/);
});

test('g-112 kernel: mergeLayerStack equals mergeLayers for one layer and folds many in order', () => {
  const user = { version: 1, overrides: [{ name: 'a', action: 'replace', text: 'user' }] };
  const one = { version: 1, overrides: [{ name: 'a', action: 'replace', text: 'one' }] };
  assert.deepEqual(mergeLayerStack(user, [one]), mergeLayers(user, one));

  const r0 = {
    version: 1,
    overrides: [
      { name: 'a', action: 'replace', text: 'r0' },
      { name: 'b', action: 'replace', text: 'r0-b' },
      { name: CUSTOM, action: 'append', text: 'R0 MINE' },
    ],
  };
  const r1 = {
    version: 1,
    overrides: [
      { name: 'a', action: 'replace', text: 'r1' },
      { name: CUSTOM, action: 'append', text: 'R1 MINE' },
    ],
  };
  const stacked = mergeLayerStack(user, [r0, r1]);
  assert.equal(stacked.overrides.find((entry) => entry.name === 'a').text, 'r1', 'later directory wins');
  assert.equal(stacked.overrides.find((entry) => entry.name === 'b').text, 'r0-b', 'earlier-only section survives');
  assert.equal(
    stacked.overrides.find((entry) => entry.name === CUSTOM).text,
    'R0 MINE\n\nR1 MINE',
    'reserved section stacks low → high',
  );
  assert.equal(stacked.overrides.find((entry) => entry.name === CUSTOM).action, 'replace');

  const replaced = mergeLayerStack(user, [
    { version: 1, overrides: [{ name: CUSTOM, action: 'replace', text: 'R0' }] },
    { version: 1, overrides: [{ name: CUSTOM, action: 'append', text: 'R1' }] },
  ]);
  assert.equal(replaced.overrides.find((entry) => entry.name === CUSTOM).text, 'R0\n\nR1');
});

test('g-112 kernel: effectiveInterpolateStack follows the last layer that states a boolean', () => {
  const on = { version: 1, overrides: [], interpolateCustom: true };
  const off = { version: 1, overrides: [], interpolateCustom: false };
  const none = { version: 1, overrides: [] };
  assert.equal(effectiveInterpolateStack(null, [on]), effectiveInterpolate(null, on));
  assert.equal(effectiveInterpolateStack(null, [on, none]), true, 'unstated inherits');
  assert.equal(effectiveInterpolateStack(null, [on, off]), false, 'later stated value wins');
  assert.equal(effectiveInterpolateStack(on, [none, none]), true, 'nothing above inherits the user');
  assert.equal(effectiveInterpolateStack(none, [none]), false);
});

test('g-112 kernel: directory dedupe normalises separators, dot segments and drive-letter case', () => {
  const registry = {
    environments: {
      get(id) {
        return environment(id, [
          { kind: 'dir', path: '/a//b' },
          { kind: 'dir', path: '/a/b/' },
          { kind: 'dir', path: '/a/./b' },
          { kind: 'dir', path: '/a/b' },
          { kind: 'dir', path: 'C:\\Dir\\\\Sub' },
          { kind: 'dir', path: 'c:/Dir/Sub/' },
        ]);
      },
    },
  };
  const resolved = workspaceDirectoriesOf({ defaultEnvironmentId: 'env' }, registry);
  assert.deepEqual(
    resolved.directories.map((entry) => entry.root),
    ['/a//b', 'C:\\Dir\\\\Sub'],
    'the first spelling is kept and each equivalent shape participates once',
  );
});

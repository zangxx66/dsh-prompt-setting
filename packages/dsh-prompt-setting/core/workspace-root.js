/**
 * The one path-safety rule for a workspace root, shared by every reader
 * (`CONTRACT.md` §11.7, Revision 53 / g-074 R1).
 *
 * It lives in a module of its own because **two** document fields name a
 * workspace root and both must be judged by the very same rule:
 * `workspaces[].root` (read by `core/transfer.js`) and
 * `presets.applied[].workspaceRoot` (read by `core/presets.js`). While the rule
 * sat inside `core/transfer.js`, `core/presets.js` could not import it without
 * creating a cycle (`transfer.js` already imports `presets.js`), so the two
 * drifted: `workspaces[].root` was checked and `applied[].workspaceRoot` was
 * not — which is exactly the hole g-074 R1 closed.
 *
 * Pure like every other kernel module here: constants plus one function over
 * plain data — no `fs`, no `ctx`, no clock. This is the **shape** half of the
 * rule; the registry half (「is this one of the workspaces this Host knows?」)
 * lives in `index.js`, because only the Host can answer it.
 *
 * @module dsh-prompt-setting/core/workspace-root
 */

import { fail } from './overrides.js';

/** Upper bound on a workspace `root`, in UTF-16 code units. */
export const MAX_WORKSPACE_ROOT_LENGTH = 4096;
/**
 * An absolute path as the two platforms this plugin runs on write one: POSIX
 * (`/…`), a drive (`C:\…`), or a UNC share (`\\server\…`).
 */
export const ABSOLUTE_ROOT = /^(?:[A-Za-z]:[\\/]|\\\\|\/)/;
/** Control characters, refused anywhere in a `root`. */
export const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f]/;

/**
 * Validate one workspace `root` **as a path**, without any registry knowledge.
 *
 * It answers "could this string possibly be a workspace root this plugin may
 * write into?", and it refuses everything a later step would have to be
 * careful about:
 * - a non-string, an empty string, or one over {@link MAX_WORKSPACE_ROOT_LENGTH};
 * - a control character (a NUL is how a path-looking string becomes a
 *   different path in the filesystem layer);
 * - anything that is not absolute — a relative path would resolve against the
 *   Host process's own `cwd`, which is never what a backup means;
 * - a `..` segment, which is how an absolute-looking path escapes its root;
 * - the filesystem root itself (`/`, `C:\`): the plugin's directory must be a
 *   *child* of a workspace, never the root of a volume.
 *
 * Passing it means the string is *shaped* like a root; it says nothing about
 * whether this machine has that workspace. Every caller must follow it with the
 * registry check (`assertKnownWorkspaceRoot` in `index.js`) before a byte is
 * written — a shape check alone would still let a document name `/etc`.
 * @param value - the candidate `root`.
 * @param where - the field name to name in the message (defaults to `"root"`).
 * @returns the root, unchanged.
 * @throws {OverrideError} `invalid-workspace-root` (400).
 */
export function validateWorkspaceRoot(value, where = '"root"') {
  if (typeof value !== 'string' || value.length === 0) {
    throw fail('invalid-workspace-root', `a workspace entry requires a non-empty string ${where}`);
  }
  if (value.length > MAX_WORKSPACE_ROOT_LENGTH) {
    throw fail('invalid-workspace-root', `${where} exceeds ${MAX_WORKSPACE_ROOT_LENGTH} characters`);
  }
  if (CONTROL_CHARACTERS.test(value)) {
    throw fail('invalid-workspace-root', `${where} must not contain control characters`);
  }
  if (!ABSOLUTE_ROOT.test(value)) {
    throw fail('invalid-workspace-root', `${where} must be an absolute path, not ${JSON.stringify(value)}`);
  }
  if (value.split(/[\\/]+/).includes('..')) {
    throw fail('invalid-workspace-root', `${where} must not contain a ".." segment: ${JSON.stringify(value)}`);
  }
  const trimmed = value.replace(/[\\/]+$/, '');
  if (trimmed.length === 0 || /^[A-Za-z]:$/.test(trimmed)) {
    throw fail('invalid-workspace-root', `${where} must name a directory, not a filesystem root: ${JSON.stringify(value)}`);
  }
  return value;
}

/**
 * Resolve one `workspaceRegistry.list()` row to the workspace directory whose
 * `.dsh-prompt-setting/overrides.json` is that workspace's layer.
 *
 * DSH 0.4.0-alpha.1 (workspace store v3) dropped `Workspace.path`: a workspace
 * now owns an environment and its directory is that default environment's
 * main directory — `workspaceRegistry.environments.mainDirectory(
 * workspace.defaultEnvironmentId)`, the value the Host also exposes as
 * `WorkspaceView.path`. Runtimes 0.2.3–0.3.x still put the directory on the
 * row as `path`; that shape stays the fallback, so both live on one code path.
 *
 * Never throws. A row that cannot be resolved yields `{root: null, reason}` with
 * the cause (a missing `defaultEnvironmentId`, a missing
 * `workspaceRegistry.environments`, a throwing `mainDirectory()`, …) so the
 * caller can report it and skip the row. It never guesses another directory.
 * @param workspace - one row from `workspaceRegistry.list()`.
 * @param registry - the `workspaceRegistry` service, or undefined.
 * @returns `{root, reason}`; `root` is null when no directory can be resolved.
 */
export function workspaceRootOf(workspace, registry) {
  try {
    if (workspace === null || typeof workspace !== 'object') {
      return { root: null, reason: 'the workspaceRegistry row is not an object' };
    }
    const legacy = typeof workspace.path === 'string' && workspace.path.length > 0 ? workspace.path : null;
    let reason = 'the workspace row has no defaultEnvironmentId';
    const environmentId = workspace.defaultEnvironmentId;
    if (typeof environmentId === 'string' && environmentId.length > 0) {
      let environments = null;
      let lookupFailed = false;
      try {
        environments = registry?.environments ?? null;
      } catch (error) {
        lookupFailed = true;
        reason = `workspaceRegistry.environments is not readable: ${error?.message ?? String(error)}`;
      }
      if (!lookupFailed) {
        if (environments === null) {
          reason = 'workspaceRegistry.environments is not available';
        } else if (typeof environments.mainDirectory !== 'function') {
          reason = 'workspaceRegistry.environments.mainDirectory is not a function';
        } else {
          try {
            const directory = environments.mainDirectory(environmentId);
            if (typeof directory === 'string' && directory.length > 0) return { root: directory, reason: null };
            reason = `workspaceRegistry.environments.mainDirectory(${JSON.stringify(environmentId)}) returned no directory`;
          } catch (error) {
            reason = `workspaceRegistry.environments.mainDirectory(${JSON.stringify(environmentId)}) failed: ${error?.message ?? String(error)}`;
          }
        }
      }
    }
    if (legacy !== null) return { root: legacy, reason: null };
    return { root: null, reason: `${reason}; the workspace row has no legacy path` };
  } catch (error) {
    return { root: null, reason: `workspace directory resolution failed: ${error?.message ?? String(error)}` };
  }
}

/**
 * The order-stable dedupe key of one directory path.
 *
 * g-112 rework: normalise the **shape** — both separators, repeated separators,
 * trailing separators, `.` segments and the case of a Windows drive letter —
 * so `/a//b/`, `/a/./b` and `/a/b` count once while the first spelling stays
 * the layer's root. This is deliberately not `fs.realpath`/`fs.stat`: the
 * kernel is pure, and symlink or case-insensitive-filesystem identity is a
 * filesystem fact, not a shape fact. DSH stores environment resources as
 * physical paths, so real duplicates are normally already identical in shape.
 * @param path - one directory path.
 * @returns the dedupe key.
 */
function directoryKeyOf(path) {
  const forward = path.replace(/\\/g, '/');
  const unc = forward.startsWith('//');
  const absolute = forward.startsWith('/');
  const parts = forward.split('/').filter((part) => part.length > 0 && part !== '.');
  let value = `${unc ? '//' : absolute ? '/' : ''}${parts.join('/')}`;
  if (/^[A-Za-z]:/.test(value)) value = value[0].toLowerCase() + value.slice(1);
  return value.length > 0 ? value : '/';
}

/**
 * The reason one candidate directory path may not be layered, or null.
 * @param path - the candidate directory path.
 * @param where - the field name to name in the message.
 * @returns a sentence naming the refusal, or null when the path is usable.
 */
function directoryPathProblem(path, where) {
  try {
    validateWorkspaceRoot(path, where);
    return null;
  } catch (error) {
    return error?.message ?? String(error);
  }
}

/**
 * The ordered directory layers one session/workspace resolves to.
 *
 * DSH 0.4.0-alpha.1 stores a Session's followed environment id in its log (the
 * `environment` projection); the environment's `resources` array is the ordered
 * list this goal layers. The caller passes the recorded id as
 * `environmentId`; when none is given the workspace's `defaultEnvironmentId` is
 * used. Runtimes that expose no `environments.get` (0.2.3–0.3.x, and the
 * g-111 environment face) fall back to `mainDirectory(id)` (one directory) and
 * then to the legacy `workspace.path` row — the exact g-111 resolution.
 *
 * Never throws. A missing field, a throwing `get`/`mainDirectory`, or a
 * malformed resource is reported per entry (`problem`) and never guessed away:
 * the returned list is the only set the caller may read or write.
 * @param workspace - one row from `workspaceRegistry.list()`.
 * @param registry - the `workspaceRegistry` service, or undefined.
 * @param environmentId - the session-recorded environment id, or undefined.
 * @returns `{environmentId, source, directories, reason}`. Each directory is
 *   `{root, path, problem}` (`root` is null when the path is unusable).
 */
export function workspaceDirectoriesOf(workspace, registry, environmentId) {
  const empty = (reason, source = null, envId = null) => ({
    environmentId: envId,
    source,
    directories: [],
    reason,
  });
  try {
    if (workspace === null || typeof workspace !== 'object') {
      return empty('the workspaceRegistry row is not an object');
    }
    const legacy = typeof workspace.path === 'string' && workspace.path.length > 0 ? workspace.path : null;
    let envId = typeof environmentId === 'string' && environmentId.length > 0 ? environmentId : null;
    if (envId === null) {
      const declared = workspace.defaultEnvironmentId;
      if (typeof declared === 'string' && declared.length > 0) envId = declared;
    }
    if (envId === null) {
      if (legacy !== null) {
        return { environmentId: null, source: 'legacy', directories: [{ root: legacy, path: legacy, problem: null }], reason: null };
      }
      return empty('the workspace row has no defaultEnvironmentId; the workspace row has no legacy path');
    }

    let environments = null;
    let lookupFailed = false;
    let reason = null;
    try {
      environments = registry?.environments ?? null;
    } catch (error) {
      lookupFailed = true;
      reason = `workspaceRegistry.environments is not readable: ${error?.message ?? String(error)}`;
    }
    if (!lookupFailed) {
      if (environments === null) reason = 'workspaceRegistry.environments is not available';
      else if (typeof environments.get === 'function') {
        let environment = null;
        try {
          environment = environments.get(envId);
        } catch (error) {
          return empty(
            `workspaceRegistry.environments.get(${JSON.stringify(envId)}) failed: ${error?.message ?? String(error)}`,
            'environment',
            envId,
          );
        }
        if (environment === null || environment === undefined || typeof environment !== 'object') {
          return empty(
            `workspaceRegistry.environments.get(${JSON.stringify(envId)}) returned no environment`,
            'environment',
            envId,
          );
        }
        const resources = environment.resources;
        if (!Array.isArray(resources)) {
          return empty(
            `workspaceRegistry.environments.get(${JSON.stringify(envId)}).resources is not an array`,
            'environment',
            envId,
          );
        }
        if (resources.length === 0) {
          return empty(
            `workspaceRegistry.environments.get(${JSON.stringify(envId)}) returned no directory resources`,
            'environment',
            envId,
          );
        }
        const directories = [];
        const seen = new Set();
        for (let index = 0; index < resources.length; index += 1) {
          const resource = resources[index];
          if (resource === null || resource === undefined || typeof resource !== 'object' || Array.isArray(resource)) {
            directories.push({ root: null, path: null, problem: `resources[${index}] is not a directory resource` });
            continue;
          }
          if (resource.kind !== 'dir') {
            directories.push({
              root: null,
              path: null,
              problem: `resources[${index}].kind is ${JSON.stringify(resource.kind)}, not "dir"`,
            });
            continue;
          }
          const path = resource.path;
          if (typeof path !== 'string' || path.length === 0) {
            directories.push({ root: null, path: null, problem: `resources[${index}].path is not a non-empty string` });
            continue;
          }
          const key = directoryKeyOf(path);
          if (seen.has(key)) continue;
          seen.add(key);
          const problem = directoryPathProblem(path, `resources[${index}].path`);
          if (problem !== null) {
            directories.push({ root: null, path, problem });
            continue;
          }
          directories.push({ root: path, path, problem: null });
        }
        return { environmentId: envId, source: 'environment', directories, reason: null };
      } else if (typeof environments.mainDirectory !== 'function') {
        reason = 'workspaceRegistry.environments.mainDirectory is not a function';
      } else {
        try {
          const directory = environments.mainDirectory(envId);
          if (typeof directory === 'string' && directory.length > 0) {
            return {
              environmentId: envId,
              source: 'mainDirectory',
              directories: [{ root: directory, path: directory, problem: null }],
              reason: null,
            };
          }
          reason = `workspaceRegistry.environments.mainDirectory(${JSON.stringify(envId)}) returned no directory`;
        } catch (error) {
          reason = `workspaceRegistry.environments.mainDirectory(${JSON.stringify(envId)}) failed: ${error?.message ?? String(error)}`;
        }
      }
    }
    // g-111 compatibility: an environment face that cannot answer leaves the
    // legacy `workspace.path` row as the one directory that still resolves.
    if (legacy !== null) {
      return { environmentId: envId, source: 'legacy', directories: [{ root: legacy, path: legacy, problem: null }], reason: null };
    }
    return empty(reason ?? 'the workspace directory could not be resolved', 'environment', envId);
  } catch (error) {
    return empty(`workspace directory resolution failed: ${error?.message ?? String(error)}`);
  }
}

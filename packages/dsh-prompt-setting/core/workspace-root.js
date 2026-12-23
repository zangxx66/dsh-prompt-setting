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

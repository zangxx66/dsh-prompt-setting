/**
 * Client-half assertions for stage 1C (the Prompt manager settings page).
 *
 * `client.js` is executed in a `node:vm` context with a stubbed module loader,
 * a stubbed `require`, a minimal hooks runtime, and a stubbed `fetch` router,
 * so the whole contract consumption is asserted without a browser and without
 * touching any real user config: the stub answers from memory, and the only
 * writes it can observe are the JSON bodies the page sent.
 *
 * Run: `node --test test/`
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test, { afterEach } from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
// The *host* copy of the reserved section name (CONTRACT.md §15.1). The client
// hardcodes the same literal because a browser module cannot import host code;
// the tests below compare the two, character for character, so the two copies
// cannot drift apart silently (g-015, requirement: 两侧常量不许漂移). Since
// g-058 the same rule covers the reserved name's **writable actions**
// (`RESERVED_WRITABLE_ACTIONS`), which the page carries as
// `RESERVED_SECTION_MODES`.
import { CUSTOM_SECTION_NAME, RESERVED_WRITABLE_ACTIONS } from '../core/custom.js';
// The **host** merge, used to build override fixtures that describe a server
// state the route could really produce (g-054): `mergeLayers` deduplicates by
// name across layers, so a hand-written `merged` list holding a same-name pair
// is a fixture no real `GET /overrides` can answer with.
import { RESERVED_STACK_SEPARATOR, mergeLayers, validateConfig } from '../core/overrides.js';

const here = dirname(fileURLToPath(import.meta.url));
const packageJson = JSON.parse(readFileSync(join(here, '..', 'package.json'), 'utf8'));
const clientSource = readFileSync(join(here, '..', 'client.js'), 'utf8');
/**
 * The **host** half, read as text (g-029).
 *
 * `index.js` is an ESM module with plugin side effects, so it is not imported
 * here: the one literal this file needs — the version the ping answers with —
 * is parsed out of the source instead, and then compared with `package.json`.
 * That comparison is the point: two copies a human keeps in sync are exactly
 * the copies that drift, so the test reads both files and says so.
 */
const indexSource = readFileSync(join(here, '..', 'index.js'), 'utf8');
const PLUGIN_VERSION_MATCH = indexSource.match(/^const PLUGIN_VERSION = '([^']*)';[ \t]*$/m);
/** `index.js`'s `PLUGIN_VERSION`, or `null` when the declaration is gone. */
const PLUGIN_VERSION = PLUGIN_VERSION_MATCH === null ? null : PLUGIN_VERSION_MATCH[1];
const NS = 'settings.promptSetting';
/** Every documented rejection code (CONTRACT.md §4.4) plus the route-level ones. */
const ERROR_CODES = [
  'invalid-json',
  'invalid-override',
  'missing-name',
  'name-too-long',
  'invalid-name',
  'unknown-action',
  'missing-text',
  'unexpected-text',
  'invalid-order',
  'unexpected-order',
  'unknown-layer',
  'workspace-unresolved',
  'override-not-found',
  'layer-not-writable',
  'text-too-large',
  'body-too-large',
  'assemble-failed',
  'trust-fence-unavailable',
  'not-found',
  'duplicate-name',
  // Stage 2 (CONTRACT.md Revision 4).
  'invalid-history-record',
  'history-unusable',
  'history-not-found',
  'missing-diff-selector',
  'invalid-diff-selector',
  'invalid-export',
  'unknown-export-schema',
  'missing-export-version',
  'unsupported-export-version',
  'missing-export-layers',
  'missing-export-layer',
  'invalid-export-layer',
  'unknown-import-mode',
  'import-verify-failed',
  'import-staging-failed',
  'import-commit-failed',
  // Revision 7 write face (CONTRACT.md §15.5–§15.7).
  'write-locked',
  'unsupported-action',
  'conflicting-query',
  // Revision 9 switch (CONTRACT.md §16.4).
  'invalid-interpolate-flag',
  'unresolvable-variable',
  'invalid-enabled',
  'variable-lookup-failed',
  // Revision 12 three-state spelling (CONTRACT.md §16.8).
  'invalid-state',
  // g-043 download region (CONTRACT.md §17.3/§17.7–§17.10).
  'invalid-region',
  'registry-invalid',
  'registry-unreachable',
  'registry-http-error',
  'registry-not-npm',
  'registry-unavailable',
  // Both preferences routes can answer this one (§17.4, §17.8).
  'preferences-unwritable',
];

/**
 * Minimal hooks runtime: index-addressed cells, effects collected per render.
 * @returns the React double plus render bookkeeping.
 */
function makeHooksRuntime(options = {}) {
  let cells = [];
  let cursor = 0;
  let refCursor = 0;
  let effects = [];
  /**
   * Every `useSyncExternalStore` subscription this render registered, and every
   * notification a store pushed through one (g-045). A case asserts on the
   * notification, not on the count: "the page re-read the snapshot when it
   * happened to re-render" is exactly the bug this seat exists to prevent.
   */
  const externalSubscriptions = [];
  const externalNotifications = [];
  // g-039 fourth round: a `useRef` whose `.current` the case can preset. React
  // assigns a ref's `.current` when it mounts the element; the double renders no
  // real DOM, so a case that wants to exercise a measuring code path hands in the
  // element it wants the ref to hold.
  const presetRefs = Array.isArray(options.refs) ? options.refs : [];
  /**
   * Whether `useEffect`'s dependency array is honoured (review R5).
   *
   * Off by default, because this harness is not React: a case renders, collects
   * the effects and runs them all, which is what every pre-R5 case means by
   * "flush". That default cannot express "the effect re-ran **because** its
   * dependency changed" — with it, deleting the array from the code under test
   * changes nothing and the test stays green. A case that needs that causality
   * asks for it explicitly and gets React's rule: an effect whose dependencies
   * are `Object.is`-equal to the previous render's does not run.
   */
  const enforceEffectDeps = options.enforceEffectDeps === true;
  /** React's own comparison: same length, `Object.is` per slot. */
  const sameDeps = (left, right) =>
    left.length === right.length && left.every((value, index) => Object.is(value, right[index]));
  const React = {
    createElement(type, props, ...children) {
      return {
        type,
        props: { ...(props || {}), children: children.length === 1 ? children[0] : children },
      };
    },
    useState(initial) {
      const index = cursor++;
      if (!(index in cells)) cells[index] = typeof initial === 'function' ? initial() : initial;
      const set = (next) => {
        cells[index] = typeof next === 'function' ? next(cells[index]) : next;
      };
      return [cells[index], set];
    },
    useEffect(fn, deps) {
      const index = cursor;
      cursor += 1;
      if (enforceEffectDeps && Array.isArray(deps)) {
        const previous = cells[index];
        cells[index] = deps.slice();
        if (Array.isArray(previous) && sameDeps(previous, deps)) return;
      }
      effects.push(fn);
    },
    useRef(initial) {
      const index = cursor++;
      if (!(index in cells)) {
        const preset = presetRefs[refCursor];
        refCursor += 1;
        cells[index] = { current: preset === undefined ? initial : preset };
      }
      return cells[index];
    },
    useSyncExternalStore(subscribe, getSnapshot) {
      cursor += 1;
      // Mirror React's mount behavior: subscribe once, then read the snapshot.
      // This is exactly the path a missing `ctx.locale.subscribe` would break.
      // g-045: the listener is **kept and really registered**, so a case can
      // prove a store notifies its subscribers instead of the page merely
      // re-reading the snapshot on some later render — which is the difference
      // the root's `data-build-*` attributes depend on (NOTES.md §122).
      const listener = () => {
        externalNotifications.push(getSnapshot());
      };
      externalSubscriptions.push({ getSnapshot, listener });
      subscribe(listener);
      return getSnapshot();
    },
    useId: () => 'test-id',
    Fragment: Symbol('Fragment'),
    // g-063 E1: the page's error boundary is a class component, so the double
    // needs the one base class React gives it. `setState` is here because a
    // boundary is allowed to use it; the page's own boundary only reads
    // `this.state` (it is driven by `getDerivedStateFromError`).
    Component: class Component {
      constructor(props) {
        this.props = props || {};
        this.state = {};
      }
      setState(next) {
        this.state = { ...this.state, ...(typeof next === 'function' ? next(this.state) : next) };
      }
    },
    // g-063: the two **object**-shaped component kinds. `forwardRef` is what the
    // Host's real `Button` / `Input` are, and `typeof` one of those is
    // `'object'` — the double has to publish the same shape, or the probe under
    // test would only ever be asked about function components.
    forwardRef(render) {
      return { $$typeof: FORWARD_REF_TYPE, render };
    },
    memo(type) {
      return { $$typeof: MEMO_TYPE, type };
    },
    // g-045: the lazy chunk boundary. `load()` is called on first expansion,
    // exactly as React calls it on first render; the loader double below
    // resolves synchronously, so one expansion is enough to get the real panel —
    // and a chunk that cannot be loaded hands back the page's own readable
    // failure component, which is what the boundary must render instead of a
    // blank tab.
    Suspense: SUSPENSE_TYPE,
    lazy(load) {
      const holder = { component: null, started: false };
      return {
        $$typeof: LAZY_TYPE,
        _resolveNode(props) {
          if (!holder.started) {
            holder.started = true;
            try {
              load().then((moduleObject) => {
                holder.component =
                  moduleObject && typeof moduleObject.default === 'function' ? moduleObject.default : null;
              });
            } catch {
              holder.component = null;
            }
          }
          return typeof holder.component === 'function' ? holder.component(props) : null;
        },
      };
    },
  };
  if (options.withoutReactLazy === true) {
    // g-045 degradation branch: a React without `lazy`/`Suspense` must leave the
    // page rendering (the tab says so) instead of taking the panel down.
    delete React.lazy;
    delete React.Suspense;
  }
  return {
    React,
    externalSubscriptions,
    externalNotifications,
    render(component, props) {
      cursor = 0;
      refCursor = 0;
      effects = [];
      const tree = component(props);
      const pending = effects;
      effects = [];
      return { tree, pending };
    },
    /**
     * The effects registered while {@link expandTree} walked the tree — i.e. the
     * ones a **wrapper** component's children registered, which `render`'s own
     * `pending` cannot see (it starts and ends before the walk). g-062's toaster
     * entry is exactly that shape: the registered component picks a child and the
     * child owns the interval.
     * @returns the collected effects, and clears them.
     */
    takeEffects() {
      const taken = effects;
      effects = [];
      return taken;
    },
  };
}

/**
 * The two element types the lazy chunk boundary produces (g-045).
 *
 * 「版本历史」 is mounted through `React.lazy` inside `React.Suspense`, and this
 * harness expands the tree by hand instead of scheduling a real render, so it
 * has to recognise both. They are module-level markers rather than locals of the
 * hooks double because {@link expandTree} — which walks the tree — needs them.
 */
const LAZY_TYPE = Symbol('react.lazy');
const SUSPENSE_TYPE = Symbol('react.suspense');
/**
 * The two object-shaped component brands (g-063).
 *
 * `Symbol.for(...)` on purpose: React registers its brands in the **global**
 * symbol registry, so this test-side spelling and whatever the page reads off
 * the Host's React are the same symbol — which is exactly the property the
 * production probe relies on when it falls back to `Symbol.for`.
 */
const FORWARD_REF_TYPE = Symbol.for('react.forward_ref');
const MEMO_TYPE = Symbol.for('react.memo');

/**
 * Expand function components into host nodes.
 *
 * The hooks runtime above calls one component directly; the page's atoms are
 * plain functions, so rendering them here is what lets a test click the real
 * `<button>` the fallback branch produced. Since g-045 a tab panel may also be a
 * **lazy chunk**: the loader double resolves `require.async` synchronously, so
 * the boundary collapses on first expansion instead of suspending.
 * @param node - an element, an array of children, or a leaf.
 * @returns the expanded tree.
 */
function expandTree(node) {
  if (node === null || node === undefined || typeof node !== 'object') return node;
  if (Array.isArray(node)) return node.map(expandTree);
  if (node.type !== null && typeof node.type === 'object' && node.type.$$typeof === LAZY_TYPE) {
    return expandTree(node.type._resolveNode(node.props));
  }
  // g-063: the official atoms are `forwardRef` (and `memo`) products — objects,
  // not functions — so the walk has to call their render function the way React
  // would, or a primitives-branch tree would stop expanding at the first atom.
  if (node.type !== null && typeof node.type === 'object' && node.type.$$typeof === FORWARD_REF_TYPE) {
    return expandTree(node.type.render(node.props, null));
  }
  if (node.type !== null && typeof node.type === 'object' && node.type.$$typeof === MEMO_TYPE) {
    return expandTree({ ...node, type: node.type.type });
  }
  if (typeof node.type === 'symbol') return expandTree(node.props ? node.props.children : null);
  if (typeof node.type === 'function') {
    // g-063 E1: React **instantiates** a class component instead of calling it,
    // and its `getDerivedStateFromError` is what turns a subtree throw into a
    // degraded render. Without this arm the page's error boundary could not be
    // exercised at all — a boundary bug would look exactly like a working one.
    if (isClassComponent(node.type)) return renderClassElement(node);
    return expandTree(node.type(node.props));
  }
  return { ...node, props: { ...node.props, children: expandTree(node.props.children) } };
}

/** Does React instantiate this component type rather than call it? */
function isClassComponent(type) {
  return (
    typeof type === 'function' && type.prototype !== undefined && typeof type.prototype.render === 'function'
  );
}

/**
 * The class-component arm of {@link expandTree}, including React's error
 * boundary contract, in React's own order: render, and when the **expanded**
 * children throw, take `getDerivedStateFromError`'s next state and render
 * again; only **after that render commits** does `componentDidCatch` run.
 *
 * The order is the point (g-063 review F2): a boundary that flips its
 * module-wide state only in the commit-phase hook has already re-rendered the
 * throwing atom, so a double that called `componentDidCatch` *before* the
 * second render would report such a boundary as working — and the "the flip
 * must happen before the re-render" mechanism would have no test protecting it.
 * A class without the static (an ordinary class component) passes the error
 * straight through, exactly as React does.
 * @param node - the class element.
 * @returns the expanded tree of whichever render won.
 */
function renderClassElement(node) {
  const instance = new node.type(node.props);
  instance.props = node.props;
  try {
    return expandTree(instance.render());
  } catch (error) {
    const derived =
      typeof node.type.getDerivedStateFromError === 'function' ? node.type.getDerivedStateFromError(error) : null;
    if (derived === null || derived === undefined) throw error;
    instance.state = { ...instance.state, ...derived };
    // Commit first: a second throw here propagates, which is what a real React
    // does with a fallback UI that throws as well.
    const committed = expandTree(instance.render());
    if (typeof instance.componentDidCatch === 'function') instance.componentDidCatch(error, { componentStack: '' });
    return committed;
  }
}

/**
 * Load `client.js` in a vm sandbox.
 * @param primitives - 'ok' to resolve primitives, 'throw' to make the require
 *   fail the way an unlisted package would.
 * @returns the registered descriptor plus the loader bookkeeping.
 */
/**
 * Every page this file mounted, so the timers a g-032 poll loop leaves behind
 * are stopped when its case ends. Without this a case that stubs a **running**
 * install would leave a live timer chain behind it, and the test process would
 * never see the event loop drain.
 */
const mountedPages = [];

afterEach(() => {
  for (const page of mountedPages.splice(0)) page.dispose();
});

function loadClient(primitives, options = {}) {
  /**
   * Every registration this sandbox saw, in order (g-045: the main bundle plus
   * one entry per chunk — a bundle may `load()` more than once, and the loader
   * keys chunks by `<id>/<file>`).
   */
  const registrations = [];
  const factoryEntries = new Map();
  /** Module-table id → exports, the way the real loader memoizes a factory. */
  const moduleTable = new Map();
  /** Chunk file name → its materialized exports (each chunk registers once). */
  const chunkModules = new Map();
  /** Every chunk file this page asked for, in request order. */
  const loadedChunkFiles = [];
  /** Chunk file names a case wants to answer with a rejection (g-045). */
  const chunkFailures = new Set(options.chunkFailures || []);
  const runtime = makeHooksRuntime(options);
  const sandbox = {
    window: {
      __ModuleLoader__: {
        load(entry) {
          registrations.push(entry);
          factoryEntries.set(entry.chunk === undefined ? entry.id : `${entry.id}/${entry.chunk}`, entry);
        },
      },
    },
    console,
  };
  sandbox.fetch = () => Promise.reject(new Error('fetch not stubbed'));
  // g-045: the page defers its chunk-load notification to a microtask, so the
  // sandbox gets one too — the real path is what the tests should exercise.
  sandbox.queueMicrotask = queueMicrotask;
  // g-032 gives the page a real timer loop (the install poll, and the「已用时」
  // ticker). The sandbox gets the host's own timers with a **floored delay**, so
  // a case that stubs a running install does not spend 1.5 s per poll: the
  // page's behaviour (wait, ask again) is unchanged, only the wait is — and
  // every handle is registered so `page.dispose()` can stop a loop a case no
  // longer needs (a live poll would otherwise outlive the test process).
  const pendingTimers = new Set();
  sandbox.setTimeout = (fn, ms) => {
    const id = setTimeout(fn, Math.min(Number.isFinite(ms) ? ms : 0, 5));
    pendingTimers.add(id);
    return id;
  };
  sandbox.clearTimeout = (id) => {
    pendingTimers.delete(id);
    return clearTimeout(id);
  };
  sandbox.setInterval = (fn, ms) => {
    const id = setInterval(fn, Math.min(Number.isFinite(ms) ? ms : 0, 5));
    pendingTimers.add(id);
    return id;
  };
  sandbox.clearInterval = (id) => {
    pendingTimers.delete(id);
    return clearInterval(id);
  };
  vm.createContext(sandbox);
  vm.runInContext(clientSource, sandbox, { filename: 'client.js' });
  const descriptor = registrations.find((entry) => entry.chunk === undefined);
  assert.ok(descriptor, 'client.js must register a lazy factory');
  // The primitives double keeps the atoms' *props* reachable (so a real button
  // can be clicked and a real `DiffBlock` call inspected) while rendering
  // nothing itself — the point is that this page's own markers survive the
  // primitives branch, not that the atoms draw anything.
  const diffBlockCalls = [];
  const atoms = {
    Button: (props) => runtime.React.createElement('button', props),
    Input: () => null,
    Tag: (props) => runtime.React.createElement('span', props),
    // g-063 H2/B5: the Host really exports this atom, but the page no longer
    // renders it (the tabs are hand-built under every renderer). The double stays
    // as the **counter-example probe**: if the official branch ever comes back,
    // its `data-tabs-class` marker appears in the tree and the H2 case goes red.
    SegmentedTabs: (props) =>
      runtime.React.createElement(
        'div',
        {
          role: 'tablist',
          'data-tabs-class': props.className === undefined ? '(none)' : props.className,
        },
        (props.items || []).map((item) =>
          runtime.React.createElement(
            'button',
            {
              key: item.value,
              type: 'button',
              'data-tab-value': item.value,
              'data-tab-key': 'primitives',
              onClick: () => props.onChange(item.value),
            },
            item.label,
          ),
        ),
      ),
    DiffBlock: (props) => {
      diffBlockCalls.push(props);
      return null;
    },
  };
  // g-062 (Revision 46): the proactive surface. `Toast` is a **separate**
  // capability from the atoms this page draws (the page probes `Button` for the
  // renderer and `Toast` for the toaster), so a case opts in explicitly — and a
  // case that does not is the "old Host" the plugin must degrade against.
  if (options.withToast === true) {
    atoms.Toast = (props) =>
      runtime.React.createElement('div', {
        'data-toast': props.text,
        'data-toast-hold': props.holdMs === undefined ? null : String(props.holdMs),
        // The real React strips `key` before the component sees it; this double
        // keeps it reachable, because "the same text replays only when remounted"
        // is a property of the key and nothing else here can pin it.
        'data-toast-key': typeof props.key === 'string' ? props.key : null,
        onClick: typeof props.onDone === 'function' ? props.onDone : undefined,
      });
  }
  const primitivesModule =
    primitives === 'ok'
      ? atoms
      : // 'icons' = the same module plus the sidebar's own icon components.
        primitives === 'icons'
        ? {
            ...atoms,
            IconFolderOpenRegular: () => null,
            IconFolderCloseRegular: () => null,
            IconTriangleRightFillRegular: () => null,
          }
        : null;
  /**
   * g-062 fix round: the **interop shapes** a CJS `require` of an ESM module
   * can hand back, so a case can pin what the probe does with each.
   *
   * `flat` (default) is the shape the platform's seed table really publishes
   * (named exports on the namespace itself). `default` is the
   * `__toESM(mod, 1)`-style wrapper the official client bundles normalize
   * (every named export sits one `.default` down). `flat-with-default` is the
   * trap: the atoms are there, so the *renderer* probe is satisfied, and the
   * `Toast` sits under `.default` — the exact pair the real machine reported
   * (`fallback` was not that pair, but the toast decision has to be right for
   * both). `empty-object` and `undefined` are the two "resolved but useless"
   * answers, and they must not be read as "the Host has a Toast".
   * @param shape - the interop shape to publish.
   * @param base - the flat namespace to wrap.
   * @returns what the sandbox's `require` answers with.
   */
  const inInteropShape = (shape, base) => {
    if (base === null) return null;
    if (shape === 'undefined') return undefined;
    if (shape === 'empty-object') return {};
    if (shape === 'default') return { default: base };
    if (shape === 'flat-with-default') return { ...base, default: atoms };
    return base;
  };
  const publishedModule = inInteropShape(
    options.primitivesShape || (options.unwrapAtoms === true ? 'default' : 'flat'),
    // g-063: a case can publish the atoms in the shape the **real** Host ships
    // them (`forwardRef` / `memo` objects, or an unusable look-alike) instead of
    // the plain function components every earlier case used. The callback gets
    // the default atoms and this sandbox's React double, and returns whatever
    // block should sit at the module's top level.
    typeof options.primitivesAtoms === 'function' ? options.primitivesAtoms(atoms, runtime.React) : primitivesModule,
  );
  /**
   * The loader's `require.async('./client.x.js')`, doubled (g-045).
   *
   * It does what the real one does, minus the network: reads the chunk from
   * disk, executes it **in this same sandbox** (so it registers itself and
   * builds its elements on the page's one `React` double) and answers with its
   * exports. The answer is a *synchronous* thenable because this harness expands
   * trees by hand; the page's own loading code is unchanged, and a rejection
   * still reaches it (see `chunkFailures`).
   * @param spec - the relative spec the page asked for (`./client.history.js`).
   * @returns a thenable resolving to the chunk's exports.
   */
  const requireAsync = (spec) => {
    const fileName = String(spec).replace(/^\.\//, '');
    loadedChunkFiles.push(fileName);
    if (chunkFailures.has(fileName)) {
      const failure = new Error(`chunk unavailable: ${fileName}`);
      return {
        then: (onLoaded, onFailed) => (typeof onFailed === 'function' ? onFailed(failure) : undefined),
      };
    }
    if (!chunkModules.has(fileName)) {
      let source;
      try {
        source = readFileSync(join(here, '..', fileName), 'utf8');
      } catch (error) {
        return {
          then: (onLoaded, onFailed) => (typeof onFailed === 'function' ? onFailed(error) : undefined),
        };
      }
      // g-045: a case can hand in the bytes the browser would have received
      // *differently* from the ones on disk — the one way to prove the page
      // compares what it really ran against what the host serves.
      if (typeof options.chunkSourceEdit === 'function') source = options.chunkSourceEdit(fileName, source);
      vm.runInContext(source, sandbox, { filename: fileName });
      const entry = factoryEntries.get(`${packageJson.name}/${fileName}`);
      assert.ok(entry, `${fileName} must register itself as a chunk of ${packageJson.name}`);
      chunkModules.set(fileName, entry.factory(requireFn));
    }
    const chunkExports = chunkModules.get(fileName);
    return { then: (onLoaded) => onLoaded(chunkExports) };
  };
  const requireFn = (name) => {
    if (name === 'react') return runtime.React;
    if (name === '@deepseek-ai/dsh-client-ui-primitives') {
      if (primitives === 'throw') throw new Error("Cannot find module '@deepseek-ai/dsh-client-ui-primitives'");
      return publishedModule;
    }
    // g-045: a chunk's one way back into the main bundle. The real loader
    // resolves the package id out of its module table, where the main factory
    // has already been materialized — hence "no cycle, ever".
    if (name === packageJson.name || name === `${packageJson.name}/client.js`) {
      return moduleTable.get(packageJson.name);
    }
    throw new Error(`unexpected require: ${name}`);
  };
  requireFn.async = requireAsync;
  // g-045 degradation branch: a loader with no chunk path at all (`require.async`
  // missing) must produce the readable card, not a throw.
  if (options.withoutRequireAsync === true) delete requireFn.async;
  const module = descriptor.factory(requireFn);
  moduleTable.set(packageJson.name, module);
  return {
    descriptor,
    module,
    sandbox,
    runtime,
    diffBlockCalls,
    registrations,
    loadedChunkFiles,
    /** Stop every timer this page's sandbox still holds. */
    stopTimers: () => {
      for (const id of pendingTimers) {
        clearTimeout(id);
        clearInterval(id);
      }
      pendingTimers.clear();
    },
  };
}

/**
 * `ctx.locale` shapes the plugin must survive. 'full' is the intended
 * contract; the other three are the failure modes the render-time guard
 * exists for.
 */
const LOCALE_SHAPES = ['full', 'bare', 'throwing', 'noRevision'];

/**
 * Mount the client half against a stubbed cordis context.
 * @param module - the descriptor `client.js` registered.
 * @param localeShape - one of {@link LOCALE_SHAPES}.
 * @param options - `declaredSlots`: the slots this Host actually declares. Omit
 *   it for "every slot is declared", which is what every pre-g-062 case means; an
 *   explicit list is how review C4's Host (the primitive without the slot) is
 *   expressed, because `slots.inject` is exactly "run once the declaration
 *   exists". `refusedSlots`: the slots this Host declares and then refuses to
 *   register into — review R1's third seat.
 * @returns the captured registration, dictionaries and live ctx.
 */
function mountClient(module, localeShape = 'full', options = {}) {
  let registeredSlot = null;
  /** Every slot name `slots.inject` was asked for, in order (g-086: the bar adds a second one). */
  const registeredSlots = [];
  const registrations = [];
  const dictionaries = [];
  const declaredSlots = Array.isArray(options.declaredSlots) ? options.declaredSlots : null;
  const refusedSlots = Array.isArray(options.refusedSlots) ? options.refusedSlots : null;
  const record = (ns, dict0, maybeDict) => {
    // g-092: the Host offers two registration shapes — `register(ns, { zh, en })` and
    // the single-language `register(ns, 'ja', dict)`. Both land in the same per-namespace
    // table, which is what the recorder mirrors: an object entry creates the table, a
    // single-language call merges into it (and a repeat of the same language throws,
    // exactly as the real service does).
    if (typeof dict0 === 'string') {
      let entry = dictionaries.find((item) => item.ns === ns);
      if (entry === undefined) {
        entry = { ns, dict: {} };
        dictionaries.push(entry);
      }
      if (entry.dict[dict0] !== undefined) throw new Error(`the locale namespace ${ns} already carries ${dict0}`);
      entry.dict = { ...entry.dict, [dict0]: maybeDict };
      return () => {};
    }
    dictionaries.push({ ns, dict: dict0 });
    return () => {};
  };
  const locale = {
    full: {
      register: record,
      bind: (ns) => (key) => dict(dictionaries, ns, key),
      subscribe: () => () => {},
      getSnapshot: () => ({ revision: 0 }),
    },
    // The service exists but exposes none of the methods we rely on.
    bare: {},
    // Every call throws — the shape a signature change would produce.
    throwing: {
      register: record,
      bind: (ns) => (key) => dict(dictionaries, ns, key),
      subscribe: () => {
        throw new Error('locale.subscribe is not a function');
      },
      getSnapshot: () => {
        throw new Error('locale.getSnapshot is not a function');
      },
    },
    // Snapshot present, but without the `revision` field.
    noRevision: {
      register: record,
      bind: (ns) => (key) => dict(dictionaries, ns, key),
      subscribe: () => () => {},
      getSnapshot: () => ({}),
    },
    // g-092 compatibility seat #1: an older Host that only knows the object form.
    // Every single-language call throws, so the extra languages must be dropped one
    // by one without failing apply.
    legacy: {
      register: (ns, dict0) => {
        if (typeof dict0 === 'string') throw new Error('the host refuses register(ns, locale, dict)');
        return record(ns, dict0);
      },
      bind: (ns) => (key) => dict(dictionaries, ns, key),
      subscribe: () => () => {},
      getSnapshot: () => ({ revision: 0 }),
    },
    // g-092 compatibility seat #2: the single-language form works for most locales but
    // the Host rejects one id — only that language may disappear.
    partial: {
      register: (ns, dict0, maybeDict) => {
        if (dict0 === 'ja') throw new Error('this host does not know ja');
        return record(ns, dict0, maybeDict);
      },
      bind: (ns) => (key) => dict(dictionaries, ns, key),
      subscribe: () => () => {},
      getSnapshot: () => ({ revision: 0 }),
    },
  }[localeShape];
  const ctx = {
    locale,
    slots: {
      inject(slot, thunk) {
        registeredSlot = slot;
        registeredSlots.push(slot);
        // The real service calls back only once the slot has been declared.
        if (declaredSlots !== null && !declaredSlots.includes(slot)) return () => {};
        thunk();
      },
      register(options, component) {
        // Review R1: a Host that declares the slot and refuses the entry is a
        // third, different fact from "no slot".
        if (refusedSlots !== null && refusedSlots.includes(options.name)) {
          throw new Error(`the host refused the ${options.name} registration`);
        }
        registrations.push({ options, component });
        return () => {};
      },
    },
    effect(factory) {
      return factory();
    },
  };
  module.apply(ctx);
  return { ctx, registeredSlot, registeredSlots, registrations, dictionaries };
}

/**
 * Resolve a key against the registered dictionaries (identity when missing).
 * @param dictionaries - every registered `{ns, dict}` record.
 * @param ns - the namespace to resolve in.
 * @param key - dictionary key.
 * @param language - `'zh'` (default, unchanged) or `'en'`. The default keeps
 *   every pre-existing test on the zh dictionary, bit for bit.
 * @returns the localized text, or the key itself when the table has no entry.
 */
function dict(dictionaries, ns, key, language = 'zh') {
  const entry = dictionaries.find((item) => item.ns === ns);
  const table = entry && entry.dict ? entry.dict[language] : undefined;
  return table && table[key] !== undefined ? table[key] : key;
}

/** Depth-first collect of element nodes matching a predicate. */
function collect(node, predicate, out = []) {
  if (node === null || node === undefined || typeof node !== 'object') return out;
  if (Array.isArray(node)) {
    for (const child of node) collect(child, predicate, out);
    return out;
  }
  if (predicate(node)) out.push(node);
  if (node.props) collect(node.props.children, predicate, out);
  return out;
}

/** Depth-first collect of every rendered string. */
function strings(node, out = []) {
  if (typeof node === 'string') {
    out.push(node);
    return out;
  }
  if (node === null || node === undefined || typeof node !== 'object') return out;
  if (Array.isArray(node)) {
    for (const child of node) strings(child, out);
    return out;
  }
  if (node.props) strings(node.props.children, out);
  return out;
}

/** Whether any rendered string contains `needle`. */
function hasText(tree, needle) {
  return strings(tree).some((text) => text.includes(needle));
}

/**
 * The stamp a reader in **this process's** time zone must see.
 *
 * Derived from the local `Date` getters and `getTimezoneOffset` — a different
 * code path than `client.js`, which asks `Intl` — so an equality assertion
 * tests the claim ("the page shows the reader's zone") instead of mirroring the
 * implementation. Portable by construction: run the suite under any `TZ` and
 * the expectation moves with it.
 * @param iso - the stored UTC ISO value.
 * @returns `YYYY-MM-DD HH:mm:ss GMT±h[:mm]` for the local zone.
 */
function localStampOf(iso) {
  const date = new Date(iso);
  const pad = (value) => String(value).padStart(2, '0');
  const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  const clock = `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
  const offset = -date.getTimezoneOffset();
  const sign = offset < 0 ? '-' : '+';
  const absolute = Math.abs(offset);
  const zone =
    absolute % 60 === 0
      ? `GMT${sign}${absolute / 60}`
      : `GMT${sign}${Math.floor(absolute / 60)}:${pad(absolute % 60)}`;
  return `${day} ${clock} ${zone}`;
}

/**
 * The export file name that one stored stamp must produce (Revision 18).
 *
 * Built from {@link localStampOf} — the same independent local derivation, not
 * the implementation — so the name and the visible stamp are asserted to agree
 * about the same instant while both staying portable across `TZ`.
 * @param iso - the stored UTC ISO value.
 * @returns `dsh-prompt-setting-YYYY-MM-DD-HH-mm-ss.json` for the local zone.
 */
function localFileNameOf(iso) {
  const [day, clock] = localStampOf(iso).split(' ');
  return `dsh-prompt-setting-${day}-${clock.replace(/:/g, '-')}.json`;
}

/** Read one marker attribute the page carries for on-machine inspection. */
function markerOf(tree, attribute) {
  const markers = collect(tree, (node) => node.props && node.props[attribute] !== undefined);
  assert.equal(markers.length, 1, `exactly one ${attribute} marker`);
  return markers[0].props[attribute];
}

/** The branch marker the page carries for on-machine inspection. */
function rendererOf(tree) {
  return markerOf(tree, 'data-renderer');
}

/** Exactly one node matching the predicate. */
function findOne(tree, predicate, what = 'node') {
  const found = collect(tree, predicate);
  assert.equal(found.length, 1, `exactly one ${what}`);
  return found[0];
}

/** The single node carrying `attribute === value`. */
function oneBy(tree, attribute, value) {
  return findOne(tree, (node) => node.props && node.props[attribute] === value, `${attribute}=${value}`);
}

/** The single node carrying `data-history-row` = value. */
function historyRowOf(tree, id) {
  return oneBy(tree, 'data-history-row', String(id));
}

/** Every rendered record row's id, in render order (the 「当前生效值」row is not one). */
function historyRowIds(tree) {
  return collect(tree, (node) => node.props && node.props['data-history-action'] !== undefined).map(
    (node) => node.props['data-history-row'],
  );
}

/** Click a tab: the strip is hand-built under every renderer, so it is one selector (g-063 H2). */
function clickAnyTab(tree, value) {
  const node = findOne(
    tree,
    (candidate) => candidate.type === 'button' && candidate.props['data-tab-value'] === value,
    `tab ${value}`,
  );
  node.props.onClick();
}

/** The five first-level tabs, in render order, as their `data-tab-value`s. */
function mainTabs(tree) {
  return collect(tree, (node) => node.type === 'button' && node.props['data-tab-key'] === 'main').map(
    (node) => node.props['data-tab-value'],
  );
}

/** The one first-level tab list element (the container carrying `data-region`). */
function tabList(tree) {
  return oneBy(tree, 'data-region', 'tabs');
}

/** The single rendered tab panel: a page renders exactly one at a time. */
function tabPanel(tree) {
  return oneBy(tree, 'data-region', 'tab-panel');
}

/**
 * Open one first-level tab. Selection is by value alone: the strip is the
 * hand-built one under every renderer (g-063 H2), and the six values `mine` /
 * `presets` / `overview` / `history` / `backup` / `advanced` occur on exactly one
 * control each.
 */
async function openTab(page, value, from) {
  const tree = from === undefined ? await page.flush() : from;
  clickAnyTab(tree, value);
  return page.flush();
}

/** Install a fake download surface (`document` / `Blob` / `URL`) in the sandbox. */
function installDownloader(page, { blob = true } = {}) {
  const clicks = [];
  const revoked = [];
  const sandbox = page.loaded.sandbox;
  sandbox.document = {
    createElement(tag) {
      const node = {
        tag,
        href: '',
        download: '',
        rel: '',
        click() {
          clicks.push({ href: node.href, download: node.download });
        },
      };
      return node;
    },
    body: { appendChild() {}, removeChild() {} },
  };
  if (blob) {
    sandbox.Blob = function Blob(parts, options) {
      this.parts = parts;
      this.type = options ? options.type : '';
    };
    sandbox.URL = {
      createObjectURL: () => {
        revoked.push('created');
        return 'blob:test-1';
      },
      revokeObjectURL: (url) => revoked.push(url),
    };
  }
  return { clicks, revoked };
}

/** A fake `File`-like object for the file input. */
function fakeFile(text, name = 'export.json') {
  return { name, text: () => Promise.resolve(text) };
}

/** Click the single button matching every attribute pair. */
function clickButton(tree, attrs) {
  const node = findOne(
    tree,
    (candidate) =>
      candidate.type === 'button' &&
      Object.entries(attrs).every(([key, value]) => candidate.props[key] === value),
    `button ${JSON.stringify(attrs)}`,
  );
  assert.notEqual(node.props.disabled, true, `button ${JSON.stringify(attrs)} must be enabled`);
  node.props.onClick();
}

/** Fire a tab click inside one tab group. */
function clickTab(tree, group, value) {
  const node = findOne(
    tree,
    (candidate) =>
      candidate.type === 'button' &&
      candidate.props['data-tab-key'] === group &&
      candidate.props['data-tab-value'] === value,
    `tab ${group}=${value}`,
  );
  node.props.onClick();
}

/** Drive a controlled input the way React would. */
function typeInto(tree, role, value) {
  const node = oneBy(tree, 'data-role', role);
  node.props.onChange({ target: { value } });
}

/** Every section row's 「编辑」 switch, as `[section name, aria-expanded]` pairs. */
function editSwitches(tree) {
  return collect(
    tree,
    (node) => node.type === 'button' && node.props['data-action'] === 'edit',
  ).map((node) => [node.props['data-section-name'], node.props['aria-expanded']]);
}

/** Every write the page attempted (PUT / DELETE), whatever the outcome. */
function writeCalls(page) {
  return page.router.calls.filter((call) => call.init && (call.init.method === 'PUT' || call.init.method === 'DELETE'));
}

/** Flush microtasks until the async effects settle. */
async function settle() {
  for (let i = 0; i < 10; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

/**
 * A `fetch` router backed by in-memory responses.
 * @param responses - path → response (`{status, payload}`, `Error`, or a
 *   function returning one of those).
 * @returns the stub plus the recorded calls.
 */
function makeRouter(responses) {
  const calls = [];
  const table = { ...responses };
  const fetchStub = (url, init) => {
    const target = String(url);
    calls.push({ url: target, init: init || null });
    const path = target.split('?')[0];
    const entry = table[path];
    if (entry === undefined) return Promise.reject(new Error(`no stub for ${target}`));
    const resolved = typeof entry === 'function' ? entry(target, init || {}) : entry;
    if (resolved instanceof Error) return Promise.reject(resolved);
    if (typeof resolved === 'string') {
      return Promise.resolve({ ok: true, status: 200, text: () => Promise.resolve(resolved) });
    }
    const status = resolved.status === undefined ? 200 : resolved.status;
    return Promise.resolve({
      ok: resolved.ok === undefined ? status < 400 : resolved.ok,
      status,
      text: () => Promise.resolve(JSON.stringify(resolved.payload === undefined ? resolved : resolved.payload)),
    });
  };
  return {
    calls,
    fetchStub,
    set(path, response) {
      table[path] = response;
    },
  };
}

/**
 * Mount the page with a stubbed transport and run the first load.
 * @param options - `responses`, `useSessions`, `useWorkspaces`, `primitives`,
 *   `localeShape`, `t`, `language` (`'zh'` default, `'en'` to bind the en
 *   dictionary). Passing an explicit `t` still wins.
 * @returns the page harness (`zh` is the registered zh table, `text` the table
 *   of the language actually bound).
 */
function makePage(options = {}) {
  const loaded = loadClient(options.primitives || 'throw', options);
  // g-039 fourth round: extra `window` facts a measuring case needs
  // (`innerHeight`, `getComputedStyle`). Merged, never replaced: the loader
  // double is still there.
  if (options.window !== undefined) Object.assign(loaded.sandbox.window, options.window);
  // g-039 fifth round: the page-level scroll lock reads `document.body.style`.
  if (options.document !== undefined) loaded.sandbox.document = options.document;
  // Revision 18: an engine with no `Intl` must still stamp a time and name a
  // file — the fallback is part of the contract, so a case can ask for that
  // engine instead of trusting a branch no one has run.
  if (options.withoutIntl === true) loaded.sandbox.Intl = undefined;
  const mounted = mountClient(loaded.module, options.localeShape || 'full', options);
  const router = makeRouter(options.responses || {});
  loaded.sandbox.fetch = router.fetchStub;
  const language = options.language === undefined ? 'zh' : options.language;
  const props = {
    t: options.t || ((key) => dict(mounted.dictionaries, NS, key, language)),
    ...mounted.registrations[0].options.inject(),
  };
  if (options.useSessions !== undefined) props.useSessions = options.useSessions;
  if (options.useWorkspaces !== undefined) props.useWorkspaces = options.useWorkspaces;
  const component = mounted.registrations[0].component;
  const draw = () => expandTree(loaded.runtime.render(component, props).tree);
  const scopeToggleOf = (tree) =>
    collect(
      tree,
      (node) => node.type === 'button' && node.props && node.props['data-action'] === 'scope-toggle',
    );
  const flush = async () => {
    const pending = loaded.runtime.render(component, props).pending;
    for (const effect of pending) effect();
    await settle();
    let tree = draw();
    // g-016: the「查看范围」picker ships collapsed. A case that asserts its
    // internals (search / tree / paging / pinned / keyboard) opts into
    // `scopeOpen: true` and gets the same click a user makes —「更改」— before
    // every read. Selection shuts the picker again, so the click is repeated
    // per flush instead of being done once at mount; the assertions below are
    // unchanged, only the way in is.
    if (options.scopeOpen === true) {
      const toggle = scopeToggleOf(tree);
      if (toggle.length === 1 && toggle[0].props['aria-expanded'] === false) {
        toggle[0].props.onClick();
        tree = draw();
      }
    }
    return tree;
  };
  const tables = mounted.dictionaries.length > 0 ? mounted.dictionaries[0].dict : {};
  const zh = tables.zh || {};
  const page = {
    loaded,
    mounted,
    router,
    props,
    draw,
    flush,
    zh,
    language,
    text: tables[language] || {},
    /** Stop the page's timers: a case that leaves an install "running" is done. */
    dispose: () => loaded.stopTimers(),
  };
  mountedPages.push(page);
  return page;
}

/**
 * `makePage` with the「查看范围」picker already open.
 *
 * This is the g-016 compatibility door for the cases that existed before the
 * picker collapsed: they assert the search box, the ARIA tree, paging, the
 * pinned entries and the degraded paths, and they keep asserting exactly that —
 * they just click「更改」first. `NOTES.md` §94 maps every case. New cases that
 * assert the collapsed default use `makePage` directly.
 * @param options - the same options as {@link makePage}.
 * @returns the page harness.
 */
function makeOpenPage(options = {}) {
  return makePage({ ...options, scopeOpen: true });
}

// #region fixtures (shapes copied from CONTRACT.md; no real config involved)

/** `GET /prompt-setting/snapshot` payload covering all four origins. */
function snapshotFixture(over = {}) {
  return {
    ok: true,
    mounted: true,
    generatedAt: '2024-01-01T00:00:00.000Z',
    frozen: false,
    frozenSection: null,
    frozenReason: null,
    frozenScope: 'global',
    frozenScopeReason: null,
    base: {
      sections: [
        { name: 'harness:identity', index: 0, text: 'identity base', complete: false },
        { name: 'project:alpha', index: 1, text: 'alpha base', complete: false },
        { name: 'project:beta', index: 2, text: 'beta base', complete: false },
      ],
    },
    effective: {
      sections: [
        {
          name: 'harness:identity',
          index: 0,
          text: 'identity base',
          applied: false,
          overridable: true,
          reason: null,
          overrideLayer: null,
          action: null,
          origin: 'registered',
        },
        {
          name: 'project:alpha',
          index: 1,
          text: 'alpha overridden',
          applied: true,
          overridable: true,
          reason: null,
          overrideLayer: 'user',
          action: 'replace',
          origin: 'registered',
        },
        {
          name: 'extra:appended',
          index: 2,
          text: 'appended text',
          applied: true,
          overridable: true,
          reason: null,
          overrideLayer: 'user',
          action: 'append',
          origin: 'appended',
        },
        {
          name: 'companion:extra',
          index: 3,
          text: 'added downstream',
          applied: false,
          overridable: true,
          reason: null,
          overrideLayer: null,
          action: null,
          origin: 'downstream-added',
        },
        {
          name: 'ghost:section',
          index: null,
          text: '',
          applied: false,
          overridable: true,
          reason: 'no section or override with this name',
          overrideLayer: null,
          action: 'replace',
          origin: 'unmatched-override',
        },
      ],
    },
    // 0.2.3's second view and the cumulative admission history (g-100).
    contexts: {
      sections: [
        { name: 'runtime:model', order: 10, text: 'deepseek-flash', required: false },
      ],
    },
    committed: {
      available: true,
      reason: null,
      sections: [
        { name: 'harness:identity', order: -1000, text: 'identity base' },
        { name: 'project:alpha', order: 1000, text: 'alpha overridden' },
      ],
      complete: false,
      needsRebuild: false,
      messages: [
        {
          seq: 7,
          turn: 1,
          step: 1,
          surfaceOp: 'append',
          reset: false,
          complete: false,
          sections: [
            {
              name: 'project:alpha',
              state: 'active',
              order: 1000,
              contentIndex: 0,
              noticeIndex: [1],
              text: 'alpha overridden',
              notices: ['The following replaces the earlier instructions from project:alpha.'],
            },
          ],
          text: 'alpha overriddenThe following replaces the earlier instructions from project:alpha.',
        },
      ],
    },
    rendered: 'identity base\n\nalpha overridden\n\nappended text\n\nadded downstream',
    renderedResolved: true,
    unresolvedVariables: [],
    layers: {
      user: { enabled: true, path: '/home/u/.dsh/prompt-setting/overrides.json', reason: null },
      workspace: {
        enabled: false,
        path: null,
        reason: 'no ?session= was supplied, so the workspace layer is inactive for this view',
      },
      // Revision 9: the switch, as the host reports it. The fixture default is
      // the shipped default — OFF, with neither layer stating anything.
      interpolate: { effective: false, user: null, workspace: null },
    },
    experiments: { E1: 'e1' },
    ...over,
  };
}

/**
 * `GET /prompt-setting/update-check` payload (g-030).
 *
 * The default is the quiet case: the switch is on (`enabled: true`) and upstream
 * is not ahead (`hasUpdate: false`), which is exactly what must render **nothing**.
 * @param over - fields to override.
 * @returns the payload.
 */
function updateFixture(over = {}) {
  return {
    ok: true,
    enabled: true,
    current: '0.1.5',
    latest: null,
    hasUpdate: false,
    releaseUrl: null,
    publishedAt: null,
    checkedAt: '2024-01-01T00:00:00.000Z',
    cached: false,
    error: null,
    ...over,
  };
}

/** The banner's payload: a confirmed newer release with its release page. */
function updateAvailableFixture(over = {}) {
  return updateFixture({
    latest: '0.9.9',
    hasUpdate: true,
    releaseUrl: 'https://github.com/zangxx66/dsh-prompt-setting/releases/tag/v0.9.9',
    publishedAt: '2024-06-01T00:00:00.000Z',
    ...over,
  });
}

/**
 * `GET /prompt-setting/assembly-status` payload (g-062).
 *
 * The default is the "nothing observed yet" shape: the switch on, no session
 * named and therefore no record. A case that renders a notice passes `record`.
 * @param over - fields to override.
 * @returns the payload.
 */
function assemblyFixture(over = {}) {
  return {
    ok: true,
    enabled: true,
    session: null,
    record: null,
    counts: { sessions: 0, notices: 0, droppedNotices: 0, writes: 0, rejectedProbes: 0, noticeSeq: 0 },
    basis: {
      assembly: 'plugin-return',
      delivery: 'surface-system-message',
      httpObservable: false,
      outerRewritePossible: true,
    },
    ...over,
  };
}

/**
 * One g-062 notice, as the host serializes it.
 * @param over - fields to override.
 * @returns the notice.
 */
function assemblyNoticeFixture(over = {}) {
  return {
    id: 'n1',
    kind: 'first-assembly',
    at: 1700000000000,
    turn: 1,
    step: 1,
    configured: true,
    assembly: { state: 'assembled', assembled: true, digest: 'abcd1234', length: 4, expectedDigest: 'abcd1234' },
    delivery: { state: 'delivered', at: 1700000000100, seq: 12, surfaceOp: 'append', textMatched: true },
    assemblyBasis: 'plugin-return',
    probe: false,
    ...over,
  };
}

/**
 * `GET /prompt-setting/download-region` payload (g-043).
 *
 * The default is the **pre-detection** shape a g-043 host answers with when the
 * region was already stored: the shipped source, and `detected:false` because no
 * probe decided it. The two fields that change the copy — `detected` and a
 * `custom` `error` — are what the cases below drive.
 * @param over - fields to override.
 * @returns the payload.
 */
function regionFixture(over = {}) {
  return {
    ok: true,
    region: 'default',
    registry: 'https://registry.npmjs.org/',
    custom: null,
    detected: false,
    stored: true,
    error: null,
    probed: false,
    ...over,
  };
}

/** `GET /prompt-setting/overrides` payload. */
function overridesFixture(over = {}) {
  return {
    ok: true,
    user: {
      layer: 'user',
      enabled: true,
      path: '/home/u/.dsh/prompt-setting/overrides.json',
      reason: null,
      overrides: [{ name: 'project:alpha', action: 'replace', text: 'alpha overridden' }],
    },
    workspace: {
      layer: 'workspace',
      enabled: false,
      path: null,
      reason: 'no ?session= was supplied, so the workspace layer is inactive for this view',
      overrides: [],
    },
    merged: {
      overrides: [{ name: 'project:alpha', action: 'replace', text: 'alpha overridden', layer: 'user' }],
    },
    ...over,
  };
}

/**
 * A `GET /prompt-setting/overrides` payload whose layer views and `merged` list
 * describe the same two files.
 *
 * Each view holds **that layer's own** entries, and `merged` is produced by the
 * host's own `mergeLayers` instead of being written out here — so no fixture can
 * state a same-name-across-layers pair the real route would have deduplicated,
 * which is exactly the shape that hid g-054. Entries are given the way a layer
 * file holds them (no `layer` field); the views carry them verbatim.
 * @param user - the user layer's raw overrides (`[]` for "nothing stored").
 * @param workspace - the workspace layer's raw overrides.
 * @returns the payload.
 */
function layeredOverrides(user = [], workspace = []) {
  const userConfig = validateConfig({ version: 1, overrides: user });
  const workspaceConfig = workspace.length === 0 ? null : validateConfig({ version: 1, overrides: workspace });
  return overridesFixture({
    user: {
      layer: 'user',
      enabled: true,
      path: '/home/u/.dsh/prompt-setting/overrides.json',
      reason: null,
      overrides: userConfig.overrides,
    },
    workspace: {
      layer: 'workspace',
      enabled: workspaceConfig !== null,
      path: workspaceConfig === null ? null : '/home/w/.dsh-prompt-setting/overrides.json',
      reason:
        workspaceConfig === null
          ? 'no ?session= was supplied, so the workspace layer is inactive for this view'
          : null,
      overrides: workspaceConfig === null ? [] : workspaceConfig.overrides,
    },
    merged: { overrides: mergeLayers(userConfig, workspaceConfig).overrides },
  });
}

/** `GET /prompt-setting/history` payload: two records for one section. */
function historyFixture(over = {}) {
  const digest = (text) => ({ text, hash: `h-${text.length}`, bytes: text.length });
  return {
    ok: true,
    layer: 'user',
    session: null,
    // g-038: the scope that located the file (a workspace's own log is located
    // by a session id) and the paging numbers the client reads back.
    scopeSession: null,
    path: '/home/u/.dsh/prompt-setting/history.jsonl',
    enabled: true,
    reason: null,
    retentionLimit: 100,
    pageLimit: 20,
    offset: 0,
    total: 2,
    pageCount: 1,
    hasMore: false,
    corrupt: 0,
    unreadable: null,
    lastError: null,
    records: [
      {
        id: '2',
        seq: 2,
        at: '2024-01-02T10:00:00.000Z',
        layer: 'user',
        session: null,
        action: 'replace',
        name: 'project:alpha',
        origin: 'import',
        before: digest('alpha base'),
        after: digest('alpha overridden'),
        entries: null,
        snapshot: [{ name: 'project:alpha', action: 'replace', hash: 'h-16', bytes: 16 }],
        note: 'import mode=merge status=replaced',
      },
      {
        id: '1',
        seq: 1,
        at: '2024-01-01T09:00:00.000Z',
        layer: 'user',
        session: null,
        action: 'replace',
        name: 'project:alpha',
        origin: 'ui',
        before: null,
        after: digest('alpha base'),
        entries: null,
        snapshot: [],
        note: null,
      },
    ],
    ...over,
  };
}

/** `GET /prompt-setting/diff` payload: one changed section, exact line ops. */
function diffFixture(over = {}) {
  return {
    ok: true,
    layer: 'user',
    session: null,
    scopeSession: null,
    historyPath: '/home/u/.dsh/prompt-setting/history.jsonl',
    scope: 'layer',
    from: {
      kind: 'history', label: '#1', layer: 'user', session: null,
      id: '1', seq: 1, at: '2024-01-01T09:00:00.000Z', action: 'replace', name: 'project:alpha',
    },
    to: {
      kind: 'history', label: '#2', layer: 'user', session: null,
      id: '2', seq: 2, at: '2024-01-02T10:00:00.000Z', action: 'replace', name: 'project:alpha',
    },
    sections: [
      { name: 'project:alpha', status: 'changed', before: { action: 'replace', hash: 'h1', bytes: 10 }, after: { action: 'replace', hash: 'h2', bytes: 16 } },
      { name: 'project:beta', status: 'same', before: { action: 'hide', hash: null, bytes: null }, after: { action: 'hide', hash: null, bytes: null } },
    ],
    sectionsCounts: { total: 2, changed: 1, added: 0, removed: 0, same: 1 },
    lines: {
      name: 'project:alpha',
      ops: [
        { type: 'equal', text: 'alpha', beforeLine: 1, afterLine: 1 },
        { type: 'delete', text: 'base', beforeLine: 2, afterLine: null },
        { type: 'insert', text: 'overridden', beforeLine: null, afterLine: 2 },
      ],
      stats: { added: 1, removed: 1, same: 1 },
      mode: 'lcs',
      crlfNormalized: false,
      truncated: false,
      textBefore: 'alpha\nbase',
      textAfter: 'alpha\noverridden',
    },
    lineReason: null,
    stats: { added: 0, removed: 0, changed: 1, same: 1, lineAdded: 1, lineRemoved: 1 },
    ...over,
  };
}

/** `GET /prompt-setting/export` payload (the document plus `ok`). */
function exportFixture(over = {}) {
  return {
    ok: true,
    schema: 'dsh-prompt-setting/export',
    version: 1,
    exportedAt: '2024-01-02T10:00:00.000Z',
    plugin: { name: 'dsh-prompt-setting', version: '0.1.5' },
    pluginVersion: '0.1.5',
    layers: {
      user: {
        layer: 'user',
        enabled: true,
        reason: null,
        overrides: [{ name: 'project:alpha', action: 'replace', text: 'alpha overridden' }],
      },
      workspace: { layer: 'workspace', enabled: false, reason: 'no ?session= was supplied', overrides: [] },
    },
    ...over,
  };
}

/** `POST /prompt-setting/import?dryRun=true` payload. */
function importPlanFixture(over = {}) {
  return {
    ok: true,
    dryRun: true,
    applied: false,
    mode: 'merge',
    session: null,
    schema: 'dsh-prompt-setting/export',
    exportedAt: '2024-01-02T10:00:00.000Z',
    layers: {
      user: {
        counts: { added: 1, replaced: 1, unchanged: 0, removed: 0, kept: 1 },
        changes: [
          { name: 'project:alpha', status: 'replaced', action: 'replace' },
          { name: 'panel:added', status: 'added', action: 'replace' },
        ],
        path: '/home/u/.dsh/prompt-setting/overrides.json',
        enabled: true,
      },
    },
    imported: ['user'],
    // g-074 att-002: the installation half the preview has to describe as well
    // (criterion 9). Shaped exactly like the route's own dry-run answer.
    workspaces: [
      {
        root: '/home/u/projects/alpha',
        counts: { added: 0, replaced: 1, unchanged: 0, removed: 0, kept: 2 },
        changes: [],
        path: '/home/u/projects/alpha/.dsh-prompt-setting/overrides.json',
        enabled: true,
      },
      {
        root: '/home/u/projects/beta',
        counts: { added: 0, replaced: 0, unchanged: 0, removed: 0, kept: 1 },
        changes: [],
        path: '/home/u/projects/beta/.dsh-prompt-setting/overrides.json',
        enabled: true,
      },
    ],
    workspaceTotals: { added: 0, replaced: 1, unchanged: 0, removed: 0, kept: 3 },
    importedWorkspaces: ['/home/u/projects/alpha'],
    presets: { path: '/home/u/.dsh/prompt-setting/presets.json', changed: true, presets: 3, applied: 1 },
    preferences: { path: '/home/u/.dsh/prompt-setting/preferences.json', changed: true, keys: ['updateCheck', 'downloadRegionRegistry'] },
    skipped: [{ layer: 'workspace', reason: 'layer "workspace" requires a "session" id', entries: 0 }],
    totals: { added: 1, replaced: 1, unchanged: 0, removed: 0, kept: 1 },
    unchanged: false,
    ...over,
  };
}

/** A valid export document, as the panel would hold it after an export. */
function exportDocument(over = {}) {
  const payload = exportFixture();
  delete payload.ok;
  return JSON.stringify({ ...payload, ...over }, null, 2);
}

/** Paths the page is allowed to call. */
const PATHS = {
  ping: '/prompt-setting/ping',
  snapshot: '/prompt-setting/snapshot',
  overrides: '/prompt-setting/overrides',
  history: '/prompt-setting/history',
  diff: '/prompt-setting/diff',
  // g-039: the version-history tab's only write.
  rollback: '/prompt-setting/rollback',
  export: '/prompt-setting/export',
  import: '/prompt-setting/import',
  interpolate: '/prompt-setting/interpolate',
  // g-030: the upstream update check and its on/off switch.
  updateCheck: '/prompt-setting/update-check',
  // g-043:「下载区域」— the choice, and the first-visit detection behind it.
  downloadRegion: '/prompt-setting/download-region',
  // g-032:「立即更新」— the install route, its status read and its cancel face.
  updateApply: '/prompt-setting/update-apply',
  updateApplyCancel: '/prompt-setting/update-apply/cancel',
  // g-060 (Revision 37): the preset library, and the two workspace actions.
  presets: '/prompt-setting/presets',
  presetsApply: '/prompt-setting/presets/apply',
  presetsUnapply: '/prompt-setting/presets/unapply',
  // g-082: the library's own tag set — one upsert and one cascading delete.
  presetsTags: '/prompt-setting/presets/tags',
  // g-062:「装配状态提示」— the observation read and its switch.
  assemblyStatus: '/prompt-setting/assembly-status',
};

/** The default stub table (every route the page may call on mount). */
function defaultResponses(over = {}) {
  return {
    [PATHS.ping]: {},
    [PATHS.snapshot]: { payload: snapshotFixture() },
    [PATHS.overrides]: { payload: overridesFixture() },
    [PATHS.history]: { payload: historyFixture() },
    [PATHS.diff]: { payload: diffFixture() },
    // g-039: the rollback response, the one write this tab can start.
    [PATHS.rollback]: {
      payload: {
        ok: true,
        rolledBack: true,
        layer: 'user',
        session: null,
        seq: 1,
        count: 1,
        overrides: [],
        effectiveFrom: 'next-turn',
        history: { ok: true, id: '3', seq: 3, dropped: 0, rewritten: false },
      },
    },
    [PATHS.export]: { payload: exportFixture() },
    [PATHS.import]: { payload: importPlanFixture() },
    // g-030: the shipped default — switch on, upstream not ahead, so the default
    // page renders no banner at all.
    [PATHS.updateCheck]: { payload: updateFixture() },
    // g-043: a host that has already stored a region — so the default page makes
    // one read and no probe, exactly like a second visit does.
    [PATHS.downloadRegion]: { payload: regionFixture() },
    // g-080: one stub serves both faces — `GET` reports the live variable table
    // (the default is the 0.2.1 line: `cwd` is gone), `PUT` reports the switch.
    [PATHS.interpolate]: {
      payload: {
        ok: true,
        variables: ['model', 'provider'],
        variablesError: null,
        interpolateCustom: true,
        layer: 'user',
        saved: { enabled: true },
        effectiveFrom: 'next-turn',
      },
    },
    // g-060: the preset library (CONTRACT.md §20.2).
    [PATHS.presets]: { payload: presetsFixture() },
    // g-062: nothing observed yet — the switch on, no session named.
    [PATHS.assemblyStatus]: { payload: assemblyFixture() },
    ...over,
  };
}

/** The urls of one route, in call order. */
function urlsFor(page, path) {
  return page.router.calls.filter((call) => call.url.startsWith(path)).map((call) => call.url);
}

/** A `useSessions` stub shaped like the renderer's selector hook. */
function sessionsHook(state) {
  return (selector) => selector(state);
}

/** `SessionListState` with one retained (current view) session. */
const SESSIONS_STATE = {
  ids: ['s1', 's2'],
  byId: {
    s1: { id: 's1', displayTitle: 'First', cwd: '/w/one', running: false, retainedBy: { mainView: 0 } },
    s2: { id: 's2', displayTitle: 'Second', cwd: '/w/two', running: true, retainedBy: { mainView: 1 } },
  },
  phase: 'ready',
};

/** A synthetic catalog of `count` sessions (ids in Host order, last one current). */
function manySessions(count) {
  const ids = [];
  const byId = {};
  for (let i = 1; i <= count; i += 1) {
    const id = `sess-${i}`;
    ids.push(id);
    byId[id] = {
      id,
      title: `Session ${i}`,
      displayTitle: `Session ${i}`,
      cwd: `/w/${i}`,
      running: i % 2 === 0,
      retainedBy: { mainView: i === count ? 1 : 0 },
    };
  }
  return { ids, byId, phase: 'ready' };
}

/** Three rows that separate the three searchable fields. */
const FILTER_SESSIONS = {
  ids: ['s1', 's2', 's3'],
  byId: {
    s1: { id: 's1', displayTitle: 'Alpha One', title: 'Alpha One', cwd: '/work/alpha', running: false, retainedBy: { mainView: 0 } },
    s2: { id: 's2', displayTitle: 'Beta Two', title: 'Beta Two', cwd: '/work/beta', running: true, retainedBy: { mainView: 1 } },
    s3: { id: 's3', displayTitle: 'Gamma Three', title: 'Gamma Three', cwd: '/work/gamma', running: false, retainedBy: { mainView: 0 } },
  },
  phase: 'ready',
};

/** Fill one `{name}` template the way the page does. */
function fillText(template, params) {
  return String(template).replace(/\{(\w+)\}/g, (match, key) => (params[key] === undefined ? match : String(params[key])));
}

/**
 * Every rendered session row: the flat (degraded) list marks rows
 * `session-option`, the workspace tree marks them `session-row`.
 */
function sessionOptions(tree) {
  return collect(
    tree,
    (node) =>
      node.props && (node.props['data-role'] === 'session-option' || node.props['data-role'] === 'session-row'),
  );
}

// #endregion

test('client: registers one settings.section entry with the plugin id', () => {
  const { module } = loadClient('throw');
  const { registeredSlots, registrations } = mountClient(module);
  // g-086 added a second, unrelated inject (`conversation.input.dock`); 0.2.2
  // added the optional nav glyph. The settings section is still registered
  // exactly once, and it is still the first thing the plugin asks for.
  assert.deepEqual([...registeredSlots], ['settings.section', 'settings.section.icon', 'conversation.input.dock', 'conversation.input.left', 'shell.overlay']);
  assert.equal(registrations.filter((entry) => entry.options.name === 'settings.section').length, 1);
  assert.equal(registrations.filter((entry) => entry.options.name === 'settings.section.icon').length, 1);
  const { options, component } = registrations[0];
  assert.equal(options.name, 'settings.section');
  assert.equal(options.id, 'prompt-setting');
  assert.equal(options.locale, NS);
  assert.equal(typeof component, 'function');
  assert.equal(options.order, 30);
});

test('client: the settings nav glyph carries the section id, a hand-drawn svg and the row size (0.2.2)', () => {
  const { module } = loadClient('throw');
  const { registrations } = mountClient(module);
  const icon = registrations.find((entry) => entry.options.name === 'settings.section.icon');
  assert.ok(icon, 'the icon entry is registered once the Host declares the slot');
  // The shell only renders a contribution whose id equals the settings.section
  // id; a different id would never appear.
  assert.equal(icon.options.id, 'prompt-setting');
  assert.equal(typeof icon.component, 'function');

  const element = icon.component({ size: 16, active: false });
  assert.equal(element.type, 'svg');
  assert.equal(element.props.viewBox, '0 0 24 24');
  // The shell owns the row colour (selected state included); the glyph must
  // inherit it, never hard-code a hue or a `color` style.
  assert.equal(element.props.stroke, 'currentColor');
  assert.equal(element.props.style.color, undefined);
  assert.equal(element.props['aria-hidden'], 'true');
  assert.equal(element.props.focusable, 'false');
  assert.equal(element.props.width, 16);
  assert.equal(element.props.height, 16);
  assert.equal(element.props.strokeWidth, 1.8, 'inactive rows use the shell glyph weight');
  assert.equal(icon.component({ size: 16, active: true }).props.strokeWidth, 2, 'selected rows get the same mild emphasis');
  // The shell may ask for any square edge; the drawing follows it rather than
  // pinning 16, and an absent/absurd size falls back to the shell default.
  assert.equal(icon.component({ size: 20, active: false }).props.width, 20);
  assert.equal(icon.component(undefined).props.width, 16);

  // Hand-drawn: the document outline, its fold, two text rows and the caret
  // editing the third row. All stroke-only, so nothing fills at 16 px.
  const paths = collect(element, (node) => node.type === 'path');
  assert.equal(paths.length, 5);
  for (const path of paths) assert.equal(typeof path.props.d, 'string');
});

test('client: injects the locale namespace thunk and declares the Host’s 8 dictionaries', () => {
  const { module } = loadClient('throw');
  const { registrations, dictionaries } = mountClient(module);
  // Spread first: the descriptor's array comes from the vm realm, so it is not
  // reference-equal to a host-realm literal under deepStrictEqual.
  assert.deepEqual([...module.inject], ['slots', 'locale']);
  assert.equal(dictionaries.length, 1);
  assert.equal(dictionaries[0].ns, NS);
  const tables = dictionaries[0].dict;
  const zh = tables.zh;
  const en = tables.en;
  assert.ok(zh && en, 'both baseline dictionaries registered');
  // g-092: the Host's 8 interface languages are all registered — the baseline two via
  // the object form, the other six one by one. The order is `LOCALES` order, and every
  // table carries the same key set (the generated `LOCALE_DICTS` drives the loop, so a
  // hand-written list here would be a second truth source).
  assert.deepEqual(Object.keys(tables), ['zh', 'en', 'ja', 'es', 'fr', 'de', 'ru', 'pt']);
  for (const name of Object.keys(tables)) {
    assert.deepEqual(Object.keys(tables[name]).sort(), Object.keys(zh).sort(), `${name}: same keys as zh`);
  }
  assert.notEqual(zh.nav, en.nav);
  // The nav label is registrant-localized, not hard-coded.
  assert.equal(registrations[0].options.label(), zh.nav);
});

test('client: an old Host that refuses the single-language form still applies with zh/en only (g-092)', () => {
  const { module } = loadClient('throw');
  const { dictionaries, registrations } = mountClient(module, 'legacy');
  // The extra-language registrations throw one by one; apply must survive (no white
  // screen) and the baseline must be intact.
  assert.ok(registrations.length >= 1, 'the plugin still registers its slots');
  assert.equal(registrations[0].options.name, 'settings.section');
  assert.equal(dictionaries.length, 1);
  assert.deepEqual(Object.keys(dictionaries[0].dict), ['zh', 'en'], 'only the baseline survives');
  assert.equal(registrations[0].options.label(), dictionaries[0].dict.zh.nav);
});

test('client: a Host that rejects one locale id drops only that language (g-092)', () => {
  const { module } = loadClient('throw');
  const { dictionaries } = mountClient(module, 'partial');
  // `ja` is refused by name; the other seven languages (and the baseline) are kept.
  assert.deepEqual(Object.keys(dictionaries[0].dict), ['zh', 'en', 'es', 'fr', 'de', 'ru', 'pt']);
});

test('client: every documented rejection code has distinct zh/en copy', () => {
  const { module } = loadClient('throw');
  const { dictionaries } = mountClient(module);
  const zh = dictionaries[0].dict.zh;
  const en = dictionaries[0].dict.en;
  for (const code of ERROR_CODES) {
    const key = `error.${code}`;
    assert.equal(typeof zh[key], 'string', `${key} has zh copy`);
    assert.equal(typeof en[key], 'string', `${key} has en copy`);
    assert.ok(zh[key].length > 0 && en[key].length > 0, `${key} is not empty`);
    assert.notEqual(zh[key], en[key], `${key} is actually translated`);
    // The copy must be prose, not the bare identifier it maps from.
    assert.notEqual(zh[key], code);
    assert.notEqual(en[key], code);
  }
});

test('client: an unresolvable primitives module degrades to the fallback renderer', async () => {
  const page = makePage({ responses: defaultResponses() });
  const tree = await page.flush();
  assert.equal(rendererOf(tree), 'fallback');
  // The failure reason is diagnostics: 「高级」 carries it (g-015 moved the
  // renderer self-check there), so it is not lost — it is just not permanent
  // chrome on a page whose subject is the user's prompt.
  const advanced = await openAdvanced(page);
  assert.ok(hasText(advanced, 'Cannot find module'), 'reason rendered');
  assert.equal(oneBy(advanced, 'data-primitives-failure', 'true').props['data-primitives-failure'], 'true');
});

test('client: a resolvable primitives module selects the primitives renderer', async () => {
  const page = makePage({ primitives: 'ok', responses: defaultResponses() });
  const tree = await page.flush();
  assert.equal(rendererOf(tree), 'primitives');
});

test('client: the page renders with no locale seat at all', async () => {
  const page = makePage({ responses: defaultResponses() });
  delete page.props.t;
  delete page.props.subscribeLocale;
  delete page.props.getLocaleRevision;
  const tree = await page.flush();
  assert.equal(rendererOf(tree), 'fallback');
  assert.equal(markerOf(tree, 'data-render-state'), 'ok');
});

// #region transport: the frozen REST contract, no real files touched

test('client: requests stay on the plugin prefix and report the renderer', async () => {
  const page = makePage({ responses: defaultResponses() });
  await page.flush();
  const urls = page.router.calls.map((call) => call.url);
  assert.ok(urls.includes(`${PATHS.ping}?renderer=fallback`), 'the stage 1A renderer report still happens');
  // g-032 adds one baseline request: the bare `GET /update-apply` that lets a
  // page which was reloaded mid-install resume following it. It is a **local**
  // request to this plugin's own prefix, so it does not weaken g-030's promise
  // that a closed switch means no request leaves the machine.
  //
  // g-043 adds one more of exactly that kind: `GET /download-region`, the read
  // that (on a first visit) lets the *host* decide the update source. Still one
  // request to this plugin's own prefix, and still none at all when the mirror
  // says the switch is off (asserted in the region section below).
  // g-065: the assembly-status notice moved to 「高级」, and its read follows the
  // block — so a mount that leaves the default tab open (「我的 Prompt」) issues
  // no assembly-status request at all, and the baseline set below does **not**
  // contain it. The tab's own section asserts the read happens when it opens.
  assert.equal(urlsFor(page, PATHS.assemblyStatus).length, 0, 'the default tab reads no assembly status (g-065)');
  // g-080 adds one more: `GET /interpolate`, the variable-name read the
  //「我的 Prompt」panel renders. It is the same cheap, local read (the host caches
  // the table per mount), and it is what keeps a retired `{{cwd}}` off the panel.
  assert.deepEqual(
    [...new Set(urls.map((url) => url.split('?')[0]))].sort(),
    [
      PATHS.downloadRegion,
      PATHS.interpolate,
      PATHS.overrides,
      PATHS.ping,
      PATHS.presets,
      PATHS.snapshot,
      PATHS.updateApply,
      PATHS.updateCheck,
    ],
  );
  // The global default: no `?session=`, so the workspace layer stays inactive.
  assert.deepEqual(urlsFor(page, PATHS.snapshot), [PATHS.snapshot]);
  assert.deepEqual(urlsFor(page, PATHS.overrides), [PATHS.overrides]);
});

// #region build stamp —「这一页跑的是哪个 bundle」(Revision 6)

/**
 * Independent recomputation of the build digest, straight from CONTRACT.md §14:
 * one ordered marker pair, BOM/CRLF normalized away, FNV-1a 32 over UTF-16 code
 * units. Written here rather than imported, so it can disagree with the page.
 * @param text - the bundle (or live factory) text.
 * @returns `{hash, size}` or `null`.
 */
function independentBuildFingerprint(text) {
  let value = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  value = value.replace(/\r\n?/g, '\n');
  const begin = '/* @build-fingerprint:begin */';
  const end = '/* @build-fingerprint:end */';
  const from = value.indexOf(begin);
  const to = value.indexOf(end);
  if (from === -1 || to === -1 || from >= to) return null;
  const region = value.slice(from + begin.length, to);
  let hash = 0x811c9dc5;
  for (let index = 0; index < region.length; index += 1) {
    hash = Math.imul(hash ^ region.charCodeAt(index), 0x01000193) >>> 0;
  }
  return { hash: hash.toString(16).padStart(8, '0'), size: region.length };
}

/**
 * The repository URL the fixture host reports (Revision 17).
 *
 * Deliberately a fixture constant, not a value derived from `package.json`: what
 * the client test must show is that the page renders **the ping's** URL. That
 * the ping's URL is the manifest's is asserted on the host side
 * (`test/host.test.mjs`), where the derivation lives.
 */
const FIXTURE_REPOSITORY_URL = 'https://github.com/zangxx66/dsh-prompt-setting';

/**
 * The ping body a host serving `clientBuild` answers with.
 *
 * Since g-029 the same body also carries the version, and its default is the
 * version `index.js` really declares: a fixture that hard-coded one would go on
 * passing after the two copies drifted apart, which is the failure this whole
 * goal exists to prevent. Revision 17 adds `repositoryUrl` to the same body.
 * @param launchKind - g-036: the launch shape the host reports; `undefined`
 *   omits the field entirely, which is what a pre-g-036 host answers.
 */
function pingResponse(clientBuild, version = PLUGIN_VERSION, repositoryUrl = FIXTURE_REPOSITORY_URL, launchKind = undefined) {
  return {
    payload: {
      ok: true,
      plugin: 'dsh-prompt-setting',
      version,
      repositoryUrl,
      time: '2024-01-01T00:00:00.000Z',
      clientRenderer: 'fallback',
      clientReportedAt: null,
      clientBuild,
      // g-036: absent for the old-host cases, exactly as a pre-g-036 host
      // answers. `undefined` is dropped by the JSON stub, which is the point.
      ...(launchKind === undefined ? {} : { launchKind }),
    },
  };
}

/** A `clientBuild` object as the host sends it. */
function buildFixture(hash, size = 240949) {
  return { hash, size, mtime: '2024-01-01T00:00:00.000Z' };
}

/** Every stale-build warning on screen. */
function staleWarnings(tree) {
  return collect(tree, (node) => node.props && node.props['data-warning'] === 'client-build-stale');
}

test('client: the running page self-fingerprints exactly as an independent read of the file does', async () => {
  const page = makePage({ responses: defaultResponses({ [PATHS.ping]: pingResponse(null) }) });
  const tree = await page.flush();

  // Three sources, one digest: the page's own `factory.toString()` digest, an
  // independent recomputation of that *same live function*, and an independent
  // recomputation of the file on disk this vm was handed.
  const live = independentBuildFingerprint(page.loaded.descriptor.factory.toString());
  const onDisk = independentBuildFingerprint(clientSource);
  assert.notEqual(live, null, 'the running factory carries a usable marker region');
  assert.equal(markerOf(tree, 'data-build'), live.hash, 'the page reports the digest it computed itself');
  assert.equal(live.hash, onDisk.hash, 'the live function and the published file agree bit for bit');
  assert.equal(live.size, onDisk.size);
  assert.equal(page.loaded.module.SELF_BUILD, undefined, 'nothing new is exported from the module surface');
});

test('client: an equal host digest is the only way to read "matches"', async () => {
  const oracle = independentBuildFingerprint(clientSource);
  const page = makePage({
    responses: defaultResponses({ [PATHS.ping]: pingResponse(buildFixture(oracle.hash, oracle.size)) }),
  });
  const tree = await page.flush();
  assert.equal(markerOf(tree, 'data-build'), oracle.hash);
  assert.equal(markerOf(tree, 'data-build-server'), oracle.hash);
  assert.equal(markerOf(tree, 'data-build-match'), 'true');
  assert.equal(staleWarnings(tree).length, 0);
  assert.ok(hasText(tree, page.zh.stBuildSame), 'the zh copy states the match');
});

test('client: one character changed inside the region is the only source of a stale verdict', async () => {
  const oracle = independentBuildFingerprint(clientSource);
  // A *real* one-character edit inside the region: the smallest possible
  // "different build". If the digest ignored content, this hash would equal the
  // oracle's and the stale verdict below could never fire.
  const at = clientSource.indexOf('/* @build-fingerprint:begin */') + 40;
  const editedSource = `${clientSource.slice(0, at)}${clientSource[at] === 'x' ? 'y' : 'x'}${clientSource.slice(at + 1)}`;
  const edited = independentBuildFingerprint(editedSource);
  assert.notEqual(edited.hash, oracle.hash, 'one character inside the region must move the digest');
  assert.equal(edited.size, oracle.size, 'the edit is length-preserving');

  const page = makePage({
    responses: defaultResponses({ [PATHS.ping]: pingResponse(buildFixture(edited.hash, edited.size)) }),
  });
  const tree = await page.flush();
  assert.equal(markerOf(tree, 'data-build'), oracle.hash, 'the page still reports its own digest');
  assert.equal(markerOf(tree, 'data-build-server'), edited.hash);
  assert.equal(markerOf(tree, 'data-build-match'), 'false');
  // The one-line summary at the top carries the verdict...
  assert.equal(oneBy(tree, 'data-region', 'status').props['data-status-build'], 'false');
  assert.ok(hasText(tree, page.zh.stBuildStale), 'the tag itself says stale');
  // ...and 「高级」 carries the explanation, exactly once.
  const advanced = await openAdvanced(page);
  const warning = staleWarnings(advanced);
  assert.equal(warning.length, 1, 'exactly one stale warning');
  assert.ok(hasText(advanced, page.zh.stBuildStaleHint), 'the stale warning explains what to do');
});

test('client: no clientBuild, or a failed ping, is "unknown" and never "stale"', async () => {
  // (a) an older host that answers the ping without the field at all;
  const older = makePage({
    responses: defaultResponses({
      [PATHS.ping]: { payload: { ok: true, plugin: 'dsh-prompt-setting', version: '0.0.1' } },
    }),
  });
  const olderTree = await older.flush();
  assert.equal(markerOf(olderTree, 'data-build-match'), 'unknown');
  assert.equal(markerOf(olderTree, 'data-build-server'), 'unknown');
  assert.equal(staleWarnings(olderTree).length, 0, 'a missing answer must never be read as stale');
  assert.ok(hasText(await openAdvanced(older), older.zh.stBuildUnknownHint));

  // (b) an explicitly unreadable bundle on the host side (`clientBuild: null`);
  const unreadable = makePage({ responses: defaultResponses({ [PATHS.ping]: pingResponse(null) }) });
  const unreadableTree = await unreadable.flush();
  assert.equal(markerOf(unreadableTree, 'data-build-match'), 'unknown');
  assert.equal(staleWarnings(unreadableTree).length, 0);

  // (c) a ping that never arrived.
  const failed = makePage({
    responses: defaultResponses({ [PATHS.ping]: new Error('Failed to fetch') }),
  });
  const failedTree = await failed.flush();
  assert.equal(markerOf(failedTree, 'data-build-match'), 'unknown');
  assert.equal(staleWarnings(failedTree).length, 0);
  assert.ok(
    hasText(await openAdvanced(failed), failed.zh.stBuildPingFailedHint),
    'the failed probe is named as such',
  );
  // The page's own identity survives every one of these: only the comparison is
  // unknown, not the digest of what is running.
  assert.equal(markerOf(olderTree, 'data-build'), independentBuildFingerprint(clientSource).hash);
  assert.equal(markerOf(failedTree, 'data-build'), independentBuildFingerprint(clientSource).hash);
});

// #region g-045: the split bundle — chunks, and what the stamp covers now

/** The chunk files this package ships, in file-name order. */
const CHUNK_FILES = readdirSync(join(here, '..'))
  .filter((name) => /^client\.[A-Za-z0-9][A-Za-z0-9._-]*\.js$/.test(name))
  .sort();

/**
 * The host's chunk digests, recomputed here from disk.
 *
 * Deliberately independent of `core/store.js`: these cases assert what the page
 * does with the host's answer, so the answer is built by the test.
 * @returns `[{name, hash, size, mtime}]`, in file-name order.
 */
function chunkBuildFixture() {
  return CHUNK_FILES.map((name) => {
    const oracle = independentBuildFingerprint(readFileSync(join(here, '..', name), 'utf8'));
    return { name, hash: oracle.hash, size: oracle.size, mtime: '2024-01-01T00:00:00.000Z' };
  });
}

/** A `clientBuild` body that carries the chunk list, as a post-g-045 host sends it. */
function chunkedBuildFixture() {
  const oracle = independentBuildFingerprint(clientSource);
  return { ...buildFixture(oracle.hash, oracle.size), chunks: chunkBuildFixture() };
}

test('client: the bundle registers its entry plus one entry per chunk, flat and loader-legal', async () => {
  const page = makePage({ responses: defaultResponses() });
  await openHistory(page);
  const entries = page.loaded.registrations.filter((entry) => entry.chunk === undefined);
  const chunks = page.loaded.registrations.filter((entry) => entry.chunk !== undefined);
  assert.deepEqual(entries.map((entry) => entry.id), [packageJson.name], 'exactly one entry registration');
  assert.ok(chunks.length >= 1, 'the split bundle registers at least one chunk');
  for (const entry of chunks) {
    assert.equal(entry.id, packageJson.name, 'a chunk names the package that owns it');
    // The loader refuses any other spelling: `client.<something>.js`, with no
    // directory separator, so the file must be a flat sibling of client.js.
    assert.match(entry.chunk, /^client\.[A-Za-z0-9][A-Za-z0-9._-]*\.js$/);
    assert.ok(existsSync(join(here, '..', entry.chunk)), `${entry.chunk} is a flat sibling of client.js`);
    assert.equal(typeof entry.factory, 'function');
  }
});

test('client: 「版本历史」 is fetched only when that tab is opened', async () => {
  const page = makePage({ responses: defaultResponses() });
  await page.flush();
  assert.deepEqual(page.loaded.loadedChunkFiles, [], '「我的 Prompt」 pays nothing for the history chunk');
  const tree = await openHistory(page);
  assert.deepEqual(page.loaded.loadedChunkFiles, ['client.history.js'], 'opening the tab fetches it');
  // …and the tree is the same one this file used to build itself: the chunk's
  // markers, its rows and its panel frame are all still here.
  assert.equal(oneBy(tree, 'data-region', 'history').props['data-region'], 'history');
  assert.equal(collect(tree, (node) => node.props && node.props['data-region'] === 'history').length, 1);
  // g-046: 「提示词总览」 has a chunk of its own now, so reaching it adds that
  // file — and only that file: the history chunk a reader already paid for is
  // never fetched a second time.
  await openOverview(page);
  assert.deepEqual(
    page.loaded.loadedChunkFiles,
    ['client.history.js', 'client.overview.js'],
    'each tab fetches its own chunk, and only once',
  );
});

test('client: a chunk reaches the main bundle through require(), never a second React', () => {
  const source = readFileSync(join(here, '..', 'client.history.js'), 'utf8');
  // One direction only: the chunk asks the main bundle for the page's shared
  // facilities. A `require('react')` here would be a second React instance, and
  // a second element factory under it — the exact drift the split must avoid.
  assert.ok(source.includes(`require('${packageJson.name}')`), 'the chunk requires the main bundle');
  assert.equal(source.includes("require('react')"), false, 'the chunk must not build its own React');
  // The facilities it does get are the main factory's own instance, not copies.
  const loaded = loadClient('throw');
  const shared = loaded.module.__internals.shared;
  assert.equal(shared.h, loaded.runtime.React.createElement, 'one element factory for the whole bundle');
  assert.ok(shared.token && typeof shared.token === 'object', 'and one theme token table');
});

test('client: a chunk that cannot be loaded renders a readable card, not a blank tab', async () => {
  const page = makePage({ chunkFailures: ['client.history.js'], responses: defaultResponses() });
  const mine = await page.flush();
  assert.equal(markerOf(mine, 'data-render-state'), 'ok', 'the page itself still renders');
  const tree = await openHistory(page);
  const card = oneBy(tree, 'data-region', 'chunk-failure');
  assert.equal(card.props['data-chunk'], 'client.history.js', 'the card names the chunk');
  assert.equal(card.props['data-chunk-state'], 'error');
  assert.ok(hasText(tree, 'chunk unavailable: client.history.js'), 'and the reason is on screen');
  // The rest of the page is untouched: a chunk failure is one tab's problem.
  assert.equal(markerOf(tree, 'data-render-state'), 'ok');
  assert.equal(oneBy(tree, 'data-region', 'tabs').props['data-region'], 'tabs');
  const overview = await openOverview(page);
  assert.equal(markerOf(overview, 'data-render-state'), 'ok', 'other tabs still render');
});

test('client: chunk sources obey the same rules as the entry (no version literal, no repository URL)', () => {
  for (const name of CHUNK_FILES) {
    const source = readFileSync(join(here, '..', name), 'utf8');
    for (const quoted of [`'${packageJson.version}'`, `"${packageJson.version}"`]) {
      assert.equal(source.includes(quoted), false, `${name} must not contain ${quoted}`);
    }
    assert.equal(source.includes('github.com'), false, `${name} must not carry a repository URL`);
    assert.equal(/<[A-Za-z][^>]*>/.test(source), false, `${name} must not carry JSX`);
  }
});

test('client: the stamp covers the host’s chunk digests, and the page verifies the chunk it ran', async () => {
  const page = makePage({
    responses: defaultResponses({ [PATHS.ping]: pingResponse(chunkedBuildFixture()) }),
  });
  const mine = await page.flush();
  assert.equal(markerOf(mine, 'data-build-match'), 'true', 'the entry digest and the manifest agree');
  assert.equal(markerOf(mine, 'data-build-loaded'), 'none', 'no chunk has run yet');

  await openHistory(page);
  // The chunk has now really run, so the root carries what it reported — the
  // page reads it on the next render, exactly as React re-renders a boundary.
  const history = page.draw();
  assert.equal(markerOf(history, 'data-build-match'), 'true');
  const declared = chunkBuildFixture().find((entry) => entry.name === 'client.history.js');
  assert.equal(markerOf(history, 'data-build-loaded'), `client.history.js:${declared.hash}`);
  // …and that digest is the one an independent read of the chunk file yields.
  assert.equal(
    declared.hash,
    independentBuildFingerprint(readFileSync(join(here, '..', 'client.history.js'), 'utf8')).hash,
  );
});

test('client: a chunk whose served bytes differ from the manifest is 「stale」, never 「matching」', async () => {
  // Negative control (criterion 3): the entry file is byte-for-byte the one on
  // disk, and only the *chunk* the host reports differs from what the entry
  // declares. Before g-045 this could not be expressed — the entry digest saw
  // no chunk at all — and a silent「一致」here is exactly what the split risks.
  const chunks = chunkBuildFixture().map((entry) =>
    entry.name === 'client.history.js' ? { ...entry, hash: 'deadbeef' } : entry,
  );
  const page = makePage({
    responses: defaultResponses({
      [PATHS.ping]: pingResponse({ ...buildFixture(independentBuildFingerprint(clientSource).hash), chunks }),
    }),
  });
  const tree = await page.flush();
  assert.equal(markerOf(tree, 'data-build'), independentBuildFingerprint(clientSource).hash);
  assert.equal(markerOf(tree, 'data-build-match'), 'false', 'the served chunk is not the declared one');
  assert.equal(oneBy(tree, 'data-region', 'status').props['data-status-build'], 'false');
  const advanced = await openAdvanced(page);
  assert.equal(staleWarnings(advanced).length, 1);
  assert.ok(hasText(advanced, page.zh.stBuildStaleHint));
});

test('client: a chunk edited in flight is caught by the page’s own chunk digest', async () => {
  // The strongest form of "the bytes the page is running vs the bytes on disk":
  // the host reports the file's digest, the manifest agrees with it, and the
  // chunk that actually ran reports a *different* digest of itself.
  const page = makePage({
    chunkSourceEdit: (name, source) =>
      name === 'client.history.js'
        ? source.replace('/* @build-fingerprint:end */', '// edited in flight\n    /* @build-fingerprint:end */')
        : source,
    responses: defaultResponses({ [PATHS.ping]: pingResponse(chunkedBuildFixture()) }),
  });
  const mine = await page.flush();
  assert.equal(markerOf(mine, 'data-build-match'), 'true', 'nothing has run the edited bytes yet');
  await openHistory(page);
  const tree = page.draw();
  assert.equal(markerOf(tree, 'data-build-match'), 'false', 'the running chunk is not the served chunk');
  assert.equal(oneBy(tree, 'data-region', 'status').props['data-status-build'], 'false');
});

test('client: a chunk list the two sides do not share is 「unknown」, never 「matching」', async () => {
  const oracle = independentBuildFingerprint(clientSource);
  // (a) the host serves fewer chunks than this entry declares.
  const short = makePage({
    responses: defaultResponses({
      [PATHS.ping]: pingResponse({ ...buildFixture(oracle.hash, oracle.size), chunks: [] }),
    }),
  });
  assert.equal(markerOf(await short.flush(), 'data-build-match'), 'unknown', 'coverage is incomplete');
  // (b) the host serves a chunk this entry does not declare.
  const extra = makePage({
    responses: defaultResponses({
      [PATHS.ping]: pingResponse({
        ...buildFixture(oracle.hash, oracle.size),
        chunks: [...chunkBuildFixture(), { name: 'client.ghost.js', hash: 'deadbeef', size: 1, mtime: 'x' }],
      }),
    }),
  });
  assert.equal(markerOf(await extra.flush(), 'data-build-match'), 'unknown', 'and never a guessed verdict');
  // (c) a malformed list is refused whole rather than half-read.
  const malformed = makePage({
    responses: defaultResponses({
      [PATHS.ping]: pingResponse({
        ...buildFixture(oracle.hash, oracle.size),
        chunks: [{ name: 'client.history.js' }],
      }),
    }),
  });
  assert.equal(markerOf(await malformed.flush(), 'data-build-match'), 'unknown');
});

test('client: an old host without a chunk list keeps the pre-split answer', async () => {
  const oracle = independentBuildFingerprint(clientSource);
  const page = makePage({
    responses: defaultResponses({ [PATHS.ping]: pingResponse(buildFixture(oracle.hash, oracle.size)) }),
  });
  assert.equal(markerOf(await page.flush(), 'data-build-match'), 'true', 'nothing contradicts the entry digest');
  // Once a chunk has really run, an answer that says nothing about it is no
  // longer enough to call this tab「一致」.
  await openHistory(page);
  assert.equal(markerOf(page.draw(), 'data-build-match'), 'unknown');
  // `chunks: null` is that same answer, spelled out: "I have no list to offer"
  // (CONTRACT.md §14.3). It is **not** `[]`, which is a claim that no chunk is
  // served and is therefore compared against the manifest like any other list.
  const nullList = makePage({
    responses: defaultResponses({
      [PATHS.ping]: pingResponse({ ...buildFixture(oracle.hash, oracle.size), chunks: null }),
    }),
  });
  assert.equal(markerOf(await nullList.flush(), 'data-build-match'), 'true', 'null means "no list", like an absent field');
  await openHistory(nullList);
  assert.equal(markerOf(nullList.draw(), 'data-build-match'), 'unknown', 'and once a chunk has run, still unknown');
});

test('client: a chunk that finishes loading notifies the root seat, so the attributes follow', async () => {
  // The regression this pins (found on a real browser, NOTES.md §122): a chunk's
  // load re-renders only the Suspense subtree, while `data-build-loaded` and the
  // verdict live on the **root** container. Without a seat that the store really
  // notifies, the page reports "no chunk has run" to a reader staring at one —
  // and the third check never runs when it matters.
  const page = makePage({ responses: defaultResponses() });
  const mine = await page.flush();
  assert.equal(markerOf(mine, 'data-build-loaded'), 'none', 'no chunk has run yet');
  const before = page.loaded.runtime.externalNotifications.length;
  await openHistory(page);
  await settle();
  assert.ok(
    page.loaded.runtime.externalNotifications.length > before,
    'the loaded chunk notifies its useSyncExternalStore subscribers',
  );
  assert.ok(
    page.loaded.runtime.externalNotifications.some((snapshot) => snapshot > 0),
    'and the snapshot it read really moved',
  );
  // The root attributes carry it on the next render, with no tab change: the
  // history tab is still the open one.
  const declared = chunkBuildFixture().find((entry) => entry.name === 'client.history.js');
  const tree = page.draw();
  assert.equal(oneBy(tree, 'data-region', 'tab-panel').props['data-tab-value'], 'history', 'still on the tab');
  assert.equal(markerOf(tree, 'data-build-loaded'), `client.history.js:${declared.hash}`);
  // A chunk that fails to load never claims to have run.
  const failed = makePage({ chunkFailures: ['client.history.js'], responses: defaultResponses() });
  await failed.flush();
  await openHistory(failed);
  await settle();
  assert.equal(markerOf(failed.draw(), 'data-build-loaded'), 'none', 'a failed chunk is not a loaded chunk');
});

test('client: a loader without require.async degrades that tab to a readable card', async () => {
  // The loader contract has one relative form; an engine that does not offer it
  // cannot fetch a chunk. That is a degradation of one tab, never a throw and
  // never a claim that something ran.
  const page = makePage({ withoutRequireAsync: true, responses: defaultResponses() });
  const mine = await page.flush();
  assert.equal(markerOf(mine, 'data-render-state'), 'ok', 'the page itself still renders');
  const tree = await openHistory(page);
  assert.equal(oneBy(tree, 'data-region', 'tab-panel').props['data-tab-value'], 'history');
  const card = oneBy(tree, 'data-region', 'chunk-failure');
  assert.equal(card.props['data-chunk'], 'client.history.js');
  assert.equal(card.props['data-chunk-state'], 'error');
  assert.deepEqual(page.loaded.loadedChunkFiles, [], 'with no loader there is no request to make');
  assert.equal(markerOf(tree, 'data-build-loaded'), 'none', 'and nothing is reported as loaded');
});

test('client: a React without lazy/Suspense renders the tab as a readable card', async () => {
  // The boundary is a probe, like the primitives one: an engine whose React
  // predates `lazy`/`Suspense` must lose this tab's content, not the panel.
  const page = makePage({ withoutReactLazy: true, responses: defaultResponses() });
  const mine = await page.flush();
  assert.equal(markerOf(mine, 'data-render-state'), 'ok', 'the page itself still renders');
  const tree = await openHistory(page);
  assert.equal(oneBy(tree, 'data-region', 'tab-panel').props['data-tab-value'], 'history');
  assert.equal(oneBy(tree, 'data-region', 'chunk-failure').props['data-chunk'], 'client.history.js');
  assert.equal(markerOf(tree, 'data-build-loaded'), 'none');
  assert.deepEqual(page.loaded.loadedChunkFiles, [], 'without a boundary nothing is fetched at all');
  // The other tabs are untouched by this engine's limitation.
  const overview = await openOverview(page);
  assert.equal(markerOf(overview, 'data-render-state'), 'ok');
});

// #endregion

// #region g-046: the remaining tabs move out

/**
 * Each **non-default** tab and the chunk that carries it.
 *
 * 「我的 Prompt」 is deliberately absent from this table: it is the tab the
 * settings page opens on, so its renderer stays in the entry file — a chunk
 * there would put a round trip in front of first-screen code and turn a failed
 * fetch into a blank default tab.
 */
const TAB_CHUNKS = [
  ['overview', 'client.overview.js'],
  ['backup', 'client.transfer.js'],
  ['advanced', 'client.advanced.js'],
  ['history', 'client.history.js'],
  // g-060: 「预设」 is the fourth lazy boundary.
  ['presets', 'client.presets.js'],
];

/** A chunk source with its comment lines removed, so only code is asserted on. */
function chunkCode(source) {
  return source
    .split('\n')
    .filter((line) => {
      const text = line.trim();
      return !(text.startsWith('*') || text.startsWith('/*') || text.startsWith('//'));
    })
    .join('\n');
}

test('client: the first screen fetches the entry alone, and each tab fetches only its own chunk (g-046)', async () => {
  const page = makePage({ responses: defaultResponses() });
  const mine = await page.flush();
  assert.equal(markerOf(mine, 'data-render-state'), 'ok');
  assert.equal(oneBy(mine, 'data-region', 'tab-panel').props['data-tab-value'], 'mine');
  // Criterion 2, stated at its strongest: opening the settings page is one
  // request. The default tab is built from bytes this file already carries.
  assert.deepEqual(page.loaded.loadedChunkFiles, [], 'the first screen is the entry file only');

  const seen = [];
  for (const [tab, file] of TAB_CHUNKS) {
    const tree = await openTab(page, tab);
    seen.push(file);
    assert.deepEqual(
      page.loaded.loadedChunkFiles.slice().sort(),
      seen.slice().sort(),
      `「${tab}」 fetches ${file} and nothing else`,
    );
    assert.equal(oneBy(tree, 'data-region', 'tab-panel').props['data-tab-value'], tab);
    assert.equal(markerOf(tree, 'data-render-state'), 'ok');
  }
  // And a tab that has already been opened never fetches anything again.
  const again = await openTab(page, 'overview');
  assert.deepEqual(page.loaded.loadedChunkFiles.slice().sort(), seen.slice().sort(), 'each chunk is fetched once');
  assert.equal(oneBy(again, 'data-region', 'tab-panel').props['data-tab-value'], 'overview');
});

test('client: a tab chunk that cannot be loaded degrades that tab alone (g-046)', async () => {
  // Criterion 3 for every new boundary, not just the first one: one tab's 404
  // is a readable card in that tab, and nothing else on the page notices.
  for (const [tab, file] of TAB_CHUNKS) {
    const page = makePage({ chunkFailures: [file], responses: defaultResponses() });
    const mine = await page.flush();
    assert.equal(markerOf(mine, 'data-render-state'), 'ok', `${file}: the page itself still renders`);
    const tree = await openTab(page, tab);
    const card = oneBy(tree, 'data-region', 'chunk-failure');
    assert.equal(card.props['data-chunk'], file, `${file}: the card names the chunk`);
    assert.equal(card.props['data-chunk-state'], 'error');
    assert.ok(hasText(tree, `chunk unavailable: ${file}`), `${file}: and the reason is on screen`);
    assert.equal(markerOf(tree, 'data-render-state'), 'ok', `${file}: a chunk failure is one tab's problem`);
    // The other tabs are still reachable, and still render.
    const other = tab === 'overview' ? 'advanced' : 'overview';
    const next = await openTab(page, other);
    assert.equal(markerOf(next, 'data-render-state'), 'ok', `${file}: other tabs still render`);
    assert.equal(oneBy(next, 'data-region', 'tab-panel').props['data-tab-value'], other);
  }
});

test('client: every chunk depends on the entry alone — a DAG, with one copy of each facility (g-046)', () => {
  // Criterion 4, mechanically: the only edge out of a chunk is `require()` of
  // the entry, so no chunk can name or fetch another one and no cycle can
  // exist. Everything a chunk uses comes off `__internals.shared` under its own
  // name — and every key it asks for must really be there, which is what keeps
  // a facility from being copied into the chunk instead of handed over.
  const loaded = loadClient('throw');
  const shared = loaded.module.__internals.shared;
  for (const name of CHUNK_FILES) {
    const code = chunkCode(readFileSync(join(here, '..', name), 'utf8'));
    assert.equal(code.includes('require.async'), false, `${name}: a chunk never fetches another chunk`);
    assert.equal(code.includes("require('react')"), false, `${name}: no second React instance`);
    for (const other of CHUNK_FILES) {
      if (other === name) continue;
      assert.equal(code.includes(other), false, `${name}: must not name ${other}`);
    }
    // No copied data either: a second dictionary or token table would be a
    // second value that can drift away from the page it renders in.
    assert.equal(/const (zh|en|ERROR_TEXT|token) = \{/.test(code), false, `${name}: no copied copy table`);
    // Every reference to the shared surface is collected, in both spellings:
    // `shared.x` (however it is bound — `const x = shared.x`, `const {x} = shared`,
    // or used inline) and the destructuring form. Each key asked for must really
    // be exposed, so a chunk cannot invent a facility the entry never handed it.
    const asked = [
      ...[...code.matchAll(/shared\.([A-Za-z0-9_$]+)/g)].map((match) => match[1]),
      ...[...code.matchAll(/const\s*\{([^}]*)\}\s*=\s*shared\b/g)].flatMap((match) =>
        match[1]
          .split(',')
          .map((part) => part.trim().split(':').pop().trim())
          .filter((key) => key.length > 0),
      ),
    ];
    assert.ok(asked.length > 0, `${name}: takes its facilities from the shared surface`);
    for (const key of asked) {
      assert.ok(key in shared, `${name}: the entry exposes ${key} on __internals.shared`);
    }
    // …and it may not build its own: a local `const token = …` or `function fmt(…)`
    // under a name the entry already owns would be the second copy the whole
    // mechanism exists to prevent, and the check above cannot see it (the local
    // binding shadows the shared one instead of reaching for it).
    for (const key of Object.keys(shared)) {
      const redefined = new RegExp(`^ {4}(?:const|let|var|function)\\s+${key}\\b`, 'gm');
      for (const hit of code.matchAll(redefined)) {
        const line = code.slice(hit.index).split('\n')[0];
        assert.ok(
          line.includes(`shared.${key}`),
          `${name}: ${key} is taken from the shared surface, never redefined — ${line.trim()}`,
        );
      }
    }
  }
  assert.equal(shared.h, loaded.runtime.React.createElement, 'one element factory for the whole bundle');
  assert.ok(shared.token && typeof shared.token === 'object', 'and one theme token table');
});

// #region g-061 batch 1: the four mechanical reuses
test('client: g-061 — one regionKey covers both families, and no chunk keeps its own copy (criterion 3)', () => {
  const loaded = loadClient('throw');
  const shared = loaded.module.__internals.shared;
  // The two families the page names: the「查看范围」label (`''`) and its one-line
  // note (`'Note'`). These six strings are exactly what the two local helpers
  // returned before the merge.
  assert.equal(shared.regionKey('cn', ''), 'updateRegionCn');
  assert.equal(shared.regionKey('custom', ''), 'updateRegionCustom');
  assert.equal(shared.regionKey('default', ''), 'updateRegionDefault');
  assert.equal(shared.regionKey('cn', 'Note'), 'updateRegionCnNote');
  assert.equal(shared.regionKey('custom', 'Note'), 'updateRegionCustomNote');
  assert.equal(shared.regionKey('default', 'Note'), 'updateRegionDefaultNote');
  // An unknown id (a Host from the future, a hand-edited answer) still reads as
  //「默认」in **both** families — the fallback is the shared rule now, not two
  // rules that happened to agree.
  assert.equal(shared.regionKey('soviet', ''), 'updateRegionDefault');
  assert.equal(shared.regionKey('soviet', 'Note'), 'updateRegionDefaultNote');
  // And the label-only helper the rule used to be split across is gone from the
  // surface: nothing is left that could drift away from the other family.
  assert.equal('regionLabelKey' in shared, false, 'the label-only key helper is gone, not renamed');
  for (const name of CHUNK_FILES) {
    const code = chunkCode(readFileSync(join(here, '..', name), 'utf8'));
    assert.equal(
      /updateRegion(Cn|Custom|Default)/.test(code),
      false,
      `${name}: the region-key rule stays in the entry, never as a chunk-local literal`,
    );
    assert.equal(/regionNoteKey/.test(code), false, `${name}: no local note-key helper`);
  }
});

test('client: g-061 — every tab chunk takes its props adapter from the entry (criteria 3, 4)', () => {
  const loaded = loadClient('throw');
  const shared = loaded.module.__internals.shared;
  // The adapter is one implementation of「unpack `{t, m, a}` into the positional
  // arguments the chunk's renderer takes」, and the component it builds keeps the
  // name its local declaration had — so React reports what it always reported.
  const calls = [];
  const t = () => 'x';
  const m = { seat: 'model' };
  const a = { seat: 'actions' };
  const Probe = shared.chunkTab((bt, bm, ba) => {
    calls.push([bt, bm, ba]);
    return 'tree';
  }, 'Probe');
  assert.equal(Probe.name, 'Probe', 'the factory keeps the export’s own name');
  assert.equal(Probe({ t, m, a }), 'tree', 'and hands the renderer the same three arguments');
  assert.deepEqual(calls, [[t, m, a]], 'exactly once, in order');
  // Five consumers, one implementation: each chunk binds `shared.chunkTab` and
  // none of them writes the adapter out again.
  assert.equal(CHUNK_FILES.length, 5, 'the five chunked tabs this batch covers');
  for (const name of CHUNK_FILES) {
    const code = chunkCode(readFileSync(join(here, '..', name), 'utf8'));
    assert.match(code, /shared\.chunkTab/, `${name}: takes the props adapter from the shared surface`);
    assert.equal(/function [A-Za-z_$]+\(props\)/.test(code), false, `${name}: no local props adapter is left`);
  }
  // #9: the one inlined `layerLabel` equivalent — the tag that names an override's
  // layer. It now calls the shared helper instead of restating the ternary.
  const advanced = chunkCode(readFileSync(join(here, '..', 'client.advanced.js'), 'utf8'));
  assert.equal(advanced.includes("'ovWorkspace'"), false, 'the inlined layer ternary is gone');
  assert.match(advanced, /layerLabel\(t, entry\.layer\)/, 'the tag reads the shared label helper');
});

test('client: g-061 — one workspace derivation publishes the two shapes it always did (criteria 3, 4)', () => {
  const rows = loadClient('throw').module.__internals.workspaceRows;
  const wsSeat = {
    items: [
      { workspaceId: 'w1', title: 'Alpha', path: '/tmp/alpha', sessionIds: ['s1', 's2'] },
      { workspaceId: 'w2', title: '', path: '/tmp/beta', sessionIds: ['s3'] },
      // A workspace no session ever ran in can only produce a refusal: skipped.
      { workspaceId: 'w3', title: '', path: '/tmp/gamma', sessionIds: [] },
      // No title and no path ⇒ the workspace id names it.
      { workspaceId: 'w4', title: '', path: '', sessionIds: ['s4'] },
    ],
  };
  const seat = { rows: [{ id: 'r1' }, { id: 'r2' }] };
  // The version-history selector's shape — `value` / `workspaceId` / `sessionIds`,
  // no `root`: unchanged field by field.
  assert.deepEqual(JSON.parse(JSON.stringify(rows(wsSeat, seat, { withRoot: false }))), [
    { value: 's1', label: 'Alpha', workspaceId: 'w1', sessionIds: ['s1', 's2'] },
    { value: 's3', label: 'beta', workspaceId: 'w2', sessionIds: ['s3'] },
    { value: 's4', label: 'w4', workspaceId: 'w4', sessionIds: ['s4'] },
  ]);
  // The preset picker's shape — `session` / `root` / `label`, and `root` is the
  // real path or an explicit `null`, never a missing field.
  assert.deepEqual(JSON.parse(JSON.stringify(rows(wsSeat, seat, { withRoot: true }))), [
    { session: 's1', root: '/tmp/alpha', label: 'Alpha' },
    { session: 's3', root: '/tmp/beta', label: 'beta' },
    { session: 's4', root: null, label: 'w4' },
  ]);
  // No usable workspace ⇒ the session catalog in both shapes (the selector
  // announces that fallback in words; the picker lists the same sessions).
  assert.deepEqual(JSON.parse(JSON.stringify(rows(null, seat, { withRoot: false }))), [
    { value: 'r1', label: 'r1', workspaceId: '', sessionIds: ['r1'] },
    { value: 'r2', label: 'r2', workspaceId: '', sessionIds: ['r2'] },
  ]);
  assert.deepEqual(JSON.parse(JSON.stringify(rows(null, seat, { withRoot: true }))), [
    { session: 'r1', root: null, label: 'r1' },
    { session: 'r2', root: null, label: 'r2' },
  ]);
  // …and nothing at all stays empty, which is what the two call sites turn into
  // `{mode: 'none', options: []}` and `[]` respectively — the shapes differ, the
  // derivation does not.
  assert.deepEqual(JSON.parse(JSON.stringify(rows(null, { rows: [] }, { withRoot: false }))), []);
  assert.deepEqual(JSON.parse(JSON.stringify(rows(null, { rows: [] }, { withRoot: true }))), []);
});
// #endregion

// #region g-061 batch 2: the four style families

/** How many times `needle` occurs in `code`. */
function occurrencesOf(code, needle) {
  return code.split(needle).length - 1;
}

test('client: g-061 — one scrim, and the confirmation’s 1200 is its own argument (criteria 3, 4)', async () => {
  const shared = loadClient('throw').module.__internals.shared;
  // The backdrop, field for field. Four copies differed in the layer alone, so
  // the layer is the argument — and it has **no default**: a scrim built with no
  // argument carries no layer at all, so a call site that forgot to state one
  // cannot silently become 1000 (or 1200).
  const backdrop = {
    position: 'fixed',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 16,
    background: 'rgba(0, 0, 0, 0.45)',
  };
  assert.deepEqual({ ...shared.scrimStyle(1000) }, { ...backdrop, zIndex: 1000 });
  assert.deepEqual({ ...shared.scrimStyle(1200) }, { ...backdrop, zIndex: 1200 });
  assert.equal(shared.scrimStyle.length, 1, 'the layer is a required parameter');
  assert.equal(shared.scrimStyle(undefined).zIndex, undefined, 'there is no default layer to absorb the call site’s');
  assert.notEqual(shared.scrimStyle(1200).zIndex, shared.scrimStyle(1000).zIndex, 'the argument really decides the layer');

  // Four consumers, one implementation: the entry’s two dialogs, and the two
  // chunks that draw dialogs of their own. No chunk keeps a copy of the
  // backdrop, and none states a layer in a private object.
  const entry = readFileSync(join(here, '..', 'client.js'), 'utf8');
  assert.deepEqual(
    [...entry.matchAll(/scrimStyle\((\d+)\)/g)].map((match) => match[1]),
    ['1200', '1000'],
    'renderConfirm states 1200 and renderRegionDialog states 1000',
  );
  const presets = chunkCode(readFileSync(join(here, '..', 'client.presets.js'), 'utf8'));
  const history = chunkCode(readFileSync(join(here, '..', 'client.history.js'), 'utf8'));
  assert.match(presets, /OVERLAY_STYLE = scrimStyle\(1000\)/, 'the preset dialogs take the shared scrim at 1000');
  assert.match(history, /style: scrimStyle\(1000\)/, 'so does the history modal');
  for (const name of CHUNK_FILES) {
    const code = chunkCode(readFileSync(join(here, '..', name), 'utf8'));
    assert.equal(/zIndex:\s*\d+/.test(code), false, `${name}: no copied backdrop layer`);
    assert.equal(code.includes('rgba(0, 0, 0, 0.45)'), false, `${name}: no copied scrim`);
  }

  // …and the number is what the page really draws: the confirmation overlay —
  // the question every tab dialog must stay below — is rendered at 1200.
  const page = makePage({
    responses: defaultResponses({
      [PATHS.overrides]: {
        payload: layeredOverrides([{ name: CUSTOM_SECTION_NAME, action: 'replace', text: 'stored text' }]),
      },
    }),
  });
  clickButton(await page.flush(), { 'data-action': 'mine-reset' });
  const overlay = oneBy(await page.flush(), 'data-region', 'confirm-overlay');
  assert.deepEqual({ ...overlay.props.style }, { ...backdrop, zIndex: 1200 }, 'the question is above every tab dialog');
  // The region dialog — the entry’s other scrim — is asserted at run time by
  // 「a refused custom address stays in the dialog」 (it renders inside the same
  // overlay object), and the two chunk dialogs by the tables below.
});

test('client: g-061 — one error line, with each call site’s own markers and size (criteria 2, 3)', async () => {
  const shared = loadClient('throw').module.__internals.shared;
  const red = 'var(--dsw-alias-state-error-primary)';
  // The three shapes, field for field. The shape (a `div`), the red and the
  // 13px are shared; the tag, the marker, the break rule and the text in front
  // of the message stay each call site’s own.
  const regionLine = shared.errorLine({
    role: 'region-error',
    probe: 'data-region-error',
    code: 'registry-invalid',
    fontSize: 13,
    text: 'boom',
  });
  assert.equal(regionLine.type, 'div');
  assert.deepEqual({ ...regionLine.props.style }, { fontSize: 13, color: red }, 'no break rule, exactly as before');
  assert.equal(regionLine.props['data-role'], 'region-error');
  assert.equal(regionLine.props['data-region-error'], 'registry-invalid');
  assert.equal(regionLine.props.children, 'boom');

  const presetLine = shared.errorLine({
    role: 'preset-dialog-error',
    probe: 'data-preset-dialog-error',
    code: undefined,
    fontSize: 13,
    wrap: true,
    text: 'Preset failed: boom',
  });
  assert.deepEqual(
    { ...presetLine.props.style },
    { fontSize: 13, color: red, wordBreak: 'break-word' },
    'the preset line breaks long host messages',
  );
  assert.equal(presetLine.props['data-role'], 'preset-dialog-error');
  assert.equal(presetLine.props['data-preset-dialog-error'], 'unknown', 'a missing code is still stated, never omitted');

  const failureLine = shared.errorLine({ tag: 'p', fontSize: 13, margin: 0, wrap: true, text: 'Error: boom' });
  assert.equal(failureLine.type, 'p', 'the failure card’s line is a paragraph, not a div');
  assert.deepEqual(
    { ...failureLine.props.style },
    { fontSize: 13, color: red, margin: 0, wordBreak: 'break-word' },
    'and it carries the paragraph reset the others do not',
  );
  assert.equal(failureLine.props['data-role'], undefined, 'the failure card carries no dialog marker');
  assert.equal(failureLine.props['data-region-error'], undefined);

  // The size is the caller’s, not a constant the factory hides: another size is
  // another style, and the two dialog lines keep 13 explicitly.
  assert.equal(shared.errorLine({ fontSize: 12, text: 'x' }).props.style.fontSize, 12);
  assert.equal(
    shared.errorLine({ text: 'x' }).props.style.fontSize,
    undefined,
    'and with no size stated there is no default to hide behind (reviewer g-061 batch 2)',
  );

  // Three consumers, one implementation — and no call site writes the line out
  // again. The entry states both of its lines through the factory; the chunk
  // keeps its own adapter (it reads the model) but builds the element with it.
  const entry = readFileSync(join(here, '..', 'client.js'), 'utf8');
  assert.equal(occurrencesOf(entry, "'data-role': 'region-error'"), 0, 'the entry no longer writes the line by hand');
  assert.equal(occurrencesOf(entry, "role: 'region-error'"), 1);
  assert.equal(occurrencesOf(entry, "probe: 'data-region-error'"), 1);
  assert.equal(occurrencesOf(entry, 'errorLine({'), 2, 'the region dialog and the failure card, and nothing else');
  const presets = chunkCode(readFileSync(join(here, '..', 'client.presets.js'), 'utf8'));
  assert.equal(occurrencesOf(presets, "'data-preset-dialog-error': typeof"), 0, 'the preset line is not built locally');
  assert.equal(occurrencesOf(presets, "role: 'preset-dialog-error'"), 1);
  assert.equal(occurrencesOf(presets, "probe: 'data-preset-dialog-error'"), 1);
  // g-082: the tag manager's own line is the fourth consumer of the factory —
  // same shape, its own role/probe, still built by `errorLine`.
  assert.equal(occurrencesOf(presets, "role: 'tag-dialog-error'"), 1);
  assert.equal(occurrencesOf(presets, "probe: 'data-tag-dialog-error'"), 1);
  assert.equal(occurrencesOf(presets, 'errorLine({'), 2, 'the preset and tag dialogs, and nothing else in this chunk');

  // At run time: a refused custom address still renders that exact line — the
  // marker, the code and a red, non-wrapping 13px div and nothing else.
  const page = makePage({
    responses: defaultResponses({
      [PATHS.downloadRegion]: (target, init) =>
        init.method === 'PUT'
          ? {
              status: 200,
              payload: {
                ok: false,
                code: 'registry-invalid',
                message: 'the host refused it',
                region: 'custom',
                registry: null,
                effectiveFrom: 'unchanged',
              },
            }
          : { payload: regionFixture() },
    }),
  });
  let tree = await openTab(page, 'advanced');
  chooseRegion(tree, 'custom');
  tree = page.draw();
  typeInto(tree, 'region-input', 'https://mirror.example/npm');
  tree = page.draw();
  clickButton(tree, { 'data-action': 'region-save' });
  const refused = oneBy(await page.flush(), 'data-role', 'region-error');
  assert.deepEqual(
    { ...refused.props.style },
    { fontSize: 13, color: red },
    'the rendered line is the factory’s, point for point',
  );
});

test('client: g-061 — the carded empty state is shared; the other two are not, and say why (criterion 3)', async () => {
  const shared = loadClient('throw').module.__internals.shared;
  // One implementation of「a list with no rows draws a card」: the container and
  // its marker, nothing else. The text inside stays the caller’s — one line in
  // 「高级」, a title plus a body in 「提示词总览」.
  const card = shared.emptyCard('overrides', 'nothing');
  assert.equal(card.type, 'div');
  assert.equal(card.props['data-empty'], 'overrides');
  assert.deepEqual({ ...card.props.style }, { ...shared.cardStyle });
  assert.equal(card.props.children, 'nothing');

  // Two consumers, and the page really renders both of them.
  const advanced = makePage({
    responses: defaultResponses({ [PATHS.overrides]: { payload: overridesFixture({ merged: { overrides: [] } }) } }),
  });
  const emptyOverrides = oneBy(await openAdvanced(advanced), 'data-empty', 'overrides');
  assert.deepEqual({ ...emptyOverrides.props.style }, { ...shared.cardStyle }, '「高级」still draws the card');
  assert.equal(strings(emptyOverrides).join(''), advanced.zh.ovEmpty);

  const overview = makePage({
    responses: defaultResponses({
      [PATHS.snapshot]: { payload: snapshotFixture({ effective: { sections: [] } }) },
    }),
  });
  const emptySections = oneBy(await openOverview(overview), 'data-empty', 'sections');
  assert.deepEqual({ ...emptySections.props.style }, { ...shared.cardStyle }, '「提示词总览」still draws the card');
  assert.equal(strings(emptySections).join(''), `${overview.zh.emptyTitle}${overview.zh.emptyBody}`);

  // The other two empty states are **not** this shape and stay as they were:
  // different container, different marker family, different box. The assertions
  // record the reason rather than a merge nobody can see.
  const history = chunkCode(readFileSync(join(here, '..', 'client.history.js'), 'utf8'));
  assert.match(
    history,
    /'data-empty': 'history', style: metaStyle/,
    '「版本历史」prints one meta line, with no card at all — merging it would add a box',
  );
  const presets = chunkCode(readFileSync(join(here, '..', 'client.presets.js'), 'utf8'));
  assert.match(
    presets,
    /'data-region': 'presets-empty', style: \{ margin: 0, \.\.\.metaStyle \}/,
    '「我的预设」prints a bare marked paragraph with its own margin — a different container and marker family',
  );
});

test('client: g-061 — one pre-wrap text box, parameterised point by point (criteria 3, 4)', async () => {
  const shared = loadClient('throw').module.__internals.shared;
  const mono = shared.token.mono;
  const l1 = `1px solid ${shared.token.borderL1}`;
  const l2 = `1px solid ${shared.token.borderL2}`;
  const dim = shared.token.labelSecondary;
  // The skeleton is the same everywhere; the box around it is the caller’s.
  // The history preview’s box is the one that names **no** family: the key is
  // absent from the style object, exactly as it was before the merge, so the
  // pre element keeps taking the browser’s own default instead of the theme’s
  // stack. Asserting `fontFamily: mono` here would have frozen a visible
  // change as if it were the baseline.
  const historyBox = shared.monoTextBox({
    padding: '4px 6px',
    radius: 6,
    border: shared.token.borderL1,
    maxHeight: 200,
    scroll: 'overflowY',
  });
  assert.deepEqual(
    { ...historyBox },
    {
      margin: 0,
      fontSize: 12,
      whiteSpace: 'pre-wrap',
      wordBreak: 'break-word',
      padding: '4px 6px',
      borderRadius: 6,
      border: l1,
      maxHeight: 200,
      overflowY: 'auto',
    },
    'the history preview’s box, field for field',
  );
  assert.equal('fontFamily' in historyBox, false, 'and with no font family at all, which is its own state');
  // Negative: every one of those differences is a parameter, and none of them
  // has a default that could absorb a call site’s value.
  assert.equal(shared.monoTextBox({}).maxHeight, undefined, 'no default maxHeight');
  assert.equal(shared.monoTextBox({}).padding, undefined, 'no default padding');
  assert.equal(shared.monoTextBox({}).borderRadius, undefined, 'no default radius');
  assert.equal(shared.monoTextBox({}).border, undefined, 'no default border');
  assert.equal(shared.monoTextBox({}).overflow, undefined, 'no default scrolling');
  assert.equal(shared.monoTextBox({}).lineHeight, undefined, 'no default line height');
  assert.equal(shared.monoTextBox({}).color, undefined, 'no default colour');
  assert.equal('fontFamily' in shared.monoTextBox({}), false, 'no default font family either');
  assert.equal(shared.monoTextBox({ mono: false }).fontFamily, 'inherit', 'inherit is stated, not assumed');
  assert.equal(shared.monoTextBox({ mono: true }).fontFamily, mono, 'and the theme’s stack is stated when it is meant');
  assert.deepEqual(
    [true, false].map((mono) => 'fontFamily' in shared.monoTextBox({ mono })),
    [true, true],
    'both stated families really write the key',
  );
  // The four heights the page really uses are four different boxes.
  assert.deepEqual(
    [200, 220, 320, 460].map((maxHeight) => shared.monoTextBox({ maxHeight }).maxHeight),
    [200, 220, 320, 460],
  );

  // Five consumers across three chunks; no chunk writes the skeleton out again
  // (the diff-op line keeps only its two break rules — it is not a box).
  for (const name of CHUNK_FILES) {
    const code = chunkCode(readFileSync(join(here, '..', name), 'utf8'));
    assert.equal(occurrencesOf(code, 'fontFamily:'), 0, `${name}: no local font family decision is left`);
  }
  const presets = chunkCode(readFileSync(join(here, '..', 'client.presets.js'), 'utf8'));
  const overviewCode = chunkCode(readFileSync(join(here, '..', 'client.overview.js'), 'utf8'));
  const historyCode = chunkCode(readFileSync(join(here, '..', 'client.history.js'), 'utf8'));
  assert.equal(occurrencesOf(presets, 'monoTextBox({'), 1);
  assert.equal(occurrencesOf(overviewCode, 'monoTextBox({'), 3, 'the section body, the full text and the diff detail');
  assert.equal(occurrencesOf(historyCode, 'monoTextBox({'), 1);

  // At run time: the same three overview boxes and the preset preview, each
  // still carrying its own values.
  const page = makePage({ responses: defaultResponses() });
  let tree = await openOverview(page);
  clickButton(tree, { 'data-action': 'expand', 'data-section-name': 'project:alpha' });
  tree = await page.flush();
  assert.deepEqual(
    { ...oneBy(tree, 'data-section-full', 'project:alpha').props.style },
    {
      margin: 0,
      fontSize: 12,
      whiteSpace: 'pre-wrap',
      wordBreak: 'break-word',
      fontFamily: mono,
      padding: '8px 10px',
      borderRadius: 8,
      border: l2,
      lineHeight: '18px',
      maxHeight: 320,
      overflow: 'auto',
      color: dim,
    },
    'the expanded section’s body keeps 8/10, radius 8, L2 and 320',
  );
  clickTab(tree, 'view', 'full');
  tree = await page.flush();
  assert.deepEqual(
    { ...oneBy(tree, 'data-full-text', 'rendered').props.style },
    {
      margin: 0,
      fontSize: 12,
      whiteSpace: 'pre-wrap',
      wordBreak: 'break-word',
      fontFamily: mono,
      padding: '10px 12px',
      borderRadius: 8,
      border: l2,
      lineHeight: '18px',
      maxHeight: 460,
      overflow: 'auto',
      color: dim,
    },
    'the full text keeps 10/12, radius 8, L2 and 460',
  );
  assert.deepEqual(
    { ...oneBy(tree, 'data-diff-detail', 'project:alpha').props.style },
    {
      margin: 0,
      fontSize: 12,
      whiteSpace: 'pre-wrap',
      wordBreak: 'break-word',
      fontFamily: mono,
      padding: '6px 8px',
      borderRadius: 6,
      lineHeight: '18px',
      maxHeight: 220,
      overflow: 'auto',
    },
    'the diff detail keeps 6/8, radius 6, no stroke and 220',
  );

  const presetPage = makePage({ responses: defaultResponses() });
  const presetTree = await openTab(presetPage, 'presets');
  const previews = collect(presetTree, (node) => node.props && node.props['data-role'] === 'preset-preview');
  assert.equal(previews.length, 2, 'one preview per stored preset');
  for (const preview of previews) {
    assert.deepEqual(
      { ...preview.props.style },
      {
        margin: 0,
        fontSize: 12,
        whiteSpace: 'pre-wrap',
        wordBreak: 'break-word',
        fontFamily: 'inherit',
        color: shared.token.labelSecondary,
      },
      'the preset preview is the one box that inherits the page font',
    );
  }

  // …and the history preview’s box, at run time, still names no family: the
  // rendered pre element carries the same key-less skeleton it carried before the
  // merge, so the browser keeps choosing its font.
  const historyPage = makePage({ responses: defaultResponses() });
  let historyTree = await openHistory(historyPage);
  clickButton(historyRowOf(historyTree, '2'), { 'data-action': 'history-preview', 'data-history-id': '2' });
  historyTree = await historyPage.flush();
  const previewTexts = collect(historyTree, (node) => node.props && node.props['data-preview-text'] !== undefined);
  assert.equal(previewTexts.length, 2, 'the preview renders its before and after boxes');
  for (const node of previewTexts) {
    assert.equal('fontFamily' in node.props.style, false, `${node.props['data-preview-text']}: no font family is stated`);
    assert.deepEqual(
      { ...node.props.style },
      {
        margin: 0,
        fontSize: 12,
        whiteSpace: 'pre-wrap',
        wordBreak: 'break-word',
        padding: '4px 6px',
        borderRadius: 6,
        border: `1px solid ${shared.token.borderL1}`,
        maxHeight: 200,
        overflowY: 'auto',
      },
      `${node.props['data-preview-text']}: the history box keeps 4/6, radius 6, L1, 200 and one-axis scrolling`,
    );
  }
});
// #endregion

// #region g-061 batch 3: the dialog shell, the ghost button families, the session row and the search

test('client: g-061 — one dialog card, and every call site’s own measurements survive (criteria 3, 4)', async () => {
  const shared = loadClient('throw').module.__internals.shared;
  const token = shared.token;
  // The shell all four call sites share: the card's own stroke, surface and
  // radius, plus the dialog padding and shadow they all state identically.
  const shell = {
    border: `1px solid ${token.surfaceStroke}`,
    background: token.surface,
    borderRadius: 10,
    display: 'flex',
    flexDirection: 'column',
    padding: '16px 18px',
    boxShadow: '0 12px 32px rgba(0, 0, 0, 0.35)',
  };
  // The factory, field for field — and the negative that keeps it honest: a
  // measurement nobody states is a measurement nobody writes, so no default can
  // absorb a call site's value.
  assert.deepEqual(
    { ...shared.dialogCardStyle({ width: '100%', gap: 10, maxWidth: 480 }) },
    { ...shell, width: '100%', gap: 10, maxWidth: 480 },
  );
  const bare = shared.dialogCardStyle({ width: '100%' });
  for (const key of ['gap', 'maxWidth', 'maxHeight', 'height', 'overflow', 'overflowY', 'position']) {
    assert.equal(key in bare, false, `${key} is written only because a caller states it`);
  }
  assert.deepEqual(
    {
      ...shared.dialogCardStyle({
        width: 'min(1040px, 92vw)',
        maxWidth: '92vw',
        height: 'h',
        maxHeight: 'm',
        overflow: 'overflowY',
        position: 'relative',
      }),
    },
    {
      ...shell,
      width: 'min(1040px, 92vw)',
      maxWidth: '92vw',
      height: 'h',
      maxHeight: 'm',
      overflowY: 'auto',
      position: 'relative',
    },
    'which axis scrolls is the call site’s word, so overflowY and overflow stay two declarations',
  );

  // Four call sites, one shell: two in the entry, one in each of the two chunks
  // that draw dialogs of their own.
  const entry = readFileSync(join(here, '..', 'client.js'), 'utf8');
  assert.equal(occurrencesOf(entry, 'dialogCardStyle({'), 2, 'the confirmation and the「自定义」dialog');
  const presets = chunkCode(readFileSync(join(here, '..', 'client.presets.js'), 'utf8'));
  assert.equal(occurrencesOf(presets, 'dialogCardStyle({'), 1);
  const history = chunkCode(readFileSync(join(here, '..', 'client.history.js'), 'utf8'));
  assert.equal(occurrencesOf(history, 'dialogCardStyle({'), 1);
  // Two other card-shaped blocks are **not** this shell and stay as they are:
  // they are content cards with their own gaps and no dialog padding or shadow.
  assert.equal(occurrencesOf(history, '...cardStyle'), 1, 'the comparison card is a content card, not a dialog');
  assert.equal(occurrencesOf(presets, '...cardStyle'), 2, 'so are the preset card and the library-error box');

  // …and each one really draws what it states. The confirmation first: 480,
  // 80vh, one axis, and **no** gap at all — its three-level grouping is the
  // `marginTop` spacing §17 describes — with the warning stroke declared after
  // the shell so that the warning is the stroke that wins.
  const confirm = makePage({
    responses: defaultResponses({
      [PATHS.overrides]: {
        payload: layeredOverrides([{ name: CUSTOM_SECTION_NAME, action: 'replace', text: 'stored text' }]),
      },
    }),
  });
  clickButton(await confirm.flush(), { 'data-action': 'mine-reset' });
  const confirmCard = oneBy(await confirm.flush(), 'data-region', 'confirm');
  assert.deepEqual(
    { ...confirmCard.props.style },
    { ...shell, width: '100%', maxWidth: 480, maxHeight: '80vh', overflowY: 'auto', borderColor: token.stateWarn },
    'the confirmation’s own 480 / 80vh / one-axis / no-gap, plus its warning stroke',
  );
  assert.equal('gap' in confirmCard.props.style, false, 'the confirmation has never had a gap, and gains none');

  // The「自定义」dialog: 480 and a gap, and **neither** a maxHeight nor an
  // overflow. It is the one call site that states neither, kept as it is.
  const region = makePage({ responses: defaultResponses() });
  let regionTree = await openTab(region, 'advanced');
  chooseRegion(regionTree, 'custom');
  regionTree = region.draw();
  const regionCard = oneBy(regionTree, 'data-region', 'region-dialog');
  assert.deepEqual({ ...regionCard.props.style }, { ...shell, width: '100%', gap: 10, maxWidth: 480 });
  for (const key of ['maxHeight', 'overflow', 'overflowY', 'height', 'position']) {
    assert.equal(key in regionCard.props.style, false, `the「自定义」dialog states no ${key}`);
  }

  // The preset editor: 520 rather than 480, and a two-axis scroll rather than
  // `overflowY`. Both are the page's own values and both are kept.
  const presetsPage = makePage({ responses: defaultResponses() });
  let presetsTree = await openTab(presetsPage, 'presets');
  clickButton(presetsTree, { 'data-action': 'preset-new' });
  presetsTree = await presetsPage.flush();
  const presetCard = oneBy(presetsTree, 'data-region', 'preset-editor-dialog');
  assert.deepEqual(
    { ...presetCard.props.style },
    { ...shell, width: '100%', gap: 10, maxWidth: 520, maxHeight: '80vh', overflow: 'auto' },
    'the preset dialog keeps its 520 and its two-axis scroll',
  );
  assert.equal('overflowY' in presetCard.props.style, false, 'and states no overflowY');

  // The history comparison modal: its own proportional width, both a height and
  // a maxHeight, the redundant 92vw maxWidth (kept, because removing a declared
  // value is a change even where it has no effect), and `position: relative`
  // because its close button is anchored to that corner.
  const historyPage = makePage({ responses: defaultResponses() });
  let historyTree = await openHistory(historyPage);
  clickButton(historyRowOf(historyTree, '2'), { 'data-action': 'history-preview', 'data-history-id': '2' });
  historyTree = await historyPage.flush();
  const modalCard = oneBy(historyTree, 'data-region', 'history-preview-modal');
  assert.deepEqual(
    { ...modalCard.props.style },
    {
      ...shell,
      width: 'min(1040px, 92vw)',
      gap: 10,
      maxWidth: '92vw',
      height: 'min(82vh, 900px)',
      maxHeight: 'min(82vh, 900px)',
      overflowY: 'auto',
      position: 'relative',
    },
    'the history modal keeps its redundant maxWidth and its relative position',
  );
});

test('client: g-061 — one dialog title line and one actions row, at each call site’s values (criteria 3, 4)', async () => {
  const shared = loadClient('throw').module.__internals.shared;
  const token = shared.token;
  assert.deepEqual(
    { ...shared.dialogTitleStyle({ fontSize: 14, tone: token.stateWarn, lineHeight: 1.4 }) },
    { fontSize: 14, fontWeight: 600, lineHeight: 1.4, color: token.stateWarn },
  );
  const plainTitle = shared.dialogTitleStyle({ fontSize: 15 });
  assert.deepEqual({ ...plainTitle }, { fontSize: 15, fontWeight: 600 }, 'no tone and no line height unless stated');
  assert.equal('color' in plainTitle, false);
  assert.equal('lineHeight' in plainTitle, false);

  assert.deepEqual(
    { ...shared.dialogActionsStyle({ divider: true }) },
    { display: 'flex', gap: 8, marginTop: 16, paddingTop: 12, borderTop: `1px solid ${token.borderL1}` },
  );
  assert.deepEqual(
    { ...shared.dialogActionsStyle({ align: 'flex-end', wrap: true }) },
    { display: 'flex', gap: 8, justifyContent: 'flex-end', flexWrap: 'wrap' },
    'the preset row is right-aligned and wraps, and carries no divider',
  );

  const entry = readFileSync(join(here, '..', 'client.js'), 'utf8');
  assert.equal(occurrencesOf(entry, 'dialogTitleStyle({'), 1, 'the confirmation’s title, reused by the region dialog');
  assert.equal(occurrencesOf(entry, 'dialogActionsStyle({'), 1, 'and its actions row, likewise');
  const presets = chunkCode(readFileSync(join(here, '..', 'client.presets.js'), 'utf8'));
  assert.equal(occurrencesOf(presets, 'dialogTitleStyle({'), 1);
  assert.equal(occurrencesOf(presets, 'dialogActionsStyle({'), 1);
  // The history modal's head is a different shape — a flex row holding a title
  // beside an absolutely positioned close button — and stays one: it takes
  // neither factory.
  const history = chunkCode(readFileSync(join(here, '..', 'client.history.js'), 'utf8'));
  assert.equal(occurrencesOf(history, 'dialogTitleStyle({'), 0, 'the history head is not this shape');
  assert.equal(occurrencesOf(history, 'dialogActionsStyle({'), 0, 'and it has no actions row');

  // Rendered: the confirmation and the「自定义」dialog are the **same two
  // objects**, which is what「完全同级」means here; the preset dialogs are their
  // own, at their own 15.
  const page = makePage({
    responses: defaultResponses({
      [PATHS.overrides]: {
        payload: layeredOverrides([{ name: CUSTOM_SECTION_NAME, action: 'replace', text: 'stored text' }]),
      },
    }),
  });
  clickButton(await page.flush(), { 'data-action': 'mine-reset' });
  const tree = await page.flush();
  const confirmTitle = elementChildren(oneBy(tree, 'data-region', 'confirm'))[0];
  assert.deepEqual(
    { ...confirmTitle.props.style },
    { fontSize: 14, fontWeight: 600, lineHeight: 1.4, color: token.stateWarn },
    'the confirmation’s title is 14, warns, and states its own line height',
  );
  const confirmActions = oneBy(tree, 'data-role', 'confirm-actions');
  assert.deepEqual(
    { ...confirmActions.props.style },
    { display: 'flex', gap: 8, marginTop: 16, paddingTop: 12, borderTop: `1px solid ${token.borderL1}` },
    'and its actions row carries the top divider',
  );

  const region = makePage({ responses: defaultResponses() });
  let regionTree = await openTab(region, 'advanced');
  chooseRegion(regionTree, 'custom');
  regionTree = region.draw();
  const regionTitle = elementChildren(oneBy(regionTree, 'data-region', 'region-dialog'))[0];
  assert.deepEqual(
    { ...regionTitle.props.style },
    { ...confirmTitle.props.style },
    'the「自定义」title draws the confirmation’s own values',
  );
  const regionActions = oneBy(regionTree, 'data-role', 'region-actions');
  assert.deepEqual(
    { ...regionActions.props.style },
    { ...confirmActions.props.style },
    'and so does its actions row — the two dialogs stay exactly同级',
  );
  // Two bindings, not two values that happen to agree: both「自定义」nodes take
  // the confirmation's own constants, so the two cannot drift apart.
  assert.equal(occurrencesOf(entry, 'style: confirmTitleStyle'), 2, 'one title object for both dialogs');
  assert.equal(occurrencesOf(entry, 'style: confirmActionsStyle'), 2, 'and one actions row');

  const presetsPage = makePage({ responses: defaultResponses() });
  let presetsTree = await openTab(presetsPage, 'presets');
  clickButton(presetsTree, { 'data-action': 'preset-new' });
  presetsTree = await presetsPage.flush();
  const presetCard = oneBy(presetsTree, 'data-region', 'preset-editor-dialog');
  assert.deepEqual(
    { ...elementChildren(presetCard)[0].props.style },
    { fontSize: 15, fontWeight: 600 },
    'the preset dialog keeps the 15 beside the confirmation’s 14',
  );
  assert.deepEqual(
    { ...oneBy(presetsTree, 'data-role', 'preset-dialog-actions').props.style },
    { display: 'flex', gap: 8, justifyContent: 'flex-end', flexWrap: 'wrap' },
    'and keeps its right alignment and its (currently idle) wrap',
  );
});

test('client: g-061 — three ghost-button families, and not one drift repaired (criteria 3, 4)', async () => {
  const shared = loadClient('throw').module.__internals.shared;
  const token = shared.token;
  // chip: the pill. 999 and 3px/10px are the shape; the colours are the
  // caller's, and the three call sites really differ in their unselected text.
  assert.deepEqual(
    { ...shared.chipButtonStyle({ cursor: 'pointer', color: 'c', background: 'b', border: 's' }) },
    {
      font: 'inherit',
      fontSize: 12,
      lineHeight: '18px',
      padding: '3px 10px',
      borderRadius: 999,
      cursor: 'pointer',
      color: 'c',
      background: 'b',
      border: '1px solid s',
    },
  );
  // mini: radius 6, and **no lineHeight key** unless the caller states one —
  // three of the five call sites state none, and adding the 18px would change
  // how tall those rows are.
  const mini = shared.miniButtonStyle({ padding: '2px 8px', color: 'c', background: 'transparent', border: 'none' });
  assert.deepEqual(
    { ...mini },
    {
      font: 'inherit',
      fontSize: 12,
      padding: '2px 8px',
      borderRadius: 6,
      cursor: 'pointer',
      color: 'c',
      background: 'transparent',
      border: 'none',
    },
  );
  assert.equal('lineHeight' in mini, false, 'no line height is written unless the caller states one');
  assert.equal(
    shared.miniButtonStyle({ padding: 'p', lineHeight: '18px', color: 'c', background: 'b', border: 'x' }).lineHeight,
    '18px',
    'and it is written verbatim when it is',
  );

  const entry = readFileSync(join(here, '..', 'client.js'), 'utf8');
  assert.equal(occurrencesOf(entry, 'chipButtonStyle({'), 3, 'the layer selector, the pinned entries and the search fallback');
  assert.equal(occurrencesOf(entry, 'miniButtonStyle({'), 1, '「显示更多」 — the row family is the session row');
  const history = chunkCode(readFileSync(join(here, '..', 'client.history.js'), 'utf8'));
  assert.equal(occurrencesOf(history, 'miniButtonStyle({'), 3, 'the two side buttons, the pager and the scope option row');
  const overview = chunkCode(readFileSync(join(here, '..', 'client.overview.js'), 'utf8'));
  assert.equal(
    occurrencesOf(overview, 'miniButtonStyle({'),
    2,
    'the section expand toggle and the overview scope option row (g-073)',
  );
  // The pager's 2px/10px is this family's one odd value, and it is kept, stated.
  assert.match(history, /padding: '2px 10px'/, 'the pager keeps the padding its neighbours do not use');
  for (const name of CHUNK_FILES) {
    const code = chunkCode(readFileSync(join(here, '..', name), 'utf8'));
    assert.equal(code.includes('borderRadius: 999'), false, `${name}: the pill radius is not spelled out again`);
  }

  // Rendered, chip by chip. `tabs()` is this factory's own control under every
  // renderer (g-063 H2: the Host's `SegmentedTabs` divides its width into equal
  // fractions, which six long Chinese labels do not fit), so the pill below is
  // the one the page really draws. Since g-070 the chip family's rendered call
  // site is the「我的 Prompt」layer selector (`data-tab-key="mine-layer"`) — the
  // first-level bar is `mainTabStrip()`'s plain text and is asserted separately —
  // so this pair reads the pills off that group.
  const page = makeOpenPage({ useSessions: sessionsHook(FILTER_SESSIONS), responses: defaultResponses() });
  const tree = await page.flush();
  const chip = {
    font: 'inherit',
    fontSize: 12,
    lineHeight: '18px',
    padding: '3px 10px',
    borderRadius: 999,
    cursor: 'pointer',
  };
  const layerTab = (selected) =>
    findOne(
      tree,
      (node) =>
        node.type === 'button' &&
        node.props['data-tab-key'] === 'mine-layer' &&
        node.props['aria-selected'] === selected,
      `the ${selected ? 'selected' : 'unselected'} layer chip`,
    );
  assert.deepEqual(
    { ...layerTab(true).props.style },
    { ...chip, color: token.buttonLabel, background: token.buttonFill, border: '1px solid transparent' },
    'the selected layer chip keeps the button fill under a transparent stroke',
  );
  assert.deepEqual(
    { ...layerTab(false).props.style },
    { ...chip, color: token.labelSecondary, background: 'transparent', border: `1px solid ${token.borderL2}` },
    'and the unselected one keeps the **secondary** text the other two chips do not use',
  );
  const pill = {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 4,
    opacity: 1,
    outline: 'none',
    outlineOffset: undefined,
  };
  assert.deepEqual(
    { ...oneBy(tree, 'data-pinned', 'global').props.style },
    { ...chip, ...pill, color: token.labelPrimary, background: 'transparent', border: `1px solid ${token.borderL2}` },
    'the pinned entries use the primary text colour, not the tabs’ secondary one',
  );
  assert.deepEqual(
    { ...oneBy(tree, 'data-pinned', 'current').props.style },
    { ...chip, ...pill, color: token.buttonLabel, background: token.buttonFill, border: '1px solid transparent' },
    'and the selected pinned entry is the same pill in its selected state',
  );
  typeInto(tree, 'session-search', 'zzz-nothing-matches');
  const searched = await page.flush();
  assert.deepEqual(
    {
      ...findOne(searched, (node) => node.type === 'button' && node.props['data-action'] === 'session-use-input').props
        .style,
    },
    { ...chip, color: token.labelPrimary, background: 'transparent', border: `1px solid ${token.borderL2}` },
    'the「使用这串 id」 fallback is the third chip',
  );

  // mini, rendered: 「显示更多」 with its 18px and its 20px indent…
  const many = manyWorkspaceSessions(1, 20);
  const morePage = makeOpenPage({
    useSessions: sessionsHook(many.sessions),
    useWorkspaces: workspacesHook(many.workspaces),
    responses: defaultResponses(),
  });
  const moreTree = await morePage.flush();
  const more = findOne(moreTree, (node) => node.props && node.props['data-action'] === 'scope-more');
  assert.deepEqual(
    { ...more.props.style },
    {
      font: 'inherit',
      fontSize: 12,
      lineHeight: '18px',
      textAlign: 'left',
      padding: '2px 8px 2px 20px',
      borderRadius: 6,
      cursor: 'pointer',
      color: token.stateBusiness,
      background: 'transparent',
      border: 'none',
      userSelect: 'none',
      outline: 'none',
      outlineOffset: undefined,
    },
    '「显示更多」 carries the row indent and a line height',
  );

  // …the overview's expand toggle, which states **no** line height…
  const overviewPage = makePage({ responses: defaultResponses() });
  const overviewTree = await openOverview(overviewPage);
  const expand = collect(overviewTree, (node) => node.props && node.props['data-action'] === 'expand')[0];
  assert.deepEqual(
    { ...expand.props.style },
    {
      font: 'inherit',
      fontSize: 12,
      padding: '2px 8px',
      borderRadius: 6,
      cursor: 'pointer',
      color: token.labelSecondary,
      background: 'transparent',
      border: `1px solid ${token.borderL2}`,
    },
  );
  assert.equal('lineHeight' in expand.props.style, false, 'the expand toggle states none, and gains none');

  // …and the history row's side buttons, which state none either.
  const historyPage = makePage({ responses: defaultResponses() });
  const historyTree = await openHistory(historyPage);
  const side = findOne(
    historyRowOf(historyTree, '2'),
    (node) => node.props && node.props['data-action'] === 'history-preview',
  );
  assert.deepEqual(
    { ...side.props.style },
    {
      font: 'inherit',
      fontSize: 12,
      padding: '2px 8px',
      borderRadius: 6,
      cursor: 'pointer',
      color: token.labelSecondary,
      background: 'transparent',
      border: `1px solid ${token.borderL2}`,
    },
  );
  assert.equal('lineHeight' in side.props.style, false, 'and neither do these');
});

test('client: g-061 — one session-row paint, with both trees’ ARIA and markers untouched (criteria 3, 4, 5)', async () => {
  const shared = loadClient('throw').module.__internals.shared;
  const token = shared.token;
  // The row's own paint, field for field. `boxShadow` and `outlineOffset` are
  // keys the factory always writes — `undefined` where the state does not apply
  // — so they are asserted as keys, not left out of the expectation.
  const paint = (over) => ({
    cursor: 'pointer',
    userSelect: 'none',
    background: 'transparent',
    outline: 'none',
    outlineOffset: undefined,
    borderRadius: 6,
    font: 'inherit',
    fontSize: 12,
    lineHeight: '18px',
    textAlign: 'left',
    display: 'flex',
    alignItems: 'center',
    gap: 6,
    color: token.labelPrimary,
    boxShadow: undefined,
    border: '1px solid transparent',
    ...over,
  });
  assert.deepEqual(
    { ...shared.sessionRowStyle({ padding: '4px 8px', hovered: false, focused: false, selected: false, active: false }) },
    { ...paint({ padding: '4px 8px' }) },
    'a row at rest is transparent, with no bar and no stroke',
  );
  assert.deepEqual(
    { ...shared.sessionRowStyle({ padding: '4px 8px', hovered: true, focused: true, selected: false, active: false }) },
    { ...paint({ padding: '4px 8px', background: token.hoverFill, outline: token.focusRing, outlineOffset: '-2px' }) },
    'hover and focus are the two states the shared row style mirrors',
  );
  assert.deepEqual(
    {
      ...shared.sessionRowStyle({ padding: '3px 8px 3px 20px', hovered: false, focused: false, selected: true, active: false }),
    },
    {
      ...paint({
        padding: '3px 8px 3px 20px',
        background: token.diffAddFill,
        boxShadow: `inset 3px 0 0 0 ${token.stateBusiness}`,
        border: `1px solid ${token.borderL2}`,
      }),
    },
    'the selected row takes the bar and the stroke',
  );
  assert.deepEqual(
    { ...shared.sessionRowStyle({ padding: '4px 8px', hovered: false, focused: false, selected: false, active: true }) },
    { ...paint({ padding: '4px 8px', background: token.diffAddFill }) },
    'the keyboard-highlighted row takes the fill but no bar',
  );

  const entry = readFileSync(join(here, '..', 'client.js'), 'utf8');
  assert.equal(occurrencesOf(entry, 'sessionRowStyle({'), 2, 'the tree row and the flat row, and nothing else');

  // The tree row: a level-2 `treeitem` marked `session-row`, keeping the
  // markers only it carries, and the padding with the 20px indent inside it.
  const treePage = makeOpenPage({
    useSessions: sessionsHook(WORKSPACE_SESSIONS),
    useWorkspaces: workspacesHook(workspacesFixture()),
    responses: defaultResponses(),
  });
  const tree = await treePage.flush();
  const treeRow = sessionOptions(tree)[0];
  assert.equal(treeRow.props.role, 'treeitem');
  assert.equal(treeRow.props['aria-level'], 2);
  assert.equal(treeRow.props['data-scope-parent'], 'w-alpha');
  assert.equal(typeof treeRow.props['aria-selected'], 'boolean');
  assert.equal(treeRow.props.style.padding, '3px 8px 3px 20px', 'the tree row keeps its indent inside the padding');
  assert.equal(treeRow.props.style.borderRadius, 6);
  assert.equal(treeRow.props.style.border, '1px solid transparent');
  const runningMarker = collect(tree, (node) => node.props && node.props['data-role'] === 'session-running');
  assert.equal(runningMarker.length, 1, 'the tree’s own running marker is where it was');

  // The flat fallback: an `option` in a `listbox`, marked `session-option`, with
  // none of the tree's markers and its own 4px vertical padding.
  const flatPage = makeOpenPage({ useSessions: sessionsHook(manySessions(200)), responses: defaultResponses() });
  const flatTree = await flatPage.flush();
  const flatRow = elementChildren(oneBy(flatTree, 'data-region', 'session-list'))[0];
  assert.equal(flatRow.props.role, 'option');
  assert.equal(flatRow.props['data-role'], 'session-option');
  assert.equal(flatRow.props['aria-level'], undefined, 'a flat row claims no level');
  assert.equal(flatRow.props['data-scope-parent'], undefined, 'and carries no tree marker');
  assert.equal(flatRow.props['data-session-running'], undefined);
  assert.equal(flatRow.props.style.padding, '4px 8px', 'the flat row keeps the padding the tree row does not use');

  // 「Which row is the keyboard highlight」moved from an index comparison to an
  // id one. The two forms are asserted equivalent over a list — at `-1`, at 0,
  // at the last row and past the end — before the rendered attribute is checked.
  const rows = [{ id: 'r1' }, { id: 'r2' }, { id: 'r3' }];
  const idOf = (value) => {
    const row = value >= 0 ? rows[value] : undefined;
    return row ? row.id : '';
  };
  for (const value of [-1, 0, 1, 2, 3, 99]) {
    assert.deepEqual(
      rows.map((row) => String(row.id === idOf(value) && idOf(value) !== '')),
      rows.map((row, index) => String(index === value)),
      `the id form and the index form agree at sessionActive=${value}`,
    );
  }
  const keyboardPage = makeOpenPage({ useSessions: sessionsHook(FILTER_SESSIONS), responses: defaultResponses() });
  let keyboardTree = await keyboardPage.flush();
  const search = () => oneBy(keyboardTree, 'data-role', 'session-search');
  search().props.onKeyDown({ key: 'ArrowDown', preventDefault() {} });
  keyboardTree = await keyboardPage.flush();
  const highlighted = collect(keyboardTree, (node) => node.props && node.props['data-session-active'] === 'true');
  assert.equal(highlighted.length, 1, 'exactly one row is highlighted');
  assert.equal(highlighted[0].props['data-session-id'], 's1', 'and it is the first rendered row, as before');
});

test('client: g-061 — one search comparison, two search semantics kept apart (criteria 3, 4)', async () => {
  const shared = loadClient('throw').module.__internals.shared;
  assert.equal(shared.normalizeNeedle('  Alpha  '), 'alpha');
  assert.equal(shared.normalizeNeedle(''), '');
  assert.equal(shared.normalizeNeedle(undefined), '');
  assert.equal(shared.normalizeNeedle(7), '');

  // Field by field: any field carrying the needle is a match…
  assert.equal(shared.matchesNeedle(['Alpha One', 's1', '/work/alpha'], 'alpha'), true);
  assert.equal(shared.matchesNeedle(['Alpha One', 's1', '/work/alpha'], 'one'), true);
  assert.equal(shared.matchesNeedle(['Alpha One', 's1', '/work/alpha'], '/work'), true);
  // …and no single field carrying half of it is **not** one. The shared
  // comparison never joins the fields: a joined haystack would let a match span
  // the boundary, and a new hit is a new `data-history-scope-shown` count.
  assert.equal(shared.matchesNeedle(['Alpha One', 's1', '/work/alpha'], 'one s1'), false);
  assert.equal(shared.matchesNeedle(['Alpha One', 's1', '/work/alpha'], 's1 /work'), false);
  // The cached path is the session list's own: one pre-lowercased haystack.
  assert.equal(shared.matchesNeedle([], 'one alpha', { cached: 's1 alpha one alpha one /work/alpha' }), true);
  assert.equal(shared.matchesNeedle([], 'one alpha', { cached: 'alpha one' }), false);
  assert.equal(shared.matchesNeedle(['Alpha'], 'alpha', { cached: 7 }), true, 'a non-string cache is not a cache');
  assert.equal(shared.matchesNeedle([undefined, null, 3], 'x'), false, 'a non-string field simply does not match');
  assert.equal(shared.matchesNeedle([], ''), true, 'the empty needle matches everything');

  const entry = readFileSync(join(here, '..', 'client.js'), 'utf8');
  assert.equal(
    occurrencesOf(entry, '= normalizeNeedle('),
    5,
    'the flat filter, the tree derivation, the history scope and the two tab-owned scopes (g-073)',
  );
  assert.equal(
    occurrencesOf(entry, 'matchesNeedle(['),
    4,
    'the session rows, the history scope options and the two tab-owned scopes (g-073)',
  );
  assert.equal(occurrencesOf(entry, "join(' ').toLowerCase()"), 1, 'the session list builds its cache where it always did');
  assert.match(entry, /if \(needle\.length === 0\) return list\.slice\(\);/, 'and the flat filter still returns a copy');
  assert.match(
    entry,
    /if \(needle\.length === 0\) return historyScopes\.options;/,
    'while the history scope still returns its own array',
  );

  // The session side keeps the cache's answers: a query that only the joined
  // haystack carries — the tail of the title against the head of the next field
  // — still finds the row.
  const page = makeOpenPage({ useSessions: sessionsHook(FILTER_SESSIONS), responses: defaultResponses() });
  let tree = await page.flush();
  typeInto(tree, 'session-search', 'one alpha');
  tree = await page.flush();
  assert.deepEqual(
    sessionOptions(tree).map((row) => row.props['data-session-id']),
    ['s1'],
    'the session side still searches its pre-joined haystack, so a match may span two fields',
  );
  typeInto(tree, 'session-search', 'zzz');
  tree = await page.flush();
  assert.deepEqual(sessionOptions(tree), [], 'and a query no field carries finds nothing');

  // The history scope list has no cache and compares field by field: the same
  // cross-field needle finds nothing there, so the published count stays where
  // it was.
  const historyPage = makePage({
    useSessions: sessionsHook(WORKSPACE_SESSIONS),
    useWorkspaces: workspacesHook(workspacesFixture()),
    responses: defaultResponses(),
  });
  let historyTree = await openHistory(historyPage);
  clickButton(historyTree, { 'data-action': 'history-scope-toggle' });
  historyTree = await historyPage.flush();
  const shown = () => oneBy(historyTree, 'data-history-scope-list', 'scroll').props['data-history-scope-shown'];
  assert.equal(shown(), '2', 'the whole candidate list to start with');
  typeInto(historyTree, 'history-scope-search', 'repo a1');
  historyTree = await historyPage.flush();
  assert.equal(shown(), '0', 'no cross-field hit on this side, and therefore no new count');
  typeInto(historyTree, 'history-scope-search', 'a1');
  historyTree = await historyPage.flush();
  assert.equal(shown(), '1', 'a value hit still works');
  typeInto(historyTree, 'history-scope-search', 'alpha');
  historyTree = await historyPage.flush();
  assert.equal(shown(), '1', 'and so does a label hit');
  typeInto(historyTree, 'history-scope-search', '');
  historyTree = await historyPage.flush();
  assert.equal(shown(), '2', 'and the empty query is still the whole list');
});

// #endregion

test('client: without React.lazy every chunked tab renders its card, and nothing is fetched (g-046)', async () => {
  // The same probe g-045 asserts for 「版本历史」, now for every boundary: an
  // engine whose React predates `lazy`/`Suspense` must lose the tab's content,
  // never the panel — and must not make a request it cannot use.
  const page = makePage({ withoutReactLazy: true, responses: defaultResponses() });
  const mine = await page.flush();
  assert.equal(markerOf(mine, 'data-render-state'), 'ok');
  for (const [tab, file] of TAB_CHUNKS) {
    const tree = await openTab(page, tab);
    assert.equal(oneBy(tree, 'data-region', 'tab-panel').props['data-tab-value'], tab);
    assert.equal(oneBy(tree, 'data-region', 'chunk-failure').props['data-chunk'], file);
    assert.equal(markerOf(tree, 'data-render-state'), 'ok');
  }
  assert.deepEqual(page.loaded.loadedChunkFiles, [], 'without a boundary nothing is fetched at all');
  assert.equal(markerOf(page.draw(), 'data-build-loaded'), 'none');
});

test('client: each tab’s chunk reports a digest an independent read of its file confirms (g-046)', async () => {
  // Criterion 6 at the chunk level: the third verification is the only one that
  // can catch "the bytes this page ran are not the bytes the host serves", and
  // it has to work for every chunk, not just the first one.
  const page = makePage({
    responses: defaultResponses({ [PATHS.ping]: pingResponse(chunkedBuildFixture()) }),
  });
  await page.flush();
  assert.equal(markerOf(page.draw(), 'data-build-loaded'), 'none', 'nothing has run yet');
  const fixture = chunkBuildFixture();
  const seen = [];
  for (const [tab, file] of TAB_CHUNKS) {
    await openTab(page, tab);
    seen.push(file);
    // `loadedChunkStamps()` is insertion-ordered, so the attribute is exactly
    // the chunks opened so far, in that order.
    const expected = seen.map((name) => `${name}:${fixture.find((entry) => entry.name === name).hash}`).join(',');
    const tree = page.draw();
    assert.equal(markerOf(tree, 'data-build-loaded'), expected, `${file}: the page reports its own running bytes`);
    assert.equal(markerOf(tree, 'data-build-match'), 'true', `${file}: and the manifest agrees`);
  }
});

// #endregion

// #region g-029: the plugin version the page shows

/**
 * Ping bodies that carry **no usable version**: the field is absent, or present
 * as something that declares no version — a non-string, the empty string, or
 * only whitespace. Every one of them must render as「未知」— the alternative is
 * a value no host ever sent (`v   ` included).
 */
const VERSIONLESS_PINGS = [
  ['no version field at all', { payload: { ok: true, plugin: 'dsh-prompt-setting' } }],
  ['version: null', { payload: { ok: true, plugin: 'dsh-prompt-setting', version: null } }],
  ['version: 42', { payload: { ok: true, plugin: 'dsh-prompt-setting', version: 42 } }],
  ['version: ""', { payload: { ok: true, plugin: 'dsh-prompt-setting', version: '' } }],
  ['version: "   "', { payload: { ok: true, plugin: 'dsh-prompt-setting', version: '   ' } }],
  ['version: "\\t\\n"', { payload: { ok: true, plugin: 'dsh-prompt-setting', version: '\t\n' } }],
  ['version: {}', { payload: { ok: true, plugin: 'dsh-prompt-setting', version: {} } }],
];

test('client: the version on the page is the ping\'s version, not a copy kept in the bundle', async () => {
  // A version that occurs nowhere in this repository. If the page can render it,
  // it can only have come from the answer it was handed — the negative control
  // for "no second copy of the version string".
  const sentinel = '9.9.9-sentinel';
  const page = makePage({
    responses: defaultResponses({ [PATHS.ping]: pingResponse(buildFixture('deadbeef'), sentinel) }),
  });
  const tree = await page.flush();
  assert.equal(markerOf(tree, 'data-plugin-version'), sentinel, 'the machine marker repeats the answer');
  assert.ok(hasText(tree, `v${sentinel}`), 'the title line renders v<version>');
  assert.equal(hasText(tree, `v${packageJson.version}`), false, 'the bundle\'s own version is not what was shown');
  // One ping, one host boot: the build stamp on the same render comes from that
  // same answer.
  assert.equal(markerOf(tree, 'data-build-server'), 'deadbeef');

  // Revision 17: the node is beside the page title, and it is a link to the
  // repository from **that same** ping.
  const node = oneBy(tree, 'data-role', 'plugin-version');
  assert.equal(node.type, 'a', 'with a repository URL the version is a link');
  assert.equal(node.props.href, FIXTURE_REPOSITORY_URL, 'the href is the ping\'s URL, not a literal');
  assert.equal(node.props.target, '_blank');
  assert.equal(node.props.rel, 'noreferrer noopener');
  assert.equal(node.props['data-plugin-repository'], FIXTURE_REPOSITORY_URL);
  assert.equal(node.props.title, page.zh.stPluginVersion, 'and labels which fact it is');
  assert.deepEqual(node.props.children, `v${sentinel}`, 'the link text is the version itself');
  // The title row is a sibling of the heading, above every tab.
  // Exactly one version node, and it sits in the heading's own row.
  assert.equal(
    collect(tree, (candidate) => candidate.props && candidate.props['data-role'] === 'plugin-version').length,
    1,
    'exactly one version node on the page — the placement is unique',
  );
  const titleRow = collect(
    tree,
    (candidate) =>
      Array.isArray(candidate.props && candidate.props.children)
      && candidate.props.children.some((child) => child && child.type === 'h2')
      && candidate.props.children.some(
        (child) => child && child.props && child.props['data-role'] === 'plugin-version',
      ),
  );
  assert.equal(titleRow.length, 1, 'the version sits in the same row as the page title');
  // ...and the status line no longer carries one.
  assert.equal(
    collect(oneBy(tree, 'data-region', 'status'), (candidate) => candidate.props && candidate.props['data-role'] === 'plugin-version')
      .length,
    0,
    'the status line renders no version node any more',
  );

  // A value that carries text is passed through **byte for byte**: normalizing
  // whitespace away would print a version the host did not declare.
  const padded = ' 9.9.9-padded ';
  const paddedPage = makePage({
    responses: defaultResponses({ [PATHS.ping]: pingResponse(null, padded) }),
  });
  const paddedTree = await paddedPage.flush();
  assert.equal(markerOf(paddedTree, 'data-plugin-version'), padded, 'not one byte may be trimmed away');
  assert.ok(hasText(paddedTree, `v${padded}`), 'and the node shows exactly that value');
});

test('client: without a repository URL the version is plain text, never a link', async () => {
  // Every shape of "no URL": an older host (field absent), an explicit `null`, a
  // blank string and a non-string. None of them may produce an `a` element —
  // a guessed or empty `href` would send the reader somewhere no manifest names.
  const versionless = [
    ['field absent', { ok: true, plugin: 'dsh-prompt-setting', version: '1.2.3' }],
    ['null', { ok: true, plugin: 'dsh-prompt-setting', version: '1.2.3', repositoryUrl: null }],
    ['blank', { ok: true, plugin: 'dsh-prompt-setting', version: '1.2.3', repositoryUrl: '   ' }],
    ['number', { ok: true, plugin: 'dsh-prompt-setting', version: '1.2.3', repositoryUrl: 7 }],
  ];
  for (const [name, payload] of versionless) {
    const page = makePage({ responses: defaultResponses({ [PATHS.ping]: { payload } }) });
    const tree = await page.flush();
    const node = oneBy(tree, 'data-role', 'plugin-version');
    assert.equal(node.type, 'span', `${name}: not clickable`);
    assert.equal(node.props.href, undefined, `${name}: no href is invented`);
    assert.equal(node.props['data-plugin-repository'], 'unknown', `${name}: the marker says so`);
    assert.deepEqual(node.props.children, 'v1.2.3', `${name}: the version text still renders`);
    assert.equal(markerOf(tree, 'data-plugin-version'), '1.2.3', `${name}: the root marker is unaffected`);
  }

  // A known URL with an unknown version: still a link, with the unknown copy.
  const unknownLinked = makePage({ responses: defaultResponses({ [PATHS.ping]: pingResponse(null, null) }) });
  const unknownTree = await unknownLinked.flush();
  const unknownNode = oneBy(unknownTree, 'data-role', 'plugin-version');
  assert.equal(unknownNode.type, 'a', 'an unknown version is still a link when the URL is known');
  assert.equal(unknownNode.props.href, FIXTURE_REPOSITORY_URL);
  assert.deepEqual(unknownNode.props.children, unknownLinked.zh.stPluginVersionUnknown);

  // Neither a URL nor a version: the unknown copy, plain text, no href.
  const bare = makePage({
    responses: defaultResponses({ [PATHS.ping]: { payload: { ok: true, plugin: 'dsh-prompt-setting' } } }),
  });
  const bareTree = await bare.flush();
  const bareNode = oneBy(bareTree, 'data-role', 'plugin-version');
  assert.equal(bareNode.type, 'span');
  assert.equal(bareNode.props.href, undefined);
  assert.deepEqual(bareNode.props.children, bare.zh.stPluginVersionUnknown);
});

test('client: the shipped version cannot drift from the one the host publishes', async () => {
  // Criterion 1, read from the files themselves: the two copies a human keeps
  // in sync are compared here instead of trusted.
  assert.ok(PLUGIN_VERSION !== null, "index.js declares PLUGIN_VERSION as a single-quoted literal");
  assert.equal(packageJson.version, PLUGIN_VERSION, 'package.json version and PLUGIN_VERSION must not drift');
  assert.ok(indexSource.includes('version: PLUGIN_VERSION,'), 'the ping answers PLUGIN_VERSION itself');
  // Criterion 2's "single source": the client may not carry the version as a JS
  // string literal, whatever that version currently is. Comments are free to
  // name other versions (they already do), so only quoted literals are refused.
  for (const quoted of [`'${packageJson.version}'`, `"${packageJson.version}"`]) {
    assert.equal(clientSource.includes(quoted), false, `client.js must not contain ${quoted}`);
  }
  // Revision 17 adds the same rule for the link: the URL comes from the ping, so
  // the client half may not name a repository host of its own.
  assert.equal(clientSource.includes('github.com'), false, 'client.js must not carry a repository URL');
  const page = makePage({ responses: defaultResponses({ [PATHS.ping]: pingResponse(null) }) });
  const tree = await page.flush();
  assert.equal(markerOf(tree, 'data-plugin-version'), PLUGIN_VERSION, 'the real chain: index.js → ping → page');
  assert.ok(hasText(tree, `v${PLUGIN_VERSION}`), 'and it is rendered with its v prefix');
});

test('client: a ping without a usable version is "unknown", and never a version', async () => {
  for (const [name, answer] of VERSIONLESS_PINGS) {
    const page = makePage({ responses: defaultResponses({ [PATHS.ping]: answer }) });
    const tree = await page.flush();
    assert.equal(markerOf(tree, 'data-plugin-version'), 'unknown', `${name}: the marker says unknown`);
    assert.ok(hasText(tree, page.zh.stPluginVersionUnknown), `${name}: the copy says so`);
    assert.equal(hasText(tree, `v${packageJson.version}`), false, `${name}: no version was fabricated`);
    // Whitespace is the case a `length > 0` check would have printed: the tag
    // must not show `v   ` (or `v` plus any other non-declaration) either.
    const raw = answer.payload && typeof answer.payload.version === 'string' ? answer.payload.version : '';
    if (raw.length > 0) {
      assert.equal(hasText(tree, `v${raw}`), false, `${name}: a blank value is not rendered as a version`);
    }
  }
  // A ping that never arrived is the same state —「未知」, not an error card.
  const failed = makePage({ responses: defaultResponses({ [PATHS.ping]: new Error('Failed to fetch') }) });
  const failedTree = await failed.flush();
  assert.equal(markerOf(failedTree, 'data-plugin-version'), 'unknown');
  assert.ok(hasText(failedTree, failed.zh.stPluginVersionUnknown));
  assert.equal(hasText(failedTree, `v${packageJson.version}`), false);
});

test('client: a whitespace-only version is "unknown", never a blank version', async () => {
  // `'   '` survives a `length > 0` check, which is exactly how it would reach
  // the screen as `v   `. Whitespace is not a declaration, so both halves of the
  // pipeline — the stored state and the render — must refuse it.
  for (const blank of ['   ', '\t', '\n', ' \t\n ']) {
    const page = makePage({ responses: defaultResponses({ [PATHS.ping]: pingResponse(null, blank) }) });
    const tree = await page.flush();
    assert.equal(markerOf(tree, 'data-plugin-version'), 'unknown', `${JSON.stringify(blank)}: the marker`);
    assert.ok(hasText(tree, page.zh.stPluginVersionUnknown), `${JSON.stringify(blank)}: the copy`);
    assert.equal(hasText(tree, `v${blank}`), false, `${JSON.stringify(blank)}: no blank version on screen`);
  }
});

// #endregion

test('client: a 4xx renders the mapped copy plus the raw code, never a blank', async () => {
  for (const [code, status] of [
    ['unexpected-order', 400],
    ['workspace-unresolved', 400],
    ['layer-not-writable', 409],
    ['text-too-large', 413],
    ['assemble-failed', 503],
  ]) {
    const page = makePage({
      responses: defaultResponses({
        [PATHS.snapshot]: { status, payload: { ok: false, code, message: `server says ${code}` } },
      }),
    });
    const tree = await page.flush();
    const banner = oneBy(tree, 'data-error-code', code);
    assert.equal(banner.props['data-error-status'], String(status));
    assert.ok(strings(tree).includes(page.zh[`error.${code}`]), `${code} renders its zh copy`);
    assert.ok(hasText(tree, `server says ${code}`), `${code} keeps the host message`);
    assert.equal(rendererOf(tree), 'fallback');
  }
});

test('client: an unreachable host renders the transport error instead of throwing', async () => {
  const page = makePage({
    responses: defaultResponses({
      [PATHS.snapshot]: new Error('Failed to fetch'),
      [PATHS.overrides]: new Error('Failed to fetch'),
    }),
  });
  const tree = await page.flush();
  assert.equal(markerOf(tree, 'data-render-state'), 'ok');
  assert.ok(hasText(tree, 'Failed to fetch'), 'transport error rendered');
  assert.ok(strings(tree).includes(page.zh.errNetwork), 'localized network copy rendered');
});

test('client: an empty assembly renders the empty state rather than crashing', async () => {
  const empty = snapshotFixture({ base: { sections: [] }, effective: { sections: [] }, rendered: '' });
  const page = makePage({
    responses: defaultResponses({
      [PATHS.snapshot]: { payload: empty },
      [PATHS.overrides]: { payload: overridesFixture({ merged: { overrides: [] } }) },
    }),
  });
  const tree = await openOverview(page);
  assert.equal(markerOf(tree, 'data-phase'), 'empty');
  assert.equal(oneBy(tree, 'data-empty', 'sections').props['data-empty'], 'sections');
  assert.equal(oneBy(tree, 'data-sections-total', '0').props['data-sections-total'], '0');
  assert.ok(strings(tree).includes(page.zh.emptyTitle));
  assert.ok(strings(tree).includes(page.zh.emptyBody));
});

// #endregion

// #region session selector (props `useSessions` root hook, with a degradation)

test('client: the session selector defaults to the current view session', async () => {
  const page = makeOpenPage({ useSessions: sessionsHook(SESSIONS_STATE), responses: defaultResponses() });
  const tree = await page.flush();
  assert.equal(markerOf(tree, 'data-session-mode'), 'sessions');
  // `retainedBy.mainView > 0` picks s2, exactly like the product's own selector.
  assert.equal(markerOf(tree, 'data-session'), 's2');
  assert.deepEqual(urlsFor(page, PATHS.snapshot), [`${PATHS.snapshot}?session=s2`]);
  assert.deepEqual(urlsFor(page, PATHS.overrides), [`${PATHS.overrides}?session=s2`]);
  // A searchable picker, not a spread-open native select.
  assert.equal(oneBy(tree, 'data-role', 'session-search').props.value, '');
  const options = sessionOptions(tree);
  assert.equal(options.length, 2, 'both sessions are rendered at this size');
  assert.ok(
    options.some((option) => option.props['data-session-id'] === 's1' && strings(option).some((text) => text.includes('First'))),
  );
  assert.ok(
    options.some((option) => option.props['data-session-id'] === 's2' && strings(option).some((text) => text.includes('Second'))),
    'the session row renders its title and path',
  );
  assert.ok(hasText(oneBy(tree, 'data-role', 'session-current'), 'Second'), 'the selection is named');
  assert.equal(oneBy(tree, 'data-pinned', 'global').props['data-pinned-active'], 'false');
  assert.equal(oneBy(tree, 'data-pinned', 'current').props['data-pinned-active'], 'true');
  const count = oneBy(tree, 'data-session-shown', '2');
  assert.equal(count.props['data-session-matched'], '2');
  assert.equal(count.props['data-session-total'], '2');
  assert.ok(hasText(count, fillText(page.zh.sessionMatches, { shown: 2, matched: 2, total: 2 })));
});

test('client: switching to the global option drops ?session= and re-reads the snapshot', async () => {
  const page = makeOpenPage({ useSessions: sessionsHook(SESSIONS_STATE), responses: defaultResponses() });
  let tree = await page.flush();
  clickButton(tree, { 'data-action': 'session-pinned', 'data-pinned': 'global' });
  tree = await page.flush();
  assert.equal(markerOf(tree, 'data-session'), 'global');
  assert.equal(oneBy(tree, 'data-pinned', 'global').props['data-pinned-active'], 'true');
  const snapshotCalls = urlsFor(page, PATHS.snapshot);
  assert.ok(snapshotCalls.includes(PATHS.snapshot), 'the global view sends no session');
  assert.ok(snapshotCalls.includes(`${PATHS.snapshot}?session=s2`), 'the session view was read first');
});

test('client: a missing useSessions degrades to a manual id and says so', async () => {
  const page = makeOpenPage({ responses: defaultResponses() });
  let tree = await page.flush();
  assert.equal(markerOf(tree, 'data-session-mode'), 'manual');
  assert.ok(oneBy(tree, 'data-warning', 'session-degraded'), 'the degradation is announced');
  assert.ok(strings(tree).includes(page.zh.sessionLimit), 'the limitation is stated in words');
  assert.ok(oneBy(tree, 'data-role', 'session-manual'));
  assert.ok(findOne(tree, (node) => node.type === 'button' && node.props['data-action'] === 'session-global'));

  // The manual path works: apply a pasted id and the next read carries it.
  typeInto(tree, 'session-manual', 'manual-7');
  tree = await page.flush();
  clickButton(tree, { 'data-action': 'session-apply' });
  tree = await page.flush();
  assert.equal(markerOf(tree, 'data-session'), 'manual-7');
  assert.ok(urlsFor(page, PATHS.snapshot).includes(`${PATHS.snapshot}?session=manual-7`), 'the manual id is used');
});

test('client: a useSessions hook that throws degrades instead of blanking the panel', async () => {
  const page = makeOpenPage({
    useSessions: () => {
      throw new Error('useSessions is not usable here');
    },
    responses: defaultResponses(),
  });
  const tree = await page.flush();
  assert.equal(markerOf(tree, 'data-render-state'), 'ok');
  assert.equal(markerOf(tree, 'data-session-mode'), 'manual');
  assert.ok(strings(tree).includes(page.zh.sessionLimit));
});

// #endregion

// #region the picker must not degrade as the session catalog grows

test('client: the session picker renders a bounded list at every catalog size', async () => {
  for (const [count, expectedShown] of [
    [0, 0],
    [1, 1],
    [200, 20],
  ]) {
    const state = count === 0 ? { ids: [], byId: {}, phase: 'ready' } : manySessions(count);
    const page = makeOpenPage({ useSessions: sessionsHook(state), responses: defaultResponses() });
    const tree = await page.flush();
    const options = sessionOptions(tree);
    assert.equal(options.length, expectedShown, `${count} sessions render ${expectedShown} rows`);
    if (count > 20) assert.notEqual(options.length, count, 'the whole catalog is never rendered');
    const countNode = oneBy(tree, 'data-session-shown', String(expectedShown));
    assert.equal(countNode.props['data-session-matched'], String(count));
    assert.equal(countNode.props['data-session-total'], String(count));
    assert.ok(
      hasText(countNode, fillText(page.zh.sessionMatches, { shown: expectedShown, matched: count, total: count })),
      `the count line is right for ${count}`,
    );
    if (count === 0) {
      assert.ok(hasText(tree, page.zh.sessionEmpty), 'the empty catalog is stated');
      assert.equal(oneBy(tree, 'data-pinned', 'current').props.disabled, true, 'nothing to jump to');
      assert.ok(oneBy(tree, 'data-pinned', 'global'), 'global stays reachable');
    }
  }
});

test('client: the session search matches title, path and id, case-insensitively', async () => {
  const page = makeOpenPage({ useSessions: sessionsHook(FILTER_SESSIONS), responses: defaultResponses() });
  let tree = await page.flush();
  assert.equal(sessionOptions(tree).length, 3);

  for (const [query, expectedId] of [
    ['ALPHA', 's1'],
    ['/work/beta', 's2'],
    ['S3', 's3'],
  ]) {
    typeInto(tree, 'session-search', query);
    tree = await page.flush();
    const options = sessionOptions(tree);
    assert.equal(options.length, 1, `${query} matches one session`);
    assert.equal(options[0].props['data-session-id'], expectedId);
    assert.equal(oneBy(tree, 'data-session-shown', '1').props['data-session-matched'], '1');
  }
});

test('client: a query that matches nothing becomes a manual session id', async () => {
  const page = makeOpenPage({ useSessions: sessionsHook(FILTER_SESSIONS), responses: defaultResponses() });
  let tree = await page.flush();
  typeInto(tree, 'session-search', 'pasted-id-42');
  tree = await page.flush();
  assert.equal(sessionOptions(tree).length, 0, 'nothing matches');
  const entry = oneBy(tree, 'data-action', 'session-use-input');
  assert.equal(entry.props['data-session-id'], 'pasted-id-42');
  assert.ok(hasText(tree, page.zh.sessionNoMatch), 'the fallback is explained');
  assert.ok(hasText(tree, fillText(page.zh.sessionUseInput, { id: 'pasted-id-42' })));

  clickButton(tree, { 'data-action': 'session-use-input' });
  tree = await page.flush();
  assert.equal(markerOf(tree, 'data-session'), 'pasted-id-42');
  assert.ok(urlsFor(page, PATHS.snapshot).includes(`${PATHS.snapshot}?session=pasted-id-42`));
});

test('client: the pinned entries are never filtered away', async () => {
  const page = makeOpenPage({ useSessions: sessionsHook(FILTER_SESSIONS), responses: defaultResponses() });
  let tree = await page.flush();
  typeInto(tree, 'session-search', 'zzz-nothing');
  tree = await page.flush();
  assert.equal(sessionOptions(tree).length, 0);
  assert.ok(oneBy(tree, 'data-pinned', 'global'), 'global is pinned through the search');
  assert.ok(oneBy(tree, 'data-pinned', 'current'), 'the current-view entry is pinned too');

  clickButton(tree, { 'data-action': 'session-pinned', 'data-pinned': 'global' });
  tree = await page.flush();
  assert.equal(markerOf(tree, 'data-session'), 'global');
  assert.equal(oneBy(tree, 'data-role', 'session-search').props.value, '', 'global clears the search');
  assert.equal(sessionOptions(tree).length, 3, 'and the list is browsable again');

  clickButton(tree, { 'data-action': 'session-pinned', 'data-pinned': 'current' });
  tree = await page.flush();
  assert.equal(markerOf(tree, 'data-session'), 's2', 'the current-view entry picks the retained session');
  assert.equal(
    oneBy(tree, 'data-role', 'session-search').props.value,
    '',
    'and the pinned entry leaves the search box as it found it',
  );
  assert.ok(
    hasText(oneBy(tree, 'data-role', 'session-current'), 'Beta Two'),
    'the current selection is named on its own line',
  );
  assert.equal(
    oneBy(tree, 'data-pinned', 'current').props['data-pinned-active'],
    'true',
    'and the pinned current-view entry is lit',
  );
});

test('client: picking a row keeps the query the user typed', async () => {
  const page = makeOpenPage({ useSessions: sessionsHook(FILTER_SESSIONS), responses: defaultResponses() });
  let tree = await page.flush();
  typeInto(tree, 'session-search', 'alpha');
  tree = await page.flush();
  const target = sessionOptions(tree).find((option) => option.props['data-session-id'] === 's1');
  assert.ok(target, 'alpha narrows the list to the Alpha row');
  target.props.onClick();
  tree = await page.flush();
  assert.equal(markerOf(tree, 'data-session'), 's1');
  const box = () => oneBy(tree, 'data-role', 'session-search');
  assert.equal(box().props.value, 'alpha', 'the pick does not rewrite what the user typed');
  assert.equal(box().props.placeholder, page.zh.sessionSearch, 'and the box keeps its own copy, not a status');
  assert.ok(hasText(oneBy(tree, 'data-role', 'session-current'), 'Alpha One'), 'the pick is named on its own line');
  assert.ok(oneBy(tree, 'data-pinned', 'current'), 'and the pinned entries are still rendered');
  assert.ok(
    hasText(scopeSummary(tree), fillText(page.zh.sessionCurrentLabel, { label: 'Alpha One' })),
    'and the summary names it too',
  );
});

test('client: Enter after a pick resolves the row, never reads a title as an id', async () => {
  const page = makeOpenPage({ useSessions: sessionsHook(FILTER_SESSIONS), responses: defaultResponses() });
  let tree = await page.flush();
  typeInto(tree, 'session-search', 'alpha');
  tree = await page.flush();
  const box = () => oneBy(tree, 'data-role', 'session-search');
  box().props.onKeyDown({ key: 'ArrowDown', preventDefault() {} });
  tree = await page.flush();
  box().props.onKeyDown({ key: 'Enter', preventDefault() {} });
  tree = await page.flush();
  assert.equal(markerOf(tree, 'data-session'), 's1', 'Enter picks the highlighted row');
  assert.equal(box().props.value, 'alpha', 'and keeps the query that narrowed the list');
  // The old code wrote the readable title into the box here, so the *next*
  // Enter had a title sitting where a query belongs. The query must survive.
  box().props.onKeyDown({ key: 'Enter', preventDefault() {} });
  tree = await page.flush();
  assert.equal(markerOf(tree, 'data-session'), 's1', 'the second Enter stays on the row');
  const snapshotUrls = urlsFor(page, PATHS.snapshot);
  assert.equal(
    snapshotUrls.some((url) => /Alpha(%20|\+| )One/.test(url)),
    false,
    'no readable title was ever sent as a session id',
  );
});

test('client: the session list is keyboard reachable', async () => {
  const page = makeOpenPage({ useSessions: sessionsHook(FILTER_SESSIONS), responses: defaultResponses() });
  let tree = await page.flush();
  const input = () => oneBy(tree, 'data-role', 'session-search');
  input().props.onKeyDown({ key: 'ArrowDown', preventDefault() {} });
  tree = await page.flush();
  const active = collect(tree, (node) => node.props && node.props['data-session-active'] === 'true');
  assert.equal(active.length, 1, 'exactly one row is highlighted');
  assert.equal(active[0].props['data-session-id'], 's1', 'the first row is highlighted');
  input().props.onKeyDown({ key: 'ArrowDown', preventDefault() {} });
  tree = await page.flush();
  const second = collect(tree, (node) => node.props && node.props['data-session-active'] === 'true');
  assert.equal(second.length, 1);
  assert.equal(second[0].props['data-session-id'], 's2', 'ArrowDown moves the highlight');
  input().props.onKeyDown({ key: 'Enter', preventDefault() {} });
  tree = await page.flush();
  assert.equal(markerOf(tree, 'data-session'), 's2', 'Enter selects the highlighted row');
  input().props.onKeyDown({ key: 'Escape', preventDefault() {} });
  tree = await page.flush();
  assert.equal(oneBy(tree, 'data-role', 'session-search').props.value, '', 'Esc clears the search');
  assert.equal(sessionOptions(tree).length, 3, 'and the list is back');
});

// #endregion

// #region g-016 · the「查看范围」picker ships collapsed (one summary +「更改」)

/** The「更改」switch: one button, whose `aria-expanded` reports the picker. */
function scopeToggle(tree) {
  return oneBy(tree, 'data-action', 'scope-toggle');
}

/** The always-visible summary row of the「查看范围」card. */
function scopeSummary(tree) {
  return oneBy(tree, 'data-region', 'scope-summary');
}

/** Every host node in a rendered tree: a cheap "how much is on screen" count. */
function renderedNodeCount(tree) {
  return collect(tree, (node) => node.type !== undefined).length;
}

/**
 * One text line of slack in the collapsed summary row, in px: the row's own
 * font is 13–15px, so a 22px line covers the tallest atom it can hold without
 * wrapping.
 */
const SCOPE_SUMMARY_LINE_PX = 22;

/**
 * The offline height budget of the collapsed「查看范围」card, in px: the card's
 * own vertical padding, the summary row's declared minimum height, and one line
 * of slack. The real geometry is measured in the settings shell by the
 * supervisor after this is merged (NOTES §94) — this budget is what keeps
 * criterion 4 assertable offline, and it can only stay green while the
 * collapsed tree really is one row, because the structural half of the same
 * test fails the moment a body node is rendered beside the summary.
 * @param tree - a rendered page tree.
 * @returns the budgeted height in px.
 */
function collapsedScopeHeight(tree) {
  const section = oneBy(tree, 'data-region', 'session');
  const row = scopeSummary(tree);
  const parts = String(section.props.style.padding)
    .split(' ')
    .map((part) => Number.parseFloat(part));
  const vertical = parts.length > 1 ? parts[0] * 2 : parts[0];
  const minHeight = Number.parseFloat(String(row.props.style.minHeight));
  return vertical + minHeight + SCOPE_SUMMARY_LINE_PX;
}

/**
 * One declared line of text, in px, for a node that states a `fontSize` but no
 * `lineHeight`: the same "one line of slack" convention
 * {@link SCOPE_SUMMARY_LINE_PX} uses, never below the font size itself.
 */
const CHROME_TEXT_LINE_PX = 22;

/**
 * How much rounder than the measured spend the tight budget is allowed to be
 * (g-055 review round 3). It is a named constant on purpose: raising it is the
 * only way to make room for a structurally taller chrome, so it has to be an
 * explicit, reviewable edit to this number — never a side effect of some other
 * change.
 */
const CHROME_SLACK_PX = 4;

/**
 * The **tight** first-screen budget (g-055; tightened in review round 2, and
 * re-derived by g-071) for everything above the tab bar, in px, measured by
 * {@link chromeAboveTabsPx}.
 *
 * g-055's number was the spend **including** the「查看范围」block (220px + slack).
 * g-071 moved that block into the mine panel, so the chrome is now the title, the
 * version, the subtitle and the status line — 128px, measured by the same helper
 * on the same tree. Leaving the old ceiling in place would have been the exact
 * failure g-055 review round 1 diagnosed: a budget so loose that a whole extra
 * title line (26px) still fits under it, which proves nothing. A structural growth
 * above the tabs therefore has to be paid for by editing this number on purpose.
 *
 * The first-screen argument behind the hard limit is unchanged (CONTRACT §13.7):
 * 900px of screen, minus the tab bar's own row (~30px), minus the 560px of tab
 * panel that must stay visible below it ⇒ 310px; 128px is what this revision
 * actually spends of it. The real geometry is still measured in the settings
 * shell by the supervisor (NOTES §94).
 */
const CHROME_BUDGET_PX = 128 + CHROME_SLACK_PX;

/** The hard first-screen ceiling the tight budget above must also respect (CONTRACT §13.7). */
const CHROME_FIRST_SCREEN_CEILING_PX = 900 - 30 - 560;

/** One px value out of a declared style value. */
function declaredPx(value) {
  const n = Number.parseFloat(String(value === undefined ? '' : value));
  return Number.isFinite(n) ? n : 0;
}

/**
 * The line box one declared style asks for, in px.
 *
 * A **unitless** `lineHeight` is a multiple of the font size — this project's
 * own dialog styles state `1.4` / `1.5` / `1.6` — so it is multiplied. Reading
 * it as a bare px number would under-bill a line by ~16px (review round 2), and
 * an under-billing budget is worse than a generous one: it would let real growth
 * through. Values below 4 are read as multiples, everything else as px.
 * @param style - a declared style object.
 * @returns the line height in px.
 */
function declaredLinePx(style) {
  const fontPx = declaredPx(style.fontSize);
  const raw = style.lineHeight;
  const numeric =
    typeof raw === 'number'
      ? raw
      : /^[0-9]*\.?[0-9]+$/.test(String(raw === undefined ? '' : raw).trim())
        ? Number(raw)
        : null;
  if (numeric !== null && numeric > 0) {
    if (numeric >= 4) return numeric;
    return (fontPx > 0 ? fontPx : CHROME_TEXT_LINE_PX) * numeric;
  }
  return declaredPx(raw) || Math.max(fontPx, CHROME_TEXT_LINE_PX);
}

/** One declared length in px, or `null` when it is absent or not a length. */
function declaredLengthPx(value) {
  if (value === undefined || value === null) return null;
  const text = String(value).trim();
  if (text === '') return null;
  const n = Number.parseFloat(text);
  return Number.isFinite(n) ? n : null;
}

/**
 * The vertical padding + margin one declared style states, in px.
 *
 * Both the `padding` / `margin` shorthands **and** the `paddingTop` /
 * `paddingBottom` / `marginTop` / `marginBottom` longhands are read, a longhand
 * overriding its side of the shorthand exactly as CSS does (g-055 review round
 * 3). Reading only the shorthands left the one real hole in the budget: a
 * `paddingTop: 6` would have added 6px to the chrome while the assertion stayed
 * green. Values that are absent or not lengths leave the shorthand's value in
 * place, so a non-length longhand can never silently zero a side out.
 * @param style - a declared style object.
 * @returns the vertical box in px.
 */
function declaredVerticalBox(style) {
  const sides = (shorthand) => {
    const parts = String(shorthand === undefined ? '' : shorthand)
      .trim()
      .split(/\s+/)
      .filter((part) => part.length > 0)
      .map(declaredPx);
    if (parts.length === 0) return { top: 0, bottom: 0 };
    if (parts.length <= 2) return { top: parts[0], bottom: parts[0] };
    return { top: parts[0], bottom: parts[2] };
  };
  const padding = sides(style.padding);
  const margin = sides(style.margin);
  const top = (declaredLengthPx(style.paddingTop) ?? padding.top) + (declaredLengthPx(style.marginTop) ?? margin.top);
  const bottom =
    (declaredLengthPx(style.paddingBottom) ?? padding.bottom) + (declaredLengthPx(style.marginBottom) ?? margin.bottom);
  return top + bottom;
}

/**
 * The height one subtree must budget for, in px, from **declared styles only** —
 * the same offline convention as {@link collapsedScopeHeight} (no layout engine,
 * no fonts): vertical padding and margin, a line box ({@link declaredLinePx}),
 * `minHeight`, a flex row's tallest child, and a column's stacked children plus
 * its gaps.
 *
 * Wrapping rows may really be shorter than this: the budget is allowed to be too
 * generous, never too optimistic.
 * @param node - one rendered element.
 * @returns the budgeted height in px.
 */
function declaredHeight(node) {
  if (node === null || node === undefined || typeof node !== 'object' || node.type === undefined) return 0;
  const style = node.props.style || {};
  const box = declaredVerticalBox(style);
  const minHeight = declaredPx(style.minHeight);
  const content = Math.max(minHeight, declaredLinePx(style));
  const kids = elementChildren(node);
  if (kids.length === 0) return box + content;
  const row = style.display === 'flex' && style.flexDirection !== 'column';
  const gap = declaredPx(style.gap);
  const stacked = kids.reduce((sum, kid, index) => sum + declaredHeight(kid) + (index > 0 ? gap : 0), 0);
  return box + (row ? Math.max(content, ...kids.map(declaredHeight)) : Math.max(content, stacked));
}

/**
 * Everything above `data-region="tabs"`, budgeted in px from declared styles:
 * the page chrome the first screen must fit before any tab content can show
 * (g-055, review round 1).
 * @param tree - a rendered page tree.
 * @returns the budgeted height in px.
 */
function chromeAboveTabsPx(tree) {
  const root = oneBy(tree, 'data-plugin', 'dsh-prompt-setting');
  const kids = elementChildren(root);
  const tabBar = kids.findIndex((node) => node.props['data-region'] === 'tabs');
  assert.ok(tabBar > 0, 'the tab bar is rendered below the chrome');
  const style = root.props.style || {};
  const gap = declaredPx(style.gap);
  let total = declaredVerticalBox(style);
  for (let index = 0; index < tabBar; index += 1) {
    total += declaredHeight(kids[index]) + (index > 0 ? gap : 0);
  }
  return total;
}

/**
 * The same page with the block's note line removed (g-055 review round 2).
 *
 * The counterfactual exists because a claim like "the block budget covers the
 * note" is vacuous when both sides come from {@link declaredHeight}: the note has
 * to be priced by **difference** against the untouched tree, so that a helper
 * that under-bills the line cannot pass. Only the note is dropped; everything
 * else is the rendered node graph.
 *
 * g-071: the block now lives inside the mine panel instead of among the page's
 * own children, so the replacement is a whole-tree walk rather than a map over
 * `root.children` — otherwise the helper would return the tree unchanged and the
 * difference would be 0 for the wrong reason (the block not being found at all).
 * The walk reaches exactly what `collect` reaches (anything carrying
 * `props.children`, with or without a `type`), so "the helper found the block"
 * and "the assertion looked at the same nodes" cannot drift apart.
 * @param tree - a rendered page tree.
 * @returns a copy of the tree with the note node dropped from the block.
 */
function withoutPromptBlockNote(tree) {
  const block = oneBy(tree, 'data-region', 'prompt-block');
  const stripped = {
    ...block,
    props: {
      ...block.props,
      children: elementChildren(block).filter((node) => node.props && node.props['data-role'] !== 'prompt-block-note'),
    },
  };
  const walk = (node) => {
    if (node === block) return stripped;
    if (Array.isArray(node)) return node.map(walk);
    if (node === null || typeof node !== 'object') return node;
    // The same reach as `collect` (the traversal the assertion reads the tree
    // with): anything carrying `props.children` is walked, whether or not it
    // declares a `type`. An early return on `type === undefined` would let a
    // wrapper without one hide the block from this helper — the replacement would
    // miss, and the "the chrome does not move" difference below would be 0 for
    // the wrong reason.
    if (node.props === undefined || node.props.children === undefined) return node;
    return { ...node, props: { ...node.props, children: walk(node.props.children) } };
  };
  return walk(tree);
}

test('client: the「查看范围」picker ships collapsed, with no body on screen', async () => {
  const page = makePage({
    useSessions: sessionsHook(WORKSPACE_SESSIONS),
    useWorkspaces: workspacesHook(workspacesFixture()),
    responses: defaultResponses(),
  });
  const tree = await page.flush();

  assert.equal(markerOf(tree, 'data-scope-open'), 'false', 'the default state is shut');
  const summary = scopeSummary(tree);
  assert.ok(hasText(summary, page.zh.sessionHeading), 'the block is still labelled');
  assert.ok(
    hasText(summary, fillText(page.zh.sessionCurrentLabel, { label: 'Alpha three' })),
    'and it names the scope the snapshot is taken in',
  );
  assert.ok(hasText(scopeToggle(tree), page.zh.scopeEdit), 'with one「更改」switch');
  assert.equal(scopeToggle(tree).props['aria-expanded'], false);

  // Every node of the picker body is *absent*, not merely hidden.
  for (const [attribute, value] of [
    ['data-region', 'session-tree'],
    ['data-region', 'session-list'],
    ['data-region', 'session-pinned'],
    ['data-role', 'session-search'],
    ['data-role', 'scope-search-hint'],
    ['data-role', 'session-current'],
    ['data-role', 'group-toggle'],
  ]) {
    assert.equal(
      collect(tree, (node) => node.props && node.props[attribute] === value).length,
      0,
      `${attribute}=${value} must not be rendered while collapsed`,
    );
  }
  assert.equal(
    collect(tree, (node) => node.props && node.props['data-action'] === 'scope-more').length,
    0,
    'no「显示更多」outside the body',
  );
  // The four help lines the shell user had to scroll past are gone as copy too.
  for (const key of ['scopeSearchHint', 'sessionKeyboardHint', 'sessionSelectedNote', 'sessionGlobalNote']) {
    assert.ok(!hasText(tree, page.zh[key]), `${key} is not on screen while collapsed`);
  }

  // The degraded seat collapses the same way, and the summary carries the
  // *reason* instead of the long limitation paragraph.
  const manual = makePage({ responses: defaultResponses() });
  const manualTree = await manual.flush();
  assert.equal(markerOf(manualTree, 'data-scope-open'), 'false');
  assert.equal(oneBy(manualTree, 'data-role', 'scope-summary-hint').props.children, manual.zh.scopeSummaryManual);
  assert.ok(!hasText(manualTree, manual.zh.sessionLimit), 'the paragraph lives inside the picker');
  assert.ok(
    hasText(scopeSummary(manualTree), manual.zh.sessionGlobal),
    'the degraded seat still names the scope it is reading (global, with no session service)',
  );

  // The flat (no useWorkspaces) seat says which degradation it is, in a word.
  const flat = makePage({ useSessions: sessionsHook(SESSIONS_STATE), responses: defaultResponses() });
  const flatTree = await flat.flush();
  assert.equal(oneBy(flatTree, 'data-role', 'scope-summary-hint').props.children, flat.zh.scopeSummaryFlat);
});

test('client: 「更改」 is one switch that reports aria-expanded and brings the picker back', async () => {
  const page = makePage({
    useSessions: sessionsHook(WORKSPACE_SESSIONS),
    useWorkspaces: workspacesHook(workspacesFixture()),
    responses: defaultResponses(),
  });
  let tree = await page.flush();

  scopeToggle(tree).props.onClick();
  tree = await page.flush();
  assert.equal(markerOf(tree, 'data-scope-open'), 'true');
  assert.equal(scopeToggle(tree).props['aria-expanded'], true);
  assert.equal(scopeToggle(tree).props['data-expanded'], 'true', 'the attribute and the ARIA state agree');
  assert.ok(hasText(scopeToggle(tree), page.zh.scopeCollapse), 'the same button now says how to shut it');
  assert.ok(oneBy(tree, 'data-region', 'session-tree'), 'the existing tree is what comes back');
  assert.ok(oneBy(tree, 'data-role', 'session-search'));
  assert.ok(oneBy(tree, 'data-region', 'session-pinned'));
  assert.ok(collect(tree, (node) => node.props && node.props['data-role'] === 'group-toggle').length > 0);
  assert.ok(hasText(tree, page.zh.scopeSearchHint));

  // The same button shuts it: one control, two states.
  scopeToggle(tree).props.onClick();
  tree = await page.flush();
  assert.equal(markerOf(tree, 'data-scope-open'), 'false');
  assert.equal(scopeToggle(tree).props['aria-expanded'], false);
  assert.ok(hasText(scopeToggle(tree), page.zh.scopeEdit));
  assert.equal(collect(tree, (node) => node.props && node.props['data-region'] === 'session-tree').length, 0);
});

test('client: the summary names the scope, and the range decides the label', async () => {
  const page = makePage({ useSessions: sessionsHook(SESSIONS_STATE), responses: defaultResponses() });
  let tree = await page.flush();

  // The current view session, in the readable-title form the page uses.
  assert.equal(markerOf(tree, 'data-scope-open'), 'false');
  assert.ok(hasText(scopeSummary(tree), fillText(page.zh.sessionCurrentLabel, { label: 'Second' })));
  assert.equal(oneBy(tree, 'data-role', 'scope-summary-hint').props.children, page.zh.scopeSummaryFlat);

  // 「全局」 names itself rather than naming a session.
  scopeToggle(tree).props.onClick();
  tree = await page.flush();
  clickButton(tree, { 'data-action': 'session-pinned', 'data-pinned': 'global' });
  tree = await page.flush();
  const summary = scopeSummary(tree);
  assert.ok(hasText(summary, page.zh.sessionGlobal), 'the global scope is named as such');
  assert.ok(
    !hasText(summary, fillText(page.zh.sessionCurrentLabel, { label: 'Second' })),
    'the previous scope is no longer claimed',
  );
  assert.equal(markerOf(tree, 'data-session'), 'global');
});

test('client: choosing a scope shuts the picker, and the summary follows it', async () => {
  const page = makePage({
    useSessions: sessionsHook(WORKSPACE_SESSIONS),
    useWorkspaces: workspacesHook(workspacesFixture()),
    responses: defaultResponses(),
  });
  let tree = await page.flush();
  assert.equal(markerOf(tree, 'data-scope-open'), 'false');

  // A row click: the picker closes itself, no second click anywhere.
  scopeToggle(tree).props.onClick();
  tree = await page.flush();
  assert.equal(markerOf(tree, 'data-scope-open'), 'true');
  sessionOptions(tree).find((row) => row.props['data-session-id'] === 'a1').props.onClick();
  tree = await page.flush();
  assert.equal(markerOf(tree, 'data-scope-open'), 'false', 'one click on a row also closes the picker');
  assert.equal(markerOf(tree, 'data-session'), 'a1');
  assert.ok(hasText(scopeSummary(tree), fillText(page.zh.sessionCurrentLabel, { label: 'Alpha one' })));
  assert.equal(collect(tree, (node) => node.props && node.props['data-region'] === 'session-tree').length, 0);

  // The pinned「全局」entry does the same.
  scopeToggle(tree).props.onClick();
  tree = await page.flush();
  clickButton(tree, { 'data-action': 'session-pinned', 'data-pinned': 'global' });
  tree = await page.flush();
  assert.equal(markerOf(tree, 'data-scope-open'), 'false');
  assert.ok(hasText(scopeSummary(tree), page.zh.sessionGlobal));

  // The keyboard path: Enter on the highlighted row selects *and* closes.
  scopeToggle(tree).props.onClick();
  tree = await page.flush();
  oneBy(tree, 'data-role', 'session-search').props.onKeyDown({ key: 'ArrowDown', preventDefault() {} });
  tree = await page.flush();
  oneBy(tree, 'data-role', 'session-search').props.onKeyDown({ key: 'Enter', preventDefault() {} });
  tree = await page.flush();
  assert.equal(markerOf(tree, 'data-scope-open'), 'false', 'Enter selects and closes');
  assert.equal(markerOf(tree, 'data-session'), 'a2');
  assert.ok(hasText(scopeSummary(tree), fillText(page.zh.sessionCurrentLabel, { label: 'Alpha two' })));

  // Typing an id that matches nothing is a scope choice too.
  scopeToggle(tree).props.onClick();
  tree = await page.flush();
  typeInto(tree, 'session-search', 'pasted-id-42');
  tree = await page.flush();
  assert.equal(markerOf(tree, 'data-scope-open'), 'true', 'typing does not close the picker by itself');
  clickButton(tree, { 'data-action': 'session-use-input' });
  tree = await page.flush();
  assert.equal(markerOf(tree, 'data-scope-open'), 'false');
  assert.equal(markerOf(tree, 'data-session'), 'pasted-id-42');
  assert.ok(hasText(scopeSummary(tree), fillText(page.zh.sessionCurrentLabel, { label: 'pasted-id-42' })));
});

test('client: the collapsed「查看范围」block is one row inside an 80px budget', async () => {
  const page = makePage({
    useSessions: sessionsHook(WORKSPACE_SESSIONS),
    useWorkspaces: workspacesHook(workspacesFixture()),
    responses: defaultResponses(),
  });
  let tree = await page.flush();

  const section = oneBy(tree, 'data-region', 'session');
  const rows = elementChildren(section);
  assert.equal(rows.length, 1, 'collapsed: exactly one row, nothing rendered beside it');
  assert.equal(rows[0].props['data-region'], 'scope-summary', 'and that row is the summary');
  const row = scopeSummary(tree);
  const atoms = elementChildren(row);
  assert.ok(atoms.length <= 4, `heading + label + at most one hint + one switch (got ${atoms.length})`);
  assert.equal(atoms.filter((node) => node.type === 'button').length, 1, 'exactly one control in the row');
  assert.equal(collect(row, (node) => node.type === 'p').length, 0, 'no paragraph can add a second line');

  const collapsedNodes = renderedNodeCount(tree);
  // g-058: the「node ratio grows when the picker opens」assertion below counts the
  // **scope region** rather than the whole page. The whole-page count moves for
  // reasons that have nothing to do with this block (the「我的 Prompt」panel grew
  // a mode control), and a ratio that depends on every other tab's node count is
  // not a statement about the picker.
  const collapsedSessionNodes = renderedNodeCount(section);
  const budget = collapsedScopeHeight(tree);
  scopeToggle(tree).props.onClick();
  tree = await page.flush();
  const expandedNodes = renderedNodeCount(tree);
  assert.ok(elementChildren(oneBy(tree, 'data-region', 'session')).length > 1, 'expanded, the body is a sibling');
  assert.ok(oneBy(tree, 'data-region', 'session-tree'), 'and the tree is the bulk of it');
  // The measurement is part of the evidence, not decoration (NOTES §94).
  console.log(
    `    scope geometry: collapsed「查看范围」= ${budget}px budget (80px), ${collapsedNodes} nodes; expanded = ${expandedNodes} nodes`,
  );
  assert.ok(budget <= 80, `the collapsed block budgets ${budget}px, over the 80px ceiling`);
  const expandedSessionNodes = renderedNodeCount(oneBy(tree, 'data-region', 'session'));
  assert.ok(
    expandedSessionNodes > collapsedSessionNodes * 2,
    `opening the picker adds the body back (${expandedSessionNodes} vs ${collapsedSessionNodes})`,
  );
});

test('client (g-055/g-071): 「查看范围」renders inside「我的 Prompt」, and the panel names its write target', async () => {
  const page = makePage({
    useSessions: sessionsHook(WORKSPACE_SESSIONS),
    useWorkspaces: workspacesHook(workspacesFixture()),
    responses: defaultResponses(),
  });
  let tree = await page.flush();

  // One grouping container, and the frozen scope card lives *inside* it: the
  // card is this block's header, not a page-level card of its own.
  const block = oneBy(tree, 'data-region', 'prompt-block');
  assert.equal(
    collect(block, (node) => node.props && node.props['data-region'] === 'session').length,
    1,
    'the scope card is rendered inside the block',
  );
  // g-071: the block is no longer chrome above the tab bar. It is rendered by
  // 「我的 Prompt」itself — the one surface it writes — and the tabs that only
  // read the scope state it read-only instead (asserted on its own below).
  const minePanel = oneBy(tree, 'data-region', 'mine');
  assert.equal(
    oneBy(minePanel, 'data-region', 'prompt-block'),
    block,
    'the block is rendered inside the mine panel',
  );
  const root = oneBy(tree, 'data-plugin', 'dsh-prompt-setting');
  const chromeNodes = elementChildren(root);
  const tabBarIndex = chromeNodes.findIndex((node) => node.props['data-region'] === 'tabs');
  assert.ok(tabBarIndex > 0, 'the tab bar is rendered below the chrome');
  assert.equal(
    chromeNodes.slice(0, tabBarIndex).some((node) => node.props && node.props['data-region'] === 'prompt-block'),
    false,
    'the「查看范围」block is not above the tab bar any more',
  );

  // Every frozen marker is still unique across the whole tree (CONTRACT
  // §13.0/§13.7): the wrapper adds structure, it moves nothing.
  for (const [attribute, value] of [
    ['data-region', 'session'],
    ['data-region', 'scope-summary'],
    ['data-role', 'scope-summary-label'],
    ['data-action', 'scope-toggle'],
  ]) {
    assert.equal(
      collect(tree, (node) => node.props && node.props[attribute] === value).length,
      1,
      `${attribute}=${value} stays exactly once`,
    );
  }
  // The degradation hint is "at most one" by design, not "exactly one".
  assert.ok(
    collect(tree, (node) => node.props && node.props['data-role'] === 'scope-summary-hint').length <= 1,
    'at most one degradation hint',
  );

  // Review round 1: the block must NOT repeat the panel's title. A second
  // same-level「我的 Prompt」two lines above the panel's own title weakened the
  // "one block" reading and listed the same heading twice for a screen reader.
  const mineHeadings = collect(
    tree,
    (node) => node.type === 'h3' && node.props.children === page.zh.mineHeading,
  );
  assert.equal(mineHeadings.length, 1, 'exactly one「我的 Prompt」heading on the page');
  assert.equal(
    elementChildren(oneBy(tree, 'data-region', 'mine'))[0],
    mineHeadings[0],
    'and that heading is the mine panel’s own title, not a block header',
  );
  const note = oneBy(tree, 'data-role', 'prompt-block-note');
  assert.ok(hasText(note, page.zh.promptBlockNote), 'the block says what the scope decides');

  // Review rounds 1–2: the block's content sits inside a **tight** budget. The
  // block may hold exactly two things — the sentence and the card — and the chrome
  // above the tab bar stays inside the budget g-055 derived from what it spends.
  // Since g-071 the block is not part of that chrome at all, so the two claims are
  // asserted separately: the block's own geometry, and the chrome's independence
  // from it (with a real counterfactual, below).
  const blockHeight = declaredHeight(block);
  const card = oneBy(tree, 'data-region', 'session');
  const blockGap = declaredPx((block.props.style || {}).gap);
  const chrome = chromeAboveTabsPx(tree);
  // The tight budget comes first on purpose: adding anything structural above the
  // tabs (a title line is 26px) must fail *this* assertion, not merely some
  // downstream uniqueness check.
  assert.ok(
    chrome <= CHROME_BUDGET_PX,
    `the chrome above the tab bar budgets ${chrome}px, over the tight ${CHROME_BUDGET_PX}px budget`,
  );
  assert.ok(chrome < CHROME_FIRST_SCREEN_CEILING_PX, 'and it stays under the hard first-screen ceiling');
  assert.deepEqual(
    elementChildren(block).map((node) => node.props['data-role'] || node.props['data-region']),
    ['prompt-block-note', 'session'],
    'the block holds the sentence and the card, and nothing else',
  );
  assert.ok(
    blockHeight <= declaredHeight(note) + declaredHeight(card) + blockGap + 2,
    `the block spends ${blockHeight}px: the note line, the card and the gap, nothing more`,
  );
  // g-071: the note counterfactual is now the **negative** half of the position
  // claim. Dropping the note line cannot move the chrome above the tab bar by even
  // one pixel, because the block is not in there — and the block's identity is
  // pinned inside the mine panel above, so this cannot pass by the helper failing
  // to find it (a walk that replaced nothing would report the same 0).
  assert.equal(
    chrome - chromeAboveTabsPx(withoutPromptBlockNote(tree)),
    0,
    'the「我的 Prompt」block is not part of the chrome above the tab bar',
  );
  console.log(
    `    g-071 geometry: above the tab bar = ${chrome}px (tight ${CHROME_BUDGET_PX}px, hard ceiling ${CHROME_FIRST_SCREEN_CEILING_PX}px), 「我的 Prompt」block = ${blockHeight}px (not in the chrome)`,
  );

  // The panel states its own write target, read-only: no second way to change
  // the scope exists anywhere in the page.
  let target = oneBy(tree, 'data-region', 'mine-target');
  assert.equal(target.props['data-mine-target-layer'], 'user', 'the selected layer');
  assert.equal(target.props['data-mine-target-scope'], markerOf(tree, 'data-session'), 'the page scope, verbatim');
  assert.ok(
    hasText(target, fillText(page.zh.mineTargetNote, { layer: page.zh.ovUser, scope: 'Alpha three' })),
    'and it names both, in the panel',
  );
  assert.equal(collect(target, (node) => node.type === 'button').length, 0, 'read-only: no scope switch inside the panel');
  assert.equal(collect(tree, (node) => node.props && node.props['data-action'] === 'scope-toggle').length, 1, 'still one entrance');

  // Moving the scope above the tabs moves the line inside the panel with it.
  scopeToggle(tree).props.onClick();
  tree = await page.flush();
  sessionOptions(tree).find((row) => row.props['data-session-id'] === 'a1').props.onClick();
  tree = await page.flush();
  target = oneBy(tree, 'data-region', 'mine-target');
  assert.equal(target.props['data-mine-target-scope'], 'a1');
  assert.ok(hasText(target, fillText(page.zh.mineTargetNote, { layer: page.zh.ovUser, scope: 'Alpha one' })));

  // And so does the layer the save would land in.
  clickTab(tree, 'mine-layer', 'workspace');
  tree = await page.flush();
  target = oneBy(tree, 'data-region', 'mine-target');
  assert.equal(target.props['data-mine-target-layer'], 'workspace');
  assert.ok(hasText(target, fillText(page.zh.mineTargetNote, { layer: page.zh.ovWorkspace, scope: 'Alpha one' })));
});

test('client (g-071): the picker lives in「我的 Prompt」, and no「查看范围」block sits above the tab bar', async () => {
  const page = makePage({
    useSessions: sessionsHook(WORKSPACE_SESSIONS),
    useWorkspaces: workspacesHook(workspacesFixture()),
    responses: defaultResponses(),
  });

  for (const tab of ['mine', 'presets', 'overview', 'history', 'backup', 'advanced']) {
    const tree = tab === 'mine' ? await page.flush() : await openTab(page, tab);

    // (1) No「查看范围」block above the tab bar — on any tab, in any state.
    const root = oneBy(tree, 'data-plugin', 'dsh-prompt-setting');
    const chrome = elementChildren(root);
    const tabBar = chrome.findIndex((node) => node.props['data-region'] === 'tabs');
    assert.ok(tabBar > 0, `${tab}: the tab bar sits below the chrome`);
    assert.equal(
      chrome.slice(0, tabBar).some((node) => node.props && node.props['data-region'] === 'prompt-block'),
      false,
      `${tab}: no prompt-block above the tab bar`,
    );

    // (2) The block is rendered by「我的 Prompt」, and by nothing else.
    const blocks = collect(tree, (node) => node.props && node.props['data-region'] === 'prompt-block');
    assert.equal(blocks.length, tab === 'mine' ? 1 : 0, `${tab}: the picker block lives in「我的 Prompt」alone`);
    if (tab === 'mine') {
      const mine = oneBy(tree, 'data-region', 'mine');
      assert.equal(oneBy(mine, 'data-region', 'prompt-block'), blocks[0], 'the block is inside the mine panel');
      assert.equal(
        oneBy(mine, 'data-action', 'scope-toggle'),
        scopeToggle(tree),
        'and its「更改」switch is inside the block, in the panel',
      );
    }

    // (3) The panel holds that tab's own surface and nothing else. R4 (the
    // owner's real-machine review) withdrew the read-only page-scope line g-071
    // first rendered here: each tab has its own scope semantics, and decoupling
    // them from this page-level value is g-073 rather than a line this page may
    // claim. A node injected into this container — a scope line or anything else —
    // makes it two, which is what this asserts.
    assert.equal(
      elementChildren(oneBy(tree, 'data-region', 'tab-panel')).length,
      1,
      `${tab}: the panel holds this tab's own surface, and nothing else`,
    );
  }

  // (4) The picker in「我的 Prompt」is still the only place the page-level value
  // changes, and the change still reaches the rest of the page — the four tabs
  // keep taking their numbers in the page scope (their own scopes are g-073).
  let tree = await openTab(page, 'mine');
  scopeToggle(tree).props.onClick();
  tree = await page.flush();
  clickButton(tree, { 'data-action': 'session-pinned', 'data-pinned': 'global' });
  tree = await page.flush();
  assert.equal(markerOf(tree, 'data-session'), 'global', 'the page scope moved, from the picker in the panel');
  tree = await openTab(page, 'advanced');
  assert.equal(markerOf(tree, 'data-session'), 'global', 'and every tab carries the same page-level value');
});

test('client (g-055/g-071): the note counterfactual reaches a block under an untyped wrapper', () => {
  const note = { type: 'p', props: { 'data-role': 'prompt-block-note', children: 'sentence' } };
  const card = { type: 'section', props: { 'data-region': 'session', children: [] } };
  const block = { type: 'section', props: { 'data-region': 'prompt-block', children: [note, card] } };
  // A node that declares no `type` but still carries children: `collect` — the
  // traversal every assertion reads the tree with — walks straight through it, so
  // the counterfactual helper must reach the block the same way (g-071 review
  // R1-2). With the old `type === undefined ⇒ return` early exit this helper
  // would miss the block, replace nothing, and still report the expected 0.
  const wrapper = { props: { children: [block] } };
  const tree = { type: 'div', props: { 'data-plugin': 'dsh-prompt-setting', children: [wrapper] } };

  const stripped = withoutPromptBlockNote(tree);
  const blocks = collect(stripped, (node) => node.props && node.props['data-region'] === 'prompt-block');
  assert.equal(blocks.length, 1, 'the block survives the walk');
  assert.deepEqual(
    elementChildren(blocks[0]).map((node) => node.props['data-role'] || node.props['data-region']),
    ['session'],
    'and comes back with the note dropped: sentence gone, card kept',
  );
  assert.equal(
    collect(stripped, (node) => node.props && node.props['data-role'] === 'prompt-block-note').length,
    0,
    'no note node anywhere in the copy',
  );
});

test('client (g-055): the declared-height helper reads px, multiples and defaults alike', () => {
  const line = (style) => declaredHeight({ type: 'p', props: { style } });
  assert.equal(line({ fontSize: 12, lineHeight: '18px' }), 18, 'a px line height is used as written');
  assert.equal(line({ fontSize: 12, lineHeight: 1.5 }), 18, 'a unitless line height multiplies the font size');
  assert.equal(line({ fontSize: 16, lineHeight: '1.5' }), 24, 'a unitless string is a multiple too');
  assert.equal(line({ fontSize: 12 }), CHROME_TEXT_LINE_PX, 'no line height: one slack line, never the raw font size');
  assert.equal(
    line({ lineHeight: 1.5 }),
    CHROME_TEXT_LINE_PX * 1.5,
    'a multiple with no font size scales the slack line instead of billing zero',
  );
  assert.equal(line({ fontSize: 20, lineHeight: 24 }), 24, 'a bare number of 4 or more is px, not a multiple');
  assert.equal(
    declaredHeight({ type: 'div', props: { style: { padding: '6px 10px', lineHeight: '20px' } } }),
    32,
    'padding counts top and bottom',
  );
  assert.equal(
    declaredHeight({ type: 'div', props: { style: { margin: '6px 0 0', lineHeight: '20px' } } }),
    26,
    'a three-value margin adds the top only',
  );
  // Review round 3: the vertical longhands are read too, so a future style that
  // grows the chrome with `paddingTop` cannot slip past the budget.
  assert.equal(
    declaredHeight({ type: 'div', props: { style: { paddingTop: 6, lineHeight: '20px' } } }),
    26,
    'a padding longhand is counted',
  );
  assert.equal(
    declaredHeight({ type: 'div', props: { style: { paddingTop: '6px', paddingBottom: '4px', lineHeight: '20px' } } }),
    30,
    'both padding longhands are counted',
  );
  assert.equal(
    declaredHeight({ type: 'div', props: { style: { padding: '6px 0', paddingBottom: '10px', lineHeight: '20px' } } }),
    36,
    'a longhand overrides that side of the shorthand',
  );
  assert.equal(
    declaredHeight({ type: 'div', props: { style: { margin: '6px 0', marginTop: '12px', lineHeight: '20px' } } }),
    38,
    'and the same rule holds for margins',
  );
  assert.equal(
    declaredHeight({ type: 'div', props: { style: { padding: '6px 0', paddingTop: 'auto', lineHeight: '20px' } } }),
    32,
    'a non-length longhand leaves the shorthand in place instead of zeroing the side',
  );
});

// #endregion

// #region the workspace tree (grouping, search ancestors, hard render bounds)

/**
 * Mirror of `SCOPE_TOTAL_MAX` in `client.js`: the hard ceiling on session rows
 * the tree may render at any one time.
 */
const SCOPE_RENDER_CAP = 100;
/** Mirror of `SCOPE_GROUP_PAGE`: the initial page of one expanded group. */
const SCOPE_GROUP_PAGE = 10;

/** A `useWorkspaces` stub shaped like the renderer's selector hook. */
function workspacesHook(state) {
  return (selector) => selector(state);
}

/**
 * `WorkspaceSnapshot` in Host order: two workspaces (one with a title, one
 * without so the node must fall back to its path basename), one archived
 * session, one pinned session.
 */
/**
 * `GET /prompt-setting/presets` payload (CONTRACT.md §20.2): two stored presets
 * and one of them applied to the first workspace.
 */
function presetsFixture(over = {}) {
  return {
    ok: true,
    path: '/home/user/.dsh/prompt-setting/presets.json',
    version: 2,
    // g-082: the library's tag set, and the first preset carries one.
    tags: [
      { id: 'tag-1', name: '短答', createdAt: '2024-01-01T00:00:00.000Z', updatedAt: '2024-01-01T00:00:00.000Z' },
      { id: 'tag-2', name: '代码', createdAt: '2024-01-02T00:00:00.000Z', updatedAt: '2024-01-02T00:00:00.000Z' },
    ],
    presets: [
      {
        id: 'preset-1',
        name: '短答',
        action: 'replace',
        text: 'Be brief.',
        tagIds: ['tag-1'],
        createdAt: '2024-01-01T00:00:00.000Z',
        updatedAt: '2024-01-01T00:00:00.000Z',
      },
      {
        id: 'preset-2',
        name: '叠加规则',
        action: 'append',
        text: 'Extra rules.',
        tagIds: [],
        createdAt: '2024-01-02T00:00:00.000Z',
        updatedAt: '2024-01-02T00:00:00.000Z',
      },
    ],
    // Revision 41: one base plus a stack per workspace — `/work/alpha` already
    // holds one application.
    applied: [
      {
        workspaceRoot: '/work/alpha',
        base: null,
        stack: [
          {
            presetId: 'preset-1',
            presetName: '短答',
            orphan: false,
            appliedAt: '2024-01-03T00:00:00.000Z',
          },
        ],
      },
    ],
    workspaceRoot: null,
    error: null,
    ...over,
  };
}

/**
 * Click one apply/unapply button of a workspace row.
 * @param tree - the rendered tree.
 * @param action - `preset-apply` or `preset-unapply`.
 * @param session - the row's session id.
 * @param presetId - the preset the button names (required once a row lists more
 *   than one application, which Revision 41 makes normal).
 */
function clickPresetWorkspaceAction(tree, action, session, presetId) {
  const node = findOne(
    tree,
    (candidate) =>
      candidate.type === 'button' &&
      candidate.props['data-action'] === action &&
      candidate.props['data-preset-session'] === session &&
      (presetId === undefined || candidate.props['data-preset-id'] === presetId),
    `${action} ${session}${presetId === undefined ? '' : ` ${presetId}`}`,
  );
  assert.notEqual(node.props.disabled, true, `${action} ${session} must be enabled`);
  node.props.onClick();
}

/** The ids of the rendered preset rows, in render order. */
function presetRowIds(tree) {
  return collect(tree, (node) => node.props && node.props['data-preset-selected'] !== undefined).map(
    (node) => node.props['data-preset-id'],
  );
}

/** The rendered workspace rows as `[root, applied, orphan]` triples. */
function presetWorkspaceRows(tree) {
  return collect(
    tree,
    (node) => node.props && node.props['data-preset-session'] !== undefined && node.props['data-preset-applied'] !== undefined,
  ).map((node) => [
    node.props['data-preset-workspace-root'],
    node.props['data-preset-applied'],
    node.props['data-preset-stack'],
  ]);
}

/** The applied presets one workspace row lists, as `[presetId, orphan]` pairs. */
function presetStackLinks(tree, session) {
  return collect(
    tree,
    (node) => node.props && node.props['data-preset-link'] !== undefined && node.props['data-preset-session'] === session,
  ).map((node) => [node.props['data-preset-link'], node.props['data-preset-orphan']]);
}

function workspacesFixture(over = {}) {
  return {
    items: [
      {
        workspaceId: 'w-alpha',
        title: 'Alpha repo',
        path: '/work/alpha',
        sessionIds: ['a1', 'a2', 'a3'],
        createdAt: '2024-01-01T00:00:00.000Z',
        updatedAt: '2024-01-01T00:00:00.000Z',
      },
      {
        workspaceId: 'w-beta',
        title: '',
        path: '/work/beta-dir',
        sessionIds: ['b1', 'b2'],
        createdAt: '2024-01-02T00:00:00.000Z',
        updatedAt: '2024-01-02T00:00:00.000Z',
      },
    ],
    archivedSessionIds: ['b2'],
    pinnedSessionIds: ['a2'],
    state: 'idle',
    phase: 'ready',
    error: null,
    ...over,
  };
}

/**
 * Session catalog: `a3` is the retained main-view session, `a2` is pinned and
 * `b2` archived, `loose` belongs to no workspace. `updatedAt` breaks the
 * recency ties so the expected order is exact.
 */
const WORKSPACE_SESSIONS = {
  ids: ['a1', 'a2', 'a3', 'b1', 'b2', 'loose'],
  byId: {
    a1: { id: 'a1', displayTitle: 'Alpha one', title: 'Alpha one', cwd: '/work/alpha', running: false, updatedAt: 300, retainedBy: { mainView: 0 } },
    a2: { id: 'a2', displayTitle: 'Alpha two', title: 'Alpha two', cwd: '/work/alpha', running: true, updatedAt: 100, retainedBy: { mainView: 0 } },
    a3: { id: 'a3', displayTitle: 'Alpha three', title: 'Alpha three', cwd: '/work/alpha', running: false, updatedAt: 200, retainedBy: { mainView: 1 } },
    b1: { id: 'b1', displayTitle: 'Beta one', title: 'Beta one', cwd: '/work/beta-dir', running: false, updatedAt: 50, retainedBy: { mainView: 0 } },
    b2: { id: 'b2', displayTitle: 'Beta archived', title: 'Beta archived', cwd: '/work/beta-dir', running: false, updatedAt: 10, retainedBy: { mainView: 0 } },
    loose: { id: 'loose', displayTitle: 'Loose session', title: 'Loose session', cwd: '/tmp', running: false, updatedAt: 5, retainedBy: { mainView: 0 } },
  },
  phase: 'ready',
};

/** A synthetic catalog of `workspaceCount × perWorkspace` sessions, current = first. */
function manyWorkspaceSessions(workspaceCount, perWorkspace) {
  const ids = [];
  const byId = {};
  const items = [];
  let n = 0;
  for (let w = 1; w <= workspaceCount; w += 1) {
    const sessionIds = [];
    for (let i = 0; i < perWorkspace; i += 1) {
      n += 1;
      const id = `sess-${n}`;
      ids.push(id);
      sessionIds.push(id);
      byId[id] = {
        id,
        title: `Session ${n}`,
        displayTitle: `Session ${n}`,
        cwd: `/w/${w}`,
        running: n % 2 === 0,
        updatedAt: n,
        retainedBy: { mainView: n === 1 ? 1 : 0 },
      };
    }
    items.push({
      workspaceId: `w-${w}`,
      title: `Workspace ${w}`,
      path: `/w/${w}`,
      sessionIds,
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-01T00:00:00.000Z',
    });
  }
  return {
    sessions: { ids, byId, phase: 'ready' },
    workspaces: { items, archivedSessionIds: [], pinnedSessionIds: [], state: 'idle', phase: 'ready', error: null },
  };
}

/** Every rendered workspace group header, in render order. */
function scopeGroupNodes(tree) {
  return collect(tree, (node) => node.props && node.props['data-scope-group'] !== undefined);
}

/** The group keys, in render order. */
function scopeGroupKeys(tree) {
  return scopeGroupNodes(tree).map((node) => node.props['data-scope-group']);
}

/** The rendered session-row ids, in render order. */
function scopeRowIds(tree) {
  return sessionOptions(tree).map((node) => node.props['data-session-id']);
}

/** One group's interactive header row (the whole row toggles). */
function scopeHeader(tree, key) {
  return oneBy(tree, 'data-scope-group', key);
}

/** One group's folder-glyph column (a second pointer target for the same toggle). */
function scopeIcon(tree, key) {
  return oneBy(tree, 'data-scope-toggle', key);
}

/** Click a non-button node the way a pointer would. */
function clickNode(node, event = {}) {
  node.props.onClick(event);
}

/** Fire one keyboard event at a node. */
function pressKey(node, key) {
  node.props.onKeyDown({ key, preventDefault() {} });
}

test('client: the scope picker groups sessions by workspace, like the sidebar', async () => {
  const page = makeOpenPage({
    useSessions: sessionsHook(WORKSPACE_SESSIONS),
    useWorkspaces: workspacesHook(workspacesFixture()),
    responses: defaultResponses(),
  });
  let tree = await page.flush();

  assert.equal(markerOf(tree, 'data-scope-mode'), 'tree');
  // Group order is the Host order of `items`, with the ungrouped bucket last.
  assert.deepEqual(scopeGroupKeys(tree), ['w-alpha', 'w-beta', '']);
  // A workspace node is named by its title, and by the path basename when the
  // title is blank — the sidebar's own precedence.
  const labels = collect(tree, (node) => node.props && node.props['data-role'] === 'scope-group-label');
  assert.deepEqual(
    labels.map((node) => node.props.children),
    ['Alpha repo', 'beta-dir', page.zh.scopeUngrouped],
  );
  assert.ok(hasText(tree, '/work/alpha'), 'the workspace path is a subtitle');
  // Default expansion: the workspace holding the current view session, others shut.
  assert.deepEqual(
    scopeGroupNodes(tree).map((node) => node.props['data-expanded']),
    ['true', 'false', 'false'],
  );
  assert.equal(scopeGroupNodes(tree)[0].props['data-scope-contains-current'], 'true');
  assert.equal(scopeGroupNodes(tree)[0].props['aria-expanded'], true, 'aria-expanded mirrors data-expanded');
  // Recency order (`updatedAt` desc), with the pinned row fronted — the
  // sidebar's own `sectionMembers` partition — and the archived row hidden.
  assert.deepEqual(scopeRowIds(tree), ['a2', 'a1', 'a3']);
  assert.ok(
    sessionOptions(tree).every((node) => node.props['data-scope-parent'] === 'w-alpha'),
    'collapsed groups render no child rows',
  );
  const running = collect(tree, (node) => node.props && node.props['data-role'] === 'session-running');
  assert.equal(running.length, 1, 'the running marker shows on the running session only');
  assert.equal(sessionOptions(tree)[0].props['data-session-running'], 'true');
  assert.equal(oneBy(tree, 'data-pinned', 'global').props['data-pinned-active'], 'false');
  assert.equal(oneBy(tree, 'data-pinned', 'current').props['data-pinned-active'], 'true');
  // 3 + 1 + 1 listed; the archived b2 is announced instead of silently lost.
  const counts = oneBy(tree, 'data-session-shown', '3');
  assert.equal(counts.props['data-session-matched'], '5');
  assert.equal(counts.props['data-session-total'], '5');
  assert.ok(oneBy(tree, 'data-warning', 'scope-archived-hidden'), 'hidden archived rows are stated');
  assert.ok(hasText(tree, fillText(page.zh.scopeSessions, { n: 3 })), 'the group count is shown');
  assert.equal(oneBy(tree, 'data-scope-rendered', '3').props['data-scope-groups'], '3');

  // The keyboard walks the rendered rows across groups, as in the flat list.
  oneBy(tree, 'data-role', 'session-search').props.onKeyDown({ key: 'ArrowDown', preventDefault() {} });
  tree = await page.flush();
  const active = collect(tree, (node) => node.props && node.props['data-session-active'] === 'true');
  assert.equal(active.length, 1, 'exactly one row is highlighted');
  assert.equal(active[0].props['data-session-id'], 'a2', 'the first rendered row is highlighted');
});

test('client: the scope tree keeps the ancestor workspace of every search match', async () => {
  const page = makeOpenPage({
    useSessions: sessionsHook(WORKSPACE_SESSIONS),
    useWorkspaces: workspacesHook(workspacesFixture()),
    responses: defaultResponses(),
  });
  let tree = await page.flush();

  // A title match inside the *second*, collapsed workspace: its ancestor group
  // must survive (carrying the row) while the unrelated group disappears.
  typeInto(tree, 'session-search', 'Beta one');
  tree = await page.flush();
  assert.deepEqual(scopeGroupKeys(tree), ['w-beta']);
  assert.equal(scopeGroupNodes(tree)[0].props['data-expanded'], 'true', 'the match is visible');
  assert.deepEqual(scopeRowIds(tree), ['b1']);
  assert.equal(oneBy(tree, 'data-session-shown', '1').props['data-session-matched'], '1');

  // Matching the workspace *name* keeps every session of that workspace.
  typeInto(tree, 'session-search', 'Alpha repo');
  tree = await page.flush();
  assert.deepEqual(scopeGroupKeys(tree), ['w-alpha']);
  assert.deepEqual(scopeRowIds(tree), ['a2', 'a1', 'a3']);

  // Matching the workspace path does the same.
  typeInto(tree, 'session-search', 'beta-dir');
  tree = await page.flush();
  assert.deepEqual(scopeGroupKeys(tree), ['w-beta']);

  // A query matching only the ungrouped session keeps the ungrouped bucket.
  typeInto(tree, 'session-search', 'Loose');
  tree = await page.flush();
  assert.deepEqual(scopeGroupKeys(tree), ['']);
  assert.deepEqual(scopeRowIds(tree), ['loose']);

  // No match at all ⇒ the typed id stays a way out.
  typeInto(tree, 'session-search', 'nothing-here-42');
  tree = await page.flush();
  assert.deepEqual(scopeGroupKeys(tree), []);
  assert.ok(oneBy(tree, 'data-warning', 'session-no-match'));
  clickButton(tree, { 'data-action': 'session-use-input' });
  tree = await page.flush();
  assert.equal(markerOf(tree, 'data-session'), 'nothing-here-42');
  assert.ok(urlsFor(page, PATHS.snapshot).includes(`${PATHS.snapshot}?session=nothing-here-42`));
});

test('client: a workspace group folds, unfolds, and pages its rows in', async () => {
  const page = makeOpenPage({
    useSessions: sessionsHook(WORKSPACE_SESSIONS),
    useWorkspaces: workspacesHook(workspacesFixture()),
    responses: defaultResponses(),
  });
  let tree = await page.flush();
  assert.deepEqual(scopeRowIds(tree).filter((id) => id === 'b1'), [], 'w-beta starts folded');

  // The glyph column toggles too, and stops the bubble so one click is one flip.
  clickNode(scopeIcon(tree, 'w-beta'), { stopPropagation() {} });
  tree = await page.flush();
  assert.equal(scopeHeader(tree, 'w-beta').props['data-expanded'], 'true');
  assert.ok(scopeRowIds(tree).includes('b1'), 'the folded group now shows its session');
  // The initial page is a page, not the whole group: a 25-session workspace
  // renders 10 rows plus an explicit "show more".
  const big = makeOpenPage({
    useSessions: sessionsHook(manyWorkspaceSessions(1, 25).sessions),
    useWorkspaces: workspacesHook(manyWorkspaceSessions(1, 25).workspaces),
    responses: defaultResponses(),
  });
  let bigTree = await big.flush();
  assert.equal(scopeRowIds(bigTree).length, SCOPE_GROUP_PAGE, 'one page, not the whole group');
  const more = oneBy(bigTree, 'data-scope-more', 'w-1');
  assert.ok(
    hasText(more, fillText(big.zh.scopeMore, { n: 25 - SCOPE_GROUP_PAGE })),
    'the remaining count is stated',
  );
  more.props.onClick();
  bigTree = await big.flush();
  assert.equal(scopeRowIds(bigTree).length, SCOPE_GROUP_PAGE * 2, 'one click adds exactly one page');
  assert.equal(oneBy(bigTree, 'data-scope-more', 'w-1').props['data-scope-more'], 'w-1');

  clickNode(scopeHeader(tree, 'w-beta'));
  tree = await page.flush();
  assert.ok(!scopeRowIds(tree).includes('b1'), 'folding it again drops the row');
});

test('client: the scope tree never renders the whole catalog (200 / 500 / 2000 sessions)', async () => {
  const rows = [];
  for (const [workspaceCount, perWorkspace] of [
    [1, 200],
    [4, 50],
    [1, 500],
    [5, 100],
    [1, 2000],
    [20, 100],
  ]) {
    const total = workspaceCount * perWorkspace;
    const state = manyWorkspaceSessions(workspaceCount, perWorkspace);
    const page = makeOpenPage({
      useSessions: sessionsHook(state.sessions),
      useWorkspaces: workspacesHook(state.workspaces),
      responses: defaultResponses(),
    });
    let tree = await page.flush();
    // Default: only the group holding the current session is open.
    const defaultRows = scopeRowIds(tree).length;
    assert.equal(defaultRows, SCOPE_GROUP_PAGE, `${total} sessions: one page by default`);
    assert.ok(defaultRows < total, `${total} sessions are not spread open`);

    // A query matching every session opens every group: the global cap is what
    // keeps the DOM bounded, not the fold state.
    const started = process.hrtime.bigint();
    typeInto(tree, 'session-search', 'Session');
    tree = page.draw();
    const keystrokeMs = Number(process.hrtime.bigint() - started) / 1e6;
    const searchRows = scopeRowIds(tree).length;
    const expected = Math.min(SCOPE_RENDER_CAP, workspaceCount * SCOPE_GROUP_PAGE);
    assert.equal(searchRows, expected, `${total} sessions across ${workspaceCount} workspaces: ${expected} rows`);
    assert.ok(searchRows <= SCOPE_RENDER_CAP, 'the render cap holds');
    assert.ok(searchRows < total, `${total} sessions are never fully rendered`);
    assert.equal(oneBy(tree, 'data-session-shown', String(searchRows)).props['data-session-total'], String(total));
    assert.ok(scopeGroupNodes(tree).length <= 41, 'the group headers are bounded too');
    assert.ok(keystrokeMs < 500, `one keystroke stays cheap (${keystrokeMs.toFixed(1)}ms)`);
    rows.push(
      `${total} sessions / ${workspaceCount} workspace(s): default ${defaultRows} rows, search ${searchRows} rows, keystroke ${keystrokeMs.toFixed(1)}ms`,
    );
  }
  // The measurement is part of the evidence, not decoration.
  for (const line of rows) console.log(`    scope scale: ${line}`);
});

test('client: a missing useWorkspaces degrades to the flat searchable list', async () => {
  const flat = makeOpenPage({
    useSessions: sessionsHook(manySessions(200)),
    responses: defaultResponses(),
  });
  let tree = await flat.flush();
  assert.equal(markerOf(tree, 'data-scope-mode'), 'flat');
  assert.ok(oneBy(tree, 'data-warning', 'scope-degraded'), 'the degradation is announced');
  assert.ok(strings(tree).includes(flat.zh.scopeDegraded), 'and stated in words');
  assert.equal(scopeRowIds(tree).length, 20, 'the flat list stays bounded');
  assert.equal(collect(tree, (node) => node.props && node.props['data-region'] === 'session-tree').length, 0);

  // A workspace hook that throws degrades the same way, without blanking.
  const thrown = makeOpenPage({
    useSessions: sessionsHook(SESSIONS_STATE),
    useWorkspaces: () => {
      throw new Error('useWorkspaces is not usable here');
    },
    responses: defaultResponses(),
  });
  tree = await thrown.flush();
  assert.equal(markerOf(tree, 'data-render-state'), 'ok');
  assert.equal(markerOf(tree, 'data-scope-mode'), 'flat');
  assert.ok(oneBy(tree, 'data-warning', 'scope-degraded'));

  // An empty workspace list is *not* a degradation: everything falls into the
  // ungrouped bucket, so no session disappears.
  const empty = makeOpenPage({
    useSessions: sessionsHook(WORKSPACE_SESSIONS),
    useWorkspaces: workspacesHook(workspacesFixture({ items: [], archivedSessionIds: [], pinnedSessionIds: [] })),
    responses: defaultResponses(),
  });
  tree = await empty.flush();
  assert.equal(markerOf(tree, 'data-scope-mode'), 'tree');
  assert.deepEqual(scopeGroupKeys(tree), ['']);
  // Recency order across the single bucket, with the pinned row fronted.
  assert.deepEqual(scopeRowIds(tree), ['a1', 'a3', 'a2', 'b1', 'b2', 'loose']);
  assert.equal(oneBy(tree, 'data-session-shown', '6').props['data-session-total'], '6');
  assert.equal(oneBy(tree, 'data-session-shown', '6').props['data-session-matched'], '6');
});

test('client: every workspace node advertises and toggles its expansion state', async () => {
  const page = makeOpenPage({
    useSessions: sessionsHook(WORKSPACE_SESSIONS),
    useWorkspaces: workspacesHook(workspacesFixture()),
    responses: defaultResponses(),
  });
  let tree = await page.flush();

  // Every group header is a control whose state is visible in attributes *and*
  // in the glyph — the sidebar's affordance, not a line of static text.
  const headers = collect(tree, (node) => node.props && node.props['data-role'] === 'group-toggle');
  assert.equal(headers.length, 3, 'one toggle per rendered group');
  for (const header of headers) {
    const open = header.props['data-expanded'] === 'true';
    assert.equal(typeof header.props.onClick, 'function', 'the whole row is clickable');
    assert.equal(typeof header.props.onKeyDown, 'function', 'the row is keyboard operable');
    assert.equal(header.props.tabIndex, 0, 'the row is in the tab order');
    assert.equal(header.props['aria-expanded'], open, 'aria-expanded mirrors data-expanded');
    assert.equal(header.props.style.cursor, 'pointer');
    assert.ok(header.props['aria-label'], 'the row announces what it does');

    const key = header.props['data-scope-group'];
    const icon = scopeIcon(tree, key);
    assert.equal(icon.props['data-role'], 'scope-folder-icon', 'the glyph column is a pointer target');
    assert.equal(typeof icon.props.onClick, 'function');
    assert.equal(icon.props['data-icon-state'], open ? 'open' : 'closed');
    assert.ok(['inline', 'primitives'].includes(icon.props['data-icon-source']));
    const glyph = collect(icon, (node) => node.props && node.props['data-role'] === 'scope-folder-glyph');
    assert.equal(glyph.length, 1, 'a folder glyph is actually drawn');
    const caret = collect(header, (node) => node.props && node.props['data-role'] === 'scope-caret');
    assert.equal(caret.length, 1, 'one caret per header');
    assert.equal(caret[0].props['data-caret-open'], String(open), 'the caret reflects the same state');
  }

  // Hover and keyboard focus are visible and machine-checkable.
  scopeHeader(tree, 'w-beta').props.onMouseEnter();
  tree = await page.flush();
  assert.equal(scopeHeader(tree, 'w-beta').props['data-hover'], 'true');
  assert.notEqual(scopeHeader(tree, 'w-beta').props.style.background, 'transparent', 'hover changes the fill');
  scopeHeader(tree, 'w-beta').props.onFocus({ target: { matches: () => true } });
  tree = await page.flush();
  assert.equal(scopeHeader(tree, 'w-beta').props['data-focus'], 'true');
  assert.match(String(scopeHeader(tree, 'w-beta').props.style.outline), /focus-ring/, 'the shell ring is reused');
  scopeHeader(tree, 'w-beta').props.onMouseLeave();
  scopeHeader(tree, 'w-beta').props.onBlur();
  tree = await page.flush();
  assert.equal(scopeHeader(tree, 'w-beta').props['data-hover'], 'false');
  assert.equal(scopeHeader(tree, 'w-beta').props['data-focus'], 'false');
  assert.equal(scopeHeader(tree, 'w-beta').props.style.background, 'transparent');

  // Keyboard parity: Enter and Space flip exactly what a click flips.
  const rowsBefore = scopeRowIds(tree).length;
  pressKey(scopeHeader(tree, 'w-beta'), 'Enter');
  tree = await page.flush();
  assert.equal(scopeHeader(tree, 'w-beta').props['data-expanded'], 'true', 'Enter expands');
  assert.ok(scopeRowIds(tree).length > rowsBefore, 'and the group now shows rows');
  pressKey(scopeHeader(tree, 'w-beta'), ' ');
  tree = await page.flush();
  assert.equal(scopeHeader(tree, 'w-beta').props['data-expanded'], 'false', 'Space collapses');
  pressKey(scopeHeader(tree, 'w-beta'), 'Tab');
  tree = await page.flush();
  assert.equal(scopeHeader(tree, 'w-beta').props['data-expanded'], 'false', 'other keys are ignored');

  // Row click and glyph click are two targets of one toggle, never two toggles.
  clickNode(scopeHeader(tree, 'w-beta'));
  tree = await page.flush();
  assert.equal(scopeHeader(tree, 'w-beta').props['data-expanded'], 'true');
  assert.ok(scopeRowIds(tree).length <= SCOPE_RENDER_CAP, 'still inside the render cap');
  clickNode(scopeIcon(tree, 'w-beta'), { stopPropagation() {} });
  tree = await page.flush();
  assert.equal(scopeHeader(tree, 'w-beta').props['data-expanded'], 'false', 'the glyph column toggles too');
  assert.equal(scopeRowIds(tree).length, rowsBefore, 'exactly one flip per click');
});

test('client: the folder glyph is the sidebar artwork in both renderer branches', async () => {
  // Fallback: no primitives module at all ⇒ the same geometry is inlined.
  const inline = makeOpenPage({
    useSessions: sessionsHook(WORKSPACE_SESSIONS),
    useWorkspaces: workspacesHook(workspacesFixture()),
    responses: defaultResponses(),
  });
  const inlineTree = await inline.flush();
  const inlineIcon = scopeIcon(inlineTree, 'w-alpha');
  assert.equal(inlineIcon.props['data-icon-source'], 'inline');
  const inlineGlyph = collect(inlineIcon, (node) => node.props && node.props['data-role'] === 'scope-folder-glyph')[0];
  assert.equal(inlineGlyph.type, 'svg', 'drawn with createElement, no dependency');
  assert.equal(inlineGlyph.props.viewBox, '0 0 16 16');
  const inlinePaths = collect(inlineGlyph, (node) => node.type === 'path');
  // The open-folder artwork copied from the primitives package (NOTES §54).
  assert.equal(inlinePaths.length, 3, 'the open glyph keeps all three paths');
  assert.ok(String(inlinePaths[0].props.d).startsWith('M2.55912 7.93683'), 'geometry is copied, not invented');
  assert.equal(inlinePaths[0].props.fill, 'currentColor');
  assert.equal(inlinePaths[0].props.opacity, '0.16', 'the shell keeps the shaded side');

  // Primitives: when the module really exposes the icons, they are reused.
  const prim = makeOpenPage({
    primitives: 'icons',
    useSessions: sessionsHook(WORKSPACE_SESSIONS),
    useWorkspaces: workspacesHook(workspacesFixture()),
    responses: defaultResponses(),
  });
  const primTree = await prim.flush();
  assert.equal(rendererOf(primTree), 'primitives');
  assert.equal(scopeIcon(primTree, 'w-alpha').props['data-icon-source'], 'primitives');
});

test('client: the selected session and the pinned scope carry an explicit selected mark', async () => {
  const page = makeOpenPage({
    useSessions: sessionsHook(WORKSPACE_SESSIONS),
    useWorkspaces: workspacesHook(workspacesFixture()),
    responses: defaultResponses(),
  });
  let tree = await page.flush();

  // The scope defaults to the retained session a3: its row is marked by a bar
  // and a tick, not by text alone.
  const selectedRows = collect(
    tree,
    (node) => node.props && node.props['data-role'] === 'session-row' && node.props['data-selected'] === 'true',
  );
  assert.equal(selectedRows.length, 1, 'exactly one session row is selected');
  assert.equal(selectedRows[0].props['data-session-id'], 'a3');
  assert.equal(selectedRows[0].props['aria-selected'], true);
  assert.match(String(selectedRows[0].props.style.boxShadow), /inset 3px 0 0 0/, 'a colour bar marks the row');
  assert.equal(
    collect(selectedRows[0], (node) => node.props && node.props['data-role'] === 'session-selected-mark').length,
    1,
    'and a tick',
  );

  // Session rows are hoverable too.
  sessionOptions(tree).find((row) => row.props['data-session-id'] === 'a1').props.onMouseEnter();
  tree = await page.flush();
  assert.equal(
    sessionOptions(tree).find((row) => row.props['data-session-id'] === 'a1').props['data-hover'],
    'true',
  );
  assert.notEqual(
    sessionOptions(tree).find((row) => row.props['data-session-id'] === 'a1').props.style.background,
    'transparent',
  );

  // Both pinned entries are real controls with a selected state.
  const pinned = collect(tree, (node) => node.props && node.props['data-role'] === 'pinned-option');
  assert.equal(pinned.length, 2, 'global + current view session');
  for (const entry of pinned) {
    assert.equal(entry.type, 'button');
    assert.equal(typeof entry.props.onClick, 'function');
    assert.equal(entry.props['data-selected'], entry.props['data-pinned-active']);
  }
  const currentPin = pinned.find((entry) => entry.props['data-pinned'] === 'current');
  assert.equal(currentPin.props['data-selected'], 'true');
  assert.equal(
    collect(currentPin, (node) => node.props && node.props['data-role'] === 'pinned-selected-mark').length,
    1,
    'the active pinned entry is ticked',
  );
  const globalPin = pinned.find((entry) => entry.props['data-pinned'] === 'global');
  assert.equal(globalPin.props['data-selected'], 'false');
  globalPin.props.onMouseEnter();
  tree = await page.flush();
  assert.equal(
    collect(tree, (node) => node.props && node.props['data-role'] === 'pinned-option').find(
      (entry) => entry.props['data-pinned'] === 'global',
    ).props['data-hover'],
    'true',
  );

  // Choosing the global scope moves the mark off every session row.
  clickButton(tree, { 'data-action': 'session-pinned', 'data-pinned': 'global' });
  tree = await page.flush();
  assert.equal(markerOf(tree, 'data-session'), 'global');
  assert.equal(
    collect(tree, (node) => node.props && node.props['data-role'] === 'session-row' && node.props['data-selected'] === 'true')
      .length,
    0,
    'no session row claims the selection while the global scope is active',
  );
  assert.equal(
    collect(tree, (node) => node.props && node.props['data-role'] === 'pinned-option').find(
      (entry) => entry.props['data-pinned'] === 'global',
    ).props['data-selected'],
    'true',
  );

  // The flat (degraded) list keeps the same guarantees.
  const flat = makeOpenPage({ useSessions: sessionsHook(SESSIONS_STATE), responses: defaultResponses() });
  const flatTree = await flat.flush();
  const flatSelected = collect(
    flatTree,
    (node) => node.props && node.props['data-role'] === 'session-option' && node.props['data-selected'] === 'true',
  );
  assert.equal(flatSelected.length, 1);
  assert.equal(flatSelected[0].props['data-session-id'], 's2');
  assert.equal(
    collect(flatSelected[0], (node) => node.props && node.props['data-role'] === 'session-selected-mark').length,
    1,
  );
  assert.equal(typeof sessionOptions(flatTree)[0].props.onMouseEnter, 'function', 'flat rows hover as well');
});

// #region g-009 · the「查看范围」tree is a real ARIA tree (tree > treeitem + group > treeitem)

/** Element children of a rendered node (nulls React skips are dropped). */
function elementChildren(node) {
  const kids = node && node.props ? node.props.children : null;
  const list = Array.isArray(kids) ? kids : kids === null || kids === undefined ? [] : [kids];
  // Built here, not with `.filter`, so the result is this realm's array: the
  // rendered tree lives in the vm context and its arrays are not assert-equal.
  const out = [];
  for (const child of list) {
    if (child !== null && typeof child === 'object' && child.type !== undefined) out.push(child);
  }
  return out;
}

/**
 * Walk a rendered ARIA tree and return one record per `treeitem`, with the
 * chain of *container* roles above it (`'group'`, a bare host tag, or
 * `'treeitem'` when items are nested in items). The chain is what makes the
 * nesting machine-checkable: a level-1 item must sit directly under the `tree`,
 * a level-2 item under `tree > group`, and a bare `div` wrapper in between
 * shows up in the chain instead of hiding.
 */
function ariaTreeItems(root) {
  const items = [];
  const visit = (node, chain) => {
    for (const child of elementChildren(node)) {
      const role = child.props.role;
      if (role === 'treeitem') items.push({ node: child, chain });
      visit(child, chain.concat([role === 'group' || role === 'treeitem' ? role : String(child.type)]));
    }
  };
  visit(root, []);
  return items;
}

/**
 * Assert the whole ARIA shape of one rendered scope tree: named container,
 * only `treeitem`/`group` as direct children, no anonymous group, every
 * workspace node level 1 with `aria-expanded`, every session level 2 with
 * `aria-selected`, and each one nested exactly as its level claims.
 * @returns the tree's direct children, for the caller's own assertions.
 */
function assertAriaTreeShape(root) {
  assert.equal(root.props.role, 'tree', 'the container is a tree');
  assert.ok(String(root.props['aria-label'] || '').length > 0, 'the tree has an accessible name');
  const top = elementChildren(root);
  assert.ok(top.length > 0, 'the tree is not empty');
  for (const child of top) {
    assert.ok(
      child.props.role === 'treeitem' || child.props.role === 'group',
      `a tree holds only treeitem/group, found <${child.type} role=${child.props.role}>`,
    );
  }
  for (let i = 0; i < top.length; i += 1) {
    if (top[i].props.role !== 'group') continue;
    assert.ok(String(top[i].props['aria-label'] || '').length > 0, 'no anonymous group');
    assert.equal(top[i - 1].props.role, 'treeitem', 'a group follows the workspace node it belongs to');
    assert.notEqual(top[i - 1].props['data-scope-group'], undefined, 'and that node is the workspace header');
  }
  const items = ariaTreeItems(root);
  assert.ok(items.length > 0, 'the tree has items');
  // The role set, read off the page's own markers: a node a test or a script
  // can select is a treeitem, and nothing else may be one.
  const headers = collect(root, (node) => node.props && node.props['data-scope-group'] !== undefined);
  const rows = collect(root, (node) => node.props && node.props['data-role'] === 'session-row');
  for (const header of headers) {
    assert.equal(header.props.role, 'treeitem', 'every workspace node is a treeitem');
    assert.equal(header.props['aria-level'], 1, 'a workspace node is level 1');
    assert.equal(typeof header.props['aria-expanded'], 'boolean', 'and states whether it is open');
  }
  for (const row of rows) {
    assert.equal(row.props.role, 'treeitem', 'every session row is a treeitem');
    assert.equal(row.props['aria-level'], 2, 'a session inside a workspace is level 2');
    assert.equal(typeof row.props['aria-selected'], 'boolean', 'and carries the selection state');
  }
  assert.equal(items.length, headers.length + rows.length, 'and there is no other treeitem');
  for (const { node, chain } of items) {
    if (node.props['data-scope-group'] !== undefined) {
      assert.deepEqual(chain, [], 'a workspace node is a direct child of the tree');
    } else {
      assert.notEqual(node.props['data-session-id'], undefined, 'every other treeitem is a session row');
      assert.deepEqual(chain, ['group'], 'a session sits in its workspace group, nothing between');
    }
  }
  return top;
}

/** The `role="tree"` container of the scope picker (exactly one). */
function scopeTreeRoot(tree) {
  return oneBy(tree, 'data-region', 'session-tree');
}

test('client: the「查看范围」tree is a standard ARIA tree (tree > treeitem + group > treeitem)', async () => {
  const page = makeOpenPage({
    useSessions: sessionsHook(WORKSPACE_SESSIONS),
    useWorkspaces: workspacesHook(workspacesFixture()),
    responses: defaultResponses(),
  });
  const tree = await page.flush();
  const root = scopeTreeRoot(tree);

  const top = assertAriaTreeShape(root);
  // The default state: only the workspace holding the current session is open,
  // and an open workspace is exactly the one followed by its group.
  assert.deepEqual(
    top.map((child) => [child.props.role, child.props['data-scope-group'] ?? child.props['aria-label']]),
    [
      ['treeitem', 'w-alpha'],
      ['group', 'Alpha repo'],
      ['treeitem', 'w-beta'],
      ['treeitem', ''],
    ],
  );
  assert.deepEqual(
    top.filter((child) => child.props.role === 'treeitem').map((child) => child.props['aria-expanded']),
    [true, false, false],
    'a workspace is open iff its group is rendered',
  );

  // The session rows of the one open group: level 2, recency order, and the
  // retained session is the single selected item.
  const rows = ariaTreeItems(root).filter((item) => item.node.props['data-session-id'] !== undefined);
  assert.deepEqual(rows.map((item) => item.node.props['data-session-id']), ['a2', 'a1', 'a3']);
  assert.ok(rows.every((item) => item.node.props['aria-level'] === 2));
  assert.deepEqual(
    rows.filter((item) => item.node.props['aria-selected'] === true).map((item) => item.node.props['data-session-id']),
    ['a3'],
  );

  // Zero-visual-change guard for the header/first-row distance: the tree's own
  // gap is untouched, and the group cancels it (2px − 1px = the old 1px gap of
  // the wrapper this replaces).
  assert.equal(root.props.style.gap, 2);
  const group = top.find((child) => child.props.role === 'group');
  assert.equal(group.props.style.gap, 1, 'rows keep the 1px spacing they had inside the wrapper');
  assert.equal(group.props.style.marginTop, -1, 'and the group cancels the tree gap it now sits in');
});

test('client: opening and shutting a workspace adds and removes its group, never an empty one', async () => {
  const page = makeOpenPage({
    useSessions: sessionsHook(WORKSPACE_SESSIONS),
    useWorkspaces: workspacesHook(workspacesFixture()),
    responses: defaultResponses(),
  });
  let tree = await page.flush();
  assert.equal(
    ariaTreeItems(scopeTreeRoot(tree)).filter((item) => item.node.props['data-scope-parent'] === 'w-beta').length,
    0,
    'a shut workspace renders no rows at all',
  );

  pressKey(scopeHeader(tree, 'w-beta'), 'Enter');
  tree = await page.flush();
  const opened = assertAriaTreeShape(scopeTreeRoot(tree));
  assert.deepEqual(opened.map((child) => child.props.role), ['treeitem', 'group', 'treeitem', 'group', 'treeitem']);
  const beta = opened[2];
  assert.equal(beta.props['data-scope-group'], 'w-beta');
  assert.equal(beta.props['aria-expanded'], true);
  assert.equal(opened[3].props['aria-label'], 'beta-dir', 'the new group is named after its workspace');
  const betaRows = ariaTreeItems(opened[3]);
  assert.ok(betaRows.length > 0);
  assert.ok(betaRows.every((item) => item.node.props['aria-level'] === 2));
  assert.ok(betaRows.every((item) => item.node.props['data-scope-parent'] === 'w-beta'));

  pressKey(scopeHeader(tree, 'w-beta'), ' ');
  tree = await page.flush();
  const shut = assertAriaTreeShape(scopeTreeRoot(tree));
  assert.deepEqual(
    shut.filter((child) => child.props.role === 'group').map((child) => child.props['aria-label']),
    ['Alpha repo'],
    'the shut workspace leaves no group behind',
  );
  assert.equal(
    ariaTreeItems(scopeTreeRoot(tree)).filter((item) => item.node.props['data-scope-parent'] === 'w-beta').length,
    0,
  );
});

test('client: a search keeps the tree shape, including the ungrouped bucket', async () => {
  const page = makeOpenPage({
    useSessions: sessionsHook(WORKSPACE_SESSIONS),
    useWorkspaces: workspacesHook(workspacesFixture()),
    responses: defaultResponses(),
  });
  let tree = await page.flush();

  typeInto(tree, 'session-search', 'Beta');
  tree = await page.flush();
  const filtered = assertAriaTreeShape(scopeTreeRoot(tree));
  assert.deepEqual(filtered.map((child) => child.props.role), ['treeitem', 'group']);
  assert.equal(filtered[1].props['aria-label'], 'beta-dir');
  const visibleRows = sessionOptions(tree).map((row) => row.props['data-session-id']);
  assert.deepEqual(
    ariaTreeItems(scopeTreeRoot(tree))
      .filter((item) => item.node.props['data-session-id'] !== undefined)
      .map((item) => item.node.props['data-session-id']),
    visibleRows,
    'the traversal and the marker-reading helper agree on every rendered row',
  );

  typeInto(tree, 'session-search', 'Loose');
  tree = await page.flush();
  const loose = assertAriaTreeShape(scopeTreeRoot(tree));
  assert.equal(loose[0].props['data-scope-group'], '', 'the ungrouped bucket is a workspace node too');
  assert.equal(loose[1].props['aria-label'], page.zh.scopeUngrouped, 'and its group is named, not anonymous');
  assert.deepEqual(
    ariaTreeItems(loose[1]).map((item) => item.node.props['data-session-id']),
    ['loose'],
  );
});

test('client: with no workspaces every session stays level 2 inside the named bucket', async () => {
  const page = makeOpenPage({
    useSessions: sessionsHook(WORKSPACE_SESSIONS),
    useWorkspaces: workspacesHook(workspacesFixture({ items: [], archivedSessionIds: [], pinnedSessionIds: [] })),
    responses: defaultResponses(),
  });
  const tree = await page.flush();
  const root = scopeTreeRoot(tree);
  const top = assertAriaTreeShape(root);
  assert.deepEqual(top.map((child) => child.props.role), ['treeitem', 'group']);
  assert.equal(top[0].props['data-scope-group'], '');
  assert.equal(top[0].props['aria-expanded'], true);
  assert.equal(top[1].props['aria-label'], page.zh.scopeUngrouped);
  const rows = ariaTreeItems(root).filter((item) => item.node.props['data-session-id'] !== undefined);
  assert.equal(rows.length, 6, 'every visible session is a treeitem');
  assert.ok(rows.every((item) => item.node.props['aria-level'] === 2 && item.chain.join('/') === 'group'));
});

test('client: the「显示更多」action is a child of its group, never a tree child', async () => {
  const { sessions, workspaces } = manyWorkspaceSessions(1, 20);
  const page = makeOpenPage({
    useSessions: sessionsHook(sessions),
    useWorkspaces: workspacesHook(workspaces),
    responses: defaultResponses(),
  });
  const tree = await page.flush();
  const root = scopeTreeRoot(tree);
  const top = assertAriaTreeShape(root);
  assert.deepEqual(top.map((child) => child.props.role), ['treeitem', 'group']);
  const more = findOne(top[1], (node) => node.props && node.props['data-action'] === 'scope-more', 'the more button');
  assert.equal(more.props.role, undefined, 'an action row is not a tree node');
  assert.equal(
    elementChildren(root).filter((child) => child.props['data-action'] === 'scope-more').length,
    0,
    'and it is not a direct child of the tree either',
  );
  const rows = ariaTreeItems(top[1]);
  assert.equal(rows.length, SCOPE_GROUP_PAGE, 'the page of rows is level 2, the action is not a treeitem');
});

test('client: the flat fallback declares a listbox instead of faking a tree', async () => {
  const page = makeOpenPage({
    useSessions: sessionsHook(manySessions(200)),
    responses: defaultResponses(),
  });
  const tree = await page.flush();
  assert.equal(collect(tree, (node) => node.props && node.props.role === 'tree').length, 0);
  assert.equal(collect(tree, (node) => node.props && node.props.role === 'treeitem').length, 0);
  assert.equal(collect(tree, (node) => node.props && node.props.role === 'group').length, 0);
  const list = oneBy(tree, 'data-region', 'session-list');
  assert.equal(list.props.role, 'listbox');
  assert.equal(list.props['aria-label'], page.zh.sessionHeading, 'the fallback list is named too');
  const options = elementChildren(list);
  assert.ok(options.length > 0);
  for (const option of options) {
    assert.equal(option.props.role, 'option');
    assert.equal(option.props['aria-level'], undefined, 'a flat list has no levels, and claims none');
  }
});

// #endregion

// #region frozenScope: the three states, and editing under uncertainty

test('client: frozenScope "session" is presented as a fact about the session', async () => {
  for (const [frozen, expectedState, copyKey] of [
    [false, 'unfrozen', 'stUnfrozenSession'],
    [true, 'frozen', 'stFrozenSession'],
  ]) {
    const page = makePage({
      useSessions: sessionsHook(SESSIONS_STATE),
      responses: defaultResponses({
        [PATHS.snapshot]: {
          payload: snapshotFixture({
            frozenScope: 'session',
            frozen,
            frozenReason: frozen ? 'the scope collapsed to its complete section' : null,
          }),
        },
      }),
    });
    const tree = await page.flush();
    assert.equal(markerOf(tree, 'data-frozen-scope'), 'session');
    assert.equal(markerOf(tree, 'data-frozen-state'), expectedState);
    assert.ok(strings(tree).includes(page.zh[copyKey]), `${copyKey} rendered`);
    // The top line states the verdict; 「高级」 carries the reason, and
    // 「我的 Prompt」 states the consequence on the surface it owns (§15.4: the
    // panel must say the text will not reach the prompt, not let the write look
    // effective).
    const advanced = await openAdvanced(page);
    const frozenWarnings = collect(advanced, (node) => node.props && node.props['data-warning'] === 'frozen');
    if (frozen) {
      assert.equal(frozenWarnings.length, 1, 'the frozen verdict is explained in 高级');
      assert.ok(hasText(frozenWarnings[0], 'the scope collapsed to its complete section'), 'the reason is shown');
    } else {
      assert.equal(frozenWarnings.length, 0, 'an unfrozen scope renders no frozen warning');
    }
    const mine = await openTab(page, 'mine');
    const mineWarnings = collect(mine, (node) => node.props && node.props['data-warning'] === 'mine-frozen');
    if (frozen) {
      assert.equal(mineWarnings.length, 1, '「我的 Prompt」 says the text will not take effect');
      assert.ok(hasText(mineWarnings[0], page.zh.mineFrozenWarn));
      assert.ok(hasText(mineWarnings[0], 'the scope collapsed to its complete section'), 'and gives the reason');
    } else {
      assert.equal(mineWarnings.length, 0, 'no warning when the scope is not frozen');
    }
  }
});

test('client: frozenScope "global" with a session is "unknown", never "not frozen"', async () => {
  const page = makePage({
    useSessions: sessionsHook(SESSIONS_STATE),
    responses: defaultResponses({
      [PATHS.snapshot]: {
        payload: snapshotFixture({
          frozenScope: 'global',
          frozenScopeReason: 'session "s2" has no active agent, so this verdict describes the unscoped assembly',
        }),
      },
    }),
  });
  const tree = await page.flush();
  assert.equal(markerOf(tree, 'data-frozen-scope'), 'global');
  assert.equal(markerOf(tree, 'data-frozen-state'), 'unknown');
  assert.ok(strings(tree).includes(page.zh.stFrozenUnknown), 'the unknown state is stated');
  assert.ok(!hasText(tree, page.zh.stUnfrozenSession), 'it is never presented as "not frozen"');
  // The unknown verdict explains itself in 「高级」, where the full status lives.
  const advanced = await openAdvanced(page);
  const warning = oneBy(advanced, 'data-warning', 'frozen-unknown');
  assert.ok(hasText(warning, 'has no active agent'), 'the frozenScopeReason is shown');
});

// g-052: under the unknown verdict which session is meant, in Chinese, and what
// "unknown" does *not* claim. The reason may not blame a running state: the
// session list's `running` is `agent.status === 'running'`, which is not
// `agentAvailable` — an idle session that just finished a turn has running=false
// and still has a live agent, so its frozen state is confirmable.
const UNKNOWN_ONLY_WARNINGS = ['frozen-unknown', 'frozen-unknown-probe', 'frozen-unknown-not-frozen'];
// g-052 rework: the first-screen status line (`data-region="status"`) carries its
// own two markers, so one page never holds two nodes with the same data-warning.
const STATUS_LINE_EXPLANATION = ['frozen-line-probe', 'frozen-line-not-frozen'];

test('client: the unknown frozen verdict explains itself without blaming a running state', async () => {
  const page = makePage({
    useSessions: sessionsHook(SESSIONS_STATE),
    responses: defaultResponses({
      [PATHS.snapshot]: {
        payload: snapshotFixture({
          frozenScope: 'global',
          frozenScopeReason: 'session "s2" has no active agent, so this verdict describes the unscoped assembly',
        }),
      },
    }),
  });
  await page.flush();
  const advanced = await openAdvanced(page);
  // Both new sentences are their own paragraph — not one blob, and not a <br>.
  const probe = oneBy(advanced, 'data-warning', 'frozen-unknown-probe');
  const notFrozen = oneBy(advanced, 'data-warning', 'frozen-unknown-not-frozen');
  assert.equal(probe.type, 'p', 'the probe line is its own paragraph');
  assert.equal(notFrozen.type, 'p', 'the reassurance line is its own paragraph');
  assert.ok(hasText(probe, page.zh.stFrozenUnknownProbe), 'the probe line states the copy');
  assert.ok(hasText(notFrozen, page.zh.stFrozenUnknownNotFrozen), 'the reassurance line states the copy');
  // The host's own English sentence stays where it was, above both.
  const warning = oneBy(advanced, 'data-warning', 'frozen-unknown');
  assert.ok(hasText(warning, page.zh.stFrozenUnknown), 'the unknown state is still stated first');
  assert.ok(hasText(warning, 'has no active agent'), 'and the host reason is still shown verbatim');
  const text = strings(advanced).join('\n');
  assert.ok(text.includes(page.zh.stFrozenUnknownProbe), 'the probe line reaches the page');
  assert.ok(text.includes(page.zh.stFrozenUnknownNotFrozen), 'the reassurance line reaches the page');
  assert.ok(!text.includes('未在运行'), 'the copy never blames a running state');
  assert.ok(!text.includes('未打开') && !text.includes('已结束'), 'nor "not open" / "ended"');
});

test('client: a certain frozen verdict never shows the unknown explanation lines', async () => {
  const frozenPage = makePage({
    useSessions: sessionsHook(SESSIONS_STATE),
    responses: defaultResponses({
      [PATHS.snapshot]: {
        payload: snapshotFixture({
          frozenScope: 'session',
          frozen: true,
          frozenReason: 'the scope collapsed to its complete section',
        }),
      },
    }),
  });
  await frozenPage.flush();
  const frozenAdvanced = await openAdvanced(frozenPage);
  assert.equal(markerOf(frozenAdvanced, 'data-frozen-state'), 'frozen');
  assert.equal(
    collect(
      frozenAdvanced,
      (node) => node.props && UNKNOWN_ONLY_WARNINGS.includes(node.props['data-warning']),
    ).length,
    0,
    'a frozen verdict shows none of the unknown lines',
  );
  assert.ok(!hasText(frozenAdvanced, frozenPage.zh.stFrozenUnknownProbe));
  assert.ok(!hasText(frozenAdvanced, frozenPage.zh.stFrozenUnknownNotFrozen));

  const unfrozenPage = makePage({ responses: defaultResponses() });
  const unfrozenTree = await unfrozenPage.flush();
  assert.equal(markerOf(unfrozenTree, 'data-frozen-state'), 'unfrozen');
  assert.equal(
    collect(unfrozenTree, (node) => node.props && UNKNOWN_ONLY_WARNINGS.includes(node.props['data-warning'])).length,
    0,
    'an unfrozen verdict shows none of the unknown lines either',
  );
  assert.ok(!hasText(unfrozenTree, unfrozenPage.zh.stFrozenUnknownProbe));
  assert.ok(!hasText(unfrozenTree, unfrozenPage.zh.stFrozenUnknownNotFrozen));
});

// g-052 rework: the explanation lines were first put only in `renderStatusDetail`
// (「高级」), which the reader has to switch tabs to see. The first-screen status
// line is where the verdict is actually met, so it carries them too.
test('client: the unknown frozen verdict explains itself on the first-screen status line', async () => {
  const page = makePage({
    useSessions: sessionsHook(SESSIONS_STATE),
    responses: defaultResponses({
      [PATHS.snapshot]: {
        payload: snapshotFixture({
          frozenScope: 'global',
          frozenScopeReason: 'session "s2" has no active agent, so this verdict describes the unscoped assembly',
        }),
      },
    }),
  });
  const tree = await page.flush();
  const status = oneBy(tree, 'data-region', 'status');
  const probe = oneBy(status, 'data-warning', 'frozen-line-probe');
  const notFrozen = oneBy(status, 'data-warning', 'frozen-line-not-frozen');
  assert.equal(probe.type, 'p', 'the probe line is its own paragraph on the summary');
  assert.equal(notFrozen.type, 'p', 'the reassurance line is its own paragraph on the summary');
  assert.ok(hasText(probe, page.zh.stFrozenUnknownProbe), 'the probe line states the copy');
  assert.ok(hasText(notFrozen, page.zh.stFrozenUnknownNotFrozen), 'the reassurance line states the copy');
  // The container is a wrapping flex row: without a full basis the two lines
  // would squeeze in beside the tags instead of taking a row each.
  assert.equal(probe.props.style.flexBasis, '100%', 'the probe line takes its own row');
  assert.equal(notFrozen.props.style.flexBasis, '100%', 'the reassurance line takes its own row');
  assert.ok(hasText(status, page.zh.stFrozenUnknown), 'the tag itself is still on the summary');
  // The detail block keeps its own copy of the same two sentences.
  const advanced = await openAdvanced(page);
  assert.ok(hasText(oneBy(advanced, 'data-warning', 'frozen-unknown-probe'), page.zh.stFrozenUnknownProbe));
  assert.ok(hasText(oneBy(advanced, 'data-warning', 'frozen-unknown-not-frozen'), page.zh.stFrozenUnknownNotFrozen));
});

test('client: a certain verdict carries no explanation lines on the first-screen status line', async () => {
  const frozenPage = makePage({
    useSessions: sessionsHook(SESSIONS_STATE),
    responses: defaultResponses({
      [PATHS.snapshot]: {
        payload: snapshotFixture({
          frozenScope: 'session',
          frozen: true,
          frozenReason: 'the scope collapsed to its complete section',
        }),
      },
    }),
  });
  const frozenTree = await frozenPage.flush();
  assert.equal(markerOf(frozenTree, 'data-status-frozen'), 'frozen');
  const frozenStatus = oneBy(frozenTree, 'data-region', 'status');
  assert.equal(
    collect(frozenStatus, (node) => node.props && STATUS_LINE_EXPLANATION.includes(node.props['data-warning'])).length,
    0,
    'a frozen verdict shows no explanation lines on the summary',
  );
  assert.ok(!hasText(frozenStatus, frozenPage.zh.stFrozenUnknownProbe));
  assert.ok(!hasText(frozenStatus, frozenPage.zh.stFrozenUnknownNotFrozen));

  const unfrozenPage = makePage({ responses: defaultResponses() });
  const unfrozenTree = await unfrozenPage.flush();
  assert.equal(markerOf(unfrozenTree, 'data-status-frozen'), 'unfrozen');
  const unfrozenStatus = oneBy(unfrozenTree, 'data-region', 'status');
  assert.equal(
    collect(
      unfrozenStatus,
      (node) => node.props && STATUS_LINE_EXPLANATION.includes(node.props['data-warning']),
    ).length,
    0,
    'an unfrozen verdict shows no explanation lines on the summary either',
  );
  assert.ok(!hasText(unfrozenStatus, unfrozenPage.zh.stFrozenUnknownProbe));
  assert.ok(!hasText(unfrozenStatus, unfrozenPage.zh.stFrozenUnknownNotFrozen));
});

test('client: frozenScope "global" without a session describes the global assembly', async () => {
  const page = makePage({ responses: defaultResponses() });
  const tree = await page.flush();
  assert.equal(markerOf(tree, 'data-frozen-scope'), 'global');
  assert.equal(markerOf(tree, 'data-frozen-state'), 'unfrozen');
  assert.ok(strings(tree).includes(page.zh.stUnfrozenGlobal));
  assert.ok(!strings(tree).includes(page.zh.stFrozenUnknown));
});

test('client: a non-overridable section states its verdict and its reason', async () => {
  const payload = snapshotFixture();
  payload.effective.sections[0].overridable = false;
  payload.effective.sections[0].reason = 'this scope observed the change being reverted';
  const page = makePage({ responses: defaultResponses({ [PATHS.snapshot]: { payload } }) });
  const tree = await openOverview(page);
  const row = oneBy(tree, 'data-section-row', 'harness:identity');
  assert.equal(row.props['data-overridable'], 'false');
  assert.ok(
    hasText(oneBy(tree, 'data-section-reason', 'harness:identity'), 'observed the change being reverted'),
    'the reason original text is shown',
  );
  // The overview cannot write, so the gate is *stated* rather than enforced:
  // the same `editGate` verdict that used to disable the edit button is now a
  // read-only note on the row.
  const note = oneBy(tree, 'data-warning', 'edit-disabled');
  assert.ok(hasText(note, 'observed the change being reverted'), 'the gate repeats the reason');
  assert.equal(
    collect(tree, (node) => node.type === 'button' && node.props['data-action'] === 'edit').length,
    0,
    'and there is no edit entry to disable',
  );
});

// #endregion

// #region origin labelling, filters, diff and the unresolved warning

test('client: downstream-added is labelled as another plugin, not as an override', async () => {
  const page = makePage({ responses: defaultResponses() });
  const tree = await openOverview(page);
  const row = oneBy(tree, 'data-section-row', 'companion:extra');
  assert.equal(row.props['data-origin'], 'downstream-added');
  assert.ok(strings(row).includes(page.zh.originDownstream), 'labelled as added by another plugin');
  assert.ok(strings(row).includes(page.zh.originDownstreamHint), 'and explained as normal');
  assert.equal(row.props['data-overridable'], 'true', 'it stays overridable');
  const unmatched = oneBy(tree, 'data-section-row', 'ghost:section');
  assert.equal(unmatched.props['data-origin'], 'unmatched-override');
  assert.ok(strings(unmatched).includes(page.zh.originUnmatchedHint));
});

test('client: the section view filters by layer, overridable and origin', async () => {
  const page = makePage({ responses: defaultResponses() });
  let tree = await openOverview(page);
  assert.equal(oneBy(tree, 'data-sections-total', '5').props['data-sections-shown'], '5');

  clickTab(tree, 'origin', 'downstream-added');
  tree = await page.flush();
  assert.equal(markerOf(tree, 'data-sections-shown'), '1');
  assert.ok(oneBy(tree, 'data-section-row', 'companion:extra'));

  clickTab(tree, 'origin', 'all');
  tree = await page.flush();
  clickTab(tree, 'layer', 'user');
  tree = await page.flush();
  assert.equal(markerOf(tree, 'data-sections-shown'), '2');

  clickTab(tree, 'layer', 'all');
  tree = await page.flush();
  clickTab(tree, 'overridable', 'no');
  tree = await page.flush();
  assert.equal(markerOf(tree, 'data-sections-shown'), '0');
  assert.equal(markerOf(tree, 'data-sections-total'), '5');
});

test('client: the full-text view highlights search hits and counts them', async () => {
  const page = makePage({ responses: defaultResponses() });
  let tree = await openOverview(page);
  clickTab(tree, 'view', 'full');
  tree = await page.flush();
  assert.equal(markerOf(tree, 'data-search-count'), '0');

  typeInto(tree, 'search', 'alpha');
  tree = await page.flush();
  assert.equal(markerOf(tree, 'data-search-count'), '1');
  const hits = collect(tree, (node) => node.props && node.props['data-search-hit'] === 'true');
  assert.equal(hits.length, 1, 'one highlighted fragment');
  assert.equal(hits[0].props.children, 'alpha');
  assert.equal(oneBy(tree, 'data-full-text', 'rendered').props['data-full-text'], 'rendered');
});

test('client: the full-text view can be filtered by origin (recomposed preview)', async () => {
  const page = makePage({ responses: defaultResponses() });
  let tree = await openOverview(page);
  clickTab(tree, 'view', 'full');
  tree = await page.flush();
  assert.ok(hasText(oneBy(tree, 'data-full-text', 'rendered'), 'identity base'));

  clickTab(tree, 'full-origin', 'downstream-added');
  tree = await page.flush();
  const pre = oneBy(tree, 'data-full-text', 'filtered');
  const text = strings(pre).join('');
  assert.ok(text.includes('added downstream'), 'keeps the downstream section');
  assert.ok(!text.includes('identity base'), 'drops the registered sections');
  assert.ok(strings(tree).includes(page.zh.fullFiltered), 'and says it is a preview');
});

test('client: renderedResolved false marks the text as partial and lists the variables', async () => {
  const payload = snapshotFixture({
    renderedResolved: false,
    unresolvedVariables: ['Upper', 'project:alpha'],
    rendered: 'identity base\n\n{{Upper}} {{project:alpha}}',
  });
  const page = makePage({ responses: defaultResponses({ [PATHS.snapshot]: { payload } }) });
  let tree = await openOverview(page);
  clickTab(tree, 'view', 'full');
  tree = await page.flush();
  const warning = oneBy(tree, 'data-warning', 'rendered-unresolved');
  assert.equal(warning.props['data-unresolved-variables'], 'Upper,project:alpha');
  assert.ok(strings(tree).includes(page.zh.unresolvedTitle));
  assert.ok(hasText(tree, 'Upper, project:alpha'), 'the list is rendered');
  assert.ok(strings(tree).includes(page.zh.unresolvedNote));
  assert.equal(oneBy(tree, 'data-full-text', 'rendered').props['data-rendered-resolved'], 'false');
});

test('client: a throwing unresolved reference warns that the real assembly will fail', async () => {
  const payload = snapshotFixture({
    renderedResolved: false,
    unresolvedVariables: ['model'],
    unresolvedThrowing: ['model'],
    unresolvedLiteral: ['cwd'],
    rendered: 'powered by the {{model}} model\n\ncwd is {{cwd}}',
  });
  const page = makePage({ responses: defaultResponses({ [PATHS.snapshot]: { payload } }) });
  let tree = await openOverview(page);
  clickTab(tree, 'view', 'full');
  tree = await page.flush();
  const warning = oneBy(tree, 'data-warning', 'rendered-unresolved');
  assert.equal(warning.props['data-unresolved-variables'], 'model', 'the legacy attribute still names the fault');
  assert.equal(warning.props['data-unresolved-throwing'], 'model');
  assert.equal(warning.props['data-unresolved-literal'], 'cwd');
  assert.ok(strings(tree).includes(page.zh.unresolvedTitle), 'the fault is stated as a real-assembly failure');
  assert.ok(strings(tree).includes(page.zh.unresolvedNote));
  assert.ok(
    hasText(tree, fillText(page.zh.unresolvedBody, { list: 'model' })),
    'the throwing list is the one the warning renders',
  );
  assert.ok(
    hasText(tree, fillText(page.zh.unresolvedLiteralInline, { list: 'cwd' })),
    'and the literal half is still spelled out',
  );
  // While the fault is on screen the safe half gets no card of its own: two
  // cards for one render would read as two separate problems.
  assert.equal(collect(tree, (node) => node.props && node.props['data-note'] === 'rendered-literal').length, 0);
});

test('client: a literal-only unresolved reference is presented as the real prompt, not as a fault', async () => {
  const payload = snapshotFixture({
    renderedResolved: true,
    unresolvedVariables: [],
    unresolvedThrowing: [],
    unresolvedLiteral: ['cwd'],
    rendered: 'identity base\n\ncwd is {{cwd}}',
  });
  const page = makePage({ responses: defaultResponses({ [PATHS.snapshot]: { payload } }) });
  let tree = await openOverview(page);
  clickTab(tree, 'view', 'full');
  tree = await page.flush();
  // Nothing here can take the real assembly down, so nothing is a warning.
  assert.equal(collect(tree, (node) => node.props && node.props['data-warning'] === 'rendered-unresolved').length, 0);
  const card = oneBy(tree, 'data-note', 'rendered-literal');
  assert.equal(card.props['data-unresolved-literal'], 'cwd');
  assert.ok(strings(tree).includes(page.zh.unresolvedLiteralTitle), 'the card says the preview IS the real prompt');
  assert.ok(hasText(tree, fillText(page.zh.unresolvedLiteralBody, { list: 'cwd' })));
  assert.ok(strings(tree).includes(page.zh.unresolvedLiteralNote));
  assert.equal(oneBy(tree, 'data-full-text', 'rendered').props['data-rendered-resolved'], 'true');
});

test('client: the base/effective comparison marks changed, added and removed sections', async () => {
  const page = makePage({ responses: defaultResponses() });
  let tree = await openOverview(page);
  clickTab(tree, 'view', 'full');
  tree = await page.flush();
  const diff = oneBy(tree, 'data-region', 'diff');
  // base: identity(same), alpha(changed), beta(removed)
  // effective-only: appended, downstream, unmatched  ⇒ 3 added
  assert.equal(diff.props['data-diff-total'], '6');
  assert.equal(diff.props['data-diff-changed'], '5');
  assert.equal(oneBy(tree, 'data-diff-row', 'project:beta').props['data-diff-status'], 'removed');
  assert.equal(oneBy(tree, 'data-diff-row', 'project:alpha').props['data-diff-status'], 'changed');
  assert.equal(oneBy(tree, 'data-diff-row', 'harness:identity').props['data-diff-status'], 'same');
  const detail = oneBy(tree, 'data-diff-detail', 'project:alpha');
  assert.ok(oneBy(detail, 'data-diff-line', 'base'), 'the base side of the change is marked');
  assert.ok(oneBy(detail, 'data-diff-line', 'effective'), 'the effective side of the change is marked');
});

// #endregion

// #region 「我的 Prompt」: the only write surface (g-015)

test('client: the page opens on 「我的 Prompt」 and every tab is reachable in a fixed order', async () => {
  const page = makePage({ responses: defaultResponses() });
  const tree = await page.flush();

  // The order is the product decision, so it is asserted verbatim. g-038 split
  // 「历史与备份」 into 「版本历史」 + 「备份与恢复」, in exactly this order.
  assert.deepEqual(mainTabs(tree), ['mine', 'presets', 'overview', 'history', 'backup', 'advanced']);
  assert.equal(tabList(tree).props['data-active-tab'], 'mine', 'the first tab is the default');
  // The root carries the same verdict, so a probe finds it without walking in.
  assert.equal(
    collect(tree, (node) => node.props && node.props['data-active-tab'] === 'mine').length,
    2,
    'the tab list and the root both report the active tab',
  );
  assert.equal(tabPanel(tree).props['data-tab-value'], 'mine');
  assert.equal(oneBy(tree, 'data-region', 'mine').props['data-region'], 'mine');

  // The chrome above the tabs is exactly the title, the one-line status and the
  // session selector: no panel of any tab is rendered before a tab is chosen.
  assert.equal(collect(tree, (node) => node.props && node.props['data-region'] === 'tab-panel').length, 1);
  for (const region of ['sections', 'full', 'history', 'transfer', 'backup-tab', 'overrides', 'status-detail']) {
    assert.equal(
      collect(tree, (node) => node.props && node.props['data-region'] === region).length,
      0,
      `${region} belongs to another tab and must not be rendered`,
    );
  }
});

test('client: switching a tab renders that tab and nothing else', async () => {
  const page = makePage({ responses: defaultResponses() });
  const expectations = [
    ['mine', 'mine'],
    // g-060: the sixth tab, next to 「我的 Prompt」.
    ['presets', 'presets'],
    ['overview', 'sections'],
    ['history', 'history'],
    ['backup', 'transfer'],
    ['advanced', 'overrides'],
  ];
  for (const [value, region] of expectations) {
    const tree = await openTab(page, value);
    assert.equal(tabList(tree).props['data-active-tab'], value);
    assert.equal(tabPanel(tree).props['data-tab-value'], value, 'exactly one panel, and it is this tab');
    assert.equal(oneBy(tree, 'data-region', region).props['data-region'], region, `${value} renders ${region}`);
    // No other tab's own top-level region is on screen.
    for (const [otherValue, otherRegion] of expectations) {
      if (otherValue === value) continue;
      assert.equal(
        collect(tree, (node) => node.props && node.props['data-region'] === otherRegion).length,
        0,
        `${value} must not render ${otherRegion}`,
      );
    }
  }
});

test('client: 「我的 Prompt」 saves the reserved name, and only the reserved name', async () => {
  const page = makePage({ responses: defaultResponses() });
  let tree = await page.flush();

  // The reserved section is not in the default override fixture, so the panel
  // opens in its unconfigured state rather than showing an empty box.
  assert.equal(markerOf(tree, 'data-mine-state'), 'unconfigured');
  assert.ok(strings(tree).includes(page.zh.mineUnconfigured));
  assert.equal(oneBy(tree, 'data-role', 'mine-text').props.value, '');

  typeInto(tree, 'mine-text', 'my own house rules');
  tree = await page.flush();
  assert.equal(markerOf(tree, 'data-mine-state'), 'dirty', 'an unsaved edit is stated');
  assert.ok(strings(tree).includes(page.zh.mineDirty));

  clickButton(tree, { 'data-action': 'mine-save' });
  tree = await page.flush();

  const put = page.router.calls.filter((call) => call.init && call.init.method === 'PUT');
  assert.equal(put.length, 1, 'exactly one write');
  // The URL is the frozen route; the *body* is what the write face is.
  assert.equal(put[0].url, PATHS.overrides);
  const body = JSON.parse(put[0].init.body);
  assert.equal(body.layer, 'user');
  assert.equal(body.session, undefined, 'the global view sends no session');
  // The name is compared with the HOST constant, not with a literal here: the
  // client hardcodes it because a browser module cannot import host code, and
  // this is the assertion that keeps the two copies from drifting.
  assert.equal(body.section.name, CUSTOM_SECTION_NAME, 'the reserved name, verbatim');
  assert.equal(body.section.name, 'prompt-setting:custom-prompt');
  assert.equal(body.section.action, 'replace', 'the only action the write face accepts');
  assert.equal(body.section.text, 'my own house rules', 'the text is sent exactly as typed');
  assert.equal(markerOf(tree, 'data-mine-state'), 'saved');
  assert.ok(strings(tree).includes(fillText(page.zh.mineSaved, { layer: page.zh.ovUser })));
});

test('client: a save that the host refuses is reported, never shown as saved', async () => {
  const page = makePage({
    responses: defaultResponses({
      [PATHS.overrides]: (url, init) =>
        init && init.method === 'PUT'
          ? { status: 403, payload: { ok: false, code: 'write-locked', message: 'only the reserved section may be written' } }
          : { payload: overridesFixture() },
    }),
  });
  let tree = await page.flush();
  typeInto(tree, 'mine-text', 'nope');
  tree = await page.flush();
  clickButton(tree, { 'data-action': 'mine-save' });
  tree = await page.flush();
  assert.equal(markerOf(tree, 'data-mine-state'), 'error');
  assert.ok(strings(tree).includes(page.zh['error.write-locked']), 'the mapped copy is shown');
  assert.equal(
    oneBy(tree, 'data-mine-error', 'true').props['data-mine-error'],
    'true',
    'the failure keeps the full error card',
  );
  assert.ok(hasText(oneBy(tree, 'data-mine-error', 'true'), 'only the reserved section may be written'), 'the host message survives');
  assert.equal(markerOf(oneBy(tree, 'data-mine-error', 'true'), 'data-error-code'), 'write-locked');
  assert.ok(strings(tree).includes(page.zh.mineFailed));
});

test('client: 「恢复默认」 confirms first, then deletes by the reserved name', async () => {
  const page = makePage({
    responses: defaultResponses({
      [PATHS.overrides]: {
        payload: layeredOverrides([{ name: CUSTOM_SECTION_NAME, action: 'replace', text: 'stored text' }]),
      },
    }),
  });
  let tree = await page.flush();
  // The stored value is what the panel shows, read from the merged override list.
  assert.equal(oneBy(tree, 'data-role', 'mine-text').props.value, 'stored text');
  assert.equal(markerOf(tree, 'data-mine-state'), 'idle');
  assert.ok(strings(tree).includes(fillText(page.zh.mineLoaded, { layer: page.zh.ovUser })));

  clickButton(tree, { 'data-action': 'mine-reset' });
  tree = await page.flush();
  const confirm = oneBy(tree, 'data-region', 'confirm');
  assert.equal(confirm.props['data-confirm-kind'], 'mine-reset', 'the destructive action confirms first');
  // The confirmation is a viewport-anchored modal, not an inline card in the
  // page flow. Triggered from the bottom of a long panel, an inline card landed
  // *above* the trigger (off-screen on a scrolled page, which reads as "nothing
  // happened") and pushed the panel down as it appeared; fixed + centered keeps
  // it where the click happened.
  const overlay = oneBy(tree, 'data-region', 'confirm-overlay');
  assert.equal(overlay.props.style.position, 'fixed', 'the overlay is anchored to the viewport');
  assert.equal(overlay.props.style.top, 0);
  assert.equal(overlay.props.style.left, 0);
  assert.equal(overlay.props.style.alignItems, 'center', 'and centers its card vertically');
  assert.equal(overlay.props.style.justifyContent, 'center', 'and horizontally');
  assert.equal(collect(overlay, (node) => node === confirm).length, 1, 'the card sits inside the overlay');
  assert.equal(confirm.props.role, 'dialog');
  assert.equal(confirm.props['aria-modal'], 'true');
  assert.equal(
    collect(oneBy(tree, 'data-region', 'panel'), (node) => node.props && node.props['data-region'] === 'confirm').length,
    0,
    'no confirmation is rendered inside the panel (it is out of the page flow)',
  );
  assert.equal(
    writeCalls(page).length,
    0,
    'no request is sent before confirm-yes',
  );

  // The dialog's typography: the lead sentence and its explanation are two
  // levels, the "cannot be undone" warning is its own structural strip, and the
  // actions are separated from the copy — instead of one uniform 6px gap and
  // two identically styled sentences.
  const bodyBlock = oneBy(tree, 'data-role', 'confirm-body');
  const bodyLines = (bodyBlock.props.children || []).filter(Boolean);
  assert.equal(bodyLines.length, 2, 'the lead sentence and the explanation');
  assert.equal(bodyBlock.props.style.gap, 4, 'the two sentences form one group');
  assert.equal(bodyLines[0].props.style.fontWeight, 500, 'the lead sentence is emphasised');
  assert.equal(bodyLines[0].props.style.lineHeight, 1.6, 'wrapped copy states its own line height');
  assert.notEqual(
    bodyLines[0].props.style.color,
    bodyLines[1].props.style.color,
    'the explanation sits at a lower level than the lead',
  );
  const irreversible = oneBy(tree, 'data-role', 'confirm-irreversible');
  assert.ok(String(irreversible.props.style.borderLeft).includes('3px'), 'the warning is a structural strip');
  assert.equal(irreversible.props.style.fontSize, 12, 'and does not compete with the copy');
  const actions = oneBy(tree, 'data-role', 'confirm-actions');
  assert.ok(String(actions.props.style.borderTop).startsWith('1px solid'), 'the actions are cut off from the copy');
  // The warning is stated exactly once: the sentences no longer repeat it.
  const irreversibleWord = page.zh.resetIrreversible.replace(/[。.]$/, '');
  assert.equal(
    strings(confirm).filter((text) => String(text).includes(irreversibleWord)).length,
    1,
    'the irreversible warning is stated once, not twice',
  );

  clickButton(confirm, { 'data-action': 'confirm-yes' });
  tree = await page.flush();
  const deletes = writeCalls(page).filter((call) => call.init.method === 'DELETE');
  assert.equal(deletes.length, 1);
  assert.equal(
    deletes[0].url,
    `${PATHS.overrides}?layer=user&name=${encodeURIComponent(CUSTOM_SECTION_NAME)}`,
    'the delete names the reserved section, and nothing else',
  );
  assert.ok(strings(tree).includes(fillText(page.zh.deletedNotice, { layer: page.zh.ovUser })));
});

test('client: 「我的 Prompt」 refuses a workspace write without a session, locally', async () => {
  const page = makePage({ responses: defaultResponses() });
  let tree = await page.flush();
  clickTab(tree, 'mine-layer', 'workspace');
  tree = await page.flush();
  assert.equal(oneBy(tree, 'data-role', 'mine-text').props['data-role'], 'mine-text');
  assert.ok(oneBy(tree, 'data-warning', 'mine-workspace-disabled'), 'the disabled workspace layer is stated');
  clickButton(tree, { 'data-action': 'mine-save' });
  tree = await page.flush();
  assert.equal(writeCalls(page).length, 0, 'no write without a resolvable workspace layer');
  assert.equal(markerOf(tree, 'data-mine-state'), 'error');
  assert.ok(strings(tree).includes(page.zh['error.workspace-unresolved']), 'the mapped copy is shown');
});

test('client: a workspace save carries the session and the reserved name', async () => {
  const page = makePage({ useSessions: sessionsHook(SESSIONS_STATE), responses: defaultResponses() });
  let tree = await page.flush();
  clickTab(tree, 'mine-layer', 'workspace');
  tree = await page.flush();
  typeInto(tree, 'mine-text', 'per-session text');
  tree = await page.flush();
  clickButton(tree, { 'data-action': 'mine-save' });
  tree = await page.flush();
  const put = page.router.calls.filter((call) => call.init && call.init.method === 'PUT');
  assert.equal(put.length, 1);
  const body = JSON.parse(put[0].init.body);
  assert.equal(body.layer, 'workspace');
  assert.equal(body.session, 's2', 'the selected session travels with the write');
  assert.equal(body.section.name, CUSTOM_SECTION_NAME);
  assert.equal(body.section.action, 'replace');
  assert.equal(body.section.text, 'per-session text');
});

test('client: a saved 「我的 Prompt」 is re-read from the changed override list', async () => {
  const page = makePage({ responses: defaultResponses() });
  let tree = await page.flush();
  typeInto(tree, 'mine-text', 'identity rewritten');
  tree = await page.flush();
  // The host answers the next read with the stored entry: the panel must show
  // what is configured, not what this render happened to hold. The workspace
  // layer holds a same-named entry too (g-054), which must not hide the user
  // layer's text.
  page.router.set(PATHS.overrides, {
    payload: layeredOverrides(
      [{ name: CUSTOM_SECTION_NAME, action: 'replace', text: 'identity rewritten' }],
      [{ name: CUSTOM_SECTION_NAME, action: 'replace', text: 'WS MINE' }],
    ),
  });
  clickButton(tree, { 'data-action': 'mine-save' });
  tree = await page.flush();
  assert.equal(oneBy(tree, 'data-role', 'mine-text').props.value, 'identity rewritten');
  assert.equal(markerOf(tree, 'data-mine-state'), 'saved');
});

// #region g-021: a frozen scope is a block, not a footnote (方案 A)

test('client: a frozen 「我的 Prompt」 is structurally distinct, and says what to do', async () => {
  const frozenReason = 'the scope collapsed to its complete section';
  const frozenPage = makePage({
    responses: defaultResponses({
      [PATHS.snapshot]: { payload: snapshotFixture({ frozenScope: 'session', frozen: true, frozenReason }) },
    }),
  });
  const frozenTree = await frozenPage.flush();

  // The frozen state is machine-readable on its own: no copy has to be read to
  // tell the two panels apart.
  const block = oneBy(frozenTree, 'data-warning', 'mine-frozen');
  assert.equal(block.props['data-mine-frozen'], 'true', 'the block carries its own boolean marker');
  assert.equal(block.props['data-mine-frozen-certainty'], 'certain', 'and says how sure it is');
  assert.equal(markerOf(frozenTree, 'data-mine-effect'), 'none', 'and the state line says the write has no effect');
  assert.equal(
    collect(frozenTree, (node) => node.props && node.props['data-mine-frozen'] === 'true').length,
    1,
    'exactly one blocking block',
  );

  // The three statements the brief requires: where the text goes, that it does
  // not take effect here, and what the user can do about it.
  const body = oneBy(frozenTree, 'data-mine-frozen-body', 'true');
  assert.ok(
    hasText(body, fillText(frozenPage.zh.mineFrozenBody, { layer: frozenPage.zh.ovUser })),
    'the body says the text is stored in the layer config',
  );
  assert.ok(hasText(body, 'complete'), 'and names the complete section as the cause');
  const fix = oneBy(frozenTree, 'data-mine-frozen-fix', 'true');
  assert.ok(hasText(fix, frozenPage.zh.mineFrozenHowTo), 'the fix is the panel copy, not a paraphrase');
  assert.ok(hasText(fix, 'preset'), 'and it names the actionable lever');
  assert.ok(hasText(block, frozenReason), 'the reason still travels with the block');

  // 方案 A: the write stays open. A frozen scope blocks the effect, not the
  // configuration, so the button must not be disabled.
  assert.equal(oneBy(frozenTree, 'data-action', 'mine-save').props.disabled, false, 'the write is not disabled');

  // The unfrozen control: same panel, opposite markers, no warning at all.
  const livePage = makePage({ responses: defaultResponses() });
  const liveTree = await livePage.flush();
  assert.equal(markerOf(liveTree, 'data-mine-effect'), 'next-turn');
  assert.equal(collect(liveTree, (node) => node.props && node.props['data-warning'] === 'mine-frozen').length, 0);
  assert.equal(collect(liveTree, (node) => node.props && node.props['data-mine-frozen'] === 'true').length, 0);
  assert.equal(oneBy(liveTree, 'data-action', 'mine-save').props.disabled, false);
});

test('client: saving in a frozen scope never reads as bare success', async () => {
  const page = makePage({
    responses: defaultResponses({
      [PATHS.snapshot]: {
        payload: snapshotFixture({
          frozenScope: 'session',
          frozen: true,
          frozenReason: 'the scope collapsed to its complete section',
        }),
      },
    }),
  });
  let tree = await page.flush();
  typeInto(tree, 'mine-text', 'frozen text');
  tree = await page.flush();
  clickButton(tree, { 'data-action': 'mine-save' });
  tree = await page.flush();

  // The write really happened — that is the whole point of 方案 A.
  const put = page.router.calls.filter((call) => call.init && call.init.method === 'PUT');
  assert.equal(put.length, 1, 'a frozen scope still writes to the layer config');
  assert.equal(JSON.parse(put[0].init.body).section.text, 'frozen text');

  // …and neither success surface may stand alone.
  assert.equal(markerOf(tree, 'data-mine-state'), 'saved');
  assert.equal(markerOf(tree, 'data-mine-effect'), 'none');
  assert.ok(strings(tree).includes(fillText(page.zh.mineSavedFrozen, { layer: page.zh.ovUser })), 'the state line is conditional');
  assert.ok(strings(tree).includes(fillText(page.zh.savedNoticeFrozen, { layer: page.zh.ovUser })), 'and so is the banner');
  const bareSaved = fillText(page.zh.mineSaved, { layer: page.zh.ovUser });
  const bareNotice = fillText(page.zh.savedNotice, { layer: page.zh.ovUser });
  assert.ok(
    !strings(tree).some((text) => text.includes(bareSaved) || text.includes(bareNotice)),
    'the unconditional saved copy appears nowhere while the scope is frozen',
  );
});

test('client: a frozen scope never eats the typed text', async () => {
  const page = makePage({
    responses: defaultResponses({
      [PATHS.snapshot]: {
        payload: snapshotFixture({
          frozenScope: 'session',
          frozen: true,
          frozenReason: 'the scope collapsed to its complete section',
        }),
      },
    }),
  });
  let tree = await page.flush();
  typeInto(tree, 'mine-text', 'draft under a frozen scope');
  tree = await page.flush();
  assert.equal(oneBy(tree, 'data-role', 'mine-text').props.value, 'draft under a frozen scope');

  // Away to another tab and back: the draft survives the freeze.
  clickAnyTab(tree, 'overview');
  tree = await page.flush();
  clickAnyTab(tree, 'mine');
  tree = await page.flush();
  assert.equal(oneBy(tree, 'data-role', 'mine-text').props.value, 'draft under a frozen scope');
  assert.equal(markerOf(tree, 'data-mine-effect'), 'none', 'still frozen');

  // Away to the other layer and back: still the user layer's own draft.
  clickTab(tree, 'mine-layer', 'workspace');
  tree = await page.flush();
  clickTab(tree, 'mine-layer', 'user');
  tree = await page.flush();
  assert.equal(oneBy(tree, 'data-role', 'mine-text').props.value, 'draft under a frozen scope');

  // Unfreeze: the text is still there, and now it saves under the plain copy.
  page.router.set(PATHS.snapshot, { payload: snapshotFixture({ frozenScope: 'session', frozen: false }) });
  clickAnyTab(tree, 'overview');
  tree = await page.flush();
  clickAnyTab(tree, 'mine');
  tree = await page.flush();
  assert.equal(markerOf(tree, 'data-mine-effect'), 'next-turn', 'the freeze is gone');
  assert.equal(oneBy(tree, 'data-role', 'mine-text').props.value, 'draft under a frozen scope');
  clickButton(tree, { 'data-action': 'mine-save' });
  tree = await page.flush();
  assert.ok(
    strings(tree).includes(fillText(page.zh.mineSaved, { layer: page.zh.ovUser })),
    'the unconditional copy is back once the scope is not frozen',
  );
  const put = page.router.calls.filter((call) => call.init && call.init.method === 'PUT');
  assert.equal(put.length, 1);
  assert.equal(JSON.parse(put[0].init.body).section.text, 'draft under a frozen scope');
});

test('client: the global-freeze-with-a-session case stays "unknown" in the panel too', async () => {
  // CONTRACT.md §2.4/§7.2: a global freeze plus a selected session is *unknown*,
  // never "not frozen" — and, just as important, never "this session is frozen".
  // The panel keeps warning (the write may well be discarded), but it says so
  // with its own copy and its own markers.
  const scopeReason = 'session "s2" has no active agent, so this verdict describes the unscoped assembly';
  const page = makePage({
    useSessions: sessionsHook(SESSIONS_STATE),
    responses: defaultResponses({
      [PATHS.snapshot]: {
        payload: snapshotFixture({ frozenScope: 'global', frozen: true, frozenScopeReason: scopeReason }),
      },
    }),
  });
  let tree = await page.flush();
  assert.equal(markerOf(tree, 'data-frozen-state'), 'unknown', 'the page verdict is still unknown');

  const block = oneBy(tree, 'data-warning', 'mine-frozen');
  assert.equal(block.props['data-mine-frozen'], 'true');
  assert.equal(block.props['data-mine-frozen-certainty'], 'unknown', 'the panel claims no certainty it does not have');
  assert.equal(markerOf(tree, 'data-mine-effect'), 'unknown', 'and the effect is unknown, not none');
  const body = oneBy(tree, 'data-mine-frozen-body', 'true');
  assert.ok(
    hasText(body, fillText(page.zh.mineFrozenUnknownBody, { layer: page.zh.ovUser })),
    'the unknown wording is its own copy',
  );
  assert.ok(
    !hasText(body, fillText(page.zh.mineFrozenBody, { layer: page.zh.ovUser })),
    'and never the certain-freeze wording',
  );
  assert.ok(hasText(block, scopeReason), 'the scope reason travels with the block');

  // Saving here is still conditional, never bare success.
  typeInto(tree, 'mine-text', 'text under an unknown freeze');
  tree = await page.flush();
  clickButton(tree, { 'data-action': 'mine-save' });
  tree = await page.flush();
  assert.equal(markerOf(tree, 'data-mine-state'), 'saved');
  assert.equal(markerOf(tree, 'data-mine-effect'), 'unknown');
  assert.ok(strings(tree).includes(fillText(page.zh.mineSavedUnknown, { layer: page.zh.ovUser })));
  assert.ok(strings(tree).includes(fillText(page.zh.savedNoticeUnknown, { layer: page.zh.ovUser })));
  assert.ok(
    !strings(tree).some((text) => text.includes(fillText(page.zh.mineSaved, { layer: page.zh.ovUser }))),
    'the unconditional saved copy is still withheld',
  );

  // g-052 review fix: the frozen copy may not fall back to the bare 「本会话」.
  // The old wording mixed 「选中的会话」 and 「本会话」 inside a single sentence,
  // so the panel had two names for one session.
  const panel = oneBy(tree, 'data-region', 'mine');
  const panelText = strings(panel).join('\n');
  assert.ok(!panelText.includes('本会话'), 'no frozen copy in the panel falls back to 「本会话」');
  assert.ok(panelText.includes('所选会话'), 'the panel names the session it means');
});

test('client: the unknown panel says "the selected session" in English too (g-052 review fix)', async () => {
  const page = enPage({
    useSessions: sessionsHook(SESSIONS_STATE),
    responses: defaultResponses({
      [PATHS.snapshot]: {
        payload: snapshotFixture({
          frozenScope: 'global',
          frozen: true,
          frozenScopeReason: 'session "s2" has no active agent, so this verdict describes the unscoped assembly',
        }),
      },
    }),
  });
  const tree = await page.flush();
  assert.equal(markerOf(tree, 'data-frozen-state'), 'unknown');
  assert.equal(markerOf(tree, 'data-mine-effect'), 'unknown');
  const panel = oneBy(tree, 'data-region', 'mine');
  const panelText = strings(panel).join('\n');
  assert.ok(!panelText.includes('this session'), 'the panel never points at a session by that name');
  assert.ok(panelText.includes('the selected session'), 'and it does name the session it means');
  assert.ok(
    hasText(panel, fillText(page.text.mineFrozenUnknownBody, { layer: page.text.ovUser })),
    'the unknown body is the rewritten copy',
  );
});

// #region issue #1: the reserved entry's `applied: false` is not a freeze signal

/**
 * The reserved section as a real host reports it. `index` and `text` vary with
 * the assembly; the fields that matter here are the two the panel used to
 * over-read — `applied: false` with `reason: null` (§15.3: a section with no
 * override) or with a non-frozen failure reason.
 */
function reservedEffectiveEntry(over = {}) {
  return {
    name: CUSTOM_SECTION_NAME,
    index: 4,
    text: '',
    applied: false,
    overridable: true,
    reason: null,
    overrideLayer: null,
    action: null,
    origin: 'registered',
    ...over,
  };
}

test('client: an unconfigured install renders no frozen block (issue #1)', async () => {
  // The host registers the reserved section in every assembly, so a freshly
  // installed plugin already sees it in `effective.sections` — with
  // `applied: false` and `reason: null`, which is "no override applies", not a
  // freeze. The status card and `?session=` both said "not frozen"; the panel
  // used to contradict them on first open.
  const page = makePage({
    responses: defaultResponses({
      [PATHS.snapshot]: {
        payload: snapshotFixture({
          frozenScope: 'session',
          frozen: false,
          effective: { sections: [...snapshotFixture().effective.sections, reservedEffectiveEntry()] },
        }),
      },
    }),
  });
  const tree = await page.flush();
  assert.equal(
    collect(tree, (node) => node.props && node.props['data-warning'] === 'mine-frozen').length,
    0,
    'an unconfigured scope renders no mine-frozen block',
  );
  assert.equal(
    collect(tree, (node) => node.props && node.props['data-mine-frozen'] === 'true').length,
    0,
    'and none of the block markers',
  );
  assert.equal(markerOf(tree, 'data-mine-effect'), 'next-turn', 'the write still takes effect next turn');
  assert.equal(markerOf(tree, 'data-mine-state'), 'unconfigured', 'the panel says "unconfigured", not "frozen"');
  assert.ok(strings(tree).includes(page.zh.mineUnconfigured));
});

test('client: a non-frozen override failure is not reported as a freeze (issue #1)', async () => {
  // §15.4's failures that are *not* a freeze carry `applied: false` too — a
  // `replace` that did not stick, a `hide` that did not stick, an entry the
  // pipeline dropped. Calling any of them "this scope is frozen" would send the
  // reader to the wrong fix (switching agent preset).
  const page = makePage({
    responses: defaultResponses({
      [PATHS.snapshot]: {
        payload: snapshotFixture({
          frozenScope: 'session',
          frozen: false,
          effective: {
            sections: [
              ...snapshotFixture().effective.sections,
              reservedEffectiveEntry({
                reason: 'the section text differs from both the registered text and the requested text',
              }),
            ],
          },
        }),
      },
    }),
  });
  const tree = await page.flush();
  assert.equal(markerOf(tree, 'data-frozen-state'), 'unfrozen', 'the host verdict is the premise of this case');
  assert.equal(
    collect(tree, (node) => node.props && node.props['data-warning'] === 'mine-frozen').length,
    0,
    'a non-frozen reason is not a freeze',
  );
  assert.equal(markerOf(tree, 'data-mine-effect'), 'next-turn');
});

test('client: the reserved entry never upgrades an unknown scope to a certain freeze (issue #1)', async () => {
  // `frozenScope: "global"` + a selected session is *unknown* (§2.4/§7.2). The
  // reserved entry's reason comes from the same global probe, so it must not be
  // read as proof that *this session* is frozen.
  const scopeReason = 'session "s2" has no active agent, so this verdict describes the unscoped assembly';
  const globalReason =
    "this plugin's appended probe section was removed after the waterfall, so the assembled sections are not the ones this plugin returned";
  const page = makePage({
    useSessions: sessionsHook(SESSIONS_STATE),
    responses: defaultResponses({
      [PATHS.snapshot]: {
        payload: snapshotFixture({
          frozenScope: 'global',
          frozen: true,
          frozenScopeReason: scopeReason,
          frozenReason: globalReason,
          effective: { sections: [...snapshotFixture().effective.sections, reservedEffectiveEntry({ reason: globalReason })] },
        }),
      },
    }),
  });
  const tree = await page.flush();
  const block = oneBy(tree, 'data-warning', 'mine-frozen');
  assert.equal(
    block.props['data-mine-frozen-certainty'],
    'unknown',
    'the panel may not claim a certainty the snapshot does not have',
  );
  assert.equal(markerOf(tree, 'data-mine-effect'), 'unknown');
  assert.ok(hasText(block, scopeReason), 'the scope reason is still shown');
});

// #endregion

// #endregion

// #region 「提示词总览」 is read-only, and the legacy list says its pieces

test('client: 「提示词总览」 renders no write entry at all', async () => {
  const page = makePage({ responses: defaultResponses() });
  // Both inner views, both renderer branches: an editor path that only appears
  // for one of them would still be an editor path.
  for (const primitives of ['throw', 'ok']) {
    const each = makePage({ primitives, responses: defaultResponses() });
    for (const view of ['sections', 'full']) {
      let tree = await openTab(each, 'overview');
      if (view === 'full') {
        clickAnyTab(tree, 'full');
        tree = await each.flush();
      }
      assert.equal(
        collect(tree, (node) => node.props && node.props['data-region'] === 'editor').length,
        0,
        `no editor node (${primitives}/${view})`,
      );
      const writeActions = collect(
        tree,
        (node) =>
          node.props &&
          ['edit', 'append-new', 'delete', 'save', 'cancel', 'undo', 'reset-section'].includes(node.props['data-action']),
      ).map((node) => node.props['data-action']);
      assert.deepEqual(writeActions, [], `no write action (${primitives}/${view})`);
      // The read-only controls the tab promises are still there.
      assert.ok(oneBy(tree, 'data-action', 'copy'), `copy is offered (${primitives}/${view})`);
      if (view === 'sections') assert.equal(editSwitches(tree).length, 0, 'and no 「编辑」 switch either');
    }
  }
});

test('client: 「提示词总览」 owns no copy of the reserved section', async () => {
  const page = makePage({
    responses: defaultResponses({
      [PATHS.snapshot]: {
        payload: snapshotFixture({
          effective: {
            sections: [
              ...snapshotFixture().effective.sections,
              {
                name: CUSTOM_SECTION_NAME,
                index: 5,
                text: 'my own house rules',
                applied: true,
                overridable: true,
                reason: null,
                overrideLayer: 'user',
                action: 'replace',
                origin: 'registered',
              },
            ],
          },
        }),
      },
    }),
  });
  const tree = await openOverview(page);
  // The reserved section belongs to 「我的 Prompt」; the overview says so instead
  // of rendering the same text twice on one page.
  assert.equal(
    collect(tree, (node) => node.props && node.props['data-section-row'] === CUSTOM_SECTION_NAME).length,
    0,
    'the reserved row is not repeated',
  );
  assert.equal(oneBy(tree, 'data-note', 'reserved-own-tab').props['data-note'], 'reserved-own-tab');
  assert.equal(markerOf(tree, 'data-sections-total'), '5', 'only the other sections are counted');
});

test('client: the segment list states 已覆盖 / 已隐藏 / 追加 from the applied action', async () => {
  const payload = snapshotFixture();
  payload.effective.sections[1].action = 'replace'; // project:alpha
  payload.effective.sections[2].action = 'append'; // extra:appended
  payload.effective.sections[3].action = 'hide'; // companion:extra
  const page = makePage({ responses: defaultResponses({ [PATHS.snapshot]: { payload } }) });
  const tree = await openOverview(page);
  assert.ok(strings(oneBy(tree, 'data-section-row', 'project:alpha')).includes(page.zh.ovEffective));
  assert.ok(strings(oneBy(tree, 'data-section-row', 'extra:appended')).includes(page.zh.stAppended));
  assert.ok(strings(oneBy(tree, 'data-section-row', 'companion:extra')).includes(page.zh.stHidden));
  // Untouched rows claim no such state.
  assert.ok(!strings(oneBy(tree, 'data-section-row', 'harness:identity')).includes(page.zh.stHidden));
});

// #endregion

test('client: 「提示词总览」 proves why an override did not take effect', async () => {
  const payload = snapshotFixture();
  // A registered section whose append override the Host skipped: `applied:false`
  // with the Host's observation as the reason.
  payload.effective.sections[0].applied = false;
  payload.effective.sections[0].overridable = false;
  payload.effective.sections[0].overrideLayer = 'user';
  payload.effective.sections[0].action = 'append';
  payload.effective.sections[0].reason = 'the appended text was replaced further down the assembly pipeline';
  const page = makePage({ responses: defaultResponses({ [PATHS.snapshot]: { payload } }) });
  const tree = await openOverview(page);
  const line = oneBy(tree, 'data-section-ineffective', 'name-already-present');
  assert.ok(hasText(line, page.zh.blockAppendExisting), 'the real cause is named');
  assert.ok(strings(line).some((text) => text.includes(page.zh.ovFixHint)), 'and a fix is offered');
  assert.ok(hasText(tree, 'the appended text was replaced further down'), 'the host reason is still visible');
});

test('client: the legacy override list shows an ineffective entry with cause and fix', async () => {
  const payload = snapshotFixture();
  payload.effective.sections[0].applied = false;
  payload.effective.sections[0].overrideLayer = 'user';
  payload.effective.sections[0].action = 'append';
  payload.effective.sections[0].reason = 'the appended text was replaced further down the assembly pipeline';
  const page = makePage({
    responses: defaultResponses({
      [PATHS.snapshot]: { payload },
      [PATHS.overrides]: {
        payload: overridesFixture({
          merged: {
            overrides: [
              { name: 'harness:identity', action: 'append', text: 'ui-e2e', layer: 'user' },
              { name: 'project:alpha', action: 'replace', text: 'alpha overridden', layer: 'user' },
            ],
          },
        }),
      },
    }),
  });
  const tree = await openAdvanced(page);
  const bad = oneBy(tree, 'data-override-row', 'harness:identity');
  assert.equal(bad.props['data-override-applied'], 'false', 'ineffective is explicit');
  const reason = oneBy(tree, 'data-override-reason', 'harness:identity');
  assert.ok(hasText(reason, page.zh.blockAppendExisting), 'cause shown');
  assert.ok(hasText(bad, 'the appended text was replaced further down'), 'host reason shown too');
  assert.ok(hasText(bad, page.zh.ovFixHint), 'fix hint shown');
  assert.equal(oneBy(tree, 'data-override-row', 'project:alpha').props['data-override-applied'], 'true');
});

// #endregion

test('client: the legacy override list is read-only, and names what it holds', async () => {
  const page = makePage({
    responses: defaultResponses({
      [PATHS.overrides]: {
        payload: overridesFixture({
          merged: {
            overrides: [
              { name: 'project:alpha', action: 'replace', text: 'alpha overridden', layer: 'user' },
              { name: 'extra:appended', action: 'append', text: 'appended text', layer: 'workspace' },
              { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'mine', layer: 'user' },
            ],
          },
        }),
      },
    }),
  });
  const tree = await openAdvanced(page);
  assert.equal(oneBy(tree, 'data-overrides-total', '3').props['data-overrides-total'], '3');
  const first = oneBy(tree, 'data-override-row', 'project:alpha');
  assert.equal(first.props['data-override-layer'], 'user');
  assert.equal(first.props['data-override-action'], 'replace');
  assert.equal(first.props['data-override-reserved'], 'false');
  assert.equal(oneBy(tree, 'data-override-row', 'extra:appended').props['data-override-layer'], 'workspace');
  assert.equal(
    oneBy(tree, 'data-override-row', CUSTOM_SECTION_NAME).props['data-override-reserved'],
    'true',
    '「我的 Prompt」 is marked as the reserved entry',
  );
  // Read-only by construction: the Revision 6 per-entry write controls are gone.
  const writeActions = collect(
    tree,
    (node) => node.props && ['undo', 'reset-section', 'edit', 'delete'].includes(node.props['data-action']),
  );
  assert.deepEqual(writeActions, [], 'the legacy list offers no per-entry write');
  assert.equal(writeCalls(page).length, 0, 'and has not written anything');
});

test('client: 「高级」 carries the full status the top line compresses', async () => {
  const oracle = independentBuildFingerprint(clientSource);
  const page = makePage({
    responses: defaultResponses({ [PATHS.ping]: pingResponse(buildFixture(oracle.hash, oracle.size)) }),
  });
  const top = await page.flush();
  // One line: the verdicts, not the explanation.
  assert.equal(oneBy(top, 'data-region', 'status').props['data-status-mount'], 'true');
  assert.equal(oneBy(top, 'data-region', 'status').props['data-status-frozen'], 'unfrozen');
  assert.equal(oneBy(top, 'data-region', 'status').props['data-status-build'], 'true');
  assert.equal(collect(top, (node) => node.props && node.props['data-region'] === 'build').length, 0);

  const tree = await openAdvanced(page);
  const detail = oneBy(tree, 'data-region', 'status-detail');
  assert.equal(detail.props['data-region'], 'status-detail');
  assert.equal(oneBy(detail, 'data-region', 'build').props['data-region'], 'build');
  // Revision 18: rendered in the reader's zone, with the zone named, and the
  // stored UTC value one hover away rather than echoed as the visible text.
  assert.ok(
    hasText(detail, localStampOf('2024-01-01T00:00:00.000Z')),
    "the generation timestamp is shown in the reader's zone",
  );
  assert.equal(hasText(detail, '2024-01-01T00:00:00.000Z'), false, 'the stored UTC string is not echoed');
  assert.ok(
    collect(detail, (node) => node.props && node.props.title === '2024-01-01T00:00:00.000Z').length === 1,
    'and stays reachable as the node title',
  );
  assert.ok(hasText(detail, page.zh.stUserLayer), 'both layers are named');
  // The renderer self-check lives here too (it is diagnostics, not navigation).
  assert.ok(hasText(oneBy(tree, 'data-region', 'renderer-info'), page.zh.rendererFallback));
  assert.ok(hasText(tree, 'Cannot find module'), 'the unavailable primitives reason is surfaced');
});

// #endregion

// #region locale-seat degradation (blocker: a render-time throw would blank the panel)

test('client: the inject face never throws, whatever ctx.locale exposes', () => {
  for (const shape of LOCALE_SHAPES) {
    const { module } = loadClient('throw');
    const { registrations } = mountClient(module, shape);
    const face = registrations[0].options.inject();
    assert.doesNotThrow(() => face.subscribeLocale(() => {}), `subscribeLocale must not throw (${shape})`);
    const unsubscribe = face.subscribeLocale(() => {});
    assert.equal(typeof unsubscribe, 'function', `unsubscribe must be a function (${shape})`);
    let revision;
    assert.doesNotThrow(() => {
      revision = face.getLocaleRevision();
    }, `getLocaleRevision must not throw (${shape})`);
    assert.equal(typeof revision, 'number', `revision must be a number (${shape})`);
  }
});

test('client: a degraded locale seat still renders the page, never a blank', async () => {
  for (const shape of LOCALE_SHAPES) {
    const page = makePage({ localeShape: shape, responses: defaultResponses() });
    const tree = await page.flush();
    assert.equal(rendererOf(tree), 'fallback', `still renders the page (${shape})`);
    assert.equal(markerOf(tree, 'data-render-state'), 'ok', `page rendered, not the failure card (${shape})`);
  }
});

test('client: a missing locale seat entirely still renders the page', async () => {
  const page = makePage({ localeShape: 'bare', responses: defaultResponses() });
  delete page.props.t;
  const tree = await page.flush();
  assert.equal(markerOf(tree, 'data-render-state'), 'ok');
});

test('client: a throw while building the tree renders a failure card, not a blank', () => {
  const { module, runtime } = loadClient('throw');
  const { registrations } = mountClient(module);
  const props = {
    // A translator that explodes: the worst case for the page's own copy.
    t: () => {
      throw new Error('translator exploded');
    },
    ...registrations[0].options.inject(),
  };
  let tree = null;
  assert.doesNotThrow(() => {
    tree = expandTree(runtime.render(registrations[0].component, props).tree);
  });
  assert.equal(rendererOf(tree), 'fallback');
  assert.equal(markerOf(tree, 'data-render-state'), 'error');
  // g-029: a root container always carries the version marker, in this state
  // too — nothing could have answered, so the honest value is `unknown`.
  assert.equal(markerOf(tree, 'data-plugin-version'), 'unknown', 'the failure card carries the marker');
  assert.ok(hasText(tree, 'translator exploded'), 'the error text is shown');
  // `t` is the broken thing here, so the card falls back to its literal copy.
  assert.ok(hasText(tree, 'render failure'), 'literal fallback copy is used');
});

// #endregion

// #region stage 2: history, diff, restore default, export / import

/** Open 「版本历史」, where the log and its comparison live (g-038: no transfer here). */
async function openHistory(page) {
  return openTab(page, 'history');
}

/** Open 「备份与恢复」, where export and import live (g-038 split them out). */
async function openBackup(page) {
  return openTab(page, 'backup');
}

/** Open 「高级」, where the legacy override list, the layer buttons and the status detail live. */
async function openAdvanced(page) {
  return openTab(page, 'advanced');
}

/** Open 「提示词总览」, the read-only assembly, on its segment list. */
async function openOverview(page) {
  return openTab(page, 'overview');
}

test('client: the history log is fetched only while 「版本历史」 is open', async () => {
  const page = makePage({ responses: defaultResponses() });
  const mine = await page.flush();
  assert.equal(urlsFor(page, PATHS.history).length, 0, '「我的 Prompt」 pays nothing for the log');
  const overview = await openTab(page, 'overview', mine);
  assert.equal(urlsFor(page, PATHS.history).length, 0, 'and neither does 「提示词总览」');
  // g-038: the transfer tab is not the log either — the two no longer share a tab.
  const backup = await openTab(page, 'backup', overview);
  assert.equal(urlsFor(page, PATHS.history).length, 0, '「备份与恢复」 does not read the log');
  assert.deepEqual(urlsFor(page, PATHS.export), [], 'and it exports nothing until asked');
  await openTab(page, 'history', backup);
  // g-038: no `session` (the user layer is global and is filtered by no scope)
  // and no `limit` (the host owns the page size; this bundle never hardcodes
  // one). The offset is explicit so page N is a request, not a client-side slice.
  assert.deepEqual(urlsFor(page, PATHS.history), [`${PATHS.history}?layer=user&offset=0`]);
});

test('client: the history panel renders records, their action and their origin', async () => {
  const page = makePage({ responses: defaultResponses() });
  const tree = await openHistory(page);
  const region = oneBy(tree, 'data-region', 'history');
  assert.equal(region.props['data-history-layer'], 'user');
  assert.equal(region.props['data-history-state'], 'ready');
  assert.equal(markerOf(region, 'data-history-total'), '2');

  const newest = historyRowOf(region, '2');
  assert.equal(newest.props['data-history-action'], 'replace');
  assert.equal(newest.props['data-history-name'], 'project:alpha');
  assert.equal(newest.props['data-history-origin'], 'import');
  assert.equal(historyRowOf(region, '1').props['data-history-origin'], 'ui');

  // The record's own timestamp, the localized action and the current-value row.
  // Revision 18: the stored UTC value is rendered in the reader's zone (the
  // fixture says 10:00Z, which is 18:00 for the suite's UTC+8 run) and the raw
  // string stays on the node's `title`.
  assert.ok(
    hasText(newest, localStampOf('2024-01-02T10:00:00.000Z')),
    "the record timestamp is shown in the reader's zone",
  );
  assert.equal(hasText(newest, '2024-01-02T10:00:00Z'), false, 'the stored UTC string is not echoed');
  assert.equal(
    collect(newest, (node) => node.props && node.props.title === '2024-01-02T10:00:00.000Z').length,
    1,
    'and stays reachable as the node title',
  );
  assert.ok(hasText(newest, page.zh['histAction.replace']), 'the action is localized, not the raw enum');
  assert.equal(oneBy(region, 'data-history-current', 'true').props['data-history-row'], 'current');
  assert.ok(strings(region).includes(page.zh.histCurrent));
});

test('client: a history row shows the version, never the section it was written to (g-044)', async () => {
  // A log that still holds the names a reader could once type by hand, plus one
  // whole-layer record (`name === null`) whose placeholder line goes with them.
  const legacy = ['stage2-e2e', 'ui-e2e-ok'];
  const records = legacy.map((name, index) => ({
    id: String(index + 1),
    seq: index + 1,
    at: '2024-01-02T10:00:00.000Z',
    layer: 'user',
    session: null,
    action: 'replace',
    name,
    origin: 'ui',
    before: null,
    after: { text: 'x', hash: 'h-1', bytes: 1 },
    entries: null,
    snapshot: [],
    note: null,
  }));
  records.push({ ...records[0], id: '3', seq: 3, name: null });
  const page = makePage({
    responses: defaultResponses({ [PATHS.history]: { payload: historyFixture({ records, total: records.length }) } }),
  });
  const tree = await openHistory(page);

  // 1. Nothing is filtered: every record is still a row, in the host's order…
  assert.deepEqual(historyRowIds(tree), ['1', '2', '3']);
  assert.equal(markerOf(oneBy(tree, 'data-region', 'history'), 'data-history-total'), '3');
  // …and the name survives **as data**, which is where tests and diagnostics
  // read it from.
  assert.equal(historyRowOf(tree, '1').props['data-history-name'], 'stage2-e2e');
  assert.equal(historyRowOf(tree, '2').props['data-history-name'], 'ui-e2e-ok');
  assert.equal(historyRowOf(tree, '3').props['data-history-name'], '', 'a null name stays an empty datum');

  // 2. No user-visible text names a section — not the legacy ones, and not the
  //    `name === null` placeholder that used to stand in for them.
  const text = strings(tree).join('\n');
  for (const name of legacy) assert.equal(text.includes(name), false, `${name} is not user-visible`);
  assert.equal(text.includes('（整层）'), false, 'nor the zh whole-layer placeholder');
  assert.equal(text.includes('(whole layer)'), false, 'nor the en one');
  assert.equal(page.zh.histWholeLayer, undefined, 'the placeholder copy key is gone, not left dead');
  assert.equal(page.zh.histPreviewName, undefined, 'and so is the preview label');

  // 3. The row is the one-line fact list this buys: id, action, time, buttons.
  const row = historyRowOf(tree, '1');
  assert.equal(row.props.style.padding, '3px 6px', 'tighter than the 6px it carried while it wrapped');
  assert.equal(row.props.style.gap, 4);
  assert.equal(collect(row, (node) => node.type === 'code').length, 1, 'one code node left: the id');
});

test('client: an empty or unreadable history is stated, never a blank panel', async () => {
  const empty = makePage({
    responses: defaultResponses({ [PATHS.history]: { payload: historyFixture({ records: [], total: 0 }) } }),
  });
  const emptyTree = await openHistory(empty);
  assert.ok(oneBy(emptyTree, 'data-empty', 'history'));
  assert.ok(strings(emptyTree).includes(empty.zh.histEmpty));

  const broken = makePage({
    responses: defaultResponses({
      [PATHS.history]: {
        payload: historyFixture({ records: [], total: 0, corrupt: 3, unreadable: 'unreadable-file: cannot read /x', lastError: { at: '2024-01-02T00:00:00.000Z', reason: 'history-unusable: nope' } }),
      },
    }),
  });
  const brokenTree = await openHistory(broken);
  assert.equal(markerOf(brokenTree, 'data-history-corrupt'), '3');
  assert.ok(oneBy(brokenTree, 'data-history-unreadable', 'true'));
  assert.ok(oneBy(brokenTree, 'data-history-last-error', 'true'));
  assert.ok(hasText(brokenTree, 'unreadable-file: cannot read /x'));
});

test('client: a failing history request shows the mapped copy and keeps the page', async () => {
  const page = makePage({
    responses: defaultResponses({ [PATHS.history]: { status: 400, payload: { ok: false, code: 'unknown-layer', message: 'nope' } } }),
  });
  const tree = await openHistory(page);
  assert.equal(oneBy(tree, 'data-region', 'history').props['data-history-state'], 'error');
  assert.ok(hasText(tree, page.zh['error.unknown-layer']));
  assert.equal(markerOf(tree, 'data-render-state'), 'ok', 'the page itself still renders');
});

test('client: choosing two records requests the comparison and renders both levels', async () => {
  const page = makePage({ responses: defaultResponses() });
  let tree = await openHistory(page);

  // g-039 sixth round: rows are picked by clicking them — the first fills
  // `from`, the second completes the pair and that is the request.
  clickNode(historyRowOf(tree, '2'));
  tree = await page.flush();
  clickNode(historyRowOf(tree, '1'));
  tree = await page.flush();
  assert.deepEqual(urlsFor(page, PATHS.diff), [`${PATHS.diff}?layer=user&from=2&to=1`]);
  const panel = oneBy(tree, 'data-region', 'history-diff');
  assert.equal(panel.props['data-diff-state'], 'ready');
  assert.equal(markerOf(panel, 'data-diff-from'), '2');
  assert.equal(markerOf(panel, 'data-diff-to'), '1');
  assert.equal(markerOf(panel, 'data-diff-sections'), '2');
  assert.equal(markerOf(panel, 'data-diff-changed'), '1');
  assert.equal(oneBy(panel, 'data-hd-row', 'project:alpha').props['data-hd-status'], 'changed');
  assert.equal(oneBy(panel, 'data-hd-row', 'project:beta').props['data-hd-status'], 'same');
  assert.equal(markerOf(panel, 'data-diff-line-name'), 'project:alpha');
  assert.equal(markerOf(panel, 'data-diff-mode'), 'lcs');
  assert.equal(markerOf(panel, 'data-diff-line-added'), '1');
  assert.equal(markerOf(panel, 'data-diff-line-removed'), '1');
  assert.equal(markerOf(panel, 'data-diff-renderer'), 'fallback', 'primitives is unavailable in this double');
  assert.equal(oneBy(panel, 'data-region', 'diffblock').props['data-diff-block'], 'fallback');
  // The fallback renders the host's own ops line by line, add and remove marked.
  assert.equal(collect(panel, (node) => node.props && node.props['data-diff-op'] === 'insert').length, 1);
  assert.equal(collect(panel, (node) => node.props && node.props['data-diff-op'] === 'delete').length, 1);
  assert.ok(hasText(panel, '- base'));
  assert.ok(hasText(panel, '+ overridden'));
});

test('client: the comparison can put the live value on either side', async () => {
  const page = makePage({ responses: defaultResponses() });
  let tree = await openHistory(page);
  // 「当前生效值」 is picked like any row. It starts as the default `to`, so the
  // first click clears that slot and the second fills `from`.
  clickNode(oneBy(tree, 'data-history-current', 'true'));
  tree = await page.flush();
  assert.equal(historyRowOf(tree, 'current').props['data-history-selected'], '');
  clickNode(oneBy(tree, 'data-history-current', 'true'));
  tree = await page.flush();
  assert.equal(historyRowOf(tree, 'current').props['data-history-selected'], 'from');
  assert.equal(urlsFor(page, PATHS.diff).length, 0, 'one side is still missing, so nothing is sent');
  clickNode(historyRowOf(tree, '1'));
  tree = await page.flush();
  assert.deepEqual(urlsFor(page, PATHS.diff), [`${PATHS.diff}?layer=user&from=current&to=1`]);

  // …and the other way round: a record first, the live value second.
  clickButton(tree, { 'data-action': 'diff-clear' });
  tree = await page.flush();
  clickNode(historyRowOf(tree, '1'));
  tree = await page.flush();
  clickNode(oneBy(tree, 'data-history-current', 'true'));
  tree = await page.flush();
  assert.deepEqual(urlsFor(page, PATHS.diff).slice(-1), [`${PATHS.diff}?layer=user&from=1&to=current`]);
});

test('client: a comparison the host could not make is explained, not left empty', async () => {
  const payload = diffFixture({ lines: null, lineReason: 'more than one section differs; pass ?name= to compare one of them' });
  const page = makePage({ responses: defaultResponses({ [PATHS.diff]: { payload } }) });
  let tree = await openHistory(page);
  clickNode(historyRowOf(tree, '1'));
  tree = await page.flush();
  clickNode(oneBy(tree, 'data-history-current', 'true'));
  tree = await page.flush();
  const panel = oneBy(tree, 'data-region', 'history-diff');
  assert.equal(markerOf(panel, 'data-diff-no-lines'), 'true');
  assert.ok(hasText(panel, 'more than one section differs'));
});

test('client: the primitives branch renders the comparison with the official DiffBlock', async () => {
  const page = makePage({ primitives: 'ok', responses: defaultResponses() });
  let tree = await openHistory(page);
  assert.equal(rendererOf(tree), 'primitives');

  clickNode(historyRowOf(tree, '1'));
  tree = await page.flush();
  clickNode(oneBy(tree, 'data-history-current', 'true'));
  tree = await page.flush();
  const panel = oneBy(tree, 'data-region', 'history-diff');
  assert.equal(markerOf(panel, 'data-diff-renderer'), 'diffblock');
  assert.equal(oneBy(panel, 'data-region', 'diffblock').props['data-diff-block'], 'primitives');

  const calls = page.loaded.diffBlockCalls;
  assert.equal(calls.length, 1, 'DiffBlock is called exactly once per comparison');
  // The props object comes from the vm realm, so compare its JSON form.
  assert.deepEqual(JSON.parse(JSON.stringify(calls[0].diffs)), [
    { path: 'project:alpha', oldText: 'alpha\nbase', newText: 'alpha\noverridden' },
  ]);
  assert.equal(calls[0].maxLines, 200);
  // DiffBlock's own chrome is supplied, localized, by this page.
  for (const key of ['copy', 'copied', 'collapse', 'collapseAria', 'codeLabel', 'wrapLabel', 'unwrapLabel']) {
    assert.equal(typeof calls[0].labels[key], 'string', `DiffBlock label ${key}`);
  }
  assert.equal(typeof calls[0].labels.expand, 'function');
  assert.equal(calls[0].labels.expand(4), page.zh.diffBlockExpand.replace('{n}', '4'));
});

test('client: the workspace layer is located by the history scope, never by the page scope', async () => {
  // No hooks at all: there is no scope to resolve a workspace root from, so the
  // panel says so instead of asking the host for something it must refuse.
  const bare = makePage({ responses: defaultResponses() });
  let bareTree = await openHistory(bare);
  clickTab(bareTree, 'history-layer', 'workspace');
  bareTree = await bare.flush();
  const bareRegion = oneBy(bareTree, 'data-region', 'history');
  assert.equal(bareRegion.props['data-history-layer'], 'workspace');
  assert.equal(oneBy(bareRegion, 'data-history-note', 'no-session').props['data-history-note'], 'no-session');
  assert.equal(oneBy(bareTree, 'data-region', 'history-scope').props['data-history-scope-mode'], 'none');
  assert.equal(urlsFor(bare, PATHS.history).length, 1, 'no request without a resolvable scope');

  // A session catalog but no workspace list: the selector degrades to sessions
  // (announced on the page) and locates the workspace log by the current one.
  const page = makePage({
    useSessions: sessionsHook(SESSIONS_STATE),
    responses: defaultResponses({
      [PATHS.history]: { payload: historyFixture({ layer: 'workspace', session: 's2' }) },
    }),
  });
  let tree = await openHistory(page);
  const scope = oneBy(tree, 'data-region', 'history-scope');
  assert.equal(scope.props['data-history-scope-mode'], 'sessions');
  assert.equal(scope.props['data-history-scope-value'], 's2', 'the default scope is the current session');
  assert.equal(oneBy(scope, 'data-warning', 'history-scope-degraded').props['data-warning'], 'history-scope-degraded');
  // The user layer is global: the selector does not apply to it, and the note
  // says so.
  assert.equal(scope.props['data-history-scope-applies'], 'false');
  assert.equal(oneBy(scope, 'data-history-note', 'global').props['data-history-note'], 'global');

  clickTab(tree, 'history-layer', 'workspace');
  tree = await page.flush();
  assert.deepEqual(urlsFor(page, PATHS.history), [
    `${PATHS.history}?layer=user&offset=0`,
    `${PATHS.history}?layer=workspace&workspace=s2&offset=0`,
  ]);
  // `workspace=` locates the file; `session=` would slice it to the writes of
  // one session, which is exactly what a workspace-shaped scope must not do.
  assert.equal(urlsFor(page, PATHS.history)[1].includes('session='), false);
  assert.equal(oneBy(tree, 'data-region', 'history-scope').props['data-history-scope-applies'], 'true');
  assert.equal(markerOf(tree, 'data-history-total'), '2');
});

test('client: changing 「查看范围」 never moves the version history list (g-038)', async () => {
  const page = makePage({
    useSessions: sessionsHook(WORKSPACE_SESSIONS),
    useWorkspaces: workspacesHook(workspacesFixture()),
    responses: defaultResponses(),
  });
  let tree = await openHistory(page);

  const scope = oneBy(tree, 'data-region', 'history-scope');
  assert.equal(scope.props['data-history-scope-mode'], 'workspaces');
  // Two workspaces, each located by one of its own sessions; the default is the
  // workspace the current session (a3) belongs to.
  assert.equal(scope.props['data-history-scope-options'], '2');
  assert.equal(scope.props['data-history-scope-value'], 'a1');
  const before = urlsFor(page, PATHS.history);
  assert.deepEqual(before, [`${PATHS.history}?layer=user&offset=0`]);
  const rowsBefore = historyRowIds(tree);

  // Move the **page** scope twice — through「我的 Prompt」, which is where the page
  // picker lives since g-071 — and then come back to the log.
  tree = await openTab(page, 'mine');
  scopeToggle(tree).props.onClick();
  tree = await page.flush();
  sessionOptions(tree).find((row) => row.props['data-session-id'] === 'a2').props.onClick();
  tree = await page.flush();
  assert.equal(markerOf(tree, 'data-session'), 'a2', 'the page scope really moved');
  scopeToggle(tree).props.onClick();
  tree = await page.flush();
  clickButton(tree, { 'data-action': 'session-pinned', 'data-pinned': 'global' });
  tree = await page.flush();
  assert.equal(markerOf(tree, 'data-session'), 'global');
  // g-038: the history scope carries its own `data-scope-open`, so this asserts
  // the **page-level** card's state rather than "the only such marker on screen".
  assert.equal(
    oneBy(tree, 'data-region', 'session').props['data-scope-open'],
    'false',
    'the page picker closed on the pick',
  );
  tree = await openHistory(page);

  // The test double's `useEffect` re-runs unconditionally (it has no dependency
  // diffing), so the invariant asserted here is the request **shape**: whatever
  // the page scope does, the log is asked for by layer and offset alone — never
  // by a session, which is what used to re-slice it.
  const afterScope = urlsFor(page, PATHS.history);
  assert.ok(
    afterScope.every((url) => url === `${PATHS.history}?layer=user&offset=0`),
    `every log request stays global: ${JSON.stringify(afterScope)}`,
  );
  assert.equal(afterScope.some((url) => url.includes('session=')), false, 'the page scope never enters the log request');
  assert.deepEqual(historyRowIds(tree), rowsBefore, 'and the rows on screen are the same rows');
  assert.equal(
    oneBy(tree, 'data-region', 'history-scope').props['data-history-scope-value'],
    'a1',
    'the version history kept its own scope through both page-scope changes',
  );

  // …while the version history's **own** selector does move it, without touching
  // the page scope. The selector is a disclosure: 「更改」 opens it, a candidate
  // click finishes the interaction and closes it again.
  clickButton(tree, { 'data-action': 'history-scope-toggle' });
  tree = await page.flush();
  clickButton(tree, { 'data-role': 'history-scope-option', 'data-history-scope-option': 'b1' });
  tree = await page.flush();
  assert.equal(oneBy(tree, 'data-region', 'history-scope').props['data-scope-open'], 'false', 'the pick closed it');
  assert.equal(markerOf(tree, 'data-session'), 'global', 'the page scope is still what the user left it as');
  clickTab(tree, 'history-layer', 'workspace');
  tree = await page.flush();
  const afterLayer = urlsFor(page, PATHS.history);
  assert.equal(
    afterLayer[afterLayer.length - 1],
    `${PATHS.history}?layer=workspace&workspace=b1&offset=0`,
    'the workspace log is located by the history scope, and by nothing else',
  );
  assert.ok(
    afterLayer.filter((url) => url.startsWith(`${PATHS.history}?layer=user`)).every((url) => url === `${PATHS.history}?layer=user&offset=0`),
    'and the user-layer reads stayed global throughout',
  );
});

test('client: 「清除全部覆盖」 confirms first, then sends legacy=true and keeps 「我的 Prompt」', async () => {
  const page = makePage({
    responses: defaultResponses({
      [PATHS.overrides]: {
        payload: overridesFixture({
          user: {
            layer: 'user',
            enabled: true,
            path: '/p',
            reason: null,
            overrides: [
              { name: 'project:alpha', action: 'replace', text: 'alpha overridden' },
              { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'mine' },
            ],
          },
        }),
      },
    }),
  });
  const tree = await openAdvanced(page);
  const region = oneBy(tree, 'data-region', 'layer-reset');
  assert.equal(region.props['data-reset-layer'], 'user');
  assert.equal(region.props['data-reset-count'], '2', 'the whole layer is counted');
  assert.equal(region.props['data-reset-frozen-count'], '1', 'and the frozen half separately');
  assert.equal(region.props['data-reset-reserved-count'], '1');

  clickButton(region, { 'data-action': 'legacy-clear', 'data-layer': 'user' });
  const withConfirm = await page.flush();
  const card = oneBy(withConfirm, 'data-region', 'confirm');
  assert.equal(card.props['data-confirm-kind'], 'legacy-clear');
  assert.ok(hasText(card, page.zh.ovUser), 'the impact names the layer');
  assert.ok(hasText(card, '1'), 'and the frozen count');
  assert.ok(hasText(card, page.zh.resetIrreversible), 'and says it cannot be undone');
  assert.equal(writeCalls(page).length, 0, 'nothing is sent before confirm-yes');

  clickButton(card, { 'data-action': 'confirm-yes' });
  const after = await page.flush();
  assert.deepEqual(writeCalls(page).map((call) => [call.init.method, call.url]), [
    ['DELETE', `${PATHS.overrides}?layer=user&legacy=true`],
  ]);
  assert.notEqual(after, null);
});

test('client: 「清除全部覆盖」 can be cancelled without writing', async () => {
  const page = makePage({ responses: defaultResponses() });
  const tree = await openAdvanced(page);
  clickButton(oneBy(tree, 'data-region', 'layer-reset'), { 'data-action': 'legacy-clear', 'data-layer': 'user' });
  let next = await page.flush();
  clickButton(oneBy(next, 'data-region', 'confirm'), { 'data-action': 'confirm-no' });
  next = await page.flush();
  assert.equal(collect(next, (node) => node.props && node.props['data-region'] === 'confirm').length, 0);
  assert.equal(writeCalls(page).length, 0);
});

test('client: 「整层恢复默认」 needs a confirmation and states the impact', async () => {
  const page = makePage({ responses: defaultResponses() });
  const tree = await openAdvanced(page);
  const region = oneBy(tree, 'data-region', 'layer-reset');
  assert.equal(region.props['data-reset-layer'], 'user');
  assert.equal(region.props['data-reset-count'], '1');
  assert.ok(hasText(region, page.zh.resetLayerBody.replace('{layer}', page.zh.ovUser).replace('{count}', '1')));

  clickButton(region, { 'data-action': 'reset-layer', 'data-layer': 'user' });
  let next = await page.flush();
  const card = oneBy(next, 'data-region', 'confirm');
  assert.equal(card.props['data-confirm-kind'], 'reset-layer');
  assert.equal(writeCalls(page).length, 0, 'nothing is sent before confirm-yes');
  clickButton(card, { 'data-action': 'confirm-yes' });
  next = await page.flush();
  assert.deepEqual(writeCalls(page).map((call) => [call.init.method, call.url]), [
    ['DELETE', `${PATHS.overrides}?layer=user&reset=true`],
  ]);
  assert.ok(hasText(next, page.zh.resetNoneNotice), 'the double answers count 0, and the page says so');
});

test('client: the layer reset is disabled when the layer holds nothing', async () => {
  const page = makePage({
    responses: defaultResponses({ [PATHS.overrides]: { payload: overridesFixture({ user: { layer: 'user', enabled: true, path: '/p', reason: null, overrides: [] } }) } }),
  });
  const tree = await openAdvanced(page);
  const button = findOne(tree, (node) => node.type === 'button' && node.props['data-action'] === 'reset-layer', 'reset-layer button');
  assert.equal(button.props.disabled, true);
});

test('client: exporting downloads the document and keeps a copyable text', async () => {
  const page = makePage({
    useSessions: sessionsHook(SESSIONS_STATE),
    responses: defaultResponses(),
  });
  const downloader = installDownloader(page);
  let tree = await openBackup(page);
  clickButton(oneBy(tree, 'data-region', 'transfer'), { 'data-action': 'export' });
  tree = await page.flush();

  // g-073 (Revision 55): a backup is not a range. Since Revision 53 the document
  // is complete on its own, so the request carries no page scope — 「查看范围」
  // serves「我的 Prompt」alone.
  assert.deepEqual(urlsFor(page, PATHS.export), [PATHS.export]);
  assert.equal(downloader.clicks.length, 1, 'one download was triggered');
  // Identifiable and time-ordered, and named in the reader's zone (Revision 18):
  // the expectation comes from local getters, not from the implementation.
  assert.equal(
    downloader.clicks[0].download,
    localFileNameOf('2024-01-02T10:00:00.000Z'),
    "the download is named after the export time in the reader's zone",
  );
  assert.equal(downloader.clicks[0].href, 'blob:test-1');
  assert.equal(downloader.revoked.includes('blob:test-1'), true, 'the object URL is revoked');

  const text = oneBy(tree, 'data-role', 'export-text').props.value;
  const document = JSON.parse(text);
  assert.equal(document.schema, 'dsh-prompt-setting/export');
  assert.equal(document.version, 1);
  assert.equal('ok' in document, false, 'the liveness flag is not part of the document');
  const expectedName = localFileNameOf('2024-01-02T10:00:00.000Z');
  assert.equal(markerOf(tree, 'data-export-name'), expectedName);
  assert.ok(hasText(tree, page.zh.downloadDone.replace('{name}', expectedName)));
});

test('client: without Intl the stamps and the export name fall back to UTC, never to blank', async () => {
  const page = makePage({
    useSessions: sessionsHook(SESSIONS_STATE),
    responses: defaultResponses(),
    withoutIntl: true,
  });
  const downloader = installDownloader(page);
  let tree = await openBackup(page);
  clickButton(oneBy(tree, 'data-region', 'transfer'), { 'data-action': 'export' });
  tree = await page.flush();

  // The file name keeps the pre-Revision-18 UTC spelling rather than degrading
  // to `export.json`, and the download itself is unaffected.
  assert.equal(downloader.clicks.length, 1, 'the download still happens');
  assert.equal(
    downloader.clicks[0].download,
    'dsh-prompt-setting-2024-01-02T10-00-00-000.json',
    'the name falls back to the stored UTC value',
  );
  assert.equal(markerOf(tree, 'data-export-name'), 'dsh-prompt-setting-2024-01-02T10-00-00-000.json');

  // And the visible stamps fall back to the stored UTC string, not to blank.
  const advanced = await openAdvanced(page);
  const detail = oneBy(advanced, 'data-region', 'status-detail');
  assert.ok(hasText(detail, '2024-01-01 00:00:00Z'), 'the stored UTC value is echoed');
  assert.equal(
    hasText(detail, '2024-01-01T00:00:00.000Z'),
    false,
    'with the T/millisecond fix-ups, not verbatim',
  );
});

test('client: an export with no download surface still yields the JSON and says why', async () => {
  const page = makePage({ responses: defaultResponses() });
  let tree = await openBackup(page);
  clickButton(oneBy(tree, 'data-region', 'transfer'), { 'data-action': 'export' });
  tree = await page.flush();
  // No `document` in the sandbox at all: the page must not claim a download.
  assert.equal(oneBy(tree, 'data-region', 'transfer').props['data-transfer-phase'], 'error');
  // g-066: the reason is a *dictionary lookup* now (`errorText` → `errUnknown`),
  // not the browser's own English phrase — the sandbox has no `document`, and
  // that machine fact must not reach localized copy as prose.
  assert.ok(hasText(tree, page.zh.downloadFailed.replace('{reason}', page.zh.errUnknown)));
  assert.equal(hasText(tree, 'no document'), false, 'the machine reason never reaches the UI');
  assert.equal(JSON.parse(oneBy(tree, 'data-role', 'export-text').props.value).version, 1);
  assert.ok(oneBy(tree, 'data-error-code', 'download-failed'));
});

test('client: an import preview dry-runs, renders the plan and writes nothing', async () => {
  const page = makePage({ responses: defaultResponses() });
  let tree = await openBackup(page);
  const panel = () => oneBy(tree, 'data-region', 'transfer');

  // Nothing to preview yet: the button is disabled and clicking is refused.
  const preview = findOne(tree, (node) => node.type === 'button' && node.props['data-action'] === 'import-preview', 'preview button');
  assert.equal(preview.props.disabled, true);
  preview.props.onClick();
  assert.equal(urlsFor(page, PATHS.import).length, 0);

  typeInto(tree, 'import-text', exportDocument());
  tree = await page.flush();
  clickButton(panel(), { 'data-action': 'import-preview' });
  tree = await page.flush();

  assert.deepEqual(urlsFor(page, PATHS.import), [`${PATHS.import}?dryRun=true&mode=merge`]);
  const call = page.router.calls.find((entry) => entry.url.startsWith(PATHS.import));
  assert.equal(call.init.method, 'POST');
  assert.equal(JSON.parse(call.init.body).schema, 'dsh-prompt-setting/export');
  assert.equal(panel().props['data-transfer-phase'], 'preview');

  const plan = oneBy(tree, 'data-import-plan', 'true');
  assert.equal(plan.props['data-import-added'], '1');
  assert.equal(plan.props['data-import-replaced'], '1');
  assert.equal(plan.props['data-import-removed'], '0');
  assert.equal(plan.props['data-import-kept'], '1');
  assert.equal(plan.props['data-import-unchanged-count'], '0', 'the plan count is not the "nothing changed" flag');
  assert.equal(plan.props['data-import-unchanged'], undefined);
  assert.equal(plan.props['data-import-applied'], 'false', 'a preview is not an application');
  assert.equal(oneBy(plan, 'data-import-change', 'project:alpha').props['data-import-status'], 'replaced');
  assert.equal(oneBy(plan, 'data-import-change', 'panel:added').props['data-import-status'], 'added');
  assert.equal(oneBy(plan, 'data-import-skipped', '1').props['data-import-skipped'], '1');
  assert.equal(writeCalls(page).length, 0, 'a dry run never writes');

  // g-074 att-002 (criterion 9): the preview states the whole-document
  // replacement, the workspace layers it touches and what it skips.
  const replaces = oneBy(plan, 'data-import-replaces', 'true');
  assert.ok(hasText(replaces, page.zh.importReplaceWarning), 'the replacement warning is rendered');
  assert.ok(
    hasText(replaces, fillText(page.zh.importReplacePresets, { presets: 3, applied: 1 })),
    'the preset library is named as replaced as a whole',
  );
  assert.ok(
    hasText(replaces, fillText(page.zh.importReplacePreferences, { keys: 2 })),
    'the preferences are named as replaced as a whole',
  );
  assert.ok(
    hasText(plan, fillText(page.zh.importSkippedRow, { layer: 'workspace', reason: 'layer "workspace" requires a "session" id', entries: 0 })),
    'the skipped entry is listed with its count',
  );
  const workspaceBlock = oneBy(plan, 'data-import-workspaces', '2');
  assert.ok(hasText(workspaceBlock, fillText(page.zh.importWorkspacesHeading, { n: 2 })));
  assert.equal(
    oneBy(workspaceBlock, 'data-import-workspace', '/home/u/projects/alpha').props['data-import-workspace-changed'],
    'true',
    'a workspace layer the document really changes says so',
  );
  assert.equal(
    oneBy(workspaceBlock, 'data-import-workspace', '/home/u/projects/beta').props['data-import-workspace-changed'],
    'false',
    'and one it does not change says that too',
  );
});

test('client: the import preview lists every skipped entry with its own count (g-074 att-002)', async () => {
  const skipped = [
    {
      layer: 'workspace:/tmp/other-machine',
      reason: '"/tmp/other-machine" is not a workspace this profile registers; this entry was skipped and the rest of the document was imported',
      entries: 2,
    },
    {
      layer: 'presets.applied:/tmp/other-machine',
      reason: '"/tmp/other-machine" is not a workspace this profile registers; this entry was skipped and the rest of the document was imported',
      entries: 1,
    },
  ];
  const page = makePage({ responses: defaultResponses({ [PATHS.import]: { payload: importPlanFixture({ skipped }) } }) });
  let tree = await openBackup(page);
  typeInto(tree, 'import-text', exportDocument());
  tree = await page.flush();
  clickButton(oneBy(tree, 'data-region', 'transfer'), { 'data-action': 'import-preview' });
  tree = await page.flush();

  const block = oneBy(oneBy(tree, 'data-import-plan', 'true'), 'data-import-skipped', '2');
  assert.ok(hasText(block, fillText(page.zh.importSkipped, { n: 2 })), 'the heading counts the skipped entries');
  const rows = collect(block, (node) => Boolean(node.props && node.props['data-import-skipped-row']));
  assert.equal(rows.length, 2, 'one row per skipped entry, no joining');
  assert.deepEqual(rows.map((row) => row.props['data-import-skipped-entries']), ['2', '1'], 'entries is the per-entry count');
  assert.ok(hasText(block, fillText(page.zh.importSkippedRow, { layer: skipped[0].layer, reason: skipped[0].reason, entries: 2 })));
  assert.ok(hasText(block, fillText(page.zh.importSkippedRow, { layer: skipped[1].layer, reason: skipped[1].reason, entries: 1 })));
});

test('client: applying an import is confirmed first and then posts without dryRun', async () => {
  const applied = importPlanFixture({ dryRun: false, applied: true, written: ['/home/u/.dsh/prompt-setting/overrides.json'] });
  const page = makePage({
    responses: defaultResponses({
      [PATHS.import]: (url) => ({ payload: url.includes('dryRun=true') ? importPlanFixture() : applied }),
    }),
  });
  let tree = await openBackup(page);
  typeInto(tree, 'import-text', exportDocument());
  tree = await page.flush();
  clickButton(oneBy(tree, 'data-region', 'transfer'), { 'data-action': 'import-preview' });
  tree = await page.flush();

  const apply = findOne(tree, (node) => node.type === 'button' && node.props['data-action'] === 'import-apply', 'apply button');
  assert.notEqual(apply.props.disabled, true, 'a previewed plan enables the apply');
  apply.props.onClick();
  tree = await page.flush();
  const card = oneBy(tree, 'data-region', 'confirm');
  assert.equal(card.props['data-confirm-kind'], 'import');
  assert.ok(hasText(card, page.zh.resetIrreversible));

  clickButton(card, { 'data-action': 'confirm-yes' });
  tree = await page.flush();
  assert.deepEqual(urlsFor(page, PATHS.import), [
    `${PATHS.import}?dryRun=true&mode=merge`,
    `${PATHS.import}?mode=merge`,
  ]);
  assert.equal(oneBy(tree, 'data-region', 'transfer').props['data-transfer-phase'], 'applied');
  assert.ok(hasText(tree, page.zh.importAppliedNotice.replace('{written}', '1').replace('{count}', '2')));
});

test('client: the import conflict strategy is chosen in the panel and sent with the request', async () => {
  const page = makePage({ responses: defaultResponses() });
  let tree = await openBackup(page);
  assert.equal(oneBy(tree, 'data-region', 'transfer').props['data-import-mode'], 'merge');
  clickTab(tree, 'import-mode', 'replace');
  tree = await page.flush();
  assert.equal(oneBy(tree, 'data-region', 'transfer').props['data-import-mode'], 'replace');
  typeInto(tree, 'import-text', exportDocument());
  tree = await page.flush();
  clickButton(oneBy(tree, 'data-region', 'transfer'), { 'data-action': 'import-preview' });
  assert.deepEqual(urlsFor(page, PATHS.import), [`${PATHS.import}?dryRun=true&mode=replace`]);
});

test('client: a rejected import shows the reason and states that nothing changed', async () => {
  const page = makePage({
    responses: defaultResponses({
      [PATHS.import]: { status: 400, payload: { ok: false, code: 'unknown-export-schema', message: '"schema" must be "dsh-prompt-setting/export"' } },
    }),
  });
  let tree = await openBackup(page);
  typeInto(tree, 'import-text', exportDocument({ schema: 'nope' }));
  tree = await page.flush();
  clickButton(oneBy(tree, 'data-region', 'transfer'), { 'data-action': 'import-preview' });
  tree = await page.flush();

  assert.ok(hasText(tree, page.zh['error.unknown-export-schema']));
  assert.ok(oneBy(tree, 'data-error-code', 'unknown-export-schema'));
  assert.equal(oneBy(tree, 'data-import-unchanged', 'true').props['data-import-unchanged'], 'true');
  assert.equal(collect(tree, (node) => node.props && node.props['data-import-plan'] === 'true').length, 0);
});

test('client: a pasted non-JSON document is refused locally, without a request', async () => {
  const page = makePage({ responses: defaultResponses() });
  let tree = await openBackup(page);
  typeInto(tree, 'import-text', '{ not json');
  tree = await page.flush();
  clickButton(oneBy(tree, 'data-region', 'transfer'), { 'data-action': 'import-preview' });
  tree = await page.flush();
  assert.equal(urlsFor(page, PATHS.import).length, 0);
  assert.ok(oneBy(tree, 'data-error-code', 'invalid-json'));
  assert.ok(hasText(tree, page.zh.importUnchangedWarning));
});

test('client: a chosen export file fills the import box', async () => {
  const page = makePage({ responses: defaultResponses() });
  const tree = await openBackup(page);
  const input = oneBy(tree, 'data-role', 'import-file');
  input.props.onChange({ target: { files: [fakeFile(exportDocument())] } });
  await settle();
  const next = await page.flush();
  assert.equal(oneBy(next, 'data-role', 'import-text').props.value.includes('dsh-prompt-setting/export'), true);
});

test('client: the stage 2 panels never render a blank page when the host is unreachable', async () => {
  const page = makePage({
    responses: defaultResponses({
      [PATHS.history]: new Error('boom'),
      [PATHS.export]: new Error('boom'),
      [PATHS.import]: new Error('boom'),
    }),
  });
  // g-038: the log and the transfer surface live in different tabs now, so each
  // is visited on its own and each must carry its own failure.
  let tree = await openHistory(page);
  assert.equal(markerOf(tree, 'data-render-state'), 'ok');
  assert.equal(oneBy(tree, 'data-region', 'history').props['data-history-state'], 'error');
  assert.ok(hasText(tree, page.zh.errNetwork));

  tree = await openTab(page, 'backup', tree);
  clickButton(oneBy(tree, 'data-region', 'transfer'), { 'data-action': 'export' });
  tree = await page.flush();
  typeInto(tree, 'import-text', exportDocument());
  tree = await page.flush();
  clickButton(oneBy(tree, 'data-region', 'transfer'), { 'data-action': 'import-preview' });
  tree = await page.flush();
  assert.equal(markerOf(tree, 'data-render-state'), 'ok');
  assert.equal(oneBy(tree, 'data-region', 'transfer').props['data-transfer-phase'], 'error');
  assert.ok(hasText(tree, page.zh.errNetwork));
});

// #region g-038: the split tabs, the history scope and the paging list

/** One history record, `seq` ascending, for the paging and scrolling cases. */
function recordOf(seq) {
  return {
    id: String(seq),
    seq,
    at: '2024-01-02T10:00:00.000Z',
    layer: 'user',
    session: null,
    action: 'replace',
    name: 'project:alpha',
    origin: 'ui',
    before: null,
    after: { text: `v${seq}`, hash: `h-${seq}`, bytes: String(seq).length + 1 },
    entries: null,
    snapshot: [],
    note: null,
  };
}

/** The `offset` one history URL asked for. */
function offsetOf(url) {
  const parsed = new URL(url, 'http://localhost');
  const raw = parsed.searchParams.get('offset');
  return raw === null ? null : Number(raw);
}

test('client: export and import live in 「备份与恢复」, and nowhere in 「版本历史」 (g-038)', async () => {
  const page = makePage({ responses: defaultResponses() });
  const history = await openHistory(page);

  // Negative: the log's own tab carries no export/import entry point at all —
  // neither an action, nor an input, nor the transfer panel itself.
  for (const [key, value] of [
    ['data-action', 'export'],
    ['data-action', 'import-preview'],
    ['data-action', 'import-apply'],
    ['data-role', 'import-file'],
    ['data-role', 'import-text'],
    ['data-role', 'export-text'],
    ['data-region', 'transfer'],
    ['data-region', 'backup-tab'],
  ]) {
    assert.equal(
      collect(history, (node) => node.props && node.props[key] === value).length,
      0,
      `「版本历史」 must not render ${key}=${value}`,
    );
  }

  // Positive: they are exactly where the split put them.
  const backup = await openTab(page, 'backup', history);
  assert.equal(tabPanel(backup).props['data-tab-value'], 'backup');
  assert.equal(oneBy(backup, 'data-region', 'backup-tab').props['data-region'], 'backup-tab');
  assert.equal(oneBy(backup, 'data-region', 'transfer').props['data-region'], 'transfer');
  assert.equal(typeof oneBy(backup, 'data-action', 'export').props.onClick, 'function');
  assert.equal(typeof oneBy(backup, 'data-action', 'import-preview').props.onClick, 'function');
  assert.equal(typeof oneBy(backup, 'data-action', 'import-apply').props.onClick, 'function');
  assert.equal(oneBy(backup, 'data-role', 'import-file').type, 'input');
  assert.ok(oneBy(backup, 'data-role', 'import-text'));
  // …and the log's surfaces are not here.
  assert.equal(collect(backup, (node) => node.props && node.props['data-region'] === 'history').length, 0);
  assert.equal(collect(backup, (node) => node.props && node.props['data-region'] === 'history-list').length, 0);
  assert.equal(urlsFor(page, PATHS.history).length, 1, 'and opening it reads no log');
});

test('client: the log is paged by the host, and the page size is never hardcoded (g-038)', async () => {
  const total = 120;
  const pageSize = 50;
  const pageCount = 3;
  const page = makePage({
    responses: defaultResponses({
      [PATHS.history]: (url) => {
        const offset = offsetOf(url) ?? 0;
        const records = [];
        for (let index = 0; index < pageSize && offset + index < total; index += 1) {
          records.push(recordOf(offset + index + 1));
        }
        return {
          payload: historyFixture({
            offset,
            pageLimit: pageSize,
            total,
            pageCount,
            hasMore: offset + pageSize < total,
            records,
          }),
        };
      },
    }),
  });
  let tree = await openHistory(page);

  const pager = () => oneBy(tree, 'data-region', 'history-pager');
  // The numbers are the **response's**, not this bundle's: it never sends a
  // `limit`, it reads `pageLimit` back and steps by it.
  assert.deepEqual(urlsFor(page, PATHS.history), [`${PATHS.history}?layer=user&offset=0`]);
  assert.equal(urlsFor(page, PATHS.history).some((url) => url.includes('limit=')), false);
  assert.equal(pager().props['data-history-page'], '1');
  assert.equal(pager().props['data-history-pages'], '3');
  assert.equal(pager().props['data-history-page-size'], '50');
  assert.equal(pager().props['data-history-offset'], '0');
  assert.ok(hasText(pager(), fillText(page.zh.histPager, { page: 1, pages: 3, total: 120 })));
  assert.equal(historyRowIds(tree).length, 50, 'exactly one page of records is rendered');
  assert.equal(historyRowIds(tree)[0], '1');
  assert.equal(oneBy(pager(), 'data-action', 'history-prev').props.disabled, true, 'page 1 has no previous');
  assert.equal(oneBy(pager(), 'data-action', 'history-next').props.disabled, false);

  clickButton(pager(), { 'data-action': 'history-next' });
  tree = await page.flush();
  assert.deepEqual(urlsFor(page, PATHS.history).slice(-1), [`${PATHS.history}?layer=user&offset=50`]);
  assert.equal(pager().props['data-history-page'], '2');
  assert.equal(oneBy(pager(), 'data-action', 'history-prev').props.disabled, false);
  assert.equal(historyRowIds(tree)[0], '51', 'the second page is a different window');

  clickButton(pager(), { 'data-action': 'history-next' });
  tree = await page.flush();
  assert.deepEqual(urlsFor(page, PATHS.history).slice(-1), [`${PATHS.history}?layer=user&offset=100`]);
  assert.equal(pager().props['data-history-page'], '3');
  assert.equal(oneBy(pager(), 'data-action', 'history-next').props.disabled, true, 'the last page has no next');
  assert.equal(historyRowIds(tree).length, 20, 'the last page holds what is left');

  clickButton(pager(), { 'data-action': 'history-prev' });
  tree = await page.flush();
  assert.deepEqual(urlsFor(page, PATHS.history).slice(-1), [`${PATHS.history}?layer=user&offset=50`]);

  // Back to page 1: 「上一页」 disables itself again rather than asking for -50.
  clickButton(pager(), { 'data-action': 'history-prev' });
  tree = await page.flush();
  assert.equal(pager().props['data-history-offset'], '0');
  assert.equal(oneBy(pager(), 'data-action', 'history-prev').props.disabled, true);
  oneBy(pager(), 'data-action', 'history-prev').props.onClick();
  tree = await page.flush();
  // (The double's `useEffect` re-runs unconditionally, so the assertion is that
  // no request ever asks for a negative offset — the clamp, not the call count.)
  assert.equal(
    urlsFor(page, PATHS.history).every((url) => (offsetOf(url) ?? 0) >= 0),
    true,
    'a clamped step never asks for a negative offset',
  );
  assert.equal(pager().props['data-history-page'], '1');
});

test('client: an out-of-range page from the host is clamped, never rendered as page 6 of 3 (g-038)', async () => {
  const page = makePage({
    responses: defaultResponses({
      [PATHS.history]: (url) => ({
        payload: historyFixture({
          offset: offsetOf(url) ?? 0,
          pageLimit: 50,
          total: 120,
          pageCount: 3,
          hasMore: (offsetOf(url) ?? 0) + 50 < 120,
          records: [recordOf(1)],
        }),
      }),
    }),
  });
  let tree = await openHistory(page);
  // A host that answers with an offset past the end — the client must clamp the
  // window into the pages that exist rather than render "page 6 / 3".
  page.router.set(PATHS.history, {
    payload: historyFixture({
      offset: 250,
      pageLimit: 50,
      total: 120,
      pageCount: 3,
      hasMore: false,
      records: [recordOf(101)],
    }),
  });
  clickButton(oneBy(tree, 'data-region', 'history-pager'), { 'data-action': 'history-next' });
  tree = await page.flush();
  const pager = oneBy(tree, 'data-region', 'history-pager');
  assert.equal(pager.props['data-history-page'], '3', 'clamped to the last page that exists');
  assert.equal(pager.props['data-history-pages'], '3');
  assert.equal(pager.props['data-history-offset'], '100', 'the window moved to the last page start');
  assert.equal(oneBy(pager, 'data-action', 'history-next').props.disabled, true);
  assert.equal(oneBy(pager, 'data-action', 'history-prev').props.disabled, false, 'the way back is still offered');
  assert.equal(markerOf(tree, 'data-render-state'), 'ok', 'a bad page is clamped, never an error');
  // Stepping back asks for the page that really precedes the clamped one.
  clickButton(pager, { 'data-action': 'history-prev' });
  tree = await page.flush();
  assert.deepEqual(urlsFor(page, PATHS.history).slice(-1), [`${PATHS.history}?layer=user&offset=50`]);
});

test('client: the record list owns the whole panel, and the preview/comparison are viewport modals (g-039 fifth round)', async () => {
  const many = [];
  for (let index = 1; index <= 50; index += 1) many.push(recordOf(index));
  const page = makePage({
    responses: defaultResponses({
      [PATHS.history]: {
        payload: historyFixture({ records: many, total: 5000, pageLimit: 50, offset: 0, pageCount: 100, hasMore: true }),
      },
    }),
  });
  let tree = await openHistory(page);

  // One column: no second column, no detail box beside the list, no wrapping
  // row — the list takes the panel's full width. This replaces the third round's
  // "two viewport-sized columns" case; the coverage (bounded rendering, internal
  // scroll, the page never growing) is the same, the shape is not.
  const tab = oneBy(tree, 'data-region', 'history-tab');
  assert.equal(tab.props['data-history-layout'], 'single');
  assert.equal(tab.props['data-history-columns'], undefined, 'the two-column marker is gone');
  assert.equal(tab.props.style.display, 'flex');
  assert.equal(tab.props.style.flexDirection, 'column');
  assert.equal(tab.props.style.flexWrap, undefined, 'one column needs no wrapping rule');
  assert.equal(tab.props.style.height, `calc(100vh - ${tab.props['data-history-viewport-offset']}px)`);
  assert.equal(tab.props.style.maxHeight, tab.props.style.height, 'the panel is bounded by the viewport');
  for (const region of ['history-list-column', 'history-detail', 'history-detail-box']) {
    assert.equal(
      collect(tree, (node) => node.props && node.props['data-region'] === region).length,
      0,
      `${region} went with the two-column layout`,
    );
  }
  assert.equal(noHistoryModal(tree), true, 'nothing is open on arrival');

  // The log still renders one page inside its own scrolling box…
  const box = oneBy(tree, 'data-region', 'history-list');
  assert.equal(box.props['data-history-list'], 'scroll');
  assert.equal(box.props.style.overflowY, 'auto', 'the box scrolls, the page does not');
  assert.equal(box.props.style.flex, '1 1 auto');
  assert.equal(box.props.style.minHeight, 0);
  assert.equal(box.props.style.height, undefined, 'no fixed height: the viewport is the bound');
  assert.equal(box.props['data-history-box-height'], 'viewport');
  assert.equal(historyRowIds(tree).length, 50, '5000 records on disk, one page in the DOM');

  // …and a completed pair opens the comparison modal over it, which the list
  // behind it does not care about.
  clickNode(historyRowOf(tree, '1'));
  tree = await page.flush();
  clickNode(oneBy(tree, 'data-history-current', 'true'));
  const after = await page.flush();
  assert.ok(oneBy(after, 'data-region', 'history-diff-modal'), 'the comparison lives in a modal');
  assert.equal(
    oneBy(after, 'data-region', 'history-list').props['data-history-list'],
    'scroll',
    'the list is right where it was',
  );
});

// #region g-039: record preview and one-click rollback

/** Every request that is not a plain GET — i.e. every request that could write. */
function mutatingCalls(page) {
  return page.router.calls.filter(
    (call) => call.init && typeof call.init.method === 'string' && call.init.method !== 'GET',
  );
}

test('client: previewing a record opens a modal over the list, and asks the host nothing at all (g-039 fifth round)', async () => {
  const page = makePage({ responses: defaultResponses() });
  let tree = await openHistory(page);
  const modal = () => oneBy(tree, 'data-region', 'history-preview-modal');

  clickButton(historyRowOf(tree, '2'), { 'data-action': 'history-preview', 'data-history-id': '2' });
  tree = await page.flush();

  // Positive: the preview is a viewport overlay (`position: fixed`, centred,
  // role=dialog), so the list underneath keeps the panel's full width and none of
  // this grows the panel.
  const overlay = oneBy(tree, 'data-region', 'history-modal-overlay');
  assert.equal(overlay.props.style.position, 'fixed');
  assert.equal(overlay.props['data-history-modal'], 'history-preview-modal');
  assert.equal(modal().props.role, 'dialog');
  assert.equal(modal().props['aria-modal'], 'true');
  assert.equal(modal().props.style.width, 'min(1040px, 92vw)');
  assert.equal(modal().props.style.height, 'min(82vh, 900px)');
  assert.equal(modal().props.style.maxHeight, 'min(82vh, 900px)');
  assert.equal(modal().props.style.overflowY, 'auto', 'a long preview scrolls inside the dialog');
  const preview = oneBy(modal(), 'data-region', 'history-preview');
  assert.equal(preview.props['data-preview-state'], 'ready');
  assert.equal(preview.props['data-preview-id'], '2');
  // …and the record list is still rendered, full width, behind it.
  assert.equal(oneBy(tree, 'data-region', 'history-list').props['data-history-list'], 'scroll');
  assert.equal(oneBy(tree, 'data-region', 'history-tab').props['data-history-layout'], 'single');

  // The facts that say WHICH version this is… g-044 dropped the `name` field:
  // the section a record was written to is a leftover of the era when sections
  // could be added by hand, the write surface is now the single reserved
  // section, and the list row does not show it either — one rule for both.
  for (const [field, label] of [
    ['action', page.zh.histPreviewAction],
    ['at', page.zh.histPreviewAt],
    ['layer', page.zh.histPreviewLayer],
    ['origin', page.zh.histPreviewOrigin],
    ['note', page.zh.histPreviewNote],
  ]) {
    assert.ok(hasText(oneBy(preview, 'data-preview-field', field), label), `${field} is labelled`);
  }
  assert.equal(
    collect(preview, (node) => node.props && node.props['data-preview-field'] === 'name').length,
    0,
    'the preview carries no section-name field',
  );
  assert.equal(page.zh.histPreviewName, undefined, 'and the copy key is gone, not left as a dead entry');
  assert.equal(
    collect(preview, (node) => node.props && node.props['data-preview-field'] === 'layer' && hasText(node, 'project:alpha')).length,
    0,
    'and the row\'s section name is not smuggled into another field',
  );
  assert.ok(hasText(oneBy(preview, 'data-preview-field', 'layer'), page.zh.ovUser));
  assert.ok(hasText(oneBy(preview, 'data-preview-field', 'origin'), 'import'));
  assert.ok(hasText(oneBy(preview, 'data-preview-field', 'note'), 'import mode=merge status=replaced'));
  // …the content on both sides of that write…
  assert.equal(oneBy(preview, 'data-preview-text', 'before').props['data-preview-bytes'], '10');
  assert.ok(hasText(oneBy(preview, 'data-preview-text', 'before'), 'alpha base'));
  assert.ok(hasText(oneBy(preview, 'data-preview-text', 'after'), 'alpha overridden'));
  // …and the whole-layer snapshot that version carried.
  assert.equal(oneBy(preview, 'data-preview-snapshot-count', '1').props['data-preview-snapshot-count'], '1');
  assert.equal(oneBy(preview, 'data-preview-snapshot', 'project:alpha').props['data-preview-snapshot-action'], 'replace');
  assert.ok(
    hasText(
      oneBy(preview, 'data-preview-snapshot', 'project:alpha'),
      fillText(page.zh.histPreviewSnapshotEntry, { name: 'project:alpha', action: 'replace', bytes: 16 }),
    ),
  );
  // g-044: an entry says what the snapshot holds, never which section it holds —
  // the same rule the row and the field list follow. The name is still the
  // node's `data-preview-snapshot`, which is what the lookup above uses.
  assert.equal(
    strings(oneBy(preview, 'data-preview-snapshot', 'project:alpha')).join(' ').includes('project:alpha'),
    false,
    'the snapshot entry renders no section name',
  );

  // The preview is a read of what is already on screen: no write of any kind,
  // and no request to the route a rollback would use.
  assert.deepEqual(mutatingCalls(page), [], 'a preview writes nothing');
  assert.deepEqual(urlsFor(page, PATHS.rollback), [], 'and never touches the rollback route');

  // The explicit close entry point is a button in the dialog's head…
  const close = oneBy(modal(), 'data-action', 'history-modal-close');
  assert.equal(close.props['aria-label'], page.zh.histModalClose);
  clickButton(modal(), { 'data-action': 'history-modal-close' });
  tree = await page.flush();
  assert.equal(noHistoryModal(tree), true, 'the modal is gone');
  assert.equal(
    collect(tree, (node) => node.props && node.props['data-region'] === 'history-preview').length,
    0,
    'and so is everything it rendered',
  );

  // …and opening it again is one click, with no toggle to reason about.
  clickButton(historyRowOf(tree, '2'), { 'data-action': 'history-preview', 'data-history-id': '2' });
  tree = await page.flush();
  assert.equal(oneBy(tree, 'data-region', 'history-preview').props['data-preview-state'], 'ready');
});

test('client: a page turn keeps the preview modal open, and a record it no longer holds says so (g-039 fifth round)', async () => {
  const page = makePage({
    useSessions: sessionsHook(SESSIONS_STATE),
    responses: defaultResponses({ [PATHS.history]: twoPageHistory }),
  });
  let tree = await openHistory(page);
  clickButton(historyRowOf(tree, '2'), { 'data-action': 'history-preview', 'data-history-id': '2' });
  tree = await page.flush();
  assert.equal(oneBy(tree, 'data-region', 'history-preview').props['data-preview-state'], 'ready');

  // Paging does **not** reset it — the same rule the comparison selection
  // follows (§13.3) — so a page that no longer holds the record has to say that
  // rather than render an empty dialog.
  clickButton(oneBy(tree, 'data-region', 'history-pager'), { 'data-action': 'history-next' });
  tree = await page.flush();
  assert.equal(oneBy(tree, 'data-region', 'history-pager').props['data-history-offset'], '1');
  const modal = oneBy(tree, 'data-region', 'history-preview-modal');
  assert.equal(oneBy(modal, 'data-region', 'history-preview').props['data-preview-state'], 'missing');
  assert.ok(oneBy(modal, 'data-preview-missing', 'true'));
  // …and the way out is still the explicit close.
  clickButton(modal, { 'data-action': 'history-modal-close' });
  tree = await page.flush();
  assert.equal(noHistoryModal(tree), true);
});

test('client: a rollback asks first, states that it cannot be undone, then refreshes log and value (g-039)', async () => {
  const page = makePage({ responses: defaultResponses() });
  let tree = await openHistory(page);

  clickButton(historyRowOf(tree, '1'), { 'data-action': 'history-rollback', 'data-history-id': '1' });
  tree = await page.flush();

  // The second confirmation (CONTRACT §13.5): the version it will apply, and the
  // irreversible statement — and still no write at all.
  const card = oneBy(oneBy(tree, 'data-region', 'confirm-overlay'), 'data-region', 'confirm');
  assert.equal(card.props['data-confirm-kind'], 'rollback');
  assert.ok(hasText(oneBy(card, 'data-role', 'confirm-body'), '#1'));
  assert.ok(hasText(oneBy(card, 'data-role', 'confirm-irreversible'), page.zh.resetIrreversible));
  assert.deepEqual(mutatingCalls(page), [], 'asking is not writing');
  assert.deepEqual(urlsFor(page, PATHS.rollback), [], 'and the question costs no request');

  // Cancelling writes nothing either.
  clickButton(card, { 'data-action': 'confirm-no' });
  tree = await page.flush();
  assert.equal(collect(tree, (node) => node.props && node.props['data-region'] === 'confirm-overlay').length, 0);
  assert.deepEqual(mutatingCalls(page), []);

  clickButton(historyRowOf(tree, '1'), { 'data-action': 'history-rollback', 'data-history-id': '1' });
  tree = await page.flush();
  clickButton(oneBy(tree, 'data-region', 'confirm-overlay'), { 'data-action': 'confirm-yes' });
  tree = await page.flush();

  // Exactly one POST, to the documented route, carrying the layer's own scope
  // and the version.
  const posts = mutatingCalls(page);
  assert.equal(posts.length, 1);
  assert.equal(posts[0].url, `${PATHS.rollback}?layer=user`);
  assert.deepEqual(JSON.parse(posts[0].init.body), { layer: 'user', seq: 1 });
  assert.ok(hasText(tree, fillText(page.zh.histRollbackDone, { id: '1' })));

  // The write invalidated the page's data, so it is re-read from the host rather
  // than patched: the log comes back at page 1 (the file changed under the
  // reader) and the current value is read again, both **after** the POST.
  //
  // The write bumps `reload`, and the re-reads belong to the render that bump
  // schedules — exactly as React runs the effects of the render that changed a
  // dependency — so one more flush is what a real page does next (review R3).
  tree = await page.flush();
  assert.deepEqual(urlsFor(page, PATHS.history).slice(-1), [`${PATHS.history}?layer=user&offset=0`]);
  const posted = page.router.calls.findIndex((call) => call.init && call.init.method === 'POST');
  const afterWrite = page.router.calls.slice(posted + 1).map((call) => call.url);
  assert.equal(posted >= 0, true, 'the rollback really was sent');
  assert.ok(afterWrite.some((url) => url.startsWith(PATHS.history)), 'the log is re-read after the write');
  assert.ok(afterWrite.some((url) => url.startsWith(PATHS.snapshot)), 'the current value is re-read after the write');
  assert.ok(afterWrite.some((url) => url.startsWith(PATHS.overrides)));
  assert.equal(collect(tree, (node) => node.props && node.props['data-region'] === 'history-preview').length, 0);
});

// #region g-049: the editor draft when an operation changes the stored text

/** Run one confirmed rollback of `#1` from the history tab. */
async function rollbackFirst(page) {
  let tree = await openHistory(page);
  clickButton(historyRowOf(tree, '1'), { 'data-action': 'history-rollback', 'data-history-id': '1' });
  tree = await page.flush();
  clickButton(oneBy(tree, 'data-region', 'confirm-overlay'), { 'data-action': 'confirm-yes' });
  return page.flush();
}

test('client: an operation that changes the stored text drops a draft holding nothing new (g-049)', async () => {
  const page = makePage({ responses: defaultResponses() });
  let tree = await page.flush();
  const stored = oneBy(tree, 'data-role', 'mine-text').props.value;
  // A draft equal to the stored text is not unsaved work: the reader typed
  // nothing new, so the editor may follow the value the operation produced.
  typeInto(tree, 'mine-text', stored);
  tree = await page.flush();
  assert.equal(oneBy(tree, 'data-role', 'mine-text').props.value, stored);

  tree = await rollbackFirst(page);
  assert.ok(hasText(tree, fillText(page.zh.histRollbackDone, { id: '1' })));
  assert.equal(
    hasText(tree, page.zh.mineDraftKept),
    false,
    'a draft that only repeated the stored text is dropped without a warning',
  );
});

test('client: a rollback keeps an unsaved draft and says so in the notice (g-049)', async () => {
  const page = makePage({ responses: defaultResponses() });
  let tree = await page.flush();
  const draft = 'a draft the reader has not saved';
  typeInto(tree, 'mine-text', draft);
  tree = await page.flush();

  tree = await rollbackFirst(page);
  // The success copy is still the rollback's own, with the draft warning beside
  // it: never a silent overwrite of what the reader typed (§15.4).
  assert.ok(hasText(tree, fillText(page.zh.histRollbackDone, { id: '1' })));
  assert.ok(hasText(tree, page.zh.mineDraftKept), 'the notice says the unsaved text is still there');

  // …and it really is: coming back to the tab shows the draft, not the stored text.
  tree = await openTab(page, 'mine', tree);
  assert.equal(oneBy(tree, 'data-role', 'mine-text').props.value, draft);
});

test('client: a whole-layer reset and an applied import report a kept draft the same way (g-049)', async () => {
  // Both go through the same reconciliation: one confirmation each, and the
  // draft warning is appended only when the draft held unsaved work.
  const reset = makePage({ responses: defaultResponses() });
  let tree = await reset.flush();
  typeInto(tree, 'mine-text', 'kept across the layer reset');
  tree = await reset.flush();
  tree = await openAdvanced(reset);
  clickButton(tree, { 'data-action': 'reset-layer' });
  tree = await reset.flush();
  clickButton(oneBy(tree, 'data-region', 'confirm-overlay'), { 'data-action': 'confirm-yes' });
  tree = await reset.flush();
  assert.ok(hasText(tree, reset.zh.mineDraftKept), 'the layer reset names the kept draft');

  const imported = makePage({ responses: defaultResponses() });
  tree = await imported.flush();
  typeInto(tree, 'mine-text', 'kept across the import');
  tree = await imported.flush();
  tree = await openBackup(imported);
  typeInto(tree, 'import-text', JSON.stringify({ schema: 'dsh-prompt-setting/export', version: 1, layers: { user: { overrides: [] } } }));
  tree = await imported.flush();
  clickButton(tree, { 'data-action': 'import-preview' });
  tree = await imported.flush();
  clickButton(tree, { 'data-action': 'import-apply' });
  tree = await imported.flush();
  clickButton(oneBy(tree, 'data-region', 'confirm-overlay'), { 'data-action': 'confirm-yes' });
  tree = await imported.flush();
  assert.ok(hasText(tree, imported.zh.mineDraftKept), 'the applied import names the kept draft');
});

// #endregion

test('client: a refused rollback reports the host answer and leaves the log untouched (g-039)', async () => {
  const page = makePage({
    responses: defaultResponses({
      [PATHS.rollback]: {
        status: 409,
        payload: {
          ok: false,
          code: 'history-snapshot-missing',
          message: 'history record #1 carries no whole-layer snapshot, so it cannot be restored safely',
        },
      },
    }),
  });
  let tree = await openHistory(page);
  // A preview is open first: a refused write must not move the reader's view.
  clickButton(historyRowOf(tree, '1'), { 'data-action': 'history-preview', 'data-history-id': '1' });
  tree = await page.flush();
  assert.equal(oneBy(tree, 'data-region', 'history-preview').props['data-preview-state'], 'ready');

  clickButton(historyRowOf(tree, '1'), { 'data-action': 'history-rollback', 'data-history-id': '1' });
  tree = await page.flush();
  clickButton(oneBy(tree, 'data-region', 'confirm-overlay'), { 'data-action': 'confirm-yes' });
  tree = await page.flush();
  assert.equal(markerOf(tree, 'data-render-state'), 'ok', 'a refusal is a notice, not a broken page');
  assert.ok(hasText(tree, page.zh.histRollbackFailed.replace('{reason}', '')), 'the failure is reported');
  assert.equal(oneBy(tree, 'data-notice', 'error').props['data-notice'], 'error');
  // Nothing changed on disk, so nothing is reset: unlike the success path (which
  // clears the view explicitly), the preview survives a refusal untouched.
  assert.equal(
    oneBy(tree, 'data-region', 'history-preview').props['data-preview-state'],
    'ready',
    'a refused rollback leaves the view exactly as it was',
  );
});

test('client: preview and confirmation both state that only 「我的 Prompt」 is restored (g-039 rework)', async () => {
  const page = makePage({ responses: defaultResponses() });
  let tree = await openHistory(page);

  // The fixture's `#2` snapshot names one *other* section, so the page has a
  // version to warn about.
  clickButton(historyRowOf(tree, '2'), { 'data-action': 'history-preview', 'data-history-id': '2' });
  tree = await page.flush();
  const preview = oneBy(tree, 'data-region', 'history-preview');
  const policy = oneBy(preview, 'data-preview-policy', 'reserved-only');
  assert.equal(policy.props['data-preview-policy'], 'reserved-only');
  assert.ok(hasText(policy, page.zh.histPreviewPolicy), 'the preview states the scope of a rollback');
  assert.equal(
    oneBy(preview, 'data-preview-foreign', '1').props['data-preview-foreign'],
    '1',
    'a version that overrode another section is counted',
  );
  assert.ok(hasText(oneBy(preview, 'data-preview-foreign', '1'), fillText(page.zh.histRollbackForeign, { n: 1 })));

  // The confirmation repeats both sentences: nobody confirms the write without
  // seeing what it does and does not restore.
  clickButton(historyRowOf(tree, '2'), { 'data-action': 'history-rollback', 'data-history-id': '2' });
  tree = await page.flush();
  const card = oneBy(oneBy(tree, 'data-region', 'confirm-overlay'), 'data-region', 'confirm');
  assert.equal(card.props['data-confirm-kind'], 'rollback');
  const body = oneBy(card, 'data-role', 'confirm-body');
  assert.ok(hasText(body, page.zh.histRollbackScope), 'the scope is stated');
  assert.ok(hasText(body, fillText(page.zh.histRollbackForeign, { n: 1 })), '…and what is NOT restored');
  assert.ok(hasText(oneBy(card, 'data-role', 'confirm-irreversible'), page.zh.resetIrreversible));
  assert.deepEqual(mutatingCalls(page), [], 'still nothing is written');

  // A version that overrode nothing else states the scope and carries no
  // warning at all.
  clickButton(card, { 'data-action': 'confirm-no' });
  tree = await page.flush();
  clickButton(historyRowOf(tree, '1'), { 'data-action': 'history-preview', 'data-history-id': '1' });
  tree = await page.flush();
  const second = oneBy(tree, 'data-region', 'history-preview');
  assert.ok(hasText(oneBy(second, 'data-preview-policy', 'reserved-only'), page.zh.histPreviewPolicy));
  assert.equal(
    collect(second, (node) => node.props && node.props['data-preview-foreign'] !== undefined).length,
    0,
    'no other section means no warning',
  );
});

test('client: clicking rows builds the pair and opens the comparison modal, which closing keeps (g-039 fifth round)', async () => {
  const records = [recordOf(3), recordOf(2), recordOf(1)];
  const page = makePage({
    responses: defaultResponses({
      [PATHS.history]: {
        payload: historyFixture({ records, total: 3, pageLimit: 20, offset: 0, pageCount: 1, hasMore: false }),
      },
    }),
  });
  let tree = await openHistory(page);
  const diffCalls = () => urlsFor(page, PATHS.diff).length;
  const closeDiff = () => {
    clickButton(oneBy(tree, 'data-region', 'history-diff-modal'), { 'data-action': 'history-modal-close' });
  };

  // The first row fills `from` only: no request, and nothing opens.
  assert.equal(typeof historyRowOf(tree, '3').props.onClick, 'function');
  clickNode(historyRowOf(tree, '3'));
  tree = await page.flush();
  assert.equal(historyRowOf(tree, '3').props['data-history-selected'], 'from');
  assert.equal(diffCalls(), 0, 'a half-made selection is not a request');
  assert.equal(noHistoryModal(tree), true, 'and not a modal either');
  assert.equal(typeof historyRowOf(tree, '3').props['data-history-pick-hint'], 'string');

  // The second row completes the pair: the request fires and the modal opens by
  // itself.
  clickNode(historyRowOf(tree, '2'));
  tree = await page.flush();
  assert.equal(historyRowOf(tree, '3').props['data-history-selected'], 'from');
  assert.equal(historyRowOf(tree, '2').props['data-history-selected'], 'to');
  assert.deepEqual(urlsFor(page, PATHS.diff).slice(-1), [`${PATHS.diff}?layer=user&from=3&to=2`]);
  assert.ok(oneBy(tree, 'data-region', 'history-diff-modal'), 'the comparison opens on its own');

  // Closing it keeps the selection: the pair is the reader's, the modal is only
  // how they were looking at it.
  closeDiff();
  tree = await page.flush();
  assert.equal(noHistoryModal(tree), true);
  assert.equal(historyRowOf(tree, '3').props['data-history-selected'], 'from', 'the pair survives the close');
  assert.equal(historyRowOf(tree, '2').props['data-history-selected'], 'to');

  // A third row slides the window and re-opens the modal on the new pair.
  clickNode(historyRowOf(tree, '1'));
  tree = await page.flush();
  assert.equal(historyRowOf(tree, '3').props['data-history-selected'], '');
  assert.equal(historyRowOf(tree, '2').props['data-history-selected'], 'from');
  assert.equal(historyRowOf(tree, '1').props['data-history-selected'], 'to');
  assert.deepEqual(urlsFor(page, PATHS.diff).slice(-1), [`${PATHS.diff}?layer=user&from=2&to=1`]);
  assert.ok(oneBy(tree, 'data-region', 'history-diff-modal'), 'and the modal comes back with it');

  // g-039 sixth round: there are no per-row side buttons. Clearing (in the list's
  // tool row) empties the pair, and picking starts over from the rows.
  closeDiff();
  tree = await page.flush();
  clickButton(tree, { 'data-action': 'diff-clear' });
  tree = await page.flush();
  assert.deepEqual(selectedHistoryRows(tree), []);
  clickNode(historyRowOf(tree, '3'));
  tree = await page.flush();
  assert.equal(historyRowOf(tree, '3').props['data-history-selected'], 'from');
  assert.equal(noHistoryModal(tree), true, 'one side is not a comparison');
});

test('client: clearing the comparison closes the modal and resets the pair (g-039 fifth round)', async () => {
  const page = makePage({ responses: defaultResponses() });
  let tree = await openHistory(page);
  clickNode(historyRowOf(tree, '2'));
  tree = await page.flush();
  clickNode(historyRowOf(tree, '1'));
  tree = await page.flush();
  const modal = () => oneBy(tree, 'data-region', 'history-diff-modal');
  // g-039 sixth round: the clear control is in the LIST, never inside the dialog.
  assert.equal(oneBy(tree, 'data-action', 'diff-clear').props.disabled, false);

  clickButton(tree, { 'data-action': 'diff-clear' });
  tree = await page.flush();
  assert.equal(noHistoryModal(tree), true, 'the modal goes with the comparison');
  assert.equal(collect(tree, (node) => node.props && node.props['data-region'] === 'history-diff').length, 0);
  assert.deepEqual(selectedHistoryRows(tree), [], 'no row claims a side any more');
  assert.equal(historyRowOf(tree, 'current').props['data-history-selected'], 'to', 'back to the default pair');

  // …and picking again works exactly as it did the first time.
  clickNode(historyRowOf(tree, '2'));
  tree = await page.flush();
  clickNode(historyRowOf(tree, '1'));
  tree = await page.flush();
  assert.equal(historyRowOf(tree, '2').props['data-history-selected'], 'from');
  assert.ok(oneBy(tree, 'data-region', 'history-diff-modal'));
});

test('client: at most one modal is open, and Esc closes it (g-039 fifth round)', async () => {
  const listeners = {};
  const page = makePage({
    window: {
      addEventListener: (type, fn) => {
        listeners[type] = fn;
      },
      removeEventListener: (type) => {
        delete listeners[type];
      },
    },
    responses: defaultResponses(),
  });
  let tree = await openHistory(page);
  const countOf = (region) => collect(tree, (node) => node.props && node.props['data-region'] === region).length;

  // A preview.
  clickButton(historyRowOf(tree, '2'), { 'data-action': 'history-preview', 'data-history-id': '2' });
  tree = await page.flush();
  assert.equal(countOf('history-preview-modal'), 1);
  assert.equal(countOf('history-diff-modal'), 0, 'the comparison is not open at the same time');

  // Esc is the keyboard half of the close entry point.
  assert.equal(typeof listeners.keydown, 'function', 'the page listens for Esc while a modal is open');
  listeners.keydown({ key: 'Escape' });
  tree = await page.flush();
  assert.equal(noHistoryModal(tree), true);

  // A complete pair opens the comparison instead — still at most one modal.
  clickNode(historyRowOf(tree, '2'));
  tree = await page.flush();
  clickNode(historyRowOf(tree, '1'));
  tree = await page.flush();
  assert.equal(countOf('history-diff-modal'), 1);
  assert.equal(countOf('history-preview-modal'), 0, 'the preview modal is not behind it');

  clickButton(oneBy(tree, 'data-region', 'history-diff-modal'), { 'data-action': 'history-modal-close' });
  tree = await page.flush();
  assert.equal(noHistoryModal(tree), true);
  // Esc with nothing open changes nothing (and must not throw).
  if (typeof listeners.keydown === 'function') listeners.keydown({ key: 'Escape' });
  tree = await page.flush();
  assert.equal(noHistoryModal(tree), true);
  assert.equal(markerOf(tree, 'data-render-state'), 'ok');
});

test('client: switching the layer or the scope resets the modal with the selection (g-039 fifth round)', async () => {
  const page = makePage({
    useSessions: sessionsHook(SESSIONS_STATE),
    responses: defaultResponses(),
  });
  let tree = await openHistory(page);

  // Preview open, then a layer switch: the modal describes a record of the old
  // file, so it goes with everything else that pointed into it.
  clickButton(historyRowOf(tree, '2'), { 'data-action': 'history-preview', 'data-history-id': '2' });
  tree = await page.flush();
  assert.equal(oneBy(tree, 'data-region', 'history-preview-modal').props.role, 'dialog');
  clickTab(tree, 'history-layer', 'workspace');
  tree = await page.flush();
  assert.equal(noHistoryModal(tree), true, 'a layer switch closes the modal');
  assert.equal(
    collect(tree, (node) => node.props && node.props['data-region'] === 'history-preview').length,
    0,
    'and drops the record it was showing',
  );
  assert.deepEqual(selectedHistoryRows(tree), []);
  assert.equal(oneBy(tree, 'data-region', 'history-pager').props['data-history-offset'], '0');

  // The same rule for the scope: a different workspace is a different file.
  clickTab(tree, 'history-layer', 'user');
  tree = await page.flush();
  clickNode(historyRowOf(tree, '2'));
  tree = await page.flush();
  clickNode(historyRowOf(tree, '1'));
  tree = await page.flush();
  assert.ok(oneBy(tree, 'data-region', 'history-diff-modal'), 'a comparison is open');
  clickButton(tree, { 'data-action': 'history-scope-toggle' });
  tree = await page.flush();
  clickButton(tree, { 'data-role': 'history-scope-option', 'data-history-scope-option': 's1' });
  tree = await page.flush();
  assert.equal(oneBy(tree, 'data-region', 'history-scope').props['data-history-scope-value'], 's1');
  assert.equal(noHistoryModal(tree), true, 'a scope switch closes the modal too');
  assert.deepEqual(selectedHistoryRows(tree), [], 'the old selection is void in the new file');
});

test('client: an open modal locks the page behind it, and unlocks it exactly (g-039 fifth round)', async () => {
  const body = { style: { overflow: 'visible' } };
  const page = makePage({ document: { body }, responses: defaultResponses() });
  let tree = await openHistory(page);
  assert.equal(body.style.overflow, 'visible', 'nothing is locked before anything opens');

  clickButton(historyRowOf(tree, '2'), { 'data-action': 'history-preview', 'data-history-id': '2' });
  tree = await page.flush();
  const modal = oneBy(tree, 'data-region', 'history-preview-modal');
  // The overlay is fixed and the dialog is capped to the viewport, so a long
  // preview scrolls inside the dialog and never the page behind it…
  assert.equal(oneBy(tree, 'data-region', 'history-modal-overlay').props.style.position, 'fixed');
  assert.equal(modal.props.style.height, 'min(82vh, 900px)');
  assert.equal(modal.props.style.maxHeight, 'min(82vh, 900px)');
  assert.equal(modal.props.style.overflowY, 'auto');
  // …and the page behind it is locked outright.
  assert.equal(body.style.overflow, 'hidden', 'the page behind the modal cannot scroll');

  clickButton(modal, { 'data-action': 'history-modal-close' });
  tree = await page.flush();
  assert.equal(noHistoryModal(tree), true);
  assert.equal(body.style.overflow, 'visible', 'and the previous value is restored exactly');

  // The comparison modal locks it the same way.
  clickNode(historyRowOf(tree, '2'));
  tree = await page.flush();
  clickNode(historyRowOf(tree, '1'));
  tree = await page.flush();
  assert.ok(oneBy(tree, 'data-region', 'history-diff-modal'));
  assert.equal(body.style.overflow, 'hidden');
});

test('client: a modal closes from its top-right corner, and explains nothing inside (g-039 sixth round)', async () => {
  const page = makePage({ responses: defaultResponses() });
  let tree = await openHistory(page);
  clickButton(historyRowOf(tree, '2'), { 'data-action': 'history-preview', 'data-history-id': '2' });
  tree = await page.flush();
  const dialog = oneBy(tree, 'data-region', 'history-preview-modal');
  // The dialog is the positioning context, and the button is anchored in its
  // corner: it cannot drift with the title or the scroll position.
  assert.equal(dialog.props.style.position, 'relative');
  const close = oneBy(dialog, 'data-action', 'history-modal-close');
  assert.equal(close.props.style.position, 'absolute');
  assert.equal(close.props.style.top, 10);
  assert.equal(close.props.style.right, 10);
  assert.equal(close.props['aria-label'], page.zh.histModalClose);
  // …and the how-to sentence lives in the list, never inside a dialog.
  assert.equal(hasText(dialog, page.zh.histCompareHint), false, 'no how-to copy inside the dialog');
  assert.equal(
    collect(dialog, (node) => node.props && node.props['data-role'] === 'history-compare-hint').length,
    0,
  );

  clickButton(dialog, { 'data-action': 'history-modal-close' });
  tree = await page.flush();
  assert.equal(noHistoryModal(tree), true, 'the corner button closes it');

  // The comparison dialog is built the same way.
  clickNode(historyRowOf(tree, '2'));
  tree = await page.flush();
  clickNode(historyRowOf(tree, '1'));
  tree = await page.flush();
  const diff = oneBy(tree, 'data-region', 'history-diff-modal');
  assert.equal(oneBy(diff, 'data-action', 'history-modal-close').props.style.position, 'absolute');
  assert.equal(hasText(diff, page.zh.histCompareHint), false);
});

test('client: clearing the comparison lives in the list, never in the dialog (g-039 sixth round)', async () => {
  const page = makePage({ responses: defaultResponses() });
  let tree = await openHistory(page);
  clickNode(historyRowOf(tree, '2'));
  tree = await page.flush();
  clickNode(historyRowOf(tree, '1'));
  tree = await page.flush();
  const dialog = oneBy(tree, 'data-region', 'history-diff-modal');

  // Negative: the dialog holds no control that acts on the list's selection.
  assert.equal(
    collect(dialog, (node) => node.props && node.props['data-action'] === 'diff-clear').length,
    0,
    'the dialog carries no diff-clear',
  );
  // Positive: the list has its own tool row, and that control works.
  const tools = oneBy(tree, 'data-region', 'history-diff-tools');
  assert.equal(oneBy(tools, 'data-action', 'diff-clear').props.disabled, false);
  clickButton(tools, { 'data-action': 'diff-clear' });
  tree = await page.flush();
  assert.equal(noHistoryModal(tree), true, 'clearing closes the dialog');
  assert.deepEqual(selectedHistoryRows(tree), [], 'and empties the pair');
  assert.equal(historyRowOf(tree, 'current').props['data-history-selected'], 'to', 'back to the default pair');
});

test('client: the preview dialog renders a timestamp the way a list row does (g-039 sixth round)', async () => {
  const page = makePage({ responses: defaultResponses() });
  let tree = await openHistory(page);
  const expected = localStampOf('2024-01-02T10:00:00.000Z');
  assert.ok(hasText(historyRowOf(tree, '2'), expected), 'the row shows the reader-zone stamp');

  clickButton(historyRowOf(tree, '2'), { 'data-action': 'history-preview', 'data-history-id': '2' });
  tree = await page.flush();
  const value = oneBy(oneBy(tree, 'data-region', 'history-preview'), 'data-preview-field', 'at');
  assert.ok(hasText(value, expected), 'and so does the dialog, character for character');
  assert.equal(
    strings(value).join(' ').includes('2024-01-02T10:00:00.000Z'),
    false,
    'the raw UTC string is never rendered as the value',
  );
  // …it is still reachable as the node's `title`, exactly as on a row.
  const titled = oneBy(value, 'title', '2024-01-02T10:00:00.000Z');
  assert.equal(titled.props.title, '2024-01-02T10:00:00.000Z');
});

test('client: rows have no from/to buttons, and the live value is picked by clicking it (g-039 sixth round)', async () => {
  const page = makePage({ responses: defaultResponses() });
  let tree = await openHistory(page);
  // Negative: the per-row side buttons are gone from every row, the live-value
  // row included.
  for (const action of ['diff-from', 'diff-to']) {
    assert.equal(
      collect(tree, (node) => node.props && node.props['data-action'] === action).length,
      0,
      `${action} is gone`,
    );
  }
  // Positive: 「当前生效值」 is a pick control like any row…
  const current = historyRowOf(tree, 'current');
  assert.equal(current.props['data-action'], 'history-row-pick');
  assert.equal(current.props.style.cursor, 'pointer');
  assert.equal(typeof current.props.onClick, 'function');
  // …so one record plus the live value is a comparison, in two clicks.
  clickNode(historyRowOf(tree, '1'));
  tree = await page.flush();
  assert.equal(historyRowOf(tree, '1').props['data-history-selected'], 'from');
  assert.equal(noHistoryModal(tree), true, 'one side is not a comparison');
  clickNode(historyRowOf(tree, 'current'));
  tree = await page.flush();
  assert.equal(historyRowOf(tree, 'current').props['data-history-selected'], 'to');
  assert.deepEqual(urlsFor(page, PATHS.diff).slice(-1), [`${PATHS.diff}?layer=user&from=1&to=current`]);
});

test('client: the list states how to compare, right below the scope sentence (g-039 sixth round)', async () => {
  const page = makePage({ responses: defaultResponses() });
  const tree = await openHistory(page);
  const scope = oneBy(tree, 'data-region', 'history-scope');
  const hint = oneBy(scope, 'data-role', 'history-compare-hint');
  assert.ok(hasText(hint, page.zh.histCompareHint), 'the how-to line is there, in the reader\'s language');
  // Both sentences still exist, in this order — but since g-044 they share one
  // wrapping flex row (`key: 'scope-lines'`) instead of being two stacked
  // siblings: three stacked lines above the list were three rows of history the
  // reader never got to see.
  const lines = oneBy(scope, 'key', 'scope-lines');
  const kids = Array.isArray(lines.props.children) ? lines.props.children : [lines.props.children];
  const order = kids
    .filter((kid) => kid && kid.props && (kid.props['data-role'] === 'history-scope-note' || kid.props['data-role'] === 'history-compare-hint'))
    .map((kid) => kid.props['data-role']);
  assert.deepEqual(order, ['history-scope-note', 'history-compare-hint']);
  assert.equal(lines.props.style.display, 'flex', 'one line, not three');
  assert.equal(lines.props.style.flexWrap, 'wrap', 'and it wraps instead of overflowing');
  // The comparison's own control sits next to the list, not in a dialog.
  assert.ok(oneBy(oneBy(tree, 'data-region', 'history-diff-tools'), 'data-action', 'diff-clear'));
  assert.equal(noHistoryModal(tree), true);
});

// #region g-039 fourth round: the panel height is measured, not guessed

/**
 * A fake panel element whose geometry a measuring case can pin.
 *
 * The double renders no DOM, so a case that wants the measuring path hands the
 * page this instead: an element with a `getBoundingClientRect` and (by default)
 * one scrollable ancestor above it. `scroller: false` models the other shape —
 * no scrollable ancestor, so the viewport is the boundary.
 * @param options - `top`, `scrollerBottom`, `scroller`.
 * @returns `{panel, ancestor}`.
 */
function measuredPanel({ top = 200, scrollerBottom = 900, scroller = true } = {}) {
  // Mutable, so a case can move the world and ask for a re-measure.
  const state = { top, scrollerBottom };
  const ancestor = {
    getBoundingClientRect: () => ({
      top: 0,
      bottom: state.scrollerBottom,
      left: 0,
      right: 700,
      width: 700,
      height: state.scrollerBottom,
    }),
  };
  return {
    ancestor,
    state,
    panel: {
      parentElement: scroller ? ancestor : null,
      getBoundingClientRect: () => ({ top: state.top, bottom: state.top + 100, left: 0, right: 700, width: 700, height: 100 }),
    },
  };
}

test('client: the panel height resolver measures the boundary, clamps and falls back (g-039 fourth round)', () => {
  const resolve = loadClient('ok').module.__internals.historyPanelHeight;
  assert.equal(typeof resolve, 'function');
  // The resolver runs inside the sandbox realm, so a case compares its answer as
  // plain text rather than as an object built in a different realm.
  const shape = (value) => `${String(value.height)}/${String(value.source)}`;

  // Measured: the room between the panel's top and the bottom of the thing that
  // would scroll, minus the gap.
  assert.equal(shape(resolve({ panelTop: 200, boundaryBottom: 900, viewportHeight: 1200, minHeight: 320, gap: 16 })), '684/measured');
  // No scrollable ancestor is not a failure — the viewport is the boundary that
  // always exists in a browser.
  assert.equal(shape(resolve({ panelTop: 200, boundaryBottom: null, viewportHeight: 1200, minHeight: 320, gap: 16 })), '984/measured');
  // The gap is real, and it is subtracted BEFORE the clamp.
  assert.equal(shape(resolve({ panelTop: 100, boundaryBottom: 500, viewportHeight: 1200, minHeight: 320, gap: 0 })), '400/measured');
  assert.equal(shape(resolve({ panelTop: 100, boundaryBottom: 500, viewportHeight: 1200, minHeight: 320, gap: 40 })), '360/measured');
  // A panel pushed far down is clamped UP to the floor, never to a negative box.
  assert.equal(shape(resolve({ panelTop: 900, boundaryBottom: 950, viewportHeight: 1200, minHeight: 320, gap: 16 })), '320/measured');
  // An unusable floor falls back to the shipped minimum rather than to 0, and a
  // missing gap is no gap.
  assert.equal(shape(resolve({ panelTop: 100, boundaryBottom: 300, viewportHeight: 1200, minHeight: 0, gap: 0 })), '320/measured');
  assert.equal(shape(resolve({ panelTop: 100, boundaryBottom: 300, viewportHeight: 1200 })), '320/measured');

  // Unusable inputs ⇒ the constant path, never a nonsense number.
  for (const inputs of [
    {},
    null,
    { panelTop: 0, boundaryBottom: 900, viewportHeight: 1200 },
    { panelTop: null, boundaryBottom: 900, viewportHeight: 1200 },
    { panelTop: Number.NaN, boundaryBottom: 900, viewportHeight: 1200 },
    { panelTop: 200 },
    { panelTop: 200, boundaryBottom: 0, viewportHeight: 0 },
    { panelTop: 200, boundaryBottom: null, viewportHeight: null },
    // A boundary that is not below the panel is not a height either.
    { panelTop: 500, boundaryBottom: 500, viewportHeight: 1200, minHeight: 320, gap: 16 },
    { panelTop: 500, boundaryBottom: 100, viewportHeight: 1200, minHeight: 320, gap: 16 },
  ]) {
    assert.equal(shape(resolve(inputs)), 'null/fallback', JSON.stringify(inputs));
  }
});

test('client: a measured panel renders the measured height, and says where it came from (g-039 fourth round)', async () => {
  const { panel, ancestor } = measuredPanel({ top: 200, scrollerBottom: 900 });
  const page = makePage({
    refs: [panel],
    window: {
      innerHeight: 1200,
      getComputedStyle: (node) => ({ overflowY: node === ancestor ? 'auto' : 'visible' }),
    },
    responses: defaultResponses(),
  });
  const tree = await openHistory(page);
  const tab = oneBy(tree, 'data-region', 'history-tab');
  // 900 (the scrollable ancestor's bottom) − 200 (the panel's top) − 8 (the gap;
  // halved from 16 in g-044 — it is subtracted from a measured room, so the
  // panel simply gets those pixels).
  assert.equal(tab.props['data-history-height-source'], 'measured');
  assert.equal(tab.props['data-history-panel-height'], '692');
  assert.equal(tab.props.style.height, '692px');
  assert.equal(tab.props.style.maxHeight, '692px');
  assert.equal(tab.props.style.minHeight, 320, 'the floor stays whatever the measurement says');
  // The layout itself is untouched by the measuring: one column, and the record
  // box filling whatever height is left.
  assert.equal(tab.props.style.flexDirection, 'column');
  assert.equal(tab.props['data-history-layout'], 'single');
  assert.equal(oneBy(tree, 'data-region', 'history-list').props.style.flex, '1 1 auto');
  assert.equal(oneBy(tree, 'data-region', 'history-list').props.style.minHeight, 0);
});

test('client: a window resize re-measures the panel, and still nothing else moves (g-039 fourth round)', async () => {
  const { panel, ancestor, state } = measuredPanel({ top: 200, scrollerBottom: 900 });
  const listeners = {};
  const page = makePage({
    refs: [panel],
    window: {
      innerHeight: 1200,
      getComputedStyle: (node) => ({ overflowY: node === ancestor ? 'auto' : 'visible' }),
      addEventListener: (type, fn) => {
        listeners[type] = fn;
      },
      removeEventListener: (type) => {
        delete listeners[type];
      },
    },
    responses: defaultResponses(),
  });
  let tree = await openHistory(page);
  assert.equal(oneBy(tree, 'data-region', 'history-tab').props['data-history-panel-height'], '692');
  assert.equal(typeof listeners.resize, 'function', 'the page listens for a resize');

  // The dialog gets shorter: the boundary moves, so the panel must too.
  state.scrollerBottom = 700;
  listeners.resize();
  tree = await page.flush();
  assert.equal(oneBy(tree, 'data-region', 'history-tab').props['data-history-panel-height'], '492');
  assert.equal(oneBy(tree, 'data-region', 'history-tab').props['data-history-height-source'], 'measured');

  // A boundary that leaves no room at all is a fallback, not a broken panel.
  state.top = 900;
  listeners.resize();
  tree = await page.flush();
  const tab = oneBy(tree, 'data-region', 'history-tab');
  assert.equal(tab.props['data-history-height-source'], 'fallback');
  assert.equal(tab.props['data-history-layout'], 'single', 'the layout rule survives every measuring outcome');
});

// #endregion

/**
 * Whether no history modal is open — the fifth-round shape of "the detail pane
 * is in its idle state".
 * @param tree - the rendered tree.
 * @returns whether both modals are absent.
 */
function noHistoryModal(tree) {
  return collect(tree, (node) => node.props && node.props['data-region'] === 'history-modal-overlay').length === 0;
}

/** Every history **record** row that currently claims a comparison selection. */
function selectedHistoryRows(tree) {
  return collect(
    tree,
    (node) =>
      node.props
      && node.props['data-history-action'] !== undefined
      && typeof node.props['data-history-selected'] === 'string'
      && node.props['data-history-selected'] !== '',
  );
}

/**
 * A log whose every page holds one record, newest first: page 1 is `#2`, page 2
 * is `#1`. `offset` comes from the request, so paging really moves the window.
 */
function twoPageHistory(url) {
  const offset = Number(new URL(url, 'http://localhost').searchParams.get('offset') ?? 0);
  const pages = [recordOf(2), recordOf(1)];
  return {
    payload: historyFixture({
      offset,
      pageLimit: 1,
      total: 2,
      pageCount: 2,
      hasMore: offset === 0,
      records: [pages[offset]],
    }),
  };
}

test('client: the history scope is one summary line, and its picker opens on 「更改」 (g-038)', async () => {
  const page = makePage({
    useSessions: sessionsHook(WORKSPACE_SESSIONS),
    useWorkspaces: workspacesHook(workspacesFixture()),
    responses: defaultResponses(),
  });
  let tree = await openHistory(page);
  const scope = () => oneBy(tree, 'data-region', 'history-scope');

  // Shut by default: exactly one summary row and **no** candidate control, so the
  // panel's height does not grow with the number of workspaces.
  assert.equal(scope().props['data-scope-open'], 'false');
  assert.equal(scope().props['data-history-scope-mode'], 'workspaces');
  assert.equal(scope().props['data-history-scope-options'], '2', 'the count is the candidate total');
  assert.equal(scope().props['data-history-scope-value'], 'a1');
  assert.equal(scope().props['data-history-scope-applies'], 'false', 'the user layer is global');
  assert.ok(hasText(oneBy(tree, 'data-region', 'history-scope-summary'), 'Alpha repo'), 'the summary names the current scope');
  assert.ok(oneBy(tree, 'data-role', 'history-scope-summary-label'));
  assert.equal(collect(tree, (node) => node.props && node.props['data-role'] === 'history-scope-option').length, 0);
  assert.equal(collect(tree, (node) => node.props && node.props['data-region'] === 'history-scope-picker').length, 0);
  assert.equal(collect(tree, (node) => node.props && node.props['data-role'] === 'history-scope-search').length, 0);
  assert.ok(oneBy(tree, 'data-region', 'history-scope-summary'), 'and one row is all there is');
  const toggle = oneBy(tree, 'data-action', 'history-scope-toggle');
  assert.equal(toggle.props['aria-expanded'], false);
  assert.equal(toggle.props['data-expanded'], 'false');
  assert.ok(hasText(toggle, page.zh.scopeEdit), 'the page-level 「更改」 copy is reused');

  // 「更改」 opens it: a search box and a bounded, scrolling candidate list.
  clickButton(tree, { 'data-action': 'history-scope-toggle' });
  tree = await page.flush();
  assert.equal(scope().props['data-scope-open'], 'true');
  assert.ok(hasText(oneBy(tree, 'data-action', 'history-scope-toggle'), page.zh.scopeCollapse));
  assert.ok(oneBy(tree, 'data-region', 'history-scope-picker'));
  const search = oneBy(tree, 'data-role', 'history-scope-search');
  assert.equal(search.props['data-role'], 'history-scope-search');
  const list = oneBy(tree, 'data-history-scope-list', 'scroll');
  assert.equal(list.props.style.overflowY, 'auto', 'the candidates scroll inside their own box');
  assert.equal(typeof list.props.style.height, 'number');
  assert.equal(list.props.style.maxHeight, list.props.style.height, 'the box height is fixed');
  assert.equal(collect(tree, (node) => node.props && node.props['data-role'] === 'history-scope-option').length, 2);
  assert.equal(oneBy(tree, 'data-history-scope-option', 'a1').props['data-selected'], 'true');
  assert.equal(oneBy(tree, 'data-history-scope-option', 'b1').props['data-selected'], 'false');
  assert.ok(hasText(oneBy(tree, 'data-history-scope-option', 'b1'), 'beta-dir'), 'a title-less workspace falls back to its directory');

  // The search box narrows the candidates and moves nothing else.
  typeInto(tree, 'history-scope-search', 'beta');
  tree = await page.flush();
  assert.equal(oneBy(tree, 'data-history-scope-list', 'scroll').props['data-history-scope-shown'], '1');
  assert.ok(oneBy(tree, 'data-history-scope-option', 'b1'));
  assert.equal(scope().props['data-history-scope-options'], '2', 'the total is not the match count');
  assert.equal(scope().props['data-history-scope-value'], 'a1', 'searching does not move the scope');

  // A search with no match says so inside the box, rather than rendering nothing.
  typeInto(tree, 'history-scope-search', 'zzz-no-such-workspace');
  tree = await page.flush();
  assert.ok(oneBy(tree, 'data-role', 'history-scope-no-match'));
  assert.equal(collect(tree, (node) => node.props && node.props['data-role'] === 'history-scope-option').length, 0);

  // Picking one applies it and finishes the interaction: the picker collapses
  // and the search is dropped, like the page-level picker (§13.7).
  typeInto(tree, 'history-scope-search', '');
  tree = await page.flush();
  clickButton(tree, { 'data-role': 'history-scope-option', 'data-history-scope-option': 'b1' });
  tree = await page.flush();
  assert.equal(scope().props['data-scope-open'], 'false');
  assert.equal(scope().props['data-history-scope-value'], 'b1');
  assert.equal(collect(tree, (node) => node.props && node.props['data-region'] === 'history-scope-picker').length, 0);
  assert.equal(collect(tree, (node) => node.props && node.props['data-role'] === 'history-scope-search').length, 0, 'the search box is gone with the picker');
  assert.ok(hasText(oneBy(tree, 'data-region', 'history-scope-summary'), 'beta-dir'), 'the summary names the new scope');
  // The sentence that states the scope follows it too — read on the workspace
  // layer, where it names the workspace and the session that located it.
  clickTab(tree, 'history-layer', 'workspace');
  tree = await page.flush();
  assert.ok(hasText(oneBy(tree, 'data-role', 'history-scope-note'), 'beta-dir'), 'and the sentence does too');
});

test('client: a history scope with no candidate keeps the existing note and grows no picker (g-038)', async () => {
  // No hooks at all: neither a workspace list nor a session catalog exists, which
  // is the degraded profile this must survive.
  const page = makePage({ responses: defaultResponses() });
  let tree = await openHistory(page);
  const scope = () => oneBy(tree, 'data-region', 'history-scope');
  assert.equal(scope().props['data-history-scope-mode'], 'none');
  assert.equal(scope().props['data-history-scope-options'], '0');
  assert.equal(scope().props['data-scope-open'], 'false');
  assert.equal(oneBy(scope(), 'data-role', 'history-scope-empty').props['data-role'], 'history-scope-empty');
  assert.ok(hasText(scope(), page.zh.histScopeNone), 'the existing「no scope」copy is the whole summary');
  assert.equal(collect(tree, (node) => node.props && node.props['data-action'] === 'history-scope-toggle').length, 0, 'there is nothing to expand');
  assert.equal(collect(tree, (node) => node.props && node.props['data-region'] === 'history-scope-picker').length, 0);
  assert.equal(oneBy(tree, 'data-role', 'history-scope-note').props['data-history-note'], 'global');
  assert.equal(urlsFor(page, PATHS.history).length, 1);

  // The workspace layer keeps its own「needs a session」note, and still asks for
  // nothing it knows the host would refuse.
  clickTab(tree, 'history-layer', 'workspace');
  tree = await page.flush();
  assert.equal(scope().props['data-history-scope-applies'], 'true');
  assert.equal(oneBy(scope(), 'data-history-note', 'no-session').props['data-history-note'], 'no-session');
  assert.equal(oneBy(scope(), 'data-role', 'history-scope-empty').props['data-role'], 'history-scope-empty');
  assert.equal(urlsFor(page, PATHS.history).length, 1, 'no request without a scope');
});

test('client: switching the layer or the scope drops a comparison made in the other file (g-038 fix)', async () => {
  const page = makePage({
    useSessions: sessionsHook(SESSIONS_STATE),
    responses: defaultResponses({ [PATHS.history]: twoPageHistory }),
  });
  let tree = await openHistory(page);

  // A selection is made against a *page* of the user log, which is one specific
  // file; page 2 also proves the offset is reset below.
  clickButton(oneBy(tree, 'data-region', 'history-pager'), { 'data-action': 'history-next' });
  tree = await page.flush();
  assert.equal(oneBy(tree, 'data-region', 'history-pager').props['data-history-offset'], '1');
  clickNode(historyRowOf(tree, '1'));
  tree = await page.flush();
  clickNode(oneBy(tree, 'data-history-current', 'true'));
  tree = await page.flush();
  assert.equal(historyRowOf(tree, '1').props['data-history-selected'], 'from');
  assert.ok(oneBy(tree, 'data-region', 'history-diff-modal'), 'a complete pair opens the comparison modal');
  const diffsMade = urlsFor(page, PATHS.diff).length;

  // Switching the layer switches the file: the selection and the result describe
  // a record that the new file may not even contain, so both must go.
  clickTab(tree, 'history-layer', 'workspace');
  tree = await page.flush();
  assert.equal(collect(tree, (node) => node.props && node.props['data-region'] === 'history').length, 1);
  assert.equal(oneBy(tree, 'data-region', 'history-pager').props['data-history-offset'], '0', 'the new file starts at page 1');
  assert.deepEqual(selectedHistoryRows(tree), [], 'no record claims a selection any more');
  assert.equal(
    historyRowOf(tree, 'current').props['data-history-selected'],
    'to',
    'the comparison target is back to its default (「当前生效值」)',
  );
  // A new file closes the modal *and* drops the result (g-039 fifth round): the
  // modal describes a comparison of two records of the old file, so leaving it
  // open would be describing a file that is no longer on screen.
  assert.equal(noHistoryModal(tree), true, 'no modal survives a new file');
  assert.equal(collect(tree, (node) => node.props && node.props['data-region'] === 'history-diff').length, 0);
  assert.equal(collect(tree, (node) => node.props && node.props['data-diff-sections'] !== undefined).length, 0);
  assert.equal(urlsFor(page, PATHS.diff).length, diffsMade, 'and nothing new was requested');

  // The same rule for the scope: a different workspace is a different file.
  clickTab(tree, 'history-layer', 'user');
  tree = await page.flush();
  clickButton(oneBy(tree, 'data-region', 'history-pager'), { 'data-action': 'history-next' });
  tree = await page.flush();
  clickNode(historyRowOf(tree, '1'));
  tree = await page.flush();
  clickNode(oneBy(tree, 'data-history-current', 'true'));
  tree = await page.flush();
  assert.equal(historyRowOf(tree, '1').props['data-history-selected'], 'from');
  assert.equal(oneBy(tree, 'data-region', 'history-pager').props['data-history-offset'], '1');
  clickButton(tree, { 'data-action': 'history-scope-toggle' });
  tree = await page.flush();
  clickButton(tree, { 'data-role': 'history-scope-option', 'data-history-scope-option': 's1' });
  tree = await page.flush();
  assert.equal(oneBy(tree, 'data-region', 'history-scope').props['data-history-scope-value'], 's1');
  assert.equal(oneBy(tree, 'data-region', 'history-pager').props['data-history-offset'], '0', 'page 1 of the new log');
  assert.deepEqual(selectedHistoryRows(tree), [], 'the old selection is void in the new file');
  assert.equal(
    historyRowOf(tree, 'current').props['data-history-selected'],
    'to',
    'the comparison target is back to its default',
  );
  assert.equal(noHistoryModal(tree), true);
  assert.equal(collect(tree, (node) => node.props && node.props['data-region'] === 'history-diff').length, 0);
  assert.equal(collect(tree, (node) => node.props && node.props['data-diff-sections'] !== undefined).length, 0);
});

test('client: paging keeps the comparison, because the file does not change (g-038 fix)', async () => {
  const page = makePage({ responses: defaultResponses({ [PATHS.history]: twoPageHistory }) });
  let tree = await openHistory(page);

  clickNode(historyRowOf(tree, '2'));
  tree = await page.flush();
  clickNode(oneBy(tree, 'data-history-current', 'true'));
  tree = await page.flush();
  assert.equal(historyRowOf(tree, '2').props['data-history-selected'], 'from');
  assert.ok(oneBy(tree, 'data-region', 'history-diff-modal'), 'a complete pair opens the comparison modal');
  const diffsMade = urlsFor(page, PATHS.diff).length;

  // A page turn is **not** a new file: §13.3's reset covers a layer/scope change
  // only, so the selection and its result survive — and are not re-requested.
  clickButton(oneBy(tree, 'data-region', 'history-pager'), { 'data-action': 'history-next' });
  tree = await page.flush();
  assert.equal(oneBy(tree, 'data-region', 'history-pager').props['data-history-offset'], '1');
  assert.ok(oneBy(tree, 'data-region', 'history-diff-modal'), 'the modal is kept across a page turn');
  assert.equal(urlsFor(page, PATHS.diff).length, diffsMade, 'the comparison is kept, not re-run');

  clickButton(oneBy(tree, 'data-region', 'history-pager'), { 'data-action': 'history-prev' });
  tree = await page.flush();
  assert.equal(historyRowOf(tree, '2').props['data-history-selected'], 'from', 'back on page 1 the row is still selected');
});

// #endregion

// #endregion

// #region english render sweep: the en dictionary, every view and every state

/**
 * Both registered tables, read once from a throwaway mount. The zh table is
 * kept so the sweep can iterate *its* key set: a key deleted from `en` no
 * longer appears in `en`'s own keys, and must still be caught.
 */
const SWEEP_TABLES = (() => {
  const { module } = loadClient('throw');
  const { dictionaries } = mountClient(module);
  return dictionaries[0].dict;
})();

/** The registered en table. */
const EN_TABLE = SWEEP_TABLES.en;

/**
 * Every token the en copy itself uses. A rendered token that is also a
 * dictionary key but never occurs in the en copy is a leaked key, not English.
 */
const EN_COPY_WORDS = (() => {
  const words = new Set();
  for (const value of Object.values(EN_TABLE)) {
    for (const word of String(value).split(/[^A-Za-z0-9_-]+/)) if (word.length > 0) words.add(word);
  }
  return words;
})();

/** Dotted keys (`error.not-found`) can only reach the screen by leaking. */
const EN_DOTTED_KEYS = Object.keys(EN_TABLE).filter((key) => key.indexOf('.') >= 0);

/**
 * The characters that must never reach an en render: the required
 * `/[\u4e00-\u9fff]/` ideograph block, plus the CJK punctuation/symbol blocks
 * (`（）「」：，。` and friends) that a hardcoded Chinese template leaves behind.
 */
const CJK_ON_SCREEN = /[\u4e00-\u9fff\u3000-\u303f\uff01-\uff60\uffe0-\uffe6]/;

/** A page whose `t` is bound to the registered en dictionary. */
function enPage(options = {}) {
  return makePage({ ...options, language: 'en' });
}

/**
 * The props that put user-visible copy on screen without being children:
 * a hardcoded Chinese placeholder or tooltip is a leak exactly like a label.
 */
const TEXT_ATTRIBUTES = ['placeholder', 'title', 'aria-label', 'alt', 'value'];

/** Every rendered string — children and text-bearing props — with its markers. */
function stringsByMarker(node, markers = {}, out = []) {
  if (typeof node === 'string') {
    out.push({ text: node, markers, attribute: null });
    return out;
  }
  if (node === null || node === undefined || typeof node !== 'object') return out;
  if (Array.isArray(node)) {
    for (const child of node) stringsByMarker(child, markers, out);
    return out;
  }
  const props = node.props || {};
  const own = Object.keys(props).filter((key) => key.startsWith('data-'));
  const next =
    own.length === 0
      ? markers
      : { ...markers, ...Object.fromEntries(own.map((key) => [key, props[key]])) };
  for (const attribute of TEXT_ATTRIBUTES) {
    if (typeof props[attribute] === 'string' && props[attribute].length > 0) {
      out.push({ text: props[attribute], markers: next, attribute });
    }
  }
  stringsByMarker(props.children, next, out);
  return out;
}

/** `region=sections build=…`: the marker trail that owns one rendered string. */
function markerTrail(markers) {
  const parts = Object.keys(markers)
    .sort()
    .map((key) => `${key.replace(/^data-/, '')}=${String(markers[key])}`);
  return parts.length === 0 ? '(root)' : parts.join(' ');
}

/** Every non-English thing one tree puts on screen. */
function englishProblems(tree) {
  const problems = [];
  for (const { text, markers, attribute } of stringsByMarker(tree)) {
    const place = attribute === null ? markerTrail(markers) : `${attribute} @ ${markerTrail(markers)}`;
    const cjk = text.match(new RegExp(CJK_ON_SCREEN, 'g'));
    if (cjk !== null) {
      problems.push({ kind: 'cjk', chars: [...new Set(cjk)].join(''), text, at: place });
    }
    for (const key of EN_DOTTED_KEYS) {
      if (text.indexOf(key) >= 0) problems.push({ kind: 'bare-key', key, text, at: place });
    }
    for (const word of text.split(/[^A-Za-z0-9_-]+/)) {
      if (word.length === 0 || EN_COPY_WORDS.has(word)) continue;
      if (Object.prototype.hasOwnProperty.call(EN_TABLE, word)) {
        problems.push({ kind: 'bare-key', key: word, text, at: place });
      }
    }
  }
  return problems;
}

/** Every `data-*` marker one tree carries, as `attr=value`. */
function dataMarkers(tree) {
  const pairs = new Set();
  for (const node of collect(tree, (candidate) => candidate.props !== undefined)) {
    for (const [key, value] of Object.entries(node.props)) {
      if (key.startsWith('data-')) pairs.add(`${key}=${String(value)}`);
    }
  }
  return pairs;
}

/** A page plus every tree it draws, so intermediate states are swept too. */
function recorder(page) {
  const trees = [];
  return {
    page,
    trees,
    async take() {
      const tree = await page.flush();
      trees.push(tree);
      return tree;
    },
    last() {
      return trees[trees.length - 1];
    },
  };
}

/**
 * Re-draw one recorded page with 「高级」 open and return every tree it has
 * drawn: the status *details* (build digests, frozen reasons, the renderer
 * self-check) moved into that tab in g-015, so a status case has to walk there.
 * @param rec - a {@link recorder} handle.
 * @returns every tree the recorder has drawn, including the new one.
 */
async function advancedTrees(rec) {
  clickAnyTab(rec.last(), 'advanced');
  await rec.take();
  return rec.trees;
}

/** The `data-*` markers the sweep saw; filled by the sweep, read by the coverage test. */
let observedMarkers = new Set();

/** The export file name the transfer sweep must see: the reader's zone, one source. */
const EN_SWEEP_EXPORT_NAME = localFileNameOf('2024-01-02T10:00:00.000Z');

/**
 * One en render per interesting state. `run` returns every tree drawn on the
 * way (all of them are swept); `marks` are `data-*` pairs that must be on the
 * last tree; `copy` are dictionary keys whose en text must be on screen
 * verbatim; `raw` are verbatim strings for the branch where `t` itself is the
 * thing that broke.
 */
const EN_SWEEP_CASES = [
  {
    name: 'overview: default list, origin filter, filtered to nothing',
    marks: [
      ['data-region', 'overview'],
      ['data-region', 'sections'],
      ['data-region', 'panel'],
      ['data-region', 'view-tabs'],
      ['data-region', 'status'],
      ['data-region', 'filters'],
      ['data-sections-shown', '0'],
      ['data-sections-total', '5'],
      ['data-active-tab', 'overview'],
    ],
    copy: ['title', 'subtitle', 'stateHeading', 'viewSections', 'filterHeading', 'fNo', 'overviewReservedNote', 'copy'],
    async run() {
      const page = enPage({ responses: defaultResponses() });
      const rec = recorder(page);
      await rec.take();
      clickAnyTab(rec.last(), 'overview');
      await rec.take();
      clickTab(rec.last(), 'origin', 'downstream-added');
      await rec.take();
      clickTab(rec.last(), 'origin', 'all');
      await rec.take();
      clickTab(rec.last(), 'overridable', 'no');
      await rec.take();
      return rec.trees;
    },
  },
  {
    name: 'overview: an empty assembly states the empty state',
    marks: [
      ['data-phase', 'empty'],
      ['data-empty', 'sections'],
      ['data-region', 'sections'],
    ],
    copy: ['emptyTitle', 'emptyBody', ['sectionsShown', { shown: 0, total: 0 }]],
    async run() {
      const page = enPage({
        responses: defaultResponses({
          [PATHS.snapshot]: {
            payload: snapshotFixture({ base: { sections: [] }, effective: { sections: [] }, rendered: '' }),
          },
          [PATHS.overrides]: { payload: overridesFixture({ merged: { overrides: [] } }) },
        }),
      });
      const rec = recorder(page);
      await rec.take();
      clickAnyTab(rec.last(), 'overview');
      await rec.take();
      return rec.trees;
    },
  },
  {
    name: 'the loading state before the first answer',
    marks: [['data-phase', 'loading'], ['data-region', 'panel']],
    copy: ['loading', 'refresh'],
    async run() {
      const page = enPage({ responses: defaultResponses() });
      return [page.draw()];
    },
  },
  {
    name: 'overview / full text: the rendered text, the search and the base/effective diff',
    marks: [
      ['data-region', 'full'],
      ['data-full-text', 'rendered'],
      ['data-region', 'diff'],
      ['data-diff-row', 'project:alpha'],
      ['data-diff-detail', 'project:alpha'],
    ],
    copy: ['viewFull', 'fullHeading', 'searchPlaceholder', 'diffHeading', 'diffChanged', 'diffHint'],
    async run() {
      const page = enPage({ responses: defaultResponses() });
      const rec = recorder(page);
      await rec.take();
      clickAnyTab(rec.last(), 'overview');
      await rec.take();
      clickTab(rec.last(), 'view', 'full');
      await rec.take();
      typeInto(rec.last(), 'search', 'alpha');
      await rec.take();
      return rec.trees;
    },
  },
  {
    name: 'overview / full text: the origin filter, the line cap and the unresolved warning',
    marks: [
      ['data-region', 'full'],
      ['data-full-text', 'filtered'],
      ['data-warning', 'full-filtered'],
    ],
    copy: ['fullFiltered', 'fullHeading'],
    async run() {
      const page = enPage({ responses: defaultResponses() });
      const rec = recorder(page);
      await rec.take();
      clickAnyTab(rec.last(), 'overview');
      await rec.take();
      clickTab(rec.last(), 'view', 'full');
      await rec.take();
      clickTab(rec.last(), 'full-origin', 'downstream-added');
      await rec.take();
      return rec.trees;
    },
  },
  {
    name: 'overview / full text: a text over the line cap is truncated, and says so',
    marks: [['data-region', 'full'], ['data-warning', 'truncated']],
    copy: ['fullHeading'],
    async run() {
      const page = enPage({
        responses: defaultResponses({
          [PATHS.snapshot]: { payload: snapshotFixture({ rendered: Array(3002).fill('line').join('\n') }) },
        }),
      });
      const rec = recorder(page);
      await rec.take();
      clickAnyTab(rec.last(), 'overview');
      await rec.take();
      clickTab(rec.last(), 'view', 'full');
      await rec.take();
      return rec.trees;
    },
  },
  {
    name: 'overview / full text: unresolved variables are named, not silently dropped',
    marks: [
      ['data-region', 'full'],
      ['data-warning', 'rendered-unresolved'],
      ['data-full-text', 'rendered'],
    ],
    copy: ['unresolvedTitle', 'unresolvedNote'],
    async run() {
      const payload = snapshotFixture({
        renderedResolved: false,
        unresolvedVariables: ['Upper', 'project:alpha'],
        rendered: 'identity base\n\n{{Upper}} {{project:alpha}}',
      });
      const page = enPage({ responses: defaultResponses({ [PATHS.snapshot]: { payload } }) });
      const rec = recorder(page);
      await rec.take();
      clickAnyTab(rec.last(), 'overview');
      await rec.take();
      clickTab(rec.last(), 'view', 'full');
      await rec.take();
      return rec.trees;
    },
  },
  {
    name: 'overview / full text: a graded fault — throwing references fail, literal ones are still spelled out',
    marks: [
      ['data-region', 'full'],
      ['data-warning', 'rendered-unresolved'],
      ['data-note', 'rendered-literal-inline'],
    ],
    copy: [
      'unresolvedTitle',
      'unresolvedNote',
      ['unresolvedBody', { list: 'model' }],
      ['unresolvedLiteralInline', { list: 'cwd' }],
    ],
    async run() {
      const payload = snapshotFixture({
        renderedResolved: false,
        unresolvedVariables: ['model'],
        unresolvedThrowing: ['model'],
        unresolvedLiteral: ['cwd'],
        rendered: 'powered by the {{model}} model\n\ncwd is {{cwd}}',
      });
      const page = enPage({ responses: defaultResponses({ [PATHS.snapshot]: { payload } }) });
      const rec = recorder(page);
      await rec.take();
      clickAnyTab(rec.last(), 'overview');
      await rec.take();
      clickTab(rec.last(), 'view', 'full');
      await rec.take();
      return rec.trees;
    },
  },
  {
    name: 'overview / full text: a graded non-fault — a literal-only reference is the real prompt',
    marks: [
      ['data-region', 'full'],
      ['data-note', 'rendered-literal'],
    ],
    copy: [
      'unresolvedLiteralTitle',
      'unresolvedLiteralNote',
      ['unresolvedLiteralBody', { list: 'cwd' }],
    ],
    async run() {
      const payload = snapshotFixture({
        renderedResolved: true,
        unresolvedVariables: [],
        unresolvedThrowing: [],
        unresolvedLiteral: ['cwd'],
        rendered: 'identity base\n\ncwd is {{cwd}}',
      });
      const page = enPage({ responses: defaultResponses({ [PATHS.snapshot]: { payload } }) });
      const rec = recorder(page);
      await rec.take();
      clickAnyTab(rec.last(), 'overview');
      await rec.take();
      clickTab(rec.last(), 'view', 'full');
      await rec.take();
      return rec.trees;
    },
  },
  {
    name: 'history: the log, its own scope, the paging box and the comparison',
    marks: [
      ['data-region', 'history-tab'],
      ['data-region', 'history'],
      ['data-region', 'history-scope'],
      ['data-role', 'history-scope-empty'],
      ['data-region', 'history-list'],
      ['data-region', 'history-pager'],
      ['data-history-row', '2'],
      ['data-active-tab', 'history'],
      // g-039 fifth round: the preview and the comparison are modals now, and
      // this case walks both so their English copy is swept too.
      ['data-region', 'history-modal-overlay'],
      ['data-region', 'history-preview-modal'],
      ['data-region', 'history-diff-modal'],
      // g-039 sixth round: the how-to line and the comparison's one control live
      // in the list, and neither is inside a dialog.
      ['data-role', 'history-compare-hint'],
      ['data-region', 'history-diff-tools'],
      ['data-action', 'diff-clear'],
    ],
    copy: ['histHeading', 'histScopeHint', 'histCompareHint', 'histScopeNone', 'histPagePrev', 'histScopeGlobal'],
    async run() {
      const page = enPage({ responses: defaultResponses() });
      const rec = recorder(page);
      await rec.take();
      clickAnyTab(rec.last(), 'history');
      await rec.take();
      clickButton(historyRowOf(rec.last(), '2'), { 'data-action': 'history-preview', 'data-history-id': '2' });
      await rec.take();
      clickButton(rec.last(), { 'data-action': 'history-modal-close' });
      await rec.take();
      clickNode(historyRowOf(rec.last(), '2'));
      await rec.take();
      clickNode(oneBy(rec.last(), 'data-history-current', 'true'));
      await rec.take();
      return rec.trees;
    },
  },
  {
    name: 'history: the scope disclosure — one summary row, a picker, its search and its empty result',
    marks: [
      ['data-region', 'history-scope'],
      ['data-region', 'history-scope-summary'],
      ['data-role', 'history-scope-summary-label'],
      ['data-action', 'history-scope-toggle'],
      ['data-region', 'history-scope-picker'],
      ['data-role', 'history-scope-search'],
      ['data-history-scope-list', 'scroll'],
      ['data-role', 'history-scope-option'],
      ['data-role', 'history-scope-no-match'],
      ['data-scope-open', 'true'],
    ],
    copy: ['histScopeSearch', 'histScopeNoMatch', 'scopeEdit', 'scopeCollapse'],
    async run() {
      const page = enPage({
        useSessions: sessionsHook(WORKSPACE_SESSIONS),
        useWorkspaces: workspacesHook(workspacesFixture()),
        responses: defaultResponses(),
      });
      const rec = recorder(page);
      await rec.take();
      clickAnyTab(rec.last(), 'history');
      await rec.take();
      clickButton(rec.last(), { 'data-action': 'history-scope-toggle' });
      await rec.take();
      typeInto(rec.last(), 'history-scope-search', 'zzz-no-such-workspace');
      await rec.take();
      return rec.trees;
    },
  },
  {
    name: 'backup: the export / import surface, on its own tab',
    marks: [
      ['data-region', 'backup-tab'],
      ['data-region', 'transfer'],
      ['data-active-tab', 'backup'],
    ],
    copy: ['transferHeading', 'exportButton', 'importApplyButton'],
    async run() {
      const page = enPage({ responses: defaultResponses() });
      const rec = recorder(page);
      await rec.take();
      clickAnyTab(rec.last(), 'backup');
      await rec.take();
      return rec.trees;
    },
  },
  {
    name: 'advanced: no override at all, and an empty history',
    marks: [
      ['data-empty', 'overrides'],
      ['data-region', 'overrides'],
      ['data-region', 'layer-reset'],
      ['data-region', 'status-detail'],
      ['data-active-tab', 'advanced'],
    ],
    copy: ['ovEmpty', 'ovHeading', 'ovMergedNote', 'resetLayersLabel', 'advReadOnlyNote', 'resetLegacyButton'],
    async run() {
      const page = enPage({
        responses: defaultResponses({
          [PATHS.overrides]: { payload: overridesFixture({ merged: { overrides: [] } }) },
          [PATHS.history]: { payload: historyFixture({ records: [], total: 0 }) },
        }),
      });
      const rec = recorder(page);
      await rec.take();
      clickAnyTab(rec.last(), 'advanced');
      await rec.take();
      return rec.trees;
    },
  },
  {
    name: 'history: a corrupt, unreadable history is stated, never a blank',
    marks: [
      ['data-region', 'history'],
      ['data-history-corrupt', '3'],
      ['data-history-unreadable', 'true'],
      ['data-history-last-error', 'true'],
    ],
    copy: [['histCorrupt', { n: 3 }], ['histUnreadable', { reason: 'unreadable-file: cannot read /x' }], ['histLastError', { reason: 'history-unusable: nope' }]],
    async run() {
      const page = enPage({
        responses: defaultResponses({
          [PATHS.history]: {
            payload: historyFixture({
              records: [],
              total: 0,
              corrupt: 3,
              unreadable: 'unreadable-file: cannot read /x',
              lastError: { at: '2024-01-02T00:00:00.000Z', reason: 'history-unusable: nope' },
            }),
          },
        }),
      });
      const rec = recorder(page);
      await rec.take();
      clickAnyTab(rec.last(), 'history');
      await rec.take();
      return rec.trees;
    },
  },
  {
    name: 'history: a comparison renders both levels and the diff block',
    marks: [
      ['data-region', 'history-diff'],
      ['data-region', 'diffblock'],
      ['data-hd-row', 'project:alpha'],
      ['data-diff-from', '2'],
      ['data-diff-to', '1'],
    ],
    copy: ['histDiffHeading', ['histDiffSections', { total: 2, changed: 1, added: 0, removed: 0, same: 1 }]],
    async run() {
      const page = enPage({ responses: defaultResponses() });
      const rec = recorder(page);
      await rec.take();
      clickAnyTab(rec.last(), 'history');
      await rec.take();
      clickNode(historyRowOf(rec.last(), '2'));
      await rec.take();
      clickNode(historyRowOf(rec.last(), '1'));
      await rec.take();
      return rec.trees;
    },
  },
  {
    name: 'history: a comparison the host could not make is explained',
    marks: [
      ['data-region', 'history-diff'],
      ['data-diff-no-lines', 'true'],
    ],
    copy: [['histDiffNoLines', { reason: 'more than one section differs; pass ?name= to compare one of them' }]],
    async run() {
      const payload = diffFixture({
        lines: null,
        lineReason: 'more than one section differs; pass ?name= to compare one of them',
      });
      const page = enPage({ responses: defaultResponses({ [PATHS.diff]: { payload } }) });
      const rec = recorder(page);
      await rec.take();
      clickAnyTab(rec.last(), 'history');
      await rec.take();
      clickNode(historyRowOf(rec.last(), '1'));
      await rec.take();
      clickNode(oneBy(rec.last(), 'data-history-current', 'true'));
      await rec.take();
      return rec.trees;
    },
  },
  {
    name: 'transfer: an import dry run renders the plan, both counts and both modes',
    marks: [
      ['data-region', 'transfer'],
      ['data-import-plan', 'true'],
      ['data-import-change', 'project:alpha'],
      ['data-import-skipped', '1'],
      // g-074 att-002 (criterion 9): the three things the preview gained.
      ['data-import-replaces', 'true'],
      ['data-import-workspaces', '2'],
      ['data-import-skipped-row', 'workspace'],
      ['data-import-mode', 'replace'],
    ],
    copy: [
      'importHeading',
      'importPlanHeading',
      'importModeReplace',
      ['importChangeRow', { name: 'project:alpha', status: 'replaced' }],
      ['importCounts', { added: 1, replaced: 1, unchanged: 0, removed: 0, kept: 1 }],
      'importReplaceWarning',
      ['importReplacePresets', { presets: 3, applied: 1 }],
      ['importReplacePreferences', { keys: 2 }],
      ['importWorkspacesHeading', { n: 2 }],
      ['importWorkspaceRow', { root: '/home/u/projects/alpha', added: 0, replaced: 1, removed: 0 }],
      ['importSkipped', { n: 1 }],
    ],
    async run() {
      const page = enPage({ responses: defaultResponses() });
      const rec = recorder(page);
      await rec.take();
      clickAnyTab(rec.last(), 'backup');
      await rec.take();
      clickTab(rec.last(), 'import-mode', 'replace');
      await rec.take();
      typeInto(rec.last(), 'import-text', exportDocument());
      await rec.take();
      clickButton(oneBy(rec.last(), 'data-region', 'transfer'), { 'data-action': 'import-preview' });
      await rec.take();
      return rec.trees;
    },
  },
  {
    name: 'transfer: a rejected import names the reason and the unchanged state',
    marks: [
      ['data-region', 'transfer'],
      ['data-error-code', 'unknown-export-schema'],
      ['data-import-unchanged', 'true'],
    ],
    copy: ['error.unknown-export-schema', 'importUnchangedWarning'],
    async run() {
      const page = enPage({
        responses: defaultResponses({
          [PATHS.import]: {
            status: 400,
            payload: { ok: false, code: 'unknown-export-schema', message: '"schema" must be "dsh-prompt-setting/export"' },
          },
        }),
      });
      const rec = recorder(page);
      await rec.take();
      clickAnyTab(rec.last(), 'backup');
      await rec.take();
      typeInto(rec.last(), 'import-text', exportDocument({ schema: 'nope' }));
      await rec.take();
      clickButton(oneBy(rec.last(), 'data-region', 'transfer'), { 'data-action': 'import-preview' });
      await rec.take();
      return rec.trees;
    },
  },
  {
    name: 'transfer: an import asks for confirmation before it writes',
    marks: [
      ['data-region', 'confirm'],
      ['data-confirm-kind', 'import'],
    ],
    copy: ['importConfirmTitle', 'confirmTitle', 'confirmYes', 'confirmNo', 'resetIrreversible'],
    async run() {
      const page = enPage({ responses: defaultResponses() });
      const rec = recorder(page);
      await rec.take();
      clickAnyTab(rec.last(), 'backup');
      await rec.take();
      typeInto(rec.last(), 'import-text', exportDocument());
      await rec.take();
      clickButton(oneBy(rec.last(), 'data-region', 'transfer'), { 'data-action': 'import-preview' });
      await rec.take();
      findOne(
        rec.last(),
        (node) => node.type === 'button' && node.props['data-action'] === 'import-apply',
        'apply button',
      ).props.onClick();
      await rec.take();
      return rec.trees;
    },
  },
  {
    name: 'transfer: an applied import states what it wrote',
    marks: [
      ['data-region', 'transfer'],
      ['data-transfer-phase', 'applied'],
      ['data-notice', 'success'],
    ],
    copy: ['importHeading', ['importAppliedNotice', { written: 1, count: 2 }]],
    async run() {
      const applied = importPlanFixture({
        dryRun: false,
        applied: true,
        written: ['/home/u/.dsh/prompt-setting/overrides.json'],
      });
      const page = enPage({
        responses: defaultResponses({
          [PATHS.import]: (url) => ({ payload: url.includes('dryRun=true') ? importPlanFixture() : applied }),
        }),
      });
      const rec = recorder(page);
      await rec.take();
      clickAnyTab(rec.last(), 'backup');
      await rec.take();
      typeInto(rec.last(), 'import-text', exportDocument());
      await rec.take();
      clickButton(oneBy(rec.last(), 'data-region', 'transfer'), { 'data-action': 'import-preview' });
      await rec.take();
      findOne(
        rec.last(),
        (node) => node.type === 'button' && node.props['data-action'] === 'import-apply',
        'apply button',
      ).props.onClick();
      await rec.take();
      clickButton(oneBy(rec.last(), 'data-region', 'confirm'), { 'data-action': 'confirm-yes' });
      await rec.take();
      return rec.trees;
    },
  },
  {
    name: 'transfer: an export writes a file and keeps a copyable document',
    marks: [
      ['data-region', 'transfer'],
      ['data-export-name', EN_SWEEP_EXPORT_NAME],
      ['data-notice', 'success'],
    ],
    copy: ['exportButton', ['downloadDone', { name: EN_SWEEP_EXPORT_NAME }], 'exportPreviewLabel'],
    async run() {
      const page = enPage({ useSessions: sessionsHook(SESSIONS_STATE), responses: defaultResponses() });
      installDownloader(page);
      const rec = recorder(page);
      await rec.take();
      clickAnyTab(rec.last(), 'backup');
      await rec.take();
      clickButton(oneBy(rec.last(), 'data-region', 'transfer'), { 'data-action': 'export' });
      await rec.take();
      return rec.trees;
    },
  },
  {
    name: 'transfer: an export with no download surface states why',
    marks: [
      ['data-region', 'transfer'],
      ['data-transfer-phase', 'error'],
      ['data-error-code', 'download-failed'],
    ],
    copy: [['downloadFailed', { reason: EN_TABLE.errUnknown }]],
    async run() {
      const page = enPage({ responses: defaultResponses() });
      const rec = recorder(page);
      await rec.take();
      clickAnyTab(rec.last(), 'backup');
      await rec.take();
      clickButton(oneBy(rec.last(), 'data-region', 'transfer'), { 'data-action': 'export' });
      await rec.take();
      return rec.trees;
    },
  },
  {
    name: 'advanced: a whole layer reset confirms first',
    marks: [
      ['data-region', 'confirm'],
      ['data-confirm-kind', 'reset-layer'],
      ['data-region', 'status-detail'],
    ],
    copy: [['resetLayerTitle', { layer: 'user layer' }], 'resetIrreversible', 'confirmYes', 'resetLayersLabel'],
    async run() {
      const page = enPage({ responses: defaultResponses() });
      const rec = recorder(page);
      await rec.take();
      clickAnyTab(rec.last(), 'advanced');
      await rec.take();
      clickButton(oneBy(rec.last(), 'data-region', 'layer-reset'), { 'data-action': 'reset-layer', 'data-layer': 'user' });
      await rec.take();
      return rec.trees;
    },
  },
  {
    // g-084: the new two-line summary has its own copy on the mine tab — walk it
    // so the English sweep sees the no-record line, the counter and「详情」.
    name: 'mine: the read-only status summary carries its own copy',
    marks: [
      ['data-region', 'mine-status'],
      ['data-mine-status-assembly', 'none'],
      ['data-mine-status-coverage', 'ready'],
      ['data-action', 'mine-status-detail'],
    ],
    copy: ['mineStatusNoRecord', 'mineStatusDetail', ['mineStatusCoverage', { total: 1, ineffective: 0 }]],
    async run() {
      const page = enPage({ useSessions: sessionsHook(SESSIONS_STATE), responses: defaultResponses() });
      const rec = recorder(page);
      await rec.take();
      return rec.trees;
    },
  },
  {
    name: 'mine: the unconfigured panel, then a dirty edit, then the saved state',
    marks: [
      ['data-region', 'mine'],
      ['data-region', 'mine-layer'],
      ['data-mine-state', 'unconfigured'],
      ['data-mine-state', 'dirty'],
      ['data-mine-state', 'saved'],
      ['data-mine-effect', 'next-turn'],
      ['data-action', 'mine-cancel'],
      ['data-active-tab', 'mine'],
    ],
    copy: ['tabMine', 'mineHeading', 'mineNote', 'mineTextLabel', 'mineSave', 'mineCancel', 'mineReset', 'mineUnconfigured', 'mineDirty', ['mineSaved', { layer: 'user layer' }]],
    async run() {
      const page = enPage({ responses: defaultResponses() });
      const rec = recorder(page);
      await rec.take();
      typeInto(rec.last(), 'mine-text', 'my own house rules');
      await rec.take();
      clickButton(rec.last(), { 'data-action': 'mine-save' });
      await rec.take();
      return rec.trees;
    },
  },
  {
    name: 'mine: a stored value, a failed write and its full error card',
    marks: [
      ['data-region', 'mine'],
      ['data-mine-state', 'error'],
      ['data-error-code', 'write-locked'],
      ['data-notice', 'error'],
    ],
    copy: ['mineFailed', 'error.write-locked', 'errCode', 'errDetail', ['mineLoaded', { layer: 'user layer' }]],
    async run() {
      const page = enPage({
        responses: defaultResponses({
          [PATHS.overrides]: (url, init) =>
            init && init.method === 'PUT'
              ? { status: 403, payload: { ok: false, code: 'write-locked', message: 'only the reserved section may be written' } }
              : {
                  payload: layeredOverrides([{ name: CUSTOM_SECTION_NAME, action: 'replace', text: 'stored text' }]),
                },
        }),
      });
      const rec = recorder(page);
      await rec.take();
      clickButton(rec.last(), { 'data-action': 'mine-save' });
      await rec.take();
      return rec.trees;
    },
  },
  {
    name: 'mine: the workspace layer without a session is refused, and says why',
    marks: [
      ['data-region', 'mine'],
      ['data-warning', 'mine-workspace-disabled'],
      ['data-mine-state', 'error'],
      ['data-error-code', 'workspace-unresolved'],
    ],
    copy: ['mineWorkspaceNeedsSession', 'error.workspace-unresolved', 'ovWorkspaceDisabled'],
    async run() {
      const page = enPage({ responses: defaultResponses() });
      const rec = recorder(page);
      await rec.take();
      clickTab(rec.last(), 'mine-layer', 'workspace');
      await rec.take();
      clickButton(rec.last(), { 'data-action': 'mine-save' });
      await rec.take();
      return rec.trees;
    },
  },
  {
    name: 'mine: a frozen scope states that the text will not take effect',
    marks: [
      ['data-region', 'mine'],
      ['data-warning', 'mine-frozen'],
      ['data-mine-frozen', 'true'],
      ['data-mine-frozen-certainty', 'certain'],
      ['data-mine-frozen-body', 'true'],
      ['data-mine-frozen-fix', 'true'],
      ['data-mine-effect', 'none'],
      ['data-frozen-state', 'frozen'],
    ],
    copy: ['mineFrozenWarn', 'stReason', 'stFrozenSession', 'mineFrozenHowTo', ['mineFrozenBody', { layer: 'user layer' }]],
    async run() {
      const page = enPage({
        responses: defaultResponses({
          [PATHS.snapshot]: {
            payload: snapshotFixture({
              frozenScope: 'session',
              frozen: true,
              frozenReason: 'the scope collapsed to its complete section',
            }),
          },
        }),
      });
      const rec = recorder(page);
      await rec.take();
      return rec.trees;
    },
  },
  {
    name: 'mine: a frozen save is stored and still refused the success wording',
    marks: [
      ['data-region', 'mine'],
      ['data-warning', 'mine-frozen'],
      ['data-mine-state', 'saved'],
      ['data-mine-effect', 'none'],
      ['data-notice', 'success'],
    ],
    copy: [['mineSavedFrozen', { layer: 'user layer' }], ['savedNoticeFrozen', { layer: 'user layer' }]],
    async run() {
      const page = enPage({
        responses: defaultResponses({
          [PATHS.snapshot]: {
            payload: snapshotFixture({
              frozenScope: 'session',
              frozen: true,
              frozenReason: 'the scope collapsed to its complete section',
            }),
          },
        }),
      });
      const rec = recorder(page);
      await rec.take();
      typeInto(rec.last(), 'mine-text', 'frozen rules');
      await rec.take();
      clickButton(rec.last(), { 'data-action': 'mine-save' });
      await rec.take();
      return rec.trees;
    },
  },
  {
    name: 'mine: a global freeze with a session stays unknown, in the panel too',
    marks: [
      ['data-region', 'mine'],
      ['data-warning', 'mine-frozen'],
      ['data-mine-frozen', 'true'],
      ['data-mine-frozen-certainty', 'unknown'],
      ['data-mine-effect', 'unknown'],
      ['data-mine-state', 'saved'],
      ['data-frozen-state', 'unknown'],
    ],
    copy: [
      'mineFrozenUnknownWarn',
      'mineFrozenHowTo',
      ['mineFrozenUnknownBody', { layer: 'user layer' }],
      ['mineSavedUnknown', { layer: 'user layer' }],
      ['savedNoticeUnknown', { layer: 'user layer' }],
    ],
    async run() {
      const page = enPage({
        useSessions: sessionsHook(SESSIONS_STATE),
        responses: defaultResponses({
          [PATHS.snapshot]: {
            payload: snapshotFixture({
              frozenScope: 'global',
              frozen: true,
              frozenScopeReason: 'session "s2" has no active agent, so this verdict describes the unscoped assembly',
            }),
          },
        }),
      });
      const rec = recorder(page);
      await rec.take();
      typeInto(rec.last(), 'mine-text', 'unknown rules');
      await rec.take();
      clickButton(rec.last(), { 'data-action': 'mine-save' });
      await rec.take();
      return rec.trees;
    },
  },
  {
    name: 'mine: 「恢复默认」 renders its confirmation before deleting',
    marks: [
      ['data-region', 'confirm'],
      ['data-confirm-kind', 'mine-reset'],
    ],
    copy: [['mineResetTitle', { layer: 'user layer' }], 'mineResetBody', 'resetIrreversible', 'confirmYes'],
    async run() {
      const page = enPage({
        responses: defaultResponses({
          [PATHS.overrides]: {
            payload: layeredOverrides([{ name: CUSTOM_SECTION_NAME, action: 'replace', text: 'stored text' }]),
          },
        }),
      });
      const rec = recorder(page);
      await rec.take();
      clickButton(rec.last(), { 'data-action': 'mine-reset' });
      await rec.take();
      return rec.trees;
    },
  },
  {
    name: 'overview: the read-only list offers copy and expand, and no write entry',
    marks: [
      ['data-region', 'overview'],
      ['data-region', 'sections'],
      ['data-note', 'reserved-own-tab'],
      ['data-active-tab', 'overview'],
    ],
    copy: ['copy', 'overviewReservedNote', 'expand', 'viewSections'],
    async run() {
      const page = enPage({ responses: defaultResponses() });
      const rec = recorder(page);
      await rec.take();
      clickAnyTab(rec.last(), 'overview');
      await rec.take();
      clickButton(rec.last(), { 'data-action': 'expand', 'data-section-name': 'harness:identity' });
      await rec.take();
      return rec.trees;
    },
  },
  {
    name: 'overview: the section status markers, and the ineffective diagnosis',
    marks: [
      ['data-region', 'overview'],
      ['data-section-ineffective', 'name-already-present'],
      ['data-warning', 'edit-disabled'],
    ],
    copy: ['ovEffective', 'stAppended', 'stHidden', 'ovReason', 'ovFixHint', 'blockAppendExisting', 'editDisabledOverridable'],
    async run() {
      const payload = snapshotFixture();
      payload.effective.sections[0].applied = false;
      payload.effective.sections[0].overridable = false;
      payload.effective.sections[0].overrideLayer = 'user';
      payload.effective.sections[0].action = 'append';
      payload.effective.sections[0].reason = 'the appended text was replaced further down the assembly pipeline';
      payload.effective.sections[1].action = 'replace';
      payload.effective.sections[2].action = 'append';
      payload.effective.sections[3].action = 'hide';
      // A second row states the gate without a host reason, so the gate's own
      // copy is on screen too.
      payload.effective.sections[3].overridable = false;
      payload.effective.sections[3].reason = null;
      const page = enPage({ responses: defaultResponses({ [PATHS.snapshot]: { payload } }) });
      const rec = recorder(page);
      await rec.take();
      clickAnyTab(rec.last(), 'overview');
      await rec.take();
      return rec.trees;
    },
  },
  {
    name: 'advanced: the legacy list, both destructive buttons and the status detail',
    marks: [
      ['data-region', 'advanced'],
      ['data-region', 'overrides'],
      ['data-region', 'layer-reset'],
      ['data-region', 'advanced-layer'],
      ['data-region', 'status-detail'],
      ['data-region', 'build'],
      ['data-region', 'renderer-info'],
      ['data-active-tab', 'advanced'],
    ],
    copy: ['ovHeading', 'ovMergedNote', 'advReadOnlyNote', 'advReservedTag', 'resetLayersLabel', 'resetLegacyButton', 'resetLayerUser', 'stateHeading'],
    async run() {
      const page = enPage({
        responses: defaultResponses({
          [PATHS.overrides]: {
            payload: overridesFixture({
              merged: {
                overrides: [
                  { name: 'project:alpha', action: 'replace', text: 'alpha overridden', layer: 'user' },
                  { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'stored text', layer: 'user' },
                ],
              },
            }),
          },
        }),
      });
      const rec = recorder(page);
      await rec.take();
      clickAnyTab(rec.last(), 'advanced');
      await rec.take();
      clickTab(rec.last(), 'advanced-layer', 'workspace');
      await rec.take();
      return rec.trees;
    },
  },
  {
    name: 'advanced: 「清除全部覆盖」 renders a confirmation that keeps 「我的 Prompt」',
    marks: [
      ['data-region', 'confirm'],
      ['data-confirm-kind', 'legacy-clear'],
    ],
    copy: [['resetLegacyTitle', { layer: 'user layer' }], ['resetLegacyBody', { layer: 'user layer', count: 1 }], 'resetIrreversible', 'confirmYes'],
    async run() {
      const page = enPage({
        responses: defaultResponses({
          [PATHS.overrides]: {
            payload: overridesFixture({
              user: {
                layer: 'user',
                enabled: true,
                path: '/p',
                reason: null,
                overrides: [
                  { name: 'project:alpha', action: 'replace', text: 'alpha overridden' },
                  { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'stored text' },
                ],
              },
            }),
          },
        }),
      });
      const rec = recorder(page);
      await rec.take();
      clickAnyTab(rec.last(), 'advanced');
      await rec.take();
      clickButton(oneBy(rec.last(), 'data-region', 'layer-reset'), { 'data-action': 'legacy-clear', 'data-layer': 'user' });
      await rec.take();
      return rec.trees;
    },
  },
  {
    name: 'advanced: a legacy clear with nothing frozen still states that 「我的 Prompt」 is kept',
    marks: [
      ['data-region', 'confirm'],
      ['data-confirm-kind', 'legacy-clear'],
      ['data-reset-frozen-count', '0'],
      ['data-reset-reserved-count', '1'],
    ],
    copy: [['resetLegacyEmpty', { layer: 'user layer' }], 'resetIrreversible'],
    async run() {
      const page = enPage({
        responses: defaultResponses({
          [PATHS.overrides]: {
            payload: overridesFixture({
              user: {
                layer: 'user',
                enabled: true,
                path: '/p',
                reason: null,
                overrides: [{ name: CUSTOM_SECTION_NAME, action: 'replace', text: 'stored text' }],
              },
            }),
          },
        }),
      });
      const rec = recorder(page);
      await rec.take();
      clickAnyTab(rec.last(), 'advanced');
      await rec.take();
      clickButton(oneBy(rec.last(), 'data-region', 'layer-reset'), { 'data-action': 'legacy-clear', 'data-layer': 'user' });
      await rec.take();
      return rec.trees;
    },
  },
  {
    name: 'status card: the build stamp in all three verdicts',
    marks: [
      ['data-region', 'build'],
      ['data-build-match', 'true'],
      ['data-build-match', 'false'],
      ['data-build-match', 'unknown'],
      ['data-warning', 'client-build-stale'],
      ['data-warning', 'client-build-unknown'],
      // g-029: the version tag rides on the same ping, so the same walk covers
      // both its answered and its missing form.
      ['data-plugin-version', packageJson.version],
      ['data-plugin-version', 'unknown'],
      // Revision 17: the version moved beside the page title and became a link
      // when the host reports a repository. All three of its forms must be
      // walked: the link, the plain-text fallback, and the node itself.
      ['data-role', 'plugin-version'],
      ['data-plugin-repository', FIXTURE_REPOSITORY_URL],
      ['data-plugin-repository', 'unknown'],
    ],
    copy: ['stBuild', 'stBuildSame', 'stBuildStale', 'stBuildStaleHint', 'stBuildUnknown', 'stBuildUnknownHint', 'stBuildPingFailedHint', 'stateHeading', 'stBuildSelf', 'stBuildServer', 'stPluginVersion', 'stPluginVersionUnknown'],
    async run() {
      const oracle = independentBuildFingerprint(clientSource);
      const same = enPage({
        responses: defaultResponses({ [PATHS.ping]: pingResponse(buildFixture(oracle.hash, oracle.size)) }),
      });
      const sameRec = recorder(same);
      await sameRec.take();

      const edited = `${clientSource.slice(0, clientSource.indexOf('/* @build-fingerprint:begin */') + 40)}x${clientSource.slice(
        clientSource.indexOf('/* @build-fingerprint:begin */') + 41,
      )}`;
      const other = independentBuildFingerprint(edited);
      const stale = enPage({
        responses: defaultResponses({ [PATHS.ping]: pingResponse(buildFixture(other.hash, other.size)) }),
      });
      const staleRec = recorder(stale);
      await staleRec.take();

      const older = enPage({
        responses: defaultResponses({
          [PATHS.ping]: { payload: { ok: true, plugin: 'dsh-prompt-setting', version: '0.0.1' } },
        }),
      });
      const olderRec = recorder(older);
      await olderRec.take();

      const failed = enPage({ responses: defaultResponses({ [PATHS.ping]: new Error('Failed to fetch') }) });
      const failedRec = recorder(failed);
      await failedRec.take();

      return [
        ...(await advancedTrees(sameRec)),
        ...(await advancedTrees(staleRec)),
        ...(await advancedTrees(olderRec)),
        ...(await advancedTrees(failedRec)),
      ];
    },
  },
  {
    name: 'status card: the frozen scope in all three verdicts',
    marks: [
      ['data-frozen-state', 'unfrozen'],
      ['data-frozen-state', 'frozen'],
      ['data-frozen-state', 'unknown'],
      ['data-warning', 'frozen'],
      ['data-warning', 'frozen-unknown'],
    ],
    copy: ['stUnfrozenGlobal', 'stFrozenSession', 'stFrozenUnknown', 'stReason'],
    async run() {
      const global = enPage({ responses: defaultResponses() });
      const globalRec = recorder(global);
      await globalRec.take();

      const frozen = enPage({
        useSessions: sessionsHook(SESSIONS_STATE),
        responses: defaultResponses({
          [PATHS.snapshot]: {
            payload: snapshotFixture({
              frozenScope: 'session',
              frozen: true,
              frozenReason: 'the scope collapsed to its complete section',
            }),
          },
        }),
      });
      const frozenRec = recorder(frozen);
      await frozenRec.take();

      const unknown = enPage({
        useSessions: sessionsHook(SESSIONS_STATE),
        responses: defaultResponses({
          [PATHS.snapshot]: {
            payload: snapshotFixture({
              frozenScope: 'global',
              frozenScopeReason: 'session "s2" has no active agent, so this verdict describes the unscoped assembly',
            }),
          },
        }),
      });
      const unknownRec = recorder(unknown);
      await unknownRec.take();

      return [
        ...(await advancedTrees(globalRec)),
        ...(await advancedTrees(frozenRec)),
        ...(await advancedTrees(unknownRec)),
      ];
    },
  },
  {
    name: 'status card: an unmounted assembly and a degraded session seat',
    marks: [
      ['data-warning', 'not-mounted'],
      ['data-warning', 'session-degraded'],
      ['data-region', 'session'],
    ],
    copy: ['stMountedOff', 'sessionLimit', 'sessionManualPlaceholder', 'sessionApply', 'sessionGlobal'],
    async run() {
      const unmounted = enPage({
        scopeOpen: true,
        responses: defaultResponses({ [PATHS.snapshot]: { payload: snapshotFixture({ mounted: false }) } }),
      });
      const unmountedRec = recorder(unmounted);
      await unmountedRec.take();

      const manual = enPage({ scopeOpen: true, responses: defaultResponses() });
      const manualRec = recorder(manual);
      await manualRec.take();

      return [...(await advancedTrees(unmountedRec)), ...manualRec.trees];
    },
  },
  {
    name: 'error banners: every named rejection code, kept next to the host message',
    marks: [
      ['data-error-code', 'not-found'],
      ['data-error-code', 'workspace-unresolved'],
      ['data-error-code', 'assemble-failed'],
    ],
    copy: ['error.not-found', 'error.workspace-unresolved', 'error.assemble-failed', 'loadFailed', 'errCode', 'errDetail'],
    async run() {
      const trees = [];
      for (const [code, status] of [
        ['not-found', 404],
        ['workspace-unresolved', 400],
        ['assemble-failed', 503],
      ]) {
        const page = enPage({
          responses: defaultResponses({
            [PATHS.snapshot]: { status, payload: { ok: false, code, message: `server says ${code}` } },
          }),
        });
        const rec = recorder(page);
        await rec.take();
        trees.push(...rec.trees);
      }
      return trees;
    },
  },
  {
    name: 'error banners: an unreachable host is the transport error, not a blank',
    marks: [
      ['data-render-state', 'ok'],
      ['data-region', 'status'],
    ],
    copy: ['errNetwork', 'loadFailed'],
    async run() {
      const page = enPage({
        responses: defaultResponses({
          [PATHS.snapshot]: new Error('Failed to fetch'),
          [PATHS.overrides]: new Error('Failed to fetch'),
        }),
      });
      const rec = recorder(page);
      await rec.take();
      return rec.trees;
    },
  },
  {
    name: 'scope summary: the「查看范围」block ships collapsed, with no picker body',
    marks: [
      ['data-region', 'scope-summary'],
      ['data-scope-open', 'false'],
      ['data-action', 'scope-toggle'],
      ['data-renderer', 'fallback'],
    ],
    copy: [
      'sessionHeading',
      'scopeEdit',
      'scopeSummaryFlat',
      ['sessionCurrentLabel', { label: 'Alpha three' }],
      // g-055: the block's one sentence and the panel's own write-target line.
      'promptBlockNote',
      ['mineTargetNote', { layer: 'user layer', scope: 'Alpha three' }],
    ],
    async run() {
      const page = enPage({ useSessions: sessionsHook(WORKSPACE_SESSIONS), responses: defaultResponses() });
      const rec = recorder(page);
      await rec.take();
      return rec.trees;
    },
  },
  {
    name: 'session selector: the workspace tree, its archived note and its search hint',
    marks: [
      ['data-region', 'session-tree'],
      ['data-region', 'session'],
      ['data-warning', 'scope-archived-hidden'],
      ['data-session-mode', 'sessions'],
    ],
    copy: ['sessionHeading', 'sessionSearch', 'scopeSearchHint', 'sessionKeyboardHint'],
    async run() {
      const page = enPage({
        scopeOpen: true,
        useSessions: sessionsHook(WORKSPACE_SESSIONS),
        useWorkspaces: workspacesHook(workspacesFixture()),
        responses: defaultResponses(),
      });
      const rec = recorder(page);
      await rec.take();
      typeInto(rec.last(), 'session-search', 'zzz-no-match');
      await rec.take();
      const noMatch = enPage({
        scopeOpen: true,
        useSessions: sessionsHook(WORKSPACE_SESSIONS),
        useWorkspaces: workspacesHook(workspacesFixture()),
        responses: defaultResponses(),
      });
      const noMatchRec = recorder(noMatch);
      await noMatchRec.take();
      typeInto(noMatchRec.last(), 'session-search', 'zzz-no-match');
      await noMatchRec.take();
      return [...rec.trees, ...noMatchRec.trees];
    },
  },
  {
    name: 'session selector: the flat fallback says it is degraded',
    marks: [
      ['data-region', 'session-list'],
      ['data-warning', 'scope-degraded'],
      ['data-session-mode', 'sessions'],
    ],
    copy: ['scopeDegraded', 'sessionSearch', 'sessionKeyboardHint'],
    async run() {
      const page = enPage({
        scopeOpen: true,
        useSessions: sessionsHook(FILTER_SESSIONS),
        responses: defaultResponses(),
      });
      const rec = recorder(page);
      await rec.take();
      typeInto(rec.last(), 'session-search', 'nothing matches this');
      await rec.take();
      return rec.trees;
    },
  },
  {
    name: 'session selector: a catalog over both render caps warns instead of spreading',
    marks: [
      ['data-warning', 'scope-truncated'],
      ['data-warning', 'scope-groups-truncated'],
      ['data-region', 'session-tree'],
    ],
    copy: [['scopeTruncated', { n: 100 }], 'scopeGroupsTruncated'],
    async run() {
      // Every group open at once is what exhausts the shared row budget: the
      // default walk (one open group) can never reach the cap.
      const wideState = manyWorkspaceSessions(20, 100);
      const wide = enPage({
        scopeOpen: true,
        useSessions: sessionsHook(wideState.sessions),
        useWorkspaces: workspacesHook(wideState.workspaces),
        responses: defaultResponses(),
      });
      const wideRec = recorder(wide);
      await wideRec.take();
      typeInto(wideRec.last(), 'session-search', 'Session');
      await wideRec.take();

      const grouped = enPage({
        scopeOpen: true,
        useSessions: sessionsHook(manyWorkspaceSessions(45, 1).sessions),
        useWorkspaces: workspacesHook(manyWorkspaceSessions(45, 1).workspaces),
        responses: defaultResponses(),
      });
      const groupedRec = recorder(grouped);
      await groupedRec.take();

      return [...wideRec.trees, ...groupedRec.trees];
    },
  },
  {
    name: 'the primitives renderer draws the same copy through the official atoms',
    marks: [
      ['data-renderer', 'primitives'],
      ['data-region', 'sections'],
      ['data-region', 'full'],
      ['data-region', 'overrides'],
      ['data-region', 'history-diff'],
      ['data-diff-block', 'primitives'],
      ['data-tab-group', 'main'],
    ],
    copy: ['title', 'viewFull', 'ovHeading', 'histDiffHeading'],
    async run() {
      const page = enPage({ primitives: 'ok', responses: defaultResponses() });
      const rec = recorder(page);
      await rec.take();
      // The tabs are hand-built under every renderer (g-063 H2), so they are
      // picked by value alone — the same selector both branches answer.
      clickAnyTab(rec.last(), 'overview');
      await rec.take();
      clickAnyTab(rec.last(), 'full');
      await rec.take();
      clickAnyTab(rec.last(), 'advanced');
      await rec.take();
      clickAnyTab(rec.last(), 'history');
      await rec.take();
      clickNode(historyRowOf(rec.last(), '2'));
      await rec.take();
      clickNode(historyRowOf(rec.last(), '1'));
      await rec.take();
      return rec.trees;
    },
  },
  {
    // g-066: 「预设」 was the one first-level tab the sweep never walked. Its
    // two en strings even carried CJK brackets (`「My Prompt」`), which is
    // precisely the leak this sweep exists to catch — the case below is what
    // closed the gap, and `EN_REQUIRED_MARKERS` keeps it closed.
    name: 'presets: the library lists a stored preset and its workspace state',
    marks: [
      ['data-active-tab', 'presets'],
      ['data-region', 'presets'],
      ['data-region', 'presets-state'],
      ['data-region', 'presets-list'],
      // g-082: the tag surface — the filter bar, the manager and the editor's
      // picker are all copy-bearing, and the deletion question is too.
      ['data-region', 'preset-tags-bar'],
      ['data-preset-tag-filter', 'tag-1'],
      ['data-region', 'preset-tag-dialog'],
      ['data-region', 'preset-tag-picker'],
      ['data-confirm-kind', 'tag-delete'],
    ],
    copy: [
      'presetsHeading',
      'presetsNote',
      'presetsListHeading',
      'presetNewHeading',
      'presetSaveAsCurrent',
      'presetSaveAsCurrentHint',
      'presetEdit',
      'presetDelete',
      'presetApplyTo',
      'presetTagManager',
      'presetTagSave',
      'presetTagPickerHint',
      ['presetTagDeleteConfirmTitle', { name: 'Terse' }],
      ['presetTagDeleteConfirmBody', { count: 1 }],
    ],
    async run() {
      const page = enPage({
        responses: defaultResponses({
          [PATHS.presets]: {
            payload: presetsFixture({
              // g-082: the tag names are copy too — an English sweep that only
              // renders the bar's「All」 chip would never have seen these.
              tags: [
                { id: 'tag-1', name: 'Terse', createdAt: '2024-01-01T00:00:00.000Z', updatedAt: '2024-01-01T00:00:00.000Z' },
                { id: 'tag-2', name: 'Code', createdAt: '2024-01-02T00:00:00.000Z', updatedAt: '2024-01-02T00:00:00.000Z' },
              ],
              presets: [
                {
                  id: 'preset-1',
                  name: 'Short answers',
                  action: 'replace',
                  text: 'Be brief.',
                  tagIds: ['tag-1'],
                  createdAt: '2024-01-01T00:00:00.000Z',
                  updatedAt: '2024-01-01T00:00:00.000Z',
                },
              ],
              applied: [
                {
                  workspaceRoot: '/work/alpha',
                  base: null,
                  stack: [
                    {
                      presetId: 'preset-1',
                      presetName: 'Short answers',
                      orphan: false,
                      appliedAt: '2024-01-03T00:00:00.000Z',
                    },
                  ],
                },
              ],
            }),
          },
        }),
      });
      const rec = recorder(page);
      await rec.take();
      clickAnyTab(rec.last(), 'presets');
      await rec.take();
      // g-082: walk the tag surface too — the manager, its edit form, the
      // deletion question and the editor's picker. Each carries real copy.
      clickButton(rec.last(), { 'data-action': 'preset-tags-manage' });
      await rec.take();
      clickButton(rec.last(), { 'data-action': 'tag-edit', 'data-preset-tag': 'tag-1' });
      await rec.take();
      clickButton(rec.last(), { 'data-action': 'tag-delete', 'data-preset-tag': 'tag-1' });
      await rec.take();
      clickButton(rec.last(), { 'data-action': 'confirm-no' });
      await rec.take();
      clickButton(rec.last(), { 'data-action': 'tag-dialog-close' });
      await rec.take();
      clickButton(rec.last(), { 'data-action': 'preset-edit', 'data-preset-id': 'preset-1' });
      await rec.take();
      return rec.trees;
    },
  },
  {
    // g-070: the first-level bar's two new decorations. Both are copy-bearing
    // (`tabUpdateBadge` is a `title`/`aria-label`), so they belong in the sweep:
    // a hardcoded Chinese tooltip on the dot is exactly the leak this catches.
    name: 'the first-level bar carries the preset count and the update dot',
    marks: [
      ['data-role', 'tab-count'],
      ['data-role', 'tab-update-dot'],
      ['data-tab-group', 'main'],
    ],
    copy: ['tabPresets', 'tabUpdateBadge'],
    async run() {
      const page = enPage({
        responses: defaultResponses({ [PATHS.updateCheck]: { payload: updateAvailableFixture() } }),
      });
      return [await page.flush()];
    },
  },
  {
    name: 'the render-failure card falls back to readable copy, never a blank',
    marks: [['data-render-state', 'error'], ['data-renderer', 'fallback']],
    raw: ['render failure', 'Error'],
    async run() {
      const { module, runtime } = loadClient('throw');
      const { registrations } = mountClient(module);
      const props = {
        // A translator that explodes: `t` is the broken thing here.
        t: () => {
          throw new Error('translator exploded');
        },
        ...registrations[0].options.inject(),
      };
      return [expandTree(runtime.render(registrations[0].component, props).tree)];
    },
  },
];

/**
 * The `data-*` markers the sweep must have rendered. It is the machine-checked
 * half of "the sweep really walked these branches": a case that renders nothing
 * can never satisfy its own `marks`, and this list fails if a case is dropped.
 */
const EN_REQUIRED_MARKERS = [
  // g-015: the first-level tabs and the surfaces they own — five since g-038
  // split 「历史与备份」 into 「版本历史」 and 「备份与恢复」.
  'data-region=tabs',
  'data-region=tab-panel',
  // g-070: the two decorations on the first-level bar — a count on「我的预设」
  // and a red dot on「高级」. Both are copy-bearing (the dot through
  // `title`/`aria-label`), so both must be walked by the en sweep.
  'data-role=tab-count',
  'data-role=tab-update-dot',
  'data-active-tab=mine',
  'data-active-tab=overview',
  'data-active-tab=history',
  'data-active-tab=backup',
  'data-active-tab=advanced',
  // g-066: 「预设」 was the sixth first-level tab and the one the sweep had
  // never rendered; its two en strings carried CJK brackets until this case
  // walked the surface.
  'data-active-tab=presets',
  'data-region=presets',
  'data-region=presets-list',
  'data-region=presets-state',
  // g-082: the tag surface the preset tab owns.
  'data-region=preset-tags-bar',
  'data-region=preset-tag-dialog',
  'data-region=preset-tag-picker',
  'data-confirm-kind=tag-delete',
  'data-preset-tag-filter=tag-1',
  'data-region=mine',
  'data-region=mine-layer',
  // g-084: the read-only status summary and its「详情」entry, with the no-record
  // and coverage variants the sweep's case renders.
  'data-region=mine-status',
  'data-action=mine-status-detail',
  'data-mine-status-assembly=none',
  'data-mine-status-coverage=ready',
  // g-055: the write-target line inside the panel, and the block whose header is
  // the scope card above the tabs (the block carries the sentence, not a second
  // title — review round 1).
  'data-region=mine-target',
  'data-region=prompt-block',
  'data-role=prompt-block-note',
  'data-region=overview',
  'data-region=advanced',
  'data-region=advanced-layer',
  'data-region=status',
  'data-region=status-detail',
  'data-region=renderer-info',
  'data-region=sections',
  'data-region=filters',
  'data-region=full',
  'data-region=diff',
  'data-region=overrides',
  'data-region=history-tab',
  'data-region=history',
  'data-region=history-scope',
  'data-region=history-scope-summary',
  'data-region=history-scope-picker',
  'data-role=history-scope-summary-label',
  'data-role=history-scope-search',
  'data-role=history-scope-option',
  'data-role=history-scope-no-match',
  'data-history-scope-list=scroll',
  'data-region=history-list',
  'data-region=history-pager',
  'data-region=history-modal-overlay',
  'data-region=history-preview-modal',
  'data-region=history-diff-modal',
  'data-region=history-diff',
  'data-region=history-diff-tools',
  'data-action=diff-clear',
  'data-role=history-compare-hint',
  'data-region=backup-tab',
  'data-region=transfer',
  // g-074 att-002 (criterion 9): the import preview's whole-document
  // replacement warning and its per-entry skipped rows, so the en sweep walks
  // both branches instead of only the layer view.
  'data-import-replaces=true',
  'data-import-skipped-row=workspace',
  'data-region=layer-reset',
  'data-region=confirm',
  // A confirmation is a fixed, centered overlay rather than an inline card, so
  // the trigger's place in the page flow never decides where it lands.
  'data-region=confirm-overlay',
  // The dialog's three typographic levels are structural, not just styling.
  'data-role=confirm-body',
  'data-role=confirm-irreversible',
  'data-role=confirm-actions',
  'data-region=session',
  'data-region=session-tree',
  'data-region=session-list',
  // g-016: the collapsed summary and both states of its「更改」switch.
  'data-region=scope-summary',
  'data-scope-open=false',
  'data-scope-open=true',
  'data-action=scope-toggle',
  'data-role=scope-summary-label',
  'data-role=scope-summary-hint',
  'data-region=build',
  'data-renderer=fallback',
  'data-renderer=primitives',
  'data-diff-block=primitives',
  // 「我的 Prompt」: every state the panel can be in, and both confirmations.
  'data-mine-state=unconfigured',
  'data-mine-state=dirty',
  'data-mine-state=saved',
  'data-mine-state=error',
  'data-mine-error=true',
  'data-warning=mine-frozen',
  // g-021: the frozen block's own markers, and the effect marker that keeps
  // "saved" from being read as "effective".
  'data-mine-frozen=true',
  'data-mine-frozen-body=true',
  'data-mine-frozen-fix=true',
  'data-mine-frozen-certainty=certain',
  'data-mine-frozen-certainty=unknown',
  'data-mine-effect=none',
  'data-mine-effect=unknown',
  'data-mine-effect=next-turn',
  'data-warning=mine-workspace-disabled',
  // g-027: the third control of the write surface — the one that only drops an
  // unsaved draft — must exist for the en sweep to have seen it rendered.
  'data-action=mine-cancel',
  'data-confirm-kind=mine-reset',
  'data-confirm-kind=legacy-clear',
  'data-confirm-kind=reset-layer',
  'data-note=reserved-own-tab',
  'data-note=overrides-read-only',
  'data-override-reserved=true',
  'data-reset-frozen-count=1',
  // 提示词总览 is read-only, and says what it diagnoses.
  'data-section-ineffective=name-already-present',
  'data-warning=edit-disabled',
  'data-empty=sections',
  'data-empty=overrides',
  'data-build-match=true',
  'data-build-match=false',
  'data-build-match=unknown',
  // g-029: the plugin version is shown beside the build stamp, in both the
  // answered form (the version the host really sends) and the missing one.
  `data-plugin-version=${packageJson.version}`,
  'data-plugin-version=unknown',
  // Revision 17: the version node beside the title, in its linked form (the URL
  // the fixture host reports) and its plain-text form (no URL answered).
  'data-role=plugin-version',
  `data-plugin-repository=${FIXTURE_REPOSITORY_URL}`,
  'data-plugin-repository=unknown',
  'data-frozen-state=unfrozen',
  'data-frozen-state=frozen',
  'data-frozen-state=unknown',
  'data-error-code=not-found',
  'data-error-code=workspace-unresolved',
  'data-error-code=assemble-failed',
  'data-error-code=write-locked',
  'data-phase=empty',
  'data-phase=loading',
  'data-warning=client-build-stale',
  'data-warning=client-build-unknown',
  'data-warning=frozen',
  'data-warning=frozen-unknown',
  'data-warning=not-mounted',
  'data-warning=rendered-unresolved',
  'data-warning=scope-degraded',
  'data-warning=scope-archived-hidden',
  'data-warning=scope-truncated',
  'data-warning=scope-groups-truncated',
  'data-warning=session-degraded',
  'data-warning=session-no-match',
  'data-warning=full-filtered',
  'data-warning=truncated',
  'data-import-plan=true',
  'data-diff-row=project:alpha',
  'data-hd-row=project:alpha',
  'data-render-state=error',
];


// #endregion

test('client: the english render sweep shows no CJK and no bare key, in any branch', async () => {
  const problems = [];
  const observed = new Set();
  let stringsSwept = 0;

  for (const testCase of EN_SWEEP_CASES) {
    const trees = await testCase.run();
    assert.ok(trees.length > 0, `${testCase.name}: the case drew at least one tree`);

    // Every tree the case drew counts: a case that walks several states asserts
    // each marker somewhere in that walk, and every tree is swept for leaks.
    const caseMarkers = new Set();
    const caseStrings = [];
    for (const tree of trees) {
      stringsSwept += stringsByMarker(tree).length;
      for (const problem of englishProblems(tree)) {
        problems.push({ case: testCase.name, ...problem });
      }
      for (const marker of dataMarkers(tree)) {
        caseMarkers.add(marker);
        observed.add(marker);
      }
      for (const entry of stringsByMarker(tree)) caseStrings.push(entry.text);
    }

    for (const [attribute, value] of testCase.marks || []) {
      if (!caseMarkers.has(`${attribute}=${value}`)) {
        problems.push({ case: testCase.name, kind: 'missing-branch', key: `${attribute}=${value}` });
      }
    }
    for (const entry of testCase.copy || []) {
      const [key, params] = Array.isArray(entry) ? entry : [entry, null];
      const template = EN_TABLE[key];
      const expected = params === null ? template : fillText(template, params);
      if (typeof template !== 'string' || expected.trim() === '') {
        problems.push({ case: testCase.name, kind: 'unknown-copy-key', key });
      } else if (!caseStrings.some((text) => text.includes(expected))) {
        problems.push({ case: testCase.name, kind: 'missing-copy', key, expected });
      }
    }
    for (const literal of testCase.raw || []) {
      if (!caseStrings.some((text) => text.includes(literal))) {
        problems.push({ case: testCase.name, kind: 'missing-literal', key: literal });
      }
    }
  }

  // Hand the observed markers to the coverage test even when a sweep assertion
  // below fails, so the two assertions stay independently readable.
  observedMarkers = observed;

  // The sweep guards the table itself too: a key missing from `en` renders as
  // its own identifier, and a key blanked to `''` renders as nothing at all —
  // neither is CJK, so neither would be caught by the checks above.
  const brokenTable = Object.keys(SWEEP_TABLES.zh).filter((key) => {
    const value = EN_TABLE[key];
    return typeof value !== 'string' || value.trim() === '' || value === key;
  });
  assert.deepEqual(brokenTable, [], 'every en key must carry its own non-empty copy');

  // Not vacuous: the sweep really rendered a lot of localized text.
  assert.ok(stringsSwept > 2000, `the sweep swept ${stringsSwept} rendered strings`);
  assert.deepEqual(problems, []);
});

test('client: the english sweep really walked every required branch marker', () => {
  const missing = EN_REQUIRED_MARKERS.filter((marker) => !observedMarkers.has(marker));
  assert.deepEqual(missing, [], 'the sweep must render every branch it claims to cover');
});

test('client: the packaged file list still excludes the tests', () => {
  assert.ok(packageJson.files.includes('client.js'));
  assert.ok(!packageJson.files.includes('test'));
});


// ---------------------------------------------------------------------------
// Revision 9 (g-026): the variable-substitution switch on「我的 Prompt」.
//
// The panel half of the feature is copy-heavy by design — the switch changes
// what a text box MEANS, and the one thing the user can no longer do (write a
// literal `{{...}}`) has to be on screen next to the state, not in a document
// nobody opens. The assertions below therefore check the machine-readable state
// AND the consequence text, and they check that the state comes back from the
// host rather than from local optimism.
// ---------------------------------------------------------------------------

/** A snapshot fixture with the switch in a given state. */
function withSwitch(snapshot, interpolate) {
  return { ...snapshot, layers: { ...snapshot.layers, interpolate } };
}

/** Every rendered string of one tree, as one blob. */
function renderedStrings(tree) {
  return stringsByMarker(tree).map((entry) => entry.text).join('\n');
}

test('g-026 client: the panel carries the switch, its state and its consequence', async () => {
  const page = enPage({ responses: defaultResponses() });
  const rec = recorder(page);
  await rec.take();
  const tree = rec.last();

  const region = oneBy(tree, 'data-region', 'mine-interpolate');
  assert.equal(region.props['data-mine-interpolate'], 'off');
  assert.equal(oneBy(tree, 'data-mine-interpolate-state', 'off').props.children, 'OFF');
  assert.match(
    oneBy(tree, 'data-mine-interpolate-stated', 'inherit').props.children,
    /inherits the user layer/,
    'a layer that states nothing must be distinguishable from one that states OFF',
  );

  const toggle = oneBy(tree, 'data-action', 'mine-interpolate');
  assert.equal(toggle.props['aria-pressed'], 'false');
  assert.equal(toggle.props['data-mine-interpolate-layer'], 'user');
  assert.equal(toggle.props.disabled, false);
  assert.equal(toggle.props.children, 'Turn variable substitution on');

  // The consequence is stated where the state is: no escape syntax, so no
  // literal `{{...}}` any more. g-080: the note lists the variables this DSH
  // actually registers (`cwd` is absent on the 0.2.1 line) and names the
  // retirement in the copy beside it.
  const strings = renderedStrings(tree);
  assert.match(strings, /no escape syntax/i);
  assert.match(strings, /literal \{\{\.\.\.\}\}/i);
  assert.match(strings, /variables this DSH registers: \{\{model\}\}, \{\{provider\}\}/);
  assert.match(strings, /retired in DSH 0\.2\.1-rc\.1/);
  assert.match(strings, /saved per selected layer/, 'and how the value is scoped');
});

test('g-080 client: the panel lists what the host registers, and an unknown table stays unknown', async () => {
  // The 0.2.1 line registers model/provider only: `{{cwd}}` is absent from the
  // list (the copy beside it names the retirement), so the panel never
  // advertises a variable this DSH cannot expand.
  const retired = enPage({ responses: defaultResponses() });
  const retiredTree = await retired.flush();
  assert.match(renderedStrings(retiredTree), /variables this DSH registers: \{\{model\}\}, \{\{provider\}\}\./);

  // An older DSH still registers cwd — the same panel must show it, unchanged.
  const legacy = enPage({
    responses: defaultResponses({
      [PATHS.interpolate]: { payload: { ok: true, variables: ['cwd', 'model', 'provider'], variablesError: null } },
    }),
  });
  const legacyTree = await legacy.flush();
  assert.match(renderedStrings(legacyTree), /variables this DSH registers: \{\{cwd\}\}, \{\{model\}\}, \{\{provider\}\}/);

  // No table (probe failed / old Host): `?`, never a guessed list.
  const unknown = enPage({
    responses: defaultResponses({
      [PATHS.interpolate]: { payload: { ok: true, variables: null, variablesError: 'the probe failed' } },
    }),
  });
  const unknownTree = await unknown.flush();
  assert.match(renderedStrings(unknownTree), /variables this DSH registers: \?\./);
});

test('g-026 client: when the host says ON the panel says ON and offers the way back', async () => {
  const page = enPage({
    responses: defaultResponses({
      [PATHS.snapshot]: { payload: withSwitch(snapshotFixture(), { effective: true, user: true, workspace: null }) },
    }),
  });
  const rec = recorder(page);
  await rec.take();
  const tree = rec.last();

  assert.equal(oneBy(tree, 'data-region', 'mine-interpolate').props['data-mine-interpolate'], 'on');
  assert.equal(oneBy(tree, 'data-mine-interpolate-state', 'on').props.children, 'ON');
  const toggle = oneBy(tree, 'data-action', 'mine-interpolate');
  assert.equal(toggle.props['aria-pressed'], 'true');
  assert.equal(toggle.props.children, 'Turn variable substitution off');
  assert.match(oneBy(tree, 'data-mine-interpolate-stated', 'true').props.children, /states ON explicitly/);
});

test('g-026 client: clicking the switch writes it to the selected layer and re-reads the host state', async () => {
  const page = enPage({ responses: defaultResponses() });
  const rec = recorder(page);
  await rec.take();
  const before = urlsFor(page, PATHS.snapshot).length;

  clickButton(rec.last(), { 'data-action': 'mine-interpolate' });
  await rec.take();

  const calls = page.router.calls.filter(
    (call) => call.url.startsWith(PATHS.interpolate) && call.init && call.init.method === 'PUT',
  );
  assert.equal(calls.length, 1);
  assert.equal(calls[0].init.method, 'PUT');
  assert.deepEqual(JSON.parse(calls[0].init.body), { enabled: true, layer: 'user' });
  // The state is the host's answer, so the snapshot is re-read instead of the
  // button flipping itself optimistically.
  assert.equal(urlsFor(page, PATHS.snapshot).length > before, true);
  assert.equal(rec.last() !== null, true);
});

test('g-026 client: a refused switch keeps the host code and message, and the state does not move', async () => {
  const page = enPage({
    responses: defaultResponses({
      [PATHS.interpolate]: {
        status: 400,
        ok: false,
        payload: { ok: false, code: 'unresolvable-variable', message: 'the user layer contains 1 prompt reference(s) that would throw' },
      },
    }),
  });
  const rec = recorder(page);
  await rec.take();
  clickButton(rec.last(), { 'data-action': 'mine-interpolate' });
  await rec.take();
  const tree = rec.last();

  oneBy(tree, 'data-mine-interpolate-error', 'true');
  const strings = renderedStrings(tree);
  assert.match(strings, /unresolvable-variable/, 'the host code is on screen');
  assert.match(strings, /would throw/, 'and so is the host message');
  // Nothing moved: the button still offers to turn it on.
  assert.equal(oneBy(tree, 'data-action', 'mine-interpolate').props.children, 'Turn variable substitution on');
});

test('g-026 client: the workspace layer needs a session before its switch can be written', async () => {
  const page = enPage({ responses: defaultResponses() });
  const rec = recorder(page);
  await rec.take();
  clickTab(rec.last(), 'mine-layer', 'workspace');
  await rec.take();
  const tree = rec.last();

  const toggle = oneBy(tree, 'data-action', 'mine-interpolate');
  assert.equal(toggle.props['data-mine-interpolate-layer'], 'workspace');
  assert.equal(toggle.props.disabled, true, 'no session ⇒ the workspace layer cannot be written');
  oneBy(tree, 'data-warning', 'mine-interpolate-locked');
  assert.match(renderedStrings(tree), /workspace layer needs a selected session/i);
  // And a click does not even reach the transport (the mount's variable read is
  // a `GET`, so only writes count here).
  const before = page.router.calls.filter(
    (call) => call.url.startsWith(PATHS.interpolate) && call.init && call.init.method === 'PUT',
  ).length;
  assert.equal(before, 0);
});

// ---------------------------------------------------------------------------
// Revision 12 (g-026 att-002): the audit's F2/F4/F5 on the panel.
//
// F4 — the layer needs THREE states, and the inherited-ON case has to be named:
//      with only two, "turn it off" on a layer that states nothing is a click
//      that changes nothing while the session keeps interpolating.
// F2 — the advisories the host returns with an accepted write have to be on
//      screen; a dropped warning is a user who never learns that one turn will
//      fail to assemble.
// F5 — a degraded layer contributes nothing, so the panel says so (and how to
//      recover) where the text box is.
// ---------------------------------------------------------------------------

test('g-026 rev12 client: the layer state control offers inherit/on/off and selects the host one', async () => {
  const page = enPage({
    responses: defaultResponses({
      [PATHS.snapshot]: { payload: withSwitch(snapshotFixture(), { effective: true, user: null, workspace: true }) },
    }),
  });
  const rec = recorder(page);
  await rec.take();
  const tree = rec.last();

  // The user layer states nothing while the effective value is ON: the state the
  // old toggle could not distinguish from OFF.
  const choice = (value) => oneBy(tree, 'data-mine-interpolate-set', value);
  assert.deepEqual(
    ['inherit', 'on', 'off'].map((value) => choice(value).props['data-mine-interpolate-set-active']),
    ['true', 'false', 'false'],
  );
  oneBy(tree, 'data-warning', 'mine-interpolate-inherited');
  assert.match(renderedStrings(tree), /inherits ON/, 'the consequence is spelled out, not implied');
  assert.match(renderedStrings(tree), /writes false/, 'and so is what the third state does');

  // Clicking "off" writes the boolean false — the state the toggle cannot express.
  clickButton(tree, { 'data-action': 'mine-interpolate-state', 'data-mine-interpolate-set': 'off' });
  await rec.take();
  // g-080: the mount's own `GET /interpolate` (variable names) is not this
  // assertion's subject — only the switch write is.
  const calls = page.router.calls.filter(
    (call) => call.url.startsWith(PATHS.interpolate) && call.init && call.init.method === 'PUT',
  );
  assert.equal(calls.length, 1);
  assert.equal(calls[0].init.method, 'PUT');
  assert.deepEqual(JSON.parse(calls[0].init.body), { state: 'off', layer: 'user' });
  // The toggle keeps its two-valued spelling: on→off is still an exact revert.
  const toggle = oneBy(rec.last(), 'data-action', 'mine-interpolate');
  assert.equal(toggle.props['aria-pressed'], 'true');
});

test('g-026 rev12 client: a layer that states OFF is shown as OFF, and the state control can set it back', async () => {
  const page = enPage({
    useSessions: sessionsHook(SESSIONS_STATE),
    responses: defaultResponses({
      [PATHS.snapshot]: { payload: withSwitch(snapshotFixture(), { effective: false, user: true, workspace: false }) },
    }),
  });
  const rec = recorder(page);
  await rec.take();
  clickTab(rec.last(), 'mine-layer', 'workspace');
  await rec.take();
  const tree = rec.last();

  const choice = (value) => oneBy(tree, 'data-mine-interpolate-set', value);
  assert.equal(choice('off').props['data-mine-interpolate-set-active'], 'true');
  assert.equal(choice('inherit').props['data-mine-interpolate-set-active'], 'false');
  assert.equal(choice('inherit').props.disabled, false, 'a session is selected, so the workspace layer is writable');

  clickButton(tree, { 'data-action': 'mine-interpolate-state', 'data-mine-interpolate-set': 'inherit' });
  await rec.take();
  const calls = page.router.calls.filter(
    (call) => call.url.startsWith(PATHS.interpolate) && call.init && call.init.method === 'PUT',
  );
  assert.equal(calls.length, 1);
  assert.deepEqual(JSON.parse(calls[0].init.body), { state: 'inherit', layer: 'workspace', session: 's2' });
});

test('g-026 rev12 client: the advisories of an accepted save are rendered, not dropped', async () => {
  const warned = {
    ...overridesFixture(),
    warnings: [
      { name: 'model', kind: 'undefined-value', code: 'unresolved-at-save', message: 'registered but has no value' },
    ],
  };
  const page = enPage({ responses: defaultResponses({ [PATHS.overrides]: { payload: warned } }) });
  let tree = await page.flush();

  // Nothing is claimed before a write has happened.
  assert.equal(collect(tree, (node) => node.props && node.props['data-mine-warnings'] === 'true').length, 0);

  typeInto(tree, 'mine-text', 'I am {{model}}');
  tree = await page.flush();
  clickButton(tree, { 'data-action': 'mine-save' });
  tree = await page.flush();

  oneBy(tree, 'data-warning', 'mine-warnings');
  oneBy(tree, 'data-mine-warnings-list', 'true');
  const shown = renderedStrings(tree);
  assert.match(shown, /Saved, with references to note/, 'the heading says the save happened');
  assert.match(shown, /reference model/, 'and names the reference');
  // A successful save is still a successful save: the advisory is not an error.
  assert.equal(markerOf(tree, 'data-mine-state'), 'saved');
});

test('g-026 rev12 client: an accepted switch write clears the advisories, and a new draft does too', async () => {
  const warned = {
    ok: true,
    interpolateCustom: true,
    layer: 'user',
    state: 'on',
    saved: { enabled: true, state: 'on' },
    warnings: [{ name: 'model', kind: 'undefined-value', code: 'unresolved-at-save', message: 'no value' }],
    effectiveFrom: 'next-turn',
  };
  const clean = { ...warned, warnings: [] };
  let first = true;
  const page = enPage({
    responses: defaultResponses({
      // g-080: the mount's read and the two writes share one path; only a PUT
      // consumes the warned→clean sequence.
      [PATHS.interpolate]: (url, init) => {
        // The mount's read carries no `method`; only a PUT consumes the sequence.
        if (init === undefined || init === null || init.method === undefined || init.method === 'GET') {
          return { payload: { ok: true, variables: ['model', 'provider'], variablesError: null } };
        }
        const payload = first ? warned : clean;
        first = false;
        return { payload };
      },
    }),
  });
  const rec = recorder(page);
  await rec.take();

  clickButton(rec.last(), { 'data-action': 'mine-interpolate' });
  await rec.take();
  const withAdvisory = rec.last();
  oneBy(withAdvisory, 'data-warning', 'mine-warnings');

  // A second write that carries none clears them rather than leaving a stale
  // warning on screen for a state it no longer describes.
  clickButton(rec.last(), { 'data-action': 'mine-interpolate' });
  await rec.take();
  assert.equal(
    collect(rec.last(), (node) => node.props && node.props['data-mine-warnings'] === 'true').length,
    0,
    'no advisories ⇒ the block is gone',
  );
});

test('g-026 rev12 client: a degraded layer is named, explained and given a way out (F5)', async () => {
  const reason = 'unresolvable-variable: the user layer (/x/overrides.json) contains 1 prompt reference(s) that would make every assembly of the session throw (`{{nope}}`; unknown). Fix: delete the reference. The layer was disabled so the real assembly keeps working.';
  const page = enPage({
    responses: defaultResponses({
      [PATHS.snapshot]: {
        payload: snapshotFixture({
          layers: {
            ...snapshotFixture().layers,
            user: { enabled: false, path: '/x/overrides.json', reason },
            interpolate: { effective: false, user: null, workspace: null },
          },
        }),
      },
    }),
  });
  const tree = await page.flush();

  oneBy(tree, 'data-warning', 'mine-layer-disabled');
  oneBy(tree, 'data-mine-layer-disabled-reason', 'true');
  oneBy(tree, 'data-mine-layer-disabled-fix', 'true');
  const shown = renderedStrings(tree);
  assert.match(shown, /This layer is disabled/, 'the consequence is stated where the text box is');
  assert.match(shown, /unresolvable-variable/, 'with the host\'s own reason');
  assert.match(shown, /never rewrites your file/, 'and a recovery path that does not invent a rewrite');
});

test('g-026 rev12 client: an unknown state refusal is surfaced with its own copy', async () => {
  const page = enPage({
    responses: defaultResponses({
      [PATHS.interpolate]: {
        status: 400,
        ok: false,
        payload: { ok: false, code: 'invalid-state', message: 'state must be one of inherit, on, off' },
      },
    }),
  });
  const rec = recorder(page);
  await rec.take();
  clickButton(rec.last(), { 'data-action': 'mine-interpolate' });
  await rec.take();
  const tree = rec.last();
  oneBy(tree, 'data-mine-interpolate-error', 'true');
  const shown = renderedStrings(tree);
  assert.match(shown, /inherit, on or off/, 'the copy is prose, never the bare code');
});

test('g-026 rev12 client: a layer disabled for a non-reference reason gets the file-level way out', async () => {
  const page = enPage({
    responses: defaultResponses({
      [PATHS.snapshot]: {
        payload: snapshotFixture({
          layers: {
            ...snapshotFixture().layers,
            user: { enabled: false, path: '/x/overrides.json', reason: 'invalid-json: Unexpected token } in JSON' },
            interpolate: { effective: false, user: null, workspace: null },
          },
        }),
      },
    }),
  });
  const tree = await page.flush();
  oneBy(tree, 'data-warning', 'mine-layer-disabled');
  const shown = renderedStrings(tree);
  assert.match(shown, /invalid-json/, 'the host reason is on screen');
  assert.match(shown, /repair or remove that layer's config file/, 'and the fix matches the cause');
  assert.equal(/unresolvable \{\{\.\.\.\}\} reference/.test(shown), false, 'not the reference fix');
});

// ---------------------------------------------------------------------------
// g-027: 「取消」 on「我的 Prompt」 — drop the unsaved draft, keep the stored text.
//
// It exists to be the *safe* counterpart of 「恢复默认」: that one deletes what
// the layer stored (a server DELETE, confirmed first), this one throws away only
// what was typed and never left the page. So the assertions here are mostly
// negative — no request, no confirmation, no byte moved — plus the two states
// the panel has to be in for the button to be offered at all.
// ---------------------------------------------------------------------------

test('g-027 client: 「取消」 drops the unsaved draft, restores the stored text and writes nothing', async () => {
  const page = makePage({
    responses: defaultResponses({
      [PATHS.overrides]: {
        payload: layeredOverrides([{ name: CUSTOM_SECTION_NAME, action: 'replace', text: 'stored text' }]),
      },
    }),
  });
  let tree = await page.flush();

  // A clean box has nothing to cancel, and says so by being disabled — the same
  // shape 「恢复默认」 uses for "there is nothing stored to delete".
  assert.equal(oneBy(tree, 'data-role', 'mine-text').props.value, 'stored text');
  assert.equal(markerOf(tree, 'data-mine-state'), 'idle');
  const clean = oneBy(tree, 'data-action', 'mine-cancel');
  assert.equal(clean.props.disabled, true, 'nothing unsaved ⇒ 「取消」 is greyed out');
  assert.equal(clean.props['data-mine-layer'], 'user', 'like its two neighbours, it names the layer');
  assert.equal(clean.props.children, page.zh.mineCancel, 'and it carries the localized label');
  assert.ok(strings(tree).includes(fillText(page.zh.mineLoaded, { layer: page.zh.ovUser })));

  typeInto(tree, 'mine-text', 'half-typed garbage');
  tree = await page.flush();
  assert.equal(markerOf(tree, 'data-mine-state'), 'dirty', 'the edit is unsaved');
  assert.equal(oneBy(tree, 'data-action', 'mine-cancel').props.disabled, false, 'an unsaved edit can be dropped');

  const writesBefore = writeCalls(page).length;
  assert.equal(writesBefore, 0, 'nothing has been written up to here');
  clickButton(tree, { 'data-action': 'mine-cancel' });
  tree = await page.flush();

  // The draft is gone and the layer's own stored text is back — not an empty
  // box, and not the deleted state 「恢复默认」 would leave behind.
  assert.equal(oneBy(tree, 'data-role', 'mine-text').props.value, 'stored text', 'the stored text, verbatim');
  assert.equal(markerOf(tree, 'data-mine-state'), 'idle');
  assert.equal(oneBy(tree, 'data-action', 'mine-cancel').props.disabled, true, 'nothing left to cancel');

  // Cancel is neither a write nor a confirmation: it is one local state reset.
  // (`flush` re-runs the page's effects, so reads are not the unit to count
  // here — a write is, and there must be none.)
  assert.equal(writeCalls(page).length, writesBefore, '「取消」 issues no write');
  assert.equal(writeCalls(page).length, 0, 'and no PUT / DELETE in particular');
  assert.equal(
    collect(tree, (node) => node.props && node.props['data-region'] === 'confirm').length,
    0,
    'no second confirmation appears: nothing stored is destroyed',
  );
  assert.ok(strings(tree).includes(fillText(page.zh.mineLoaded, { layer: page.zh.ovUser })), 'the panel reads as loaded again');
});

test('g-027 client: 「取消」 only drops the draft of the layer it belongs to', async () => {
  // The draft is keyed by layer+session (`mineKey`), so cancelling in one layer
  // must not touch another layer's draft, and switching away and back must not
  // resurrect a draft that was actually cancelled.
  const page = makePage({
    responses: defaultResponses({
      [PATHS.overrides]: {
        payload: layeredOverrides(
          [{ name: CUSTOM_SECTION_NAME, action: 'replace', text: 'user stored' }],
          [{ name: CUSTOM_SECTION_NAME, action: 'replace', text: 'workspace stored' }],
        ),
      },
    }),
  });
  let tree = await page.flush();
  assert.equal(oneBy(tree, 'data-role', 'mine-text').props.value, 'user stored');

  typeInto(tree, 'mine-text', 'user draft');
  tree = await page.flush();
  assert.equal(markerOf(tree, 'data-mine-state'), 'dirty');

  // The other layer shows its own stored value, and cannot cancel a draft that
  // is not its own.
  clickTab(tree, 'mine-layer', 'workspace');
  tree = await page.flush();
  assert.equal(oneBy(tree, 'data-role', 'mine-text').props.value, 'workspace stored');
  assert.equal(markerOf(tree, 'data-mine-state'), 'idle');
  assert.equal(oneBy(tree, 'data-action', 'mine-cancel').props.disabled, true, "the user layer's draft is not this layer's to cancel");

  // Back again: the draft is the user layer's own, exactly as before g-027.
  clickTab(tree, 'mine-layer', 'user');
  tree = await page.flush();
  assert.equal(oneBy(tree, 'data-role', 'mine-text').props.value, 'user draft');
  assert.equal(markerOf(tree, 'data-mine-state'), 'dirty');

  clickButton(tree, { 'data-action': 'mine-cancel' });
  tree = await page.flush();
  assert.equal(oneBy(tree, 'data-role', 'mine-text').props.value, 'user stored');
  assert.equal(markerOf(tree, 'data-mine-state'), 'idle');

  // Gone, not merely hidden: the round trip does not bring the draft back.
  clickTab(tree, 'mine-layer', 'workspace');
  tree = await page.flush();
  clickTab(tree, 'mine-layer', 'user');
  tree = await page.flush();
  assert.equal(oneBy(tree, 'data-role', 'mine-text').props.value, 'user stored');
  assert.equal(markerOf(tree, 'data-mine-state'), 'idle');
  assert.equal(writeCalls(page).length, 0, 'none of this wrote anything');
});

// ---------------------------------------------------------------------------
// g-054: each layer's 「我的 Prompt」 reads **that layer's own** stored value.
//
// The read used to come from `merged.overrides`, which deduplicates by section
// name across layers (a workspace entry replaces the user one). So as soon as
// the workspace layer held a same-named reserved entry, the user layer's box was
// empty and `unconfigured` even though the user file held the text — a save that
// looked lost. These cases build both layer views and let the host's own
// `mergeLayers` produce `merged`, so the double-entry state is the real one.
// ---------------------------------------------------------------------------

test('g-054 client: each layer shows its own reserved text, never the merged one', async () => {
  const page = makePage({
    responses: defaultResponses({
      [PATHS.overrides]: {
        payload: layeredOverrides(
          [{ name: CUSTOM_SECTION_NAME, action: 'replace', text: 'USER MINE' }],
          [{ name: CUSTOM_SECTION_NAME, action: 'replace', text: 'WS MINE' }],
        ),
      },
    }),
  });
  let tree = await page.flush();

  // The page opens on the user layer: the box shows what the USER layer stored,
  // and the stored entry is not mistaken for 「未配置」.
  assert.equal(oneBy(tree, 'data-role', 'mine-text').props.value, 'USER MINE');
  assert.equal(markerOf(tree, 'data-mine-state'), 'idle', 'the user layer really stored this text');
  assert.ok(strings(tree).includes(fillText(page.zh.mineLoaded, { layer: page.zh.ovUser })));

  // The workspace layer shows what the WORKSPACE layer stored — the user layer's
  // same-named entry neither supplies nor hides it.
  clickTab(tree, 'mine-layer', 'workspace');
  tree = await page.flush();
  assert.equal(oneBy(tree, 'data-role', 'mine-text').props.value, 'WS MINE');
  assert.equal(markerOf(tree, 'data-mine-state'), 'idle');

  // …and back again: neither view leaks into the other.
  clickTab(tree, 'mine-layer', 'user');
  tree = await page.flush();
  assert.equal(oneBy(tree, 'data-role', 'mine-text').props.value, 'USER MINE');
  assert.equal(markerOf(tree, 'data-mine-state'), 'idle');
  assert.equal(writeCalls(page).length, 0, 'reading a layer is not a write');
});

test("g-054 client: one layer's entry is never answered with the other layer's text", async () => {
  // The user layer configured empty text while the workspace layer holds real
  // text — the pair `merged` collapses to the workspace entry. Each box must
  // still describe its own file: the workspace text may not leak into the user
  // layer. (`null` and `''` both read as 「未配置」 here, as before g-054; what
  // this case pins is that the answer comes from the layer being edited.)
  const page = makePage({
    responses: defaultResponses({
      [PATHS.overrides]: {
        payload: layeredOverrides(
          [{ name: CUSTOM_SECTION_NAME, action: 'replace', text: '' }],
          [{ name: CUSTOM_SECTION_NAME, action: 'replace', text: 'WS MINE' }],
        ),
      },
    }),
  });
  let tree = await page.flush();
  assert.equal(oneBy(tree, 'data-role', 'mine-text').props.value, '');
  assert.equal(
    markerOf(tree, 'data-mine-state'),
    'unconfigured',
    "the user layer's own empty entry, not the workspace layer's text",
  );

  clickTab(tree, 'mine-layer', 'workspace');
  tree = await page.flush();
  assert.equal(oneBy(tree, 'data-role', 'mine-text').props.value, 'WS MINE');
  assert.equal(markerOf(tree, 'data-mine-state'), 'idle');
});

// ---------------------------------------------------------------------------
// g-056: the「我的 Prompt」draft belongs to the **write target**, not to the view.
//
// The old key was `layer|session`, so any「查看范围」change — the session data
// arriving, a row being picked, 「全局」 being chosen — made the draft key miss,
// the box silently fell back to the target's stored text (usually `""`), and a
// save then wrote that empty string while reporting success. The write face says
// which file a save lands in (`index.js` `targetFor`): one `userConfigPath()` for
// the user layer whatever the session, and one `workspaceConfigPath(root)` per
// *workspace* for the workspace layer. The cases below pin the key to that fact,
// and add the fail-safe: a draft that belongs somewhere else is stated on screen
// and refuses the save instead of being overwritten.
// ---------------------------------------------------------------------------

/** Move the page's「查看范围」to one session id (`null` = 「全局」). */
async function switchScopeTo(page, sessionId) {
  let tree = await page.flush();
  scopeToggle(tree).props.onClick();
  tree = await page.flush();
  if (sessionId === null) {
    clickButton(tree, { 'data-action': 'session-pinned', 'data-pinned': 'global' });
    return page.flush();
  }
  const find = (current) => sessionOptions(current).find((row) => row.props['data-session-id'] === sessionId);
  let row = find(tree);
  if (row === undefined) {
    // A collapsed workspace group does not render its sessions; open them.
    const collapsed = collect(
      tree,
      (node) => node.props && node.props['data-role'] === 'group-toggle' && node.props['data-expanded'] !== 'true',
    );
    for (const header of collapsed) {
      header.props.onClick();
      tree = await page.flush();
    }
    row = find(tree);
  }
  assert.notEqual(row, undefined, `the picker offers session ${sessionId}`);
  row.props.onClick();
  return page.flush();
}

/** The single PUT body of a page that wrote exactly once. */
function onlyPutBody(page) {
  const puts = writeCalls(page).filter((call) => call.init.method === 'PUT');
  assert.equal(puts.length, 1, 'exactly one write');
  return JSON.parse(puts[0].init.body);
}

/** The page both seats are needed for: two workspaces, current session `a3`. */
function scopePage() {
  return makePage({
    useSessions: sessionsHook(WORKSPACE_SESSIONS),
    useWorkspaces: workspacesHook(workspacesFixture()),
    responses: defaultResponses(),
  });
}

test('g-056 client: a workspace draft survives a「查看范围」change inside one workspace', async () => {
  const page = scopePage();
  let tree = await page.flush();
  assert.equal(markerOf(tree, 'data-session'), 'a3');
  clickTab(tree, 'mine-layer', 'workspace');
  tree = await page.flush();
  typeInto(tree, 'mine-text', 'text for the whole workspace');
  tree = await page.flush();
  assert.equal(markerOf(tree, 'data-mine-state'), 'dirty');
  assert.equal(
    oneBy(tree, 'data-role', 'mine-text').props['data-mine-text-source'],
    'draft',
    'the box says it is holding unsaved text',
  );
  assert.ok(
    String(markerOf(tree, 'data-mine-draft-scope')).includes('Alpha three'),
    'and which scope the draft belongs to',
  );

  // `a1` and `a3` are two sessions of **one** workspace, so one file: the draft
  // is still this target's draft. The old key (`layer|session`) emptied the box
  // right here.
  tree = await switchScopeTo(page, 'a1');
  assert.equal(markerOf(tree, 'data-session'), 'a1');
  assert.equal(
    oneBy(tree, 'data-role', 'mine-text').props.value,
    'text for the whole workspace',
    'the typed text is still in the box',
  );
  assert.equal(markerOf(tree, 'data-mine-state'), 'dirty');
  assert.equal(oneBy(tree, 'data-role', 'mine-text').props['data-mine-text-source'], 'draft');
  // The scope it names is the one the text was typed in, not the one just picked.
  assert.ok(
    String(markerOf(tree, 'data-mine-draft-scope')).includes('Alpha three'),
    'the draft keeps naming the scope it was typed in',
  );

  // Saving now writes the user's text — not the stored value the box would have
  // shown under the old key.
  clickButton(tree, { 'data-action': 'mine-save' });
  tree = await page.flush();
  const body = onlyPutBody(page);
  assert.equal(body.layer, 'workspace');
  assert.equal(body.session, 'a1', 'the write targets the newly selected session');
  assert.equal(body.section.text, 'text for the whole workspace', 'the text is the one the user typed');
  assert.equal(markerOf(tree, 'data-mine-state'), 'saved');
});

test('g-056 client: a user-layer draft survives any「查看范围」change, including 「全局」', async () => {
  const page = scopePage();
  let tree = await page.flush();
  typeInto(tree, 'mine-text', 'my own house rules');
  tree = await page.flush();
  assert.equal(markerOf(tree, 'data-mine-state'), 'dirty');

  // `targetFor('user', …)` ignores the session entirely: one `userConfigPath()`
  // for the whole profile, so the draft cannot belong to a session.
  tree = await switchScopeTo(page, null);
  assert.equal(markerOf(tree, 'data-session'), 'global');
  assert.equal(oneBy(tree, 'data-role', 'mine-text').props.value, 'my own house rules');
  assert.equal(markerOf(tree, 'data-mine-state'), 'dirty');

  tree = await switchScopeTo(page, 'a2');
  assert.equal(markerOf(tree, 'data-session'), 'a2');
  assert.equal(oneBy(tree, 'data-role', 'mine-text').props.value, 'my own house rules');

  clickButton(tree, { 'data-action': 'mine-save' });
  tree = await page.flush();
  const body = onlyPutBody(page);
  assert.equal(body.layer, 'user');
  // The session rides along on the request but never chooses the file
  // (`targetFor('user', …)` ignores it), which is exactly why the draft key has
  // no session in it.
  assert.equal(body.section.text, 'my own house rules');
});

test('g-056 client: a draft that belongs to another scope is stated and blocks the save', async () => {
  const page = scopePage();
  let tree = await page.flush();
  clickTab(tree, 'mine-layer', 'workspace');
  tree = await page.flush();
  typeInto(tree, 'mine-text', 'do not lose me');
  tree = await page.flush();

  // `b1` belongs to the **other** workspace, so this is a real move out of the
  // target (another file entirely) — the text must not vanish silently.
  tree = await switchScopeTo(page, 'b1');
  assert.equal(markerOf(tree, 'data-session'), 'b1');
  assert.equal(oneBy(tree, 'data-role', 'mine-text').props.value, '', 'the box shows this target, which holds nothing');
  assert.equal(
    oneBy(tree, 'data-role', 'mine-text').props['data-mine-text-source'],
    'stored',
    'and says the box is not showing a draft',
  );
  const warning = oneBy(tree, 'data-warning', 'mine-draft-elsewhere');
  assert.equal(warning.props['data-mine-draft-chars'], String('do not lose me'.length), 'the count is the text really held');
  assert.ok(String(warning.props['data-mine-draft-scope']).includes('Alpha three'), 'and it names the scope holding it');
  assert.equal(
    collect(tree, (node) => node.props && node.props['data-mine-draft-scope'] !== undefined).length,
    1,
    'exactly one scope statement on screen',
  );

  // The fail-safe: no request at all, so no "saved" banner over an empty write.
  clickButton(tree, { 'data-action': 'mine-save' });
  tree = await page.flush();
  assert.equal(writeCalls(page).length, 0, 'a save that would overwrite the other scope is not sent');
  assert.equal(oneBy(tree, 'data-notice', 'error').props['data-notice'], 'error');
  assert.ok(
    hasText(
      tree,
      fillText(page.zh.mineSaveBlockedDraftElsewhere, {
        scope: `${page.zh.ovWorkspace} · Alpha three`,
        chars: 'do not lose me'.length,
      }),
    ),
    'the notice names the scope that really holds the text, and how much',
  );

  // Going back restores the text: it was never dropped, only out of view.
  tree = await switchScopeTo(page, 'a3');
  assert.equal(oneBy(tree, 'data-role', 'mine-text').props.value, 'do not lose me');
  assert.equal(
    collect(tree, (node) => node.props && node.props['data-warning'] === 'mine-draft-elsewhere').length,
    0,
    'the warning goes with the scope it described',
  );

  // Or the reader drops it explicitly, which is the offered way out.
  tree = await switchScopeTo(page, 'b1');
  clickButton(tree, { 'data-action': 'mine-drop-foreign-draft' });
  tree = await page.flush();
  assert.equal(
    collect(tree, (node) => node.props && node.props['data-warning'] === 'mine-draft-elsewhere').length,
    0,
    'the draft is gone once it is explicitly discarded',
  );
  clickButton(tree, { 'data-action': 'mine-save' });
  tree = await page.flush();
  onlyPutBody(page);
});

test('g-056 client: switching layers states the other scope, and never borrows its text', async () => {
  const page = makePage({ responses: defaultResponses() });
  let tree = await page.flush();
  typeInto(tree, 'mine-text', 'user words');
  tree = await page.flush();

  clickTab(tree, 'mine-layer', 'workspace');
  tree = await page.flush();
  assert.equal(oneBy(tree, 'data-role', 'mine-text').props.value, '', 'the workspace layer shows its own value');
  const warning = oneBy(tree, 'data-warning', 'mine-draft-elsewhere');
  assert.ok(String(warning.props['data-mine-draft-scope']).includes(page.zh.ovUser), 'and names the user layer');
  clickButton(tree, { 'data-action': 'mine-save' });
  tree = await page.flush();
  assert.equal(writeCalls(page).length, 0, 'the workspace layer does not save the user layer over its own text');

  clickTab(tree, 'mine-layer', 'user');
  tree = await page.flush();
  assert.equal(oneBy(tree, 'data-role', 'mine-text').props.value, 'user words', 'the user layer still has it');
  assert.equal(markerOf(tree, 'data-mine-state'), 'dirty');
});

/** `overridesFixture` with one reserved text stored in the user layer (both views). */
function reservedUserFixture(text) {
  return overridesFixture({
    user: {
      layer: 'user',
      enabled: true,
      path: '/home/u/.dsh/prompt-setting/overrides.json',
      reason: null,
      overrides: [{ name: CUSTOM_SECTION_NAME, action: 'replace', text }],
    },
    merged: { overrides: [{ name: CUSTOM_SECTION_NAME, action: 'replace', text, layer: 'user' }] },
  });
}

test('g-056 client: a draft kept after a successful save is not "unsaved work" elsewhere (R1)', async () => {
  // The Host really stores what was written, so a re-read must report it: that
  // is what makes「is this draft still unsaved work?」answerable at all.
  let stored = null;
  const page = makePage({
    useSessions: sessionsHook(SESSIONS_STATE),
    responses: defaultResponses({
      [PATHS.overrides]: (url, init) => {
        if (init && init.method === 'PUT') {
          stored = JSON.parse(init.body).section.text;
          return { payload: { ok: true } };
        }
        return { payload: stored === null ? overridesFixture() : reservedUserFixture(stored) };
      },
    }),
  });
  let tree = await page.flush();
  typeInto(tree, 'mine-text', 'saved house rules');
  tree = await page.flush();
  clickButton(tree, { 'data-action': 'mine-save' });
  tree = await page.flush();
  assert.equal(markerOf(tree, 'data-mine-state'), 'saved');
  assert.equal(
    oneBy(tree, 'data-role', 'mine-text').props['data-mine-text-source'],
    'draft',
    'the draft is deliberately kept after a save (§13.1 / g-050)',
  );

  // …but it is a draft that was **saved**, so moving to another write target
  // must not report it as unsaved work nor block the save there. Before R1 the
  // warning appeared with `chars=11` while nothing had been typed since the save.
  clickTab(tree, 'mine-layer', 'workspace');
  tree = await page.flush();
  assert.equal(
    collect(tree, (node) => node.props && node.props['data-warning'] === 'mine-draft-elsewhere').length,
    0,
    'no「unsaved elsewhere」warning for text that is already stored',
  );
  assert.equal(oneBy(tree, 'data-role', 'mine-text').props['data-mine-text-source'], 'stored');

  const before = writeCalls(page).length;
  clickButton(tree, { 'data-action': 'mine-save' });
  tree = await page.flush();
  assert.equal(writeCalls(page).length, before + 1, 'the save really goes out');
  const put = writeCalls(page).filter((call) => call.init.method === 'PUT');
  assert.equal(JSON.parse(put[put.length - 1].init.body).section.text, '', 'and writes this target, which holds nothing');
});

test('g-056 client: typing in a second write target keeps the first target draft (R2)', async () => {
  const page = scopePage();
  let tree = await page.flush();
  clickTab(tree, 'mine-layer', 'workspace');
  tree = await page.flush();
  typeInto(tree, 'mine-text', 'alpha draft');
  tree = await page.flush();

  tree = await switchScopeTo(page, 'b1');
  typeInto(tree, 'mine-text', 'beta draft');
  tree = await page.flush();
  assert.equal(oneBy(tree, 'data-role', 'mine-text').props.value, 'beta draft');

  // R2: the first target's text was not replaced by the second one's edit.
  tree = await switchScopeTo(page, 'a3');
  assert.equal(oneBy(tree, 'data-role', 'mine-text').props.value, 'alpha draft', 'the alpha draft survived');

  tree = await switchScopeTo(page, 'b1');
  assert.equal(oneBy(tree, 'data-role', 'mine-text').props.value, 'beta draft', 'and so did the beta one');
});

test('g-056 client: 「恢复默认」 clears only the write target it deleted (R3)', async () => {
  let storedUser = 'user stored';
  const page = makePage({
    useSessions: sessionsHook(SESSIONS_STATE),
    responses: defaultResponses({
      [PATHS.overrides]: (url, init) => {
        if (init && init.method === 'DELETE') {
          storedUser = null;
          return { payload: { ok: true, removed: true, count: 1 } };
        }
        return { payload: storedUser === null ? overridesFixture() : reservedUserFixture(storedUser) };
      },
    }),
  });
  let tree = await page.flush();
  assert.equal(oneBy(tree, 'data-role', 'mine-text').props.value, 'user stored');

  clickTab(tree, 'mine-layer', 'workspace');
  tree = await page.flush();
  typeInto(tree, 'mine-text', 'workspace draft');
  tree = await page.flush();
  assert.equal(markerOf(tree, 'data-mine-state'), 'dirty');

  // Delete what the **user** layer stores, from the user layer, while another
  // target holds unsaved text.
  clickTab(tree, 'mine-layer', 'user');
  tree = await page.flush();
  clickButton(tree, { 'data-action': 'mine-reset' });
  tree = await page.flush();
  clickButton(oneBy(tree, 'data-region', 'confirm-overlay'), { 'data-action': 'confirm-yes' });
  tree = await page.flush();
  assert.equal(oneBy(tree, 'data-role', 'mine-text').props.value, '', 'the user layer value is gone');
  assert.equal(
    collect(tree, (node) => node.props && node.props['data-warning'] === 'mine-draft-elsewhere').length,
    1,
    'the other target is still stated as holding unsaved text',
  );

  // R3: that delete did not silently clear the other target's draft.
  clickTab(tree, 'mine-layer', 'workspace');
  tree = await page.flush();
  assert.equal(oneBy(tree, 'data-role', 'mine-text').props.value, 'workspace draft');
  assert.equal(markerOf(tree, 'data-mine-state'), 'dirty');
});

// #region g-030: the upstream update check

/** The banner node, if the page rendered one. */
function updateBanner(tree) {
  return collect(tree, (node) => node.props && node.props['data-update-available'] !== undefined);
}

/** The `localStorage` double, installed in the sandbox before the page mounts. */
function installUpdateMirror(page, initial) {
  const store = new Map(initial === undefined ? [] : [['dsh-prompt-setting.updateCheck', initial]]);
  page.loaded.sandbox.localStorage = {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: (key) => store.delete(key),
  };
  return store;
}

test('client: no update, no information and a failed check are all equally silent', async () => {
  const cases = [
    ['up to date', { payload: updateFixture() }],
    ['no release upstream', { payload: updateFixture({ hasUpdate: null, error: { code: 'no-release', message: 'none' } }) }],
    ['a failed check', new Error('network down')],
  ];
  for (const [label, response] of cases) {
    const page = makePage({ responses: defaultResponses({ [PATHS.updateCheck]: response }) });
    const tree = await page.flush();
    assert.equal(updateBanner(tree).length, 0, `${label}: no banner`);
    assert.equal(
      collect(tree, (node) => node.props && node.props['data-notice'] === 'error').length,
      0,
      `${label}: no error banner either`,
    );
  }
});

test('client: a newer release renders a dismissible banner carrying the version and the release link', async () => {
  const page = makePage({ responses: defaultResponses({ [PATHS.updateCheck]: { payload: updateAvailableFixture() } }) });
  let tree = await page.flush();
  const banner = findOne(tree, (node) => node.props && node.props['data-update-available'] === 'true', 'the update banner');
  assert.equal(banner.props['data-update-latest'], '0.9.9');
  const link = oneBy(tree, 'data-update-release-link', 'true');
  assert.equal(link.type, 'a');
  assert.equal(link.props.href, 'https://github.com/zangxx66/dsh-prompt-setting/releases/tag/v0.9.9');
  assert.equal(link.props.target, '_blank');
  assert.equal(link.props.rel, 'noreferrer noopener');
  // The banner says both versions, so「latest」is never mistaken for the build.
  assert.match(strings(tree).join(' '), /0\.9\.9/);
  assert.match(strings(tree).join(' '), /0\.1\.5/);

  clickButton(tree, { 'data-action': 'update-dismiss' });
  tree = page.draw();
  assert.equal(updateBanner(tree).length, 0, 'dismissing removes it for this session');
  assert.equal(writeCalls(page).length, 0, 'dismissal is view state only');
});

test('client: 「高级」 carries the update switch, on by default, with the re-check beside it', async () => {
  const page = makePage({ responses: defaultResponses() });
  const tree = await openTab(page, 'advanced');
  const card = oneBy(tree, 'data-region', 'update-setting');
  assert.equal(card.props['data-update-enabled'], 'true');
  const toggle = oneBy(tree, 'data-action', 'update-toggle');
  assert.equal(toggle.props['aria-pressed'], 'true');
  oneBy(tree, 'data-action', 'update-recheck');
});

test('client: turning the switch off writes the preference, mirrors it and stops asking', async () => {
  const page = makePage({
    responses: defaultResponses({
      [PATHS.updateCheck]: (target, init) =>
        init.method === 'PUT'
          ? { payload: { ok: true, enabled: false, saved: { enabled: false }, effectiveFrom: 'immediate', error: null } }
          : { payload: updateFixture() },
    }),
  });
  const store = installUpdateMirror(page);
  let tree = await openTab(page, 'advanced');
  const before = urlsFor(page, PATHS.updateCheck).length;
  clickButton(tree, { 'data-action': 'update-toggle' });
  // Settle the write without re-running the mount effect: a real React effect
  // runs once, so the page re-renders from the switch's own answer here.
  await settle();
  tree = page.draw();
  const put = page.router.calls.filter((call) => call.url.startsWith(PATHS.updateCheck) && call.init.method === 'PUT');
  assert.equal(put.length, 1);
  assert.deepEqual(JSON.parse(put[0].init.body), { enabled: false });
  assert.equal(oneBy(tree, 'data-region', 'update-setting').props['data-update-enabled'], 'false');
  assert.equal(oneBy(tree, 'data-action', 'update-toggle').props['aria-pressed'], 'false');
  assert.equal(urlsFor(page, PATHS.updateCheck).length, before + 1, 'closing the switch asks nothing further');
  assert.equal(store.get('dsh-prompt-setting.updateCheck'), 'off', 'the local mirror remembers it');
});

test('client: a mirrored "off" makes the mount issue no update request at all', async () => {
  const page = makePage({ responses: defaultResponses() });
  installUpdateMirror(page, 'off');
  const tree = await page.flush();
  assert.deepEqual(urlsFor(page, PATHS.updateCheck), [], 'zero requests while the mirror says off');
  assert.equal(updateBanner(tree).length, 0);
  const advanced = await openTab(page, 'advanced', tree);
  assert.equal(oneBy(advanced, 'data-region', 'update-setting').props['data-update-enabled'], 'false');
  assert.equal(collect(advanced, (node) => node.props && node.props['data-action'] === 'update-recheck').length, 0);
});

test('client: turning the switch back on asks once, immediately, with force=1', async () => {
  const page = makePage({
    responses: defaultResponses({
      [PATHS.updateCheck]: (target, init) =>
        init.method === 'PUT'
          ? { payload: { ok: true, enabled: true, saved: { enabled: true }, effectiveFrom: 'immediate', error: null } }
          : { payload: updateFixture() },
    }),
  });
  const store = installUpdateMirror(page, 'off');
  let tree = await openTab(page, 'advanced');
  assert.deepEqual(urlsFor(page, PATHS.updateCheck), []);
  clickButton(tree, { 'data-action': 'update-toggle' });
  tree = await page.flush();
  const urls = urlsFor(page, PATHS.updateCheck);
  const forced = urls.filter((url) => url.endsWith('?force=1'));
  assert.equal(forced.length, 1, 'exactly one immediate check, bypassing the host cache');
  assert.ok(
    urls.findIndex((url) => url.endsWith('?force=1')) >
      urls.findIndex((url) => url.split('?')[0] === PATHS.updateCheck && !url.endsWith('?force=1')),
    'the forced check comes after the switch was written',
  );
  assert.equal(oneBy(tree, 'data-region', 'update-setting').props['data-update-enabled'], 'true');
  assert.equal(store.get('dsh-prompt-setting.updateCheck'), 'on');
});

test('client: a refused switch write is reported, and the state stays what the host said', async () => {
  const page = makePage({
    responses: defaultResponses({
      [PATHS.updateCheck]: (target, init) =>
        init.method === 'PUT'
          ? {
              status: 200,
              payload: {
                ok: false,
                enabled: true,
                saved: { enabled: true },
                code: 'preferences-unwritable',
                message: 'cannot write',
                error: { code: 'preferences-unwritable', message: 'cannot write' },
              },
            }
          : { payload: updateFixture() },
    }),
  });
  let tree = await openTab(page, 'advanced');
  clickButton(tree, { 'data-action': 'update-toggle' });
  tree = await page.flush();
  assert.equal(oneBy(tree, 'data-region', 'update-setting').props['data-update-enabled'], 'true');
  assert.equal(
    collect(tree, (node) => node.props && node.props['data-notice'] === 'error').length,
    1,
    'the refusal is visible, not silent',
  );
});

// g-030 review finding: `hasUpdate:null` (upstream answered, nothing comparable)
// and `ok:false` (the check itself failed) are different wire facts and used to
// share one wrong condition — the explanation rendered on *failure* and stayed
// hidden for the four upstream cases it was written for. Both states are frozen
// here, including the "no red line either way" half.
test('client: 「高级」 explains an undecided upstream answer, and stays quiet when the check failed', async () => {
  // ① Upstream answered — there is simply no release to compare against (404).
  const undecided = makePage({
    responses: defaultResponses({
      [PATHS.updateCheck]: {
        payload: updateFixture({ hasUpdate: null, latest: null, error: { code: 'no-release', message: 'none yet' } }),
      },
    }),
  });
  let tree = await openTab(undecided, 'advanced');
  const unknown = oneBy(tree, 'data-update-unknown', 'true');
  assert.equal(unknown.props['data-update-state'], 'unknown');
  assert.match(strings(tree).join(' '), /上游暂时没有可用的版本信息/);
  assert.equal(collect(tree, (node) => node.props && node.props['data-notice'] === 'error').length, 0, '① still no red line');
  assert.equal(updateBanner(tree).length, 0, '① and no main-page banner');

  // ② The check failed: that is not a fact about upstream, so it gets no such
  // sentence — and no error line either.
  const failed = makePage({
    responses: defaultResponses({ [PATHS.updateCheck]: new Error('offline') }),
  });
  tree = await openTab(failed, 'advanced');
  assert.equal(
    collect(tree, (node) => node.props && node.props['data-update-unknown'] === 'true').length,
    0,
    '② a failed check is not explained as「上游没有可用信息」',
  );
  assert.equal(
    collect(tree, (node) => node.props && node.props['data-update-state'] !== undefined).length,
    0,
    '② no state line at all',
  );
  assert.equal(collect(tree, (node) => node.props && node.props['data-notice'] === 'error').length, 0, '② no red line');
  assert.equal(urlsFor(failed, PATHS.updateCheck).length > 0, true, '② the failed check really was attempted');

  // ③ A confirmed newer release still shows its version line, not the unknown one.
  const available = makePage({
    responses: defaultResponses({ [PATHS.updateCheck]: { payload: updateAvailableFixture() } }),
  });
  tree = await openTab(available, 'advanced');
  assert.equal(oneBy(tree, 'data-update-known', '0.9.9').props['data-update-state'], 'available');
  assert.equal(
    collect(tree, (node) => node.props && node.props['data-update-unknown'] === 'true').length,
    0,
    '③ the two lines are mutually exclusive',
  );
  // ④ "Up to date" says nothing at all in the card.
  const current = makePage({ responses: defaultResponses({ [PATHS.updateCheck]: { payload: updateFixture() } }) });
  tree = await openTab(current, 'advanced');
  assert.equal(
    collect(tree, (node) => node.props && node.props['data-update-state'] !== undefined).length,
    0,
    '④ no update means no state line',
  );
});

// #endregion

// #region g-032:「立即更新」

/** The `sessionStorage` double, installed in the sandbox before the page mounts. */
function installApplyMirror(page, initial) {
  const store = new Map(initial === undefined ? [] : [['dsh-prompt-setting.updateApply', initial]]);
  page.loaded.sandbox.sessionStorage = {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: (key) => store.delete(key),
  };
  return store;
}

/** A `GET /update-apply` answer for one phase. */
function applyStatus(over = {}) {
  return {
    requestId: 'i1-test',
    phase: 'installing',
    status: 'running',
    known: true,
    application: null,
    version: '0.9.9',
    tag: '0.9.9',
    startedAt: '2024-06-01T00:00:00.000Z',
    finishedAt: null,
    cancelRequested: false,
    cancellable: true,
    restartRequired: false,
    installed: false,
    error: null,
    ...over,
  };
}

/**
 * The install route's answer, told apart by **method**, not by URL.
 *
 * `POST` is the start (it answers the request id) and a `GET` carrying a
 * `requestId` is a poll; a bare `GET` is the fresh-page resume probe. Testing
 * `url.includes('requestId=')` instead would mis-read the `POST` — whose path is
 * `/update-apply` — as a poll, which silently turns every start into "unknown".
 * @param status - what a poll answers.
 * @returns the router response function.
 */
function installRoute(status) {
  return (url, init) => {
    if (init && init.method === 'POST') return { payload: { ok: true, status: applyStatus() } };
    if (url.includes('requestId=')) return { payload: { ok: true, status: typeof status === 'function' ? status() : status } };
    return { payload: { ok: true, status: null } };
  };
}

/** The install fixture: a newer release whose check carries the tag as published. */
function updateAvailableWithTag(over = {}) {
  return updateAvailableFixture({ latestTag: 'v0.9.9', ...over });
}

/** Wait for the page's own poll loop to drain (the sandbox floor is 5 ms). */
async function flushApply() {
  for (let i = 0; i < 40; i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
}

test('client: the banner carries「立即更新」, disabled while a first install is requested', async () => {
  // g-036: a command-line host says so on the ping, so this fixture renders the
  // `cli` copy — the instruction that names `dsh web`.
  const page = makePage({
    responses: defaultResponses({
      [PATHS.ping]: { payload: { ok: true, launchKind: 'cli' } },
      [PATHS.updateCheck]: { payload: updateAvailableWithTag() },
    }),
  });
  let tree = await page.flush();
  const apply = oneBy(tree, 'data-action', 'update-apply');
  assert.equal(apply.type, 'button');
  assert.match(strings(tree).join(' '), /立即更新/);
  assert.notEqual(apply.props.disabled, true, 'the button is live once a newer release is known');

  // Clicking opens the **existing** confirmation modal, and it writes nothing.
  apply.props.onClick();
  tree = page.draw();
  const modal = oneBy(tree, 'data-region', 'confirm');
  assert.equal(modal.props['data-confirm-kind'], 'update-apply');
  assert.equal(writeCalls(page).length, 0, 'the confirmation writes nothing');
  const text = strings(tree).join(' ');
  assert.match(text, /0\.9\.9/, 'the modal names the version');
  assert.match(text, /重新运行 dsh web/, 'the modal states the command-line restart (g-036)');
  assert.equal(
    urlsFor(page, PATHS.updateApply).length,
    1,
    'only the mount-time resume probe ran; confirming is what starts an install',
  );
});

test('client: confirming starts the install — one POST, then polling, then the manual-restart line', async () => {
  const page = makePage({
    responses: defaultResponses({
      // g-036: the command-line copy, so the settled sentence names `dsh web`.
      [PATHS.ping]: { payload: { ok: true, launchKind: 'cli' } },
      [PATHS.updateCheck]: { payload: updateAvailableWithTag() },
      [PATHS.updateApply]: installRoute(applyStatus()),
    }),
  });
  let tree = await page.flush();
  clickButton(tree, { 'data-action': 'update-apply' });
  tree = page.draw();
  clickButton(tree, { 'data-action': 'confirm-yes' });
  await flushApply();
  tree = page.draw();

  const posts = page.router.calls.filter((call) => call.init && call.init.method === 'POST');
  assert.equal(posts.length, 1);
  assert.equal(posts[0].url, PATHS.updateApply);
  assert.deepEqual(JSON.parse(posts[0].init.body), { tag: 'v0.9.9' }, 'the tag the check published is the tag installed');

  const status = oneBy(tree, 'data-update-apply-status', 'running');
  assert.equal(status.props['data-region'], 'update-apply-status');
  // The banner's marker carries the **status** the page branches on; the finer
  // host step is a separate, correctly named marker.
  assert.equal(updateBanner(tree)[0].props['data-update-apply'], 'running');
  assert.equal(status.props['data-update-apply-phase'], 'installing');
  assert.equal(
    collect(tree, (node) => node.props && node.props['data-action'] === 'update-apply-cancel').length,
    1,
    'a running install offers a cancel',
  );

  // The host settles it as restart-required: a success, and the copy must say so.
  page.router.set(
    PATHS.updateApply,
    installRoute(
      applyStatus({
        phase: 'done',
        status: 'done',
        application: 'restart-required',
        restartRequired: true,
        installed: true,
        cancellable: false,
        finishedAt: '2024-06-01T00:02:00.000Z',
      }),
    ),
  );
  await flushApply();
  tree = page.draw();
  assert.equal(oneBy(tree, 'data-update-apply-status', 'done').props['data-region'], 'update-apply-status');
  const done = strings(tree).join(' ');
  assert.match(done, /已安装 v0\.9\.9/);
  assert.match(done, /重新运行 dsh web/, 'the command-line restart instruction (g-036)');
  assert.equal(
    collect(tree, (node) => node.props && node.props['data-action'] === 'update-apply-cancel').length,
    0,
    'a settled install has nothing left to cancel',
  );
  assert.equal(writeCalls(page).length, 0, 'installing is a POST, never a PUT/DELETE of the config');
});

test('client: a failed install shows the host category and a retry, and never retries by itself', async () => {
  const failed = applyStatus({
    phase: 'failed',
    status: 'failed',
    application: 'failed',
    cancellable: false,
    finishedAt: '2024-06-01T00:00:10.000Z',
    error: {
      code: 'asset-missing',
      message: 'the 0.9.9 release has no dsh-prompt-setting-<version>.tgz asset to install from',
      diagnostic: 'https://github.com/.../dsh-prompt-setting-0.9.9.tgz answered HTTP 404',
      manual: { releaseUrl: 'https://github.com/zangxx66/dsh-prompt-setting/releases/tag/0.9.9' },
      retryable: true,
    },
  });
  const page = makePage({
    responses: defaultResponses({
      [PATHS.updateCheck]: { payload: updateAvailableWithTag() },
      [PATHS.updateApply]: installRoute(failed),
    }),
  });
  let tree = await page.flush();
  clickButton(tree, { 'data-action': 'update-apply' });
  tree = page.draw();
  clickButton(tree, { 'data-action': 'confirm-yes' });
  await flushApply();
  tree = page.draw();

  assert.equal(oneBy(tree, 'data-update-apply-status', 'failed').props['data-region'], 'update-apply-status');
  const text = strings(tree).join(' ');
  assert.match(text, /no .*asset/, 'the host’s own sentence is rendered');
  assert.match(text, /404/, 'the diagnostic is shown, so a 404 is never a silent failure');
  const manual = oneBy(tree, 'data-update-apply-manual', 'true');
  assert.equal(manual.props.href, 'https://github.com/zangxx66/dsh-prompt-setting/releases/tag/0.9.9');

  const before = page.router.calls.filter((call) => call.init && call.init.method === 'POST').length;
  await flushApply();
  const after = page.router.calls.filter((call) => call.init && call.init.method === 'POST').length;
  assert.equal(after, before, 'nothing retries on its own');
  assert.equal(
    collect(page.draw(), (node) => node.props && node.props['data-action'] === 'update-apply-retry').length,
    1,
    'the retry is the user’s click',
  );
});

test('client: a running install can be cancelled, and the cancel goes to the host', async () => {
  const page = makePage({
    responses: defaultResponses({
      [PATHS.updateCheck]: { payload: updateAvailableWithTag() },
      [PATHS.updateApply]: installRoute(applyStatus()),
      [PATHS.updateApplyCancel]: { payload: { ok: true, code: 'cancelling', status: applyStatus({ phase: 'cancelling', cancelRequested: true }) } },
    }),
  });
  let tree = await page.flush();
  clickButton(tree, { 'data-action': 'update-apply' });
  tree = page.draw();
  clickButton(tree, { 'data-action': 'confirm-yes' });
  await flushApply();
  tree = page.draw();
  clickButton(tree, { 'data-action': 'update-apply-cancel' });
  await flushApply();

  const cancel = page.router.calls.find((call) => call.url === PATHS.updateApplyCancel);
  assert.ok(cancel, 'the cancel route was called');
  assert.equal(cancel.init.method, 'POST');
  assert.deepEqual(JSON.parse(cancel.init.body), { requestId: 'i1-test' });
});

test('client: a reloaded page resumes a running install it can no longer name', async () => {
  const page = makePage({
    responses: defaultResponses({
      [PATHS.updateCheck]: { payload: updateAvailableWithTag() },
      [PATHS.updateApply]: { payload: { ok: true, status: applyStatus() } },
    }),
  });
  const tree = await page.flush();
  // The bare `GET` is the resume probe, and the running install is rendered from
  // its answer — the page never "remembers" a phase of its own.
  const probes = urlsFor(page, PATHS.updateApply).filter((url) => !url.includes('requestId='));
  assert.equal(probes.length >= 1, true, 'a fresh page asks whether anything is installing');
  assert.equal(oneBy(tree, 'data-update-apply-status', 'running').props['data-region'], 'update-apply-status');
  assert.equal(
    collect(tree, (node) => node.props && node.props['data-action'] === 'update-apply-cancel').length,
    1,
    'the resumed install is cancellable, so a reload loses nothing',
  );
});

test('client: a remembered finished install keeps its verdict, and never re-offers the button', async () => {
  // The reload path: the tab remembers the request id, that id settles as
  // `restart-required`, and the host's **bare** `GET` (which only ever names a
  // *running* install) answers `null`. Overwriting the settled answer with that
  // `null` would drop the one sentence the user needs and offer「立即更新」again
  // for a version that is already installed.
  const page = makePage({
    responses: defaultResponses({
      // g-036: an old-style command-line host, so the settled sentence is the
      // one that names `dsh web`.
      [PATHS.ping]: { payload: { ok: true, launchKind: 'cli' } },
      [PATHS.updateCheck]: { payload: updateAvailableWithTag() },
      [PATHS.updateApply]: (url, init) =>
        init && init.method === 'POST'
          ? { payload: { ok: true, status: applyStatus() } }
          : url.includes('requestId=')
            ? {
                payload: {
                  ok: true,
                  status: applyStatus({
                    phase: 'done',
                    status: 'done',
                    application: 'restart-required',
                    restartRequired: true,
                    installed: true,
                    cancellable: false,
                    finishedAt: '2024-06-01T00:02:00.000Z',
                  }),
                },
              }
            : { payload: { ok: true, status: null } },
    }),
  });
  installApplyMirror(page, JSON.stringify({ requestId: 'i1-test', at: Date.now() }));
  const tree = await page.flush();

  assert.match(strings(tree).join(' '), /已安装 v0\.9\.9/, 'the installed version is still reported');
  assert.match(strings(tree).join(' '), /重新运行 dsh web/, 'and so is the command-line restart (g-036)');
  assert.equal(
    collect(tree, (node) => node.props && node.props['data-action'] === 'update-apply').length,
    0,
    'a settled install is not offered again',
  );
  assert.equal(oneBy(tree, 'data-update-apply-status', 'done').props['data-region'], 'update-apply-status');
  assert.equal(oneBy(tree, 'data-update-apply', 'done').props['data-region'], 'update-notice');
});

test('client: a live install keeps its controls after the update switch is turned off', async () => {
  // The real path: the switch is on, an install is started, and the user then
  // turns the switch off. `toggleUpdate` drops the check's own facts (`data`,
  // `check`) but must keep the install — and the install row must survive the
  // switch being off, or the page is left with a running install and **no**
  // cancel button anywhere (the banner follows the switch and renders nothing).
  const page = makePage({
    responses: defaultResponses({
      [PATHS.updateCheck]: (url, init) =>
        init && init.method === 'PUT'
          ? { payload: updateFixture({ enabled: false }) }
          : { payload: updateAvailableWithTag() },
      [PATHS.updateApply]: { payload: { ok: true, status: applyStatus() } },
    }),
  });
  let tree = await openTab(page, 'advanced');
  // While the switch is on there are two live controls — the banner and the
  // 「高级」card — and both cancel the same request.
  assert.equal(
    collect(tree, (node) => node.props && node.props['data-action'] === 'update-apply-cancel').length,
    2,
    'the install is running and cancellable in both places while the switch is on',
  );

  clickButton(tree, { 'data-action': 'update-toggle' });
  await settle();
  tree = page.draw();

  assert.equal(oneBy(tree, 'data-region', 'update-setting').props['data-update-enabled'], 'false');
  assert.equal(updateBanner(tree).length, 0, 'the banner follows the switch (no facts to show)');
  const card = oneBy(tree, 'data-region', 'update-apply');
  assert.equal(card.props['data-region'], 'update-apply');
  assert.equal(
    collect(tree, (node) => node.props && node.props['data-action'] === 'update-apply-cancel').length,
    1,
    'the running install is still cancellable with the check switch off',
  );
  assert.equal(
    collect(tree, (node) => node.props && node.props['data-action'] === 'update-apply').length,
    0,
    'and the switch being off does not re-offer a second install',
  );
});

test('client: 「already installed」 is a success with no poll and no second button', async () => {
  // The real desktop case: the profile already held the exact asset, so the host
  // answers a finished `restart-required` and never calls the package manager.
  // The page must say「该版本已安装，请退出并重新打开 DeepSeek Harness」— not a
  // failure, and not a spinner. g-036: a desktop host says so on the ping, and
  // that copy must not tell the user to run `dsh web` in a terminal they do not
  // have.
  const page = makePage({
    responses: defaultResponses({
      [PATHS.ping]: { payload: { ok: true, launchKind: 'desktop' } },
      [PATHS.updateCheck]: { payload: updateAvailableWithTag() },
      [PATHS.updateApply]: (url, init) =>
        init && init.method === 'POST'
          ? {
              payload: {
                ok: true,
                reused: false,
                alreadyInstalled: true,
                status: applyStatus({
                  phase: 'done',
                  status: 'done',
                  application: 'restart-required',
                  restartRequired: true,
                  installed: true,
                  cancellable: false,
                  finishedAt: '2024-06-01T00:00:01.000Z',
                }),
              },
            }
          : { payload: { ok: true, status: null } },
    }),
  });
  let tree = await page.flush();
  clickButton(tree, { 'data-action': 'update-apply' });
  tree = page.draw();
  clickButton(tree, { 'data-action': 'confirm-yes' });
  await flushApply();
  tree = page.draw();

  assert.match(strings(tree).join(' '), /已安装/, 'the notice says it is already installed');
  assert.match(strings(tree).join(' '), /退出并重新打开 DeepSeek Harness/, 'the desktop restart instruction (g-036)');
  assert.doesNotMatch(strings(tree).join(' '), /dsh web/, 'a desktop user has no terminal to run `dsh web` in');
  assert.equal(oneBy(tree, 'data-update-apply-status', 'done').props['data-region'], 'update-apply-status');
  assert.equal(
    collect(tree, (node) => node.props && node.props['data-action'] === 'update-apply').length,
    0,
    'nothing left to install, so no button',
  );
  // Nothing to poll: one POST, no follow-up `?requestId=` GET.
  const polls = page.router.calls.filter((call) => call.url.includes('requestId='));
  assert.equal(polls.length, 0, 'a no-op install is answered, not polled');
});

test('client: a structured refusal from the host is shown as its own sentence, and nothing polls', async () => {
  const page = makePage({
    responses: defaultResponses({
      [PATHS.updateCheck]: { payload: updateAvailableWithTag() },
      [PATHS.updateApply]: (url, init) =>
        init && init.method === 'POST'
          ? {
              payload: {
                ok: false,
                code: 'development-link',
                message: 'this profile installs dsh-prompt-setting from a local path (link:../x)',
                manual: { releaseUrl: 'https://github.com/zangxx66/dsh-prompt-setting/releases/tag/0.9.9' },
              },
            }
          : { payload: { ok: true, status: null } },
    }),
  });
  let tree = await page.flush();
  clickButton(tree, { 'data-action': 'update-apply' });
  tree = page.draw();
  clickButton(tree, { 'data-action': 'confirm-yes' });
  await flushApply();
  tree = page.draw();

  assert.match(strings(tree).join(' '), /link:\.\.\/x/, 'the refusal’s own reason reaches the page');
  assert.equal(oneBy(tree, 'data-update-apply-status', 'failed').props['data-region'], 'update-apply-status');
  const posts = page.router.calls.filter((call) => call.init && call.init.method === 'POST');
  assert.equal(posts.length, 1, 'a refusal is not retried in a loop');
});

test('client: 「高级」 carries the same install control, so dismissing the banner loses nothing', async () => {
  const page = makePage({
    responses: defaultResponses({
      [PATHS.updateCheck]: { payload: updateAvailableWithTag() },
      [PATHS.updateApply]: { payload: { ok: true, status: null } },
    }),
  });
  const tree = await page.flush();
  // The「高级」card is opened by its own tab click. One flush is what runs that
  // tab's own reads (since g-073 the panel is gated on **its own** snapshot, not
  // on the page's); the harness re-runs every effect on a flush, so that flush
  // legitimately re-runs the update check too — and that is the *check* resetting
  // its own view state, not the dismissal being lost. Everything after it is a
  // plain `draw()`, which runs no effect at all.
  clickAnyTab(tree, 'advanced');
  const advanced = await page.flush();
  assert.equal(updateBanner(advanced).length, 1, 'the banner is still there to dismiss');
  clickButton(advanced, { 'data-action': 'update-dismiss' });
  const dismissed = page.draw();
  assert.equal(updateBanner(dismissed).length, 0, 'dismissing removes the banner');
  // The install control is not in the banner, so dismissal cannot lose it.
  const card = oneBy(dismissed, 'data-region', 'update-apply');
  assert.equal(card.props['data-region'], 'update-apply');
  oneBy(dismissed, 'data-action', 'update-apply');
});

test('client: every install marker carries a value the contract enumerates', async () => {
  // CONTRACT §18.7 lists the **complete** set each marker can carry. This is the
  // assertion behind that word: a marker value the contract does not list cannot
  // be produced without turning this test red, and `idle` — the banner's
  // not-started-yet value — must never appear on the status row (the row does not
  // exist until there is an install to show).
  const BANNER = new Set(['idle', 'running', 'done', 'failed', 'cancelled', 'unknown']);
  const ROW = new Set(['running', 'done', 'failed', 'cancelled', 'unknown']);
  const PHASE = new Set(['installing', 'cancelling', 'done', 'failed', 'cancelled', 'unknown']);
  const phases = [
    applyStatus(),
    applyStatus({ phase: 'done', status: 'done', application: 'restart-required', restartRequired: true, installed: true, cancellable: false }),
    applyStatus({ phase: 'failed', status: 'failed', application: 'failed', cancellable: false, error: { code: 'asset-missing', message: 'no asset' } }),
    applyStatus({ phase: 'cancelling', status: 'running', cancelRequested: true }),
    applyStatus({ phase: 'unknown', status: 'unknown', known: false, cancellable: false }),
  ];
  for (const status of phases) {
    const page = makePage({
      responses: defaultResponses({
        [PATHS.updateCheck]: { payload: updateAvailableWithTag() },
        [PATHS.updateApply]: (url, init) =>
          init && init.method === 'POST'
            ? { payload: { ok: true, status } }
            : url.includes('requestId=')
              ? { payload: { ok: true, status } }
              : { payload: { ok: true, status: null } },
      }),
    });
    let tree = await page.flush();
    clickButton(tree, { 'data-action': 'update-apply' });
    tree = page.draw();
    clickButton(tree, { 'data-action': 'confirm-yes' });
    await flushApply();
    tree = page.draw();

    const banner = updateBanner(tree)[0];
    const row = oneBy(tree, 'data-region', 'update-apply-status');
    assert.ok(BANNER.has(banner.props['data-update-apply']), `banner marker ${banner.props['data-update-apply']} is in the contract`);
    assert.ok(ROW.has(row.props['data-update-apply-status']), `row status ${row.props['data-update-apply-status']} is in the contract`);
    assert.ok(PHASE.has(row.props['data-update-apply-phase']), `row phase ${row.props['data-update-apply-phase']} is in the contract`);
    assert.notEqual(row.props['data-update-apply-status'], 'idle', 'idle belongs to the banner only');
    assert.equal(row.props['data-update-apply-status'], banner.props['data-update-apply'], 'the two markers agree');
  }
  // And the one state that carries `idle` really is the banner with no install.
  const idlePage = makePage({ responses: defaultResponses({ [PATHS.updateCheck]: { payload: updateAvailableWithTag() } }) });
  const idleTree = await idlePage.flush();
  assert.equal(updateBanner(idleTree)[0].props['data-update-apply'], 'idle');
  assert.equal(
    collect(idleTree, (node) => node.props && node.props['data-region'] === 'update-apply-status').length,
    0,
    'no install means no status row',
  );
});

/** A settled `restart-required` install: the state that carries the restart copy. */
function settledInstallStatus() {
  return applyStatus({
    phase: 'done',
    status: 'done',
    application: 'restart-required',
    restartRequired: true,
    installed: true,
    cancellable: false,
    finishedAt: '2024-06-01T00:02:00.000Z',
  });
}

test('client: the restart copy follows the launch shape the ping reported (g-036)', async () => {
  // One state, three readers: the same settled `restart-required` install must
  // read as an instruction each reader can carry out. The command line names
  // `dsh web`; the desktop app says quit and reopen (and never mentions `dsh
  // web`, because that user has no terminal); a shape the host could not decide
  // — and an old host that never sent the field at all — gets copy that works in
  // both places.
  const cases = [
    { launchKind: 'cli', marker: 'cli', expects: /重新运行 dsh web/, forbidden: null },
    { launchKind: 'desktop', marker: 'desktop', expects: /退出并重新打开 DeepSeek Harness/, forbidden: /dsh web/ },
    { launchKind: undefined, marker: 'unknown', expects: /手动重启 DSH/, forbidden: /dsh web/ },
  ];
  for (const expected of cases) {
    const page = makePage({
      responses: defaultResponses({
        [PATHS.ping]: pingResponse(null, PLUGIN_VERSION, null, expected.launchKind),
        [PATHS.updateCheck]: { payload: updateAvailableWithTag() },
        [PATHS.updateApply]: installRoute(settledInstallStatus()),
      }),
    });
    let tree = await page.flush();
    assert.equal(markerOf(tree, 'data-launch-kind'), expected.marker, `the page announces the ${expected.marker} shape`);

    clickButton(tree, { 'data-action': 'update-apply' });
    tree = page.draw();
    const modal = strings(oneBy(tree, 'data-region', 'confirm')).join(' ');
    assert.match(modal, expected.expects, `the confirmation copy is the ${expected.marker} one`);
    if (expected.forbidden !== null) {
      assert.doesNotMatch(modal, expected.forbidden, `the ${expected.marker} confirmation may not name a terminal command`);
    }

    clickButton(tree, { 'data-action': 'confirm-yes' });
    await flushApply();
    tree = page.draw();
    const settled = strings(oneBy(tree, 'data-region', 'update-apply-status')).join(' ');
    assert.match(settled, expected.expects, `the settled line is the ${expected.marker} copy`);
    if (expected.forbidden !== null) {
      assert.doesNotMatch(settled, expected.forbidden, `the ${expected.marker} settled line may not name a terminal command`);
    }
  }
});

test('client: an old host without launchKind renders the shape-neutral copy, never a blank', async () => {
  // Backward compatibility, asserted two ways: a host that answered without the
  // field and a host whose ping never arrived must both fall back to the same
  // neutral sentence — non-empty, and free of the strings a missing key would
  // put on screen.
  const copyFor = async (pingEntry) => {
    const page = makePage({
      responses: defaultResponses({
        [PATHS.ping]: pingEntry,
        [PATHS.updateCheck]: { payload: updateAvailableWithTag() },
        [PATHS.updateApply]: installRoute(settledInstallStatus()),
      }),
    });
    let tree = await page.flush();
    clickButton(tree, { 'data-action': 'update-apply' });
    tree = page.draw();
    const modal = strings(oneBy(tree, 'data-region', 'confirm')).join(' ');
    clickButton(tree, { 'data-action': 'confirm-yes' });
    await flushApply();
    tree = page.draw();
    return { marker: markerOf(tree, 'data-launch-kind'), modal, page: strings(tree).join(' ') };
  };
  const oldHost = await copyFor(pingResponse(null, PLUGIN_VERSION, null));
  const failedPing = await copyFor(new Error('Failed to fetch'));

  for (const answer of [oldHost, failedPing]) {
    assert.equal(answer.marker, 'unknown', 'an unanswered shape is unknown, never cli');
    assert.match(answer.modal, /手动重启 DSH/, 'the fallback still says what to do');
    assert.match(answer.page, /手动重启 DSH/);
    assert.doesNotMatch(answer.modal, /dsh web/, 'the fallback is what an undecidable desktop host also sees');
    assert.doesNotMatch(answer.modal, /undefined|\[object Object\]/, 'no copy key may render as a missing value');
    assert.doesNotMatch(answer.page, /undefined|\[object Object\]/);
  }
  assert.equal(
    oldHost.modal,
    failedPing.modal,
    'an omitted field and a failed ping render the same restart sentence',
  );
});

test('client: the install copy exists in both dictionaries and never promises an automatic restart', async () => {
  const page = makePage({ responses: defaultResponses({ [PATHS.updateCheck]: { payload: updateAvailableWithTag() } }) });
  const zh = page.zh;
  const en = page.mounted.dictionaries[0].dict.en;
  for (const key of ['updateApply', 'updateApplyTitle', 'updateApplyBody', 'updateApplyRestartNote', 'updateApplying', 'updateApplyCancel', 'updateApplyCancelling', 'updateApplyDone', 'updateApplyApplied', 'updateApplyFailed', 'updateApplyRetry', 'updateApplyCancelled', 'updateApplyUnknown', 'updateApplyManualLink']) {
    assert.equal(typeof zh[key], 'string', `zh.${key} exists`);
    assert.equal(typeof en[key], 'string', `en.${key} exists`);
  }
  assert.match(zh.updateApplyBody, /不自动重启/);
  assert.match(zh.updateApplyRestartNote, /手动重启/);
  // g-036: every copy family that carries a restart instruction exists in all
  // three shapes — the bare `unknown` key, `Cli` and `Desktop` — in **both**
  // dictionaries, and each shape's text is what that reader can actually do:
  // the CLI names `dsh web`, the desktop app never mentions it (that user has no
  // terminal), and the shape-neutral fallback an old host gets names neither.
  const COPY_FAMILIES = ['updateApplyRestartNote', 'updateApplyDone', 'updateApplyAlready', 'updateApplyUnknown'];
  for (const family of COPY_FAMILIES) {
    for (const suffix of ['', 'Cli', 'Desktop']) {
      const key = `${family}${suffix}`;
      assert.equal(typeof zh[key], 'string', `zh.${key} exists`);
      assert.equal(typeof en[key], 'string', `en.${key} exists`);
    }
    assert.match(zh[`${family}Cli`], /重新运行 dsh web/, `zh.${family}Cli names the command-line restart`);
    assert.match(en[`${family}Cli`], /dsh web/, `en.${family}Cli names the command-line restart`);
    assert.match(zh[`${family}Desktop`], /退出并重新打开 DeepSeek Harness/, `zh.${family}Desktop names the desktop restart`);
    assert.match(en[`${family}Desktop`], /quit and reopen DeepSeek Harness/i, `en.${family}Desktop names the desktop restart`);
    assert.doesNotMatch(zh[`${family}Desktop`], /dsh web/, `zh.${family}Desktop must not name a terminal command`);
    assert.doesNotMatch(en[`${family}Desktop`], /dsh web/, `en.${family}Desktop must not name a terminal command`);
    // The fallback is what an old host (no `launchKind`) and an undecidable
    // profile render, so a desktop user can see it: it may not name `dsh web`.
    assert.doesNotMatch(zh[family], /dsh web/, `zh.${family} is the shape-neutral fallback`);
    assert.doesNotMatch(en[family], /dsh web/, `en.${family} is the shape-neutral fallback`);
  }
  // No string anywhere in either dictionary may promise a restart the page does.
  for (const table of [zh, en]) {
    for (const [key, value] of Object.entries(table)) {
      if (typeof value !== 'string') continue;
      assert.equal(
        /自动重启/.test(value) && !/不自动重启/.test(value),
        false,
        `${key} must not promise an automatic restart`,
      );
      assert.equal(
        /automatic restart/.test(value) && !/no automatic restart/.test(value),
        false,
        `${key} must not promise an automatic restart`,
      );
    }
  }
});

// #endregion

// #region g-043:「下载区域」— the dropdown, the dialog and its red line

/**
 * A `/download-region` stub that **remembers**, like the real host: a `PUT` moves
 * the stored region and every later `GET` answers it.
 *
 * Without this, the mount effect's own read answers the fixture's default and
 * overwrites whatever the user just chose — the test would then be asserting
 * against a host that forgets, not the host under test.
 * @param over - extra fields for the answered payload.
 * @returns a router entry plus `stored()`.
 */
function regionStub(over = {}) {
  let stored = {
    region: 'default',
    registry: 'https://registry.npmjs.org/',
    custom: null,
    detected: false,
    stored: true,
    ...over,
  };
  const handler = (target, init) => {
    if ((init.method || 'GET') !== 'PUT') return { payload: regionFixture(stored) };
    const body = JSON.parse(init.body);
    stored =
      body.region === 'custom'
        ? { region: 'custom', registry: 'https://mirror.example/npm/', custom: 'https://mirror.example/npm/', detected: false, stored: true }
        : {
            region: body.region,
            registry: body.region === 'cn' ? 'https://registry.npmmirror.com/' : 'https://registry.npmjs.org/',
            custom: null,
            detected: false,
            stored: true,
          };
    return { payload: regionFixture({ ...stored, saved: { region: body.region }, effectiveFrom: 'immediate' }) };
  };
  handler.stored = () => stored;
  return handler;
}

/** The one region control on the page (the card lives in 「高级」). */
function regionSelect(tree) {
  return oneBy(tree, 'data-action', 'update-region-select');
}

/** One `option` value/child pair, as the select renders it. */
function regionOptions(tree) {
  const select = regionSelect(tree);
  return (select.props.children || []).map((option) => [option.props.value, option.props.children]);
}

/** Choose one region the way a user does: fire the select's own `change`. */
function chooseRegion(tree, value) {
  regionSelect(tree).props.onChange({ target: { value } });
}

/** The「下载区域」card row (it lives inside `data-region="update-setting"`). */
function regionRow(tree) {
  return oneBy(tree, 'data-region', 'download-region');
}

test('client: 「高级」 carries the download region, with the three sources and their meanings', async () => {
  const page = makePage({ responses: defaultResponses() });
  const tree = await openTab(page, 'advanced');
  const row = regionRow(tree);
  assert.equal(row.props['data-download-region'], 'default', 'the host answers the shipped source by default');
  assert.equal(row.props['data-download-region-detected'], 'false');
  assert.deepEqual(regionOptions(tree), [
    ['default', '默认'],
    ['cn', '中国大陆'],
    ['custom', '自定义'],
  ]);
  assert.equal(regionSelect(tree).props.value, 'default');
  // The line under the control says what the selected source *means*, so the
  // three options are comparable rather than three words.
  const note = oneBy(tree, 'data-role', 'update-region-note');
  assert.match(strings(note).join(' '), /GitHub/);
  assert.equal(collect(tree, (node) => node.props && node.props['data-role'] === 'update-region-auto').length, 0);
});

test('client: a region the host decided by connectivity says so, and one it stored does not', async () => {
  const detected = makePage({
    responses: defaultResponses({
      [PATHS.downloadRegion]: { payload: regionFixture({ region: 'cn', registry: 'https://registry.npmmirror.com/', detected: true }) },
    }),
  });
  const tree = await openTab(detected, 'advanced');
  assert.equal(regionRow(tree).props['data-download-region'], 'cn');
  assert.equal(regionRow(tree).props['data-download-region-detected'], 'true');
  const auto = oneBy(tree, 'data-role', 'update-region-auto');
  assert.match(strings(auto).join(' '), /中国大陆/);

  // The same region, stored: the value is identical, the *claim* is not.
  const stored = makePage({
    responses: defaultResponses({
      [PATHS.downloadRegion]: { payload: regionFixture({ region: 'cn', registry: 'https://registry.npmmirror.com/' }) },
    }),
  });
  const other = await openTab(stored, 'advanced');
  assert.equal(regionRow(other).props['data-download-region'], 'cn');
  assert.equal(regionRow(other).props['data-download-region-detected'], 'false');
  assert.equal(collect(other, (node) => node.props && node.props['data-role'] === 'update-region-auto').length, 0);
});

test('client: choosing「中国大陆」writes it and shows the host\'s own answer', async () => {
  const page = makePage({ responses: defaultResponses({ [PATHS.downloadRegion]: regionStub() }) });
  let tree = await openTab(page, 'advanced');
  chooseRegion(tree, 'cn');
  tree = await page.flush();
  const put = page.router.calls.filter((call) => call.url.startsWith(PATHS.downloadRegion) && call.init.method === 'PUT');
  assert.equal(put.length, 1);
  assert.deepEqual(JSON.parse(put[0].init.body), { region: 'cn' }, 'the built-in choices carry no address');
  assert.equal(regionRow(tree).props['data-download-region'], 'cn');
  assert.equal(regionSelect(tree).props.value, 'cn');
  assert.match(strings(tree).join(' '), /下载区域已切换为/);
});

test('client: a refused region write keeps the source that is actually in force', async () => {
  const page = makePage({
    responses: defaultResponses({
      [PATHS.downloadRegion]: (target, init) =>
        init.method === 'PUT'
          ? { status: 200, payload: { ok: false, code: 'preferences-unwritable', message: 'cannot write', region: 'cn', registry: null } }
          : { payload: regionFixture() },
    }),
  });
  let tree = await openTab(page, 'advanced');
  chooseRegion(tree, 'cn');
  tree = await page.flush();
  // The control never moves to the option the user clicked: the host did not
  // accept it, and the card may not claim otherwise.
  assert.equal(regionSelect(tree).props.value, 'default');
  assert.equal(regionRow(tree).props['data-download-region'], 'default');
  assert.equal(collect(tree, (node) => node.props && node.props['data-notice'] === 'error').length, 1);
});

test('client: 「自定义」opens the dialog and writes nothing until it is submitted', async () => {
  const page = makePage({ responses: defaultResponses() });
  let tree = await openTab(page, 'advanced');
  chooseRegion(tree, 'custom');
  tree = page.draw();
  const dialog = oneBy(tree, 'data-region', 'region-dialog');
  assert.equal(dialog.props.role, 'dialog');
  assert.equal(writeCalls(page).length, 0, 'opening the dialog is not a write');
  assert.equal(oneBy(tree, 'data-role', 'region-input').props.value, '', 'nothing typed yet, nothing stored yet');
  assert.equal(collect(tree, (node) => node.props && node.props['data-role'] === 'region-error').length, 0);
});

test('client: a validated custom address is submitted trimmed and closes the dialog', async () => {
  const page = makePage({ responses: defaultResponses({ [PATHS.downloadRegion]: regionStub() }) });
  let tree = await openTab(page, 'advanced');
  chooseRegion(tree, 'custom');
  tree = page.draw();
  typeInto(tree, 'region-input', '  https://mirror.example/npm  ');
  tree = page.draw();
  clickButton(tree, { 'data-action': 'region-save' });
  tree = await page.flush();
  const put = page.router.calls.filter((call) => call.url.startsWith(PATHS.downloadRegion) && call.init.method === 'PUT');
  assert.equal(put.length, 1);
  assert.deepEqual(JSON.parse(put[0].init.body), { region: 'custom', registry: 'https://mirror.example/npm' });
  assert.equal(collect(tree, (node) => node.props && node.props['data-region'] === 'region-dialog').length, 0, 'the dialog closed');
  assert.equal(regionRow(tree).props['data-download-region'], 'custom');
  assert.equal(regionRow(tree).props['data-download-region-stored'], 'true');
});

test('client: a refused custom address stays in the dialog as a red line, and nothing is saved', async () => {
  const codes = ['registry-invalid', 'registry-unreachable', 'registry-not-npm'];
  for (const code of codes) {
    const page = makePage({
      responses: defaultResponses({
        [PATHS.downloadRegion]: (target, init) =>
          init.method === 'PUT'
            ? { status: 200, payload: { ok: false, code, message: `the host refused it (${code})`, region: 'custom', registry: null, effectiveFrom: 'unchanged' } }
            : { payload: regionFixture() },
      }),
    });
    let tree = await openTab(page, 'advanced');
    const writesBefore = writeCalls(page).length;
    chooseRegion(tree, 'custom');
    tree = page.draw();
    typeInto(tree, 'region-input', 'https://mirror.example/npm');
    tree = page.draw();
    clickButton(tree, { 'data-action': 'region-save' });
    tree = await page.flush();
    // Still open, with the host's code rendered as prose in red inside it.
    oneBy(tree, 'data-region', 'region-dialog');
    const error = oneBy(tree, 'data-role', 'region-error');
    assert.equal(error.props['data-region-error'], code, `${code}: the code travels`);
    assert.ok(strings(error).join(' ').length > 0, `${code}: the red line is prose, not an enum`);
    assert.notEqual(strings(error).join(' '), code);
    // 「红字」, literally: the theme's error colour, not a neutral meta line.
    assert.equal(error.props.style.color, 'var(--dsw-alias-state-error-primary)', `${code}: rendered in red`);
    assert.equal(
      collect(tree, (node) => node.props && node.props['data-notice'] === 'error').length,
      0,
      `${code}: the notice behind the overlay is not used`,
    );
    assert.equal(writeCalls(page).length, writesBefore + 1, `${code}: exactly one attempt, nothing else written`);
    // …and the source in force did not move.
    assert.equal(regionRow(tree).props['data-download-region'], 'default');
    assert.equal(regionSelect(page.draw()).props.value, 'default');
  }
});

test('client: cancelling the dialog writes nothing and keeps the current source', async () => {
  const page = makePage({ responses: defaultResponses() });
  let tree = await openTab(page, 'advanced');
  chooseRegion(tree, 'custom');
  tree = page.draw();
  typeInto(tree, 'region-input', 'https://mirror.example/npm');
  clickButton(tree, { 'data-action': 'region-cancel' });
  tree = page.draw();
  assert.equal(collect(tree, (node) => node.props && node.props['data-region'] === 'region-dialog').length, 0);
  assert.equal(writeCalls(page).length, 0);
  assert.equal(regionSelect(tree).props.value, 'default');
});

test('client: a stored custom address the host cannot use is reported beside the control', async () => {
  const page = makePage({
    responses: defaultResponses({
      [PATHS.downloadRegion]: {
        payload: regionFixture({
          region: 'custom',
          registry: null,
          custom: 'mirror.example',
          error: { code: 'registry-invalid', message: 'unusable' },
        }),
      },
    }),
  });
  const tree = await openTab(page, 'advanced');
  assert.equal(regionRow(tree).props['data-download-region'], 'custom');
  const line = oneBy(tree, 'data-role', 'update-region-unusable');
  assert.equal(line.props['data-update-region-error'], 'registry-invalid');
  // The card is the report: a stored-but-unusable mirror is a standing condition,
  // not the outcome of an action, so it raises no page notice.
  assert.equal(collect(tree, (node) => node.props && node.props['data-notice'] === 'error').length, 0);
});

test('client: the region read is skipped entirely while the update mirror says off', async () => {
  const page = makePage({ responses: defaultResponses() });
  installUpdateMirror(page, 'off');
  await page.flush();
  assert.deepEqual(urlsFor(page, PATHS.downloadRegion), [], 'a closed switch costs no request at all');

  // Turning the switch back on is what loads it — and the host is the one that
  // decides the first-visit default.
  let tree = await openTab(page, 'advanced');
  clickButton(tree, { 'data-action': 'update-toggle' });
  tree = await page.flush();
  assert.equal(urlsFor(page, PATHS.downloadRegion).length, 1);
  assert.equal(regionRow(tree).props['data-download-region'], 'default');
});

test('client: switching the source drops the previous check\'s fact and re-checks', async () => {
  // The banner's version came from the **old** source. Keeping it would let the
  // page offer to install an artifact the new source may not carry.
  const page = makePage({
    responses: defaultResponses({
      // The mount's own check (the old source) found a release; the forced
      // re-check the region switch triggers is the **new** source's answer.
      [PATHS.updateCheck]: (target) => ({
        payload: target.includes('force=1') ? updateFixture() : updateAvailableFixture(),
      }),
      [PATHS.downloadRegion]: regionStub(),
    }),
  });
  let tree = await page.flush();
  assert.equal(updateBanner(tree).length, 1, 'the banner is up before the switch');
  tree = await openTab(page, 'advanced', tree);
  chooseRegion(tree, 'cn');
  // Settle the write without re-running the mount effect: a real React effect
  // runs once, so the page re-renders from the region's own answer here.
  await settle();
  tree = page.draw();
  assert.equal(updateBanner(tree).length, 0, 'the old source\'s fact is gone');
  const forced = page.router.calls.filter((call) => call.url === `${PATHS.updateCheck}?force=1`);
  assert.equal(forced.length, 1, 'the new source is asked once, immediately');
});

// #endregion

test('client: a page whose region read never answers still renders the card, at the shipped source', async () => {
  // §17.9: the detection is a side request, never a gate — and the read is not
  // awaited by the render at all. Two facts are asserted from one run: the card
  // and its control are on screen **in the same flush that asked**, and an
  // unanswered read (a host with no such route at all, a transport failure)
  // degrades to the shipped source without a notice and without crashing.
  const responses = defaultResponses();
  delete responses[PATHS.downloadRegion];
  const page = makePage({ responses });
  const tree = await openTab(page, 'advanced');
  const row = regionRow(tree);
  assert.equal(row.props['data-download-region'], 'default');
  assert.equal(row.props['data-download-region-detected'], 'false', 'nothing may be claimed without an answer');
  assert.equal(row.props['data-download-region-stored'], 'false', 'and no choice may be claimed either');
  assert.equal(regionSelect(tree).props.value, 'default');
  assert.deepEqual(
    [...new Set(urlsFor(page, PATHS.downloadRegion))],
    [PATHS.downloadRegion],
    'the only region request is the read, and nothing else was tried',
  );
  assert.equal(collect(tree, (node) => node.props && node.props['data-notice'] === 'error').length, 0);
});

test('client: a region the host could not decide claims nothing, and stays「默认」', async () => {
  // g-043 review BLOCK, client half: the host now answers `detected:false`,
  // `stored:false`, `undecided:true` when its probe found no usable source (an
  // offline first visit). The card must render the shipped source **without** the
  // 「已自动判定（该源能取到本包）」 line, because nothing was decided.
  const page = makePage({
    responses: defaultResponses({
      [PATHS.downloadRegion]: {
        payload: regionFixture({ region: 'default', registry: 'https://registry.npmjs.org/', detected: false, stored: false, written: false, undecided: true }),
      },
    }),
  });
  const tree = await openTab(page, 'advanced');
  const row = regionRow(tree);
  assert.equal(row.props['data-download-region'], 'default');
  assert.equal(row.props['data-download-region-detected'], 'false');
  assert.equal(row.props['data-download-region-stored'], 'false');
  assert.equal(regionSelect(tree).props.value, 'default');
  assert.equal(
    collect(tree, (node) => node.props && node.props['data-role'] === 'update-region-auto').length,
    0,
    'no automatic decision may be claimed',
  );
  assert.doesNotMatch(strings(tree).join(' '), /已自动判定/);
});

test('client: turning the switch back on still re-checks immediately, after the region load', async () => {
  // The review's "just confirm it": the `if (enabled) await recheckUpdate()` this
  // revision touched is still there — the region load was **added before it**, not
  // substituted for it.
  const page = makePage({
    responses: defaultResponses({
      [PATHS.updateCheck]: (target, init) =>
        init.method === 'PUT'
          ? { payload: { ok: true, enabled: true, saved: { enabled: true }, effectiveFrom: 'immediate', error: null } }
          : { payload: updateFixture() },
    }),
  });
  installUpdateMirror(page, 'off');
  const tree = await openTab(page, 'advanced');
  assert.deepEqual(urlsFor(page, PATHS.updateCheck), [], 'off on mount: no check request');
  assert.deepEqual(urlsFor(page, PATHS.downloadRegion), [], 'off on mount: no region request either');
  clickButton(tree, { 'data-action': 'update-toggle' });
  await page.flush();
  const forced = urlsFor(page, PATHS.updateCheck).filter((url) => url.endsWith('?force=1'));
  assert.equal(forced.length, 1, 'the immediate forced re-check survived');
  assert.equal(urlsFor(page, PATHS.downloadRegion).length, 1, 'and the region was loaded too');
  const order = page.router.calls.map((call) => call.url);
  assert.ok(
    order.findIndex((url) => url.startsWith(PATHS.downloadRegion)) < order.findIndex((url) => url.endsWith('?force=1')),
    'the region load happens before the re-check, not instead of it',
  );
});

test('client: the update copy names both sources and never claims a single GitHub path', async () => {
  // g-043 copy review: the g-030 wording said the host "asks GitHub once", which
  // stopped being true in Revision 27 (npm registry first, GitHub Releases only as
  // the fallback) and again in Revision 28 (the source follows the download
  // region). Three keys lied about it; this freezes the corrected text so the
  // claim cannot drift back.
  const page = makePage({ responses: defaultResponses() });
  const zh = page.zh;
  const en = page.mounted.dictionaries[0].dict.en;
  // The rendered tree, not just the dictionary: the sentence a reader actually
  // sees in「高级」's「检查更新」card is the one asserted below.
  const rendered = strings(await openTab(page, 'advanced')).join('\n');
  assert.ok(rendered.includes(zh.updateSettingNote), 'the card renders exactly this sentence');
  // …and the old wording is nowhere on the page.
  assert.equal(rendered.includes('向 GitHub 查询一次最新 Release'), false);
  const pairs = [
    ['updateSettingNote', zh.updateSettingNote, en.updateSettingNote],
    ['updateApplyBody', zh.updateApplyBody, en.updateApplyBody],
    ['updateApplyManualLink', zh.updateApplyManualLink, en.updateApplyManualLink],
  ];
  for (const [key, zhText, enText] of pairs) {
    assert.equal(typeof zhText, 'string', `${key} has zh copy`);
    assert.equal(typeof enText, 'string', `${key} has en copy`);
  }

  // ① The card's own explanation: npm first, GitHub as the fallback, and the
  //    download region decides the source.
  assert.match(zh.updateSettingNote, /npm/);
  assert.match(zh.updateSettingNote, /GitHub/);
  assert.match(zh.updateSettingNote, /下载区域/);
  assert.equal(/向 GitHub 查询一次/.test(zh.updateSettingNote), false, 'the single-GitHub-path claim is gone');
  assert.match(en.updateSettingNote, /npm/);
  assert.match(en.updateSettingNote, /GitHub/);
  assert.match(en.updateSettingNote, /download region/);
  assert.equal(/asks GitHub once/.test(en.updateSettingNote), false, 'the single-GitHub-path claim is gone');
  // Both halves of the switch's promise are still stated: off means no request,
  // and turning it on costs one download-region read (§17.10) — never "zero".
  assert.match(zh.updateSettingNote, /关闭后不再联网检查/);
  assert.match(en.updateSettingNote, /no update request is made at all/i);

  // ② The install is not described as a release package any more: with an npm
  //    source it installs that registry's own `dist.tarball` (§18.2).
  assert.equal(/Release 包/.test(zh.updateApplyBody), false, 'no longer "a Release package"');
  assert.equal(/the v\{latest\} release\b/.test(en.updateApplyBody), false);
  assert.match(zh.updateApplyBody, /npm registry/);
  assert.match(zh.updateApplyBody, /下载区域/);
  assert.match(en.updateApplyBody, /npm registry/);
  assert.match(en.updateApplyBody, /download region/);
  assert.match(zh.updateApplyBody, /不自动重启/);

  // ③ The manual link may point at a release page **or** the package page
  //    (`resolveInstallTarget` falls back to npm's own page), so it may not
  //    promise a Release page.
  assert.equal(/Release 页面/.test(zh.updateApplyManualLink), false);
  assert.equal(/release page/.test(en.updateApplyManualLink), false);
  assert.match(zh.updateApplyManualLink, /发布页或包页/);
});

test('client: every update-related key that still names GitHub is accurate, key by key', async () => {
  // The audit of the rest of the family. Each entry states *why* the copy is
  // right as written, so a future edit that changes the behaviour has to come
  // back here.
  const page = makePage({ responses: defaultResponses({ [PATHS.updateCheck]: { payload: updateAvailableFixture() } }) });
  const zh = page.zh;
  const en = page.mounted.dictionaries[0].dict.en;
  // The banner's link renders only when the check reported a `releaseUrl`, which
  // an npm answer never carries (§17.2) — so「发布页」is exactly what it opens.
  const tree = await page.flush();
  assert.equal(updateBanner(tree).length, 1);
  assert.equal(/GitHub|Release|发布页/.test(zh.updateAvailable), false, 'the version line names no source');
  assert.equal(/GitHub|Release|发布页/.test(zh.updateLatestKnown), false);
  assert.equal(/GitHub|Release|发布页/.test(zh.updateUnknown), false, '"upstream" already covers both sources');
  assert.equal(/GitHub|Release|发布页/.test(zh.updateToggleSaved), false);
  assert.equal(/GitHub|Release|发布页/.test(zh.updateRecheck), false);
  assert.equal(/GitHub|Release|发布页/.test(en.updateAvailable), false);
  assert.equal(/GitHub|Release|发布页/.test(en.updateLatestKnown), false);
  assert.equal(/GitHub|Release|发布页/.test(en.updateUnknown), false);
  // The restart instructions are about *how* to restart, never about a source.
  for (const key of ['updateApplyRestartNote', 'updateApplyDone', 'updateApplyAlready', 'updateApplyApplied', 'updateApplyFailed', 'updateApplyCancelled', 'updateApplyReused']) {
    assert.equal(/GitHub|Release|发布页/.test(zh[key]), false, `zh.${key} names no source`);
    assert.equal(/GitHub|Release/.test(en[key]), false, `en.${key} names no source`);
  }
});

// ---------------------------------------------------------------------------
// g-058: the「覆盖 / 叠加」mode of that one entry.
//
// The contract the panel has to keep: the control edits **this write target's**
// own stored mode, saving sends it with the text in the same one-layer body, and
// no path here may reach the other layer's file. The route half of「the other
// layer is byte-identical」lives in `test/route.test.mjs`; what these cases pin
// is that the client can only ever ask for one layer.
// ---------------------------------------------------------------------------

/**
 * g-058: the mode enum the **bundle** declares, read out of its text.
 *
 * Same anti-drift device as `CUSTOM_SECTION_NAME`: a browser module cannot
 * import host code, so the client keeps its own copy of the reserved name's
 * writable actions, and only a test that reads both copies can stop them from
 * drifting apart silently.
 * @returns the literals of `RESERVED_SECTION_MODES`, in source order.
 */
function clientModeConstants() {
  const match = /const RESERVED_SECTION_MODES = \[([^\]]*)\];/.exec(clientSource);
  assert.ok(match, 'the bundle declares RESERVED_SECTION_MODES');
  return [...match[1].matchAll(/'([^']*)'/g)].map((entry) => entry[1]);
}

test('g-058 client: the mode enum is the host\'s, element for element', async () => {
  // The contract order is part of the enum (§4.1: `replace`, then `append`).
  assert.deepEqual([...RESERVED_WRITABLE_ACTIONS], ['replace', 'append'], 'the host enum, in contract order');
  // …and the client's copy is that same list, not a lookalike.
  assert.deepEqual(
    clientModeConstants(),
    [...RESERVED_WRITABLE_ACTIONS],
    'the client copy of the reserved name\'s writable actions must match the host\'s, element for element',
  );

  // The page renders that copy: the control offers exactly the host set, in
  // order, so a value the server would refuse can never be offered.
  const page = makePage({ responses: defaultResponses() });
  let tree = await page.flush();
  const choices = collect(tree, (node) => node.props && node.props['data-mine-mode-choice'] !== undefined)
    .map((node) => node.props['data-mine-mode-choice']);
  assert.deepEqual(choices, [...RESERVED_WRITABLE_ACTIONS], 'the control offers exactly the host set, in order');

  // And what a save actually sends is one of them — asserted here as a value,
  // not only as an enum: the literal the body carries is the host's literal.
  typeInto(tree, 'mine-text', 'x');
  tree = await page.flush();
  clickButton(tree, { 'data-action': 'mine-mode', 'data-mine-mode-choice': 'append' });
  tree = await page.flush();
  clickButton(tree, { 'data-action': 'mine-save' });
  tree = await page.flush();
  const put = writeCalls(page).filter((call) => call.init && call.init.method === 'PUT');
  assert.equal(put.length, 1);
  const sent = JSON.parse(put[0].init.body).section.action;
  assert.ok(RESERVED_WRITABLE_ACTIONS.includes(sent), `the save sends one of the host's actions (got ${sent})`);
  assert.equal(sent, 'append');
});

test('g-058 client: the mode control reads this layer\'s own stored mode', async () => {
  const page = makePage({
    responses: defaultResponses({
      [PATHS.overrides]: {
        payload: layeredOverrides([{ name: CUSTOM_SECTION_NAME, action: 'replace', text: 'USER' }]),
      },
    }),
  });
  const tree = await page.flush();

  const region = oneBy(tree, 'data-region', 'mine-mode');
  assert.equal(region.props['data-mine-mode'], 'replace', 'the box shows the stored mode by default');
  assert.equal(region.props['data-mine-mode-stored'], 'replace', 'and says which mode the file stores');
  assert.equal(oneBy(tree, 'data-mine-mode-choice', 'replace').props['data-mine-mode-active'], 'true');
  assert.equal(oneBy(tree, 'data-mine-mode-choice', 'append').props['data-mine-mode-active'], 'false');
  assert.equal(oneBy(tree, 'data-mine-mode-choice', 'replace').props['aria-pressed'], 'true');
  assert.ok(strings(tree).includes(page.zh.mineModeReplace), 'the control is labelled in words');
  assert.ok(strings(tree).includes(page.zh.mineModeAppend));
  assert.ok(
    hasText(region, fillText(page.zh.mineModeStored, { mode: page.zh.mineModeReplace })),
    'the stored side is stated, not implied',
  );
  // The user layer is the lowest one, and the panel says what「叠加」means there.
  assert.equal(oneBy(region, 'data-warning', 'mine-mode-bottom').props['data-warning'], 'mine-mode-bottom');
  assert.equal(markerOf(tree, 'data-mine-state'), 'idle', 'a stored mode is not a dirty mode');
  // The read-only target line carries the same two facts.
  const target = oneBy(tree, 'data-region', 'mine-target');
  assert.equal(target.props['data-mine-target-mode'], 'replace');
  assert.equal(target.props['data-mine-target-mode-stored'], 'replace');
});

test('g-058 client: a layer with no entry states no mode, and still reads as「覆盖」', async () => {
  const page = makePage({ responses: defaultResponses() });
  const tree = await page.flush();
  const region = oneBy(tree, 'data-region', 'mine-mode');
  assert.equal(region.props['data-mine-mode-stored'], 'none', '「未设置」is a different fact from「显式覆盖」');
  assert.equal(region.props['data-mine-mode'], 'replace', 'and it behaves as the mode it already had');
  assert.ok(hasText(region, page.zh.mineModeStoredNone));
  assert.equal(markerOf(tree, 'data-mine-state'), 'unconfigured');
});

test('g-058 client: choosing「叠加」is unsaved work, and saving sends it in the one-layer body', async () => {
  // The stub answers like the host: the write stores the mode, the next read
  // reports it. A static fixture would show a save that did not take.
  let stored = { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'USER' };
  const page = makePage({
    responses: defaultResponses({
      [PATHS.overrides]: (url, init) => {
        if (init && init.method === 'PUT') {
          const body = JSON.parse(init.body);
          stored = { name: body.section.name, action: body.section.action, text: body.section.text };
          return { payload: { ok: true, saved: { ...stored, layer: body.layer }, effectiveFrom: 'next-turn' } };
        }
        return { payload: layeredOverrides([stored]) };
      },
    }),
  });
  let tree = await page.flush();
  assert.equal(writeCalls(page).length, 0);

  clickButton(tree, { 'data-action': 'mine-mode', 'data-mine-mode-choice': 'append' });
  tree = await page.flush();
  assert.equal(markerOf(tree, 'data-mine-state'), 'dirty', 'an unsaved mode is unsaved work');
  assert.equal(oneBy(tree, 'data-region', 'mine-mode').props['data-mine-mode'], 'append');
  assert.equal(oneBy(tree, 'data-mine-mode-choice', 'append').props['data-mine-mode-active'], 'true');
  assert.equal(oneBy(tree, 'data-warning', 'mine-mode-dirty').props['data-warning'], 'mine-mode-dirty');
  assert.equal(oneBy(tree, 'data-role', 'mine-text').props.value, 'USER', 'the text is untouched by a mode change');
  assert.equal(writeCalls(page).length, 0, 'choosing a mode writes nothing by itself');

  clickButton(tree, { 'data-action': 'mine-save' });
  tree = await page.flush();
  const put = writeCalls(page).filter((call) => call.init && call.init.method === 'PUT');
  assert.equal(put.length, 1, 'exactly one write');
  const body = JSON.parse(put[0].init.body);
  assert.deepEqual(
    Object.keys(body).sort(),
    ['layer', 'section'],
    'one layer and one section: the other layer is not part of the request at all',
  );
  assert.equal(body.layer, 'user');
  assert.deepEqual(body.section, { name: CUSTOM_SECTION_NAME, action: 'append', text: 'USER' });
  assert.equal(body.session, undefined, 'the global view still sends no session');

  assert.equal(markerOf(tree, 'data-mine-state'), 'saved');
  assert.equal(oneBy(tree, 'data-region', 'mine-mode').props['data-mine-mode-stored'], 'append', 'the stored mode followed the save');
  assert.equal(
    collect(tree, (node) => node.props && node.props['data-warning'] === 'mine-mode-dirty').length,
    0,
    'the unsaved-mode hint is gone',
  );
});

test('g-058 client: 「取消」 restores the stored mode, and a mode draft belongs to one target', async () => {
  const page = makePage({
    responses: defaultResponses({
      [PATHS.overrides]: {
        payload: layeredOverrides(
          [{ name: CUSTOM_SECTION_NAME, action: 'replace', text: 'user stored' }],
          [{ name: CUSTOM_SECTION_NAME, action: 'append', text: 'ws stored' }],
        ),
      },
    }),
  });
  let tree = await page.flush();
  assert.equal(oneBy(tree, 'data-region', 'mine-mode').props['data-mine-mode-stored'], 'replace');

  clickButton(tree, { 'data-action': 'mine-mode', 'data-mine-mode-choice': 'append' });
  tree = await page.flush();
  assert.equal(markerOf(tree, 'data-mine-state'), 'dirty');

  // The workspace layer stores `append` itself, so it opens clean — the user
  // layer's unsaved mode is not silently applied to it (g-056's rule, for the
  // mode).
  clickTab(tree, 'mine-layer', 'workspace');
  tree = await page.flush();
  assert.equal(oneBy(tree, 'data-region', 'mine-mode').props['data-mine-mode-stored'], 'append');
  assert.equal(oneBy(tree, 'data-region', 'mine-mode').props['data-mine-mode'], 'append');
  assert.equal(markerOf(tree, 'data-mine-state'), 'idle', "the user layer's mode draft is not this layer's");
  // The workspace layer is not the lowest one, so the「等同覆盖」note is absent.
  assert.equal(collect(tree, (node) => node.props && node.props['data-warning'] === 'mine-mode-bottom').length, 0);

  clickTab(tree, 'mine-layer', 'user');
  tree = await page.flush();
  assert.equal(oneBy(tree, 'data-region', 'mine-mode').props['data-mine-mode'], 'append', 'the draft survived the round trip');
  assert.equal(markerOf(tree, 'data-mine-state'), 'dirty');

  clickButton(tree, { 'data-action': 'mine-cancel' });
  tree = await page.flush();
  assert.equal(oneBy(tree, 'data-region', 'mine-mode').props['data-mine-mode'], 'replace', 'the stored mode is back');
  assert.equal(oneBy(tree, 'data-role', 'mine-text').props.value, 'user stored');
  assert.equal(markerOf(tree, 'data-mine-state'), 'idle');
  assert.equal(writeCalls(page).length, 0, 'none of this wrote anything');
});

// #region presets (g-060, Revision 37; the dialog-based tab since Revision 38 / review R3)

test('client: 「预设」 is the sixth tab, next to 「我的 Prompt」, and is fetched on demand', async () => {
  const page = makePage({ responses: defaultResponses() });
  const first = await page.flush();
  assert.deepEqual(mainTabs(first), ['mine', 'presets', 'overview', 'history', 'backup', 'advanced']);
  assert.deepEqual(page.loaded.loadedChunkFiles, [], 'no chunk is fetched before its tab is opened');
  assert.equal(tabPanel(first).props['data-tab-value'], 'mine');

  const opened = await openTab(page, 'presets', first);
  assert.deepEqual(page.loaded.loadedChunkFiles, ['client.presets.js']);
  assert.equal(tabPanel(opened).props['data-tab-value'], 'presets');
  assert.equal(oneBy(opened, 'data-region', 'presets').props['data-region'], 'presets');
  assert.equal(markerOf(opened, 'data-preset-state'), 'idle');
  assert.deepEqual(presetRowIds(opened), ['preset-1', 'preset-2'], 'the library is listed');
  // Review R3: the tab body is the catalogue alone — no dialog is open until a
  // control opens one.
  assert.equal(collect(opened, (node) => node.props && node.props['data-region'] === 'preset-editor-dialog').length, 0);
  assert.equal(collect(opened, (node) => node.props && node.props['data-region'] === 'preset-apply-dialog').length, 0);
});

test('client: a list row opens the apply dialog, which shows every workspace’s stack', async () => {
  const page = makePage({
    responses: defaultResponses(),
    useWorkspaces: workspacesHook(workspacesFixture()),
  });
  let tree = await openTab(page, 'presets');
  clickButton(tree, { 'data-action': 'preset-apply-to', 'data-preset-id': 'preset-1' });
  tree = await page.flush();
  const dialog = oneBy(tree, 'data-region', 'preset-apply-dialog');
  assert.equal(dialog.props['data-preset-dialog-preset'], 'preset-1', 'the dialog names the row’s preset');
  assert.equal(dialog.props.role, 'dialog');
  assert.ok(strings(dialog).some((text) => text.includes(page.zh.presetApplyToNote)), 'and that the stored version is applied');
  assert.deepEqual(presetWorkspaceRows(tree), [
    ['/work/alpha', 'true', '1'],
    ['/work/beta-dir', 'false', '0'],
  ]);
  // The applied workspace lists what it holds, on its own cancellable link.
  assert.deepEqual(presetStackLinks(tree, 'a1'), [['preset-1', 'false']]);
  assert.deepEqual(presetStackLinks(tree, 'b1'), []);
  // Revision 41: 「应用」 is disabled for a preset already on that stack, so the
  // reader sees the state instead of a no-op click — and the free workspace can
  // still take it.
  const applyButtons = collect(tree, (node) => node.type === 'button' && node.props['data-action'] === 'preset-apply');
  assert.deepEqual(applyButtons.map((node) => [node.props['data-preset-session'], node.props.disabled === true]), [
    ['a1', true],
    ['b1', false],
  ]);
  assert.equal(oneBy(tree, 'data-preset-applied-here', 'true').props['data-preset-session'], 'a1');

  // An orphan link says so instead of naming a preset that no longer exists.
  const orphan = makePage({
    responses: defaultResponses({
      [PATHS.presets]: {
        payload: presetsFixture({
          presets: [{ id: 'preset-1', name: '短答', action: 'replace', text: 'Be brief.', createdAt: 't', updatedAt: 't' }],
          applied: [
            {
              workspaceRoot: '/work/alpha',
              base: { action: 'replace', text: 'MINE' },
              stack: [{ presetId: 'preset-gone', presetName: null, orphan: true, appliedAt: 't' }],
            },
          ],
        }),
      },
    }),
    useWorkspaces: workspacesHook(workspacesFixture()),
  });
  tree = await openTab(orphan, 'presets');
  clickButton(tree, { 'data-action': 'preset-apply-to', 'data-preset-id': 'preset-1' });
  tree = await orphan.flush();
  assert.deepEqual(presetStackLinks(tree, 'a1'), [['preset-gone', 'true']]);
  assert.ok(strings(tree).some((text) => text.includes(orphan.zh.presetAppliedOrphan)));
});

test('client: 「新建预设」 opens the editor dialog, and saving PUTs the documented shape', async () => {
  const page = makePage({
    responses: defaultResponses({
      [PATHS.presets]: (url, init) =>
        init && init.method === 'PUT'
          ? {
              payload: {
                ok: true,
                created: true,
                preset: { id: 'preset-9', name: '新预设', action: 'replace', text: 'TEXT', createdAt: 't', updatedAt: 't' },
                presets: [],
                applied: [],
              },
            }
          : { payload: presetsFixture() },
    }),
  });
  let tree = await openTab(page, 'presets');
  clickButton(tree, { 'data-action': 'preset-new' });
  tree = await page.flush();
  const dialog = oneBy(tree, 'data-region', 'preset-editor-dialog');
  assert.equal(dialog.props['data-preset-editing'], 'new');
  assert.equal(dialog.props['data-preset-dialog'], 'edit');

  typeInto(tree, 'preset-name', '新预设');
  typeInto(tree, 'preset-text', 'TEXT');
  tree = await page.flush();
  clickButton(tree, { 'data-action': 'preset-save' });
  tree = await page.flush();

  const puts = page.router.calls.filter((call) => call.init && call.init.method === 'PUT');
  assert.equal(puts.length, 1, 'exactly one write');
  assert.equal(puts[0].url, PATHS.presets);
  assert.deepEqual(JSON.parse(puts[0].init.body), { name: '新预设', action: 'replace', text: 'TEXT', tagIds: [] });
  assert.equal(markerOf(tree, 'data-preset-state'), 'saved');
  // A successful save closes the dialog: the refreshed catalogue is the answer.
  assert.equal(collect(tree, (node) => node.props && node.props['data-region'] === 'preset-editor-dialog').length, 0);
});

test('client: a row’s 「编辑」 opens the dialog on that preset, and the id travels on save', async () => {
  const page = makePage({ responses: defaultResponses() });
  let tree = await openTab(page, 'presets');
  clickButton(tree, { 'data-action': 'preset-edit', 'data-preset-id': 'preset-2' });
  tree = await page.flush();
  assert.equal(oneBy(tree, 'data-region', 'preset-editor-dialog').props['data-preset-editing'], 'preset-2');
  assert.equal(oneBy(tree, 'data-role', 'preset-name').props.value, '叠加规则');
  assert.equal(oneBy(tree, 'data-role', 'preset-text').props.value, 'Extra rules.');
  // The stored mode of that preset is what the segmented control shows.
  const modeTabs = collect(
    tree,
    (node) => node.type === 'button' && node.props['data-tab-key'] === 'preset-mode',
  );
  assert.equal(
    modeTabs.filter((node) => node.props['aria-selected'] === true).map((node) => node.props['data-tab-value']).join(','),
    'append',
    'the editor shows the stored mode',
  );

  clickTab(tree, 'preset-mode', 'replace');
  tree = await page.flush();
  clickButton(tree, { 'data-action': 'preset-save' });
  tree = await page.flush();
  const put = page.router.calls.filter((call) => call.init && call.init.method === 'PUT');
  assert.equal(put.length, 1);
  assert.deepEqual(JSON.parse(put[0].init.body), {
    id: 'preset-2',
    name: '叠加规则',
    action: 'replace',
    text: 'Extra rules.',
    tagIds: [],
  });
});

test('client: deleting a preset asks first, and only a confirmed answer sends the DELETE', async () => {
  // Review R4: the row's「删除」only *asks*. The DELETE goes through the shared
  // confirmation overlay (g-031's one confirmation surface), never on the click.
  const page = makePage({
    responses: defaultResponses({
      [PATHS.presets]: (url, init) =>
        init && init.method === 'DELETE'
          ? {
              payload: {
                ok: true,
                removed: true,
                id: 'preset-1',
                restoredWorkspaces: 1,
                links: 1,
                workspaces: [{ workspaceRoot: '/work/alpha', links: 1, restored: true }],
                presets: [],
                applied: [],
              },
            }
          : { payload: presetsFixture() },
    }),
    // Revision 50: the confirmation names the workspaces the deletion restores,
    // and it prefers the page's own label for one — which needs the workspace
    // seat in reach.
    useWorkspaces: workspacesHook(workspacesFixture()),
  });
  let tree = await openTab(page, 'presets');
  tree = await page.flush();
  clickButton(tree, { 'data-action': 'preset-delete', 'data-preset-id': 'preset-1' });
  tree = await page.flush();
  assert.equal(oneBy(tree, 'data-region', 'confirm').props['data-confirm-kind'], 'preset-delete');
  assert.ok(strings(tree).some((text) => text.includes('短答')), 'the question names the preset');
  // Revision 50 (g-069): an applied preset is deleted **and cancelled**, so the
  // question states that and lists the workspaces it will restore — count plus a
  // label the reader recognises. The plain「nothing is touched」sentence is not
  // shown for this case at all.
  const restorable = oneBy(tree, 'data-role', 'confirm-preset-workspaces');
  assert.equal(restorable.props['data-preset-workspace-count'], '1');
  assert.ok(
    strings(tree).some((text) => text.includes(page.zh.presetDeleteAppliedList.replace('{list}', 'Alpha repo'))),
    'the affected workspace is named by the page’s own label for it',
  );
  assert.ok(
    strings(tree).some((text) => text.includes(page.zh.presetDeleteConfirmApplied.split('{count}')[0])),
    'and the body states that the applications are cancelled',
  );
  assert.equal(
    strings(tree).filter((text) => text === page.zh.presetDeleteConfirmBody).length,
    0,
    'the unapplied sentence is not used for an applied preset',
  );
  assert.equal(
    page.router.calls.filter((call) => call.init && call.init.method === 'DELETE').length,
    0,
    'nothing is sent before the answer',
  );

  // Cancelling sends nothing at all.
  clickButton(tree, { 'data-action': 'confirm-no' });
  tree = await page.flush();
  assert.equal(collect(tree, (node) => node.props && node.props['data-region'] === 'confirm').length, 0);
  assert.equal(page.router.calls.filter((call) => call.init && call.init.method === 'DELETE').length, 0);
  assert.deepEqual(presetRowIds(tree), ['preset-1', 'preset-2'], 'and nothing was deleted');

  // A preset no workspace holds keeps the plain question: there is no restore to
  // warn about, and claiming one would be false.
  clickButton(tree, { 'data-action': 'preset-delete', 'data-preset-id': 'preset-2' });
  tree = await page.flush();
  assert.equal(oneBy(tree, 'data-region', 'confirm').props['data-confirm-kind'], 'preset-delete');
  assert.equal(
    collect(tree, (node) => node.props && node.props['data-role'] === 'confirm-preset-workspaces').length,
    0,
    'an unapplied preset asks the plain question',
  );
  assert.ok(strings(tree).some((text) => text === page.zh.presetDeleteConfirmBody));
  clickButton(tree, { 'data-action': 'confirm-no' });
  tree = await page.flush();

  // Confirming sends exactly one DELETE by id — and, when an editor was open on
  // that preset, closes the dialog whose subject no longer exists.
  clickButton(tree, { 'data-action': 'preset-edit', 'data-preset-id': 'preset-1' });
  tree = await page.flush();
  clickButton(tree, { 'data-action': 'preset-delete', 'data-preset-id': 'preset-1' });
  tree = await page.flush();
  clickButton(tree, { 'data-action': 'confirm-yes' });
  tree = await page.flush();
  const deletes = page.router.calls.filter((call) => call.init && call.init.method === 'DELETE');
  assert.equal(deletes.length, 1, 'exactly one write, and only after the confirmation');
  assert.equal(deletes[0].url, `${PATHS.presets}?id=preset-1`);
  assert.equal(collect(tree, (node) => node.props && node.props['data-region'] === 'preset-editor-dialog').length, 0);
  assert.equal(markerOf(tree, 'data-preset-state'), 'saved');
  // …and the notice reports the restore the host really performed.
  assert.ok(
    strings(tree).some((text) => text.includes(page.zh.presetDeletedRestoredNotice.replace('{count}', '1'))),
    'the success notice states how many workspaces were restored',
  );
});

test('client: the apply dialog’s rows POST apply and a per-preset unapply, never a layer', async () => {
  const page = makePage({
    responses: defaultResponses({
      [PATHS.presetsApply]: {
        payload: {
          ok: true,
          applied: true,
          alreadyApplied: false,
          preset: { id: 'preset-2', name: '叠加规则', action: 'append', text: 'Extra rules.' },
          record: { workspaceRoot: '/work/alpha', base: null, stack: [] },
          workspaceRoot: '/work/alpha',
          base: null,
          before: null,
          after: { action: 'append', text: 'Extra rules.' },
          stack: [{ presetId: 'preset-2', presetName: '叠加规则', orphan: false, appliedAt: 't' }],
          effectiveFrom: 'next-turn',
          history: { ok: true, id: '1', seq: 1, dropped: 0, rewritten: false },
          appliedRecords: [],
        },
      },
      [PATHS.presetsUnapply]: {
        payload: {
          ok: true,
          unapplied: true,
          presetId: 'preset-1',
          removed: { presetId: 'preset-1', appliedAt: 't1' },
          record: { workspaceRoot: '/work/alpha', base: null, stack: [] },
          workspaceRoot: '/work/alpha',
          restored: false,
          base: null,
          stack: [],
          before: null,
          after: null,
          effectiveFrom: 'next-turn',
          history: { ok: true, id: '2', seq: 2, dropped: 0, rewritten: false },
          appliedRecords: [],
        },
      },
    }),
    useWorkspaces: workspacesHook(workspacesFixture()),
  });
  let tree = await openTab(page, 'presets');
  clickButton(tree, { 'data-action': 'preset-apply-to', 'data-preset-id': 'preset-2' });
  tree = await page.flush();

  clickPresetWorkspaceAction(tree, 'preset-apply', 'b1');
  tree = await page.flush();
  const posts = page.router.calls.filter((call) => call.init && call.init.method === 'POST');
  assert.equal(posts.length, 1, 'exactly one write');
  assert.equal(posts[0].url, PATHS.presetsApply);
  assert.deepEqual(JSON.parse(posts[0].init.body), { presetId: 'preset-2', session: 'b1' });
  assert.equal(markerOf(tree, 'data-preset-state'), 'saved');

  // Revision 41: cancelling names the application to take off the stack.
  clickPresetWorkspaceAction(tree, 'preset-unapply', 'a1');
  tree = await page.flush();
  const after = page.router.calls.filter((call) => call.init && call.init.method === 'POST');
  assert.equal(after.length, 2);
  assert.equal(after[1].url, PATHS.presetsUnapply);
  assert.deepEqual(JSON.parse(after[1].init.body), { session: 'a1', presetId: 'preset-1' });

  // The dialog stays open — the refreshed stack is what the reader is looking at
  // — and leaving is one more explicit click.
  assert.equal(oneBy(tree, 'data-region', 'preset-apply-dialog').props['data-preset-dialog-preset'], 'preset-2');
  clickButton(tree, { 'data-action': 'preset-dialog-close' });
  tree = await page.flush();
  assert.equal(collect(tree, (node) => node.props && node.props['data-region'] === 'preset-apply-dialog').length, 0);
});

test('client: an unreadable preset library is stated, never shown as an empty catalogue', async () => {
  const page = makePage({
    responses: defaultResponses({
      [PATHS.presets]: {
        payload: {
          ok: true,
          path: '/home/user/.dsh/prompt-setting/presets.json',
          version: 1,
          presets: [],
          applied: [],
          workspaceRoot: null,
          error: { code: 'invalid-json', message: 'not valid JSON' },
        },
      },
    }),
  });
  const tree = await openTab(page, 'presets');
  const banner = oneBy(tree, 'data-warning', 'presets-library-error');
  assert.equal(banner.props['data-preset-library-error'], 'invalid-json');
  assert.ok(strings(banner).some((text) => text.includes(page.zh.presetsLibraryError)));
  assert.equal(
    collect(tree, (node) => node.props && node.props['data-region'] === 'presets-empty').length,
    0,
    'an unreadable library is not an empty one',
  );
});

test('client: every preset control is reachable from both dictionaries', async () => {
  const page = makePage({
    responses: defaultResponses(),
    language: 'en',
    useWorkspaces: workspacesHook(workspacesFixture()),
  });
  let tree = await openTab(page, 'presets');
  assert.deepEqual(presetRowIds(tree), ['preset-1', 'preset-2']);
  // The English binding really is English: the tab label and the row's own
  // entrance come from the en table, not from the zh one.
  assert.ok(strings(tree).includes(page.text.tabPresets));
  assert.ok(strings(tree).includes(page.text.presetApplyTo));

  clickButton(tree, { 'data-action': 'preset-apply-to', 'data-preset-id': 'preset-1' });
  tree = await page.flush();
  assert.ok(strings(tree).includes(page.text.presetApply));
  assert.ok(strings(tree).includes(page.text.presetDialogClose));
  assert.ok(strings(tree).some((text) => text.includes(page.text.presetApplyToNote)));
});

test('client: an unsaved edit is never discarded silently, and never applied', async () => {
  // Review R1 kept its promise, re-pointed by R3: applying names a preset by id
  // and the host reads it out of the library, so the apply dialog says so in
  // words — and the editor dialog may not let a draft vanish without saying it.
  const page = makePage({
    responses: defaultResponses(),
    useWorkspaces: workspacesHook(workspacesFixture()),
  });
  let tree = await openTab(page, 'presets');
  clickButton(tree, { 'data-action': 'preset-edit', 'data-preset-id': 'preset-2' });
  tree = await page.flush();
  assert.equal(oneBy(tree, 'data-region', 'preset-editor-dialog').props['data-preset-dirty'], 'false');

  typeInto(tree, 'preset-text', 'Extra rules, edited.');
  tree = await page.flush();
  const dialog = oneBy(tree, 'data-region', 'preset-editor-dialog');
  assert.equal(dialog.props['data-preset-dirty'], 'true');
  assert.ok(strings(tree).some((text) => text.includes(page.zh.presetDialogDirtyHint)), 'the dialog says so');
  const close = findOne(
    tree,
    (candidate) => candidate.type === 'button' && candidate.props['data-action'] === 'preset-dialog-close',
    'dialog close',
  );
  assert.equal(close.props['data-preset-dirty'], 'true');
  assert.equal(close.props.children, page.zh.presetDialogDiscard, 'and the control is named for what it does');

  // Nothing has been sent while the draft is unsaved.
  assert.equal(
    page.router.calls.filter((call) => call.init && (call.init.method === 'PUT' || call.init.method === 'POST')).length,
    0,
    'an unsaved draft writes nothing',
  );

  // The apply dialog is a different surface, opened from a row: it applies the
  // **stored** version and says so, and it is never fed the editor's draft.
  clickButton(tree, { 'data-action': 'preset-apply-to', 'data-preset-id': 'preset-2' });
  tree = await page.flush();
  assert.ok(strings(tree).some((text) => text.includes(page.zh.presetApplyToNote)));
  clickPresetWorkspaceAction(tree, 'preset-apply', 'a1');
  tree = await page.flush();
  const posts = page.router.calls.filter((call) => call.init && call.init.method === 'POST');
  assert.equal(posts.length, 1);
  assert.deepEqual(JSON.parse(posts[0].init.body), { presetId: 'preset-2', session: 'a1' });
});

test('client: a refused save stays inside the editor dialog, and the dialog stays open', async () => {
  const page = makePage({
    responses: defaultResponses({
      [PATHS.presets]: (url, init) =>
        init && init.method === 'PUT'
          ? { status: 400, payload: { ok: false, code: 'unsupported-action', message: 'no' } }
          : { payload: presetsFixture() },
    }),
  });
  let tree = await openTab(page, 'presets');
  clickButton(tree, { 'data-action': 'preset-edit', 'data-preset-id': 'preset-2' });
  tree = await page.flush();
  clickButton(tree, { 'data-action': 'preset-save' });
  tree = await page.flush();

  // The refusal is on the dialog's own line, the dialog is still open, and the
  // page-level notice did not take its place.
  const error = oneBy(tree, 'data-role', 'preset-dialog-error');
  assert.equal(error.props['data-preset-dialog-error'], 'unsupported-action');
  assert.ok(strings(error).some((text) => text.includes(page.zh['error.unsupported-action'])));
  assert.equal(oneBy(tree, 'data-region', 'preset-editor-dialog').props['data-preset-editing'], 'preset-2');
  assert.equal(markerOf(tree, 'data-preset-state'), 'error');
});

test('client: an empty name is refused inside the dialog, with no request at all', async () => {
  const page = makePage({ responses: defaultResponses() });
  let tree = await openTab(page, 'presets');
  clickButton(tree, { 'data-action': 'preset-new' });
  tree = await page.flush();
  typeInto(tree, 'preset-text', 'typed but unnamed');
  tree = await page.flush();
  clickButton(tree, { 'data-action': 'preset-save' });
  tree = await page.flush();

  assert.equal(
    page.router.calls.filter((call) => call.init && call.init.method === 'PUT').length,
    0,
    'a known refusal never becomes a round trip',
  );
  assert.equal(oneBy(tree, 'data-role', 'preset-dialog-error').props['data-preset-dialog-error'], 'invalid-name');
  assert.equal(oneBy(tree, 'data-region', 'preset-editor-dialog').props['data-preset-editing'], 'new');
  assert.equal(markerOf(tree, 'data-preset-state'), 'error');
});

test('client: closing a dirty editor asks first; a clean one just closes', async () => {
  // Review R4 (and R3's promise, now asked for explicitly): the act that throws
  // typing away is confirmed through the page's own overlay.
  const page = makePage({ responses: defaultResponses() });
  let tree = await openTab(page, 'presets');
  clickButton(tree, { 'data-action': 'preset-edit', 'data-preset-id': 'preset-2' });
  tree = await page.flush();
  // Clean draft: the close control closes, with no question.
  clickButton(tree, { 'data-action': 'preset-dialog-close' });
  tree = await page.flush();
  assert.equal(collect(tree, (node) => node.props && node.props['data-region'] === 'preset-editor-dialog').length, 0);
  assert.equal(collect(tree, (node) => node.props && node.props['data-region'] === 'confirm').length, 0);

  // Dirty draft: it asks, and the cancel keeps both the dialog and the typing.
  clickButton(tree, { 'data-action': 'preset-edit', 'data-preset-id': 'preset-2' });
  tree = await page.flush();
  typeInto(tree, 'preset-text', 'Extra rules, edited.');
  tree = await page.flush();
  clickButton(tree, { 'data-action': 'preset-dialog-close' });
  tree = await page.flush();
  assert.equal(oneBy(tree, 'data-region', 'confirm').props['data-confirm-kind'], 'preset-discard');
  clickButton(tree, { 'data-action': 'confirm-no' });
  tree = await page.flush();
  assert.equal(oneBy(tree, 'data-region', 'preset-editor-dialog').props['data-preset-editing'], 'preset-2');
  assert.equal(oneBy(tree, 'data-role', 'preset-text').props.value, 'Extra rules, edited.');

  // Confirming closes it and drops the draft — with nothing written.
  clickButton(tree, { 'data-action': 'preset-dialog-close' });
  tree = await page.flush();
  clickButton(tree, { 'data-action': 'confirm-yes' });
  tree = await page.flush();
  assert.equal(collect(tree, (node) => node.props && node.props['data-region'] === 'preset-editor-dialog').length, 0);
  assert.equal(
    page.router.calls.filter((call) => call.init && (call.init.method === 'PUT' || call.init.method === 'POST')).length,
    0,
    'discarding writes nothing',
  );
});

test('client: the tab is called 「我的预设」 in both dictionaries', async () => {
  const zhPage = makePage({ responses: defaultResponses() });
  const zhTree = await zhPage.flush();
  assert.ok(strings(zhTree).includes('我的预设'), 'zh');
  const enPage = makePage({ responses: defaultResponses(), language: 'en' });
  const enTree = await enPage.flush();
  assert.ok(strings(enTree).includes('My presets'), 'en');
});

test('client: a preset already on a workspace’s stack cannot be applied twice', async () => {
  // Revision 41: idempotency is now visible state — the row reports
  // `data-preset-applied-here` and disables「应用」— instead of a message after a
  // click that did nothing.
  const page = makePage({
    responses: defaultResponses(),
    useWorkspaces: workspacesHook(workspacesFixture()),
  });
  let tree = await openTab(page, 'presets');
  clickButton(tree, { 'data-action': 'preset-apply-to', 'data-preset-id': 'preset-1' });
  tree = await page.flush();
  const row = findOne(
    tree,
    (node) => node.props && node.props['data-preset-session'] === 'a1' && node.props['data-preset-applied-here'] !== undefined,
    'alpha row',
  );
  assert.equal(row.props['data-preset-applied-here'], 'true');
  const button = findOne(
    tree,
    (candidate) =>
      candidate.type === 'button' &&
      candidate.props['data-action'] === 'preset-apply' &&
      candidate.props['data-preset-session'] === 'a1',
    'apply a1',
  );
  assert.equal(button.props.disabled, true);
  assert.equal(
    page.router.calls.filter((call) => call.init && call.init.method === 'POST').length,
    0,
    'nothing was sent while the button is disabled',
  );

  // Its link is still listed, with its own cancel — that is what keeps「取消应用」
  // reachable after an idempotent no-op.
  assert.deepEqual(presetStackLinks(tree, 'a1'), [['preset-1', 'false']]);
  clickPresetWorkspaceAction(tree, 'preset-unapply', 'a1');
  tree = await page.flush();
  const posts = page.router.calls.filter((call) => call.init && call.init.method === 'POST');
  assert.equal(posts.length, 1);
  assert.deepEqual(JSON.parse(posts[0].init.body), { session: 'a1', presetId: 'preset-1' });
});

test('client: a workspace’s stack lists every applied preset, each cancellable on its own', async () => {
  const both = presetsFixture({
    applied: [
      {
        workspaceRoot: '/work/alpha',
        base: { action: 'replace', text: 'MINE' },
        stack: [
          { presetId: 'preset-1', presetName: '短答', orphan: false, appliedAt: 't1' },
          { presetId: 'preset-2', presetName: '叠加规则', orphan: false, appliedAt: 't2' },
        ],
      },
    ],
  });
  const remaining = presetsFixture({
    applied: [
      {
        workspaceRoot: '/work/alpha',
        base: { action: 'replace', text: 'MINE' },
        stack: [{ presetId: 'preset-2', presetName: '叠加规则', orphan: false, appliedAt: 't2' }],
      },
    ],
  });
  let live = both;
  const page = makePage({
    responses: defaultResponses({
      [PATHS.presets]: () => ({ payload: live }),
      [PATHS.presetsUnapply]: () => {
        live = remaining;
        return {
          payload: {
            ok: true,
            unapplied: true,
            presetId: 'preset-1',
            removed: { presetId: 'preset-1', appliedAt: 't1' },
            record: remaining.applied[0],
            workspaceRoot: '/work/alpha',
            restored: false,
            base: remaining.applied[0].base,
            stack: remaining.applied[0].stack,
            before: null,
            after: null,
            effectiveFrom: 'next-turn',
            history: { ok: true, id: '1', seq: 1, dropped: 0, rewritten: false },
            appliedRecords: remaining.applied,
          },
        };
      },
    }),
    useWorkspaces: workspacesHook(workspacesFixture()),
  });
  let tree = await openTab(page, 'presets');
  clickButton(tree, { 'data-action': 'preset-apply-to', 'data-preset-id': 'preset-1' });
  tree = await page.flush();
  assert.deepEqual(presetStackLinks(tree, 'a1'), [
    ['preset-1', 'false'],
    ['preset-2', 'false'],
  ]);

  // Cancelling the first application keeps the second: the defect the owner hit.
  clickPresetWorkspaceAction(tree, 'preset-unapply', 'a1', 'preset-1');
  tree = await page.flush();
  tree = await page.flush();
  assert.deepEqual(presetStackLinks(tree, 'a1'), [['preset-2', 'false']], 'the other application survives');
  assert.equal(presetWorkspaceRows(tree)[0][2], '1', 'and the row still reports one application');
  const posts = page.router.calls.filter((call) => call.init && call.init.method === 'POST');
  assert.equal(posts.length, 1);
  assert.deepEqual(JSON.parse(posts[0].init.body), { session: 'a1', presetId: 'preset-1' });
});


// #region g-082 — the library's tag set (filter, manager, per-preset picker)

test('client: the tag filter bar narrows the list to one tag, and cancels back to all', async () => {
  const page = makePage({ responses: defaultResponses() });
  let tree = await openTab(page, 'presets');
  assert.deepEqual(presetRowIds(tree), ['preset-1', 'preset-2']);
  assert.notEqual(oneBy(tree, 'data-region', 'preset-tags-bar'), undefined, 'the bar is always rendered');
  assert.equal(oneBy(tree, 'data-preset-tag-filter', '*').props['aria-pressed'], 'true');
  // Every tag the library holds has a chip, and the first preset shows its own.
  assert.equal(oneBy(tree, 'data-preset-tag-filter', 'tag-1').props.children, '短答');
  assert.equal(oneBy(tree, 'data-preset-tag-filter', 'tag-2').props.children, '代码');
  assert.equal(oneBy(tree, 'data-preset-tag-chip', 'tag-1').props['data-preset-tag-chip'], 'tag-1');

  // Selecting a tag filters the catalogue to the presets that carry it.
  clickButton(tree, { 'data-action': 'preset-tag-filter', 'data-preset-tag-filter': 'tag-1' });
  tree = await page.flush();
  assert.deepEqual(presetRowIds(tree), ['preset-1'], 'only the tagged preset is listed');
  assert.equal(oneBy(tree, 'data-preset-tag-filter', 'tag-1').props['aria-pressed'], 'true');

  // Clicking the selected tag again clears the filter — the same act as「全部」.
  clickButton(tree, { 'data-action': 'preset-tag-filter', 'data-preset-tag-filter': 'tag-1' });
  tree = await page.flush();
  assert.deepEqual(presetRowIds(tree), ['preset-1', 'preset-2']);
  assert.equal(oneBy(tree, 'data-preset-tag-filter', '*').props['aria-pressed'], 'true');

  // A tag nothing carries is a stated empty state, never a blank catalogue.
  clickButton(tree, { 'data-action': 'preset-tag-filter', 'data-preset-tag-filter': 'tag-2' });
  tree = await page.flush();
  assert.deepEqual(presetRowIds(tree), []);
  assert.notEqual(oneBy(tree, 'data-region', 'presets-filtered-empty'), undefined);
  assert.ok(strings(tree).includes(page.zh.presetFilteredEmpty));
  // 「全部」 brings everything back.
  clickButton(tree, { 'data-action': 'preset-tag-filter', 'data-preset-tag-filter': '*' });
  tree = await page.flush();
  assert.deepEqual(presetRowIds(tree), ['preset-1', 'preset-2']);
});

test('client: the preset editor picks tags from the library, and the save sends the set', async () => {
  let live = presetsFixture();
  const page = makePage({
    responses: defaultResponses({
      [PATHS.presets]: (url, init) => {
        if (init && init.method === 'PUT') {
          const body = JSON.parse(init.body);
          live = presetsFixture({
            presets: live.presets.map((preset) => (preset.id === body.id ? { ...preset, ...body } : preset)),
          });
          return {
            payload: {
              ok: true,
              created: false,
              preset: live.presets.find((preset) => preset.id === body.id),
              tags: live.tags,
              presets: live.presets,
              applied: live.applied,
            },
          };
        }
        return { payload: live };
      },
    }),
  });
  let tree = await openTab(page, 'presets');
  clickButton(tree, { 'data-action': 'preset-edit', 'data-preset-id': 'preset-2' });
  tree = await page.flush();
  assert.notEqual(oneBy(tree, 'data-region', 'preset-tag-picker'), undefined);

  // The picker is the draft's set: tag-1 is unselected on preset-2, and
  // selecting it marks the editor dirty (a tag choice is unsaved work).
  const chip = findOne(
    tree,
    (node) => node.type === 'button' && node.props['data-action'] === 'preset-tag-toggle' && node.props['data-preset-tag'] === 'tag-2',
    'tag-2 toggle',
  );
  assert.equal(chip.props['aria-pressed'], 'false');
  chip.props.onClick();
  tree = await page.flush();
  assert.equal(oneBy(tree, 'data-region', 'preset-editor-dialog').props['data-preset-dirty'], 'true');

  clickButton(tree, { 'data-action': 'preset-save' });
  tree = await page.flush();
  const puts = page.router.calls.filter((call) => call.init && call.init.method === 'PUT');
  assert.equal(puts.length, 1);
  assert.equal(puts[0].url, PATHS.presets);
  assert.deepEqual(JSON.parse(puts[0].init.body), {
    id: 'preset-2',
    name: '叠加规则',
    action: 'append',
    text: 'Extra rules.',
    tagIds: ['tag-2'],
  });
  // The refreshed row shows the saved tag, and the library's own row shows none
  // for the preset that still has an empty set.
  assert.equal(oneBy(tree, 'data-preset-tag-chip', 'tag-2').props['data-preset-tag-chip'], 'tag-2');
});

test('client: the tag manager creates and edits tags, and a refusal stays inside it', async () => {
  let live = presetsFixture();
  let refuse = false;
  const page = makePage({
    responses: defaultResponses({
      [PATHS.presetsTags]: (url, init) => {
        if (init && init.method === 'PUT') {
          if (refuse) return { status: 400, payload: { ok: false, code: 'duplicate-tag-name', message: 'no' } };
          const body = JSON.parse(init.body);
          if (body.id) {
            live = presetsFixture({
              tags: live.tags.map((tag) => (tag.id === body.id ? { ...tag, name: body.name } : tag)),
            });
          } else {
            live = presetsFixture({
              tags: live.tags.concat([{ id: 'tag-3', name: body.name, createdAt: 't', updatedAt: 't' }]),
            });
          }
          return { payload: { ok: true, created: !body.id, tag: live.tags.find((tag) => tag.name === body.name), tags: live.tags, presets: live.presets, applied: live.applied } };
        }
        return { payload: live };
      },
      [PATHS.presets]: () => ({ payload: live }),
    }),
  });
  let tree = await openTab(page, 'presets');
  clickButton(tree, { 'data-action': 'preset-tags-manage' });
  tree = await page.flush();
  const dialog = oneBy(tree, 'data-region', 'preset-tag-dialog');
  assert.equal(dialog.props['data-preset-tag-dialog'], 'new');
  assert.deepEqual(
    collect(tree, (node) => node.props && node.props['data-preset-tag-row'] !== undefined).map((node) => node.props['data-preset-tag-row']),
    ['tag-1', 'tag-2'],
  );

  // Create: the name is trimmed by the host, and the answer closes only the
  // draft — the manager stays open, because that is where the reader is.
  typeInto(tree, 'preset-tag-name', '  新标签  ');
  tree = await page.flush();
  clickButton(tree, { 'data-action': 'tag-save' });
  tree = await page.flush();
  let puts = page.router.calls.filter((call) => call.init && call.init.method === 'PUT');
  assert.equal(puts.length, 1);
  assert.deepEqual(JSON.parse(puts[0].init.body), { name: '  新标签  ' });
  assert.equal(oneBy(tree, 'data-region', 'preset-tag-dialog').props['data-preset-tag-editing'], '');
  // The create answer re-reads the library: the new tag is in the manager's list.
  assert.equal(collect(tree, (node) => node.props && node.props['data-preset-tag-row'] !== undefined).length, 3);

  // Edit: the row's 「编辑」 seeds the one name field with that tag's name.
  clickButton(tree, { 'data-action': 'tag-edit', 'data-preset-tag': 'tag-1' });
  tree = await page.flush();
  assert.equal(oneBy(tree, 'data-role', 'preset-tag-name').props.value, '短答');
  assert.equal(oneBy(tree, 'data-region', 'preset-tag-dialog').props['data-preset-tag-editing'], 'tag-1');
  typeInto(tree, 'preset-tag-name', '短答（改名）');
  tree = await page.flush();
  clickButton(tree, { 'data-action': 'tag-save' });
  tree = await page.flush();
  puts = page.router.calls.filter((call) => call.init && call.init.method === 'PUT');
  assert.deepEqual(JSON.parse(puts[1].init.body), { id: 'tag-1', name: '短答（改名）' });

  // A refusal keeps the dialog open with the reason on its own line.
  refuse = true;
  typeInto(tree, 'preset-tag-name', '重复名');
  tree = await page.flush();
  clickButton(tree, { 'data-action': 'tag-save' });
  tree = await page.flush();
  const error = oneBy(tree, 'data-role', 'tag-dialog-error');
  assert.equal(error.props['data-tag-dialog-error'], 'duplicate-tag-name');
  assert.notEqual(oneBy(tree, 'data-region', 'preset-tag-dialog'), undefined);
  clickButton(tree, { 'data-action': 'tag-dialog-close' });
  tree = await page.flush();
  assert.equal(collect(tree, (node) => node.props && node.props['data-region'] === 'preset-tag-dialog').length, 0);
});

test('client: deleting a tag asks first, reports the affected presets, and the cascade shows', async () => {
  let live = presetsFixture();
  const page = makePage({
    responses: defaultResponses({
      [PATHS.presetsTags]: (url, init) => {
        if (init && init.method === 'DELETE') {
          live = presetsFixture({
            tags: live.tags.filter((tag) => tag.id !== 'tag-1'),
            presets: live.presets.map((preset) => ({
              ...preset,
              tagIds: (preset.tagIds ?? []).filter((id) => id !== 'tag-1'),
            })),
          });
          return {
            payload: {
              ok: true,
              removed: true,
              id: 'tag-1',
              affectedPresets: 1,
              tags: live.tags,
              presets: live.presets,
              applied: live.applied,
            },
          };
        }
        return { payload: live };
      },
      [PATHS.presets]: () => ({ payload: live }),
    }),
  });
  let tree = await openTab(page, 'presets');
  clickButton(tree, { 'data-action': 'preset-tags-manage' });
  tree = await page.flush();
  clickButton(tree, { 'data-action': 'tag-delete', 'data-preset-tag': 'tag-1' });
  tree = await page.flush();
  const confirm = oneBy(tree, 'data-region', 'confirm');
  assert.equal(confirm.props['data-confirm-kind'], 'tag-delete');
  assert.ok(strings(tree).includes(page.zh.presetTagDeleteConfirmBody.replace('{count}', '1')), 'the question states the affected count');
  assert.equal(
    page.router.calls.filter((call) => call.init && call.init.method === 'DELETE').length,
    0,
    'the row only asked — nothing is sent before the answer',
  );
  clickButton(tree, { 'data-action': 'confirm-no' });
  tree = await page.flush();
  assert.equal(
    page.router.calls.filter((call) => call.init && call.init.method === 'DELETE').length,
    0,
    'cancelling sends nothing',
  );
  assert.equal(oneBy(tree, 'data-preset-tag-chip', 'tag-1').props['data-preset-tag-chip'], 'tag-1', 'and the tag is still applied');

  clickButton(tree, { 'data-action': 'tag-delete', 'data-preset-tag': 'tag-1' });
  tree = await page.flush();
  clickButton(tree, { 'data-action': 'confirm-yes' });
  tree = await page.flush();
  tree = await page.flush();
  const deletes = page.router.calls.filter((call) => call.init && call.init.method === 'DELETE');
  assert.equal(deletes.length, 1);
  assert.equal(deletes[0].url, `${PATHS.presetsTags}?id=tag-1`);
  // The read the page reloads from no longer carries the tag or the reference:
  // the cascade is visible, never a stale chip on a deleted tag.
  assert.equal(collect(tree, (node) => node.props && node.props['data-preset-tag-chip'] === 'tag-1').length, 0);
  assert.equal(collect(tree, (node) => node.props && node.props['data-preset-tag-filter'] === 'tag-1').length, 0);
  assert.ok(strings(tree).some((text) => text.includes(page.zh.presetTagDeletedNotice.replace('{count}', '1'))));
});
// #endregion


// #region g-062 — the assembly-status notice (page-only observation)

/** The record one session's notice lives in, as the host serializes it. */
function assemblyRecordFixture(over = {}) {
  const notice = over.notice === undefined ? assemblyNoticeFixture() : over.notice;
  return {
    session: 's2',
    firstNoticeDone: true,
    lastAssembly: { at: 1700000000000, digest: 'abcd1234', length: 4, configured: true },
    notice,
    notices: notice === null ? [] : [notice],
    dropped: 0,
    ...over,
  };
}

test('client: the「高级」tab renders the assembly-status block at its top, and an unselected session says so', async () => {
  const page = makeOpenPage({ useSessions: sessionsHook(SESSIONS_STATE), responses: defaultResponses() });
  // g-065: the block moved out of 「我的 Prompt」. The default tab must render
  // nothing of it — no container, no heading — and must not read its status.
  const mineTree = await page.flush();
  assert.equal(
    collect(mineTree, (node) => node.props && node.props['data-region'] === 'assembly-status').length,
    0,
    'the 「我的 Prompt」 tab renders no assembly-status container',
  );
  assert.equal(hasText(mineTree, page.zh.assemblyHeading), false, 'and not its heading either');
  assert.equal(
    collect(mineTree, (node) => node.props && String(node.props['data-region'] || '').startsWith('assembly')).length,
    0,
    'nor any of its parts (limitation / notice / notes)',
  );
  // g-084: the default tab now reads the same route for its **read-only summary**
  // — in the page's「查看范围」, which is a different cache from「高级」's — while
  // rendering none of the advanced block's parts (the assertions above stay the
  // load-bearing ones: no container, no heading, no part).
  assert.deepEqual(
    urlsFor(page, PATHS.assemblyStatus),
    [`${PATHS.assemblyStatus}?session=s2`],
    'the summary reads in the page scope; the block itself is still advanced-only',
  );
  let tree = await openTab(page, 'advanced');
  const block = oneBy(tree, 'data-region', 'assembly-status');
  assert.equal(block.props['data-assembly-enabled'], 'true');
  assert.equal(block.props['data-assembly-session'], 'yes');
  assert.equal(block.props['data-notice-kind'], 'none');
  assert.equal(block.props['data-assembly-state'], 'none');
  assert.equal(block.props['data-delivery-state'], 'none');
  assert.ok(hasText(block, page.zh.assemblyHeading));
  assert.ok(hasText(oneBy(tree, 'data-assembly-note', 'no-record'), page.zh.assemblyNoRecord));
  assert.ok(hasText(oneBy(tree, 'data-region', 'assembly-limitation'), page.zh.assemblyLimitation));
  assert.deepEqual(
    urlsFor(page, PATHS.assemblyStatus),
    [`${PATHS.assemblyStatus}?session=s2`, `${PATHS.assemblyStatus}?session=s2`],
    'the summary and the block each read once, in their own caches (both s2 here)',
  );
  // The block is the **first** card of the tab: the「装配状态提示」heading precedes
  // the first heading of the override list, so "at the top" is not just "inside".
  const texts = strings(tree);
  assert.ok(
    texts.indexOf(page.zh.assemblyHeading) < texts.indexOf(page.zh.ovHeading),
    'the assembly block sits above the override list',
  );

  // g-073 (Revision 55): the block reads **this tab's own** scope. Moving the
  // page's「查看范围」to the global scope — where that control lives, inside
  // 「我的 Prompt」(g-071) — must change nothing here: the tab keeps reading the
  // session its own selector names.
  tree = await openTab(page, 'mine');
  scopeToggle(tree).props.onClick();
  tree = await page.flush();
  clickButton(tree, { 'data-action': 'session-pinned', 'data-pinned': 'global' });
  tree = await page.flush();
  assert.equal(markerOf(tree, 'data-session'), 'global');
  tree = await openTab(page, 'advanced');
  const stillScoped = oneBy(tree, 'data-region', 'assembly-status');
  assert.equal(stillScoped.props['data-assembly-session'], 'yes', 'the page scope does not move this read');
  const assemblyReads = urlsFor(page, PATHS.assemblyStatus);
  assert.deepEqual(
    assemblyReads,
    [`${PATHS.assemblyStatus}?session=s2`, `${PATHS.assemblyStatus}?session=s2`],
    'neither read follows the page scope, and (review R3) switching back to 「高级」 reuses its own read (g-084 adds the summary read, a separate cache)',
  );

  // A page with no session service has no session to name at all, so the block
  // says what to do instead of reading a conversation it cannot describe.
  const bare = makePage({ responses: defaultResponses() });
  const bareTree = await openTab(bare, 'advanced');
  const global = oneBy(bareTree, 'data-region', 'assembly-status');
  assert.equal(global.props['data-assembly-session'], 'none');
  assert.ok(hasText(oneBy(bareTree, 'data-assembly-note', 'no-session'), bare.zh.assemblyNoSession));
});

test('client: the block reports both layers of the last key node, and never the prompt text', async () => {
  const responses = defaultResponses({
    [PATHS.assemblyStatus]: { payload: assemblyFixture({ session: 's2', record: assemblyRecordFixture() }) },
  });
  const page = makeOpenPage({ useSessions: sessionsHook(SESSIONS_STATE), responses });
  const tree = await openTab(page, 'advanced');
  const block = oneBy(tree, 'data-region', 'assembly-status');
  assert.equal(block.props['data-notice-kind'], 'first-assembly');
  assert.equal(block.props['data-assembly-state'], 'assembled');
  assert.equal(block.props['data-delivery-state'], 'delivered');

  const notice = oneBy(tree, 'data-region', 'assembly-notice');
  assert.notEqual(oneBy(tree, 'data-assembly-kind', 'first-assembly'), undefined);
  assert.ok(hasText(notice, page.zh.assemblyKindFirst), 'the key node is named');
  // Both verdicts are on screen, each with its own sentence.
  assert.ok(
    hasText(oneBy(tree, 'data-assembly-layer', 'assembled'), page.zh.assemblyFirstAssembled),
    'assembly layer: assembled',
  );
  const delivery = oneBy(tree, 'data-delivery-layer', 'delivered');
  assert.ok(hasText(delivery, page.zh.assemblyLayerDelivery), 'delivery layer is named');
  assert.ok(
    hasText(delivery, fillText(page.zh.assemblyDeliveryDelivered, { op: page.zh.assemblyOpAppend })),
    'delivery layer: delivered, with the surface op',
  );
  assert.ok(hasText(delivery, page.zh.assemblyTextMatchedYes), 'and the text match detail');
  assert.ok(hasText(notice, page.zh.assemblyNoticeOnce), 'the once-per-node promise is stated');
  // The page renders digests and lengths, never the user's prompt.
  assert.equal(strings(block).some((text) => text.includes('abcd1234')), false);
});

test('client: the notice distinguishes "not assembled" and "not re-read", with a pending delivery', async () => {
  const first = assemblyNoticeFixture({
    kind: 'first-assembly',
    assembly: { state: 'empty', assembled: false, digest: 'empty', length: 0, expectedDigest: 'abcd1234' },
    delivery: { state: 'waiting', at: null, seq: null, surfaceOp: null, textMatched: null },
  });
  const page = makeOpenPage({
    useSessions: sessionsHook(SESSIONS_STATE),
    responses: defaultResponses({
      [PATHS.assemblyStatus]: {
        payload: assemblyFixture({ session: 's2', record: assemblyRecordFixture({ notice: first }) }),
      },
    }),
  });
  const tree = await openTab(page, 'advanced');
  assert.equal(oneBy(tree, 'data-region', 'assembly-status').props['data-assembly-state'], 'empty');
  assert.ok(
    hasText(oneBy(tree, 'data-assembly-layer', 'empty'), page.zh.assemblyFirstEmpty),
    'scenario A: configured but not assembled',
  );
  assert.ok(
    hasText(oneBy(tree, 'data-delivery-layer', 'waiting'), page.zh.assemblyDeliveryWaiting),
    'the delivery layer is still pending',
  );
  // A pending delivery is the one state that asks for a follow-up read.
  assert.equal(page.router.calls.filter((call) => call.url.startsWith(PATHS.assemblyStatus)).length >= 1, true);
  page.dispose();

  // The change-shaped notice: the assembly layer reports "not re-read", and the
  // delivery layer reports the unconfirmed outcome rather than being stuck at
  // "waiting" forever.
  const change = assemblyNoticeFixture({
    kind: 'prompt-change',
    assembly: { state: 'not-read', assembled: true, digest: 'deadbeef', length: 8, expectedDigest: 'cafebabe' },
    delivery: { state: 'unconfirmed', at: null, seq: null, surfaceOp: null, textMatched: null },
    expected: { length: 8, layer: 'user', action: 'replace' },
  });
  const changed = makeOpenPage({
    useSessions: sessionsHook(SESSIONS_STATE),
    responses: defaultResponses({
      [PATHS.assemblyStatus]: {
        payload: assemblyFixture({ session: 's2', record: assemblyRecordFixture({ notice: change }) }),
      },
    }),
  });
  const changeTree = await openTab(changed, 'advanced');
  assert.equal(oneBy(changeTree, 'data-region', 'assembly-status').props['data-notice-kind'], 'prompt-change');
  assert.ok(
    hasText(oneBy(changeTree, 'data-assembly-layer', 'not-read'), page.zh.assemblyChangeNotRead),
    'the assembly layer names the failure to re-read',
  );
  assert.ok(
    hasText(oneBy(changeTree, 'data-delivery-layer', 'unconfirmed'), page.zh.assemblyDeliveryUnconfirmed),
    'the delivery layer says what it could not confirm',
  );
});

test('client: the assembly-status switch sends one PUT and follows the host answer', async () => {
  // The stub behaves like the host: the switch it answers a read with is the one
  // the last write stored, so a page that re-reads after the write sees the new
  // value rather than flipping back.
  let stored = true;
  const responses = defaultResponses({
    [PATHS.assemblyStatus]: (url, init) => {
      if (init && init.method === 'PUT') {
        stored = JSON.parse(init.body).enabled;
        return { payload: assemblyFixture({ enabled: stored, session: 's2' }) };
      }
      return { payload: assemblyFixture({ enabled: stored, session: 's2', record: assemblyRecordFixture() }) };
    },
  });
  const page = makeOpenPage({ useSessions: sessionsHook(SESSIONS_STATE), responses });
  let tree = await openTab(page, 'advanced');
  assert.notEqual(oneBy(tree, 'data-assembly-switch-state', 'on'), undefined);
  clickButton(tree, { 'data-action': 'assembly-toggle' });
  await settle();
  tree = await page.flush();
  const writes = writeCalls(page).filter((call) => call.url.split('?')[0] === PATHS.assemblyStatus);
  assert.equal(writes.length, 1, 'exactly one write');
  assert.deepEqual(JSON.parse(writes[0].init.body), { enabled: false });
  assert.notEqual(oneBy(tree, 'data-assembly-switch-state', 'off'), undefined);
  assert.ok(hasText(tree, page.zh.assemblyDisabledNow), 'the page repeats the host\'s answer');
});

test('client: the assembly switch keeps its in-flight and failed states in 「高级」 (g-065)', async () => {
  // The move must not have cost the switch its other two states: the label it
  // shows while the PUT is in flight, and the line it shows when the PUT fails.
  // Both are read off the new location, and both would have gone missing if the
  // block had been copied into the chunk with a second, drifting state.
  const responses = defaultResponses();
  const inFlight = makeOpenPage({ useSessions: sessionsHook(SESSIONS_STATE), responses });
  let tree = await openTab(inFlight, 'advanced');
  const realFetch = inFlight.loaded.sandbox.fetch;
  inFlight.loaded.sandbox.fetch = (url, init) => {
    if (String(url).split('?')[0] === PATHS.assemblyStatus && init && init.method === 'PUT') {
      return new Promise(() => {});
    }
    return realFetch(url, init);
  };
  clickButton(tree, { 'data-action': 'assembly-toggle' });
  tree = inFlight.draw();
  assert.equal(
    oneBy(tree, 'data-region', 'assembly-status').props['data-assembly-switch'],
    'saving',
    'the block reports the request as in flight',
  );
  const pendingButton = findOne(tree, (node) => node.props && node.props['data-action'] === 'assembly-toggle');
  assert.equal(pendingButton.props.children, inFlight.zh.assemblySaving, 'and the button says 「正在切换…」');
  assert.equal(pendingButton.props.disabled, true, 'a second click cannot race the first');
  inFlight.dispose();

  const failed = makeOpenPage({
    useSessions: sessionsHook(SESSIONS_STATE),
    responses: defaultResponses({
      [PATHS.assemblyStatus]: (url, init) =>
        init && init.method === 'PUT'
          ? { status: 500, payload: { code: 'unreadable', message: 'boom' } }
          : { payload: assemblyFixture({ session: 's2' }) },
    }),
  });
  let failedTree = await openTab(failed, 'advanced');
  clickButton(failedTree, { 'data-action': 'assembly-toggle' });
  await settle();
  failedTree = await failed.flush();
  const warning = oneBy(failedTree, 'data-warning', 'assembly-switch-failed');
  assert.ok(hasText(warning, failed.zh.assemblySaveFailed), 'the failure line is the same sentence, in the new tab');
  assert.notEqual(
    oneBy(failedTree, 'data-assembly-switch-state', 'on'),
    undefined,
    'a failed write never flips the switch: the host answer still stands',
  );
  failed.dispose();
});
// #endregion

// #region g-062 (Revision 46) — the shell-overlay toaster

/** A `Storage`-shaped double, so a case can preset the toaster's cursor. */
function makeStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => {
      map.set(key, String(value));
    },
    removeItem: (key) => {
      map.delete(key);
    },
    entries: () => [...map.entries()],
  };
}

/**
 * The incremental `?since=` answer, as the Host serializes it (CONTRACT.md §21.6).
 * @param over - field overrides (`notifications` included).
 * @returns the payload.
 */
function assemblyFeedFixture(over = {}) {
  return {
    ok: true,
    enabled: true,
    session: null,
    record: null,
    counts: {
      sessions: 0,
      notices: 0,
      droppedNotices: 0,
      writes: 0,
      rejectedProbes: 0,
      noticeSeq: 0,
      history: 0,
      bootId: 'boot-a',
    },
    notifications: { bootId: 'boot-a', cursor: 0, stale: false, notices: [] },
    basis: {
      assembly: 'plugin-return',
      delivery: 'surface-system-message',
      httpObservable: false,
      outerRewritePossible: true,
      postWaterfallCollapse: true,
    },
    ...over,
  };
}

/** Every element the toaster drew through the official Toast primitive. */
function toastNodes(tree) {
  return collect(tree, (node) => node.props && node.props['data-toast'] !== undefined);
}

/**
 * Render the `shell.overlay` entry the way the shell would: its own component,
 * its own props, its own effects. The settings page is not involved.
 * @param page - the page harness from {@link makePage}.
 * @param props - extra owner props (`useSessionStatus`, `activity`).
 * @returns `{props, draw, flush}` for the registered toaster.
 */
function makeToaster(page, props = {}) {
  const registration = page.mounted.registrations.find((entry) => entry.options.name === 'shell.overlay' && entry.options.id === 'prompt-setting-toast');
  assert.notEqual(registration, undefined, 'the toaster entry is registered');
  const bound = {
    t: (key) => dict(page.mounted.dictionaries, NS, key, page.language),
    activity: null,
    ...props,
  };
  const component = registration.component;
  const render = () => page.loaded.runtime.render(component, bound);
  return {
    registration,
    props: bound,
    draw: () => expandTree(render().tree),
    flush: async () => {
      // The registered entry is a wrapper: the interval lives in the child it
      // renders, so the tree has to be walked once before its effects exist.
      expandTree(render().tree);
      const pending = page.loaded.runtime.takeEffects();
      for (const effect of pending) effect();
      await settle();
      return expandTree(render().tree);
    },
  };
}

test('client: the toaster cursor decides what is new — no replay, no repeat, no crossing a restart', async () => {
  const page = makePage({ primitives: 'ok', withToast: true, responses: defaultResponses() });
  const policy = page.loaded.module.__internals.assemblyNotice;
  assert.equal(policy.HAS_TOAST, true, 'the Toast probe is separate from the renderer probe');
  assert.equal(page.loaded.module.__internals.assemblyNotice.planToasts !== undefined, true);
  const notice = (seq) => ({ ...assemblyNoticeFixture(), seq, id: `n${seq}` });
  const feed = (over = {}) => ({
    bootId: 'boot-a',
    cursor: 3,
    stale: false,
    notices: [{ session: 's1', notice: notice(3) }],
    ...over,
  });

  // The policy runs in the plugin's own `vm` realm, so every assertion below
  // reads fields or copies through `Array.from`: a cross-realm object is never
  // deep-equal to a literal, however identical its contents.
  const shape = (result) => [result.bootId, result.cursor, result.toasts.length];
  const ids = (result) => Array.from(result.toasts, (entry) => [entry.session, entry.notice.id]);

  // 1. First connection: adopt the cursor and replay nothing. A fresh tab must
  //    not toast the history that a page already showed before it.
  assert.deepEqual(
    shape(policy.planToasts({ state: { bootId: null, cursor: null }, payload: { enabled: true, notifications: feed() } })),
    ['boot-a', 3, 0],
  );
  // 2. A notice above the cursor is new, and it names its conversation.
  const fresh = policy.planToasts({
    state: { bootId: 'boot-a', cursor: 2 },
    payload: { enabled: true, notifications: feed() },
  });
  assert.deepEqual(ids(fresh), [['s1', 'n3']]);
  assert.equal(fresh.cursor, 3);
  // 3. The same answer against the cursor it returned is not new again — the
  //    client's own half of "同一事实不得弹两次".
  assert.equal(
    policy.planToasts({
      state: { bootId: fresh.bootId, cursor: fresh.cursor },
      payload: { enabled: true, notifications: feed() },
    }).toasts.length,
    0,
  );
  // 4. Another mount: the numbers mean something else, so nothing is shown and
  //    the cursor is re-anchored instead of compared.
  assert.deepEqual(
    shape(
      policy.planToasts({
        state: { bootId: 'boot-a', cursor: 2 },
        payload: { enabled: true, notifications: feed({ bootId: 'boot-b', notices: [{ session: 's2', notice: notice(1) }] }) },
      }),
    ),
    ['boot-b', 3, 0],
  );
  // 5. Switch off: advance without showing, so switching back on releases no
  //    backlog ("关闭后不产生新提示"), and say so — the toaster drops what it has
  //    already queued (review C5).
  const off = policy.planToasts({ state: { bootId: 'boot-a', cursor: 2 }, payload: { enabled: false, notifications: feed() } });
  assert.deepEqual(shape(off), ['boot-a', 3, 0]);
  assert.equal(off.muted, true);
  assert.equal(fresh.muted, false, 'a shown notice is not a muted answer');
  // 6. No feed at all (an older Host, or a failed read): change nothing — the
  //    settings-page block is still the answer.
  assert.deepEqual(
    shape(policy.planToasts({ state: { bootId: 'boot-a', cursor: 2 }, payload: { enabled: true } })),
    ['boot-a', 2, 0],
  );
  // 7. More news than fits one screen keeps the newest, oldest last.
  const backlog = policy.planToasts({
    state: { bootId: 'boot-a', cursor: 0 },
    payload: {
      enabled: true,
      notifications: feed({ cursor: 5, notices: [1, 2, 3, 4, 5].map((seq) => ({ session: 's1', notice: notice(seq) })) }),
    },
    limit: 2,
  });
  assert.deepEqual(Array.from(backlog.toasts, (entry) => entry.notice.id), ['n4', 'n5']);
  assert.equal(backlog.cursor, 5);

  // The cursor round-trips, and anything unreadable means "start from now".
  assert.deepEqual(shape({ bootId: null, cursor: null, toasts: [] }), [null, null, 0]);
  const roundTrip = policy.parseToastCursor(policy.serializeToastCursor({ bootId: 'boot-a', cursor: 7 }));
  assert.deepEqual([roundTrip.bootId, roundTrip.cursor], ['boot-a', 7]);
  const broken = policy.parseToastCursor('{ not json');
  assert.deepEqual([broken.bootId, broken.cursor], [null, null]);
  const future = policy.parseToastCursor(JSON.stringify({ v: 99, bootId: 'x', cursor: 3 }));
  assert.deepEqual([future.bootId, future.cursor], [null, null]);
  const absent = policy.parseToastCursor(null);
  assert.deepEqual([absent.bootId, absent.cursor], [null, null]);
});

test('client: a clearing reaches the toast too — the empty prompt-change is not dropped on the way', async () => {
  // Revision 48: the preset unapply that restores「there was none」now produces a
  // `prompt-change` notice whose expected text is empty (`action: 'hide'`). The
  // host half is pinned in `test/route.test.mjs`; what this case adds is that the
  // client's own path — feed → cursor → toast — carries that shape without
  // special-casing it away.
  const page = makePage({ primitives: 'ok', withToast: true, responses: defaultResponses() });
  const policy = page.loaded.module.__internals.assemblyNotice;
  const clearing = {
    ...assemblyNoticeFixture({
      id: 'clear-1',
      kind: 'prompt-change',
      configured: false,
      assembly: { state: 'read', assembled: false, digest: 'empty', length: 0, expectedDigest: 'empty' },
      delivery: { state: 'delivered', at: 1700000000200, seq: 13, surfaceOp: 'replace', textMatched: null },
      expected: { length: 0, layer: 'workspace', action: 'hide' },
    }),
    seq: 4,
  };
  const feed = {
    bootId: 'boot-a',
    cursor: 4,
    stale: false,
    notices: [{ session: 's1', notice: clearing }],
  };
  const plan = policy.planToasts({
    state: { bootId: 'boot-a', cursor: 3 },
    payload: { enabled: true, notifications: feed },
  });
  assert.equal(plan.toasts.length, 1, 'a clearing is a new fact like any other');
  assert.equal(plan.toasts[0].notice.kind, 'prompt-change');
  const t = (key) => (page.zh[key] === undefined ? key : page.zh[key]);
  const text = policy.composeToast(t, plan.toasts[0].notice);
  assert.ok(text.includes(page.zh.assemblyToastChange), 'the key node is the change, not the first assembly');
  assert.ok(text.includes(page.zh.assemblyChangeRead), 'the assembly layer reports the empty text as read');
  assert.equal(text.includes('undefined'), false, 'and nothing is rendered from a missing field');
});

test('client: the toast names the key node and both layers, in the language the host uses', async () => {
  const page = makePage({ primitives: 'ok', withToast: true, responses: defaultResponses() });
  const policy = page.loaded.module.__internals.assemblyNotice;
  const t = (key) => (page.zh[key] === undefined ? key : page.zh[key]);
  const text = policy.composeToast(t, assemblyNoticeFixture());
  assert.ok(text.includes(page.zh.assemblyToastFirst), 'the key node is named');
  assert.ok(text.includes(page.zh.assemblyLayerAssembly) && text.includes(page.zh.assemblyFirstAssembled));
  assert.ok(
    text.includes(page.zh.assemblyLayerDelivery) &&
      text.includes(fillText(page.zh.assemblyDeliveryDelivered, { op: page.zh.assemblyOpAppend })),
    'both layers, each with its own verdict',
  );
  const change = policy.composeToast(
    t,
    assemblyNoticeFixture({
      kind: 'prompt-change',
      assembly: { state: 'not-read', assembled: true, digest: 'deadbeef', length: 8, expectedDigest: 'cafebabe' },
      delivery: { state: 'unconfirmed', at: null, seq: null, surfaceOp: null, textMatched: null },
    }),
  );
  assert.ok(change.includes(page.zh.assemblyToastChange));
  assert.ok(change.includes(page.zh.assemblyChangeNotRead), 'a change that was not re-read says so');
  assert.ok(change.includes(page.zh.assemblyDeliveryUnconfirmed), 'and an unproven delivery is not dressed up as one');
  const committedBasis = policy.composeToast(
    t,
    assemblyNoticeFixture({
      delivery: { state: 'delivered', basis: 'committed', at: 1, seq: 12, surfaceOp: null, textMatched: true },
    }),
  );
  assert.ok(
    committedBasis.includes(page.zh.assemblyDeliveryBasisCommitted),
    'an unchanged step delivered from committed text says so (0.2.3 basis)',
  );

  // The English dictionary carries the same two key-node headings (判据 8: the
  // surface follows the DSH language, it is not zh-only copy).
  const english = makePage({ primitives: 'ok', withToast: true, responses: defaultResponses(), language: 'en' });
  const en = english.text;
  const enText = english.loaded.module.__internals.assemblyNotice.composeToast(
    (key) => (en[key] === undefined ? key : en[key]),
    assemblyNoticeFixture(),
  );
  assert.ok(enText.includes(en.assemblyToastFirst));
  assert.ok(enText.includes(en.assemblyFirstAssembled));
  assert.notEqual(en.assemblyToastFirst, page.zh.assemblyToastFirst, 'the two dictionaries really differ');
});

test('client: the toaster shows one notice at a time, keeps the cursor, and only ever reads', async () => {
  const listeners = {};
  const doc = {
    visibilityState: 'visible',
    addEventListener: (name, handler) => {
      listeners[name] = handler;
    },
    removeEventListener: (name) => {
      delete listeners[name];
    },
  };
  const notices = [
    { session: 's1', notice: { ...assemblyNoticeFixture({ kind: 'first-assembly' }), seq: 2, id: 'n2' } },
    {
      session: 's1',
      notice: {
        ...assemblyNoticeFixture({
          kind: 'prompt-change',
          assembly: { state: 'read', assembled: true, digest: 'deadbeef', length: 8, expectedDigest: 'cafebabe' },
        }),
        seq: 3,
        id: 'n3',
      },
    },
  ];
  const responses = defaultResponses({
    [PATHS.assemblyStatus]: (url) => {
      const since = /since=(\d+)/.exec(url);
      const from = since === null ? 1 : Number(since[1]);
      return {
        payload: assemblyFeedFixture({
          notifications: {
            bootId: 'boot-a',
            cursor: 3,
            stale: false,
            notices: from >= 3 ? [] : notices,
          },
        }),
      };
    },
  });
  const page = makePage({ primitives: 'ok', withToast: true, responses, document: doc });
  page.loaded.sandbox.sessionStorage = makeStorage({
    'dsh-prompt-setting:assembly-toast-cursor': JSON.stringify({ v: 1, bootId: 'boot-a', cursor: 1 }),
  });
  const toaster = makeToaster(page);
  let tree = await toaster.flush();
  assert.deepEqual(
    urlsFor(page, PATHS.assemblyStatus),
    [`${PATHS.assemblyStatus}?since=1`],
    'the toaster asks from the cursor it kept, with no session to name',
  );
  const shown = toastNodes(tree);
  assert.equal(shown.length, 1, 'one toast at a time, not a stack');
  assert.equal(shown[0].props['data-toast-key'], 'assembly-toast-n2', 'the key is the notice, so a repeat re-mounts');
  assert.equal(shown[0].props['data-toast-hold'], '7000');
  assert.ok(String(shown[0].props['data-toast']).includes(page.zh.assemblyToastFirst));
  assert.ok(String(shown[0].props['data-toast']).includes(page.zh.assemblyFirstAssembled));
  assert.equal(
    page.loaded.sandbox.sessionStorage.getItem('dsh-prompt-setting:assembly-toast-cursor'),
    JSON.stringify({ v: 1, bootId: 'boot-a', cursor: 3 }),
    'the cursor is kept, so a reload cannot replay what was already shown',
  );
  assert.deepEqual(writeCalls(page), [], 'the toaster is an observer: it writes nothing');

  // The primitive reports done ⇒ that notice is over and the queue advances.
  shown[0].props.onClick();
  tree = toaster.draw();
  const second = toastNodes(tree);
  assert.equal(second.length, 1);
  assert.equal(second[0].props['data-toast-key'], 'assembly-toast-n3');
  assert.ok(String(second[0].props['data-toast']).includes(page.zh.assemblyToastChange));

  // The next flush inside the throttle window is not a second read; a tab that
  // comes back is — and it carries the cursor this tab kept, so the notices
  // already handed out are not handed out again.
  tree = await toaster.flush();
  assert.equal(toastNodes(tree)[0].props['data-toast-key'], 'assembly-toast-n3', 'the queue is unchanged');
  assert.equal(urlsFor(page, PATHS.assemblyStatus).length, 1, 'the burst stays one read');
  listeners.visibilitychange();
  await settle();
  assert.deepEqual(
    urlsFor(page, PATHS.assemblyStatus).slice(-1),
    [`${PATHS.assemblyStatus}?since=3`],
    'the forced read carries the cursor this tab kept',
  );
  assert.equal(
    toastNodes(toaster.draw())[0].props['data-toast-key'],
    'assembly-toast-n3',
    'and it does not revive a finished notice',
  );

  second[0].props.onClick();
  assert.deepEqual(toastNodes(toaster.draw()), [], 'and the queue really drains');
});

test('client: the toaster reads on mount, throttles a status burst, and re-reads when the tab returns', async () => {
  const listeners = {};
  const doc = {
    visibilityState: 'visible',
    addEventListener: (name, handler) => {
      listeners[name] = handler;
    },
    removeEventListener: (name) => {
      delete listeners[name];
    },
  };
  const responses = defaultResponses({ [PATHS.assemblyStatus]: () => ({ payload: assemblyFeedFixture() }) });
  const page = makePage({ primitives: 'ok', withToast: true, responses, document: doc });
  page.loaded.sandbox.sessionStorage = makeStorage({
    'dsh-prompt-setting:assembly-toast-cursor': JSON.stringify({ v: 1, bootId: 'boot-a', cursor: 2 }),
  });
  const toaster = makeToaster(page);
  await toaster.flush();
  const reads = () => urlsFor(page, PATHS.assemblyStatus);
  assert.equal(reads().length, 1, 'the mount reads once');
  assert.equal(reads()[0], `${PATHS.assemblyStatus}?since=2`);

  // A session-status change re-runs the effect, but a burst inside the throttle
  // window is one read, not one request per step.
  toaster.props.activity = { s1: { running: true } };
  await toaster.flush();
  assert.equal(reads().length, 1, 'the burst is throttled to the mount read');
  assert.equal(typeof listeners.visibilitychange, 'function', 'the tab is watched');

  // A hidden tab does not read (its timers are throttled anyway); coming back
  // reads immediately — that is what "you see it when you return" means.
  doc.visibilityState = 'hidden';
  listeners.visibilitychange();
  await settle();
  assert.equal(reads().length, 1, 'nothing is read while hidden');
  doc.visibilityState = 'visible';
  listeners.visibilitychange();
  await settle();
  assert.equal(reads().length, 2, 'returning to the tab reads at once');
  page.dispose();
});

test('client: without the Toast primitive nothing is registered, and the page says so', async () => {
  const old = makePage({ primitives: 'ok', responses: defaultResponses(), useSessions: sessionsHook(SESSIONS_STATE) });
  assert.equal(
    old.mounted.registrations.filter((entry) => entry.options.name === 'shell.overlay' && entry.options.id === 'prompt-setting-toast').length,
    0,
    'a Host without Toast gets no overlay entry at all',
  );
  const oldTree = await openTab(old, 'advanced');
  assert.ok(
    hasText(oneBy(oldTree, 'data-assembly-note', 'no-toast'), old.zh.assemblyToastUnavailable),
    'and the page states the degradation instead of promising a toast',
  );
  assert.equal(
    oneBy(oldTree, 'data-region', 'assembly-status').props['data-assembly-toast-seat'],
    'absent',
    'review C4: the seat names the reason',
  );
  assert.notEqual(oneBy(oldTree, 'data-region', 'assembly-status'), undefined, 'the block itself is untouched');

  const modern = makePage({
    primitives: 'ok',
    withToast: true,
    responses: defaultResponses(),
    useSessions: sessionsHook(SESSIONS_STATE),
  });
  const overlay = modern.mounted.registrations.find((entry) => entry.options.name === 'shell.overlay' && entry.options.id === 'prompt-setting-toast');
  assert.notEqual(overlay, undefined);
  assert.equal(overlay.options.id, 'prompt-setting-toast');
  assert.equal(overlay.options.order, 60, 'it is added beside the shipped entries, never over them');
  assert.equal(typeof overlay.component, 'function');
  // The settings page keeps its detail block and its switch (判据 7), and since
  // g-065 that block lives in 「高级」.
  const modernTree = await openTab(modern, 'advanced');
  assert.equal(oneBy(modernTree, 'data-region', 'assembly-status') !== undefined, true);
  assert.equal(
    oneBy(modernTree, 'data-region', 'assembly-status').props['data-assembly-toast-seat'],
    'ready',
    'the seat says the overlay really exists',
  );
  assert.equal(collect(modernTree, (node) => node.props && node.props['data-assembly-note'] === 'no-toast').length, 0);
  assert.equal(oneBy(modernTree, 'data-action', 'assembly-toggle') !== undefined, true);
});

test('client: a Host with the primitive but no shell.overlay slot is not silently toasterless (review C4)', async () => {
  // The case a capability probe cannot see: `Toast` exists, the slot does not.
  // Nothing is registered, so nothing can ever be toasted — and the page has to
  // say so, because "no toast" and "not working" look identical otherwise.
  const page = makePage({
    primitives: 'ok',
    withToast: true,
    declaredSlots: ['settings.section'],
    responses: defaultResponses(),
    useSessions: sessionsHook(SESSIONS_STATE),
  });
  assert.equal(page.loaded.module.__internals.assemblyNotice.HAS_TOAST, true, 'the capability probe says yes');
  assert.equal(
    page.mounted.registrations.filter((entry) => entry.options.name === 'shell.overlay' && entry.options.id === 'prompt-setting-toast').length,
    0,
    'the slot was never declared, so no entry exists',
  );
  assert.equal(
    page.loaded.module.__internals.assemblyNotice.overlaySeat(),
    'pending',
    'the seat is the fact the page reads',
  );
  const tree = await openTab(page, 'advanced');
  const block = oneBy(tree, 'data-region', 'assembly-status');
  assert.equal(block.props['data-assembly-toast-seat'], 'pending');
  assert.ok(
    hasText(oneBy(tree, 'data-assembly-note', 'no-toast'), page.zh.assemblyToastSlotMissing),
    'and it names the real reason, not the capability probe',
  );
  // The block still works: the detail and the switch are the fallback surface.
  assert.equal(oneBy(tree, 'data-action', 'assembly-toggle') !== undefined, true);
});

test('client: turning the switch off empties the queue instead of playing it out (review C5)', async () => {
  let enabled = true;
  const notices = [{ session: 's1', notice: { ...assemblyNoticeFixture(), seq: 2, id: 'n2' } }];
  const listeners = {};
  const doc = {
    visibilityState: 'visible',
    addEventListener: (name, handler) => {
      listeners[name] = handler;
    },
    removeEventListener: (name) => {
      delete listeners[name];
    },
  };
  const responses = defaultResponses({
    [PATHS.assemblyStatus]: (url) => {
      const since = /since=(\d+)/.exec(url);
      const from = since === null ? 1 : Number(since[1]);
      return {
        payload: assemblyFeedFixture({
          enabled,
          notifications: { bootId: 'boot-a', cursor: 2, stale: false, notices: from >= 2 ? [] : notices },
        }),
      };
    },
  });
  const page = makePage({ primitives: 'ok', withToast: true, responses, document: doc });
  page.loaded.sandbox.sessionStorage = makeStorage({
    'dsh-prompt-setting:assembly-toast-cursor': JSON.stringify({ v: 1, bootId: 'boot-a', cursor: 1 }),
  });
  const toaster = makeToaster(page);
  const tree = await toaster.flush();
  assert.equal(toastNodes(tree).length, 1, 'the notice is queued');
  // Off while it is still on screen: the next read mutes the toaster and drops
  // the queue — "off" is a statement about now, not about the next drain.
  enabled = false;
  listeners.visibilitychange();
  await settle();
  assert.deepEqual(toastNodes(toaster.draw()), [], 'off means silent now');
  assert.equal(
    page.loaded.sandbox.sessionStorage.getItem('dsh-prompt-setting:assembly-toast-cursor'),
    JSON.stringify({ v: 1, bootId: 'boot-a', cursor: 2 }),
    'the cursor still advances, so switching back on releases no backlog',
  );
});

test('client: the shell session-status hook is the toaster\'s primary trigger (review C3b, causality pinned by R5)', async () => {
  let now = 1000000;
  let statuses = { s1: { running: false } };
  let selectorCalls = 0;
  const hook = (selector) => {
    selectorCalls += 1;
    return selector(statuses);
  };
  const responses = defaultResponses({ [PATHS.assemblyStatus]: () => ({ payload: assemblyFeedFixture() }) });
  // Review R5: this case asks the harness to honour the dependency array. The
  // default double re-runs **every** effect on every render, which cannot tell
  // "the status change drove this read" from "this render did" — with that
  // default, deleting `[props.activity]` from the toaster left this case green.
  // With deps enforced, both halves below fail when the array goes away: an
  // unchanged map must not read (it does, so the count assertion fails), and a
  // changed map must (it does not, so that one fails too).
  const page = makePage({ primitives: 'ok', withToast: true, responses, enforceEffectDeps: true });
  // A controllable clock: the burst throttle is real time, and a case must not
  // wait 3 s to observe the event-driven path.
  page.loaded.sandbox.Date = class extends Date {
    static now() {
      return now;
    }
  };
  page.loaded.sandbox.sessionStorage = makeStorage({
    'dsh-prompt-setting:assembly-toast-cursor': JSON.stringify({ v: 1, bootId: 'boot-a', cursor: 2 }),
  });
  // The fallback timer is silenced on purpose. This case is about the **event**
  // path, and the harness floors every sandbox delay to 5 ms (g-032), so the
  // 20 s fallback would otherwise fire inside a `settle()` and blur the cause —
  // which is exactly the confusion R5 is about. `pull` on mount and on a
  // dependency change does not go through a timer, so nothing else is lost.
  page.loaded.sandbox.setTimeout = () => 0;
  page.loaded.sandbox.clearTimeout = () => {};
  const toaster = makeToaster(page, { useSessionStatus: hook });
  await toaster.flush();
  const reads = () => urlsFor(page, PATHS.assemblyStatus);
  assert.equal(selectorCalls > 0, true, 'the entry subscribes to the shell hook (the C3b path)');
  assert.equal(reads().length, 1, 'and reads once on mount');
  // Same status map, five seconds of clock, no timer: the effect must not re-run,
  // so there is nothing that could read. This is the assertion that fails when
  // the toaster's dependency array is deleted.
  now += 5000;
  await toaster.flush();
  assert.equal(reads().length, 1, 'an unchanged status map is not a reason to read (R5)');
  // A new status map means a step ended somewhere; past the 3 s throttle that is
  // a read. The change is the cause, not the render.
  statuses = { s1: { running: true } };
  now += 5000;
  await toaster.flush();
  assert.equal(reads().length, 2, 'the status change — and nothing else — drove the read');
  assert.equal(selectorCalls >= 2, true);
});

test('client: a Host that declares the slot and refuses the registration says exactly that (review R1)', async () => {
  const page = makePage({
    primitives: 'ok',
    withToast: true,
    refusedSlots: ['shell.overlay'],
    responses: defaultResponses(),
    useSessions: sessionsHook(SESSIONS_STATE),
  });
  assert.equal(
    page.mounted.registrations.filter((entry) => entry.options.name === 'shell.overlay' && entry.options.id === 'prompt-setting-toast').length,
    0,
    'the registration was refused, so no entry exists',
  );
  assert.equal(page.loaded.module.__internals.assemblyNotice.overlaySeat(), 'failed');
  const tree = await openTab(page, 'advanced');
  assert.equal(oneBy(tree, 'data-region', 'assembly-status').props['data-assembly-toast-seat'], 'failed');
  const note = oneBy(tree, 'data-assembly-note', 'no-toast');
  assert.ok(
    hasText(note, page.zh.assemblyToastRefused),
    'the reason is the real one: the slot exists and the entry was refused',
  );
  assert.equal(
    hasText(note, page.zh.assemblyToastSlotMissing),
    false,
    'not "the slot is missing" — this host declared it',
  );
  assert.equal(hasText(note, page.zh.assemblyToastUnavailable), false, 'and not "the primitive is missing" either');
  // Three seats, three sentences: the mapping is not a two-way switch with a
  // catch-all, which is exactly what review R1 caught.
  assert.notEqual(page.zh.assemblyToastRefused, page.zh.assemblyToastSlotMissing);
  assert.notEqual(page.zh.assemblyToastRefused, page.zh.assemblyToastUnavailable);
  assert.notEqual(page.zh.assemblyToastSlotMissing, page.zh.assemblyToastUnavailable);
  const english = makePage({ primitives: 'ok', withToast: true, responses: defaultResponses(), language: 'en' });
  assert.notEqual(english.text.assemblyToastRefused, english.text.assemblyToastSlotMissing);
  assert.notEqual(english.text.assemblyToastRefused, english.text.assemblyToastUnavailable);
});

// ---------------------------------------------------------------------------
// g-062 fix round — the primitives probe's interop shapes
//
// The real machine reported what looked like a contradiction: `Render branch:
// fallback` **with no** "why primitives is unavailable" line. That pair is
// consistent with several different worlds, and the fix round's whole demand is
// that the page stop leaving them to inference. These cases pin the three
// shapes the brief names (require throws / a flat namespace / `{default: ns}`)
// plus the two "resolved but useless" answers, and they pin the boundary the
// lead set: the **toast** decision may unwrap, the **renderer** decision must
// not move.
// ---------------------------------------------------------------------------

test('client: a flat primitives namespace is used as-is, and the diagnosis says so (fix round)', async () => {
  const page = makePage({
    primitives: 'ok',
    withToast: true,
    primitivesShape: 'flat',
    responses: defaultResponses(),
  });
  const notice = page.loaded.module.__internals.assemblyNotice;
  assert.equal(notice.toastNamespace(), 'module', 'the namespace itself is the one the decision used');
  assert.equal(page.mounted.registrations.filter((entry) => entry.options.name === 'shell.overlay' && entry.options.id === 'prompt-setting-toast').length, 1);
  const probe = notice.primitivesProbe();
  assert.equal(probe.toastSource, 'module');
  assert.equal(probe.renderer, 'primitives', 'a flat namespace with Button keeps the primitives renderer');

  // The self-check lives in the full status block, which g-015 moved into
  // 「高级」 — the one tab that is about the page itself.
  const tree = await openAdvanced(page);
  const info = oneBy(tree, 'data-region', 'renderer-info');
  assert.ok(hasText(info, page.text.rendererPrimitives), 'the renderer branch is untouched by the fix');
  // g-063 wrap-up: the always-on probe rows are gone; the toast row and the
  // branch line are what the block still reports.
  assert.equal(
    collect(info, (node) => node.props && node.props['data-primitives-detail'] !== undefined).length,
    0,
    'the removed probe-detail row is not rendered',
  );
  assert.equal(
    collect(info, (node) => node.props && node.props['data-primitives-members'] !== undefined).length,
    0,
    'the removed key-typeof row is not rendered',
  );
  assert.equal(oneBy(info, 'data-primitives-toast-source', 'module').props['data-primitives-toast-source'], 'module');
  assert.ok(
    hasText(oneBy(info, 'data-primitives-toast-source', 'module'), page.text.toastNamespaceModule),
    'the line names the namespace the toast decision used',
  );
});

test('client: an ESM/CJS wrapper is unwrapped for the toast, and only for the toast (fix round)', async () => {
  // The brief's hypothesis, made real: every named export sits one `.default`
  // down. `Button` is **still** reachable on the flat value, so the renderer
  // probe is satisfied either way — which is what makes this the shape that
  // could previously hide a Toast behind a passing renderer.
  const page = makePage({
    primitives: 'ok',
    withToast: true,
    primitivesShape: 'default',
    responses: defaultResponses(),
  });
  const probe = page.loaded.module.__internals.assemblyNotice.primitivesProbe();
  assert.equal(page.loaded.module.__internals.assemblyNotice.HAS_TOAST, true);
  assert.equal(page.loaded.module.__internals.assemblyNotice.toastNamespace(), 'default');
  assert.equal(
    page.mounted.registrations.filter((entry) => entry.options.name === 'shell.overlay' && entry.options.id === 'prompt-setting-toast').length,
    1,
    'the toaster is registered on the strength of the unwrapped namespace',
  );

  const tree = await openAdvanced(page);
  const info = oneBy(tree, 'data-region', 'renderer-info');
  // The boundary: the raw module has no `Button`, so the page's own renderer
  // stays exactly where it was before this fix.
  assert.ok(hasText(info, page.text.rendererFallback), 'the renderer branch did not move');
  assert.equal(
    oneBy(info, 'data-primitives-toast-source', 'default').props['data-primitives-toast-source'],
    'default',
  );
  assert.equal(probe.toastSource, 'default', 'the decision behind that row really used the unwrapped namespace');
});

test('client: a resolved-but-empty primitives answer says so instead of looking like a flat one (fix round)', async () => {
  for (const shape of ['empty-object', 'undefined']) {
    const page = makePage({ primitives: 'ok', primitivesShape: shape, responses: defaultResponses() });
    assert.equal(
      page.mounted.registrations.filter((entry) => entry.options.name === 'shell.overlay' && entry.options.id === 'prompt-setting-toast').length,
      0,
      `${shape}: nothing drawable, so nothing is registered`,
    );
    const tree = await openAdvanced(page);
    const info = oneBy(tree, 'data-region', 'renderer-info');
    assert.ok(hasText(info, page.text.rendererFallback), `${shape}: the renderer falls back`);
    assert.equal(
      oneBy(info, 'data-primitives-toast-source', 'none').props['data-primitives-toast-source'],
      'none',
      `${shape}: the toast namespace is named as absent`,
    );
    assert.equal(
      collect(info, (node) => node.props && node.props['data-primitives-detail'] !== undefined).length,
      0,
      `${shape}: and the removed probe-detail row is gone`,
    );
  }
});

test('client: a throwing require is reported with its own message, and the old failure line survives (fix round)', async () => {
  const page = makePage({ responses: defaultResponses() });
  assert.equal(page.loaded.module.__internals.assemblyNotice.toastNamespace(), 'none');
  const tree = await openAdvanced(page);
  const info = oneBy(tree, 'data-region', 'renderer-info');
  // The line g-015 added is still there — it is the "a degradation must say why"
  // carrier, and the g-063 wrap-up kept it while removing the always-on rows.
  assert.equal(oneBy(info, 'data-primitives-failure', 'true').props['data-primitives-failure'], 'true');
  assert.ok(hasText(info, 'Cannot find module'), 'the reason is still printed');
  assert.equal(
    collect(info, (node) => node.props && node.props['data-primitives-detail'] !== undefined).length,
    0,
    'the removed probe-detail row no longer repeats it — the failure line is the only carrier now',
  );
  assert.equal(oneBy(info, 'data-primitives-toast-source', 'none').props['data-primitives-toast-source'], 'none');
});

// g-063 wrap-up: the "three probe shapes get three different diagnosis lines"
// case lived here. It existed to prove the two **always-on** diagnostic rows
// (plus the toast-namespace row) told three worlds apart. Those rows were removed
// on the lead's request once they had located the `forwardRef` defect, and the
// toast-namespace row's three values are still asserted one by one in the three
// cases above.
// #endregion

// ---------------------------------------------------------------------------
// g-063 — the probe has to recognise the atoms' **real** shape
//
// The Host ships `Button` / `Input` as `React.forwardRef(...)` products, whose
// `typeof` is `'object'`. A probe keyed on `typeof === 'function'` therefore
// read a fully-stocked Host as empty and pinned this page to the hand-built
// renderer for its whole life. These cases publish the shapes the real Host
// ships — and the look-alikes that must keep degrading — and they assert the
// decision through `data-renderer` / the probe's `renderer` plus the drawing (the
// official atoms really rendered the tree).
// ---------------------------------------------------------------------------

/**
 * The real Host's atom shape: `forwardRef` products, marked so a test can tell
 * them apart from the hand-built fallback atoms they replace.
 * @param atoms - the default function-component double.
 * @param React - this sandbox's React double.
 * @returns the namespace to publish.
 */
const forwardRefAtoms = (atoms, React) => ({
  ...atoms,
  Button: React.forwardRef((props) => React.createElement('button', { ...props, 'data-atom': 'button' })),
  Input: React.forwardRef((props) => React.createElement('input', { ...props, 'data-atom': 'input' })),
});

test('client: a forwardRef Button selects the primitives renderer (g-063)', async () => {
  // `makeOpenPage`: the session selector's `Input` only exists while the scope
  // picker is open, and this case wants to see the official input, not just the
  // official button.
  const page = makeOpenPage({
    primitives: 'ok',
    primitivesAtoms: forwardRefAtoms,
    useSessions: sessionsHook(SESSIONS_STATE),
    responses: defaultResponses(),
  });
  const probe = page.loaded.module.__internals.assemblyNotice.primitivesProbe();
  assert.equal(probe.renderer, 'primitives', 'the renderer branch really moves for a forwardRef atom');

  const tree = await page.flush();
  assert.equal(rendererOf(tree), 'primitives');
  // The activated branch really drew, with the official atoms: `data-atom` only
  // exists on the double this case published, so a probe that fell back to
  // `typeof === 'function'` would render the same page WITHOUT these markers.
  assert.equal(oneBy(tree, 'data-action', 'refresh').props['data-atom'], 'button');
  assert.equal(oneBy(tree, 'data-role', 'session-search').props['data-atom'], 'input');
  // The official `Button` is a real host `button`: the page did not lose a click.
  assert.equal(oneBy(tree, 'data-action', 'refresh').type, 'button');
  assert.ok(tabPanel(tree), 'the page is drawn, not blank');
  assert.equal(markerOf(tree, 'data-render-state'), 'ok');

  const info = oneBy(await openAdvanced(page), 'data-region', 'renderer-info');
  assert.ok(hasText(info, page.text.rendererPrimitives), 'the diagnosis names the branch now in use');
  assert.equal(
    collect(info, (node) => node.props && node.props['data-primitives-members'] !== undefined).length,
    0,
    'and it no longer prints the key-typeof table the wrap-up removed',
  );
});

test('client: a memo Button is a component too (g-063)', async () => {
  const page = makePage({
    primitives: 'ok',
    primitivesAtoms: (atoms, React) => ({
      ...atoms,
      Button: React.memo((props) => React.createElement('button', { ...props, 'data-atom': 'button' })),
    }),
    responses: defaultResponses(),
  });
  const probe = page.loaded.module.__internals.assemblyNotice.primitivesProbe();
  assert.equal(probe.renderer, 'primitives', 'memo is an object-shaped component kind as well');
  const tree = await page.flush();
  assert.equal(rendererOf(tree), 'primitives');
  assert.equal(oneBy(tree, 'data-action', 'refresh').props['data-atom'], 'button');
});

test('client: a forwardRef Toast is still a toast, and it really draws (g-063)', async () => {
  const notices = [
    { session: 's1', notice: { ...assemblyNoticeFixture({ kind: 'first-assembly' }), seq: 2, id: 'n2' } },
  ];
  const responses = defaultResponses({
    [PATHS.assemblyStatus]: () => ({
      payload: assemblyFeedFixture({
        notifications: { bootId: 'boot-a', cursor: 2, stale: false, notices },
      }),
    }),
  });
  const page = makePage({
    primitives: 'ok',
    withToast: true,
    primitivesAtoms: (atoms, React) => ({
      ...atoms,
      Toast: React.forwardRef((props) =>
        React.createElement('div', {
          'data-toast': props.text,
          'data-toast-key': typeof props.key === 'string' ? props.key : null,
        }),
      ),
    }),
    responses,
  });
  page.loaded.sandbox.sessionStorage = makeStorage({
    'dsh-prompt-setting:assembly-toast-cursor': JSON.stringify({ v: 1, bootId: 'boot-a', cursor: 1 }),
  });
  const notice = page.loaded.module.__internals.assemblyNotice;
  assert.equal(notice.HAS_TOAST, true, 'the toast probe asks the same forwardRef-aware question');
  assert.equal(notice.toastNamespace(), 'module');
  assert.equal(
    page.mounted.registrations.filter((entry) => entry.options.name === 'shell.overlay' && entry.options.id === 'prompt-setting-toast').length,
    1,
    'so the overlay is registered',
  );
  // Registration alone is not the claim (review R2): the render-time guard has
  // to answer with the SAME judge as the capability probe. A `typeof`-only
  // guard leaves the queue non-empty and this tree with zero toast nodes —
  // HAS_TOAST=yes, overlay registered, and nothing ever drawn.
  const tree = await makeToaster(page).flush();
  const shown = toastNodes(tree);
  assert.equal(shown.length, 1, 'the forwardRef Toast really rendered the notice');
  assert.equal(shown[0].props['data-toast-key'], 'assembly-toast-n2');
  assert.ok(
    String(shown[0].props['data-toast']).includes(page.zh.assemblyFirstAssembled),
    'and it carries the same copy the function-component double produced',
  );
});

test('client: an unrecognised component shape still falls back (g-063, negative control)', async () => {
  // "Changed and it goes red": every one of these is an object a
  // `typeof`-only probe would also reject — the point is that the NEW probe
  // rejects them for the RIGHT reason (no usable brand), instead of accepting
  // any object at all.
  const shapes = [
    ['an unknown brand', { $$typeof: Symbol.for('react.something_else') }],
    ['a forwardRef brand with no render', { $$typeof: FORWARD_REF_TYPE }],
    ['a forwardRef brand whose render is not a function', { $$typeof: FORWARD_REF_TYPE, render: 'nope' }],
    ['a plain object that merely looks component-ish', { render: () => null }],
    ['a memo around something unusable', { $$typeof: MEMO_TYPE, type: { $$typeof: FORWARD_REF_TYPE } }],
  ];
  for (const [name, Button] of shapes) {
    const page = makePage({
      primitives: 'ok',
      primitivesAtoms: (atoms) => ({ ...atoms, Button }),
      responses: defaultResponses(),
    });
    const probe = page.loaded.module.__internals.assemblyNotice.primitivesProbe();
    assert.equal(probe.renderer, 'fallback', `${name}: the renderer falls back`);
    const tree = await openAdvanced(page);
    assert.equal(rendererOf(tree), 'fallback', `${name}: and the page says which branch it took`);
    assert.ok(tabPanel(tree), `${name}: the fallback still draws the panel`);
  }
});

test('client: a throwing Button getter degrades instead of blanking the page (g-063, fail-open)', async () => {
  const page = makePage({
    primitives: 'ok',
    primitivesAtoms: (atoms) => ({
      ...atoms,
      get Button() {
        throw new Error('the Host getter threw');
      },
    }),
    responses: defaultResponses(),
  });
  const probe = page.loaded.module.__internals.assemblyNotice.primitivesProbe();
  assert.equal(probe.renderer, 'fallback', 'a throwing read is "not usable", never a crash');
  const tree = await openAdvanced(page);
  assert.equal(rendererOf(tree), 'fallback');
  assert.equal(markerOf(tree, 'data-render-state'), 'ok', 'the panel is not blank');
  assert.ok(tabPanel(tree));
});

test('client: a Host atom that throws mid-render degrades instead of blanking the page (g-063 E1)', async () => {
  // The primitives branch is the only branch where this can happen: the probe's
  // `try/catch` covers `require` and building elements, while React calls the
  // Host's component *during* render — a path the page never reached before
  // g-063 activated the branch.
  const page = makePage({
    primitives: 'ok',
    primitivesAtoms: (atoms, React) => ({
      ...atoms,
      Button: React.forwardRef(() => {
        throw new Error('the Host button exploded mid-render');
      }),
    }),
    responses: defaultResponses(),
  });
  const tree = await page.flush();
  // ① not blank, ② visibly degraded to the hand-built renderer.
  assert.equal(rendererOf(tree), 'fallback', 'the marker names the branch really in use, not the probed one');
  assert.equal(markerOf(tree, 'data-render-state'), 'ok', 'the page is drawn, not blank');
  assert.ok(tabPanel(tree), 'and the tab panel is there');
  // ③ the degraded page is the REAL page, not a placeholder: it is the same tree
  // rebuilt with the hand-built atoms (the exploding `forwardRef` is gone).
  assert.equal(oneBy(tree, 'data-action', 'refresh').props['data-atom'], undefined);
  assert.equal(oneBy(tree, 'data-action', 'refresh').type, 'button');

  const probe = page.loaded.module.__internals.assemblyNotice.primitivesProbe();
  assert.equal(probe.renderFailed, true, 'the probe had accepted the atom — it just could not be rendered');
  assert.equal(probe.renderer, 'fallback', 'so the branch in use moved');
  assert.ok(probe.renderFailure.includes('exploded mid-render'), `the failure is kept: ${probe.renderFailure}`);

  const info = oneBy(await openAdvanced(page), 'data-region', 'renderer-info');
  assert.ok(hasText(info, page.text.rendererFallback));
  assert.equal(
    oneBy(info, 'data-primitives-render-failed', 'true').props['data-primitives-render-failed'],
    'true',
    'the diagnosis row names the render-time failure',
  );
  assert.ok(
    hasText(oneBy(info, 'data-primitives-render-error', 'true'), 'exploded mid-render'),
    'with the error text, so the operator does not have to guess',
  );
});

test('client: after a render-time failure the toaster entry stops rendering instead of throwing again (g-063 F1)', async () => {
  const notices = [
    { session: 's1', notice: { ...assemblyNoticeFixture({ kind: 'first-assembly' }), seq: 2, id: 'n2' } },
  ];
  const responses = defaultResponses({
    [PATHS.assemblyStatus]: () => ({
      payload: assemblyFeedFixture({ notifications: { bootId: 'boot-a', cursor: 2, stale: false, notices } }),
    }),
  });
  const page = makePage({
    primitives: 'ok',
    withToast: true,
    primitivesAtoms: (atoms, React) => ({
      ...atoms,
      Toast: React.forwardRef(() => {
        throw new Error('the Host toast exploded mid-render');
      }),
    }),
    responses,
  });
  page.loaded.sandbox.sessionStorage = makeStorage({
    'dsh-prompt-setting:assembly-toast-cursor': JSON.stringify({ v: 1, bootId: 'boot-a', cursor: 1 }),
  });
  const toaster = makeToaster(page);
  // First render: the boundary catches the throwing Host atom and the entry's
  // degraded shape is "nothing".
  assert.equal(await toaster.flush(), null, 'the first failure is caught, not propagated');
  const probe = page.loaded.module.__internals.assemblyNotice.primitivesProbe();
  assert.equal(probe.renderFailed, true, 'and the instance-wide flip happened');
  assert.equal(probe.renderer, 'fallback');
  // Second render — the shape the shell really asks for on its next commit.
  // With the boundary dropped once the atoms went inactive (the pre-F1 shape)
  // this is where the SAME atom would be rendered bare and throw out of the
  // overlay subtree; the fix is that the entry renders nothing at all instead.
  let threw = null;
  let tree = null;
  try {
    tree = toaster.draw();
  } catch (error) {
    threw = error;
  }
  assert.equal(threw, null, `the entry must stop rendering after the flip (threw: ${threw && threw.message})`);
  assert.equal(tree, null, 'and its degraded shape is "nothing", never a bare Host atom');
});

/**
 * A `document` that records what a `<style>` injection does (g-063, real-machine
 * feedback). Nothing else in the page needs it beyond the scroll lock's
 * `body.style`, so the double is deliberately small.
 * @returns `{doc, appended}` — the fake document and its injected nodes.
 */
function styleRecordingDocument() {
  const appended = [];
  return {
    appended,
    doc: {
      head: { appendChild: (node) => appended.push(node) },
      body: { style: {}, appendChild() {}, removeChild() {} },
      createElement(tag) {
        return {
          tag,
          attrs: {},
          textContent: '',
          setAttribute(name, value) {
            this.attrs[name] = String(value);
          },
        };
      },
      querySelector: () => null,
    },
  };
}

test('client: the tab strip stays hand-built on a primitives Host, and injects nothing (g-063 H2)', async () => {
  const token = loadClient('throw').module.__internals.shared.token;
  // Real-machine rounds 1–3 retired the official `SegmentedTabs` here: its
  // premise is "equal fractions of my own width", which with six long Chinese
  // labels either crushes them (labels wrapped) or inflates the strip until it
  // pushed the row out of the panel. The hand-built strip is the layout this page
  // used for its whole life and never drew a complaint, so the tabs stay ours
  // **on purpose** while every other Host atom is still used. Since g-070 it is
  // `mainTabStrip()`: content-sized, single-line and scrollable (see the layout
  // assertions below).
  const { appended, doc } = styleRecordingDocument();
  const page = makePage({ primitives: 'ok', responses: defaultResponses(), document: doc });
  const tree = await page.flush();

  // The page really is on the primitives branch (it probed the Host's atoms and
  // chose them) — this is not a degraded page.
  assert.equal(rendererOf(tree), 'primitives');

  // …and yet the tabs are hand-built: no official control, no injected CSS.
  assert.equal(
    collect(tree, (node) => node.props && node.props['data-tabs-class'] !== undefined).length,
    0,
    'the official SegmentedTabs is deliberately not used',
  );
  assert.equal(appended.length, 0, 'and the tab strip needs no injected style');

  // The strip is the hand-built tablist: six real buttons in the fixed order,
  // carrying the markers the rest of the suite clicks and asserts on.
  const strip = tabList(tree).props.children;
  assert.equal(strip.props.role, 'tablist', 'the hand-built tab list is what is rendered');
  // g-070: the first-level bar is single-line, not wrapping (the operator's
  // reference look). The safety that `flex-wrap` used to provide is bought from
  // the scroll container instead — and the two properties below are what keep
  // the widest label from ever reaching an ancestor: a scroll container is as
  // wide as its parent says, and its automatic minimum size is 0.
  assert.equal(strip.props.style.flexWrap, 'nowrap', 'one line: no wrapping, no equal fractions');
  assert.equal(strip.props.style.overflowX, 'auto', 'and the strip scrolls sideways instead of widening');
  assert.equal(strip.props.style.gap, 24, 'the tab-to-tab gap the reference shows (~20–28px)');
  assert.equal(strip.props.style.borderBottom, `1px solid ${token.borderL1}`, 'the faint rule under the whole bar');
  assert.deepEqual(mainTabs(tree), ['mine', 'presets', 'overview', 'history', 'backup', 'advanced']);
  // No button may be an equal fraction of the strip, and none may size itself by
  // its own `max-content` (the two shapes g-063 caught).
  for (const node of collect(tree, (candidate) => candidate.type === 'button' && candidate.props['data-tab-key'] === 'main')) {
    assert.equal(node.props.style.flex, '0 0 auto', `tab ${node.props['data-tab-value']} is sized by its own label`);
    assert.equal(node.props.style.whiteSpace, 'nowrap', `tab ${node.props['data-tab-value']} never wraps its label`);
    assert.equal(node.props.style.border, 'none', `tab ${node.props['data-tab-value']} is plain text, not a chip`);
    assert.equal(node.props.style.background, 'transparent', `tab ${node.props['data-tab-value']} has no fill`);
  }

  // Switching tabs still works, and still injects nothing.
  await openTab(page, 'overview');
  assert.equal(appended.length, 0, 'a later render injects nothing either');
});

test('client: the tab strip is hand-built under the fallback renderer too (g-063 H2)', async () => {
  const { appended, doc } = styleRecordingDocument();
  const page = makePage({ primitives: 'throw', responses: defaultResponses(), document: doc });
  const tree = await page.flush();
  assert.equal(rendererOf(tree), 'fallback');
  assert.equal(appended.length, 0, 'no injected CSS on either branch');
  assert.equal(
    collect(tree, (node) => node.props && node.props['data-tabs-class'] !== undefined).length,
    0,
    'and no official control was rendered',
  );
  assert.deepEqual(mainTabs(tree), ['mine', 'presets', 'overview', 'history', 'backup', 'advanced']);
});

/** The one tab button of one group carrying a value. */
function groupTab(tree, group, value) {
  return findOne(
    tree,
    (node) =>
      node.type === 'button' &&
      node.props['data-tab-key'] === group &&
      node.props['data-tab-value'] === value,
    `tab ${group}=${value}`,
  );
}

/** Every first-level underline indicator currently drawn. */
function tabIndicators(tree) {
  return collect(tree, (node) => node.props && node.props['data-role'] === 'tab-indicator');
}

/** Every preset-count suffix currently drawn. */
function tabCounts(tree) {
  return collect(tree, (node) => node.props && node.props['data-role'] === 'tab-count');
}

/** Every update red dot currently drawn. */
function tabDots(tree) {
  return collect(tree, (node) => node.props && node.props['data-role'] === 'tab-update-dot');
}

test('client: the first-level bar is plain text with an underline, and the layer chips are untouched (g-070)', async () => {
  const token = loadClient('throw').module.__internals.shared.token;
  const page = makePage({ responses: defaultResponses() });
  let tree = await page.flush();

  // The strip's own markers are unchanged (the tests and the panel binding read
  // them); only the drawing is new.
  const strip = tabList(tree).props.children;
  assert.equal(strip.props.role, 'tablist');
  assert.equal(strip.props['data-tab-group'], 'main', 'the first-level group marker survives');
  assert.equal(strip.props['aria-label'], page.text.title);

  // Plain text, not a chip: no fill, no stroke, no pill — and the selection is
  // carried by colour, weight and the underline below.
  const selected = groupTab(tree, 'main', 'mine');
  const unselected = groupTab(tree, 'main', 'presets');
  assert.equal(selected.props['aria-selected'], true);
  assert.equal(selected.props.tabIndex, 0);
  assert.equal(unselected.props['aria-selected'], false);
  assert.equal(unselected.props.tabIndex, -1);
  assert.equal(selected.props.style.color, token.labelPrimary, 'the selected label is the bright one');
  assert.equal(unselected.props.style.color, token.labelSecondary, 'the rest carry the secondary colour');
  for (const value of ['mine', 'presets', 'overview', 'history', 'backup', 'advanced']) {
    const tab = groupTab(tree, 'main', value);
    assert.equal(tab.props.role, 'tab', `${value}: still a tab`);
    assert.equal(tab.props.style.background, 'transparent', `${value}: no fill`);
    assert.equal(tab.props.style.border, 'none', `${value}: no stroke`);
    assert.equal(tab.props.style.borderRadius, undefined, `${value}: no pill`);
  }

  // Exactly one underline, under the selected label, pressed against the bar's
  // bottom rule, in an accent token.
  const indicators = tabIndicators(tree);
  assert.equal(indicators.length, 1, 'exactly one underline is drawn');
  assert.equal(indicators[0].props['data-tab-indicator'], 'mine');
  assert.equal(indicators[0].props.style.height, 2);
  assert.equal(indicators[0].props.style.bottom, 0, 'it sits on the bar’s bottom rule');
  assert.equal(indicators[0].props.style.background, token.stateBusiness, 'accent token, no literal colour');

  // The「我的 Prompt」layer selector is a different control and keeps the chip
  // family it has always had (g-070 changes the first-level bar only).
  const layerGroup = oneBy(tree, 'data-tab-group', 'mine-layer');
  assert.equal(layerGroup.props.role, 'tablist');
  assert.equal(layerGroup.props.style.flexWrap, 'wrap', 'the layer selector still wraps its chips');
  const layerChips = collect(tree, (node) => node.type === 'button' && node.props['data-tab-key'] === 'mine-layer');
  assert.equal(layerChips.length, 2, 'two layers, two chips');
  for (const chip of layerChips) {
    assert.equal(chip.props.style.borderRadius, 999, 'the layer selector is still the pill family');
    assert.notEqual(chip.props.style.border, 'none', 'and still draws its stroke');
  }

  // Switching tabs moves the underline — it is not painted on a fixed slot.
  tree = await openTab(page, 'advanced');
  const moved = tabIndicators(tree);
  assert.equal(moved.length, 1);
  assert.equal(moved[0].props['data-tab-indicator'], 'advanced');
  assert.equal(groupTab(tree, 'main', 'advanced').props['aria-selected'], true);
  assert.equal(groupTab(tree, 'main', 'mine').props['aria-selected'], false);
});

test('client: the「我的预设」count is the real library size and never a false (0) (g-070)', async () => {
  // A library with entries: the suffix is drawn, on the presets tab and nowhere
  // else, and it is that library's real size.
  const page = makePage({ responses: defaultResponses() });
  const tree = await page.flush();
  const counts = tabCounts(tree);
  assert.equal(counts.length, 1, 'one tab carries a count');
  assert.equal(strings(counts[0]).join(''), ' (2)', 'the fixture holds two presets');
  assert.equal(
    collect(groupTab(tree, 'main', 'presets'), (node) => node.props && node.props['data-role'] === 'tab-count').length,
    1,
    'and it hangs off 「我的预设」',
  );

  // A library that really is empty says (0): that is a fact, not a placeholder.
  const empty = makePage({
    responses: defaultResponses({ [PATHS.presets]: { payload: presetsFixture({ presets: [] }) } }),
  });
  const emptyTree = await empty.flush();
  assert.equal(strings(tabCounts(emptyTree)[0]).join(''), ' (0)', 'an empty library answers (0) honestly');

  // Every unknown state — failed read, unreadable library file, a payload that
  // carries no list at all — draws **no** suffix, and certainly not a false (0).
  const unknown = [
    ['a failed read', new Error('network down')],
    ['an unreadable library', { payload: { ok: true, error: { code: 'presets-library-unreadable', message: 'nope' } } }],
    ['a payload with no list', { payload: { ok: true } }],
  ];
  for (const [label, response] of unknown) {
    const unknownPage = makePage({ responses: defaultResponses({ [PATHS.presets]: response }) });
    const unknownTree = await unknownPage.flush();
    assert.equal(tabCounts(unknownTree).length, 0, `${label}: no count is drawn at all`);
    assert.equal(
      strings(tabList(unknownTree)).join('').includes('(0)'),
      false,
      `${label}: and certainly not a false (0)`,
    );
    assert.equal(
      collect(unknownTree, (node) => node.type === 'button' && node.props['data-tab-key'] === 'main').length,
      6,
      `${label}: the bar itself is still complete`,
    );
  }
});

test('client: the「高级」red dot tracks a newer release and outlives a dismissed banner (g-070)', async () => {
  const token = loadClient('throw').module.__internals.shared.token;
  // No release upstream: no dot anywhere, and the tab bar is otherwise intact.
  const quiet = makePage({ responses: defaultResponses() });
  const quietTree = await quiet.flush();
  assert.equal(tabDots(quietTree).length, 0, 'no release ⇒ no dot');
  assert.equal(updateBanner(quietTree).length, 0, 'and no banner either');

  // A confirmed newer release: the banner is up and the dot rides「高级」.
  const page = makePage({
    responses: defaultResponses({ [PATHS.updateCheck]: { payload: updateAvailableFixture() } }),
  });
  let tree = await page.flush();
  assert.equal(updateBanner(tree).length, 1, 'the banner is up too');
  const dots = tabDots(tree);
  assert.equal(dots.length, 1, 'exactly one dot');
  const advancedTab = groupTab(tree, 'main', 'advanced');
  assert.equal(
    collect(advancedTab, (node) => node.props && node.props['data-role'] === 'tab-update-dot').length,
    1,
    'the dot is inside the「高级」tab button',
  );
  assert.equal(dots[0].props.style.background, token.stateError, 'the danger token, not a literal red');
  assert.equal(dots[0].props.title, page.text.tabUpdateBadge);
  assert.equal(dots[0].props['aria-label'], page.text.tabUpdateBadge);
  assert.ok(page.text.tabUpdateBadge.trim().length > 0, 'and that description is real copy');
  // The tab is still readable: its own name comes first, the dot's description
  // follows it, and neither is a bare glyph.
  assert.equal(advancedTab.props.children[0], page.text.tabAdvanced);

  // Dismissing closes the banner. It does not clear the dot: the release did not
  // un-happen, so the objective state stays visible (CONTRACT §13.4).
  clickButton(tree, { 'data-action': 'update-dismiss' });
  tree = page.draw();
  assert.equal(updateBanner(tree).length, 0, 'the banner is gone');
  assert.equal(tabDots(tree).length, 1, 'the dot is not');
});

// #region g-073 (Revision 55): the page scope serves「我的 Prompt」alone

/**
 * One snapshot whose assembly names the scope that produced it, so a scope
 * change is visible in the rendered tree rather than only in the request log.
 * @param label - the scope's label (`alpha` / `beta`).
 * @returns the `GET /snapshot` payload.
 */
function scopedSnapshotFixture(label) {
  return snapshotFixture({
    rendered: `${label} rendered`,
    effective: {
      sections: [
        {
          name: `scope:${label}`,
          index: 0,
          text: `${label} text`,
          applied: true,
          overridable: true,
          reason: null,
          overrideLayer: null,
          action: null,
          origin: 'registered',
        },
      ],
    },
  });
}

test('client: g-073 — the preset library is read without the page scope (criterion 1)', async () => {
  const page = makePage({
    useSessions: sessionsHook(SESSIONS_STATE),
    responses: defaultResponses(),
    // The whole point of this case is causality: an effect that must **not**
    // re-run has to be able to not re-run.
    enforceEffectDeps: true,
  });
  const tree = await page.flush();
  const libraryReads = () => urlsFor(page, PATHS.presets).filter((url) => !url.includes('id='));
  assert.deepEqual(libraryReads(), [PATHS.presets], 'one read on mount, and it carries no page scope');
  // Move the page scope where that control lives — 「我的 Prompt」 (g-071).
  scopeToggle(tree).props.onClick();
  let next = await page.flush();
  clickButton(next, { 'data-action': 'session-pinned', 'data-pinned': 'global' });
  next = await page.flush();
  assert.equal(markerOf(next, 'data-session'), 'global', 'the page scope really moved');
  assert.deepEqual(libraryReads(), [PATHS.presets], 'and the library was not read again');
  assert.ok(urlsFor(page, PATHS.snapshot).includes(PATHS.snapshot), 'while the page snapshot did follow it');
});

test('client: g-073 — no tab but 「我的 Prompt」renders the page-scope surface (criterion 5)', async () => {
  const page = makePage({
    useSessions: sessionsHook(WORKSPACE_SESSIONS),
    useWorkspaces: workspacesHook(workspacesFixture()),
    responses: defaultResponses(),
  });
  const mine = await page.flush();
  assert.equal(
    collect(mine, (node) => node.props && node.props['data-region'] === 'session').length,
    1,
    'the page-scope card is drawn, once, inside 「我的 Prompt」',
  );
  for (const tab of ['presets', 'overview', 'history', 'backup', 'advanced']) {
    const tree = await openTab(page, tab);
    assert.equal(
      collect(tree, (node) => node.props && node.props['data-region'] === 'session').length,
      0,
      `${tab}: no page-scope card`,
    );
    assert.equal(
      collect(tree, (node) => node.props && node.props['data-region'] === 'scope-summary').length,
      0,
      `${tab}: no page-scope summary`,
    );
    assert.equal(
      collect(tree, (node) => node.props && node.props['data-action'] === 'scope-toggle').length,
      0,
      `${tab}: no page-scope toggle`,
    );
  }
});

test('client: g-073 —「提示词总览」owns a by-workspace, per-session scope (criterion 2)', async () => {
  const page = makePage({
    useSessions: sessionsHook(WORKSPACE_SESSIONS),
    useWorkspaces: workspacesHook(workspacesFixture()),
    responses: defaultResponses({
      [PATHS.snapshot]: (url) => ({
        payload: url.includes('session=b1') ? scopedSnapshotFixture('beta') : scopedSnapshotFixture('alpha'),
      }),
    }),
  });
  const mine = await page.flush();
  let tree = await openTab(page, 'overview', mine);
  const scope = oneBy(tree, 'data-region', 'overview-scope');
  assert.equal(scope.props['data-overview-scope-mode'], 'workspaces', 'the workspaces are the dimension');
  assert.equal(scope.props['data-overview-scope-value'], 'a3', 'the default follows the current session');
  assert.ok(urlsFor(page, PATHS.snapshot).includes(`${PATHS.snapshot}?session=a3`), 'and it is read in that scope');
  assert.equal(
    collect(tree, (node) => node.props && node.props['data-section-row'] === 'scope:alpha').length,
    1,
    'the assembly on screen is that scope\'s',
  );
  // Every session of a workspace is offered — **not** one stand-in per workspace.
  clickButton(tree, { 'data-action': 'overview-scope-toggle' });
  tree = await page.flush();
  const alpha = oneBy(tree, 'data-overview-scope-group', 'w-alpha');
  assert.deepEqual(
    collect(alpha, (node) => node.props && node.props['data-overview-scope-option'] !== undefined).map(
      (node) => node.props['data-overview-scope-option'],
    ),
    ['a1', 'a2', 'a3'],
    'all three of the workspace\'s sessions, not its first one alone',
  );
  assert.ok(
    collect(tree, (node) => node.props && node.props['data-overview-scope-group'] === 'sessions').length === 1,
    'and a session no workspace claims is offered under its own group',
  );
  // Pick another workspace's session: that scope is read, and shown.
  clickButton(tree, { 'data-overview-scope-option': 'b1' });
  tree = await page.flush();
  assert.equal(oneBy(tree, 'data-region', 'overview-scope').props['data-overview-scope-value'], 'b1');
  assert.ok(urlsFor(page, PATHS.snapshot).includes(`${PATHS.snapshot}?session=b1`), 're-read in the new scope');
  assert.equal(
    collect(tree, (node) => node.props && node.props['data-section-row'] === 'scope:beta').length,
    1,
    'and the assembly on screen follows it',
  );
  // The page scope does not move any of it.
  tree = await openTab(page, 'mine', tree);
  scopeToggle(tree).props.onClick();
  tree = await page.flush();
  clickButton(tree, { 'data-action': 'session-pinned', 'data-pinned': 'global' });
  tree = await page.flush();
  assert.equal(markerOf(tree, 'data-session'), 'global', 'the page scope moved to the global one');
  tree = await openTab(page, 'overview', tree);
  assert.equal(
    oneBy(tree, 'data-region', 'overview-scope').props['data-overview-scope-value'],
    'b1',
    'the overview scope stayed where the reader put it',
  );
  assert.equal(
    collect(tree, (node) => node.props && node.props['data-section-row'] === 'scope:beta').length,
    1,
    'and so did the assembly it shows',
  );
});

test('client: g-073 —「高级」aims its reads at its own workspace selector (criterion 3)', async () => {
  const page = makePage({
    useSessions: sessionsHook(WORKSPACE_SESSIONS),
    useWorkspaces: workspacesHook(workspacesFixture()),
    responses: defaultResponses({
      [PATHS.overrides]: (url) => ({
        payload: url.includes('session=b1')
          ? layeredOverrides(
              [{ name: 'project:alpha', action: 'replace', text: 'alpha overridden' }],
              [{ name: 'project:beta', action: 'replace', text: 'beta overridden' }],
            )
          : layeredOverrides(
              [{ name: 'project:alpha', action: 'replace', text: 'alpha overridden' }],
              [{ name: 'extra:alpha', action: 'append', text: 'alpha extra' }],
            ),
      }),
    }),
  });
  let tree = await openAdvanced(page);
  const scope = oneBy(tree, 'data-region', 'advanced-scope');
  assert.equal(scope.props['data-advanced-scope-mode'], 'workspaces', 'the workspace is the dimension');
  assert.equal(scope.props['data-advanced-scope-value'], 'a3', 'the default follows the current session\'s workspace');
  assert.equal(
    oneBy(tree, 'data-region', 'layer-reset').props['data-reset-count'],
    '1',
    'the legacy list counts the layer this scope names',
  );
  const statusReads = () => urlsFor(page, PATHS.assemblyStatus);
  assert.equal(statusReads()[statusReads().length - 1], `${PATHS.assemblyStatus}?session=a3`);

  // The page scope moves to the global one; this tab must not follow it.
  tree = await openTab(page, 'mine', tree);
  scopeToggle(tree).props.onClick();
  tree = await page.flush();
  clickButton(tree, { 'data-action': 'session-pinned', 'data-pinned': 'global' });
  tree = await page.flush();
  tree = await openTab(page, 'advanced', tree);
  assert.equal(
    oneBy(tree, 'data-region', 'advanced-scope').props['data-advanced-scope-value'],
    'a3',
    'the advanced tab keeps its own scope',
  );
  assert.equal(statusReads()[statusReads().length - 1], `${PATHS.assemblyStatus}?session=a3`);

  // Pick the other workspace: the status read and the override list follow it.
  clickButton(tree, { 'data-action': 'advanced-scope-toggle' });
  tree = await page.flush();
  clickButton(tree, { 'data-advanced-scope-option': 'b1' });
  tree = await page.flush();
  assert.equal(oneBy(tree, 'data-region', 'advanced-scope').props['data-advanced-scope-value'], 'b1');
  assert.equal(statusReads()[statusReads().length - 1], `${PATHS.assemblyStatus}?session=b1`);
  const advancedOvs = urlsFor(page, PATHS.overrides).filter((url) => url.includes('session=b1'));
  assert.ok(advancedOvs.length >= 1, 'the override list is read in that scope too');
  assert.equal(
    oneBy(tree, 'data-region', 'layer-reset').props['data-reset-count'],
    '1',
    'and the legacy list now counts the other workspace\'s layer',
  );

  // The two layer-wide clears are aimed at the selected workspace.
  clickTab(tree, 'advanced-layer', 'workspace');
  tree = await page.flush();
  clickButton(oneBy(tree, 'data-region', 'layer-reset'), { 'data-action': 'reset-layer', 'data-layer': 'workspace' });
  tree = await page.flush();
  clickButton(oneBy(tree, 'data-region', 'confirm'), { 'data-action': 'confirm-yes' });
  tree = await page.flush();
  clickButton(oneBy(tree, 'data-region', 'layer-reset'), { 'data-action': 'legacy-clear', 'data-layer': 'workspace' });
  tree = await page.flush();
  clickButton(oneBy(tree, 'data-region', 'confirm'), { 'data-action': 'confirm-yes' });
  tree = await page.flush();
  assert.deepEqual(
    writeCalls(page)
      .filter((call) => call.init.method === 'DELETE' && call.url.includes(`${PATHS.overrides}?layer=workspace`))
      .map((call) => call.url),
    [
      `${PATHS.overrides}?layer=workspace&session=b1&reset=true`,
      `${PATHS.overrides}?layer=workspace&session=b1&legacy=true`,
    ],
    'both clears name the workspace this selector picked, never the page scope',
  );
});

test('client: g-073 R1 — a failing page-scoped snapshot blanks no other tab (criterion 3)', async () => {
  // Review R1-2: the advanced tab's **reads** were already its own, but its panel
  // was still gated on the page-scoped snapshot, so a failing page read blanked a
  // tab whose data had arrived. This walks the gate: the first `/snapshot` of the
  // mount (the page-scoped one) fails, every later one answers.
  //
  // The dependency rule is enforced on purpose: without it this harness re-runs
  // every effect on every flush, so the page-scoped read would succeed on its
  // second attempt and the very gate under test would stop being tested.
  let snapshotCalls = 0;
  const page = makePage({
    useSessions: sessionsHook(WORKSPACE_SESSIONS),
    useWorkspaces: workspacesHook(workspacesFixture()),
    responses: defaultResponses({
      [PATHS.snapshot]: () => {
        snapshotCalls += 1;
        return snapshotCalls === 1 ? new Error('page scope read failed') : { payload: scopedSnapshotFixture('alpha') };
      },
    }),
    enforceEffectDeps: true,
  });
  const mine = await page.flush();
  assert.equal(markerOf(mine, 'data-render-state'), 'ok', 'the page still renders its failure banner');
  assert.equal(
    collect(mine, (node) => node.props && node.props['data-region'] === 'tab-panel').length,
    0,
    '「我的 Prompt」 is the one tab gated on that read, so it is the one that stays blank',
  );
  // 「提示词总览」 reads in its own scope, so it renders.
  let tree = await openTab(page, 'overview', mine);
  assert.equal(oneBy(tree, 'data-region', 'overview-scope').props['data-overview-scope-value'], 'a3');
  assert.equal(collect(tree, (node) => node.props && node.props['data-region'] === 'sections').length, 1);
  // 「高级」 too: its own snapshot, override list and layer counts all render.
  tree = await openTab(page, 'advanced', tree);
  assert.equal(collect(tree, (node) => node.props && node.props['data-region'] === 'advanced-scope').length, 1);
  assert.equal(collect(tree, (node) => node.props && node.props['data-region'] === 'overrides').length, 1);
  assert.equal(collect(tree, (node) => node.props && node.props['data-region'] === 'layer-reset').length, 1);
  assert.equal(collect(tree, (node) => node.props && node.props['data-region'] === 'assembly-status').length, 1);
  // …and so do the tabs that never read a snapshot at all.
  tree = await openTab(page, 'backup', tree);
  assert.equal(collect(tree, (node) => node.props && node.props['data-region'] === 'transfer').length, 1);
  tree = await openTab(page, 'presets', tree);
  assert.equal(collect(tree, (node) => node.props && node.props['data-region'] === 'presets').length, 1);
  tree = await openTab(page, 'history', tree);
  assert.equal(collect(tree, (node) => node.props && node.props['data-region'] === 'history').length, 1);
});

test('client: g-073 R1 — a tab-owned scope reads once per tab open and scope change (criterion 2/3)', async () => {
  // Review R1-5: §13.10 claims "one request per tab open / scope change / reload".
  // Counted, not eyeballed: with the dependency rule enforced, a plain re-render
  // and an opened disclosure must both cost nothing.
  const page = makePage({
    useSessions: sessionsHook(WORKSPACE_SESSIONS),
    useWorkspaces: workspacesHook(workspacesFixture()),
    responses: defaultResponses(),
    enforceEffectDeps: true,
  });
  const statusReads = () => urlsFor(page, PATHS.assemblyStatus);
  // g-084: the default tab's summary is the first read (page scope). Account for
  // it explicitly, then keep the original invariant — **「高级」 adds exactly one**
  // read when it opens, and nothing on a re-render / disclosure.
  let tree = await page.flush();
  const mineSummaryReads = statusReads().length;
  assert.equal(mineSummaryReads, 1, 'the default tab reads its summary once (g-084)');
  tree = await openTab(page, 'advanced', tree);
  assert.equal(statusReads().length, mineSummaryReads + 1, 'one assembly-status read when the tab opens');
  tree = await page.flush();
  assert.equal(statusReads().length, mineSummaryReads + 1, 'a plain re-render reads nothing');
  clickButton(tree, { 'data-action': 'advanced-scope-toggle' });
  tree = await page.flush();
  assert.equal(statusReads().length, mineSummaryReads + 1, 'opening the disclosure reads nothing');
  clickButton(tree, { 'data-advanced-scope-option': 'b1' });
  tree = await page.flush();
  assert.equal(statusReads().length, mineSummaryReads + 2, 'changing the scope reads once more');
  assert.equal(statusReads()[mineSummaryReads + 1], `${PATHS.assemblyStatus}?session=b1`);

  // The overview's own snapshot behaves the same way.
  const overviewPage = makePage({
    useSessions: sessionsHook(WORKSPACE_SESSIONS),
    useWorkspaces: workspacesHook(workspacesFixture()),
    responses: defaultResponses(),
    enforceEffectDeps: true,
  });
  const mine = await overviewPage.flush();
  const snapReads = () => urlsFor(overviewPage, PATHS.snapshot);
  assert.equal(snapReads().length, 1, 'the page-scoped snapshot read on mount');
  let overviewTree = await openTab(overviewPage, 'overview', mine);
  assert.equal(snapReads().length, 2, 'the overview reads in its own scope when it opens');
  overviewTree = await overviewPage.flush();
  assert.equal(snapReads().length, 2, 'and not again on a plain re-render');
  clickButton(overviewTree, { 'data-action': 'overview-scope-toggle' });
  overviewTree = await overviewPage.flush();
  assert.equal(snapReads().length, 2, 'nor when the picker opens');
  clickButton(overviewTree, { 'data-overview-scope-option': 'b1' });
  overviewTree = await overviewPage.flush();
  assert.equal(snapReads().length, 3, 'a new scope reads once');
  assert.equal(snapReads()[2], `${PATHS.snapshot}?session=b1`);
});

test('client: g-073 R3 — switching away and back re-reads nothing and draws no loading frame', async () => {
  // Review R3-1/R3-4: every tab-owned read is keyed by {scope, reload}, so a tab
  // switch that changes neither reuses what is on screen. Both halves are pinned
  // here: the panel is still rendered **and** no request is sent — the two
  // together are what rules out the regression (dropping the cache shows up as a
  // fresh request), while a scope change and a reload still re-read.
  const page = makePage({
    useSessions: sessionsHook(WORKSPACE_SESSIONS),
    useWorkspaces: workspacesHook(workspacesFixture()),
    responses: defaultResponses(),
    // The dependency rule is what makes "the effect ran again" observable at all.
    enforceEffectDeps: true,
  });
  const snapReads = () => urlsFor(page, PATHS.snapshot).length;
  const advancedReads = () => ({
    overrides: urlsFor(page, PATHS.overrides).length,
    status: urlsFor(page, PATHS.assemblyStatus).length,
  });
  const historyReads = () => urlsFor(page, PATHS.history).length;
  const panel = (tree, region) =>
    collect(tree, (node) => node.props && node.props['data-region'] === region).length;

  // Open each tab once, so every tab-owned scope has really been read.
  let tree = await openTab(page, 'overview');
  assert.equal(panel(tree, 'overview'), 1);
  tree = await openTab(page, 'advanced', tree);
  assert.equal(panel(tree, 'advanced-scope'), 1);
  const afterAdvanced = advancedReads();
  tree = await openTab(page, 'history', tree);
  assert.equal(panel(tree, 'history'), 1);
  const afterHistory = historyReads();
  const snapBefore = snapReads();

  // 「提示词总览」: away and back.
  tree = await openTab(page, 'mine', tree);
  clickAnyTab(tree, 'overview');
  tree = await page.flush();
  assert.equal(panel(tree, 'overview'), 1, 'overview: the panel is still there after the switch');
  assert.equal(strings(tree).includes(page.zh.loading), false, 'overview: no loading line is drawn');
  assert.equal(snapReads(), snapBefore, 'overview: switching back sends no request');

  // 「高级」: away and back — none of its three reads is repeated.
  tree = await openTab(page, 'mine', tree);
  clickAnyTab(tree, 'advanced');
  tree = await page.flush();
  assert.equal(panel(tree, 'advanced-scope'), 1, 'advanced: the scope selector is still there');
  assert.equal(panel(tree, 'overrides'), 1, 'advanced: and the override list');
  assert.equal(strings(tree).includes(page.zh.loading), false, 'advanced: no loading line is drawn');
  assert.deepEqual(advancedReads(), afterAdvanced, 'advanced: no override / status read is repeated');
  assert.equal(snapReads(), snapBefore, 'advanced: nor is the snapshot re-read');

  // 「版本历史」: away and back, with its own key (layer / scope / offset).
  tree = await openTab(page, 'mine', tree);
  clickAnyTab(tree, 'history');
  tree = await page.flush();
  assert.equal(panel(tree, 'history'), 1, 'history: the log is still there after the switch');
  assert.equal(strings(tree).includes(page.zh.loading), false, 'history: no loading line is drawn');
  assert.equal(historyReads(), afterHistory, 'history: no log read is repeated');

  // The positive half: a scope change really is a new read.
  tree = await openTab(page, 'overview', tree);
  clickButton(tree, { 'data-action': 'overview-scope-toggle' });
  tree = await page.flush();
  const beforeScopeChange = snapReads();
  clickButton(tree, { 'data-overview-scope-option': 'b1' });
  tree = await page.flush();
  assert.equal(snapReads(), beforeScopeChange + 1, 'a scope change still re-reads');

  // …and so is a reload: a write bumps it, and the log is read again even though
  // its own key did not move.
  tree = await openTab(page, 'history', tree);
  const historyBeforeReload = historyReads();
  tree = await openTab(page, 'mine', tree);
  typeInto(tree, 'mine-text', 'reload me');
  tree = await page.flush();
  clickButton(tree, { 'data-action': 'mine-save' });
  tree = await page.flush();
  tree = await openTab(page, 'history', tree);
  assert.equal(historyReads(), historyBeforeReload + 1, 'a reload still re-reads the tab-owned scope');
});

// #endregion

// #region g-084 (Revision 57):「我的 Prompt」read-only status summary + cleaner copy

/**
 * A page-scoped snapshot whose `effective.sections` describe the same three
 * user-layer entries the override fixture stores: two applied, one not.
 * @returns the `GET /snapshot` payload.
 */
function coverageSnapshotFixture() {
  const payload = snapshotFixture();
  payload.effective.sections = [
    {
      name: 'project:alpha',
      index: 0,
      text: 'alpha overridden',
      applied: true,
      overridable: true,
      reason: null,
      overrideLayer: 'user',
      action: 'replace',
      origin: 'registered',
    },
    {
      name: 'project:beta',
      index: 1,
      text: 'beta base',
      applied: false,
      overridable: true,
      reason: 'the section text was restored to its pre-waterfall value',
      overrideLayer: 'user',
      action: 'replace',
      origin: 'registered',
    },
    {
      name: 'extra:appended',
      index: 2,
      text: 'appended text',
      applied: true,
      overridable: true,
      reason: null,
      overrideLayer: 'user',
      action: 'append',
      origin: 'appended',
    },
  ];
  return payload;
}

/** The three user-layer overrides the coverage fixture counts. */
function coverageOverridesFixture() {
  return layeredOverrides([
    { name: 'project:alpha', action: 'replace', text: 'alpha overridden' },
    { name: 'project:beta', action: 'replace', text: 'beta base' },
    { name: 'extra:appended', action: 'append', text: 'appended text' },
  ]);
}

/** One session's assembly-status answer, keyed by the `?session=` the read carries. */
function perSessionAssembly(url, notices) {
  const match = /[?&]session=([^&]+)/.exec(String(url));
  const session = match === null ? null : decodeURIComponent(match[1]);
  return {
    payload: assemblyFixture({
      session,
      record: session !== null && notices[session] !== undefined
        ? assemblyRecordFixture({ session, notice: notices[session] })
        : null,
    }),
  };
}

/** The `GET /assembly-status` urls the page asked, in call order. */
function assemblyReadsOf(page) {
  return urlsFor(page, PATHS.assemblyStatus);
}

test('client: g-084 —「我的 Prompt」carries a read-only two-line summary after the target line', async () => {
  const page = makePage({
    useSessions: sessionsHook(WORKSPACE_SESSIONS),
    useWorkspaces: workspacesHook(workspacesFixture()),
    responses: defaultResponses({
      [PATHS.assemblyStatus]: (url) => perSessionAssembly(url, { a3: assemblyNoticeFixture() }),
      [PATHS.overrides]: { payload: coverageOverridesFixture() },
      [PATHS.snapshot]: { payload: coverageSnapshotFixture() },
    }),
  });
  const tree = await page.flush();
  const status = oneBy(tree, 'data-region', 'mine-status');

  // Position: after the read-only write-target line, before the note.
  const regions = collect(tree, (node) => node.props && typeof node.props['data-region'] === 'string').map(
    (node) => node.props['data-region'],
  );
  const targetAt = regions.indexOf('mine-target');
  const statusAt = regions.indexOf('mine-status');
  assert.ok(targetAt >= 0 && statusAt > targetAt, 'mine-status sits after mine-target');

  // Exactly two semantic lines, no assembly switch, no override list / reasons.
  assert.equal(
    collect(status, (node) => node.props && node.props['data-mine-status-line'] !== undefined).length,
    2,
    'two fixed lines',
  );
  assert.equal(
    collect(tree, (node) => node.props && node.props['data-action'] === 'assembly-toggle').length,
    0,
    'the assembly switch stays in 「高级」',
  );
  assert.equal(collect(tree, (node) => node.props && node.props['data-region'] === 'overrides').length, 0);
  assert.equal(collect(tree, (node) => node.props && node.props['data-override-reason'] !== undefined).length, 0);

  // The assembly line reads the page scope and states both verdicts.
  assert.equal(status.props['data-mine-status-scope'], 'a3');
  assert.equal(status.props['data-mine-status-assembly'], 'notice');
  assert.equal(status.props['data-mine-status-read'], 'ready');
  const sep = page.zh.assemblyLayerSep;
  const expectedAssembly =
    `${page.zh.assemblyLayerAssembly}${sep}${page.zh.assemblyFirstAssembled} · `
    + `${page.zh.assemblyLayerDelivery}${sep}${fillText(page.zh.assemblyDeliveryDelivered, { op: page.zh.assemblyOpAppend })}`;
  assert.ok(hasText(status, expectedAssembly), 'the two-layer verdicts are both on screen');
  assert.deepEqual(assemblyReadsOf(page), [`${PATHS.assemblyStatus}?session=a3`], 'read in the page scope once');

  // The coverage line shows the two counts only.
  assert.equal(status.props['data-mine-status-layer'], 'user');
  assert.equal(status.props['data-mine-status-total'], '3');
  assert.equal(status.props['data-mine-status-ineffective'], '1');
  assert.ok(
    hasText(status, fillText(page.zh.mineStatusCoverage, { total: 3, ineffective: 1 })),
    'the coverage sentence carries both numbers',
  );
});

test('client: g-084 — the summary follows「查看范围」while「高级」keeps its own scope', async () => {
  const notices = {
    a3: assemblyNoticeFixture(),
    a1: assemblyNoticeFixture({
      kind: 'change',
      assembly: { state: 'not-read', assembled: false, digest: 'ffff', length: 0, expectedDigest: null },
      delivery: { state: 'unconfirmed', at: null, seq: null, surfaceOp: null, textMatched: null },
    }),
  };
  const page = makePage({
    useSessions: sessionsHook(WORKSPACE_SESSIONS),
    useWorkspaces: workspacesHook(workspacesFixture()),
    responses: defaultResponses({
      [PATHS.assemblyStatus]: (url) => perSessionAssembly(url, notices),
    }),
    enforceEffectDeps: true,
  });
  let tree = await page.flush();
  assert.ok(hasText(oneBy(tree, 'data-region', 'mine-status'), page.zh.assemblyFirstAssembled));

  scopeToggle(tree).props.onClick();
  tree = await page.flush();
  sessionOptions(tree).find((row) => row.props['data-session-id'] === 'a1').props.onClick();
  tree = await page.flush();
  const summary = oneBy(tree, 'data-region', 'mine-status');
  assert.equal(summary.props['data-mine-status-scope'], 'a1', 'the summary followed the page scope');
  assert.ok(hasText(summary, page.zh.assemblyChangeNotRead), 'and its verdict moved with it');
  assert.ok(hasText(summary, page.zh.assemblyDeliveryUnconfirmed));
  assert.equal(assemblyReadsOf(page).slice(-1)[0], `${PATHS.assemblyStatus}?session=a1`);

  // 「高级」opens on its own workspace selector (the current session), not the page scope.
  tree = await openTab(page, 'advanced', tree);
  assert.equal(oneBy(tree, 'data-region', 'advanced-scope').props['data-advanced-scope-value'], 'a3');
  assert.equal(assemblyReadsOf(page).slice(-1)[0], `${PATHS.assemblyStatus}?session=a3`);
  assert.equal(oneBy(tree, 'data-region', 'assembly-status').props['data-delivery-state'], 'delivered');

  // Both caches are separate: going back to 「我的 Prompt」 re-reads nothing.
  const before = assemblyReadsOf(page).length;
  tree = await openTab(page, 'mine', tree);
  assert.equal(oneBy(tree, 'data-region', 'mine-status').props['data-mine-status-scope'], 'a1');
  assert.equal(assemblyReadsOf(page).length, before, 'the mine cache kept its own scope');
});

test('client: g-084 —「详情」opens 「高级」on the summary’s session; global leaves it following', async () => {
  const notices = {
    a3: assemblyNoticeFixture(),
    a1: assemblyNoticeFixture({
      kind: 'change',
      assembly: { state: 'read', assembled: false, digest: 'ffff', length: 0, expectedDigest: null },
      delivery: { state: 'delivered', at: 1700000000200, seq: 13, surfaceOp: 'replace', textMatched: true },
    }),
  };
  const page = makePage({
    useSessions: sessionsHook(WORKSPACE_SESSIONS),
    useWorkspaces: workspacesHook(workspacesFixture()),
    responses: defaultResponses({
      [PATHS.assemblyStatus]: (url) => perSessionAssembly(url, notices),
    }),
    enforceEffectDeps: true,
  });
  let tree = await page.flush();
  scopeToggle(tree).props.onClick();
  tree = await page.flush();
  sessionOptions(tree).find((row) => row.props['data-session-id'] === 'a1').props.onClick();
  tree = await page.flush();

  clickButton(tree, { 'data-action': 'mine-status-detail' });
  tree = await page.flush();
  assert.equal(tabList(tree).props['data-active-tab'], 'advanced');
  assert.equal(
    oneBy(tree, 'data-region', 'advanced-scope').props['data-advanced-scope-value'],
    'a1',
    'the advanced selector was pinned to the summary’s session',
  );
  assert.equal(assemblyReadsOf(page).slice(-1)[0], `${PATHS.assemblyStatus}?session=a1`);
  assert.equal(oneBy(tree, 'data-region', 'assembly-status').props['data-delivery-state'], 'delivered');

  // A global page scope carries no session: 「高级」 keeps its own follow-current default.
  const globalPage = makePage({
    useSessions: sessionsHook(WORKSPACE_SESSIONS),
    useWorkspaces: workspacesHook(workspacesFixture()),
    responses: defaultResponses({
      [PATHS.assemblyStatus]: (url) => perSessionAssembly(url, notices),
    }),
  });
  let globalTree = await globalPage.flush();
  scopeToggle(globalTree).props.onClick();
  globalTree = await globalPage.flush();
  clickButton(globalTree, { 'data-action': 'session-pinned', 'data-pinned': 'global' });
  globalTree = await globalPage.flush();
  assert.equal(oneBy(globalTree, 'data-region', 'mine-status').props['data-mine-status-scope'], 'global');
  clickButton(globalTree, { 'data-action': 'mine-status-detail' });
  globalTree = await globalPage.flush();
  assert.equal(tabList(globalTree).props['data-active-tab'], 'advanced');
  assert.equal(
    oneBy(globalTree, 'data-region', 'advanced-scope').props['data-advanced-scope-value'],
    'a3',
    'without a page scope, 「高级」 still follows the current session',
  );
  assert.equal(assemblyReadsOf(globalPage).slice(-1)[0], `${PATHS.assemblyStatus}?session=a3`);
});

test('client: g-084 — a global scope says so, reads no other session, and still counts the layer', async () => {
  const page = makePage({
    useSessions: sessionsHook(WORKSPACE_SESSIONS),
    useWorkspaces: workspacesHook(workspacesFixture()),
    responses: defaultResponses(),
  });
  let tree = await page.flush();
  // First, the no-record case in a real session: no error, an explicit sentence.
  let status = oneBy(tree, 'data-region', 'mine-status');
  assert.equal(status.props['data-mine-status-assembly'], 'none');
  assert.ok(hasText(status, page.zh.mineStatusNoRecord));

  scopeToggle(tree).props.onClick();
  tree = await page.flush();
  clickButton(tree, { 'data-action': 'session-pinned', 'data-pinned': 'global' });
  const readsBefore = assemblyReadsOf(page).length;
  tree = await page.flush();
  status = oneBy(tree, 'data-region', 'mine-status');
  assert.equal(status.props['data-mine-status-scope'], 'global');
  assert.equal(status.props['data-mine-status-assembly'], 'global');
  assert.ok(hasText(status, page.zh.sessionGlobal), 'the global scope is stated');
  assert.equal(assemblyReadsOf(page).length, readsBefore, 'no session-less read, and no other session is borrowed');
  // Coverage still works, from the page-scoped user layer.
  assert.equal(status.props['data-mine-status-total'], '1');
  assert.equal(status.props['data-mine-status-ineffective'], '0');
  assert.ok(hasText(status, fillText(page.zh.mineStatusCoverage, { total: 1, ineffective: 0 })));
  assert.equal(markerOf(tree, 'data-render-state'), 'ok');

  // …and switching the **write target** to the workspace layer cannot make the
  // summary claim a workspace record it has no session for: the count stays the
  // user layer's (the workspace layer is unavailable in a global scope).
  clickTab(tree, 'mine-layer', 'workspace');
  tree = await page.flush();
  status = oneBy(tree, 'data-region', 'mine-status');
  assert.equal(oneBy(tree, 'data-region', 'mine-target').props['data-mine-target-layer'], 'workspace');
  assert.equal(status.props['data-mine-status-layer'], 'user', 'global coverage is the user layer’s');
  assert.equal(status.props['data-mine-status-total'], '1');
  assert.equal(assemblyReadsOf(page).length, readsBefore, 'and still no session-less / borrowed read');
});

test('client: g-084 — the two cleaners state what each one deletes', async () => {
  const page = makePage({
    responses: defaultResponses({
      [PATHS.overrides]: {
        payload: layeredOverrides([
          { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'stored text' },
          { name: 'project:alpha', action: 'replace', text: 'alpha overridden' },
        ]),
      },
    }),
  });
  let tree = await page.flush();
  clickButton(tree, { 'data-action': 'mine-reset' });
  tree = await page.flush();
  let body = oneBy(tree, 'data-region', 'confirm');
  assert.equal(body.props['data-confirm-kind'], 'mine-reset');
  assert.ok(hasText(body, fillText(page.zh.mineResetTitle, { layer: page.zh.ovUser })));
  assert.ok(hasText(body, page.zh.mineResetBody));
  assert.ok(hasText(body, '保留'), 'the mine cleaner says the other overrides survive');
  clickButton(body, { 'data-action': 'confirm-yes' });
  tree = await page.flush();
  assert.deepEqual(
    writeCalls(page).filter((call) => call.init.method === 'DELETE').map((call) => call.url),
    [`${PATHS.overrides}?layer=user&name=${encodeURIComponent(CUSTOM_SECTION_NAME)}`],
    'the route behaviour is unchanged: one named delete of the reserved section',
  );

  let advanced = await openAdvanced(page);
  clickButton(oneBy(advanced, 'data-region', 'layer-reset'), { 'data-action': 'reset-layer', 'data-layer': 'user' });
  advanced = await page.flush();
  body = oneBy(advanced, 'data-region', 'confirm');
  assert.equal(body.props['data-confirm-kind'], 'reset-layer');
  assert.ok(hasText(body, fillText(page.zh.resetLayerBody, { layer: page.zh.ovUser, count: 2 })));
  assert.ok(hasText(body, '包括「我的 Prompt」'), 'the whole-layer reset names My Prompt');
  assert.ok(hasText(body, page.zh.resetLegacyButton), 'and contrasts itself with the keeping cleaner');
  clickButton(body, { 'data-action': 'confirm-no' });
  advanced = await page.flush();

  clickButton(oneBy(advanced, 'data-region', 'layer-reset'), { 'data-action': 'legacy-clear', 'data-layer': 'user' });
  advanced = await page.flush();
  body = oneBy(advanced, 'data-region', 'confirm');
  assert.equal(body.props['data-confirm-kind'], 'legacy-clear');
  assert.ok(hasText(body, fillText(page.zh.resetLegacyBody, { layer: page.zh.ovUser, count: 1 })));
  assert.ok(hasText(body, '保留「我的 Prompt」'), 'the legacy cleaner says My Prompt is kept');
  assert.ok(hasText(body, page.zh.resetLayersLabel), 'and names the reset it is not');
});

test('client: g-084 — a failed summary read is stated, not disguised as “no observation”', async () => {
  const page = makePage({
    useSessions: sessionsHook(SESSIONS_STATE),
    responses: defaultResponses({
      [PATHS.assemblyStatus]: () => new Error('assembly read failed'),
    }),
  });
  const tree = await page.flush();
  const status = oneBy(tree, 'data-region', 'mine-status');
  assert.equal(status.props['data-mine-status-read'], 'error');
  assert.equal(status.props['data-mine-status-assembly'], 'error');
  assert.ok(hasText(status, page.zh.loadFailed), 'the failed read is named');
  assert.equal(hasText(status, page.zh.mineStatusNoRecord), false, 'and never reported as “nothing observed”');
});

test('client: g-084 — coverage follows the write target, the reserved entry’s applied flag, and shadowed names', async () => {
  const userEntries = [
    { name: 'project:alpha', action: 'replace', text: 'user alpha' },
    { name: 'user:only', action: 'replace', text: 'user only' },
    { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'user prompt' },
  ];
  const workspaceEntries = [
    { name: 'project:alpha', action: 'replace', text: 'ws alpha' },
    { name: 'extra:workspace', action: 'append', text: 'ws extra' },
    { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'ws prompt' },
  ];
  const sectionsFor = (reservedApplied) => [
    { name: 'project:alpha', index: 0, text: 'ws alpha', applied: true, overridable: true, reason: null, overrideLayer: 'workspace', action: 'replace', origin: 'registered' },
    { name: 'user:only', index: 1, text: 'user only', applied: true, overridable: true, reason: null, overrideLayer: 'user', action: 'replace', origin: 'registered' },
    { name: 'extra:workspace', index: 2, text: 'ws extra', applied: true, overridable: true, reason: null, overrideLayer: 'workspace', action: 'append', origin: 'appended' },
    { name: CUSTOM_SECTION_NAME, index: 3, text: 'ws prompt', applied: reservedApplied, overridable: true, reason: null, overrideLayer: 'workspace', action: 'replace', origin: 'registered' },
  ];
  const page = makePage({
    useSessions: sessionsHook(WORKSPACE_SESSIONS),
    useWorkspaces: workspacesHook(workspacesFixture()),
    responses: defaultResponses({
      [PATHS.overrides]: () => ({ payload: layeredOverrides(userEntries, workspaceEntries) }),
      [PATHS.snapshot]: (url) => {
        const payload = snapshotFixture({ effective: { sections: sectionsFor(url.includes('session=a1')) } });
        payload.layers.workspace = { enabled: true, path: '/work/alpha/.dsh-prompt-setting/overrides.json', reason: null };
        return { payload };
      },
    }),
  });
  let tree = await page.flush(); // page scope a3; write target user
  let status = oneBy(tree, 'data-region', 'mine-status');
  assert.equal(status.props['data-mine-status-layer'], 'user');
  assert.equal(status.props['data-mine-status-total'], '3');
  assert.equal(
    status.props['data-mine-status-ineffective'],
    '2',
    'user layer: alpha is shadowed by workspace + the reserved entry is not applied',
  );

  clickTab(tree, 'mine-layer', 'workspace');
  tree = await page.flush();
  status = oneBy(tree, 'data-region', 'mine-status');
  assert.equal(status.props['data-mine-status-layer'], 'workspace');
  assert.equal(status.props['data-mine-status-total'], '3', 'the workspace layer’s own three entries');
  assert.equal(
    status.props['data-mine-status-ineffective'],
    '1',
    'reserved applied=false counts; the two workspace entries applied=true do not',
  );

  // Switch the page scope to a1, whose snapshot says the reserved entry applied.
  scopeToggle(tree).props.onClick();
  tree = await page.flush();
  sessionOptions(tree).find((row) => row.props['data-session-id'] === 'a1').props.onClick();
  tree = await page.flush();
  status = oneBy(tree, 'data-region', 'mine-status');
  assert.equal(status.props['data-mine-status-layer'], 'workspace', 'the write target did not move');
  assert.equal(status.props['data-mine-status-total'], '3');
  assert.equal(status.props['data-mine-status-ineffective'], '0', 'reserved applied=true is not counted');

  clickTab(tree, 'mine-layer', 'user');
  tree = await page.flush();
  status = oneBy(tree, 'data-region', 'mine-status');
  assert.equal(status.props['data-mine-status-layer'], 'user');
  assert.equal(status.props['data-mine-status-total'], '3');
  assert.equal(
    status.props['data-mine-status-ineffective'],
    '2',
    'the user alpha and the user reserved entry are both shadowed by the workspace layer',
  );
});

test('client: g-084 — the user reserved entry is shadowed by workspace replace but stacked by append', async () => {
  const makeCoveragePage = (workspaceAction) => {
    const workspaceEntry =
      workspaceAction === 'hide'
        ? { name: CUSTOM_SECTION_NAME, action: 'hide' }
        : { name: CUSTOM_SECTION_NAME, action: workspaceAction, text: 'ws prompt' };
    return makePage({
      useSessions: sessionsHook(WORKSPACE_SESSIONS),
      useWorkspaces: workspacesHook(workspacesFixture()),
      responses: defaultResponses({
        [PATHS.overrides]: () => ({
          payload: layeredOverrides(
            [{ name: CUSTOM_SECTION_NAME, action: 'replace', text: 'user prompt' }],
            [workspaceEntry],
          ),
        }),
        [PATHS.snapshot]: () => ({
          payload: snapshotFixture({
            effective: {
              sections: [
                { name: CUSTOM_SECTION_NAME, index: null, text: workspaceAction === 'append' ? `user prompt${RESERVED_STACK_SEPARATOR}ws prompt` : workspaceAction === 'hide' ? '' : 'ws prompt', applied: true, overridable: true, reason: null, overrideLayer: 'workspace', action: workspaceAction === 'append' ? 'replace' : workspaceAction, origin: 'registered' },
              ],
            },
          }),
        }),
      }),
    });
  };
  for (const [workspaceAction, expected] of [['replace', '1'], ['hide', '1'], ['append', '0']]) {
    const page = makeCoveragePage(workspaceAction);
    const tree = await page.flush();
    const status = oneBy(tree, 'data-region', 'mine-status');
    assert.equal(status.props['data-mine-status-layer'], 'user');
    assert.equal(status.props['data-mine-status-total'], '1');
    assert.equal(
      status.props['data-mine-status-ineffective'],
      expected,
      workspaceAction === 'append'
        ? 'workspace append stacks the user text, so the user entry took effect'
        : 'workspace replace/hide shadows the user text, so the user entry did not take effect',
    );
  }
});

test('client: g-084 — returning to the same session after a global scope reads again', async () => {
  const page = makePage({
    useSessions: sessionsHook(WORKSPACE_SESSIONS),
    useWorkspaces: workspacesHook(workspacesFixture()),
    responses: defaultResponses({
      [PATHS.assemblyStatus]: () => ({
        payload: assemblyFixture({ session: 'a3', record: assemblyRecordFixture({ session: 'a3' }) }),
      }),
    }),
  });
  let tree = await page.flush();
  const a3Reads = () => assemblyReadsOf(page).filter((url) => url.includes('session=a3'));
  assert.equal(a3Reads().length, 1, 'the page scope read a3 on mount');
  assert.equal(oneBy(tree, 'data-region', 'mine-status').props['data-mine-status-read'], 'ready');

  scopeToggle(tree).props.onClick();
  tree = await page.flush();
  clickButton(tree, { 'data-action': 'session-pinned', 'data-pinned': 'global' });
  tree = await page.flush();
  assert.equal(oneBy(tree, 'data-region', 'mine-status').props['data-mine-status-scope'], 'global');

  scopeToggle(tree).props.onClick();
  tree = await page.flush();
  sessionOptions(tree).find((row) => row.props['data-session-id'] === 'a3').props.onClick();
  tree = await page.flush();
  const status = oneBy(tree, 'data-region', 'mine-status');
  assert.equal(a3Reads().length, 2, 'coming back to a3 must not reuse the invalidated read');
  assert.equal(status.props['data-mine-status-read'], 'ready', 'and must not rest on the idle frame');
  assert.equal(hasText(status, page.zh.loading), false, 'the summary is not stuck on loading');
});

test('client: g-084 —「详情」keeps a non-representative member session and a loose session', async () => {
  const notices = {
    a2: assemblyNoticeFixture({ id: 'n-a2' }),
    loose: assemblyNoticeFixture({ id: 'n-loose' }),
  };
  const makeDetailPage = () =>
    makePage({
      useSessions: sessionsHook(WORKSPACE_SESSIONS),
      useWorkspaces: workspacesHook(workspacesFixture()),
      responses: defaultResponses({
        [PATHS.assemblyStatus]: (url) => perSessionAssembly(url, notices),
      }),
      enforceEffectDeps: true,
    });
  const enterScope = async (page, id, groupKey) => {
    let tree = await page.flush();
    scopeToggle(tree).props.onClick();
    tree = await page.flush();
    if (groupKey !== null) {
      const header = scopeHeader(tree, groupKey);
      if (header.props['data-expanded'] === 'false') {
        clickNode(header, { stopPropagation() {} });
        tree = await page.flush();
      }
    }
    sessionOptions(tree).find((row) => row.props['data-session-id'] === id).props.onClick();
    return page.flush();
  };

  // a2 belongs to the current workspace but is not the workspace's representative id.
  const member = makeDetailPage();
  let tree = await enterScope(member, 'a2', null);
  clickButton(tree, { 'data-action': 'mine-status-detail' });
  tree = await member.flush();
  assert.equal(oneBy(tree, 'data-region', 'advanced-scope').props['data-advanced-scope-value'], 'a2');
  assert.equal(
    oneBy(tree, 'data-role', 'advanced-scope-summary-label').props.children,
    'Alpha repo · Alpha two',
    'the name names the pinned session, not just the workspace',
  );
  assert.equal(assemblyReadsOf(member).slice(-1)[0], `${PATHS.assemblyStatus}?session=a2`);

  // loose belongs to no workspace, so no option's sessionIds can claim it.
  const loose = makeDetailPage();
  tree = await enterScope(loose, 'loose', '');
  clickButton(tree, { 'data-action': 'mine-status-detail' });
  tree = await loose.flush();
  assert.equal(oneBy(tree, 'data-region', 'advanced-scope').props['data-advanced-scope-value'], 'loose');
  assert.equal(oneBy(tree, 'data-role', 'advanced-scope-summary-label').props.children, 'Loose session');
  assert.equal(assemblyReadsOf(loose).slice(-1)[0], `${PATHS.assemblyStatus}?session=loose`);
});

test('client: g-084 — the reserved entry counts only when its own text reaches the assembly', async () => {
  const effectiveFor = (text, action, layer = 'workspace') => ({
    name: CUSTOM_SECTION_NAME,
    index: null,
    text,
    applied: true,
    overridable: true,
    reason: null,
    overrideLayer: layer,
    action,
    origin: 'registered',
  });
  const makeStatusPage = (userReserved, workspaceReserved, effective) =>
    makePage({
      useSessions: sessionsHook(WORKSPACE_SESSIONS),
      useWorkspaces: workspacesHook(workspacesFixture()),
      responses: defaultResponses({
        [PATHS.overrides]: () => ({ payload: layeredOverrides([userReserved], [workspaceReserved]) }),
        [PATHS.snapshot]: () => {
          const payload = snapshotFixture({ effective: { sections: [effective] } });
          payload.layers.workspace = { enabled: true, path: '/work/alpha/.dsh-prompt-setting/overrides.json', reason: null };
          return { payload };
        },
      }),
    });
  const numbers = (tree) => {
    const status = oneBy(tree, 'data-region', 'mine-status');
    return [status.props['data-mine-status-total'], status.props['data-mine-status-ineffective']];
  };
  const toWorkspace = async (page, tree) => {
    clickTab(tree, 'mine-layer', 'workspace');
    return page.flush();
  };

  // 1. user layer stores a reserved entry with no text; workspace appends text.
  let page = makeStatusPage(
    { name: CUSTOM_SECTION_NAME, action: 'replace', text: '' },
    { name: CUSTOM_SECTION_NAME, action: 'append', text: 'ws prompt' },
    effectiveFor('ws prompt', 'replace'),
  );
  let tree = await page.flush();
  assert.deepEqual(numbers(tree), ['1', '1'], 'an empty user entry contributes no text');

  // 2. user layer hides the reserved section; workspace appends text.
  page = makeStatusPage(
    { name: CUSTOM_SECTION_NAME, action: 'hide' },
    { name: CUSTOM_SECTION_NAME, action: 'append', text: 'ws prompt' },
    effectiveFor('ws prompt', 'replace'),
  );
  tree = await page.flush();
  assert.deepEqual(numbers(tree), ['1', '1'], 'a user hide has no text to stack');

  // 3. workspace layer stores an empty reserved entry; user has text.
  page = makeStatusPage(
    { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'user prompt' },
    { name: CUSTOM_SECTION_NAME, action: 'replace', text: '' },
    effectiveFor('user prompt', 'replace', 'user'),
  );
  tree = await page.flush();
  tree = await toWorkspace(page, tree);
  assert.deepEqual(numbers(tree), ['1', '1'], 'the empty workspace entry did not take effect');

  // 4. both layers carry text and the workspace appends: both contribute.
  page = makeStatusPage(
    { name: CUSTOM_SECTION_NAME, action: 'replace', text: 'user prompt' },
    { name: CUSTOM_SECTION_NAME, action: 'append', text: 'ws prompt' },
    effectiveFor(`user prompt${RESERVED_STACK_SEPARATOR}ws prompt`, 'replace'),
  );
  tree = await page.flush();
  assert.deepEqual(numbers(tree), ['1', '0'], 'the user text is stacked, not shadowed');
  tree = await toWorkspace(page, tree);
  assert.deepEqual(numbers(tree), ['1', '0'], 'the workspace append contributes its own text');
});

// #endregion

// #region g-086: the resident assembly bar (`conversation.input.dock`)

/**
 * Render the `conversation.input.dock` entry the way the conversation shell
 * would: its own component, its own props, its own effects. The settings page is
 * not involved.
 * @param page - the page harness from {@link makePage}.
 * @param props - owner props (`session`, `barSessionId`, `openSettings`, …).
 * @returns `{registration, props, draw, flush}` for the registered bar.
 */
function makeAssemblyBar(page, props = {}) {
  const registration = page.mounted.registrations.find((entry) => entry.options.name === 'conversation.input.dock');
  assert.notEqual(registration, undefined, 'the assembly bar entry is registered');
  const bound = {
    t: (key) => dict(page.mounted.dictionaries, NS, key, page.language),
    // g-089: the bar's fallback poll is a real 20 s timer in production. This
    // harness floors **every** timer to ≤5 ms (the install poll needs that), so
    // an armed poll would read continuously and pollute the exact request-count
    // assertions below. Default off; the cases that really assert the poll run
    // their own `livePollMs` with an injected clock.
    livePollMs: 0,
    ...props,
  };
  const component = registration.component;
  const render = () => page.loaded.runtime.render(component, bound);
  return {
    registration,
    props: bound,
    draw: () => expandTree(render().tree),
    flush: async () => {
      const rendered = render();
      for (const effect of rendered.pending) effect();
      await settle();
      return expandTree(render().tree);
    },
    /**
     * One render plus its effects, **without** the second render `flush` adds.
     *
     * A case that drives a trigger through an effect (a status tick, a write
     * broadcast armed inside an effect) needs that: the second render would
     * consume the dependency change that the next step is supposed to act on.
     * It returns nothing — such cases assert on the transport, not on the tree.
     */
    step: async () => {
      const rendered = render();
      for (const effect of rendered.pending) effect();
      await settle();
    },
  };
}

/** Every five-region cell the bar drew, in tree order. */
function barRegions(tree) {
  return collect(
    tree,
    (node) => node.props && typeof node.props['data-region'] === 'string' && node.props['data-region'].startsWith('bar-'),
  );
}

/** One region cell by its `data-region`. */
function barRegionOf(tree, region) {
  const found = barRegions(tree).filter((node) => node.props['data-region'] === region);
  assert.equal(found.length, 1, `${region} is rendered exactly once`);
  return found[0];
}

/** One region's value node (`data-bar-value`). */
function barValueNodeOf(tree, region) {
  const value = collect(barRegionOf(tree, region), (node) => node.props && node.props['data-bar-value'] !== undefined);
  assert.equal(value.length, 1, `${region} carries one value cell`);
  return value[0];
}

/** One region's value text. */
function barValueOf(tree, region) {
  return barValueNodeOf(tree, region).props.children;
}

/** One region's label text (`data-bar-label`). */
function barLabelOf(tree, region) {
  const label = collect(barRegionOf(tree, region), (node) => node.props && node.props['data-bar-label'] !== undefined);
  assert.equal(label.length, 1, `${region} carries one label cell`);
  return label[0].props.children;
}

/** One button by its `data-action`. */
function barButtonOf(tree, action) {
  return collect(tree, (node) => node.type === 'button' && node.props && node.props['data-action'] === action);
}

test('client: the composer bar is a list entry, not a shadow, and it renders five data-region cells', async () => {
  const page = makePage({ primitives: 'throw', responses: defaultResponses() });
  const bar = makeAssemblyBar(page, { session: { sessionId: 's1' } });
  const tree = await bar.flush();
  // Registration contract: the bar appends to a list slot at an order that sits
  // after the shipped `todo` (0) / `queue` (20) entries and before nothing.
  assert.equal(bar.registration.options.name, 'conversation.input.dock');
  assert.equal(bar.registration.options.id, 'prompt-setting-assembly-bar');
  assert.equal(bar.registration.options.order, 30);
  assert.equal(bar.registration.options.locale, NS);
  // The root, and the five cells in display order.
  assert.equal(tree.props['data-region'], 'composer-assembly-bar');
  assert.equal(tree.props['data-composer-bar-state'], 'ready');
  assert.deepEqual(
    barRegions(tree).map((node) => node.props['data-region']),
    ['bar-sections', 'bar-user-layer', 'bar-workspace-layer', 'bar-assembly', 'bar-settings'],
  );
  // Five distinguishable hues, each preferring a Host theme token.
  const hues = barRegions(tree).map((node) => node.props['data-bar-hue']);
  assert.equal(new Set(hues).size, 5, '每个分区一种可区分色相');
  for (const hue of hues) assert.match(String(hue), /^var\(--dsw-alias-[a-z-]+/, '色相优先用宿主主题变量');
});

test('client: the bar states the page’s own numbers — sections, both layers, the key node', async () => {
  const responses = defaultResponses({
    [PATHS.assemblyStatus]: {
      payload: assemblyFixture({ record: { session: 's1', notice: assemblyNoticeFixture() } }),
    },
  });
  const page = makePage({ primitives: 'throw', responses });
  const zh = page.zh;
  const bar = makeAssemblyBar(page, { session: { sessionId: 's1' } });
  const tree = await bar.flush();
  // Region 1: `effective.sections.length` — the number「提示词总览」counts.
  assert.equal(barValueOf(tree, 'bar-sections'), String(snapshotFixture().effective.sections.length));
  // Region 2: the user layer's coverage — R3's short form in the cell, the
  // settings page's full sentence in the tooltip.
  assert.equal(
    barValueOf(tree, 'bar-user-layer'),
    zh.barCoverageShort.replace('{total}', '1').replace('{ineffective}', '0'),
  );
  assert.equal(
    barValueNodeOf(tree, 'bar-user-layer').props.title,
    zh.mineStatusCoverage.replace('{total}', '1').replace('{ineffective}', '0'),
    '完整句进 title（R3）',
  );
  assert.equal(barLabelOf(tree, 'bar-user-layer'), zh.barUserLabel, 'bar 专用短 label');
  assert.equal(barRegionOf(tree, 'bar-user-layer').props['data-tone'], 'normal');
  // Region 3: the fixture's workspace layer is disabled — that is not "zero
  // overrides", so the cell says so and colours it as a warning.
  assert.equal(barValueOf(tree, 'bar-workspace-layer'), zh.stDisabled);
  assert.equal(barRegionOf(tree, 'bar-workspace-layer').props['data-tone'], 'warn');
  // Region 4: a two-word summary whose tooltip keeps both full verdicts.
  const verdicts = [
    `${zh.assemblyLayerAssembly}${zh.assemblyLayerSep}${zh.assemblyFirstAssembled}`,
    `${zh.assemblyLayerDelivery}${zh.assemblyLayerSep}${zh.assemblyDeliveryDelivered.replace('{op}', zh.assemblyOpAppend)}`,
  ].join(' · ');
  assert.equal(barValueOf(tree, 'bar-assembly'), zh.barSummaryDelivered);
  assert.equal(barValueNodeOf(tree, 'bar-assembly').props.title, verdicts, '完整两句在 tooltip 里（g-086 R2）');
  assert.equal(barRegionOf(tree, 'bar-assembly').props['data-tone'], 'normal');
  // The short label, not the settings page's heading — that key is still used there.
  assert.equal(barLabelOf(tree, 'bar-assembly'), zh.barAssemblyLabel);
});

test('client: a ready layer reports its own coverage, including what did not take effect', async () => {
  const snapshot = snapshotFixture();
  snapshot.effective.sections.push({
    name: 'project:beta',
    index: 4,
    text: 'beta workspace',
    applied: true,
    overridable: true,
    reason: null,
    overrideLayer: 'workspace',
    action: 'replace',
    origin: 'registered',
  });
  snapshot.layers.workspace = { enabled: true, path: '/ws/.dsh/prompt-setting/overrides.json', reason: null };
  const overrides = overridesFixture({
    workspace: {
      layer: 'workspace',
      enabled: true,
      path: '/ws/.dsh/prompt-setting/overrides.json',
      reason: null,
      overrides: [
        { name: 'project:beta', action: 'replace', text: 'beta workspace' },
        { name: 'never:there', action: 'replace', text: 'x' },
      ],
    },
  });
  const responses = defaultResponses({
    [PATHS.snapshot]: { payload: snapshot },
    [PATHS.overrides]: { payload: overrides },
  });
  const page = makePage({ primitives: 'throw', responses });
  const zh = page.zh;
  const bar = makeAssemblyBar(page, { session: { sessionId: 's1' } });
  const tree = await bar.flush();
  // Two stored entries, one of which has no target in the assembly.
  assert.equal(
    barValueOf(tree, 'bar-workspace-layer'),
    zh.barCoverageShort.replace('{total}', '2').replace('{ineffective}', '1'),
  );
  assert.equal(
    barValueNodeOf(tree, 'bar-workspace-layer').props.title,
    zh.mineStatusCoverage.replace('{total}', '2').replace('{ineffective}', '1'),
  );
  assert.equal(barLabelOf(tree, 'bar-workspace-layer'), zh.barWorkspaceLabel);
  assert.equal(barRegionOf(tree, 'bar-workspace-layer').props['data-tone'], 'warn', '有未生效条目就是警告色');
  // No key node observed: the settings page's own「no record」sentence.
  assert.equal(barValueOf(tree, 'bar-assembly'), zh.barSummaryNone);
  assert.equal(barRegionOf(tree, 'bar-assembly').props['data-tone'], 'unknown');
});

test('client: the bar reads nothing without a Session, and still shows every entry', async () => {
  const page = makePage({ primitives: 'throw', responses: defaultResponses() });
  const bar = makeAssemblyBar(page, {});
  const tree = await bar.flush();
  assert.equal(tree.props['data-composer-bar-state'], 'no-session');
  assert.equal(page.router.calls.length, 0, '无会话：一次请求都不发');
  assert.equal(barValueOf(tree, 'bar-sections'), page.zh.barNoSession);
  assert.equal(barValueOf(tree, 'bar-assembly'), page.zh.barNoSession);
  assert.equal(barButtonOf(tree, 'composer-bar-settings').length, 1, '没有会话，入口也不消失');
  // A Session id handed over by the slot's own inject face is a second seat.
  bar.props.barSessionId = 's9';
  const second = await bar.flush();
  assert.equal(second.props['data-composer-bar-state'], 'ready');
  assert.equal(page.router.calls.length, 3, '两个座位任意一个给出 id，就按该会话读三条数据');
  assert.deepEqual(
    page.router.calls.map((call) => call.url.split('?')[1]),
    ['session=s9', 'session=s9', 'session=s9'],
  );
});

test('client: a Host that never declares conversation.input.dock loses the bar, not the plugin', () => {
  const { module } = loadClient('throw');
  const { registeredSlots, registrations } = mountClient(module, 'full', {
    declaredSlots: ['settings.section'],
  });
  // `slots.inject` was asked for all five names (g-097 added the inspector's two); only the declared one called back.
  assert.deepEqual([...registeredSlots], ['settings.section', 'settings.section.icon', 'conversation.input.dock', 'conversation.input.left', 'shell.overlay']);
  assert.deepEqual(
    registrations.map((entry) => entry.options.name),
    ['settings.section'],
    '未声明该插槽：不注册、不抛错、没有任何副作用',
  );
});

test('client: the settings entry stays visible and explains the Host gap instead of failing silently', async () => {
  const page = makePage({ primitives: 'throw', responses: defaultResponses() });
  const bar = makeAssemblyBar(page, { session: { sessionId: 's1' } });
  let tree = await bar.flush();
  assert.equal(collect(tree, (node) => node.props && node.props['data-region'] === 'bar-settings-hint').length, 0);
  const [button] = barButtonOf(tree, 'composer-bar-settings');
  assert.notEqual(button, undefined, 'the entry is a real button');
  button.props.onClick();
  tree = bar.draw();
  const hint = collect(tree, (node) => node.props && node.props['data-region'] === 'bar-settings-hint');
  assert.equal(hint.length, 1, '点击后给出可见的降级提示');
  assert.equal(hint[0].props.children, page.zh.barSettingsFallback);
  assert.equal(barButtonOf(tree, 'composer-bar-settings').length, 1, '入口仍然可见，不静默失效');
  assert.equal(page.router.calls.length, 3, '入口不写任何配置（仍只有三条读）');
});

test('client: a Host that does expose an opener gets it called, with no fallback sentence', async () => {
  const page = makePage({ primitives: 'throw', responses: defaultResponses() });
  let opened = 0;
  const bar = makeAssemblyBar(page, {
    session: { sessionId: 's1' },
    openSettings: () => {
      opened += 1;
    },
  });
  let tree = await bar.flush();
  const [button] = barButtonOf(tree, 'composer-bar-settings');
  button.props.onClick();
  tree = bar.draw();
  assert.equal(opened, 1, '宿主给了 openSettings 就调用它（未来能力自动升级）');
  assert.equal(collect(tree, (node) => node.props && node.props['data-region'] === 'bar-settings-hint').length, 0);
});

test('client: the bar reads per Session, not per render, and its refresh re-reads', async () => {
  const page = makePage({ primitives: 'throw', responses: defaultResponses(), enforceEffectDeps: true });
  const bar = makeAssemblyBar(page, { session: { sessionId: 's1' } });
  await bar.flush();
  assert.equal(page.router.calls.length, 3, 'snapshot + overrides + assembly-status');
  assert.deepEqual(
    page.router.calls.map((call) => call.url.split('?')[0]),
    [PATHS.snapshot, PATHS.overrides, PATHS.assemblyStatus],
  );
  // The same Session re-rendered: no second read.
  await bar.flush();
  assert.equal(page.router.calls.length, 3, '同一会话的重复渲染不重读');
  // A different Session: the old verdicts must not survive.
  bar.props.session = { sessionId: 's2' };
  await bar.flush();
  assert.equal(page.router.calls.length, 6);
  assert.deepEqual(
    page.router.calls.slice(3).map((call) => call.url.split('?')[1]),
    ['session=s2', 'session=s2', 'session=s2'],
  );
  // The explicit refresh button is the only other trigger.
  const [refresh] = barButtonOf(bar.draw(), 'composer-bar-refresh');
  assert.notEqual(refresh, undefined, 'refresh is a visible control');
  refresh.props.onClick();
  await bar.flush();
  assert.equal(page.router.calls.length, 9, '刷新只重读，不写任何东西');
  assert.deepEqual(
    page.router.calls.filter((call) => call.init && call.init.method !== undefined),
    [],
    '状态栏只读：没有任何写请求',
  );
});

test('client: the two new locale keys are symmetric and translated', () => {
  const page = makePage({ primitives: 'throw', responses: defaultResponses() });
  const zh = page.mounted.dictionaries[0].dict.zh;
  const en = page.mounted.dictionaries[0].dict.en;
  for (const key of ['barNoSession', 'barSettingsFallback']) {
    assert.equal(typeof zh[key], 'string', `${key} has zh copy`);
    assert.equal(typeof en[key], 'string', `${key} has en copy`);
    assert.notEqual(zh[key], en[key], `${key} is actually translated`);
    assert.ok(en[key].length > 0 && !/[\u4e00-\u9fff]/.test(en[key]), `${key} en copy carries no CJK`);
  }
});

/** One settings-panel DOM double: a nav row whose text is `label`, and a click counter. */
function fakeSettingsDocument(options = {}) {
  const state = { clicks: 0, pane: null };
  const label = options.label === undefined ? 'Prompt settings' : options.label;
  const button = {
    textContent: label,
    click: () => {
      state.clicks += 1;
    },
  };
  const pane = {
    querySelectorAll: (selector) => (selector === 'nav button' ? [button] : []),
  };
  state.pane = options.ready === false ? null : pane;
  const doc = {
    querySelector: (selector) => (selector === '[data-shortcut-modal="settings"]' ? state.pane : null),
  };
  return { doc, state, button, pane };
}

test('client: the bar invokes the Host command `settings.open` through the shortcuts registry (g-086 R1)', () => {
  const { module } = loadClient('throw');
  const calls = [];
  const ctx = {
    locale: { register() {}, bind: () => (key) => key },
    slots: {
      inject() {},
      register() {
        return () => {};
      },
    },
    get(name) {
      if (name !== 'shortcuts') return undefined;
      return {
        invoke: (...args) => {
          calls.push(args);
        },
      };
    },
    effect(fn) {
      fn();
    },
  };
  module.apply(ctx);
  // The apply-level opener is a closure over `ctx.get('shortcuts')`; it is not
  // exported, so it is reached the way the entry reaches it — through the
  // registration's inject face.
  const { registrations } = mountClient(module, 'full', {});
  assert.equal(registrations.length > 0, true);
  const policy = module.__internals.composerBar;
  // Pure half: the exact command and context the registry documents.
  assert.equal(policy.invokeSettingsShortcut({ invoke: (...args) => calls.push(args) }), true);
  assert.equal(calls.length, 1, 'invoke 被调用一次');
  assert.equal(calls[0][0], 'settings.open', '命令 id');
  assert.equal(calls[0][1].region, 'page');
  assert.equal(calls[0][1].modal, null, 'modal=null 才会执行打开动作（而非 blocked）');
  assert.equal(calls[0][1].target, null);
  // Missing / throwing services degrade to false, never to a throw.
  assert.equal(policy.invokeSettingsShortcut(null), false);
  assert.equal(policy.invokeSettingsShortcut({}), false);
  assert.equal(
    policy.invokeSettingsShortcut({
      invoke: () => {
        throw new Error('registry refused');
      },
    }),
    false,
  );
});

test('client: the settings entry aims at its own nav row when the panel is already open', async () => {
  const page = makePage({ primitives: 'throw', responses: defaultResponses() });
  const fake = fakeSettingsDocument({ label: page.zh.nav });
  const bar = makeAssemblyBar(page, {
    session: { sessionId: 's1' },
    document: fake.doc,
    invokeSettingsShortcut: () => true,
  });
  let tree = await bar.flush();
  const [button] = barButtonOf(tree, 'composer-bar-settings');
  button.props.onClick();
  tree = bar.draw();
  assert.equal(fake.state.clicks, 1, '面板已在：立即点击本插件那一行 nav');
  assert.equal(collect(tree, (node) => node.props && node.props['data-region'] === 'bar-settings-hint').length, 0);
  assert.equal(page.router.calls.length, 3, '打开设置不改状态栏自己的读');
});

test('client: no opener path degrades visibly, and a throwing opener is not a broken click', async () => {
  const page = makePage({ primitives: 'throw', responses: defaultResponses() });
  // 1. nothing available
  const bar = makeAssemblyBar(page, { session: { sessionId: 's1' } });
  let tree = await bar.flush();
  barButtonOf(tree, 'composer-bar-settings')[0].props.onClick();
  tree = bar.draw();
  assert.equal(collect(tree, (node) => node.props && node.props['data-region'] === 'bar-settings-hint').length, 1);
  // 2. the shortcut service is there but throws: still a visible hint, no throw
  const throwing = makeAssemblyBar(page, {
    session: { sessionId: 's1' },
    invokeSettingsShortcut: () => {
      throw new Error('shortcuts broke');
    },
  });
  tree = await throwing.flush();
  throwing.props.document = { querySelector: () => null };
  barButtonOf(tree, 'composer-bar-settings')[0].props.onClick();
  tree = throwing.draw();
  assert.equal(collect(tree, (node) => node.props && node.props['data-region'] === 'bar-settings-hint').length, 1);
});

test('client: the bounded aim clicks a late panel once, and stops at its 800 ms deadline', () => {
  const policy = pagePolicy();
  // A. panel appears after the first look: the observer's flush finds it.
  const late = fakeSettingsDocument({ ready: false, label: 'Prompt 管理' });
  const listeners = [];
  class FakeObserver {
    constructor(callback) {
      this.callback = callback;
      this.disconnects = 0;
      listeners.push(this);
    }
    observe() {}
    disconnect() {
      this.disconnects += 1;
    }
  }
  const timers = [];
  let stopped = null;
  const stop = policy.aimAtSection({
    document: late.doc,
    label: 'Prompt 管理',
    MutationObserver: FakeObserver,
    raf: (run) => {
      run();
      return 1;
    },
    setTimeout: (fn) => {
      timers.push(fn);
      return timers.length;
    },
    clearTimeout: () => {},
  });
  stopped = stop;
  assert.equal(late.state.clicks, 0, '第一次看时面板还没出现');
  assert.equal(listeners.length, 1, '只挂一个 observer');
  late.state.pane = late.pane;
  listeners[0].callback();
  assert.equal(late.state.clicks, 1, '面板出现后点击一次');
  assert.equal(listeners[0].disconnects, 1, '命中后断开 observer');
  stopped();
  stopped();
  assert.equal(listeners[0].disconnects, 1, 'stopper 幂等');

  // B. nothing ever appears: the deadline stops the wait, and a later mutation
  //    is not looked at again (the observer is disconnected, the flag is set).
  const never = fakeSettingsDocument({ ready: false, label: 'Prompt 管理' });
  const secondListeners = [];
  class SecondObserver {
    constructor(callback) {
      this.callback = callback;
      this.disconnects = 0;
      secondListeners.push(this);
    }
    observe() {}
    disconnect() {
      this.disconnects += 1;
    }
  }
  const deadlines = [];
  policy.aimAtSection({
    document: never.doc,
    label: 'Prompt 管理',
    MutationObserver: SecondObserver,
    raf: (run) => {
      run();
      return 1;
    },
    setTimeout: (fn, ms) => {
      deadlines.push({ fn, ms });
      return 1;
    },
    clearTimeout: () => {},
  });
  assert.equal(deadlines.length, 1);
  assert.equal(deadlines[0].ms, policy.AIM_TIMEOUT_MS);
  assert.equal(deadlines[0].ms, 800, '总超时 800ms');
  deadlines[0].fn();
  assert.equal(secondListeners[0].disconnects, 1, '超时后断开 observer');
  secondListeners[0].callback();
  assert.equal(never.state.clicks, 0, '超时后的 DOM 变动不再触发点击');
});

function pagePolicy() {
  const { module } = loadClient('throw');
  return module.__internals.composerBar;
}

/** A shortcuts-service double: the public catalog plus an optional private registry. */
function fakeShortcutService(over = {}) {
  const dispatched = [];
  const invoked = [];
  const binding = over.binding === undefined ? { code: 'Comma', modifiers: ['meta', 'alt'] } : over.binding;
  const view = {
    dispatchEvent: (event) => {
      dispatched.push(event);
      return true;
    },
  };
  if (over.KeyboardEvent !== false) {
    view.KeyboardEvent = class {
      constructor(type, init) {
        this.type = type;
        this.init = init;
      }
    };
  }
  const service = {
    catalog: {
      getSnapshot: () => (over.catalog === undefined ? [{ id: 'settings.open', binding }] : over.catalog),
    },
  };
  if (over.registry !== false) {
    service.registry = {
      invoke: (...args) => {
        invoked.push(args);
      },
    };
  }
  return { service, view, dispatched, invoked };
}

test('client: the entry presses the Host shortcut built from the public catalog (g-086 R2)', () => {
  const policy = pagePolicy();
  const fake = fakeShortcutService();
  assert.equal(policy.dispatchSettingsShortcut({ shortcuts: fake.service, window: fake.view }), 'key');
  assert.equal(fake.dispatched.length, 1, '一个真实 KeyboardEvent 被派发');
  const event = fake.dispatched[0];
  assert.equal(event.type, 'keydown');
  assert.equal(event.init.code, 'Comma');
  assert.equal(event.init.ctrlKey, false, 'control 不在 binding 里');
  assert.equal(event.init.altKey, true);
  assert.equal(event.init.shiftKey, false);
  assert.equal(event.init.metaKey, true);
  assert.equal(event.init.bubbles, true);
  assert.equal(event.init.cancelable, true);
  assert.equal(fake.invoked.length, 0, '公开通道成功时不动私有 registry');
  // A different binding really changes the event — not a hard-coded combination.
  const other = fakeShortcutService({ binding: { code: 'Comma', modifiers: ['control', 'shift'] } });
  policy.dispatchSettingsShortcut({ shortcuts: other.service, window: other.view });
  assert.equal(other.dispatched[0].init.ctrlKey, true);
  assert.equal(other.dispatched[0].init.shiftKey, true);
  assert.equal(other.dispatched[0].init.metaKey, false);
  assert.equal(other.dispatched[0].init.altKey, false);
});

test('client: catalog gaps fall back to the private registry, then to an explicit none (g-086 R2)', () => {
  const policy = pagePolicy();
  const noBinding = fakeShortcutService({ binding: null });
  assert.equal(policy.dispatchSettingsShortcut({ shortcuts: noBinding.service, window: noBinding.view }), 'invoke');
  assert.equal(noBinding.invoked.length, 1);
  assert.equal(noBinding.invoked[0][0], 'settings.open');
  assert.equal(noBinding.invoked[0][1].modal, null, 'modal=null 才会执行打开动作');
  const noCatalog = fakeShortcutService({ catalog: null });
  assert.equal(policy.dispatchSettingsShortcut({ shortcuts: noCatalog.service, window: noCatalog.view }), 'invoke');
  const noCtor = fakeShortcutService({ KeyboardEvent: false });
  assert.equal(policy.dispatchSettingsShortcut({ shortcuts: noCtor.service, window: noCtor.view }), 'invoke');
  const bare = fakeShortcutService({ catalog: null, registry: false });
  assert.equal(policy.dispatchSettingsShortcut({ shortcuts: bare.service, window: bare.view }), 'none');
  assert.equal(policy.dispatchSettingsShortcut({ shortcuts: null, window: null }), 'none', '服务缺失不抛错');
});

test('client: the aim deadline reports a missing panel, and stays quiet when only the row is missing', () => {
  const policy = pagePolicy();
  let deadline = null;
  let timedOut = 0;
  policy.aimAtSection({
    document: { querySelector: () => null, body: {} },
    label: 'x',
    MutationObserver: null,
    raf: null,
    setTimeout: (fn) => {
      deadline = fn;
      return 1;
    },
    clearTimeout: () => {},
    onTimeout: () => {
      timedOut += 1;
    },
  });
  deadline();
  assert.equal(timedOut, 1, '面板没出现 ⇒ 明确提示');
  let second = null;
  let timedOutSecond = 0;
  policy.aimAtSection({
    document: { querySelector: () => ({ querySelectorAll: () => [] }), body: {} },
    label: 'x',
    MutationObserver: null,
    raf: null,
    setTimeout: (fn) => {
      second = fn;
      return 1;
    },
    clearTimeout: () => {},
    onTimeout: () => {
      timedOutSecond += 1;
    },
  });
  second();
  assert.equal(timedOutSecond, 0, '面板已打开：行没匹配到不算失败');
});

test('client: the settings entry opens through the slot face, then aims at its own row', async () => {
  const page = makePage({ primitives: 'throw', responses: defaultResponses() });
  const fake = fakeSettingsDocument({ label: page.zh.nav });
  let opened = 0;
  const bar = makeAssemblyBar(page, {
    session: { sessionId: 's1' },
    document: fake.doc,
    openSettingsByShortcut: () => {
      opened += 1;
      return 'key';
    },
  });
  let tree = await bar.flush();
  barButtonOf(tree, 'composer-bar-settings')[0].props.onClick();
  tree = bar.draw();
  assert.equal(opened, 1, 'face 提供的打开链被调用一次');
  assert.equal(fake.state.clicks, 1, '打开后面板出现，本插件那一行被点击');
  assert.equal(collect(tree, (node) => node.props && node.props['data-region'] === 'bar-settings-hint').length, 0);
});

test('client: a click that opens nothing shows the fallback after the deadline (g-086 R2)', async () => {
  const page = makePage({ primitives: 'throw', responses: defaultResponses() });
  const bar = makeAssemblyBar(page, {
    session: { sessionId: 's1' },
    document: { querySelector: () => null, body: {} },
    openSettingsByShortcut: () => 'key',
  });
  let tree = await bar.flush();
  barButtonOf(tree, 'composer-bar-settings')[0].props.onClick();
  tree = bar.draw();
  assert.equal(
    collect(tree, (node) => node.props && node.props['data-region'] === 'bar-settings-hint').length,
    0,
    '点击当下不提示（先给面板时间）',
  );
  await new Promise((resolve) => {
    setTimeout(resolve, 30);
  });
  tree = bar.draw();
  assert.equal(
    collect(tree, (node) => node.props && node.props['data-region'] === 'bar-settings-hint').length,
    1,
    '超时仍无面板 ⇒ 提示可见，点击不显得没反应',
  );
});

test('client: the bar borrows the Host dock’s width rule, with the surface on an inner box', async () => {
  const page = makePage({ primitives: 'throw', responses: defaultResponses() });
  const bar = makeAssemblyBar(page, { session: { sessionId: 's1' } });
  const tree = await bar.flush();
  const style = tree.props.style;
  assert.equal(style.boxSizing, 'border-box');
  assert.match(style.width, /--dsh-composer-side-clearance/, '宽度与会话输入框同一条规则');
  assert.match(style.width, /--dsh-composer-dock-inset/);
  assert.match(style.maxWidth, /--dsh-composer-card-max-width/, 'max-width 由卡片变量约束 ⇒ 侧栏自适应');
  assert.equal(style.margin, '0 auto 6px');
  assert.match(style.padding, /--dsh-composer-dock-inset/);
  assert.equal(style.flex, 'none');
  const surface = collect(tree, (node) => node.props && node.props['data-composer-bar-surface'] !== undefined);
  assert.equal(surface.length, 1);
  assert.equal(surface[0].props.style.padding, '5px 12px', '内边距在内层，不破坏对齐');
  assert.equal(surface[0].props.style.borderRadius, 999, 'R4：整条是胶囊');
});

test('client: the bar never wraps — narrow widths shrink and ellipsize instead (g-086 R3)', async () => {
  const page = makePage({ primitives: 'throw', responses: defaultResponses() });
  const bar = makeAssemblyBar(page, { session: { sessionId: 's1' } });
  const tree = await bar.flush();
  const surface = collect(tree, (node) => node.props && node.props['data-composer-bar-surface'] !== undefined)[0];
  assert.equal(surface.props.style.flexWrap, 'nowrap', '绝不折行');
  assert.equal(surface.props.style.gap, 12, 'R4：分区间距；仍不折行');
  for (const node of barRegions(tree)) {
    assert.equal(node.props.style.minWidth, 0, `${node.props['data-region']} 可收缩`);
    if (node.props['data-region'] === 'bar-settings') {
      assert.equal(node.props.style.flex, '0 0 auto', '设置入口不被压缩');
      assert.equal(node.props.style.marginLeft, 'auto', '入口永远在行尾');
    } else {
      assert.equal(node.props.style.flex, '0 1 auto', `${node.props['data-region']} 可收缩不可扩张`);
    }
  }
  for (const region of ['bar-sections', 'bar-user-layer', 'bar-workspace-layer', 'bar-assembly']) {
    const value = barValueNodeOf(tree, region);
    assert.equal(value.props.style.flex, '0 1 auto');
    assert.equal(value.props.style.minWidth, 0);
    assert.equal(value.props.style.maxWidth, 'none', '宽度由容器决定，不再是固定上限');
    assert.equal(value.props.style.textOverflow, 'ellipsis');
  }
});

test('client: below 640px the bar switches to its compact form (labels off, values short)', async () => {
  const page = makePage({ primitives: 'throw', responses: defaultResponses() });
  const policy = page.loaded.module.__internals.composerBar;
  assert.equal(policy.COMPACT_WIDTH, 640);
  assert.equal(policy.densityOf(639), 'compact');
  assert.equal(policy.densityOf(640), 'full');
  assert.equal(policy.densityOf(null), 'full', '未知宽度先按 full，行本来就 nowrap');
  // A case can hand the measured width in; the real component gets it from
  // ResizeObserver on the root.
  const bar = makeAssemblyBar(page, { session: { sessionId: 's1' }, barWidth: 560 });
  const tree = await bar.flush();
  assert.deepEqual(
    barRegions(tree).map((node) => node.props['data-region']),
    ['bar-sections', 'bar-user-layer', 'bar-workspace-layer', 'bar-assembly', 'bar-settings'],
  );
  const labels = collect(tree, (node) => node.props && node.props['data-bar-label'] !== undefined);
  assert.equal(labels.length, 0, '紧凑态隐藏所有 label（只留色条+值）');
  // Every region still draws a value cell, and the entry is still there.
  for (const region of ['bar-sections', 'bar-user-layer', 'bar-workspace-layer', 'bar-assembly']) {
    assert.equal(typeof barValueOf(tree, region), 'string');
  }
  assert.equal(barButtonOf(tree, 'composer-bar-settings').length, 1);
  // The full-width render keeps the labels, so the switch is really conditional.
  // A fresh page: the hooks double keeps one state cell per component instance,
  // so the same runtime cannot host a second "first render" with another width.
  const widePage = makePage({ primitives: 'throw', responses: defaultResponses() });
  const wide = makeAssemblyBar(widePage, { session: { sessionId: 's1' }, barWidth: 900 });
  const wideTree = await wide.flush();
  assert.equal(collect(wideTree, (node) => node.props && node.props['data-bar-label'] !== undefined).length, 4);
});


test('client: the bar is an icon strip — brand, four cells, gear — with no colour strip (g-086 R4)', async () => {
  const page = makePage({ primitives: 'throw', responses: defaultResponses() });
  const bar = makeAssemblyBar(page, { session: { sessionId: 's1' } });
  const tree = await bar.flush();
  const iconsIn = (node) => collect(node, (item) => item.props && typeof item.props['data-bar-icon'] === 'string');

  // The brand seat: a coloured glyph plus the plugin's name (reuses `nav`).
  const brand = collect(tree, (node) => node.props && node.props['data-bar-brand'] !== undefined);
  assert.equal(brand.length, 1, '最左侧品牌区');
  const brandName = collect(brand[0], (node) => node.props && node.props['data-bar-brand-name'] !== undefined);
  assert.equal(brandName.length, 1);
  assert.equal(brandName[0].props.children, page.zh.nav, '品牌文案复用 nav 键（无新 locale 键）');

  // Four region glyphs, each `currentColor`-stroked at the region's hue.
  const expected = {
    'bar-sections': 'sections',
    'bar-user-layer': 'user',
    'bar-workspace-layer': 'workspace',
    'bar-assembly': 'assembly',
  };
  for (const [region, name] of Object.entries(expected)) {
    const regionNode = barRegionOf(tree, region);
    const glyphs = iconsIn(regionNode);
    assert.equal(glyphs.length, 1, `${region} 恰好一个图标`);
    const svg = glyphs[0];
    assert.equal(svg.props['data-bar-icon'], name);
    assert.equal(svg.props.stroke, 'currentColor', 'stroke 继承颜色');
    assert.equal(svg.props.fill, 'none');
    assert.equal(svg.props.width, 16);
    assert.equal(svg.props.height, 16);
    assert.equal(svg.props.viewBox, '0 0 24 24');
    assert.equal(svg.props.style.color, regionNode.props['data-bar-hue'], '图标色 = 分区色相');
    assert.equal(regionNode.props.style.borderLeft, undefined, 'R4：去掉 3px 色条');
  }
  // The trailing action cell holds the refresh glyph then the gear.
  assert.deepEqual(
    iconsIn(barRegionOf(tree, 'bar-settings')).map((node) => node.props['data-bar-icon']),
    ['refresh', 'settings'],
  );

  // The settings entry is a bare gear with an accessible name — no bordered pill.
  const [gear] = barButtonOf(tree, 'composer-bar-settings');
  assert.notEqual(gear, undefined);
  assert.equal(gear.type, 'button');
  assert.equal(gear.props['aria-label'], page.zh.nav, 'aria-label 非空');
  assert.equal(gear.props.style.border, 'none');
  assert.equal(gear.props.style.background, 'transparent');
  assert.equal(gear.props.style.borderRadius, 0);

  // Compact mode keeps every glyph and drops the words (labels + brand name).
  const compactPage = makePage({ primitives: 'throw', responses: defaultResponses() });
  const compactBar = makeAssemblyBar(compactPage, { session: { sessionId: 's1' }, barWidth: 560 });
  const compactTree = await compactBar.flush();
  assert.equal(collect(compactTree, (node) => node.props && node.props['data-bar-brand-name'] !== undefined).length, 0);
  assert.equal(collect(compactTree, (node) => node.props && node.props['data-bar-label'] !== undefined).length, 0);
  for (const region of Object.keys(expected)) {
    assert.equal(iconsIn(barRegionOf(compactTree, region)).length, 1, `${region} 紧凑态仍有图标`);
  }
});

test('client: the settings glyph is a real gear — an outline path plus a centre circle (g-086 R5)', async () => {
  const page = makePage({ primitives: 'throw', responses: defaultResponses() });
  const bar = makeAssemblyBar(page, { session: { sessionId: 's1' } });
  const tree = await bar.flush();
  const gear = collect(barRegionOf(tree, 'bar-settings'), (node) => node.props && node.props['data-bar-icon'] === 'settings')[0];
  assert.notEqual(gear, undefined);
  const shapes = collect(gear, (node) => node.type === 'path' || node.type === 'circle');
  assert.equal(shapes.length, 2, 'lucide 齿轮：外圈齿廓 + 中心圆');
  assert.equal(shapes[0].type, 'path');
  assert.equal(shapes[1].type, 'circle');
  assert.deepEqual(
    [shapes[1].props.cx, shapes[1].props.cy, shapes[1].props.r],
    [12, 12, 3],
    '中心圆在 24×24 网格中心',
  );
  assert.equal(gear.props.stroke, 'currentColor');
  assert.equal(gear.props.strokeWidth, 1.8);
});

test('client: the status-bar preference bus defaults on, notifies and persists best-effort (g-086 R5)', () => {
  const { module, sandbox } = loadClient('throw');
  const bus = module.__internals.composerBar;
  assert.equal(bus.PREF_KEY, 'dsh-prompt-setting:composer-bar');
  let notified = 0;
  const off = bus.subscribeEnabled(() => {
    notified += 1;
  });
  assert.equal(bus.enabled(), true, '默认开启');
  assert.equal(bus.setEnabled(false), false);
  assert.equal(bus.enabled(), false);
  assert.equal(notified, 1, '订阅者被通知');
  off();
  bus.setEnabled(true);
  assert.equal(notified, 1, '退订后不再通知');
  assert.equal(bus.enabled(), true);

  // A stored `'off'` really means off.
  const stored = loadClient('throw');
  stored.sandbox.localStorage = { getItem: () => 'off', setItem: () => {} };
  assert.equal(stored.module.__internals.composerBar.enabled(), false, "localStorage 'off' ⇒ 关闭");
  // A throwing storage degrades to memory without throwing.
  const hostile = loadClient('throw');
  hostile.sandbox.localStorage = {
    getItem: () => {
      throw new Error('privacy mode');
    },
    setItem: () => {
      throw new Error('privacy mode');
    },
  };
  const memoryBus = hostile.module.__internals.composerBar;
  assert.equal(memoryBus.enabled(), true, '读不到就当开启');
  assert.equal(memoryBus.setEnabled(false), false, '写失败也不抛');
  assert.equal(memoryBus.enabled(), false, '内存兜底仍生效');
});

test('client: switching the bar off hides it and issues no /prompt-setting request at all (g-086 R5)', async () => {
  const page = makePage({ primitives: 'throw', responses: defaultResponses() });
  const bus = page.loaded.module.__internals.composerBar;
  bus.setEnabled(false);
  const bar = makeAssemblyBar(page, { session: { sessionId: 's1' } });
  const hidden = await bar.flush();
  assert.equal(hidden, null, '关闭态不渲染');
  assert.equal(page.router.calls.length, 0, '关闭态：一次请求都不发');
  // Re-enable: the next render is the normal bar, with its three reads.
  bus.setEnabled(true);
  const tree = await bar.flush();
  assert.equal(collect(tree, (node) => node.props && node.props['data-region'] === 'composer-assembly-bar').length, 1);
  assert.equal(page.router.calls.length, 3, '重新开启后恢复三条 GET');
  assert.deepEqual(
    page.router.calls.map((call) => call.url.split('?')[0]),
    [PATHS.snapshot, PATHS.overrides, PATHS.assemblyStatus],
  );
});

test('client: the 高级 tab carries the bar switch, and flipping it is instant (g-086 R5)', async () => {
  const page = makeOpenPage({
    useSessions: sessionsHook(SESSIONS_STATE),
    responses: defaultResponses({
      [PATHS.assemblyStatus]: { payload: assemblyFixture({ session: 's2' }) },
    }),
  });
  const bus = page.loaded.module.__internals.composerBar;
  let tree = await openTab(page, 'advanced');
  const blockOf = (drawn) => oneBy(drawn, 'data-region', 'composer-bar-setting');
  const buttonOf = (drawn) =>
    collect(blockOf(drawn), (node) => node.type === 'button' && node.props && node.props['data-action'] === 'composer-bar-toggle');
  assert.equal(blockOf(tree).props['data-composer-bar-switch-state'], 'on');
  assert.equal(buttonOf(tree)[0].props.children, page.zh.updateSettingOn);
  assert.ok(hasText(blockOf(tree), page.zh.composerBarSettingTitle), '标题');
  assert.ok(hasText(tree, page.zh.composerBarSettingNote), '说明');
  buttonOf(tree)[0].props.onClick();
  assert.equal(bus.enabled(), false, '点击写入偏好总线');
  tree = await page.flush();
  assert.equal(blockOf(tree).props['data-composer-bar-switch-state'], 'off');
  assert.equal(buttonOf(tree)[0].props.children, page.zh.updateSettingOff);
  buttonOf(tree)[0].props.onClick();
  tree = await page.flush();
  assert.equal(bus.enabled(), true, '再点恢复');
  assert.equal(blockOf(tree).props['data-composer-bar-switch-state'], 'on');
});

// ── g-089: the bar updates itself ────────────────────────────────────────────

/**
 * The Host's `SessionStatusSnapshot`: a `ReadonlyMap<SessionId, SessionStatus>`,
 * with `SessionStatus = { running, pendingInteraction, completionUnread }`.
 *
 * Review BLOCK-A: the first version of the tick was fed a **plain object** with
 * invented `state`/`status`/`phase` fields, so it looked right while the real
 * `Map` would have folded to a constant 0. Cases now build the contract's shape.
 */
function sessionStatusSnapshot(entries) {
  return new Map(
    entries.map(([id, over]) => [
      id,
      { running: undefined, pendingInteraction: undefined, completionUnread: false, ...over },
    ]),
  );
}

/** One `SessionPendingInteraction`, as the contract spells it. */
function pendingInteractionOf(key, kind = 'question') {
  return { key, kind, sessionId: 's1' };
}

/**
 * A deterministic clock for the g-089 cases.
 *
 * The sandbox floors **every** timer to ≤5 ms, so a 20 s poll would otherwise
 * fire continuously; the live half takes its clock, its timers and its document
 * through props, and this is the clock those cases hand it. Time only moves when
 * a case says so, which is what makes "the tab was hidden for two minutes" a
 * one-line assertion instead of a wait.
 * @param start - the first millisecond.
 * @returns `{now, setTimeout, clearTimeout, advance, pending}`.
 */
function makeFakeClock(start = 1000) {
  let current = start;
  let nextId = 1;
  const timers = new Map();
  return {
    now: () => current,
    setTimeout: (fn, ms) => {
      const id = nextId;
      nextId += 1;
      const delay = typeof ms === 'number' && Number.isFinite(ms) && ms > 0 ? ms : 0;
      timers.set(id, { fn, at: current + delay });
      return id;
    },
    clearTimeout: (id) => {
      timers.delete(id);
    },
    /** Move time forward and run every timer that came due, in arming order. */
    advance: (ms) => {
      current += typeof ms === 'number' && Number.isFinite(ms) ? ms : 0;
      for (const [id, timer] of [...timers.entries()]) {
        if (timer.at > current) continue;
        timers.delete(id);
        timer.fn();
      }
    },
    /** How many timers are armed right now. */
    pending: () => timers.size,
  };
}

/** A document double with a visibility state and live event listeners. */
function makeLiveDocument(initial = 'visible') {
  const listeners = new Map();
  return {
    visibilityState: initial,
    addEventListener: (name, handler) => {
      listeners.set(name, handler);
    },
    removeEventListener: (name) => {
      listeners.delete(name);
    },
    fire: (name) => {
      const handler = listeners.get(name);
      if (typeof handler === 'function') handler();
    },
    listener: (name) => listeners.get(name),
  };
}

test('client: the live policy reads on a write, and never on a hidden or switched-off tab (g-089)', () => {
  const { module } = loadClient('throw');
  const policy = module.__internals.composerBar;
  // The constants the goal quotes: a 20 s visible window (≤25 s) and a 300 ms
  // write coalescing seat (well inside the ≤1 s the write branch promises).
  assert.equal(policy.POLL_MS, 20000, '可见标签页的低频窗口 ≤25s');
  assert.equal(policy.MIN_GAP_MS, 2500);
  assert.equal(policy.WRITE_GAP_MS, 300);
  assert.equal(policy.LIVE_KEY, 'dsh-prompt-setting:composer-bar-live');
  const decide = (over) =>
    policy.liveDecision({
      enabled: true,
      sessionId: 's1',
      visible: true,
      trigger: 'write',
      inflight: false,
      pending: false,
      now: 10000,
      lastAt: 0,
      ...over,
    }).action;

  // 1. The four triggers that must read now.
  assert.equal(decide({ trigger: 'write' }), 'read', '本页写成功后立即重读');
  assert.equal(decide({ trigger: 'visible' }), 'read', '切回可见立即重读');
  assert.equal(decide({ trigger: 'manual' }), 'read', '手点刷新不受节流');
  assert.equal(decide({ trigger: 'poll' }), 'read', '兜底轮询到点即读');
  // 2. Throttling: a burst of writes/statuses collapses into one read.
  assert.equal(decide({ trigger: 'write', now: 100, lastAt: 0 }), 'defer', '300ms 写窗口内的连写合并');
  assert.equal(decide({ trigger: 'status', now: 1000, lastAt: 0 }), 'defer', '状态推进 2.5s 内合并');
  assert.equal(
    policy.liveDecision({
      enabled: true,
      sessionId: 's1',
      visible: true,
      trigger: 'status',
      inflight: false,
      pending: false,
      now: 1000,
      lastAt: 0,
    }).delayMs,
    1500,
    '延迟正好是剩余窗口',
  );
  // 3. A hidden tab reads nothing on its own initiative — including the poll.
  assert.equal(decide({ trigger: 'poll', visible: false }), 'skip');
  assert.equal(decide({ trigger: 'status', visible: false }), 'skip');
  assert.equal(decide({ trigger: 'storage', visible: false }), 'skip');
  assert.equal(decide({ trigger: 'write', visible: false }), 'skip');
  assert.equal(decide({ trigger: 'manual', visible: false }), 'read', '用户点了就照做');
  // 4. Off and no-Session stay zero-request for the triggers as well.
  assert.equal(decide({ enabled: false }), 'skip');
  assert.equal(decide({ sessionId: '' }), 'skip');
  // 5. Single-flight: an in-flight read takes a dirty mark, not a second read.
  assert.equal(decide({ inflight: true }), 'dirty');
  assert.equal(decide({ pending: true }), 'merged');
});

test('client: only a successful write that can move the four facts is broadcast (g-089)', () => {
  const { module } = loadClient('throw');
  const policy = module.__internals.composerBar;
  const topic = (path, method) => policy.writeTopicOf(path, method);

  // The writes the goal enumerates all reach the same funnel, so they all
  // broadcast — the list is asserted as routes, not as handlers.
  assert.equal(topic(`${PATHS.overrides}?session=s1`, 'PUT'), PATHS.overrides, '保存「我的 Prompt」/ 删除覆盖项 / 整层重置');
  assert.equal(topic(PATHS.interpolate, 'PUT'), PATHS.interpolate, '变量替换开关改变了段文本');
  assert.equal(topic(PATHS.import, 'POST'), PATHS.import);
  assert.equal(topic(PATHS.rollback, 'POST'), PATHS.rollback);
  assert.equal(topic(PATHS.presetsApply, 'POST'), PATHS.presetsApply, '应用预设');
  assert.equal(topic(PATHS.presetsUnapply, 'POST'), PATHS.presetsUnapply, '取消应用预设');
  // `/presets` is judged **by method**: creating/renaming is catalogue-only, but
  // deleting a preset is not — an applied one makes the Host restore the
  // workspace layer before it answers (review B1; the goal lists「删除预设」).
  assert.equal(topic(`${PATHS.presets}?id=x`, 'DELETE'), PATHS.presets, '删除预设 ⇒ 相关（可能恢复工作区层）');
  assert.equal(topic(PATHS.presets, 'PUT'), '', '目录写入（新建/改名）不碰层');
  assert.equal(topic(PATHS.presets, 'POST'), '', '目录写入（新建/改名）不碰层');
  // The closed ignore list: catalogue-only and release-plumbing writes.
  for (const path of [
    PATHS.presetsTags,
    PATHS.assemblyStatus,
    PATHS.updateCheck,
    PATHS.downloadRegion,
    PATHS.updateApply,
  ]) {
    assert.equal(topic(path, 'PUT'), '', `${path} 与四事实无关`);
  }
  assert.equal(topic('/prompt-setting/future-write', 'PUT'), '/prompt-setting/future-write', '未知写默认算相关（宁可多读一次）');

  // Method filtering: a read never broadcasts, whatever its path.
  assert.equal(policy.writeMethodOf(undefined), 'GET');
  assert.equal(policy.writeMethodOf({ method: 'put' }), 'PUT');
  assert.equal(policy.writeMethodOf({ method: 'POST' }), 'POST');
  assert.equal(policy.writeMethodOf({ method: 'DELETE' }), 'DELETE');
  assert.equal(policy.writeMethodOf({ method: 'HEAD' }), '');

  const before = policy.liveRevision();
  assert.equal(policy.notifyWriteOf(PATHS.overrides, { method: 'PUT' }), true, '成功的写 ⇒ 广播');
  assert.equal(policy.liveRevision(), before + 1, 'revision 递增（订阅者据此重读）');
  assert.equal(policy.liveTopic(), PATHS.overrides, 'broadcast 带路由 topic');
  assert.equal(policy.notifyWriteOf(PATHS.overrides, {}), false, '读不广播');
  assert.equal(policy.notifyWriteOf(PATHS.presets, { method: 'PUT' }), false, '无关的写不广播');
  assert.equal(policy.liveRevision(), before + 1, '两次未广播都没有动 revision');

  // The cross-tab probe: a key, a stamp and a route — never a payload trusted by
  // the receiving tab (it re-reads the Host).
  assert.equal(policy.probeValue(PATHS.import, 42), `42:${PATHS.import}`);
  const storage = makeStorage();
  assert.equal(policy.writeProbe('42:x', storage), true);
  assert.deepEqual(storage.entries(), [['dsh-prompt-setting:composer-bar-live', '42:x']]);
  assert.equal(
    policy.writeProbe('v', {
      setItem: () => {
        throw new Error('quota');
      },
    }),
    false,
    '存储拒绝只是少了跨 tab 的即时性，不是错误',
  );
  assert.equal(policy.writeProbe('v', null), false);
  // Visibility is a fact of the document, and "no document" is not "hidden".
  assert.equal(policy.visibleNow(null), true, '没有 document 不代表隐藏');
  assert.equal(policy.visibleNow({ visibilityState: 'visible' }), true);
  assert.equal(policy.visibleNow({ visibilityState: 'hidden' }), false);
  assert.equal(
    policy.visibleNow({
      get visibilityState() {
        throw new Error('privacy mode');
      },
    }),
    true,
    '读不到可见性时宁可读',
  );
});

test('client: a same-tab write makes the bar re-read with no click at all (g-089)', async () => {
  const page = makePage({ primitives: 'throw', responses: defaultResponses(), enforceEffectDeps: true });
  const policy = page.loaded.module.__internals.composerBar;
  let now = 100000;
  const bar = makeAssemblyBar(page, { session: { sessionId: 's1' }, liveNow: () => now });
  await bar.flush();
  assert.equal(page.router.calls.length, 3, '挂载读三条');

  // A read and a catalogue-only write are not changes to the four facts.
  now += 1000;
  policy.notifyWriteOf(PATHS.overrides, {});
  policy.notifyWriteOf(PATHS.presets, { method: 'PUT' });
  await bar.flush();
  assert.equal(page.router.calls.length, 3, '读与预设目录写都不重读');

  // The real thing: 「我的 Prompt」 saved (PUT /overrides) — the goal's ≤1 s branch.
  now += 1000;
  policy.notifyWriteOf(PATHS.overrides, { method: 'PUT' });
  await bar.flush();
  assert.equal(page.router.calls.length, 6, '写成功 ⇒ 自动重读三条，无需点击');
  assert.deepEqual(
    page.router.calls.slice(3).map((call) => call.url.split('?')[0]),
    [PATHS.snapshot, PATHS.overrides, PATHS.assemblyStatus],
    '仍是同一条读取路径（顺序不变）',
  );

  // Applying a preset (POST /presets/apply) rides the same funnel.
  now += 1000;
  policy.notifyWriteOf(PATHS.presetsApply, { method: 'POST' });
  await bar.flush();
  assert.equal(page.router.calls.length, 9, '应用/取消预设同样触发');
});

test('client: a real settings-page save reaches the bar’s broadcast (g-089)', async () => {
  const page = makePage({ responses: defaultResponses() });
  const policy = page.loaded.module.__internals.composerBar;
  let tree = await page.flush();
  const before = policy.liveRevision();
  typeInto(tree, 'mine-text', 'written while the bar is watching');
  tree = await page.flush();
  clickButton(tree, { 'data-action': 'mine-save' });
  tree = await page.flush();
  assert.equal(writeCalls(page).length, 1, '这次保存只有一条写');
  assert.equal(policy.liveRevision(), before + 1, 'requestJson 的写漏斗广播一次');
  assert.equal(policy.liveTopic(), PATHS.overrides, 'topic 就是这次写的路由');
  // A refused write is not a change: the bar must not read for a 403.
  const refused = makePage({
    responses: defaultResponses({
      [PATHS.overrides]: (url, init) =>
        init && init.method === 'PUT' ? { status: 403, payload: { ok: false, code: 'write-locked' } } : { payload: overridesFixture() },
    }),
  });
  const refusedPolicy = refused.loaded.module.__internals.composerBar;
  const refusedBefore = refusedPolicy.liveRevision();
  let refusedTree = await refused.flush();
  typeInto(refusedTree, 'mine-text', 'nope');
  refusedTree = await refused.flush();
  clickButton(refusedTree, { 'data-action': 'mine-save' });
  await refused.flush();
  assert.equal(refusedPolicy.liveRevision(), refusedBefore, '被拒绝的写不广播');
});

test('client: another tab’s probe reaches this bar, and focus re-reads too (g-089)', async () => {
  const listeners = new Map();
  const view = {
    addEventListener: (name, handler) => {
      listeners.set(name, handler);
    },
    removeEventListener: (name) => {
      listeners.delete(name);
    },
  };
  const page = makePage({ primitives: 'throw', responses: defaultResponses(), enforceEffectDeps: true });
  let now = 100000;
  const bar = makeAssemblyBar(page, { session: { sessionId: 's1' }, liveWindow: view, liveNow: () => now });
  await bar.flush();
  assert.equal(page.router.calls.length, 3);
  assert.equal(typeof listeners.get('storage'), 'function', '跨标签页的探针被监听');
  assert.equal(typeof listeners.get('focus'), 'function', '窗口重新聚焦也算「回来看」');

  now += 3000;
  listeners.get('storage')({ key: 'someone-else' });
  await bar.flush();
  assert.equal(page.router.calls.length, 3, '别的键不算本插件的变化');
  now += 3000;
  listeners.get('storage')({ key: 'dsh-prompt-setting:composer-bar-live' });
  await bar.flush();
  assert.equal(page.router.calls.length, 6, '本插件的探针 ⇒ 重读三条');
  now += 3000;
  listeners.get('focus')();
  await bar.flush();
  assert.equal(page.router.calls.length, 9, '窗口重新聚焦也重读（第二道保险）');
});

test('client: the bar polls only while visible, and reads the instant the tab returns (g-089)', async () => {
  const clock = makeFakeClock(1000);
  const doc = makeLiveDocument('visible');
  const page = makePage({ primitives: 'throw', responses: defaultResponses(), enforceEffectDeps: true });
  const bar = makeAssemblyBar(page, {
    session: { sessionId: 's1' },
    livePollMs: 20000,
    liveDocument: doc,
    liveSetTimeout: clock.setTimeout,
    liveClearTimeout: clock.clearTimeout,
    liveNow: clock.now,
  });
  await bar.flush();
  assert.equal(page.router.calls.length, 3, '挂载读一次');
  assert.equal(clock.pending(), 1, '可见时排一个兜底 timer');

  clock.advance(20000);
  await bar.flush();
  assert.equal(page.router.calls.length, 6, '20s 到点重读（跨标签页/外部改动的窗口）');
  assert.equal(clock.pending(), 1, '并继续链式排队');

  // Hidden: the timer is cleared and nothing is read, however long it lasts.
  doc.visibilityState = 'hidden';
  doc.fire('visibilitychange');
  assert.equal(clock.pending(), 0, '隐藏 ⇒ 清掉定时器（不是轮询后跳过）');
  clock.advance(120000);
  await bar.flush();
  assert.equal(page.router.calls.length, 6, '隐藏期间零轮询请求');

  // Coming back: read at once, then re-arm the fallback.
  doc.visibilityState = 'visible';
  doc.fire('visibilitychange');
  await bar.flush();
  assert.equal(page.router.calls.length, 9, '切回可见立即重读一次');
  assert.equal(clock.pending(), 1, '并重新排队');
});

test('client: a superseded read cannot overwrite the newer answer (g-089)', async () => {
  const page = makePage({ primitives: 'throw', responses: defaultResponses(), enforceEffectDeps: true });
  const pending = [];
  page.loaded.sandbox.fetch = (url) => new Promise((resolve) => pending.push({ url: String(url), resolve }));
  const bar = makeAssemblyBar(page, { session: { sessionId: 's1' } });
  await bar.flush();
  assert.equal(pending.length, 1, 's1 的第一条读已发出但未回答（三条是串行的）');

  bar.props.session = { sessionId: 's2' };
  await bar.flush();
  assert.equal(pending.length, 2, '会话切换 ⇒ s2 的第一条也发出，且不再叠第二条');

  const ofSession = (id) => pending.filter((entry) => entry.url.includes(`session=${id}`));
  const answer = (payload) => ({ ok: true, status: 200, text: () => Promise.resolve(JSON.stringify(payload)) });
  const sectionsWith = (count) => {
    const snapshot = snapshotFixture();
    const base = snapshot.effective.sections[0];
    snapshot.effective.sections = Array.from({ length: count }, (_, index) => ({
      ...base,
      name: `synthetic:${index}`,
      index,
    }));
    return snapshot;
  };
  /**
   * Answer one round's three reads in order. The reads are serial, so each
   * answer materialises the next request; a superseded round stops after its
   * first, which is exactly what this loop has to tolerate.
   */
  const drain = async (id, snapshot) => {
    for (let step = 0; step < 3; step += 1) {
      const queue = ofSession(id).filter((entry) => entry.done !== true);
      if (queue.length === 0) return;
      for (const entry of queue) {
        const payload = entry.url.includes('/snapshot')
          ? snapshot
          : entry.url.includes('/overrides')
            ? overridesFixture()
            : assemblyFixture();
        entry.done = true;
        entry.resolve(answer(payload));
      }
      await settle();
    }
  };

  // The newer round answers first: its numbers go on screen.
  await drain('s2', sectionsWith(5));
  let tree = bar.draw();
  assert.equal(barValueOf(tree, 'bar-sections'), '5', '新会话的数字已上屏');

  // The superseded round answers late: it must not write anything.
  await drain('s1', sectionsWith(9));
  tree = bar.draw();
  assert.equal(barValueOf(tree, 'bar-sections'), '5', '后发先至的陈旧响应被丢弃');
  assert.equal(ofSession('s1').length, 1, '被取代的轮次不再继续发剩余请求（同一时刻至多一组在途）');
});

test('client: a read torn down before it answers writes no state at all (g-089)', async () => {
  const page = makePage({ primitives: 'throw', responses: defaultResponses() });
  const pending = [];
  page.loaded.sandbox.fetch = (url) => new Promise((resolve) => pending.push({ url: String(url), resolve }));
  const registration = page.mounted.registrations.find((entry) => entry.options.name === 'conversation.input.dock');
  const bound = {
    t: (key) => dict(page.mounted.dictionaries, NS, key, page.language),
    session: { sessionId: 's1' },
    livePollMs: 0,
  };
  const component = registration.component;
  const rendered = page.loaded.runtime.render(component, bound);
  const cleanups = rendered.pending.map((effect) => effect());
  assert.equal(pending.length, 1, '第一条读已发出（三条是串行的）');
  // Unmount: the read effect's own cleanup is what marks the round cancelled.
  for (const cleanup of cleanups) {
    if (typeof cleanup === 'function') cleanup();
  }
  const answer = (payload) => ({ ok: true, status: 200, text: () => Promise.resolve(JSON.stringify(payload)) });
  for (const entry of pending) {
    const payload = entry.url.includes('/snapshot')
      ? snapshotFixture()
      : entry.url.includes('/overrides')
        ? overridesFixture()
        : assemblyFixture();
    entry.resolve(answer(payload));
  }
  await settle();
  const tree = expandTree(page.loaded.runtime.render(component, bound).tree);
  assert.equal(tree.props['data-composer-bar-state'], 'loading', '卸载后完成的读不得写状态');
});

test('client: an unchanged read keeps the very state object, so the text cannot flicker (g-089)', () => {
  const { module } = loadClient('throw');
  const policy = module.__internals.composerBar;
  const answer = (payload) => ({ ok: true, status: 200, payload });
  const read = () =>
    policy.readOf({
      snapshot: answer(snapshotFixture()),
      overrides: answer(overridesFixture()),
      assembly: answer(assemblyFixture()),
    });
  const first = read();
  const second = read();
  assert.notEqual(first, second, '每次读都是新对象');
  assert.equal(policy.factsSignature(first), policy.factsSignature(second), '四事实相同 ⇒ 签名相同');
  const same = policy.nextRead(first, {
    snapshot: answer(snapshotFixture()),
    overrides: answer(overridesFixture()),
    assembly: answer(assemblyFixture()),
  });
  assert.equal(same, first, '四事实不变 ⇒ 复用旧 state（React bail out，文本与焦点都不动）');

  // `generatedAt` is a fresh `new Date()` per response and must not count.
  const restamped = snapshotFixture();
  restamped.generatedAt = '2026-11-04T00:00:00.000Z';
  assert.equal(
    policy.nextRead(first, {
      snapshot: answer(restamped),
      overrides: answer(overridesFixture()),
      assembly: answer(assemblyFixture()),
    }),
    first,
    '时间戳变化不算事实变化',
  );

  // A real change (the section count) must replace the state.
  const fewer = snapshotFixture();
  fewer.effective.sections = fewer.effective.sections.slice(0, 1);
  const changed = policy.nextRead(first, {
    snapshot: answer(fewer),
    overrides: answer(overridesFixture()),
    assembly: answer(assemblyFixture()),
  });
  assert.notEqual(changed, first, '段数量变了就必须换 state');
  assert.equal(policy.sectionCount(changed.snapshot), 1);

  // The Host's snapshot is a **Map**, and the fold reads the contract's own
  // fields — a plain object with invented `state` fields is exactly what made the
  // old tick a constant 0 on the real contract (review BLOCK-A).
  const quiet = sessionStatusSnapshot([
    ['s1', { running: true }],
    ['s2', { running: false }],
  ]);
  assert.equal(
    policy.sessionStatusTick(quiet),
    policy.sessionStatusTick(
      sessionStatusSnapshot([
        ['s1', { running: true }],
        ['s2', { running: false }],
      ]),
    ),
    '同一快照 ⇒ 同一 tick（selector 必须幂等）',
  );
  assert.notEqual(
    policy.sessionStatusTick(quiet),
    policy.sessionStatusTick(sessionStatusSnapshot([['s1', { running: false }], ['s2', { running: false }]])),
    'running 翻转会移动 tick',
  );
  assert.notEqual(
    policy.sessionStatusTick(quiet),
    policy.sessionStatusTick(
      sessionStatusSnapshot([['s1', { running: true, completionUnread: true }], ['s2', { running: false }]]),
    ),
    'completionUnread 翻转会移动 tick',
  );
  assert.notEqual(
    policy.sessionStatusTick(quiet),
    policy.sessionStatusTick(
      sessionStatusSnapshot([
        ['s1', { running: true, pendingInteraction: pendingInteractionOf('ask-1') }],
        ['s2', { running: false }],
      ]),
    ),
    'pendingInteraction 出现会移动 tick',
  );
  assert.notEqual(
    policy.sessionStatusTick(sessionStatusSnapshot([['s1', { running: true, pendingInteraction: pendingInteractionOf('ask-1') }]])),
    policy.sessionStatusTick(sessionStatusSnapshot([['s1', { running: true, pendingInteraction: pendingInteractionOf('ask-2') }]])),
    'interaction 的 key 变化会移动 tick',
  );
  assert.equal(
    policy.sessionStatusTick(sessionStatusSnapshot([['s1', { running: true, pendingInteraction: pendingInteractionOf('ask-1') }]])),
    policy.sessionStatusTick(sessionStatusSnapshot([['s1', { running: true, pendingInteraction: pendingInteractionOf('ask-1') }]])),
    '同一 interaction 的新对象不移动 tick（按身份而非引用）',
  );
  assert.equal(
    policy.sessionStatusTick(quiet),
    policy.sessionStatusTick(
      sessionStatusSnapshot([
        ['s2', { running: false }],
        ['s1', { running: true }],
      ]),
    ),
    'Map 迭代顺序不影响 tick（同一快照不同插入顺序）',
  );
  // The plain-object arm still works (an older Host / a double); its fields are
  // the same three, not the retired `state`/`status`/`phase` spelling.
  assert.equal(policy.sessionStatusTick({ s1: { running: true } }), policy.sessionStatusTick({ s1: { running: true } }));
  assert.notEqual(policy.sessionStatusTick({ s1: { running: true } }), policy.sessionStatusTick({ s1: { running: false } }));
  assert.equal(policy.sessionStatusTick(new Map()), policy.sessionStatusTick(new Map()), '空快照也是稳定值');
  assert.equal(policy.sessionStatusTick(null), 0);
});

test('client: switching the bar off stops the fallback timer too, and back on reads at once (g-089)', async () => {
  const clock = makeFakeClock(1000);
  const doc = makeLiveDocument('visible');
  const page = makePage({ primitives: 'throw', responses: defaultResponses(), enforceEffectDeps: true });
  const bus = page.loaded.module.__internals.composerBar;
  const bar = makeAssemblyBar(page, {
    session: { sessionId: 's1' },
    livePollMs: 20000,
    liveDocument: doc,
    liveSetTimeout: clock.setTimeout,
    liveClearTimeout: clock.clearTimeout,
    liveNow: clock.now,
  });
  await bar.flush();
  assert.equal(page.router.calls.length, 3);
  assert.equal(clock.pending(), 1);
  bus.setEnabled(false);
  await bar.flush();
  assert.equal(clock.pending(), 0, '关闭 ⇒ 没有定时器、没有订阅读取');
  clock.advance(120000);
  await bar.flush();
  assert.equal(page.router.calls.length, 3, '关闭状态零请求（g-086 R5 不回归）');
  bus.setEnabled(true);
  await bar.flush();
  assert.equal(page.router.calls.length, 6, '重新开启立即按最新事实读三条');
  assert.equal(clock.pending(), 1, '并恢复兜底轮询');
});

test('client: without a Session the live triggers are silent as well (g-089)', async () => {
  const clock = makeFakeClock(1000);
  const doc = makeLiveDocument('visible');
  const page = makePage({ primitives: 'throw', responses: defaultResponses(), enforceEffectDeps: true });
  const policy = page.loaded.module.__internals.composerBar;
  const bar = makeAssemblyBar(page, {
    livePollMs: 20000,
    liveDocument: doc,
    liveSetTimeout: clock.setTimeout,
    liveClearTimeout: clock.clearTimeout,
    liveNow: clock.now,
  });
  const tree = await bar.flush();
  assert.equal(tree.props['data-composer-bar-state'], 'no-session');
  assert.equal(page.router.calls.length, 0, '无会话：零请求');
  assert.equal(clock.pending(), 0, '无会话：也不排队');
  policy.notifyWriteOf(PATHS.overrides, { method: 'PUT' });
  clock.advance(120000);
  await bar.flush();
  assert.equal(page.router.calls.length, 0, '写广播也不能让无会话的 bar 发请求');
});

test('client: a refresh never swaps the five cells to the loading text (g-089 rev2)', async () => {
  const page = makePage({ primitives: 'throw', responses: defaultResponses(), enforceEffectDeps: true });
  const policy = page.loaded.module.__internals.composerBar;
  const pending = [];
  const answerFor = (url) =>
    url.includes('/snapshot') ? snapshotFixture() : url.includes('/overrides') ? overridesFixture() : assemblyFixture();
  const respond = (url) => ({
    ok: true,
    status: 200,
    text: () => Promise.resolve(JSON.stringify(answerFor(String(url)))),
  });
  let hold = false;
  page.loaded.sandbox.fetch = (url) => {
    if (!hold) return Promise.resolve(respond(url));
    return new Promise((resolve) => pending.push({ url: String(url), resolve }));
  };
  let now = 100000;
  const bar = makeAssemblyBar(page, { session: { sessionId: 's1' }, liveNow: () => now });
  let tree = await bar.flush();
  const regions = ['bar-sections', 'bar-user-layer', 'bar-workspace-layer', 'bar-assembly'];
  const valuesOf = (drawn) => regions.map((region) => barValueOf(drawn, region));
  const before = valuesOf(tree);
  assert.equal(tree.props['data-composer-bar-state'], 'ready');
  for (const region of regions) assert.notEqual(barValueOf(tree, region), page.zh.loading, '首读完成后没有 loading');

  // A write starts a re-read that we hold open: at that instant the row must be
  // byte-for-byte what it was — no phase downgrade, no「加载中…」.
  hold = true;
  now += 1000;
  policy.notifyWriteOf(PATHS.overrides, { method: 'PUT' });
  tree = await bar.flush();
  assert.equal(tree.props['data-composer-bar-state'], 'ready', '刷新期 phase 不降级');
  assert.deepEqual(valuesOf(tree), before, '刷新期五区文本逐字不变');
  for (const region of regions) assert.notEqual(barValueOf(tree, region), page.zh.loading, `${region} 不出现 loading`);

  // The answer is the same four facts: the text still does not move.
  for (let step = 0; step < 3; step += 1) {
    const queue = pending.splice(0);
    if (queue.length === 0) break;
    for (const entry of queue) entry.resolve(respond(entry.url));
    await settle();
  }
  tree = bar.draw();
  assert.deepEqual(valuesOf(tree), before, '四事实未变 ⇒ 文本不变');
  assert.equal(tree.props['data-composer-bar-state'], 'ready');
});

test('client: a hidden tab neither installs an in-flight read nor fires a queued trigger (g-089 rev2)', async () => {
  const clock = makeFakeClock(1000);
  const doc = makeLiveDocument('visible');
  const page = makePage({ primitives: 'throw', responses: defaultResponses(), enforceEffectDeps: true });
  const policy = page.loaded.module.__internals.composerBar;
  const calls = [];
  const pending = [];
  const answerFor = (url) =>
    url.includes('/snapshot') ? snapshotFixture() : url.includes('/overrides') ? overridesFixture() : assemblyFixture();
  const respond = (url) => ({
    ok: true,
    status: 200,
    text: () => Promise.resolve(JSON.stringify(answerFor(String(url)))),
  });
  page.loaded.sandbox.fetch = (url) => {
    calls.push(String(url));
    return new Promise((resolve) => pending.push({ url: String(url), resolve }));
  };
  const drain = async () => {
    for (let step = 0; step < 3; step += 1) {
      const queue = pending.splice(0);
      if (queue.length === 0) return;
      for (const entry of queue) entry.resolve(respond(entry.url));
      await settle();
    }
  };
  const bar = makeAssemblyBar(page, {
    session: { sessionId: 's1' },
    liveDocument: doc,
    liveSetTimeout: clock.setTimeout,
    liveClearTimeout: clock.clearTimeout,
    liveNow: clock.now,
  });
  await bar.flush();
  assert.equal(calls.length, 1, '首读第一条在途');

  // Hidden while the read is in flight: the answer must be dropped, and the
  // remaining two requests must not be issued at all.
  doc.visibilityState = 'hidden';
  doc.fire('visibilitychange');
  for (const entry of pending.splice(0)) entry.resolve(respond(entry.url));
  await settle();
  assert.equal(calls.length, 1, '隐藏后不再发剩余请求');
  let tree = bar.draw();
  assert.equal(tree.props['data-composer-bar-state'], 'loading', '隐藏期间完成的读不得写状态');

  // Back to visible: exactly one re-read, and it completes.
  doc.visibilityState = 'visible';
  doc.fire('visibilitychange');
  await bar.flush();
  assert.equal(calls.length, 2, '切回可见只重读一次（第一条已发出）');
  await drain();
  assert.equal(calls.length, 4, '这一轮只读三条');
  tree = bar.draw();
  assert.equal(tree.props['data-composer-bar-state'], 'ready');

  // A write inside the coalescing window arms a deferral; hiding before it fires
  // must cancel it — not just skip the poll.
  clock.advance(100);
  policy.notifyWriteOf(PATHS.overrides, { method: 'PUT' });
  assert.equal(clock.pending(), 1, '写合并窗口内排了一个延迟读');
  const readsBeforeHide = calls.length;
  doc.visibilityState = 'hidden';
  doc.fire('visibilitychange');
  assert.equal(clock.pending(), 0, '隐藏 ⇒ 延迟读被取消');
  clock.advance(120000);
  await bar.flush();
  assert.equal(calls.length, readsBeforeHide, '隐藏期零请求');

  // Coming back reads once more.
  doc.visibilityState = 'visible';
  doc.fire('visibilitychange');
  await bar.flush();
  assert.equal(calls.length, readsBeforeHide + 1, '切回可见只重读一次（第一条）');
  await drain();
  page.dispose();
});

test('client: the cross-tab probe really goes to the injected storage (g-089 rev2)', async () => {
  const storage = makeStorage();
  const page = makePage({ primitives: 'throw', responses: defaultResponses(), enforceEffectDeps: true });
  const policy = page.loaded.module.__internals.composerBar;
  const bar = makeAssemblyBar(page, { session: { sessionId: 's1' }, liveStorage: storage });
  await bar.flush();
  assert.deepEqual(storage.entries(), [], '挂载只读，不写探针');
  policy.notifyWriteOf(PATHS.overrides, { method: 'PUT' });
  assert.deepEqual(
    storage.entries().map(([key]) => key),
    ['dsh-prompt-setting:composer-bar-live'],
    '写成功 ⇒ 探针写进注入的 storage（不是真实 localStorage）',
  );
});

test('client: the session-status hook is called on every render, never conditionally (g-089 rev2)', async () => {
  let map = sessionStatusSnapshot([['s1', { running: true }]]);
  let calls = 0;
  let now = 100000;
  const page = makePage({ primitives: 'throw', responses: defaultResponses(), enforceEffectDeps: true });
  const registration = page.mounted.registrations.find((entry) => entry.options.name === 'conversation.input.dock');
  const bound = {
    t: (key) => dict(page.mounted.dictionaries, NS, key, page.language),
    session: { sessionId: 's1' },
    livePollMs: 0,
    liveNow: () => now,
    useSessionStatus: (selector) => {
      calls += 1;
      return selector(map);
    },
  };
  const component = registration.component;
  // Exactly one render per step, unlike `makeAssemblyBar().flush()` (which renders
  // twice): the point here is the per-render hook count, so a second render would
  // double-count and would also consume a pending dependency change.
  const step = async () => {
    const rendered = page.loaded.runtime.render(component, bound);
    for (const effect of rendered.pending) effect();
    await settle();
  };
  await step();
  assert.equal(page.router.calls.length, 3, '挂载读三条');
  assert.equal(calls, 1, '首次 render 调用一次宿主 hook');
  await step();
  assert.equal(calls, 2, '每次 render 都调用一次（不是「有 prop 才调用」的条件 hook）');
  assert.equal(page.router.calls.length, 3, '同一 tick 不重读');
  // A tick change is one read, throttled by the status window. The snapshot is
  // the Host's real `Map`; `running` flipping is a real advance.
  now += 3000;
  map = sessionStatusSnapshot([['s1', { running: false }]]);
  await step();
  assert.equal(calls, 3);
  await step();
  assert.equal(page.router.calls.length, 6, '会话状态推进 ⇒ 重读一次');
  const policy = page.loaded.module.__internals.composerBar;
  assert.equal(
    policy.sessionStatusTick(sessionStatusSnapshot([['s1', { running: true }]])),
    policy.sessionStatusTick(sessionStatusSnapshot([['s1', { running: true }]])),
    '同一快照得到同一标量（selector 幂等）',
  );
  assert.notEqual(
    policy.sessionStatusTick(sessionStatusSnapshot([['s1', { running: true }]])),
    policy.sessionStatusTick(sessionStatusSnapshot([['s1', { running: false }]])),
    'running 翻转会移动 tick',
  );
  // The real Map must **not** fold to a constant: this is the assertion the old
  // plain-object case could never make (review BLOCK-A).
  assert.notEqual(
    policy.sessionStatusTick(new Map([['s1', { running: false, completionUnread: false }]])),
    0,
    '真实 Map 的 tick 不是常量 0',
  );
});

test('client: a real SessionStatus Map advancing re-reads the bar exactly once (g-089 rev3)', async () => {
  const snapshots = [
    sessionStatusSnapshot([['s1', { running: true }]]),
    sessionStatusSnapshot([['s1', { running: false }]]),
    sessionStatusSnapshot([['s1', { running: false, pendingInteraction: pendingInteractionOf('ask-1') }]]),
    sessionStatusSnapshot([['s1', { running: false, completionUnread: true }]]),
  ];
  let index = 0;
  let now = 100000;
  const page = makePage({ primitives: 'throw', responses: defaultResponses(), enforceEffectDeps: true });
  const bar = makeAssemblyBar(page, {
    session: { sessionId: 's1' },
    livePollMs: 0,
    liveNow: () => now,
    useSessionStatus: (selector) => selector(snapshots[index]),
  });
  await bar.flush();
  assert.equal(page.router.calls.length, 3, '挂载读三条');
  const policy = page.loaded.module.__internals.composerBar;
  assert.notEqual(policy.sessionStatusTick(snapshots[0]), 0, '真实 Map 的 tick 不是常量 0（BLOCK-A）');

  // Same snapshot re-rendered: no read at all.
  await bar.flush();
  assert.equal(page.router.calls.length, 3, '同一快照不重读');

  // `running: true → false` is a real advance: exactly one three-request read.
  now += 3000;
  index = 1;
  await bar.step();
  assert.equal(page.router.calls.length, 3, '状态 effect 只排一次读（还未执行）');
  await bar.step();
  assert.equal(page.router.calls.length, 6, '状态推进 ⇒ 恰好一次重读');
  assert.deepEqual(
    page.router.calls.slice(3).map((call) => call.url.split('?')[0]),
    [PATHS.snapshot, PATHS.overrides, PATHS.assemblyStatus],
    'URL 序列仍是同一条读取路径',
  );

  // A pendingInteraction appearing is another advance.
  now += 3000;
  index = 2;
  await bar.step();
  await bar.step();
  assert.equal(page.router.calls.length, 9, 'pendingInteraction 出现也触发一次');

  // `completionUnread` flipping is a third one.
  now += 3000;
  index = 3;
  await bar.step();
  await bar.step();
  assert.equal(page.router.calls.length, 12, 'completionUnread 翻转也触发一次');
});

test('client: a deferral that fires while hidden reads nothing at all (g-089 rev3)', async () => {
  const clock = makeFakeClock(1000);
  const doc = makeLiveDocument('visible');
  const page = makePage({ primitives: 'throw', responses: defaultResponses(), enforceEffectDeps: true });
  const policy = page.loaded.module.__internals.composerBar;
  const bar = makeAssemblyBar(page, {
    session: { sessionId: 's1' },
    livePollMs: 0,
    liveDocument: doc,
    liveSetTimeout: clock.setTimeout,
    liveClearTimeout: clock.clearTimeout,
    liveNow: clock.now,
  });
  await bar.flush();
  assert.equal(page.router.calls.length, 3, '挂载读三条');

  // A write inside the coalescing window arms a deferral.
  clock.advance(100);
  policy.notifyWriteOf(PATHS.overrides, { method: 'PUT' });
  assert.equal(clock.pending(), 1, '写合并窗口内排了一个延迟读');

  // The tab goes hidden **without** a `visibilitychange` being delivered (a
  // browser may coalesce or skip it): the deferral must still refuse to read at
  // fire time — that is `fire()`'s own visibility re-check, not the listener's.
  doc.visibilityState = 'hidden';
  clock.advance(1000);
  assert.equal(clock.pending(), 0, '延迟读已到点');
  await bar.flush();
  assert.equal(page.router.calls.length, 3, '隐藏时到点的延迟读不发请求');

  // Back to visible with an event: the listener reads once.
  doc.visibilityState = 'visible';
  doc.fire('visibilitychange');
  await bar.flush();
  assert.equal(page.router.calls.length, 6, '切回可见读一次');
});

test('client: a Session change replaces the state even when the four facts look identical (g-089 rev3)', () => {
  const { module } = loadClient('throw');
  const policy = module.__internals.composerBar;
  const answer = (payload) => ({ ok: true, status: 200, payload });
  const results = {
    snapshot: answer(snapshotFixture()),
    overrides: answer(overridesFixture()),
    assembly: answer(assemblyFixture()),
  };
  const first = policy.readOf(results);
  assert.equal(policy.nextRead(first, results, false), first, '同一会话 + 同一事实 ⇒ 复用旧 state');
  const forced = policy.nextRead(first, results, true);
  assert.notEqual(forced, first, '会话变了 ⇒ 即使四事实相同也换新对象（不把旧会话的对象留下）');
  assert.equal(
    policy.factsSignature(forced),
    policy.factsSignature(first),
    '但显示内容一致（只有对象身份变了）',
  );
  assert.equal(forced.snapshot, results.snapshot.payload, '新对象携带的是这次读的载荷');
});

test('client: deleting a preset re-reads the bar — an applied one restores a layer (g-089 rev4)', async () => {
  const page = makePage({ primitives: 'throw', responses: defaultResponses(), enforceEffectDeps: true });
  const policy = page.loaded.module.__internals.composerBar;
  let now = 100000;
  const bar = makeAssemblyBar(page, { session: { sessionId: 's1' }, liveNow: () => now });
  await bar.flush();
  assert.equal(page.router.calls.length, 3, '挂载读三条');

  // Catalogue writes (create / rename) cannot touch a layer.
  now += 1000;
  policy.notifyWriteOf(PATHS.presets, { method: 'PUT' });
  await bar.flush();
  assert.equal(page.router.calls.length, 3, '目录写入不重读');

  // Deleting a preset **can**: an applied one makes the Host restore the
  // workspace layer before it answers, so the four facts change (review B1).
  now += 1000;
  policy.notifyWriteOf(`${PATHS.presets}?id=p1`, { method: 'DELETE' });
  await bar.flush();
  assert.equal(page.router.calls.length, 6, '删除预设 ⇒ 自动重读三条');
  assert.deepEqual(
    page.router.calls.slice(3).map((call) => call.url.split('?')[0]),
    [PATHS.snapshot, PATHS.overrides, PATHS.assemblyStatus],
    '仍是同一条读取路径',
  );
});

test('client: a write is not swallowed by an already-queued slow window (g-089 rev4)', async () => {
  const clock = makeFakeClock(1000);
  const doc = makeLiveDocument('visible');
  const listeners = new Map();
  const view = {
    addEventListener: (name, handler) => listeners.set(name, handler),
    removeEventListener: (name) => listeners.delete(name),
  };
  const page = makePage({ primitives: 'throw', responses: defaultResponses(), enforceEffectDeps: true });
  const policy = page.loaded.module.__internals.composerBar;
  const bar = makeAssemblyBar(page, {
    session: { sessionId: 's1' },
    liveDocument: doc,
    liveWindow: view,
    liveSetTimeout: clock.setTimeout,
    liveClearTimeout: clock.clearTimeout,
    liveNow: clock.now,
  });
  await bar.flush();
  assert.equal(page.router.calls.length, 3, '挂载读三条');

  // A background trigger inside the 2.5 s window queues a read 1.5 s out.
  clock.advance(1000);
  listeners.get('storage')({ key: 'dsh-prompt-setting:composer-bar-live' });
  assert.equal(clock.pending(), 1, 'storage 触发排了一个延迟读');
  clock.advance(200);

  // 200 ms later the user saves: the ≤1 s branch must not merge into that window.
  policy.notifyWriteOf(PATHS.overrides, { method: 'PUT' });
  clock.advance(500);
  await bar.flush();
  assert.equal(
    page.router.calls.length,
    6,
    '写触发在 500ms 内重读，而不是等原来那个 1500ms 窗口',
  );
});

test('client: the host facade never calls a global as an object method (g-089 rev6 — the real-browser crash)', async () => {
  const page = makePage({ primitives: 'throw', responses: defaultResponses(), enforceEffectDeps: true });
  const sandbox = page.loaded.sandbox;
  const policy = page.loaded.module.__internals.composerBar;
  // Browser semantics: `window.setTimeout` / `window.clearTimeout` are WebIDL
  // methods — calling one with a `this` that is not the window throws
  // `TypeError: Illegal invocation`. Node's timers never check `this`, which is
  // exactly why the old facade passed every unit case and crashed the dock entry
  // on its **first** render (the fallback poll is armed inside a mount effect).
  // These doubles enforce the browser rule: a `this` that carries our own facade
  // (`setTimer` / `clearTimer`) is the failure mode being pinned.
  const calls = [];
  sandbox.setTimeout = function browserSetTimeout(callback, delay) {
    if (this !== undefined && this !== null && typeof this.setTimer === 'function') {
      throw new TypeError('Illegal invocation');
    }
    calls.push(['set', typeof delay === 'number' ? delay : 0]);
    return calls.length;
  };
  sandbox.clearTimeout = function browserClearTimeout(handle) {
    if (this !== undefined && this !== null && typeof this.clearTimer === 'function') {
      throw new TypeError('Illegal invocation');
    }
    calls.push(['clear', handle]);
  };
  // The facade must expose wrappers, not the bare globals.
  const io = policy.liveIoOf({});
  assert.notEqual(io.setTimer, sandbox.setTimeout, 'setTimer 是薄包装，不是裸全局函数（this 不会被改成 io）');
  assert.notEqual(io.clearTimer, sandbox.clearTimeout, 'clearTimer 同理');

  const doc = makeLiveDocument('visible');
  let now = 100000;
  const bar = makeAssemblyBar(page, {
    session: { sessionId: 's1' },
    livePollMs: 20000,
    liveDocument: doc,
    liveNow: () => now,
  });
  // 1. Mount arms the fallback poll synchronously inside the effect — the exact
  //    first-frame path that crashed in the browser.
  await bar.flush();
  assert.equal(calls.filter(([kind]) => kind === 'set').length, 1, '挂载时兜底轮询真的排上，且没有 Illegal invocation');
  // 2. A write inside the coalescing window takes the defer path (second set).
  now += 100;
  policy.notifyWriteOf(PATHS.overrides, { method: 'PUT' });
  assert.equal(calls.filter(([kind]) => kind === 'set').length, 2, '写合并窗口的延迟读也排上');
  // 3. Hiding clears both handles (the clearTimer path).
  doc.visibilityState = 'hidden';
  doc.fire('visibilitychange');
  assert.equal(calls.filter(([kind]) => kind === 'clear').length, 2, '隐藏时轮询与延迟读的 handle 都被清掉');
});

test('client: a failed assembly read and「无观察」are different facts (g-089 rev7)', () => {
  const { module } = loadClient('throw');
  const policy = module.__internals.composerBar;
  const answer = (payload) => ({ ok: true, status: 200, payload });
  const failedAnswer = { ok: false, status: 500, error: { code: 'assemble-failed', message: 'boom' } };
  const withNotice = assemblyFixture({ record: { session: 's1', notice: assemblyNoticeFixture() } });
  const readOf = (assembly) =>
    policy.readOf({ snapshot: answer(snapshotFixture()), overrides: answer(overridesFixture()), assembly });
  const resultsOf = (assembly) => ({
    snapshot: answer(snapshotFixture()),
    overrides: answer(overridesFixture()),
    assembly,
  });

  const failed = readOf(failedAnswer);
  const noNotice = readOf(answer(assemblyFixture()));
  const notice = readOf(answer(withNotice));
  // Review BLOCK-1: folding `notice === null` into the same `null` as a failed
  // read made these two indistinguishable, so「加载失败」could never recover.
  assert.notEqual(
    policy.factsSignature(failed),
    policy.factsSignature(noNotice),
    '请求失败（absent）与无观察（none）是两个事实',
  );
  assert.notEqual(
    policy.factsSignature(noNotice),
    policy.factsSignature(notice),
    '无观察（none）与有 notice 也是两个事实',
  );
  assert.notEqual(policy.factsSignature(failed), policy.factsSignature(notice));
  // The failed state must be correctable by the next read, even a manual one.
  assert.notEqual(
    policy.nextRead(failed, resultsOf(answer(assemblyFixture())), false),
    failed,
    '失败态 ⇒「无观察」必须换 state（否则单元格永久停在加载失败）',
  );
  // …and the unchanged branch still reuses the object (the no-flicker promise).
  assert.equal(
    policy.nextRead(noNotice, resultsOf(answer(assemblyFixture())), false),
    noNotice,
    '同一事实仍复用旧 state（判据 8 不变）',
  );
});

test('client: a failed assembly read recovers to「无观察」on the next read (g-089 rev7)', async () => {
  const responses = defaultResponses();
  responses[PATHS.assemblyStatus] = { status: 500, payload: { ok: false, code: 'assemble-failed', message: 'boom' } };
  const page = makePage({ primitives: 'throw', responses, enforceEffectDeps: true });
  const bar = makeAssemblyBar(page, { session: { sessionId: 's1' } });
  let tree = await bar.flush();
  assert.equal(barValueOf(tree, 'bar-assembly'), page.zh.loadFailed, '首读失败 ⇒「加载失败」');
  assert.equal(barRegionOf(tree, 'bar-assembly').props['data-tone'], 'error');

  // The Host answers now, but there is no key node yet.
  page.router.set(PATHS.assemblyStatus, { payload: assemblyFixture() });
  const [refresh] = barButtonOf(bar.draw(), 'composer-bar-refresh');
  refresh.props.onClick();
  tree = await bar.flush();
  assert.equal(tree.props['data-composer-bar-state'], 'ready', '刷新期不降级（不闪 loading）');
  assert.equal(barValueOf(tree, 'bar-assembly'), page.zh.barSummaryNone, '失败 → 无观察 必须真的换文本');
  assert.equal(barRegionOf(tree, 'bar-assembly').props['data-tone'], 'unknown');
});

test('client: the assembly tooltip follows kind/state/surfaceOp while the verdict words stand still (g-089 rev7)', async () => {
  const noticeA = assemblyNoticeFixture();
  const noticeB = assemblyNoticeFixture({
    kind: 'prompt-change',
    assembly: { ...noticeA.assembly, state: 'read' },
    delivery: { ...noticeA.delivery, surfaceOp: 'replace' },
  });
  const page = makePage({
    primitives: 'throw',
    responses: defaultResponses({
      [PATHS.assemblyStatus]: { payload: assemblyFixture({ record: { session: 's1', notice: noticeA } }) },
    }),
    enforceEffectDeps: true,
  });
  const bar = makeAssemblyBar(page, { session: { sessionId: 's1' } });
  let tree = await bar.flush();
  assert.equal(barValueOf(tree, 'bar-assembly'), page.zh.barSummaryDelivered);
  const titleA = barValueNodeOf(tree, 'bar-assembly').props.title;

  // Only `kind` / `assembly.state` / `delivery.surfaceOp` change: the main text
  // stays「已送达」, but both tooltip sentences do change.
  page.router.set(
    PATHS.assemblyStatus,
    { payload: assemblyFixture({ record: { session: 's1', notice: noticeB } }) },
  );
  const [refresh] = barButtonOf(bar.draw(), 'composer-bar-refresh');
  refresh.props.onClick();
  tree = await bar.flush();
  assert.equal(barValueOf(tree, 'bar-assembly'), page.zh.barSummaryDelivered, '主文本仍是「已送达」');
  assert.notEqual(
    barValueNodeOf(tree, 'bar-assembly').props.title,
    titleA,
    'tooltip 的两句结论随 kind/state/surfaceOp 更新',
  );
});

// #endregion

// #region g-097: the prompt-injection inspector (`conversation.input.left` + `.overlay`)

/** The inspector button entry the way the Host renders it. */
function makeInspectorButton(page, props = {}) {
  const registration = page.mounted.registrations.find((entry) => entry.options.name === 'conversation.input.left');
  assert.notEqual(registration, undefined, 'the inspector button is registered');
  const bound = { t: (key) => dict(page.mounted.dictionaries, NS, key, page.language), ...props };
  return {
    registration,
    props: bound,
    draw: () => expandTree(page.loaded.runtime.render(registration.component, bound).tree),
  };
}

/** The inspector panel entry the way the Host renders it. */
function makeInspectorPanel(page, props = {}) {
  const registration = page.mounted.registrations.find((entry) => entry.options.name === 'shell.overlay' && entry.options.id === 'prompt-setting-prompt-inspector-panel');
  assert.notEqual(registration, undefined, 'the inspector panel is registered');
  const bound = {
    t: (key) => dict(page.mounted.dictionaries, NS, key, page.language),
    ...registration.options.inject('s1'),
    ...props,
  };
  const render = () => page.loaded.runtime.render(registration.component, bound);
  return {
    registration,
    props: bound,
    draw: () => expandTree(render().tree),
    flush: async () => {
      const rendered = render();
      for (const effect of rendered.pending) effect();
      await settle();
      return expandTree(render().tree);
    },
  };
}

/** A document double: one composer editor, real listener bookkeeping. */
function makeInspectorDocument() {
  const listeners = new Map();
  const focusCalls = [];
  const editor = { focus: () => focusCalls.push('editor') };
  return {
    activeElement: editor,
    focusCalls,
    listeners,
    documentElement: { style: {} },
    addEventListener(type, fn) {
      listeners.set(type, [...(listeners.get(type) || []), fn]);
    },
    removeEventListener(type, fn) {
      listeners.set(type, (listeners.get(type) || []).filter((candidate) => candidate !== fn));
    },
    querySelector(selector) {
      return selector === '[data-composer-card] [contenteditable="true"]' ? editor : null;
    },
  };
}

/** A window double: viewport size plus real resize listener bookkeeping. */
function makeInspectorWindow(width, height) {
  const listeners = new Map();
  return {
    innerWidth: width,
    innerHeight: height,
    listeners,
    addEventListener(type, fn) {
      listeners.set(type, [...(listeners.get(type) || []), fn]);
    },
    removeEventListener(type, fn) {
      listeners.set(type, (listeners.get(type) || []).filter((candidate) => candidate !== fn));
    },
    emit(type) {
      for (const fn of [...(listeners.get(type) || [])]) fn({});
    },
  };
}

/** Independent reader-zone stamp (the documented format, not the page's code). */
function expectedReaderStamp(ms) {
  const skeleton = {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  };
  for (const zoneName of ['shortOffset', 'short', null]) {
    try {
      const formatter = new Intl.DateTimeFormat(undefined, zoneName === null ? skeleton : { ...skeleton, timeZoneName: zoneName });
      const parts = formatter.formatToParts(new Date(ms));
      const part = (type) => {
        const found = parts.find((entry) => entry.type === type);
        return found === undefined ? '' : found.value;
      };
      const date = `${part('year')}-${part('month')}-${part('day')}`;
      const time = `${part('hour')}:${part('minute')}:${part('second')}`;
      const zone = part('timeZoneName');
      return zone.length > 0 ? `${date} ${time} ${zone}` : `${date} ${time}`;
    } catch {
      // Try the next zone label.
    }
  }
  return '';
}

/** The row nodes the panel drew. */
function inspectorRows(tree) {
  return collect(tree, (node) => node.props && node.props['data-section-row'] !== undefined);
}

/** The one dialog node the panel entry drew (the entry returns `[scrim, panel]`). */
function inspectorPanelNode(tree) {
  const found = collect(tree, (node) => node.props && node.props['data-inspector-panel'] !== undefined);
  assert.equal(found.length, 1, 'one panel node');
  return found[0];
}

/** The summary paragraph the panel drew. */
function inspectorSummary(tree) {
  const found = collect(tree, (node) => node.props && node.props['data-inspector-summary'] !== undefined);
  assert.equal(found.length, 1, 'one summary line');
  return found[0];
}

/** The four tab buttons, in tablist order (g-101). */
function inspectorTabNodes(tree) {
  return collect(tree, (node) => node.props && node.props['data-inspector-tab'] !== undefined);
}

/** The one tabpanel the panel mounted — the inactive views are not rendered at all (g-101). */
function inspectorTabPanelNode(tree) {
  const found = collect(tree, (node) => node.props && node.props['data-inspector-tabpanel'] !== undefined);
  assert.equal(found.length, 1, 'exactly one tabpanel is mounted');
  return found[0];
}

/** The one scrolling body node (g-101 rework: it no longer contains the tab strip). */
function inspectorBodyNode(tree) {
  const found = collect(tree, (node) => node.props && node.props['data-inspector-body'] !== undefined);
  assert.equal(found.length, 1, 'exactly one body node');
  return found[0];
}

/** Click one tab, then re-render — `draw` never re-runs the read effects (g-101). */
function clickInspectorTab(panel, tab) {
  const node = inspectorTabNodes(panel.draw()).find((candidate) => candidate.props['data-inspector-tab'] === tab);
  assert.notEqual(node, undefined, `tab ${tab} exists`);
  node.props.onClick();
  return panel.draw();
}

/** Press one key on a tab, then re-render (g-101). */
function pressInspectorTab(panel, tab, key) {
  const node = inspectorTabNodes(panel.draw()).find((candidate) => candidate.props['data-inspector-tab'] === tab);
  assert.notEqual(node, undefined, `tab ${tab} exists`);
  let prevented = 0;
  node.props.onKeyDown({ key, preventDefault: () => { prevented += 1; } });
  return { tree: panel.draw(), prevented };
}

/** `fmt` 替换 `{n}` 的最小期望实现（不借用被测实现）。 */
function fmtExpected(template, n) {
  return String(template).replace('{n}', String(n));
}

test('client: the inspector is registered in conversation.input.left at order 10, and its panel in the overlay list (g-097)', () => {
  const page = makePage({ primitives: 'throw', responses: defaultResponses() });
  const button = makeInspectorButton(page);
  assert.equal(button.registration.options.name, 'conversation.input.left');
  assert.equal(button.registration.options.id, 'prompt-setting-prompt-inspector');
  assert.equal(button.registration.options.order, 10, '紧跟表情按钮(order 5)右侧');
  assert.equal(button.registration.options.locale, NS);
  const tree = button.draw();
  assert.equal(tree.type, 'button');
  assert.equal(tree.props['data-region'], 'composer-prompt-inspector-button');
  assert.equal(tree.props['data-action'], 'prompt-inspector-toggle');
  assert.equal(tree.props['data-inspector-open'], 'false');
  assert.equal(tree.props['aria-expanded'], 'false');
  assert.equal(tree.props['aria-haspopup'], 'dialog');
  assert.equal(tree.props['aria-label'], page.zh.barAssemblyLabel);
  const panel = page.mounted.registrations.find((entry) => entry.options.id === 'prompt-setting-prompt-inspector-panel');
  assert.notEqual(panel, undefined, 'panel registered in shell.overlay');
  assert.equal(panel.options.name, 'shell.overlay', '面板在 frame 级浮层，不在 composer 内（fixed 才相对视口）');
  assert.equal(panel.options.order, 10);
  assert.equal(panel.options.locale, NS);
});

test('client: one row per effective section — payload order, index:null included, characters = text.length (g-097)', () => {
  const page = makePage({ primitives: 'throw', responses: defaultResponses() });
  const inspector = page.loaded.module.__internals.promptInspector;
  const payload = snapshotFixture();
  const rows = inspector.sectionRows(payload);
  assert.deepEqual(rows.map((row) => row.name), payload.effective.sections.map((section) => section.name));
  assert.deepEqual(rows.map((row) => row.index), [0, 1, 2, 3, null], 'index:null 的段也必须在清单里');
  assert.deepEqual(
    rows.map((row) => row.chars),
    payload.effective.sections.map((section) => (typeof section.text === 'string' ? section.text.length : 0)),
  );
  assert.equal(rows[4].chars, 0, '空文本计 0 字符');
  assert.equal(inspector.totals(rows).sections, 5);
  assert.equal(inspector.totals(rows).chars, 58);
  // 负向对照：按 index 过滤会把那一条吞掉 —— 这正是「不过滤」的理由。
  assert.notEqual(rows.filter((row) => row.index !== null).length, inspector.totals(rows).sections);
  // 缺 text / 坏 section 也要存活，字符数记 0。
  const degraded = inspector.sectionRows({ effective: { sections: [{ name: 'x', index: 0 }, null] } });
  assert.deepEqual(degraded.map((row) => row.chars), [0, 0]);
  assert.equal(inspector.totals(null).sections, 0);
});

test('client: the inspector reads exactly three GET routes, and no Session means no URL at all (g-097)', () => {
  const page = makePage({ primitives: 'throw', responses: defaultResponses() });
  const inspector = page.loaded.module.__internals.promptInspector;
  const urls = inspector.requestUrls('a b&c');
  // 逐字段比较：返回值来自 vm realm，跨 realm 的 deepEqual 会因原型不同而假红。
  assert.equal(urls.snapshot, '/prompt-setting/snapshot?session=a%20b%26c');
  assert.equal(urls.overrides, '/prompt-setting/overrides?session=a%20b%26c');
  assert.equal(urls.assembly, '/prompt-setting/assembly-status?session=a%20b%26c');
  assert.equal(inspector.requestUrls(''), null, '无会话 ⇒ 没有 URL');
  assert.equal(inspector.requestUrls(undefined), null);
  const read = inspector.readOf({
    snapshot: { ok: true, payload: snapshotFixture() },
    overrides: { ok: false, error: { status: 500, code: null, message: 'x', network: false } },
    assembly: { ok: true, payload: assemblyFixture() },
  });
  assert.equal(read.phase, 'ready', 'overrides 失败不清空分段清单');
  assert.equal(read.overrides, null);
  assert.ok(read.error, '错误对象留给层块显示');
  const failed = inspector.readOf({
    snapshot: { ok: false, error: { status: 0, code: null, message: 'offline', network: true } },
    overrides: { ok: true, payload: overridesFixture() },
    assembly: { ok: true, payload: assemblyFixture() },
  });
  assert.equal(failed.phase, 'error');
  assert.equal(failed.snapshot, null);
  assert.equal(failed.error.network, true);
});

test('client: opening the inspector issues the three reads and lists the assembly in order (g-097)', async () => {
  const page = makePage({ primitives: 'throw', responses: defaultResponses() });
  const inspector = page.loaded.module.__internals.promptInspector;
  inspector.open({ sessionId: 's1' });
  const rendered = await makeInspectorPanel(page).flush();
  const panel = inspectorPanelNode(rendered);
  assert.equal(panel.props['data-inspector-phase'], 'ready');
  assert.equal(panel.props['data-inspector-total-sections'], '5');
  assert.equal(panel.props['data-inspector-total-chars'], '58');
  // 默认水平垂直居中（拖动后才改用像素坐标）。
  assert.equal(panel.props.style.left, '50%', '默认水平居中');
  assert.equal(panel.props.style.top, '50%', '默认垂直居中');
  assert.equal(panel.props.style.transform, 'translate(-50%, -50%)');
  // 宿主 shell.overlay 的 layer 是 pointer-events:none，两者都必须显式 opt-in。
  assert.equal(panel.props.style.pointerEvents, 'auto', 'panel 显式接管指针事件');
  const scrim = collect(rendered, (node) => node.props && node.props['data-inspector-scrim'] !== undefined)[0];
  assert.equal(scrim.props.style.pointerEvents, 'auto', 'scrim 显式接管指针事件');
  assert.deepEqual(
    inspectorRows(panel).map((row) => row.props['data-section-name']),
    snapshotFixture().effective.sections.map((section) => section.name),
  );
  assert.deepEqual(inspectorRows(panel).map((row) => row.props['data-section-index']), ['0', '1', '2', '3', '']);
  assert.deepEqual(
    page.router.calls.map((call) => call.url),
    [
      '/prompt-setting/snapshot?session=s1',
      '/prompt-setting/overrides?session=s1',
      '/prompt-setting/assembly-status?session=s1',
    ],
  );
  for (const call of page.router.calls) {
    assert.equal(call.init === null ? undefined : call.init.method, undefined, '每个请求都是 GET');
  }
});

test('client: no Session means zero requests and an explicit empty state (g-097)', async () => {
  const page = makePage({ primitives: 'throw', responses: defaultResponses() });
  page.loaded.module.__internals.promptInspector.open({ sessionId: '' });
  const tree = await makeInspectorPanel(page, { inspectorSessionId: '' }).flush();
  assert.equal(inspectorPanelNode(tree).props['data-inspector-phase'], 'no-session');
  assert.equal(page.router.calls.length, 0, '无会话 ⇒ 零请求');
  const summary = inspectorSummary(tree);
  assert.equal(summary.props['data-inspector-empty'], 'no-session');
  assert.equal(summary.props.children, page.zh.barNoSession);
});

test('client: a failed snapshot shows readable copy, and the panel contains no input control (g-097)', async () => {
  const page = makePage({
    primitives: 'throw',
    responses: defaultResponses({
      [PATHS.snapshot]: { status: 500, payload: { ok: false, code: 'assemble-failed', message: 'boom' } },
    }),
  });
  page.loaded.module.__internals.promptInspector.open({ sessionId: 's1' });
  const tree = await makeInspectorPanel(page).flush();
  assert.equal(inspectorPanelNode(tree).props['data-inspector-phase'], 'error');
  const summary = inspectorSummary(tree);
  assert.equal(summary.props['data-inspector-error'], 'true');
  assert.match(String(summary.props.children), /加载失败/);
  assert.equal(
    collect(
      tree,
      (node) => node.type === 'input' || node.type === 'textarea' || (node.props && node.props.contentEditable !== undefined),
    ).length,
    0,
    '面板不渲染输入控件，输入框逻辑不被接管',
  );
});

test('client: overrides, ineffective reasons, layers and the frozen fact are on the panel (g-097)', async () => {
  const frozen = snapshotFixture({ frozen: true, frozenSection: 'harness:identity', frozenReason: 'complete section' });
  const notice = assemblyNoticeFixture();
  const page = makePage({
    primitives: 'throw',
    responses: defaultResponses({
      [PATHS.snapshot]: { payload: frozen },
      [PATHS.assemblyStatus]: { payload: assemblyFixture({ record: { session: 's1', notice } }) },
    }),
  });
  page.loaded.module.__internals.promptInspector.open({ sessionId: 's1' });
  const tree = await makeInspectorPanel(page).flush();
  const rows = inspectorRows(tree);
  const alpha = rows.find((row) => row.props['data-section-name'] === 'project:alpha');
  assert.equal(alpha.props['data-section-override-layer'], 'user');
  assert.equal(alpha.props['data-section-action'], 'replace');
  assert.equal(alpha.props['data-section-applied'], 'true');
  // 覆盖层名走 layerKey 的本地化键，状态标签只在有 action 时出现。
  const alphaOverride = collect(alpha, (node) => node.props && node.props['data-section-meta'] === 'override');
  assert.equal(alphaOverride.length, 1);
  assert.equal(alphaOverride[0].props.children, page.zh.fUser, '覆盖层名本地化（用户级）');
  const alphaStatus = collect(alpha, (node) => node.props && node.props['data-section-meta'] === 'status');
  assert.equal(alphaStatus.length, 1);
  assert.equal(alphaStatus[0].props.children, page.zh.ovEffective, 'replace 覆盖显示「已生效」');
  // 无覆盖、无 action、无 reason 的正常段：不得出现「未启用」，也不得出现任何状态/原因标签。
  const plain = rows.find((row) => row.props['data-section-name'] === 'harness:identity');
  assert.equal(collect(plain, (node) => node.props && node.props['data-section-meta'] === 'status').length, 0);
  assert.equal(collect(plain, (node) => node.props && node.props['data-section-meta'] === 'reason').length, 0);
  assert.equal(JSON.stringify(plain).includes(page.zh.stDisabled), false, 'applied:false 但没有覆盖 ≠「未启用」');
  const ghost = rows.find((row) => row.props['data-section-name'] === 'ghost:section');
  assert.equal(ghost.props['data-section-index'], '');
  const ghostStatus = collect(ghost, (node) => node.props && node.props['data-section-meta'] === 'status');
  assert.equal(ghostStatus.length, 1, '有 action 的段带状态标签');
  assert.equal(ghostStatus[0].props.children, page.zh.ovEffective);
  const reason = collect(ghost, (node) => node.props && node.props['data-section-meta'] === 'reason');
  assert.equal(reason.length, 1, '有 reason 的段带原因行');
  assert.equal(String(reason[0].props.children), `${page.zh.colReason}${page.zh.assemblyLayerSep}no section or override with this name`);
  const user = collect(tree, (node) => node.props && node.props['data-inspector-layer'] === 'user')[0];
  assert.equal(user.props['data-layer-kind'], 'ready');
  assert.equal(user.props['data-layer-enabled'], 'true');
  assert.equal(user.props['data-layer-total'], '1');
  const workspace = collect(tree, (node) => node.props && node.props['data-inspector-layer'] === 'workspace')[0];
  assert.equal(workspace.props['data-layer-kind'], 'disabled');
  assert.equal(workspace.props['data-layer-enabled'], 'false');
  const assembly = collect(tree, (node) => node.props && node.props['data-inspector-block'] === 'assembly')[0];
  assert.equal(assembly.props['data-inspector-assembly'], 'notice');
  assert.match(String(collect(assembly, (node) => node.type === 'p')[0].props.children), new RegExp(page.zh.assemblyLayerAssembly));
  const frozenLine = collect(tree, (node) => node.props && node.props['data-inspector-frozen'] !== undefined);
  assert.equal(frozenLine.length, 1);
  assert.match(String(frozenLine[0].props.children), /harness:identity/);
  assert.match(String(frozenLine[0].props.children), /complete section/);
});

test('client: the close button, the scrim and Escape all dismiss and return focus to the composer (g-097)', async () => {
  const doc = makeInspectorDocument();
  const page = makePage({ primitives: 'throw', responses: defaultResponses() });
  const inspector = page.loaded.module.__internals.promptInspector;
  const panel = makeInspectorPanel(page, { document: doc });
  const dismissEvent = () => ({ preventDefault() {}, stopPropagation() {} });

  inspector.open({ sessionId: 's1' });
  let tree = await panel.flush();
  const close = collect(tree, (node) => node.type === 'button' && node.props && node.props['data-action'] === 'prompt-inspector-close')[0];
  close.props.onClick(dismissEvent());
  assert.equal(inspector.seat.open, false, '关闭按钮');
  assert.deepEqual(doc.focusCalls, ['editor'], '关闭后焦点回输入框');

  inspector.open({ sessionId: 's1' });
  tree = await panel.flush();
  const scrim = collect(tree, (node) => node.props && node.props['data-inspector-scrim'] !== undefined)[0];
  doc.focusCalls.length = 0;
  scrim.props.onClick(dismissEvent());
  assert.equal(inspector.seat.open, false, '遮罩点击');
  assert.deepEqual(doc.focusCalls, ['editor']);

  inspector.open({ sessionId: 's1' });
  await panel.flush();
  doc.focusCalls.length = 0;
  const listeners = [...(doc.listeners.get('keydown') || [])];
  assert.ok(listeners.length >= 1, 'Escape 监听已挂载');
  for (const listener of listeners) listener({ key: 'Escape' });
  assert.equal(inspector.seat.open, false, 'Esc');
  assert.ok(doc.focusCalls.length >= 1, 'Esc 关闭后焦点回输入框');

  // 关闭后再次渲染：面板为 null（无节点），按钮报告 aria-expanded=false。
  assert.equal(panel.draw(), null, '关闭态零面板节点');
  const button = makeInspectorButton(page);
  assert.equal(button.draw().props['aria-expanded'], 'false');
});

test('client: the button toggles the shared seat; a second press closes it (g-097)', () => {
  const doc = makeInspectorDocument();
  const page = makePage({ primitives: 'throw', responses: defaultResponses() });
  const inspector = page.loaded.module.__internals.promptInspector;
  const button = makeInspectorButton(page, { session: { sessionId: 's9' }, document: doc });
  const dismissEvent = () => ({ preventDefault() {}, stopPropagation() {} });
  button.draw().props.onClick(dismissEvent());
  assert.equal(inspector.seat.open, true);
  assert.equal(inspector.seat.sessionId, 's9');
  assert.equal(button.draw().props['data-inspector-open'], 'true');
  button.draw().props.onClick(dismissEvent());
  assert.equal(inspector.seat.open, false);
  assert.ok(doc.focusCalls.includes('editor'), '再按一次关闭并回焦');
});

test('client: unmount removes the Escape listener and the seat subscription (g-097)', async () => {
  const doc = makeInspectorDocument();
  const win = makeInspectorWindow(1200, 900);
  const page = makePage({ primitives: 'throw', responses: defaultResponses() });
  const inspector = page.loaded.module.__internals.promptInspector;
  const panel = makeInspectorPanel(page, { document: doc, window: win });
  inspector.open({ sessionId: 's1' });
  const before = (doc.listeners.get('keydown') || []).length;
  const beforeResize = (win.listeners.get('resize') || []).length;
  const rendered = page.loaded.runtime.render(panel.registration.component, panel.props);
  const cleanups = [];
  for (const effect of rendered.pending) {
    const cleanup = effect();
    if (typeof cleanup === 'function') cleanups.push(cleanup);
  }
  await settle();
  assert.equal((doc.listeners.get('keydown') || []).length, before + 1, 'open 时挂一个监听');
  assert.equal((win.listeners.get('resize') || []).length, beforeResize + 1, 'open 时挂一个 resize 监听');
  for (const cleanup of cleanups) cleanup();
  assert.equal((doc.listeners.get('keydown') || []).length, before, 'cleanup 移除监听（卸载可逆）');
  assert.equal((win.listeners.get('resize') || []).length, beforeResize, 'cleanup 移除 resize 监听（卸载可逆）');
  assert.ok(cleanups.length >= 2, 'read effect 与 keydown effect 都有 cleanup');
  const listener = () => {};
  const unsubscribe = inspector.subscribe(listener);
  assert.equal(inspector.seat.listeners.has(listener), true);
  unsubscribe();
  assert.equal(inspector.seat.listeners.has(listener), false, '订阅可解除');
});


test('client: the drag geometry is pure — centered, clamped, and oversized-safe (g-097 rev)', () => {
  const page = makePage({ primitives: 'throw', responses: defaultResponses() });
  const geometry = page.loaded.module.__internals.promptInspector;
  const centered = geometry.clampCenter(null, { width: 1000, height: 800 }, { width: 200, height: 100 }, 8);
  assert.deepEqual({ ...centered }, { x: 500, y: 400 });
  const clamped = geometry.clampCenter({ x: -100, y: 5000 }, { width: 1000, height: 800 }, { width: 200, height: 100 }, 8);
  assert.deepEqual({ ...clamped }, { x: 108, y: 742 }, '越界中心被钳回可视区');
  const oversized = geometry.clampCenter({ x: 10, y: 10 }, { width: 1000, height: 800 }, { width: 2000, height: 2000 }, 8);
  assert.deepEqual({ ...oversized }, { x: 500, y: 400 }, '比视口大的面板居中');
  const small = geometry.dragCenter({ x: 0, y: 0 }, { x: 10, y: 10 }, { clientX: 12, clientY: 12 }, 3);
  assert.equal(small.moved, false, '3px 阈值内不算拖动');
  const moved = geometry.dragCenter({ x: 0, y: 0 }, { x: 10, y: 10 }, { clientX: 13, clientY: 10 }, 3);
  assert.deepEqual({ moved: moved.moved, x: moved.x, y: moved.y }, { moved: true, x: 3, y: 0 });
});

test('client: the title bar drags the panel, honors the threshold and restores styles (g-097 rev)', async () => {
  const page = makePage({ primitives: 'throw', responses: defaultResponses() });
  const inspector = page.loaded.module.__internals.promptInspector;
  const doc = makeInspectorDocument();
  const win = makeInspectorWindow(1200, 900);
  inspector.open({ sessionId: 's1' });
  const panel = makeInspectorPanel(page, { document: doc, window: win });
  const rendered = await panel.flush();
  const handle = collect(rendered, (node) => node.props && node.props['data-inspector-drag-handle'] !== undefined)[0];
  assert.notEqual(handle, undefined, '标题栏是拖动把手');
  const capture = { setPointerCapture() {}, releasePointerCapture() {} };
  handle.props.onPointerDown({ button: 0, clientX: 100, clientY: 100, pointerId: 7, target: { closest: () => null }, currentTarget: capture });
  handle.props.onPointerMove({ clientX: 102, clientY: 101 });
  assert.equal(inspector.seat.dragCenter, null, '阈值内不移动');
  handle.props.onPointerMove({ clientX: 120, clientY: 140 });
  assert.deepEqual({ ...inspector.seat.dragCenter }, { x: 620, y: 490 });
  assert.equal(doc.documentElement.style.userSelect, 'none');
  assert.equal(doc.documentElement.style.cursor, 'move');
  const movedPanel = inspectorPanelNode(page.loaded.runtime.render(panel.registration.component, panel.props).tree);
  assert.equal(movedPanel.props.style.left, '620px');
  assert.equal(movedPanel.props.style.top, '490px');
  assert.equal(movedPanel.props.style.transform, 'translate(-50%, -50%)', '位置是 center 坐标 + 平移半盒');
  handle.props.onPointerUp({ currentTarget: capture });
  assert.notEqual(doc.documentElement.style.userSelect, 'none', '拖动结束恢复 user-select');
  // R2：拖动途中关闭（Esc/关闭按钮走同一条 dismiss）不得遗留拖动状态与样式。
  handle.props.onPointerDown({ button: 0, clientX: 100, clientY: 100, pointerId: 9, target: { closest: () => null }, currentTarget: capture });
  handle.props.onPointerMove({ clientX: 140, clientY: 160 });
  assert.equal(doc.documentElement.style.userSelect, 'none');
  inspector.dismiss({ document: doc });
  assert.equal(inspector.seat.dragState, null, '拖动中 dismiss 清空 dragState');
  assert.notEqual(doc.documentElement.style.userSelect, 'none', '拖动中 dismiss 恢复 user-select');
  assert.equal(inspector.seat.open, false);
  inspector.open({ sessionId: 's1' });
  // 标题栏里的按钮（关闭按钮）不启动拖动，点击不被吞掉。
  const beforeButtonDown = { ...inspector.seat.dragCenter };
  handle.props.onPointerDown({ button: 0, clientX: 10, clientY: 10, pointerId: 8, target: { closest: () => ({}) }, currentTarget: capture });
  handle.props.onPointerMove({ clientX: 90, clientY: 90 });
  assert.deepEqual({ ...inspector.seat.dragCenter }, beforeButtonDown, '按钮上的 pointerdown 不移动面板（关闭按钮点击不被吞）');
  // resize：越界位置被钳回可视区。
  inspector.seat.dragCenter = { x: 5000, y: 5000 };
  win.emit('resize');
  assert.deepEqual({ ...inspector.seat.dragCenter }, { x: 1192, y: 892 });
  // 关闭再打开重置居中。
  inspector.close();
  inspector.open({ sessionId: 's1' });
  assert.equal(inspector.seat.dragCenter, null, '重新打开回到居中');
});

test('client: every section row expands its effective text, independently (g-097 rev)', async () => {
  const page = makePage({ primitives: 'throw', responses: defaultResponses() });
  page.loaded.module.__internals.promptInspector.open({ sessionId: 's1' });
  const panel = makeInspectorPanel(page);
  let tree = await panel.flush();
  const rowOf = (name) => inspectorRows(tree).find((row) => row.props['data-section-name'] === name);
  assert.equal(rowOf('project:alpha').props['aria-expanded'], 'false', '默认全部收起');
  assert.equal(rowOf('project:alpha').props['data-section-expanded'], 'false');
  assert.equal(collect(rowOf('project:alpha'), (node) => node.props && node.props['data-section-text'] !== undefined).length, 0);
  rowOf('project:alpha').props.onClick({ stopPropagation() {} });
  tree = panel.draw();
  assert.equal(rowOf('project:alpha').props['aria-expanded'], 'true');
  const alphaText = collect(rowOf('project:alpha'), (node) => node.props && node.props['data-section-text'] !== undefined)[0];
  assert.equal(alphaText.type, 'pre');
  assert.equal(alphaText.props.style.cursor, 'text', '展开文本用 text 指针（不再是整行的手型）');
  assert.equal(alphaText.props.style.userSelect, 'text', '展开文本显式允许选中');
  assert.equal(alphaText.props.children, 'alpha overridden');
  // 逐行独立：ghost 仍收起。
  assert.equal(rowOf('ghost:section').props['aria-expanded'], 'false');
  rowOf('ghost:section').props.onClick({ stopPropagation() {} });
  tree = panel.draw();
  // R1：点击文本区（框选复制）不得冒泡成整行收起。
  assert.equal(typeof alphaText.props.onMouseDown, 'function');
  alphaText.props.onClick({ stopPropagation() {} });
  tree = panel.draw();
  assert.equal(rowOf('project:alpha').props['aria-expanded'], 'true', '点击文本区后该行仍展开');
  const ghostText = collect(rowOf('ghost:section'), (node) => node.props && node.props['data-section-text'] !== undefined)[0];
  assert.equal(ghostText.props.children, page.zh.stNone, '空文本展开显示既有空态');
  assert.equal(rowOf('project:alpha').props['aria-expanded'], 'true', '展开状态逐行独立');
  rowOf('project:alpha').props.onClick({ stopPropagation() {} });
  tree = panel.draw();
  assert.equal(rowOf('project:alpha').props['aria-expanded'], 'false', '再次点击收起');
});

test('client: the assembly block splits the two verdicts and prints the injection time three ways (g-097 rev)', async () => {
  const openWith = async (assemblyPayload) => {
    const page = makePage({
      primitives: 'throw',
      responses: defaultResponses({ [PATHS.assemblyStatus]: { payload: assemblyPayload } }),
    });
    const inspector = page.loaded.module.__internals.promptInspector;
    inspector.open({ sessionId: 's1' });
    const node = inspectorPanelNode(await makeInspectorPanel(page).flush());
    return { page, inspector, node };
  };
  const notice = assemblyNoticeFixture({ at: 1700000000000 });
  const withNotice = await openWith(assemblyFixture({ record: { session: 's1', notice, lastAssembly: { at: 1600000000000 } } }));
  const verdicts = collect(withNotice.node, (node) => node.props && typeof node.props['data-inspector-verdict'] === 'string');
  assert.deepEqual(verdicts.map((node) => node.props['data-inspector-verdict']), ['assembly', 'delivery'], '装配层与送达层各占一行');
  assert.match(String(verdicts[0].props.children), new RegExp(withNotice.page.zh.assemblyLayerAssembly));
  assert.match(String(verdicts[1].props.children), new RegExp(withNotice.page.zh.assemblyLayerDelivery));
  assert.equal(String(verdicts[0].props.children).includes(withNotice.page.zh.assemblyLayerDelivery), false, '不再是一行拼接');
  const noticeTime = collect(withNotice.node, (node) => node.props && node.props['data-inspector-time'] !== undefined)[0];
  assert.equal(noticeTime.props['data-inspector-time-source'], 'notice', '优先 notice.at');
  assert.equal(
    String(noticeTime.props.children),
    `${withNotice.page.zh.histPreviewAt}${withNotice.page.zh.assemblyLayerSep}${expectedReaderStamp(1700000000000)}`,
    '时间按读者时区格式化（独立 Intl 期望，不用被测实现自证）',
  );
  assert.equal(/NaN|Invalid Date/.test(String(noticeTime.props.children)), false);

  const lastOnly = await openWith(assemblyFixture({ record: { session: 's1', lastAssembly: { at: 1600000000000 } } }));
  const lastTime = collect(lastOnly.node, (node) => node.props && node.props['data-inspector-time'] !== undefined)[0];
  assert.equal(lastTime.props['data-inspector-time-source'], 'lastAssembly', '无 notice 时用 lastAssembly.at');
  assert.equal(/NaN|Invalid Date/.test(String(lastTime.props.children)), false);

  const none = await openWith(assemblyFixture());
  const noneTime = collect(none.node, (node) => node.props && node.props['data-inspector-time'] !== undefined)[0];
  assert.equal(noneTime.props['data-inspector-time-source'], 'none');
  assert.equal(
    String(noneTime.props.children),
    `${none.page.zh.histPreviewAt}${none.page.zh.assemblyLayerSep}${none.page.zh.stNone}`,
    '请求成功但无记录 ⇒ 明确空态',
  );

  // R7：assembly-status 请求失败 ≠ 没有观察记录。
  const failedPage = makePage({
    primitives: 'throw',
    responses: defaultResponses({
      [PATHS.assemblyStatus]: { status: 500, payload: { ok: false, code: 'assemble-failed', message: 'boom' } },
    }),
  });
  failedPage.loaded.module.__internals.promptInspector.open({ sessionId: 's1' });
  const failedNode = inspectorPanelNode(await makeInspectorPanel(failedPage).flush());
  const failedTime = collect(failedNode, (node) => node.props && node.props['data-inspector-time'] !== undefined)[0];
  assert.equal(failedTime.props['data-inspector-time-source'], 'none');
  assert.equal(
    String(failedTime.props.children),
    `${failedPage.zh.histPreviewAt}${failedPage.zh.assemblyLayerSep}${failedPage.zh.loadFailed}`,
    '读取失败 ⇒ 时间行显示加载失败，不是「（无）」',
  );
});

// #endregion

// #region g-100: the inspector's committed / contexts / system-message views

test('client: committed and context rows are projected without filtering (g-100)', () => {
  const page = makePage({ primitives: 'throw', responses: defaultResponses() });
  const inspector = page.loaded.module.__internals.promptInspector;
  const payload = snapshotFixture();
  const committed = inspector.committedRows(payload);
  assert.deepEqual(committed.map((row) => [row.name, row.order, row.chars]), [
    ['harness:identity', -1000, 'identity base'.length],
    ['project:alpha', 1000, 'alpha overridden'.length],
  ]);
  // Backward compatibility (g-108): a pre-`state` payload (no `state` field)
  // keeps reading as active — the new value is additive only.
  assert.deepEqual(committed.map((row) => row.state), ['active', 'active']);
  const contexts = inspector.contextRows(payload);
  assert.deepEqual(contexts.map((row) => [row.name, row.order, row.text]), [
    ['runtime:model', 10, 'deepseek-flash'],
  ]);
  // Degraded shapes survive instead of throwing: missing/partial payloads are
  // the normal first load, not an error.
  assert.equal(inspector.committedRows({}).length, 0);
  assert.equal(inspector.committedRows(null).length, 0);
  assert.equal(inspector.contextRows({ contexts: null }).length, 0);
  const partial = inspector.committedRows({ committed: { sections: [null, { name: 'x' }] } });
  assert.deepEqual(partial.map((row) => [row.name, row.order, row.chars]), [['', null, 0], ['x', null, 0]]);
});

test('client: a revoked committed section renders as destroyed, never as an empty body (g-108)', async () => {
  const page = makePage({ primitives: 'throw', responses: defaultResponses() });
  const inspector = page.loaded.module.__internals.promptInspector;
  const payload = snapshotFixture({
    committed: {
      available: true,
      reason: null,
      sections: [
        { name: 'harness:identity', order: -1000, text: 'identity base', state: 'active' },
        { name: 'project:alpha', order: 1000, text: '', state: 'revoked' },
      ],
      complete: false,
      needsRebuild: false,
      messages: [{
        seq: 8,
        turn: 2,
        step: 1,
        surfaceOp: 'append',
        reset: false,
        complete: false,
        sections: [
          { name: 'project:alpha', state: 'revoked', order: 1000, contentIndex: 0, noticeIndex: [], text: '', notices: [] },
        ],
        text: '',
      }],
    },
  });
  const rows = inspector.committedRows(payload);
  assert.deepEqual(rows.map((row) => [row.name, row.state, row.chars]), [
    ['harness:identity', 'active', 'identity base'.length],
    ['project:alpha', 'revoked', 0],
  ]);
  assert.equal(inspector.messageRows(payload)[0].sections[0].state, 'revoked');
  // Render through the real read path so the panel's committed branch is exercised.
  page.router.set(PATHS.snapshot, { payload });
  inspector.open({ sessionId: 's1' });
  const panelEntry = makeInspectorPanel(page);
  await panelEntry.flush();
  const tree = clickInspectorTab(panelEntry, 'committed');
  const block = collect(tree, (node) => node.props && node.props['data-inspector-block'] === 'committed')[0];
  const revokedRow = collect(block, (node) => node.props && node.props['data-committed-state'] === 'revoked')[0];
  assert.notEqual(revokedRow, undefined, 'the destroyed section keeps its named row');
  assert.equal(revokedRow.props['data-committed-section'], 'project:alpha');
  assert.match(strings(revokedRow).join(' '), new RegExp(page.zh.inspSectionRevoked), 'the locale label says 已销毁');
  assert.equal(collect(revokedRow, (node) => node.type === 'pre').length, 0, 'no empty text body is drawn');
  const activeRow = collect(block, (node) => node.props && node.props['data-committed-state'] === 'active')[0];
  assert.equal(collect(activeRow, (node) => node.type === 'pre').length, 1, 'an active row still shows its text');
});

test('client: the cumulative system/message view keeps every source, text and notice (g-100)', () => {
  const page = makePage({ primitives: 'throw', responses: defaultResponses() });
  const inspector = page.loaded.module.__internals.promptInspector;
  const rows = inspector.messageRows(snapshotFixture());
  assert.equal(rows.length, 1);
  assert.deepEqual(
    [rows[0].seq, rows[0].turn, rows[0].step, rows[0].surfaceOp, rows[0].reset, rows[0].complete],
    [7, 1, 1, 'append', false, false],
  );
  assert.equal(rows[0].sections.length, 1);
  assert.deepEqual(
    [rows[0].sections[0].name, rows[0].sections[0].state, rows[0].sections[0].contentIndex, rows[0].sections[0].chars],
    ['project:alpha', 'active', 0, 'alpha overridden'.length],
  );
  assert.deepEqual(rows[0].sections[0].notices, ['The following replaces the earlier instructions from project:alpha.']);
  // A retired source keeps its notice and has no instruction text.
  const retired = inspector.messageRows({
    committed: {
      messages: [{
        seq: 9,
        turn: 2,
        step: 1,
        surfaceOp: 'replace',
        sections: [{ name: 'project:alpha', state: 'retired', noticeIndex: [0], notices: ['No longer applies.'], text: null }],
      }],
    },
  });
  assert.equal(retired[0].sections[0].state, 'retired');
  assert.equal(retired[0].sections[0].contentIndex, null);
  assert.deepEqual(retired[0].sections[0].notices, ['No longer applies.']);
  assert.equal(inspector.messageRows({}).length, 0);
});

test('client: the panel draws effective, committed, contexts and the system/message list (g-100)', async () => {
  const page = makePage({ primitives: 'throw', responses: defaultResponses() });
  page.loaded.module.__internals.promptInspector.open({ sessionId: 's1' });
  const panelEntry = makeInspectorPanel(page);
  let tree = await panelEntry.flush();
  const panel = inspectorPanelNode(tree);
  // The effective view is unchanged and stays the first list (the default tab).
  assert.equal(panel.props['data-inspector-total-sections'], '5');
  assert.equal(panel.props['data-inspector-total-committed'], '2');
  assert.equal(panel.props['data-inspector-total-contexts'], '1');
  assert.equal(panel.props['data-inspector-total-messages'], '1');
  assert.notEqual(
    collect(tree, (node) => node.props && node.props['data-inspector-block'] === 'sections')[0],
    undefined,
    'the default tab is still the effective view',
  );
  tree = clickInspectorTab(panelEntry, 'committed');
  const committed = collect(tree, (node) => node.props && node.props['data-inspector-block'] === 'committed')[0];
  assert.equal(committed.props['data-committed-count'], '2');
  const committedRows = collect(committed, (node) => node.props && node.props['data-committed-section'] !== undefined);
  assert.deepEqual(committedRows.map((row) => row.props['data-committed-section']), ['harness:identity', 'project:alpha']);
  assert.deepEqual(committedRows.map((row) => row.props['data-committed-order']), ['-1000', '1000']);
  tree = clickInspectorTab(panelEntry, 'contexts');
  const contextRows = collect(tree, (node) => node.props && node.props['data-context-section'] !== undefined);
  assert.deepEqual(contextRows.map((row) => row.props['data-context-section']), ['runtime:model']);
  tree = clickInspectorTab(panelEntry, 'messages');
  const messages = collect(tree, (node) => node.props && node.props['data-committed-message'] !== undefined);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].props['data-committed-message'], '7');
  assert.equal(messages[0].props['data-message-surface-op'], 'append');
  assert.equal(messages[0].props['data-message-sections'], '1');
  const source = collect(messages[0], (node) => node.props && node.props['data-message-section'] !== undefined)[0];
  assert.equal(source.props['data-message-section'], 'project:alpha');
  assert.equal(source.props['data-message-state'], 'active');
  const notice = collect(messages[0], (node) => node.props && node.props['data-message-notice'] !== undefined)[0];
  assert.match(String(notice.props.children), /The following replaces the earlier instructions/);
});

// #endregion

test('client: an unavailable committed view prints its reason instead of an empty list (g-100)', async () => {
  const page = makePage({ primitives: 'throw', responses: defaultResponses() });
  const inspector = page.loaded.module.__internals.promptInspector;
  const payload = snapshotFixture({
    committed: {
      available: false,
      reason: 'the sessions service is not available',
      sections: [],
      complete: false,
      needsRebuild: false,
      messages: [],
    },
  });
  const rows = inspector.committedRows(payload);
  assert.equal(rows.length, 0, 'no rows are invented for an unavailable view');
  // Render through the real read path so the panel's branch is exercised.
  page.router.set(PATHS.snapshot, { payload });
  inspector.open({ sessionId: 's1' });
  const panelEntry = makeInspectorPanel(page);
  await panelEntry.flush();
  const tree = clickInspectorTab(panelEntry, 'committed');
  const block = collect(tree, (node) => node.props && node.props['data-inspector-block'] === 'committed')[0];
  assert.equal(block.props['data-committed-available'], 'false');
  assert.equal(block.props['data-committed-unavailable'], 'true');
  const unavailable = collect(
    tree,
    (node) => node.props && node.props['data-inspector-committed-unavailable'] !== undefined,
  )[0];
  assert.notEqual(unavailable, undefined, 'the unavailable state is on screen');
  assert.equal(unavailable.props['data-inspector-committed-reason'], 'the sessions service is not available');
  assert.match(String(unavailable.props.children), /未启用|Disabled/);
  assert.match(String(unavailable.props.children), /the sessions service is not available/);
  // The normal empty state still exists when the fold succeeded and is empty.
  inspector.close();
  page.router.set(PATHS.snapshot, {
    payload: snapshotFixture({
      committed: { available: true, reason: null, sections: [], complete: false, needsRebuild: false, messages: [] },
    }),
  });
  inspector.open({ sessionId: 's1' });
  // A fresh open starts on 分段 again; the committed view is one click away.
  const emptyEntry = makeInspectorPanel(page);
  await emptyEntry.flush();
  const emptyTree = clickInspectorTab(emptyEntry, 'committed');
  const emptyBlock = collect(emptyTree, (node) => node.props && node.props['data-inspector-block'] === 'committed')[0];
  assert.equal(emptyBlock.props['data-committed-unavailable'], 'false');
  const empty = collect(emptyTree, (node) => node.props && node.props['data-inspector-empty'] === 'committed')[0];
  assert.notEqual(empty, undefined, 'the successful-but-empty state keeps its own empty copy');
});

// #region g-101: the inspector body is four tabs + a standing conclusion block

test('client: the inspector body is four tabs, only the active one is mounted, and the default is 分段 (g-101)', async () => {
  const page = makePage({ primitives: 'throw', responses: defaultResponses() });
  page.loaded.module.__internals.promptInspector.open({ sessionId: 's1' });
  const tree = await makeInspectorPanel(page).flush();
  const panel = inspectorPanelNode(tree);
  const tabs = inspectorTabNodes(tree);
  assert.deepEqual(
    tabs.map((node) => node.props['data-inspector-tab']),
    ['sections', 'committed', 'contexts', 'messages'],
    '四个 tab，按固定顺序',
  );
  // 标签复用既有 locale 键：不带计数、不新增词条（children = [label, underline|null]）。
  const tabLabelOf = (node) => (Array.isArray(node.props.children) ? node.props.children[0] : node.props.children);
  assert.deepEqual(
    tabs.map(tabLabelOf),
    [page.zh.viewSections, page.zh.inspCommitted, page.zh.inspContexts, page.zh.inspMessages],
  );
  assert.equal(collect(tree, (node) => node.props && node.props['data-inspector-tablist'] !== undefined).length, 1);
  const tablist = collect(tree, (node) => node.props && node.props['data-inspector-tablist'] !== undefined)[0];
  assert.equal(tablist.props.role, 'tablist');
  // g-102: a dedicated label key, not the panel's own「装配」title.
  assert.equal(tablist.props['aria-label'], page.zh.inspTabsLabel);
  for (const [position, tab] of tabs.entries()) {
    const name = tab.props['data-inspector-tab'];
    assert.equal(tab.props.role, 'tab', `${name} 是 tab`);
    assert.equal(tab.props.id, `prompt-setting-prompt-inspector-tab-${name}`);
    // g-102: only the active tab points at a mounted panel; the other three
    // panels do not exist, so an aria-controls on them would dangle.
    assert.equal(
      tab.props['aria-controls'],
      position === 0 ? `prompt-setting-prompt-inspector-tabpanel-${name}` : undefined,
      `${name} 的 aria-controls（仅激活项）`,
    );
    assert.equal(tab.props['aria-selected'], position === 0 ? 'true' : 'false', `${name} 的 aria-selected`);
    assert.equal(tab.props['data-inspector-tab-active'], position === 0 ? 'true' : 'false', `${name} 的激活标记`);
    assert.equal(tab.props.tabIndex, position === 0 ? 0 : -1, 'roving tabindex');
  }
  const tabPanel = inspectorTabPanelNode(tree);
  assert.equal(tabPanel.props.role, 'tabpanel');
  assert.equal(tabPanel.props.id, 'prompt-setting-prompt-inspector-tabpanel-sections');
  assert.equal(tabPanel.props['aria-labelledby'], 'prompt-setting-prompt-inspector-tab-sections');
  assert.equal(tabPanel.props['data-inspector-tabpanel'], 'sections');
  // g-102 / APG: the panel itself is Tab-reachable (no focusable content inside).
  assert.equal(tabPanel.props.tabIndex, 0);
  // 同一时间只挂载一个 panel：其余三块不在树里。
  assert.equal(collect(tree, (node) => node.props && node.props['data-inspector-block'] === 'sections').length, 1);
  for (const block of ['committed', 'contexts', 'messages']) {
    assert.equal(
      collect(tree, (node) => node.props && node.props['data-inspector-block'] === block).length,
      0,
      `非激活 tab 的 ${block} 块不渲染`,
    );
  }
  // 结论块常驻、位于 tabpanel 之外，layers/assembly 两个既有 block 值都在。
  const conclusion = collect(tree, (node) => node.props && node.props['data-inspector-conclusion'] !== undefined)[0];
  assert.notEqual(conclusion, undefined, '结论块常驻');
  assert.equal(collect(tabPanel, (node) => node.props && node.props['data-inspector-block'] === 'layers').length, 0);
  assert.equal(collect(conclusion, (node) => node.props && node.props['data-inspector-block'] === 'layers').length, 1);
  assert.equal(collect(conclusion, (node) => node.props && node.props['data-inspector-block'] === 'assembly').length, 1);
  assert.equal(collect(conclusion, (node) => node.props && node.props['data-inspector-time'] !== undefined).length, 1);
  // 面板根的总数仍反映全部数据；顶部 summary 保持原样（计数只在顶部与 data-*）。
  assert.equal(panel.props['data-inspector-total-sections'], '5');
  assert.equal(panel.props['data-inspector-total-chars'], '58');
  assert.equal(panel.props['data-inspector-total-committed'], '2');
  assert.equal(panel.props['data-inspector-total-contexts'], '1');
  assert.equal(panel.props['data-inspector-total-messages'], '1');
  assert.equal(
    inspectorSummary(tree).props.children,
    `${page.zh.viewSections}${page.zh.assemblyLayerSep}5 · ${fmtExpected(page.zh.colChars, '58')}`,
  );
  // 标签文本里不得出现计数（「5」「2」等）。
  for (const tab of tabs) assert.doesNotMatch(String(tabLabelOf(tab)), /\b\d+\b/);
});

test('client: clicking a tab switches the view without a new read, and the conclusion stays (g-101)', async () => {
  const page = makePage({ primitives: 'throw', responses: defaultResponses() });
  const inspector = page.loaded.module.__internals.promptInspector;
  inspector.open({ sessionId: 's1' });
  const entry = makeInspectorPanel(page);
  const tree = await entry.flush();
  const readsAfterOpen = page.router.calls.length;
  assert.equal(readsAfterOpen, 3, '打开时三个 GET');
  assert.equal(inspectorTabPanelNode(tree).props['data-inspector-tabpanel'], 'sections');
  let next = clickInspectorTab(entry, 'committed');
  assert.deepEqual(
    collect(next, (node) => node.props && node.props['data-inspector-tab-active'] === 'true')
      .map((node) => node.props['data-inspector-tab']),
    ['committed'],
    '唯一激活项',
  );
  assert.equal(inspectorTabPanelNode(next).props['data-inspector-tabpanel'], 'committed');
  // The pointer moves with the selection: exactly one aria-controls, on the tab
  // whose panel is actually mounted (g-102).
  assert.deepEqual(
    inspectorTabNodes(next)
      .filter((node) => node.props['aria-controls'] !== undefined)
      .map((node) => node.props['data-inspector-tab']),
    ['committed'],
    '仅激活 tab 带 aria-controls',
  );
  assert.equal(
    inspectorTabNodes(next).find((node) => node.props['data-inspector-tab'] === 'committed').props['aria-controls'],
    inspectorTabPanelNode(next).props.id,
    'aria-controls 指向唯一挂载的 panel',
  );
  assert.equal(collect(next, (node) => node.props && node.props['data-inspector-block'] === 'committed').length, 1);
  assert.equal(collect(next, (node) => node.props && node.props['data-inspector-block'] === 'sections').length, 0, '内容隔离');
  const conclusion = collect(next, (node) => node.props && node.props['data-inspector-conclusion'] !== undefined)[0];
  assert.notEqual(conclusion, undefined, '切换后结论块仍在');
  assert.equal(collect(conclusion, (node) => node.props && node.props['data-inspector-block'] === 'layers').length, 1);
  assert.equal(collect(conclusion, (node) => node.props && node.props['data-inspector-block'] === 'assembly').length, 1);
  // 依次切过其余三个 tab，再回到分段：每次只有一个 panel。
  for (const tab of ['contexts', 'messages', 'sections']) {
    next = clickInspectorTab(entry, tab);
    assert.equal(inspectorTabPanelNode(next).props['data-inspector-tabpanel'], tab);
    assert.equal(
      collect(next, (node) => node.props && node.props['data-inspector-tab-active'] === 'true').length,
      1,
    );
    assert.equal(
      collect(next, (node) => node.props && node.props['data-inspector-block'] === tab).length,
      1,
      `${tab} 的既有 block 值保留`,
    );
  }
  assert.equal(page.router.calls.length, readsAfterOpen, '切换 tab 不新增请求');
  // 选中不持久化：重新打开回到分段。
  inspector.close();
  inspector.open({ sessionId: 's1' });
  const reopened = makeInspectorPanel(page);
  const reopenedTree = await reopened.flush();
  assert.deepEqual(
    collect(reopenedTree, (node) => node.props && node.props['data-inspector-tab-active'] === 'true')
      .map((node) => node.props['data-inspector-tab']),
    ['sections'],
    '每次打开默认「分段」',
  );
});

test('client: closing and reopening the same mount paints 分段 on the first frame, not after an effect (g-102)', async () => {
  // The previous case reopened through a **fresh** panel entry, so it stayed green
  // even when the reset lived in a `useEffect` (a new mount just starts on the
  // default). This one keeps the same entry mounted: `draw()` renders without
  // running pending effects, which is exactly the frame React would commit first.
  const page = makePage({ primitives: 'throw', responses: defaultResponses() });
  const inspector = page.loaded.module.__internals.promptInspector;
  inspector.open({ sessionId: 's1' });
  const entry = makeInspectorPanel(page);
  await entry.flush();
  const activeOf = (tree) =>
    collect(tree, (node) => node.props && node.props['data-inspector-tab-active'] === 'true')
      .map((node) => node.props['data-inspector-tab']);
  clickInspectorTab(entry, 'messages');
  assert.deepEqual(activeOf(entry.draw()), ['messages'], '先切到非默认 tab');
  inspector.close();
  inspector.open({ sessionId: 's1' });
  // No flush: this render has not run any effect yet.
  const firstFrame = entry.draw();
  assert.deepEqual(activeOf(firstFrame), ['sections'], '重开第一帧就回到分段（删掉 openEpoch 重置会变红）');
  assert.equal(inspectorTabPanelNode(firstFrame).props['data-inspector-tabpanel'], 'sections');
  assert.equal(
    inspectorTabNodes(firstFrame).find((node) => node.props['data-inspector-tab'] === 'sections').props['aria-controls'],
    inspectorTabPanelNode(firstFrame).props.id,
    '第一帧的 aria-controls 已经指向唯一 panel',
  );
  const settled = await entry.flush();
  assert.deepEqual(activeOf(settled), ['sections'], 'effects 跑完后仍是分段');
});


test('client: ArrowLeft/ArrowRight/Home/End move between tabs (with wrap) and swallow the key (g-101)', async () => {
  const page = makePage({ primitives: 'throw', responses: defaultResponses() });
  page.loaded.module.__internals.promptInspector.open({ sessionId: 's1' });
  const entry = makeInspectorPanel(page);
  await entry.flush();
  const readsAfterOpen = page.router.calls.length;
  const activeOf = (tree) =>
    collect(tree, (node) => node.props && node.props['data-inspector-tab-active'] === 'true')
      .map((node) => node.props['data-inspector-tab']);
  let result = pressInspectorTab(entry, 'sections', 'ArrowRight');
  assert.equal(result.prevented, 1, '方向键被接管');
  assert.deepEqual(activeOf(result.tree), ['committed']);
  assert.equal(inspectorTabPanelNode(result.tree).props['data-inspector-tabpanel'], 'committed');
  result = pressInspectorTab(entry, 'committed', 'End');
  assert.deepEqual(activeOf(result.tree), ['messages']);
  result = pressInspectorTab(entry, 'messages', 'ArrowRight');
  assert.deepEqual(activeOf(result.tree), ['sections'], '→ 从末项回到首项');
  result = pressInspectorTab(entry, 'sections', 'ArrowLeft');
  assert.deepEqual(activeOf(result.tree), ['messages'], '← 从首项回到末项');
  result = pressInspectorTab(entry, 'messages', 'Home');
  assert.deepEqual(activeOf(result.tree), ['sections']);
  result = pressInspectorTab(entry, 'sections', 'End');
  assert.deepEqual(activeOf(result.tree), ['messages']);
  // 不认识的键不切换、也不 preventDefault。
  result = pressInspectorTab(entry, 'messages', 'a');
  assert.deepEqual(activeOf(result.tree), ['messages']);
  assert.equal(result.prevented, 0);
  assert.equal(page.router.calls.length, readsAfterOpen, '键盘切换不新增请求');
});

test('client: each tab keeps its own empty state, and the totals never reset (g-101)', async () => {
  const page = makePage({ primitives: 'throw', responses: defaultResponses() });
  const payload = snapshotFixture({
    contexts: { sections: [] },
    committed: { available: true, reason: null, sections: [], complete: false, needsRebuild: false, messages: [] },
  });
  page.router.set(PATHS.snapshot, { payload });
  page.loaded.module.__internals.promptInspector.open({ sessionId: 's1' });
  const entry = makeInspectorPanel(page);
  let tree = await entry.flush();
  // 分段视图不受其它视图为空的影响。
  assert.equal(inspectorPanelNode(tree).props['data-inspector-total-sections'], '5');
  tree = clickInspectorTab(entry, 'contexts');
  const contextsEmpty = collect(tree, (node) => node.props && node.props['data-inspector-empty'] === 'contexts')[0];
  assert.notEqual(contextsEmpty, undefined, '上下文 tab 的空态');
  assert.equal(contextsEmpty.props.children, page.zh.inspNoContexts);
  tree = clickInspectorTab(entry, 'messages');
  const messagesEmpty = collect(tree, (node) => node.props && node.props['data-inspector-empty'] === 'messages')[0];
  assert.notEqual(messagesEmpty, undefined, '消息 tab 的空态');
  assert.equal(messagesEmpty.props.children, page.zh.inspNoMessages);
  tree = clickInspectorTab(entry, 'committed');
  const committedEmpty = collect(tree, (node) => node.props && node.props['data-inspector-empty'] === 'committed')[0];
  assert.notEqual(committedEmpty, undefined, '已提交 tab 的成功空态');
  const panel = inspectorPanelNode(tree);
  assert.equal(panel.props['data-inspector-total-contexts'], '0');
  assert.equal(panel.props['data-inspector-total-messages'], '0');
  assert.equal(panel.props['data-inspector-total-committed'], '0');
  assert.equal(panel.props['data-inspector-total-sections'], '5', '总数不因 tab 隐藏而清零');
});

test('client: the active indicator is its own element and no tab ever carries a border (g-101 rework)', async () => {
  const page = makePage({ primitives: 'throw', responses: defaultResponses() });
  page.loaded.module.__internals.promptInspector.open({ sessionId: 's1' });
  const entry = makeInspectorPanel(page);
  let tree = await entry.flush();
  const borderKeysOf = (style) => Object.keys(style).filter((key) => key.toLowerCase().startsWith('border'));
  const underlineOf = (tab) =>
    collect(tab, (node) => node.props && node.props['data-inspector-tab-underline'] !== undefined);
  const stylesOf = (drawn) => inspectorTabNodes(drawn).map((tab) => ({ ...tab.props.style }));
  // (a) The strip declares no border at all (not even a transparent placeholder).
  const tablist = collect(tree, (node) => node.props && node.props['data-inspector-tablist'] !== undefined)[0];
  assert.deepEqual(borderKeysOf(tablist.props.style), [], 'tablist 不含任何 border 属性');
  // (b) An inactive tab has no border longhand/shorthand and no underline element.
  const initial = stylesOf(tree);
  for (const position of [1, 2, 3]) {
    assert.deepEqual(borderKeysOf(initial[position]), [], '非激活 tab 的 inline style 不含任何 border 属性');
    assert.equal(initial[position].outline, 'none', '非激活 tab 无 focus outline');
    assert.equal(initial[position].boxShadow, 'none');
    assert.equal(underlineOf(inspectorTabNodes(tree)[position]).length, 0, '非激活 tab 不渲染下划线元素');
  }
  // (c) The active tab owns the one underline element; its colour is the business token.
  const initialTabs = inspectorTabNodes(tree);
  assert.deepEqual(borderKeysOf(initial[0]), [], '激活 tab 也不靠 border 画线');
  const activeUnderline = underlineOf(initialTabs[0]);
  assert.equal(activeUnderline.length, 1, '激活 tab 渲染一个独立下划线元素');
  assert.match(String(activeUnderline[0].props.style.background), /state-business-primary/);
  assert.equal(activeUnderline[0].props.style.height, 2);
  assert.equal(activeUnderline[0].props.style.position, 'absolute');
  // (d) Switching removes the element from the old tab and leaves its inline style with no border keys.
  tree = clickInspectorTab(entry, 'committed');
  const afterTabs = inspectorTabNodes(tree);
  assert.equal(underlineOf(afterTabs[0]).length, 0, '原激活 tab 的 DOM 里不再有下划线元素');
  assert.deepEqual(borderKeysOf({ ...afterTabs[0].props.style }), [], '原激活 tab 的 inline style 不含任何 border 属性');
  assert.deepEqual({ ...afterTabs[0].props.style }, initial[1], '原激活 tab 与初始非激活样式逐字段一致');
  assert.equal(underlineOf(afterTabs[1]).length, 1, '新激活 tab 接管下划线元素');
  assert.deepEqual(borderKeysOf({ ...afterTabs[1].props.style }), []);
  // And back: the old tab stays border-free and the element only ever exists on the active tab.
  tree = clickInspectorTab(entry, 'sections');
  const backTabs = inspectorTabNodes(tree);
  assert.equal(underlineOf(backTabs[1]).length, 0);
  assert.deepEqual(borderKeysOf({ ...backTabs[1].props.style }), []);
  assert.equal(underlineOf(backTabs[0]).length, 1);
});

test('client: the tab strip sits outside the scrolling body, so it cannot scroll away (g-101 rework)', async () => {
  const page = makePage({ primitives: 'throw', responses: defaultResponses() });
  page.loaded.module.__internals.promptInspector.open({ sessionId: 's1' });
  const entry = makeInspectorPanel(page);
  let tree = await entry.flush();
  const panel = inspectorPanelNode(tree);
  const body = inspectorBodyNode(tree);
  // (a) The strip is a direct child of the panel and is not inside the body.
  const panelChildren = Array.isArray(panel.props.children) ? panel.props.children : [panel.props.children];
  const directTablist = panelChildren.find((child) => child && child.props && child.props['data-inspector-tablist'] !== undefined);
  const directBody = panelChildren.find((child) => child && child.props && child.props['data-inspector-body'] !== undefined);
  assert.notEqual(directTablist, undefined, 'tablist 是 panel 的直接子节点（不在 body 内）');
  assert.notEqual(directBody, undefined);
  assert.ok(panelChildren.indexOf(directTablist) < panelChildren.indexOf(directBody), 'tablist 在 body 之前');
  assert.equal(collect(body, (node) => node.props && node.props['data-inspector-tablist'] !== undefined).length, 0, 'body 不再包含 tablist');
  // (b) The scrolling body still carries summary + the active tabpanel + the standing conclusion.
  assert.equal(body.props.style.overflowY, 'auto', 'body 仍是滚动容器');
  assert.equal(collect(body, (node) => node.props && node.props['data-inspector-summary'] !== undefined).length, 1);
  assert.equal(collect(body, (node) => node.props && node.props['data-inspector-tabpanel'] !== undefined).length, 1);
  assert.equal(collect(body, (node) => node.props && node.props['data-inspector-conclusion'] !== undefined).length, 1);
  // (c) Switching leaves the strip in place and re-reads nothing.
  const readsAfterOpen = page.router.calls.length;
  tree = clickInspectorTab(entry, 'messages');
  const switched = inspectorPanelNode(tree);
  const switchedChildren = Array.isArray(switched.props.children) ? switched.props.children : [switched.props.children];
  assert.ok(
    switchedChildren.indexOf(switchedChildren.find((child) => child && child.props && child.props['data-inspector-tablist'] !== undefined))
      < switchedChildren.indexOf(switchedChildren.find((child) => child && child.props && child.props['data-inspector-body'] !== undefined)),
    '切换后 tablist 仍在 body 之前',
  );
  assert.equal(collect(inspectorBodyNode(tree), (node) => node.props && node.props['data-inspector-tabpanel'] !== undefined)[0]
    .props['data-inspector-tabpanel'], 'messages');
  assert.equal(page.router.calls.length, readsAfterOpen, '切换不新增请求');
});

// #endregion

// ---------------------------------------------------------------------------
// g-100: the latest round, historical conversations and Host restarts.
//
// A key-node notice is not always there: a conversation created before the
// plugin was mounted (or one reopened after a Host restart) has no notice at
// all. The two surfaces must still state what they can prove, in one order:
// latest round → session-log committed set → the old empty state.
// ---------------------------------------------------------------------------

/** One latest-round record, as the host serializes it since g-100. */
function lastRoundFixture(over = {}) {
  return {
    session: 's2',
    firstNoticeDone: true,
    lastAssembly: {
      at: 1700000000000,
      digest: 'abcd1234',
      length: 4,
      configured: true,
      assemblyState: 'assembled',
      deliveryState: 'delivered',
      deliveryBasis: 'committed',
      textMatched: true,
      name: 'prompt-setting:custom-prompt',
      turn: 2,
      step: 1,
      surfaceOp: null,
    },
    notice: null,
    notices: [],
    dropped: 0,
    ...over,
  };
}

/** The session-log fold one route answer carries (`record` may still be null). */
function committedFoldFixture(text) {
  return {
    available: true,
    reason: null,
    sections: text === null ? [] : [{ name: 'prompt-setting:custom-prompt', order: 1000000, text }],
    complete: false,
    needsRebuild: false,
    messages: [],
  };
}

test('client g-100: the「高级」block shows the latest round, then the session log — never a bare empty state', async () => {
  // 1) A record exists, but no key node: the latest round is stated.
  const lastPage = makeOpenPage({
    useSessions: sessionsHook(SESSIONS_STATE),
    responses: defaultResponses({
      [PATHS.assemblyStatus]: {
        payload: assemblyFixture({ session: 's2', record: lastRoundFixture(), committed: committedFoldFixture(null) }),
      },
    }),
  });
  let tree = await openTab(lastPage, 'advanced');
  let block = oneBy(tree, 'data-region', 'assembly-status');
  assert.equal(block.props['data-assembly-round'], 'last', 'a notice-less record still has a latest round');
  assert.equal(block.props['data-assembly-state'], 'assembled');
  assert.equal(block.props['data-delivery-state'], 'delivered');
  const round = oneBy(tree, 'data-region', 'assembly-last-round');
  assert.ok(hasText(round, lastPage.zh.assemblyLastTitle));
  assert.ok(hasText(round, lastPage.zh.assemblyLastAssembled));
  assert.ok(hasText(round, lastPage.zh.assemblyDeliveryBasisCommitted), 'the verdict states its basis');
  assert.equal(
    collect(tree, (node) => node.props && node.props['data-assembly-note'] === 'no-notice').length,
    0,
    'not the old empty state',
  );

  // 2) The restart shape: this mount observed nothing, but the session log has a
  // committed section. It must say so and label the source.
  const historyPage = makeOpenPage({
    useSessions: sessionsHook(SESSIONS_STATE),
    responses: defaultResponses({
      [PATHS.assemblyStatus]: {
        payload: assemblyFixture({ session: 's2', record: null, committed: committedFoldFixture('MINE') }),
      },
    }),
  });
  tree = await openTab(historyPage, 'advanced');
  block = oneBy(tree, 'data-region', 'assembly-status');
  assert.equal(block.props['data-assembly-round'], 'history');
  assert.ok(
    hasText(oneBy(tree, 'data-assembly-note', 'history-committed'), historyPage.zh.assemblyHistoryCommitted.replace('{sections}', '1')),
  );
  assert.equal(
    collect(tree, (node) => node.props && node.props['data-assembly-note'] === 'no-record').length,
    0,
    '「暂无」is not printed when the log proves a set',
  );

  // 3) Neither fact: the old empty state stays.
  const emptyPage = makeOpenPage({
    useSessions: sessionsHook(SESSIONS_STATE),
    responses: defaultResponses({
      [PATHS.assemblyStatus]: {
        payload: assemblyFixture({ session: 's2', record: null, committed: committedFoldFixture(null) }),
      },
    }),
  });
  tree = await openTab(emptyPage, 'advanced');
  block = oneBy(tree, 'data-region', 'assembly-status');
  assert.equal(block.props['data-assembly-round'], 'none');
  assert.ok(hasText(oneBy(tree, 'data-assembly-note', 'no-record'), emptyPage.zh.assemblyNoRecord));

  // 4) A key node still wins over the latest round (notice semantics unchanged).
  const noticePage = makeOpenPage({
    useSessions: sessionsHook(SESSIONS_STATE),
    responses: defaultResponses({
      [PATHS.assemblyStatus]: {
        payload: assemblyFixture({
          session: 's2',
          record: lastRoundFixture({ notice: assemblyNoticeFixture() }),
          committed: committedFoldFixture('MINE'),
        }),
      },
    }),
  });
  tree = await openTab(noticePage, 'advanced');
  block = oneBy(tree, 'data-region', 'assembly-status');
  assert.equal(block.props['data-assembly-round'], 'notice');
  assert.equal(collect(tree, (node) => node.props && node.props['data-region'] === 'assembly-last-round').length, 0);
  assert.ok(hasText(oneBy(tree, 'data-region', 'assembly-notice'), noticePage.zh.assemblyFirstAssembled));
});

test('client g-100: the bar states the latest round or the committed set instead of「暂无」', async () => {
  const lastPayload = assemblyFixture({ session: 's2', record: lastRoundFixture(), committed: committedFoldFixture(null) });
  const page = makePage({
    primitives: 'throw',
    responses: defaultResponses({ [PATHS.assemblyStatus]: { payload: lastPayload } }),
    enforceEffectDeps: true,
  });
  const bar = makeAssemblyBar(page, { session: { sessionId: 's2' } });
  let tree = await bar.flush();
  assert.equal(
    barValueOf(tree, 'bar-assembly'),
    page.zh.barLastSummary.replace('{summary}', page.zh.barSummaryDelivered),
    'the latest round is stated, not「暂无」',
  );
  const title = barValueNodeOf(tree, 'bar-assembly').props.title;
  assert.ok(title.includes(page.zh.assemblyLastTitle));
  assert.ok(title.includes(page.zh.assemblyDeliveryBasisCommitted), 'tooltip keeps the basis');

  // The restart shape: no record, committed sections in the session log.
  page.router.set(
    PATHS.assemblyStatus,
    { payload: assemblyFixture({ session: 's2', record: null, committed: committedFoldFixture('MINE') }) },
  );
  const [refresh] = barButtonOf(bar.draw(), 'composer-bar-refresh');
  refresh.props.onClick();
  tree = await bar.flush();
  assert.equal(
    barValueOf(tree, 'bar-assembly'),
    page.zh.barHistoryCommitted.replace('{sections}', '1'),
    'the bar says「历史已提交 N 段」instead of「暂无」',
  );
  assert.equal(barRegionOf(tree, 'bar-assembly').props['data-tone'], 'unknown', 'a log fact is not a live observation');

  // Neither fact keeps the old answer.
  page.router.set(PATHS.assemblyStatus, { payload: assemblyFixture({ session: 's2', record: null, committed: committedFoldFixture(null) }) });
  const [refresh2] = barButtonOf(bar.draw(), 'composer-bar-refresh');
  refresh2.props.onClick();
  tree = await bar.flush();
  assert.equal(barValueOf(tree, 'bar-assembly'), page.zh.barSummaryNone);
});

// ---------------------------------------------------------------------------
// g-100 B1/B2: the terminal delivery states and the bounded follow-up window.
//
// The review found two ways the page could look stuck forever: a round whose
// delivery can never be proven, and a follow-up read that never stops. Both are
// pure policy, so they are asserted directly through `__internals`.
// ---------------------------------------------------------------------------

test('client g-100 B1: "not-applicable" and "unknown" are their own sentences, never「等待」or「未确认」', async () => {
  const notApplicable = lastRoundFixture({
    lastAssembly: {
      ...lastRoundFixture().lastAssembly,
      assemblyState: 'empty',
      deliveryState: 'not-applicable',
      deliveryBasis: null,
      textMatched: null,
    },
  });
  const unknown = lastRoundFixture({
    lastAssembly: {
      ...lastRoundFixture().lastAssembly,
      deliveryState: 'unknown',
      deliveryBasis: null,
      textMatched: null,
    },
  });

  const emptyPage = makeOpenPage({
    useSessions: sessionsHook(SESSIONS_STATE),
    responses: defaultResponses({
      [PATHS.assemblyStatus]: {
        payload: assemblyFixture({ session: 's2', record: notApplicable, committed: committedFoldFixture(null) }),
      },
    }),
  });
  const emptyTree = await openTab(emptyPage, 'advanced');
  const emptyBlock = oneBy(emptyTree, 'data-region', 'assembly-status');
  assert.equal(emptyBlock.props['data-delivery-state'], 'not-applicable');
  assert.ok(hasText(oneBy(emptyTree, 'data-region', 'assembly-last-round'), emptyPage.zh.assemblyDeliveryNotApplicable));

  const unknownPage = makeOpenPage({
    useSessions: sessionsHook(SESSIONS_STATE),
    responses: defaultResponses({
      [PATHS.assemblyStatus]: {
        payload: assemblyFixture({ session: 's2', record: unknown, committed: committedFoldFixture(null) }),
      },
    }),
  });
  const unknownTree = await openTab(unknownPage, 'advanced');
  const unknownBlock = oneBy(unknownTree, 'data-region', 'assembly-status');
  assert.equal(unknownBlock.props['data-delivery-state'], 'unknown');
  assert.ok(hasText(oneBy(unknownTree, 'data-region', 'assembly-last-round'), unknownPage.zh.assemblyDeliveryUnknown));

  // The bar says the same thing in its short form.
  const barPage = makePage({
    primitives: 'throw',
    responses: defaultResponses({
      [PATHS.assemblyStatus]: {
        payload: assemblyFixture({ session: 's2', record: unknown, committed: committedFoldFixture('MINE') }),
      },
    }),
  });
  const bar = makeAssemblyBar(barPage, { session: { sessionId: 's2' } });
  const barTree = await bar.flush();
  assert.equal(
    barValueOf(barTree, 'bar-assembly'),
    barPage.zh.barLastSummary.replace('{summary}', barPage.zh.barSummaryUnknown),
  );
  assert.equal(barRegionOf(barTree, 'bar-assembly').props['data-tone'], 'warn');
});

test('client g-100 B2: the follow-up window is shared, bounded, and never polls an unprovable round', () => {
  const policy = loadClient('throw').module.__internals.assemblyAside;
  const limit = policy.HISTORY_POLL_LIMIT;
  assert.equal(limit, 8);
  const fold = (sections) => ({
    available: true,
    reason: null,
    sections,
    complete: false,
    needsRebuild: false,
    messages: [],
  });
  const recordOf = (lastAssembly, notice = null) => ({
    notice,
    lastAssembly,
    committed: { sections: [] },
  });
  const emptyLast = {
    assemblyState: 'empty',
    deliveryState: 'waiting',
    deliveryBasis: null,
    textMatched: null,
  };
  const waitingLast = {
    assemblyState: 'assembled',
    deliveryState: 'waiting',
    deliveryBasis: null,
    textMatched: null,
  };

  // 1) An empty round can never resolve — no follow-up, whatever the budget.
  assert.equal(
    policy.followUpPlan({ record: recordOf(emptyLast), committed: fold([{ name: 'x', text: 'a' }]) }, 0, limit).follow,
    false,
  );
  // 2) An assembled, waiting round with a readable committed view follows…
  const waitingPayload = { record: recordOf(waitingLast), committed: fold([{ name: 'x', text: 'a' }]) };
  assert.equal(policy.followUpPlan(waitingPayload, 0, limit).follow, true);
  assert.equal(policy.followUpPlan(waitingPayload, limit - 1, limit).follow, true);
  // …but stops at the cap (8 reads → stop).
  assert.equal(policy.followUpPlan(waitingPayload, limit, limit).follow, false, '满 8 次后停止');
  // 3) An unreadable committed fold is terminal too: no follow-up.
  assert.equal(
    policy.followUpPlan(
      { record: recordOf(waitingLast), committed: { available: false, reason: 'x', sections: [] } },
      0,
      limit,
    ).follow,
    false,
  );
  // 4) A historical conversation (no record, committed sections) follows, and
  //    shares the same budget; without committed sections it does not.
  assert.equal(
    policy.followUpPlan({ record: null, committed: fold([{ name: 'x', text: 'a' }]) }, 0, limit).follow,
    true,
  );
  assert.equal(policy.followUpPlan({ record: null, committed: fold([]) }, 0, limit).follow, false);
  // 5) A waiting notice shares the same window, so it cannot poll forever either.
  const noticeRecord = recordOf(null, { delivery: { state: 'waiting' } });
  assert.equal(
    policy.followUpPlan({ record: noticeRecord, committed: fold([]) }, limit, limit).follow,
    false,
    'notice waiting 也受同一窗口约束',
  );
});

test('client g-100 B2: re-entering「高级」restarts a bounded window only while the answer still wants evidence', async () => {
  const waitingRecord = lastRoundFixture({
    lastAssembly: {
      ...lastRoundFixture().lastAssembly,
      deliveryState: 'waiting',
      deliveryBasis: null,
      textMatched: null,
    },
  });
  const page = makeOpenPage({
    useSessions: sessionsHook(SESSIONS_STATE),
    responses: defaultResponses({
      [PATHS.assemblyStatus]: {
        payload: assemblyFixture({ session: 's2', record: waitingRecord, committed: committedFoldFixture('MINE') }),
      },
    }),
  });
  let tree = await openTab(page, 'advanced');
  const afterFirst = urlsFor(page, PATHS.assemblyStatus).length;
  assert.ok(afterFirst >= 1, 'the tab entry reads at least once');
  // Leave and come back: the cached answer still wants evidence, so the window
  // restarts (one read) instead of freezing a「waiting」forever.
  await openTab(page, 'mine');
  tree = await openTab(page, 'advanced');
  assert.ok(
    urlsFor(page, PATHS.assemblyStatus).length > afterFirst,
    'a waiting answer is re-read on re-entry; only a terminal answer reuses the cache',
  );
  assert.equal(oneBy(tree, 'data-region', 'assembly-status').props['data-delivery-state'], 'waiting');

  // A terminal answer (delivered) keeps the g-073 R3 reuse: re-entry costs nothing.
  const settledPage = makeOpenPage({
    useSessions: sessionsHook(SESSIONS_STATE),
    responses: defaultResponses({
      [PATHS.assemblyStatus]: {
        payload: assemblyFixture({ session: 's2', record: lastRoundFixture(), committed: committedFoldFixture(null) }),
      },
    }),
  });
  await openTab(settledPage, 'advanced');
  const settledReads = urlsFor(settledPage, PATHS.assemblyStatus).length;
  await openTab(settledPage, 'mine');
  await openTab(settledPage, 'advanced');
  assert.equal(urlsFor(settledPage, PATHS.assemblyStatus).length, settledReads, '终态复用缓存（g-073 R3 不变）');
});

// ---------------------------------------------------------------------------
// g-100 resume: a historical session's first read lands before `sessions.get()`
// can see it. The read is `available:false` with `code: 'not-in-store'`; the
// surfaces must say "unavailable (reason)" — never a bare「暂无」and never a
// fabricated committed set — and retry inside one bounded window.
// ---------------------------------------------------------------------------

test('client g-100 resume: only the in-flight `not-in-store` shape earns the bounded retry', () => {
  const policy = loadClient('throw').module.__internals.assemblyAside;
  const limit = policy.HISTORY_POLL_LIMIT;
  const pending = {
    record: null,
    committed: { available: false, code: 'not-in-store', reason: 'the session is not in the store' },
  };
  assert.equal(policy.followUpPlan(pending, 0, limit).follow, true);
  assert.equal(policy.followUpPlan(pending, limit - 1, limit).follow, true);
  assert.equal(policy.followUpPlan(pending, limit, limit).follow, false, '满窗停止，不无限轮询');
  assert.equal(
    policy.followUpPlan({ record: null, committed: { available: false, code: 'no-service', reason: 'x' } }, 0, limit).follow,
    false,
    '服务缺失是终态，重试无用',
  );
  assert.equal(
    policy.followUpPlan({ record: null, committed: { available: false, code: 'fold-failed', reason: 'x' } }, 0, limit).follow,
    false,
  );
  assert.equal(policy.followUpPlan({ record: null, committed: null }, 0, limit).follow, false, '没有 committed 视图可等');

  const bar = loadClient('throw').module.__internals.composerBar;
  assert.equal(bar.historyPendingOf({ ok: true, payload: pending }), true);
  assert.equal(bar.historyPendingOf({ ok: false, payload: pending }), false, '失败的读不进入重试链');
  assert.equal(
    bar.historyPendingOf({ ok: true, payload: { record: null, committed: { available: false, code: 'no-service' } } }),
    false,
  );
  assert.equal(
    bar.historyPendingOf({ ok: true, payload: { record: { notice: null }, committed: { available: false, code: 'not-in-store' } } }),
    false,
    '已有 record 就不是首读 pending',
  );
});

test('client g-100 resume: an unavailable historical read states the reason instead of「暂无」or a fabricated set', async () => {
  const payload = assemblyFixture({
    session: 's2',
    record: null,
    committed: {
      available: false,
      code: 'not-in-store',
      reason: 'the session is not in the store',
      sections: [],
      complete: false,
      needsRebuild: false,
      messages: [],
    },
  });
  const page = makeOpenPage({
    useSessions: sessionsHook(SESSIONS_STATE),
    responses: defaultResponses({ [PATHS.assemblyStatus]: { payload } }),
  });
  const tree = await openTab(page, 'advanced');
  const note = oneBy(tree, 'data-assembly-note', 'history-unavailable');
  assert.ok(hasText(note, 'the session is not in the store'), '原因随文案一起显示');
  assert.equal(
    collect(tree, (node) => node.props && node.props['data-assembly-note'] === 'no-record').length,
    0,
    '不是裸「暂无」',
  );
  assert.equal(
    collect(tree, (node) => node.props && node.props['data-region'] === 'assembly-last-round').length,
    0,
    '没有伪造最近一轮或历史已提交',
  );

  const barPage = makePage({
    primitives: 'throw',
    responses: defaultResponses({ [PATHS.assemblyStatus]: { payload } }),
  });
  const bar = makeAssemblyBar(barPage, { session: { sessionId: 's2' } });
  const barTree = await bar.flush();
  assert.equal(barValueOf(barTree, 'bar-assembly'), barPage.zh.barHistoryUnavailable);
  assert.ok(
    String(barValueNodeOf(barTree, 'bar-assembly').props.title).includes('the session is not in the store'),
    'tooltip 带原因',
  );
});
// ---------------------------------------------------------------------------
// g-102: the bar's history retry chain is a **component-level** policy. The pure
// `historyPendingOf` / `followUpPlan` cases above only answer "is this shape
// pending?"; these four drive the real `ComposerAssemblyBar` through its own
// effects and injected clock, so the window (8), the hidden gate, the Session
// reset and the unmount cleanup are asserted on the code that ships.
// ---------------------------------------------------------------------------

/** The one `not-in-store` assembly answer the retry chain exists for. */
function pendingHistoryPayload(session = 's1') {
  return assemblyFixture({
    session,
    record: null,
    committed: {
      available: false,
      code: 'not-in-store',
      reason: 'the session is not in the store',
      sections: [],
      complete: false,
      needsRebuild: false,
      messages: [],
    },
  });
}

/** A `not-in-store` page plus a live bar with an injected clock; `delays` records every armed timer. */
function makePendingHistoryBar(pending = pendingHistoryPayload()) {
  const clock = makeFakeClock(1000);
  const delays = [];
  const doc = makeLiveDocument('visible');
  const page = makePage({
    primitives: 'throw',
    responses: defaultResponses({ [PATHS.assemblyStatus]: { payload: pending } }),
    enforceEffectDeps: true,
  });
  const bar = makeAssemblyBar(page, {
    session: { sessionId: 's1' },
    livePollMs: 0,
    liveDocument: doc,
    liveSetTimeout: (fn, ms) => {
      delays.push(ms);
      return clock.setTimeout(fn, ms);
    },
    liveClearTimeout: clock.clearTimeout,
    liveNow: clock.now,
  });
  return { page, bar, clock, doc, delays };
}

test('client g-102: the bar retries a `not-in-store` first read at most 8 times, then stops', async () => {
  const { page, bar, clock, delays } = makePendingHistoryBar();
  await bar.flush();
  assert.equal(page.router.calls.length, 3, '首读是三条 GET');
  assert.equal(clock.pending(), 1, 'pending 答案排了一次有界重试');
  assert.deepEqual(delays, [2500], '重试间隔沿用共享窗口 ASSEMBLY_POLL_MS');
  for (let round = 0; round < 8; round += 1) {
    clock.advance(2500);
    await bar.flush();
  }
  assert.equal(page.router.calls.length, 27, '首读 + 8 次重试 = 9 轮 × 3 条');
  assert.equal(clock.pending(), 0, '第 8 次后不再排期（上限）');
  assert.deepEqual(delays, Array(8).fill(2500), '恰好 8 个 2.5 s 的定时器');
  clock.advance(600000);
  await bar.flush();
  assert.equal(page.router.calls.length, 27, '上限之后时间再走也不读');
  assert.equal(barValueOf(bar.draw(), 'bar-assembly'), page.zh.barHistoryUnavailable, '终态文案留下');
});

test('client g-102: a retry timer that fires into a hidden tab schedules nothing', async () => {
  const { page, bar, clock, doc } = makePendingHistoryBar();
  await bar.flush();
  assert.equal(clock.pending(), 1);
  doc.visibilityState = 'hidden';
  clock.advance(2500);
  await bar.flush();
  assert.equal(page.router.calls.length, 3, '隐藏时触发不读');
  assert.equal(clock.pending(), 0, '隐藏时不重新排期');
  clock.advance(600000);
  await bar.flush();
  assert.equal(page.router.calls.length, 3, '隐藏期间一直零请求');
  // Coming back does not inherit the stale timer; the visibility trigger reads once.
  doc.visibilityState = 'visible';
  doc.fire('visibilitychange');
  await bar.flush();
  assert.equal(page.router.calls.length, 6, '切回可见立即读一轮三条');
  assert.equal(clock.pending(), 1, '并重新进入有界窗口');
});

test('client g-102: switching Session resets the retry budget and clears the old timer', async () => {
  const { page, bar, clock, delays } = makePendingHistoryBar();
  await bar.flush();
  for (let round = 0; round < 2; round += 1) {
    clock.advance(2500);
    await bar.flush();
  }
  assert.equal(page.router.calls.length, 9, 's1 已用掉两次重试');
  bar.props.session = { sessionId: 's2' };
  await bar.flush();
  assert.equal(page.router.calls.length, 12, '切 Session 立即按 s2 读三条');
  assert.equal(clock.pending(), 1, '旧 timer 已被清掉，只留 s2 的一个');
  for (let round = 0; round < 8; round += 1) {
    clock.advance(2500);
    await bar.flush();
  }
  assert.equal(page.router.calls.length, 36, 's2 仍有完整的 8 次窗口（预算已重置）');
  assert.equal(clock.pending(), 0, 's2 满窗后停止');
  assert.equal(delays.length, 11, 's1 两次 + s2 八次 + 切会话时的那一次');
});

test('client g-102: unmount cleanup clears the armed history retry timer', async () => {
  const clock = makeFakeClock(1000);
  const doc = makeLiveDocument('visible');
  const page = makePage({
    primitives: 'throw',
    responses: defaultResponses({ [PATHS.assemblyStatus]: { payload: pendingHistoryPayload() } }),
    enforceEffectDeps: true,
  });
  const registration = page.mounted.registrations.find((entry) => entry.options.name === 'conversation.input.dock');
  assert.notEqual(registration, undefined, 'the assembly bar entry is registered');
  const bound = {
    t: (key) => dict(page.mounted.dictionaries, NS, key, page.language),
    session: { sessionId: 's1' },
    livePollMs: 0,
    liveDocument: doc,
    liveSetTimeout: clock.setTimeout,
    liveClearTimeout: clock.clearTimeout,
    liveNow: clock.now,
  };
  const rendered = page.loaded.runtime.render(registration.component, bound);
  const cleanups = rendered.pending.map((effect) => effect());
  await settle();
  assert.equal(page.router.calls.length, 3);
  assert.equal(clock.pending(), 1, '重试 timer 已排');
  for (const cleanup of cleanups) {
    if (typeof cleanup === 'function') cleanup();
  }
  assert.equal(clock.pending(), 0, '卸载 cleanup 清掉了重试 timer');
  clock.advance(600000);
  await settle();
  assert.equal(page.router.calls.length, 3, '卸载后不再有重试读');
});

// #region g-109: composer bar mobile layout

test('client g-109: mobile is a container-width tier — 479 is mobile, 480–639 compact, 640 full', () => {
  const page = makePage({ primitives: 'throw', responses: defaultResponses() });
  const policy = page.loaded.module.__internals.composerBar;
  assert.equal(policy.MOBILE_WIDTH, 480);
  for (const width of [1, 320, 360, 375, 390, 414, 430, 479]) {
    assert.equal(policy.densityOf(width), 'mobile', `${width}px 走移动端`);
  }
  assert.equal(policy.densityOf(480), 'compact', '480 是既有 compact 的下边界，仍为 compact');
  for (const width of [481, 560, 639]) {
    assert.equal(policy.densityOf(width), 'compact', `${width}px 仍为 compact`);
  }
  for (const width of [640, 900]) {
    assert.equal(policy.densityOf(width), 'full', `${width}px 仍为 full`);
  }
  for (const unknown of [null, undefined, 0, -1, Number.NaN, '390']) {
    assert.equal(policy.densityOf(unknown), 'full', `未知宽度 ${String(unknown)} 仍按 full`);
  }
});

test('client g-109: ResizeObserver width — not the viewport — switches the bar to mobile and back', async () => {
  const page = makePage({ primitives: 'throw', responses: defaultResponses() });
  const seen = [];
  class FakeResizeObserver {
    constructor(callback) {
      this.callback = callback;
    }
    observe(node) {
      seen.push({ node, callback: this.callback });
    }
    disconnect() {}
  }
  const bar = makeAssemblyBar(page, { session: { sessionId: 's1' }, ResizeObserver: FakeResizeObserver });
  let tree = await bar.flush();
  const surfaceOf = (drawn) =>
    collect(drawn, (node) => node.props && node.props['data-composer-bar-surface'] !== undefined)[0];
  assert.equal(surfaceOf(tree).props.style.flexDirection, undefined, '没有测量值时不提前进入移动端');
  assert.equal(typeof tree.props.ref, 'function', '根节点带着测量 ref');
  tree.props.ref({ clientWidth: 390 });
  tree = bar.draw();
  assert.equal(surfaceOf(tree).props.style.display, 'grid', '390 的容器宽度触发移动端单行摘要');
  assert.equal(
    collect(tree, (node) => node.props && node.props['data-composer-bar-summary'] !== undefined).length,
    1,
    '移动端显示摘要行',
  );
  assert.equal(seen.length, 1, 'ResizeObserver 挂在根节点');
  seen[0].callback([{ contentRect: { width: 640 } }]);
  tree = bar.draw();
  assert.equal(surfaceOf(tree).props.style.display, 'flex', '回到 >=640 就是 full 形态');
  seen[0].callback([{ contentRect: { width: 480 } }]);
  tree = bar.draw();
  assert.equal(surfaceOf(tree).props.style.display, 'flex', '480 仍是 compact（无移动端网格）');
  assert.equal(
    collect(tree, (node) => node.props && node.props['data-bar-label'] !== undefined).length,
    0,
    '480 的 compact 依旧不显示 label',
  );
});

test('client g-109: mobile defaults to a collapsed single-line summary at 320–430px (no detail regions)', async () => {
  const widths = [320, 360, 375, 390, 414, 430];
  const widePage = makePage({ primitives: 'throw', responses: defaultResponses() });
  const wide = makeAssemblyBar(widePage, { session: { sessionId: 's1' }, barWidth: 900 });
  const wideTree = await wide.flush();
  const expectedSummary = barValueOf(wideTree, 'bar-assembly');
  for (const width of widths) {
    const page = makePage({ primitives: 'throw', responses: defaultResponses() });
    const bar = makeAssemblyBar(page, { session: { sessionId: 's1' }, barWidth: width });
    const tree = await bar.flush();
    assert.equal(tree.props['data-region'], 'composer-assembly-bar');
    assert.equal(tree.props.role, 'status', 'role=status 保留');
    assert.equal(tree.props['aria-live'], 'polite', 'aria-live=polite 保留');
    assert.deepEqual(
      barRegions(tree).map((node) => node.props['data-region']),
      ['bar-settings'],
      `${width}px: 折叠态只渲染设置区，四个明细区不渲染`,
    );
    assert.equal(
      collect(tree, (node) => node.props && node.props['data-bar-label'] !== undefined).length,
      0,
      `${width}px: 折叠态不渲染四个 label`,
    );
    assert.equal(
      collect(tree, (node) => node.props && node.props['data-bar-brand'] !== undefined).length,
      0,
      `${width}px: 品牌区隐藏`,
    );
    const surface = collect(tree, (node) => node.props && node.props['data-composer-bar-surface'] !== undefined)[0];
    assert.equal(surface.props.style.display, 'grid', `${width}px: 折叠行是单行网格`);
    assert.equal(surface.props.style.gridTemplateColumns, 'minmax(0, 1fr) auto');
    assert.equal(surface.props.style.gap, '6px 4px', `${width}px: 只用 gap 简写，避免 React 收缩长写时丢掉 desktop 的 gap`);
    assert.equal(surface.props.style.padding, '4px 6px');
    assert.equal(surface.props.style.borderRadius, 16);
    assert.equal(surface.props.style.minHeight, 44);
    // 一行 44px 的控件行 + 上下 4px padding + 上下 1px 边框 = 54px ≤ 56px。
    assert.equal(44 + 4 * 2 + 1 * 2, 54, '折叠 surface 高度预算 54px ≤ 56px');
    const summary = collect(tree, (node) => node.props && node.props['data-composer-bar-summary'] !== undefined)[0];
    assert.equal(summary.props.children, expectedSummary, `${width}px: 摘要与桌面装配结论逐字一致`);
    assert.equal(summary.props.style.gridColumn, '1');
    assert.equal(summary.props.style.gridRow, '1');
    assert.equal(summary.props.style.minWidth, 0, '摘要允许在网格列内收缩，不撑破行');
    assert.equal(summary.props.style.whiteSpace, 'normal');
    assert.equal(summary.props.style.overflowWrap, 'anywhere');
    assert.equal(summary.props.style.textOverflow, undefined, '摘要不依赖省略号截断核心结论');
    assert.equal(summary.props.style.overflow, undefined);
    const [toggle] = barButtonOf(tree, 'composer-bar-toggle');
    assert.notEqual(toggle, undefined, `${width}px: 展开按钮可见`);
    assert.equal(toggle.props.type, 'button', '原生 button：Enter/Space 可操作');
    assert.equal(toggle.props['aria-expanded'], false, '默认 aria-expanded=false');
    assert.equal(toggle.props['aria-label'], page.zh.expand, '展开按钮的 aria-label 走 locale');
    assert.equal(toggle.props.title, page.zh.expand);
    const detailsId = toggle.props['aria-controls'];
    assert.equal(typeof detailsId, 'string');
    assert.ok(detailsId.length > 0);
    const details = collect(tree, (node) => node.props && node.props.id === detailsId)[0];
    assert.notEqual(details, undefined, 'aria-controls 指向明细容器');
    assert.equal(details.props['data-composer-bar-details'], 'collapsed');
    assert.equal(details.props.style.display, 'none', '默认折叠');
    assert.equal(
      collect(details, (node) => node.props && node.props['data-region'] !== undefined).length,
      0,
      `${width}px: 明细区内容不渲染（也无可聚焦的隐藏控件）`,
    );
    assert.equal(barButtonOf(tree, 'composer-bar-refresh').length, 0, `${width}px: 刷新入口只在展开态出现`);
    const [settings] = barButtonOf(tree, 'composer-bar-settings');
    assert.notEqual(settings, undefined, `${width}px: 设置入口可见`);
    assert.equal(settings.props['aria-label'], page.zh.nav);
  }
});

test('client g-109: mobile expand/collapse round-trip syncs aria and renders four labelled full-value regions + refresh', async () => {
  const widths = [320, 360, 375, 390, 414, 430];
  const dataRegions = ['bar-sections', 'bar-user-layer', 'bar-workspace-layer', 'bar-assembly'];
  const widePage = makePage({ primitives: 'throw', responses: defaultResponses() });
  const wide = makeAssemblyBar(widePage, { session: { sessionId: 's1' }, barWidth: 900 });
  const wideTree = await wide.flush();
  const expectedValues = Object.fromEntries(dataRegions.map((region) => [region, barValueOf(wideTree, region)]));
  const expectedTones = Object.fromEntries(dataRegions.map((region) => [region, barRegionOf(wideTree, region).props['data-tone']]));
  const expectedHues = Object.fromEntries(dataRegions.map((region) => [region, barRegionOf(wideTree, region).props['data-bar-hue']]));
  const expectedLabels = {
    'bar-sections': widePage.zh.viewSections,
    'bar-user-layer': widePage.zh.barUserLabel,
    'bar-workspace-layer': widePage.zh.barWorkspaceLabel,
    'bar-assembly': widePage.zh.barAssemblyLabel,
  };
  for (const width of widths) {
    const page = makePage({ primitives: 'throw', responses: defaultResponses() });
    const bar = makeAssemblyBar(page, { session: { sessionId: 's1' }, barWidth: width });
    let tree = await bar.flush();
    const [toggle0] = barButtonOf(tree, 'composer-bar-toggle');
    toggle0.props.onClick();
    tree = bar.draw();
    const [toggle] = barButtonOf(tree, 'composer-bar-toggle');
    assert.equal(toggle.props['aria-expanded'], true, `${width}px: 展开后 aria-expanded=true`);
    assert.equal(toggle.props['aria-label'], page.zh.collapse, `${width}px: 展开后 aria-label 切到收起`);
    assert.equal(toggle.props.title, page.zh.collapse);
    assert.equal(toggle.props['aria-controls'], toggle0.props['aria-controls'], 'aria-controls 稳定');
    const details = collect(tree, (node) => node.props && node.props.id === toggle.props['aria-controls'])[0];
    assert.equal(details.props['data-composer-bar-details'], 'expanded');
    assert.equal(details.props.style.display, 'flex');
    assert.deepEqual(
      barRegions(tree).map((node) => node.props['data-region']),
      [...dataRegions, 'bar-settings'],
      `${width}px: 展开后四区按原顺序出现，设置区仍在最后`,
    );
    for (const region of dataRegions) {
      const node = barRegionOf(tree, region);
      assert.equal(node.props.style.display, 'grid', `${width}px ${region} 为网格行`);
      assert.equal(node.props.style.flex, '0 1 auto', `${width}px ${region} 不撑高`);
      assert.equal(barLabelOf(tree, region), expectedLabels[region], `${width}px ${region} label 可见且本地化`);
      assert.equal(barValueOf(tree, region), expectedValues[region], `${width}px ${region} 当前值未截断`);
      const value = barValueNodeOf(tree, region);
      assert.equal(value.props.style.whiteSpace, 'normal', '值可换行');
      assert.equal(value.props.style.overflow, 'visible');
      assert.equal(value.props.style.textOverflow, 'clip');
      assert.equal(value.props.style.overflowWrap, 'anywhere');
      assert.equal(value.props.style.gridColumn, '1 / -1');
      assert.equal(node.props['data-tone'], expectedTones[region], 'data-tone 不回归');
      assert.equal(node.props['data-bar-hue'], expectedHues[region], 'data-bar-hue 不回归');
    }
    const [refresh] = barButtonOf(tree, 'composer-bar-refresh');
    assert.notEqual(refresh, undefined, `${width}px: 展开后出现刷新入口`);
    assert.equal(
      collect(details, (node) => node.props && node.props['data-action'] === 'composer-bar-refresh').length,
      1,
      `${width}px: 刷新入口在明细区内`,
    );
    const [settings] = barButtonOf(tree, 'composer-bar-settings');
    assert.equal(settings.props['aria-label'], page.zh.nav, '设置入口仍在且 aria-label 保留');
    toggle.props.onClick();
    tree = bar.draw();
    const [again] = barButtonOf(tree, 'composer-bar-toggle');
    assert.equal(again.props['aria-expanded'], false, `${width}px: 再点收起后 aria-expanded=false`);
    assert.equal(again.props['aria-label'], page.zh.expand);
    assert.deepEqual(barRegions(tree).map((node) => node.props['data-region']), ['bar-settings'], '收起后只剩单行摘要');
    assert.equal(barButtonOf(tree, 'composer-bar-refresh').length, 0, '收起后刷新入口不渲染');
    const closedDetails = collect(tree, (node) => node.props && node.props.id === again.props['aria-controls'])[0];
    assert.equal(closedDetails.props.style.display, 'none');
    assert.equal(
      collect(closedDetails, (node) => node.props && node.props['data-region'] !== undefined).length,
      0,
      '收起后明细内容不渲染',
    );
    assert.equal(
      collect(tree, (node) => node.props && node.props['data-composer-bar-summary'] !== undefined).length,
      1,
      '收起恢复单行摘要',
    );
  }
});

test('client g-109: mobile toggle/refresh/settings hit boxes are >=44px and keep localized aria-labels', async () => {
  const page = makePage({ primitives: 'throw', responses: defaultResponses() });
  const bar = makeAssemblyBar(page, { session: { sessionId: 's1' }, barWidth: 390 });
  let tree = await bar.flush();
  const zh = page.zh;
  const check = (button, action, iconName, label) => {
    assert.notEqual(button, undefined, `${action} 仍在`);
    assert.equal(button.props.type, 'button');
    assert.equal(button.props['aria-label'], label, `${action} 的 aria-label 保留且本地化`);
    assert.equal(button.props.style.padding, 14);
    assert.equal(button.props.style.minWidth, 44);
    assert.equal(button.props.style.minHeight, 44);
    assert.equal(button.props.style.boxSizing, 'border-box');
    const icon = collect(button, (node) => node.props && node.props['data-bar-icon'] === iconName)[0];
    assert.notEqual(icon, undefined, `${action} 的图标仍在`);
    assert.equal(icon.props.width, 16, '图标视觉仍是 16px');
    assert.equal(icon.props.height, 16);
    assert.ok(icon.props.width + button.props.style.padding * 2 >= 44, '16 + 2×14 = 44');
  };
  check(barButtonOf(tree, 'composer-bar-toggle')[0], 'composer-bar-toggle', 'chevronDown', zh.expand);
  check(barButtonOf(tree, 'composer-bar-settings')[0], 'composer-bar-settings', 'settings', zh.nav);
  const settings = barRegionOf(tree, 'bar-settings');
  assert.equal(settings.props.style.justifyContent, 'flex-end', '操作区在移动端右对齐');
  assert.equal(collect(settings, (node) => node.props && node.props['data-bar-actions'] !== undefined).length, 1);
  barButtonOf(tree, 'composer-bar-toggle')[0].props.onClick();
  tree = bar.draw();
  check(barButtonOf(tree, 'composer-bar-toggle')[0], 'composer-bar-toggle', 'chevronUp', zh.collapse);
  check(barButtonOf(tree, 'composer-bar-refresh')[0], 'composer-bar-refresh', 'refresh', zh.refresh);
  check(barButtonOf(tree, 'composer-bar-settings')[0], 'composer-bar-settings', 'settings', zh.nav);
});

test('client g-109: every mount and session switch starts collapsed again', async () => {
  const page = makePage({ primitives: 'throw', responses: defaultResponses() });
  const bar = makeAssemblyBar(page, { session: { sessionId: 's1' }, barWidth: 390 });
  let tree = await bar.flush();
  barButtonOf(tree, 'composer-bar-toggle')[0].props.onClick();
  tree = bar.draw();
  assert.equal(barButtonOf(tree, 'composer-bar-toggle')[0].props['aria-expanded'], true, 's1 上可以展开');
  bar.props.session = { sessionId: 's2' };
  tree = bar.draw();
  assert.equal(barButtonOf(tree, 'composer-bar-toggle')[0].props['aria-expanded'], false, '切换会话默认折叠');
  assert.deepEqual(barRegions(tree).map((node) => node.props['data-region']), ['bar-settings']);
  barButtonOf(tree, 'composer-bar-toggle')[0].props.onClick();
  tree = bar.draw();
  assert.equal(barButtonOf(tree, 'composer-bar-toggle')[0].props['aria-expanded'], true, 's2 上可以再展开');
  bar.props.session = { sessionId: 's1' };
  tree = bar.draw();
  assert.equal(barButtonOf(tree, 'composer-bar-toggle')[0].props['aria-expanded'], false, '切回旧会话也保持折叠');
  const freshPage = makePage({ primitives: 'throw', responses: defaultResponses() });
  const fresh = makeAssemblyBar(freshPage, { session: { sessionId: 's1' }, barWidth: 390 });
  const freshTree = await fresh.flush();
  assert.equal(barButtonOf(freshTree, 'composer-bar-toggle')[0].props['aria-expanded'], false, '每次挂载默认折叠');
  assert.deepEqual(barRegions(freshTree).map((node) => node.props['data-region']), ['bar-settings']);
});

test('client g-109: root padding is density-independent — the content-box feedback settles at the 480px edge', async () => {
  // The ResizeObserver writes `entry.contentRect.width` (content-box) back into
  // `barWidth`, which picks the density, which picks the root padding. If the
  // padding differs per density, a root border-box width of 488–495px makes
  // contentRect flip 472–479 (mobile→pad 4×2)→480–487 (compact→pad 8×2)→…
  // forever. Simulate that loop (a fresh render per observed content width) and
  // demand a fixed point for every integer border-box width at the edge.
  const horizontalPaddingOf = (tree) => {
    const raw = tree.props.style.padding;
    assert.equal(typeof raw, 'string', '根节点带 padding 字符串');
    const literal = /^0 ([\d.]+)px$/.exec(raw);
    const token = /var\(--dsh-composer-dock-inset, ([\d.]+)px\)/.exec(raw);
    const perSide = literal !== null ? Number(literal[1]) : token !== null ? Number(token[1]) : null;
    assert.notEqual(perSide, null, `根 padding 必须可计算：${raw}`);
    return perSide * 2;
  };
  for (const borderWidth of [488, 489, 490, 491, 492, 493, 494, 495, 496]) {
    let observed = borderWidth;
    let fixed = false;
    const trace = [];
    for (let step = 0; step < 4; step += 1) {
      const page = makePage({ primitives: 'throw', responses: defaultResponses() });
      const bar = makeAssemblyBar(page, { session: { sessionId: 's1' }, barWidth: observed });
      const tree = await bar.flush();
      const padding = horizontalPaddingOf(tree);
      const next = borderWidth - padding;
      trace.push(`${observed}->${next}`);
      if (next === observed) {
        fixed = true;
        const surface = collect(tree, (node) => node.props && node.props['data-composer-bar-surface'] !== undefined)[0];
        const mobile = surface.props.style.display === 'grid';
        assert.equal(padding, 16, `border-box ${borderWidth}px：根水平 padding 固定，不随密度变化`);
        if (borderWidth <= 495) assert.equal(mobile, true, `border-box ${borderWidth}px 的 content 宽是 mobile 且不再回跳`);
        if (borderWidth === 496) assert.equal(mobile, false, '496-16=480 落回 compact，不来回切换');
        break;
      }
      observed = next;
    }
    assert.equal(fixed, true, `border-box ${borderWidth}px 的 contentRect 回写必须收敛，实际 ${trace.join(' | ')}`);
  }
});

test('client g-109: mobile summary uses the short verdict for a long-locale last round (German, 320px)', async () => {
  for (const [deliveryState, shortKey] of [['delivered', 'barSummaryDelivered'], ['unconfirmed', 'barSummaryUnconfirmed']]) {
    const record = lastRoundFixture({ lastAssembly: { ...lastRoundFixture().lastAssembly, deliveryState } });
    const payload = assemblyFixture({ session: 's2', record, committed: committedFoldFixture(null) });
    const page = makePage({
      primitives: 'throw',
      language: 'de',
      responses: defaultResponses({ [PATHS.assemblyStatus]: { payload } }),
    });
    const bar = makeAssemblyBar(page, { session: { sessionId: 's2' }, barWidth: 320 });
    let tree = await bar.flush();
    const summary = collect(tree, (node) => node.props && node.props['data-composer-bar-summary'] !== undefined)[0];
    assert.equal(summary.props.children, page.text[shortKey], '德语 lastAssembly 折叠摘要只用短 verdict');
    assert.ok(!summary.props.children.includes(page.text.assemblyLastTitle), '摘要不带「Letzte Runde」前缀');
    assert.equal(summary.props.style.whiteSpace, 'normal');
    assert.equal(summary.props.style.overflowWrap, 'anywhere');
    assert.equal(summary.props.style.textOverflow, undefined, '摘要不以省略号截断');
    // Expanding keeps the full sentence in the assembly detail region (desktop口径 unchanged).
    barButtonOf(tree, 'composer-bar-toggle')[0].props.onClick();
    tree = bar.draw();
    assert.equal(
      barValueOf(tree, 'bar-assembly'),
      page.text.barLastSummary.replace('{summary}', page.text[shortKey]),
      '展开明细里的 bar-assembly 仍是完整 barLastSummary',
    );
    // Desktop full is byte-for-byte the g-100 sentence (long form), unaffected by the mobile short.
    const desktopPage = makePage({
      primitives: 'throw',
      language: 'de',
      responses: defaultResponses({ [PATHS.assemblyStatus]: { payload } }),
    });
    const desktopBar = makeAssemblyBar(desktopPage, { session: { sessionId: 's2' }, barWidth: 900 });
    const desktopTree = await desktopBar.flush();
    assert.equal(
      barValueOf(desktopTree, 'bar-assembly'),
      desktopPage.text.barLastSummary.replace('{summary}', desktopPage.text[shortKey]),
      '桌面全宽仍显示完整 barLastSummary',
    );
  }
});

test('client g-109: 320px German loadFailed state collapses to a short verdict within the 56px budget', async () => {
  const failure = { status: 500, payload: { ok: false, code: 'assemble-failed', message: 'boom' } };
  const page = makePage({
    primitives: 'throw',
    language: 'de',
    responses: defaultResponses({ [PATHS.assemblyStatus]: failure }),
  });
  const bar = makeAssemblyBar(page, { session: { sessionId: 's1' }, barWidth: 320 });
  let tree = await bar.flush();
  const summary = collect(tree, (node) => node.props && node.props['data-composer-bar-summary'] !== undefined)[0];
  assert.equal(summary.props.children, page.text.errTitle, 'de loadFailed 折叠摘要用短 verdict（请求失败）');
  assert.notEqual(summary.props.children, page.text.loadFailed, '折叠摘要不是长的 loadFailed 全句');
  assert.equal(summary.props.style.lineHeight, '16px');
  assert.equal(summary.props.style.whiteSpace, 'normal');
  // ≤2 行预算：2×16=32 < 44 行高；44 + 2×4 padding + 2×1 border = 54 ≤56。
  const twoLineBudget = Math.max(44, 2 * 16) + 2 * 4 + 2 * 1;
  assert.ok(twoLineBudget <= 56, `320px 两行折叠预算 ${twoLineBudget}px ≤ 56px`);
  // 展开后的明细与桌面仍是完整 loadFailed：assemblyValue.text 没被改。
  barButtonOf(tree, 'composer-bar-toggle')[0].props.onClick();
  tree = bar.draw();
  assert.equal(barValueOf(tree, 'bar-assembly'), page.text.loadFailed, '展开明细保留完整 loadFailed 文案');
  const desktopPage = makePage({
    primitives: 'throw',
    language: 'de',
    responses: defaultResponses({ [PATHS.assemblyStatus]: failure }),
  });
  const desktopBar = makeAssemblyBar(desktopPage, { session: { sessionId: 's1' }, barWidth: 900 });
  const desktopTree = await desktopBar.flush();
  assert.equal(barValueOf(desktopTree, 'bar-assembly'), desktopPage.text.loadFailed, '桌面 full 仍显示完整 loadFailed 文案');
});

test('client g-109: data-driven — every collapsed-reachable summary in all 8 locales fits the 320px two-line budget', () => {
  // The real 320px layout gives the summary a 143px box at 12px/16px
  // (measured in the headless browser: rootW=265, surface padding/border and
  // the two 44px buttons leave 143px). The conservative per-codepoint widths
  // below over-estimate Latin glyphs (7.8px) and size CJK/fullwidth at 12px;
  // the review's real DOM measurement agrees with this model: before the R4
  // fix only de `loadFailed` estimated 3 lines, and every other reachable
  // summary estimated ≤2 lines across all 8 dictionaries.
  const estimateLines = (text, width) => {
    let lines = 1;
    let line = 0;
    for (const ch of text) {
      const wide = /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6\u2026]/.test(ch);
      const w = ch === ' ' ? 3 : wide ? 12 : 7.8;
      if (line + w > width) {
        lines += 1;
        line = w;
      } else {
        line += w;
      }
    }
    return lines;
  };
  const localeFiles = readdirSync(join(here, '..', 'locale')).filter((name) => name.endsWith('.json')).sort();
  assert.equal(localeFiles.length, 8, '8 个 locale 词典全部参与断言');
  for (const file of localeFiles) {
    const dict = JSON.parse(readFileSync(join(here, '..', 'locale', file), 'utf8'));
    // All collapsed-reachable branches: no-session, loading, loadFailed short,
    // the four barSummary* verdicts, history committed/unavailable, and the
    // last-round short verdicts (the same four barSummary* keys).
    const summaries = {
      barNoSession: dict.barNoSession,
      loading: dict.loading,
      errTitle: dict.errTitle,
      barSummaryNone: dict.barSummaryNone,
      barSummaryDelivered: dict.barSummaryDelivered,
      barSummaryUnconfirmed: dict.barSummaryUnconfirmed,
      barSummaryUnknown: dict.barSummaryUnknown,
      barSummaryNotAssembled: dict.barSummaryNotAssembled,
      barHistoryUnavailable: dict.barHistoryUnavailable,
      barHistoryCommitted: dict.barHistoryCommitted.replace('{sections}', '9999'),
    };
    for (const [key, text] of Object.entries(summaries)) {
      assert.equal(typeof text, 'string', `${file}: ${key} 存在`);
      assert.ok(text.length > 0, `${file}: ${key} 非空`);
      const lines = estimateLines(text, 143);
      assert.ok(lines <= 2, `${file} ${key}: 估算 ${lines} 行 > 2（320px summary 宽 143，text=${JSON.stringify(text)}）`);
    }
    // The long loadFailed sentence is preserved (not removed) but only shows
    // in the expanded detail / desktop, never in the collapsed summary.
    assert.ok(dict.loadFailed.length > 0, `${file}: loadFailed 长文案仍在`);
    assert.equal(estimateLines(dict.loadFailed, 143) > 2, file === 'de.json', `${file}: loadFailed 是否超两行与真机/评审实测一致（仅 de）`);
  }
});

test('client g-109: full (>=640) and compact (480–639) keep the g-086 styles byte-for-byte', async () => {
  const dataRegions = ['bar-sections', 'bar-user-layer', 'bar-workspace-layer', 'bar-assembly'];
  for (const [width, density] of [
    [640, 'full'],
    [900, 'full'],
    [480, 'compact'],
    [560, 'compact'],
    [639, 'compact'],
  ]) {
    const page = makePage({ primitives: 'throw', responses: defaultResponses() });
    const bar = makeAssemblyBar(page, { session: { sessionId: 's1' }, barWidth: width });
    const tree = await bar.flush();
    const surface = collect(tree, (node) => node.props && node.props['data-composer-bar-surface'] !== undefined)[0];
    assert.equal(surface.props.style.flexDirection, undefined, `${width}px 不变形为移动列`);
    assert.equal(surface.props.style.flexWrap, 'nowrap');
    assert.equal(surface.props.style.alignItems, 'center');
    assert.equal(surface.props.style.gap, 12);
    assert.equal(surface.props.style.padding, '5px 12px');
    assert.equal(surface.props.style.borderRadius, 999);
    for (const region of dataRegions) {
      const node = barRegionOf(tree, region);
      assert.equal(node.props.style.display, 'flex');
      assert.equal(node.props.style.flex, '0 1 auto');
      const value = barValueNodeOf(tree, region);
      assert.equal(value.props.style.whiteSpace, 'nowrap');
      assert.equal(value.props.style.overflow, 'hidden');
      assert.equal(value.props.style.textOverflow, 'ellipsis');
      assert.equal(value.props.style.gridColumn, undefined);
      assert.equal(value.props.style.overflowWrap, undefined);
    }
    assert.equal(barRegionOf(tree, 'bar-settings').props.style.justifyContent, undefined);
    const labelCount = collect(tree, (node) => node.props && node.props['data-bar-label'] !== undefined).length;
    assert.equal(labelCount, density === 'full' ? 4 : 0, `${width}px 的 label 策略不变`);
    const brandNameCount = collect(tree, (node) => node.props && node.props['data-bar-brand-name'] !== undefined).length;
    assert.equal(brandNameCount, density === 'full' ? 1 : 0, `${width}px 的品牌名策略不变`);
    for (const action of ['composer-bar-refresh', 'composer-bar-settings']) {
      const [button] = barButtonOf(tree, action);
      assert.equal(button.props.style.padding, 0, `${width}px ${action} 不出现移动端内边距`);
      assert.equal(button.props.style.minWidth, undefined);
      assert.equal(button.props.style.minHeight, undefined);
    }
  }
});

// #endregion

test('client: g-112 the scope picker lists workspace directory layers and saves to the chosen one', async () => {
  const r0 = '/w/g112-layer-r0';
  const r1 = '/w/g112-layer-r1';
  const layers = [
    {
      id: r0,
      root: r0,
      path: `${r0}/.dsh-prompt-setting/overrides.json`,
      enabled: true,
      reason: null,
      overrides: [],
      primary: true,
    },
    {
      id: r1,
      root: r1,
      path: `${r1}/.dsh-prompt-setting/overrides.json`,
      enabled: true,
      reason: null,
      overrides: [],
      primary: false,
    },
  ];
  const snapshot = snapshotFixture();
  snapshot.layers = {
    ...snapshot.layers,
    workspace: { enabled: true, path: layers[0].path, reason: null },
    workspaceLayers: layers,
  };
  const overrides = overridesFixture({
    workspace: { layer: 'workspace', enabled: true, path: layers[0].path, reason: null, overrides: [] },
    workspaceLayers: layers,
  });
  const page = makeOpenPage({
    useSessions: sessionsHook(WORKSPACE_SESSIONS),
    useWorkspaces: workspacesHook(workspacesFixture()),
    responses: defaultResponses({
      [PATHS.snapshot]: { payload: snapshot },
      [PATHS.overrides]: { payload: overrides },
    }),
  });
  let tree = await page.flush();
  const options = collect(
    tree,
    (node) => node.props && node.props['data-action'] === 'select-workspace-directory',
  );
  assert.equal(options.length, 2, 'the picker lists every directory layer');
  assert.deepEqual(
    options.map((node) => node.props['data-workspace-directory']),
    [r0, r1],
    'each option carries the identifier the host returned, not a path invented here',
  );
  assert.ok(strings(options[0]).join(' ').includes(r0), 'the label names the first directory');
  assert.ok(strings(options[1]).join(' ').includes(r1), 'and distinguishes the same workspace\'s other directory');
  assert.equal(options[0].props['data-selected'], 'true', 'the main directory is the default selection');

  // Selecting the additional directory moves the write target and re-reads with `dir=`.
  clickNode(options[1]);
  tree = await page.flush();
  const selected = collect(
    tree,
    (node) => node.props && node.props['data-action'] === 'select-workspace-directory' && node.props['data-selected'] === 'true',
  );
  assert.equal(selected.length, 1);
  assert.equal(selected[0].props['data-workspace-directory'], r1);
  const lastRead = page.router.calls.filter((call) => call.url.includes(`dir=${encodeURIComponent(r1)}`));
  assert.ok(lastRead.length >= 2, 'snapshot and overrides were re-read with the selected directory id');

  typeInto(tree, 'mine-text', 'EXTRA DIRECTORY TEXT');
  tree = await page.flush();
  clickButton(tree, { 'data-action': 'mine-save' });
  tree = await page.flush();
  const put = page.router.calls.filter((call) => call.init && call.init.method === 'PUT');
  assert.equal(put.length, 1, 'one write');
  const body = JSON.parse(put[0].init.body);
  assert.equal(body.layer, 'workspace');
  assert.equal(body.dir, r1, 'the write names the chosen directory layer');
  assert.equal(body.session, 'a3');
  assert.equal(body.section.text, 'EXTRA DIRECTORY TEXT');
});

test('client: g-112 an additional directory also scopes history, diff, rollback and advanced reset/legacy', async () => {
  const r0 = '/w/g112-scope-r0';
  const r1 = '/w/g112-scope-r1';
  const layers = [
    {
      id: r0,
      root: r0,
      path: `${r0}/.dsh-prompt-setting/overrides.json`,
      enabled: true,
      reason: null,
      overrides: [],
      primary: true,
    },
    {
      id: r1,
      root: r1,
      path: `${r1}/.dsh-prompt-setting/overrides.json`,
      enabled: true,
      reason: null,
      overrides: [],
      primary: false,
    },
  ];
  const snapshot = snapshotFixture();
  snapshot.layers = {
    ...snapshot.layers,
    workspace: { enabled: true, path: layers[0].path, reason: null },
    workspaceLayers: layers,
  };
  const overrides = overridesFixture({
    workspace: {
      layer: 'workspace',
      enabled: true,
      path: layers[0].path,
      reason: null,
      overrides: [{ name: 'project:alpha', action: 'replace', text: 'WS ALPHA' }],
    },
    workspaceLayers: layers,
  });
  const page = makeOpenPage({
    useSessions: sessionsHook(WORKSPACE_SESSIONS),
    useWorkspaces: workspacesHook(workspacesFixture()),
    responses: defaultResponses({
      [PATHS.snapshot]: { payload: snapshot },
      [PATHS.overrides]: { payload: overrides },
    }),
  });
  let tree = await page.flush();
  const options = collect(
    tree,
    (node) => node.props && node.props['data-action'] === 'select-workspace-directory',
  );
  clickNode(options[1]);
  tree = await page.flush();
  const dirParam = `dir=${encodeURIComponent(r1)}`;

  // The history log and its diff follow the selected directory.
  tree = await openHistory(page);
  clickTab(tree, 'history-layer', 'workspace');
  tree = await page.flush();
  const historyUrls = urlsFor(page, PATHS.history);
  assert.ok(historyUrls.at(-1).includes(dirParam), 'the workspace history request carries the selected dir');
  clickNode(historyRowOf(tree, '2'));
  tree = await page.flush();
  clickNode(historyRowOf(tree, '1'));
  tree = await page.flush();
  assert.ok(
    urlsFor(page, PATHS.diff).some((url) => url.includes(dirParam)),
    'the diff request carries the same dir',
  );

  // Rollback targets the same directory file.
  clickButton(historyRowOf(tree, '1'), { 'data-action': 'history-rollback', 'data-history-id': '1' });
  tree = await page.flush();
  clickButton(oneBy(tree, 'data-region', 'confirm-overlay'), { 'data-action': 'confirm-yes' });
  tree = await page.flush();
  assert.ok(
    urlsFor(page, PATHS.rollback).some((url) => url.includes(dirParam)),
    'the rollback request carries the same dir',
  );

  // 「高级」reads and both layer-wide DELETE actions use the same directory.
  tree = await openAdvanced(page);
  clickTab(tree, 'advanced-layer', 'workspace');
  tree = await page.flush();
  assert.ok(
    page.router.calls.some((call) => call.url.includes(PATHS.snapshot) && call.url.includes(dirParam)),
    'the advanced snapshot read carries the dir',
  );
  assert.ok(
    page.router.calls.some((call) => call.url.includes(PATHS.overrides) && call.url.includes(dirParam)),
    'the advanced overrides read carries the dir',
  );

  clickButton(tree, { 'data-action': 'legacy-clear' });
  tree = await page.flush();
  clickButton(oneBy(tree, 'data-region', 'confirm-overlay'), { 'data-action': 'confirm-yes' });
  tree = await page.flush();
  assert.ok(
    page.router.calls.some(
      (call) => call.init && call.init.method === 'DELETE' && call.url.includes('legacy=true') && call.url.includes(dirParam),
    ),
    'legacy clear carries the selected dir',
  );

  clickButton(tree, { 'data-action': 'reset-layer' });
  tree = await page.flush();
  clickButton(oneBy(tree, 'data-region', 'confirm-overlay'), { 'data-action': 'confirm-yes' });
  tree = await page.flush();
  assert.ok(
    page.router.calls.some(
      (call) => call.init && call.init.method === 'DELETE' && call.url.includes('reset=true') && call.url.includes(dirParam),
    ),
    'reset layer carries the selected dir',
  );
});

test('client: g-112 a directory is only sent to history/advanced scopes of its own workspace', async () => {
  const r0 = '/w/g112-detach-r0';
  const r1 = '/w/g112-detach-r1';
  const layers = [
    { id: r0, root: r0, path: `${r0}/.dsh-prompt-setting/overrides.json`, enabled: true, reason: null, overrides: [], primary: true },
    { id: r1, root: r1, path: `${r1}/.dsh-prompt-setting/overrides.json`, enabled: true, reason: null, overrides: [], primary: false },
  ];
  const snapshot = snapshotFixture();
  snapshot.layers = {
    ...snapshot.layers,
    workspace: { enabled: true, path: layers[0].path, reason: null },
    workspaceLayers: layers,
  };
  const overrides = overridesFixture({
    workspace: {
      layer: 'workspace',
      enabled: true,
      path: layers[0].path,
      reason: null,
      overrides: [{ name: 'project:alpha', action: 'replace', text: 'WS ALPHA' }],
    },
    workspaceLayers: layers,
  });
  const page = makeOpenPage({
    useSessions: sessionsHook(WORKSPACE_SESSIONS),
    useWorkspaces: workspacesHook(workspacesFixture()),
    responses: defaultResponses({
      [PATHS.snapshot]: { payload: snapshot },
      [PATHS.overrides]: { payload: overrides },
    }),
  });
  let tree = await page.flush();
  const options = collect(
    tree,
    (node) => node.props && node.props['data-action'] === 'select-workspace-directory',
  );
  clickNode(options[1]);
  tree = await page.flush();
  const dirParam = `dir=${encodeURIComponent(r1)}`;

  // History: a1 is the workspace representative of a3's workspace (dir valid),
  // b1 is another workspace (dir must not be forwarded), then back to a1.
  tree = await openHistory(page);
  clickTab(tree, 'history-layer', 'workspace');
  tree = await page.flush();
  assert.ok(urlsFor(page, PATHS.history).at(-1).includes(dirParam), 'the same workspace scope carries dir');
  clickButton(tree, { 'data-action': 'history-scope-toggle' });
  tree = await page.flush();
  clickButton(tree, { 'data-role': 'history-scope-option', 'data-history-scope-option': 'b1' });
  tree = await page.flush();
  const b1History = urlsFor(page, PATHS.history).at(-1);
  assert.ok(b1History.includes('workspace=b1'));
  assert.equal(b1History.includes(dirParam), false, 'another workspace scope does not carry the old dir');
  clickButton(tree, { 'data-action': 'history-scope-toggle' });
  tree = await page.flush();
  clickButton(tree, { 'data-role': 'history-scope-option', 'data-history-scope-option': 'a1' });
  tree = await page.flush();
  assert.ok(urlsFor(page, PATHS.history).at(-1).includes(dirParam), 'switching back restores dir');

  // Advanced: its own scope selector obeys the same workspace rule, including
  // both layer-wide DELETE actions.
  tree = await openAdvanced(page);
  let mark = page.router.calls.length;
  clickButton(tree, { 'data-action': 'advanced-scope-toggle' });
  tree = await page.flush();
  clickButton(tree, { 'data-advanced-scope-option': 'b1' });
  tree = await page.flush();
  const b1Reads = page.router.calls.slice(mark).filter((call) => call.url.includes('session=b1'));
  assert.ok(b1Reads.some((call) => call.url.includes(PATHS.snapshot)));
  assert.equal(b1Reads.some((call) => call.url.includes(dirParam)), false, 'b1 advanced reads drop the foreign dir');

  clickTab(tree, 'advanced-layer', 'workspace');
  tree = await page.flush();
  clickButton(tree, { 'data-action': 'reset-layer' });
  tree = await page.flush();
  clickButton(oneBy(tree, 'data-region', 'confirm-overlay'), { 'data-action': 'confirm-yes' });
  tree = await page.flush();
  let deletes = page.router.calls.filter((call) => call.init && call.init.method === 'DELETE' && call.url.includes('reset=true'));
  assert.ok(deletes.length > 0);
  assert.equal(deletes.at(-1).url.includes(dirParam), false, 'b1 reset does not carry the foreign dir');
  assert.ok(deletes.at(-1).url.includes('session=b1'));

  clickButton(tree, { 'data-action': 'legacy-clear' });
  tree = await page.flush();
  clickButton(oneBy(tree, 'data-region', 'confirm-overlay'), { 'data-action': 'confirm-yes' });
  tree = await page.flush();
  deletes = page.router.calls.filter((call) => call.init && call.init.method === 'DELETE' && call.url.includes('legacy=true'));
  assert.equal(deletes.at(-1).url.includes(dirParam), false, 'b1 legacy clear does not carry the foreign dir');

  mark = page.router.calls.length;
  clickButton(tree, { 'data-action': 'advanced-scope-toggle' });
  tree = await page.flush();
  clickButton(tree, { 'data-advanced-scope-option': 'a1' });
  tree = await page.flush();
  const back = page.router.calls.slice(mark).filter((call) => call.url.includes('session=a1'));
  assert.ok(back.some((call) => call.url.includes(PATHS.snapshot) && call.url.includes(dirParam)), 'back on a1 the dir is sent again');
});

test('client: g-112 switching the workspace directory clears history and diff selection state', async () => {
  const r0 = '/w/g112-reset-r0';
  const r1 = '/w/g112-reset-r1';
  const layers = [
    { id: r0, root: r0, path: `${r0}/.dsh-prompt-setting/overrides.json`, enabled: true, reason: null, overrides: [], primary: true },
    { id: r1, root: r1, path: `${r1}/.dsh-prompt-setting/overrides.json`, enabled: true, reason: null, overrides: [], primary: false },
  ];
  const snapshot = snapshotFixture();
  snapshot.layers = {
    ...snapshot.layers,
    workspace: { enabled: true, path: layers[0].path, reason: null },
    workspaceLayers: layers,
  };
  const overrides = overridesFixture({
    workspace: { layer: 'workspace', enabled: true, path: layers[0].path, reason: null, overrides: [] },
    workspaceLayers: layers,
  });
  const page = makeOpenPage({
    useSessions: sessionsHook(WORKSPACE_SESSIONS),
    useWorkspaces: workspacesHook(workspacesFixture()),
    responses: defaultResponses({
      [PATHS.snapshot]: { payload: snapshot },
      [PATHS.overrides]: { payload: overrides },
    }),
  });
  let tree = await page.flush();
  let options = collect(tree, (node) => node.props && node.props['data-action'] === 'select-workspace-directory');
  clickNode(options[1]);
  tree = await page.flush();

  tree = await openHistory(page);
  clickTab(tree, 'history-layer', 'workspace');
  tree = await page.flush();
  clickNode(historyRowOf(tree, '2'));
  tree = await page.flush();
  clickNode(historyRowOf(tree, '1'));
  tree = await page.flush();
  assert.ok(oneBy(tree, 'data-region', 'history-diff-modal'), 'a diff selection is open');
  assert.deepEqual(selectedHistoryRows(tree).length, 2);

  tree = await openTab(page, 'mine', tree);
  options = collect(tree, (node) => node.props && node.props['data-action'] === 'select-workspace-directory');
  clickNode(options[0]);
  tree = await page.flush();

  tree = await openTab(page, 'history', tree);
  assert.equal(noHistoryModal(tree), true, 'the old-file modal is gone');
  assert.deepEqual(selectedHistoryRows(tree), [], 'the old-file selection is cleared');
  assert.equal(oneBy(tree, 'data-region', 'history-pager').props['data-history-offset'], '0', 'the old offset is reset');
});

test('client: g-112 the collapsed scope and write target name the selected directory layer', async () => {
  const r0 = '/w/g112-n1-r0';
  const r1 = '/w/g112-n1-r1';
  const layers = [
    { id: r0, root: r0, path: `${r0}/.dsh-prompt-setting/overrides.json`, enabled: true, reason: null, overrides: [], primary: true },
    { id: r1, root: r1, path: `${r1}/.dsh-prompt-setting/overrides.json`, enabled: true, reason: null, overrides: [], primary: false },
  ];
  const snapshot = snapshotFixture();
  snapshot.layers = {
    ...snapshot.layers,
    workspace: { enabled: true, path: layers[0].path, reason: null },
    workspaceLayers: layers,
  };
  const overrides = overridesFixture({
    workspace: { layer: 'workspace', enabled: true, path: layers[0].path, reason: null, overrides: [] },
    workspaceLayers: layers,
  });
  const page = makePage({
    useSessions: sessionsHook(WORKSPACE_SESSIONS),
    useWorkspaces: workspacesHook(workspacesFixture()),
    responses: defaultResponses({
      [PATHS.snapshot]: { payload: snapshot },
      [PATHS.overrides]: { payload: overrides },
    }),
  });
  let tree = await page.flush();
  scopeToggle(tree).props.onClick();
  tree = await page.flush();
  // A fresh session's title can equal the main directory's basename (E2E R0),
  // so after picking the other directory the summary must still name R1.
  const option = collect(
    tree,
    (node) => node.props && node.props['data-action'] === 'select-workspace-directory'
      && node.props['data-workspace-directory'] === r1,
  );
  assert.equal(option.length, 1);
  clickNode(option[0]);
  tree = await page.flush();
  assert.ok(hasText(scopeSummary(tree), r1), 'the expanded summary names the selected directory root');
  assert.ok(hasText(oneBy(tree, 'data-region', 'mine-target'), r1), 'the write-target line names it too');

  scopeToggle(tree).props.onClick();
  tree = await page.flush();
  assert.equal(
    collect(tree, (node) => node.props && node.props['data-action'] === 'select-workspace-directory').length,
    0,
    'the directory picker is collapsed',
  );
  assert.ok(hasText(scopeSummary(tree), r1), 'the collapsed summary still names the selected directory root');
  assert.ok(hasText(scopeSummary(tree), 'Alpha three'), 'the session title is not lost');
  assert.ok(hasText(oneBy(tree, 'data-region', 'mine-target'), r1), 'the write-target line still names the directory');
});

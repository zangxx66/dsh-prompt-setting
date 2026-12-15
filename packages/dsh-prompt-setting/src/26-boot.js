// 本文件是 client.js 的片段，不是独立模块，不得单独 parse/lint/执行。

    /**
     * Last-resort card, rendered when building the page tree itself throws.
     * It carries the same `data-plugin` / `data-renderer` / `data-render-state`
     * markers as the real page — plus `data-build` and `data-plugin-version`,
     * both `unknown` because nothing was asked — so a broken render is still
     * machine-visible, and it shows the error text so the settings panel is
     * never blank.
     * @param t - candidate translator; may itself be what broke.
     * @param error - the thrown value.
     * @returns the failure card element.
     */
    function renderFailureCard(t, error) {
      const message = error && error.message ? String(error.message) : String(error);
      return h(
        'div',
        {
          'data-plugin': 'dsh-prompt-setting',
          'data-renderer': activeRenderer(),
          'data-render-state': 'error',
          // The failure card cannot ask the host anything (that is the point of
          // it), but it can still say which bundle it is: the self-digest needs
          // no transport and is exactly what a broken page is asked about.
          'data-build': SELF_BUILD && typeof SELF_BUILD.hash === 'string' ? SELF_BUILD.hash : 'unknown',
          // g-029: no ping can have answered here, so the version is honestly
          // `unknown`. Every root container carries the marker — a probe must
          // never have to know which render state *should* carry it.
          'data-plugin-version': 'unknown',
          style: {
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
            maxWidth: 860,
            color: token.labelPrimary,
          },
        },
        h(
          'h2',
          { style: { margin: 0, fontSize: 18, fontWeight: 600, lineHeight: '26px' } },
          safeT(t, 'renderErrorTitle', 'Prompt settings — render failure'),
        ),
        errorLine({
          tag: 'p',
          fontSize: 13,
          margin: 0,
          wrap: true,
          text: `${safeT(t, 'renderErrorLabel', 'Error')}: ${message}`,
        }),
      );
    }

    /**
     * The settings-nav glyph for this plugin's own section (0.2.2
     * `settings.section.icon`).
     *
     * Drawn by hand in the Shell's icon idiom rather than borrowed from the
     * primitives probe: a nav glyph must still draw when that probe fails, and
     * 16 px is the one size that matters. The glyph says what the section is —
     * a system-prompt document carrying two text rows and a caret editing the
     * third: this page reads the assembled prompt and writes the one custom
     * section.
     *
     * `currentColor` only: the shell owns the row's colour, selected state
     * included, and passes `active` for the same mild emphasis its own glyphs
     * use. `size` is the shell's requested square edge in pixels.
     * @param props - `{ size, active }` from the settings navigation row.
     * @returns the svg element.
     */
    function PromptSettingNavIcon(props) {
      const size =
        props !== null && typeof props === 'object' && Number.isFinite(props.size) && props.size > 0
          ? props.size
          : 16;
      const active = props !== null && typeof props === 'object' && props.active === true;
      return h(
        'svg',
        {
          'data-nav-icon': 'prompt-setting',
          width: size,
          height: size,
          viewBox: '0 0 24 24',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: active ? 2 : 1.8,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': 'true',
          focusable: 'false',
          style: { flex: 'none', display: 'block' },
        },
        h('path', { d: 'M6 3.5h8l4 4v13H6z' }),
        h('path', { d: 'M14 3.5v4h4' }),
        h('path', { d: 'M9 11h6' }),
        h('path', { d: 'M9 14.5h6' }),
        h('path', { d: 'M9 19v-3' }),
      );
    }

    /**
     * The base class the boundary extends.
     *
     * `React.Component` on every React this page has ever seen; the fallback
     * keeps a Host with an exotic React from breaking the **whole bundle** at
     * load time (`class X extends undefined` throws before a single render).
     */
    const ReactComponentBase =
      React !== null && React !== undefined && typeof React.Component === 'function'
        ? React.Component
        : class {
            constructor(props) {
              this.props = props || {};
              this.state = {};
            }
          };

    /**
     * The boundary that keeps a Host atom's **render-time** failure from taking
     * the settings panel down (g-063, review E1).
     *
     * Activating the primitives branch made this path reachable for the first
     * time: the probe's `try/catch` only guards `require` and *building*
     * elements (`h(Button, …)` does not call the component), while React calls
     * the Host's atoms later, during render. Before g-063 the page never got
     * there, so a throwing atom could only be a theory; now it is one render
     * away, and a section that throws with no boundary around it would blank
     * the panel.
     *
     * The recovery is **"rebuild this page with the hand-built atoms"**, not
     * "show an error": `renderFallback` is called on every render once the flip
     * has happened, and the flip (`capturePrimitivesRenderFailure`) happens in
     * `getDerivedStateFromError` — i.e. **before** React re-renders the
     * boundary — so the tree that replaces the broken one can no longer contain
     * the atom that threw, in this render or any later one.
     */
    class PrimitivesErrorBoundary extends ReactComponentBase {
      constructor(props) {
        super(props);
        this.state = { failed: false };
      }
      /**
       * One-way, and deliberately side-effecting: React calls this before the
       * re-render, and the module-wide flip is what makes that re-render
       * hand-built. `componentDidCatch` repeats it idempotently for the case
       * where a Host's React calls only the commit-phase hook.
       * @param error - the thrown value.
       * @returns the next state.
       */
      static getDerivedStateFromError(error) {
        capturePrimitivesRenderFailure(error);
        return { failed: true };
      }
      /** The commit-phase half of the same record. */
      componentDidCatch(error) {
        capturePrimitivesRenderFailure(error);
      }
      /** @returns the rebuilt (hand-built) page, or the tree that is still fine. */
      render() {
        if (this.state.failed) return this.props.renderFallback();
        return this.props.children;
      }
    }


    return {
      inject: ['slots', 'locale'],
      /**
       * g-039 fourth round: a read-only handle for this bundle's own unit tests.
       * A browser bundle has no exports, and the panel-height resolver deserves
       * assertions of its own (clamping, the viewport boundary, the fallback
       * path) that a rendered tree cannot express. The loader only ever reads
       * `inject` and `apply`; nothing in the page reads this.
       */
      __internals: {
        historyPanelHeight,
        workspaceRows,
        shared: CHUNK_FACILITIES,
        /**
         * g-062 (Revision 46): the toaster's IO-free half, exported for the same
         * reason as the two above — "which notices are new", "what does the
         * stored cursor say" and "what is the sentence" are policies a rendered
         * tree cannot express. Nothing in the page reads this.
         */
        assemblyNotice: {
          HAS_TOAST,
          parseToastCursor: parseAssemblyToastCursor,
          serializeToastCursor: serializeAssemblyToastCursor,
          planToasts: planAssemblyToasts,
          composeToast: composeAssemblyToastText,
          // Review C4: what really happened to the overlay registration —
          // `absent` (no Toast primitive), `pending` (slot never declared),
          // `ready` (registered) or `failed` (declared and refused).
          overlaySeat: () => overlaySeat.state,
          // g-062 fix round / g-063: the capability probe's own facts — which
          // namespace the toast decision used (`module` / `default` / `none`),
          // the branch really in use and, since g-063 E1, the render-time failure
          // record. The two always-on diagnostic rows that used to print the
          // `require` details and the `Button`/`Toast` `typeof` table were
          // removed in g-063's wrap-up, and their fields with them; a rendered
          // tree still asserts the surviving rows, and these let a unit case
          // assert the decisions behind them.
          toastNamespace: () => toastNamespaceSource,
          primitivesProbe: () => ({
            ...primitivesProbe,
            renderer: activeRenderer(),
            renderFailed: primitivesRenderFailed,
            renderFailure: primitivesRenderFailure,
          }),
        },
        /**
         * g-086: the composer assembly bar's IO-free half, exported for the same
         * reason as the blocks above — "which regions exist", "what does one
         * layer's fact say", "which URLs would be read" and "does this Host
         * expose a settings opener" are policies a rendered tree cannot express
         * without a transport. Nothing in the bar reads this.
         */
        composerBar: {
          REGION: COMPOSER_BAR_REGION,
          REGIONS: COMPOSER_BAR_REGIONS,
          HUES: COMPOSER_BAR_HUES,
          ORDER: COMPOSER_BAR_ORDER,
          hueOf: composerBarHueOf,
          toneColor: composerBarToneColor,
          sessionIdOf: composerBarSessionIdOf,
          requestUrls: composerBarRequestUrls,
          sectionCount: composerBarSectionCount,
          layerFact: composerBarLayerFact,
          noticeOf: composerBarNoticeOf,
          settingsOpener: composerBarSettingsOpener,
          // g-086 R1: the two seats behind the settings entry — the Host command
          // invoke (pure given the service) and the bounded panel/section aim.
          invokeSettingsShortcut: composerBarInvokeSettingsShortcut,
          // g-086 R2: the real opener chain — public catalog + synthetic keydown
          // first, the private registry method as the last resort.
          dispatchSettingsShortcut: composerBarDispatchSettingsShortcut,
          bindingById: composerBarBindingById,
          keyboardInit: composerBarKeyboardInit,
          globalWindow: composerBarGlobalWindow,
          documentOf: composerBarDocumentOf,
          settingsPane: composerBarSettingsPane,
          navButtonIn: composerBarNavButton,
          clickSection: composerBarClickSection,
          aimAtSection: composerBarAimAtSection,
          AIM_TIMEOUT_MS: COMPOSER_BAR_AIM_TIMEOUT_MS,
          // g-086 R3: the width→density policy (labels off below 640px).
          densityOf: composerBarDensityOf,
          COMPACT_WIDTH: COMPOSER_BAR_COMPACT_WIDTH, MOBILE_WIDTH: COMPOSER_BAR_MOBILE_WIDTH,
          // g-086 R5: the on/off preference bus (settings page ⇄ bar).
          enabled: () => composerBarEnabled(),
          setEnabled: setComposerBarEnabled,
          subscribeEnabled: subscribeComposerBarEnabled,
          PREF_KEY: COMPOSER_BAR_PREF_KEY,
          // g-089: the live half's IO-free policy. "Should this trigger read,
          // wait, join a queued read or defer?" and "did the four facts really
          // change?" are decisions a rendered tree cannot express without a
          // clock and a transport — so they are asserted directly here, with
          // injected time, visibility and in-flight state.
          POLL_MS: COMPOSER_BAR_POLL_MS,
          MIN_GAP_MS: COMPOSER_BAR_MIN_GAP_MS,
          WRITE_GAP_MS: COMPOSER_BAR_WRITE_GAP_MS,
          LIVE_KEY: COMPOSER_BAR_LIVE_KEY,
          liveRevision: () => composerBarLiveRevision(),
          liveTopic: () => composerBarLiveBus.lastTopic,
          subscribeLive: subscribeComposerBarLive,
          notifyWrite: notifyComposerBarWrite,
          writeTopicOf: composerBarWriteTopicOf,
          writeMethodOf: composerBarWriteMethodOf,
          notifyWriteOf: notifyComposerBarWriteOf,
          probeValue: composerBarLiveProbeValue,
          writeProbe: writeComposerBarLiveProbe,
          visibleNow: composerBarVisibleNow,
          triggerGapOf: composerBarLiveTriggerGapOf,
          liveDecision: composerBarLiveDecision,
          readOf: composerBarReadOf,
          factsSignature: composerBarFactsSignature,
          nextRead: composerBarNextRead,
          // The Host's snapshot is a read-only Map from SessionId to SessionStatus.
          // The tick folds the contract's own fields (`running` /
          // `completionUnread` / `pendingInteraction`), and also accepts a
          // plain-object map (an older or double Host, and what a unit case can
          // write by hand).
          sessionStatusTick: composerBarSessionStatusTick,
          sessionStatusEntryOf: composerBarSessionStatusEntryOf,
          sessionTick: composerBarSessionTick,
          liveIoOf: composerBarLiveIoOf,
          // g-100 resume: the one transient "historical session not in the store
          // yet" shape, which earns the bounded retry. Asserted directly because
          // a rendered tree cannot express "would this read schedule another?".
          historyPendingOf: composerBarHistoryPendingOf,
        },
        /**
         * g-100: the latest-round / historical-session policy, asserted directly.
         *
         * A rendered tree cannot express "should this read happen again?" — the
         * bounded follow-up window (`historyPolls` vs `HISTORY_POLL_LIMIT`) is a
         * decision with no DOM, and the review requires it to be pinned without a
         * real timer. The same entry exposes the shape readers the two surfaces
         * share (`lastRoundOf` / `committedSectionCountOf`) and the limit itself,
         * so a case can assert "8 reads then stop" instead of re-typing 8.
         */
        assemblyAside: {
          lastRoundOf,
          committedSectionCountOf,
          followUpPlan: assemblyFollowUpPlanOf,
          HISTORY_POLL_LIMIT: ASSEMBLY_HISTORY_POLL_LIMIT,
          render: renderAssemblyAside,
        },
        /** g-097: the inspector's IO-free half (rows / totals / seat / focus), asserted directly. */
        promptInspector: {
          REGION: PROMPT_INSPECTOR_REGION,
          BUTTON_ORDER: PROMPT_INSPECTOR_BUTTON_ORDER,
          BUTTON_SLOT: PROMPT_INSPECTOR_BUTTON_SLOT,
          PANEL_SLOT: PROMPT_INSPECTOR_PANEL_SLOT,
          BUTTON_ID: PROMPT_INSPECTOR_BUTTON_ID,
          PANEL_ID: PROMPT_INSPECTOR_PANEL_ID,
          LAYERS: PROMPT_INSPECTOR_LAYERS,
          seat: promptInspectorSeat,
          subscribe: promptInspectorSubscribe,
          open: promptInspectorOpen,
          close: promptInspectorClose,
          dismiss: promptInspectorDismiss,
          sessionIdOf: promptInspectorSessionIdOf,
          requestUrls: composerBarRequestUrls,
          sectionRows: promptInspectorSectionRows,
          committedRows: promptInspectorCommittedRows,
          contextRows: promptInspectorContextRows,
          messageRows: promptInspectorMessageRows,
          totals: promptInspectorTotals,
          assemblyFactOf: promptInspectorAssemblyFactOf,
          frozenFactOf: promptInspectorFrozenFactOf,
          readOf: promptInspectorReadOf,
          focusInput: promptInspectorFocusInput,
          clampCenter: promptInspectorClampCenter,
          dragCenter: promptInspectorDragCenter,
          timestampOf: promptInspectorTimestampOf,
          stampOf: promptInspectorStampOf,
          DRAG_THRESHOLD: PROMPT_INSPECTOR_DRAG_THRESHOLD,
          DRAG_MARGIN: PROMPT_INSPECTOR_DRAG_MARGIN,
        },
      },
      apply(ctx) {
        // Every locale call is guarded. `ctx.locale.subscribe` and
        // `getSnapshot().revision` are the one unproven part of the 0.1.7-rc.2
        // client contract (NOTES.md §7), and a throw from either would happen
        // *during render* — React would then unmount the whole settings
        // subtree and the panel would go blank. Losing live language switching
        // is an acceptable degradation; a white screen is not.
        const locale = ctx.locale;
        const t = typeof locale?.bind === 'function' ? locale.bind(NS) : (key) => key;
        fallbackT = t;
        // g-092: the dictionaries follow the Host's own language catalog (8 languages
        // in DSH 0.2.2). `LOCALE_DICTS` is emitted by `locale-pack.mjs` into the
        // `src/*-locale-*.js` segments — one entry per language, in `LOCALES` order —
        // so this block carries **no second language list**.
        //
        // Compatibility ladder (peer floor is still a zh/en-only Host):
        //   1. the baseline `{ zh, en }` object form first — that is the only shape
        //      every Host since 0.2.1 understands, and without a baseline
        //      registration there is nothing to degrade to (its throw fails apply,
        //      exactly as before g-092);
        //   2. then every other language through the single-language form
        //      `register(ns, locale, dict)`, each in its own `try` — a Host that
        //      rejects the extra languages loses those languages and nothing else.
        //      A white screen is still the one outcome this may never cause.
        ctx.effect(() => {
          if (typeof locale?.register !== 'function') return undefined;
          locale.register(NS, { zh, en });
          for (const [name, dict] of Object.entries(LOCALE_DICTS)) {
            if (name === 'zh' || name === 'en') continue;
            try {
              locale.register(NS, name, dict);
            } catch {
              // An older Host, or one that refuses this locale id: keep zh/en only.
            }
          }
          return undefined;
        }, 'prompt-setting: section dictionaries');

        const canSubscribe = typeof locale?.subscribe === 'function';
        const canReadRevision = typeof locale?.getSnapshot === 'function';

        /**
         * g-086 R1: open the Host's settings panel from this plugin.
         *
         * `shortcuts` is read optionally through `ctx.get` — deliberately **not**
         * listed in the descriptor's `inject`, because a Host without the shortcuts
         * service must still apply this plugin (the same discipline `locale`
         * follows above). Every read is guarded: a missing service, a service that
         * throws on read, and a command that refuses all answer `false`, and the
         * bar then shows its explicit fallback sentence instead of a dead button.
         * @returns `true` only when the Host's `settings.open` was really invoked.
         */
        const invokeSettingsShortcut = () => {
          try {
            const shortcuts = typeof ctx.get === 'function' ? ctx.get('shortcuts') : undefined;
            return composerBarInvokeSettingsShortcut(shortcuts);
          } catch {
            return false;
          }
        };

        /**
         * g-086 R2: the working opener chain.
         *
         * The public `Shortcuts` interface has no `invoke` (that method belongs to
         * the private `ShortcutRegistry`), so R1's probe could never succeed on a
         * real Host. This reads the public **catalog**, turns `settings.open`'s
         * binding into a real `KeyboardEvent` and dispatches it on the window —
         * the Host's own keyboard adapter then resolves the command exactly as if
         * the user pressed the shortcut. `registry.invoke` stays as the last
         * resort (callable at runtime, private in the type surface), and `none`
         * means the bar must show its explicit fallback sentence.
         * @returns `key` / `invoke` / `none`.
         */
        const openSettingsByShortcut = () => {
          try {
            const shortcuts = typeof ctx.get === 'function' ? ctx.get('shortcuts') : undefined;
            return composerBarDispatchSettingsShortcut({ shortcuts, window: composerBarGlobalWindow() });
          } catch {
            return 'none';
          }
        };

        // Built once so `React.useSyncExternalStore` sees stable identities.
        const face = {
          subscribeLocale: (listener) => {
            if (!canSubscribe) return noopSubscribe();
            try {
              const unsubscribe = locale.subscribe(listener);
              return typeof unsubscribe === 'function' ? unsubscribe : noopSubscribe();
            } catch {
              return noopSubscribe();
            }
          },
          getLocaleRevision: () => {
            if (!canReadRevision) return zeroRevision();
            try {
              return locale.getSnapshot()?.revision ?? zeroRevision();
            } catch {
              return zeroRevision();
            }
          },
        };

        ctx.slots.inject('settings.section', () =>
          ctx.slots.register(
            {
              name: 'settings.section',
              id: 'prompt-setting',
              // Existing orders: account -10, general 0, models 10, plugins 15,
              // agent-presets 20 — 30 appends without touching any of them.
              order: 30,
              label: () => t('nav'),
              locale: NS,
              inject: () => face,
            },
            PromptSettingSection,
          ),
        );

        // 0.2.2 (changelog:「插件可为自己的设置页面提供导航图标，卸载后恢复
        // 默认图标」): the optional nav glyph for this section. The shell
        // declares `settings.section.icon` as a list slot and renders a
        // contribution only for the row whose id matches its `settings.section`
        // id; with no contribution it keeps its default gear. `slots.inject`
        // runs its callback only once the slot is declared, so a Host older
        // than 0.2.2 never calls back — no registration, no throw, and its
        // gear stays exactly as before. The `try` covers the third state (a
        // Host that declares the slot and then refuses the entry): the same
        // honest degradation, never a failed apply.
        ctx.slots.inject('settings.section.icon', () => {
          try {
            return ctx.slots.register(
              { name: 'settings.section.icon', id: 'prompt-setting' },
              PromptSettingNavIcon,
            );
          } catch {
            return undefined;
          }
        });

        // g-062 (Revision 46): the proactive half. `shell.overlay` is the frame's
        // own floating layer (a **list** slot: an id is added beside the shipped
        // entries, never over them, and it stays click-through until an entry
        // opts into pointer events — which the official Toast does only for its
        // action text, so nothing here can block the app underneath).
        //
        // Two guards, both deliberate:
        //   - no `Toast` primitive ⇒ nothing is registered at all. A component
        //     that cannot draw is worse than no component: it would be a
        //     registered overlay that silently does nothing, and the settings
        //     block already states this degradation on the page;
        //   - `slots.inject` runs the callback only once the Host has declared
        //     the slot, and a Host that never declares it never calls back — so a
        //     pre-`shell.overlay` Host loses the toast, not the plugin.
        //
        // Review C4: the **seat** is what the page reports on, so the two
        // outcomes (registered / not) are told apart by a fact rather than by
        // the capability probe. `slots.inject` runs synchronously for a slot the
        // Host already declared, so the page's first render already knows.
        if (HAS_TOAST) {
          ctx.slots.inject('shell.overlay', () => {
            try {
              const disposer = ctx.slots.register(
                {
                  name: 'shell.overlay',
                  id: 'prompt-setting-toast',
                  // After the shell's own chrome, before nothing in particular:
                  // toasts only order among themselves, and 60 keeps this entry
                  // from jumping ahead of the shipped ones.
                  order: 60,
                  locale: NS,
                  inject: () => face,
                },
                AssemblyToasterRoot,
              );
              markOverlaySeat('ready');
              return disposer;
            } catch {
              // A Host that declares the slot and then refuses the registration
              // gets the same honest degradation as one that never declared it.
              markOverlaySeat('failed');
              return undefined;
            }
          });
        }

        // g-086: the resident assembly bar above the composer.
        //
        // `conversation.input.dock` is a **list** slot ("full-width entries above
        // the composer card"), so this registration is one entry appended beside
        // the shipped `todo` (0) and `queue` (20) entries — it cannot shadow the
        // composer and the composer cannot shadow it. `slots.inject` runs the
        // callback only once the Host has declared the slot, so a Host older than
        // 0.2.1-rc.3 loses the bar and nothing else: no registration, no throw,
        // no request (the component is what issues reads, and it never mounts).
        //
        // The registration is guarded for the same reason the toaster's is: a Host
        // that declares the slot and then refuses the entry is a degradation, not
        // a crash.
        ctx.slots.inject('conversation.input.dock', () => {
          try {
            return ctx.slots.register(
              {
                name: 'conversation.input.dock',
                id: 'prompt-setting-assembly-bar',
                order: COMPOSER_BAR_ORDER,
                locale: NS,
                // Session-scoped `inject` receives the scope id. The bar reads the
                // Session from the owner's `session` snapshot first and takes this
                // as the second seat — a Host shape change can lose one of them,
                // never both, and "no id at all" still means "no request".
                inject: (sessionId) => ({
                  barSessionId: typeof sessionId === 'string' ? sessionId : '',
                  // The settings opener rides the same face so the component has
                  // one capability surface, not a prop it has to be handed by a
                  // future Host slot that does not exist yet.
                  openSettingsByShortcut,
                }),
              },
              ComposerAssemblyBar,
            );
          } catch {
            return undefined;
          }
        });

        // g-097: the inspector's two entries. Both guarded like the bar: the
        // callback runs only once the Host declares the slot, and a refused entry
        // loses that entry, never the plugin. The button sits at order 10 in the
        // tool row (right of dsh-meme's order 5). The panel MUST live in
        // `shell.overlay`, not `conversation.input.overlay`: the latter is inside
        // the composer card, whose `.composerSeat` carries `will-change:transform`
        // (fixed then resolves against that box, and `.scrollBody` clips it). The
        // frame layer is outside the composer, so `position:fixed` is the viewport
        // again — and its `.overlayLayer` is `pointer-events:none`, which is why
        // both scrim and panel opt back in explicitly.
        ctx.slots.inject(PROMPT_INSPECTOR_BUTTON_SLOT, () => {
          try {
            return ctx.slots.register(
              {
                name: PROMPT_INSPECTOR_BUTTON_SLOT,
                id: PROMPT_INSPECTOR_BUTTON_ID,
                order: PROMPT_INSPECTOR_BUTTON_ORDER,
                locale: NS,
                inject: (sessionId) => ({
                  inspectorSessionId: typeof sessionId === 'string' ? sessionId : '',
                }),
              },
              ComposerPromptInspectorButton,
            );
          } catch {
            return undefined;
          }
        });
        ctx.slots.inject(PROMPT_INSPECTOR_PANEL_SLOT, () => {
          try {
            return ctx.slots.register(
              {
                name: PROMPT_INSPECTOR_PANEL_SLOT,
                id: PROMPT_INSPECTOR_PANEL_ID,
                // Order 10 keeps this entry ahead of the shipped toaster (60); the
                // frame layer is a list, so neither shadows the other. A root-scope
                // entry gets no scope id — the panel reads the Session from the
                // seat the button writes (`promptInspectorSeat.sessionId`).
                order: PROMPT_INSPECTOR_BUTTON_ORDER,
                locale: NS,
                inject: () => ({}),
              },
              ComposerPromptInspectorPanel,
            );
          } catch {
            return undefined;
          }
        });
      },
    };
    }

    /**
     * The last resort when {@link buildPlugin} throws: say so once, then publish
     * whatever can still be published.
     *
     * Nothing here may throw — that is the whole point — so every step is
     * guarded and the return value is always a valid descriptor. When `react`
     * itself is what failed there is nothing to render a card *with*, so nothing
     * is registered at all: an empty plugin leaves the settings panel without a
     * Prompt section, and the console line is the only trace (that is the honest
     * degradation, not a blank panel).
     *
     * The card's text is intentionally not localized: the dictionaries and the
     * locale binding are part of the body that just failed to build, and a
     * diagnostic line is worth more than a translation here (NOTES.md §91).
     * @param require - the loader's require.
     * @param error - the thrown value.
     * @returns a plugin descriptor: degraded, never broken.
     */
    function degradedPlugin(require, error) {
      const cause = error && error.message ? String(error.message).split('\n')[0] : String(error);
      const line =
        '[dsh-prompt-setting] 客户端半加载失败：设置页将以降级提示卡呈现，DSH 其余功能不受影响。'
        + `首因：${cause}。排查见 README「出问题时」。`;
      try {
        if (typeof console !== 'undefined' && typeof console.error === 'function') console.error(line);
      } catch {
        // No usable console: the failure goes unrecorded, but the page boots.
      }

      let React = null;
      try {
        React = require('react');
      } catch {
        React = null;
      }
      if (React === null || typeof React !== 'object' || typeof React.createElement !== 'function') {
        // No React: registering anything would throw while the host renders it,
        // which would be worse than registering nothing at all.
        return { inject: [], apply() {} };
      }
      const h = React.createElement;

      /**
       * The degraded settings section: same machine markers as the real page, so
       * a browser-side check can still see that this plugin is the one that
       * failed — `data-build` and `data-plugin-version` included, each `unknown`.
       * @returns the failure card element.
       */
      function PromptSettingFailureSection() {
        return h(
          'div',
          {
            'data-plugin': 'dsh-prompt-setting',
            'data-renderer': 'none',
            'data-render-state': 'error',
            'data-build': 'unknown',
            // g-029: the same marker the real page and the render-failure card
            // carry, for the same reason — a probe reads one attribute, not a
            // map of which render state carries which marker.
            'data-plugin-version': 'unknown',
            style: { display: 'flex', flexDirection: 'column', gap: 8, maxWidth: 860 },
          },
          h('h2', { style: { margin: 0, fontSize: 18, fontWeight: 600, lineHeight: '26px' } },
            'Prompt settings — load failure'),
          h('p', { style: { margin: 0, fontSize: 13, wordBreak: 'break-word' } }, line),
        );
      }

      return {
        inject: ['slots'],
        apply(ctx) {
          // Registering the card is best effort: it must not throw back into the
          // loader either.
          try {
            ctx.slots.inject('settings.section', () => ctx.slots.register({
              name: 'settings.section',
              id: 'prompt-setting',
              order: 30,
              label: () => 'Prompt settings',
              inject: () => ({}),
            }, PromptSettingFailureSection));
          } catch {
            // A host that will not take the card still boots.
          }
        },
      };
    }
    /* @build-fingerprint:end */
  },
});

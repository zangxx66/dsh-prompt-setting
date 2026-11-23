# 客户端架构地图（`dsh-prompt-setting/client.js`）

**这份文档要回答的问题**：改一个功能点，该打开哪个文件？

`client.js` 是发布物（21048 行的单个 CommonJS factory；段真源 21039 行），但**人不再直接编辑它** ——
它是 `src/` 的生成物（见 `CONTRACT.md` §23）。本表把「域」映射到：

**域 → `client.js` 行区间 → 段文件 → 入口函数 → CONTRACT 章节 → 测试文件**

## 坐标系（先读这一句）

表里的行号是**段真源坐标**：等于**去掉生成物头注**之后的 `client.js` 行号，也就是每个
`src/*.js` 切片自己的坐标。生成物顶部的 9 行「生成物，勿手改」头注由
`scripts/client-build.mjs` 注入、不属于任何段，所以它不参与本表的编号
（`docs/check-refs.mjs` 的 `CLIENT_HEAD_LINES` 就是这条约定的实现）。

段的划分与行数预算是 `docs/refactor-plan.md` §5.1 的**目标段表**（27 段，每段 ≤ 1200 行；g-092 起 locale 生成段由 1 段扩为多段，0.3.0 起为 8 段、每段 1 语言）。
表里的「行数」按**剥掉片段声明行之后**算，与 §5.1 的预算口径一致 —— 所以 `wc -l src/*.js`
每个文件都会多出 1 行（最大段 `13-page-a.js` 读作 1200，预算判的是 1199，见 `CONTRACT.md`
§23.2 规则 6）。
重新生成：`node scripts/client-build.mjs --write`；校验：`node scripts/client-build.mjs --check`。

## 27 段总表

| 段文件 | `client.js` 行区间 | 行数 | 域 | 主要入口函数 | CONTRACT | 测试 |
|---|---|---:|---|---|---|---|
| `00-entry.js` | 1–215 | 215 | 文件头 + load 注册 + 指纹区间 + factory guard + `buildPlugin` 头 | `buildPlugin` (212)、`fingerprintOf` (167)、`fingerprintRegion` (150) | §13, §14 | `test/build.test.mjs`、`test/boot.test.mjs` |
| `01-shared-head.js` | 216–1008 | 793 | launch shape 探测 + primitives probe + 常量 | `normalizeLaunchKind` (271)、`primitivesActive` (462)、`activeRenderer` (466) | §13 | `test/launch-kind.test.mjs`、`test/client.test.mjs` |
| `02-locale.js` | 1009–1635 | 627 | locale 内联段（`locale-pack.mjs --write` 产出，生成器原样嵌入） | —（数据段） | §22 | `test/locale.test.mjs` |
| `03-facilities.js` | 1636–2237 | 602 | `token` / `fallbackT` / fallback atoms / `PRIMITIVES_UI` / `tabs` | `tabs` (1969)、`FxButton` (1711)、`FxInput` (1747)、`safeT` (2229) | §13, §16 | `test/client.test.mjs`、`test/interpolate.test.mjs` |
| `04-helpers-a.js` | 2238–3188 | 951 | pure helpers 前半：会话/工作区探测、解码、过滤、标签 | `decodeSessions` (2348)、`filterSessions` (2403)、`decodeWorkspaces` (2521) | §13 | `test/client.test.mjs`、`test/route.test.mjs` |
| `05-helpers-b.js` | 3189–3800 | 612 | pure helpers 后半：冻结状态、编辑门控、覆盖可行性、`chunkStampMap` / `buildVerdict` | `chunkStampMap` (3228)、`buildVerdict` (3266)、`editGate` (3348)、`overrideFeasibility` (3413) | §13, §14 | `test/build.test.mjs`、`test/client.test.mjs`、`test/overrides.test.mjs` |
| `06-tree.js` | 3801–4465 | 665 | 样式表 + tree builders（scrim / dialog / card / row） | `scrimStyle` (3848)、`dialogCardStyle` (4004)、`matchesNeedle` (4228) | §13 | `test/client.test.mjs`（含 `scrimStyle(1200)` 先于 `scrimStyle(1000)` 的段序断言 2699–2703） |
| `07-stage2.js` | 4466–5112 | 647 | stage 2 helpers 后半：history/overview 作用域查询、分页、预留段模型 | `historyScopeQuery` (4486)、`historyPagerInfo` (4506)、`workspaceRows` (4637)、`modeOfEntry` (4816) | §8, §13, §21 | `test/history.test.mjs`、`test/stage2.test.mjs` |
| `08-chrome-a.js` | 5113–5854 | 742 | 状态行 / 版本行 / 范围树前半 | `renderStatusLine` (5187)、`renderStatusDetail` (5285)、`scopeRowStyle` (5585) | §13, §17 | `test/client.test.mjs`、`test/update.test.mjs` |
| `09-chrome-b.js` | 5855–6649 | 795 | `scopeTreeElement` / 会话与提示块渲染 / `renderConfirm` | `scopeTreeElement` (5977)、`renderSession` (6131)、`renderPromptBlock` (6404)、`renderConfirm` (6470) | §13, §15 | `test/client.test.mjs` |
| `10-toaster-mine.js` | 6650–7844 | 1195 | g-062 装配状态 toast + `renderMinePanel` | `planAssemblyToasts` (6794)、`AssemblyToaster` (6849)、`renderMinePanel` (7396) | §15, §21 | `test/assembly-watch.test.mjs`、`test/custom.test.mjs`、`test/overrides.test.mjs` |
| `11-chunks.js` | 7845–8455 | 611 | chunk boundary（协议）：清单、加载、失败降级、tab 注册 | `loadChunk` (8154)、`chunkModule` (8259)、`chunkTab` (8384)、`renderChunkTab` (8413) | §14 | `test/build.test.mjs`、`test/client.test.mjs`、`test/assembly-watch.test.mjs` |
| `12-update.js` | 8456–9096 | 641 | 更新条 + 区域弹窗 + `renderSection` | `renderUpdateNotice` (8483)、`renderRegionDialog` (8760)、`renderSection` (8856) | §17, §18 | `test/update.test.mjs`、`test/route.test.mjs` |
| `13-page-a.js` | 9097–10296 | 1200 | `PromptSettingSection` 第 1 切：JSDoc + hooks/state | `PromptSettingSection` (9111) | §13, §15 | `test/client.test.mjs` |
| `14-page-b.js` | 10297–11494 | 1198 | `PromptSettingSection` 第 2 切：fetch / handlers | —（同一函数体内） | §10, §11, §13 | `test/client.test.mjs`、`test/transfer.test.mjs`、`test/presets.test.mjs` |
| `15-page-c.js` | 11495–12384 | 890 | `PromptSettingSection` 第 3 切：actions / model / root 树 | —（同一函数体内） | §13, §16 | `test/client.test.mjs`、`test/diff.test.mjs`、`test/history.test.mjs` |
| `16-composer-bar.js` | 12385–13544 | 1160 | g-086 会话输入框上方装配状态栏（`conversation.input.dock`）：五分区只读 + 设置快捷入口（catalog 键位派发 + 有界定位）；数据层委托给 `17` 段 | `ComposerAssemblyBar` (13149)、`composerBarIconOf` (12475)、`composerBarDispatchSettingsShortcut` (12768) | §13, §15 | `test/client.test.mjs` |
| `17-composer-bar-live.js` | 13545–14742 | 1198 | g-089 状态栏动态刷新：写广播 / 会话状态 / 可见性 / storage 四类触发，单飞 + 节流 + 可注入计时器 | `useComposerBarLiveRead` (14367)、`composerBarLiveDecision` (13926)、`composerBarNextRead` (14112) | §13, §15 | `test/client.test.mjs` |
| `18-prompt-inspector.js` | 14743–15942 | 1200 | g-097 提示词注入面板（`composer-prompt-inspector`） | `ComposerPromptInspectorPanel` (15282) | §23 | `test/client.test.mjs` |
| `19-locale-b.js` | 15943–16569 | 627 | locale 生成段（`en`）：由 `locale-pack.mjs --write` 产出，段序/文件名/语言分组全部从 `LOCALES` 派生 | —（数据段） | §22 | `test/locale.test.mjs` |
| `20-locale-c.js` | 16570–17196 | 627 | locale 生成段（`ja`）：同上 | —（数据段） | §22 | `test/locale.test.mjs` |
| `21-locale-d.js` | 17197–17823 | 627 | locale 生成段（`es`）：末行把本段语言并进 `LOCALE_DICTS` | —（数据段） | §22 | `test/locale.test.mjs` |
| `22-locale-e.js` | 17824–18450 | 627 | locale 生成段（`fr`）：同上 | —（数据段） | §22 | `test/locale.test.mjs` |
| `23-locale-f.js` | 18451–19077 | 627 | locale 生成段（`de`）：同上 | —（数据段） | §22 | `test/locale.test.mjs` |
| `24-locale-g.js` | 19078–19704 | 627 | locale 生成段（`ru`）：同上 | —（数据段） | §22 | `test/locale.test.mjs` |
| `25-locale-h.js` | 19705–20331 | 627 | locale 生成段（`pt`）：末行把本段语言并进 `LOCALE_DICTS` | —（数据段） | §22 | `test/locale.test.mjs` |
| `26-boot.js` | 20332–21039 | 708 | `renderFailureCard` / 原语错误边界 / `__internals` / `apply` / `degradedPlugin` | `renderFailureCard` (20344)、`degradedPlugin` (20968) | §7, §14, §22 | `test/boot.test.mjs`、`test/client.test.mjs` |

**`13/14/15` 是同一个函数的三个切**：它们拼起来仍是**一个** `PromptSettingSection`
（`client.js:9111–12384`）。这是「只重切、不移动」能做到的最大粒度 —— 把一个连续函数体拆开会让 `const` 的 TDZ 边界与函数声明的提升可见性发生变化，而没有测试能证明
那种移动无害（`CONTRACT.md` §23.2、方案 §5.1 R2-D2）。

## 常见改动落在哪

| 想改的东西 | 打开 | 备注 |
|---|---|---|
| 页面文案 / 键位 | 改 `locale/*.json`，再跑 `node scripts/locale-pack.mjs --write` | 它会写进承载 locale 的那个 `src/` 段**并重建** `client.js`（段名不硬编码，重切后自动跟随）；生成段内文本**不要手改**（§22、§23.2 规则 7） |
| 顶层 tab 的名称、计数、红点 | `03-facilities.js` | `tabs` / `mainTabStrip` / `updateOffered` |
| 会话 / 工作区列表的筛选与标签 | `04-helpers-a.js` | 纯函数，可直接单测 |
| 覆盖可行性、冻结状态、编辑门控 | `05-helpers-b.js` | `editGate` / `overrideFeasibility` / `frozenState` |
| 弹窗、卡片、行的视觉常量 | `06-tree.js` | 顺序敏感：`renderConfirm` 的 scrim 必须在 `renderRegionDialog` 之前 |
| 状态行与范围树 | `08-chrome-a.js` / `09-chrome-b.js` | 前半是数据整形，后半是元素构造 |
| 「我的 Prompt」面板与装配 toast | `10-toaster-mine.js` | `renderMinePanel` 与 §15 的写入锁同域 |
| chunk 的加载与降级 | `11-chunks.js` | 改完必须跑 `test/build.test.mjs`（清单 + 注册形态） |
| 更新检查与安装 | `12-update.js` | §17 / §18 |
| 页面状态机与请求 | `13/14/15-page-*.js` | 三段是同一个 `PromptSettingSection`；改动同时看 `src/README.md` 的切片说明 |

## 维护这份地图

段边界一旦调整（新增/合并/重切），这张表的行区间、行数、入口函数行号都要同步 ——
它们必须与 `docs/refactor-plan.md` §5.1 的目标段表一致。`node docs/check-refs.mjs`
会把本表的三列逐项对账到 `src/` 与 `client.js`（g-102 起，0 mismatch 才算绿）。校验顺序：

```sh
node scripts/client-build.mjs --check        # src/ 与 client.js 逐字节一致
node scripts/locale-pack.mjs --check         # 词典生成段：src/ 的段与 client.js 同时核对
node docs/check-refs.mjs                     # §1.3 / §5.1 两张表 + 本表段表/入口函数行号 + 文档引用体检
node --test test/*.test.mjs                  # 全量用例（含段边界与行数预算）
```

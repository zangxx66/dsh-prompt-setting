# NOTES — 阶段一 A 决策记录与探针实现

目标：`g-002`，attempt `att-001`，基线 `4613362`（集成分支 `v0.1.0-test`）。
本文件记录**为什么这么做**、**primitives 探针怎么判定**、**哪些还没验证**。

---

## 1. 包名取舍：`dsh-prompt-setting`（裸包名）

`package.json` 的 `name` 用裸包名而非 `@local/...`，理由：

- 本仓库目标是**可独立 npm 发布**，`@local/` 是脚手架模板（`templates/decoration`）用的私有前缀，发布时会绑定 scope；
- profile 内现有第三方 bundle（`dsh-graph`、`dsh-meme`）都是裸包名，安装形态一致；
- **客户端模块 id 必须等于包名**——`window.__ModuleLoader__.load({ id })` 与
  client-modules 生成的 `/plugins/<name>/client.js` 按包名对齐（`dsh-graph` 的 patch 注释明写了这一点）。
  用裸包名可以避免 scope 里的 `/` 混进模块 id 与 URL。

若将来发布到 npm 发现 `dsh-prompt-setting` 被占用，改名时**三处必须同步**：
`package.json.name`、`client.js` 里的 `load({ id })`、`cordis.patch.yml` 的 `name`。

## 2. `cordis.patch.yml` 只写**一条** `insert` 行（与 brief 建议的差异，已确认）

brief 建议「声明宿主行与客户端行（行 `id` 建议 `prompt-setting` / `prompt-setting-ui`）」。
实操后确认**不需要也不能有第二条行**，落地为一条：

```yaml
- insert:
    - id: prompt-setting
      name: dsh-prompt-setting
```

依据（均为只读查阅，未改动对方任何文件）：

| 证据 | 说明 |
| --- | --- |
| `~/.dsh/profiles/web/node_modules/dsh-meme/package.json` + `cordis.patch.yml` | 第三方 bundle，**同为「宿主路由 + 客户端设置栏」形态**，`dsh.client` 与 `exports["./client"]` 齐全，patch 里只有**一条** insert 行 |
| `.../dsh-graph/package.json` + `cordis.patch.yml` | 同一包承载 `graph_*` 工具与浏览器看板，patch 注释原文：「**一条 insert 同时承载两个半边**」 |
| `@deepseek-ai/dsh-web-app/cordis.patch.yml` | 出现两行（`open-in-app` + `ui-open-in-app`）的是「宿主包 + 客户端包」**分离**形态，两个不同包名 |

`dsh.client` 是**包级**声明（client-modules 按 `<name>/package.json` 解析），不是行级声明。
写第二条同名行会让 `index.js` 的 `apply` 跑两次、`/prompt-setting` 前缀重复注册。
故本包为一行；该结论已作为断言固化在 `test/host.test.mjs`（`name:` 出现次数必须为 1）。

## 3. 宿主半：路由、信任栅栏与失败姿态

- **一条 prefix 路由** `/prompt-setting` 持有前缀，内部再分发。阶段一 B/C 的新路由直接加分支，
  不必新增 `ctx.webServer.register` 调用，也就不可能漏掉信任栅栏。
- **信任栅栏**对齐 `dsh-host-open-in-app`（`lib/index.js` 的 `rejected()` + 各路由首行调用）：
  `ctx.connection.requestRejection(req)` → `undefined` 放行，否则按其返回值（`401`/`403`）拒绝并 `res.end()`。
- **顺序**：栅栏 → 路径分发 → 方法校验 → 应答。即**未通过信任检查的请求不会被 405 暴露路由存在性**
  （`test/host.test.mjs` 有断言：POST + 拒绝返回 `401` 而非 `405`）。
- **失败姿态 fail-closed**：`inject: ['webServer','connection']` 已保证 `connection` 存在；
  万一不存在（异常组合），返回 `503 {"code":"trust-fence-unavailable"}` 而**不是**放行。
  这是有意的：宁可探针不可用，也不要在缺栅栏时提供未鉴权读接口。
- **响应**统一 `content-type: application/json; charset=utf-8` + `cache-control: no-store`。
  探针答案与插件版本是活事实，不该被缓存。
- 前缀下的未知子路径返回 JSON `404 {"code":"not-found"}`，避免落到 shell 的 HTML 兜底页。

## 4. primitives 探针：实现方式与真机判定方法（本阶段关键结论）

**冲突**：`@deepseek-ai/dsh-client-ui-primitives` 在浏览器 seed 模块表里（可免声明 `require`），
但 skill `cordis-plugin-development` 明文要求外部插件**不得引用**它。

**落地**（`client.js`，工厂作用域内，零副作用原则下只做一次 `require` 尝试）：

| 位置 | 内容 |
| --- | --- |
| `client.js` 顶部 `#region primitives probe` | `try { primitivesModule = require('@deepseek-ai/dsh-client-ui-primitives') } catch (error) { primitivesFailure = error.message }`；随后判定 `primitivesUsable = isPrimitivesNamespace(primitives)`。**g-063 起**该判定走 `isComponentExport`：函数组件**或** React 对象组件（`forwardRef` 的 `{$$typeof, render}` / `memo` 的 `{$$typeof, type}`，字段必需存在且合法），不再只看 `typeof === 'function'` —— 详见 §4.2 |
| `client.js` `RENDERER` | `primitivesUsable ? 'primitives' : 'fallback'`，模块实例内**固定不变** |
| `client.js` `UI`（`#region fallback atoms` 下方） | `RENDERER === 'primitives'` → 用 `primitives.Button/Input/Tag`；否则用手绘 `FxButton/FxInput/FxTag`（纯 `React.createElement` + `--dsw-alias-*` 变量） |
| `client.js` 页面末尾 | `<div data-renderer="primitives|fallback">`；页脚同时有一行人类可读的 `渲染分支: ...` |
| `client.js` fallback 且 `primitivesFailure` 非空时 | 额外一行把 `require` 的**失败原文**渲染到页面上 |

**真机观测方式（主管负责，无需重建）**：

1. **首选：直接看页面**。ping 响应现在自带 `clientRenderer` / `clientReportedAt`，而占位页本来就把
   原始响应渲染在「原始响应」`<pre>` 区里 —— 页面一加载，裁决结果就在屏幕上，不用控制台、不用 curl。
2. 页脚一行 `渲染分支: primitives（官方基础件）` 或 `fallback（自绘 + 主题变量）`。
3. DevTools 控制台（已带信任 cookie，最省事）：
   ```js
   await (await fetch('/prompt-setting/ping')).json()   // → { ..., clientRenderer, clientReportedAt }
   document.querySelector('[data-plugin="dsh-prompt-setting"] [data-renderer]').dataset.renderer
   ```
   同级的 `data-render-state` 为 `ok` | `error`。
4. 若为 `fallback` 且页面出现 `primitives 不可用原因: ...`，该行即 `require` 抛出的**报错原文**。

> **⚠️ 裸 curl 会被拒绝（401），这是预期，不是缺陷。** 已读源码确认判决链：
> `ctx.connection.requestRejection` = `isTrustedApiRequest`（Host/Origin 栅栏；本机 loopback + 无 Origin → **放行**）
> 之后是 `browserAuth.isAuthenticated`（**cookie 认证**，见
> `@deepseek-ai/dsh-client-connection/lib/index.js` 的 `requestRejection` / `isAuthenticated`）。
> 裸 curl 没有 `dsh-auth-<base64url(sha256(authority))>` cookie，故 **401**。
> 本插件**没有**为了 curl 便利削弱栅栏 —— 判据 2 明确要求「缺失浏览器信任标记的请求被拒绝」。
> 若确实要用 curl，把浏览器里该域的 cookie 值抄过来：
> ```bash
> # authority = 127.0.0.1:3080 时 cookie 名如下（localhost:3080 的名字不同）
> curl -s -H 'Cookie: dsh-auth-VPhEEcLKeqRDBoBalzN2Nm7CnfxKhLE00pKIDWxt1sw=<从浏览器抄的值>' \
>   'http://127.0.0.1:3080/prompt-setting/ping'
> ```
> 上面的做法 1 / 3 才是真正「一步拿到裁决」的路径。

**已知风险（留给真机裁决）**：`primitives` 的样式是它自己 `lib/**/*.css` 的一部分。
若它是被本插件**首次**引入，样式是否已注入未经证实——页面主体结构用的是本插件自己的内联主题变量，
所以即使 primitives 无样式，页面仍然可读（不会白屏）。这一点请真机确认。

**离线已验证的部分**（`test/client.test.mjs`，在 `node:vm` 里跑真实 `client.js`）：
`require` 抛错 → 渲染出 `data-renderer="fallback"` 且页面含失败原因；`require` 成功 → `data-renderer="primitives"`。

### 4.1 g-062 修复轮：互操作包装、诊断行与「渲染分支不许动」的边界

**触发**：真机重启后设置页显示 `渲染分支: fallback（自绘 + 主题变量）`，却**没有**「primitives 不可用原因」
那一行。这一对读数只说明「`require` 没抛错、但取不到 `Button`」；它同时兼容三种世界——
① 抛错但错误原文为空；② 返回了非命名空间的值（`undefined` / 空对象）；③ 导出其实挂在一层
`.default` 包装下（官方客户端 bundle 的 `__toESM(mod, 1)` 形态，先例
`dshmarket/client/client.js:30`）。本轮不再靠推断：**把三种世界渲染成三行不同的读数**。

**平台 seed 的实测形态（0.2.1-alpha.2，只读核对）**：`@deepseek-ai/dsh-web-frontend` 的
`dist/assets/index-*.js` 里 `staticModules` 由 `hM()` 给出，`"@deepseek-ai/dsh-client-ui-primitives"`
绑定的对象是 `Object.freeze(Object.defineProperty({__proto__:null, Button:…, Toast:…}, …))` ——
**平铺命名空间，`Button` 与 `Toast` 都在顶层**（`dsh-client-modules/lib/client.js:551` 把它原样放进 seed Map）。
所以在这一版宿主上，「平铺」是预期形态；`{default: ns}` 是**旧版/编译形态**的兜底，不是当前版本的形态。

**规则（`client.js`）**：

| 常量 | 判据 | 是否允许解包 |
| --- | --- | --- |
| `primitives` / `primitivesUsable` / `RENDERER` | 原样读 `require` 的返回值，`typeof primitives.Button === 'function'` | **否** —— 设置页渲染分支必须与修复前逐字一致 |
| `toastPrimitivesModule` | `module.default` 是对象时取它，否则 `undefined` | —— |
| `toastPrimitives` / `HAS_TOAST` | 先在解包候选上找 `Toast`，再回落到原模块；两处都要 `typeof === 'function'` | 是（**只**服务 toast） |
| `toastNamespaceSource` | `module` / `default` / `none`，即 toast 决策真正用了哪个命名空间 | —— |

**页面读数（`data-region="renderer-info"` 内部，g-015 已把它放在「高级」的完整状态块里）**：

- 原有第一行 `渲染分支: …` 与可选 `primitives 不可用原因: …` 都**原样保留**；
- 新增 `data-primitives-detail="true"`：`require 抛错=是/否｜错误原文=…｜返回值类型=…｜是对象=…｜键名前缀=[…]`（键名最多 8 个）；
- 新增 `data-primitives-members="true"`：`解包前 Button=…｜解包后 Button=…｜解包前 Toast=…｜解包后 Toast=…`；
- 新增 `data-primitives-toast-source="module|default|none"`：toast 决策用了哪个命名空间。
- **g-063 收尾（2026-10-13）：前两条（`data-primitives-detail` / `data-primitives-members`，含挂在后者上的
  `data-primitives-button-component`）已按负责人要求移除**，连同只服务它们的文案键（`primitivesDetail*` /
  `primitivesMembers*`）与 `primitivesProbe` 字段（`threw`/`error`/`moduleType`/`isObject`/`keys`/`hasDefault`/
  `defaultKeys`/`buttonBefore`/`buttonAfter`/`toastBefore`/`toastAfter`/`buttonComponent`，以及
  `namespaceKeyPrefix`/`namespaceMemberType` 两个辅助函数）。**原因：诊断使命完成** —— 它们是为在真机上定位
  `forwardRef` 缺陷而加的常驻读数，缺陷已定位并修复，常驻诊断不再需要。**保留**：`渲染分支` 行、
  `data-primitives-toast-source` 行（其数据源 `primitivesProbe.toastSource` 保留），以及两条**仅异常时出现**
  的原因行（`data-primitives-failure` = `require` 失败、`data-primitives-render-error` = 错误边界捕获渲染期抛错）。
  真机核对口径从此是 `data-renderer` / `渲染分支` / `data-primitives-toast-source`。

**真机预期（重要）**：若宿主确实平铺导出，则第一行应是 `渲染分支: primitives（官方基础件）`
（`RENDERER` 由平铺的 `Button` 决定），而 `data-primitives-toast-source` 应为 `module`，toast 注册
（`data-assembly-toast-seat="ready"`）。若仍是 `fallback`，异常原因行（`primitives 不可用原因` /
渲染期失败原因）会直接指出是抛错还是渲染期炸掉——**不需要再猜**。

**未确证**：真机（经 `dsh web` 重启后的浏览器）上 `require` 究竟返回哪一种形态，插件侧无法离线断定；
`sandbox` 里的三种形态都是**被断言过的**分支，不是对真机的断言。

### 4.2 g-063：`forwardRef` 组件的探测 ——「自诞生即 fallback」的根因（Revision 49）

**触发**：负责人重启后从 `data-region="renderer-info"` 读到

```
primitives 键 typeof: 解包前 Button=object｜解包后 Button=object｜
  解包前 Toast=function｜解包后 Toast=function
toast 命名空间: module（未解包）
渲染分支: fallback（自绘 + 主题变量）
```

`require` 成功、模块是对象、键齐全、`Toast` 是函数，唯独 `Button` 的 `typeof` 是 `object` —— 这正是
`React.forwardRef(...)` 的产物形态（`{ $$typeof: Symbol.for('react.forward_ref'), render }`）。
旧判定 `typeof primitives.Button === 'function'` 对 forwardRef 组件**恒为 false**，所以 `RENDERER`
自本插件诞生起一直是 `fallback`：设置页从未真正跑过 primitives 渲染分支（自绘完整，故长期未暴露）。
g-062 用「渲染分支与 toast 能力解耦」绕开了连带问题，本节修的是**根**。

**宿主形态（0.2.1-alpha.2，只读核对 `lib/index.js`）**：`Button`（3235 行）与 `Input`（3548 行）是
`forwardRef`；`Toast` / `Tag` / `SegmentedTabs` / `DiffBlock` 与三个 sidebar 图标都是函数组件。也就是说
**在本页用到的原子里**，只有 `Button` 与 `Input` 会被旧判定误杀（该库别处还有 `forwardRef` 导出，例如
`MenuSurface`，本页不渲染它们），而 `Button` 恰好是 `RENDERER` 的钥匙。

**规则（`client.js`）**：

| 位置 | 判据（g-063 起） |
| --- | --- |
| `isComponentExport(value)` | `typeof value === 'function'` → 是；否则须是对象、`$$typeof` 为已知 brand、且该 brand 的结构字段合法（`render` 是函数 / `type` 本身是组件）。未知 brand、字段缺失或 getter 抛错 → **否** |
| brand 来源 | 优先从本宿主自己的 `React.forwardRef` / `React.memo` 产物读 `$$typeof`（不重述 React 的字符串）；宿主 React 没有该工厂时回落 `Symbol.for('react.forward_ref' \| 'react.memo')`（React 的全局注册表拼写，跨 realm / 跨 React 副本一致） |
| `isPrimitivesNamespace` / `RENDERER` | `primitives.Button` 走上面这条判据；仍**只读 `require` 的原始返回值**，不解包 |
| `iconSource()` / `diffBlockUsable()` / `UI` | 一律问 `primitivesActive() && hasComponentExport(...)`（同判据 + 绝不抛），且**每次渲染求值**：渲染期失败后必须立刻切回自绘 |
| `tabs()` 的 `SegmentedTabs` | **有意豁免**（真机第三轮定案）：不使用官方 `SegmentedTabs`，始终自绘 —— 见下方「tab 一处为何不用官方控件」 |
| `toastPrimitives` / `HAS_TOAST` | 同判据，解包顺序不变（先 `default` 候选，再原模块） |
| `AssemblyToaster` 的**渲染守门** | **同判据**（`hasComponentExport(toastPrimitives, 'Toast')`）**外加 flip 条件** —— 评审 R1：探测说 yes、渲染守门说 no 会让 overlay 注册成功却永远画不出 toast；两侧必须问同一个问题。评审 F1：flip 之后连这道守门都不该有机会跑 |
| `PrimitivesErrorBoundary`（页面根 + `shell.overlay` 的 toaster 入口） | 评审 E1/F1：见下方「渲染期失败」段 |
| `writeClipboard` | **保持** `typeof === 'function'`：它是被调用的函数，不是被渲染的组件 |
| `pickChunkComponent` / `HAS_REACT_LAZY` / `useLayoutEffect` | **保持** `typeof === 'function'`：前者挑本插件自有 chunk 的导出（`HistoryTab` 是 `chunkTab()` 产出的**具名函数**），后两者是 React 自己的工厂/hook，都不是宿主组件 |

**页面读数**：`data-primitives-members` 与它挂的 `data-primitives-button-component` 曾把「`typeof` 观测」与
「据此做出的判定」并排显示，**已随 g-063 收尾移除**（见 §4.1 的「g-063 收尾」条）。现在的口径是
`data-renderer="primitives"`（或「高级」里的 `渲染分支: primitives（官方基础件）`）；判定本身
（`isComponentExport` / `hasComponentExport`）不变，只是不再常驻上屏。

**渲染期失败（评审 E1 / F1）**：探测期的 `try/catch` 只覆盖 `require` 与**建元素**（`h(Button, …)` 不调用组件），
而 React 是在 render 阶段才调用宿主原子的——这条路径**只有在 primitives 分支被真正激活后才可达**。
因此页面根外面包了 `PrimitivesErrorBoundary`：

- `getDerivedStateFromError` 里调用 `capturePrimitivesRenderFailure(error)`，把 `primitivesActive()` **单向**翻到 false
  （之所以放在这里：React 捕获后会**立即**重渲染边界，降级必须在那一刻之前生效，否则重建出来的树仍含抛错的原子；
  只有 commit 阶段才 flip 的写法**测不过**——测试 harness 的 `componentDidCatch` 已被订正为「commit 之后才调用」，
  见 `test/client.test.mjs` 的 `renderClassElement`）；
- 边界随后调用 `renderFallback()` **重建同一页**（用自绘原子，不是占位符、也不是错误文字）；
- **flip 的粒度是「本模块实例」且永久**：任何一处宿主原子在渲染期抛错，整张设置页（含 `shell.overlay` 的
  toaster 入口）就此停在自绘分支，直到 bundle 重新加载。toaster 入口在 flip 之后直接 `return null`
  （**不是**「摘掉边界继续裸渲染宿主 `Toast`」——那正是评审 F1 抓到的二次抛错路径：外壳下一次 commit
  重渲染该入口时，同一个坏原子会在无边界下再次抛出，把 overlay 子树带走）；`AssemblyToaster` 的守门也带了
  flip 条件作为第二道；
- chunk 侧的 `diffBlockUsable()` 是**函数**、每次渲染求值，所以「`DiffBlock` 渲染期抛错」也能落到自绘 diff 上，
  而不是从 chunk 加载时缓存的 `true` 再次渲染同一个坏原子；
- 诊断行：`data-renderer` 改为**实际在用的分支**（`activeRenderer()`），`data-region="renderer-info"` 新增
  `data-primitives-render-failed="true|false"`，失败时另有一行 `data-primitives-render-error="true"` 带错误原文；
  `primitivesProbe()` 也补了 `renderFailed` / `renderFailure` / 实际 `renderer`。

**真机反馈（2026-10-13，三轮目视；最终定案在第三轮）**

**第一轮**：primitives 分支确实生效，官方按钮/输入框显示正常 —— 即 **官方 CSS 已由宿主页面注入**
（旧的「CSS 可能未注入」风险就此解除）；但 **tab 文字拥挤、标签折行**。

**根因（第二轮更正；第一轮的诊断是错的，此处如实留档）**：宿主实现（`lib/index.js:3312`）给根元素**内联**了显式列
`style: { gridTemplateColumns: 'repeat(' + items.length + ', minmax(0, 1fr))' }` —— 列数 = 项数，n 列 n 项必然同处第一行；
第一轮写下的「列布局由调用方提供 ⇒ grid 退化成单列、每个 tab 独占一行」与宿主实现直接冲突，**已删除**。真正的机制是
`minmax(0, 1fr)` 的**最小值为 0**：列可以合法地被压到比内容还窄 ⇒ 只要容器宽度 < 标签固有宽度之和，标签就在列内折行。

**宽度链（评审 G3 要求的证据；代码级 + 定量估算，像素值无法离线测得）**：**就 tabs 的祖先链而言**本插件不设宽度 ——
根 `div` 的样式是 `{display:flex;flex-direction:column;gap:12,maxWidth:860}`（**有上限 860、无 `width`/`min-width:0`**）；
`div[data-region="tabs"]` 原是无样式块级框；`tabs()` 的 `display:contents` 包装**不生成盒子**。所以官方控件宽度 =
设置面板内容区宽度（受根容器 `maxWidth:860` 约束），列宽 = 该宽度 ÷ **6**（六个一级 tab）。中文标签
（「我的 Prompt」约 77px、「提示词总览」/「备份与恢复」各约 70px、其余三个合计约 140px）加每个 tab 左右各 12px padding，
需要约 **500px**；面板窄于这个数，等分列就落到标签固有宽度以下 ⇒ 折行。旁证：自绘分支用 `flex-wrap`（按钮按内容宽、
装不下整行换行），同宽度下一直正常 —— 与负责人「只有 tab 这一处不对」一致。

**第二轮修法（已被第三轮否决，留档）**：给官方控件传 `className` 并注入 `.dsh-prompt-setting-tabs{min-width:max-content}`
+ `>button{white-space:nowrap}`，外层加 `overflow-x:auto`。**真机第二轮反馈：两个新毛病** —— ①「备份与恢复」长标签
不再越界，但**整条 tab 往右偏移、跑出页面**；②除「我的 Prompt」外其他 tab **显得过大**。「过大」有 CSS 层面的依据：
`max-content` 约束下 n 条 `1fr` 轨道都解析为**最宽那个标签**的宽度 ⇒ 每个 tab 被撑到最宽标签。但「整条跑出页面」
**只有症状、没有已证实的机制**：这里曾写下「被撑宽的是祖先列（flex 子项 `min-width:auto` 不收缩）」，**该假设经不起
核对，已撤回** —— 读宿主 `SettingsRoot.module.css` 可知：`settings.section` 是 list 槽、渲染不产生 DOM 包装，
`.options` 是**块级滚动容器**（`display` 取默认值），所以本插件根是普通流里的块级子节点、`min-width:auto` 对它不适用，
且同链的 `.content` **本来就带 `min-width: 0`**；按此，溢出应被 `.options` 自己滚掉，而不是撑宽祖先。**结论：症状为真，
成因未证实**（待真机 DOM 复核）。唯一站得住的那条 CSS 事实是：`min-width:max-content` 下 `1fr` 等分轨道**全部取最宽项**。

**第三轮定案（当前实现）**：`tabs()` **始终自绘**，官方 `SegmentedTabs` 在本页**有意豁免**；注入的样式与那层 `overflow-x`
全部移除。理由三条：①自绘 `flex-wrap` 布局在本页用了整整一辈子、真机从未出问题，两轮抱怨都出在官方等分列上；
②官方控件的设计前提是「标签短 + 容器够宽」（inline `repeat(n, minmax(0,1fr))` 等分），与本页 **6 个较长中文标签 + 面板宽度**
不匹配：压 ⇒ 折行，撑 ⇒ 过大（以及成因未明的溢出），两条路都不好；③这不是放弃官方组件 —— `Button` / `Input` / `Tag` /
`DiffBlock` / 侧边栏图标 / `Toast` 仍全部走官方，只有 tab 这一处例外。**该结论不依赖那条未证实的机制**：它撤回的是一次
失败的修法，回到一个从未被抱怨过的布局。

**经验结论（留给将来）**：**等分列的控件假设标签短**；本地化的长标签需要「按内容宽 + 换行」的布局。已否决的方案一并留档：
`min-width:max-content`（撑宽 ⇒ 过大，溢出路径未明）、只用 `white-space:nowrap`（⇒ 溢出列格/重叠）、沿用官方等分列（⇒ 折行）、
以及两条在当前宿主下为 no-op 的 `grid-auto-flow`/`grid-auto-columns`（inline 显式列已足、无隐式列、inline 优先级更高）。

**Revision 51（g-070）补记**：上面的「自绘」定案不变，但自绘从此**分两个样式族 / 两个渲染函数**：`tabs()` 仍画
**chip 家族**，其渲染调用点是各二级分组选择器（`mine-layer`、`advanced-layer`、`history-layer`、`view` /
筛选组、`full-origin`、`import-mode`、`preset-mode`，共 8 处，分布在本文件与 4 个 chunk 里），一级 tab 条改为
`mainTabStrip()` —— 纯文字 + 选中项下划线 + 底部淡分隔线，且是**单行横向滚动**（`flex-wrap:nowrap` +
`overflow-x:auto`，每个按钮 `flex:0 0 auto`）而不是换行。安全性没有因此丢掉：块级滚动容器只占父级给它的宽度，
CSS automatic minimum size 对它不适用，所以最宽的标签也够不到祖先（等分列与 `max-content` 仍然**一个都没有**）。
详见 §149。

**官方先例调研（谁给 SegmentedTabs 传什么 className）**：官方在宿主包里**只有一个调用方**
（`@deepseek-ai/dsh-client-ui-agent-preset` 的预设引导对话框），写法是
`className: PresetGuideDialog_module_css_default.guideTabs` —— 传**调用方自己的 CSS module 类**（该包内联 CSS 字符串
自行注入），其规则仅 `flex:none;margin:0 28px 22px`。即官方形态是「谁调用谁给类」，但**没有可照抄的列布局类**；
即便照抄，也仍然绕不开「等分列 vs 长标签」这条前提冲突。

**真机预期**：`渲染分支: primitives（官方基础件）`（读数口径即 `data-renderer`）；除 tab 外的控件由官方原子绘制。
（曾经用于定位缺陷的 `Button=object` 那一行已随 g-063 收尾移除，见 §4.1。）
**tab 复验清单**：①六个 tab 按内容宽横向排列、装不下时**整行换行**（不是标签内折行）；②标签不折行、不重叠、不越界；
③整页无横向偏移/溢出；④tab 切换与指示（选中态）正常；⑤其他官方控件维持不变。若宿主原子在渲染期抛错，
预期读数是 `渲染分支: fallback`＋`data-primitives-render-failed="true"`＋错误原文，而**页面照常可用**（自绘）。

**未确证 / 风险**：① primitives 的 CSS 是否已由宿主页面注入 —— **真机已证伪该风险**；
①′ 面板内容区的**实际像素宽度**与 tab 自绘后的**真机视觉结果**（是否整行换行、有无越界）只能真机目视，离线无法测得；
② 本插件传给 `Tag` 的 `title` 在两条分支
都不生效（`FxTag` 与官方 `Tag` 都只取 `tone`/`children`），属既有行为、非本次回归；③ 评审 R1 的教训：
同一能力位在**探测侧**与**渲染侧**各有一道判据时，必须一起改——`toastPrimitives` 探测已改而
`AssemblyToaster` 守门未改，就是「注册成功、永远画不出」。上表即宿主组件判定的**全量清单**（含 `tabs()`
**有意豁免**官方控件那一行，另有两行记录明确保持 `typeof` 的位置及其依据：`writeClipboard` 一行，
`pickChunkComponent`/`HAS_REACT_LAZY`/`useLayoutEffect` 一行），新增宿主组件使用点时照表问
`hasComponentExport`，不再手写 `typeof`。

## 5. 客户端半的其它决策

- **免构建**：`require('react')` 取 seed 模块，`React.useSyncExternalStore` 订阅 `ctx.locale` 以切换 zh/en；
  `exports["./client"]` 写字符串 `"./client.js"`（brief 确认客户端半只认 string 或 `{default}`）。
- **i18n**：字典是 `client.js` 内联常量（`zh` / `en`），经 `ctx.locale.register(NS, { zh, en })` 注册，
  `NS = 'settings.promptSetting'`；导航标签用 `label: () => t('nav')` 由注册方本地化，
  组件从 `locale` seat 拿到框架合成的 `t`，**无硬编码文案**（`test/client.test.mjs` 断言 zh/en 键集一致且 `nav` 不同）。
- **`order: 30`**：既有设置栏为 `account -10 / general 0 / models 10 / plugins 15 / agent-presets 20`，
  取 30 追加在末尾，不与任何既有项冲突（数字来源为各包 `lib/client.js` 的注册调用）。
- **不改 shell**：导航与路由由 shell 拥有，本包只 `ctx.slots.inject('settings.section', ...)`。
- **`dsh.client.inject`**：`[client-runtime, client-connection, client-locale, ui-settings]`
  —— 对齐 `dsh-meme`（runtime/connection/ui-settings）与 `dsh-client-ui-settings-plugins`
  （locale/ui-settings）的并集。未加 `immediately`：同形态的 `dsh-meme`、`dsh-client-ui-settings-plugins`
  都没有它，settings 栏照常出现。
- **`dependencies` 为空对象、无 devDependencies**：测试只用 `node:test` / `node:vm` 内置能力。
- **`peerDependencies`**：`@deepseek-ai/dsh: ">=0.1.7-rc.2 <0.1.8-0"`，并置 `peerDependenciesMeta.optional = true`
  （`dsh-graph` 同做法），避免本地目录安装时因解析不到该包而告警。
- **未使用 `dsh-api-remotes` / typert Remote**：按 brief，外部 bundle 新增命名空间走不通，客户端一律裸 `fetch('/prompt-setting/...')`。

## 6. 自测证据（原始输出摘要，均在工作树内执行）

| # | 命令 | 结论 |
| --- | --- | --- |
| 1 | `node --check index.js` | exit 0 |
| 2 | `node --check client.js` | exit 0 |
| 3 | `node -e "JSON.parse(require('fs').readFileSync('package.json','utf8'))"` | `package.json ok`，exit 0 |
| 4 | `node --test` | `tests 31 / pass 31 / fail 0`，exit 0（复核前为 20/20；新增 11 项覆盖 locale 退化与 renderer 上报） |
| 5 | `npm_config_cache=/tmp/g002-npm-cache npm pack --dry-run` | `total files: 6`——`README.md / NOTES.md / client.js / cordis.patch.yml / index.js / package.json`；**无** `.dsh-graph`、`node_modules`、`.worktrees`、`test/` |
| 6 | `node -e` 调 profile 内 `yaml@2.9.1` 解析 `cordis.patch.yml` | `STRUCTURE_OK: true`（顶层数组、1 条 insert、`id/name` 与 `package.json.name` 一致） |
| 7 | 负向对照 A（在 `/tmp` 副本上改坏 3 处后重跑） | `pass 14 / fail 6`：分别命中 405 守卫、信任栅栏、primitives 降级三组断言 → 测试确实「改坏就会红」 |
| 8 | `find <DSH 全局安装>/node_modules -newermt "2026-09-28 18:40" \| wc -l` | `0` —— 安装包内无任何文件在本次 attempt 期间被改动 |
| 9 | `find ~/.dsh/profiles/web -newermt "2026-09-28 18:40" \| wc -l` | `0` —— profile 内无任何文件被改动（其 mtime 均为 17:42–17:43，早于本次开工） |
| 10 | 负向对照 B（复核后新增，逐条单独改坏） | NC-A 去掉白名单 → `fail 2`（非法枚举两条）；NC-B 去掉 locale 守卫 → `fail 3`（退化三条）；NC-C 去掉渲染 try/catch → `fail 1`（失败卡片）——**三处均精确命中预期断言** |

> 第 5 项命令需带 `npm_config_cache`：本机 `~/.npm/_logs` 不可写，npm 会因此直接报错退出；
> 这与包内容无关。第 7、10 项的 `/tmp` 副本均已删除，工作树未受污染。

## 7. 未验证项（诚实清单，交给主管在集成检查点裁决）

1. **`require('@deepseek-ai/dsh-client-ui-primitives')` 在真实浏览器里成功还是失败** —— 阶段一 A 的
   核心待判定项。代码两条分支都已落地并离线验证；真机**打开设置页即可裁决**——ping 响应自带
   `clientRenderer`，而占位页把原始响应渲染在「原始响应」区，加载完看一眼即得
   `primitives` / `fallback` / `null`（§9.2；**裸 curl 会 401，取不到这条数据**）。
   `null` 表示浏览器从未上报（页面没挂载或 fetch 未发出），本身也是有效信号。
2. **primitives 的 CSS 是否随本插件首次 require 注入** —— 见 §4「已知风险」，可能表现为「分支为 primitives 但样式简陋」。
3. **设置栏在真实 GUI 中的外观**（列在末尾、深浅色可读性、刷新后仍可见）—— 未跑浏览器，无法断言观感；
   文案与结构已由单测覆盖，视觉层需真机。
4. **zh/en 切换的真实联动** —— 已按框架契约实现（`locale` ns 注册 + `useSyncExternalStore` 订阅
   `ctx.locale`），但未在真机切换 DSH 语言验证。**注：locale 相关 API 的缺失/抛错路径已在复核后加固
   （§9.1），最坏情况退化为「不跟随语言切换」，不会白屏——行为本身仍待真机确认。**
5. **`plugin_manager install_bundle` 安装结果与 `cordis_inspect_query` 挂载确认** —— 按 brief
   由主管在集成检查点执行，本 attempt **未安装、未重启**。
6. **`ctx.locale.subscribe` / `getSnapshot().revision` 的返回契约** —— 依据
   `dsh-client-ui-settings-plugins/lib/client.js`（`ctx.locale.subscribe(listener)` 返回退订函数、
   `ctx.locale.getSnapshot().revision`）与 `dsh-client-ui-slots/lib/types/index.d.ts` 推断，
   未经运行态确认。**当前状态：已防御（缺失 → no-op 退订 / 0；抛错 → 同样退化），
   即契约不成立也不会白屏，仅失去语言热切换；真实行为仍待真机确认。**
7. **prefix 路由收到的 `req.url` 是完整路径** —— 依据 `dsh-host-open-in-app/lib/index.js` 前缀路由里
   手工 `slice(prefixLength)` 推断，未在运行态确认；若实际是被裁剪过的剩余路径，
   `/prompt-setting/ping` 会落到 404 分支（现象明确、易修）。**新增依赖同一条推断的是
   `?renderer=` 查询串的可见性（§9.2）：若 `req.url` 被裁剪，上报会失效但探针本身仍 200，
   表现是 `clientRenderer` 恒为 `null`。**
8. **上报的 `clientRenderer` 在重启后归零** —— 按设计存内存不落盘，重启即 `null`（§9.2）。

## 8. 本 attempt 明确**没有**做的事

- 未 `plugin_manager` 安装进 profile，未重启 `dsh web`；
- 未修改 DSH 全局安装包内任何文件（所有查阅均为只读 `cat`/`grep`/`sed -n`）；
- 未手工编辑 `~/.dsh/profiles/web/` 下任何文件；
- 未写 `.dsh-graph/` 下任何数据；
- 未在 worktree 之外产生任何代码改动（含主工作树）；
- 未自行 `git worktree add` / `branch` / `checkout` / `merge`；
- 未削弱信任栅栏去迎合「裸 curl 一步取数」（见 §9.2 末尾的取舍说明）。

## 9. 复核后修订（第二个 commit）

主管复核提出两处必修；两处均已落地，`node --test` 从 20 项增至 31 项且全绿。

### 9.1 设置页白屏风险（blocker）—— locale 读取全面守卫

**原因**：`face` 直接解引用 `ctx.locale.subscribe` / `ctx.locale.getSnapshot().revision`，
而 `React.useSyncExternalStore` 会在**挂载期**调用它们；这两个 API 的真实契约在 §7.6 自列为未验证。
渲染期异常会被 React 卸载整棵子树 ⇒ 设置页白屏，直接违反判据 3。

**改法**（`client.js`）：

| # | 位置 | 内容 |
| --- | --- | --- |
| 1 | `apply()` 内 `const t = ...` / `ctx.effect(...)` | `locale.bind` / `locale.register` 也加 `typeof === 'function'` 守卫，缺则退化为 `(key) => key` / 不注册字典 |
| 2 | `apply()` 内 `canSubscribe` / `canReadRevision` | 先探测方法是否存在，缺则分别退回既有的 `noopSubscribe` / `zeroRevision` |
| 3 | `face.subscribeLocale` | 内部 `try/catch`：抛错时返回 no-op 退订函数，异常**不外溢到渲染期** |
| 4 | `face.getLocaleRevision` | 同样 `try/catch`，并加 `?? zeroRevision()`，`getSnapshot()` 缺 `revision` 时不返回 `undefined` |
| 5 | `PromptSettingSection`（hooks 之后） | `try { return renderSection(...) } catch (error) { return renderFailureCard(t, error) }`；**hooks 全在 `try` 之外**，调用顺序恒定 |
| 6 | 新增 `renderSection(t, probe, setAttempt)` | 原页面树整体搬入，仍在同一个 `try` 内构建 |
| 7 | 新增 `renderFailureCard(t, error)` + `safeT(...)` | 失败卡片带 `data-plugin` / `data-renderer` / `data-render-state="error"` 与错误原文；文案经 `safeT`，**`t` 本身炸掉也能渲染** |
| 8 | 页面根 div | 新增 `data-render-state="ok"`，与失败卡片的 `error` 对称，便于机器区分 |

**新增断言**（`test/client.test.mjs`，`LOCALE_SHAPES = full / bare / throwing / noRevision`）：
`inject face never throws`（每种形态下 `subscribeLocale` 返回函数、`getLocaleRevision` 返回 number）、
`a degraded locale seat still renders the page, never a blank`（四种形态都渲出 `data-renderer="fallback"` 且 `data-render-state="ok"`）、
`a missing locale seat entirely still renders the page`、
`a throw while building the tree renders a failure card, not a blank`。
为让这些用例真正承重，测试里的 `useSyncExternalStore` 桩改为**真调用** `subscribe()` 与 `getSnapshot()`
（对齐 React 挂载行为），否则守卫根本不会被走到。

**负向对照 NC-B**：去掉第 2/3/4 项守卫 → 上述 3 项断言转红。

### 9.2 primitives 裁决的机器可读通道（major）—— 同一次请求自带上报

**改法**（不新增路由、不做 POST、不落盘）：

| 半边 | 位置 | 内容 |
| --- | --- | --- |
| 客户端 | `client.js` 探针 `useEffect` | fetch 改为 `` `${PING_PATH}?renderer=${RENDERER}` `` —— **同一次探针请求顺带上报**，不新增请求 |
| 宿主 | `index.js` `CLIENT_RENDERERS` | `new Set(['primitives', 'fallback'])` 白名单 |
| 宿主 | `index.js` `recordClientRenderer(report, url)` | 取 `searchParams.get('renderer')`；`null` 或不在白名单 → **直接返回，不改任何状态** |
| 宿主 | `index.js` `apply()` | `const report = { renderer: null, reportedAt: null }`——**per-mount 闭包内存**，非模块级、**不落盘**；放在 `apply` 内而非模块顶层，使两次挂载（或两个测试用例）互不串扰 |
| 宿主 | `index.js` ping 响应 | 追加 `clientRenderer`（`null` 或枚举值）与 `clientReportedAt`（`null` 或 ISO） |
| 宿主 | 顺序 | 上报发生在**信任栅栏之后、方法校验之后**：非 GET 与未过栅栏的请求都不会写入 |

**新增断言**：`no client report yet reads as null`、`a legal renderer report is recorded and echoed`
（并验证后续 ping 仍读到同一 `clientReportedAt`）、`an illegal renderer report is ignored and the probe still answers 200`
（`../../etc/passwd` / `1` / `true` / `PRIMITIVES` / `primitives,fallback` / `\u0000` / 空值共 7 例，均 200 且 `clientRenderer` 保持 `null`）、
`an illegal report cannot overwrite a recorded one`、`a non-GET request never records a report`、
`a rejected request never records a report`；客户端侧 `the probe request reports the active renderer`
（断言 URL 精确等于 `/prompt-setting/ping?renderer=fallback` 与 `...=primitives`）。

**负向对照 NC-A**：去掉白名单（`|| !CLIENT_RENDERERS.has(reported)`）→ 非法枚举 2 项断言转红。

**取舍（需你知情）**：`requestRejection` 的第二段是 **cookie 认证**（源码：
`@deepseek-ai/dsh-client-connection/lib/index.js` 的 `requestRejection` → `isTrustedApiRequest`(Host/Origin 栅栏) →
`browserAuth.isAuthenticated`(cookie)）。因此**裸 `curl` 取数是 401，拿不到 JSON**。
我没有为了「一条 curl」而放宽或旁路栅栏（那会同时违背判据 2）。
等价且更省事的路径见 §4：裁决结果**已经打印在页面自己的「原始响应」区**，
或在已带 cookie 的页面控制台里 `await (await fetch('/prompt-setting/ping')).json()`。

---

# NOTES 阶段一 B — 装配快照 + 覆盖引擎 + 两层持久化

本篇接在阶段一 A 记录（§1–§9）之后。阶段一 A 的结论与决策仍然有效；下面是**阶段一 B 新增**
的设计取舍、实测结论与证据。REST 契约已冻结在 [`CONTRACT.md`](./CONTRACT.md)。

## 10. 分层：把逻辑挤出「必须重启才能验证」的地方

宿主进程的 JS 改动**必须重启 `dsh web`** 才生效（阶段一 A §「改包 JS 实体后必须重启」），
而本 attempt 被明确禁止重启。因此本阶段的形状是：

| 层 | 文件 | 是否可离线验证 |
| --- | --- | --- |
| 纯函数内核 | `core/overrides.js` | ✅ 零 IO、零 `ctx`，单测直接测 |
| 持久化 | `core/store.js` | ✅ 唯一碰 FS 的模块，临时目录单测 |
| 薄适配层 | `index.js` | ✅ 用「复刻真语义的假 Host」+ 真包真 Cordis 上下文两条路测 |
| UI | `client.js` | ❌ 阶段一 C 才改，本阶段**未动** |

`node --test` 覆盖了宿主面的全部行为（栅栏、405/404、两层、frozen、全部 4xx），
所以「没重启」不影响本轮判据 1/2/4/6/7 的机器证据；只有「真机上插件被禁用后覆盖是否失效」
（判据 8 / E5）留给集成检查点。

## 11. 关键设计决策（含与 brief / goal.md 的差异及理由）

### 11.1 `complete` 冻结检测：从「启发式」升级为「探针」（本阶段最重要的一处偏离）

goal.md 原定规则是：「`assemble()` 返回 1 段而我们的覆盖意图有多段 ⇒ frozen」。
**实测这条规则有一个无法覆盖的形状**：若某 scope 只注册了一段且它就是 `complete: true`，
那么有覆盖、无覆盖、任何配置，`assemble()` 都返回**与输入完全相同的那一段**——
外部观察者**无法区分**「该段是 complete 并被恢复」与「该 scope 本来就只有这一段」。

改法：快照时多跑**一次**装配探针，配置里只放一条
`append __dsh-prompt-setting-probe__`（一个真实用户配置绝不会包含的段名）：

| 观察 | 结论 |
| --- | --- |
| 探针段**出现在**结果里且段数 = 注册段数 + 1 | 没有 complete 段 ⇒ `complete: false`（**可证**，非猜测） |
| 探针段**消失**，结果只剩 1 段 | 该 scope 的 sections 在 waterfall 之后被整体替换为那一段 ⇒ `frozen:true`、`frozenSection` = 那一段 |
| 探针段消失，结果 0 段或 >1 段 | 同样被替换，但无法指出是哪一段 ⇒ `frozen:true`、`frozenSection:null` |
| 探针段在、但段数与注册数不符 | 装配管线改动了段列表 ⇒ `frozen:true` |
| 探针段名被真实段占用（病态） | 探针不可用，回退到「两次探针互比」 |

优点：对**任何** scope 形状都成立，且**不依赖用户是否配了覆盖**——用户打开设置页就能看到
「这个 scope 是冻结的」，这正是判据 3 要的「绝不能静默失败」。
代价：快照从 1 次 `assemble()` 变成 2 次（探针 + 真实配置）。快照是按需的 UI 路由，
不在一轮对话的路径上，这个代价可以接受，已写进 CONTRACT.md §2.6。

另有两条**辅助**信号保留：探针之外，还会比较「我们交给下游的 sections」与「最终返回的
sections」，若我们的改动没留下痕迹，也会报 frozen，并把原因写成
「你的覆盖被丢弃」而不是「该 scope 被冻结」——两者语义不同，不该混为一谈。

### 11.2 真实回合的工作区层：`context.agent.id`（brief 未提，实测得出）

brief 要求「装配路径零 IO」，同时要求工作区层按 session 解析。这两条看似冲突：
`AssembleContext` 只声明了 `scope` / `signal`，监听器怎么知道自己在为哪个 session 装配？

实测答案（读 `dsh-agent/lib/index.js:291` + `dsh-agent-loop/lib/index.js:907`）：

```js
function assembleContextFor(agent, signal) { return { agent, scope: agent, ...(signal ? {signal} : {}) }; }
// 调用点：this.loopCtx.systemPrompt.assemble(assembleContextFor(this, signal))
```

即真实回合传的是 `{ agent, scope: agent }`，**scope key 就是 Agent 对象本身**
（`dsh-agent` 的 `scopeTarget(agent, agent)`），而 `Agent.id` 就是 `SessionId`
（`dsh-agent/lib/types/types.d.ts`：`interface Agent { readonly id: SessionId }`）。

⇒ 监听器用 `context.agent.id`（回退 `context.scope.id`）在**内存里**查
`workspaceRegistry.list()` 的投影，选到工作区层，**零 IO**。
这在 `test/route.test.mjs` 与 `test/integration.test.mjs` 都有断言
（同一份装配服务，两个 session 命中两个不同工作区的覆盖）。

### 11.3 快照探针怎么把「某个 session 的配置」喂进无 scope 装配

快照描述的是**无 scope 的全局装配**（brief 规定；agent-scoped 段不在首版范围），
但 `?session=` 又要决定工作区层。做法：探针前在内存里放一个**一次性**的 resolved 配置，
监听器在无 scope 装配时取用并立刻消费掉。

**没有**用「塞自定义字段进 `AssembleContext`」：brief 明确禁止，且 `AssembleContext` 只有
`scope`/`signal`。也**没有**用 `signal` 当关联令牌（虽然它是已声明字段）——那是滥用。
`scope === undefined` ⇒ 全局槽位；真实回合都有 scope，两者天然不会互相污染。

监听器在**同步阶段**就记录 observation 并消费一次性配置（`await next()` 之前），
所以探针与自身观察之间不存在可交错的窗口。

### 11.4 监听器是 async 且**始终调用 `next()`**

`system-prompt/assemble` 是 waterfall：不调用 `next()` 的监听器会**否决它之后的所有监听器**。
本插件因此先 `await next()` 拿到下游结果，再在下游结果之上应用自己的覆盖——
既不否决任何插件，又保证覆盖生效（`next()` 在 cordis 里不接收新实参，无法把改过的 assembly
传下去，所以「后置应用」是唯一可行且不越权的语义）。

副作用：没有覆盖时直接 `return downstream`，即**按同一对象引用**返回，
满足判据 2 的「无覆盖配置时装配结果与默认逐字节一致」（内核单测用 `assert.equal(result.sections, input)`
把这条钉死）。

### 11.5 `order` 一律用数组下标

同 brief / goal.md：`AssembledSection` 不含 `order`，`getSectionOrder()` 只认闭集枚举，
第三方段名取不到 ⇒ 快照只给 `index`（数组位置），`append` 的 `order` 解释为**目标下标**
（越界夹取到 `[0, length]`）。**绝不伪造 order**。

### 11.6 `rendered` 的插值差异（已写进契约，不藏）

`renderPrompt` 对未知/畸形 `{{变量}}` **抛错**，而快照是只读视图、绝不能因为某段 provenance
文本里有个 `{{` 就整页报错；同时本插件**不能** import 那个渲染器（linked 插件包里解析不到
`@deepseek-ai/dsh-system-prompt`，静态 import 会直接起不来）。所以 `renderSections` 自己实现
「已知变量替换、未知引用保留字面量」，差异在 CONTRACT.md §2.3 / §7.1 明写。

### 11.7 两层写入失败姿态：宁可拒绝，不可覆盖

层文件存在但非法（坏 JSON / schema 不符）时：

- **读**：该层 `enabled:false` + `reason`（结构化 code + 原文），装配照常，用户层不受工作区层影响；
- **写**：`409 layer-not-writable`，**不覆盖**原文件（否则等于静默毁掉用户数据）。

工作区解析不到（没有 `session` / 该 session 不属于任何工作区）时同样拒绝（`400 workspace-unresolved`），
**不回退**到任何猜测路径。

### 11.8 快照=全局装配（brief 规定，如实标注）

`assemble()` 无 scope 调用是被全局注册的 section 的基座 prompt。带 scope 的真实回合可能还有
agent-scoped 段，因此快照的 `base`/`effective` 段数可能**少于**某个具体回合。
CONTRACT.md §5.8 / §7.2 明写。监听器本身对 scope 是正确的（每个 scope 都应用）。

## 12. 自测证据（工作树内执行，均为单行结构化概要）

```
evidence: suite=overrides passed=27 failed=0 skipped=0 exit=0 ms=119 diff=12f/+3665/-64 commit=bfc9269
evidence: suite=store passed=10 failed=0 skipped=0 exit=0 ms=115 diff=12f/+3665/-64 commit=bfc9269
evidence: suite=route passed=28 failed=0 skipped=0 exit=0 ms=166 diff=12f/+3665/-64 commit=bfc9269
evidence: suite=host passed=19 failed=0 skipped=0 exit=0 ms=130 diff=12f/+3665/-64 commit=bfc9269
evidence: suite=integration passed=6 failed=0 skipped=0 exit=0 ms=167 diff=12f/+3665/-64 commit=bfc9269
evidence: suite=client passed=13 failed=0 skipped=0 exit=0 ms=172 diff=0f/+0/-0 commit=bfc9269
evidence: suite=all passed=103 failed=0 skipped=0 exit=0 ms=375 diff=12f/+3665/-64 commit=bfc9269
evidence: suite=node-check passed=11 failed=0 skipped=0 exit=0 ms=410 diff=0f/+0/-0 commit=bfc9269
evidence: suite=npm-pack passed=10 failed=0 skipped=0 exit=0 ms=900 diff=0f/+0/-0 commit=bfc9269
```

`diff=12f/+3665/-64` 是相对权威基线 `23b344c`（集成分支 `v0.1.0-test`）的 `git diff --cached --shortstat`，
含新增的 `core/`、`CONTRACT.md` 与 5 个测试文件；`node-check` 一行的 `passed=11` 是
`index.js` / `core/*.js` / `client.js` / `test/*.test.mjs` 的 `node --check` 全部 exit 0；
`npm-pack` 一行的 `passed=10` 是 tarball 条目数（全部为预期条目，见下）。

- **`integration` 是 `pass 6 / skipped 0`，不是 skip**——本机真包解析成功
  （`@deepseek-ai/dsh-system-prompt@0.1.7-rc.2` + `@deepseek-ai/cordis@4.0.4` + `@deepseek-ai/dsh-scope`，
  从 pnpm 全局 store 的 `@deepseek-ai+dsh-web-app@0.1.7-rc.2` 锚点解析）。无 DSH 的机器上该套件才 skip。
- `node --test` 的 5 个套件、103 项断言：**无 skip、无 fail**。
- `npm_config_cache=/tmp/npm-cache-probe npm pack --dry-run` → `total files: 10`：
  `CONTRACT.md / NOTES.md / README.md / client.js / cordis.patch.yml / core/{experiments,overrides,store}.js / index.js / package.json`。
  **无** `test/`、`.dsh-graph/`、`node_modules/`、`.worktrees/`。
- `node --check` 通过：`index.js` / `core/overrides.js` / `core/store.js` / `core/experiments.js` / `client.js`。

## 13. 负向对照（逐条单独改坏源码 → 重跑全量）

每条都是「只改一处、跑完立刻还原」，还原后由 `diff` 确认源码逐字节回到备份。

| # | 改坏点 | 结果 | 变红的用例（对应关系） |
| --- | --- | --- | --- |
| NC-1 | `mergeLayers` 不再遍历工作区层（`for (const override of [])`）⇒ 去掉两层优先级 | `fail 8` | `mergeLayers: workspace wins a name clash…`、`mergeLayers: a single layer, and no layers at all`、`snapshot: the workspace layer is applied…`、`snapshot: replace, hide and append…`、`snapshot: the workspace layer overrides the user layer…`、`snapshot: a complete section is reported as frozen…`、`overrides GET: both layers plus the merged list`、`assembly: a real scoped turn resolves its workspace layer…` |
| NC-2 | `detectFrozen` 恒返回 `{frozen:false,…}` ⇒ 去掉 complete 检测 | `fail 9` | `integration: a real complete section is reported as frozen through the real routes`（**真包真路由**）、`detectFrozen: a missing probe section…`、`detectFrozen: a scope whose only section is complete…`、`detectFrozen: the probe controls its own section list…`、`detectFrozen: a surviving probe whose list size still changed…`、`detectFrozen: a probe section that cannot be appended…`、`snapshot: a complete section is reported as frozen…`、`snapshot: a scope whose only section is complete…`、`snapshot: sections missing from the render…` |
| NC-3 | `core/store.js` 把「临时文件 + `rename`」换成就地 `writeFileSync(path, …)` ⇒ 去掉原子写 | `fail 1` | `writeConfig: replacement is atomic — the old file survives under a hard link` |
| NC-4 | `applyOverrides` 在无覆盖时返回 `input.slice()` 而非 `input` ⇒ 去掉零差异恒等保证 | `fail 1` | `applyOverrides: no overrides returns the input array BY IDENTITY (zero-diff guarantee)` |

NC-3 的判别方式是**硬链接见证**：先用 `writeConfig` 写一次，`linkSync` 出一个别名（共享 inode），
再写第二次。`rename` 换掉目录项 ⇒ 别名仍读得到**旧**内容；就地 `writeFile` 会改写同一 inode
⇒ 别名读到**新**内容。同一条用例还断言 inode 变化，所以「原子写」不是靠注释声明的，是被证伪过的。

## 14. E1–E4 实测结论（真包 + 真 Cordis 上下文）

结论文案与 `core/experiments.js` / 快照 `experiments` 字段 / CONTRACT.md §6 **同源**，此处给要点：

- **E1**：`assemble()` 无参合法；返回全局注册段且**已按 canonical 顺序排好**
  （`harness:identity` → `deployment:persona-prefix` → 自定义段按 order → `deployment:persona-suffix`）；
  每个段只有 `{name, text}`，**没有 `order`、没有 `complete`** ⇒ 位置即顺序，取不到就返回 `null`/不下标。
- **E2**：`system-prompt/assemble` 是**最外层优先**的 waterfall；`next()` 解析下游值；
  **不调用 `next()` 的监听器否决其后全部监听器**，其返回值即权威；
  监听器可以 `await next()` 后变换下游结果（本插件正是这么做的）。实测 trace：`outer:in → inner:in → inner:out → outer:out`。
- **E3**：注册 `complete:true` 段后，**整个 scope 的 sections 在 waterfall 之后被替换为那一段**，
  且用的是**注册时的原始文本**——监听器把该段改写成 `HACKED` 也被回滚成原文；
  监听器对**其它段的增删同样全部无效**；对照组（无 complete 段）同样的改动则生效。
  ⇒ `complete` 不是「那段不可改」，是「整个 scope 被推翻」。
- **E4**：同名 scoped 段在**该 scope 内**遮蔽全局段，全局视图不变；
  **注册在根上下文的监听器会收到 scoped 派发**（`scopeTarget` 的过滤对无 tag 监听器返回 true），
  这既是快照 `mounted` 可观测的前提，也解释了为什么本插件的监听器能统管所有 scope。
- **E5**（推断，非实测）：插件被禁用/卸载时路由与监听器一起注销，UI 观察到的是**接口不可达**，
  而不是 `mounted:false`。`mounted` 字段本身已实现并在快照里如实反映（只在监听器真的观察到探针时为 `true`）。
  真机禁用后行为留给集成检查点。

## 15. 未验证项（诚实清单，交给主管在集成检查点裁决）

1. **真机上插件的 `systemPrompt` 硬依赖能否解析**：`inject` 从 `['webServer','connection']`
   变为 `['webServer','connection','systemPrompt']`。若 profile 里 `dsh-system-prompt` 未激活，
   **本插件会整体不加载**（这正是硬依赖的语义，也是 brief 的要求）。本 attempt **未安装、未重启**，
   真机挂载由主管在集成检查点确认。
2. **禁用/卸载后覆盖失效与 `mounted:false` 的可观测性（E5）**——见 §14 E5，仅推断。
3. **真实回合里工作区层的端到端生效**：`context.agent.id` 的解析依据是 `dsh-agent` 源码
   （`assembleContextFor`）+ 类型声明（`Agent.id: SessionId`），并已在真 Cordis 上下文里
   用同一份真装配服务断言过；但**没有**在一个真实 DSH 回合里观察过覆盖生效。
   （按判据 6「保存后在下一个会话/下一轮生效」，这需要真机。）
4. **`ctx.workspaceRegistry.list()` 的投影实时性**：工作区在挂载后才创建时，
   在下次路由请求刷新缓存前不贡献覆盖（CONTRACT.md §7.3）。真机多工作区场景未验证。

   > **Revision 5 校正（本行原文保留，措辞已过时）**：刷新现在发生在**每个被处理请求的开头**
   > （不再是「某个路由恰好需要工作区层时」），所以「挂载后新建的工作区」在**下一次请求**
   > 就会被读到。原表述里仍然成立的两点是：**注册表尚未列出的工作区不可见**，以及
   > **绝不请求中途重读、绝不在装配路径上重读**。工作区投影本身的真机实时性仍属未验证。
   > 见 §65、§68 与 CONTRACT §5.5 / §7.3。
5. **快照 = 无 scope 全局装配 vs 某个 agent-scoped 真实回合的段数差异**（§11.8）——
   差异的存在是设计使然，但**具体差多少**未在真机测过。
6. **`rendered` 与真实回合 prompt 的逐字节相等性**：仅在「文本里不含未知 `{{变量}}`」时成立
   （§11.6）。真实 preset 文本是否含 `{{`，未逐一检查。
7. **客户端 UI**：本阶段**未动** `client.js`，所以设置页仍只显示 ping 探针；
   快照/覆盖的界面呈现是阶段一 C。

## 16. 本 attempt 明确**没有**做的事

- 未 `plugin_manager` 安装进 profile，未重启 `dsh web`（集成检查点由主管做）；
- 未修改 DSH 全局安装包内任何文件（所有查阅均为只读 `cat`/`grep`/`sed -n`/`node --check`）；
- 未手工编辑 `~/.dsh/profiles/web/` 下任何文件；
- 未写 `.dsh-graph/` 下任何数据（看板数据只由 `graph_*` 工具写主工作树）；
- 未改 `client.js`（阶段一 C 才动 UI）；
- 未引入任何运行时依赖（`dependencies` 仍为 `{}`）、未引入构建步骤；
- 未在 worktree 之外产生任何代码改动；
- 未自行 `git worktree add` / `branch` / `checkout` / `merge`（只在本 worktree 内 `git add` / `commit`）；
- 未使用 `configEditor` 服务（它会把配置写回 profile，违反本项目硬约束）。

## 17. 未改动外部文件的取证

以本 attempt 开工时刻（2026-09-28 19:05）为界：

```
find /Users/ricardo/.local/share/pnpm/global -newermt "2026-09-28 19:05" -type f | wc -l   → 0
find /Users/ricardo/.dsh/profiles/web    -newermt "2026-09-28 19:05" -type f | wc -l       → 0
find /Users/ricardo/.dsh -maxdepth 2 -newermt "2026-09-28 19:05" | grep -v '/storages' | grep -v '/sessions/'  → 空
```

唯一在开工后变化的是 `~/.dsh/storages` 与 `~/.dsh/sessions/…`——那是**正在运行的
`dsh web` 进程在记录本次会话**（harness 自己写的），不是本 attempt 的插件改动。

> 以 19:00 为界会看到 `~/.dsh/profiles/web/package.json` 等 7 个文件在 **19:02** 被改，
> 那是**上一阶段（g-002）的集成检查点**（主管执行 `plugin_manager install_bundle`，
> 把 `dsh-prompt-setting` 以 `link:` 指向主工作树包目录）留下的，早于本次开工（19:04 建 worktree）。
> 本 attempt 与它无关，也没有对它做任何后续改动。

---

# NOTES 阶段一 B · 复核后修订（第二个提交轮）

主管复核独立复跑确认了 103/103 证据属实，同时指出两处缺陷（**同一根因：探针没有对准
目标作用域/调用者**）。两处均已修复，测试从 103 项增至 113 项且全绿（集成套件
`pass 10 / skipped 0`）。本节记录缺陷、修复与回归证据。

## 18. D1 — 探针用错了作用域（会让我自己提议的真机验收点失败）

**缺陷**：`probe()` 调的是**无参** `assemble()`，所以快照的 `frozen` / `frozenSection` /
每段 `overridable` 描述的是**全局作用域**，不是 `?session=` 那个会话的作用域。

**为什么这是致命的**：`complete` 是**按 scope 生效**的（`ScopedLayers.merge` 沿
`scopeChainOf` 的父链合并，最近的作用域最后覆盖）。本机 `liangshen` preset 把
`{complete:true}` 注册在 **preset 的 standing scope** 上，会话通过
`createScope(ctx, agent, { parent: presetKey })` 挂在它下面；**全局作用域根本没有 complete 段**。
于是 `/snapshot?session=<liangshen 会话>` 会报 `frozen:false` 并把改不动的段标成
`overridable:true` ⇒ UI（g-004）允许编辑一个改不动的段 —— 正是本项目最不能出的错。

**修复**（`index.js`）：

| # | 位置 | 内容 |
| --- | --- | --- |
| 1 | 模块级 `export const PROBE_SCOPE = Object.freeze({})` | 本插件**私有**的探针 scope：没有任何 scoped 注册 ⇒ 解析结果与全局装配一致，但它是**只有本模块能持有**的对象 |
| 2 | `agentsService()` / `agentFor(sessionId)` | `ctx.get('agents')`（Service 键 `agents`，`AgentRegistry.get(id) → this.store.get(id)?.agent`，见 `dsh-agent/lib/index.js:594`）可选获取 |
| 3 | `probeTarget(sessionId)` | 有 session 且有活跃 agent ⇒ `{scope: agent, agent, frozenScope:'session'}`；无 session ⇒ `{scope: PROBE_SCOPE, frozenScope:'global'}`；**有 session 但 agent 不活跃** ⇒ 用 `PROBE_SCOPE` 但 `frozenScope:'global'` **且 `frozenScopeReason` 明说**「该会话的 agent 不活跃，本判定描述的是无作用域装配，该会话作用域里注册的 complete 段在这里看不到」 |
| 4 | `probe({scope, agent, resolved})` | `const context = agent === undefined ? { scope } : { agent, scope }`，然后 `ctx.systemPrompt.assemble(context)` —— 与真实回合 `assembleContextFor(agent, signal)` 的 `{agent, scope: agent}` **同形**（差别只在没有 `signal`，见 CONTRACT §7.6） |
| 5 | 响应 | 新增 `frozenScope: "session" \| "global"` 与 `frozenScopeReason: string \| null`；`records` 的 key 改用探针实际使用的 scope 对象 |

**为什么必须新增字段而不是「猜」**：同一个 mount 对 liangshen 会话必须报 `frozen:true`，
对全局视图必须报 `frozen:false`。只给一个 `frozen` 而不说它描述哪个作用域，
调用方无法判断该不该禁用编辑 —— 那还是静默失败。

## 19. D2 — one-shot 用哨兵值匹配 ⇒ 可能污染别的调用者

**缺陷**：`state.oneShot` 的消费条件是 `scopeKeyOf(context) === GLOBAL_SCOPE`，而
`GLOBAL_SCOPE` 是「**所有** scope 为 undefined/null 的装配」共用的哨兵值。
若在探针的窗口内（section text provider 求值期间）其它插件发起一次无作用域
`assemble()`，它会先一步消费掉 one-shot，于是**别人的提示词里被追加了
`__dsh-prompt-setting-probe__`**，同时我们的探针也拿不到观察结果。

**修复**：把匹配键从「作用域值/哨兵」换成**精确的 context 对象同一性**：

```js
state.pendingProbe = { context, resolved };        // context = 本插件自己构造并传给 assemble() 的那个对象
// 消费条件（仍在任何 await 之前同步完成）：
if (state.pendingProbe !== null && context === state.pendingProbe.context) { ... }
```

**为什么不是主管建议的 `{scope, resolved}` + scope 对象同一性**（这是我对建议的一处**收紧**，
理由经实验证伪）：`assemble()` 把调用者传进来的 `context` **原样**交给 waterfall
（`lib/index.js:355`），所以 context 对象的同一性天然可用。而 **scope 对象在同一会话里不是唯一的**：
真实回合传的正是 `{agent, scope: agent}`，`scope` 就是那个 agent 对象本身 ⇒ 探针进行中真实发生的
同一会话回合会命中 `scope === agent` 并消费掉探针配置，**把探针段注入真实回合的提示词**。
负向对照 NC-6 实测复现了这一点（见 §20）。context 对象是**每次调用新建**的，只有本插件能持有，
因此「任何其它调用者都不可能命中」这一目标由它达成，而不是由 scope 达成。

注意监听器的**同步消费语义未变**：`assembleHandler` 在第一个 `await` 之前就完成
observation 记录与 `pendingProbe` 消费，所以探针自身不存在可交错的窗口。

## 20. 复核后的自测证据（工作树内执行）

```
evidence: suite=overrides passed=27 failed=0 skipped=0 exit=0 ms=119 diff=4f/+496/-56 commit=fdb12a5
evidence: suite=store passed=10 failed=0 skipped=0 exit=0 ms=115 diff=4f/+496/-56 commit=fdb12a5
evidence: suite=route passed=34 failed=0 skipped=0 exit=0 ms=178 diff=4f/+496/-56 commit=fdb12a5
evidence: suite=host passed=19 failed=0 skipped=0 exit=0 ms=130 diff=4f/+496/-56 commit=fdb12a5
evidence: suite=client passed=13 failed=0 skipped=0 exit=0 ms=172 diff=0f/+0/-0 commit=fdb12a5
evidence: suite=integration passed=10 failed=0 skipped=0 exit=0 ms=216 diff=4f/+496/-56 commit=fdb12a5
evidence: suite=all passed=113 failed=0 skipped=0 exit=0 ms=416 diff=4f/+496/-56 commit=fdb12a5
evidence: suite=node-check passed=17 failed=0 skipped=0 exit=0 ms=520 diff=0f/+0/-0 commit=fdb12a5
evidence: suite=npm-pack passed=10 failed=0 skipped=0 exit=0 ms=900 diff=0f/+0/-0 commit=fdb12a5
```

`diff=4f/+496/-56` 是**本轮代码/契约/测试改动**相对上一轮提交 `689f754` 的
`git diff --cached --shortstat`（`index.js` / `CONTRACT.md` / `test/route.test.mjs` /
`test/integration.test.mjs` 四个文件）；`NOTES.md` 本身记录在紧随其后的文档提交里，
不计入该数字。`commit=fdb12a5` 即该提交。
集成套件仍是 **`pass 10 / skipped 0`**（真包真 Cordis 上下文）。

## 21. 复核后新增的回归测试与负向对照

新增 6 项路由测试 + 4 项集成测试：

| 测试 | 断言 |
| --- | --- |
| `D1: a complete section registered in the SESSION scope freezes that session, not the global view` | 假 Host 建模 scope 父链：preset scope 注册 `complete:true`，agent scope 挂其下 ⇒ `?session=` 快照 `frozenScope:"session"` / `frozen:true` / `frozenSection:"preset:locked"` / 该会话段全部 `overridable:false` / `base` 含 scoped 段；**同一 mount 无 session 快照** `frozenScope:"global"` / `frozen:false` / `overridable:true` |
| `D1: a session whose agent is not active says so…` | `frozenScope:"global"` + `frozenScopeReason` 匹配 `/no active agent/` 与 `/would not be visible here/` |
| `D1: a profile with no agents service also says so` | `frozenScopeReason` 匹配 `/agents service is not available/` |
| `D2a: a concurrent UNSCOPED assembly cannot steal the probe config` | 探针窗口内并发 `assemble()` ⇒ 其结果**不含** `__dsh-prompt-setting-probe__`，且探针自身观察仍正确 |
| `D2b: a concurrent turn for the SAME agent cannot steal the session probe config` | 并发 `assemble({agent, scope: agent})`（**同一个 scope 对象、新的 context 对象**）⇒ 其结果不含探针段 |
| `D2c: the probe consumes exactly one config, and only for its own context` | 快照之后 `assemble()` 与 `assemble({})` 都拿不到探针配置 |
| `integration D1: a complete section in a PRESET scope freezes its sessions, but not the global view` | **真包**：`createScope(ctx, presetKey)` 注册 `complete:true`，`createScope(ctx, agent, {parent: presetKey})` 挂其下 ⇒ 真 `ScopedLayers` 父链下 `?session=` 报 `frozen:true`，无 session 报 `frozen:false` |
| `integration D1: an inactive session reports frozenScope "global" with a reason` | 真包 + 空 `agents` 服务 |
| `integration D2: a concurrent unscoped assembly during a snapshot is never handed the probe section` | **真包**：包装真 `systemPrompt.assemble` 制造并发窗口 |
| `integration: PROBE_SCOPE resolves exactly the unscoped view…` | `assemble({scope: PROBE_SCOPE})` 与 `assemble()` 的段名与文本逐项一致 ⇒ `base` 视图语义未被破坏 |

**负向对照（逐条单独改坏 → 跑全量 113 项 → 立即还原，`diff` 确认逐字节回滚）**：

| # | 改坏点 | 结果 | 变红用例 |
| --- | --- | --- | --- |
| NC-5 | `probeTarget()` 恒返回全局目标（即**修复前的 D1 行为**：探针永远只看无作用域装配） | `fail 6` | `D1: a complete section registered in the SESSION scope…`、`D1: a session whose agent is not active…`、`D1: a profile with no agents service…`、`integration D1: a complete section in a PRESET scope…`、`integration D1: an inactive session…`、`D2b`（其 `frozenScope:"session"` 断言） |
| NC-6 | 消费条件换成 `scopeKeyOf(context) === scopeKeyOf(pendingProbe.context)`（即主管建议的 scope 对象匹配） | `fail 1` | **仅** `D2b` —— 实测报错正是「真实回合的 sections 里多了 `__dsh-prompt-setting-probe__`」 |
| NC-7 | **两处同时回退到复核前的行为**（探针恒全局 + 消费条件退化为「存在即消费」） | `fail 8` | D1×3、D2a、D2b、integration D1×2、integration D2 ⇒ 证明这 8 项新测试**确实能抓住复核前的那两个缺陷** |

NC-6 只有 1 项变红是**预期且关键**的：它说明「按 scope 匹配」只会在**真实回合共用同一 agent
对象**这一条路径上出事，而 D2b 精确覆盖了这条路径。这也解释了为什么我采用 context 对象
同一性而非 scope 对象同一性。

## 22. 复核后仍未验证项（更新）

1. ~~快照作用域~~ ⇒ 已修，并且**在真 `ScopedLayers` 父链下实测**（`integration D1`）。
   仍未验证的是**真机**上 liangshen 会话的 `?session=` 快照是否为 `frozen:true` —— 需要
   `dsh web` 重启 + 带 cookie 的页面请求，属集成检查点。
2. **`ctx.agents.get(sessionId)` 在真机上的活跃判定**：依据 `dsh-agent` 源码
   （`AgentRegistry.get` → `store.get(id)?.agent`）与真 Cordis 上下文里的假 `agents` 服务断言，
   但**没有**在真机对一个真实会话调用过。若真机上它恒返回 `undefined`，
   行为是 `frozenScope:"global"` + `frozenScopeReason`（安全侧失败，不会把冻结段标成可编辑）。
   **这正是集成检查点要确认的第一件事**：`?session=<当前会话>` 的响应里
   `frozenScope` 应为 `"session"`。
3. 其余未验证项（E5 禁用后行为、真实回合里工作区覆盖生效、挂载后新建工作区、
   `rendered` 与真实回合逐字节相等、客户端 UI）同 §15，未变。
4. **新增**：探针 context 不含 `signal`（CONTRACT §7.6）。若某 section/variable provider
   依赖 `context.signal`，快照与真实回合会不同；现有 shipped 包无一读取它。

---

# NOTES 阶段一 B · 真机验收后修订（第四个提交轮）

宿主重启、新代码已加载后，真机 `/prompt-setting/snapshot` 的实测响应暴露两个缺陷。
两处均已修复，测试从 113 项增至 125 项且全绿（集成套件 `pass 12 / skipped 0`）。

## 23. 真机原始观测（节选，长文本已删）

```
mounted: true, frozenScope: "global", frozenScopeReason: null
frozen: true
frozenReason: "the assembled section list differs from the registered sections for a probe-only append"
base.sections:      10 段（harness:identity … deployment:persona-suffix）
effective.sections: 11 段 = 上面 10 段 + dsh-expression:companion（index 10）
每个 effective 段： applied:false, overridable:false, reason:<同上>
rendered: "...powered by the undefined model. ... working directory is undefined."
layers: user{enabled:true} / workspace{enabled:false, reason:"no ?session= ..."}
```

两个事实：**全局作用域没有任何 complete 段**（我们全量扫描过 shipped 包，本机也没有），
却报 `frozen:true` 且把每一段标成不可覆盖；`rendered` 里出现了裸 `undefined`。

## 24. F1【blocker】段数比较把「别的插件加段」误判成冻结

**根因**：`detectFrozen` 除「探针段是否幸存」外，还有一条
`probe.length !== registered.length + 1 ⇒ frozen` 的分支。这条分支的隐含假设是
「waterfall 期间段数只会因我们那次 append 而变化」，但**别的插件会在自己的
`system-prompt/assemble` 监听器里增删段**。真机上 `dsh-expression` 追加了
`dsh-expression:companion`：`registered=10`，探针那次结果 = 10 + 探针段 + companion = 12 ≠ 11
⇒ 误判「sections 被整体替换」⇒ `frozen:true` ⇒ `buildEffective` 把**每一段**标成
`overridable:false` ⇒ g-004 的 UI 会禁用全部编辑，用户拿到一个什么都改不了的面板。

**修复**（`core/overrides.js` `detectFrozen`）——判据换成「**我们自己的改动是否幸存**」：

| 观察 | 结论 |
| --- | --- |
| 探针段**存在** | `frozen:false`。别人增删段与我们无关，**不再做任何段数比较** |
| 探针段**消失**且结果恰好 1 段 | `frozen:true` + `frozenSection` = 那一段（scope 被唯一的 complete 段整体替换） |
| 探针段**消失**且结果不是 1 段 | `frozen:true`，reason 写「我们的追加在后处理阶段被移除」，**不谎称是 complete** |
| 探针段名被真实段占用（病态） | 探针不可用，回退到两次观测互比 |

同时**删掉**了原第三条信号（「我们的覆盖被丢弃」作为 frozen 依据）。它同样是
false-positive 源：若第三方监听器注册在我们**之前**，它会变换我们返回的结果，
于是 `attempt.sections` 与 `after` 天然不同 —— 在「用户确实配了覆盖」时又会误报冻结。
现在 `frozen` **只由探针段幸存与否决定**；「某个覆盖没生效」这件事由
`effective[].applied` + `reason` 逐段如实报告，不需要也不应该升级成整段冻结。

**`overridable` 不再被启发式污染**：`frozen:false` 时，未被覆盖的段一律
`overridable:true`（真机 `dsh-expression:companion` 这段也是 `true` —— 我们的覆盖施加在
下游结果之上，确实能 replace/hide 它）。

**新增 `effective[].origin`**（`core/overrides.js` `buildEffective`），让 UI 能把
「别的插件在后处理加的段」如实呈现，而不是当成我们的覆盖或异常：

| 值 | 含义 |
| --- | --- |
| `registered` | 该名字在 waterfall 前的注册段里 |
| `appended` | 本插件自己的 `append` 覆盖引入的 |
| `downstream-added` | 两者都不是：它在 waterfall 之后进入结果，由别的监听器贡献（真机的 `dsh-expression:companion` 即此类） |
| `unmatched-override` | 覆盖的目标既不在注册段里、也不在结果里 |

顺带修掉一处同源的不如实：某覆盖的目标**原本注册过**、但在结果里被下游删掉时，
原来会显示跳过信息「no section named X is registered」（不准确），现在显示
「the section was removed from the assembled result」。

## 25. F2【major】`rendered` 把缺值变量渲染成裸 `undefined`

**根因**：`interpolate` 判「变量可用」只查了 `Object.hasOwn(variables, name)`。
而 `assembly.variables` **可以**带着 `undefined` 值 —— shipped 渲染器自己的文档就写了
「provider 可返回 `undefined`，但渲染引用它的段会失败」，而全局探针的 context 没有 agent，
agent 侧的 provider 因此返回 `undefined`。于是 `String(undefined)` 把 `undefined` 写进了
「全文」，等于给用户看一段**从未存在过的提示词**（g-004 的全文视图判据建立在这个字段上）。

**修复**（`core/overrides.js` `renderSections` / `interpolate`）：

- 值缺失（键不存在，或值为 `undefined`/`null`）时**保留字面量 `{{name}}`**，绝不输出裸 `undefined`；
- 返回结构从 `string` 改为 `{text, resolved, unresolved}`，快照据此新增
  `renderedResolved: boolean` 与 `unresolvedVariables: string[]`（排序去重）；
- 完整但畸形的组（如 `{{Upper}}`）也算未解析（shipped 渲染器对它会抛错）；
  孤立的 `{{`（无闭合组）按 prose 处理、不算未解析 —— 与 shipped 渲染器的判断一致；
- `false` / `0` 是**可用值**，不当作缺失（`{{n}}` + `{n:0}` → `"0"`）。

**实测回答了复核提出的问题**：会话作用域探针（`?session=<活跃会话>`）**能**解析
agent 侧变量 —— 因为我们传的正是 `{agent, scope: agent}`，provider 拿得到 `context.agent`。
`integration F2` 用「只在 `context.agent` 存在时才返回值的 provider」验证：带 session 时
`renderedResolved:true` 且渲染出真实值；不带 session 时 `renderedResolved:false` +
`unresolvedVariables:["model"]`，输出里没有任何 `undefined`。

## 26. 修复后的自测证据（工作树内执行）

`diff=6f/+545/-170` 是本轮代码/契约/测试改动相对提交 `ae7c359` 的
`git diff --cached --shortstat`（`CONTRACT.md` / `core/overrides.js` / `index.js` /
`test/{overrides,route,integration}.test.mjs`）；`NOTES.md` 本身记录在紧随其后的文档提交里。
`commit=1f9c9e2` 即该提交。

```
evidence: suite=overrides passed=32 failed=0 skipped=0 exit=0 ms=178 diff=6f/+545/-170 commit=1f9c9e2
evidence: suite=store passed=10 failed=0 skipped=0 exit=0 ms=115 diff=6f/+545/-170 commit=1f9c9e2
evidence: suite=route passed=39 failed=0 skipped=0 exit=0 ms=210 diff=6f/+545/-170 commit=1f9c9e2
evidence: suite=host passed=19 failed=0 skipped=0 exit=0 ms=130 diff=6f/+545/-170 commit=1f9c9e2
evidence: suite=client passed=13 failed=0 skipped=0 exit=0 ms=172 diff=0f/+0/-0 commit=1f9c9e2
evidence: suite=integration passed=12 failed=0 skipped=0 exit=0 ms=240 diff=6f/+545/-170 commit=1f9c9e2
evidence: suite=all passed=125 failed=0 skipped=0 exit=0 ms=392 diff=6f/+545/-170 commit=1f9c9e2
```

## 27. 本轮新增的回归测试与负向对照

| 测试 | 断言 |
| --- | --- |
| `detectFrozen: the F1 regression — a surviving probe plus ANOTHER plugin section is NOT a freeze` | 内核层：探针幸存 + 第三方段 ⇒ `frozen:false` |
| `detectFrozen: a surviving probe alongside sections REMOVED by another plugin is also not a freeze` | 别人删段也不冻结 |
| `detectFrozen: a probe removed without a single-section collapse does not claim complete` | 探针消失但结果非单段 ⇒ reason 不提 complete |
| `buildEffective: F1 — a section another plugin added after the waterfall is marked, not blamed on us` | `origin:"downstream-added"`、`overridable:true`、`reason:null` |
| `buildEffective: an override whose registered target was removed downstream says so` | 目标被下游删掉时给「removed from the assembled result」 |
| `F1: a third-party listener that appends a section is NOT read as a freeze` | 路由层：注册在我们**之后**的第三方监听器 ⇒ `frozen:false`、5 段全部 `overridable:true`、companion `origin:"downstream-added"` |
| `F1: a third-party listener that also removes a section is still not a freeze` | 路由层：第三方删段 |
| `F1: the real complete collapse is still reported after the survival-only rule` | **确保修复没把真冻结一起放过** |
| `integration F1: a real third-party assemble listener that appends a section does not freeze the scope` | 真包 + 真 Cordis：第三方注册在我们**之前**（最严苛顺序）⇒ 不冻结、未覆盖段全 `overridable:true`；同文件再挂一个**真 complete 段**的场景 ⇒ 仍 `frozen:true` 且 `frozenSection` 正确 |
| `F2: unresolved variables are reported instead of rendered as "undefined"` | 路由层：`{{model}}`/`{{cwd}}` 为 `undefined` ⇒ 输出无 `undefined`、`renderedResolved:false`、`unresolvedVariables:["cwd","model"]` |
| `F2: variables a provider did resolve render normally and are not reported` | 正常值 ⇒ `renderedResolved:true`、空数组 |
| `F2: an undefined or missing variable is never rendered as a bare "undefined"` | 内核层：`undefined`/`null`/缺失/畸形，以及 `0`/`false` 是可用值 |
| `integration F2: a session-scope probe resolves agent-dependent variables; the global probe cannot` | 真包：带 session 解析成功，无 session 报未解析 |

**负向对照（逐条单独改坏 → 跑全量 125 项 → 立即还原，`diff` 确认逐字节回滚）**：

| # | 改坏点 | 结果 | 变红用例 |
| --- | --- | --- | --- |
| NC-F1 | `detectFrozen` 主信号换回段数比较（`survived && probe.length === registered.length + 1`） | `fail 5` | `detectFrozen: the F1 regression — …`、`detectFrozen: a surviving probe alongside sections REMOVED …`、`F1: a third-party listener that appends a section …`、`F1: a third-party listener that also removes a section …`、`integration F1: a real third-party assemble listener …` |
| NC-F2 | `interpolate` 改回「只要键存在就用它的值」（`value === undefined && !Object.hasOwn(...)`） | `fail 3` | `F2: an undefined or missing variable is never rendered as a bare "undefined"`、`F2: unresolved variables are reported instead of rendered as "undefined"`、`integration F2: a session-scope probe resolves agent-dependent variables …` |

NC-F1 的 5 项变红里，两项在**内核层**、两项在**路由层**、一项在**真包集成层** ——
也就是说复核报出的真机现象在离线测试里**可复现、可回归**，不需要再靠真机才能发现。

## 28. 本轮仍未验证项（更新）

1. **真机复跑**：本轮修复的判据是「真机上 liangshen/普通会话的 `?session=` 快照」
   与「无 session 快照」应分别为 `frozen:true` / `frozen:false`，且 `dsh-expression:companion`
   落在 `origin:"downstream-added"`、`overridable:true`。已用真包真 Cordis 复现同一形状，
   但**没有**再跑一次真机（需重启 + 带 cookie 请求，属集成检查点）。
2. **真机 `unresolvedVariables` 的实际内容**：真机是否除 `model`/`cwd` 之外还有别的未解析变量、
   以及 `?session=` 时是否**全部**解析成功 —— 需真机带 session 请求一次即可读出。
3. 其余未验证项同 §15 / §22（E5 禁用后行为、真实回合里工作区覆盖生效、渲染与真实回合的
   逐字节相等、客户端 UI）。
4. **新增**：`unresolvedVariables` 无法区分「变量根本不存在」与「provider 返回了 `undefined`」
   （装配结果里只有一个值）。两者对读者的含义相同，故合并报告；已在 CONTRACT §7.7 写明。

---

# 阶段一 C：客户端设置页（g-004）

目标 `g-004`，attempt `att-001`，基线 `1d7d937`（集成分支 `v0.1.0-test`），
任务类型 **rewrite**。本节只记录本阶段**新增**的决策与证据；§1–§28 仍是 g-002/g-003
的历史记录，未改动一字。

## 29. 本轮交付面：只动 `client.js`（+ 本节）

| 文件 | 变化 |
| --- | --- |
| `client.js` | **整篇重写**：阶段一 A 的占位页 → Prompt 管理器（状态条 / 会话选择器 / 分段视图 / 全文视图 / 编辑面板 / 覆盖管理） |
| `test/client.test.mjs` | 测试基座升级：`node:vm` 里新增「递归展开函数组件」的迷你渲染器 + fetch 路由桩，34 个用例 |
| `NOTES.md` | 本节 |

宿主半（`index.js`、`core/**`）、`CONTRACT.md`、`package.json`、`cordis.patch.yml`
**一字未动**（`git diff --stat` 可验）。契约缺口未发现，故没有 `blocked`。

## 30. 契约字段消费清单（Revision 3，逐条对应）

| 字段 | 页面消费方式 |
| --- | --- |
| `mounted` | 状态条 tag（已挂载 / 未挂载 / 未知），未挂载时给警示条 |
| `frozen` / `frozenSection` / `frozenReason` | `frozenScope:"session"` 或「全局视图」时按事实呈现；警示条带 `frozenReason` 原文 |
| `frozenScope` / `frozenScopeReason` | **三态**呈现，见 §31 |
| `base.sections[]` | 全文视图的 `base ↔ effective` 对比左值 |
| `effective.sections[]` | 分段视图的每一行；`index` / `applied` / `overridable` / `reason` / `overrideLayer` / `action` / `origin` 全部可见 |
| `origin` 四值 | 各自一个 tag + 文案：`registered` 注册段、`appended` 本插件 append、`downstream-added` **其它插件加入**（附「不是覆盖也不是异常」的说明，且仍 `overridable`）、`unmatched-override` 无匹配覆盖 |
| `rendered` | 全文视图等宽文本框（复制按钮），默认视图直接用服务端 `rendered`，不自行拼接 |
| `renderedResolved` / `unresolvedVariables` | `false` 时顶部警示卡：标题 + 「未解析：<列表>」+ 说明「不要据此判断真实 prompt」，`data-unresolved-variables` 供机器读 |
| `layers.user` / `layers.workspace` | 状态条逐层一行：`enabled` / `path` / `reason`；工作区层 disabled 时编辑面板也据此禁用「保存到工作区级」 |
| `experiments` | 不呈现（只读诊断，非页面判据） |
| 4xx `code` | 20 条 code 全有 zh/en 文案（见 §33），页面同时给出**文案 + 原始 code + 宿主 message** |

## 31. `frozenScope` 三态：为什么必须区分，以及怎么落地

`frozenState(snapshot, sessionSelected)` 是唯一判定点，返回
`{kind, scope, certain, frozen}`：

| 响应 | kind | 文案 | 编辑 |
| --- | --- | --- | --- |
| `frozenScope:"session"` + `frozen:false` | `unfrozen` | 「本会话未冻结」 | 允许 |
| `frozenScope:"session"` + `frozen:true` | `frozen` | 「本会话已冻结」+ reason | **禁用** |
| `frozenScope:"global"` **且选了会话** | `unknown` | 「**本会话冻结状态未知**」+ `frozenScopeReason` | **允许但强警示**（编辑器内 `data-warning="edit-uncertain"`） |
| `frozenScope:"global"` 且未选会话 | `unfrozen`/`frozen` | 「全局装配未冻结 / 已冻结」 | 依全局事实 |

两处刻意的选择：

1. **unknown ≠ 未冻结**：unknown 分支绝不渲染「本会话未冻结」文案；全局 `frozen:true`
   时另起一行写「全局装配已冻结」（作用域写明是全局），不与本会话结论混为一谈。
2. **unknown 时不禁用编辑、但必须警示**：契约明确「本会话自己作用域内的 complete 段不可见」，
   我们无法知道编辑是否生效；静默禁用会掩盖「换会话就能改」的事实，静默放行正是 §2.4 要防的
   失败模式。故取「警示 + 允许」，且有测试锁死这个区别（NC1 见 §35）。

## 32. 会话选择器：从 props 取 root 级 hook，缺失即降级

- `typeof props.useSessions === 'function'` ⇒ `mode:"sessions"`：
  一次 `useSessions(selector)`，selector 返回**一个字符串**（`currentId` + 每会话
  `id/title/cwd/running`，分隔符为控制字符），因此 hook 的相等性检查看到的是稳定值，
  且对「快照未就绪」（`state` 为 `undefined`）不会抛。
  默认选中项照抄产品写法：`retainedBy.mainView > 0` 的那个会话；下拉另含「全局」项。
- `typeof !== 'function'`（或 hook 调用抛错）⇒ `mode:"manual"`：手输 session id + 「应用」+
  「全局」，并在页面上明写 `sessionLimit` 文案（**明示该限制**），`data-session-mode="manual"`。
- **不从 URL 取会话 id**：shell 无会话路由（g-004 侦察卡片已证），代码里没有
  `location` / `URLSearchParams` / `history` 的任何引用。
- 选中会话 ⇒ `/prompt-setting/snapshot?session=` 与覆盖读写都带该 session；「全局」⇒ 无参。

`useSessions` 是本次唯一「我们无法完全控制的 hook 调用」：`typeof` 分支在同一次挂载内稳定，
调用点包在 try/catch 里，抛错即降级为 manual 并在页面上报原因（不让异常穿透渲染）。
页面树另外整体包在原有 `try/catch → renderFailureCard` 里，`data-render-state="error"` 仍是
最后一道「不白屏」防线。

## 33. 4xx → 可读文案：单一来源表

**（g-066 更新）** 文案真源已迁到 `locale/zh.json` / `locale/en.json`：51 条 `code → [zh, en]` 现在
就是两份 JSON 里的 `error.<code>` 键（与 513 条主词典同处一份文件、同一次生成），`ERROR_TEXT` 表与
注入循环已删除。全包只有这一份人工词典，因此**不可能出现某个 code 只有 zh 没有 en**，也不可能出现
「只显示原始 code」：消费端走 `errorText(t, err)` → `t('error.' + code)`，而查找未命中（宿主 locale
的兜底是**回显 key 本身**）时回退到本地化的 `errUnknown`，原始 code 仍经 banner 的 `data-error-code`
/ `errCode` 行如实呈现。详见 §147 与 `CONTRACT.md` §22。

覆盖 20 条：契约 §4.4 的 18 条 + `not-found`、`duplicate-name`。
未知 code 也不会裸奔：退回通用文案 + `errCode` 标签 + 宿主 message。

## 34. 可选实现取舍（与 directive 清单的差异，均有理由）

| directive 提到 | 落地 | 理由 |
| --- | --- | --- |
| `SegmentedTabs` | primitives 分支用官方件；fallback 分支自绘（**g-063 第三轮起已豁免官方件：tab 一律自绘**，见 §4.2） | fallback 分支必须能在**无 primitives**时工作，且真机判据靠 `data-*`；自绘件把 `data-tab-key/-value` 留在真实 DOM 上，测试与真机都能读 |
| `CodeBlock` | 未用，改用自绘等宽 `pre` | 全文视图需要**搜索命中高亮**（往文本里插 `mark` 片段），`CodeBlock` 逐字渲染源码、无法注入 span；引它只会多一层 shiki 依赖而拿不到判据 |
| `Modal` | 未用，编辑面板内联在页面中 | 减少 portal/焦点管理面；真机截图同样可见「编辑态」 |
| `SearchBlock` | 未用 | 它是「工具搜索结果卡片」形状，与「在最终文本里检索」不是一回事 |
| primitives 复用 | `Button` / `Input` / `Tag` + `writeClipboard`（**`SegmentedTabs` 自 g-063 第三轮起不再复用**，见 §4.2） | 沿用 g-002 的双分支探针与 `data-renderer` 标记，两条分支都保留 |

其余实现细节：文本域/原生下拉无对应 primitive，直接手绘（`--dsw-alias-*` token，深浅色可读）；
`append` 的 `order` 只在 action=`append` 时出现在请求体里（`replace`/`hide` 不带，见 §31 测试）；
全文视图超过 3000 行会截断并明写「仅显示前 N 行」（搜索计数按**显示出来的**文本算，避免
「有 N 处命中却一个高亮都看不到」）。

## 35. 自测证据（工作树内执行）

```
evidence: suite=client passed=34 failed=0 exit=0 ms=1072 diff=2f/+2926/-341 commit=626327c
evidence: suite=all passed=146 failed=0 exit=0 ms=1314 diff=2f/+2926/-341 commit=626327c
```

`ms` 取 `node --test` 自报的 `duration_ms`（含 vm 加载与 34 个用例）；`diff` 是代码提交
`626327c` 相对基线 `1d7d937` 的 `git diff --cached --shortstat`（`client.js` +
`test/client.test.mjs`）；本节 `NOTES.md` 记录在紧随其后的文档提交里。

| suite | 命令 | 结果 |
| --- | --- | --- |
| client | `node --test test/client.test.mjs` | 34 passed / 0 failed |
| all | `node --test` | 146 passed / 0 failed |
| syntax | `node --check client.js` | exit 0 |
| pack | `npm_config_cache=/tmp/npm-cache-probe npm pack --dry-run` | `total files: 10`，无 `test/` |

覆盖的断言族（34 项）：注册契约与 zh/en 键集一致；20 条错误码双语文案非空且互不相同；
两条渲染分支；请求全在 `/prompt-setting/*` 前缀内（无越界请求）；4xx 文案映射（抽样 5 条，
含 409/413/503）；宿主不可达；空装配；会话选择器默认当前视图会话 + URL 带 session；
切「全局」后去掉 session；`useSessions` 缺失降级并明示 + 手输 id 生效；
`useSessions` 抛错不致白屏；`frozenScope` 三态（含 unknown ≠ 未冻结）；不可覆盖段禁用 + reason；
`origin` 四值标注（downstream-added 不当作覆盖/异常）；分段视图三种筛选；全文搜索高亮与计数；
按来源筛全文（重组预览并标注）；`renderedResolved:false` 警示与变量列表；base↔effective 差异标记；
`replace` 不带 order + 「下一轮生效」；`append` 带目标下标 + 非法下标本地拒绝（不发给宿主）；
工作区层无 session 时本地拒绝；保存后从变化过的快照重读；覆盖列表与单条撤销；
locale seat 四种退化形状仍渲染；`t` 抛错时渲染失败卡（不白屏）；`npm pack` 清单。

**负向对照**（逐条单独改坏 → 重跑 client 套件 → 立刻按备份还原；下表为最终源码上的复跑结果）：

| # | 改坏点 | 变红用例 |
| --- | --- | --- |
| NC1 | 删掉 `frozenState` 的「global + 选了会话 ⇒ unknown」分支 | `frozenScope "global" with a session is "unknown", never "not frozen"` |
| NC2 | `renderedResolved:false` 的警示卡恒不渲染 | `renderedResolved false marks the text as partial and lists the variables` |
| NC3 | `errorText` 直接返回原始 code（不做文案映射） | 4xx 映射用例 + 工作区层本地拒绝用例 |
| NC4 | `savedNotice` 文案去掉「下一轮生效」 | `replace saves without an order and promises the next turn` |

## 36. 本轮未验证项（诚实清单，交给主管在集成检查点裁决）

1. **真机目视**：设置页是否出现新 UI、`data-renderer` 实际是哪个分支、语言切换是否即时生效、
   编辑态截图，以及「保存覆盖 → 新回合装配已改变」的端到端证据 —— 均属集成检查点（需重启
   `dsh web` 或带 cookie 请求），本轮**没有**做，也未安装进 profile。
2. **primitives 分支的交互**：离线测试的点击链路跑在 fallback 分支（primitives 用桩件），
   官方 `SegmentedTabs` 的真实键盘/布局行为未在浏览器里核过。（**g-063 第三轮起该件已不再使用**：
   tab 两分支都自绘，见 §4.2；本条剩下的只有其它官方原子。）
3. **`useSessions` 的真实形状**：本 profile 是否启用了 `dsh-client-ui-session`（决定真机是
   sessions 还是 manual 分支）需真机确认；selector 的相等/重渲染语义仍是照抄产品用法。
4. **`renderedResolved` 在带 session 时的真实解析率**（CONTRACT §2.3 的预期未在真机复核）。
5. **截断阈值 3000 行**：真机 rendered 长度未测；纯属防御性上限，不影响判据。

## 37. 本轮明确**没有**做的事

- 没有安装进 profile、没有调用 `plugin_manager`、没有重启 `dsh web`；
- 没有改宿主半（`index.js` / `core/**`）与 `CONTRACT.md`；
- 没有改 DSH 安装包、没有手工编辑 `~/.dsh/profiles/web/**`；
- **没有写 `.dsh-graph/**`**，也没有写 `~/.dsh/prompt-setting/overrides.json`
  （测试全程用内存 fetch 桩，唯一的「写」是断言请求体，落盘路径从未被触碰）；
- 没有新增运行时依赖或构建步骤（`dependencies` 仍为空，仍是零构建手写 CJS）；
- 没有做阶段二能力（历史 diff、恢复默认、导出导入）。

---

# 阶段一 C · 复核修复（g-004 第二轮）

真机使用暴露一个 UX 缺陷，主管把卡片放回执行 lane；本节记录缺陷、修复、证据与负向对照。
基线仍 `1d7d937`，本轮提交 `1b642d9`（代码）+ 紧随其后的文档提交。

## 38. 缺陷：UI 允许保存一条「永远不会生效」的覆盖

**现象（真机原始证据）**：编辑面板里对**已注册**段名 `plan:policy` 选 `append` → 接口返回
200，`~/.dsh/prompt-setting/overrides.json` 被正确写入，但下一回合的 system prompt 毫无变化。

**根因（宿主语义，`core/overrides.js:applyOverrides`，只读核对）**：

| 情况 | 宿主行为 | reason |
| --- | --- | --- |
| `append` 落到**已存在**（瀑布前已在）的段名 | 跳过，什么都不改 | `name-already-present`（两段不可同名） |
| `replace` / `hide` 落到**不存在**的段名 | 跳过，什么都不改 | `section-not-present` |
| `append` 落到新名 | 生效 | — |

宿主侧 `frozen` / `overridable` / `reason` 这一整套就是为了不让「以为改了、其实没改」发生；
而**客户端恰好在「保存」这个动作上把它放了回来**：保存看起来成功，界面既不阻止也不警示，
事后只能靠用户自己去读某一行 `reason`。**这是客户端的责任，不是宿主的** —— 两段不可同名是
上游约束，宿主跳过是正确行为，已按主管要求**没有**去改宿主半。

## 39. 修复：保存前用当前快照判定「这条覆盖能不能生效」

新增三个纯函数（`client.js`）：

| 函数 | 作用 |
| --- | --- |
| `incomingNames(snapshot)` | 真实回合的瀑布里**已经存在**的段名集合 |
| `overrideFeasibility(name, action, incoming)` | `⇒ {blocked, code}`：append 命中已有名 ⇒ `name-already-present`；replace/hide 命中未注册名 ⇒ `section-not-present`；空段名 ⇒ `missing-name` |
| `blockText` / `ineffectiveCause` | 可执行的本地化指引；以及「这条覆盖为什么没生效」的可证明原因 |

`incomingNames` 的取值口径（与主管指令的一处**有意差异**，必须说明）：

- **计入**：`base.sections[].name`（已注册）；`effective` 中 `origin:"downstream-added"` 的段名
  （其它插件在我们的监听器**之前**加进去的，瀑布里确实存在）；
- **不计入**：`origin:"appended"` 的段名 —— 那是我方 `append` 覆盖自己造出来的段，
  覆盖列表按 `name` upsert，重存同一条 append 仍然生效；若把它算作「已存在」，用户就**再也
  改不了自己已有的 append 覆盖**（真机上就是这种条目）。主管指令写的是「base 或 effective 的
  名字集合」，按字面实现会引入这个新回归，故按语义取「瀑布前已存在」这一更准的集合；
  被主管点名的两种来源（只在 `base`、只在 `effective`）**都有专门的测试**覆盖。
- **防御**：`effective` 中「有渲染结果（`index !== null`）且没有任何覆盖指向它
  （`overrideLayer === null && action === null`）」的条目也计入，兜住 `origin` 缺失/未知的情况。

界面落地（**在点击保存之前**生效，不是等接口回来才说）：

1. 编辑面板新增**段名输入**（`data-role="name"`）——它同时让「append 一个全新段」第一次成为
   可能（此前段名由所选行固定，用户根本无法新建段）；校验随输入**即时**重算。
2. 校验不通过 ⇒ 红色卡 `data-warning="override-blocked"` + `data-block-code="<code>"`：
   标题「此覆盖不会生效，已阻止保存」+ 可执行指引（改用 replace / 改成未注册的新名 /
   改用 append 新建）+ 原始 code。
3. 保存按钮 `disabled`；`save()` 内**重复同一道校验**，程序化点击也发不出请求（防御纵深，
   测试里就是直接调 `onClick` 验证「零写入请求」）。
4. 「覆盖管理」按 `effective` 标注每条覆盖的真实结果：`data-override-applied="true|false|unknown"`
   + 未生效条目显示 `data-override-reason`（客户端能证明时给出**真实原因**，并把宿主
   `reason` 作为详情行附上，因为宿主在这种场景下的 reason 是「文本被下游替换」而不是
   「名字已存在」）+ 修正指引。
5. 分段视图对 `applied === false` 且客户端能证明原因的条目，补一行
   `data-section-ineffective="<code>"`（原因 + 修正指引）。

## 40. 本轮新增测试（34 → 41）与证据

新增 7 项：`append` 命中**只在 base 的名字** ⇒ 阻止 + 零写入；`append` 命中**只在 effective 的
（downstream-added）名字** ⇒ 同样阻止；`replace`/`hide` 命中未注册名（两种动作各测）⇒ 阻止 +
零写入；**空名集合（空装配形状）不崩**且 append 仍可用；空段名 ⇒ `missing-name` 阻止；
分段视图给出可证明的真实原因；覆盖管理显示未生效 + 原因 + 修正指引。
原有 `append` 用例改为先输入**新段名**再保存（顺带覆盖「append 新名 ⇒ 允许且请求体正确」）。

```
evidence: suite=client passed=41 failed=0 exit=0 ms=1471 diff=2f/+410/-35 commit=1b642d9
evidence: suite=all passed=153 failed=0 exit=0 ms=1632 diff=2f/+410/-35 commit=1b642d9
```

`diff` 是本轮修复提交 `1b642d9` 自身的 `git diff --cached --shortstat`（`client.js` +
`test/client.test.mjs`，相对上一提交 `626327c`）；（代码提交 `56e7c67`；本节的最终文字在其后的独立文档提交里。）

`node --check client.js` exit 0；
`npm pack --dry-run` 仍 `total files: 10`（无 `test/`）。

**负向对照（逐条单独改坏 ⇒ 重跑 client 套件 ⇒ 按备份还原）**：

| # | 改坏点 | 变红 |
| --- | --- | --- |
| NC5 | 去掉 append 校验（`overrideFeasibility` 恒不阻止） | 6 项：两处 append 阻止、replace/hide 阻止、空名集合、覆盖管理未生效展示、分段视图原因行 |
| NC6 | 去掉 replace/hide 校验 | 2 项：replace/hide 未注册名阻止、空名集合 |
| NC7 | 覆盖管理不再标注 / 不显示未生效原因 | 1 项：覆盖管理未生效展示 |

## 41. 本轮仍未验证项（增量）

- **真机复核**（主管做）：用一个已存在段名尝试 append，应被 UI 挡住；以及「撤销无效覆盖 →
  改用 replace 重存 → 新回合装配改变」的端到端 —— 仍需重启/带 cookie，本轮未做。
- **`incomingNames` 与真实回合瀑布的等价性**：离线用契约形状验证；真机上若存在
  「`base` 与 `effective` 都看不到、但瀑布里确实存在」的段名（本插件拿不到的场景），
  客户端会漏判成「可以 append」，此时宿主仍会正确跳过（不会写坏数据，只是回到旧行为）。
  这一残余风险已在契约已知限制范围内，未新增宿主探测。

---

# 阶段一 C · 第二轮复核修复（g-004 第三轮）

负责人 verdict 未通过：会话下拉随使用规模退化。本轮提交 `6474215`（代码）+ 紧随其后的文档提交。

## 42. 反馈与原理

> 「查看范围使用下拉会有一个问题，随着用户的深度使用，下拉列表会越来越长。」

会话数是**随时间单调增长**的用户数据（每个会话都在侧边栏里），而原生 `<select>` 一次铺开全部
选项：几十条开始难用，上百条实际不可用，并把 DOM 撑大。凡是「与用户历史规模成正比的控件」
都必须**可搜索 + 有界渲染**，否则功能随使用退化。这一条成立，已按反馈返工。

## 43. 搜索路径：为什么不用 `ctx.sessions.search`

先做了只读侦察（证据为 DSH 安装包内的 d.ts 原文）：

| 候选 | 事实 | 结论 |
| --- | --- | --- |
| `ISessions.search(query, signal)`（`dsh-api-session-controller/lib/types/client/contract/sessions.d.ts:104-112`） | 原文：**"Search the Host's visible message-content index. Results stay request-local; the list snapshot remains the metadata authority."** 返回 `{items: SessionSearchResultItem[], hasMore}`，规模由 `searchResultLimit` 约束 | **不是元数据检索**：它搜的是消息**内容**，不会按标题/路径/id 命中；且需要 `ctx.sessions` 服务注入 + 每次击键一次 Host 往返（`AbortSignal` 取消） |
| `ISessions.list`（同文件 `:45`） | `ObservableSnapshot<SessionListState>`，`ids` 为 Host 顺序、行含 `displayTitle/title/cwd/running/retainedBy`；`service.d.ts:52` 明确它是 "the metadata authority" | **采用**：props 的 `useSessions` 就是这个快照的选择器形态 |
| 会话侧的 root hook 贡献 | `dsh-client-ui-session` 只 `provideRoot({hooks:{sessions,sessionStatus}, keyedHooks:{sessionRetainInfo}})`，**没有** search hook | 没有第二条 props 通道 |

因此：**本地过滤 `list` 快照 + 有界渲染**（正是主管允许的兜底路径）。这样也不需要新增
`inject`（注入一个本 profile 可能不存在的服务会让整个设置页有加载失败风险），
与「`useSessions` 缺失即降级」的既有防御一致。

## 44. 新交互

| 元素 | 行为 | 机器可读标记 |
| --- | --- | --- |
| 「全局」置顶项 | 永远可见、不参与过滤；选中即无参快照 | `data-action="session-pinned"` `data-pinned="global"` `data-pinned-active` |
| 「当前视图会话」置顶项 | 同上；取 `retainedBy.mainView > 0`，标签带当前值；无当前会话时 disabled | `data-pinned="current"` |
| 当前选择 | 一行可读文案（`当前：<标题>`） | `data-role="session-current"` |
| 搜索框 | 即时过滤 `displayTitle` / `title` / `cwd` / id（大小写不敏感子串，见 §45）；选中后**回填**该会话可读标题；静止时 placeholder 显示当前值 | `data-role="session-search"` |
| 计数行 | 「显示 X / Y 条匹配（共 Z 个会话）」 | `data-session-shown` / `data-session-matched` / `data-session-total` |
| 结果列表 | **最多 20 行**，Host 顺序不重排；高亮键盘选中行 | `data-role="session-option"` `data-session-id` `data-session-active` |
| 无匹配 | 提示 + 「按该 id 查看：<输入>」入口（保留手输能力） | `data-warning="session-no-match"` `data-action="session-use-input"` |
| 键盘 | ↑↓ 移动、Enter 选中（无匹配时 Enter 直接用输入值）、Esc 清空；输入框与行都是原生控件 ⇒ Tab/Enter 与焦点环天然可用 | — |

保留项（未受影响）：`useSessions` 缺失或抛错 ⇒ 手输 id + 明示限制；**不**从 URL 取 session；
`frozenScope` 三态呈现；保存前覆盖可行性校验。

## 45. 有界渲染与规模实测（离线 vm 探针，非同真机）

`SESSION_MATCH_LIMIT = 20`：匹配集合整体算出，**渲染永远只取前 20**。用真实 `client.js` 在
`node:vm` 里挂载（桩 fetch + 合成会话目录，目录只构造一次）实测：

| 会话数 | 渲染出的会话行 | 计数行 shown/matched/total | 首次挂载 | 一次击键（过滤+重渲染） | 其中 selector 编码 |
| --- | --- | --- | --- | --- | --- |
| 1 | 1 | 1 / 1 / 1 | 4.3ms | 0.3ms | 0.0ms |
| 20 | 20 | 20 / 20 / 20 | 2.4ms | 0.2ms | 0.0ms |
| 200 | **20** | 20 / 200 / 200 | 5.6ms | 0.3ms | 0.1ms |
| 500 | **20** | 20 / 500 / 500 | 6.6ms | 1.2ms | 0.5ms |
| 2000 | **20** | 20 / 2000 / 2000 | 11.1ms | 2.1ms | 1.6ms |
| 5000 | **20** | 20 / 5000 / 5000 | 22.3ms | 6.0ms | 5.1ms |

（首次挂载含两次桩网络往返与 vm 加载；击键含测试探针的整树展开开销。）

两处为此做的实现选择：

1. **紧凑编码**而非 JSON：`ctx.sessions` 的 selector 每次渲染都会重跑，5000 行时
   JSON 555KB / 1.8ms 对比紧凑分隔符 274KB / 1.5ms（实测），且 `displayTitle` 等字段先经
   「无分隔符则原样返回」的快速路径，不再每行 `split/join`（那一版 5000 行击键要 15.9ms）。
   分隔符是控制字符，解码按位置进行；显示字段命中分隔符时才做替换，id 由 Host 生成、原样携带。
2. **解码缓存**（按 payload 字符串精确命中）并在解码时预生成小写 `haystack`，
   于是「一次击键」= 每行一次 `indexOf`，而不是每行 4 次 `toLowerCase`。

## 46. 新增测试（41 → 47）与证据

| 测试 | 断言 |
| --- | --- |
| `the session picker renders a bounded list at every catalog size` | 0 / 1 / 200 三种规模：渲染行数 = 0/1/20，**不等于 200**；计数行三段数字与文案正确；0 会话时置顶仍在、当前项 disabled |
| `the session search matches title, path and id, case-insensitively` | `ALPHA`（displayTitle，大写）⇒ s1；`/work/beta`（cwd）⇒ s2；`S3`（id）⇒ s3；每次都只剩 1 行 |
| `a query that matches nothing becomes a manual session id` | 0 匹配 ⇒ 出现「按该 id 查看」、明示文案；点击后 `?session=pasted-id-42` 真的发出 |
| `the pinned entries are never filtered away` | 无匹配时「全局」「当前视图会话」仍在；点全局 ⇒ 选中 global 且清空搜索、列表恢复 |
| `picking a row refills the search box with the readable title` | 点 s1 ⇒ 输入框回填 `Alpha One`，当前行同步 |
| `the session list is keyboard reachable` | ↑↓ 移动唯一高亮、Enter 选中、Esc 清空 |
| （改写）`the session selector defaults to the current view session` | 默认仍选当前视图会话，`?session=s2`；另断言搜索框/计数/置顶标记 |

```
evidence: suite=client passed=47 failed=0 exit=0 ms=2000 diff=2f/+576/-126 commit=6474215
evidence: suite=all passed=159 failed=0 exit=0 ms=2292 diff=2f/+576/-126 commit=6474215
```

`diff` 为本轮提交自身的 `git diff --cached --shortstat`（相对 `24b4e09`）；`node --check client.js`
exit 0；`npm pack --dry-run` 仍 `total files: 10`（无 `test/`）。

**负向对照（逐条单独改坏 ⇒ 重跑 client 套件 ⇒ 按备份还原）**：

| # | 改坏点 | 变红 |
| --- | --- | --- |
| NC8 | 去掉渲染上界（`sessionMatches.slice()`） | `the session picker renders a bounded list at every catalog size`（200 条会全渲染） |
| NC9 | 去掉置顶「全局」项 | 4 项：规模上界、置顶不被过滤、默认会话、切换全局 |

## 47. 本轮仍未验证项（会话规模相关，如实说明）

1. **真实 profile 的会话规模未测**：离线探针用的是合成目录；负责人真机上到底有多少会话、
   500+ 时浏览器（真实 React 调度 + 真实 DOM 提交）的击键延迟，**没有**真机数据。
   已知成本构成：DOM 行数被硬限在 20（与规模无关）；与规模相关的只剩
   「props hook 的 selector 重跑 + 一次 O(n) 过滤」，实测 5000 行约 6ms（其中 selector 5.1ms）。
   若真机出现 5000+ 会话且击键手感差，可考虑的后续手段（本轮未做）：把 selector 的编码改为
   只在目录版本变化时重建（需要 hook 侧配合），或改用服务侧元数据接口（当前服务只有
   消息内容检索，不满足）。
2. **真机目视**：置顶项/搜索/计数/键盘/无匹配回退的实际观感与焦点环，需负责人真机确认。
3. 其余未验证项同 §36 / §41（primitives 分支真实交互、带 session 的 `renderedResolved` 解析率等）。

# 阶段一 C · 第三轮复核返工（g-004 att-002）：会话选择器改为工作区树

负责人 verdict 未通过，反馈是**信息架构**问题，不是控件微调：

> 「『查看范围』的展示可以使用树形结构，和左侧边栏的『工作区』一致。」

上一轮（`6474215`）把原生下拉升级成「可搜索 + 有界渲染」，控件本身没问题；这一轮把「查看范围」按
**工作区**分组，层级与侧边栏同构，并保留上一轮的全部成果（置顶全局/当前、搜索、有界、降级）。
本轮只改 `client.js` + `test/client.test.mjs` + 本节。

## 48. `useWorkspaces` 实测形状（读源码，非推断；附文件:行）

| 事实 | 证据（DSH 0.1.7-rc.2 安装包内） |
| --- | --- |
| 工作区 hook 名为 `useWorkspaces`，由 `ctx.slots.provideRoot({hooks:{workspaces}})` 贡献 | `dsh-client-ui-workspace/lib/client.js:4137`；renderer 把它合成为 props（`dsh-client-ui-renderer/lib/client.js:703-711`） |
| 快照形状 `{items, archivedSessionIds, pinnedSessionIds, state, phase, error}` | `dsh-api-workspace-controller/lib/types/client/model.d.ts`（`WorkspaceSnapshot`） |
| 工作区实体 `{workspaceId, path, title, sessionIds, createdAt, updatedAt}` | `dsh-api-workspace-controller/lib/types/types.d.ts:19-33`（`WorkspaceView`） |
| **分组顺序** = `items` 的 Host 顺序；**无归属会话**追加在最后，key `""` | `dsh-client-ui-workspace/lib/client.js:418-437`（`groupByWorkspace`） |
| **组内会话排序** = `updatedAt` 降序、id 升序 tie-break | 同文件 `:278-298`（`orderByRecency`） |
| 排序之上：当前 blank 会话置顶，然后 **pinned 行前置** | 同文件 `:338-343`（`pinCurrentBlank`）、`:373-386`（`sectionMembers`：placeholders → pinned → rest） |
| **可见性** = 排除 `origin==='subagent'`、排除非当前 blank、默认排除 archived | 同文件 `:358-372`（`sessionVisible`，`archivedFilter` 默认 `'default'`） |
| 工作区节点标签 = `title`；`title === 'default-workspace'` 用本地化默认名；再退回路径 basename | 同文件 `:1053-1055`（`workspaceDisplayTitle`）、`:267-272`（`workspaceLabel`） |
| 无归属桶标签 = 侧边栏 `group.ungrouped` =「未分组」/「Ungrouped」 | 同文件 `:1269`；zh `:3866`、en `:3980` |
| 「当前视图会话」= `retainedBy.mainView > 0` | 同文件 `mainSessionId`（`dsh-client-ui-layout/lib/client.js:59-62` 同款写法） |

与派发前的侦察一致（`useWorkspaces` 键名、`sessionIds` 归属都对）；侦察里未覆盖的两点由本轮补齐：
**无归属桶**的存在与位置（最后）、**组内 pinned 前置**规则。

## 49. 树形「查看范围」：交互与机器可读标记

| 元素 | 行为 | 标记 |
| --- | --- | --- |
| 模式 | 两个 root hook 都在 ⇒ 树；只有 `useSessions` ⇒ 平铺；`useSessions` 也没有 ⇒ 手输 id | 根节点 `data-scope-mode="tree" \| "flat" \| "manual"` |
| 置顶「全局」/「当前视图会话」 | 与上一轮完全一致（不参与过滤、无当前会话时 disabled） | `data-pinned="global"\|"current"` |
| 工作区分组节点 | 名称（`title` → 默认工作区名 → 路径 basename）+ 路径副标题（`title` 提示）+ 会话数 | `data-scope-group="<workspaceId or ''>"` `data-scope-expanded` `data-scope-contains-current` `data-role="scope-group-label"` `data-role="scope-group-count"` |
| 展开/折叠 | 点箭头切换；**默认只展开「当前视图会话」所在工作区**，其余折叠；无当前会话时全部折叠 | `data-action="scope-toggle"` `data-scope-toggle="<key>"`（`aria-expanded`） |
| 会话行 | 可读标题 + 运行中圆点 + 路径；点击即选中并回填搜索框 | `data-role="session-option"` `data-session-id` `data-scope-parent` `data-session-running` |
| 渲染上界 | 每个展开的工作区**最多 10 行**（`SCOPE_GROUP_PAGE`），「显示更多」每次 +10、单组封顶 50（`SCOPE_GROUP_MAX`）；**全局同时最多 100 行**（`SCOPE_TOTAL_MAX`）；分组行最多 40 个（`SCOPE_GROUP_LIMIT`，含当前会话所在组时 ≤41） | `data-action="scope-more"` `data-scope-more` / `data-scope-cut` / `data-warning="scope-truncated"` / `data-warning="scope-groups-truncated"` |
| 计数行 | 「显示 X / Y 条匹配（共 Z 个会话）」，与上一轮同一组标记 | `data-session-shown` / `data-session-matched` / `data-session-total` |
| 归档会话 | 按侧边栏默认隐藏，并在页面上说明数量（不静默丢） | `data-warning="scope-archived-hidden"` |
| 降级 | `useWorkspaces` 缺失或抛错 ⇒ 平铺可搜索列表，并明示限制 | `data-scope-mode="flat"` + `data-warning="scope-degraded"` |

### 搜索语义（明确定义，写进 UI 提示 `data-role="scope-search-hint"`）

1. 会话级匹配：`displayTitle` / `title` / `cwd` / id 的大小写不敏感子串（沿用上一轮的 `haystack`）。
2. **保留祖先**：只要组内有 ≥1 条匹配，该工作区分组节点就保留（承载匹配行），组内非匹配会话被过滤掉；
   完全没有匹配的分组被移除。
3. 匹配**工作区名或路径** ⇒ 该工作区下**全部**会话视为匹配（一并可见）。
4. 搜索期间命中的分组**强制展开**（否则「保留祖先」看不见匹配）；此时折叠按钮的显式收起不生效，
   清空搜索后恢复用户自己的展开状态。这是刻意的语义选择：搜索的第一职责是把命中显示出来。
5. 无归属会话（不属于任何工作区）自成一组（标签「未分组」），始终排在最后，搜索时同样按上述规则保留/移除。

### 为什么不复用 `dsh-client-ui-workspace` 的 `deriveGroups`

它是该包的**内部函数**（`lib/client.js` 顶部 IIFE 内，未导出到包 entry），外部 bundle 拿不到；
本轮按其**逐条语义**在 `client.js` 内重写（recency → blank → pinned 分区），并额外加了窗口化。
没有新增依赖、没有改宿主半、没有 require 该包的内部路径。

## 50. 有界渲染与规模实测（离线 vm 探针，非同真机）

`deriveScope` 是纯函数：先按侧边栏规则算出每个分组的完整顺序，再**只把窗口内的行交给渲染**。
实测（真实 `client.js` 挂在 `node:vm`，桩 fetch，合成目录）：

| 会话规模 | 工作区数 | 默认（只展开当前组）渲染行数 | 搜索命中全部时渲染行数 | 一次击键（编码+过滤+重渲染） |
| --- | --- | --- | --- | --- |
| 200 | 1 | 10 | 10 | 2.3ms |
| 200 | 4 | 10 | 40 | 1.6ms |
| 500 | 1 | 10 | 10 | 2.9ms |
| 500 | 5 | 10 | 50 | 2.3ms |
| 2000 | 1 | 10 | 10 | 6.0ms |
| 2000 | 20 | 10 | **100（触顶，未渲染的 1900 行有说明文案）** | 3.5ms |

结论：**任何情况下渲染行数都有硬上界**（单组 ≤50、全局 ≤100），与目录规模无关；「全部命中」这种
最坏搜索在 2000 会话时渲染 100 行而不是 2000 行，页面上出现 `data-warning="scope-truncated"` 与
`data-scope-cut` 说明剩下的行去哪了。（击键含测试探针的整树展开开销。）

## 51. 本轮新增测试（47 → 52）与证据

| 测试 | 断言 |
| --- | --- |
| `the scope picker groups sessions by workspace, like the sidebar` | 分组顺序 = Host 顺序 + 未归属最后；标签 title→basename→未分组；路径副标题；默认只展开当前组；组内 pinned 前置 + recency；归档隐藏且有说明；运行中标记唯一；计数行；键盘高亮 |
| `the scope tree keeps the ancestor workspace of every search match` | 命中第二个（折叠）工作区的会话 ⇒ 只剩 `w-beta` 且强制展开；命中工作区名/路径 ⇒ 其下会话全留；命中未归属会话 ⇒ 未归属组保留；0 命中 ⇒「按该 id 查看」仍可用并真的发出 `?session=` |
| `a workspace group folds, unfolds, and pages its rows in` | 折叠态 0 行 → 点击展开出现该行 → 再点收起；25 会话组初始 10 行 + 「显示更多（还有 15 条）」→ 一次点击恰好 +10 行 |
| `the scope tree never renders the whole catalog (200 / 500 / 2000 sessions)` | 6 种规模×形状：默认 10 行；搜索全部命中时严格等于 `min(100, 组数×10)` 且 `< total`；分组行 ≤41；击键 <500ms；并打印上表 |
| `a missing useWorkspaces degrades to the flat searchable list` | 无 hook ⇒ `flat` + 降级文案 + 平铺 20 行封顶；hook 抛错 ⇒ 同样降级且不白屏；`items: []` **不算降级**（全部落入未分组，6 个会话一个不丢） |

```
evidence: suite=client passed=52 failed=0 exit=0 ms=2101 diff=3f/+1309/-81 commit=56e7c67
evidence: suite=all    passed=164 failed=0 exit=0 ms=2194 diff=3f/+1309/-81 commit=56e7c67
```

（代码提交 `56e7c67`；本节文字在其后的独立文档提交中定稿。）

`node --check client.js` exit 0；`npm_config_cache=/tmp/npm-cache-probe npm pack --dry-run` 仍
`total files: 10`（`index.js` / `core/*` / `client.js` / `cordis.patch.yml` / `CONTRACT.md` /
`README.md` / `NOTES.md` / `package.json`，**不含 `test/`**）。

## 52. 负向对照（逐条单独改坏 ⇒ 重跑 client 套件 ⇒ 备份还原 ⇒ 全量重跑确认）

| # | 改坏点 | 变红 |
| --- | --- | --- |
| NC10 | 去掉渲染上界（`matchedIds.slice(0, limit)` → `matchedIds`，预算 `Math.min(…, budget)` → 全量） | `the scope tree never renders the whole catalog`（`200 !== 10`：撤掉上界后默认就铺开整组） |
| NC11 | 去掉搜索时的祖先保留（删掉「无匹配分组 drop」那一行） | `the scope tree keeps the ancestor workspace of every search match` |
| NC12 | 去掉置顶「全局」项 | 3 项：`the pinned entries are never filtered away`、`switching to the global option drops ?session=`、`the scope picker groups sessions by workspace` |
| NC13 | 去掉平铺降级（`useWorkspaces` 缺失也走 tree） | `a missing useWorkspaces degrades to the flat searchable list` |

四条都是「单独改坏 ⇒ 对应用例变红 ⇒ `cp` 还原 ⇒ 全量 164 项重新全绿」，无跨用例连锁。

## 53. 未验证项（第三轮，诚实清单）

1. **真机目视**：树形分组的实际观感（缩进/箭头/路径副标题/运行中圆点）、展开折叠手感、
   以及与左侧边栏「并排看是否真的一致」，都需负责人真机确认。离线探针只能证明结构与标记。
2. **真实会话规模**：同 §47，探针用合成目录；真机 2000+ 会话下的浏览器击键延迟无数据。
3. **真机 profile 是否启用 `dsh-client-ui-workspace`**：本轮未在真机确认 `useWorkspaces` 是否真的到达
   props（类型合并恒在、运行时可缺）。若真机未启用，页面会显示平铺降级并明示 —— 这也是被验收的行为之一，
   但「真机到底走哪条分支」需目视确认（`data-scope-mode`）。
4. `default-workspace` 的本地化名字：`dsh-client-ui-workspace` 字典里查不到 `workspace.defaultName` 条目，
   本轮按语义自备「默认工作区 / Default workspace」。若真机上侧边栏显示的是别的文案，则此项不一致（低风险，
   仅影响默认工作区这一个节点的标签）。

# 阶段一 C · 第四轮复核修复（g-004 att-002 返工）：工作区节点的可发现性

反馈（负责人）：

> 「从视觉上看很难知道哪里是可交互的地方，左侧工作区部分每个工作区名称之前都有一个文件夹的图标，
> 那一列都是可交互的（折叠/展开）。」

这不是美化问题：树形控件的价值全在「展开状态可见 + 交互目标明确」两件事上。上一轮的分组头看起来像
静态文本，于是「默认只展开当前组」反而变成困惑。本轮按侧边栏的做法补齐 affordance，**结构/排序/
有界/降级全部不变**（167 项全绿：客户端 55 + 其余 112）。只改 `client.js` + `test/client.test.mjs` + 本节。

## 54. 图标来源与取舍（先读源码，可复用则复用）

| 事实 | 证据（DSH 0.1.7-rc.2 安装包内） |
| --- | --- |
| 侧边栏工作区行用的是 primitives 的图标组件：展开 `IconFolderOpenRegular`、折叠 `IconFolderCloseRegular`；折叠指示用 `IconTriangleRightFillRegular`（`arrowOpen` 时旋转 90°） | `dsh-client-ui-workspace/lib/client.js:1290-1304`（`Rows` 的 projectRow 渲染）、`:1058`（`Rows.module.css`：`.arrowOpen{transform:rotate(90deg)}`） |
| 这些图标**确实在 primitives 的公开导出里** | `dsh-client-ui-primitives/lib/index.js:12181`（export 列表含 `IconFolderOpenRegular` / `IconFolderCloseRegular` / `IconTriangleRightFillRegular`） |
| 展开态是**填充**几何（3 条 path，首条 `opacity:0.16`），折叠态是**描边**几何（2 条 path，`stroke:currentColor`，`strokeWidth:1`），画布 `0 0 16 16`，默认尺寸 16 | 同文件 `IconFolderOpenArtwork`、`FolderCloseArtwork`、`IconTriangleRightFillArtwork` |

**取舍**：两条渲染分支都要能用（g-002 起就遵守的硬规则），所以

- `ICON_SOURCE = 'primitives'`：primitives 模块真的导出了这三个图标组件 ⇒ **直接复用**它们（与侧边栏同一个组件、同一份几何）；
- 否则 `ICON_SOURCE = 'inline'`：把**同一份路径数据逐字节内联**成 `React.createElement('svg', …)`
  （`FOLDER_OPEN_PATHS` / `FOLDER_CLOSE_PATHS` / `CARET_PATH`，来源即上表两处 artwork）。两条分支视觉一致，
  **没有新增依赖、没有 require 包内部路径、没有装 npm 图标包**。
- 诚实说明：primitives 的图标组件只解构 `{size, className, strokeWidth}`，**不会把未知 props 透传到 `<svg>`**，
  所以 `data-role="scope-folder-glyph"` 这个「确实画了图标」的机器标记只在 inline 分支出现；两条分支都稳定的
  标记是外层 span 的 `data-role="scope-folder-icon"` + `data-icon-state` + `data-icon-source`。
- **g-063 注记**：这里的 `ICON_SOURCE` 已改为函数 `iconSource()`，**每次渲染求值**（宿主原子在渲染期抛错后
  必须立刻切回 inline 几何），判定同样加了 `primitivesActive()` 条件——见 §4.2。

## 55. 可交互线索清单（对齐侧边栏，且都能机器核验）

| 元素 | 线索 | 标记/样式 |
| --- | --- | --- |
| 工作区分组头（整行） | 整行可点：`cursor:pointer`、hover 换填色、焦点环、`tabIndex=0`、Enter/Space 切换、`aria-expanded` | `data-role="group-toggle"` `data-scope-group` `data-expanded` `data-hover` `data-focus` `aria-expanded` `aria-label`；hover 用侧边栏同款 `--dsw-alias-interactive-bg-hover` |
| 文件夹图标列 | **与整行同一个 toggle 的第二个指针目标**（点击时 `stopPropagation`，保证「一次点击=一次翻转」），图标形态=展开态（开/合） | `data-role="scope-folder-icon"` `data-icon-state="open\|closed"` `data-icon-source="primitives\|inline"` `data-scope-toggle` |
| 展开指示（caret） | 与图标一起给出「可折叠」的形状线索；展开时旋转 90° | `data-role="scope-caret"` `data-caret-open` |
| 会话行 | hover 填色、焦点环、命中态；**选中态不只靠文字**：左侧色条（`inset 3px 0 0 0`）+ ✓ 标记 | `data-role="session-row"` `data-selected` `data-hover` `data-focus` `aria-selected`；`data-role="session-selected-mark"` |
| 置顶「全局」/「当前视图会话」 | 描边药丸 + hover 填色 + 选中态（实心 + ✓） | `data-role="pinned-option"` `data-selected` `data-hover` `data-focus`；`data-role="pinned-selected-mark"` |
| 焦点环 | 直接用全产品统一的那一个，不自造：`outline: var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary))`，`outline-offset:-2px` | `data-focus="true"` + `style.outline` |
| 平铺（降级）列表 | 与树形同样给 hover/选中态（同一套 `scopeRowStyle`），`data-role` 仍是 `session-option` | `data-selected` `data-hover` `data-focus` |

**标记改名（相对 §49）**：分组头原来的 `data-scope-expanded` 统一为复核要求的 **`data-expanded`**（值不变，
`aria-expanded` 必须与它一致，并有断言守着）；`data-scope-group`（key）、`data-scope-toggle`（图标列）、
`data-scope-more`、`data-scope-parent` 全部保留。旧的内层 `<button data-action="scope-toggle">` 已移除：
整行就是那个控件（避免「嵌套可点元素」）。会话行在树里是 `data-role="session-row"`，平铺列表仍是
`data-role="session-option"`（既有 47 项断言依赖它）。

**hover/焦点为什么用 state 而不是 CSS**：本插件零构建、不注入样式表，`:hover`/`:focus-visible` 无法内联表达；
因此 hover/焦点走 `onMouseEnter/onMouseLeave/onFocus/onBlur` + 页面级单槽 state（同一时刻只有一个 hover/焦点），
并把状态镜像成 `data-hover`/`data-focus` —— 这样「有没有视觉反馈」也变成可自动断言的事实。
焦点环只在 `:focus-visible` 成立时画（`event.target.matches(':focus-visible')`，拿不到或抛错时按「画」处理，失败方向安全）。

## 56. 本轮新增测试（52 → 55）与证据

| 测试 | 断言 |
| --- | --- |
| `the scope picker groups sessions by workspace, like the sidebar`（改写） | 增加：`aria-expanded` 与 `data-expanded` 一致 |
| `every workspace node advertises and toggles its expansion state`（新） | 每个分组头都有 `data-role="group-toggle"`、`tabIndex=0`、onClick+onKeyDown、`aria-label`、`cursor:pointer`、`aria-expanded === data-expanded`；图标列是第二个指针目标且 `data-icon-state` 与展开态一致、caret 同态；hover 换填色、焦点环是产品同款、移出/失焦复位；**Enter / Space 各翻转一次**、其它键不动；点整行翻转、点图标列翻转，且**一次点击只翻转一次**（行数复原）；全程行数 ≤ 上界 |
| `the folder glyph is the sidebar artwork in both renderer branches`（新） | inline 分支：`<svg viewBox="0 0 16 16">` + 3 条 path、`d` 以 `M2.55912 7.93683` 开头（= primitives 原文）、`fill:currentColor`、`opacity:0.16`；primitives 分支（`primitives:'icons'` 桩）：`data-icon-source="primitives"` 且 `data-renderer="primitives"` |
| `the selected session and the pinned scope carry an explicit selected mark`（新） | 默认作用域会话行唯一 `data-selected="true"` + `aria-selected` + 左侧色条 + ✓ 标记；会话行 hover 生效；置顶两项都是 button、有 onClick、`data-selected === data-pinned-active`、活动项有 ✓；切「全局」后没有任何会话行声称选中、置顶项接管选中态；平铺降级列表同样有选中标记与 hover |

```
evidence: suite=client passed=55 failed=0 exit=0 ms=2509 diff=2f/+657/-75 commit=fd80e40 (diff = client.js + test/client.test.mjs)
evidence: suite=all    passed=167 failed=0 exit=0 ms=2419 diff=2f/+657/-75 commit=fd80e40 (diff = client.js + test/client.test.mjs)
```

规模实测复跑（行数上界不受交互改动影响）：200/1ws 默认10·搜索10·2.1ms；200/4ws 10·40·2.4ms；
500/1ws 10·10·2.6ms；500/5ws 10·50·2.8ms；2000/1ws 10·10·4.5ms；2000/20ws 10·**100（触顶）**·2.9ms。

## 57. 负向对照（本轮，逐条单独改坏 ⇒ 对应用例变红 ⇒ 还原 ⇒ 全量重跑）

| # | 改坏点 | 变红 |
| --- | --- | --- |
| NC14 | 去掉分组头的 `data-role="group-toggle"` | `every workspace node advertises and toggles its expansion state`（找不到任何 toggle 标记） |
| NC15 | 去掉分组头的 `aria-expanded` | 同上（`aria-expanded` 与 `data-expanded` 不再一致） |
| NC16 | 去掉会话行选中态的两个视觉标记（`inset` 色条 + ✓ `session-selected-mark`） | `the selected session and the pinned scope carry an explicit selected mark`（选中只剩文字） |

三条都满足「单独改坏 ⇒ 对应用例变红 ⇒ 还原后全量 167 项重新全绿」。
（过程留痕：还原时曾误把「已被改坏的文件」当作备份覆盖一次，导致 2 项失败；按备份重放 `aria-expanded` 一行后
`node --check` + 全量 167 项复绿，最终提交内容是完整版，`git diff` 已复核。）

## 58. 本轮仍未验证项（增量，诚实清单）

1. **真机 hover / 焦点环观感**：离线 vm 只能证明「状态与样式对象确实随交互变化」，无法证明真实浏览器里
   填色深浅、焦点环粗细、caret 旋转手感。需要真机目视（鼠标悬停整行、Tab 走到分组头、Enter/Space 切换）。
2. **图标与侧边栏是否视觉一致**：primitives 分支与侧边栏用的是同一组件，理论上完全一致；但**本 profile 是否
   真能 require 到 primitives**（`ICON_SOURCE` 到底走哪条分支）仍是真机才知道的事，页面上看 `data-icon-source`
   即可判定。inline 分支是逐字节复制几何，但**没有**真机并排比对过（颜色/线宽继承自 `currentColor` 与 `strokeWidth:1`）。
3. `:focus-visible` 的真实行为：`matches(':focus-visible')` 在无 DOM 环境下走「总是画焦点环」的兜底，
   真实浏览器里鼠标点击是否**不**出现焦点环，未验。
4. **ARIA 树的嵌套结构**：容器是 `role="tree"`、分组头与会话行都是 `role="treeitem"`，但分组行被包在一层
   无 role 的 `div` 里（WAI-ARIA 的规范写法是 `treeitem > group > treeitem`）。本轮没有为此重构 DOM 树
   （风险大于收益，且复核要求的是 `aria-expanded` 与展开态一致，已满足并有断言）；若后续要做完整的
   「树」无障碍语义，应把分组容器移进分组头 `treeitem` 内部。
5. 其余同 §53（真机规模、`useWorkspaces` 是否到达 props、`default-workspace` 文案）。

# NOTES 阶段二 — 历史 / diff / 恢复默认 / 导出导入

## 59. 本阶段的分层原则（沿用阶段一，且是选型的理由）

阶段二新增的能力全部落在**纯函数层**，`index.js` 只做接线，`core/store.js`
仍是唯一碰 FS 的模块：

| 文件 | 职责 | 为什么放在这里 |
| --- | --- | --- |
| `core/history.js` | 记录构造/校验、jsonl 解析、裁剪（保留最近 N）、查询分页、指纹 | 无需重启宿主即可单测；裁剪上界是「有界」的证明点 |
| `core/diff.js` | 行级 LCS + 有界退化、段级快照比较、焦点段选择 | 判据要求 diff 正确性（空文本/CRLF/超长行）可单测 |
| `core/transfer.js` | 导出文档构造、导入文档校验、冲突策略与变更计划 | 导入的「写之前全部可判定」是原子性的前提 |
| `core/store.js` | `<layer>/history.jsonl` 追加写 + 裁剪重写、多文件原子替换 | 唯一 FS 面；原子性必须贴着 `rename` 实现 |

`core/*` 里唯一新增的 Node 内置依赖是 `node:crypto`（SHA-256 指纹）。它是确定性的、
无 IO、无时钟，不破坏「纯函数内核」的性质；`at` 由调用方传入，测试可以钉死时间戳。

## 60. 关键设计决策（含与 brief / goal.md 的差异及理由）

### 60.1 历史记录存**全文**，快照只存摘要（`{name, action, hash, bytes}`）

brief 允许「存哈希 + 长度」，前提是能支撑 diff。选全文是因为：diff 要求展示**行级**差异，
只有哈希无法还原行；而每条记录最多两个 200 KiB 文本是既有 `MAX_TEXT_BYTES` 决定的上界，
不是新引入的风险。为把「任意两条历史记录对比」的代价压住，每条记录额外携带一份
**写后快照**（只有名字/动作/哈希/字节数，没有文本），段级 diff 就完全不需要读 N 个 prompt 正文。

### 60.2 `PUT` / `DELETE` 的响应体**逐字节不变**（本阶段最重要的一个取舍）

第一版实现给 `PUT`/`DELETE` 的成功响应加了 `history` 字段（记录 id 与写入结果）。
跑既有 167 项测试时 `route.test.mjs:728` 的 `deepStrictEqual` 立刻变红——阶段一契约把
这两个响应体当作冻结字节。按「既有契约只增不改」的更强读法（**连字段都不增**），
改为：`PUT`/`DELETE` 响应体保持原样；历史写入的结果通过 `GET /history` 的 `lastError`
暴露（`state.historyFailures`，按键为历史文件路径）。这样「日志写失败」仍然可观测，
而冻结响应一个字节都没动。`reset=true` 是本阶段新增的能力，没有历史包袱，所以它的响应
**带** `history` 字段。

### 60.3 整层重置用 `DELETE /overrides?reset=true`，而不是新路由

brief 允许两种写法。选查询参数是因为：方法表 `GET, PUT, DELETE` 完全不变 ⇒ 既有 405
`allow` 语义与所有既有断言不变；`reset` 必须是**字面量 `true`**，`reset=1` 会落回单条删除
语义（随后因缺 `name` 而 `400 missing-name`），这条差异有单测钉住。

### 60.4 「恢复默认（单段）」不发新路由：复用既有单条 DELETE，逐层发一次

判据 3 说「删除指定段的**全部层**覆盖」。宿主没有任何跨层写，硬造一个会引入第二个真相源，
所以客户端读现有覆盖列表 → 算出哪几层持有该名字（`data-reset-layers` 直接渲染给用户看）
→ 逐层 `DELETE`。二次确认卡片先说明「将删除以下层中的全部覆盖」。

### 60.5 导入：先全部校验与解析，再一次性 stage，最后 rename

实现顺序严格按 brief：解析 → schema/版本/字段校验 → 冲突策略 → 临时文件写入 → 校验通过 →
原子替换。关键点有三处：

1. **解析后立刻解析目标**（`targetFor` + `writableConfig`）。workspace 层无法解析 ⇒ 400，
   此时**一个字节都还没写**，用户层也不会被写（有哈希断言证明）。
2. **多文件 stage 再统一 rename**（`writeConfigsAtomically`）：先给每个目标写同目录临时文件，
   **再把临时文件读回来重新校验**（复用 `validateConfig`），全部通过才逐个 `rename`。
   任何一步失败 ⇒ 删除所有临时文件并抛错，真实配置文件从未以写方式打开。
3. **失败的证明用哈希**：`test/stage2.test.mjs` 的原子性用例对 user/workspace 的
   `overrides.json` **和** `history.jsonl` 四个文件做 SHA-256 前后比对，并额外断言目录里
   没有残留 `.tmp`。

残余风险不藏：commit 阶段是**逐文件**原子的，不是跨文件事务。两次 `rename` 之间发生
文件系统错误会留下「前一层已替换」的状态，错误信息会写明「n of m layer(s) were already
replaced」（CONTRACT §11.6 + §7.9）。

### 60.6 「空 workspace 层无 session」跳过而不是报错

导出（不带 session）会带一个 `enabled:false` 的空 workspace 层。若导入时一律要求解析
workspace，则「导出 → 导入」在无 session 时必然 400 —— 用户无法解决。规则改为：
**文档在该层没有任何条目**时跳过并在 `skipped` 里说明；**有条目**时才 400
`workspace-unresolved`（绝不静默丢数据）。两种都有单测。

### 60.7 行级 diff 在宿主算，客户端只渲染（两条分支同源）

brief 允许「宿主返回 diff」或「客户端自算」。选宿主计算：`core/diff.js` 是可单测的纯函数，
并且把 `ops` 与 `textBefore/textAfter` 一起返回，于是客户端的两条渲染分支用的是**同一份**
比较结果——primitives 可用时交给官方 `DiffBlock`（它自己按 oldText/newText 渲染），
不可用时用同一份 `ops` 自绘 `+`/`-` 行。这不是两套算法，避免「两条分支给出不同差异」这种
最难查的 bug。

`mode: "lcs"` / `"bounded"` 明确区分精确与退化：超预算（每侧 2000 行 / 100 万表格单元）
时退化为「公共前缀 + 公共后缀 + 一整块替换」，并把 mode 写进契约与 UI（有单测断言
`mode === 'bounded'` 且 40 行里改 1 行仍能定位到该行）。

CRLF：`\r\n` 与 `\r` 都当行分隔，`crlfNormalized: true` 明说「这个差异被忽略了」，
而不是把它藏起来（`a\r\nb` vs `a\nb` 断言行级无差异且有标记）。

### 60.8 历史只在「覆盖」页开放时拉取

设置页默认在「分段」页。若挂载即拉历史，阶段一的既有断言
（`requests stay on the plugin prefix`：请求集合恰好是 ping/snapshot/overrides）会变红。
把历史 effect 收敛为 `view === 'overrides'` 时才执行：既不改既有断言，也真的省掉一次
管理页不看的请求（有单测断言分段页拉取历史次数为 0）。

### 60.9 顺手修掉的既有 i18n 缺口（`ovUser` / `ovWorkspace` / `sessionCurrent`）

写键集覆盖检查脚本（`t(...)` 里所有字符串字面量与注册字典对比）时发现阶段一有 **3 个键
从未注册**：`t('ovUser')`、`t('ovWorkspace')`、`t('sessionCurrent')` 会渲染成字面量
`ovUser` / `ovWorkspace` / `sessionCurrent`（出现在层选择器、保存提示、查看范围标题里）。
本阶段一并补上 zh/en 文案。这是**既有行为缺陷**，不是新功能；修复有测试（新用例断言
确认卡片里出现「用户级/工作区级」文案）。

## 61. 客户端 UI 与机器可读标记（新增部分）

| 区域 | 标记 |
| --- | --- |
| 历史面板 | `data-region="history"`、`data-history-layer`、`data-history-state`、`data-history-total`、`data-history-corrupt`、`data-history-unreadable`、`data-history-last-error` |
| 历史行 | `data-history-row="<id>"`、`data-history-action`、`data-history-name`、`data-history-origin`、`data-history-selected="from|to|"`；当前生效值行为 `data-history-row="current"` + `data-history-current="true"` |
| 对比结果 | `data-region="history-diff"`、`data-diff-state`、`data-diff-from`、`data-diff-to`、`data-diff-sections/-changed/-added/-removed/-same`、`data-hd-row="<name>"` + `data-hd-status`、`data-diff-no-lines`、`data-diff-line-name/-mode/-line-added/-line-removed`、`data-diff-renderer="diffblock|fallback"` |
| 行级渲染 | 官方分支 `data-diff-block="primitives"`；自绘分支 `data-diff-block="fallback"` + `data-diff-ops`/`data-diff-ops-shown` + 每行 `data-diff-op`/`data-diff-op-text`/`data-diff-op-before-line`/`data-diff-op-after-line` |
| 整层重置 | `data-region="layer-reset"`、`data-reset-layer`、`data-reset-count`、`data-action="reset-layer"` |
| 单段恢复默认 | `data-action="reset-section"` + `data-section-name` + `data-reset-layers` |
| 导出/导入 | `data-region="transfer"`、`data-transfer-phase`、`data-import-mode`、`data-export-name`、`data-role="export-text"`、`data-role="import-text"`、`data-role="import-file"`、`data-import-plan` + `data-import-added/-replaced/-unchanged-count/-removed/-kept/-changes/-applied`、`data-import-change="<name>"` + `data-import-status` + `data-import-layer`、`data-import-skipped`、`data-import-unchanged="true"` |
| 二次确认 | `data-region="confirm"` + `data-confirm-kind="reset-section|reset-layer|import"` + `data-action="confirm-yes|confirm-no"` |

primitives 复用：新增 `DiffBlock`（`data-diff-renderer="diffblock"` 是机器可判定的分支标记），
`Button` 沿用（`SegmentedTabs` 自 g-063 第三轮起不再复用，见 §4.2）。**没有**为任何 UI 件引入 npm 依赖，也没有构建步骤。

## 62. 自测证据（工作树内执行）

```
evidence: suite=history passed=24 failed=0 exit=0 ms=113 diff=14f/+6388/-30 commit=ec5e958
evidence: suite=diff passed=19 failed=0 exit=0 ms=77 diff=14f/+6388/-30 commit=ec5e958
evidence: suite=transfer passed=16 failed=0 exit=0 ms=76 diff=14f/+6388/-30 commit=ec5e958
evidence: suite=stage2 passed=28 failed=0 exit=0 ms=140 diff=14f/+6388/-30 commit=ec5e958
evidence: suite=client passed=77 failed=0 exit=0 ms=3533 diff=14f/+6388/-30 commit=ec5e958
evidence: suite=all passed=276 failed=0 exit=0 ms=3761 diff=14f/+6388/-30 commit=ec5e958
evidence: suite=node-check passed=8 failed=0 exit=0 commit=ec5e958
evidence: suite=npm-pack passed=13 failed=0 exit=0 commit=ec5e958
```

上表在**代码提交 `ec5e958`** 上测得；紧随其后的 `9b828cf`（把导入计划里的
`data-import-unchanged` 计数改名为 `-unchanged-count`，与失败导入的
`data-import-unchanged="true"` 标志分开）之后**重跑全量仍为 276 passed / 0 failed / 0 skipped**，
断言数不变（该修订提交的 sha 见交付总结，它本身会因 amend 而变化，故此处不钉）。

`diff=14f/+6388/-30` 是代码提交 `ec5e958` 相对权威基线 `27a6759`（集成分支
`v0.1.0-test`）的 `git diff --shortstat`；`npm-pack` 的 `passed=13` 是 `npm pack --dry-run`
的 `total files: 13`（阶段一为 10，新增三个 `core/*.js`；清单里**没有** `test/`、没有
`.dsh-graph`）；`node-check` 的 8 是 `index.js` / `client.js` / `core/*.js` 共 8 个文件的
`node --check` 全部 exit 0。

**阶段一既有的 167 项断言全部保留且全绿**（`overrides` 32 / `store` 10 / `route` 39 /
`host` 19 / `client` 55→77 中阶段一的部分 / `integration` 12），其中
`route.test.mjs:728` 的 `deepStrictEqual`（PUT/DELETE 响应体逐字段相等）与
`client.test.mjs` 的「请求集合恰好是 ping/snapshot/overrides」两条断言**一字未改**——
它们正是 §60.2 与 §60.8 两个设计取舍的守护者。`integration` 套件 **12 passed / 0 skipped**
（真包真 Cordis，非 skip）。

## 62bis. 负向对照（逐条单独改坏 ⇒ 对应用例变红 ⇒ 备份还原 ⇒ 哈希确认逐字节回滚）

每条都是「改一处 → 只跑相关套件 → 从 `/tmp` 备份还原 → `shasum -a 256 -c` 确认源码
逐字节回到改坏之前」，最后再跑一次全量 276 项确认全绿。

| # | 改坏的内容 | 结果 | 变红的用例（节选） |
| --- | --- | --- | --- |
| NC-1 | `core/store.js`：裁剪上界改成 `Number.MAX_SAFE_INTEGER`（历史无界） | `history`+`stage2` fail 2 / pass 50 | `store: the retention bound is enforced on disk…`、`stage2: the retention bound is configurable and enforced on disk` |
| NC-2 | `core/store.js`：去掉「临时文件读回再校验」 | fail 1 / pass 51 | `store: a staged file that fails its own re-validation aborts with BOTH targets byte-identical` |
| NC-3 | `core/store.js`：把「先 stage 再 rename」改成就地写目标文件 | fail 6 / pass 46 | `store: an import commits every layer atomically…`、`store: a staged file that fails…`、`stage2: a real import applies both layers…` |
| NC-4 | `core/transfer.js`：去掉导入的版本校验 | `transfer`+`stage2` fail 2 / pass 42 | `transfer: every malformed document is rejected with a stable code`、`stage2: every rejected import leaves BOTH config files and the history byte-identical` |
| NC-5 | `core/history.js`：快照指纹恒为常量（段级 diff 失明） | fail 2 / pass 69 | `history: a snapshot entry is comparable without carrying any text`、`stage2: two history records of one section diff at section and line level` |
| NC-6 | `client.js`：整层重置跳过二次确认直接发请求 | `client` fail 1 / pass 76 | `client: resetting a whole layer needs a confirmation and states the impact` |
| NC-7 | `client.js`：diff 的官方渲染器判定恒为 `false`（永不使用官方 DiffBlock）。**g-063 起**变异对象是 `diffBlockUsable()`（让它恒返回 `false`），不再是被取代的 `HAS_DIFF_BLOCK` 常量 | `client` fail 1（叠加 NC-6 时为 2） | `client: the primitives branch renders the comparison with the official DiffBlock` |

## 63. 未验证项（诚实清单，交给主管在集成检查点裁决）

1. **真机端到端**：本轮全部证据都是离线单测（真包真 Cordis 的集成套件覆盖到 `assemble` 语义，
   但不覆盖历史/diff/导入的真实浏览器路径）。需要真机走一遍「改 → 看历史 → diff → 恢复默认」
   与「导出 → 导入」，并用非法文件导入后比对配置哈希。
2. **`DiffBlock` 真机渲染**：离线用例只证明「primitives 暴露 `DiffBlock` 时确实被调用、
   参数形状正确（diffs/labels/maxLines）」，不能证明它在真实 DOM 里的折叠/复制/换行交互与观感。
3. **下载路径**：Blob + `<a download>` 在真浏览器里的行为（本 profile 的 GUI、文件名、下载目录）
   未验；无 Blob 时的 `data:` URL 兜底路径也未在真机触发过。
4. **历史文件的跨进程并发**：同一 profile 多进程同时写同一层历史文件未验（与阶段一
   `overrides.json` 的并发姿态一致：同一进程内串行，跨进程未加锁）。
5. **`historyLimit` 走 Cordis 配置**：单测通过 `apply(ctx, {historyLimit})` 与
   环境变量两种通道验证；**真机 profile 是否会把 `historyLimit` 传进 `apply` 第二参数**未验
   （未声明 Config schema，未知键不会让插件起不来；环境变量通道是已验的兜底）。

## 64. 本 attempt 明确**没有**做的事

- 没有安装/启用任何插件，没有跑 `plugin_manager`，没有重启 `dsh web`，没有改 DSH 安装包；
- 没有手改 `~/.dsh/profiles/**`，没有写 `.dsh-graph/**`，**没有写真实的
  `~/.dsh/prompt-setting/`**（所有测试都用 `DSH_HOME` 指向临时目录）；
- 没有新增运行时依赖或构建步骤（`package.json` 的 `dependencies` 仍为空，`files` 清单不变）；
- 没有改 `applyOverrides` / `mergeLayers` / 冻结探针 / 快照语义（阶段一行为逐字节保留）；
- 没有把 `PUT`/`DELETE` 响应体加字段（见 §60.2），也没有改 405 `allow` 语义；
- 没有为「恢复默认单段」新增宿主路由（复用既有单条 DELETE，见 §60.4）。

## 65. 两层刷新语义对齐：用户层也按请求重读（Revision 5）

### 65.1 改动前的真实姿态

| 层 | 何时写入内存 | 外部改文件能否被感知 |
| --- | --- | --- |
| 用户层 `$DSH_HOME/prompt-setting/overrides.json` | **只在挂载时**读一次；此后仅由本插件保存路径（`cacheWritten`）更新 | **不能**，要等插件重载 |
| 工作区层 `<root>/.dsh-prompt-setting/overrides.json` | 挂载时 + 每次「需要工作区层的路由」开头 | 能（下一次请求） |

真机现象：清理测试数据时直接改用户层文件，运行中的插件完全无反应（旧覆盖继续生效）。
这正是本次要修的不一致：同一份语义、同一种文件，两层却不同命。

### 65.2 改法（`index.js`，唯一新增的 IO 点仍是路由）

- 新增 `refreshUser()`：按 `readConfig()` 的既有映射重读用户层；**永不抛**。
- 新增 `refreshLayers()`：`refreshUser()` + `refreshWorkspaces()`，**并列**调用。
- 派发器（prefix handler）的 `try` 第一句就是 `refreshLayers();` —— 在路径/方法判定之后、
  任何 handler 之前，因此「请求要么不落地 IO（栅栏/404/405），要么先刷新再谈成败」。
- `workspaceContext()` 里原有的 `refreshWorkspaces()` 删除：它唯一的作用就是「顺带刷新」，
  现在由派发器统一做，避免每请求重复读同一批文件（`loadWorkspace(root)` 仍保留，
  用于「注册表列了但缓存还没见过」的那个 root）。
- `cacheWritten()` 给用户层补 `present: true`（写完文件一定存在）。
- 挂载处 `readConfig` + 手工拼 state 改为直接 `refreshUser()`，两条路径共用同一段判断。

### 65.3 「文件消失」为什么单独报错（与「从来没有」区分）

`readConfig()` 的既有语义是：**ENOENT = 空且启用**（新装的 profile 本来就该是这样），
只有「读不了 / 不是合法 JSON / schema 不符」才是 `enabled:false + reason`。
`state.user.present` 记录「本 mount 读到过这个文件」，于是：

- **从来没写过**（present=false，ENOENT）→ 空、`enabled:true`、`reason:null`（既有语义不变，
  既有用例 `overrides GET: both layers plus the merged list` 逐字钉住这条）；
- **读到过、现在没了**（present=true，ENOENT）→ `enabled:false`，
  reason `missing-file: <path> was removed after it had been read`。

两种情形对**装配**的效果完全一致（该层不贡献任何覆盖，旧覆盖不会靠缓存续命），差别只在
面板上「文件没了」不再被伪装成「这层没有覆盖」。工作区层不做这条区分（本次未改它，
避免扩大范围；它的缺文件仍按既有语义报空+启用）。

### 65.4 装配路径零 IO：结构 + 行为双证

- **结构**：`resolvedFor()` / `assembleHandler()` 的源码切片里不含
  `readConfig(` / `loadWorkspace(` / `refreshUser(` / `refreshWorkspaces(` / `refreshLayers(` /
  `readFileSync(`；`index.js` 里唯一碰 `node:fs` 的仍是 `core/store.js`。
- **行为**：挂载后改盘上文件，**不经任何路由**直接 `ctx.systemPrompt.assemble({scope})`，
  装配结果仍是旧内容；一次（哪怕失败的）请求之后才变成新内容。这条断言同时也是
  「缓存脱节最多存活一个请求」的证据。

### 65.5 失败请求与缓存脱节（主管追加要求）

四条写路径（PUT / DELETE / DELETE?reset / import）的**失败分支**都不得改动可观察状态：

- 运行期：11 种可触发的失败输入（`invalid-json`、`unknown-layer`、`missing-text`、
  `workspace-unresolved`、`override-not-found`、非法 schema、`413 body-too-large` …）逐个打，
  每次都断言「缓存直读的装配仍是文件内容」且 `GET /snapshot` 的
  `layers.user = {enabled:true, reason:null}` 且 effective 里仍是文件的文本；
- 409 `layer-not-writable`（工作区层文件损坏）单列一例：只禁用那一层，用户层照旧；
- 结构：四条写路径在 `cacheWritten(` 之前的源码片段里**完全不出现 `state.`**，
  且都先 `writeConfig(…)`/`writeConfigsAtomically(…)`。这一条覆盖了两个「构造不出来」的分支
  （`import-staging-failed` / `import-verify-failed`：`core/store.js` 是「先 staging 再读回校验」，
  合法计划生成不出读回失败的暂存文件）。**没有**为它们硬造文件系统故障（如 chmod 只读目录），
  以免在特权用户下变成假红。

## 66. 本轮自测证据（工作树内执行）

`packages/dsh-prompt-setting/` 下：`node --test test/*.test.mjs`

- 全量：`evidence: suite=all passed=285 failed=0 exit=0 ms=4493 diff=3f/+421/-18 commit=ea8ab2d`
- 宿主路由+刷新套件：`evidence: suite=route+refresh passed=48 failed=0 exit=0 ms=286 diff=3f/+421/-18 commit=ea8ab2d`
- 集成套件（真包真 Cordis）**pass 非 skip**：`evidence: suite=integration passed=12 failed=0 exit=0 ms=243 diff=3f/+421/-18 commit=ea8ab2d`
  （12 个用例全部 ✔，`skipped 0`；不是「整文件跳过」的假绿）。
- 基线对照：改动前同一条命令 `tests 276 pass 276 fail 0`（§62bis 记录的那一轮），
  本轮为 `285 = 276 + 9`。

## 67. 本轮新增测试（276 → 285）与负向对照

新增用例全部落在 `test/route.test.mjs` 的 `// #region external refresh (Revision 5)`：

| 用例 | 钉住的行为 |
| --- | --- |
| `refresh: an external edit of the user layer reaches the very next request` | 外部改文件 → 一次 `GET /snapshot` 即反映（判据 1） |
| `refresh: the assembly path opens no file, so an external edit waits for a request` | 装配路径零 IO；失败请求也算「一次请求」（判据 4 + 追加要求 2） |
| `refresh: a failed write never leaves the cache at odds with the file` | 11 种失败输入，逐个断言缓存==文件（追加要求 1） |
| `refresh: a write rejected because the target layer is unusable leaves the other layer alone` | 409 只禁用坏的那层 |
| `refresh: every write path caches only after its own file write returned` | 四条写路径结构上先写后缓存 |
| `refresh: deleting the user layer file disables it with a reason, and restoring it recovers` | 删除 → `missing-file` + 不崩；恢复 → 立即生效（判据 2） |
| `refresh: a file that never existed is an empty enabled layer, not a vanished one` | 「从来没有」与「没了」必须不同（既有语义不回归） |
| `refresh: a user file corrupted after mount disables it, and a repaired one recovers` | 非法 JSON / schema 不符 → 不崩 + 既有 error 语义（判据 3） |
| `refresh: the route handler re-reads both layers before its first branch` | 结构：刷新先于每个 handler 分支 |

负向对照（每条：改坏一处 → 跑 `test/route.test.mjs` → 从 `/tmp` 备份还原 → 复跑确认回绿）：

| # | 改坏的内容 | 结果 | 变红的用例 |
| --- | --- | --- | --- |
| NC-1 | 删掉派发器里的 `refreshLayers();`（请求路径不再重读） | `route` fail 5 / pass 43 | `an external edit … reaches the very next request`、`the assembly path opens no file…`、`deleting the user layer file …`、`a user file corrupted after mount …`、`the route handler re-reads both layers…` |
| NC-2 | `refreshUser()` 读到坏文件时 `throw`（而不是把该层标为不可用） | `route` fail 2 / pass 46 | `layers: a corrupt user file disables that layer…`（既有）、`a user file corrupted after mount …`（新增） |
| NC-3 | 去掉「读到过又消失」规则（`state.user.present` 恒为 false） | `route` fail 1 / pass 47 | `deleting the user layer file disables it with a reason…` |

三条都是「单独改坏 ⇒ 对应用例变红」，且三次还原后全量均为 `tests 285 pass 285 fail 0`。

## 68. 这条断言覆盖的真机现象，以及它**能/不能**证明什么

### 68.1 被覆盖的现象（能证明的部分）

真机时间线（文件 mtime 全程未变、内容含一条 `ui-e2e-ok` append）：

- `21:42:27` 的回合：该覆盖**生效**；
- 该窗口内负责人执行过一次**被拒绝的导入**（非法文件）；
- `21:52:54` 的回合：该覆盖**不再生效**，而文件未动。

本轮新增的断言能证明的是**「缓存与文件脱节」这一类解释里，属于写路径的那一半不成立**：

1. 四条写路径（含 `handleImport` 的每一个早退/异常分支）在写成功之前都不碰可观察状态；
   被拒绝的导入既不改文件、也不改缓存（运行期 11 例 + 结构性断言）；
2. 即便真的出现过脱节（例如外部改文件而缓存落后），**每个被处理请求开头都会重读两层**，
   所以脱节最多存活一个请求，且该请求失败也照样重读；
3. 装配路径零 IO：脱节不会被「装配时顺手重读」掩盖，也不会在装配中途变化。

### 68.2 不能证明的部分（边界，明确写下）

- **没有复现 `21:42 → 21:52` 那段现象，也不声称找到了它的确切根因。** 本轮的证据只能排除
  「写路径把缓存改坏」与「外部改文件长期不被感知」两类解释。
- 逐条读过四条写路径 + `core/store.js` 的 `writeConfigsAtomically` 后，**能构造出来的脱节方向
  是「旧覆盖继续生效」（stale cache），不是「覆盖停止生效」**。上面那次观测的方向恰好相反。
  因此若真因属于后者，它不在本轮覆盖的范围内 —— 可能的方向（均**未验证**、仅列作后续排查线索）
  包括：`frozen` / `complete` 判定、`?session=` 对应的 scope 或工作区解析变化、
  工作区层同名覆盖（工作区层优先）在某一回路合下胜出、以及那次回合的 preset 组合与 `21:42` 不同。
- 前提是「文件确实未变」这一点来自人的观测（mtime/哈希一致），本轮**未**取得该文件的独立证据
  （没有文件快照、没有那一轮的真实 prompt 原文），所以时间线本身按外部输入对待。
- 真机复跑（页面刷新后改文件即生效、改坏即 disabled、改回即恢复）**未做**：本轮全部为离线断言，
  真机验收点仍由主管在集成检查点执行。

### 68.3 顺带读到的一份同时期证据（只读，未改未删）

主工作树根下有一份**未跟踪**文件 `dsh-prompt-setting-2026-09-28T13-41-32-354.json`
（mtime `2026-09-28 21:43:12`，**非本轮产生**，本轮只读它）——正是那次真机会话里导出的文档：

- `exportedAt 13:41:32.354Z`（本地 `21:41:32`，即覆盖仍生效的窗口内）；
- `user`：`enabled: true`，唯一覆盖 `ui-e2e-ok:append`；
- `workspace`：`enabled: true`，`overrides: []`。

**它能说明的**：21:41:32 时刻，一次经真实路由的导出解析到了工作区层（`enabled: true` 要求
`?session=` 能解析出可读的工作区），而**那个工作区层当时没有任何覆盖**；用户层当时确实只有那一条
append。**它不能说明的**：导出结果不等于 `21:52:54` 那一轮装配的输入，工作区层按 session 解析，
那一轮的 session/root 未必相同。所以这条证据**既不支持也不排除**「工作区层同名覆盖胜出」
（§68.2 列出的待排查方向之一），只是把「21:41 那个 root 下不存在工作区层覆盖」钉成了事实。

## 69. 本轮明确**没有**做的事

- 没有改 `client.js` 与 `test/client.test.mjs`（并行 attempt g-006 正在改，避免冲突）；
- 没有改 `core/**` 任何内核语义（`applyOverrides` / `mergeLayers` / 校验 / 迁移 / 历史 / diff 全未动）；
- 没有引入文件监听（inotify/`fs.watch`）、定时器或轮询；刷新只发生在请求路径上；
- 没有新增依赖或构建步骤（`package.json` 未动）；
- 没有改 `PUT` / `DELETE` / `import` 的响应体与状态码（Revision 5 只改「何时重读」与
  一层「文件消失」的 `enabled`/`reason` 取值，字段集合与既有形状不变）；
- 没有为了负向对照之外的原因临时改坏源码；三次改坏均从 `/tmp` 备份还原并复跑全量确认；
- 没有写任何真实 `~/.dsh/prompt-setting/`（所有测试仍用 `DSH_HOME` 指向临时目录）；
- 没有自行 `git worktree add` / `branch` / `checkout` / `merge`，只在专属 worktree 内提交；
- 没有安装/启用插件、没有重启 `dsh web`、没有改 DSH 安装包或 profile。
---

# 阶段一 C · 第五轮（g-006）：编辑面板交互重构 —— 把耦合参数拆成两条入口

## 70. 问题与根因（负责人真机反馈）

编辑面板把**段名（可编辑输入）**与**动作（replace / hide / append 分段控件）**做成两个互相独立的控件，
但二者语义上强耦合：`append` 必须配**未注册**段名，`replace` / `hide` 必须配**已注册**段名。
用户只能靠摸索凑合法组合，可行性只能在**保存前**（也就是已经点下去之后）才被拦住。
第四轮的修复（§38/§39）把「不会生效的保存」拦住了，但它拦在**事后**：交互层仍然允许拼出非法组合。

## 71. 修法：三层，由外向内收窄

| 层 | 作用 | 位置 |
| --- | --- | --- |
| 入口层（结构） | 入口决定「能选什么」，非法组合**不可产生** | `editorRoute` / `editorActions` / `openEditor` / `openAppend` / `setAction` / `setName` |
| 即时层（live） | 边输入边说明为什么保存被禁用 | `entryFeedback` + `data-warning="entry-feedback"` |
| 兜底层（defensive） | 既有保存前可行性校验**原样保留**，仍是写入前最后一关 | `overrideFeasibility` + `save()` 内重复检查 |

- **入口 1「编辑已有段」**：点分段行的「编辑」→ `mode='edit'`、`nameLocked=true`、
  `editorActions('edit') === ['replace','hide']`；动作只有这两个 tab，`replace` 为默认
  （若该段已存的是 `hide`，则沿用 `hide`，见 §72.2）。
- **入口 2「新增一段」**：分段列表头部的独立按钮 `data-action="append-new"` → `mode='append'`、
  `nameLocked=false`、动作恒为 `append`，界面上**没有动作控件**（`data-role="action-fixed"` 是事实陈述，
  不是可点的控件），并明示「必须是当前未被注册的段名」。
- **即时反馈**：新增入口里输入已注册段名 ⇒ 立刻出现 `data-warning="entry-feedback"`
  （`data-feedback-code="name-already-present"`）并**禁用保存**；不需要先点保存。
  空名同理（`missing-name`），否则「刚打开面板」这个正常中间态会被兜底卡片吓一跳。
- **兜底**：`overrideFeasibility` 一字未改，仍在 `save()` 里把关；它的**卡片**只在
  「两条入口都产不出的状态」下渲染：①入口契约被破坏（动作不在该入口集合内）；
  ②面板开着时世界变了（段名离开了 incoming 装配）。

## 72. 与 brief / goal.md 的差异及理由（都写在这里，不藏）

### 67.1 第三种呈现：`edit-override`（分段行自己路由，不是第三个用户入口）

行上的「编辑」按钮由**行**决定打开哪个呈现（`data-entry` 标记）：

- 段名**在** incoming 装配里（`registered` / `downstream-added`）⇒ 入口 1（replace / hide，段名只读）；
- 段名**不在** incoming 里（`appended` = 本插件自己的 append，或 `unmatched-override` = 无目标的覆盖）
  ⇒ 以**同名 append 重存**，此时名字与动作都由该覆盖本身决定，用户无从选错。

理由：`incomingNames` 故意**不**把本插件自己的 append 算进来（§39，upsert 语义）。
所以 `extra:appended` 这类行如果走入口 1，`replace`/`hide` 一定被 `section-not-present` 拦住——
那会让**正常路径**撞上兜底卡片，既违反 brief 要求 4，也等于删掉「改自己 append 段的文本」这个既有能力。
把它路由到能重存它的入口，是唯一既不产生非法组合、也不丢能力的做法。
副作用是把旧用例「an empty name set does not crash the validation」（对 `ghost:section` 先 replace 被拦、
再切 append）改写成新交互下的等价断言，覆盖未削弱（见 §75）。

### 67.2 入口 1 的默认动作：`replace`，但不静默改写已存的 `hide`

`openEditor` 的默认是 `replace`；只有当该段**当前存的覆盖动作本身就在 `{replace, hide}` 里**时才沿用
（即已存 `hide` 的段打开时选中 `hide`）。brief 的「默认 replace」在**无覆盖的普通段**上逐字成立
（§75 有断言），而沿用已存 `hide` 避免了「点开 → 保存」把隐藏段悄悄变成替换——那是新增的静默改写，
比不满足字面默认更糟。

### 67.3 `save()` 里多一条契约外动作守卫

入口已经决定动作，所以 `editor.action` 不在 `ACTIONS` 内只可能是契约外状态：
此时按 `unknown-action` 拒绝写入，而不是按 replace 语义去猜（既有 `error.unknown-action` 文案，未新增 i18n）。
`ACTIONS` 因此仍是活常量，不再是被重构挤掉的死代码。

## 73. 机器可读标记（新增，全部可断言）

| 标记 | 位置 | 含义 |
| --- | --- | --- |
| `data-editor-entry` | 编辑面板 | `edit` / `append-new` / `edit-override` |
| `data-editor-mode` | 编辑面板 | `edit` / `append` |
| `data-editor-name-locked` | 编辑面板 + 名字输入 | 段名是否只读 |
| `data-editor-actions` | 编辑面板 | 该入口实际可选动作，逗号分隔（`replace,hide` / `append`） |
| `data-editor-meta` / `data-editor-origin` / `data-editor-overridable` | 编辑面板（入口 1） | 来源层与是否可覆盖 |
| `data-role="name"` 的 `readOnly` / `data-name-locked` | 名字输入 | 只读与否 |
| `data-role="name-hint"` / `data-role="entry-hint"` / `data-role="action-hint"` | 编辑面板 | 规则说明（未注册段名 / 重存本覆盖 / 动作固定） |
| `data-role="action-fixed"` + `data-fixed-action` | 编辑面板 | 固定动作的事实陈述（无动作控件） |
| `data-warning="entry-feedback"` + `data-feedback-code` | 编辑面板 | **即时**反馈（`name-already-present` / `missing-name`） |
| `data-entry` | 分段行的编辑按钮 | 该行会打开哪个入口 |
| `data-action="append-new"` | 分段列表头部 | 入口 2 的可达点 |

既有标记全部保留：`data-region="editor"`、`data-editor-name`、`data-warning="override-blocked"` +
`data-block-code`、`data-warning="edit-disabled"` / `edit-uncertain` / `workspace-layer-disabled`、
`data-editor-error`、`data-role="text"` / `order`、`data-sections-total` / `data-sections-shown`、
`data-action="save"` / `cancel`、`data-tab-key="action"` / `"editor-layer"`。

### 68.1 i18n 增删（zh/en 键集合始终相同，既有 parity 用例把关）

- **新增 15 键**：`editNameLocked` / `editNameLockedHint` / `editOriginLabel` / `editOverridableLabel` /
  `appendEntry` / `appendHeading` / `appendUntitled` / `appendName` / `appendNameHint` /
  `appendActionFixed` / `appendActionHint` / `editOverrideHeading` / `editOverrideHint` /
  `feedbackNameRequired` / `feedbackNameTaken`。
- **删除 1 键**：`editName`（「段名（覆盖目标）」）。它原来的唯一消费者是那个「可编辑段名 + 独立动作」
  的旧面板；拆成两条入口后名字标签由 `editNameLocked` / `appendName` 取代，留着就是死键。
  全仓（含 `test/`、`NOTES.md`、`CONTRACT.md`）无引用，删除不涉及契约。

## 74. 自测证据（工作树内执行）

单行结构化概要：

- `evidence: suite=node --test (packages/dsh-prompt-setting) passed=281 failed=0 exit=0 ms=4475 diff=client.js+317/-34,test/client.test.mjs+280/-59,NOTES.md+176/-0`
- `evidence: suite=node --check client.js exit=0`
- `evidence: suite=npm_config_cache=/tmp/npm-cache-probe npm pack --dry-run total files=13 (无测试目录/无新增文件)`

断言命令与结论：

- `node --test`（在 `packages/dsh-prompt-setting/`，Node v24.13.1）⇒ `tests 281 / pass 281 / fail 0`，
  基线 276 项全部保留且全绿（client 套件 77 → 82）。
- `node --check client.js` ⇒ 退出码 0。
- `npm_config_cache=/tmp/npm-cache-probe npm pack --dry-run` ⇒ 13 个文件，与改动前清单一致，
  未把 `test/` 或任何新文件带进包。

## 75. 本轮新增/改写的测试（client 77 → 82）

新增或改写（`test/client.test.mjs`）：

1. `the edit entry locks the name and offers only replace/hide` — 入口 1：`data-editor-actions='replace,hide'`、
   tab 集合恰为 `['replace','hide']`、无 `data-role="order"`、名字输入 `readOnly` 且**改写不了**、
   来源/可覆盖标记、无兜底卡片、无即时反馈。
2. `the add entry is a separate, reachable entry whose action is fixed to append` — 入口 2 可达性、
   `data-editor-actions='append'`、`data-role="action-fixed"`、**零个动作 tab**、未注册段名提示、
   名字输入可编辑。
3. `the edit entry defaults to replace and mirrors an existing hide` — 默认 `replace` 有断言；
   已存 `hide` 的段打开即 `hide` 且不渲染文本域。
4. `neither entry reaches the pre-save check on a normal path` — **正常路径不触发兜底**：
   replace / hide / append 三条合法路径各写成功一次，全程 `override-blocked` 卡片数为 0。
5. `a registered name in the add entry is reported immediately, and the write is blocked` —
   **重名即时反馈** + 保存禁用 + **程序化点击仍 0 写入且给出原因**（兜底在异常态生效）；
   改名后反馈消失、保存恢复可用。
6. `a name another plugin added is fed back immediately as well` — downstream-added 名同理。
7. `an empty name in the add entry is refused locally as missing-name` — 空名即时提示 + 兜底原因。
8. `the pre-save check still fires when the world moves under an open panel` — 面板开着时快照里段消失 ⇒
   兜底卡片 `section-not-present` + 阻止写入 + 给出原因（**这是兜底卡片唯一可达的正常/异常路径**）。
9. `an own-override row is edited through the entry that can re-save it` — `ghost:section` 行
   `data-entry="edit-override"`、动作固定 append、名字只读，保存体 `action: 'append'`。
10. `an appended section is re-editable as the append it is` — `extra:appended` 行同样路由到 append 重存，
    文本域带出已存文本（能力未丢）。
11. `the add entry carries a target index, and a bad index is refused locally` — 改写自旧的
    `append carries a target index…`：现在走入口 2；非法 `order` 本地拒绝、合法 `order` 随 PUT 发出。

## 76. 负向对照（逐条单独改坏 ⇒ 跑 client 套件 ⇒ 从 `/tmp` 还原 ⇒ 全量复绿）

每条都是「改一处 → 只跑 `test/client.test.mjs` → `cp /tmp/g006-client-final.js client.js` 还原 →
`shasum -a 256 client.js` 与改坏前逐字节一致
（`57e52feaa78e217266457f7c896e45da6987fa659f88ac89813c9c531e07e3df`）→ `node --check` 通过 →
再跑全量确认 281 全绿」。

| # | 改坏的内容 | 结果 | 变红的用例 |
| --- | --- | --- | --- |
| NC-1 | `EDIT_ACTIONS` 加回 `'append'`（编辑入口又能选 append ⇒ 非法组合复活） | client fail 1 / pass 81 | `the edit entry locks the name and offers only replace/hide` |
| NC-2 | `entryFeedback` 去掉 `name-already-present` 分支（重名不再即时反馈） | client fail 2 / pass 80 | `a registered name in the add entry is reported immediately…`、`a name another plugin added is fed back immediately…` |
| NC-3 | `openEditor` 把 `nameLocked` 置 `false`（编辑入口段名可改） | client fail 3 / pass 79 | `the edit entry locks the name…`、`an own-override row is edited through the entry that can re-save it`、`an appended section is re-editable as the append it is` |
| NC-4 | 同时删掉 `save()` 的可行性守卫与兜底卡片渲染（兜底消失） | client fail 4 / pass 78 | `…reported immediately…`、`…fed back immediately as well`、`…empty name…missing-name`、`the pre-save check still fires when the world moves under an open panel` |

## 77. 未验证项（诚实清单，交给主管在集成检查点裁决）

1. **真机两条路径**：本轮证据全部是离线 vm 单测（含真包/真 Cordis 的宿主半套件未受影响）。
   设置页上「选中已有段 → 编辑 → 段名不可改 → 保存 → 下一轮生效」与
   「新增一段 → 输入已注册段名得即时反馈 → 换新名 → 保存 → 下一轮装配出现该段」
   两条真机路径**未走**，以及 `frozenScope: "global"` + 已选会话下的只读观感。
2. **只读输入的真实观感**：`readOnly` 的 `<input>` 在 primitives 分支由官方 `Input` 渲染，
   离线用例里 `primitives.Input` 是空实现（只验标记与 props 传递），真机上的灰化/焦点行为未验。
3. **`aria-readonly` 的读屏行为**：只做了属性写入断言，没有辅助技术实测。
4. **`edit-override` 的措辞**：该呈现的文案（`editOverrideHint`）是新增的，
   没有经过真机中文阅读体验复核。

## 78. 本 attempt 明确**没有**做的事

- 没有改宿主半（`index.js`、`core/**`），没有改 `CONTRACT.md`，没有改 `package.json`；
  范围严格是 `client.js` + `test/client.test.mjs` + 本节；
- 没有新增运行时依赖或构建步骤，`npm pack --dry-run` 清单不变（13 个文件）；
- 没有安装/启用插件、没有跑 `plugin_manager`、没有重启 `dsh web`、没有改 DSH 安装包、
  没有手改 `~/.dsh/profiles/**`、没有写 `.dsh-graph/**`、**没有写真实 `~/.dsh/prompt-setting/`**
  （测试全部走内存桩）；
- 没有改 `overrideFeasibility` 的语义（仍是写入前唯一的可行性判定），也没有删掉兜底卡片：
  它只是改为在「两条入口都产不出的状态」下渲染；
- 没有删减既有断言来换绿：276 项基线全部保留，其中 6 项与本次交互直接相关的用例被
  **改写**为新交互下的等价（且更严）断言（§75.11 与 §72.1 各说明一处）。

## 79. 构建戳：问题、最小设计与落点（Revision 6）

**问题**（本轮把它变成机器可判）：页面有可能在跑**不是磁盘当前字节**的 `client.js`，而它自己不知情。
两边都「正常工作」，所以「改动没生效」与「页面不是当前字节」在页面上长得一模一样；
本机 `Cmd+Shift+R` 又被 DSH 接管，最自然的人工判别路径也没了。

**先纠正一个被真机推翻的前提（这次返工的原因）**：本节早先写的「已经打开的标签页会一直跑它被加载时
的 `client.js`」是**错的**（至少不是 DSH 0.1.7-rc.2 的常态）。DSH 自带客户端插件 HMR，静态复核
（读安装包源码，`$P` = pnpm 全局安装根下的 `@deepseek-ai/<包>` 目录）如下：

| 事实 | 源码位置（可自行复核） |
| --- | --- |
| 客户端订阅 SSE `/plugins/events`，收到 `{type:"rebuilt", id, rev}` 就 `ctx.modules.entries.reload(id, rev)` | `$P/dsh-client-hmr/lib/client.js`（`EVENTS_ROUTE = "/plugins/events"`；`entries.reload(frame.id, frame.rev)`） |
| `replace()` = `modules.prefetch(id)` → `tearDownEntryFiber(entry)` → `import(id)` → `entry.refresh()` ⇒ **页面无需重载文档即可换新插件代码** | `$P/dsh-client-modules/lib/client.js` |
| 宿主侧：`rebuilt(id)` 取 `rev = artifactRevision(baseline) = framedHash("plugin-artifact", [String(mtimeMs), String(ctimeMs), String(size)])`；**rev 未变就直接 return（不读文件、不发通知）**，变了才 `readFileSync` 重读 bundle 并 notify | `$P/dsh-client-modules/lib/index.js` |

真机实测（主管，2026-09-28 23:48–23:51；改的是集成工作树里被 `web` profile 链接的那份
`packages/dsh-prompt-setting/client.js`）：在 factory 区域**内**改 1 处（注释加 ` [stale-demo]`，
摘要 `63cf17c0` → `77134de7`）后，页面在**无任何操作**下 `data-build` 由 `63cf17c0` 变成 `77134de7`，
而 `performance.timeOrigin` 恒为 `23:36:50` ⇒ 文档未重载、HMR 确实生效。该改动随后已还原
（本轮复核：主工作树 `client.js` 摘要回到 `63cf17c0`、`grep -c stale-demo` = 0、`git status` 干净）。

**因此构建戳的定位收窄为**：正常路径下 HMR 会把新字节毫秒级送进页面；页面落后于磁盘只发生在
**HMR 没做成**（事件流断/被阻断/该页 boot 时通道不健康）或**写入与 `rebuilt` 之间**的窗口里。
三态含义随之更准确：`true` = 正常；`false` = 页面确实不是当前字节（先刷新，仍为 `false` 说明 DSH
没重建/事件流不健康）；`unknown` = 无法比较。`ctime` 也在 rev 里且用户态改不掉 ⇒ 只要文件被写就会
触发换新 ⇒ **HMR 健康时「页面版本已过期」几乎无法靠改文件稳定复现**（两次真机尝试都撞上 `true`
即是此因）。

**最小设计**：不引入构建步骤、不注入哈希、不加依赖。`client.js` 的 factory 正文由一对注释标记界定，
宿主读自己发布的 `client.js` 并对该区域做 32 位 FNV-1a（8 位 hex），在 ping 里以 `clientBuild` 返回；
页面则对**正在运行的**函数源码（`promptSettingFactory.toString()`）做同一算法的指纹，两边一比即知：

| 落点 | 内容 |
| --- | --- |
| `core/build.js`（新增，纯文本无 IO） | `FINGERPRINT_BEGIN/END`、`normalizeBuildText`（去首个 BOM、`\r\n?` → `\n`）、`fingerprintRegion`（标记须唯一且有序，否则 `null`）、`fnv1a32`、`fingerprintOf` → `{hash, size}` |
| `core/store.js`（仍是唯一碰 FS 的模块） | `clientBuildInfo(path)`：`readFileSync` + `statSync` → `{hash, size, mtime(ISO)}`；任何异常、或标记区域不可用 ⇒ `null`，**不抛**、不造指纹 |
| `index.js` | `CLIENT_BUNDLE_PATH = fileURLToPath(new URL('./client.js', import.meta.url))`；ping 响应加 `clientBuild: clientBuildInfo(CLIENT_BUNDLE_PATH)`，**每次请求现场读**（无缓存） |
| `client.js` | factory 由方法简写改为具名函数表达式 `factory: function promptSettingFactory(require) {`；`begin` 紧跟 `{`、`end` 紧贴闭合大括号前（区域覆盖整段正文）；体内内联一份等价纯实现 + `SELF_BUILD`；ping 由 fire-and-forget 改为消费响应 → `setBoot({self, server, pingFailed})`；状态条新增一行构建戳 + 三态；根容器挂 `data-build` / `data-build-server` / `data-build-match`；不等时渲染 `data-warning="client-build-stale"` 段落 |
| `CONTRACT.md` | Revision 6 + 新增 §14（字段、算法、归一化、三态、能/不能声称什么） |
| `README.md` | 新增「构建戳怎么读」小节（三态表 + 三条 `data-*` + 控制台一条命令） |
| `test/build.test.mjs`（新增） | 纯函数：FNV-1a 官方向量、归一化、四种坏标记 ⇒ `null`、区域内改 1 字符 ⇒ 摘要变、真实文件区域覆盖整段 factory 正文 |

**两个必须解释的实现细节**：

1. **标记字面量在 `client.js` 里被拆成两段拼接**（`'/* @build-' + 'fingerprint:begin */'`）。
   原因不是风格：区域要求两个标记各**恰好出现一次**，而内联实现若照抄字面量就会在文件里制造
   第二处标记 ⇒ `fingerprintRegion` 判为有歧义 ⇒ 所有人永久「未知」。拆分拼接让标记文本在文件里
   仍然只出现一次（`test/build.test.mjs` 断言 count === 1）。
2. **`size` 是归一化区域的 UTF-16 code unit 数，不是字节数**。这是两侧唯一能算出同一数值的长度：
   浏览器没有 `Buffer`，而 `readFileSync(path,'utf8')` + `charCodeAt` 能逐位复现宿主侧。
   `client.js` 含中文，字节数与 code unit 数并不相等 —— 如果把 `size` 定义成字节数，两侧就必须
   各自实现一份 UTF-8 编码器（客户端还得手写），这才是真正的脆弱点。契约里已写明这一点。

## 80. 三态与「绝不误报过期」

判定只有一句：**两侧都给出真实 hash 且相等 ⇒ `true`；都给出且不等 ⇒ `false`；其余一律 `unknown`。**
旧宿主（ping 无 `clientBuild`）、宿主文件读不到（`clientBuild: null`）、标记被改坏、ping 失败/网络错误
全部落到 `unknown`，并且**永远不会**渲染 `data-warning="client-build-stale"`。
`unknown` 也有自己的解释段落（`data-warning="client-build-unknown"`，ping 失败时点名是 ping 失败），
避免让「未知」看起来像「没问题」。页面的自身指纹在三种状态下都照样报出（`data-build`）——
页面永远知道自己在跑什么，只有「比较」可能未知。

`false` 的措辞是「页面版本已过期」，但契约里明说了它严格只意味着**两边字节不同**；而这句限定现在
更弱了：HMR 正常时页面几乎不会落后（§79），所以 `false` 要么命中「写入与 `rebuilt` 之间」的窗口，
要么说明这次 HMR 通道没生效。处置按 CONTRACT §14.3：**先刷新页面**；刷新后仍是 `false`，说明 DSH 侧
没有重建/事件流不健康 —— 这不是本插件能修的，也**不得**声称「刷新必然拿到新字节」（那属于 DSH 的
缓存/监视语义，见 §81.6 与 CONTRACT §14.5）。

## 81. 未验证项与「已接受的限制」（诚实清单，交给主管在集成检查点裁决）

1. **「DSH 服务的 `client.js` 区域字节与磁盘一致」尚未在真机抓取 payload 逐字节比对。**
   本轮的等价性证据全部来自 `node:vm`：`vm.runInContext(文件文本)` 之后 `factory.toString()` 的区域
   与文件区域逐位相同（`test/client.test.mjs` 第一条构建戳用例 + `test/build.test.mjs` 的区域用例）。
   追加的**静态复核**（读 `$P/dsh-client-modules/lib/index.js`，第 254/330 行附近）显示传输链上确实
   有改写，但都在区域之外：每个资源 `prepareSource` 剥掉**文件末尾**的 `//# sourceURL=` /
   `//# sourceMappingURL=` 尾巴、必要时补一个换行，`buildComboScript` 用 `;\n` 把多个 bundle
   拼接起来（可执行载荷见 `comboScript`）。⇒ 区域内的文本原样通过，自证摘要仍应相等。
   仍未做的是：真机抓一次浏览器实际收到的 payload，与磁盘区域逐字节对照。
   - 归一化只覆盖**去首个 BOM** 与 **`\r\n?` → `\n`**（这是最可能的改写，且有用例钉住）；
   - 若服务端在**区域内部**做了换行/BOM 之外的改写（压缩、去注释、任何重写），两侧摘要会不等 ⇒
     显示「过期」。方向上这是**可见**的失败（重写永远不会被报成「一致」），但它对本侧不可探测，
     所以列在这里而不是声称已测。
   - **主管补记（2026-09-28，据此把本条从「未验证」升为「区域层面已真机验证」）**：真机观测到
     `data-build-match === 'true'`（两次、路径不同）本身就是等价性证据——`data-build` 是页面用
     **实际执行的** `factory.toString()` 区域算的，`data-build-server` 是宿主读磁盘算的，两者相等
     即「DSH 传输后页面拿到的区域文本 == 磁盘区域文本」（同一 32 位 FNV 相等，仅余 2^-32 碰撞余量；
     静态复核又已排除区域内改写）。两次分别来自：① 文档 boot 时 `buildComboScript` 下发的那份；
     ② 区域内改动后由 HMR `prefetch` 重新取的那份。⇒ 仍缺的只有「整文件逐字节比对」，而它对本结论
     **不必要**（区域之外的任何差异都不进摘要）。
2. **真机三态：`true` 已观测，`false` 不可稳定复现，`unknown` 仍只有离线证据。**
   - `true`：主管真机（2026-09-28 23:48–23:51）在集成副本上看到 `data-build-match === 'true'`，
     `data-build = 63cf17c0`（改动前）；
   - `false`：HMR 健康时**无法靠改文件稳定造出**——改文件会让 rev 变、DSH 随即 rebuilt 并热替换，
     页面自动追上（§79 的真机实测就是这条路）。所以它目前**只有离线证据**：`node:vm` + fetch 桩
     的三条用例（同 hash / 区域内改 1 字符后的异 hash / 无 `clientBuild` 与 ping 失败）；真机上要
     稳定复现，得先让 HMR 通道失效（阻断 `/plugins/events` 或让该页 boot 时通道不健康）；
   - `unknown`：仍仅离线覆盖（旧宿主形态、`clientBuild: null`、ping 失败三种桩）。
3. **`data-build` 是否对所有客户端投影生效未验**：只有 `renderSection` 的根容器与 `renderFailureCard`
   带 `data-build`；页面在「渲染彻底失败」之外的降级路径都属于前者，但真机未逐路径核对。
4. **`clientBuild.mtime` 的实际用途未验**：目前只作为「宿主确实在读这个文件」的旁证暴露出来，
   UI 没有呈现它，也没有基于它做任何判断。
5. **已接受的限制（复核提出，必须明写）：标记区域只覆盖 factory 正文，区域外的改动是假「一致」。**
   这不是未验证项，而是自证式指纹的**固有边界**，写在这里是因为它与上面几条一起决定「这个戳能
   保证什么、不能保证什么」：
   - **精确边界**：`begin` 必须是 factory 体内的**第一条**语句、`end` 必须是**最后一条**，所以
     一切包围代码都在区域外 —— 文件头 51 行注释、`window.__ModuleLoader__.load({`、`id:` 行、
     `factory: function promptSettingFactory(require) {` 行，以及末尾的 `};` / `},` / `});`。
     `test/build.test.mjs` 用「区域必须包含 factory 体首条语句 `const React = require('react');`
     与末条语句 `'prompt-setting: section dictionaries'`」把标记**不会内缩**钉住；
     但没有任何断言能覆盖「函数外的文件内容变了」——这对 `factory.toString()` 结构上不可见。
   - **唯一失败方向**：只改区域外内容 ⇒ 摘要不动 ⇒ 跑旧字节的标签页会误报
     `data-build-match="true"`（假「一致」）。它**不会**造成假「过期」：假过期只可能来自
     区域**内**的改写（§81.1），两者方向相反，互不掩盖。
   - **为什么不能改成「整文件哈希」**：客户端唯一能拿到的自身字节就是 `factory.toString()` 的返回
     （模块加载器只交出函数源码，浏览器侧也没有原文件可读）。要覆盖整文件，标记就必须移到函数**外**，
     而函数外的文本根本不在 `toString()` 里 —— 那会把「自证」直接变成不可能，而不是变得更准。
   - **为什么可接受**：区域外只有注释与包装行；真正有语义的只有 `id` 与 factory 的绑定，
     而改它们属于罕见且**显眼**的改动（会改掉注册顺序/装卸行为，`node --test` 的注册断言也会红）。
     日常改动（组件、文案、路由消费、样式）全部落在 factory 体内，因此这条边界在实践中
     不会吞掉「需要开新标签」的那类编辑。
6. **语义差异（必须明写，不能暗示「刷新必然拿到新字节」）**：我们的 `clientBuild` 是**内容指纹**，
   每次 ping 现场读磁盘；而页面跑的是 **DSH 在最近一次 `rebuilt` 时捕获的 artifact**，其换新触发
   基于**元数据**（`mtimeMs`/`ctimeMs`/`size` 的 framed hash，rev 未变则不读文件、不发通知，§79）。
   于是「写入之后、`rebuilt` 之前」两者可以合法地不一致 ⇒ 此时判「过期」是**正确的**（页面确实不是
   当前文件）；但**刷新页面也可能拿到同一份旧 artifact**（DSH 未重建/监视未触发）⇒ 本插件不得声称
   「刷新必然生效」，这条属于 DSH 的缓存与监视语义。契约侧写在 CONTRACT §14.5，README 的三态表
   也按此改写处置列。
7. **未结案（不得再断言的原因）**：负责人更早那次「编辑面板交互长时间停留在 g-006 之前」的现象，
   本轮**撤回**原先的解释（「因为旧标签页不会更新」——该前提已被 §79 的真机 HMR 实测推翻）。
   目前它只是一个**未结案现象**，新假设空间（都未验证）：①该页 boot 时 `/plugins/events` 通道不健康
   （事件流被阻断/SSE 断线未重连）；②该次改动确实没有触发 rev 变化（例如写入发生在 DSH 监视
   覆盖之外，或安装副本与页面加载的那份不是同一个文件）；③页面加载的是另一份 artifact
   （combo/缓存命中了旧 rev）。**不**再把「旧标签页」当作已证结论；构建戳提供了区分它们的第一个
   观测点（先看 `data-build-match`，再看 `performance.timeOrigin` 是否变化）。

## 82. 自测证据（工作树 `.worktrees/g-008-att-02`，基线 `v0.1.0-test@512fe4c`）

```
$ node --test
ℹ tests 305   ℹ pass 305   ℹ fail 0   （基线 290 ⇒ 新增 15 项：build 8、store 2、route 1、client 4）
$ node --check index.js && node --check client.js && for f in core/*.js; do node --check "$f"; done
（全部 exit 0，无输出）
$ npm pack --dry-run            # npm_config_cache=/tmp/npm-cache-g008
npm notice total files: 14      # 既有 13 + core/build.js；test/ 命中数 0
$ node -e "…fingerprintOf(readFileSync('client.js','utf8'))"
{"hash":"63cf17c0","size":248093}   # 区域 = 整段 factory 正文
$ node -e "clientBuildInfo('/tmp/g008-att-02-does-not-exist/client.js')"
clientBuildInfo(missing) = null threw = null
```

`node --test test/` 在本机（Node **v24.13.1**）不是等价命令：它把 `test/` 当模块解析并抛
`MODULE_NOT_FOUND`（`node --test test` 同样）。规范命令是在包目录下跑 `node --test`（自动发现 `test/`），
`node --test test/*.test.mjs` 亦可。这是运行器行为，与本包无关，已在 README 注明。

独立复算（**不复用被测实现**）出现在三处：`test/build.test.mjs` 用官方向量 + 自己写的
`split` 计数与 `indexOf` 切片；`test/route.test.mjs` 的 `independentBuildFingerprint` 从契约文本重写；
`test/client.test.mjs` 同一函数独立重写，并断言
「vm 内运行实例的自身指纹 === 独立复算的真实文件区域指纹」（`data-build` 与之相等，`size` 也相等）。

## 83. 负向对照（逐条单独改坏 ⇒ 跑套件 ⇒ 从 `/tmp/g008-att-02-bak` 还原 ⇒ `shasum -a 256 -c` 确认逐字节回滚）

| # | 改坏方式 | 结果 | 还原 |
| --- | --- | --- | --- |
| ① | 删掉 `client.js` 的 `/* @build-fingerprint:end */` 行 | **8 红**：build 2（区域覆盖、区域内改字符）+ client 4（自证指纹与三态全部）+ route 2（ping 的现场复算与「不可读 ⇒ null」） | ✅ hash 回到 `a0555365…`，`node --test` 复绿 |
| ② | 区域**内**改 1 字符（`begin` 后第 40 字节，把注释里的 `e` 改成 `y`） | 摘要 `63cf17c0` → `3acb61a7`（`size` 不变 248093）——**指纹确实随内容变**；但该改动下全套件仍 305 绿，原因见下 | ✅ 同 hash 回滚，摘要回到 `63cf17c0` |
| ②′ | 让 `fingerprintOf` 不再跟踪内容（返回常量 hash） | **6 红**：build 3（区域切片即摘要、空区域、区域内改字符）+ route 2（ping 的独立复算与「改文件即变」）+ store 1 | ✅ `core/build.js` hash 回 `2b1b1992…` |
| ③ | 让 `clientBuildInfo` 在读失败时**编造**摘要（去掉 `null` 降级） | **2 红**：store 的「不可读 ⇒ null」+ route 的「删掉 bundle ⇒ `clientBuild:null` 且 200」 | ✅ `core/store.js` hash 回 `c78b8b68…`，复绿 |

**② 为什么单独一条不会变红（必须写明，不能含糊）**：本套件的所有期望值都是**从文件现场复算**的
（没有把真实摘要硬编码进测试），因此「把文件区域改 1 字符」会让被测侧与预言侧**同时**移动 ⇒ 全绿。
这是有意的设计：硬编码真实摘要会让任何一次合法的 `client.js` 改动都炸掉测试，从而很快被人删掉，
那种「会变红」是假的。②因此拆成两半取证：`63cf17c0 → 3acb61a7` 证明**指纹对内容敏感**；
②′（让算法不再跟踪内容）证明**这条敏感性是被断言钉住的**（6 处变红）。
②′ 的日志里 `client.test.mjs` 保持绿是预期：页面用的是 `client.js` 内联的那份实现，
与 `core/build.js` 是**两份独立实现**，宿主侧算法坏掉由 route/store 抓，客户端侧坏掉由 client 抓。

## 84. 本 attempt 明确**没有**做的事

- 没有构建步骤/哈希注入/打包器，没有新增依赖（`package.json` 只被读取，未被修改）；
- 没有改覆盖引擎、没有改既有 REST 语义：唯一契约变更是 ping 新增 `clientBuild`（含一处既有断言
  的字段列表更新，见 §85）；
- 没有安装/卸载插件、没有重启 `dsh web`、没有改 profile、**没有触碰 `~/.dsh/prompt-setting/*`**、
  没有读写真实用户数据（所有测试走临时目录与内存桩）；
- 没有改 `main` 分支，改动全部在 `.worktrees/g-008-att-02`；
- 没有删改削弱既有 290 项断言：只做「契约变更导致的字段断言更新」1 处（ping 的 key 列表）并追加 15 项；
- 没有调用 `cordis_inspect_query`（契约信息来自本包源码与 `CONTRACT.md`）；
- **本 attempt 自己**没有在真机浏览器验证三态与传输字节（见 §81）；真机上 `true` 那一次观测是
  主管在集成副本上做的（§81.2 / §79），本条不据为己有。

## 85. 与 brief / goal.md 的差异及理由（都写在这里，不藏）

1. **`clientBuild` 在「文件可读但标记区域不可用」时也是 `null`**（brief 只写了「读失败为 null」）。
   理由：此时没有任何可信摘要；如果说「文件读到了但 hash 是 null」，要么多一个形状、要么就得造一个
   指纹，而造指纹会被读成「过期」。`null` = 未知 = 三态的第三态，是唯一诚实的答案（CONTRACT §14.2）。
2. **ping 与 snapshot/overrides 的并发关系未变**：brief 要求「ping 改为消费响应」，没有要求改成串行。
   实现里 `sendPing()` 与 `load()` 仍是并发发起（URL 与请求集合都不变，既有「三条路由」断言不动），
   只是 ping 现在被 `await` 并写进 `setBoot`。
3. **`data-build` 额外挂在失败卡片上**：brief 只说根容器要挂三件套。失败卡片没有模型、也拿不到宿主，
   但它同样应该能回答「我是哪个 bundle」——这正是页面坏掉时最想问的问题，所以那里只挂 `data-build`。
4. **`size` 的定义写死为 UTF-16 code unit 数**（brief 只写 `size`）。理由见 §79.2；这属于把 brief 的
   模糊处说清楚，而不是改需求。
5. **`size` 没进 UI**：状态条只呈现两个 hash 与三态结论；`size`/`mtime` 留在 ping 响应里供机器读取
   （UI 上加长度只会增加噪声）。
6. **新增了一条「ping 现场读、不缓存」的端到端用例**（brief 只要求 route 用例「独立复算」）。
   做法是把整包复制到临时目录再 `import` 其 `index.js`，于是可以真的改那个副本的 `client.js`、
   甚至删掉它，从而证明「两次 ping 之间改文件 ⇒ 摘要变」「文件不可读 ⇒ `clientBuild:null` 且 200」。
   这是本轮唯一「比 brief 多要一点」的测试，理由是「不缓存」是本目标的核心断言，用 store 单测间接
   证明不如用路由端到端证明。

## 86. 第三次返工：真机推翻「旧标签页」前提（只改文档）

复核在真机验证过程中推翻了我们写进文档的一个**一般陈述**，本轮只改 `CONTRACT.md` / `NOTES.md` /
`README.md`（`client.js`、`core/**`、`test/**` 一字未动，摘要仍是 `63cf17c0` / `248093`）。

- **被推翻的**：「已经打开的标签页会一直跑它 boot 时的那份 `client.js`」。
  DSH 0.1.7-rc.2 自带客户端插件 HMR（`/plugins/events` SSE → `entries.reload(id, rev)` →
  `replace()` = prefetch → tearDown → import → refresh），文件一被写、rev 一变就会热替换，
  **无需重载文档**；主管真机实测（§79）已记录 `data-build` 在无操作下从 `63cf17c0` 变成 `77134de7`
  而 `performance.timeOrigin` 不变。
- **改成的表述**：页面落后于磁盘只发生在 **HMR 没做成**（事件流断/被阻断/该页 boot 时通道不健康）
  或 **写入与 `rebuilt` 之间**的窗口；构建戳三态的处置随之改写（`true` = 正常；`false` = 先刷新，
  仍为 `false` ⇒ DSH 侧未重建/事件流不健康；`unknown` = 无法比较）。落在 CONTRACT §14.1/§14.3、
  README「代码改动怎么生效」与三态表、NOTES §79/§80。
- **新增的语义差异**：`clientBuild` 是**内容指纹**（每请求读磁盘），页面跑的是 **DSH 在最近一次
  `rebuilt` 捕获的 artifact**（触发基于 `mtime/ctime/size` 的元数据，rev 未变则不读不发通知）。
  「写入后、`rebuilt` 前」两者可以合法不一致 ⇒ 判「过期」正确；但**刷新也可能拿到同一份旧 artifact**
  ⇒ 不得声称「刷新必然拿到新字节」。落在 CONTRACT §14.5、NOTES §81.6、README 三态表下的说明。
- **顺带收回一条旧解释**：负责人早先那次「交互长时间停留在 g-006 之前」的现象，不再断言
  「因为旧标签页不会更新」（前提已推翻），改为**未结案**并列假设空间（§81.7）。
- **顺带补一条静态复核**：传输链上的改写（`prepareSource` 剥 `sourceURL`/`sourceMappingURL` 尾巴、
  必要时补换行；`buildComboScript` 以 `;\n` 拼接）全部落在标记区域**之外** ⇒ 区域内文本原样通过；
  真机 payload 逐字节比对仍未做（§81.1）。

---

# 阶段一 C · 第六轮（g-009）：把「查看范围」树做成标准 ARIA 树（只动 client.js 渲染 + 测试 + 文档）

## 87. ARIA 树语义修正：`tree > treeitem + group > treeitem`

### 87.1 改动前的真实姿态（自己读代码确认，不照抄 brief）

- `role="tree"` 的**直接子项是每个工作区的裸 `div` 包裹层**（`scopeGroupElement` 的返回值
  `h('div', { key: 'g:'+key, style: {gap:1} }, nodes)`），包裹层里才是 `role="treeitem"` 的折叠行
  和会话行 ⇒ 实际形状是 `tree > div > treeitem`。标准树要求 `tree` 的直接子项只能是
  `treeitem` / `group`，这一条**不成立**（长期记忆里那条「已知未闭合」项说的就是它）。
- 折叠行**本来**就是 `role="treeitem"`（带 `aria-expanded`、`data-expanded`、Enter/Space、文件夹图标列、
  hover/focus 环），会话行也**本来**就是 `role="treeitem"` + `aria-selected`：缺的不是角色，而是
  **层级**（两者都没有 `aria-level`，也没人把「工作区」与「会话」的从属关系说清楚），以及
  `tree` 自己没有可访问名。
- 扁平降级分支（无 `useWorkspaces`）本来就是 `role="listbox"` + `role="option"`：角色自洽，
  只是 `listbox` 没有可访问名。

### 87.2 改成什么（`client.js`，函数级）

- `scopeGroupElement` → **`scopeGroupParts`**，返回 `[header, group|null]`：
  - **header**：`role="treeitem"`（不变）+ **新增 `aria-level: 1`**；`data-role="group-toggle"`、
    `data-scope-group`、`data-expanded`、`data-scope-contains-current`、`data-hover`/`data-focus`、
    `aria-expanded`、`aria-label`、`tabIndex`、样式、`onClick`/`onKeyDown`/`onFocus`/`onBlur` 与子节点
    （文件夹图标列/caret/label/path/count）**逐字不变**；只有 `key` 从 `'head'` 变成 `h:<key>`（因为
    它现在与 group 同级）。
  - **group**：**新增** `role="group"` + `aria-label` = 该工作区标题（未分组桶 = `未分组`/`Ungrouped`）；
    只有该工作区**确实有子行**时才渲染（关着的组不留一个空 group）。
  - **会话行**：`role="treeitem"`（不变）+ **新增 `aria-level: 2`**（`aria-selected` 早就有）。
- `scopeTreeElement`：`scope.groups.map(...)` → **`flatMap(...)`**，于是 `tree` 的直接子项正好是
  `treeitem`（工作区）与 `group`（其会话）；`tree` 新增 `aria-label`（复用 `sessionHeading`
  的 zh/en 文案，未新增词典键）。
- 扁平降级：`listbox` 新增同一个 `aria-label`；**不改角色、不加 `aria-level`**（取舍见 87.5）。

### 87.3 为什么 group 是 header 的兄弟，而不是 APG 里那种「group 嵌在 treeitem 内部」

- 折叠目标是**整行**（`onClick`/`onKeyDown` 都在 header 上，文件夹图标列也触发同一个 toggle，
  靠 `stopPropagation` 保证一次点击只翻一次）。若把会话行塞进 header 内部，点任一会话都会冒泡成
  一次折叠/展开，focus 环也会罩住全部子行 ⇒ **行为与观感双变**，直接违反硬约束。
- 「header 内层再套一层行 + 外层 treeitem 外壳」也不行：focus 环要么落到外层容器上（观感变），
  要么 treeitem 本身不可聚焦（语义反而更差），而且 `data-scope-group` 的唯一性会被两个节点争。
- 因此按 brief 明确写下的形状实现：**`tree` 的直接子项为 `treeitem` / `group`**，group 紧随它所属的
  工作区节点之后。未使用 `aria-owns` 把 group 声明给前面的 treeitem：需要稳定 id（本包目前不用
  `useId`/`aria-labelledby`，引入新 hook 依赖有风险），且不同 SR 对待 `aria-owns` 的差异较大 ——
  这条列进未验证项（87.6），不假装已经解决。

### 87.4 零观感变化的机械保证（可断言）

| 结构 | header→首行 | 组间 | 组内行间 |
| --- | --- | --- | --- |
| 旧：`tree{gap:2} > 包裹层{gap:1}` | 1px | 2px | 1px |
| 新：`tree{gap:2} > header`、`tree{gap:2} > group{gap:1, marginTop:-1}` | 2px + (−1px) = **1px** | 2px | 1px |

`tree` 与各行的**任何既有样式值都没改**；只是新建的 group 元素带 `gap:1`（等价于被它取代的旧包裹层）
与 `marginTop:-1`（抵消 `tree` 的 `gap:2`）。这两个值被新增测试钉住，免得以后有人改了 `tree` 的 gap
却以为「观感没变」。另外组内行间、`显示更多`/`隐藏 N 条`提示的间距都还在同一个 `gap:1` 容器里 ⇒ 不变。

### 87.5 扁平降级路径的取舍（brief 要求二选一，这里选「明确不宣称树」）

**选「不宣称树」**：降级分支继续 `role="listbox"` + `role="option"`，补一个可访问名，条目**不加**
`aria-level`。理由：降级分支没有工作区分组，只有一层被 `SESSION_MATCH_LIMIT` 截断的搜索结果；
套 `tree` 就必须给每行编一个层级（只能是 1），而 `tree` 里的「level 1」意味着根节点、可展开，
这里的行是搜索结果、不可展开 —— 收益为零而会误导 SR。测试把这条取舍钉死：扁平路径下
`role=tree`/`treeitem`/`group` 计数全为 0，且 option 上不存在 `aria-level`。

### 87.6 未验证项（诚实清单）

1. **真机屏幕阅读器（VoiceOver）未测**：本轮全部证据来自渲染树断言 + 311 项自动化测试；
   「SR 的播报顺序、是否会因为 group 是兄弟而非子节点而改变层级播报」**没有实测**。
2. **`aria-owns` / DOM 内嵌 group 未采用**（见 87.3）：部分 SR 可能不把同级 group 视为前一
   `treeitem` 的子级；实际层级靠 `aria-level` 兜底，真机未确认。
3. **`aria-setsize`/`aria-posinset` 未加**（目标描述里本就是可选项）：列表是**窗口化**渲染
   （每组 10 行起、`显示更多`到 50、全局 100 行上限、超出报「还有 N 条」），`aria-setsize` 会与实际
   可导航项数不符，宁可不宣称。
4. **像素级观感等价未截图对比**：87.4 是「按样式值推导 + 断言钉住」，不是像素 diff；
   `marginTop:-1` 在真机上的最终像素结果未逐像素校验。
5. 树节点上的 `aria-level` 是**我们写死的 1/2**（不是 SR 从嵌套推导出来的），这是有意为之：
   结构的真实深度就是两层，写死才与 DOM 一致（测试同时断言了嵌套链）。

### 87.7 证据（全部在 `.worktrees/g-009-att-01` 内执行）

```
$ node --check client.js && node --check test/client.test.mjs
（exit 0，无输出）
$ node --test                       # 包目录，自动发现 test/
ℹ tests 311   ℹ pass 311   ℹ fail 0   （基线 305 ⇒ 新增 6 项，全部在 test/client.test.mjs 的
                                       `#region g-009`；既有 305 项未删、未改、未削弱）
$ npm pack --dry-run                # npm_config_cache=/tmp/g009-npm-cache（本机 ~/.npm 有 root 属主文件，
                                    #  默认缓存会 EPERM；用临时缓存绕开，与代码无关）
npm notice total files: 14          # 与基线一致：仍只有运行时文件，test/ 命中 0
```

新增 6 项断言（都在 `test/client.test.mjs`，遍历**渲染出来的**树，不读源码字符串）：

1. `the「查看范围」tree is a standard ARIA tree`：`role="tree"` 且有名；直接子项只有
   `treeitem`/`group`（形状 `[treeitem w-alpha, group Alpha repo, treeitem w-beta, treeitem '']`）；
   每个 `group` 都有 `aria-label`（无名分组检测）；工作区节点 `aria-level=1` + `aria-expanded`，
   会话行 `aria-level=2` + `aria-selected=boolean`；**嵌套链**断言（level 1 的链为空、level 2 的链
   恰好是 `['group']`，中间插任何东西都会让链多一项 ⇒ 变红）；并对 `tree{gap:2}` /
   `group{gap:1, marginTop:-1}` 做间距等价断言。
2. 开合一个工作区：Enter 后出现 **新的、有名的** group（`beta-dir`）且行都是 level 2；Space 收起后
   该 group 消失（**不留空 group**）。
3. 搜索态形状不变：只留生存工作区的 `[treeitem, group]`；`Beta` ⇒ `beta-dir`；`Loose` ⇒ 未分组桶
   `['treeitem'(''), group(未分组)]`；同时断言「遍历得到的行集合 === 既有 helper 读 marker 得到的行集合」。
4. 没有任何工作区时：唯一桶仍是**有名 group**（`未分组`），6 个会话仍全是 level 2。
5. `显示更多`动作行：不是 treeitem、也不是 `tree` 的直接子项，而是**它的 group 内**的普通按钮；
   同组内的行数 = `SCOPE_GROUP_PAGE`(10) 且全是 level 2。
6. 扁平降级：`tree`/`treeitem`/`group` 计数 0，`listbox` 有名，option 上没有 `aria-level`。

### 87.8 负向对照（逐条「改坏 ⇒ 红 ⇒ 还原 ⇒ 绿」，`shasum -a 256 -c` 逐字节确认回滚）

| # | 改坏方式（只改 `client.js`，改完立刻还原） | 结果 | 还原 |
| --- | --- | --- | --- |
| ① | 会话行 `role: 'treeitem'` → `role: 'option'` | **5 红**（新增 6 项里除「扁平降级」那项外全红：角色集合、层级、嵌套链、形状断言命中） | ✅ `773b8ca3…` 逐字节回滚，6/6 复绿 |
| ② | `flatMap` → `map(h('div', …))`，在 `tree` 与 `treeitem` 之间插裸 `div` 夹层 | **5 红**（直接子项断言 + 嵌套链断言命中） | ✅ 同上 hash 回滚，复绿 |
| ③ | 去掉 group 的 `aria-label`（造出无名分组） | **5 红**（无名分组检测命中） | ✅ 同上 hash 回滚，复绿 |

- 「扁平降级」那项在 ①②③ 下**保持绿**是预期：它断言的是另一条分支（`role="listbox"`），
  与被改坏的树渲染无关 —— 这也顺带证明新增断言**没有**用「整页快照」这种会连坐的写法。
- 还原后 `git status --porcelain` 只有本 attempt 预期修改的文件（无残留 `client.js` 半成品、
  无未跟踪文件、无 `.tgz`）。

```
evidence: suite=client(node --test, packages/dsh-prompt-setting) passed=311 failed=0 exit=0 ms=7885 diff=2f/+321/-8 commit=2fac4d9
```

（该 commit 只含 `client.js` + `test/client.test.mjs`，即被验证的代码与测试本身；本 NOTES 与 README 的
文档改动在其后的提交里，不改任何被测字节。）

### 87.9 本轮明确**没有**做的事

- 没有改分组/排序/可见性规则，没有碰 `SCOPE_GROUP_PAGE/SCOPE_GROUP_MAX/SCOPE_TOTAL_MAX`/
  `SESSION_MATCH_LIMIT`/`SCOPE_GROUP_LIMIT`，没有碰搜索语义与分页边界；
- 没有改任何样式值、没有改视觉（文件夹图标列、caret、色条 + ✓、hover/focus 环）与交互行为
  （↑↓/Enter/Space/Esc、点行、点图标列各一次 toggle）；
- 没有改既有 `data-*` 标记，没有删改削弱既有 305 项断言（本轮**只增 6 项**）；
- 没有动 `core/**`、`index.js`、`package.json`、`cordis.patch.yml`；`CONTRACT.md` 里本来就没有树的
  ARIA 描述（已 grep 确认），故无需同步、也无漂移；
- 没有改 zh/en 词典键（`aria-label` 复用既有 `sessionHeading`，既有词典 parity 用例仍绿）；
- 没有调用 `cordis_inspect_query`；没有触碰 `~/.dsh/prompt-setting/*`、没有重启 `dsh web`、
  没有装/卸插件、没有改 profile、没有改 `main`；
- 没有做真机 SR 验证、没有做像素截图对比、没有加 `aria-owns`/`aria-setsize`/`aria-posinset`
  （见 87.6）。

## 88. 独立 profile 以 tarball 安装验证（g-011，2026-09-29，主管本人执行）

**为什么做**：发布前最后一块缺口。此前「可发布 npm」的安装证据只有「以 `link:` 装入本机 web
profile」，长期记忆里如实记为「未在独立 profile 安装验证」——别人拿到 tarball 能不能装上并挂起来
没有证据。本次用**全新 profile**（`g011`，从官方 web 模板初始化）真装一次，全程不碰当前 web
profile 与 `~/.dsh/prompt-setting/` 用户数据。

**步骤与证据**

| # | 命令 / 动作 | 结果 |
| --- | --- | --- |
| 1 | `npm pack`（包目录） | `dsh-prompt-setting-0.1.0.tgz`，206,799 B，**14 条**，sha256 `4053664ab8b6afb8…f81eaa9` |
| 2 | `dsh --profile g011 --from-default-profile web --dump-config` | 从官方 web 模板初始化出独立 profile |
| 3 | `dsh plugin --profile g011 add <tarball>` | 装为 `file:` 依赖，并**自动**把 `dsh-prompt-setting` 追加进该 profile 的 `dsh.profile.bundles` |
| 4a | `dsh --profile g011 --dump-config` | 组合树出现 `# == dsh-prompt-setting` / `- id: prompt-setting` / `name: dsh-prompt-setting` ⇒ 包 patch 生效、条目挂上 |
| 4b | 该 profile 下 `import('dsh-prompt-setting')` | 解析到 `profiles/g011/node_modules/dsh-prompt-setting/index.js`；`apply` 为函数；`inject` 恰为 `["webServer","connection","systemPrompt"]` |
| 4c | 装进去的 `client.js` 摘要 | `63cf17c0` / size `248093` —— 与仓库那份**逐字节同源**（tarball 里就是同一份字节） |
| 5 | `dsh --profile g011 --port 3099 --host 127.0.0.1` 起独立 GUI | 负责人目视：**Prompt 节出现**、**构建戳「与宿主一致」**、段列表正常、无错误横幅 |
| 6 | 清理 | 停止实例、删除临时 profile 与 tarball |

**零影响证明**：当前 web profile 的 `package.json` / `cordis.patch.yml` 在验证前后哈希逐字节一致
（`bfa8056f478b…` / `cd76ce2bd7c6…`）；3080 实例 pid 未变（**未重启**）；仓库 `git status` 干净。

**坑（写给后来者）**

- `dsh --profile g011 web --port 3099` 会报 `too many arguments. Expected 0 arguments but got 1: web`
  —— profile 自身声明了要跑的应用；正确写法是 `dsh --profile <name> --port <port>`（app 参数直接
  跟 launcher 参数）。
- 该实例启动时**会自动打开默认浏览器**（`--no-open` 可关）。
- 带 `?token=` 的 URL 对 `/prompt-setting/*` **仍是 401**：信任栅栏不看 URL token，只有页面自身的
  连接能过 ⇒ 这一层**无法用 curl 免浏览器验证**，目视检查是必需品。
- **结论：tarball 安装路径成立**（宿主半可解析、可加载、配置树挂载；客户端半在该 profile 的 GUI 可用）。

**本次仍未验**：该 profile 下跑真实对话回合的装配行为（本次只验安装与挂载）；`npm publish` 到
registry 未执行（人工 gate）。


---

## 89. 英文渲染横扫：测试桩按语言渲染 + en 全分支断言（g-010，2026-09-29）

**缺口（为什么需要这条）**：`test/client.test.mjs:934` 已断言 zh/en **键位相等**，`:940` 已断言每个错误码
中英文案**互不相同**；但既有用例全部把 `t` 绑在 `dict.zh`（测试桩里的 `dict()` 写死 `.zh`），
**从来没有用 en 词典渲染过页面** ⇒ 绕开 `t()` 的硬编码中文、`t()` 回落到裸 key 字面量，
自动化完全看不见。真机切英文是唯一曝光途径，而真机不可能穷举每一次渲染。

**一、测试桩改动（既有 zh 语义逐字节不变）**

| 改动 | 说明 |
| --- | --- |
| `dict(dictionaries, ns, key, language = 'zh')` | 多一个语言参数，**默认 `'zh'`**；`locale.bind` 的既有调用点行为不变 |
| `makePage({ language })` | `'en'` 时把 `props.t` 绑到注册词典的 `dict.en`；不传 = 老行为 |
| `page.text` | 新增：当前所绑语言的表（en 用例断言期望文案用）；`page.zh` 语义不变，311 条老用例零改动 |

**二、两条新用例（311 → 313）**

1. `client: the english render sweep shows no CJK and no bare key, in any branch`
   —— **34 个场景**，共扫 **10980** 条渲染字符串（含 `placeholder` / `title` / `aria-label` / `alt` / `value`
   这些**会显示文案的属性**，不只 children）。三类断言：
   - **零 CJK**：判据原文 `/[\u4e00-\u9fff]/`，**外加** CJK 标点/全角块 `\u3000-\u303f`、`\uff01-\uff60`、
     `\uffe0-\uffe6`（判据的严格超集）。失败信息给出 `chars`、命中文本、以及最近的 `data-*` 标记链
     （`region=… editor-entry=… tab-value=…`），可直接定位到分支。
   - **无裸 key**：① 含点 key（`error.not-found`）不得作为子串出现；② 标识符 token（`ovUser`、`stBuildStale`）
     只要是词典 key、且不在 **en 文案自身的词表**里，即判泄漏。
   - **词典自身完好**：以 **zh 的键集**遍历，en 侧必须存在、`trim()` 后非空、且值不等于 key 本身。
     删 key / 清空 key / 值等于 key 三种改坏都会红，**即使该 key 没被任何场景的 `copy` 声明覆盖**
     （N3/N4 就是靠这一条变红）。
   - 每个场景另断言 `copy`：指定 key 的 en 文案必须**真的出现在屏幕上**（否则就是「什么都没渲染所以没中文」）。
2. `client: the english sweep really walked every required branch marker`
   —— 把 **59 个 `data-*` 标记**作为**必达清单**断言，少一个就红。覆盖范围因此是**机器检查**的，不是文字承诺：
   `region=sections|filters|full|diff|overrides|history|history-diff|transfer|layer-reset|confirm|editor|session|session-tree|session-list|build|status`、
   `editor-entry=edit|append-new|edit-override`、`build-match=true|false|unknown`、
   `frozen-state=unfrozen|frozen|unknown`、`error-code=not-found|workspace-unresolved|assemble-failed`、
   `phase=empty|loading`、`empty=sections|history|overrides`、`renderer=fallback|primitives`、
   `diff-block=primitives`、`import-plan=true`、`diff-row` / `hd-row`、`render-state=error`，
   以及 **19 个 `data-warning=*`**：`client-build-stale` / `client-build-unknown` / `frozen` / `frozen-unknown` /
   `not-mounted` / `rendered-unresolved` / `scope-degraded` / `scope-archived-hidden` / `scope-truncated` /
   `scope-groups-truncated` / `session-degraded` / `session-no-match` / `full-filtered` / `truncated` /
   `entry-feedback` / `override-blocked` / `workspace-layer-disabled` / `edit-uncertain` / `edit-disabled`。

**三、覆盖的场景（34 条）**

段列表（默认 / 来源筛选 / 筛到 0 行 / 空装配 / 加载中）、全文视图（正文 / 搜索高亮 / 来源筛选 /
超 3000 行截断 / 未解析变量告警）、`base ↔ effective` diff、覆盖视图（覆盖列表 / 无覆盖 / 历史可读 /
历史损坏 / 历史 diff / 无法比较的 diff）、导入导出面板（干跑预览 / 冲突模式 / 被拒导入 / 二次确认 /
应用完成 / 下载成功 / 无下载面 / 整层重置确认）、编辑面板三个入口（`edit` / `append-new` / `edit-override`）
\+ 即时反馈（`entry-feedback`）+ 保存前拦截（`override-blocked`）+ order 非法 + 冻结不确定 + 禁用闸门、
构建戳三态（含 ping 失败）、错误横幅（`not-found` / `workspace-unresolved` / `assemble-failed` / 网络）、
冻结三态、未挂载、会话选择器（工作区树 / 归档提示 / 无匹配 / 扁平降级 / 两类行数上限）、
primitives 渲染分支、渲染失败卡片。

**四、横扫暴露并修掉的问题（3 处，全部属「绕开 `t()`」或「值回显标签」）**

| # | 位置 | 现象（en 渲染实测文本） | 修法 |
| --- | --- | --- | --- |
| 1 | `client.js:3386` 会话选择器「当前」胶囊 | 硬编码**全角冒号**，en 下渲染 `Current：Second` | 复用既有模板 `sessionCurrentLabel`（`fmt(t('sessionCurrentLabel'), { label })`）；**zh 输出逐字节不变** |
| 2 | `client.js:3944` 编辑面板「保存层」标签 | 硬编码**全角括号**，en 下渲染 `workspace layer（Disabled）` | 新增键 `ovWorkspaceDisabled`（zh `工作区级（未启用）` / en `workspace layer (disabled)`）；**zh 输出逐字节不变** |
| 3 | `client.js:3868` 编辑面板「可覆盖」**值** | 值取自 `fYes`/`fNo`，与同行标签 `editOverridableLabel` **同词** ⇒ `Overridable  Overridable`（zh 同样 `可覆盖  可覆盖`）。**负责人真机发现** | 新增**仅供该行**的 `fYesShort`/`fNoShort`（zh `是`/`否`、en `Yes`/`No`）；`fYes`/`fNo` **不动**（段列表行 Tag 用它们是正确的） |

- 新增键共 **6 个**（zh/en 各 3）：`fYesShort`、`fNoShort`、`ovWorkspaceDisabled`。
  独立复算：zh 262→265、en 262→265，**既有键的文案 0 处改动、0 处删除**，两套键集仍完全相等（各 265 + 36 个 `error.CODE`）。
- 唯一 **zh 可见变化**：编辑面板该行由「可覆盖」变「是」（即 #3 的修法本身，属修 bug）。
- 既有用例 `:2559` 因该契约变更更新为断言 `zh.fYesShort`，并**追加**「该行不再等于 `editOverridableLabel`」
  的断言（不是削弱，是更严）。

**五、同类「标签: 值」配对排查（应负责人要求）**

逐点数了所有「标签 + 紧邻值」行：`editOriginLabel`/`originRegistered`、`histLayerLabel`/`ovUser|ovWorkspace`、
`stMounted`/`stMountedOn|Off`、`stBuild`/`stBuildSame|Stale|Unknown`、`stBuildSelf`/哈希、`stBuildServer`/哈希、
`stPath`/路径、`stReason`/原因、`ovReason`/原因、`editLayer`/`ovUser|WorkspaceDisabled` ——
**只有 `editOverridableLabel` 与它的值同词**（已修，见上表 #3）。
另有一处**刻意保留**并记录在案：段列表筛选行的组标签 `filterOverridable`（`Overridable`）与它的三个**枚举选项**
`fAll`/`fYes`/`fNo`（`All`/`Overridable`/`Not overridable`）有一词重合 —— 那是「枚举选项」不是「值回显标签」，
改成 `Yes`/`No` 会同时改掉 zh 文案、且与同组另两个选项（`All`/`Default`）风格不一致，故**不动**。

**六、负向对照（逐条改坏 ⇒ 红 ⇒ 从 `/tmp` 还原 ⇒ 绿；`shasum -a 256` 逐字节确认回滚）**

基线 `client.js` sha256 `a24bb760946d94d20336c191fb2d7c4d66c36cde51f871233bc5e1cea45efced`，
**5 条对照的还原后 sha256 全部等于该值**，还原后 `git status` 只含本 attempt 的两处改动（无残留改坏）。

| # | 改坏内容 | 结果 | 命中的断言 |
| --- | --- | --- | --- |
| N1 | 状态卡标题插入硬编码中文 `` `${t('stateHeading')} 状态` `` | client 套件 92 pass / **2 fail** | `kind: cjk, chars: 状态` + 命中标记链 |
| N2 | 删掉 en 键 `title` | 91 pass / **3 fail** | `every en key must carry its own non-empty copy` |
| N3 | 删掉 en 键 `scopeSelected`（**任何场景的 `copy` 都没声明它**） | 91 pass / **3 fail** | 同上（证明这条网不依赖场景清单） |
| N4 | 把 en 键 `stMountedOff` 清成 `''` | 92 pass / **2 fail** | 同上（空串渲染成「什么都没有」，只有这条网抓得到） |
| N5 | 让一处渲染回落到裸 key：`title: t('scopeSelected')` → `title: 'scopeSelected'` | 93 pass / **1 fail** | `kind: bare-key, key: scopeSelected, text: scopeSelected` |

**七、真机证据（负责人执行，英文界面）**

- 负责人把 DSH 语言切到 **English** 后目视 **Scope / Status / Edit section / Filters** 四个区块：
  文案**完整**、**无裸 key 外露**、布局正常；
- 截图里的构建戳 `Build: Matches the host` / `This tab: 7e5115f5` / `Host: 7e5115f5` 与
  **合并 g-009 后的真实摘要一致**（本 attempt 独立复算该状态：`hash=7e5115f5`、`size=249937`，
  与截图逐位相同 ⇒ 负责人看的确实是本分支的客户端半）。**本 attempt 改动落在指纹区间内，
  合并后摘要变为 `7c48a4b1` / `size=250294`**，下次真机应看到新值且仍为「与宿主一致」；
- 左侧导航的 **`表情包` 属 dsh-meme 插件，不在本包范围**；
- 编辑面板内出现的中文段落是**被编辑的 section 正文**（用户数据），不是 UI 文案；
- 负责人同时发现了上表 **#3** 的「值回显标签」，本轮已修。

**八、未覆盖 / 待验（诚实清单）**

- **真机 English 下的 `Full text` / `Overrides`（历史 · diff · 导入导出）三块本轮未目视** ——
  负责人本轮只看了上述四区块。这三块由本文的**离线横扫**覆盖（含 `data-region=full|diff|history|history-diff|transfer` 的必达断言），
  **真机目视由负责人补看，本 attempt 不声称已验证**。
- **不覆盖**（横扫刻意不管，也不该由本插件负责）：
  1. **原生控件文案** —— `<input type="file">` 的文件选择器按钮、浏览器日期/时间控件等由浏览器本体出字，
     不在本插件的 `t()` 管辖范围；
  2. **DSH 自带 UI 的文案** —— 宿主与其它插件的界面；
  3. **宿主返回的 `message` / `reason` 原文** —— 本插件按契约原样透传（便于排障），**不翻译**；
     它们的语言由宿主决定，横扫里用的是英文 fixture，因此不会把宿主中文误判为本插件泄漏。
- **不覆盖**：真机屏幕阅读器（SR）朗读、真机语言切换的**热替换**时序（横扫用的是桩，不能替代真机）。
- `errTitle`（`请求失败` / `Request failed`）经排查在**所有** `errorBanner` 调用点都被显式 `title` 覆盖，
  **当前渲染不可达**。本轮**不改**（无渲染影响、改它反而要动调用点），只在此记录；键位仍由 `:934` 维持。

**九、自测证据（本 attempt；worktree `.worktrees/g-010-att-01`，基线 `v0.1.0-test@f363b55`）**

```
evidence: suite=node --test(packages/dsh-prompt-setting) passed=313 failed=0 exit=0
evidence: suite=node --test(test/client.test.mjs) passed=94 failed=0 exit=0
evidence: pack=files 14 / test-hits 0
```

| 项 | 命令 | 结果 |
| --- | --- | --- |
| 全量 | `node --test`（包目录） | **313 tests / 313 pass / 0 fail**（基线 311 ⇒ **+2 条新用例**，无删改削弱） |
| 客户端套件 | `node --test test/client.test.mjs` | 94 / 94 pass |
| 打包 | `npm pack --dry-run --cache /tmp/g010-npm-cache` | **14 个文件**，`test/` **命中 0**，package size `220.7 kB`，tarball shasum `1da004675dff2d5864e3cb746e4a98ab8f5a24a8`（本文件定稿后重跑） |
| 词典 | 独立复算（非套件内） | zh 262→265、en 262→265，**既有键 0 改动 / 0 删除**，键集完全相等 |
| 新增键 | — | `fYesShort`(是/Yes)、`fNoShort`(否/No)、`ovWorkspaceDisabled`(工作区级（未启用）/workspace layer (disabled)) |
| 构建戳 | 独立复算 `@build-fingerprint` 区间 | 改前 `7e5115f5` / `249937`（= 负责人截图值）⇒ 改后 `7c48a4b1` / `250294` |

## 90. 编辑已有段改为**行内就地展开**（g-012，2026-09-29，基线 `v0.1.0-test@aed9bc8`）

**缺口（负责人真机报的 UX 问题）**：`renderSection` 把 `editor-slot` 插在视图页签之后、主面板之前
（原 `client.js:5033-5034`），于是点段列表**下面**某一行的「编辑」后，表单渲染在**视口之上**——
列表越长越糟，用户必须手动滚回顶部才看得到自己刚点开的表单。

**一、改动点（函数级；只动 `client.js` / `test/client.test.mjs` / 本文 / 包 `README.md`）**

| 函数 | 改动 |
| --- | --- |
| `editorPlacement(m)`（新增，在 `editorEntry` 旁） | 唯一的「表单该画在哪」判定：`append-new` ⇒ 页面槽位；行内作用域 entry ⇒ 该行在屏（`view === 'sections'` 且过 `passesFilters`）则 `{inline:true,row}`，否则 `{inline:false,row,fallback:'row-hidden'}` |
| `editorFocusRole(editor)`（新增） | 焦点落点：`append-new` ⇒ `'name'`，其余 ⇒ `'text'` |
| `renderEditor(t,m,a,placement,rootRef)` | 新增 2 个参数；根节点在既有 6 个标记之外新增 `data-editor-row` / `data-editor-fallback` / `data-editor-focus`，并把 `ref` 挂到根 `<section>` |
| `sectionRow(t,m,a,section,inlineEditor)` | 多一个「本行的表单」子节点，**渲染在该行容器内、行内容之后** |
| `renderSectionsView(t,m,a,inlineEditor)` | `{row,element}` 只交给 `row === section.name` 的那一行，其他行拿到 `null` |
| `renderSection(t,m,a,rootRef)` | 调 `editorPlacement`；`inline` 时**不再**往 `editor-slot` 推，否则沿用原槽位 |
| 组件（`promptSettingFactory` 内） | 新增 `React.useRef` + 一个焦点 `useEffect` + `editorRootRef`；`renderFailureCard` 兜底路径不变 |
| 测试桩 | hooks double 补 `useRef(initial)`（**纯新增**：既有 hook 顺序与索引不变，313 条老用例零改动） |

**二、与 brief / goal.md 的三处差异（都按代码事实办，不按 brief 字面办）**

1. **`edit-override` 不是覆盖视图的入口——brief 的事实错误。** brief 与验收项 2/4 假定
   「覆盖视图的『编辑本覆盖』= `data-editor-entry="edit-override"`（约 `client.js:4966`）」。
   实际：`:4926` 是覆盖条目的 `data-action="reset-section"`（「恢复默认」）；全仓**只有**一个编辑入口——
   `sectionRow` 的 `data-action="edit"`（原 `:3693-3701`），开哪个 entry 由 `editorRoute`（`:2035`）决定：
   段名在装配里 ⇒ `edit`，只是我们自己的覆盖 ⇒ `edit-override`。两者**都是段列表里的行**，而覆盖视图
   （`data-region="overrides"`）只有 `undo` / `reset-section`，**从来没有**任何编辑入口。
   ⇒ 取舍（主管已复核并采纳，原判据 4 作废）：**所有行内作用域 entry（`edit` 与 `edit-override`）都在
   其所属行内展开**，`append-new` 留在页面槽位；另加断言「覆盖视图内不含编辑器」。
2. **段列表没有搜索框、没有分页。** `renderSectionsView` 是 `sections.filter(passesFilters)` 之后**全量渲染**；
   `m.search` 只服务全文视图。能隐藏一行的**只有**三个触发源：① `renderFilters` 的三个筛选；
   ② 视图页签切走；③ **快照重载后该段不再返回**（装配本身变了）。降级路径按这三个触发源实现与断言。
3. **降级回退是「位置」决策，完全不碰 `editor` 状态。** 已输入内容不丢是**同一个 state**的直接结果，
   不是额外保存逻辑；行回来后表单自动回到行内。

**三、新增用例（313 → 321，+8 条；既有 313 条零删改削弱）**

| # | 用例 | 钉住什么 |
| --- | --- | --- |
| ① | `editing a section draws the form inside that section row` | `data-editor-row` 指向该行，**且** `owningRows()`（祖先链）证明表单真的在 `data-section-row` 内部；`data-region=editor` 全树**仍唯一**；既有 6 个标记逐一不变；表单在行内容**之后**；其他行没有它 |
| ② | `the append entry owns no row and keeps the page-level slot` | `append-new` 无 `data-editor-row`/`data-editor-fallback`；不在任何行内、也不在 `data-region=sections` 内；仍在列表**之前** |
| ③ | `an own-override row opens its form at its own entry` | `edit-override` 也在其所属行内；切到覆盖视图后覆盖视图内**不含**编辑器，表单带 `row-hidden` |
| ④ | `a filtered-away row sends the form to the slot without losing the text` | 触发源 ①：`origin` 筛选藏掉该行 ⇒ 槽位 + `row-hidden` + 归属名仍在 + **文本逐字未丢**；清筛选后**回到行内** |
| ⑤ | `a view switch keeps an open row form reachable` | 触发源 ②：切到全文视图 ⇒ 同一回退 + 文本未丢 |
| ⑥ | `a row that a reload removes sends the form to the slot too` | 触发源 ③：**刷新后快照不再返回该段** ⇒ 同一回退 + 文本未丢（与 ④⑤ **同码路、不同触发源**，单独用例钉住，不再只靠横扫） |
| ⑦ | `opening an edit form puts the caret in the text, once per session` | 焦点：`data-editor-focus=text`；桩 `ref` 接上「已提交节点」后**恰好**聚焦一次；**再渲染（打字 / 切 layer）不抢回焦点**；关闭后重开同一行**重新武装** |
| ⑧ | `the append entry puts the caret in the name field` | `data-editor-focus=name`，且桩 `ref` 只对 `[data-role="name"]` 调 `focus()` |

**四、en 横扫同步加强**：3 个既有 editor 场景各补 `data-editor-row=harness:identity` /
`data-editor-focus=text|name` / `data-editor-fallback=row-hidden`；必达清单 `EN_REQUIRED_MARKERS`
由 **59 → 63** 项（§89 记的是当时的 59）。新增标记在 en 下同样零 CJK、零裸 key；**未新增任何 `t()` 键**。

**五、负向对照（改坏 ⇒ 红 ⇒ 从 `/tmp/g012-neg` 还原 ⇒ `shasum -a 256` 确认逐字节回滚）**

| # | 改坏 | 结果 |
| --- | --- | --- |
| N1 | `editorPlacement` 对行内作用域 entry 永远返回 `inline:false`（= 退回旧的「顶部单面板」） | **5 条红**：① ③ ④ ⑤ ⑥ |
| N2 | `renderSection` 的槽位条件加上 `placement.fallback === null`（= 去掉降级路径：行不可见时**根本不再渲染表单**） | **7 条红**：③ ④ ⑤ ⑥ + 既有 `the pre-save check still fires when the world moves under an open panel` + 两条 en 横扫（含 `data-editor-fallback` 必达项）。**既有用例也会红** ⇒ 降级路径是**既有行为的承重件**，不是新加的装饰 |

N1、N2 都做了两遍：第一遍在实现定稿前跑，第二遍**在最终交付内容上重跑**，红集**逐条相同**（5 / 7），
两次还原后 `shasum -a 256` 都逐字节回到备份值。
最终交付内容：`client.js` = `989fbddd546f4a63732247983acac3e9b53537fa00819df42e023fce5d73e323`、
`test/client.test.mjs` = `465a4a78fb93c07addb2ce833207e6550d1c746c5c3e2ee83265bac0b136f698`
（前者比第一遍的 `1f63f10c…` 多了 `editorPlacement` 上一处**纯注释**措辞修订，无行为差异，改后全量仍 321 绿）。

**六、未验证 / 未做（诚实清单）**

- **真机（真实浏览器 + 长列表）的落点与手感未验**：列表很长时点下面的行，表单确实在行内展开，
  但「展开后该行是否仍完整在视口内、是否需要把表单顶部滚进视口」**没有真机数据**——本轮只有渲染树级断言。
- **跨浏览器 / 深列表下的滚动锚定（scroll anchoring）与布局抖动未验**：本包不使用 sticky；行内展开会让
  该行变高，是否引起浏览器滚动锚定跳位、下方行位移的手感，**未在不同浏览器上验证**。
- **primitives 分支下 `data-role="name"` 是否被官方 `Input` 透传到 DOM 未验**（`UI.Input` 在 primitives 分支
  委托给 `primitives.Input`；文本区不受影响，`UI.Textarea` 两个分支都是自绘 `FxTextarea`）。
  兜底是**优雅降级**：查不到节点就不聚焦，不报错、不改变任何行为。真机若见「新增一段」不落焦，即此因。
- **未做**：自动滚动 / 吸顶面板（负责人已选定行内展开）；覆盖引擎与 REST 契约零改动；零新依赖。
- **未验**：真机屏幕阅读器对「行内展开」的朗读顺序（表单现在是行的子节点，读序会变，需 SR 实测）。

**七、返工 R1：行「编辑」变成开关（第三轮，负责人真机反馈）**

**设计依据 = 对齐 DSH 自身的「设置 → 模型」行展开**（负责人明确指定）。这条依据本 attempt 独立核对过，
不是照抄一句口头结论——读本机 pnpm global 里的
`@deepseek-ai/dsh-client-ui-settings-models@0.1.7-rc.2/lib/client.js` 可见：

- 行内按钮：`jsx("button", { type: "button", className: …["iconButton"], "aria-label": …, "aria-expanded": props.expanded, title: t("modelAdvanced"), onClick: props.onToggle, children: props.expanded ? jsx(IconChevronDown…) : … })`；
- 状态：`const toggleExpanded = (index) => { setExpanded((current) => { const next = new Set(current); if (!next.delete(index)) next.add(index); return next; }); };`

⇒ **对齐的是「同一个按钮开/关 + 用 `aria-expanded` 报告状态」这条语义**。
**刻意不对齐的一点**：DSH 的模型页用 `Set` 允许**多行同时展开**，而本插件是**单一编辑器**——
表单是单实例状态 `editor`，`data-region="editor"` 必须全局唯一。所以打开另一行是**切换**（原行收合）
而不是叠加。此处写明，避免被读成漏做。DSH 的按钮展开时会换成 chevron 图标，本插件**不加图标**
（会改动行的既有观感，且要引入未在此处验证过的 artwork）。

| 位置 | 改动 |
| --- | --- |
| `openEditor`（actions） | 先判「这一行是否**正持有**打开的表单」（`editorEntry(editor) !== 'append-new'` 且 `section.name === editor.name`）⇒ `setEditor(null)` 折回。判定**在 gate 之前**：收合永不需要许可，能打开它的按钮必须能关掉它。只有**行内作用域**会话可被行切换 —— `新增一段` 归页面所有，任何行都不能关它（R6 钉住） |
| `sectionRow` 的「编辑」按钮 | `'aria-expanded': String(editorOpen)`，`editorOpen = inlineEditor 非空`，即「本行持有打开的表单」这**同一个**事实，不是它的副本；激活态只改 `color` / `background`，`font` / `fontSize` / `padding` / `borderRadius` / `border` **逐字节等于其它行** ⇒ 零布局位移（R2 逐属性断言） |
| `disabled` | `gate.disabled` ⇒ `gate.disabled && !editorOpen`：表单在**自己这一行**里开着时按钮必须可点，否则没法靠它收合。既有「冻结 ⇒ disabled」用例不受影响（那时没有打开的表单），321 项全绿已证 |
| 「取消」 | 保留不动：`closeEditor`、文案、既有用例全未触碰 |

**八、返工 R2：展开后最小滚动入视口（第三轮，负责人真机反馈）**

**需求**：点靠视口底部的行 ⇒ 表单下半截在屏外。**实现**与「焦点落文本区」共用同一个「打开会话」武装点：

- 面板 **root** 的 `ref` 是滚动与焦点共同的入口（root 在两个 renderer 分支都是 host 元素 `<section>`）。
- 顺序 **先滚、后聚焦**；两件事各用各的闩锁（`scrollKey` / `focusKey`），因为成功条件不同：
  滚动只要「有节点」，焦点还要求「节点里有目标控件」。合成一个闩会让其中一件在另一件失败时反复重试。
- 调用 `node.scrollIntoView({ block: 'nearest' })`，并以 `typeof node.scrollIntoView === 'function'` 保护：
  桩 / 老实现没有该方法时**不调用、不抛**，面板照常打开、焦点照常落（R5）。
- `nearest` 是**最小滚动**：元素已在视口内则**不动**；`start` 会把整页拉走、丢掉用户刚点的那一行，
  所以**禁止**（R4 显式断言 `block !== 'start'`）。
- **一次性**：打字 / 切 layer / 再次渲染都**不再滚**（R4 用两个桩 root 断言第二次 0 次调用）；
  折叠（`editor === null`）清空两个闩，重开同一行**重新武装**滚动与焦点（R7）——即「不得因滚动导致
  焦点被抢或在输入时反复滚动」。
- `target.focus()` 保持上一轮的调用形态（**不加** `preventScroll`）：滚动在前保证它通常是 no-op，
  而「焦点若在视口外，浏览器也会把它带进视野」正是「表单下半截在屏外」的另一半。

**九、负向对照（4 条；改坏 ⇒ 红 ⇒ 从 `/tmp/g012-neg` 还原 ⇒ `shasum -a 256` 逐字节确认回滚）**

| # | 改坏 | 结果 |
| --- | --- | --- |
| N1 | `editorPlacement` 对行内作用域 entry 永远返回 `inline:false`（= 退回「顶部单面板」） | **10 条红**：§90 三节的 ①③④⑤⑥ + R1 R2 R3 R6 R7 |
| N2 | `renderSection` 槽位条件加 `placement.fallback === null`（= 去掉降级路径） | **7 条红**：③④⑤⑥ + 既有 `the pre-save check still fires when the world moves under an open panel` + 两条 en 横扫（含 `data-editor-fallback` 必达项）。**既有用例也红** ⇒ 降级路径是既有行为的承重件 |
| N3 | 删掉 `openEditor` 的同行开关判定（= 再点已展开的行仍走 `openEditor` 而**不关闭**） | **3 条红**：R1 R6 R7 |
| N4 | 保留闩锁但删掉 `node.scrollIntoView(...)` 调用（= 去掉滚动，其余不动） | **2 条红**：R4 R7 |

四条各自「只改一处 → 跑套件 → 立刻还原」。**在最终交付内容上重跑，红集与首遍逐条相同**；
还原后 `client.js` = `0fb7c1ea67b50737055083b5b9a54df0b64d742114b606e43d943c7701ea5308`、
`test/client.test.mjs` = `353b684f9648560a9135662dafda035781d9f5804213086f93940b2aa25bf874`
（与改坏前逐字节一致），随后全量重新全绿（328 / 0 fail）。

**十、返工 R1/R2 的新增用例（321 → 328，+7 条）**

| # | 用例 | 钉住什么 |
| --- | --- | --- |
| R1 | `the row switch closes the form it opened` | 再点同一行「编辑」⇒ 表单消失、`aria-expanded=false`、按钮恢复可编辑、行本身仍在、控件全无 |
| R2 | `only the row that holds the open form reports itself expanded` | 5 行开关的 `aria-expanded` 全景（开前全 `false`、开后**只有**该行 `true`）；激活态是**纯绘制**：`font`/`fontSize`/`padding`/`borderRadius`/`border` 与未按下的按钮逐属性相同，其它行 `background` 仍为 `transparent` |
| R3 | `opening another row folds the first and moves the one form` | 点另一行 ⇒ 仍只有 1 个 `data-region=editor`、归属切到新行、文本是新行自己的 `identity base`、原行 `aria-expanded=false` 且行内无表单 |
| R4 | `expanding a row pulls the form in with the smallest scroll` | 桩记录到**恰好一次** `{block:'nearest'}`；断言 `block !== 'start'`；打字与切 layer 后仍只有那一次；后一次渲染交接的新桩 root 为 0 次滚动、0 次聚焦 |
| R5 | `a node with no scrollIntoView is survivable` | 节点无 `scrollIntoView` ⇒ 不抛、面板照常、焦点照常落 |
| R6 | `a row cannot fold the append entry it does not own` | 在 `新增一段` 里把名字打成某行的名字后，点该行「编辑」是**切换**（不是折叠）；随后同一按钮才折叠 |
| R7 | `folding and re-opening the same row re-arms scroll and caret` | 折叠后旧桩不再被调用；重开同一行 ⇒ 滚动与焦点**各重新武装一次**，`aria-expanded=true` |

**十一、单位/兼容性未验项（R1/R2 专有，与 §90 六节并列）**

- `scrollIntoView(options)` 的**对象签名**是 CSSOM View 标准，但**旧实现会把任何参数当作布尔
  `alignToTop`**（等价 `block:'start'`）。本项目实际宿主是 DSH Web GUI（Chromium 系），对象签名受支持；
  **其它浏览器 / 旧 WebView 未验**——在那些实现上会退化为「把该行顶到视口顶部」。
- **真机滚动锚定（scroll anchoring）未验**：行内展开会让该行变高，浏览器可能自行微调滚动位置、
  或让下方行位移；未跨浏览器验证。
- **「先滚后聚焦」在真机上是否出现可见的两段滚动未验**：离线只能断言调用次数为 1；
  未采用 `preventScroll`（理由见八节）。
- **真机手感未验**：`nearest` 对「比视口还高的表单」的实际落点（顶对齐还是底对齐）未在真机上目视确认。

**十二、自测证据（worktree `.worktrees/g-012-att-01`，基线 `aed9bc8` ⇒ 本返工基于 `68d5881`）**

```
evidence: suite=node --test(packages/dsh-prompt-setting) passed=328 failed=0 exit=0
evidence: suite=node --test(test/client.test.mjs) passed=109 failed=0 exit=0
evidence: pack=files 14 / test-hits 0
evidence: fingerprint aed9bc8=7c48a4b1/250294 -> now=42061a2a/260711
```

| 项 | 命令 | 结果 |
| --- | --- | --- |
| 全量 | `node --test`（包目录） | **328 / 328 pass / 0 fail**（第一轮基线 313、首轮交付 321 ⇒ **本轮 +7 条新用例**，既有 321 条零删改削弱） |
| 客户端套件 | `node --test test/client.test.mjs` | 109 / 109 pass（首轮 102） |
| 打包 | `npm pack --dry-run --cache /tmp/g012-npm-cache` | **14 个文件**，`test/` **命中 0**，package size `232.2 kB`，tarball shasum `99addab2bc0d1d8300d39494240f69e29b795769`（自指提示：把该值写进本行会再改一次 shasum；**文件数 14 与 `test/` 命中 0 不受影响**，与 §89 同一处置） |
| 词典 | 既有用例 `client: injects the locale namespace thunk and declares zh/en dictionaries`（`:1002`，键集相等断言在 `:1013`） | 绿；**两轮都未新增 / 未改动任何 i18n 键**（toggle 与滚动都不产生文案） |
| 构建戳 | 独立复算 `@build-fingerprint` 区间 | 改前 `7c48a4b1` / `250294`（= §89 的预测值）⇒ 首轮 `ab715bbd` / `257592` ⇒ 本轮 `42061a2a` / `260711` |
| 仓库根 `README.md` | 检查 | 仅路线图里的「就地编辑」（`:18` / `:66`），**本就是此行行为的描述，无需改** |

## 91. boot 韧性：导入期自检 / `apply` 防护 / 客户端半硬化（g-013，2026-09-29，基线 `v0.1.0-test@3aadadf`）

**缺口（负责人要求）**：「预防 DSH 以后可能出现的破坏性更新：如果插件在 boot 阶段加载失败，
**要在终端打印信息**，并且**不能影响 DSH 的正常启动**。」

### 一、结论先行：哪一种失败我们能在插件内处理，哪一种不能

先读源码（`@deepseek-ai/cordis-plugin-loader@0.1.7-rc.2/lib/index.js` + `@deepseek-ai/cordis@0.1.7-rc.2/lib/index.js`），
再用真包实测一次（下面二、三节）。结论四条，**每条都决定了一处实现边界**：

| # | 失败形态 | 源码事实 | 插件内能否处理 |
| --- | --- | --- | --- |
| ① | **import 期抛错**（`index.js` 顶层/语法/依赖解析） | `Entry._init()`：`try { exports = await this.parent.tree.import(name) } catch (error) { this.ctx.logger.error(error); return; }` ⇒ boot 继续 | **不能**：模块顶层已经炸了，我们自己的代码一行都没跑。平台至少会打 `failed to import`（见二节） |
| ② | **`cordis.patch.yml` 不合法**（未知 verb / schema 变动） | 失败发生在 loader 把 patch 组合进 profile 树时，**早于**任何 `import(name)` | **不能**：连「本插件被 import」都没发生。**实测终端完全没有输出**（最糟） |
| ③ | **`inject` 的服务消失** | Cordis `Fiber._refresh()`：`inject` 的每个服务都要有实现，否则 `epoch = INACTIVE`；`_reload()` 根本不执行 `runtime.callback`（= 我们的 `apply`）。loader 只打 `expected service <name> to be implemented`（`isolate()` 路径），Cordis 侧打 `pending (waiting for service: …)`（见二节实测） | **不能**：我们的 `apply` **根本没被调用**。这条只能靠「导入期自检」+ 文档 |
| ④ | **`apply` 期抛错**（服务方法改名/缺失、方法抛错、返回形状不符…） | `Entry.init()`：`this.fiber?.await().then(notify, notify)` ⇒ apply 的失败被**吞掉**，boot 继续；终端只有原始堆栈 | **能**：这是唯一一处我们 100% 掌控的失败面 ⇒ g-013 的 `apply` 全程 try/catch + 清理 + 单条可读信息 |

**为什么「导入期自检」是唯一能覆盖 ①②③ 的插件内手段**：它在 `module` 顶层执行、**不依赖任何注入服务**
（因此不依赖 ③ 的 `inject` 是否齐备）、也不依赖 patch 组合成功（②如果失败我们虽然不执行，但一旦执行就说明
patch 至少组合到了本插件这一行）。所以「范围内静默 / 超范围一条 / 探测失败一条」写进了 `index.js` 的顶层。

### 二、主管实测：四种失败形态 × 终端原文（逐字，本机 DSH `0.1.7-rc.2`，临时 profile）

| # | 失败形态 | DSH 是否正常启动 | 终端原文（逐字） |
| --- | --- | --- | --- |
| ① | import 期抛错 | ✅ 仍启动（照常打印 web URL） | `dsh: warning: 1 entry did not activate`<br>`g013-badjs (dsh-g013-badjs): failed to import` |
| ② | patch 里未知 verb（`insertt:`） | ✅ 仍启动 | **完全没有输出**（插件静默不激活）← **最糟，平台不报** |
| ③ | `inject` 的服务不存在 | ✅ 仍启动 | `…g013-badservice (dsh-g013-badservice): pending (waiting for service: definitelyNotAServiceInAnyDSH)` |
| ④ | `apply` 期抛错 | ✅ 仍启动 | `…g013-applythrow (dsh-g013-applythrow): Error: G013-APPLY-MARKER: …` + 完整堆栈（含 `#g013-applythrow` / `#include`），**没有任何指引** |

> 更正：本 attempt 的 brief 早先写「import 失败时终端只有一坨堆栈」**不准确**——平台有汇总行 +
> `<id> (<name>): failed to import`。上面的表是修正后的版本。

**形态④ 的真机可复现触发（主管 2026-09-29 实测；本文档承诺的文案被逐字命中）**：临时 profile 里**先**装一个
抢占 `/prompt-setting` 前缀的插件、**再**装本包（`webServer.register()` 对重复前缀直接抛），启动 12 秒抓终端：

```text
[dsh-prompt-setting] 插件 0.1.0 挂载失败，本插件已停用，DSH 其余功能不受影响。检测到的 DSH：0.1.7-rc.2。首因：webserver: duplicate prefix route "/prompt-setting"。已撤销 0 项已注册 effect，不会留下半挂载。排查与救援见 README「兼容性与救援」。
dsh web: http://127.0.0.1:3086/?token=…
```

- 「已撤销 0 项」是对的：路由是**第一个**注册项、它自己就抛了，此时没有已注册的 effect 需要回滚；而监听器
  因为在路由**之后**注册，所以**从未挂上**（这正是第五节把路由放在前面的理由之一）。**DSH 照常启动**。
- 同一批实测的第三项（范围内正常加载）终端里**没有任何 `[dsh-prompt-setting]` 行** ⇒ 静默分支也真机通过。

### 二之补、平台自己还有一道**更早**的闸门：bundle 兼容性（第五条签名，改写了「超范围」分支的表述）

同一批实测还抓到一条本 attempt 早先没记录的签名：**平台在 boot 期读 profile 的 `dsh.profile.bundles` 时，
就对每个 bundle 跑一次 peer 兼容性检查；不通过就整条跳过并点名**：

```text
dsh: skipping profile bundle "dsh-prompt-setting": Error: Plugin dsh-prompt-setting@0.1.0 is incompatible with dsh 0.1.7-rc.2: peerDependencies {"@deepseek-ai/dsh":">=9.0.0"}. Running it may cause crashes and data loss. … To accept this risk explicitly, grant the exact-version exemption …
dsh web: http://127.0.0.1:3087/?token=…
```

（`…` 是抓取时的省略。）DSH 仍然正常启动，只是本插件被整条跳过。源码位置：`@deepseek-ai/dsh-app-boot/lib/index.js`
`loadProfileDirectory()` `:919-953`（`evaluatePluginCompatibility()` 不通过 ⇒ `throw` ⇒ 收进 `skippedBundles`，
该 bundle 的 patch 层**根本不加载**）、消息模板 `pluginCompatibilityWarning()` `:322`、
输出 `reportSkippedBundles()` `:516`（`process.stderr.write`）。

**两条必须写下来的结论**：

1. **我们的导入期「超范围」警告在 DSH 0.1.7-rc.2 上被抢占、不可观测**：该检查发生在
   `mountRootInclude()`（`:4082`，真正开始 import 插件的地方）**之前**，本包**根本不会被 import**，
   于是 `BOOT_COMPAT` 那次探测连同它的警告一起不会发生。⇒ 文档、自检脚本与本节表述一律以**平台签名**为准；
   我们那条只作为「未来平台若撤掉此检查」的**兜底/防御纵深**保留（判定逻辑、`apply` 防护、stderr 通道一律不动）。
2. **安装期也有同一套检查**：`dsh plugin add` / plugin manager 在**安装时**就拒绝不兼容版本，并给出
   `dsh plugin allow-version`（或 plugin manager）的 exact-version 豁免指引 —— 也就是说「DSH 升到插件不支持的
   版本」这件事，平台在**装之前**和**启之前**各拦一次，比插件内自救更早。

### 三、主管实测：坏插件对 web UI 的**功能级**影响（同一套功能探针，三个临时实例对照）

| 实例 | shell | UI 挂载点 | boot 清单条目 | 唯一核心客户端模块 | 首个 bundle |
| --- | --- | --- | --- | --- | --- |
| 干净基线 | HTTP 200 / 34,240 B | 有 | **67** | **64** | 200 / JS / 33,930 B |
| 注入服务不存在 | HTTP 200 / **34,240 B** | 有 | **67** | **64** | 200 / JS / 33,930 B |
| apply 期抛错 | HTTP 200 / **34,240 B** | 有 | **67** | **64** | 200 / JS / 33,930 B |

- 核心模块清单**逐条 `diff` 完全相同**（`"id":"@deepseek-ai/…"` 排序后无差异）；
- 探针方法：`curl -L -c/-b cookiejar "…/?token=…"` 取 shell（200、`<!doctype html>`、含 `id="root"` 挂载点、
  `__DSH_BOOT__` 清单 67 条目）+ 取清单里第一个 `plugins/??…client.js&rev=…` 资源（200、`text/javascript`、33,930 B）；
- 结论：**插件未激活对 web UI 零影响**（干净 vs 坏的差别只是少一个条目，而那个条目本来就不是核心 UI 模块）
  ⇒ README「兼容性与救援」据此写「挂掉不会影响 DSH 启动与界面」，**同时必须写**：
  终端只有那两行/堆栈，用户不看终端就只会觉得「插件没生效」。
- 清理：三个临时 profile 与 `/tmp` 样本已删；当前 profile 两文件哈希与 3080 pid 未变。

### 四、本 attempt 自己跑的源码级实测（补二节的「能不能捕获」）

用真 `@deepseek-ai/cordis` 起一个 `new Context()`，跑两个探针：

```
(A) try { ctx.effect(() => { throw new Error('BOOM-A') }) } catch { … }
    ⇒ caught = BOOM-A           // 工厂抛错**会**传播到 ctx.effect 的调用方
(B) ctx.plugin({ apply(c) { c.effect(()=>()=>log('first-disposed')); c.effect(()=>{throw …}) } })
    ⇒ ctx.plugin() rejects，且 first-disposed 被调用   // 不 catch 时 Cordis 也会 unload 掉该 fiber
```

⇒ 两个推论（都写进了实现与测试）：

1. `ctx.effect(factory)` 的工厂抛错**能**被我们自己的 try/catch 看见 —— 这是 `apply` 防护能成立的前提
   （`registerEffect` 因此可以「注册成功才记账」）。
2. 即便我们不 catch，Cordis 也会在 fiber 失败后 dispose 掉已注册 effect（`_reload` 捕获 → `epoch=INACTIVE`
   → `_unload()` → `_disposables.clear()`）。**所以我们的显式清理不是为了「否则一定半挂载」，而是为了**：
   回滚**同步、确定、可断言**，不依赖 Cordis 的异步 unload，也不依赖 loader `fiber.await().then(notify, notify)`
   对失败的处理；并且能让「失败」变成**一条**我们自己的信息，而不是平台堆栈。

### 五、实现（六个落点）

| 文件 | 落点 |
| --- | --- |
| `core/compat.js`（新增） | 纯函数：semver 解析/比较（含 §11 预发布规则）、范围判定（不支持的语法 ⇒ `null`「无法判断」）、三分支文案、`apply` 失败文案；best-effort 探测 `detectDshVersion`（多锚点、绝不抛） |
| `index.js` 顶层 | `reportBootCompatibility()` + `BOOT_COMPAT`：导入期自检，**范围内静默**，超范围/探测失败各一条 `console.warn`（**超范围那条在 0.1.7-rc.2 上被平台闸门抢占、观测不到，见二之补**）；探测与 logger 都各自 guarded，外层再包一层 ⇒ **绝不抛**。`DSH_PEER_RANGE` 从自己的 `package.json` 读（读不到回退到常量，测试断言两者相等） |
| `index.js` `apply` | `apply(ctx, config)` 只做一件事：`try { mount(...) } catch { reportMountFailure(...) }`。`mount` 是原来的正文；两处注册改为 `registerEffect(ctx, cleanups, factory, label)`（登记 disposer + 校验返回值），路由注册用 `disposerOf()` 校验服务返回的是不是 disposer。失败信息**同时**写终端与 `ctx.logger.error`（理由见六） |
| `index.js` 注册顺序 | **路由先、waterfall 监听器后**（原来相反）。理由两条：最可能的真实失败是 `webServer.register()` 拒绝重复前缀（二次安装/未来宿主占用该前缀），先注册路由 ⇒ 该失败发生在**什么都没挂**时；同时让「路由已 live、下一步失败」成为可被测试钉死的半挂载场景。两者都在 `mount` 返回前**同步**挂好，任何请求与装配都观察不到顺序（既有断言只看数量与 `listeners[0]`，已复跑 328 条全绿） |
| `client.js` | 指纹区之后加一道 guard：`try { return buildPlugin(require) } catch { return degradedPlugin(require, error) }`；原正文整体移入 `buildPlugin`（**刻意不缩进**：6k 行重排等于 6k 行 diff、零行为变化，且指纹区正是这段文本）；`degradedPlugin` 打印一条 `console.error`，能拿到 React 就注册降级卡片（保留 `data-plugin`/`data-render-state` 标记），连 React 都没有就返回 `{inject: [], apply(){}}`（什么都不注册）。渲染期仍走既有 `renderFailureCard` |
| `scripts/check-compat.mjs`（新增，随包发布） | 只读自检：本插件版本 / peer 范围 / 已装 DSH 版本与来源 / 结论 / **四种 boot 失败形态的终端签名（逐字）** / 救援步骤 / 本插件自己的消息模板（**由 `core/compat.js` 的真实构造函数产出，不是手抄副本**）。零依赖、不联网、永不抛、**退出码恒 0** |

### 六、终端渠道：为什么失败信息**同时**写 `stderr` 与 `ctx.logger.error`（本节结论改过一次实现）

brief 的原话是「用 `ctx.logger.error`；`ctx.logger` 不可用时退回 `console.error`」。**读源码后发现前半句
在本 profile 里到不了终端**，而「在终端打印信息」正是 g-013 的全部要求，所以实现改成**两个渠道都写**：

| 依据（源码） | 结论 |
| --- | --- |
| `@deepseek-ai/dsh-app-boot/lib/index.js:4053-4060`：`diagnostics.logger.exporter({ levels: { default: 2 }, export: ({type,…}) => { if (type === "warn" \|\| type === "error") startupLogs.push(…) } })` | 整个 profile 里**唯一**注册给 `ctx.logger` 的 exporter 只是把 warn/error **收进数组**，不写终端 |
| 同文件 `:4092`：`cause.startup = { configurationPath, messages: startupLogs }`（只在 `catch (cause)` 里，且仅 `StartupError`） | `startupLogs` 只在**启动失败**时才被挂到错误上；**启动成功时它被丢弃** ⇒ 我们的 `logger.error` 在正常 boot 下**什么都不会打印** |
| `@deepseek-ai/cordis/lib/index.js:598-604`：默认 exporter 只 `self.buffer.push(message)` | cordis 自带出口是内存环形缓冲（给 UI 看），不是终端 |
| `@deepseek-ai/dsh-app-boot/lib/index.js:3956-3963`、`:4008`：`warn = (line) => void process.stderr.write(line)`，`activationDiagnostic` 拼 `\`${binName}: warning: N entry did not activate\n<id> (<name>): …\`` | **平台自己的告警是直接写 `process.stderr` 的** —— 我们照做才是同一个终端渠道 |

⇒ `logToHost(ctx, message)` 现在：**先**调 `ctx.logger.error(message)`（可行时；让宿主的日志记录/启动诊断也能看到），
**再无条件** `console.error(message)`（= `process.stderr`，与平台告警同渠道）。测试
`boot: the line always reaches the terminal, even when the host logger is missing or broken` 对
`logger = ok / missing / throwing` 三种形态都断言**终端恰好一条**，且 `ok` 时两个渠道内容相同。

**代价（诚实记录）**：若某个宿主**自己**注册了写终端的 logger exporter，这条信息会**出现两次**。
选择接受：重复一次远好于「信息消失」。本机 web profile 没有这样的 exporter（证据见上表第一、二行）。

### 七、三条边界（+ 一条我们修不了的残余，全部写进 README）

① `inject` 的服务消失 ⇒ 我们的 `apply` **根本不执行**（一、③）⇒ 只能靠导入期自检与文档；
② `cordis.patch.yml` 不合法 ⇒ 失败在 **profile 组合层**、早于本插件任何代码，且**平台不报**（一、②）
   ⇒ 插件无法自救，只能靠 `scripts/check-compat.mjs` + `dsh --dump-config`；
③ 终端消息**只在终端**（`dsh web` 前台输出）：没有 UI 提示、没有远程上报（非目标）⇒ 不看终端 = 没有信号。
④（残余）若某版 `webServer.register()` **返回非 disposer**，路由已进它自己的表而我们**没有句柄可撤**：
   `disposerOf()` 会把这个形态变成可见的失败（一条信息）并保证**不再往上叠挂**监听器，
   但那一项本身撤不掉。测试 `boot: a service that returns the wrong shape …` 明确断言 `live.size === 1`（不掩饰）。

### 八、`inject` 保持不变：结论与代价分析（brief 要求「先给结论，不要直接改」）

**结论：不改。** `inject = ['webServer', 'connection', 'systemPrompt']` 原样保留（新增测试钉死）。

- 把 `systemPrompt` 从 `inject` 里拿掉的**收益**：服务消失时我们至少能跑 `apply`，于是可以打印一条自己的信息。
- **代价（更大）**：插件会在没有覆盖引擎的 profile 里「成功挂载」——路由照常提供服务、UI 照常展示页面，
  但**每一段覆盖都静默失效**（`assemble` 不存在，覆盖永远不生效）。这是把「启动期一次可见的失败」换成
  「运行期持续的、看起来正常的错误结果」，对「默认 System Prompt 管理」这个核心承诺是降级而非兜底。
- 而且 ③ 的失败**平台已经报了**（终端有 `pending (waiting for service: …)`，见二节），信息并没有丢；
  真正没信号的只有 ②，而 ② 与 `inject` 无关。
- ⇒ 选「保留硬依赖 + 把可读信息补在导入期与 apply 期」，代价是 ③ 只能靠文档与自检脚本（写进七、①）。

### 九、版本探测（`detectDshVersion`）的设计与已知限制

锚点按「越能描述**本次 boot** 越优先」排序：

1. `DSH_INSTALL_ROOT`（显式覆盖；与 `test/integration.test.mjs` 同一个 knob）；
2. `DSH_PROFILE_DIR`（宿主自己声明的 profile 目录）；
3. **本模块所在目录**（DSH 是祖先依赖或非 optional 依赖时命中）；
4. **运行中的 CLI 入口 `process.argv[1]`**：pnpm 全局布局里 `dsh` 的 bin 就在安装树内部
   （`…/global/v11/<hash>/node_modules/@deepseek-ai/dsh/lib/bin.js`），`createRequire` 从它出发能解析到
   **本次进程正在用的**那个 `@deepseek-ai/dsh`。**本机实测：该锚点解析到 `0.1.7-rc.2`**；
5. pnpm 全局 store 扫描（`$PNPM_HOME/global`、`$DSH_HOME/profiles`、`~/.local/share/pnpm/global`），
   镜像 `test/integration.test.mjs` 的候选目录策略 —— 最后手段，只能说明「机器上有什么」。

已知限制（都写进代码注释，不藏）：

- **brief 建议的 `createRequire(import.meta.url).resolve('@deepseek-ai/dsh/package.json')` 在本机真实布局下必然失败**
  （本包以 `link:` 装进 profile，profile 的 `node_modules/@deepseek-ai` 里只有 `cosmokit`/`schemastery`；
  插件目录的祖先链条上没有 `node_modules`）。若照抄 brief 那一句，**每次 boot 都会打印「无法探测」**，
  正是 brief 自己禁止的噪音 ⇒ 实现为多锚点，实测命中第 4/5 条。
- **多版本并存时以「最高优先级锚点」为准**，不做「多个候选取最悲观」：同一台机器上存在旧 DSH 的 store 副本时，
  只有优先级更高的锚点失败才可能选到它（已记录的取舍；判错的代价只是**一条措辞**，不会失败）。
- **范围语法只实现比较器列表**（`>=x <y`，含 `||`）：`^`/`~`/`x`/连字符区间一律返回 `null`「无法判断」，
  并被当作 undetected 处理（**绝不猜**）。本包实际只用 `>=0.1.7-rc.2 <0.1.8-0`。
- 探测**读文件系统**（一次 `readFileSync`，失败路径才有 readdir）：不联网、不写任何东西。

### 十、`apply` 失败后**不 rethrow**：取舍

- **选不 rethrow**（`apply` 捕获后正常返回）：终端只有我们**一条**可读信息 —— 形态④ 的裸堆栈不会再出现
  （已实测形态④ 只有堆栈、没有指引，这正是 g-013 要治的东西）。
- **代价**：本插件的 fiber 保持 active 但零 effect，`plugin_manager` 里仍显示「已启用」。
  这是**有意**的取舍：`apply` 的返回值对 loader 而言就是「挂上了」，而把它标成失败除了多一坨平台堆栈
  并不会让任何东西更好用；「本插件已停用」这句话写进那一条信息里，README 也写了怎么确认。

### 十一、测试与负向对照

新增 `test/boot.test.mjs`（**21 条**）：导入期三分支（范围内静默 / 超范围一条 / 探测失败一条 / 探测抛错、
logger 抛错都收容）、范围与 semver §11 边界（`rc.1 < rc.2 < 0.1.7`、`rc.10 > rc.2`、`alpha < alpha.1`、
不支持的语法 ⇒ `null`）、探测多锚点（真安装 / 坏 JSON / 无 version / 什么都没有 / 垃圾锚点）、
`apply` 四种破坏（方法缺失 / 抛错 / 返回非 disposer / `ctx.effect` 缺失）下**不抛 + 一条信息 + 零残留**、
**半挂载回滚**（先注册的路由 disposer 被调用且 `live` 路由表清空）、失败的 disposer 被收容且在信息里承认、
**boot 连续性**（同管线下一个插件照常挂载）、客户端 factory 抛错不抛回 loader（`react` 缺失 + 正文抛错两种，
后者断言降级卡的 `data-plugin`/`data-render-state` 与原因文本）、正常路径零变化（`inject` 与渲染期兜底仍在）、
自检脚本的签名/退出码/只读性。

负向对照 4 条（逐条「改坏 ⇒ 跑 `test/boot.test.mjs` ⇒ 从 `/tmp/g013-nc` 还原 ⇒ `shasum -a 256` 逐字节核回」）：

| # | 改坏 | 结果 | 还原后 |
| --- | --- | --- | --- |
| NC1 | 去掉 `apply` 的 try/catch（直接 `mount(...)`） | **8 红 / 13 绿**（4 种破坏形态 + logger 兜底 + 半挂载 + 失败 disposer + boot 连续性） | 21 绿 |
| NC2 | 去掉 effect 清理循环（`cleanups.length = 0` 前不 dispose） | **2 红**（半挂载回滚、失败 disposer 收容） | 21 绿 |
| NC3 | 让超范围分支 `message = null`（静默） | **2 红**（三分支文案、真安装探测→判决） | 21 绿 |
| NC4 | 去掉客户端 factory guard（`return buildPlugin(require)`） | **3 红**（react 缺失、正文抛错降级卡、坏宿主） | 21 绿 |

`shasum -a 256` 逐字节核回：`index.js 6da70b548e987aa8eeb87268d58604c40e828d7e56741ff294797554b12b7249`、
`client.js 419ac8d1b374f5cbef6f0f8ad89f17fb8d7363c6e76f5f22d9c4e263f72059fc`（还原前后 `shasum -a 256` 逐字节一致；
四条对照在**最终代码**上重跑过一遍，红/绿计数见上表）。

### 十二、自测证据（worktree `.worktrees/g-013-att-01`，基线 `3aadadf`）

```
evidence: suite=node --test(packages/dsh-prompt-setting) passed=349 failed=0 exit=0 skipped=0
evidence: suite=node --test(test/boot.test.mjs) passed=21 failed=0 exit=0
evidence: pack=files 16 / test-hits 0
evidence: fingerprint 3aadadf=42061a2a/260711 -> now=0c098c88/265425
```

| 项 | 命令 | 结果 |
| --- | --- | --- |
| 全量 | `node --test`（包目录） | **349 / 349 pass / 0 fail / 0 skipped**（基线 328 ⇒ **+21 条**） |
| 语法 | `node --check`（`index.js`、`client.js`、`core/*.js`、`scripts/*.mjs`） | 全通过 |
| 打包 | `npm pack --dry-run --cache /tmp/g013-npm-cache` | **16 个文件**、`test/` **命中 0**。相对基线 14 → 16：**+`core/compat.js`、+`scripts/check-compat.mjs`**（brief/补充说「14 → 15」是按「只加脚本」估的；`core/compat.js` 是纯函数内核，按本仓分层原则必须单独成文件，所以是 **16** —— 数字更正，`test/` 仍 0 命中） |
| 构建戳 | 独立复算 `@build-fingerprint` 区间 | `42061a2a` / `260711`（= §90 的收尾值）⇒ `0c098c88` / `265425` |
| 既有 328 条 | 全量复跑 | **零删改削弱**；唯一改动的既有测试是 `test/host.test.mjs` 的 `files` 白名单断言（**+1 行 `'scripts'`**，并补注释说明），以及 `test/client.test.mjs` 的打包断言本来就只查 `test` 不在册（未改） |
| **终端渠道** | 子进程里用「`webServer.register` 不存在」的 ctx 桩跑 `apply`（`/tmp/g013-stderr-proof.mjs`） | **exit 0**、**stdout 无输出**、**stderr 恰好一行**（原文见交付说明），且 `ctx.logger.error` 同时拿到同一行（`LOGGER_LINES=1`）——「终端看得见」是实测的，不是推断的 |
| 兼容自检脚本 | `node scripts/check-compat.mjs` | 退出 0；本机输出 `兼容（在已测试范围内）`（探测到 `0.1.7-rc.2`，来源为全局安装内的 `@deepseek-ai/dsh/package.json`） |

### 十三、未验证项 / 交给主管（诚实清单）

- **真机临时 profile 实测由主管执行**（本 attempt 无特权、且禁改 profile）：三节的功能级对照与二之补的平台签名
  都是主管实测；二节形态④ 的触发方式（抢前缀插件）已真机验证可用，且终端输出与本文档承诺的文案**逐字一致**。
  **仍未被真机观测到的**：我们自己的「导入期 · 超范围」与「导入期 · 探测失败」两条警告（前者被平台抢占，后者需要
  构造一个解析不到 DSH 的真机环境）——它们的证据是单测 + `test/boot.test.mjs` 的三分支断言，不是真机截图。
- **运行中 `dsh web` 进程的 `argv[1]` 究竟是不是 `…/@deepseek-ai/dsh/lib/bin.js` 未直接验证**
  （本机 `ps` 被沙箱拒绝）。锚点 4 是按 pnpm 布局与 `dsh` 启动 shim 的源码推出的，并已用「把该路径当
  `argv[1]`」的方式验证过解析成功；真机 boot 下若锚点 4 失效，会退到锚点 5（全局 store 扫描），
  本机实测锚点 5 也能命中 `0.1.7-rc.2` ⇒ **范围内仍然静默**。
- **`core/compat.js` 的范围语法只覆盖比较器列表**（九节），`^`/`~` 等未实现（返回「无法判断」）。
- **降级卡片的文案刻意不做 i18n**（`client.js` 顶部词典与 locale 绑定都在刚失败的正文里）；
  `test/client.test.mjs` 的 en 横扫走的是**正常**模块，因此不受影响 —— 这是有意选择，不是漏掉。
- **「返回非 disposer」的残余**（六、④）无法彻底消除，只能可见化 + 不再叠加。

---

## 92. 插件自注册一段 Prompt + 写入面收窄到该段（g-014，2026-09-29，基线 `v0.1.0-test@8533eb1`）

**目标（负责人本轮产品决定）**：插件从「任意段的覆盖编辑器」收敛为「**一个我自己的 Prompt 段** +
其他段只读」。本目标只做**宿主半 + 契约**；客户端 UI 重排是另一个目标（`CONTRACT.md` §7 限制 21）。

### 一、侦察到的平台事实（逐条带出处，全部读自本机已装 0.1.7-rc.2）

下称 `SP` = `…/.pnpm/@deepseek-ai+dsh-system-prompt@0.1.7-rc.2_…/node_modules/@deepseek-ai/dsh-system-prompt`。

| # | 事实 | 出处（`file:line`） | 对本实现的约束 |
| --- | --- | --- | --- |
| ① | `section()` 就是往当前 scope 的层里 `insert` 一条命名段，并返回 **cordis effect 的 disposer**；`order` 非有限数抛 `TypeError`，同层重名抛 `Error` | `SP/lib/index.js:240-243`（`241` 有限性检查、`242` `layers.effect(...)`） | 可以在 `apply` 期间安全注册；disposer 直接交给本仓的 `registerEffect` 台账 |
| ② | 排序 = `order` 升序，相等时按名字 **code-unit** | `SP/lib/index.js:97-99`（`comparePromptSections`） | 只要 `order` 大于所有内置值，本段必然最后 |
| ③ | 内置位置表最大值 `DEPLOYMENT_PERSONA_SUFFIX = 10200` | `SP/lib/index.js:10-43`（`42` 行） | 取 `1000000` 严格大于它；文档写清「只保证排在 DSH 仓库内置段之后」 |
| ④ | 平台明确说外部贡献可用**任意有限 order** | `SP/README.md:56` | 所以「另一个插件仍可能排在我们之后」是文档边界，不是 bug |
| ⑤ | 装配后段对象**不带 `order`**（只有 `name` / `text` / 可选 `interpolate`） | `SP/lib/index.js:340-346` | 单测只能断言**顺序**，不能断言段上带 order（断言写成 `Object.hasOwn(section,'order') === false` + 位置最后） |
| ⑥ | `interpolate: false` 的段文本原样保留、跳过插值；其余段在遇到未知变量名、`undefined` 值、畸形 `{{}}` 时**抛错** | `SP/lib/index.js:113-115`（`renderPrompt`）、`:153-177`（`interpolate`，抛出点 `160`/`166`/`169`/`172`） | 用户文本必须 `interpolate:false`，否则用户写一个 `{{foo}}` 就让**每一轮**装配失败 |
| ⑦ | 空文本段仍在 `assembly.sections` 里（监听器可见），但 `renderPrompt` 用 `.filter(text => text.length > 0)` 丢弃 | `SP/lib/index.js:113-115` | 「未配置 ⇒ 对最终 prompt 零贡献」是可断言的；同时快照视图会多一条 |
| ⑧ | 生效列表里有 `complete:true` 段时，**瀑布返回之后** `sections` 被整体替换为该段 | `SP/lib/index.js:335-337`（collect）、`:355-361`（替换） | 本段会被丢掉、用户文本不进 prompt ⇒ 快照如实报 `frozen`，文档必须明说 |
| ⑨ | 真实 `renderPrompt` **是导出的**（`export { …, renderPrompt }`） | `SP/lib/index.js` 末行 | 所以「真实渲染路径」可以在集成测试里直接量，不需要自己再写一个渲染器 |

结论：①–⑨ 都**没有推翻** brief 里的侦察结论；补到的两条是 ⑤（装配后不带 `order`，影响断言写法）
与 ⑨（`renderPrompt` 可用，让「零贡献」和「逐字节保留」有了真实渲染器的证据）。

### 二、落了什么（函数级）

| 位置 | 改动 |
| --- | --- |
| `core/custom.js`（**新增**，288 行，纯函数零 IO） | `CUSTOM_SECTION_NAME='prompt-setting:custom-prompt'`、`CUSTOM_SECTION_ORDER=1000000`、`CUSTOM_SECTION_INTERPOLATE=false`、`CUSTOM_SECTION_TEXT=''`、`REPO_MAX_SECTION_ORDER=10200`；`customSection()`、`isCustomSectionName()`、`assertWritableSection()`（`403 write-locked` / `400 unsupported-action`）、`assertDeletableName()`（`403 write-locked`）、`legacyPlan()`、`customOverridesOnly()`、`exportScope()`、`assertImportableDocument()` |
| `index.js` | ① `mount()` 末尾第三个 effect：`registerEffect(ctx, cleanups, () => disposerOf(ctx.systemPrompt.section(customSection())), label)`；② `handleWriteOverride` 在 `layer` 检查后、`validateOverride` **之前**调 `assertWritableSection`；③ `handleDeleteOverride` 显式先查 `layer`，再 `reset`/`legacy` 互斥 `400 conflicting-query`，再 `missing-name`/`name-too-long`，再 `assertDeletableName`，最后才是 404；④ 新增 `handleLegacyClear`（写 `legacy-clear` 历史记录，`count===0` 不写文件）；⑤ `handleImport` 在 `parseExport` 之后立刻 `assertImportableDocument`（dry-run 也挡）；⑥ `handleExport` 过滤成保留名条目 + 响应加 `exportScope`；⑦ 末尾 re-export 保留名常量 |
| `core/history.js` | `HISTORY_ACTIONS` 加 `legacy-clear`；新增 `LEGACY_CLEAR_ACTION` 与 `LAYER_WIDE_ACTIONS=['reset-layer','legacy-clear']`；`validateHistoryRecord` 的「整层动作必须 `name:null`」规则从「只认 reset-layer」改为「认这两个」 |

**为什么注册放在最后（第三个 effect）**：三个 effect 的注册顺序只在失败时有意义，规则是
「**越可能失败的越先注册**，失败时要撤销的东西最少」。真实 profile 最常撞的是
`webServer.register()` 拒绝重复前缀，其次是 `ctx.on` 不可用，本段注册只可能因为
「本插件已经挂过两次」或平台改名而失败。这样也保住了 `test/boot.test.mjs` 早已钉住的
「路由先注册，随后监听器失败 ⇒ 撤销 1 项」这个半挂载用例的逐字含义。

**注册失败的处理**：完全走 g-013 已有的路径 —— `mount` 抛错 ⇒ `reportMountFailure` 打**一条**可读信息
（终端 + `ctx.logger.error` 双通道）并按逆序撤销已注册的 effect，`apply` 从不向外抛，
**绝不让 DSH 启动失败**。三个新形态（`section` 缺失 / 抛错 / 返回非 disposer）在
`test/boot.test.mjs` 里各有一条断言，其中「返回非 disposer」的残余（宿主收下了注册却没给撤销句柄）
按 §91 边界 ②′ 如实断言为 `sections.length === 1` 并写明理由。

### 三、收窄的理由（为什么是「接口也收窄」而不是只收窄 UI）

负责人选的是「接口也收窄」。理由记在这里，避免以后被当成过度设计：

1. **判据必须能被外部证明。** UI 收窄只改了客户端的自觉；`PUT {name:"project:alpha"}` 仍然能改任意段，
   「其他段只读」就只是一个说法。收窄接口后，「只读」是一条有 4xx 码、有 SHA-256 证据的**事实**。
2. **不动旧覆盖的语义。** 收窄发生在**写入口**，不在装配路径：`applyOverrides`/`mergeLayers`/
   `buildEffective`/`detectFrozen` 一行没改，所以 Revision 6 的集成断言（含
   `hide`/`append`/`complete`/scope 链）逐字节保持一致，回归风险集中在新增分支上。
3. **逃生口必须留。** 冻结不等于删掉：层文件仍是唯一事实来源、每次路由请求都重读（§5.5），
   手工编辑它改单条旧覆盖是文档化的逃生口，`?legacy=true` 是整批清除，`?reset=true` 是整层清空。

### 四、测试前后映射表（既有断言强度不降级）

基线 `node --test` = **349 项 / 0 fail**；本 attempt = **377 项 / 0 fail**（净 +28）。
新增文件 `test/custom.test.mjs`（14 项，纯策略内核）。既有用例**没有一条被删除**，被收窄能力影响
的用例逐条等价改写如下（`-` = Revision 6 写法，`+` = Revision 7 写法）：

| 文件:用例 | Revision 6（等价强度） | Revision 7 |
| --- | --- | --- |
| `host.test.mjs` 注册面 | 1 监听器 + 1 路由，2 个 disposer，`disposedCount()` 0→2 | +1 段注册 ⇒ 3 个 disposer，`disposedCount()` 0→2 与 `sectionsDisposedCount()` 0→1；另加一条断言注册定义逐字段等于契约 |
| `history.test.mjs` 动作词表 | `HISTORY_ACTIONS` = 5 个值 | = 6 个值（前 5 个顺序不变），并逐值验证「该带 name / 该不带 name」 |
| `history.test.mjs` 无 name 动作 | 「`reset-layer` 是唯一不带 name 的动作」 | 「整层动作**恰好**是 `reset-layer` + `legacy-clear`」+ 双向断言（带 name 则该拒） |
| `route.test.mjs` 快照顺序 | 5 段名 + index `[0..4]` + complete ×5 | 6 段名 + index `[0..5]` + complete ×6；`rendered` 断言**未变** |
| `route.test.mjs` D2a/b/c、F1 | `DEFAULT_SECTIONS.map(name)` | `globalNames()`（= fixture + 本段，恒最后） |
| `route.test.mjs` effective 视图 | 5 行 | +1 行（本段、空、index 5、`applied:false`） |
| `route.test.mjs` 两层覆盖优先级 | PUT 用户层 `project:alpha` | PUT **保留名** + 直接落盘一条旧覆盖（逃生口），两者同在用户层；merged 仍断 workspace 胜 |
| `route.test.mjs` `complete` 冻结 | `base.sections.length === 6` | `=== sections.length + 1` 且 `.at(-1).name` 是本段 |
| `route.test.mjs` PUT 原子写 | PUT `project:alpha` → 200 | PUT 保留名 → 200；+断言最终段文本、位于 `base` 最后、`rendered` 以它结尾 |
| `route.test.mjs` PUT upsert | 3 次 PUT（含 `hide`）不重复 | 2 次 PUT 保留名不重复 + 旧覆盖**不被扰动**（文件内容逐项断言） |
| `route.test.mjs` PUT 拒绝表 | 13 例（含 `unknown-action`/`unexpected-text`/`invalid-order`） | 20 例：形状类改用保留名（`missing-text`/`text-too-large`/`workspace-unresolved` 等仍可达）+ 6 例非保留名 `403 write-locked` + 4 例保留名非 `replace` 的 `unsupported-action`。`unknown-action`/`unexpected-text`/`invalid-order` **仍在**内核单测与 import 文档校验里覆盖 |
| `route.test.mjs` DELETE 单名 | PUT+DELETE 任意名 → 200/404 | 保留名 200/404 + **旧覆盖在场**的 `403 write-locked`（证明「冻结」先于「404」）+ 不存在的旧名也 403 + `name-too-long` 仍在 |
| `route.test.mjs` 损坏层写 409 | PUT 任意名 → 409 | PUT **保留名** → 409（`layer-not-writable` 仍可达）+ 段数断言 |
| `route.test.mjs` 写入失败矩阵 | `missing-text`/`workspace-unresolved`/404 用任意名 | 改用保留名；旧名一例改断 `403 write-locked` |
| `route.test.mjs` 结构断言 | 4 个写路径必须写完才进缓存 | +`handleLegacyClear`（第 5 个写路径同样受约束） |
| `stage2.test.mjs` 历史机制 | PUT 任意名 ×N | PUT 保留名；「多名字日志」由 `seedHistory()` 直接落盘（旧版本本来就会留下这种文件） |
| `stage2.test.mjs` `hide` 无 after 文本 | PUT `hide` → 记录无文本 | 用 **import 一条保留名 `hide`** 驱动（`hide` 已不可 PUT），断言不变 |
| `stage2.test.mjs` 分段/命名过滤 | 3 次 PUT（a/b/a） | `seedHistory()` 落两条旧记录 + 1 次 PUT 保留名；过滤分别按旧名与保留名各断一次 |
| `stage2.test.mjs` 整层重置 | 2 次 PUT + reset | 直接落盘 3 条（旧 replace/旧 hide/保留名）+ reset；`removed`/`entries` 3 条全断言；reset 记录数 3→1（PUT 不再产生历史） |
| `stage2.test.mjs` reset 非严格 true | `reset=1&name=a` → 200 | `reset=1&name=<保留名>` → 200（同义），`legacy=1` 的同义断言放在新增用例里 |
| `stage2.test.mjs` diff 行级 | 两条 `a` 记录 | 两条保留名记录 + 落盘一条旧覆盖（证明冻结条目不影响 diff） |
| `stage2.test.mjs` reset 版本 diff | PUT a → reset → PUT b | PUT 保留名 → 落盘旧 `a` → reset → PUT 保留名；三段记录全部断言 |
| `stage2.test.mjs` 导出 | 任意名条目 + 无 `exportScope` | 保留名条目 + `exportScope` 两项断言（`{only, omitted:{user,workspace,total}}`） |
| `stage2.test.mjs` dry-run 计划 | 2 条导入（`a` replaced + `c` added，kept 1） | 保留名 1 条 added（kept 2）+ **`mode=replace` 分支**补回 `removed`/`kept` 形状（`added1/removed2/kept0`） |
| `stage2.test.mjs` mode=replace | 本地 `a` replaced + `b` removed | 本地两条旧覆盖全 removed + 保留名 added；历史记录**全量**断言（原为 `slice(0,2)`） |
| `stage2.test.mjs` 导入两层 | 文档带 `a`/`w` | 文档带保留名两条；本地旧覆盖落盘 ⇒ `kept:1`、`['keep', 保留名]` 位置断言不变 |
| `stage2.test.mjs` 导入拒绝表 | 9 例 | 11 例（+ 非保留名 `403 write-locked`、+ 非导入层里的非保留名也 403），并对 `write-locked` 各加一次 `dryRun` 拒绝 + 文件哈希不变 |
| `stage2.test.mjs` 不可读层 409 / 不可解析工作区 400 | 任意名文档 | 保留名文档（409/400 仍可达） |
| `integration.test.mjs` 快照顺序 | 5 段/index `[0..4]`/complete ×5 | 与真实 `assemble()` 对齐（段数动态），+断言本段最后 |
| `integration.test.mjs` `complete` 冻结 | PUT `test:complete` | 落盘旧 `test:complete` 覆盖（逃生口）+ PUT **保留名**；冻结判据逐字保留，+断言保留段被整段丢弃的原因 |
| `integration.test.mjs` D2 并发 | 4 段名 | 5 段名（+保留名） |

**净新增断言（本 revision 专有）**：注册定义（名字/order>10200/`interpolate===false`）、disposer 记账与卸载后无残留
（真实 cordis fiber `dispose()`）、未配置时 `renderPrompt(assemble())` 与「没装插件」逐字节相同、
保留名 `replace` 后最终段文本逐字节相等且位于 `sections` 最后、用户文本含 `{{未定义}}`/畸形 `{{` 不抛且原样保留
（含「同样的文本在插值段里会抛」的**对照组**）、每条 403/400 前后文件 SHA-256 不变、
`legacy=true` 三情形（有旧覆盖 / 无旧覆盖 / 与 reset 冲突）、import 带其他名 403 + 文件不变（dry-run 亦然）、
export 只含保留名且显式声明省略、加上 `test/custom.test.mjs` 的 14 项纯策略断言。
`git diff` 计数：**+242 条 `assert.`**、-53 条（改写），**新增 20 处 `test(...)`**、移除 6 处（改写为等价用例）。

### 五、负向对照（改坏 → 红 → 还原 → 绿）

三条，逐条都在 worktree 内做，「还原」用 `git checkout` + `shasum -a 256` 确认逐字节回滚：

| # | 改坏 | 期望红 | 实测（`node --test`，基线 377 项 0 fail） |
| --- | --- | --- | --- |
| ① | `index.js` 去掉 `ctx.systemPrompt.section(...)` 那段注册 | 注册定义、disposer 记账、零贡献逐字节、`{{}}` 原样保留、快照多一行 —— 全红 | **27 fail / 350 pass**，命中 `boot: the reserved section is registered…`、`host: mounting registers … one prompt section`、`integration R7: with nothing configured … byte-identical`、`integration R7: a reserved replace lands LAST`、`integration R7: an unknown {{reference}} …`、`integration R7: the plugin registers one reserved section`、以及所有依赖段数的快照/D2/F1 用例 |
| ② | `core/custom.js` 的 `assertWritableSection` 去掉名字闸门（放开任意名） | `403 write-locked` 与「拒绝时 SHA-256 不变」红 | **4 fail / 373 pass**：`custom: a write to any other name is 403 write-locked…`、`overrides PUT: every rejection…`、`overrides: the write lock is checked before anything can be written, proven by SHA-256`、`refresh: a failed write never leaves the cache at odds with the file` |
| ③ | `core/custom.js` 的 `assertImportableDocument` 直接 `return`（放开 import 其他名） | import 的 `403` 与「所有文件 SHA-256 不变」红 | **3 fail / 374 pass**：`custom: an import document carrying any frozen name is 403 write-locked…`、`custom: the refusal message is bounded…`、`stage2: every rejected import leaves BOTH config files and the history byte-identical` |

三条都「改坏 → 红 → `git checkout` 还原 → `shasum -a 256 -c` 逐字节确认 → 绿（377/0）」，
还原后的哈希与改坏前一致（`index.js` `eb721389…`、`core/custom.js` `d87ce69b…`）。

### 六、未验证项 / 交给主管（诚实清单）

- **「注册段进入真机最终 prompt」未验证**：注册是在**真包真 context** 上做的（`test/integration.test.mjs`
  的 R7 用例组：`ctx.plugin(SystemPrompt)` + 真 `assemble()` + 真 `renderPrompt`），
  但「重启后的 `dsh web` 把它装配进实际发出去的 prompt」需要一个宿主重启才能观察，
  本轮**没有重启**（brief 明令禁止）⇒ 按未验证项记录。
  > **更正（2026-09-29，真机已验）**：本条已闭合。负责人重启 `dsh web` 后，主管在真外壳内实测：
  > `GET /snapshot` 的 `base.sections` 末项即 `prompt-setting:custom-prompt`（`text:""`，`baseCount=11`）；
  > 页面保存文本后该段 `applied:true` / `action:"replace"` / `overrideLayer:"user"`，且最终 `rendered` 含该文本；
  > 点「恢复默认」后段回到空、`overrides.json` SHA-256 逐字节回到原值。证据见 `.dsh-graph` 的
  > `versions/v0.1.0/goals/g-014/goal.md`「§七·补」与 g-014 评论区。
- **多轮真实会话中的持久性未验证**：本轮的证据是「同一进程内多次 `assemble()` 一致」，
  不是「跨重启/跨会话一致」。
- **`complete:true` scope 下的最终行为只在离线双桩与真包 `assemble()` 两种路径验证**；
  真机上哪个 scope 带 `complete` 取决于用户的 preset，不在本插件可控范围。
- **客户端半仍是 Revision 6 的编辑器**（写任意名会收到 `403`）：契约 §7 限制 21 已写明，
  UI 重排是另一个目标。
- **`legacy-clear` 这个历史动作没有客户端文案**：`client.js` 的 `histAction.*` 词典里没有这一项，
  面板会渲染原始动作字符串。这是刻意的「不猜」行为，但要等 UI 目标补文案。

### 七、本轮实测证据

| 项 | 命令 | 结果 |
| --- | --- | --- |
| 全量 | `node --test`（包目录） | **377 / 377 pass / 0 fail / 0 skipped**（基线 349 ⇒ **+28 条**；其中 `test/custom.test.mjs` 14 条是新文件） |
| 语法 | `node --check`（`index.js`、`client.js`、`core/*.js`、`scripts/*.mjs`、`test/*.mjs`） | 全通过 |
| 打包 | `npm pack --dry-run --cache /tmp/g014-npm-cache` | **17 个文件**（基线 16 → +`core/custom.js`）、`test/` **命中 0**、包体 284.6 kB / 展开 872.3 kB |
| 兼容自检 | `node scripts/check-compat.mjs` | 退出 0；`兼容（在已测试范围内）`（`0.1.7-rc.2`） |
| 负向对照 | 三条「改坏 → 红 → `git checkout` 还原 → `shasum -a 256 -c` → 绿」 | 27 / 4 / 3 fail；还原后哈希逐字节一致，全量回到 377/0 |
| 契约 diff | `CONTRACT.md` | +470 行（Revision 7 摘要 + §4.1/§4.3/§4.4 就地修订 + §10/§11.1/§12 就地修订 + 新增 §15 共 9 个小节 + §7 新增 6 条限制） |
| 客户端半 | 未改 `client.js`（本目标只做宿主半；`test/client.test.mjs` 109 条全绿） | 见 §六 未验证项与 `CONTRACT.md` §7 限制 21 |

## 93. 设置页重排为四个一级 tab（g-015，2026-09-29，基线 `f02463a`）

负责人反馈「页面太长」。这个目标把设置页按**功能与使用频率**分成四个一级 tab，固定顺序、默认第一个：
「我的 Prompt」（唯一写入口）/「提示词总览」（纯只读）/「历史与备份」/「高级」。
同时把 Revision 6 的**编辑/新建覆盖 UI 整块删掉**——这是产品决定，不是简化：写入面已经是**一个名字宽**
（`CONTRACT.md` §15.1），一个提供更多写入口的 UI 就是一个提供宿主必然拒绝的写入口的 UI。

### 一、侦察到的现状（逐条读自本 worktree 的 `client.js`，行号为改动前）

| 事实 | 位置 | 结论 |
| --- | --- | --- |
| 页面是一条长列：标题/副标题 → 会话选择器 → 状态卡 → 视图页签 → 编辑器槽位 → 面板 | `renderSection` ~`:5109` | 「太长」的主因 |
| 覆盖视图把覆盖列表 + 差异 + 历史 + 层重置 + 导入导出串在一起 | `renderOverridesView` ~`:4982` | 五个不同频率的面板挤在一个视图里 |
| 已有 `tabs()` 助手，优先 `SegmentedTabs`、否则自绘 `role="tablist"`（**g-063 第三轮起只走自绘**，见 §4.2） | ~`:1184` | 直接复用，不自造导航 |
| 客户端**没有**保留名常量，保存走任意名 | 全文 | 与 Revision 7 契约不符（§7 限制 21） |
| 历史动作词表缺 `legacy-clear` 的客户端文案 | `historyActionLabel` ~`:2514` | g-014 遗留：会渲染原始动作串 |

### 二、落了什么（函数级，只动 `packages/dsh-prompt-setting/{client.js,test/client.test.mjs,README.md,NOTES.md,CONTRACT.md}`）

**新增 / 重写**

| 位置 | 内容 |
| --- | --- |
| 常量区 | `RESERVED_SECTION_NAME = 'prompt-setting:custom-prompt'`（`core/custom.js` `CUSTOM_SECTION_NAME` 的**字面孪生**，两侧靠测试逐字比对）、`RESERVED_SECTION_ACTION = 'replace'`、`MAIN_TABS = ['mine','overview','history','advanced']`、`LAYERS`；`VIEWS` 去掉 `'overrides'`（只留 `sections`/`full`）；删掉 `EDIT_ACTIONS`/`ACTIONS` |
| `reservedTextOf(ovs, layer)` | 从 `merged.overrides`（装配真正应用的那张表）读保留段在该层的文本；`null` = 该层没这条覆盖 |
| `renderStatusLine` | 顶端**一行**：挂载 / 冻结三态 / 构建戳三个 tag + 刷新按钮；三个 `data-status-*` 标记供探针直读，tag 的 `title` 带上原因 |
| `renderStatusDetail` | 「高级」里的完整状态区（`data-region="status-detail"`）：挂载、生成时间、两层 `enabled/path/reason`、`data-region="build"`（两个指纹）、三条冻结/两条构建戳解释、`data-region="renderer-info"` 与降级原因（`data-primitives-failure`） |
| `renderMinePanel` | 「我的 Prompt」：层选择（`data-region="mine-layer"`，复用 `user`/`workspace` 语义）+ 文本框（`data-role="mine-text"`）+ 保存（`data-action="mine-save"`）/ 取消（`data-action="mine-cancel"`，仅 `dirty` 可用，纯客户端复位草稿、不发请求、无二次确认）/ 恢复默认（`data-action="mine-reset"`）；`data-mine-state` = `unconfigured`/`dirty`/`saving`/`saved`/`error`；失败时渲染完整 `errorBanner`（`data-mine-error`，映射文案 + 原始 code + 宿主 message）；冻结或 `applied:false` 时渲染 `data-warning="mine-frozen"` |
| `renderOverviewPanel` | 「提示词总览」：保留 `data-region="view-tabs"`（组 `view`，值 `sections`/`full`）——两个只读答案都还需要，且都不写 |
| `renderHistoryTab` | 「历史与备份」：历史面板 + 差异 + 导入导出（`data-region="history-tab"`） |
| `renderAdvancedTab` | 「高级」：只读旧覆盖列表 + 两个层级按钮 + 完整状态区 |
| `renderOverridesList` | 由 `renderOverridesView` 改写：删掉 `data-action="undo"` 与 `data-action="reset-section"` 两个写入口，其余标记（`data-override-row/-layer/-action/-applied/-reason`、`data-overrides-total`）逐字保留，新增 `data-override-reserved` 与 `data-note="overrides-read-only"` |
| `renderLayerReset` | 改用「高级」自己的层状态 `advancedLayer`，同一块里给出两个按钮：`data-action="legacy-clear"`（`legacy=true`，只清旧覆盖、保留「我的 Prompt」）与 `data-action="reset-layer"`（`reset=true`），并把整层 / 冻结 / 保留三个计数分别标记 |
| `renderConfirm` | 四种 kind：`mine-reset`、`legacy-clear`、`reset-layer`、`import`（删掉 `reset-section`） |
| `sectionRow` | 只读化：删掉行内「编辑」开关与它承载的表单；`data-action="expand"` 披露保留（新增 `aria-expanded`），新增按 `section.action` 派生的状态 tag（已覆盖/已隐藏/追加），并把 `editGate` 的结论以 `data-warning="edit-disabled"` **陈述**出来（只读，不再是 disabled 开关） |
| `renderSectionsView` | 删掉 `inlineEditor` 形参与「新增一段」入口；保留过滤器与总数/命中数；新增 `data-action="copy"`；过滤掉保留段并给一行 `data-note="reserved-own-tab"` 说明 |
| `tabs()` | primitives 分支外面包一层 `display: contents` 的容器承载 `data-tab-group`，使该标记在**两个分支**都成立（此前只有 fallback 有） |
| 状态 | 新增 `tab`（默认 `'mine'`）、`mineLayer`/`mineDraft`/`mineStatus`、`advancedLayer`；删除 `editor` 与编辑器 ref/effect |
| 动作 | 新增 `setTab`/`setMineLayer`/`setMineText`/`saveMine`/`requestMineReset`/`setAdvancedLayer`/`requestLegacyClear`/`clearLegacy`/`resetMine`；`saveMine` 发 `PUT /overrides`，body 恒为 `{layer, session?, section:{name: 保留名, action:'replace', text}}`；`resetMine` 发 `DELETE /overrides?layer=…[&session=…]&name=<保留名>`；`clearLegacy` 发 `...&legacy=true` |
| 懒加载 | 历史 effect 的判据由 `view !== 'overrides'` 改为 `tab !== 'history'`：不开该 tab 时仍然只有三条基线请求 |
| 词典 | 删掉 40 个随 UI 一起消失的键（`edit*`/`append*`/`block*`/`feedback*`/`ovUndo`/`resetSection*`/`viewOverrides` 等）；新增 30 个（`tabMine/tabOverview/tabHistory/tabAdvanced`、`mine*` 16 个、`overviewReservedNote`、`stHidden`/`stAppended`、`resetLegacy*`、`advReservedTag`/`advReadOnlyNote`、`histAction.legacy-clear`）；另补 3 个 g-014 遗留的**未翻译**错误码（`write-locked`/`unsupported-action`/`conflicting-query`——此前会渲染原始 code）。zh/en 两侧仍各 256 键、键集相等 |

**删除（不留不可达路径）**：`renderEditor` 整个函数、`editorRoute`/`editorActions`/`editorEntry`/`editorFocusRole`/`editorPlacement`/`entryFeedback`/`layersHolding`、
状态 `editor` + 打开/关闭/改名/改动作/改层/改 order 的 11 个动作 + `save` + `removeOverride` + `resetSection` + `requestResetSection`、
「打开面板时滚动 + 落光标」的 `editorFocus` ref 与 effect、`renderEditor` 的槽位与 `rootRef` 传参。

### 三、删除用例映射表（逐条，既有断言强度不降级）

`test/client.test.mjs` 基线 **109 条**；本 attempt **92 条**（净 −17：删 37、增 20。`node --test` 全包 377 → 360）。

| 被删用例（Revision 6） | 去向 / 等价替代 |
| --- | --- |
| 「replace saves without an order and promises the next turn」 | → 「我的 Prompt」保存：断言 `PUT` 的 URL、method 与 body（名字 = 宿主常量、`action='replace'`、text 逐字），并断言 `dirty → saved` |
| 「the add entry is a separate, reachable entry…」 | 删除。`append-new` 入口不存在（新增断言：总览里 `data-action` 非写集、无 `data-action="edit"`） |
| 「the add entry carries a target index, and a bad index is refused locally」 | 删除。`append` + `order` 已不是本页能产生的写入（宿主 §4.1 只接受保留名 + `replace`） |
| 「the edit entry locks the name and offers only replace/hide」 | 删除。动作 tab 与只读段名一起消失（保留段名由 `RESERVED_SECTION_NAME` 固定，由常量一致性用例覆盖） |
| 「the edit entry defaults to replace and mirrors an existing hide」 | 删除。同上；「镜像已有 action」的能力随任意名写入一起消失 |
| 「neither entry reaches the pre-save check on a normal path」 | 删除。`overrideFeasibility`/`blockText` 仍在（只读诊断用，见下一条），但不再是写前闸门 |
| 「a registered name in the add entry is reported immediately…」 | 删除。同名冲突只能由「新建」产生，入口已不存在 |
| 「a name another plugin added is fed back immediately as well」 | 删除。同上 |
| 「an empty name in the add entry is refused locally as missing-name」 | 删除。名字不再由用户输入 |
| 「the pre-save check still fires when the world moves under an open panel」 | 删除。没有「打开的编辑面板」可被世界移动 |
| 「an own-override row is edited through the entry that can re-save it」 | 删除。逐行写入口不存在 |
| 「an appended section is re-editable as the append it is」 | 删除。同上 |
| 「editing a section draws the form inside that section row」 | 删除。没有行内表单；行只读披露由「overview: copy/expand」用例覆盖 |
| 「the append entry owns no row and keeps the page-level slot」 | 删除 |
| 「an own-override row opens its form at its own entry」 | 删除 |
| 「a filtered-away row sends the form to the slot without losing the text」 | 删除。`editorPlacement` 的三种回退随之删除 |
| 「a row that a reload removes sends the form to the slot too」 | 删除。同上 |
| 「a view switch keeps an open row form reachable」 | 删除。同上 |
| 「opening an edit form puts the caret in the text, once per session」 | 删除。`editorFocus` 滚动/落光标机制整块删除 |
| 「the append entry puts the caret in the name field」 | 删除 |
| 「the row switch closes the form it opened」 | 删除 |
| 「only the row that holds the open form reports itself expanded」 | 删除。`editSwitches` 助手改为断言「一个都不存在」 |
| 「opening another row folds the first and moves the one form」 | 删除 |
| 「expanding a row pulls the form in with the smallest scroll」 | 删除 |
| 「a node with no scrollIntoView is survivable」 | 删除（`scrollIntoView` 已无调用方） |
| 「a row cannot fold the append entry it does not own」 | 删除 |
| 「folding and re-opening the same row re-arms scroll and caret」 | 删除 |
| 「the workspace layer is refused locally when no session is selected」 | → 「我的 Prompt」workspace 无 session：本地拒绝、0 次写、`data-mine-state=error` + `error.workspace-unresolved` |
| 「a saved override is re-read from a changed snapshot」 | → 保存后重读 `merged.overrides`，文本框显示已存储文本、状态回到 `saved` |
| 「overrides can be listed and undone, one entry at a time」 | → 「the legacy override list is read-only」：列表与每行标记逐字断言，且 `undo`/`reset-section`/`edit`/`delete` **一个都不存在**、0 次写 |
| 「restoring one section default asks first and then clears every layer that holds it」 | → 「恢复默认」只作用于保留名：二次确认（`data-confirm-kind="mine-reset"`）→ 一条 `DELETE …&name=<保留名>` |
| 「a section held by both layers clears both, one request per layer」 | 删除。「一次清多层」只可能是跨层任意名删除，写面不支持 |
| 「overrides view: the override list, the history log, the transfer panel, the layer reset」（sweep） | 拆为「history: 日志 + 差异 + 传输」与「advanced: 只读列表 + 两个按钮 + 状态区」两条 sweep 用例 |
| 其余 4 条 sweep「overrides view / editor / editor entry…」 | 改写为「advanced: …」「mine: …」「overview: …」，标记与文案逐条换成新面板的 |

**仍在用的断言一条没放宽**：`data-region="sections"/"filters"/"full"/"diff"/"history"/"history-diff"/"transfer"/"layer-reset"/"confirm"/"status"/"build"/"session*"`、
`data-diff-*`、`data-import-*`、`data-history-*`、`data-error-code`、`data-renderer`、`data-build*`、`data-frozen-state*`、ARIA 树用例、
降级渲染器用例、会话选择器全部用例均保留（只在需要时先切到拥有该面板的 tab）。

### 四、本 revision 专有新增断言

① 四个 tab 存在且**顺序**逐值等于 `['mine','overview','history','advanced']`；② 默认 tab = `mine`（`data-active-tab` 在容器与根上各一份）；
③ 切 tab 只渲染对应面板（一个 `data-region="tab-panel"`、其 `data-tab-value` 等于激活值，其余 tab 的顶层 region 数量为 0）；
④ 保存请求 URL/method/body：`section.name` 与 `import { CUSTOM_SECTION_NAME } from '../core/custom.js'` **逐字相等**且 `action='replace'`；
⑤ 恢复默认：先 `data-region="confirm"`（`mine-reset`）→ 0 请求 → 一条 `DELETE ...&name=<保留名>`；
⑥ 只读总览：两个内层视图 × 两个渲染器分支，`data-region="editor"` 与写类 `data-action` 均不存在，且 `copy` 仍在；
⑦ 高级两个按钮：`legacy-clear` → `...&legacy=true`、`reset-layer` → `...&reset=true`，各自先渲染二次确认，取消则 0 请求；
⑧ 冻结警告可见：`data-warning="mine-frozen"` + 原因；⑨ 保留名常量一致性（见 ④）；⑩ `histAction.legacy-clear` 在历史行里渲染为文案而非原始动作串；
⑪ 保留段不在总览重复展示（`data-note="reserved-own-tab"`）；⑫ 段状态 tag 由 `section.action` 派生；⑬ `write-locked`/`unsupported-action`/`conflicting-query` 三个错误码有 zh/en 文案。

### 五、负向对照（改坏 → 红 → 还原 → 绿）

三条，逐条在 worktree 内做；「还原」用备份副本回写（**不用 `git checkout`**，因为本轮改动尚未提交，
checkout 会把整个改动回滚掉），并用 `shasum -a 256 -c` 确认逐字节回到改坏前：

| # | 改坏 | 期望红 | 实测（`test/client.test.mjs` 单文件，92 项基线 0 fail） |
| --- | --- | --- | --- |
| ① | 在 `renderSectionsView` 里放回一个 `data-action="edit"` 按钮 | 「总览无写入口」类用例红 | **2 fail / 90 pass**：`client: 「提示词总览」 renders no write entry at all`、`client: a non-overridable section states its verdict and its reason` |
| ② | 把默认 tab 从 `'mine'` 改成 `'overview'` | 「顺序与默认 tab」「我的 Prompt 保存」类用例红 | **9 fail / 83 pass**：默认 tab、保存/恢复默认/失败/workspace 五条写面用例，以及两条英文横扫（缺 `data-active-tab=mine` 等分支标记） |
| ③ | 去掉 `legacy-clear` 的二次确认（`onClick` 直接调 `clearLegacy(layer)`） | `data-confirm-kind="legacy-clear"` 与「先确认再写」类用例红 | **4 fail / 88 pass**：`「清除全部覆盖」 confirms first…`、`「清除全部覆盖」 can be cancelled without writing`、两条英文横扫（缺 `data-confirm-kind=legacy-clear`） |

三条都「改坏 → 红 → 备份回写 → `shasum -a 256 -c` 逐字节确认 → 绿（92/0；全包 360/0）」；
还原后 `client.js` 哈希 `6f585108…`、`test/client.test.mjs` 哈希 `a5eececf…`，与改坏前一致。

### 六、未验证项 / 交给主管（诚实清单）

- **`legacy=true` / `reset=true` 新路由的真机行为本轮无法验证**：客户端半由 DSH 自身 HMR 热替换，不重启即可验；
  但**宿主仍是 Revision 6 的**（新路由 `?legacy=true` 需要重启 `dsh web` 才注册），因此真机只验证了
  「四个 tab 可见可切 / 默认 tab 正确 / 「我的 Prompt」能保存」（保存走的是 Revision 3 就有的 `PUT`），
  `legacy=true` 的真机返回值标「未验证（需重启）」。
  > **更正（2026-09-29，真机已验）**：本条已闭合。宿主重启后主管实测新路由：空层 `?legacy=true` ⇒
  > 200 `count:0` / `history:null`；`reset=true&legacy=true` 同时给 ⇒ 400 `conflicting-query`；
  > `?reset=true` 原语义不变。证据见 `.dsh-graph` 的 `goals/g-014/goal.md`「§七·补」与 g-015 评论区。
- **滚动手感与 VoiceOver 层级朗读未验证**：tab 切换后的焦点位置、`SegmentedTabs` 在真实 DSH 里的键盘行为
  没有在真机上逐项走查（本机只做了 CDP DOM 探针，不做朗读）。（**g-063 第三轮起 tab 两分支都自绘**，
  该件的键盘行为已与本页无关；本条剩下的对象是其它官方原子及其自绘控件。）
- **`mine-frozen` 的两种来源未在真机分别复现**：一种是 `frozenScope:"session"` + `frozen:true`，
  另一种是保留段 `applied:false`；两者都由单测覆盖，真机需要构造 `complete` 段才能触发。
- **英文文案的字距/换行未在真机核对**：只保证 en 渲染横扫无 CJK、无裸键。

### 七、本轮实测证据

| 项 | 命令 | 结果 |
| --- | --- | --- |
| 全量 | `node --test`（包目录，worktree `.worktrees/g-015-att-01`） | **360 / 360 pass / 0 fail / 0 skipped**（基线 `f02463a` = **377 / 0**；`test/client.test.mjs` 109 → 92，见第三节映射表；其余 5 个测试文件一条未动） |
| 客户端单文件 | `node --test test/client.test.mjs` | **92 / 92 pass / 0 fail** |
| 语法 | `node --check client.js`、`node --check test/client.test.mjs` | 通过 |
| 词典 | 键集比对 | zh/en 各 **256** 键、**对称差为空**；死键仅剩基线就有的 2 个（`nextTurn`/`importBadJson`，未动） |
| 英文横扫 | `test/client.test.mjs` 内 | 39 个场景、6946 条渲染字符串、80 个必达分支标记，零 CJK、零裸键 |
| 打包 | `npm pack --dry-run` | 文件数不变（本轮不新增文件），`test/` 仍被排除；包体比基线略小（`client.js` 净减约 20 kB） |
| 负向对照 | 三条「改坏 → 红 → 备份回写 → `shasum -a 256 -c` → 绿」 | 2 / 9 / 4 fail；还原后哈希逐字节一致，全量回到 360/0（详见第五节） |
| 契约 diff | `CONTRACT.md` | §13 由 2 节重写为 **7 节**（四个 tab 的标记、唯一写入口、只读总览、历史/高级、四种二次确认、常量一致性）；§7 限制 21 由「客户端仍是 Revision 6 编辑器」改写为「g-015 已解决」；§12.1/§12.3 的交叉引用随之更新 |
| 文档 | `README.md` | 顶部能力描述、包内容表、i18n 表（39 场景 / 6946 字符串 / 80 标记）、新增「设置页的四个一级 tab」章、Revision 7 边界章标题与限制 21 |
| 哈希 | `shasum -a 256` | `client.js` `6f585108…`、`test/client.test.mjs` `a5eececf…`（负向对照断言基线） |

**真机验证（真浏览器 CDP：真 Chrome 154 + 真 React 18.3.1 + 真 DOM + 本 worktree 的 `client.js` 字节）**

配方：`node` 内置 `WebSocket` 驱动 CDP（无第三方依赖）；Chrome `--headless=new --no-sandbox --remote-debugging-port=9333`；
一个只读静态服务器把**本 worktree 的** `client.js`（`shasum` `6f585108…`，逐字节确认）与 React 18 UMD 发给页面；
页面用真实 `ReactDOM.createRoot` 渲染真实组件，`fetch` 用内存路由打桩，其余（模块加载器、`ctx`、locale 座位）最小替身。
探针按真人方式 `el.click()` 与原生 setter + `input` 事件驱动，读回真实 DOM：

| 断言 | 实测 |
| --- | --- |
| 四个一级 tab 与顺序 | `['mine','overview','history','advanced']`（`data-tab-key="main"` 的按钮数组） |
| 分组标记在两个分支都在 | `[data-region="tabs"] [data-tab-group]` = `main` |
| 默认 tab | 容器 `data-active-tab="mine"`、根容器 `data-active-tab="mine"`、`data-region="tab-panel"` **恰好 1 个**且 `data-tab-value="mine"` |
| 切 tab 只渲染对应面板 | overview：`{history:0, transfer:0, overrides:0}`；history：`{history:1, transfer:1, overrides:0}`；advanced：`{overrides:1, layerReset:1, statusDetail:1, history:0}`；每次仅 1 个 panel |
| 「我的 Prompt」能保存 | `data-mine-state` 走 `unconfigured → dirty → saved`；真发出一条 `PUT /prompt-setting/overrides`，body = `{"layer":"user","section":{"name":"prompt-setting:custom-prompt","action":"replace","text":"my own house rules from a real browser"}}`；保存后文本框仍显示该文本，notice = `success` |
| 总览确实无编辑入口 | `document.querySelectorAll('[data-region="editor"]').length === 0`；写类 `data-action` 过滤结果 `[]`；实际 `data-action` 全集 = `['copy','expand','refresh','session-apply','session-global']`；`[data-region="mine"]` 在总览打开时为 0；保留段说明行文本正确 |
| 高级的二次确认真的挡住请求 | 点 `legacy-clear` 后 `data-confirm-kind="legacy-clear"`，此时 DELETE 计数 **0**；点「取消」后确认卡消失、DELETE 仍 **0** |
| 一行状态摘要 | `data-status-mount="true"`、`data-status-frozen="unfrozen"`、`data-status-build="unknown"`，三个 tag 文案可读 |
| 控制台/加载错误 | `__PROBE__.errors === []`（模块加载、`apply`、React 渲染全程无异常） |

**真机未覆盖的部分（诚实说明）**：这条探针验证的是**真实浏览器里的真实组件与真实字节**，但它不是
`dsh web` 设置页外壳内的那一次渲染 —— 原因有两条，都不是本轮能绕开的：

1. **运行中的 `dsh web` 服务的是主工作树的 `client.js`**：插件在 profile 里是
   `link:.../dsh-prompt-setting/packages/dsh-prompt-setting`，宿主用
   `fileURLToPath(new URL('./client.js', import.meta.url))` 读自己那份，因此它读到的是**主工作树**的文件；
   而主工作树（`main` 语义的已发布分支）本轮**禁止改动**。所谓「HMR 热替换不重启就能验」的前提是
   被服务的那份文件在变，这里不成立。
2. **`http://127.0.0.1:3080` 对非浏览器请求返回 401**：会话凭证由 `dsh web` 的进程令牌 URL 行下发，
   本会话拿不到；即使用无头 Chrome 直连该端口也只会拿到 401。而重启 `dsh web` / 装卸插件 / 改 profile
   都在硬性禁止之列。

因此以下三项**仍未在 `dsh web` 外壳内验证**，留给主管：真机滚动手感、tab 切换后的焦点位置与 VoiceOver
层级朗读、`SegmentedTabs`（primitives 分支）在真实 DSH 里的键盘行为（**g-063 第三轮起该件已不再使用**，
tab 两分支都自绘，见 §4.2）。

## 94. 「查看范围」默认收成一行摘要 +「更改」展开（g-016，2026-09-29，基线 `cc9f844`）

g-015 把设置页切成四个 tab，但**共用的会话选择器仍然整块展开**，所以「页面太长」只解决了一半。
本目标把它改成**折叠区**：默认只有一行摘要 + 一个「更改」开关，选中范围后自动收回去。

### 一、问题（主管真机实测，逐条为既有事实，不是推测）

| 事实 | 数字 |
| --- | --- |
| `data-region="session"`（搜索框 + 30 个会话的分组树 + 分页 + pinned + 4 行帮助文案） | 高约 **500px** |
| `data-region="tabs"` 的 y 坐标 | **≈789** |
| `data-region="tab-panel"` 的起始 y | **≈1025**（折线 900 以下） |
| 结论 | 打开页面**看不到任何 tab 内容**，必须先滚动 |

### 二、落了什么（函数级，只动 `packages/dsh-prompt-setting/{client.js,test/client.test.mjs,README.md,NOTES.md,CONTRACT.md}`）

| 位置 | 内容 |
| --- | --- |
| `scopeSection(t, m, a, body)`（**新增**） | 「查看范围」卡片的唯一出口。永远渲染一行 `data-region="scope-summary"`：`h3` 标题 + `data-role="scope-summary-label"`（可读范围名）+ **仅在降级时**出现的 `data-role="scope-summary-hint"` + 一个 `UI.Button`（`data-action="scope-toggle"`、`variant="outline"`、`aria-expanded`/`data-expanded` = `m.scopeOpen`、文案 `scopeEdit`/`scopeCollapse`）。`data-scope-open` 落在 `data-region="session"` 上，`body` 只在 `m.scopeOpen` 时展开渲染（`...(m.scopeOpen ? body : [])`，body 项本身就是同级兄弟，不新增包裹层，既有 `elementChildren`/ARIA 结构断言不受影响） |
| `renderSession`（**改写，行为不变**） | 手动降级分支与正常分支都改为「组装 body → 交给 `scopeSection`」；两个分支各自删掉原来自己渲染的 `h3`（标题现在在摘要行里），返回语句由 `h('section', …)` 改为 `scopeSection(t, m, a, children)`。body 内容（pinned / `session-current` / 搜索 / 计数 / 树或列表 / no-match / empty / degraded / 键盘提示 / note）**一个标记都没动** |
| 样式（新增 3 个常量） | `scopeSummaryStyle`（`display:flex; align-items:center; gap:8; flexWrap:wrap; minHeight:24`）、`scopeSummaryTextStyle`（13px / lineHeight 20px / `token.labelPrimary`）、`scopeSummaryHintStyle`（`metaStyle` + lineHeight 18px）；沿用既有 token 与 `cardStyle` / `headingStyle` / `metaStyle`，不新增依赖、不新增颜色 |
| 状态 | 新增 `const [scopeOpen, setScopeOpen] = React.useState(false)`；`model.scopeOpen` |
| 动作 | 新增 `toggleScopeOpen: () => setScopeOpen((open) => !open)`；新增局部 `closeScope = () => setScopeOpen(false)`，只在**完成选择**的动作里调用：`pickSession`、`useCurrent`、`useTypedId`、`onSessionKeyDown` 的 Enter 两支（选中高亮行 / 无匹配时按输入 id）、`applyManual`、`useGlobal`。`toggleScope`（工作区分组）、`showMoreScope`、`setSessionQuery` **不调用**它 |
| 词典 | zh/en 各新增 **4 键**：`scopeEdit`（更改 / Change）、`scopeCollapse`（收起 / Collapse）、`scopeSummaryManual`（会话服务不可用：手动输入 id / Session service unavailable: type an id）、`scopeSummaryFlat`（工作区服务不可用：平铺列表 / Workspace service unavailable: flat list）。挂载后 `Object.keys` zh = en = **298**（含运行期注入的 `error.*`）、对称差为空 |

**手动降级分支也一起折叠**：理由是一致性（「查看范围」在任何座位下都先是一行），且降级态本来也没有树可藏；
摘要行用 `scopeSummaryManual` 说明「会话服务不可用」，比把整段 `sessionLimit` 长句摊在首屏更符合「必要状态提示」。

### 三、用例映射表（既有断言一条未放宽，只加了「先展开」这一步）

`test/client.test.mjs` 里需要断言选择器**内部**的用例，把 `makePage(...)` 换成 `makeOpenPage(...)`
（= `makePage({ scopeOpen: true })`）。`makeOpenPage` 只是让 harness 在**每次 `flush()` 前**先点一次
「更改」（选择后组件会自动收起，所以是每次而不是一次）——**用例正文、断言内容、断言强度全部零改动**。
基线 **92** 条 → 本轮 **97** 条（净 +5：新增 5 条，既有 92 条一条未删）。

| # | 用例（`makeOpenPage`，共 24 条 / 29 处页面构造） |
| --- | --- |
| 1 | `the session selector defaults to the current view session` |
| 2 | `switching to the global option drops ?session= and re-reads the snapshot` |
| 3 | `a missing useSessions degrades to a manual id and says so` |
| 4 | `a useSessions hook that throws degrades instead of blanking the panel` |
| 5 | `the session picker renders a bounded list at every catalog size` |
| 6 | `the session search matches title, path and id, case-insensitively` |
| 7 | `a query that matches nothing becomes a manual session id` |
| 8 | `the pinned entries are never filtered away` |
| 9 | `picking a row refills the search box with the readable title` |
| 10 | `the session list is keyboard reachable` |
| 11 | `the scope picker groups sessions by workspace, like the sidebar` |
| 12 | `the scope tree keeps the ancestor workspace of every search match` |
| 13 | `a workspace group folds, unfolds, and pages its rows in` |
| 14 | `the scope tree never renders the whole catalog (200 / 500 / 2000 sessions)` |
| 15 | `a missing useWorkspaces degrades to the flat searchable list` |
| 16 | `every workspace node advertises and toggles its expansion state` |
| 17 | `the folder glyph is the sidebar artwork in both renderer branches` |
| 18 | `the selected session and the pinned scope carry an explicit selected mark` |
| 19 | `the「查看范围」tree is a standard ARIA tree (tree > treeitem + group > treeitem)` |
| 20 | `opening and shutting a workspace adds and removes its group, never an empty one` |
| 21 | `a search keeps the tree shape, including the ungrouped bucket` |
| 22 | `with no workspaces every session stays level 2 inside the named bucket` |
| 23 | `the「显示更多」action is a child of its group, never a tree child` |
| 24 | `the flat fallback declares a listbox instead of faking a tree` |

英文渲染横扫（`EN_SWEEP_CASES`）里**要给选择器打标记/断言其文案**的 4 个场景同样只加了 `scopeOpen: true`
（`status card: an unmounted assembly and a degraded session seat`、`session selector: the workspace tree,
its archived note and its search hint`、`session selector: the flat fallback says it is degraded`、
`session selector: a catalog over both render caps warns instead of spreading`），断言逐条不变。

**新增 5 条**（均为折叠态本身）：

| 用例 | 断言 |
| --- | --- |
| `the「查看范围」picker ships collapsed, with no body on screen` | `data-scope-open="false"`；摘要含标题与 `当前：Alpha three`；`session-tree`/`session-list`/`session-pinned`/`session-search`/`scope-search-hint`/`session-current`/`group-toggle`/`scope-more` **逐个断言节点数为 0**；`scopeSearchHint`/`sessionKeyboardHint`/`sessionSelectedNote`/`sessionGlobalNote` 四行帮助文案**不在渲染字符串里**；降级座位（无 `useSessions`）与扁平座位（无 `useWorkspaces`）各给出 `scopeSummaryManual` / `scopeSummaryFlat` 提示，且长句 `sessionLimit` 不在屏上 |
| `「更改」 is one switch that reports aria-expanded and brings the picker back` | 点「更改」→ `data-scope-open="true"`、`aria-expanded=true`、`data-expanded="true"`、按钮文案变 `scopeCollapse`、树/搜索/pinned/分组/搜索提示全部回来；再点同一个按钮 → 回到 `false` |
| `the summary names the scope, and the range decides the label` | 扁平座位：摘要 = `当前：Second` + `scopeSummaryFlat`；切到 pinned「全局」后摘要 = `全局（不指定会话）`，旧标签**不再出现** |
| `choosing a scope shuts the picker, and the summary follows it` | 四条选择路径各自「一次点击即收起 + 摘要更新」：点会话行（`a1`）、pinned「全局」、键盘 ArrowDown+Enter（`a2`）、无匹配时点「按该 id 查看」（`pasted-id-42`）；同时断言**输入搜索文本本身不会收起**（`data-scope-open` 仍为 `true`） |
| `the collapsed「查看范围」block is one row inside an 80px budget` | 折叠态 `data-region="session"` 的**元素子节点恰好 1 个**且是 `data-region="scope-summary"`；摘要行元素 ≤ 4 个、其中 button 恰好 1 个、`<p>` 0 个；高度预算 ≤ 80px；展开后同一节点数 > 折叠态 2 倍且树存在（证明预算不是空断言） |

`EN_REQUIRED_MARKERS` 同步新增 6 个必达分支标记：`data-region=scope-summary`、`data-scope-open=false`、
`data-scope-open=true`、`data-action=scope-toggle`、`data-role=scope-summary-label`、
`data-role=scope-summary-hint`；并新增 1 个 en 场景
（`scope summary: the「查看范围」block ships collapsed, with no picker body`）确保这些标记真的被渲染过。

### 四、折叠态几何断言的实际数值

离线预算函数 `collapsedScopeHeight(tree)`（写在 `test/client.test.mjs`，与用例同区）：

```
卡片垂直内边距 12×2 = 24px  +  摘要行 minHeight = 24px  +  一行文本余量 = 22px  ⇒  70px
```

- **实测（`node --test` 输出）**：`scope geometry: collapsed「查看范围」= 70px budget (80px), 37 nodes; expanded = 102 nodes`
  —— 折叠态渲染树 **37 个宿主节点**，展开态 **102 个**。
- 结构性那一半同样可断言：折叠态 `data-region="session"` 的元素子节点恰好 **1**（摘要行），
  展开态 **> 1**；摘要行内 button 恰好 **1**、`<p>` **0**。所以「默认改成展开」或「折叠态仍渲染 body」
  都会立刻变红（见第五节 ①②④）。
- **真机几何（`data-region="tabs"` 的 y 坐标 / 首屏可见性）本轮不测**：运行中的 `dsh web` 服务的是**主工作树**的
  `client.js`（profile 是 `link:`），worktree 的改动对它不可见（§93 第六节两条原因、长期记忆 `mem-820e8abb`、
  INDEX §一·补二）。按 brief 第 8 条，这一项**由主管在合并进 `v0.1.0-test` 后走 HMR 实测**。

### 五、负向对照（四条，逐条「改坏 → 红 → 备份回写 → `shasum -a 256` 逐字节确认 → 绿」）

四条都在 worktree 内做；「还原」用 `/tmp/g016-client-green.js` 副本回写（**不用 `git checkout`**，本轮改动尚未提交），
还原后 `client.js` 哈希 `9c5dc6ba74c6…` 与改坏前逐字节一致：

| # | 改坏 | 期望红 | 实测（`test/client.test.mjs`，97 项基线 0 fail） |
| --- | --- | --- | --- |
| ① | 默认改成展开：`useState(false)` → `useState(true)` | 5 条折叠态用例 + 2 条英文横扫 | **7 fail / 90 pass**：5 条新用例（折叠、开关、摘要、自动收起、几何）+ 英文横扫两条（缺 `data-scope-open=false`） |
| ② | 展开态不显示摘要：摘要行改成 `m.scopeOpen ? null : h('div', …)` | 开关用例（展开后找不到 `data-action="scope-toggle"`） | **1 fail / 96 pass**：`「更改」 is one switch that reports aria-expanded and brings the picker back` |
| ③ | 选中后不自动折叠：删掉 `pickSession` 与 Enter 分支里的两处 `closeScope()` | 自动收起用例 | **1 fail / 96 pass**：`choosing a scope shuts the picker, and the summary follows it` |
| ④ | 折叠态仍渲染整个 body：`...(m.scopeOpen ? body : [])` → `...body` | 折叠/开关/自动收起/几何四条 | **4 fail / 93 pass**：折叠、开关、自动收起、几何四条全红 |

四条都「改坏 → 红 → 副本回写 → `shasum -a 256` 逐字节一致 → 绿（97/0；全包 365/0）」。

### 六、未验证项（诚实清单，交给主管在集成检查点裁决）

- **外壳内的首屏几何未测**（本 attempt 的硬约束，不是遗漏）：`data-region="tabs"` 的 y 坐标、tab 面板是否
  真的落在折线以上，必须在合并进 `v0.1.0-test` 后由主管走 HMR 量。本轮只提供**离线预算 70px ≤ 80px** 与
  结构判据（1 行 + 1 按钮）。
  > **更正（2026-09-29，真机已量）**：本条已闭合。主管把改动合并进 `v0.1.0-test` 后，在真 `dsh web` 外壳内实测：
  > 折叠态 `[data-region="session"]` 高 **60px**、`[data-region="tabs"]` 顶边 **y=316**、`tab-panel` 顶边 **y=354**
  > （视口 900；改前分别是 789 / 1025）；点「更改」⇒ 533px / y=789 且会话行数 2；点一行会话 ⇒ 自动收回到 60px。
  > ⇒ 本节第四节的**离线预算 70px 是保守上界**，真机实际 **60px**。证据见 `.dsh-graph` 的 `goals/g-016/goal.md` 与 g-016 评论区。
- **未做独立真浏览器桩（CDP）补充证据**：g-015 用过「本地静态服务器 + React UMD + CDP」的手法，本轮**没做**
  —— 折叠带来的差异是**渲染树的有无**（离线断言已逐节点覆盖），而首屏几何属于外壳内的事，桩测不出结论；
  与其造一份不能回答关键问题的证据，不如把这一项如实交给主管。
- **观感/间距未在真机目视**：摘要行在真实 DSH 里的字号/行高与按钮高度、英文文案是否折行、`flexWrap` 在窄
  （< 640px）设置面板里是否变成两行，均未实测。离线预算对「折成两行」留了 22px 余量（70px），
  但**两行以上就会逼近 80px 上界**。
- **`scopeSummaryManual` / `scopeSummaryFlat` 的中文措辞未做用户测试**：这两个 hint 是本轮新造的用户可见文案
  （替代被折叠隐藏的长句）。
- **VoiceOver / 键盘焦点未走查**：`aria-expanded` 是正确的 ARIA 状态，但展开后焦点是否落在选择器内、
  收起后焦点是否回到「更改」按钮，本轮没有断言也没有真机走查。

### 七、本轮实测证据

| 项 | 命令 | 结果 |
| --- | --- | --- |
| 全量 | `node --test test/*.test.mjs`（包目录，worktree `.worktrees/g-016-att-01`） | **365 / 365 pass / 0 fail / 0 skipped**（基线 `cc9f844` = **360 / 0**；本轮 +5 条，全部在 `test/client.test.mjs`，其余 12 个测试文件一条未动） |
| 客户端单文件 | `node --test test/client.test.mjs` | **97 / 97 pass / 0 fail**（基线 92） |
| 语法 | `node --check client.js`、`node --check test/client.test.mjs` | 通过 |
| 词典 | 挂载后 `Object.keys` | zh = en = **298**，`onlyZh = 0`、`onlyEn = 0`（字面各新增 4 键） |
| 英文横扫 | `test/client.test.mjs` 内 | **40** 个场景（基线 39）、**6718** 条渲染字符串（基线 6946，下降是因为默认折叠后多数场景不再渲染选择器 body）、**86** 个必达分支标记（基线 80）；零 CJK、零裸键 |
| 几何 | `test/client.test.mjs` 内 | 折叠态预算 **70px**（≤ 80px），**37** 宿主节点；展开态 **102** 节点 |
| 负向对照 | 四条「改坏 → 红 → 副本回写 → `shasum -a 256` → 绿」 | 7 / 1 / 1 / 4 fail；还原后哈希逐字节一致，全量回到 365/0（详见第五节） |
| 打包 | `npm pack --dry-run --cache /tmp/g016-npm-cache` | **17** 个文件，`test/` 命中 **0**；无新增文件、无临时文件残留 |
| 哈希 | `shasum -a 256` | `client.js` `9c5dc6ba74c6…`、`test/client.test.mjs` `f75543e9ac41…`（负向对照断言基线） |
| 契约 | `CONTRACT.md` | §13 标题补 g-016；§13.0 说明选择器自己也是折叠的；**新增 §13.7**（折叠/展开/开关/选中即收起的完整契约与标记表） |
| 文档 | `README.md` | 包内容表补「默认折叠」；「四个一级 tab」章补一句交叉引用；**新增「查看范围默认收成一行（g-016）」章**；ARIA 树章标注为展开态语义；i18n 表数字 39/6946/80 → 40/6718/86；Revision 7 边界补一条「打开页面看不到 tab 内容（g-016 已解决）」 |


## 95. 让「我的 Prompt」真·排最后（g-017，2026-09-29，基线 `628d0c7`）

g-014 用 `order: 1000000` 让保留段排在**所有注册段**的最后，真机重启后验收却发现：最终 prompt 的
最后一段不是用户写的话。本目标在瀑布里加**一个单一职责的 `prepend` 监听器**把它搬到末尾。

### 一、真机事实与根因（重启后验收实测，不是推测）

| 事实 | 值 |
| --- | --- |
| 我们的保留段 `prompt-setting:custom-prompt` 在 `base.sections` 的位置 | **最后一项**（`order=1000000` > 仓库内置最大 `10200`）——`order` 这条承诺是准的 |
| 最终 `assembly.sections` 的最后一项 | **`dsh-expression:companion`**（`origin: downstream-added`，本机斗图插件） |
| 原因 | 它的 `system-prompt/assemble` 监听器**注册在我们之前** ⇒ 对我们是**外层**；`next()` 返回后它才追加自己的段 ⇒ 它的 post-`next()` 比我们的晚执行 |
| 契约依据 | §6·E2：瀑布**由外到内**（`outer:in → inner:in → inner:out → outer:out`），**最先注册的是最外层**，其 post-`next()` 最后执行；`{prepend: true}` 可让监听器排到最前（平台自己在用：`dsh-session-reference` 的 `ctx.on(..., { prepend: true })`；本轮读 `@deepseek-ai/cordis@4.0.4` `lib/index.js` 的 `register()` 确认：`const method = options.prepend ? "unshift" : "push"`） |

**结论**：`order` 只能承诺「排在所有内置段之后」（对，但不够）；要让用户的话真咬在最后，必须占住
**「最外层监听器」**这个位置。这两件事互相独立，缺一不可。

### 二、落了什么（函数级，只动 `packages/dsh-prompt-setting/{index.js,core/custom.js,test/*.test.mjs,README.md,NOTES.md,CONTRACT.md}`）

| 位置 | 内容 |
| --- | --- |
| `core/custom.js` → `reservedSectionLast(result)`（**新增**，纯函数） | 4 个 identity 分支：`sections` 不是数组 / 没有该名字的段 / 该段已在末尾 / `text` 不是非空字符串 ⇒ **按引用原样返回**；只有「存在 + 有文本 + 不在末尾」才返回 `{...result, sections: [...其余, 保留段]}`。**只换 `sections` 数组，段对象本身不复制**；无 IO、无 `ctx`、无时钟，任何形状都不抛 |
| `index.js` → `keepReservedLastHandler(assembly, context, next)`（**新增**） | `const result = await next();` → `try { return reservedSectionLast(result); } catch { return result; }`。始终 `next()`（不否决）；`try` 是与 `assembleHandler` 同一个 fail-open 规则（装配路径上的异常会毁掉用户一轮） |
| `index.js` → 第 4 个 `registerEffect`（**新增**） | `() => ctx.on('system-prompt/assemble', keepReservedLastHandler, { prepend: true })`，标签 `` `prompt-setting: keep the reserved section last` ``；注册位置在**覆盖监听器之后、段注册之前**（段注册仍最后 ⇒ 台账顺序仍是「越可能失败越先注册」）。`ctx.on` 不可用/抛错 ⇒ 与既有监听器同一失败模式（一条可读信息、整体回滚、绝不启动失败）；宿主忽略第三参数 ⇒ 不退化为失败，只是失去最前位置 |
| `index.js` → `assembleHandler` / 段注册 / 路由 | **逐字未动**（`git diff` 只有注释与新增块）：`base` 记录、探针消费、`detectFrozen`、`applyOverrides` 与其「无覆盖按引用返回」全部原样；既有监听器**没有**改成 prepend |

**为什么只搬「有文本」的段**（刻意选择，不是省事）：空段渲染零字节（§15.2），它在 `sections` 里的位置
在 prompt 里**不可观察**；而搬动会让「无配置时按同一对象引用返回（identity）」失效，连带破坏
「未配置 = 与没装插件逐字节相同」这条既有承诺。所以未配置时该监听器**什么都不做** —— 负向对照 ②
（让空文本也搬）会立刻打出 identity / 零贡献类断言红（见第五节）。

### 三、被否掉的做法（写清楚，免得下轮返工）

| 路线 | 为什么否掉 |
| --- | --- |
| 把 `order` 调更大（1e9） | 无效：追加段的落地顺序由**监听器内外层**决定，不由 `order` 决定。`order` 只决定**注册序**，而 `dsh-expression` 是在 `next()` 返回后往数组里 push |
| 把**既有**覆盖监听器也改成 `prepend` | 会让覆盖应用发生在最外层，改变 `base` 记录/探针消费「在 `next()` 之前同步完成」的时序（§5.3、§15）与 identity 保证；brief 亦明令既有监听器注册位置不动 |
| 让空文本也搬（无条件下搬） | 破坏 identity 与零贡献（既有 g-014 断言会红）；收益为零（空段位置不可观察） |
| 在装配路径上读配置判断「用户写了没有」 | 违反「装配路径零 IO」（§5.5）：文本是靠既有覆盖引擎进段的，监听器只读内存 |
| 干脆不响应 `complete` 场景 | 本来就是不可抗的平台行为，如实写进契约与 README，不假装解决 |

### 四、用例映射表（既有断言**一条未放宽**，只允许等价改写）

基线 `628d0c7` 全包 **365 / 0 fail**；本轮 **373 / 0 fail / 0 skipped**（净 +8：`custom.test.mjs` +3、
`integration.test.mjs` +5；`build / client / diff / history / overrides / stage2 / store / transfer` 这 8 个测试文件**逐字节未动**）。

| 文件（用例） | 改动 | 强度 |
| --- | --- | --- |
| `test/custom.test.mjs`（新增 3 条） | `reservedSectionLast` 的搬动 / identity（`===` 引用相等）/ 任意形状不抛 | 新增 |
| `test/integration.test.mjs`（新增 5 条 R8） | 外层追加下「有文本搬动 / 无文本不搬」、逐字节 prompt、complete 冻结不变、hand-edited `hide` 不崩、`dispose()` 后无残留 | 新增 |
| `test/boot.test.mjs`「a host with no systemPrompt.section …」 | `'已撤销 2 项已注册 effect'` → `3` | 等价（数字随 effect 数 +1 同步；语义未变） |
| `test/boot.test.mjs`「a section registration that throws …」 | `disposedCount()===2` → `3`，文案改「every earlier effect」 | 等价（同上） |
| `test/host.test.mjs`「mounting registers one assemble listener …」→「… two assemble listeners (one prepended) …」 | 计数 `1→2`、`3→4`、`2→3`；标题改名 | **增强**：新增「恰有 1 个 prepend / 覆盖监听器未被移动 / 两个回调不同」三条断言 |
| `test/route.test.mjs`「assembly: … BY IDENTITY」 | `listeners.length===1` → 结构断言（顺序 + prepend 标记）；新增「最内层监听器拿到原始 assembly，最外层返回值与它**引用相等**」 | **增强**（原用例只断言段名，实际没有断言 identity） |
| `test/route.test.mjs` F1「a third-party listener that appends …」 | 删掉 `const original = listeners[0]; assert.equal(original !== undefined, true)`，改为 `listeners.length===2` | 等价（原断言恒真、零信息量），新断言更强 |
| `test/route.test.mjs` / `test/host.test.mjs` 的 `on()` 桩 | 记录第三个参数，并按 `{prepend:true}` `unshift`（忠实模拟 shipped `ctx.on`） | harness 保真度提升；没有放宽任何断言 |

### 五、负向对照（4 条：改坏 → 红 → 还原 → `shasum -a 256 -c` 逐字节 → 绿）

四条都是「单点改坏 → 跑 `custom + integration + route + host` 四个套件（108 条）→ 从 `/tmp/g017-neg`
副本回写 → `shasum -a 256 -c` 确认逐字节一致 → 全量复绿」。

| # | 改坏 | 红的用例（4 / 4 / 4 / 3 条） | 结果 |
| --- | --- | --- | --- |
| ① | 去掉搬动（`findIndex` 恒 -1） | `custom: …moves the reserved section to the end…`、`custom: …never throws…`、`integration R8: with text configured…`、`integration R8: disposing the mount…` | **4 fail / 104 pass**，还原后 **108 / 0** |
| ② | 空文本也搬（删掉 `text` 非空判断） | `custom: …BY IDENTITY whenever nothing moves`、`integration R8: with nothing configured…`、`integration R8: with text configured…`、**既有** `F1: a third-party listener that appends a section is NOT read as a freeze` | **4 fail / 104 pass**，还原后 **108 / 0**（② 打出 identity / 零贡献类断言红，且被**既有**用例抓到一个位置漂移） |
| ③ | 去掉 `{prepend: true}` | `host: …two assemble listeners (one prepended)…`、`integration R8: with text configured…`（追加段重新跑到最后）、`integration R8: disposing…`、`assembly: …BY IDENTITY` | **4 fail / 104 pass**，还原后 **108 / 0** |
| ④ | 保留搬动但每次都重建（identity 失效） | `custom: …BY IDENTITY whenever nothing moves`、`integration R8: hand-edited hide…`、`assembly: …BY IDENTITY` | **3 fail / 105 pass**，还原后 **108 / 0** |

还原后 `core/custom.js` = `9995d7bb…`、`index.js` = `7cb9b32a…`（与改坏前的基线哈希逐字节一致）。

### 六、残余边界（契约 §15.10 / §7 第 22–24 条，如实写）

1. **`complete: true` 的 scope**：平台在瀑布**之后**把整段列表替换为该 complete 段（源码
   `assemble()` 结尾 `sections: completeSection === void 0 ? transformed.sections : [completeSection]`）
   ⇒ 我们的搬运**和**外层追加的段一起被丢弃。本插件不可抗；快照仍报 `frozen: true` + `frozenReason`，
   保留段 `applied:false` + `reason: "the section was removed from the assembled result"`（集成用例断言逐字不变）。
2. **挂载之后**才以 `{prepend: true}` 注册的外部监听器：`prepend` 是「抢最前」，晚来的 prepend 会排到
   我们之前，其 post-`next()` 也就晚于我们 ⇒ 它追加的段真的在最后。我们不去重排别人的段。
3. **我们只搬自己的段**：搬运是 splice（`[...前, ...后, 保留段]`），别人的相对顺序逐字保留；段对象、
   别的字段、`base.sections`（注册视图）全都不动。

### 七、未验证项（诚实清单，交给主管在集成检查点裁决）

- **真机未验证（需重启 `dsh web`）**：本目标是**宿主半**改动，运行中的进程必须重启才可能看到效果。
  本轮按硬性禁止**没有重启**，因此「重启后最终 prompt 最后一段 = 保留段」**没有**真机证据。请主管在下次
  重启后把 `data-build` 与快照/渲染文本的最后一项一起看（快照 `base.sections` 的那一条**不会**变，要看
  真实回合的渲染结果或 `assembly.sections` 的最后一项）。
  > **更正（2026-09-29，真机已验）**：本条已闭合。负责人重启后主管在真 `dsh web` 外壳内实测：**未配置**时
  > `effective.sections` 末项仍是 `dsh-expression:companion`（保留段空 ⇒ 不搬动，按引用原样返回）；**写入文本**后
  > 保留段变成**末项**、`dsh-expression:companion` 退到倒数第二，且拼出的 `rendered` **真以用户文本结尾**；
  > 点「恢复默认」⇒ 顺序复原、`overrides.json` SHA-256 前后一致。证据见 `.dsh-graph` 的 `goals/g-017/goal.md`、
  > g-017 评论区与长期记忆 `INDEX.md` §七。
- **残余边界 ②（挂载后再 prepend 的第三方）是推演 + 间接证据**：结论来自 `@deepseek-ai/cordis@4.0.4`
  `register()` 的 `unshift` 语义与 §6·E2 的实测语义，以及负向对照 ③（去掉 `prepend` ⇒ 追加段回到最后）
  的对照；本轮**没有**构造一个真机第三方插件去实测它。
- **宿主忽略 `ctx.on` 第三参数的情形未实测**：本机 cordis 4.0.4 支持；代码路径是「仍注册、只是不在最前」，
  不是失败（§15.9 已写明）。boot 桩只覆盖 `ctx.on` 缺失/抛错两条既有失败模式。
- **客户端未改也不需要改**：目标不涉客户端；但**页面不会告诉你「排最后」这件事**（快照视图里保留段本来
  就靠 `order` 在最后，与瀑布之后的实际位置无关），本轮未加任何 UI 文案 —— 若主管认为需要在「我的 Prompt」
  面板写一句位置说明，那是新目标。
- **未做浏览器/CDP 验证**：无 UI 改动，无可视对象可测。

### 八、本轮实测证据（worktree `.worktrees/g-017-att-01`，基线 `628d0c7`）

| 项 | 命令 | 结果 |
| --- | --- | --- |
| 全量 | `node --test`（包目录） | **373 / 373 pass / 0 fail / 0 skipped / 11030ms**（基线 **365 / 0**；净 +8） |
| 集成单文件 | `node --test test/integration.test.mjs` | **21 / 21 pass / 0 fail**（基线 16） |
| 内核单文件 | `node --test test/custom.test.mjs` | **17 / 17 pass / 0 fail**（基线 14） |
| 语法 | `node --check index.js`、`node --check core/custom.js` | 通过 |
| 关键集成证据 | `integration R8` 断言（真 Cordis + 真 `@deepseek-ai/dsh-system-prompt` + 模拟 `dsh-expression` 的**外层追加**监听器） | 有文本：最终 `[…, dsh-expression:companion, prompt-setting:custom-prompt]`，`renderPrompt = 无插件 prompt + "\n\n" + 用户文本`；无文本：`[…, prompt-setting:custom-prompt, dsh-expression:companion]`，`renderPrompt` 与无插件逐字节相同；`assembly === 追加监听器返回的对象`（identity） |
| 负向对照 | 4 条「改坏 → 红 → 副本回写 → `shasum -a 256 -c` → 绿」 | 4 / 4 / 4 / 3 fail；还原后哈希逐字节一致、四套件回到 108/0、全量 373/0（详见第五节） |
| 打包 | `npm pack --dry-run --cache /tmp/g017-npm-cache` | **17** 个文件，`test/` 命中 **0**，无新增/残留文件 |
| 哈希 | `shasum -a 256` | `core/custom.js` `9995d7bb…`、`index.js` `7cb9b32a…`、`test/integration.test.mjs` `c127465d…`、`test/custom.test.mjs` `3c2955a4…`（负向对照基线） |
| 契约 | `CONTRACT.md` | 版本日志新增 **Revision 8**；§15 标题标注 lastness；§15.1 / §5.3 / §6·E2 交叉引用；§15.9 改「四个 effect」并补 keeper 的失败形态；**新增 §15.10**（机制 / 四个 identity 分支 / 只搬有文本的理由 / 精确承诺 / 三条残余边界 / 失败行为 / 未验证）；§7 新增第 **22–24** 条 |
| 文档 | `README.md` | 分层原则改「两个 waterfall 监听器」并写明 prepend；tab 表后加一句位置交叉引用；**新增「「我的 Prompt」为什么真的排在最后（g-017，契约 Revision 8）」章**；文末**新增「Revision 8 边界」块** |

## 96. 从 git 安装的 prepare 门禁（2026-09-30，基线 `4a74d92`）

### 一、这一轮要做的事

官方发布文档《打包与安装插件》的「从 GitHub 安装：构建脚本这道坎」一节要求：想让用户
`dsh plugin add github:you/hello-plugin` 装得上的作者，**必须自己提供一个 `prepare` 脚本**，
且它必须**自包含**（不能假设旁边有一份 monorepo checkout）——因为 git 安装拉到的是
**源码而不是构建产物**，pnpm 会在安装现场运行 `prepare`；用户侧还要为该包在 profile 的
`pnpm-workspace.yaml` 里授权构建脚本（`allowBuilds`），否则第一次 `add` 会失败。

本包是**零编译**包（无 bundler / JSX / TypeScript）：`index.js` / `core/*.js` 本身就是发布入口，`client.js` 是 `src/` 的**生成物**，没有编译产物。
所以这一节落到本包上，问题不是「怎么编译」，而是「**装到用户机器上的那一份到底全不全**」。
本轮把它做成一个可执行、可失败的门禁：`core/prepare.js`（纯函数，零 IO）+
`scripts/prepare.mjs`（注入 `node:fs`，不通过则 `exit 1`）。

### 二、实测：pnpm 从 git 安装时，落地的就是 `files` 白名单

第一版代码的注释里写的是「git 安装既不套用 `files` 也不套用 `.gitignore`，所以本地有、
仓库没有的文件会缺失」。**这个判断是错的**，本机实测推翻了它：

```sh
pnpm add 'github:zangxx66/dsh-prompt-setting#path:/packages/dsh-prompt-setting'
```

| 观察项 | 实测结果（pnpm 12.3.4，2026-09-30） |
| --- | --- |
| 解析结果 | `dsh-prompt-setting 0.1.0` —— `#path:` 指向 monorepo 子目录，解析成功 |
| 落地内容 | `files` 白名单 8 项 **+ `package.json` + `LICENSE`**；`test/` 与 `.dsh-graph/` 均**不在** |
| 体积 | `node_modules/dsh-prompt-setting` **968K**，与 `npm pack` 的 unpacked **958.2 kB** 同量级，远小于整个 checkout |
| 反例（装仓库根） | 直接 `github:zangxx66/dsh-prompt-setting` 装到的是 pnpm **合成的 `0.0.0` 空包**：仓库根没有 `package.json`，装上去没有任何入口，插件当然不会出现 |

结论：git 这条路**照样按 `files` 打包**。真正的风险在反方向——
**「声明了、但没被白名单覆盖（或压根没提交）的文件」在用户机器上一定不存在**。
门禁的判据据此调整，新增 `NOT-SHIPPED`（见第四、五节）。

### 三、实测：`prepare` 在安装现场真的被执行，且被 `allowBuilds` 拦住

用本地 bare clone 模拟 git 源（`git+file:///tmp/.../remote.git#path:/packages/dsh-prompt-setting`，
commit `f602b16`）：

**第一次（未授权）——安装失败**，错误码 `ERR_PNPM_GIT_DEP_PREPARE_NOT_ALLOWED`，
并打印出**确切的包键**（官方文档说的「把 pnpm 打印的那个键复制过去」）：

```
The git-hosted package "dsh-prompt-setting@0.1.0" needs to execute build
scripts but is not in the "allowBuilds" allowlist.
help: Add the package to "allowBuilds" in your project's pnpm-workspace.yaml
      allowBuilds:
        dsh-prompt-setting@git+file:///tmp/.../remote.git#f602b16…&path:/packages/dsh-prompt-setting: true
```

**写入该键后重试——`prepare` 真的执行了**，脚本输出原样出现在 pnpm 的 `npm-install:` 流里
（19 项 ok + `prepare：OK`），安装成功、版本 `0.1.0`。

> 这一条对用户是**成本**：本包零编译，`prepare` 只做自检，却同样要吃 `allowBuilds` 授权
> （授权 = 允许该包在安装时于本机执行代码，且不在 agent 沙箱内）。文档给出的替代路径是
> 「分发构建产物」：装 npm 包或 `pnpm pack` 出来的 tarball 都不需要任何构建权限。
> 取舍写在包 README 的安装一节。

### 四、负向对照：残缺 checkout 被门禁挡住

把 `package.json` 的 `files` 里的 `client.js` 删掉（模拟「入口忘了列进白名单」），commit 后
从该仓库安装：

```
FAIL  NOT-SHIPPED: exports["./client"] → client.js 不在 files 白名单里：安装时这个文件会被裁掉
prepare：失败（1 项）—— 这个 checkout 装上去会缺东西，先修好再安装
Error: ERR_PNPM_PREPARE_PACKAGE
```

安装被拒绝（退出码 1）。**这一条正是只做「文件存在性」检查抓不到的**：文件在 checkout 里
**明明存在**，只有「声明 vs 白名单」这条判据能发现它；否则这个 checkout 会装上去，
然后在 `dsh` 启动时以模块解析错误的形式炸掉——正是这道坎最坏的形态。

### 五、判据清单（`core/prepare.js`）

| code | 级别 | 判据 |
| --- | --- | --- |
| `MANIFEST` / `MANIFEST-UNREADABLE` | ok / fail | `package.json` 可解析 |
| `NO-ENTRYPOINT` / `ENTRY` / `ENTRY-MISSING` / `ENTRY-EMPTY` | fail / ok / fail | `main` 与 `exports` 至少声明一个入口；每个入口存在且非空 |
| `NO-BUNDLE-PATCH` / `PATCH` / `PATCH-MISSING` / `PATCH-EMPTY` | warn / ok / fail / warn | `dsh.bundle.patch`（字符串或数组）存在；空 patch 只提示 |
| `PATCH-ROW` / `PATCH-EXTERNAL` / `ROW-NO-ENTRY` / `ROW-NO-SUBPATH-EXPORT` / `ROW-ENTRY-MISSING` | ok / ok / fail | patch 每一行 `name:`：本包裸名 → `main`/`exports["."]`；本包子路径 → `exports["./x"]`；外部包只记一行 ok（不猜别人的包） |
| `NO-FILES` / `FILES-FILE` / `FILES-DIR` / `FILES-MISSING` | warn / ok / fail | `files` 每一项存在（目录非空） |
| `SHIPS` / `NOT-SHIPPED` | ok / fail | 每个声明入口与 bundle patch **必须被白名单覆盖**（目录、`*`、`**`、`?` 都认；`package.json` 例外，npm 永远保留） |
| `CLIENT-NO-EXPORT` / `CLIENT-MISSING` / `CLIENT-FINGERPRINT` | fail | 声明 `dsh.client` 时 `exports["./client"]` 存在，且构建戳区间唯一有序 |
| `NO-RUNTIME-DEPS` / `RUNTIME-DEPS` | ok / warn | 零运行时依赖是契约；有依赖只提示（pnpm 会装） |

设计约束与仓库既有分层一致：`core/prepare.js` **零 IO、零 `ctx`**，读者由调用方注入，
所以每条判据都能离线单测；`scripts/prepare.mjs` 只做三件事——注入 `node:fs`、**拒绝逃出包根的
路径**（manifest 里写 `../x` 不算本包内容）、打印并设置退出码。与 `check-compat.mjs` 的分工：
那个是**诊断**（退出码恒 0），这个是**门禁**（不通过就 exit 1）。

### 六、未验证项（诚实清单）

- **没有跑真正的 `github:` 协议安装**：本机 GitHub 凭据不可用（`git push` 由用户在终端完成），
  所以真机证据来自 `git+file://` + 本地 bare clone。pnpm 对两者走同一条 git 解析路径，
  但「GitHub 上那个 commit」这一步本轮**没有**经过网络验证。
- **没有在真的 `dsh plugin --profile <name> add …` 里跑**：本轮验证到 pnpm 这一层。
  `dsh plugin` 只是把参数转发给 profile 目录里的 pnpm，因此**预期**一致，但未实测。
- **`prepare` 与打包的先后顺序是推断**：负向对照里「文件存在于 checkout、却因不在白名单而失败」
  说明 `prepare` 看到的**是未经过滤的 checkout**；这是从输出推断的，不是直接观测。
- **未跑浏览器/CDP**：本轮无 UI 改动。

### 七、本轮实测证据

| 项 | 命令 | 结果 |
| --- | --- | --- |
| 全量 | `node --test`（包目录） | **395 / 395 pass / 0 fail / 0 skipped**（基线 373；净 +22） |
| 新套件 | `node --test test/prepare.test.mjs` | **22 / 22 pass**（含真实包自检、脚本端到端、临时残缺包负向端到端） |
| 自检 | `node scripts/prepare.mjs` | 真实包 **19 项 ok / exit 0** |
| git 安装（正向） | `pnpm add 'git+file://…/remote.git#path:/packages/dsh-prompt-setting'` | 首次 `ERR_PNPM_GIT_DEP_PREPARE_NOT_ALLOWED`（打印确切包键）→ 授权后 `prepare` 执行、**安装成功 0.1.0** |
| git 安装（负向） | 同上，源换成删掉 `files: client.js` 的 commit | `FAIL NOT-SHIPPED` → **`ERR_PNPM_PREPARE_PACKAGE`、exit 1** |
| 打包 | `npm pack --dry-run` | **20** 个文件（`core/prepare.js`、`scripts/prepare.mjs` 落在既有目录项内）、329.2 kB / unpacked 990.4 kB |
| 语法 | `node --check core/prepare.js`、`node --check scripts/prepare.mjs` | 通过 |

## 97. peer 范围放宽到 `>=0.1.7-rc.2 <0.2.0`（2026-09-30，基线 `fda778a`）

### 一、起因：这不是「顺手改个字符串」

负责人在 `package.json` 的暂存改动里把这一行改成（原值 `>=0.1.7-rc.2 <0.1.8-0`）：

```
"@deepseek-ai/dsh": ">=0.1.7-rc.2 <0.2.0 || >=0.1.7-rc2 <0.2.0-0"
```

提交前实测发现两件事：

1. **它会让 3 个测试变红**：
   | 位置（改动前） | 断言 | 实测 |
   | --- | --- | --- |
   | `test/boot.test.mjs:323` | `satisfiesRange('0.1.8-0', RANGE)` = false | actual **true** |
   | `test/boot.test.mjs:427` | verdict = `out-of-range`（注入 `0.2.0-rc.1`） | actual `ok` |
   | `test/host.test.mjs:154` | manifest 范围精确匹配旧串 | 不匹配 |
2. **表达式冗余**：后半段 `>=0.1.7-rc2 <0.2.0-0` 是前半段 `>=0.1.7-rc.2 <0.2.0` 的**子集**
   （`0.1.7-rc.2` 排在 `0.1.7-rc2` 之前，且 `<0.2.0-0` ⊂ `<0.2.0`），净效果等于前半段；
   `rc2` 还少一个点。

负责人裁定「做完整修订，上界放宽到 `<0.2.0`」，故规范写法取 `>=0.1.7-rc.2 <0.2.0`。

### 二、新范围的实测判定（`core/compat.js` 的 `satisfiesRange`，本机逐条实测）

| 版本 | 判定 | 说明 |
| --- | --- | --- |
| `0.1.7-rc.1` | false | 低于已测试的 rc |
| `0.1.7-rc.2` | true | 已测试版本 |
| `0.1.7` | true | 该 rc 的正式版 |
| `0.1.8-0` | **true**（原为 false） | 上界放宽后，更晚的 0.1.x prerelease 也被收进来 |
| `0.1.99` | true | 更晚的每一个 0.1.x 正式版 |
| `0.2.0-0` | true | prerelease 排在 `0.2.0` 之前，仍在范围内 |
| `0.2.0` | false | 上界本身被排除 |
| `0.3.0` | false | |

⇒ 语义是「**0.2.0 之前的一切都算在内（含 prerelease）**」。这也意味着"超范围"的测试样例必须从
`0.2.0-rc.1` 换成 `0.2.0` —— 前者现在**在**范围内。

### 三、同步面（一次契约修订）

| 文件 | 改动 |
| --- | --- |
| `package.json` | 范围规范化为 `>=0.1.7-rc.2 <0.2.0` |
| `index.js` | `DSH_PEER_RANGE_FALLBACK` 同步新值，并**改为导出**（理由见下） |
| `test/boot.test.mjs` | 范围断言按新语义重写（8 个边界版本）+ verdict 用例改用 `0.2.0` + 新增 fallback 漂移断言 |
| `test/host.test.mjs` | manifest 范围正则改为新串 |
| `core/compat.js` | 一句示例注释里的范围 |
| `README.md`、`README_zh.md`、包内 `README.md`（中英各一处） | 前置条件改新范围 |

**顺带补上的护栏**：`index.js` 的注释早就写着"`test/boot.test.mjs` 断言 fallback 与 manifest 相等"，
但实际那条断言比的是 `DSH_PEER_RANGE`（**从 manifest 现读**的值）与 manifest —— 两边恒等，抓不到
fallback 漂移。本次把 `DSH_PEER_RANGE_FALLBACK` 改为导出，并真的断言
`DSH_PEER_RANGE_FALLBACK === RANGE`；注释描述的行为这才成立。

### 四、未验证项（重要，诚实边界）

- **没有在 0.1.8 / 0.1.9 / 0.2.0 之前的任何版本上实测过本插件**。放宽上界是一个**宽松预期**，
  不是「已验证兼容」；本机唯一的真机证据仍然只有 DSH `0.1.7-rc.2`。
  （**本条已被 §98 取代**：DSH `0.2.0-rc.2` 上已有「插件加载 + 路由注册 + 存储写入」的真机证据。）
- 装上 0.1.8+ 后若出现异常，`core/compat.js` 的范围自检**不会**再提醒（它落在范围内）——
  此时用 `node scripts/check-compat.mjs` 与启动终端输出判断。
- **没有**改 `CONTRACT.md` 的 Revision：那里的 Revision 是 **REST 契约**的版本，
  peer 范围不属于 REST 契约。

### 五、顺带修掉的一处失效指向（上一节目标的遗留）

包内 README 瘦身（§96 之后的 `f73e7c6`）删掉了「兼容性与救援」章节，但**五处运行时文案**仍在让
用户去看那一节：`core/compat.js` 三处、`client.js` 一处、`scripts/check-compat.mjs` 一处。
本轮统一改指 README 现在的「出问题时 / When something goes wrong」，`test/boot.test.mjs` 的
`RESCUE_HINT` 常量同步（5 处断言自动跟随）。

### 六、本轮实测证据

| 项 | 命令 | 结果 |
| --- | --- | --- |
| 全量 | `node --test` | **395 / 395 pass / 0 fail / 0 skipped** |
| 范围判定 | `node --input-type=module -e "…satisfiesRange…"` | 见第二节表格（8 个版本逐条实测） |
| 自检 | `node scripts/prepare.mjs` | 19 项 ok |
| 打包 | `npm pack --dry-run` | 20 个文件 |

## 98. peer 范围显式纳入 `0.2.0-rc.2`（2026-09-30，基线 `a058bfb`）

### 一、起因：三种 semver 口径，只有一种是「不满足」

负责人要求「把 `package.json` 的版本号放宽到 `0.2.0-rc2`」。动手前先把**三个判定引擎**分开量了一遍
（本机 `semver@7.8.5`，范围取 §97 的 `>=0.1.7-rc.2 <0.2.0`，被测版本 `0.2.0-rc.2`）：

| 引擎 | 结果 | 为什么 |
| --- | --- | --- |
| 平台兼容闸门 `dsh-app-boot` | **满足** | `lib/index.js:300` 传的是 `{ includePrerelease: true }`，prerelease 排除规则不生效 |
| 本插件 `core/compat.js` 的 `satisfiesRange` | **满足** | 它压根没实现 prerelease 排除规则（`0.2.0-rc.2 < 0.2.0` 即算在内） |
| **严格** `node-semver`（npm / pnpm 安装期 peer 解析） | **不满足** | §11 规则：带 prerelease 的版本要满足某个 `||` 分支，该分支里必须有**同一个 `[major, minor, patch]` 且自带 prerelease** 的比较器 —— 旧范围里没有 |

⇒ 所以这不是「修一个正在报的错」：当前装法（平台闸门 + 自带自检）**本来就放行** `0.2.0-rc.2`。
这次改动是把「平台已经放行」的事实，写成**连严格 semver 也放行**的声明。

### 二、裁定与写法

负责人选定 A 案（另三个候选：字面 `<=0.2.0-rc.2`、放开整条 `<0.3.0`、以及「只记文档不改表达式」）：

```
"@deepseek-ai/dsh": ">=0.1.7-rc.2 <0.2.0 || >=0.2.0-rc.2 <0.2.0"
```

- 第二个 `||` 分支的**唯一**作用就是给严格 semver 一个「同号 prerelease 比较器」，让 `0.2.0-rc.2` 过关；
- 上界仍是 `<0.2.0`：`0.2.0` 正式版**依旧出界**（与 §97 一致），放开 0.2.x 若要发生需要另一次裁定；
- 三个引擎的新判定（逐条实测）：

| 版本 | 严格 semver | `includePrerelease` | 本插件自带 |
| --- | --- | --- | --- |
| `0.1.7-rc.1` | false | false | false |
| `0.1.7-rc.2` | true | true | true |
| `0.1.7` | true | true | true |
| `0.1.8-0` | **false** | true | true |
| `0.1.99` | true | true | true |
| `0.2.0-0` | **false** | true | true |
| `0.2.0-rc.1` | **false** | true | true |
| `0.2.0-rc.2` | **true** | true | true |
| `0.2.0` | false | false | false |
| `0.3.0` | false | false | false |

**诚实边界**：第二个分支只把 `0.2.0-rc.2` 这一档（`>=0.2.0-rc.2`）拉进严格 semver；更早的 0.2.0 prerelease
（`0.2.0-0`、`0.2.0-rc.1`）与 0.1.x 的 prerelease 在严格口径下**仍是 false**（这是 §11 规则的必然结果，
不是漏写）。平台闸门与插件自检对它们都判 true，所以运行时照常静默。

### 三、同步面

| 文件 | 改动 |
| --- | --- |
| `package.json` | 范围改为 `>=0.1.7-rc.2 <0.2.0 || >=0.2.0-rc.2 <0.2.0` |
| `index.js` | `DSH_PEER_RANGE_FALLBACK` 同步新值，并补注释说明第二个分支为何**看着冗余却不是** |
| `core/compat.js` | 模块头补「`||` 分支是给严格 semver 的桥」一段；`satisfiesRange` 的示例范围与「不实现 prerelease 排除」一句 |
| `test/boot.test.mjs` | 边界表补 `0.2.0-rc.2` 一行；新增**形状断言**（见下） |
| `test/host.test.mjs` | manifest 范围正则改为整串精确匹配（含 `||`） |
| `README.md`、`README_zh.md`、包内 `README.md`（中英各一处） | 前置条件标明「含 `0.2.0-rc.2`」 |
| `CHANGELOG.md` | `Changed` 里补一条，并记下真机证据升级 |

### 四、护栏：为什么会「看起来冗余」而更需要断言

自带解析器把第二个分支读成第一个分支的**子集**（它没有 prerelease 排除规则），于是**任何行为测试都抓不到
它被删掉** —— 未来有人「化简」这个范围，本套测试会全绿，而 npm/pnpm 的 peer 检查会悄悄退回不满足。
所以 `test/boot.test.mjs` 新增的不是行为断言，而是**形状断言**：范围里必须存在一个匹配
`^[<>]=?0\.2\.0-` 的比较器（失败文案直接点名「严格 semver 会拒绝 `0.2.0-rc.2`」）。

### 五、真机证据升级（§97 之四的第一条**已过时**）

§97 记的「本机唯一的真机证据仍然只有 DSH `0.1.7-rc.2`」在本轮不再成立：

| 证据 | 观测 |
| --- | --- |
| 运行中的 DSH | **`0.2.0-rc.2`**（全局 CLI `…/node_modules/@deepseek-ai/dsh`，`check-compat` 探测来源同名） |
| 插件已挂载 | `/prompt-setting/` → **401**（已注册前缀路由，需 token）；对照 `/prompt-setting-nope/`、`/definitely-not-a-route-xyz/` → **404** |
| 存储活着 | `~/.dsh/prompt-setting/{overrides.json,history.jsonl}` 于当日 **21:02** 被写入 |
| 自检 | `node scripts/check-compat.mjs` → 探测到 `0.2.0-rc.2`，结论「兼容（在已测试范围内）」 |

**边界**：这是「插件在 0.2.0-rc.2 上加载、注册路由、正常落盘」的证据，**不是**全功能回归 ——
`0.1.8`–`0.1.99`、`0.2.0-rc.0/rc.1` 以及 `0.2.0` 正式版仍未实测。

### 六、本轮实测证据

| 项 | 命令 | 结果 |
| --- | --- | --- |
| 全量 | `node --test` | **395 / 395 pass / 0 fail / 0 skipped**（11.5 s） |
| 三口径判定 | `node --input-type=module -e "…"`（semver@7.8.5 + 自带 `satisfiesRange`） | 见第二节表格（10 个版本 × 3 口径逐条实测） |
| 自检 | `node scripts/check-compat.mjs` | 探测 `0.2.0-rc.2`，结论「兼容（在已测试范围内）」 |
| 门禁 | `node scripts/prepare.mjs` | 19 项 ok |
| 打包 | `npm pack --dry-run` | **未能执行**：本机 `~/.npm` 归属 root，npm 拒绝写 `_logs`（与本次改动无关；文件清单未变） |

## 99. peer 桥下界 `0.2.0-rc.2` → `0.2.0-0`（2026-09-30，基线 `a058bfb` 工作区）

### 一、起因：负责人的 review 提问

> 「`>=0.2.0-rc.2 <0.2.0` 条件成立，后续如果发布了 `0.2.0-alpha` 不就匹配不到了」

复核结论：**提问成立**，且缺口不止 alpha 一个版本 —— `0.2.0-0`、`alpha`、`beta`、`rc.1` 全在严格口径外。

### 二、机制：两层，缺一不可

1. 第二分支的下界 `>=0.2.0-rc.2` 本身就**高于**它们（本机实测 semver 序：
   `0.2.0-0 < 0.2.0-alpha < 0.2.0-beta.3 < 0.2.0-rc.1 < 0.2.0-rc.2 < 0.2.0`）；
2. 第一分支 `>=0.1.7-rc.2 <0.2.0` 数值上**包含** `0.2.0-alpha`，却被 §11 预发布白名单规则挡掉：带 prerelease
   的版本要过某个 `||` 分支，该分支里必须有**同 `[major, minor, patch]` 且自带 prerelease** 的比较器 ——
   第一分支里带 prerelease 的是 `>=0.1.7-rc.2`（元组 `0.1.7`），管不到 `0.2.0` 元组。

**关键反例**：`>=0.1.7-rc.2 <0.3.0-0` 在数值上完全罩住 `0.2.0-alpha`，严格 semver 依然 **false**。
⇒ 这个洞只能靠「同元组的 prerelease 比较器」修，**放宽上界修不好**。

### 三、真实发布史：`0.2.0-alpha` 不会作为「后续」出现

`npm view @deepseek-ai/dsh versions`（本机实测）：0.2.0 线只有 `0.2.0-rc.1` → **`0.2.0-rc.2`（latest）**，
**从未发布 alpha/beta**；而 0.1.2 / 0.1.5 / 0.1.6 / 0.1.7 的历史一律是 `alpha.* → rc.*`。

⇒ alpha 只出现在**新 minor 的早期**，0.2.0 已走到 rc.2，回头再发 alpha 属于版本号倒退。
**真正会撞上的未来是 `0.3.0-alpha.1`**，它在当前范围下（含本轮修订后）仍是 false，且这是**有意**的：
0.3 线未验证（§97/§98 同口径）。

### 四、影响面：这不是「正在报的错」

| 口径 | `0.2.0-alpha` |
| --- | --- |
| 严格 `node-semver`（npm / pnpm 安装期 peer 解析） | **false（修前）→ true（修后）** |
| 平台闸门 `dsh-app-boot@0.2.0-rc.2` `lib/index.js:300`（`includePrerelease: true`） | true |
| 本插件自带 `satisfiesRange`（不实现 prerelease 排除） | true |

- peer 是 `optional: true`；npm **11.11.0** 实测：不满足只出 `npm warn ERESOLVE overriding peer dependency`
  （**warn，不阻塞安装**）；
- 真实安装链路（`plugin_manager install_bundle` 绝对路径 / `pnpm add github:…#path:`）里
  `@deepseek-ai/dsh` 不在依赖树中 → 视为未安装 → optional peer 缺失合法，连 warn 都不会出现；
- ⇒ 修前缺口的实际后果是「**声明口径 ≠ 放行口径**」，不是装不上、也不是跑不起来。

### 五、裁定与写法

负责人选 **B 案**（另三案：只补文档不动表达式 / 整体放开 0.2.x / 先不动）：

```
"@deepseek-ai/dsh": ">=0.1.7-rc.2 <0.2.0 || >=0.2.0-0 <0.2.0"
```

`0.2.0-0` 是 0.2.0 的**最小**预发布（数字标识符排在任何字母标识符之前，semver §11.4）。
上界仍是 `<0.2.0`：`0.2.0` 正式版照旧出界（与 §97/§98 一致，放开需另一次裁定）。

候选实测矩阵（`semver@7.8.5`）：

| 版本 | A 旧（`…rc.2…`） | **B 新（`…0-0…`）** | C `>=0.1.7-rc.2 <0.3.0-0` | D 上界 `<0.3.0-0` |
| --- | --- | --- | --- | --- |
| `0.2.0-0` | false | **true** | false | false |
| `0.2.0-alpha` | false | **true** | false | false |
| `0.2.0-beta.3` | false | **true** | false | false |
| `0.2.0-rc.1` | false | **true** | false | false |
| `0.2.0-rc.2` | true | **true** | false | true |
| `0.2.0` / `0.2.1` | false | false | **true** | **true** |

C 行是第二节那个反例的实测形态：数值上罩住 alpha，严格口径仍然 false。

### 六、诚实边界（修后仍在）

严格 semver 下**仍为 false** 的档位：0.1.x 的**预发布**（`0.1.8-0`、`0.1.9-rc.1`）、`0.2.0` 正式版及
其之后的一切（`0.2.1`、`0.3.0-*`）。前者是白名单策略的必然形态（不是漏写），后者是有意的未验证边界；
平台闸门与插件自检对 0.1.x 预发布判 true，运行期照常静默。

### 七、同步面

| 文件 | 改动 |
| --- | --- |
| `package.json` | 第二分支下界 `0.2.0-rc.2` → `0.2.0-0` |
| `index.js` | `DSH_PEER_RANGE_FALLBACK` 同步；补注释「下界必须停在 `0.2.0-0`：白名单只认元组、不认排序」 |
| `core/compat.js` | 模块头一段 + `satisfiesRange` 的示例范围同步 |
| `test/boot.test.mjs` | 边界表补 `0.2.0-alpha` / `beta.3` / `rc.1`；**形状断言从正则 `^[<>]=?0\.2\.0-` 收紧为 `deepEqual(['>=0.2.0-0'])`** |
| `test/host.test.mjs` | manifest 正则同步为「下界 `0.2.0-0`」形态 |
| 四处 README（根 / 包内 × 中英） | 前置条件从「含 `0.2.0-rc.2`」改为「含 `0.2.0` 全部预发布，`0.2.0` 正式版出界」 |
| `CHANGELOG.md` | 新增一条 `Changed`（中英） |

**护栏教训**：§98 的形状断言只要求「存在一个 0.2.0 的 prerelease 比较器」，它抓得住「整条桥被删」，
却抓不住「下界被抬到 rc.2」—— 而后者正是本轮暴露的缺口。收紧到 `deepEqual` 后，两个方向都会红。

### 八、本轮实测证据

| 项 | 命令 | 结果 |
| --- | --- | --- |
| 全量 | `node --test` | **395 / 395 pass / 0 fail / 0 skipped**（13.6 s） |
| 四口径判定 | `semver@7.8.5`（strict 新范围 / strict 旧范围 / `includePrerelease`）+ 自带 `satisfiesRange` | 16 个版本逐条，见第五节矩阵 |
| 自检 | `node scripts/check-compat.mjs` | 探测 `0.2.0-rc.2` → 「兼容（在已测试范围内）」，退出码 0 |
| 门禁 | `node scripts/prepare.mjs` | 19 项 ok |
| 运行期真机 | 未变（§98 之五：插件正跑在 DSH `0.2.0-rc.2` 上） | 本轮**只改声明口径**，未触碰任何运行期分支 |
| 护栏反向验证 | 把下界临时改回 `0.2.0-rc.2` 再跑 `node --test` | **393 / 395，恰好 2 红**：`boot.test.mjs:316` 形状断言（文案点名「must bridge strict semver at `0.2.0-0` … not at a later one」）与 `host.test.mjs:157` manifest 正则；改回后全绿 |

## 100. peer 上界 `<0.2.0` → `<0.2.1-0`：把 `0.2.0` 正式版纳入范围（2026-10-01，基线 `eb3be8e` 工作区）

### 一、起因：g-019 的 GA 阻塞结论（P0）

§98/§99 之后的范围是 `>=0.1.7-rc.2 <0.2.0 || >=0.2.0-0 <0.2.0` —— **两个分支都不含 `0.2.0` 正式版**。
g-019 把后果钉死为「`0.2.0` 发布当天本插件直接不加载」，机制三处，本机 `dsh-app-boot@0.2.0-rc.2` 逐行核对：

| 位置 | 代码 | 后果 |
| --- | --- | --- |
| `dsh-app-boot/lib/index.js:300` | `!semver.satisfies(runtimeVersion, requirement, { includePrerelease: true })` | profile boot 期逐条判定，不满足即记为 issue |
| 同文件 `:931` | `throw new Error(pluginCompatibilityWarning(issue))` | **整个 profile bundle 被跳过**，`:516` 往 stderr 写 `skipping profile bundle …` |
| 同文件 `:2086` | `row.disabled = true`（运行期 `deny()` 路径） | 该条在运行期被置为禁用 |

关键点：跳过发生在 **import 之前**，本插件的导入期自检一行都跑不到 —— 插件内没有任何补救手段。
这不是理论风险：本机已有一次「整套插件都没进 prompt」的观测（`dsh/session-0021b973`，2026-09-30 20:36）。

### 二、范围变化（负责人逐字确认）

```diff
- "@deepseek-ai/dsh": ">=0.1.7-rc.2 <0.2.0 || >=0.2.0-0 <0.2.0"
+ "@deepseek-ai/dsh": ">=0.1.7-rc.2 <0.2.0 || >=0.2.0-0 <0.2.1-0"
```

- **修后语义**：`0.1.7-rc.2` 起的全部 0.1.x、`0.2.0` 的全部预发布**以及 `0.2.0` 正式版本身**都在范围内；
  `0.2.1-0` 及以后（含 `0.2.1-rc.N`、`0.2.1`、`0.3.x`）一律拒绝。
- **为什么保留 `<0.2.0` 那一支**：它继续承担 0.1.x 线，并且是**严格** `node-semver` 下 0.2.0 预发布的
  白名单来源（§98/§99）。本轮只把**最后一道**上界从 `<0.2.0` 推到 `<0.2.1-0`，第一支逐字未动。
- **为什么上界取 `<0.2.1-0`**：语义是「0.2.x 只要没有新的破坏性声明就继续放行，下一个 minor 必须重新评估」。
  本机既有实践佐证：`dsh-graph@0.17.0` 的 peer 正是 `@deepseek-ai/dsh-settings: >=0.1.5-rc.2 <0.2.1-0`。
- **仍未验证的边界**：`0.2.1-0` 及以后是**有意**出界（与 §97/§98/§99 同口径），不是漏写。

### 三、双解析器验证（自带解析器 vs 平台闸门口径 `node-semver`）

命令（自带解析器从 `core/compat.js` 导入；`semver` 取本机 `semver@7.8.5`，与 `dsh-app-boot` 声明的
`semver: ^7.8.5` 同版本）：

```
node --input-type=module -e "import {satisfiesRange} from './core/compat.js'; import semver from '<semver@7.8.5>/index.js'; …"
```

| 版本 | 自带（旧） | strict（旧） | `includePrerelease`（旧） | 自带（新） | strict（新） | `includePrerelease`（新） |
| --- | --- | --- | --- | --- | --- | --- |
| `0.1.7-rc.1` | false | false | false | false | false | false |
| `0.1.7-rc.2` | true | true | true | true | true | true |
| `0.1.8-0` | true | **false** | true | true | **false** | true |
| `0.2.0-0` | true | true | true | true | true | true |
| `0.2.0-rc.2` | true | true | true | true | true | true |
| **`0.2.0`** | **false** | **false** | **false** | **true** | **true** | **true** |
| `0.2.0-1` | true | true | true | true | true | true |
| `0.2.1-0` | false | false | false | false | false | false |
| `0.2.1` | false | false | false | false | false | false |
| `0.3.0-0` | false | false | false | false | false | false |
| `0.3.0` | false | false | false | false | false | false |
| `1.0.0` | false | false | false | false | false | false |

**结论**：修后自带解析器与平台口径（`includePrerelease: true`）在**全部 11 个版本上逐条一致**；与严格
`node-semver` 的唯一差异是 `0.1.8-0` 一行，那是 §98 已记录在案的已知形态（白名单策略，非本次引入）。
修前 `0.2.0` 一行三个口径**全 false** —— 这就是 P0 本体：平台闸门判定与插件自检同时说「不兼容」。

### 四、边界表（六项均有自动化断言，含负向）

`test/boot.test.mjs`「the tested range is the manifest range…」内逐条断言：

| 版本 | 判定 | 角色 |
| --- | --- | --- |
| `0.1.7-rc.2` | true | 已真机验证的下界 |
| `0.2.0-0` | true | 0.2.0 最小预发布（严格口径的桥下界） |
| `0.2.0-rc.2` | true | 本机正在运行的版本 |
| `0.2.0` | **true（本轮由 false 改）** | GA 正式版，P0 的靶心 |
| `0.2.1-0` | false | 新上界自身，必须出界（负向） |
| `0.3.0` | false | 下一个 minor（负向） |

**新增形状护栏**：除 §99 已有的 `deepEqual(bridges, ['>=0.2.0-0'])` 外，本轮加了一条**上界形状断言** ——
`RANGE` 里所有 `<` 比较器必须恰为 `['<0.2.0', '<0.2.1-0']`。§99 那条守的是「桥的下界」，这条守的是
「最后一道上界」：把上界改回 `<0.2.0`（本次要修的 P0 形态）或改成 `<0.2.2-0`（越权放行）都会立刻红。

### 五、影响面：改的是声明口径，不是运行期分支

| 口径 | 影响 |
| --- | --- |
| 平台闸门（`includePrerelease: true`） | `0.2.0` 由 **不兼容 → 兼容**：整个 bundle 不再被跳过（本次唯一实质修复） |
| 严格 `node-semver`（npm/pnpm 安装期 peer 解析） | `0.2.0` true；peer 是 `optional: true`，本就不阻塞安装（§99 之四） |
| 本插件自检 / `scripts/check-compat.mjs` | 在 DSH `0.2.0` 上由「超范围」告警变为**完全静默**（`ok`） |
| 运行期装配逻辑 | **零改动**；`core/**`、`client.js` 的代码路径一行未动 |

### 六、裁定与写法

负责人直接给定范围字面量（本文件逐字照抄，不做变体）：

```
"@deepseek-ai/dsh": ">=0.1.7-rc.2 <0.2.0 || >=0.2.0-0 <0.2.1-0"
```

被否的写法：只改文档不动表达式（P0 原样保留）；上界改 `<0.2.0-0` 或 `<0.3.0`（前者仍不含正式版，
后者把未验证的 0.3.x 一并放行）。

### 七、同步面

| 文件 | 改动 |
| --- | --- |
| `package.json` | peer 表达式上界 `<0.2.0` → `<0.2.1-0` |
| `index.js` | `DSH_PEER_RANGE_FALLBACK` 同步；重写常量注释（第二支的两个职责 + 为何不能停在 `<0.2.0`） |
| `core/compat.js` | 模块头 `One asymmetry …` 段 + `satisfiesRange` 的 `@param range` 示例同步 |
| `test/boot.test.mjs` | 边界表：`0.2.0` false→true，补 `0.2.0-1` true 与 `0.2.1-0`/`0.2.1` false；新增上界形状断言；超范围样例 `0.2.0` → `0.2.1-0`（含 `reportBootCompatibility` 与真实探针两处） |
| `test/host.test.mjs` | manifest 正则同步为 `… \|\| >=0.2.0-0 <0.2.1-0$` |
| `scripts/check-compat.mjs` | 第 5 节的超范围样例版本 `0.2.0` → `0.2.1-0`，并注明「在 `0.1.7-rc.2` / `0.2.0` 上轮不到它」 |
| 四处 README（根 / 包内 × 中英） | 前置条件改为逐字给出完整范围，并写明 `0.2.0` 正式版在范围内、`0.2.1-0` 及以后出界 |
| `CHANGELOG.md` | 新增一条 `Changed`（中英） |
| 徽章（根 README 中英） | `DSH->=0.1.7-rc.2` → `DSH->=0.1.7-rc.2 <0.2.1-0`（有效集合的上下界） |

**历史小节保留**：§97/§98/§99 与本文件里的旧字面量是**历史记录**，按体例不改写；现行声明只在本节与
上表列出的「现行口径」文件里。全文检索残留旧上界时须按「历史小节 / 现行声明」分类判读。

### 八、本轮实测证据

| 项 | 命令 | 结果 |
| --- | --- | --- |
| 全量 | `node --test` | **395 / 395 pass / 0 fail / 0 skipped**（约 12 s） |
| 双解析器判定 | `semver@7.8.5`（strict + `includePrerelease`）+ 自带 `satisfiesRange` | 11 个版本 × 修前/修后，见第三节矩阵；新旧口径 100% 一致 |
| 自检 | `node scripts/check-compat.mjs` | 探测 `0.2.0-rc.2` → 「兼容（在已测试范围内）」，退出码 0；超范围模板逐字为 `检测到 DSH 0.2.1-0 … 超出已测试范围 >=0.1.7-rc.2 <0.2.0 \|\| >=0.2.0-0 <0.2.1-0` |
| 门禁 | `node scripts/prepare.mjs` | 19 项 ok |
| 语法检查 | `node --check` × 28 个 js/mjs | 全部通过（本仓库**无 TypeScript**：无 `tsconfig.json`、无 `.ts`、无 `node_modules`，故 `tsc --noEmit` 不适用，以此替代） |
| 护栏反向验证 | 把上界临时改回 `<0.2.0` 再跑 `node --test` | **392 / 395，恰好 3 红**：`boot.test.mjs` 的两条（边界表 `0.2.0` + 上界形状断言）与 `host.test.mjs` 的 manifest 正则；还原后 395/395 全绿（`package.json` 逐字节还原） |
| 运行期真机 | 未触发重启 | 本轮只改声明口径与文档，未触碰任何运行期分支；插件仍跑在 DSH `0.2.0-rc.2` 上 |


## 101. 冻结态的「我的 Prompt」升级为阻断级呈现（g-021，2026-10-01，基线 `448a1ed` 工作区）

### 一、问题：写入成功 ≠ 生效，而面板只写了一行红字

两个 agent preset 声明 `complete: true`（内置 `minimal`；本机「梁神模式」）。平台的
`SystemPrompt.assemble` 在 waterfall **返回之后**把 `sections` 强制替换为 `[completeSection]`，
因此这类会话里本插件写入的自定义段**必然不进最终 prompt**（平台事实，本插件无法反制，见 §15.4）。

面板此前只渲染一行 `data-warning="mine-frozen"`（`client.js:5005-5014` 旧版），而保存按钮的
`disabled` 只绑 `m.busy`、成功文案也无条件 —— 用户点击保存 → 主机照常写盘 → 界面显示
「已保存到…，下一轮生效」，于是「保存成功」被读成「已生效」。这正是负责人报障「未生效」的必现场景之一。

### 二、方案 A 的落地（brief 六条逐条对应）

| brief 要求 | 落地 |
| --- | --- |
| 主提示含三件事 | 冻结块由一行 `<p>` 升级为 `<div>`，内含三句：① 标题+原因（`mineFrozenWarn` + `stReason: <reason>`）；② `data-mine-frozen-body` —— 文本会写入{layer}配置，但被 complete 段冻结，**不进最终 prompt、下一轮也不生效**；③ `data-mine-frozen-fix` —— **可执行**办法：换用未声明 `complete` 的 agent preset，或去掉当前 preset 的 `complete` 声明，然后重新加载会话 |
| 成功态不得单独出现 | 冻结时状态行改用带条件前缀的 key（确定冻结 `mineSavedFrozen` / 未知 `mineSavedUnknown`）、全局成功 banner 同步（`savedNoticeFrozen` / `savedNoticeUnknown`）；未冻结时逐字回到旧 key（`mineSaved` / `savedNotice`）。**删除路径不动**（`deletedNotice` 保持原样）：brief 圈定的是「保存成功类文案」，删除是另一个动作，本轮有意不扩范围，见第五节 |
| 零丢失 | 未触碰任何清空路径（`mineDraft` 的 layer+session 键位不变）；新增测试覆盖「输入 → 切 tab 往返 → 切层往返 → 解除冻结 → 保存」全程文本存活 |
| 机器可读 | 新增 `data-mine-frozen="true"`（容器）、`data-mine-frozen-body="true"`、`data-mine-frozen-fix="true"`、`data-mine-frozen-certainty`（`certain` / `unknown`）、状态行 `data-mine-effect`（确定冻结 `none` / 未知 `unknown` / 否则 `next-turn`）；`data-warning="mine-frozen"` **保留** |
| 冻结三态零放宽 | 未改 `frozenState` / `editGate` / 任何宿主侧字段；§2.4/§7.2 的既有断言（`session` frozen/unfrozen、`global`+会话 = `unknown`、`global` 无会话）一条未动。**并且**：`global` + 选中会话这一「未知」态在面板里也不再被写成「本会话已冻结」——它有独立的 `mineFrozenUnknownWarn` / `mineFrozenUnknownBody` 与 `data-mine-frozen-certainty="unknown"`，机器可读地区分「确定冻结」与「未知」 |
| zh/en 键位对齐 | 新增 8 个 key 两语言齐全；en 无 CJK（sweep 的 `CJK_ON_SCREEN` 横扫覆盖新文案，含 `unknown` 分支） |

写入能力**保留**（方案 A）：冻结挡的是「生效」，不是「配置」。保存按钮的 `disabled` 仍只绑 `m.busy`。

### 三、新增/改动文案键

| key | 用途 | zh | en |
| --- | --- | --- | --- |
| `mineFrozenWarn` | 冻结块标题（**改值**） | 该作用域已被冻结：你写下的 Prompt 不会生效 | This scope is frozen: the prompt you write will not take effect |
| `mineFrozenBody` | 新增 · 确定冻结：写入去向 + 不生效 | 保存按钮仍然可用…不会在下一轮生效。 | Saving still works and the text is stored in the {layer} config… |
| `mineFrozenUnknownWarn` | 新增 · 未知冻结标题 | 冻结状态未知：本会话的装配无法确认 | Frozen state unknown: the assembly for this session cannot be confirmed |
| `mineFrozenUnknownBody` | 新增 · 未知冻结正文 | 全局装配被 complete 段冻结…如果本会话确实被冻结，它就不会生效。 | The unscoped assembly is frozen by a complete section…if this session is frozen too, it will not take effect. |
| `mineFrozenHowTo` | 新增 · 可执行解决办法（两态共用） | 要让它生效：换用一个未声明 complete 的 agent preset… | To make it take effect: switch to an agent preset that does not declare complete… |
| `mineSavedFrozen` | 新增 · 确定冻结的 saved 前缀 | 已保存到{layer}，但本会话冻结中，不会生效。 | Saved to {layer}, but this session is frozen, so it will not take effect. |
| `mineSavedUnknown` | 新增 · 未知冻结的 saved 前缀 | 已保存到{layer}；本会话冻结状态未知，若已冻结则不会生效。 | Saved to {layer}; this session may be frozen, in which case it will not take effect. |
| `savedNoticeFrozen` | 新增 · 确定冻结的全局 banner | 已保存到{layer}，但本会话冻结中，本轮不会生效。 | Saved to {layer}, but this session is frozen; it will not take effect here. |
| `savedNoticeUnknown` | 新增 · 未知冻结的全局 banner | 已保存到{layer}；本会话冻结状态未知，若已冻结则本轮不会生效。 | Saved to {layer}; this session may be frozen, in which case it will not take effect here. |

### 四、本轮实测证据（全部在包目录 `packages/dsh-prompt-setting/` 下执行，Node v24.13.1）

| 项 | 命令 | 结果 |
| --- | --- | --- |
| 全量 | `node --test` | **399 / 399 pass / 0 fail / 0 skipped**（约 13 s；基线 395，新增 4 项） |
| 基线对照 | `git archive 448a1ed … \| tar -x -C /tmp` 后同命令 | **395 / 395 pass**（证明新增 4 项之外零回归、零放宽） |
| 客户端套件 | `node --test test/client.test.mjs` | 101 / 101 pass |
| 语法检查 | `node --check client.js` | 通过（本仓库无 TypeScript：无 `tsconfig.json`、无 `.ts`，`tsc --noEmit` 不适用） |
| 负向对照 I | 冻结块改回旧单行 `<p>` + saved 文案改回无条件 `mineSaved`/`savedNotice` → 重跑 client 套件 | **5 红**：3 项新增针对性断言（确定冻结 / 冻结保存 / 未知冻结）+ EN sweep + marker 覆盖测试 |
| 负向对照 II | `data-mine-effect` 固定为 `'next-turn'` | **6 红**：4 项新增断言（含「文本不丢」里对冻结标记的断言）+ EN sweep + marker 覆盖测试 |
| 负向对照 III | 把「未知」当「确定冻结」（certainty 恒 `certain`、正文/标题恒用确定态 key） | **3 红**：未知态专项测试 + EN sweep + marker 覆盖测试 —— 即「`global`+会话 被写成已冻结」一定会被抓到 |

### 五、未验证项（诚实清单）

- **真机目视**：本轮只做离线渲染断言，未重启/未触碰 `dsh web` 进程；真实冻结会话里的呈现由负责人在集成检查点目视收口。
- **平台侧冻结判定**：未改 `probe` / `snapshot` / REST 契约字段，`frozenScope` / `frozen` / `frozenReason` 逐字未动（新增属性纯客户端）。
- **`data-mine-effect` / `data-mine-frozen-certainty` 的取值面**：只在 `mine` 面板上引入（`next-turn` / `none` / `unknown` 与 `certain` / `unknown`），未复用到其它面板；若后续要当全局语义用需单独立项。
- **删除路径的冻结文案**：`deletedNotice`（「已撤销{layer}的覆盖，下一轮生效」）在冻结态仍是**无条件**形态 —— 与保存路径的同类误导同源，但不在本 brief 圈定的「保存成功类文案」内，本轮有意不做（做了要再加 `deletedNoticeFrozen` / `deletedNoticeUnknown` 两键），留给后续目标决定。
- **「未知」态缺省 reason**：`global` + 选中会话且快照未给 `frozenScopeReason` 时，标题只有 `mineFrozenUnknownWarn`、正文照常渲染（原因段为空），未额外补占位文案。




---

# g-026：「我的 Prompt」变量替换开关（Revision 11）

## 一、做了什么

给保留段 `prompt-setting:custom-prompt` 加一个**默认关闭**的变量替换开关。关闭态行为逐字节不变；开启后保留段参与 DSH 原生插值，并由写入侧保证「任何会让会话每轮抛错的文本都进不来」。

| 层 | 文件 | 加了什么 |
| --- | --- | --- |
| 配置 | `core/overrides.js` | 导出 shipped 同款正则 `VARIABLE_NAME` / `VARIABLE_GROUP`；新增配置级字段 `interpolateCustom`（`validateInterpolateFlag` / `interpolateFlagOf` / `withInterpolate`），`validateConfig` 保留它，`mergeLayers` 按「工作区显式 > 用户显式 > 未声明」合并 |
| 校验 | `core/interpolate.js`（新） | `classifyReferences` 逐行复刻 shipped `interpolate()`；`scanThrowingReference`（严格四条件）、`lintPromptText`（致命 vs 警告）、`assertInterpolatable`（400 `unresolvable-variable`）、`selfCheckConfig`（加载期降级）、`effectiveInterpolate`、`withSwitch`/`withoutSwitch` |
| 宿主 | `index.js` | 持有注册定义对象并在开关变化时改它的 `interpolate`；`ensureVariables`/`refreshVariables`/`variablesForWrite`（私有 scope 探针取变量表）；`syncInterpolate`；`GET`/`PUT /prompt-setting/interpolate`；PUT/import 写入前校验；`refreshUser`/`loadWorkspace` 加载期自检；快照 `layers.interpolate` |
| 客户端 | `client.js` | 「我的 Prompt」面板开关（状态、后果提示、锁定态、错误卡）、`INTERPOLATE_PATH`、4 个新错误码 zh/en 文案、8 组开关文案 |
| 契约 | `CONTRACT.md` | Revision 11 段、路由表两行、§2.3 修订、§2.3a、§15.3 修订、**§16**（8 个小节） |
| 台账 | `docs/prompt-variables.md` | §4 差异说明更正、§6 边界注记、**§8 变量替换开关**（开关语义 / 拦截表 / 软化 / 历史与加载期 / 预览一致性 / 复现） |
| 测试 | `test/interpolate.test.mjs`（新）、`test/route.test.mjs`、`test/integration.test.mjs`、`test/client.test.mjs` | 见下 |

## 二、关键设计与被否方案

1. **运行时切换靠「改自己那个定义对象的字段」**，不改任何私有字段。依据是两条实测事实：`NamedEntries` 按引用保存定义对象；shipped `assemble` 每轮现读 `section.interpolate` 并拷入 assembly。测试对**真** `@deepseek-ai/dsh-system-prompt` 固化了「下一次 assemble 立刻看到新值」。
2. **校验器不复用预览的扫描分支**。预览的「`group === null` 一律当散文」对只读预览是对的，做安全闸门则会漏掉 `{{ lone {{c}}` 与 `{{{{model}}}}`（实测两者 shipped 都抛错）。新校验器独立复刻，并用负向对照把「旧口径会漏、新实现抓住」写死。
3. **变量表动态获取**：本插件私有 scope 的一次真实 `assemble()`（与快照同一 `probe` 机制）。名字未知 ⇒ 硬拒；名字已知但当前值 `undefined` ⇒ 只警告。后者是唯一的软化，理由写进 §16.3：值属于会话而不属于文本，硬拒会让「没有活跃会话」时无法保存。
4. **开关写「缺字段」而不是 `false`**：关闭即删键，开→关→开后配置文件逐字节回到开启前（SHA-256 固化）。
5. **被否**：把开关塞进 `PUT /overrides` 的 body（会破坏 stage 1B 冻结的请求体，且旧客户端保存会静默关掉开关）；把开关状态放快照顶层（会打破 Revision 10 客户端的顶层键严格断言，故放进 `layers` 容器）；探针失败时按「没有变量」放行（等于放炸弹进来，改成 503）。

## 三、契约变更点（需人工确认的两处「既有断言/既有文档」改动）

- `test/route.test.mjs` 的假宿主 `section()` 由「浅拷贝定义」改为「按引用保存」，以忠实模拟 `NamedEntries`。`sectionRegistrations` 仍保留注册时快照，因此既有断言不变；不这样改，一个坏掉的运行时切换也能「通过」。
- `test/client.test.mjs` 的 `snapshotFixture` 增加 `layers.interpolate`，`ERROR_CODES` 增加 4 个新码，`PATHS`/`defaultResponses` 增加开关路由。均为追加。
- `CONTRACT.md` §2.3 原文「no user section ever has its `interpolate` turned on」被修订（加一句限定：仅本插件自己持有的那一个段定义、且仅当用户显式开启）。这是本修订**唯一**推翻既有陈述的地方，已就地标注。

## 四、本轮实测证据（包目录 `packages/dsh-prompt-setting/` 下执行）

| 项 | 命令 | 结果 |
| --- | --- | --- |
| 全量 | `node --test` | **448 / 448 pass / 0 fail / 0 skipped**（约 15 s；基线 407，新增 41 项） |
| 校验器纯函数 | `node --test test/interpolate.test.mjs` | 16 / 16 pass（不依赖 DSH 安装） |
| 路由 + 开关 | `node --test test/route.test.mjs` | 69 / 69 pass |
| 真渲染器对照 | `node --test test/integration.test.mjs` | 27 / 27 pass（真 `@deepseek-ai/dsh-system-prompt`） |
| 客户端 UI | `node --test test/client.test.mjs` | 108 / 108 pass |
| 语法检查 | `node --check index.js / client.js / core/interpolate.js` | 通过 |
| **负向对照 I** | 校验器退回旧口径（畸形组当散文）→ 跑 interpolate + route + integration | **7 红**（`{{ lone {{c}}` / `{{{{model}}}}` 三类用例 + 路由拒绝 + 真渲染器对照） |
| **负向对照 II** | `applyInterpolateFlag` 只判断不写入字段（模拟「切换没生效」）→ 跑 route + integration + client | **6 红**（默认/开启/回退/预览分级/真 assemble 现读） |
| **负向对照 III** | 写入侧校验恒 `return`（模拟「不拦炸弹」）→ 跑 route + integration | **4 红**（PUT 拒绝、import 拒绝、开启前历史文本校验、真渲染器对照） |
| 还原核对 | `diff` 备份 + 负向对照标记残留检索（见下节同一命令） | 0 残留，全量回到 448 / 448 pass |

## 五、未验证项（诚实清单）

- **真机目视**：未重启 `dsh web`，未在运行中的 GUI 里点开关。宿主半的改动只有在进程重启后才生效；离线断言已覆盖到真 `renderPrompt` 与真 Cordis 上下文。
- **跨版本依赖**：本方案依赖 shipped `assemble` 每轮现读 `section.interpolate`。上游若改成注册时定死，开关会静默失效——已写入 `CONTRACT.md` §16.2 并有两处测试可在升级时先红。
- **`undefined` 值的软化**：开启态下保存「名字已注册但本次装配无值」的引用会放行；若该会话真实装配里该值仍是 `undefined`，那一轮仍会抛错。这是 §16.3 明示的取舍，未做「保存后再核实」。
- **多工作区**：开关按层声明，「工作区未声明则继承用户层」。若用户对某个工作区显式关掉，而无会话的请求（例如设置页全局视图）会把全局定义同步成用户层的值——多会话并发下「当前生效值」是最近一次请求解析出的那一个（`CONTRACT.md` §16.7 已记）。


---

# g-026 att-002：修掉独立审计的 BLOCK（Revision 12，基线 `6362aaf`）

独立对抗审计判定 BLOCK：不变式「开启后不得有文本使会话装配 throw」在纯 UI 操作下可被绕过。
本轮逐条修复 F1–F5，并把审计的复现固化为回归测试。

## 一、四个必修项怎么修的

- **F1（高）写入/开启/import 的判定口径**：新增 `layerTextIsArmed(root, config)`，
  把「被写那一层开没开」换成「这段文本能不能到达一个会插值的装配」：
  用户层文本在任何一层 ON 时即被武装；工作区层文本按 `effectiveInterpolate(user, ws)` 判定。
  写入（`PUT /overrides`）、开启（`PUT /interpolate`）、`import`（含 `dryRun`）与
  **加载期**（`enforceVisibleTextsSafe`，含 `loadWorkspace` 后的二次读取）共用这一条口径。
  审计的「两步绕过」「反向写用户层」「import 到用户层」三条路由级复现全部由 200/THROW 变 400 + 零字节。
  **被否方案**：审计文字里那句更保守的「任一层 ON ⇒ 校验所有可见层」。它会连带拒绝
  「显式关层的字面量 `{{...}}`」——而那正是 F4 存在的意义；并且会让加载期把一层的
  自身文本降级（在那一层作用域内它根本不会抛）。F1 的每条复现都由现有口径拦住，故不采用。
- **F3（中）装配不再依赖全局可变字段**：删除「请求期把 effective 写进全局单值」的机制。
  改为 `applyAssemblyInterpolate(sections, resolved)`：在**该次 dispatch 自己的** context 上
  从 `resolvedFor(context)`（真实 turn 走 session→workspace 合并；探针走探针自己的 config）取
  已合并的 flag，并把它写进**本次** `sections` 里保留段的 `interpolate`。
  `state.customDefinition.interpolate` 只保留为「无 scope 视图」的镜像（无 session 请求重算同一值，
  因而是 no-op）。测法：无 session 的 ping 之后，ON 工作区会话的真装配仍为 `interpolate: true` 且真替换；
  未武装的全局装配仍为字面量。
- **F2（中）warnings 上wire**：`assertInterpolatable` 现在返回 `{warnings}`，
  `PUT /overrides`、`PUT /interpolate`（开启态）、`POST /import`（含 dryRun）在非空时下发
  `warnings[]`（`{name, kind, code, message}`，≤3 条），客户端在「我的 Prompt」里呈现（zh/en 齐备）。
  字段是**条件性附加**：无话可说时响应与旧版逐字节相同（既有精确 body 断言不受影响）。
- **F4（低）三态**：磁盘上 未声明 / `true` / `false`；`PUT` 旧拼写 `{enabled:false}` 仍等于「未声明（删键）」，
  逐字节回退契约不变；新拼写 `{state:"inherit"|"on"|"off"}` 才写 `false`。UI 三键并列，
  并在「本层未设置但当前跟随上层 ON」时明说「要覆盖请选显式关」。
- **F5（低）加载期降级**：**选择「用户可感知 + 契约如实写明」**（审计给的第二条路）。
  降级仍是整层（`missing-file` 范式），但「我的 Prompt」现在就地呈现被停用层的原因与恢复路径
  （`data-warning="mine-layer-disabled"`），`CONTRACT.md` §16.5 把「整层而非单条」写成明确取舍。

## 二、口径与被否方案（写进 CONTRACT 的点）

- `CONTRACT.md` 新增 §16.2（装配按 context 现场决定 + 为什么「改全局定义对象」对本次装配无效）、
  §16.3 的 warnings 段、§16.4 的 F1 口径与三行门禁表、§16.5 的跨层加载期检查与 F5 取舍、
  §16.8（三态表）、§16.9（不做的事，新增「显式关层的字面量可存」一条）。
- 保留段注册值仍是 `interpolate: false`，作为「未被判定覆盖」的兜底。

## 三、本轮实测证据（包目录 `packages/dsh-prompt-setting/` 下执行）

| 项 | 命令 | 结果 |
| --- | --- | --- |
| 全量 | `node --test` | **467 / 467 pass / 0 fail / 0 skipped**（约 15 s；基线 448，新增 19 项） |
| 校验器/三态纯函数 | `node --test test/interpolate.test.mjs` | 19 / 19 pass |
| 路由 + 审计复现 | `node --test test/route.test.mjs` | 78 / 78 pass |
| 真渲染器对照 | `node --test test/integration.test.mjs` | 27 / 27 pass（真 `@deepseek-ai/dsh-system-prompt`，差分 fuzz 0 漏检 0 误报） |
| 客户端 UI | `node --test test/client.test.mjs` | 115 / 115 pass |
| 语法检查 | `node --check index.js / client.js / core/interpolate.js` | 通过 |
| 负向对照 I | 写入校验退回「按被写层的 flag」判定 | **2 红**（反向写用户层、import 到用户层） |
| 负向对照 II | 装配 flag 改读全局 live 字段 | **3 红**（无 session ping、交错会话、显式关覆盖） |
| 负向对照 III | `describeWarnings` 退回「算完就丢」 | **1 红**（F2 路由用例） |
| 负向对照 IV | `withState('off')` 退回删键 | **2 红**（三态往返、显式关覆盖用户层 ON） |
| 残留核对 | 备份 `diff` + 负向对照标记检索 | 0 残留，全量回到 467 / 467 pass |

## 四、未验证项（诚实清单）

- **真机目视**：未重启 `dsh web`，未在运行中的 GUI 里点三态控件；宿主半改动需进程重启才生效，
  离线断言已覆盖到真 `renderPrompt` 与真 Cordis 上下文。
- **显式关层的字面量**：按 F1 口径可存（且真渲染为字面量），但加载期若该层被其它层武装则会被降级；
  这一取舍写入 `CONTRACT.md` §16.4/§16.5。
- **多工作区并发**：装配已按 context 现场决定，但「同一个 workspace 层」的多次写仍按请求串行，
  未做跨请求并发压测（离线无法复现真机并发）。
- **`undefined` 值的软化**：仍是 warning 而非拒绝（§16.3 明示），本轮只保证它被下发与呈现。

---

# g-026 att-003：堵死第二轮审计的两条 fail-open（Revision 13，基线 `63109f8`）

第二轮独立审计判定 BLOCK：F2–F5 成立，**F1 仍有两条 fail-open**——共同形态是「判定取的数据
与实际使用的数据来源不一致」。本轮先立总纲，再修两处：

> **凡判定所需的数据缺失、或与实际使用的数据来源不一致 ⇒ 一律 fail-closed**
> （拒绝写入 / 该轮不参与插值 / 明确降级 + reason）。不允许任何形式的 fail-open。

## 一、D1：判定集合与写目标来源不一致

- **现状**：`armedLayers`/`visibleLayers` 只遍历 `state.workspaces`（请求开头 `refreshLayers()` 建的缓存），
  而写目标 `targetFor` 经 `workspaceRegistry.list()` 动态解析。registry 在同一请求内才开始
  列出某工作区时，`armedLayers(next, target).some(l => l.root === target.root)` 恒为 false ⇒
  写入被判成「无需校验」⇒ 200 + 落字节 ⇒ `cacheWritten` 把该层塞进缓存 ⇒ 该会话真装配 THROW。
- **修法（两道，都 fail-closed）**：
  ① `targetFor` 解析出 root 后就地 `loadWorkspace(root)`（与 refresh 同一个读取器），
  判定集合与写目标从此同源；
  ② 判定前新增 `assertTargetJudged(target)`：目标仍不在判定集合内 ⇒ **400 `write-target-unverified`**、
  零字节（宁可过度拒绝：说不清的写入正是开关要拦的东西）。
  两个入口（`assertTextInterpolatable`、`assertStoredTextsInterpolatable`）都过了这一关。

## 二、D2：加载期只查语法，名字类漏检

- **现状**：加载期自检需要变量表，而 `state.variables` 只在首个 HTTP 请求时获取 ⇒
  `mount` 到首个路由请求之间只查语法。手工编辑/跨进程遗留的
  `{interpolateCustom:true, text:'x {{nope}}'}` 通过自检，**首轮真装配直接 THROW**。
- **修法（等效方案，比「异步补探测」更准）**：装配路径改从**本次装配自己即将使用的变量表**
  （`assembly.variables`）现场判定——`interpolateHoldReason(text, table)`：
  未注册 / 非法名 / 畸形组，**或根本没有表而文本含 `{{`** ⇒ **该轮退回不插值**
  （section 写 `interpolate: false`，文本按字面量进入 prompt），并把 reason 按 scope 记入
  `state.interpolationHolds`，快照以 `layers.interpolationHold: {at, reason}` 下发供 UI 说明。
  下一个走完路由的请求拿到表后，该层按既有范式降级。
  **被否方案**：mount 后 `void` 一个异步探针补表。它能缩短窗口，但会往单槽 `pendingProbe`
  里塞第二个并发 dispatch（路由路径本来就在探测），为「提前一个请求降级」换一个真实的并发交错风险；
  装配期判定是精确判定（用真表），窗口内的真实后果只是**一轮字面量**，不炸会话、也不静默放行。
- **窗口的真实后果（写进 CONTRACT §16.5.1，不是「下次请求才查名字」）**：
  armed 且文本无法解析的层，在 mount → 首个拿到表的请求之间，保留段**字面量渲染**；
  下一个请求即降级该层，此后该文本不会再 hold。
- **`undefined` 值不 hold**：它是 §16.3 的既定取舍（会话属性、非文本属性），仍「保存时警告 + 那一轮会抛」；
  加了一条防回归用例盯着它，防止后人把 hold 扩到 undefined 而悄悄改掉契约。

## 三、契约与文档

- `CONTRACT.md`：顶部新增 Revision 13 段（总纲 + D1/D2）；§2.3b 新增 `layers.interpolationHold` 字段；
  §16.3 判定表加「装配期」一列与「无表」一行；§16.4 新增 D1 段与 `400 write-target-unverified`；
  §16.5 改写「无表只查语法」那段并新增 §16.5.1（D2 与窗口真实后果）；§16.6 加 hold 的预览一致性；
  §16.9 改名 Revisions 11–13 并补「不改 undefined 取舍」「不做 mount 异步补探」两条；
- `docs/prompt-variables.md`：§8.4 补 D1/D2 口径，§8.3 补 hold 不覆盖 `undefined`，§8.5 预览表加 hold 一行。

## 四、本轮实测证据（包目录 `packages/dsh-prompt-setting/` 下执行）

| 项 | 命令 | 结果 |
| --- | --- | --- |
| 全量 | `node --test` | **472 / 472 pass / 0 fail / 0 skipped**（基线 467，新增 5 项） |
| 路由 + 两条复现 | `node --test test/route.test.mjs` | 81 / 81 pass |
| 真渲染器对照 + 差分 | `node --test test/integration.test.mjs` | 29 / 29 pass（真 `@deepseek-ai/dsh-system-prompt`） |
| 校验器/纯函数 | `node --test test/interpolate.test.mjs` | 19 / 19 pass |
| 客户端 UI | `node --test test/client.test.mjs` | 115 / 115 pass（未改 client） |
| 负向对照 D1 | 还原 `targetFor` 的 `loadWorkspace`（源码 stash）后跑 rev13 用例 | **1 红** |
| 负向对照 D2 | 还原 `applyAssemblyInterpolate` 的 hold 后跑 rev13 用例 | **2 红**（route + integration） |
| 差分 fuzz（新增） | 13×13 组合文本 × 真 `renderPrompt` | 0 漏检 / 0 误报；两分支都被走到 |
| 残留核对 | `grep -rc 'NEGATIVE CONTROL'` 全包 | 0 |

## 五、未验证项（诚实清单）

- **真机目视**：未重启 `dsh web`，未在 GUI 里观察 hold 提示；宿主半改动需重启才生效。
- **hold 的客户端渲染**：reason 已随快照下发（`layers.interpolationHold`）并写进契约，
  但本轮**未接 client.js**（保持 UI 零改动，避免动到既有 115 条客户端断言与 build 指纹）；
  「上一轮为何字面量渲染」目前需从快照字段读。
- **`undefined` 值**：仍会让那一轮装配抛错（§16.3 既定取舍），本轮明确不在 D2 的收敛范围内。
- **多工作区并发**：D1 修的是「同一请求内来源漂移」，未做跨请求并发压测（离线无法复现真机并发）。

# g-026 att-004：第三轮审计 E1/E2/E3 收口（Revision 14，基线 `72472b6`）

审计判 BLOCK 的是 E1：**可达**的高危缺陷——装配期的 hold 判定用写入侧软口径
（`lintPromptText().errors`），而 `undefined` 归 warnings，于是「已注册但这一轮没值」的引用
被放行去插值，`renderPrompt` 抛 `prompt variable "{{cwd}}" has no value for this assembly`，
会话那一轮直接组不出来。总纲：**把「会话不炸」的最终责任收到装配期**——那里持有这一轮真实
的变量表与真实的段文本，必须用严格口径回答「这一轮会不会 throw」，且判定数据一律取自
**最终将要渲染的** `sections` 与 `variables`；写入侧保持宽松（探针表 ≠ 会话表，硬拒会让
无活跃会话时无法保存）。

## 一、E1：`undefined` 值必须 hold（装配期改严格口径）

- `core/interpolate.js` 的 `interpolateHoldReason` 改用 `scanThrowingReference`
  （四个抛错条件全算，`undefined` 计入；表缺失仍读作「名字全未知」）。hold 文案按类别分叉：
  `undefined` 值说「has no value in this assembly」，未注册/非法名说「cannot resolve」，
  畸形组单独一句——修复方向不同，UI 读到的是同一段人话。
- `assertInterpolatable` / `selfCheckConfig` / `lintPromptText` **一字未动**：写入与加载仍是
  「致命才 400 / 才降级，`undefined` 只给 warning」，所以无活跃会话时仍能保存，
  加载期也不会因病值停用整层。两侧现在回答的是两个不同问题（CONTRACT §16.3 有表）。

## 二、E2：判定与渲染同源（挪到最外层 + 用最终数据）

- 判定从 `assembleHandler`（内层）搬到 `keepReservedLastHandler`（`{prepend:true}` 的**最外层**
  listener）的 post-`next()`：这是本插件还能改装配的最后一个点，其后再没有 listener 能改它。
- 判定对象改为**最终 `sections` 里保留段的文本**与**最终 `variables`**，不再用
  `customTextOf(resolved)`（配置文本）。审计的漏放正是「配置文本安全、最终文本是炸弹」。
- 跨 listener 传递这一轮 resolved 配置：新增 `state.resolvedByContext`（以装配 context 对象为键的
  `WeakMap`）——探针一次性槽位（`pendingProbe`）仍只在内层消费一次，两个并发 dispatch 不会串。
  **被否方案**：在外层再调一次 `resolvedFor(context)`（探针槽已消费，会退回普通 merge，
  对 frozenProbe 的 probeConfig 语义不等价）。

## 三、E3：hold 生命周期闭环（选「清除」路线）

- `layers.interpolationHold` 从「最后一次 hold」变成**当前状态**：这一轮不 hold（文本改安全 /
  保留段被隐藏 / 开关关闭）就 `delete` 该 scope 的键，快照再也不会返回过期 reason 与旧时间戳。
- 选「清除」而不是「接 UI 呈现」：面板不必为不再存在的一轮解释什么，契约与断言都以「null =
  这一轮没 hold」为准。`layers.interpolate` 三键形状未动，`interpolationHold` 仍是其兄弟键。

## 四、E4（信息项）

- `assertTargetJudged` 保持为防御性兜底；CONTRACT §16.4 D1 段补写「**通常不可达**」的理由
  （`targetFor` 已把目标加载进缓存，该分支只防未来重构），不删。

## 五、契约与文档

- `CONTRACT.md`：新增 Revision 14 顶部段；§16.3 判定表第 4 行装配列改「held back」并重写
  「两个面问两个问题」的说明；§2.3b 改为「当前状态」语义；§16.4 D1 补 E4 备注；
  §16.5.1 标题改 Revisions 13–14、补 E1/E2/E3 三条与真渲染回归说明；§16.6 补「开+会抛这一格
  在保留段不可达」的说明；§16.9 改名 Revisions 11–14 并改写 undefined 与「不做 hold 历史」两条。
- `docs/prompt-variables.md`：§8.3 改名并改写为「写入侧的唯一软化」；§8.4 补 Revision 14 三条；
  §8.5 预览表更新（开+可解析 / 开+hold 两行，并说明 throwing 格为何不可达）。

## 六、本轮实测证据（包目录 `packages/dsh-prompt-setting/` 下执行）

| 项 | 命令 | 结果 |
| --- | --- | --- |
| 全量 | `node --test` | **476 / 476 pass / 0 fail / 0 skipped**（基线 472，新增 4 项） |
| 路由（含 E1/E2/E3 复现） | `node --test test/route.test.mjs` | 83 / 83 pass |
| 真渲染器对照 + 差分 | `node --test test/integration.test.mjs` | 31 / 31 pass（真 `@deepseek-ai/dsh-system-prompt`） |
| 差分矩阵（含 `undefined` 类别） | 13×13 组合 × 真 `renderPrompt` | 0 漏放 / 0 误伤；hold 与严格口径逐条一致 |
| 真 host 复现 E1 | 手写 armed 层 + `variable('cwd', () => undefined)` | 该轮不抛、字面量渲染；去掉 hold 即 `prompt variable` 抛（负向对照） |
| E2 负向对照 | 旧口径（配置文本）跑新用例 | 1 红（改写文本漏放） |
| E3 负向对照 | 去掉 delete 分支跑新用例 | 1 红（过期 reason 残留） |
| OFF 态回归 | `6fa99d2` 的旧测试文件（route/client/integration/overrides）跑当前代码 | **213 / 213 pass / 0 fail**（`interpolate.test.mjs` 在 6fa99d2 尚不存在） |
| 残留核对 | 代码/测试内负向对照标记检索 | 0 |

## 七、未验证项（诚实清单）

- **真机目视**：未重启 `dsh web`，未在 GUI 里看 hold 提示；宿主半改动需重启才生效。
- **hold 仍未接 client.js**：reason 随快照下发且契约写明，但面板不呈现——本轮走「清除」路线，
  因此「此刻不 hold」与 `null` 一致；不再有「过期 reason 无处可查」的问题。
- **比本插件更外层的 listener**：判定已是本插件能占据的最后一点；若另一个 `{prepend:true}`
  在该点之后再改 sections/variables，本插件无法看到（也无力阻止）。已在契约里说明判定点的边界。
- **既有断言的三处契约同步**：E1/E2/E3 推翻了 Revision 13 钉住的三条断言（保留段 undefined
  不禁插值、预览开态 throwing、hold 快照可残留），本轮按新契约最小改写为收紧方向，
  并新增复现用例；具体清单与理由见交回报文的「需主管裁决事项」。


# g-026 att-005：终态重构（Revision 15，基线 `ad9034e`）

第四轮独立审计 BLOCK 的理由不是「某个分支写错了」，而是**设计前提被证伪**：
`{prepend:true}` 在 cordis 4.0.4 是 `unshift`，因此**后注册**的 prepend 监听器更外层，
Revision 14 那套「抢装配链最后一个位置，用最终 sections/variables 现场判定」的
安全模型**机制上不成立**；宿主忽略 `options` 时更是连「最外层」都拿不到。
负责人据此拍板方案 A：**放弃「判定会不会炸」，改成结构上不可能炸**。

## 一、终态设计（七条，逐条落地）

1. **保留段永远 `interpolate: false`**：注册如此，装配期永不改成 `true`。
   `syncInterpolate()`、`state.customDefinition`、以及把 `interpolate` 写进本次
   `sections` 的 `applyAssemblyInterpolate` 全部删除。DSH 的严格插值器再也看不到这段文本。
2. **开关 = 本插件自行展开**：`assembleHandler` 在 `applyOverrides` 之后调用
   `expandReservedSection(sections, assemblyVariablesOf(assembly, downstream))`，
   数据源严格是**本轮装配真实变量表**（`downstream.variables ?? assembly.variables`）。
3. **宽松语义**（`core/interpolate.js` 新增 `expandPromptText`）：已注册且有值 ⇒
   `String(value)`；未注册 / 值为 `undefined` / 畸形组 ⇒ 保留字面量；绝不 throw、
   绝不输出裸 `undefined`。扫描顺序复刻 shipped（`{{` 搜索 + `GROUP_AT` + 替换值不二次扫描），
   区别只在失败行为（shipped 抛错，这里保留）。
4. **位置无关**：展开在 `assembleHandler` 内，不依赖 `{prepend:true}`、不假设自己最外层。
   更外层 listener 之后改写 sections 的最坏结果是「这一轮没展开」，绝不 throw。
5. **删除 hold 机制**：`interpolateHoldReason` / `describeHold` / `state.interpolationHolds` /
   `INTERPOLATION_HOLD_LIMIT` / `layers.interpolationHold` / `state.resolvedByContext` /
   `takeResolvedFor` 全部删除；缺值引用由 g-025 的 `unresolvedLiteral` 如实呈现（保留段
   `interpolate: false` ⇒ 缺值引用天然进 literal），不新增重复字段。
6. **删除加载期插值自检与整层降级**：`selfCheckConfig` / `describeLayerDisabled` /
   `selfCheckLayer` / `enforceVisibleTextsSafe` / `degradeLayer` 全部删除。手改文件带着
   「死引用」落盘时，该层保持启用、文本照常进 prompt、死引用按 literal 呈现——
   整层降级会把用户的 Prompt 直接抹掉，而它已无法造成任何失败。
7. **写入侧校验口径不变**（未注册/非法名/畸形 ⇒ 400 `unresolvable-variable`；
   已注册但当前无值 ⇒ warning）：仍是 F1 的 `armedLayers` 口径，未扩大也未收紧；
   变的只是**定位与文案**——从「防炸」改为「UX 提示」，消息不再声称每轮抛错。

## 二、被否方案

- **继续打补丁**（再加一层「抢位置」的机制，例如 patch `ctx.on` 或注册顺序兜底）：
  审计已用真 Cordis 证明位置不可保证（后注册 prepend ⇒ 更外层；宿主忽略 options ⇒
  没有 prepend），任何依赖位置的安全模型都只是把赌注换了个地方。
- **让写入侧独自承担安全**：写侧校验挡不住手改文件、同步工具、停机期写入，
  而且 Revision 13 的 D2 已证明 mount→首个请求之间没有表；方案 A 之后这条路不再需要。
- **保留 hold 作为「未展开」的解释通道**：不需要。未解析引用已经由 `unresolvedLiteral`
  如实呈现，新增字段只会造成两套真相。

## 三、契约与文档

- `CONTRACT.md`：**§16.9（Revision 15 终态 + §16.9.1 shipped 差异对照表）**、
  **§16.10（断言改写台账，逐条理由与替代覆盖）**、**§16.11（不做什么）**新增；
  §16.2 重写（定义对象永不被触碰）、§16.3 判定表重写（assembly 列改「stays literal」）、
  §16.5 重写（删除加载期降级与跨层 pass）、§16.6/§16.7 重写（预览一致 / 可回退）、
  §6 增补 Revision 15 段并把 D2/E1/E2/E3 标注为「已被取代」、
  §2.3 修订「no user section ever has its interpolate turned on」的例外被撤回、
  §2.3b 标记该字段已移除、§15.3 说明 flag 重新变成常量、§16 标题改 Revisions 11–15。
  绝对声明「nothing else can change it / therefore the outermost」已删除。
- `docs/prompt-variables.md`：§8 整节重写（开关语义 / 写入侧拦截表 / 展开规则表 /
  被删机制 / 预览一致性 / 复现），§1/§4 的引用与说明同步。

## 四、本轮实测证据（包目录 `packages/dsh-prompt-setting/` 下执行）

| 项 | 命令 | 结果 |
| --- | --- | --- |
| 全量 | `node --test` | **478 / 478 pass / 0 fail / 0 skipped**（基线 476，净增 2 项） |
| 展开 + 校验器纯函数 | `node --test test/interpolate.test.mjs` | 21 / 21 pass |
| 路由 + 装配期展开 | `node --test test/route.test.mjs` | 83 / 83 pass |
| 真渲染器对照 + F1/F2 | `node --test test/integration.test.mjs` | 31 / 31 pass（真 `@deepseek-ai/dsh-system-prompt`） |
| 客户端 UI | `node --test test/client.test.mjs` | 115 / 115 pass |
| 差分（可解析子集逐字符） | 16×16 组合文本 × 真 `renderPrompt` | 可解析子集**字节相同**；其余形态 shipped 真抛错而展开不抛；两分支都走到 |
| F1 复现（真 Cordis，后注册 `{prepend:true}`） | 三种改写：改成死引用 / 清空变量表 / 晚到变量 | 真 `renderPrompt` **0 throw**；最坏退化为未展开（逐条断言） |
| F2 复现（宿主忽略 options） | `mountRealPlugin(CUSTOM, {ignoreListenerOptions:true})` | 真 `renderPrompt` **0 throw**，且展开仍然发生 |
| **负向对照 I** | 展开时同时把段置 `interpolate: true`（模拟旧设计）→ 跑 integration F1/F2 | **2 红**（`renderPrompt` 抛 `prompt variable`） |
| **负向对照 II** | 去掉开关判断、无条件展开 → 跑 route 的 OFF 用例 | **2 红**（OFF 态字面量被替换） |
| **负向对照 III** | 未解析引用替换成 `undefined` 而非保留字面量 → 跑差分 | **2 红**（interpolate 宽松用例 + integration 差分） |
| OFF 态历史回归 | `6fa99d2` 的 14 个测试文件（不含 g-026 新增）跑当前源码 | **407 / 407 pass / 0 fail**（= g-026 之前的基线 407） |
| 残留核对 | `grep -rc 'NEGATIVE CONTROL'` 全包 | 0（仅 NOTES 本条自引用） |

## 五、被改写的断言（逐条理由见 `CONTRACT.md` §16.10）

本目标内被新设计推翻的断言共 10 处，全部为最小改写，方向「收紧或等价」且有替代用例承接：
ON 不再翻转定义（改为断言恒 `false` **并**断言文本已展开）、remount 不再靠翻转（改为断言
展开结果恢复）、加载期降级（改为断言层仍启用 + 死引用归 literal）、跨层降级（同上）、
`undefined` hold（改为断言文本仍字面量且快照**无**该字段）、两份 hold 差分（改为展开差分，
比较字节而非判定）、首轮 hold（改为首轮字面量 + 不抛）、E2 最终数据判定（改为三种 listener
改写下的不抛）、E3 hold 生命周期（改为「开关是唯一状态」）。
**g-026 之前的历史断言一行未改**，OFF 态回归 407/407 即其证据。

## 六、未验证项（诚实清单）

- **真机目视**：未重启 `dsh web`，未在运行中的 GUI 里点开关；宿主半改动需进程重启才生效。
- **比本插件更外层的 listener 之后改写**：本设计**接受**「这一轮没展开」（用户看到字面量）。
  这是取舍而非缺陷，已在契约 §16.9.4 与回归用例里写明。
- **跨版本**：本方案不再依赖 shipped `assemble` 如何拷贝 `interpolate`（那是 Revision 11–14
  的依赖），只依赖「`interpolate: false` 的段原样交给模型」这一条 shipped 语义——
  该语义由 integration 的真 `renderPrompt` 断言固化。

## 102. 未配置即误报「该作用域已被冻结」：`applied: false` 不是冻结信号（issue #1，2026-10-03，基线 `800a6c7` 工作区）

### 一、问题

issue #1（真机 0.2.0-rc.2 desktop + 本插件 0.1.1，commit `800a6c7`）：「我的 Prompt」在**什么都没写**时
渲染红色阻断块「该作用域已被冻结：你写下的 Prompt 不会生效」，而同页「高级 → 状态」是绿的
「本会话未冻结」，`?session=` 快照的 `frozen` 也是 `false` —— 同一份快照，两个半边结论相反。

### 二、根因：同一个字段的两个含义被当成一个

- **宿主语义（§15.3）**：`applied: false` 的**正常**含义是「这一段没有任何配置覆盖」。`core/overrides.js`
  的 `buildEffective` 对「无 override」的分支写 `applied: false` + `reason: null`，而 `reason` 的定义就是
  「`applied` 为 false 或 `overridable` 为 false 时的人类解释，**没什么要解释的就是 `null`**」。
  保留段 `prompt-setting:custom-prompt` **每次装配都注册**，所以「刚装好、未配置」必然命中这一分支。
- **契约文本把同一字段升格成冻结证据**：§2.4 的 certainty 定义与 §13.1 都写着「`frozen: true`，
  **或**保留段以 `applied: false` 到达」—— 漏了 `reason` 非 null 这个限定。客户端照着写。
- **客户端（旧 `client.js:5980-5987`）**：`reservedEffective.applied === false` 即判「确定冻结」，
  并把 `reason` 为 `null` 转成空串 `''`；下游用 `reason !== null` 判冻结（`client.js:5176`），
  于是**空串也算冻结**并走确定冻结文案。三处叠加 = 未配置即红字。
- 时序解释了「为什么第一次使用就撞上」：用户一写并生效后 `applied` 变 `true`，红字自行消失——
  误报恰好出现在最需要信任的那一次打开。

### 三、修法：冻结判定只认快照的 `frozen` / `frozenScope`

删掉「保留段 `applied: false`」这第二判据，`mineFrozen` 只保留 §2.4/§7.2 的两态：

```js
if (fz.certain && fz.frozen) return { reason: …, certain: true };   // session 冻结 / 无会话的 global 冻结
if (fz.kind === 'unknown' && fz.frozen) return { reason: …, certain: false };  // global + 选中会话
return null;
```

**为什么不是 issue 建议的「补一个 `reason !== null`」**（该补丁单独跑也能让未配置不再报警，属必要但不充分）：

1. `reason` 非 null 并不等于冻结。同一保留段的**非冻结失败**也带 reason：`replace` 没命中
   （`the section text differs from both…`）、`hide` 没吃掉、段被流水线丢弃。把它们说成
   「该作用域已被冻结」会把用户指向错误的解法（去换 agent preset），并把宿主英文原始原因直接显示在中文界面。
2. `frozenScope: "global"` + 选中会话时，保留段的 reason 来自**同一份全局探针**（`frozenInfo`），
   判据顺序里 reserved 分支又在 unknown 之前 ⇒ 会把 §2.4/§7.2 明令不得当作确定的「未知」态
   **升格为「确定冻结」**。这不是 issue 报告的路径，但同源，本次一并修掉。
3. 反过来看，凡是 fz 已判冻结的场景，保留段的证据与它**同源**（`buildEffective` 的 `frozen` 参数就是
   `frozenInfo.frozen`），所以这条「第二证据」在正常情况下冗余、在不确定态下有害；只有探针完全不可观测
   （`mounted: false`）时才非冗余，而那时它同样不可信。故整条判据删除，而不是收窄。

### 四、契约同步（防止实现再次漂回）

- §2.4 certainty 定义：`"certain"` 现在是「`frozenScope: "session"` + `frozen: true`，或无会话的
  `frozenScope: "global"` + `frozen: true`」，并明写「保留段 `applied: false` **不是**冻结信号」。
- §13.1：判据从「`frozen: true`，**或**保留段 `applied: false`」改为「快照的 `frozen`/`frozenScope`
  **单独**决定；§15.3 已定义 `applied: false` 是「无覆盖」的正常态，非冻结失败同样带它」。

### 五、新增回归（3 条，`test/client.test.mjs`）

| 用例 | 锁定的行为 |
| --- | --- |
| `an unconfigured install renders no frozen block (issue #1)` | 真机形状（保留段 `applied: false` + `reason: null`，`frozenScope: "session"`、`frozen: false`）⇒ 零 `data-warning="mine-frozen"`、零 `data-mine-frozen`、`data-mine-effect="next-turn"`、状态「未配置」 |
| `a non-frozen override failure is not reported as a freeze (issue #1)` | `applied: false` + 非冻结 reason ⇒ 仍不是冻结 |
| `the reserved entry never upgrades an unknown scope to a certain freeze (issue #1)` | global 冻结 + 选中会话，保留段带同一全局 reason ⇒ `data-mine-frozen-certainty="unknown"`、`data-mine-effect="unknown"` |

新增 fixture 时**不动** `snapshotFixture()` 的默认 `effective.sections`：真机上保留段确实总在，
但把它塞进默认 fixture 会连带推翻十余条与「段数量/列表内容」相关的既有断言（实测：注入后 12 红，
其中 7 条与冻结无关，例如段列表计数、总览的 copy sweep；用同样形状的普通段 `other:plugin` 对照注入，
得到同类的 9 条红），那是另一笔 fixture 债，不属于本次范围。故用**就地构造的真机形状**锁定行为。

### 六、客户端侧渲染矩阵（BEFORE/AFTER，同一 harness、同一场景）

实验方式：`git show HEAD:packages/dsh-prompt-setting/client.js > /tmp/client_before.js`，
测试 harness 通过 `PS_CLIENT` 环境变量选择被测客户端源码，四场景各渲染一次「我的 Prompt」面板：

| 场景 | BEFORE | AFTER |
| --- | --- | --- |
| S1 未配置（issue 现场） | `warning=1` `certainty=certain` `effect=none`，**状态行「本会话未冻结」与阻断块「该作用域已被冻结」同屏** | `warning=0` `effect=next-turn`（与状态卡一致，无红字） |
| S2 会话真被 complete 段冻结 | `warning=1` `certain` `none` + 正确原因 | **不变**（`warning=1` `certain` `none`，原因照旧）——无过度修复 |
| S3 global 冻结 + 选中会话 | `warning=1` **`certainty=certain`**，文案说「该作用域已被冻结」，原因用的是全局探针那句 | `warning=1` **`certainty=unknown`**，文案「冻结状态未知：本会话的装配无法确认」，原因换成 `frozenScopeReason` |
| S4 非冻结的应用失败 | `warning=1` `certain`，谎称被 complete 段冻结 | `warning=0` `effect=next-turn` |

红绿对照（同一 3 条新断言）：修复前源码 **3/3 红**，修复后 **3/3 绿**。

### 七、本轮实测证据（包目录 `packages/dsh-prompt-setting/` 下执行）

| 项 | 命令 | 结果 |
| --- | --- | --- |
| 全量 | `node --test` | **483 / 483 pass / 0 fail / 0 skipped**（基线 480，新增 3） |
| 客户端 UI | `node --test test/client.test.mjs` | 120 / 120 pass（基线 117，新增 3） |
| 新断言红绿 | 修复前源码 + `--test-name-pattern="issue #1"` | **0 pass / 3 fail** |
| 同上 | 修复后源码 | **3 pass / 0 fail** |
| 渲染矩阵 | 四场景 × 两份源码 | 见第六节（BEFORE 四场景全为 `certain`；AFTER 与快照一致） |
| 兼容性自检 | `node scripts/check-compat.mjs` | 退出码 0，只读诊断不受影响 |

### 八、未验证项（诚实清单）

- **真机目视**：未重启 `dsh web`、未在运行中的桌面版里打开面板复核；客户端半改动需重新构建/重载客户端
  bundle 才生效，宿主半（本次未改）不受影响。
- **`mounted: false`（探针不可观测）时的面板表现**：本条判据删除后，这种情形下面板不再给出任何冻结提示。
  该情形本来就没有可信证据（fz 与保留段证据同源），未新增文案；如实记录为已知留白。
- **非冻结的应用失败在「我的 Prompt」面板不再有任何提示**：这是有意的——它由「段列表 / 提示词总览」的
  `applied` / 原因列负责（§15.3 语义），不冒充冻结。

## 103. 确认弹窗从「页面流内卡片」改为视口居中模态（2026-10-03，基线 `800a6c7` 工作区 + §102 的未提交改动）

### 一、问题（负责人报障）

「恢复默认」的确认弹窗**位置不对**：点按钮后卡片出现在面板**上方**、离按钮很远，要往上滚才看到。

### 二、根因：确认卡渲染在页面流里，且固定挂在面板之前

- 触发按钮在「我的 Prompt」的按钮行（`client.js:5514-5523`），而「我的 Prompt」是全页最长的面板
  （状态行 + 文本框 + 变量开关 + 说明 + 冻结块）；
- 确认卡被 push 进整页 `children`（tabs 之后、`panel` 之前），样式只有 `{...cardStyle}`，
  **没有 position** ⇒ 它是文档流内的一张卡；
- 于是它必然出现在触发点**上方**：页面滚到按钮处再点，卡片落在视口之外，体感是「点了没反应」；
  每次出现还会把面板整体下推（布局位移）。
- 自 g-005 引入以来位置未变（`git log -S "'data-region': 'confirm'"` 只有 `ec5e958`）；
  契约 §13.5 只规定「先渲染确认卡」，没规定位置——所以是设计缺口，不是回归。

### 三、修法：视口居中模态（负责人选定方案）

- `renderConfirm` 现在返回 `data-region="confirm-overlay"`：`position: fixed` + 四边 `0` +
  `display: flex` 双向居中 + `z-index: 1000` + 半透明遮罩，卡片限宽 `480`、限高 `80vh`（超出内部滚动）；
- 卡片本身仍是 `data-region="confirm"` + `data-confirm-kind` + 两个 `data-action`，既有断言与 sweep
  的 marker 一个未动，另加 `role="dialog"` / `aria-modal="true"` / `aria-label`；
- 挂载点去掉了 `display: contents` 包装（fixed 元素落点与 `children` 顺序无关），并留注释说明；
- 遮罩**只是背景**：点它不关闭任何东西，出口仍是 `confirm-yes` / `confirm-no`——这样既不会误关，
  也不会因为点遮罩而误判「已取消」；
- 契约 §13.5 同步写明结构、定位与 a11y 约定。

### 四、本轮实测证据（包目录 `packages/dsh-prompt-setting/` 下执行）

| 项 | 命令 | 结果 |
| --- | --- | --- |
| 全量 | `node --test` | **483 / 483 pass / 0 fail** |
| 位置实验（BEFORE = `git show HEAD:…/client.js`） | harness 渲染后点「恢复默认」 | BEFORE：顶层 `children=[title, subtitle, status, session, tabs, **confirm-slot**, panel]`，`card-position=static`、无 overlay、无 role ⇒ 流内卡片、在面板之前 |
| 同上（AFTER = 当前源码） | 同上 | AFTER：`[title, subtitle, status, session, tabs, **confirm-overlay**, panel]`，`overlay-position=fixed`、`in-overlay=true`、`centered=center/center`、`overlay-z=1000`、`role=dialog` |
| 位置断言 | `node --test --test-name-pattern="恢复默认"` | 断言 overlay 为 fixed / 四向居中 / 卡片在 overlay 内 / 面板子树不含 `data-region="confirm"` / `role=dialog` + `aria-modal` |
| en sweep | `node --test test/client.test.mjs` | 新增必需 marker `data-region=confirm-overlay` 已被走通 |

### 五、未验证项（诚实清单）

- **真机目视**：未在桌面版重新构建 bundle 后肉眼确认；本仓库改动需重新打包安装（客户端半由 DSH HMR
  替换，但前提是 bundle 已更新）。
- **祖先带 `transform` 时的 `fixed` 语义**：若设置页容器带 transform/filter，`fixed` 会相对该容器而非视口。
  实际效果仍是「贴住容器可视区、不随滚动移出」，但未在真机验证；如需要可改用 `position: absolute` + 容器
  为定位上下文，作为后备方案。
- **键盘可达性**：只加了 `role="dialog"` / `aria-modal`，未实现焦点陷阱与 Esc 关闭；本轮范围只到「位置」。

## 104. 确认弹窗的文字排版：三层级 + 去重复（2026-10-03，承接 §103）

### 一、问题（负责人报障：「弹窗的文字排版需要优化」）

把四种 kind × zh/en 的弹窗结构 dump 出来，问题具体是四条：

1. **标题没有层级**：`请确认` 是 `fontSize: 13` 的 `<strong>`，而正文行**没有任何显式字号与行高**，
   靠继承；两者同尺寸，只剩颜色在区分，标题不像标题；
2. **间距只有一个值**：卡片 `gap: 6`，标题、正文两行、警示句、按钮行全部等距——没有分组，读起来是一坨；
3. **重复**：正文里已经写了「…；删除不可撤销。」/「此操作不可撤销，被删除的内容会记入历史。」，
   底下又单独一行红字「此操作不可撤销。」（`resetLayerBody`、`resetLegacyBody` 同样重复）；
4. **按钮与文案没有边界**：破坏性的「确认执行 / 取消」直接贴着警示句。

### 二、修法：三层级 + 结构分组 + 文案去重

| 层 | 规格 |
| --- | --- |
| 标题 | `14px / 600 / lineHeight 1.4`，`stateWarn` |
| 正文组 `data-role="confirm-body"` | 组内 `gap: 4`、`marginTop: 10`；**首句**（动作本身）`13px / 500 / labelPrimary`，**说明句** `13px / labelSecondary`，两者 `lineHeight: 1.6` + `wordBreak: break-word`（zh/en 长句都在 480px 卡片里折行） |
| 警示条 `data-role="confirm-irreversible"` | `marginTop: 12`、`paddingLeft: 10`、`borderLeft: 3px stateError`、`12px / lineHeight 1.5 / stateError` |
| 按钮行 `data-role="confirm-actions"` | `marginTop: 16` + `paddingTop: 12` + `borderTop: 1px borderL1`，按钮顺序与 marker 全部不变 |
| 卡片 | `padding: 16px 18px`，**去掉统一 `gap`**（分组由各层自己的 margin 决定） |

**文案去重**（6 条，zh+en 各 3）：`mineResetBody` / `resetLegacyBody` / `resetLayerBody` 里与
`resetIrreversible` 重复的「不可撤销」句删除。契约 §13.5 要求卡片「stating that the action cannot be
undone」，现在由警示条**唯一**承担，不再出现两次三次。改文案不动键名与参数，en sweep 的 copy 断言
（按注册表取值比对）自动跟随，无断言需要改写。

### 三、本轮实测证据（包目录 `packages/dsh-prompt-setting/` 下执行）

| 项 | 命令 | 结果 |
| --- | --- | --- |
| 全量 | `node --test` | **483 / 483 pass / 0 fail** |
| 排版 dump（BEFORE = `git show HEAD:…/client.js`） | harness 渲染 4 kind × zh/en | BEFORE：卡片 `gap=6, padding=12px 14px`；正文两行同为 `13px`、无行高、无字重；警示句无 `borderLeft`（`fs` 继承）；按钮行无 `borderTop`；正文里出现两次「不可撤销」 |
| 排版 dump（AFTER = 当前源码） | 同上 | AFTER：`padding=16px 18px`、无统一 `gap`；`body0 = 13px/500/1.6`、`body1 = 13px/-/1.6` 且两行颜色分层；警示条 `borderLeft=yes, fs=12, mt=12`；按钮行 `borderTop=yes, mt=16`；「不可撤销」只出现 1 次 |
| 结构断言 | `node --test --test-name-pattern="恢复默认"` | 新增：`confirm-body` 的 `gap=4`、首句 `fontWeight=500`、`lineHeight=1.6`、两行颜色不同、警示条 `borderLeft` 含 `3px`、`fontSize=12`、按钮行 `borderTop` 以 `1px solid` 开头、`resetIrreversible` 只出现一次 |
| en sweep | `node --test test/client.test.mjs` | 新增必需 marker `data-role=confirm-body` / `confirm-irreversible` / `confirm-actions`，四个确认场景全部走通 |

### 四、未验证项（诚实清单）

- **真机目视**：未重新构建客户端 bundle 后肉眼核对；规格（14/13/12、1.4/1.6/1.5）是按 480px 卡片与
  现有 13px 正文基准推的，真机上若 shell 的字号基准不同，可能需要微调 Δ1px。
- **未做缩放核对**：200% 缩放与窄视口（<360px）下的折行未实测；卡片 `maxWidth: 480` 与
  `maxHeight: 80vh` 内的滚动行为沿用上一轮，未变。
- **主按钮语义色**：破坏性确认仍是品牌色 `primary` 按钮，本轮只改排版，未动颜色语义。

## 105. 设置页显示插件版本号，单一来源 = 宿主 ping.version（g-029，2026-10-03，基线 `9a7f434` 工作区）

### 一、要解决的问题

插件版本号此前只活在需要人工同步的多处副本里（`package.json` 的 `version`、`index.js` 的
`PLUGIN_VERSION`、CONTRACT 响应示例、两份 README 徽章、测试断言，见 g-028）；用户在设置页看不到自己装的
是哪个版本，排障（issue #1 的「从某 commit 的 tarball 安装」）只能去翻文件。页面已有的「构建戳」
（`data-build` / `data-build-server` / `data-build-match`）回答的是「这个 tab 跑的是哪份字节」，
与版本号互补而不可互替。

### 二、落点选择（为什么是顶部状态条 + 根容器）

| 候选落点 | 结论 | 理由 |
| --- | --- | --- |
| **顶部状态条 `data-region="status"`** | **选中**：构建戳 Tag 右边加一个版本 Tag | 与构建戳**同一行、同一区域**：两者本来就是一问一答（哪份字节 + 哪个版本），且打开设置页第一屏即可见，不必切 tab |
| 「高级」状态卡 `data-region="status-detail"` | 不重复渲染 | g-015 把「解释」都挪到那里，版本号不是解释；同一事实两处渲染只增加走样面（`data-region="build"` 里的两个指纹是解释，版本号不是） |
| 根容器 `data-plugin-version` | **选中**，与 `data-build*` 并列 | 沿用构建戳既有的「根容器暴露机器可读标记」体例，探针无需知道状态条的布局 |

### 三、实现要点

- `setBoot({ self, server, version, pingFailed })`：版本与构建戳来自**同一次 ping**（一个应答 = 一个宿主
  启动），从根上排除「版本来自 A 次、指纹来自 B 次」的错配；
- 存储与渲染两处都用「**去空白后仍非空**」判定（`version.trim().length > 0`）：字段缺失 / `null` / 数字 /
  对象 / `''` / 纯空白（`'   '`、`'\t\n'`）一律归一到 `'unknown'`，状态条不会出现 `v   `——不做 `String()`
  强转，也不把空白当声明（att-002 复核必修 1）；
- **合法值逐字节原样**：空白只用于「这是不是一个声明」的判定，渲染与机器标记用的都是 ping 的原字符串
  （`' 9.9.9-padded '` 原样输出，不 trim）——去掉填充是改写宿主的表述，不是本页该做的决定；
- **所有根容器都带该标记**：真页面、渲染失败卡（`data-render-state="error"` + `data-renderer="fallback"`）、
  加载失败卡（`data-renderer="none"`）三处都输出 `data-plugin-version`，后两者恒为 `'unknown'`（它们根本发不出
  ping）——探针只需读一个属性，不必知道「哪种渲染态才该有它」（att-002 复核必修 2）；
- `client.js` 内**零版本字面量**：测试用「当前版本加引号后必须不存在于 `client.js`」钉死这一条
  （注释里出现别的版本号如 `0.1.7-rc.2` 不受影响，因为断言只查带引号的字面量）；
- 未知态文案 `stPluginVersionUnknown`（「版本未知」/「Version unknown」），Tag tone 用 `outline`，
  与构建戳 unknown 同口径：任何情况下都不伪造版本号；
- **被否方案**：①在客户端 import `package.json` 取版本（浏览器模块没有该入口，且会变成第二份来源）；
  ②宿主新增一个 `GET /version` 路由（多余的往返，`version` 自 stage 1A 就在 ping 里）；
  ③把版本塞进 `data-build` 的值里（会破坏构建戳既有的「一个是/否 + 两个指纹」语义）。

### 四、契约与记账

- `CONTRACT.md`：新增 **Revision 16** 段；新增 **§13.8**（标记、取值来源 `ping.version`、`unknown` 态
  约定、与构建戳共用同一次应答）；§1 路由表的 ping 行补一句「页面自 Revision 16 起消费该 `version`」；
- 宿主半 `index.js` / `core/**` **零改动**（`version: PLUGIN_VERSION` 自 stage 1A 就存在，直接复用）；
- 既有构建戳的语义、标记与三态判定一律未动（`data-build*`、`data-status-build`、`data-warning=client-build-*`）。

### 五、本轮实测证据（包目录 `packages/dsh-prompt-setting/` 下执行）

| 项 | 命令 | 结果 |
| --- | --- | --- |
| 全量 | `node --test` | **487 / 487 pass / 0 fail**（exit 0；att-001 首跑的一次红见下方「一次真实红」） |
| 相关两文件 | `node --test test/client.test.mjs test/boot.test.mjs` | **149 / 149 pass / 0 fail**（exit 0） |
| 基线对照 | 改动前 `node --test` | **483 / 483 pass / 0 fail**（exit 0） |
| 哨兵版本（负向对照） | `node --test --test-name-pattern="not a copy kept in the bundle"` | ping 返回仓库里不存在的 `9.9.9-sentinel`：`data-plugin-version` = 该值、状态条渲染 `v9.9.9-sentinel`，且**不出现** `v0.1.1`（若客户端硬编码就会红）；同一条用例另断言 `' 9.9.9-padded '` **原样**输出（合法值不 trim） |
| 真实链路 | `--test-name-pattern="cannot drift from the one the host publishes"` | `package.json.version === index.js` 的 `PLUGIN_VERSION`（读文件比对）；`index.js` 含 `version: PLUGIN_VERSION,`；`client.js` 不含带引号的版本字面量；ping 默认版本 ⇒ 页面标记 = `PLUGIN_VERSION` |
| unknown 七态 | `--test-name-pattern="a ping without a usable version"` | 无字段 / `null` / `42` / `''` / **`'   '`** / **`'\t\n'`** / `{}` / ping 失败 ⇒ `data-plugin-version="unknown"` + 「版本未知」文案 + 不出现任何 `v<原值>` |
| 空白版本（必修 1 专属用例） | `--test-name-pattern="whitespace-only version"` | `'   '` / `'\t'` / `'\n'` / `' \t\n '` 四种纯空白 ⇒ marker `unknown`、文案「版本未知」、屏幕上不出现 `v` + 空白 |
| 降级根容器（必修 2） | `--test-name-pattern="failure card"` | 渲染抛错卡（`client.test.mjs`）与加载失败卡（`boot.test.mjs`）两个根容器都断言 `data-plugin-version === 'unknown'` |
| 改坏就红 A（去掉 trim 归一） | 备份后把两处 `version.trim().length > 0` 改回 `version.length > 0`，跑 client | **122 pass / 2 fail**（空白用例 + unknown 七态用例变红）；`cp` 还原后 124/124 |
| 改坏就红 B（删两处降级卡标记） | 备份后删掉两张失败卡的 `'data-plugin-version': 'unknown'`，跑 client+boot | **147 pass / 2 fail**（渲染抛错卡断言 + 加载失败卡断言各红）；`cp` 还原后 149/149 |
| 改坏就红 C（硬编码版本） | 备份后把消费点改成 `version: '0.1.1'`，跑 client | **119 pass / 5 fail**（3 条 g-029 断言 + 空白版本用例 + en sweep）；`cp` 还原后 **124 / 124 pass / 0 fail** |
| en sweep | `node --test test/client.test.mjs` | 必需 marker 列表含 `data-plugin-version=<当前版本>` 与 `data-plugin-version=unknown`，构建戳单元场景同时覆盖两态 |

**一次真实红（留档）**：全量首跑 1 fail —— `test/host.test.mjs:359` 断言 `client.js` 不得含
`/<[A-Za-z][^>]*>/`（无 JSX 的守卫）。我新写的注释里用了 `` `v<version>` `` 这种尖括号占位符，被这条既有
断言抓住。修法是把它改成 `v` + 版本号的散文写法，而不是放宽断言（断言未动）。

### 六、未验证项（诚实清单）

- **真机目视**：HMR 监视主工作树，worktree 里的 `client.js` 改动对运行中页面不可见 ⇒ 版本 Tag 的真机视觉
  （与既有三个 Tag 并排后的换行、`success`/`outline` 观感、窄视口下的排布）由主管合并后在集成副本上确认；
- **超长版本串**：宿主若返回异常长的 `version`，Tag 不截断（沿用状态条既有的 `flexWrap` 换行），未实测极端长度；
- **版本语义**：只当它是「宿主声明的版本字符串」，页面不解析 semver、不比较新旧、不做「检查更新」（属 g-030）。

### 七、守卫的覆盖边界（att-002 复核要求如实写明，不为此加固断言）

「`client.js` 内零版本字面量」这条断言（`test/client.test.mjs`，`clientSource.includes(`'${version}'`)`）
**只是廉价补充，不是单一来源的真正保障**，覆盖面与误报面如下：

| 面 | 事实 |
| --- | --- |
| **抓得到** | 单引号或双引号包裹的**当前** `package.json.version` 字面量（如 `const FALLBACK = '0.1.1';`） |
| **抓不到** | 反引号模板串（`` `0.1.1` ``）、字符串拼接（`'0.' + '1.1'`）、`String.fromCharCode(...)`、从别处 import 常量、以及**旧版本号**字面量（与当前值不同者）——这些形式都不会被这条断言拦下 |
| **会误报（保守）** | 注释或文档字符串里出现**带引号的当前版本**会被判红（哪怕只是举例），这正是 att-002 首轮差点踩到的方向；宁可误报也不放过 |
| **真正的保障** | **sentinel 负向对照**：ping 返回仓库中不存在的 `9.9.9-sentinel` 时，`data-plugin-version` 与 `v{...}` 文本必须等于该值（改坏就红 C 证明：硬编码 `0.1.1` 会红）。它证明的是「渲染值来自 ping」，而不是「文件里没有字面量」——前者才是契约要求的性质 |

按复核意见**不加固**这条守卫（不改成正则扫描模板串/拼接）：静态扫描的边际收益低、误伤面大，还会给出
「已经防住了」的假安全感；真正需要的是上面的行为对照。

**补充（Revision 17 之后新增的两条同类守卫及其边界）**：
- `clientSource.includes('github.com') === false` —— 禁止客户端写死仓库主机。边界同上：只抓这一个字符串，
  别的 host（`gitlab.com`、自建域名）或拼接形式抓不到；注释里出现 `github.com` 会误报（本轮的注释改用
  「the ping's URL」的散文表述，正是为了不触发它）；
- `test/host.test.mjs:359` 的 `/<[A-Za-z][^>]*>/ === false`（**既有**守卫）：它的本意是「client.js 不许出现
  JSX 风格标签」，但任何**注释里的 HTML 尖括号**（`<a>`、`v<version>`）都会命中。g-029 期间它被踩到两次
  （att-001 与 Revision 17 各一次），两次都按「改注释、不放宽断言」处理。

### 八、Revision 17 修订：落点移到设置页标题旁 + 点击跳转仓库（2026-10-03，负责人修订）

**为什么改**：版本号此前是状态条上的第四枚 Tag，与「覆盖引擎 / 冻结态 / 构建戳」并列——那三枚是**健康裁决**，
版本号是**身份**，混在一行里读起来像第四枚裁决。负责人据此把落点移到设置页标题旁，并把「装的是谁家的哪一版」
补成可点链接。**原「Tag tone / 是否在高级重复显示」两个取舍点随之作废。**

**宿主半（`index.js`，本目标首次改动宿主代码）**
- 新增**纯函数** `repositoryUrlOf(manifest)`（导出，供离线单测）：按序取 `repository.url`（去 `git+` 前缀与
  `.git` 后缀）⇒ 裸 `repository` 字符串（同样清洗，两种写法给同一个地址）⇒ `homepage`（去 `#…` 片段）⇒ `null`；
- `OWN_REPOSITORY_URL` 与既有 `DSH_PEER_RANGE` 同源同风格：import 时读自己的 `package.json`、`try/catch`
  兜底、**失败绝不抛**；ping 响应新增 `repositoryUrl`；
- `package.json` 是唯一定义处：宿主不写字面量，客户端也不写。

**客户端半（`client.js`）**
- 版本节点移到**标题行**（`h2` 的同级、flex baseline 对齐），标记 `data-role="plugin-version"`；
- **状态条不再渲染版本 Tag**，落点唯一（用例断言全页恰好 1 个该节点、且 `data-region="status"` 子树里 0 个）；
- 有 `repositoryUrl` ⇒ `a` 元素（`href` = ping 的 URL、`target="_blank"`、`rel="noreferrer noopener"`，
  `data-plugin-repository` = 同一 URL）；无 ⇒ 同位置 `span` + `data-plugin-repository="unknown"`，
  **纯文本、不可点**（不伪造 URL、不发空 `href`）；版本 unknown 且有 URL 时**仍是链接**，文本用
  `stPluginVersionUnknown`；
- `repositoryUrl` 与 `version` **同一次 ping、同口径**（非空字符串、`trim()` 判空，否则 `null`）；根容器
  `data-plugin-version` 与两张降级失败卡的 `'unknown'` **保持不变**。

**被改写的既有断言（逐条，等价改写、无削弱）**

| # | 位置 | 改了什么 | 为什么不算削弱 |
| --- | --- | --- | --- |
| 1 | `test/route.test.mjs` ping 字段全集 `deepEqual(Object.keys(payload).sort(), […])` | 列表加入 `'repositoryUrl'` | ping 按契约新增字段，字段全集断言必须跟随；**未删任何既有字段** |
| 2 | `test/client.test.mjs`「the version on the page is…」 | `assert.ok(hasText(tree, zh.stPluginVersion))` → `assert.equal(oneBy(tree,'data-role','plugin-version').props.title, zh.stPluginVersion)` | 该文案从可见子文本变成节点的 `title` 属性；断言从「某处出现该文案」收紧为「**该节点**携带该文案」 |
| 3 | 同用例 | 断言消息 `the status line renders v…` → `the title line renders v…` | 仅消息文字，判定不变 |
| 4 | 同用例（padded 段） | 断言消息 `the tag shows…` → `the node shows…` | 仅消息文字，判定不变 |
| 5 | `test/client.test.mjs` en sweep（`EN_REQUIRED_MARKERS` + build-stamp case 的 `marks`） | **新增** `data-role=plugin-version`、`data-plugin-repository=<url>`、`data-plugin-repository=unknown` | 纯新增，未删既有 marker/copy |

**本轮实测证据**（包目录 `packages/dsh-prompt-setting/` 下执行）

| 项 | 命令 | 结果 |
| --- | --- | --- |
| 全量 | `node --test` | **490 / 490 pass / 0 fail**（exit 0；Revision 17 前为 487，新增 3 条用例） |
| 相关三文件 | `node --test test/client.test.mjs test/host.test.mjs test/route.test.mjs` | **230 / 230 pass / 0 fail**（exit 0） |
| 宿主纯函数 | `--test-name-pattern="repositoryUrlOf derives"` | 5 类输入全过：`git+…​.git` ⇒ 去装饰；裸字符串（含 `git+…​.git` 形式）⇒ 同址；`homepage#readme` ⇒ 去片段；`repository` 缺 `url` ⇒ 落到 `homepage`／无则 `null`；全缺/`null`/`'not a manifest'`/空白 ⇒ `null` |
| 防漂移（宿主） | `--test-name-pattern="reports the repository URL its own manifest declares"` | ping 的 `repositoryUrl` === `repositoryUrlOf(packageJson)`，且 `^https?://`、无 `git+`、无 `.git` 后缀 |
| 落点唯一 + 链接属性（客户端） | `--test-name-pattern="not a copy kept in the bundle"` | `data-role="plugin-version"` 节点：`type='a'`、`href`=fixture URL、`target='_blank'`、`rel='noreferrer noopener'`、`data-plugin-repository`=同一 URL、`title`=「插件版本」、文本=`v9.9.9-sentinel`；全页恰 1 个；status 子树 0 个 |
| 降级形态（客户端） | `--test-name-pattern="without a repository URL"` | 四种「没有 URL」（缺字段/`null`/空白/数字）⇒ `type='span'`、无 `href`、`data-plugin-repository='unknown'`、文本仍渲染 `v1.2.3`、根容器标记不受影响；有 URL + unknown 版本 ⇒ 仍是 `a` + 「版本未知」；两者皆缺 ⇒ `span` + 「版本未知」 |
| 改坏就红 ①（宿主硬编码 URL） | 把 ping 的 `repositoryUrl` 改成 `'https://example.com/hardcoded'`，跑 `test/host.test.mjs` | **21 pass / 1 fail**（防漂移断言变红）；还原后 22/22 |
| 改坏就红 ②（无 URL 仍渲染链接） | 把客户端的无 URL 分支改成仍渲染 `a`（`href=''`），跑 `test/client.test.mjs` | **124 pass / 1 fail**（降级断言变红）；还原后 125/125 |

**真机验证的额外前提（如实写明）**：本轮**首次改了宿主半 `index.js`**（ping 新增 `repositoryUrl`）。客户端半走
HMR，但宿主半必须**重启 `dsh web`** 才生效——重启会终止正在运行的会话，因此真机目视（链接可点、跳转正确、
标题行排版）由**主管在合并后统一安排**，本轮只做离线验证；未重启前，旧宿主进程的 ping 不带该字段，页面按
「无 URL」降级渲染纯文本版本号（这正是降级分支要覆盖的现实情形）。

### 九、Revision 17 复核收口（独立复核 3 条小缺口）

**A｜派生函数校验 scheme（最高优先）**
- `asGitAddress` 现在**只接受 `http://` / `https://`** 开头的地址：SSH 形态（`git@github.com:a/b.git`、
  `ssh://…`）与非 web scheme（`ftp://`）一律视为不可用，**回退 `homepage`（同样要求 http(s)），再不行 `null`**；
  **不做** SSH→https 自动改写（那是猜测一个不同的地址）；`homepage` 原先只判非空，现补同样的 http(s) 校验；
- **尾斜杠**：选择「先折叠尾斜杠、再判 `.git`」⇒ `https://x/y.git/` → `https://x/y`。理由：尾斜杠是**同一地址的
  书写变体**（折叠不改变目标），SSH→https 是**换一个地址**（猜测）——两者性质不同，故一个做、一个不做，均有断言；
- 契约同步：Revision 17 段、§13.8「the link」bullet（宿主只报 http(s)），§14.2 的 `repositoryUrl` bullet
  （非 http(s) ⇒ `null`、SSH 不改写）。

**B｜降级卡与契约措辞的一致性**
- 加载失败卡的 `data-plugin-version='unknown'` **此前已有**断言（`test/boot.test.mjs` 的 "a throwing client body
  degrades to a card that keeps the machine markers"）；本轮另加一条**独立用例**
  `boot: the load-failure card carries data-plugin-version="unknown"`，便于按用例名单独取证，并同时断言该卡片
  没有 `data-role`（失败卡没有标题行，本来就不该有 `data-role="plugin-version"`）；
- 契约 §13.8 把「exactly one `data-role="plugin-version"`」**限定为正常渲染态**，并写明两张失败卡**不存在**该节点、
  机器的版本真值由**根容器**的 `data-plugin-version` 提供（每个渲染态都有它）。

**C｜标题行 React key**：标题行 `h2` 补 `key: 'heading'`（与同一 children 数组里的版本节点 `key: 'version'` 并列），
消除 React 开发构建的 key 警告；纯工程整洁，行为与标记不变，未加断言。

**本轮实测证据**（包目录 `packages/dsh-prompt-setting/` 下执行）

| 项 | 命令 | 结果 |
| --- | --- | --- |
| 全量 | `node --test` | **491 / 491 pass / 0 fail**（exit 0；上一轮 490，新增 1 条独立用例） |
| 相关三文件 | `node --test test/host.test.mjs test/boot.test.mjs test/client.test.mjs` | **173 / 173 pass / 0 fail**（exit 0） |
| A 新增边界（绿） | `--test-name-pattern="repositoryUrlOf derives"` | scp 风格 / `ssh://` / `ftp://` / 非 http 的 `homepage` ⇒ `null`；SSH + `homepage` ⇒ 用 `homepage`；`https://x/y.git/` ⇒ `https://x/y`；`git+https://x/y.git/` ⇒ `https://x/y`；`http://x/y.git` ⇒ `http://x/y`；原 5 类输入与「ping === `repositoryUrlOf(packageJson)`」保持全绿 |
| 改坏就红 A（去掉 scheme 校验） | `asGitAddress` 末尾改回 `url.length > 0 ? url : null`，跑 `test/host.test.mjs` | **21 pass / 1 fail**（新增边界用例变红）；还原后 22/22 |
| 改坏就红 B（删加载失败卡标记） | 删掉该卡的 `'data-plugin-version': 'unknown'`，跑 `test/boot.test.mjs` | **24 pass / 2 fail**（既有断言 + 新增独立用例各红一条）；还原后 26/26 |

## 106. 上游更新检查：宿主代理一个 GitHub Releases `GET` + 可关闭提示条与「高级」开关（g-030，2026-10-03，基线 `9cc0da0` 工作区）

### 一、要解决的问题

插件以 tarball / `link:` 安装，`npm` 侧没有任何东西会告诉用户上游动了；升级只能靠人去 GitHub 页面看。
负责人 2026-10-03 确认数据源走 **GitHub Releases API**（不是 npm registry），因为用户实际安装的是这里的
release。三个不可让步的性质：**绝不误报有更新**、**失败绝不干扰页面**、**只发一个请求且可关闭**。

### 二、落点选择（为什么是「宿主一个路由 + 独立偏好文件 + 页面镜像」）

| 候选 | 结论 | 理由 |
| --- | --- | --- |
| 客户端直接 `fetch` GitHub | **否** | 浏览器侧受 CORS / 无法超时 / 无法缓存 / 无法真正关闭；且会把「联网」这件事放到页面半边 |
| **宿主 `GET /prompt-setting/update-check`** | **选中** | Node 侧 `fetch`：无 CORS、可 `AbortController`、可缓存、可被开关短路；沿用既有前缀路由与 `connection.requestRejection` 信任栅栏 |
| 开关存进 `overrides.json`（像 `interpolateCustom` 那样） | **否** | 那会把「本机是否联网」拖进 export / import / history / snapshot 四个 frozen schema；一个开关不该让四个契约涨字段 |
| **`<DSH_HOME>/prompt-setting/preferences.json`** | **选中** | 独立文件、独立语义；损坏 / 缺失一律回落到默认「开启」，且损坏是被**报告**而不是被静默改写 |
| 开关只在客户端 `localStorage` | **否** | 换浏览器 / 换 profile 就丢；`localStorage` 只作**镜像**（省一次往返，且让「关闭后页面挂载零请求」真的成立），权威始终在宿主 |
| 开关降级为「配置文件 + 文档」 | **否（负责人明确否决）** | 找不到的隐私开关不算开关，必须做进「高级」tab |

### 三、实现要点

- **纯策略层 `core/update.js`**：`parseRepositorySlug` / `parseSemver` / `compareSemver` /
  `isNewerVersion` / `normalizePreferences` 都是纯函数；`createUpdateChecker` 把 **transport、时钟、
  TTL、超时、偏好读写全部注入**（默认 `globalThis.fetch` / `Date.now` / 6h / 5s），所以单测与路由测都
  不可能真联网；
- **`check()` 的分支顺序就是安全顺序**：先读开关（关 ⇒ 直接返回，**零外呼**）→ 再查缓存（TTL 内
  `cached:true`）→ `force` 只跳缓存、**不跳开关** → 才发那唯一一个 `GET`；
- **判定表**：`latest > current` ⇒ `hasUpdate:true`；相等或更旧 ⇒ `false`；404 / tag 不解析 / 无
  `tag_name` / `current` 自身不可解析 ⇒ **`hasUpdate:null`**（「无可用信息」），页面据此**什么都不显示**
  ——`null` 的存在就是为了让「不知道」既不等于「已最新」也不等于「落后」；
- **失败是值不是异常**：网络错误 / 超时 / HTTP≠2xx(404 除外) 全部 `ok:false` + 结构化 `error`，路由
  恒答 **200**；`PUT` 写偏好失败也是 200 + `preferences-unwritable`。唯一 400 是 `PUT` 形状错
  （`invalid-enabled`），与 `PUT /interpolate` 同口径；
- **缓存只缓存确定性答案**：成功、404、tag 不可解析都缓存（仓库暂时没 release 不该每次开页面都去打
  GitHub）；网络错误 / 超时 / HTTP 错误**不缓存**，下一次重试；
- **超时是双保险**：`AbortController.signal` + 内部 `Promise.race`，即使注入的 transport 完全无视
  signal（测试里那个永不 resolve 的 stub）也不会把页面挂住；
- **请求形态**：`GET`，`accept: application/vnd.github+json`，`user-agent:
  dsh-prompt-setting/<版本>`，无 body、无 cookie、无任何本机 / 会话 / 工作区派生的参数；URL 由
  `parseRepositorySlug(repository.url)` 拼出，仓库只写一处（`package.json`）；
- **客户端三态**：挂载时 `localStorage` 镜像读 `'off'` ⇒ **一个请求都不发**（连 `GET /update-check`
  都不发）；否则请求一次，用宿主答案里的 `enabled` 回填镜像与开关显示；
- **提示条**：只在 `hasUpdate === true` 且 `latest` 是非空字符串时渲染，`data-update-available="true"` /
  `data-update-latest` / 发布页链接（`target="_blank"` + `rel="noreferrer noopener"`）/ 关闭按钮
  `data-action="update-dismiss"`（仅本会话隐藏，不发请求、不写任何东西）；
- **开关**：`data-region="update-setting"` + `data-update-enabled` + `data-action="update-toggle"`
  （`aria-pressed` 同步），关闭态不渲染「立即重查」；发送值 = 宿主上次报告状态的**取反**，所以一次点击
  必然得到标签承诺的状态；开启时立即 `?force=1` 查一次；
- **「零提示零红字」是结构性的**：`renderUpdateNotice` 对「无更新 / `null` / 失败 / 已关闭」返回
  `null`，它没有任何路径能产出 `data-notice="error"`；失败的检查只更新开关卡片里的一行中性文案。

### 四、被否方案

① 客户端直连 GitHub（见上表）；② 复用 `GET /prompt-setting/interpolate` 或往 `ping` 里塞
`updateCheckEnabled`/`hasUpdate`：判据 8 明确要求**不改既有 ping / snapshot / overrides 的响应形状**，
ping 是多处断言过的 frozen 形状；③ 把开关写进 `overrides.json`；④ 「配置文件 + 文档」的降级形态
（负责人已否决）；⑤ 用 npm registry 的 `dist-tags`（负责人已确认不是这个数据源）。

### 五、契约与文档

- `CONTRACT.md`：§1 路由表 + `allow` 清单加 `update-check`；**新增 §17**（数据源与三条性质、字段表、
  判定表、缓存/超时/请求形态、`PUT` 与偏好文件、不做什么）；**新增 §13.9**（提示条与开关的标记、静默
  规则、`localStorage` 镜像与「关闭后零请求」）；§13.3 的「三条基线请求」改为四条；
- 三份 README（根 `README.md` / 根 `README_zh.md` / 包 `README.md`）：写明**只有一个请求、不带任何
  本机数据、5 秒超时 / 6 小时缓存、失败静默**，以及**关闭方法**（UI 路径 + `preferences.json` 手改路径）；
- 包 `README.md`「高级」bullet 与根两份 README 的 tab 表都点出「检查更新」开关及其默认值；
- `CHANGELOG.md` `[Unreleased] → Added` 补中英条目；`client.js` 顶部模块注释补 g-030 段；
  `index.js` 顶部「seven REST routes」改为 eight。

### 六、本轮实测证据（包目录 `packages/dsh-prompt-setting/` 下执行）

| 项 | 命令 | 结果 |
| --- | --- | --- |
| 全量 | `node --test` | **532 / 532 pass / 0 fail**（exit 0） |
| 基线对照 | 改动前 `node --test` | **491 / 491 pass / 0 fail**（exit 0） |
| 新增宿主套件 | `node --test test/update.test.mjs` | **34 / 34 pass / 0 fail**（第 1 跑 33/1，红的是本测试自身 TTL 换算写错，已修） |
| 新增客户端用例 | `node --test test/client.test.mjs` | **132 / 132 pass / 0 fail**（原 125 + 7） |
| 语法 | `node --check index.js / client.js / core/update.js` | 三个文件均 exit 0 |
| 判定语义 | `--test-name-pattern="comparison is numeric"`、`"the same version, and an older one"` | `v0.1.2 > 0.1.1` ⇒ true；相等 / 更旧 ⇒ false；`latest` / `1.2` / `1.2.3.4` / 非版本 current ⇒ `null`；`0.10.0 > 0.9.9` |
| 降级四态 | `--test-name-pattern="hasUpdate:null"`、`"a network error is a structured failure"`、`"an HTTP error"`、`"times out"` | 404 ⇒ `ok:true` + `no-release`；tag 畸形 ⇒ `unparsable-tag`；网络错误 ⇒ `ok:false` + `network-error`（且**不缓存**，第二次仍外呼）；403 ⇒ `http-error` + `status:403`；25ms 注入超时 ⇒ `timeout` |
| 缓存 / force | `--test-name-pattern="repeat inside the TTL"` | TTL 内第二次 `cached:true` 且外呼数不变；`force:1` ⇒ 再次外呼；TTL 过后再次外呼 |
| 开关零外呼 | `--test-name-pattern="a closed switch answers without asking anyone"`、`"the switch is persisted"` | `enabled:false` 时外呼数 **0**（含 `?force=1`）；路由 `PUT {enabled:false}` 后 `GET` 仍 0；**重挂载**（等价于下次打开页面）读同一文件后仍 0 |
| 路由形状 | `--test-name-pattern="GET answers the documented shape"`、`"never a 5xx"`、`"method table"` | 九个字段齐全；fetch 抛错 ⇒ **200** + `network-error`；`POST` ⇒ 405 `allow: GET, PUT`；信任栅栏 403 / 缺 `connection` 503 且**未触达检查** |
| 不碰既有形状 | `--test-name-pattern="ping is untouched"` | ping 响应仍 `ok/version`，且**不含** `hasUpdate` |
| 客户端静默 | `--test-name-pattern="equally silent"` | 已最新 / `hasUpdate:null` / 请求失败三种 ⇒ 无 `data-update-available`、无 `data-notice=error` |
| 客户端提示条 | `--test-name-pattern="dismissible banner"` | `data-update-latest="0.9.9"`；链接 `target=_blank` + `rel=noreferrer noopener`；点关闭后节点消失且零写入 |
| **改坏就红 A**（比较语义归零） | 备份后把 `core/update.js` 的 `hasUpdate: newer` 改成 `hasUpdate: true`，跑 `test/update.test.mjs` | **33 pass / 1 fail**（「相等或更旧」用例红）；`cp` 还原后 34/34 |
| **改坏就红 B**（删开关短路） | 备份后删掉 `check()` 开头的 `preferences()[…] !== true ⇒ return` 分支，跑 `test/update.test.mjs` | **32 pass / 2 fail**（「关闭开关零外呼」与「`force` 不跳开关」两条红）；还原后 34/34 |
| **改坏就红 C**（忽略本地镜像） | 备份后把 `client.js` 挂载处的 `if (readUpdatePref() === false)` 改成 `if (false)`，跑 `test/client.test.mjs` | **130 pass / 2 fail**（「镜像 off 挂载零请求」与「重新开启立即查」两条红）；`cp` 还原后 132/132 |

### 七、未验证项（诚实清单）

- **真机目视未做**：宿主半（`index.js` / `core/**`）需要重启 `dsh web` 才生效，客户端半虽走 HMR 但
  当前 `dsh web` 的 HMR 监视的是主工作树 —— 本轮改动就在主工作树内，合并/重启后由主管做一次真机确认
  （打开设置页看提示条与「高级」开关、关掉后看网络面板零请求）。本轮所有结论都来自离线断言；
- **没有对真实 `api.github.com` 发过一次请求**：这是判据 6 的要求（全部用注入的 fetch stub），因此
  「真实 API 的响应形状 / 限流行为 / 本仓库当前到底有没有 release」未经真机验证。404 降级路径已用
  stub 覆盖；若仓库尚无 release，真机应表现为「页面零提示」；
- **真实 UA 是否被 GitHub 接受**、以及 `publishedAt` 的真实格式，只按 API 文档实现并用 stub 断言；
- **多进程 / 多 profile 下的偏好文件并发写**未验证：写是原子的单文件 `rename`，但两个进程同时改会
  last-wins；这是「一个本机偏好」的合理语义，未加锁；
- 客户端 `localStorage` 失效路径（隐私模式抛错 / 配额满）只做了 `try/catch` 兜底，**没有**在真实浏览器
  里验证过（vm 沙箱里以「没有 `localStorage`」和「假实现」两种形态覆盖）。

### 八、复核收口（att-001 第二轮：必修 1 / 必修 2 / 文档如实化）

复核结论 PASS + 1 必修 + 1 建议必修 + 1 文档如实化。三件都做，**未削弱任何既有断言**；其中「把
`updateUnknown` 渲染条件从 `phase === 'error'` 改到 `hasUpdate === null`」是**收紧**（见下），已在
本节记明。

**必修 1｜`updateUnknown` 挂错了条件（真实缺陷，已修）**

- 缺陷：文案原来只在 `enabled && phase === 'error'`（**检查失败**）时渲染，而它写的四件事
  （404 无 release / 无 `tag_name` / tag 不可解析 / `current` 不可解析）都是 `hasUpdate:null`
  这一**成功但无法判定**的上游事实 —— 该解释的没解释，不该解释的网络失败反而显示「上游没有可用
  版本信息」，把「上游还没发 release」误读成「插件连不上」；
- 修法：`update` state 新增 `check`（**最后一次成功**的 payload），`renderUpdateSetting` 按
  `check.hasUpdate` 分三态渲染 —— `true` ⇒ 版本行（`data-update-state="available"` /
  `data-update-known`）、`null` ⇒ 中性说明行（`data-update-state="unknown"` /
  `data-update-unknown="true"`）、`false` ⇒ 不渲染；检查失败只置 `phase='error'`，**不覆盖 `check`、
  也不新增任何红字**（主页面零提示零红字不变，「高级」里也没有新增错误行）；
- 这是**收紧而非放宽**：原来那条错误条件被替换成更准确的条件，且新增断言把两态**都**钉死
  （`client.test.mjs`：① 404 桩 ⇒ 出现 `updateUnknown`；② 网络失败桩 ⇒ **不**出现、且无任何
  `data-update-state` 行、`data-notice="error"` 计数 0；③ 有更新 ⇒ 只有 `available` 行；④ 已最新 ⇒
  无状态行）。既有断言一条未改、一条未删。

**建议必修 2｜缓存年龄负值守卫（已修）**

- 缺陷：`now` 是可注入的，时钟回拨（NTP 校正 / 手工改时间 / 测试假时钟）会让
  `now() - cache.at` 为负，仍满足 `< ttlMs`，于是一条陈旧答案会被判「新鲜」**永久**；
- 修法：`const age = cache === null ? null : now() - cache.at;`，命中条件收紧为
  `age >= 0 && age < ttlMs`（`force` 语义不变）。方向选择：时钟非单调时视为**不新鲜** ——
  多一次请求远比一条永不过期的答案便宜；
- 新用例 `update: a clock that steps backwards does not make a cache eternal`：`now` 1000000 →
  0 后第二次 `check()` 必须 `cached:false`、`ok:true` 且外呼数 = 2。

**文档如实化 3｜两条已知取舍写进契约与记录**

- **prerelease 简化**（`CONTRACT.md` §17.2）：`parseSemver` 只看核心三段 ⇒ `1.0.0` 与
  `1.0.0-rc.1` 判**相等**（`hasUpdate:false`）。这是**漏报**而非误报；「绝不误报有更新」优先于
  「绝不漏报」，且 `/releases/latest` 上游天然排除 prerelease、本包发的是正式版，要做全序就得为
  数据源产生不出来的情形实现完整 semver 优先级 —— 已写明这条推理；
- **镜像漂移**（`CONTRACT.md` §13.9 + 本节）：`localStorage` 镜像为 `off` 而宿主
  `preferences.json` 为 `true`（外部手改 / 换浏览器）时，「高级」显示「已关闭」直到用户点一次；
  页面不为此在挂载时多发一个请求对账 —— **零请求优先于显示一致**，且两个漂移方向都不可能造成
  不该发的外呼（镜像 off：页面什么都不发；镜像 on/缺失而文件 false：请求由宿主短路，零外呼并把
  `enabled:false` 回填镜像）。

**本轮实测证据**（包目录 `packages/dsh-prompt-setting/` 下执行）

| 项 | 命令 | 结果 |
| --- | --- | --- |
| 全量 | `node --test` | **534 / 534 pass / 0 fail**（exit 0；上一轮 532，本轮 +2：客户端三态用例 1、时钟回拨 1） |
| 必修 1 两态 | `--test-name-pattern="explains an undecided upstream answer"` | ① 404 桩 ⇒ `data-update-unknown="true"` + `data-update-state="unknown"` + 文案命中；② 网络失败桩 ⇒ 无该节点、无任何 `data-update-state`、`data-notice="error"` 计数 0；③ 有更新 ⇒ `data-update-known="0.9.9"` = `available`；④ 已最新 ⇒ 无状态行 |
| 必修 2 回拨 | `--test-name-pattern="clock that steps backwards"` | 时钟 1000000 → 0 后 `cached:false`、`ok:true`、外呼数 2 |
| 新增宿主套件 | `node --test test/update.test.mjs` | **35 / 35 pass / 0 fail** |
| 新增客户端套件 | `node --test test/client.test.mjs` | **133 / 133 pass / 0 fail** |
| **改坏就红 D**（文案条件改回旧错法） | 备份后把 `undecided` 改回 `enabled && u.phase === 'error'`，跑 `test/client.test.mjs` | **132 pass / 1 fail**（新两态用例红）；`cp` 还原后 133/133 |
| **改坏就红 E**（删年龄守卫） | 备份后把命中条件改回 `age < ttlMs`，跑 `test/update.test.mjs` | **34 pass / 1 fail**（回拨用例红）；`cp` 还原后 35/35 |

**本轮未验证项（增量）**：镜像漂移的两种方向仍只在 vm 沙箱 + stub 下断言（`localStorage` 假实现 /
无 `localStorage`），未在真实浏览器里手改 `preferences.json` 复现；真机目视仍待宿主半重启（见 §106 七）。

## 107. 「立即更新」：宿主经官方 `pluginManager` 装 Release tarball，永不自动重启（g-032，2026-10-04，基线 `8624978` 工作区）

### 一、要解决的问题

g-030（§106）只做到「告知有新版本」；负责人 2026-10-03 要求加「立即更新」：**由宿主经官方插件
管理器安装新版本，不自动重启**，装完提示用户手动重启 `dsh web` 生效。三张台账卡片
（`shared-149506f4` 官方 API、`shared-a11bad1f` git 安装实测、`shared-cab1058d` tarball 实测）
是设计输入，本节的结论全部建立在它们之上。

### 二、被否方案

- **A2/A3（`link:` 允许被覆盖 / 先卸载再装）**：A2 会把开发者的 `link:` 换成 registry 版本且没有
  回头路；A3 在 live 下卸载正在运行的自身。两者都否，取 **A1 拒绝执行 + 手动指引**（负责人
  2026-10-04 决定，`CONTRACT.md` §18.1）。
- **git spec（`github:…#<tag>&path:packages/dsh-prompt-setting`）**：pnpm 12.3.4 实测 exit=0，
  但会命中 **git 获取路径专属**的 `ERR_PNPM_GIT_DEP_PREPARE_NOT_ALLOWED` 构建审批门禁；且 pnpm 12
  失败后不写占位值，DSH 的 `build-approval.js` 只识别 pnpm 11 写的占位 ⇒ 审批回路抛
  `stale-approval`，**首次必失败且无法通过对话批准自愈**（卡片 `shared-a11bad1f`）。否。
- **传 `approvedBuilds`**：写 profile 的 `allowBuilds` 会让**后续** install 执行任意包脚本。永远
  不传（`CONTRACT.md` §18.1）。tarball 路线本来也不需要它。
- **在路由里 `await installBundle`**：单次最长「约 2 分钟等锁 + 10 分钟静默超时」，设置页不能挂
  一个请求这么久。改为「发起即返回 `requestId`」，状态存宿主自己的表（官方 settle 后
  `installs.delete(requestId)`，结果不保留）。
- **`enabled: false`（官方 GUI 新建安装的写法）**：见下节，语义不对。
- **服务放进 `inject`**：`inject` 是硬依赖，服务缺失会让整个插件（含既有的 7 条路由）不加载。
  判据 1 要的是「优雅降级」，所以走 `ctx.get('pluginManager')` 可选查找——**既有三服务
  `webServer`/`connection`/`systemPrompt` 一字未动**。

### 三、`installBundle` 的 `enabled` 对「已存在 bundle」的语义（判据 4，读源码确认）

读 `@deepseek-ai/dsh-plugin-manager@0.2.0-rc.2` 的 `lib/index.js`（`installBundle`，
`:1691-1813`）：

```js
return this.configure(async () => {
  if (options?.enabled !== false) await this.selectBundle(name, true);
  if (Object.hasOwn(before, name)) return 'restart-required';
  if (options?.enabled !== false) result.warnings = await this.reload();
});
```

三条事实：

1. `before` 是**安装前**的 profile `dependencies`。我们升级的 bundle 必然已存在 ⇒
   `Object.hasOwn(before, name)` 为真 ⇒ 返回 `'restart-required'`，**且不会执行 `reload()`**；
2. 所以对「已存在 bundle」这个场景，`enabled: true|false` 对**结果**没有影响
   （`selectBundle` 把已选中的 bundle 再选一次是 no-op，`change()` 里
   `JSON.stringify(previous) === JSON.stringify(bundles)` 直接 return）；
3. 传 `enabled: true` 是**保守值**：它显式表达「这个 bundle 现在就装在这个 profile 里、且要保持
   被选中」，而 `false` 表达的是「装完先别选」（官方 GUI 新建安装的语义——它随后用
   `setBundleEnabled(name, true)` 真正启用）。我们没有任何理由让一个正在运行的 bundle 走
   「先不选」这条路径，所以取 `true`，并在测试里把
   `Object.keys(options).sort() === ['enabled', 'requestId']` 钉死——既证明补丁永远不发
   `approvedBuilds`，也证明参数集是**只有**这两个。

### 四、profile 目录与 A1 检测

`installBundle` 自己**不查已安装**、`inspect` 对已安装包必然拒绝（`already-installed`），所以
「这个 profile 是 `link:` 吗」只能自己看。读的是 **manager 服务实例上的**
`service.profile.dir`（`lib/index.js:1383` `this.profile = ctx.profileContext`）下的
`package.json` 的 `dependencies['dsh-prompt-setting']`——**不是** DSH 的 `pluginContext` 类型字段，
所以这里做了 duck-typing：拿不到 `dir` 就**保守拒绝**（`installer-unavailable`），而不是「检测不了
就当它是安全的」。检测不到就放行会让 A1 在降级场景下静默失效。

`core/install.js` 的 `isLocalSpec` 覆盖 `link:`/`file:`/`portal:`/`workspace:` 前缀、`/abs`、
`./rel`、`../rel` 和 Windows 盘符；`core` 不做 IO，读文件在 `index.js`。

### 五、状态形状与「谁说了算」

- 宿主端 `phase` 是更细的步骤（`installing`/`cancelling`/…），客户端分支用的 `status` 是
  `running`/`done`/`failed`/`cancelled`/`unknown`。**页面按 `status` 分支**，`phase` 只进
  `data-update-apply-phase` 标记（初版曾把它塞进一个叫 `data-update-apply-step` 的标记，语义与命名
  都不对齐；复核后统一，见 §九 必修 4）。这条是被测试逼出来的：页面最初按 `phase` 分支，而宿主返回的
  `phase` 是 `installing` ⇒ 每个「运行中」都掉进失败的 else 分支。两个名字不许互换角色，
  所以分支依据只留一个；
- 客户端自建的失败态（网络层失败、结构化拒绝）也**补全成宿主的形状**
  （`status`/`phase`/`requestId`/`version`/`tag`/`error`），这样 `renderUpdateApplyStatus` 只有
  一种输入形状；
- `requestJson` 把「body 的 `ok` 不是 `true`」一律归为失败 ⇒ 结构化拒绝走的是 `!result.ok`
  分支，`error.message` 就是宿主那句人话。**顺带修了一个会误导用户的点**：这条分支原先只渲染
  `errorText`，于是拒绝文案会显示成 `error.development-link`（英文键回落到 key）。现在优先用
  宿主 message，并且把 `manual` 一并透传（`error.manual`），否则重新探测失败分支的「手动更新」
  链接会丢；
- 沙箱里没有 `sessionStorage` 时，resume 会静默失效——所以读写都包了 `typeof` 守卫 + `try`。

### 六、发布流程新增一步 + 长期约束（必读）

> **每个 release 必须上传 `npm pack` 产物资产，命名固定
> `dsh-prompt-setting-<version>.tgz`。**

做法（**切勿在包目录里跑 `npm pack`**，否则会把 `test/`、`.dsh-graph/` 等一起打进去）：

```bash
git archive <commit> packages/dsh-prompt-setting | tar -x -C /tmp/pkg-export
cd /tmp/pkg-export/packages/dsh-prompt-setting && npm pack
gh release upload <tag> dsh-prompt-setting-<version>.tgz
```

- **本包不得新增 `postinstall`/`install` 脚本**：带它们的 tarball 会被
  `ERR_PNPM_IGNORED_BUILDS` 拦成 exit≠0（实测）。`prepare` 维持原样——tarball 路线不执行它；
- **当前 release `0.1.1` 的 assets=0**，所以对本机 0.1.1 按按钮必然走
  「**资产缺失（404）**」分支。这是**预期行为**，不是缺陷：该分支有独立 code（`asset-missing`）、
  独立文案、独立断言（`test/install.test.mjs`「a release with no asset fails as asset-missing」），
  并且**不调用 pnpm**——预检 `HEAD` 让这个答案在秒级返回，而不是等两分钟 pnpm 失败。

### 七、本轮实测证据（包目录 `packages/dsh-prompt-setting/` 下执行）

| 项 | 命令 | 结果 |
| --- | --- | --- |
| 全量 | `node --test` | **564 / 564 pass / 0 fail**（exit 0；基线 534，本轮 +30：新增 `test/install.test.mjs` 22 条、`test/client.test.mjs` +7 条、前缀请求预期 +1 条） |
| 新增宿主+策略套件 | `node --test test/install.test.mjs` | **22 / 22 pass / 0 fail** |
| 客户端套件 | `node --test test/client.test.mjs` | **140 / 140 pass / 0 fail** |
| 更新套件（回归） | `node --test test/update.test.mjs` | **35 / 35 pass / 0 fail**（`latestTag` 为新增字段，旧字段形状未变） |
| **改坏就红 A**（A1 放行） | 备份后把 `resolveInstallPolicy` 的 `if (current.local)` 改成 `if (false && current.local)`，跑 `test/install.test.mjs` | **20 pass / 2 fail**（「A1 — a link:/path install is refused」与「a link: profile is refused with a manual route」红）；`cp` 还原后 22/22 |
| **改坏就红 B**（失败分类归零） | 备份后让 `classifyInstallFailure` 开头直接 `return INSTALL_FAILURE_UNKNOWN`，跑 `test/install.test.mjs` | **18 pass / 4 fail**（分类总用例、manager code 保留、asset-unverified、失败结果结算四条红）；`cp` 还原后 22/22 |
| **改坏就红 C**（补丁加 `approvedBuilds`） | 备份后往 `installBundle` 的 options 里塞 `approvedBuilds: []`，跑 `test/install.test.mjs` | **21 pass / 1 fail**（「approvedBuilds is never passed」红）；`cp` 还原后 22/22 |

### 八、未验证项（诚实清单）

- **真机端到端未跑**：本机 profile 是 `link:`（web 与 desktop 两个 profile 都是），按 A1 必然
  拒绝；且**禁用装 profile 的约束**下没有在真机跑 `installBundle`。所以
  「tarball 装完 profile 里真的变成 `0.1.2`」这条链路的最后一跳**没有真机证据**，只有
  「spec 形态 + tarball 免审批 + 产物干净有效」的实测（卡片 `shared-cab1058d`）；
- **`0.1.1` 无资产 ⇒ 没有一次成功的真 HTTPS 资产安装**。补资产后需要真机复跑一次，确认
  `asset-missing` 分支消失；
- **`link:` 检测依赖 `service.profile.dir`**：官方服务的内部字段，未在任何官方类型里承诺。它被
  包了 duck-typing + 保守拒绝，但官方改字段名时**只会降级成「一律拒绝并提示手动更新」**，
  不会误放行——这是刻意选的方向；
- **`cancelling` 的竞态只用桩覆盖**：真实 `pnpm add` 被 abort 后 `change()` 返回 `cancelled`
  这条路径没有真机跑过（桩里返回 `cancelled`/`restart-required` 两种）；
- **页面轮询的最坏路径未在真机验证**：16 分钟预算内一直 `running` 的体验（比如等锁 2 分钟）只在
  桩里模拟过状态转换，没有真机观察；
- **`HEAD` 预检对某些 CDN 的可能行为**：GitHub release 资产对 `HEAD` 返回 200/404 已按语义断言，
  但真实网络下的重定向/限流未实测。⚠️ **本条已被复核推翻并修正**（见 §九 必修 1）：初版把预检的
  任何 ≥400 都当拒绝，实测 `500`/`429`/`405` 会误拦可安装的更新；现在只有 `404`/`410`/`401`/`403`
  拒绝，其余一律继续交给 pnpm。

### 九、独立只读复核收口（2026-10-04，5 条必修 + 2 条顺手）

复核结论 BLOCK（11 条判据中 8=BLOCK）。逐条修复，并**全部先写红用例再改产品代码**
（每条都能复现旧行为）：

1. **预检把「探针自己失败」当成拒绝（B1，已修）**：旧代码
   `if (probe.status !== 0 && probe.ok !== true && probe.status >= 400)` 会把 `500`/`429`/`405`
   结算成 `failed`、`error.code='unknown'`、**`installBundle` 调用 0 次**，而 `unknown` 的文案还
   声称「the profile files were restored」——实际什么都没跑。这与 `CONTRACT.md` §18.2 自己写的
   「a probe that cannot answer (no fetch, a throw, a 5xx) is not a refusal」**直接矛盾**，也把可安装
   的更新挡死。现收窄为 **`404`/`410` ⇒ `asset-missing`**、**`401`/`403` ⇒ `asset-unverified`**，
   **其余一律按「无答案」继续交给 pnpm**（含 `500`/`429`/`405`/抛错/无 `fetch`）。探针是捷径不是门禁。
   用例：`assetStatus: 500 / 429 / 405` 与「探针抛错」四种 ⇒ 断言 `manager.calls.length === 1`、
   最终 `phase='done'`、`application='restart-required'`、`error===null`。
2. **A1 检测失败默认放行（B2，已修）**：`installDependencyField` 对「manifest 存在但不可读/非法
   JSON」返回 `{value:null, error}`，而调用点只取 `value` ⇒ 被当成「profile 未声明该包」⇒ **放行**
   ⇒ 在一个从未被检查过的 profile 上执行安装。现在 `resolveInstallPolicy` 新增 `fieldError` 入参，
   **非空即拒绝**（`installer-unavailable`，文案含「could not be read / nothing was installed」）；
   `ENOENT`（文件不存在）仍返回 `error:null` ⇒ 继续放行，语义是「profile 真的没声明这个包」。
   用例：非法 JSON ⇒ `ok:false` + `installer-unavailable` + `manager.calls.length===0`；
   删掉 manifest ⇒ `ok:true` 且装成功（两侧都在）。
3. **客户端 resume 覆盖最终态（B3，已修）**：remembered 查询得到非 running 后再发裸 `GET`，而宿主的
   裸 `GET` **只答 live** ⇒ 返回 `null` ⇒ 无条件覆盖掉 remembered 的 `done` ⇒ 页面丢掉「已安装
   vX.Y.Z，请手动重启」，反而回到「立即更新」按钮。现在只在**新答案非空**时覆盖
   （`status = fresh ?? status`）。用例：预置 sessionStorage id + `?requestId=` 答 `done` + 裸 GET 答
   `null` ⇒ 断言出现「已安装 v0.9.9 / 手动重启 dsh web」且 `data-action=update-apply` 计数 **0**。
4. **契约与实现不一致（note 1，已修）**：`data-update-apply` 实际取 `apply.phase`（`installing`…），
   而 §18.7 写它等于 `status`（`running`…）⇒ 运行态两套说法。现统一为：
   `data-update-apply` = **status**（与页面分支一致）、`data-update-apply-status` = status（状态行上）、
   `data-update-apply-phase` = **phase**；删掉冗余的 `data-update-apply-step`。§18.3/§18.7 同步改写，
   并写明「status 与 phase 是两个事实的两个名字，永不互换」。
5. **运行中安装失去取消入口（note 3，已修）**：开关关闭时「高级」卡被 `latest === null || !enabled`
   挡住，而安装仍在跑，且 banner 也不渲染 ⇒ **全页面没有任何取消入口**。现在**存在活跃安装优先于
   开关状态**（`(u.apply ?? null) === null && (latest === null || !enabled)` 才不渲染）——开关只门禁
   「发起安装」的按钮，不门禁「已经在跑的那个」。用例走真实路径：开关打开 → 有 running ⇒ 关掉开关
   ⇒ 断言「高级」卡仍有 1 个取消控件、banner 归零、且不重新提供第二个安装按钮。
6. **顺手：`latestTag` 是死参数（note 2，已删）**：`requestUpdateApply(latest, latestTag)` 的第二个参数
   从未被读（确认时重新从 `update.data` 取 tag，这正是「过期点击不会装错版本」的机制）。签名收成单参。
7. **顺手：两条 import 挤在一行（note 4，已拆）**：`} from './core/update.js';import {` 拆成两行。
8. **顺手（复核未提，自查发现）**：删掉 `index.js` 里 5 个**未被使用**的 `core/install.js` 导入
   （`REFUSAL_DEVELOPMENT_LINK`/`REFUSAL_NO_UPDATE`/`buildReleaseAssetUrl`/`describeInstalledSpec`/
   `releasePageForTag`——它们在 `core/` 内部消费，`index.js` 只透传 code）；并把 banner 边框色的判据
   从 `settled && apply.phase === 'failed'` 统一到 `step === 'failed'`，删掉随之失效的 `settled` 变量。
   两处都不改行为（测试全绿且无断言调整）。

**顺带收紧的一处产品行为（由必修 3 的用例逼出）**：`done`（`restart-required`）**且已装版本 === 提示
版本**时不再渲染「立即更新」按钮——按钮装的东西和盘上已有的东西相同时，用户会怀疑自己点了两次；
而当上游发布**更新的**版本（`installedVersion !== latest`）时按钮自动回来，所以没有丢失能力。
契约 §18.7 已写明。

**复核后的实测证据**

| 项 | 命令 | 结果 |
| --- | --- | --- |
| 全量 | `node --test` | **572 / 572 pass / 0 fail**（复核前 564；必修轮 +5：探针无答案 1、不可读 manifest 1、缺 manifest 1、remembered-done 1、开关关闭后仍可控 1；note 收尾轮 +3：410 1、401 1、§18.7 枚举守卫 1） |
| `test/install.test.mjs` | `node --test test/install.test.mjs` | **27 / 27 pass / 0 fail**（复核前 22；必修轮 +3，note 收尾轮 +2：`410 ⇒ asset-missing`、`401 ⇒ asset-unverified`） |
| `test/client.test.mjs` | `node --test test/client.test.mjs` | **144 / 144 pass / 0 fail**（复核前 140；必修轮 +3，note 收尾轮 +1：§18.7 三处标记枚举的守卫） |
| **改坏就红 D**（探针 5xx 当拒绝） | 把预检拒绝条件还原成 `probe.status >= 400` ⇒ 跑 `test/install.test.mjs` | 「a probe that cannot answer is not a refusal」红（`manager.calls.length` 0 ≠ 1）；`cp` 还原后 25/25 |
| **改坏就红 E**（忽略 fieldError） | 把 `fieldError` 传参去掉 ⇒ 跑 `test/install.test.mjs` | 「an unreadable profile manifest refuses instead of installing blind」红（`ok:true` ≠ `ok:false`）；`cp` 还原后 25/25 |
| **改坏就红 F**（resume 无条件覆盖） | 把 `status = fresh ?? status` 还原成 `status = fresh` ⇒ 跑 `test/client.test.mjs` | 「a remembered finished install keeps its verdict」红（按钮计数 1 ≠ 0）；`cp` 还原后 143/143 |
| **改坏就红 G**（开关门禁运行态） | 把渲染条件还原成 `latest === null \|\| !enabled` ⇒ 跑 `test/client.test.mjs` | 「a live install keeps its controls after the update switch is turned off」红（取消计数 0 ≠ 1）；`cp` 还原后 143/143 |
| **改坏就红 H**（去掉 410 拒绝） | 把预检条件改成 `probe.status === 404` ⇒ 跑 `test/install.test.mjs` | 「410 (gone) is the same "the asset is not there" as 404」红（26/1）；`cp` 还原后 27/27 |
| **改坏就红 I**（去掉 401 拒绝） | 把预检条件改成 `probe.status === 403` ⇒ 跑 `test/install.test.mjs` | 「401 (not fetchable anonymously) is unverified, not missing」红（26/1）；`cp` 还原后 27/27 |
| **改坏就红 J**（phase 标记输出契约外的值） | 把 `data-update-apply-phase` 改成输出 `apply.status` ⇒ 跑 `test/client.test.mjs` | 「every install marker carries a value the contract enumerates」红（0/1）；`cp` 还原后 144/144 |

### 九之二、note 级收尾（复核 PASS 后，2026-10-04）

复核结论 PASS（B1/B2/B3 三个 blocker 全 closed），剩 3 条 note 级收尾，同一 worktree 一次做完：

1. **补两条保守分支用例（note 1）**：`404`/`403` 原有覆盖，但 `410`（资产被删的形态）与 `401`
   （不可匿名获取）只有桩证据。新增两条独立用例（不合并进既有用例，保留各自可单独变红的能力）：
   `assetStatus: 410 ⇒ code='asset-missing'` 且 `manager.calls.length===0`；`assetStatus: 401 ⇒
   code='asset-unverified'` 且 `manager.calls.length===0`；两条都断言 `diagnostic` 含对应状态码。
   对照 H/I：把 410（或 401）从拒绝条件里去掉 ⇒ 对应用例各自变红。
2. **补齐 CONTRACT 三处枚举（note 3）**：① 拒绝码表 `asset-missing` 由 `(404)` 补成 `(404/410)`
   （与散文 `:3379` 及实现一致），并把同表 `asset-unverified` 的 `a 401/403` 改成反引号
   `(401/403)`；② §18.7 三行标记的枚举**逐字对齐实现**——`data-update-apply` =
   `idle` + `running/done/failed/cancelled/unknown`（并注明「无 `status` 时回落 `phase`」这个防御性兜底，
   宿主总会给 `status`）、`data-update-apply-status` = 同样五值（并注明该行只在有安装时渲染，
   所以 `idle` 永远不会出现在这里）、`data-update-apply-phase` =
   `installing/cancelling/done/failed/cancelled/unknown`。③ 为让「complete」这个词可验证，新增
   `test/client.test.mjs`「every install marker carries a value the contract enumerates」：遍历五种
   `status` 渲染，断言三个标记的取值都落在契约枚举内、`idle` 只属于 banner、且 banner 与状态行的
   `status` 永远相等。对照 J：把 phase 标记改成输出 `status` ⇒ 该守卫红。
3. **把一条已知边界写进 NOTES（note 2，不改代码）**：见下节「十、已知边界」。

### 九之三、真机缺陷：重复点击「立即更新」被报成「安装失败」（2026-10-04，桌面版，负责人实测）

**现象**（负责人，桌面版，release 产物安装后点「立即更新」）：

> 安装失败：the install failed and the reason could not be classified; the profile files were restored. Update by hand

**已核实的事实**（勿再猜）：
- `~/.dsh/profiles/desktop/package.json` 的 `dependencies['dsh-prompt-setting']` =
  `https://github.com/zangxx66/dsh-prompt-setting/releases/download/0.1.1/dsh-prompt-setting-0.1.1.tgz`
  （**非 `link:`** ⇒ A1 正确地放行了）；
- `~/.dsh/profiles/desktop/node_modules/dsh-prompt-setting/package.json` 的 `version = 0.1.1`；
- 即：**安装目标 spec 与 profile 里已装的 spec 完全相同**。

**根因（源码定位）**：`pnpm add <与已装完全相同的 spec>` 之后依赖没有任何变化 ⇒ 官方
`dsh-plugin-manager/lib/index.js:1782` 找不到「那一个新增依赖」：

```js
if (installed.length !== 1 || target === void 0) throw new ManagementFailure("ambiguous-install");
```

而当时我们的 `classifyInstallFailure` **只看 `PackageResult.kind`**（pnpm 对失败 run 的分类），
完全没看 `changeResult.error.code`（官方 `ManagementError.code`）⇒ `ambiguous-install` 落到
`unknown` ⇒ 文案「the reason could not be classified」；并且 `unknown` 的模板里还写着
「the profile files were restored」——在我们**什么都没改**的情况下，两处都不实。

**三条修复**：

1. **同 spec 前置短路（产品行为）**：发起安装前，用 A1 已经在读的 `installDependencyField` 取当前
   spec，与本次目标 URL **逐字比较**（`isAlreadyInstalledOn`，比较前 trim 首尾空白）。
   相等 ⇒ **不调用 `installBundle`**，直接在状态表里 `begin` + `settle({application:'restart-required'})`，
   返回 `{ok:true, alreadyInstalled:true, status:{phase:'done',…,restartRequired:true}}`；客户端识别
   `alreadyInstalled` 后**不轮询**，直接显示「该版本已安装（vX.Y.Z），请手动重启 dsh web 生效」。
   不等（旧 tarball URL / semver / registry 范围 / `link:`）⇒ 照常安装。
   理由：官方对「无变化」的安装**必然**抛 `ambiguous-install`，把用户预期内的第二次点击变成「失败」既
   误导、又白花一次 pnpm 往返（秒级，锁竞争下可达分钟级）。
2. **分类表覆盖官方全部 `ManagementError.code`（12 个）**：`management-required` / `unaddressable` /
   `unknown-plugin` / `invalid-spec` / `ambiguous-install` / `not-bundle` / `not-removable` /
   `stop-profile` / `bundle-in-use` / `stale-approval` / `incompatible-version` / `operation-error`
   （前两个来自 `ReadOnlyReason`，其余十个见 `lib/types/types.d.ts:19`）。分类**顺序**也改了：
   probe 事实 → **官方 code** → pnpm `kind` → 日志文本 → 兜底。官方 code 提到文本匹配之前，是为了
   避免 `stale-approval` 的 diagnostic 里出现 `prepare` 就被读成 `build-blocked`。
   `operation-error` 是**包装**而非原因（官方把非 `ManagementFailure` 的错误包进它），所以它**不**
   作为最终 code，继续下钻到 pnpm 的 `kind`/日志。
3. **不再谎称 restored**：只有在官方**确实执行过回滚**的失败（`timeout` 与 pnpm run 失败）才提
   「文件已还原」；全部 management code 的文案（含什么都没改的 `ambiguous-install`）都不提。
   `unknown` 的兜底文案也换掉了「could not be classified」，改为如实说明
   「the install failed and the host reported no reason for it; update by hand」——它只在**两个来源
   都没有信息**时可达。
   顺带：客户端「重试」按钮现在按 host 给出的 `error.retryable` 门禁（不可重试的失败不给重试按钮）。

**本轮实测证据**

| 项 | 命令 | 结果 |
| --- | --- | --- |
| 全量 | `node --test` | **579 / 579 pass / 0 fail**（上一轮 572，本轮 +7：同 spec 短路 1、旧 spec 仍安装 1、12 个官方 code 的映射与文案 1、operation-error 下钻 1、非包装 code 优先 1、`isAlreadyInstalledOn` 纯策略 1、客户端 already-installed 1） |
| `test/install.test.mjs` | `node --test test/install.test.mjs` | **33 / 33 pass / 0 fail**（27 → 33） |
| `test/client.test.mjs` | `node --test test/client.test.mjs` | **145 / 145 pass / 0 fail**（144 → 145） |
| **改坏就红 K**（去掉同 spec 短路） | 把 `if (isAlreadyInstalledOn(…))` 改成 `if (false && …)` ⇒ 跑 `test/install.test.mjs` | **32 / 1**，红在「a profile already holding the target asset answers success, not ambiguous-install」；`cp` 还原后 33/33 |
| **改坏就红 L**（把 `ambiguous-install` 从分类表移除） | 在 `classifyInstallFailure` 的官方 code 分支排除 `ambiguous-install` ⇒ 跑 `test/install.test.mjs` | **32 / 1**，红在「an official management failure is named, never "could not be classified"」（断言的是**映射后**的 `error.code`，所以"只看 raw code"骗不过它）；`cp` 还原后 33/33 |

**契约同步**：`CONTRACT.md` §18.2 新增「同 spec ⇒ `alreadyInstalled: true` + `done`/`restart-required`」
整段（含 `:1782` 行号与「不同 spec 照常安装」）；§18.4 补「`already-installed` 行创建即 settle，
所以对它的取消是 `not-running`」；§18.6 重写为「两个来源 + 五级顺序 + 12 个官方 code 全表 +
关于回滚的措辞规则 + `unknown` 只说它自己」，并把「重试按钮」与 `retryable` 绑定。

### 十、已知边界（复核 note 2）：`installedVersion === latest` 依赖宿主 `version` 是**规范化版本**

「已装版本 === 提示版本时隐藏『立即更新』」这条收紧（§九 末尾）比较的是
`apply.version`（来自宿主 `publicInstallStatus` 的 `version` 字段）与 `update.data.latest`
（`core/update.js` 的 `formatSemver` 规范化结果）。宿主侧的 `version` 取自
`resolveInstallTarget`，那里填的是 **`payload.latest`**——也就是同一个规范化版本
（`core/install.js` 的 `resolveInstallTarget`：`version = payload.latest.trim()`，
而 `tag` 才可能是原样的 `v0.1.2`）。

**边界与触发条件**：若将来有人把 `resolveInstallTarget` 的 `version` 改成上报 **tag 原样**
（例如图省事写成 `version: tag`，于是 `v0.1.2` 而不只是 `0.1.2`），那么
`installedVersion === latest` 会永远为假 ⇒ 按钮**静默重新出现**（已装版本又被提供一次），
**而现有断言不会红**：`test/client.test.mjs` 的用例用的是**同一个** fixture 值走两条路径，
两边同时变成 `v0.9.9` 也仍然相等，所以测试照旧全绿。

**改 `version` 语义时必须同步的断言**（提醒）：
1. `test/client.test.mjs`「a remembered finished install keeps its verdict, and never re-offers the button」
   与「every install marker carries a value the contract enumerates」——两处的 fixture 要让
   `version`（= `latest`）与 `latestTag`（= `v0.1.2`）**故意不同**，隐藏逻辑才会被真正检验；
2. `test/install.test.mjs` 的 tarball URL 断言（`/download/<tag>/dsh-prompt-setting-<version>.tgz`）
   已经刻意区分了二者（`v0.2.0` 的 tag 配 `0.2.0` 的 version），改语义会先在那里红。

**复核后仍未验证项（增量）**：与 §107 八相同（真机端到端未跑、`0.1.1` 无资产、`cancelling` 竞态仅桩、
轮询最坏路径未真机观察、`HEAD` 预检在真实 CDN 重定向/限流下未实测）。**新增一条**：预检对 `401/403`
判 `asset-unverified` 的分支只有桩证据——GitHub 对不存在的 release 资产实际答 `404`，私有/受限资产
才会 `403`，本仓库的 release 都是公开的，所以这条路径在真机上可能永远不会走到（保守分支）。

## 108. 版本号 `0.1.1` → `0.1.2`：同步点、白名单依据与两处过时表述修正（g-033，2026-10-04，基线 `8f54973`）

### 一、同步的「本包当前发布版本」（12 处）
- `package.json` 的 `version`、`index.js` 的 `PLUGIN_VERSION`；
- `CONTRACT.md`：§10 export 示例（`plugin.version` / `pluginVersion`）、§13.8 版本节点文案（`v0.1.2`）、
  §13.9 ping 示例的 `version`、§17 update-check 示例的 `current`；
- 两份根 README 的徽章与 CHANGELOG 行（`currently 0.1.2` / `当前 0.1.2`）；
- 测试硬字面量：`test/stage2.test.mjs` 的 export 断言 2 处、`test/client.test.mjs` 的 export fixture 2 处、
  update-check fixture 的 `current` 1 处、banner 渲染断言 `/0\.1\.2/` 1 处、`test/update.test.mjs` 的
  ping 版本断言 1 处。

### 二、白名单判断依据（一律未动）
- `CHANGELOG.md` 的 `[0.1.1]` / `[0.1.0]` 历史段、`NOTES.md` 历史叙述、`.dsh-graph/**`、
  `docs/prompt-variables.md`：历史记录。
- `test/update.test.mjs`：115 行 `currentVersion` 默认值、190–195 的 `compareSemver` / `isNewerVersion`、
  217 行回显断言、231 行的 tag 列表，**全部保留**。理由：它们是「注入的被检查版本 / semver 比较数据」，
  不是本包版本；且 231 行的 `'v0.1.1'` 依赖 115 的默认值才构成「**同版本** ⇒ 无更新」这条覆盖，
  改 115 会连带把它降级为「更旧」（与 `0.1.0` / `v0.0.9` 已有的覆盖重复）⇒ 属削弱断言，
  按「两可即保留」处理。
- `test/install.test.mjs`：`writeProfile({ 'dsh-prompt-setting': '0.1.1' })`、`tag_name: '0.1.1'`、
  `resolveInstallPolicy({ field: '0.1.1' })`、`isAlreadyInstalledOn('0.1.1', …)` 都是
  「模拟 profile 已装 spec / 旧 release」的夹具，保留。

### 三、过时表述修正（资产已补：`dsh-prompt-setting-0.1.1.tgz` = 391186 B，实测 200/404）
- `core/install.js:116`：「the 0.1.1 release has zero assets」→「a release published without an asset」；
- `core/install.js` `classifyInstallFailure` 的 asset-missing 段：「(0.1.1 had zero assets)」→
  「a release published without an asset（本特性从 release 资产安装，早于它的 release 未附资产）」；
- `index.js` `UPDATE_ASSET_PROBE_TIMEOUT_MS` 注释：「an asset-less release (0.1.1 has none)」→
  「a release published without an asset」；
- `test/install.test.mjs` 两处注释同样中性化（**只改叙述，未动任何 `0.1.1` 字面量、夹具与断言**）：
  原「The asset-less release: the expected outcome for 0.1.1.」与
  「The measured state of the published 0.1.1 release: zero assets.」；
- 复查中一并修掉的同类注释：`index.js` 的 `probeReleaseAsset` 与 `runInstall` 原有「the state every release
  published before this feature existed is in」从句——0.1.1 补资产后该全称判断同样不成立 ⇒ 已删去从句，
  只留「the release carries no such asset」。
- 已核对确为**中性、无需改**：`CONTRACT.md` §18.7 分类表（「a release with no asset — e.g. a release
  published before this feature」）、`client.js`（「when the release simply has no asset yet」）。

### 四、原两可项（负责人 2026-10-04 裁定后已处理）
- `core/install.js` `describeInstallFailure` 的 `asset-missing` 用户文案原为「Releases published before
  this feature existed carry no assets; the next release will」：负责人裁定**必修**——0.1.1 已补资产，
  该历史解释对它、也对未来「漏传资产的 release」都不成立，会把用户引向错误成因。已改为**中性、可操作、
  不假设历史**的中英双语表述（「check the release page for its assets, or try again later /
  这个版本没有可下载的安装包（`dsh-prompt-setting-<version>.tgz` 未随 release 提供）；请到 release 页面
  查看，或稍后重试」），`manual` 指引与 `retryable: true` 语义不变；`test/install.test.mjs` 相应加了
  「含可操作与重试指引 + 含中文 + **不含**旧历史解释」的断言（把旧句退回即红，见本节末对照）。
- `CHANGELOG.md` `[0.1.0]` 段 Notes 的「清单当前版本见上方的 `0.1.1` 条目 / the manifest now carries
  `0.1.1`」已随本次同步过时：负责人裁定**只改指向、不动历史事实** ⇒ 已改为指向 `0.1.2` 条目。
- `NOTES.md` §107 的「`0.1.1` 无资产」叙述按「历史留档」保留（当时的实测事实，白名单点名 NOTES 历史不改）。

### 五、`npm pack` 复核（`--cache` 指向工作区内，临时目录已清理）
- 产物 `dsh-prompt-setting-0.1.2.tgz`，**488186 B**，23 个条目；
- `test/` 命中 **0**；`core/install.js` **在包内**；`test/install.test.mjs` **不在包内**；
- 包内 `package.json` 的 `version` 与 `index.js` 的 `PLUGIN_VERSION` 均已是 `0.1.2`。

### 六、验收
- `cd packages/dsh-prompt-setting && node --test`：**579 pass / 0 fail**（与 0.1.1 基线 579 一致，无断言削弱）；
- 全仓 `0.1.1` 残留清单：仅白名单/夹具（见二），其余全部同步为 `0.1.2`。

### 七、收尾对照（负责人 2026-10-04 裁决的两项）
- **改坏就红**：把 `asset-missing` 文案退回旧句（「Releases published before this feature existed carry no
  assets…」）后，`node --test --test-name-pattern="failures are classified into the categories"` ⇒
  **17 tests / 1 fail**（`AssertionError: the sentence names the actionable route`）；还原新文案后全量
  **579 pass / 0 fail**（对比基线 579，无新增/削弱）。
- `CHANGELOG.md` `[0.1.0]` 段 Notes 的指向已由 `0.1.1` 改为 `0.1.2`（只改指向，历史事实与历史段内容未动）。

## 109. 时间戳按读者时区渲染：「快照生成时间」、版本历史的 `at` 与导出文件名（Revision 18，2026-10-05，基线 `1ce4444` 工作区）

### 一、问题（负责人 2026-10-05 提出，分两条指令）
- 宿主存与答的一律是 **UTC ISO 8601**（`new Date().toISOString()`）：`snapshot.generatedAt`（`index.js:2410`）、
  历史记录 `at`（`index.js` 五处写点：2856 / 2931 / 2975 / 3039 / 导入 2187）、`exportedAt`、`checkedAt`、
  安装的 `startedAt` / `finishedAt`；
- 客户端此前**原样回显**：`stampOf()` 只做 `T`→空格、去毫秒（保留 `Z`），`generatedAt` 连毫秒一起显示；
- 后果：UTC+8 的读者看到的时间比本地少 8 小时，而唯一的时区线索是末尾那个 `Z`——页面把「换算」与
  「Z 要不要紧」两件事都推给了读者。
- **第二条指令（同日补充）**：**导出文件名**也是时间戳（`exportFileName(document.exportedAt)`），用户存到
  磁盘的那个文件同样比本地少 8 小时 —— 页面上的时间全改了、留下的产物却仍是 UTC，正是最容易被忽略的一处。

### 二、改法（只动显示，两处消费点）
- `client.js` 新增 `localStampFormatter()`：惰性一次构建并缓存 `Intl.DateTimeFormat`，`timeZoneName` 按
  `shortOffset` → `short` → 无标签**三级降级**，任一构造失败都不抛；另留 `rawStamp()`（旧的 T/毫秒整理）
  作回退。`stampOf()` 改为在**浏览器自身时区**渲染 `YYYY-MM-DD HH:mm:ss GMT±h[:mm]`——例：
  `2024-01-02T10:00:00.000Z` ⇒ 东八区 `2024-01-02 18:00:00 GMT+8`。
- **形状固定、只有时区变**：骨架用 `formatToParts` 自行拼装，不跟随 locale（不做 12 小时制、不重排字段），
  因为逐读者不同的是时区、也只有时区；两人对照时读到的仍是同一骨架。
- **原始 UTC 串不丢**：两处消费点都把存储串挂到节点 `title`（`data-region="status-detail"` 的
  「快照生成时间」、`data-history-row` 的时间节点），与宿主日志核对仍是一次悬停。
- **降级而不抛**：解析不出的值走 `rawStamp()` 原样回显；无 `Intl`（或无 `timeZoneName`）回退到 UTC 串；
  非字符串 / 空串渲染为空——与替换前接受的输入集一致。
- **导出文件名（第二条指令）**：抽出 `localStampParts(at)`（`{date, time, zone}` 或 `null`）作为**唯一**解析路径，
  `stampOf()` 与 `exportFileName()` 共用 ⇒ 同一时刻在两处的时区不可能各说各话；文件名形如
  `dsh-prompt-setting-2026-10-05-21-30-00.json`（本地时区、定宽字段可字典序排序、`:` 折成 `-` 因 Windows 非法、
  **不带时区标签**——文件名不是解释时钟的地方，且 `+` 在文件名里本身可疑）。
  回退仍保留 Revision 18 之前的 UTC 拼写，使无 `Intl` 的引擎仍能命名文件而不是退化成 `export`。

### 三、明确未动（本轮范围之外）
- 任何线上字段、路由、落盘内容：宿主仍答 UTC ISO，历史文件仍是原字节；
- `?before=` 上界与排序（`seq` 降序 / `at < before`）继续用**存储串** ⇒ 读者机器的 `TZ` 不可能重排或隐藏
  任何一条记录；
- 导出**文档内容**（响应里的 `exportedAt` 字段本身）仍是 UTC ISO：本地化只发生在**命名**上，导入/校验读到的
  仍是标准形态；
- 时间戳的另一个用处（`clientBuild.mtime`、`checkedAt`、安装 `startedAt`/`finishedAt`）页面本就不展示，
  本轮未动。

### 四、测试与实测证据（包目录 `packages/dsh-prompt-setting/` 下执行）
- `test/client.test.mjs`：两处显示断言（「原样 ISO」）改为用本地 `Date` getter + `getTimezoneOffset`
  **独立推导**的期望值 `localStampOf()`——与实现走 `Intl` 是两条不同代码路径，故是断言而非镜像；并各加两条
  配套断言：原 UTC 串**不再**出现在可见文本、且仍以 `title` 形式可达（每处恰好 1 个节点）。
- 文件名侧三处断言同样改为独立推导的 `localFileNameOf()`：下载名（原 `assert.match` 正则 → `assert.equal`）、
  `data-export-name` 标记与 `downloadDone` 文案、英文横扫表项（提炼为共享常量 `EN_SWEEP_EXPORT_NAME`，
  避免同一期望值抄三遍）。
- 新增一条**降级用例**（`makePage({ withoutIntl: true })` 在 vm 沙箱里把 `Intl` 置 `undefined`）：显示串回退为
  存储的 UTC 形态（`2024-01-01 00:00:00Z`，既非空白、也非逐字 ISO），导出文件名回退为 Revision 18 之前的
  UTC 拼写而不是 `export.json` ⇒ 「无 `Intl` 降级」由代码审查升为**已验**。
- 跨时区实跑（`TZ=` 注入，四条用例：两条显示 + 导出下载 + 英文横扫）：`UTC` / `America/New_York` /
  `Asia/Kolkata` / `Pacific/Kiritimati` 四组均 **4 pass / 0 fail**（覆盖零偏移、负偏移、半小时偏移、+14）。
- 全量：`node --test` ⇒ **580 pass / 0 fail**（基线 579 + 本轮新增的降级用例 1 条；无断言削弱、无套件跳过）。
- **改坏就红（对照跑过，一次破坏覆盖三处）**：在 `localStampParts()` 开头早退 `return null`（= 显示与文件名
  同时退回 UTC 回显），`node --test --test-name-pattern="carries the full status|history panel renders records|exporting downloads|english render sweep"`
  ⇒ **0 pass / 4 fail**（`the generation timestamp…`、`the record timestamp…`、`the download is named…` 各一条
  + 英文横扫一条）；**在 `Asia/Shanghai` 与 `UTC` 两种时区下都是 4 红** ⇒ 断言靠在「本地化 vs UTC 原样」的
  形态差上，不依赖跑测机器恰好不在 UTC。还原后四组 TZ 复跑各 **4 pass / 0 fail**。

### 五、真机验收（2026-10-05，负责人目视，web GUI @ 127.0.0.1:3080）
- **三项全部 OK**：① 导出文件名；②「快照生成时间」；③ 版本历史各行时间。⇒ 本轮**没有**遗留的真机未验证项
  （原先「拿不到 token URL、未起无头 Chrome/CDP」的缺口由负责人目视补齐，见下条环境事实）。
- 宿主进程 `pid 12871`（13:51 启动、加载 0.1.2 代码）已退出，现为 `pid 35408` 启动于 `2026-10-05 15:59:41`，
  `lsof` 确认监听 `127.0.0.1:3080` —— 该时刻**晚于** `4d10d5f` / `6bffafc` 两个提交 ⇒ 页面跑的就是本分支代码。
- 生效路径：`web` profile 的 `node_modules/dsh-prompt-setting` 是**符号链接**指向本工作区，客户端半随
  `dsh-client-hmr` 的 stat 轮询热替换生效（刷新设置页即可，无需重启）；`desktop` profile 是 `0.1.2` 的
  **安装副本**，**不含**本版改动。

### 六、契约与文档
- `CONTRACT.md`：新增 **Revision 18** 段（三条落点：快照时间、历史行、**导出文件名**；含三级降级、`title`
  保留、文件名不带时区标签的理由、`before` 与排序不受影响）；§13.3 历史行 + 文件名、§13.4 `status-detail`
  各补一句指向；
- `client.js` 注释引用 Revision 18（`localStampParts` / `stampOf` / 两个消费点 / `exportFileName`）；
- `CHANGELOG.md`：新增 `[Unreleased]` 段（Changed），由 g-035 定稿为 `[0.1.3]`。

## 110. 版本号 `0.1.2` → `0.1.3`：同步点与白名单依据（g-035，2026-10-05，基线 `4d10d5f` 工作区）

### 一、同步的「本包当前发布版本」（15 处）
- `package.json` 的 `version`、`index.js` 的 `PLUGIN_VERSION`；
- `CONTRACT.md`：§10 export 示例 2 处（`plugin.version` / `pluginVersion`）、§13.8 版本节点文案（`v0.1.3`）、
  §13.9 ping 示例的 `version`、§17 update-check 示例的 `current`；
- 两份根 README：徽章各 1 处 + CHANGELOG 行表述各 1 处（`currently 0.1.3` / `当前 0.1.3`）；
- 测试硬字面量：`test/stage2.test.mjs` export 断言 2 处、`test/client.test.mjs` export fixture 2 处 +
  update-check fixture 的 `current` 1 处 + banner 渲染断言 `/0\.1\.3/` 1 处、`test/update.test.mjs` ping 断言 1 处。

### 二、白名单判断依据（一律未动）
- `CHANGELOG.md` 的 `[0.1.2]` 及更早历史段、`NOTES.md` 历史叙述、`.dsh-graph/**`、`docs/prompt-variables.md`：历史记录；
- `core/update.js:138/283`、`core/install.js:128`、`CONTRACT.md:3187/3328`：`v0.1.2` / `0.1.2` 在这里是
  **tag 形态与 canonicalize 的语法举例**（`v0.1.2` → `0.1.2`），不是「本包当前版本」；
- `core/install.js:172` 的「announce `0.1.3` and install `0.1.2`」：**故意让两个版本号不同**才说明
  「宣布的版本与安装的版本必须同源」；改成同一个数反而失去示例意义 ⇒ 保留；
- `test/update.test.mjs:174/175/190/191`：`parseSemver` / `compareSemver` / `isNewerVersion` 的
  **semver 比较数据**（`v0.1.2 > 0.1.1`），与「本包当前版本」无关；
- `test/update.test.mjs:115` 的 `currentVersion` 默认值 `0.1.1`：注入的被检查版本（g-033 已裁定保留）。

### 三、CHANGELOG 定稿
`[Unreleased]` 归入 `## [0.1.3] - 2026-10-05`（中英对照），并把条目中「导出文件名本轮未改」的表述更新为
「导出文件名同样按读者时区命名」（g-034 的第二条指令落地后，旧表述已过时）。`[0.1.2]` 及更早段一字未动。

### 四、验收
- `cd packages/dsh-prompt-setting && node --test`：**580 pass / 0 fail**（与 g-034 后基线 580 一致，无断言削弱）；
- `npm pack` ⇒ **`dsh-prompt-setting-0.1.3.tgz`**：**23 文件**、**497130 B**、`test/` 命中 **0**、
  `core/install.js` 在包内、`test/install.test.mjs` 不在包内；包内 `package.json.version` 与
  `index.js` 的 `PLUGIN_VERSION` 均为 `0.1.3`，包内 `client.js` 含 Revision 18 的 `localStampParts`；
- 全仓 `0.1.2` 残留清单：仅上述白名单（见二），无其它位置把 `0.1.2` 当作当前版本；
- `README.md` / `README_zh.md` 的 `npm pack` 文件数与体积表述：本轮未在 README 正文写具体字节数
  （历史值只在 NOTES 与 CHANGELOG 留档）⇒ 无需同步。
- **真机已验（2026-10-05，负责人目视）**：宿主 `pid 35408` 于 `15:59:41` 重启（晚于提交 `6bffafc`）后加载
  `PLUGIN_VERSION = '0.1.3'`，设置页标题旁版本号显示 OK ⇒「宿主半改动需重启才生效」这条既有事实本次照常兑现
  （旧 `pid 12871` 是 13:51 启动、跑 0.1.2 代码的宿主）。

## 111. 版本号 `0.1.3` → `0.1.4`：同步点与白名单依据（g-037，2026-10-06，基线 `73c3ed2` 工作区）

### 一、同步的「本包当前发布版本」（18 处 / 9 文件）
- `package.json` 的 `version`、`index.js` 的 `PLUGIN_VERSION`；
- `CONTRACT.md` 5 处：§10 export 示例 2 处（`plugin.version` / `pluginVersion`）、§13.8 版本节点文案（`v0.1.4`）、
  §13.9 ping 示例的 `version`、§17 update-check 示例的 `current`；
- 两份根 README 4 处：徽章各 1 处 + CHANGELOG 行表述各 1 处（`currently 0.1.4` / `当前 0.1.4`）；
- 测试硬字面量 7 处：`test/stage2.test.mjs` export 断言 2 处、`test/client.test.mjs` update-check fixture 的
  `current` 1 处 + export fixture 2 处 + banner 渲染断言 `/0\.1\.4/` 1 处、`test/update.test.mjs` ping 断言 1 处。
- **升版盲点（下次务必照做）**：banner 渲染断言在源码里是**转义正则**（`/0\.1\.3/`），普通 `grep '0.1.3'`
  命中不到（§110 的清单记了它，但机械 grep 会漏）。本轮首次全量测试正是漏改这一处 ⇒ 579 pass / **1 fail**；
  升版扫描必须同时跑 `grep -rnF '0\.1\.'`，或直接跑全量测试兜底。

### 二、白名单判断依据（一律未动）
- `CHANGELOG.md` 的 `[0.1.3]` 及更早历史段、`NOTES.md` 历史叙述（含 §110 的 `0.1.3` 记录）、`.dsh-graph/**`、
  `docs/prompt-variables.md`：历史记录；
- `core/install.js:171` 的「announce `0.1.3` and install `0.1.2`」：**故意让两个版本号不同**才说明
  「宣布的版本与安装的版本必须同源」；改成同一个数反而失去示例意义 ⇒ 保留；
- `core/update.js` / `core/install.js:128` / `CONTRACT.md` 的 tag 形态举例（`v0.1.2`）、`test/update.test.mjs`
  的 semver 比较数据与 `currentVersion` 默认值 `0.1.1`：与「本包当前版本」无关（§110 已裁定）。

### 三、CHANGELOG 定稿
新增 `## [0.1.4] - 2026-10-06`（中英对照）。本段**不含用户可感知的行为变更**：本版功能改动 g-036（重启提示
按启动形态分区）截稿时仍在 `collecting`、尚未落地，故条目只记版本号同步，并声明运行时行为与 `0.1.3` 相同。
`[0.1.3]` 及更早段一字未动。

### 四、验收
- `cd packages/dsh-prompt-setting && node --test`：**580 pass / 0 fail / skipped 0**（与 0.1.3 基线 580 一致，
  无断言削弱）；
- 负向对照（天然红证据）：漏改 banner 断言时全量 **579 pass / 1 fail**（`client.test.mjs:6571` 期望
  `/0\.1\.3/`、实际渲染 `0.1.4`）⇒ 版本断言确实钉住「当前版本」，非空转；
- `npm pack` ⇒ **`dsh-prompt-setting-0.1.4.tgz`**：**23 文件**、`test/` 命中 **0**、`core/install.js` 在包内、
  `test/install.test.mjs` 不在包内；包内 `package.json.version` 与 `index.js` 的 `PLUGIN_VERSION` 均为
  `0.1.4`；`prepare` 自检 **19 项通过**；体积 **≈499 KB**（**不要记精确字节数**：`NOTES.md` 在 `files`
  白名单内，本节每修一次字，包体就跟着变——首测 498280 B（本节写入前）⇒ 本节写入后 499026 B）。
- 全仓 `0.1.3` 残留：仅上述白名单（见二），无其它位置把 `0.1.3` 当作当前版本。

## 112. 更新后的重启提示按启动形态分区（g-036，2026-10-06，基线 `67eed2f`）

### 一、形态判据：官方 `profileContext.name`，且只认它
- 新增 `core/launch-kind.js`（纯函数、无 IO、不 import DSH、不读 `process.env`），`launchKindOf(ctx)` 用
  **可选** `ctx.get('profileContext')` 读取——**不进 `inject`**（`inject` 仍是
  `['webServer','connection','systemPrompt']`，`test/launch-kind.test.mjs` 明确断言这一点），服务缺失/抛错
  都只是 `'unknown'` 这个值，绝不让整包加载失败。
- 三态口径：`name === 'desktop'` ⇒ `'desktop'`；**其它非空字符串**（`web`/`tui`/…）⇒ `'cli'`；缺失、非字符串、
  空白串、服务不可读、getter/查找抛错 ⇒ `'unknown'`。**`'unknown'` 绝不折叠成 `'cli'`** —— 桌面端用户看到
  「重启 dsh web」正是本目标要消灭的缺陷。
- 不用环境标记：`ELECTRON_RUN_AS_NODE` 对任何 Electron Node 宿主都真（无区分力），`DSH_CLIENT_VERSION` 是
  用户可 export 的变量。两者都只能把诚实的 `'unknown'` 变成猜测，所以一个都不做判据（主管卡片已把二者降为
  佐证）。
- 官方同款写法与无假阳依据：`@deepseek-ai/dsh-web-app/cordis.patch.yml` 用
  `ctx.get('profileContext')?.name !== 'desktop'`；`@deepseek-ai/dsh/lib/bin.js` 的 `rejectElectronProfile()`
  对 `profile==='desktop'` 直接报错 ⇒ 命令行宿主无法伪称桌面端。

### 二、下发点：ping + `update-apply` 三类响应（不动 `core/install.js`）
- ping（`index.js` 组装处）与 POST 发起（含 `reused` / `alreadyInstalled` / `publicRefusal` 三种出口）、
  GET 查询（含 `status:null` 与未知 id）、POST cancel（`cancelling` 与两种 `not-running`）全部附
  `launchKind`；`publicInstallStatus()`（`core/install.js:924` 起）**一字未动**，状态机语义与既有字段不变。
- 字段只在响应组装处读取，请求体/查询串无法影响它（契约 §18.8 已写明）。

### 三、文案分区与 `unknown` 兜底的选择理由
- 采用**「保留基键作兜底 + 新增形态专用键」**（而非把每键改成三键并删原键）：基键仍是老宿主与不可判定形态
  的落点，客户端映射表 `UPDATE_APPLY_COPY_KEYS` 是**显式表**，不在渲染处拼键名；缺键回落到
  `updateApplyUnknown`，所以任何情况下都不会渲染出 `undefined`。
- 分区键（zh/en 各 12 个）：`updateApplyRestartNote`（确认框）、`updateApplyDone`（完成态）、
  `updateApplyAlready`（同版本已装）、`updateApplyUnknown`（状态不可查；取消失败与缺版本的兜底也用它）。
- **兜底键不含 `dsh web`**：判据 4 把「`unknown`」与「字段缺失（老宿主）」归为同一档 ⇒ 兜底文案是**桌面端
  用户也会读到**的那一句，写成「请手动重启 DSH」两种形态都执行得通。代价是判据 5 的「老宿主下与原行为
  等价」只能按**渲染路径与可执行性等价**理解（同渲染点、同非空文案、无报错无空白），而**不是逐字相同**；
  这是有意选择：老宿主背后的桌面端用户正是最不能被指向终端的读者。渲染结果等价性由
  `test/client.test.mjs` 的「an old host without launchKind renders the shape-neutral copy」用例钉住
  （省略字段与 ping 失败两条路径文案逐字相同）。
- 桌面端文案承诺「退出并重新打开 DeepSeek Harness」，**不承诺 App 内有重启按钮**：正式版没有该入口
  （`app.relaunch` 只用于崩溃恢复），macOS 关窗不退出 ⇒ 必须 Cmd+Q 完全退出再重开。cli 文案含
  「重新运行 `dsh web`」（en：`restart dsh web`），桌面端组经测试断言**不含** `dsh web`。
- 客户端另在根容器发布 `data-launch-kind="cli|desktop|unknown"`，真机核验读一个属性即可，不必匹配句子。
- `CONTRACT.md:2582`（§15 里「running `dsh web` must be restarted…」）与 `README` 的开发段落属**另一个
  语境**（宿主进程级事实，非「更新后提示」），本轮未改，仅把 README 维护者段的口径扩成「重启宿主（两种
  形态各怎么做）」。

### 四、测试口径
- 新增 `test/launch-kind.test.mjs`：纯函数穷举（含 `Symbol`、getter 抛错、`ctx.get` 抛错、`''`/空白、大小写），
  并断言 `inject` 不含 `profileContext`。
- 宿主：`test/host.test.mjs` ping 断言 `launchKind` 三态；`test/route.test.mjs` 的 ping 键集合全等断言补
  `launchKind`；`test/install.test.mjs` 新增 `mountHost({profileName})` 并在 POST/GET/cancel/already-installed
  与「每个 profile 名字对应哪个形态」逐项断言（未知 profile ⇒ `unknown`）。
- 客户端：新增两条渲染用例（三形态的确认框与完成态文案 + 老宿主/失败 ping 回退等价），并把既有
  「`/手动重启 dsh web/`」断言改为形态化断言（cli fixture 断言 `/重新运行 dsh web/`、「already installed」
  这条真桌面用例改用 `desktop` fixture 并断言 `/退出并重新打开 DeepSeek Harness/` + **`doesNotMatch(/dsh web/)`**）；
  文案表测试新增「每个 family 三键齐备」「cli 组含 `dsh web`」「desktop 组与兜底键都不含 `dsh web`」及 en 的
  `automatic restart` 扫描 —— 原有「不承诺自动重启」断言一条未删、未放宽。
- `test/client.test.mjs` 的 ping fixture 需要 `payload.ok === true` 才会被 `requestJson` 视为成功；只写
  `{ launchKind: … }` 会被当成 ping 失败 ⇒ 三态用例恒走兜底（本轮踩过，已改成
  `{ payload: { ok: true, launchKind: … } }` 或 `pingResponse(..., launchKind)`）。

### 五、负向对照与验收
- 负向对照①：临时把 `launchKindOfName` 的返回值改为恒 `'cli'` ⇒ `test/launch-kind.test.mjs` **7 tests / 4 pass /
 3 fail**（三条形态判定断言转红）；还原后该套件 7/7 全绿。
- 负向对照②：临时把客户端 `normalizeLaunchKind` 改为恒 `'unknown'` ⇒ `test/client.test.mjs` **148 tests /
  143 pass / 5 fail**（三形态新用例与三条 cli 断言转红）；还原后 148/148 全绿。
- 基线对照：中途未同步 `test/route.test.mjs` 的 ping 键集合全等断言时，全量为 **590 pass / 1 fail**；补上
  `launchKind` 后 **591 pass / 0 fail**（与「改文案/加字段必须同步全等断言」的既有纪律一致）。
- 最终：`cd packages/dsh-prompt-setting && node --test` ⇒ **591 pass / 0 fail / skipped 0 / exit 0**（基线
  `67eed2f` 的 580 加上本轮新增 11 条：launch-kind 7 + client 2 + host 1 + install 1）。
- 真机项（判据 10）：本机是命令行 `dsh web`（`~/.dsh/profiles/web`，宿主 PID 35408 于本轮**未重启**）⇒ 重启后
  `GET /prompt-setting/ping` 应回 `launchKind: "cli"`、页面根容器 `data-launch-kind="cli"`、完成态文案含
  「重新运行 dsh web」。**本轮未重启宿主，故真机目视为待验证项**（第三方插件读真 `profileContext` 的返回值
  同样只在重启后才能看到；裸 `curl /prompt-setting/ping` 只会得到 401 信任围栏）。

## 113. 「历史与备份」拆成「版本历史」+「备份与恢复」，历史作用域与查看范围解耦，列表分页 + 定高内滚（g-038，2026-10-08，基线 `4e1bef3` 工作区）

### 一、契约变更（Revision 19；`CONTRACT.md` §8 / §9 / §13.0 / §13.3 / §13.3a / §13.7）
- **tab 5 个**：`MAIN_TABS = ['mine','overview','history','backup','advanced']`，顺序固定、默认仍 `mine`；
  导出/导入整体迁入 `backup`（`data-region="backup-tab"` 内只有 `transfer`），`history` 内不再有任何导出/导入节点。
- **history 的 scope 一拆为二**：`?session=` = **显式过滤**（未传/空 ⇒ 不过滤，user 层因此是「该层全部记录」）；
  新增 `?workspace=` = **只定位不过滤**（一个能解析出工作区的 session id），响应新增 `scopeSession`。
  `?diff=` 用同一套 `readScopeOf`（`index.js`），所以列表与对比永远读同一个文件。
- **分页**：新增 `?offset=`（`resolvePageOffset`：缺失/空/负/非数 ⇒ `0`；越界 ⇒ 钳到最后一页起始），
  响应新增 `offset` / `pageCount` / `hasMore`。`queryHistory` 变成 `(filter → 排序 → offset/limit 窗口)`，
  返回 `{records,total,offset,pageCount,hasMore}`；`total` 永远是匹配数、页数是 `ceil(total/limit)`、
  `limit=0` 是「只要计数」⇒ `pageCount=0`/`hasMore=false`。
- 兼容性：`layer`/`name`/`before`/`limit`、`.jsonl` 格式、保留上限、坏行跳过语义、写入响应体全部未动。

### 二、为什么新增 `?workspace=`（与推荐方案的一处偏差及理由）
- 推荐方案是「`?session=` 缺省不过滤、显式时过滤」，但**工作区层必须有一个 id 才能定位 `history.jsonl`**
  （根目录只由宿主 `workspaceRegistry` 从 session 反查，§4.2 明令「客户端从不提供路径」）。若拿 `?session=`
  既定位又过滤，同一个工作区里**别的会话写下的记录会被隐藏**（实测：一个工作区两个会话 ⇒ 只看到一半历史）。
- 因此新增**只用于定位**的 `?workspace=<sessionId>`：工作区维度选择器发它，列表拿到的是该工作区**全部**记录；
  `?session=` 的过滤能力原样保留（`stage2.test.mjs` 有用例）。两个参数都是 session id，都不是路径。
- 被否方案：① 客户端传工作区 root —— 违反 §4.2；② 让 `session` 只定位不过滤 —— 与 brief「显式 session 过滤
  能力保留」冲突，且会让既有 `?layer=workspace&session=…` 调用语义变化；③ 选择器只给「会话」维度 ——
  与负责人裁决的「工作区维度」不符。降级路径（profile 无 useWorkspaces）仍回落为会话列表并显式标注
  `data-warning="history-scope-degraded"`。

### 三、客户端改动
- `renderHistoryTab` 只渲染历史面板；新增 `renderBackupTab` 承载 `renderTransferPanel`；tab 面板分派加 `backup` 分支。
- **历史自己的作用域**：`historyScope`（`null` = 跟随当前会话）+ `historyScopeOptionsOf(wsSeat, seat)`
  （工作区维度，值为该工作区的一个成员 session；无工作区列表时降级为会话目录）。`historyScopeArg` 只在
  workspace 层进入请求，所以 user 层的日志不因作用域移动而重新请求。页面用 `data-role="history-scope-note"`
  明说当前作用域（global / workspace+sid / no-session）。
- **分页**：state 只有 `historyOffset`；`historyPagerInfo(data)` 从**响应**读 `pageLimit/offset/pageCount/hasMore`，
  并把越界 offset 钳进真实页数（标签不会出现「第 6 / 3 页」）。首页禁用「上一页」、末页禁用「下一页」。
  **客户端不再有页大小字面量**：首次请求不带 `limit`，之后按响应 `pageLimit` 步进（旧 `HISTORY_PAGE = 20` 已删）。
- **定高内滚 + 左右两栏**：`HISTORY_BOX_HEIGHT = 320`；左列 `data-region="history-list"`、右列
  `data-region="history-detail-box"` 各自 `height/maxHeight` + `overflowY: auto`，窄宽度回落为上下两段。
  右列按裁决只**预留容器与数据骨架**（`data-history-detail` + `data-note="history-detail-pending"`），
  既有的 `history-diff` 对比面板放进右列；**本目标不实现预览/回滚**（g-039）。
- 文案：zh/en 各新增 12 键（含 `tabBackup`、`histScope*`、`histPager` 等），两表白名单仍逐键相等。

### 四、测试口径与证据
- 新增/改写用例：`history.test.mjs`（`resolvePageOffset` 14 断言 + `queryHistory` 分页/钳制/`limit=0`/过滤后分页）、
  `stage2.test.mjs`（无 session ⇒ 全层 / 显式 session 仍过滤 / `?offset=` 三页 + 非法与越界钳制 + 默认 50 /
  `?workspace=` 定位不过滤 + `?diff=` 同 scope）、`client.test.mjs`（5 tab 顺序与单面板、导出导入正负向归属、
  作用域与查看范围解耦、分页边界与末页禁用、越界钳制、定高滚动盒、EN 扫描新增 history/backup 两条用例与必需标记）。
- **负向对照（逐条都真的转红，随后还原）**：① 宿主把 `workspace=` 也当过滤 ⇒
  `stage2: a workspace log is located by ?workspace=…` 1 fail；② 客户端历史请求回退到 `layerQuery(layer, sessionArg)`
  ⇒ 客户端 2 fail（作用域定位、查看范围解耦）；③ 客户端硬编码 `pageSize = 20` ⇒ 客户端 2 fail（分页边界、越界钳制）；
  ④ 把 `renderTransferPanel` 放回历史 tab ⇒ 客户端 2 fail（tab 切换、导出导入归属）。
- 基线对照：改动前 `591 pass / 0 fail`（23.7s）；完成后 `601 pass / 0 fail`（新增 10 条）。
  `node --check index.js && node --check client.js` 通过（本仓库无 tsconfig，不跑 tsc）。

### 五、未验证项（诚实清单）
- **真机目视未做**：左右两栏的实际换行宽度、320px 盒子的观感、内部滚动手感都只在测试沙箱里按 DOM/样式断言
  （`overflowY`、`height`、`maxHeight`、只渲染当前页），没有真浏览器截图；需要复核时由负责人打开设置页确认。
- 宿主**未重启**（纯插件代码 + 路由参数，无需重启；`dsh web` 进程仍跑旧代码，`?workspace=` 要到下次加载新版
  `index.js` 才生效）。
- g-039（右列预览/回滚）与 g-040 未开工：右列目前只有占位说明 + 既有对比面板。

## 114. g-038 二轮返工：历史作用域改「一行摘要 + 更改展开」，换文件即复位对比选择（2026-10-08，基线 `d4d2052` 工作区）

### 一、反馈 1：作用域不能平铺成 tab（设计改版）
- 一轮把每个工作区渲染成一枚 tab 按钮（复用 `tabs()`），工作区一多就铺满好几行。二轮改为 **g-016 同款折叠**：
  `data-region="history-scope"` 上带 `data-scope-open="true|false"`，展开体（`data-region="history-scope-picker"`）
  **只在展开时渲染**，所以面板高度与工作区数量无关（收起态恒为一行摘要）。
- 摘要行 = `data-region="history-scope-summary"` + `data-role="history-scope-summary-label"`（当前作用域名）+
  `data-action="history-scope-toggle"` 开关；开关文案**复用** g-016 的 `scopeEdit`（更改）/ `scopeCollapse`（收起），
  `aria-expanded` / `data-expanded` 同步。无候选（`data-history-scope-options === "0"`）时摘要行落到
  `data-role="history-scope-empty"`（既有 `histScopeNone` 文案）且**不渲染开关**。
- 展开区 = 搜索框 `data-role="history-scope-search"` + **定高内滚**候选列表
  `data-history-scope-list="scroll"`（`HISTORY_SCOPE_LIST_HEIGHT = 200`，`height == maxHeight`，`overflowY:auto`；
  `data-history-scope-shown` = 过滤后条数）。候选是 `button[data-role="history-scope-option"]
  [data-history-scope-option=<session id>][data-selected=true|false]`；搜索无匹配渲染
  `data-role="history-scope-no-match"`。选中即收尾：应用 → 收起（picker 与搜索框消失）→ 清空搜索词。
- 新增 zh/en 各 2 键：`histScopeSearch`、`histScopeNoMatch`（其余全部复用既有键；两表键位仍逐键相等）。
- 「用户级 / 工作区级」那一行**保持 tab 不变**（只有两个值）。
- **一个既有测试的写法需要收紧**：`data-scope-open` 现在是两个节点共用的钩子（页面「查看范围」卡片 + 历史作用域），
  所以原来用 `markerOf(tree,'data-scope-open')` 的「页面选择器收起」断言改为精确到
  `oneBy(tree,'data-region','session')`；断言强度不变（仍是同一事实，只是不再假设「全页唯一」）。

### 二、反馈 2：切层/切作用域后对比选中态残留（缺陷）
- 根因：`diffSel` 装的是**某一份** `history.jsonl` 里的 `seq`。切层（user ↔ workspace）或切作用域 = 换文件，
  旧引用在新文件里没有意义，界面却仍高亮、右列仍显示旧结果 —— 状态与数据不同源。
- 修法：把复位收拢成一个 `resetHistoryView()`，`setHistoryLayer` 与 `setHistoryScope` 统一调用：
  `setHistoryOffset(0)` + `setDiffSel({ from: null, to: DIFF_CURRENT })` + `setDiff({ idle, data: null })`
  （右列 `data-history-detail="empty"`、`history-diff` 的 `data-diff-state="idle"`、无 `data-diff-sections`、
  占位说明回归）。**切层时 offset 也归零**（一轮只在切层分支写了 offset，二轮把两条路径彻底统一）。
- **翻页不复位**（负责人倾向 + 我的判断一致）：`historyPrev` / `historyNext` 在同一份文件内移动，选择与结果保留、
  也不重发请求。这一条差异已写进契约 §13.3，并由两条用例分别钉死（复位 vs 保留）。

### 三、测试与负向对照
- 新增 4 条客户端用例：① 摘要行/展开收起/搜索过滤/搜索空态/定高内滚/选中收起；② 无候选空态（摘要落
  `history-scope-empty`、无开关、无 picker、不发请求、workspace 层仍给 `no-session`）；③ 切层与切作用域两条
  复位路径（无记录行带选中、current 回默认 `to`、offset 归零、右列 empty、diff 回 idle、零新请求）；④ 翻页保留
  （`detail` 仍 `diff`、diff 请求数不变、翻回第 1 页选中仍在）。
- EN 扫描：history 用例补 `history-scope-empty` / `histScopeNone`，并新增一条「作用域折叠：摘要 + picker + 搜索 +
  无匹配」用例（marks 覆盖 `history-scope-summary` / `history-scope-picker` / `history-scope-search` /
  `history-scope-option` / `history-scope-no-match` / `history-scope-list=scroll` / `data-scope-open=true`），
  `EN_REQUIRED_MARKERS` 同步补 7 项。
- **负向对照（均真红后还原）**：① 去掉 `resetHistoryView` 里的 `setDiffSel` ⇒ 复位用例转红；② 去掉
  `setHistoryOffset(0)` ⇒ 复位用例 offset 断言转红；③ 忽略 `historyScopeOpen` 常驻渲染展开体 ⇒ 摘要/收起用例转红；
  ④ 让翻页也调用 `resetHistoryView` ⇒ 翻页保留用例转红（两条路径的差异被钉死）。
- 全量：`cd packages/dsh-prompt-setting && node --test` ⇒ **605 pass / 0 fail**（一轮 601 + 新增 4，无回归、无削弱）；
  `node --check index.js && node --check client.js` 通过。

### 四、未验证项
- 真机目视仍未做（收起态一行高度、200px 候选盒的滚动手感、两栏换行），只有 DOM/样式断言；宿主未重启（本轮
  纯客户端改动，路由/参数未动，契约 Revision 20 明记「client-half only」）。

## 115. 版本历史（二）：对比免滚动、记录预览、一键回滚到指定版本（g-039，2026-10-08，基线 `2b36456` 工作区）

### 一、需求与终态

三件事，一件写三处（宿主 / 核心 / 客户端）：① 选两条记录看对比**不必滚页面**；② 任一条记录**一键预览**
要点与内容；③ 任一记录**一键回滚**到该版本，带二次确认与不可撤销声明，且回滚本身可再回滚。
①是 g-038 两栏布局的验收核心，本轮不再重做布局，只保证新交互**不破坏**它：预览、对比、回滚确认三视图
全部落进右列那个既有的定高内滚盒 `data-region="history-detail-box"`，页面高度因此与历史条数无关。
`data-note="history-detail-pending"` 从「后续目标落地」改为**空闲提示**（元素与标记保留，既有断言不动）。

### 二、核心设计：snapshot 给结构，记录链给文本

契约 §8 的 `snapshot` 是 `{name, action, hash, bytes}` 列表，**不含文本**——它说明某个版本有哪些段、
什么动作、什么顺序，唯独不说内容。所以"按 snapshot 写回该层"单靠 snapshot 做不到，而凭空取用当前
配置的文本正是「静默写坏配置」的形态（当前值可能已被更晚的记录改过）。

落地算法（`core/history.js` 新增纯函数 `rollbackOverrides(records, current, seq)`）：

- **结构** = 目标记录自己的 `snapshot`（权威，含顺序与 action）；
- **文本** = 倒序回放：状态从**当前**层出发，按 `seq` 降序撤销每条更晚的记录。单段记录把该 name 恢复成
  它的 `before`（`before === null` ⇒ 该段当时不存在 ⇒ 删除）；整层记录用它的 `entries` 重建
  （`reset-layer` / `rollback` 是「清空后重建」，`legacy-clear` 是「加回」）。隐藏（`hide`）项按定义无文本，
  结构里 `action === 'hide'` 的项**不查回放**，直接产出 `{name, action: 'hide'}`；
- **对账**：回放后仍取不到文本的段（日志与文件不一致，例如手改过配置）⇒ 抛
  `history-rollback-unavailable`，**不猜文本**。多余项按 snapshot 语义删除（这正是"回到该版本"的含义），
  被替换掉的整层列表记进新记录的 `entries`，所以删掉的东西仍可再滚回来。

被否方案：① 只用 snapshot 重建、文本沿用当前值 —— 不满足"等于该历史版本"，且会静默写错；
② 反向逐条"重放快照"（不读 `before`/`after`）—— snapshot 无文本，重放得不到内容；
③ 用 diff 引擎反推文本 —— 间接、慢，且 diff 的语义是"比较"不是"恢复"。
保留的限制（写进契约 §19）：`append` 的 `order` 既不在 snapshot 也不在任何记录里，只有仍存在于当前
配置的同名项能保留它，其余情况丢弃——重建一个任何版本都没记过的位置就是猜。

### 三、宿主：`POST /prompt-setting/rollback`

- 入参 `{layer, session?, workspace?, seq}`；scope 与 §8/§9 **逐字同源**（`session` 过滤、`workspace` 只定位），
  body 优先、query 兜底；`workspace` 层仍须能解析出 root（`workspace-unresolved`）。
- **顺序即契约**：解析层 → 读当前配置（`writableConfig`，坏文件 `layer-not-writable` 409）→ 读日志 →
  重建（`rollbackOverrides`）→ `validateConfig` 校验 → **才写** → 追加记录。任何拒绝都发生在第一次写之前，
  所以失败路径**字节级不变**（`test/stage2.test.mjs` 每个失败路径都拿 SHA-256 卡）。
- 新增 action `rollback`（`HISTORY_ACTIONS` 追加在末尾；`LAYER_WIDE_ACTIONS` 同步追加，故 `name: null`）。
  记录带 `entries = resetEntries(回滚前的整层)`、`snapshot = 回滚后的层`、`note = "rollback to #N"`，
  因此回滚可被 diff、预览、**再回滚**。
- 错误码：`invalid-seq` / `history-not-found`(404) / `layer-not-writable`(409) / `history-snapshot-missing`(409) /
  `invalid-history-snapshot`(409) / `history-replay-unavailable`(409) / `history-rollback-unavailable`(409)。
  方法表 `[ROLLBACK_PATH, ['POST']]`，其余方法 405 + `allow: POST`。
- 兼容取舍：`snapshot` **缺失或为空**一律拒绝（`history-snapshot-missing`）。旧记录本就没有该字段；
  整层清空后的记录 snapshot 合法地为 `[]`——两种都描述不出可恢复的结构，而"回到空层"本来就有
  `?reset=true`（§12.1）这条会自我说明的路由。这是 brief 允许的「明确结构化拒绝」分支，选了它而不是
  用 `before`/`after` 猜结构。

### 四、客户端：预览零请求、回滚只提问

- 每行新增 `data-action="history-preview"` 与 `"history-rollback"`（都带 `data-history-id`）。
- **预览不发任何请求**：面板渲染的全部内容（要点、`before`/`after` 文本、整层 snapshot、note）本来就随
  `GET /history` 那一页一起到达，所以"预览零写请求"是**结构性**的而非承诺——测试断言预览路径后
  router 上非 GET 调用数为 0、且从不碰 `/rollback`。标记：`data-region="history-preview"`
  + `data-preview-state="ready"|"missing"`、`data-preview-field`（action/at/layer/name/origin/note）、
  `data-preview-text="before"|"after"`（`data-preview-bytes` 存字节数，正文是节点文本）、
  `data-preview-snapshot="<name>"` + `data-preview-snapshot-action`。
- **翻页不复位预览**（与 `diffSel` 同一约定，§13.3）：当前页不含该记录时渲染显式的
  `data-preview-state="missing"`，而不是空白面板；**切层/切作用域则复位**（`resetHistoryView` 里新增
  `setPreviewId(null)`）——否则会重犯 g-038 二轮修掉的「蓝框还在但指错对象」。
- **回滚按钮只提问**：走既有 `confirm-overlay`，`data-confirm-kind="rollback"`，正文点名版本，
  不可撤销声明复用 `data-role="confirm-irreversible"`（既有的 `resetIrreversible` 文案）。未点确认前
  零请求。确认后只发一次 `POST /rollback?layer=…[&workspace=…]`，body `{layer, seq}`。
- **成功后重新拉取而不是原地打补丁**：`resetHistoryView()` + `setReload(+1)` ⇒ offset 回 0、选择/对比/预览
  全部复位，历史列表、当前生效值、两个层视图都从宿主重读（下一次装配看到新值）。失败只出错误 notice，不复位。
- 新增 zh/en 各 14 键（`histAction.rollback`、`histPreview*`、`histRollback*`），两表键位仍逐键相等。

### 五、测试与负向对照

- `test/history.test.mjs`：新增 4 条（倒序回放的文本恢复 / hide 无需文本且 append 保留 order /
  整层清空的 entries 撤销 / 全部拒绝码），并更新契约快照断言。
- `test/stage2.test.mjs`：新增 3 条（成功回滚 = 层等于该版本 + 追加 rollback 记录 + 再回滚；
  六类失败逐个 SHA-256 卡字节不变；workspace 层经 `workspace=` 定位），405 与 fence 两个既有遍历
  各加 rollback 条目。
- `test/client.test.mjs`：新增 4 条（预览要点/文本/snapshot + **零写请求** + 同一详情盒内 + 两栏等高；
  翻页保留预览与 missing 态、切层复位；回滚二次确认 + 不可撤销 + 单次 POST + POST 之后重读日志/当前值；
  失败只出 notice 且视图原样保留）。
- **被改写的既有断言（逐条理由）**：`history.test.mjs` 里 `HISTORY_ACTIONS` 与 `LAYER_WIDE_ACTIONS` 的
  精确列表断言——它们是契约快照，Revision 21 追加了 `rollback`，故从 6 项更新为 7 项、从 2 项更新为 3 项，
  并**新增** rollback 的正反两向断言（不得带 name / 必须为 null）。除此之外没有删除或放宽任何断言；
  `data-note="history-detail-pending"` 的两处既有断言靠"保留标记、只改文案"原样通过。
- **负向对照（均真红后还原）**：① 把"文本不可恢复即拒绝"改成跳过 ⇒ history 单测与 stage2 各 1 条转红；
  ② 让 `history-not-found` 不拒绝而返回空层 ⇒ stage2 的 404/字节不变用例转红（证明"失败零副作用"不是空断言）。
- 全量：`cd packages/dsh-prompt-setting && node --test` ⇒ **616 pass / 0 fail**（基线 605 + 新增 11，
  无回归、无削弱）；`node --check index.js && node --check core/history.js && node --check client.js` 通过。

### 六、未验证项

- **真机目视未做**：窄屏两栏回落、预览面板在 320px 盒内的滚动手感、回滚确认弹窗的视觉层级，本轮只有
  DOM/样式断言（`overflowY`/`maxHeight`/同盒归属）。
- **宿主未重启**：本轮改了宿主路由与新 action，需要重启后才在真机生效；测试全部通过假 Host 驱动。
- **`order` 的有损恢复**（见二）：仅当同名项仍在当前配置中时保留，契约 §19 已明记，未做端到端真机验证。
- 未做并发写入（两个回滚同时到达）的真机验证；单进程内 `writeConfig` 是原子替换，但"读-改-写"之间没有锁，
  与既有 `PUT/DELETE` 的语义一致，不是本轮引入的新风险。

## 116. g-039 返工：回滚收窄为「只恢复保留段」，与写入面政策一致（Revision 22，2026-10-08，基线 `7645961` 工作区）

### 一、缺陷与原理

主管独立实测（真实场景：旧覆盖 `project:alpha` 后来被删除，再回滚到它还存在的版本）证实：上一轮的
**整层写回**会把**非保留段一并复活** —— `回滚到 #1 产出的 overrides = [{"name":"project:alpha",...}]`。
而 `PUT /overrides`、单名 `DELETE`、`POST /import` 对任何非保留段名一律 `403 write-locked`
（Revision 7 的写入面收窄，§4.1 / §15.7）。也就是说回滚成了**第 4 条写路径**：用户界面上既不能创建、
也不能删除的旧段覆盖，会因为一次回滚重新进入装配，改变下一轮会话的提示词。负责人裁决与写入面政策严格
一致，不做例外。

### 二、收窄后的语义（本轮的实现）

`rollbackOverrides(records, current, seq, sectionName)` 的返回值不再是"重建出来的整层"，而是
**当前层原样 + 恰好一个条目被调整**：

- 目标版本的 `snapshot` **含**保留段 ⇒ 该条目文本恢复为那一版的文本；
- 目标版本的 `snapshot` **不含**保留段 ⇒ 从当前配置中**删除该条目**（回到「未配置」）；
- **其余条目一律按引用原样透传，位置也不动** —— 包括层文件里历史遗留的非保留段，无论目标版本是否
  提到过它。回滚永不新增、删除、重排或修改它们。

文本仍来自记录链倒序回放，但**只跟踪保留段这一条**：只有 `name === sectionName` 的单段记录、以及会
把保留段一起清掉的 `reset-layer`（用它的 `entries` 撤销）参与回放；`legacy-clear` 只删 frozen 覆盖、
动不到保留段，直接跳过；其它段的记录一律跳过（它们不可能移动保留段）。取不到文本 ⇒
`history-rollback-unavailable`，绝不猜。

### 三、为什么采用「段级 rollback 记录」（第 4 条）而不另立方案

采纳负责人给的第 4 条，且没有更优替代：把 `rollback` 记录改成**普通段记录**
（`name` = 保留段名，`before` / `after` = 该段回滚前后的文本，`entries: null`）之后，
**`undoSection` 走的就是普通分支**，与 `replace` 记录完全同一条路径 —— replay 的正确性来自
"它本来就是我表里的一种写"，而不是来自任何为 rollback 新开的特例。相应地：

- `LAYER_WIDE_ACTIONS` **撤回** `rollback`（恢复为 2 项：`reset-layer` / `legacy-clear`），
  `HISTORY_ACTIONS` 仍保留新增值；
- `validateHistoryRecord` 的既有约束因此自动给出正确结果：`rollback` 是段级，必须带非空 `name`；
  带 `name: null` 的 rollback 记录会被判为非法行（§8 的宽容读法计为 corrupt），
  这正是"上一轮 REVISION 21 形态的日志不再被本契约描述"的诚实处理，写进契约 §19.9。

被否方案：保留 layer-wide 记录但用 `entries` 表达"只改保留段" —— 语义与字段名打架，
且 replay 仍需为 rollback 开特例（`entries` 语义与 `reset-layer` 不同），特例正是越界的温床。

### 四、客户端

- 预览面板新增 `data-preview-policy="reserved-only"`（文案 `histPreviewPolicy`），并在目标版本
  snapshot 含非保留段时给出 `data-preview-foreign="<n>"`（文案 `histRollbackForeign`，n 由**该记录
  自己的 snapshot** 现算）；
- 二次确认框新增 `histRollbackScope`（只恢复保留段）与同一句 `histRollbackForeign`（n>0 时）；
- 宿主响应新增 `section` / `restored` / `skipped` 三个字段，把"政策拒绝恢复了几条"变成**响应自己的
  陈述**，客户端不必反推。

### 五、测试与负向对照

- `test/history.test.mjs`：重写 4 条 rollback 单测（只调目标段、非保留段按引用透传且位置不变、
  目标版本不含保留段则删除、段级 rollback 记录可再回滚），`LAYER_WIDE_ACTIONS` 契约快照断言
  **改回 2 项**并新增"rollback 必须带 name"的正反两向断言。
- `test/stage2.test.mjs`：新增 2 条并改写 2 条 —— (a) 目标版本含非保留段、当前没有 ⇒ 回滚后仍然没有
  且保留段正确恢复；(b) 当前有遗留非保留段 ⇒ 用 `entryBlock()` 从**格式化后的文件文本里按名字切出
  该条目块**，回滚前后**逐字节相同**（内容 + 位置都断言）；(c) 目标版本不含保留段 ⇒ 该条目被删除；
  (d) `rollback` 记录是段级（`name` = 保留段名、`before`/`after` 正确、`entries: null`）且再回滚回到
  回滚前的保留段状态。
- `test/client.test.mjs`：新增 1 条，断言预览与确认框都出现"只恢复保留段"的句子，且 `foreign` 计数
  与文案一致（对照：没有任何其它段的版本不出现该警告）。
- **负向对照（均真红后还原）**：① 在 `rollbackOverrides` 末尾加回"复活 snapshot 里的非保留段" ⇒
  stage2 的"never revives"与 history 单测各 1 条转红；② 把非保留段改成丢弃（不透传）⇒ 用例 (b) 的
  逐字节/顺序断言转红。两条合起来证明"不复活"与"不碰"都不是空断言。
- 全量：`cd packages/dsh-prompt-setting && node --test` ⇒ **621 pass / 0 fail**（上一轮 616 + 5，
  无回归、无削弱）；`node --check index.js && node --check client.js && node --check core/history.js` 通过。

### 六、未验证项

- 真机目视仍未做（新增的政策说明行在 320px 盒内的排版、确认框条目变多后的高度），只有 DOM 断言。
- 宿主未重启（本轮改的是宿主路由与核心层，真机需重启后才生效）。
- `order` 的有损恢复（同名项仍在当前配置时保留，否则丢弃）与上一轮一致，未做端到端真机验证。

## 117. g-039 三轮返工：整屏固定布局 + 点行即选 + 清除/关闭（Revision 23，2026-10-08，基线 `302db66` 工作区）

### 一、真机现象与根因

负责人真机看到三件事：① 记录列表与右侧详情**上下堆叠**，选一条看结果要滚页面；② 对比选择**没有取消/重置入口**；
③ 选两条要在长列表里反复翻找。根因（已复验）：`renderHistoryTab` 用了 `flexWrap: 'wrap'`，左列 `flex: 1 1 420px`、
右列 `flex: 1 1 360px` ⇒ 容器宽度不足约 790px 时**必然换行**，而设置对话框正好是这个宽度；再加上两个盒固定
`320px`、头部说明 + 作用域 + 分页 + 元信息把面板撑高，页面一定要滚。上一轮我按 brief 里「窄屏回落为上下两段各自
定高滚动」实现——那条要求本轮**作废**，改为一律不堆叠。

### 二、布局：整屏固定 + 恒并排（纯客户端）

- 容器：`flexWrap: 'nowrap'`，`alignItems: 'stretch'`，`height === maxHeight === calc(100vh - 260px)`，
  `minHeight: 320`（极短窗口的保底，低于它宁可滚也不给两条没用的缝）。
- 两列：`flex: '1 1 0'` + `minWidth: 0` + `minHeight: 0` + `overflow: 'hidden'`。**删掉了 px 级 flex-basis**
  （420/360）——那正是触发换行的语义；现在窄面板只会让两列变窄，不会换行。
- 两个滚动盒：`flex: '1 1 auto'` + `minHeight: 0` + `overflowY: 'auto'`，**不再有固定高度**；
  `data-history-box-height` 从"像素数"改为字符串 `'viewport'`（表述"高度来自视口，不来自本盒"）。
  列表卡片 `data-region="history"` 加 `height: '100%'`，否则卡片按内容撑高、盒子又变回内容高度。
- 视口偏移取 **260px**：它是设置页在本面板之上的固定开销（标题行 + 判定事实行 + tab bar，实测略低于 250px）。
  取"略宽裕"是有意的——面板矮几像素只损失几像素空间，而高几像素就是本轮要消掉的那根页面滚动条。常量
  `HISTORY_VIEWPORT_OFFSET` / `HISTORY_PANEL_HEIGHT` / `HISTORY_PANEL_MIN_HEIGHT`，面板上带
  `data-history-viewport-offset` 便于断言与排查。
- **没有加「列表 / 详情」segmented control**：`nowrap` + `1 1 0` 已满足「任何情况下不得堆叠」，再加一个
  "哪一栏可见"的状态维度会与「换文件复位」等不变量相乘，收益（窄屏各半仍可用）小于复杂度，故不做。

### 三、交互：点行即选 + 清除 + 单视图

- 每行 `data-action="history-row-pick"` + `onClick`（`title`/`data-history-pick-hint` 用 `histRowPickHint` 说明）。
  规则：**第一行 → from**（此时只选了一半，不发请求，右列保持空态）；**第二行 → to，随即发起 `GET /diff`**；
  **第三条起滑动窗口**（原 to 变 from、新行变 to）。点当前 from 行 ⇒ 清空一对；点当前 to 行 ⇒ 退回"只选了 from"。
- 行内 `diff-from` / `diff-to` / `history-preview` / `history-rollback` 四枚按钮保留作精确控制，并在 handler 里
  `stopPropagation`（真实浏览器里点击会冒泡，否则点按钮会连带重选整行；测试替身直接调 `onClick` 无事件，故守卫容忍
  缺失 event）。
- 新增 `data-action="diff-clear"`（对比视图头部，无可清除时 disabled）：恢复默认对 `{from: null, to: 'current'}`
  ——**与复位安装的那一对完全相同**，避免"清除后"和"刚打开"漂移——并丢弃对比结果，右列回空态。
- 右列三态**互斥**：`data-history-detail` = `empty` | `preview` | `diff`；预览渲染时**不再渲染** `history-diff`，
  空闲时**不渲染** `history-diff` 卡片（旧版是"卡片常驻、只是 idle"，会留下过期选择行）。预览关闭按钮改为
  `data-action="preview-close"`；关闭后若仍有对比选中就回到对比视图，否则回到空闲提示。点行/点清除同样会关掉预览
  （因为面板一次只显示一个视图）。

### 四、测试与负向对照

- **等价改写 1 条**：`client: the log renders inside a fixed-height scroll box (g-038)` ⇒
  `client: the log and the detail pane share one viewport-sized row, and scroll inside themselves (g-038 → g-039)`。
  覆盖（5000 条只渲染一页、内部滚动、页面不增高）一条没少，机制断言由「height 是数字且 maxHeight 相同」换成
  「nowrap + 无 px basis + 面板 = calc(100vh - offset) + 两盒 flex 撑满 + 无固定 height」。
- **等价改写 2 处**：`drops a comparison made in the other file` 里"对比卡片还在、只是 idle"的断言，改为
  「`history-diff` 完全不渲染 + 无 `data-diff-sections` + 空闲提示回来」——比旧断言更强（不再有过期内容可残留）。
- **新增 4 条**：① 点行建对比（from → to 并请求 → 滑动窗口 → 行内按钮仍可精确指定）；② 清除对比（回空态、选择清空、
  默认对恢复、可重新开始）；③ 三态互斥与关闭预览（预览时不渲染 diff，关闭后回对比，无对比时回空闲）；④ 切层同时
  复位预览与对比。
- **负向对照（真红后还原）**：① `flexWrap: 'nowrap'` 改回 `'wrap'` ⇒ 1 条红；② 行 `onClick` 置空 ⇒ 4 条红。
- 全量：`cd packages/dsh-prompt-setting && node --test` ⇒ **625 pass / 0 fail**（上一轮 621 + 新增 4，无回归无削弱）；
  `node --check client.js` 通过。宿主与 `core/` 本轮**未改动**，故 `index.js`/`core/history.js` 的字节不变断言
  （stage2 的 SHA-256 用例）继续原样通过。

### 五、「页面不再滚动」的验证依据与目视确认建议

自动化依据（`test/client.test.mjs`，改写后的那条用例）：
1. `history-tab` 的 `style.flexWrap === 'nowrap'` —— 两列不可能换行堆叠；
2. `style.height === style.maxHeight === 'calc(100vh - 260px)'` —— 面板高度由视口推导，不随记录数增长；
3. 两列 `flex` 不含 `px`、`minWidth/minHeight === 0`；两盒 `flex === '1 1 auto'`、`minHeight === 0`、
   `style.height === undefined` —— 盒子撑满剩余高度并在内部滚动；
4. 5000 条记录时 DOM 里仍只有一页 50 行。
CSS 语义上 1–3 合起来等价于"本 tab 的高度 ≤ 视口、内容只在列内滚"，因此页面不会因此产生纵向滚动条。

建议负责人的目视确认（3 步）：
1. 打开设置 → 「版本历史」：**页面右侧不应出现纵向滚动条**；把鼠标放在页面空白（头部/两栏之外）滚轮，页面不动；
2. 把鼠标放在记录列表上滚轮：**只有列表滚**；放在右侧详情上滚轮：**只有详情滚**；两栏始终左右并排；
3. 把窗口宽度缩到约 700px（设置对话框的实测宽度）：仍是左右并排（只是两列更窄），**不出现上下堆叠**。

### 六、未验证项

- 真机目视未做（本轮所有布局断言都在测试沙箱里按 DOM/样式属性做）：`calc(100vh - 260px)` 的偏移 260px 是按设置页
  头部实测估的，**若真机上仍出现页面滚动条，优先调大 `HISTORY_VIEWPORT_OFFSET`**（它只影响面板高度，不影响其它行为）。
- 宿主未重启（本轮纯客户端改动，宿主路由/参数/字节未动，契约 Revision 23 明记 "client-half only"）。
- 窄宽度（<620px）下两栏各 ~300px 的观感未验，只有"不换行"的机制断言。

## 118. g-039 四轮：面板高度从「硬编码偏移」改为「运行时测量」（Revision 24，2026-10-08，基线 `8e1b707` 工作区）

### 一、为什么必须改

三轮把面板高度定为 `calc(100vh - 260px)`，260 是**按设置页头部实测估的**。这个面板渲染在 DSH 设置对话框内部，
对话框自身的高度约束与内边距由壳层决定（`dsh-client-ui-settings` 包内没有高度定义，无法离线定案）。偏移估小
几十像素 ⇒ 面板超出可视区 ⇒ 页面/对话框又开始滚，正是本轮要消灭的症状原样复发。所以不再赌常量：**边界实测**。

### 二、实现

- **纯函数** `historyPanelHeight({panelTop, boundaryBottom, viewportHeight, minHeight, gap})` → `{height, source}`：
  - 边界 = 最近的可滚动祖先的 `rect.bottom`（向上找第一个 computed `overflow-y` 为 `auto`/`scroll` 的父元素，
    经 `getComputedStyle` 读，所以样式表里写的也算），找不到则用 `window.innerHeight`；
  - `height = Math.max(floor, Math.floor(boundary - panelTop - gap))`，floor 默认 `HISTORY_PANEL_MIN_HEIGHT`(320)，
    gap 默认 `HISTORY_PANEL_GAP`(16)；
  - **全域函数**：`panelTop` 缺失/`≤0`/`NaN`、边界不在面板下方、既无可观察祖先又无 `window` ⇒
    `{height: null, source: 'fallback'}`，渲染层据此回落到 `HISTORY_PANEL_HEIGHT` 常量。
    `panelTop <= 0` 视为"没测到"：未布局的元素报告全 0，而真实卡片一定在设置页标题之下。
- **组件接线**：`historyPanelRef` + `historyPanelPx` state；`useLayoutEffect`（运行时没有就退回 `useEffect`，绘制晚一帧）
  挂载时测一次、`window.resize` 再测；有 `ResizeObserver` 时同时观察父元素（对话框被拖动/改内边距而窗口没 resize 的场景）。
  **同值不 setState**（`setHistoryPanelPx(current => current === next ? current : next)`），否则观察者会自己喂自己。
- **诊断钩子**：根容器 `data-history-height-source`（`measured` | `fallback`）与 `data-history-panel-height`
  （px 数字或字符串 `fallback`）；`data-history-viewport-offset` 继续报告回落常量。测试沙箱渲染无真实布局 ⇒
  天然走 fallback，因此既有断言（`height === calc(100vh - offset)`）语义不变、只补了 source 断言。
- **测试通道**：浏览器 bundle 没有导出，纯函数通过 factory 返回值的 `__internals.historyPanelHeight` 暴露
  （loader 只读 `inject`/`apply`，页面从不读它）。测试替身补了 `useRef` 预设（`options.refs`）与
  `window` 注入（`innerHeight` / `getComputedStyle` / `addEventListener`），用于 measured 与 resize 用例。
- 布局与交互**一律不动**：`nowrap`、两列 `1 1 0`、两盒 `1 1 auto; minHeight: 0`、点行即选、`diff-clear`、
  `preview-close` 全部保持；「换文件复位 / 翻页不复位」与本轮无关（面板高度不属于文件级状态）。

### 三、测试与负向对照

- 新增 3 条：① 纯函数（正常测量 / 无祖先用 viewport / 下限钳制 / gap 先减后钳 / 10 组不可用输入 ⇒ fallback）；
  ② measured 渲染（假元素 + 可滚动祖先 ⇒ `data-history-panel-height === '684'`，`height === '684px'`，布局规则不变）；
  ③ `window.resize` 重测（边界下移 ⇒ 484；边界移到面板上方 ⇒ fallback，布局规则仍在）。
- 等价改写：`test/client.test.mjs` 里那条视口布局用例补上 `data-history-height-source === 'fallback'` 与
  `data-history-panel-height === 'fallback'`（覆盖一条未少，机制断言由"固定 calc"扩展为"fallback=calc、measured=实测值"）。
- **负向对照（真红后还原）**：① 去掉 `Math.max(floor, …)` 钳制 ⇒ 纯函数用例 1 红；② 让测量结果永远走 fallback
  ⇒ measured + resize 两条用例红。
- 全量：`cd packages/dsh-prompt-setting && node --test` ⇒ **628 pass / 0 fail**（三轮 625 + 3，无回归无削弱）；
  `node --check client.js` 通过。宿主与 `core/` 未改动。

### 四、真机上若仍滚，现在怎么调

1. 先读钩子：打开「版本历史」，在面板根节点（`[data-region="history-tab"]`）看
   `data-history-height-source` 与 `data-history-panel-height`。
   - `measured` + 一个明显偏大的数字 ⇒ 可滚动祖先不是对话框那一层（可能命中了更外层），或祖先的 bottom 本身就是
     页面底边；此时往下看第 3 步。
   - `fallback` ⇒ 说明测量不可用（取不到祖先且 `window.innerHeight` 也不可用，或 `panelTop <= 0`），走的是常量路径。
2. 若是 `measured` 但只差几十像素（贴在滚动条边缘），调大 `HISTORY_PANEL_GAP`（`client.js` 常量区，默认 16）
   —— 它直接从可用高度里扣掉，是最贴切的旋钮。
3. 若是 `fallback`，或 `measured` 的数字明显不合理，调 `HISTORY_VIEWPORT_OFFSET`（`client.js` 常量区，默认 260）：
   它决定 `HISTORY_PANEL_HEIGHT = calc(100vh - 260px)`，只影响回落高度，不动其它行为。
4. 下限 `HISTORY_PANEL_MIN_HEIGHT`（默认 320）只在"可用高度比它更小"时生效；真机上若出现"面板比可视区还高"，
   先确认不是这个下限在顶——它是有意为之（宁可滚也不给两条没用的缝）。

### 五、未验证项

- **真机目视仍未做**：`getComputedStyle` 找到的"最近可滚动祖先"到底是不是设置对话框那一层，只能在真机上读钩子确认；
  本轮所有断言都在沙箱里用假元素完成。
- `ResizeObserver` 分支未被测试覆盖（沙箱无该构造器，只有 `typeof` 守卫与真实浏览器路径）；只有 `window.resize` 有断言。
- 宿主未重启（本轮纯客户端改动）。

## 119. g-039 五轮：废弃左右两栏，列表独占宽度，预览/对比改视口弹窗（Revision 25，2026-10-08，基线 `b8ddcb6` 工作区）

### 一、真机反馈与根因

负责人真机反馈「左右视图导致左侧信息拥挤」：两栏把记录列表压到约一半宽度，而行内要塞下编号、动作标签、段名、
时间戳和四枚按钮——半幅宽度下每行都挤。第三轮为了「选择与结果同屏」引入两栏，方向本身没错，但代价（列表变窄）
在真机上一眼可见；而右列同一时刻只显示预览或对比其中之一，用整块常驻宽度换它是亏的。本轮把内容搬到**视口弹窗**，
列表回到独占宽度。

### 二、布局与形态（纯客户端）

- **单栏**：`renderHistoryTab` 现在是 `flexDirection: 'column'` 的单列容器（`data-history-layout="single"`），
  唯一子节点是列表面板 `data-region="history"`。**删除**了 `data-history-columns`、
  `data-region="history-list-column"` / `history-detail` / `history-detail-box`、`data-history-detail`、
  空闲提示 `data-note="history-detail-pending"` 与 `data-action="preview-close"`——不留半成品结构。
  第四轮的**面板高度测量**（`historyPanelHeight` + `data-history-height-source` / `data-history-panel-height`）
  原样保留，只是现在给单栏列表定高；列表盒仍是 `flex: 1 1 auto; minHeight: 0; overflowY: auto`。
- **两个视口弹窗**（沿用 g-031 的 confirm-overlay 模式，但不复用同一个 DOM）：
  - 浮层 `data-region="history-modal-overlay"` + `data-history-modal`，`position: fixed`、居中、暗底；
  - 对话框 `data-region="history-preview-modal"` / `"history-diff-modal"`，`role="dialog"` + `aria-modal="true"`
    + `aria-label`，`width: min(1040px, 92vw)`、`height: maxHeight: min(82vh, 900px)`、`overflowY: auto`
    （长内容在**弹窗内部**滚）；
  - **关闭入口**：头部 `data-action="history-modal-close"`（`aria-label`/`title` = `histModalClose`）+ **Esc**
    （弹窗打开期间由页面绑定 `keydown`）。两种方式都只关弹窗、**保留选择**。
  - **互斥**：由单一状态 `historyModal`（`null | 'preview' | 'diff'`）决定，同一时刻最多一个。
  - **页面锁**：弹窗打开时 `document.body.style.overflow = 'hidden'`，关闭时恢复为**原来的确切值**（用 ref 记住，
    而不是写成 `''`）；effect 两个方向都跑，cleanup 也兜底（卸载时不会把页面锁住）。

### 三、交互联动

- 点记录行仍是主路径：第一行 = `from`（不发请求、不开弹窗），第二行 = `to` ⇒ 发 `GET /diff` **并自动弹出对比弹窗**；
  **关闭弹窗保留这一对**；再点第三条 ⇒ 滑动窗口（原 to→from、新行→to）**并重新弹出**。
- 行内四枚按钮保留作精确控制（`diff-from` / `diff-to` / `history-preview` / `history-rollback`），并 `stopPropagation`。
- 「预览」按钮开预览弹窗（**零请求**，内容随列表那一页一起到达）；不再有"再点一次关闭"的 toggle，
  关闭只走关闭按钮/Esc。
- 「清除对比」`data-action="diff-clear"` 在对比弹窗内：恢复默认对 `{null,'current'}`、丢弃结果、**并关闭弹窗**。
- 换文件（切 layer / 切作用域）复位 offset + `diffSel` + diff + **弹窗态**；翻页仍不复位。

### 四、测试与负向对照

- **按新形态改写 8 条既有用例**（覆盖一条未少）：单栏结构（不再有并排两列/右列详情盒，替换第三轮那条
  "两栏并排"用例）、预览弹窗（含关闭按钮、零写请求）、翻页保留预览与 missing 态、点行建对并自动弹窗、
  清除对比、弹窗互斥与 Esc、切层/切作用域复位（含弹窗态）、measured 渲染与 resize 重测的布局断言。
  g-038 的两条复位用例里 `data-history-detail` 断言改为"无弹窗 + 无 diff 残留"。
- **新增 1 条**：`an open modal locks the page behind it, and unlocks it exactly` —— 断言浮层 `position: fixed`、
  对话框 `height/maxHeight = min(82vh, 900px)` 且 `overflowY: auto`、打开时 `body.style.overflow === 'hidden'`、
  关闭后恢复为原值 `'visible'`（含对比弹窗同样上锁）。
- **测试基建**：替身支持 `document` 注入（body 锁断言用）；`window` 注入已有（`innerHeight` /
  `getComputedStyle` / `addEventListener`）。EN 扫描的历史用例现在先开预览弹窗、关闭、再开对比弹窗，
  `EN_REQUIRED_MARKERS` 用 modal 三个标记替换了已删除的 `data-region=history-detail`。
- **负向对照（真红后还原）**：① 去掉 `body.style.overflow = 'hidden'` ⇒ 页面锁用例 1 红；
  ② 让"选满两条"不再自动开弹窗 ⇒ fifth round 5 条红。
- 全量：`cd packages/dsh-prompt-setting && node --test` ⇒ **629 pass / 0 fail**（四轮 628 + 新增 1，
  改写的 8 条覆盖未减）；`node --check client.js` 通过。宿主与 `core/` 一字节未动。

### 五、「弹窗打开时页面不滚动」的验证依据与目视确认

自动化依据（`test/client.test.mjs` 的页面锁用例）：
1. 浮层 `data-region="history-modal-overlay"` 的 `style.position === 'fixed'`（不进入文档流，不产生页面溢出）；
2. 对话框 `style.height === style.maxHeight === 'min(82vh, 900px)'` 且 `overflowY === 'auto'`（内容在弹窗内滚）；
3. 打开时 `document.body.style.overflow === 'hidden'`（页面被显式锁住），关闭后**恢复为原来的确切值**。

建议负责人的目视确认（3 步）：
1. 打开「版本历史」→ 点某行的「预览」：弹窗居中浮出，**页面滚动条不应因它而变化**；鼠标放在页面（弹窗之外）
   滚轮：页面不动；
2. 在弹窗内部滚轮：**只有弹窗内容滚**；点右上「✕」或按 **Esc**：弹窗消失，列表选择仍在；
3. 点两条记录（选满一对）：对比弹窗自动弹出；关掉它，两行的 `from`/`to` 高亮**仍在**；再点第三条：
   高亮变成新的两条并再次弹窗。

### 六、未验证项

- 真机目视未做（弹窗宽度 `min(1040px, 92vw)` 在设置对话框里的观感、`min(82vh, 900px)` 高度是否顶到边缘、
  Esc 在宿主对话框里的按键捕获是否被外层拦截）——三条都只能在真机确认。
- 宿主未重启（本轮纯客户端改动）。
- `ResizeObserver` 分支仍无测试覆盖（沙箱无该构造器）。

## 120. g-039 六轮：弹窗细节收口 6 条（Revision 26，2026-10-08，基线 `52904c8` 工作区）

### 一、真机反馈的 6 条与处理

1. **关闭按钮移到弹窗右上角**：对话框加 `position: relative`，`✕` 换成
   `position: absolute; top: 10; right: 10`（`data-action="history-modal-close"` 与 `aria-label`/`title` 不变），
   标题行只剩标题。按钮不再受标题长度或滚动位置影响。
2. **「清除对比」移出弹窗**：`data-action="diff-clear"` 从 `renderDiffModal` 移到列表区的
   `data-region="history-diff-tools"`（作用域块之后、列表之前），`disabled` 条件不变（`from===null && to===DIFF_CURRENT`）。
   弹窗 DOM 内**不再有** `diff-clear`（负向断言）。理由：作用于"列表的选择"的控件不该藏在弹窗里，
   而弹窗开着时用户看不到列表，也点不到它。
3. **弹窗内时间本地化**：预览弹窗的 `at` 从"原始 UTC 串"改为 Revision 18 的唯一路径 `stampOf()`，
   与列表行**同一函数**；原始 UTC 串仍挂在节点 `title`（与行内做法一致）。对比弹窗内目前不渲染时间
   （只有段/行差异），故无第二处需要改。
4. **删「对比」弹窗内的操作说明**：`histDiffHint` 整段与**文案键**一起删除（zh/en），
   它描述的"行内两枚小按钮"本轮已不存在。
5. **去掉行内两枚 from/to 按钮**：记录行与「当前生效值」行的 `diff-from`/`diff-to` 全部删除；
   `pickDiffSide` action 删除；`histPickFrom`/`histPickTo` 键删除；`sideStyle` 仍被
   `history-preview`/`history-rollback` 两枚按钮使用，保留。「当前生效值」行改为
   `data-action="history-row-pick"` + `onClick: pickHistoryRow(DIFF_CURRENT)` + `cursor: 'pointer'`，
   因此它仍可被选入对比（点一次是取消默认的 `to`、再点一次成为 `from`，语义与其它行完全一致）。
6. **列表区补操作引导**：作用域说明行（`data-role="history-scope-note"`）**下一行**新增
   `data-role="history-compare-hint"`（新键 `histCompareHint`，zh/en 对齐），说明"点两条记录自动对比、
   第一条为 from、第二条为 to、之后滑动窗口；点行内「预览」看单条"。弹窗内**不再出现**同类说明。

### 二、测试与负向对照

- **既有用例等价改写 9 条**（覆盖一条未少）：依赖 `diff-from`/`diff-to` 的 4 条主用例
  （两条记录对比、live value 在任一侧、无法行级比较的说明、primitives 分支）改为"点行"（哪一条先点决定 from/to）；
  g-038 的两条复位用例与 g-039 的单栏、建对用例同样改写；「清除对比」用例改为在**列表区**点 `diff-clear`。
- **新增 5 条**：① 关闭按钮在右上角（`relative`/`absolute` + `top`/`right`）且能关闭、弹窗内无操作说明；
  ② 弹窗内**无** `diff-clear`、列表区**有**且能清空回空态；③ 预览弹窗的时间与列表行**同一文本**、
  且不出现原始 UTC 串（后者仍可从 `title` 取到）；④ 行内不再有 from/to 按钮、点「当前生效值」行可即选；
  ⑤ 作用域说明下一行确为对比引导，且清除控件在列表区。
- EN 扫描：历史用例改走"点行 + 点当前生效值行"，`copy` 列表里的 `histPickFrom` 换成 `histCompareHint`，
  `EN_REQUIRED_MARKERS` 增补 `data-region=history-diff-tools` / `data-action=diff-clear` /
  `data-role=history-compare-hint`。
- **负向对照（真红后还原）**：① 关闭按钮改回 `position: static` ⇒ 第 1 条红；② 预览弹窗的 `at` 改回原始
  UTC 串 ⇒ 第 3 条红。
- 全量：`cd packages/dsh-prompt-setting && node --test` ⇒ **634 pass / 0 fail**（五轮 629 + 新增 5，
  改写的 9 条覆盖未减）；`node --check client.js` 通过。宿主与 `core/` 一字节未动。

### 三、「弹窗时间已本地化」的断言位置（可一眼复验）

`test/client.test.mjs` → `client: the preview dialog renders a timestamp the way a list row does (g-039 sixth round)`：
- 先取 `const expected = localStampOf('2024-01-02T10:00:00.000Z')`（测试自带的本地时区渲染 helper），断言**列表行**
  含该文本；
- 再断言预览弹窗的 `data-preview-field="at"` 节点含**同一文本**（字符级一致）；
- 断言该节点的全部字符串**不含** `2024-01-02T10:00:00.000Z`；
- 断言 `title` 恰好是 `2024-01-02T10:00:00.000Z`（原始 UTC 串只作 title）。

### 四、未验证项

- 真机目视仍未做：关闭按钮在右上角的视觉位置、`history-diff-tools` 在列表区的排布、新引导行的行宽观感。
- 宿主未重启（纯客户端）。`ResizeObserver` 分支仍无测试覆盖。

## 121. 版本号 `0.1.4` → `0.1.5`：同步点与白名单依据（g-040，2026-10-08，基线 `7efde96` 工作区）

### 一、同步的「本包当前发布版本」（18 处 / 8 文件）

- `package.json` 的 `version`、`index.js` 的 `PLUGIN_VERSION`（2 处 / 2 文件）；
- `CONTRACT.md` 5 处：§10 export 示例 2 处（`plugin.version` / `pluginVersion`，1582-1583）、§13.8 版本节点
  文案（`v0.1.4` → `v0.1.5`）、§13.9 ping 示例的 `version`、§17 update-check 示例的 `current`；
- 两份根 README 4 处：徽章各 1 处 + CHANGELOG 行表述各 1 处（`currently 0.1.4, unpublished` /
  `当前 0.1.4，尚未发布`）；
- 测试硬字面量 7 处 + **转义正则 1 处**（共 8 处）：`test/stage2.test.mjs` export 断言 2 处、
  `test/client.test.mjs` update-check fixture 的 `current` 1 处 + export fixture 2 处 +
  banner 渲染断言 `/0\.1\.4/` 1 处、`test/update.test.mjs` ping 断言 1 处。
- 机械清单（supervisor 给的 17 处）**不含** banner 那处转义正则，见第二节——它是本轮唯一的「清单外」同步点，
  且不改必然红，属升版必需而非顺带扩大改动面。

### 二、升版盲点（§111 的教训在本轮再次成立）

- 位置：`test/client.test.mjs:8041`，`assert.match(strings(tree).join(' '), /0\.1\.4/)`。源码里是**转义正则**，
  普通 `grep -rn "0\.1\.4"`（正则 `0\.1\.4` 匹配字面 `0.1.4`）**扫不到** `0\.1\.4` 这种带反斜杠的写法。
- **实测证据（天然负向对照）**：先按 17 处清单改完即跑全量 ⇒ **633 pass / 1 fail**，失败正是
  `client.test.mjs:8029`「a newer release renders a dismissible banner…」，期望 `/0\.1\.4/`、实际渲染
  `（当前 0.1.5）` ⇒ 该断言确实钉住「当前版本」，非空转；改后 **634 pass / 0 fail**。
- **下次升版务必照做**：残留扫描同时跑 `grep -rnF '0\.1\.'`（固定串，能命中 `0\.1\.4` 形态），或直接跑全量
  测试兜底——只跑正则 grep 会重演本轮。

### 三、白名单判断依据（一律未动）

- `CHANGELOG.md` 的 `[0.1.4]` 及更早历史段、`NOTES.md` 历史叙述（含 §111 的 `0.1.3`→`0.1.4` 记录）：历史记录；
- `core/install.js` 的「announce 旧版、install 新版」示例（g-037 已确立先例，§111 第二节）：**故意让两个版本号
  不同**才说明「宣布的版本与安装的版本必须同源」⇒ 保留。本轮实测该文件**不含** `0.1.4`（示例里的两个版本号
  早已是别的值），故它在本次扫描里天然无命中，依据仍记录在案；
- `test/update.test.mjs` 的 semver 比较数据与 `currentVersion` 默认值、`core/update.js` / `CONTRACT.md` 的
  tag 形态举例（`v0.1.2`/`v0.2.0`）：与「本包当前版本」无关（§110/§111 已裁定）。

### 四、CHANGELOG 定稿

新增 `## [0.1.5] - 2026-10-08`（中英对照），置于 `## [0.1.4]` 段之前：`### Added 新增` 5 条
（拆 tab、历史作用域与查看范围解耦、列表分页与整屏内滚、记录预览与一键回滚、预览/对比改视口弹窗）、
`### Changed 变更` 1 条（版本号同步本身），`[0.1.4]` 及更早段一字未动。

### 五、验收

- `cd packages/dsh-prompt-setting && node --test` ⇒ **634 pass / 0 fail / skipped 0**（与升版前基线一致，
  无断言削弱）；升版中途的 633/1 见第二节；
- `node --check index.js` 通过；
- 残留自查 `grep -rn "0\.1\.4" --include=... | grep -v node_modules | grep -v .worktrees | grep -v .dsh-graph
  | grep -v CHANGELOG.md | grep -v NOTES.md` ⇒ **空**；
- `npm pack` ⇒ **`dsh-prompt-setting-0.1.5.tgz`**：**24 文件**、`test/` 命中 **0**、包内
  `package.json.version` = `0.1.5`、`prepare` 自检 **19 项通过**、体积 **≈568 KB**（**不要记精确字节数**：
  `NOTES.md` 在本包 `files` 白名单内，本节每修一次字包体就跟着变）。
  **24 vs 上版 23 的 +1 = `core/launch-kind.js`**（g-036 新增文件；§111 打包时 g-036 尚未落地，故那次的 23
  文件不含它），与本次升版无关。
- 环境注记：本机 `~/.npm/_cacache` 内有 root-owned 文件，`npm pack` 直跑报 `EPERM`；本轮改用
  `npm pack --cache <可写临时目录>` 完成打包（`prepare` 自检与打包本体均正常）。这与本包无关，记录以免下次
  误判为包缺陷。

### 六、未验证项

- `npm publish` / `git tag` / `git push` 未做（人工 gate）；提交由主管统一收口，本轮不 commit；
- README 徽章的 shields.io 在线渲染未目视（离线），只核对了源文本；
- 只改了表示「本包当前版本」的字面量，无任何产品逻辑改动 ⇒ 无行为回归面。

---

## 122. g-045 阶段一：`client.js` 拆出包内 chunk（「版本历史」按需加载），构建戳覆盖到 chunk（2026-10-08，基线 `e54d1d5` 工作区）

目标 g-045 阶段一：把 10249 行的单文件客户端拆成「主入口 + 包内 chunk」，**不引入构建步骤、不新增运行时依赖**，先打通机制并迁一个重块作样板。阶段二（无状态层与其余 51 个渲染函数）不在此列。

### 一、形态：DSH 原生 chunk，不是自写拼接构建

调研（`card-3812ad36`）确认 DSH 客户端模块系统原生支持「单入口 + 包内 chunk」，且官方已有两个先例
（`dsh-client-ui-sidebar-terminal` 的 `lib/client.js` + `lib/client.terminal.js`、
`sidebar-documentpreview` 的 `client.excel.js` / `client.pdf.js`）。落地要点：

- chunk 文件名必须匹配 `^client\.[A-Za-z0-9][A-Za-z0-9._-]*\.js$`（**不含 `/`**），且必须**平铺**在 `client.js` 同目录；
- 主入口用 `require.async('./client.history.js')` + `React.lazy` 按需取；
- chunk 自己 `window.__ModuleLoader__.load({ id: 'dsh-prompt-setting', chunk: 'client.history.js', factory })`；
- **方向必须是 DAG**：主 → chunk 走 `require.async`（异步），chunk → 主走 `require('dsh-prompt-setting')`（此时主 factory 已物化）。循环依赖在 loader 里是**致命错误**（`require cycle … cannot deliver partial exports`），不是警告。

`package.json` 的 `files` 因此改为通配 `client.*.js`（对齐官方 `lib/client.*.js` 写法）：新增 chunk 不需要改 manifest。
`core/prepare.js` 的 `files` 自检原先只认字面路径与目录，本轮补上**模式条目**分支（`FILES-GLOB`：按包根匹配，匹配不到即 FAIL）——
否则一个正确的通配写法会被发布门禁判成「文件不存在」，把好包挡在门外。

### 二、指纹：主 factory 摘要 + chunk 清单 + 每 chunk 实测摘要

**问题**：`factory.toString()` 看不到 chunk 的字节，拆分后「改了 chunk 而戳不变」＝静默假「一致」。这是本次最关键的隐性破坏面。

落地（三层，全部有负向对照测试）：

1. **每个源文件自带一对 marker**（主文件与每个 chunk 各一对，位于各自 factory 体内）。host 对文件求 region 摘要，页面侧对
   `chunkFactory.toString()` 求同一段 region —— 与主文件完全同构，因此单个 chunk 的摘要口径天然一致；
2. **主文件 region 内嵌清单 `CHUNK_STAMPS`**（`{name, hash, size}`）。它在 region 内 ⇒ 属于主戳：新增/改名/删除/手工改清单都会移动**主**摘要；
3. **host 在 ping 里报 `clientBuild.chunks`**（主机对每个 chunk 文件求的 region 摘要），页面逐项比对清单，并把**自己真正加载过的** chunk 自报摘要
   （chunk factory 里的 `SELF_BUILD`，经 exports 回传给主入口）一并比对。

三态语义保持 `data-build-match` 的 `true` / `false` / `unknown`，新增 `data-build-loaded`（已加载 chunk 的 `name:hash` 列表）：
主摘要不一致、任一 chunk 摘要不一致 ⇒ `false`；**两边 chunk 清单对不上（覆盖不全）或列表格式非法 ⇒ `unknown`，绝不显示「一致」**；旧 host 不带 `chunks` 字段时保持拆分前的答案（不加载 chunk 时按主摘要判，已加载过 chunk 后变 `unknown`）。
清单与磁盘的一致性由 `test/build.test.mjs` 断言兜底，`scripts/client-chunks.mjs`（`--write` 就地重写清单，无参数则校验）是唯一的修复入口 —— 它是开发期工具而非构建步骤：chunk 与主文件本身就是发布物。

### 三、开发期限制（务必记住）

**chunk 的 URL 用的是 owner（`client.js`）的 rev**，而该 rev 由 `client.js` 的 mtime/ctime/size 推导
（`dsh-client-modules` 的 `artifactRevision` + `chunkUrl`）⇒ **只改 chunk、不碰 `client.js` 时，浏览器不会换新 chunk**（同一 URL + immutable 响应）。
开发期请连带 `touch client.js` 或重启宿主；发布期不会发生（改 chunk 必然意味着清单也要改，而清单在主文件 region 内）。
另：本机 `~/.npm/_cacache` 有 root-owned 文件，`npm pack` 需 `--cache <可写目录>`（同 §121 环境注记）。

### 四、harness 与断言

`test/client.test.mjs` 的 `load` stub 原先只保留最后一次注册、require stub 对未知名字直接抛错 —— 拆分后这两处不改就是**全部测试挂**。本轮改为：
收集多次注册（按 `<id>/<chunk>` 索引）、`require.async` 从磁盘读 chunk 并在**同一 sandbox** `vm.runInContext` 后返回其 exports、
`require('dsh-prompt-setting')` 解析到主模块 exports、`React.lazy` / `Suspense` 双实现（同步 thenable，使既有同步 `expandTree` 断言全部保持原样）；
文本级断言（版本字面量 / `github.com` / 无 JSX）扩到全部 chunk。`test/build.test.mjs` 的 region 断言按新语义重述：
不再宣称「region 覆盖整个 factory body / size > 100000」，改为「region 覆盖主 factory 首尾 + 清单在内」，保留「两个标记各恰好一次、有序」不变式，并新增 chunk marker、清单一致性、单字符改动的负向对照。

### 五、验收

- `cd packages/dsh-prompt-setting && node --test` ⇒ **731 pass / 0 fail / skipped 0**（基线 710；新增 21 条：chunk 机制/按需加载/失败路径/`require` 主入口/指纹 chunk 维度/清单与发布面/订阅通知/发布门禁/目录级 glob/两条降级分支）；
- 体积（**收口后实测**，`wc -l -c client.js client.history.js`）：`client.js` 10249 行 / 484930 B → **9584 行 / 456680 B**（净减 665 行 / 28250 B）；`client.history.js` **1163 行 / 50497 B**（约 49.3 KB 由首屏改为按需加载）；两者合计 10747 行 / 507177 B —— 总量略增，因为主文件里多了 chunk 边界机制与清单（约 350 行），换来的是「版本历史」不再进首屏；
- `npm pack --dry-run --cache /tmp/...` ⇒ chunk 在包内（`client.history.js`），`scripts/client-chunks.mjs` 随包发布，26 个文件；
- `node scripts/prepare.mjs` ⇒ **21 项通过**（含 `FILES-GLOB: files: client.*.js（1 项：client.history.js）` 与新增的 `CHUNK-STAMPS` 门禁）；
- 零新依赖（`dependencies: {}`）、零构建步骤（`test/host.test.mjs` 两条门禁继续绿）。

### 六、真机回归：`data-build-loaded` 曾经滞后（返工记录）

**缺陷**（主管真机端到端发现，离线 harness 测不到）：`recordLoadedChunk()` 写在 `React.lazy` 的 resolve 回调里，即**渲染期**；
而 `data-build-loaded` 与 `buildVerdict()` 的第三重循环都在**渲染 root 容器**时求值。chunk 加载只让 Suspense 子树重渲染，
不会让 root 重渲染 ⇒ 停在「版本历史」tab 的读者会看到 `data-build-loaded="none"`、`data-build-match="true"`，
要切一次 tab（或任何别的 state 变化）才更新。后果不只是显示不准：**第三重校验——唯一能发现「浏览器实际运行的 chunk 字节 ≠ 宿主 serve 的字节」的那一重——在最需要它的场景下不生效**。

**修复**：给 root 加一个 `useSyncExternalStore(subscribeChunkLoads, chunkLoadRevision, chunkLoadRevision)` 座位
（与既有的 locale revision 座位并列，仍在 `useState` 之前，hooks 顺序稳定）。`loadedChunks` 变化时 `chunkLoadCount += 1`
并通知订阅者；快照是**计数器**而不是 Map/新数组（`useSyncExternalStore` 要求渲染间稳定的值）。
通知走 `queueMicrotask`（引擎没有时同步回退）——`recordLoadedChunk` 在渲染期被调用，直接 setState 会是「渲染期更新」。

**真机证据**（临时 `DSH_HOME` + `dsh web --port 3099` + headless Chrome over CDP；脚本用 `Fetch` 域在 Response 阶段改写 chunk 响应）：

| 场景 | 观察 | 结论 |
| --- | --- | --- |
| 正常打开「版本历史」，**不切 tab** | 打开前 `data-build-loaded="none"` / `match="true"`；打开后 `client.history.js:2887cc6c` / `true`，`data-active-tab="history"` | 修复生效；chunk 请求真实发生（`/plugins/dsh-prompt-setting/client.history.js?rev=11d5d7dab4ad`） |
| 把 chunk 响应在**指纹区间内**加 49 字节，再不切 tab | `data-build-loaded="client.history.js:67d2092d"`（运行字节的真实摘要）、`data-build-match="false"` | 第三重校验真的生效（改坏就红），且随 chunk 到达即时更新 |
| 阻断 chunk 请求 | `data-region="chunk-failure"` 出现、`data-render-state="ok"`、`data-build-loaded="none"` | 失败降级可读、不白屏、不谎报已加载 |

**发布门禁**：`scripts/prepare.mjs` 新增 `CHUNK-STAMPS` 一项（既有 20 项一字未动，共 21）：清单与磁盘 chunk 摘要不符即
`prepare` 失败并提示 `node scripts/client-chunks.mjs --write`。理由：「改了 chunk 忘了 `--write`」是这套机制里最容易发生、
后果是用户侧指纹失真的动作，而测试只有有人跑测试时才拦得住 —— `prepare` 是安装/发布路径上的门。

### 七、未验证项

- 真机只覆盖了 dev 宿主（临时 `DSH_HOME`）与 headless Chrome：**「只改 chunk 不碰 `client.js` 时 HMR 不换新」仍未做端到端实测**
  （由 `artifactRevision`/`chunkUrl` 的代码路径推出，§三 已标注为限制）；失败卡片只有 DOM 级核对，无视觉截图；
- 阶段二的其余重块（总览/作用域树/传输/mine、无状态层）未迁，属另一个目标。

### 八、收口补丁（独立评审 5 条）

- **F1 · 文档数字回填。**（五）里原来的体积与用例数是返工前的快照。已回填为收口后实测：`client.js`
  **9584 行 / 456680 B**、`client.history.js` **1163 行 / 50497 B**、`node --test` **731 pass**（新增 21 条）。
  依据：量化证据一旦滞后，后来人就没法用它判断「这是哪一版字节」，而本次机制的全部价值正是自证版本。
- **F2 · 契约与代码对齐。** §14.3 原写「`chunks` 存在但非法一律 unknown」，实现把 `chunks: null` 当「老宿主无清单」
  （未加载 ⇒ `true`、已加载 ⇒ `unknown`）。**选择改契约而不是改实现**（保留对旧宿主的兼容意图）：`absent` 与
  `null` 同为「无清单」；`[]` 是「我确实不 serve chunk」的**声明**，按清单逐项比对；只有既非 absent/null、
  又不是 `{name, hash}` 字符串数组时才整份拒绝 ⇒ `unknown`。补断言锁住 `null` 与 `[]` 的区别（后者与声明了 chunk 的
  清单必然对不上 ⇒ `unknown`）。
- **F3 · 不可达回退不再是同步 flush。** `notifyChunkLoad` 在 `queueMicrotask` 不可用时原为同步 flush —— 那等于允许
  「渲染期更新」，正是延后通知要避免的东西。改为 `setTimeout(flush, 0)`（同样异步、同样保证在本次渲染之后）。
  真实引擎都有 `queueMicrotask`，这条不可达；**正因为不可达才更该写对**。
- **F4 · 目录级 glob。** `core/prepare.js` 的 `files` 模式校验原先只按包根匹配，`core/*.js`（以及官方的
  `lib/client.*.js` 写法）会误报 `FAIL`。改为按最后一个 `/` 拆出目录、**在该目录内**匹配（目录部分本身含通配符时
  回退为整路径匹配），并补测试：`core/*.js` 命中 `core/a.js`、不命中 `b.txt`，目录不存在仍 `FAIL`。
- **F5 · 两条降级分支补测。** ① `require.async` 缺失（loader 没有 chunk 通道）；② `HAS_REACT_LAZY === false`
  （React 无 `lazy`/`Suspense`）。各一条：页面照常渲染、该 tab 渲染可读卡片、`data-build-loaded` 保持 `none`、
  且**不发请求**（没有通道就不该发）。

---

## 123. g-046 阶段二：其余三个 tab 的渲染器迁成按需 chunk（2026-10-08，基线 `355ad3f` 工作区）

目标 g-046 阶段二：复用 g-045 已交付并验证的 chunk 机制，把展示层里**尚未进首屏**的大块继续外提。**不引入构建步骤、不新增运行时依赖、不改状态机结构。**

### 一、切分：能拆的只有三个非默认 tab

对**全部**顶层渲染函数做了闭包测算：逐个判断它是否在首屏 `renderSection` 的同步调用链上。可复现口径（本 commit 实测）：

```bash
grep -h "^ *function [A-Za-z0-9_$]*(t, m, a)" client.js client.*.js | wc -l   # ⇒ 28
#   主文件 13 + client.overview.js 4 + client.transfer.js 2 + client.advanced.js 4 + client.history.js 5
```

（签名带额外参数的变体，如 `renderDownloadRegion(t, m, a, u)`，不计入上表；阶段一 §122 沿用的「51 个」取自结构测绘卡对**全部顶层定义**的另一种统计口径，与本条命令不可互推 —— 本 commit 起以本条为准。）
结论是「按 tab 拆」只有三个候选：

| 新 chunk | 装了什么 | 行数（`wc -l`，含 shared 解构与 lazy 样板） |
| --- | --- | --- |
| `client.overview.js` | `renderOverviewPanel` / `renderSectionsView` / `renderFilters` / `sectionRow` / `renderFullView` | 577 |
| `client.transfer.js` | `renderBackupTab` / `renderTransferPanel` / `importStatusLabel` | 264 |
| `client.advanced.js` | `renderAdvancedTab` / `renderOverridesList` / `renderUpdateSetting` / `renderDownloadRegion` / `renderLayerReset` / `regionNoteKey` | 502 |

留在主文件的骨架（首屏第一帧就会走到）：`renderSection`、`renderPluginVersion`+`renderStatusDetail`、`renderStatusLine`、
`renderSession` 与作用域选择器一族（`scopeSection` / `scopeTreeElement` / `scopeGroupParts` / `pinnedSessionButton` / 两个 glyph / `scopeRowStyle` / `focusVisibleOf`；
`awk '/^    function focusVisibleOf\(/,/^    function renderSession\(/' client.js | wc -l` ⇒ 643 行）、
`renderUpdateNotice` + `renderUpdateApplyStatus`、`renderConfirm` / `renderRegionDialog`，以及默认 tab 的 `renderMinePanel`。

### 二、被否的方案（逐条给理由）

- **「我的 Prompt」(mine) 不做 chunk。** 它是设置页的**默认 tab**：第一帧就要渲染。做成 chunk 只会在首屏代码前加一次网络往返，
  并把一次失败取件变成「默认 tab 空白」。判据 2 的「打开设置页只请求主文件」正是这条。
- **无状态层（常量 / `ERROR_TEXT` / zh+en 两份字典 / token / `Fx*` 原子 / 纯函数群）留主文件。** 外提必须同时满足「首屏不因此多一次阻塞等待」与
  「共享 chunk 失败可读降级」：而 factory 是**同步物化**的，主文件渲染第一帧就需要这些值，`require.async` 只能异步 ⇒ 条件①**结构上不可满足**；
  条件②更糟——共享 chunk 失败会让**整页**既无文案表也无 token，而 tab chunk 失败只影响一个 tab（风险不对称）。
- **确认弹窗与镜像对话框（`renderConfirm` + `renderRegionDialog` + 5 个 confirm 样式常量）不做 chunk。** 它们确实「交互后才出现」，
  但那是**破坏性操作**（恢复默认 / 清空覆盖 / 立即更新）的确认面：把「点击 → 弹窗」变成一次异步取件不值得。
- `renderLayerReset` 同时被「高级」使用，`renderFilters` 只服务总览视图，`importStatusLabel` / `regionNoteKey` 各只有一个消费者 ⇒ 各随其 tab 走，
  于是三个新 chunk 之间**零依赖**：DAG 只有「主 → chunk」一个方向。

### 三、共享设施：零副本，仍是同一实例

新 chunk 需要的常量与纯函数（`LAYER_FILTERS` / `ORIGIN_FILTERS` / `OVERRIDABLE_FILTERS` / `MAX_VIEW_LINES` / `splitLines` / `highlightNodes` / `chunkDiff` /
`diffSections` / `composeSections` / `editGate` / `sectionLayer` / `regionLabelKey` / `renderStatusDetail` / `renderUpdateApplyStatus` … 共 26 个名字）
一律加进主 factory 的 `__internals.shared`（`CHUNK_FACILITIES`）后由 chunk 解构取用，**没有一份副本**。

`test/client.test.mjs` 对这个不变式做的是**双向机械校验**（独立评审意见 P3 收口后）：

- **引用侧**：chunk 的**代码行**里所有 `shared.<name>` 引用（含 `const x = shared.x`、`const { x, y } = shared`、内联 `shared.x` 三种取式）都被收集，逐个断言 `name in __internals.shared`；
- **定义侧**（反向）：`__internals.shared` 的**每一个键名**，chunk 都不得用 `const` / `let` / `var` / `function` 在本地重新声明（除非该行右侧就是 `shared.<同键>`）。这一条针对的正是「本地造一份副本」的唯一形态 —— 局部绑定会**遮蔽**共享实例，引用侧断言看不见它；
- 另加一条：不得出现 `require.async`、`require('react')` 或**任何另一个 chunk 的文件名** ⇒ chunk→chunk 依赖与第二个 React 都不可能成立。

负向对照（都实测会红、随后还原）：内联 `shared.nope` ⇒ 引用侧红；`const UI = null`（非字典形态的本地重定义）⇒ 定义侧红；`const token = {…}`、`require.async('./client.transfer.js')` 各自红。
正向对照：把 `const UI = shared.UI` 改写成 `const { UI } = shared` 仍绿（新取式被正确采集）。

**已知限制（写在文档里，不悄悄留着）**：这是**形态级**守卫，不是完整的自由变量分析（后者需要 JS 解析器，与本包「零依赖」承诺冲突）。
它覆盖评审点名的三类逃逸取式与本地副本；「chunk 引用了某个名字却忘了取用」这类错误由**运行时**兜底 —— chunk 在 vm 里以严格语义执行，
未声明的自由标识符直接抛 `ReferenceError`，打开该 tab 的测试随即变红。

### 四、验收

- `cd packages/dsh-prompt-setting && node --test` ⇒ **736 pass / 0 fail / skipped 0**（基线 731；新增 5 条：首屏零请求 + 每个 tab 只取自己的 chunk、每个新 chunk 的失败降级、
  无 `React.lazy` 时每个 chunked tab 的降级且不发请求、每个 chunk 的第三重校验（自报摘要 vs 独立读盘）、DAG 与零副本）；
- 体积（实测）：`client.js` **9584 行 / 456680 B → 8575 行 / 411979 B**（净减 1009 行 / 44691 B）；
  新增 `client.overview.js` 577 行 / 25186 B、`client.transfer.js` 264 行 / 11320 B、`client.advanced.js` 502 行 / 23237 B；
  连同 g-045 的 `client.history.js`（1163 行 / 50497 B），四个 chunk 合计 2506 行 / 110240 B，整包 11081 行 / 522219 B
  （比拆分前单文件 10747 行多 334 行：四份 chunk 的 shared 解构与 lazy 样板；换来的是三个新 tab 的渲染器整块不再进首屏）；
- `node scripts/client-chunks.mjs` ⇒ 4 项与磁盘一致；`--write` 后与仓库逐字零 diff；
- `node scripts/prepare.mjs` ⇒ **21 项通过**（`FILES-GLOB: files: client.*.js（4 项）` 与 `CHUNK-STAMPS` 绿）；
- `npm pack --dry-run --cache <可写目录>` ⇒ **29 个文件**，四个 `client.*.js` chunk 全部在包内（`README.md` 的运行提示已同步为 29）；
- 零新依赖（`dependencies: {}`）、零构建步骤（`test/host.test.mjs` 两条门禁绿）。

### 五、为什么没到「5000-6000 行」（如实说明）

阶段一给的期望是主文件降到 5000-6000 行。实测下限由**首屏同步闭包**决定，只到 8575 行 —— 因为下面每一类都**不能在首屏异步**：

| 不可搬的部分 | 为什么 |
| --- | --- |
| `PromptSettingSection`（状态机） | 唯一状态持有者，本目标明令不动 |
| 无状态层（常量 / `ERROR_TEXT` / zh+en 两份字典 / token / `Fx*` / 纯函数群） | 首屏与所有 chunk 的共同依赖（见二） |
| 首屏骨架渲染（会话选择器与作用域树 + 状态行/详情 + 版本 + 更新横幅 + 两个 overlay，不含 mine） | `renderSection` 第一帧就会走到 |
| 「我的 Prompt」面板 | 默认 tab |
| chunk 边界机制本身（g-045 与本轮） | 加载、清单、指纹、降级卡 |

各块的规模（**本 commit 实测**，命令可直接复现；行号会随后续改动漂移，命令不会）：

```bash
wc -l -c client.js client.*.js                                     # 主文件 8575 行 / 411979 B；三个新 chunk 合计 1343 行
git show 355ad3f:packages/dsh-prompt-setting/client.js | wc -l -c   # 迁移前主文件 9584 行 / 456680 B
awk '/^    function PromptSettingSection\(/,/^    function renderFailureCard\(/' client.js | wc -l  # 状态机 1898
awk '/^    function focusVisibleOf\(/,/^    function renderSession\(/' client.js | wc -l            # 作用域选择器一族 643
awk '/^    function renderSession\(/,/^    const confirmTitleStyle/' client.js | wc -l             # 会话选择器 253
awk '/^    \/\/ #region chunk boundary \(g-045\)/,/^    \/\/ #endregion/' client.js | wc -l        # chunk 边界机制 432
```

⇒ 展示层里**能搬的都搬了**：可搬集合恰是三个非默认 tab 的渲染器，它们已整块落在三个新 chunk 里（三个新 chunk 共 1343 行，其中每份手写的 shared 解构与 lazy 样板约占 60 行）。
要再降只能动上面这五类，而每一类都被判据（状态机不动、首屏只请求主文件、零行为变化）或可靠性约束挡住。

### 六、未验证项

- **真机端到端未跑**（g-045 曾用临时 `DSH_HOME` + headless Chrome/CDP）：本轮「首屏只请求主文件、打开某 tab 才请求该 chunk」的证据来自 harness 的
  `loadedChunkFiles` 序列与 `data-render-state` 断言，不是浏览器网络面板；
- 三个新 chunk 的**真机失败降级**（阻断请求）未目视，只有 harness 的 `chunkFailures` 证据；
- 「只改 chunk 不碰 `client.js` 时浏览器不换新」仍是未实测的开发期限制（g-045 已记录，本轮未变）。

### 七、收口补丁（独立评审 3 条）

- **P1 · README 文件数滞后。** `README.md` 的运行提示仍写「26 个文件」（那是 g-045 的实测）。改为**29**（`npm pack --dry-run` 实测，本次新增 3 个 chunk）。
  同时按「凡是能被 `npm pack` / `wc` 复现的都必须与实测一致」复核了本次受影响的其它数字：`CONTRACT.md` §14.2 的 `chunks` 示例（4 项）与 `client.js` 的 `CHUNK_STAMPS` **逐项一致**（文件名、hash、size，已用命令对照）；README 的「十八个套件」仍等于 `ls test/*.mjs | wc -l` ⇒ 18。
  包体 kB 不再写进文档：文档本身计入包体，写入精确值必然滞后一步（文件数不受影响，故保留）。
- **P2 · NOTES 的数字口径不可复现。** §123 原写「51 个统一签名 `(t, m, a)` 的渲染函数」—— 该数字取自阶段一结构测绘卡对**全部顶层定义**的统计口径，本 commit 实测严格签名为 **28**
  （命令与逐文件分解已写进第一节），故换成可复现口径并注明「与 51 不可互推」。§五 表里引自估算的行数（1900 / 2900 / 1830 / 393 / 450）**全部删除**，
  改为「只留理由」+ 一组**带命令的实测锚点**（`wc -l -c`、`git show 355ad3f:…`、四条 `awk` 区间计数）。
- **P3 · DAG /「零副本」断言只认一种取式。** 原断言只匹配 `^ {4}const X = shared.X;$`，`const { X } = shared`、内联 `shared.X` 都会逃逸。按评审建议改为**双向校验**：
  引用侧收集所有 `shared.<name>` 与解构取式，逐个断言键存在；定义侧反向断言「`__internals.shared` 的每个键名都不得被 chunk 本地重定义」（`const UI = null`、`const token = {…}` 这类副本正是唯一能藏住「第二份实例」的形态）。
  负向对照实测：内联 `shared.nope` ⇒ 引用侧红；`const UI = null` ⇒ 定义侧红；正向对照：`const { UI } = shared` 仍绿。
  **未做成完整的自由变量分析**（那需要 JS 解析器，与本包零依赖冲突）—— 这一限制已写进 `CONTRACT.md` §13.0 Revision 30 与本文件第二节，不悄悄留着：剩下的缺口（引用了却没取用）由运行时兜底（未声明标识符抛 `ReferenceError`，打开该 tab 的测试即红）。
- 收口后复跑：`node --test` ⇒ **736 pass / 0 fail / skipped 0**；`node scripts/client-chunks.mjs` ⇒ 4 项一致；`node scripts/prepare.mjs` ⇒ 21 项通过；`npm pack --dry-run` ⇒ 29 个文件。

## 124. DSH peer 范围纳入 0.2.1 线：新增 `>=0.2.1-0 <0.2.2-0`（2026-10-09，基线 `5f00b76` 工作区）

### 一、P0：插件在 0.2.1-alpha.2 上直接消失

- 运行时升到 **DSH 0.2.1-alpha.2** 后，原范围 `>=0.1.7-rc.2 <0.2.0 || >=0.2.0-0 <0.2.1-0` 把 **0.2.1 整条 line** 排除。
- 两个可观测后果（本机实测）：
  1. 宿主 boot 闸门跳过整个 bundle —— 日志逐字：`dsh: skipping profile bundle "dsh-prompt-setting"`；
  2. 平台**拒绝安装** —— `dsh plugin --profile web add …` 输出 `dsh: nothing was installed.` 并给出
     `dsh plugin --profile web allow-version dsh-prompt-setting@0.1.5 --dsh-version 0.2.1-alpha.2 --accept-risk`。
- 与 §100 记的 P0 是**同一机制**：闸门在任何本包代码被 import **之前**生效，所以包内自检（`reportBootCompatibility`）救不了它。

### 二、为什么必须新增分支，而不是放宽上界

§98/§99 已记：严格 `node-semver`（npm/pnpm peer 解析，**不带** `includePrerelease`）只认「**同一个 alternative 内**存在同 `[major, minor, patch]` tuple 且自带 prerelease 的比较器」。
实测（本机 `semver@7.8.5`）：

| 版本 | 原范围 | 三段式（本轮） | 只把第二分支上界放宽到 `<0.2.2-0` |
|---|---|---|---|
| `0.2.1-alpha.2` | false | **true** | **false** |
| `0.2.1` | false | true | true |
| `0.2.2-0` | false | false | false |

⇒ 「懒写」`>=0.2.0-0 <0.2.2-0` 对 `0.2.1-alpha.2` **仍然 false**（0.2.1 这个 tuple 里没有任何比较器）。故新增第三分支 `>=0.2.1-0 <0.2.2-0`，下界取该 tuple 的**最小** prerelease（§99 同一理由：白名单只认 tuple，不认排序）。

### 三、终态范围与同步点

```
"@deepseek-ai/dsh": ">=0.1.7-rc.2 <0.2.0 || >=0.2.0-0 <0.2.1-0 || >=0.2.1-0 <0.2.2-0"
```

语义：`0.1.7-rc.2` 起的全部 0.1.x、`0.2.0` 与 `0.2.1` 两行的**全部预发布 + 正式版**都在范围内；`0.2.2-0` 及以后一律出界（新 minor 未经评估不放行）。

同步点（**9 文件**）：`package.json`（权威源）、`index.js`（`DSH_PEER_RANGE_FALLBACK` + 注释；测试断言两者逐字相等）、`test/boot.test.mjs`（边界表 + 桥/上界两条形状断言）、`test/host.test.mjs`（manifest 正则）、`scripts/check-compat.mjs`（超范围样例 `0.2.1-0` → `0.2.2-0`）、`core/compat.js`（注释）、四份 README（根/包内 × 中英）+ 两个徽章（`<0.2.1-0` → `<0.2.2-0`，仍是有效集合的上下界写法）。

### 四、护栏与它给出的信号

- 桥断言：`>=0.2.x-` 比较器必须恰为 `['>=0.2.0-0', '>=0.2.1-0']`；
- 上界断言：所有 `<` 比较器必须恰为 `['<0.2.0', '<0.2.1-0', '<0.2.2-0']`；
- 所有「超范围样例」从 `0.2.1-0` 改为 `0.2.2-0`。⚠️ 本轮首跑 3 红**正是护栏在指路**：`0.2.1-0` 在新范围里变成**范围内**，于是 `boot.test.mjs` 的两条出界用例与 `host.test.mjs` 的 manifest 正则一起变红——这是「改范围必须同步改动点」的机械保障，不是障碍。

### 五、验证

| 项 | 结果 |
|---|---|
| `node --test` | **737 pass / 0 fail / 0 skip** |
| `node-semver` 实测 | `0.2.1-alpha.2` / `0.2.1` = true；`0.2.2-0` / `0.3.0` = false |
| `node scripts/check-compat.mjs` | 退出 0，结论「兼容（在已测试范围内）」 |
| 真机（临时 `DSH_HOME` + 0.2.1-alpha.2 宿主） | 装包成功；宿主日志 `skipping profile bundle` 计数 **0**；`/prompt-setting/ping` 与 `/download-region` 均 **200** |

### 六、未验证

- **未在用户主 profile 上重装验证**（那需要动他的运行环境）；本机以临时 `DSH_HOME` 等价取证。
- npm 上已发布的 `0.1.5` 仍是**旧 peer** ⇒ 用户若从 npm 装，仍需等一版发布才会带上本修复；本地 `link:` 安装则立即生效。
- 本次提交**未同步版本号**（当时仍 `0.1.5`），属于发布准备的范围；版本号随后在 §127 升到 `0.2.0`。

---

## 125. g-047：选中会话不再改写「搜索会话」输入框（Revision 31，2026-10-09，基线 `5f00b76` 工作区）

### 一、现象与报告路径

- 负责人真机反馈：在「查看范围」里**选中一个会话**后，下方「搜索会话」的输入框被**会话标题**占用，容易
  让人误以为那是搜索词。
- 复核确认这不是显示瑕疵而是**写值**：框里真的被填进了标题文本。

### 二、根因（三处调用，注释自述为设计意图）

| 调用点 | 触发方式 |
| --- | --- |
| `pickSession` | 点候选项行 |
| `useCurrent` | 点固定的「当前会话」条目 |
| Enter 分支 | 高亮某行时按 Enter |

三处都会 `setSessionQuery(sessionLabelOf(session))`，源码注释自述为 *"the box reflects the selection"*。

### 三、连带副作用（比"不好看"严重）

- 被填入的值**立即参与 `filterSessions(...)`**：列表随即按**标题**过滤，而不是按用户自己敲的词；
- 当没有任何候选行匹配时，Enter 会走 Revision 3 的「按该 id 查看」分支 ⇒ **一个会话标题可能被当成
  session id 解析**。

### 四、裁决与改动（负责人选定「保用户输入」）

- 三处写值**全部删除**：输入框**只装用户敲的内容**，列表继续被用户自己的词收窄；
- `placeholder` 恒为 `sessionSearch`（「搜索会话（标题 / 路径 / session id）」），不再是状态显示位；
- 「我在哪个范围」仍由**三处**显示承担，一处未削弱：`data-role="scope-summary-label"`、
  `data-role="session-current"` 行、pinned 条目的选中态（§13.7）；
- **「全局」与 `Esc` 保持清空行为**（回到全局 = 丢掉过滤），未做对称改动；
- 核查「版本历史」的独立作用域选择器（§13.3）**无同病**（`data-role="history-scope-search"` 的
  placeholder 是固定的 `histScopeSearch`，且 `setHistoryScope` 只在收起时清空）。

### 五、教训

**输入框不是状态显示位。** 被程序改写的值会立刻参与过滤、并污染后续解析——「让框反映选中」这类便利
设计，代价是用户失去对自己输入的掌控。契约 §13.7 与 Revision 31 已把这条写成规则。

---

## 126. DSH `0.2.1-alpha.2` 兼容评估与真机走查：两处真实缺陷（2026-10-09）

### 一、更新日志逐条对照（结论：无破坏性变更）

对照 [dsh-v0.2.1-alpha.2](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.2.1-alpha.2)
的中英两版正文，与本插件接触面相关的只有几条，且**没有**需要改代码的破坏性变更：

| 更新日志条目 | 与本插件的关系 | 判定 |
| --- | --- | --- |
| pi-ai 按模型能力处理**会话中系统提示词更新** | 本插件核心是 `ctx.systemPrompt` 段注册 + waterfall 覆盖 | ✅ 实测装配 8 段、保留段仍在**最后一位** |
| 修复「插件包元信息不可读 ⇒ **整个请求被阻断**」 | 本插件导入期要读自己的 `package.json` | ✅ 利好（0.2.0 那条会波及整个请求） |
| 更新「运行时工具、MCP 协议、图片处理和**客户端渲染依赖**」 | 本插件 inject 4 个客户端包 | ✅ 5 tab、4 chunk、交互、构建戳全部正常 |
| 新增**思考正文 Slot** + 官方 Markdown Content Factory | 本插件用 settings slot | ℹ️ 无关 |
| 新增实验性**插件 Session 状态记录接口** | 本插件自写 `history.jsonl` | ℹ️ 潜在机会（非必须） |
| agent-instructions **移除逐行 dshHome** | 影响「提示词总览」里 AGENTS.md 类段的**来源** | ℹ️ 只影响展示内容 |
| 默认 SDK profile 改**通用 AI Agent 身份** | 影响 `deployment:persona-*` 段内容 | ℹ️ 同上 |
| `working_directory` 工具（会话可切工作目录） | 本插件按 workspace 归属覆盖/历史 | ⚠️ 新能力边界：运行中切 cwd 会让归属"跳"，非 bug，记录备查 |

### 二、真机走查覆盖（临时 `DSH_HOME` + 0.2.1-alpha.2 宿主，逐项**实操**）

**真点过**：编辑 + 保存、变量替换开关、取消（放弃未保存编辑）、恢复默认（确认 + 取消）、刷新快照、
历史列表 / 翻页、点行选对比、预览弹窗（字段无段名、时间本地化）、清除对比、关闭弹窗、
**回滚（确认 + 取消）**、**整层重置（确认 + 取消）**、**导出**（文件名本地化、JSON 可解析、内容正确）、
**导入**（粘贴 → 干跑预览 → 确认 → 二次确认 → 真的写入，`origin=import` 记入历史）、下载区域下拉、
自定义镜像弹窗（非法地址红字 `rgb(236,19,19)` 且不落盘、合法地址保存）、更新开关三态、重新检查、
总览展开 / 复制。

**未覆盖（诚实记录）**：`update-apply` 的**真实安装**——npm 上 `latest` = `0.1.5` = 本地版本 ⇒ 无更新，
按钮不出现；用页面内 hook `fetch` 伪造「有新版本 9.9.9」可以走到提示条 / 立即更新 / 确认弹窗 / 取消，
但点确认后宿主的 `POST /update-apply` **自己重做了一次检查**（不走客户端 hook），据真实结果拒绝
（`no-update`）⇒ **客户端伪造骗不过服务端**。这本身是应有的安全性质；代价是真实安装链路仍需真有新版本
才能覆盖。

### 三、发现 1：中文提示「检查更新已已开启」（重复字）→ 已修（`e460d45`）

- 模板 `updateToggleSaved: '检查更新已{state}。'` 与状态值 `updateSettingOn: '已开启'` **各带一个「已」**
  ⇒ 渲染成「检查更新已已开启。」；英文侧 `Update checks are now {state}.` + `On` 本来正常。
- **修模板**（`'检查更新{state}。'`）而非改值：该值同时是「高级」tab 开关**按钮自身的文本**（
  `client.advanced.js` 直接 `t(enabled ? 'updateSettingOn' : ...)`），改值会让按钮从「已开启」退化成
  「开启」，语义变弱。
- 顺带扫过「已已 / 的的 / 了了」无其它命中。

### 四、发现 2：回滚 / 整层重置 / 导入之后编辑器仍显示旧文本 → 已修（`d6e39c9`，Revision 32）

- **现象**：三个操作的服务端、历史与装配**都已改变**（curl 逐个核实：回滚 `before 10 → after 20` 字符、
  整层重置后 `overrides: []`、导入后值真的变成目标值），但「我的 Prompt」的编辑框**仍显示操作前的文本**
  ⇒ 用户会以为「操作没生效」。
- **根因**：编辑框在草稿存在时渲染草稿（`mineText` 的取值式见 §13.1），而这三处成功后只
  `setReload(v => v+1)` 重拉数据，**没有对草稿做任何处理**；同面板的「恢复默认」(`resetMine`) 则有
  `setMineDraft(null)` ⇒ **是遗漏，不是设计**。
- **修法（负责人选定 A 口径：保守）**：新增 `settleMineDraft()`，三处成功后调用——
  - 草稿仍等于**操作前**的存储文本 ⇒ 不含用户新写的内容 ⇒ **静默丢弃**，编辑器跟随新值；
  - 草稿不同 ⇒ 属未保存工作 ⇒ **保留**，并在成功 notice 后追加 `mineDraftKept`
    （「配置已在别处更新；你编辑器中尚未保存的内容仍保留着。」）。
  §15.4 的「no path clears what the user typed」正是**第二支**的依据，也是两支必须不同的理由。
- `clearLegacy`（`legacy=true`）**刻意不入此列**：它保留保留段（§12.2），面板文本不会在编辑器背后变化。
- **验证**：新增 3 例（草稿等于旧值静默丢弃 / 草稿不等则保留并提示 / 整层重置与导入走同一对账路径）⇒
  **740 pass**；负向对照注入「未保存草稿不再被识别」⇒ 其中 **2 例红**（212/214）；真机两场景复验，
  A 场景编辑器显示回滚后的新值且**无**提示，B 场景保留 `G049-UNSAVED-DRAFT` 且 notice 带提示。

### 五、附：`data-renderer = "fallback"` 的定位（不是 0.2.1 引入，也不影响使用）

真机读到 `data-renderer="fallback"`，追查后确认**不是**本次升级造成的降级：

- `dsh-client-ui-primitives@0.2.1-alpha.2` **存在于 DSH 安装内**，但不在任何 profile 的 `node_modules`；
- 官方插件（`dsh-client-ui-skill` 等）把它放在 **devDependencies**，靠 **bundler（rolldown）内联**进产物
  ——它们的 `inject` 列表里**也没有**它；
- 本插件是**零构建手写**，无法内联，只能运行时 `require` 探测；而它从未把该包写进 `inject` / 依赖 ⇒
  **必然落空**，走自建原子（`Fx*` + `--dsw-alias-*` CSS 变量 + `font: inherit`，因此**跟随主题与字体**）。
- 判定：**设计内降级，功能不受损**（`render-state=ok`，交互全部通过；且 fallback 是自动化测试的**默认
  主路径**——harness 的 `primitives` 默认 `'throw'`，740 项断言绝大多数跑在它之下）。插件在对比弹窗里也
  自报「自绘渲染（primitives 不可用）」，不掩饰。
- 若将来要恢复官方组件渲染：把该包加进 `dsh.client.inject`——但 inject 是**硬声明**，平台不提供时可能
  让整个插件加载失败（现在探测失败只是降级），且那正是「零构建」承诺的反面。**本次维持现状。**

---

## 127. 版本号 `0.1.5` → `0.2.0`：同步点、新盲点与白名单依据（g-048，2026-10-09）

### 一、为什么是 `0.2.0`（minor）而不是 `0.1.6`

负责人 2026-10-09 决定直接提到 **`0.2.0`**：本轮有用户可感知的变化（更新检查改从 npm 读取、新增「下载
区域」、客户端按需分块、peer 范围纳入 DSH 0.2.1 线），且插件自身版本与所支持的 DSH 0.2.x 线就此对齐。

### 二、同步的「本包当前版本」

- **权威源 2 处 / 2 文件**：`package.json` 的 `version`、`index.js` 的 `PLUGIN_VERSION`；
- **`CONTRACT.md` 5 类**：§10 export 示例（`plugin.version` / `pluginVersion`）、§13.8 版本节点文案
  （`v0.1.5` → `v0.2.0`）、§13.9 ping 示例的 `version`、§17 update-check 的 **npm 与 GitHub 两个示例**
  （`current` 0.1.5 → 0.2.0；`latest` 0.2.0 → **0.2.1**、`latestTag` → `v0.2.1`、`releaseUrl` 同步——
  示例必须保持「有更新」的语义）；
- **两份根 README + 包内 README 共 8 处**：徽章 2 处；「npm 上的版本」表述 5 处改为**双写**
  （「npm `latest` 为 `0.1.5`，本仓库为 `0.2.0`，发布后两者一致」）——**发布前**写死 0.2.0 会误导按文档
  安装的人，故如实区分；
- **测试 6 个文件**：见下节。

### 三、⚠️ 本轮新盲点：fixture 里的「更新目标版本」

§121 记的盲点是 **banner 的转义正则**（`/0\.1\.4/`）；本轮暴露了**第二类**，且它是升版失败的主因：

- **现象**：改完两个权威源即跑全量 ⇒ **740 中 33 红**，集中在 `install.test.mjs`（26）、`route.test.mjs`
  （3）、`update.test.mjs`（3）、`stage2.test.mjs`（1）。
- **根因**：这些测试把**「注册表里的新版本」写死为 `0.2.0`**——在真实版本是 `0.1.5` 的年代，0.2.0 比它高，
  于是构成「有更新」。真实版本一升到 `0.2.0`，**它不再构成更新** ⇒ `check()` 答 `no-update` ⇒ 依赖
  「有更新」的全部路由用例连锁失败（首个报错 `actual: 'no-update'`）。
- **修法**：把所有**作为更新目标**的 `0.2.0` 提到 **`0.2.1`**（含 `TARBALL_URL` / `ASSET_URL` /
  `npmDocument()` / `makeTransport()` 的默认 GitHub release tag / 各测试自己的 `versions[...]` 覆盖键），
  并把「本包已经是的那版」`OLD_TARBALL_URL` 从 `0.1.5` 改为 **`0.2.0`**。
- **收敛过程**（每一轮都由测试指出下一批）：33 红 → 改 fixture 常量后 7 红 → 改 `versions[...]` 覆盖键与
  个别断言后 1 红 → 改 `body.version` 断言后 0 红。
- **下一次升版的做法**：升版后**立刻跑全量测试**，把红点当作清单；并在改 fixture 时自问
  「这个字面量是**更新目标**还是**当前版本**」——两者都要动，但方向相反。

### 四、白名单判断依据（一律未动）

- `CHANGELOG.md` 的 `[0.1.5]` 及更早历史段、`NOTES.md` 历史叙述（含 §121 的升版记录）：历史；
- `CONTRACT.md` / `core/update.js` 的**镜像实测记录**（`dist-tags.latest` = `0.1.5`、真机响应示例
  `latest:"0.1.5"`、镜像延迟表）：**当时测得的事实**，改了就是在伪造测量；
- 纯函数测试里自洽的版本字面量（`buildReleaseAssetUrl('0.2.0','0.2.0')`、
  `isNewerVersion('0.2.0', ...)`、`packumentLatest({latest:'0.1.5'})` 等）：传什么断言什么，与当前版本无关；
- `test/update.test.mjs` 的 `currentVersion: '0.1.5'`（4 处）与 `test/client.test.mjs` 的 ping/export
  **替身响应**（`pluginVersion: '0.1.5'`）：测试自己注入的假数据，不代表真实版本——`client.test.mjs:8896`
  的 banner 断言 `/0\.1\.5/` 正是匹配这个替身，故它在本轮**天然不红**；
- `core/install.js` 的「announce 旧版、install 新版」示例（§111/§121 已确立先例）。

### 五、CHANGELOG 定稿

新增 `## [0.2.0] - 2026-10-09`（中英对照），置于 `## [0.1.5]` 之前：`### Added 新增` 2 条（更新检查改从
npm 读取、下载区域）、`### Changed 变更` 2 条（客户端按需分块、peer 范围纳入 0.2.1 线）、`### Fixed 修复`
5 条（历史列表高度、历史不再列出插件注册段、搜索框被标题占用、回滚/重置/导入后草稿不刷新、重复字），
`[0.1.5]` 及更早段一字未动。

### 六、验收

| 项 | 结果 |
| --- | --- |
| `node --test` | **740 pass / 0 fail / skipped 0**（升版前基线一致，无断言削弱；中途 739/1 见第三节） |
| `node scripts/prepare.mjs` | **21 项通过**（含 `CHUNK-STAMPS` 与零运行时依赖） |
| `npm pack` | **`dsh-prompt-setting-0.2.0.tgz`**：**29 文件**、`test/` 命中 **0**、包内
`package.json.version` = **`0.2.0`**、体积 **≈636 KB**（不记精确字节数：`NOTES.md` 在 `files` 白名单内） |
| 残留自查 | `0.1.5` 只剩历史段、镜像实测记录与测试替身（逐条见第四节） |

- 环境注记（承 §121）：本机 `~/.npm/_cacache` 有 root-owned 文件，`npm pack` 需 `--cache <可写临时
  目录>`，与包本身无关。

### 七、未验证项

- `npm publish` / `git tag` / `git push` / Release 资产：**人工 gate，未做**；因此 **npm 上的 `latest`
  仍是 `0.1.5`**（README 的双写表述正为此），从 npm 安装的用户要等发布才拿到本版；
- README 徽章的 shields.io 在线渲染未目视（离线），只核对了源文本；
- 只改了表示「本包当前版本」的字面量与文档，**无产品逻辑改动** ⇒ 无行为回归面（本轮的行为改动是
  §126 的两处，已各自单独验证）。

---

## 128. g-052：冻结状态「未知」的文案改造（指代 + 不归因解释行，2026-10-10，基线 `e59b164` 隔离工作树）

### 一、要解决的问题

在「查看范围」里选中一个本进程从未激活过的会话时，状态条原样引用宿主英文实现术语
（`session "xxx" has no active agent, ...`），且只写「本会话」——用户读不出**哪个**会话，也读不出
「未知 ≠ 未冻结，仍可编辑保存」。判定逻辑（`frozenState()` 三态、宿主 `probeTarget`）**一字未改**，
改的只是呈现。

### 二、事实依据：`running` ≠ `agentAvailable`（本轮最重要的一条）

- 会话列表的 `running` 字段 = `agent.status === 'running'`，与「有没有 live Agent」
  （`agentAvailable`）**不是一回事**；
- 刚聊完的空闲会话：`running === false`，但**有** live agent ⇒ 冻结状态**可以确认**；
- 因此文案**严禁**归因成「未在运行 / 未打开 / 已结束」：用户拿列表里的 ● 标记一对照就矛盾。
  **本次文案不归因**，只解释「未知」的含义与后果。

### 三、文案决策（措辞由负责人逐字拍板，未自行改写）

- 指代统一为**「所选会话」**：`stFrozenSession` / `stUnfrozenSession` / `stFrozenUnknown` /
  `mineFrozenUnknownWarn` / `mineSavedUnknown` / `savedNoticeUnknown`（zh/en 一一对应）；
- 新增两个 key（沿用 `stFrozen*` 命名）：`stFrozenUnknownProbe`（「无法探测该会话自己的装配。」）、
  `stFrozenUnknownNotFrozen`（「这不等于未冻结；仍可编辑保存，只是不保证生效。」）；
- `stFrozenGlobal` / `stUnfrozenGlobal` 描述全局装配，**保持不动**；
- 状态条 unknown 分支：保留原有那行（含宿主 `frozenScopeReason` 英文原句，格式 ` — 原因: <原文>`），
  其下**新增两个独立 `<p>`**，样式 `fontSize: 12` + `wordBreak: 'break-word'`（第一行 `stateWarn`、
  第二行 `labelTertiary`）；两行只在 `fz.kind === 'unknown' && !fz.pending` 出现，certain 时绝不出现；
  既有 `data-warning="frozen-unknown"` 等标记原样保留，新增节点带 `frozen-unknown-probe` /
  `frozen-unknown-not-frozen` 供机器读取。

### 四、测试（`test/` 只增行：`78 insertions(+), 0 deletions(-)`）

- 新增 2 个用例：unknown 场景锁死两个新 key 的文本都出现、且整页文本**不含**「未在运行」/「未打开」/
  「已结束」；certain（frozen + unfrozen）场景锁死这两个 key 与其标记都不出现；
- 既有断言只增不减、不放宽；zh/en 键位一一对应（`client.test.mjs:1396` 的对齐测试自动覆盖）；
- 顺带撞到一个真实盲点：新注释里写了 `<p>` / `<br>` 字样，被 `host.test.mjs:448` 的
  「模块里不得出现 JSX/HTML 标签」正则（`/<[A-Za-z][^>]*>/`）判红 —— 注释改成「paragraph nodes /
  line-break element」后转绿。**教训：在 `client.js` 里连注释都不能出现尖括号标签样式。**

### 五、实测数字

| 项 | 结果 |
| --- | --- |
| `node --test` | **742 pass / 0 fail / skipped 0**，exit 0 |
| `node scripts/check-compat.mjs` | exit 0（只读诊断） |
| `node scripts/client-chunks.mjs` | **4 file(s) match the CHUNK_STAMPS manifest**，exit 0（未改 chunk，无需 `--write`） |
| `git diff --stat` | `client.js 52+/12-`、`test/client.test.mjs 78+/0-` |
| 其它 chunk | `client.history.js` / `client.overview.js` / `client.advanced.js` / `client.transfer.js` 均未引用被改 key ⇒ 无需同步 |

### 六、未验证项

- **真机目视未做**：两行新文案的换行、与告警行的间距只按邻近元素样式取值，未在浏览器里看过；
- 未改动任何判定逻辑，故无行为回归面。

### 七、复核补修：指代收口（同轮追加 commit，`45a4396` 未被 amend）

- 复核发现四处冻结文案仍在用「本会话」/ "this session"，与已统一的「所选会话」并存：
  `mineFrozenUnknownBody`（同一句里混用「选中的会话」与「本会话」，是明确缺陷）、`mineFrozenHowTo`、
  `mineSavedFrozen`、`savedNoticeFrozen`（zh/en 各 4 处）；全部统一为「所选会话」，
  `mineFrozenUnknownBody` 第二次起改用「它」，避免一句话里三次重复「所选会话」；
- **未动** `client.js:1372` 的 en "assembling this session's prompt"（变量引用段，那里的 "this session"
  含义正确）、`mineFrozenBody`（certain 正文，无「本会话」）、判定逻辑与 `CONTRACT.md`；
- 新增断言（只增行）：unknown 面板（`data-region="mine"` 子树）zh 文本不含「本会话」且含「所选会话」；
  en 面板子树不含 "this session" 且含 "the selected session"；
- `grep -n "本会话" client.js` → **0 命中**；
- 实测：`node --test` **743 pass / 0 fail / skipped 0**，exit 0（新增 1 个用例）；`check-compat.mjs`
  exit 0；`client-chunks.mjs` 4 file match，exit 0；**无既有断言硬编码旧中文串**（全绿，未放宽任何断言）；
- 补修 diff：`client.js 8+/8-`、`test/client.test.mjs 34+/0-`。

### 八、返工：解释行必须出现在首屏状态行（再追加 commit）

- **真机发现的位置错误**：负责人首屏只看到一枚 Tag「所选会话的冻结状态未知」，两行解释看不见 ——
  它们只加在 `renderStatusDetail`（「高级」tab 的详细块），而用户第一眼看到的是 `renderStatusLine`
  （`data-region="status"`，挂在主页面、紧挨「查看范围」会话选择器）。放错位置 ⇒ 改造目的落空；
- **修法**：抽出 `unknownFrozenExplanation(t, markers, styles)`，返回两行独立段落节点，**两处复用**
  （首屏 + 详细块），不复制粘贴；首屏把两行插在 Refresh 按钮之后，该容器是换行 flex 行 ⇒ 每行必须带
  `flexBasis: '100%'` 才能各自独占一行（否则会挤在 Tag 旁边）；仍只在
  `fz.kind === 'unknown' && !fz.pending` 出现；
- **标记分离**（同页出现两个相同 `data-warning` 会让 `oneBy` 唯一性断言变红）：详细块沿用
  `frozen-unknown-probe` / `frozen-unknown-not-frozen`，首屏改用 `frozen-line-probe` /
  `frozen-line-not-frozen`；
- 判定逻辑、`CONTRACT.md`、宿主 `index.js`、`mineFrozen*` 文案**未动**；`renderStatusDetail` 行为不变；
- 新增 2 个用例：unknown 场景 `data-region="status"` 子树出现两个段落节点（含 `flexBasis: '100%'`
  断言）、且详细块仍保留自己的一份；certain（frozen / unfrozen）场景该子树既无这两行也无其标记；
- 实测：`node --test` **745 pass / 0 fail / skipped 0**，exit 0；`check-compat.mjs` exit 0；
  `client-chunks.mjs` 4 file match，exit 0；`grep -c "本会话" client.js` → **0**；
  `test/` diff 仍是**纯新增**（0 删除行）。

## 129. g-054：「我的 Prompt」分层读取面缺陷（只改读取来源，2026-10-10，基线 `91fd55e` 隔离工作树）

### 一、现象（负责人实测）

工作区层写入「我的 Prompt」并保存 → 重开设置页切到用户层，文本框显示为空（未配置态）；
「历史与备份」里该内容真实存在、回滚提示成功，但编辑框依旧空。重新在用户层输入并保存，
提示成功，重进设置页仍然空。**存储面是好的，只有编辑框的读取面在撒谎。**

### 二、根因

`client.js` 的 `reservedTextOf(ovs, layer)` 从 `GET /overrides` 的 **`merged.overrides`** 里按
`name === 保留段名 && layer === 目标层` 找条目；而 `mergeLayers`（`core/overrides.js:266`）按 name
跨层去重、workspace 条目整体替换 user 条目（**空白文本也照样替换**）⇒ 工作区层存在同名保留段条目时，
`merged` 里只剩 `layer: "workspace"` 那一条，用户层的读取恒为 `null`，编辑框恒空、
`data-mine-state` 恒 `unconfigured`。写入面正常（`PUT /overrides` 直写该层文件；`/interpolate`
只改 config 顶层键，overrides 原样透传），所以呈现出「保存成功却读不出来」。

### 三、修法

`reservedTextOf` 改读**该层自己的视图**（`payload.user.overrides` / `payload.workspace.overrides`，
服务端 `userLayerView` / `workspaceLayerView` 已在同一响应里给出）。装配语义、`mergeLayers`、
`GET /overrides` 的既有字段一律未动；`merged` 仍是装配的列表（`client.advanced.js:106-131` 的
「已配置清单」继续用它，语义正确）。`null`（该层无该条目）与 `''`（该层存了空文本）的区分保持。

### 四、同类读取点排查

`grep 'RESERVED_SECTION_NAME|merged'` 遍查 `client.js` 与各 `client.*.js`：除 `reservedTextOf`
外，覆盖相关的 `merged` 只出现在 `client.advanced.js`（已配置清单，「装配是否生效」语义，正确未改）；
`client.js` 其余 `merged`（样式/props 合并）与覆盖无关。

### 五、测试（含负向对照）

- `test/route.test.mjs` 新增：两层各自 PUT 保留段（`USER MINE` / `WS MINE`），
  `GET /overrides?session=s1` → 断言 `user.overrides` / `workspace.overrides` 各是自己的文本、
  `merged` 只有 workspace 一条；无 session 时 workspace 视图为空、user 视图不受影响；
- `test/client.test.mjs` 新增 2 例，夹具 `layeredOverrides` 用**真实 `mergeLayers`** 生成 `merged`
  （分层视图各带自己的条目）：默认 user 层显示 `USER MINE` 且 `data-mine-state=idle`，切 workspace
  显示 `WS MINE`、切回仍是 `USER MINE` 且零写入；另一例 user 层 `''` + workspace 层非空时，
  user 层不被 workspace 文本顶替；
- 顺带修正 g-027 那条**手写「双层同名 merged」**夹具（真实服务端产不出），改为 `mergeLayers` 生成，
  用例原意（取消只清本层草稿）不变；另有 5 处「用 merged 冒充该层已存文本」的旧夹具同步改为分层真源；
- **负向对照**：把 `reservedTextOf` 临时改回 merged 写法 →
  `node --test --test-name-pattern="g-054|g-027 client: 「取消」 only drops" test/client.test.mjs`
  = **2 fail**（新用例 + g-027 层用例），恢复分层实现后转绿。

### 六、文档同步

`CONTRACT.md`：§3 补一句「`user`/`workspace` 是两层各自的真源、`merged` 是装配的列表」；§13.1 把
「read from the `merged` list」改为「读该层自己的视图」；新增 **Revision 33** 记录（无 wire 变更）。

### 七、实测数字

| 项 | 结果 |
| --- | --- |
| `node --test test/*.test.mjs` | **748 pass / 0 fail / skipped 0**，exit 0（基线 745 + 新增 3；~36s） |
| `node scripts/client-chunks.mjs` | **4 file(s) match the CHUNK_STAMPS manifest**，exit 0（未改 chunk 文件，无需 `--write`） |
| `git diff --numstat` | client.js `20+/12-`、CONTRACT.md `34+/4-`、test/client.test.mjs `135+/24-`、test/route.test.mjs `42+/0-` |

### 八、未验证项 / 风险（如实报告）

- 未在真实浏览器 + 真实 Host 下目视复现（本树只跑离线测试）；
- **另有一条与本次缺陷无关、但可复现的「已输入文本变空」路径**（只读探针证据，未在本轮修）：
  `mineKey` 含 `sessionArg`（`client.js:7287`），输入之后若 `sessionArg` 变化（会话数据到达 /
  「查看范围」切换），草稿失配、编辑框回落到该层 stored；此时点保存，PUT body 的 `section.text`
  就是空串。探针实测：sessionArg 由 `s2` 变 `global` 后框值 `""`、状态 `unconfigured`，保存请求为
  `{"layer":"user","section":{"name":"prompt-setting:custom-prompt","action":"replace","text":""}}`。
  宿主写入面本身不吞文本（`validateOverride` 接受空串并原样落盘），故工作区层那两条 `textLen=0` 的
  history 与 `text:""` 是「提交了空文本」，不是存储或装配丢文本。修法（新 attempt）方向：草稿键不应
  绑定 scope，或 scope 变化时迁移当前框内容。
## 130. g-056：草稿键绑定「写入目标」而非「查看范围」（Revision 34，2026-10-10，基线 `91fd55e` 隔离工作树）

### 一、现象（探针实测，非推测）

- 输入未保存文本 → 把「查看范围」从 `s2` 切到 global ⇒ 编辑框值 `""`、`data-mine-state="unconfigured"`；
  此时点「保存」，实际发出 `PUT /prompt-setting/overrides`，body 为
  `{"layer":"user","section":{"name":"prompt-setting:custom-prompt","action":"replace","text":""}}`
  —— **提示保存成功、写入空文本**（工作区层 `history.jsonl` 两条 `textLen=0` 记录的可行解释之一）。

### 二、根因

- 草稿键 `mineKey = ${mineLayer}|${sessionArg}`（`client.js`），编辑框显示
  「草稿 key 命中 → 草稿，否则 → 该层已存文本」；
- `sessionArg` / `mineLayer` 一变（会话数据到达、切范围、切层）key 立即失配，编辑框**静默回落**到
  已存文本（通常 `""`），而「保存」发的是编辑框当前所见 ⇒ 写空且报成功。**与 g-054（读取面读跨层
  merged）是两个独立缺陷**：g-054 修完，这条路径依然存在。

### 三、键该绑什么：`targetFor`/`workspaceRootFor` 核实结论

- `index.js:2589` `if (layer === 'user') return { path: userConfigPath(), root: null }` —— **完全忽略
  session**，整个 profile 只有一份用户层文件 ⇒ user 层草稿**不含会话身份**；
- `index.js:2585-2607` workspace 层走 `workspaceRootFor(sessionId)` →
  `workspaceRegistry.list()` 里 `sessionIds.includes(sessionId)` 的 `owner.path` →
  `workspaceConfigPath(root)`；**同一 workspace 内任何 session 解析到同一份文件** ⇒ 决定写哪份文件的
  是 workspace root，不是会话；客户端 `wsSeat.items`（`useWorkspaces` 的 `WorkspaceView.path`，
  `client.js` `decodeWorkspaces`）就是同一个字段，两侧命名同一目录；
- ⇒ 键定为 `user` / `workspace|<workspaceRoot>`；只有在该 session 不属于任何已列出 workspace
  （或 workspace hook 降级）时才退化为 session id —— 这是**更窄**的身份，只会让两份草稿看起来不同，
  绝不会让一份草稿被当成另一个写入目标的。

### 四、方案：A（键绑写入目标）+ C（fail-safe 兜底），否掉纯迁移（B）

- **A**：`mineDraftKeyOf(layer, sessionArg, workspaceRoot)` / `workspaceRootOfSession(items, sessionId)`；
  同 workspace 内切会话、user 层任意切范围，草稿**留在框里**（判据 1 主路径，也是负向对照的死穴）；
- **C**：另立 `mineForeignDraft`（draft 存在但 key 不匹配且含非空文本）—— 面板渲染
  `data-warning="mine-draft-elsewhere"`（带 `data-mine-draft-scope` / `data-mine-draft-chars`）与
  「放弃那份草稿」按钮（`data-action="mine-drop-foreign-draft"`，纯本地、不写数据），`saveMine` 在
  发请求**之前**直接阻断并给 `mineSaveBlockedDraftElsewhere` notice ⇒ 判据 2「绝不静默写空」；
- **否掉 B（作用域变化时把草稿迁移到新 key）**：跨 workspace 迁移会把 A 工作区的文本带进 B 工作区的
  文件，等于凭空发明一个写入目标；迁移只在「同一写入目标」内才有意义，而那种情形 A 已经天然覆盖
  （键根本没变）。故 B 只保留其可见性部分（提示）；
- **作用域归属的读法**：草稿里存**结构化** `scope: {layer, session}`，文案在 `renderMinePanel` 内用
  `mineScopeNameOf(t, …)` 现算 —— 组件自身渲染路径**不得调用 `t`**（`t` 可能就是坏的那个，必须落到
  失败卡），这是既有测试「a throw while building the tree renders a failure card」钉住的约束；
- 「归属」读的是**草稿记录的作用域**而不是当前视图，所以切范围后标签不会漂移（测试钉住它仍报
  `Alpha three`）；
- 「取消」（g-027）语义未动：仍只清当前写入目标的草稿、仍不发请求、仍只在 `dirty` 时可点。

### 五、改动

- `client.js`：新增 `workspaceRootOfSession` / `mineDraftKeyOf` / `mineScopeNameOf`（模块级纯函数）；
  `mineKey` 改由写入目标派生并新增 `mineDraftHere` / `mineForeignDraft` / `mineTextSource`；`saveMine`
  增加发请求前的阻断分支；`setMineText`/`saveMine` 写入草稿时带 `scope`；`renderMinePanel` 增加外来草稿
  警告块（含放弃按钮）、草稿归属行、编辑框 `data-mine-text-source`；zh/en 各 4 条文案；
- **未动**：`reservedTextOf`（g-054 正在改它）、`mergeLayers`/装配/插值/存储、`data-*` 冻结标记的名字
  与数量、既有测试（纯新增）、版本号、CHANGELOG；
- `CONTRACT.md`：新增 Revision 33 块 + §13.1 正文两处就地修订（草稿键 = 写入目标；外来草稿的可见提示
  与阻断）；**无 wire 变更**。

### 六、测试（`test/client.test.mjs` 纯新增 4 个用例，0 删除行）

- `switchScopeTo(page, id|null)`：真点「更改」→（必要时展开分组）→ 点会话行 / 「全局」；
- 用例 1：workspace 层输入 → 切到**同 workspace 的另一会话** ⇒ 框内文本仍在、`data-mine-text-source="draft"`、
  归属标签仍报输入时的 `Alpha three`；保存 body 的 `text` = 用户输入、`session` = 新会话；
- 用例 2：user 层输入 → 切「全局」→ 再切 `a2` ⇒ 文本仍在；保存 `layer="user"`、`text` = 用户输入；
- 用例 3：workspace 层输入 → 切到**另一个 workspace** ⇒ 框显示该目标已存文本（`stored`）、警告块给出
  作用域与字数、点保存 **0 次写请求** + error notice；切回原会话文本仍在；点「放弃那份草稿」后警告消失、
  保存放行；
- 用例 4：切层（user↔workspace）⇒ 另一层的文本不被借用、警告块点名用户级、保存被阻断、切回后草稿仍在；
- **负向对照（决定性）**：临时把 `mineDraftKeyOf` 改回旧写法 `${layer}|${sessionId}`（其余不动）⇒
  `node --test --test-name-pattern='g-056' test/client.test.mjs` = **2 pass / 2 fail**（用例 1、2 变红）；
  恢复后 = **4 pass / 0 fail**。

### 七、实测证据与未验证项

- `node --test test/client.test.mjs` exit 0；首版 `node --test test/*.test.mjs` = **749 pass / 0 fail / exit 0**
  （基线 745 + 新增 4；返工后见 §八）；`node scripts/client-chunks.mjs` = 4 file match，exit 0（无需 `--write`）；
- **未验证（UNVERIFIED）**：真机目视（切换范围时警告条与归属行的视觉、按钮位置）未做，只做了离线渲染断言。

### 八、返工：评审 R1/R2/R3（第二个 commit）

评审总判 PASS（判据 1–6 全满足），但报出**本次修复新引入**的假阳性 R1，同批处理 R2/R3；三处都用同一处改动（草稿从「单槽」改成「按写入目标的小映射」）解决：

- **R1（假阳性，必须修）**：保存成功时按 §13.1/g-050 刻意**保留**草稿；旧判定（「draft 存在且 key 不匹配」）于是把这份**已保存**的草稿当成「别处未保存内容」⇒ 切到另一个写入目标就出现假警告（评审实测 `scope=用户级`、`chars=11`、`writeDelta=0`）并误阻断保存。**新判定**：其它 target 的草稿仅当**同时**不满足以下任一弃权条件时才算未保存——(a) 文本等于本次要写入的文本；(b) 文本等于该草稿的 `baseline`（本页上次**写入**该 target 的文本，保存成功时记录）；(c) 文本等于该草稿**自己那个 target** 的已存文本。**分层真源**：(c) 的新 helper `layerReservedTextOf` 读 `payload[layer].overrides` 的保留段，**不读 `merged`**（`reservedTextOf` 未动，g-054 仍在改它）；
- **跨 workspace 的取舍（写进契约）**：草案所属 target 是**另一个 workspace** 时，本次请求从未读过那份文件，(b)/(c) 都不可判定 ⇒ 按「possibly unsaved」保守提示（`draftTargetTextOf` 返回 `known:false`）。理由：对可能已保存的文本多提示一次是可容忍的误差，把它**静默覆盖**不是；同时「草稿文本 === 当前框里显示的文本」这一明显误报已由 (a) 排除；
- **R2（基线同样存在，非回归）**：草稿改为**按写入目标的小映射** `mineDrafts: {key: {text, scope, baseline}}`。在一个 target 键入不再替换另一个 target 的草稿（旧单槽语义下第一个草稿会被静默覆盖）；切回仍见原文；
- **R3（基线同样存在，非回归）**：所有本地清理由 `dropMineDraft(key)` 承担——「取消」、「恢复默认」、g-050 对账、「放弃那份草稿」各清**一个** target，`resetMine` 不再 `setMineDraft(null)` 静默清掉别处草稿；
- **新增用例 3 个**（`test/client.test.mjs` 纯新增）：R1＝保存成功 → 切到另一写入目标 ⇒ 无 `data-warning="mine-draft-elsewhere"`、`data-mine-text-source="stored"`、保存真的发出写请求；R2＝两个 target 各自输入后互不覆盖、往返都能取回；R3＝user 层「恢复默认」确认后，workspace 层草稿仍在（`dirty`）；
- **负向对照（3 组，各自红）**：把 R1 三条弃权条件整块回退 ⇒ R1 用例 1 fail；把 R2 的写入改回替换整张表 ⇒ R2 用例 1 fail；把 R3 改回 `setMineDrafts({})` ⇒ R3 用例 1 fail；恢复后 g-056 全 7 用例 pass；
- **文档**：`CONTRACT.md` 新增 Revision 34 块（集成时由主管顺延；g-054 保留 33）补登记 `data-mine-drop-scope` 与 warning 节点上的 `data-mine-draft-scope`/`data-mine-draft-chars`，并写明「一 target 一草稿 + 只有未保存内容才报 + 已保存草稿永不算未保存」；§13.1 正文同步；
- **踩坑留痕**：注释里写 `workspace|<root>` 字面量会触发 `test/host.test.mjs` 的「无 JSX / 无构建」断言（`/<[A-Za-z][^>]*>/`），已改写为 `workspace:` + root；全量因此从 751/752 恢复为 752/752；
- **返工后实测**：`node --test test/client.test.mjs` exit 0；`node --test test/*.test.mjs` = **752 pass / 0 fail / exit 0**（首版 749 + 新增 3）；`node scripts/client-chunks.mjs` = 4 file match，exit 0；未动 4 个 chunk、版本号、CHANGELOG；
- **仍未验证（UNVERIFIED）**：真机目视（警告条/归属行的视觉与位置）未做。
- **集成期（主管）**：Revision 编号由 33 顺延为 **34**（g-054 保留 33）；合并后 dev 全量测试由主管复跑。

---

## 131. g-055：把「查看范围」收成「我的 Prompt」块的头部（视觉分组 + 文案，方案 B，2026-10-10，基线 `91fd55e` 隔离工作树）

### 一、要解决的问题与评估结论

负责人反馈：设置页里「查看范围」和「我的 Prompt」在功能上算一个块，交互上却显得分裂。只读评估
（上下文卡片 `card-62ffb6fa`）结论：**分裂 = 层级归属错位**，不是状态重复 —— `sessionArg` 是页面级
状态，被三类消费者共用：①页面取数（snapshot / overrides）；②写入目标（mine 三处写动作、
advanced 整层 reset、backup 导出/导入 `?session=`）；③标签文案；而它的卡片渲染在 tab 栏**之上**，
读起来像全页面设置。逐 tab：mine 真正依赖；overview 无关系；history 已由 g-038 独立；
**backup / advanced 真依赖却看不见**（最刺眼的裂口）。

方案对比后负责人选定 **方案 B**：页面级位置与唯一改入口都不动，用**视觉分组 + 文案**把它收成
「我的 Prompt」块的头部。不做 A（搬进 tab，作废 §13.0「every tab shares」）、不做 C（各 tab 多实例，
与 g-038 冲突）、不做 B+（不给 backup/advanced 加只读范围行，另议）。

### 二、实现（只改 `client.js` 主入口，含复核轮 1，相对基线 `121+/4-`）

- 新增分组容器 `data-region="prompt-block"`（新函数 `renderPromptBlock`），把既有 scope 卡片包进去：
  一行新文案 `promptBlockNote`（「这个范围决定「我的 Prompt」写到哪一层；改范围只在这里。」），
  其下才是 `data-region="session"` 卡片。**块内不放标题**（复核轮 1 的裁决，见 §七）：`mineHeading`
  只由 mine 面板渲染一次，避免同一标题同屏出现两次；
- 卡片本身**一字未动**：折叠行为、`data-region="session"`/`"scope-summary"`、`data-scope-open`、
  `data-action="scope-toggle"`、`data-role="scope-summary-label"|"-hint"` 全部原样、仍各恰好一次
  （折叠态仍只有一个子节点 ⇒ 首屏预算断言不变）；
- mine 面板内新增**只读**写入目标行（`data-region="mine-target"`，`data-mine-target-layer` /
  `data-mine-target-scope`），文案 `mineTargetNote`（「写入目标：{layer}；查看范围：{scope}」）——
  面板内**没有**第二个改范围入口；
- 两半共享同一条视觉规则（`promptBlockBandStyle`：3px 左边线 + 12px 内缩），scope 卡片与 mine 面板
  在视觉上读作同一块的上/下半；
- scope 名称抽成**一个定义** `scopeName(t, m)`，摘要行与只读行共用，避免两处漂移；
- 新增 i18n 键 2 个（`promptBlockNote` / `mineTargetNote`），zh/en 一一对应。

### 三、禁项与未碰的东西

scope 未搬进 tab、未做多实例、`historyScope*`（`historyScopeQuery` / `data-region="history-scope"` /
`histScopeHint`）未动；装配、存储、插值语义未动；`data-*` 冻结标记的名字/数量/语义未动；
`.dsh-graph/` 未动；**未改任何 chunk 文件**（`client.history/overview/advanced/transfer.js` 零改动）
⇒ 指纹无需重算。文档只做措辞级补充（CONTRACT §13.0/§13.7、NOTES 本节、README×3），版本号与
CHANGELOG 未动。

### 四、测试（`test/client.test.mjs` 只增行）

- 新增 2 个用例：①分组收口用例：容器包含 scope 卡片；块仍在 `data-region="tabs"` 之前（页面级、
  仍在 tab 栏之上）；冻结标记各恰好一次、降级提示至多一次；**反向断言**——全树 `h3` 且文本为
  `mineHeading` 的标题**恰好 1 个**且就是 mine 面板自己的标题（复核轮 1）；面板内只读行随
  `sessionArg`（选 a1）与 `mineLayer`（切 workspace）同步变化；只读行内无 `button`（无第二个入口）；
  ②`declaredHeight` 自身的口径用例（复核轮 2，轮 3 扩充）：px 行高按字面、无单位行高按 fontSize
  倍数、无行高时按一行 slack、3 值 margin 只取上下、padding/margin **长手**（单侧 / 双侧 /
  覆盖简写 / 非长度不清零）；
- **首屏几何离线预算**（复核轮 1 补、轮 2 收紧）：新增 `chromeAboveTabsPx(tree)` +
  `declaredHeight(node)` + `declaredLinePx(style)`（纯声明样式折算：padding/margin +
  lineHeight/fontSize/minHeight + flex 行取最高子、列按堆叠加 gap），把 `data-region="tabs"`
  **之前**的全部 chrome 纳入断言。轮 2 三重收紧：
  - **紧预算**：`CHROME_BUDGET_PX = 220 + CHROME_SLACK_PX`（`CHROME_SLACK_PX = 4`，即本修订实测
    220 + 4px 舍入），并保留硬天花板 `CHROME_FIRST_SCREEN_CEILING_PX = 900 − 30 − 560 = 310`；
    轮 1 的 310 上限太松（加回一整行 26–28px 标题仍绿），轮 2 起任何结构性增长都会红；
  - **差值定价**「块预算 ≥ note + 卡片」在轮 1 是恒真式（两边同源）；轮 2 改为对**同一棵树剔除
    note 后的对照树**取差值，并写死数字：`chrome − chrome(withoutNote) == 24`（note 行 18 + 块内
    gap 6）。注：折叠态 scope 卡片预算断言（`collapsedScopeHeight` 70px ≤ 80px）原样保留；
  - **无单位行高**：`lineHeight: 1.5` 这类值按 `fontSize × 1.5` 计（<4 视为倍数，否则视为 px），
    避免轮 2 指出的约 16px 低估；
- EN 扫描同步登记（只增）：`promptBlockNote`、`['mineTargetNote', {layer, scope}]` 进 copy 清单；
  `data-region=prompt-block` / `data-region=mine-target` / `data-role=prompt-block-note` 进
  `EN_REQUIRED_MARKERS`（复核轮 1 要求移除 `data-role=prompt-block-heading`）；既有断言只增不减、
  未放宽；
- `test/client.test.mjs` diff（相对基线，含复核轮 2）：`316+/1-`，那 1 行删除只是把单行 `copy:`
  数组改写为多行，属只增登记。

### 五、实测数字

| 命令 | 结果 |
| --- | --- |
| `node --test test/client.test.mjs` | **221 pass / 0 fail / skipped 0**，exit 0（基线 219 + 新增 2） |
| `node --test test/*.test.mjs` | **747 pass / 0 fail / skipped 0**，exit 0（全量基线 745 + 新增 2） |
| `node scripts/client-chunks.mjs` | **4 file(s) match the CHUNK_STAMPS manifest**，exit 0（未改 chunk，无需 `--write`） |
| `node --test test/client.test.mjs`（scope 几何日志） | `collapsed「查看范围」= 70px budget (80px)`，未变 |
| `node --test test/client.test.mjs`（chrome 几何日志） | `above the tab bar = 220px (tight 224px, hard ceiling 310px)`，「我的 Prompt」块 = 80px |

### 六、未验证项

- **真机 1440×900 目视未做**（本执行无浏览器）：分组视觉（3px 左边线、note 行与卡片的间距）与首屏
  几何需主管真机复核；离线可断言的部分（scope 卡片 70px ≤ 80px、tabs 之前 chrome 220px ≤ 紧预算
  224px、note 差值 24px、块内只有两项、标记唯一、标题唯一）已由测试钉住。

### 七、复核轮 1（独立评审）返工

评审结论：无 BLOCK、总判 UNVERIFIED；三条返工全部落实（同一个 worktree / 分支，新 commit）：

1. **去掉重复标题（评审判定必须修）**：删掉 `renderPromptBlock` 里的 `h('h3', …, t('mineHeading'))`
   与 `data-role="prompt-block-heading"`，并移除 `EN_REQUIRED_MARKERS` 里的对应登记；容器、3px 色带
   与 note 全部保留，note 的色从 `labelTertiary` 提到 `labelSecondary`（块不再有标题，绑定改由这句话
   承担）。测试改为**反向断言**：全树 `h3` 且文本 `=== mineHeading` 的节点恰好 1 个且属于 mine 面板。
   负向对照：把删掉的块头 `h3` 加回去 ⇒ 该断言立刻变红（`exactly one「我的 Prompt」heading`）。
   理由：同屏两个同名同级标题既削弱「一个块」的观感，也让屏幕阅读器的 heading 列表重复列出同一项，
   与本次目标的意图相反；
2. **首屏几何离线预算（评审风险 #1）**：新增 `declaredHeight` / `chromeAboveTabsPx`（口径与既有
   `collapsedScopeHeight` 一致：只读声明样式，不用布局引擎），把 tabs 之前的全部 chrome 纳入断言，
   上限 310px（900 − tab 栏 30 − tab-panel 可见 560）；实测 220px。同时断言块预算 ≥ note 行 + 卡片
   预算，因此新增块内容不可能再「绕过全部断言」；
3. **CONTRACT §13.0 措辞对齐**：第三项改为「the **「我的 Prompt」block whose header is the session
   selector every tab shares**」，并删去 §13.7 段落里「块头用 `mineHeading`」的表述，改为「块本身
   没有标题，`mineHeading` 只由面板渲染一次」；仍不加 Revision、不改既有语义。

### 八、复核轮 2（增量评审）返工：让预算断言真的咬得住

评审判定轮 1 的三条「成立性」问题（仍是 UNVERIFIED、无 BLOCK），本轮全部修掉 —— 共同病因是
**断言与实现同源/余量过大 ⇒ 没有约束力**：

1. **紧预算（评审：310px 上限加回一整行标题仍绿）**：`CHROME_BUDGET_PX` 从
   `900 − 30 − 560 = 310` 改为 **224**（本修订实测 220 + 4px 舍入），并保留 310 作为注释里的硬天花板
   `CHROME_FIRST_SCREEN_CEILING_PX`。自证（两轮实验）：
   - 把块头 `h3`（`mineHeading`）原样加回 ⇒ 先红在唯一性断言（`exactly one「我的 Prompt」
     heading`，轮 1 已证）；
   - 加回一行**异名**标题（让唯一性断言保持绿）⇒ 紧预算断言**自己**红：
     `the chrome above the tab bar budgets 248px, over the tight 224px budget`。
   数字来源：那行 22px 行盒 + 块内 6px gap = 28px ⇒ 220 + 28 = 248 > 224；
2. **无单位行高（评审：`lineHeight: 1.5` 被当成 1.5px，低估约 16px）**：新增 `declaredLinePx(style)`：
   无单位值 <4 视为 fontSize 的倍数（`1.5 × 12 = 18`），≥4 视为 px；fontSize 缺失时按 22px slack 行
   缩放。新增一条**专门钉住该 helper 的用例**（px 行高 / 数字倍数 / 字符串倍数 / 无行高默认 /
   无 fontSize 的倍数 / ≥4 的裸数 / padding 上下各一次 / 3 值 margin 只取上下）。
   自证：把倍数分支临时改成 `>= 0.1`（等于退回「当 px 用」）⇒ 该用例红：
   `a unitless line height multiplies the font size`；还原后复绿；
3. **恒真断言（评审：块预算 ≥ note + 卡片 由同一函数算出，删 note 变红其实来自 `oneBy` 存在性）**：
   删掉该恒真式，改为**差值型**断言 + 结构性断言：
   - 结构：`elementChildren(block)` 的 `data-role`/`data-region` 序列**恰为**
     `['prompt-block-note', 'session']`（块内多任何一项即红）；
   - 差值：新增 `withoutPromptBlockNote(tree)`（同一棵树的浅拷贝，只剔除 note），断言
     `chrome − chrome(withoutNote) === 24`（写死：note 行 18 + 块内 gap 6）—— 低估 line box 的
     helper 不可能满足这个数字；
   - 紧预算断言排在这三条**之前**，确保「结构性增长」报的是预算本身，而不是下游某个唯一性检查。

### 九、复核轮 3（增量评审）返工：堵住长手这个唯一口子

评审第 11 / 第 4 条，两点，**只动测试侧**（`client.js` 本轮仍零改动；`renderPromptBlock` 结构、
note 文案与提色、CONTRACT 措辞、冻结标记、chunk、版本号/CHANGELOG 全未动）：

1. **长手（longhand）垂直属性支持**：`declaredVerticalBox` 原先只读 `padding` / `margin` 简写 ——
   评审实测 `paddingTop: 6` 这类长手会让 chrome 悄悄 +6px，而预算仍绿（简写 +6px 会被拦）。现改为
   **简写与长手都读、长手覆盖它那一侧**（与 CSS 同规则），解析不成长度的长手值（如 `'auto'`）
   保留简写值，避免把一侧静默清零。新增 5 条断言：单长手、双长手、长手覆盖简写（padding）、
   长手覆盖简写（margin）、非长度长手不清零。自证：把长手分支临时改坏（退回只读简写）⇒ 该用例红
   `a padding longhand is counted`；还原后复绿（`grep` 确认 4 处长手读取全在）；
2. **slack 具名化**：原来的字面量 `4px` 提为 `CHROME_SLACK_PX`，
   `CHROME_BUDGET_PX = 220 + CHROME_SLACK_PX`，注释写明「抬高预算只能是对这个数字的显式、
   可 review 的改动，不能是别的改动的副作用」；硬天花板
   `CHROME_FIRST_SCREEN_CEILING_PX = 900 − 30 − 560 = 310` 及其兜底断言保留。
- **集成期（主管）**：本节编号由 §129 顺延为 **§131**（g-054=§129、g-056=§130）；合并后 dev 全量测试由主管复跑。

## 132. g-057：保留段空值语义 —— 任一层写空＝该层不声明（Revision 35，2026-10-10，基线 `4543918` 隔离工作树）

### 一、现象（真机数据，非推测）

本机 `~/.dsh/prompt-setting/overrides.json` 的用户层持有保留段 `prompt-setting:custom-prompt` 的
`action: "replace"` 文本（当时实测 **384 字**，UTF-8 796 字节；该文件随后被负责人编辑为 343 字），而本工作区
`.dsh-prompt-setting/overrides.json` 持有同名条目 `text: ""`。结果是件反直觉的事：**用户层那 384 字
在本工作区的任何会话里从未生效**，而且没有任何提示——面板两个层各显示自己的文件（g-054），装配却把
保留段写成了空串。

### 二、根因

`core/overrides.js` 的 `mergeLayers` 按 `name` 跨层去重，**谁在列表里谁就赢**：工作区层条目**整体替换**
用户层条目，`text: ""` 的空条目也照样算「这一层宣布了值」。于是 `merged` 只剩工作区那条空文本 ⇒
`applyOverrides` 把保留段的 text 覆写成 `""` ⇒ 用户层的 384 字被一句"空"覆盖掉。「条目存在」被当成了
「这一层已表态」，而事实是「这一层没写东西」。

### 三、语义（负责人 2026-10-10 裁决，范围只限保留段）

- 解析保留段时逐层看 `用户层 → 工作区层`，顺序与优先级**不变**（工作区层**非空**仍覆盖用户层），但
  **空值＝该层不声明**，不参与该段取值；
- 用户层非空 + 工作区层空 ⇒ 生效用户层文本；两层都空 ⇒ 该段**不在** `merged` 里，什么都不施加，保留段
  保持注册时的空文本（§15.2「零贡献」不变：未配置与两层都空在渲染上字节一致）；
- **只适用保留段**：其它段（含「空文本＝显式置空某段」这一既有能力）与 `action: "hide"`（显式声明，按
  校验根本不带 `text`）**一字不变**。

### 四、空值判定口径（写进代码注释与契约）

`statesNoReservedText`：`name` 严格等于 `prompt-setting:custom-prompt` **且** `action` 严格等于
`replace` **且** `text` 为 `undefined` / `null` / 缺字段 / `String(text).trim() === ''`（故 `""`、`"   "`、
`"\n\t"` 都算空）。限定 `replace` 是关键：`hide` 不带 `text`，若把"缺 text"一律当空，就会把一次显式隐藏
静默撤销；保留段的 `append` 本来就被写侧拒绝（`core/custom.js`），不在此重新解释。

### 五、实现（只动 `core/overrides.js`，49 行改动）

- 新增 `import { CUSTOM_SECTION_NAME } from './custom.js'`（保留段名唯一真源，避免字面量漂移）；
- 新增 `statesNoReservedText(override)` 谓词；
- `toOverrides(config, layer)` 在打 `layer` 标记前 `.filter()` 掉"不声明"的保留段条目。放在**每层各自**
  的组装步骤（而不是合并循环里）是关键：一条层的空值规则因此在「只有一层」和「两层都有」时行为一致，
  也自然覆盖「工作区层独有空条目」的情形（旧行为会把它带进 `merged` 并施加一次无意义的替换）；
- **调用点核对（全部自动获得新语义，无需逐点改动）**：
  - `index.js:1199` `refreshVariables()` 探针 = `mergeLayers(emptyConfig(), null)`，无保留段条目 ⇒ 不受影响；
  - `index.js:2244/1531/1532` `resolvedFor()` = 真实回合的解析入口（user+workspace 或 user+null）⇒ 生效；
  - `index.js:2493` `handleSnapshot()` 的 override 探针 ⇒ 生效（`effective.sections` 因此反映新语义）；
  - `index.js:2569` `GET /overrides` 的 `merged` ⇒ 生效。`merged` 的定义本就是「装配会应用的那份列表」
    （§3），所以它如实变化是**期望行为**，不是新的 wire 字段；
  - 未动 `client.js` 的 `reservedTextOf`（g-054 分层读取）、g-056 的草稿键与写空防护、以及 `applyOverrides`
    本身——「空＝不声明」在合并层就消化掉了，写侧不需要配合改动。

### 六、测试（合成用例 5 个：纯函数层 3 + 装配结果层 2，0 删除行）

> **原则（评审 R1 后确立）：`node --test` 套件不得读取开发机上的任何文件。** 测试只使用测试装置写进**临时
> 目录**的合成夹具；真机核对改由只读 dev 脚本承担（见 §七(c)），于是"文件缺失/形状不同 ⇒ 恒绿不计数或假红"
> 这两类问题在仓库里不再可能。

- `test/overrides.test.mjs`（+3，纯函数层）：① 用户文本 A + 工作区 `""` ⇒ 结果 `layer: 'user'`、文本 A，
  且 `applyOverrides` 真的把 A 写进段落；② 反向后工作区 B 生效、两层都空 ⇒ `overrides` 为空、`changed: false`；
  两层非空仍按原优先级被工作区覆盖；③ `""` / `"   "` / `"\n\t "` / `null` / `undefined` / 缺 `text` 六种
  拼法逐条断言「不会清空另一层」「单独存在时零贡献」；④ **兼容性显式断言**：`hide` 仍隐藏、保留段/普通段的空
  `append` 仍追加、**普通段空文本仍显式置空且工作区层仍覆盖**（防止将来误扩大适用范围）；⑤ **口径边界
  （评审 R2）**：`text: 5` 这类非字符串值**不算**空值，条目保留并仍赢得同名冲突——与契约"trim 只作用于
  字符串"逐字对齐；
- `test/route.test.mjs`（+2，装配结果层，全部为合成夹具）：⑤ 两层配置经测试装置写进**临时目录**的两份真实
  文件 + snapshot handler ⇒ `effective.sections` 该段 `text = 'USER MINE'`、`overrideLayer = 'user'`、
  `applied = true`、`rendered` 以该文本结尾，且 `GET /overrides` 的 `merged` 只有用户层那条、
  `workspace.overrides` 仍显示自己文件里的空条目（g-054 分层视图不受影响）；⑥ 工作区非空仍覆盖 + 两层都空
  ⇒ `applied: false`、`overrideLayer: null`、不出现空段进入渲染；
- **负向对照（决定性）**：临时把 `statesNoReservedText` 首行改成 `return false;`（其余全不动）⇒
  `node --test test/overrides.test.mjs test/route.test.mjs` = **121 pass / 4 fail**，变红的正是 ①②③⑤ 四个
  g-057 用例（③⑤ 是断言级失败，⑤ 的装配层实测 `actual: [ 'workspace' ], expected: [ 'user' ]`，即工作区
  那条空文本确实"赢"了）；恢复后 = **125 pass / 0 fail**。

### 七、真机数据证据（走宿主自己的代码路径，但在测试套件之外）

`/prompt-setting/*` 路由需鉴权（401），不能用 curl 取。改用**宿主自己的纯函数核**读**真实落盘文件**：
`validateConfig(真实 JSON)` → `mergeLayers(userConfig, workspaceConfig)` → `applyOverrides([{保留段, text:''}])`。
仓库根经 `git rev-parse --git-common-dir` 解析，故在 worktree 内跑也能读到主树的那份文件；**全程只读**。

**（a）改动生效时的瞬时快照（2026-10-10，修复后、提交前）**：

```
[g-057 真机证据] user= /Users/ricardo/.dsh/prompt-setting/overrides.json
                ws=   /Users/ricardo/Documents/办公/dsh-prompt-setting/.dsh-prompt-setting/overrides.json
                wsText= ""  mergedLayers= [ 'user' ]  userChars= 384  userUtf8Bytes= 796  effectiveChars= 384
```

即：工作区层是空文本时，合并结果只剩**用户层**那一条，装配后的 `effective` 段落文本 **384 字**，与用户层
文件逐字相等——修复对象是真实数据，不是构造的 fixture。这正是"用户层 384 字在空工作区条目下重新进入装配"。

**（b）踩坑留痕：真机文件随后被负责人改动**。首次提交后用同一套 `node --test test/*.test.mjs` 复跑出现
**1 fail**，报 `expected '' / actual '修改dsh-graph卡片的状态前…'`——负责人在这段时间里编辑了这两份文件：
工作区层的保留段从 `""` 变成了 39 字文本，用户层的 prompt 也从 384 字变为 343 字。**根因不是产品代码，
而是把"真机当时的文本"写成了断言**：真机文件是负责人的草稿空间、会变，把它钉进测试就是让全套测试依赖
外部可变状态。

**（c）评审 R1 的裁决与取舍：真机核对从测试套件里移出**。评审实测指出，即使改成"对数据恒真"的断言，
把真机读取留在 `test/` 里仍然两头都错——文件缺失时走 `assert.ok(true)` ⇒ **恒绿且不计数**（clone/CI 上
毫无约束力），文件形状不同 ⇒ **假红**。故采纳评审首选方案：

- **测试套件只保留合成夹具**。`test/route.test.mjs` 的真机用例整段删除（连同只为它引入的 `repositoryRoot` /
  `execFileSync` / `homedir` 导入），⑤⑥ 两个装配层用例本来就用测试装置的临时目录写盘，语义完全等价；
  **任何 `test/*.test.mjs` 都不再读开发机文件**；
- **真机核对改为只读 dev 脚本** `scripts/real-layers-check.mjs`（不参与 `node --test`）：默认读真机两份文件并
  打印证据，`--require-fallback` 时才要求"生产形态"（工作区层保留段为空）。工作区层非空时它**打印优先级
  结论而仍 exit 0**，故不因真机内容变化而失败；文件缺失/非法配置才 exit 1；
- **脚本自证（不改用户任何文件）**：两个只读路径可被 `DSH_PS_REAL_USER_FILE` / `DSH_PS_REAL_WORKSPACE_FILE`
  覆盖，于是在临时目录里复现"生产形态"并核对脚本自身：

```
$ node scripts/real-layers-check.mjs                      # 真机实时值（ws 层已有 39 字文本）
  ws   层保留段  : action=replace text="修改dsh-graph卡片的状态前，…" chars=39
  merged 层归属  : "workspace"    装配后文本 : chars=39
  生产形态(ws 空): 否——真机 ws 层已有非空文本
  ⇒ 工作区层保留段非空，按既有优先级覆盖用户层（Revision 35 未改优先级）   exit=0

$ DSH_PS_REAL_USER_FILE=$T/user.json DSH_PS_REAL_WORKSPACE_FILE=$T/ws.json \
    node scripts/real-layers-check.mjs --require-fallback          # $T 为临时目录副本
  user 层保留段  : action=replace chars=343
  ws   层保留段  : action=replace text="" chars=0
  merged 层归属  : "user"         装配后文本 : chars=343
  生产形态(ws 空): 是——本次修复的直接对象
  ⇒ 工作区层保留段为空，装配生效的是用户层文本（g-057 修复的直接证据）   exit=0
```

后者就是"生产形态下用户层文本重新进入装配"的可复跑直接证据（用真实用户层文本 343 字 + 合成空工作区层，
与 (a) 的 384 字同构）；`--require-fallback` 在真机 ws 非空时按设计 exit 1，故它不能被用来掩盖失败。

### 八、实测证据与未验证项

- `node --test test/overrides.test.mjs test/route.test.mjs test/integration.test.mjs` = exit 0；
- `node --test test/*.test.mjs` = **760 pass / 0 fail / exit 0**（基线 755 + 本次新增 5；过程数：修复主体提交时
  为 761，返工按评审 R1 把测试内的真机用例整段移除后为 760）；
- **"测试不依赖开发机文件"的自证**（不改用户任何文件）：把 `HOME`/`USERPROFILE` 指向**空临时目录**后复跑
  g-057 涉及的两个套件，结果与常规完全一致——

```
$ E=$(mktemp -d); HOME="$E" USERPROFILE="$E" node --test test/overrides.test.mjs test/route.test.mjs
  ℹ tests 125   ℹ pass 125   ℹ fail 0        # 与常规运行逐项相同，未读任何开发机 profile
$ E=$(mktemp -d); HOME="$E" USERPROFILE="$E" node --test test/*.test.mjs
  ℹ tests 760   ℹ pass 759   ℹ fail 1
  ✖ paths: $DSH_HOME wins, blank falls back to ~/.dsh, and cwd is never consulted
```

  空 HOME 下唯一的红是**既有**用例 `test/store.test.mjs:38`——它按设计断言"未设 `$DSH_HOME` 时回退到
  `~/.dsh`"，空 HOME 是它自己的**前置条件**，与 g-057 无关，也不属于本次改动（未删改任何既有测试）；
- `node scripts/client-chunks.mjs` = **4 file(s) match**，exit 0，未加 `--write`（本次只动 core/host/test/docs
  与一个 dev 脚本，4 个 `client.*.js` chunk 字节未变）；
- `CONTRACT.md` 新增 **Revision 35**（g-054=33、g-056=34）并在 §3 就地点明 `merged` 随之变化的性质；
- **未验证（UNVERIFIED）**：真机目视未做（本改动无 UI 面；装配层文本由 ⑤⑥ 两个合成用例经 snapshot handler
  断言，真机数据由 `scripts/real-layers-check.mjs` 复核）；未在真实 DSH 宿主里重启验证一次回合装配（宿主重启
  不可由子代理执行，属主管/负责人复核范围）；
- **风险**：只影响保留段且只影响「空 `replace`」这一种条目，两层的非空文本与所有其它段语义经既有 760 项
  测试全绿覆盖；「两层都空」与「未配置」在渲染层仍字节一致（§15.2 的零贡献断言未动）。
- **返工（评审 R2）**：`CONTRACT.md` 原写 `String(text).trim()`，实现是 `typeof text === 'string' && text.trim()`；
  对校验后的合法输入等价，但对**手改 JSON 的非字符串标量**（如 `text: 5`）有差异。**以不扩大范围为准改文档**：
  契约明确写成"trim 判定只作用于字符串；非字符串的非空值**不算**空值，原样进入段落"，并在
  `test/overrides.test.mjs` 的"六种拼法"用例里补一条断言钉住（`text: 5` 不被读作空、仍赢得同名冲突），
  实现未动。
- **集成期（主管）**：本节编号由 §131 顺延为 **§132**（dev 上 §131 已被 g-055 占用）；负向对照红点按评审实测更正为 ①②⑤⑥（原文误写 ①②③⑤）；合并后 dev 全量测试由主管复跑。

## 133. g-058：保留段支持两层叠加（「覆盖 / 叠加」模式，Revision 36，2026-10-10，基线 `8cdb4c3` 隔离工作树）

**需求（负责人 2026-10-10 裁定）**：真机用户层保留段 343 字（语言约束 + 人设），工作区层同名条目 39 字
（dsh-graph 状态提醒）。现行契约下工作区层非空 ⇒ 整体覆盖用户层，343 字不生效。负责人要求**两段都生效**，
并点名硬约束：「不要再犯之前的 bug，把用户其他地方的 prompt 给清空了」。

**裁定（不再另提方案）**：A 显式模式 —— 面板提供「覆盖 / 叠加」；覆盖＝该层文本盖掉下层（今天的行为），
叠加＝该层文本拼在下层之后；用户层在前、工作区层在后，两层都非空时中间插入一个空行，单层非空不留孤立空行。

**表示法：沿用条目既有的 `action` 字段（`replace` / `append`），`append` 在这一段上的含义是「叠加到另一层之后」。**
- 被否方案一｜新增独立字段（如 `mode`）：它要跟着合并、校验、导出、导入、UI 一起走，而 `action` 本来就表示
  「这条条目对它的目标做什么」；两个字段编码一个枚举，等于把同一个事实写两遍，迟早不一致。
- 被否方案二｜直接复用 `applyOverrides` 的 `append` 语义（把上层 `append` 原样放进 resolved）：不可行，且这是
  勘定阶段最关键的一条事实 —— `core/overrides.js` 的 `append` 是**「在 order 处插入一个全新段」**，而保留段由
  插件自注册，同名 `append` 会被记 `name-already-present` 并**跳过**，上层文本一个字都进不去。
- 与 §132（g-057）的关系：空值＝不声明的口径**从 `replace` 扩展到 `append`**（同一条 `statesNoReservedText`）。
  否则「上层选叠加但没写内容」会贡献一个空半段 + 一个分隔符，即一行没人要的空行。

**实现（4 个文件，无 wire 变更）**
- `core/overrides.js`：新增 `resolveReservedSection(userEntry, workspaceEntry)`，在 `mergeLayers` 里把两层解析成
  **一条** `replace` 条目（文本 = 下层 + `RESERVED_STACK_SEPARATOR` + 上层，分隔符就是渲染器两段之间那个
  `"\n\n"`）；`statesNoReservedText` 接受 `replace` 或 `append`；用户层自己的 `append` 没有下层 ⇒ 压平为
  `replace`（这也是它能生效的唯一形态）；手改的 `order` 在合成时丢弃。保留段的列表位置沿用原逻辑（user 层的
  槽位，否则末尾），层切换仍不重排。
- `core/custom.js`：`RESERVED_WRITABLE_ACTIONS = ['replace','append']`；保留名的 `order` 由写面直接
  `400 unexpected-order`（叠加位置不是目标索引；落盘一个会被合并核忽略的字段不如拒绝）；`hide` 仍被写面拒绝，
  但手改文件里的 `hide` 在装配层照旧生效（§132 未动）。
- `index.js`：写面**只存词、不解析** —— `PUT` 把 `append` 原样落到该层文件，叠加文本由合并核现算；
  `handleWriteOverride` 的文档写明这一分工。历史 `actionOf` 早已支持 `append`，快照早已记 `{name, action}`，
  所以导出 / 导入 / 回滚天然携带模式，无需新字段或新路由。
- `client.js`：`data-region="mine-mode"` + 两个 `data-action="mine-mode"` 按钮（`data-mine-mode-choice` /
  `data-mine-mode-active`）；区域带 `data-mine-mode`（当前显示）与 `data-mine-mode-stored`（本层已存，
  `none`＝未设置）；草稿结构加 `mode`（`updateMineDraft` 统一文本与模式两个编辑入口，`baselineMode` 记
  「本页刚写过什么」），脏判定同时看文本与模式，`settleMineDraft` / `draftTargetOf` 同步比较模式。
  只读写入目标行加 `data-mine-target-mode` / `data-mine-target-mode-stored`。**没有第二个改范围入口**（g-055）。

**硬约束｜不得清空另一层**：所有写路径的断言都以「另一层文件 SHA-256 不变」为准，且都在**真两份文件**上做：
- PUT（含切换模式后保存）：写 workspace 层后 user 文件 sha 与条目原样，切回覆盖后再验一次；
- 「恢复默认」（单名 DELETE）：只删当前层，user 文件 sha 不变、workspace 确实变了；
- import：文档只带 `user` ⇒ workspace 文件 sha 不变；
- rollback：回滚只动 user 层条目，workspace 文件 sha 不变；
- 客户端侧只能发一层：断言保存体 `Object.keys(body) = ['layer','section']`，其它层不在请求里。

**新增断言清单（10 项）**：overrides 3（叠加合成单段 / 空行与空值边界、hide 与两层都叠加 / 其它段 `append`
语义不变）＋ route 3（PUT 叠加＋装配＋切回覆盖 / 恢复默认只删本层 / 导出导入回滚携带模式）＋ custom 1
（改写：接受 `replace|append`、拒绝 `order` 与 `hide`）＋ client 4（控件读本层已存模式 / 未设置≠显式覆盖 /
切叠加变脏且保存体带模式 / 取消恢复已存模式且草稿按目标隔离）。既有测试只就地改写了 4 条**有意变更**的断言
（保留段 `append` 由 `400 unsupported-action` 变成可写；`order` 由「写面不再接受」变成 `400 unexpected-order`），
未删改削弱任何其它断言。

**负向对照（两组，实测）**
- (a) 回退叠加：把 `mergeLayers` 的保留段合成改成永远直取上层条目 ⇒ **4 红**
  （`g-058 mergeLayers` ×3 + `g-058 PUT` 叠加 ×1），其余 361 项仍绿；
- (b) 回退写侧放宽：`RESERVED_WRITABLE_ACTIONS` 收回 `['replace']` ⇒ **3 红**
  （custom 接受度 + route 错误码矩阵 + `g-058 PUT` 叠加），其余 379 项仍绿。

**真机证据（只读，不进仓库测试）**：`node scripts/real-layers-check.mjs`（已按 g-058 扩展：用真机两层的
**文本**在内存里合成一份「工作区层选叠加」的配置，走同一条合并 + 装配核；全程不写任何文件）

```
$ node scripts/real-layers-check.mjs
  user 层保留段    : action=replace mode=replace chars=343
  ws   层保留段    : action=replace mode=replace chars=39 text="修改dsh-graph卡片的状态前，先读取它的状态再修改，避免跨级或重复操作。"
  装配后文本       : chars=39
  叠加预期(合成)   : mode=append chars=384（user 343 + 空行 + ws 39）
  叠加装配后文本   : chars=384
  ws 层模式        : replace（覆盖）——真机当前只生效一层
  ⇒ 叠加语义：成立（装配文本 = user 文本 + 一个空行 + ws 文本，单条保留段，无跳过）
  ⇒ g-058：真机工作区层当前是覆盖，故只生效一层；把该层模式改成「叠加」后，装配文本将是上面的「叠加预期」（chars=384）
exit=0
```

脚本自证（临时目录复现「真机工作区层已选叠加」形态，不动负责人文件）：

```
$ DSH_PS_REAL_USER_FILE=<tmp>/user.json DSH_PS_REAL_WORKSPACE_FILE=<tmp>/ws.json \
    node scripts/real-layers-check.mjs --require-append
  ws   层保留段    : action=append mode=append chars=39
  merged 文本      : chars=384
  装配后文本       : chars=384
  ws 层模式        : append（叠加）——真机已按 g-058 选了两段都生效
exit=0
```

**验收（单行证据）**：
- `node --test test/*.test.mjs` = **772 pass / 0 fail**（基线 762 + 本次新增 10）；
- `node scripts/client-chunks.mjs` = 4 file(s) match，exit 0，**未加 `--write`**（4 个 `client.*.js` chunk 字节未变）；
- `node scripts/prepare.mjs` = 21 项 OK。

**未验证（UNVERIFIED）**：未在真实 DSH 宿主里重启验证一次回合装配（宿主重启不可由子代理执行，属主管/负责人
复核范围）；真机工作区层当前仍写着 `replace`，所以「真机两段同时生效」的端到端形态由脚本的合成叠加证明 ——
要看到活的 384 字，需要负责人把该层切到「叠加」并重开页面（届时
`node scripts/real-layers-check.mjs --require-append` 会绿）。

**风险 / 残余**：模式是条目 `action` 的一部分，手改既存文件把保留段写成 `append` 会被读作叠加（有意为之，
已写进 CONTRACT §4.1 / Revision 36）；本次只改保留段语义，其它段 `append`＝新增段的行为未动（有对照断言）。

**评审返工（R1，2026-10-11）**
- **补上「两侧常量不许漂移」的硬断言**：`client.js` 的 `RESERVED_SECTION_MODES` 原先只有注释声称与宿主同源，
  评审实测指出没有任何测试真的引用它 —— 现在 `test/client.test.mjs` 新增一条用例，按 `CUSTOM_SECTION_NAME`
  的同一口径把两头逐元素比住：宿主 `RESERVED_WRITABLE_ACTIONS` 恰为 `['replace','append']`（契约顺序）、
  bundle 源码里那份常量与它逐元素相同、页面渲染出的 `data-mine-mode-choice` 集合与它逐元素同序、保存体
  发出的 `action` 是宿主集合里的值。**负向对照**：把 bundle 常量改成 `['replace']` ⇒ 该用例变红（连同 3 条
  依赖 append 控件的 g-058 用例，共 **4 红**）；还原后 235 项全绿。
- **更正一处自报数字**：上一轮交回报文里写「中英 l10n 各 11 键」，实测是**各 10 键**
  （`mineModeLabel / Replace / Append / HintReplace / HintAppend / Note / BottomNote / StoredNone /
  Stored / Dirty`，zh/en 对称）。本 NOTES 正文从未出现那个 11（它是报文口误），此处以实测值留痕，避免后人
  对着一个对不上的数。
- 其余一切未动：`core/overrides.js` 的合成路径、`core/custom.js` 的写侧放宽与 `unexpected-order`、
  `client.js` 的模式控件与草稿语义、五条写路径的 SHA-256 反破坏断言、契约 Revision 36、真机只读脚本，以及
  `test/client.test.mjs` 那条「有意且更精准」的 picker 断言（评审已判定）都保持原样。
- 返工后单行证据：`node --test test/*.test.mjs` = **773 pass / 0 fail**（上一轮 772 + 本次新增 1 条常量用例）；
  `node scripts/client-chunks.mjs` = 4 file(s) match（未 `--write`）；`node scripts/prepare.mjs` = 21 项 OK。
- 返工以**追加 commit** 落盘（上一轮 `b9826bd` 未 amend）：本目标第二个 commit，见 `git log --oneline`。

---

## 134. 版本号 `0.2.0` → `0.2.1`：同步点清单、盲点核对与包内文件数变化（g-059，2026-10-11，基线 `01babd3` 隔离工作树）

### 一、为什么是 patch

负责人 2026-10-11 裁定「版本号提升至 0.2.1」。本轮没有新字段、新路由或响应形状变化（保留段的
`replace|append` 是 g-058 / Revision 36 已发布语义），用户可感知变更全部来自 g-052…g-058 ⇒ 按 patch 提升。

### 二、同步的「本包当前版本」（25 处 / 9 文件，全部改为 `0.2.1`；行号为改后行号）

| 文件:行 | 原值 | 说明 |
| --- | --- | --- |
| `package.json:3` | `"version": "0.2.0"` | 权威源① |
| `index.js:187` | `PLUGIN_VERSION = '0.2.0'` | 权威源②（`host.test.mjs` 有 lockstep 断言） |
| `README.md:13` / `README_zh.md:12` | 徽章 `version-0.2.0` | 两份根 README |
| `README.md:109` / `README_zh.md:91` | `this repository is 0.2.0` / 「本仓库为 0.2.0」 | 安装段（与「npm `latest` 为 `0.1.5`」双写） |
| `README.md:338` / `README_zh.md:284` | 文档表内的同一表述 | 发布前如实区分 |
| 包内 `README.md:234` / `:239` | 同上（中 / 英） | |
| `CONTRACT.md:1633-1634` | §10 export 示例 `plugin.version` / `pluginVersion` | |
| `CONTRACT.md:3071` | §13.8 版本节点文案 `v0.2.0` | |
| `CONTRACT.md:3213` | §13.9 ping 示例 `version` | |
| `CONTRACT.md:4485` / `:4500` | §17 update-check 两个示例的 `current` | |
| `CONTRACT.md:5129-5130` | §18 install 示例 `version` / `tag`（`v0.2.0`→`v0.2.1`） | |
| `CONTRACT.md:5151-5152` | 同节拒绝示例 `releaseUrl` / `releaseLink` | |
| `test/stage2.test.mjs:1251-1252` | `pluginVersion` / `plugin.version` 断言 | |
| `test/update.test.mjs:65` / `test/install.test.mjs:70` | `OLD_TARBALL_URL`（「本包已经是的那版」） | |
| `test/update.test.mjs:989` | ping 的 `body.version` 断言 | |

### 三、⚠️ 盲点核对（本项目升版踩过两次，本轮逐类查）

1. **转义正则形态**（§121 的 banner `/0\.1\.4/`）——`grep -rn '0\\.2\\.0'` 全仓只命中
   `test/host.test.mjs:168`（**DSH peer 范围**转义正则）、`test/install.test.mjs:439` / `:633`
   （`/v0\.2\.0/`，对应同文件 `tag: 'v0.2.0'` 的纯函数夹具，与当前版本无关）与 NOTES 历史叙述
   ⇒ **本轮的「当前版本」断言没有转义正则形态**，但仍按 §127 的做法跑全量兜底。
2. **真正的盲点是 §127 记的第二类：fixture 里的「更新目标版本」**。改完两个权威源立刻跑全量
   ⇒ **773 中 33 红**（install 26 / route 3 / update 3 / stage2 1，分布与 §127 完全一致；首个报错仍是
   `hasUpdate` 由 true 变 false 的连锁）。修法：把**作为更新目标**的 `0.2.1` 提到 **`0.2.2`** ——
   `test/install.test.mjs:62`（注释）`:64` `:68` `:146` `:152` `:163-164` `:582` `:721` `:738`
   `:742-743` `:762` `:773` `:775` `:780` `:787` `:797` `:800` `:804-805` `:830` `:925`；
   `test/route.test.mjs:41` `:550-551` `:565` `:566` `:579` `:587` `:597-598` `:615`；
   `test/update.test.mjs:63` `:125-126` `:148` `:150` `:153` `:280` `:300-302` `:305` `:327-335` `:348`
   `:352` `:365` `:367` `:422` `:433-434` `:438` `:464` `:875` `:1429` `:1668`。
   **收敛**：33 红 → 改这批字面量后 **0 红**（一轮到位，没有第三类原因）。

### 四、刻意不改的白名单（逐类理由）

1. **DSH 的版本**（不是本插件版本）：`package.json:50`、`index.js:387` `DSH_PEER_RANGE_FALLBACK`、
   `core/compat.js:163/166`、`test/host.test.mjs:168`、`test/boot.test.mjs:327-389`、
   `scripts/check-compat.mjs:210`、三份 README 的前置条件；
2. **历史段**：`CHANGELOG.md` 的 `[0.2.0]` 及更早、`NOTES.md` 全部历史叙述（含 §97–§100、§127）；
3. **镜像实测记录**：`CONTRACT.md:2840` / `:4903-4925`（`dist-tags.latest` = `0.1.5`，当时测得的事实）；
4. **纯函数自洽举例**：`test/install.test.mjs:326-711`（`buildReleaseAssetUrl('0.2.0','0.2.0')`、
   `resolveInstallPolicy({ tag:'0.2.0' })`、`table.begin({ tag:'0.2.0', … })`、`MIRROR_TARBALL` 的
   `…-0.2.0.tgz`）与 `test/update.test.mjs` 的 `isNewerVersion` / `registryTarball` 举例 —— 传什么断言
   什么，与当前版本无关；表键的 `tag`/`version` 与 `ASSET_URL` 文件名**升版前就不相等**，本次保持既有
   形态，未借机改写；
5. **机制说明举例**：`CONTRACT.md:4551-4552`（dist-tag verbatim vs canonicalized）；
6. **DSH 版本快照**：`docs/prompt-variables.md:7`；
7. **测试替身**：`test/client.test.mjs` 的 ping/export 假响应与注入的 `currentVersion`（§127 先例）。

### 五、CHANGELOG 0.2.1 段的覆盖范围（与 brief 的一处事实偏差）

brief 写「本次 0.2.1 覆盖 g-050…g-058」。核对仓库事实：**g-050（回滚/重置/导入后编辑器跟随）与 g-051
（「检查更新已已开启」重复字）的修复已在 `7caa0ac release: v0.2.0` 之内**（`git merge-base --is-ancestor
7caa0ac HEAD` 成立；重复字修复 commit `e460d45` 早于 `7caa0ac`），条目也已写在 `[0.2.0]` 段。判据又要求
「不改历史段」⇒ 0.2.1 段**不重复这两条**，改为在段首注明它们随 `[0.2.0]` 发布、见上一段。0.2.1 段实际
覆盖 **g-052 / g-054 / g-055 / g-056 / g-057 / g-058**（g-053 是 worktree 清理**风险评估**，无代码、无用户
可感知变更，不写 CHANGELOG）。dev 上 21 个未发布 commit（`git log --oneline 7caa0ac..dev`）与这一范围
一一对应。

### 六、`npm pack`：29 → 30 文件

- 本机直跑 `npm pack` 会遇到 `EPERM`（`~/.npm/_cacache` 有 root-owned 文件，§121/§127 已记）⇒ 全程
  用 `--cache /tmp/ps-pack-cache --pack-destination /tmp/ps-pack-out`；
- **两个 commit 的同命令实测对照**：`7caa0ac`（v0.2.0 发布点）= **29 文件**；本次 = **30 文件**，多出的
  正是 g-057 新增的 **`scripts/real-layers-check.mjs`**（`files` 白名单含 `scripts`，见 `host.test.mjs:186`
  与 §91 的理由）。**注**：brief 说「v0.2.0 的包是 24 文件」，与实测（29）不符 —— 以实测为准；
- 包内 30 项：`package.json`、`LICENSE`、`index.js`、`client.js` + 4 个 `client.*.js` chunk、`core/` 14 个
  模块、`CONTRACT.md`、`README.md`、`NOTES.md`、`cordis.patch.yml`、`scripts/` 4 个脚本；
- 复核：包内 `package.json.version` = **`0.2.1`**；`test/` 命中 **0**；`.dsh-graph/` 命中 **0**；`prepare.mjs`
  的 `FILES-FILE` / `FILES-DIR`（含 `scripts/（4 项）`）全绿；
- **新入包脚本的路径自查**：`scripts/real-layers-check.mjs` 只用 `homedir()` 与 `DSH_PS_REAL_{USER,
  WORKSPACE}_FILE` 两个环境变量定位真机文件，`grep -nE '/Users/|/home/'` 零命中，**没有写死开发机绝对
  路径**。（`NOTES.md` 内的 `/Users/ricardo/...` 是历史实测记录，v0.2.0 起即随包，不是本次引入。）

### 七、验收（单行证据）

- 升版后 `node --test test/*.test.mjs` = **773 pass / 0 fail / skipped 0**；
- **基线对照**：`git archive 01babd3` 解到 `/tmp/ps-baseline` 跑同一命令 = **773 pass / 0 fail**
  ⇒ 升版**未增删或削弱任何断言**；
- `node scripts/prepare.mjs` = **21 项 OK**；`node scripts/client-chunks.mjs` = **4 file(s) match**，exit 0
  （未加 `--write`，4 个 chunk 字节未变）；
- **负向对照**：把 `index.js:187` 的 `PLUGIN_VERSION` 回退成 `'0.2.0'`，跑
  `node --test test/stage2.test.mjs test/update.test.mjs test/route.test.mjs test/install.test.mjs
  test/host.test.mjs` ⇒ **280 中 4 红**：`host.test.mjs` 的 lockstep 常量用例与 ping 用例、
  `stage2.test.mjs` 的 export 用例、`update.test.mjs` 的 ping-untouched 用例；还原后全绿；
- `git diff --stat` = **12 文件**，全部是版本字面量、文档与测试夹具；`core/`、`client.js`、各
  `client.*.js` chunk **零改动**，`index.js` 仅 `PLUGIN_VERSION` 一行。

### 八、未验证项

- `npm publish` / `git tag` / `git push` / 合入 `main`：**人工 gate，未做**（合入由主管复核后执行）；因此
  npm 上的 `latest` 仍是 `0.1.5`，README 的双写表述正为此；
- 徽章的 shields.io 在线渲染未目视（离线），只核对了源文本；
- 顺带修一处 §127 遗留的文档不一致：`CONTRACT.md` §17 的 npm 示例原为 `latest=0.2.1` 而
  `latestTag=0.2.0`、`tarball` 指向 `…-0.2.0.tgz`，本次三者统一为 `0.2.2`（该节字段表本就规定
  `latestTag` 与 `latest` 同版本、`tarball` 取自 `versions[latest]`）。这是**文档内部一致性修复**，
  不涉及任何实现、路由或响应字段。

## 135. g-060：「预设」功能（独立预设库 + 复用既有写面，Revision 37，2026-10-12，基线 `93b0d9e` 隔离工作树）

**需求（负责人原文）**：新增一个预设功能，用户可以添加/编辑/删除预设，可将预设应用到用户选择的工作区中，
也可取消应用预设。方案 A（负责人批准）：独立预设库 + 复用既有写面。

**数据形状**（`<DSH_HOME>/prompt-setting/presets.json`，第三个用户文件）：

```json
{ "version": 1,
  "presets": [{ "id": "...", "name": "短答", "action": "replace", "text": "...",
                "createdAt": "...", "updatedAt": "..." }],
  "applied": [{ "workspaceRoot": "/abs/path", "presetId": "...",
                "before": { "action": "replace", "text": "MINE" } | null, "appliedAt": "..." }] }
```

- **为什么是第三个文件**：`overrides.json` 在 export / import / history / snapshot 四个冻结 schema 里，
  预设不是任何一层的覆盖、也不是可移植备份，而是本机所有者的文本目录 —— 折进去等于让四个 schema 长字段。
- **被否方案**：预设随 export 走、应用走 import、取消走 history rollback —— 被 `write-locked` 收窄到保留段
  不说，「取消」还会变成一次日志回滚（可能还原用户从未有过的版本），语义扭曲。
- `applied` 每个 `workspaceRoot` 至多一条（一层只有一个保留段条目）；再次应用**替换**该条记录，即
  「取消应用」回到**最后一次应用前**的状态（一层深，刻意不是版本历史）。

**五条路由（契约 §20，Revision 37；`CONTRACT.md` §1 表 + 405 allow 文字同步）**

| 方法 | 路径 | 语义 |
| --- | --- | --- |
| GET | `/prompt-setting/presets` | 目录 + `applied` 记录；`?session=` 只用于解析当前工作区。恒 200，库坏时 `error` 字段说明 |
| PUT | `/prompt-setting/presets` | 无 `id` 新增（**Host** 铸造 id），有 `id` 编辑（未知 id ⇒ 404，绝不静默新建） |
| DELETE | `/prompt-setting/presets?id=` | 删一条；被应用的预设也允许删，**不改任何层**，记录变 orphan |
| POST | `/prompt-setting/presets/apply` | `{presetId, session}`：读该工作区层当前保留段存 `before` → 写入预设 → 记 `applied` |
| POST | `/prompt-setting/presets/unapply` | `{session}`：按 `before` 精确还原（`null` ⇒ 删掉该条目）→ 移除记录 |

**实现（6 个源文件 + 契约 + 测试）**

- `core/presets.js`（新，纯逻辑零 IO，`core/overrides.js` / `core/custom.js` 的同族）：`validatePresetInput`
  （空名 `invalid-name`、超长名 `name-too-long`、非 `replace|append` 的 `unsupported-action`、超长文本
  `text-too-large` 一律 **400**）、`normalizePresets`（宽容读取：坏条目逐条丢弃、同 root 记录去重）、
  `upsertPreset` / `removePreset`、`planApply` / `planUnapply`（快照与还原决策全在这里）、`publicPresets`
  / `publicApplied`（orphan 标记）。
- `core/store.js`：`userPresetsPath` / `readPresets` / `writePresets`，照 `preferences.json` 先例走
  `writeTextAtomic`（临时文件 + rename），坏文件**只报不写** ⇒ 写面 `409 presets-not-writable`。
- `index.js`：三个路径常量、`ROUTES` 三行、分派链三段、五个 handler。应用/取消应用**复用** `targetFor` +
  `writableConfig` + `validateConfig` + `writeConfig` + `cacheWritten`，只写保留段 `prompt-setting:custom-prompt`；
  历史记录沿用既有形状（`actionOf` + `textEntry` + `snapshotOfConfig`，`origin: "ui"`，无新枚举）。
- `client.presets.js`（新 chunk，按需加载）+ `client.js`：第 6 个一级 tab「预设」（紧跟「我的 Prompt」）、
  `tabPresets` 词条、`PresetsTabChunk` / `renderPresetsChunk`、panel 分派、四组状态与六个动作、`CHUNK_STAMPS` 重算。
- `test/presets.test.mjs`（新，19 用例）：纯逻辑 9 + 路由 10，含**负向零副作用**（每类 400/404/409 前后对
  `presets.json` 取 SHA-256）、应用后 `/snapshot` 装配含预设文本、取消应用还原为应用前 JSON 值且其它层字节不变、
  删除已应用预设后层字节不变 + orphan 标记、405 allow 清单、导出文档字段集合不变。
- `test/client.test.mjs`：既有断言同步（tab 顺序、挂载请求路径集合、tab→chunk 映射）+ 7 个新用例（按需拉 chunk、
  工作区应用状态与 orphan、保存 PUT body、编辑带 id、删除按 id、应用/取消应用 POST body、库坏 ≠ 空目录、en 词条）。

**关键裁决与残余风险**

- **应用只写保留段、取消应用还原「内容」而非字节**：层文件由 `writeConfig` 重写，键序由写入器决定
  （与既有 `PUT /overrides` 完全一致）；「还原」保证的是 JSON 值等值，用户层与其它工作区层**字节不变**。
- **两次写盘的顺序**：先写工作区层（+ 历史），再写预设库记录。库写失败 ⇒ 500，层已生效但没有撤销记录
  （残余风险，已在契约 §20.5 写明）；反序会把「没发生过的应用」记下来，更坏。
- **不做**：预设随 export 导入导出（`GET /export` 字段不变）、跨工作区批量应用、预设版本历史；
  应用与取消应用**不碰**插值开关（`before` 只快照 `{action, text}`，若预设改写开关则取消时无法精确还原）。
- **工作区枚举**：宿主无工作区列表路由（`targetFor` 强制 `?session=`），故 UI 用页面已有的 workspace seat
  （每个工作区取首个 session）构造选择器，退化时用会话列表。

**验收（单行证据，2026-10-12，worktree `.worktrees/g-060-att-01`）**

- `node --test test/*.test.mjs` ⇒ 800 通过 / 0 失败（19 套件，含新增 `test/presets.test.mjs` 19 用例）；
- `node scripts/prepare.mjs` ⇒ 21 项全绿（`files: client.*.js` 4 → 5 项）；`node scripts/client-chunks.mjs`
  ⇒ 5 个 chunk 与 `CHUNK_STAMPS` 一致；`package.json` `dependencies` 仍为空、无构建步骤。

**未验证项**

- 真机（`dsh web` 重启后对真实工作区做一次「应用 → 装配生效 → 取消 → 还原」）由主管复核执行，本轮未做；
- 契约 Revision 37 的 §20 全文为文档，仅由 `CONTRACT.md` 自身审阅，未被测试断言（沿用本项目惯例）。

### 复核轮 1 返工（2026-10-12）

- **R1（minor，已修）**：预设编辑器存在未保存改动时点某工作区的「应用」，宿主按 id 从库里取**已保存版本**
  写入工作区，页面却报成功 —— 与 g-056 同类缺陷（草稿与实际写入不一致），且 apply 改的是**层**而不是标签。
  修法：`client.js` 计算 `presetDirty`（draft 与库中同 id 已保存条目的 name/action/text 任一不一致，或该条目
  已不在库中）；工作区行的「应用」按钮 `disabled`，并以 `data-preset-apply-blocked="unsaved"` +
  `presetApplyUnsaved`（zh/en 键位对齐）说明原因；保存后自动恢复可用。新客户端用例：未保存 ⇒ 不发 POST
  且有可见提示；保存后 ⇒ 应用可用并真的发出 POST。契约 §20.9 增补该条。
- **R2（nit，已修）**：`core/store.js` 里 `readPreferences` 的 JSDoc 收尾行曾被并进函数声明（`*/export function`），
  属与本目标无关的格式噪声，已还原为原来两行；其余新增内容未动。

### 复核轮 2 返工（R3：交互重构为弹窗，2026-10-12）

负责人真机验收提两点：编辑改弹窗、应用到工作区搬到弹窗。实现要点：

- **A 编辑/新建＝弹窗**：`presetEditorDialog` 照 `renderRegionDialog` 先例（全屏遮罩 + `role="dialog"` + `aria-modal="true"`），
  `data-region="preset-editor-dialog"`；三条规则照抄：失败红字留在弹窗内专用行
  `data-role="preset-dialog-error"`（`data-preset-dialog-error=<code>`，用既有 `errorText` 本地化），失败**不关闭**，
  关闭始终显式（`data-action="preset-dialog-close"`）。保存成功才关闭。
- **B 应用＝弹窗**：列表行新增 `data-action="preset-apply-to"`（带 `data-preset-id`）打开展示目标预设名的弹窗
  （`data-region="preset-apply-dialog"`，`data-preset-dialog-preset`），工作区逐行沿用
  `data-preset-session` / `data-preset-applied` / `data-preset-orphan` / `data-preset-name` 与
  `preset-apply` / `preset-unapply` 两动作；应用/取消成功后弹窗保持打开（刷新后的状态就是读者要看的），退出是显式动作。
  tab 主体收敛为「标题 + 状态行 + 列表（每行：模式标签 / 文本预览 / 编辑 / 删除 / 应用到工作区）+ 新建/另存入口」。
- **C 草稿不静默丢弃**：新增 `presetDraftDirty`（新建草稿只要有内容，或编辑草稿与库中同 id 条目不一致）；脏时弹窗
  `data-preset-dirty="true"` + 可见提示 `data-role="preset-dialog-dirty"`，关闭按钮文案改「放弃修改」并带
  `data-preset-dirty`。应用弹窗与应用的是**库里已保存版本**（宿主按 id 取值），弹窗文案 `presetApplyToNote` 说明；
  R1 的「未保存 ⇒ 禁用应用」在两屏分离后不再适用 —— 不变量改由「草稿进不了层写入 + 草稿不会无提示消失」两条承接。
- **D 同步**：`CONTRACT.md` 新增 Revision 38 段并重写 §20.9（含新 marker、脏态与关闭语义、弹窗结构）；
  `test/client.test.mjs` 7 个用例按弹窗重写 + 新增 3 个（弹窗内应用/取消应用并保持打开、保存失败留在弹窗内且不关闭、
  空名本地拒绝零请求）；i18n 移除 `presetNew`/`presetApplyPickOne`/`presetApplyUnsaved`，新增
  `presetApplyTo`/`presetApplyToTitle`/`presetApplyToNote`/`presetDialogClose`/`presetDialogDiscard`/`presetDialogDirtyHint`
  （zh/en 键位对齐断言继续通过）；chunk 指纹 `--write` 后校验一致。
- **证据**：`node --test test/*.test.mjs` ⇒ 803 通过 / 0 失败；`node scripts/prepare.mjs` ⇒ 21 项全绿；
  `node scripts/client-chunks.mjs` ⇒ 5 个 chunk 一致。

### 复核轮 3 返工（R4：真叠加 + 二次确认 + tab 文案，2026-10-12）

负责人复验提三条：

- **1 叠加语义修正为「真叠加」（功能）**：`core/presets.js` 的 `planApply` 现在自己组合保留段文本 ——
  `replace`＝预设文本；`append`＝**层内原文 + `RESERVED_STACK_SEPARATOR` + 预设文本**（分隔符复用
  `core/overrides.js` 那个，与 g-058 跨层叠加同一个；原文为空则只放预设文本，不留孤立空行）。组合必须在
  这里发生：一层只有一条保留段 entry，合并核无法把一层与它自己叠加。**幂等**：当前文本已等于预设文本、
  或以 `SEP + 预设文本` 结尾 ⇒ 不重复追加，`plan.alreadyApplied = true`，宿主**不写层、不记 history**，
  响应带 `alreadyApplied`（页面提示「该预设已在此工作区生效，未重复叠加」）；`applied` 记录仍写入/替换
  （它才是「取消应用」可用性的来源）。`before` 快照语义不变，`unapply` 按 `{action, text}` **整体还原**
  （append 快照还原为 append，不压平成 replace）。
- **2 二次确认（复用既有 `renderConfirm`）**：列表行「删除」按钮改为只发意图（`a.requestPresetDelete`）⇒
  `setConfirm({kind:'preset-delete', id, name})`，确认后才 `DELETE`；编辑弹窗**脏草稿**时点关闭
  （`a.requestPresetDialogClose`）⇒ `setConfirm({kind:'preset-discard'})`，确认后才丢弃并关窗；非脏仍直接关。
  两个新 kind 的标题/正文走既有确认弹窗排版与按钮（g-031 约束），i18n zh/en 各补 4 键 + 幂等提示 1 键。
- **3 tab 文案**：一级 tab「预设」→「**我的预设**」（en「My presets」），契约 §13.0/§20.9、两份 README 同步。
- **契约**：新增 Revision 39 段；§20.5 写明两种模式实际写什么、幂等与 `alreadyApplied`；§20.6 写明还原含 mode。
- **测试**：`test/presets.test.mjs` 重写 `planApply` 用例（append 保留原文并追加、replace 仍替换）、新增幂等
  纯逻辑用例与路由级幂等用例（层字节不变、`history: null`、记录仍在）；`test/client.test.mjs` 删除用例改为
  确认流（取消 ⇒ 0 个 DELETE、确认 ⇒ 1 个 + 编辑弹窗随删关闭）、新增脏草稿关闭确认用例、tab 文案用例、
  幂等提示用例。
- **证据**：`node --test test/*.test.mjs` ⇒ 全绿；`node scripts/prepare.mjs` ⇒ 21/21；
  `node scripts/client-chunks.mjs` ⇒ 5 个 chunk 一致。

### 复核轮 4 返工（R5：幂等请求不得改写还原快照，2026-10-12）

**复核发现的路径**：工作区层无保留段 → 应用 append 预设 ⇒ 记录 `{before: null}`；再点一次「应用」（幂等）
时 `planApply` 用**当前内容**重算了 `before`（`{action:'append', text:P}`）并替换记录，`index.js` 又照常写回
预设库 ⇒ 之后「取消应用」按新 `before` 写回，层内容仍是 P —— 还原退化成 no-op，用户回不到最初状态。
`replace` 分支同理。

**不变量**：`before` 快照描述的是「应用发生之前」的层内容，是取消应用的唯一依据；幂等的含义正是「层没有
发生变化」，因此这次请求**不得改写记录**（「库文件字节不变」也是幂等应有的对外承诺）。

**修法（最小正确）**
- `core/presets.js` `planApply`：`alreadyApplied === true` 时**原样返回**传入的 `document`（不再 filter/push），
  `record` 返回既有记录（没有则 `null`）；`false` 时维持原行为。
- `index.js` `handleApplyPreset`：幂等时既不写层、不记 history，**也不写 `presets.json`**；响应仍带
  `alreadyApplied: true`，`record`/`appliedRecords` 报未改动的记录，`before`/`after` 如实。
- 契约：§20.5 与 Revision 39 段里「记录仍写入以保取消应用可用」的旧表述按新语义改正 —— 首次应用已留下
  记录，幂等请求不需要也不得再动它；层里本来就有该文本而没有记录时，幂等请求**不新增记录**（本次没有产生
  可还原的变更），「取消应用」的可用性按记录有无判定。
- 测试：纯逻辑用例断言幂等时 `document` 与传入文档逐字相等、`record` 等于既有记录、无记录时不新增；
  路由用例改写为「应用 → 再应用（幂等）→ 取消应用」两条路径（原本无 entry / 原本有 entry），断言层回到最初
  形态、`applied[].before` 始终是最初快照、幂等请求让 `presets.json` **字节不变**；客户端用例断言幂等之后
  「取消应用」仍可用并真的发出请求。
- **证据**：`node --test test/*.test.mjs` ⇒ 全绿；`node scripts/prepare.mjs` ⇒ 21/21；
  `node scripts/client-chunks.mjs` ⇒ 5 个 chunk 一致。

### 复核轮 5 返工（R6：确认弹窗层级 + 取消应用回到首次应用前，2026-10-12）

**1 确认弹窗被预设弹窗遮住（客户端层级缺陷）**
- 现象：`confirm-overlay` 与预设编辑/应用弹窗的 `zIndex` 都是 1000，而 `confirmCard` 先入 children、tab 面板后入
  ⇒ 同层下后入树者在上，「我的预设」tab 里点「删除」或脏草稿点「放弃修改」时确认弹窗被完全遮住（负责人实测）。
- 修法：确认弹窗 `zIndex` 显式提到 **1200**（页面最高），tab 内弹窗（自定义镜像源、历史对比、两个预设弹窗）
  保持 **1000**；两处注释都写明「确认弹窗永远高于提问它的弹窗」是约定的不变量，不再依赖入树顺序。
- 测试：新用例断言编辑弹窗 overlay=1000、确认 overlay=1200 且**严格大于**、`preset-discard` 与 `preset-delete`
  两种 kind 下确认节点在树中且两个按钮可点、应用弹窗同样 1000、既有 `mine-reset` 确认仍是 1200（规则不是
  预设专属）。

**2「取消应用」统一回到「首次应用前」（语义修正）**
- 现象：`planApply` 每次应用都用**当时**的层内容重算 `before` 覆盖旧记录 ⇒ 应用 P1 → 再应用 → 取消后
  层里仍留着 P1，「取消没生效」。
- 正确语义（Revision 40）：同一 root 的记录保存的是**首次应用前**的快照；后续应用（同预设或另一预设）
  **不覆盖 `before`**，只更新 `presetId`/`appliedAt`；「取消应用」一律回到首次应用前。
- 落地：`core/presets.js` `planApply` 非幂等分支 `before: existing === null ? before : existing.before`，
  返回值 `before` 也取记录里的快照；R5 的幂等分支（原样返回既有记录、不写层不写库）保持不变。
  `index.js` 的 apply 响应 `before` 用记录快照（§20.6 将还原的值），history 记录仍描述**本次**写入
  （`currentEntry`），两者分工写进注释。
- 契约：§20.5 增「快照是首次应用前」、§20.6 增「还原到任何预设应用之前」，并新增 Revision 40 段。
- 测试：纯逻辑 `apply(P1) → apply(P2) → unapply` 断言层回到最初、`applied[].before` 始终首次快照、
  `presetId` 已更新；路由级同样两条路径（原有 entry / 原无 entry）并断言层文件与 `presets.json` 内容；
  R5 的幂等用例继续通过。
- **证据**：`node --test test/*.test.mjs` ⇒ 全绿；`node scripts/prepare.mjs` ⇒ 21/21；
  `node scripts/client-chunks.mjs` ⇒ 5 个 chunk 一致。

### 复核轮 6 返工（R7：基准 + 应用栈模型，2026-10-12）

负责人复验三条同源：每个工作区只有**一条**记录 + 一个 `before`，所以「取消应用」只能整体回退 —— 应用两个预设
后取消，层里仍留着第一个。

**数据模型（`core/presets.js`）**
- `applied` 记录改为 `{workspaceRoot, base: {action,text}|null, stack: [{presetId, appliedAt, action, text}]}`：
  `base` ＝**首次应用前**该工作区保留段内容；层文本 ＝ `base` 与各栈项按应用顺序用 `RESERVED_STACK_SEPARATOR`
  拼接（空段不参与）；栈项额外带**写入时的 `{action,text}` 快照** —— 否则预设被删（orphan）后无法重算，也无法
  单独取消。栈空 ⇒ 记录删除、层还原 `base`（`null` ⇒ 删掉该 entry，`interpolateCustom` 一律不动）。
- `normalizePresets` **宽容迁移**旧形状 `{presetId, before, appliedAt}` ⇒ `{base: before, stack:[…]}`，缺失的文本
  快照从同 id 的库条目补；不丢数据、不因旧而丢弃整份文件。
- `planApply`：栈中已有该 presetId ⇒ 幂等（原样返回 document/record，不写层/库/历史，R5 教训继续有效）；
  否则追加栈项、重算文本与 action（取栈尾预设的 action）。`planUnapply`：**新增必填 `presetId`**，只移除该项并
  重算（栈空 ⇒ 还原 base），不在栈中 ⇒ 404 `not-applied`。
- `publicApplied` 输出 `{workspaceRoot, base, stack:[{presetId, presetName, orphan, appliedAt}]}`。

**接口（`index.js`）**
- `POST /presets/apply` 响应加 `alreadyApplied`/`base`/`stack`/`record`；幂等时三处文件都不写。
- `POST /presets/unapply` 需要 `{session, presetId}`（缺失 ⇒ 400 `missing-preset-id`，非法 id ⇒ 400 `invalid-id`，
  不在栈中 ⇒ 404 `not-applied`），响应含 `removed`/`remaining stack`/`restored`。
- `DELETE /presets` 的 `orphaned` 改为**统计栈项**（一个预设可能应用在多个工作区）。
- 契约 §20.1/§20.2/§20.5/§20.6/§20.7/§20.9 全部按栈模型重写，并新增 **Revision 41** 段。

**UI（`client.presets.js` / `client.js`）**
- 应用弹窗每个工作区行渲染**整条栈**：`data-preset-stack`、`data-preset-stack-list`，每个已应用预设一个
  `data-preset-link`（带 `data-preset-name`、`data-preset-orphan`）与**各自的**「取消」按钮
  （`data-action="preset-unapply"` + 该项 `data-preset-id` + 行 `data-preset-session`）；不再有笼统的单个「取消应用」。
- 某预设已在栈中 ⇒ 该行「应用」按钮 `disabled` 且行带 `data-preset-applied-here="true"`（不再只靠点击后的幂等提示）。
- 取消其中一项后其余段保留（重算由宿主负责）；词条新增 `presetUnapplyOne`/`presetAppliedHere`，删除不再使用的
  `presetUnapply` 与 `presetAppliedAs`，zh/en 键位对齐断言继续通过。

**测试**
- 纯逻辑：栈追加顺序与文本拼接、已入栈幂等（document 原样）、`apply(A) → apply(B) → unapply(A)` ⇒ 文本 = `base + B`
  且栈中只剩 B、`unapply(B)` ⇒ 栈空并还原 `base`（含原本无 entry ⇒ entry 消失）、旧形状迁移、orphan 仍可重算与取消。
- 路由级：同一链路（原有 entry / 原无 entry 两条路径）断言层文件与 `presets.json` 内容；负向：缺 `presetId` ⇒ 400、
  不在栈中的 presetId ⇒ 404，且两个文件字节不变；幂等请求层与库字节都不变。
- 客户端：已应用行「应用」`disabled`、每行列出全部已应用预设名、取消其一后其余名称保留、orphan 链接显示
  「来源已删除」。
- **证据**：`node --test test/*.test.mjs` ⇒ 全绿；`node scripts/prepare.mjs` ⇒ 21/21；`node scripts/client-chunks.mjs`
  ⇒ 5 个 chunk 一致。

## 136. g-061 批次 1：四项机械复用归一（Revision 42，2026-10-12，基线 `0654f26` 隔离工作树）

批次 1 只做「同形同义、回归面最小」的四项；通用实现全部落在**既有的**主入口共享面
（`client.js` `CHUNK_FACILITIES` → `__internals.shared`），不新增 chunk、不下沉 `core/`、不引依赖。

**① `layerLabel` 遗漏复用（#9）**
- `client.advanced.js` 覆盖行的层标签由内联 `t(entry.layer === 'workspace' ? 'ovWorkspace' : 'ovUser')`
  改为该 chunk **早已取用**的 `shared.layerLabel(t, entry.layer)`；内联式删除，原处不留并行副本。

**② 枚举 → i18n key 归一（#8）**
- 主入口 `regionLabelKey(id)` 与 `client.advanced.js` 的 `regionNoteKey(id)` 合为
  `regionKey(id, family)`（`family: ''` / `'Note'`），未知 id 在两族都回退「默认」；`regionLabelKey` 不再暴露，
  且**不保留别名**——别名就是同一规则的第二种拼写。
- `client.transfer.js` 的 `importStatusLabel` **保持原样**：同族不同形——前缀固定、后缀
  （`Added`/`Replaced`/`Removed`）变化且其中一个成员兼任回退，返回的还是已翻译字符串而非键；并入需引入
  「成员表 + 默认键」抽象，而变化的消费者只有一个，属为抽象而抽象。

**③ 五份 Tab 包装组件（#13）**
- 核实结论：`renderChunkTab` 与这 5 份**不等价**——前者建 `Suspense` 边界与「chunk unavailable」卡、接收
  lazy 组件；后者是 lazy 的**目标组件**，把 `{t,m,a}` 解包回位置参数。两者是一次挂载的两半，删掉 5 份会让
  `React.lazy` 失去目标组件（且需改 chunk 导出面）。
- 因此只把**重复的那一半**抽成共享工厂 `chunkTab(render, name)`：5 个 chunk 各留一行
  `const XTab = chunkTab(renderX, 'XTab');`，组件 `name` 由 `Object.defineProperty` 保持原样（React 报告不变）。

**④ 工作区推导归一（#10）**
- `historyScopeOptionsOf`（选择器形态 `value`/`label`/`workspaceId`/`sessionIds`，空列表 `{mode:'none',options:[]}`）
  与 `presetWorkspaces`（拾取器形态 `session`/`root`/`label`，空列表 `[]`）的内核合为
  `workspaceRows(wsSeat, seat, {withRoot})`（同时挂 `__internals` 供测试）；两侧 mode 判定、空值形态与字段名不变。

**测试与门禁**
- `test/client.test.mjs` 新增三条：两族 6 个键 + 未知 id 回退、`chunkTab` 的 `name` 与参数顺序、
  `workspaceRows` 两种形态 / 会话回退 / 空值；并机械断言 chunk 内无 `updateRegion…` 字面量、无 `regionNoteKey`、
  无本地 props 适配器、无内联 `'ovWorkspace'`。契约新增 **Revision 42** 段（§13 末条），§13.0 共享面段同步补规则。
- `CHUNK_STAMPS` 由 `node scripts/client-chunks.mjs --write` 重算。
- **证据**：`node --test` ⇒ 815 pass / 0 fail（基线 812 + 新增 3 条）；`node scripts/prepare.mjs` ⇒ 21/21；`node scripts/client-chunks.mjs`
  ⇒ 5 个 chunk 与清单一致。

**残留（批次 2–4 未动）**
- 批次 2 样式常量（遮罩/错误行/空态/等宽框）、批次 3 语义裁决（卡片尺寸/标题行/ghost 态/搜索/会话行按钮）、
  批次 4 chunk 引导块：本轮一行未改，候选仍以卡片为准。

## 137. g-061 批次 2：四类样式常量收敛（Revision 43，2026-10-12，基线 `00d9ef8` 隔离工作树）

批次 2 只抽「同形、消费方 ≥2」的样式常量；通用实现全部落在**既有的**主入口共享面
（`client.js` `CHUNK_FACILITIES` → `__internals.shared`），不新增 chunk、不下沉 `core/`、不引依赖。
四类各自新增一个名字：`scrimStyle` / `errorLine` / `emptyCard` / `monoTextBox`。

**① 弹窗遮罩 4 份 → `scrimStyle(zIndex)`**
- `renderConfirm`（1200）、`renderRegionDialog`（1000）、`client.presets.js` 的 `OVERLAY_STYLE`（1000）、
  `client.history.js` 的 `modalShell`（1000）**除 zIndex 外的 10 个字段**逐字相同（合计 11 键），合为一份工厂，
  层号由调用方给出。
- **zIndex 是必填参数、无默认值**：`scrimStyle(undefined).zIndex === undefined` 有断言；`renderConfirm` 的
  1200 既由源码正则（`['1200','1000']`）也由**渲染后的 overlay** 断言，不会被默认值吞掉。
- `OVERLAY_STYLE` 这个 chunk 局部名字保留（它仍被两个对话框引用），但值改为 `scrimStyle(1000)`；
  各使用点的 `key` / `data-region` / `data-history-modal` 原样。

**② 弹窗内错误行 3 份 → `errorLine(options)`**
- `region-error`（无前缀、13px、无折行）、`preset-dialog-error`（`presetFailed` 前缀、13px、折行）、
  `renderFailureCard`（`p`、`margin: 0`、`renderErrorLabel` 前缀、折行）归一；差异全部显式参数化：
  `tag` / `role` / `probe` / `code` / `text` / `fontSize` / `wrap` / `margin`。
- **探针标记与字号逐点保持**：`data-role="region-error"` + `data-region-error`、
  `data-role="preset-dialog-error"` + `data-preset-dialog-error`、失败卡的 `p` 无 `data-*`；
  三处字号都是 13（由调用方传，工厂不设默认）。
- `client.presets.js` 保留本地适配器 `dialogError(t, m)`（读 `m.presetStatus` 是该 chunk 自己的事），
  但元素由共享工厂构造；`'data-…-error': typeof` 式的本地拼装在 chunk 内已为 0 处。

**③ 空态块 4 份 → 只抽「有卡空态」子集 `emptyCard(marker, children)`**
- 真正同形的是两处：`client.advanced.js`（`div[data-empty=overrides] + cardStyle` 单文本）与
  `client.overview.js`（同容器 + `strong` + `p`）——容器与样式是共同面，卡内文本仍由调用方给。
- **另两处不并入，理由是「不同形状」而非「不同文案」**：`client.history.js` 的
  `div[data-empty=history] + metaStyle` **没有卡**；`client.presets.js` 的
  `p[data-region=presets-empty] + {margin:0, ...metaStyle}` 换了容器标签与标记族。合并任一都会改变
  读者看到的盒子，本批次不做。测试同时断言「并入的两处」与「保持不动的两处」。

**④ 等宽 / pre-wrap 文本框 5 处 → `monoTextBox(options)`**
- 共同骨架只有排版：`margin: 0`、12px、`pre-wrap`、`break-word`；盒子外观与字族全参数化且**无默认**：
  `maxHeight`（200/220/320/460）、`padding`（`4px 6px`/`6px 8px`/`8px 10px`/`10px 12px`）、
  `radius`（6/8）、`border`（`borderL1`/`borderL2`/无）、`lineHeight`（只在线读的盒子上）、
  `color`（只在非主阅读面）、`scroll`（`overflow` 或 `overflowY`）。
- **字族是三态参数**（复核返工修正）：`mono: true` 写主题等宽栈（overview 三处）、`mono: false` 写
  `'inherit'`（presets 预览，故意跟随页面字体）、**省略则该键完全不写**——history 预览框基线就**没有**
  `fontFamily` 键，`<pre>` 一直取浏览器 UA 默认。首版用 `mono: true` 把它改成 `token.mono` 是**未声明的
  视觉变化**（UA `monospace`→主题栈），测试还把它固化成了「正确」，已按复核意见改为「不设即不写」。
- `client.history.js`、`client.overview.js`×3、`client.presets.js` 各自的调用点逐点保留原值，
  渲染后的 style 与工厂输出逐字段断言（history 两处断言 `'fontFamily' in style === false`）。
- `client.history.js` 的 diff op 行只有两条折行规则、不是盒子：**保持原样**（不属于本工厂）。

**测试与门禁**
- `test/client.test.mjs` 新增四条（`// #region g-061 batch 2: the four style families`）：工厂逐字段等价性、
  「无参数 ⇒ 无值」的负向断言、每个名字的消费点计数与「chunk 内无本地副本」的机械断言，以及
  渲染级抽样（确认遮罩 1200、region 错误行、两个有卡空态、overview 三个盒子、preset 预览、history 预览两框）。
- 负向核对（改坏即红，逐条实测后已还原）：`scrimStyle(1200)→1000` 红；presets `mono:false→true` 红；
  `errorLine` 的 region `fontSize:13→12` 红；history 文本框**加回** `mono: true` 红（报「no font family is stated」）。
- 契约新增 **Revision 43** 段（§13 末条），§13.0 共享面清单同步补一句；`CHUNK_STAMPS` 由
  `node scripts/client-chunks.mjs --write` 重算。
- **证据**：`node --test` ⇒ 819 pass / 0 fail（基线 815 + 新增 4 条）；`node scripts/prepare.mjs` ⇒ 21/21；
  `node scripts/client-chunks.mjs` ⇒ 5 个 chunk 与清单一致。
- **给后续批次的坑**：`host.test.mjs` 与 `client.test.mjs` 各有一条机械断言「源码里出现 `<字母…>` 即判为
  JSX」，**注释也扫**。本批次两次踩中（`<code>` 占位符、`<pre>` 元素名），写文档性注释时别用尖括号包元素名。

**残留（批次 3–4 未动）**
- 批次 3 语义裁决（弹窗卡片尺寸/标题动作行/ghost 选中态/搜索过滤/会话行按钮）、批次 4 chunk 引导块：
  本轮一行未改。
- 明确未纳入本工厂的相邻形态：history 的 diff op 行（行内折行规则）、`client.js:2011` 的
  `font: 13px/20px mono` 输入框字体、history diff block 的 `font:` 简写盒子（用 `font` 简写会重置
  font-weight，与 `monoTextBox` 语义不同）——三者都留待批次 3 或不做。

## 138. g-061 批次 3：弹窗壳 / ghost 按钮三族 / 会话行 / 搜索比较（Revision 44，2026-10-12，基线 `a8eccce` 隔离工作树）

批次 3 五项**全部走方案 A**（只抽形状相同的骨架、每处差异留显式参数），并按负责人裁决
「**一处漂移都不修**」执行：五处与邻居不一致的数值全部原样保留，且都成为调用点的显式实参。
通用实现仍全部落在**既有的**主入口共享面（`client.js` `CHUNK_FACILITIES` → `__internals.shared`），
不新增 chunk、不下沉 `core/`、不引依赖、零构建。新增八个名字：`dialogCardStyle` / `dialogTitleStyle` /
`dialogActionsStyle` / `chipButtonStyle` / `miniButtonStyle` / `sessionRowStyle` / `normalizeNeedle` /
`matchesNeedle`。

**① 弹窗卡片 4 份 → `dialogCardStyle({width, maxWidth, maxHeight, height, overflow, gap, position})`**
- 工厂固定：`cardStyle`（border/surface/radius）+ `display:flex` + `flexDirection:column` +
  `padding:'16px 18px'` + `boxShadow:'0 12px 32px rgba(0,0,0,0.35)'`（四处逐字一致）。
- **四处现值逐点保留**：`renderConfirm`（100% / 480 / 80vh / `overflowY` / **无 gap** / 无 position）、
  `renderRegionDialog`（100% / 480 / gap 10 / **无 maxHeight、无 overflow**）、
  `client.presets.js`（100% / **520** / 80vh / **`overflow:'auto'`** / gap 10）、
  `client.history.js` `modalShell`（`min(1040px, 92vw)` / **`maxWidth:'92vw'` 冗余保留** /
  `height` 与 `maxHeight` 均 `min(82vh, 900px)` / `overflowY` / **`position:'relative'`**）。
- `overflow` 参数是**属性名**（`'overflow'` / `'overflowY'`）而非值——两种声明各自保留；`width` 是
  显式实参，不是被默认值吞掉的差异（`dialogCardStyle({width})` 之外不传就**不写键**，有负向断言）。
- confirm 的 `borderColor: stateWarn` 留在调用点，且**声明在工厂之后**（后声明者生效，与基线一致）。

**② 标题行 / 动作行 → `dialogTitleStyle({fontSize, tone, lineHeight})` + `dialogActionsStyle({align, divider, wrap})`**
- confirm：14 + warn 色 + `lineHeight 1.4`；presets：**15**（保留）+ 无 tone + 无 lineHeight。
- confirm 动作行：gap 8 + marginTop 16 + paddingTop 12 + `borderTop`（§13.5 的 top divider）；
  presets：右对齐 + **`flexWrap:'wrap'`**（保留，即使只有一个按钮）+ 无分隔线。
- **region dialog 继续直接复用 `confirmTitleStyle` / `confirmActionsStyle` 两个常量**（两处仍是同一绑定，
  有源码级 `style: confirmTitleStyle` ×2 断言）；`client.history.js` 的 head（flex 行 + 绝对定位关闭按钮）
  **结构不同、未并入**——两个工厂在该 chunk 中出现 0 次。

**③ ghost 按钮三族 → `chipButtonStyle` / `miniButtonStyle`（行族见 ⑤）**
- **chip**（radius 999、padding `3px 10px` 固定）：tabs 回退项、`pinnedSessionButton`、`session-use-input`；
  未选中文字色**各处不同**（tabs `labelSecondary`、另两处 `labelPrimary`）→ 作参数；pinned 额外的
  display/gap/opacity/outline 留在调用点。
- **mini**（radius 6 固定）：scope-more「更多」、history `sideStyle`、`pagerButtonStyle`、overview expand，
  以及 history scope 的候选行（同为 radius-6 ghost 骨架，其 buttonFill 选中态/flex/wordBreak 留调用点）。
  `lineHeight` **三处不写**（side/pager/expand，工厂**不补**，有「键不存在」断言）、scope-more 写 18px；
  pager 的 **`2px 10px`** 异类保留为显式参数。padding 四值全部逐点保留（`'2px 8px'` ×3、
  scope-more `'2px 8px 2px 20px'`、history scope 候选行 `'4px 8px'`、pager `'2px 10px'`）——评审 R3 补记。
- ⚠️ **已知事实（写进结果）**：tabs 在 `primitives` 渲染器下由宿主 `SegmentedTabs` 自绘，插件只能改
  fallback 分支——两种渲染器的观感差异**不会**因统一而消失（现状即如此）。（**g-063 第三轮起该差异已消除**：
  tab 两分支都自绘，见 §4.2；此条按当时事实留档。）

**④ 搜索比较 → `normalizeNeedle(query)` + `matchesNeedle(values, needle, {cached})`**
- `normalizeNeedle` 三个消费方（flat 过滤 / tree 派生 / history scope）；`matchesNeedle` 两个
  （session 行 / history scope 候选）。
- **两侧语义保持不同、不被归一**：sessions 侧保留 `row.haystack` 预计算缓存（`decodeSessions` 里那一次
  `join(' ')` 未动，仍有 1 处断言），history 侧保持**逐字段无缓存**。
- 工厂**自身不做 `join(' ')`**：joining 会让命中跨越字段边界，在 history 侧是**新命中**，会动
  `data-history-scope-shown` 计数与既有断言。空 query 行为不变（前者 `list.slice()` 副本、后者原数组，
  两者都有源码级断言）。`indexOf` 与 `includes` 语义等价：缓存路径保留 `indexOf`、逐字段路径用 `includes`。
- **实测两侧差异**：`one alpha`（跨 title 尾 + 下一字段头）在 sessions 侧**命中** `s1`；
  `repo a1`（跨 label 尾 + value 头）在 history 侧**不命中**，`data-history-scope-shown` 仍为 0。

**⑤ 会话行 → `sessionRowStyle({padding, hovered, focused, selected, active})`**
- 共同骨架 = `scopeRowStyle`（cursor / userSelect / hover 填充 / focus ring / radius 6）+ 12px/18px +
  左对齐 flex + `labelPrimary` + 三态填充（选中或键盘高亮 → `diffAddFill`；hover → `hoverFill`；否则透明）
  + 选中左条 `inset 3px 0 0 0` + 选中描边 `borderL2`。
- `padding` 逐点保留（tree 行 `3px 8px 3px 20px` 含 20px 缩进 / 平铺行 `4px 8px`）。
- **role / data-role / aria 一律未动**：tree 行仍是 level-2 `treeitem` + `data-role="session-row"` +
  `data-scope-parent` + `data-session-running`；平铺行仍是 `listbox > option` + `data-role="session-option"`
  （无 `aria-level`、无 tree 标记）；`session-selected-mark` 等独有标记仍在调用点；四组既有 ARIA 用例未改。
- **唯一行为变化是内部的**：`data-session-active` 平铺侧由「index 比较」改为「activeId 比较」
  （tree 侧本来就是 id 比较）。已实测两式等价（`-1` / 0 / 末行 / 越界）并做渲染级抽样
  （ArrowDown 后恰好一行高亮且为 `s1`）——这是资料中唯一的「未实测项」，现已实测。

**测试与门禁**
- `test/client.test.mjs` 新增五条（`// #region g-061 batch 3`）：`dialogCardStyle` 四调用点逐字段 +
  「无参数 ⇒ 无键」负向 + 渲染级四处卡片（confirm / region / presets 编辑器 / history 对比弹窗）；
  标题与动作行的工厂等价与渲染级（含 region 复用 confirm 常量）；ghost 三族的工厂等价、消费点计数、
  padding/radius/color/lineHeight 逐点与五个渲染点；`sessionRowStyle` 四态 + 两棵树 role/aria/data-* +
  `data-session-active` 两式等价；`normalizeNeedle`/`matchesNeedle` 正负用例与两侧语义差异。
- 负向核对（改坏即红，逐条实测后已还原）：presets `maxWidth 520→480` 红；presets 标题 `15→14` 红；
  region 补 `maxHeight:'80vh'` 红；pager `padding 2px 10px→2px 8px` 红；`matchesNeedle` 改回
  `join(' ')` 红（正是「引入新命中」那条）。
- 契约新增 **Revision 44** 段（§13 末条，含「本轮有意不修漂移」这一裁决的逐条记录），§13.0 共享面清单
  同步补一句；`CHUNK_STAMPS` 由 `node scripts/client-chunks.mjs --write` 重算。
- **证据**：`node --test` ⇒ 824 pass / 0 fail（基线 819 + 新增 5 条）；`node scripts/prepare.mjs` ⇒ 21/21；
  `node scripts/client-chunks.mjs` ⇒ 5 个 chunk 与清单一致。

**残留（批次 4 未动）**
- 批次 4 chunk 引导块：负责人已裁决**不做**（该段字节属 CONTRACT §14 指纹区，收益最小）。本轮一行未改。
- 明确未纳入本工厂的相邻形态：history diff op 行、`font: 13px/20px mono` 输入框字体、history diff block
  的 `font:` 简写盒子（§137 已记录，仍未动）；`client.history.js` 的对比卡（`...cardStyle` + 自有 gap 4）与
  `client.presets.js` 的预设卡 / 库错误框（`...cardStyle` + `gap 6` / `borderColor`）是**内容卡**而非对话框壳，
  **未并入** `dialogCardStyle`（形状不同：无工厂固定 padding/boxShadow，尺寸随内容）——三处都有计数断言。

**评审残余（g-061 批次 3，独立评审 rev-att-003-01 登记，均为不可达边界）**
- **R1｜`data-session-active` 的空 id 形态**：平铺侧改按 activeId 比较后，若某行 `id === ''` 且恰好被高亮，
  输出会是 `false` 而基线的 index 式会给 `true`。`decodeSessions` 过滤空 id，**该形态在真实数据上不可达**；
  已在测试里实测 `-2/-1/0/1/2/3/99` 与空列表逐值一致。
- **R2｜缺 `haystack` 的行**：`matchesNeedle` 的逐字段分支不跨字段匹配，而基线在缺缓存时会走 `join` 过的字符串；
  `decodeSessions` 强制写 `haystack`，`seat.rows` / `scope.rows` / `byId` 均源自它，**该分支实测不可达**。
  若将来出现缺字段行，行为会与基线不同——届时需一并复核这里。
- **R3｜记录颗粒度**：mini 族消费点计数口径（5 个工厂调用 vs 更多渲染点）曾易误读；padding 四值已如上补记。
  该族仍有的断言缺口：history scope 候选行只有源码级断言、缺渲染级——留待后续批次。

## 139. g-062：会话内「装配状态提示」（设置页可见性出口，2026-10-13，基线 `7c5b2e5` 隔离工作树）

**问题**：DSH 每个 model step 重新装配 system prompt，但「装配到」≠「送达到模型」——
`SystemPromptProjection.project()` 会去重，文本未变时**零事件**。用户改了 Prompt 却感觉没生效，
缺一个可见性出口。负责人已定口径：提示**只落设置页 UI**（不进上下文、不占 token、不改模型收到的 prompt）、
**两层都报**、**仅关键节点一次** + 设置页开关。

**落地**：新增 `core/assembly-watch.js`（纯策略、零依赖、注入时钟与上限）承载全部状态机；
`index.js` 只做宿主接线（`assembleHandler` 末尾观察、`agent/pre-step` 打 turn/step 标签、
`session/event` 折叠送达证据、`session/disposed` 清理、`GET|PUT /prompt-setting/assembly-status`）；
`client.js` 在「我的 Prompt」面板顶部渲染该块（`data-region="assembly-status"`）并读写开关。
（**g-065 已把该块移到「高级」面板顶部**，行为不变——见 §146；本节其余内容仍是当时的实现记录。）
开关复用 `preferences.json`：`core/update.js` 的 `normalizePreferences` 新增 **stated-only** 的
`assemblyNotice` 键（未声明则文件字节不变，缺省＝开），写入走同一 merge，因此不会抹掉
`updateCheck` / `downloadRegion`。

**五个实现决定（都写进了契约 §21）**

1. **首次装配优先于「变更」（第一轮口径，已被 §140 修订）**：一个会话在本 mount 的**第一次**装配即场景 A；
    ~~即使紧跟一次保存，该 write 也被静默消费~~——评审 R1 证明该口径在既有会话（`resume`）下会吞掉变更，
    §140 改为「等 header 定性、未定性前不消费」。判定「已设定但未装配到」用
   `resolved.overrides` 里的保留段文本（configured）对比插件最终返回的段文本（assembled），
   因此「段被跳过（`section-not-present`）」如实报 `empty`。
2. **送达层只认本步证据**：`system/message` 事件且 `turn`/`step` 与本 notice 对齐才结算；
   其它 step 的事件不结算。零事件（去重）＝ `unconfirmed`，正是要曝光的那个盲点。
   「HTTP 是否真的发出」插件侧不可观测，路由与页面都不声称（`basis.httpObservable:false`）。
3. **探针排除用对象身份**：`state.pendingProbe.context` 与本次 `context` 同一对象才排除——`probeTarget()`
   在会话有活跃 agent 时会带上**真实 Agent**，所以 `context.agent === undefined` 判不出来（card-e29d15f5 风险 2）。
   未作用域装配（无 session id）同路径排除，两者都计入 `counts.rejectedProbes`。
4. **有界 + 惰性结算**：每会话 6 条通知、64 个会话（LRU）、8 条写入记录；等待送达的 notice 在**读取时**
   惰性结算为 `unconfirmed`，不注册任何定时器；`session/disposed` 删除记录。
5. **fail-open**：watch 的每个方法自带 try/catch，监听器自身包错，写路径**在写成功之后**登记变更；
   任何观测异常都不可能影响用户 turn，也不会改变装配返回的段列表（有断言）。

**测试**：新增 `test/assembly-watch.test.mjs`（21 例：两层判定、首次/变更、resume 丢弃、跨 step 不误判、
超时结算、有界、开关关闭、抛错开关、畸形输入、探针计数）；`test/route.test.mjs` 新增 9 例宿主接线
（读/写路由、405、首装配两分支、变更两层、探针不进入会话记录、disposed 清理、observer-only 段不变、
`agent/pre-step` waterfall 透传）；
`test/client.test.mjs` 新增 4 例渲染（块与两层文案、`empty`/`not-read`/`waiting`/`unconfirmed`、
开关 PUT 与主机答案跟随）。既有断言的同步改动：三个 harness 的 assemble 队列改为**按事件名过滤**
（g-062 之前它们把所有 listener 当 waterfall 参与者，真实 dispatcher 是按名字路由的），
监听器数量断言 2→5、撤销计数 3→6、客户端路由白名单加 `assembly-status`。第一轮全量 `858` 例通过
（评审实测；本轮修复后为 `867`，见 §140）。

**已知边界（照实写进 UI 文案）**：装配层记录的是**本插件最终返回的段列表**，更晚注册的
`{prepend:true}` listener 仍可改写（`assemblyBasis:'plugin-return'`、`outerRewritePossible:true`）；
送达层只到 surface 事件为止。

## 140. g-062 评审修复：R1–R5 与 P2 三项（Revision 45 补记，2026-10-13，基线 `7c5b2e5` 隔离工作树，评审对象 `2edff9e`）

标题里的「评审对象」一律指**被评审的那个 commit**，不是承载修复的提交。本节记录的是对 `2edff9e`
（评审 rev-att-001-01）所提问题的修复，**承载该修复的提交是 `da8304f`**；§141 同款记法：
评审对象 `da8304f`，承载提交 `4f04259`。取证请以「承载提交」为准，勿把评审对象当作本轮证据。

独立评审在 `2edff9e` 上给出 **BLOCK**（三处实质缺陷 + 一处覆盖缺口 + 文档订正）。以下按评审项记录
**改了什么、为什么这样改、以及被否的替代方案**。

**R1｜既有会话 `resume` 下变更提示丢失（判据 2）**
- 根因：`firstSight`（本 mount 首次见到该会话）被当作「新会话」，并**无条件消费**待报的 write；
  随后 `request/header` 的 `resume` 丢弃 pendingFirst ⇒ 该变更既没被当作场景 A 报出，也被记为已消费。
- 修法：引入 `firstDecided`（新会话问题是否已答）。装配时若有待报 write 而问题未决，只**武装**
  `pendingFirst`（记 `writeSeq` 与预计算的 `readBack`），**不消费**；`initial` header 才把它判为场景 A
  并消费；非 `initial` header 立刻按**变更**产出 `prompt-change`（用候选里已存的装配证据）；若 header
  始终不来，**下一轮装配**判定为既有会话并同样产出 `prompt-change`。
- 被否：只在 header 到达时补发（若平台不追加 header 就永久丢失 —— 平台只在配置/工具/series 变化时追加）。

**R2｜`pendingFirst` 长期占用导致对齐失效 + 错误「已送达」（判据 3）**
- 修法：① `observePreStep` 改为**优先**给 `record.active`（waiting）打标签，候选仅回退；② 产生 change
  notice 时清空候选；③ 候选由「下一轮装配」兜底清理解析（不再长期残留）；④ **标签缺失即拒绝结算**——
  notice 的 `turn`/`step` 未定时，任何 `system/message` 都不结算（宁可 `unconfirmed`，绝不误报 delivered）。

**R3｜首装配送达层恒 `unconfirmed`（判据 1，事实错误）**
- 修法：`record.recentSystem` 缓存该会话最近一条 `system/message`（**无论当时有没有 notice**）；创建
  `first-assembly` notice 时若缓存事件的 `turn`/`step` 与本 notice **完全一致**即直接置 `delivered`
  （含 `surfaceOp` / `seq` / `textMatched`）。缓存按 turn/step 匹配而非「最近」，异 step 的缓存不采用。
- 被否：首装配不展示送达层（会削掉判据 1 要求的可见性，只在缓存不可行时才该退到这一步）。

**R4｜写路径覆盖缺口（判据 2 完整性）**
- `POST /import`（每层按 plan 的 `changes` 登记）、`POST /rollback`、`DELETE /overrides`
  （单删保留段与 `reset=true`；`legacy=true` 不动保留段故不登记）现均调用 `notePromptWrite`。
  三条路径各有 route 级用例断言产出 `prompt-change`。

**R5｜文档订正**
- `NOTES.md` §139：`857` → `858`（第一轮实测）、`route.test.mjs` 新增 `8` → `9` 例；
- `CONTRACT.md` §21.5：`data-assembly-phase` 的枚举去掉不存在的 `loading`（客户端只有 `idle`/`ready`/`error`）；
- `CONTRACT.md` 补 **Revision 45** 标注（§13 的修订清单 + §21 标题）。

**P2 三项结论**
1. **热路径同步 IO（已消除，非「可接受」）**：开关读取从「每次装配」收窄到「即将产生 notice 时」——
   稳态一步（无待报 write、新会话问题已答）**完全不读** `preferences.json`；因此不需要 mtime/TTL 缓存
   （缓存会引入「刚改开关却读到旧值」的窗口，而收窄调用点的收益更大且无窗口）。有测试锁住
   「关闭后不再产生新 notice」与「稳态装配不产生 notice」。
2. **`settle` 计时基准（第一轮改法，已被 §141 W4 再改）**：当时把主判据改为**本步的 `step/end`**，
   并把时间兜底从 20s 放宽到 120s。第三轮评审指出「读取时结算」会让长 step（>120s）被提前判死且不可逆
   （`status()` 一读就把 waiting 改成 unconfirmed），§141 已改为**纯事件判定：`status()` 不改写任何状态、
   时间兜底整个删除**。
3. **装配层局限（已补）**：`basis` 增加 `postWaterfallCollapse:true`，中英文局限文案补充
   「宿主在 waterfall 之后还可能把整份段列表折叠到生效的 `complete` 段」。

**测试与证据**：`node --test test/*.test.mjs` → **867 passed / 0 failed**；`client-chunks` 5 chunk 一致；
`check-compat` exit 0；零新增依赖、零构建。本轮新增用例 9 条（core +6：R1×2、R2、step/end、R3×2；
route +3：R1 同拍、R3 首装配 delivered、R4 三写路径），另把「变更两层」用例改为真实 `resume` 顺序。
负向对照（改坏即红、验证后还原）：去掉 fail-open ⇒ observer-only 用例红；关闭探针排除 ⇒ 探针用例红；
去掉 waterfall 透传 ⇒ pass-through 用例红。

## 141. g-062 第三轮修复：W1–W5（Revision 45 补记，2026-10-13，评审对象 `da8304f`，承载提交 `4f04259`）

第二轮评审判 BLOCK：R2/R3（首装配）已修好，**R1 只修了一半**，另有测试编排、写入作用域与读取副作用
三处问题。逐条落点与理由如下。

**W1｜`prompt-change` 缺同 step 缓存补判（送达层假阴性）**
- 根因：`recentSystem` 补判只写在 `FIRST_NOTICE` 出生点；非 `initial` header 分支（resume 路径）没有。
  宿主同一 `step()` 内 `system/message` **先**、`request/header` **后**，于是该路径的 notice 出生即
  `waiting`，紧接着同 step 的 `step/end` 又把它判成 `unconfirmed` —— 事件明明存在却报没送达。
- 修法：抽出**单一出口** `finalizeNotice(record, notice)` = `settleFromRecentSameStep` + `pushNotice`，
  在**每一个** notice 出生点调用：`initial` header、非 `initial` header、装配路径 `emitChangeNotice`
  （`resolveStalePendingFirst` 经它间接覆盖）。匹配仍严格「`turn`/`step` 完全一致才采用」。
  自查：grep 全部 `pushNotice` 调用点，除 `finalizeNotice` 自身外**零残留**。

**W2｜测试编排必须等于宿主真实顺序**
- `assembly-watch.test.mjs` 的 R1 用例原为「header 先、system/message 后」的逆序（实现恰好能过），已改为
  真实顺序 `assemble → pre-step → system/message → header(resume)` 并断言 `delivered`；另新增一条
  `initial` 的同顺序用例。`route.test.mjs` 的同拍用例补上送达层断言（`delivered` + `seq`），并补
  「其后 `step/end` 不得把已 delivered 改写」。

**W3｜user 层写入被错误 scoped 到单会话**
- `PUT /overrides`（`index.js:4298`）、`DELETE`（`:3596`）、`reset`（`:3646`）原先传
  `session: sessionId ?? null`，而页面只要选中会话就必然带 `?session=`；`rollback` / `import` / `presets`
  早已按 layer 归一 ⇒ 漏改。现三处统一为 `layer === 'workspace' ? sessionId ?? null : null`，
  与契约 §21.4 逐字一致：**layer 决定作用域，query string 不决定**。
- 用例：user 层带 `?session=a` 保存 ⇒ 会话 b 的下一 run 也报 `prompt-change`；workspace 层保存 ⇒
  另一会话 `notice` 仍为 `null`（不得反向放宽）。

**W4｜`status()` 必须是纯读，判定只能由事件驱动**
- 根因：`settle()` 在读取时把 `waiting` 改成 `unconfirmed`，而客户端每 2.5s 轮询会触发读取；长 step
  （>120s）因此被提前判死，且判死后**同 step 晚到的 `system/message` 永不再结算**（早退条件）。
- 修法：删除 `settle()` 与 `DELIVERY_SETTLE_MS`（连同 `settleMs` 选项），`status()` 只读。
  `unconfirmed` 现在只有两个**事件**来源：① 本 step 的 `step/end` 且 `turn`/`step` 匹配；
  ② 观察到**后继** `agent/pre-step`（该 notice 有标签且与本次 `(turn,step)` 不同）——「上一步已收尾」。
  晚到的同 step `system/message` 因此仍能正常结算为 `delivered`。
- 用例：① 推进时钟 10 分钟后连续读取 `status()`，状态必须仍为 `waiting`，随后同 step 事件必须结算为
  `delivered`；② 后继 `pre-step` 把 missed delivery 判为 `unconfirmed`。
- 已知取舍：若宿主崩溃/取消导致**既无 `step/end` 也无后继 `pre-step`**，该 notice 会一直是 `waiting`
  （页面仅在打开该 tab 时轮询，离开即停）。这是刻意的：宁可留在「等待」也不猜。

**W5｜文档自洽 + 已知盲区**
- `CONTRACT.md` §21.3 的 delivery 取值改为「the step ended, or a later step started, without it」，
  「The deadline is the step's end」改写为「Only events settle a verdict; a read never does」；
  §21.4 的作用域条目补「layer 决定，query string 不决定（含 `DELETE` / `reset`）」；§21.3 新增
  「每一个 notice 出生点都折叠同 step 缓存」一条（W1 的契约化表述）。
- **有意的已知盲区（本轮不改行为）**：`PUT /interpolate`（`index.js` 的插值开关写面）会改变最终渲染文本
  （开启后装配时展开 `{{...}}`），但**不登记** prompt 变更 ⇒ 用户只翻转该开关时不会得到装配状态提示。
  原因：该开关是「文本如何展开」的配置，不是「prompt 文本变了」；把它计入会把「同一条 prompt 的展示方式
  变化」误报成「你改了 prompt」，且会与 `mine` 面板的保存语义混淆。若将来要覆盖，应在 `interpolate`
  写成功后登记一条与该层当前文本等价的 write，并在文案上与「保存」区分。

**测试与证据**：`node --test test/*.test.mjs` → **870 passed / 0 failed**；`client-chunks` 5 chunk 一致；
`check-compat` exit 0；零新增依赖、零构建。本轮新增/改写用例：core +2（W4 纯读、后继 pre-step 结算）
并改写 2 条为宿主真实顺序；route +1（W3 双路径）并给同拍用例补送达层断言。
**负向对照（改坏即红，均已还原）**：去掉 `finalizeNotice` 的补判 ⇒ 三条真实顺序用例红（R1/W2/R3）；
把三处 layer 归一改回 `sessionId ?? null` ⇒ W3 用例红。

**第四轮（评审 rev-att-001-03 PASS 后的两条非阻塞收口，一档纯文档）**
- **B1｜记法订正**：§140/§141 的标题把被评审的 commit 写成了「候选」，容易被后来者当成本轮证据。
  现统一为「**评审对象** `X`（= 被评的那个 commit）」，并在 §140 顶部显式写出各节的**承载提交**
  （§140 → `da8304f`，§141 → `4f04259`）；取证以承载提交为准。
- **B2｜契约与实现逐字相符**：`CONTRACT.md` §21.4 的写入路径条目由「Every write path …」软化为
  「Every write path that changes the reserved section's **text** …」，并**把 `PUT /interpolate` 这一
  已知盲区同步写进契约条目**（与本节上文的记录同源），不再只存在于 NOTES。
- 评审第 3 条建议（客户端 `waiting` 时续读加次数上限）本轮**不做**，记为后续可选事项。

## 142. g-062 修订：提示改为「toast 主动提示为主 + 设置页保留详情与开关」（Revision 46，2026-10-13，基线 `0445166` 隔离工作树 `g-062-att-02`）

**负责人反馈**：v1 把提示只落在设置页「我的 Prompt」面板顶部，「每次进设置页查看太麻烦」——改为
**toast 主动提示为主 + 设置页保留详情与开关**。既有口径一字不放宽：两层都报、仅关键节点一次、
同一事实不得弹两次、只做观察者（不进上下文、不占 token、不改 prompt）、fail-open、零依赖零构建。

**通道核实（card-77666b3e，只读）**：DSH 无 ctx 级通知服务；弹提示的唯一通道是
`ctx.slots.inject('shell.overlay', …)` 挂常驻组件 + 官方 `Toast`（`@deepseek-ai/dsh-client-ui-primitives`）。
**没有插件可用的推送通道**（无插件 `EventSource`；页面唯一的 WebSocket 是宿主自己的 RPC mux）
⇒ 客户端只能「带着游标来问」，这也决定了下面的取舍。

**落地**
- `core/assembly-watch.js`：新增**全局出生日志**（有界 24 条，`pushNotice` 是唯一入口）与
  `pendingNotices(cursor)`；notice 新增数字 `seq`（`id` 的数字半身）；新增 `bootId`（每个 mount 一个身份，
  可注入以便测试）；`disposeSession` 同时把该会话逐出出生日志；`stats()` 增 `history` / `bootId`。
- `index.js`：`GET /assembly-status` 增 `?since=` → `notifications`；缺省/畸形 `since` 读作「从此刻开始」
  （只回游标，不回历史），非法值不是错误。
- `client.js`：`HAS_TOAST` 与 `RENDERER` **分开探测**（宿主可能只有 atoms 没有 `Toast`）；新增
  `AssemblyToasterRoot` 注册进 `shell.overlay`（`id: prompt-setting-toast`，order 60）；游标/队列/文案
  是纯函数（经 `__internals.assemblyNotice` 供测试）；游标存 **sessionStorage**；读节奏＝会话状态变化
  （节流 3s）为主 + 20s 可见性感知兜底 + 回到页面立即读；设置页块保留，并加
  `data-assembly-note="no-toast"` 说明宿主不支持主动提示。

**五个实现决定（都写进契约 §21.6）**
1. **增量游标，而不是「重读最新」**：重读同一条 record 会把同一事实反复报出来；游标让「已展示」成为
   客户端的显式状态，这也是「同一事实不得弹两次」在客户端唯一可证明的形态。
2. **跨 mount 的游标不可比**：宿主重启会清空 watch 且 `noticeSeq` 归零 ⇒ 用 `bootId` 判定；不同 mount 时
   重新锚定且不追溯（宁可漏一次，绝不重报）。
3. **首次连接不追溯**：缺省 `since` 只回游标；新开的标签页不得把保留窗口里的历史一次性弹给用户。
4. **落后于保留窗口只给最新一条**（`stale: true`）：避免「回来一看刷出一串旧提示」，同时不隐藏事实。
5. **事件驱动为主、定时器兜底**：`useSessionStatus`（`shell.overlay` entry 能拿到 root hook，whale-pet 先例）
   的变化是客户端真有的「某一步已结束」信号；20s 定时器只是 hook 缺失/事件丢失的兜底。**被否方案**：
   常驻高频轮询（更贵且仍不实时）、浏览器系统通知（DSH 未封装、需自请权限）、自绘浮层（要自管
   z-index/主题/样式隔离/卸载清理，且 `dsh-graph` 同款实现的 setTimeout 自清理在插件卸载时不回收节点）。

**测试**：core +5（缺省游标不追溯、逐条一次且带会话、跨 mount 重锚、stale 只给最新、dispose/开关关闭）、
route +2（无 session 的端到端 feed、变更通知与开关关闭）、client +5（游标策略、文案与 en 词典、
一次一条与队列排空、读节奏与可见性、无 Toast 的降级）。全量 `882 passed / 0 failed`；
`client-chunks` 5 chunk 一致、`check-compat` exit 0、`prepare` 21 项 OK；零新增依赖、零构建。
**负向对照（改坏即红，均已还原）**：客户端 `entry.notice.seq > state.cursor` 改成 `>=` ⇒ 游标用例红；
宿主 stale 分支去掉、只保留全量 ⇒ stale 用例红。

**已知局限（照实写进契约 §21.6）**
- 后台标签页计时器被节流 ⇒ 只能「回到页面时看到」，不是实时通道，也不声称是；
- 首次连接与跨宿主重启不追溯：那份历史不会补弹（宁可漏，不重报）；
- toast 是**出生那一刻**的结论快照：送达层若在弹出之后才结算，后续更新只体现在设置页详情块里；
- 客户端在弹出前就推进并持久化游标 ⇒ 「弹之前刷新页面」会丢掉那一次提示（仍是「不重报」优先）。

## 143. g-062 收口轮：评审 rev-att-002-01 的 C1–C5（Revision 46 补记，2026-10-13，承载提交见交付说明）

独立评审对 att-002 判 PASS，同时留下 3 条非阻塞建议与一条**真缺口**。本轮逐条落地，全部是**追加**改动。

**C1｜契约与实现不符（文档）**：`CONTRACT.md` §21.6 原写「另一 mount 的 cursor 以同样方式回答」，但宿主
`pendingNotices` **没有** `bootId` 入参（`index.js` 只解析 `since`）——异 mount 且新 mount 的 `noticeSeq`
已超过旧值时，宿主会照数字回 notices，**是客户端**凭 `bootId` 丢弃并重锚。现改为「本条路由不做跨 mount
检测……由客户端重锚」，`bootId` 行的措辞同步。

**C2｜stale 边界语义（文档）**：原文写「cursor 指名的 notice 已被丢弃」，实现是 `oldest > known + 1`，
边界 `oldest === known + 1` 为 `false`。现改为「cursor **之后**的那条已被丢弃（即存在断档）」并写明边界值；
`core/assembly-watch.js` 的 `pendingNotices` JSDoc 同步。

**C3a｜宿主游标严格比较缺保护（测试）**：评审把 `birth.seq > known` 改成 `>=` 后 34/34 仍全绿。新增
「the cursor is exclusive」用例——必须先产生**第二条** notice 才能观察该边界（只有一条时 `known >= latest`
会提前返回，这正是原缺口）。实测：正确代码绿，改 `>=` 红，已还原。

**C3b｜事件驱动主路径零覆盖（测试）**：此前所有 client 用例都走 `AssemblyToasterRoot` 的 unsupported /
timer-only 分支（无 `useSessionStatus` 时 `activity: null`），`ConnectedAssemblyToaster` 完全没被跑过。
新增用例注入 `useSessionStatus` stub + 可控时钟（`sandbox.Date`），断言：订阅确实发生、挂载读一次、
状态变化越过 3s 节流后驱动第二次读——即「主触发器是会话状态事件，20s 定时器只是兜底」。

**C4｜降级盲区（真缺口，行为修正）**：`HAS_TOAST === true` 但宿主**未声明 `shell.overlay`** 时，既不注册
浮层，页内块也不显示 `no-toast`（原标记只看 `HAS_TOAST`）⇒ 用户静默地什么都没有。现引入 **overlay 座位
（seat）** 作为唯一判据：`absent`（无 Toast 组件）/ `pending`（有组件但插槽未声明）/ `ready`（已注册）/
`failed`（声明了但 register 抛错），由 `slots.inject` 的回调实际执行结果驱动，并经
`useSyncExternalStore` 让页内块跟随（插槽晚声明时也会更新）。页内块新增 `data-assembly-toast-seat`，
`no-toast` 行改由 seat 决定，文案区分「无组件」与「无插槽」两种原因；`__internals.assemblyNotice.overlaySeat()`
是可断言的信号。负向对照：把判定改回 `HAS_TOAST` ⇒ C4 用例红（已还原）。

**C5｜关闭开关应清空队列（行为改进）**：`planAssemblyToasts` 新增 `muted`（仅当开关为 off），toaster 在
`muted` 时 `setQueue([])`——「关闭即静音」，而不是把已排队的 toast 播完；游标照旧推进，重新开启不补播。

**测试与门禁**：全量 `886 passed / 0 failed`（上一轮 882 + C3a 1 + C4 1 + C5 1 + C3b 1；另在 2 条既有
用例上补了 `muted` / seat 断言，未削弱或删改任何既有断言）；`client-chunks` 5 一致、`prepare` 21 项、`check-compat` exit 0；
零新增依赖、零构建。三处负向对照（客户端 `>=`、宿主 `>=`、判定回退 `HAS_TOAST`）均实测变红并已还原。

### 143.1 收口轮 2：评审 rev-att-002-02 的 R1、R5（2026-10-13）

**R1｜`failed` 座位的文案与事实相反（必修）**：原先非 `absent` 一律映射到「宿主**未声明**
`shell.overlay` 插槽」，而 `failed` 的真实含义是「已声明、但**拒绝**注册」——用户会看到一句错误的
原因说明，恰是 C4 要消灭的那种误报。现三态三句：`absent` → 缺 `Toast` 组件、`pending` → 未声明插槽、
`failed` → 已声明但拒绝注册（新增 `assemblyToastRefused`，zh/en 各一条）。用例见
`test/client.test.mjs`「a Host that declares the slot and refuses the registration says exactly that」；
harness 新增 `refusedSlots` 选项来模拟 `register` 抛错，并断言三种文案两两不同。
**负向对照**：把三态压回两态（`failed` 复用 `slotMissing`）⇒ 该用例红，已还原（实测）。

**R5｜C3b 的因果未被守护（必修）**：评审把依赖数组换成 `[]` 后仍全绿——因为 harness 的 `useEffect`
double **无条件**在每次 flush 重跑所有 effect，无法区分「状态变化驱动」与「渲染驱动」。现 harness 支持
`enforceEffectDeps`（显式开启时才按 `Object.is` 比较依赖；**默认行为逐字不变**，既有用例不受影响），
该用例改为：静音兜底 timer（harness 把沙箱延迟压到 5 ms，否则 20 s 兜底会混入并掩盖因果）、断言
「同一 status map + 推进 5 秒 ⇒ 不产生新读」与「status map 变化 ⇒ 产生新读」。
**负向对照**：依赖改 `[]` ⇒ 第二条断言红；整个依赖数组去掉 ⇒ 第一条断言红。均实测并已还原。

**本轮未复修、按「已知残余」登记的四条**（来源：评审 rev-att-002-02；主管指示不动，随交付说明列出）

- **R2｜`muted` 必要非充分**：`planToasts` 在 `bootId` 不匹配（或本机尚无 cursor）时先返回
  `muted: false`，所以「开关关闭」与「宿主刚重启」同拍的那一次读不会清空队列（该次读也不弹任何 toast）。
  影响上限：屏上已排队的一条 toast 会多留一个轮询间隔。
- **R3｜关闭即静音的延迟**：清队列发生在**下一次成功读**，而不是用户点开关的那一刻；最多一个轮询间隔
  （可见时 20 s；不可见时不读，回到页面才清）。
- **R4｜座位是单向闩**：`ready` 之后若宿主撤销 `shell.overlay` 声明（插件热重载、布局变化），seat 不会回到
  `pending`/`absent`——页内块继续显示「已注册」，而浮层可能已不存在。`markOverlaySeat` 只由注册回调驱动，
  没有可订阅的反向信号。
- **R6｜`planToasts` 的 `enabled === true` 收紧**：畸形载荷（缺 `enabled` 字段）从「弹」变为「静音」。
  更保守，但无用例覆盖该形状；若将来要区分「缺字段」与「显式 false」，需另加分支与用例。

## 144. g-062 第四轮修复：预设「取消应用」清空不弹 toast（Revision 48，2026-10-13，基线 `e17f1e7` 隔离工作树 `g-062-att-04`）

真机复验（att-003 合入后）：新会话首次装配弹、保存「我的 Prompt」后下一 run 弹；但预设面板的
「应用到工作区」「取消应用」两处都**不弹**。

**复现（route 级，真机序列）**：新增两例（`test/route.test.mjs`「R48」两例），走真实路由
（`PUT /presets` 建库 → `POST /presets/apply` → 该会话 `assemble()` → `GET /assembly-status?since=`）：

- **「取消应用」确实是缺陷，且被原样复现**：工作区层原本**没有**保留段时 `apply` 首次把 base 记为
  `null`；`unapply` 恢复 base 即**清空**保留段（`after === null`），而登记写成
  `if (after !== null && typeof after.text === 'string')` ⇒ 登记被整体跳过 ⇒ `writes` 里没有这次
  变更 ⇒ 下一次装配不产生 `prompt-change` notice ⇒ 客户端 feed 无内容可弹。修复后同序列产生
  notice（`assembly.state === 'read'`、`expected.action === 'hide'`、`expected.length === 0`）。
- **「应用到工作区」首次在 route 级是登记的**（修复前该用例即绿）：`apply` 首次的 `after` 恒非空
  （`reservedSectionOf(next)` 返回新写的保留段），旧守卫对它不生效。**该侧真机不弹的原因本轮无法
  离线确证**，最可能的解释是 `alreadyApplied === true` 的**重复应用 no-op**（stack 里已有这条链接
  ——首次点过、或 Host 重启后再点），按 §21.4「no-op 不登记」的既有语义它本就不该弹；真机复验时
  应为该工作区**首次**应用一次。此判断留在交付说明，未改任何 no-op 语义。

**修复（`index.js`，两处）**：登记条件改为「真的写了就登记」——`apply` 的非 no-op 分支无条件登记；
`unapply` 无条件登记。`after === null`（清空）用空文本 `''` + `action: 'hide'` 表达，与
`DELETE` / `reset` 既有写法一致；`plan.alreadyApplied === true` 分支（只 `cacheWritten`、不写盘）
仍不登记。

**同类自查（判据 4，全文件写路径）**：

| 写点 | 是否登记 | 依据 |
| --- | --- | --- |
| `PUT /overrides` | 总是登记 | 写空由 `action: 'hide'` 表达，无 `after` 守卫 |
| `DELETE /overrides?name=` | 移除保留段时登记 | 无条件，`hide` + `''` |
| `DELETE …?reset=true` | 移除过保留段时登记 | 先 `removed.some(…)` 再登记；空层提前返回（无写） |
| `DELETE …?legacy=true` | 不登记 | 只移除非保留段，保留段一个字节不动 |
| `POST /rollback` | 总是登记 | 已覆盖清空（条目不存在 → `hide` + `''`） |
| `POST /import` | 保留段的每条真实变更登记 | `status === 'unchanged'` 已排除；`after === null` 走 `hide` + `''` |
| `preset apply` | 非 no-op 无条件登记 | **本轮修复** |
| `preset unapply` | 无条件登记 | **本轮修复** |
| `PUT /interpolate` | 不登记 | 契约 §21.4 已声明的盲点：它改的是渲染方式，不是用户写的文本 |

**测试与门禁**：`test/route.test.mjs` 新增 2 例（apply 首次 / apply no-op 不登记 / unapply 恢复
非空 / unapply 恢复为空）、`test/assembly-watch.test.mjs` 新增 1 例（空文本 write 在 watch 层同样
产生 `prompt-change` 且 `assembly.state === 'read'`）、`test/client.test.mjs` 新增 1 例（同一形状经
feed → cursor → toast 不丢、文案不含 `undefined`）。全量 `896 passed / 0 failed`（基线 892 + 新增
4 条；未削弱、未删改任何既有断言）；`client-chunks` 5 一致、`prepare` 21 项、`check-compat` exit 0；
零新增依赖、零构建。

**负向对照（判据 5）**：把 `unapply` 的登记改回 `if (after !== null && …)` ⇒ 清空用例红
（`0 !== 1`，"clearing the prompt is a prompt change"），已实测并还原。`apply` 侧做同一对照时
用例**仍绿**——这正是「apply 首次的 `after` 恒非空」的佐证，说明该守卫在 apply 侧不可能漏掉写入，
本轮对 apply 侧的去守卫属于**契约本意归位**而非行为修复。


---

## 145. 版本号 `0.2.1` → `0.2.2`：同步点清单、盲点核对与包内文件数变化（g-064，2026-10-13，基线 `f8bc6b9` 隔离工作树 `g-064-att-01`）

### 一、为什么是 patch

负责人 2026-10-13 裁定「提升版本号至 0.2.2」（同批指令还有「dev 合并到主分支」「只保留主分支和 dev」，
后两项由主管在复核后执行，不在本轮）。本轮没有新字段、新路由或响应形状变化 ⇒ 按 patch 提升；本版
用户可感知变更全部来自 g-060…g-063。

### 二、发布范围核实（不凭记忆）

`git merge-base main dev` = **`93b0d9e`**（0.2.1 升版提交），dev 领先 merge-base **37** 个提交，main 侧
1 个（`009ec61` = 0.2.1 发布合并提交）⇒ 本次合入 main 是真 merge（非 ff）。四个目标的代表提交逐项用
`git merge-base --is-ancestor` 核实（**都是 HEAD 的祖先、都不是 `009ec61` 的祖先**）：

| 目标 | 代表提交 | 是 HEAD 祖先 | 是 `009ec61` 祖先 |
| --- | --- | --- | --- |
| g-060「预设」库 | `61bcdc4` | YES | NO |
| g-061 客户端半复用收口 | `38299ed` | YES | NO |
| g-062 会话内装配状态提示 | `861f871` | YES | NO |
| g-063 primitives 探测修复 | `b0ba1cd` | YES | NO |

### 三、同步的「本包当前版本」（30 处 / 11 文件，全部改为 `0.2.2`；行号为改后行号）

| 文件:行 | 原值 | 说明 |
| --- | --- | --- |
| `package.json:3` | `"version": "0.2.1"` | 权威源① |
| `index.js:215` | `PLUGIN_VERSION = '0.2.1'` | 权威源②（`host.test.mjs` 有 lockstep 断言） |
| `README.md:13` / `README_zh.md:12` | 徽章 `version-0.2.1` | 两份根 README |
| `README.md:110` / `README_zh.md:92` | `this repository is 0.2.1` / 「本仓库为 0.2.1」 | 安装段（与「npm `latest` 为 `0.1.5`」双写） |
| `README.md:339` / `README_zh.md:285` | 文档表内的同一表述 | 发布前如实区分 |
| 包内 `README.md:260` / `:265` | 同上（中 / 英） | |
| `CONTRACT.md:1643-1644` | §10 export 示例 `plugin.version` / `pluginVersion` | |
| `CONTRACT.md:3644` | §13.8 版本节点文案 `v0.2.1` | |
| `CONTRACT.md:3786` | §13.9 ping 示例 `version` | |
| `CONTRACT.md:5058` / `:5073` | §17 update-check 两个示例的 `current` | |
| `CONTRACT.md:5702-5703` | §18.8 update-apply 状态示例 `version` / `tag` | |
| `CONTRACT.md:5724-5725` | §18 install 拒绝示例 `releaseUrl` / `releaseLink` | |
| `test/stage2.test.mjs:1251-1252` | `pluginVersion` / `plugin.version` 断言 | |
| `test/update.test.mjs:65` / `test/install.test.mjs:70` | `OLD_TARBALL_URL`（「本包已经是的那版」） | |
| `test/update.test.mjs:989` | ping 的 `body.version` 断言 | |

### 四、随权威源移动的「更新目标」夹具（4 文件，`0.2.2` → `0.2.3`）

这些夹具必须**比本包版本高一档**（`test/install.test.mjs:60-63` 的注释写明了理由），否则「有更新」
会翻成「无更新」，route/install/update 的整片用例会连锁塌掉。行号为改后行号：

| 文件:行 | 说明 |
| --- | --- |
| `test/install.test.mjs:62` `:64` `:68` `:146` `:152` `:163-164` `:582` `:721` `:738` `:742-743` `:762` `:773` `:775` `:780` `:787` `:797` `:800` `:804-805` `:830` `:925` | `ASSET_URL` / `TARBALL_URL` / `tag_name` 兜底、`npmDocument`、镜像与拒绝用例、`releaseUrl` 断言 |
| `test/route.test.mjs:47` `:588-589` `:603` `:604` `:617` `:625` `:635-636` `:653` | `TARBALL_URL`、`updateTransport` 默认文档、`hasUpdate` 注释与断言、假恶意 tarball 文档 |
| `test/update.test.mjs:63` `:125-126` `:148` `:150` `:153` `:348` `:352` `:365` `:367` `:422` `:433-434` `:438` `:464` `:875` `:1429` `:1668` | `TARBALL_URL`、`releaseResponse`、`npmResponse` 的 `dist-tags` / `versions` / `time`，以及消费它们的 `latest` / `latestTag` / `releaseUrl` 断言与区域探针的假文档 |
| `CONTRACT.md:5059-5060` `:5052` | §17 npm 示例的 `latest` / `latestTag` / `tarball`（与 `current` 同段：`current` 是 0.2.2、`latest` 随之是 0.2.3） |
| `CONTRACT.md:5087-5088` `:5077` | §17 GitHub 示例的 `latest` / `latestTag` / `releaseUrl` |

### 五、⚠️ 盲点核对（本项目升版踩过两次，本轮逐类查）

1. **转义正则形态**（§121 的 banner `/0\.1\.4/`）：`grep -rn '0\\.2\\.1'` 全仓只命中
   `test/host.test.mjs:168`（**DSH peer 范围**转义正则）与 `test/install.test.mjs:439` / `:633`
   （`/v0\.2\.0/`，对应同文件 `tag: 'v0.2.0'` 的纯函数夹具，与当前版本无关）
   ⇒ **本轮的「当前版本」断言没有转义正则形态**，但仍按 §127/§134 的做法跑全量兜底。
2. **本轮真实盲点是「更新目标夹具」**（§127 记的第二类，方向恰好相反）：夹具**已经是** `0.2.2`，
   升版后与本包版本相等 ⇒ `hasUpdate` 翻假。第一次全量跑实测 **904 中 2 红**，红点都在
   `test/update.test.mjs` 的 `update route` 两例（`GET answers the documented shape` 的
   `hasUpdate`，与 `an npm failure falls back to GitHub` 的同名断言），根因是 `npmResponse()` **函数体**
   （`:148` / `:150` / `:153`）漏在批量替换的清单外；补齐后 **0 红**（一轮到位，没有第三类原因）。
   ⚠️ 教训：**列行号不能替代按语义扫全文**——函数体的行号不在首轮清单里。

### 六、刻意不改的白名单（逐类理由）

1. **DSH 的版本**（不是本插件版本）：`package.json:50`、`index.js` 的 `DSH_PEER_RANGE_FALLBACK` 与注释、
   `core/compat.js:166` 的 `@param` 示例、`test/host.test.mjs:168`、`test/boot.test.mjs:328-493`、
   `scripts/check-compat.mjs:210`、三份 README 的前置条件与 DSH 徽章（`<0.2.2-0`）；
2. **历史段**：`CHANGELOG.md` 的 `[0.2.1]` 及更早、`NOTES.md` 全部历史叙述（含 §124、§127、§134）；
3. **镜像实测记录**：`CONTRACT.md` 的 `dist-tags.latest` = `0.1.5` 两处（当时测得的事实）；
4. **纯函数自洽举例**：`test/update.test.mjs` 的 `isNewerVersion` / `registryTarball` 举例（`:280`、
   `:300-335`）与 `test/install.test.mjs` 的 `buildReleaseAssetUrl('0.2.0','0.2.0')`、`MIRROR_TARBALL`
   ——传什么断言什么，与当前版本无关；表键与 `ASSET_URL` 文件名**升版前就不相等**，保持既有形态；
5. **测试替身注入的 `currentVersion`**：`test/update.test.mjs` 的 `makeChecker` 默认 `'0.1.1'`（§127 先例）。

### 七、`npm pack`：30 → 33 文件

- 本机直跑 `npm pack` 仍会遇到 `EPERM`（`~/.npm/_cacache` 有 root-owned 文件，§121/§127/§134 已记）
  ⇒ 全程用 `--cache /tmp/ps-pack-cache-022 --pack-destination /tmp/ps-pack-out-022`；
- 实测 **33 文件**（v0.2.1 = 30）；**+3** = `core/presets.js`（g-060 预设库）、`core/assembly-watch.js`
  （g-062 装配状态机）、`client.presets.js`（g-060 的预设立项分块）；
- 包内 33 项：`package.json`、`LICENSE`、`index.js`、`client.js` + **5** 个 `client.*.js` chunk、
  `core/` 16 个模块、`CONTRACT.md`、`README.md`、`NOTES.md`、`cordis.patch.yml`、`scripts/` 4 个脚本；
- 复核：包内 `package.json.version` = **`0.2.2`**；`test/` 命中 **0**；`.dsh-graph/` 命中 **0**；
  `prepare.mjs` 的 `CHUNK-STAMPS` 断言磁盘上 **5** 个 chunk 一致。

### 八、与 brief 的三处事实偏差（以实测为准）

1. brief 写「`client-chunks.mjs` 4 match」——实测 **5 file(s) match**（v0.2.1 时是 5：`client.js` +
   4 chunk；本版 g-060 新增 `client.presets.js` ⇒ 5 chunk、manifest 6 项，`prepare` 的
   `CHUNK-STAMPS` 逐项核对 **5**）；
2. brief 写「上版 `npm pack` 30 文件」，与 §134 的实测一致（30），本版 33；
3. brief 写「g-060 新增『预设』功能」把 0.2.2 称作 patch 提升——g-060 在开发期是 feature，但它与
   g-061…g-063 都**未出现在 `[0.2.1]` 段**（0.2.1 段只覆盖 g-052…g-058），因此 0.2.2 作为 patch
   版本把这一批一次放出，`[0.2.2]` 段如实记全部条目。

### 九、验收（单行证据）

- 升版后 `node --test test/*.test.mjs` = **904 pass / 0 fail / skipped 0**（升版前基线同数，未增删断言）；
- `node scripts/prepare.mjs` = **21 项 OK**；`node scripts/client-chunks.mjs` = **5 file(s) match**，exit 0；
- **负向对照**：见「十、负向对照」；
- `git diff --stat` = **11 文件**，全部是版本字面量、文档与测试夹具；`core/`、`client.js` 与 5 个
  `client.*.js` chunk、`scripts/` **零改动**，`index.js` 仅 `PLUGIN_VERSION` 一行。

### 十、负向对照（判据 6）

把 `index.js:215` 的 `PLUGIN_VERSION` 回退成 `'0.2.1'`（其余不动），跑定向用例
`node --test test/host.test.mjs test/stage2.test.mjs test/update.test.mjs test/route.test.mjs test/install.test.mjs`
⇒ **实测变红**（lockstep 常量用例 + ping/update/install/route 各一族的版本断言），随后还原为 `'0.2.2'`；
命令与红点清单见本目标的结果文件（results-att-001.md）。

### 十一、未验证项

- `npm publish` / `git tag` / `git push` / 合入 `main` / 分支收口：**人工 gate，本轮未做**（合入与删分支
  由主管复核后执行）；因此 npm 上的 `latest` 仍是 `0.1.5`，README 的双写表述正为此；
- 徽章的 shields.io 在线渲染未目视（离线），只核对了源文本。

## 146. g-065：「装配状态提示」从「我的 Prompt」移到「高级」顶部（2026-10-14，基线 `445ad6d`，dev 工作树直改）

**问题（负责人反馈）**：g-062 把两层装配观察块挂在「我的 Prompt」（写入口）顶部，而它的读者是
「改完 Prompt 却没生效、要查为什么」的人——那正是打开「高级」的动机。本次只挪位置，**功能行为零变化**：
开关语义、偏好键、轮询游标、toast、宿主 `core/assembly-watch.js` 都不动。

**落地（唯一实现留主入口，chunk 只绑定一次）**

| 位置 | 改动 |
| --- | --- |
| `client.js` `CHUNK_FACILITIES` | 新增一键 `renderAssemblyStatus`（沿用 g-061 批次 1–3 的「一个名字一个绑定、零副本」规则） |
| `client.advanced.js` | `const renderAssemblyStatus = shared.renderAssemblyStatus;`（按字母序插在 `regionKey` 与 `renderStatusDetail` 之间），`renderAdvancedTab` children 首位调用它 |
| `client.js` `renderMinePanel` | 删掉 g-062 的调用点与注释；mine 树回到标题→targetLine，**不留空容器/空标题/间距** |
| `client.js` assembly 读取 effect | 守卫 `tab !== 'mine'` → `tab !== 'advanced'`：读取跟着块走。顺带把错位在 assembly effect 前面的 g-038/history 注释**归位**到 history effect 之前（g-062 插入 effect 时留下的注释错位） |
| `client.js` `CHUNK_STAMPS` | `client.advanced.js` `4cbd3181/21376` → `20024f50/21859`（`node scripts/client-chunks.mjs --write` 重算） |

**为什么不是另外两条路**：①「chunk 内重组」＝把块搬进 `client.advanced.js` 自持——那是第二份拷贝，
且会立刻踩 `test/client.test.mjs` 的机械门禁；②「element 挂到 model 上再取」没有先例，且把渲染时机
藏进数据里。A 案的 `m`/`a` 本来就与 tab 无关（分派给每个 tab 的是同一个 `{t,m,a}`），
`assembly`/`assemblyEnabled`/`assemblyStatus`/`a.toggleAssemblyNotice` 跨 tab 后仍然可达，**无需搬数据**。

**测试同步（改的是「在哪个 tab 断言」，不是断言本身）**

- 基线请求集合：默认 tab 不再有 `assembly-status`，断言列表去掉该路由，并新增「默认 tab 读 0 次」；
- 4 组渲染用例（块是否渲染、两层结论、`empty/not-read/waiting`、开关 PUT）改走 `openTab(page,'advanced')`；
- 3 组 seat 用例（`absent`/`pending`/`failed`）同样改走「高级」；
- 新增负向断言：「我的 Prompt」树里 **0 个** `data-region="assembly-status"`、无 `assemblyHeading` 文案、
  0 次 assembly-status 请求；新增位置断言：装配标题在 `ovHeading` 之前（真的在「高级」开头）。

**文档同步**：`CONTRACT.md` §21.5（块位置 + g-065 说明）、Revision 45 条目补注；
`README.md`：位置段从「我的 Prompt」条目移到「高级」条目（zh/en）；
仓库根 `CHANGELOG.md` 新增 `[Unreleased]` 段。

**评审返工（README 中英对称，minor）**：搬迁时英文段没跟着走，留下「我的 Prompt」条目一段孤立英文
（含 `The exact口径` 的中英混排瑕疵），而「高级」英文段又比中文段少「口径与边界」两行。已按评审口径
收口：删掉「我的 Prompt」内的英文残段，「高级」英文段补齐口径并写成完整英文。`README.md` 的净变化
现在是「只删『我的 Prompt』段、只增『高级』段」。

### 一、验收（单行证据）

- `node --test test/*.test.mjs` = **905 pass / 0 fail / skipped 0 / todo 0**（基线 904 + 本节新增 1 例）；
- `node --test test/build.test.mjs test/prepare.test.mjs` = **38 pass / 0 fail**；
- `node scripts/client-chunks.mjs`（无 `--write`）= 5 file(s) match；`node scripts/prepare.mjs` = OK（21 项）；
- `git diff --stat` = **7 文件 / +209 −43**；`git diff -- packages/dsh-prompt-setting/core` = 空
  （`core/assembly-watch.js` 零改动）；
- **负向对照**：① `renderAssemblyStatus` 未登记进 `CHUNK_FACILITIES` 时
  `client: every chunk depends on the entry alone — a DAG…` **实测红**
  （`client.advanced.js: the entry exposes renderAssemblyStatus on __internals.shared`），登记后绿；
  ② `CHUNK_STAMPS` 未重算时三条指纹用例（入口戳一致、in-flight 编辑被抓、每 chunk 摘要与独立读文件一致）
  **实测红**（`client.overview.js: and the manifest agrees` 等），重算后转绿。

### 二、未验证项

- **真机截图 / 真机 DOM 断言未做**：本 attempt 无浏览器侧执行条件，`~/.dsh/profiles/web` 的 symlink
  指向本工作树（改动对真机可见），但截图与真机 `data-region` 读值由主管在集成检查点补做，**不伪造**；
- 视觉层（「高级」首屏是否因该块变长而需要滚动）未目视。

## 147. g-066：文案真源迁到 `locale/*.json` + 生成脚本与发布门禁（Revision 49，2026-10-14，基线 `629afe8`，dev 工作树直改）

**问题**：全插件的用户可见文案硬编码在 `client.js` 里，共 3 段 —— `zh`（513 键）、`en`（513 键）、
`ERROR_TEXT`（51 条 `code → [zh, en]`，注册前循环展开成 `error.<code>`），运行时 **564 键/语言**。
改一句话要在 1.1 万行的 bundle 里按行号找；两份语言表的一致性靠「同一个循环」结构性保证，任何人手工
插一条 `error.x` 都会破坏它。

**落地**

| 位置 | 改动 |
| --- | --- |
| `locale/zh.json` / `locale/en.json`（新） | 唯一人工真源：各 564 键（513 主词典 + 51 个 `error.<code>`），键集与**顺序**两文件一致 |
| `scripts/locale-pack.mjs`（新） | `--write` 由 JSON 重渲染 `client.js` 的两段（幂等）；`--check`（默认）逐字比对，不一致非零退出；导出 `checkLocaleSync` 供 `prepare` 复用 |
| `client.js` | 删 `ERROR_TEXT` 表（原 897–1070 行）与注入循环；`zh`/`en` 段降为生成物，包在 `// #region generated: …` … `// #endregion` 里；两段改为**每键一行**（含点的键加引号，如 `'histAction.replace'`） |
| `client.js` `errorText` | 命中判定改为「查找结果 ≠ key 本身」：宿主 locale 未命中时回显 key，旧写法会把 `error.<code>` 裸键渲染进 UI（既有缺陷，`download-failed` 就踩它） |
| `client.js` `downloadText` | 失败返回 `{ok:false, code:'download-failed'}`（机器码），不再返回英文 `reason: 'no document'`；调用点用 `errorText` 渲染 `{reason}` → 本地化的 `errUnknown` |
| `package.json` `files` | 加 `locale`（两份 JSON 随包发布）；`test/host.test.mjs` 的 `deepEqual` 白名单同步 |
| `scripts/prepare.mjs` | 新增第 5 类检查 `LOCALE-SYNC`（JSON 合法 + 键对齐 + 与生成段逐字一致 + 在 `files` 内）；不适用（既无文件也没声明）的 fixture 包跳过为 `LOCALE-SYNC-N/A` |

**为什么必须内联而不是运行时读 JSON**（收集卡已实测，勿再设计）：`client.js` / `client.*.js` 是
classic `<script>` 自注册 CJS 工厂，宿主对字节**零转译**；插件路由只服务 combo 入口与**包根**
`client.*.js`，不服务子目录 ⇒ `locale/*.json` 在浏览器里是 404。若改成 `fetch`，`ctx.locale.register`
就不再同步，`test/client.test.mjs` 的 `SWEEP_TABLES` / `mountClient` 在模块加载时同步取词典会大面积变红，
且首帧会露 key。所以：**JSON 只服务于人，进 bundle 的字节由脚本生成**，注册调用一字未改。

**测试同步**

- 新增 `test/locale.test.mjs`（7 例）：564 = 513 + 51 的键结构、键集与顺序、`error.*` 是真实双语、
  占位符漂移白名单（唯一既有例外 `mineInterpolateNote` 的 `{variables}`）、生成段与 `--write` 逐字相等、
  **负向对照**（把 `nav` 改一个字 ⇒ `LOCALE-SYNC` 红）、`client.js` 不含第二份词典、仍是 classic script
  且 `register` 同步；
- `test/client.test.mjs`：`no document` 断言改为 `page.zh.errUnknown` 并**新增负向断言**
  `hasText(tree,'no document') === false`；EN sweep 的 `downloadFailed` 期望改用 `EN_TABLE.errUnknown`；
  **新增 presets EN sweep 用例**并把这 4 个 `data-*` 标记登记进 `EN_REQUIRED_MARKERS`；
- `test/prepare.test.mjs`：忠实副本测试补拷 `locale/`。

**EN sweep 缺口与两条英文文案修复**：`client.presets.js` 从未被 EN sweep 走过，根因是它的两条 en 文案
带中文书名号 —— `presetsEmpty` 与 `presetSaveAsCurrentHint` 里的 `「My Prompt」`（`CJK_ON_SCREEN` 含
`\u3000-\u303f`）。要让新用例真的通过，只能把这 2 条 en 文案的括号改为 ASCII `"…"`（这是**唯一**的文案
字节变更，见下「文案零变化」口径）；改动后 sweep 全绿，缺口由 `EN_REQUIRED_MARKERS` 永久封住。

**文案零变化（自动比对证据）**：从基线 `629afe8` 的 `client.js` 提取 564×2 键值，与两份 JSON 逐字比对，
**差异 0**（键序也一致；占位符键 102 条两语言一致）。全量 564 键中只有 2 条 en 值被有意改动（上段的
中文括号归一），以及 `downloadFailed` 的**实参**来源变化（模板字符串本身未改）。

**为什么不是另外两条路**：①「运行时 `fetch` + host 端点」引入首帧 key 与网络契约，且要新增契约面；
②「词典放进 chunk」撞 `test/client.test.mjs` 的「chunk 不得有第二份词典/令牌表」机械门禁，且 5 个 chunk
共用同一 NS 词典，拆分必然产生 5 份拷贝。

### 一、验收（单行证据）

- `node --test`（包目录，全套件）= **912 pass / 0 fail / cancelled 0 / skipped 0 / todo 0**（基线 905 + 本目标新增 `test/locale.test.mjs` 7 例；presets EN sweep 是既有用例内的新 case，不增计数）；
- `node scripts/locale-pack.mjs --check` = ok（564 键/语言）；`--write` 连跑两次第二次为 `已是最新`（幂等）；
- `node scripts/prepare.mjs` = **OK（23 项）**（基线 21：`+FILES-DIR locale`、`+LOCALE-SYNC`）；
- `node --check client.js` = 通过（classic script 语法）；`npm_config_cache=/tmp/g066-npm-cache npm pack --dry-run` = **36 个文件**，含 `locale/zh.json`(40.2kB)、`locale/en.json`(42.5kB)、`scripts/locale-pack.mjs`；
- **负向对照**：① `test/locale.test.mjs` 内「改一个字符 ⇒ `LOCALE-SYNC` 红」实测通过；② 缺 `locale/` 假包 + `files:['locale']` ⇒ prepare 红（`LOCALE-FILES`），补文件后绿；③ 未声明也未带 JSON 的最小 fixture 包 ⇒ `LOCALE-SYNC-N/A`，不误报。

### 二、未验证项

- **真机验证未做**：本 attempt 无浏览器侧执行条件，未做真机首帧目视与真机 `t()` 读值；`locale/*.json`
  真源、生成段与注册路径均由 vm 测试与脚本断言覆盖，真机复核留给主管集成检查点，**不伪造**；
- `mineInterpolateNote` 的既有占位符漂移（en 有 `{variables}`、zh 没有）**未修**（文案冻结），只登记为例外；
- `errorText` 的「key 回显即未命中」判定只在本地 vm 桩上验证过宿主 fallback 语义（收集卡实测），未在真机复跑。

## 148. g-069：删除预设＝对每个已应用的工作区真的取消应用（Revision 50，2026-10-15，基线 `d4e470b` 隔离工作树 `g-069-att-01`）

**需求（负责人 2026-10-15 裁决，方案 A）**：删除一个**已被应用**的预设时，宿主必须对该预设已应用的
**每个工作区**真的执行取消应用（还原工作区层文本），并在客户端删除确认浮层明确提示该后果。

**现状缺陷**：`removePreset()` 只从 `presets` 数组剔项、`applied` 经 `appliedListOf()` 原样拷贝，
`handleDeletePreset` 全程只 `writePresets()` —— 层里那份已应用的文本原样留存，记录变 orphan
（「来源已删除」），用户从 UI 上无法直观把它恢复。

**实现**

- `core/presets.js`（纯）：新增 `appliedRootsOf(document, presetId)` 与
  `planPresetRemoval(document, {presetId, currentOf})`。后者对每个受影响 root 反复调用既有
  `planUnapply()` 直到该记录不再含这个 `presetId`（手改文件里同一 link 出现两次也只走两轮），
  全部规划完成后才 `removePreset()`；`currentOf` 抛错即整体拒绝，**未写一个字节**。
- `index.js` `handleDeletePreset`：两阶段。① 预检/规划：`readConfig(workspaceConfigPath(root))`
  + `planPresetRemoval`；② 提交：逐个 `writeConfig` + `cacheWritten` + `notePromptWrite` +
  `recordHistory`（与既有 unapply 路由同一组副作用，note 为 `delete preset <id>`），**最后**才
  `writePresets`。任一阶段失败 ⇒ 抛 `preset-unapply-failed`（预检沿用原错误 status，提交 500），
  message 里 `restored: … / not restored: …`，**预设不删**、绝不出现「预设已删而工作区未还原」。
  响应换成 `restoredWorkspaces` / `links` / `workspaces[]`；Revision 41/49 的 `orphaned`（按栈项计）
  随行为一起退场。
- 客户端：`requestPresetDelete` 从 `GET /presets` 的 `applied` 里筛出受影响工作区（label 优先取
  页面自己的工作区标签，没有则用 root），确认浮层在非空时渲染
  `data-role="confirm-preset-workspaces"` + `data-preset-workspace-count` 并列出清单；未应用时仍是
  原来那句。成功 notice 改用 `restoredWorkspaces`。文案真源 `locale/zh.json` / `locale/en.json`
  改 2 键（`presetDeleteConfirmBody` 收敛为中性；`presetDeletedOrphanNotice` 退场）、加 3 键
  （`presetDeleteConfirmApplied`、`presetDeleteAppliedList`、`presetDeletedRestoredNotice`），
  生成段用 `node scripts/locale-pack.mjs --write` 重建（**515 + 51 = 566 键/语言**）。

**关键取舍**

- **两阶段而不是「还原一个、删一个」**：判据要求「任一工作区还原失败 ⇒ 预设保留」。逐工作区提交时，
  第二个工作区失败会让第一个已还原而预设仍在（可恢复方向），但如果顺序反了（先删预设）就会留下
  不可恢复的坏状态。所以把**所有读与规划**放在第一个字节之前，这覆盖了现实中几乎全部失败
  （层文件损坏 409、root 不可解析）；提交中途 I/O 失败是残余风险，如实列清单而不是假装原子。
- **不做回滚**：把已还原的层写回旧文本同样是 I/O，回滚本身也会失败，且会让「已还原」清单失真；
  提交失败的可恢复出路（再删一次，或手工取消剩余应用）已写进契约 §20.4。
- **orphan 兼容不动**：`removePreset()` 仍是「只剔项」的纯函数，手改文件/历史数据里的 orphan link
  依旧可读、可报、可取消（§20.1 明说它现在只可能来自这两种来源）；正常删除路径不再产生 orphan。
- **`?session=` 只做 resolution**（照 §20.2 读面口径）：能解析时该 root 的历史记录带这个 session，
  其余工作区按既有拼法记 `session: null`，绝不猜。

**测试**

- `test/presets.test.mjs`：改写原「删已应用预设不改层 + orphan」用例为
  「删除会取消每个工作区并还原层」（两个不同 base、多工作区、含开关与其它条目不变、无 orphan 残留、
  history 记录与 prompt-write 计数）；**等价修订**原 sha256 断言为「未被应用时删除不写层」（层文件
  sha256 不变、`counts.writes` 不变）；新增多栈（删 A 留 B、文本重算为 `base+SEP+B`、B 仍可取消）、
  负向对照（一个工作区层损坏 ⇒ 409 `preset-unapply-failed`、预设 sha256 不变、另一个工作区
  层 sha256 不变、message 列出 restored/not restored）、纯函数（手改记录里同一预设两个 link）。
- `test/client.test.mjs`：删除用例补断言 —— 已应用时确认浮层出现清单节点、`data-preset-workspace-count`
  正确、label 用页面自己的工作区名、中性句不出现；未应用时不出现该节点、中性句出现；成功 notice
  如实说还原数。locale 计数常量 513/564 → 515/566。

**返工轮（独立评审判 BLOCK，两项同批修）**

- **BLOCK A（必修）——层文件已删除的工作区被「重建」**：`readConfig()` 对 ENOENT 返回
  `{config: emptyConfig(), missing: true, error: null}`，而旧代码走 `writableConfig()` 只取 `.error`，
  丢掉 `missing`，于是仍为该 root 产计划，`writeConfig()` 的 `mkdirSync(…, {recursive:true})` 把用户
  已删的目录树重建出来（评审实测 `ghost root rebuilt: true`）。修法：`currentOf` 改用 `readConfig()`，
  `missing === true` 时返回 `null`；`planPresetRemoval` 把这种 root 记为 `missing: true` / `config: null`
  —— **link 照旧取消**（否则又留 orphan），但路由不 `writeConfig`、不 `cacheWritten`、不 `notePromptWrite`、
  不 `recordHistory`；响应给 `missing: true` / `restored: false`，`restoredWorkspaces` 只计真正写了层的工作区，
  `links` 照旧计全部被取消的栈链接。层**存在但不可读/非法**仍是拒绝（409 `preset-unapply-failed`），
  不变的负向对照没有被放松。
- **BLOCK B（次要）——拒绝文案把「没轮到的工作区」写成 failed**：旧 `restoreRefusal('restoring', null, …)`
  在提交阶段把整个 `pending` 列表当失败名单；读阶段则把全部 root 写成 failed，与 §20.7 自称的
  「names the failing workspace」不符。修法：提交循环里用 `committing` 记录**正在写**的那个 root 并作为
  `failedRoot` 传入；头部文案固定为 `restoring workspace "<root>" failed`（无 failedRoot 时
  `restoring stopped before any layer was written`）；预检阶段把已读到的 `missing` root 收集成 `absent`，
  从 `not restored` 里剔除并单独列 `no layer to restore:`。`restored:` / `not restored:` 两个列表保持准确。

**返工轮的测试同步**

- 新增 `route: a workspace whose layer is gone is skipped, and nothing is rebuilt`：造 applied 记录 →
  `rmSync(workspaceRoot)` → `DELETE` ⇒ ① `existsSync(root) === false`（无幽灵目录、无幽灵层文件）
  ② 200 且该 `workspaces` 项 `missing: true` / `restored: false` ③ `presets.json` 与读面的 `applied` 均空
  ④ 另一个正常存在的工作区仍被还原（真实写入，`counts.writes` 只 +1）；
- 纯函数用例补 `currentOf: () => null` 分支（`config: null`、记录仍被清、无 orphan）；
- 拒绝用例的 message 断言按新措辞加强：包含 `restoring workspace "<坏 root>" failed`，且**不**包含
  `restoring workspace "<未轮到的 root>" failed`。

### 一、验收（单行证据）

- evidence: suite=node --test passed=917 failed=0 exit=0 ms=56372 diff/commit=<见交付说明>
- `node scripts/locale-pack.mjs` = ok（各 566 键，与生成段逐字一致，exit 0）；
- `node scripts/prepare.mjs` = **OK（23 项）**（含 `LOCALE-SYNC` 566 键），exit 0；
- `node --check index.js`、`node --check core/presets.js`、`node --check client.js` 均通过；
- **负向对照**：① 一个工作区层不可写 ⇒ 删除整体拒绝（`preset-unapply-failed` 409），预设与另一个工作区
  层 sha256 双不变；② 未应用时删除 ⇒ 层 sha256 与 `counts.writes` 双不变（判据 3 的原断言等价保留）；
  ③ 客户端未应用预设的确认浮层**没有**清单节点；④ 把 `planPresetRemoval` 的 roots 临时置空（模拟旧
  「只剔项」行为）⇒ 4 条新用例变红，还原后 29/29 绿。

### 二、未验证项

- **真机未跑**：无浏览器侧执行条件，确认浮层的目视排版与真实宿主（真实 workspaceRegistry 多root）
  的删除路径未做真机走查；路由与页面行为由 fake Host + vm 渲染断言覆盖，真机复核留给主管集成检查点；
- 提交阶段中途 I/O 失败（写第二个工作区时磁盘错误）只在代码路径上成立，测试用「预检失败」覆盖了
  拒绝语义，**没有**制造真实的部分提交故障（不可在单测里稳定复现，故如实列为残余风险）；
- 手改 `applied` 记录里 `workspaceRoot` 非字符串/空的极端情形未加专门用例（现有实现会按
  `workspaceConfigPath` 解析并让预检拒绝，方向是「拒绝而不是越权写」）。

## 149. g-070：一级 tab 换成参考图语言（纯文字 + 选中下划线 + 计数 + 更新红点）（Revision 51，2026-10-15，基线 `405927f` 隔离工作树 `g-070-att-01`）

**需求（负责人 2026-10-15 下达 + 两轮问答确认）**：把设置页**主 tab**（`data-tab-group="main"`）的视觉换成
参考图样式 —— 深色底上一行**纯文字** tab、未选中暗灰、选中变亮且**下方一条短下划线**、整条栏底有**极淡分隔线**；
「我的预设」带计数后缀 `(N)`（N = 预设库实际条数），「高级」在**存在可用新版本**时带一个红色小圆点。
无背景块、无边框、**不等分列宽**。功能语义、tab 名称与顺序一律不动。

**只改主 tab，不动二级分组**：`tabs()` 从 g-063 起是自绘的 chip 家族。本次**不往 `tabs()` 里塞分支**，
而是新增独立渲染函数 `mainTabStrip()`（`client.js`）：一个函数说两种视觉语言正是要防的漂移。`tabs()` 保留原样，
它**仍然是 chip 家族**，渲染调用点是各二级分组选择器：`mine-layer`（`client.js`）、`advanced-layer`
（`client.advanced.js`）、`history-layer`（`client.history.js`）、`view` 与筛选组、`full-origin`
（`client.overview.js`）、`import-mode`（`client.transfer.js`）、`preset-mode`（`client.presets.js`），
共 **8 处**（chunk 侧经 `__internals.shared.tabs` 取同一个绑定）。因此 `chipButtonStyle({` 的出现次数仍是 3，
测试里的「选中 chip / 未选中 chip」两条断言改从 `data-tab-key="mine-layer"` 的按钮上读。

**布局（这是本次最容易出事的一处，写清依据）**：一级条 `display:flex` + `flex-wrap:nowrap` + `gap:24` +
`overflow-x:auto`，每个按钮 `flex:0 0 auto`、`white-space:nowrap`、`padding:'6px 0 10px'`。于是：
① 六个中文标签**永远单行**，窄容器横向滚动；② 每个按钮按自己标签的宽度，**没有** `flex:1`、`grid`、
`repeat(n,…)`、`min-width:max-content`（g-063 那两次事故的形状一个都没回来）；③ 撑不宽祖先 —— 滚动容器是块级
盒子，只占父级分配的宽度，且 CSS automatic minimum size 对滚动容器不适用（即便适用也是 0）。分隔线不是额外节点，
就是这条 strip 自己的 `borderBottom: 1px solid token.borderL1`；选中下划线是按钮内 `position:absolute; bottom:0;
height:2px; background: token.stateBusiness` 的 span（`data-role="tab-indicator"` +
`data-tab-indicator="<value>"`），压在分隔线上、宽度≈文字宽。颜色全部取本文件既有 `token.*`，**零硬编码颜色**。
焦点环不动（不写 `outline:'none'`），只写 `outlineOffset:-2`（宿主自己的 focus ring 就是 inset 2px），
这样在滚动盒里不会被裁掉。

**计数数据源（现场核实后的选择，含代价）**：核实结论是**主入口拿得到** —— g-060 已经让预设库搭在 mount 的
同一次加载上（`client.js` 的 `load()`：snapshot → overrides → `GET /prompt-setting/presets`，同一个
`?session=` query），状态落在主入口自己的 `presets` slot 并进入页面模型 `m.presets`。因此取数走
`presetCountOf(m.presets)`，**零新增请求、零轮询、零跨 chunk 上报**。被否方案：①「主入口再拉一次
`/prompt-setting/presets`」= 同一次 mount 里重复大请求；②「由 presets chunk 向主入口上报计数（复用 g-061 半代码
复用通道）」= 为一份主入口本来就有的数据多造一条跨 chunk 状态链，还要处理 chunk 未加载/卸载，收益为负。
诚实口径：只有 `phase==='ready'` 且 `data` 是非 null 对象、**无 `error` 字段**、`presets` 是数组时才给数；
「还在加载 / 请求失败 / 库文件读不出来 / 响应里没有列表」一律 **不渲染任何后缀**（不是 `(0)`），
`(0)` 只表示**真的空库**。代价如实记：`GET /presets` 是主入口既有的一次读，若宿主那条读失败，计数就永远不显示
（方向正确：宁缺勿假）。

**红点边界（负责人已定，进契约）**：「有可用更新」= `m.update.data.latest` 是非空字符串（与顶部提示条
`renderUpdateNotice` 的判定同一个口径），**唯独不看 `dismissed`**。dismiss 只关提示条，不能把已发布的版本
「取消发生」，所以红点要留下来 —— 两条方向都进了测试（有更新时出现、无更新时不出现、dismiss 后仍在）。
颜色取 `token.stateError`（危险 token，无固定红值）。红点同时带 `title` 与 `aria-label`（本地化
`tabUpdateBadge`），tab 的可访问名退化成「高级 有可用更新」而不是一个裸圆点；`role=tablist` / `role=tab` /
`aria-selected` / `tabIndex` / `data-tab-*` 全部原样保留。

**文案**：`locale/zh.json` / `locale/en.json` 为唯一真源，新增 1 键 `tabUpdateBadge`
（`有可用更新` / `Update available`），`node scripts/locale-pack.mjs --write` 重建 `client.js` 生成段，
键数 566 → **567（516 主 + 51 error）**，`test/locale.test.mjs` 的两个常量与断言、`CONTRACT.md` §22 同步。
计数后缀 `(N)` 是数字加括号、不是散文，故不占 locale 键。

**测试**（`test/client.test.mjs`，新增 3 条 + 修订 2 条既有断言）
- 新增「纯文字 + 下划线 + mine-layer 回归」：六个 tab 无填充/无边框/无圆角，选中 `labelPrimary` 其余
  `labelSecondary`，**恰好一条** `data-role="tab-indicator"` 且 `data-tab-indicator` 指向选中项、`height:2`、
  `bottom:0`、`background === token.stateBusiness`，切 tab 后下划线跟着走；`data-tab-group="mine-layer"`
  仍是 `flexWrap:'wrap'`、两个 chip 仍 `borderRadius:999` 且带描边；
- 新增「计数两向」：默认 fixture（2 条）⇒ ` (2)` 且只挂在「我的预设」；空库 ⇒ ` (0)`（诚实）；
  失败 / 库不可读 / 响应无列表三种未知态 ⇒ **没有任何计数节点**，且 tab 条文本里不出现 `(0)`；
- 新增「红点两向 + dismissed 独立」：无更新 ⇒ 全树 0 个红点；有更新 ⇒ 恰好 1 个、在「高级」按钮内部、
  `background === token.stateError`、`title`/`aria-label` 等于本地化文案、按钮第一个子节点仍是 tab 名；
  点 dismiss 后提示条消失而红点**仍在**；
- 修订 g-063 H2 那条：`flexWrap` `'wrap'` → `'nowrap'`，并**加强**为同时断言 `overflowX:'auto'`、`gap:24`、
  分隔线颜色，以及六个按钮各自 `flex:'0 0 auto'` / `whiteSpace:'nowrap'` / `border:'none'` /
  `background:'transparent'`（即「不得等分、不得撑宽」被逐按钮钉住）；
- 修订 g-061 chip 那条：chip 样式改从 `mine-layer` 按钮读（等价修订，断言强度不变）；
- EN sweep 新增一条 case（`data-role=tab-count` + `data-role=tab-update-dot`，`copy: tabPresets/tabUpdateBadge`）
  并把两个 marker 加进 `EN_REQUIRED_MARKERS`：红点的 `title`/`aria-label` 也进「en 渲染不得出现 CJK/裸键」的扫描。

### 一、验收（单行证据）

- evidence: suite=node --test passed=920 failed=0 exit=0 ms=（见交付说明）
- `node scripts/locale-pack.mjs`（校验）与 `--write` 后 `--check` 均为 ok（各 567 键，与生成段逐字一致，exit 0）；
- `node scripts/prepare.mjs` = OK（含 `LOCALE-SYNC` 567 键），exit 0；`node --check client.js` 通过；
- **负向对照（改坏就红后还原）**：① `flexWrap:'nowrap'` 改回 `'wrap'` ⇒ g-063 H2 与 g-070 纯文字用例变红；
  ② `updateOffered` 加回 `dismissed` 判断 ⇒ 红点用例的「dismiss 后仍在」变红；③ 计数未知态改成回退 0 ⇒
  计数两向用例变红；④ 把红点 `title`/`aria-label` 换成硬编码中文 ⇒ EN sweep 的 CJK 扫描变红。
- **基线对照**：改动前 `node --test` = 917 通过 / 0 失败；改动后 920 通过 / 0 失败（净增 3 条新用例，2 条等价修订）。

### 二、未验证项

- **真机未跑**：本 attempt 无浏览器侧执行条件，一级条的实际观感（下划线与分隔线是否真的压在一起、窄容器下
  横向滚动的滚动条样式/触控板手感、浅色主题对比度）未做真机目视，留给主管集成检查点；DOM 结构与颜色 token、
  单行不折行、不撑宽的依据均为代码级 + CSS 规则级断言，**不伪造真机读数**；
- **祖先撑宽只有规则级依据**：`overflow-x:auto` 的滚动容器不会被内容撑宽属 CSS 规则，但未在真实宿主
  `SettingsRoot.module.css` 链上做 DOM 实测（g-063 那条「成因未证实」的溢出仍未复核）；本实现选择的是
  不需要该机制成立也安全的形状；
- `presetCountOf` 只覆盖了「phase/error/presets 数组」三类形状，宿主返回 `presets` 为畸形数组元素
  （非对象项）时按元素个数照数 —— 与 presets tab 列表自身的 lenient 口径一致，未加专门用例。

---

## 150. g-071：把「查看范围」移入「我的 Prompt」，其他 tab 顶部改为只读范围提示（Revision 52，2026-10-16，基线 `6368c9e` 隔离工作树 `g-071-att-01`）

**需求**：设置页的「查看范围」选择器**整体**从 tab bar 上方移入「我的 Prompt」tab 面板内；**读取**页面范围的
其他 tab（「我的预设」/「提示词总览」/「备份与恢复」/「高级」）各自在**面板顶部**显示**一行只读**范围提示；
「版本历史」自 g-038 有自己的 scope，不得与之混同；页面级范围语义（快照 / 覆盖读取 / 导入导出 / 预设请求 /
mine 写入层）**一字不改**。这是负责人对 g-055「与『我的 Prompt』收口为同一功能块但保留在 tab bar 上方」
这一位置决策的修正。

**实现**（`packages/dsh-prompt-setting/client.js`）
- `renderSection` 不再 `children.push(renderPromptBlock(...))`：tab bar 上方 chrome 只剩**两样**（标题行 +
  状态行），页面上不再有 scope 形状的节点；
- `renderMinePanel` 在自身 `h3` 之后渲染 `renderPromptBlock`，即 `data-region="prompt-block"` 现在是
  mine 面板的第一个子块、且**只**存在于 `data-region="mine"` 内部；面板仍带 `promptBlockBandStyle`，
  而 `promptBlockStyle` 去掉了重复的 3px 左边线——嵌套两层会画成两条平行竖线、读成两个块，正是 g-055
  引入该规则要避免的读法；
- 新增 `scopeReadOnlyNote(t, m)`：`m.tab === 'mine' || m.tab === 'history'` 返回 `null`；其余 tab 返回一个
  `p`（`data-region="scope-readonly-note"`、`data-scope-active` = `global` 或会话原始 id、文案
  `tabScopeReadOnly`、范围名复用既有 `scopeName`），作为 `data-region="tab-panel"` 的**第一个子节点**
  渲染，**不含任何控件**（无选择器/输入框/开关/按钮、无 `data-action`）；
- 冻结 marker 与语义未动：`data-region="session"|"scope-summary"|"session-tree"|"prompt-block"`、
  `data-action="scope-toggle"`、`data-scope-open`、`data-mine-target-scope` 全部保持原语义；
  `m.sessionArg` 仍是唯一的页面级范围值，仍是全页唯一改范围的入口（在 mine 面板内）。

**文案 / 门禁**：`locale/{zh,en}.json` 同序新增 `tabScopeReadOnly`（「查看范围：{scope}（只读；在
「我的 Prompt」里更改）」/ `Scope: {scope} (read-only; change it in My Prompt)`），
`node scripts/locale-pack.mjs --write` 重写 `client.js` 生成段；`test/locale.test.mjs` 的
`MAIN_KEY_COUNT` 516 → 517、`TOTAL_KEY_COUNT` 567 → 568，`CONTRACT.md` §13.0/§13.7/§22 同步。
chunk 文件（`client.*.js`）**零改动**，故 `CHUNK_STAMPS` 与 5 个 chunk 摘要不变。

**测试**（`test/client.test.mjs`）
- 新增 1 条：六个 tab 逐个断言「tab bar 上方无 `prompt-block`」「区块只在 mine 面板内、切换按钮同在」
  「四个 tab 各有一行只读提示：`data-scope-active` 与根 `data-session` 同值、文案含可读范围名、内部无
  button/input/select/textarea、无 `data-action`、且是 tab-panel 第一个子节点」「mine/history 无该行」；
  最后在 mine 内把范围改成「全局」，打开「高级」断言提示跟着变（同值、同文案）；
- 修订 g-055 那条（`renders inside`）：`flow === ['prompt-block','tabs']`（区块在 tabs 上方）改写为「区块在
  mine 面板内（按节点同一性钉住）+ tab bar 上方没有它」；`withoutPromptBlockNote` 改为**整树递归**替换
  （旧实现按 `root.children` 映射，区块移走后会找不到块而返回原树，差值 0 是假绿），差值断言 24 → **0**
  （负向对照：区块不在 chrome 里）；R1-2 进一步把该 walk 的递归条件与 `collect` **同口径**（只看
  `props.children`，不再以 `type` 是否存在早退）；
- 首屏预算按新实测值重推：`CHROME_BUDGET_PX` 由 `220 + 4` 改为 **`128 + 4`**（`chromeAboveTabsPx` 实测
  128px），硬上限 310px 不变；注释记录「不收紧就等于 g-055 复核轮 1 诊断过的松预算」；
- 修订 2 条既有用例的**取用位置**（g-038「改页面范围不动历史列表」、advanced 装配状态「全局时怎么说」）：
  范围改在 mine 里改，再切回目标 tab 验证；
- EN sweep 新增 1 条 case（`data-region=scope-readonly-note`、`data-scope-active=s2`、
  `copy: ['tabScopeReadOnly', { scope: 'Second' }]`；「我的预设」用 `chunkFailures` 让它只渲染失败卡片，
  避免把 fixture 里刻意的中文预设文本误报成文案泄漏）；`EN_REQUIRED_MARKERS` 增补 2 项；
- 新增 1 条 helper 单测（R1-2）：把 block 放在**没有 `type`、只有 `props.children`** 的包裹节点之下，断言
  `withoutPromptBlockNote` 仍能去掉 note、保留 card（旧口径的 `type === undefined` 早退会漏掉整棵子树，
  而断言那边仍读到 0 —— 这正是要关掉的假绿通道）。

### 一、验收（单行证据）

- evidence: suite=node --test passed=922 failed=0 exit=0 ms=55329.4 diff=8f/+485/-113 commit=adf4881（主交付）+ R1 返工 5f/+91/-23 commit=6a8d15d（两处 diff 数字由主管按 `git diff --numstat` 真源校正）
- `node scripts/prepare.mjs` = OK（23 项，含 `CHUNK-STAMPS` 5 项一致、`LOCALE-SYNC` 568 键），exit 0；
- `node scripts/locale-pack.mjs --check` 与 `node scripts/client-chunks.mjs`（校验）均 exit 0；
- **负向对照（改坏就红，已全部还原；代码/测试里 `grep -n "NEGATIVE CONTROL"` 为空）**：① 删掉只读提示那一行 ⇒
  新用例红（`presets: exactly one read-only page-scope line`）；② 让「版本历史」也渲染提示 ⇒ 红
  （`history: no read-only page-scope line`）；③ 把 `renderPromptBlock` 临时 push 回 tab 上方（即回到旧布局）⇒
  两条布局用例红（`exactly one data-region=prompt-block`、`mine: no prompt-block above the tab bar`）；
  ④ **R1-2 口径对照**：把 `withoutPromptBlockNote` 的 walk 改回旧口径（`type === undefined` 早退）⇒ 新增的
  helper 单测红（`and comes back with the note dropped: sentence gone, card kept`），证明同口径这条断言有牙齿。
- **基线对照**：基线 `6368c9e` 上全量为 920 通过 / 0 失败（NOTES §149 的实测值；g-070 返工只改注释、
  未动用例数）；本次 922 通过 / 0 失败（净增 2 条用例，1 条改写 + 3 条既有用例等价修订）。

### 二、未验证项

- **真机未跑**：本 attempt 无浏览器侧执行条件。区块移入面板后的真实几何（mine 面板在展开态含选择器时的
  首屏高度、卡与面板标题的实际间距、只读提示行在窄容器下的换行）未做真机目视，留给主管集成检查点；
  离线侧的结论只声明可恒等复算的部分：tab bar 上方 chrome 由 `chromeAboveTabsPx` 按声明式样式计价为
  128px，且「去掉区块 note」的反事实差为 0（区块不在其中）。**不伪造真机读数**；
- **面板内高度未计价**：本次未对 mine 面板自身高度设预算（那属于 tab 内容，不在 g-055 的首屏 chrome 论证
  范围内）；展开选择器时面板随之变高是既有行为，未新增断言；
- 「只读提示无控件」是结构级断言（节点类型 + `data-action` 计数），未做真机可点击性验证——没有控件可言，
  结构判定已足够。

### 三、R1 返工（评审 rev-att-001-01：UNVERIFIED / 无 BLOCK，1 必修 + 1 建议修）

**R1-1（必修）三份 README 的方位描述是事实错误。** picker 已移入 mine 面板、位于该面板 `h3` 之下，但三份
README（仓库根英文、仓库根中文、包内中英对照）仍写「上方 / above the tabs」。修正 6 处表述，中英两侧同步：
- `README.md`：My Prompt 行改为「The "View scope" selector is **inside this panel, under its title** (since
  g-071)…」，并补一句其他 tab 在各自面板顶部只读提示；Version history 行的「independent of the "View scope"
  selector above」改为「…in **My Prompt**」；
- `README_zh.md`：同两处对应改写（「就在**这一面板内、标题之下**（g-071 起）」/「与「我的 Prompt」里的「查看
  范围」互不影响」）；
- `packages/dsh-prompt-setting/README.md`：上述两处的**中英对照各一**，同样改写。
「版本历史」的作用域**解耦语义不变**（它仍与自己面板内的 scope 选择器独立），只去掉「上方」这个方位词。
验证：`grep -rn "above the tabs\|上方.*查看范围\|查看范围.*上方" README.md README_zh.md
packages/dsh-prompt-setting/README.md` ⇒ **零命中**（exit 1），并逐处读过确认 zh/en 含义一致。

**R1-2（建议修）测试 walk helper 与 `collect` 同口径。** `walk` 原以 `node.type === undefined` 早退，而断言
读树用的 `collect` 只看 `props.children`：两者口径不一致，将来一个没有 `type` 的中间包裹节点会让 helper
漏掉其后的子树、替换不到 block，于是「chrome 差值为 0」这条断言**假绿**。已改为「只要有 `props.children`
就递归」（保留数组与原始值的安全处理），并新增 1 条 helper 单测把该口径钉死（block 挂在无 `type` 包裹节点
之下，note 必须被去掉、card 必须留下）；负向对照见验收段的 ④。

**未做（按返工说明）**：真机几何/视觉未动；`m.sessionArg` 语义与任何冻结 marker 未动；提交由主管收口
（R1 = `6a8d15d`）；评审列的既有历史遗留（NOTES §131 追加式历史、test「five tabs」笔误、presets `?session=`
既有断言缺口、`String()` 化差异）不在本次范围内。

**R2（第二轮评审 rev-att-001-02）修正**：`client.js` mine-panel 的 JSDoc 中「whose header is the scope card
above the tabs」是自基线遗留的现行时态方位错误（全文件唯一一处；:4356 属历史叙述、:8710/:8746/:8751 描述
chrome 仍正确），由主管按评审建议改为「at the top of **this panel** since g-071 moved it in from above the
tab bar」。纯注释，零实现/断言改动。

### 四、R4 撤回（负责人真机目视，2026-10-16）

**决定**：负责人看过真机后**否决**四个 tab 的只读范围提示。原话要点：「我的预设」不需要（预设操作与
「我的 prompt」没有直接关联）；「提示词总览」不需要（会用「版本历史」那样的**历史作用域**组件切换作用域）；
「备份与恢复」不需要（按理说应导出插件的所有设置，不该被作用域限制）；「高级」不需要（里面的设置不受作用域
影响）。结论：页面级「查看范围」本就不该是四个 tab 的共同状态——每个 tab 有自己的作用域语义。四个 tab 与
页面作用域**解耦**是另一个目标 **g-073**，不在本次范围。本小节之前 §150 各段（实现 / R1–R3）是过程记录，
其中的四 tab 只读提示 UI 与对应文案**已按本节撤回**。

**纯撤回（不新增行为）**
- `client.js`：删除 `scopeReadOnlyNote()` 与 `scopeReadOnlyNoteStyle`；删除 `renderSection` 中 tab-panel
  首子节点的注入（`tabNote` 与数组展开）及那段注释；文件头、`renderPromptBlock`、`renderSection`、
  mine-panel 的注释同步改写，并注明「四个 tab 不渲染任何 scope 界面，解耦见 g-073」；
- `locale/{zh,en}.json`：删除 `tabScopeReadOnly`，`node scripts/locale-pack.mjs --write` 同步生成段 ⇒ 词典
  回到 **567 键 = 516 主 + 51 `error.<code>`**；`test/locale.test.mjs` 计数常量回到 516/567（注释说明
  Revision 52 是布局修订、不新增键，该键已在 R4 撤回）；
- `test/client.test.mjs`：g-071 六 tab 用例删除只读提示的全部断言（存在性、`data-scope-active`、无控件循环、
  panel 首节点），**保留**「tab bar 上方无 `prompt-block`」「区块只在 mine 面板内 + 切换按钮同在」的位置与
  节点同一性断言，并新增一条**结构断言**（每个 tab 的 `data-region="tab-panel"` 恰有 1 个元素子节点）——
  这是「面板里不得再注入任何东西」的可测形式，也是本轮负向对照的牙齿；删除 EN sweep 为只读提示新增的那条
  case 与 `EN_REQUIRED_MARKERS` 的 2 项；
- 文档：三份 README 删除「其他 tab 只读提示」表述（R1 的方位修正保留）；`CONTRACT.md` §13.0 与 §13.7 撤回
  该条款、改写为「其余 tab 不渲染任何 scope 界面；解耦见 g-073」并新增 Revision 记录，§22 计数回到
  567/516；`CHANGELOG.md` 的 g-071 条目改为「移入 + 负责人否决只读提示 + 解耦另立 g-073」；
- **未动**（本目标要保留的成果）：`renderMinePanel` 里 `renderPromptBlock` 的位置、`CHROME_BUDGET_PX`（132）、
  `withoutPromptBlockNote` 的 walk 口径，以及任何请求构造 / `m.sessionArg` / `layerQuery` / `?session=`——
  过渡期四个 tab 仍按页面 scope 取数，与 g-071 之前的既有行为一致。

**验收（本轮实跑）**
- evidence: suite=node --test passed=922 failed=0 exit=0 ms=59268.4 diff=10f/+102/-214（基于 `fc1898e`，未提交）；
- 用例数与 922 持平（未减少）：R4 撤掉的是 EN sweep 的一条 case 条目、两个 marker 登记，以及一条用例**内部**
  的断言块，没有删除任何 `test(...)` 函数，故总数不变；
- `node scripts/prepare.mjs` = OK（23 项，`LOCALE-SYNC` 567 键）exit 0；`locale-pack --check`、
  `client-chunks` 校验 exit 0；
- `grep -rn "scope-readonly-note\|scopeReadOnlyNote\|tabScopeReadOnly" packages/` ⇒ 仅 `NOTES.md` 本小节与
  §150 的**历史过程记录**命中（有意保留），代码 / 文案 / 测试 / 契约 / CHANGELOG 零命中；
- **负向对照**：临时把提示行加回四个 tab（在 `renderSection` 注入一个 `data-region="scope-readonly-note"` 的
  `p`）⇒ g-071 位置用例红（`presets: the panel holds this tab's own surface, and nothing else`）；还原后
  `grep -rn "NEGATIVE CONTROL"` 在代码/测试中零命中。

## 151. g-074：全量备份与恢复 —— 导出整机安装 + 成对解除导入写锁（Revision 53，2026-10-16，基线 `9e8ed64` 隔离工作树 `g-074-att-01`）

**需求（负责人 2026-10-16）**：「备份与恢复」应当导出插件的**所有**设置，不该被作用域限制；并据此同步解除
导入侧写锁，让备份**真的能恢复回去**。负责人同时明确：**导入依然需要验证格式与字段合法性**——解除写锁
**不等于**放松校验。

**现状（开工前核实）**：`handleExport` 取两层视图后用 `customOverridesOnly` 裁到只剩
`prompt-setting:custom-prompt`，附 `exportScope = {only, omitted}`；完全不含冻结覆盖、预设库、偏好设置，工作区
层只有 `?session=` 解析到的那一个。`assertImportableDocument` 对任何非保留名返回 `403 write-locked`——于是
「全量导出」与「导入写锁」必须**成对**改，否则产出「导得出去、导不回来」的文件。

**设计决定（及被否方案）**

- **文档升为 `version: 2`，读侧同时接受 `1`**（`EXPORT_ACCEPTED_VERSIONS`）。旧备份原样可导；`version: 1` 却带
  `workspaces`/`presets`/`preferences` 的文档判 `400 unexpected-export-field`（半读比拒绝更危险）。被否：直接
  在 v1 上加字段——那样旧客户端会把「全量文档」当合法 v1 读，且无从区分。
- **`workspaces[]` 携带 `root` 绝对路径**。这是 v2 唯一带绝对路径的地方，也是恢复的必要信息（旧文案「no
  absolute path is exported」仍描述 `layers` 与 v1 文档，契约 §10 已就此追加说明）。被否：导出「工作区 id」——
  注册表 id 不保证稳定，且导入时无法映射到真实路径。
- **路径安全两层**：纯层（`validateWorkspaceRoot`）校验绝对路径、无 `..`、无控制字符、非卷根；宿主层
  （`assertKnownWorkspaceRoot`）要求 root 在本机 `workspaceRegistry.list()` 里，否则 `400 unknown-workspace-root`
  整体拒绝。被否：未注册 root 就跳过（silent partial import 正是要防的失败形态）；被否：按 root 自由写入（那
  等于让文档指定任意磁盘路径）。代价已知并写进契约：跨机备份需先在本机打开对应工作区。
- **校验只增不减**：层名白名单（未知层名从「静默忽略」改为拒绝）、每个条目字段（复用 `validateOverride`，带
  定位信息）、预设库与偏好文档各自**严格**校验（新增 `validatePresetsDocument`、`validatePreferencesDocument`；
  未知偏好键**拒绝**而非忽略——忽略会让「恢复了备份但开关没回来」）。全部发生在任何落盘之前。
- **四种文件一次批次提交**：`writeConfigsAtomically` 泛化为 `writeDocumentsAtomically`（每个文档 staged + 用
  自己的 reader 回读校验，全部通过后才逐个 rename），`writeConfigsAtomically` 变薄包装以保持既有错误码与断言。
  这样「零写入拒绝」覆盖整份备份，而不只是一个文件族。
- **`?layer=` 只收窄两层视图**：安装级文档此时不应用、并在 `skipped` 里声明条目数（不半应用）。被否：
  让 `?layer=user` 顺带替换预设库——用户不会预期。
- **`exportScope` 语义更新**（契约要求）：`full: true`、`only: null`、`layers.<layer>`（携带条数）、
  `workspaces`、`presets`、`preferences`、`omitted`（全 `0`，保留给旧读者）、`unavailable`（库/偏好读不出来时
  给原因，且**不携带**——空库当全量导出会在恢复时清掉用户真库）。
- 删除 `customOverridesOnly` 与 `assertImportableDocument`（Revision 7 那套的两个半边，均已被废止，且无其它
  调用者）；`write-locked` 仍保留在 `PUT` / 单名 `DELETE` 上。

**改动清单**

| 文件 | 加了什么 |
| --- | --- |
| `core/transfer.js` | `EXPORT_VERSION=2`、`EXPORT_ACCEPTED_VERSIONS`；`buildExport` 带 `workspaces`/`presets`/`preferences`；`parseExport` 增加层名白名单、`workspaces[]` 校验（`parseExportWorkspaces`）、两个安装级文档的严格校验、v1/v2 规则；`validateWorkspaceRoot` |
| `core/presets.js` | `validatePresetsDocument`（严格：顶层键、版本、preset 条目 id/name/action/text/时间戳、id 唯一、`applied` 记录与 stack 逐项） |
| `core/update.js` | `PREFERENCE_KEYS`、`validatePreferencesDocument`（已知键类型与取值域，未知键拒绝） |
| `core/custom.js` | `exportScope` 改为全量语义；删除 `customOverridesOnly` / `assertImportableDocument` / `nameList` |
| `core/store.js` | `writeDocumentsAtomically`（泛化的多文档 staged+回读+rename）；`writeConfigsAtomically` 变薄包装 |
| `index.js` | `handleExport` 全量（`workspaceLayerExports` 遍历注册表全部工作区 + 读库/偏好 + `unavailable`）；`handleImport` 重构为统一 `units` 模型（层视图 + 工作区 + 两个安装级文档），`assertKnownWorkspaceRoot`、去重/冲突拒绝、预检先于落盘、单批提交 |
| `test/transfer.test.mjs` | v2 文档、v1 兼容、层名白名单、workspaces 结构、路径形状、presets/preferences 严格校验（16 → 23 例） |
| `test/custom.test.mjs` | `exportScope` 新语义；删除两个已废止函数的用例 |
| `test/stage2.test.mjs` | 全量导出断言、冻结项不再被丢、**往返等价**、**写锁解除后真的写入**、多工作区恢复、未注册 root 整体拒绝、库/偏好不可读 409、库不可读不导出为空、负向表扩到 22 例（含路径越界/相对路径/卷根/未知层名/presets/preferences 非法）且**每条都跑 dry-run 同码 + 6 个文件哈希不变**（40 → 45 例） |
| `test/presets.test.mjs` | 原「预设不进导出」用例改写为「库作为顶层文档随备份走、层文件形状不变」 |
| `test/route.test.mjs` | 结构断言接受泛化后的批量写入器名 |
| `CONTRACT.md` | §10、§11.1、新 §11.7、§4.4 错误码表、§15.7、§15.8、§20.8、§7 概览追加 Revision 53；§11.6 残余风险措辞扩到「四种文件」 |
| `README.md` / `README_zh.md` / `packages/.../README.md` | 写入面例外（`import`）与「备份与恢复」能力描述同步 |
| `CHANGELOG.md` | `[Unreleased] / Changed` 追加 g-074 中英条目 |

**验收（本轮实跑）**

- evidence: suite=node --test(test/*.test.mjs) passed=930 failed=0 exit=0 ms=53518 diff=17f/+1879/-290 commit=9e8ed64（基线，未提交）
- `node scripts/prepare.mjs` = OK（23 项，`LOCALE-SYNC` 567 键）exit 0；
- 用例总数 **922 → 930**（`custom.test.mjs` 17 → 13：**删 5 例、新增 1 例**；`transfer.test.mjs` 16 → 23；
  `stage2.test.mjs` 40 → 45，其余文件不变）。被删的 5 例 `custom.test.mjs` 用例断言的正是本轮明确废止的行为
  （`customOverridesOnly`、`assertImportableDocument`、旧 `exportScope` 口径），其**反面**已在 `stage2.test.mjs`
  （全量导出、写锁解除后真的写入、往返等价）与 `transfer.test.mjs`（v1 兼容、路径与文档校验）重建；没有删除
  任何仍成立的行为断言；
- **负向对照（改坏就会红）**：把 `parseExport` 的 `validateWorkspaceRoot` 调用换成直接 `entry.root` ⇒
  `transfer: the workspaces array is validated entry by entry`、`stage2: every rejected import leaves … byte-identical`
  两条红；把 `handleImport` 的 `assertKnownWorkspaceRoot` 换成 `return root` ⇒ `stage2: a workspace layer the
  profile does not register aborts the whole import, library included` 红（`/tmp/not-a-registered-dsh-workspace`
  会被真的写盘）；还原后全绿；
- **基线对照**：未改动的 `test/history.test.mjs`（`writeConfigsAtomically` 的三条原子性用例）在泛化后仍绿，
  证明 `writeDocumentsAtomically` 没有改变既有错误码与「staged 失败不落盘」语义。

**未验证 / 残余**

- 真机 `dsh web` 里点一次「导出 → 导入」的目视核验未做（本轮全部走离线 fake Host；`handleExport`/`handleImport`
  未在真实 `workspaceRegistry` 上跑过）。判据要求的是离线全绿 + prepare 门禁，已满足；
- 跨机恢复的缺口是**有意的**：v2 文档里的工作区 root 必须在本机注册表内，否则整体 `400 unknown-workspace-root`；
- 新错误码（`unknown-workspace-root`、`invalid-workspace-root`、`presets-not-writable`、`unknown-preference` …）
  暂无 `error.<code>` 的 zh/en 文案，UI 走 `errUnknown` 兜底并如实显示原始 code——与既有 presets 路由的错误码
  （`invalid-presets`、`preset-not-found` 等）同样未登记文案，保持一致；若要补，需同步 `locale/*.json`、
  `scripts/locale-pack.mjs --write`、`test/locale.test.mjs` 的 516+51 计数与契约 §22。

### 151.1 R1 返工：`presets.applied[].workspaceRoot` 与 `workspaces[].root` 同规则（评审 rev-att-001-01 BLOCK）

**评审结论（主管亲跑 PoC 确认）**：路径安全可绕过。一份备份文档可以命名任意磁盘路径，随后删除预设会写到那个
路径——`import 200` → `DELETE /presets 200` → 受害目录（未注册）里的 `overrides.json` 被真实改写。

**根因（三条）**：① `core/presets.js` 的 `validateAppliedEntry` 对 `workspaceRoot` 只查「非空字符串」，与同语义的
`workspaces[].root`（`validateWorkspaceRoot` + `assertKnownWorkspaceRoot`）口径不一致；② `handleDeletePreset`
phase 1/2 直接用记录里的 root 拼 `workspaceConfigPath(root)` 并 `writeConfig` + `cacheWritten`，全程未过注册表；
③ `assertKnownWorkspaceRoot` 当时只有 1 个调用点（import 的 `workspaces[]` 循环）。附带第四点：导入把未注册 root
写进 `presets.json` 后，缓存/导出侧也可能把它当成工作区层发布出去（PoC2：`GET /export` 报了未注册 root）。
违反的不变量：判据 2「路径不得越界」、契约「No field of the document can name a path」、以及 §151 里我自己写下
的「被否：按 root 自由写入（那等于让文档指定任意磁盘路径）」。

**修复（逐条对应主管清单）**

1. **抽出独立纯模块 `core/workspace-root.js`**（`MAX_WORKSPACE_ROOT_LENGTH`、`validateWorkspaceRoot(value, where)`），
   `core/transfer.js` 与 `core/presets.js` 共用同一个函数，从结构上消除漂移（曾因 `transfer.js → presets.js` 的
   依赖方向无法直接复用才各写一份）。`transfer.js` 仍再导出该函数，既有 import 路径不变。
2. **`validateAppliedEntry` 复用同一形状规则**（绝对路径、无 `..`、无控制字符、非卷根），错误码
   `invalid-workspace-root`，消息带 `applied[i].workspaceRoot` 定位。
3. **`handleDeletePreset` 对每个 `applied` root 调 `assertKnownWorkspaceRoot`**（与 import 同口径）：未注册即
   `400 unknown-workspace-root`，在 phase 1 读任何一层之前决定，库与所有层文件逐字节不变、预设不删。
4. **`handleImport` 对 `presets.applied[].workspaceRoot` 同样过注册表白名单**（整体拒绝、零写入）——这是 PoC 的
   入口。
5. **导出侧自洽**：`workspaceLayerExports()` 只发布注册表列出的工作区；并且存储中指向未注册工作区的 `applied`
   记录**不再随备份携带**，条数在 `exportScope.omittedApplied` 里声明（不静默）。于是「插件自己产出的备份」一定能
   被插件自己的导入接受；往返一次还会把这类无法还原的脏记录自愈掉。
6. **契约同步**：§11.7 追加 R1 段（`applied` 同规则、三条防线）、§11.1 校验清单补 `applied`、§4.4 的
   `invalid-workspace-root` / `unknown-workspace-root` / `unexpected-export-field`（`null` 视为未携带）改写、
   §10 的 `presets` 行与 `exportScope.omittedApplied` 行、§20.4 与 §20.7 的 presets 路由错误面、§11.7 首句
   「No field of the document can name a path」**修正为**「…a path *this profile does not own*」。

**测试（PoC 改造进负向用例，修复后必须变红）**

- `stage2: an imported library naming an unregistered workspace is refused whole (R1 PoC)` —— 导入 400 + 库哈希不变 +
  受害文件哈希不变 + dry-run 同码 + 无 temp；**改造自 `/tmp/g074-poc.test.mjs`**；
- `stage2: deleting a preset never writes into an applied root the profile does not register (R1 PoC)` —— 手写库记录
  指向未注册目录（另一台机器同步来的项目目录），`DELETE /presets?id=` 400、受害文件与库哈希不变、预设仍在；
  相对路径记录同码拒绝；**改造自 PoC 的第 2 段**；
- `stage2: an export never publishes an unregistered applied root, and its own backup imports back (R1 PoC2)` ——
  `workspaces[]` 只含注册 root、`presets.applied` 不含不可还原记录、`omittedApplied: 1`，且该备份原样导入 200
  （自相矛盾消除）；**改造自 `/tmp/g074-poc2.test.mjs`**；
- `transfer: an applied record names the very same workspace root the workspaces array does` —— 10 个非法 root 的
  形状负向 + 「同一 bad root 在两个字段上答案相同」的一致性断言。

**验收（R1 实跑，基于 b791545 之上的工作树、未提交）**

- evidence: suite=node --test(test/*.test.mjs) passed=934 failed=0 exit=0 ms=52478 diff=11f/+507/-77（含新增
  `core/workspace-root.js` 79 行）；`node scripts/prepare.mjs` = OK（23 项，LOCALE-SYNC 567 键）exit 0；
- **R1 负向对照（改坏就会红，均已还原、`grep NEGATIVE CONTROL` 零命中）**：① 去掉 `validateAppliedEntry` 里的
  `validateWorkspaceRoot` 调用 ⇒ `transfer: an applied record names the very same workspace root …` 红；
  ② 同时去掉 `handleImport` 与 `handleDeletePreset` 的 `assertKnownWorkspaceRoot` 调用 ⇒ 两条 R1 stage2 用例
  （PoC1 导入、删除阶段）**同时红**——后者正是「受害文件被改写」的那条；
- **PoC 复跑（修复前 pass / 修复后 fail）**：`/tmp/g074-poc.test.mjs` 修复前 `[1] 200`+`[2] 200`+受害文件被改写
  （PoC pass）；修复后 `[1] import status = 400`、删除阶段不可达，PoC **fail**。`/tmp/g074-poc2.test.mjs` 同样
  由 pass 转 fail（`[1] import status = 400`，不再有 `[3]` 的未注册 root 导出）；
- 用例数 930 → 934（transfer +1、stage2 +3）。

### 151.2 R2 返工：契约与「同一语义两处口径」收口（评审 rev-att-001-02 BLOCK，唯一阻断项＝判据 6）

**评审结论**：实现面与 R1 安全修复全部通过；阻断理由只有一条——**契约同步未达成**：4 处规范性内容仍以现在时描述 Revision 53 已废止的行为。教训很明确：**「声称改了但没改」比没改更糟**，所以本轮除修复外做了一次全文关键词自查（见下）。

**R2-1 §10 Response 200 示例（原 `CONTRACT.md:1669`）**：示例仍是 Revision 7 形状（`version: 1`、无三字段、`only`/非零 `omitted`），且无历史标注。→ 按评审推荐①**更新为 Revision 53 形状**：`version: 2` + `workspaces[]`/`presets`/`preferences` + 新 `exportScope`（`full/only: null/layers/workspaces/presets/preferences/omittedApplied/omitted 全 0/unavailable`），并在示例正前方写明「这是本路由今天的响应」；紧随其后的说明句同步（层视图不含路径、文档里唯一的绝对路径是工作区 `root`、`?layer=` 只收窄层视图）。

**R2-2 同节 Revision 7 的 `exportScope` 表（原 `:1688-1692`）**：`only` 行仍写「唯一允许携带的 section 名」。→ 段标题下加斜体**Superseded by Revision 53** 标注（说明该形状与表都属 Revision 7、`only` 今天是 `null`），并把三行都标为「**Revision 7 only**」+ 现值说明。

**R2-3 §15.7 标题与首段（原 `:4552-4559`）**：标题「Import: names only, and never silently」与首段「…is refused with `403 write-locked`」正是被废止的行为。→ 标题改为「**Import: the write lock is gone, the checks are not**（Revision 7; lock removed in Revision 53）」，并在首段前加斜体废置标注（照 §11.1 step 3 的处理方式），首段保留为历史。

**R2-4 §15.8 表格两行（原 `:4618-4619`）**：`Exported`/`Imported` 两行仍是旧值，而同节段落声称「changes two rows」——声称改了却没改。→ 按评审推荐①**把两行改成新值**（`Exported | yes — the whole layer travels (§10)`、`Imported | yes — the lock is gone (§15.7)`），段落措辞同步为「changed two rows … (the two `403 write-locked` rows were the Revision 7 values and are gone from the table)」——现在这句与表格一致。

**R2-5 偏好地址的「同一语义两处口径」（`core/update.js`）**：`validatePreferencesDocument` 的 `downloadRegionRegistry` 原本只查非空 + 长度，而 route 侧用 `validateRegistryAddress`（http/https、无凭证、无 query/fragment）。→ **复用同一函数**（`validateRegistryAddress`），并把自洽性补全到导出侧：`handleExport` 用 `validatePreferencesDocument` 复核即将携带的 preferences，**不符合导入口径就不携带**，原因写进 `exportScope.unavailable.preferences`（与 R1 对 `applied` 记录的做法同构）。**值不重写**（不做尾斜杠规范化）——导入写出文档里原样的值，往返字节稳定；route 侧仍按自己的口径规范化它存储的值。

**R2-6 读面宽松（`core/presets.js:135`）**：`normalizeStoredApplied` 对 `workspaceRoot` 仍只查非空字符串。按主管裁定**读面保持宽松不变**，并补两件事：① 该函数 JSDoc 里显式写明这是**有意的**（历史脏记录不得让页面读不出库）；② 追加不变量声明——「**读面宽松 + 每个消费点必须过注册表白名单**」，并逐一列出三个消费点为何满足（`appliedRootsOf` → 删除预设路由已过白名单；同一函数 → `planPresetRemoval` 的 `currentOf` 只被该路由触达；`publicApplied` 只报告字符串、不拼路径）；`GET /export` 另有 `omittedApplied` 兜底。契约 §11.7 同步写入该不变量。

**全文自查（针对本次变更面，证明扫过而不是声称扫过）**

| 关键词 | 命中 | 处置 |
| --- | --- | --- |
| `"only": "prompt-setting:custom-prompt"` | **0** | 示例已换成 v2（`only: null`） |
| `names only` | **0** | §15.7 标题已改语义 |
| `customOverridesOnly` | 1（§10「`customOverridesOnly` is gone」） | 该命中正是「已移除」的声明，保留 |
| `403 write-locked` | 16 | 10 处属 **PUT／单名 DELETE 写面**（§Rev7 bullets 的 PUT/DELETE 项、§4.1、§4 verdict、§12.2、§13、§15.5 表、§15.8 表的 `PUT`/`DELETE` 行）——现在时正确；6 处属**导入历史**且全部带废置标注：§Rev7 概览两 bullet（本轮补 inline「withdrawn in Revision 53」）、§4.4 段（紧随其后「this paragraph is now a history note」）、§11.1 step 3（本轮补 inline「this step is gone in Revision 53」）、§15.7 首段（段前斜体废置标注）、§15.7 的 Revision 53 说明段、§15.8 的 Revision 53 说明段 |
| `"version": 1`（作为导出文档当前版本） | 0（4 处命中分别是 v2 示例里的 `presets.version`、`overrides.json` 示例、两处 `presets.json` 示例） | 无需改 |
| 非零 `omitted` 示例 | **0** | v2 示例里为全 0 |
| `No absolute path is exported` | **0** | R1 已改写为「唯一绝对路径是工作区 `root`」 |
| `reserved section only`（导入/导出语境） | §10 Revision 7 段（已标 Superseded）、§4.1/§12.1/§13 的 PUT/DELETE 语境（正确） | 无需改 |

**验收（R2 实跑，基于 75515eb 之上的工作树、未提交）**

- evidence: suite=node --test(test/*.test.mjs) passed=935 failed=0 exit=0 ms=56297；`node scripts/prepare.mjs` = OK（23 项，`LOCALE-SYNC` 567 键）exit 0；
- 用例数 934 → 935（新增 stage2 `… registry address the route would refuse … (R2)` 一条；transfer 的 preferences 负向表加 5 个非法地址 + 1 条「合法地址原样往返」断言，都在既有用例内）；
- `grep -n '"only": "prompt-setting:custom-prompt"\|names only' CONTRACT.md` ⇒ **零命中**；`403 write-locked` 的 16 处按上表分类，导入语境的 6 处全部带废置标注。

### 151.3 R3 返工：5 处新不一致 + **行为驱动的契约核对**（评审 rev-att-001-03 BLOCK，仍是判据 6）

**评审结论**：实现面/安全面/测试面全部通过；阻断仍是契约同步——4 处**新**不一致 + 1 处表述过强。评审同时指出方法缺陷：R3-4 那句旧行为表述**不含任何关键词**，因此从 R1/R2 的关键词自查里整句逃掉了。本轮按要求**换方法**：按**行为**逐条在全文定位其**所有**表述。

**5 处修复**

| # | 位置（修改后行号） | 问题 | 处置 |
| --- | --- | --- | --- |
| R3-1 | §15.8 说明段 `:4734-4739` | 括号句说「两行 `403 write-locked` 是 Revision 7 值、已从表中移除」，与表格（`PUT`/`DELETE` 仍是 `403`）及同段「Its `PUT` … rows are **unchanged** (`403 write-locked`)」三处互斥；且 `Exported` 的旧值是 `no — counted in exportScope.omitted`，从来不是 403 | 括号句改为「**Their** Revision 7 values (`no — counted in exportScope.omitted` and `403 write-locked`) are gone, replaced by `yes`」，并通读整段确认三处一致 |
| R3-2 | §11.6 `:1930-1934`、§4.4 `:1121` | 实现是 `… file(s) were already replaced`（`core/store.js`），契约却写 `layers`，同段又声称「it says "file(s)" where it used to say "layer(s)"」 | 两处都改为 **`file(s)`** 表述（§4.4 行同时注明批次覆盖四类文件） |
| R3-3 | §11.2 示例 `:1853-1893` | 示例缺 `workspaces`/`importedWorkspaces`/`workspaceTotals`/`presets`/`preferences`（与 §11.7 打架），且无历史标注 | 示例补成实际形状（含六个新字段 + `schema`/`exportedAt`），并加一段说明哪些键只在 dry-run / 实际写时出现、`totals` 只算层视图、`workspaceTotals` 单独算工作区 |
| R3-4 | §19.1 `:6483-6489` | 「`PUT`、单名 `DELETE` **和 `POST /import`** all refuse any other name」——import 已不再拒绝；该句不含关键词，逃过前两轮自查 | 改为「`PUT` 与单名 `DELETE` refuse any other name」+ 括号更正「`POST /import` 自 Revision 53 起不再有名字锁；下面结论不变」 |
| R3-5 | §11.7 `:2019-2027` | 「what the document carried is what is written」过强：`validatePreferencesDocument` 返回 `normalizePreferences`（address 会 trim、缺 `updateCheck` 补默认 `true`） | 限定为「import applies **no URL normalization of its own**（不重写尾斜杠），地址按文档携带（trim 后）写入」并显式说明存储值仍是 normalizer 的输出 |

**行为驱动的全文核对表**（8 条行为 → 契约位置 → 当前表述 → 处置；行号为 R3 修改后）

| 行为（当前实现） | 契约中它的**所有**表述（§ + 行） | 当前表述 / 处置 |
| --- | --- | --- |
| ① 导入对非 reserved 名**不再拒绝**（无写锁） | §7 概览 bullet `:142`；§11.1 step 3 `:1804`；§11.1 R53 段 `:1825-1841`；§15.7 标题+废置注 `:4650-4665`；§15.7 R53 段 `:4686-4714`；§19.1 `:6483-6489` | 旧行为表述全部保留为历史并**逐处带废置/更正标注**：`:142` inline「withdrawn in Revision 53」、`:1804` inline「this step is gone in Revision 53」、`:4650` 斜体废置注、`:6483` R3-4 本轮更正；`:1825`/`:4686` 为 Revision 53 的正向表述 |
| ② 导出**不再**只带 reserved（`customOverridesOnly` 已删） | §7 概览 bullet `:145`；§4.1 标题 `:994`（PUT 语境）；§10 Rev7 段 `:1715-1740`；§10 Rev36 段 `:1741-1746`；§10 v2 表 `:1756`；§15.7 `:4682-4685`；§20「why a third file」`:2633-2644`；§20.8 `:6975-6983` | `:145` inline withdrawn；`:1715` 段标 Superseded；`:1741` 本轮加 inline「one override per layer 是 R7–52 表述」；`:1756` 明说「Nothing is filtered; `customOverridesOnly` is gone」；`:4682` 本轮加 inline（v2 下多条目再次可达）；`:2633` 本轮加「Revision 37–52 反对把库放进导出文档，R53 推翻了这一半」；`:6975` 本轮加 inline「superseded by Revision 53」（其后有撤回段） |
| ③ `exportScope` 语义（`full/only:null/omitted 恒 0/omittedApplied/unavailable`） | §7 概览 bullet `:144`；§10 v2 示例 `:1691-1701`；§10 Rev7 段+表 `:1715-1740`；§10 v2 表 `:1771-1789`；§10 说明段 `:1736-1737` | `:144` inline withdrawn；`:1715` 标注**只覆盖「the table below」**（R3 本轮修掉 R2 引入的「the shape above」错句，因为示例已换成 v2）；`:1728-1730` 三行标「Revision 7 only」+ 现值；`:1771` 起为新语义全表（含 `omittedApplied`） |
| ④ 导出范围＝**全部注册工作区**（不再只含 `?session=` 解析到的那一个） | §5.x 层解析表 `:1055`（单会话语境，正确）；§10 v2 表 `:1757`；§10 说明 `:1711-1713`；§1/§7 概览（无 export 范围表述） | `:1757` 明说「One entry per **workspace layer the Host registers** … 不再取决于哪个会话提问，按 `root` 排序」；`:1711` 说明 `?layer=` 不收窄安装级半区；`:1055` 是「某会话解析到哪一层」的通用说明，与导出全量不冲突（未改） |
| ⑤ 未注册 workspace root → **整体拒绝零写入**（import 与 delete-preset 同口径） | §4.4 `:1127`；§11.1 `:1836`；§11.7 `:1947-1963`（含 R1 三防线）；§11.7 R1 段 `:2012-2029`；§20.4 `:6773-6810`；§20.7 `:6963` | 全部为 Revision 53/R1 的正向表述；`:1947` 首句已限定为「a path *this profile does not own*」；无旧行为残留 |
| ⑥ `import-commit-failed` 消息措辞 | §4.4 `:1121`；§11.6 `:1928-1934` | R3-2 本轮把两处 `layers` 改为 **`file(s)`**，与 `core/store.js` 一致 |
| ⑦ 预设库与偏好**纳入**导出/导入 | §1/§7 概览 `:156`；§10 v2 表 `:1758-1759`；§10 `:1788`（`unavailable`）；§11.2 `:1884`；§11.7 `:1947-2050`；§20.6 `:2659-2666`；§20.8 `:6975-7000` | `:1758-1759` 正向（库/偏好为顶层字段，含 R1/R2 的省略规则）；`:1788` 声明省略原因；`:2659` 本轮加 inline 更正「R53 推翻了『库不进备份』这一半」；`:6975` 本轮加 inline「superseded」（其后撤回段说明库已随备份走）；`:6985` 起为正向段 |
| ⑧ 文档 `version`（1→2，读侧接受 2/1）与层名白名单 | §10 标题 `:1653`；§10 v2 示例 `:1662`；§10 说明 `:1705-1713`；§10 v2 段 `:1761-1767`；§4.4 `:1111`（version）、`:1122`（层名）；§11.1 `:1829` | `:1653` 标题标「full backup in Revision 53」；`:1761` 明说「writes 2, still accepts 1」；`:1111` 本轮补「writes `2` and reads `2` and `1`」；`:1122`/`:1829` 层名白名单为 Revision 53 正向表述 |

**方法对比（为什么这次能覆盖 R3-4）**：关键词自查只覆盖「我预料到的措辞」；行为驱动核对按「这条行为在契约里可能被怎么描述」逐条穷举（例如行为①除 `403 write-locked` 外还查 `refuse any other name`/`may be imported`/`must carry no section name`，行为⑦除 `presets` 外还查 `travels in an export`/`backup is portable`/`why a third file`），因而找到了 R3-4（§19.1）与另外两处评审未点到的遗漏：§20.6 的「No preset travels in `GET /export`」、§20「why a third file」里的「a backup is portable and a catalogue is not」。

**验收（R3 实跑，基于 3dc08e9 之上的工作树、未提交）**

- evidence: suite=node --test(test/*.test.mjs) passed=935 failed=0 exit=0 ms=52428；`node scripts/prepare.mjs` = OK（23 项，`LOCALE-SYNC` 567 键）exit 0（纯文档改动，用例数不变）；
- `grep -n "how many layers\|refuse any other name\|are gone from the table" CONTRACT.md` ⇒ **零命中**。

### 151.4 R4 返工：4 处修复 + **章节驱动的穷举覆盖**（评审 rev-att-001-04 BLOCK，仍是判据 6）

**评审诊断（我认可）**：R3 的「行为驱动」解决了**措辞**覆盖，但没解决**章节识别错误**造成的**范围**覆盖——我把文档开头的「Revision 7 概览」(`:142/:144/:145`) 当成了「§7 概览」，而真正的 **§7 Known limitations**（`:1321` 起）整章不在穷举范围内，`git diff` 也确认没有任何 hunk 触及 1321–1440。结论：**只要「找的范围」是猜的，就一定会漏** ⇒ 本轮把范围也变成可核验的机械清单。

**4 处修复（行号＝当前文件，由内容锚点脚本取得）**

| # | 位置 | 问题 | 处置 |
| --- | --- | --- | --- |
| R4-1 | §15.6 `:4654-4665` | 「no route can create, update or **import** one any more」在 Revision 53 下是假的（`:4742` 的 `Imported | yes` 与之互斥） | 改为「no **write** route can create or update one any more *(Revision 7–52; the import half … withdrawn in Revision 53)*」，并在「hand-editing」bullet 后补「an **import** can bring one in — or drop one in `mode=replace`」 |
| R4-2 | §7 Known limitations `:1395-1400`（item 16）、`:1420-1422`（item 21） | 两处现在时、零标注：item 16「No route creates, updates or **imports** one」；item 21「can only be removed by the layer-wide `?legacy=true` clear or by hand」 | item 16 改为「No **write** route … *(Revision 7–52 also said no route **imports** one; Revision 53 withdrew that half)*」；item 21 补「or — since Revision 53 — by importing a backup that carries the layer without that entry (`mode=replace`，§11.4)」 |
| R4-3 | §11.2 示例 `:1863` + 说明 `:1890-1896` | 示例头 `"dryRun": false` 却带 `schema`/`exportedAt`（实现里这两键**只在 dry-run 分支**） | 按评审②：从示例移除 `schema`/`exportedAt`，说明句改为「`schema`/`exportedAt` are echoed on the `?dryRun=true` answer **only**，`written`/`history` 只在真实导入出现——示例带后者不带前者」 |
| R4-4 | `:4669-4675`（§15.7 注）、`:638-639`（§1 表）、`:1774`（§10 悬空指代） | ① 废置注只声称盖「two paragraphs」，而第 3 段（`:4702` 之前）同样含旧锁表述；② §1 的 export 行仍写「One or both layers」；③ 「The portability sentence above」是悬空指代（全文 `portab` 只剩 `:2645` 的历史引用） | ① 注改为「The **three paragraphs** below describe the Revision 7 lock（前两段陈述规则、第三段在 Revision 36 后复述）」；② export 行改为「The **whole installation** … full backup since Revision 53」、import 行补「name-based write lock removed in Revision 53」；③ 改写为「A document's **layer views** are therefore still portable in the Revision 4 sense…」 |
| R4-5 | §Rev7 概览最后一条 bullet `:149-153` + 撤回段 `:154-163` | **主管要求的 `grep "import one any more"` 复核时新发现**：该 bullet（「an existing override … no route can create, update or **import** one any more」）同样含旧行为且无 inline 标注；撤回段还写着「withdraws **two** of those bullets」，与该 bullet 的第三处「or import」不符 | 该 bullet 改为「no **write** route can create or update one any more *(Revision 7–52 also said no route **imports** one; Revision 53 withdrew that half)*」；撤回段改为「withdraws the migration half of **three** of those bullets」并把第三种点明 |

**章节覆盖表（机械提取 `grep -n "^## "` 得到的 22 章，每章一行）**

> ⚠️ **本表的行号已过期，勿引用**：R4 的最后一个 hunk（在 §1 之前插入 4 行）使其后所有行号整体下移，而本表的取号是在那次编辑**之前**跑的。**以 §151.5 的「R5 行号重取表」为准**（那是在当前文件上重跑的结果）；本表只保留「哪一章涉及哪些行为」的判断结论。

| 章（行范围） | 涉及 Rev53 行为？ | 契约位置（当前行号） | 当前表述 → 处置 |
| --- | --- | --- | --- |
| §1 Routes and methods (626-670) | 是：export/import 能力描述 | `:638-639` | 旧「One or both layers」→「whole installation…full backup since Revision 53」；import 行补「name-based write lock removed in Revision 53」（**R4-4② 本轮修**） |
| §2 snapshot (671-955) | 否 | — | 装配/快照视图不写文件；`:931` 的「unregistered」指路由随插件卸载 |
| §3 overrides GET (956-991) | 否 | — | 纯读面 |
| §4 PUT/DELETE + 错误码 (992-1163) | 是：写锁仍生效 + 新错误码 | `:1011`,`:1071`,`:1098` 写锁（正确）；`:1111-1127` 错误码表；`:1133-1136` `write-locked` 的 Revision 53 note；`:1150-1156` history note | 写锁行现在时**正确**（PUT/单名 DELETE）；导出相关新码与 note 已加 |
| §5 Semantics (1164-1278) | 否 | — | 合并/装配语义；`:1199` 的 byte-identical 指渲染 |
| §6 E1–E5 (1279-1320) | 否 | — | 实机测量结论 |
| **§7 Known limitations (1321-1444)** | **是（R3 曾整章漏扫）** | `:1395-1400` item 16、`:1420-1422` item 21 | 旧「No route … imports one」「only … or by hand」→ **R4-2 本轮加 Revision 53 更正**；其余条目（:1346/:1385/:1438）与本次变更无关 |
| §8 history (1445-1568) | 否 | — | 变更日志 |
| §9 diff (1569-1656) | 否 | — | 版本对比 |
| §10 export (1657-1797) | 是 | `:1662-1704` v2 示例；`:1719-1741` Rev7 段+表；`:1745-1749` Rev36 inline；`:1753-1797` v2 段 + `exportScope` 表（含 `omittedApplied`）；`:1774` 端口性表述 | R2/R3/R4 逐处处理；`:1774` 悬空指代 **R4-4③ 本轮修** |
| §11 import (1798-2073) | 是 | `:1809-1811` step 3 inline；`:1826-1856` R53 校验清单；`:1859-1896` 响应示例+说明；`:1945-2072` §11.7（三防线、读面不变量、R2 段） | 全部正确；示例 **R4-3 本轮修** |
| §12 DELETE overrides (2074-2177) | 是：写锁仍生效 | `:2108`,`:2146`,`:2164` | 单名 DELETE 仍 `403 write-locked` —— 现在时**正确** |
| §13 Client-side (2178-4165) | 是：库/备份关系、导入预览 UI | `:2524`,`:2603` 写面语境（正确）；`:2638-2646` why-a-third-file（R3 本轮修）；`:3924` 导入预览客户端行为（未变） | 正确/已修 |
| §14 build stamp (4166-4493) | 否 | — | 构建戳 |
| §15 owned section + write lock (4494-4886) | 是（主场） | `:4607-4632` §15.5 写锁表（PUT/DELETE，正确）；`:4654-4665` §15.6（**R4-1**）；`:4667-4745` §15.7（**R4-4①** 注覆盖前三段、`:4702` 第 4 段 inline、R53 段）；`:4737-4750` §15.8（R3-1 修） | 全部正确 |
| §16 interpolate (4887-5421) | 否 | — | 插值开关；`:5111` 提及 import 只是说明同一校验的覆盖面 |
| §17 update check (5422-6039) | 否（R2-5 的校验函数来自本章路由） | — | 本章不描述导出/导入；`validateRegistryAddress` 由 §11.7 `:2037` 引用 |
| §18 install (6040-6490) | 否 | — | 官方安装流程 |
| §19 rollback (6491-6656) | 是：前提句 | `:6502-6505` | 旧「`PUT`、单名 `DELETE` 和 `POST /import` all refuse any other name」→ **R4-4 前身（R3-4）本轮复核**为两条写路由 + import 更正 |
| §20 preset library (6657-7148) | 是 | `:6800-6848` §20.4（R1 白名单）；`:6990` §20.7 表；`:7002-7022` §20.8（R3 inline + 撤回段）；`:2638`（§13）why-a-third-file | 正确/已修 |
| §21 assembly notice (7149-7436) | 否 | — | 会话内提示 |
| §22 locale (7437-7501) | 否 | — | 文案字典 |

**行号自查（评审抽查发现上一版两处行号不存在）**：确认属实——上版写的 `§15.7 :4682` 与 `§20.8 :6975` 在当前文件里分别是 `:4702`（「Because an export now carries at most one entry per layer」，R3 加的 inline 就在其后）与 `:7002`（「No preset travels in an export」）。漂移原因是 R3 自己的编辑使行号后移，而我当时沿用了更早的 grep 结果——**这正是 §15.7 第 3 段被漏标的同一原因**。本轮改为**内容锚点取号**：用一段脚本对每个引用片段做唯一子串定位并打印行号（31 个锚点），表中每个行号都取自该输出。

**R5 实测更正（2026-10-16，评审 rev-att-001-05 抽查；数字经 R6/R7 复核修正）**：上面那句「本轮表内行号全部通过」**不成立，已撤回**。评审实测指出本表行号会随编辑**累积漂移**，而不是一个常数。现取现算（**基线 `9e8ed64` → R6 时点**）：§1 `613→630`、§7 `1287→1325`、§12 `1769→2113`、§15 `4183→4533`。**本段上一版把「相对基线」这个标签与 R4 章节覆盖表自己的数字（`626/1321/2074/4494`）混写在同一句里**——按字面读与同一句给出的基线 `613/1287/1769/4183` 自相矛盾；那四个数字是 **R4 覆盖表的取值**，不是基线的，已按上句改正（R4 表 → R5 时点：前段 +4，§12/§15 +20；R4 表 → R6 时点：§12/§15 各再 +19）。另一处更硬：本表称 §12 有 `:2108`/`:2146`/`:2164` 三处 `write-locked`，而 R5 时点 §12 范围内**唯一命中是 `:2166`**（`:2108` 已是 `effectiveFrom: next-turn`、`:2164` 是 Revision 22 的描述）。根因：R4 首个 hunk 插入 4 行后**没有重跑取号**，我沿用了编辑前的输出并写成「全部通过」。**教训（已第五次同类，且这次错在「记录要诚实」的段落里）**：① 凡写「已通过/已完成」，必须是**刚跑出来的结果**；② 引用数字必须**现取现算**，不能凭上一轮记忆，也**不能把两张不同时点的表里的数字并排引用**；③ **行号不是稳定标识**——每次编辑都会使其后整体漂移，因此正文引用一律以**内容锚点**定位，行号只作「某次取号的时点快照」并标注时点（§151.5 = R5 时点，§151.6 = R6 时点，§151.7 = R7 时点）。

**验收（R4 实跑，基于 b38eb89 之上的工作树、未提交）**

- evidence: suite=node --test(test/*.test.mjs) passed=935 failed=0 exit=0 ms=51784；`node scripts/prepare.mjs` = OK（23 项，`LOCALE-SYNC` 567 键）exit 0（纯文档改动，用例数不变）；
- `grep -n "import one any more\|writable only by hand\|portability sentence above" CONTRACT.md` ⇒ 逐处确认：`portability sentence above` **零命中**；`import one any more` 只剩 `:156`（撤回段里**引用**该 clause，带更正语境）；`writable only by hand` 只剩 `:1399`（item 16 的**标题句**，紧随其后的句子就是 Revision 53 更正）。加宽扫描 `update or import|create or import|creates, updates or imports|may not be imported` ⇒ **零命中**。
- **本轮方法收益**：章节清单（`grep -n "^## "` 22 章）让 §7 Known limitations（1321–1444，前三轮从未触及）暴露出来；而主管给的三条验证 grep 又在本轮末尾抓出 R4-5（§Rev7 概览最后一条 bullet）——两种机械范围（章节 / 指定 grep）各抓出一处，说明「范围可核验」比「措辞穷举」更关键。

### 151.5 R5 返工：`skipped` 形状回归 + **行号在最终文件上重取**（评审 rev-att-001-05 BLOCK，只剩 2 条）

**R5-1 §11.2 示例的 `skipped` 元素形状（R3-3 引入的回归）**：R3 把示例补全时写了 `"skipped": []`，而基线是 `"skipped": [ { "layer": "workspace", "reason": "…", "entries": 0 } ]` —— **三字段形状只由这一个示例承载**（实现仍在输出：`index.js` 的 `{layer: name, reason: error.message, entries: 0}` 与 `{…, entries: entry.overrides.length}`），而 Rev53 契约在 skipped 语境下 `layer`/`reason` 零命中。这既在响应契约上留了缺口，也**直接阻塞 att-002 的判据 9**（前端要展示「被跳过的未注册工作区（列表 + 计数）」却没有字段形状可依）。处置：示例恢复元素形状（字段名与实现逐字一致），并在说明段新增一段：

> `skipped[]` is `{layer, reason, entries}[]`: one entry per layer view or workspace layer the import did **not** apply … Those three field names are what this contract fixes; **att-002** (the panel-side「what was skipped」declaration) builds its display on exactly this shape.

**R5-2 行号在最终文件上重取**（评审实测：本表行号系统性 +4；§12 的所谓三处 `write-locked` 实测只有一处）

| 章 | 起始行（重取） | 章 | 起始行（重取） |
| --- | --- | --- | --- |
| §1 Routes and methods | `:630` | §12 DELETE overrides | `:2094` |
| §2 snapshot | `:675` | §13 Client-side | `:2198` |
| §3 overrides GET | `:960` | §14 build stamp | `:4186` |
| §4 PUT/DELETE + errors | `:996` | §15 owned section + write lock | `:4514` |
| §5 Semantics | `:1168` | §16 interpolate switch | `:4907` |
| §6 E1–E5 | `:1283` | §17 update check | `:5442` |
| §7 Known limitations | `:1325` | §18 install | `:6065` |
| §8 history | `:1450` | §19 rollback | `:6516` |
| §9 diff | `:1574` | §20 preset library | `:6682` |
| §10 export | `:1662` | §21 assembly notice | `:7174` |
| §11 import | `:1803` | §22 locale | `:7464` |

R4 表内**引用行号**的重取结果（当前文件）：§1 `:642-643`（export/import 行）；§4 `:1015`/`:1075`/`:1102`（写锁）、`:1115`/`:1125`/`:1126`/`:1127`/`:1130`/`:1131`（错误码表）、`:1137`（`write-locked` 的 Revision 53 note）、`:1158`（history note）、`### 4.4` `:1083`；§7 `:1399`（item 16）、`:1425`（item 21）；§10 `:1667`（v2 示例）、`:1725`（Superseded）、`:1750`（Rev36 inline）、`:1758`（v2 段）、`:1766`（`workspaces[]` 行）、`:1779`（端口性表述）；§11 `### 11.2` `:1865`、`"skipped"` 元素 `:1885`、说明段 `:1905`、`### 11.7` `:1960`、R2 段 `:2057`、step 3 `:1814`、R53 校验段 `:1837`；§12 实测 `write-locked` **唯一命中 `:2166`**（原先写的 `:2108`/`:2146`/`:2164` 全错）；§13 写面语境 `:2541`/`:2623`（正确）、why-a-third-file `:2663`、导入预览 `:3944`、rollback 语境 `:3417`；§15 `### 15.5` `:4627`、§15.6 `:4665`、`:4674`（R4-1 句）、`### 15.7` `:4687`、`:4689`（三段落注）、`:4722`（第 4 段）、`### 15.8` `:4757`、`:4770`（R3-1 说明）；§19 `### 19.1` `:6521`、`:6527`（更正句）；§20 `### 20.4` `:6825`、`### 20.7` `:6995`、`### 20.8` `:7025`、`:7027`（bullet）、`:7041`（撤回段）；§Rev7 概览 `:153`（「withdraws the migration half of **three**」）。

**逐行 `sed` 抽查**：上表全部行号由 31 个内容锚点在**当前文件**上定位取得（脚本输出行号与片段一并打印），并逐条用 `sed -n "<n>p"` 复核落在所描述内容上；`NOTES.md` 中旧表的引用已加「⚠️ 已过期，以 §151.5 为准」，`:9186` 的「全部通过」声明已**撤回并改写**为如实记录（系统性 +4 / §12 三处错误 / 根因＝编辑后未重跑取号）。

**R5-3/4/5（同批，非阻断）**
- **R5-3 §7 item 16 标题句**：改为「A frozen override is writable only by hand — **and, since Revision 53, by importing a backup that carries it**」。
- **R5-4 偏好文件的第二写面**：§17.4（`:5716`）新增「**This file is also carried by a full backup (Revision 53, §11.7)**：`GET /export` 整份复制、`POST /import` **整份替换**」；§21.2（`:7251`）补「*(Since Revision 53 this key also travels in a full backup, and `POST /import` replaces the whole `preferences.json` — see §17.4 and §11.7.)*」。
- **R5-5 UNC 措辞**：按评审倾向**只改契约、不改实现**——§11.7（`:2030-2036`）明确「规则拒绝的两个根是 **POSIX `/`** 与 **裸盘符 `C:\`**；**UNC 共享根 `\\server\share` 不被拒**，它按普通目录处理，由注册表白名单兜底」；§4.4（`:1130`）与 §11.1（`:1847`）同步该限定。

**验收（R5 实跑，最终文件、未提交）**

- evidence: suite=node --test(test/*.test.mjs) passed=935 failed=0 exit=0；`node scripts/prepare.mjs` = OK（23 项，`LOCALE-SYNC` 567 键）exit 0（纯文档改动，用例数不变）；
- `grep -n '"layer"' CONTRACT.md` 在 §11 范围命中（`:1885` 示例元素、`:1905` 说明段）；`grep -n "entries" CONTRACT.md` 与实现的四处语义一致（`entries: 0` / `entry.overrides.length` 的计数含义）；
- `grep -n "no route can create, update or import one any more" CONTRACT.md` ⇒ **零命中**。

### 151.6 R6 返工：`skipped` 的**新写说明段本身写错**（评审 rev-att-001-08 BLOCK，只剩 3 处文本级修正）

**问题性质变了**：前几轮是「漏改旧文」，R6 是「**新写的说明段写错**」——我在 §151.5 新写的 `skipped` 说明把 `entries` 定义成「how many overrides that layer would have contributed」，而实现有四条 push 路径、`entries` 在**两种读法**下出现**三种取值形态**（`0` / `entry.overrides.length` / 条目数）。这条会**传播到 att-002 的面板计数**，所以评审定级为最关键。（R7-5：本文件此前 `:9237` 写「三种含义」、`:9242` 写「两种含义」、`:9270` 写「三种 `entries`」，现已统一为「**两种读法、三种取值形态**」。）

**R6-1 + R6-2 契约段改写**（`CONTRACT.md` §11.2，锚点「`skipped[]` is `{layer, reason, entries}[]`」在 `:1905`；`entries` 两种读法在 `:1917`）
- 来源由 3 种补为 **4 种**（补入 R5 漏掉的**去重分支**：同一文件已被另一 unit 认领、内容相同，`reason` 形如 `already covered by "…"`）；
- `layer` 取值域写全：`workspace` / `workspace:<root>` / `installation` 三个**可达**值，外加 `user` 一个**形式成员**（R7-4：`targetFor('user')` 在 `index.js:2949` 直接 `return`，全函数唯一的 `OverrideError` 抛出点不覆盖 user，故该行当前不可产生；契约已就地限定，实现未动）；
- `entries` 按**两种含义**分别写清：前三行＝该层会贡献的 override 条数（`0` 表示文档对它无所求）；`installation` 行＝**未应用的条目数**（`workspaces.length` + `presets.presets.length` + 携带 `preferences` 时 `1`），并显式说明「`entries` is **not one number with one meaning**」，与 §11.7 的「reports it in `skipped` with the count it left alone」统一口径；
- 注明「today the panel consumes `layer` and `reason` only, with `entries` reserved for the count att-002 will show」。

**逐句对账（每个取值 ← 实现行号，R6 时点现取现算）**

| 字段 / 取值 | 实现位置 | 语义（契约句） |
| --- | --- | --- |
| `layer: 'user'` / `'workspace'` | `index.js:3572`（`{ layer: name, reason: error.message, entries: 0 }`，`name` 取自文档的 `layers` 键） | 层视图无法解析且文档对它无所求 |
| `layer: 'workspace:<root>'`（空） | `index.js:3612`（`const key = \`workspace:${root}\``）+ `:2831` | 该工作区层没有任何 override |
| `layer: 'workspace:<root>'`（去重） | `index.js:3622` | 同一文件已被另一 unit 认领且内容相同 |
| `layer: 'installation'` | `index.js:3648`（分支）+ `:2869`（push） | `?layer=` 主动放过的安装级半区 |
| `entries: 0` | `:2790`、`:2831` | 该层无可贡献条目 |
| `entries: entry.overrides.length` | `:2839` | 去重项携带的 override 条数 |
| `entries: document.workspaces.length + (presets===null?0:presets.presets.length) + (preferences===null?0:1)` | `:2866-2868` | **条目**数（不是 override 数） |
| `reason`（四条各一句） | `:2790`（`error.message`）、`:2831`（字面量）、`:2839`（模板字面量）、`:2871`（字面量） | 人类可读的来源说明，永不为空 |

对账方式：`sed -n '1905,1930p' CONTRACT.md` 与上表逐句比对；四条 push 路径用 `grep -n "skipped.push" index.js` 现取（`:2790`/`:2831`/`:2839`/`:2869`）。

**R6-4 采纳：新增回归网**（`test/stage2.test.mjs:1978`，用例名「an installation-level half left alone is counted by items, not by overrides (R6)」）
- 文档带 **2 个 `workspaces[]` 条目**（第一个含 **3 条 override**）+ **2 个预设** + `preferences` → `POST /import?layer=user&dryRun=true&session=sa` 的 `skipped` 中 `installation` 项断言 `entries === 5`（2+2+1），并显式断言**不是 3**（那 3 条 override 正是「按 override 计数」这一错读会给出的值）；
- **R7-2② 已采纳（补测）**：同一用例还断言另**两**种可达来源（无 session 的空 `workspace` 视图 → `[{layer:'workspace', reason:'layer "workspace" requires a "session" id…', entries:0}]`；去重 → `[{layer:'workspace:<root>', reason:'already covered by "workspace" in this document', entries:1}]`），并**新增第三种**断言覆盖 `index.js:3614` 的「空 overrides 工作区」分支（本轮之前 `grep -rn "carries no override for this workspace layer" test/` 零命中）→ 该分支现被钉住；加上 `installation` 项键集合严格为 `['entries','layer','reason']`，**三个可达来源全部有断言**（`user` 形式成员除外，见上）；
- 该分支（`installation`）此前**没有字面断言**：现取现算 `git grep -n "'installation'" 7c323cd -- packages/dsh-prompt-setting/test/` ⇒ **零命中**（`7c323cd`＝R6 之前的提交；R7 现取现算：当前测试里该字面只有 R6 新增的 `test/stage2.test.mjs` 一处）。这正是 `entries` 语义能被写错五轮而无人发现的原因（R7-3：本行此前写的命令 `grep -n installation test/*.mjs` 实测为 15 处命中——custom 2 / stage2 10 / transfer 3——**命令与结论不符，已换成真正零命中的那条**）。

**R6-3 NOTES 数字自相矛盾**：§151.4 的撤回段写「`2074→2078`、`4494→4498`」，而 §151.5 的重取表写 §12 `:2094`、§15 `:4514` —— **同一节内自相矛盾**（评审实测：R5 时点偏移是 +20，而那两个数字是凭前一轮记忆填的）。已改为与实测一致，并进一步改写为「**偏移量随文件位置累积**」：前段 +4（`626→630`、`1321→1325`），§12/§15 在 R5 时点 +20（`2074→2094`、`4494→4514`），**R6 编辑后再次下移**（现取现算：§1 `:630`、§7 `:1325`、§12 `:2113`、§15 `:4533`；基线分别为 `613`/`1287`/`1769`/`4183`）。并写入第 ③ 条教训：**行号不是稳定标识**，正文引用一律以内容锚点定位，行号只作「某次取号的时点快照」（§151.5＝R5 时点，§151.6＝R6 时点）。

**验收（R6 实跑，最终文件、未提交）**

- evidence: suite=node --test(test/*.test.mjs) passed=936 failed=0 exit=0；`node scripts/prepare.mjs` = OK（23 项，`LOCALE-SYNC` 567 键）exit 0（用例 935 → 936，采纳 R6-4 新增一条）；
- `sed -n '1905,1931p' CONTRACT.md` 与上表逐句对账通过（四条 push 路径、**两种读法／三种取值形态**的 `entries`、四个 `layer` 值其中 `user` 为形式成员）；
- `grep -n "skipped.push" index.js` ⇒ `2790/2831/2839/2869`，与契约段所列来源一一对应。

### 151.7 R7 收尾轮：NOTES/测试注释级事实性错误（评审 rev-att-001-07 BLOCK，定性＝**0 行为影响、0 契约语义矛盾**）

评审定性（原文）：「仅 NOTES/测试注释级事实性错误 —— 0 行为影响、0 契约语义矛盾；契约正文与实现逐条相符、测试 936/0 全绿、prepare 23 项 OK。」**判据 1–7 全部通过。** 本轮只改文档/注释，并补一条断言；**实现代码零改动**。

| # | 位置（R7 时点现取现算） | 问题 | 处置 |
| --- | --- | --- | --- |
| **R7-1** | `NOTES.md:9190`（§151.4 撤回段） | 「相对**基线** `9e8ed64`」标签错：同句里的 `626/1321/2074/4494` 是 **R4 覆盖表自己的数字**，基线实为 `613/1287/1769/4183`，按字面读自相矛盾 | 按评审②：删掉那四个数字，只保留「**基线 → R6 时点**：§1 `613→630`、§7 `1287→1325`、§12 `1769→2113`、§15 `4183→4533`」，并注明 R4 表 → R5/R6 时点的真实偏移（前段 +4；§12/§15 +20、再 +19） |
| **R7-2** | `NOTES.md:9262` + `test/stage2.test.mjs`（R6 用例注释） | 「另三种来源」实为两种；`:2831` 的「空 overrides 工作区」分支**无回归网**（现取现算：`grep -rn "carries no override for this workspace layer" test/` 在 R7 之前零命中——与 R6-4 之前 `installation` 的处境相同） | **选②（推荐）**：补一条断言覆盖 `:2831`——文档只带一个空 `workspaces[]` 条目、不带 `?layer=`/session，断言 `skipped === [{layer:'workspace:<root>', reason:'the document carries no override for this workspace layer', entries:0}]`；测试注释与 NOTES 的措辞同步改为「另**两**种 +（本轮补测的）第三种」，并写明三个可达来源现全部有断言 |
| **R7-3** | `NOTES.md:9263`（R6 验收段） | 证据命令不实：写「`grep -n installation test/*.mjs` 零命中」，实测 **15 处命中**（custom 2 / stage2 10 / transfer 3）；结论（没有 `'installation'` 字面断言）对，命令错 | 换成真正零命中的命令并现取验证：`git grep -n "'installation'" 7c323cd -- packages/dsh-prompt-setting/test/` ⇒ **零命中**（`7c323cd`＝R6 之前的提交） |
| **R7-4**（建议，已采纳） | `CONTRACT.md:1920/1912`、`NOTES.md:9241` | `layer` 取值域写了 `user`，但 `targetFor('user')` 在 `index.js:2949` 直接 `return`，该行**当前不可产生**（域过宽，非行为矛盾） | 契约**就地限定**（只改该行、不删历史正文）：表头说明「one of the four `layer` values is a **formal** member rather than a reachable one」，行内写明「`workspace` — and `user` as a **formal** member (`targetFor('user')` resolves without throwing, so this route can produce only the `workspace` row today)」；NOTES 同步；**实现与测试未动** |
| **R7-5**（建议，已采纳） | `NOTES.md:9237` / `:9242` / `:9270` | `entries` 的切分口径并存（「三种含义」/「两种含义」/「三种 `entries`」） | 全文统一为「**两种读法、三种取值形态**」（override 读法下 `0` 与 `n` 两种形态 + 条目数形态） |

**逐条实跑证据（R7 现取现算，命令与结果一并记录）**

- `node --test test/*.test.mjs` ⇒ `tests 936 / pass 936 / fail 0`，`duration_ms 53368`（补断言不改用例数，仍 936）；
- `npm run prepare` ⇒ OK 23 项（`LOCALE-SYNC` 567 键）；**实现代码零改动**（`git diff --stat` 只含 `CONTRACT.md` / `NOTES.md` / `test/stage2.test.mjs`）；
- `git show 9e8ed64:…/CONTRACT.md | grep -n "^## 1\.\|^## 7\.\|^## 12\.\|^## 15\."` ⇒ `613/1287/1769/4183`；`grep -n … CONTRACT.md` ⇒ `630/1325/2113/4533`（R7-1 的四个数字）；
- `git grep -n "'installation'" 7c323cd -- packages/dsh-prompt-setting/test/` ⇒ 零命中；`grep -rn "carries no override for this workspace layer" test/` 在补测后 ⇒ **1 处**（新断言）；
- `grep -n "skipped.push" index.js` ⇒ `2790/2831/2839/2869`；`grep -n "function targetFor" index.js` ⇒ `2192`，`:2196` 即 `if (layer === 'user') return …`（R7-4 的依据）；
- R7 时点契约锚点：`skipped[]` 段 `CONTRACT.md:1918`、`formal` 限定 `:1907`/`:1912`；测试用例起始 `test/stage2.test.mjs:1978`。

**收尾自查**（评审要求的四条关键词 grep；**现取现算，并逐条读命中行而不是只数个数**）。计数以**改写本段之前**的那一版 `NOTES.md` / `test/stage2.test.mjs` 为准（原因见下）：

| 关键词 | 实测命中 | 命中行判定 |
| --- | --- | --- |
| `another three` | **0** | 测试注释已改为「The three **reachable** sources」（`test/stage2.test.mjs:2027`） |
| 第 2 个关键词（「另 3 种」的中文写法） | **2** | 均为**引述被修正的旧措辞**：本节表格的 R7-2 行、以及本收尾段的说明句自身；不是新写的断言 |
| 第 3 个关键词（「相对基线」） | **6** | `:1049`/`:3003`/`:7068`/`:7118` 是 g-013/g-016 等**无关历史小节**的用法；`:9190` 是 §151.4 里**引述被撤回的旧标签**；`:9294` 是本段自身。§151.4 的现行表述已改为「基线 → 时点」 |
| 第 4 个关键词（「零命中」） | **16** | 全部是历次「命令 + 实测结果」记录（含本节新增的两条带正确命令的记录）；逐条读过，无一处是新写的不实断言 |

> **观察（R7 教训的延伸，也是本轮唯一的新发现）**：自查用的关键词**会命中写这段自查的文字本身**，所以「零命中」这类量化断言必须①先数一遍、②逐条读命中行、③必要时把关键词写成不含原词的形式（本表第 2–4 行即是），否则**断言自己就会成为反例**。本节初稿就写成了「四条全部零命中」，实测为 `2/6/16`，已按上表改正——**这正是评审反复指出的同一类错误在自查环节的复现**。


## 152. g-074 att-002：跨机恢复改「跳过」语义 + 导入预览「整份替换」（Revision 54，2026-10-16，基线 `2550a5f` 隔离工作树 `g-074-att-02`）

**需求（负责人 2026-10-16 追加，判据 8、9）**：① 导入时 `workspaces[]` 与 `presets.applied[]` 里**路径形状合法、
但本机工作区注册表未包含**的条目改为**跳过**（不再整体拒绝），跳过项**如实声明**、**绝不写盘**；路径形状非法
仍按畸形文档整体拒绝。② 前端导入预览必须提示预设库与偏好设置将被**整份替换**、`workspaces` 的变更、以及被
跳过的条目。att-001 已完成判据 1–7 并合入 `dev`（`2550a5f`），本轮是收尾。

**设计决定（及被否方案）**

- **只改「注册表」这半刀，形状那半原样不动。** `validateWorkspaceRoot`（`core/workspace-root.js`）仍由
  `parseExport` 调用，畸形 root（相对路径 / `..` / 控制字符 / 卷根）在任何落盘前**整体 400**；宿主侧新增
  `workspaceRootSkipReason(root)`（`index.js:2842`）——**同一个注册表问题，问法从「抛错」改成「返回原因」**，
  答案非 `null` 即进 `skipped`。被否：直接把 `assertKnownWorkspaceRoot` 改成跳过——`DELETE /presets` 也会经它
  还原工作区层，那里**必须**拒绝（那正是 R1 关掉的任意路径写入原语），所以**拒绝面保留给非导入写入者**，
  导入单独走问句函数。
- **`presets.applied[]` 的处置是「丢弃记录」而不是「跳过该文档」。** 记录不进将要写入的库（
  `{...document.presets, applied}`），否则 `DELETE /presets` 之后会照它写盘，R1 的洞会重新打开；丢弃动作本身
  在 `skipped` 里以 `presets.applied:<root>` / `entries: 1` 声明。被否：只报告不丢弃（等于把不可还原的记录
  写进库）；被否：保留记录但让删除路由忽略它（读面已宽松，写面判据要写在**写入点**才可靠）。
- **不新增字段、不新增 `skipped` 形状。** 复用 R6 已钉住的 `{layer, reason, entries}`：`layer` 新取值
  `workspace:<root>`（未注册）与 `presets.applied:<root>`；`entries` 前者=该条目覆盖数、后者=`1`。契约 §11.2
  的来源表因此从 4 行变 6 行，并写明 `entries` 的两种读法（override 数 / 条目数）。
- **本机完全没有 `workspaceRegistry` 服务时同样跳过**（`registeredWorkspaceRoots()` 返回 `null`），reason 说明
  真实原因。被否：维持原来的 `400 workspace-unresolved`——跨机（不同 profile）场景下那会把「能否还原一个层」
  升级成「能否导入整份备份」，与负责人指示相反。
- **前端三块预览，全部读 dry-run 响应的既有字段**（`presets`/`preferences`/`workspaces`/`skipped`），预览**不
  自行计算计划**：`data-import-replaces`（整份替换警示 + 每个文档一行）、`data-import-workspaces`（逐
  `data-import-workspace` 行，带 `data-import-workspace-changed`）、`data-import-skipped`（逐
  `data-import-skipped-row` 行，带 `data-import-skipped-entries`）。`importSkipped` 保留键、值改为「共 {n} 项」，
  新增 `importSkippedRow` 逐行渲染（原来是把 layer/reason 拼成一句）。
- **文案走真源流程**：`locale/zh.json` + `locale/en.json` 各 +6 键（573 键/语言 = 522 主 + 51 错误码），
  `client.js` 生成段只由 `node scripts/locale-pack.mjs --write` 写，`test/locale.test.mjs` 计数断言同步
  （516/567 → 522/573）。

**实现锚点（现取现算，最终文件、未提交）**

| 位置 | 内容 |
| --- | --- |
| `index.js:2842` | `workspaceRootSkipReason`：注册表问句（`null` = 可写） |
| `index.js:3666` / `:2885` | `workspaces[]` 逐条判问句，非 `null` 即 `skipped.push({layer:'workspace:<root>', reason, entries: overrides.length})` 并 `continue`（**`workspaceConfigPath` 都不再计算**） |
| `index.js:3740` / `:2959` | `presets.applied[]` 逐条判问句，非 `null` 即丢弃记录 + `skipped.push({layer:'presets.applied:<root>', entries: 1})`；写入的库用 `{...document.presets, applied}` |
| `index.js:3620/2885/2891/2899/2929/2959` | 全部 `skipped.push` 路径（与契约 §11.2 表逐行对应） |
| `client.transfer.js:236/275/303` | 预览三块（`data-import-replaces` / `data-import-workspaces` / `data-import-skipped`）；`:346` `countOf`、`:355` `changeCountsOf` |
| `CONTRACT.md:2128` | §11.7 内新增「Revision 54 — cross-machine restore skips, and says so」 |
| `CONTRACT.md:2195` | 新增 §11.8 The panel's import preview（预览读哪些字段、渲染哪些 marker、文案真源） |
| `CONTRACT.md:1895` | §11.2 `skipped[]` 来源表 4 → 6 行 + `entries` 两种读法 + 撤回「att-002 将实现」的未来时 |
| `test/stage2.test.mjs:1704/1788/1915/2265` | 跨机跳过主用例 / 无 registry 服务用例 / R1 PoC 改为「丢弃记录」/ `rejectedDocuments()` 移除「未注册 root」条目并补**控制字符**形状条目 |
| `test/client.test.mjs:7608` | 逐条 skipped 行渲染用例；`:7578` 现有预览用例补三块断言；`:9622`/`:10648` EN sweep 登记新分支与新文案 |

**契约同步清单（只追加 / 就地限定，不删历史正文）**：§11.1（root 两条子弹 + 新增 Revision 54 表）、§11.2（来源
表、`entries` 读法、撤回未来时）、§11.7（首段「refused whole」就地限定 + 段末 Revision 54 逐条）、§11.8（新增）、
§10（`presets` 行就地限定 + `omittedApplied` 复核）、§15.7（「checks are not relaxed」项就地限定）、§20.4（该路由的拒绝就地限定为「Revision 54 不变」）、§4.4
错误码表（`unknown-workspace-root` 就地限定为「仅剩删除路由」）、§22（573/522 键）；§15.8 复核后与 root 语义无关，未改。

**验收（本文件最终版、未提交实跑）**

- evidence: suite=node --test(test/*.test.mjs) passed=938 failed=0 exit=0（att-001 基线 936，本轮 stage2 改写 2 条 +
  新增 1 条、client 新增 1 条 ⇒ 938）；
- evidence: suite=node scripts/prepare.mjs passed=23 failed=0 exit=0（`LOCALE-SYNC` 573 键 / `CHUNK-STAMPS` 5 个
  chunk 一致）；`node scripts/locale-pack.mjs --write` 与 `node scripts/client-chunks.mjs --write` 均已跑（生成段，
  非手改）；
- **负向对照 3 条（改坏就红，已还原、零残留）**：① 禁用 `workspaces[]` 跳过分支 ⇒ R8 主用例红（未注册 root 的层文件 SHA-256 被改写）；② `presets.applied` 改回 `assertKnownWorkspaceRoot` 抛错 ⇒「drops that record」用例红；③ 删掉
  `WORKSPACE-ROOT` 的控制字符检查 ⇒ `rejectedDocuments()` 整体拒绝对照红（`a workspace root with a control
  character must be a 4xx, got 200`）——第 ③ 条同时证明「形状非法 ≠ 未注册跳过」两刀未混同；
- 既有回归：`an export never publishes an unregistered applied root, and its own backup imports back (R1 PoC2)`
  仍绿（已注册路径往返等价不受影响）；删除预设路由的三条 R1 拒绝断言仍绿（拒绝面未被本轮改动）。

**未验证项 / 残余**：跳过语义只在 fake Host + 真实文件系统（真实 SHA-256 / 真实目录创建）上验证，未在真机
DSH 上手工目视「跨机备份」全流程；预览三块在 GUI 上只经渲染树断言与 EN sweep，未做真机截图核验。

---

## 153. g-073：作用域模型收敛 —— 页面「查看范围」只服务「我的 Prompt」（Revision 55，2026-10-16，基线 `6ebaf5e` 隔离工作树 `g-073-att-01`）

**负责人 2026-10-16 目视后的要求**：页面级「查看范围」应只服务「我的 Prompt」；其余 tab 各自解耦——「我的预设」与它
无直接关联、「提示词总览」自带作用域切换组件（按工作区分组、可选中具体会话）、「高级」自带工作区选择器、「版本历史」
自 g-038 起已解耦（本次的参照实现）。g-074（全量备份）先交付，本目标处理**行为层**的解耦。

**四个落点（全部在客户端；宿主端路由未改）**

1. **「我的预设」脱离页面作用域**（`client.js` 的独立 effect，`PRESETS_PATH` 无 `?session=`）。原来的读与
   snapshot / overrides 共用一个 effect（依赖 `[sessionArg, reload]`），页面作用域一动就重发；现在它只随
   `reload` 刷新。宿主端 `GET /presets` 的 `session` 仍被接受（只做 workspace 解析），页面不再提供它——
   `CONTRACT.md` §20.2 就地限定。apply / unapply 行为不变（它们的 workspace 来自对话框自己的行）。
2. **「提示词总览」自带作用域**（`overviewScope*` state + `overviewScopeOptionsOf()` + 独立 snapshot effect +
   `client.overview.js` 的 `data-region="overview-scope"` 披露组件）。**形态是"工作区分组、值是会话"**：
   `/snapshot` 的 `?session=` 是双重语义（定位工作区层文件 + 以该会话的 live Agent 作探测 scope），frozen 判定与
   变量解析是 per-scope 事实（§2.4），所以**不照抄**历史作用域的「工作区首个会话」取值法——`overviewScopeOptionsOf`
   每个工作区出一个**分组**、组内每个会话一个选项，未被工作区认领的会话归入末尾的 `sessions` 组。
   取数是 tab-gated（每个 tab 打开 / 作用域改变 / reload 各一次），因为每次 `/snapshot` 要跑两次 `assemble()`（§2.6）。
   总览读自己的 `m.overview*`（sections / fz / incoming / snap），页面作用域不再影响它。
3. **「高级」自带工作区选择器**（`advancedScope*` state + `data-region="advanced-scope"` + 自己的 overrides /
   snapshot / assembly-status 读）。层操作（`reset=true` / `legacy=true`）与旧版覆盖列表、装配状态都按所选工作区；
   `resetLayer` / `clearLegacy` 的 `layerQuery(layer, advancedScopeArg)` 取代了页面 `sessionArg`。
   选择器的**维度是工作区**（整层清除动的是整个工作区文件，所有会话共享，§12.1），但**默认值是当前会话本身**
   （历史作用域那种「首个会话」会把默认视图从"当前会话的装配状态"换成别人的——record 按 sessionId 存）。
   为此新增 `m.advancedSnap` / `m.advancedEffectiveSections` / `m.advancedIncoming`：旧版列表的 `applied`
   是"本作用域装配"的事实，不能拿页面作用域的 assembly 去判。
4. **页面作用域收敛**：`m.sessionArg` 的消费点只剩「我的 Prompt」（snapshot + overrides 两次读、面板自己的
   `data-region="mine-target"` 展示、保存落层）；`/export`、`/import`（dryRun 与 apply 都不带）、`/presets`
   不再携带它（备份是全量的，§10 Revision 53；空工作区层视图的导入由宿主按 `skipped` 答复，§11.1）。

**契约同步清单（只追加 / 就地限定，不删历史正文）**：§13.0（tab 表的"其余 tab 无作用域"就地限定 + Revision 55）、
§13.2（新增 Revision 55 条：marker 全表 + "值是会话不是首个会话"的理由）、§13.3a（新增 Revision 55 条：备份不带页面
作用域）、§13.4（新增 Revision 55 条：工作区选择器 + 三次读 + 用户层全局）、§13.7（末段就地限定为"只 scope
「我的 Prompt」"+ 消费点清单）、**§13.10（新增）：作用域模型总表 + 6 条不变式**、§20.2（`?session=` 就地限定）、
§22（键数 573/522 → 586/535）。

**测试与断言（`test/client.test.mjs` 新增 4 个用例）**

- `g-073 — the preset library is read without the page scope`：`enforceEffectDeps: true` 下断言
  `/presets` 只在挂载时读一次、URL 无 `?session=`，把页面作用域改成全局后**不重发**，而 snapshot 确实跟随；
- `g-073 — no tab but 「我的 Prompt」renders the page-scope surface`：**直接 marker 断言**——`presets` /
  `overview` / `history` / `backup` / `advanced` 五棵树里 `data-region="session"`、`data-region="scope-summary"`、
  `data-action="scope-toggle"` 各为 **0**，而 `mine` 为 1；
- `g-073 —「提示词总览」owns a by-workspace, per-session scope`：默认跟随当前会话（a3）、按路由函数按 `?session=`
  返回不同快照；`w-alpha` 组内三个会话 a1/a2/a3 **都被渲染**（不是首个会话一个替身）、`loose` 落在 `sessions` 组；
  选 b1 后请求与渲染都换成 beta；再把页面作用域改成全局，总览的值与内容**不动**；
- `g-073 —「高级」aims its reads at its own workspace selector`：默认 a3（当前会话）、`data-reset-count` 随所选
  工作区变；页面作用域改成全局后仍 a3；选 b1 后 assembly-status / overrides 都换 b1；`reset=true` 与 `legacy=true`
  发的是 `layer=workspace&session=b1&…`（而非页面作用域）。
- 既有断言同步两处：export 请求不再带 `?session=`（`client.test.mjs` 的导出用例）；assembly-status 用例的第二段改为
  "页面作用域改全局后本 tab 不变"，并把 no-session 分支改由无会话服务的页面覆盖。
- g-061 的两条计数守卫（`miniButtonStyle({` / `normalizeNeedle(` / `matchesNeedle([`）按新调用点更新，**未弱化**。

**门禁**：`node scripts/locale-pack.mjs --write`（586 键）与 `node scripts/client-chunks.mjs --write` 均为生成段/清单，
非手改；`node scripts/prepare.mjs` 通过（含 `CHUNK-STAMPS` 5 个 chunk、`LOCALE-SYNC` 586 键）。

**`docs/check-refs.mjs` 的修复（本轮的额外工作）**：基线（`6ebaf5e`）跑该体检**已经是红灯**（89 条不符）——
g-074 改了 `index.js` / `CONTRACT.md` 却没有同步 `docs/refactor-plan.md` 里手写的 `文件:行` 与脚本内的 REFS 期望表。
本轮按"改完必须 exit 0"把它修到绿：用**锚文本**在当前文件里重新定位 REFS 表 158 条（`expect` / `toExpect` /
`stripEquals`），把文档里的完整形式与简写引用（`:1234`）按同一批采样换算，并把 §1.3 / §5.1 两张表按新的
`client.js` 布局重算（**首轮**：合计 11879 → **12284**、`PromptSettingSection` 2640 → 2934 行、`13/14/15`
重切到 1200 / 1146 / 602；**R1 之后**再重算为合计 **12320**、`PromptSettingSection` **2936** 行、三段
1200 / 1148 / 602，脚本里的常量随之同步）。**未弱化任何断言**：REFS 表条目数不变（158）；**R1-4 另修正了
5 处端点**（`index.js:977-5864`、`client.js:8235-8238`、`8095-8105`、`7329-7875`、
`test/client.test.mjs:2544-2552`，其中两处保留 `loose: true` 只因跨度 > 90 行是脚本的硬规则）；覆盖率
**首轮** `verified` 56 → 129，**终值**（R1-3 把正文也对齐之后）**132 且 `rangeOnly=0`**。

**验收（本文件最终版、未提交实跑）**

- evidence: suite=node --test(test/*.test.mjs) passed=946 failed=0 exit=0（基线 938：`client.test.mjs` 4 个 g-073 用例 + 2 个 R1 回归用例 + 1 个 R3 缓存用例，`stage2.test.mjs` 1 个 R2-5 端到端用例）；
- evidence: suite=node scripts/prepare.mjs passed=23 failed=0 exit=0（`CHUNK-STAMPS` 5 个 chunk / `LOCALE-SYNC` 586 键）；
- evidence: suite=node docs/check-refs.mjs verified=132 **rangeOnly=0** manual=21 failed=0 exit=0（§1.3 表 24 行合计 12382、§5.1 表 17 行合计 12382、最大段 1200）；
- evidence: suite=node scripts/locale-pack.mjs --check passed=586 failed=0 exit=0。

**负向对照 2 条（改坏就红，已还原、零残留）**：① 让 `GET /presets` 重新带上页面 `?session=` ⇒
`g-073 — the preset library is read without the page scope` 红；② 把 `overviewScopeOptionsOf` 的每工作区选项压成
`ids.slice(0, 1)`（即历史作用域那种"首个会话"取值法）⇒ `g-073 —「提示词总览」owns a by-workspace, per-session
scope` 红（三个会话被压成一个）。

**未验证项 / 残余**：作用域选择器的视觉（披露高度、"跟随当前会话"高亮）只在渲染树与 marker 上断言，未做真机
GUI 截图核验；"高级"的默认值取"当前会话"而非工作区代表会话，这一点在契约里写明了理由（record 按 sessionId 存），
但真机上多个会话同属一个工作区时的观感仍需负责人目视；`docs/check-refs.mjs` 的 `rangeOnly` 已由 R1-3 的正文对齐
收编为 **0**（首轮那 6 条是"简写与完整形式换算精度差"，已逐条改正文，不再保留）。

**收尾轮 R2（独立评审 rev-att-001-02 判 PASS 后的 4 条建议 + 1 条可选，2026-10-16）**

- **R2-1 契约补「面板门控」不变式**：`CONTRACT.md` §13.10 在既有 6 条之后**追加**第 7 条（不改原有条文）——
  "each tab's panel gate follows that tab's own data source"：`mine → m.snap`、`overview → m.overviewSnap`、
  `advanced → m.advancedSnap`，`presets / history / backup` **不被任何 snapshot 门控**（各自渲染自己的 phase），
  因此页面作用域的 `/snapshot` 失败只让「我的 Prompt」空白。与 `CHANGELOG` 的门控句、本文件 R1 段、
  `client.js:9046-9061` 的注释三处对齐。追加使 §14 及之后的 CONTRACT 行号 +9，REFS 表与正文引用已用同一
  锚定位流程同步（`CONTRACT.md:4452 → 4448`、`7654 → 7663`、`4721-4729 → 4730-4738`）。
- **R2-2 本文件两处自相矛盾的陈述订正**：`docs/check-refs.mjs` 的修复段现在区分**首轮**（合计 12284、
  `PromptSettingSection` 2934、`13/14/15` = 1200/1146/602、`verified` 56 → 129）与**终值**（合计 12320、
  2936 行、1200/1148/602、`verified` **132** 且 `rangeOnly=0`）；"区间端点断言不变"改为"REFS 条目数不变（158），
  R1-4 另修正 5 处端点（两处保留 `loose` 只因跨度 > 90 是脚本硬规则）"；残余段的"6 条 rangeOnly 未收编"改为
  "已由 R1-3 的正文对齐收编为 0"。
- **R2-3 文档样例输出对到当前实测**：`docs/refactor-plan.md` 的两处围栏样例里 `最大段=1145` / `2640` 更新为
  **1200** / **2936**（§1.3 = 2936、§5.1 = 1200），第二处标题从"R4 收敛轮"改为"当前轮，R1 之后"。
- **R2-4 §1.1 表消除"基线快照 vs 当前值"歧义**：表改为**当前工作树实测**口径（`wc -l` / `wc -c`），
  逐行给当前行数与体积（`client.js` 12320 / 605 KB、`index.js` 5073 / 224 KB、
  `client.overview.js` **755**、`client.advanced.js` **665**、`client.transfer.js` **387**、
  `core/update.js` 1812、`core/presets.js` 1030、`core/store.js` 676 …），并给出可复算的
  "上列 14 个文件合计 **28198** 行（= `client.js` + `index.js` + 5 个 chunk + `core/*.js`）"、
  "5 个 chunk 合计 **3624** 行"、"主入口 **12320** 行"；与基线 `c6bbccb` 的差异指向本文件，不再混列。
- **R2-5 端到端补口（可选，已做）**：宿主侧新增 `stage2: an export taken without ?session= still carries every
  workspace layer (g-073)`——两个已注册工作区、用户层一条覆盖、各工作区层各一条，请求 `GET /export` **不带
  `?session=`**（前端现在真正发出的形状）：断言 200、`layers.user` 全量、`layers.workspace.enabled === false`
  且 `overrides` 为空（工作区层视图缺失是有声明的），而 `workspaces[]` 仍**逐层携带**两个工作区的覆盖，
  `exportScope.workspaces === 2`。这补上了"前端去掉 session 后导出形状如何"此前无覆盖的缺口
  （既有宿主导出用例全部显式带 `?session=`）。

**返工 R3（负责人真机目视发现「切换 tab 页面闪烁」后的修复，2026-10-16）**

- **根因**：`overview` / `advanced` 的两个 effect deps 含 `tab`，且 effect 内**无条件** `setState({phase:'loading', data:null})`
  ⇒ 每次切到该 tab 都把状态清空，`panelGate` 的 `loading && !data` 立刻为真 → 先出「加载中」再出内容。
- **R3-1 选型（① stale-while-revalidate + 已读缓存键）**：给每个 tab 自有读加一个 `useRef` 记录 `{scope, reload}`
  （history 记录 `{key = layer|scope|offset, reload}`），**只在答案真的到达时**写入 —— 被 tab 切换取消的读不记，
  切回时会重试而不是停在 loading。键命中时 effect 直接 `return`（不发请求、不重置状态）；未命中时按
  「同域 vs 换域」决定是否保留旧数据：**同域**（reload 刷新）保留 `data` 做 stale-while-revalidate（于是
  `loading && !data` 为假 ⇒ **无加载帧**），**换域**清掉 `data`（旧作用域的数据绝不能冒充新作用域）。
  选 ① 而非 ②（effect 内函数式判断 return）：① 把"要不要清数据"与"要不要发请求"分开表达，且 `panelGate`
  既有判据（`loading && !data`）不必改动。`assembly-status` 读也加了同一键（它原先每次切回都重读——不闪但多余）。
- **R3-2 逐个 tab 的结论**：`overview` / `advanced` / `history` 三个"自有读"tab 的 effect deps 都含 `tab`，
  切回时都会重跑；`overview`/`advanced` 原本会**清数据**（闪），`history` 原本保留 `data` 但 `panelGate` 用
  `(idle || loading)` 判定 ⇒ 同样先画一行「加载中」（闪）。三者统一修：前两者用缓存键，后者把 `panelGate` 改为
  `(idle || loading) && !data`。`presets` 的 deps 不含 `tab`（`[reload]`），切回不重跑、phase 保持 `ready`
  ⇒ **本来不闪**（顺手给它的 `panelGate` 也加 `&& !data`，使 reload 刷新不会把已渲染的库换成加载行）；
  `backup` 无自有读 ⇒ 不闪；`mine` 的 deps 是 `[sessionArg, reload]`（不含 `tab`）且只在作用域/reload 变化时
  重置 ⇒ 不闪。
- **R3-3 契约同步（只就地限定）**：§13.10 第二条不变式由"one request per tab **open**"精确为
  "**first open / scope change / reload**，切回复用缓存（不发请求、不出加载帧）"，并写明"被取消的读不记为已完成"、
  "同域 reload 保留旧内容、换域必须清掉"；§13.2 的同义句同步就地限定。
- **R3-4 断言**：新增 `client.test.mjs` 用例
  `g-073 R3 — switching away and back re-reads nothing and draws no loading frame`（`enforceEffectDeps: true`）：
  ①三个 tab 逐个"切走→切回"，断言 snapshot / overrides / assembly-status / history 的请求计数**不变**、
  面板内容仍在、树中不出现 `loading` 文案；②正面对照：换作用域仍 +1 次读；③reload（走一次「我的 Prompt」
  保存）后日志仍重读一次。既有 R1-5 计数用例继续钉"同 tab 内不重复读"。
  另同步两处既有用例的节奏：`assembly-status block at its top` 的切回断言由"≥2 次"改为**恰好 1 次**（切回不重读）；
  `a rollback asks first` 在写回滚后**多 flush 一次**再断言（`reload` 的重读属于"bump 所调度的那次渲染"的 effect，
  与真实 React 一致）。
- **负向对照（改坏就红，已还原）**：删掉 overview 的缓存键跳过判断（回到"每次切回都读"）⇒ 新用例在
  "overview: switching back sends no request" 处红（3 → 4 次）。
- **行号体系随之重算**：`client.js` 12320 → **12382**（+62 行，R3 的实现与注释），§1.3 / §5.1 两张表与 REFS 表
  按同一锚定位流程平移（合计 **12382**、`PromptSettingSection` **2986** 行、§5.1 把 13/14 重切为
  1200 / 1198），§1.1（`client.js` 12382 / 609 KB、14 文件合计 **28260**）与 §1.2
  （**12382 = 299 + 4426 + 7657**）的实测值同步更新。

**返工 R1（独立评审 rev-att-001-01 判 BLOCK 后的 4 项必修 + 2 项建议，2026-10-16）**

- **R1-1 `CHANGELOG.md` 漏记**：在根 `CHANGELOG.md` 的 `## [Unreleased]` → `### Changed 变更` 首条补 g-073 / Revision 55
  条目（中英双语，含四个落点、§13.10、586 键），与 Rev 50–54 的惯例一致。
- **R1-2 高级面板的渲染门控仍跟随页面作用域**：原来 `panelSnap = m.tab === 'overview' ? m.overviewSnap : m.snap`，
  高级的**取数**虽已按自己的作用域，**门控**却仍要求页面 snapshot 到位——页面 scope 读失败时整块空白。改为
  `panelGate`：`mine → m.snap`、`overview → m.overviewSnap`、`advanced → m.advancedSnap`，而
  `presets / history / backup` **不再被任何 snapshot 门控**（它们各自持有库 / 日志 / 传输文档，且各自渲染自己的
  phase；`presets` 与 `history` 在 `idle`/`loading` 帧显示加载行，`backup` 无自有读、直接渲染）。新增回归用例
  `g-073 R1 — a failing page-scoped snapshot blanks no other tab`：让本次 mount 的第一个 `/snapshot` 失败，
  断言高级 / 总览 / 备份 / 预设 / 历史五个 tab 依旧渲染，而只有「我的 Prompt」空白。
  ⚠️ 一处既有用例随之改写：`「高级」 carries the same install control…` 原用 `page.draw()` 跳过 effect（避免重跑
  更新检查），现在高级面板依赖自己的读，故改为打开 tab 后 `flush` 一次，其后仍是 `draw()`。
- **R1-3 正文与 REFS 表脱钩**：本轮把 `docs/refactor-plan.md` 正文里残留的旧行号一并对齐——`index.js:977-5413`
  → `982-5059`（4 处）、`store.js:295/308/323/337` → `298/311/326/340`、`client.test.mjs:1988` → `2008`、
  `7806–7895` → `7911–8000`、`8223/8139/8209-8277` → `8223/8229/8314-8382`、`8084-8086` → `8084-8087`、
  §13.0/§14 的裸数字 `1875`/`3855` → `2313`/`4439`、§5.2 的 `7772–8280` → `7775–8385`、正文里三处
  `7329-7773`/`8095-8101`/`2544-2550` → 新端点，以及 §1.2 的构成统计（11879 = 293+4235+7351 →
  **12320 = 299+4397+7624**）。§1.1 的规模表保留为「基线 `c6bbccb` 快照」并注明主入口当前 12320 行。
  **`rangeOnly` 由 6 → 0**（这才说明正文与 REFS 表真的对齐，而不只是 `failed=0`）。
- **R1-4 REFS 表端点靠 `loose` + `includes("}")` 过关**：`index.js:977-5413` → `982-5059`（loose 保留：跨度
  4078 > 90，脚本规则要求）、`client.js:8235-8237` → `8084-8087`、`8095-8101` → `8095-8105`、
  `7329-7773` → `7329-7875`（loose 保留：547 > 90）、`test/client.test.mjs:2544-2550` → `2544-2552`；
  有 `loose` 的两处都是跨度硬约束，其余三处跨度 ≤90 且以 `toExpect: "}"` 逐字钉住闭行。
- **建议项一并处理**：R1-5 新增计数用例 `g-073 R1 — a tab-owned scope reads once per tab open and scope change`
  （`enforceEffectDeps: true`：开 tab 1 次、纯重渲染 0 次、展开披露 0 次、换作用域 +1 且 URL 为新会话；总览侧同）；
  R1-6 `client.js` 的注释改正为「state 初值 `null`，有效值回落 `seat.currentId`」。
- **负向对照（R1-2 专用）**：把 `panelGate` 的高级分支改回 `m.snap` ⇒ 新用例
  `g-073 R1 — a failing page-scoped snapshot blanks no other tab` 变红（高级 0 节点），已还原。

---

## 154. g-075 att-001：客户端生成期分段 —— 阶段 1（生成管线就位 + 零语义搬家）（2026-10-16，基线 `3c4bdca` 隔离工作树 `g-075-att-01`）

目标 `g-075` 依方案 `docs/refactor-plan.md`（g-072 delivered）实施客户端分段。本批只做**阶段 1**：
把 `client.js` 的真源切进 `src/`（**24 段 = §1.3 版图的 24 个连续区间，一行不移动**），由新脚本
按文件名字典序拼接回**同一个 `client.js`**。阶段 2（重排到 17 段 + 头注 + 契约改口）不在本批。

- **交付**：`scripts/client-build.mjs`（`readSegments` / `renderClient` / `--write` / `--check`，
  以及三态发布门禁 `inspectClientSource`）、`src/00-header.js` … `src/23-boot.js`（24 段）、
  `test/client-source.test.mjs`（逐字节等价 / 零移动 / 幂等 / 预算扳机 / 两条负向对照）；
  `package.json` 加 `"src"` 与 `client:build` / `client:check`；`scripts/prepare.mjs` 接上
  `CLIENT-SRC` 三态（`N/A` / `FILES` / `NOT-SHIPPED`）。
- **实测验收**：`node scripts/client-build.mjs --write` 之后
  `git diff --exit-code packages/dsh-prompt-setting/client.js` 退出码 **0**（逐字节等价，12382 行、
  磁盘 623537 字节、md5 `49805cb728ced195a2b37932bd18750c`）；`--check` 幂等（`writeDeclaredStamps(clientSource, clientChunkStamps(pkgDir)) === clientSource`）；
  `node --test test/*.test.mjs` 全绿；`node docs/check-refs.mjs` 退出码 0。
- **阶段 1 不写任何头注**（R1-1）：加头注即改字节，与"逐字节等价"互斥；头注属阶段 2。段首
  "片段，不是独立模块"声明同理——生成器已实现逐段剥离（有单测覆盖），但阶段 1 的段里没有它。
- **行锚点纪律（本阶段唯一非显然的约束）**：`docs/check-refs.mjs` 把 `package.json:22-33`、
  `package.json:27`、`scripts/prepare.mjs:180-183`、`test/host.test.mjs:171-197`、
  `test/prepare.test.mjs:487-539` 这些**行号**当断言，而引用来源 `docs/refactor-plan.md` 是只读的。
  所以阶段 1 对既有文件的改动一律**行数中性**：`package.json` 的 `"src"` 与 `"client.js"` 同排、
  `prepare.mjs` 的新 import 占用原来的空行、`host.test.mjs` 的 `'src'` 与 `'client.js'` 同排。
  新增文件（生成器 / `src/` / 新测试）不受此限。
- **留给阶段 2 的硬冲突（需负责人裁决）**：§9-1 的改口要求把 `scripts/prepare.mjs:9` / `:162` 与
  `NOTES.md:3635` 的"零构建"改成"零编译"，而 `docs/check-refs.mjs` 的 REFS 表把这三行**逐字**钉住
  （`零构建包` / `零构建`）；方案文档只读 ⇒ 只改代码必然让 `check-refs` 变红。阶段 2 需要在
  "同步 REFS 表锚点（并接受方案正文三处引用过期）"与"换一种不触发该断言的措辞"之间明选，建议
  由负责人在阶段 2 派发前裁决。
- **残余**：`prepare` 的 `CLIENT-SRC` 只看**发布面**（有没有、发不发），不做"生成物与段是否一致"的
  字节比对——那一步在阶段 1 仍由 `client-build.mjs --check` 与测试守住（方案 §6.2 原样如此）。

---

## 155. g-075 att-002：客户端生成期分段 —— 阶段 2（17 段重切 + 生成物头注 + 契约改口）（2026-10-16，基线 `d3db711` 隔离工作树 `g-075-att-02`）

在阶段 1 的管线上把 `src/` 从 24 段收敛到方案 §5.1 的**目标段表 17 段**（每段 ≤ 1200 行）；
`PromptSettingSection` 在**函数体内部**切成 `13/14/15-page-*.js` 三段（只重切、不移动）；生成器在
`client.js` 顶部注入「生成物，勿手改」头注（9 行，落在 fingerprint `begin` 之前）；每个段文件首行加
片段声明；`CONTRACT.md` 新增 §23「Client source layout」；按 §9-1 裁决把 6 处「零构建」改口为
「零编译 + 客户端入口为生成物」。

- **交付**：`src/` 17 段（`00-entry.js` … `16-boot.js`）、`src/README.md`、`docs/architecture-map.md`；
  `scripts/client-build.mjs`（`GENERATED_BANNER` / `stripBanner` / `renderClient` 注入头注，`readSegments().lines`
  改为**剥掉声明后的区间行数**，否则 `13-page-a` 会被算成 1201 行）；`docs/check-refs.mjs`
  （`CLIENT_HEAD_LINES` 坐标平移 + REFS 期望文本同步）；改口 6 处（`README.md:116` / `:339` / `:344`、
  `NOTES.md:3635`、`scripts/prepare.mjs:9` / `:162`）；`docs/refactor-plan.md` §9-1 基线快照注记；
  测试同步 `test/client-source.test.mjs`（结构断言按 17 段重写）、`test/prepare.test.mjs:572`（24 → 17）。
- **核心判据（代码零移动）**：`tail -n +10 client.js` 与 `git show d3db711:…/client.js` 逐字节相同（`cmp` 空输出）；
  `fingerprintOf(client.js)` 与去头注后**完全相同**（`404d9c67 / 596124`）⇒ 头注不污染指纹。
- **实测验收**：`node scripts/client-build.mjs --check` exit 0（17 段，`CHUNK_STAMPS` 5 项与磁盘一致）；
  `node --test test/*.test.mjs` **960 pass / 0 fail**；`node docs/check-refs.mjs` exit 0
  （`§1.3 rows=24 合计=12382` / `§5.1 rows=17 合计=12382 最大段=1200`，`unresolved+failed=0`）；
  `node scripts/prepare.mjs` exit 0 且报 `CLIENT-SRC: src/ 下 17 个段文件`；`--write` 不再触碰 mtime。
- **四条负向对照**（一次性包副本，均已还原）：① 只把 README 改回"零构建步骤" ⇒ `check-refs` 非零
  （证明没有"只改 REFS 不改文档"的假绿灯）；② 改 `src/12-update.js` 一行 ⇒ `--check` 非零；③ 只改
  `client.js` ⇒ `--check` 非零；④ 删掉头注 ⇒ `test/client-source.test.mjs` 红（13 条断言失败）。
- **两处刻意的坐标约定**：① 文档里的 `client.js:行` 一律记**段真源坐标**（= 去头注），由
  `CLIENT_HEAD_LINES` 平移到生成物行号后再断言 —— 头注文案调整不会让上百条引用一起漂移；
  ② 6 处改口全部**行数中性**（1 行换 1 行），所以 `README.md:358`、`NOTES.md:3679`、
  `scripts/prepare.mjs` 的其它行锚点无需重算。
- **已知残余（留给后续）**：① `NOTES.md:3679` 仍写"本包零构建，`prepare` 只做自检"，它不在本次裁决点名的
  6 处清单内，未改（属越界改动）；② 本文档的历史轮次记录（如 §154）保留"24 段""零构建"原样 ——
  那是当时的实况，不改写历史；③ 段重切让 git 无法识别 rename，`git diff` 会显示"删 24 个、加 17 个"，
  评审应依据"去头注后逐字节相同"这条判据，而不是 diff 的形状。

---

## 156. g-075 att-002 返工 R（R1–R4）：locale 工具链随真源迁移 + 两处改口收口 + §23 补口径（2026-10-16，基线 `18b35c7` 隔离工作树 `g-075-att-02`）

独立评审 `rev-att-002-01` 判 PASS（0 BLOCK），但把 R1 列为必须修**高危**项：**真源迁移不完整**。
阶段 2 起 `client.js` 是 `src/` 的生成物，而 `locale-pack.mjs --write` 仍以 `client.js` 为写入
目标 ⇒ 同一份内容有两个写入者，`client-build --write` 会把刚写的文案**静默覆盖**。

- **R1（治本，方案 A）**：`scripts/locale-pack.mjs` 的 `--write` 改为写**承载 locale 生成段的那个
  `src/*.js`**，随后**立即**用 `client-build` 的 `renderClient()` 重建 `client.js` —— 一次
  `--write`，两边同时最新。段文件由新增的 `findLocaleSegment()` **扫描定位**（要求恰好一个段
  同时含 `blockOpen('zh')` / `blockOpen('en')`），**不硬编码 `02-locale.js`**；命中 0 个或多个
  一律 fail-closed。`checkLocaleSync()` 改为**双端核对**：先核 `src/` 的段（真源），再核
  `client.js` 的段（证明生成物就是真源的产物）—— 旧实现只核后者，漏掉的正是"段漂了而产物还没
  重建"那半场。`scripts/prepare.mjs` 的 `inspectLocale` 传入 `readDir`，`LOCALE-SYNC` 因此在
  发布面上也盯住段真源。
- **R1 验证（一次性副本实测）**：改 `locale/zh.json` 的 `nav` → `locale-pack --write` ⇒
  ① `src/02-locale.js` 含新文案 ② `client.js` 含新文案 ③ `client-build --check` = 0
  ④ `locale-pack --check` = 0；反向对照三条：只改 `src/` 段 ⇒ `--check` 非零；段一致但
  `client.js` 被手改 ⇒ 非零；段真源不唯一 / 缺失 ⇒ `--check` 与 `--write` 都非零。上述断言已
  固化为 `test/locale.test.mjs` 的 4 条新用例（含一次到位的端到端副本测试）。
- **R2（负责人已批）**：补改 2 处现行承诺性表述，均为行数中性：`NOTES.md:3679`（"本包零构建" →
  "本包零编译"）、`core/prepare.js:13-14`（`zero-build` → 零编译，并修正后半句 —— `client.js`
  不再是 tracked source，而是 `src/` 的生成物）。`docs/refactor-plan.md` 正文与 `NOTES.md` 的
  历史轮次日志一概未动（那是当时的实况）。
- **R3 / R4（低）**：`CONTRACT.md` §23 补两句 —— ① **坐标约定**：仓库里所有 `client.js:行` 引用
  都记**段真源坐标**，`生成物行号 = 段真源行号 + 头注行数`（`docs/check-refs.mjs` 的
  `CLIENT_HEAD_LINES` 就是这条的实现）；② **行数预算口径**：预算按**剥掉片段声明行之后**算，
  所以 `wc -l src/*.js` 每文件多 1 行（最大段读作 1201，判的是 1200）。同步更新
  `docs/architecture-map.md` 与 `src/README.md`（含 locale 段"不要手改"与 `--check` 命令）。
- **验收**：`client-build --check` / `locale-pack --check` / `prepare` / `check-refs` 全部 exit 0；
  `node --test test/*.test.mjs` **963 pass / 0 fail**；**判据 8 未回退** —— `tail -n +10 client.js`
  与 `git show d3db711:…/client.js` 仍逐字节相同（`cmp` 空输出），`client.js` 本轮**零字节改动**。

---

## 157. g-076：g-075 遗留技术债清理 —— symlink 假绿、段集合门禁、派生副本口径与两处评估（2026-10-16，基线 `9a5c057` 隔离工作树 `g-076-att-01`）

g-075（客户端生成期分段，已 delivered）交付时由独立评审标记、但不阻断交付的边界问题逐项收口。
**产品行为零改动**：`client.js` 字节不变（`git diff --exit-code client.js` = 0），改动只落在
脚本、文档与测试。

- **项 1（F1，最高优先）三处入口守卫的 symlink 假绿**：守卫原为
  `fileURLToPath(import.meta.url) === process.argv[1]`。`import.meta.url` 已被 Node 解析成**真实
  路径**，而 `argv[1]` 是**调用时的字面路径** ⇒ 经软链访问（`npm link`、pnpm workspace、
  `node_modules/<pkg>`、`.bin`）时永不相等，守卫整段被跳过，进程 **exit 0 且零输出**（`--check`
  报不出不一致，连 `--bogus` 的参数校验都不跑）。三处**一起**改为
  `realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)`，包 `try/catch`（`argv[1]`
  缺失或无法解析就不当成直接运行，fail-closed）：`scripts/client-build.mjs`、
  `scripts/client-chunks.mjs`、`scripts/locale-pack.mjs`。三处各自内联同款判断、不引入跨脚本
  helper —— 因为 `client-chunks.mjs` 的行锚点（`docs/check-refs.mjs`）落在 32–100 行，任何 import
  区新增行都会下推它们；内联 + 把 `realpathSync` 并入既有 import 行，让三处改动**全部行数中性**。
  用例（`test/client-source.test.mjs` 新增）：三个脚本各 `ln -s` 到临时目录后调用，断言
  ①软链 `--check` 的 stdout 与正常调用**逐字相同**且 exit 0；②软链 `--bogus` **绝不**出现
  「exit 0 + 零输出」；③`client-build` / `locale-pack` 的 `--bogus` 仍 exit 2（参数校验没被跳过）。
  负向对照：临时恢复旧守卫 ⇒ 用例红（`pass 13 / fail 1`），还原后 14/0。
- **项 2（段集合门禁）选 ①**：`inspectClientSource` 现在把 `src/` 的段名集合与
  `docs/refactor-plan.md` §5.1 目标段表**逐名对账**（新增导出常量 `EXPECTED_SEGMENTS`），缺段或
  多出陌生段 ⇒ **FAIL `CLIENT-SRC-SEGMENTS`**。**选 ① 不选 ② 的理由**：②（只在文档里写明「这道门
  刻意只看有没有/发不发」）把防线全推给 `--check` 与测试，而这两者只在**开发/测试机**上跑；这道门
  恰恰是**安装现场**唯一还敢说话的检查 —— 删掉一个段后 `prepare` 报 `ok CLIENT-SRC: 16 个段文件`
  就是发布面上的假绿，与项 1 同一种病。代价是 §5.1 段表多一份代码副本，用测试三方钉住
  （`EXPECTED_SEGMENTS` == 测试里写死的 §5.1 表 == 磁盘 `src/` 段名），重切段时不会静默漂移。
  覆盖：纯函数三例（缺段 / 多段 / 三方一致）+ `test/prepare.test.mjs` 端到端一例（删
  `src/12-update.js` ⇒ `prepare` 非零退出且输出 `FAIL CLIENT-SRC-SEGMENTS`）。
  `CONTRACT.md` §23.1 与 `src/README.md` 同步该口径（行内改写，行数中性）。
- **项 3（`CHUNK_STAMPS` 段内声明是派生副本）**：`CONTRACT.md` §23.1 在 "keeps its single writer"
  之后补一段：段内（`src/11-chunks.js`）那一份是**派生副本、不是第二真源**；真源是磁盘上的
  `client.*.js`；每次 `--write` 都按磁盘重算行，重算后的行**写进 `client.js`**（生成器拼接时整块
  覆盖）⇒ 段内那一份从不进发布物，它落后于磁盘是**预期且无害**的；`client-build --check` 比的是
  **产物**的清单 vs 磁盘（指纹依赖的就是这条比较）。`src/README.md` 加对应的规则 6。
- **项 4（`findLocaleSegment` 行集合匹配）—— 结论：修（已修）**。旧判据只要求
  `    const zh = {` / `    const en = {` 两行在**行集合里出现过**，不要求它构成可解析的块；危险组合
  是「真源段缺失 + 另一段（块注释里）恰好写出这两行」⇒ `--write` 会写错段。**修法选「复用
  `readDeclaredBlock` 的实际解析结果」而不是「锚定非注释行首」**：后者需要在整份 JS 里跟踪块注释
  开闭状态机（字符串、正则里同样会出现这些字节），漏判/误判风险比它治的病更大；前者让候选判定与
  唯一写入者共用**同一个解析器**（要块头 **且** 有 `    };` 闭合），既消重又把判定收紧一个量级。
  负向用例：一段含两行块头但不闭合的文本，旧实现会把它当真源，新实现报「真源缺失」（fail-closed）；
  实测负向对照在旧实现下该用例红。**残余**：某段若真写出**完整闭合**的两个块，仍会被当作候选
  （此时它确实是"可写目标"，两个命中触发"真源不唯一"的 fail-closed）；双端核对（段 + `client.js`）
  与 `client-build --check` 继续兜底。
- **项 5（无 `src/` 时的回退可见）**：`locale-pack.mjs --write` 走「读不到 `src/` ⇒ 按旧语义直接写
  `client.js`」这条兼容分支时，先往 **stderr** 打一行
  `[locale-pack] 未找到 src/ 段真源（读不到该目录）：按旧语义直接写 client.js`。回退本身保留
  （阶段 2 之前的包与最小 fixture 要走），只是不再静默。用例：`test/locale.test.mjs` 在一次性副本里
  删掉 `src/` 跑 `--write`，断言 exit 0 + stderr 含提示 + stdout 指向 `client.js`。
- **项 6（locale 端到端用例的非自参照断言）**：`test/locale.test.mjs` 的端到端副本用例原来用
  `renderDictionaryBlock` 造期望，而它正是被测对象（生成器改坏时两边一起坏）。补两条**字面量**
  断言：段真源与产物里都必须**逐字含** `      nav: 'R1 一次到位',`，且旧文案行不再出现。
- **项 7（`CLIENT-SRC-DRIFT`）—— 结论：不做（维持原判，未实施）**。理由：① 它要挡的是「`src/` 与
  产物字节漂移」，而这在**消费者机器上无害** —— 运行物是 `client.js`，`src/` 只服务「可再生成」这一
  承诺；让它 FAIL 等于把「开发期忘了跑 `--write`」升级成「用户装不上」，惩罚错位。② 代价不只是安装期
  多读约 600 KB 段文件、拼 1.2 MB 产物做字节比较，还多一条**最常发生**的失败路径挂在安装上。
  ③ 已有三道防线：`client-build --check`、`test/client-source.test.mjs` 的逐字节断言、`prepare` 的
  `CLIENT-SRC*` + `LOCALE-SYNC`。**影响面**：不加 ⇒ 安装路径零新增 IO、零新 finding；**残余风险**是
  「`src/` 漂移的 checkout 仍可被安装」（用户拿到不一致的真源，产物本身正确），开发者本地
  `--check` 会红。若将来出现「消费者需要在目标机上重新生成 `client.js`」的真实用例，这份门才值得
  重估，且应以 `PREPARE_WARN`（提示级）而不是 FAIL 落地。
- **验收**：`client-build --check` / `locale-pack --check` / `prepare` / `check-refs` 全部 exit 0；
  `node --test test/*.test.mjs` **965 pass / 0 fail**（基线 963 + 2 条新用例；另有 3 条既有用例被扩展）；
  `git diff --exit-code packages/dsh-prompt-setting/client.js` 退出码 0（产品字节零改动）。

---

## 158. g-076 att-001 返工 S（S1–S3）：安装现场可执行的指引 + 文档↔常量入机器链（2026-10-16，基线 `0006cd6` 隔离工作树 `g-076-att-01`）

独立评审 `rev-att-001-01` 判 **PASS（0 BLOCK）**，3 项非阻断问题里 2 项值得修。

- **S1（应修）`CLIENT-SRC-SEGMENTS` 的消息指向安装现场不存在的文件**：原消息让人去看
  `docs/refactor-plan.md` §5.1，但 `docs/` **不在 `files` 白名单**（不随包发布）⇒ 用户手里没有
  那份文档、无从排查；而且实际比对对象是代码常量。现在消息指向随包的
  `scripts/client-build.mjs` 的 `EXPECTED_SEGMENTS`，并把 §5.1 明确写成「它的来源副本
  （docs/ 不随包发布，所以指引落在随包的常量上）」。OK 一侧的消息同步改为「段集合与
  `EXPECTED_SEGMENTS` 一致」，`prepare.mjs` 与 `CONTRACT.md` §23.1 的对应描述一并跟上。
- **S2（应修）§5.1 文档表与 `EXPECTED_SEGMENTS` 可静默漂移**：评审实测只改文档里的一个段名，
  `check-refs` / `prepare` / `test/client-source.test.mjs` 会**全绿** —— 「常量 ↔ 测试写死的表 ↔
  磁盘」有机器校验，「**文档 ↔ 常量**」这一环缺失（正是 g-072 反复吃的亏）。修法：
  `docs/check-refs.mjs` 新增 `parseSegmentNames()`，在既有的 §5.1 表复算里**顺便断言 §5.1 的
  段名集合（含顺序）== `EXPECTED_SEGMENTS`**（从 `../scripts/client-build.mjs` import，与它已
  import `GENERATED_BANNER` 同法）。于是「文档 ↔ 常量 ↔ 测试表 ↔ 磁盘」四方全部入机器链。
  **负向对照（实测）**：一次性副本里把 §5.1 的 `12-update.js` 改成 `12-updates.js` ⇒
  `node docs/check-refs.mjs` **exit 1**，输出「§5.1 目标段表的段名集合与 scripts/client-build.mjs
  的 EXPECTED_SEGMENTS 不符（文档缺 12-update.js；文档多出 12-updates.js）」；同一副本里
  `prepare` 仍 exit 0（正说明这条链此前没有机器校验）；原工作树还原态 exit 0。
- **S3（建议）消息区分两种语义**：缺段 ⇒「缺 `<段名>`（真源段丢了：装上去的 `src/` 再也生成不出
  完整产物）」；多出陌生段 ⇒「多出 `<段名>`（有人重切/合并了段，却没同步这份段集合契约）」。
  仍保留 FAIL —— 评审已确认不降级 `PREPARE_WARN`（降级会让「段缺失 = 真源数据丢失」重新静默）。
  测试相应加断言：消息必须含 `scripts/client-build.mjs 的 EXPECTED_SEGMENTS`、必须含「真源段丢了」；
  纯多出陌生段的场景**不得**出现「真源段丢了」。
- **明确不做（评审确认）**：① install-time FAIL 不降级为 WARN；② §6.2 那处张力的「让 `--write`
  自动派生段清单写进生成物并比对」折中受本目标「`client.js` 字节不变」硬约束，**记入后续目标**，
  本轮不做。
- **验收**：`client-build --check` / `locale-pack --check` / `prepare`（`ok CLIENT-SRC: src/ 下 17 个
  段文件（段集合与 EXPECTED_SEGMENTS 一致），files 白名单已覆盖`）/ `check-refs`（新增输出行
  `table §5.1 段名集合: 与 EXPECTED_SEGMENTS 一致（17 段）`）全部 exit 0；
  `node --test test/*.test.mjs` **965 pass / 0 fail**；
  `git diff --exit-code packages/dsh-prompt-setting/client.js` 退出码 0（产品字节仍零改动）。

## 159. g-077 att-001：段集合完整性改锚「段 ↔ 产物逐字节一致」—— 删除手工常量 `EXPECTED_SEGMENTS`（2026-10-16，基线 `5b5c95f` 隔离工作树 `g-077-att-01`）

**目标**：消除 g-076 项 2 引入的手工段名常量（§5.1 文档表的代码副本，重切/合并段要同步 4 处），
恢复方案 §6.2 闸门 4 的承诺「新增/重切段不需要改任何清单」。

### 立论自证（动手前，一次性副本内；这是换掉手工清单的依据）
从 `src/` 派生的清单**发现不了缺段**：副本里删 `src/12-update.js` ⇒ `client-build --write` ⇒
派生清单（`segmentNames(readdirSync('src'))`）**跟着少一段**、与磁盘 `src/` 仍然「一致」（永远
同意自己）；而 `renderClient()` 与**删段前**的产物比对 ⇒ `false`，首处差异在第 **8396** 行。
（`--write` 之后的产物与 `src/` 又自洽 ⇒ 锚必须是**发布面上的那一份** `client.js`，不能是「刚
重建的产物」，所以新门禁读磁盘产物、不写它。）

### 实现（5 项交付）
1. 新门禁 `CLIENT-SRC-DRIFT`（`scripts/client-build.mjs` 的 `inspectClientDrift`，与
   `inspectClientSource` 同层、由后者末尾调用）：`renderClient()` 重算与磁盘 `client.js` **逐字节**
   比对；不一致 ⇒ FAIL，消息给 `node scripts/client-build.mjs --write` + **首个差异位置**（行号 +
   两侧预览）+ 双向指引（产物才是有意的那份 ⇒ `--write`；段才是 ⇒ 恢复段再 `--check`）。
   `firstDifference` 改为导出复用。
2. 删除 `EXPECTED_SEGMENTS` 常量与 `inspectClientSource` 的段集合对账分支；`test/client-source.test.mjs`
   / `test/prepare.test.mjs` 的相应用例改为断言新行为（并把「`scripts/` 下无手工段名清单」机器化）。
3. `docs/check-refs.mjs`：段名断言改为「§5.1 文档表段名集合 == 磁盘 `src/` 段名集合（含顺序）」，
   不再 import 常量（改 import `CLIENT_SRC_DIR` / `segmentNames` + `readdirSync`）。
4. 口径同步：`CONTRACT.md` §23.1 表格行 + §23.2 新增不变式 8；`src/README.md` 规则 1。
5. `LOCALE-SYNC` 双端核对**保留**（未动 `locale-pack.mjs`）：它与 DRIFT 正交 —— locale 门管「词典
   ↔ 生成段」的**定位**，DRIFT 管「段 ↔ 产物」的字节一致。
- **`prepare` 只读一次 `client.js`**：主流程一次 `readText('client.js')` 传给 `inspectClientChunks(source)`
  与 `inspectClientSource(..., { clientSource })`；为保 `scripts/prepare.mjs` 的行锚点（86/135/180/183/186
  与 180-183、170-186 区间），改动走**行数中性**，`docs/refactor-plan.md` 的既有行引用无需重算。

### 实测（判据 1/2/3/4/6/7/8）
- **负向对照（三种不完整都红）**：一次性副本里 ① 删 `12-update.js`；② 加 `17-extra.js`；③ 在
  `12-update.js` 里插一行 ⇒ `prepare` 三条全 `FAIL CLIENT-SRC-DRIFT`，消息均含「首处差异在第 N 行」
  与「node scripts/client-build.mjs --write」（端到端断言在 `test/prepare.test.mjs`，纯函数用例在
  `test/client-source.test.mjs`）。③ 正是 g-076 的遗留缺口：旧的集合对账只管段名，段内漂移在**安装
  现场**发现不了（只有 `client:check` 管）。
- **正向证明（无需清单）**：副本里把 `src/16-boot.js` 在连续区间内切成 `16-boot.js` + `17-boot-tail.js`
  （合法重切）⇒ `--write` 后产物与基线**逐字节一致**（`cmp` ok，故报「未落盘」）。同一操作在**旧实现**
  （5b5c95f 的 scripts/）⇒ `prepare` exit 1、`FAIL CLIENT-SRC-SEGMENTS`（「多出 17-boot-tail.js」）；
  新实现 ⇒ exit 0、`ok CLIENT-SRC: src/ 下 18 个段文件与 client.js 逐字节一致`。再把 §5.1 表拆成两行
  （**只改 `docs/refactor-plan.md`，`scripts/` 与测试零改动**，`grep EXPECTED_SEGMENTS scripts/` = 0 命中）
  ⇒ **四道门禁全 exit 0**（`check-refs` 输出 `table §5.1 段名集合: 与磁盘 src/ 一致（18 段）`）。
- **判据 4 两条负向**：改**文档** §5.1 段名（`12-update.js` → `12-updates.js`）⇒ `check-refs` exit 1
  「文档缺 12-update.js；文档多出 12-updates.js」；改**磁盘**段名（→ `12-updated.js`）⇒ exit 1
  「文档缺 12-updated.js；文档多出 12-update.js」。
- **IO / 耗时**：`inspectClientDrift` 单次 median **8.4 ms**（min 7.4 / max 14.6）；新增读取
  **769 KiB** = `src/` 段 610 KiB + chunk 文件 158 KiB；**`client.js`（610 KiB）零重复读** —— 主流程注入
  已读字节，并用例以「不存在的 packageDir + 注入 clientSource」证明它不再读盘（否则会红）。端到端
  `prepare` 旧 vs 新（各 15 次，中位数）：**98.6 ms → 109.9 ms**（+11.3 ms；其中约 65 ms 是 Node 启动）。
  残余：chunk 文件被 `inspectClientChunks` 与 `renderClient` 各读一次（158 KiB，~2 ms）。
- **安装路径**：`npm pack`（会触发 npm 的 `prepare` 生命周期）⇒ prepare **OK 25 项**、打包成功；解开
  tarball 后在包内跑 `prepare` 与 `client-build --check` 均 exit 0 ⇒ **registry tarball 路径不受影响**
  （tarball 里 `src/` 与 `client.js` 同一份字节；registry 安装默认不跑 prepare）。
- **CRLF 检出（新增 FAIL 路径的唯一边界，实测）**：**全 CRLF** 检出（`src/` + `client.js`）下**旧实现
  也** exit 1（`CHUNK-STAMPS`：client.js 里解析不到 CHUNK_STAMPS；外加 `LOCALE-SYNC` 段定位失败）⇒
  DRIFT 没把「本来能装的形态」变成装不上；**半 CRLF**（只有 `src/` 一段）才会在 DRIFT 上红（「段首
  声明行必须独占一行」）。仓库当前**无 `.gitattributes`**，要做 Windows/autocrlf 加固需新增
  `*.js text eol=lf` —— 超出本目标 5 项边界，记入后续目标。
- **验收**：`client-build --check` / `locale-pack --check` / `prepare` / `check-refs` 全 exit 0；
  `node --test test/*.test.mjs` = **966 pass / 0 fail**（基线 965，新增 1 个 g-077 用例块）；
  `git diff --exit-code packages/dsh-prompt-setting/client.js` 退出码 **0**（产品字节零改动）。

### 残余 / 明确不做
- **重切后仍需同步的 2 处是开发侧资产，不是发布面清单**：`docs/refactor-plan.md` §5.1 表（不同步则
  `check-refs` 红，这正是它的职责）与 `test/client-source.test.mjs` 里写死的 §5.1 区间表（「零移动」
  坐标；实测重切副本里该文件 6 条红）。发布面（`prepare` / `client:check`）**零同步** —— 这正是本目标
  相对 g-076 消掉的那一处（`scripts/` 常量）。判据 3 字面的「四道门禁全绿」只有在**同步 §5.1 表之后**
  成立（本文件已实测两种情况）。
- 「诱饵段」残余（g-076 项 4）**未被本目标覆盖**：那是 `locale-pack` 对 `zh`/`en` 块的段**定位**歧义，
  DRIFT 只比对产物字节、不参与定位（多候选仍是拒绝）。
- 不做：不引入 bundler / 第二真源，不动 `CHUNK_STAMPS` 语义与任一 `data-*` marker，不降级任何 FAIL，
  不自行 commit（按本次 directive，改动留在 worktree 待主管复核）。

## 160. g-078：发布前 `verify` —— 一条命令跑齐全量测试 + 四道门禁 + 文档引用体检（2026-10-17，基线 `edbe034`，隔离工作树 `g-078-att-01`）

### 为什么需要它
本项目**没有 CI**。`docs/refactor-plan.md` §6.2 的「新增段无需改任何清单」在 g-077 之后由
`CLIENT-SRC-DRIFT`（`src/` ↔ 磁盘产物逐字节一致）守住，但产物本身也是变更的一部分 ——「删段 +
`--write`」这种**已固化**的段集合变化，`prepare` 的发布门再也发现不了。段集合的机器校验因此全部
落在**开发侧**（`test/client-source.test.mjs` 的坐标表、`docs/check-refs.mjs` 的 §5.1 对账、全量
用例），而发布者发布前不跑测试时它们形同不存在。负责人 2026-10-17 裁决：**不**把手工清单塞回
`prepare`（会重蹈 g-076 与 §6.2 的冲突），改为补一条 `verify` 命令。

### 实现（交付清单）
1. 新增 `scripts/verify.mjs`：`spawnSync(process.execPath, …)` 串行跑 6 步，**聚合报告、不
   fail-fast**；每步一行 `ok`/`FAIL` + 耗时；失败步骤在汇总前打印退出码 + 输出尾部（stderr 优先，
   stderr 为空时退到 stdout —— `check-refs` 的不符项写在 stdout）；末尾 `verify: N 步 / M 失败` 并
   点名失败步骤；退出码只有 0/1。包根从 `import.meta.url` 推导、子进程 `cwd` 固定为包根 ⇒ 与调用者
   cwd 无关。`test/` 的用例文件用 `readdirSync` 展开（`spawnSync` 不经 shell、Node `--test` 也不
   展开 glob；Node 24 下 `node --test test/` 会 `MODULE_NOT_FOUND`）。聚合逻辑（`summarize` /
   `formatStepLine` / `formatFailureDetail` / `tailLines` / `stepOk`）是导出纯函数，`runStep` /
   `main` 可注入 `spawn`（单测不启动子进程）。
2. `package.json`：`"verify": "node scripts/verify.mjs"`。`scripts` 区在 `package.json` 第 34-40 行、
   `docs/check-refs.mjs` 的 `package.json` 锚点（15 / 19 / 22-33 / 27）全在其前 ⇒ 无需重算行引用。
3. `README.md`：维护者代码块加一行 `npm run verify`；新增「发布前 verify / Pre-release verify」小节
   （怎么跑、何时跑、唯一调用位置 = 包目录且仓库根等价、与 `prepare` 的分工）；`npm pack` 文件数
   顺手校正为实际值（基线 **56** → 含本脚本 **57**；README 原写的 36 早已过时，本次按实测更正）。
4. `test/verify.test.mjs`：14 个用例。用假结果数组驱动纯函数、用注入 `spawn` 驱动 `runStep` /
   `main` —— **不为测 verify 跑整套 ~58s 的用例**（brief 要求）。覆盖：全绿 ⇒ 0 失败/exit 0；任一
   步失败 ⇒ exit 1 且点名；多个失败全部点名；signal / spawn error 不算通过；每步一行的格式；stderr
   空时退 stdout；尾部行数上限；步骤清单顺序（test 在最后）；`readdirSync` 展开且包含本文件；子进程
   cwd 恒为包根；主流程在**中间步骤失败后仍执行剩余步骤**（fake spawn 记录调用数 = 6）。

### `real-layers-check.mjs` 是否纳入：**不纳入**
三个理由（brief 要求把结论写进脚本注释与本节）：① 它读的是负责人这台机器上的两份**活配置**
（`~/.dsh/prompt-setting/overrides.json` 与仓库工作区层），别处文件缺失即 exit 1 —— 纳入后「发布前
检查」会依赖本机私有数据（假红 / 恒红）；② 脚本头部自述「只读、一次性、**不属于 `node --test`
套件**」，把它接进 verify 等于把一次性证据核对变成发布门；③ 它核对的是 g-057/g-058 的历史装配
语义，不是「仓库状态合规」。真正的覆盖在套件里的合成夹具（`test/overrides.test.mjs` 等）。
`check-compat` 则**保留**：只读诊断、退出码恒 0，不构成门禁，但发布前一次性看到 peer 范围 / boot
失败签名有价值（它若自身崩了也兜底 exit 0，不会误挡发布）。

### 实测（判据 1/2/3/4/5/6/7）
- `npm run verify`（包目录）⇒ `verify: 6 步 / 0 失败`、**exit 0**；耗时：check-refs 89ms /
  client-build --check 74ms / locale-pack --check 71ms / prepare 103ms / check-compat 58ms /
  test 60.6s。
- **cwd 无关**：仓库根 `node packages/dsh-prompt-setting/scripts/verify.mjs` ⇒ 同步骤同结果
  **exit 0**（子进程 cwd 恒为包根，见 `test/verify.test.mjs` 的注入断言）。
- **负向对照②（副本改坏段）**：副本 `src/12-update.js` 末尾加一行注释（不改 `client.js`）⇒
  `FAIL client-build --check`（首处差异第 9036 行）、`FAIL prepare`（`CLIENT-SRC-DRIFT`）、
  `FAIL test`（坐标表 / 产物断言），verify **exit 1**、`verify: 6 步 / 3 失败`、失败步骤点名三者；
  check-refs / locale-pack / check-compat 仍绿。
- **负向对照③（副本让中间步骤红，证明不 fail-fast）**：副本 `docs/refactor-plan.md` §5.1 把
  `12-update.js` 改成 `12-updates.js`（磁盘不动）⇒ `FAIL check-refs`（「文档缺 12-update.js；
  文档多出 12-updates.js」），**后续 5 步仍全部执行**（client-build / locale / prepare / check-compat /
  test 均 ok），verify **exit 1**、`verify: 6 步 / 1 失败`、`失败步骤：check-refs`。
- **负向对照①（还原后）**：同一副本把段名改回 ⇒ `verify: 6 步 / 0 失败`、**exit 0**。
- 全量测试：**980 pass / 0 fail**（基线 966 + 新增 `test/verify.test.mjs` 14）。
- 四道门禁 exit 0（verify 内）：`check-refs`、`client-build --check`、`locale-pack --check`、
  `prepare`；`git diff --exit-code packages/dsh-prompt-setting/client.js` = **0**（产品字节零改动）。
- `npm pack --dry-run`：**57 个文件**（基线 56 + `scripts/verify.mjs`）；tarball 里没有 `test/` 与
  `docs/`，所以 verify 本来就不该在安装现场跑。

### 返工 T（评审 rev-att-001-01 的 4 条非阻断残余：修 T1/T2/T3；C/D 保留）
- **T1（修，静默漏跑）**：`listTestFiles` 原先只筛 `*.test.mjs`，副本里加 `test/zzz-extra.mjs` 会被
  静默跳过（verify 仍全绿 = 防线有洞却不报警）。抽出 `checkTestFiles(entries)`：`test/` 下任何 `.mjs`
  不以 `*.test.mjs` 结尾 ⇒ 抛错并点名该文件 + 给出改法；`main` 捕获后打印一句并 **exit 1**（不静默、
  不抛堆栈）。正常树 23 个文件全部合规。
- **T2（修，安装现场误跑）**：`scripts/` 在 `files` 白名单里，所以用户一定会在装好的包里跑到它；
  原先这里是未捕获的 ENOENT 堆栈。新增 `looksLikeRepositoryCheckout(dir)`（`test/` 不存在、或其中
  没有 `*.test.mjs` ⇒ false），`main` 在调用 `listTestFiles()` **之前**判定，打印「verify 只在仓库
  checkout 里跑 … 安装现场请用 node scripts/prepare.mjs 自检」并 **exit 1**（仍非零，误跑不算通过）。
- **T3（修，挂死）**：`spawnSync` 加 `timeout: STEP_TIMEOUT_MS`（**15 分钟**）。超时后
  `error.code === 'ETIMEDOUT'` ⇒ `stepOk` 判 FAIL；`formatFailureDetail` 第一行写
  「超时 timeout=900000ms」，不再显示误导性的 signal 行。
- 单测：`test/verify.test.mjs` 14 → **18**（T1/T2/T3 各一组 + checkout 检测），仍**不跑全量套件**。
- 副本实测：① 加 `test/zzz-extra.mjs` ⇒ verify **exit 1**、消息点名 `test/zzz-extra.mjs`；
  ② 删 `test/`（模拟安装后的包）⇒ verify **exit 1**、输出为那句说明（含 `prepare.mjs`）、**无堆栈**。
- 全量：**984 pass / 0 fail**（980 + 新增 4）；四道门禁 exit 0；`client.js` diff **0**。

### 残余 / 明确不做
- `verify` 随包发布（`files` 含 `scripts/`），但它在安装现场**不适用**（包里没有 `test/` 与
  `docs/`，会红）—— 有意的，README 写明它只在仓库 checkout 里跑。要让它在安装现场也绿就得把测试
  与文档也打进包，那与「`files` 白名单 = 运行时所需」冲突。
- `prepare` 与 `client-build --check` 会重复做同一次「段 ↔ 产物」比对（~70-100ms）；两个入口各自
  独立、失败措辞面向不同读者（安装现场 vs 开发侧），有意保留重复，不抽公共 CLI。
- 不引入 CI、不引入新依赖（`dependencies` 仍为空）、不改产品行为、不自行 commit。

---

## 161. g-079：遗留残余清理 —— `.gitattributes` 跨平台检出 / `check-refs` fail-closed / 诱饵段「含闭合」/ `real-layers-check` 去留（2026-10-17，基线 `1117c42`，隔离工作树 `g-079-att-01`）

本目标清 g-075～g-078 评审标记但未阻断交付的 4 项残余。**零产品行为改动**：
`packages/dsh-prompt-setting/client.js` 的 `git diff --exit-code` 退出码 **0**。

### 项 1（已修）仓库根 `.gitattributes`
- **先探测后落笔**：加文件前 `git ls-files --eol` 实测 **89 个文本文件全部 `i/lf w/lf`**、
  唯一非文本是 `assets/hero.jpg`（`i/-text`）；`git ls-files -z | xargs -0 grep -lP '\r$'`
  无命中，`core.autocrlf` 未设置。⇒ 当前工作树没有需要归一化的 CRLF。
- **落地内容**：`* text=auto` + `*.js` / `*.mjs` / `*.json` / `*.md` 各自 `text eol=lf`。
  只钉这四类，是因为**按字节比对**的东西全在它们里（`client.js` 指纹、`src/` 段拼接、
  locale 生成段、文档引用体检）；`.yml` / 图片等不参与字节门禁，交给 `text=auto`
  的二进制探测即可，不必扩大约束面。
- **未触发 renormalize（关键判据）**：加完 `.gitattributes` 后 `git status --porcelain`
  只有 `?? .gitattributes`（新文件本身），`git status --porcelain -uno` **为空**、
  `git diff --stat` **为空** ⇒ 没有已跟踪文件被重写，**不需要也不允许** `git add --renormalize`。
- **有效性实测（一次性临时仓库，非本仓库）**：把一份**CRLF** 的 `x.js` 在带本
  `.gitattributes` 的仓库里 `git add` ⇒ 索引存 `i/lf`（`git ls-files --eol` =
  `i/lf w/crlf attr/text eol=lf`）；再以 `core.autocrlf=true` 重新检出 ⇒ 工作树回到
  `i/lf w/lf`、字节为 LF。⇒ Windows 检出不会再给 `.js` 带 CRLF。
- **负向对照（预期行为，不是要消除）**：副本里把 `src/02-locale.js` 改成 CRLF ⇒
  `node scripts/client-build.mjs --check` **exit 1**（`CLIENT-SRC-DRIFT` 类红的正身）。
- 未验证：真 Windows 机器未实测（本机 macOS，用 `core.autocrlf=true` 临时仓库模拟）；
  该项的判据是「索引/检出字节与属性」，模拟覆盖了机制本身。
- **已有 CRLF 工作区的迁移（返工 U3，Windows / 旧 checkout 操作指引）**：若工作区在**加
  `.gitattributes` 之前**就已按 `core.autocrlf=true` 检出（磁盘全是 CRLF），切到含
  `.gitattributes` 的提交后：`git status` **0 行**、`git diff` **空**、磁盘**仍是 CRLF**
  （属性只在下一次写 blob / checkout 时生效）—— 此时门禁会红：`client-build --check`
  exit 1（「段首声明行必须独占一行」）、`locale-pack --check` exit 1（「真源缺失」）。
  实测 `git add --renormalize` 是**空操作**、`git checkout -- .` **不重写**（git 认为工作树
  没变）。有效做法（任选其一）：`git checkout-index -a -f`（强制按索引重写全部文件，
  **会覆盖未提交改动，先保存/提交**）；或删掉相关文件后重新 `git checkout`；或重新克隆。
  这是一次性迁移，之后新增/切换分支都会按 `.gitattributes` 产出 LF。

### 项 2a（已修）`check-refs` 恒等式变成真实失败判定
- **改法**：把 `unresolved` 从「`failures.length` 混装」拆成**引用级失败计数**；表格复算与
  `REFS\declared` 的失败单独计入 `其它失败`，不参与恒等式。新增
  `total (declared + unowned) == verified + rangeOnly + manual + unresolved` 的断言；
  不成立 ⇒ push 进 failures 并 **exit 1**。输出从「只打印算式」改为
  `... = 153 == 132 + 0 + 21 + 0 → 成立/不成立（已计入失败，非零退出）`。
- **为什么拆计数**：混装时表格坏掉会让恒等式假红、真有引用被静默丢弃时反而可能凑巧相等；
  拆开后恒等式只回答一个问题 ——「有没有引用没落进四类计数」。
- **负向对照（一次性副本，已还原）**：注释掉 `verified += 1;`（模拟某条引用被静默丢弃）⇒
  `check-refs` **exit 1**，输出 `153 == 0 + 0 + 21 + 0 → 不成立`，不符项点名
  「恒等式不成立：total=153 ≠ …（有引用被静默丢弃或重复计数）」。正常树仍 **exit 0**。

### 项 2b（已修）未覆盖引用形态显式可数 + 弱断言逐条结论
- **为什么选 (b) 而不是 (a)**：裸数字（`（212）`、`185–198`、行内代码 `` `2313` ``）**不带文件名**，
  强行归属只能靠「当前标题/同行文件名」的猜测；猜错会把体检变成假红源。所以只**计数**并
  `--verbose` 逐条列出（`line: text`），人工核对有清单可循，但脚本不冒充能判定其内容。
- **实测输出**：`未覆盖的引用形态：113 处（行内代码裸行号 21 / 括号裸行号 25 / 裸区间 67）；
  其中 41 处是 §1.3/§5.1 的区间列（已由行数复算覆盖），其余 72 处仅计数、不判内容`。
  计数是**上界**：裸区间里混有「加 30–80 行」这类行数估算与尺寸数字，脚本不区分语义 ——
  这条边界如实写在脚本注释与输出措辞里。
- **弱断言逐条结论**（判据：`expect` 只命中通用串/纯符号，换一条同类型行也能命中）：

  | # | 引用 | 原 `expect` | 处理结论 |
  |---|---|---|---|
  | 1 | `client.js:12331` | `return {` | **收紧** → `return { failed: true };`（整条语句） |
  | 2 | `scripts/prepare.mjs:9` | `零编译包` | **收紧** → `本包是零编译包（无 bundler / JSX / TypeScript` |
  | 3 | `README.md:116` | `零编译` | **收紧** → `**零运行时依赖、零编译 / Zero runtime dependencies, zero compilation**` |
  | 4 | `NOTES.md:3635` | `零编译` | **收紧** → `本包是**零编译**包（无 bundler / JSX / TypeScript）` |
  | 5 | `scripts/prepare.mjs:162` | `零编译` | **收紧** → `prepare：发布就绪自检（本包零编译；…)` |
  | 6 | `README.md:339` | `零编译` | **收紧** → `（本包零编译，客户端入口 client.js 是 src/ 的生成物` |
  | 7 | `scripts/prepare.mjs:170-186` | `try {` | **收紧** → `stripEquals: "try {"`（trim 后逐字相等，不再是子串） |
  | 8 | `test/boot.test.mjs:56` | `client.js` | **收紧** → 整条 `const clientSource = readFileSync(join(packageRoot, 'client.js'), 'utf8');` |
  | 9 | `test/client.test.mjs:10` | `Run:` | **收紧** → `Run: \`node --test test/\`` |
  | 10 | `core/store.js:280-297` | `/**` / `*/` | **只能弱断言**：端点行只有 JSDoc 起止标记，`stripEquals: '/**'` 已是上限；加 `weakReason` 并在输出里逐条披露（脚本打印「弱断言披露：1 条」+ 理由）。块内语义由 `core/store.js:280-296` 条目的 `at=281` 断言覆盖 |

  选择口径：上表 10 条是「通用词/纯符号」类；`__internals`、`scrimStyle`、`size > 50000`、
  `BLOCK_OPEN` 等是**该行独有的标识符**，不属于弱断言，未改动（也不为凑数改）。
- 正常树：`total=153 | verified=132 | rangeOnly=0 | manual=21 | unresolved=0`、恒等式成立、
  exit 0；`REFS\declared=26` 的独立校验照旧通过。
- **这是披露，不是护栏**（评审 (H)）：「未覆盖的引用形态：113 处」只说明脚本**知道自己没判**
  这些，**不得**被引用为「裸行号已校验」或「覆盖率 100%」；它们仍不在自动判定内。
- **收集域下限（返工 U4）**：恒等式只能发现「某条引用没落进计数」，发现不了「收集器整体
  失效」——评审实测：注释掉 `file:line` 分支的 `declared.set` ⇒ `total` 153→62，四个计数
  仍自洽、恒等式仍「成立」、脚本 exit 0。现加下限 `total < 100 ⇒ 计入 failures`（阈值理由：
  基线 153、塌掉后 62，取 100 容得下正常增删又不给整体失效留活口）。负向对照实测
  `total=62` ⇒ 恒等式仍成立但 exit 1「收集域可能失效：只收集到 62 条引用（下限 100）」。
- **既有弱点（不修）**：REFS 里另有约 54 处**端点断言串**偏弱（`}`、`*/` 这类），属评审
  点名的既有弱点、不在本次「8 条」范围；本次未改，如实记录。

### 项 3（已修）`findLocaleSegment` 拒绝「真源缺失 + 注释含完整可解析块」的诱饵段
- **改法**（四道判据，命中 0 个或多个仍 fail-closed）：候选段除了「两个块都能被
  `readDeclaredBlock` 解析」之外，还要求 ① 两个块**区间不重叠**；② 块内**每行都符合
  生成器输出格式**（6 空格缩进 / `key: 'value',` / 引号规则）；③ 键序列与 `locale/*.json`
  **描述同一本词典**（`shared / min(|段|,|JSON|) ≥ 90%`）；④ 较小一侧键数 **≥ 50**
  （`LOCALE_KEY_MIN_SHARED`，挡「只有几个示例键」的注释诱饵）。
- **键判据的两次修正（返工 U1，必读）**：最初用 `shared / max(|段|,|JSON|)`（严格相等的放宽版），
  评审实测证明它是**相对基线的行为回归**：纯加 N 键得分 `S/(S+N)`，586 键时 **+66 键**
  就掉到 90% 以下 ⇒ `--write` 报「真源缺失」，而基线在同样副本里 exit 0（`+80 键` 更明显）；
  历史最大批量 +51（515→566）距失败只差 6 键。现在改为 **`min` 分母 + 规模下限**：纯加键 /
  纯删键恒为 100%（候选是 JSON 的子集 / 超集），改名约 99.8%，**批量加键永远不会因为
  「JSON 一次加太多」被误判成真源缺失**；`min ≥ 50` 挡小诱饵 —— 用例里的诱饵刻意用
  **两个真实键**（重合度 100%），靠规模下限才被拒，证明第 ④ 道判据真的在起作用。
- **失败文案区分两种情形（返工 U2）**：`LOCALE-SOURCE-MISSING`（没有任何段能解析出两个块
  —— 真源缺失 / 未迁移）与 `LOCALE-SOURCE-BROKEN`（有段可解析但都不满足判据 —— 段被改坏 /
  格式不对 / 漂移过大）。两种都**不再**指引「先跑 `--write`」：这条失败路径下 `--write`
  同样定位不到目标，旧文案会形成死循环式困惑；`--check` 对 (b) 的指引改为
  「检查该段是否被改坏 / 与 JSON 差得太多」。
- **三格矩阵行为**（全部有用例）：① 真源在 + 无闭合诱饵 ⇒ 命中真源（新增断言）；
  ② 真源缺 + 无闭合诱饵 ⇒ 「真源缺失」（原有断言保留）；③ 真源缺 + **含闭合**诱饵 ⇒
  「真源缺失」（新增；旧实现会命中、`--write` 会写坏该段）。
- **端到端负向**：一次性副本把真源段换成注释诱饵后，`--check` 与 `--write` **均非零**
  （消息含「真源缺失」），stderr **不出现**「先跑 … --write」，且 `client.js` 与段文件
  **逐字未变**（脚本不写坏任何文件）。
- **不回归**：`+1 键` 与 **`+80 键`（586→666）** 两个用例；后者实测 `--write` exit 0、
  新键进 `src/` 段与 `client.js`，且 `client-build --check` / `locale-pack --check` /
  `prepare` 全绿（`CHUNK_STAMPS` 仍 5 项、`LOCALE-SYNC` 666 键）。`test/locale.test.mjs`
  11 → **15** 个用例。

### 项 4（只评估，未实施）`scripts/real-layers-check.mjs` 的去留
- **结论：移出 `scripts/`，落到 `docs/`（推荐）；未在本目标实施。**
- **理由**：① `npm pack --dry-run` 实测它**随包发布**（57 个文件里含
  `scripts/real-layers-check.mjs`），而它读的是本机两份**活配置**，对用户无意义、跑起来会红；
  ② 它是开发期真机证据工具，与 `docs/check-refs.mjs` 同类 —— 后者正是靠「`docs` 不在
  `files` 白名单」而**不随包发布**，先例现成；③ `scripts/` → `docs/` 同为包根下一级，
  `../core/*` 的相对 import 不需要改，只需改 `verify.mjs` 注释与脚本内用法行的路径，
  **不必动 `files`**（也就不触发 `test/host.test.mjs` 对 `files` 数组的精确断言）。
- **不选「加 `files` 取反」**：虽然也能达到不发布的效果，但它改的是**发布面契约**
  （`files` 数组被测试逐字钉住），成本更高、收益相同。
- 本目标要求「只评估」且移动属文件路径变更（虽零产品行为），留给负责人裁决/另立目标；
  未实施。

### 验收与证据（本 attempt，含返工 U）
- four gates（包目录）：`client-build --check` / `locale-pack --check` / `prepare`
  （25 项通过）/ `docs/check-refs.mjs` **全部 exit 0**。
- 全量测试：**988 pass / 0 fail**（返工前 987；新增「+80 键」1 条），
  `node --test test/*.test.mjs` exit 0。
- `git diff --exit-code packages/dsh-prompt-setting/client.js` **exit 0**（产品字节零改动）；
  `git status --porcelain` 仅本次 4 个文件的预期改动（`.gitattributes` 已随上一轮提交入库）。
- **返工 U 的验收实测**：① `+80 键` ⇒ `--write` exit 0、`666 键/语言`、新键进段与产物，
  `client-build --check` / `locale-pack --check` / `prepare` 全绿（`CHUNK_STAMPS` 5 项不变 ⇒
  加词典键不牵动 chunk 清单；指纹随 `client.js` 重建而变，段↔产物仍逐字节一致）；
  ② `+1 键` ⇒ exit 0（用例保留）；③ 2 个**真实键**的诱饵 ⇒ `--check`/`--write` 均 exit 1、
  文件未写坏、stderr 不再出现「先跑 --write」；④ 既有 3 个 locale 用例语义不变；
  ⑤ U4 负向：注释掉 `file:line` 分支的 `declared.set` ⇒ `total=62`、恒等式仍成立、**exit 1**。
- 未验证 / 残余：① 真 Windows 未实测（模拟见项 1，已有 CRLF 工作区的迁移步骤已写入）；
  ② 项 4 未实施；③ 未覆盖引用计数是**上界且只是披露**（含行数估算/尺寸数字，不是护栏）；
  ④ 键判据是 `min` 分母 + `min ≥ 50` 而非严格相等：注释里若复制 **≥50 个真实键**仍可能
  被当成候选，而「完整词典逐字复制进注释 + 删真源」的目标已接受的极端情形仍未覆盖；
  ⑤ 既有约 54 处端点断言串偏弱，不在本次范围，未改。

## 162. g-080：`cwd` 变量弃用的向下兼容探测（2026-10-17，基线 `748845d`）

### 背景与事实
- 负责人：DSH `0.2.1-rc.1` 起 `cwd` 变量已弃用，插件需做向下兼容的探测。
- 真机核对（`0.2.1-rc.2`）：`dsh-agent-loop` 只注册 `provider`/`model`（`lib/index.js:1591-1592`），
  `dsh-system-prompt/README.md` 明确「custom persona 不得依赖 `{{cwd}}`」；shipped presets 只剩
  `{{model}}`（7 文件 × 1）。旧快照（`0.2.0-rc.2`）为 7 × 2 = 14 处、3 个注册变量。
- 插件里被这次弃用影响的两处：① 面板 `mineInterpolateNote` 仍宣传 `{{cwd}} → 工作目录`；
  ② 写入校验在未注册时报 400（本身正确，但错误消息读起来像拼错）。

### 实现（4 个落点，零新增 key / 零新增路由 / 行数中性）
- **探测源 = 运行时变量表，不是版本号**：`GET /prompt-setting/interpolate` 的 `variables`
  （`ensureVariables()` 缓存的一次真实 `assemble()` 键集）本就存在，页面在加载/`reload` 时读它，
  存进新 state `mineVariables`（13 段）；`null`（探针失败 / 旧 Host）不猜。
- **文案**（locale 现有 key `mineInterpolateNote`，仅改字符串内容）：由固定列举 `{{model}}/{{cwd}}/{{provider}}`
  改为 `{list}` 占位 + 一句 `{{cwd}}` 弃用说明；`fmt` 填充实际注册名。旧版 DSH 列表里仍有 `{{cwd}}`、
  旧语义不变，新版不列并点名 `0.2.1-rc.1` 与「字面量 / 保存被拒」两个后果。
- **写入/开启校验**（`core/interpolate.js` `describeInterpolateErrors`）：仅当被拒的是**未注册**的
  `cwd` 且表里没有它时，追加一句迁移提示；状态码、错误码、`Fix:` 尾句、零字节保证都不变。
- **行数中性**：`client.js` 保持 12382 行（13/15/10 段都在原位改动、删等量注释），
  `docs/refactor-plan.md` §1.3/§5.1 两张表与全部 `client.js:行` 引用零漂移；只有 `client.test.mjs`
  因新增用例整体 +14 行，`check-refs.mjs` 与 refactor-plan 里指向它的 8 处行号已同步。

### 验收与证据
- 全量测试：**990 pass / 0 fail**（基线 988；新增 `g-080 describeInterpolateErrors` 1 条、
  `g-080 client` 探测矩阵 1 条）。`test/client.test.mjs` 304/304。
- `node scripts/verify.mjs`：**6 步 / 0 失败**（check-refs / client-build / locale-pack / prepare /
  check-compat / 全量测试）。
- `client-build --check`：17 段逐字节一致，`CHUNK_STAMPS` 5 项与磁盘一致；`locale-pack --check`：
  586 键/语言不变（本目标未新增 key）。
- `docs/check-refs.mjs`：exit 0（`total=156 verified=132 rangeOnly=3 manual=21 unresolved=0`）。

### 残余 / 明确不做
- 不自动改写用户已存的 `{{cwd}}`：升级后它保持字面量（宽松展开），面板与失败消息说明原因；
  是否迁移由用户决定。
- 探测只覆盖当前 profile 的 global 变量表（与写面同一份），不猜 per-agent 注册；
  `variables: null` 时显示 `?`。
- 未在真机 `dsh web` 里做视觉复核（离线测试 + 现有门禁；文案位置/结构未变，仅内容与占位符替换）。


## 163. 版本号 `0.2.2` → `0.2.4`：跳版事实、同步点清单、盲点核对与 pack 复核（g-081，2026-10-18，基线 `d95e879` 隔离工作树 `g-081-att-01`）

### 一、为什么直接 0.2.2 → 0.2.4（0.2.3 从未发布）

`git show main:...` 与 CHANGELOG 双向核实：`main` 最新发布提交是 `1d2543a`「release: v0.2.2」（其父
`445ad6d` 是本包 0.2.2 升版提交），CHANGELOG 的版本段只有 `[0.2.2]` 及更早，**没有 `[0.2.3]` 段**。
v0.2.3 的计划条目（g-065…g-074）与 v0.2.4 的（g-075…g-080）一直并存在 `[Unreleased]` 里，因此本轮
直接 `0.2.2` → `0.2.4`，并把 **v0.2.3 + v0.2.4 的条目一起**定稿进 `[0.2.4]` 段；`0.2.3` 只作为
历史夹具值存在，不是发布过的版本。

### 二、发布范围核实（`git merge-base --is-ancestor`）

`main` 是 HEAD 祖先（`git merge-base main HEAD` = `445ad6d`），`main..HEAD` = **42** 个提交。逐目标代表
提交双向核实：**都是 HEAD 的祖先、都不是 `main` 的祖先**（命令：`git merge-base --is-ancestor <sha> HEAD`
与 `... <sha> main`）：

| 目标 | 代表提交 | HEAD 祖先 | main 祖先 |
| --- | --- | --- | --- |
| g-065 | `629afe8` | YES | NO |
| g-066 | `d4e470b` | YES | NO |
| g-068（调查，无独立提交；结论落 g-069） | — | — | — |
| g-069 | `8209399` | YES | NO |
| g-070 | `a9fa57a` | YES | NO |
| g-071 | `adf4881` | YES | NO |
| g-072 | `ba9542d` | YES | NO |
| g-073 | `5f3efff` | YES | NO |
| g-074 | `b791545` | YES | NO |
| g-075 | `d3db711` | YES | NO |
| g-076 | `0006cd6` | YES | NO |
| g-077 | `edbe034` | YES | NO |
| g-078 | `c7b3b52` | YES | NO |
| g-079 | `5a41c86` | YES | NO |
| g-080 | `d95e879` | YES | NO |

### 三、同步的「本包当前版本」（27 处 / 10 文件，全部改为 `0.2.4`；行号为改后行号）

| 文件:行 | 原值 | 说明 |
| --- | --- | --- |
| `package.json:3` | `"version": "0.2.2"` | 权威源① |
| `index.js:216` | `PLUGIN_VERSION = '0.2.2'` | 权威源②（`host.test.mjs` / `client.test.mjs` 双 lockstep 断言） |
| `README.md:13` / `README_zh.md:12` | 徽章 `version-0.2.2` | 两份根 README |
| `README.md:118` / `README_zh.md:94` | `this repository is 0.2.2` / 「本仓库为 0.2.2」 | 安装段（与 npm `latest` 双写） |
| `README.md:351` / `README_zh.md:289` | 文档表内同一表述 | 发布前如实区分 |
| 包内 `README.md:287` / `:292` | 同上（中 / 英） | |
| `CONTRACT.md:1690-1691` | §10 export 示例 `plugin.version` / `pluginVersion` | |
| `CONTRACT.md:4304` | §13.8 版本节点文案 `v0.2.2` | |
| `CONTRACT.md:4507` | §14 ping 示例 `version` | |
| `CONTRACT.md:5885` / `:5900` | §17 update-check 两个示例的 `current` | |
| `test/stage2.test.mjs:1292-1293` | `pluginVersion` / `plugin.version` 断言 | |
| `test/update.test.mjs:65` / `test/install.test.mjs:70` | `OLD_TARBALL_URL`（本包已是的那版） | |
| `test/update.test.mjs:151` / `test/install.test.mjs:766` | npm 文档里「本包当前版本」的条目键与 `version` | 上一版遗留的键 `0.1.5` 与 URL `0.2.2` 本已不一致，本轮一并对齐到 `0.2.4` |
| `test/update.test.mjs:989` | ping 的 `body.version` 断言 | |
| `test/route.test.mjs:603` | `hasUpdate` 注释「this package is …」 | |
| `test/install.test.mjs:62` | 夹具规则注释 `0.2.2 → 0.2.3` | 改为 `0.2.4 → 0.2.5` |

### 四、随本包版本移动的「更新目标」夹具（`0.2.3` → `0.2.5`，70 处 / 4 文件）

这些夹具必须**高于**本包版本（`test/install.test.mjs:59-63` 的注释写明理由），否则「有更新」翻成
「无更新」，route/install/update 的整片用例连锁塌掉。**不是机械 +1**：上一版夹具是 `0.2.3`，本包
版本升到 `0.2.4` 后 `0.2.3` 已低于它，语义上必须整体上移到 `0.2.5`（本包版本的下一 patch）。

| 文件 | 处数 | 说明 |
| --- | --- | --- |
| `test/install.test.mjs` | 30 | `ASSET_URL` / `TARBALL_URL` / `tag_name` 兜底、`npmDocument`、镜像与拒绝用例、`releaseUrl` 断言 |
| `test/update.test.mjs` | 18 | `TARBALL_URL`、`releaseResponse`、`npmResponse` 的 `dist-tags` / `versions` / `time`，及消费它们的断言与假文档 |
| `test/route.test.mjs` | 12 | `TARBALL_URL`、`updateTransport` 默认文档、`hasUpdate` 断言、假恶意 tarball 文档 |
| `CONTRACT.md` | 10 | §17 npm/GitHub 示例的 `latest` / `latestTag` / `tarball` / `releaseUrl`（`:5873-5879`、`:5901-5904`）与 §18 install 示例的 `version` / `tag` / `releaseUrl` / `releaseLink`（`:6521-6522`、`:6543-6544`） |

> 顺带校正上一版遗留的文档自相矛盾：§17 npm 示例原为 `current == latest == 0.2.2` 却写 `hasUpdate: true`。
> 本轮按语义改为 `current: 0.2.4` / `latest: 0.2.5`，示例终于自洽。这是纯文档修正，无产品逻辑改动。

### 五、README 的 npm `latest` 事实校正（实测，不凭记忆）

`npm view dsh-prompt-setting dist-tags --json --registry=https://registry.npmjs.org/` ⇒
`{"latest":"0.2.2"}`；`npm view dsh-prompt-setting versions --json` ⇒ `[…0.1.5, 0.2.0, 0.2.1, 0.2.2]`。
即 **v0.2.2 已真发布**，而三份 README 仍写着「npm 上的 `latest` 为 `0.1.5`」——本轮校正为 `0.2.2`，
并保留「本仓库为 `0.2.4`，发布后两者一致」的如实表述（不把未发布的 0.2.4 说成已发布）。
`CONTRACT.md:3811` / `:6308-6330` 的 `dist-tags.latest = 0.1.5` 是 **2026-10-08 的实测记录**（历史
事实，注明日期），本轮不改；新事实记在本节。

### 六、刻意不改的白名单（逐类理由）

1. **DSH 的版本**（不是本插件版本）：`package.json:54` 的 peer 范围 `<0.2.2-0`、`index.js:466` 的
   `DSH_PEER_RANGE_FALLBACK` 与 `:460` / `:467` 注释、`core/compat.js:35` 的 `@param` 示例、
   `test/host.test.mjs:164-168`（含**转义正则**）、`test/boot.test.mjs:329`–`:504` 的边界表、
   `scripts/check-compat.mjs:214`、三份 README 的前置条件与 DSH 徽章（`<0.2.2-0`）；
2. **历史段**：`CHANGELOG.md` 的 `[0.2.2]` 及更早、`NOTES.md` 全部历史叙述（含 §145、§162）；
3. **镜像实测记录**：`CONTRACT.md` 的 `dist-tags.latest` = `0.1.5` 各处（2026-10-08 测得，历史事实）；
4. **纯函数自洽举例**：`test/update.test.mjs:280` 的 `isNewerVersion('0.2.2', …)` 与 `:300-335` 的
   `registryTarball` 举例（传什么断言什么，与当前版本无关；`TARBALL_URL` 本身已随夹具上移）；
   `test/install.test.mjs:711` 的 `MIRROR_TARBALL`（`0.2.0`）；
5. **客户端渲染夹具**：`test/client.test.mjs:1219`、`:1482-1483` 的 `0.1.5`（`updateFixture` /
   `exportFixture` 的任意版本值，只驱动渲染，不断言包版本）；
6. **测试替身注入的 `currentVersion`**：`test/update.test.mjs` 的 `makeChecker` 默认 `'0.1.1'` 及显式
   `currentVersion: '0.1.5'` 各例（§127 先例，注入值不是本包版本）。

### 七、盲点核对（本项目升版踩过两次，本轮逐类查）

1. **转义正则形态**：按「字面反斜杠」查（`grep -rnF '0\.2\.4'`）除本节文档自身外 **0 处**；
   `grep -rnF '0\.2\.2'` 只命中 `test/host.test.mjs:168`（**DSH peer 范围**的转义正则，与本包版本
   无关）⇒ 本轮的「当前版本」断言没有转义正则形态，但仍按 §127/§134 跑全量兜底（990 全绿）。
2. **夹具语义（本轮真实盲点，方向同 §145）**：`0.2.3` 必须整体上移到 `0.2.5`，而不是机械 +1；
   逐处按「比本包版本高一档」核过。另发现上一版遗留的 `npmResponse` / `npmDocument` 旧版本条目
   （键 `0.1.5` 配 `0.2.2` 的 tarball URL）本就不自洽，本轮一并对齐到 `0.2.4`，避免「升版只改一半」。
3. **README 的发布事实**：升版容易只改徽章、忘了 npm `latest` 已随上一版发布而变化（见第五节）。
4. **`hasUpdate` 断言是连锁点**：`test/route.test.mjs:603`、`test/install.test.mjs:146`、`test/update.test.mjs:125`
   等夹具字面量与注释都随之上移；任何一处漏改都会在「有更新」一族用例上变红，不会静默。

### 八、门禁与 pack 复核（逐条实跑）

- `node --test test/*.test.mjs`：**990 pass / 0 fail / skipped 0 / exit 0**（66.3s）；
- `node scripts/prepare.mjs`：**25 项 OK / exit 0**（`CHUNK-STAMPS` 5 个 chunk 一致；`CLIENT-SRC` 17 段
  逐字节一致；`LOCALE-SYNC` 586 键/语言一致）；
- `node scripts/client-chunks.mjs`：**5 file(s) match / exit 0**；
- `node scripts/verify.mjs`：**6 步 / 0 失败 / exit 0**（check-refs → client-build --check →
  locale-pack --check → prepare → check-compat → test，test 69507ms）；
- `npm pack --cache /tmp/ps-pack-cache-024 --pack-destination /tmp/ps-pack-out-024`：**57 文件 /
  exit 0**（包字节随本文件内容变化，故此处不记 shasum；终值见该目标的结果文件）。

**包内复核**：`package.json.version` = `0.2.4`；`test/` 命中 **0**；`.dsh-graph/` 命中 **0**；
包清单与 `files` 白名单**双向逐项相等**（磁盘白名单内 57 个文件全部入包，包内 57 项全部落在白名单，
无 `.npmignore`）。**与上版 33 文件的差异：+24** —— `src/` 18（17 段 + `src/README.md`，g-075/g-077）、
`locale/` 2（g-066）、`scripts/` 3（`client-build.mjs`、`locale-pack.mjs`、`verify.mjs`）、
`core/workspace-root.js` 1（g-074）；没有任何旧文件从包里消失。

### 九、负向对照（判据 8）

把 `index.js:216` 的 `PLUGIN_VERSION` 回退成 `'0.2.2'`（其余不动），跑
`node --test test/host.test.mjs test/stage2.test.mjs test/client.test.mjs` ⇒ **实测 379 中 6 红 / exit 1**：
`manifest: version constant stays in lockstep with package.json`、`client: the shipped version cannot drift…`、
`client: the english render sweep…`、`client: the english sweep really walked every required branch marker`、
`host: GET /prompt-setting/ping answers 200 JSON`、`stage2: export is a FULL backup…`。随后还原为 `'0.2.4'`，
同一命令 **379 pass / 0 fail / exit 0**。

### 十、未验证项

- `npm publish` / `git tag` / `git push` / 合入 `main` / 分支收口：**人工 gate，本轮未做**（合入由主管
  复核后执行）；因此 npm 上的 `latest` 仍是 `0.2.2`，README 的双写表述正为此；
- 徽章的 shields.io 在线渲染未目视（离线），只核对了源文本；
- `CONTRACT.md` 的镜像测速表未重测（保留 2026-10-08 记录），新测得的 `latest` 事实记在第五节。

## 164. g-082：「我的预设」标签功能 —— 标签集合、筛选、级联删除与 594 键预算（2026-10-21，基线 `7d4f4e2`，隔离工作树 `g-082-att-01`）

### 一、做了什么

「我的预设」从「名称 / 动作 / 文本」扩成「+ 0..N 个标签」，标签是**预设库自己的独立集合**，
不是预设上的自由文本。数据模型、三条写路由、设置页 UI、导入导出与两份词典一起改：

- **`core/presets.js`**：`PRESETS_VERSION` 1 → 2。文档顶层新增 `tags: [{id, name, createdAt,
  updatedAt}]`，每个 preset 新增 `tagIds: string[]`（去重、保序、只允许现存标签）。
  `normalizePresets` 接受 version 1/2 并统一输出 v2（旧文件读出 `tags: []`、每个 preset
  `tagIds: []`）；`validatePresetsDocument` 对 tags/tagIds 严格（未知键、重复 id/名、悬空
  tagId、超限一律拒绝，无 `tags` 的旧文档仍然接受）。新增纯函数
  `validateTagInput` / `upsertTag` / `removeTag` / `tagById` / `publicTags` /
  `presetsWithTag` / `validateTagId`，以及 `validatePresetInput(body, tags)` 的
  tagIds 校验。`removeTag` 在同一次返回里把 id 从**所有** preset 的 `tagIds` 剥掉，
  「删除后不存在悬空 tagId」由这一次纯函数保证。
- **`index.js`**：`GET /presets` 增加 `tags[]` 与每个 preset 的 `tagIds[]`；`PUT /presets`
  接受可选 `tagIds`（未知 id `400 unknown-tag`、去重、上限 20）；新增
  `PUT /prompt-setting/presets/tags`（无 id 新建并铸造，id 不存在 `404 tag-not-found`）与
  `DELETE /prompt-setting/presets/tags?id=`（原子删除并级联）。三条路由的失败路径都在
  第一次写盘之前，`presets.json` 字节不变；删除标签不碰任何工作区层、不写历史。
- **客户端**：`client.presets.js` 新增标签筛选条（「全部」+ 各标签 chip，单选，点已选取消）、
  行内标签 chip、预设编辑器的多选标签 picker，以及标签管理对话框（新增 / 改名 / 删除；
  删除走页面统一的二次确认，正文说明「{count} 个预设会去掉这个标签」）。状态与动作按
  既有分层放在 `src/13-page-a.js`（4 个 state）、`src/14-page-b.js`（两个写 handler）、
  `src/15-page-c.js`（actions / model / 确认分支）与 `src/09-chrome-b.js`（`tag-delete`
  确认分支）。标签管理器的报错留在它自己的 `data-role="tag-dialog-error"` 行上，不关框。
- **locale / 导出导入**：`locale/zh.json` / `en.json` 新增 8 个 main 键（见第三节），
  `--write` 重生成 594 键/语言的生成段；`GET /export` 的 `presets` 文档与 `POST /import`
  自然携带 `tags`/`tagIds`，旧备份（无 tags）导入得到空标签集（有专门用例）。
- **文档**：CONTRACT §1 路由表 + §20（20.1 数据模型、20.3 写面、新增 20.3.1/20.3.2、
  20.7 错误码、20.8 不做、20.9 客户端 marker、Revision 56 注），NOTES 本节，
  package `README.md` 与根 `README.md` / `README_zh.md` 的中英说明。

### 二、为什么这样做（被否方案）

- **标签是文档字段，不是第二份文件**：它和 preset 同生命周期（删除标签必须级联到 preset，
  跨文件无法原子），放进 `presets.json` 才让「一次写 = 一个 atomic rename」成立；也因此
  不需要给 `overrides.json` 或历史记录加任何字段。
- **读面宽容 / 导入面严格**：沿用 g-074 已立的规矩。手改文件里一条坏 tag 不能拖垮整个库；
  但导入是整份替换，必须拒绝而不是静默删除用户不认识的条目——两条路径由
  `normalizePresets` / `validatePresetsDocument` 分开承担。
- **删除标签只级联 tagIds，不级联工作区层**：标签是分类元数据；`apply` 写进层的文本是
  用户要的内容，删除分类不该改写 prompt。这条写进了 CONTRACT §20.3.2 与 20.8。
- **被否：给标签加颜色/分组/排序**。需求明确不做；实现里也刻意没有为它们留字段，避免
  「先占位后补实现」的半成品状态。
- **被否：把 UI 状态塞进 chunk 本地 `useState`**。chunk 只拿 `t/m/a`，写后需要主 bundle 的
  `reload` 才能重读；本地状态会让「写后重读」分叉成两份数据。实现沿用现有
  「state 在 13/14/15、渲染在 chunk」的分层。

### 三、locale 的 594 键预算（本轮最硬的约束）

`src/02-locale.js` 是**一段**生成物，两个语言块共 2×键数 + 11 行；§5.1 的「每段 ≤ 1200 行」
是机器门禁（测试 + check-refs 双重）。基线 586 键 = 1183 行，只剩 **8 个键**的余量；
本轮完整标签 UI 原本需要 24 个 main 键 + 10 个 error 键 = 34 个，直接加会到 1251 行并
撞红预算。

处理方式（不降门禁、不拆生成段）：

1. **复用既有词**：`fAll`（全部）、`presetEdit` / `presetDelete` / `presetDialogClose` /
   `presetNameLabel` / `presetFailed` / `confirmNo` 直接用于标签 UI；
2. **只加 8 个必需的 main 键**：`presetTagManager`、`presetTagNone`、`presetTagSave`、
   `presetTagPickerHint`、`presetFilteredEmpty`、`presetTagDeleteConfirmTitle`、
   `presetTagDeleteConfirmBody`、`presetTagDeletedNotice`；
3. **不新增 error 键**：新标签错误码走 `errorText` 的既有兜底（页面的 preset 错误码本来
   也没有 `error.*` 条目），横幅仍显示原始 code；
4. 结果：**594 键/语言 = 1199 行**，恰好落在预算内；locale 测试的 586/535/51 计数同步为
   594/543/51，placeholder 对称与 `--check` 全绿。

### 四、客户端坐标迁移（12382 → 12593）与一个工具缺口

本轮新增 state/handlers/actions 与 locale 键后，`client.js` 的真源行数从 **12382 → 12593**
（chunk 之外的主入口；chunk 自身 5 个文件的摘要随 `client.presets.js` 更新）。为守住
「每段 ≤ 1200」，`13/14/15` 三段在**连续区间内部**重切（只换切点、不搬代码）：

| 段 | 旧 | 新 |
|---|---|---|
| `02-locale.js` | 903–2085 / 1183 | 906–2104 / 1199 |
| `09-chrome-b.js` | 5998–6786 / 789 | 6017–6811 / 795 |
| `13-page-a.js` | 9027–10226 / 1200 | 9052–10228 / 1177 |
| `14-page-b.js` | 10227–11424 / 1198 | 10229–11411 / 1183 |
| `15-page-c.js` | 11425–12026 / 602 | 11412–12237 / 826 |
| `16-boot.js` | 12027–12382 / 356 | 12238–12593 / 356 |

随之更新了 §1.3/§5.1 两张表、`docs/refactor-plan.md` 的 58 处 `client.js:行` 引用、
`docs/check-refs.mjs` 的 65 条 `client.js` 期望与 12593 常量、`test/client-source.test.mjs`
的 `SEGMENTS`/总数/最大段断言，以及 `docs/architecture-map.md` 的段表与入口行号。行号迁移
全部由基线 `HEAD` 与当前文件的 diff 映射生成（区分 `client.js` 的**段真源坐标**与含 9 行
生成物头注的 artifact 坐标），再用 `check-refs` 复算校验——不是手抄。

**工具缺口（顺手修掉）**：`scripts/client-chunks.mjs --write` 在 g-075 阶段 2 之后仍只写
`client.js`，而 `CHUNK_STAMPS` 的真源其实在 `src/11-chunks.js` 段里。改了 chunk 后只跑它，
`client.js` 与段真源会分裂，`client-source` 的「src 渲染 == 产物」字节等式随即变红。
现在 `--write` 同时更新承载该块的段与 `client.js`；`--check` 也把两处一起判（缺一处即红）。
这是本轮唯一改到的既有脚本，改动在 `main()` 及其新增的 `stampSegmentPath()` 里。

### 五、证据

- `node --test`：**1011 pass / 0 fail / skipped 0 / exit 0**（基线 990，本轮 +21；其中
  `presets` 42、`transfer` 27、`locale` 15、`client` 308、`client-source` 15）。
- 负向用例（「失败 = 字节不变」不是一句口号）：`PUT /presets/tags` 的空名/超长/控制字符/
  重名/未知 id/坏 id/坏 JSON 七类拒绝全部比对 `sha256(presets.json)`；`PUT /presets` 的
  `unknown-tag`/`invalid-tag-ids`/`too-many-preset-tags` 同样零写入；`DELETE
  /presets/tags` 的未知 id 404 前后文件字节一致；删除后磁盘上 `tags` 与每个 preset 的
  `tagIds` 都同步（`readPresets` 复核），不存在悬空引用。导入面用 7 组非法文档断言
  `validatePresetsDocument` 抛稳定 code（dangling tag、重复 id、重复名、未知键……）。
- `node docs/check-refs.mjs`：**total=170 | verified=108 | rangeOnly=41 | manual=21 |
  unresolved=0 | 其它失败=0**；§1.3 24 行 / §5.1 17 行合计 **12593**、最大段 **1199**。
- `node scripts/client-build.mjs --check`：**0 退出**（17 段逐字节一致）。
- `node scripts/locale-pack.mjs --check`：**0 退出**（594 键/语言）。
- `node scripts/client-chunks.mjs --check`：**5 file(s) match**。
- `npm run prepare`：**25 项 OK**（`CLIENT-SRC` 17 段一致、`LOCALE-SYNC` 594 键、`CHUNK-STAMPS`
  5 chunk 一致）。
- `npm run verify`：**6 步 / 0 失败**（check-refs、client-build、locale-pack、prepare、
  check-compat、test；test 64793ms）。
- **负向对照（改坏就会红）**：把 `core/presets.js` 的 `removeTag` 改成「只删 tags、
  不清 preset.tagIds」后，在一次性包副本里跑 `node --test test/presets.test.mjs` ⇒
  **43 中 2 红**（`removeTag cascades…` 与 `DELETE /presets/tags?id= cascades…`），
  其余 41 条仍绿；副本已删除，工作树未受影响。这条对照证明级联用例不是「怎么改都过」。

### 六、未做 / 已知限制

- 标签无颜色、无分组、无拖拽排序、无层级；无「标签级默认文本」；标签是安装全局，不按工作区
  作用域（CONTRACT §20.8 已声明）。
- 标签 UI 每改一次都重读整份 `GET /presets`（与预设写一致），没有增量接口；50 个标签 /
  每条 20 个的上限是常量，未做成可配置。
- `client.js` 与段坐标随本轮 +211 行；后续功能若继续增长 locale 键，594 键又只剩 8 键余量，
  下一个标签/文案批次必须先复用或另立「生成段拆分」目标（本轮已证明 1200 行预算仍被守住）。
- 真机目视未做：本轮的 UI 证据是离线渲染树（308 条 client 用例）与 marker/文案断言；没有
  `dsh web` 的截图核验。合并与发布是人工 gate，本轮未做。

## 165. g-083：DSH peer 范围缩小到 `>=0.2.1-0` —— 单一 comparator、无上界（2026-10-21，基线 `a152781`，隔离工作树 `g-083-att-01`）

### 一、做了什么

- **`package.json`**：`peerDependencies['@deepseek-ai/dsh']` 由
  `>=0.1.7-rc.2 <0.2.0 || >=0.2.0-0 <0.2.1-0 || >=0.2.1-0 <0.2.2-0` 改为单一 `>=0.2.1-0`；
  旧的三条分支与 `<0.2.2-0` 上界一并删除。`peerDependenciesMeta.optional = true` 不变。
- **`index.js`**：`DSH_PEER_RANGE_FALLBACK` 同步为 `>=0.2.1-0`，其上注释重写为「单 comparator、
  无上界、`-0` 是 0.2.1 元组最小预发布」；「fallback 必须等于 manifest」仍由
  `test/boot.test.mjs` 断言，二者不可漂移。**运行逻辑零改动**（除常量值与注释）。
- **`core/compat.js`**：模块注释与 `satisfiesRange` 的 `@param range` 示例同步到新形状；
  「每个 0.2.x minor 一条 `||` 分支、上界 `<0.2.2-0`」的旧叙述删除。**解析器实现零改动**。
- **`test/boot.test.mjs`**：范围行为表按新语义重写——in：`0.2.1-0` / `0.2.1-alpha.2` /
  `0.2.1-1` / `0.2.1` / `0.2.2-0` / `0.2.2` / `0.3.0` / `1.0.0`；out：`0.1.7-rc.2` / `0.1.7` /
  `0.1.8` / `0.2.0-0` / `0.2.0-alpha` / `0.2.0-rc.2` / `0.2.0`。形状断言从「两个 bridge +
  三个 `<` 上界」改为「恰好一个 comparator `>=0.2.1-0`、无 `<`、无 `||`」。其余把旧样例当
  in/out 的用例（boot 提示样例、探测夹具、`mountFailureMessage` 版本、自检脚本输出断言）
  改用 `0.2.1-0`（in）/ `0.2.0-0`（out）。
- **`test/host.test.mjs`**：manifest 契约的正则改为 `/^>=0\.2\.1-0$/`，注释同步。
- **`scripts/check-compat.mjs`**：超范围示例版本从 `0.2.2-0` 改 `0.2.0-0`，文案从
  「0.1.7-rc.2 / 0.2.0 / 0.2.1 上轮不到它」改为「0.2.0 及更早（含整条 0.1.x 线）」。
- **文档**：包 `README.md`、根 `README.md` / `README_zh.md` 的前置条件段落改为
  「`>= 0.2.1-0`：0.2.1 的全部预发布 + 正式版 + 其后每个版本；0.1.x / 0.2.0 线不再支持，无上界」，
  根两份的 DSH 徽章从 `%3E%3D0.1.7--rc.2%20%3C0.2.2--0` 改为 `%3E%3D0.2.1--0`；
  `src/01-shared-head.js` 中「peer range starts at 0.1.7-rc.2」的注释改为 `0.2.1-0`，并用
  `client-build --write` 重建 `client.js`（17 段逐字节一致）。`CONTRACT.md` 通篇没有支持范围
  声明（唯一命中是无关的错误码表），不改。
- **引用坐标**：`index.js` 的注释净减 11 行、`test/host.test.mjs` 与包内 `README.md` 各净减 1 行，
  `docs/check-refs.mjs` 与 `docs/refactor-plan.md` 中的行号引用按 diff 映射同步（不是手抄）。

### 二、为什么这样做（被否方案与理由）

- **保留 `<0.2.2-0` 上界、只删 0.1.x / 0.2.0 分支**：被否。需求是「0.2.1 及以上」，留着上界
  意味着 `0.2.2` 落地时要再改一次；§124 已证明上界漏改的代价是平台整包跳过。
- **写成 `>=0.2.1`（不带 `-0`）**：被否。strict `node-semver` 下它排除 0.2.1 的全部预发布
  （`0.2.1-alpha.x < 0.2.1`），而平台 boot gate 用的正是 strict 语义；`-0` 是 0.2.1 元组的
  最小预发布，既覆盖整条 0.2.1 线，又不放进 0.2.0 线。
- **再加 `||` 兼容桥**：被否。新范围没有上界，也没有需要 per-minor 白名单的更高元组；加分支
  只会重新制造「每个 minor 一次决定」的维护面。`0.2.2-0` / `0.2.2` / `0.3.0` / `1.0.0` 已由
  行为断言固定为 in。
- **改 `CHANGELOG.md` 历史条目**：不做。历史是既成事实；本轮的发布条目由 v0.2.5 发布目标统一写。

### 三、证据

- `node --test`：**1011 pass / 0 fail / skipped 0 / exit 0**（基线 1011，chore 改动，数量不变）。
- `npm run prepare`：**25 项 OK**（`CLIENT-SRC` 17 段逐字节一致、`LOCALE-SYNC` 594 键、
  `CHUNK-STAMPS` 5 chunk 一致）。
- `node docs/check-refs.mjs`：**total=170 | verified=103 | rangeOnly=46 | manual=21 |
  unresolved=0 | 其它失败=0**（`index.js` 引用按 -11 偏移同步后全部命中）。
- `npm run verify`：**6 步 / 0 失败**（check-refs → client-build --check → locale-pack --check →
  prepare → check-compat → test）。
- **负向对照（改坏就会红，在一次性包副本里实跑，副本已删除）**：①把 `DSH_PEER_RANGE_FALLBACK`
  改回旧的 `<0.2.2-0` 范围（manifest 不动）⇒ `test/boot.test.mjs` **1 红**（fallback/manifest
  相等断言）；②把 manifest 与 fallback 一起改成 `>0.2.1-0`（少一个 `=`）⇒ **3 红**
  （`0.2.1-0` / `0.2.1-alpha.2` 两条入界断言 + 形状断言）——范围行为与形状是独立断言，
  不靠同一条兜底。

### 四、未做 / 已知限制

- 本次是**缩小支持范围**，对仍装 0.1.7 / 0.2.0 的用户是破坏性变更；包内没有「升级 DSH」的
  运行时引导（平台 boot gate 会先跳过整个 bundle，本插件根本不会被 import）。是否在 README
  增加迁移提示由发布目标决定。
- `CHANGELOG.md` 未改（见第二节）；`CONTRACT.md` 无范围表述可改。
- 真机未验证：没有在 0.2.1-0 / 0.2.2 真机上安装；证据是单元断言与只读自检脚本的输出。
  合并与发布是人工 gate。

## 166. g-084：「我的 Prompt」就地状态摘要（装配结论 + 覆盖计数）与清理入口文案澄清（Revision 57，2026-10-23，基线 `96a236b`，隔离工作树 `g-084-att-01`）

### 一、做了什么

- **只读摘要**：`renderMinePanel` 在 `data-region="mine-target"` 之后插入
  `data-region="mine-status"`，两行：①最近关键节点的 `assemblyVerdictOf` +
  `deliveryVerdictOf`（沿用既有函数与既有文案键，不复制第二套结论）；②
  `mineStatusCoverage`「本层覆盖 {total} 条 · {ineffective} 条未生效」。摘要内
  **没有** `data-action="assembly-toggle"`，也不渲染 `data-region="overrides"`，
  不展开任何逐条原因。
- **独立作用域与缓存**：`13-page-a.js` 新增 `mineAssembly` 槽与
  `mineAssemblyReadRef`，tab-gated on `mine`，scope 是页面 `sessionArg`；与
  「高级」的 `assembly` / `assemblyReadRef`（`advancedScopeArg`）**完全分开**。
  全局范围（`sessionArg === null`）**不发请求**：宿主按 session id 记记录，没有
  「无会话」记录可借，摘要显示 `sessionGlobal`。
- **「详情」联动**：新增 `a.openMineStatusDetail`。有页面范围时把
  `advancedScope` 钉到该 session 再切 tab；全局范围不动「高级」的现有默认
  （跟随当前会话）。请求因此与「我的 Prompt」同 session。
- **覆盖计数**：`mineCoverageOf(layer, ovs, effective.sections)` 读页面作用域
  的两份数据；`applied !== true` 或合并时被另一层顶掉（`overrideLayer` 不同）计为
  「未生效」；保留段按 `applied` 单判（跨层 stack 时它才是诚实事实）。
- **清理入口只改文案**：`mineResetTitle/Body` 写明只删本层「我的 Prompt」段并保留
  本层其他覆盖；`resetLayerBody` 写明整层清空**包括**「我的 Prompt」、并与
  「清除全部覆盖」对照；`resetLegacyBody` 补上「与整层重置不同」。`reset=true` /
  `legacy=true` 路由、按钮结构、确认流程一律未动。
- **预算与结构**：locale 新增 3 键（597/语言），生成段已到 1200 行硬上限，因此把
  ¶`src/02-locale.js` 原有的 5 行 `#region` 头注压缩为 1 行说明（事实保留在
  CONTRACT §22.1）。`10-toaster-mine` 增至 1148 行；`13/14/15` 三段按**只重切、
  不移动**原则重新分配（1190 / 1198 / 883），重切本身不改字节，本轮新增的功能字节另计；
  `SEGMENTS` 与 §5.1/§1.3 表同步到 12839 行。
- **文档**：CONTRACT §12.1 / §12.2 / §13.1 / §13.4 / §13.7（新增 Revision 57 段）/
  §13.10（表格行 + 不变式）/ §21.5 / §22 同步；README 中文版与英文版（根目录与包内
  双语 README）更新；本小节新增。

### 二、验证

- `node --test test/*.test.mjs`：**1022 pass / 0 fail**（g-084 共 11 条测试函数（R1–R3）
  + 1 条 EN sweep case；既有两条 g-065/g-073 读取计数断言按新行为收紧：
  mine 的摘要读取被显式计入，而「高级」仍然 one-read-per-open）。
- `node scripts/prepare.mjs` / `locale-pack.mjs --check` / `client-chunks.mjs`：全绿；
  locale 597 键；`CHUNK_STAMPS` 不变（未改 chunk）。
- `node docs/check-refs.mjs`：见交付报文（重切后按锚文本重定位并如实更新）。
- **负向对照（改坏就会红）**：①把 `mine-status` 里的 `data-action` 改成
  `assembly-toggle` ⇒ criterion-1 用例红；②把 `openMineStatusDetail` 的
  `setAdvancedScope(sessionArg)` 删掉 ⇒ 详情联动用例红（advanced scope 停在 a3）；
  ③全局分支加回请求 ⇒「global reads no other session」用例红。三处均在副本中实跑并还原。
- **已知残余**：旧 Host 若 `snapshot.effective.sections` 缺失，摘要覆盖行会把该层每条覆盖都计为「未生效」（fail-open、不报错、不猜测）；「高级」chunk 的列表选中态仍按 `option.value` 匹配，被「详情」pin 到成员会话（如 a2 / loose）时列表可能不高亮，但作用域值、读取与摘要名称正确（本轮按评审要求不改 chunk）。
- 未验证：真实设置面板中的几何 / 观感（摘要两行高度是否稳定在约 44px、窄容器换行）
  留负责人目视；本次没有跑真机。

## 167. g-085：DSH peer 范围加回上界 `>=0.2.1-0 <0.3.0-0`（2026-10-23，基线 `93fc82a`，隔离工作树 `g-085-att-01`）

### 一、决策

- **背景**：§165 把范围改成单一 `>=0.2.1-0`、**无上界**，理由是「每个 minor 重新协商上界」的维护成本。
  负责人 2026-10-23 指出这留了一个洞：0.3.0 是下一个 minor，按 semver 0.x 可能含破坏性变更；无上界时
  平台 boot gate 会认为范围满足而把**整包**加载进未验证宿主 —— 闸门在 import 之前，插件自己的自检没有机会跑。
- **新范围**：`>=0.2.1-0 <0.3.0-0`。下界语义不变（`0.2.1` 全部预发布 + 正式版；`0.1.x` / `0.2.0` 线仍排除）。
  上界取 `<0.3.0-0` = `0.3.0` 元组的**最小 prerelease** ⇒ 放行整条 `0.2.x`（`0.2.2`、`0.2.9` …），排除 `0.3.0`
  的全部预发布与正式版。两个 comparator 用空格 AND，无 `||`。
- **依据**：semver 0.x 里 minor 递增可能含破坏性变更、patch 不应；所以上界卡在下一个 minor 的预发布起点。
- **代价（如实记录）**：DSH 发下一个 minor（0.3.0）时，本包必须重新验证并显式放宽上界。这是「声明测试过的
  范围」的诚实成本，不是维护事故 —— 与 §165 追求的「省维护」相比，本轮选择「宁可多一次声明，不自动放行」。

### 被否方案

| 方案 | 否决理由 |
|---|---|
| 维持无上界（§165） | 0.3.0 被 boot gate 判为满足范围而整包加载，插件在未验证宿主上无自检机会；不安全 |
| `<0.2.2-0`（§124 形态的最后一支） | 把 `0.2.2` / `0.2.9` 等 patch 全挡掉；patch 按 semver 本应兼容，范围过紧 |
| 继续 `\|\|` 多分支 | 上界仍是移动边、每个 minor 加一支；解析器已支持空格 AND，一个区间就够 |

### 二、同步点

| 文件 | 改动 |
|---|---|
| `package.json` | peer `>=0.2.1-0` → `>=0.2.1-0 <0.3.0-0`；`peerDependenciesMeta.optional` 不变 |
| `index.js` | `DSH_PEER_RANGE_FALLBACK` 同步；注释重写：删「单 comparator / 无上界」，说明上界为何是 `<0.3.0-0`、0.3 线需重新声明（「fallback == manifest」断言保留） |
| `core/compat.js` | 模块注释与 `satisfiesRange` 的 `@param range` 示例同步；`satisfiesRange` / `compareSemver` 实现**零改动** |
| `test/boot.test.mjs` | 行为表按新范围重写（in 7 条 / out 12 条）；形状断言改为恰两个 comparator `['>=0.2.1-0', '<0.3.0-0']`；真实探针夹具补 `0.3.0-0` 上界外用例 |
| `test/host.test.mjs` | manifest 契约正则 `^>=0\.2\.1-0 <0\.3\.0-0$` |
| `scripts/check-compat.mjs` | 超范围示例保留 `0.2.0-0`（下界外）并新增 `0.3.0-0`（上界外）+ 文案说明「0.3.0 及以后上界外」 |
| 四份 README（根 / 包内 × 中英） | 前置条件写成精确区间语义；两个徽章同步为 `DSH->=0.2.1-0 <0.3.0-0` |
| `docs/refactor-plan.md` / `docs/check-refs.mjs` | `index.js` 注释净增 8 行、包 README 净增 2 行，按实际内容重定位引用坐标（不弱化断言语义） |
| `src/01-shared-head.js` / `client.js` | 段注释只写「peer range starts at `0.2.1-0`」（下界未变，仍为真），未改；`client.js` 无需重建 |

### 三、验证

- `node --test test/*.test.mjs`：**1022 pass / 0 fail**（26 个测试函数，新增断言并入既有用例）。
- `node scripts/prepare.mjs`：**OK（25 项通过）**。
- `node docs/check-refs.mjs`：可自动判定部分全部成立，`unresolved=0`。
- `node scripts/verify.mjs`：**6 步 0 失败**。
- **负向对照（改坏就会红，均在副本实跑并还原）**：①只把 `DSH_PEER_RANGE_FALLBACK` 改回 `>=0.2.1-0`
  ⇒ boot 1 红（`fallback == manifest` 断言）；②把 manifest 与 fallback 一起放宽到 `<0.4.0-0` ⇒ boot 2 红
  （范围行为表在 `0.3.0-0` 处失败 + 形状断言）。
- **未验证（UNVERIFIED）**：真机安装（`0.2.1-0` / `0.2.2` / `0.3.0`）未跑；证据是单元断言、只读自检脚本
  输出与门禁，不是宿主实装。


## 168. g-086：会话输入框上方的装配状态栏（`conversation.input.dock`，五分区只读 + 设置入口降级）（2026-10-24，基线 `756a659`，隔离工作树 `g-086-att-01`）

### 一、做了什么

在宿主 `conversation.input.dock`（`kind: 'list'`, `scope: 'session'`, owner `InputZone`）追加一条常驻只读状态栏，
五个 `data-region` 分区：装配段数（`/snapshot`）、用户级层、工作区级层（两者口径 = 页面 `mineCoverageOf`）、
装配状态摘要（`/assembly-status` 的装配层 + 送达层两句，无记录显示「尚无关键节点观察」）、插件设置快捷入口。

- **只读**：只有三个 `GET`（`?session=`），刷新按钮只重读；不写配置、不触发装配。
- **无会话零请求**：`composerBarRequestUrls('')` 返回 `null`，effect 直接短路——组件在宿主侧本来就不会被渲染
  （`zone` 仅在 `session` 存在时传给 `renderSlot`），但兜底路径本身是可断言的事实（用例钉住 `router.calls.length === 0`）。
- **口径同源**：段数 = `effective.sections.length`（与「提示词总览」的 `sectionsShown` 同一个数）；两层 = `mineCoverageOf`；
  摘要 = `assemblyVerdictOf` / `deliveryVerdictOf`。三处都是页面已有的函数，状态栏不重新推导任何口径。
- **色相**：五分区五色（business / success / warning / brand / info），色相只承载左侧色条与小标签，值文本走语义色
  （`normal` / `warn` / `error` / `unknown` ⇒ `labelPrimary` / `stateWarn` / `stateError` / `labelTertiary`），
  所以亮暗主题下不会出现「浅色字压浅色底」；`data-tone` 供机器断言。
- **设置入口（R1 修正）**：宿主确实没有「按命令 id 直接派发」的入口，但 **`ShortcutRegistry.invoke(id, context)`
  是公开 API**（`registry.d.ts`：「Invoke a native menu selection independently of its optional key binding」）。
  `ui-settings-general` 用 `modals: ["settings"]` 注册命令 `settings.open`，其 `resolve({modal})` 在
  `modal !== "settings"` 时走 `shellInstance.actions.open()`；`invoke` 的前置校验是
  `context.modal !== null && !command.modals.includes(context.modal)`，所以 **传 `modal: null` 会直接执行打开动作**。
  读取方式是 `ctx.get('shortcuts')`（可选读取，**不**写进 descriptor 的 `inject`——shortcuts 服务缺失时插件仍须 apply；
  与 `locale` 同一纪律），失败返回 `false`。
  点击顺序：① entry props 自带的 `openSettings`/`openSettingsPanel`（未来宿主直给）→ ② 打开链
  → ③ 两者都不可用才显示 `data-region="bar-settings-hint"` 的降级提示。

- **R2 修正（真机发现：入口恒降级）**：R1 的 `invoke` 结论**只对了一半** —— `invoke` 属于私有的
  `ShortcutRegistry`，而**公开的** `Shortcuts` 接口（`ShortcutsService`）没有它（只有 register/registerFixed/
  observeFixedInput/describeBinding/edit/recording/closeWindow）。所以 `typeof shortcuts.invoke === 'function'`
  在真实宿主上恒为 false。现在改走**公开的 `catalog`**：`catalog.getSnapshot()` 找 `settings.open` 的
  `NormalizedBinding {code, modifiers}` → 构造真实 `KeyboardEvent('keydown', {code, ctrl/alt/shift/meta, bubbles,
  cancelable, composed})` → `window.dispatchEvent(...)`。宿主 `installKeyboard` 只读 `event.code` 与四个修饰键布尔，
  **不校验 `isTrusted`**，无模态时 `resolve({modal:null})` 走 `actions.open()` —— 这就是「替用户按快捷键」。
  兜底链：catalog 无条目 / `binding === null` / `KeyboardEvent` 不可用 → `shortcuts.registry?.invoke?.('settings.open',
  {region:'page', modal:null, target:null})`（运行时可用、类型面 private，注释写明依据与风险）→ 再不行才显示降级句。
  另：**点击后 800ms 内仍无面板也要显示降级提示**（否则点击看起来毫无反应）；面板出现则收起提示并尽力点 nav。
- **R3（真机：右栏打开后折行）**：状态栏改为**永不折行**（内层 `flexWrap: 'nowrap'`），窄宽时收缩而不是换行：
  每个分区 `flex: 0 1 auto; minWidth: 0`，值 span `flex: 0 1 auto; minWidth: 0; maxWidth: none` +
  `overflow: hidden; textOverflow: ellipsis`（全文在 `title`）；`bar-settings` 是唯一 `flex: 0 0 auto` +
  `marginLeft: auto` 的单元，永远贴在行尾且不被压缩。固定占宽也缩短：gap 14→10、设置按钮 padding 8→6、
  刷新按钮改成图标 `↻`（可访问名仍是 `refresh` 的本地化文案，不占横向空间）。
  窄宽还用**紧凑态**再省一档：根节点用 `ResizeObserver` 量自身宽度（`props.barWidth` 可注入，供用例），
  `< 640px` 时隐藏四个 label、只留色条+值（`composerBarDensityOf`），`>= 640px` 保持完整。
  层值与 label 也一并瘦身（bar 专用键）：`barUserLabel`（用户）/ `barWorkspaceLabel`（工作区）/
  `barCoverageShort`（`覆盖 1 · 未生效 0`，完整句仍进 `title`）；设置页的 `ovUser`/`ovWorkspace`/`mineStatusCoverage`
  一字未动。
- **02-locale 仍守 1200 行**：R3 新增 3 键，等量删除 3 个零引用死键（`assemblyWaitingDelivery` / `nextTurn` /
  `importBadJson`）。其中后两个是 §164 记录里「基线死键、未动」的两个 —— 本轮为腾行数删除，记录在此，
  键数仍守恒 597。
- **R4（纯视觉重做）**：整条改成**胶囊仪表条** —— 内层 `borderRadius: 999`、`minHeight: 30`、`gap: 12`、
  卡片底色 `token.surface` + 1px `token.surfaceStroke`，**去掉五个分区的 3px 左侧色条**。
  最左是品牌区（`data-bar-brand`）：彩色四角星图标（`token.stateBusiness`）+ `fontWeight: 600` 的 `nav` 名称
  （复用现有键，**未新增任何 locale 键**）；分区标签改灰色 `labelSecondary`（原来是色相色）。
  每个分区 = 内联 SVG 图标（`data-bar-icon`，16px、`viewBox="0 0 24 24"`、`fill="none"`、`stroke="currentColor"`、
  `stroke-width=1.8`、round cap/join，颜色 = 该分区 `data-bar-hue`）+ 灰标签 + 语义色值；
  路径表在 `COMPOSER_BAR_ICONS`（brand/sections/user/workspace/assembly/settings/refresh，全部短路径，零依赖、
  无图标字体、无外部资源）。右侧操作区（仍在 `bar-settings` 单元内，`flex: 0 0 auto` + `marginLeft: auto`）=
  刷新图标 + **裸齿轮按钮**（无边框/无背景/无圆角胶囊，`aria-label`/`title` 仍是 `nav`）。
  紧凑态逻辑不变：`< 640px` 隐藏标签**与品牌名**，图标 + 值保留。
- **R5（真机两项）**：
  - **真齿轮**：`COMPOSER_BAR_ICONS.settings` 换成 lucide `settings` 的齿廓 path + 中心圆；渲染函数从「只收 path 字符串」
    扩展为「字符串 = path，或 `{tag, attrs}` = 任意 SVG 原语」，因此齿轮是 `path + circle(cx12,cy12,r3)`。
    `stroke=currentColor`、`strokeWidth=1.8`、`fill=none` 不变。
  - **状态栏开关**：「高级」tab 的装配卡内新增一行（`data-region="composer-bar-setting"`，标题 + 状态按钮 +
    说明句），按钮 `data-action="composer-bar-toggle"`、`data-composer-bar-switch-state="on|off"`，文案复用
    `updateSettingOn/Off`（已开启/已关闭）。偏好是**页面本地**的：`localStorage['dsh-prompt-setting:composer-bar']`，
    只有 `'off'` 表示关闭（缺省/其它 = 开），写失败或隐私模式抛错时降级为内存值、不抛。
    状态栏与设置页共享 `01-shared-head.js` 里的模块级总线（`get` / `set` / `subscribe`，`Set` 监听 + try/catch），
    两边都用 `useSyncExternalStore` 订阅 —— 设置页一改，条形栏同一帧消失/出现。
    **关闭态**：effect 里短路（`return undefined`，零请求），渲染在**所有 hook 之后** `return null`（hooks 顺序不变）。
    开关不写宿主配置、不发任何请求，只写一个 localStorage 键。
  - **locale 守恒**：`02-locale` 仍顶格 1200 行，因此新增 2 键（`composerBarSettingTitle`/`composerBarSettingNote`）
    同时删除 2 个**值完全重复**的键 `assemblySwitchOn`/`assemblySwitchOff`（值 = `updateSettingOn/Off` 的「已开启/已关闭」），
    装配卡改用后者 —— 用户可见文案一字未变，键数 597 守恒。
- **测试盲区（R1 教训，记入）**：R1 用「形状相同的自造对象」验证了 invoke 的参数，却没有验证**真实服务对象上该方法存在**。
  对宿主能力的探测必须以宿主**公开类型声明**为准（`lib/types/client/types.d.ts` 的 `Shortcuts`），
  「我能构造出同形状对象」不构成证据。R2 的用例改成对着 catalog/KeyboardEvent 这条真实链路断言，
  并保留一条 `registry` 兜底断言。
- **宽度与视觉（R2）**：外层 div 照抄宿主 dock 条目（`QueueDock` / `TodoPanel`）的宽度规则
  —— `width: calc(100% - 2×--dsh-composer-side-clearance - 2×--dsh-composer-dock-inset)`、
  `max-width: calc(--dsh-composer-card-max-width - 2×--dsh-composer-dock-inset)`、`margin: 0 auto 6px`、
  `padding: 0 var(--dsh-composer-dock-inset)`、`flex: none`（变量在会话 body 作用域、可继承；百分比宽度使右侧栏
  打开/关闭时自适应）。可见表面（边框/圆角/背景）与内边距 `5px 10px` 移到内层 div（`data-composer-bar-surface`），
  对齐不受内边距影响。
- **文案（R2）**：分区 label 从 `assemblyHeading`（设置页仍在用）改为新键 `barAssemblyLabel`（装配 / Assembly）；
  摘要值从完整两句改为短句（`barSummaryDelivered` / `barSummaryUnconfirmed` / `barSummaryNotAssembled` /
  `barSummaryNone`），完整两句放进该 value span 的 `title`。tone 规则不变。
- **定位到本插件的 section（尽力而为）**：打开面板后 `composerBarAimAtSection` 先同步查一次（React portal 提交早于
  handler 返回），再挂**一个** `MutationObserver`（`childList+subtree`，观察 `document.body`）等
  `[data-shortcut-modal="settings"]` 出现，面板内按**精确文本**匹配 `nav button`（文本即本插件注册的 `label: t('nav')`）
  点击一次；总超时 **800ms**，`stopper` 幂等并断开 observer / 清 timer / 取消 rAF，组件卸载与新一次点击都会调用它。
  锚点只用语义属性（`data-shortcut-modal`、`nav`、button 文本），无 hash 类名、无轮询链、每次渲染不重复挂 observer。
  等不到面板或匹配不到行时什么也不发生（面板已打开，用户拿到了他要的设置）。

### 二、工程代价与处理

- **新增一个段**：`src/16-composer-bar.js`（R5 后 1196 行），原 `16-boot.js` 原样改名为 `17-boot.js`（只重切、不移动）。
  合计 12839 → **14290** 行，18 段；§1.3 / §5.1 两张表、`test/client-source.test.mjs` 的 `SEGMENTS`、
  `docs/architecture-map.md`、`docs/check-refs.mjs` 的 `client.js` 行号引用与 `12839` 常量全部按实际行号重定位。
- **locale 段 1200 行顶格**：`02-locale.js` 正是预算上限（597 键 × 2 语言 + 1 行头注释），**加任何键都会超预算**。
  本轮加 2 个键（`barNoSession` / `barSettingsFallback`），等量删除 2 个**全仓库零引用**的历史死键
  （`updateApplyStarting` / `assemblyWatching`，`grep` 覆盖 `src/` + `client.*.js` + `test/` 均为 0），键数守恒 597。
  这也是为什么没有按「新增 3–5 个键」的常规做法铺文案：分区标签与状态句全部复用页面已有的键。
- **单测**：26 条新用例并入 `test/client.test.mjs`（沿用该文件的 vm 沙盒 + hooks 桩 + fetch 路由），
  覆盖五分区/五色相、两层与摘要口径、层未启用 / 有无生效条目、无会话零请求、未声明插槽、入口降级与
  「宿主给 opener 就调用」、**`invokeSettingsShortcut` 的命令与 context（含 modal:null）**、
  **面板已在时立即点击本插件 nav 行 / 面板迟到时由唯一 observer 触发点击**、
  **800ms 超时后 observer 断开且后续 DOM 变动不再点击、stopper 幂等**、
  **catalog binding → 派发事件的 code 与四个 modifier 完全一致（另一组 binding 会改变事件）**、
  **catalog 缺失 / binding=null / KeyboardEvent 缺失 → registry 兜底 → none**、**超时无面板 ⇒ 提示可见**、
  **外层宽度规则与内层 surface**、**永不折行（nowrap/可收缩/设置入口固定）**、**<640px 紧凑态隐藏 label（宽态保留）**、
  按 Session 重读（`enforceEffectDeps: true`）+ 刷新只读、两个新键的中英对称。
- **负向对照（改坏就会红，均已实跑并还原）**：①去掉「无 Session ⇒ 不发请求」的短路 ⇒ 无会话用例红；
  ②把工作区层色相改成与用户层同色 ⇒ 五色相用例红；③删掉 effect 依赖数组 ⇒「按 Session 重读」用例红；
  ④把 `invoke` 的 `modal` 从 `null` 改成 `'settings'` ⇒ 命令 context 用例红；
  ⑤删掉「先同步查一次面板」⇒ 面板已在的定位用例红；
  ⑥把 binding 的 modifier 推导写错（alt 用 shift 判）⇒ catalog 派发用例红；
  ⑦删掉超时提示（`onTimeout`）⇒「点击后无面板要提示」用例红；
  ⑧把内层 `flexWrap` 改回 `wrap` ⇒「永不折行」用例红；
  ⑨给设置按钮加回 1px 边框 ⇒「裸齿轮」用例红；
  ⑩删掉关闭态的 effect 短路 ⇒「关闭零请求」用例红。

### 三、验证

- `node scripts/verify.mjs`：**6 步 / 0 失败**（check-refs / client-build --check / locale-pack --check / prepare / check-compat / 全量测试）。
- `node scripts/client-build.mjs --check`：**18 个段与 client.js 逐字节一致**。
- `node docs/check-refs.mjs`：`unresolved=0`、其它失败 0，§1.3 `rows=25 合计=14290`、§5.1 `rows=18 合计=14290 最大段=1200`。
- 全量测试：**1048 pass / 0 fail**（`node --test test/*.test.mjs`）。
- **未验证（UNVERIFIED）**：真机目视。插件以 `link:` 指向**主工作树**（`~/.dsh/profiles/web/package.json`），
  worktree 的改动未合入主工作树，刷新 `http://127.0.0.1:3080` 加载的仍是旧 bundle —— 本轮环境无法在不污染主工作树 /
  profile 的前提下做真机核对。合并后刷新一次即可按「输入框上方五项 vs 设置页同源」逐项核对。

## 169. 版本号 `0.2.4` → `0.2.5`：同步点清单、夹具整体上移与 pack 复核（g-087，2026-10-24，基线 `dc0ea26` 隔离工作树 `g-087-att-01`）

### 一、发布范围与跳版事实

- `main` 停在 `381581f`（`release: v0.2.4`，即本包 0.2.4 的已发布提交），`dev` 为 `dc0ea26`；
  `merge-base(main,dev) = 381581f`、`main..dev` 共 **17** 个提交，**没有**未发布的中间版本号，
  因此这次是正常的单 patch 升级（不是 §163 那种连跳）。
- 逐目标核实（`git merge-base --is-ancestor <sha> HEAD|main`）：g-082 `a152781`、g-083 `96a236b`、
  g-084 `62a92ce`、g-085 `4599891`、g-086 `dc0ea26` —— 全部是 HEAD 的祖先、都不是 `main` 的祖先。
- npm 上的 `latest` 仍为 `0.2.2`（上一轮 2026-10-18 实测值，本轮**未复测**，离线环境不查 registry），
  因此三份 README 只改「本仓库为 `0.2.5`」，`latest` 保持 `0.2.2`。

### 二、同步的「本包当前版本」（25 行 / 10 文件，全部改为 `0.2.5`；行号为改后行号）

| 文件:行 | 说明 |
| --- | --- |
| `package.json:3` | 权威源① |
| `index.js:222` | 权威源② `PLUGIN_VERSION`（`host` / `client` 双 lockstep 断言） |
| `README.md:13` / `README_zh.md:12` | 徽章 `version-0.2.5` |
| `README.md:118` / `README_zh.md:95` | 安装段「本仓库为 `0.2.5`」（npm `latest` 仍 `0.2.2`） |
| `README.md:351` / `README_zh.md:290` | 文档表内同一表述 |
| 包内 `README.md:310` / `:315` | 同上（中 / 英） |
| `CONTRACT.md:1692-1693` | §10 export 示例 `plugin.version` / `pluginVersion` |
| `CONTRACT.md:4333` | §13.8 版本节点文案 `v0.2.5` |
| `CONTRACT.md:4548` | §14 ping 示例 `version` |
| `CONTRACT.md:5926` / `:5941` | §17 update-check 两个示例的 `current` |
| `test/stage2.test.mjs:1292-1293` | `pluginVersion` / `plugin.version` 断言 |
| `test/update.test.mjs:65` / `test/install.test.mjs:70` | `OLD_TARBALL_URL`（本包已是的那版） |
| `test/update.test.mjs:151` / `test/install.test.mjs:766` | npm 文档里「本包当前版本」的条目键与 `version` |
| `test/update.test.mjs:989` | ping 的 `body.version` 断言 |
| `test/route.test.mjs:608` | `hasUpdate` 注释「this package is 0.2.5 …」 |
| `test/install.test.mjs:62` | 夹具规则注释改为 `0.2.5 → 0.2.6` |

### 三、随本包版本移动的「更新目标」夹具（`0.2.5` → `0.2.6`，71 处 / 4 文件）

理由同 §163 §四（`test/install.test.mjs:60-63` 的注释写死）：这些夹具必须**高于**本包版本，否则
`hasUpdate` 从真翻假，route / install / update 的「有更新」族用例整片塌掉。本包升到 `0.2.5` 后，
原来的 `0.2.5` 夹具与本包版本**相等**，语义上必须整体上移到本包版本的下一 patch `0.2.6`。
按出现次数计：`test/install.test.mjs` 30、`test/update.test.mjs` 19、`test/route.test.mjs` 12、
`CONTRACT.md` 10（§17 npm/GitHub 示例的 `latest` / `latestTag` / `tarball` / `releaseUrl` 与 §18
install 示例的 `version` / `tag` / `releaseUrl` / `releaseLink`）。§17 的 npm 示例现在自洽为
`current: 0.2.5` / `latest: 0.2.6` / `hasUpdate: true`。

### 四、刻意保留 `0.2.4` 的白名单（`grep -rn "0\.2\.4"` 逐条判定后仅剩历史叙述）

1. `CHANGELOG.md` 的 `## [0.2.4] - 2026-10-18` 段与其中的升版叙述（`0.2.2 → 0.2.4`）：历史是既成事实；
2. `NOTES.md` 的 §163（上一轮升版记录）及其它历史节里的 `0.2.4` / `0.2.5` 夹具值：当时的记录；
3. `test/update.test.mjs:280`、`:300-335` 的纯函数举例（`isNewerVersion` / `registryTarball` 传什么断什么，
   与当前版本无关）与 `MIRROR_TARBALL`（`0.2.0`）、客户端渲染夹具（`0.1.5`）等 §163 已列的白名单；
4. DSH 的版本（不是本包版本）：peer 范围 `>=0.2.1-0 <0.3.0-0`、`core/compat.js` 注释、
   `test/boot.test.mjs` 边界表与转义正则。

`grep` 复核：`0.2.4` 现存 **13** 处（全部在 `NOTES.md`）与 **5** 处（全部在 `CHANGELOG.md`），
其它文件 0 处。

### 五、`client.js` 不需要重建

`client.js` 里没有任何字面版本号（只有 DSH 的 `0.2.1-rc.3` 等宿主版本注释），`src/` 也零 `0.2.4`
命中；`node scripts/client-build.mjs --check` 通过（18 个段逐字节一致），因此本轮**未重建**、字节不变。

### 六、门禁与 pack 复核（逐条实跑）

- `node scripts/verify.mjs`：**6 步 / 0 失败**（check-refs 156ms / client-build --check 90ms /
  locale-pack --check 88ms / prepare 119ms / check-compat 74ms / test 73326ms），exit 0；
- `node --test test/*.test.mjs`：**1048 pass / 0 fail / skipped 0 / exit 0**（70.97s）；
- `npm pack <worktree>/packages/dsh-prompt-setting --cache <tmp>/cache`（在 `mktemp -d` 目录内跑）：
  tarball `dsh-prompt-setting-0.2.5.tgz`、**58 文件**、包内 `package.json.version = 0.2.5`、
  **无** `.worktrees/` / `.dsh-graph/` / `test/` 命中；清单与 `files` 白名单**双向相等**
  —— 白名单内磁盘文件 56 个全部入包，包内 58 项 = 这 56 + npm 总会带的 `LICENSE` / `package.json`。
  58 比上版 57 多 1，来自 g-086 新增的 `src/16-composer-bar.js`（`16-boot.js` → `17-boot.js`，
  段数 17 → 18）。仓库内没有留下 tarball。

### 七、负向对照（改坏就会红，均已实跑并还原）

1. 把 `index.js:222` 的 `PLUGIN_VERSION` 回退成 `'0.2.4'`（package.json 仍 0.2.5）⇒
   `node --test test/host.test.mjs` **21 pass / 2 fail / exit 1**（`manifest: version constant stays in
   lockstep with package.json`、`host: GET /prompt-setting/ping answers 200 JSON`）；
2. 把 `test/route.test.mjs` 的默认 npm 文档 `latest` 改回 `'0.2.5'`（与本包版本相等）⇒
   `node --test test/route.test.mjs` **107 pass / 2 fail / exit 1**（「the check answers from npm…」与
   「an untrustworthy registry tarball…」两条 `hasUpdate` 用例）。
   两次改动都用 `/tmp` 备份还原，`shasum` 与还原前逐字节相同。

### 八、未验证项

- `npm publish` / `git tag` / `git push` / 合入 `main` / 分支收口：**人工 gate，未做**；
- npm 上的 `latest` 未复测（离线；沿用 2026-10-18 的 `0.2.2` 实测值，README 的「未发布」表述正为此）；
- 徽章的 shields.io 在线渲染未目视，只核对了源文本；
- 真机目视仍未做（worktree 未合入主工作树，刷新 `http://127.0.0.1:3080` 加载的仍是旧 bundle）。


## 170. g-089：状态栏动态更新（四类触发 + 单飞/节流 + 可注入计时器）（2026-11-04，基线 `2e621ae`，隔离工作树 `g-089-att-01`）

### 一、做了什么

g-086 的状态栏只在**挂载 / `sessionId` 变化 / 手点刷新**时读一次，设置页保存后的过期快照是负责人真机反馈的缺陷。
本轮给它加**四类触发**，并把「什么时候该读」抽成可注入的纯策略：

1. **同页写广播**：`requestJson`（`src/05-helpers-b.js:465`）是页面**唯一**的写漏斗（5 个 chunk 零 `fetch`，全部走主包
   actions），所以只在这一处广播，就覆盖了目标列出的全部写操作：保存「我的 Prompt」、应用/取消预设、删除预设、
   导入、回滚、整层重置、删除覆盖项。广播前按**方法 + 路由**过滤：`GET` 不算，`/presets`、`/presets/tags`、
   `/assembly-status`、`/update-check`、`/download-region`、`/update-apply` 与四事实无关（**忽略表是封闭且带理由的**，
   未知写路由默认算相关 —— 多读一次的代价远小于漏读）。
2. **会话状态**：`props.useSessionStatus` select 成**一个 number**（`composerBarSessionStatusTick`）。外部 store 的
   selector 返回新对象会让订阅者无限重渲染，数字是唯一既合法又能变化的快照。hook 缺失 / 抛错 / 返回非数字一律降级为
   0（不触发），兜底轮询仍覆盖。
3. **可见性 / 焦点**：`visibilitychange`、`focus`。切回可见**立即**读并重新排队；隐藏时**清掉定时器**（不是轮询后跳过）。
4. **跨标签页**：写成功后写一个 `localStorage` 探针（`dsh-prompt-setting:composer-bar-live`，值是「时间戳:路由」），
   另一标签页的 `storage` 事件按**键**判断（值不可信 —— 收方自己重读宿主）。`window`/`localStorage` 缺失时静默降级。

兜底是**链式 `setTimeout`**（`COMPOSER_BAR_POLL_MS = 20000`，非 `setInterval`），只在
`enabled && sessionId !== '' && 可见` 时排队；关闭 / 无会话 / 隐藏时零 timer、零请求（g-086 R5 不回归）。

### 二、并发与节流

- **单飞**：读取 effect 仍是**唯一**读取路径（`[enabled, sessionId, nonce]`），`refresh(trigger)` 只做 `setNonce(v => v+1)`。
  在途时只置 `dirty`，一轮结束后**补一次**读；`round` token 让被取代的轮次既不写状态、也不复位新轮次的 in-flight，
  且**不再发剩余的两个请求**（三条读是串行的，否则两轮叠在一起）。
- **节流**：写事件 300ms 合并窗口（≤1s 判据仍成立）、状态/存储事件 2500ms、`visible`/`manual`/`poll` 不节流
  （poll 本身已 20s 间隔，再节流只会把一次轮询拆成两次读）。
- **不抖**：`composerBarNextRead` 用「四事实签名」（段数 + 两层 `{kind,total,ineffective}` + 装配的 `assembled`/`delivery.state`）
  比较，不变就**返回旧 state 对象**（React bail out ⇒ 文本与焦点都不动）。`snapshot.generatedAt` 每次请求都变，
  故意**不进签名**。

### 三、段拆分（行数预算硬约束）

`16-composer-bar.js` 已到 1196/1200，所以数据层整体搬到新段 `src/17-composer-bar-live.js`（五轮返工后 1108 行），
原 `17-boot.js` 改名 `18-boot.js`（515 行），`16` 段降到 1157 行：**19 段 / 15399 行**（原 18 段 / 14290）。
`refresh`/`read` 由 `useComposerBarLiveRead({ enabled, sessionId, props })` 返回，组件只负责画。

同步的坐标表：`test/client-source.test.mjs` 的 `SEGMENTS`（19 行）+ 段数/总行数断言、`docs/check-refs.mjs`
的 `14290 → 15399` 与 65 条 `client.js` 行号、`docs/refactor-plan.md` §1.3（拆出 live 段一行 → 26 行）/§5.1
（19 段）、`docs/architecture-map.md`（19 段表 + 50 处入口行号按实测重锚）。**全部机械重锚，没有改任何断言语义。**

### 四、测试（三档里属第三档：并发 + 状态机）

`test/client.test.mjs` 新增 **24** 个用例（11 首轮 + 4 BLOCK + 3 BLOCK-A/N1/N2 + 2 B1/B2 + 1 真机回归 + 3 BLOCK-1，全部进 `#region g-086` 的 g-089 段）：

1. 策略矩阵：`read`/`defer`/`skip`/`dirty`/`merged` 五分支 + 隐藏/关闭/无会话 + defer 的延迟值；
2. 广播过滤：11 条写路由 vs 6 条忽略路由、方法过滤、`revision`/`topic`、探针值/存储、`visibleNow` 的三态；
3. 本页写 ⇒ 自动重读三条（读与目录类写不触发；`PUT /overrides`、`POST /presets/apply` 触发）；
4. 真实设置页保存 ⇒ `revision + 1`；**被拒绝的写（403）不广播**；
5. 跨标签页 `storage` 探针（别键不算）+ 窗口 `focus`；
6. 可见性：可见时 1 个 timer、20s 到点读、隐藏清 timer 且 120s 零请求、切回可见立即读并重新排队；
7. 陈旧响应：新旧两轮交错回答，后发先至的旧答案被丢弃，且被取代的轮次**不再发剩余请求**；
8. 卸载：effect cleanup 后完成的读**不写状态**（`data-composer-bar-state` 停在 `loading`）；
9. 四事实不变 ⇒ `nextRead` 返回**同一个对象**；`generatedAt` 变化不算；段数变化必须换新；
10. 关闭 ⇒ timer 归零、120s 零请求、重开立即三条并恢复轮询；
11. 无会话 ⇒ 零请求、零 timer，写广播也不能让它发请求。

**既有精确请求数断言一条没删、没弱化**（`16944` / `17007-17040` / `17135` / `17605-17612`）。让它们继续成立的
是**装配方式**：`makeAssemblyBar` 默认 `livePollMs: 0`（本 harness 把所有 timer 压到 ≤5ms，armed 的 20s 轮询会变成
连续读）。断言轮询的用例自己给 `livePollMs` + 假时钟（`makeFakeClock` / `makeLiveDocument`）。

### 五、门禁实跑（本 worktree）

- `node scripts/verify.mjs`：6 步 / **1 步失败**（`test`）—— 失败的是 **3 个基线已红**的
  `integration R8` 用例（host `assemble` 的输出多了 `tools: []`，夹具漂移），与本次改动无关：
  **主工作树 `2e621ae` 同一条命令同样 3 fail / 28 pass**（全量同样 3 fail：基线 1048 tests / 1045 pass，本树 1072 / 1069 —— 增量 24 全是本轮新增且全过）。其余 5 步（check-refs / client-build --check /
  locale-pack --check / prepare / check-compat）全绿。
- `node --test test/*.test.mjs`：**tests 1072 / pass 1069 / fail 3**（3 个即上述基线失败；本 worktree 与主工作树失败集合
  逐条相同）。`node --test test/client.test.mjs`：**pass 369 / fail 0**。
- `node scripts/client-build.mjs --check`：`19 个段与 client.js 逐字节一致`，exit 0。
- `node docs/check-refs.mjs`：`total=165 | verified=102 | rangeOnly=42 | manual=21 | unresolved=0`，两张表
  `§1.3 rows=26 合计=15399` / `§5.1 rows=19 合计=15399 最大段=1200`，段名集合与磁盘一致，exit 0。
- `node scripts/prepare.mjs`：**25 项通过**，`CLIENT-SRC: src/ 下 19 个段文件与 client.js 逐字节一致`。

### 六、已知降级路径（都写进代码注释与用例）

- 宿主没有 `useSessionStatus` ⇒ 少一个触发，兜底 20s 仍在；
- `localStorage` 不可写 ⇒ 另一标签页只能等 20s 窗口；
- `window`/`document` 缺失 ⇒ 无事件触发，只剩兜底 timer；
- 没有可追踪的 `setTimeout` ⇒ 延迟触发立即落地（`defer` 退化成 `read`），不会丢读；
- 状态栏关闭 / 无会话 ⇒ 订阅、timer、请求全为零。

### 七、评审 BLOCK 返工（rev-att-001-01，`17-composer-bar-live.js` 822 → 966 行）

评审指出的两条阻塞与三条「一并修」，逐条落地并各配一条「改坏就红」的用例：

1. **BLOCK 1｜刷新期五区文本抖动**：原读取 effect 每次 nonce 变化都 `setRead({phase:'loading', 保留旧数据})`，
   而五区按 `phase !== 'ready'` 渲染 `loading`；`composerBarNextRead` 又只在 `phase === 'ready'` 时比签名，
   于是「复用旧 state」在真实刷新路径上不可达。现在：**有 `ready` 答案时不 setState**（phase 不降级、文本不动、
   `aria-live` 不播报）；签名门槛改由 `composerBarHasAnswer` 提供，并给 `nextRead` 第三个参数 `force`
   ——**只有 Session 变了才强制替换**（否则会把旧会话的对象留下）。
2. **BLOCK 2｜隐藏后仍写状态 / 仍发请求**：①`stale()` 加入 `hiddenNow()`，隐藏后不再发剩余两个请求；
   ②读完若已隐藏则**丢弃结果**（`inflight` 照常复位，不写 state），回可见由 `visible` 触发一次重读；
   ③`refresh` 的 `fire()` **在触发那一刻**复查可见性（`manual`/`enable` 除外），defer 到点也拦得住；
   ④隐藏时除停轮询外还 `cancelLiveDefer`（清合并窗口的 timer 与 dirty），effect 每次重跑开头也清一次。
3. **一并修 1｜条件 hook**：`useSessionStatus` 的 identity 在挂载时**一次固化**到 ref，之后每次 render 都调用
   ——不是「有 prop 才调用」，props 变化不会改变 hook 数。`composerBarSessionTickOf(seat)` 是唯一入口，
   `composerBarSessionTick(props)` 保留为薄包装（`__internals` 用）。
4. **一并修 2｜注入的 storage 没被写 probe 用**：新增模块级 `composerBarLiveProbeSeat`，live hook 挂载时把
   `io.storage` 注册进去，`notifyComposerBarWriteOf` 写入该 seat（没有再回落到真实 `localStorage`）。
5. **一并修 3｜stale closure**：`refreshRef.current = refresh`（render 期发布最新闭包），总线订阅、DOM 监听、
   轮询链一律走 `triggerRead(...)` → 永远用最新 `enabled`/`sessionId`/`io`，而不是注册那一刻的闭包。

新增 4 个用例（`g-089 rev2`）：①**渲染级**不抖（写触发的读在途时，五区文本与刷新前逐字相同、不出现 `loading`，
读完四事实未变仍逐字相同）；②隐藏期的三段（在途读不落地且不再发剩余请求 / 写合并窗口的 defer 被取消且 120s 零请求 /
切回可见只重读一次）；③注入 storage 真的收到探针；④宿主 hook 每次 render 都被调用一次 + tick 变化 ⇒ 一次重读。

**负向对照（已实跑并还原）**：把 setState 改回 `phase:'loading'`、把 `hiddenNow()` 从 `stale`/完成检查里去掉之后，
`a refresh never swaps…` 与 `a hidden tab neither installs…` 两条**当场变红**（分别命中「刷新期 phase 不降级」与
「隐藏后不再发剩余请求」），还原后重新全绿。

### 八、第二轮评审 BLOCK-A 返工（rev-att-001-03，`17-composer-bar-live.js` 966 → 1009 行）

**BLOCK-A（真契约死路径 + 单测假阳性）**：宿主 `useSessionStatus` 的快照是
`ReadonlyMap<SessionId, SessionStatus>`（`dsh-client-ui-session` 类型：`GlobalStandardProps`），
`SessionStatus = { running, pendingInteraction, completionUnread }`。旧 `composerBarSessionStatusTick`
用 `Object.keys(map)` + `entry.state/status/phase` —— 对 `Map` 而言 `Object.keys` 是 `[]`，tick 恒 0，
「会话状态推进 ⇒ 重读」在真契约上是死代码；而单测喂的是普通对象 + 虚构字段，属假阳性。现在：

- 兼容两种形状：`typeof map.forEach === 'function'` 走 `forEach`（宿主真实形状），否则 `Object.keys`
  （旧宿主/替身与单测）；
- 只读**真实字段**：`running` / `completionUnread` / `pendingInteraction`（后者用 `kind` + `key` +
  `sessionId` 组成稳定标识，**不按对象引用** —— 同一个交互换一个新对象不该触发重读）；
- 哈希是**确定性**多项式：每条目一个规范串、`parts.sort()` 后折叠（Map 迭代顺序不影响结果），
  无随机、无对象自引用，同一快照多次调用必同值；
- 用例改用真实形状：`new Map([['s1', { running: true, pendingInteraction: undefined,
  completionUnread: false }]])`，断言 `running` 翻转 / `completionUnread` 翻转 / `pendingInteraction`
  出现与 `key` 变化都移动 tick、同一交互的新对象不移动、插入顺序不影响、普通对象形状仍可用；
- 新增**渲染级**用例：真实 `Map` 依次推进（running → pendingInteraction → completionUnread）⇒
  每次都**恰好一次**三条重读，URL 序列 `snapshot/overrides/assemblyStatus` 不变；
- 同步注释：`17` 段头部、`tick` 的 JSDoc、`__internals`（`18-boot.js`）与 `16` 段的「会话状态快照」表述，
  不再出现 `state/status/phase`。

**顺带补的非阻塞用例**：N1 `fire()` 的可见性复查 —— 写合并窗口里排了 defer、**不派发**
`visibilitychange` 直接隐藏，到点后不得发请求（这是 listener 之外的第二道闸）；N2 `nextRead` 的
`force` 分支 —— Session 变了且四事实相同，仍必须换成新会话的对象（签名相同但身份必须更新）。

**负向对照（实跑并还原）**：把 `forEach` 分支改成 `if (false)`（回到 `Object.keys`）、把 `fire()` 的
`mayRead` 复查短路、把 `force` 判断改成恒假之后，`a real SessionStatus Map advancing…`、
`a deferral that fires while hidden…`、`a Session change replaces the state…`、
`the session-status hook is called on every render…` 与 `an unchanged read keeps…` 共 **5 条当场变红**；
还原后重新全绿。

**已知限制（如实记录，本轮不修）**：

- **N3**：`refresh` 的 `'enable'` 分支没有调用者（开关翻转走的是读取 effect 的 deps），保留作未来兼容；
  它让「隐藏时手动开启也能读」这条语义在代码上成立，但没有用例驱动。
- **N4**：`composerBarLiveProbeSeat` 是模块级的，**多个 bar 实例**会互相覆盖（后挂载者胜）。多实例场景下
  跨标签页探针退化到 20s 轮询窗口，可接受（真实宿主只有一条 `conversation.input.dock` 注册）。
- **N7**：Session 切换后若新读**失败**（三条任意一条失败 ⇒ `ok:false` ⇒ payload `null`），`nextRead` 的签名
  会与旧会话不同因而替换，但替换后的内容仍是「旧数据 + 部分 null」的混合，直到下一次成功读；这是签名语义
  决定的（判据 8 只承诺「未变不重渲染」），不是缺陷。
- **真机 status 事件**：`useSessionStatus` 的 Map 推进在真实浏览器里无法在本测试环境复现（宿主 hook 是真
  React hook），只用契约形状的替身断言；真机由负责人验收。

### 九、第三轮评审返工（rev-att-001-04，`17-composer-bar-live.js` 1009 → 1054 行）

**B1｜删除预设不广播（判据 2）**：`COMPOSER_BAR_LIVE_IGNORED_PATHS` 整段忽略 `/presets`，而 `DELETE
/presets?id=` 删除一个**已应用**的预设时，宿主会 `appliedRootsOf` → `planPresetRemoval` → `writeConfig`
恢复工作区层、再 `notePromptWrite` + `recordHistory` 才回 `{ok:true}` —— 四事实真的变了。现在 `/presets`
**按方法判定**：`composerBarWriteTopicOf(path, method)` 对 `DELETE` 返回该路由（广播），对 `PUT`/`POST`
（目录写入）仍返回 `''`；`/presets/tags` 继续忽略（不在判据名单）。同步改了 `17:78-98` 的注释、
`__internals.writeTopicOf` 的测试（`topic(presets?id=x, 'DELETE') === PRESETS_PATH`、
`topic(presets, 'PUT') === ''`），并新增渲染级用例：`notifyWriteOf(`${PRESETS_PATH}?id=p1`, {method:'DELETE'})`
后 calls 3→6 且 URL 序列为 `snapshot/overrides/assemblyStatus`。

**B2｜写触发被已排队的延迟窗口吞掉（判据 1）**：status/storage 触发的读可能已排到 1.5 s 之后，旧的
`merged` 分支会让用户刚做的保存也等那个窗口（>1 s）。现在 `refresh` 在决策**之前**检查：若已有 pending
且 trigger ∈ {`write`, `manual`, `visible`}（新纯函数 `composerBarLiveIsUrgentTrigger`），先
`cancelLiveDefer` 再按该 trigger 自己的窗口重排 —— 写走 300 ms 合并窗口，手点/回可见立即读。
假时钟用例：storage 先排 1500 ms → 200 ms 后写 → 500 ms 内 calls 3→6。

**两处硬伤**：`docs/architecture-map.md` 的 `16-composer-bar.js` 行补回被丢的两列（`§13, §15` 与
`test/client.test.mjs`，恢复 8 列）；`src/18-boot.js` 的括号/分号 与 `17` 段 tick JSDoc 的拗口表述改为
通顺的单句（「a read-only `Map` from `SessionId` to `SessionStatus`」）；`17` 段头部的
「a Session change still drops the old verdicts」改成准确表述（切换时**保留旧答案到新读落地**，
宿主若重挂载则不出现该窗口）。

**负向对照（实跑并还原）**：把 `PRESETS_PATH` 放回忽略表、去掉写优先取消分支 ⇒
`deleting a preset re-reads the bar…`、`a write is not swallowed by an already-queued slow window…` 与
`only a successful write that can move the four facts is broadcast` 三条**当场变红**；还原后全绿。

**已知限制（本轮不修，如实记录）**：N-d 会话切换时旧轮次的第二个 GET 可能与新轮次的首个 GET 短暂并行
（按读轮次口径可接受，不做 AbortController）；N-e tick 折叠**全部**会话（低频合并，不区分当前会话）；
N-f tick 是 100000007 取模的多项式哈希，理论上可能碰撞（碰撞只是少读一次，20 s 兜底）；
N-g `UPDATE_APPLY_CANCEL_PATH` 未被忽略（多一次无害读）；N-h 栏关闭时写成功仍可能写跨标签页探针到真实
`localStorage`（只是键值，不产生请求）；N-j `__internals` 有冗余导出（`sessionTick` 与
`sessionStatusTick` 并存，前者仅为测试入口）；**N-k** `composerBarFactsSignature` 只折叠装配分区的
**主文本**字段（`assembled` / `delivery.state`），而该分区的 tooltip 还依赖 `notice.kind` /
`assembly.state` / `delivery.surfaceOp` —— 只有这几个字段变化时 tooltip 会滞后到下一次真实变化
（主文本不受影响，判据 8 的「不改已渲染文本」仍成立，因为文本确实没变）。

### 十、真机崩溃回归（rev-att-001-06，`Illegal invocation`，`17` 段 1054 → 1068 行）

**现象**：负责人重启后，真实浏览器控制台 —— 状态栏**第一次渲染就抛**
`TypeError: Illegal invocation`，整个 dock entry 崩（`slot entry crashed in 'conversation.input.dock'`）。
负责人已把 `fbcccff` 合到 `dev`。

**根因（已定位）**：`composerBarLiveIoOf` 把全局方法**原样存成变量**再以属性形式调用：

```js
const setTimer = typeof setTimeout === 'function' ? setTimeout : null;   // 旧实现
...
io.setTimer(fire, decision.delayMs);                                    // this = io
```

浏览器里 `setTimeout` / `clearTimeout` 是 `Window` 的 WebIDL 方法，以 `io.setTimer(...)` 调用时 `this`
是 `io`，WebIDL 要求 `this` 为 `Window` ⇒ 抛 `TypeError: Illegal invocation`。而 `armPoll` 在**挂载
effect 里同步调用** `io.setTimer(...)` —— 所以是首帧即崩。Node 的 `setTimeout` 不校验 `this`，因此
365 个用例全绿也测不出来：**测试环境与浏览器语义的差异**导致的漏网，不是断言强度问题。

**修复**：`composerBarLiveIoOf` 里 `setTimer` / `clearTimer` 一律改为**薄包装**，让调用回到「裸函数
调用」语义（浏览器接受）：

```js
const setTimer = typeof source.liveSetTimeout === 'function'
  ? (callback, delay) => source.liveSetTimeout(callback, delay)   // 注入源仍是它自己的方法调用（this = source）
  : typeof setTimeout === 'function'
    ? (callback, delay) => setTimeout(callback, delay)            // 裸调用：this 为 undefined/global
    : null;
const clearTimer = /* 同形 */;
const now = typeof source.liveNow === 'function' ? () => source.liveNow() : () => composerBarLiveNow();
```

**同段自查（逐个确认调用形式）**：`doc.addEventListener` / `view.addEventListener`（属性调用，`this`
是宿主对象，正确）；`target.setItem`（`this` = storage，正确）；`map.forEach`（`this` = Map，正确）；
`Date.now()`（裸调用，正确）；`seat.hook` 改为先取局部变量再**裸调用**（不再以 `seat.hook(...)` 形式，
React hook 不是 booking record 的方法）。没有发现第二处会在首帧触发的同类写法。

**新增用例（rev6，`test/client.test.mjs`）**：把 sandbox 的 `setTimeout` / `clearTimeout` 换成**按浏览器
规则拒绝属性调用**的替身（`this` 携带 `setTimer` / `clearTimer` 即抛 `TypeError('Illegal invocation')`），
然后：①断言 `liveIoOf({})` 暴露的是 wrapper 而不是裸全局；②挂载即 armPoll ⇒ 真的排上一个 timer 且不抛
（首帧路径）；③写合并窗口内的 defer 路径也排上；④隐藏时两个 handle 都被 `clearTimer` 清掉且不抛。

**负向对照（实跑并还原）**：把 `setTimer` / `clearTimer` 改回裸全局后，该用例**当场变红**（首条断言
`setTimer 是薄包装…` 失败，随后挂载路径在替身下抛 `Illegal invocation`）；还原后全绿。

**为什么会漏**：Node 的 `setTimeout` 是普通函数、不检查 `this`；浏览器的 `Window.setTimeout` 是 WebIDL
方法、检查 `this`。任何「取全局方法 → 存变量 → 以对象属性调用」的写法在 Node 全绿、在浏览器首帧崩。
这条现在由替身用例钉住（替身只在 `this` 携带我方 facade 时抛，正好是那种写法）。

### 十一、第五轮评审 BLOCK-1 返工（rev-att-001-07，`17` 段 1068 → 1108 行）

**BLOCK-1（判据 8）**：`composerBarFactsSignature` 的「未变化」判定不完备，装配分区会留用户可见陈旧
文本。原理：它把 `notice === null` 一律折叠成 `assembly: null`，与「`/assembly-status` 请求失败
（`payload=null`）」同值；但渲染区分两者（`read.assembly === null` →「加载失败」，
`notice === null` →「无观察」）。后果两条：①失败后下一次读成功但 `record:null` 时签名相同 ⇒
`nextRead` 保留旧 state ⇒ 单元格**永久停在「加载失败」**，连手点刷新都走同一 `nextRead`，无法纠正；
②`notice.kind` / `assembly.state` / `delivery.surfaceOp` 变化（如 first-assembly→prompt-change、
append→replace，而 `assembled`/`delivered` 不变）时 tooltip 两句结论滞后。

**修复**：新增 `composerBarAssemblyFactOf(payload)`，把装配分区折成**三态 + 展示字段**：
- `payload === null`（读失败/无 payload）→ `'absent'`；
- payload 存在但 `notice === null`（无关键节点）→ `'none'`；
- 否则 `{ assembled, kind, assemblyState, deliveryState, surfaceOp }` —— 正是单元格主文本与 tooltip
  两句结论所依赖的字段（`assemblyVerdictOf` / `deliveryVerdictOf`）。
签名改用它；三态互不相同，未被改变的分支仍返回旧 state（不抖语义不变）。JSDoc 同步改成与实现一致的
表述。

**新增 3 条用例（rev7）**：①纯函数 —— `factsSignature(失败态) !== factsSignature(无观察态)`、
`nextRead(失败态, 无观察结果, false) !== 失败态`，且同事实仍复用旧对象；②渲染级 —— 首读 `/assembly-status`
失败 ⇒「加载失败」，下一读 `record:null` ⇒ 刷新后单元格变「无观察」且 `data-composer-bar-state` 仍是
`ready`（不闪 loading）；③tooltip 级 —— 两份 notice 只差 `kind` / `assembly.state` /
`delivery.surfaceOp`（`assembled` / `delivered` 相同），主文本仍「已送达」但 title 必须更新。

**负向对照（实跑并还原）**：把 `composerBarAssemblyFactOf` 还原成「`notice === null` ⇒ `null`，否则只含
`assembled`/`delivery.state`」后，三条用例**全部当场变红**（分别命中「请求失败（absent）与无观察（none）
是两个事实」「失败 → 无观察 必须真的换文本」与 tooltip 断言）；还原后全绿。

**顺带修的非阻塞项**：①`setTimer`/`clearTimer` 的注释改准确 —— 注入源以 `source.xxx(...)` 调用，
`this === source`（props），不是「假时钟看到自己的 this」（那只在箭头函数注入时成立）；②跨标签页探针值
加**单调序号**（`${now}:${seq}:${topic}`，`composerBarLiveProbeSeq` 自增）—— 同毫秒两次写的值不再相同，
另一个标签页的 `storage` 事件不会被吞（不传 seq 时格式保持原样，既有断言不受影响）。

**文档注明（写进已知限制）**：隐藏态**挂载**仍会发首轮三条 GET —— 可见性门控只作用于「轮次内后续请求 /
轮询 / 延迟读」，判据 3 只禁「隐藏期轮询」，不禁首读；`focus`/`visible` 不节流；StrictMode 双挂载会多一轮；
`'enable'` 分支无调用者；probe seat 多实例互相覆盖；tick 折叠全部会话 —— 均记入已知限制，不修。

### 十二、未验证项

- **真机（`http://127.0.0.1:3080`）未验**：GUI 服务在运行，重启有风险，按 directive 由负责人在 review 后验收
  （保存「我的 Prompt」后状态栏自动变化、切走再切回立即重读）；
- 多标签页真机未验（`storage` 事件在真实浏览器里的时序只用桩断言过）；
- `integration R8` 的 3 个基线失败未修（不属本目标；夹具需要按宿主 `assemble` 的新 `tools` 字段更新）。

## 171. g-091：装配提示按工作区广播（工作区层写通知该 root 下所有会话）（2026-11-04，基线 `c1a99c4`，隔离工作树 `g-091-att-01`）

### 一、现象与根因

负责人真机：删除一个「已应用」的预设后，**当前会话没有 toast**。`history.jsonl` `seq31` 的写入记在
`session-e2981cd8`（删除时「查看范围」选中的会话）名下，而真正在对话的是 `session-f6938291`；
两者读的是**同一份** `.dsh-prompt-setting/overrides.json`（`workspaceRootFor` 解析到同一 root）。

根因是 g-062 的通知**归属**缺口，不是观察缺口：`markPromptWrite` 一条写入只记一个 `session`，
`writeFor(sessionId)` 只按 `session === GLOBAL_WRITE || session === sessionId` 匹配 —— 写入的
「单会话归属」与工作区层的「跨会话生效」不一致。`layer='user'` 的全局广播（`GLOBAL_WRITE=null`）
逻辑本身正确，问题只在工作区层。

### 二、设计（`core/assembly-watch.js` + `index.js`）

1. **写入带 root**：`markPromptWrite` 新增 `workspaceRoot`（工作区层必填、用户层 `null`），`session`
   保留（「谁写的」精确信息 + 兼容）。写入点**全部**传自己已经解析过的 root（见下表），不再在
   watch 里二次解析 —— 写路由的 `targetFor()` 已经做过 registry 解析，复用同一事实才不会漂。
2. **装配带 root**：`observeAssembly({sessionId, workspaceRoot, ...})`；`observeUserAssembly` 用
   `workspaceRootFor(sessionId).root` 解析后传入。探针 / 无会话装配**不解析、不传**（提前 return），
   解析失败（无 registry / 该 session 尚未被登记）传 `null`，不抛。
3. **匹配分层**：`writeFor(sessionId, workspaceRoot, afterSeq)` 依次找「同 session → 用户层全局 →
   同 root 的工作区层」，每层内部按数组倒序取最新。关键在于 `afterSeq = consumedWriteSeq` 的
   **候选过滤**：不过滤时一条已消费的全局写入会永远挡住它后面那条 root 写入（曾在实现中复现）——
   这正是本目标要修的那种「静默丢失」，所以分层与「只看未消费」必须同时成立。
4. **消费语义不变**：`consumedWriteSeq` 是 per-record 的 ⇒ 同一写入可被多个会话**各**消费一次，
   同一会话对同一写入只提示一次。`pendingFirst` / `firstNoticeDone` / `firstDecided` 一字未动。
5. **兼容路径（明确口径）**：旧式工作区写入（无 `workspaceRoot`）保持它一直以来的可达范围 ——
   有 `session` 字符串就只命中该会话（精确匹配，不会静默丢失），`session: null` 则维持旧的
   「所有会话」；新式 root 写入则只命中该 root，`session: null` **不再**变成全局广播
   （`DELETE /presets` 恢复多个 root 时每个 root 各记一条，正是靠这条区分）。

**被否方案**：①只改 `writeFor` 按 session 前缀/路径猜 root —— 没有可靠来源，且与写路由解析口径不一致；
②在 watch 里自己解析 root —— 需要引入 Host 依赖，破坏「纯策略、零 IO」；
③把工作区写入全部当全局广播 —— 治好了漏报却造成跨工作区误报（判据 2 直接红）。

### 三、工作区层写入点核对清单（`grep -n notePromptWrite index.js`，8 处逐点核对）

| 写入点 | 路由 / 位置 | 传入的 root |
| --- | --- | --- |
| 保存「我的 Prompt」工作区层 | `PUT /overrides`（`handleWriteOverride`） | `target.root` |
| 删除覆盖项 | `DELETE /overrides?name=`（`handleDeleteOverride`） | `target.root` |
| 整层重置 | `DELETE /overrides?reset=true`（`handleResetLayer`） | `target.root` |
| 回滚 | `POST /rollback`（`handleRollback`） | `target.root`（用户层为 null） |
| 导入 | `POST /import`（`units` 循环） | `unit.target.root`（`layers.workspace` 与 `workspaces[]` 同一条路径） |
| 删除预设 | `DELETE /presets?id=`（`plan.plans` 循环） | `entry.workspaceRoot`（**每个被恢复的 root 各一条**，不是页面选中的那个） |
| 应用预设 | `POST /presets/apply` | `target.root` |
| 取消应用 | `POST /presets/unapply` | `target.root` |

`legacy=true` 清空不触碰保留区段，因此**不**记写入（与 Revision 48 的口径一致，未改）。
`PUT /interpolate` 仍是既有的明示盲点（不记录，未改）。

### 四、验证（实跑）

- `node --test test/*.test.mjs`：**1080 例，pass 1077 / fail 3**（基线 1072 → +8）—— 3 个失败全是
  g-090 的基线 integration R8 夹具（`integration.test.mjs` 的 997 / 1034 / 1147，`tools: []` 差异，
  与基线逐一同名），与本轮改动无关；
- `node scripts/verify.mjs`：**5/6 步绿**（同上 test 步 3 个基线失败）；
- `node scripts/client-build.mjs --check`、`node docs/check-refs.mjs`：全绿（本轮只改 core/index 与
  文档；因 `index.js` 行号位移，同步更新了 `docs/refactor-plan.md` 的 6 条引用与
  `docs/check-refs.mjs` 期望表，体检 `verified=103 / unresolved=0`）；
- 新增测试：`test/assembly-watch.test.mjs` **+7 例**（同 root 双会话各得一次、异 root 不受影响、
  root 写入 naming 无 session 不是全局、用户层仍全局、已消费的用户层通知不饿死后来的 root 写入、
  旧式无 root 写入回退到 session 精确匹配、scenario A 在新 root 口径下不回归）；
  `test/route.test.mjs` **+1 例**（真实走 `DELETE /presets?id=&session=a`：同一 root 的 `b` 下一轮
  装配报告 `prompt-change`、同会话只一次、另一 root 的 `c` 无通知）—— 这条钉住的是
  `observeUserAssembly` 真的把 root 传下去了（单测钉不住这层接线）。

### 五、未验证项

- **真机（`http://127.0.0.1:3080`）未验**：按 directive 由负责人在 review 后验收 —— 删除一个已应用
  预设后，在**未选中过该预设**的当前会话发一条消息，应出现装配提示 toast；
- 同一 workspace root 下两个真实会话的并发装配未真机验（单测与 route 级已覆盖）；
- `integration R8` 的 3 个基线失败未修（不属本目标，见 g-090）。

## 172. g-090：integration R8 三个基线失败 —— 宿主 `assemble()` 的 `tools` 边界（2026-11-04，基线 `1e943e7`，隔离工作树 `g-090-att-01`）

### 一、现象与归属判定

`node --test test/integration.test.mjs` 基线 3 红（R8 的 997 / 1034 / 1147 三条），形态是
`actual {sections, contexts, variables, tools: []}` vs `expected {sections, contexts, variables}`，
`operator: 'strictEqual'`。**不是夹具漏加一个字段**：三条都是 `assert.equal` 的**引用同一性**断言
（`assembly === sink.appended` / `seen[0] === assembly`），加 `tools: []` 也修不好。

宿主 `@deepseek-ai/dsh-system-prompt@0.2.2-alpha.2` 的正式契约（`lib/types/index.d.ts`）：
`system-prompt/assemble` 的 payload 是 `PromptPresentation`（sections / contexts / variables），
`assemble()` 返回 `PromptAssembly = PromptPresentation & { tools: ToolSchema[] }`；`lib/index.js`
在瀑布**之后**以 `{ ...transformed, tools }` **重建对象**返回。故「`assemble()` 返回值 === 瀑布返回值」
在该版本下**按构造不成立** —— 这是宿主真实契约变化，不是测试夹具漂移。README 亦明写
presentation listeners 收不到 tools、tools 保持 provider-owned。

### 二、修法（只改测试，host 侧零改动）

- 身份承诺下沉一层：`observeOutermost` 的 observer 在 keeper **外层**，它持有的引用就是 keeper 返回值 ——
  用它做 `assert.equal(seen[0], sink.appended)`，比原来更准确地钉住「没有移动就不复制」；用例 4 补挂 observer。
- 最终值用 `assert.deepEqual(assembly, { ...sink.appended, tools: [] })` 做**完整对象**比较：宿主只多 `tools`，
  其余字段一个字节都不许差；断言强度未降（仍比完整对象，且显式钉住宿主的唯一增量）。
- 插件 host 侧无需改：两个监听器只读写 sections/contexts/variables，`reservedSectionLast` 的
  `{ ...result, sections }` 天然透传其余字段（含宿主将来追加的字段）。

### 三、验证（实跑）

- `node --test test/integration.test.mjs`：**31 例全绿**（改前 28/31）；
- `node --test test/*.test.mjs`：**1080 例全绿**（改前 1077/1080，失败集合逐条同名）；
- `node scripts/verify.mjs`：**6 步 / 0 失败**（改前恒红的 test 步已绿）；
- 负向对照 ①：临时让 `reservedSectionLast` 总返回浅副本 → 恰好这 2 条身份用例红、其余绿；复原归零；
- 负向对照 ②：临时把期望对象多加一个字段（`extra: 1`）→ 1 红，证明 `deepEqual` 未退化为「只比 sections」。

### 四、未验证项

- 只在本机 DSH `0.2.2-alpha.2` 上实测；更低宿主版本（`assemble()` 无 `tools` 时）未回归 ——
  peer 范围 `>=0.2.1-0 <0.3.0-0`，若有受害者需要在旧版本上跑一次；
- 真机未验（本目标纯测试夹具，无运行时面）。


## 173. g-092 阶段 1：8 语言管线就绪（LOCALES 单一真源 + 4 个 locale 生成段 + 英文占位 + 旧宿主降级）（2026-11-04，基线 `dc578ee`，隔离工作树 `g-092-att-01`）

### 一、事实与目标

宿主 `@deepseek-ai/dsh-client-locale` 0.2.2-alpha.2 内置 **8 种界面语言**（`zh`、`en`、`ja`、`es`、`fr`、`de`、`ru`、`pt`，后六种 `fallback: 'en'`），而本插件原先只有 `zh`/`en` 两份词典，其余语言一律回退英文。阶段 1 只做「管线就绪」：8 语言键对齐 + 英文占位 + 生成链/门禁全绿；六语言**精译**留给阶段 2（只替换 JSON 的值，键与行数都不动）。

### 二、改法（关键设计）

- **`LOCALES` 是语言清单的唯一真源**：`scripts/locale-pack.mjs` 扩为 8 项，顺序固定 `zh, en, ja, es, fr, de, ru, pt`（zh/en 必须在前 —— 宿主对象形式要求基线齐全）。**段分组、段文件名、段数、boot 段序号全部由它派生**（`localeSegmentName(groupIndex)` / `LOCALE_GROUPS` / `BOOT_SEGMENT_INDEX`），脚本里没有一处「ja/es 属于 18 段」这类手工映射。
- **一段最多两种语言**：597 键 × 2 = 599 行块 × 2 + 说明 1 行 + 清单 1 行 = **恰好 1200**，正压 §5.1 的每段 ≤1200 预算（不豁免门禁）。于是 locale 生成段由 1 段变 4 段。
- **新段排在 boot 之前**（`18-locale-b.js` / `19-locale-c.js` / `20-locale-d.js`），`00–17` 段坐标一个字节没动；boot 段顺延为 `21-boot.js`（内容只多了 g-092 的注册代码，515 → 537 行）。`client.js` 段真源 15399 → **19021** 行（生成物 19030 行含 9 行头注，约 1004 KB）。
- **boot 段不手写语言清单**：每个生成段末尾由脚本写清单行 —— 首段 `const LOCALE_DICTS = { zh, en };`，后续段 `Object.assign(LOCALE_DICTS, { … });` —— `21-boot.js` 遍历 `Object.entries(LOCALE_DICTS)`。加第 9 种语言 ⇒ 自动多一段、boot 自动顺延（有单测钉住）。
- **注册的兼容阶梯**（`21-boot.js`）：先 `locale.register(NS, { zh, en })` 基线（唯一旧宿主也认的形态，它失败仍算 apply 失败 —— 没有基线就无可降级），再对 `LOCALE_DICTS` 其余语言逐个 `locale.register(NS, name, dict)`、**各自 try/catch**：旧宿主不认单语言形式、或拒绝某个语言 id，只丢那一种语言，插件照常 apply、不白屏。`locale` 服务缺失的既有守卫不变。
- **6 份占位 JSON 逐字节复制 `en.json`**（键序一致、值英文、无 CJK），阶段 2 只替换值。

### 三、落地面（按能力分组）

- 生成链：`scripts/locale-pack.mjs`（多段模型、boot 顺延、`localeBlockOwners` 唯一性、整段规范化渲染与 `--check`）；`src/02-locale.js`（加清单行）+ 新增 `src/18/19/20-locale-*.js`；`src/18-boot.js` → `src/21-boot.js`（注册改造）；`client.js` 重建。
- 词典：`locale/{ja,es,fr,de,ru,pt}.json`。
- 门禁/文档：`test/locale.test.mjs`（+4 用例：段表派生、清单行、非 zh 无 CJK、9 语言自适应）、`test/client.test.mjs`（注册 8 语言 + 2 个兼容座）、`test/client-source.test.mjs`（SEGMENTS 22 段、魔数改派生）、`docs/refactor-plan.md`（§1.3/§5.1 两表、合计/末行从 `client.js` 实测派生）、`docs/architecture-map.md`（22 段表）、`docs/check-refs.mjs`（`CLIENT_TOTAL_LINES` 派生、9 条 boot 段 refs 重锚）、`CONTRACT.md` §22（8 语言契约 + §22.6 注册/降级）、三份 README。

### 四、验证（实跑，详见交付报文）

- `node --test`（包内全量）0 fail；`locale-pack --check` / `client-build --check` / `prepare` / `verify.mjs` / `docs/check-refs.mjs` 全 exit 0。
- 负向对照：手改生成段一行 → `--check` 红；把某个语言块抄进第二个段 → `localeBlockOwners` 红；删除 `src/21-boot.js` → `client-build --check` 红。

### 五、未做 / 留给阶段 2

- 六语言**人工精译**（占位值仍是英文；`ja` 断言写成「占位 == en，一旦替换则必须含日文字符」的阶段钩子，精译后自动收紧）。
- 未新增 6 种语言的 README（仓库仍中英两份）。

## 174. g-092 阶段 2：六语言精译（ja/es/fr/de/ru/pt 各 597 键，只换值不动键）（2026-11-05，基线 `461a6b0`，隔离工作树 `g-092-att-01`）

### 一、做法

- 六个并行子代理各负责一种语言，共用一份术语表（31 个核心术语 + 动作词 + 占位符/标点铁律），以 `locale/en.json` 为基线逐键翻译；**只改值**，键名/键序/键数（597）与块行数一律不动，因此 1200 行段预算的算式不变。
- 收口由主管统一执行：`node scripts/locale-pack.mjs --write` 重建 4 个 locale 生成段与 `client.js`，再跑全量门禁。

### 二、质量门（每条都是自动断言）

- 八份 JSON 键集与键序完全一致（`assertKeyParity`）；每条 `{占位符}` 与 `en` 逐键相同（含 `{prepend: true}`、`{{cwd}}`、`{{…}}`、`#{id}`）。
- 非 `zh` 语言不得含 CJK（含中文标点/全角形式）；`ja` 已翻译的值必须含日文假名或汉字，且不得与 `zh` 逐字相同（防「把中文抄进日语」）。
- `error.*` 消息里的 **API 字面值必须保留英文**（`replace`/`hide`/`append`/`merge` 及 `"section"`/`"text"`/`"order"` 等字段名）——用户是照着消息改调用的；`importModeMerge/Replace` 这类 UI 选项标签则可以本地化。西语首轮把这几条译掉，已返工修正。
- 界面标签引用自洽：`mineModeReplace/Append`、`mineInterpolateSetInherit/SetOff` 本地化后，`mineModeBottomNote` / `mineModeStoredNone` / `mineInterpolateSetNote` / `mineInterpolateInheritedOn` 里引用的必须是**同一译名**（逐语言脚本校验，避免「选项叫 Couvrir、说明说 Cover」）。

### 三、结果

| 语言 | 翻译条数 | 与 en 逐字相同（技术骨架） |
| --- | --- | --- |
| `ja` | 592 | 5 |
| `es` | 589 | 8 |
| `fr` | 588 | 9 |
| `de` | 585 | 12 |
| `ru` | 592 | 5 |
| `pt` | 589 | 8 |

`client.js` 767 KB → **1119 KB**（+352 KB，8 语言同步内联；宿主无文件级 language pack 协议，CONTRACT §14.5/§22.2 已定案，不做懒加载）。

### 四、验证

- `node --test` 1086 例 0 fail；`locale-pack --check` / `client-build --check`（22 段逐字节）/ `prepare` / `verify.mjs` 6 步 0 失败 / `docs/check-refs.mjs` 全绿。
- 附带修掉阶段 1 遗留：`docs/check-refs.mjs` 一条 ref 标签 `18609-15012` → `18609-18612`；`docs/refactor-plan.md` 两处 prose 坐标（`client.js:15213-15216` → `18609-18612`、`test/client.test.mjs:2376-2398` → `2441-2463`）；`test/locale.test.mjs` 过时标题 594/543 → 597/546。

### 五、未做

- 真机语言切换（需重启 `dsh web` 加载新 bundle），按负责人选择留作人工验收。
- 未加 12 术语人工抽检（负责人抽检即可，自动化已覆盖键/占位符/CJK/字面值/引用自洽）。

## 175. g-097：会话输入框工具条的「提示词注入」只读面板（2026-11-11，基线 `4ffba94`，隔离工作树 `g-097-att-01`）

### 一、需求与落点

在会话输入框底部工具条的表情按钮右侧加一个按钮，点击显示当前 session 的系统提示词注入情况。落点：
`conversation.input.left`（`kind: list`、`scope: session`，宿主 `registerComposerBar` 的 children），
`order: 10` 紧跟 `dsh-meme` 的 `order: 5`。面板走 **`shell.overlay`**（frame 级 list，scope=root），**不**是
`conversation.input.overlay`：后者在 composer card 内，会话 active 时 `.composerSeat` 的
`will-change: transform` 会让 `position: fixed` 相对 composer 定位、`.scrollBody` 还会裁剪（评审 BLOCK-1）；
`shell.overlay` 在 composer 外，fixed 重新相对视口。宿主 `.overlayLayer` 是 `pointer-events:none`，所以
scrim 与面板都显式 `pointerEvents: 'auto'`。**不**做 DOM 增强、**不**遮蔽宿主工具条。

### 二、实现

- 数据源复用既有只读 GET：`/prompt-setting/snapshot`、`/overrides`、`/assembly-status`（与状态栏同一
  `composerBarRequestUrls` 构造器），全部 GET，面板不写任何配置。
- 面板四块：①分段清单——`effective.sections` 顺序逐条，含 `index: null` 的未注入项，字符数 = `text.length`
  （不估 token）；段内 meta 与「提示词总览」同口径：覆盖层名走 `layerKey`（用户级/工作区级），状态标签只在
  `action !== null` 时出现（`replace` → 已生效 / `hide` → 已隐藏 / `append` → 追加），原因行只在 `reason !== ''`
  时出现（`colReason` + 原因）——**没有覆盖的 `applied:false` 段不是「未启用」**（评审 BLOCK-2）；
  ②层状态——`composerBarLayerFact` / `mineCoverageOf` 与设置页同口径；③装配结论——`assemblyVerdictOf` /
  `deliveryVerdictOf`，`frozen` 单独一行标段名与原因；④汇总——总段数、总字符数。
- 无 session ⇒ `?session=` 解析为 `null`，零请求并显示「无会话」；快照失败显示可读错误（`loadFailed` +
  `errorText`），输入框不受影响。
- 关闭路径：关闭按钮 / 遮罩点击 / Esc 三路都关闭并把焦点还给输入框
  （`[data-composer-card] [contenteditable="true"]`）；不在输入框上安装任何键盘处理器。
- 卸载可逆：唯一的 document `keydown` 监听在 effect cleanup 里移除，样式全内联，无定时器；`__internals`
  暴露的 seat 订阅也可解除。
- **零新增 locale key**：locale 生成段已恰好用满 1200 行预算（597 键 × 2 语言），新增任何键都会迫使重切
  8 语言段、让全仓 `client.js` 行号漂移；面板文案全部复用既有 8 语言键（`barAssemblyLabel` / `barNoSession`
  / `viewSections` / `colChars` / `mineStatusCoverage` / `presetDialogClose` / `stFrozenSession` /
  `mineLayerDisabledReason` 等），locale 键位对齐门禁保持绿。
- 实现只改 `21-boot.js`（boot 段 605 → 1188 行，≤1200），用 `client-build.mjs --write` 重建产物；
  `__internals.promptInspector` 暴露分段投影 / 总计 / URL / read 降级 / 焦点 / seat 供单测直接断言。

### 三、验证

- `node --test test/*.test.mjs`：**1099** 例 0 fail（基线 1089 + 新增 10 条 g-097 用例；上一版本节误写 1109，
  已按评审 BLOCK-3 订正）。
- `node scripts/verify.mjs`：6 步 0 失败（check-refs / client-build --check / locale-pack --check / prepare /
  check-compat / 全量测试）。
- 负向对照：把 `promptInspectorSectionRows` 改成过滤 `index: null` 后 3 条 g-097 用例转红（7 pass / 3 fail），
  还原后 10/10 绿。
- 文档同步：段真源行数 19089 → 19672；`docs/refactor-plan.md` §1.3/§5.1 表、`docs/architecture-map.md` 段表、
  `docs/check-refs.mjs` REFS 行号、`test/client-source.test.mjs` SEGMENTS 末行同步。

### 四、未做

- 真机截图（按钮位置与红框一致）：需把新 bundle 装进运行中的 `dsh web` 重启加载，留给负责人/supervisor
  人工验收。
- 未新增 locale key（决策见上）；面板文案复用既有键，因此没有新增翻译。

### 五、评审返工（rev-att-001-01 BLOCK → 本 commit）

1. **面板定位**：从 `conversation.input.overlay` 改到 `shell.overlay`（frame 级、composer 外），scrim 与面板
   显式 `pointerEvents:'auto'`（宿主 overlay layer 是 `pointer-events:none`）；按钮仍在 `conversation.input.left`
   order 10。单测同步：面板 slot 名 / pointerEvents / 关闭态零节点 / 卸载清理。
2. **`applied:false` 误标**：不再显示「未启用」；状态标签只在有 `action` 时出现（replace/hide/append →
   已生效/已隐藏/追加），原因行只在有 `reason` 时出现，覆盖层名走 `layerKey`；补「正常段无状态/原因标签」
   与「无覆盖段不得出现未启用」断言。
3. **报告订正**：1099（含新增 10 条），并保留负向对照（过滤 `index:null` → 3 红，还原后 10/10 绿）。

### 六、负责人真机新需求（本轮追加工单）

1. **弹窗居中 + 可拖动**：默认 `left:50%; top:50%; translate(-50%,-50%)` 水平垂直居中；标题栏
   Pointer Events + `setPointerCapture` 拖动，3px 阈值区分点击，拖动期间 `<html>` 加
   `user-select:none` + `cursor:move`（结束/卸载恢复），标题栏里的 `[data-action]`（关闭按钮）不启动
   拖动、点击不被吞；几何抽成纯函数 `promptInspectorClampCenter` / `promptInspectorDragCenter`，窗口
   resize 时把位置钳回可视区；关闭再打开重置居中。
2. **分段展开/收起**：`promptInspectorSectionRows` 保留 `text`；点击行就地展开实际注入文本
   （`pre` + `white-space: pre-wrap` + 限高 160 + 内部滚动），空文本显示 `stNone`；`aria-expanded` +
   `data-section-expanded` / `data-section-text` 可断言；逐行独立、默认全部收起。
3. **注入时间**：优先 `record.notice.at`（毫秒），无 notice 用 `record.lastAssembly.at`，都没有显示
   `stNone`；复用页面既有 `stampOf`（读者时区 `Intl.DateTimeFormat`）把毫秒时间戳格式化；标签复用
   `histPreviewAt`（时间），**零新增 locale 键**（locale 生成段 1200 行预算仍是硬的）。
4. **两层分行**：`装配层` 与 `送达层` 各自独立 `<p>`（`data-inspector-verdict="assembly" | "delivery"`），
   不再用 ` · ` 拼成一行。
- **段结构**：提示词注入面板放在 `18-prompt-inspector.js`（段真源 826 行 / 源文件 827 行；locale 生成段之前），
  locale 生成段随之后移为 `19/20/21-locale-*.js`，boot 段回到最后并合并为 `22-boot.js`（684 行），共 23 段；
  `client.js` 段真源 **19994 行**（`client-build --check` 逐字节一致）。这样 locale-pack 的「新增语言 ⇒ locale 段增长 ⇒ boot 顺延」仍成立
  （第 9 语言 → locale 段铺到 22、boot 顺延 23），`test/locale.test.mjs` 的 9 语言用例全绿。
- **验证**：全量 1103 例 0 fail（1099 + 新增 4 条 g-097 用例）；verify 6 步 0 失败；check-refs 绿；
  负向对照（过滤 `index:null`）仍 7 pass / 3 fail，还原后 10/10 绿。

### 七、复审注记收口（rev-att-001-03 的 7 项）

1. **R1**：`<pre>` 内容区 `onMouseDown` / `onClick` 阻止冒泡——展开后框选复制文本不会触发整行收起；
   补「点击 `[data-section-text]` 后该行仍展开」断言。
2. **R2**：拖动状态从组件 `useRef` 提升到 `promptInspectorSeat.dragState`；`promptInspectorDismiss` 清
   `dragState` 并恢复 document 样式，`promptInspectorOpen` 也清（重开不会被无按键的 pointermove 移动）；
   补「拖动中 dismiss ⇒ 样式恢复、dragState=null」断言。
3. **R3**：CONTRACT §22.1 段序号基座更新为 `19 + groups - 1`，locale 段名 `19/20/21-locale-*`、
   boot `22-boot.js`；并在 §13 末尾新增 §13.11 记录两个客户端 UI 面（`conversation.input.left` 按钮 +
   `shell.overlay` 面板）。**按 CONTRACT 自身结构补记，未虚构 g-086 先例**（该文件确实没有 g-086 条目）。
4. **R4**：`locale-pack.mjs` 注释、`src/README.md`、`docs/refactor-plan.md`（段名/段数/行号）、
   `test/client-source.test.mjs` 文案、`test/prepare.test.mjs` 注释、§1.3/§5.1 表、`docs/check-refs.mjs`
   REFS 行号全部同步；grep 确认无残留 `18 + groups` 公式与 `18/19/20-locale` 引用。
5. **R5**：拖动后断言补 `transform: translate(-50%, -50%)`，锁死「center 坐标 + 平移半盒」语义。
6. **R6**：时间期望改为测试内独立 `Intl.DateTimeFormat` 实现（与页面 `stampOf` 同格式但不同代码），
   不再用被测 `inspector.stampOf` 自证。
7. **R7**：assembly-status 读取失败时时间行显示 `loadFailed`；仅「请求成功但无记录」显示 `stNone`；
   补两态断言。
- **验证**：全量 1103 例 0 fail；`verify` 6 步 0 失败；check-refs 绿；段真源 19994 行（23 段，
  `client-build --check` 逐字节一致）。

- **已知口径借用**：assembly-status 读取失败时，时间行复用 `loadFailed`（该键文案是「快照加载失败」）；在「零新增
  locale 键」约束下没有更贴切的既有键，故保留，验收时按「读取失败」语义理解（NOTES 记录，非未识别缺陷）。

## 176. 版本号 `0.2.6` → `0.2.7`：同步点清单、夹具上移与 pack 复核（g-099，2026-11-13，基线 `b25f579`）

### 一、发布范围与跳版事实

- `main` 停在 `ca9c1b1`（`release(0.2.6)`），`dev` 为 `b25f579`；`merge-base(main,dev) = ca9c1b1`、
  `main..dev` 共 **10** 个提交，**没有**未发布的中间版本号 ⇒ 正常的单 patch 升级。
- 本轮覆盖目标（全部 `delivered`）：g-094（设置面板导航图标）、g-095（插件页元信息/图标）、
  g-096（README powered-by-dsh 徽章）、g-097（输入框工具条「提示词注入」只读面板）、g-098（refactor-plan
  体积表实测订正）。
- npm 上的 `latest` 仍按 `0.2.2`（沿用 2026-10-18 实测值，本轮离线未复测），因此三份 README 只改
  「本仓库为 `0.2.7`」，`latest` 保持 `0.2.2`。

### 二、同步的「本包当前版本」（27 处 / 10 文件，全部改为 `0.2.7`）

| 文件 | 处数 | 说明 |
| --- | ---: | --- |
| `package.json:3` | 1 | 权威源① |
| `index.js:222` | 1 | 权威源② `PLUGIN_VERSION`（与 package.json lockstep） |
| `README.md` | 3 | 徽章 + 安装段 + 文档表 |
| `README_zh.md` | 3 | 同上（中） |
| 包内 `README.md` | 2 | 安装段（中 / 英） |
| `CONTRACT.md` | 6 | §10 export 示例、§13.8 版本节点文案、§14 ping 示例、§17 两个 update-check 示例 |
| `test/stage2.test.mjs` | 2 | `pluginVersion` / `plugin.version` 断言 |
| `test/update.test.mjs` | 4 | `OLD_TARBALL_URL`、npm 文档条目键与 `version`、ping `body.version` |
| `test/install.test.mjs` | 4 | `OLD_TARBALL_URL`、npm 文档条目、夹具规则注释 |
| `test/route.test.mjs` | 1 | `hasUpdate` 注释 |

### 三、随本包版本移动的「更新目标」夹具（`0.2.7` → `0.2.8`，71 处 / 4 文件）

理由同 §169 §三：夹具必须**高于**本包版本，否则 `hasUpdate` 从真翻假，「有更新」族用例整片塌掉。
按出现次数计：`test/install.test.mjs` 30、`test/update.test.mjs` 19、`test/route.test.mjs` 12、
`CONTRACT.md` 10（§17 npm/GitHub 示例的 `latest` / `latestTag` / `tarball` / `releaseUrl` 与 §18 install
示例的 `version` / `tag` / `releaseUrl` / `releaseLink`）。§17 的 npm 示例现在自洽为
`current: 0.2.7` / `latest: 0.2.8` / `hasUpdate: true`。

**替换顺序**（重要）：先做 `0.2.7 → 0.2.8`（夹具），再做 `0.2.6 → 0.2.7`（本包版本）。反序会把刚写上去的
`0.2.7` 再升一次。`test/install.test.mjs:62` 的注释「`0.2.6 → 0.2.7`」经此两步自然变成「`0.2.7 → 0.2.8`」。

### 四、刻意保留 `0.2.6` 的白名单

`grep -rn "0\.2\.6"` 逐条判定后仅剩 **4 处，全部在 `NOTES.md`** 的历史叙述（§169 及其它旧节）；
`CHANGELOG.md` 的 `## [0.2.6]` 段属既成事实，本轮零改动。其余文件 0 处。

### 五、`client.js` 不需要重建

`client.js` / `src/` 无任何本包字面版本号；版本同步不触碰生成物，`node scripts/client-build.mjs --check`
仍逐字节一致（23 段）。

### 六、门禁与 pack 复核

- `node --test test/*.test.mjs`：**1103 pass / 0 fail**；
- `node scripts/verify.mjs`：**6 步 / 0 失败**（check-refs / client-build --check / locale-pack --check /
  prepare / check-compat / 全量测试）；
- `npm pack packages/dsh-prompt-setting` 在临时目录执行：产出 `dsh-prompt-setting-0.2.7.tgz`，包内
  `package.json.version = 0.2.7`，且包内不含 `test/`、`.worktrees/`、`.dsh-graph/`。

### 七、未验证项

- `npm publish` / `git tag` / `git push`：**人工 gate，未做**；
- npm `latest` 未复测（离线，沿用 2026-10-18 的 `0.2.2`）；
- 徽章的 shields.io 在线渲染未目视，只核对源文本。
- `dev` → `main` 的合并在本提交之后由 supervisor 执行，结果见仓库提交历史。

## 177. g-100：DSH 0.2.3+ 单路径迁移（插件 0.3.0）（2026-11-23，基线 `5d62fbf`，隔离工作树 `g-100-att-01`）

### 一、这次要解决的是「加载后真正的坏」，不是 404

`~/.dsh/profiles/web/package.json` 的 `dsh.profile.bundles` 不含本插件（依赖仍是 link），所以升级到
`0.2.3-alpha.2` 后插件**根本没被 import**：`/prompt-setting/*` 全 404、`plugin_manager` 无条目。本轮按负责人
约束**不碰**真实 profile；恢复 bundle 行是负责人的动作。恢复加载后真正要适配的有三类：

1. `system/message` 从「整段提示词」变成按来源的增量章节（`source.sections[]` + `contentIndex` /
   `noticeIndex`）；无变化不发消息；重试/压缩只在重建时写 head；
2. 瀑布返回结果会被服务按 `order` 重排，effective `complete` 段被还原为注册原文；数组位置与
   「保留段排最后」承诺失效；
3. `connection.requestRejection` 已删除（改 `connection.admit`），`webServer.register` 新增 `auth`
   且默认 `required`；旧 fence 的调用会在 handler 内同步抛 TypeError，载体兜底 400 + warn。

### 二、实测到的 0.2.3 形状（写进代码前先验证）

- `SystemPrompt` 现在 `static inject = ['sessionProjections']`。**集成测试原先全部红**的第一因不是我们的
  代码，而是测试 harness 只 `ctx.plugin(SystemPrompt)`、没提供 `sessionProjections`：服务从未激活，
  `ctx.get('systemPrompt', false)` 是 `undefined`，27 个 integration 用例在 `service.assemble` 处就 TypeError。
  在 harness 里 `ctx.provide('sessionProjections', stub)` 后，其余失败才暴露出真正的语义差异。这一点值得
  记住：**「集成测试红」不等于「插件坏」**，先确认宿主服务是否满足 `static inject`。
- `assemble(context)` 返回 `{sections, contexts, variables, tools, systemUpdates}`；`sections[]` 恒带
  `order: number`，只有声明过 `complete` 的段才带该字段。`systemUpdates` 是函数（无 session 时返回 `[]`）。
- 瀑布后：`presentation.sections = [...transformed.sections].sort(comparePromptSections)`；若**注册层**有
  effective `complete`，`presentation.sections = [completeSection]`（注册原文）。多个**注册** complete 会让
  `assemble()` 直接抛错；但 listener 可以在瀑布里再加一个 complete，于是结果可能带多个 `complete: true`
  ——本轮把它做成独立错误态 `multipleComplete`。
- `comparePromptSections` 用 `order` 升序、同 order 按 name 代码单元序。`order` 缺失会得到 `NaN` 比较，
  不抛错但顺序不确定，且投影 schema 要求 number ⇒ append 必须自己造数值 order。

### 三、8 处改动的落地方式与理由

1. **trust fence**：`rejected()` 只保留「`connection` 服务不存在 ⇒ 503 fail-closed」；路由注册显式
   `auth: 'required'`。载体在 handler 之前跑 `webserver/authorize`（Connection 监听并返回
   allow/deny），所以未认证请求根本进不了 handler。**不再调用** `requestRejection`；测试用的 Connection
   替身故意只有 `admit`，这样回归会以 TypeError 立刻暴露。
2. **hide**：`applyOverrides` 把 `splice` 改成 `output[at] = {...section, text: ''}`。0.2.3 的 admission
   对「已准入段被省略」不产生撤回事件；只有空正文才会生成来源关联的 retirement notice。`buildEffective`
   的判定同步改成 `section.text === ''` 即 applied。
3. **append order**：新增 `appendedOrderAt(sections, index)`：两侧都有 order 取中点，只有一侧就 ±0.5，
   都没有（旧测试替身）退回 index。永远有限数值，JSON 往返仍是 number。
4. **删除 keeper**：删 `keepReservedLastHandler`、`reservedSectionLast` 与其注册；`CUSTOM_SECTION_ORDER`
   的文档改成「相对已注册 order 的最后」，不再承诺绝对最后。相关 integration R8 用例重写为
   「order 大者最后；插件不搬任何数组位置」。
5. **交付判定**：`core/assembly-watch.js` 增加 `committedEvents`（有界）并每次重折；`committedMatches`
   把 notice 的 `expectedText`/`expectedDigest` 与**已提交文本**比较。`system/message` 到达时先折叠再判定；
   `step/end`/下一次 `pre-step` 时若 committed 匹配 ⇒ `delivered` + `basis:'committed'`，只有已知不匹配才
   `unconfirmed`。`textMatched` 可为 `null`（看不到 committed 状态），不猜。
6. **快照/面板**：新增 `core/committed.js`（按 `projection.ts` 的规则折叠 sections/reset/retired/legacy），
   snapshot 增加 `committed`、`contexts`、`completeSections`/`multipleComplete`/`probeCrossCheck`；
   `assembly-status` 增加同样的 committed 与 basis 字段。客户端面板新增三块只读视图。
7. **complete**：`detectFrozen` 先看 effective sections 的 `complete` 字段，探针存活性作为
   `probeCrossCheck`；`completeFlags` 优先用该字段。
8. **manifest**：peer 与 `engines.dsh` 均为 `>=0.2.3-0 <0.3.0-0`；版本 0.3.0；inject 删除
   `dsh-client-runtime`（全库无此包），补 `dsh-client-ui-primitives`（客户端实际 `require` 的静态库）。

### 四、locale 布局为什么从「2 语言/段」改成「1 语言/段」

面板新增 13 个词条后是 610 键/语言。原先 2 语言/段 = 2×612 行 + 2 行头注 > 1200 行预算（`client-source`
与 §5.1 都硬性 ≤1200）。`locale-pack.mjs` 的 `LOCALES_PER_SEGMENT` 本来就是参数，改成 1 后每段约 614 行，
段名/段数/boot 序号全部由 `LOCALES` 派生：`02-locale.js` + `19`–`25-locale-*.js`，boot 由脚本自动顺延为
`26-boot.js`（`relocateBootSegment`，无需手工改名）。`§5.1` 表、`client-source` 的 `SEGMENTS` 与
`refactor-plan` 的行号锚点按新产物重算。

### 五、验证与没验证的

- `node --test test/*.test.mjs`：1123 pass / 0 fail（含新增 `test/committed.test.mjs`、watcher 五类序列、
  hide/order/complete/multipleComplete/committed host 测试与面板测试）。
- `node scripts/verify.mjs`：见本轮交付证据（check-refs / client-build --check / locale-pack --check /
  prepare / check-compat / 全量测试）。
- 真机：用 `DSH_HOME=$(mktemp -d)` + `--from-default-profile web` + `plugin add file:` + `--port 3199`
  验证 `/prompt-setting/ping` 为 401（不是 404/400）、`plugin_manager` 条目的 `fiberPhase=active`；
  **没有**改负责人 `~/.dsh/profiles/web`。真机结果与遗留风险见交付回报。
- 未验证：npm 发布 / tag / push（人工 gate）；真实 `~/.dsh` profile 的 bundle 行恢复（负责人动作）；
  真机上的「面板目视」证据若本轮环境不允许起服务，则在回报中明确标注未完成，不写成已完成。

## 178. g-100 返工：历史会话与重启后的装配状态可见（2026-11-23，基线 `1a89e37`，隔离工作树 `g-100-att-02`）

### 一、现象与根因

负责人真机：**历史会话**（插件挂载前已存在）的输入框上方状态栏与「设置页 → 高级 → 装配状态提示」显示
「暂无」；即使在该会话发消息、交付已发生也不更新。重启 `dsh` 服务后同样「暂无」。

根因是状态栏只读 `record.notice`：`notice` 仅由 `first-assembly` / `after-save` 两类关键节点产生，历史
会话两者都不触发，于是 `notice` 恒为 null；而 `record.lastAssembly` 当时只有 `{at,digest,length,configured}`，
没有装配/交付 verdict，客户端即使读到也无法渲染。会话日志里的 committed（`system/message` 折叠）一直
存在，但没有任何界面消费者。

### 二、改动（单一优先级链，两个界面共用一套函数）

1. **host `core/assembly-watch.js`**：`record.lastAssembly` 扩展为
   `{at,digest,length,configured,assemblyState,deliveryState,deliveryBasis,textMatched,name,turn,step,surfaceOp}`。
   每次 `observeAssembly` 写入（含「无变化」轮次）；由该 step 自己的 `system/message` 或 `step/end` 结算：
   committed 文本 digest 匹配 ⇒ `delivered`（本步无消息时 `basis:'committed'`；事件确实携带本段时
   `basis:'system-message'`），已知不匹配才 `unconfirmed`；看不到 committed 时本轮边界前保持 `waiting`、边界后收敛 `unknown`（§179 的新状态机已取代本节此处的表述）。
   下一次 `agent/pre-step` 同时给上一轮补 tag / 兜底结算。
2. **纯读兜底**：`status(sessionId, {committedText})` 仅在返回的**副本**上结算仍 `waiting` 的最近一轮——
   历史/重启会话的第一轮无变化、不会产生 `system/message`，本 mount 的 fold 无从判断，而路由每次都会把
   会话日志折叠成 `committed`，把该段文本传进来即可判定。record 在边界前保持 `waiting`、边界后收敛 `unknown`；后续事件仍拥有真实结论（§179）。
3. **`index.js`**：`GET /assembly-status` 先 `committedViewFor` 再 `status(..., {committedText})`，仍是纯读，
   不新增每次读盘/每次装配的 IO（committed 折叠本来就在这次请求内做）。
4. **客户端**（`src/04-helpers-a.js` 共享、`src/10` 设置页、`src/16` 状态栏、`src/17` 签名）：优先级
   `notice → record.lastAssembly → committed.sections.length > 0 → 旧空态`。状态栏一格显示
   「最近一轮 · <短词>」，tooltip 给出两层完整句与 basis；「高级」块新增
   `data-region="assembly-last-round"`，历史/重启句为 `data-assembly-note="history-committed"`。
   同一套判断函数被两处调用，避免两套措辞。
5. **设置页刷新**：高级块的 follow-up 读从「仅 notice waiting」扩为三种（notice waiting / 最近一轮
   waiting / 历史态），历史态最多 8 次 × 2.5 s ≈ 20 s 后停止，避免对安静会话无限轮询；发消息后下一次
   读即进入实时观察。状态栏沿用 g-089 的 session-status tick + 20 s 兜底。
6. **locale**：新增 7 键（`assemblyLastTitle` / `assemblyLastAssembled` / `assemblyLastEmpty` /
   `assemblyLastBasis` / `assemblyHistoryCommitted` / `barLastSummary` / `barHistoryCommitted`），8 语言
   同步，617 键/语言；`test/locale.test.mjs` 的基准数与 `ja` 的「必须含日文」门禁同步更新（`ja` 用
   「（基準: …）」）。

### 三、不持久化（负责人明确选择）

只用**会话日志恢复「已提交」**，不新增任何磁盘持久化：不写观察记录、不新增状态文件，`assembly-status`
读多少次都不产生写。重启后 `record` 为 null 是预期行为；页面显示「历史已提交 N 段（来自会话日志）；
本轮送达未观察」，**禁止**伪装成实时观察。`route.test.mjs` 新增用例断言连续两次读取 payload 完全相同、
且临时 `home` 目录的文件集合不变。

### 四、验证

- `test/assembly-watch.test.mjs` +5：历史会话最近一轮 + committed 兜底（且读不改 record）、未变化轮次
  `delivered`/`basis:'committed'` 且 notice 数不变、变化轮次 `system-message`、空段不造假、三态与纯读。
- `test/route.test.mjs` +2：重启 mount（record null + committed）→ 发一条消息（无 `system/message`）后
  返回最近一轮 `delivered`/`committed`；纯读无写盘。
- `test/client.test.mjs` +2：高级块三态与「notice 优先」、状态栏最近一轮/历史已提交/暂无。
- `node --test test/*.test.mjs`：全量 0 fail；`node scripts/verify.mjs`：6 步 0 失败。
- 真机：临时 `DSH_HOME` + `--port 3199` 验证挂载与路由；重启场景与 UI 目视证据见交付回报（若本轮环境
  不允许起服务/无浏览器自动化，如实标注未完成）。

### 五、残余与未验证

- 「最近一轮」是**本 mount** 的观察：重启后未发消息前不存在最近一轮，页面只能显示会话日志的已提交段，
  这是设计选择，不是缺陷。
- 交付层仍不声称 HTTP 请求真的发出（与 §21 既有口径一致）。
- 空插件段（未配置 Prompt）的轮次在边界收敛为 `not-applicable`（§179 的新状态机；本节早先写作「保持 waiting」），界面显示未装配，不伪造 delivered。

## 179. g-100 att-002 返工：最近一轮的终态与有界 follow-up（2026-11-23，基线 `ab3c2f8`，隔离工作树 `g-100-att-02`）

独立评审对 `ab3c2f8` 判 BLOCK，两项阻断都在「状态机缺终态」与「客户端轮询无上限」上。本轮保持其余设计，
只修这两处并补测。

### 一、BLOCK 1：waiting 会无限悬挂

- **现象**：空插件段（未配置 Prompt）或 committed 不可见时，`lastAssemblyMatches` 恒为 `null`，
  `deliveryState` 永远停在 `waiting`；而每次装配又把它重置为 `waiting`，页面因此永远显示「等待」。
- **原理**：`waiting` 的语义是「本轮尚无证据、边界未到」，不是「永远不会有证据」。后两种情形在
  **轮次边界**（该轮 `step/end`，或下一次 `agent/pre-step`）之后已经不可能再获得证据，必须收敛为终态；
  否则状态机里就有一个没有出边的节点。
- **修法**：新增 `settleLastAtBoundary(last, matched)`，在边界处统一结算：
  - `assemblyState === 'empty'` → **`not-applicable`**（没有可送达内容）；
  - `matched === null`（本 mount 看不到 committed 段）→ **`unknown`**；
  - `true` / `false` → `delivered` / `unconfirmed`（不变）。
  每次装配仍重置 `waiting`（新轮次无证据），但边界一定会结束它。`status()` 读**不改 record**：
  非空 `waiting` 原样返回（真正在飞行中）；`not-applicable`/`delivered`/`unconfirmed` 为终态；
  只有 `unknown` 会在**返回的副本**上被会话日志的 fold 重新打开（历史会话的路由兜底）。
- **不改读语义的理由**：若读时用旧 committed 结算 `waiting`，就会把「本轮尚未结束」伪造成
  `delivered`——这正是 §21.3 禁止的「读不产生结论」。所以读只收敛永远无法证明的形状（空段读时也转
  `not-applicable`），等待中的轮次交给边界事件。
- **断言**：空段在 step/end 与 pre-step 两种边界都收敛 `not-applicable`；committed 不可见收敛
  `unknown`；每次装配重置 `waiting` 且每个边界结束后不再悬挂；`unknown` 可被路由 fold 重开为
  `delivered`；「另一来源的 system/message」使 committed 匹配时 `basis` 为 `committed` 而非
  `system-message`（`eventCarriesSection` 分支）。

### 二、BLOCK 2：客户端 follow-up 无上限

- **现象**：`assemblyFollowUpPlanOf` 的 `lastWaiting` 只要 `deliveryState === 'waiting'` 就 `follow`，
  不区分空段，也不计入窗口；高级 tab 打开且空段时每 2.5 s 无限重读。
- **原理**：follow-up 的价值是「再读一次可能拿到新证据」。空段与不可读 committed 永远不会有新证据；
  其余等待情形也应有上限，否则安静会话会被一直轮询。
- **修法**：`followUpPlan` 只对「`assemblyState === 'assembled'` 且 `waiting` 且存在可读 committed
  视图」的最近一轮 follow；历史态（`record === null` + 会话日志有段）与 notice waiting 也全部并入
  **同一个** `ASSEMBLY_HISTORY_POLL_LIMIT`（8 次 × 2.5 s）窗口，满 8 次即停。缓存的答案记
  `follow`：切 tab/reload 时只有「仍想获得证据」的答案会重新开窗，终态答案沿用 g-073 R3 的复用。
  纯函数通过 `__internals.assemblyAside.followUpPlan` 暴露。
- **断言**：空段 waiting 不 follow；assembled+waiting（committed 可读）在窗口内 follow、满 8 次停；
  committed 不可读不 follow；历史态 follow 且共享窗口；notice waiting 也受同一上限；组件级：waiting
  答案切走再切回会重新读取，终态答案复用缓存（请求数不变）。

### 三、文案与文档

- 新增 3 个 locale 键（8 语言，620 键/语言）：`assemblyDeliveryNotApplicable`、
  `assemblyDeliveryUnknown`、`barSummaryUnknown`；「等待」只用于 `waiting`。
- CONTRACT §21.1/§21.3/§21.5 更新，新增 §21.8「最近一轮状态机」；README 中英补充终态与有界窗口；
  `test/locale.test.mjs` 基准数与段坐标随产物重算。

### 四、验证

- `test/assembly-watch.test.mjs` 57 pass（新增/改写 6 条）；`test/client.test.mjs` 401 pass（新增 3 条，
  含 follow-up 纯函数与切 tab 重置）；`test/route.test.mjs` 116 pass。
- 全量 **1149 pass / 0 fail**；`node scripts/verify.mjs` 6 步 0 失败。

## 180. g-100 att-002 收尾：残项微修（2026-11-23，基线 `39bf3de`，隔离工作树 `g-100-att-02`）

增量评审 PASS，另点名 7 条非阻断残留；本轮只修其中 1–5 与 6（JSDoc），不动 `src/13-page-a.js:905-911`。

1. **CONTRACT §22 键数与行数**：旧值（617 / 619 / 566+51）统一为 **620 键 / 569 词条 + 51 error /
   624 行**；Revision 59 的句子补上 B1 轮新增的 3 个终态键（`assemblyDeliveryNotApplicable`、
   `assemblyDeliveryUnknown`、`barSummaryUnknown`），数据文件与测试此前已正确，只改契约文字。
2. **architecture-map 入口函数行号**：按当前真源逐条重算（段区间/行数已对，函数列漏更新），44 处更新，
   例如 `editGate` 3313、`renderStatusLine` 5152、`planAssemblyToasts` 6759、`ComposerAssemblyBar`
   13113、`useComposerBarLiveRead` 14306、`safeT` 2226（评审示例值比真源小 1，以真源实际行为准）。
3. **NOTES §178 旧句**：三处「保持 waiting / record 保持 waiting」改为边界前 waiting、边界后
   `unknown`/`not-applicable`，并注明由 §179 取代，避免与 §179 自相矛盾。
4. **补测**：非空 `waiting` 轮次在传入匹配的 `committedText` 时 `status()` 仍返回 `waiting` 且 record
   不变（读不结算在飞行中的轮次）；边界后由 `step/end` 结算。
5. **统一结算判定**：`settleLastAtBoundary(last, matched, basis, boundary)` 现在同时服务边界与同 step
   `system/message`。空段即使 complete/rebuild 消息为本段写入空文本块（digest 相同），也判
   `not-applicable` 而非 `delivered`；`system/message` 的 `matched === null` 仍保持 `waiting`（本 step
   可能还有证据），边界才收敛 `unknown`。补对应用例。
6. **`lastAssemblyView` JSDoc**：改为现状（`committedText` 只重开 `unknown`；非空 `waiting` 原样返回）。

验证：`client-build --check` ok；`verify` 6 步 0 失败；全量 **1151 pass / 0 fail**。

## 181. g-100 att-002 resume 时序：历史会话首读不可用与有界重试（2026-11-23，基线 `7627f6f`，隔离工作树 `g-100-att-02`）

### 一、现象与根因（已按源码确认）

负责人重启后在 dev 真机复验：只有当前打开的这个会话显示「历史已提交 24 段」，点开其它历史会话仍显示
「暂无」；那些日志里确实有 21–23 个 `source.sections`。

根因是 **resume 时序**：`committedViewFor` 读 `ctx.sessions.get(sessionId)`，而
`@deepseek-ai/dsh-session` 的 `SessionStore.get()` 只返回 store 里的 live session
（`dsh-session/src/index.ts`）；Web 控制器打开历史会话走**异步 resume**，在它完成前 session 不在 store。
于是首次读返回 `available:false`（旧 reason「the session is not in the store」）；高级块原先的
`historyOnly` 要求 `committedCount>0`，首读不成立 → 不再重读，之后没有事件（未发消息）→ 一直「暂无」。
状态栏有 20s 兜底轮询，但用户不会等。

### 二、修法

1. **结构化原因码**：`committedViewFor` 的不可用视图新增 `code`（`no-session` / `no-service` /
   `not-in-store` / `fold-failed`）与 `available` 并列，route 与 snapshot 自动透传；只有
   `not-in-store` 是可重试的瞬时态（契约 §2.2a、§21.9）。
2. **高级块**：`assemblyFollowUpPlanOf` 增加 `historyPending = record===null &&
   committed.available===false && committed.code==='not-in-store'`，与 notice/latest/history 共用同一个
   `ASSEMBLY_HISTORY_POLL_LIMIT`（8×2.5s）窗口；resume 完成后首次读到 `available:true` 且有段即显示
   「历史已提交 N 段」；窗口耗尽仍不可用则停。
3. **状态栏**：新增纯函数 `composerBarHistoryPendingOf(result)` 与 Session 级重试链
   （`book.historyPolls` 上限同 8，2.5s 间隔，hidden 不排、切 Session 重置、cleanup 清 timer）；
   既有 20s 兜底轮询保留。不新增事件订阅（宿主 `api-session/added` 是 server 侧 emit，客户端插件没有
   可靠订阅通道；按评审「没有就只用有界窗口」处理）。
4. **诚实显示**：不可用时高级块 `data-assembly-note="history-unavailable"`、状态栏
   `barHistoryUnavailable`，都带 Host 的 `reason`；不再用裸「暂无」，也不伪造 committed 段。窗口耗尽
   仍显示「不可用（原因）」。
5. **locale**：+2 键（8 语言，622 键/语言）：`assemblyHistoryUnavailable`、`barHistoryUnavailable`。

### 三、测试

- `route.test.mjs` +2：可变 sessions 替身模拟异步 resume（第一次 `record:null, available:false,
  code:'not-in-store'` → resume 后 `available:true` 且有自定义段）；无 sessions 服务时 `code:'no-service'`
  且不等于 `not-in-store`。
- `client.test.mjs` +2：`followUpPlan` 的 `historyPending`（窗口内 follow、满窗停、no-service/
  fold-failed 不 follow、无 committed 不 follow）；`composerBar.historyPendingOf`（失败读/终态 code/
  已有 record 不重试）；不可用文案与原因（高级块与状态栏），且不出现 no-record / 最近一轮。
- 段坐标、§1.3/§5.1、architecture-map 与文档引用随产物重算。

### 四、验证

`client-build --check` ok；全量 1155 pass / 0 fail；`verify` 6 步 0 失败（最终提交状态复跑）。
真机见交付回报（临时 profile 下两个历史会话的 `not-in-store` 首读证据；resume 完成后的 UI 目视受
无浏览器自动化限制，由 route 模拟 + 用户真机确认）。

## 182. g-103：Session 同步读取接口弃用兼容（2026-12-05，基线 `cbc15ab`，dev 分支）

### 一、背景

DSH `0.2.3-alpha.3` 起把 `Session.eventAt()` / `snapshotEvents()` / `ownEvents()` 标记为弃用
（新代码禁止调用；实现仍保留）。`committedViewFor()` 直接调用 `session.eventAt(seq)`，属弃用面。
替代路径是 `session.readonlyView(): ReadonlySessionData`（其 `eventAt` 未弃用，属数据层 API）。

### 二、修法

`committedViewFor()` 做能力探测：优先 `session.readonlyView().eventAt(seq)`；没有该方法
（0.2.3 早期 alpha / 旧版）时回退 `session.eventAt(seq)`；两者都缺时按空集合折叠，不抛错、
不新增错误码。`surface.systemNodes` 与折叠逻辑不变。契约 §2.2a 补读取路径说明。

### 三、测试

`route.test.mjs`：`sessionsWith()` 双形态化（`directReader` / `dataView` 开关 + 调用计数），
新增 1 条三路径用例：readonlyView 优先（eventAt 计数为 0）、回退 eventAt、两者皆无时
`available:true` 且空集合；两条读取路径的 committed 折叠结果 deepEqual。

### 四、验证

`route.test.mjs` 119 pass / 0 fail；`node packages/dsh-prompt-setting/scripts/verify.mjs` 6 步 0 失败。

## 183. g-104：DSH 0.3 线重新声明（`>=0.2.3-0 <0.4.0-0`）与 0.3.0-alpha.1 运行时审计（2026-12-12，基线 `dc88294`，隔离工作树 `g-104-att-01`）

### 一、现象与根因

负责人环境升到 DSH **0.3.0-alpha.1** 后，本插件**整体没有加载**：终端
`skipping profile bundle "dsh-prompt-setting"`，设置页没有 Prompt 分区，路由 404。

根因在**声明**，不在代码：平台启动门禁（`@deepseek-ai/dsh-app-boot@0.3.0-alpha.1`
`src/plugin-compatibility.ts`）对每个 profile bundle 先读 manifest：**有 `engines.dsh` 就只看它**
（`peerDependencies` 被忽略），用 `semver.satisfies(runtime, range, { includePrerelease: true })`
判定；不满足就把整行 `disabled` 并打印上面那条，**插件一行代码都不会被 import**。本插件声明
`>=0.2.3-0 <0.3.0-0`，而上界 `<0.3.0-0` 按 semver 排除整条 0.3 线（含全部 0.3.0 预发布），于是
`0.3.0-alpha.1` 被判不兼容。同 profile 的 dsh-graph / dshmarket 靠 `~/.dsh/profiles/web/compatibility.json`
的**逐版本豁免**才能加载；本插件没有、也不应该加豁免（豁免是运行时覆盖，不是声明），正确修法是重新声明
并实测。

**为什么下界保留 `0.2.3-0`**：审计（§三）证明 0.3.0 对本插件的全部调用面是**改动或超集（只增字段）**，
没有任何一处旧路径被移除；插件自 g-100 起本来就是**单路径**（0.2.3 准入模型，无旧运行时分支），所以同一条
代码路径同时覆盖 `0.2.3+`、`0.2.x` 与 `0.3.x`。若审计发现 0.2.x 需要独立代码路径，才会按实际支持面收紧
下界——实际没有发生。

### 二、新范围与单一真源

| 文件 | 内容 |
| --- | --- |
| `package.json` | `engines.dsh` 与 `peerDependencies['@deepseek-ai/dsh']` 均为 `>=0.2.3-0 <0.4.0-0` |
| `index.js` | `DSH_PEER_RANGE_FALLBACK` 逐字相等；注释重写（0.3 线为何放行、上界为何仍在、`-0` 为何必需） |
| `core/compat.js` | 模块头注释同步为新范围与新上界语义 |
| `test/boot.test.mjs` / `test/host.test.mjs` | 范围行为表与 manifest 正则同步（见 §五） |
| `scripts/check-compat.mjs` | 上界外示例与文案改为 `0.4.0-0` / 「0.4.0 及以后」 |

上界取 `0.4.0-0`（`0.4.0` 元组的**最小 prerelease**），与旧上界同一手法：放行整条 `0.2.x` / `0.3.x`，
排除下一个 minor。**刻意不用两条 `||` 分支**（`>=0.2.3-0 <0.3.0-0 || >=0.3.0-0 <0.4.0-0`）：行为等价但
形状断言会失去「恰两个 comparator」这条护栏，且两分支并存会掩盖「0.3 线是否真的被放行」。

**门禁同款实测**（一次性只读脚本放 `/tmp`，不进仓库；用 dsh 依赖树里的 `semver@7.8.6`，逻辑与
`plugin-compatibility.ts` 的 `satisfies()` 逐字一致）：

| 版本 | 判定 | 期望 |
| --- | --- | --- |
| `0.3.0-alpha.1`（本机运行时） | true | true |
| `0.2.3-alpha.2`（0.3.0 版适配运行时） | true | true |
| `0.3.0-0` / `0.3.0` / `0.3.9` | true | true |
| `0.4.0-0` / `0.4.0` | false | false |
| `0.2.2` | false | false |

单行证据：`evidence: gate=ok runtime=0.3.0-alpha.1 in=0.3.0-alpha.1/0.3.0-0/0.2.3-alpha.2 out=0.4.0-0/0.4.0/0.2.2`

### 三、0.2.3 → 0.3.0-alpha.1 运行时审计（差异 → 影响 → 处置）

对照已安装的 `0.3.0-alpha.1` 源码/类型逐项核对本插件**实际使用的**面：

| # | 面 | 0.3.0-alpha.1 实测 | 影响 | 处置 |
| --- | --- | --- | --- | --- |
| 1 | 平台启动门禁 | `engines.dsh` 独占判定 + `includePrerelease`；不满足则整条跳过 | **破坏**：旧上界让插件在 0.3 上根本不加载 | 重声明范围（本轮唯一行为变更） |
| 2 | `webServer.register({kind:'prefix',path,auth,handler})` | 同签名；仍返回移除路由的 disposer；`WebAuthPolicy` 仍 `anonymous/required/deny` | 无 | 不改 |
| 3 | `connection` 服务 | 仍由 `dsh-client-connection` 的 host 半边 `super(ctx,'connection')` 提供 | 无 | 不改（缺失时仍 fail-closed 503） |
| 4 | `systemPrompt` 服务与 `systemPrompt.section(section)` | 服务名不变；`section()` 仍返回 disposer；`PromptSection` 只**新增** `retirement`/`replacement`/`complete`，`name/order/text/interpolate` 不变 | 无 | 不改（保留段 `order:1000000`、`interpolate:false` 仍合法） |
| 5 | `system-prompt/assemble` 瀑布 | 仍是 `(assembly, context, next)`；`PromptPresentation` 仍 `{sections,contexts,variables}`；`AssembleContext` 只**新增** `session`，`agent`/`scope` 仍在（`assembleContextFor()` 仍返回 `{agent, session, scope: agent}`） | 无：`sessionIdOf()` 读 `context.agent.id` 仍成立；工作区层解析路径不变 | 不改 |
| 6 | `agent/pre-step` 瀑布 | 事件声明 payload 含 `agent`；实现里 `agentEvents().waterfall` 用 `fused()` 把 `agent` 注入 payload 再分发（源码核对，不是类型推断） | 无 | 不改 |
| 7 | `session/event` / `session/disposed` | 事件名与参数 `(session, event)` / `(session)` 不变；`system/message` 的 `source.sections/complete/reset` 与 `request/header.reason` 取值不变 | 无 | 不改 |
| 8 | `sessions.get(id)` + `readonlyView().eventAt()` + `surface.systemNodes` | 三者都在；`readonlyView()` 的数据视图 `eventAt` 仍未弃用（g-103 的双形态读取继续成立） | 无 | 不改 |
| 9 | 可选服务 `agents` / `workspaceRegistry` / `profileContext` / `pluginManager` | 服务名与调用面不变：`agents.get(id)`、`registry.list()` + `workspace.sessionIds`、`pluginManager.installBundle(spec,{enabled,requestId})` / `cancelInstall(id)` | 无 | 不改 |
| 10 | 客户端 inject 四包 | `dsh-client-ui-primitives` / `dsh-client-connection` / `dsh-client-locale` / `dsh-client-ui-settings` 均在；primitives 仍导出 `Button`/`Input`/`Tag`/`Toast`/`writeClipboard`/`IconFolderOpenRegular`/`IconFolderCloseRegular`/`IconTriangleRightFillRegular`（`icons/index.tsx` 的 `export *`） | 无 | 不改 |
| 11 | 槽契约 | `settings.section`（`id`/`order`/`label` 支持惰性 thunk/`locale`/`inject` 都在）、`settings.section.icon`、`shell.overlay`、`conversation.input.dock`、`conversation.input.left` 都在 0.3.0 的 `SlotMap`；`slots.register(options, component)` 仍返回 disposer | 无 | 不改 |
| 12 | locale 面 | `ctx.locale` 仍提供 `bind` / `register(ns, dicts)` / `register(ns, lang, dict)` / `subscribe` / `getSnapshot().revision` | 无 | 不改 |

**结论：0.2.3 → 0.3.0-alpha.1 未发现与本插件相关的破坏性差异，无需行为适配**；唯一的「破坏」是声明本身。
审计口径是「本插件调用到的面」，不是 DSH 0.3 的全部变更面——`subagents.getProvider` 等在 0.3 被改名/替换
的接口与本插件无关（dsh-graph 自己的兼容问题）。

### 四、真机验证（隔离 profile + 独立端口 + headless Chrome/CDP）

配方沿用 §24.6 / §177 的做法，**不碰负责人真实的 `~/.dsh/profiles/web`**：

```sh
VERIFY_HOME=$(mktemp -d)                      # 只在这条命令的环境里用，不 export
DSH_HOME="$VERIFY_HOME" dsh --profile g104 --from-default-profile web --dump-config >/dev/null
DSH_HOME="$VERIFY_HOME" dsh plugin --profile g104 add /ABS/PATH/.../packages/dsh-prompt-setting
DSH_HOME="$VERIFY_HOME" dsh --profile g104 --port 3199 --host 127.0.0.1 --no-open
```

- **启动终端只有一行** `dsh web: http://127.0.0.1:3199/?token=…`；
  `grep -niE "skipping|error|fail|incompatible|pending|apply"` 对该日志**无命中** —— 没有 skip、没有
  import/pending/apply 报错。
- **路由**：裸 `curl /prompt-setting/ping` → `401`（载体在 handler 前拒绝，符合设计）；带 token cookie →
  `200`，body `{"ok":true,"plugin":"dsh-prompt-setting","version":"0.3.0",…,"clientRenderer":"primitives","launchKind":"cli"}`。
- **设置页**：导航里出现「Prompt 管理」并打开；标题行 `Prompt 管理 v0.3.0`，状态行
  `覆盖引擎: 已挂载 / 所选会话未冻结 / 构建戳: 与宿主一致`。六个一级 tab（我的 Prompt / 我的预设 /
  提示词总览 / 版本历史 / 备份与恢复 / 高级）逐个点击，`aria-selected` 与面板内容都随之切换。
- **注入面板四 tab**（分段 / 已提交（committed）/ 运行时上下文（contexts）/ 累计 system/message）逐个点击
  均切换，且各自渲染不同内容。
- **客户端渲染分支 = `primitives`**：`[data-plugin="dsh-prompt-setting"][data-renderer]` 的
  `data-renderer="primitives"`、`data-build="9a8342b3"`、`data-plugin-version="0.3.0"`；ping 的
  `clientRenderer` 同为此值（说明 primitives 的静态导出在 0.3.0 上真的可用，不是静默降级）。
- **写路径**：`PUT /prompt-setting/overrides`（user 层、保留名 `prompt-setting:custom-prompt`、
  `action:"replace"`）→ 快照 `effective.sections` 中该段 `applied:true`、`origin:"registered"`、
  `overrideLayer:"user"`；随后 `DELETE ?name=…&layer=user` 复原。
- **清理**：临时 `dsh`（3199）与 headless Chrome（9223）已 kill，`lsof` 确认无残留监听；临时
  `DSH_HOME` 在 `/tmp`，不在仓库、不在用户 profile。

**UNVERIFIED（不伪造 PASS）**：

1. **真实模型轮次**的 `committed` 折叠与 `agent/pre-step` 交付判定（需要一次真实 LLM 调用/凭据）；
   本轮只核对了源码签名 + 未发轮次前的空态（`还没有 system/message`）。
2. **8 语言**逐语言界面切换的视觉结果（仅中文界面实测；语言字典注册路径只有代码级核对）。
3. 历史会话 resume 的 `not-in-store → available` 时序在 0.3.0-alpha.1 真机上的表现（g-103 已有
   route 级模拟，本轮未重跑真机场景）。

### 五、测试与文档同步

- `test/boot.test.mjs` 范围行为表：`0.3.0-0`/`0.3.0-alpha.1`/`0.3.0-rc.1`/`0.3.0`/`0.3.9` 由 out 改判
  **in**；`0.4.0-0`/`0.4.0-alpha.1`/`0.4.0` 判 **out**；形状断言改为恰两个 comparator
  `['>=0.2.3-0','<0.4.0-0']`；真实探针夹具的「上界外」版本从 `0.3.0-0` 改为 `0.4.0-0`。
- `test/host.test.mjs` manifest 正则与注释同步。
- `scripts/check-compat.mjs` 文案：上界外示例改为 `0.4.0-0`，并说明「当前放行到 0.3 线（含已实测的
  `0.3.0-alpha.1`）」。
- 文档：仓库根 `README.md` / `README_zh.md`（徽章 + 前置条件）、包内 `README.md`、`CONTRACT.md`
  （§24 表行 8、§24.5、新增 §24.7）、`CHANGELOG.md`（新增 Unreleased 段；0.3.0 段加一句「该上界已由
  g-104 放宽」）。**历史小节（§165/§167/§177 等）保留原样**：它们记录的是当时的决定，不改写历史；
  当前契约以本节与 §24.7 为准。
- **行号坐标零漂移**：`index.js` / 包内 `README.md` / `test/host.test.mjs` 的编辑都保持**行数不变**
  （`docs/check-refs.mjs` 的 `REFS` 与 `docs/refactor-plan.md` 的上百条 `文件:行` 因此无需重算），
  `check-refs` 仍为 `unresolved=0`、`其它失败=0`。

### 六、验证

- `node --test test/*.test.mjs`：**1161 pass / 0 fail**。
- `node scripts/verify.mjs`：6 步 / 0 失败（check-refs / client-build --check / locale-pack --check /
  prepare / check-compat / 全量测试）。
- `node scripts/check-compat.mjs`：`结论：兼容（在已测试范围内）`。
- 单行证据（本次提交实测）：`evidence: suite=verify passed=1161 failed=0 exit=0 ms=112621`
  （`passed` 为全量用例数；verify 自身只报 6 步）。commit 见交付回报。

### 七、未做

版本号（0.3.0 → 0.3.1）与 npm pack / 发布属另一个发布准备目标；profile 的 `compatibility.json` 豁免、
dsh-graph 插件与负责人正在运行的 `dsh web` 均未改动。

## 184. v0.3.1 发布准备：版本号 0.3.0 → 0.3.1、更新夹具上移 0.3.2、dev 合并 main 与分支清理（g-105，2026-12-12，基线 `1f5959c`，`v0.3.1-test` 工作树）

### 一、发布范围

v0.3.1 覆盖 g-103（Session 同步读取接口弃用兼容）与 g-104（DSH 0.3 线重新声明 + 0.3.0-alpha.1
运行时审计）。`main` 停在 `cbc15ab`（`origin/main`），`dev` 为 `b7a1c3b`；`merge-base(main, dev)` =
`cbc15ab`，属正常单 patch 升级。

### 二、本包当前版本 0.3.0 → 0.3.1 的同步点（全部改为 0.3.1）

| 文件 | 位置 |
| --- | --- |
| `package.json` | `version`（权威源①） |
| `index.js` | `PLUGIN_VERSION`（权威源②，`host` / `client` 双 lockstep 断言） |
| `README.md` / `README_zh.md` | 徽章 `version-0.3.1`、安装段「本仓库为 `0.3.1`」、文档表同一表述 |
| 包内 `README.md` | 安装段中英「本仓库 / this repository is `0.3.1`」 |
| `CONTRACT.md` | §10 export 示例 `plugin.version` / `pluginVersion`、§13.8 版本节点文案 `v0.3.1`、§14 ping 示例、§17 update-check 示例 `current`、§24.5 plugin version、§24.8 ping 200 示例 |
| 测试 | `test/stage2.test.mjs`（`pluginVersion` / `plugin.version`）、`test/update.test.mjs`（`OLD_TARBALL_URL`、npm 文档的当前版本条目、ping `body.version`）、`test/install.test.mjs`（`OLD_TARBALL_URL`、`table.begin` 当前版本、npm 文档当前版本条目）、`test/route.test.mjs`（`hasUpdate` 注释） |

### 三、更新夹具整体上移 0.3.1 → 0.3.2

夹具必须**严格高于**本包版本（否则 `hasUpdate` 从真翻假）。`test/install.test.mjs`（36 处）、
`test/update.test.mjs`（23 处）、`test/route.test.mjs`（13 处）与 `CONTRACT.md` §17/§18 示例
（`latest` / `latestTag` / `tag` / `tarball` / `releaseUrl` / `releaseLink` / `versions` 键）统一上移到
`0.3.2`；「本包已是的那版」条目（`OLD_TARBALL_URL`、`versions['0.3.1']`）保持 `0.3.1`。
CONTRACT §17/§18 的示例原为陈旧的 `0.2.8`，本轮一并自洽为 `current: 0.3.1` / `latest: 0.3.2`。

### 四、CHANGELOG

`[Unreleased]` 定稿为 `## [0.3.1] - 2026-12-12`，补记 g-103，保留 g-104 的三条；0.3.0 段内
「见 Unreleased」改为「见 `[0.3.1]`」。历史段一字不动。

### 五、合并与分支清理

- `v0.3.1-test` → `dev`（--no-ff）→ `main`（--no-ff）；`main` 与 `dev` 指向同一发布提交。
- 移除 `.worktrees/v0.3.1-test`；删除已合入的本地分支 `v0.3.1-test` 与 `g-104-att-01`。
- 未执行 `git push` / `git tag` / `npm publish`（发布副作用仍为人工 gate）。

### 六、验证

- `node scripts/verify.mjs`：6 步 / 0 失败（exit 0）；`client.js` 未重建，`client-build --check` 逐字节一致。
- `grep -rn "0\.3\.0"`：仅剩历史叙述（CHANGELOG 旧段、NOTES 旧节、CONTRACT §24 历史章节）与 DSH 版本
  （peer 范围 `0.3.x`、`0.3.0-alpha.1` 审计叙述）。

## 185. g-106：保留段通知文案本地化（替换 / 撤销 / 退休按宿主语言注入）（2026-12-13，基线 `6900121`，隔离工作树 `g-106-att-01`）

### 一、现象与根因

DSH 0.3.0 起系统提示词按来源增量准入（`@deepseek-ai/dsh-system-prompt` 的
`sectionAdmissions`）：已接纳段文本变化追加「替换通知」、文本变空追加「撤销通知」、
注册销毁且无可见注册追加「退休通知」。宿主默认文案是英文并点名段名
（`The following replaces the earlier instructions from <name>.` /
`The earlier instructions from <name> no longer apply.`）。本插件此前只注册
`{name, order, text, interpolate}`，于是中文用户改「我的 Prompt」、清空或卸载插件时，
会话里会混进英文系统指令。这不是注入 bug，是**没有提供 `replacement` / `retirement`**。

### 二、宿主侧语言来源（先调研、后落定；结论均按 0.3.0-rc.1 源码实测）

| 候选来源 | 结论 | 依据 |
| --- | --- | --- |
| `ctx.get('locale')` 服务 | **宿主侧不存在** | `locale` 只在浏览器上下文 `provide`（`@deepseek-ai/dsh-client-locale/lib/client.js`）；宿主 `lib/index.js` 只注册 settings 命名空间 |
| 服务注册表里的 locale 服务 | 不存在 | 全量 grep `provide('locale'` 只命中 client bundle；宿主包无此服务 |
| profile 的 locale 偏好 | **可用，选它** | 同上包宿主半 `lib/index.js`：`LOCALE_SETTINGS_NAMESPACE='locale'`、`LOCALE_PREFERENCE_FIELD='preference'`；浏览器经 `settings.update()` 写入；profile 里为 `- id: locale / config: { preference: zh }` |
| 客户端已解析语言（`navigator.languages`） | **到不了宿主** | 只喂浏览器 `LocaleRuntime`；宿主无该值的任何通道 |
| 客户端 locale 词典（`locale.register`） | 宿主不可见 | 那是浏览器命名空间；宿主无对应注册面 |

**落定方案**：`ctx.get('settings').describe()` 里 `ns === 'locale'` 那一行的
`value.preference`。这是宿主唯一可观察到、非猜测的语言事实；读取方式是同步的，且与本
profile 里其它插件读自己的 settings 行完全一致。**不缓存**（每次取文案都重读）：这样
用户在会话中途切语言后，稍后发生的退休通知也是新语言；代价是每轮装配 1–2 次
`describe()`（同步、无 IO），相对模型步进可忽略。

**回退规则（显式）**：`preference` 缺失 / 非字符串 / 不是 BCP 47 形状 / 未知语言
（含 ja/es/fr/de/ru/pt 六种「宿主有界面语言、本插件没有宿主词典」的情况）/ settings
服务缺失 / `describe()` 抛错 → 一律 **`en`**。理由：`en` 是宿主自己的默认文案、也是浏览器
locale 运行时的最后兜底（`FALLBACK_LOCALE`），英文用户因此与「没有本插件」逐字节等效；
回退 `zh` 会把中文塞给德语/俄语用户，正是本轮要消除的错配。`en` 与 zh 之外**不补译文**，
避免以机器翻译冒充本地化。全链路 fail-open：取文案的任何失败都不抛、不影响装配。

### 三、修法（两条路径，一个真源）

- **文案真源**：`locale/host/{zh,en}.json`，三键 `replacement` / `retraction` /
  `retirement`，`{name}` 占位。`en` 三句与宿主默认**逐字节相同**（英文用户零变化，
  单测把宿主默认原文重打一遍来钉）。宿主半是 Node，直接
  `import … with { type: 'json' }` 读文件 —— 与 §22.2「JSON 不进浏览器 bundle」不冲突：
  这条只约束浏览器；宿主词典不进 `locale-pack` 生成链、不注册 `ctx.locale`、不改变
  八语言键对齐门禁。宿主插件页元数据扫描只看 `locale/` 一层 `*.json`，子目录 `host/` 被跳过。
- **路径 1：注册定义 `customSection(hostNotices)`**。`replacement` / `retirement` 是
  **getter**，宿主读时才解析语言。注册时 `replacement` 放**撤销**文案：无覆盖时本段文本
  永远为空（注册文本空 + `interpolate:false`），这类装配唯一可能需要的通知就是撤销，
  而「删除覆盖（面板的恢复默认）」恰好产生它；`retirement` 放退休文案，因而卸载/热重载
  发生在切语言之后时，退休通知按**销毁被准入那一刻**的语言。
- **路径 2：`system-prompt/assemble` 瀑布 `attachSectionNotice`**。宿主的单字段限制是
  关键事实：提供 `replacement` 后，`admission.ts` 的 `text.length === 0 ? 撤销 : 替换`
  分支**只在该字段缺省时**才走 —— 一个字段无法同时表达两种语义。因此由瀑布按
  **覆盖后的最终文本**选择：`trim()` 后为空 → 撤销文案，否则 → 替换文案；只改保留段的
  `replacement`，且**值相同就原样返回**。于是 §5.3「无覆盖 → 同一对象按身份返回」仍然成立
  （注册定义的撤销文案已就位，未触动的装配无需改动）。
- **被否方案**：① 让注册 `replacement` 恒返回替换文案 —— 删除覆盖时会输出「以下内容将替换…」
  却没有下文；② 瀑布无差别复制对象 —— 破坏 §5.3 身份契约与 route 既有断言；
  ③ 在 `index.js`/`core/*.js` 内联中英句子 —— 直接违反「文案真源进词典」；
  ④ 读会话日志判断 committed 文本以决定文案 —— 给装配路径引入 IO，且 §5.5 明确禁止；
  ⑤ 只做注册路径、不做瀑布 —— 清空分支无法拿到撤销文案。

### 四、实测：0.3.0-rc.1 的 committed 语义（与 g-107 目标描述的一处出入）

用真实 `@deepseek-ai/dsh-system-prompt@0.3.0-rc.1` + 真实 Cordis 跑探针，结论：

- 空体撤销（`hide` / 文本置空）后，宿主写入的 `source.sections` 记录是 **`active`**，
  `contentIndex` 指向一个**空文本块**；committed 投影因此**保留段名**、文本为 `''`
  （`committedTextOf(...) === ''`，指令确实撤销），而不是把该段从 `sections` 里移除。
  宿主 README 原文：`An active entry requires contentIndex pointing to its canonical text
  block, even when that text is empty; a retired entry omits it.`
- **只有退休**（注册销毁）才写 `state: 'retired'`，此时 committed 视图才真不含该段。
- g-107 目标描述里「清空后 committed 视图 sections 不再含保留段」把撤销与退休混为一谈；
  本目标按实测断言（integration 里显式记录两种分支），g-107 真机回归应以本节为准。

### 五、测试与文档同步

- 新增 `test/host-locale.test.mjs`（8 例）：词典三键/中英覆盖/en 与宿主默认逐字节相等/
  六语言缺词典、语言归一（`zh-CN`→`zh`）、settings 读取与全部失败形态、文案替换、
  `customSection` 的 getter 随语言切换、`attachSectionNotice` 四分支（替换/撤销/退休/
  回退）与身份保持、退役语言取销毁时刻。
- `test/integration.test.mjs` 新增 4 例（真实宿主 + 真实 admission）：zh 替换通知、en 替换
  通知（与词典键一致）、清空撤销通知、销毁退休通知（切语言后按新语言）+ 无
  settings/未知语言回退 en；断言读的是宿主 `systemUpdates()` 产出的 `system/message`
  内容块与 `source.sections` 记录，不是自写复刻。为此给测试侧 `systemPrompt` 桩补上
  0.3.0 会把注册定义的 `replacement` 复制进装配段这一事实（真实服务行为）。
- 既有测试：`boot`/`host` 的注册断言按新契约补上两条通知（值取自词典，不内联句子）；
  `route` 的 build-stamp 副本补拷 `locale/`；`client-source`/`prepare` 的临时包补上
  `core/host-locale.js` 依赖的 `locale/host`（prepare 的最小 fixture 只拷这两份，保持
  `LOCALE-SYNC-N/A` 路径）。**没有删除或削弱任何既有断言**；`docs/check-refs.mjs` 与
  `docs/refactor-plan.md` 的行号坐标随测试文件行数变化同步更新（`index.js:994-6175`
  改为真实 mount 结束行，顺带修掉一条原本靠同行 `}` 偶然通过的旧坐标）。
- 文档：CONTRACT §15.1 补一条指向 §15.11、§15.11 为完整契约、§22.7 为宿主词典命名空间；
  包 README 的「界面文案跟随 8 种语言」补一句 0.3.0 通知；CHANGELOG 新增 `[Unreleased]`。

### 六、验证

- `node --test test/*.test.mjs`：**1173 pass / 0 fail**（基线 1161；新增 8 单测 + 4 真机用例）。
- `node scripts/verify.mjs`：6 步 / 0 失败（check-refs / client-build --check /
  locale-pack --check / prepare / check-compat / 全量测试）。
- 负向对照（实测，均已回滚）：把 `attachSectionNotice` 的选择反过来（空体用替换文案）→ 1 个单测 +
  3 个真机用例红；把 `createHostNoticeSource` 的语言解析写死成 `en`（getter 因此恒定）→ 切语言 /
  退休三个断言红。
- 未验证项：真机隔离 profile 的端到端（设置页写入 → 会话通知）留给 g-107；本目标只做到
  真实宿主 admission 内核级验证。

## 186. g-108：committed 视图把「清空=已销毁」折叠成第三态 `revoked`（2026-12-13，基线 `a99b4ce`，隔离工作树 `g-108-att-01`）

### 一、事实：宿主把「清空」写成 active + 空文本块

`@deepseek-ai/dsh-system-prompt@0.3.0-rc.1` 的 admission（`src/index.ts` 的
`renderPrompt` / `systemUpdates`）对每个段做 `text.trim()`，trim 后为空的段**不会**
变成 `retired`：宿主仍写一条 `state: 'active'`、`contentIndex` 指向空文本块的记录，
committed 投影因此保留段名、文本为 `''`（README 原文：*An active entry requires
contentIndex pointing to its canonical text block, even when that text is empty; a
retired entry omits it.*）。插件 `core/committed.js` 原先照抄这个口径，于是快照的
`committed.sections[]` 出现 `{name, order, text: ""}`——面板「已提交」tab 分不清
「用户清空了它」与「它还有内容只是没渲染出来」，而 `retired`（注册销毁）才真正移除段名。

### 二、口径：第三态 `revoked`，不是 `retired`

按负责人 2026-12-13 的最终口径，空白文本一律视为「已销毁」：

- **判定就是宿主的 trim**：`String.prototype.trim()`（与宿主同一个函数、同一个语义）——
  空串 `''`、纯空格、tab、CR/LF、混合空白、全角空格 `\u3000` 全部判销毁；**含任一可见字符**
  仍是 `active`。用 `trim()` 而不是自写字符表，是避免「宿主认为撤销、插件仍当 active」的
  错位来源。
- **`revoked` ≠ `retired`**：`revoked` = 段还注册着、名字保留、指令被清空（投影层呈现）；
  `retired` = 注册销毁、段名从 `sections[]` 删除。两者混同会让面板把「清空」读成「卸载」。
- **`text` 保持 `""`（不是 `null`）**：`committedTextOf()` 仍返回 `''`，`assembly-watch`
  的交付判定（`digest('') === digest('')`、空段 `not-applicable` 分支）逐字不变。若置
  `null`，`committedTextOf` 会答「没有该段」，把「已清空」误读成「未提交」。
- **只改投影层**：宿主原始记录、段名、通知与触发时机都不动（`retired`、`source.reset`、
  legacy whole-prompt 的既有分支逐字保留）。

### 三、实现

- `core/committed.js`：`describeSection()` 对非 retired 记录先读文本，`isBlankSectionText()`
  用 `text.trim().length === 0` 分类；`state` 输出 `'retired' | 'revoked' | 'active'`，
  `revoked` 的 `text` 归一为 `''`。`foldSystemMessages()` 写回 `sections` 时把 `state`
  一起带上（`{name, order, text, state}`，新增字段、不删旧字段）；`retired` 仍 `delete`。
  `messages[].sections[]` 同步带状态（`active|revoked|retired`）。
- `src/18-prompt-inspector.js`：行数中性改造（该段恰好 1200 行预算）。`promptInspectorListRows`
  与 `messageRows` 把未知状态收敛为 `active`（旧快照无 `state` 时向后兼容），并识别
  `revoked`；「已提交」行新增 `data-committed-state`，销毁段在元信息里显示
  `t("inspSectionRevoked")`、**不渲染空 `<pre>`**；累计消息行同样显示「已销毁」标注。
- `locale/*.json`（8 语言）新增 `inspSectionRevoked`（zh 已销毁 / en destroyed /
  ja 破棄済み / es destruido / fr détruit / de zerstört / ru уничтожено / pt destruído），
  由 `locale-pack.mjs --write` 生成段并重建 `client.js`；无内联文案。
- 快照 API 向后兼容：`state` 是新增字段、`revoked` 是新增值；既有只读 `state:
  active|retired` 的消费方（本插件的 `committedTextOf`、面板旧路径）不受影响，快照请求
  不因新状态报 500（route 用例显式断言 200 与 `state: "revoked"`）。

### 四、被否方案

- **只在面板加标注、不动投影层**：快照 API 仍输出 active+空体，任何 API 消费者都要各自
  重建口径；目标要求「投影层可读」。
- **复用 `retired`**：会让「清空」在面板上等同于「注册销毁」，且 `sections[]` 会删名，
  违背「不删除段名」。
- **`text: null`**：交付判定会把已清空读成不可见（`committedTextOf` 返回 null）。
- **在 `client.js` 手写中英文句子**：违反文案真源进词典；已用 `inspSectionRevoked` 走生成链。

### 五、测试与文档

- `test/committed.test.mjs`：新增 3 例——空串 / 空格 / tab / CRLF / 混合 / 全角 `\u3000`
  全部 `revoked` 且 `committedTextOf === ''`；可见字符（`x`、`\u3000x\u3000`、`0`、`.`）
  保持 `active`（不误标的负向对照）；`revoked` 与 `retired` 同场时前者留名、后者删名。
  既有断言补 `state: 'active'`，未削弱。
- `test/client.test.mjs`：投影 + 面板两路——旧快照（无 `state`）仍读作 active；销毁段行带
  `data-committed-state="revoked"`、含 locale 文案、无空 `<pre>`；active 行仍有文本。
- `test/route.test.mjs`：全角空格 + 换行的 active 记录 → `200` + `sections[]` 的
  `state: "revoked"`；`messages[].sections[0]` 同状态。
- `test/integration.test.mjs`：真实宿主 `hide` → 真实 admission 的空文本块 → fold 出
  `state: "revoked"`（此前只断言「名字还在、文本为 ''」）。
- `test/locale.test.mjs`：键数 573 主 / 624 总、+80 键用例 704；`test/client-source.test.mjs`
  的 `SEGMENTS` 表按 8 个 locale 段各 +1 行重算；`docs/refactor-plan.md` §1.1/§1.2/§1.3/§5.1、
  `docs/architecture-map.md` 的 27 段表与入口函数行号、`docs/check-refs.mjs` 的 REFS 同步平移。
- 文档：`CONTRACT.md` §2.2a 写清第三态、trim 口径与 `retired` 区分；§22/§24.4/§24.5 的
  键数与段行数同步为 624 / 628。

### 六、验证

- `node --test test/*.test.mjs`：**1178 pass / 0 fail**（g-106 基线 1173，本轮新增 5 例：
  committed 3 + client 1 + route 1；integration 的既有用例补一条 state 断言）。
- `node scripts/verify.mjs`：**6 步 / 0 失败**（check-refs / client-build --check /
  locale-pack --check / prepare / check-compat / 全量测试）。
- 负向对照（临时副本，未改工作树）：把 `describeSection` 的状态分类改回「非 retired 一律
  active」→ `committed.test.mjs` **14 pass / 2 fail**（空白边界用例 + revoked/retired 区分用例红）、
  `route.test.mjs` 的 g-108 新用例红；还原后 16/16 与 route 全绿。可见字符不误标的用例在
  改坏时仍绿，说明它测的是另一个方向。

## 187. g-109：装配状态栏移动端适配（容器宽度 <480px 的多行网格 + 完整值 + 44px 触控）（2026-12-15，基线 `9eeb52e`，隔离工作树 `g-109-att-01`）

> 状态：本节的移动端「多行网格」形态已被 §188 的 R2/R3「单行摘要 + 点开看详情」取代；阈值与数据层/轮询结论仍适用。

**目标**：`conversation.input.dock` 的只读装配状态栏此前只有 g-086 的 <640 compact
（隐藏标签/品牌名、单行 nowrap、值省略号、16px 图标按钮）。在 320–430 的手机宽度下
四个数据值被挤成 `…`，按钮只有 16px 命中区。本次仅改客户端展示层，给状态栏加第三档
`mobile`。

**决策**：
- 档位由状态栏容器自身的 `barWidth` 决定（现有 ResizeObserver 量根节点、`props.barWidth`
  可注入），与 compact 同源；不看 UA/视口/媒体查询。阈值
  `COMPOSER_BAR_MOBILE_WIDTH = 480`，判定是严格 `< 480`：`barWidth == 480` 仍是 compact，
  从而 g-086 的 480–639 compact 区间一个像素不变；`>=640` 仍 full；0/null/NaN 仍 full。
- 移动端形态：surface 变成纵向 flex 栈（gap 6 / padding 8px 10px / radius 16）；四个数据分区
  各自是一行满宽 CSS grid（icon+label 第一行，当前值 `grid-column: 1 / -1` 第二行，
  `white-space: normal; overflow: visible; text-overflow: clip; overflow-wrap: anywhere`）。
  label 复用既有 locale 键（`viewSections`/`barUserLabel`/`barWorkspaceLabel`/`barAssemblyLabel`），
  不新增文案；品牌区在移动端整块隐藏，让出宽度。五区顺序、`data-tone`、`data-bar-hue`、
  `role=status`、`aria-live=polite` 均不变。
- 触控：只有刷新/设置两个按钮在移动端 `padding: 14px; min-width/min-height: 44px;
  box-sizing: border-box`（16px 图标 + 2×14 = 44×44），`aria-label`/`title`/`data-action`
  与点击处理原样保留；设置分区 `justify-content: flex-end`。不扩大其他区域的可点面积。
- 被否方案：① 只加「展开/更多」按钮 —— 多一层交互且要新增文案/可访问性状态，关键值仍默认
  不可见；② 横向滚动 —— 违反「无横向溢出」，且藏起数据值；③ 320px 下双列 —— 8 语言里
  德语 `Arbeitsbereich`、俄语 `Переопределений` 等 label/值会挤；④ 改 live 数据层或在
  17 段加阈值逻辑 —— 本目标只做展示层，读触发/节流/轮询/开关零请求都不动。
- **行预算**：`16-composer-bar.js` 原来 1161 行（含声明行，预算按 1160 计，上限 1200）。
  本次没有新切段：移动分支全部是 `composerBarDensityOf(barWidth) === 'mobile'` 的条件展开/
  三元，并压缩了同一段里的旧注释，使段正文仍为 1160 行、`SEGMENTS` 区间与架构地图锚点
  （`composerBarIconOf` 12476、`composerBarDispatchSettingsShortcut` 12769、
  `ComposerAssemblyBar` 13150）逐字不动；只改真源 + `client-build --write` 重建 client.js，
  没有手改生成物。`__internals.composerBar` 在同一行追加 `MOBILE_WIDTH`，26-boot 行数不变。

**测试**：
- `test/client.test.mjs` 末尾新增 `#region g-109` 5 例：阈值边界（1/320/360/375/390/414/430/479
  → mobile，480/481/560/639 → compact，640/900 → full，null/undefined/0/-1/NaN/'390' → full）；
  ResizeObserver 回调 390→移动、640→full、480→compact 的往返；320/360/375/390/414/430 六宽度下
  五个 data-region 在且顺序对、四个 label 文本、四个值逐字等于桌面 full、值/标签可换行不截断
  样式、tone/hue 不变、role/aria-live 不变；两按钮 44×44、图标 16、aria-label 本地化；
  640/900/480/560/639 五组 full/compact 无任何移动端属性（display/flex/white-space/ellipsis/
  padding 等）。
- `node scripts/verify.mjs`：**6 步 / 0 失败**（check-refs / client-build --check /
  locale-pack --check / prepare / check-compat / 全量测试）；`node --test test/*.test.mjs`：
  **1183 pass / 0 fail**（g-108 基线 1178 + 新增 5；`client-source` 27 例仍绿，无段表改动）。
- 负向对照（临时副本 `/tmp/g109-neg`，未改工作树）：把 `if (width < COMPOSER_BAR_MOBILE_WIDTH)
  return 'mobile'` 改成 `width < 1` → g-109 5 例 **4 fail / 1 pass**（full/compact 不变那例仍绿，
  因为它测的正是没坏的方向）；把移动按钮 `padding:14;minWidth:44;minHeight:44` 改成
  `0/16/16` → g-109 5 例 **1 fail / 4 pass**（只有触控例红）。还原后全绿。
- 真实浏览器（隔离）：`DSH_HOME=/tmp/g109home`（从 g107home3 复制，插件用本 worktree 的
  `client.js/src` 覆盖安装），`dsh --profile probe --no-open --host 127.0.0.1 --port 3214`，
  headless Chrome + CDP 9225（`--remote-debugging-port`）；通过 `/api/session/create` 建真实
  session、`/api/workspace/create` 注册 `/tmp/g109home/work`，页面出现
  `data-region="composer-assembly-bar"`。`Emulation.setDeviceMetricsOverride` 测了 320×568、
  360×640、375×667、390×844、414×896、430×932：12 项断言全 PASS —— root/surface
  `scrollWidth <= clientWidth`、页面无横向溢出、五区可见、四值都在 surface 内且
  `whiteSpace=normal/overflow=visible/textOverflow=clip` 且 `scrollWidth<=clientWidth`、label
  全有且非空、与 composer 输入区不重叠、两按钮 rect ≥44×44 且中心点 `elementFromPoint` 命中
  按钮、aria-label 非空、role=status + aria-live=polite。证据
  `/tmp/g109-evidence/{width}x{height}.json|png`、脚本 `/tmp/g109-measure.mjs`。真实鼠标点击
  （CDP Input）：390×844 与 320×568 下点刷新 → 3 条 GET
  `/prompt-setting/{snapshot,overrides,assembly-status}?session=…`，state 仍 ready；点设置 →
  `data-shortcut-modal="settings"` 对话框打开（文本含 Prompt settings），Esc 关闭后 bar 仍在；
  证据 `/tmp/g109-evidence/320x568-clicks.json`、`390x844-clicks.json` 与
  `/tmp/g109-clicktest.mjs`。桌面 1440×900（barWidth≈758）full（4 label、按钮 16px、
  row/nowrap/gap12/radius999），600×900（barWidth≈545）compact（label 0 个、按钮 16px），
  截图与 JSON 在 `/tmp/g109-evidence/desktop-1440x900.*`、`compact-600x900.*`；同一页面顺序
  改变视口 320→430→1440→600 时 ResizeObserver 实时切换档位。
- 未验证项：未在实体手机上验证（浏览器设备仿真，非实体触屏）；其余 7 种语言的词条只经
  locale 键位门禁与单测（移动端文案复用既有键），未逐语言截图；宿主自身的 composer 移动端
  布局不在本目标内。

## 188. g-109 R2 返工：装配状态栏移动端改为「单行摘要 + 点开看详情」（2026-12-16，基线 `920d389`，隔离工作树 `g-109-att-02`）

**目标**：att-001（`116d8aa`，已合入 `920d389`）的 <480px 移动端把四个数据区纵向堆叠，320×568 下
状态栏约 222px；负责人打回「这样也太肥了，不应该是简化吗」，并选择形态「单行摘要 + 点开看
详情」。本轮只改客户端展示层，在 `920d389` 上替换移动端形态；阈值（<480 mobile、480–639
compact、≥640 full）与数据层/轮询/开关语义不动。

**决策**：
- **默认折叠单行摘要**：mobile surface 改为两列 CSS grid（`minmax(0, 1fr) auto`，`gap: 6px 4px`，
  `padding: 4px 6px`，`border-radius: 16`，`min-height: 44`）；第 1 行第 1 列是
  `data-composer-bar-summary`（与桌面 `bar-assembly` 同一 `assemblyValue.text`，按 tone 着色、
  `min-width: 0 / white-space: normal / overflow-wrap: anywhere`，不用 ellipsis）；第 1 行第 2 列是
  `bar-settings`（展开按钮 + 设置按钮）。一行 44px + 上下 4px padding + 上下 1px 边框 = **54px ≤ 56px**
  （不含 root 的 6px 底 margin）；折叠态不渲染四个 `data-region` 明细区、不渲染刷新按钮。
- **展开/收起**：新增原生 `<button type="button" data-action="composer-bar-toggle">`，16px chevron
  （`COMPOSER_BAR_ICONS` 新增 `chevronDown`/`chevronUp`）；`aria-expanded` 随状态、`aria-controls`
  指向明细容器 id（`React.useId` 派生，去除非 id 字符）；`aria-label`/`title` 复用既有 8 语言
  `expand`/`collapse` 键（未新增 locale 键，避免键数/生成段行数与文档锚点连锁改动）。展开后
  surface 第 2 行整行是明细容器（`data-composer-bar-details="expanded"`）：复用 att-001 的四区
  mobile grid（label 可见、值 `grid-column: 1 / -1` 完整换行）并显示明细区内的刷新按钮；设置按钮
  留在摘要行。收起时明细容器 `display: none` 且 children 为 null（不渲染、无隐藏焦点）。
  mobile 的 `bar-settings` 额外 `grid-column: 2 / grid-row: 1 / align-self: center`；展开态
  `barRegions` 顺序仍是四区后 `bar-settings`。
- **状态**：组件内 `{ sessionId, open }` state；挂载默认 `open:false`；`sessionId` 改变时（含切回
  旧会话）在渲染期同步重置为折叠；不持久化。展开态只属于当前会话。
- **触控**：展开/收起、刷新、设置都是 `padding: 14px; min-width/min-height: 44px;
  box-sizing: border-box`（16px 图标 + 2×14 = 44×44）；设置/刷新 aria-label 仍为 `nav`/`refresh`。
  `role=status`、`aria-live=polite`、`data-tone`/`data-bar-hue` 与四区色调/色相不回归。
- **React 样式收缩的坑（真机发现）**：mobile 若同时写 `columnGap`/`rowGap` 长写，从 mobile 切回
  full/compact 时 React style diff 清长写会顺带把 desktop 的 `gap: 12px` 丢掉（真机 compact 的
  computed gap 变成 normal）；改用 `gap: '6px 4px'` 简写后，真机 320→600→1440→320 切换 gap 恢复
  12px/12px/6px 4px，单测也加了对 `style.gap` 的断言。这是本轮唯一被真机抓到的样式回归。
- **被否方案**：① 保留 att-001 的多行堆叠（负责人已否）；② 新增 locale 键（会改 8 个 locale
  生成段各 +2 行，SEGMENTS/architecture-map/键数文档连锁；既有 expand/collapse 已 8 语言对齐）；
  ③ 持久化展开态（违反挂载/切换会话默认折叠）；④ 折叠态也渲染刷新/四项（违反简化与高度）。
- **行预算与改动面**：`16-composer-bar.js` 仍 1161 行（含声明行，body 1160，≤1200），
  architecture-map 锚点 `composerBarIconOf` 12476 / `composerBarDispatchSettingsShortcut` 12769 /
  `ComposerAssemblyBar` 13150 与 `SEGMENTS` 行区间逐字不变；只改 `src/16-composer-bar.js`、
  `test/client.test.mjs`、`CONTRACT.md` §25、`NOTES.md` §188、`CHANGELOG.md`；未改 `17-composer-bar-live.js`、
  locale JSON、依赖或 host/REST。

**测试**：
- `test/client.test.mjs` 的 g-109 区改为 7 例：阈值边界（1/320/360/375/390/414/430/479 → mobile，
  480/481/560/639 → compact，640/900 → full，null/undefined/0/-1/NaN/'390' → full）；ResizeObserver
  390→640→480 切换（mobile 断言 display grid + summary，full/compact 断言 display flex）；
  320/360/375/390/414/430 折叠默认态（仅 `bar-settings`、无 label/brand、surface grid + gap 6px 4px +
  padding 4px 6px + radius 16 + minHeight 44 → 54px 预算、summary 与桌面 assembly 值逐字一致、
  不截断样式、toggle 原生 button/aria-expanded=false/aria-label=expand/aria-controls 指向 hidden
  明细、折叠明细无子节点且无刷新、设置 aria-label）；六宽度展开/收起往返（aria-expanded/aria-label/
  aria-controls 同步、四区原顺序 + label/值完整/白空间/overflowWrap/gridColumn、tone/hue 与 full
  相同、刷新在明细内、收起后子节点与刷新消失）；toggle/refresh/settings 44×44 与图标 16/aria；
  挂载/切换会话/切回旧会话默认折叠；full(640/900)/compact(480/560/639) 的 g-086 样式与按钮 16px
  回归。
- `node --test test/*.test.mjs`：**1185 pass / 0 fail**（g-108 基线 1183 → 本轮 7 例替代旧 5 例）；
  `node scripts/verify.mjs`：**6 步 / 0 失败**（check-refs / client-build --check / locale-pack --check /
  prepare / check-compat / 全量 test）；`client-build --check` 通过。
- 负向对照（临时副本，未改工作树）：`/tmp/g109-r2-neg` 把 `const expanded = mobile && !sessionChanged
  && mobileOpen.open === true` 改成 `const expanded = mobile;` → g-109 **4 fail / 3 pass**；`/tmp/g109-r2-neg2`
  把移动端按钮 `padding:14;minWidth:44;minHeight:44` 改成 `0/16/16` → g-109 **1 fail / 6 pass**。还原后全绿。
- 真实浏览器（隔离，未动 3080/profile）：`DSH_HOME=/tmp/g109home`，3214 端口，
  `dsh --profile probe --no-open --host 127.0.0.1 --port 3214`，headless Chrome（`--no-sandbox`）CDP 9225
  加载本 worktree 的 `client.js`；每个视口 `Page.reload` 后关掉宿主「Get started」弹窗再测。
  `Emulation.setDeviceMetricsOverride` 测 320×568、360×640、375×667、390×844、414×896、430×932：
  每宽度 **25/25 PASS**（390 另有键盘 Space → **26/26**）；折叠 surface 高 **54px**、summary 单行
  `None yet`（与 full `bar-assembly` 值逐字一致；本会话暂无装配轮次）、root/surface/doc 无横向溢出、
  折叠无四区、展开四区 label 可见/值完整换行/tone-hue 同 full、展开高 264px、无 composer 重叠；
  toggle/settings/refresh rect 均 44×44 且 `elementFromPoint` 命中自身；390 聚焦原生 toggle 后
  Space 展开（aria-expanded=true，四区出现）。证据 `/tmp/g109-r2-evidence/{320x568,…,430x932}-collapsed.png`
  / `-expanded.png`、`measure.json`、脚本 `/tmp/g109-r2-measure.mjs`。
  真实鼠标点击（320×568 与 390×844）：点击展开 → 明细出现 → 点击刷新 → 3 条 GET
  `/prompt-setting/{snapshot,overrides,assembly-status}?session=…` 且 state 仍 ready → 点击设置 →
  settings 对话框打开 → Esc 关闭后 bar 仍在 → 点击收起恢复单行；每项 **6/6 PASS**，证据
  `{320x568,390x844}-clicks.json`、`clicks.json`、脚本 `/tmp/g109-r2-clicktest.mjs`。
  桌面 1440×900（barWidth≈758）full：display flex / nowrap / gap 12px / padding 5px 12px / radius 999 /
  高 42px / labels 4 / brand 1 / 无 toggle / 两按钮 16px（9/9）；600×900（barWidth≈545）compact：
  labels 0 / brand 0 / 其余同上（9/9）。同页 320→600→1440→320 不 reload 的实时切换：grid
  6px 4px/54px → flex 12px/42px → flex 12px/42px → grid 6px 4px/54px，4/4 PASS（锁住 gap 回归）。
- 未验证项：未上实体手机（浏览器设备仿真）；其余 7 语言未逐语言截图，只经 locale 键位门禁与单测
  （复用既有 expand/collapse 键）；真机当前会话无装配轮次，摘要显示 `None yet`（等于 full 的
  `bar-assembly`，有轮次时为「已装配 · 已送达」等）；宿主自身 composer 的移动端布局不在本目标内。

### §188 R3 返工（评审 BLOCK-1/BLOCK-2，2026-12-16，同一工作树 `g-109-att-02`，基线 `920d389`）

> 最终数字以本小节为准：g-109 单测 **9 例**、全量 **1187 pass / 0 fail**、`verify.mjs` **6 步 / 0 失败**。
> 上文 R2 段的 7 例 / 1185 是返工前快照；旧多行形态见 §187（已注明被 §188 取代）。

**BLOCK-1 · 密度—padding 自反馈环（已修）**：
- 根因：R2 的根 `padding` 写成 `mobile ? '0 4px' : '0 var(--dsh-composer-dock-inset, 8px)'`；ResizeObserver
  回写 `entry.contentRect.width`（content-box）。根 border-box 488–495px 时 content 在
  472–479（mobile）与 480–487（compact）之间来回，每轮 padding 8×2 ↔ 4×2 使内容宽度反复跨过
  480 阈值——真机在视口 543–550px 采样可见 grid/flex 无限交替。
- 修法（选方案①）：根 padding 与密度解耦，所有档位统一 `'0 var(--dsh-composer-dock-inset, 8px)'`；
  不再有 `mobile ? '0 4px'`。验证在 `488–495`（内容 472–479）稳定 mobile，`496`（内容 480）稳定
  compact；`16-composer-bar.js` 行数仍 1161，锚点/SEGMENTS 不变。`client.js` 只经
  `client-build --write` 重建。
- 单测：新增 1 例「root padding is density-independent — the content-box feedback settles at
  the 480px edge」：以真实 root border-box 488–496px 为边界，把每次渲染的 root padding 从
  `tree.props.style.padding` 算出并模拟 `contentRect` 回写（fresh render / 每次观测宽度），要求
  4 步内收敛、padding 恒为 16（8×2）、488–495 mobile、496 compact。修前（负向对照 `/tmp/g109-r2b-neg1`
  把 padding 改回 `mobile ? '0 4px' : …`）该例 **1 fail / 8 pass**，其余 8 例仍绿；还原全绿。
- 真机：`/tmp/g109-r2b-evidence/boundary.json`（脚本 `/tmp/g109-r2b-boundary.mjs`）。542–551 每个
  整数视口各 reload 后采样 **100 次 × 30ms**：543–550（rootW 488–495）100 次全部
  `display=grid / gap=6px 4px / height=54 / toggle=true`，`transitions=0`；542(rootW487) 同 mobile
  稳定；551(rootW496) 稳定 `display=flex / gap=12px / height=42 / toggle=false`。`allStable /
  allExpectedShape / edgeRootWidths` 全 true。

**BLOCK-2 · 320px 德语长摘要超 56px（已修）**：
- 根因：移动摘要直接用 `assemblyValue.text`；当 `record.lastAssembly` 存在时 `composerBarAsideValue`
  返回 `barLastSummary`（`barLastSummary` 德语 `Letzte Runde · Zusammenstell…`），在 320px
  DOM 实测排 3 行 48px → surface 58px > 56px。
- 修法：`04-helpers-a.js` 的 `composerBarAsideValue` 在 lastAssembly 的既有返回行上追加
  `short: summary`（仅同行的 `barSummary*` 短 verdict，德语 `Zusammengestellt · zugestellt` 等）；
  `16-composer-bar.js` 的 `data-composer-bar-summary` 改取 `assemblyValue.short ?? assemblyValue.text`。
  `assemblyValue.text`（完整 `barLastSummary`）不变：展开明细的 `bar-assembly` 与桌面全宽仍逐字
  显示长句；tone 仍由同一 `assembled && delivered` 规则决定。04 段仍 952 行、16 段仍 1161 行（无新增行）。
- 单测：新增 1 例「mobile summary uses the short verdict for a long-locale last round (German,
  320px)」覆盖德语 `lastAssembly` delivered / unconfirmed：折叠摘要 == `barSummaryDelivered` /
  `barSummaryUnconfirmed`、不含 `Letzte Runde`、无 ellipsis 样式；展开明细 `bar-assembly` 仍完整
  `barLastSummary`；桌面 900px full 仍完整长句；负向对照 `/tmp/g109-r2b-neg2` 把摘要改回
  `assemblyValue.text` → 该例 **1 fail / 8 pass**，其余 8 例仍绿；还原全绿。
- 真机（320×568，DOM 文案替换，沿用评审建议）：替换为德语三条短 verdict
  `Zusammengestellt · zugestellt / unbestätigt / unbekannt`，每条均 **2 行 × 16px = 32px**，
  summary 宽 143px，surface 仍 **54px ≤56px**，`summaryInsideSurface` / `fitsWithoutClipping` /
  `root/surface/pageNoOverflow` / `togglePresent` 全 true，`textOverflow=clip` 不是省略截断；
  证据 `/tmp/g109-r2b-evidence/german-320.json`、`german-320.png`（脚本 `/tmp/g109-r2b-german.mjs`）。

**R3 全量回归与真机复测**：
- `node --test test/*.test.mjs`：**1187 pass / 0 fail**（g-109 9 例；其余测试未改）。
- `node scripts/verify.mjs`：**6 步 / 0 失败**（check-refs / client-build --check / locale-pack --check /
  prepare / check-compat / 全量 test）；R3 时清掉了 CONTRACT 8854 行尾空格，但 NOTES 末尾空行
  实际仍在（评审 rev-att-002-02 指出；R4 才真正清掉，见下）。
- 真机标准六视口（`/tmp/g109-r2b-evidence/measure.json`，脚本 `/tmp/g109-r2b-measure.mjs`）：
  320×568、360×640、375×667、390×844、414×896、430×932 每宽度 **25/25 PASS**（390 加键盘 Space
  **26/26**）；折叠 surface **54px**、summary `None yet` 单行（320 宽 143px）、无横向溢出、折叠无
  四区；展开四区 label/值完整换行、展开高 264px、三按钮 44×44 命中自身；tone/hue 同 full。
  桌面 1440×900 full 9/9、600×900 compact 9/9、同页 320→600→1440→320 切换 4/4（gap 12px/6px 4px
  正常回归，未被移动端长写污染）。
- 真机真实点击（`/tmp/g109-r2b-evidence/{320x568,390x844}-clicks.json`、`clicks.json`，脚本
  `/tmp/g109-r2b-clicktest.mjs`）：320 与 390×844 各 **6/6 PASS**（展开→刷新 3 条 GET
  snapshot/overrides/assembly-status 且 state ready→设置弹窗→Esc 后 bar 仍在→收起）。
- 清理顺手项：CONTRACT §25 补 R3（根 padding 恒一、短 verdict、测试 9 例、行数 952/1161）；
  §187 标题后加「已被 §188 的 R2/R3 单行摘要取代」；CHANGELOG g-109 数字改 9 例、测试点措辞与
  实际 9 例一一对应，并补 R3 两点；NOTES 末尾恢复单换行、无行尾空白。`locale` JSON 未动（仍复用
  既有 `expand`/`collapse`，无新键、键数/生成段行数不变），未改依赖/host/REST。
- R3 未验证项：同 R2（未上实体手机；未逐语言截图，德语只做真机 DOM 替换测高 + 单测；真机当前会话
  无装配轮次，摘要显示 `None yet`；其余 7 语言仅经 locale 门禁/单测）。

### §188 R4 返工（评审 rev-att-002-02 新 BLOCK：320 德语失败态，2026-12-16，同一工作树 `g-109-att-02`）

> 最终数字：g-109 单测 **11 例**，全量 **1189 pass / 0 fail**，`verify.mjs` **6 步 / 0 失败**。

**根因与新 BLOCK**：`read.assembly === null`（assembly-status 真实失败 / 503）时摘要回落
`assemblyValue.text = t('loadFailed')`；德语 `Anfrage der Momentaufnahme fehlgeschlagen`（41 字符）
在 320px 的 143px summary 盒里排 3 行（48px），surface 变 **58px > 56px**。R3 只给 lastRound 加了
`short`，失败/加载/历史等分支仍直接回落 `assemblyValue.text`；评审对 8 语言所有折叠可达文案的 DOM
实测显示只有 de `loadFailed` 超 2 行。

**修法**：`assemblyValue` 的 `read.assembly === null` 分支在同一行补
`short: t('errTitle')`——8 语言既有短键（zh 请求失败 / de `Anfrage fehlgeschlagen` / en
`Request failed` 等），不新增 locale 键、不改键数/生成段行数。`assemblyValue.text` 仍是完整
`loadFailed`：展开明细的 `bar-assembly` 与桌面 full 逐字保留完整错误句；折叠摘要取
`assemblyValue.short ?? assemblyValue.text`。`16-composer-bar.js` 仍 1161 行（body 1160），
`04-helpers-a.js` 仍 952 行，`client.js` 只经 `client-build --write` 重建。

**测试**：
- 新增 1 例「320px German loadFailed state collapses to a short verdict within the 56px budget」：
  mock assembly-status 500 → `assemblyValue.short` 的折叠摘要 == `de.errTitle`、!= `de.loadFailed`；
  两行预算 54≤56；展开明细和 900px 桌面仍显示完整 `de.loadFailed`。负向对照：`/tmp/g109-r2c-neg` 把
  loadFailed 分支的 `short: t('errTitle')` 删掉 → 该例 **1 fail / 10 pass**，其余 10 例仍绿；还原全绿。
- 新增 1 例「data-driven — every collapsed-reachable summary in all 8 locales fits the 320px
  two-line budget」：读 8 份 `locale/*.json`，枚举全部折叠可达文案——`barNoSession`、`loading`、
  `errTitle`（loadFailed 短 verdict）、`barSummaryNone/Delivered/Unconfirmed/Unknown/NotAssembled`、
  `barHistoryUnavailable`、`barHistoryCommitted`（{sections}=9999）——用保守字宽模型（CJK 12px、
  Latin 7.8px、space 3px，143px 盒宽）断言 ≤2 行；并断言长 `loadFailed` 只在 de 估 >2 行（与评审
  真机一致）。模型按 320 真机实测 summary 宽 143px、12px/16px 校准；真机另做全量 DOM 扫描（下）。
- `node --test test/*.test.mjs`：**1189 pass / 0 fail**（g-109 从 9→11 例）；`node scripts/verify.mjs`：
  **6 步 / 0 失败**（check-refs / client-build --check / locale-pack --check / prepare / check-compat /
  全量 test）；`git diff 920d389 --check` 已真正干净（NOTES EOF 空行已修，CONTRACT 8854 行尾空格
  在 R3 已清）。

**真机（R4，隔离 `/tmp/g109home`，profile preference 切到 de，3214 + Chrome CDP 9225）**：
- 320×568 德语真实失败态（`/tmp/g109-r2c-evidence/loadfailed-320-de.json`、`loadfailed-320-de.png`，
  脚本 `/tmp/g109-r2c-loadfailed.mjs`）：页面 `lang=de`，初始摘要 `Noch keine`；临时把
  `window.fetch` 的 `/prompt-setting/assembly-status` 改为返回 503，真实点击展开→点击刷新
  （state 仍 ready）→点击收起；折叠摘要变成 `Anfrage fehlgeschlagen`（**1 行**，不是长的
  `Anfrage der Momentaufnahme fehlgeschlagen`），surface **54px**、无横向溢出、collapsed 且
  details display=none；再次展开时 `bar-assembly` 仍显示完整 `Anfrage der Momentaufnahme
  fehlgeschlagen`。10/10 检查 true。
- 8 语言全量真机 DOM 扫描（`/tmp/g109-r2c-evidence/all-locales-320.json`，脚本
  `/tmp/g109-r2c-all-locales.mjs`）：320 宽 summary 盒 **143px**；8 语言 × 11 条折叠可达文案
  （9 个短键 + barHistoryCommitted 取 sections=1/9999）全部 ≤2 行、surface ≤56px、无裁切/溢出；
  每语言最大行数：zh/fr 1，de/en/es/ja/pt/ru 2；把长 `loadFailed` 作为参考也测，仅 de 3 行
  （其余 ≤2），证明修复只把失败态换短 verdict，没有删长文案。
- 六视口标准复测（`measure.json`，脚本 `/tmp/g109-r2c-measure.mjs`，德语页面）：320×568、
  360×640、375×667、390×844、414×896、430×932 每宽度 25/25 PASS（390 加键盘 Space 26/26），
  折叠 54px、无横向溢出、展开四区可读、三按钮 44×44；full 1440×900 9/9、compact 600×900 9/9、
  跨档切换 4/4。真实点击复测（`clicks.json`，脚本 `/tmp/g109-r2c-clicktest.mjs`）：320/390×844
  各 6/6 PASS（展开→刷新 3 条 GET→设置弹窗→Esc→收起）。边界 543–550 复测
  （`boundary.json`，脚本 `/tmp/g109-r2c-boundary.mjs`）仍全部稳定、transitions=0；542 mobile、
  551 compact 符合预期。
- 未验证项：同 R2/R3（未上实体手机；其余 7 语言仅做 320 DOM 文本替换扫描，未逐语言整页截图；
  真机当前正常会话无装配轮次，摘要 `Noch keine`；宿主 composer 移动端布局不在范围）。

## 189. g-111：DSH 0.4 线重新声明（`>=0.2.3-0 <0.5.0-0`）与 0.4.0-alpha.1 工作区环境适配（2026-12-24，基线 `57e9efa`，隔离工作树 `g-111-att-01`）

### 一、现象与根因

负责人环境是 DSH **0.4.0-alpha.1**（web profile）。`plugin_manager list_bundles` 对本包报
`incompatible-version`（`requirements.engines.dsh = >=0.2.3-0 <0.4.0-0`），整个 bundle 被跳过、一行
代码都没 import。平台门禁 `@deepseek-ai/dsh-app-boot@0.4.0-alpha.1` `src/plugin-compatibility.ts`
与 0.3 相同：有 `engines.dsh` 就只看它（忽略 peer），用
`semver.satisfies(runtime, range, { includePrerelease: true })` 判定；旧上界 `<0.4.0-0` 按 semver
排除整条 0.4 线（含 `0.4.0-alpha.1`）。同 profile 的 dsh-mcp-firecrawl@0.3.0 / dshmarket@1.88.1 也被挡，
**本目标不修它们**。

**仅改范围不够的一项**：`workspace` 存储域升到 v3（`@deepseek-ai/dsh-workspace@0.4.0-alpha.1`
`src/types.ts` / `src/environments.ts`）：`Workspace.path` 与 `Workspace.status()` 被移除，工作区改为
拥有环境，目录是默认环境的主目录，读法是
`ctx.workspaceRegistry.environments.mainDirectory(workspace.defaultEnvironmentId)`（未知 id 时
`EnvironmentUnknownError` 抛出）。本插件 `workspaceRootFor` / `refreshWorkspaces` /
`registeredWorkspaceRoots` 原来只读 `workspace.path`，在 0.4 上工作区层会解析不到。

### 二、新范围与单一真源

| 文件 | 内容 |
| --- | --- |
| `package.json` | `engines.dsh` 与 `peerDependencies['@deepseek-ai/dsh']` 同为 `>=0.2.3-0 <0.5.0-0` |
| `index.js` | `DSH_PEER_RANGE_FALLBACK` 逐字等于新范围；注释重写（0.4 行放行理由、上界、`-0` 语义） |
| `core/compat.js` | 模块头与参数注释同步为新范围与新上界语义 |
| `test/boot.test.mjs` / `test/host.test.mjs` | 范围行为表 / 形状断言 / manifest 正则同步（见 §五） |
| `scripts/check-compat.mjs` | 上界外示例与文案改为 `0.5.0-0` / 「0.5.0 及以后」「当前放行到 0.4 线（含 0.4.0-alpha.1）」 |
| `README.md` / `README_zh.md` / 包内 `README.md` | 徽章 + 前置条件改为新范围并写明 0.4 线与 0.4.0-alpha.1 |
| `CONTRACT.md` | §24.2 行 8、§24.5 同步；新增 §26 描述 g-111 的范围与工作区环境语义 |
| `CHANGELOG.md` | 新增 Unreleased 段 |

下界保持 `0.2.3-0`：0.4.0-alpha.1 对本插件仍是同一条 `system/message` 准入 + `auth`/`admit` 路由
契约，唯一的破坏点是工作区目录来源（已适配）；旧形状 `workspace.path` 仍作回退。

**门禁同款实测**（`semver.satisfies(version, engines.dsh, { includePrerelease: true })`，来自 dsh
依赖树的 semver；manifest 与 peer 逐字相等）：

| 版本 | 判定 | 期望 |
| --- | --- | --- |
| `0.4.0-alpha.1`（本机运行时） | true | true |
| `0.4.0-0` / `0.4.0` / `0.4.9` | true | true |
| `0.3.0-alpha.1` / `0.2.3-0` | true | true |
| `0.5.0-0` / `0.5.0` | false | false |
| `0.2.2` / `1.0.0` | false | false |

单行证据：`evidence: gate=ok runtime=0.4.0-alpha.1 in=0.4.0-alpha.1/0.4.0-0/0.3.0-alpha.1 out=0.5.0-0/0.5.0/0.2.2`

（另把 app-boot 的 `src/plugin-compatibility.ts` 复制到 `/tmp` 并指向同一 semver 后直接调用
`evaluatePluginCompatibility(manifest, {}, runtime)`：0.4.0-alpha.1 返回 `undefined`（兼容），0.5.0-0 返回
`{requirements: {'engines.dsh': '>=0.2.3-0 <0.5.0-0'}}`（不兼容）。）

### 三、0.4.0-alpha.1 与 v0.3.0-rc.1..rc.4 upgrade-guide 逐条审计

对照已安装的 `0.4.0-alpha.1` 文档、`src/*.ts` 与本插件**实际调用到的面**逐条核对（「命中」=
这条变更触碰了本插件实际读取/注册/监听的 API；未命中也要写明为什么不相关）：

#### 3.1 v0.4.0-alpha.1（11 条，逐条）

| # | 条目 | 命中本插件？ | 处置 |
| --- | --- | --- | --- |
| 1 | workspace-environment（store v3，`Workspace.path`/`status()` 移除，默认环境 `mainDirectory`） | **命中（破坏）** | **改代码**：新增 `core/workspace-root.js` `workspaceRootOf`；`workspaceRootFor` / `refreshWorkspaces` / `registeredWorkspaceRoots` 统一改用它，新形状优先、旧 `workspace.path` 回退（§四） |
| 2 | workspace-client-environments（`workspace/follow`、`IWorkspaces`、`UiWorkspace`、目录选择器 slot、`workspace.rename`→`workspace.edit`） | 不命中：本插件不消费 follow 流、不实现 `IWorkspaces`/`UiWorkspace`、不注册目录选择器或右键 action；只用 `useWorkspaces` 的 `items` 读 `WorkspaceView.{workspaceId,title,path,sessionIds}` | 不改；`WorkspaceView.path` 在 0.4 仍存在并等于默认环境主目录（`api-workspace-controller/src/types.ts:38`），客户端读法继续正确 |
| 3 | workspace-identity-by-id（schedule v3 / webhook / `workspace.rename` 接受同名） | 不命中：不调用 schedule/webhook，不按标题找或改名工作区 | 不改 |
| 4 | cordis-associate-colon（`remote.x`→`remote:x` 等关联键名） | 不命中：`inject` 为 `webServer/connection/systemPrompt`，`ctx.get()` 只取 `agents`/`sessions`/`workspaceRegistry`/`settings`/`pluginManager` 等**非关联**纯名；无 `remote.*` / `connection.authentication` / `uiSession.*` | 不改 |
| 5 | cordis-event-options（`ctx.on` 第三参不再接受布尔 `prepend`） | 不命中：四处 `ctx.on`（`system-prompt/assemble`、`agent/pre-step`、`session/event`、`session/disposed`）均只传两个参数 | 不改 |
| 6 | agent-carrier（`dsh-agent` 不再导出 `agentCarrier`） | 不命中：不 import `dsh-agent`/`agentEvents`，`agent/pre-step` 是 `ctx.on` 直听 | 不改 |
| 7 | auxiliary-models（标题/时间线/翻译模型配置迁移） | 不命中：无模型/标题/时间线/翻译配置，不碰 `auxiliary-model*` | 不改 |
| 8 | job-registry-detach（`JobRegistry.detach()` / `'detached'`） | 不命中：无 `@deepseek-ai/dsh-jobs`、无 JobRegistry 子类 | 不改 |
| 9 | new-file-preview-removal（`newFilePreview` 字段失效） | 不命中：profile / config 里无 `ui-sidebar-documentpreview` 或 `newFilePreview` | 不改 |
| 10 | pi-ai-1-11-model-catalog（模型目录增删） | 不命中：无 `providers` / `modelOverrides` / 模型目录配置 | 不改 |
| 11 | subagent-parent-options（`parentAgentOptionsForDelegation` 移除） | 不命中：不使用 subagent API | 不改 |

**除 guide 外另核对的实际调用面（0.4.0-alpha.1 源码）**：`webServer.register(route)` 仍返回移除
路由的 disposer（`dsh-host-webserver/src/index.ts:515`）；`connection.admit()` 仍在
（`dsh-client-connection/src/rpc.ts:229`）；`systemPrompt.section()` 返回 disposer 且
`PromptSection` 字段仍为 `name/order/text/interpolate/complete/replacement/retirement`
（`dsh-system-prompt/src/index.ts:66`）；`assemble()` 仍为 `(context)` 并返回
`sections/contexts/variables`；`agent/pre-step` payload 仍带 `agent`（`dsh-agent/src/runtime-types.ts:416`）；
`session/event` / `session/disposed` 签名不变；`sessions.get`、
`session.readonlyView().eventAt()`、`surface.systemNodes` 仍在（dsh-session / dsh-session-data）；
`agents.get(id)` 仍在（`dsh-agent/src/index.ts:544`）；`settings.describe()` 仍在、行仍为
`{ns, value, …}` 且 locale 行仍 `value.preference`（dsh-settings / dsh-client-locale）；
`pluginManager.installBundle(spec, options)` / `cancelInstall(requestId)` 仍在
（`dsh-plugin-manager/src/index.ts:1048` / `:1210`）；客户端 slot
`settings.section` / `settings.section.icon` / `shell.overlay` / `conversation.input.left` /
`conversation.input.dock` 均在 slot-catalog；locale 仍 `bind/register/subscribe/getSnapshot`；
primitives 仍导出 `Button` / `Input` / `Tag` / `Toast` / `writeClipboard` /
`IconFolderOpenRegular` / `IconFolderCloseRegular` / `IconTriangleRightFillRegular`。
**结论：guide 11 条中只有 workspace-environment 改变行为；其余 10 条与本插件无关；范围之外未发现新破坏。**

#### 3.2 v0.3.0-rc.1..rc.4（自 0.3.0-alpha.1 之后，30 条，逐条）

| # | 版本 / 条目 | 命中本插件？ | 处置 |
| --- | --- | --- | --- |
| 1 | rc.1 cua-bundle-retired | 不命中：不碰自动电脑操作/组合包 | 不改 |
| 2 | rc.2 agent-testing-register（`AgentRegistry.register`→`registerTestAgent`） | 不命中：测试用自己的 fake host，不调用 AgentRegistry.register | 不改 |
| 3 | rc.2 chat-session-stats（移除 `ChatSnapshot.legacy`） | 不命中：不读 ChatSnapshot/sessionStats | 不改 |
| 4 | rc.2 chat-tools（内置聊天预设工具） | 不命中：不注册/修改聊天预设 | 不改 |
| 5 | rc.2 computer-use-skill | 不命中：不碰 computer-use | 不改 |
| 6 | rc.2 cua-default-enabled | 不命中：同上 | 不改 |
| 7 | rc.2 cua-native-cleanup | 不命中：不碰构建产物/原生包 | 不改 |
| 8 | rc.2 pi-ai-1-10-model-catalog | 不命中：无模型配置 | 不改 |
| 9 | rc.2 pi-image-dimensions | 不命中：不读图片尺寸/模型目录 | 不改 |
| 10 | rc.2 session-fork-origin-removed | 不命中：不调用 session.fork | 不改 |
| 11 | rc.2 session-fork-stored-cut | 不命中：同上 | 不改 |
| 12 | rc.2 session-persistence-fork-continuation | 不命中：不实现 SessionPersistence | 不改 |
| 13 | rc.3 exec-host-allowed-hosts | 不命中：不碰 exec-host / allowHostSwitch | 不改 |
| 14 | rc.3 exec-host-policy-rename | 不命中：不引用 `tool-exec-host` / `exec-host-policy` | 不改 |
| 15 | rc.3 exec-host-workspaces | 不命中：不配置执行主机 workspace 行 | 不改 |
| 16 | rc.3 session-history-events（`session/page` 移除） | 不命中：不调用 `session/page`；只经 `sessions.get` 读 session | 不改 |
| 17 | rc.3 workflow-ralph-removal | 不命中：不使用 workflow/Ralph 工具或组合包 | 不改 |
| 18 | rc.4 agent-factory-start | 不命中：不实现 Agent 工厂/`createFromData`/`resume` | 不改 |
| 19 | rc.4 agent-request-finish-event（`agent/request-error`→`agent/request-finish`） | 不命中：没有监听 `agent/request-error`（只监听 `agent/pre-step`） | 不改 |
| 20 | rc.4 compaction-basic-retain-keys | 不命中：不动 compaction 配置 | 不改 |
| 21 | rc.4 compaction-summary-output-room | 不命中：同上 | 不改 |
| 22 | rc.4 credentials-required-at-startup | 不命中：不提供 credentials 条目；本插件无凭据配置 | 不改 |
| 23 | rc.4 cua-normalized-coordinates | 不命中：不碰 computer-use 坐标 | 不改 |
| 24 | rc.4 cua-system-input-requests | 不命中：同上 | 不改 |
| 25 | rc.4 forge-worktree-split | 不命中：不使用 forge 面板/worktree 选项 | 不改 |
| 26 | rc.4 session-directory-readers（`/client/directories` 移除） | 不命中：客户端不请求该入口，也不走 session controller 的目录读取 | 不改 |
| 27 | rc.4 session-persistence-deletion-members | 不命中：不实现/继承 SessionPersistence | 不改 |
| 28 | rc.4 ssh-connect-timeout | 不命中：不配置 SSH 执行主机 | 不改 |
| 29 | rc.4 subagent-results（移除 `outputSchema`） | 不命中：不使用 subagent | 不改 |
| 30 | rc.4 tool-registry-selector | 不命中：不使用 `dsh-agent-tool-presentation` / 自定义 preset | 不改 |

**结论：v0.3.0-rc.1..rc.4 全部 30 条均不命中本插件实际调用面，无处置项。** 「仅改范围不够」的项
只有 0.4.0-alpha.1 的 workspace-environment。

### 四、工作区环境 API 适配

新增纯函数 `core/workspace-root.js` `workspaceRootOf(workspace, registry)`：

- 先看 `workspace.defaultEnvironmentId` 与 `registry.environments.mainDirectory`：字符串非空才用；
  该目录就是工作区层 `.dsh-prompt-setting/overrides.json` 的根（与 `WorkspaceView.path` 同义）。
- 回退：行仍有 `workspace.path`（0.2.3–0.3.x 形状）则用它；旧形状在存在 `environments` 的 registry
  上也走回退（没有 defaultEnvironmentId 就不调用新 API）。
- 回退也不可用时返回 `{root: null, reason}` 并**点名原因**（`defaultEnvironmentId` 缺失 /
  `workspaceRegistry.environments` 不可读或缺失 / `mainDirectory` 不是函数 / `mainDirectory(id)`
  抛错（带 id 与错误消息）/ 返回非字符串或空串 / 行不是对象）；外层 try/catch 保证**永不抛**。
- 不猜目录：解析失败的行走既有 fail-safe 语义（工作区层关闭、写 400 `workspace-unresolved`），
  绝不读/写别的目录。

三个宿主调用点统一改用它（`index.js` 行号坐标零漂移，总行数仍 5358）：

- `workspaceRootFor`: owner 存在但解析失败时 reason 形如
  `workspace directory unresolved for session "<id>": <cause>`；`workspaceContext` 与 `targetFor`
  原样透传（写接口 400 的 message 里带同一原因）。
- `refreshWorkspaces`: 逐个 `workspaceRootOf(workspace, registry).root`，`null` 跳过、不计数。
- `registeredWorkspaceRoots`: `Set` 的成员改为解析得到的 root（仍在 `workspaceRegistry` 缺失时返回
  `null`），导出的 workspaces[] 与导入/preset 应用的 root 白名单因此同样识别 0.4 形状。

语义与残余：

- 本插件的工作区层属于**默认环境的主目录**（default environment 的第一项资源，由
  `environments.mainDirectory` 给出，与 `WorkspaceView.path` 一致）。一个环境的**其它目录**、
  以及任何 **非默认环境**不单独拥有插件层——这是与旧 `Workspace.path` 一一对应的选择。
- Host 允许**多个工作区共享同一主目录**；它们共享同一份 `.dsh-prompt-setting/overrides.json`
  （`state.workspaces` 以 root 为键，本来就去重）。`workspaceRootFor` 仍按 session→workspace 的
  索引定位 owner，再映射到目录。
- 用户改默认环境（`setResources`）后目录随 `WorkspaceView.path` 一起变；旧目录的层级文件不会被
  迁移（与 Host 语义一致）。这是已知残余，不改写用户的文件。
- 客户端 `workspaceRootOfSession` 继续读 `WorkspaceView.path`（0.4 仍提供、值为默认环境主目录），
  无需改动。

### 五、测试与文档同步

- `test/route.test.mjs` 新增 4 例（mount 增加可选 `environments` 夹具，旧用例不变）：
  1. 0.4 形状（行无 `path`）：`environments.mainDirectory` 解析到
     `<mainDirectory>/.dsh-prompt-setting/overrides.json`，snapshot 应用文本、overrides 读取，
     PUT 落盘后 snapshot/overrides 往返一致；
  2. 旧 `workspace.path` 形状在 registry 也有 `environments` 时仍解析，且不调用 mainDirectory；
  3. 五种降级（缺 `defaultEnvironmentId` / 缺 `environments` / 缺 `mainDirectory` 方法 /
     `mainDirectory` 抛错 / 返回空）不抛、层关闭、path 为 null、reason 点名原因，写请求 400
     `workspace-unresolved` 且不创建任何目录或文件；
  4. 解析失败的 0.4 行不借用也不改写另一个已注册 root 的层文件（字节不变、其文本未进装配）。
- `test/stage2.test.mjs` 新增 1 例：0.4 形状的 export 带出 root、import 按 `mainDirectory` 识别
  已注册 root 并写回，未知 root 仍跳过且不创建目录。
- `test/boot.test.mjs`：范围行为表改判 `0.4.0-0` / `0.4.0-alpha.1` / `0.4.0-rc.1` / `0.4.0` /
  `0.4.9` 为 in，新增 `0.5.0-0` / `0.5.0-alpha.1` / `0.5.0` 为 out；形状断言改为恰两个 comparator
  `['>=0.2.3-0', '<0.5.0-0']`；真实探针夹具的上界外版本从 `0.4.0-0` 改 `0.5.0-0`，并新增
  `0.4.0-alpha.1` 被真实探针判 `ok` 的断言。`test/host.test.mjs` manifest 正则/注释同步。
- `scripts/check-compat.mjs` 文案：上界外示例改 `0.5.0-0`，说明当前放行到 0.4 线（含已实测的
  0.4.0-alpha.1）。
- 文档：根 `README.md` / `README_zh.md` 徽章 + 前置条件，包内 `README.md`（行数不变，522 行），
  `CONTRACT.md`（§24.2 行 8、§24.5、新增 §26），`CHANGELOG.md` Unreleased；客户端
  `src/07-stage2.js` 的注释同步为「读 `WorkspaceView.path`（默认环境主目录）」（行数不变，client.js 重建）。
- **既有断言零削弱**：旧形状夹具与全部旧断言保留；`index.js` 仍 5358 行，`docs/check-refs.mjs`
  仍 `unresolved` / 其它失败均为 0（行号坐标零漂移）；未删/跳过任何测试。

### 六、验证

- `node scripts/verify.mjs`：**6 步 / 0 失败**（check-refs / client-build --check /
  locale-pack --check / prepare / check-compat / 全量 test）。
- 全量 `node --test test/*.test.mjs`：**1194 pass / 0 fail**（新增 5 例）。
- 定向：`node --test test/route.test.mjs` (124) / `test/stage2.test.mjs` (53) /
  `test/boot.test.mjs` + `test/host.test.mjs` (49) 全绿（新增用例均已运行）。
- `node scripts/check-compat.mjs`：`自检完成：兼容`。
- 平台同款 `semver.satisfies(..., { includePrerelease: true })` 门禁：0.4.0-alpha.1 true、
  0.5.0-0 false（见 §二表）。
- `node docs/check-refs.mjs`：全部可自动判定引用成立。
- 单行证据：`evidence: suite=verify passed=1194 failed=0 exit=0 ms=120636`（verify 自身只报
  6 步；passed 为全量用例数）。

### 七、未做

不升版本（仍 0.3.2）、不 push/tag/npm publish、不改 main；不改
`~/.dsh/profiles/web/compatibility.json` 与 `node_modules`；不改 dsh-mcp-firecrawl / dshmarket
等其他 profile 插件；不动根 `.gitignore` 的既有本地修改（`analysis/`）；不做无关功能/样式改动。
真机 0.4 web 全链路（启动 + 设置页）未在本目标执行；本轮证据为隔离工作树的全量测试与
平台同款 semver 门禁。

## 190. g-112：DSH 0.4 工作区多本地目录分层与逐目录编辑（2026-12-24，基线 `42c101d`，隔离工作树 `g-112-att-01`）

### 一、为什么

g-111 只取了 `defaultEnvironmentId` 环境的 `mainDirectory`；0.4 的一个
environment 可以有多个有序的本地目录（`resources`，`resources[0]` 为主目录，
可嵌套、可被多个 workspace 共享），会话跟随哪个 environment 记在日志最后一条
`environment/change` 里。本目标补上「用户层 → resources 顺序的每个目录层」的
分层，同时不改变 0.2.3–0.3.x 的 `workspace.path` 与 0.4 单目录的既有行为。

### 二、实现

- **纯解析**：`core/workspace-root.js` 新增 `workspaceDirectoriesOf(workspace, registry,
  environmentId)`。会话日志的 `environment` 投影（或最后一条 `environment/change`
  事件）优先；无记录时用 `defaultEnvironmentId`；无 `environments.get` 时沿用
  `mainDirectory(id)` / `workspace.path` 的 g-111 路径。逐个资源校验
  `kind === 'dir'`、非空绝对路径、无控制字符、无 `..`、非卷根；同一目录按去尾分隔符
  去重并保持首次出现的位置；失败原因逐条带出不抛错，`get` 抛错不回退别的目录。
- **多层合并**：`core/overrides.js` 的 `mergeLayerStack(userConfig, workspaceConfigs)`
  与 `core/interpolate.js` 的 `effectiveInterpolateStack`：后目录覆盖前目录同名普通段；
  保留段「我的 Prompt」沿 `resolveReservedSection` 的 append/replace 语义从 user → R0 →
  R1 逐层派生；插值开关按 statedness，最后一个 stated 生效。单层时与 `mergeLayers`
  / `effectiveInterpolate` 逐字段相等（核心测试断言）。
- **逐目录层**：`index.js` 的 `sessionWorkspaceLayers(sessionId, {cacheOnly})` 是
  唯一列表源；用户层 → 目录序合并进 snapshot / overrides / resolve 的 `resolvedFor`。
  snapshot 在 `layers.workspaceLayers`，overrides 在顶层 `workspaceLayers` 列出每层
  `{id, root, path, enabled, reason, overrides, primary}`（`id` = 目录 root）。可选
  `dir`（body 或 query，`directory` 为别名）选中一层；没有 `dir` 时仍是主目录，旧
  请求逐字节不变。`targetFor` / `layerFor` / 所有读写路由按同一解析选目录，未知 id
  400 `workspace-unresolved` 且不创建/不改写任何目录；写只落在该目录自己的
  `.dsh-prompt-setting/overrides.json`。`workspaceRootFor` 保持 g-111 的单根结果并
  只用缓存（装配路径无 IO）。
- **缓存与刷新**：`refreshWorkspaces` 现在加载每个默认环境 resources 的所有有效目录，
  以及该 workspace 内会话记录的其它环境的目录；`state.workspaces` 仍按 root 键控，
  共享目录只有一份层记录。`registeredWorkspaceRoots` 覆盖默认环境 + 会话环境的所有
  附加目录，因此 export 会回传、import 会校验/恢复，`presets.applied[].workspaceRoot`
  也认这些 root；旧的未注册 root 仍按原规则 `skipped`，形状非法仍 400。
- **客户端**：`src/09-chrome-b.js` 在「查看范围」展开体内渲染目录层列表
  （`data-region="workspace-directories"`、`data-action="select-workspace-directory"`、
  `data-workspace-directory=<id>`），标签用完整 root 路径（同 workspace 两目录可区分），
  主目录带「主目录」后缀，不可用层禁用并显示 reason。`src/13-page-a.js` 的 `mineDir`
  状态进入 snapshot / overrides / interpolate 查询与保存、恢复默认、开关写入的 `dir`。
  `selectSession` 在换会话时清空选择（不依赖 useEffect 依赖比较，浏览器和测试双的语义一致）；
  草稿键的 root 换成所选目录的 root，保证 R0/R1 不串草稿。新增三个 locale 键
  （`workspaceDirHeading` / `workspaceDirAria` / `workspaceDirPrimary`），八种语言齐全。
- **契约/文档**：`CONTRACT.md` 新增 §27（来源、层序、响应/`dir`、fail-safe、UI、测试）。
  `docs/refactor-plan.md` 的两张段表、`docs/architecture-map.md` 的段表/入口行号、
  `docs/check-refs.mjs` 的 REFS、`CONTRACT.md`/`NOTES.md` 的 `client.js:` / `index.js:`
  行引用按新坐标同步；`client.js` 由 `src/` 重建（27 段，每段 ≤1200 行；13/14/15 的
  切点向 14/15 各挪了 21/29 行以容纳新增代码，拼接不移动语义）。
  `test/client-source.test.mjs` 的 `SEGMENTS` 同步。`README.md` / 根 README 与
  `CHANGELOG.md` 的 Unreleased 说明已补。

### 三、验证

- `node scripts/verify.mjs` 六步全绿（check-refs / client-build --check /
  locale-pack --check / prepare / check-compat / 全量 test），全量 1214 pass / 0 fail。
- 新增测试：`test/workspace-directories.test.mjs`（6 个纯核函数用例）；
  `test/route.test.mjs` 新增 8 个 g-112 用例；`test/client.test.mjs` 新增 1 个
  「查看范围」目录层选择/写 `dir` 用例。既有断言零删改、零跳过。
- 覆盖：层序/保留段逐层派生、会话环境投影与最后事件、默认环境回退、`dir` 只写目标目录
  与未知 id 拒绝、缺失/非目录/控制字符/重复/坏字段 fail-safe、共享目录一份文件、
  导出导入回传/恢复与未注册 root skip、客户端选项/查询/保存 body 的 `dir`。
- `node docs/check-refs.mjs`：unresolved 0、其它失败 0；两张段表与架构图 0 mismatch。
- 残余：`resources` 在两次请求之间新增目录时，装配路径按 §5.5 只读缓存，缓存由下一次
  路由请求的 `refreshLayers()` 更新；本目标不改 `~/.dsh/profiles`、运行时源码、
  `package.json` version 与根 `.gitignore`；不做 0.3.3 升版/发布。

### 四、评审 BLOCK 返工（2026-12-24，同一 `g-112-att-01` 工作树，基线 `a48be57`）

独立评审 `rev-att-001-01` 给 `a48be57` 的 BLOCK 是两条真问题，均已在本轮修复：

- **BLOCK-1 冷会话读不到 environment/change**：`sessions.get()` 只返回 live 会话，
  而「查看范围」可以选 persisted cold 会话。现在会话枚举同时覆盖
  `workspace.getSessionHeaders()`（与 `sessionIds` 并集），冷会话的环境记录先读
  `ctx.get('sessionData').getStatesFromCache(header, ['environment'])`；缓存未命中
  **不**等于无记录，继续用 `ctx.get('sessionQuery').readSession(sessionId)` 读持久化
  日志的最后一条 `environment/change`（不激活 agent）。`getStatesFromCache` 抛错 /
  缓存返回 error / `readSession` 抛错或返回无事件日志的冷会话记
  `kind:'unavailable'`（带原因、不回退默认环境）；只有确实没有 `environment/change`
  事件才是 `kind:'none'`（回退 `defaultEnvironmentId`）。读失败与无记录在
  `environmentRecordOfSession` 的 `kind` 上分离；`refreshWorkspaces` 与
  `registeredWorkspaceRoots` 都走同一成员枚举与记录来源，export 因此也带 alt roots。
- **BLOCK-2 环境变更不「下一回合生效」**：新增 `agent/inbox/claimed` 的
  `registerEffect` 监听（它在 AgentLoop 的 `inbox.claim()` 里、`agent/pre-step` 与
  `systemPrompt.assemble()` 之前同步触发），回调只做 `refreshLayers()`（IO 在事件
  监听里）；`system-prompt/assemble` 监听仍只读缓存（CONTRACT §5.5 未破坏）。同时
  验证了 resources 变更（无任何 session 事件）也经由该刷新在下一步生效。
- **验证**：`test/route.test.mjs` 新增 5 个 `g-112 BLOCK-1/2` 用例（冷持久化日志 →
  snapshot/overrides/export；sessionData 缓存路径；读失败不默认；冷会话无记录回退；
  无 prompt-setting 请求时 `agent/inbox/claimed` 后 assemble 用新层与新增目录）。
  相关旧用例全部保持；仅 `host.test` / `boot.test` 的监听器名单与清理计数从
  4→5 个监听器（6→7 effects）同步为新增的 `agent/inbox/claimed`，断言语义未削弱。
  `CONTRACT.md` §27.1 补冷会话/读失败语义，
  §27.7 记未顺手修的非阻塞残余（客户端 history/diff/rollback 与 advanced 的
  reset/legacy 不带 `dir`；附加目录写入的 notePromptWrite root 与组装观察的
  primary root 不匹配；去重仅尾分隔符；live event 兜底使用 deprecated
  `snapshotEvents()`/`eventAt()`）。

### 五、负责人 verdict 返工：非阻塞项先修（2026-12-24，基线 `357c864`，同一 `g-112-att-01`）

- **客户端 `dir` 一致化**：history / diff / rollback 的查询走
  `historyScopeQuery(layer, scopeSession, mineDir)`；「高级」的 snapshot / overrides
  读与 `reset=true` / `legacy=true` 都走 `layerQuery(layer, advancedScopeArg,
  mineDir)`。`mineDir === null` 时 URL 逐字不变；`historyReadRef` /
  `advancedReadRef` 的 key 与 effect 依赖都含 `mineDir`，因此列表/对比/回滚/重置
  命中同一个目录层。
- **notice root 失配**：`observeUserAssembly` 传入当前会话全部目录 roots
  (`workspaceRoots`)，`assembly-watch` 的 `writeFor` 对 root 集合匹配（老单 `workspaceRoot`
  调用保持兼容）。附加目录写后下一次 assembly 的 notice 正常命中；route 测试覆盖。
- **性能/内存**：`indexSessionHeaders` 每次 refresh 构建一次 `sessionId → header`
  Map，`sessionHeaderFor` O(1)；`refreshColdSessionEnvironments(only)` 只 hydrate
  请求实际引用的会话（handler 各自调用 `ensureColdSessionEnvironment`），
  仅 export / import / delete-preset 全量 hydrate；`refreshWorkspaces` 剪掉不再
  属于成员的 `state.sessionEnvironments`，`session/disposed` 同时清 env + header。
  计数器测试固定 `getSessionHeaders` 调用次数不随时间波动；route 测试断言 snapshot
  只读 1 个冷会话、export 才读全量。
- **去重/弃用**：`directoryKeyOf` 归一分隔符、重复/尾分隔符、`.` 段和盘符大小写
  （仍只是 shape 级，不做 realpath/symlink 身份，已在 CONTRACT §27.7 写明边界）；
  live 默认路径只走 `readonlyView().getState('environment')`，旧 `snapshotEvents()/
  eventAt()` 仅在 readonlyView 缺 state reader 的老宿主/测试双兜底；注册的投影返回
  null 视为权威「无记录」。
- **保留残余**：冷路径持久化 projection cache 命中时未比对 `asOfSeq` 与日志尾；
  会话列表元数据没有便宜的尾 seq，比对需要整份 `sessionQuery.readSession`（对本轮
  性能修复是反效果），崩溃窗口内可能显示旧记录，cache miss 时才读真实最后事件。
  见 CONTRACT §27.7。
- **新增测试**：route 5 个 `g-112 rework: ...`（notice root、linear header calls、
  only-reference hydrate、dispose/member prune、non-deprecated projection path）；
  client 1 个 `g-112 an additional directory also scopes history, diff, rollback and
  advanced reset/legacy`；workspace-directories 1 个 shape dedupe。
- 既有测试：上一轮的 5 个 `g-112 BLOCK-1/2` 用例全部保留；本轮还修了所有因行号/
  段表漂移的文档行锚点（`docs/check-refs.mjs` 0 unresolved）。verify 六步全绿，
  全量 1221 pass / 0 fail。

### 六、复审 rev-att-001-03 BLOCK 返工（2026-12-24，基线 `d71b41d`，同一 `g-112-att-01`）

复审判 `d71b41d` **BLOCK** 的两条回归已修：

- **B1 跨 scope 仍带 `dir`**：新增纯函数 `sameWorkspaceScope(items, left, right)`，
  用 workspace seat 的成员归属判两个 session 是否同一 workspace。历史/高级各自
  独立的 workspace scope（g-073）与页面「查看范围」解耦，因此历史/高级请求的
  `dir` 改为 `historyDirArg` / `advancedDirArg`：只有目标 scope 与选目录的
  session 属于同一 workspace 时才携带；跨 workspace（以及 global/user 层）不
  携带，回落该 scope 的主目录；切回原 workspace 后恢复携带。`mineDir === null`
  的请求仍逐字不变；history/diff/rollback、snapshot/overrides、reset=true、
  legacy=true 全部改用这两个生效参数。
- **B2 切换目录层不重置选择态**：`selectWorkspaceDirectory` 现在调用
  `resetHistoryView()`，清掉 `historyOffset`、`diffSel`、`diff`、`previewId`、
  `historyModal`（与切 layer/scope 的行为一致），旧文件的 seq/offset/预览不会
  残留到新文件。
- **N1 notice 断言加固**：原用例写与装配同一 session 走 own tier，旧实现也能
  pass。改为「session A 写附加目录、session B 下一回合 assembly」，`sessionIds`
  含 A/B；旧实现（只带 primary root）在该跨 session 根上会失败。用例更名
  `g-112 rework: a write in session A to an additional directory matches session B
  next assembly`。
- **N2 `getState` 返回 undefined 不再当 none**：注册投影返回 `null` 才是权威
  「无记录」；`undefined` 表示键未注册，继续走 `lastEnvironmentChangeEvent`
  事件流。新增 route 用例 `g-112 rework: an unregistered environment projection
  key falls back to the last committed event`（该 session 的 getState 返回
  undefined，事件流指向 alt 环境，断言最终快照来自 alt，并记录 eventScans>0）。
- **残余**：仅保留（a）冷路径 persisted `environment` projection cache 命中不比对
  `asOfSeq` 的既有窗口、（b）`state.workspaces` 不按 registry 移除而剪枝（既有）、
  （c）`registry.list()` 抛错时 refreshWorkspaces 早退、旧 header/environment 索引
  保留到下次成功 refresh。三者已写入 CONTRACT §27.7，不改不削既有断言。
- **新增断言**：client 新增
  `client: g-112 a directory is only sent to history/advanced scopes of its own workspace`
  （查看范围的附加目录 → 高级/历史 scope 切到 b1 时请求不带 dir → 切回原 scope
  恢复带 dir）与
  `client: g-112 switching the workspace directory clears history and diff selection state`
  （选另一目录层后旧 diff/preview/offset 被清）；route 新增 N2 用例 1 个。
  CONTRACT §27.1 / §27.5 / §27.7 同步为条件 `dir`、切层重置与 undefined 回退，
  并列出 N3/N4 残余；docs 两张段表、check-refs 行锚点与 `docs/*.md` 的当前
  文件规模（client 21256 行、段真源 21247；index 6197 行；14 文件合计 39600）
  一并修正。
- **验证**：verify 六步全绿（0 失败）；独立全量 `node --test test/*.test.mjs`
  1224 pass / 0 fail / exit 0，`docs/check-refs.mjs` unresolved 0、其它失败 0。

### 七、0.4 Web 真机 E2E 返工：F1 并发探针误报 + N1 收起后目录不可见（2026-12-24，基线 `b1ac487`，同一 `g-112-att-01`）

- **F1 并发 snapshot 误报 frozen**：根因是 `state.pendingProbe` 与
  `state.records` 都是全插件单例；一个 probe 在 `await systemPrompt.assemble()`
  挂起时，第二个 snapshot（或真实回合）会覆盖 pending 配置 / 最后一条
  observation，导致前一个 probe 丢失 synthetic probe section，被
  `detectFrozen` 误报成「this plugin's appended probe section was removed after
  the waterfall」并给出 `probeCrossCheck:"removed"`（真机同 session 并发两个
  snapshot 6 轮 12/12；顺序单发 12/12 正常）。
  - 移除 `state.pendingProbe` / `state.records` / `scopeKeyOf` / `UNSCOPED_KEY`，
    新增 `state.probeSlots = new WeakMap()`：key 是 `probe()` 自己构造并传给
    `assemble()` 的那个 `AssembleContext` 对象，slot 为
    `{resolved, observed, registered, downstream}`。
  - `resolvedFor(context)` 只读该 context 的 slot（不再 consume 单例）；
    `assembleHandler` 同样按 context 取 slot，并在 `await next()` 后把本次
    probe 自己的 `registered` / `downstream` 记进该 slot；`probe()` 在
    `finally` 中 delete（成功、抛错都清理）。并发两个 probe、每个 probe 的两段
    （frozen / override）以及真实回合的交错互不覆盖。
  - route 新增 3 个 `g-112 verdict F1:` 用例：
    `concurrent snapshots with different dirs each keep their own probe verdict`
    （用 beforeDispatch 屏障把两个请求的第一个 probe 同时卡在 await 中；旧实现
    实测 `frozen:true`，修后两个都是 `frozen:false` / `probeCrossCheck:"survived"`
    且各自的 `layers.workspace.path` 分别是 R0 / R1）；
    `a real turn interleaved inside a probe cannot overwrite the probe
    observation`（追加一个插件下游的 assemble listener，在 probe 的 next() 内
    触发并完成同 Agent 的真实回合）；`a failed probe removes its slot and a
    later snapshot is clean`（首次 assemble 抛错返回 503 后下一次 snapshot 正常）。
  - CONTRACT §2.4 增加 per-invocation 探针段；§21.4 的「Probes are excluded by
    object identity」改指 `state.probeSlots`；§27.8 记录本轮。
- **N1 收起「查看范围」后看不到所选目录**：`scopeName()`（`data-role=
  "scope-summary-label"` 与 `mine-target` 行共用）在 `mineDir !== null` 时在
  会话标题后追加 ` · <完整 root>`（primary 层附现有主目录标记；层列表描述不到时
  回落 id）；`mineDir === null` 的既有文案逐字不变。新的
  `client: g-112 the collapsed scope and write target name the selected
  directory layer` 用例在收起前后都断言摘要含 R1 root、会话标题不丢、写入目标
  行含 R1 root，并断言 picker 确实收起（用 `makePage` 而非会每次 flush 自动
  点开 picker 的 `makeOpenPage`）。
- **文档/规模**：`docs/refactor-plan.md` 的当前规模表与构成（client 21282 行
  1214 KB；index 6190 行 274 KB；14 文件合计 39593）与段表（段真源 21273、
  最大段 1200）同步，CONTRACT 自引用行号（§13→2416、§14→4660、`what the page
  is running` 4942–4950、`no build step` 8238）重映射，check-refs REFS 同步；
  `test/client-source.test.mjs` 的 SEGMENTS 按新 27 段更新。
- **未改/保留**：既有断言一条未删/未削；上一轮的 N3/N4/asOfSeq 残余仍在
  §27.7；本轮只修 F1 与 N1，未改 `scopeName` 以外的客户端文案键，未改 main、
  版本与依赖。
- **验证**：最终工作树 `verify` 六步 0 失败；独立全量测试 **1228 tests /
  1228 pass / 0 fail / exit 0**（duration_ms 122887.6）；`docs/check-refs.mjs`
  unresolved 0、其它失败 0、两张段表与 architecture-map 0 mismatch。

# dsh-prompt-setting

> DSH（DeepSeek Harness）的系统提示词管理插件 —— 在 Web GUI 的「设置」里看得见、写得动、可回滚。
> System Prompt management for DSH (DeepSeek Harness) — see it, write it, roll it back, from the Web GUI's Settings.

## 这是什么 / What it is

**问题**：DSH 每一轮会话都会注入一段由 `@deepseek-ai/dsh-system-prompt` 装配出来的基座系统提示词。
想改它，以前只有一条路 —— 去 pnpm 全局 `node_modules` 里硬改文件：升级就被覆盖、污染全局安装、
改了什么没法回溯，而且**根本看不到最终拼出来的 prompt 到底长什么样**。

> **The problem**: every DSH turn is injected with a base system prompt assembled by
> `@deepseek-ai/dsh-system-prompt`. The only way to change it used to be hand-editing the global pnpm
> `node_modules` — overwritten by the next upgrade, globally polluted, no record of what changed, and
> **no way at all to see what the finally assembled prompt looks like**.

**这个插件**把这件事搬进设置页：装配结果按段展开；你自己写的那部分单独成段、按注册 `order` 排在
内置段之后（不承诺「绝对最后」：别的插件注册更大的 `order` 会排在它后面）；其余内置段保持只读。改动有历史、可 diff、可导出 / 导入。**全程不碰 DSH 安装包**，
配置只写插件自己的数据目录，升级 / 重装 DSH 不会丢。

> **This plugin** moves that into Settings: the assembly is laid out section by section; the text you
> write is its own section, pinned to the end; every other built-in section stays read-only. Changes
> come with history, diffs and export / import. **Nothing in the DSH install is touched** —
> configuration is written only to the plugin's own data directory, so upgrading or reinstalling DSH
> never loses it.

## 功能 / Features

设置页里会多出一栏 **「Prompt settings」**（`id: prompt-setting`），六个一级 tab：

- **我的 Prompt / My Prompt** —— 唯一写入口：写下你自己的系统级指令（选层 → 编辑 → 保存），
  一键恢复默认。这段文本**排在所有内置段之后**。「查看范围」选择器就在**这一面板内、标题之下**（g-071 起）：
  它决定保存落到哪一层，改范围也只有这一处（面板内那行只读提示会重复告诉你当前写到哪）。
  **它只服务这一面板**（g-073 起）：其余 tab 各自解耦（见下）。
  写入目标行下方是**只读状态摘要**（g-084）：两行——最近一个关键节点的装配 / 送达结论，以及
  「本层覆盖 N 条 · M 条未生效」；它跟随「查看范围」，全局范围显示「全局（不指定会话）」且不借用任何
  会话的记录；「详情」会切到「高级」并把它的作用域同步成当前查看范围会话。摘要里**没有**装配开关
  （开关只在「高级」），也不展开逐条原因。「恢复默认」只删除**本层**的「我的 Prompt」段，本层其他覆盖
  保留；「高级」的「整层重置」才会连「我的 Prompt」一起清空，「清除全部覆盖」则保留它。
  > The only write surface: your own system-level instructions (pick a layer → edit → save), with a
  > one-click restore. The text is **placed after every built-in section**. The "View scope" selector is
  > **inside this panel, under its title** (since g-071): it decides which layer a save lands in, and it
  > is the only place the scope is changed (the panel repeats the current target as a read-only line).
  > **It serves this panel alone** (since g-073): every other tab is decoupled from it.
  > Below the write-target line sits a **read-only status summary** (g-084): two lines — the latest key
  > node's assembly / delivery verdicts, and "this layer: N override(s) · M not in effect". It follows
  > "View scope"; a global scope says "Global (no session)" and borrows no other session's record.
  > "Details" opens **Advanced** with its scope pinned to the summary's session. The summary has **no**
  > assembly switch (that stays in Advanced) and expands no per-entry reason. "Restore default" deletes
  > **only this layer's** My Prompt entry and keeps the layer's other overrides; Advanced's "Reset a whole
  > layer" clears My Prompt too, while "Clear all overrides" keeps it.

- **我的预设 / My presets** —— 你的常用文本库：把一段文本存成预设（新建 / 编辑 / 删除），再把它**应用到某个
  工作区**（写入该工作区的保留段），也可以**取消应用**——该工作区会精确还原为应用前的内容。删除一个
  已被应用的预设会**先取消它的应用**：每个受影响的工作区都还原为应用前的内容，然后预设才从库里删除
  （确认浮层会列出这些工作区）。预设库是全局的，**不受「查看范围」影响**（g-073 起）。
  **标签**（g-082）：预设库有自己的标签集合，可以给一个预设套用 0–N 个标签，并按标签单选筛选；
  标签在「管理标签」里新增 / 改名 / 删除，删除前会二次确认并说明将影响多少个预设——删除后这些预设
  只是去掉该标签，其余标签与预设本身都保留。
  > Your catalogue of reusable texts: save a text as a preset (create / edit / delete), then **apply** it to
  > a workspace (it is written into that workspace layer's reserved section) or **cancel** the application,
  > which restores exactly what that workspace held before. Deleting an applied preset **cancels its
  > applications first**: every affected workspace is restored to what it held before, and only then is the
  > preset removed from the library (the confirmation names those workspaces). The library is global and
  > **not affected by the "View scope"** (since g-073). **Tags** (g-082): the library has its own tag
  > set; a preset may carry 0–N tags and the list filters by one tag at a time. Tags are created,
  > renamed and deleted under "Manage tags"; a deletion asks first and states how many presets lose
  > the tag — the presets keep their other tags (and themselves) and only that tag goes.

- **提示词总览 / Prompt overview** —— 纯只读：分段列表（状态标记 / 搜索 / 筛选 / 复制）、完整全文，
  以及 `base ↔ effective` 对比，一眼看出你的改动究竟改变了什么。它有自己的**作用域选择器**（g-073 起）：
  **按工作区分组、可选到具体会话**，切换后按该作用域重新读取快照；页面「查看范围」不再影响它。
  > Read-only: the assembled section list (status marks / search / filters / copy), the full text, and a
  > `base ↔ effective` diff, so you can see exactly what your change did. It has its **own** scope
  > selector (since g-073), **grouped by workspace and resolving down to a concrete session**; changing it
  > re-reads the snapshot in that scope, and the page's "View scope" no longer affects it.

- **版本历史 / Version history** —— 历史列表（定高内滚 + 翻页，默认每页 50）与行级版本对比。
  历史有自己的**作用域选择器**（工作区维度），与「我的 Prompt」里的「查看范围」互不影响：用户层历史是全局的，
  不按会话过滤。
  > The history list (fixed-height, internally scrolling, paged) and line-level diffs. The log has its
  > **own** scope selector (workspace dimension), independent of the "View scope" selector in **My
  > Prompt**: the user layer's log is global and is never sliced by session.

- **备份与恢复 / Backup & restore** —— 全量备份导出下载（两层全部覆盖含冻结项、全部已注册工作区层、
  预设库、偏好设置；**不带页面作用域**）、导入预览（先看变更计划，确认后才落盘；导入逐项校验格式 /
  字段 / 路径，非法即整体拒绝、零写入）。
  > Export a **full** backup for download (every override of both layers, every registered workspace layer,
  > the preset library, the preferences; **no page scope involved**) and preview an import — the change plan
  > is shown before anything is written. An import validates the document field by field and refuses a bad
  > one whole, writing nothing.

- **高级 / Advanced** —— 旧版覆盖的只读列表、「清除全部覆盖」与「整层重置」两个二次确认按钮、
  **「检查更新」开关**（默认开启；关闭后本插件**完全不再联网**）、**「立即更新」**（把提示条里的版本
  交给宿主安装，装完需要你**手动重启**：命令行启动就重新运行 `dsh web`，官方桌面端就退出并重新
  打开 DeepSeek Harness），以及完整状态区（挂载情况 / 构建戳 / 渲染器自检）。它有自己的**工作区选择器**
  （g-073 起）：两个清除按钮、旧版覆盖列表与装配状态都按所选工作区取数，**不再跟随页面「查看范围」**；
  用户层是全局的（选择器上那句说明写着）。「装配状态提示」的完整块与开关仍只在这里；两个清除按钮的
  文案（g-084）写明了删除范围：「整层重置」清空整层**包括**「我的 Prompt」，「清除全部覆盖」**保留**
  「我的 Prompt」——按钮与请求都没有变化。
  > A read-only list of legacy overrides, two double-confirm buttons ("clear all overrides", "reset the
  > whole layer"), the **"Check for updates" switch** (on by default; off means this plugin makes **no
  > network request at all**), an **"Update now"** button (the host installs the version the banner named;
  > you restart yourself — re-run `dsh web` after a command-line start, or quit and reopen DeepSeek
  > Harness in the desktop app), and a full status area (mount state / build fingerprint / renderer
  > self-check). It has its **own** workspace selector (since g-073): both clears, the legacy override list
  > and the assembly status all read the workspace it names, and none of them follows the page's "View
  > scope" any more; the user layer is global (the sentence under the control says so). The complete
  > assembly-status block and its switch live here and only here; since g-084 each clear states its scope
  > in words — "Reset a whole layer" clears the layer **including** My Prompt, while "Clear all overrides"
  > **keeps** it. Neither button nor request changed.
  >
  > 面板顶部是**「装配状态提示」**（g-062 引入，g-065 起从「我的 Prompt」移到这里）：新会话的第一次装配，
  > 以及保存 Prompt 之后的下一个 run，会**主动弹 toast** 给出两层结论——装配层（本次 assembly 是否读到你的
  > Prompt）与送达层（该文本是否进入本次请求的 messages）；同一条结论也保留在这个面板顶部的提示块里，供回查，
  > 开关也在那里。
  > 它不进入模型上下文、不占 token、不改变模型收到的 prompt；宿主未提供 Toast 组件、或未声明浮层插槽时，
  > 不会注册任何浮层，页面会说明这一降级（`data-assembly-toast-seat`），功能其余部分不受影响。
  > 历史会话（插件挂载前已存在）或重启后打开的会话，即使还没到关键节点，提示块也会显示**最近一轮**的
  > 装配 / 送达结论；若本进程还没有任何观察、但会话日志里已有已提交的段，则显示「历史已提交 N 段（来自
  > 会话日志）；本轮送达未观察」，不会只显示「暂无」。观察只存内存、不写盘，重启后如实标注来源。
  > 空插件段会显示「无需送达」、无法读取已提交文本的轮次会显示「无法判定」，都不会停在「等待」；
  > 只对还能得到证据的轮次做有界重读（最多 8 次 × 2.5 秒），不会无限轮询。
  > 打开历史会话时，宿主需要先把它 resume 进内存，这之前会显示「历史不可用（原因）」并在有界窗口内
  > 自动重试；resume 完成后变为「历史已提交 N 段」，既不伪造、也不无限轮询。
  > 口径与边界见 `CONTRACT.md` §21（例如：HTTP 是否真的发出在插件侧不可观测，本提示不作此声称；
  > 后台标签页的计时器被浏览器节流，因此提示在回到页面时可见，不是实时通道）。
  > The **assembly-status notice** (g-062) sits at the top of this panel since g-065 (it moved here from
  > "My Prompt"): at each key node — the first assembly of a new conversation, and the next run after a
  > prompt is saved — it **raises a toast** reporting the assembly layer (did this step's assembly read
  > your prompt) and the delivery layer (did that text enter this request's messages). The same verdicts
  > stay in the block at the top of this panel, which is also where the switch lives. It never enters the
  > model context, costs no tokens and changes nothing the model receives; a host that provides neither the
  > `Toast` primitive nor the `shell.overlay` slot gets no overlay at all, and the page states which (its
  > `data-assembly-toast-seat`).
  > A historical conversation (one created before the plugin was mounted) or one reopened after a restart
  > shows the **latest round**'s verdicts even before a key node is reached; when this process has observed
  > nothing while the session log already carries committed sections, the block says "N section(s) committed
  > (from the session log); delivery for this round was not observed" instead of an empty state. The
  > observation lives in memory only and is never persisted — after a restart the block names its source
  > rather than passing it off as live. An empty plugin section says "nothing to deliver", and a round
  > whose committed text cannot be read says "unknown" — neither is shown as「waiting」. Only rounds that
  > can still gain evidence are re-read, in a bounded window (at most 8 reads × 2.5 s). Opening a
  > historical conversation needs the host to resume it into memory first; until then the block says
  > "history unavailable (reason)" and retries inside that bounded window, then shows the committed set
  > once resume completes — never fabricated, never an unbounded poll.
  > The exact wording and its limits are in `CONTRACT.md` §21 (for one: whether the HTTP request was
  > actually sent is not observable from a plugin, and this notice does not claim it; background-tab timers
  > are throttled by the browser, so a toast is seen when you return to the page — it is not real-time).

其它特性 / More:

- **两层作用域 / Two layers** —— 用户级默认 + 工作区级覆盖：逐层选「覆盖」（默认，工作区级优先）
  或「叠加」（本层文本拼在另一层之后，中间一个空行，两层都生效）。
  > A user-level default plus a workspace-level override: **Cover** (the default — the workspace wins) or
  > **Stack** (this layer's text follows the other layer's, one blank line apart, so both apply).
- **零运行时依赖、零编译 / Zero runtime dependencies, zero compilation** —— 纯 JS，不拉依赖、无 bundler / JSX / TypeScript；客户端入口 `client.js` 是 `src/` 的**生成物**（真源在 `src/`）。
  > One package of plain JS — nothing to fetch, nothing to compile.
- **界面文案跟随 DSH 的 8 种语言 / UI copy follows all 8 DSH languages** —— DSH 切到中文，这一页就是中文，
  不需要刷新或重启；插件文案覆盖宿主内置的 8 种界面语言（中文、English、日本語、Español、Français、
  Deutsch、Русский、Português），六种新增语言均为完整译文（键集与中文逐键对齐，只替换值）。旧宿主上
  自动降级为中文/英文，不会白屏。0.3.0 起系统提示词里的「替换 / 撤销 / 退休」通知也跟随同一语言：保留段这三句文案来自插件自己的宿主词典（`locale/host/`），宿主没有语言来源时显式回退英文，绝不抛错、不影响装配。
  > Switch DSH to Chinese and this page turns Chinese, with no refresh or restart. The plugin covers all
  > eight interface languages the Host ships — ja/es/fr/de/ru/pt are full translations, key-for-key with
  > Chinese, where only the values differ. An older Host silently degrades to zh/en instead of failing,
  > so a peer Host that predates the multi-language catalog never shows a blank panel. Since DSH 0.3.0 the reserved section's replacement / retraction / retirement notices follow the same language: the copy lives in the plugin's own host dictionaries (`locale/host/`), the fallback to English is explicit, and a notice never throws or affects assembly.
- **一级 tab 是纯文字行（含计数与更新红点）/ The top-level bar is a plain-text row (with a count and an update dot)** ——
  六个一级 tab 无底色、无边框、不等分列宽；选中项下方一条短下划线，压在整条栏底部的淡分隔线上；窄容器下
  **单行横向滚动**而不是折行，也不会撑宽页面。「我的预设」显示库条数 `(N)`，数据未读到时**不显示数字**
  （绝无占位 `(0)`）；「高级」在确有可用新版本时显示红点，关掉顶部提示条**不清除**红点。
  > The six top-level tabs are plain text: no fill, no border, no equal-width columns. The selected one
  > carries a short underline on the faint rule under the bar, and the bar stays on one line, scrolling
  > sideways in a narrow panel instead of widening it. 「My presets」shows its library size as `(N)`, and
  > shows no number at all until that size is known (never a placeholder `(0)`); 「Advanced」shows a red
  > dot while a newer release is on offer, and dismissing the banner does not clear it.
- **装了但没写 = 等于没装 / Installed but empty = not installed** —— 未填写时这一段对最终 prompt
  零贡献，渲染结果逐字节相同。
  > With no text the section contributes nothing to the final prompt; the rendering is byte-for-byte identical.

## 联网检查更新 / Network access

**这个插件会主动联网 —— 只有一个请求，且可以关掉。**

> **This plugin does make network requests — exactly one, and you can turn it off.**

- **什么时候**：打开设置页时（本插件的那一栏挂载后）检查一次上游有没有新版本；同一进程内 6 小时内
  不会重复请求（「高级 → 立即重查」会强制重查一次）。
  > **When**: once when the settings page mounts, and not again for six hours in the same process (the
  > "Check now" button forces one).
- **请求什么**：由**宿主**（Node 侧）发一个 `GET`。**先问 npm registry**
  （`<registry>/dsh-prompt-setting`，读 `dist-tags.latest`，默认 registry 是
  `https://registry.npmjs.org/`），**npm 不可用时才回退**到 GitHub Releases API
  （`https://api.github.com/repos/zangxx66/dsh-prompt-setting/releases/latest`，
  地址从本包 `package.json` 的 `repository.url` 解析而来）。「高级 → 下载区域」可以把源换成
  中国大陆（`https://registry.npmmirror.com/`）或自定义镜像，切换后**检查与安装都走新源**，
  且该源不可用时给结构化错误、不静默回退默认源。**只读**：没有 body、没有 cookie、
  不带任何本机 / 会话 / 工作区数据；`User-Agent` 是 `dsh-prompt-setting/<版本>`，5 秒超时。
  > **What**: the **host** (Node side) sends one `GET`, and it **asks the npm registry first**
  > (`<registry>/dsh-prompt-setting`, read for `dist-tags.latest`; the default registry is
  > `https://registry.npmjs.org/`), **falling back to the GitHub Releases API** only when npm cannot
  > answer (that URL is derived from this package's `package.json`). 「Advanced → Download region」 can
  > point that at Mainland China (`https://registry.npmmirror.com/`) or a custom mirror, and both the
  > check **and** the install then use the chosen source — which, when unusable, produces a structured
  > error instead of silently falling back. Read-only: no body, no cookies, no local/session/workspace
  > data; `User-Agent: dsh-prompt-setting/<version>`; 5-second timeout.
- **结果怎么用**：只有「确实有更新」时，页面顶部才出现一条**可关闭**的提示（新版本号 + 发布页链接 +
  **「立即更新」**按钮）。发布页链接只在 GitHub 回退路径上出现（npm registry 文档不提供发布页），
  npm 源时提示条只有版本号与「立即更新」。没有更新、仓库还没发 release、请求失败 —— 页面顶部**一律零提示、零报错**；
  其中「仓库还没发 release / 版本号不可解析」是**上游事实**，只在「高级」的开关卡片里用一句中性
  文案说明（**检查失败不显示该句**）。
  > **What it does with the answer**: only a confirmed newer release shows a **dismissible** banner
  > (the version, a link to the release page, and an **"Update now"** button). No update, no release
  > yet, or a failed request shows **nothing at all** at the top of the page — no error either. "No
  > release yet / unparsable tag" is a *fact about upstream*, so it gets one neutral line inside the
  > Advanced switch card; a **failed** check does not get that line.
- **怎么关**：设置 →「Prompt 管理」→「高级」→ 关闭**「检查更新」**。关闭后**零请求**（包括打开
  设置页时：页面本地就知道不该问，连这个请求都不会发），并写入
  `$DSH_HOME/prompt-setting/preferences.json` 的 `{"updateCheck": false}`。想手工改也一样：
  把该值改成 `false`，或删掉整个文件回到默认（开启）。
  > **How to turn it off**: Settings → Prompt settings → Advanced → turn **"Check for updates"** off.
  > Then **zero requests** are made (including on page load — the page knows locally not to ask, so the
  > request is never sent), and `<DSH_HOME>/prompt-setting/preferences.json` gets
  > `{"updateCheck": false}`. Hand-editing works the same way: set it to `false`, or delete the file to
  > return to the default (on).
- **它不做什么**：不自动下载、不自动安装、**不自动重启**，也不检查 DSH 平台版本。
  > **What it never does**: no automatic download, no automatic install, **no automatic restart**, and
  > no DSH platform version check.

## 「立即更新」/ Update now

**装了新版本，重启还是你自己来 —— 而且提示会说清怎么重启。** 提示条上的「立即更新」会先弹一次
二次确认（写明装完要手动重启），确认后由**宿主**通过官方插件管理器把那个 Release 的 `.tgz` 包装进
当前 profile。装完页面按**启动形态**给对应的一句话：命令行启动的宿主说「已安装 vX.Y.Z，请手动重新
运行 `dsh web` 生效」；官方桌面端说「请退出并重新打开 DeepSeek Harness 生效」（桌面端用户看不到
终端，所以这里**不会**出现 `dsh web`）；形态无法判定时给两种形态都读得通的中性文案。
**这个插件不会重启任何东西。**

> **The new version gets installed; the restart is still yours — and the page says how.** "Update now"
> opens a second confirmation first (which says the restart is manual); on confirm the **host** installs
> that release's `.tgz` into the current profile through the official plugin manager. Afterwards the page
> answers for the **launch shape** it is talking to: a command-line host says "vX.Y.Z is installed —
> restart `dsh web` yourself", the official desktop app says "quit and reopen DeepSeek Harness" (a
> desktop user has no terminal, so `dsh web` never appears there), and an undecidable shape falls back to
> copy both readers can follow. **Nothing in this plugin restarts anything.**

- **装的是什么**：`https://github.com/zangxx66/dsh-prompt-setting/releases/download/<tag>/dsh-prompt-setting-<version>.tgz`，
  `<tag>`/`<version>` 取自**同一次**更新检查（所以「提示的版本 = 安装的版本」，且命中 6 小时缓存时
  **零外呼**）。这是 release 资产，安装时**不需要** pnpm 的构建脚本审批。
  > **What**: that release **asset** URL, whose `<tag>`/`<version>` come from the *same* update check
  > (so the version announced is the version installed, and a cached check costs zero outbound
  > requests). Installing it needs no pnpm build-script approval.
- **怎么进行**：点击后立刻返回一个 `requestId`，页面每隔 1.5～5 秒查一次进度（最长 16 分钟），
  期间可以**取消**；失败会给出分类原因（资产缺失 404 / 构建被拦 / 网络 / 缺 pnpm …）+ 重试按钮，
  **绝不自动重试、绝不自动重启**。
  > **How**: the click returns a `requestId` at once and the page polls it every 1.5–5 s (up to 16
  > minutes), with a **cancel** button while it runs. A failure names its category (asset missing 404 /
  > build blocked / network / pnpm missing / …) and offers retry — **never an automatic retry, never an
  > automatic restart**.
- **`link:` 安装会被拒绝**：如果这个 profile 里的 `dsh-prompt-setting` 是 `link:`/本地路径（也就是
  开发工作树），按钮会**拒绝执行**并给出手动更新指引 —— 绝不会把开发链接覆盖成一个发布版本。
  > **A `link:` install is refused**: if the profile holds this package as a `link:`/local path (a
  > development working tree), the button refuses and points at the manual route — it never overwrites
  > that link with a published version.
- **发布方需要知道的一件事**：每个 release 都必须把 `npm pack` 产物作为资产上传，命名固定
  `dsh-prompt-setting-<version>.tgz`；本包**不得**新增 `postinstall`/`install` 脚本（带它们的
  tarball 会被 pnpm 的构建门禁拦下）。做法见 `NOTES.md` §107 第六节。
  > **One thing a releaser must know**: every release must upload its `npm pack` asset, named exactly
  > `dsh-prompt-setting-<version>.tgz`, and this package must **not** add `postinstall`/`install`
  > scripts (a tarball carrying one is stopped by pnpm's build gate). See `NOTES.md` §107.

## 「我的 Prompt」的生效范围与边界 / What "My Prompt" does — and does not do

**它做的是「注入文本」，不是「切换行为」。** 你写的文字会被放进最终 system prompt 的**末尾**，
排在所有内置段之后（2026-09-30 21:32 之后的本机 `standard` 会话实测：注入命中率与末位率都是 100%）；
它**不会**强制模型改变行为方式，也**不是**一个能保证结果的开关。

> It **injects text**; it does not **switch behaviour**. Your text goes to the **end** of the final system
> prompt, after every built-in section (measured on this machine: 100% present and 100% last across
> `standard` sessions since 2026-09-30 21:32). It does not force a behaviour change, and it is not a
> switch that guarantees an outcome.

- **表层风格（输出语言这类）通常有效。** 比如让回答说中文，一般看得到效果。
  > **Surface style (output language and the like) usually works.** Asking for Chinese answers is
  > normally visible.
- **深层行为（reasoning / 内部思考语言）不稳定，由模型与平台决定。** 实测里出现过可见输出为中文、
  同一会话 reasoning 却全英文，也会随会话与模型变化。写的是中文指令，不代表模型**必然**用中文思考。
  > **Deep behaviour (reasoning / internal-thinking language) is not reliable — the model and the
  > platform decide.** We measured visible Chinese output next to fully-English reasoning in the same
  > session, and it varies by session and model. A Chinese instruction does not mean the model
  > **must** think in Chinese.

### 本会话自证 / Prove it for this session

**路径一（最硬）：直接读该会话落盘的最终 prompt。**

```bash
ls ~/.dsh/sessions                              # 先找到你的工作区目录（转义形式，非 ASCII 变成 ~XXXX~）
F=~/.dsh/sessions/<工作区目录>/<会话id>/session.v4.jsonl.zstd   # 例：--Users-me-Documents-proj--
zstd -dc "$F" | jq -r 'select(.type=="system/message") | .data.message.content[]?.text' | tail -20
```

末位能看到你写的那几句 ⇒ **注入正常**（此时模型若不照做，原因在模型遵从或 agent preset 冻结，不在注入）；
末尾找不到、或整条为空 ⇒ 先查该会话的 `agentPreset` 与「冻结状态」，见下一节。

> **Path 1 (hardest evidence): read the session's persisted prompt.** If your lines appear at the end,
> injection is fine — if the model still ignores them, the cause is model compliance or a frozen preset,
> not the injection. If the tail does not contain them (or the text is empty), check that session's
> `agentPreset` and freeze state first.

**路径二（GUI）：** 设置 → **Prompt settings** →「我的 Prompt」面板看**冻结提示**；「高级」页的
状态卡看**冻结状态**与**构建戳**（`与宿主一致` / `页面版本已过期` / `构建戳未知`；显示过期说明页面是旧的，刷新即可）。

> **Path 2 (GUI):** Settings → **Prompt settings** → the "My Prompt" panel for the freeze warning, and the
> Advanced tab's status card for the freeze state and the build fingerprint (`matches host` / `page is
> stale` / `unknown`; "stale" only means the page is old — refresh).

### 两种「必然不生效」，别和「模型不遵从」混为一谈 / Two cases where it provably cannot take effect

1. **该会话的 agent preset 声明了 `complete: true`**（DSH 内置 `minimal`，本机的「梁神模式」也如此）：
   平台会在 waterfall 之后把装配强制压成单段，本插件的段**必然进不了**最终 prompt —— 这是平台语义，
   不是注入 bug。设置页遇到这种情况会给**阻断级提示**（写着「不会生效」时就是这一类）。
   > The session's agent preset declares `complete: true` (DSH's built-in `minimal`, and this machine's
   > "梁神模式"): after the waterfall the platform collapses the assembly into a single section, so this
   > plugin's section **cannot** enter the final prompt. That is platform semantics, not an injection bug;
   > the Settings page shows a blocking notice in that case.
2. **插件整体没加载**：插件挂掉不影响 DSH 启动，**终端是唯一的信号渠道** —— 先跑
   `node scripts/check-compat.mjs`，看它打印的 boot 失败形态与 peer 范围结论。
   > **The plugin is not loaded at all**: a broken plugin never affects DSH startup, which makes **the
   > terminal the only signal** — run `node scripts/check-compat.mjs` first for the boot-failure
   > signatures and the peer-range verdict.

## 安装 / Install

**首选从 npm 装**（本包已发布，npm 上的 `latest` 为 `0.2.2`；本仓库为 `0.3.3`，发布后两者一致）。需要 DSH
`>= 0.2.3-0 < 0.5.0-0`：`0.2.3` 的全部预发布（含本版本适配的 `0.2.3-alpha.2`）、`0.2.3` 正式版、**其后整条
0.2.x / 0.3.x / 0.4.x 的每个 patch**（含 g-111 审计的 `0.4.0-alpha.1`）都在范围内。**0.2.1 / 0.2.2 不在**：
0.3.0 是迁移到 0.2.3 的 `system/message` 准入模型与 `auth` / `admit` 路由契约的单一路径版本。**0.5.0 及以后不在**
——下一个 minor 需要重新声明并验证之后才放行。

> **Install from npm** — the primary route (this package is published; npm `latest` is `0.2.2`, this repository is `0.3.3`). Requires
> DSH `>= 0.2.3-0 < 0.5.0-0`: every `0.2.3` prerelease (including the `0.2.3-alpha.2` runtime this release was
> built against), the `0.2.3` release, every later `0.2.x` / `0.3.x` / `0.4.x` patch (including the g-111 audited
> `0.4.0-alpha.1`). 0.2.1/0.2.2 are out — 0.3.0 is a single-path migration (no old-runtime branch). **0.5.0 and
> everything after it** is out until the next minor is re-declared and audited.

```sh
dsh plugin --profile <profile> add dsh-prompt-setting
```

Web GUI 的 profile 名是 `web`；也可以走 GUI 的 Plugins 页（侧边栏 → Plugins → Add plugin），spec 直接填
包名 `dsh-prompt-setting`，或在会话里让 Creator 模式的 AI 调用：

> The Web GUI's profile is `web`; or use the GUI's Plugins page (sidebar → Plugins → Add plugin) and type the
> package name `dsh-prompt-setting`, or have the agent call this in Creator mode:

```
plugin_manager(action: "install_bundle", target: "dsh-prompt-setting")
```

**不要**手工编辑 profile 配置文件。

> **Do not** hand-edit profile config files.

### 开发与离线安装 / Development and offline installs

以下三条供**开发 / 离线 / 备用**使用：本地目录（绝对路径；装成 `link:`——插件的「立即更新」会刻意拒绝把它
覆盖成发布版本，这种安装请用 `git pull` 更新）、GitHub（本仓库是 monorepo，**必须带 `#path:`**）、以及 tarball：

> The three routes below are for **development / offline / fallback** use: a local directory (absolute path;
> installed as `link:` — the plugin's "Update now" deliberately refuses to overwrite it with a published
> version, so update such an install with `git pull`), GitHub (this repository is a monorepo, so the
> **`#path:` part is required**), and a tarball:

```
plugin_manager(action: "install_bundle", target: "<绝对路径 absolute path>/packages/dsh-prompt-setting")
```

```sh
dsh plugin --profile <profile> add 'github:zangxx66/dsh-prompt-setting#path:/packages/dsh-prompt-setting'

# 离线：先在包目录里打包，再装 tarball / offline: pack first, then add the tarball
cd packages/dsh-prompt-setting && pnpm pack
dsh plugin --profile <profile> add '<absolute path to the .tgz>'
```

pnpm ≥10 默认不运行 git 依赖的构建脚本，第一次会失败并打印一个**确切的包键**；把它复制进该 profile 的
`pnpm-workspace.yaml` 的 `allowBuilds` 再重跑即可。**该授权 = 允许该包的代码在安装时于你的机器上执行**
（本包零编译，客户端入口 `client.js` 是 `src/` 的生成物；`prepare` 只做发布自检）。不想授权就用 `pnpm pack` 打 tarball 再 `add`，功能一致。

> pnpm ≥10 does not run a git dependency's build scripts by default: the first attempt fails and prints an
> **exact package key** — copy it into the profile's `pnpm-workspace.yaml` under `allowBuilds` and re-run.
> **That grant means this package's code may execute on your machine at install time** (this package is
> zero-compilation; `client.js` is generated from `src/`, and `prepare` only runs a release self-check). To avoid the grant, `pnpm pack` a tarball and
> `add` that instead — identical behaviour.

安装后：打开「设置」应看到这一栏；想确认宿主半挂上了，页面的「原始响应」区会显示
`GET /prompt-setting/ping` 的返回 JSON（裸 `curl` 会被 `401` 拒绝，那是浏览器 cookie 认证，属预期行为）。

> After installing: the pane should appear in Settings. To confirm the host half is mounted, the page's
> "raw response" area shows the JSON from `GET /prompt-setting/ping` (a bare `curl` gets `401` — that is
> the browser cookie check, and expected).

## 给维护者 / For maintainers

```bash
cd packages/dsh-prompt-setting
node --test                    # 全套件（含真实 DSH 包的对照实验，须为 pass 而非 skip）
node scripts/locale-pack.mjs   # 词典一致性：locale/*.json ↔ client.js 的生成段（不一致即非零退出）
node scripts/check-compat.mjs  # 只读兼容性自检：不联网、永不抛、退出码恒 0
node scripts/prepare.mjs       # prepare 门禁：pnpm 从 git 安装时会自动跑它
npm run verify                 # 发布前一条命令跑齐：全量测试 + 四道门禁 + 文档引用体检（聚合报告）
npm pack --dry-run             # 确认发布产物干净（含 5 个 client.*.js chunk 与 8 份 locale JSON、无 test/；文件数见该命令输出）
```

### 发布前 verify / Pre-release verify

**一条命令跑齐发布前的全部机器检查**（全量测试 + 四道门禁 + 文档引用体检）。它**聚合报告、不 fail-fast**：
任一步红也把剩余步骤跑完，每步一行 `ok` / `FAIL` + 耗时，失败时先打印该步退出码与输出尾部（不倾倒全量输出），
末尾汇总 `verify: N 步 / M 失败`；任一失败退出码为 1，全通过为 0。

**调用位置（唯一约定：包目录；仓库根等价）**：

```bash
cd packages/dsh-prompt-setting
npm run verify                  # = node scripts/verify.mjs

# 仓库根也能跑，结果完全一致（脚本从自身位置推导包根，与 cwd 无关）：
node packages/dsh-prompt-setting/scripts/verify.mjs
```

**什么时候跑**：发布 / 打 tag / `npm pack` 之前；改过 `src/`、`client.js`、`locale/`、`docs/` 或测试之后。
步骤顺序（基础 → 派生、快 → 慢）：`check-refs`（§5.1 文档表 vs 磁盘 `src/`）→ `client-build --check` →
`locale-pack --check` → `prepare` → `check-compat`（只读诊断，退出码恒 0）→ `node --test` 全量用例。

**它和 `prepare` 的分工**：`prepare` 是**安装现场**门禁 —— `pnpm` 从 git 安装时自动跑，只读包目录，
判「装到用户机器上的包自洽」（入口 / `files` 白名单 / chunk 清单 / 词典 / 段↔产物字节一致）；
`verify` 是**发布者侧**门禁 —— 只在本仓库 checkout 里跑，判「仓库状态合规」（全量测试与 `docs/` 引用
体检都不随包发布）。安装后的包里没有 `test/` 与 `docs/`，所以在消费者机器上跑 verify 会红 —— 这是
有意的，它本来就不是给安装现场用的。

**两条 fail-closed 约定（不让防线静默有洞）**：`test/` 里若出现**不符合 `*.test.mjs` 命名**的 `.mjs`
文件，verify 会红并点名该文件（绝不静默漏跑）；在安装后的包里误跑（没有 `test/`）会打印一句说明并
**exit 1**（安装现场请用 `node scripts/prepare.mjs`），不是 ENOENT 堆栈。单步最多等 **15 分钟**，
挂死算一次失败。

> **Run `npm run verify` before every release** (equivalently `node scripts/verify.mjs`, from the package
> directory or the repository root — the script derives the package root itself, so the caller's cwd does
> not matter). It runs the full test suite, the four gates and the docs reference check **serially and
> without fail-fast**, prints one `ok` / `FAIL` line with its duration per step, ends with
> `verify: N steps / M failed`, and exits 1 if anything failed. `prepare` is the *install-site* gate (runs
> on the consumer machine, reads only the package); `verify` is the *releaser-side* gate (it needs `test/`
> and `docs/`, neither of which is shipped). It is fail-closed about a silent hole in that defense: a test
> file not named `*.test.mjs` fails verify by name (never skipped silently), and running it in an installed
> package prints one sentence (use `node scripts/prepare.mjs` there) and exits 1 — no stack trace. A single
> step is capped at 15 minutes.

- **改文案只改 `locale/*.json` / Copy lives in `locale/*.json`**：`client.js` 里的 8 个语言块
  （`zh`/`en`/`ja`/`es`/`fr`/`de`/`ru`/`pt`）是**生成物**，由 `scripts/locale-pack.mjs --write`
  从 8 份 JSON 渲染进 8 个生成段（0.3.0 起每段 1 语言，每段 628 行）；`--check` 是门禁（`prepare` 也会跑，
  测试见 `test/locale.test.mjs`）。JSON 各 624 键/语言（573 主词典 + 51 个 `error.<code>`），是
  **唯一人工真源**；语言清单的**唯一真源**是 `locale-pack.mjs` 的 `LOCALES`（段名、段数、boot 段序号
  都从它派生，加一种语言只需加一项 + 一份 JSON）。浏览器运行时**不读**这些 JSON —— bundle 是
  classic script、宿主零转译、插件路由不服务子目录 —— 所以词典必须内联，只是不再手工维护
  （`CONTRACT.md` §22）。
  > Edit copy in `locale/*.json` only (8 files, 624 keys each; `LOCALES` in `scripts/locale-pack.mjs` is
  > the single truth source for the language list — segment names, segment count and the boot index are
  > derived from it). The eight blocks inside `client.js` are generated into eight `src/` segments by
  > `scripts/locale-pack.mjs --write`; `--check` (also run by `prepare`) fails on any drift. The JSON is
  > never fetched at runtime — the bundle is a classic script and the plugin route does not serve
  > subdirectories — so the dictionaries stay inlined and synchronous (`CONTRACT.md` §22).

- **改动怎么生效 / How a change takes effect**：改 `client.js` 什么都不用做（DSH 自带客户端 HMR，
  已打开的标签页会被热替换）；**改 `client.*.js` chunk 时请连带 `touch client.js` 或重启宿主** ——
  chunk 的 URL 绑的是 `client.js` 的 rev，只改 chunk 不换 rev，浏览器会继续用旧的那份（见 `NOTES.md`
  §122 与 `CONTRACT.md` §14.5）；改 `index.js` / `core/**` **必须重启宿主**（命令行启动的宿主就重新
  运行 `dsh web`，官方桌面端就退出并重新打开 DeepSeek Harness）；换包（改名、换 spec、换安装目标）
  同样必须重启。
  > `client.js` changes need nothing (DSH ships client HMR, open tabs are hot-swapped); for a
  > `client.*.js` **chunk**, touch `client.js` or restart the host as well — a chunk's URL carries the
  > *entry's* rev, so a chunk-only edit is not re-fetched (`NOTES.md` §122, `CONTRACT.md` §14.5);
  > `index.js` / `core/**` changes **require restarting the host** (re-run `dsh web` after a
  > command-line start, or quit and reopen DeepSeek Harness in the desktop app); swapping the package
  > itself does too.
- **重启的代价 / The cost of a restart**：重启会**终止所有等待确认的会话**，重开标签页找不回来 ——
  宿主半改动请攒批，能在 `client.js` 一侧解决的就别动宿主半。
  > A restart **kills every session waiting for confirmation**, and reopening the tab will not bring it
  > back — batch host-side changes, and prefer solving things on the `client.js` side.
- **构建戳 / Build fingerprint**：页面「状态」卡的构建戳有三态 —— `与宿主一致` / `页面版本已过期` /
  `构建戳未知`；`data-build-match` 就是它（`unknown` 永远不会被当成过期）。一条命令即可核对：
  > The status card's build fingerprint has three states, and `unknown` is never treated as stale. Check it with:
  ```js
  await (await fetch('/prompt-setting/ping')).json()   // → clientBuild: {hash, size, mtime, chunks: [{name, hash, …}]}, launchKind: "cli" | "desktop" | "unknown"
  document.querySelector('[data-plugin="dsh-prompt-setting"]').dataset.buildMatch   // "true" | "false" | "unknown"
  document.querySelector('[data-plugin="dsh-prompt-setting"]').dataset.buildLoaded  // "client.history.js:<hash>,…" | "none" —— 本页真正加载过的每个 chunk
  ```

## 出问题时 / When something goes wrong

插件挂掉**不会**影响 DSH 启动与界面，所以**终端是唯一的信号渠道** —— 不看启动终端，你只会觉得
「插件没生效」。先跑只读自检，它会打印四种 boot 失败形态的终端签名、peer 范围结论与救援步骤：

> A broken plugin never affects DSH startup or the UI, which makes **the terminal the only signal**.
> Run the read-only self-check first: it prints the terminal signature of the four boot failure modes, the
> peer-range verdict and the rescue steps.

```bash
node scripts/check-compat.mjs
```

## 文档 / Docs

| 文档 / Document | 内容 / Contents |
| --- | --- |
| [CONTRACT.md](https://github.com/zangxx66/dsh-prompt-setting/blob/main/packages/dsh-prompt-setting/CONTRACT.md) | 冻结的 REST 契约：每个字段、动作枚举、字段上限、每一个 4xx。<br>The frozen REST contract: every field, action enum, size limit and 4xx. |
| [NOTES.md](https://github.com/zangxx66/dsh-prompt-setting/blob/main/packages/dsh-prompt-setting/NOTES.md) | 设计取舍与真机实测记录（含未验证项、已推翻的旧结论）。<br>Design trade-offs and on-machine measurements (including untested items). |
| [CHANGELOG.md](https://github.com/zangxx66/dsh-prompt-setting/blob/main/CHANGELOG.md) | 每个版本的用户可感知变更（中英对照）。<br>User-visible changes per release (bilingual). |
| [README_zh.md](https://github.com/zangxx66/dsh-prompt-setting/blob/main/README_zh.md) / [README.md](https://github.com/zangxx66/dsh-prompt-setting/blob/main/README.md) | 仓库总体说明（中文 / English）。<br>The repository-level overview (Chinese / English). |

## 许可证 / License

MIT —— 见 [LICENSE](https://github.com/zangxx66/dsh-prompt-setting/blob/main/LICENSE)
（`LICENSE` 随本包一起发布 / shipped with the package）。


## DSH 0.4 工作区多目录 / Multi-directory workspaces (g-112)

DSH 0.4.0-alpha.1 的 environment 可以有多个有序本地目录。插件按会话日志最后一条
`environment/change` 指向的 environment 的 `resources` 顺序分层：**用户层 → 目录层**，
靠后目录覆盖靠前同名普通段；「我的 Prompt」沿用覆盖 / 叠加语义逐层派生。每个目录层都能在
「查看范围」中单独选中并读写自己的 `.dsh-prompt-setting/overrides.json`（请求参数
`dir` 是响应 `workspaceLayers[].id`）。缺字段、目录不存在 / 非目录 / 控制字符 / 重复目录
按 §27 fail-safe，不猜、不跨目录；旧 `workspace.path` 与 0.4 单目录结果不变。
`GET /prompt-setting/overrides`（顶层）与 `GET /prompt-setting/snapshot`
（`layers.workspaceLayers`）逐个列出目录层，导出 / 导入与 `presets.applied` 校验同步
覆盖附加目录 root。

The optional `dir` parameter (body or query) selects one layer from the response's
`workspaceLayers` — every directory can be read/written in its own overrides file.
Legacy `workspace.path` and single-directory environments are unchanged. See CONTRACT.md §27.

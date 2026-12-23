/**
 * Client-source assertions (`scripts/client-build.mjs`, g-075 阶段 1 + 阶段 2).
 *
 * 阶段 1 的意义是一个等式：**`src/` 渲染出来的东西 == 今天的 `client.js`**，逐字节。
 * 阶段 2 加了一行头注，于是等式升级成更强的一条：**`src/` 渲染出来的东西去掉头注后
 * == 阶段 1 的产物**，仍然逐字节。后者同时证明「段边界只在连续区间内部换了切点、
 * 一行代码都没移动」（方案 §5.2 阶段 2 判据 2），因为任何一次搬迁都会让某个字节
 * 落在不同的相对位置上，等号立刻破裂。所以这里按证据强度分四层：
 *   1. **逐字节**：`stripBanner(renderClient())` == 段真源坐标下的 `client.js`，
 *      且每段等于 §5.1 表里那个区间的行切片（零移动的机器证明）；
 *   2. **结构**：段数与总行数都从下面的 `SEGMENTS` 表/磁盘产物派生 —— 段一一对应
 *      §5.1 的连续区间、每段 ≤ 1200 行、字典序 == 代码顺序、段间不插分隔符、无 CR、
 *      末尾换行一致（g-092 起不再写死「19 段 / 15399 行」这两个魔数）；
 *   3. **头注**：它是纯前缀、在 fingerprint `begin` 之前、**不进指纹**（hash/size
 *      与去头注后完全相同），而且磁盘上的 `client.js` 真的带着它；
 *   4. **负向对照**：在一次性包目录里改一行 `src/`（或只改 `client.js`）之后
 *      `--check` 必须非零退出 —— 否则上面的「等价」只是没人验证过的巧合。
 *
 * 门禁三态（N/A / FILES / NOT-SHIPPED）在本文件里用注入的 `listDir` 做纯函数覆盖；
 * 它在真实发布路径上的行为由 `test/prepare.test.mjs` 端到端覆盖。
 *
 * Run: `node --test`
 */
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { FINGERPRINT_BEGIN, fingerprintOf } from '../core/build.js';
import { PREPARE_FAIL, PREPARE_OK } from '../core/prepare.js';
import { clientChunkStamps } from '../core/store.js';
import {
  CLIENT_SRC_DIR,
  GENERATED_BANNER,
  SEGMENT_DECLARATION,
  concatSegments,
  inspectClientDrift,
  inspectClientSource,
  readSegments,
  renderClient,
  segmentNames,
  stripBanner,
  stripDeclaration,
} from '../scripts/client-build.mjs';
import { readDeclaredStamps, sameStamps, writeDeclaredStamps } from '../scripts/client-chunks.mjs';

const here = dirname(fileURLToPath(import.meta.url));
/** 包根目录 —— 生成物、真源段、清单脚本都住在这里。 */
const packageDir = join(here, '..');
const CLIENT_PATH = join(packageDir, 'client.js');
const clientSource = readFileSync(CLIENT_PATH, 'utf8');
const packageJson = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8'));

/**
 * §5.1 目标段表的连续区间，**写死在这里**（与文档表格逐个数字对应）。
 *
 * 这份表刻意不从 `src/` 派生：它要能发现「段边界被改动」，而派生出来的表永远同意
 * 自己。列出的顺序就是代码顺序，也就是文件名字典序。段数/总行数一律从这张表或磁盘
 * 产物派生，**不再出现第二个魔数**（g-092）。
 *
 * g-086 加了一段：`conversation.input.dock` 的装配状态栏住在 `16-composer-bar.js`
 * （插在页面模型之后、boot 之前 —— 只重切、不移动，boot 段原样下移）。
 * g-089 再加一段：状态栏的**动态刷新**（写广播/可见性/单飞节流）住在
 * `17-composer-bar-live.js`（同样插在 boot 之前，boot 段改名为 `18-boot.js`）。
 * g-097 把提示词注入面板放在 `18-prompt-inspector.js`（locale 生成段之前，序号 18），
 * locale 生成段随之后移，boot 段回到最后（0.3.0 起为 `26-boot.js`）。（第 9 语言时
 * locale 段会铺到 22，boot 再顺延为 23——生成器按 LOCALES 派生，无需手工清单。）
 * g-092 把 locale 生成段从 1 段扩成多段；0.3.0 起每段 1 语言（原先 2 语言恰好用满
 * 1200 行预算，新增 12 个面板键后放不下）：locale 段为 `02` + `19–25`（`27` 段，
 * boot 顺延为 `26-boot.js`）。段名/段数/boot 序号全部由 `LOCALES` 派生，新增语言无需
 * 手工清单。
 */
const SEGMENTS = [
  [1, 215, '00-entry.js'],
  [216, 1008, '01-shared-head.js'],
  [1009, 1639, '02-locale.js'],
  [1640, 2241, '03-facilities.js'],
  [2242, 3192, '04-helpers-a.js'],
  [3193, 3804, '05-helpers-b.js'],
  [3805, 4469, '06-tree.js'],
  [4470, 5119, '07-stage2.js'],
  [5120, 5861, '08-chrome-a.js'],
  [5862, 6741, '09-chrome-b.js'],
  [6742, 7936, '10-toaster-mine.js'],
  [7937, 8547, '11-chunks.js'],
  [8548, 9188, '12-update.js'],
  [9189, 10381, '13-page-a.js'],
  [10382, 11573, '14-page-b.js'],
  [11574, 12510, '15-page-c.js'],
  [12511, 13670, '16-composer-bar.js'],
  [13671, 14868, '17-composer-bar-live.js'],
  [14869, 16068, '18-prompt-inspector.js'],
  [16069, 16699, '19-locale-b.js'],
  [16700, 17330, '20-locale-c.js'],
  [17331, 17961, '21-locale-d.js'],
  [17962, 18592, '22-locale-e.js'],
  [18593, 19223, '23-locale-f.js'],
  [19224, 19854, '24-locale-g.js'],
  [19855, 20485, '25-locale-h.js'],
  [20486, 21193, '26-boot.js'],
];

/**
 * 段真源坐标下的 `client.js`：磁盘产物去掉生成物头注。
 *
 * 文档里的 `client.js:行` 引用、§1.3/§5.1 两张表、以及每个段文件的区间，全部记在这
 * 个坐标系里 —— 头注由生成器注入、不属于任何段，所以「无头注」才是稳定坐标。
 */
const clientBody = stripBanner(clientSource);
/** `clientBody` 的实际行（末尾换行不产生一行）。 */
const clientLines = clientBody.split('\n');

/** 一个一次性包目录：只放 `client-build.mjs` 读得到的东西。 */
function throwawayPackage(without = []) {
  const root = mkdtempSync(join(tmpdir(), 'dsh-client-build-'));
  // `locale/` is part of the runtime module graph since g-106: `core/host-locale.js`
  // imports `locale/host/*.json`, and the client-build gate imports `core/`.
  for (const dir of ['core', 'scripts', 'locale', CLIENT_SRC_DIR]) {
    cpSync(join(packageDir, dir), join(root, dir), { recursive: true });
  }
  for (const name of readdirSync(packageDir)) {
    if (name === 'client.js' || /^client\.[A-Za-z0-9][A-Za-z0-9._-]*\.js$/.test(name)) {
      cpSync(join(packageDir, name), join(root, name));
    }
  }
  // g-077 负向对照用：副本里删掉指定的段（`client.js` 保持发布面那一份不动）。
  for (const name of without) rmSync(join(root, CLIENT_SRC_DIR, name));
  return root;
}

/** 在包目录里跑一次生成器。 */
function runBuild(root, ...flags) {
  return spawnSync(process.execPath, ['scripts/client-build.mjs', ...flags], { cwd: root, encoding: 'utf8' });
}

test('client source: src/ renders the shipped client.js byte for byte', () => {
  const segments = readSegments();
  assert.equal(segments.length, SEGMENTS.length);
  assert.equal(renderClient(), clientSource, '生成物（含头注）必须与磁盘上的 client.js 逐字节相同');
  // 头注是唯一多出来的东西：剥掉它，剩下的就是段真源坐标下的 client.js。
  assert.equal(stripBanner(renderClient()), clientBody);
  // 声明行不进产物，段间也不插分隔符 —— 所以拼接结果与「去掉头注的产物」逐字节相同。
  assert.equal(concatSegments(segments), clientBody);
  // 阶段 2 的「全有或全无」在这里是正面：每个段都必须带声明行。
  for (const segment of segments) {
    assert.equal(segment.declares, true, `${segment.name} 缺段首声明行`);
  }
});

test('client source: every segment is its §5.1 region, in code order and with no gaps', () => {
  const segments = readSegments();
  assert.deepEqual(
    segments.map((segment) => segment.name),
    SEGMENTS.map((segment) => segment[2]),
    '文件名字典序必须就是 §5.1 目标段表的区间顺序',
  );
  let consumed = 0;
  for (const [position, segment] of SEGMENTS.entries()) {
    const [from, to, name] = segment;
    const read = segments[position];
    assert.equal(read.index, position, `${name} 的两位前缀必须是它的段序号`);
    assert.equal(read.lines, to - from + 1, `${name} 的行数`);
    assert.ok(read.lines <= 1200, `${name} 有 ${read.lines} 行，超过 1200 行预算（阶段 2 判据 3）`);
    // 零移动的机器证明：这一段去掉声明行之后，就是 client.js 里那几行，一行不差。
    assert.equal(
      stripDeclaration(read.text),
      `${clientLines.slice(from - 1, to).join('\n')}\n`,
      `${name} ≠ client.js:${from}-${to}（段边界被改动，或代码被搬动）`,
    );
    // 声明行不进产物 ⇒ 段在生成物中的偏移就是区间本身：单调递增且无空隙（判据 3）。
    assert.equal(consumed, from - 1, `${name} 与上一段之间有空隙或重叠`);
    consumed += read.lines;
  }
  assert.equal(consumed, clientLines.length - 1, '段必须恰好铺满段真源坐标的 client.js');
  assert.equal(consumed, SEGMENTS[SEGMENTS.length - 1][1], '段表末行 == 铺满的行数（表自身自洽）');
});

test('client source: the generated banner is a pure prefix outside the fingerprint region', () => {
  const bannerLines = GENERATED_BANNER.split('\n').length - 1;
  assert.ok(bannerLines >= 8 && bannerLines <= 15, `头注 ${bannerLines} 行，应落在 8–15 行（方案 §9-4）`);
  assert.equal(GENERATED_BANNER.endsWith('\n'), true, '头注必须以换行结束，否则剥离后粘连第一行');
  // 磁盘上的 client.js 真的带着它（而不是「生成器会加、产物里却没有」）。
  assert.equal(clientSource.startsWith(GENERATED_BANNER), true, 'client.js 顶部就是生成物头注');
  assert.notEqual(clientBody, clientSource, '头注必须真的改变了字节，否则阶段 2 的头注没落地');
  assert.equal(stripBanner(clientSource.slice(GENERATED_BANNER.length)), clientBody, '剥离是精确的逆');
  assert.equal(stripBanner(clientBody), clientBody, '没有头注时是恒等操作（阶段 1 的实况）');
  // 判据 3：头注落在 fingerprint begin 标记之前。
  assert.ok(
    clientSource.indexOf(GENERATED_BANNER) < clientSource.indexOf(FINGERPRINT_BEGIN),
    '头注必须在 build-fingerprint begin 之前，否则它会进指纹',
  );
  // 不污染指纹（方案 §5.2 R1-1 实测口径）：含头注与去头注的 hash/size 必须完全相同。
  assert.deepEqual(fingerprintOf(clientSource), fingerprintOf(clientBody), '头注不得移动构建摘要');
});

test('client source: concatenation inserts no separator, no CR, and keeps the trailing newline', () => {
  for (const segment of readSegments()) {
    assert.equal(segment.text.includes('\r'), false, `${segment.name} 含 CR`);
    assert.equal(segment.text.endsWith('\n'), true, `${segment.name} 末尾缺换行`);
  }
  assert.equal(clientSource.includes('\r'), false, 'client.js 是纯 LF');
  assert.equal(clientBody.endsWith('});\n'), true, '末字节仍是 `});\\n`');
  assert.equal(clientBody.endsWith('\n\n'), false);
});

test('client source: the segment order still satisfies the two order-sensitive assertions', () => {
  // 方案 §5.2「段序敏感」：`test/client.test.mjs:2538-2542` 断言 `renderConfirm` 的
  // scrim 在 `renderRegionDialog` 之前（1200 先于 1000）。只重切、不移动 ⇒ 天然满足；
  // 这道断言就是「谁把这两个块搬反了」的机器证明。
  assert.ok(
    clientBody.indexOf('function renderConfirm') < clientBody.indexOf('function renderRegionDialog'),
    'renderConfirm 必须在 renderRegionDialog 之前',
  );
  assert.ok(clientBody.indexOf('scrimStyle(1200)') < clientBody.indexOf('scrimStyle(1000)'));
});

test('client source: the CHUNK_STAMPS manifest is already in sync (the generator is idempotent)', () => {
  // 方案 §5.2 判据 5：正常状态下 --write 的产物与磁盘逐字节相同 ⇒ git diff 为空、
  // mtime 不变（§8-R5 的页面重载噪音由此消失）。清单块在段内，所以幂等式在段真源
  // 坐标下成立；头注只是前缀，不参与重算。
  const stamps = clientChunkStamps(packageDir);
  assert.equal(writeDeclaredStamps(clientBody, stamps), clientBody);
  assert.equal(sameStamps(readDeclaredStamps(clientBody), stamps), true);
  assert.equal(renderClient(), GENERATED_BANNER + writeDeclaredStamps(concatSegments(readSegments()), stamps));
});

test('client source: line budget — stage 2 converges to §5.1, so no segment exceeds 1200', () => {
  const segments = readSegments();
  const over = segments.filter((segment) => segment.lines > 1200).map((segment) => `${segment.name}:${segment.lines}`);
  // 阶段 1 超预算的三个（12-helpers/15-chrome/21-page）必须在这里消失。
  assert.deepEqual(over, [], `仍有超预算段：${over.join('、')}`);
  assert.equal(segments.length, SEGMENTS.length, '段数 == §5.1 表（0.3.0：7 个单语言 locale 段 + 26-boot，共 27 段）');
  assert.equal(segments.reduce((sum, segment) => sum + segment.lines, 0), clientLines.length - 1, '总行数从产物派生');
  assert.equal(Math.max(...segments.map((segment) => segment.lines)) <= 1200, true, '每段 ≤1200（0.3.0 起 locale 段每段 1 语言，最大段约 1200 行）');
});

test('client source: the manifest ships src/ and wires the two build scripts', () => {
  assert.ok(packageJson.files.includes(CLIENT_SRC_DIR), 'src/ 必须随包发布（真源要能随安装到达用户机器）');
  assert.equal(packageJson.scripts['client:build'], 'node scripts/client-build.mjs --write');
  assert.equal(packageJson.scripts['client:check'], 'node scripts/client-build.mjs --check');
});

test('client source: segment names are the order, and unusable names are refused', () => {
  assert.deepEqual(
    segmentNames(['02-b.js', '00-a.js', '01-c.js']).map((segment) => segment.name),
    ['00-a.js', '01-c.js', '02-b.js'],
  );
  // 非 .js 条目（说明文档等）不参与拼接。
  assert.deepEqual(segmentNames(['00-a.js', 'README.md', 'notes.txt']).map((segment) => segment.name), ['00-a.js']);
  // 形状不对的段名一律拒绝：静默跳过会让生成物少一段，而 --check 只能报"不一致"。
  assert.throws(() => segmentNames(['0-a.js']), /命名/);
  assert.throws(() => segmentNames(['00-A.js']), /命名/);
  assert.throws(() => segmentNames(['helpers.js']), /命名/);
  assert.throws(() => segmentNames(['00-a.js', '00-b.js']), /重复/);
  // 真包的段名本身就是顺序，且与 §5.1 表一致（不靠一份手工清单）。
  assert.deepEqual(
    segmentNames(readdirSync(join(packageDir, CLIENT_SRC_DIR))).map((segment) => segment.name),
    SEGMENTS.map((segment) => segment[2]),
  );
});

test('client source: the stage-2 declaration line is stripped, and a half-declared set is refused', () => {
  const plain = 'a();\n';
  assert.equal(stripDeclaration(plain), plain, '没有声明行时是恒等操作');
  assert.equal(stripDeclaration(`${SEGMENT_DECLARATION}\na();\n`), plain);
  assert.throws(() => stripDeclaration(`${SEGMENT_DECLARATION} a();\n`), /独占一行/);
  assert.equal(
    concatSegments([
      { name: '00-a.js', text: `${SEGMENT_DECLARATION}\na();\n` },
      { name: '01-b.js', text: 'b();\n' },
    ]),
    'a();\nb();\n',
    '声明不进产物，且段间仍不插分隔符',
  );
  const declaredDir = () => ['00-a.js', '01-b.js'];
  const mixed = {
    readDir: declaredDir,
    read: (relPath) => (relPath.endsWith('00-a.js') ? `${SEGMENT_DECLARATION}\na();\n` : 'b();\n'),
  };
  assert.throws(() => readSegments(packageDir, mixed), /全有或全无/);
  const uniform = {
    readDir: declaredDir,
    read: (relPath) => `${SEGMENT_DECLARATION}\n${relPath.includes('00') ? 'a();' : 'b();'}\n`,
  };
  assert.equal(concatSegments(readSegments(packageDir, uniform)), 'a();\nb();\n');
});

test('client source: the publish gate is tri-state (N/A / FILES / NOT-SHIPPED)', () => {
  const files = ['index.js', 'core', 'client.js', 'client.*.js', 'locale', 'scripts'];
  const shipped = [...files, CLIENT_SRC_DIR];
  const realDir = () => readdirSync(join(packageDir, CLIENT_SRC_DIR));

  // N/A：既没目录也没声明 ⇒ 通过（合法的无 src 包，例如最小 fixture 包）。
  const nA = inspectClientSource(files, { listDir: () => null });
  assert.equal(nA.level, PREPARE_OK);
  assert.equal(nA.code, 'CLIENT-SRC-N/A');

  // FILES：声明了但目录不在（或目录里没有可用段文件）⇒ FAIL。
  for (const listing of [() => null, () => [], () => ['README.md'], () => ['helpers.js'], () => ['00-a.js', '00-b.js']]) {
    const finding = inspectClientSource(shipped, { listDir: listing });
    assert.equal(finding.level, PREPARE_FAIL);
    assert.equal(finding.code, 'CLIENT-SRC-FILES');
  }

  // NOT-SHIPPED：段在，但 files 白名单不覆盖 ⇒ FAIL（安装时会被裁掉）。
  const notShipped = inspectClientSource(files, { listDir: realDir });
  assert.equal(notShipped.level, PREPARE_FAIL);
  assert.equal(notShipped.code, 'CLIENT-SRC-NOT-SHIPPED');

  // 真包：段在、也声明了，且重建结果与磁盘产物逐字节一致 ⇒ ok。
  const ok = inspectClientSource(packageJson.files, { listDir: realDir });
  assert.equal(ok.level, PREPARE_OK);
  assert.equal(ok.code, 'CLIENT-SRC');
  assert.match(ok.message, new RegExp(`${SEGMENTS.length} 个段文件`), '段数从 §5.1 表派生，不再写死');
  assert.match(ok.message, /与 client\.js 逐字节一致/);

  // §5.1 那份区间表在测试里仍然**写死**（它是「零移动」断言的坐标），但 g-077 起它不再是
  // `prepare` 的集合真源：这里只钉「测试表 == 磁盘 src/」，文档那一侧由 docs/check-refs.mjs 管。
  assert.deepEqual(
    SEGMENTS.map((segment) => segment[2]),
    segmentNames(readdirSync(join(packageDir, CLIENT_SRC_DIR))).map((segment) => segment.name),
  );
});

test('client source: completeness is anchored on the artifact, not on a hand-kept list (g-077)', () => {
  // 立论（实测见 NOTES.md）：删掉一个段再跑 `client-build --write`，任何**从目录派生**的
  // 清单都会跟着少一段、两边照样「一致」——「应该有哪些段」无法从 `src/` 自身派生。唯一
  // 不依赖手工清单的锚是磁盘上的产物 `client.js`。下面三种不完整必须全部被抓，且消息可操作。
  const cases = [
    {
      label: '缺一个段',
      make: () => throwawayPackage(['12-update.js']),
    },
    {
      label: '多出一个陌生段',
      make: () => {
        const root = throwawayPackage();
        writeFileSync(join(root, CLIENT_SRC_DIR, '99-extra.js'), `${SEGMENT_DECLARATION}\nconst extra = 1;\n`);
        return root;
      },
    },
    {
      label: '段内被改了一行',
      make: () => {
        const root = throwawayPackage();
        const target = join(root, CLIENT_SRC_DIR, '12-update.js');
        writeFileSync(target, readFileSync(target, 'utf8').replace('\n', '\n// one edited line\n'));
        return root;
      },
    },
  ];
  for (const { label, make } of cases) {
    const root = make();
    try {
      const finding = inspectClientDrift({ packageDir: root, clientSource });
      assert.equal(finding.level, PREPARE_FAIL, `${label}: 必须 FAIL`);
      assert.equal(finding.code, 'CLIENT-SRC-DRIFT', `${label}: 独立 code`);
      assert.match(finding.message, /首处差异在第 \d+ 行/, `${label}: 必须给出首个差异位置`);
      assert.match(finding.message, /node scripts\/client-build\.mjs --write/, `${label}: 指引必须可操作`);
      assert.match(finding.message, /手工段名清单/, `${label}: 口径要说明不依赖手工清单`);
      // 同一条漂移也要能从发布门（`prepare` 调用的那个入口）冒出来。
      const throughGate = inspectClientSource(packageJson.files, {
        listDir: () => segmentNames(readdirSync(join(root, CLIENT_SRC_DIR))).map((segment) => segment.name),
        clientSource,
        render: () => renderClient({ packageDir: root }),
      });
      assert.equal(throughGate.level, PREPARE_FAIL, `${label}: 发布门必须一起红`);
      assert.equal(throughGate.code, 'CLIENT-SRC-DRIFT');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
  // 负向对照的反面：健康包上同一组入口必须绿。
  const healthy = inspectClientDrift({ clientSource });
  assert.equal(healthy.level, PREPARE_OK);
  assert.equal(healthy.code, 'CLIENT-SRC-DRIFT');
  assert.match(healthy.message, /逐字节一致/);
  // 安装现场 IO（判据 6）：`prepare` 把已读到的 client.js 经 `clientSource` 传进来，drift
  // **不再读盘**那份 1.2 MB。机器证明：给一个**不存在**的 packageDir 注入产物字节与渲染
  // 结果，它必须照样判绿 —— 若它仍偷偷读 `packageDir/client.js`，这里会变成 FAIL。
  const virtual = inspectClientDrift({
    packageDir: join(packageDir, 'no-such-dir-for-g077'),
    clientSource,
    render: () => clientSource,
  });
  assert.equal(virtual.level, PREPARE_OK, '注入 clientSource 后不得再读磁盘 client.js');
  // 反向也能 fail-closed：既不注入、目录也不存在 ⇒ 明确 FAIL，而不是静默放行。
  const unreadable = inspectClientDrift({ packageDir: join(packageDir, 'no-such-dir-for-g077') });
  assert.equal(unreadable.level, PREPARE_FAIL);
  assert.match(unreadable.message, /读不到 client\.js/);
  // 判据 2：`scripts/` 下不再有任何手工段名清单（grep 可验，这里是机器化版本）。
  const scriptsText = readdirSync(join(packageDir, 'scripts'))
    .filter((name) => name.endsWith('.mjs'))
    .map((name) => readFileSync(join(packageDir, 'scripts', name), 'utf8'))
    .join('\n');
  assert.doesNotMatch(scriptsText, /EXPECTED_SEGMENTS/, 'scripts/ 下不得再有手工段名清单');
});

test('client build --check: a healthy copy is green, and one edited src/ line is red', () => {
  const root = throwawayPackage();
  try {
    const healthy = runBuild(root, '--check');
    assert.equal(healthy.status, 0, `副本本身必须是绿的\n${healthy.stdout}\n${healthy.stderr}`);

    const relPath = join(CLIENT_SRC_DIR, '12-update.js');
    const text = readFileSync(join(root, relPath), 'utf8');
    assert.equal(text.startsWith(SEGMENT_DECLARATION), true, '段首声明必须在第 1 行');
    writeFileSync(join(root, relPath), text.replace('\n', '\n// one edited line\n'));
    const edited = runBuild(root, '--check');
    assert.notEqual(edited.status, 0, `改了 src/ 却通过了\n${edited.stdout}`);
    assert.match(edited.stderr, /不一致/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('client build --check: editing the generated client.js alone is red too', () => {
  const root = throwawayPackage();
  try {
    const target = join(root, 'client.js');
    writeFileSync(target, readFileSync(target, 'utf8').replace('\n', '\n// hand-edited generated file\n'));
    const run = runBuild(root, '--check');
    assert.notEqual(run.status, 0, `手改生成物却通过了\n${run.stdout}`);
    assert.match(run.stderr, /不一致/);
    // 头注落在第一行：任何手改都会先撞上它，而不是撞上别的东西。
    assert.equal(readFileSync(join(root, 'client.js'), 'utf8').split('\n')[0], GENERATED_BANNER.split('\n')[0]);
    assert.equal(readFileSync(join(root, CLIENT_SRC_DIR, '00-entry.js'), 'utf8').startsWith(SEGMENT_DECLARATION), true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('client source: a symlinked entry point really runs — it never exits 0 with no output', () => {
  // g-076 项 1 的回归用例（可复现原缺陷）：把三处入口各软链到别处再调用。
  // 旧守卫 `fileURLToPath(import.meta.url) === process.argv[1]` 在软链下恒为假
  // （`import.meta.url` 已 realpath、`argv[1]` 是字面路径）⇒ 守卫整段跳过，
  // 进程 **exit 0 且零输出**：`--check` 报不出不一致、`--bogus` 的参数校验也不跑。
  // 判据是「要么正常执行、要么非零退出」，所以这里对每个脚本同时钉住两件事：
  //   ① 软链调用与正常调用的行为一致（stdout 逐字相同 ⇒ 真的跑了 main）；
  //   ② 绝不出现「exit 0 + 零输出」这个假绿形态。
  const scripts = ['client-build.mjs', 'client-chunks.mjs', 'locale-pack.mjs'];
  const root = mkdtempSync(join(tmpdir(), 'dsh-entry-symlink-'));
  try {
    for (const script of scripts) {
      const link = join(root, script);
      symlinkSync(join(packageDir, 'scripts', script), link);
      const direct = spawnSync(process.execPath, [join('scripts', script), '--check'], { cwd: packageDir, encoding: 'utf8' });
      const linked = spawnSync(process.execPath, [link, '--check'], { cwd: packageDir, encoding: 'utf8' });
      assert.equal(direct.status, 0, `${script}: 正常调用必须绿\n${direct.stdout}\n${direct.stderr}`);
      assert.notEqual(linked.stdout.trim(), '', `${script}: symlink 调用零输出（守卫没跑 main）`);
      assert.equal(linked.stdout, direct.stdout, `${script}: symlink 调用必须跑出与正常调用相同的结果`);
      assert.equal(linked.status, 0, `${script}: symlink 调用下 --check 应是绿\n${linked.stderr}`);

      // 未知参数：client-build / locale-pack 会当场拒绝（exit 2）；client-chunks 不校验
      // 参数，但无论如何都必须**执行**（有输出），而不是静默 0。旧缺陷下三者都是
      // 「exit 0 + 零输出」，所以这条断言在旧代码上是红的。
      const bogus = spawnSync(process.execPath, [link, '--bogus'], { cwd: packageDir, encoding: 'utf8' });
      const silentZero = bogus.status === 0 && `${bogus.stdout}${bogus.stderr}`.trim() === '';
      assert.equal(silentZero, false, `${script}: symlink + --bogus 静默 exit 0 且零输出（假绿）`);
    }
    // 参数校验仍在：symlink 调用下 `--bogus` 必须是被拒绝的那一类（不是被跳过的那一类）。
    for (const script of ['client-build.mjs', 'locale-pack.mjs']) {
      const link = join(root, script);
      const bogus = spawnSync(process.execPath, [link, '--bogus'], { cwd: packageDir, encoding: 'utf8' });
      assert.equal(bogus.status, 2, `${script}: 未知参数必须被拒绝（exit 2），而不是静默跳过`);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

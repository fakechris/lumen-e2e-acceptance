<div align="center">

<img src="./assets/logo.svg" alt="Lumen E2E Acceptance" width="96" height="96" />

# Lumen E2E Acceptance

**别再让 Coding Agent 既当运动员又当裁判，糊弄你的 UI 验收。**

[![CI](https://github.com/fakechris/lumen-e2e-acceptance/actions/workflows/ci.yml/badge.svg)](https://github.com/fakechris/lumen-e2e-acceptance/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/%40lumenopen%2Fe2e-acceptance?color=0ea5e9)](https://www.npmjs.com/package/@lumenopen/e2e-acceptance)
[![License: MIT](https://img.shields.io/badge/License-MIT-22c55e.svg)](./LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-%E2%89%A5%2022-38bdf8.svg)](https://nodejs.org)
[![Agents](https://img.shields.io/badge/Skill-Claude%20Code%20%7C%20Codex%20%7C%20Cursor%20%7C%20Antigravity%20%7C%20OpenClaw-818cf8.svg)](#安装方式)

[English](./README.md) | 简体中文

</div>

---

**`@lumenopen/e2e-acceptance`** 是一套完全自包含的 **Agent Skill + CLI 工具链**（支持 **Claude Code、Codex、Cursor、Antigravity、OpenClaw**），将真实 UI 的端到端验收从*「模型自称测过了」*升级为*「系统证明每条断言都能被破坏变红、自动抓取了原始 DOM/网络/截图证据、且 100% 覆盖了冻结契约中的每一条 `must` 需求」*。

**零外部视频后期依赖**（无需 `open-capture` 等外部插件）、无云端服务依赖、全仓仅 **1 个** npm 运行时依赖（`playwright-core`）。从 SHA-256 契约冻结、防偷懒声明式 Spec、变异反证（`m1..m4`）、双模式独立盲审、到自研原生 FFmpeg 视频后期精修（闲置等待 `4x` 自动快进、焦点平滑缩放、`yuv420p` 色度安全的 `#111318` 隐私遮罩、时间轴毫秒级双向重映射）与离线单文件交互报告 `report.html`，**100% 本地闭环运行**。

---

## 效果预览

### 1. 双层时间轴离线交互报告 (`report.html`)

单文件离线 HTML 报告：支持主窗口与弹窗副视频（`main` / `popup-1`）一键切换、上层 BDD 场景分段条 + 下层校准到毫秒帧的断言刻度（支持 `←/→` 逐断言跳转、`F` 跳至失败点）、期望值与实测值并排比对、关联 HTTP 请求载荷、覆盖矩阵与盲审复核面板：

![双层时间轴离线交互验收报告](./assets/report-preview.png)

### 2. 录制实时 HUD 与色度安全隐私脱敏

录制期间在浏览器内自动注入：左上常驻需求进度 HUD（`R3 · S3 (3/3) · A5`）、顶部居中 BDD 步骤胶囊、右上断言实时 Toast（`✓` / `✕` + 失败红框闪烁）、发光合成光标与点击波纹，以及在像素编码前直接盖上的 `#111318` 隐私遮罩：

![录制实时 HUD 与隐私脱敏](./assets/hud-frame.png)

---

## 核心特性

- **从结构上根除「偷懒假绿」**：静态扫描器在启动浏览器前直接拦截 `s.assert(..., true)`、`passed: true` 字面量、`html`/`body` 过宽选择器，以及通过 `page.evaluate` / `page.route` 篡改页面的测试剧场行为。
- **变异反证引擎 (`probe`)**：一条断言变绿只说明「现在没报错」，只有证明「功能坏掉时它会变红」才算真断言。`probe` 自动注入 `m1`（基线版本对比）、`m2`（接口 HTTP 500 故障）、`m3`（目标 DOM/密钥变异）、`m4`（空数据 seed）——变异后依然常绿的空断言会被当场揪出并标为 **`refuted`**。
- **双模式独立盲审 (`verifier`)**：默认生成剥离了测试脚本源码与作者辩解的 `verifier-bundle.json`，由宿主直接拉起无源码视野的独立 Subagent 盲审（**零额外 API Key**）；CI 环境也支持直连任意 OpenAI 兼容接口。
- **100% 自研原生视频精修 (`polish`)**：内置纯 Node `zlib` 自编码 RGBA PNG 快进徽标（`>> 4x FAST`，即使精简版 FFmpeg 未编译 `libfreetype` 也能稳定渲染）+ 分段 `trim/setpts/crop/scale` 滤镜链，自动对 `>2.2s` 的大模型/异步等待做 `4x` 快进、对焦点控件平滑放大、打上防 `yuv420p` 色度渗漏的 `#111318` 脱敏遮罩，并将所有断言 `videoAtMs` 精确重映射回 `report.html`。
- **多标签页/弹窗录制 & 失败现场切片**：原生监听 OAuth / 审计新窗口（`recording-popup-1.mp4`），并对每条失败断言自动截取前后 3 秒短视频（`failures/<id>.mp4`）。
- **防盲区质量信号与黑盒独立准则 (v2.1)**：手动传入 `dimensions` 时强制与自动推断策略求并集（需显式 `dimensionWaivers` 才能豁免）；输出 `qualitySignals` 告警（弱 `textIncludes` 占比、非 happy 维度占比、有 `baseCommit` 时过度依赖 `m3`）；`probe` 支持目标集跑完即早退以大幅提速；`polish` 默认 `--max-zooms 12`、`--crf 25` 控制体积；并严禁照抄仓库现有单测文件构造验收用例。
- **默认开启的多 Agent 实时看板 Hub (v2.2–v2.3)**：所有阶段默认自动写入 `live-report.html`、`live-state.json`、`live-history.jsonl`，并按 `runId = sha256(resolve(outDir)).slice(0, 12)` 原子注册独立卡片到 `~/.e2e-acceptance/runs/<runId>.json`（零锁并发无冲突；`--no-live` 或 `E2E_LIVE=0` 可关闭，`CI=true` 自动跳过全局注册）。运行 `e2e-accept progress --serve`（**无需传 `--dir`**）即可一屏总览本机所有并发/近期 run；点击任意 **Scenarios & Todo** 行可弹出**实时刷新详情抽屉**（期望/实测对比、截图放大、`red → green` 标记，后台刷新不会关闭抽屉），并可直接点播已落盘的 10 秒视频切片。
- **抗崩溃原生分段录制 (v2.3)**：基于 Playwright 公开 `page.screencast` API（要求 `playwright-core >= 1.64`）+ FFmpeg 10 秒 MP4 分段（`segments/<surface>/manifest.json`），**全程不重建 `BrowserContext`**（完整保留内存态、SSE、WebSocket 与草稿）。采用真实时钟补帧（静态页面等待 60 秒依然占满 60 秒时间轴）；编码器崩溃或被强杀后，已完成分段完好保留、记录 `gaps[]` 并自动重启编码器，**绝不中断业务验收**；结尾零重编码无损拼接 `recording.mp4`，失败 3 秒切片原生支持跨分段截取。（`--record-mode legacy` 可回退至 `context.recordVideo`。）

---

## 安装方式

### 环境要求

- **Node.js** `>= 22`
- **Chromium** 或 Google Chrome（自动发现本机 Playwright 缓存或系统 Chrome；也可通过 `npx playwright-core install chromium` 安装）
- **FFmpeg 与 ffprobe** *(强烈推荐，可选)*：用于 H.264 `.mp4` / `.gif` 转码、`videoOffsetMs` 精确时间对齐、3 秒失败切片与原生 `polish` 后期（macOS: `brew install ffmpeg`，Linux: `sudo apt install ffmpeg`）

---

### 方式一：全局 npm 安装，CLI 和 Skill 一起升级（推荐）

```bash
npm install -g @lumenopen/e2e-acceptance@latest
e2e-accept install-skill --dry-run
e2e-accept install-skill
```

首次安装或从独立副本迁移时，先预览目标，确认后执行第三条命令。安装器会在已有的 `~/.skills`、`~/.agents/skills`、`~/.codex/skills`、`~/.claude/skills`、`~/.cursor/skills`、`~/.openclaw/skills` 下创建指向当前 npm 包的 `e2e-acceptance` 目录链接。共享目录按实际路径去重。没有上述目录时使用 `~/.agents/skills`。

只想更新一个目录时，把第三条命令换成 `e2e-accept install-skill --dir "$HOME/.skills"`。参数是存放各个 Skill 的父目录。原有目录或旧链接会先移到 `~/.skill-backups/`，具体位置见输出的 `backup`。旧链接只备份链接本身。重复执行会跳过正确的链接。恢复时先确认目标仍是本命令创建的链接，再移除该链接，将备份移回原位。

**以后升级只需第一条命令**，前提是仍使用同一 npm 全局安装路径。切换 nvm 的 Node 版本或更换全局安装路径后，重新安装并运行 `install-skill`。不要从临时 npx 缓存建立链接。更新后重新打开 Agent 会话加载新规则。独立复制的 Skill、项目级安装和插件市场版本仍由各自的渠道更新。

### 方式二：使用 skills CLI 单独安装

```bash
npx skills add fakechris/lumen-e2e-acceptance
```

### 方式三：按宿主安装 Plugin / Skill

#### Claude Code (Plugin Marketplace)

```bash
/plugin marketplace add fakechris/lumen-e2e-acceptance
/plugin install e2e-acceptance@lumen-e2e-acceptance
```

#### Codex（全局共享或项目级 `.agents/skills`）

```bash
# 用户级全局安装
git clone https://github.com/fakechris/lumen-e2e-acceptance.git ~/.lumen-e2e-acceptance
(cd ~/.lumen-e2e-acceptance && npm install)
mkdir -p ~/.agents/skills
ln -sfn ~/.lumen-e2e-acceptance/skills/e2e-acceptance ~/.agents/skills/e2e-acceptance

# 或仅挂载到当前项目 (.agents/skills/e2e-acceptance)
mkdir -p .agents/skills
ln -sfn ~/.lumen-e2e-acceptance/skills/e2e-acceptance .agents/skills/e2e-acceptance
```

#### Cursor

打开 **Cursor Settings → Plugins → Import** 导入 `https://github.com/fakechris/lumen-e2e-acceptance`（自动识别 `.cursor-plugin/plugin.json`），或将 `skills/e2e-acceptance` 软链到 `~/.cursor/skills/e2e-acceptance`。

#### Antigravity

```bash
mkdir -p ~/.gemini/config/plugins
ln -sfn /path/to/lumen-e2e-acceptance ~/.gemini/config/plugins/e2e-acceptance
```

#### 独立命令行 (`e2e-accept`)

```bash
# 通过 npm 全局安装
npm install -g @lumenopen/e2e-acceptance

# 或直接 npx 运行
npx @lumenopen/e2e-acceptance doctor
npx @lumenopen/e2e-acceptance smoke --out /tmp/e2e-smoke
```

---

## 使用示例：直接用自然语言指挥 Agent

用户旅程模式默认关闭，只有用户明确要求运行该模式才启用。BDD、完整验收、随机游走以及“无种子数据”等条件均不会自动触发。明确要求两种模式时，分别执行、分别报告。

| 你对 Agent 说 | `e2e-acceptance` 自动执行 |
| :--- | :--- |
| *「用用户旅程模式，从全新安装开始，不预置数据。让管理员和新成员一起完成第一份工作，第二次打开还能继续。允许模拟邮件和模型服务。」* | 操作代理只拿业务目标，自主看界面操作。成员必须收到实际邀请，独立验证员只读核对数据。宿主在 `journeys/summary.md` 标明模拟范围、受阻环节和旅程结论。 |
| *「合入前帮我给当前分支跑一遍完整的真实 UI E2E 验收并出报告」* | 在 `mktemp -d` 独立端口拉起隔离实例 → 从需求与 `git diff` 冻结 `contract.json` → `recon` 无录制摸清选择器 → 执行声明式 `scenario.spec.mjs` → `probe` 变异反证 → `polish` 视频快进精修 → 独立随机游走并核对状态、故障恢复与缺陷复现 → 拉起盲审 Subagent → 产出 `report.html`。 |
| *「验收表单改造：包括刷新持久化、空列表态和接口 500 报错恢复」* | 在 `G4` 维度门禁中强制要求 `happy`、`persistence`、`empty`、`error` 与 `integrity` 五个维度全覆盖；漏测任一维度直接判 `INCONCLUSIVE`（退出码 `2`）。 |
| *「录一下 OAuth 弹窗登录链路，注意把页面上的密钥脱敏」* | 同时录制 `main` 与 `popup-1` 多窗口视频，对 `[data-redact]` / 密码框实时打上 `#111318` 遮罩，跑 `privacy.secretAbsent` 扫描泄露，并将长等待自动 `4x` 加速。 |
| *「修掉刚才验收发现的红段 bug，证明回归已修复」* | 在**同一冻结 `contractHash`** 下带 `--prev-report` 全量重跑，在 `report.html` 的 **History** 标签页生成逐断言 `红 → 绿` 对比证据。 |

---

## 为什么传统 Agent E2E 总在偷懒？v2 的五个结构翻转

当模型在上下文压力下自己写自由 Playwright 脚本时，**「挑 3 个最容易绿的浅场景 + 写 `assert('正常', true)` + 把难测的塞进 `unverified`」** 是成本最低的占优策略。v2 不靠严厉 Prompt 对抗梯度，而是直接翻转判定结构：

| v1 常见漏洞 | v2 结构化反制机制 |
| :--- | :--- |
| 模型自证布尔值 `s.assert(fact, true)` | **系统强制取证 (`expect`)**：由 Runner 读取真实 `actual`、匹配节点数、自动截图、DOM 快照与网络日志并计算通过与否。 |
| 固定「3–5 个场景 / 45–90 秒」迫使模型砍复杂链路 | **SHA-256 契约冻结 (`G0`, `G1`)**：每条 `must` 需求与策略维度必须全覆盖；长等待交给内置 `polish` 自动 `4x` 快进，绝不为时长砍场景。 |
| 断言写错选择器却常绿（如拼错 testId 测 `hidden`） | **变异反证 (`G3`)**：`m1..m4` 故障注入证明断言必须能变红（`proven`）；变异后仍绿立即标为 `refuted` 空断言且不计入覆盖。 |
| 同一个模型既写测试又写「已充分验证」总结 | **盲审 Verifier (`G5`) + 确定性规则裁决 (`G8`)**：盲审员看不到测试源码与辩解；退出码严格为 `0=PASS`、`1=FAIL`、`2=INCONCLUSIVE`。 |
| 外部剪辑变速导致报告点击时间轴串帧 | **自研原生 FFmpeg 精修引擎**：分段线性重映射 `sourceMs → editedMs`，点击断言刻度依然精准落到剪辑后视频对应帧。 |

---

## 七阶段验收流程

完整验收分五层。先用 BDD 核对明确需求，再默认由 3 个独立子代理各自驱动真实浏览器，根据界面随机选择相关操作，不提供已有用例。随后按环境核对 UI、API、SQL 和重启后的状态，验证断库、拒写、慢网络和并发冲突下的恢复，最后用种子和操作轨迹复现缺陷、验证修复。

宿主将探索证据写入 `walks/summary.md`。下图按执行环节展开。`judge` 和 `verify-all` 只裁决 CLI 门禁。确认的未修复缺陷使整体验收失败，缺少适用证据时不能判通过。


```text
contract ──(G0 冻结 SHA-256)────► contract.json（16 维策略表 + 30 条防漏清单）
recon    ──(不录制自由探索)─────► recon.json（探测 testId、交互角色、XHR/fetch 路由）
plan     ──(G1 静态语法/覆盖检查)► scenario.spec.mjs（拦截 evaluate/route/布尔 passed）
run      ──(G2/G4/G7 强制取证)──► recording.mp4 + report.json + shots/ + dom/ + net/ + failures/
probe    ──(G3 变异可证伪验证)──► probes.json（m1..m4：declared → proven | refuted）
polish   ──(自研原生 FFmpeg)────► polished.mp4（4x 闲置快进 + 焦点缩放 + #111318 色度安全脱敏）
宿主随机游走与交叉验证 ─────────► walks/summary.md + 操作轨迹
verifier + judge ─(G5/G6/G8)────► verdict.json + 单文件离线交互报告 report.html
```

| 门禁 | 判定规则 | 不满足时后果 |
| :--- | :--- | :--- |
| **`G0`** 契约冻结 | `contract.json` 存在且 SHA-256 未被运行期篡改缩小 | 拒绝给 `PASS`（判 `INCONCLUSIVE`） |
| **`G1`** Must 完备覆盖 | 每条 `must` 需求在其所有必需维度上均有非 `synthetic` 且 `proven` 的通过断言 | `INCONCLUSIVE`，列出缺失需求 |
| **`G2`** 强制现场证据 | 每条断言具备原始 `actual` 值与自动截图；无 0 断言空场景 | 该断言不计入有效覆盖 |
| **`G3`** 可证伪性 | 无 `refuted` 空断言，且 `must` 覆盖断言均经 `m1..m4` 反证为 `proven` | `INCONCLUSIVE`，高亮空断言 |
| **`G4`** 维度策略底线 | 需求声明的策略维度（`happy`、`negative`、`persistence`、`data-fidelity` 及全局 `integrity`）齐备 | `INCONCLUSIVE`，覆盖矩阵标红 `∅` |
| **`G5`** 独立盲审复核 | 独立盲审完成且对 `must` 需求无未解 gap（发现 gap 自动追加进契约重算） | `INCONCLUSIVE` |
| **`G6`** 结构化未验证项 | `unverified` 必须为 `{ requirementId \| nonGoalId, reason }`，禁止静默漏列未测 `must` | 拒绝产出 `PASS` |
| **`G7`** 禁止静默重试 | 重试后通过的断言标记 `flaky: true`，不计入 clean pass | `INCONCLUSIVE` |
| **`G8`** 确定性退出码 | 存在失败断言 → **`FAIL` (`1`)**；任一门禁未过 → **`INCONCLUSIVE` (`2`)**；全过 → **`PASS` (`0`)** | CI / 编排层硬门禁生效 |

---

## 内置 Skill 与按需参考文档

遵循渐进式披露（Progressive Disclosure）的 Skill 设计规范，核心路由与红线放在 `SKILL.md`，详细 Schema 按需加载：

| 文件 | 用途说明 |
| :--- | :--- |
| [`skills/e2e-acceptance/SKILL.md`](./skills/e2e-acceptance/SKILL.md) | Skill 主入口：隔离红线、七阶段标准工作流与汇报契约。 |
| [`references/contract-and-checklist.md`](./skills/e2e-acceptance/references/contract-and-checklist.md) | `contract.json` v2 结构、16 维策略触发规则与 30 条防漏场景清单。 |
| [`references/spec-dsl-and-matchers.md`](./skills/e2e-acceptance/references/spec-dsl-and-matchers.md) | 声明式动作白名单、定位器、7 类取证断言、`raw` 逃生舱与 `m1..m4` 变异说明。 |
| [`references/user-journey.md`](./skills/e2e-acceptance/references/user-journey.md) | 用户旅程模式，包含角色交接、模拟边界和独立核验。 |
| [`references/functional-walk.md`](./skills/e2e-acceptance/references/functional-walk.md) | 独立探索、数据一致性、故障恢复与回归协议。 |
| [`references/verifier-and-polish.md`](./skills/e2e-acceptance/references/verifier-and-polish.md) | 零 Key 宿主 Subagent 盲审协议、CI API 盲审配置与内置 FFmpeg 视频精修参数。 |

---

## CLI 命令速查 (`e2e-accept`)

```bash
# 1. 检查 Node >= 22、playwright-core、Chromium 与 FFmpeg 滤镜支持
e2e-accept install-skill [--dry-run] [--dir <skills-directory>]
e2e-accept doctor

# 2. 运行内置「防偷懒元测试 + 全链路录屏/反证/精修冒烟自检」
e2e-accept smoke --out /tmp/e2e-smoke

# 3. 分阶段标准验收流水线
e2e-accept contract --request "<验收需求范围>" --cwd /path/to/app --out /tmp/acc
e2e-accept recon    --url http://127.0.0.1:3000 --out /tmp/acc
e2e-accept plan     --contract /tmp/acc/contract.json --recon /tmp/acc/recon.json --out /tmp/acc
e2e-accept plan     --contract /tmp/acc/contract.json --spec /tmp/acc/scenario.spec.mjs
e2e-accept run      --spec /tmp/acc/scenario.spec.mjs --contract /tmp/acc/contract.json --out /tmp/acc
e2e-accept probe    --spec /tmp/acc/scenario.spec.mjs --contract /tmp/acc/contract.json --out /tmp/acc
e2e-accept polish   --dir /tmp/acc --idle-speed 4 --zoom 1.35 --max-zooms 12 --crf 25 --format mp4
e2e-accept verifier --dir /tmp/acc --mode bundle   # 或配好 E2E_VERIFIER_API_KEY 后使用 --mode api
e2e-accept judge    --dir /tmp/acc                 # 退出码: 0=PASS, 1=FAIL, 2=INCONCLUSIVE
e2e-accept progress --serve                        # 多 Agent 实时总览 Hub（无需指定 --dir）
e2e-accept progress --list                         # 终端查看所有运行中/近期 run
e2e-accept save     --dir <outDir> --zip           # 一键归档/导出证据包（兼容抢救旧 /tmp 目录）

# 4. 或一条命令串跑完整流水线
e2e-accept verify-all --spec /tmp/acc/scenario.spec.mjs --contract /tmp/acc/contract.json --out /tmp/acc --polish
```

---

## 本地开发与测试

```bash
npm test
```

包含契约篡改校验、防偷懒静态拦截元测试、盲审包脱敏隔离测试、纯 Node PNG 徽标编码与分段线性时间轴重映射单测、`m3` 揪出拼写错误 `hidden` 空断言集成测试，以及完整无头 Chromium + FFmpeg 精修端到端冒烟测试。

## 发版流程

npm 发包已接入 **OIDC Trusted Publishing**（`.github/workflows/publish.yml`），自动签发 Sigstore Provenance，无需本机 `npm publish` 或配置 `NPM_TOKEN`：

1. 同步递增 `package.json`、`plugin.json`、`.claude-plugin/plugin.json`、`.claude-plugin/marketplace.json`、`.codex-plugin/plugin.json` 与 `.cursor-plugin/plugin.json` 中的 `version` 并合入 `main`。
2. 创建 GitHub Release（`gh release create vX.Y.Z --generate-notes`），Actions 自动发布 `@lumenopen/e2e-acceptance`。
3. 如已在仓库 Secrets 配置 `CLAWHUB_TOKEN`，同一工作流会同步发布 `./skills/e2e-acceptance` 到 ClawHub。

---

## 开源协议

[MIT](./LICENSE) © [LumenOpen](https://lumenopen.com) Contributors

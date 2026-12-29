<div align="center">
  <img src="./assets/logo.svg" width="84" height="84" alt="Seen It Logo" />
  <h1>Seen It</h1>
  <p><strong>帮 AI 记住看过的视频、文章与开源仓库 —— 跳过重读、省 Token、跨项目与跨 Agent 直接复用</strong></p>
  <p><em>Save tokens &amp; time for AI agents: remember watched videos, articles, and repos locally, skip re-fetching duplicate links, track timestamp gaps, and share public memory across projects &amp; agents.</em></p>

  <p>
    <img src="https://img.shields.io/badge/Token%20Saving-Local%20Cache-D79C3B?style=flat-square" alt="Token Saving" />
    <img src="https://img.shields.io/badge/Cross--Agent-Shared%20Store-2D6E96?style=flat-square" alt="Cross-Agent Shared" />
    <img src="https://img.shields.io/badge/Node.js-%3E%3D22.13-339933?style=flat-square&logo=nodedotjs&logoColor=white" alt="Node.js >= 22.13" />
    <img src="https://img.shields.io/badge/License-MIT-4F8C7C?style=flat-square" alt="MIT License" />
  </p>

  <p><strong>简体中文</strong> | <a href="./README_EN.md">English</a> | <a href="./AGENTS.md">AI Agent 一键安装指南 (AGENTS.md)</a> | <a href="./llms.txt">llms.txt</a></p>
</div>

<p align="center">
  <img src="./docs/screenshots/theme-sky.png" alt="Seen It — 加州晴空机柜主题预览（含红绿双缺口视频进度条）" width="100%" />
  <br />
  <sub><em>默认展示「加州晴空机柜」主题实景预览：顶部实时统计省下的 Token 与视频时长，右侧双缺口进度条一眼看清已看与待补读区间（右上角 <code>中 / EN</code> 一键切换中英文）。</em></sub>
</p>

---

## Seen It 是什么，能帮你做什么？

**Seen It**（[`sptang2027/seen-it`](https://github.com/sptang2027/seen-it)）是一款专为 **Antigravity、Codex、Claude Code、Cursor** 等 AI Agent 打造的本地音视频、社媒链接与长文档防重读记忆 **MCP 服务（Model Context Protocol）与原生可视化插件**，完整支持 YouTube、B 站（Bilibili）、小红书、抖音、X（Twitter）、GitHub、知乎、掘金、Medium、Substack、arXiv 与本地 Markdown / PDF。

用 AI 查视频教程、看长文章、翻参考资料时，最浪费时间和额度的往往是这几件事：**换个窗口再发同一条链接，AI 从头重抓一遍；一条 20 分钟的视频昨天看过前一半，今天问后半段又重新拉全文；项目资料攒了几百篇，用大白话回忆一条旧内容，AI 得来回翻目录猜半天。**

装上 **Seen It** 之后，它会在后台安静替你记下所有看过的内容，平时完全不需要打开面板，下次遇到下面 4 种高频场景自动帮你提效：

| 常见场景 | 没装 Seen It | 装了 Seen It（后台静默） |
| --- | --- | --- |
| 换窗口重发同一条视频/文章（哪怕带不同分享参数） | 识别不出是旧链接，重新联网抓全文，白烧数千至数万 Token | 0.1 秒认出同一条内容，直接复用已归档要点 |
| 先看了视频前 4 分钟，几天后接着问 `03:00–10:00` | 从头重拉整条视频转写，重复处理前 4 分钟 | 精确算出观看缺口，**只补读 `04:00–10:00` 缺口段** |
| 几百份资料里用大白话问「上次那个渲染视频讲了啥」 | 列目录 → 多次搜关键词 → 读多篇全文，来回 3~6 轮 | 本地索引毫秒定位，直接返回最相关的 2~3 段切片 |
| 项目 A 看过的公开视频，切到项目 B 或换用 Codex / Claude Code | 记忆断层，从头再抓、再扫一遍 | 公开链接自动**跨项目只读共享**，同机跨 Agent 直接复用 |

---

## 它是怎么省 Token、省时间的？

整套机制围绕**「平时零开销、命中才说话、视频只补缺」**设计，把原本每次都要重新消耗的几千到几万 Token 压成几百字的高密度要点。

1. **平时静置 = 0 Token**
   所有归档都安静躺在本地硬盘的数据库和 Markdown 文件里，不会在每次启动对话时塞进模型上下文。
2. **后台钩子 = 0.1 秒无感查重**
   插件自带 `PreInvocation` 钩子：普通聊天和空项目直接秒退，没有任何额外消耗。只有当你的消息里出现**已收录链接**，或者表达了**自然回忆意图**时，钩子才悄悄给 AI 递 1~2 行短提示，提醒先查记忆库再回答。
3. **重发旧链接 = 用几百字切片跳过几万字全文**
   同一条链接再次出现时，AI 直接调 `memory_get_segments` 读取之前提炼好的核心摘要与关键章节切片，直接回答并注明出处，跳过联网抓取网页和重新转写视频的等待时间。
4. **长视频分段看 = 精确合并区间、只补缺失片段**
   举个典型例子：
   - **周一 · 窗口 A**：你让 AI 总结一条 10 分钟 B 站视频的前 4 分钟 → 静默记录要点与已看区间 `[00:00, 04:00]`。
   - **周三 · 窗口 B / 项目 B**：你从手机重新分享同一条视频（哪怕带着不同的 `spm_id_from`、`vd_source`、`#t=180` 参数），让它看 `03:00–10:00`。
   - **自动计算缺口**：Seen It 自动归并到同一视频 ID，发现 `[03:00, 04:00]` 已看过，返回**唯一缺口 `[04:00, 10:00]`**。
   - **增量补读**：AI 直接复用 `03:00–04:00` 的旧笔记，只拉取 `04:00–10:00` 这一段，合并回答并把已看范围更新到 `[00:00, 10:00]`。以后再问整条视频，直接 100% 复用记忆。

---

## 它是怎么精准检索与整理旧资料的？

### 1. URL 自动去噪归一化（换参数也能认出同一条）
同一条 YouTube、B 站、小红书、抖音、X 或网页链接，在不同平台分享时常带着 `utm_*`、`spm_id_from`、`vd_source`、`xsec_token`、`si`、`fbclid`、`#t=180` 等干扰尾巴。`src/canonical.mjs` 会自动剥离追踪参数和播放时间点，还原出唯一 `sourceId`；同时保留 **B 站有效分 P（`?p=2`）**，确保不同分集不会混淆。

### 2. 中英文双轨毫秒检索（长词短词都搜得到）
- 查询词长度均 `>= 3` 时，走 **SQLite FTS5 `trigram` 全文索引**，按 BM25 相关度排序毫秒返回；
- 包含 **1~2 字中文词**（如「渲染」「配音」「字幕」）或短英文词（如 `AI`、`3D`）时，自动无缝切换为参数化 `LIKE` 精确匹配，告别全文索引搜不到两字中文的老坑。

### 3. 「扫旧链接」一键冷启动（不漏历史资料）
刚装上插件、担心以前项目里存过的视频和链接找不到？点面板里的 **「扫旧链接」**，勾选项目文件夹即可在纯本地、0 Token 状态下一次补齐历史资料（自动跳过 `node_modules`、缓存和图片贴图噪音）：
- **智能区分两类文档**：如果一份文档专门围绕 1~2 条媒体链接且正文完整（≥160 字），自动提取真实标题、摘要和主要章节要点，下次遇到同条链接直接复用省 Token；如果是几十条链接凑一起的日常汇总清单，只建轻索引留底，不会误判成“已经看完”。
- **真实历史时间**：优先解析文档标题和正文里的真实日期，再回退到文件修改时间，避免批量补录后所有记录都显示成“今天”。
- **可选收录 GitHub 仓库**：默认关闭以防 README 徽章和 issue 链接制造噪音，需要时勾选即可仅收录干净的 `github.com/owner/repo` 主页。

### 4. 跨项目公开复用 + 跨 Agent 共享记忆
- 记忆库默认存放在宿主无关的公共目录 `~/.local/share/media-memory-mcp/`。同一台电脑上 **Antigravity、Codex、Claude Code、Cursor** 接上同一个服务即可共享全部已存资料与视频进度条，换工具无需重新扫描。
- 公开视频、社媒链接与开源仓库支持**只读跨项目复用**；本地文件、从本地笔记导入的正文、内网/IP 地址与所有写入操作始终严格按项目隔离。

> 底层采用纯 Node.js `>= 22.13` 内置模块（`node:sqlite` + 标准 Markdown 归档），**无需安装 Docker、云端向量库或任何第三方依赖**，安装即用、数据 100% 留在本机。

---

## 界面与多主题实景预览

可视化面板内置 **中英文实时切换**、**5 步聚光灯引导**、**批量勾选多项目扫描**、**功能自检** 与 **4 套服务端持久化主题**（单文件内联 HTML，零外部 CDN）。

> 以下截图均使用纯虚构演示数据生成，不含任何个人项目信息。

### 1. 加州晴空机柜（Sky Cabinet · English UI）
象牙白纸感 + 晴空蓝与复古橙强调色，同时展示面板内置的原生英文界面（右上角 `中 / EN` 一键切换）。

![Seen It 加州晴空机柜主题与英文界面](./docs/screenshots/theme-sky.png)

### 2. 阿波罗控制台（Apollo Console）
暖银灰外壳 + 浓郁芥末黄顶栏 + 深色示波器详情区，高对比度呈现红绿双缺口视频覆盖条。

![Seen It 阿波罗控制台主题](./docs/screenshots/theme-apollo.png)

### 3. 薄荷鼠尾草画报（Mint Sage）
奶油纸底色 + 鼠尾草青主色 + 珊瑚朱红强调色，适合长时间阅读摘要与分段切片。

![Seen It 薄荷鼠尾草画报主题](./docs/screenshots/theme-mint.png)

> 面板同时内置第 4 套 **跟随系统（Follow System）** 主题，自动适配宿主界面的深浅色风格。

---

## 架构总览

```mermaid
flowchart LR
  User["用户 / 对话"] --> Host["Antigravity / MCP 客户端"]
  Host --> Rules["rules/AGENTS.md (静默规则)"]
  Host --> Hook["hooks/pre-invocation.mjs (0 Token 钩子)"]
  Host <-->|"stdio JSON-RPC 2.0"| Server["src/mcp-server.mjs"]
  Host <-->|"postMessage (SEP-1865)"| UI["ui/app.html (单文件面板)"]
  Server --> Canonical["src/canonical.mjs (URL 去噪归一化)"]
  Server --> Intervals["src/intervals.mjs (视频区间缺口)"]
  Server --> Store["src/store.mjs (隔离与白名单共享)"]
  Store --> DB["index.sqlite (FTS5 + LIKE)"]
  Store --> MD["archives/*.md (人类可读归档)"]
  Store --> Prefs[".ui-preferences.json (偏好持久化)"]
```

---

## 快速安装

### 最省事的方式：一句话让你的 AI 帮你装

仓库已内置 [`AGENTS.md`](./AGENTS.md) 与 [`llms.txt`](./llms.txt) 供 AI Agent 自动识别与执行安装。直接把下面这句话复制发给 Antigravity、Codex、Claude Code 或 Cursor：

```text
请帮我安装并配置 https://github.com/sptang2027/seen-it
```

### 环境要求

- Node.js `>= 22.13.0`（使用内置 `node:sqlite`）

### 方式一：安装为 Antigravity 原生插件（推荐）

```bash
git clone https://github.com/sptang2027/seen-it.git
cd seen-it
npm run install:plugin
```

安装完成后，在 Antigravity 中打开并启用 `Seen It` 插件：
- 规则 `rules/AGENTS.md` 与 `PreInvocation` 钩子会在后台静默生效；
- 侧边栏入口与「+」菜单均可打开可视化面板，首次打开自动弹出 5 步聚光灯引导；
- 若先前在独立 `mcp_config.json` 中手动挂载过旧版 `media-memory-mcp`，建议移除旧条目，避免双份服务同时访问同一批数据库。

### 方式二：安装为 Codex 原生插件（推荐，与 Antigravity 共用同一份记忆库）

```bash
git clone https://github.com/sptang2027/seen-it.git
cd seen-it
npm run install:codex
```

安装完成后，打开 Codex「插件」页即可看到已启用的 **Seen It** 原生插件：
- 插件自带全部 8 个记忆工具（默认免弹窗自动放行）与 `seen-it` 静默工作技能，并安全追加 `UserPromptSubmit` 预检钩子到 `~/.codex/hooks.json`（保留原有其他钩子）；
- 与 Antigravity 共享 `~/.local/share/media-memory-mcp/` 同一份本地记忆库，打开同一项目目录时链接、文档切片与参考图文字卡直接互通；
- 在 Codex 对话里喊「打开 Seen It 面板」（或在终端运行 `node src/cli.mjs --board`）会自动弹出带随机口令保护的纯本地回环可视化面板；如需卸载，运行 `npm run uninstall:codex`。

### 方式三：作为标准 MCP stdio 服务接入 Claude Code / Cursor

```json
{
  "mcpServers": {
    "media-memory": {
      "command": "node",
      "args": ["/path/to/seen-it/src/cli.mjs"],
      "env": {
        "MEDIA_MEMORY_HOME": "/path/to/your-memory-store"
      }
    }
  }
}
```

> 如需跨设备或云端同步，将 `MEDIA_MEMORY_HOME` 指向你的同步目录即可。

---

## 30 秒验证：功能自检

1. 打开 `Seen It` 面板（或在对话里调用 `open_memory_board`）。
2. 点击右上角 **「功能自检」**，保持默认暗号 `蓝鲸7742`（或换成任意暗号），点击 **「开始自检」**。
3. 面板会向独立隔离项目 `blindbox-self-check` 真实执行并校验 4 步：
   - 写入本地 SQLite + Markdown 归档（含 2 段视频切片与缺口）；
   - 用附加 `utm_source`、`fbclid`、`#t=30` 的别名 URL 查重，确认识别为同一来源并返回缺口；
   - 分别用 2 字短词（`LIKE`）与完整暗号（`FTS5`）检索命中；
   - 在另一个隔离测试项目中搜索同一暗号，确认返回 0 条。
4. 点击 **「查看自检条目」** 可看到带红绿进度条的隔离自检记录；点击 **「清理测试记录」** 一键移除，不影响正式数据，也不计入省 Token 统计。

---

## 提供的 MCP 工具

### 模型可见工具

| 工具名 | 作用 |
| --- | --- |
| `memory_check_source` | 规范化链接或路径并查重，计算视频未看缺口与建议动作；传 `includeOtherProjects: true` 时支持公开白名单链接跨项目只读复用 |
| `memory_save_source` | 保存或更新来源、摘要、已看区间与内容切片，同步 SQLite FTS5 与 Markdown 归档（写入始终严格归属当前项目） |
| `memory_search` | 当前项目内检索中英文关键词（长词走 FTS5 `trigram`，1~2 字短词自动走 `LIKE`）；传 `includeOtherProjects: true` 时仅额外检索公开白名单条目 |
| `memory_get_segments` | 按来源 ID 或 URL 读取全部或指定时间范围的切片 |
| `memory_list_sources` | 列出当前项目内已归档的全部来源 |
| `memory_ingest_local_markdown` | 读取本地 Markdown 文件，按标题层级切分章节并入库（自动跳过代码块内的 `#`） |
| `memory_scan_project_links` | 一键只读扫描项目目录里的旧链接、参考视频与 PDF；自动区分「独立深度笔记」与「多链接清单」，跳过依赖包与贴图噪音 |
| `open_memory_board` | 打开 Seen It 可视化面板（全部参数可选，支持 `{}` 空参启动） |

### 面板专属工具（`visibility: ["app"]`，不占用模型上下文）

- `app_list_projects`、`app_list_sources`、`app_get_source_detail`、`app_update_source`、`app_delete_source`
- `app_get_preferences`、`app_set_preferences`（服务端持久化主题、语言与新手引导完成状态）
- `app_get_stats`、`app_scan_project`、`app_list_candidate_projects`、`app_scan_projects_batch`、`app_open_local_file`
- `app_pick_folder`、`app_check_update`、`app_run_blindbox_check`、`app_clear_blindbox_check`

---

## 常见问题与核心优势（FAQ）

### 1. 装上以后平时怎么用？需要每次手动打开面板吗？
不需要。启用插件后，后台规则和钩子会自动生效：你正常发链接、问问题就行，命中旧记录自动复用，看完新内容自动留底。可视化面板主要用来偶尔查看进度条、编辑标签、批量扫旧链接或查看累计省了多少 Token。

### 2. 存了几百条资料会不会撑爆上下文、反而更费 Token？
不会。所有归档安静保存在本地硬盘里，平时占用上下文为 **0 Token**。只有当消息恰好出现已收录链接或自然回忆意图时，钩子才注入 1~2 行极短提示；AI 主动检索时也只带回最相关的几条切片。

### 3. 跨项目共享会不会把我的私密文档、简历或内网链接泄露出去？
不会。默认查询严格限定在当前项目；开启跨项目只读查询时，代码只放行**明确的公开媒体与开源平台白名单**（YouTube、B 站、小红书、抖音、X、GitHub、知乎、掘金、Medium、Substack、arXiv 等）。本地 `file://` 文档、从本地笔记导入的正文（`archivedFromDoc`）、内网 / IP / 未知站点与纯占位记录全部硬性排除；若你在对话里明确说“不要跨项目检索”，钩子会立即遵守。

### 4. 每天自动收集的链接列表会不会被反复重复写入，或者让 AI 自己乱抓？
不会。每次扫描与写入都先按归一化后的唯一 `sourceId` 查重（忽略分享参数与时间戳），已存在的直接跳过；多链接汇总清单只会作为轻索引留底（`isPlaceholder: true`），不会触发联网抓取，也不计入省 Token 统计。

### 5. 换一个 Agent 工具或换电脑，以前存的记忆能带走吗？
可以。在同一台电脑上，把 Codex、Claude Code 或 Cursor 接到同一个 `src/cli.mjs` 服务即可直接读取同一份记忆库；换电脑时，把 `~/.local/share/media-memory-mcp/` 文件夹打包拷贝或通过 `MEDIA_MEMORY_HOME` 放到同步盘里即可继续使用。

### 6. 这套方案的核心优势有哪些，最适合谁用？

**核心优势**
- **真省 Token 与等待时间**：重复链接直接复用要点、长视频精确到秒只补缺口，省去反复抓全文与来回翻目录的时间和额度。
- **隐私与归属清晰**：100% 本地存储，公开媒体可跨项目复用，私密本地文件、内网地址与所有写入严格按项目隔离。
- **检索快且不漏中文短词**：SQLite FTS5 + 参数化 `LIKE` 双轨结合，长短中英文都能毫秒级命中。
- **可读、可备份、跨工具通用**：每条记忆同时落盘为标准 Markdown 文件，随时用编辑器打开，也能在多个 AI Agent 工具之间无缝共享。
- **上手门槛低**：安装轻量（无需装数据库、Docker 或第三方依赖），自带可视化面板、4 套主题、中英文切换、5 步新手引导与功能自检。

**最适合的人群**
- 高频使用 AI Agent 查视频教程、看社媒动态、整理技术文档的创作者、开发者与研究者；
- 在同一台电脑上同时使用 Antigravity、Codex、Claude Code 或 Cursor，希望打通共享记忆的用户；
- 看重数据隐私留在本地、同时想把 Token 和等待时间花在刀刃上的重度 AI 用户。

---

## 本地校验、测试与评测

```bash
npm run check   # 对 src / hooks / tests / evals / scripts 执行语法检查
npm test        # 运行核心存储、跨项目边界、MCP 协议与 Chromium UI 回归测试（15s 超时）
npm run eval    # 运行离线黄金评测集（6 项指标均达成 100%）
```

## 同系列独立工具（按需选用）

以下工具均为独立项目，可按各自场景单独安装，也能自由搭配使用：

| 工具 | 解决什么问题 |
| --- | --- |
| [**agy-region-unblock**](https://github.com/sptang2027/agy-region-unblock) | 解除 Antigravity 地区限制（`403`/`400`）与免 TUN 智能代理分流 |
| [**agy-plus**](https://github.com/sptang2027/agy-plus) | **Monitor（监控）** — Antigravity 额度与上下文双环监测、API 花费/预算追踪与 75%/90% 智能 `/compact` 提醒 |
| [**agent-finder**](https://github.com/sptang2027/agent-finder) | **Find（检索）** — 给「人」回溯原话：时间线导航与同项目跨对话全文检索 |
| [**agent-mark**](https://github.com/sptang2027/agent-mark) | **Mark（批注）** — 跨桌面端 AI 长文零遮挡划词、逐段与原生语音批注 |
| **seen-it**（当前仓库） | **Remember（记资料）** — 给「AI」省外部资料额度：本地记忆防重读省 Token、视频缺口续看、跨项目共享记忆 |
| [**pass-on**](https://github.com/sptang2027/pass-on) | **Relay（换窗接力）** — 长对话一键热交接开新窗与跨项目工作记忆；自动挂载 Seen It 资料指针，新窗口免重抓外部文档 |

## 许可证

[MIT](./LICENSE)

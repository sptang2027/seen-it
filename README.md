<div align="center">
  <img src="./assets/logo.svg" width="84" height="84" alt="Seen It Logo" />
  <h1>Seen It</h1>
  <p><strong>看过一遍就自动留底 · 零依赖本地音视频与图文防重读 MCP 服务及 Antigravity 原生插件</strong></p>
  <p><em>Zero-dependency, local-first media memory MCP server &amp; native UI plugin — deduplicate links, track watched video gaps, share public memory across projects &amp; agents, and save tokens.</em></p>

  <p>
    <img src="https://img.shields.io/badge/Node.js-%3E%3D22.13-339933?style=flat-square&logo=nodedotjs&logoColor=white" alt="Node.js >= 22.13" />
    <img src="https://img.shields.io/badge/Dependencies-0-D79C3B?style=flat-square" alt="Zero Dependencies" />
    <img src="https://img.shields.io/badge/Storage-SQLite%20FTS5%20%2B%20Markdown-2D6E96?style=flat-square" alt="SQLite FTS5 + Markdown" />
    <img src="https://img.shields.io/badge/License-MIT-4F8C7C?style=flat-square" alt="MIT License" />
  </p>

  <p><strong>简体中文</strong> | <a href="./README_EN.md">English</a></p>
</div>

<p align="center">
  <img src="./docs/screenshots/theme-apollo.png" alt="Seen It — 阿波罗控制台主题预览（含红绿双缺口视频进度条）" width="100%" />
  <br />
  <sub><em>默认「阿波罗控制台」主题实景预览：顶部实时统计省下的 Token 与视频时长，右侧双缺口进度条一眼看清已看（绿）与待补读（红）区间。</em></sub>
</p>

---

## 为什么需要 Seen It？

在日常使用 AI Agent 调研视频、读教程和整理项目资料时，最容易出现两类隐性浪费：**同一份内容反复抓全文 / 重拉字幕**，以及**攒了几百条资料后 AI 每次都要重新翻目录猜关键词**。

| 典型场景 | 没有 Seen It | 开启 Seen It（后台静默） |
| --- | --- | --- |
| 换窗口重发同一条视频/文章（哪怕带不同分享参数） | 识别不出是旧链接，重新联网抓全文，白烧数千至数万 Token | 0.1 秒识别同一 `sourceId`，直接复用已归档要点 |
| 先看了视频前 4 分钟，几天后接着问 `03:00–10:00` | 从头重拉整条视频转写，重复处理前 4 分钟 | 精确计算观看缺口，**只补读 `04:00–10:00` 缺口段** |
| 几百篇笔记里用大白话回忆「上次那个渲染视频」 | 列目录 → 多次搜索 → 读多篇全文，来回 3~6 轮 | 本地 FTS5 + 中文短词兜底毫秒定位，只吐相关切片 |
| 项目 A 看过的公开视频，切到项目 B 或换用 Codex / Claude Code | 记忆断层，从头再抓、再扫一遍 | 公开链接自动**跨项目只读共享**，同机跨 Agent 零重扫 |

---

## 核心优势

1. **天生跨 Agent 共享本地记忆（零重扫）**
   记忆库默认存放在宿主无关的公共目录 `~/.local/share/media-memory-mcp/`，不绑死在任何一家 IDE 内部。同一台电脑上的 **Antigravity / Codex / Claude Code / Cursor** 只要接上同一个 Seen It MCP 服务，就能直接共享同一份已扫资料与视频进度条。云端沙盒或跨设备同步只需将环境变量 `MEDIA_MEMORY_HOME` 指向你的同步目录。
2. **公开链接跨项目只读共享 + 本地私密文档硬隔离**
   在项目 A 看完的公开视频、社媒链接或开源仓库，切到项目 B 粘贴或回忆时，后台钩子会自动跨项目只读复用。共享范围严格限定于**公开媒体与开源平台白名单**（YouTube、B 站、小红书、抖音、X、GitHub、知乎、掘金、Medium、Substack、arXiv 等）；**本地 `file://` 文档、从本地笔记导入的正文（`archivedFromDoc`）、内网 / IP / 未知站点与所有写入操作永远严格隔离**。
3. **视频时间戳精确到秒 · 只补读缺失片段**
   内置 `src/intervals.mjs` 区间合并与缺口运算引擎，按 1 秒容差自动合并已看区间，B 站不同分 P（`?p=2`）独立成条；下次提问未看片段时只补读红色缺口，避免重拉整条视频字幕。
4. **0 Token 后台静默钩子 + 大白话自然回忆**
   插件自带 `PreInvocation` 钩子，普通对话与空项目零开销秒退；仅当消息里出现已收录链接、或包含自然回忆句式时，才在 1 秒内悄悄注入 1~2 行短提示，无需你翻找旧链接。平时完全不需要打开面板，省 Token 后台自动生效。
5. **零外部依赖 · SQLite FTS5 + 人类可读 Markdown 双存储**
   纯 Node.js `>= 22.13` 内置模块驱动，零 `npm install` 依赖、无需 Docker、无需云端向量库。每条记录同时写入 WAL 模式 `index.sqlite`（FTS5 `trigram` + 1~2 字中文短词 `LIKE` 兜底）与标准 YAML frontmatter Markdown 归档，随时可用 Obsidian 或任意编辑器查阅、备份。

---

## 界面与多主题实景预览

可视化面板为单文件内联 HTML（零 CDN、零外部脚本，完全符合 MCP Apps 严格 CSP `default-src 'none'`），支持**中英文实时切换**、**5 步聚光灯引导**、**批量勾选多项目扫描旧链接**、**功能自检**与 **4 套服务端持久化主题**。

> 以下截图均采用纯虚构演示数据生成，不含任何个人项目信息。

### 1. 阿波罗控制台（Apollo Console）
暖银灰外壳 + 浓郁芥末黄顶栏 + 深色示波器详情区，高对比度呈现红绿双缺口视频覆盖条。

![Seen It 阿波罗控制台主题](./docs/screenshots/theme-apollo.png)

### 2. 薄荷鼠尾草画报（Mint Sage）
奶油纸底色 + 鼠尾草青主色 + 珊瑚朱红警示色，适合长时间阅读笔记摘要与分段切片。

![Seen It 薄荷鼠尾草画报主题](./docs/screenshots/theme-mint.png)

### 3. 加州晴空机柜（Sky Cabinet · English UI）
象牙白纸感 + 晴空蓝与复古橙强调色，同时展示面板内置的原生英文界面（右上角 `中 / EN` 一键切换）。

![Seen It 加州晴空机柜主题与英文界面](./docs/screenshots/theme-sky.png)

> 面板同时内置第 4 套 **跟随系统（Follow System）** 主题，自动映射宿主下发的变量并适配深浅色模式。

---

## 架构总览

```mermaid
flowchart LR
  User["用户 / 对话"] --> Host["Antigravity / MCP 客户端"]
  Host --> Rules["rules/AGENTS.md (静默规则)"]
  Host --> Hook["hooks/pre-invocation.mjs (0 Token 钩子)"]
  Host <-->|"stdio JSON-RPC 2.0"| Server["src/mcp-server.mjs"]
  Host <-->|"postMessage (SEP-1865)"| UI["ui/app.html (单文件面板)"]
  Server --> Canonical["src/canonical.mjs (URL 去重)"]
  Server --> Intervals["src/intervals.mjs (区间缺口)"]
  Server --> Store["src/store.mjs (隔离与白名单共享)"]
  Store --> DB["index.sqlite (FTS5 + LIKE)"]
  Store --> MD["archives/*.md (原子归档)"]
  Store --> Prefs[".ui-preferences.json (偏好持久化)"]
```

---

## 快速安装

### 环境要求

- Node.js `>= 22.13.0`（使用内置 `node:sqlite`）

### 方式一：安装为 Antigravity 原生插件（推荐）

```bash
git clone https://github.com/sptang2027/seen-it.git
cd seen-it
npm run install:plugin
```

安装完成后，在 Antigravity 中打开 `Seen It` 插件确认启用（会自动沿用 `~/.local/share/media-memory-mcp/` 数据目录，不触碰 `config.json`）。启用后：
- 规则 `rules/AGENTS.md` 与 `PreInvocation` 钩子会在后台静默生效；
- 侧边栏入口与「+」菜单均可打开 `Seen It` 可视化面板，首次打开自动弹出 5 步聚光灯引导；
- 若先前在独立 `mcp_config.json` 里手动挂载过旧版 `media-memory-mcp`，建议移除旧条目，避免双份服务同时访问数据库。

### 方式二：作为标准 MCP stdio 服务接入 Codex / Claude Code / Cursor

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

> 调试面板 HTML 时，可临时设置 `MEDIA_MEMORY_APP_HTML=/path/to/app.html`，下次打开视图即生效。

---

## 30 秒验证：功能自检

1. 打开 `Seen It` 面板（或在对话里调用 `open_memory_board`）。
2. 点击右上角 **「功能自检」**，保持默认暗号 `蓝鲸7742`（或换成任意暗号），点击 **「开始自检」**。
3. 面板会向独立隔离项目 `blindbox-self-check` 真实执行并校验 4 步：
   - 写入本地 SQLite + Markdown 归档（含 2 段视频切片与缺口）；
   - 用附加 `utm_source`、`fbclid`、`#t=30` 的别名 URL 查重，确认识别为同一来源并返回缺口；
   - 分别用 2 字短词（`LIKE`）与完整暗号（`FTS5`）检索命中；
   - 在另一个隔离测试项目中搜索同一暗号，确认返回 0 条。
4. 点击 **「查看自检条目」** 可直观看到带红绿进度条的隔离自检记录；点击 **「清理测试记录」** 一键移除，不影响正式数据，也不计入省 Token 统计。

---

## 与现有开源方案的诚实对比

| 方案 | 核心定位 | 存储与依赖 | 与 Seen It 的差异 |
| --- | --- | --- | --- |
| `supermemoryai/antigravity-supermemory` | Antigravity 跨会话通用记忆插件 | 云端 API + 插件 SDK | 侧重个人偏好与对话背景；Seen It 专注**外部音视频、网页与长文档的按区间去重归档**，数据 100% 留本地 |
| `mem0` | 通用 AI 应用长期记忆 SDK | 向量库 / 图库 + 多依赖 | 面向开发者的通用记忆框架；Seen It 零依赖开箱即用，强调**URL 精确规范化与视频时间轴缺口** |
| `MemLoom` | 本地优先跨工具共享记忆引擎 | 嵌入式数据库 + 依赖包 | 强于多 Agent 对话记忆；Seen It 以**媒体来源与时间切片**为一等公民，附带单文件可视化面板 |
| `u2n4/video-url-analyzer-mcp` | 视频链接解析 MCP | 依赖解析与转写后端 | 解决“如何把视频拉下来转写”；Seen It 解决**“已经看过的内容不要再拉一遍”**，两者互补 |
| `guimatheus92/mcp-video-analyzer` | 多平台视频抽帧与 OCR MCP | Python / 音视频依赖 | 偏重单次重型解析；Seen It 轻巧零依赖，沉淀解析成果并避免重复触发重型工具 |
| `@putervision/vision-memory-mcp` | UI 截图视觉状态缓存 MCP | 感知哈希 / CLIP 向量 | 聚焦前端截图状态去重；Seen It 聚焦**视频时间戳区间、社媒图文、开源仓库与 Markdown 章节** |
| `thoroc/context-radar` | Agent 省 Token 工具导航目录 | 工具清单与对比目录 | 它是一张选型地图；Seen It 是目录中**媒体防重读记忆层**的一个零依赖实现 |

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
| `open_memory_board` | 打开 Seen It 可视化面板（全部参数可选，支持 `{}` 空参启动，挂载 `aux_pane` 与 `global` 入口） |

### 面板专属工具（`visibility: ["app"]`，不占用模型上下文）

- `app_list_projects`、`app_list_sources`、`app_get_source_detail`、`app_update_source`、`app_delete_source`
- `app_get_preferences`、`app_set_preferences`（服务端持久化主题、语言与新手引导完成状态）
- `app_get_stats`、`app_scan_project`、`app_list_candidate_projects`、`app_scan_projects_batch`、`app_open_local_file`
- `app_pick_folder`、`app_check_update`、`app_run_blindbox_check`、`app_clear_blindbox_check`

---

## 常见问题与设计取舍（FAQ）

### 1. 这和通用对话记忆（如 `mem0`、`supermemory`）有什么区别？
通用记忆擅长记住“你偏好用什么语言、团队技术栈是什么、上次聊到哪”。Seen It 聚焦**高 Token 成本的外部媒体输入**：视频字幕、B 站 / YouTube / 抖音 / 小红书笔记、长网页、开源仓库主页与大篇幅本地 Markdown 文档。它把“同一条内容换分享参数是不是同一份”和“前 4 分钟是不是已经看过了”做成确定性规则与区间计算，和通用对话记忆互补。

### 2. 跨项目共享会不会把我的私密简历或内部文档泄露出去？
不会。默认查询严格限定在当前项目；即使钩子开启了跨项目只读查询，代码也只放行**明确的公开媒体与开源平台白名单**（YouTube、B 站、小红书、抖音、X、GitHub 等）。所有本地 `file://` 文档、从本地笔记导入的正文（`archivedFromDoc`）、内网 / IP / 未知站点与纯占位记录全部硬性排除；若你在对话里明确说“不要跨项目检索”，钩子也会立即遵守。

### 3. 自动化任务每天抓对标博主链接，会不会重复塞进库里或重读？
不会。扫描与写入都先按归一化后的唯一 `sourceId` 查重（忽略追踪参数与时间戳），已存在的直接跳过；多链接汇总清单只会作为轻索引留底（`isPlaceholder: true`），不会触发联网抓取，也不计入省 Token 统计。

### 4. 视频时间段怎么避免误合并或漏读？
`src/intervals.mjs` 会先过滤负数、零长度、`endSec <= startSec` 与非有限数值；排序后仅合并重叠或间距 `<= 1` 秒的相邻片段。超过 1 秒的未读区间会原样保留在 `missingIntervals` 里，并返回 `inspect_missing_only`，要求 Agent 只补读缺口。

### 5. 为什么选择本地 SQLite FTS5 + Markdown，而不是云端向量数据库？
三个务实理由：① **零依赖与零泄露**，不用装 Docker、不连外部 Embedding 接口；② **精确可审计**，URL 去重、暗号查找、短词匹配在确定性索引里 100% 可复现；③ **人类可读可备份**，每条记忆同时落盘为标准 Markdown 文件，随时可用编辑器查阅和版本管理。

### 6. 存入大量记录会干扰上下文吗？
不会。所有归档安静躺在本地硬盘里，平时占用上下文为 **0 Token**。仅当你的消息恰好出现已收录链接、或命中自然回忆意图时，钩子才注入 1~2 行极短提示；AI 主动检索时也只返回最相关的几条切片。

### 7. 为什么不用原生 `<select>` 下拉框，主题也不存 `localStorage`？
macOS WebView 下原生 `<select>` 会强行绘制灰底系统框，破坏自定义主题一致性；MCP Apps 视图运行在临时源 iframe 中，`localStorage` 会随视图销毁清空。因此本项目全部采用自定义浮层菜单，并通过服务端接口将主题、语言和引导状态原子写入 `.ui-preferences.json`。

---

## 本地校验、测试与评测

```bash
npm run check   # 对 src / hooks / tests / evals / scripts 执行语法检查
npm test        # 运行核心存储、跨项目边界、MCP 协议与 Chromium UI 回归测试（15s 超时）
npm run eval    # 运行离线黄金评测集（6 项指标目标均达成 100%）
```

UI 回归测试会使用本机 Playwright 自带 Chromium，运行结束后自动关闭，不触碰你的日常浏览器。

## 许可证

[MIT](./LICENSE)

---

如果 **Seen It** 帮到你了，愿意顺手给本仓库点个 Star 吗？（不点也没事，直接忽略就行）

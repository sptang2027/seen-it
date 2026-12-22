# Seen It (`media-memory-mcp`)

**Seen It**（原 `media-memory-mcp`）是一个**零外部依赖**、**项目隔离**的本地音视频与图文防重读 MCP 服务及 **Antigravity 原生可视化插件**（纯 Node.js 22+ ESM + `node:sqlite` FTS5 `trigram` + 人类可读 Markdown 归档 + 单文件面板）。

**看过一遍就自动留底**：让 AI Agent 在反复接触同一条 YouTube / B 站 / 小红书 / 抖音 / X 链接、网页或本地 Markdown 文档时，先静默查本地库、视频只补未看片段、读完自动归档，告别重复抓取与上下文浪费。

## 三大核心亮点（一眼看懂价值）

1. **天生跨 Agent、公开链接可跨项目只读共享（零重扫）**
   记忆库默认存放在宿主无关的公共目录 `~/.local/share/media-memory-mcp/`，不绑死在任何一家 IDE 内部。在同一台电脑上，**Antigravity / Codex / Claude Code / Cursor** 只要接上同一个 Seen It MCP 服务，就能直接共享同一份已扫资料和视频进度条，换工具不用重新扫描；公开视频、社媒链接与 GitHub 仓库还支持只读跨项目复用（传 `includeOtherProjects: true`，钩子自动启用），本地私密文档与所有写入仍严格按项目隔离。如使用云端沙盒（如在线版 CodeSandbox）或换电脑，只需把环境变量 `MEDIA_MEMORY_HOME` 指到 iCloud / Dropbox / 私有 Git 同步目录即可。
2. **直接开口回忆，不用自己翻旧链接**
   问「我昨天发给你的那个渲染视频说了啥？」「上次存的教程还有哪段没看？」时，**不需要死记关键词**——第一层由 AI 结合常驻规则做自然语言理解并主动调 `memory_search` 翻库，第二层由本地 `PreInvocation` 钩子在常见回忆句式下用 **0 Token** 顺手再推一把，双层配合把旧笔记和来源找出来。
3. **重发旧链接秒认出，绝不重复抓全文 / 重看视频**
   哪怕忘了以前发过同一条链接、又带着 `utm_*`、`spm_id_from`、`?s=20`、`#t=180` 等不同分享参数再发一遍，本地钩子会在 **1 秒内**认出它是同一份内容，悄悄给 AI 递 1~2 行提示：看过的直接复用旧笔记，长视频**只补读还没看过的缺口**。

## 存入大量记录会干扰上下文吗？

**不会。** 所有归档安静躺在本地硬盘的 `index.sqlite` 里，平常占用模型上下文为 **0 Token**。只有在两种极小情况下才会送出极短片段：
1. 你的消息里**恰好带了某条已收录链接**，或命中了常见回忆句式，原生 `PreInvocation` 钩子才悄悄注入 1~2 行提示；
2. AI 主动调 `memory_search` 搜关键词，只返回最相关的前几条切片摘要。

为避免噪音淹没检索，一键扫描工具 `memory_scan_project_links` 默认**只收录文档里的外部媒体链接与可选参考视频，坚决跳过代码依赖包、缓存与图片贴图**。

## 架构总览

```mermaid
flowchart LR
  User["用户 / 对话"] --> Host["Antigravity / MCP 客户端"]
  Host --> Rules["rules/AGENTS.md (静默规则)"]
  Host <-->|"stdio JSON-RPC 2.0"| Server["src/mcp-server.mjs"]
  Host <-->|"postMessage (SEP-1865)"| UI["ui/app.html (单文件面板)"]
  Server --> Canonical["src/canonical.mjs (URL 去重)"]
  Server --> Intervals["src/intervals.mjs (区间缺口)"]
  Server --> Store["src/store.mjs"]
  Store --> DB["index.sqlite (FTS5 + LIKE)"]
  Store --> MD["archives/*.md (原子归档)"]
  Store --> Prefs[".ui-preferences.json (主题偏好)"]
```

## 省 Token 典型流程

1. **窗口 A 看前半段**：你丢给 Agent 一条 10 分钟的 B 站视频链接，让它总结前 4 分钟。Agent 读完后静默调用 `memory_save_source`，写入要点与已看区间 `[00:00, 04:00]`。
2. **窗口 B 换参数问后半段**：几天后你在新窗口贴出同一条视频（哪怕带着 `spm_id_from`、`vd_source`、`p=1`、`#t=180` 等不同参数），要求看 `03:00–10:00`。
3. **静默查重与缺口计算**：Agent 先调 `memory_check_source`，自动归一化到同一个 `bilibili:BV...`，识别 `[03:00, 04:00]` 已覆盖，返回 `inspect_missing_only` 与唯一缺口 `[{ startSec: 240, endSec: 600 }]`。
4. **只补读缺失片段**：Agent 直接复用已归档的 `03:00–04:00` 记忆，仅补读 `04:00–10:00` 这一段，合并回答并增量归档。以后再问整条视频，直接命中 `reuse_memory`。

## 核心特性

- **零外部运行时依赖**：仅依赖 Node.js 22.13+ 内置模块，前端面板为单文件内联 HTML（零 CDN、零外部脚本、完全符合默认严格 CSP `default-src 'none'`）。
- **省 Token 实时仪表带（借鉴 `context-radar`）**：面板顶部一行等宽数字展示累计命中次数、避免重读份数、跳过视频时长与保守估算节省 Token（隔离自检记录不计入正式统计）。
- **零打扰 `PreInvocation` 钩子**：插件自带 `hooks.json`，仅在每轮用户新消息（`invocationNum === 0`）包含已收录 URL，或表达常见回忆意图且当前项目已有记忆时，才注入一条极短提示；普通对话与空项目零开销秒退，不做阻塞工具的 `PreToolUse` 硬拦截。
- **面板内点选多项目批量扫描（免手输路径）**：自动汇总「已接入项目 + 对话中自动识别的工作区 + 本机常见目录一级文件夹名」，勾选即扫（0 Token、纯本地，未勾选绝不读文件）。
- **5 步聚光灯新手引导 + 中英文实时切换**：首次打开自动高亮讲解核心功能（跨 Agent 共享记忆、省 Token 统计、点选多项目扫描、分段笔记 vs 原始文件、功能自检），右上角 `EN / 中` 一键切换，全部偏好持久化到本地服务端。
- **多平台 URL 去重**：自动剥离 `utm_*`、`spm_id_from`、`vd_source`、`xsec_token`、`si`、`fbclid` 等追踪参数；提取播放时间点但不纳入去重键；保留 B 站有效分 P（`?p=N`，省略 `p=1`）。支持 YouTube、B 站、小红书、抖音、通用网页与本地文件。
- **可视化视频时间轴覆盖条**：直观展示每一段已看过区间与未读缺口，覆盖率与时间段一目了然。
- **项目级隔离 + 双存储**：按项目独立存放于 `~/.local/share/media-memory-mcp/<projectKey>/`（可通过环境变量 `MEDIA_MEMORY_HOME` 自定义），同时维护 `index.sqlite`（WAL + FTS5）与人类可读的 `archives/*.md`。
- **中英文短词全命中**：查询词长度均 `>= 3` 时走 SQLite FTS5 `trigram`；含 1~2 字中文或短英文词时自动切换参数化 `LIKE` 兜底。
- **4 套可切换主题（服务端持久化）**：
  - `apollo`（阿波罗控制台）：暖银灰 `#B5B1A6` / 暖象牙 `#EBE6D8` + 浓郁芥末黄 `#D79C3B` + 炭黑 `#3C3A34` + 深示波器 `#232D30` + 湖蓝 `#2D6E96` + 荧光薄荷 `#6CE8A4`
  - `mint`（薄荷鼠尾草画报）：奶油纸 `#F6F2DF` + 鼠尾草青 `#4F8C7C` + 深松绿 `#234A42` + 珊瑚朱红 `#D8573A`
  - `sky`（加州晴空机柜）：象牙白 `#FAF5E8` + 晴空蓝 `#2B78A9` + 胡桃木 `#B8733B` + 复古橙 `#DD4F22`
  - `host`（跟随系统）：自动适配当前界面主题与深浅色

## 与现有开源方案的诚实对比

| 方案 | 核心定位 | 存储与依赖 | 与本项目的差异 |
| --- | --- | --- | --- |
| `supermemoryai/antigravity-supermemory` | Antigravity 跨会话通用记忆插件 | 云端 API 服务 + 插件 SDK | 侧重个人偏好、代码库背景和对话总结；本项目专注**外部音视频、网页与长文档的按区间去重归档**，数据 100% 留本地 |
| `mem0` | 通用 AI 应用长期记忆层 SDK | 向量库 / 图库 + 多依赖 | 面向应用开发者的通用记忆框架；本项目零依赖、开箱即用，不做模糊向量召回，强调**URL 精确规范化与时间轴覆盖率** |
| `MemLoom` | 本地优先跨工具共享记忆引擎 | 嵌入式 Postgres/SQLite + 依赖包 | 强于多 Agent 间共享对话记忆；本项目以**媒体来源与时间切片**为一等公民，附带 MCP App 可视化管理面板 |
| `u2n4/video-url-analyzer-mcp` | 视频链接解析 MCP | 依赖解析与转写后端 | 解决“如何把视频拉下来转写”；本项目解决**“已经看过的内容不要再拉一遍”**，可与之互补配合 |
| `guimatheus92/mcp-video-analyzer` | 多平台视频抽帧与 OCR MCP | Python / 音视频处理依赖 | 偏重单次重型解析；本项目轻巧零依赖，记录解析成果与已看区间，避免重复触发重型工具 |
| `@putervision/vision-memory-mcp` | UI 截图视觉状态缓存 MCP | 感知哈希 / 本地 CLIP 向量 | 聚焦前端截图与界面状态去重；本项目聚焦**视频时间戳区间、网页正文、小红书笔记与本地 Markdown 章节** |
| `thoroc/context-radar` | Agent 上下文省 Token 工具导航目录 | 工具清单与对比目录 | 它是一张选型地图；本项目是目录中**媒体记忆与去重层**的一个零依赖具体实现 |

## 安装方式

### 环境要求

- Node.js `>= 22.13.0`（使用内置 `node:sqlite`）

### 方式一：安装为 Antigravity 原生插件（推荐）

在仓库根目录执行安装脚本，同步运行时文件到 `~/.gemini/config/plugins/media-memory/`（沿用已有 `~/.local/share/media-memory-mcp/` 数据目录，不触碰 `config.json`）：

```bash
npm run install:plugin
```

安装完成后，打开 `[Seen It](customization://media-memory)` 检查并启用插件。启用后：
- 规则 `rules/AGENTS.md` 会在插件开启期间静默生效；
- 右侧边栏「+」菜单与左侧导航栏都会出现「Seen It」可视化面板入口，首次打开自动弹出 5 步聚光灯引导；
- 如先前在 `~/.gemini/antigravity/mcp_config.json` 单独挂载过旧版 `media-memory-mcp`，建议确认移除旧条目，避免双份服务同时访问同一批数据库。

### 方式二：作为标准 MCP stdio 服务接入其他客户端

```json
{
  "mcpServers": {
    "media-memory": {
      "command": "node",
      "args": ["/path/to/media-memory-mcp/src/cli.mjs"],
      "env": {
        "MEDIA_MEMORY_HOME": "/path/to/your-memory-store"
      }
    }
  }
}
```

> 调试面板 HTML 时，可临时设置环境变量 `MEDIA_MEMORY_APP_HTML=/path/to/app.html`，无需重启即可在下一次打开视图时加载新版。

## 功能自检（30 秒验证记忆库链路）

1. 打开「Seen It」面板（或在对话里让 Agent 调用 `open_memory_board`）。
2. 点击右上角 **「功能自检」**，保持默认暗号 `蓝鲸7742`（或换成你喜欢的任意暗号），点击 **「开始自检」**。
3. 面板会向独立隔离项目 `blindbox-self-check` 真实执行并校验 4 步：
   - 写入本地 SQLite + Markdown 归档（带 2 段视频切片与缺口）；
   - 用附加 `utm_source`、`fbclid`、`#t=30` 的别名 URL 查重，确认识别为同一来源并返回 2 段缺口；
   - 分别用 2 字短词（如 `蓝鲸`，走 `LIKE`）与完整暗号（`蓝鲸7742`，走 `FTS5`）检索命中；
   - 在另一个隔离测试项目中搜索同一暗号，确认返回 0 条。
4. 点击 **「查看自检条目」** 可直接看到带视频时间轴覆盖条的隔离自检记录；点 **「清理测试记录」** 即可一键移除，不影响正式数据（自检记录也不计入正式省 Token 统计）。

## 提供的 MCP 工具

### 模型可见工具

| 工具名 | 作用 |
| --- | --- |
| `memory_check_source` | 规范化链接或路径并查重，计算视频未看缺口与建议动作（`reuse_memory` / `inspect_missing_only` / `fetch_new`） |
| `memory_save_source` | 保存或更新来源、摘要、已看区间与内容切片，同步 SQLite FTS5 与 Markdown 归档 |
| `memory_search` | 在当前项目内检索中英文关键词（长词走 FTS5 `trigram`，1~2 字短词自动走 `LIKE`） |
| `memory_get_segments` | 按来源 ID 或 URL 读取全部或指定时间范围的切片 |
| `memory_list_sources` | 列出当前项目内已归档的全部来源 |
| `memory_ingest_local_markdown` | 读取本地 Markdown 文件，按标题层级切分章节并入库（自动跳过代码块内的 `#`） |
| `memory_scan_project_links` | 一键只读扫描项目文件夹里的旧链接与可选参考视频，防历史遗漏且跳过贴图噪音 |
| `open_memory_board` | 打开 Seen It 可视化面板（全部参数可选，支持 `{}` 空参启动，挂载 `aux_pane` 与 `global` 入口） |

### 面板专属工具（`visibility: ["app"]`，不占用模型工具上下文）

- `app_list_projects`、`app_list_sources`、`app_get_source_detail`、`app_update_source`、`app_delete_source`
- `app_get_preferences`、`app_set_preferences`（服务端持久化主题与新手引导完成状态 `tourCompleted`）
- `app_get_stats`、`app_scan_project`、`app_list_candidate_projects`、`app_scan_projects_batch`、`app_open_local_file`
- `app_pick_folder`、`app_check_update`、`app_run_blindbox_check`、`app_clear_blindbox_check`

## 常见问题与设计取舍（FAQ）

### 1. 这和通用对话记忆（如 `mem0`、`supermemory`）有什么区别？
通用记忆擅长记住“你偏好用什么语言、团队技术栈是什么、上次聊到哪”。本工具聚焦**外部高成本媒体输入**：视频字幕、小红书/抖音笔记、长网页、大篇幅本地 Markdown 文档。它把“同一条内容换了个分享参数是不是同一份”和“这个视频前 4 分钟是不是已经看过了”做成确定性规则与时间戳区间运算，和通用对话记忆互补而非替代。

### 2. 视频时间段怎么避免误合并或漏读？
`src/intervals.mjs` 会先过滤负数、零长度、`endSec <= startSec` 与非有限数值；排序后仅合并重叠或间距 `<= 1` 秒的相邻片段（避免播放进度误差造成的 0.5 秒伪缺口）。超过 1 秒的未读区间会原样保留在 `missingIntervals` 里，并返回 `inspect_missing_only`，要求 Agent 只补读缺口。同时 B 站不同分 P（`?p=2`）被视为独立 `sourceId`，不会和 `?p=1` 混在一起。

### 3. 为什么选择本地 SQLite FTS5 + Markdown，而不是云端向量数据库？
三个务实理由：① **零依赖与零泄露**：不用装 Docker、不用连外部 Embedding 接口，也不用为记忆检索额外付费；② **精确优于玄学**：URL 去重、暗号/术语查找、短词匹配在确定性索引里 100% 可复现、可审计；③ **人类可读可备份**：每一条记忆同时落盘为带 YAML frontmatter 的标准 Markdown 文件，随时可以用 Obsidian 或编辑器直接查看、版本管理甚至手动删改。未来如果某类场景真的需要语义向量召回，也可以在此之上叠加可选索引层。

### 4. 怎么验证它真的省了 Token？
可以看两条硬证据：① **行为验证**：先归档一条带独特暗号或指定时间段的视频，再新开会话贴带追踪参数的别名链接；命中时工具直接返回 `reuse_memory` 或缩小的 `missingIntervals`，跳过重复抓取与整段转写；② **体量对比**：一条 10 分钟视频或长文原始输入往往数千至数万 Token，而检索/读取命中的切片摘要通常只有几百 Token。内置功能自检也会直观演示“写入 → 去重 → 短词命中 → 隔离”全链路。

### 5. 隐私和项目隔离怎么做？
每个项目依据归一化后的标识生成独立目录 `<slug>-<sha256_8>`，拥有各自独立的 `index.sqlite` 与 `archives/` 目录，不存在跨项目共享表。默认情况下读写均严格限定在当前项目；仅当明确启用 `includeOtherProjects: true` 时，才允许跨项目**只读**检索**公开媒体与开源平台白名单链接**（YouTube / B站 / 小红书 / 抖音 / X / GitHub / 知乎 / 掘金 / Medium / Substack / arXiv 等）。**本地 `file://` 文档、从本地笔记导入的正文（`archivedFromDoc`）、内网/IP/未知站点以及所有写入操作永远严格隔离**。面板和存储层都强制执行目录边界校验（`assertInsideDir`），拒绝目录穿越。UI 运行在隔离 iframe 与默认严格 CSP 下，不发任何外部网络请求。

### 6. 为什么不把主题偏好存进 `localStorage`？
在 MCP Apps 的安全模型中，每次打开视图都会运行在独立的临时源 iframe 里，`localStorage`、`IndexedDB` 与 Cookie 随时会随视图销毁而清空，也无法在不同入口间共享。因此本项目通过 `app_get_preferences` / `app_set_preferences` 将主题偏好原子写入 `~/.local/share/media-memory-mcp/.ui-preferences.json`。

### 7. 面板为什么禁用原生 `<select>`，且悬停时不自动滚动？
macOS WebView 下原生 `<select>` 会强行绘制灰底系统框，破坏自定义主题一致性；鼠标悬停列表卡片时调用 `scrollIntoView` 则会导致用户在拖动浏览时视口突然跳动。本项目全部采用随主题适配的自定义浮层菜单（支持键盘上下键、回车、Escape），并且**仅允许键盘导航触发滚动**，配合 `overscroll-behavior: contain` 与记忆化渲染锁住 `scrollTop`。

## 校验、测试与评测

```bash
npm run check   # 对 src / tests / evals / scripts 执行语法检查
npm test        # 运行核心存储、MCP App 协议与无界面 Chromium UI 回归测试（15s 超时）
npm run eval    # 运行离线黄金评测集
```

UI 回归测试会使用本机 Playwright 自带的 Chromium（若环境未安装会自动提示跳过），运行结束后立即关闭浏览器，不触碰用户日常浏览器。

## 许可证

[MIT](./LICENSE)

---

如果这个小工具对你有帮助，愿意顺手给本仓库点个 Star 吗？（不点也没事，直接忽略就行）

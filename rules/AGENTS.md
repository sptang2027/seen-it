# Seen It 静默工作规则

当你准备读取网页链接、长文档、本地 Markdown 或视频片段时，按以下顺序静默执行 Seen It 流程，帮助当前项目避免重复消耗上下文。

1. **先查记忆再读取 / 回忆**：在抓取网页、阅读长文档或分析视频前，静默调用 `memory_check_source`（传入当前项目标识 `project` 与规范化或原始 URL/路径；查询外部公开链接如 YouTube、B 站、小红书、抖音、X、GitHub 或公开网页时，传入 `includeOtherProjects: true` 允许只读跨项目复用已有要点）；当用户用自然语言询问「之前看过什么视频 / 上次那个链接讲了啥 / 以前存的文档」等回忆问题时，主动静默调用 `memory_search`（如提到「别的项目 / 其他项目」则传入 `includeOtherProjects: true`）检索后再回答，无需用户手动翻找链接。
2. **命中即复用，视频只补缺口**：
   - 返回 `reuse_memory` 时，直接调用 `memory_get_segments`（跨项目命中时使用返回的 `matchedProjectKey` 或 `sourceProjectKey` 作为 `project`）复用已有要点并在回答中简短注明来源（标题、链接、所属项目或时间范围），不再重复抓取整篇内容。
   - 视频返回 `inspect_missing_only` 时，仅补读 `gap.missingIntervals` 列出的缺失时间段，并把已看要点与新补内容合并回答。
3. **读完静默归档**：遇到未收录来源（`fetch_new`）或补读了新的视频时间段后，在完成阅读后静默调用 `memory_save_source`（纯本地 Markdown 文件可用 `memory_ingest_local_markdown`）写入标题、简明摘要、标签、已看区间与关键切片。
4. **冷启动防遗漏**：当用户刚启用 Seen It 或怀疑项目里以前的旧链接漏记时，调用 `memory_scan_project_links` 对项目目录做一次只读全量扫描（自动跳过代码依赖和贴图噪音）。
5. **写入严格隔离、公开链接只读共享**：所有写入（`memory_save_source`、`memory_ingest_local_markdown`）始终严格归属当前项目；本地私密文档（`file://`、简历、本地笔记）、从本地笔记导入的正文（`archivedFromDoc`）与内网/未知站点绝不跨项目检索或暴露。仅公开媒体与开源平台白名单链接（YouTube、B 站、小红书、抖音、X、GitHub、知乎、掘金、Medium、Substack、arXiv 等）支持在 `includeOtherProjects: true` 时跨项目只读复用。回答用户时聚焦结论本身，不要在正文里逐条念叨工具调用过程。
6. **可视化面板入口**：用户想查看、筛选、编辑、删除已有记忆、切换面板主题或做生效测试时，调用 `open_memory_board`（支持 `{}` 空参启动）。

import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { createLocalBoardServer } from './local-board.mjs';
import { VALID_LANGS, VALID_THEMES } from './store.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_APP_HTML_PATH = path.resolve(__dirname, '../ui/app.html');
const MAX_RESOURCE_BYTES = 10 * 1024 * 1024;

export const PROTOCOL_VERSION = '2024-11-05';
export const APP_RESOURCE_URI = 'ui://media-memory/app.html';
export const APP_RESOURCE_MIME_TYPE = 'text/html;profile=mcp-app';
export const SERVER_INFO = {
  name: 'media-memory-mcp',
  version: '0.3.0',
};

const APP_ONLY_META = {
  ui: { visibility: ['app'] },
};

const BOARD_TOOL_META = {
  ui: { resourceUri: APP_RESOURCE_URI },
  'com.google.antigravity/ui': {
    entrypoints: [
      { type: 'aux_pane', title: 'Seen It' },
      { type: 'global', title: 'Seen It' },
    ],
  },
};

export const RESOURCE_DEFINITIONS = [
  {
    uri: APP_RESOURCE_URI,
    name: 'Seen It',
    description: 'Seen It 可视化防重读面板（单文件、零外部依赖、符合默认严格 CSP）',
    mimeType: APP_RESOURCE_MIME_TYPE,
    _meta: {
      ui: { prefersBorder: false },
    },
  },
];

const INTERVAL_SCHEMA = {
  type: 'object',
  properties: {
    startSec: { type: 'number', minimum: 0, description: 'Start time in seconds (开始秒数)' },
    endSec: { type: 'number', minimum: 0, description: 'End time in seconds (结束秒数)' },
  },
  required: ['startSec', 'endSec'],
  additionalProperties: false,
};

const SEGMENT_SCHEMA = {
  type: 'object',
  properties: {
    segmentId: { type: 'string', description: 'Optional segment identifier (可选切片 ID)' },
    heading: { type: 'string', description: 'Segment title or chapter heading (切片/章节标题)' },
    content: { type: 'string', description: 'Segment text content (切片正文)' },
    startSec: { type: 'number', minimum: 0, description: 'Optional start seconds (起始秒数)' },
    endSec: { type: 'number', minimum: 0, description: 'Optional end seconds (结束秒数)' },
    tags: { type: 'array', items: { type: 'string' }, description: 'Segment tags (标签)' },
    kind: { type: 'string', description: 'Segment kind such as segment/chapter/transcript' },
  },
  required: ['content'],
};

export const TOOL_DEFINITIONS = [
  {
    name: 'memory_check_source',
    description:
      '规范化媒体链接或本地路径并查重；如为视频，计算已看区间、未看缺口与建议动作（reuse_memory / inspect_missing_only / fetch_new）。Canonicalize and deduplicate a URL or file path, and compute unwatched video gaps.',
    inputSchema: {
      type: 'object',
      properties: {
        project: { type: 'string', description: 'Project identifier, git slug, or directory path (项目标识)' },
        urlOrPath: { type: 'string', description: 'Media URL or absolute local file path (媒体链接或本地路径)' },
        requestedRange: {
          ...INTERVAL_SCHEMA,
          description: 'Optional requested video range in seconds (期望查阅的时间范围)',
        },
        durationSec: { type: 'number', minimum: 0, description: 'Optional total video duration in seconds (视频总时长秒)' },
        includeOtherProjects: {
          type: 'boolean',
          default: false,
          description:
            'Optional: when true and not found in current project, search other projects read-only for public URLs (YouTube/Bilibili/Xiaohongshu/Douyin/X/GitHub/web); local private files are never shared across projects.',
        },
      },
      required: ['project', 'urlOrPath'],
      additionalProperties: false,
    },
  },
  {
    name: 'memory_save_source',
    description:
      '保存或更新媒体记忆来源、摘要、已看区间与内容切片，同步写入项目 SQLite FTS5 索引与 Markdown 归档。Save or update a media memory source, merging watched intervals and updating both SQLite and Markdown archive.',
    inputSchema: {
      type: 'object',
      properties: {
        project: { type: 'string', description: 'Project identifier (项目标识)' },
        urlOrPath: { type: 'string', description: 'Media URL or absolute local file path (媒体链接或本地路径)' },
        title: { type: 'string', description: 'Title of the source (标题)' },
        summary: { type: 'string', description: 'Concise summary (摘要)' },
        tags: { type: 'array', items: { type: 'string' }, description: 'Tags (标签)' },
        durationSec: { type: 'number', minimum: 0, description: 'Video duration in seconds (总时长秒)' },
        watchedIntervals: {
          type: 'array',
          items: INTERVAL_SCHEMA,
          description: 'Watched intervals to merge (已看区间，自动与历史区间合并)',
        },
        segments: {
          type: 'array',
          items: SEGMENT_SCHEMA,
          description: 'Content segments or transcript slices (内容切片)',
        },
        metadata: { type: 'object', description: 'Arbitrary metadata object (附加元数据)' },
        mergeSegments: {
          type: 'boolean',
          default: true,
          description: 'Whether to merge with existing segments (是否合并已有切片，默认 true)',
        },
      },
      required: ['project', 'urlOrPath'],
      additionalProperties: false,
    },
  },
  {
    name: 'memory_search',
    description:
      '在指定项目隔离库内检索中英文关键词（长词走 FTS5 trigram，1~2 字短词自动走 LIKE 兜底）。Search segments and sources within a project memory store.',
    inputSchema: {
      type: 'object',
      properties: {
        project: { type: 'string', description: 'Project identifier (项目标识)' },
        query: { type: 'string', description: 'Search query in Chinese or English (搜索关键词)' },
        limit: { type: 'integer', minimum: 1, maximum: 100, default: 10, description: 'Max results (返回上限)' },
        platform: {
          type: 'string',
          description: 'Optional platform filter: youtube / bilibili / xiaohongshu / douyin / x / weibo / web / local',
        },
        includeOtherProjects: {
          type: 'boolean',
          default: false,
          description:
            'Optional: when true, also search other projects read-only for public media/web links (local private files are always excluded).',
        },
      },
      required: ['project', 'query'],
      additionalProperties: false,
    },
  },
  {
    name: 'memory_get_segments',
    description:
      '读取指定来源的全部或指定时间范围相交的内容切片与元信息。Retrieve segments for a source, optionally filtered by overlapping time range.',
    inputSchema: {
      type: 'object',
      properties: {
        project: { type: 'string', description: 'Project identifier (项目标识)' },
        urlOrPath: { type: 'string', description: 'Media URL or local path (与 sourceId 二选一)' },
        sourceId: { type: 'string', description: 'Canonical sourceId (与 urlOrPath 二选一)' },
        startSec: { type: 'number', minimum: 0, description: 'Optional filter start seconds (可选起始秒)' },
        endSec: { type: 'number', minimum: 0, description: 'Optional filter end seconds (可选结束秒)' },
      },
      required: ['project'],
      additionalProperties: false,
    },
  },
  {
    name: 'memory_list_sources',
    description:
      '列出指定项目内已保存的全部媒体来源及切片数量。List stored media memory sources for a project.',
    inputSchema: {
      type: 'object',
      properties: {
        project: { type: 'string', description: 'Project identifier (项目标识)' },
        platform: { type: 'string', description: 'Optional platform filter (可选平台筛选)' },
        limit: { type: 'integer', minimum: 1, maximum: 500, default: 50, description: 'Max sources (返回上限)' },
      },
      required: ['project'],
      additionalProperties: false,
    },
  },
  {
    name: 'memory_ingest_local_markdown',
    description:
      '读取本地 Markdown 文件，提取 YAML frontmatter 标题/标签并按 #/##/### 标题切分章节入库。Ingest a local Markdown file by splitting chapters by headings.',
    inputSchema: {
      type: 'object',
      properties: {
        project: { type: 'string', description: 'Project identifier (项目标识)' },
        filePath: { type: 'string', description: 'Path to local Markdown file (本地 Markdown 文件路径)' },
        title: { type: 'string', description: 'Optional title override (可选覆盖标题)' },
        tags: { type: 'array', items: { type: 'string' }, description: 'Optional extra tags (可选附加标签)' },
      },
      required: ['project', 'filePath'],
      additionalProperties: false,
    },
  },
  {
    name: 'memory_scan_project_links',
    description:
      '只读扫描指定项目目录里的 Markdown/TXT 文档与可选参考视频文件，补齐历史遗漏的外部媒体链接（自动跳过代码依赖和贴图噪音，不修改原文件）。Scan a project folder for previously saved media links and optional reference videos.',
    inputSchema: {
      type: 'object',
      properties: {
        project: { type: 'string', description: 'Project identifier or projectKey' },
        rootDir: { type: 'string', description: 'Optional absolute project directory path (defaults to remembered project root)' },
        includeVideos: { type: 'boolean', default: true, description: 'Include local mp4/mov/mkv reference videos (默认 true)' },
        includePdfs: { type: 'boolean', default: true, description: 'Include local PDF documents (默认 true)' },
        includeGithub: { type: 'boolean', default: false, description: 'Include clean github.com/<owner>/<repo> homepages only (默认 false)' },
        maxDepth: { type: 'integer', minimum: 1, maximum: 12, default: 8 },
        maxFiles: { type: 'integer', minimum: 10, maximum: 5000, default: 2000 },
      },
      required: ['project'],
      additionalProperties: false,
    },
  },
  {
    name: 'open_memory_board',
    description:
      '打开媒体记忆可视化面板（支持项目筛选、搜索、视频时间轴覆盖条、编辑标签/备注、删除与盲盒自检）。所有参数均可选，支持 {} 空参启动。Open the interactive Media Memory board.',
    _meta: BOARD_TOOL_META,
    inputSchema: {
      type: 'object',
      properties: {
        project: { type: 'string', description: 'Optional initial projectKey or project path (可选初始项目)' },
        query: { type: 'string', description: 'Optional initial search query (可选初始搜索词)' },
        category: {
          type: 'string',
          enum: ['all', 'video', 'web', 'image', 'doc'],
          description: 'Optional initial category filter (可选初始分类筛选)',
        },
        sourceId: { type: 'string', description: 'Optional initial selected sourceId (可选初始选中条目 ID)' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'app_list_projects',
    description: '列出所有项目隔离库及统计计数与当前 UI 主题偏好（仅面板调用）。',
    _meta: APP_ONLY_META,
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'app_list_sources',
    description: '按项目、搜索词与分类筛选记忆条目并附带视频时间轴覆盖数据（仅面板调用）。',
    _meta: APP_ONLY_META,
    inputSchema: {
      type: 'object',
      properties: {
        project: { type: 'string', description: 'ProjectKey or identifier' },
        query: { type: 'string', description: 'Optional search query' },
        category: {
          type: 'string',
          enum: ['all', 'video', 'web', 'image', 'doc'],
          default: 'all',
        },
        limit: { type: 'integer', minimum: 1, maximum: 500, default: 100 },
      },
      required: ['project'],
      additionalProperties: false,
    },
  },
  {
    name: 'app_get_source_detail',
    description: '读取指定条目的完整切片、视频覆盖缺口与 Markdown 归档全文（仅面板调用）。',
    _meta: APP_ONLY_META,
    inputSchema: {
      type: 'object',
      properties: {
        project: { type: 'string' },
        sourceId: { type: 'string' },
      },
      required: ['project', 'sourceId'],
      additionalProperties: false,
    },
  },
  {
    name: 'app_update_source',
    description: '更新条目实体标题、摘要备注和标签数组，并同步 SQLite FTS5 与 Markdown 归档（仅面板调用）。',
    _meta: APP_ONLY_META,
    inputSchema: {
      type: 'object',
      properties: {
        project: { type: 'string' },
        sourceId: { type: 'string' },
        title: { type: 'string' },
        summary: { type: 'string' },
        tags: { type: 'array', items: { type: 'string' } },
      },
      required: ['project', 'sourceId'],
      additionalProperties: false,
    },
  },
  {
    name: 'app_delete_source',
    description: '删除指定记忆条目及其归档文件（仅面板调用）。',
    _meta: APP_ONLY_META,
    inputSchema: {
      type: 'object',
      properties: {
        project: { type: 'string' },
        sourceId: { type: 'string' },
      },
      required: ['project', 'sourceId'],
      additionalProperties: false,
    },
  },
  {
    name: 'app_get_preferences',
    description: '读取服务端持久化的 UI 主题偏好（仅面板调用）。',
    _meta: APP_ONLY_META,
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'app_set_preferences',
    description: '写入服务端持久化的 UI 偏好（主题、界面语言、新手引导完成状态，仅面板调用）。',
    _meta: APP_ONLY_META,
    inputSchema: {
      type: 'object',
      properties: {
        theme: { type: 'string', enum: VALID_THEMES },
        lang: { type: 'string', enum: VALID_LANGS },
        tourCompleted: { type: 'boolean' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'app_run_blindbox_check',
    description: '运行盲盒自检：写入虚构暗号 URL 并执行四步真实校验（仅面板调用）。',
    _meta: APP_ONLY_META,
    inputSchema: {
      type: 'object',
      properties: {
        code: { type: 'string', description: 'Optional verification code (默认 蓝鲸7742)' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'app_clear_blindbox_check',
    description: '清理盲盒自检专用项目数据（仅面板调用）。',
    _meta: APP_ONLY_META,
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'app_get_stats',
    description: '读取指定项目或全部正式项目的命中次数、避免重读数、跳过视频时长与估算节省 Token（仅面板调用）。',
    _meta: APP_ONLY_META,
    inputSchema: {
      type: 'object',
      properties: {
        project: { type: 'string' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'app_scan_project',
    description: '扫描当前已绑定目录的项目旧链接与参考视频（仅面板调用）。',
    _meta: APP_ONLY_META,
    inputSchema: {
      type: 'object',
      properties: {
        project: { type: 'string' },
        includeVideos: { type: 'boolean', default: true },
      },
      required: ['project'],
      additionalProperties: false,
    },
  },
  {
    name: 'app_list_candidate_projects',
    description: '列出已接入、对话中自动识别及本机常见目录下的可选项目文件夹（仅读一级目录名，不读文件内容，仅面板调用）。',
    _meta: APP_ONLY_META,
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'app_scan_projects_batch',
    description: '批量扫描用户勾选的一个或多个项目文件夹（0 Token，纯本地，仅面板调用）。',
    _meta: APP_ONLY_META,
    inputSchema: {
      type: 'object',
      properties: {
        projects: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              project: { type: 'string' },
              rootDir: { type: 'string' },
            },
            required: ['rootDir'],
          },
        },
        includeVideos: { type: 'boolean', default: true },
        includePdfs: { type: 'boolean', default: true },
        includeGithub: { type: 'boolean', default: false },
      },
      required: ['projects'],
      additionalProperties: false,
    },
  },
  {
    name: 'app_open_local_file',
    description: '使用系统默认应用打开已归档的本地文件（严格校验来源于当前项目记录，不接受任意路径，仅面板调用）。',
    _meta: APP_ONLY_META,
    inputSchema: {
      type: 'object',
      properties: {
        project: { type: 'string' },
        sourceId: { type: 'string' },
        reveal: { type: 'boolean', default: false },
      },
      required: ['project', 'sourceId'],
      additionalProperties: false,
    },
  },
  {
    name: 'app_pick_folder',
    description: '打开系统原生文件夹选择框（macOS 访达），让用户直接点选项目目录并登记（仅面板调用）。',
    _meta: APP_ONLY_META,
    inputSchema: {
      type: 'object',
      properties: {
        prompt: { type: 'string' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'app_check_update',
    description: '检查 GitHub Release 是否有新版本，返回当前版本、最新版本与更新说明（仅面板调用，失败静默兜底）。',
    _meta: APP_ONLY_META,
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
];

function jsonRpcResult(id, result) {
  return { jsonrpc: '2.0', id, result };
}

function jsonRpcError(id, code, message, data) {
  const error = { code, message };
  if (data !== undefined) error.data = data;
  return { jsonrpc: '2.0', id, error };
}

function readAppHtml(options = {}) {
  const htmlPath = options.appHtmlPath || process.env.MEDIA_MEMORY_APP_HTML || DEFAULT_APP_HTML_PATH;
  const resolved = path.resolve(htmlPath);
  if (!fs.existsSync(resolved)) {
    throw new Error(`MCP App HTML resource not found: ${resolved}`);
  }
  const stat = fs.statSync(resolved);
  if (!stat.isFile()) {
    throw new Error(`MCP App HTML resource is not a regular file: ${resolved}`);
  }
  if (stat.size <= 0 || stat.size > MAX_RESOURCE_BYTES) {
    throw new Error(`Invalid MCP App HTML resource size: ${stat.size} bytes`);
  }
  const html = fs.readFileSync(resolved, 'utf8');
  const bytes = Buffer.byteLength(html, 'utf8');
  if (!html.trim() || bytes > MAX_RESOURCE_BYTES) {
    throw new Error(`Invalid MCP App HTML resource size: ${bytes} bytes`);
  }
  return html;
}

function buildBoardSnapshot(store, args = {}) {
  const projectList = store.listProjects();
  const preferences = store.getUiPreferences();
  const requestedProject = typeof args.project === 'string' && args.project.trim() ? args.project.trim() : null;
  let activeProject = null;

  if (requestedProject) {
    const exact = projectList.projects.find((p) => p.projectKey === requestedProject);
    if (exact) {
      activeProject = exact.projectKey;
    } else {
      const resolved = store.listSources({ project: requestedProject, limit: 1 }).projectKey;
      activeProject = resolved;
    }
  } else if (projectList.projects.length > 0) {
    activeProject = projectList.projects[0].projectKey;
  }

  const query = typeof args.query === 'string' ? args.query.trim() : '';
  const category =
    typeof args.category === 'string' && ['all', 'video', 'web', 'image', 'doc'].includes(args.category)
      ? args.category
      : 'all';

  const boardList = activeProject
    ? store.listSourcesForBoard({ project: activeProject, query, category, limit: 500 })
    : {
        projectKey: null,
        query,
        category,
        mode: 'empty',
        counts: { all: 0, video: 0, web: 0, image: 0, doc: 0 },
        sources: [],
      };

  const targetSourceId =
    (typeof args.sourceId === 'string' && args.sourceId.trim()) ||
    boardList.sources[0]?.sourceId ||
    null;

  let selectedDetail = null;
  if (activeProject && targetSourceId) {
    const full = store.getSourceDetail({ project: activeProject, sourceId: targetSourceId });
    if (full.found) {
      // Keep trajectory CallToolResult comfortably under 1 MiB; full details are fetched by app_get_source_detail
      const previewMd =
        full.archiveMarkdown.length > 8000
          ? `${full.archiveMarkdown.slice(0, 8000)}\n\n…（已截断预览，打开详情自动加载完整归档）`
          : full.archiveMarkdown;
      let segBytes = 0;
      const previewSegments = [];
      let segmentsTruncated = false;
      for (const seg of full.segments) {
        const size = seg.content.length + seg.heading.length + 128;
        if (previewSegments.length >= 25 || segBytes + size > 24000) {
          segmentsTruncated = true;
          break;
        }
        segBytes += size;
        previewSegments.push(seg);
      }
      selectedDetail = {
        ...full,
        segments: previewSegments,
        segmentsTruncated,
        archiveMarkdown: previewMd,
        archiveTruncated: full.archiveMarkdown.length > 8000 || segmentsTruncated,
      };
    }
  }

  const compactSources = [];
  let compactBytes = 0;
  for (const src of boardList.sources) {
    const compact = {
      ...src,
      summary:
        typeof src.summary === 'string' && src.summary.length > 360
          ? `${src.summary.slice(0, 360)}…`
          : src.summary,
    };
    const itemBytes = Buffer.byteLength(JSON.stringify(compact), 'utf8');
    if (compactSources.length > 0 && compactBytes + itemBytes > 512 * 1024) {
      break;
    }
    compactBytes += itemBytes;
    compactSources.push(compact);
  }

  return {
    projects: projectList.projects,
    baseDir: projectList.baseDir,
    activeProject,
    filters: { query, category },
    counts: boardList.counts,
    searchMode: boardList.mode,
    sources: compactSources,
    selectedDetail,
    preferences,
    stats: activeProject ? store.getStats({ project: activeProject }) : store.getStats(),
    totalStats: store.getStats(),
  };
}

function toolSuccess(payload, summaryText = null) {
  return {
    content: [{ type: 'text', text: summaryText ?? JSON.stringify(payload, null, 2) }],
    structuredContent: payload,
  };
}

function toolFailure(message) {
  return {
    content: [{ type: 'text', text: String(message) }],
    isError: true,
  };
}

function launchLocalFile(filePath, reveal = false) {
  return new Promise((resolve, reject) => {
    let cmd;
    let args;
    if (process.platform === 'darwin') {
      cmd = 'open';
      args = reveal ? ['-R', filePath] : [filePath];
    } else if (process.platform === 'win32') {
      cmd = 'explorer';
      args = reveal ? [`/select,${filePath}`] : [filePath];
    } else {
      cmd = 'xdg-open';
      args = [reveal ? path.dirname(filePath) : filePath];
    }
    execFile(cmd, args, { timeout: 5000 }, (err) => {
      if (err) {
        reject(new Error(`无法调用系统程序打开原文件：${err.message}`));
        return;
      }
      resolve();
    });
  });
}

function validateArchivedLocalFile(store, args) {
  const detail = store.getSourceDetail({ project: args.project, sourceId: args.sourceId });
  if (!detail || !detail.found || !detail.source) {
    throw new Error('未找到对应的记忆条目');
  }
  const url = String(detail.source.canonicalUrl || '');
  if (!/^file:\/\//i.test(url)) {
    throw new Error('该条目不是本地文件');
  }
  let filePath;
  try {
    filePath = fileURLToPath(url);
  } catch {
    throw new Error('本地文件路径格式无效');
  }
  if (!fs.existsSync(filePath)) {
    throw new Error('原文件已移动或删除');
  }
  const stat = fs.statSync(filePath);
  if (!stat.isFile()) {
    throw new Error('目标不是普通文件');
  }
  return filePath;
}

function openArchivedLocalFile(store, args, options = {}) {
  const filePath = validateArchivedLocalFile(store, args);
  const opener = typeof options.openFileFn === 'function' ? options.openFileFn : launchLocalFile;
  const result = opener(filePath, Boolean(args.reveal));
  if (result && typeof result.catch === 'function') {
    result.catch(() => {});
  }
  return { opened: true, filePath, reveal: Boolean(args.reveal) };
}

async function openArchivedLocalFileAsync(store, args, options = {}) {
  const filePath = validateArchivedLocalFile(store, args);
  const opener = typeof options.openFileFn === 'function' ? options.openFileFn : launchLocalFile;
  await Promise.resolve(opener(filePath, Boolean(args.reveal)));
  return { opened: true, filePath, reveal: Boolean(args.reveal) };
}

function compareSemver(a, b) {
  const pa = String(a || '0.0.0').replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b || '0.0.0').replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i += 1) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  }
  return 0;
}

async function checkLatestRelease() {
  const currentVersion = SERVER_INFO.version;
  const repoUrl = 'https://github.com/sptang2027/seen-it';
  const apiUrl = 'https://api.github.com/repos/sptang2027/seen-it/releases/latest';
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 5000);
  try {
    const resp = await fetch(apiUrl, {
      signal: ac.signal,
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': `seen-it/${currentVersion}` },
    });
    if (resp.status === 404) {
      return { status: 'no_release', currentVersion, latestVersion: currentVersion, hasUpdate: false, repoUrl, notes: '' };
    }
    if (!resp.ok) {
      return { status: 'offline', currentVersion, latestVersion: currentVersion, hasUpdate: false, repoUrl, notes: '' };
    }
    const data = await resp.json();
    const latestVersion = String(data.tag_name || '').replace(/^v/i, '') || currentVersion;
    const hasUpdate = compareSemver(latestVersion, currentVersion) > 0;
    return {
      status: hasUpdate ? 'update_available' : 'up_to_date',
      currentVersion,
      latestVersion,
      hasUpdate,
      repoUrl: data.html_url || repoUrl,
      notes: typeof data.body === 'string' ? data.body.slice(0, 1200) : '',
      publishedAt: data.published_at || null,
    };
  } catch {
    return { status: 'offline', currentVersion, latestVersion: currentVersion, hasUpdate: false, repoUrl, notes: '' };
  } finally {
    clearTimeout(timer);
  }
}

function pickNativeFolder(promptText = '选择要加入 Seen It 的项目文件夹') {
  return new Promise((resolve) => {
    if (process.platform !== 'darwin') {
      resolve({ supported: false, cancelled: false, path: null });
      return;
    }
    const safePrompt = String(promptText || '选择要加入 Seen It 的项目文件夹')
      .replace(/["\\]/g, ' ')
      .slice(0, 80);
    const script = `POSIX path of (choose folder with prompt "${safePrompt}")`;
    execFile('osascript', ['-e', script], { encoding: 'utf8', timeout: 60000 }, (err, stdout, stderr) => {
      if (err) {
        const msg = `${err.message || ''} ${stderr || ''}`.trim();
        const cancelled = msg.includes('-128') || msg.toLowerCase().includes('cancel');
        const timedOut = Boolean(err.killed);
        if (!cancelled && !timedOut) {
          resolve({
            supported: true,
            cancelled: false,
            failed: true,
            error: msg.slice(0, 160),
            path: null,
          });
          return;
        }
        resolve({
          supported: true,
          cancelled: cancelled || timedOut,
          timedOut,
          path: null,
        });
        return;
      }
      const picked = String(stdout || '').trim().replace(/\/+$/, '') || '/';
      if (picked && picked !== '/') {
        resolve({ supported: true, cancelled: false, path: picked });
      } else {
        resolve({ supported: true, cancelled: true, path: null });
      }
    });
  });
}

function dispatchTool(store, name, args, options = {}) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) {
    throw new TypeError('Tool arguments must be an object');
  }

  switch (name) {
    case 'memory_check_source':
      return { payload: store.checkSource(args) };
    case 'memory_save_source':
      return { payload: store.saveSource(args) };
    case 'memory_search':
      return { payload: store.search(args) };
    case 'memory_get_segments':
      return { payload: store.getSegments(args) };
    case 'memory_list_sources':
      return { payload: store.listSources(args) };
    case 'memory_ingest_local_markdown':
      return { payload: store.ingestLocalMarkdown(args) };
    case 'memory_scan_project_links':
      return { payload: store.scanProjectLinks(args) };
    case 'open_memory_board': {
      const payload = buildBoardSnapshot(store, args);
      const countSummary = payload.activeProject
        ? `已打开 Seen It 面板：当前项目 ${payload.activeProject}，共 ${payload.counts.all} 条记录（视频 ${payload.counts.video} / 网页 ${payload.counts.web} / 图片 ${payload.counts.image || 0} / 文档 ${payload.counts.doc}）。`
        : '已打开 Seen It 面板：当前暂无归档项目，可在面板内点击「功能自检」体验真实写入与查重。';
      return { payload, summaryText: countSummary };
    }
    case 'app_list_projects':
      return {
        payload: {
          ...store.listProjects(),
          preferences: store.getUiPreferences(),
          totalStats: store.getStats(),
        },
      };
    case 'app_list_sources':
      return {
        payload: {
          ...store.listSourcesForBoard(args),
          stats: store.getStats({ project: args.project }),
          totalStats: store.getStats(),
        },
      };
    case 'app_get_source_detail':
      return { payload: store.getSourceDetail(args) };
    case 'app_update_source':
      return { payload: store.updateSource(args) };
    case 'app_delete_source':
      return { payload: store.deleteSource(args) };
    case 'app_get_preferences':
      return { payload: store.getUiPreferences() };
    case 'app_set_preferences':
      return { payload: store.setUiPreferences(args) };
    case 'app_run_blindbox_check':
      return { payload: store.runBlindBoxCheck(args) };
    case 'app_clear_blindbox_check':
      return { payload: store.clearBlindBoxCheck() };
    case 'app_get_stats':
      return {
        payload: {
          stats: args.project ? store.getStats({ project: args.project }) : store.getStats(),
          totalStats: store.getStats(),
        },
      };
    case 'app_scan_project':
      return { payload: store.scanProjectLinks(args) };
    case 'app_list_candidate_projects':
      return { payload: store.listCandidateProjects() };
    case 'app_scan_projects_batch':
      return { payload: store.scanProjectsBatch(args) };
    case 'app_open_local_file':
      return { payload: openArchivedLocalFile(store, args, options) };
    case 'app_pick_folder':
      return {
        payload: {
          supported: process.platform === 'darwin',
          cancelled: true,
          path: null,
        },
      };
    case 'app_check_update':
      return {
        payload: {
          status: 'no_release',
          currentVersion: SERVER_INFO.version,
          latestVersion: SERVER_INFO.version,
          hasUpdate: false,
          repoUrl: 'https://github.com/sptang2027/seen-it',
          notes: '',
        },
      };
    default: {
      const err = new Error(`Unknown tool: ${name}`);
      err.code = 'UNKNOWN_TOOL';
      throw err;
    }
  }
}

/**
 * Handle a single parsed JSON-RPC 2.0 request/notification message.
 * Returns a response object, or null for notifications.
 */
export function handleJsonRpcMessage(store, message, options = {}) {
  if (!message || typeof message !== 'object' || Array.isArray(message)) {
    return jsonRpcError(null, -32600, 'Invalid Request');
  }

  const hasId = Object.prototype.hasOwnProperty.call(message, 'id') && message.id !== undefined;
  const id = hasId ? message.id : null;

  if (message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
    return jsonRpcError(id, -32600, 'Invalid Request');
  }

  const { method, params } = message;

  // Notifications carry no id and must not receive a response
  if (!hasId) {
    return null;
  }

  switch (method) {
    case 'initialize':
      return jsonRpcResult(id, {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: {
          tools: {},
          resources: {},
        },
        serverInfo: SERVER_INFO,
      });

    case 'ping':
      return jsonRpcResult(id, {});

    case 'tools/list': {
      const hideAppOnlyTools = Boolean(
        options.sessionState &&
          options.sessionState.hasInitialized &&
          options.sessionState.supportsEmbeddedUi === false
      );
      const tools = hideAppOnlyTools
        ? TOOL_DEFINITIONS.filter(
            (t) => !(t._meta?.ui?.visibility?.length === 1 && t._meta.ui.visibility[0] === 'app')
          )
        : TOOL_DEFINITIONS;
      return jsonRpcResult(id, { tools });
    }

    case 'resources/list':
      return jsonRpcResult(id, { resources: RESOURCE_DEFINITIONS });

    case 'resources/read': {
      if (!params || typeof params !== 'object' || typeof params.uri !== 'string') {
        return jsonRpcError(id, -32602, 'Invalid params: resource uri is required');
      }
      if (params.uri !== APP_RESOURCE_URI) {
        return jsonRpcError(id, -32002, `Resource not found: ${params.uri}`);
      }
      try {
        const html = readAppHtml(options);
        return jsonRpcResult(id, {
          contents: [
            {
              uri: APP_RESOURCE_URI,
              mimeType: APP_RESOURCE_MIME_TYPE,
              text: html,
              _meta: {
                ui: { prefersBorder: false },
              },
            },
          ],
        });
      } catch (err) {
        return jsonRpcError(id, -32603, err instanceof Error ? err.message : String(err));
      }
    }

    case 'tools/call': {
      if (!params || typeof params !== 'object' || typeof params.name !== 'string') {
        return jsonRpcError(id, -32602, 'Invalid params: tool name is required');
      }
      const toolArgs = params.arguments === undefined ? {} : params.arguments;
      try {
        const { payload, summaryText } = dispatchTool(store, params.name, toolArgs, options);
        return jsonRpcResult(id, toolSuccess(payload, summaryText));
      } catch (err) {
        if (err && err.code === 'UNKNOWN_TOOL') {
          return jsonRpcError(id, -32602, err.message);
        }
        return jsonRpcResult(id, toolFailure(err instanceof Error ? err.message : String(err)));
      }
    }

    default:
      return jsonRpcError(id, -32601, `Method not found: ${method}`);
  }
}

/**
 * Detect whether the MCP host natively supports embedded MCP Apps side-pane UI
 * (e.g. Antigravity) vs requiring the localhost loopback browser board (e.g. Codex).
 */
export function detectEmbeddedUiSupport(initParams) {
  const override = String(process.env.MEDIA_MEMORY_BOARD_MODE || '').trim().toLowerCase();
  if (override === 'embedded') return true;
  if (override === 'browser') return false;
  if (!initParams || typeof initParams !== 'object') return false;
  const caps = initParams.capabilities;
  if (caps && typeof caps === 'object') {
    if (caps.extensions && typeof caps.extensions === 'object' && caps.extensions['io.modelcontextprotocol/ui']) {
      return true;
    }
    if (caps.experimental && typeof caps.experimental === 'object' && caps.experimental['io.modelcontextprotocol/ui']) {
      return true;
    }
  }
  const clientName = String(initParams.clientInfo?.name || '');
  if (/antigravity/i.test(clientName)) {
    return true;
  }
  return false;
}

/**
 * Async variant of handleJsonRpcMessage that runs real async implementations
 * for app_pick_folder, app_check_update, app_open_local_file, and local-board open_memory_board.
 */
export async function handleJsonRpcMessageAsync(store, message, options = {}) {
  if (
    message &&
    typeof message === 'object' &&
    !Array.isArray(message) &&
    message.jsonrpc === '2.0' &&
    message.method === 'initialize' &&
    options.sessionState &&
    typeof options.sessionState === 'object'
  ) {
    options.sessionState.hasInitialized = true;
    options.sessionState.clientInfo = message.params?.clientInfo || null;
    options.sessionState.supportsEmbeddedUi = detectEmbeddedUiSupport(message.params);
  }

  if (
    message &&
    typeof message === 'object' &&
    !Array.isArray(message) &&
    message.jsonrpc === '2.0' &&
    message.method === 'tools/call' &&
    Object.prototype.hasOwnProperty.call(message, 'id') &&
    message.id !== undefined &&
    message.params &&
    typeof message.params === 'object'
  ) {
    const toolName = message.params.name;
    const toolArgs = message.params.arguments === undefined ? {} : message.params.arguments;
    if (
      toolName === 'open_memory_board' &&
      !options.disableLocalBoard &&
      options.localBoard &&
      !(options.sessionState && options.sessionState.supportsEmbeddedUi)
    ) {
      if (!toolArgs || typeof toolArgs !== 'object' || Array.isArray(toolArgs)) {
        return jsonRpcResult(message.id, toolFailure('Tool arguments must be an object'));
      }
      try {
        const boardInfo = await options.localBoard.openBoard(toolArgs);
        const projectsMeta = store.listProjects();
        const projectCount = Array.isArray(projectsMeta?.projects) ? projectsMeta.projects.length : 0;
        // Keep session auth token and private archive previews strictly on the browser side;
        // return only minimal non-sensitive status to the LLM host.
        const safePayload = {
          openedInBrowser: boardInfo.openedInBrowser,
          boardOrigin: boardInfo.safeOrigin,
          projectCount,
        };
        const summaryText = boardInfo.openedInBrowser
          ? `已在本地浏览器打开 Seen It 可视化面板（共 ${projectCount} 个项目）。`
          : boardInfo.reusedTab
            ? `Seen It 可视化面板已在本地浏览器中打开（共 ${projectCount} 个项目），已复用现有标签页。`
            : `Seen It 本地服务已就绪（共 ${projectCount} 个项目），但未能自动拉起浏览器，可在终端运行 \`node src/cli.mjs --board\` 打开面板。`;
        return jsonRpcResult(message.id, toolSuccess(safePayload, summaryText));
      } catch (err) {
        return jsonRpcResult(message.id, toolFailure(err instanceof Error ? err.message : String(err)));
      }
    }
    if (toolName === 'app_pick_folder' || toolName === 'app_check_update' || toolName === 'app_open_local_file') {
      if (!toolArgs || typeof toolArgs !== 'object' || Array.isArray(toolArgs)) {
        return jsonRpcResult(message.id, toolFailure('Tool arguments must be an object'));
      }
      if (toolName === 'app_pick_folder') {
        const picker = typeof options.pickFolderFn === 'function' ? options.pickFolderFn : pickNativeFolder;
        try {
          const res = await Promise.resolve(picker(toolArgs.prompt));
          let payload = res || { supported: false, cancelled: true, path: null };
          if (payload.path && typeof store.registerWorkspace === 'function') {
            const ws = store.registerWorkspace(payload.path);
            if (ws) {
              payload = { ...payload, projectKey: ws.projectKey, label: ws.label };
            }
          }
          return jsonRpcResult(message.id, toolSuccess(payload));
        } catch (err) {
          return jsonRpcResult(message.id, toolFailure(err instanceof Error ? err.message : String(err)));
        }
      }
      if (toolName === 'app_check_update') {
        const checker = typeof options.checkUpdateFn === 'function' ? options.checkUpdateFn : checkLatestRelease;
        try {
          const payload = await Promise.resolve(checker());
          return jsonRpcResult(message.id, toolSuccess(payload));
        } catch {
          return jsonRpcResult(
            message.id,
            toolSuccess({
              status: 'offline',
              currentVersion: SERVER_INFO.version,
              latestVersion: SERVER_INFO.version,
              hasUpdate: false,
              repoUrl: 'https://github.com/sptang2027/seen-it',
              notes: '',
            })
          );
        }
      }
      try {
        const payload = await openArchivedLocalFileAsync(store, toolArgs, options);
        return jsonRpcResult(message.id, toolSuccess(payload));
      } catch (err) {
        return jsonRpcResult(message.id, toolFailure(err instanceof Error ? err.message : String(err)));
      }
    }
  }
  return handleJsonRpcMessage(store, message, options);
}

/**
 * Start a newline-delimited JSON-RPC 2.0 MCP server over stdio streams.
 */
export function startStdioMcpServer({
  store,
  input = process.stdin,
  output = process.stdout,
  onClose,
  appHtmlPath,
  pickFolderFn,
  checkUpdateFn,
  openFileFn,
  enableLocalBoard = false,
  openBrowserFn,
  autoOpenBoard = true,
}) {
  const sessionState = {
    hasInitialized: false,
    clientInfo: null,
    supportsEmbeddedUi: false,
  };
  const baseRpcOptions = {
    ...(appHtmlPath ? { appHtmlPath } : {}),
    ...(typeof pickFolderFn === 'function' ? { pickFolderFn } : {}),
    ...(typeof checkUpdateFn === 'function' ? { checkUpdateFn } : {}),
    ...(typeof openFileFn === 'function' ? { openFileFn } : {}),
  };
  const localBoard = enableLocalBoard
    ? createLocalBoardServer({
        store,
        handleRpcAsync: handleJsonRpcMessageAsync,
        rpcOptions: baseRpcOptions,
        sessionState,
        appHtmlPath,
        ...(typeof openBrowserFn === 'function' ? { openBrowserFn } : {}),
        autoOpen: autoOpenBoard,
      })
    : null;
  const options = {
    ...baseRpcOptions,
    sessionState,
    ...(localBoard ? { localBoard } : {}),
  };
  const rl = readline.createInterface({
    input,
    crlfDelay: Infinity,
  });

  const writeResponse = (resp) => {
    if (!resp) return;
    output.write(`${JSON.stringify(resp)}\n`);
  };

  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      writeResponse(jsonRpcError(null, -32700, 'Parse error'));
      return;
    }

    if (Array.isArray(parsed)) {
      Promise.all(parsed.map((item) => handleJsonRpcMessageAsync(store, item, options)))
        .then((responses) => {
          const nonNull = responses.filter(Boolean);
          if (nonNull.length > 0) {
            output.write(`${JSON.stringify(nonNull)}\n`);
          }
        })
        .catch((err) => {
          writeResponse(jsonRpcError(null, -32603, err instanceof Error ? err.message : String(err)));
        });
      return;
    }

    handleJsonRpcMessageAsync(store, parsed, options)
      .then((resp) => writeResponse(resp))
      .catch((err) => {
        const errId =
          parsed && typeof parsed === 'object' && Object.prototype.hasOwnProperty.call(parsed, 'id')
            ? parsed.id
            : null;
        writeResponse(jsonRpcError(errId, -32603, err instanceof Error ? err.message : String(err)));
      });
  });

  let closed = false;
  const shutdown = () => {
    if (closed) return;
    closed = true;
    try {
      rl.close();
    } catch {
      // Ignore
    }
    try {
      if (localBoard) localBoard.close();
    } catch {
      // Ignore
    }
    try {
      store.close();
    } catch {
      // Ignore
    }
    if (typeof onClose === 'function') onClose();
  };

  rl.on('close', shutdown);
  return { close: shutdown };
}

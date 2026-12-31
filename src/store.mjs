import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { canonicalizeGenericWebUrl, canonicalizeSource, formatSeconds, isImagePathOrUrl } from './canonical.mjs';
import { diffUnwatchedIntervals, mergeIntervals } from './intervals.mjs';

const DEFAULT_BASE_DIR = path.join(os.homedir(), '.local', 'share', 'media-memory-mcp');
const UI_PREFS_FILENAME = '.ui-preferences.json';
const STATS_FILENAME = '.stats.json';
const PROJECT_NAMES_FILENAME = '.project-names.json';
const PROJECT_ROOTS_FILENAME = '.project-roots.json';
const PROJECT_KEY_PATTERN = /^[a-z0-9][a-z0-9_-]*-[0-9a-f]{8}$/;
const SCAN_SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  '.obsidian',
  '.venv',
  'venv',
  'dist',
  'build',
  '__pycache__',
  'Skills',
  '.agents',
  '.claude',
  '.codex',
  '.gemini',
  '.cursor',
  'old',
  '.agent-runs',
  '.weread-cache',
  '.cloudflare',
  '.wrangler',
  '.next',
  '.nuxt',
  '.cache',
  '.pytest_cache',
  '.mypy_cache',
  '.idea',
  '.vscode',
  '.npm',
  '.pnpm-store',
  '.yarn',
  '.Trash',
]);
const SCAN_VIDEO_EXTS = new Set(['.mp4', '.mov', '.mkv', '.webm', '.m4v']);
const SCAN_PDF_EXTS = new Set(['.pdf']);
const SCAN_MEDIA_HOST_RE = /(?:^|\.)(?:youtube\.com|youtu\.be|bilibili\.com|b23\.tv|xiaohongshu\.com|xhslink\.cn|douyin\.com|iesdouyin\.com|x\.com|twitter\.com|t\.co|weibo\.com|weibo\.cn|vimeo\.com|tiktok\.com|loom\.com|mp\.weixin\.qq\.com|zhihu\.com|juejin\.cn|medium\.com|substack\.com|arxiv\.org|feishu\.cn|larkoffice\.com)$/i;
const SCAN_THUMBNAIL_HOST_RE = /^(?:img\.youtube\.com|i\.ytimg\.com|i9\.ytimg\.com|i\d*\.hdslb\.com|pbs\.twimg\.com)$/i;
const SCAN_URL_RE = /https?:\/\/[^\s<>"')\]`\\，。！？；：）]+/gi;
const GITHUB_RESERVED_OWNERS = new Set([
  'about', 'account', 'advisories', 'apps', 'collections', 'contact', 'customer-stories',
  'dashboard', 'enterprise', 'events', 'explore', 'features', 'gist', 'issues', 'join',
  'login', 'logout', 'marketplace', 'new', 'notifications', 'orgs', 'pricing', 'pulls',
  'readme', 'search', 'security', 'settings', 'signup', 'site', 'sponsors', 'stars',
  'team', 'topics', 'trending', 'users',
]);

function normalizeCleanGithubRepoUrl(urlObj) {
  const host = urlObj.hostname.toLowerCase().replace(/^www\./, '');
  if (host !== 'github.com') return null;
  const parts = urlObj.pathname.split('/').filter(Boolean);
  if (parts.length !== 2) return null;
  const owner = parts[0];
  let repo = parts[1].replace(/\.git$/i, '');
  if (!owner || !repo) return null;
  if (owner.startsWith('.') || repo.startsWith('.')) return null;
  if (GITHUB_RESERVED_OWNERS.has(owner.toLowerCase())) return null;
  if (!/^[A-Za-z0-9._-]+$/.test(owner) || !/^[A-Za-z0-9._-]+$/.test(repo)) return null;
  return `https://github.com/${owner}/${repo}`;
}

const DISCOVER_SKIP_NAMES = new Set([
  'node_modules',
  '.git',
  '.obsidian',
  '.venv',
  'venv',
  'dist',
  'build',
  '__pycache__',
  'Adobe',
  'app_data',
  'ego-backups',
  'WeChat Files',
  'Tencent Files',
  'Zoom',
  'Screen Recordings',
  'My Music',
  'My Pictures',
  'My Videos',
]);
const DISCOVER_CONTAINER_NAMES = new Set(['GitHub', 'All About AI', 'Projects', 'Code', 'Developer', 'Workspace']);

export const VALID_THEMES = ['apollo', 'mint', 'sky', 'host'];
export const VALID_LANGS = ['zh', 'en'];
export const DEFAULT_UI_PREFERENCES = {
  theme: 'apollo',
  lang: 'zh',
  tourCompleted: false,
};
export const BLINDBOX_PROJECT = 'blindbox-self-check';
export const BLINDBOX_CODE = '蓝鲸7742';
export const BLINDBOX_CANONICAL_URL = 'https://blindbox.local/verify/blue-whale-7742';
export const BLINDBOX_ALIAS_URL =
  'https://blindbox.local/verify/blue-whale-7742?utm_source=self_check&fbclid=demo123#t=30';

export function classifySourceCategory(source) {
  if (!source) return 'doc';
  const hasVideoData =
    (typeof source.durationSec === 'number' && source.durationSec > 0) ||
    (Array.isArray(source.watchedIntervals) && source.watchedIntervals.length > 0) ||
    source.metadata?.localMediaType === 'video';
  if (
    source.platform === 'youtube' ||
    source.platform === 'bilibili' ||
    source.platform === 'douyin' ||
    hasVideoData
  ) {
    return 'video';
  }
  if (
    source.metadata?.localMediaType === 'image' ||
    source.platform === 'image' ||
    isImagePathOrUrl(source.canonicalUrl)
  ) {
    return 'image';
  }
  if (
    source.platform === 'local' ||
    source.platform === 'doc'
  ) {
    return 'doc';
  }
  return 'web';
}

const IPV4_LITERAL_RE = /^\d+(?:\.\d+){3}$/;
const PUBLIC_SHAREABLE_HOST_RE =
  /(?:^|\.)(?:youtube\.com|youtu\.be|bilibili\.com|b23\.tv|xiaohongshu\.com|xhslink\.cn|douyin\.com|iesdouyin\.com|x\.com|twitter\.com|t\.co|vimeo\.com|tiktok\.com|loom\.com|mp\.weixin\.qq\.com|zhihu\.com|juejin\.cn|medium\.com|substack\.com|arxiv\.org|github\.com)$/i;
const PUBLIC_WEIBO_POST_URL_RE = /^https:\/\/weibo\.com\/detail\/[0-9A-Za-z]+$/i;

function isPublicShareableUrl(url) {
  if (typeof url !== 'string' || !/^https?:\/\//i.test(url.trim())) return false;
  let parsed;
  try {
    parsed = new URL(url.trim());
  } catch {
    return false;
  }
  const host = String(parsed.hostname || '').toLowerCase().replace(/\.$/, '');
  if (!host || !host.includes('.') || host.includes(':') || host.startsWith('[') || IPV4_LITERAL_RE.test(host)) {
    return false;
  }
  if (
    host === 'blindbox.local' ||
    host === 'localhost' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.lan') ||
    host.endsWith('.corp')
  ) {
    return false;
  }
  return PUBLIC_SHAREABLE_HOST_RE.test(host);
}

/**
 * Determine whether a source or canonical object is a public external URL
 * eligible for read-only cross-project reuse.
 * Local files, private/IP/unknown hosts, placeholders, and local-note imports are excluded.
 */
export function isPublicShareableSource(sourceOrCanonical) {
  if (!sourceOrCanonical || typeof sourceOrCanonical !== 'object') return false;
  const platform = String(sourceOrCanonical.platform || '').toLowerCase();
  if (platform === 'local' || platform === 'doc') return false;
  if (sourceOrCanonical.metadata?.archivedFromDoc === true) return false;
  if (sourceOrCanonical.metadata?.isPlaceholder === true) return false;
  if (sourceOrCanonical.metadata?.shareable === false) return false;
  if (sourceOrCanonical.metadata?.private === true) return false;
  if (sourceOrCanonical.archivedFromDoc === true) return false;
  if (sourceOrCanonical.isPlaceholder === true) return false;
  if (platform === 'weibo') {
    return PUBLIC_WEIBO_POST_URL_RE.test(String(sourceOrCanonical.canonicalUrl || ''));
  }
  return isPublicShareableUrl(sourceOrCanonical.canonicalUrl);
}

export function buildSourceTimeline(source) {
  const watched = mergeIntervals(source?.watchedIntervals || [], 1);
  const rawDuration =
    typeof source?.durationSec === 'number' && Number.isFinite(source.durationSec) && source.durationSec > 0
      ? source.durationSec
      : null;
  const maxWatchedEnd = watched.reduce((acc, cur) => Math.max(acc, cur.endSec), 0);
  const totalSec = rawDuration ?? (maxWatchedEnd > 0 ? maxWatchedEnd : null);

  if (!totalSec || totalSec <= 0) {
    return {
      totalSec: null,
      durationKnown: false,
      watchedIntervals: watched,
      missingIntervals: [],
      coveredSec: 0,
      coverageRatio: 0,
      segments: [],
      recommendation: watched.length > 0 ? 'reuse_memory' : 'fetch_new',
    };
  }

  const diff = diffUnwatchedIntervals({ startSec: 0, endSec: totalSec }, watched, totalSec);
  const coveredSec = diff.coveredIntervals.reduce((acc, cur) => acc + (cur.endSec - cur.startSec), 0);
  const blocks = [
    ...diff.coveredIntervals.map((iv) => ({
      startSec: iv.startSec,
      endSec: iv.endSec,
      status: 'watched',
      widthPct: Number((((iv.endSec - iv.startSec) / totalSec) * 100).toFixed(3)),
    })),
    ...diff.missingIntervals.map((iv) => ({
      startSec: iv.startSec,
      endSec: iv.endSec,
      status: 'missing',
      widthPct: Number((((iv.endSec - iv.startSec) / totalSec) * 100).toFixed(3)),
    })),
  ].sort((a, b) => a.startSec - b.startSec);

  return {
    totalSec,
    durationKnown: rawDuration !== null,
    watchedIntervals: diff.coveredIntervals,
    missingIntervals: diff.missingIntervals,
    coveredSec: Number(coveredSec.toFixed(2)),
    coverageRatio: diff.coverageRatio,
    segments: blocks,
    recommendation: diff.recommendation,
  };
}

function formatProjectLabel(projectKey) {
  const withoutHash = String(projectKey || '').replace(/-[0-9a-f]{8}$/, '');
  return withoutHash || String(projectKey || 'default');
}

function sanitizeUiPreferences(raw) {
  const theme =
    raw && typeof raw.theme === 'string' && VALID_THEMES.includes(raw.theme)
      ? raw.theme
      : DEFAULT_UI_PREFERENCES.theme;
  const lang =
    raw && typeof raw.lang === 'string' && VALID_LANGS.includes(raw.lang)
      ? raw.lang
      : DEFAULT_UI_PREFERENCES.lang;
  const tourCompleted = Boolean(raw && raw.tourCompleted === true);
  return {
    theme,
    lang,
    tourCompleted,
    updatedAt: raw && typeof raw.updatedAt === 'string' ? raw.updatedAt : null,
  };
}

function defaultBaseDir(options = {}) {
  return options.baseDir || process.env.MEDIA_MEMORY_HOME || DEFAULT_BASE_DIR;
}

/**
 * Normalize a project identifier (directory path, git slug, or freeform name)
 * into a safe, collision-resistant directory key: "<slug>-<sha256_8>".
 */
export function normalizeProjectKey(project) {
  let raw = typeof project === 'string' && project.trim() ? project.trim() : 'default';
  if (path.isAbsolute(raw)) {
    try {
      raw = fs.realpathSync(raw);
    } catch {
      // Keep original path when it does not exist or cannot be resolved
    }
  }
  // Normalize directory-style trailing slashes & repeated slashes
  const normalized = raw
    .replace(/\\/g, '/')
    .replace(/\/{2,}/g, '/')
    .replace(/\/+$/, '') || '/';

  const hash8 = crypto.createHash('sha256').update(normalized).digest('hex').slice(0, 8);

  const parts = normalized.split('/').filter(Boolean);
  const tail = parts.length >= 2 ? parts.slice(-2).join('-') : (parts[0] || 'default');
  let slug = tail
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5_-]+/g, '-')
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '');

  if (!slug) slug = 'project';
  if (slug.length > 40) slug = slug.slice(0, 40).replace(/-+$/, '') || 'project';

  return `${slug}-${hash8}`;
}

function assertInsideDir(parentDir, targetPath) {
  const parentResolved = path.resolve(parentDir);
  const targetResolved = path.resolve(targetPath);
  if (
    targetResolved !== parentResolved &&
    !targetResolved.startsWith(parentResolved + path.sep)
  ) {
    throw new Error(`Path escapes allowed directory: ${targetPath}`);
  }
  return targetResolved;
}

function safeArchiveFilename(sourceId) {
  const cleaned = String(sourceId)
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/\.{2,}/g, '_')
    .replace(/^[_.-]+/, '');
  const base = cleaned || 'source';
  const suffix = crypto.createHash('sha256').update(String(sourceId)).digest('hex').slice(0, 6);
  const truncated = base.length > 100 ? base.slice(0, 100) : base;
  return `${truncated}_${suffix}.md`;
}

function atomicWriteFile(filePath, content) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpName = `.${path.basename(filePath)}.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  const tmpPath = path.join(dir, tmpName);
  try {
    fs.writeFileSync(tmpPath, content, 'utf8');
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // Ignore cleanup error
    }
    throw err;
  }
}

function yamlEscape(val) {
  const str = String(val ?? '');
  if (str === '' || /[:#[\]{}&*!|>'"%@`\n\r]/.test(str) || /^\s|\s$/.test(str)) {
    return JSON.stringify(str);
  }
  return str;
}

function safeJsonParse(raw, fallback) {
  if (!raw || typeof raw !== 'string') return fallback;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function uniqueStrings(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  for (const item of list) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed) continue;
    if (!seen.has(trimmed)) {
      seen.add(trimmed);
      out.push(trimmed);
    }
  }
  return out;
}

function escapeLike(str) {
  return str.replace(/[\\%_]/g, '\\$&');
}

function escapeFtsToken(token) {
  return `"${token.replaceAll('"', '""')}"`;
}

function buildSnippet(text, tokens, maxLen = 180) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  if (clean.length <= maxLen) return clean;

  const lower = clean.toLowerCase();
  let firstIdx = -1;
  for (const t of tokens) {
    const idx = lower.indexOf(t.toLowerCase());
    if (idx !== -1 && (firstIdx === -1 || idx < firstIdx)) {
      firstIdx = idx;
    }
  }
  if (firstIdx === -1) return `${clean.slice(0, maxLen)}…`;
  const start = Math.max(0, firstIdx - Math.floor(maxLen / 3));
  const end = Math.min(clean.length, start + maxLen);
  const prefix = start > 0 ? '…' : '';
  const suffix = end < clean.length ? '…' : '';
  return `${prefix}${clean.slice(start, end)}${suffix}`;
}

function countOccurrences(haystackLower, needleLower) {
  if (!needleLower) return 0;
  let count = 0;
  let pos = 0;
  while ((pos = haystackLower.indexOf(needleLower, pos)) !== -1) {
    count += 1;
    pos += needleLower.length;
  }
  return count;
}

function computeRelevanceScore({ title, heading, content, tagsText }, tokens, rawQuery) {
  const tLow = String(title || '').toLowerCase();
  const hLow = String(heading || '').toLowerCase();
  const cLow = String(content || '').toLowerCase();
  const gLow = String(tagsText || '').toLowerCase();
  const qLow = String(rawQuery || '').trim().toLowerCase();

  let score = 0;
  for (const tok of tokens) {
    const low = tok.toLowerCase();
    score += countOccurrences(tLow, low) * 4;
    score += countOccurrences(hLow, low) * 3;
    score += countOccurrences(gLow, low) * 2;
    score += Math.min(countOccurrences(cLow, low), 8) * 1;
  }
  if (qLow && qLow.length >= 2) {
    if (tLow.includes(qLow)) score += 6;
    if (hLow.includes(qLow)) score += 4;
    if (gLow.includes(qLow)) score += 3;
    if (cLow.includes(qLow)) score += 2;
  }
  return Number(score.toFixed(4));
}

function formatArchiveMarkdown({ source, watchedIntervals, segments }) {
  const lines = ['---'];
  lines.push(`source_id: ${yamlEscape(source.sourceId)}`);
  lines.push(`project_key: ${yamlEscape(source.projectKey)}`);
  lines.push(`platform: ${yamlEscape(source.platform)}`);
  lines.push(`platform_id: ${yamlEscape(source.platformId)}`);
  lines.push(`canonical_url: ${yamlEscape(source.canonicalUrl)}`);
  lines.push(`title: ${yamlEscape(source.title)}`);
  if (source.tags.length > 0) {
    lines.push('tags:');
    for (const tag of source.tags) {
      lines.push(`  - ${yamlEscape(tag)}`);
    }
  } else {
    lines.push('tags: []');
  }
  if (source.durationSec !== null && source.durationSec !== undefined) {
    lines.push(`duration_sec: ${source.durationSec}`);
  }
  lines.push(`updated_at: ${yamlEscape(source.updatedAt)}`);
  lines.push('---');
  lines.push('');
  lines.push(`# ${source.title || source.sourceId}`);
  lines.push('');

  if (source.summary) {
    lines.push('## 摘要');
    lines.push('');
    lines.push(source.summary.trim());
    lines.push('');
  }

  if (watchedIntervals.length > 0) {
    lines.push('## 已看区间');
    lines.push('');
    for (const iv of watchedIntervals) {
      lines.push(`- [${formatSeconds(iv.startSec)} - ${formatSeconds(iv.endSec)}]`);
    }
    lines.push('');
  }

  if (segments.length > 0) {
    lines.push('## 内容切片');
    lines.push('');
    for (const seg of segments) {
      const hasTime = seg.startSec !== null && seg.endSec !== null;
      const rangePrefix = hasTime
        ? `[${formatSeconds(seg.startSec)} - ${formatSeconds(seg.endSec)}] `
        : '';
      const heading = seg.heading || (seg.kind === 'chapter' ? '章节' : '片段');
      lines.push(`### ${rangePrefix}${heading}`);
      lines.push('');
      if (seg.content) {
        lines.push(seg.content.trim());
        lines.push('');
      }
    }
  }

  return `${lines.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd()}\n`;
}

function parseFrontmatter(markdown) {
  const match = markdown.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!match) return { frontmatter: {}, body: markdown };

  const rawYaml = match[1];
  const body = markdown.slice(match[0].length);
  const frontmatter = {};
  let currentListKey = null;

  for (const rawLine of rawYaml.split(/\r?\n/)) {
    const line = rawLine.trimEnd();
    if (!line.trim() || line.trim().startsWith('#')) continue;

    const listMatch = line.match(/^\s+-\s+(.*)$/);
    if (listMatch && currentListKey) {
      const item = listMatch[1].trim().replace(/^['"]|['"]$/g, '');
      if (item) frontmatter[currentListKey].push(item);
      continue;
    }

    currentListKey = null;
    const kvMatch = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (!kvMatch) continue;
    const key = kvMatch[1].toLowerCase();
    const val = kvMatch[2].trim();

    if (val === '' && key === 'tags') {
      frontmatter[key] = [];
      currentListKey = key;
    } else if (val.startsWith('[') && val.endsWith(']')) {
      const inner = val.slice(1, -1).trim();
      frontmatter[key] = inner
        ? inner
            .split(',')
            .map((s) => s.trim().replace(/^['"]|['"]$/g, ''))
            .filter(Boolean)
        : [];
    } else if (key === 'tags' && val.includes(',')) {
      frontmatter[key] = val
        .split(',')
        .map((s) => s.trim().replace(/^['"]|['"]$/g, ''))
        .filter(Boolean);
    } else {
      frontmatter[key] = val.replace(/^['"]|['"]$/g, '');
    }
  }

  return { frontmatter, body };
}

function splitMarkdownIntoChapters(body) {
  const lines = body.split(/\r?\n/);
  const chapters = [];
  const headingStack = [];
  let currentHeading = '';
  let currentLines = [];
  let inFence = false;
  let fenceChar = '';
  let fenceLen = 0;
  let firstH1 = '';

  const flush = () => {
    const content = currentLines.join('\n').trim();
    if (content) {
      chapters.push({
        heading: currentHeading || '概览',
        content,
        kind: 'chapter',
      });
    }
    currentLines = [];
  };

  for (const line of lines) {
    const fenceMatch = line.match(/^\s*(`{3,}|~{3,})/);
    if (fenceMatch) {
      const marker = fenceMatch[1];
      if (!inFence) {
        inFence = true;
        fenceChar = marker[0];
        fenceLen = marker.length;
      } else if (marker[0] === fenceChar && marker.length >= fenceLen && /^\s*[`~]+\s*$/.test(line)) {
        inFence = false;
      }
      currentLines.push(line);
      continue;
    }

    if (!inFence) {
      const headingMatch = line.match(/^(#{1,3})\s+(.+?)\s*#*\s*$/);
      if (headingMatch) {
        flush();
        const level = headingMatch[1].length;
        const text = headingMatch[2].trim();
        if (level === 1 && !firstH1) firstH1 = text;
        headingStack.length = Math.max(0, level - 1);
        headingStack[level - 1] = text;
        currentHeading = headingStack.filter(Boolean).join(' > ');
        continue;
      }
    }

    currentLines.push(line);
  }
  flush();

  return { chapters, firstH1 };
}

function initSchema(db) {
  db.exec(`
    PRAGMA busy_timeout = 5000;
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS sources (
      source_id TEXT PRIMARY KEY,
      project_key TEXT NOT NULL,
      platform TEXT NOT NULL,
      platform_id TEXT NOT NULL,
      canonical_url TEXT NOT NULL,
      title TEXT NOT NULL DEFAULT '',
      summary TEXT NOT NULL DEFAULT '',
      tags_json TEXT NOT NULL DEFAULT '[]',
      duration_sec REAL,
      watched_json TEXT NOT NULL DEFAULT '[]',
      archive_path TEXT NOT NULL,
      metadata_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS segments (
      segment_id TEXT PRIMARY KEY,
      source_id TEXT NOT NULL,
      heading TEXT NOT NULL DEFAULT '',
      content TEXT NOT NULL DEFAULT '',
      start_sec REAL,
      end_sec REAL,
      tags_json TEXT NOT NULL DEFAULT '[]',
      kind TEXT NOT NULL DEFAULT 'segment',
      updated_at TEXT NOT NULL,
      FOREIGN KEY (source_id) REFERENCES sources(source_id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_sources_platform ON sources(platform);
    CREATE INDEX IF NOT EXISTS idx_segments_source_id ON segments(source_id);

    CREATE VIRTUAL TABLE IF NOT EXISTS segments_fts USING fts5(
      source_id UNINDEXED,
      segment_id UNINDEXED,
      title,
      heading,
      content,
      tags,
      tokenize='trigram'
    );
  `);
}

function mapSourceRow(row) {
  if (!row) return null;
  return {
    sourceId: row.source_id,
    projectKey: row.project_key,
    platform: row.platform,
    platformId: row.platform_id,
    canonicalUrl: row.canonical_url,
    title: row.title,
    summary: row.summary,
    tags: safeJsonParse(row.tags_json, []),
    durationSec: row.duration_sec !== null ? Number(row.duration_sec) : null,
    watchedIntervals: safeJsonParse(row.watched_json, []),
    archivePath: row.archive_path,
    metadata: safeJsonParse(row.metadata_json, {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapSegmentRow(row) {
  return {
    segmentId: row.segment_id,
    sourceId: row.source_id,
    heading: row.heading,
    content: row.content,
    startSec: row.start_sec !== null ? Number(row.start_sec) : null,
    endSec: row.end_sec !== null ? Number(row.end_sec) : null,
    tags: safeJsonParse(row.tags_json, []),
    kind: row.kind,
    updatedAt: row.updated_at,
  };
}

function normalizeSegmentInput(sourceId, raw, index, now) {
  if (!raw || typeof raw !== 'object') {
    throw new TypeError(`Invalid segment at index ${index}`);
  }
  const heading = typeof raw.heading === 'string' ? raw.heading.trim() : '';
  const content = typeof raw.content === 'string' ? raw.content : '';
  const rawStart = raw.startSec ?? raw.start_sec;
  const rawEnd = raw.endSec ?? raw.end_sec;
  const startSec =
    typeof rawStart === 'number' && Number.isFinite(rawStart) && rawStart >= 0
      ? rawStart
      : null;
  const endSec =
    typeof rawEnd === 'number' && Number.isFinite(rawEnd) && rawEnd >= 0
      ? rawEnd
      : null;

  if (startSec !== null && endSec !== null && endSec < startSec) {
    throw new RangeError(`Segment endSec (${endSec}) must be >= startSec (${startSec})`);
  }

  const tags = uniqueStrings(raw.tags || []);
  const kind = typeof raw.kind === 'string' && raw.kind.trim() ? raw.kind.trim() : 'segment';

  let segmentId;
  if (typeof raw.segmentId === 'string' && raw.segmentId.trim()) {
    const id = raw.segmentId.trim();
    segmentId = id.startsWith(`${sourceId}#`) ? id : `${sourceId}#${id}`;
  } else {
    const hash = crypto
      .createHash('sha256')
      .update(`${sourceId}|${heading}|${startSec ?? ''}|${endSec ?? ''}|${content.slice(0, 200)}`)
      .digest('hex')
      .slice(0, 16);
    segmentId = `${sourceId}#${hash}`;
  }

  return {
    segmentId,
    sourceId,
    heading,
    content,
    startSec,
    endSec,
    tags,
    kind,
    updatedAt: now,
  };
}

/**
 * Create a project-isolated Media Memory store backed by SQLite FTS5 + Markdown archives.
 */
export function createMediaMemoryStore(options = {}) {
  const baseDir = path.resolve(defaultBaseDir(options));
  const connections = new Map();

  function resolveExistingProjectKey(project) {
    if (typeof project !== 'string') return null;
    const trimmed = project.trim();
    if (!trimmed) return null;
    if (PROJECT_KEY_PATTERN.test(trimmed)) {
      const candidateDir = path.join(baseDir, trimmed);
      try {
        assertInsideDir(baseDir, candidateDir);
        if (fs.existsSync(path.join(candidateDir, 'index.sqlite'))) {
          return trimmed;
        }
      } catch {
        return null;
      }
      return null;
    }
    // Avoid collapsing distinct paths that share the same basename; only match plain short labels
    if (path.isAbsolute(trimmed) || trimmed.includes('/') || trimmed.includes('\\')) {
      return null;
    }
    const savedNames = loadProjectNames();
    const matches = [];
    for (const [key, label] of Object.entries(savedNames)) {
      if (!PROJECT_KEY_PATTERN.test(key)) continue;
      if (String(label || '').trim() !== trimmed) continue;
      const candidateDir = path.join(baseDir, key);
      try {
        assertInsideDir(baseDir, candidateDir);
        if (fs.existsSync(path.join(candidateDir, 'index.sqlite'))) {
          matches.push(key);
        }
      } catch {
        // Ignore invalid key
      }
    }
    return matches.length === 1 ? matches[0] : null;
  }

  const LOCK_STALE_MS = 5000;
  const LOCK_RETRY_MS = 15;
  const LOCK_MAX_ATTEMPTS = 10;
  const lockSleepBuf = new Int32Array(new SharedArrayBuffer(4));

  function loadJsonObjectSafe(filePath) {
    if (!fs.existsSync(filePath)) return {};
    let raw = '';
    try {
      raw = fs.readFileSync(filePath, 'utf8');
    } catch {
      return {};
    }
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch {
      try {
        const backupPath = `${filePath}.corrupt-${Date.now()}.bak`;
        fs.copyFileSync(filePath, backupPath);
      } catch {
        // Non-fatal backup attempt
      }
      return {};
    }
  }

  function updateJsonObjectLocked(filePath, mutator) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const lockPath = `${filePath}.lock`;
    let lockFd = null;
    for (let attempt = 0; attempt < LOCK_MAX_ATTEMPTS; attempt += 1) {
      try {
        lockFd = fs.openSync(lockPath, 'wx');
        break;
      } catch (err) {
        if (!err || err.code !== 'EEXIST') break;
        try {
          const st = fs.statSync(lockPath);
          if (Date.now() - st.mtimeMs > LOCK_STALE_MS) {
            fs.unlinkSync(lockPath);
            continue;
          }
        } catch {
          continue;
        }
        try {
          Atomics.wait(lockSleepBuf, 0, 0, LOCK_RETRY_MS);
        } catch {
          // Ignore wait errors in restricted runtimes
        }
      }
    }
    try {
      const data = loadJsonObjectSafe(filePath);
      const changed = mutator(data);
      if (changed) {
        atomicWriteFile(filePath, `${JSON.stringify(data, null, 2)}\n`);
      }
      return changed;
    } finally {
      if (lockFd !== null) {
        try {
          fs.closeSync(lockFd);
        } catch {
          // Ignore
        }
        try {
          fs.unlinkSync(lockPath);
        } catch {
          // Ignore
        }
      }
    }
  }

  function migrateLegacyFileUrls(db) {
    let rows;
    try {
      rows = db
        .prepare("SELECT source_id, canonical_url FROM sources WHERE platform = 'local' AND canonical_url LIKE 'file://%'")
        .all();
    } catch {
      return 0;
    }
    let migrated = 0;
    let updateStmt = null;
    for (const row of rows) {
      const url = String(row.canonical_url || '');
      let needsMigration = false;
      try {
        const decoded = fileURLToPath(url);
        if (pathToFileURL(decoded).href !== url) {
          needsMigration = true;
        }
      } catch {
        needsMigration = true;
      }
      if (!needsMigration) continue;
      const rawPath = url.replace(/^file:\/\//i, '');
      let expected;
      try {
        expected = canonicalizeSource(rawPath);
      } catch {
        continue;
      }
      if (expected.sourceId === row.source_id && expected.canonicalUrl !== url) {
        if (!updateStmt) {
          updateStmt = db.prepare('UPDATE sources SET canonical_url = ? WHERE source_id = ?');
        }
        updateStmt.run(expected.canonicalUrl, row.source_id);
        migrated += 1;
      }
    }
    return migrated;
  }

  function loadProjectNames() {
    const namesPath = assertInsideDir(baseDir, path.join(baseDir, PROJECT_NAMES_FILENAME));
    return loadJsonObjectSafe(namesPath);
  }

  function loadProjectRoots() {
    const rootsPath = assertInsideDir(baseDir, path.join(baseDir, PROJECT_ROOTS_FILENAME));
    return loadJsonObjectSafe(rootsPath);
  }

  function rememberProjectDisplayName(projectKey, rawProject) {
    if (!projectKey || typeof rawProject !== 'string') return;
    const trimmed = rawProject.trim();
    if (!trimmed || PROJECT_KEY_PATTERN.test(trimmed)) return;
    const normalized = trimmed.replace(/\\/g, '/').replace(/\/+$/, '');
    const parts = normalized.split('/').filter(Boolean);
    const displayName = parts[parts.length - 1] || trimmed;
    if (!displayName || displayName === 'default') return;
    try {
      const namesPath = assertInsideDir(baseDir, path.join(baseDir, PROJECT_NAMES_FILENAME));
      const currentNames = loadJsonObjectSafe(namesPath);
      if (currentNames[projectKey] !== displayName) {
        updateJsonObjectLocked(namesPath, (names) => {
          if (names[projectKey] !== displayName) {
            names[projectKey] = displayName;
            return true;
          }
          return false;
        });
      }
      if (path.isAbsolute(trimmed) && fs.existsSync(trimmed) && fs.statSync(trimmed).isDirectory()) {
        const rootsPath = assertInsideDir(baseDir, path.join(baseDir, PROJECT_ROOTS_FILENAME));
        const resolved = path.resolve(trimmed);
        const currentRoots = loadJsonObjectSafe(rootsPath);
        if (currentRoots[projectKey] !== resolved) {
          updateJsonObjectLocked(rootsPath, (roots) => {
            if (roots[projectKey] !== resolved) {
              roots[projectKey] = resolved;
              return true;
            }
            return false;
          });
        }
      }
    } catch {
      // Non-fatal metadata helper
    }
  }

  function getProjectPaths(project) {
    const projectKey = resolveExistingProjectKey(project) || normalizeProjectKey(project);
    const projectDir = assertInsideDir(baseDir, path.join(baseDir, projectKey));
    const dbPath = assertInsideDir(projectDir, path.join(projectDir, 'index.sqlite'));
    const archivesDir = assertInsideDir(projectDir, path.join(projectDir, 'archives'));
    return { projectKey, projectDir, dbPath, archivesDir };
  }

  function openDb(project, { create = true, readOnly = false } = {}) {
    const paths = getProjectPaths(project);
    if (connections.has(paths.projectKey)) {
      return { ...paths, db: connections.get(paths.projectKey), tempReadOnly: false };
    }
    if (!create && !fs.existsSync(paths.dbPath)) {
      return { ...paths, db: null, tempReadOnly: false };
    }
    if (readOnly) {
      try {
        const roDb = new DatabaseSync(paths.dbPath, { readOnly: true });
        try {
          roDb.exec('PRAGMA busy_timeout = 5000;');
        } catch {
          // Ignore if read-only handle rejects pragma
        }
        return { ...paths, db: roDb, tempReadOnly: true };
      } catch {
        return { ...paths, db: null, tempReadOnly: false };
      }
    }
    fs.mkdirSync(paths.archivesDir, { recursive: true });
    const db = new DatabaseSync(paths.dbPath);
    initSchema(db);
    migrateLegacyFileUrls(db);
    connections.set(paths.projectKey, db);
    return { ...paths, db, tempReadOnly: false };
  }

  function listProjectKeysReadOnly() {
    if (!fs.existsSync(baseDir)) return [];
    const savedNames = loadProjectNames();
    const blindKey = normalizeProjectKey(BLINDBOX_PROJECT);
    let entries;
    try {
      entries = fs.readdirSync(baseDir, { withFileTypes: true });
    } catch {
      return [];
    }
    const items = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (entry.name.startsWith('.')) continue;
      if (!PROJECT_KEY_PATTERN.test(entry.name)) continue;
      if (entry.name === blindKey) continue;
      const dbPath = assertInsideDir(baseDir, path.join(baseDir, entry.name, 'index.sqlite'));
      if (!fs.existsSync(dbPath)) continue;
      let lastUpdatedAt = '';
      try {
        const opened = openDb(entry.name, { create: false, readOnly: true });
        if (opened.db) {
          try {
            const row = opened.db.prepare('SELECT MAX(updated_at) AS max_u FROM sources').get();
            lastUpdatedAt = typeof row?.max_u === 'string' ? row.max_u : '';
          } finally {
            if (opened.tempReadOnly) {
              try {
                opened.db.close();
              } catch {
                // Ignore
              }
            }
          }
        }
      } catch {
        // Skip unreadable database
      }
      items.push({
        projectKey: entry.name,
        label: savedNames[entry.name] || formatProjectLabel(entry.name),
        lastUpdatedAt,
      });
    }
    items.sort((a, b) => (b.lastUpdatedAt || '').localeCompare(a.lastUpdatedAt || '') || a.projectKey.localeCompare(b.projectKey));
    return items;
  }

  function emptyProjectStats(projectKey = null) {
    return {
      projectKey,
      hits: 0,
      avoidedSourceIds: [],
      avoidedCount: 0,
      avoidedVideoSec: 0,
      estimatedTokensSaved: 0,
      lastHitAt: null,
    };
  }

  function loadAllStats() {
    const statsPath = assertInsideDir(baseDir, path.join(baseDir, STATS_FILENAME));
    if (!fs.existsSync(statsPath)) return {};
    const parsed = safeJsonParse(fs.readFileSync(statsPath, 'utf8'), {});
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  }

  function saveAllStats(allStats) {
    try {
      fs.mkdirSync(baseDir, { recursive: true });
      const statsPath = assertInsideDir(baseDir, path.join(baseDir, STATS_FILENAME));
      updateJsonObjectLocked(statsPath, (data) => {
        for (const existingKey of Object.keys(data)) {
          if (!Object.prototype.hasOwnProperty.call(allStats, existingKey)) {
            delete data[existingKey];
          }
        }
        Object.assign(data, allStats);
        return true;
      });
    } catch {
      // Never break core read/search flows if stats persistence fails
    }
  }

  function estimateSavedTokensForSource(db, source, gap) {
    let segChars = 0;
    try {
      const row = db
        .prepare('SELECT COALESCE(SUM(length(content) + length(heading)), 0) AS chars FROM segments WHERE source_id = ?')
        .get(source.sourceId);
      segChars = Number(row?.chars || 0);
    } catch {
      segChars = 0;
    }
    const charEst = segChars > 0 ? Math.round(segChars * 0.65) : 0;
    const coveredSec =
      gap && Array.isArray(gap.coveredIntervals)
        ? gap.coveredIntervals.reduce((acc, iv) => acc + Math.max(0, iv.endSec - iv.startSec), 0)
        : 0;
    const videoEst = coveredSec > 0 ? Math.round((coveredSec / 60) * 180) : 0;
    const base = Math.max(charEst, videoEst, 280);
    return { tokens: Math.min(base, 20000), coveredSec: Math.round(coveredSec) };
  }

  function recordReuseStat({ projectKey, sourceId, avoidedVideoSec = 0, tokensSaved = 0, countAsAvoided = true }) {
    if (!projectKey || projectKey === normalizeProjectKey(BLINDBOX_PROJECT)) return;
    try {
      fs.mkdirSync(baseDir, { recursive: true });
      const statsPath = assertInsideDir(baseDir, path.join(baseDir, STATS_FILENAME));
      updateJsonObjectLocked(statsPath, (allStats) => {
        const cur = allStats[projectKey] && typeof allStats[projectKey] === 'object'
          ? { ...allStats[projectKey] }
          : emptyProjectStats(projectKey);
        cur.hits = Number(cur.hits || 0) + 1;
        const ids = new Set(Array.isArray(cur.avoidedSourceIds) ? cur.avoidedSourceIds : []);
        if (countAsAvoided && sourceId) ids.add(sourceId);
        cur.avoidedSourceIds = Array.from(ids);
        cur.avoidedCount = cur.avoidedSourceIds.length;
        cur.avoidedVideoSec = Number(cur.avoidedVideoSec || 0) + Math.max(0, Math.round(avoidedVideoSec));
        cur.estimatedTokensSaved = Number(cur.estimatedTokensSaved || 0) + Math.max(0, Math.round(tokensSaved));
        cur.lastHitAt = new Date().toISOString();
        allStats[projectKey] = cur;
        return true;
      });
    } catch {
      // Never break core read/search flows if stats persistence fails
    }
  }

  function getStats({ project = null } = {}) {
    const allStats = loadAllStats();
    const blindKey = normalizeProjectKey(BLINDBOX_PROJECT);

    if (project) {
      const key = resolveExistingProjectKey(project) || normalizeProjectKey(project);
      const raw = allStats[key];
      if (!raw || typeof raw !== 'object') return emptyProjectStats(key);
      const ids = Array.isArray(raw.avoidedSourceIds) ? raw.avoidedSourceIds : [];
      return {
        projectKey: key,
        hits: Number(raw.hits || 0),
        avoidedSourceIds: ids,
        avoidedCount: ids.length,
        avoidedVideoSec: Number(raw.avoidedVideoSec || 0),
        estimatedTokensSaved: Number(raw.estimatedTokensSaved || 0),
        lastHitAt: typeof raw.lastHitAt === 'string' ? raw.lastHitAt : null,
      };
    }

    const total = emptyProjectStats(null);
    const seen = new Set();
    for (const [key, raw] of Object.entries(allStats)) {
      if (key === blindKey || !raw || typeof raw !== 'object') continue;
      total.hits += Number(raw.hits || 0);
      total.avoidedVideoSec += Number(raw.avoidedVideoSec || 0);
      total.estimatedTokensSaved += Number(raw.estimatedTokensSaved || 0);
      if (Array.isArray(raw.avoidedSourceIds)) {
        for (const id of raw.avoidedSourceIds) seen.add(`${key}:${id}`);
      }
      if (raw.lastHitAt && (!total.lastHitAt || raw.lastHitAt > total.lastHitAt)) {
        total.lastHitAt = raw.lastHitAt;
      }
    }
    total.avoidedCount = seen.size;
    return total;
  }

  function findSourceRowWithLegacyWeibo(db, canonical, rawUrlOrPath) {
    if (!db || !canonical) return null;
    let row = db.prepare('SELECT * FROM sources WHERE source_id = ?').get(canonical.sourceId);
    if (!row && canonical.platform === 'weibo' && /^https?:\/\//i.test(String(rawUrlOrPath || '').trim())) {
      try {
        const legacyWeb = canonicalizeGenericWebUrl(String(rawUrlOrPath).trim());
        row = db.prepare('SELECT * FROM sources WHERE source_id = ?').get(legacyWeb.sourceId);
      } catch {
        // Ignore malformed fallback
      }
    }
    return row || null;
  }

  function checkSource({
    project,
    urlOrPath,
    requestedRange = null,
    durationSec = null,
    trackStats = true,
    includeOtherProjects = false,
  }) {
    const canonical = canonicalizeSource(urlOrPath);
    const { projectKey, db } = openDb(project, { create: false });

    const effectiveDuration =
      typeof durationSec === 'number' && Number.isFinite(durationSec) && durationSec > 0
        ? durationSec
        : null;

    const buildMissResult = () => {
      const gap =
        canonical.isVideo || requestedRange || effectiveDuration
          ? diffUnwatchedIntervals(requestedRange, [], effectiveDuration)
          : null;
      return {
        projectKey,
        exists: false,
        source: canonical,
        segmentCount: 0,
        watchedIntervals: [],
        gap,
        recommendation: gap ? gap.recommendation : 'fetch_new',
      };
    };

    const row = findSourceRowWithLegacyWeibo(db, canonical, urlOrPath);
    const localSource = row ? mapSourceRow(row) : null;
    const localIsPlaceholder = Boolean(localSource?.metadata?.isPlaceholder);

    if ((!localSource || localIsPlaceholder) && includeOtherProjects && isPublicShareableSource(canonical)) {
      const candidates = listProjectKeysReadOnly();
      for (const p of candidates) {
        if (p.projectKey === projectKey) continue;
        const other = openDb(p.projectKey, { create: false, readOnly: true });
        if (!other.db) continue;
        try {
          const otherRow = other.db
            .prepare('SELECT * FROM sources WHERE source_id = ?')
            .get(canonical.sourceId);
          if (!otherRow) continue;
          const otherSource = mapSourceRow(otherRow);
          if (!isPublicShareableSource(otherSource)) continue;
          const otherCountRow = other.db
            .prepare('SELECT COUNT(*) AS cnt FROM segments WHERE source_id = ?')
            .get(canonical.sourceId);
          const otherSegCount = Number(otherCountRow?.cnt || 0);
          const otherDuration = effectiveDuration ?? otherSource.durationSec;
          let otherGap = null;
          let otherRec = 'reuse_memory';
          if (canonical.isVideo || requestedRange || otherSource.watchedIntervals.length > 0) {
            if (requestedRange || otherDuration) {
              otherGap = diffUnwatchedIntervals(requestedRange, otherSource.watchedIntervals, otherDuration);
              otherRec = otherGap.recommendation;
            } else if (otherSource.watchedIntervals.length > 0) {
              otherRec = 'reuse_memory';
            } else {
              otherRec = otherSegCount > 0 ? 'reuse_memory' : 'fetch_new';
            }
          }
          if (otherRec === 'fetch_new') continue;
          return {
            projectKey,
            crossProject: true,
            matchedProjectKey: p.projectKey,
            matchedProjectLabel: p.label,
            exists: true,
            source: {
              ...otherSource,
              requestedTimeSec: canonical.requestedTimeSec,
            },
            segmentCount: otherSegCount,
            watchedIntervals: otherSource.watchedIntervals,
            gap: otherGap,
            recommendation: otherRec,
          };
        } finally {
          if (other.tempReadOnly) {
            try {
              other.db.close();
            } catch {
              // Ignore
            }
          }
        }
      }
    }

    if (!localSource) {
      return buildMissResult();
    }

    const source = localSource;
    const countRow = db
      .prepare('SELECT COUNT(*) AS cnt FROM segments WHERE source_id = ?')
      .get(source.sourceId);
    const segmentCount = Number(countRow?.cnt || 0);
    const resolvedDuration = effectiveDuration ?? source.durationSec;

    const isPlaceholder = Boolean(source.metadata?.isPlaceholder);
    let gap = null;
    let recommendation = isPlaceholder ? 'fetch_new' : 'reuse_memory';
    if (!isPlaceholder && (canonical.isVideo || requestedRange || source.watchedIntervals.length > 0)) {
      if (requestedRange || resolvedDuration) {
        gap = diffUnwatchedIntervals(requestedRange, source.watchedIntervals, resolvedDuration);
        recommendation = gap.recommendation;
      } else if (source.watchedIntervals.length > 0) {
        recommendation = 'reuse_memory';
      } else {
        recommendation = segmentCount > 0 ? 'reuse_memory' : 'fetch_new';
      }
    }

    if (!isPlaceholder && trackStats && (recommendation === 'reuse_memory' || recommendation === 'inspect_missing_only')) {
      const est = estimateSavedTokensForSource(db, source, gap);
      recordReuseStat({
        projectKey,
        sourceId: source.sourceId,
        avoidedVideoSec: est.coveredSec,
        tokensSaved: est.tokens,
        countAsAvoided: true,
      });
    }

    return {
      projectKey,
      exists: true,
      source: {
        ...source,
        requestedTimeSec: canonical.requestedTimeSec,
      },
      segmentCount,
      watchedIntervals: source.watchedIntervals,
      gap,
      recommendation,
    };
  }

  function saveSource({
    project,
    urlOrPath,
    title,
    summary,
    tags,
    durationSec,
    watchedIntervals,
    segments,
    metadata,
    updatedAt = null,
    mergeSegments = true,
  }) {
    const canonical = canonicalizeSource(urlOrPath);
    const { projectKey, archivesDir, db } = openDb(project, { create: true });
    rememberProjectDisplayName(projectKey, project);
    const now = new Date().toISOString();
    let effectiveUpdatedAt = now;
    if (typeof updatedAt === 'string' && updatedAt.trim()) {
      const parsedMs = Date.parse(updatedAt.trim());
      if (Number.isFinite(parsedMs)) {
        effectiveUpdatedAt = new Date(parsedMs).toISOString();
      }
    }

    let inTx = false;
    db.exec('BEGIN IMMEDIATE');
    inTx = true;
    try {
      const existingRow = findSourceRowWithLegacyWeibo(db, canonical, urlOrPath);
      const existing = mapSourceRow(existingRow);

      // Never let a concurrent scan placeholder overwrite an already-archived real source
      if (metadata && metadata.isPlaceholder === true && existing && !existing.metadata?.isPlaceholder) {
        db.exec('COMMIT');
        inTx = false;
        const existingSegRows = db
          .prepare('SELECT * FROM segments WHERE source_id = ? ORDER BY CASE WHEN start_sec IS NULL THEN 1 ELSE 0 END ASC, start_sec ASC, rowid ASC')
          .all(existing.sourceId);
        return {
          projectKey,
          source: existing,
          segmentsCount: existingSegRows.length,
          archivePath: existing.archivePath,
        };
      }

      const effectiveSourceId = existing?.sourceId || canonical.sourceId;
      const effectivePlatform = existing?.platform || canonical.platform;
      const effectivePlatformId = existing?.platformId || canonical.platformId;
      const effectiveCanonicalUrl = existing?.canonicalUrl || canonical.canonicalUrl;

      const nextTitle =
        typeof title === 'string'
          ? title.trim()
          : existing?.title || canonical.localPath
            ? existing?.title || path.basename(canonical.localPath)
            : '';
      const nextSummary = typeof summary === 'string' ? summary.trim() : existing?.summary || '';
      const nextTags = uniqueStrings([...(existing?.tags || []), ...(Array.isArray(tags) ? tags : [])]);

      let nextDuration = existing?.durationSec ?? null;
      if (typeof durationSec === 'number' && Number.isFinite(durationSec) && durationSec > 0) {
        nextDuration = durationSec;
      }

      const nextWatched = mergeIntervals(
        [...(existing?.watchedIntervals || []), ...(Array.isArray(watchedIntervals) ? watchedIntervals : [])],
        1
      );

      const nextMetadata = {
        ...(existing?.metadata || {}),
        ...(metadata && typeof metadata === 'object' && !Array.isArray(metadata) ? metadata : {}),
      };
      if (canonical.isImage && !nextMetadata.localMediaType) {
        nextMetadata.localMediaType = 'image';
      }
      // Clear placeholder flag once a real save provides non-placeholder content
      if (existing?.metadata?.isPlaceholder && !(metadata && metadata.isPlaceholder === true)) {
        delete nextMetadata.isPlaceholder;
      }

      const archiveFile = assertInsideDir(
        archivesDir,
        path.join(archivesDir, safeArchiveFilename(effectiveSourceId))
      );

      const createdAt = existing?.createdAt || effectiveUpdatedAt;

      db.prepare(`
        INSERT INTO sources (
          source_id, project_key, platform, platform_id, canonical_url,
          title, summary, tags_json, duration_sec, watched_json,
          archive_path, metadata_json, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(source_id) DO UPDATE SET
          title = excluded.title,
          summary = excluded.summary,
          tags_json = excluded.tags_json,
          duration_sec = excluded.duration_sec,
          watched_json = excluded.watched_json,
          archive_path = excluded.archive_path,
          metadata_json = excluded.metadata_json,
          updated_at = excluded.updated_at
      `).run(
        effectiveSourceId,
        projectKey,
        effectivePlatform,
        effectivePlatformId,
        effectiveCanonicalUrl,
        nextTitle,
        nextSummary,
        JSON.stringify(nextTags),
        nextDuration,
        JSON.stringify(nextWatched),
        archiveFile,
        JSON.stringify(nextMetadata),
        createdAt,
        effectiveUpdatedAt
      );

      if (Array.isArray(segments)) {
        if (!mergeSegments) {
          db.prepare('DELETE FROM segments WHERE source_id = ?').run(effectiveSourceId);
        }
        const upsertSeg = db.prepare(`
          INSERT INTO segments (
            segment_id, source_id, heading, content, start_sec, end_sec,
            tags_json, kind, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(segment_id) DO UPDATE SET
            heading = excluded.heading,
            content = excluded.content,
            start_sec = excluded.start_sec,
            end_sec = excluded.end_sec,
            tags_json = excluded.tags_json,
            kind = excluded.kind,
            updated_at = excluded.updated_at
        `);
        segments.forEach((rawSeg, idx) => {
          const seg = normalizeSegmentInput(effectiveSourceId, rawSeg, idx, now);
          upsertSeg.run(
            seg.segmentId,
            seg.sourceId,
            seg.heading,
            seg.content,
            seg.startSec,
            seg.endSec,
            JSON.stringify(seg.tags),
            seg.kind,
            seg.updatedAt
          );
        });
      }

      const finalSegRows = db
        .prepare(`
          SELECT * FROM segments
          WHERE source_id = ?
          ORDER BY
            CASE WHEN start_sec IS NULL THEN 1 ELSE 0 END ASC,
            start_sec ASC,
            rowid ASC
        `)
        .all(effectiveSourceId);
      const finalSegments = finalSegRows.map(mapSegmentRow);

      // Rebuild FTS5 entries for this source so title/tag updates are always consistent
      db.prepare('DELETE FROM segments_fts WHERE source_id = ?').run(effectiveSourceId);
      const insertFts = db.prepare(`
        INSERT INTO segments_fts (source_id, segment_id, title, heading, content, tags)
        VALUES (?, ?, ?, ?, ?, ?)
      `);
      const sourceTagsText = nextTags.join(' ');
      if (finalSegments.length > 0) {
        for (const seg of finalSegments) {
          const mergedTags = uniqueStrings([...nextTags, ...seg.tags]).join(' ');
          insertFts.run(
            effectiveSourceId,
            seg.segmentId,
            nextTitle,
            seg.heading,
            seg.content,
            mergedTags
          );
        }
      } else if (nextTitle || nextSummary || sourceTagsText) {
        insertFts.run(
          effectiveSourceId,
          '',
          nextTitle,
          '',
          nextSummary,
          sourceTagsText
        );
      }

      db.exec('COMMIT');
      inTx = false;

      const sourceRecord = {
        sourceId: effectiveSourceId,
        projectKey,
        platform: effectivePlatform,
        platformId: effectivePlatformId,
        canonicalUrl: effectiveCanonicalUrl,
        title: nextTitle,
        summary: nextSummary,
        tags: nextTags,
        durationSec: nextDuration,
        watchedIntervals: nextWatched,
        archivePath: archiveFile,
        metadata: nextMetadata,
        createdAt,
        updatedAt: effectiveUpdatedAt,
      };

      const md = formatArchiveMarkdown({
        source: sourceRecord,
        watchedIntervals: nextWatched,
        segments: finalSegments,
      });
      atomicWriteFile(archiveFile, md);

      return {
        projectKey,
        source: sourceRecord,
        segmentCount: finalSegments.length,
        archivePath: archiveFile,
        watchedIntervals: nextWatched,
      };
    } catch (err) {
      if (inTx) {
        try {
          db.exec('ROLLBACK');
        } catch {
          // Ignore rollback failure if SQLite already rolled back
        }
      }
      throw err;
    }
  }

  function searchSingleProject({
    project,
    query,
    maxLimit,
    platformFilter,
    tokens,
    trackStats,
    publicOnly = false,
    readOnly = false,
  }) {
    const opened = openDb(project, { create: false, readOnly });
    const { projectKey, db, tempReadOnly } = opened;
    if (!db) {
      return { projectKey, query: query.trim(), mode: 'empty', results: [] };
    }
    const candidateLimit = publicOnly ? Math.max(maxLimit * 4, 40) : maxLimit;
    const allTrigramEligible = tokens.every((t) => Array.from(t).length >= 3);

    try {
      const runLikeSearch = () => {
        const clauses = [];
        const params = [];

        if (platformFilter) {
          clauses.push('s.platform = ?');
          params.push(platformFilter);
        }
        if (publicOnly) {
          clauses.push("s.platform NOT IN ('local', 'doc')");
        }

        for (const tok of tokens) {
          const pattern = `%${escapeLike(tok.toLowerCase())}%`;
          clauses.push(`(
            lower(s.title) LIKE ? ESCAPE '\\' OR
            lower(COALESCE(seg.heading, '')) LIKE ? ESCAPE '\\' OR
            lower(COALESCE(seg.content, s.summary)) LIKE ? ESCAPE '\\' OR
            lower(s.tags_json) LIKE ? ESCAPE '\\' OR
            lower(COALESCE(seg.tags_json, '')) LIKE ? ESCAPE '\\'
          )`);
          params.push(pattern, pattern, pattern, pattern, pattern);
        }

        const sql = `
          SELECT
            s.source_id,
            s.platform,
            s.canonical_url,
            s.title,
            s.summary,
            s.tags_json AS source_tags_json,
            s.metadata_json AS source_metadata_json,
            s.archive_path,
            seg.segment_id,
            seg.heading,
            seg.content,
            seg.start_sec,
            seg.end_sec,
            seg.tags_json AS seg_tags_json,
            seg.kind
          FROM sources s
          LEFT JOIN segments seg ON seg.source_id = s.source_id
          WHERE ${clauses.join(' AND ')}
          LIMIT 200
        `;

        const rows = db.prepare(sql).all(...params);
        const ranked = rows.map((row) => {
          const sourceTags = safeJsonParse(row.source_tags_json, []);
          const segTags = safeJsonParse(row.seg_tags_json, []);
          const meta = safeJsonParse(row.source_metadata_json, {});
          const combinedTags = uniqueStrings([...sourceTags, ...segTags]);
          const content = row.content ?? row.summary ?? '';
          const heading = row.heading ?? '';
          const score = computeRelevanceScore(
            {
              title: row.title,
              heading,
              content,
              tagsText: combinedTags.join(' '),
            },
            tokens,
            query
          );
          return {
            sourceId: row.source_id,
            platform: row.platform,
            canonicalUrl: row.canonical_url,
            title: row.title,
            archivePath: row.archive_path,
            segmentId: row.segment_id || null,
            heading,
            content,
            snippet: buildSnippet(content || heading || row.title, tokens),
            startSec: row.start_sec !== null && row.start_sec !== undefined ? Number(row.start_sec) : null,
            endSec: row.end_sec !== null && row.end_sec !== undefined ? Number(row.end_sec) : null,
            tags: combinedTags,
            kind: row.kind || 'summary',
            isPlaceholder: Boolean(meta?.isPlaceholder),
            archivedFromDoc: Boolean(meta?.archivedFromDoc),
            metadata: meta,
            score,
          };
        });

        ranked.sort((a, b) => b.score - a.score || a.sourceId.localeCompare(b.sourceId));
        const filtered = publicOnly ? ranked.filter((r) => isPublicShareableSource(r)) : ranked;
        const sliced = filtered.slice(0, maxLimit);
        if (trackStats && sliced.length > 0) {
          const hitChars = sliced.reduce((acc, r) => acc + String(r.content || '').length, 0);
          const estTokens = Math.min(4000, Math.max(120, Math.round(hitChars * 0.4)));
          recordReuseStat({
            projectKey,
            sourceId: sliced[0].sourceId,
            avoidedVideoSec: 0,
            tokensSaved: estTokens,
            countAsAvoided: false,
          });
        }
        return {
          projectKey,
          query: query.trim(),
          mode: 'like',
          results: sliced,
        };
      };

      if (allTrigramEligible) {
        try {
          const matchExpr = tokens.map(escapeFtsToken).join(' AND ');
          const params = [matchExpr];
          const extraClauses = [];
          if (platformFilter) {
            extraClauses.push('AND s.platform = ?');
            params.push(platformFilter);
          }
          if (publicOnly) {
            extraClauses.push("AND s.platform NOT IN ('local', 'doc')");
          }
          params.push(candidateLimit);

          const sql = `
            SELECT
              s.source_id,
              s.platform,
              s.canonical_url,
              s.title,
              s.summary,
              s.tags_json AS source_tags_json,
              s.metadata_json AS source_metadata_json,
              s.archive_path,
              seg.segment_id,
              seg.heading,
              seg.content,
              seg.start_sec,
              seg.end_sec,
              seg.tags_json AS seg_tags_json,
              seg.kind,
              bm25(segments_fts, 0, 0, 4.0, 3.0, 1.0, 2.0) AS rank_score
            FROM segments_fts
            JOIN sources s ON s.source_id = segments_fts.source_id
            LEFT JOIN segments seg ON seg.segment_id = segments_fts.segment_id
            WHERE segments_fts MATCH ?
            ${extraClauses.join(' ')}
            ORDER BY rank_score ASC
            LIMIT ?
          `;

          const rows = db.prepare(sql).all(...params);
          const mapped = rows.map((row) => {
            const sourceTags = safeJsonParse(row.source_tags_json, []);
            const segTags = safeJsonParse(row.seg_tags_json, []);
            const meta = safeJsonParse(row.source_metadata_json, {});
            const combinedTags = uniqueStrings([...sourceTags, ...segTags]);
            const content = row.content ?? row.summary ?? '';
            const heading = row.heading ?? '';
            const score = Number((-Number(row.rank_score || 0)).toFixed(4));
            return {
              sourceId: row.source_id,
              platform: row.platform,
              canonicalUrl: row.canonical_url,
              title: row.title,
              archivePath: row.archive_path,
              segmentId: row.segment_id || null,
              heading,
              content,
              snippet: buildSnippet(content || heading || row.title, tokens),
              startSec: row.start_sec !== null && row.start_sec !== undefined ? Number(row.start_sec) : null,
              endSec: row.end_sec !== null && row.end_sec !== undefined ? Number(row.end_sec) : null,
              tags: combinedTags,
              kind: row.kind || 'summary',
              isPlaceholder: Boolean(meta?.isPlaceholder),
              archivedFromDoc: Boolean(meta?.archivedFromDoc),
              metadata: meta,
              score,
            };
          });
          const results = (publicOnly ? mapped.filter((r) => isPublicShareableSource(r)) : mapped).slice(0, maxLimit);

          if (trackStats && results.length > 0) {
            const hitChars = results.reduce((acc, r) => acc + String(r.content || '').length, 0);
            const estTokens = Math.min(4000, Math.max(120, Math.round(hitChars * 0.4)));
            recordReuseStat({
              projectKey,
              sourceId: results[0].sourceId,
              avoidedVideoSec: 0,
              tokensSaved: estTokens,
              countAsAvoided: false,
            });
          }
          return {
            projectKey,
            query: query.trim(),
            mode: 'fts5',
            results,
          };
        } catch {
          return runLikeSearch();
        }
      }

      return runLikeSearch();
    } finally {
      if (tempReadOnly) {
        try {
          db.close();
        } catch {
          // Ignore
        }
      }
    }
  }

  function stripInternalSearchMeta(items) {
    return items.map(({ isPlaceholder: _ignoredPh, archivedFromDoc: _ignoredDoc, metadata: _ignoredMeta, ...rest }) => rest);
  }

  function search({
    project,
    query,
    limit = 10,
    platform = null,
    trackStats = true,
    includeOtherProjects = false,
  }) {
    if (typeof query !== 'string' || !query.trim()) {
      return {
        projectKey: resolveExistingProjectKey(project) || normalizeProjectKey(project),
        query: '',
        mode: 'empty',
        results: [],
      };
    }
    const maxLimit = Math.max(1, Math.min(100, Number.isInteger(limit) ? limit : 10));
    const tokens = query.trim().split(/\s+/).filter(Boolean);
    const platformFilter = typeof platform === 'string' && platform.trim() ? platform.trim().toLowerCase() : null;

    const primary = searchSingleProject({ project, query, maxLimit, platformFilter, tokens, trackStats });
    if (!includeOtherProjects) {
      return { ...primary, results: stripInternalSearchMeta(primary.results) };
    }

    const seenSourceIds = new Set(primary.results.map((r) => r.sourceId));
    const merged = [...primary.results];
    const remaining = Math.max(0, maxLimit - merged.length);
    if (remaining > 0) {
      const otherHits = [];
      for (const p of listProjectKeysReadOnly()) {
        if (p.projectKey === primary.projectKey) continue;
        const hit = searchSingleProject({
          project: p.projectKey,
          query,
          maxLimit: Math.min(remaining * 2, 20),
          platformFilter,
          tokens,
          trackStats: false,
          publicOnly: true,
          readOnly: true,
        });
        for (const r of hit.results) {
          if (seenSourceIds.has(r.sourceId)) continue;
          otherHits.push({
            ...r,
            crossProject: true,
            sourceProjectKey: p.projectKey,
            sourceProjectLabel: p.label,
          });
        }
      }
      otherHits.sort((a, b) => b.score - a.score || a.sourceId.localeCompare(b.sourceId));
      for (const item of otherHits) {
        if (seenSourceIds.has(item.sourceId)) continue;
        seenSourceIds.add(item.sourceId);
        merged.push(item);
        if (merged.length >= maxLimit) break;
      }
    }

    return {
      ...primary,
      mode: primary.mode === 'empty' && merged.length > 0 ? 'cross_project' : primary.mode,
      crossProjectIncluded: true,
      results: stripInternalSearchMeta(merged),
    };
  }

  function getSegments({ project, urlOrPath = null, sourceId = null, startSec = null, endSec = null }) {
    let targetSourceId = typeof sourceId === 'string' && sourceId.trim() ? sourceId.trim() : null;
    let parsedCanonical = null;
    if (!targetSourceId && urlOrPath) {
      parsedCanonical = canonicalizeSource(urlOrPath);
      targetSourceId = parsedCanonical.sourceId;
    }
    if (!targetSourceId) {
      throw new TypeError('Either urlOrPath or sourceId is required');
    }

    const { projectKey, db } = openDb(project, { create: false });
    if (!db) {
      return { projectKey, found: false, source: null, segments: [] };
    }

    const sourceRow = parsedCanonical
      ? findSourceRowWithLegacyWeibo(db, parsedCanonical, urlOrPath)
      : db.prepare('SELECT * FROM sources WHERE source_id = ?').get(targetSourceId);
    if (!sourceRow) {
      return { projectKey, found: false, source: null, segments: [] };
    }
    targetSourceId = sourceRow.source_id;

    const rows = db
      .prepare(`
        SELECT * FROM segments
        WHERE source_id = ?
        ORDER BY
          CASE WHEN start_sec IS NULL THEN 1 ELSE 0 END ASC,
          start_sec ASC,
          rowid ASC
      `)
      .all(targetSourceId);

    const hasStart = typeof startSec === 'number' && Number.isFinite(startSec);
    const hasEnd = typeof endSec === 'number' && Number.isFinite(endSec);

    let segments = rows.map(mapSegmentRow);
    if (hasStart || hasEnd) {
      segments = segments.filter((seg) => {
        if (seg.startSec === null || seg.endSec === null) return false;
        if (seg.startSec === seg.endSec) {
          if (hasStart && seg.startSec < startSec) return false;
          if (hasEnd && seg.startSec > endSec) return false;
          return true;
        }
        if (hasStart && seg.endSec <= startSec) return false;
        if (hasEnd && seg.startSec >= endSec) return false;
        return true;
      });
    }

    return {
      projectKey,
      found: true,
      source: mapSourceRow(sourceRow),
      segments,
    };
  }

  function listSources({ project, platform = null, limit = 50 }) {
    const maxLimit = Math.max(1, Math.min(500, Number.isInteger(limit) ? limit : 50));
    const { projectKey, db } = openDb(project, { create: false });
    if (!db) {
      return { projectKey, sources: [] };
    }

    const platformFilter = typeof platform === 'string' && platform.trim() ? platform.trim().toLowerCase() : null;
    const rows = platformFilter
      ? db
          .prepare(`
            SELECT s.*, (SELECT COUNT(*) FROM segments seg WHERE seg.source_id = s.source_id) AS segment_count
            FROM sources s
            WHERE s.platform = ?
            ORDER BY s.updated_at DESC
            LIMIT ?
          `)
          .all(platformFilter, maxLimit)
      : db
          .prepare(`
            SELECT s.*, (SELECT COUNT(*) FROM segments seg WHERE seg.source_id = s.source_id) AS segment_count
            FROM sources s
            ORDER BY s.updated_at DESC
            LIMIT ?
          `)
          .all(maxLimit);

    return {
      projectKey,
      sources: rows.map((row) => ({
        ...mapSourceRow(row),
        segmentCount: Number(row.segment_count || 0),
      })),
    };
  }

  function ingestLocalMarkdown({ project, filePath, title = null, tags = [] }) {
    if (typeof filePath !== 'string' || !filePath.trim()) {
      throw new TypeError('filePath must be a non-empty string');
    }
    const resolved = path.resolve(filePath);
    if (!fs.existsSync(resolved)) {
      throw new Error(`Markdown file not found: ${resolved}`);
    }
    const stat = fs.statSync(resolved);
    if (!stat.isFile()) {
      throw new Error(`Markdown file not found: ${resolved}`);
    }
    const sourceMtime = stat.mtime.toISOString();

    const raw = fs.readFileSync(resolved, 'utf8');
    const { frontmatter, body } = parseFrontmatter(raw);
    const { chapters, firstH1 } = splitMarkdownIntoChapters(body);

    const fmTitle = typeof frontmatter.title === 'string' ? frontmatter.title.trim() : '';
    const fmSummary = typeof frontmatter.summary === 'string' ? frontmatter.summary.trim() : '';
    const fmTags = Array.isArray(frontmatter.tags)
      ? frontmatter.tags
      : typeof frontmatter.tags === 'string'
        ? [frontmatter.tags]
        : [];

    const finalTitle =
      (typeof title === 'string' && title.trim()) ||
      fmTitle ||
      firstH1 ||
      path.basename(resolved, path.extname(resolved));

    const finalTags = uniqueStrings([...fmTags, ...(Array.isArray(tags) ? tags : [])]);

    const summary =
      fmSummary ||
      (chapters[0]?.content ? chapters[0].content.replace(/\s+/g, ' ').slice(0, 200) : '');

    return saveSource({
      project,
      urlOrPath: resolved,
      title: finalTitle,
      summary,
      tags: finalTags,
      segments: chapters,
      metadata: {
        ingestedFrom: resolved,
        chapterCount: chapters.length,
        sourceMtime,
      },
      updatedAt: sourceMtime,
      mergeSegments: false,
    });
  }

  function listProjects() {
    if (!fs.existsSync(baseDir)) {
      return { baseDir, projects: [] };
    }
    const entries = fs.readdirSync(baseDir, { withFileTypes: true });
    const savedNames = loadProjectNames();
    const savedRoots = loadProjectRoots();
    const projects = [];
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
      const projectKey = entry.name;
      if (!PROJECT_KEY_PATTERN.test(projectKey)) continue;
      const { dbPath } = getProjectPaths(projectKey);
      if (!fs.existsSync(dbPath)) continue;
      let summaryRow;
      let segRow;
      let allSourceRows;
      try {
        const { db } = openDb(projectKey, { create: false });
        if (!db) continue;
        summaryRow = db
          .prepare(`
            SELECT
              COUNT(*) AS source_count,
              MAX(updated_at) AS last_updated_at
            FROM sources
          `)
          .get();
        segRow = db.prepare('SELECT COUNT(*) AS segment_count FROM segments').get();
        allSourceRows = db
          .prepare('SELECT platform, canonical_url, duration_sec, watched_json, metadata_json FROM sources')
          .all();
      } catch {
        continue;
      }
      let videoCount = 0;
      let webCount = 0;
      let imageCount = 0;
      let docCount = 0;
      for (const sr of allSourceRows) {
        const cat = classifySourceCategory({
          platform: sr.platform,
          canonicalUrl: sr.canonical_url,
          durationSec: sr.duration_sec !== null ? Number(sr.duration_sec) : null,
          watchedIntervals: safeJsonParse(sr.watched_json, []),
          metadata: safeJsonParse(sr.metadata_json, {}),
        });
        if (cat === 'video') videoCount += 1;
        else if (cat === 'web') webCount += 1;
        else if (cat === 'image') imageCount += 1;
        else docCount += 1;
      }
      projects.push({
        projectKey,
        label: savedNames[projectKey] || formatProjectLabel(projectKey),
        rootPath: savedRoots[projectKey] || null,
        sourceCount: Number(summaryRow?.source_count || 0),
        segmentCount: Number(segRow?.segment_count || 0),
        videoCount,
        webCount,
        imageCount,
        docCount,
        lastUpdatedAt: summaryRow?.last_updated_at || null,
        isBlindBox: projectKey === normalizeProjectKey(BLINDBOX_PROJECT),
      });
    }
    projects.sort((a, b) => {
      if (a.isBlindBox !== b.isBlindBox) return a.isBlindBox ? 1 : -1;
      const tA = a.lastUpdatedAt || '';
      const tB = b.lastUpdatedAt || '';
      if (tA !== tB) return tB.localeCompare(tA);
      return a.projectKey.localeCompare(b.projectKey);
    });
    return { baseDir, projects };
  }

  function listSourcesForBoard({ project, query = '', category = 'all', limit = 100 }) {
    const maxLimit = Math.max(1, Math.min(500, Number.isInteger(limit) ? limit : 100));
    const normalizedCategory =
      typeof category === 'string' && ['all', 'video', 'web', 'image', 'doc'].includes(category)
        ? category
        : 'all';
    const trimmedQuery = typeof query === 'string' ? query.trim() : '';

    const { projectKey, db } = openDb(project, { create: false });
    if (!db) {
      return {
        projectKey,
        query: trimmedQuery,
        category: normalizedCategory,
        mode: 'empty',
        counts: { all: 0, video: 0, web: 0, image: 0, doc: 0 },
        sources: [],
      };
    }

    const baseResult = listSources({ project: projectKey, limit: 500 });
    const enrichedAll = baseResult.sources.map((src) => ({
      ...src,
      category: classifySourceCategory(src),
      timeline: classifySourceCategory(src) === 'video' ? buildSourceTimeline(src) : null,
    }));

    const counts = { all: enrichedAll.length, video: 0, web: 0, image: 0, doc: 0 };
    for (const item of enrichedAll) {
      counts[item.category] += 1;
    }

    let searchMode = 'list';
    let filtered = enrichedAll;
    if (trimmedQuery) {
      const hit = search({ project: projectKey, query: trimmedQuery, limit: 100, trackStats: false });
      searchMode = hit.mode;
      const bestBySource = new Map();
      for (const r of hit.results) {
        const prev = bestBySource.get(r.sourceId);
        if (!prev || r.score > prev.score) {
          bestBySource.set(r.sourceId, r);
        }
      }
      filtered = enrichedAll
        .filter((item) => bestBySource.has(item.sourceId))
        .map((item) => {
          const match = bestBySource.get(item.sourceId);
          return {
            ...item,
            matchSnippet: match.snippet || '',
            matchHeading: match.heading || '',
            matchScore: match.score || 0,
          };
        })
        .sort((a, b) => b.matchScore - a.matchScore || b.updatedAt.localeCompare(a.updatedAt));
    }

    if (normalizedCategory !== 'all') {
      filtered = filtered.filter((item) => item.category === normalizedCategory);
    }

    return {
      projectKey,
      query: trimmedQuery,
      category: normalizedCategory,
      mode: searchMode,
      counts,
      sources: filtered.slice(0, maxLimit),
    };
  }

  function getSourceDetail({ project, sourceId }) {
    if (typeof sourceId !== 'string' || !sourceId.trim()) {
      throw new TypeError('sourceId must be a non-empty string');
    }
    const { projectKey, archivesDir, db } = openDb(project, { create: false });
    if (!db) {
      return { projectKey, found: false, source: null, segments: [], archiveMarkdown: '', timeline: null };
    }
    const detail = getSegments({ project: projectKey, sourceId: sourceId.trim() });
    if (!detail.found) {
      return { projectKey, found: false, source: null, segments: [], archiveMarkdown: '', timeline: null };
    }
    const category = classifySourceCategory(detail.source);
    const timeline = category === 'video' ? buildSourceTimeline(detail.source) : null;
    let archiveMarkdown = '';
    try {
      const safePath = assertInsideDir(archivesDir, detail.source.archivePath);
      if (fs.existsSync(safePath)) {
        archiveMarkdown = fs.readFileSync(safePath, 'utf8');
      }
    } catch {
      archiveMarkdown = '';
    }
    if (!archiveMarkdown) {
      archiveMarkdown = formatArchiveMarkdown({
        source: detail.source,
        watchedIntervals: detail.source.watchedIntervals,
        segments: detail.segments,
      });
    }
    return {
      projectKey,
      found: true,
      source: {
        ...detail.source,
        category,
        segmentCount: detail.segments.length,
      },
      segments: detail.segments,
      archiveMarkdown,
      timeline,
    };
  }

  function updateSource({ project, sourceId, title, summary, tags }) {
    if (typeof sourceId !== 'string' || !sourceId.trim()) {
      throw new TypeError('sourceId must be a non-empty string');
    }
    const targetSourceId = sourceId.trim();
    const { projectKey, archivesDir, db } = openDb(project, { create: false });
    if (!db) {
      throw new Error(`Project not found: ${projectKey}`);
    }
    const existingRow = db.prepare('SELECT * FROM sources WHERE source_id = ?').get(targetSourceId);
    const existing = mapSourceRow(existingRow);
    if (!existing) {
      throw new Error(`Source not found: ${targetSourceId}`);
    }

    const now = new Date().toISOString();
    const nextTitle = typeof title === 'string' ? title.trim() : existing.title;
    const nextSummary = typeof summary === 'string' ? summary.trim() : existing.summary;
    const nextTags = Array.isArray(tags) ? uniqueStrings(tags) : existing.tags;
    const archiveFile = assertInsideDir(
      archivesDir,
      path.join(archivesDir, safeArchiveFilename(targetSourceId))
    );

    let inTx = false;
    db.exec('BEGIN IMMEDIATE');
    inTx = true;
    try {
      db.prepare(`
        UPDATE sources
        SET title = ?, summary = ?, tags_json = ?, archive_path = ?, updated_at = ?
        WHERE source_id = ?
      `).run(nextTitle, nextSummary, JSON.stringify(nextTags), archiveFile, now, targetSourceId);

      const finalSegRows = db
        .prepare(`
          SELECT * FROM segments
          WHERE source_id = ?
          ORDER BY
            CASE WHEN start_sec IS NULL THEN 1 ELSE 0 END ASC,
            start_sec ASC,
            rowid ASC
        `)
        .all(targetSourceId);
      const finalSegments = finalSegRows.map(mapSegmentRow);

      db.prepare('DELETE FROM segments_fts WHERE source_id = ?').run(targetSourceId);
      const insertFts = db.prepare(`
        INSERT INTO segments_fts (source_id, segment_id, title, heading, content, tags)
        VALUES (?, ?, ?, ?, ?, ?)
      `);
      const sourceTagsText = nextTags.join(' ');
      if (finalSegments.length > 0) {
        for (const seg of finalSegments) {
          const mergedTags = uniqueStrings([...nextTags, ...seg.tags]).join(' ');
          insertFts.run(
            targetSourceId,
            seg.segmentId,
            nextTitle,
            seg.heading,
            seg.content,
            mergedTags
          );
        }
      } else if (nextTitle || nextSummary || sourceTagsText) {
        insertFts.run(targetSourceId, '', nextTitle, '', nextSummary, sourceTagsText);
      }

      db.exec('COMMIT');
      inTx = false;

      const updatedSource = {
        ...existing,
        title: nextTitle,
        summary: nextSummary,
        tags: nextTags,
        archivePath: archiveFile,
        updatedAt: now,
      };
      const md = formatArchiveMarkdown({
        source: updatedSource,
        watchedIntervals: updatedSource.watchedIntervals,
        segments: finalSegments,
      });
      atomicWriteFile(archiveFile, md);

      return getSourceDetail({ project: projectKey, sourceId: targetSourceId });
    } catch (err) {
      if (inTx) {
        try {
          db.exec('ROLLBACK');
        } catch {
          // Ignore rollback failure if SQLite already rolled back
        }
      }
      throw err;
    }
  }

  function deleteSource({ project, sourceId }) {
    if (typeof sourceId !== 'string' || !sourceId.trim()) {
      throw new TypeError('sourceId must be a non-empty string');
    }
    const targetSourceId = sourceId.trim();
    const { projectKey, archivesDir, db } = openDb(project, { create: false });
    if (!db) {
      return { projectKey, deleted: false, sourceId: targetSourceId };
    }
    const existingRow = db.prepare('SELECT * FROM sources WHERE source_id = ?').get(targetSourceId);
    if (!existingRow) {
      return { projectKey, deleted: false, sourceId: targetSourceId };
    }
    const archivePath = existingRow.archive_path;

    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare('DELETE FROM segments_fts WHERE source_id = ?').run(targetSourceId);
      db.prepare('DELETE FROM sources WHERE source_id = ?').run(targetSourceId);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    let archiveRemoved = false;
    if (archivePath) {
      try {
        const safePath = assertInsideDir(archivesDir, archivePath);
        if (fs.existsSync(safePath)) {
          fs.unlinkSync(safePath);
          archiveRemoved = true;
        }
      } catch {
        archiveRemoved = false;
      }
    }

    return { projectKey, deleted: true, sourceId: targetSourceId, archiveRemoved };
  }

  function getUiPreferences() {
    const prefsPath = assertInsideDir(baseDir, path.join(baseDir, UI_PREFS_FILENAME));
    if (!fs.existsSync(prefsPath)) {
      return sanitizeUiPreferences(DEFAULT_UI_PREFERENCES);
    }
    const raw = safeJsonParse(fs.readFileSync(prefsPath, 'utf8'), {});
    return sanitizeUiPreferences(raw);
  }

  function setUiPreferences({ theme, lang, tourCompleted } = {}) {
    if (theme !== undefined && (typeof theme !== 'string' || !VALID_THEMES.includes(theme))) {
      throw new TypeError(`Invalid theme "${theme}". Expected one of: ${VALID_THEMES.join(', ')}`);
    }
    if (lang !== undefined && (typeof lang !== 'string' || !VALID_LANGS.includes(lang))) {
      throw new TypeError(`Invalid lang "${lang}". Expected one of: ${VALID_LANGS.join(', ')}`);
    }
    if (tourCompleted !== undefined && typeof tourCompleted !== 'boolean') {
      throw new TypeError(`Invalid tourCompleted "${tourCompleted}". Expected boolean.`);
    }
    fs.mkdirSync(baseDir, { recursive: true });
    const prefsPath = assertInsideDir(baseDir, path.join(baseDir, UI_PREFS_FILENAME));
    let savedPrefs = sanitizeUiPreferences(DEFAULT_UI_PREFERENCES);
    updateJsonObjectLocked(prefsPath, (raw) => {
      const current = sanitizeUiPreferences(raw);
      const nextTheme = theme !== undefined ? theme : current.theme;
      const nextLang = lang !== undefined ? lang : current.lang;
      const nextTourCompleted = tourCompleted !== undefined ? tourCompleted : current.tourCompleted;
      const updatedAt = new Date().toISOString();
      raw.theme = nextTheme;
      raw.lang = nextLang;
      raw.tourCompleted = nextTourCompleted;
      raw.updatedAt = updatedAt;
      savedPrefs = sanitizeUiPreferences(raw);
      return true;
    });
    return savedPrefs;
  }

  function runBlindBoxCheck({ code = BLINDBOX_CODE } = {}) {
    const effectiveCode =
      typeof code === 'string' && code.trim() ? code.trim().slice(0, 32) : BLINDBOX_CODE;
    const shortProbe = Array.from(effectiveCode).slice(0, 2).join('');
    const testUrl = BLINDBOX_CANONICAL_URL;
    const aliasUrl = BLINDBOX_ALIAS_URL;
    const isolatedProject = 'blindbox-isolation-probe';

    const saved = saveSource({
      project: BLINDBOX_PROJECT,
      urlOrPath: testUrl,
      title: `盲盒自检暗号条目 · ${effectiveCode}`,
      summary: `用于验证记忆库真实写入、追踪参数去重、短词检索与项目隔离。暗号：${effectiveCode}`,
      tags: ['盲盒自检', '验证', shortProbe],
      durationSec: 180,
      watchedIntervals: [
        { startSec: 0, endSec: 65 },
        { startSec: 120, endSec: 155 },
      ],
      segments: [
        {
          heading: '开场暗号核验',
          content: `这是一条真实写入本地 SQLite 与 Markdown 归档的虚构记录，暗号为 ${effectiveCode}。`,
          startSec: 0,
          endSec: 65,
          tags: ['暗号', shortProbe],
        },
        {
          heading: '二次跳转片段',
          content: '用于演示可视化视频时间轴中的已看区块与中间缺口（01:05–02:00、02:35–03:00）。',
          startSec: 120,
          endSec: 155,
          tags: ['缺口演示'],
        },
      ],
      mergeSegments: false,
    });

    const dedupeCheck = checkSource({
      project: BLINDBOX_PROJECT,
      urlOrPath: aliasUrl,
      durationSec: 180,
      trackStats: false,
    });
    const shortSearch = search({ project: BLINDBOX_PROJECT, query: shortProbe, limit: 5, trackStats: false });
    const fullSearch = search({ project: BLINDBOX_PROJECT, query: effectiveCode, limit: 5, trackStats: false });
    const isolationSearch = search({ project: isolatedProject, query: effectiveCode, limit: 5, trackStats: false });
    const archiveExists = fs.existsSync(saved.archivePath);

    const steps = [
      {
        id: 'write',
        label: '写入本地 SQLite + Markdown 归档',
        passed: archiveExists && saved.segmentCount === 2,
        detail: `已归档至 ${path.basename(saved.archivePath)}（2 段切片）`,
      },
      {
        id: 'dedupe',
        label: '带追踪参数别名 URL 查重命中',
        passed:
          dedupeCheck.exists &&
          dedupeCheck.recommendation === 'inspect_missing_only' &&
          dedupeCheck.gap?.missingIntervals?.length === 2,
        detail: `识别为同一来源，精确计算出 ${dedupeCheck.gap?.missingIntervals?.length || 0} 段未看缺口`,
      },
      {
        id: 'search',
        label: `短词「${shortProbe}」与完整暗号「${effectiveCode}」双检索命中`,
        passed:
          shortSearch.mode === 'like' &&
          shortSearch.results.some((r) => r.sourceId === saved.source.sourceId) &&
          fullSearch.results.some((r) => r.sourceId === saved.source.sourceId),
        detail: `短词走 ${shortSearch.mode.toUpperCase()}，完整暗号走 ${fullSearch.mode.toUpperCase()}`,
      },
      {
        id: 'isolation',
        label: '跨项目隔离验证',
        passed: isolationSearch.results.length === 0,
        detail: `隔离测试项目检索「${effectiveCode}」返回 0 条`,
      },
    ];

    return {
      ok: steps.every((s) => s.passed),
      projectKey: saved.projectKey,
      sourceId: saved.source.sourceId,
      code: effectiveCode,
      testUrl,
      aliasUrl,
      checkedAt: new Date().toISOString(),
      steps,
    };
  }

  function clearBlindBoxCheck() {
    const projectKey = normalizeProjectKey(BLINDBOX_PROJECT);
    const { projectDir } = getProjectPaths(projectKey);
    if (!fs.existsSync(projectDir)) {
      return { cleared: false, projectKey };
    }
    const { db } = openDb(projectKey, { create: false });
    if (db) {
      const blindSourceId = canonicalizeSource(BLINDBOX_CANONICAL_URL).sourceId;
      deleteSource({ project: projectKey, sourceId: blindSourceId });
      const remain = Number(db.prepare('SELECT COUNT(*) AS cnt FROM sources').get()?.cnt || 0);
      if (remain > 0) {
        return { cleared: true, projectKey, directoryKept: true, remainingSources: remain };
      }
    }
    if (connections.has(projectKey)) {
      try {
        connections.get(projectKey).close();
      } catch {
        // Ignore
      }
      connections.delete(projectKey);
    }
    assertInsideDir(baseDir, projectDir);
    fs.rmSync(projectDir, { recursive: true, force: true });
    return { cleared: true, projectKey, directoryKept: false, remainingSources: 0 };
  }

  function scanProjectLinks({
    project,
    rootDir = null,
    includeVideos = true,
    includePdfs = true,
    includeGithub = false,
    maxDepth = 8,
    maxFiles = 2000,
  }) {
    const projectKey = resolveExistingProjectKey(project) || normalizeProjectKey(project);
    const savedRoots = loadProjectRoots();
    const candidateRoot =
      (typeof rootDir === 'string' && rootDir.trim()) ||
      savedRoots[projectKey] ||
      (typeof project === 'string' && path.isAbsolute(project.trim()) ? project.trim() : null);

    if (!candidateRoot) {
      throw new Error('请提供要扫描的项目文件夹路径（rootDir）');
    }
    const resolvedRoot = path.resolve(candidateRoot);
    if (!fs.existsSync(resolvedRoot) || !fs.statSync(resolvedRoot).isDirectory()) {
      throw new Error(`项目目录不存在：${resolvedRoot}`);
    }
    const realRoot = fs.realpathSync(resolvedRoot);
    const realHome = fs.existsSync(os.homedir()) ? fs.realpathSync(os.homedir()) : path.resolve(os.homedir());
    if (realRoot === path.parse(realRoot).root || realRoot === realHome) {
      throw new Error('为避免扫描整个系统或主目录导致卡顿，请选择具体的项目子文件夹');
    }
    const writeTarget = resolveExistingProjectKey(project) || resolvedRoot;
    const effectiveProjectKey = resolveExistingProjectKey(writeTarget) || normalizeProjectKey(writeTarget);
    rememberProjectDisplayName(effectiveProjectKey, resolvedRoot);

    const safeDepth = Math.max(1, Math.min(12, Number.isInteger(maxDepth) ? maxDepth : 8));
    const safeMaxFiles = Math.max(10, Math.min(5000, Number.isInteger(maxFiles) ? maxFiles : 2000));
    const maxMediaPerType = 500;
    const deadlineMs = Date.now() + 12000;
    let timedOut = false;

    let scannedDocs = 0;
    let skippedByLimit = 0;
    let skippedDirsCount = 0;
    const foundLinks = new Map();
    const foundGithubRepos = new Map();
    const foundVideos = [];
    const foundPdfs = [];

    const walk = (dir, depth) => {
      if (depth > safeDepth || Date.now() > deadlineMs) {
        if (Date.now() > deadlineMs) timedOut = true;
        return;
      }
      let items;
      try {
        items = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const it of items) {
        if (Date.now() > deadlineMs) {
          timedOut = true;
          return;
        }
        if (it.name === '.DS_Store') continue;
        if (SCAN_SKIP_DIRS.has(it.name)) {
          if (it.isDirectory()) skippedDirsCount += 1;
          continue;
        }
        const full = path.join(dir, it.name);
        if (it.isDirectory()) {
          walk(full, depth + 1);
          continue;
        }
        if (!it.isFile()) continue;
        const ext = path.extname(it.name).toLowerCase();
        const rel = path.relative(resolvedRoot, full);

        if (includeVideos && SCAN_VIDEO_EXTS.has(ext)) {
          if (foundVideos.length >= maxMediaPerType) {
            skippedByLimit += 1;
            continue;
          }
          let sizeMb = 0;
          let mtimeIso = null;
          try {
            const vStat = fs.statSync(full);
            sizeMb = Number((vStat.size / (1024 * 1024)).toFixed(1));
            mtimeIso = vStat.mtime.toISOString();
          } catch {
            sizeMb = 0;
          }
          foundVideos.push({ full, rel, name: it.name, sizeMb, mtimeIso });
          continue;
        }

        if (includePdfs && SCAN_PDF_EXTS.has(ext)) {
          if (foundPdfs.length >= maxMediaPerType) {
            skippedByLimit += 1;
            continue;
          }
          let sizeMb = 0;
          let mtimeIso = null;
          try {
            const pStat = fs.statSync(full);
            sizeMb = Number((pStat.size / (1024 * 1024)).toFixed(1));
            mtimeIso = pStat.mtime.toISOString();
          } catch {
            sizeMb = 0;
          }
          foundPdfs.push({ full, rel, name: it.name, sizeMb, mtimeIso });
          continue;
        }

        if (!/\.(md|txt)$/i.test(ext) || /^(THIRD_PARTY|LICENSE)/i.test(it.name)) continue;
        if (scannedDocs >= safeMaxFiles) {
          skippedByLimit += 1;
          continue;
        }

        let stat;
        try {
          stat = fs.statSync(full);
        } catch {
          continue;
        }
        if (stat.size > 1024 * 1024) continue;
        scannedDocs += 1;

        let raw;
        try {
          raw = fs.readFileSync(full, 'utf8');
        } catch {
          continue;
        }
        const { frontmatter, body } = parseFrontmatter(raw);
        const h1Match = body.match(/^#\s+(.+?)\s*$/m);
        const docTitle =
          (typeof frontmatter.title === 'string' && frontmatter.title.trim()) ||
          (h1Match ? h1Match[1].trim() : path.basename(it.name, ext));

        const docMtimeIso = stat.mtime.toISOString();
        const rawLines = raw.split(/\r?\n/);
        let activeHeadingDate = null;
        const docLinks = new Map();

        for (const line of rawLines) {
          if (/^#{1,6}\s+/.test(line)) {
            const headingMatch = line.match(/\b(20\d{2}-\d{2}-\d{2})\b/);
            activeHeadingDate = headingMatch ? headingMatch[1] : null;
            continue;
          }
          const matches = line.match(SCAN_URL_RE) || [];
          if (matches.length === 0) continue;

          // Strip URLs before extracting dates/times so video durations or URL paths don't pollute entry dates
          const lineWithoutUrls = line.replace(SCAN_URL_RE, ' ');
          const lineDateMatch = lineWithoutUrls.match(/\b(20\d{2}-\d{2}-\d{2})\b/);
          const entryDateStr = (lineDateMatch && lineDateMatch[1]) || activeHeadingDate;
          const timeMatch = lineWithoutUrls.match(/`([01]\d|2[0-3]):([0-5]\d)`/);
          let entryIso = docMtimeIso;
          if (entryDateStr) {
            const [yy, mo, dd] = entryDateStr.split('-').map((n) => parseInt(n, 10));
            const hh = timeMatch ? parseInt(timeMatch[1], 10) : 12;
            const mm = timeMatch ? parseInt(timeMatch[2], 10) : 0;
            const dt = new Date(yy, mo - 1, dd, hh, mm, 0);
            if (Number.isFinite(dt.getTime())) {
              entryIso = dt.toISOString();
            }
          }

          const contextSnippet = line
            .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
            .replace(/[*_`>#-]+/g, ' ')
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 180);

          for (const m of matches) {
            const cleaned = m.replace(/[.,;!?)]+$/, '');
            let urlObj;
            try {
              urlObj = new URL(cleaned);
            } catch {
              continue;
            }
            const cleanGithub = normalizeCleanGithubRepoUrl(urlObj);
            if (cleanGithub) {
              if (includeGithub) {
                const ghCanonical = canonicalizeSource(cleanGithub);
                if (!foundGithubRepos.has(ghCanonical.sourceId)) {
                  foundGithubRepos.set(ghCanonical.sourceId, {
                    url: cleanGithub,
                    sourceId: ghCanonical.sourceId,
                    repoName: cleanGithub.replace('https://github.com/', ''),
                    docRel: rel,
                    docTitle,
                    contextSnippet,
                    sourceMtime: entryIso,
                  });
                } else {
                  const cur = foundGithubRepos.get(ghCanonical.sourceId);
                  if (cur.sourceMtime && entryIso > cur.sourceMtime) {
                    cur.sourceMtime = entryIso;
                    cur.docRel = rel;
                    cur.docTitle = docTitle;
                  }
                }
              }
              continue;
            }
            if (SCAN_THUMBNAIL_HOST_RE.test(urlObj.hostname)) continue;
            if (!SCAN_MEDIA_HOST_RE.test(urlObj.hostname)) continue;
            let canonical;
            try {
              canonical = canonicalizeSource(cleaned);
            } catch {
              continue;
            }
            if (!docLinks.has(canonical.sourceId)) {
              docLinks.set(canonical.sourceId, {
                url: canonical.canonicalUrl,
                sourceId: canonical.sourceId,
                platform: canonical.platform,
                docRel: rel,
                docTitle,
                contextSnippet,
                sourceMtime: entryIso,
              });
            } else {
              const curDoc = docLinks.get(canonical.sourceId);
              if (curDoc.sourceMtime && entryIso > curDoc.sourceMtime) {
                curDoc.sourceMtime = entryIso;
              }
            }
          }
        }

        if (docLinks.size > 0) {
          const plainBody = body
            .replace(/```[\s\S]*?```/g, ' ')
            .replace(/^#+\s*/gm, '')
            .replace(/https?:\/\/\S+/g, '')
            .replace(/\s+/g, ' ')
            .trim();
          const isDedicatedNote = docLinks.size >= 1 && docLinks.size <= 2 && plainBody.length >= 160;
          let noteTitle = docTitle;
          let noteSummary = '';
          let noteSegments = [];
          if (isDedicatedNote) {
            noteSummary =
              (typeof frontmatter.quickPitch === 'string' && frontmatter.quickPitch.trim()) ||
              (typeof frontmatter.summary === 'string' && frontmatter.summary.trim()) ||
              plainBody.slice(0, 240);
            const { chapters } = splitMarkdownIntoChapters(body);
            noteSegments = chapters
              .filter((ch) => ch && typeof ch.content === 'string' && ch.content.trim())
              .slice(0, 6)
              .map((ch) => ({
                heading: ch.heading || docTitle,
                content: ch.content.trim().slice(0, 1200),
                kind: 'chapter',
              }));
            if (noteSegments.length === 0 && noteSummary) {
              noteSegments = [{ heading: docTitle, content: noteSummary, kind: 'summary' }];
            }
          }

          for (const entry of docLinks.values()) {
            const candidate = isDedicatedNote
              ? { ...entry, isDedicatedNote: true, noteTitle, noteSummary, noteSegments }
              : { ...entry, isDedicatedNote: false };
            const cur = foundLinks.get(entry.sourceId);
            if (!cur) {
              foundLinks.set(entry.sourceId, candidate);
            } else if (candidate.isDedicatedNote && !cur.isDedicatedNote) {
              foundLinks.set(entry.sourceId, candidate);
            } else if (candidate.isDedicatedNote === cur.isDedicatedNote && cur.sourceMtime && candidate.sourceMtime > cur.sourceMtime) {
              foundLinks.set(entry.sourceId, candidate);
            }
          }
        }
      }
    };

    walk(resolvedRoot, 0);

    let addedLinks = 0;
    let skippedExisting = 0;
    for (const item of foundLinks.values()) {
      const existing = checkSource({ project: writeTarget, urlOrPath: item.url, trackStats: false });
      if (existing.exists) {
        skippedExisting += 1;
        continue;
      }
      if (item.isDedicatedNote) {
        saveSource({
          project: writeTarget,
          urlOrPath: item.url,
          title: item.noteTitle,
          summary: item.noteSummary,
          tags: ['本地笔记', item.platform],
          segments: item.noteSegments,
          metadata: {
            discoveredFrom: item.docRel,
            scannedAt: new Date().toISOString(),
            archivedFromDoc: true,
            ...(item.sourceMtime ? { sourceMtime: item.sourceMtime } : {}),
          },
          updatedAt: item.sourceMtime || null,
          mergeSegments: false,
        });
      } else {
        const snippet = String(item.contextSnippet || '').trim();
        const isRawUrlField = /^(?:sourceUrl|url|link|参考链接)\s*[:：]?\s*https?:/i.test(snippet);
        const titleFromLine =
          snippet && snippet.length >= 6 && !snippet.startsWith('http') && !isRawUrlField
            ? snippet.slice(0, 56)
            : `${item.docTitle} · ${item.platform}`;
        saveSource({
          project: writeTarget,
          urlOrPath: item.url,
          title: titleFromLine,
          summary: `从项目文档《${item.docRel}》自动发现并留底：${snippet || item.url}`,
          tags: ['自动扫描', item.platform],
          segments: [
            {
              heading: `来源文档：${item.docTitle}`,
              content: snippet || `发现于 ${item.docRel}，后续 AI 读到这条链接时会自动补充详细要点。`,
            },
          ],
          metadata: {
            discoveredFrom: item.docRel,
            scannedAt: new Date().toISOString(),
            isPlaceholder: true,
            ...(item.sourceMtime ? { sourceMtime: item.sourceMtime } : {}),
          },
          updatedAt: item.sourceMtime || null,
          mergeSegments: false,
        });
      }
      addedLinks += 1;
    }

    let addedVideos = 0;
    if (includeVideos) {
      for (const vid of foundVideos) {
        const existing = checkSource({ project: writeTarget, urlOrPath: vid.full, trackStats: false });
        if (existing.exists) {
          skippedExisting += 1;
          continue;
        }
        saveSource({
          project: writeTarget,
          urlOrPath: vid.full,
          title: `${path.basename(vid.name, path.extname(vid.name))}（本地视频）`,
          summary: `位于项目内 ${vid.rel}（约 ${vid.sizeMb} MB）。已登记索引，避免以后漏找；若让 AI 分析内容会自动补记时间段要点。`,
          tags: ['自动扫描', '本地视频'],
          metadata: {
            discoveredFrom: vid.rel,
            localMediaType: 'video',
            sizeMb: vid.sizeMb,
            isPlaceholder: true,
            ...(vid.mtimeIso ? { sourceMtime: vid.mtimeIso } : {}),
          },
          updatedAt: vid.mtimeIso || null,
          segments: [
            {
              heading: '文件位置',
              content: `路径：${vid.rel}（文件大小约 ${vid.sizeMb} MB）`,
            },
          ],
          mergeSegments: false,
        });
        addedVideos += 1;
      }
    }

    let addedPdfs = 0;
    if (includePdfs) {
      for (const pdf of foundPdfs) {
        const existing = checkSource({ project: writeTarget, urlOrPath: pdf.full, trackStats: false });
        if (existing.exists) {
          skippedExisting += 1;
          continue;
        }
        saveSource({
          project: writeTarget,
          urlOrPath: pdf.full,
          title: `${path.basename(pdf.name, path.extname(pdf.name))}（PDF）`,
          summary: `位于项目内 ${pdf.rel}（约 ${pdf.sizeMb} MB）。已登记索引，点「打开原文件」可直接查阅。`,
          tags: ['自动扫描', 'PDF'],
          metadata: {
            discoveredFrom: pdf.rel,
            localMediaType: 'pdf',
            sizeMb: pdf.sizeMb,
            isPlaceholder: true,
            ...(pdf.mtimeIso ? { sourceMtime: pdf.mtimeIso } : {}),
          },
          updatedAt: pdf.mtimeIso || null,
          segments: [
            {
              heading: '文件位置',
              content: `路径：${pdf.rel}（文件大小约 ${pdf.sizeMb} MB）`,
            },
          ],
          mergeSegments: false,
        });
        addedPdfs += 1;
      }
    }

    let addedGithub = 0;
    if (includeGithub) {
      for (const gh of foundGithubRepos.values()) {
        const existing = checkSource({ project: writeTarget, urlOrPath: gh.url, trackStats: false });
        if (existing.exists) {
          skippedExisting += 1;
          continue;
        }
        saveSource({
          project: writeTarget,
          urlOrPath: gh.url,
          title: `${gh.repoName}（GitHub）`,
          summary: `从项目文档《${gh.docRel}》收录的 GitHub 仓库主页：${gh.contextSnippet || gh.url}`,
          tags: ['自动扫描', 'github'],
          segments: [
            {
              heading: `来源文档：${gh.docTitle}`,
              content: gh.contextSnippet || `发现于 ${gh.docRel}，仅记录仓库主页以便后续快速定位。`,
            },
          ],
          metadata: {
            discoveredFrom: gh.docRel,
            scannedAt: new Date().toISOString(),
            isPlaceholder: true,
            ...(gh.sourceMtime ? { sourceMtime: gh.sourceMtime } : {}),
          },
          updatedAt: gh.sourceMtime || null,
          mergeSegments: false,
        });
        addedGithub += 1;
      }
    }

    const mediaCapped = foundVideos.length >= maxMediaPerType || foundPdfs.length >= maxMediaPerType;
    const truncated = skippedByLimit > 0 || timedOut || mediaCapped;
    const capReasons = [];
    if (skippedByLimit > 0) capReasons.push(`跳过 ${skippedByLimit} 份文档`);
    if (mediaCapped) capReasons.push(`视频或 PDF 达 ${maxMediaPerType} 条上限`);
    if (timedOut) capReasons.push('达 12 秒遍历耗时上限');
    return {
      projectKey: effectiveProjectKey,
      rootDir: resolvedRoot,
      scannedDocs,
      discoveredLinks: foundLinks.size,
      discoveredGithub: foundGithubRepos.size,
      discoveredVideos: foundVideos.length,
      discoveredPdfs: foundPdfs.length,
      addedLinks,
      addedGithub,
      addedVideos,
      addedPdfs,
      skippedExisting,
      skippedDirsCount,
      skippedByLimit,
      mediaCapped,
      timedOut,
      truncated,
      note: truncated
        ? `已达单次上限（${capReasons.join('，')}），可缩小目录范围或调大 maxFiles 续扫；已自动跳过依赖包、缓存与图片贴图。`
        : '已完整扫描项目可见目录与自定义隐藏目录（如 .findjob），仅跳过代码依赖、缓存与图片贴图。',
    };
  }

  function findMatchingProjectRoot(dirPath) {
    if (typeof dirPath !== 'string' || !dirPath.trim() || !path.isAbsolute(dirPath.trim())) {
      return null;
    }
    let resolved;
    try {
      resolved = fs.realpathSync(dirPath.trim());
    } catch {
      resolved = path.resolve(dirPath.trim());
    }
    const savedRoots = loadProjectRoots();
    let best = null;
    for (const root of Object.values(savedRoots)) {
      if (typeof root !== 'string' || !root.trim()) continue;
      let rootReal;
      try {
        rootReal = fs.realpathSync(root.trim());
      } catch {
        rootReal = path.resolve(root.trim());
      }
      if (resolved === rootReal || resolved.startsWith(`${rootReal}${path.sep}`)) {
        if (!best || rootReal.length > best.length) {
          best = rootReal;
        }
      }
    }
    return best;
  }

  function registerWorkspace(rootDir) {
    if (typeof rootDir !== 'string' || !rootDir.trim()) return null;
    const trimmed = rootDir.trim();
    if (!path.isAbsolute(trimmed)) return null;
    let stat;
    try {
      stat = fs.statSync(trimmed);
    } catch {
      return null;
    }
    if (!stat.isDirectory()) return null;
    const resolved = path.resolve(trimmed);
    const projectKey = resolveExistingProjectKey(resolved) || normalizeProjectKey(resolved);
    rememberProjectDisplayName(projectKey, resolved);
    return {
      projectKey,
      label: path.basename(resolved) || resolved,
      rootPath: resolved,
    };
  }

  function listCandidateProjects({ extraRoots = null } = {}) {
    const projectList = listProjects().projects;
    const savedNames = loadProjectNames();
    const savedRoots = loadProjectRoots();
    const byPath = new Map();

    const addCandidate = ({ rootPath, projectKey = null, label = null, group, sourceCount = 0 }) => {
      if (!rootPath || typeof rootPath !== 'string') return;
      const resolved = path.resolve(rootPath);
      const existing = byPath.get(resolved);
      if (existing) {
        if (group === 'connected') {
          existing.group = 'connected';
          existing.sourceCount = sourceCount;
        }
        if (projectKey) existing.projectKey = projectKey;
        if (label) existing.label = label;
        return;
      }
      const key = projectKey || resolveExistingProjectKey(resolved) || normalizeProjectKey(resolved);
      byPath.set(resolved, {
        projectKey: key,
        label: label || savedNames[key] || path.basename(resolved) || resolved,
        rootPath: resolved,
        group,
        sourceCount,
      });
    };

    for (const p of projectList) {
      if (p.isBlindBox || !p.rootPath) continue;
      if (!fs.existsSync(p.rootPath)) continue;
      addCandidate({
        rootPath: p.rootPath,
        projectKey: p.projectKey,
        label: p.label,
        group: 'connected',
        sourceCount: p.sourceCount,
      });
    }

    for (const [key, rootPath] of Object.entries(savedRoots)) {
      if (!rootPath || !fs.existsSync(rootPath)) continue;
      if (key.startsWith(`${BLINDBOX_PROJECT}-`)) continue;
      addCandidate({
        rootPath,
        projectKey: key,
        label: savedNames[key] || path.basename(rootPath),
        group: 'seen',
        sourceCount: 0,
      });
    }

    const home = os.homedir();
    const scanRoots = Array.isArray(extraRoots)
      ? extraRoots
      : [
          path.join(home, 'Documents'),
          path.join(home, 'Documents', 'GitHub'),
          path.join(home, 'Documents', 'All About AI'),
          path.join(home, 'Projects'),
          path.join(home, 'Code'),
          path.join(home, 'Developer'),
          path.join(home, 'Workspace'),
        ];

    for (const parent of scanRoots) {
      if (!parent || !fs.existsSync(parent)) continue;
      let entries;
      try {
        entries = fs.readdirSync(parent, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const it of entries) {
        if (!it.isDirectory()) continue;
        if (it.name.startsWith('.')) continue;
        if (DISCOVER_SKIP_NAMES.has(it.name)) continue;
        // Skip pure container folders when their children are listed separately
        if (!Array.isArray(extraRoots) && DISCOVER_CONTAINER_NAMES.has(it.name)) continue;
        const full = path.join(parent, it.name);
        addCandidate({
          rootPath: full,
          label: it.name,
          group: 'suggested',
          sourceCount: 0,
        });
      }
    }

    const order = { connected: 0, seen: 1, suggested: 2 };
    const candidates = Array.from(byPath.values()).sort((a, b) => {
      const g = (order[a.group] ?? 9) - (order[b.group] ?? 9);
      if (g !== 0) return g;
      return a.label.localeCompare(b.label, 'zh-CN');
    });

    return { candidates };
  }

  function scanProjectsBatch({ projects = [], includeVideos = true, includePdfs = true, includeGithub = false } = {}) {
    if (!Array.isArray(projects) || projects.length === 0) {
      return {
        results: [],
        totals: { projects: 0, requestedProjects: 0, skippedProjectsCount: 0, addedLinks: 0, addedGithub: 0, addedVideos: 0, addedPdfs: 0, skippedExisting: 0, truncated: 0 },
      };
    }
    const maxProjectsPerBatch = 30;
    const requestedProjects = projects.length;
    const skippedProjectsCount = Math.max(0, requestedProjects - maxProjectsPerBatch);
    const results = [];
    const totals = { projects: 0, requestedProjects, skippedProjectsCount, addedLinks: 0, addedGithub: 0, addedVideos: 0, addedPdfs: 0, skippedExisting: 0, truncated: 0 };
    for (const item of projects.slice(0, maxProjectsPerBatch)) {
      const rootDir = typeof item === 'string' ? item : item?.rootDir;
      const project = typeof item === 'string' ? item : (item?.project || item?.rootDir);
      if (!rootDir || typeof rootDir !== 'string' || !rootDir.trim()) continue;
      try {
        const res = scanProjectLinks({
          project,
          rootDir: rootDir.trim(),
          includeVideos: Boolean(includeVideos),
          includePdfs: Boolean(includePdfs),
          includeGithub: Boolean(includeGithub),
        });
        results.push({ ok: true, label: path.basename(res.rootDir) || res.projectKey, ...res });
        totals.projects += 1;
        totals.addedLinks += res.addedLinks || 0;
        totals.addedGithub += res.addedGithub || 0;
        totals.addedVideos += res.addedVideos || 0;
        totals.addedPdfs += res.addedPdfs || 0;
        totals.skippedExisting += res.skippedExisting || 0;
        if (res.truncated) totals.truncated += 1;
      } catch (err) {
        results.push({
          ok: false,
          rootDir,
          label: path.basename(rootDir) || rootDir,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    return { results, totals };
  }

  function close() {
    for (const db of connections.values()) {
      try {
        db.close();
      } catch {
        // Ignore already-closed connections
      }
    }
    connections.clear();
  }

  return {
    baseDir,
    checkSource,
    saveSource,
    search,
    getSegments,
    listSources,
    listProjects,
    listSourcesForBoard,
    getSourceDetail,
    updateSource,
    deleteSource,
    getUiPreferences,
    setUiPreferences,
    getStats,
    findMatchingProjectRoot,
    registerWorkspace,
    listCandidateProjects,
    scanProjectLinks,
    scanProjectsBatch,
    runBlindBoxCheck,
    clearBlindBoxCheck,
    ingestLocalMarkdown,
    close,
  };
}

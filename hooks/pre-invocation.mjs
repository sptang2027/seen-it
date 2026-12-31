#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { createMediaMemoryStore } from '../src/store.mjs';
import { formatSeconds } from '../src/canonical.mjs';

const URL_REGEX = /https?:\/\/[^\s<>"'()[\]{}，。！？；：）]+/gi;
const RECALL_INTENT_RE =
  /(?:之前|上次|上回|以前|曾经|早前|早些|昨天|前天|前几天|上周|刚才|刚刚|记得|还记得).{0,16}(?:看过|读过|发过|存过|记过|找过|聊过|提过|给过|喂过|喂了|传过|上传过|上传了|转过|收藏|截过)|(?:看过|读过|发过|存过|喂过|喂了|给过|上传过|上传了|发给你|收藏).{0,10}(?:那个|那条|那篇|那张|什么|哪个|哪些|很多|这张)?(?:视频|链接|推文|微博|文章|文档|资料|教程|网页|笔记|图片|参考图|风格图|截图|照片|文件)|\b(?:earlier|previously|yesterday|last\s+time|remember|watched|read|saved|uploaded|shared)\b.{0,24}\b(?:video|link|article|doc|tutorial|post|screenshot|image|reference|file|pdf)\b/i;
const CROSS_PROJECT_RE =
  /(?:别的项目|其他项目|另一个项目|另外的项目|跨项目|之前那个项目|other\s+projects?|another\s+project|across\s+projects?)/i;
const CROSS_PROJECT_RECALL_RE =
  /(?:别的项目|其他项目|另一个项目|另外的项目|之前那个项目|other\s+projects?|another\s+project).{0,16}(?:看过|读过|发过|存过|记过|聊过|视频|链接|推文|文章|教程|仓库|watched|read|saved|video|link|repo)/i;
const FORBID_CROSS_PROJECT_RE =
  /(?:不要|别|不用|禁止|勿|切勿|不能|无需|不需要|停止).{0,8}(?:跨项目|查(?:别的|其他|另[一外]个)项目|搜(?:别的|其他|另[一外]个)项目|共享)|(?:don['’]?t|do\s+not|never|no)\s+(?:search|check|look\s+up|use|share)\s+(?:other|another|across)\s+projects?/i;
const ASCII_TOPIC_RE = /[A-Za-z][A-Za-z0-9_-]{2,24}/g;
const CJK_SEQ_RE = /[\u4e00-\u9fff]{2,}/g;
const STOP_WORDS = new Set(['the', 'and', 'for', 'with', 'this', 'that', 'what', 'how', 'seen', 'video', 'link', 'url', 'mcp', 'pdf', 'mp4', 'mov']);
const CJK_STOP_WORDS = [
  '讲了啥', '怎么说', '查一下', '找一下', '看过的', '读过的', '发过的', '存过的', '参考图', '风格图',
  '有没有', '是不是', '能不能', '还记得', '之前', '上次', '上回', '以前', '曾经', '早前', '昨天', '前天',
  '上周', '刚才', '刚刚', '记得', '看过', '读过', '发过', '存过', '记过', '找过', '聊过', '提过', '给过',
  '喂过', '传过', '上传', '收藏', '那个', '那条', '那篇', '那张', '这个', '这条', '这篇', '这张', '什么',
  '哪个', '哪些', '哪里', '怎么', '关于', '一下', '里面', '帮我', '请问', '可以', '视频', '文章', '链接',
  '推文', '微博', '文档', '资料', '教程', '网页', '笔记', '图片', '截图', '照片', '文件', '内容', '讲了',
  '说的', '其他', '别的', '项目',
];
const CJK_STOP_RE = new RegExp(CJK_STOP_WORDS.join('|'), 'g');

function realpathSafe(targetPath) {
  if (typeof targetPath !== 'string' || !targetPath.trim()) return null;
  const trimmed = targetPath.trim();
  if (!path.isAbsolute(trimmed)) return trimmed;
  try {
    return fs.realpathSync(trimmed);
  } catch {
    return path.resolve(trimmed);
  }
}

function findNearestGitRoot(dirPath) {
  if (typeof dirPath !== 'string' || !path.isAbsolute(dirPath)) return null;
  let cur = dirPath;
  for (let i = 0; i < 12; i += 1) {
    try {
      if (fs.existsSync(path.join(cur, '.git'))) {
        return cur;
      }
    } catch {
      return null;
    }
    const parent = path.dirname(cur);
    if (!parent || parent === cur) break;
    cur = parent;
  }
  return null;
}

function extractRecallKeywords(text) {
  if (typeof text !== 'string') return [];
  const seen = new Set();
  const out = [];
  for (const match of text.match(ASCII_TOPIC_RE) || []) {
    const low = match.toLowerCase();
    if (!STOP_WORDS.has(low) && !seen.has(low)) {
      seen.add(low);
      out.push(match);
    }
    if (out.length >= 2) break;
  }
  // Extract concise 2–4 char Chinese phrases (stripping stopwords) so pure-Chinese recalls hit saved titles
  const cjkCleaned = text.replace(CJK_STOP_RE, ' ');
  const cjkCandidates = [];
  for (const chunk of cjkCleaned.match(CJK_SEQ_RE) || []) {
    if (chunk.length >= 2 && chunk.length <= 4) {
      cjkCandidates.push(chunk);
    } else if (chunk.length > 4) {
      // Take leading 4-char and trailing 2–4 char chunks or 3-char slice
      cjkCandidates.push(chunk.slice(0, 4));
      const tail = chunk.slice(-3);
      if (tail !== chunk.slice(0, 4)) cjkCandidates.push(tail);
    }
  }
  cjkCandidates.sort((a, b) => b.length - a.length);
  for (const phrase of cjkCandidates) {
    const trimmed = phrase.replace(/^[的了呢吗啊吧呀着过在和与把被让给向从到]+|[的了呢吗啊吧呀着过在和与把被让给向从到]+$/g, '');
    if (trimmed.length < 2 || trimmed.length > 4) continue;
    if (!seen.has(trimmed)) {
      seen.add(trimmed);
      out.push(trimmed);
    }
    if (out.length >= 4) break;
  }
  return out;
}

function readStdin() {
  return new Promise((resolve) => {
    let data = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => {
      data += chunk;
    });
    process.stdin.on('end', () => resolve(data));
    process.stdin.on('error', () => resolve(''));
  });
}

function extractUrls(text) {
  if (typeof text !== 'string' || !text.includes('http')) return [];
  const matches = text.match(URL_REGEX) || [];
  const seen = new Set();
  const out = [];
  for (const raw of matches) {
    const cleaned = raw.replace(/[.,;!?)]+$/, '');
    if (!seen.has(cleaned)) {
      seen.add(cleaned);
      out.push(cleaned);
    }
    if (out.length >= 5) break;
  }
  return out;
}

function isCodexUserPromptSubmit(payload) {
  if (!payload || typeof payload !== 'object') return false;
  if (payload.hook_event_name === 'UserPromptSubmit') return true;
  return typeof payload.prompt === 'string' && payload.invocationNum === undefined && payload.lastUserInput === undefined;
}

function formatHookOutput(message, isCodex) {
  if (isCodex) {
    return {
      hookSpecificOutput: {
        hookEventName: 'UserPromptSubmit',
        additionalContext: message,
      },
    };
  }
  return {
    injectSteps: [
      {
        systemMessage: {
          systemMessage: message,
        },
      },
    ],
  };
}

function main(rawInput) {
  let payload;
  try {
    payload = JSON.parse(rawInput || '{}');
  } catch {
    return {};
  }

  const codexMode = isCodexUserPromptSubmit(payload);

  // For Antigravity PreInvocation, gate strictly to the first model call of a user turn
  if (!codexMode && Number(payload.invocationNum) !== 0) {
    return {};
  }

  const rawWorkspaceList = Array.isArray(payload.workspacePaths)
    ? payload.workspacePaths
    : Array.isArray(payload.workspace_roots)
      ? payload.workspace_roots
      : [];
  const workspaceList = rawWorkspaceList
    .filter((ws) => typeof ws === 'string' && ws.trim())
    .map((ws) => realpathSafe(ws))
    .filter(Boolean);
  const cwdPath = typeof payload.cwd === 'string' && payload.cwd.trim() ? realpathSafe(payload.cwd.trim()) : null;
  const matchedWorkspace = cwdPath
    ? workspaceList
        .filter((ws) => cwdPath === ws || cwdPath.startsWith(`${ws}${path.sep}`))
        .sort((a, b) => b.length - a.length)[0]
    : null;
  const text = codexMode
    ? (typeof payload.prompt === 'string' ? payload.prompt : '')
    : (typeof payload.lastUserInput === 'string' ? payload.lastUserInput : '');
  const urls = extractUrls(text);
  const forbidCrossProject = FORBID_CROSS_PROJECT_RE.test(text);
  const hasRecallIntent = RECALL_INTENT_RE.test(text) || CROSS_PROJECT_RECALL_RE.test(text);
  const wantsCrossProject = !forbidCrossProject && CROSS_PROJECT_RE.test(text) && hasRecallIntent;
  const isRecall = urls.length === 0 && hasRecallIntent;

  const store = createMediaMemoryStore();
  try {
    let project = matchedWorkspace || workspaceList[0] || null;
    if (!project && cwdPath) {
      const matchedRoot = typeof store.findMatchingProjectRoot === 'function'
        ? store.findMatchingProjectRoot(cwdPath)
        : null;
      project = matchedRoot || findNearestGitRoot(cwdPath) || cwdPath;
    }
    if (!project) project = 'default';

    // Passively register seen workspace paths (0 tokens, no file scanning) so Seen It can list them in the picker
    const rootsToRegister = workspaceList.length > 0 ? workspaceList.slice(0, 5) : (project !== 'default' ? [project] : []);
    for (const ws of rootsToRegister) {
      if (typeof ws === 'string' && ws.trim()) {
        store.registerWorkspace(ws);
      }
    }

    if (urls.length === 0 && !isRecall) {
      return {};
    }

    if (urls.length > 0) {
      const hits = [];
      for (const url of urls) {
        try {
          const res = store.checkSource({
            project,
            urlOrPath: url,
            trackStats: false,
            includeOtherProjects: !forbidCrossProject,
          });
          if (res.exists && !res.source.metadata?.isPlaceholder && !(res.crossProject && res.source.metadata?.archivedFromDoc)) {
            let gapHint = '可直接调用 memory_get_segments 复用已有要点，无需重复抓取';
            if (res.recommendation === 'inspect_missing_only' && res.gap?.missingIntervals?.length) {
              const missing = res.gap.missingIntervals
                .map((iv) => `${formatSeconds(iv.startSec)}–${formatSeconds(iv.endSec)}`)
                .join('、');
              gapHint = `视频已记录部分片段，只需补读缺失区间：${missing}`;
            }
            if (res.crossProject && res.matchedProjectKey) {
              hits.push(
                `- ${res.source.title || res.source.sourceId}（${res.source.sourceId}，已在项目「${res.matchedProjectLabel || res.matchedProjectKey}」中归档，请用 project="${res.matchedProjectKey}" 调用 memory_get_segments 复用）：${gapHint}`
              );
            } else {
              hits.push(`- ${res.source.title || res.source.sourceId}（${res.source.sourceId}）：${gapHint}`);
            }
          }
        } catch {
          // Ignore malformed single URL
        }
      }

      if (hits.length === 0) {
        return {};
      }

      return formatHookOutput(
        `【Seen It 提示】记忆库已收录以下公开链接，请先静默调用 memory_check_source / memory_get_segments 复用已有要点（并在回答中简短注明来源，不要刷屏提及钩子）：\n${hits.join('\n')}`,
        codexMode
      );
    }

    // Conversational recall intent (no URL pasted): remind agent when current project has stored sources
    // OR when the user explicitly references another project and other non-blindbox projects exist.
    const listed = store.listSources({ project, limit: 5 });
    const hasCurrentSources = Boolean(listed.sources && listed.sources.length > 0);
    const hasOtherPublicSources = wantsCrossProject
      ? store.listProjects().projects.some((p) => !p.isBlindBox && p.sourceCount > 0)
      : false;
    if (!hasCurrentSources && !hasOtherPublicSources) {
      return {};
    }

    const keywords = extractRecallKeywords(text);
    const matchedTitles = [];
    const seenIds = new Set();
    for (const kw of keywords) {
      try {
        const res = store.search({
          project,
          query: kw,
          limit: 3,
          trackStats: false,
          includeOtherProjects: wantsCrossProject,
        });
        for (const r of res.results || []) {
          if (!seenIds.has(r.sourceId)) {
            seenIds.add(r.sourceId);
            const fromTag = r.crossProject
              ? `，来自项目「${r.sourceProjectLabel || r.sourceProjectKey}」，project="${r.sourceProjectKey}"`
              : '';
            matchedTitles.push(`- ${r.title || r.sourceId}（${r.sourceId}${fromTag}）`);
          }
          if (matchedTitles.length >= 3) break;
        }
      } catch {
        // Ignore single keyword failure
      }
      if (matchedTitles.length >= 3) break;
    }

    const hintBody = matchedTitles.length
      ? `可能相关：\n${matchedTitles.join('\n')}\n请先调用 memory_get_segments 或 memory_search 核实后再回答。`
      : wantsCrossProject
        ? '请先静默调用 memory_search（传入 includeOtherProjects: true）跨项目只读查找公开视频或链接后再回答（不要读取其他项目本地私密文档）。'
        : '请先静默调用 memory_search（或 memory_list_sources）在当前项目记忆库中检索相关视频/链接/参考图/文档后再回答。';

    return formatHookOutput(
      `【Seen It 提示】用户正在回忆之前看过的资料，${hintBody}（不要刷屏提及钩子）`,
      codexMode
    );
  } finally {
    store.close();
  }
}

readStdin()
  .then((raw) => {
    const out = main(raw);
    process.stdout.write(`${JSON.stringify(out)}\n`);
  })
  .catch(() => {
    process.stdout.write('{}\n');
  });

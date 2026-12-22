#!/usr/bin/env node
import { createMediaMemoryStore } from '../src/store.mjs';
import { formatSeconds } from '../src/canonical.mjs';

const URL_REGEX = /https?:\/\/[^\s<>"'()[\]{}，。！？；：）]+/gi;
const RECALL_INTENT_RE =
  /(?:之前|上次|上回|以前|曾经|早前|早些|昨天|前天|前几天|上周|刚才|刚刚|记得|还记得|什么时候).{0,12}(?:看过|读过|发过|存过|记过|找过|聊过|提过|给过|转过|收藏|截过)|(?:看过|读过|发过|存过|发给你|收藏).{0,8}(?:那个|那条|那篇|那张|什么|哪个|哪些)?(?:视频|链接|推文|文章|文档|资料|教程|网页|笔记|图片|截图|照片|文件)|\b(?:earlier|previously|yesterday|last\s+time|remember|watched|read|saved)\b.{0,24}\b(?:video|link|article|doc|tutorial|post|screenshot|image|file|pdf)\b/i;
const ASCII_TOPIC_RE = /[A-Za-z][A-Za-z0-9_-]{2,24}/g;
const STOP_WORDS = new Set(['the', 'and', 'for', 'with', 'this', 'that', 'what', 'how', 'seen', 'video', 'link', 'url', 'mcp', 'pdf', 'mp4', 'mov']);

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
  return out;
}

function main(rawInput) {
  let payload;
  try {
    payload = JSON.parse(rawInput || '{}');
  } catch {
    return {};
  }

  // Gate strictly to the first model call of a user turn to keep zero overhead during tool loops
  if (Number(payload.invocationNum) !== 0) {
    return {};
  }

  const workspaceList = Array.isArray(payload.workspacePaths) ? payload.workspacePaths : [];
  const cwdPath = typeof payload.cwd === 'string' && payload.cwd.trim() ? payload.cwd.trim() : null;
  const matchedWorkspace = cwdPath
    ? workspaceList
        .filter((ws) => typeof ws === 'string' && (cwdPath === ws || cwdPath.startsWith(`${ws}/`)))
        .sort((a, b) => b.length - a.length)[0]
    : null;
  const project = matchedWorkspace || workspaceList[0] || cwdPath || 'default';
  const text = typeof payload.lastUserInput === 'string' ? payload.lastUserInput : '';
  const urls = extractUrls(text);
  const isRecall = urls.length === 0 && RECALL_INTENT_RE.test(text);

  const store = createMediaMemoryStore();
  try {
    // Passively register seen workspace paths (0 tokens, no file scanning) so Seen It can list them in the picker
    for (const ws of workspaceList.slice(0, 5)) {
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
          const res = store.checkSource({ project, urlOrPath: url, trackStats: false });
          if (res.exists) {
            let gapHint = '可直接调用 memory_get_segments 复用已有要点，无需重复抓取';
            if (res.recommendation === 'inspect_missing_only' && res.gap?.missingIntervals?.length) {
              const missing = res.gap.missingIntervals
                .map((iv) => `${formatSeconds(iv.startSec)}–${formatSeconds(iv.endSec)}`)
                .join('、');
              gapHint = `视频已记录部分片段，只需补读缺失区间：${missing}`;
            }
            hits.push(`- ${res.source.title || res.source.sourceId}（${res.source.sourceId}）：${gapHint}`);
          }
        } catch {
          // Ignore malformed single URL
        }
      }

      if (hits.length === 0) {
        return {};
      }

      return {
        injectSteps: [
          {
            systemMessage: {
              systemMessage: `【Seen It 提示】当前项目已收录以下链接，请先静默调用 memory_check_source / memory_get_segments 复用已有要点（并在回答中简短注明来源，不要刷屏提及钩子）：\n${hits.join('\n')}`,
            },
          },
        ],
      };
    }

    // Conversational recall intent (no URL pasted): remind agent only when current project has stored sources
    const listed = store.listSources({ project, limit: 5 });
    if (!listed.sources || listed.sources.length === 0) {
      return {};
    }

    const keywords = extractRecallKeywords(text);
    const matchedTitles = [];
    const seenIds = new Set();
    for (const kw of keywords) {
      try {
        const res = store.search({ project, query: kw, limit: 3, trackStats: false });
        for (const r of res.results || []) {
          if (!seenIds.has(r.sourceId)) {
            seenIds.add(r.sourceId);
            matchedTitles.push(`- ${r.title || r.sourceId}（${r.sourceId}）`);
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
      : '请先静默调用 memory_search（或 memory_list_sources）在当前项目记忆库中检索相关视频/链接/文档后再回答。';

    return {
      injectSteps: [
        {
          systemMessage: {
            systemMessage: `【Seen It 提示】用户正在回忆之前看过的资料，${hintBody}（不要刷屏提及钩子）`,
          },
        },
      ],
    };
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

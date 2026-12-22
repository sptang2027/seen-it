import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { canonicalizeSource } from '../src/canonical.mjs';
import { diffUnwatchedIntervals } from '../src/intervals.mjs';
import { createMediaMemoryStore } from '../src/store.mjs';

const TARGETS = {
  urlDedupeAccuracy: 1.0,
  gapAccuracy: 1.0,
  crossProjectIsolation: 1.0,
  searchRecallAt3: 0.95,
  searchMrr: 0.85,
  blindBoxAndPrefs: 1.0,
};

function runUrlDedupeEval() {
  const cases = [
    [
      'https://youtu.be/abcDEF12345?t=45&si=share1',
      'https://www.youtube.com/watch?v=abcDEF12345&utm_source=x&feature=share&start=10',
      'https://m.youtube.com/shorts/abcDEF12345?utm_medium=social',
      'https://www.youtube.com/embed/abcDEF12345#t=1m2s',
    ],
    [
      'https://www.bilibili.com/video/BV1ab4y1c7DE/?spm_id_from=333.999&vd_source=123',
      'https://m.bilibili.com/video/BV1ab4y1c7DE?p=1&share_source=copy&bbid=xyz',
      'https://www.bilibili.com/video/BV1ab4y1c7DE?t=90&from_spmid=666',
    ],
    [
      'https://www.bilibili.com/video/BV1ab4y1c7DE?p=2&spm_id_from=111',
      'https://m.bilibili.com/video/BV1ab4y1c7DE?p=2&ts=999',
    ],
    [
      'https://www.xiaohongshu.com/explore/66aa11bb22cc33dd?xsec_token=t1&xsec_source=pc',
      'https://www.xiaohongshu.com/discovery/item/66aa11bb22cc33dd?share_medium=android',
      'https://www.xiaohongshu.com/user/profile/12345/66aa11bb22cc33dd?utm_campaign=c',
    ],
    [
      'https://www.douyin.com/video/7400000000000000001?unique_k=abc&share_plat=ios',
      'https://www.douyin.com/note/7400000000000000001?ref=copy',
      'https://www.douyin.com/jingxuan?modal_id=7400000000000000001&fbclid=fb',
    ],
    [
      'HTTPS://Example.COM:443/article/?b=2&utm_source=s&a=1#top',
      'https://example.com/article?a=1&b=2&gclid=gg',
    ],
    [
      'file:///tmp/demo-media/notes.md',
      '/tmp/demo-media/notes.md',
    ],
  ];

  let passed = 0;
  let total = 0;
  const canonicalIds = [];

  for (const group of cases) {
    total += 1;
    const ids = group.map((u) => canonicalizeSource(u).sourceId);
    const unique = new Set(ids);
    canonicalIds.push(ids[0]);
    if (unique.size === 1) passed += 1;
  }

  // Also ensure distinct groups remain distinct (including Bilibili p1 vs p2)
  total += 1;
  if (new Set(canonicalIds).size === cases.length) passed += 1;

  return { passed, total, score: Number((passed / total).toFixed(4)) };
}

function runGapEval() {
  const cases = [
    {
      req: [0, 300],
      watched: [[0, 150], [150.5, 300]],
      dur: 300,
      rec: 'reuse_memory',
      missing: [],
    },
    {
      req: null,
      watched: [[0, 100], [200, 300]],
      dur: 300,
      rec: 'inspect_missing_only',
      missing: [{ startSec: 100, endSec: 200 }],
    },
    {
      req: [60, 180],
      watched: [[0, 50], [200, 300]],
      dur: 300,
      rec: 'fetch_new',
      missing: [{ startSec: 60, endSec: 180 }],
    },
    {
      req: [0, 120],
      watched: [[-10, 50], [20, 20], [50, 120]],
      dur: 120,
      rec: 'inspect_missing_only',
      missing: [{ startSec: 0, endSec: 50 }],
    },
    {
      req: [0, 600],
      watched: [[0, 180], [240, 420]],
      dur: 420,
      rec: 'inspect_missing_only',
      missing: [{ startSec: 180, endSec: 240 }],
    },
  ];

  let passed = 0;
  for (const c of cases) {
    const out = diffUnwatchedIntervals(c.req, c.watched, c.dur);
    const matchRec = out.recommendation === c.rec;
    const matchMissing = JSON.stringify(out.missingIntervals) === JSON.stringify(c.missing);
    if (matchRec && matchMissing) passed += 1;
  }

  return { passed, total: cases.length, score: Number((passed / cases.length).toFixed(4)) };
}

function runStoreAndSearchEval() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'media-memory-eval-'));
  const store = createMediaMemoryStore({ baseDir: tmpDir });

  try {
    // Seed Project A
    const docs = [
      {
        urlOrPath: 'https://youtu.be/vidAlpha001',
        title: '复古未来海报排版指南',
        summary: '霓虹色彩搭配与金属渐变字体设计思路',
        tags: ['设计', '复古'],
        segments: [
          {
            heading: '字体选择',
            content: '复古未来风格推荐使用锐利的几何无衬线字体搭配扫描线纹理。',
            startSec: 0,
            endSec: 90,
          },
        ],
      },
      {
        urlOrPath: 'https://www.bilibili.com/video/BV1eval00001',
        title: 'Remotion 自动化视频剪辑实战',
        summary: '使用 React 组件生成可编程动态字幕与转场',
        tags: ['视频', 'Remotion'],
        segments: [
          {
            heading: '时间轴架构',
            content: '通过 Sequence 与 interpolate 精确控制字幕淡入淡出和镜头节奏。',
            startSec: 0,
            endSec: 120,
          },
        ],
      },
      {
        urlOrPath: 'https://www.xiaohongshu.com/explore/evalnote0001',
        title: 'AI 提示词结构化模板',
        summary: '角色、目标、约束、验收四段式 Prompt 编写技巧',
        tags: ['AI', 'Prompt'],
        segments: [
          {
            heading: '模板拆解',
            content: '清晰定义 AI 输出格式可以显著降低返工概率，提升内容一致性。',
          },
        ],
      },
      {
        urlOrPath: 'https://www.douyin.com/video/7400000000000000099',
        title: '黄金三秒口播开头钩子',
        summary: '用反常识结论或具体痛点快速留住短视频观众',
        tags: ['口播', '短视频'],
        segments: [
          {
            heading: '常见误区',
            content: '避免冗长自我介绍，第一句直接抛出现实冲突和预期收益。',
            startSec: 0,
            endSec: 45,
          },
        ],
      },
      {
        urlOrPath: 'https://example.com/articles/sqlite-fts5-trigram',
        title: 'SQLite FTS5 Trigram Indexing Notes',
        summary: 'Handling short CJK queries via parameterized LIKE fallback',
        tags: ['SQLite', 'FTS5'],
        segments: [
          {
            heading: 'Short Query Pitfall',
            content: 'FTS5 trigram requires at least three characters per token; shorter Chinese queries need LIKE fallback.',
          },
        ],
      },
    ];

    for (const d of docs) {
      store.saveSource({ project: 'eval-alpha', ...d });
    }

    // Seed unrelated Project B
    store.saveSource({
      project: 'eval-beta',
      urlOrPath: 'https://example.com/secret-beta-doc',
      title: '机密财务季度报告',
      summary: '内部绝密数据，不应出现在其他项目中',
      tags: ['机密', '财务'],
      segments: [
        {
          heading: '保密条款',
          content: '跨项目隔离测试专用关键词：OMEGA_ISOLATION_TOKEN',
        },
      ],
    });

    // Cross-project isolation checks
    const isolationQueries = ['机密', 'OMEGA_ISOLATION_TOKEN', '财务', '复古', 'Remotion'];
    let isoPassed = 0;
    for (const q of isolationQueries) {
      const targetProject = q === '复古' || q === 'Remotion' ? 'eval-beta' : 'eval-alpha';
      const out = store.search({ project: targetProject, query: q });
      if (out.results.length === 0) isoPassed += 1;
    }
    const isolation = {
      passed: isoPassed,
      total: isolationQueries.length,
      score: Number((isoPassed / isolationQueries.length).toFixed(4)),
    };

    // Bilingual retrieval eval (short zh, long zh, short en, long en, mixed)
    const searchCases = [
      { query: '复古', expect: 'youtube:vidAlpha001' },
      { query: '复古未来', expect: 'youtube:vidAlpha001' },
      { query: 'Remotion', expect: 'bilibili:BV1eval00001' },
      { query: '字幕', expect: 'bilibili:BV1eval00001' },
      { query: 'AI', expect: 'xiaohongshu:evalnote0001' },
      { query: 'Prompt', expect: 'xiaohongshu:evalnote0001' },
      { query: '黄金三秒', expect: 'douyin:7400000000000000099' },
      { query: '口播', expect: 'douyin:7400000000000000099' },
      { query: 'trigram', expect: 'web:' }, // prefix match for generic web
      { query: 'SQLite LIKE', expect: 'web:' },
    ];

    let hitsAt3 = 0;
    let rrSum = 0;

    for (const sc of searchCases) {
      const out = store.search({ project: 'eval-alpha', query: sc.query, limit: 5 });
      const idx = out.results.findIndex((r) =>
        sc.expect.endsWith(':') ? r.sourceId.startsWith(sc.expect) : r.sourceId === sc.expect
      );
      if (idx !== -1 && idx < 3) hitsAt3 += 1;
      if (idx !== -1) rrSum += 1 / (idx + 1);
    }

    const recallAt3 = Number((hitsAt3 / searchCases.length).toFixed(4));
    const mrr = Number((rrSum / searchCases.length).toFixed(4));

    return {
      isolation,
      search: {
        totalQueries: searchCases.length,
        hitsAt3,
        recallAt3,
        mrr,
      },
    };
  } finally {
    store.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function runBlindBoxAndPrefsEval() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'media-memory-bb-eval-'));
  const store = createMediaMemoryStore({ baseDir: tmpDir });
  try {
    let passed = 0;
    const total = 3;

    // 1. Blind box self-check passes all steps
    const bb = store.runBlindBoxCheck({ code: '蓝鲸7742' });
    if (bb.ok && bb.steps.length === 4 && bb.steps.every((s) => s.passed)) passed += 1;

    // 2. Theme preference persistence survives re-creating store instance
    store.setUiPreferences({ theme: 'sky' });
    store.close();
    const store2 = createMediaMemoryStore({ baseDir: tmpDir });
    try {
      if (store2.getUiPreferences().theme === 'sky') passed += 1;
      // 3. Clearing blindbox leaves store clean
      const cleared = store2.clearBlindBoxCheck();
      if (cleared.cleared && store2.listProjects().projects.length === 0) passed += 1;
    } finally {
      store2.close();
    }

    return { passed, total, score: Number((passed / total).toFixed(4)) };
  } finally {
    store.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

const urlDedupe = runUrlDedupeEval();
const gap = runGapEval();
const { isolation, search } = runStoreAndSearchEval();
const blindBox = runBlindBoxAndPrefsEval();

const checks = [
  {
    name: 'URL 去重准确率',
    actual: urlDedupe.score,
    target: TARGETS.urlDedupeAccuracy,
    pass: urlDedupe.score >= TARGETS.urlDedupeAccuracy,
  },
  {
    name: '视频缺口计算准确率',
    actual: gap.score,
    target: TARGETS.gapAccuracy,
    pass: gap.score >= TARGETS.gapAccuracy,
  },
  {
    name: '跨项目隔离率',
    actual: isolation.score,
    target: TARGETS.crossProjectIsolation,
    pass: isolation.score >= TARGETS.crossProjectIsolation,
  },
  {
    name: '中英文检索 Recall@3',
    actual: search.recallAt3,
    target: TARGETS.searchRecallAt3,
    pass: search.recallAt3 >= TARGETS.searchRecallAt3,
  },
  {
    name: '中英文检索 MRR',
    actual: search.mrr,
    target: TARGETS.searchMrr,
    pass: search.mrr >= TARGETS.searchMrr,
  },
  {
    name: '盲盒自检与主题持久化',
    actual: blindBox.score,
    target: TARGETS.blindBoxAndPrefs,
    pass: blindBox.score >= TARGETS.blindBoxAndPrefs,
  },
];

const allPassed = checks.every((c) => c.pass);

const report = {
  passed: allPassed,
  metrics: {
    urlDedupeAccuracy: urlDedupe.score,
    gapAccuracy: gap.score,
    crossProjectIsolation: isolation.score,
    searchRecallAt3: search.recallAt3,
    searchMrr: search.mrr,
    blindBoxAndPrefs: blindBox.score,
  },
  targets: TARGETS,
  details: { urlDedupe, gap, isolation, search, blindBox },
};

process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
process.stdout.write('\n--- 黄金评测汇总 ---\n');
for (const c of checks) {
  const pct = (c.actual * 100).toFixed(1);
  const tgt = c.name.includes('MRR') ? c.target.toFixed(2) : `${(c.target * 100).toFixed(1)}%`;
  const val = c.name.includes('MRR') ? c.actual.toFixed(4) : `${pct}%`;
  process.stdout.write(`${c.pass ? 'PASS' : 'FAIL'} ${c.name}: ${val} (target >= ${tgt})\n`);
}

process.exit(allPassed ? 0 : 1);

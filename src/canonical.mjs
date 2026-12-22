import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const TRACKING_PARAMS = new Set([
  'spm_id_from',
  'vd_source',
  'share_source',
  'share_medium',
  'share_plat',
  'share_tag',
  'share_from',
  'share_session_id',
  'share_token',
  'share_times',
  'xsec_source',
  'xsec_token',
  'fbclid',
  'gclid',
  'dclid',
  'msclkid',
  'yclid',
  'igshid',
  'igsh',
  'si',
  'feature',
  'from_spmid',
  'from_source',
  'unique_k',
  'timestamp',
  'bbid',
  'ts',
  'ref',
  'ref_src',
  'ref_url',
  'buvid',
  'is_story_h5',
  'plat_id',
  'seid',
  'mc_cid',
  'mc_eid',
  '_hsenc',
  '_hsmi',
  'mkt_tok',
]);

const TIME_PARAMS = new Set(['t', 'start', 'time_continue']);

function isTrackingParam(key) {
  const lower = key.toLowerCase();
  if (lower.startsWith('utm_')) return true;
  return TRACKING_PARAMS.has(lower);
}

function sha256Short(value) {
  return crypto.createHash('sha256').update(value).digest('hex').slice(0, 16);
}

/**
 * Parse a timestamp or duration string (e.g. "75", "75s", "1m15s", "1h2m3s", "01:15", "1:02:03")
 * into a non-negative integer number of seconds, or null if invalid.
 */
export function parseTimeToSeconds(raw) {
  if (raw === null || raw === undefined) return null;

  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw < 0) return null;
    return Math.floor(raw);
  }

  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return null;

  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const val = Number(trimmed);
    return Number.isFinite(val) && val >= 0 ? Math.floor(val) : null;
  }

  if (/^\d+(?:\.\d+)?s$/.test(trimmed)) {
    const val = Number(trimmed.slice(0, -1));
    return Number.isFinite(val) && val >= 0 ? Math.floor(val) : null;
  }

  // Colon format: MM:SS or HH:MM:SS
  const colonMatch = trimmed.match(/^(\d+):([0-5]?\d)(?::([0-5]?\d))?$/);
  if (colonMatch) {
    const a = Number(colonMatch[1]);
    const b = Number(colonMatch[2]);
    const c = colonMatch[3] !== undefined ? Number(colonMatch[3]) : null;
    return c === null ? a * 60 + b : a * 3600 + b * 60 + c;
  }

  // Unit format: 1h2m3s, 1m15s, 2h, 45m, 10s
  const unitMatch = trimmed.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/);
  if (unitMatch && (unitMatch[1] || unitMatch[2] || unitMatch[3])) {
    const hours = Number(unitMatch[1] || 0);
    const minutes = Number(unitMatch[2] || 0);
    const seconds = Number(unitMatch[3] || 0);
    return hours * 3600 + minutes * 60 + seconds;
  }

  return null;
}

/**
 * Format seconds as mm:ss (or hh:mm:ss when >= 3600).
 */
export function formatSeconds(sec) {
  if (!Number.isFinite(sec) || sec < 0) return '00:00';
  const total = Math.floor(sec);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return h > 0 ? `${pad(h)}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

function extractHashTime(hash) {
  if (!hash) return null;
  const cleaned = hash.startsWith('#') ? hash.slice(1) : hash;
  const direct = cleaned.match(/(?:^|[&;])t=([^&;]+)/i);
  if (direct) return parseTimeToSeconds(decodeURIComponent(direct[1]));
  return null;
}

function extractRequestedTime(urlObj) {
  for (const [k, v] of urlObj.searchParams.entries()) {
    if (TIME_PARAMS.has(k.toLowerCase())) {
      const parsed = parseTimeToSeconds(v);
      if (parsed !== null) return parsed;
    }
  }
  return extractHashTime(urlObj.hash);
}

const IMAGE_EXT_RE = /\.(?:png|jpe?g|webp|gif|avif|bmp|heic|heif|tiff?)$/i;

/**
 * Determine whether a local file path or URL pathname points to an image file.
 * Query parameters (e.g. `?cover=a.jpg`) are ignored so normal web pages are not misclassified.
 */
export function isImagePathOrUrl(input) {
  if (typeof input !== 'string' || !input.trim()) return false;
  const trimmed = input.trim();
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      return IMAGE_EXT_RE.test(parsed.pathname);
    } catch {
      return false;
    }
  }
  if (/^file:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      return IMAGE_EXT_RE.test(parsed.pathname);
    } catch {
      return false;
    }
  }
  return IMAGE_EXT_RE.test(trimmed);
}

function canonicalizeLocalPath(input) {
  let filePath = input;
  let requestedTimeSec = null;

  if (/^file:\/\//i.test(input)) {
    const hashIdx = input.indexOf('#');
    let withoutHash = input;
    if (hashIdx !== -1) {
      requestedTimeSec = extractHashTime(input.slice(hashIdx));
      withoutHash = input.slice(0, hashIdx);
    }
    filePath = fileURLToPath(withoutHash);
  }

  const resolved = path.resolve(filePath);
  const platformId = sha256Short(resolved);
  const isImage = IMAGE_EXT_RE.test(resolved);
  return {
    sourceId: `local:${platformId}`,
    platform: 'local',
    platformId,
    canonicalUrl: pathToFileURL(resolved).href,
    requestedTimeSec,
    isVideo: false,
    isImage,
    localPath: resolved,
  };
}

function normalizeHost(hostname) {
  return hostname.toLowerCase().replace(/\.$/, '');
}

function matchYouTube(urlObj) {
  const host = normalizeHost(urlObj.hostname);
  const ytHosts = new Set([
    'youtu.be',
    'youtube.com',
    'www.youtube.com',
    'm.youtube.com',
    'music.youtube.com',
    'youtube-nocookie.com',
    'www.youtube-nocookie.com',
  ]);
  if (!ytHosts.has(host)) return null;

  let videoId = null;
  if (host === 'youtu.be') {
    const m = urlObj.pathname.match(/^\/([A-Za-z0-9_-]{6,})/);
    if (m) videoId = m[1];
  } else if (urlObj.pathname === '/watch') {
    const v = urlObj.searchParams.get('v');
    if (v && /^[A-Za-z0-9_-]{6,}$/.test(v.trim())) {
      videoId = v.trim();
    }
  } else {
    const m = urlObj.pathname.match(/^\/(?:shorts|embed|live)\/([A-Za-z0-9_-]{6,})/);
    if (m) videoId = m[1];
  }

  if (!videoId) return null;

  return {
    sourceId: `youtube:${videoId}`,
    platform: 'youtube',
    platformId: videoId,
    canonicalUrl: `https://www.youtube.com/watch?v=${videoId}`,
    requestedTimeSec: extractRequestedTime(urlObj),
    isVideo: true,
  };
}

function matchBilibili(urlObj) {
  const host = normalizeHost(urlObj.hostname);
  if (
    host !== 'bilibili.com' &&
    host !== 'www.bilibili.com' &&
    host !== 'm.bilibili.com'
  ) {
    return null;
  }

  const m = urlObj.pathname.match(/^\/video\/((BV[0-9A-Za-z]+)|(av\d+))/i);
  if (!m) return null;

  const rawId = m[1];
  const baseId = /^av/i.test(rawId) ? rawId.toLowerCase() : `BV${rawId.slice(2)}`;

  const pRaw = urlObj.searchParams.get('p');
  const pNum = pRaw && /^\d+$/.test(pRaw.trim()) ? Number(pRaw.trim()) : 1;
  const hasPage = Number.isInteger(pNum) && pNum > 1;
  const platformId = hasPage ? `${baseId}:p${pNum}` : baseId;
  const canonicalUrl = hasPage
    ? `https://www.bilibili.com/video/${baseId}?p=${pNum}`
    : `https://www.bilibili.com/video/${baseId}`;

  return {
    sourceId: `bilibili:${platformId}`,
    platform: 'bilibili',
    platformId,
    canonicalUrl,
    requestedTimeSec: extractRequestedTime(urlObj),
    isVideo: true,
  };
}

function matchXiaohongshu(urlObj) {
  const host = normalizeHost(urlObj.hostname);
  if (
    host !== 'xiaohongshu.com' &&
    host !== 'www.xiaohongshu.com' &&
    host !== 'm.xiaohongshu.com'
  ) {
    return null;
  }

  const m = urlObj.pathname.match(
    /^\/(?:explore|discovery\/item|user\/profile\/[^/]+)\/([0-9A-Za-z]+)/
  );
  if (!m) return null;

  const noteId = m[1];
  return {
    sourceId: `xiaohongshu:${noteId}`,
    platform: 'xiaohongshu',
    platformId: noteId,
    canonicalUrl: `https://www.xiaohongshu.com/explore/${noteId}`,
    requestedTimeSec: extractRequestedTime(urlObj),
    isVideo: false,
  };
}

function matchDouyin(urlObj) {
  const host = normalizeHost(urlObj.hostname);
  const dyHosts = new Set([
    'douyin.com',
    'www.douyin.com',
    'm.douyin.com',
    'iesdouyin.com',
    'www.iesdouyin.com',
  ]);
  if (!dyHosts.has(host)) return null;

  let itemId = null;
  const pathMatch = urlObj.pathname.match(/^\/(?:share\/)?(?:video|note)\/(\d+)/);
  if (pathMatch) {
    itemId = pathMatch[1];
  } else {
    const modalId = urlObj.searchParams.get('modal_id');
    if (modalId && /^\d+$/.test(modalId.trim())) {
      itemId = modalId.trim();
    }
  }

  if (!itemId) return null;

  return {
    sourceId: `douyin:${itemId}`,
    platform: 'douyin',
    platformId: itemId,
    canonicalUrl: `https://www.douyin.com/video/${itemId}`,
    requestedTimeSec: extractRequestedTime(urlObj),
    isVideo: true,
  };
}

function matchXTwitter(urlObj) {
  const host = normalizeHost(urlObj.hostname);
  if (
    host !== 'x.com' &&
    host !== 'www.x.com' &&
    host !== 'twitter.com' &&
    host !== 'www.twitter.com' &&
    host !== 'mobile.twitter.com'
  ) {
    return null;
  }

  const m = urlObj.pathname.match(/^\/([A-Za-z0-9_]{1,30})\/status\/(\d+)/);
  if (!m) return null;

  const handle = m[1].toLowerCase();
  const statusId = m[2];
  return {
    sourceId: `x:${statusId}`,
    platform: 'x',
    platformId: statusId,
    canonicalUrl: `https://x.com/${handle}/status/${statusId}`,
    requestedTimeSec: extractRequestedTime(urlObj),
    isVideo: false,
  };
}

const WEIBO_RESERVED_SEGMENTS = new Set([
  'detail',
  'status',
  'statuses',
  'profile',
  'photos',
  'photo',
  'fans',
  'follow',
  'following',
  'followers',
  'home',
  'article',
  'articles',
  'ttarticle',
  'video',
  'videos',
  'search',
  'hot',
  'fav',
  'favorites',
  'message',
  'messages',
  'chat',
  'dm',
  'setting',
  'settings',
  'u',
  'p',
]);

function matchWeibo(urlObj) {
  const host = normalizeHost(urlObj.hostname);
  if (
    host !== 'weibo.com' &&
    host !== 'www.weibo.com' &&
    host !== 'm.weibo.cn' &&
    host !== 'weibo.cn' &&
    host !== 'www.weibo.cn'
  ) {
    return null;
  }

  let postId = null;
  const detailMatch = urlObj.pathname.match(/^\/(?:(?:\d+)\/)?(?:detail|status)\/([0-9A-Za-z]+)\/?$/i);
  if (detailMatch) {
    postId = detailMatch[1];
  } else {
    const uidPostMatch = urlObj.pathname.match(/^\/(\d+)\/([0-9A-Za-z]{6,})\/?$/);
    if (uidPostMatch && !WEIBO_RESERVED_SEGMENTS.has(uidPostMatch[2].toLowerCase())) {
      postId = uidPostMatch[2];
    }
  }
  if (!postId) return null;

  return {
    sourceId: `weibo:${postId}`,
    platform: 'weibo',
    platformId: postId,
    canonicalUrl: `https://weibo.com/detail/${postId}`,
    requestedTimeSec: extractRequestedTime(urlObj),
    isVideo: false,
  };
}

export function canonicalizeGenericWebUrl(input) {
  const urlObj = new URL(input);
  return canonicalizeGenericWeb(urlObj);
}

function canonicalizeGenericWeb(urlObj) {
  const protocol = urlObj.protocol.toLowerCase();
  const hostname = normalizeHost(urlObj.hostname);
  const isDefaultPort =
    (protocol === 'http:' && urlObj.port === '80') ||
    (protocol === 'https:' && urlObj.port === '443') ||
    !urlObj.port;
  const hostPart = isDefaultPort ? hostname : `${hostname}:${urlObj.port}`;

  let pathname = urlObj.pathname.replace(/\/{2,}/g, '/');
  if (pathname.length > 1 && pathname.endsWith('/')) {
    pathname = pathname.replace(/\/+$/, '') || '/';
  }

  const keptParams = [];
  for (const [k, v] of urlObj.searchParams.entries()) {
    if (isTrackingParam(k)) continue;
    keptParams.push([k, v]);
  }
  keptParams.sort(([ka, va], [kb, vb]) => {
    if (ka < kb) return -1;
    if (ka > kb) return 1;
    if (va < vb) return -1;
    if (va > vb) return 1;
    return 0;
  });

  const sortedParams = new URLSearchParams();
  for (const [k, v] of keptParams) {
    sortedParams.append(k, v);
  }
  const query = sortedParams.toString();
  const canonicalUrl = `${protocol}//${hostPart}${pathname}${query ? `?${query}` : ''}`;
  const platformId = sha256Short(canonicalUrl);

  return {
    sourceId: `web:${platformId}`,
    platform: 'web',
    platformId,
    canonicalUrl,
    requestedTimeSec: extractRequestedTime(urlObj),
    isVideo: false,
  };
}

/**
 * Canonicalize a media URL or local file path for deduplication.
 */
export function canonicalizeSource(input) {
  if (typeof input !== 'string' || !input.trim()) {
    throw new TypeError('urlOrPath must be a non-empty string');
  }

  const trimmed = input.trim();

  if (/^file:\/\//i.test(trimmed) || path.isAbsolute(trimmed)) {
    return canonicalizeLocalPath(trimmed);
  }

  let urlObj;
  try {
    urlObj = new URL(trimmed);
  } catch {
    throw new TypeError(`Invalid URL or absolute file path: ${trimmed}`);
  }

  if (urlObj.protocol !== 'http:' && urlObj.protocol !== 'https:') {
    throw new TypeError(`Unsupported URL protocol: ${urlObj.protocol}`);
  }

  return (
    matchYouTube(urlObj) ||
    matchBilibili(urlObj) ||
    matchXiaohongshu(urlObj) ||
    matchDouyin(urlObj) ||
    matchXTwitter(urlObj) ||
    matchWeibo(urlObj) ||
    canonicalizeGenericWeb(urlObj)
  );
}

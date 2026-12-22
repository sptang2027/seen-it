function normalizeInterval(raw) {
  if (!raw) return null;
  let startSec;
  let endSec;

  if (Array.isArray(raw)) {
    if (raw.length < 2) return null;
    [startSec, endSec] = raw;
  } else if (typeof raw === 'object') {
    startSec = raw.startSec ?? raw.start;
    endSec = raw.endSec ?? raw.end;
  } else {
    return null;
  }

  if (
    typeof startSec !== 'number' ||
    typeof endSec !== 'number' ||
    !Number.isFinite(startSec) ||
    !Number.isFinite(endSec) ||
    startSec < 0 ||
    endSec < 0 ||
    endSec <= startSec
  ) {
    return null;
  }

  return { startSec, endSec };
}

/**
 * Filter invalid/negative/zero-length intervals, sort, and merge overlapping
 * or adjacent intervals separated by at most gapToleranceSec seconds.
 */
export function mergeIntervals(intervals, gapToleranceSec = 1) {
  if (!Array.isArray(intervals) || intervals.length === 0) return [];
  const tolerance =
    Number.isFinite(gapToleranceSec) && gapToleranceSec >= 0 ? gapToleranceSec : 0;

  const valid = [];
  for (const item of intervals) {
    const norm = normalizeInterval(item);
    if (norm) valid.push(norm);
  }
  if (valid.length === 0) return [];

  valid.sort((a, b) => a.startSec - b.startSec || a.endSec - b.endSec);

  const merged = [{ startSec: valid[0].startSec, endSec: valid[0].endSec }];
  for (let i = 1; i < valid.length; i += 1) {
    const next = valid[i];
    const current = merged[merged.length - 1];
    if (next.startSec <= current.endSec + tolerance) {
      current.endSec = Math.max(current.endSec, next.endSec);
    } else {
      merged.push({ startSec: next.startSec, endSec: next.endSec });
    }
  }

  return merged;
}

/**
 * Compute covered intervals, missing unwatched gaps, coverageRatio, and recommendation.
 */
export function diffUnwatchedIntervals(requestedRange, watchedIntervals = [], durationSec = null) {
  const hasDuration = Number.isFinite(durationSec) && durationSec > 0;
  let req = normalizeInterval(requestedRange);

  if (!req && hasDuration) {
    req = { startSec: 0, endSec: durationSec };
  }

  if (!req) {
    return {
      requestedRange: null,
      coveredIntervals: [],
      missingIntervals: [],
      coverageRatio: 0,
      recommendation: 'fetch_new',
    };
  }

  if (hasDuration && req.startSec < durationSec && req.endSec > durationSec) {
    req = { startSec: req.startSec, endSec: durationSec };
  }

  const mergedWatched = mergeIntervals(watchedIntervals, 1);
  const coveredIntervals = [];
  for (const interval of mergedWatched) {
    const startSec = Math.max(req.startSec, interval.startSec);
    const endSec = Math.min(req.endSec, interval.endSec);
    if (endSec > startSec) {
      coveredIntervals.push({ startSec, endSec });
    }
  }

  const missingIntervals = [];
  let cursor = req.startSec;
  for (const cov of coveredIntervals) {
    if (cov.startSec > cursor) {
      missingIntervals.push({ startSec: cursor, endSec: cov.startSec });
    }
    cursor = Math.max(cursor, cov.endSec);
  }
  if (cursor < req.endSec) {
    missingIntervals.push({ startSec: cursor, endSec: req.endSec });
  }

  const totalSec = req.endSec - req.startSec;
  const coveredSec = coveredIntervals.reduce((acc, cur) => acc + (cur.endSec - cur.startSec), 0);
  const rawRatio = totalSec > 0 ? coveredSec / totalSec : 0;
  const coverageRatio = Math.min(1, Math.max(0, Number(rawRatio.toFixed(4))));

  let recommendation;
  if (missingIntervals.length === 0) {
    recommendation = 'reuse_memory';
  } else if (coveredIntervals.length > 0) {
    recommendation = 'inspect_missing_only';
  } else {
    recommendation = 'fetch_new';
  }

  return {
    requestedRange: req,
    coveredIntervals,
    missingIntervals,
    coverageRatio,
    recommendation,
  };
}

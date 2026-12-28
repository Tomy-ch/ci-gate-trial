/** 待ちの長さは、すべてミリ秒。 */
const SECOND = 1000;

/** 起動からこの時間で結論が出なければ、赤で終える。job の `timeout-minutes` より短く保つ。 */
export const DEADLINE = 25 * 60 * SECOND;

/** 計測の workflow が終わるのを待つ期限。前後の job と、順番を待つ時間も含む。job の `timeout-minutes` より短く保つ。 */
export const MEASUREMENT_DEADLINE = 60 * 60 * SECOND;

/** 1 回の通信に許す時間。 */
export const REQUEST_TIMEOUT = 30 * SECOND;

/** 全部終わった一覧を、もう 1 度読むまでの間隔。 */
export const CONFIRM_INTERVAL = 5 * SECOND;

const FAST_INTERVAL = 20 * SECOND;
const SLOW_INTERVAL = 60 * SECOND;
const SLOW_AFTER = 5 * 60 * SECOND;

/** この数を切ったら、枠が戻るまで待つ。枠はリポジトリの全部の実行で分け合う。 */
const RESERVED_REQUESTS = 100;

/**
 * 次に一覧を読むまでの間隔を決める。
 *
 * @param elapsed - 起動からの時間
 * @returns 待つ時間
 */
export function pollInterval(elapsed: number): number {
  return elapsed < SLOW_AFTER ? FAST_INTERVAL : SLOW_INTERVAL;
}

/**
 * GitHub の応答が求める待ちを読む。
 *
 * @param headers - 応答の header の読み取り。無ければ null
 * @param now - 今の時刻
 * @returns 待つ時間。待たなくてよければ 0
 */
export function requestedPause(headers: (name: string) => string | null, now: number): number {
  const retryAfter = readNumber(headers("retry-after"));
  if (retryAfter !== null) return retryAfter * SECOND;

  const remaining = readNumber(headers("x-ratelimit-remaining"));
  const reset = readNumber(headers("x-ratelimit-reset"));
  if (remaining === null || reset === null || remaining >= RESERVED_REQUESTS) return 0;
  return Math.max(0, reset * SECOND - now);
}

/**
 * header の値を、0 以上の数として読む。
 *
 * @param value - header の値
 * @returns 読んだ数。無い、または数でなければ null
 */
function readNumber(value: string | null): number | null {
  return value !== null && /^\d+$/.test(value) ? Number(value) : null;
}

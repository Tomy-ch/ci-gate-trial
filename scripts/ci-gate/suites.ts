import { asArray, asNumber, asRecord, asString } from "./answer.ts";
import type { Run } from "./runs.ts";

/** 実行 1 つの結果をまとめる check suite。 */
export type Suite = {
  readonly id: number;
  /** 終わっていれば結論、終わっていなければ null。 */
  readonly conclusion: string | null;
};

/** 一覧の 1 ページ。`ids` は、GitHub Actions でないものも含めた全部の id。 */
export type SuitesPage = {
  readonly total: number;
  readonly ids: readonly number[];
  readonly suites: readonly Suite[];
};

/**
 * check suite の一覧の 1 ページから、GitHub Actions のものを読む。
 *
 * @param body - GitHub の応答の本文
 * @returns 全体の件数と、このページの check suite
 * @throws 応答が読めないとき
 */
export function parseSuitesPage(body: string): SuitesPage {
  const page = asRecord(JSON.parse(body), "応答");
  const entries = asArray(page["check_suites"], "check_suites").map((entry) =>
    asRecord(entry, "check suite"),
  );

  return {
    total: asNumber(page["total_count"], "total_count"),
    ids: entries.map(({ id }) => asNumber(id, "id")),
    suites: entries
      .filter(({ app }) => asRecord(app, "app")["slug"] === "github-actions")
      .map((suite) => ({
        id: asNumber(suite["id"], "id"),
        conclusion:
          suite["status"] === "completed" ? asString(suite["conclusion"], "conclusion") : null,
      })),
  };
}

/**
 * check suite の一覧に、欠けと重なりが無いか。
 *
 * @param pages - 読んだ順のページ
 * @returns 重なりが無く、どのページの件数も読んだ数と同じなら true
 */
export function isWhole(pages: readonly SuitesPage[]): boolean {
  const ids = pages.flatMap((page) => page.ids);
  return new Set(ids).size === ids.length && pages.every(({ total }) => total === ids.length);
}

/**
 * 実行の一覧と check suite の一覧の食い違いを挙げる。
 *
 * @remarks
 * GitHub の実行の一覧は、件数の合ったまま実行を落とすことがあります。実行には必ず check suite が
 * 1 つあるので、別に読んだその一覧と突き合わせます。
 *
 * @param suites - 同じ head の check suite
 * @param listed - 実行の一覧にある check suite の id
 * @param judged - 結論に使った実行
 * @returns 食い違いごとの 1 行。無ければ空
 */
export function findMismatches(
  suites: readonly Suite[],
  listed: ReadonlySet<number>,
  judged: readonly Run[],
): string[] {
  const conclusions = new Map(suites.map(({ id, conclusion }) => [id, conclusion]));

  return [
    ...suites.filter(({ id }) => !listed.has(id)).map(({ id }) => `一覧に無い実行（suite ${id}）`),
    ...judged
      .filter(({ suiteId, conclusion }) => conclusions.get(suiteId) !== conclusion)
      .map(({ name }) => `${name}（2 つの一覧で結論が違う）`),
  ];
}

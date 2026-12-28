/** workflow の実行 1 つ。判定に使う項目だけを持つ。 */
export type Run = {
  readonly id: number;
  readonly workflowId: number;
  readonly runNumber: number;
  readonly name: string;
  /** workflow 定義のパス。 */
  readonly path: string;
  /** 終わっていれば結論、終わっていなければ null。 */
  readonly conclusion: string | null;
  /** GitHub がこの実行に結び付けた PR の番号。fork からの PR では空になる。 */
  readonly pullRequests: readonly number[];
};

/** 一覧の 1 ページ。 */
export type RunsPage = { readonly total: number; readonly runs: readonly Run[] };

/**
 * 実行の一覧の 1 ページを読む。
 *
 * @param body - GitHub の応答の本文
 * @returns 全体の件数と、このページの実行
 * @throws 応答が読めないとき、欠けた項目があるとき
 */
export function parseRunsPage(body: string): RunsPage {
  const page = asRecord(JSON.parse(body), "応答");
  const runs = page["workflow_runs"];
  if (!Array.isArray(runs)) throw new TypeError("workflow_runs が配列として読めません");

  return { total: asNumber(page["total_count"], "total_count"), runs: runs.map(parseRun) };
}

/**
 * 実行 1 つを読む。
 *
 * @param value - 応答の 1 件
 * @returns 読んだ実行
 * @throws 欠けた項目があるとき
 */
function parseRun(value: unknown): Run {
  const run = asRecord(value, "実行");
  const pullRequests = run["pull_requests"];
  if (!Array.isArray(pullRequests)) throw new TypeError("pull_requests が配列として読めません");

  const path = asString(run["path"], "path");

  return {
    id: asNumber(run["id"], "id"),
    workflowId: asNumber(run["workflow_id"], "workflow_id"),
    runNumber: asNumber(run["run_number"], "run_number"),
    name: typeof run["name"] === "string" ? run["name"] : path,
    path,
    conclusion:
      asString(run["status"], "status") === "completed"
        ? asString(run["conclusion"], "conclusion")
        : null,
    pullRequests: pullRequests.map((entry) =>
      asNumber(asRecord(entry, "pull_requests の要素")["number"], "number"),
    ),
  };
}

/**
 * 値を object として受け取る。
 *
 * @param value - 応答の値
 * @param name - 例外に出す項目の名前
 * @returns 渡された値
 * @throws object でないとき
 */
function asRecord(value: unknown, name: string): Readonly<Record<string, unknown>> {
  if (typeof value !== "object" || value === null) {
    throw new TypeError(`${name} が object として読めません`);
  }
  return value as Readonly<Record<string, unknown>>;
}

/**
 * 値を数として受け取る。
 *
 * @param value - 応答の値
 * @param name - 例外に出す項目の名前
 * @returns 渡された値
 * @throws 数でないとき
 */
function asNumber(value: unknown, name: string): number {
  if (typeof value !== "number") throw new TypeError(`${name} が数として読めません`);
  return value;
}

/**
 * 値を文字列として受け取る。
 *
 * @param value - 応答の値
 * @param name - 例外に出す項目の名前
 * @returns 渡された値
 * @throws 文字列でないとき
 */
function asString(value: unknown, name: string): string {
  if (typeof value !== "string") throw new TypeError(`${name} が文字列として読めません`);
  return value;
}

/** ページを 1 つの一覧にまとめた結果。 */
export type Listing =
  | { readonly kind: "complete"; readonly runs: readonly Run[]; readonly self: Run }
  | { readonly kind: "inconsistent"; readonly reason: string };

/**
 * ページを 1 つの一覧にまとめ、欠けが無いことを確かめる。
 *
 * @remarks
 * ページを読む間に実行が増えると境目が動き、欠けと重なりが同時に起こります。件数だけの照合は
 * それを通すので、id の重なりも見ます。
 *
 * @param pages - 読んだ順のページ
 * @param selfId - この gate が動いている実行の id。どの一覧にも必ず載る
 * @returns まとめた一覧。欠けがありうるなら、その理由
 */
export function assembleRuns(pages: readonly RunsPage[], selfId: number): Listing {
  const runs = pages.flatMap((page) => page.runs);
  const inconsistent = (reason: string): Listing => ({ kind: "inconsistent", reason });

  if (pages.some(({ total }) => total !== runs.length)) {
    return inconsistent("一覧の件数が、読んだ数と合いません");
  }
  if (new Set(runs.map(({ id }) => id)).size !== runs.length) {
    return inconsistent("一覧に同じ実行が 2 度あります");
  }
  const self = runs.find(({ id }) => id === selfId);
  return self === undefined
    ? inconsistent("一覧に、この gate の実行がありません")
    : { kind: "complete", runs, self };
}

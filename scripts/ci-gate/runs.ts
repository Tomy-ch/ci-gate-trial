import { asArray, asNumber, asRecord, asString, asTime } from "./answer.ts";

/** workflow の実行 1 つ。判定に使う項目だけを持つ。 */
export type Run = {
  readonly id: number;
  readonly workflowId: number;
  readonly runNumber: number;
  /** 何度目の試行か。再実行すると増える。 */
  readonly attempt: number;
  /** この実行の結果をまとめる check suite の id。 */
  readonly suiteId: number;
  /** 起動した出来事。 */
  readonly event: string;
  /** 作られた時刻。再実行しても変わらない。 */
  readonly createdAt: number;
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
  const runs = asArray(page["workflow_runs"], "workflow_runs");

  return { total: asNumber(page["total_count"], "total_count"), runs: runs.map(parseRun) };
}

/**
 * 実行 1 つを読む。
 *
 * @param value - 応答の 1 件
 * @returns 読んだ実行
 * @throws 項目が欠けているか、読めないとき
 */
function parseRun(value: unknown): Run {
  const run = asRecord(value, "実行");
  const pullRequests = asArray(run["pull_requests"], "pull_requests");
  const path = asString(run["path"], "path");

  return {
    id: asNumber(run["id"], "id"),
    workflowId: asNumber(run["workflow_id"], "workflow_id"),
    runNumber: asNumber(run["run_number"], "run_number"),
    attempt: asNumber(run["run_attempt"], "run_attempt"),
    suiteId: asNumber(run["check_suite_id"], "check_suite_id"),
    event: asString(run["event"], "event"),
    createdAt: asTime(run["created_at"], "created_at"),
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

/** ページを 1 つの一覧にまとめた結果。 */
export type Listing =
  | {
      readonly kind: "complete";
      /** `pull_request` で起動した実行。 */
      readonly runs: readonly Run[];
      readonly self: Run;
      /** 何で起動したかによらず、一覧にある実行の全部の check suite。 */
      readonly suiteIds: ReadonlySet<number>;
    }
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
    : {
        kind: "complete",
        runs: runs.filter(({ event }) => event === "pull_request"),
        self,
        suiteIds: new Set(runs.map(({ suiteId }) => suiteId)),
      };
}

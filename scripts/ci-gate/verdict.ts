import type { Run } from "./runs.ts";

/** 別の必須チェックとして答えを出す workflow。 */
const REQUIRED_SEPARATELY: ReadonlySet<string> = new Set([
  ".github/workflows/baseline-approval.yaml",
  ".github/workflows/label-gate.yaml",
]);

/** 赤と数えない結論。ここに無い結論は、知らないものも含めて赤にする。 */
const PASSING: ReadonlySet<string> = new Set(["success", "skipped", "neutral"]);

/**
 * `needs` で待った job のうち、通っていないものを挙げる。
 *
 * @param source - `toJSON(needs)` の文字列
 * @returns 通っていない job の名前と結果
 * @throws 読めないとき、1 つも載っていないとき
 */
export function findFailedNeeds(source: string): string[] {
  const needs: unknown = JSON.parse(source);
  if (typeof needs !== "object" || needs === null || Array.isArray(needs)) {
    throw new TypeError("needs が object として読めません");
  }

  const jobs = Object.entries(needs as Readonly<Record<string, { result?: unknown } | null>>);
  if (jobs.length === 0) throw new Error("needs に job が 1 つもありません");

  return jobs
    .filter(([, job]) => job?.result !== "success")
    .map(([id, job]) => `${id}（${String(job?.result)}）`);
}

/** ほかの実行を見た結果。 */
export type RunsVerdict = {
  /** 赤い実行。 */
  readonly failed: readonly Run[];
  /** まだ終わっていない実行。 */
  readonly pending: readonly Run[];
  /** 判定の対象にした実行。 */
  readonly judged: readonly Run[];
};

/**
 * 同じ head のほかの実行を見て、赤と未完了を分ける。
 *
 * @remarks
 * **失敗は、同じ workflow の後の実行が緑でも消えません。** ラベルを条件に重い step を走らせる
 * workflow では、後の実行が何も検査せずに緑で終わることがあるためです。消えるのは、その実行を
 * 再実行して緑になったときで、id が同じなので一覧の結論が入れ替わります。
 *
 * 再実行を取り消したときは、後の実行があっても赤です。前の試行が失敗していても、一覧に残るのは
 * 取り消しだけになるためです。
 *
 * PR に結び付いていない実行は、この PR のものかもしれないので、赤と未完了には数えます。この gate の
 * workflow の後の実行も同じです。取り消しを消す側には使いません。
 *
 * @param runs - 同じ head の実行の一覧
 * @param self - この gate が動いている実行
 * @param pullRequest - この gate が答える PR の番号
 * @returns 赤い実行と、まだ終わっていない実行
 */
export function judgeRuns(runs: readonly Run[], self: Run, pullRequest: number): RunsVerdict {
  const judged = runs.filter((run) => {
    if (REQUIRED_SEPARATELY.has(run.path.replace(/@.*$/, ""))) return false;
    if (run.pullRequests.length === 0) {
      return run.workflowId !== self.workflowId || isNewer(run, self);
    }
    return run.workflowId !== self.workflowId && run.pullRequests.includes(pullRequest);
  });

  return {
    failed: judged.filter((run) => isRed(run, judged, pullRequest)),
    pending: judged.filter(({ conclusion }) => conclusion === null),
    judged,
  };
}

/**
 * 実行 1 つを赤と数えるか。
 *
 * @param run - 見る実行
 * @param runs - 判定の対象の全部
 * @param pullRequest - この gate が答える PR の番号
 * @returns 赤と数えるなら true
 */
function isRed(run: Run, runs: readonly Run[], pullRequest: number): boolean {
  if (run.conclusion === null || PASSING.has(run.conclusion)) return false;
  if (run.conclusion !== "cancelled") return true;

  if (run.attempt > 1 || !run.pullRequests.includes(pullRequest)) return true;

  // 同じ PR の後の実行に場所を譲った取り消しは、結論を持たないだけで失敗ではない。
  return !runs.some(
    (other) =>
      isNewer(other, run) &&
      other.pullRequests.includes(pullRequest) &&
      other.conclusion !== "cancelled",
  );
}

/**
 * 同じ workflow の、後に起動した実行か。再実行しても番号は変わらない。
 *
 * @param run - 見る実行
 * @param base - 比べる実行
 * @returns 後の実行なら true
 */
function isNewer(run: Run, base: Run): boolean {
  return run.workflowId === base.workflowId && run.runNumber > base.runNumber;
}

/**
 * 同じ PR に、この gate より新しい実行があるか。
 *
 * @param runs - この gate の workflow の、同じ branch の実行
 * @param self - この gate が動いている実行
 * @param pullRequest - この gate が答える PR の番号
 * @returns 新しい実行があれば true
 */
export function isSuperseded(runs: readonly Run[], self: Run, pullRequest: number): boolean {
  return runs.some((run) => isNewer(run, self) && run.pullRequests.includes(pullRequest));
}

import { asArray, asRecord, asString, asTime } from "./answer.ts";
import type { Run } from "./runs.ts";
import { judgeRuns } from "./verdict.ts";

/** ラベルと、それが計測を始める workflow。 */
export const MEASUREMENTS: ReadonlyMap<string, string> = new Map([
  ["run-a11y", ".github/workflows/a11y.yaml"],
  ["run-lighthouse", ".github/workflows/lighthouse.yaml"],
]);

/** ラベルの付け外し 1 回。 */
export type LabelChange = {
  readonly label: string;
  readonly attached: boolean;
  readonly at: number;
};

/** 付け外しの一覧の 1 ページ。`size` は、付け外しでないものも含めた件数。 */
export type ChangesPage = { readonly size: number; readonly changes: readonly LabelChange[] };

/** ラベル 1 つでの、計測の頼み。 */
export type MeasurementRequest = {
  readonly label: string;
  readonly workflow: string;
  /** いま付いているか。 */
  readonly attached: boolean;
  /** 最後に付いた時刻。付いたことが無いか、分からなければ null。 */
  readonly since: number | null;
};

/** 計測を見た結果。 */
export type MeasurementVerdict = {
  /** 赤い実行。 */
  readonly failed: readonly Run[];
  /** 終わるのを待つ実行。 */
  readonly pending: readonly Run[];
  /** 付いたのに、答える計測の実行がまだ一覧に無いラベル。外れていても挙げる。 */
  readonly missing: readonly string[];
  /** 判定に使った計測の実行。 */
  readonly judged: readonly Run[];
};

/**
 * この PR で、計測が頼まれたことがあるか。ラベルが外れていても、頼みは残る。
 *
 * @param request - 計測の頼み
 * @returns 頼まれたことがあれば true
 */
export function wasAsked({ attached, since }: MeasurementRequest): boolean {
  return attached || since !== null;
}

/**
 * PR に付いているラベルの名前を読む。
 *
 * @param body - GitHub の応答の本文
 * @returns 名前。大文字と小文字は区別しないので、小文字にそろえる
 * @throws 応答が読めないとき
 */
export function parseLabels(body: string): string[] {
  return asArray(JSON.parse(body), "ラベルの一覧").map((entry) =>
    asString(asRecord(entry, "ラベル")["name"], "name").toLowerCase(),
  );
}

/**
 * PR の出来事の 1 ページから、ラベルの付け外しを読む。
 *
 * @param body - GitHub の応答の本文
 * @returns ページの件数と、付け外し
 * @throws 応答が読めないとき
 */
export function parseChangesPage(body: string): ChangesPage {
  const events = asArray(JSON.parse(body), "出来事の一覧").map((entry) =>
    asRecord(entry, "出来事"),
  );

  return {
    size: events.length,
    changes: events
      .filter(({ event }) => event === "labeled" || event === "unlabeled")
      .map((change) => ({
        label: asString(asRecord(change["label"], "label")["name"], "name").toLowerCase(),
        attached: change["event"] === "labeled",
        at: asTime(change["created_at"], "created_at"),
      })),
  };
}

/**
 * いまのラベルと付け外しの記録から、計測の頼みを組む。
 *
 * @param labels - いま付いているラベル
 * @param changes - 付け外しの記録。古い順
 * @returns 計測を始めるラベルごとの頼み
 */
export function readRequests(
  labels: readonly string[],
  changes: readonly LabelChange[],
): MeasurementRequest[] {
  return [...MEASUREMENTS].map(([label, workflow]) => {
    const own = changes.filter((change) => change.label === label);
    const asked = own.findLastIndex((change) => change.attached);
    const attached = labels.includes(label);

    const contradicted = attached && asked !== own.length - 1;
    return { label, workflow, attached, since: contradicted ? null : (own[asked]?.at ?? null) };
  });
}

/**
 * 同じ head の計測を見て、赤、未完了、まだ無いものを分ける。
 *
 * @remarks
 * **頼まれた計測は、ラベルが外れていても見ます。** 外せば消えるなら、落ちた計測を無かったことに
 * できます。
 *
 * 計測は、始まった後にラベルを読みます。だから、最後に付いた時刻以降に作られた実行なら、同じ秒で
 * あっても、何で始まったかによらず、そのラベルに答えています。終わったか、通ったかは別に見ます。
 *
 * 答える実行に場所を譲った取り消しは、赤と数えません。答える実行が一覧に無い間も同じです。譲った
 * 相手が、まだ見えていないだけのことがあるためです。
 *
 * 再実行した計測は、頼まれていなくても終わるまで待ち、取り消されていれば赤と数えます。前の試行が
 * 落ちていたことが、一覧からは分からないためです。
 *
 * @param runs - 同じ head の実行の一覧
 * @param self - この gate が動いている実行
 * @param pullRequest - この gate が答える PR の番号
 * @param requests - 計測の頼み
 * @returns 赤い実行、待つ実行、実行の無いラベル
 */
export function judgeMeasurements(
  runs: readonly Run[],
  self: Run,
  pullRequest: number,
  requests: readonly MeasurementRequest[],
): MeasurementVerdict {
  const verdicts = requests.map((request) => {
    const own = runs.filter((run) => run.path.split("@")[0] === request.workflow);
    const { failed, pending, judged } = judgeRuns(own, self, pullRequest);
    const retried = pending.filter(({ attempt }) => attempt > 1);
    if (!wasAsked(request)) return { failed, pending: retried, missing: [], judged };

    const { label, since } = request;
    const answers = own.filter(
      (run) =>
        (run.pullRequests.length === 0 || run.pullRequests.includes(pullRequest)) &&
        since !== null &&
        run.createdAt >= since,
    );

    const yielded = (run: Run): boolean =>
      run.conclusion === "cancelled" &&
      run.attempt === 1 &&
      (answers.length === 0 ||
        answers.some(
          (other) => other.runNumber > run.runNumber && other.conclusion !== "cancelled",
        ));

    return {
      failed: failed.filter((run) => !yielded(run)),
      pending,
      missing: answers.length === 0 ? [label] : [],
      judged,
    };
  });

  return {
    failed: verdicts.flatMap(({ failed }) => failed),
    pending: verdicts.flatMap(({ pending }) => pending),
    missing: verdicts.flatMap(({ missing }) => missing),
    judged: verdicts.flatMap(({ judged }) => judged),
  };
}

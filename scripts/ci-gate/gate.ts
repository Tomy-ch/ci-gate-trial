import { errorMessage } from "../lib/error-message.ts";
import { CONFIRM_INTERVAL, DEADLINE, pollInterval } from "./pace.ts";
import {
  describeRuns,
  ensureInTime,
  fingerprint,
  PAGE_SIZE,
  type Ports,
  pause,
  readCompleteListing,
  readMismatches,
  readPage,
  type Session,
  type Subject,
  Undecided,
  untilRead,
} from "./reader.ts";
import { parseRunsPage, type Run } from "./runs.ts";
import { findFailedNeeds, isSuperseded, judgeRuns } from "./verdict.ts";

const SUPERSEDED = "同じ PR に新しい実行があります";

/** gate の結論。`reason` は人へ出す 1 行。 */
export type Conclusion = { readonly passed: boolean; readonly reason: string };

/**
 * `needs` の結果と、同じ head のほかの実行から、全体の結論を出す。
 *
 * @remarks
 * 読めないときは赤にします。何も検査していない緑は、違反が無い緑と見分けが付かないためです。
 *
 * @param needs - `toJSON(needs)` の文字列
 * @param subject - 答える対象
 * @param ports - 外との受け渡し
 * @returns 全体の結論
 */
export async function runGate(needs: string, subject: Subject, ports: Ports): Promise<Conclusion> {
  try {
    const failedNeeds = findFailedNeeds(needs);
    if (failedNeeds.length > 0) {
      return { passed: false, reason: `通っていない job: ${failedNeeds.join("、")}` };
    }
    return await waitForRuns(subject, {
      ports,
      deadline: ports.now() + DEADLINE,
      resumeAt: 0,
      pauses: 0,
    });
  } catch (error) {
    return { passed: false, reason: `結論を出せません: ${errorMessage(error)}` };
  }
}

/**
 * ほかの実行が終わるまで読み直し、結論を出す。
 *
 * @param subject - 答える対象
 * @param session - 読み続ける間に持ち回るもの
 * @returns ほかの実行の結論
 * @throws 時間切れのとき、一覧を読めないとき、同じ PR に新しい実行があるとき
 */
async function waitForRuns(subject: Subject, session: Session): Promise<Conclusion> {
  const { ports } = session;
  const startedAt = ports.now();
  let settled: string | null = null;

  for (;;) {
    const listing = await readCompleteListing(subject, session);
    const { runs, self } = listing;
    const verdict = judgeRuns(runs, self, subject.pullRequest);
    if (verdict.failed.length > 0) {
      return { passed: false, reason: `通っていない workflow: ${describeRuns(verdict.failed)}` };
    }
    if (isSuperseded(runs, self, subject.pullRequest)) throw new Undecided(SUPERSEDED);

    // 読んだ直後に増えた実行を見落とさないよう、同じ答えが 2 度続いてから緑にする。
    const mismatches =
      verdict.pending.length === 0
        ? await readMismatches(subject.headSha, listing, verdict.judged, session)
        : [];
    const waiting = [describeRuns(verdict.pending), ...mismatches].filter(Boolean).join("、");
    const snapshot = waiting === "" ? fingerprint(verdict.judged) : null;
    if (snapshot !== null && snapshot === settled) {
      ensureInTime(session);
      return { passed: true, reason: `ほかの workflow ${verdict.judged.length} 件は通っています` };
    }
    settled = snapshot;

    if (snapshot === null) ports.log(`待っています: ${waiting}`);
    const interval = snapshot === null ? pollInterval(ports.now() - startedAt) : CONFIRM_INTERVAL;
    await pause(interval, session);
    // 緑を決める一覧が最後に読んだものになるよう、一覧より先に読む。
    await ensureNewest(self, subject, session);
  }
}

/**
 * 同じ PR に、この gate より新しい実行が無いことを確かめる。
 *
 * @param self - この gate が動いている実行
 * @param subject - 答える対象
 * @param session - 読み続ける間に持ち回るもの
 * @throws 新しい実行があるとき、時間切れのとき、読めないとき
 */
async function ensureNewest(self: Run, subject: Subject, session: Session): Promise<void> {
  const branch = encodeURIComponent(subject.headBranch);
  const query = `branch=${branch}&event=pull_request&per_page=${PAGE_SIZE}`;
  const path = `/actions/workflows/${self.workflowId}/runs?${query}`;
  const { runs } = await untilRead(() => readPage(path, parseRunsPage, session));

  if (isSuperseded(runs, self, subject.pullRequest)) throw new Undecided(SUPERSEDED);
}

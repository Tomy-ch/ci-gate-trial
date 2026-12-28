import { errorMessage } from "../lib/error-message.ts";
import type { Conclusion } from "./gate.ts";
import {
  judgeMeasurements,
  type LabelChange,
  type MeasurementRequest,
  parseChangesPage,
  parseLabels,
  readRequests,
  wasAsked,
} from "./measurements.ts";
import { CONFIRM_INTERVAL, MEASUREMENT_DEADLINE, pollInterval } from "./pace.ts";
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
  untilRead,
} from "./reader.ts";

/**
 * ラベルが始めた計測を待ち、結論を出す。
 *
 * @remarks
 * 防ぐのは、頼んだ計測が落ちたのに、気づかずに merge することまでです。書き込みのできる人が、
 * ラベルや PR を操作して計測を避けることは防ぎません。
 *
 * どのラベルで起動しても、いまのラベルと head から決め直します。前の起動が待っていたものを、
 * それを取り消した次の起動が引き継ぐためです。
 *
 * @param subject - 答える対象
 * @param ports - 外との受け渡し
 * @returns 計測の結論
 */
export async function runLabelGate(subject: Subject, ports: Ports): Promise<Conclusion> {
  const deadline = ports.now() + MEASUREMENT_DEADLINE;
  try {
    return await waitForMeasurements(subject, { ports, deadline, resumeAt: 0, pauses: 0 });
  } catch (error) {
    return { passed: false, reason: `結論を出せません: ${errorMessage(error)}` };
  }
}

/**
 * 計測が終わるまで読み直し、結論を出す。
 *
 * @param subject - 答える対象
 * @param session - 読み続ける間に持ち回るもの
 * @returns 計測の結論
 * @throws 時間切れのとき、読めないとき
 */
async function waitForMeasurements(subject: Subject, session: Session): Promise<Conclusion> {
  const { ports } = session;
  const startedAt = ports.now();
  let settled: string | null = null;

  for (;;) {
    const requests = await untilRead(() => readLabels(subject.pullRequest, session));
    const { pauses } = session;
    const listing = await readCompleteListing(subject, session);
    // 途中で待つと、その間に付いたラベルを知らないまま結論を出してしまう。
    if (session.pauses !== pauses) {
      settled = null;
      continue;
    }

    const { runs } = listing;
    const { failed, pending, missing, judged } = judgeMeasurements(
      runs,
      listing.self,
      subject.pullRequest,
      requests,
    );
    if (failed.length > 0) {
      return {
        passed: false,
        reason: `通っていない計測: ${describeRuns(failed)}。再実行して直したら、この検査も再実行してください`,
      };
    }

    const unanswered = [describeRuns(pending), ...missing].filter(Boolean);
    const unsettled =
      unanswered.length > 0
        ? unanswered
        : await readMismatches(subject.headSha, listing, judged, session);
    if (session.pauses !== pauses) {
      settled = null;
      continue;
    }

    const waiting = unsettled.length > 0;
    const asked = requests.filter(wasAsked).map(({ label }) => label);
    if (!waiting && asked.length === 0) {
      ensureInTime(session);
      return { passed: true, reason: "計測を頼むラベルはありません" };
    }

    const snapshot = waiting ? null : fingerprint(judged);
    if (snapshot !== null && snapshot === settled) {
      ensureInTime(session);
      return { passed: true, reason: `頼まれた計測は通っています: ${asked.join("、")}` };
    }
    settled = snapshot;

    if (waiting) ports.log(`待っています: ${unsettled.join("、")}`);
    await pause(waiting ? pollInterval(ports.now() - startedAt) : CONFIRM_INTERVAL, session);
  }
}

/**
 * いまのラベルと付け外しの記録を読む。
 *
 * @param pullRequest - PR の番号
 * @param session - 読み続ける間に持ち回るもの
 * @returns 計測の頼み。途中で待ったときは null
 * @throws 時間切れのとき、読み直しても直らない失敗のとき、応答が読めないとき
 */
async function readLabels(
  pullRequest: number,
  session: Session,
): Promise<MeasurementRequest[] | null> {
  const issue = `/issues/${pullRequest}`;
  const labels = await readPage(`${issue}/labels?per_page=${PAGE_SIZE}`, parseLabels, session);
  if (labels === null) return null;

  const changes: LabelChange[] = [];
  for (let page = 1; ; page += 1) {
    const path = `${issue}/events?per_page=${PAGE_SIZE}&page=${page}`;
    const read = await readPage(path, parseChangesPage, session);
    if (read === null) return null;
    changes.push(...read.changes);
    if (read.size < PAGE_SIZE) return readRequests(labels, changes);
  }
}

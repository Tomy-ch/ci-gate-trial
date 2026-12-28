import { errorMessage } from "../lib/error-message.js";
import type { Conclusion } from "./gate.js";
import {
  judgeMeasurements,
  type LabelChange,
  type MeasurementRequest,
  parseChangesPage,
  parseLabels,
  readRequests,
} from "./measurements.js";
import { CONFIRM_INTERVAL, MEASUREMENT_DEADLINE, pollInterval } from "./pace.js";
import {
  describe,
  fingerprint,
  PAGE_SIZE,
  type Ports,
  pause,
  readCompleteListing,
  readPage,
  type Session,
  type Subject,
  untilRead,
} from "./reader.js";

/**
 * ラベルが始めた計測を待ち、結論を出す。
 *
 * @remarks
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
    return await waitForMeasurements(subject, { ports, deadline, resumeAt: 0 });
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
    const requests = await untilRead(() => readLabels(subject.pullRequest, session), session);
    const { runs, self } = await readCompleteListing(subject, session);
    const { failed, pending, missing } = judgeMeasurements(
      runs,
      self,
      subject.pullRequest,
      requests,
    );
    if (failed.length > 0) {
      return { passed: false, reason: `通っていない計測: ${describe(failed)}` };
    }

    const waiting = pending.length + missing.length > 0;
    const asked = requests.filter(({ attached }) => attached).map(({ label }) => label);
    if (!waiting && asked.length === 0) {
      return { passed: true, reason: "計測を頼むラベルはありません" };
    }

    const snapshot = waiting ? null : fingerprint(runs);
    if (snapshot !== null && snapshot === settled) {
      return { passed: true, reason: `頼まれた計測は通っています: ${asked.join("、")}` };
    }
    settled = snapshot;

    if (waiting)
      ports.log(`待っています: ${[describe(pending), ...missing].filter(Boolean).join("、")}`);
    await pause(waiting ? pollInterval(ports.now() - startedAt) : CONFIRM_INTERVAL, session);
  }
}

/**
 * いまのラベルと付け外しの記録を読む。
 *
 * @param pullRequest - PR の番号
 * @param session - 読み続ける間に持ち回るもの
 * @returns 計測の頼み。途中で待ったときは null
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

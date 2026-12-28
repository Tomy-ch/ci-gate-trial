import { errorMessage } from "../lib/error-message.js";
import { CONFIRM_INTERVAL, DEADLINE, pollInterval, requestedPause } from "./pace.js";
import { assembleRuns, type Listing, parseRunsPage, type Run, type RunsPage } from "./runs.js";
import { findFailedNeeds, isSuperseded, judgeRuns } from "./verdict.js";

const PAGE_SIZE = 100;

/** 読み直しても一覧が揃わないとき、諦めるまでの回数。 */
const ATTEMPTS = 3;

const TIMED_OUT = "時間切れです";
const SUPERSEDED = "同じ PR に新しい実行があります";

/** 欠けの無い一覧。 */
type CompleteListing = Extract<Listing, { kind: "complete" }>;

/** GitHub の応答 1 つ。 */
export type ApiResponse = {
  readonly status: number;
  readonly body: string;
  readonly header: (name: string) => string | null;
};

/** gate の外との受け渡し。 */
export type Ports = {
  /** リポジトリの API を、`/repos/<owner>/<repo>` の後ろのパスで読む。 */
  readonly get: (path: string) => Promise<ApiResponse>;
  readonly now: () => number;
  readonly sleep: (milliseconds: number) => Promise<void>;
  readonly log: (line: string) => void;
};

/** gate が答える対象。 */
export type Subject = {
  readonly runId: number;
  readonly pullRequest: number;
  readonly headSha: string;
  readonly headBranch: string;
};

/** gate の結論。`reason` は人へ出す 1 行。 */
export type Conclusion = { readonly passed: boolean; readonly reason: string };

/** 結論を出せずに終わる理由。 */
class Undecided extends Error {}

/** 1 回の起動で読み続ける間、持ち回るもの。 */
type Session = {
  readonly ports: Ports;
  /** 諦める時刻。 */
  readonly deadline: number;
  /** 利用枠が戻り、次に読んでよくなる時刻。 */
  resumeAt: number;
};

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
    return await waitForRuns(subject, { ports, deadline: ports.now() + DEADLINE, resumeAt: 0 });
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
    const { runs, self } = await readCompleteListing(subject, session);
    const verdict = judgeRuns(runs, self, subject.pullRequest);
    if (verdict.failed.length > 0) {
      return { passed: false, reason: `通っていない workflow: ${describe(verdict.failed)}` };
    }
    if (isSuperseded(runs, self, subject.pullRequest)) throw new Undecided(SUPERSEDED);

    // 読んだ直後に増えた実行を見落とさないよう、同じ答えが 2 度続いてから緑にする。
    const snapshot = verdict.pending.length === 0 ? fingerprint(runs) : null;
    if (snapshot !== null && snapshot === settled) return passInTime(verdict.judged, session);
    settled = snapshot;

    if (snapshot === null) ports.log(`待っています: ${describe(verdict.pending)}`);
    const interval = snapshot === null ? pollInterval(ports.now() - startedAt) : CONFIRM_INTERVAL;
    await pause(interval, session);
    // 緑を決める一覧が最後に読んだものになるよう、一覧より先に読む。
    await ensureNewest(self, subject, session);
  }
}

/**
 * 時間内なら、緑の結論を出す。
 *
 * @param judged - 結論を見た workflow の数
 * @param session - 読み続ける間に持ち回るもの
 * @returns 緑の結論
 * @throws 時間切れのとき
 */
function passInTime(judged: number, session: Session): Conclusion {
  if (session.ports.now() > session.deadline) throw new Undecided(TIMED_OUT);

  return { passed: true, reason: `ほかの workflow ${judged} 件は通っています` };
}

/**
 * 同じ PR に、この gate より新しい実行が無いことを確かめる。
 *
 * @param self - この gate が動いている実行
 * @param subject - 答える対象
 * @param session - 読み続ける間に持ち回るもの
 * @throws 新しい実行があるとき
 */
async function ensureNewest(self: Run, subject: Subject, session: Session): Promise<void> {
  const branch = encodeURIComponent(subject.headBranch);
  const query = `branch=${branch}&event=pull_request&per_page=${PAGE_SIZE}`;
  const path = `/actions/workflows/${self.workflowId}/runs?${query}`;
  const { runs } = await untilRead(() => readPage(path, session), session);

  if (isSuperseded(runs, self, subject.pullRequest)) throw new Undecided(SUPERSEDED);
}

/**
 * 同じ head の実行の一覧を、欠けの無い形で読む。
 *
 * @param subject - 答える対象
 * @param ports - 外との受け渡し
 * @param deadline - 諦める時刻
 * @returns 一覧と、その中のこの gate の実行
 * @throws 読み直しても揃わないとき
 */
export function readRuns(
  subject: Pick<Subject, "headSha" | "runId">,
  ports: Ports,
  deadline: number,
): Promise<CompleteListing> {
  return readCompleteListing(subject, { ports, deadline, resumeAt: 0 });
}

/**
 * 一覧を、件数の揃った形で読めるまで読み直す。
 *
 * @param subject - 答える対象
 * @param session - 読み続ける間に持ち回るもの
 * @returns 一覧と、その中のこの gate の実行
 * @throws 読み直しても揃わないとき
 */
async function readCompleteListing(
  subject: Pick<Subject, "headSha" | "runId">,
  session: Session,
): Promise<CompleteListing> {
  let reason = "";

  for (let count = 0; count < ATTEMPTS; count += 1) {
    if (count > 0) await pause(pollInterval(0), session);
    const pages = await untilRead(() => readPages(subject.headSha, session), session);
    const listing = assembleRuns(pages, subject.runId);
    if (listing.kind === "complete") return listing;
    reason = listing.reason;
    session.ports.log(reason);
  }

  throw new Undecided(reason);
}

/**
 * 読めるまで、最初から読み直す。
 *
 * @remarks
 * 利用枠が戻るのを待つのは、読み始める前だけです。読んだ後に待つと、待つ間に始まった実行の無い
 * 古い一覧で結論を出してしまうためです。
 *
 * @param read - ひとまとまりの読み取り。途中で待ったときは null
 * @param session - 読み続ける間に持ち回るもの
 * @returns 途中で待たずに読めたもの
 * @throws 時間切れのとき、読み直しても直らない失敗のとき
 */
async function untilRead<T>(read: () => Promise<T | null>, session: Session): Promise<T> {
  for (;;) {
    const rest = session.resumeAt - session.ports.now();
    if (rest > 0) await pause(rest, session);

    const result = await read();
    if (result !== null) return result;
  }
}

/**
 * 一覧の全部のページを読む。
 *
 * @param headSha - PR の head
 * @param session - 読み続ける間に持ち回るもの
 * @returns 読んだ順のページ。途中で待ったときは null
 */
async function readPages(headSha: string, session: Session): Promise<RunsPage[] | null> {
  const pages: RunsPage[] = [];
  const query = `head_sha=${encodeURIComponent(headSha)}&event=pull_request&per_page=${PAGE_SIZE}`;

  for (let page = 1; ; page += 1) {
    const read = await readPage(`/actions/runs?${query}&page=${page}`, session);
    if (read === null) return null;
    pages.push(read);
    if (read.runs.length === 0 || page * PAGE_SIZE >= read.total) return pages;
  }
}

/**
 * 一覧の 1 ページを読む。一時的な失敗なら、求められた時間だけ待つ。
 *
 * @param path - `/repos/<owner>/<repo>` の後ろのパス
 * @param session - 読み続ける間に持ち回るもの
 * @returns 読んだページ。一時的な失敗で待ったときは null
 * @throws 読み直しても直らない失敗のとき、時間切れのとき
 */
async function readPage(path: string, session: Session): Promise<RunsPage | null> {
  const { ports } = session;
  if (ports.now() > session.deadline) throw new Undecided(TIMED_OUT);
  const response = await attempt(path, ports);
  const requested = response === null ? 0 : requestedPause(response.header, ports.now());

  if (response?.status === 200) {
    session.resumeAt = ports.now() + requested;
    return parseRunsPage(response.body);
  }
  if (response !== null && !isTemporary(response, requested)) {
    throw new Undecided(`GitHub が ${response.status} を返しました`);
  }
  ports.log(`読み直します: ${response === null ? "応答なし" : response.status}`);
  await pause(Math.max(requested, pollInterval(0)), session);
  return null;
}

/**
 * 1 回だけ読む。
 *
 * @param path - `/repos/<owner>/<repo>` の後ろのパス
 * @param ports - 外との受け渡し
 * @returns 応答。通信できなければ null
 */
async function attempt(path: string, ports: Ports): Promise<ApiResponse | null> {
  try {
    return await ports.get(path);
  } catch (error) {
    ports.log(errorMessage(error));
    return null;
  }
}

/**
 * 待てば直りうる失敗か。
 *
 * @remarks
 * 短い間に要求が重なったときの制限は、待つ時間を示さない 403 で返ることがあります。権限の不足と
 * 見分ける手がかりは、本文だけです。
 *
 * @param response - GitHub の応答
 * @param requested - 応答が求めた待ち
 * @returns 読み直してよければ true
 */
function isTemporary({ status, body }: ApiResponse, requested: number): boolean {
  if (status === 403) return requested > 0 || /rate limit/i.test(body);
  return status >= 500 || status === 429;
}

/**
 * 待つ。終わりが期限を越えるなら、待たずに諦める。
 *
 * @param milliseconds - 待つ時間
 * @param session - 読み続ける間に持ち回るもの
 * @throws 期限を越えるとき
 */
async function pause(milliseconds: number, { ports, deadline }: Session): Promise<void> {
  if (ports.now() + milliseconds > deadline) throw new Undecided(TIMED_OUT);
  await ports.sleep(milliseconds);
}

/**
 * 実行の並びを 1 行にする。
 *
 * @param runs - 実行
 * @returns 名前と結論の並び
 */
function describe(runs: readonly Run[]): string {
  return runs.map(({ name, conclusion }) => `${name}（${conclusion ?? "実行中"}）`).join("、");
}

/**
 * 一覧が変わったかを比べるための文字列を作る。
 *
 * @param runs - 実行
 * @returns id と結論の並び
 */
function fingerprint(runs: readonly Run[]): string {
  return runs
    .map(({ id, conclusion }) => `${id}:${conclusion ?? ""}`)
    .sort()
    .join(",");
}

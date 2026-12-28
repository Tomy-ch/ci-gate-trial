#!/usr/bin/env node

// PR の全部の検査を 1 つの結論にまとめる入口。
//
//   ci-gate           needs と、同じ head のほかの実行を読み、結論が出るまで待つ
//   ci-gate --labels  ラベルが始めた計測だけを待つ（label-gate の job）
//   ci-gate --once    2 つの一覧を読むだけで、結論は出さない（読めることの確認）
//
// 進め方は gate.ts と label-gate.ts、結論の決め方は verdict.ts と measurements.ts、読み方は
// reader.ts、一覧の突き合わせは suites.ts、待ち方は pace.ts が持つ。
import { setTimeout as sleep } from "node:timers/promises";

import { errorMessage } from "../lib/error-message.ts";
import { type Conclusion, runGate } from "./gate.ts";
import { runLabelGate } from "./label-gate.ts";
import { DEADLINE, REQUEST_TIMEOUT } from "./pace.ts";
import { type Ports, readLists, type Subject } from "./reader.ts";

/**
 * 環境変数を読む。
 *
 * @param name - 環境変数の名前
 * @returns 値
 * @throws 無いとき、空のとき
 */
function required(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === "") throw new Error(`${name} がありません`);
  return value;
}

/**
 * GitHub との受け渡しを組む。
 *
 * @returns gate が使う受け渡し
 * @throws 必要な環境変数が無いとき
 */
function connect(): Ports {
  const base = `${required("GITHUB_API_URL")}/repos/${required("GITHUB_REPOSITORY")}`;
  const headers = {
    accept: "application/vnd.github+json",
    authorization: `Bearer ${required("GH_TOKEN")}`,
    "x-github-api-version": "2022-11-28",
  };

  return {
    get: async (path) => {
      const signal = AbortSignal.timeout(REQUEST_TIMEOUT);
      const response = await fetch(`${base}${path}`, { headers, signal });
      return {
        status: response.status,
        body: await response.text(),
        header: (name) => response.headers.get(name),
      };
    },
    now: Date.now,
    sleep: async (milliseconds) => {
      await sleep(milliseconds);
    },
    log: console.log,
  };
}

/**
 * 答える対象を環境変数から読む。
 *
 * @returns gate が答える対象
 * @throws 必要な環境変数が無いとき
 */
function readSubject(): Subject {
  return {
    runId: Number(required("GITHUB_RUN_ID")),
    pullRequest: Number(required("PR_NUMBER")),
    headSha: required("HEAD_SHA"),
    headBranch: required("HEAD_BRANCH"),
  };
}

/**
 * 引数に応じて、結論を出すか、一覧だけを読む。
 *
 * @throws 必要な環境変数が無いとき、`--once` で一覧を読めないとき
 */
async function main(): Promise<void> {
  const ports = connect();
  const subject = readSubject();

  if (process.argv[2] === "--once") {
    const { runs, suites } = await readLists(subject, ports, Date.now() + DEADLINE);
    console.log(
      `✅ 同じ head の実行 ${runs.length} 件と check suite ${suites.length} 件を読めました`,
    );
    return;
  }

  const { passed, reason }: Conclusion =
    process.argv[2] === "--labels"
      ? await runLabelGate(subject, ports)
      : await runGate(required("NEEDS"), subject, ports);
  console[passed ? "log" : "error"](`${passed ? "✅" : "❌"} ${reason}`);
  if (!passed) process.exit(1);
}

main().catch((error: unknown) => {
  console.error(`❌ ${errorMessage(error)}`);
  process.exit(2);
});

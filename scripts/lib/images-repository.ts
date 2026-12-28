/** `git@github.com:所有者/名前` の綴り。 */
const SCP_SPELLING = /^(?:[^/@:]+@)?github\.com:([^/]+\/[^/]+)$/;

const REPOSITORY = /^\/?([\w.-]+\/[\w.-]+?)(?:\.git)?$/;

/**
 * `.gitmodules` から、基準画像のリポジトリを読む。
 *
 * @remarks
 * サブモジュールが 1 つであることを前提に、最初の `url` を使う。
 *
 * @param gitmodules - `.gitmodules` の中身
 * @returns `owner/repo`。GitHub のリポジトリとして読めなければ undefined
 */
export function imagesRepository(gitmodules: string): string | undefined {
  const url = gitmodules
    .split("\n")
    .map((line) => /^[ \t]*url[ \t]*=(.*)$/.exec(line)?.[1]?.trim())
    .find((candidate) => candidate !== undefined && candidate !== "");

  if (url === undefined) return undefined;
  const location = SCP_SPELLING.exec(url)?.[1] ?? pathOnGitHub(url);

  return REPOSITORY.exec(location)?.[1];
}

/**
 * GitHub のリポジトリを指す綴りから、ホストより後ろを取り出す。
 *
 * @param text - `.gitmodules` に書かれた URL
 * @returns ホストより後ろ。GitHub でないか、ほかのものが付いていれば空文字
 */
function pathOnGitHub(text: string): string {
  const url = URL.parse(text);
  if (url?.host !== "github.com" || url.search !== "" || url.hash !== "") return "";

  return url.pathname;
}

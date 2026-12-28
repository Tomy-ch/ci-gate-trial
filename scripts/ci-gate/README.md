# ci-gate

Gathers the checks of one pull request into one verdict, so that a ruleset needs to require only one name.
The implementation behind the `ci-gate` job of [`ci.yaml`](../../.github/workflows/ci.yaml).

## What it looks at

- **The jobs it waits for** (`needs`) — every one has to be `success`. A skipped job is red too.
- **The other workflow runs** that a `pull_request` event started on the same head commit of the same pull request

It reads the list again until nothing is unfinished and two readings in a row agree, because a run can be added while it
waits.

| What it finds | Verdict |
| --- | --- |
| `success` / `skipped` / `neutral` | Not red |
| A cancelled run, and a later run of the same workflow that GitHub ties to the same pull request | Not red; the later run answers |
| A cancelled run, and no such later run | Red |
| Any other conclusion, including one it does not know | Red |

**A failure stays red even when a later run of the same workflow passes.** Some workflows run their expensive steps only
when a label is there, so the later run may have passed without checking anything. Re-running the failed run clears it.

## What it does not look at

- **A check that did not start.** It counts what ran and cannot know what should have run.
- **A check that starts after the verdict.** Adding a label or re-running a workflow by hand does not change a verdict
  already given. Re-run `ci-gate` to have it counted.
- **`baseline-approval`**, because it waits for a person. Require it separately.
- **Other jobs of its own workflow that are not in `needs`.** `make actions-required-check-lint` fails on one that was
  left out.

## It turns red when it cannot answer

A verdict it could not reach is never green, because a green that checked nothing looks the same as a green without
violations. The log says which of these it was:

- 25 minutes have passed and something is still unfinished
- It finds a newer run of the same workflow for the pull request. It can miss one on another commit, but a required check
  is judged on the latest commit
- GitHub refuses the request, the response cannot be read, or the list is incomplete three times in a row

A failed connection, a 5xx and a rate limit are read again within the same 25 minutes. The request allowance is shared by
the whole repository, so it waits for the reset once fewer than 100 requests are left.

## Running it

| Call | What it does |
| --- | --- |
| `pnpm exec tsx scripts/ci-gate` | Gives the verdict. Exit code 1 is red, and 2 means that an environment variable is missing |
| `pnpm exec tsx scripts/ci-gate --once` | Reads the list once and gives no verdict. It shows that the token and the response are usable |

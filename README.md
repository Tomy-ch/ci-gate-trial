# ci-gate-trial

`ci-gate` が赤のときに GitHub が merge を断ることを確かめるための、使い捨てのリポジトリです。確かめた後に消します。

- `trial/static`、`trial/app-build`、`trial/probe` の中身が `pass` なら、同じ名前の検査が通ります。ほかの値なら落ちます
- `trial/probe` を `wait` にすると、`probe` は取り消すまで終わりません
- `trial/a11y` と `trial/lighthouse` は、`run-a11y`、`run-lighthouse` のラベルが付いているときだけ読みます。`pass` は通過、`slow` は 3 分、`slower` は 6 分待って通過、`slow-fail-once` は 3 分待って落ち、再実行で通ります

試しの 1 行。
試しの 2 行目。

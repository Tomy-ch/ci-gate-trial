# ci-gate-trial

`ci-gate` が赤のときに GitHub が merge を断ることを確かめるための、使い捨てのリポジトリです。確かめた後に消します。

- `trial/static`、`trial/app-build`、`trial/probe` の中身が `pass` なら、同じ名前の検査が通ります。ほかの値なら落ちます
- `trial/probe` を `wait` にすると、`probe` は取り消すまで終わりません

試しの 1 行。

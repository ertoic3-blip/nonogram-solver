# Nonogram Solver

由零寫嘅數織（Nonogram）解算器，提交畀 make.fun 比賽 **nonogram-solver-01-run-20261202**（獎金池 $150）。

- 帳號：make.fun `@vivid-raven-22`
- 提交 ID：`01a2407c-846e-7630-939e-f3519dab5bfe`（commit `0064e78b`）
- 整理／交付日期：2026-12-06
- 成績：未出。結果 2026-12-25 20:10（香港時間）；練習集 500,000 / 1,000,000（5/10 題）
- 技術棧：TypeScript（Node 22）、單一檔 `main.ts`、只用 `node:` 內建模組、無第三方依賴

本倉庫係交咗嘅原版，唔包括 kit-search 版。

執行：

```
node main.ts
```

- 輸入：`$MAKEFUN_INPUT_DIR`（預設 `/input`），實例 `i001`–`i010`，每個有 `<id>/puzzle.txt`
- 輸出：`$MAKEFUN_OUTPUT_DIR`（預設 `/output`），寫入 `<id>/solution.txt`（UTF-8，每行一列，`#` 填滿／`.` 空白）
- `puzzle.txt`：第 1 行係 `<width> <height>`，之後 `<height>` 行係列線索、`<width>` 行係行線索；區塊長度用單空格分隔；空白線索為 `0`

# Generated data branch

This orphan branch holds only compact, generated public outputs.

- `web/` is copied into the static site at build time.
- `daily/YYYY/MM/` holds JSON, CSV and Parquet daily summaries published by CI.
- An empty `index.json` means no verified scorecard has been published yet; it is not a zero score.
- Raw realtime shards remain expiring GitHub Actions artifacts, not git content.

Do not hand-edit metrics. Corrections rerun a complete service date with documented evidence.

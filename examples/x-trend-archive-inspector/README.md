# X Trend Archive Inspector Spike

Purpose: test DeepSeek Harness on a larger local-first workflow than invoices, while preserving the X Trend operating boundary: local archive reads only, no X browsing, no X actions, and no queue mutation.

Run from this directory:

```sh
node --import tsx ../../vendor/cordis/bin.js
```

Defaults:

```text
archiveRoot=/Users/ln-mini/Documents/Medley projects/content-os/exports/x-twitter
date=2026-08-20
outputDir=/Users/ln-mini/Documents/Medley projects/content-os/exports/x-twitter/harness-spikes/x-trend-archive-inspector
```

Override inputs:

```sh
X_TREND_ARCHIVE_DATE=2026-08-19 node --import tsx ../../vendor/cordis/bin.js
```

The tool emits strict JSON plus a compact Markdown summary. It intentionally avoids live browser control, Slack, and any X action execution.

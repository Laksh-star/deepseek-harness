# GST Invoice Summarizer Spike

Purpose: test whether a small Harness tool can turn local GST invoice PDFs into stable, auditable JSON without editing the core agent loop.

Run from this directory:

```sh
node --import tsx ../../vendor/cordis/bin.js
```

Default input folder:

```text
/Users/ln-mini/Downloads/GST-August2026
```

Override input folder:

```sh
GST_INVOICE_FOLDER="/path/to/invoices" node --import tsx ../../vendor/cordis/bin.js
```

The tool uses `pdftotext` for PDF text extraction. It is intentionally deterministic and local-first: no model call is required for the structured extraction pass.

CLI auto-run writes:

```text
/Users/ln-mini/Downloads/GST-August2026/gst-summary-output/gst-summary.json
/Users/ln-mini/Downloads/GST-August2026/gst-summary-output/gst-summary.csv
```

To load the tool in the Web UI without auto-running it:

```sh
cd "/Users/ln-mini/Documents/Medley projects/deepseek-harness"
DSH_HOME=/private/tmp/deepseek-harness-dsh-home /Users/ln-mini/.cache/codex-runtimes/codex-primary-runtime/dependencies/bin/fallback/pnpm dsh web --no-open --port 3080 --patch "/Users/ln-mini/Documents/Medley projects/deepseek-harness/examples/gst-invoice-summarizer/web-profile.patch.yml"
```

Prompt to try in the UI:

```text
Use gst_invoice_summarize_folder on /Users/ln-mini/Downloads/GST-August2026 with writeFiles true and maskSensitive true. Then summarize the JSON fields and tell me where the output files were written.
```

# CocoIndex Competitive Intelligence Harness Spike

This example wraps the existing local competitive-intelligence repo as DeepSeek Harness tools.

It is intentionally sample-first:

- no Tavily calls
- no OpenRouter calls
- no Postgres writes
- no `.env` values printed

The goal is to prove the bridge pattern:

```text
CocoIndex / competitive-intelligence repo -> tool-shaped functions -> Harness Web UI/session log
```

## Tools

| Tool | Purpose |
| --- | --- |
| `competitive_intelligence_sample_run` | Runs the sample competitive-intelligence flow and optional deterministic agent demo. |
| `competitive_intelligence_live_guard_check` | Calls the live CocoIndex guard with `live=false` and returns the refusal/effective config. |
| `competitive_intelligence_live_update` | Runs a bounded live CocoIndex update, then writes live brief/dashboard artifacts. Requires `confirmLive=true`. |

## Launch in Web UI

From the Harness repo:

```bash
DSH_HOME=/private/tmp/deepseek-harness-dsh-home \
/Users/ln-mini/.cache/codex-runtimes/codex-primary-runtime/dependencies/bin/fallback/pnpm \
dsh --patch "/Users/ln-mini/Documents/Medley projects/deepseek-harness/examples/cocoindex-competitive-intelligence/web-profile.patch.yml" \
web --no-open --port 3081
```

Prompt:

```text
Run the competitive intelligence sample tool, then check the live CocoIndex guard.
```

Guarded live prompt:

```text
Run competitive_intelligence_live_update with confirmLive true, slug "harness-web-cocoindex-live-update-2026-08-24", competitors "Perplexity,Glean", eventQuery "(product launch OR partnership OR funding)", maxResults 1, searchDaysBack 7, force true, watch false. Then summarize the returned event count, brief/dashboard paths, and confirm this was the guarded Harness Web live update.
```

## Verification

```bash
pnpm exec tsc --ignoreConfig --noEmit --module NodeNext --moduleResolution NodeNext --target ES2023 --skipLibCheck --types node \
  examples/cocoindex-competitive-intelligence/cocoindex-competitive-intelligence-tool.ts \
  examples/cocoindex-competitive-intelligence/tool-logger.ts
```

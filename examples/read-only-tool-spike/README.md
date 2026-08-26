# Read-only tool spike

This keyless spike tests whether a tiny read-only tool can be added to DeepSeek
Harness without changing the agent loop.

It registers `read_harness_checkout` through `ctx.tools.register()` and executes
one call through the normal tool pipeline. The tool only reads local repository
metadata from `package.json` and `.git/HEAD`; it does not call a model, spawn a
process, or mutate files.

Run from this directory:

```sh
node --import tsx ../../vendor/cordis/bin.js
```

Expected output includes:

```text
[tool-result] read_harness_checkout -> Harness checkout @ ...
tool replied: Harness checkout @ ...
```

What this proves:

- A plugin can add a model-visible tool by injecting `tools` and calling
  `ctx.tools.register(defineTool(...))`.
- The tool body returns a canonical JSON value while `output.render` controls
  model-facing text.
- `tools/result` observes the normalized final result after the registry
  pipeline, independent of the tool plugin itself.

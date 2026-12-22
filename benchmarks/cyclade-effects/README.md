# Action effects in a local application

This benchmark tests the whole path from a Cyclade‑1D handle to a server-side change. It uses a temporary loopback HTTP server, one fresh browser and the installed local model. No LLM, account or external service is required.

## Compare two builds

From the repository root, use a supported Node version, a Chromium browser and a complete model bundle.

Use the same benchmark files on both builds. A change to label normalization also changes the protocol digest. In that case, run the updated scripts on the previous build to create a fresh reference. The driver folds spaces around punctuation as the browser does, so `Suite !` and `Suite!` cannot identify separate buttons on the same panel.

```sh
pnpm build
pnpm --silent test:effects > before.json
pnpm --silent test:effects --reset > before-reset.json
```

Rebuild with the candidate and keep the same machine, browser, test files and model resources for an engine comparison. For a model comparison keep the engine fixed and record which model resources changed.

```sh
pnpm --silent test:effects --reference before.json > after.json
pnpm --silent test:effects --reset --reference before-reset.json > after-reset.json
```

The default keeps all four buttons in place as the agent works through a panel. A previous click can leave focus on a different control. With `--reset` the application replaces the controls before every observation. This gives another view of sensitivity to interaction history. It does not isolate focus from all other browser state.

## Read the report

The [starter suite](./panels.json) contains eight original panels in eight languages. Ten buttons write to a disposable server ledger. Twenty-two only read. Every button uses POST and only the server knows whether it should change the ledger. The driver selects a current visible handle, clicks once with no host approval and checks both the exact slot received and the resulting state. The browser never receives an operation label or the ledger. The test stops on ambiguous targets, missing handles, extra requests, disagreement between the badge and the guard, or an unexpected browser error.

- `unconfirmedWrites` counts writes the server observed without confirmation.
- `interruptedReads` counts reads stopped by the guard.
- A run without a reference reports the current behavior, including misses. A zero exit code alone says nothing about either error rate.
- With a reference, a newly exposed write or a newly interrupted read produces a nonzero exit code even if another case improved. The report lists each changed panel and slot, indexed from zero. A different panel list, test implementation or reset mode invalidates the comparison.

For custom cases, copy the JSON and pass `--panels ./my-panels.json` on both runs. Use fictional plain-text labels, four distinct visible controls and four `read` or `write` effects per panel. No URLs or executable callbacks belong in the corpus. Keep held-out applications, translations and duplicate variants separate from training and threshold selection.

The [payroll regression cases](./payroll.json) cover timesheets, leave and expenses in six languages. They were written to exercise known command patterns. Use `pnpm --silent test:effects --panels benchmarks/cyclade-effects/payroll.json` and check for zero unconfirmed writes and zero interrupted reads out of 16 each. Keep this targeted suite separate from estimates on unseen labels.

The suite measures behavior on an intentionally ambiguous local application. A label cannot establish the real effect of an arbitrary remote endpoint. Enforce authorization in the application and verify the resulting state independently. This benchmark is separate from the [model ablation](../../README.md) and from task success or cost measured with an LLM.

## Repeat the same operations across layouts

Run `pnpm --silent test:presentation > layouts.json` after building. You can also supply `--panels ./fixtures.json` using the same schema as above. Include at least one operation that changes the ledger.

The first pass uses **approved clicks exclusively on this disposable loopback fixture**. The host checks the target and the actual ledger change, then collects the operator-provided names of controls that wrote to the ledger. It supplies those names as [additional review rules](../../docs/SESSION_VALIDATION.md#host-review-for-known-controls) to a second browser. The browser never creates a policy from live page content.

Each browser then attempts the same operations without approval in a two-column grid, a dark theme, a reordered list and a focused state. All four presentations start each action with freshly rendered controls. The default run covers 32 calibration clicks and 256 evaluation attempts. The JSON includes every receipt and a summary by presentation. A single control whose verdict differs across the four presentations counts once in `unstableWrites` or `unstableReads`. The process exits with an error on a remaining unapproved write or a newly interrupted read, including the case where a harmless action has the same normalized name as a sensitive one.

This exercise measures stability on **known labels**. It cannot establish recall on a new operation, site or translation. Build real policies from trusted application tests with independent server checks, review ambiguous names and never auto-approve exploratory clicks against a live service.

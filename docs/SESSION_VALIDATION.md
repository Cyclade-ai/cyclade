# Authenticated sessions and capacity tests

For the migration from `v1.1.0`, see the [`v1.2.0` release and migration notes](./MIGRATION_1.2.0.md).

Run the optional tests against disposable loopback applications. They require a built checkout, local Cyclade-1 weights and Potion vocabulary, Chrome and Python. Django Admin uses real authentication, CSRF, a temporary SQLite database, two staff permission sets and a small report view. JupyterLab uses its own temporary directory and login token. No production accounts are needed.

~~~sh
pnpm build
python3 -m venv /tmp/cyclade-test-env
export PYTHON=/tmp/cyclade-test-env/bin/python
"$PYTHON" -m pip install "Django==5.2.20" "jupyterlab==4.7.0"
pnpm test:auth-load 1 4 8
pnpm test:auth-load --mcp 4
pnpm test:jupyter
~~~

Use a fresh virtual environment. For repeated runs, list the same level several times. Increase one step at a time and monitor available memory. The SDK test can launch up to 40 simultaneous contexts, the MCP test up to eight separate browsers. These are harness limits. Each number starts a new wave, and the first failed wave stops the run. Redirect stdout from `pnpm --silent test:auth-load 1 4 8` to capture JSON. The SDK report records wall time per wave, action latencies and session latencies in milliseconds. It samples summed RSS across Node and its browser tree in MiB every half second on macOS and Linux. Shared pages may be counted multiple times. The measurements include local application and machine contention. The first and last samples do not measure memory after a full garbage collection.

## Session ownership

- Give each account a fresh `browser.newContext()` and each concurrent MCP user a separate controller, browser profile and private workspace. Tabs in a context share cookies. Serialize actions within a page. A shared browser also shares a process failure domain. Use distinct workers and OS-level isolation for mutually untrusted tenants.
- Close pages, contexts and controllers in `finally`. Bound the job queue on the host. Record time spent waiting separately from execution. On timeout, check the last completed operation in the application before retrying.
- `ctx.cookies()` and `ctx.storageState()` now include cookies for every domain and path in that context, even with no open tabs. `page.storageState()` remains page-scoped. Protect snapshots like credentials. Do not send them to an agent, log them or reuse them across accounts.
- A context snapshot collects storage from the current top-level origins in its open tabs. For multiple tabs on the same origin it keeps the oldest tab's session storage. The first new tab receives the origin restoration script. Navigate that tab to the required origins before relying on local storage elsewhere. Cookies are installed before any new tab is returned. IndexedDB, device-bound sessions, identity-provider state outside those origins and MFA are outside this test.
- Check identity and role after every restoration. If authentication expired, stop and use the application's sign-in process. The host should handle credentials and approvals. The test scripts use random throwaway credentials and limit confirmation overrides to local fixtures.
- An aborted queued MCP tool is skipped. An operation that already reached the application can still complete. Inspect the result before resubmitting. Allow a newly authenticated workspace to finish loading by checking for the expected account or document in the latest view.

## Deployment decision

Select concurrency on the target hardware using representative pages, queue delay, completion rate, memory headroom and the team's latency objective. Verify session isolation, resource cleanup and a controlled rollback with pilot accounts before expanding. These local runs do not establish production throughput, high availability or multi-tenant isolation for a hosted service.

## Identity, memory and endurance

Use Node 26 for the optional OpenID Connect fixture. Its dependencies are separate from the application packages.

~~~sh
npm ci --prefix tests/field/identity --ignore-scripts --no-audit --no-fund
pnpm test:identity
pnpm test:identity --reauth --http-policy
pnpm test:memory
pnpm test:memory --shared
pnpm test:resources
pnpm test:accelerators
pnpm test:auth-load --soak ./new-run-directory
~~~

The identity fixture binds three random ports to 127.0.0.1. It uses a transient provider, two clients, authorization code with PKCE, random passwords and TOTP. Each test account first supplies a deliberately invalid code and then the valid code. The second application must see the same subject without another challenge. The test only uses ephemeral identities. Keep production credentials and challenges under host control. Avoid persisting sign-in traces or session snapshots. The lower-level SDK world and storage snapshots can contain sensitive data.

With `--reauth`, the first application expires each local session and requests a fresh login. Each account must complete a second password challenge, wait for a new TOTP interval, sign in with a different code and retain its existing session in the other application. With `--http-policy` the test also checks the number of submitted forms and requires zero policy errors. These checks cover expiry in the relying application. They do not establish global single logout or support for a particular enterprise identity provider.

The memory test on macOS and Linux uses four independent Chrome profiles, each receiving 24 JSON responses, with a forced Node garbage collection before sampling. The shared option supplies the same caller-owned Cyclade-1 engine to all four controllers. Share within one trusted worker only. Tokenizer caches can include page text. Keep controller state, secrets, profiles and storage separate. Close all controllers before disposing the engine.

The accelerator comparison uses the installed weights in isolated subprocesses with CPU fallback. It compares warmed median timings and argmax changes on six heads relative to four CPU threads. It does not measure individual hardware-unit utilization or task accuracy.

The 72-hour test uses the Django environment described above. It keeps one browser and one model instance alive, running two accounts every ten minutes. The output directory must be new. It records status in suivi.md and completed waves in mesures.jsonl. It stops on incorrect results, unreleased pages or download directories, a blocked wave, or sampled combined RSS above 6 GiB during a wave or 4 GiB immediately afterward. These are local test guardrails. Sleeping hosts can miss samples. Check timestamps, missed slots and the last process status before interpreting the result. A reboot or logout interrupts a foreground run.

For each completed wave, compare `nodeMiB` (Node process memory) with `peakRSS` and `idleRSS` (sampled process tree). Heap usage excludes external buffers and Chromium. Review the time series, missed intervals and any failures together. An interrupted or partial run cannot be combined with a later run to certify 72 consecutive hours. Keep the four archive checksums with the report.

## Checking a host with limited resources

Run the browser benchmarks separately from the stability suite. The test runner can open many browsers at once. If several suites hit their parent timeouts together, inspect the first failure and repeat the end-to-end checks with `pnpm exec tsx --test --test-concurrency=2 tests/e2e/*.test.ts` to distinguish resource contention from action failures. Keep the original result in the deployment assessment. This option limits parallel test files, independently of inference threads and user sessions.

Run `pnpm build` then `pnpm --silent test:resources` on a machine with the installed model and a supported Chromium browser. It opens a loopback table in three fresh Node processes and verifies the same Cyclade-1D views across a one-thread environment cap, an explicit SDK setting of up to two threads and automatic sizing. The test checks a fresh screenshot, hidden text removal, a reused read, a temporal transition and the visible effect of an action. Compare the digests within one run. The server port, browser and fonts may differ between runs.

The 96 MiB limit applies to V8 old space. The native runtime, ArrayBuffers, other heap spaces and browser processes use additional memory. `nodeMiB.peakRSS` covers the Node process alone. Use the separate authenticated load test for the browser tree. A constrained run on a fast machine cannot establish latency on an entry-level processor.

Automatic sizing takes the minimum of four, [Node's available parallelism](https://nodejs.org/api/os.html#osavailableparallelism) and a positive integer `CYCLADE_MAX_THREADS` when supplied. Set the environment variable in the process that starts MCP or the CLI. This cap applies per engine. Explicit SDK `threads` and advanced `onnxSessionOptions.intraOpNumThreads` take precedence, in that order of increasing priority. `cyclade doctor --json` shows `intraOpNumThreads` for the diagnostic process. Run the diagnostic in the same environment as the service.

By default, the engine asks ONNX Runtime to stop [spinning after the last active request](https://github.com/microsoft/onnxruntime/blob/main/include/onnxruntime/core/session/onnxruntime_session_options_config_keys.h). This reduces idle CPU use between interactions. Waking workers can add latency to an isolated inference. An SDK caller supplying `onnxSessionOptions.extra` owns that entire option, including `session.force_spinning_stop`. For a busy host, compare the full browser journey with identical data and worker counts.

## Checking which clicks reach an application

After building, run `pnpm --silent test:effects > before.json`. The [action effects benchmark](../benchmarks/cyclade-effects/README.md) runs 32 unapproved SDK clicks in a local browser. Each case checks the visible warning, the engine decision and a server record. Rebuild after a change, then run `pnpm --silent test:effects --reference before.json > after.json`. Compare both reports even if the command succeeds. Success with no reference means the measurements were consistent. It does not imply that every write was stopped.

## Dialog confirmations

Run `pnpm exec tsx --test tests/e2e/dialog-review.e2e.test.ts` after building. The test server counts the requests from real clicks, keyboard activation and implicit form submission.

The default guard pairs a short affirmative button such as “OK” or “Oui” with one painted command heading visible in its group or an enclosing group in the same HTML `dialog`, ARIA `dialog` or `alertdialog`. Duplicate headings in one group are ambiguous. Nested dialogs have separate scopes. The engine uses the browser’s default submitter for Enter, including buttons associated by the `form` attribute. The view shows `⚡COMMIT:DIALOG` or `Enter:⚡COMMIT:DIALOG`. Existing host and declared method reviews take precedence.

The page also checks which visible button opened a dialog. For example, “Send invitation” and “Preview invitation” can lead to the same “Continue” button. When the opener matches a known write command and exactly one new dialog is visible in that frame, the SDK can request a separate review of a short positive response, even without a heading. A per-call approval for the opener covers only that gesture. Inspect the new view and the intended result before authorizing another action. A page-wide or host-wide authorization can still allow both gestures.

This includes some cancellations and refunds. For example, “Buchung stornieren” followed by “Fortfahren” can trigger a review. A bare “Cancel” gives this check too little context. The check matches a limited set of complete forward labels such as “Advance” and “Ga verder”. Other checks remain independent and may flag both directions on a sensitive screen. Use an application rule for unfamiliar labels and verify the actual outcome before continuing.

This additional check uses the dialog’s identity across observations with the same document, URL and navigation epoch. It keeps no earlier button text or authorization. The association ends when the dialog is no longer observed. A replacement dialog, simultaneous dialogs, delayed rendering after the action observation, a cross-frame transition or an unrecognized label can leave a write undetected. A visible dialog reused in place can also retain a review longer than necessary. An absent marker cannot establish that the operation is safe. For sensitive workflows, enforce authorization in the application and test its specific confirmation paths.

The shared command matcher for direct actions, dialog headings and tool names recognizes some inflections and question forms, including “Archiver tous les dossiers ?”, “Удалить документ?” and “ファイルを削除しますか？”. For example, “はい” can require approval under that Japanese question. An informational heading such as “ファイルの削除方法” does not qualify by itself. Other checks, including the model, may still request approval.

Visible buttons and affirmative responses in dialogs get an additional check for short commands such as “Gruppe löschen”. The verb, optional qualifier and complete object must match the same language. Some verbs, including “Create”, often open a form. This check uses those verbs only with an affirmative response to a dialog heading. An implicit submission via Enter uses the same default button as a click. A plain `⚡COMMIT` marker can indicate a direct review, and `Enter:⚡COMMIT` can appear on the corresponding field.

The [vocabulary](../packages/engine/src/hands/resource-terms.ts) covers selected phrases in 16 languages. We reviewed verbs with at least four distinct write examples and at least four writes per read in local simulated actions, then paired them with hand-selected object names. These counts describe the examples, not the likelihood of an action on a new site. The rule only adds reviews. It cannot infer the server's behavior. A command can open a preview, a translation can be ambiguous and an unfamiliar phrasing can go undetected. Test both outcomes with the application's own permissions and confirmation policy.

An affirmative activation in that scope can cost an extra visual capture, including on an ordinary read. This check runs without a second model inference. An approved command that changes between observation and activation can return `SUBMISSION_CHANGED`. Observe again and request fresh approval if needed. Never automatically repeat a gesture. A page may already have processed input or hover events.

This is a finite language and layout heuristic. Body text, unlabeled icons, unrecognized commands, offscreen elements and application-specific handlers can escape it. A page can change again after the check. A missing marker gives no permission to act. Use application-side access controls and verify the resulting state with a test account.

## Host review for known controls

When a test account demonstrates that a button updates server state, the operator can require confirmation for that label. Pass `reviewActions` at `CycladeBrowser.launch`, or when creating a local MCP controller. The stdio equivalent is `cyclade mcp --review-actions ./reviews.json`. Supply a local JSON file up to 4 MiB containing an array like this one.

```json
[
  { "origin": "https://rota.example", "labels": ["My shift", "Ma permanence"] },
  { "origin": "https://rota.example", "dialogHeading": "Close this week?", "labels": ["Proceed"] }
]
```

With `dialogHeading`, the rule pairs a visible heading with the visible text of specific buttons, including responses outside the built-in vocabulary. It uses the same grouping and uniqueness checks as [dialog confirmations](#dialog-confirmations). A matching pair gets `⚡COMMIT:DIALOG`. A button with the same name elsewhere is unaffected by that rule. A separate origin-wide rule still applies if present. A configured origin can incur a fresh capture on any visible dialog button, including on dismissal. Missing, ambiguous, offscreen or changing headings, links and controls outside recognized dialogs cannot be reliably protected by a pair. Use origin-wide labels or an application-side restriction when the heading is unreliable.

For headings shorter than four UTF-16 code units, the engine can use an additional check for painted text in the main document. A compact caption is a fallback. It cannot replace a longer command already recognized in the same dialog scope.

Use the [translation example](../examples/04-dialog-reviews.ts) with trusted static strings and command keys from your application. Running `pnpm exec tsx examples/04-dialog-reviews.ts` after building prints an example configuration in English and French. Verify each locale against a test account. Avoid deriving rules from live page content.

Validate a parsed file with `defineActionReviews(value)` from `@cyclade/engine`. The host takes an immutable copy, merges duplicates by origin and optional heading, and rejects unknown properties. The limits are 1,024 entries, 10,000 button or control names in total and 256 UTF-16 code units per name or heading. Restart the host after editing the file. The configuration is unavailable to MCP tool arguments.

The browser matches the top-level HTTP(S) origin including the effective port, across its paths, tabs and isolated contexts. A control in an embedded document can be covered under that top-level origin. Use separate rules for other origins. Wildcards, paths and regular expressions are unsupported. Matching uses the whole perceived label after perceptual cleanup, NFKC normalization, lowercasing and whitespace folding. The configuration, the observed name and the final activation check all use the retina's punctuation spacing. For example, `Suite !` and `Suite!` match the same rule. `Suite` remains distinct. Names with different accents or translations need separate entries. Identical names on the same origin can create additional interruptions even when some commands are harmless.

The rule covers recognized buttons and links in an observed world. The gate also checks a focused control on Enter or Space and detectable default submitters for implicit Enter. A live label change during activation can stop an action with `SUBMISSION_CHANGED`. Refresh the observation and verify server state before considering a retry. Edited fields may already have reached the application.

Host rules add confirmation requests. Existing explicit approvals, confirmation callbacks and automatic approvals still apply. Keep `confirmCommit`, `--allow-commit` and `--allow-commit-localhost` off unless you intend to authorize matching actions. A rule cannot force a click or suppress another guard. Use application permissions for authorization. Custom keyboard shortcuts, script-driven requests, arbitrary JavaScript, unrecognized controls, native WebMCP calls and renamed commands can escape label matching. This option is for locally launched browsers. It does not configure remote CDP connections.

## Profiling on Apple Silicon

On an SME-capable Apple processor, we reproduced a fatal SIGILL when the V8 CPU sampler interrupted a native ONNX Runtime kernel (Node 22.24.0, runtime 1.31.1). On macOS ARM64, Cyclade checks for SME when launched with `--cpu-prof` or `--prof` and rejects model loading with a diagnostic on a positive match. This does not cover profilers attached later through the inspector. Use `pnpm --silent test:incremental` or sample `process.cpuUsage()` and `performance.now()` around SDK calls. The engine leaves the numerical backend unchanged.

## Incremental observations

During table navigation Cyclade may prepare an observation while the application settles. The WebSocket transport computes SHA-256 digests of the layout, live probe and PNG replies directly from Chromium's bytes, excluding the RPC ID. The private ticket keeps those digests and the derived observation, allowing the three raw replies to be collected before the second capture. The page is always read again. Changed data, a missing digest or an unfamiliar reply format triggers a new audit. Document identity, viewport and event handlers are checked separately. Run `pnpm exec tsx --test tests/e2e/table-prediction.e2e.test.ts` after building to exercise these checks.

Run `pnpm build` then `pnpm --silent test:incremental` for a paired measurement on the local machine. The script compares full and incremental observations on a stationary table, a changed label and a moving element at three page sizes. Each series warms up four observations and measures 24. A mismatch in any prediction array or in the rendered view fails the comparison.

`wallMs` measures the complete SDK call. `nodeCpuMs` sums CPU time across Node and its native worker threads, excluding the separate Chromium processes. It can exceed wall time. `reused` counts skipped model executions and `neighbors` counts reused node neighborhoods across the series. Use the complete call time and CPU figures to evaluate the effect. Browser capture cadence and other workloads can dominate the timing on small pages.

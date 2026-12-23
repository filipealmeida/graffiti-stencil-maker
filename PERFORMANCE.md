# Graph execution baseline

The reusable harness is `web/scripts/perf-baseline.mjs`. It runs the release CLI and the studio's actual `api.run`,
planner, engine worker and WASM, without changing production execution. It writes one JSON document to stdout and
progress to stderr. A failing command, blocked report, missing/failed node, invalid output or unexpected cache
transition fails the harness instead of contributing a successful sample.

## Reproduce

Use the Node version in `.nvmrc`, the dependencies in `web/package-lock.json`, Playwright Chromium, Rust with the
`wasm32-unknown-unknown` target, `wasm-pack`, and nightly Rust with `rust-src` and that target. From the repository
root, after installing those prerequisites:

```sh
cargo build --release -p stencil-cli
cd crates/stencil-wasm
wasm-pack build --release --target web --out-dir ../../web/pkg
RUSTFLAGS='-C target-feature=+atomics,+bulk-memory,+mutable-globals -C link-args=--shared-memory -C link-args=--import-memory -C link-args=--max-memory=4294967296 -C link-args=--export=__wasm_init_tls -C link-args=--export=__tls_size -C link-args=--export=__tls_align -C link-args=--export=__tls_base' \
  rustup run nightly wasm-pack build --release --target web --out-dir ../../web/public/pkg-mt --out-name stencil_wasm -- --features threads -Z build-std=panic_abort,std
cd ../../web
node scripts/patch-mt-worker.mjs
npx playwright install chromium
cd ..
BENCH_REPEATS=3 node web/scripts/perf-baseline.mjs > baseline.json
```

The benchmark serves its own cross-origin-isolated Vite development page on an ephemeral localhost port; no other
server is needed. It requires both WASM builds and fails if the threaded engine cannot start. The `single` WASM case
deliberately blocks the threaded module and checks the fallback; `threaded` checks the reported actual pool size.
`BENCH_REPEATS` defaults to 3. Outputs are made in a private temporary directory and removed after validation.
The JSON retains every sample, per-node state/timing, output hash, thread count and observed engine count.

## Workloads and interpretation

The deterministic 200 x 136 SVG contains 24 separate black discs on white. Working resolutions are 180 and 2000
pixels on the long side. The four-node chain is Image -> Threshold -> Stencil -> Bridges (100 mm wide, 2 mm thick).
The eight-node fan-out shares Image and Threshold, then has two independent Reshape paint -> Stencil -> Bridges
branches. The branch widths are 100 and 110 mm; opening radii are 1 and 2 pixels for the small image and 9 and 16
for the large image. The downstream edit changes only the first stencil's width from 100 to 120 mm.

CLI samples start a new process and include project loading, graph execution and file writing. In the baseline
below, a sweep runs the chain in three child processes at 90, 100 and 110 mm, including summary creation. `nodeMs` sums the CLI report's
rounded per-node timings; it excludes graph setup and output encoding/writing, and is not a CPU-time measurement.
The harness checks every report, STL header/triangle count and output hash, and checks that the 100 mm sweep output
matches the standalone run and that all three sweep outputs differ.

Studio samples start **after** the image is uploaded and the primary worker initialized. A cold run has an empty
graph cache, not a cold browser/process; a warm run repeats the same graph in the same workers; then the edit runs.
The timer ends when `api.run` resolves, including worker scheduling, cache lookup, artifact collection/encoding,
messages and blob registration, but not image upload, initialization or the harness's subsequent validation.
Each reported node's `ms` is the engine's rounded computation/cache-lookup time, not the total wall time. During a
split the owner-only node timings omit work duplicated on the helper, so their sum is not total computation.

The harness checks all node states, mesh metadata (watertight and no remaining islands), nontrivial binary STL
structure and triangle count, and SHA-256 equality across the CLI, studio modes, repetitions and warm runs. It verifies the changed
branch changes, the other branch does not, and the single-engine warm/edit cache hits are as expected. The
`split=true` case **allows** the real cost-based planner to split; it does not force it. Check the observed worker
counts: the first run has no cost history and normally uses one worker, and a fast graph may never split. A second
engine has its own cache and may recompute shared ancestors. Worker counts are observed after each phase, not a
direct measure of how long workers were simultaneously busy.

For the single-thread chain only, a separate direct single-thread WASM engine recomputes the edited graph after the
timed runs. It measures individual `mime` and `artifact` calls for the source image, threshold mask and final solid,
and verifies the solid bytes match the studio's output. These timings are not subtracted from run wall times and do
not include worker messaging, other artifacts, `info` or part extraction; `mime` itself calls the encoder.

The page also samples a 10 ms main-thread interval and records the largest observed gap (`maxGapMs`). This tests
message handling on a blank page, **not** React rendering, animation smoothness, input latency, or the full studio
interface. The harness does not collect browser/process peak memory, profile cache size/eviction, or prove geometric
correctness beyond the checks above. Use a profiler for those questions.
WASM is release-optimized but the harness uses Vite's development transforms rather than a production bundle.
These numbers are not a benchmark of project loading, startup, uploads, downloads, or real user interaction.

## Recorded results

2026-12-22, source revision `2680e5c7e234ac3f3e855c69850afe64707dacae` plus this harness and documentation.
macOS 26.6.2 (Darwin 25.6.0), Apple M4 Pro, 14 CPU cores, 24 GiB RAM; Rust 1.99.0 release CLI and single-thread
WASM, nightly 1.103.0 for threaded WASM, wasm-pack 0.13.0, Node 22.24.0, Vite 8.3.4, Playwright 1.64.0 and
headless Chromium 156.0.8078.4. This was a shared machine, not a controlled or isolated performance environment.
Cases ran sequentially in the harness's fixed order, with no OS-cache flush or randomization.

All entries below are milliseconds, in run order (three samples). Cold studio samples use new browser
contexts; the same Chromium process and Vite server are reused. The CLI starts a new process for each chain run;
the first CLI sample was unusually slow, for an unmeasured reason. Every report was `ready`. Chain outputs had
3,908 and 40,428 triangles for small and large, respectively. Fan-out outputs had 3,588/3,724 and 40,428/40,428
triangles. All checks described above passed; these checks are not a substitute for inspecting a printable design.

### CLI

The node column is the sum of reported computation times, over all three children for a sweep.

| Workload | Threads | Wall | Node sum |
|---|---:|---|---|
| small chain | 1 | 25.7 / 11.9 / 12.3 | 9 / 6 / 6 |
| small chain | 4 | 11.8 / 11.6 / 12.6 | 6 / 6 / 7 |
| small sweep | 1 | 41.2 / 41.0 / 42.2 | 19 / 18 / 20 |
| small sweep | 4 | 42.3 / 39.1 / 39.5 | 19 / 17 / 18 |
| large chain | 1 | 197.5 / 192.9 / 191.9 | 187 / 184 / 182 |
| large chain | 4 | 190.9 / 195.5 / 193.8 | 181 / 183 / 182 |
| large sweep | 1 | 584.1 / 591.5 / 594.1 | 552 / 554 / 563 |
| large sweep | 4 | 595.8 / 593.5 / 582.5 | 561 / 561 / 549 |

### Studio graph API

The primary engine reported 1 or 7 threads. A helper uses the same configuration but its actual pool size was not
queried. `auto` permits splitting; the worker column shows observed counts after cold/warm/edit. The node sum is
from the cold run only.

| Workload | Primary threads | Planner | Workers | Cold wall | Cold node sum | Warm wall | Edit wall |
|---|---:|---|---|---|---|---|---|
| small chain | 1 | single | 1/1/1 | 45.1 / 42.9 / 43.6 | 23 / 22 / 24 | 11.5 / 11.3 / 11.6 | 21.1 / 21.5 / 21.0 |
| small chain | 7 | single | 1/1/1 | 45.3 / 43.8 / 45.0 | 23 / 23 / 25 | 11.3 / 11.9 / 12.0 | 21.8 / 21.2 / 21.6 |
| small fan-out | 1 | single | 1/1/1 | 90.9 / 92.4 / 92.4 | 31 / 29 / 30 | 51.8 / 52.2 / 52.5 | 62.2 / 59.9 / 61.2 |
| small fan-out | 1 | auto | 1/1/1 | 93.8 / 91.2 / 91.2 | 32 / 32 / 31 | 51.5 / 51.9 / 51.9 | 61.9 / 62.3 / 61.4 |
| small fan-out | 7 | single | 1/1/1 | 97.3 / 97.0 / 97.8 | 32 / 35 / 35 | 53.3 / 54.3 / 54.1 | 64.0 / 64.9 / 64.5 |
| small fan-out | 7 | auto | 1/1/1 | 97.5 / 99.6 / 97.0 | 35 / 36 / 33 | 54.6 / 54.3 / 53.8 | 62.0 / 61.7 / 65.4 |
| large chain | 1 | single | 1/1/1 | 441.2 / 442.6 / 442.9 | 369 / 369 / 370 | 11.4 / 11.0 / 11.4 | 219.9 / 210.2 / 209.1 |
| large chain | 7 | single | 1/1/1 | 443.3 / 440.8 / 454.1 | 369 / 366 / 379 | 11.4 / 11.7 / 12.0 | 212.3 / 214.2 / 216.4 |
| large fan-out | 1 | single | 1/1/1 | 998.3 / 1012.5 / 1015.9 | 857 / 871 / 875 | 51.3 / 52.4 / 51.8 | 253.9 / 254.5 / 258.2 |
| large fan-out | 1 | auto | 1/2/2 | 1006.7 / 1000.5 / 1003.2 | 865 / 861 / 863 | 475.2 / 503.1 / 484.6 | 216.7 / 225.6 / 218.8 |
| large fan-out | 7 | single | 1/1/1 | 1002.1 / 996.5 / 1015.3 | 860 / 856 / 872 | 54.4 / 53.7 / 53.3 | 259.5 / 253.7 / 264.6 |
| large fan-out | 7 | auto | 1/2/2 | 1009.4 / 1025.2 / 1008.6 | 870 / 881 / 868 | 477.2 / 479.2 / 490.0 | 222.0 / 228.9 / 222.2 |

In the large auto fan-out, the warm run is the first split and warms a new helper cache; it is not comparable to an
all-cache-hit single-engine rerun. The small graph never split. Across cold runs, the blank page's maximum 10 ms
interval gaps ranged from 10.5 to 11.8 ms. Neither these timings nor the lack of a scaling benefit here establish
behavior on other graphs or machines.

### Separate direct-WASM encoding calls

Each cell is three calls on independently computed edited chain outputs. `mime` and `artifact` are separate calls
and each can encode/copy; the precision of the browser clock makes `0.0` a rounded value, not zero work.

| Size | Output | Bytes | MIME call | Artifact call |
|---|---|---:|---|---|
| small | image PNG | 8,871 | 0.3 / 0.3 / 0.3 | 0.2 / 0.3 / 0.3 |
| small | mask PNG | 1,617 | 0.1 / 0.1 / 0.1 | 0.1 / 0.1 / 0.1 |
| small | solid STL | 195,484 | 0.0 / 0.0 / 0.0 | 0.0 / 0.0 / 0.0 |
| large | image PNG | 132,049 | 19.3 / 19.0 / 19.5 | 19.1 / 18.9 / 19.2 |
| large | mask PNG | 27,107 | 5.2 / 5.3 / 5.3 | 5.2 / 5.3 / 5.2 |
| large | solid STL | 2,021,484 | 0.0 / 0.0 / 0.0 | 0.2 / 0.2 / 0.2 |

## Preparing UI graph runs once

`web/scripts/perf-graph-runs.mjs` measures the per-node invocation overhead separately from expensive geometry:

```sh
# After rebuilding both WASM packages and patching the threaded helper as above:
BENCH_REPEATS=5 node web/scripts/perf-graph-runs.mjs > graph-runs.json
```

It uses a deterministic 32-pixel SVG, a four-node or 80-node graph, and either a source/threshold/morphology
chain or independent threshold branches. Every cold/warm pair uses a fresh real engine worker, with uploads and
initialization outside the timer. Both single-thread fallback and threaded startup are checked. Wall times include
JSON serialization, worker messages, the two existing message-loop yields per node, evaluation and artifact
encoding/transfer. The separate `apiMs` probe additionally includes the public API's planning and blob registration;
it is one observation per case, reuses the page's API cache, and is not included in the cold/warm medians.
Splitting is disabled here; this is a node-count/setup benchmark, not a geometry or parallelism benchmark.

The harness also compares direct single-thread WASM calls: `run(graph, [node])` for every node, one whole-graph
`run`, and (when available) `prepare` plus one `step` per node. These direct measurements exclude worker yields,
artifact encoding and messages. The preparation breakdown reports combined Rust JSON parsing, migration,
catalogue construction, validation, target/ancestor planning and index construction (`prepareMs`), schedule
serialization/JS parsing and cost ordering (`scheduleMs`), and incremental evaluation/result JSON (`stepsMs`).
It does not individually attribute Rust parsing versus migration versus validation. Direct timings are single
observations, always using the single-thread package, even beside a threaded-worker case.

### Measurements, 2026-12-22

Same shared M4 Pro environment as above. Before/after use the combined artifact encoder, so these changes do not
claim the earlier duplicate-encoding saving. Five sequential pairs per case, Chromium 156, release WASM, Vite
development transforms. Final timing runs did not overlap other validation commands. Times below are medians in
milliseconds; small differences and outliers should not be read as controlled-machine guarantees.

| Worker | Nodes / shape | Before cold | Prepared cold | Before warm | Prepared warm |
|---|---|---:|---:|---:|---:|
| 1 thread | 4 / chain | 12.0 | 11.4 | 11.3 | 10.7 |
| 1 thread | 4 / branches | 11.8 | 11.4 | 11.1 | 10.5 |
| 7 threads | 4 / chain | 12.7 | 11.7 | 11.7 | 10.9 |
| 7 threads | 4 / branches | 12.4 | 11.6 | 11.6 | 10.7 |
| 1 thread | 80 / chain | 888.6 | 796.2 | 873.6 | 791.8 |
| 1 thread | 80 / branches | 828.8 | 788.9 | 834.3 | 788.0 |
| 7 threads | 80 / chain | 872.3 | 788.7 | 884.3 | 792.3 |
| 7 threads | 80 / branches | 848.8 | 788.5 | 862.4 | 789.7 |

The public API probes fell from 873.5 to 787.4 ms (80-node single-thread chain) and 832.6 to 784.0 ms
(80-node single-thread branches). On the four-node chain they were 12.7 and 11.6 ms. These are individual samples,
not medians. Before/after keys matched for every node in every timed cold and warm sample.

In the final direct single-thread chain probe, repeated calls took 64.9 ms, a whole-graph call 1.3 ms, and prepared
incremental evaluation 2.1 ms including disposal. Of that prepared time, preparation was 0.21 ms, JS schedule
handling 0.53 ms and steps 1.25 ms. For branches the corresponding totals were 35.5, 0.9 and 1.6 ms. Four-node
repeated calls were below 1 ms; there is no justification here for removing cancellation yields to chase their
small setup cost. Large-graph wall improvement is about 5-11%, not the direct-call speedup: timer yields still
dominate these intentionally cheap nodes.

### Execution and cache semantics

The worker owns a WASM `PreparedRun` handle for one request. It prepares the migrated dependency closure once,
then retains the existing cost-ordered, node-at-a-time scheduling and cancellation boundaries. Each step uses the
same evaluator, cache keys, parameter cleaning, node errors, outputs and progress hook as batch `Engine::run`;
only that step's state, logs and fresh artifacts cross the boundary. Invalid graphs fail before any evaluation.
Core `Engine::run` remains available to the CLI and other WASM callers. An explicit empty UI target list remains
a no-op; the batch engine's existing empty-list meaning (all nodes) is unchanged.

At the time of these measurements the engine cache was 64-entry FIFO, with no promotion on hits. The later
[cache-budget evaluation](#graph-cache-retention-and-memory-budget) below supersedes that policy. Run-local results retain evaluated inputs until
the handle is freed, so an evicted ancestor is not traversed or computed again within that run. Consequently the
80-node cold chain emits 80 artifacts, versus 1,025 before; branches emit 80 versus 81. A graph larger than the
cache can still miss on a warm rerun (these chains miss throughout). Removing redundant ancestor evaluations also
removes their incidental FIFO insertions/hits; the branch benchmark's former single warm hit is not retained.
Four-node warm reruns remain all-cache-hit and transfer no fresh artifacts. Run-local retention is not an increase
in the persistent cache limit, but can keep more than 64 outputs alive until the run ends; peak memory was not
measured.

Success, error, cancellation and supersession release only their own prepared handle. A poisoned WASM module
is discarded rather than invoking destructors that could mask the original panic. Worker restart, asset replay,
hard cancellation and the two-engine branch ownership protocol are unchanged.

Focused core/worker tests cover chains beyond the FIFO limit, branches in a different legal cost order, migration,
target-only and empty/unknown targets, invalid graphs, missing inputs, dependency failures, warm/edit reruns and
abandonment. Browser tests exercise cancellation/supersession, artifact collection, stalled-worker replacement and
fatal-error recovery with image replay. Fatal recovery is injected at the worker message boundary, not by causing
a real Rust panic. A separate `BENCH_REPEATS=1` run of `perf-baseline.mjs` passed its geometry, hash, warm/edit and
CLI parity checks in both WASM modes; the large auto fan-out actually used two workers on warm/edit runs.

## CLI sweep reuse

`web/scripts/perf-cli-sweeps.mjs` measures the CLI alone, with no browser or npm dependencies:

```sh
# Before applying the sweep change:
cargo build --release -p stencil-cli
cp target/release/stencil /tmp/stencil-before-sweep-reuse
# After applying it:
cargo build --release -p stencil-cli
BENCH_REPEATS=5 node web/scripts/perf-cli-sweeps.mjs \
  /tmp/stencil-before-sweep-reuse target/release/stencil > cli-sweeps.json
```

The script also accepts one binary for standalone measurements. It uses the same deterministic 24-disc,
four-node Image -> Threshold -> Stencil -> Bridges workload described above, at 180 and 2000 pixels, with one
thread. Each sweep has three values: stencil width 90/100/110 mm, bridge width 1/2/3 mm, or source resolution
R/R-1/R-2. The bridge case has no islands, but still exercises the Bridges node and reuses the costly stencil.
References are separate single-run processes for every combination using the first binary. Every timed sweep
must produce the expected summary rows, a structurally valid STL byte-for-byte equal to its independent reference,
and matching verdict, findings and metrics. Output writing and summary creation are inside the wall timer;
reference generation and subsequent validation are outside. Raw JSON includes all wall samples, rounded per-node
timings and cache flags. Temporary outputs are removed.

### Measurements, 2026-12-22

Rust 1.99.0 release builds, macOS 26.6.2, Apple M4 Pro (14 logical CPUs, 24 GiB RAM), Node 20.16.0.
The before binary includes the preceding prepared-run changes in this worktree but not sweep reuse.
Five repetitions per case, alternating before/after order; cases run sequentially on a shared, uncontrolled
machine without OS-cache flushing. All output/report checks passed. Times below are median milliseconds for a
complete three-combination sweep. Node sums are rounded computation timings, not CPU time or the total wall time.

| Resolution | Changed parameter | Before wall | Reused wall | Speedup | Before / reused node sum | Reused hits |
|---|---|---:|---:|---:|---:|---:|
| 180 | stencil width | 37.0 | 30.4 | 1.22x | 18 / 18 | 4 |
| 180 | bridge width | 37.6 | 24.0 | 1.57x | 18 / 12 | 6 |
| 180 | source resolution | 37.3 | 30.0 | 1.24x | 17 / 16 | 0 |
| 2000 | stencil width | 559.4 | 502.4 | 1.11x | 532 / 483 | 4 |
| 2000 | bridge width | 551.8 | 250.7 | 2.20x | 525 / 236 | 6 |
| 2000 | source resolution | 584.1 | 558.1 | 1.05x | 554 / 541 | 0 |

All before runs had zero hits. Width edits reuse Image and Threshold on the second and third runs; bridge edits
also reuse Stencil. Source-resolution edits invalidate the whole dependency chain and have zero hits: any wall
improvement there is process/thread-pool reuse and measurement noise, not reuse of unchanged graph results.
The initial three-sample profile attributed roughly 130-143 ms per large stencil and 12-13 ms per Image decode,
explaining why downstream bridge sweeps benefit much more than width sweeps.

Full wall samples, in run order:

| Resolution / edit | Before | Reused |
|---|---|---|
| 180 / stencil | 36.9 / 36.2 / 38.7 / 37.2 / 37.0 | 572.3 / 31.9 / 30.4 / 29.5 / 29.2 |
| 180 / bridge | 37.9 / 36.6 / 40.1 / 37.1 / 37.6 | 23.8 / 24.0 / 24.2 / 24.2 / 23.6 |
| 180 / source | 36.3 / 38.2 / 37.3 / 37.9 / 36.4 | 30.0 / 28.9 / 32.8 / 29.2 / 30.0 |
| 2000 / stencil | 558.8 / 555.9 / 566.9 / 559.4 / 559.8 | 502.4 / 497.2 / 500.8 / 503.8 / 503.7 |
| 2000 / bridge | 554.8 / 553.1 / 551.3 / 551.8 / 544.1 | 252.5 / 250.7 / 250.1 / 256.9 / 246.4 |
| 2000 / source | 581.4 / 584.1 / 577.8 / 593.0 / 584.9 | 546.8 / 566.3 / 569.2 / 558.1 / 558.0 |

The first invocation of the new binary was an unexplained 572.3 ms outlier. It is included above and in the median,
not removed. These results do not establish peak-memory usage, scaling with many combinations, or speedups for
graphs dominated by font discovery, input loading or output encoding.

### Reuse and isolation boundaries

Only multi-combination sweeps use the worker. The supervisor still owns run ordering, output directories, summary
creation and exit status; worker stdout statistics remain suppressed. A completion acknowledgement is sent only
after all outputs have been written. Parameter errors, graph/output failures, strict-report failures and panics
terminate that worker, fail that combination and force a cold worker for the next one. Batch-only and
single-combination cases keep their original independent-process strategy.

Each combination reloads its project/input and source override, reapplies settings to a new graph and resolves
fonts into a new engine. The previous cache is offered only after exact equality of all registered upload and font
bytes, never merely paths, names, file lengths or modification times. Changed assets discard reuse conservatively,
including on otherwise unaffected branches. SVGs that may read linked files are ineligible, even if those files
are currently missing; the SVG parser checks this with an external-image resolver rather than string matching.
Graph topology, cleaned parameters and dependency keys are still checked by the existing evaluator.

At the time of these sweep measurements the 64-entry FIFO was unchanged. Up to 64 prior entries were offered separately and entered the new engine's
FIFO only when hit. This prevents unused results from earlier combinations from evicting current-run outputs or
changing report contents. The prior offer is replaced, not accumulated, on the next combination; freshly loaded
assets replace the old asset registry. There is no disk cache or cross-invocation reuse. Cache/report timing
fields describe the actual run; report and CSV schemas are unchanged.

Focused CLI tests compare bytes, file names and report contents (excluding timings/cache flags) with independent
processes for Cartesian batch/sweeps, ordinary picture pipelines, downstream project edits, same-path source
changes, embedded assets/models, font replacement/fallback and linked SVG edits. They also cover invalid
parameters, graph failures, strict failures, recovery to a cold worker and the 64-entry eviction boundary.

## Studio engine-pool coordination

The primary keeps its original half-of-reported-cores budget. The helper is capped at the smaller of that budget
and the remaining cores after reserving one. If its budget is one it uses the single-threaded WASM build, as before
for a one-thread budget. On one or two reported cores, two concurrent single-threaded engines cannot leave a core
free. A helper retains the same budget when restarted, and no existing engine is restarted merely to resize its pool.
The cap applies to configured engine execution/Rayon pool sizes, not all browser, operating-system or worker
threads; other applications can still cause contention. `hardwareConcurrency` is only a browser estimate.

### Measurement method

With the same WASM build prerequisites as above, run:

```sh
BENCH_REPEATS=3 node web/scripts/perf-engine-pools.mjs > ui-pools.json
BENCH_TILED=1 BENCH_REPEATS=3 node web/scripts/perf-engine-pools.mjs > ui-pools-tiled.json
```

The harness loads the actual React studio in headless Chromium through an isolated Vite development server. It
uploads the 24-disc SVG described above before timing, then uses the studio store's graph runner, progress updates,
and React rendering. Cold means empty engine caches after startup/upload; warm is a rerun; the two edits change
both morphology radii. The default graph has shared Image and Threshold ancestors at 2000 pixels, then two
Morphology -> Stencil -> Bridges branches. The tiled graph has independent sources at 2000 and 1900 pixels and
two Morphology -> Tile plan -> Stencil -> Bridges branches; each produces nine tile STLs, and tile construction
uses Rayon in the threaded build. The harness verifies all nodes finish, validates STL structure, compares output
hashes across modes and repetitions, and verifies that both dispatched split runs overlap. It checks configured
thread counts reported by each worker, not CPU utilization or actual simultaneous runnable threads.

The planner is allowed to split, not forced: these cold runs all used one engine, while warm and both edit runs
dispatched two when splitting was enabled. The first split creates a helper with an empty cache; its warm time is
therefore not comparable to an all-cached single-engine warm run. During each run the harness records animation
frame gaps and repeatedly opens and closes the real command palette using Playwright input. The click/open/Escape
round trip includes Playwright actionability waits and automation overhead, and the last action can finish after
the graph run. Neither metric is a direct measurement of human input latency or a substitute for a profiler.

### Results, 2026-12-22

Shared, uncontrolled Apple M4 Pro, 14 physical/logical CPUs, 24 GiB RAM, macOS 26.6.2; Chromium 156.0.8078.4
reported 14 logical CPUs; Node 22.24.0, Playwright 1.64.0, release WASM. Before and after were measured in
separate sequential batches, not interleaved or randomized. Three samples per case. The first edit's wall times
below include studio graph scheduling, worker messages, artifact collection and React updates, but not output
validation or startup/upload. Cells show all three samples in milliseconds.

| Graph | WASM | Engines dispatched | Before | Coordinated |
|---|---|---:|---|---|
| shared | single | 1 | 740.4 / 722.4 / 719.6 | 725.1 / 740.2 / 753.3 |
| shared | single | 2 | 391.9 / 392.9 / 393.8 | 390.7 / 395.6 / 412.2 |
| shared | threaded | 1 | 720.0 / 719.6 / 750.5 | 739.9 / 750.8 / 758.6 |
| shared | threaded | 2 | 385.1 / 393.3 / 430.8 | 406.0 / 403.1 / 411.5 |
| tiled | single | 1 | 1004.9 / 985.9 / 948.0 | 970.8 / 980.1 / 998.0 |
| tiled | single | 2 | 902.9 / 875.9 / 804.8 | 875.5 / 870.2 / 896.4 |
| tiled | threaded | 1 | 897.0 / 832.5 / 843.7 | 859.7 / 857.8 / 861.1 |
| tiled | threaded | 2 | 624.3 / 577.8 / 581.7 | 618.3 / 616.7 / 586.1 |

Both threaded engines reported seven pool threads before; afterwards the primary reported seven and the helper
six. The configured 14-thread total previously equaled the machine's logical CPU count, with two additional
engine workers and the page also present: saturation is possible, but actual simultaneous CPU oversubscription
was **not** measured. The new configured total is 13; this is headroom, not a guarantee of an idle core. Single
WASM reported one thread per engine in both batches. Before/after output hashes matched for every phase and graph.

For the first edit, the largest observed frame gap across the three coordinated runs was 16.7 ms for the shared
graph in both split modes; for the tiled split it was 100.0 ms with single WASM and 83.3 ms threaded. Tiled
split command-palette round trips had median / maximum 75.8 / 722.0 ms (single, 14 actions) and 45.3 / 357.3 ms
(threaded, 20 actions). Before coordination the corresponding maxima were 741.6 and 351.0 ms. Long automated
round trips are not attributed to pool contention here. In this small, non-interleaved sample the threaded tiled
split median increased from 581.7 to 616.7 ms; the results do not prove a speedup or rule out a regression on other
workloads or machines. The single-engine allocation and fallback path are unchanged, but these noisy timings
alone cannot prove unchanged performance.

## Graph-cache retention and memory budget

### Reproduce and interpret

`crates/stencil-core/examples/graph_cache.rs` profiles real core execution, including validating/encoding every
fresh output. Its `small` case runs 96-key chains and fan-outs cold, warm and after a leaf edit; `edits` changes a
threshold 80 times; `large` produces 24 distinct RGB outputs at resolutions 1976 through 1999, then repeats the
latest; `split` evaluates two target closures in independent native engines (a simulation of cache ownership, not
parallel UI scheduling). Every selected node must succeed and every fresh output must be readable and encode.
The large case asserts distinct computations, rather than accidentally benchmarking resolutions clamped to one key.

```sh
cargo build --release -p stencil-core --example graph_cache
target/release/examples/graph_cache small
target/release/examples/graph_cache edits
target/release/examples/graph_cache split
# macOS: run the executable directly so build-tool memory is not included.
/usr/bin/time -l target/release/examples/graph_cache large
# After rebuilding both WASM packages, as described above:
node web/scripts/perf-graph-cache.mjs > graph-cache-browser.json
```

For before/after native comparisons, preserve the old release executable before rebuilding. For browser comparisons,
run the same script against each revision's WASM packages. The script tolerates the old package's lack of cache
statistics, reporting `null`, not a fabricated byte estimate. It checks every node and fresh reference, compares cold,
warm and revisited output hashes, and uses the actual public UI API/planner/workers for the split case. The split
graph is the eight-node, 2000-pixel shared-ancestor workload above. All worker computation is recorded, including
non-owner shared ancestors. A fresh page/context isolates each workload's WASM high-water capacity. Single-thread
WASM is deliberate, to isolate retention from pool sizing; the threaded package is covered by worker tests.
The small-graph API probes also check that the final preview is still present and correct after a warm rerun.

Three different quantities must not be conflated:

* **Estimated cache bytes** charge retained Rust outputs' vector capacities, geometry, nested parts, JSON and
  approximate bookkeeping. Shared `Rc` payloads are conservatively charged again for each output/entry referencing
  them. These are in-memory payloads, **not compressed PNG/ZIP download sizes**. Native and WASM headers differ.
  Allocator overhead, unused map capacity, uploads/fonts, run-local references, computation/encoding buffers,
  JS heaps and browser blobs are not included. This is neither an exact allocation census nor process memory.
* **Native maximum RSS** is `/usr/bin/time -l`'s process high-water resident set, including work outside the cache.
* **WASM linear bytes** is the direct engine module's `memory.buffer.byteLength`, including allocator capacity,
  working/validation buffers and freed blocks it can reuse. It does not shrink with eviction and is **not browser
  resident memory**, JS heap size, or the sum of all UI worker memories. Browser process memory was not profiled.

### Measurements, 2026-12-22

Shared, uncontrolled M4 Pro / 24 GiB machine, release native and WASM builds, Chromium 156.0.8078.4,
Node 26.14.0 for the browser harness. The before build is the initial dirty worktree's 64-entry FIFO (including
prepared runs and CLI sweep reuse), not pristine HEAD. Native before/after used the same estimator and example.
Browser before/after used the same worker artifact-restoration path to isolate the Rust retention change.
Hit/computation counts and retained estimates below were deterministic. Browser memory figures are single
sequential observations; native RSS is three before/after pairs, with no overlapping validation or OS-cache flush.

| Workload / phase | Before hits / evaluated | Budgeted hits / evaluated | Computed before / budgeted |
|---|---:|---:|---:|
| 96-key chain, warm | 0 / 96 | 96 / 96 | 96 / 0 |
| 96-key fan-out, warm | 0 / 96 | 96 / 96 | 96 / 0 |
| Either graph, leaf edit | 0 / 96 | 95 / 96 | 96 / 1 |
| 80 successive threshold edits, total | 78 / 160 | 79 / 160 | 82 / 81 |
| 24 large images, newest repeated | 1 / 1 | 1 / 1 | 0 / 0 |
| Large image revisited after eviction (WASM) | 1 / 1 | 0 / 1 | 0 / 1 |

The 96-key cold runs compute all 96 in both builds. Increasing the entry allowance is useful here: before,
64 retained entries charged only 81,408 native bytes; afterwards all 96 charge 124,160 bytes. An ordinary LRU
with the old 64-entry cap would still scan-thrash these chains, so promotion alone is not the fix.

| Large-image sequence, after the 24th image | Before | Budgeted |
|---|---:|---:|
| Retained entries | 24 | 11 |
| Native estimated retained cache | 271.24 MiB | 125.13 MiB |
| Cache evictions | 0 | 13 |
| Native peak RSS, all three samples | 710.47 / 710.53 / 710.55 MiB | 710.53 / 710.39 / 710.48 MiB |
| Direct WASM linear capacity | 353.50 MiB | 216.69 MiB |

This is a **54% reduction in estimated retained cache**, not a 54% reduction in process/browser memory.
Native peak RSS is effectively unchanged in this workload. WASM grew less linear memory, but this is not a
browser-RSS claim. The deliberate trade-off is one recomputation when revisiting an evicted old image; its bytes
matched the original exactly. The newest image remains a hit. All comparable final-image and split-geometry hashes
matched before/after. Chain erosion can converge to identical pixels despite a changed dependency key.

In the real UI split, both policies compute eight nodes cold on the primary. The first split computes five on a
new helper while the primary has five hits; this is **not** an all-warm run. The next split has ten hits and no
computations (eight unique nodes plus two duplicated ancestors). Editing one stencil recomputes two nodes, with
eight hits across both engines, in both builds. After warming, the new estimates are 28,462,834 primary bytes plus
19,671,621 helper bytes: **45.90 MiB aggregate**, versus 27.14 MiB with only the primary. The helper also duplicates
uploads, allocator capacity and working sets outside those numbers. Splitting is not a cache-memory optimization.
The native 96-key closure simulation additionally reduced first-split computations from 95 to 49 by retaining the
primary's full cold graph; later split reruns compute nothing in both policies.

### Policy and correctness boundaries

The cache now uses **128 MiB of estimated outputs per engine**, LRU promotion on evaluation hits, and a **1024-key
metadata guard**. The measured cheap graphs fit comfortably while large historical artifacts no longer grow
retention just because fewer than 64 keys exist. These defaults are a measured compromise, not a claim that LRU
or 128 MiB is optimal for every project. Graphs exceeding either working-set limit can still thrash. No global
cross-worker budget or planner change is claimed: two engines normally permit 256 MiB estimated retention total.
Planner signature history remains a scheduling heuristic, not authoritative cache residency.

The latest computed/requested entry is always retained even if it alone exceeds the estimate budget; the next
admission may evict it. This soft-budget exception keeps immediate artifact/part collection valid, rather than
returning a fresh key whose bytes have already vanished. Lazy tile-preview geometry is included in statistics and
recharged at the next hit/admission. Run-local `PreparedRun` references still keep evicted ancestors alive until
the handle is dropped: downstream/late consumers do not recompute or lose their inputs mid-run. Thus the budget
does not cap total live output allocations during a run. Reused CLI entries share this same budget and are older
than current entries; unused prior results cannot displace current ones. Asset-equality/link safety checks remain.

`cache_stats` (core/WASM), the worker `cachestats` operation, and `engineCacheStats` (UI API) expose estimated bytes,
entry count, configured limits, and lifetime evaluation hits/misses/evictions. Failed evaluations can count as
misses; the successful benchmark's misses equal computations. Read-only artifact access does not promote entries.
After eviction, core `value` returns `None`; WASM `info`/`mime` return empty strings and artifact/part requests retain
their explicit missing-artifact errors. Rerunning the target recomputes as needed. Batch `outputs.available` now
reflects actual retained access at return, and batch JSON `fresh` includes only readable computed outputs.
`take_fresh` remains the computation history and can include subsequently evicted keys; callers must check `value`.

The browser's independent **48-key blob/info limit** is unchanged. A missing blob can now be re-encoded from a
cache hit without setting `cached=false` or inventing Rust `fresh` computations. The single-engine worker mirrors
the blob key window during the run, not just its initial snapshot. Split/interrupted streams conservatively resend
cached outputs because their interleaved blob evictions cannot be predicted locally. This may add encoding/transfer
work; a hit is not a promise of zero UI work. At completion only the most recently retained 48 keys are guaranteed
browser blobs; an earlier evicted preview needs a target rerun. Encoding failures now reject explicitly instead of
registering an empty success-shaped artifact.
Replaced part blob URLs are revoked as well as replaced preview URLs, so repeated restoration does not leak URLs.
Restoration enumerates actual retained artifacts via `output_names`, including hidden palette/layout/cut metadata,
not only declared graph ports.

Focused tests cover byte-pressure LRU promotion, replacement accounting, the metadata guard, nested/capacity
estimates, lazy tile growth, an oversized latest result, batch availability/fresh reporting, late downstream consumers,
CLI reuse sharing one budget, WASM missing-output errors and byte-identical recomputation. Worker tests cover warm
graphs over the old limit, restoration across the rolling 48-key blob window, concurrent-stream restoration, and
existing cancellation/failure behavior. The split harness checks on-demand part bytes against transferred previews,
warm output identity, the edited branch changing, the untouched branch remaining identical, and a stable 16 live
blob URLs across cold/first-split/warm-split (URL counts are not memory-byte measurements).

## Progress reporting

Reproduce the progress-heavy measurement with:

```sh
cargo build --release -p stencil-cli
cargo build --release -p stencil-core --example progress_overhead
# Build the single-thread WASM package as described above.
BENCH_REPEATS=3 node web/scripts/perf-progress.mjs > progress-results.json
```

The harness runs a 500-pixel, 64-ring image through Image, Threshold, Stencil and almost-greedy Bridges.
It checks graph completion and STL structure, compares CLI and UI STL SHA-256 hashes, and counts worker
progress messages and their log entries. It runs the actual studio store in Chromium, single-thread WASM,
one worker. The native comparison alternates fresh engines with the CLI-style stderr hook and without a
hook; it checks the resulting bridge keys. CLI output goes to a pipe. The native hook timing includes the
callback's clock and counting instrumentation, not scope formatting outside the callback.

On the shared, uncontrolled M4 Pro / 24 GiB machine, Chromium 156 and Node 22.20, three sequential
before and after runs gave:

| Metric | Before | Batched |
|---|---|---|
| CLI progress lines | 221 | 221 |
| CLI wall time, ms | 286.6 / 288.4 / 275.6 | 262.2 / 256.9 / 260.6 |
| UI progress messages | 229 | 58 |
| UI log entries | 225 | 225 |
| UI wall time, ms | 454.2 / 460.3 / 460.0 | 394.0 / 392.6 / 397.5 |
| Largest animation frame gap, ms | 100.0 / 100.0 / 100.0 | 33.3 / 33.3 / 16.7 |

Command-palette click/open/Escape round trips ranged from 104 to 369 ms before (six actions) and 32 to
162 ms after (25 actions). These include Playwright and actionability overhead, and the final interaction can
finish after the run. The native no-hook runs took 247.8 / 238.9 / 237.0 ms; hooked runs took 237.9 /
246.3 / 238.3 ms, with 221 callbacks taking 0.97 / 1.11 / 0.99 ms in total. The interleaved native data
does not establish a material CLI penalty, so CLI progress is unchanged. Before/after browser batches were
not interleaved, and changing load or CPU conditions may contribute to the observed times and frame gaps;
they are not guarantees of human input latency or threaded-WASM performance.

The worker sends the first update of each phase immediately, batches subsequent same-phase updates for up
to 50 ms while updates continue, and flushes before a phase change or node completion/error. Each batch
contains every original debug log in order; buffering is capped at 128 logs. Tile/scope changes are preserved.
Terminal node states, artifacts, errors and cancellation messages bypass batching. A quiet phase has no timer:
its latest pending update is flushed at the next update, phase change or node return. The main thread now
measures cancellation age from the first running message rather than the latest sub-step, so frequent updates
cannot indefinitely defer a hard cancellation. The worker remains synchronous within a node; stopping a long
node still requires the existing worker-restart mechanism.

## Graph-scoped source restoration

The studio no longer enumerates IndexedDB at startup or replays the library into a helper/replacement worker.
Before a run, each engine loads only the images, imported models and named system fonts in its assigned targets'
ancestor closure. AI Image uses its saved image ID. Concurrent requests share a per-engine load promise; successful
loads are reused, failed loads can be retried, and replacement workers start with an empty registry. Superseded
or cancelled restoration cannot dispatch an obsolete graph run.

Uploads and embedded project imports still validate on the primary and persist their original bytes; IDs from
older project files are remapped as before. Helpers fetch those assets only when needed. Image inspection, model
inspection/preview/repair also load their requested source on demand. Missing/corrupt/wrong-kind stored sources
and unavailable system fonts reject explicitly instead of being silently skipped. A missing required asset fails
the run with an actionable error; missing assets outside the requested target closure do not block it.

Unused persisted images/models are not deleted or rewritten and remain available to later projects and exports.
Previously used sources are not evicted from a still-live engine: this change avoids replay, not cumulative session
retention or graph-cache invalidation. Font bytes remain session-only, as before; browser reload still needs Local
Font Access permission and an installed font. Database connections close when their transaction completes, and
writes resolve after commit. Restoration transfers the IDB-owned buffer, while uploads/fonts transfer a copy so
their persistent/session copy is not detached.

### Reproduce and scope

```sh
# Requires the existing WASM packages, web dependencies, and Playwright Chromium.
BENCH_REPEATS=3 node web/scripts/perf-asset-restore.mjs > asset-restore.json
# Optional: BENCH_ASSETS=60 (per source kind); BENCH_FONT=/path/to/font.ttf
```

The harness serves its own cross-origin-isolated Vite development page and seeds 60 distinct SVGs and 60
triangulated OBJ tetrahedra, each padded by 256 KiB (about 30 MiB total). The active autosaved graph uses one
image, one model and one system font. Before helper startup it loads 11 additional font names into the session
cache. Local Font Access is stubbed with 12 names for the same valid face, not 12 different installed fonts.
The portable default face is the repository's DejaVuSerif-Bold; the recorded comparison below used
`BENCH_FONT=/System/Library/Fonts/Supplemental/Arial.ttf` (773,236 bytes).

Studio startup runs from reload through the real store's three completed nodes. The helper phase measures a
subsequent split through completion, and restart measures forced primary termination at a running-node boundary
plus the recovery run. Each phase checks completion of every expected node. To isolate asset costs, threaded
module requests are blocked in both versions, and the worker-message observer supplies fixed 600 ms cost history
to the unmodified split planner. These are deterministic helper-startup probes, not natural scheduling or parallel
speedup measurements. Recovery and split execution with actual threaded workers are covered separately by e2e tests.

Transferred bytes count source/font payloads posted from the main thread to workers, not network traffic or
artifacts. Memory samples sum live workers' single-thread WASM `memory.buffer.byteLength` after each phase:
allocator/linear-memory capacity, **not peak memory, physical RSS, JavaScript heap, IDB storage or browser blobs**.
Loading all font names before the helper phase deliberately grows the primary's memory in both versions.
The development page uses React StrictMode; the old startup effect replays the collection twice (240 source
messages plus one font), whereas production would replay it once. Do not interpret that byte ratio as a production
startup prediction. The new path coalesces concurrent restoration and sends each required source once.

### Recorded comparison

2026-12-23, revision `2680e5c7e234ac3f3e855c69850afe64707dacae` plus the existing uncommitted performance work,
before and after this TypeScript change. Shared, uncontrolled Apple M4 Pro / 24 GiB machine, Darwin 25.6.0,
Node 22.24.0, Chromium 156.0.8078.4. Three sequential fresh browser contexts per version; no cache flush,
randomization or interleaved before/after trials. Source payload bytes and sampled memory were identical across
the three repetitions for each version.

| Phase | Before wall ms (3 samples) | Demand-loaded wall ms (3 samples) | Source/font bytes before -> after | Total WASM MiB before -> after |
|---|---|---|---|---|
| Studio reload + active graph | 339 / 336 / 329 | 188 / 181 / 182 | 63,708,996 -> 1,297,699 | 41.94 -> 12.44 |
| Helper startup + split run | 201.0 / 198.8 / 209.3 | 23.5 / 22.9 / 22.1 | 40,746,712 -> 262,212 | 99.63 -> 23.19 |
| Forced primary restart + recovery | 205.4 / 205.3 / 216.9 | 37.6 / 35.9 / 34.9 | 40,746,712 -> 1,297,699 | 99.88 -> 15.31 |

Median wall reductions were approximately 46%, 89% and 83% in this small, padded-source workload.
The assigned helper only needed the model (one upload versus 132 source/font messages before); the replacement
primary needed all three active assets (three uploads versus 132). Larger graphs, decoding-heavy images, real
thread pools, font permissions, cold network caches and machine load will change the timings.

Focused tests cover target ancestors and AI sources, graph/source changes, shared split ancestors, concurrent
inspections, uploads/import remapping/export, browser reload, later projects, forced/fatal worker replacement,
cancellation during restoration, missing sources/fonts, wrong-kind/corrupt records, storage errors and retries.
An unrelated malformed stored image is deliberately retained across the real UI reload test to ensure it cannot
block startup.

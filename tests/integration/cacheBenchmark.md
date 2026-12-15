# Cellar cache benchmark

Run `pnpm benchmark` for seven offline samples per workflow. Run
`pnpm benchmark:live` for a single pass against the public Cellar endpoint.
Both commands use [the same benchmark](./cacheBenchmark.test.ts).
The normal test suites skip it.

The benchmark reads the English AI Act (`32024R1689`) in 20,000-character
plain-text windows. Each workflow gets a fresh server-side client except
the warm read, which immediately repeats the cold read. The outline workflow
reads from the first three article offsets. The parallel and sequential ELI
workflows read the same three windows. OJ timing isolates identifier resolution.

Times cover the tool handlers or the OJ resolver, excluding module loading,
MCP transport and model time. Counts include each application-level fetch
attempt, including retries. Redirects inside fetch are transparent. The offline
run repeats the abridged AI Act fixture 128 times and adds 25 ms per simulated
request. The live run uses the actual document and is sensitive to network
conditions, connection reuse and upstream caching.

## Results on 2026-12-15

Measured on Node 26.14.0, before (commit `8079d23`) and after the cache changes.
Offline values are medians. Live values are individual observations, with one
sample per state to limit load on the public endpoint. All times are in ms.

| Workflow | Offline before | Offline after | Live before | Live after | Requests before → after |
|---|---:|---:|---:|---:|---:|
| Cold page | 29.98 | 30.86 | 734.56 | 709.03 | 1 → 1 |
| Warm page | 29.14 | 0.09 | 318.04 | 0.18 | 1 → 0 |
| Outline + three articles | 118.65 | 35.00 | 1247.28 | 360.14 | 4 → 1 |
| Three sequential pages by ELI | 174.22 | 58.54 | 1394.20 | 680.87 | 6 → 2 |
| Three OJ resolutions | 79.59 | 26.39 | 240.06 | 94.30 | 3 → 1 |
| Three parallel pages by ELI | 66.74 | 59.40 | 889.62 | 527.94 | 6 → 2 |

The benchmark prints a SHA-256 prefix of each result. All six matched across
revisions in each mode. The request counts also matched between offline and live
runs. Parallel calls already overlapped before the change, so the main benefit
there is reduced load on Cellar. The cold page still needs a download.

To repeat the baseline on the original revision, copy the benchmark test into
the same location there and run
`pnpm run test:integration --mode cache-bench-mock tests/integration/cacheBenchmark.test.ts`
or use `--mode cache-bench-live` for the network run. Compare hashes within the same
mode. Live content may change over time.

# DevEx telemetry trends with Prometheus and Tempo metrics-generator

Status: accepted

ADR 0004 gave per-run traces (waterfall + `mise run metrics` aggregates) but no trends over time: Tempo 2.10 TraceQL metrics queries need a metrics-generator and return empty series without a Prometheus remote-write target. We add a pinned Prometheus service (`prom/prometheus:v3.5.0`, loopback `127.0.0.1:9090`, 512 MiB cap, size-driven retention 1 GB) to `compose.obs.yaml` and enable Tempo's span-metrics processor (`metrics_generator` in `obs/tempo-config.yaml`, `remote_write` to `http://prometheus:9090/api/v1/write`, generator WAL inside the existing `tempo-data` volume). Grafana gets a provisioned Prometheus datasource (`uid prometheus`) and the existing `devex-telemetry` dashboard is extended with timeseries panels: p95 duration per mise task and cumulative call/failure counts per task, all tasks shown with a `Tâche` template variable to filter. A "tendance" here means the value of a metric over time (not a single aggregate), a "mise task run" is one execution of a mise task, and an "échec" is a task span whose `process.exit.code` is non-zero — none of these terms enter `GLOSSARY.md`, which stays reserved to the application domain as ADR 0004 decided.

## Considered Options

- TraceQL metrics queries in Grafana without Prometheus: rejected — they parse but return empty series; the remote-write to Prometheus is the missing half.
- Windowed PromQL (`rate`/`increase` over 1 h, 24 h or 7 d — the handoff example): rejected after live verification — mise task runs are sparse (a few per day), so `rate(...[24h])` returns NaN for tasks with a single run and `increase` undercounts the first run (3 runs of `status` counted 2.33). Panels use the raw cumulative counters/buckets instead: correct from the first run, and the dashboard time range still shows how the cumulative p95 evolved. Counter reset on Tempo restart (generator WAL is cleared on startup) is the accepted cost; Prometheus history keeps the pre-restart samples.
- Default span-metrics histogram buckets (milliseconds, for web services): rejected — task durations run from seconds to ~150 s, so buckets are adapted to seconds (`1, 2, 5, 10, 30, 60, 120, 300`). Task spans are identified by the intrinsic `span_name` label (mise names the span after the task display name, e.g. `test`), plus whitelisted dimensions `process.exit.code`, `mise.task.skipped` and `mise.task.name` (present only on task spans, so panels keep task spans with `mise_task_name=~".+"` and exclude cache hits with `mise_task_skipped!="true"`, matching the default of `mise run metrics`). A `filter_policies` include-filter was not used: the dimension-presence filter is verified live and does not depend on obscure filter syntax.
- Letting `obs prune` delete Prometheus TSDB files: rejected — Prometheus enforces `--storage.tsdb.retention.size=1GB` itself, and deleting TSDB files under a running Prometheus risks corruption. `obs prune` stays Tempo-only (Tempo only knows time-based retention); the Prometheus volume is kept between `obs down`/`obs up` so trends survive stack restarts, and costs no RAM while the stack is down.
- A separate Grafana dashboard or replacing the text landing page: rejected — the existing dashboard is extended in place and keeps its text panel (Explore waterfall + CLI pointers).

## Consequences

- `mise run obs up` now starts four services (Collector, Tempo, Prometheus, Grafana); the Prometheus volume (`prometheus-data`) persists across `down` (only `clean` semantics of the prod stack do not apply here — `down` keeps volumes).
- Span metrics only exist for spans ingested after the generator is enabled; there is no backfill from old traces. Counters reset when Tempo restarts (generator WAL cleared on startup), so cumulative panels restart from zero on `obs up`.
- Total obs RAM ceiling rises to ~2.3 GiB (Grafana 1 GiB + Tempo 512 MiB + Prometheus 512 MiB + Collector 256 MiB) on a 3.8 GiB host — still on-demand only.
- Prometheus is loopback-only like the other obs services; Grafana queries it over the compose network (`http://prometheus:9090`).

## Amendment: calls panel counts cache hits

The calls panel now counts every run (real + cache hits): with `mise_task_skipped!="true"` on all panels, a cached `lint`/`test`/`check` run never moved any counter, which reads as "broken" to the operator. The p95 and failures panels keep excluding cache hits (a ~0 s cache hit would skew durations, and a hit is not a failure), matching `mise run metrics` for those two.

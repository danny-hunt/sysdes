# sysdes

An interactive system-design playground. Pick a problem (traffic profile + SLOs + budget), build a system on a canvas — load balancers, caches, queues with retry policies, databases, rate limiters — then run a **live simulation** that animates traffic and load on your diagram and grades the design against the problem's SLOs, with an attribution sentence explaining exactly where and why it broke.

## Quick start

```bash
npm install
npm run dev        # open http://localhost:5173
npm run check      # typecheck (app + engine purity) + lint + tests
```

## How it works

- **Pick a problem** from the home screen (or Sandbox for free play). Ten built-ins from a URL shortener up to a multi-region read API. Each problem defines request classes (arrival curves with optional daily cycles, payload sizes, read/write mix), SLOs (latency percentiles, availability — overall or worst rolling minute, staleness, durability copies, duplicate side effects, queue lag, cost budget) and scripted chaos (traffic spikes, node/zone/region kills, cache flushes, network partitions, gray failures, gradual degradation, poison messages).
- **Design** on the canvas: drag components from the palette — services, caches, SQL/NoSQL stores, queues, pub/sub topics, stream processors, third-party APIs, auth, schedulers, WebSocket gateways — wire them with edges, configure everything in the inspector: instance counts, connection pools, autoscaling, SQL sharding + read routing (primary/replicas/nearest), NoSQL quorums, cache sizing with a derived hit ratio (memory vs the hot working set), idempotency keys on consumers, and per-edge timeouts, retry policies, circuit breakers, and traversal probability. Draw labelled **region/zone/boundary boxes** to lay out geography: nodes inside get tagged, edges crossing regions pay the RTT, and each region can host its own traffic source with a share of the load. Sticky notes and a per-node "why this choice?" field capture the narration; a collapsible changes-from-defaults log tracks every setting you've touched.
- **Cost is visible throughout**: an itemized per-node estimate panel while designing, a live breakdown while simulating (autoscaled fleets bill what they actually run, egress and per-request charges accrue with traffic, stored data grows from write traffic), and a per-node table on the scorecard.
- **Run**: the simulation executes in a Web Worker at 1×–1000× speed. Nodes heat-color by utilization, edges thicken with traffic and show each one's share of the fan-out, SLO chips update live, and the metrics drawer charts any node you click. Inject extra chaos mid-run from the transport bar — kill a region, partition an edge, poison a queue, gray-fail a service; scrub the timeline to replay any moment. Re-roll the seed with 🎲 to check a design passes robustly, not luckily.
- **Scorecard**: at the end you get a grade and, for every breached SLO, an attribution like *"redirect latency breached at t=420s: 'Postgres' saturated (utilization 321% with 1 instance); cache 'Redis' hit ratio fell 95% → 12%, multiplying downstream load"* — with a "Show me" button that scrubs to the breach and pins the culprit's charts.
- **Iterate**: every run is kept (last 8 per problem) — compare any two runs side by side with overlaid charts and a design diff, or restore an old design. **Parameter sweeps** vary any numeric params (up to 64 combinations) headlessly and rank the configs that pass all SLOs by cost, with one-click apply of the cheapest.

## Simulation model

Traffic is **fluid**: request rates (RPS) flow along edges each 100 ms tick, so a million RPS costs the same to simulate as ten. Per node, an M/M/c approximation (Sakasegawa) plus explicit backlog integration produces utilization, queue depth, drops, and a latency distribution; end-to-end percentiles come from lognormal moment composition along each request class's path — including cross-region network hops, quorum waits, and memory-pressure slowdowns as stored data outgrows RAM. Retries are **temporal feedback** — timed-out traffic is re-offered after the backoff, never a structural cycle — which is why retry storms, thundering herds, reconnect storms, duplicate side effects from redelivery, and cascading failures emerge rather than being scripted. Determinism: same seed ⇒ identical run.

The engine (`src/engine`) is pure TypeScript with no DOM dependency, enforced by `tsconfig.engine.json`; it runs identically in the worker and in vitest.

## Custom problems

Import a JSON file from the home screen. Shape (see `src/problems/schema.ts` for the full zod schema):

```jsonc
{
  "id": "my-problem",
  "title": "My Problem",
  "narrative": "What's being built and why it's hard.",
  "difficulty": 2,
  "durationS": 600,
  "budgetUsdMo": 10000,
  "initialDataGB": 200,
  "requestClasses": [
    {
      "id": "read", "kind": "read", "payloadKB": 2,
      "arrival": {
        "points": [{ "tS": 0, "rps": 5000 }, { "tS": 300, "rps": 20000 }],
        "jitterPct": 0.05,
        "diurnal": { "amplitude": 0.4, "periodS": 600 }
      }
    }
  ],
  "slos": [
    { "kind": "latency", "classId": "read", "pct": 99, "maxMs": 100, "window": "rolling60s" },
    { "kind": "availability", "minPct": 99.9, "window": "rolling60s" },
    { "kind": "staleness", "classId": "read", "maxS": 2 },
    { "kind": "durability", "minCopies": 2 },
    { "kind": "correctness", "role": "orders", "maxDuplicatePct": 0.5 },
    { "kind": "cost", "maxUsdMo": 10000 }
  ],
  "events": [
    { "atS": 300, "type": "trafficMultiplier", "classId": "read", "factor": 3, "durationS": 120 },
    { "atS": 420, "type": "grayFailure", "target": { "kind": "thirdparty" }, "errorFraction": 0.35, "durationS": 90 },
    { "atS": 480, "type": "killZone", "zone": "eu-a", "durationS": 60 }
  ],
  "hints": ["Optional nudges shown in the problem brief."]
}
```

Designs export/import as JSON too (top bar), so problems and reference solutions can be shared together.

## Testing

- **Engine unit tests** (`tests/engine`): queueing math vs closed forms (M/M/1, Little's law), flow conservation, lognormal composition vs Monte Carlo, retry amplification ± circuit breakers, regions/quorums/sharding/data-growth/failure-event semantics, cost conservation, sweep determinism, and seed determinism.
- **Golden scenarios** (`tests/golden`): every built-in problem ships a reference design that must pass and a naive design that must fail with correct attribution — problem balance is regression-tested.
- **Perf guard** (`tests/perf.test.ts`): 200 nodes × 1,000 ticks, best-of-3 under 900 ms (~0.6 ms/tick — well inside the worker's 8 ms budget).

## Layout

```
src/engine/      pure simulation engine (worker- and test-runnable, no DOM)
src/catalog/     component definitions: params schemas, defaults, cost models
src/problems/    built-in problems + import schema
src/worker/      sim worker + sweep worker + typed message protocols
src/state/       zustand stores (design/undo, sim, sweep, ui, problems)
src/ui/          canvas, palette, inspector, corner panels, sim overlays, scorecard
src/persistence/ localStorage autosave + run history + JSON import/export
tests/           engine units, golden scenarios, run-record tests, perf guard
```

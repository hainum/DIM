# DIM Performance — Findings & History

This document consolidates the results of a performance investigation (mid-2026) into
loadout application and gear-transfer latency. The experiment branches (`perf/*`) and
their instrumentation (`src/app/utils/perf.ts`, the `/__perf` dev-server middleware,
`perf-data/` JSON dumps) have been **deleted** — this document is the surviving record
of what was measured, what was tried, and what remains worth doing.

## Status summary

- **The rate limiter "dead code" finding is fixed on master.** At the time the
  investigation started, `setupRateLimiter()` (in `src/app/bungie-api/rate-limit-config.ts`)
  was never called, so `rateLimitedFetch()` iterated an empty limiter list and fell
  through to raw `fetch` — all per-endpoint pacing was inert. Master now calls
  `setupRateLimiter()` at startup in `src/Index.tsx`, so the per-endpoint queues are live.
- **A global adaptive rate-limit bus was tried and removed.** It reacted to Bungie's
  slow-roll latency (3–9s per socket-plug insert is *normal*) by backing off 2–60s,
  turning 4s plug inserts into 25–44s ones. Per-endpoint minimum gaps alone paced
  requests better. Do not reintroduce a global backoff keyed on response latency.
- **The dominant loadout-apply cost is socket plug insertion** (SocketOverrides +
  ApplyMods phases), not item moves. Most runs had MoveItems ≈ 0–1ms (items already on
  the character); runs with many mods/fragments spent 20–120s in sequential
  `InsertSocketPlug` calls.
- The parallelization experiments (bucket-grouped parallel moves, maxConcurrent=2 per
  endpoint queue, parallel socket overrides across items) showed promise (best runs
  7.8–13.3s vs a 60–120s baseline) but were discarded with the branches; benchmarks are
  recorded below if the work is ever revisited.

## Bottleneck catalog

### 1. Serial action queue

**File:** `src/app/utils/action-queue.ts`

ALL move/loadout operations serialize through a single global promise chain (`_queue`).
Each operation waits for the previous one (including all its API calls) to complete.
Even independent item moves during one loadout apply run sequentially: 10 items ×
1–2 API calls × ~500ms ≈ 10–20s of sequential blocking.

*Potential:* allow parallel operations within one loadout session while still
serializing across separate user actions.

### 2. Sequential item moves during loadout apply

**File:** `src/app/loadout-drawer/loadout-apply.ts` (the `loadoutItemsToMove` loop)

Items move one at a time in a `for` loop (there is an existing
`// TODO: try parallelizing these too?`). Parallelizing must handle equip ordering,
exotic deconfliction, per-endpoint rate limits, and per-item error isolation.

### 3. Char-to-char moves cost 2 API calls

**File:** `src/app/inventory/item-move-service.ts`

Guardian-to-guardian transfers must hop through the vault (move to vault, then vault
to target). No API workaround exists; mitigations are pre-moving to vault in parallel
or better use of the "blind move" optimization.

### 4. Heavy store processing on the main thread

**File:** `src/app/inventory/store/d2-item-factory.ts`

Every `loadStores()` processes the whole profile through `processItems()` (full
`DimItem` construction: sockets, stats, perks) on the main thread, causing jank on
load/refresh. *Potential:* Web Worker (comlink already a dependency), incremental
processing of changed items, caching by profile timestamp.

### 5. Serial socket override application ← dominant cost

**File:** `src/app/loadout-drawer/loadout-apply.ts` (socket overrides + mods phases)

Socket overrides and mods apply one item at a time; within an item each plug is a
sequential AWA `InsertSocketPlug` call (500ms minimum gap, 3–9s typical Bungie
latency). A subclass alone (super + aspects + fragments + abilities) is 5+ sequential
calls; 40–80 plugs give a 20–40s floor before any slow-roll. *Potential:* parallelize
across items (they are independent); the per-endpoint gap still paces the total.

### 6. Rate limiter configuration

**Files:** `src/app/bungie-api/rate-limiter.ts`, `rate-limit-config.ts`

Per-queue minimum gaps: TransferItem 100ms, EquipItems 200ms, InsertSocketPlug 500ms,
InsertPlugFree 100ms, SetItemLockState 100ms, EquipInGameLoadout 2500ms, others 0ms.
Each queue allows one in-flight request; the experiments raised this to 2 concurrent
per endpoint with measurable gains and no observed Bungie throttling. (Wiring fix now
on master; see Status summary.)

### 7. Redux store recompute on every move

**Files:** `src/app/inventory/reducer.ts`, `actions.ts`

Every `itemMoved` action recomputes store state and re-renders mid-loadout.
*Potential:* batch `itemMoved` dispatches during a loadout apply.

### 8. Cross-tab lock on profile load

**File:** `src/app/inventory/d2-stores.ts` (`navigator.locks.request` with `ifAvailable`)

Only one tab loads the profile; other tabs skip and stay stale until a broadcast.
*Potential:* share profile data via BroadcastChannel or let waiting tabs read IDB.

## Iteration history (benchmarks)

Test protocol: apply the same loadout to the same character repeatedly; phase timings
recorded per run by a temporary `PerfMonitor` harness (deleted with the branches).

| Iteration | Key change | Best run | Avg |
|-----------|------------|----------|-----|
| Baseline | Original code (rate limiter dead) | 60–120s | ~90s |
| Step 3 | Per-endpoint queue allows 2 in-flight requests | 8.8s | 30–300s |
| Step 4 | Parallel paid/free request streams | 42s | 104s |
| Step 5 | Pipeline bus integration | 30s | 100s |
| Step 6 (wired) | `setupRateLimiter()` actually called; global bus w/ 10s backoff | 25.7s | 145s |
| Step 6 (soft) | Bus backoff cut to 2s | 7.8s | ~60s |
| Step 6 (esc) | Fixed bus escalation (deep cooldown worked) | 23.6s | ~100s |
| Step 7 | **Removed global bus entirely** (kept per-endpoint queues) | 13.3s | ~35s |
| Step 8 | Parallel socket overrides across items | — | (not benchmarked) |

Representative per-phase data (8 non-trivial runs, 2s-backoff bus config):

| Run | Total | OK | SocketOverrides | ApplyMods | Notes |
|-----|-------|----|-----------------|-----------|-------|
| 1 | 54.8s | ❌ | 31.6s | 1.0s | Bulk equip slow |
| 2 | 68.7s | ✅ | **62.6s** | 3.5s | Socket overrides dominant |
| 3 | 29.5s | ✅ | 24.0s | 3.3s | Fast run |
| 4 | 50.4s | ✅ | 9.2s | 38.6s | Mods slow |
| 6 | 126.2s | ❌ | 9.1s | **117.1s** | Mods extreme |
| 7 | 74.0s | ✅ | 10.2s | 56.9s | Mods slow |
| 8 | **7.8s** | ✅ | 0.0s | 3.8s | No overrides, fast equip |
| 9 | 33.9s | ✅ | 0.0s | 29.9s | No overrides, mods only |

**Key lessons:**

1. Steps 3–5 measured nothing real — the rate limiter wasn't wired in yet, so those
   changes were inert until "step6-wired".
2. Adaptive global backoff is actively harmful under Bungie slow-roll: individual plug
   inserts routinely take 3–9s, which tripped the 3s "slow" threshold on every plug and
   escalated 20–60s cooldowns. Removing the bus (step 7) was the single best change.
3. Per-endpoint minimum gaps are sufficient Bungie-compliance pacing.
4. Socket plug insertion is the real target for future work, via cross-item
   parallelism — not via smarter throttling.

## Remaining opportunities (ranked)

1. **Parallel socket overrides / mods across items** (#5) — items are independent; the
   InsertSocketPlug queue still paces the endpoint.
2. **Batch Redux updates during loadout apply** (#7) — collect `itemMoved` dispatches,
   apply once at the end.
3. **Session-scoped parallelism in the action queue** (#1, #2) — parallel moves within
   one loadout while serializing across user actions.
4. **Web Worker for `processItems()`** (#4).
5. **Cross-tab profile sharing** (#8).

## Appendix: pipeline walkthroughs

### Loading inventory

1. `loadStores()` (`src/app/inventory/d2-stores.ts`) — cross-tab `navigator.locks` gate
2. `loadProfile()` — IndexedDB cache first, then Bungie API; result cached to IDB
3. `getDefinitions()` ensures the manifest
4. `buildStores()` → `processItems()` transforms the raw profile into `DimStore[]`/`DimItem[]`
5. `dispatch(update(...))` → selectors recompute → React re-renders

### Moving a single item

1. `moveItemTo()` (`src/app/inventory/move-item.ts`) → `queueAction()` (global serial queue)
2. `executeMoveItem()` (`item-move-service.ts`): vault→char tries a "blind move" first,
   else `ensureCanMoveToStore()` (may move other items aside); char→char = two moves via
   vault; equipped items are dequipped first via `getSimilarItem()`
3. Each transfer/equip is a Bungie API call; `updateItemModel()` dispatches `itemMoved`

### Applying a loadout

1. `applyLoadout()` → `queueAction()` → `doApplyLoadout()` (`src/app/loadout-drawer/loadout-apply.ts`)
2. Backup for undo → resolve loadout items → **dequip** on other characters (parallel per
   character) → **move items** (sequential loop) → **bulk equip** (single `equipItems()` call)
   → **socket overrides** (sequential per item) → **apply mods** (`fitMostMods()`) →
   **clear space** → optional in-game loadout
3. `updateCharacters()` refreshes stats at the end

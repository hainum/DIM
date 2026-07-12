# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project

DIM (Destiny Item Manager) is a client-side React web app that manages Destiny 2 / Destiny 1 inventory: moving items between characters and the vault, applying loadouts, and managing mods/perks. It talks to the Bungie.net API for game data/actions and to the DIM API for user data (loadouts, tags, settings). There is no DIM-owned game backend — all state derives from the Bungie profile response plus the cached manifest.

**Stack:** React 19, Redux 5 (`redux-thunk` + `typesafe-actions` + `reselect`), TypeScript (strict), Rspack (webpack-compatible bundler), SCSS CSS modules, Jest. Package manager is **pnpm** (via corepack).

## Commands

```sh
corepack enable        # one-time: activates the pinned pnpm version
pnpm install           # installs deps AND inits git submodules (destiny-icons)
pnpm start             # hot-reload dev server at https://localhost:8080 (self-signed cert)

pnpm typecheck         # tsc --noEmit — the bundle does NOT fail on type errors, run this separately
pnpm test              # full Jest suite
pnpm jest <path>       # run a single test file, e.g. pnpm jest src/app/search/query-parser.test.ts
pnpm jest -t "name"    # run tests matching a name
pnpm test -- -u        # update snapshots (required after changing search terms / config)

pnpm lint              # eslint + prettier + stylelint (all checks)
pnpm fix               # auto-fix eslint + prettier + stylelint + sort locale json — run before committing
pnpm build:beta        # production-mode bundle; use to confirm the code fully builds
```

Running the dev server requires your own Bungie API key + OAuth app — see [docs/CONTRIBUTING.md](docs/CONTRIBUTING.md). Credentials are entered in the browser (developer settings), not committed.

## Architecture

### State
Redux is split into per-feature reducer slices combined in [src/app/store/reducers.ts](src/app/store/reducers.ts) (`inventory`, `loadouts`, `manifest`, `accounts`, `dimApi`, `vendors`, `wishLists`, etc.). `RootState` and the `ThunkResult<R>` alias live in [src/app/store/types.ts](src/app/store/types.ts). Async work is thunks; components read state through **reselect** selectors (each feature has its own `selectors.ts`) rather than reaching into state shape directly.

The DIM API reducer runs last and receives the current account (see reducers.ts) — it persists loadouts/tags/settings to the DIM sync service.

### Feature areas (`src/app/<area>/`)
Code is organized by feature, not by type. Major ones: `inventory` (the store/item model and move engine), `loadout` + `loadout-drawer` (loadout definition and application), `loadout-builder` (armor optimizer), `bungie-api` (all network calls), `manifest` (game definition DB), `search` (the query language), `dim-api` (user-data sync). Each area typically holds its React components (`.tsx`), reducer, actions, selectors, and helpers together.

### The item/store model
The Bungie profile response is transformed into DIM's own model once per load:
- [inventory/d2-stores.ts](src/app/inventory/d2-stores.ts) `loadStores()` fetches the profile (IndexedDB cache → Bungie API), ensures the manifest, then builds stores.
- `store/d2-store-factory.ts` `buildStores()` → `DimStore[]`; `store/d2-item-factory.ts` `processItems()` → `DimItem[]` with computed sockets/stats/perks. Core types: `DimItem`/`DimSocket` in [inventory/item-types.ts](src/app/inventory/item-types.ts), `DimStore` in [inventory/store-types.ts](src/app/inventory/store-types.ts).
- [inventory/item-move-service.ts](src/app/inventory/item-move-service.ts) `executeMoveItem()` is the move engine (move-aside, exotic deconfliction, vault routing, dequip). User-facing move actions live in `inventory/move-item.ts`.

### Loadouts
[loadout-drawer/loadout-apply.ts](src/app/loadout-drawer/loadout-apply.ts) is the heart: `applyLoadout()` queues via `queueAction`, then `doApplyLoadout()` runs the pipeline (dequip → move items → bulk equip → socket overrides → apply mods → clear space → in-game loadout). Mod assignment is the `fitMostMods()` algorithm in `loadout/mod-assignment-utils.ts`.

### Serialization: the action queue
[utils/action-queue.ts](src/app/utils/action-queue.ts) `queueAction()` funnels **all** moves and loadout applies through one global serial promise chain, so game-mutating operations never overlap. Anything that mutates inventory should respect this.

### Bungie API + rate limiting
[bungie-api/destiny2-api.ts](src/app/bungie-api/destiny2-api.ts) holds the D2 calls (D1 in `destiny1-api.ts`). [bungie-api/rate-limiter.ts](src/app/bungie-api/rate-limiter.ts) enforces per-endpoint minimum gaps to stay Bungie-compliant; `http-client.ts` adds auth headers; `oauth*.ts` handle the token flow.

### Manifest
The Destiny manifest (all item/perk/stat definitions) is downloaded and cached by `manifest/manifest-service-json.ts` and read via `d2ManifestSelector` / `manifestSelector`. Definitions are keyed by hash; almost everything about an item resolves through the manifest.

### Search
A custom query language powers the whole app (item filtering, loadout queries). Grammar is parsed in [search/query-parser.ts](src/app/search/query-parser.ts); filters are declared as data in `search/items/`, `search/loadouts/`, and `search-config.ts`. Adding/renaming a search term changes snapshots — run `pnpm test -- -u`.

### Web worker
The loadout-builder armor optimizer runs off the main thread via **comlink**: `loadout-builder/process/process-wrapper.ts` ↔ `loadout-builder/process-worker/ProcessWorker.ts`. That worker code is deliberately micro-optimized (some lint rules are relaxed for it).

### Feature flags & build-time globals
Feature flags come from [config/feature-flags.ts](config/feature-flags.ts) and are read via the injected `$featureFlags` global. Other injected globals include `$DIM_FLAVOR`, `$DIM_VERSION`, `$DIM_WEB_API_KEY`, etc. (declared in [src/global.d.ts](src/global.d.ts)); do not treat them as undefined.

## Conventions

These are enforced by eslint ([eslint.config.js](eslint.config.js)) — match them or the build/lint will fail:

- **File naming:** plain logic files are `kebab-case.ts` with **no default export**; React component files are `PascalCase.tsx` (one component per file, default-exported, filename = component name).
- **Functions:** prefer `function foo()` declarations over `const foo = () =>`.
- **Enums:** only `const enum` is allowed (no plain `enum`).
- **Styling:** every style lives in a co-located CSS module `Name.m.scss`, imported as `styles` and referenced as `styles.className`. No inline styles, no string classNames. Combine/conditionalize classes with `clsx`.
- **Imports:** use path aliases (`app/*`, `data/*`, `images/*`, `testing/*`) not deep relative paths. Import `t` from `app/i18next-t`, never from `i18next`. Several `es-toolkit` functions are banned in favor of `app/utils/collections` helpers or native equivalents (e.g. `compact`+`map` → `filterMap`, `uniq` → `[...new Set()]`, `cloneDeep` → `structuredClone`, `groupBy` → `Object.groupBy`) — the lint error names the replacement.
- **No `console`/`alert`/`debugger`** in committed code.
- Test modules cannot be imported from app code (`testing/*` is blocked outside tests).

### Localization
Never hand-edit `src/locale/en.json`. Add English strings to [config/i18n.json](config/i18n.json), reference them with `t('KEY')`, then run `pnpm i18n` and commit the regenerated `en.json`. Keys built dynamically must be listed in a `// t('Some.Key')` comment so the scanner keeps them.

### MCP bridge (AI agents)
A dev-only MCP server (`mcp-server/`) lets AI agents drive a live DIM session; the DIM-side WebSocket client is `src/app/mcp/`, gated behind `$featureFlags.mcpBridge` (dev builds only) and modeled on `src/app/stream-deck/`. Setup, tools, and security model are in [docs/MCP.md](docs/MCP.md).

## Performance notes

Historical performance analysis of loadout apply / item moves (bottleneck catalog, benchmark history, remaining opportunities) lives in [docs/PERFORMANCE.md](docs/PERFORMANCE.md).

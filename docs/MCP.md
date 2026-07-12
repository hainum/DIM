# DIM MCP Server (AI agent bridge)

This repo ships a local **MCP (Model Context Protocol) server** that lets AI agents
(Claude Code, and any other MCP client) operate a live DIM session — search items,
move/equip gear, apply loadouts, and analyze/fix loadout problems — by talking to the
DIM tab running in your browser.

It is a **development tool**. The bridge only exists in dev builds
(`$featureFlags.mcpBridge` is `env.dev`), so release/beta bundles tree-shake it out
entirely, along with its Content-Security-Policy allowance.

## How it works

There is no DIM backend, so the server can't touch your inventory on its own — it
drives the DIM web app, which already holds your authenticated Bungie session.

```
Claude Code ──stdio(MCP)──▶ mcp-server (node) ──WebSocket ws://127.0.0.1:9130──▶ DIM tab
                                    │  (server also HOSTS the WebSocket)              │
                                    └──────────────── reply ◀────────────────────────┘
```

- The MCP server (`mcp-server/`) is a Node process that Claude Code spawns over stdio.
  It also **hosts** a WebSocket server on `127.0.0.1:9130`.
- The DIM app (`src/app/mcp/`) connects **out** to that socket as a client whenever it
  is running a dev build — exactly the pattern DIM's Stream Deck integration uses for
  the Elgato plugin on port 9120.
- Each MCP tool call is forwarded to DIM as a JSON request; DIM executes it against its
  Redux store (reusing the real move engine, loadout-apply pipeline, search, and loadout
  analyzer) and replies over the same socket.

This mirrors `src/app/stream-deck/` — see that module for the connection template.

## One-time setup

```sh
cd mcp-server
pnpm install     # installs the server's own deps (separate from DIM's)
pnpm build       # compiles TypeScript to mcp-server/dist/
```

The compiled output (`mcp-server/dist/`) and `mcp-server/node_modules/` are gitignored;
rebuild after changing anything under `mcp-server/src/`.

## Using it with Claude Code

The repo root contains a project-scoped [.mcp.json](../.mcp.json) that registers the
server:

```json
{ "mcpServers": { "dim": { "command": "node", "args": ["mcp-server/dist/index.js"] } } }
```

1. Build the server (above).
2. Start DIM in dev mode: `pnpm start`, open <https://localhost:8080>, and log in so the
   inventory loads.
3. Open Claude Code in this repo. Approve the `dim` MCP server when prompted (project
   MCP servers require your approval). Verify with `/mcp` or `claude mcp list`.
4. When DIM connects to the bridge you'll see an "AI agent bridge connected" toast in the
   DIM tab. The agent can now call the tools below.

If DIM is not open/logged in, tools return a friendly "DIM is not connected…" error
instead of hanging. The DIM tab retries the connection every 2.5s, so starting the
server after the tab (or restarting either) reconnects automatically.

## Tools

Reads reflect the **last profile load** — call `refresh_inventory` before decision-heavy
reads if the game state may have changed.

| Tool | What it does |
|------|--------------|
| `get_connection_status` | Whether DIM is connected (the only tool that works while disconnected). |
| `search_items` | Run a DIM search query (`is:exotic is:weapon`, …); returns matching items. |
| `list_search_filters` | List the available search filter keywords and descriptions. |
| `get_characters` | Characters + the vault, with power levels and currencies. |
| `get_item_details` | Full detail for one item (stats, perks, energy, tags). |
| `move_item` | Move/equip an item to a character or the vault. |
| `pull_from_postmaster` | Pull everything pullable from a character's postmaster. |
| `equip_max_power` | Equip the highest-power gear on a character. |
| `list_loadouts` | List saved loadouts as compact summaries (optionally filtered by class). |
| `get_loadout` | Fetch one loadout's full round-trippable JSON (to inspect or edit). |
| `apply_loadout` | Apply a saved loadout to a character. |
| `analyze_loadout` | Report loadout problems (missing items, invalid mods, better stats available, …). |
| `save_loadout` | Create/update a loadout — **writes real user data via DIM Sync.** |
| `set_item_info` | Set an item's tag, notes, and/or lock state. |
| `refresh_inventory` | Reload the profile from Bungie. |
| `farming_mode` | Start/stop farming mode on a character. |
| `apply_in_game_loadout` | Equip one of the in-game (Bungie) loadout slots. |
| `equip_random_loadout` | Equip a random loadout (fun; optionally weapons only). |

The intended "fix a broken loadout" workflow: `list_loadouts` to find it → `get_loadout`
for its full JSON → `analyze_loadout` to read the findings → edit the loadout JSON →
`save_loadout` → `analyze_loadout` again to confirm the findings cleared.

Item ids are the instance ids returned by `search_items`; for stackable/uninstanced
items (consumables, mods) pass the definition hash as a string. Class codes: `0` Titan,
`1` Hunter, `2` Warlock, `3` Any.

## Security model

- The WebSocket server binds **127.0.0.1 only** — not reachable off the machine.
- It accepts connections only from the DIM dev origin (`https://localhost:8080` /
  `https://127.0.0.1:8080`), checked against the browser-supplied `Origin` header on the
  upgrade request, which blocks arbitrary web pages from driving the bridge.
- The bridge exists only in dev builds; production bundles omit both the code and the CSP
  allowance.
- **Residual risk:** any other local process could open a socket to `127.0.0.1:9130` and,
  if it forged the Origin header (non-browser clients can), issue commands. This is a
  developer-machine tool, so that is accepted; a future hardening step is a shared secret
  in the connection URL (as the Stream Deck integration does with its token).
- `save_loadout` and the move/tag tools change real data — agents should confirm
  destructive or write actions with you first.

## Troubleshooting

- **"DIM is not connected"** — start `pnpm start`, open <https://localhost:8080>, and log
  in; the bridge connects automatically once the profile is loaded.
- **"Port 9130 is already in use"** — another MCP server instance (another Claude Code
  session) is already running it. Each session spawns its own; run one at a time.
- **Tool changes don't take effect** — rebuild: `cd mcp-server && pnpm build`.
- **Nothing on stdout** — that's correct; the server logs only to stderr because stdout
  is the MCP JSON-RPC channel.

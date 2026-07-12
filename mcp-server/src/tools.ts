import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import type { DimBridge } from './bridge.js';
import type { McpBridgeAction, McpBridgeActions } from './protocol.js';

/** Wraps a bridge call so tool handlers get consistent success/error shapes. */
async function callBridge<A extends McpBridgeAction>(
  bridge: DimBridge,
  action: A,
  payload: McpBridgeActions[A]['payload'],
  timeoutMs: number,
): Promise<CallToolResult> {
  try {
    const result = await bridge.sendRequest(action, payload, timeoutMs);
    return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { isError: true, content: [{ type: 'text', text: message }] };
  }
}

const READ_NOTE =
  'Reads reflect the state of the last profile load in the DIM browser tab — call refresh_inventory first if you need up-to-the-second data before a decision-heavy read.';

const ITEM_ID_NOTE =
  "itemId is the Bungie item instance id from search/list results (or the item definition hash, as a string, for uninstanced/stackable items like consumables and shaders).";

const PROGRESS_NOTE =
  'This operation drives real moves in the DIM browser tab; progress is visible there while it runs.';

const CLASS_TYPE_NOTE = 'classType codes: 0 = Titan, 1 = Hunter, 2 = Warlock, 3 = Any/unknown.';

const itemTagSchema = z.enum(['favorite', 'keep', 'junk', 'infuse', 'archive']);

// McpLoadout is intentionally round-trippable with unknown extra fields, so the
// input schema is a permissive passthrough object rather than an exact mirror.
const mcpLoadoutSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    classType: z.number().int(),
    notes: z.string().optional(),
    items: z
      .array(
        z
          .object({
            id: z.string().optional(),
            hash: z.number(),
            amount: z.number().optional(),
            equip: z.boolean().optional(),
            socketOverrides: z.record(z.string(), z.number()).optional(),
            craftedDate: z.number().optional(),
          })
          .passthrough(),
      )
      .describe('Loadout item entries. Required.'),
    parameters: z.record(z.string(), z.unknown()).optional(),
  })
  .passthrough();

export function registerTools(server: McpServer, bridge: DimBridge): void {
  server.registerTool(
    'get_connection_status',
    {
      title: 'Get DIM connection status',
      description:
        'Check whether the MCP server has a live WebSocket connection to a DIM browser tab, and (if connected) DIM profile status: stores loaded, character count, and profile age. This is the only tool that succeeds without an active DIM connection — use it first to diagnose "DIM is not connected" errors from other tools.',
      inputSchema: {},
    },
    async () => {
      const status = bridge.connectionStatus();
      if (!status.connected) {
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(
                {
                  connected: false,
                  listenError: status.listenError,
                  hint: 'Open https://localhost:8080 in your browser (a dev build of DIM with the MCP bridge enabled) and make sure you are logged in. Then retry.',
                },
                null,
                2,
              ),
            },
          ],
        };
      }
      return callBridge(bridge, 'status', {}, 10000);
    },
  );

  server.registerTool(
    'search_items',
    {
      title: 'Search items',
      description: `Search DIM inventory using DIM's search query language (the same syntax as the in-app search bar, e.g. "is:weapon is:exotic power:>1800"). Returns matching items across all characters and the vault. ${READ_NOTE} Use list_search_filters to discover available search keywords.`,
      inputSchema: {
        query: z.string().describe('DIM search query string.'),
        limit: z.number().int().min(1).max(200).optional().describe('Max items to return (default server-side).'),
      },
    },
    async (args) => callBridge(bridge, 'searchItems', args, 10000),
  );

  server.registerTool(
    'list_search_filters',
    {
      title: 'List search filters',
      description:
        "List the search keywords/filters DIM's search query language supports, with descriptions. Use this to build valid queries for search_items.",
      inputSchema: {},
    },
    async () => callBridge(bridge, 'listSearchFilters', {}, 10000),
  );

  server.registerTool(
    'get_characters',
    {
      title: 'Get characters',
      description: `List the account's characters (and the vault) with class, power level, and last-played info, plus account currencies. ${READ_NOTE} ${CLASS_TYPE_NOTE}`,
      inputSchema: {},
    },
    async () => callBridge(bridge, 'getCharacters', {}, 10000),
  );

  server.registerTool(
    'get_item_details',
    {
      title: 'Get item details',
      description: `Get full details (stats, perks, sockets, energy, notes) for a single item. ${ITEM_ID_NOTE} ${READ_NOTE}`,
      inputSchema: {
        itemId: z.string().describe(ITEM_ID_NOTE),
      },
    },
    async (args) => callBridge(bridge, 'getItemDetails', args, 10000),
  );

  server.registerTool(
    'move_item',
    {
      title: 'Move item',
      description: `Move an item between a character and the vault (or another character), optionally equipping it. ${ITEM_ID_NOTE} ${PROGRESS_NOTE}`,
      inputSchema: {
        itemId: z.string().describe(ITEM_ID_NOTE),
        targetStoreId: z.string().describe("Destination store id, or 'vault'."),
        equip: z.boolean().optional().describe('Equip the item on the target character after moving.'),
        amount: z.number().int().optional().describe('Stack amount to move, for stackable items.'),
      },
    },
    async (args) => callBridge(bridge, 'moveItem', args, 120000),
  );

  server.registerTool(
    'pull_from_postmaster',
    {
      title: 'Pull from postmaster',
      description: `Pull all pullable items out of a character's postmaster into their inventory/vault. ${PROGRESS_NOTE}`,
      inputSchema: {
        storeId: z.string().describe('Character store id to pull the postmaster for.'),
      },
    },
    async (args) => callBridge(bridge, 'pullFromPostmaster', args, 120000),
  );

  server.registerTool(
    'equip_max_power',
    {
      title: 'Equip max power loadout',
      description: `Equip the highest-power item in each gear slot on a character (DIM's "Maximize Power" action). ${PROGRESS_NOTE} This can take a while as it may move many items; the timeout is generous.`,
      inputSchema: {
        storeId: z.string().describe('Character store id to maximize power on.'),
      },
    },
    async (args) => callBridge(bridge, 'equipMaxPower', args, 300000),
  );

  server.registerTool(
    'list_loadouts',
    {
      title: 'List loadouts',
      description: `List saved DIM loadouts as compact summaries (id, name, class, notes, item/mod counts) — mods, parameters, and item detail are omitted to keep large lists small. Use get_loadout to fetch one loadout's full round-trippable JSON (needed to edit and re-save it). ${READ_NOTE} ${CLASS_TYPE_NOTE}`,
      inputSchema: {
        classType: z
          .number()
          .int()
          .min(0)
          .max(3)
          .optional()
          .describe(`Filter to this class only. ${CLASS_TYPE_NOTE}`),
      },
    },
    async (args) => callBridge(bridge, 'listLoadouts', args, 10000),
  );

  server.registerTool(
    'get_loadout',
    {
      title: 'Get loadout',
      description: `Get one saved DIM loadout's full round-trippable JSON (items, mods, parameters, socket overrides) by id. Use this to inspect the full build, or to edit it and pass the result to save_loadout. Find the id with list_loadouts. ${READ_NOTE}`,
      inputSchema: {
        loadoutId: z.string().describe('Loadout id, from list_loadouts.'),
      },
    },
    async (args) => callBridge(bridge, 'getLoadout', args, 10000),
  );

  server.registerTool(
    'apply_loadout',
    {
      title: 'Apply loadout',
      description: `Apply a saved loadout to a character: moves/equips items, applies mods and socket overrides, and (if configured) the in-game loadout slot. ${PROGRESS_NOTE} This is a real inventory-mutating action.`,
      inputSchema: {
        loadoutId: z.string().describe('Loadout id, from list_loadouts.'),
        storeId: z.string().describe('Character store id to apply the loadout to.'),
      },
    },
    async (args) => callBridge(bridge, 'applyLoadout', args, 300000),
  );

  server.registerTool(
    'analyze_loadout',
    {
      title: 'Analyze loadout',
      description: `Check a saved loadout for problems (missing items, invalid mods, etc.) on a given character, and whether the Loadout Optimizer can find strictly better stats for it. ${READ_NOTE}`,
      inputSchema: {
        loadoutId: z.string().describe('Loadout id, from list_loadouts.'),
        storeId: z.string().describe('Character store id to analyze the loadout against.'),
      },
    },
    async (args) => callBridge(bridge, 'analyzeLoadout', args, 60000),
  );

  server.registerTool(
    'save_loadout',
    {
      title: 'Save loadout',
      description:
        'Create or update a saved DIM loadout. THIS WRITES REAL USER DATA to the account via DIM Sync — confirm the intended changes with the user before calling this, especially when editing an existing loadout id (which will overwrite it). The loadout object round-trips: pass back an object shaped like one returned from list_loadouts (id, name, classType, items[] are required; unknown extra fields such as parameters should be preserved).',
      inputSchema: {
        loadout: mcpLoadoutSchema,
      },
    },
    async (args) => callBridge(bridge, 'saveLoadout', args as McpBridgeActions['saveLoadout']['payload'], 120000),
  );

  server.registerTool(
    'set_item_info',
    {
      title: 'Set item info',
      description: `Set an item's tag, notes, and/or lock state. Pass null for tag or notes to clear them; omit a field to leave it unchanged. ${ITEM_ID_NOTE} This writes user data (tag/notes) via DIM Sync.`,
      inputSchema: {
        itemId: z.string().describe(ITEM_ID_NOTE),
        tag: itemTagSchema
          .nullable()
          .optional()
          .describe('One of favorite/keep/junk/infuse/archive, or null to clear the tag.'),
        notes: z.string().nullable().optional().describe('Free-text note, or null to clear it.'),
        locked: z.boolean().optional().describe('Set the item lock state.'),
      },
    },
    async (args) => callBridge(bridge, 'setItemInfo', args, 120000),
  );

  server.registerTool(
    'refresh_inventory',
    {
      title: 'Refresh inventory',
      description:
        'Force DIM to re-fetch the current profile from Bungie.net. Call this before decision-heavy reads (moves, loadout applies, analysis) when the cached profile might be stale, e.g. after in-game activity.',
      inputSchema: {},
    },
    async () => callBridge(bridge, 'refreshInventory', {}, 60000),
  );

  server.registerTool(
    'farming_mode',
    {
      title: 'Start/stop farming mode',
      description: `Start DIM's farming mode for a character (auto-moves engrams/materials to make room while playing), or stop it by omitting storeId. ${PROGRESS_NOTE}`,
      inputSchema: {
        storeId: z
          .string()
          .optional()
          .describe('Character store id to farm for. Omit to stop farming mode.'),
      },
    },
    async (args) => callBridge(bridge, 'farmingMode', args, 120000),
  );

  server.registerTool(
    'apply_in_game_loadout',
    {
      title: 'Apply in-game loadout slot',
      description: `Apply one of a character's in-game (Bungie-native) loadout slots. ${PROGRESS_NOTE}`,
      inputSchema: {
        characterId: z.string().describe('Character store id.'),
        index: z.number().int().describe('In-game loadout slot index.'),
      },
    },
    async (args) => callBridge(bridge, 'applyInGameLoadout', args, 300000),
  );

  server.registerTool(
    'equip_random_loadout',
    {
      title: 'Equip random loadout',
      description: `Equip a randomized set of gear on a character (DIM's "Randomize" action), optionally restricted to weapons only. ${PROGRESS_NOTE}`,
      inputSchema: {
        storeId: z.string().describe('Character store id to randomize.'),
        weaponsOnly: z.boolean().optional().describe('Only randomize equipped weapons, leaving armor as-is.'),
      },
    },
    async (args) => callBridge(bridge, 'equipRandomLoadout', args, 300000),
  );
}

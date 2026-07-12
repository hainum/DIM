/**
 * DIM MCP bridge wire protocol — DIM-side copy.
 *
 * KEEP IN SYNC with mcp-server/src/protocol.ts (the MCP-server-side twin). The two
 * files are hand-mirrored because the MCP server and the DIM app are separate
 * TypeScript projects; any change here must be made there too.
 *
 * Transport: the MCP server hosts a WebSocket server on 127.0.0.1:9130 and
 * DIM (browser) connects to it as a client. All requests flow MCP server ->
 * DIM as `McpBridgeRequest`; DIM replies with exactly one `McpBridgeResponse`
 * carrying the same `id`. DIM never initiates messages.
 */

export const MCP_BRIDGE_PORT = 9130;

/** Origins allowed to connect (browsers always send Origin on WS upgrade). */
export const ALLOWED_ORIGINS = ['https://localhost:8080', 'https://127.0.0.1:8080'];

export type McpItemTag = 'favorite' | 'keep' | 'junk' | 'infuse' | 'archive';

/** Compact item representation used in search results and lists. */
export interface McpItemBrief {
  /** Bungie item instance id; '0' for uninstanced (stackable) items. */
  id: string;
  /** Item definition hash — identifies uninstanced items. */
  hash: number;
  name: string;
  /** e.g. 'Hand Cannon', 'Helmet' */
  type: string;
  /** e.g. 'Exotic', 'Legendary' */
  tier: string;
  power: number | undefined;
  /** Damage/resist element name, if any. */
  element: string | undefined;
  /** DestinyClass: 0 Titan, 1 Hunter, 2 Warlock, 3 Any */
  classType: number;
  /** Store id, or 'vault'. */
  owner: string;
  equipped: boolean;
  locked: boolean;
  tag: McpItemTag | undefined;
  amount: number;
}

/** Full item detail. */
export interface McpItemDetails extends McpItemBrief {
  description: string;
  isExotic: boolean;
  masterwork: boolean;
  crafted: boolean;
  notes: string | undefined;
  /** Armor energy capacity, if applicable. */
  energy: number | undefined;
  stats: { name: string; value: number; base: number }[] | undefined;
  /** Display names of currently plugged perks/mods, in socket order. */
  perks: string[];
}

export interface McpCharacter {
  /** Store id ('vault' for the vault). */
  id: string;
  /** e.g. 'Exo Male Hunter' or 'Vault' */
  name: string;
  isVault: boolean;
  classType: number;
  className: string;
  /** Bungie-reported power level. */
  light: number;
  maxGearPower: number | undefined;
  maxEquippableGearPower: number | undefined;
  dropPower: number | undefined;
  /** ISO 8601. */
  lastPlayed: string;
  /** True for the most recently played character. */
  current: boolean;
  itemCount: number;
}

/**
 * Round-trippable DIM loadout JSON. `listLoadouts` returns objects of this
 * shape; `saveLoadout` accepts one back (edited) and persists it via DIM Sync.
 * Unknown extra fields must be preserved on round-trip.
 */
export interface McpLoadout {
  id: string;
  name: string;
  classType: number;
  notes?: string;
  items: {
    /** Item instance id ('0' or missing for uninstanced items). */
    id?: string;
    hash: number;
    amount?: number;
    equip?: boolean;
    socketOverrides?: { [socketIndex: number]: number };
    craftedDate?: number;
    [key: string]: unknown;
  }[];
  /** LoadoutParameters (mods, exoticArmorHash, query, etc.) — passthrough. */
  parameters?: { [key: string]: unknown };
  [key: string]: unknown;
}

/**
 * Compact loadout summary for `listLoadouts` — omits mods/parameters/items so a
 * list of many loadouts stays small. Fetch the full round-trippable loadout
 * (needed to edit and re-save) with `getLoadout`.
 */
export interface McpLoadoutSummary {
  id: string;
  name: string;
  classType: number;
  notes: string | undefined;
  /** Total items in the loadout. */
  itemCount: number;
  /** How many of those items are equipped. */
  equippedCount: number;
  /** Number of loadout mods configured in the parameters. */
  modCount: number;
}

export interface McpLoadoutFinding {
  /** Stable machine name, e.g. 'MissingItems', 'InvalidMods'. */
  finding: string;
  /** Localized display name. */
  name: string;
  /** Localized description of the problem. */
  description: string;
}

export interface McpAnalysisResult {
  loadoutId: string;
  loadoutName: string;
  findings: McpLoadoutFinding[];
  /** True if the Loadout Optimizer found a strictly better stat distribution. */
  betterStatsAvailable: boolean;
}

export interface McpStatusResult {
  storesLoaded: boolean;
  destinyVersion: number | undefined;
  characterCount: number;
  currentCharacterId: string | undefined;
  /** Seconds since the profile was last fetched from Bungie, if known. */
  profileAgeSeconds: number | undefined;
}

/**
 * The full action map: action name -> { payload, result }.
 * Adding an action here (and in the DIM twin) is the only change needed to
 * extend the protocol.
 */
export interface McpBridgeActions {
  status: {
    payload: Record<string, never>;
    result: McpStatusResult;
  };
  searchItems: {
    payload: { query: string; limit?: number };
    result: { valid: boolean; total: number; items: McpItemBrief[] };
  };
  listSearchFilters: {
    payload: Record<string, never>;
    result: { filters: { keywords: string[]; description: string }[] };
  };
  getCharacters: {
    payload: Record<string, never>;
    result: {
      characters: McpCharacter[];
      currencies: { name: string; quantity: number }[];
    };
  };
  getItemDetails: {
    /** itemId: instance id, or a definition hash as string for uninstanced items. */
    payload: { itemId: string };
    result: McpItemDetails;
  };
  moveItem: {
    payload: { itemId: string; targetStoreId: string; equip?: boolean; amount?: number };
    /** Post-move state of the item — check owner/equipped to confirm the move. */
    result: { item: McpItemBrief };
  };
  pullFromPostmaster: {
    payload: { storeId: string };
    result: { pullable: number; completed: boolean };
  };
  equipMaxPower: {
    payload: { storeId: string };
    result: { completed: boolean };
  };
  listLoadouts: {
    payload: { classType?: number };
    result: { loadouts: McpLoadoutSummary[] };
  };
  getLoadout: {
    payload: { loadoutId: string };
    result: { loadout: McpLoadout };
  };
  applyLoadout: {
    payload: { loadoutId: string; storeId: string };
    result: { completed: boolean };
  };
  analyzeLoadout: {
    payload: { loadoutId: string; storeId: string };
    result: McpAnalysisResult;
  };
  saveLoadout: {
    payload: { loadout: McpLoadout };
    result: { saved: boolean; loadoutId: string };
  };
  setItemInfo: {
    payload: {
      itemId: string;
      /** null clears the tag. */
      tag?: McpItemTag | null;
      /** null clears the note. */
      notes?: string | null;
      locked?: boolean;
    };
    result: { item: McpItemBrief };
  };
  refreshInventory: {
    payload: Record<string, never>;
    result: { characterCount: number };
  };
  farmingMode: {
    /** Omit storeId to stop farming. */
    payload: { storeId?: string };
    result: { farming: boolean };
  };
  applyInGameLoadout: {
    payload: { characterId: string; index: number };
    result: { completed: boolean };
  };
  equipRandomLoadout: {
    payload: { storeId: string; weaponsOnly?: boolean };
    result: { completed: boolean };
  };
}

export type McpBridgeAction = keyof McpBridgeActions;

/** MCP server -> DIM. */
export interface McpBridgeRequest<A extends McpBridgeAction = McpBridgeAction> {
  id: string;
  action: A;
  payload: McpBridgeActions[A]['payload'];
}

/** DIM -> MCP server. Exactly one per request, matched by id. */
export interface McpBridgeResponse {
  id: string;
  result?: unknown;
  error?: string;
}

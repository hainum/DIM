import { currentAccountSelector } from 'app/accounts/selectors';
import { startFarming, stopFarming } from 'app/farming/actions';
import { setNote, setTag } from 'app/inventory/actions';
import { loadStores } from 'app/inventory/d2-stores';
import { TagCommand } from 'app/inventory/dim-item-info';
import { setItemLockState } from 'app/inventory/item-move-service';
import { moveItemTo } from 'app/inventory/move-item';
import {
  allItemsSelector,
  currentStoreSelector,
  profileMintedSelector,
  storesLoadedSelector,
  storesSelector,
} from 'app/inventory/selectors';
import { getStore } from 'app/inventory/stores-helpers';
import { analyzeLoadout } from 'app/loadout-analyzer/analysis';
import { autoOptimizationContextSelector } from 'app/loadout-analyzer/hooks';
import { runProcess } from 'app/loadout-builder/process/process-wrapper';
import { maxLightLoadout, randomLoadout } from 'app/loadout-drawer/auto-loadouts';
import { applyLoadout } from 'app/loadout-drawer/loadout-apply';
import { pullablePostmasterItems, pullFromPostmaster } from 'app/loadout-drawer/postmaster';
import { updateLoadout } from 'app/loadout/actions';
import { applyInGameLoadout } from 'app/loadout/ingame/ingame-loadout-apply';
import { inGameLoadoutsForCharacterSelector } from 'app/loadout/ingame/selectors';
import { Loadout, LoadoutItem } from 'app/loadout/loadout-types';
import { loadoutsSelector } from 'app/loadout/loadouts-selector';
import { filterDescriptionText } from 'app/search/filter-description';
import {
  filterFactorySelector,
  searchConfigSelector,
  validateQuerySelector,
} from 'app/search/items/item-search-filter';
import { RootState, ThunkResult } from 'app/store/types';
import { errorMessage } from 'app/utils/errors';
import { isClassCompatible } from 'app/utils/item-utils';
import { McpBridgeAction, McpBridgeActions, McpBridgeRequest, McpLoadout } from './interfaces';
import {
  serializeFindings,
  serializeItemBrief,
  serializeItemDetails,
  serializeLoadout,
  serializeLoadoutSummary,
  serializeStore,
} from './serializers';

/**
 * Find an item by an id: either a real instance id, or a definition hash as a
 * string for uninstanced (stackable) items. Uninstanced items all share the
 * instance id '0', so '0' is not a usable handle — those must be addressed by
 * hash, and matching by id is skipped for '0' to avoid returning an arbitrary
 * uninstanced item of a different hash.
 */
function findItem(state: RootState, itemId: string) {
  const allItems = allItemsSelector(state);
  if (itemId !== '0') {
    const byId = allItems.find((i) => i.id === itemId);
    if (byId) {
      return byId;
    }
  }
  const hash = Number(itemId);
  return Number.isNaN(hash) ? undefined : allItems.find((i) => i.hash === hash);
}

function requireItem(state: RootState, itemId: string) {
  const item = findItem(state, itemId);
  if (!item) {
    throw new Error(`No item with id ${itemId}`);
  }
  return item;
}

function requireStore(state: RootState, storeId: string) {
  const store = getStore(storesSelector(state), storeId);
  if (!store) {
    throw new Error(`No store with id ${storeId}`);
  }
  return store;
}

function mcpLoadoutToLoadout(mcpLoadout: McpLoadout): Loadout {
  const items: LoadoutItem[] = mcpLoadout.items.map((item) => ({
    ...item,
    id: item.id ?? '0',
    hash: item.hash,
    amount: item.amount ?? 1,
    equip: item.equip ?? false,
  }));
  return {
    ...mcpLoadout,
    classType: mcpLoadout.classType,
    items,
  };
}

function statusHandler(): ThunkResult<McpBridgeActions['status']['result']> {
  return async (_dispatch, getState) => {
    const state = getState();
    const stores = storesSelector(state);
    const account = currentAccountSelector(state);
    const currentStore = currentStoreSelector(state);
    const mintedDate = profileMintedSelector(state);
    return {
      storesLoaded: storesLoadedSelector(state),
      destinyVersion: account?.destinyVersion,
      characterCount: stores.filter((s) => !s.isVault).length,
      currentCharacterId: currentStore?.id,
      profileAgeSeconds: mintedDate.getTime()
        ? (Date.now() - mintedDate.getTime()) / 1000
        : undefined,
    };
  };
}

function searchItemsHandler(
  payload: McpBridgeActions['searchItems']['payload'],
): ThunkResult<McpBridgeActions['searchItems']['result']> {
  return async (_dispatch, getState) => {
    const state = getState();
    const { valid } = validateQuerySelector(state)(payload.query);
    if (!valid) {
      return { valid: false, total: 0, items: [] };
    }
    const filter = filterFactorySelector(state)(payload.query);
    const matches = allItemsSelector(state).filter((item) => filter(item));
    const limit = Math.min(payload.limit ?? 25, 200);
    return {
      valid: true,
      total: matches.length,
      items: matches.slice(0, limit).map((item) => serializeItemBrief(state, item)),
    };
  };
}

function listSearchFiltersHandler(): ThunkResult<McpBridgeActions['listSearchFilters']['result']> {
  return async (_dispatch, getState) => {
    const state = getState();
    const { allFilters } = searchConfigSelector(state).filtersMap;
    const filters = allFilters
      .filter((filter) => !filter.deprecated)
      .map((filter) => ({
        keywords: Array.isArray(filter.keywords) ? filter.keywords : [filter.keywords],
        description: filterDescriptionText(filter.description) ?? '',
      }));
    return { filters };
  };
}

function getCharactersHandler(): ThunkResult<McpBridgeActions['getCharacters']['result']> {
  return async (_dispatch, getState) => {
    const state = getState();
    const stores = storesSelector(state);
    const currencies = state.inventory.currencies.map((c) => ({
      name: c.displayProperties.name,
      quantity: c.quantity,
    }));
    return {
      characters: stores.map((store) => serializeStore(state, store)),
      currencies,
    };
  };
}

function getItemDetailsHandler(
  payload: McpBridgeActions['getItemDetails']['payload'],
): ThunkResult<McpBridgeActions['getItemDetails']['result']> {
  return async (_dispatch, getState) => {
    const state = getState();
    const item = requireItem(state, payload.itemId);
    return serializeItemDetails(state, item);
  };
}

function moveItemHandler(
  payload: McpBridgeActions['moveItem']['payload'],
): ThunkResult<McpBridgeActions['moveItem']['result']> {
  return async (dispatch, getState) => {
    const item = requireItem(getState(), payload.itemId);
    const targetStore = requireStore(getState(), payload.targetStoreId);
    await dispatch(moveItemTo(item, targetStore, payload.equip ?? false, payload.amount));

    // Re-read the item so the caller can confirm the move. Instanced items keep
    // their id; uninstanced items all share id '0', so track those by hash,
    // preferring the stack now on the target store.
    const state = getState();
    const allItems = allItemsSelector(state);
    const postMoveItem =
      item.id !== '0'
        ? allItems.find((i) => i.id === item.id)
        : (allItems.find((i) => i.hash === item.hash && i.owner === targetStore.id) ??
          allItems.find((i) => i.hash === item.hash));
    if (!postMoveItem) {
      throw new Error(`No item with id ${payload.itemId}`);
    }
    return { item: serializeItemBrief(state, postMoveItem) };
  };
}

function pullFromPostmasterHandler(
  payload: McpBridgeActions['pullFromPostmaster']['payload'],
): ThunkResult<McpBridgeActions['pullFromPostmaster']['result']> {
  return async (dispatch, getState) => {
    const state = getState();
    const store = requireStore(state, payload.storeId);
    const stores = storesSelector(state);
    const pullable = pullablePostmasterItems(store, stores).length;
    await dispatch(pullFromPostmaster(store));
    return { pullable, completed: true };
  };
}

function equipMaxPowerHandler(
  payload: McpBridgeActions['equipMaxPower']['payload'],
): ThunkResult<McpBridgeActions['equipMaxPower']['result']> {
  return async (dispatch, getState) => {
    const state = getState();
    const store = requireStore(state, payload.storeId);
    const allItems = allItemsSelector(state);
    const loadout = maxLightLoadout(allItems, store);
    await dispatch(applyLoadout(store, loadout, { allowUndo: true }));
    return { completed: true };
  };
}

function listLoadoutsHandler(
  payload: McpBridgeActions['listLoadouts']['payload'],
): ThunkResult<McpBridgeActions['listLoadouts']['result']> {
  return async (_dispatch, getState) => {
    const state = getState();
    let loadouts = loadoutsSelector(state);
    if (payload.classType !== undefined) {
      loadouts = loadouts.filter((loadout) =>
        isClassCompatible(payload.classType!, loadout.classType),
      );
    }
    return { loadouts: loadouts.map((loadout) => serializeLoadoutSummary(loadout)) };
  };
}

function getLoadoutHandler(
  payload: McpBridgeActions['getLoadout']['payload'],
): ThunkResult<McpBridgeActions['getLoadout']['result']> {
  return async (_dispatch, getState) => {
    const loadout = loadoutsSelector(getState()).find((l) => l.id === payload.loadoutId);
    if (!loadout) {
      throw new Error(`Loadout ${payload.loadoutId} not found`);
    }
    return { loadout: serializeLoadout(loadout) };
  };
}

function applyLoadoutHandler(
  payload: McpBridgeActions['applyLoadout']['payload'],
): ThunkResult<McpBridgeActions['applyLoadout']['result']> {
  return async (dispatch, getState) => {
    const state = getState();
    const store = requireStore(state, payload.storeId);
    const loadout = loadoutsSelector(state).find((l) => l.id === payload.loadoutId);
    if (!loadout) {
      throw new Error(`Loadout ${payload.loadoutId} not found`);
    }
    await dispatch(applyLoadout(store, loadout, { allowUndo: true }));
    return { completed: true };
  };
}

function analyzeLoadoutHandler(
  payload: McpBridgeActions['analyzeLoadout']['payload'],
): ThunkResult<McpBridgeActions['analyzeLoadout']['result']> {
  return async (_dispatch, getState) => {
    const state = getState();
    const store = requireStore(state, payload.storeId);
    const loadout = loadoutsSelector(state).find((l) => l.id === payload.loadoutId);
    if (!loadout) {
      throw new Error(`Loadout ${payload.loadoutId} not found`);
    }
    const context = autoOptimizationContextSelector(store.id)(state);
    if (!context) {
      throw new Error(
        'Loadout analysis is not ready yet (manifest/profile still loading) — try again shortly.',
      );
    }
    const result = await analyzeLoadout(context, store.id, store.classType, loadout, runProcess);
    const betterStatsAvailable =
      result.armorResults?.tag === 'done' && result.armorResults.betterStatsAvailable !== undefined;
    return {
      loadoutId: loadout.id,
      loadoutName: loadout.name,
      findings: serializeFindings(result.findings),
      betterStatsAvailable,
    };
  };
}

function saveLoadoutHandler(
  payload: McpBridgeActions['saveLoadout']['payload'],
): ThunkResult<McpBridgeActions['saveLoadout']['result']> {
  return async (dispatch) => {
    const { loadout } = payload;
    if (!loadout.id || !loadout.name || loadout.classType === undefined) {
      throw new Error('Loadout must have an id, name, and classType');
    }
    if (!Array.isArray(loadout.items)) {
      throw new Error('Loadout items must be an array');
    }
    if (loadout.id === 'equipped') {
      throw new Error("Loadout id 'equipped' is reserved and cannot be saved");
    }
    dispatch(updateLoadout(mcpLoadoutToLoadout(loadout)));
    return { saved: true, loadoutId: loadout.id };
  };
}

function setItemInfoHandler(
  payload: McpBridgeActions['setItemInfo']['payload'],
): ThunkResult<McpBridgeActions['setItemInfo']['result']> {
  return async (dispatch, getState) => {
    const item = requireItem(getState(), payload.itemId);
    if (payload.tag !== undefined) {
      const tag: TagCommand = payload.tag ?? 'clear';
      await dispatch(setTag(item, tag));
    }
    if (payload.notes !== undefined) {
      await dispatch(setNote(item, payload.notes ?? undefined));
    }
    if (payload.locked !== undefined) {
      await dispatch(setItemLockState(item, payload.locked));
    }
    const state = getState();
    const updatedItem = requireItem(state, payload.itemId);
    return { item: serializeItemBrief(state, updatedItem) };
  };
}

function refreshInventoryHandler(): ThunkResult<McpBridgeActions['refreshInventory']['result']> {
  return async (dispatch, getState) => {
    await dispatch(loadStores());
    const characterCount = storesSelector(getState()).filter((s) => !s.isVault).length;
    return { characterCount };
  };
}

function farmingModeHandler(
  payload: McpBridgeActions['farmingMode']['payload'],
): ThunkResult<McpBridgeActions['farmingMode']['result']> {
  return async (dispatch, getState) => {
    if (payload.storeId) {
      await dispatch(startFarming(payload.storeId));
    } else {
      await dispatch(stopFarming());
    }
    return { farming: Boolean(getState().farming.storeId) };
  };
}

function applyInGameLoadoutHandler(
  payload: McpBridgeActions['applyInGameLoadout']['payload'],
): ThunkResult<McpBridgeActions['applyInGameLoadout']['result']> {
  return async (dispatch, getState) => {
    const state = getState();
    const loadout = inGameLoadoutsForCharacterSelector(state, payload.characterId).find(
      (l) => l.index === payload.index,
    );
    if (!loadout) {
      throw new Error(
        `In-game loadout ${payload.index} not found for character ${payload.characterId}`,
      );
    }
    await dispatch(applyInGameLoadout(loadout));
    return { completed: true };
  };
}

function equipRandomLoadoutHandler(
  payload: McpBridgeActions['equipRandomLoadout']['payload'],
): ThunkResult<McpBridgeActions['equipRandomLoadout']['result']> {
  return async (dispatch, getState) => {
    const state = getState();
    const store = requireStore(state, payload.storeId);
    const allItems = allItemsSelector(state);
    const loadout = randomLoadout(
      store,
      allItems,
      payload.weaponsOnly ? (i) => i.bucket?.sort === 'Weapons' : () => true,
    );
    if (!loadout) {
      throw new Error('Could not generate a random loadout');
    }
    await dispatch(applyLoadout(store, loadout, { allowUndo: true }));
    return { completed: true };
  };
}

const handlers: {
  [A in McpBridgeAction]: (
    payload: McpBridgeActions[A]['payload'],
  ) => ThunkResult<McpBridgeActions[A]['result']>;
} = {
  status: statusHandler,
  searchItems: searchItemsHandler,
  listSearchFilters: listSearchFiltersHandler,
  getCharacters: getCharactersHandler,
  getItemDetails: getItemDetailsHandler,
  moveItem: moveItemHandler,
  pullFromPostmaster: pullFromPostmasterHandler,
  equipMaxPower: equipMaxPowerHandler,
  listLoadouts: listLoadoutsHandler,
  getLoadout: getLoadoutHandler,
  applyLoadout: applyLoadoutHandler,
  analyzeLoadout: analyzeLoadoutHandler,
  saveLoadout: saveLoadoutHandler,
  setItemInfo: setItemInfoHandler,
  refreshInventory: refreshInventoryHandler,
  farmingMode: farmingModeHandler,
  applyInGameLoadout: applyInGameLoadoutHandler,
  equipRandomLoadout: equipRandomLoadoutHandler,
};

/** Handle a single request coming from the MCP server bridge. */
export function handleMcpMessage(msg: McpBridgeRequest): ThunkResult<unknown> {
  return async (dispatch) => {
    const handler = handlers[msg.action] as
      | ((payload: unknown) => ThunkResult<unknown>)
      | undefined;
    if (!handler) {
      throw new Error(`Unknown MCP bridge action: ${msg.action}`);
    }
    try {
      return await dispatch(handler(msg.payload));
    } catch (e) {
      throw new Error(errorMessage(e), { cause: e });
    }
  };
}

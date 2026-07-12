import { t } from 'app/i18next-t';
import { DimItem } from 'app/inventory/item-types';
import { getNotesSelector, getTagSelector } from 'app/inventory/selectors';
import { DimStore } from 'app/inventory/store-types';
import { powerLevelSelector } from 'app/inventory/store/selectors';
import { findingDisplays } from 'app/loadout-analyzer/finding-display';
import { LoadoutFinding } from 'app/loadout-analyzer/types';
import { Loadout } from 'app/loadout/loadout-types';
import { RootState } from 'app/store/types';
import { filterMap } from 'app/utils/collections';
import {
  McpCharacter,
  McpItemBrief,
  McpItemDetails,
  McpLoadout,
  McpLoadoutFinding,
  McpLoadoutSummary,
} from './interfaces';

/** Machine-stable names for LoadoutFinding — the enum is `const enum` so there's no runtime reverse map. */
const findingNames: Record<LoadoutFinding, string> = {
  [LoadoutFinding.MissingItems]: 'MissingItems',
  [LoadoutFinding.InvalidMods]: 'InvalidMods',
  [LoadoutFinding.EmptyFragmentSlots]: 'EmptyFragmentSlots',
  [LoadoutFinding.TooManyFragments]: 'TooManyFragments',
  [LoadoutFinding.NeedsArmorUpgrades]: 'NeedsArmorUpgrades',
  [LoadoutFinding.UsesSeasonalMods]: 'UsesSeasonalMods',
  [LoadoutFinding.BetterStatsAvailable]: 'BetterStatsAvailable',
  [LoadoutFinding.NotAFullArmorSet]: 'NotAFullArmorSet',
  [LoadoutFinding.DoesNotRespectExotic]: 'DoesNotRespectExotic',
  [LoadoutFinding.ModsDontFit]: 'ModsDontFit',
  [LoadoutFinding.DoesNotSatisfyStatConstraints]: 'DoesNotSatisfyStatConstraints',
  [LoadoutFinding.InvalidSearchQuery]: 'InvalidSearchQuery',
  [LoadoutFinding.ItemsDoNotMatchSearchQuery]: 'ItemsDoNotMatchSearchQuery',
};

export function serializeItemBrief(state: RootState, item: DimItem): McpItemBrief {
  const tag = getTagSelector(state)(item);
  return {
    id: item.id,
    hash: item.hash,
    name: item.name,
    type: item.typeName,
    tier: item.rarity,
    power: item.power || undefined,
    element: item.element?.displayProperties.name || undefined,
    classType: item.classType,
    owner: item.owner,
    equipped: item.equipped,
    locked: item.locked,
    tag,
    amount: item.amount,
  };
}

export function serializeItemDetails(state: RootState, item: DimItem): McpItemDetails {
  const notes = getNotesSelector(state)(item);
  const stats = item.stats?.map((stat) => ({
    name: stat.displayProperties.name,
    value: stat.value,
    base: stat.base,
  }));
  const perks = item.sockets
    ? filterMap(item.sockets.allSockets, (socket) => socket.plugged?.plugDef.displayProperties.name)
    : [];
  return {
    ...serializeItemBrief(state, item),
    description: item.description,
    isExotic: item.isExotic,
    masterwork: item.masterwork,
    crafted: Boolean(item.crafted),
    notes,
    energy: item.energy?.energyCapacity,
    stats,
    perks,
  };
}

export function serializeStore(state: RootState, store: DimStore): McpCharacter {
  const powerLevel = powerLevelSelector(state, store.isVault ? undefined : store.id);
  return {
    id: store.id,
    name: store.isVault ? store.name : `${store.race} ${store.gender} ${store.className}`,
    isVault: store.isVault,
    classType: store.classType,
    className: store.className,
    light: store.powerLevel,
    maxGearPower: powerLevel?.maxGearPower,
    maxEquippableGearPower: powerLevel?.maxEquippableGearPower,
    dropPower: powerLevel?.dropPower,
    lastPlayed: store.lastPlayed.toISOString(),
    current: store.current,
    itemCount: store.items.length,
  };
}

export function serializeLoadout(loadout: Loadout): McpLoadout {
  // Loadout is a strictly-typed superset of the round-trippable McpLoadout shape.
  return structuredClone(loadout) as unknown as McpLoadout;
}

export function serializeLoadoutSummary(loadout: Loadout): McpLoadoutSummary {
  return {
    id: loadout.id,
    name: loadout.name,
    classType: loadout.classType,
    notes: loadout.notes,
    itemCount: loadout.items.length,
    equippedCount: loadout.items.filter((item) => item.equip).length,
    modCount: loadout.parameters?.mods?.length ?? 0,
  };
}

export function serializeFindings(findings: LoadoutFinding[]): McpLoadoutFinding[] {
  return findings.map((finding) => {
    const display = findingDisplays[finding];
    return {
      finding: findingNames[finding],
      name: t(display.name),
      description: t(display.description),
    };
  });
}

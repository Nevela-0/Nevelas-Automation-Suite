import { createNasId } from "../../utils/nasIds.js";
import { clonePlainData } from "../../../../common/foundryCompat.js";
import { MODULE } from "../../../../common/module.js";
import { isSpellbookManagementEnabled } from "./preferences.js";
import { isSpellbookPreparedVariantSupportEnabled, isVariantsOnlyMode } from "./settings.js";
import {
  AUTO_SUFFIX_MODE,
  MANUAL_SUFFIX_MODE,
  buildPreparedEntryDisplayName,
  buildMetamagicOptionsFromSelections,
  calculatePreparedSlotLevel,
  normalizeMetamagicOptions,
  normalizeMetamagicSelections,
  normalizeSuffixMode
} from "./metamagicInscription.js";

export const SPELLBOOK_PREPARED_ITEM_FLAG = "spellbookPreparedSpell";
export const SPELLBOOK_PREPARED_ITEMS_FLAG = "spellbookPreparedSpells";
export const SPELLBOOK_PREPARED_ITEM_VERSION = 1;
export const SPELLBOOK_PREPARED_ITEMS_VERSION = 1;
export const BASE_PREPARED_VARIANT = "base";
export const CUSTOM_PREPARED_VARIANT = "custom";
const BASE_PREPARED_ENTRY_PREFIX = "base:";
const DEFAULT_CUSTOM_SUFFIX = "Metamagic copy";

function normalizeId(value) {
  return (value ?? "").toString().trim();
}

function coerceNonNegativeInteger(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 0;
  return Math.max(0, Math.trunc(number));
}

function getActorItems(actor) {
  return Array.from(actor?.items ?? []);
}

function getActorItem(actor, itemId) {
  const id = normalizeId(itemId);
  if (!id) return null;
  return actor?.items?.get?.(id) ?? getActorItems(actor).find((item) => item?.id === id) ?? null;
}

function getPreparedItemFlag(item) {
  return item?.getFlag?.(MODULE.ID, SPELLBOOK_PREPARED_ITEM_FLAG)
    ?? item?.flags?.[MODULE.ID]?.[SPELLBOOK_PREPARED_ITEM_FLAG]
    ?? null;
}

function getSpellLevel(itemOrData, fallback = 0) {
  const level = Number(itemOrData?.system?.level ?? itemOrData?.level ?? fallback);
  return Number.isInteger(level) ? Math.max(0, level) : 0;
}

function isAtWillSpell(itemOrData) {
  return itemOrData?.system?.atWill === true;
}

function getPreparedEntryIdForKnown(knownSpellId) {
  return `${BASE_PREPARED_ENTRY_PREFIX}${normalizeId(knownSpellId)}`;
}

function isLiveSourceSpell(item, bookId) {
  return item?.type === "spell"
    && normalizeId(item.system?.spellbook) === normalizeId(bookId)
    && !isGeneratedPreparedSpellItem(item);
}

function normalizePreparedSpellbook(book) {
  return {
    managed: book?.managed === true,
    managedAtWorldTime: book?.managedAtWorldTime ?? null,
    managedAtRealTime: book?.managedAtRealTime ?? null,
    userId: normalizeId(book?.userId),
    entries: Array.isArray(book?.entries)
      ? book.entries.map((entry) => normalizeCustomPreparedEntry(entry)).filter(Boolean)
      : []
  };
}

function normalizeCustomPreparedEntry(entry) {
  if (!entry || typeof entry !== "object") return null;
  const id = normalizeId(entry.id) || `entry-${createNasId()}`;
  const knownSpellId = normalizeId(entry.knownSpellId);
  if (!knownSpellId) return null;

  const originalSpellLevel = getSpellLevel({ level: entry.originalSpellLevel }, 0);
  const metamagic = normalizeMetamagicSelections(entry.metamagic, { originalLevel: originalSpellLevel });
  const preparedSlotLevel = calculatePreparedSlotLevel(originalSpellLevel, metamagic);
  const sort = Number(entry.sort);
  const suffix = normalizeId(entry.suffix) || DEFAULT_CUSTOM_SUFFIX;
  const suffixMode = entry.suffixMode === undefined && !["Variant", DEFAULT_CUSTOM_SUFFIX].includes(suffix)
    ? MANUAL_SUFFIX_MODE
    : normalizeSuffixMode(entry.suffixMode);

  return {
    id,
    knownSpellId,
    variant: CUSTOM_PREPARED_VARIANT,
    suffix,
    originalSpellLevel,
    preparedSlotLevel,
    metamagic,
    metamagicOptions: {
      ...buildMetamagicOptionsFromSelections(metamagic),
      ...normalizeMetamagicOptions(entry.metamagicOptions, { originalLevel: originalSpellLevel })
    },
    suffixMode,
    sort: Number.isFinite(sort) ? sort : 0
  };
}

function normalizePreparedSpellbooksFlag(flag) {
  const books = {};
  const rawBooks = flag?.books && typeof flag.books === "object" ? flag.books : {};

  for (const [bookId, book] of Object.entries(rawBooks)) {
    const normalizedBookId = normalizeId(bookId);
    if (!normalizedBookId) continue;
    books[normalizedBookId] = normalizePreparedSpellbook(book);
  }

  return {
    version: SPELLBOOK_PREPARED_ITEMS_VERSION,
    books
  };
}

async function setPreparedSpellbooksFlag(actor, flag) {
  if (!actor || typeof actor.setFlag !== "function") return;
  await actor.setFlag(MODULE.ID, SPELLBOOK_PREPARED_ITEMS_FLAG, normalizePreparedSpellbooksFlag(flag));
}

function nowMetadata() {
  return {
    managedAtWorldTime: game.time?.worldTime ?? null,
    managedAtRealTime: Date.now(),
    userId: game.user?.id ?? ""
  };
}

function makePreparedItemFlag(bookId, knownSpell, sourceItem, {
  preparedEntry = null,
  variant = BASE_PREPARED_VARIANT,
  preparedSlotLevel = null,
  suffix = ""
} = {}) {
  const originalSpellLevel = getSpellLevel(sourceItem, knownSpell?.level ?? 0);
  const entryId = normalizeId(preparedEntry?.id) || getPreparedEntryIdForKnown(knownSpell?.id);
  const entryVariant = normalizeId(preparedEntry?.variant) || variant || BASE_PREPARED_VARIANT;
  const slotLevel = preparedEntry?.preparedSlotLevel !== undefined
    ? getSpellLevel({ level: preparedEntry.preparedSlotLevel }, originalSpellLevel)
    : (preparedSlotLevel === null ? originalSpellLevel : getSpellLevel({ level: preparedSlotLevel }, originalSpellLevel));
  const entrySuffix = normalizeId(preparedEntry?.suffix ?? suffix);
  const metamagic = normalizeMetamagicSelections(preparedEntry?.metamagic, { originalLevel: originalSpellLevel });

  return {
    version: SPELLBOOK_PREPARED_ITEM_VERSION,
    generated: true,
    spellbookId: normalizeId(bookId),
    knownSpellId: normalizeId(knownSpell?.id),
    preparedEntryId: entryId,
    sourceItemId: normalizeId(sourceItem?.id ?? knownSpell?.sourceItemId),
    sourceUuid: normalizeId(sourceItem?.uuid ?? knownSpell?.sourceUuid),
    variant: entryVariant,
    suffix: entrySuffix,
    originalSpellLevel,
    preparedSlotLevel: slotLevel,
    metamagic,
    metamagicOptions: {
      ...buildMetamagicOptionsFromSelections(metamagic),
      ...normalizeMetamagicOptions(preparedEntry?.metamagicOptions, { originalLevel: originalSpellLevel })
    },
    suffixMode: normalizeSuffixMode(preparedEntry?.suffixMode)
  };
}

export function makeGeneratedPreparedItemData(bookId, knownSpell, preparedEntry, sourceItem, count, mode) {
  const data = clonePlainData(sourceItem?.toObject?.() ?? sourceItem ?? {});
  const preparedFlag = makePreparedItemFlag(bookId, knownSpell, sourceItem, {
    preparedEntry
  });
  delete data._id;
  delete data.ownership;

  data.type = "spell";
  data.name = buildPreparedEntryDisplayName(sourceItem?.name || knownSpell?.name || data.name || "", preparedEntry)
    || data.name
    || knownSpell?.name
    || "";
  data.img = data.img || knownSpell?.img || "icons/svg/book.svg";
  data.system ??= {};
  data.system.spellbook = normalizeId(bookId);
  data.system.level = preparedFlag.preparedSlotLevel;
  data.system.preparation ??= {};

  if (mode === "hybrid") {
    data.system.preparation.value = count > 0 ? 1 : 0;
    data.system.preparation.max = data.system.preparation.value;
  } else {
    data.system.preparation.value = count;
    data.system.preparation.max = count;
  }

  data.flags ??= {};
  data.flags[MODULE.ID] ??= {};
  data.flags[MODULE.ID][SPELLBOOK_PREPARED_ITEM_FLAG] = preparedFlag;

  return data;
}

export function getSourceItemForKnownSpell(actor, bookId, knownSpell) {
  const source = getActorItem(actor, knownSpell?.sourceItemId);
  return isLiveSourceSpell(source, bookId) ? source : null;
}

export function getPreparedSourceSpell(item) {
  const flag = getGeneratedPreparedSpellItemFlag(item);
  if (!flag?.generated || flag.spellbookId !== item.system?.spellbook || !isSpellbookPreparedVariantSupportEnabled()) return null;
  return getSourceItemForKnownSpell(item.actor, flag.spellbookId, flag);
}

function getSyncOptions() {
  return {
    nasSpellbookPreparation: true,
    pf1: { action: "spellbookPreparation" }
  };
}

export function isGeneratedPreparedSpellItem(item) {
  const flag = getPreparedItemFlag(item);
  return item?.type === "spell" && flag?.generated === true;
}

export function getGeneratedPreparedSpellItemFlag(item) {
  return getPreparedItemFlag(item);
}

export function isRegularBasePreparation(item) {
  const flag = getPreparedItemFlag(item);
  return flag?.regularSlotCopy === true && flag.variant === BASE_PREPARED_VARIANT;
}

export function getPreparedSpellbooksFlag(actor) {
  return normalizePreparedSpellbooksFlag(actor?.getFlag?.(MODULE.ID, SPELLBOOK_PREPARED_ITEMS_FLAG));
}

export function getPreparedSpellbook(actor, bookId) {
  const normalizedBookId = normalizeId(bookId);
  if (!normalizedBookId) return null;
  return getPreparedSpellbooksFlag(actor).books[normalizedBookId] ?? null;
}

export function isSpellbookPreparedItemsManaged(actor, bookId) {
  const normalizedBookId = normalizeId(bookId);
  if (!normalizedBookId) return false;
  return isSpellbookManagementEnabled(actor, normalizedBookId)
    && getPreparedSpellbooksFlag(actor).books[normalizedBookId]?.managed === true;
}

export function getCustomPreparedSpellEntries(actor, bookId) {
  return getPreparedSpellbook(actor, bookId)?.entries ?? [];
}

export function getBasePreparedEntryId(knownSpellId) {
  return getPreparedEntryIdForKnown(knownSpellId);
}

export function getPreparedEntriesForKnownSpell(actor, bookId, knownSpell) {
  const knownSpellId = normalizeId(knownSpell?.id);
  if (!knownSpellId) return [];

  const originalSpellLevel = getSpellLevel({ level: knownSpell?.level }, 0);
  const base = {
    id: getPreparedEntryIdForKnown(knownSpellId),
    knownSpellId,
    variant: BASE_PREPARED_VARIANT,
    suffix: "",
    originalSpellLevel,
    preparedSlotLevel: originalSpellLevel,
    metamagic: [],
    metamagicOptions: {},
    suffixMode: AUTO_SUFFIX_MODE,
    sort: -1
  };
  const customEntries = getCustomPreparedSpellEntries(actor, bookId)
    .filter((entry) => entry.knownSpellId === knownSpellId)
    .sort((a, b) => {
      if (a.sort !== b.sort) return a.sort - b.sort;
      return a.suffix.localeCompare(b.suffix, game.i18n?.lang, { sensitivity: "base", numeric: true });
    });

  return [base, ...customEntries];
}

export function getPreparedEntriesForKnownSpells(actor, bookId, knownSpells) {
  return (knownSpells ?? []).flatMap((knownSpell) => getPreparedEntriesForKnownSpell(actor, bookId, knownSpell));
}

export async function addPreparedSpellVariant(actor, bookId, knownSpell, { suffix = DEFAULT_CUSTOM_SUFFIX } = {}) {
  const normalizedBookId = normalizeId(bookId);
  const knownSpellId = normalizeId(knownSpell?.id);
  if (!normalizedBookId || !knownSpellId) return null;

  const flag = getPreparedSpellbooksFlag(actor);
  const book = normalizePreparedSpellbook(flag.books[normalizedBookId]);
  const existingForSpell = book.entries.filter((entry) => entry.knownSpellId === knownSpellId);
  const maxSort = existingForSpell.reduce((max, entry) => Math.max(max, Number(entry.sort) || 0), -1);
  const originalSpellLevel = getSpellLevel({ level: knownSpell?.level }, 0);
  const entry = normalizeCustomPreparedEntry({
    id: `entry-${createNasId()}`,
    knownSpellId,
    variant: CUSTOM_PREPARED_VARIANT,
    suffix,
    originalSpellLevel,
    preparedSlotLevel: originalSpellLevel,
    metamagic: [],
    metamagicOptions: {},
    suffixMode: AUTO_SUFFIX_MODE,
    sort: maxSort + 1
  });

  book.entries = [...book.entries, entry];
  flag.books[normalizedBookId] = book;
  await setPreparedSpellbooksFlag(actor, flag);
  return entry;
}

export async function updatePreparedSpellVariant(actor, bookId, entryId, {
  suffix,
  metamagic,
  metamagicOptions,
  suffixMode,
  preparedSlotLevel
} = {}) {
  const normalizedBookId = normalizeId(bookId);
  const normalizedEntryId = normalizeId(entryId);
  if (!normalizedBookId || !normalizedEntryId) return null;

  const flag = getPreparedSpellbooksFlag(actor);
  const book = normalizePreparedSpellbook(flag.books[normalizedBookId]);
  let updated = null;
  book.entries = book.entries.map((entry) => {
    if (entry.id !== normalizedEntryId) return entry;
    updated = normalizeCustomPreparedEntry({
      ...entry,
      ...(suffix !== undefined ? { suffix: normalizeId(suffix) || DEFAULT_CUSTOM_SUFFIX } : {}),
      ...(metamagic !== undefined ? { metamagic } : {}),
      ...(metamagicOptions !== undefined ? { metamagicOptions } : {}),
      ...(suffixMode !== undefined ? { suffixMode } : {}),
      ...(preparedSlotLevel !== undefined ? { preparedSlotLevel } : {})
    });
    return updated;
  });

  if (!updated) return null;
  flag.books[normalizedBookId] = book;
  await setPreparedSpellbooksFlag(actor, flag);
  return updated;
}

export async function removePreparedSpellVariant(actor, bookId, entryId) {
  const normalizedBookId = normalizeId(bookId);
  const normalizedEntryId = normalizeId(entryId);
  if (!normalizedBookId || !normalizedEntryId) return false;

  const flag = getPreparedSpellbooksFlag(actor);
  const book = normalizePreparedSpellbook(flag.books[normalizedBookId]);
  const nextEntries = book.entries.filter((entry) => entry.id !== normalizedEntryId);
  if (nextEntries.length === book.entries.length) return false;

  book.entries = nextEntries;
  flag.books[normalizedBookId] = book;
  await setPreparedSpellbooksFlag(actor, flag);
  return true;
}

export async function removePreparedSpellVariantsForKnown(actor, bookId, knownSpellId) {
  const normalizedBookId = normalizeId(bookId);
  const normalizedKnownSpellId = normalizeId(knownSpellId);
  if (!normalizedBookId || !normalizedKnownSpellId) return 0;

  const flag = getPreparedSpellbooksFlag(actor);
  const book = normalizePreparedSpellbook(flag.books[normalizedBookId]);
  const nextEntries = book.entries.filter((entry) => entry.knownSpellId !== normalizedKnownSpellId);
  const removed = book.entries.length - nextEntries.length;
  if (removed <= 0) return 0;

  book.entries = nextEntries;
  flag.books[normalizedBookId] = book;
  await setPreparedSpellbooksFlag(actor, flag);
  return removed;
}

export async function markSpellbookPreparedItemsManaged(actor, bookId) {
  const normalizedBookId = normalizeId(bookId);
  if (!normalizedBookId) return;

  const flag = getPreparedSpellbooksFlag(actor);
  flag.books[normalizedBookId] = {
    ...normalizePreparedSpellbook(flag.books[normalizedBookId]),
    ...nowMetadata(),
    managed: true
  };

  await setPreparedSpellbooksFlag(actor, flag);
}

export function getGeneratedPreparedSpellItems(actor, bookId) {
  const normalizedBookId = normalizeId(bookId);
  if (!normalizedBookId) return [];

  return getActorItems(actor).filter((item) => {
    const flag = getPreparedItemFlag(item);
    return item?.type === "spell"
      && flag?.generated === true
      && normalizeId(flag.spellbookId) === normalizedBookId;
  });
}

export function findGeneratedPreparedSpellItem(actor, bookId, knownSpellId, variant = BASE_PREPARED_VARIANT) {
  const normalizedKnownSpellId = normalizeId(knownSpellId);
  const normalizedVariant = normalizeId(variant) || BASE_PREPARED_VARIANT;
  if (!normalizedKnownSpellId) return null;

  return getGeneratedPreparedSpellItems(actor, bookId).find((item) => {
    const flag = getPreparedItemFlag(item);
    return normalizeId(flag?.knownSpellId) === normalizedKnownSpellId
      && (normalizeId(flag?.variant) || BASE_PREPARED_VARIANT) === normalizedVariant;
  }) ?? null;
}

export function getGeneratedPreparedSpellItemsForEntry(actor, bookId, preparedEntry) {
  const entryId = normalizeId(preparedEntry?.id);
  const knownSpellId = normalizeId(preparedEntry?.knownSpellId);
  const variant = normalizeId(preparedEntry?.variant) || BASE_PREPARED_VARIANT;
  if (!entryId || !knownSpellId) return [];

  return getGeneratedPreparedSpellItems(actor, bookId).filter((item) => {
    const flag = getPreparedItemFlag(item);
    const flagEntryId = normalizeId(flag?.preparedEntryId);
    if (flagEntryId) return flagEntryId === entryId;

    return variant === BASE_PREPARED_VARIANT
      && normalizeId(flag?.knownSpellId) === knownSpellId
      && (normalizeId(flag?.variant) || BASE_PREPARED_VARIANT) === BASE_PREPARED_VARIANT;
  });
}

export function findGeneratedPreparedSpellItemForEntry(actor, bookId, preparedEntry) {
  return getGeneratedPreparedSpellItemsForEntry(actor, bookId, preparedEntry)[0] ?? null;
}

export function getSpentPreparationCount(item) {
  const prep = item?.system?.preparation;
  return Math.max(0, coerceNonNegativeInteger(prep?.max) - coerceNonNegativeInteger(prep?.value ?? prep?.max));
}

export function getGeneratedPreparedCount(item, mode) {
  if (!item || isAtWillSpell(item)) return 0;
  if (mode === "hybrid") return Number(item.system?.preparation?.value ?? 0) > 0 ? 1 : 0;
  return coerceNonNegativeInteger(item.system?.preparation?.max ?? item.system?.preparation?.value ?? 0);
}

export async function reducePreparationItems(actor, bookId, spells, counts, mode, managed) {
  const updates = [];
  for (const spell of spells) {
    let remove = spell.prepared - counts.get(spell.id);
    if (!(remove > 0)) continue;
    const source = getSourceItemForKnownSpell(actor, bookId, spell);
    const items = getCastingItemsForPreparation(actor, bookId, spell.preparedEntry, source, managed);
    items.sort((a, b) => Number(getPreparedItemFlag(b)?.regularSlotCopy === true) - Number(getPreparedItemFlag(a)?.regularSlotCopy === true));
    for (const item of items) {
      const max = getGeneratedPreparedCount(item, mode);
      const spent = mode === "hybrid" ? 0 : getSpentPreparationCount(item);
      const take = mode === "hybrid" ? max : Math.min(remove, Math.max(0, max - spent));
      if (!take) continue;
      updates.push({ _id: item.id, "system.preparation.max": max - take, "system.preparation.value": max - take - spent });
      remove -= take;
    }
  }
  if (updates.length) await actor.updateEmbeddedDocuments("Item", updates, getSyncOptions());
  return updates.length;
}

export function getCastingItemsForPreparation(actor, bookId, entry, source, managed) {
  const items = managed ? getGeneratedPreparedSpellItemsForEntry(actor, bookId, entry) : [];
  if (entry.variant !== CUSTOM_PREPARED_VARIANT && source &&
    (isVariantsOnlyMode() || !items.some(item => !isRegularBasePreparation(item)))) items.push(source);
  return items;
}

export async function deletePreparedSpellItemsForKnown(actor, bookId, knownSpellId) {
  const normalizedKnownSpellId = normalizeId(knownSpellId);
  if (!normalizedKnownSpellId) return 0;

  const ids = getGeneratedPreparedSpellItems(actor, bookId)
    .filter((item) => normalizeId(getPreparedItemFlag(item)?.knownSpellId) === normalizedKnownSpellId)
    .map((item) => item.id)
    .filter(Boolean);

  if (ids.length > 0) {
    await actor.deleteEmbeddedDocuments("Item", ids, getSyncOptions());
  }

  return ids.length;
}

export async function deletePreparedSpellItemForEntry(actor, bookId, entryId) {
  const normalizedEntryId = normalizeId(entryId);
  if (!normalizedEntryId) return 0;

  const ids = getGeneratedPreparedSpellItems(actor, bookId)
    .filter((item) => {
      const flag = getPreparedItemFlag(item);
      const preparedEntryId = normalizeId(flag?.preparedEntryId)
        || ((normalizeId(flag?.variant) || BASE_PREPARED_VARIANT) === BASE_PREPARED_VARIANT
          ? getPreparedEntryIdForKnown(flag?.knownSpellId)
          : "");
      return preparedEntryId === normalizedEntryId;
    })
    .map((item) => item.id)
    .filter(Boolean);

  if (ids.length > 0) {
    await actor.deleteEmbeddedDocuments("Item", ids, getSyncOptions());
  }

  return ids.length;
}

export async function syncGeneratedPreparedSpellItems(actor, bookId, knownSpells, preparedEntries, desiredById, mode, domainCopies = new Map(), { variantsOnly = false } = {}) {
  const normalizedBookId = normalizeId(bookId);
  if (!normalizedBookId) return { created: 0, updated: 0, deleted: 0 };
  if (!isSpellbookManagementEnabled(actor, normalizedBookId)) {
    throw new Error("NAS management is disabled for this spellbook. Enable it in the spellbook options before applying preparation.");
  }

  const knownSpellMap = new Map((knownSpells ?? [])
    .map((knownSpell) => [normalizeId(knownSpell?.id), knownSpell])
    .filter(([knownSpellId]) => Boolean(knownSpellId)));
  const existingByEntryId = new Map();
  for (const item of getGeneratedPreparedSpellItems(actor, normalizedBookId)) {
    const flag = getPreparedItemFlag(item);
    const knownSpellId = normalizeId(flag?.knownSpellId);
    if (!knownSpellId) continue;
    const entryId = normalizeId(flag?.preparedEntryId)
      || ((normalizeId(flag?.variant) || BASE_PREPARED_VARIANT) === BASE_PREPARED_VARIANT
        ? getPreparedEntryIdForKnown(knownSpellId)
        : "");
    if (!entryId) continue;
    const items = existingByEntryId.get(entryId) ?? [];
    items.push(item);
    existingByEntryId.set(entryId, items);
  }

  const creates = [];
  const updates = [];
  const deleteIds = [];
  const entryIds = new Set();
  const nativeSources = new Set();

  for (const preparedEntry of preparedEntries ?? []) {
    const entryId = normalizeId(preparedEntry?.id);
    const knownSpellId = normalizeId(preparedEntry?.knownSpellId);
    if (!entryId || !knownSpellId) continue;
    entryIds.add(entryId);

    const knownSpell = knownSpellMap.get(knownSpellId);
    const existing = existingByEntryId.get(entryId) ?? [];
    const sourceItem = getSourceItemForKnownSpell(actor, normalizedBookId, knownSpell);
    const sourceAtWill = isAtWillSpell(sourceItem ?? knownSpell?.itemData);
    const base = preparedEntry.variant === BASE_PREPARED_VARIANT;
    const legacy = base && existing.find(item => !isRegularBasePreparation(item));
    if (variantsOnly && base) {
      if (legacy && sourceItem && !sourceAtWill) {
        const legacyCopies = existing.filter(item => !isRegularBasePreparation(item));
        const charged = legacyCopies.filter(item => item.system.preparation.max || item.system.preparation.value);
        if (charged.length) {
          const max = charged.reduce((sum, item) => sum + item.system.preparation.max, sourceItem.system.preparation?.max ?? 0);
          const value = charged.reduce((sum, item) => sum + item.system.preparation.value, sourceItem.system.preparation?.value ?? 0);
          updates.push({ _id: sourceItem.id,
            "system.preparation.max": mode === "hybrid" ? Math.min(1, Math.max(max, value)) : max,
            "system.preparation.value": mode === "hybrid" ? Math.min(1, value) : value });
          for (const item of charged) updates.push({ _id: item.id, "system.preparation.max": 0, "system.preparation.value": 0 });
        }
        deleteIds.push(...legacyCopies.map(item => item.id));
      }
      continue;
    }
    const desiredCount = coerceNonNegativeInteger(desiredById?.get?.(entryId) ?? 0);
    const count = mode === "hybrid" ? (desiredCount > 0 ? 1 : 0) : desiredCount;
    if (!knownSpell || !sourceItem || sourceAtWill || count <= 0) {
      deleteIds.push(...existing.map((item) => item.id).filter(Boolean));
      continue;
    }

    const domain = sourceItem.isDomain === true || sourceItem.system?.domain === true;
    const mainCount = domain ? domainCopies.get(entryId) ?? count : count;
    const native = base && !legacy;
    if (native && mainCount > 0) nativeSources.add(sourceItem.id);
    const stacks = [mainCount, count - mainCount].map((max, index) => {
      const regularCopy = index === 1;
      const item = native && !regularCopy ? sourceItem : existing.find(candidate => (getPreparedItemFlag(candidate)?.regularSlotCopy === true) === regularCopy);
      return { max, regularCopy, item, spent: Math.min(max, getSpentPreparationCount(item)) };
    });
    const previous = native ? [...existing, sourceItem] : existing;
    let spentToMove = mode === "prepared"
      ? previous.reduce((sum, item) => sum + getSpentPreparationCount(item), 0) - stacks.reduce((sum, stack) => sum + stack.spent, 0)
      : 0;
    const kept = new Set();
    for (const stack of stacks) {
      if (!stack.max) continue;
      let remaining = stack.max;
      if (mode === "prepared") {
        const transferred = Math.min(spentToMove, stack.max - stack.spent);
        remaining -= stack.spent + transferred;
        spentToMove -= transferred;
      }
      if (stack.item) kept.add(stack.item.id);
      if (stack.item === sourceItem) {
        if (sourceItem.system.preparation?.max !== stack.max || sourceItem.system.preparation?.value !== remaining) {
          updates.push({ _id: sourceItem.id, "system.preparation.max": stack.max, "system.preparation.value": remaining });
        }
        continue;
      }
      const data = makeGeneratedPreparedItemData(normalizedBookId, knownSpell, preparedEntry, sourceItem, stack.max, mode);
      data.system.preparation.value = remaining;
      if (stack.regularCopy) {
        data.system.domain = false;
        data.flags[MODULE.ID][SPELLBOOK_PREPARED_ITEM_FLAG].regularSlotCopy = true;
      }
      if (stack.item) updates.push({ ...data, _id: stack.item.id });
      else creates.push(data);
    }
    deleteIds.push(...existing.filter(item => !kept.has(item.id)).map(item => item.id));
  }

  for (const [entryId, items] of existingByEntryId.entries()) {
    if (!entryIds.has(entryId)) {
      deleteIds.push(...items.filter(item => !variantsOnly || getPreparedItemFlag(item)?.variant === CUSTOM_PREPARED_VARIANT).map(item => item.id).filter(Boolean));
    }
  }

  const uniqueDeleteIds = Array.from(new Set(deleteIds));
  if (!variantsOnly) {
    for (const known of knownSpellMap.values()) {
      const item = getSourceItemForKnownSpell(actor, normalizedBookId, known);
      if (!item || nativeSources.has(item.id) || isAtWillSpell(item)) continue;
      if (item.system.preparation?.max || item.system.preparation?.value) updates.push({ _id: item.id,
        "system.preparation.max": 0, "system.preparation.value": 0 });
    }
  }
  if (updates.length > 0) {
    await actor.updateEmbeddedDocuments("Item", updates, getSyncOptions());
  }
  if (creates.length > 0) {
    await actor.createEmbeddedDocuments("Item", creates, getSyncOptions());
  }
  if (uniqueDeleteIds.length > 0) {
    await actor.deleteEmbeddedDocuments("Item", uniqueDeleteIds, getSyncOptions());
  }
  await markSpellbookPreparedItemsManaged(actor, normalizedBookId);

  return {
    created: creates.length,
    updated: updates.length,
    deleted: uniqueDeleteIds.length
  };
}

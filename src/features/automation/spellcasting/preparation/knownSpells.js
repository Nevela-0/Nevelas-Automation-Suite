import { createNasId } from "../../utils/nasIds.js";
import { clonePlainData } from "../../../../common/foundryCompat.js";
import { MODULE } from "../../../../common/module.js";
import {
  getBasePreparedEntryId, getGeneratedPreparedSpellItemFlag, getGeneratedPreparedSpellItems,
  isGeneratedPreparedSpellItem, isRegularBasePreparation, isSpellbookPreparedItemsManaged,
  SPELLBOOK_PREPARED_ITEM_FLAG, SPELLBOOK_PREPARED_ITEMS_FLAG
} from "./preparedItems.js";
import { localizePreparation } from "./i18n.js";
import { retargetSpellSpecialization } from "./rollBonusesCompat.js";
import { isVariantsOnlyMode, isSpellbookPreparedVariantSupportEnabled } from "./settings.js";
import { isSpellbookManagementEnabled } from "./preferences.js";
import { getEligibleSpellbookIds } from "./eligibility.js";

export const SPELLBOOK_KNOWN_SPELLS_FLAG = "spellbookKnownSpells";
export const SPELLBOOK_KNOWN_SPELLS_VERSION = 1;

function normalizeId(value) {
  return (value ?? "").toString().trim();
}

function nowMetadata() {
  return {
    importedAtWorldTime: game.time?.worldTime ?? null,
    importedAtRealTime: Date.now(),
    userId: game.user?.id ?? ""
  };
}

function getSpellItemData(item, bookId) {
  const data = clonePlainData(item?.toObject?.() ?? item ?? {});
  delete data._id;

  if (!data.system || typeof data.system !== "object") data.system = {};
  data.system.spellbook = bookId;

  if (data.system.atWill !== true) {
    if (!data.system.preparation || typeof data.system.preparation !== "object") {
      data.system.preparation = {};
    }
    data.system.preparation.value = 0;
    data.system.preparation.max = 0;
  }

  return data;
}

function getSpellLevel(item) {
  const level = Number(item?.system?.level);
  return Number.isInteger(level) ? level : 99;
}

function getItemSort(item) {
  const sort = Number(item?.sort);
  return Number.isFinite(sort) ? sort : 0;
}

function sortSpellItems(items) {
  return [...items].sort((a, b) => {
    const aLevel = getSpellLevel(a);
    const bLevel = getSpellLevel(b);
    if (aLevel !== bLevel) return aLevel - bLevel;

    const aSort = getItemSort(a);
    const bSort = getItemSort(b);
    if (aSort !== bSort) return aSort - bSort;

    return (a?.name ?? "").localeCompare(b?.name ?? "", game.i18n?.lang, { sensitivity: "base", numeric: true });
  });
}

function createKnownSpellEntry(item, bookId, id = `known-${createNasId()}`) {
  return {
    id,
    sourceItemId: item?.id ?? "",
    sourceUuid: item?.uuid ?? "",
    spellbookId: bookId,
    name: item?.name ?? "",
    img: item?.img || "icons/svg/book.svg",
    level: getSpellLevel(item),
    sort: getItemSort(item),
    itemData: getSpellItemData(item, bookId)
  };
}

function normalizeKnownSpellEntry(entry, bookId) {
  if (!entry || typeof entry !== "object") return null;
  const id = normalizeId(entry.id) || `known-${createNasId()}`;
  const spellbookId = normalizeId(entry.spellbookId) || bookId;
  return {
    id,
    sourceItemId: normalizeId(entry.sourceItemId),
    sourceUuid: normalizeId(entry.sourceUuid),
    spellbookId,
    name: normalizeId(entry.name),
    img: entry.img || "icons/svg/book.svg",
    level: Number.isInteger(Number(entry.level)) ? Number(entry.level) : 99,
    sort: Number.isFinite(Number(entry.sort)) ? Number(entry.sort) : 0,
    itemData: entry.itemData && typeof entry.itemData === "object" ? clonePlainData(entry.itemData) : {}
  };
}

function normalizeKnownSpellbook(book, bookId) {
  const knownSpells = Array.isArray(book?.knownSpells)
    ? book.knownSpells
      .map((entry) => normalizeKnownSpellEntry(entry, bookId))
      .filter(Boolean)
    : [];

  return {
    initialized: book?.initialized === true,
    importedAtWorldTime: book?.importedAtWorldTime ?? null,
    importedAtRealTime: book?.importedAtRealTime ?? null,
    userId: normalizeId(book?.userId),
    excludedSourceIds: [...new Set((book?.excludedSourceIds ?? []).map(normalizeId).filter(Boolean))],
    knownSpells
  };
}

function normalizeKnownSpellbooksFlag(flag) {
  const books = {};
  const rawBooks = flag?.books && typeof flag.books === "object" ? flag.books : {};

  for (const [bookId, book] of Object.entries(rawBooks)) {
    const normalizedBookId = normalizeId(bookId);
    if (!normalizedBookId) continue;
    books[normalizedBookId] = normalizeKnownSpellbook(book, normalizedBookId);
  }

  return {
    version: SPELLBOOK_KNOWN_SPELLS_VERSION,
    books
  };
}

async function setKnownSpellbooksFlag(actor, flag) {
  if (!actor || typeof actor.setFlag !== "function") return;
  await actor.setFlag(MODULE.ID, SPELLBOOK_KNOWN_SPELLS_FLAG, normalizeKnownSpellbooksFlag(flag));
}

export function getKnownSpellbooksFlag(actor) {
  return normalizeKnownSpellbooksFlag(actor?.getFlag?.(MODULE.ID, SPELLBOOK_KNOWN_SPELLS_FLAG));
}

export function getKnownSpellbook(actor, bookId) {
  const normalizedBookId = normalizeId(bookId);
  if (!normalizedBookId) return null;
  return getKnownSpellbooksFlag(actor).books[normalizedBookId] ?? null;
}

export function isKnownSpellbookInitialized(actor, bookId) {
  return getKnownSpellbook(actor, bookId)?.initialized === true;
}

export function getKnownSpells(actor, bookId) {
  return getKnownSpellbook(actor, bookId)?.knownSpells ?? [];
}

export function getCurrentSpellItemsForBook(actor, bookId) {
  const normalizedBookId = normalizeId(bookId);
  return sortSpellItems(Array.from(actor?.items ?? [])
    .filter((item) => (
      item?.type === "spell"
      && normalizeId(item.system?.spellbook) === normalizedBookId
      && !isGeneratedPreparedSpellItem(item)
    )));
}

function possibleReplacement(item, entry) {
  if (entry.sourceUuid && item._stats?.duplicateSource === entry.sourceUuid) return true;
  const oldOrigin = entry.itemData?._stats?.compendiumSource || entry.itemData?.flags?.core?.sourceId;
  const newOrigin = item._stats?.compendiumSource || item.flags?.core?.sourceId;
  if (oldOrigin?.startsWith("Compendium.") && oldOrigin === newOrigin) return true;
  return !!entry.name && entry.name.trim().toLowerCase() === item.name?.trim().toLowerCase()
    && entry.level === getSpellLevel(item);
}

export function getKnownSpellImportPlan(actor, bookId, known = getKnownSpells(actor, bookId)) {
  const items = getCurrentSpellItemsForBook(actor, bookId);
  const excluded = isVariantsOnlyMode() ? getKnownSpellbook(actor, bookId)?.excludedSourceIds ?? [] : [];
  const liveIds = new Set(items.map(item => item.id));
  const missing = known.filter(entry => !liveIds.has(entry.sourceItemId));
  const bySource = new Map(known.map(entry => [entry.sourceItemId, entry]));
  const additions = [], review = [];
  for (const item of items) {
    if (excluded.includes(item.id)) continue;
    const existing = bySource.get(item.id);
    const candidates = missing.filter(entry => possibleReplacement(item, entry));
    if (candidates.length) review.push({ item, existing, candidates });
    else if (!existing) additions.push(item);
  }
  return { additions, review };
}

export function countMissingKnownSpellImports(actor, bookId) {
  const { additions, review } = getKnownSpellImportPlan(actor, bookId);
  return additions.length + review.filter(choice => !choice.existing).length;
}

function spellDefinition(data) {
  if (!data?.system || data.type !== "spell" || !data.name) return null;
  const { _id, _stats, ownership, folder, sort, ...definition } = data;
  definition.compendiumSource = _stats?.compendiumSource || data.flags?.core?.sourceId || null;
  const { value, max, ...preparation } = data.system.preparation ?? {};
  definition.system = { ...data.system, preparation };
  return JSON.stringify(definition, (_key, obj) => {
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) return obj;
    return Object.fromEntries(Object.keys(obj).sort().map(key => [key, obj[key]]));
  });
}

function exactReplacement(actor, bookId) {
  const { review } = getKnownSpellImportPlan(actor, bookId);
  const definitions = new Map(), pairs = [], matches = new Map();
  for (const choice of review) {
    const definition = spellDefinition(choice.item.toObject());
    if (!definition) continue;
    const exact = choice.candidates.filter(entry => {
      if (!definitions.has(entry.id)) definitions.set(entry.id, spellDefinition(entry.itemData));
      return definitions.get(entry.id) === definition;
    });
    for (const entry of exact) matches.set(entry.id, (matches.get(entry.id) ?? 0) + 1);
    if (exact.length === 1) pairs.push({ choice, entry: exact[0] });
  }
  return pairs.find(({ choice, entry }) => {
    if (matches.get(entry.id) !== 1 || actor.items.has(entry.sourceItemId)) return false;
    if (!choice.existing) return true;
    if (!entry.sourceUuid || choice.item._stats?.duplicateSource !== entry.sourceUuid) return false;
    const inscriptions = actor.getFlag(MODULE.ID, SPELLBOOK_PREPARED_ITEMS_FLAG)?.books?.[bookId]?.entries ?? [];
    return ![entry.id, choice.existing.id].every(id => inscriptions.some(i => i.knownSpellId === id));
  });
}

export async function useExactSpellReplacements(actor, bookId, deleted = []) {
  const enabled = () => actor?.isOwner === true && getEligibleSpellbookIds(actor).includes(bookId)
    && isSpellbookPreparedVariantSupportEnabled() && isSpellbookManagementEnabled(actor, bookId);
  const book = actor?.getFlag(MODULE.ID, SPELLBOOK_KNOWN_SPELLS_FLAG)?.books?.[bookId];
  if (!book?.knownSpells?.length || !enabled()) return [];
  const removed = new Map(deleted.map(item => [item.id, item]));
  let changed = false;
  const known = book.knownSpells.map(entry => {
    const item = removed.get(entry.sourceItemId);
    if (!item || actor.items.has(item.id)) return entry;
    const latest = createKnownSpellEntry(item, bookId, entry.id);
    if (spellDefinition(entry.itemData) === spellDefinition(latest.itemData)) return entry;
    changed = true;
    return latest;
  });
  if (changed) await actor.update({ [`flags.${MODULE.ID}.${SPELLBOOK_KNOWN_SPELLS_FLAG}.books.${bookId}.knownSpells`]: known });
  const used = [];
  while (enabled()) {
    const pair = exactReplacement(actor, bookId);
    if (!pair) break;
    await reconnectKnownSpell(actor, bookId, pair.choice, pair.entry);
    used.push(pair.choice.item.name);
  }
  return used;
}

export const nativeKnownSpellId = itemId => `native-${itemId}`;

export function getVariantSources(actor, bookId) {
  const saved = getKnownSpells(actor, bookId);
  const ids = new Set(saved.map(entry => entry.sourceItemId));
  return [...saved, ...getCurrentSpellItemsForBook(actor, bookId)
    .filter(item => !ids.has(item.id))
    .map(item => ({ id: nativeKnownSpellId(item.id), sourceItemId: item.id, sourceUuid: item.uuid,
      name: item.name, level: item.system.level, spellbookId: bookId }))];
}

export async function rememberVariantSources(actor, bookId, usedSources) {
  const flag = getKnownSpellbooksFlag(actor);
  const book = normalizeKnownSpellbook(flag.books[bookId], bookId);
  const ids = new Set(book.knownSpells.map(entry => entry.id));
  const additions = usedSources.filter(entry => !ids.has(entry.id))
    .map(entry => createKnownSpellEntry(actor.items.get(entry.sourceItemId), bookId, entry.id));
  if (!additions.length) return;
  flag.books[bookId] = { ...book, initialized: true, knownSpells: [...book.knownSpells, ...additions] };
  await setKnownSpellbooksFlag(actor, flag);
}

export async function initializeKnownSpellbook(actor, bookId, { importCurrent = false } = {}) {
  const normalizedBookId = normalizeId(bookId);
  if (!normalizedBookId) return null;
  if (importCurrent) return (await importMissingKnownSpells(actor, normalizedBookId)).book;

  const flag = getKnownSpellbooksFlag(actor);
  const existing = normalizeKnownSpellbook(flag.books[normalizedBookId], normalizedBookId);
  const metadata = nowMetadata();
  flag.books[normalizedBookId] = {
    ...existing,
    ...metadata,
    initialized: true
  };

  await setKnownSpellbooksFlag(actor, flag);
  return flag.books[normalizedBookId];
}

export async function importMissingKnownSpells(actor, bookId, decision = null) {
  const normalizedBookId = normalizeId(bookId);
  if (!normalizedBookId) return { added: 0, book: null };

  const stored = actor.getFlag(MODULE.ID, SPELLBOOK_KNOWN_SPELLS_FLAG);
  const savedBook = stored?.books?.[normalizedBookId];
  const existing = normalizeKnownSpellbook(savedBook, normalizedBookId);
  const { additions, review } = getKnownSpellImportPlan(actor, normalizedBookId, existing.knownSpells);
  let imports = additions;
  if (decision) {
    const match = review.find(choice => choice.item.id === decision.itemId);
    const stale = match?.candidates.find(entry => entry.id === decision.knownSpellId);
    if (!match || (decision.separate ? match.existing : !stale)) {
      throw new Error(localizePreparation("reimport.changed", "These spells have changed. Review the current entries and try again."));
    }
    if (!decision.separate) {
      await reconnectKnownSpell(actor, normalizedBookId, match, stale);
      return { added: 0, book: getKnownSpellbook(actor, normalizedBookId) };
    }
    imports = [match.item];
  }
  if (existing.initialized && !imports.length) return { added: 0, book: existing };
  const missingEntries = imports.map(item => createKnownSpellEntry(item, normalizedBookId));

  const metadata = existing.initialized ? {} : nowMetadata();
  const updatedBook = {
    ...savedBook,
    ...metadata,
    initialized: true,
    excludedSourceIds: existing.excludedSourceIds.filter(id => !imports.some(item => item.id === id)),
    knownSpells: [...(Array.isArray(savedBook?.knownSpells) ? savedBook.knownSpells : []), ...missingEntries]
  };
  await actor.setFlag(MODULE.ID, SPELLBOOK_KNOWN_SPELLS_FLAG, {
    version: SPELLBOOK_KNOWN_SPELLS_VERSION, ...stored, books: { ...stored?.books, [normalizedBookId]: updatedBook }
  });
  return { added: missingEntries.length, book: updatedBook };
}

async function reconnectKnownSpell(actor, bookId, { item, existing }, stale) {
  const keptId = existing?.id ?? stale.id;
  const linked = createKnownSpellEntry(item, bookId, keptId);
  const book = actor.getFlag(MODULE.ID, SPELLBOOK_KNOWN_SPELLS_FLAG).books[bookId];
  const known = book.knownSpells.filter(entry => entry.id !== stale.id || keptId === stale.id)
    .map(entry => entry.id === keptId ? linked : entry);
  const update = { [`flags.${MODULE.ID}.${SPELLBOOK_KNOWN_SPELLS_FLAG}.books.${bookId}.knownSpells`]: known };
  const prepared = actor.getFlag(MODULE.ID, SPELLBOOK_PREPARED_ITEMS_FLAG)?.books?.[bookId];
  if (existing && prepared?.entries?.some(entry => entry.knownSpellId === stale.id)) {
    update[`flags.${MODULE.ID}.${SPELLBOOK_PREPARED_ITEMS_FLAG}.books.${bookId}.entries`] =
      prepared.entries.map(entry => entry.knownSpellId === stale.id ? { ...entry, knownSpellId: keptId } : entry);
  }

  const copies = getGeneratedPreparedSpellItems(actor, bookId);
  const oldCopies = copies.filter(copy => getGeneratedPreparedSpellItemFlag(copy).knownSpellId === stale.id);
  const items = oldCopies.map(copy => {
    const flag = getGeneratedPreparedSpellItemFlag(copy);
    const link = { knownSpellId: keptId, sourceItemId: item.id, sourceUuid: item.uuid };
    if (!flag.variant || flag.variant === "base") link.preparedEntryId = getBasePreparedEntryId(keptId);
    const change = { _id: copy.id, flags: { [MODULE.ID]: { [SPELLBOOK_PREPARED_ITEM_FLAG]: link } } };
    const { materials, components } = linked.itemData.system;
    if (materials) change["system.materials"] = materials;
    for (const key of ["material", "focus", "divineFocus"]) {
      if (components?.[key] !== undefined) change[`system.components.${key}`] = components[key];
    }
    return change;
  });

  const isLegacyBase = copy => (getGeneratedPreparedSpellItemFlag(copy).variant || "base") === "base" && !isRegularBasePreparation(copy);
  const oldBase = oldCopies.find(isLegacyBase);
  const hadBase = existing && copies.some(copy => getGeneratedPreparedSpellItemFlag(copy).knownSpellId === existing.id && isLegacyBase(copy));
  const native = item.system.preparation;
  if (!isVariantsOnlyMode() && oldBase && !hadBase && !item.system.atWill && (native?.max || native?.value) && isSpellbookPreparedItemsManaged(actor, bookId)) {
    const previous = oldBase.system.preparation;
    const hybrid = actor.system.attributes.spells.spellbooks[bookId].spellPreparationMode === "hybrid";
    const combine = (a, b) => hybrid ? Math.min(1, a + b) : a + b;
    items.find(change => change._id === oldBase.id).system = { preparation: {
      max: combine(previous.max, native.max), value: combine(previous.value, native.value)
    } };
    items.push({ _id: item.id, system: { preparation: { max: 0, value: 0 } } });
  }
  retargetSpellSpecialization(actor, stale, item, items);
  if (items.length) update.items = items;
  await actor.update(update, { nasSpellbookReplacement: { bookId, itemId: item.id, knownSpellId: stale.id } });
}

export async function restoreExcludedSources(actor, bookId) {
  const flag = getKnownSpellbooksFlag(actor);
  const book = flag.books[bookId];
  if (!book?.excludedSourceIds.length) return;
  book.excludedSourceIds = [];
  await setKnownSpellbooksFlag(actor, flag);
}

export async function removeKnownSpell(actor, bookId, knownSpellId, { excludeSourceId } = {}) {
  const normalizedBookId = normalizeId(bookId);
  const normalizedKnownSpellId = normalizeId(knownSpellId);
  if (!normalizedBookId || !normalizedKnownSpellId) return false;

  const flag = getKnownSpellbooksFlag(actor);
  const existing = normalizeKnownSpellbook(flag.books[normalizedBookId], normalizedBookId);
  const nextKnownSpells = existing.knownSpells.filter((entry) => entry.id !== normalizedKnownSpellId);
  if (nextKnownSpells.length === existing.knownSpells.length && !excludeSourceId) return false;

  flag.books[normalizedBookId] = {
    ...existing,
    initialized: existing.initialized || !excludeSourceId,
    excludedSourceIds: [...new Set([...existing.excludedSourceIds, ...(excludeSourceId ? [excludeSourceId] : [])])],
    knownSpells: nextKnownSpells
  };

  await setKnownSpellbooksFlag(actor, flag);
  return true;
}

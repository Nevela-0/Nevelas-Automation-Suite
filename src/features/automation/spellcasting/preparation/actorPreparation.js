import { clonePlainData } from "../../../../common/foundryCompat.js";
import { localizePreparation, spellbookText as t } from "./i18n.js";
import { getEligibleSpellbookIds } from "./eligibility.js";
import {
  getKnownSpellImportPlan,
  getCurrentSpellItemsForBook,
  getKnownSpells,
  getKnownSpellbook,
  getVariantSources,
  rememberVariantSources,
  importMissingKnownSpells,
  initializeKnownSpellbook,
  isKnownSpellbookInitialized,
  removeKnownSpell,
  restoreExcludedSources
} from "./knownSpells.js";
import {
  addPreparedSpellVariant,
  getCastingItemsForPreparation,
  getGeneratedPreparedCount,
  isRegularBasePreparation,
  getSpentPreparationCount,
  getPreparedEntriesForKnownSpells,
  getSourceItemForKnownSpell,
  isSpellbookPreparedItemsManaged,
  removePreparedSpellVariant,
  removePreparedSpellVariantsForKnown,
  reducePreparationItems,
  syncGeneratedPreparedSpellItems,
  updatePreparedSpellVariant
} from "./preparedItems.js";
import {
  calculatePreparedSlotLevel,
  getMetamagicSummary,
  getPreparedMetamagicChoices,
  normalizeMetamagicSelections
} from "./metamagicInscription.js";
import { allocatePreparationCopies, canUseRegularPreparationSlots, getSpellbookLevelPreparationCaps } from "./slotAvailability.js";
import { completeSpellbookPreparation, isSpellbookPreparationPending } from "./flags.js";
import { getSpellbookPreferences, isSpellbookManagementEnabled } from "./preferences.js";
import { isSpellbookPreparedVariantSupportEnabled, isVariantsOnlyMode } from "./settings.js";


const id = (value) => `${value ?? ""}`.trim();
const spellbook = (actor, bookId) => actor?.system?.attributes?.spells?.spellbooks?.[bookId];
const integer = (value) => Math.max(0, Math.trunc(Number(value) || 0));
const sourcesForBook = (actor, bookId) => isVariantsOnlyMode() ? getVariantSources(actor, bookId) : getKnownSpells(actor, bookId);
const levelLabel = (level) => globalThis.pf1?.config?.spellLevels?.[level]
  ?? (level === 0 ? t("Cantrips") : t("Level {level}", {level}));

function requireBook(actor, bookId, { writable = false } = {}) {
  if (!getEligibleSpellbookIds(actor).includes(id(bookId))) throw new Error(t("Choose an active prepared or hybrid spellbook."));
  if (writable && actor.isOwner !== true) throw new Error(t("You do not have permission to change this actor's spellbook."));
  return spellbook(actor, id(bookId));
}

function preparationCount(item, mode) {
  return mode === "hybrid" ? (Number(item?.system?.preparation?.value) > 0 ? 1 : 0)
    : integer(item?.system?.preparation?.max);
}

function draftValue(draft, spell) {
  if (draft?.has?.(spell.id)) return draft.get(spell.id);
  if (draft && Object.prototype.hasOwnProperty.call(draft, spell.id)) return draft[spell.id];
  return spell.prepared ?? 0;
}

function makeSpell(actor, bookId, known, entry, mode, managed) {
  const live = getSourceItemForKnownSpell(actor, bookId, known);
  const source = live ?? known.itemData ?? known;
  const candidateLevel = Number(source.system?.level ?? known.level);
  const originalLevel = Number.isInteger(candidateLevel) && candidateLevel >= 0 && candidateLevel <= 9 ? candidateLevel : 0;
  const isVariant = entry.variant === "custom";
  const selections = isVariant ? normalizeMetamagicSelections(entry.metamagic, { originalLevel, sourceItem: source }) : [];
  const level = isVariant ? calculatePreparedSlotLevel(originalLevel, selections) : originalLevel;
  const atWill = source.system?.atWill === true;
  const preparations = getCastingItemsForPreparation(actor, bookId, entry, live, managed);
  const legacyBase = !isVariant && preparations.find(item => item !== live && !isRegularBasePreparation(item));
  const total = !live || atWill ? 0 : preparations.reduce((sum, item) =>
    sum + (managed ? getGeneratedPreparedCount(item, mode) : preparationCount(item, mode)), 0);
  const prepared = mode === "hybrid" ? Math.min(total, 1) : total;
  const domain = source.isDomain === true || source.system?.domain === true;
  const regularEligible = domain && canUseRegularPreparationSlots(spellbook(actor, bookId), source);
  const schoolKey = source.system?.school ?? known.school ?? "";
  const school = globalThis.pf1?.config?.spellSchools?.[schoolKey] ?? schoolKey;
  const rawCost = Number(source.slotCost ?? source.system?.slotCost ?? 1);
  const preparedEntry = {
    ...clonePlainData(entry),
    originalSpellLevel: originalLevel,
    preparedSlotLevel: level,
    metamagic: selections
  };
  return {
    id: entry.id,
    knownSpellId: known.id,
    sourceItemId: known.sourceItemId,
    name: live?.name || source.name || known.name || t("Unknown spell"),
    img: live?.img || source.img || known.img || "icons/svg/book.svg",
    school: typeof school === "string" ? school : id(school?.label ?? schoolKey),
    level,
    originalLevel,
    originalSpellLevel: originalLevel,
    preparedSlotLevel: level,
    prepared,
    count: prepared,
    slotCost: Number.isFinite(rawCost) ? Math.max(0, rawCost) : 1,
    domain, regularEligible,
    spent: mode === "prepared" ? preparations.reduce((sum, item) => sum + getSpentPreparationCount(item), 0) : 0,
    atWill,
    missing: !live,
    isVariant,
    legacyBaseId: legacyBase?.id,
    nativeDomainCount: domain && !isVariant ? Math.min(prepared, preparations.filter(item => !isRegularBasePreparation(item))
      .reduce((sum, item) => sum + preparationCount(item, mode), 0)) : 0,
    suffix: entry.suffix ?? "",
    metamagic: getMetamagicSummary(selections),
    metamagicSelections: selections,
    preparedEntry
  };
}

export function rebuildActorDraftSpell(actor, bookId, spell, entry) {
  const known = sourcesForBook(actor, bookId).find(candidate => candidate.id === spell.knownSpellId);
  if (!known) return null;
  const book = spellbook(actor, bookId);
  return makeSpell(actor, bookId, known, entry, book?.spellPreparationMode, isSpellbookPreparedItemsManaged(actor, bookId));
}

function metadataSnapshot(actor, bookId, known, entries) {
  return JSON.stringify({
    mode: spellbook(actor, bookId)?.spellPreparationMode,
    variantsOnly: isVariantsOnlyMode(),
    preferences: getSpellbookPreferences(actor, bookId),
    known: known.map((entry) => ({ id: entry.id, sourceItemId: entry.sourceItemId, level: entry.level })),
    entries,
    sources: known.map((entry) => {
      const source = getSourceItemForKnownSpell(actor, bookId, entry);
      return source ? { id: source.id, level: source.system?.level, domain: source.isDomain === true || source.system?.domain === true,
        atWill: source.system?.atWill === true, slotCost: source.slotCost ?? source.system?.slotCost ?? 1 } : null;
    })
  });
}

export function getActorSpellbookChoices(actor) {
  return getEligibleSpellbookIds(actor).map((bookId) => {
    const book = spellbook(actor, bookId);
    return { id: bookId, label: book.name || book.label || bookId, mode: book.spellPreparationMode };
  });
}

export function loadActorSpellbook(actor, bookId, { draft } = {}) {
  const normalizedBookId = id(bookId);
  const book = requireBook(actor, normalizedBookId);
  const mode = book.spellPreparationMode;
  const variantsOnly = isVariantsOnlyMode();
  const initialized = variantsOnly || isKnownSpellbookInitialized(actor, normalizedBookId);
  const known = initialized ? sourcesForBook(actor, normalizedBookId) : [];
  const imports = getKnownSpellImportPlan(actor, normalizedBookId, initialized && !variantsOnly ? known : undefined);
  const entries = getPreparedEntriesForKnownSpells(actor, normalizedBookId, known);
  const knownById = new Map(known.map((entry) => [entry.id, entry]));
  const catalogued = new Set(known.map(entry => entry.sourceItemId));
  const reservations = new Map();
  if (!variantsOnly) for (const item of getCurrentSpellItemsForBook(actor, normalizedBookId)) {
    if (catalogued.has(item.id) || item.system.atWill) continue;
    const level = item.system.level;
    const used = reservations.get(level) ?? { normalReserved: 0, domainReserved: 0 };
    const pool = item.isDomain || item.system.domain ? "domainReserved" : "normalReserved";
    used[pool] += preparationCount(item, mode) * Math.max(0, Number(item.slotCost ?? item.system.slotCost ?? 1));
    reservations.set(level, used);
  }
  const managed = isSpellbookPreparedItemsManaged(actor, normalizedBookId);
  const allSpells = entries.map((entry) => makeSpell(actor, normalizedBookId, knownById.get(entry.knownSpellId), entry, mode, managed));
  const excluded = new Set(variantsOnly ? getKnownSpellbook(actor, bookId)?.excludedSourceIds : []);
  const spells = excluded.size ? allSpells.filter(spell => !excluded.has(spell.sourceItemId)) : allSpells;
  if (draft) for (const spell of spells) {
    const value = Number(draftValue(draft, spell));
    spell.prepared = mode === "hybrid" ? (value > 0 ? 1 : 0) : integer(value);
    spell.count = spell.prepared;
  }
  return {
    key: "actor",
    label: actor.name || "Actor spellbook",
    actorId: id(actor.id),
    actorUuid: id(actor.uuid),
    bookId: normalizedBookId,
    actorName: actor.name || "Actor",
    bookName: book.name || book.label || normalizedBookId,
    castingMode: mode === "hybrid" ? t("Arcanist") : t("Prepared"),
    mode,
    initialized,
    variantsOnly,
    needsNativeTransfer: variantsOnly && allSpells.some(spell => spell.legacyBaseId),
    nativePreparations: variantsOnly ? allSpells.filter(spell => !spell.isVariant) : [],
    excludedSourceCount: allSpells.filter(spell => !spell.isVariant && excluded.has(spell.sourceItemId)).length,
    knownSpellCount: known.length,
    managed,
    preferences: getSpellbookPreferences(actor, normalizedBookId),
    pending: !variantsOnly && isSpellbookPreparationPending(actor, normalizedBookId),
    importableSpellCount: variantsOnly ? 0 : imports.additions.length,
    reimportChoices: imports.review.map(({ item, existing, candidates }) => ({
      itemId: item.id, name: item.name, alreadyImported: Boolean(existing),
      candidates: candidates.map(entry => ({ id: entry.id, name: entry.name, sourceItemId: entry.sourceItemId }))
    })),
    levels: Array.from({ length: 10 }, (_, level) => {
      const caps = getSpellbookLevelPreparationCaps(book, level);
      return { level, label: levelLabel(level), normalCap: caps.normal, domainCap: caps.domain, ...reservations.get(level),
        normalAvailability: caps.normalAvailability, domainAvailability: caps.domainAvailability };
    }),
    spells,
    metadataSnapshot: metadataSnapshot(actor, normalizedBookId, known, entries),
    removedEntryIds: [],
    removedKnownSpellIds: [],
    sourceDeletions: {}
  };
}

export const draftMetadata = fixture => JSON.stringify({
  entries: (fixture.spells ?? []).map(spell => ({ id: spell.id, entry: spell.preparedEntry })).sort((a, b) => a.id.localeCompare(b.id)),
  removedEntries: [...(fixture.removedEntryIds ?? [])].sort(), removedKnown: [...(fixture.removedKnownSpellIds ?? [])].sort(),
  sourceDeletions: Object.entries(fixture.sourceDeletions ?? {}).sort()
});

export function getActorPreparationValidation(fixture, draft, baseline) {
  const errors = [...(fixture.refreshConflicts ?? [])];
  if (fixture.unavailableReason) errors.unshift(fixture.unavailableReason);
  if (!fixture.initialized) errors.push(t("Choose Copy spells from sheet or Start empty on the inside cover before preparing spells."));
  const levels = (fixture.levels ?? []).map((level) => ({ ...level, normalUsed: level.normalReserved ?? 0, domainUsed: level.domainReserved ?? 0, overLimit: false }));
  const byLevel = new Map(levels.map((level) => [level.level, level]));
  const counts = new Map();
  const domainCopies = new Map();
  let unavailablePoolErrors = 0;
  const spells = fixture.spells ?? [];
  const fixed = fixture.variantsOnly ? fixture.nativePreparations ?? spells.filter(s => !s.isVariant) : [];
  const editable = spells.filter(s => !fixture.variantsOnly || s.isVariant);
  for (const spell of [...fixed, ...editable.filter(s => !s.regularEligible), ...editable.filter(s => s.regularEligible)]) {
    if (counts.has(spell.id)) errors.push(t("Duplicate prepared entry: {id}.", {id: spell.id}));
    const native = fixture.variantsOnly && !spell.isVariant;
    const raw = Number(native ? spell.prepared : draftValue(draft, spell));
    if (!Number.isFinite(raw) || raw < 0 || !Number.isInteger(raw)) errors.push(t("{name}: preparation must be a non-negative whole number.", {name: spell.name}));
    const count = fixture.mode === "hybrid" ? (raw > 0 ? 1 : 0) : integer(raw);
    counts.set(spell.id, count);
    if (count < spell.spent) errors.push(t("{name}: spent preparations cannot be replaced before resting.", {name: spell.name}));
    if (count > 0 && spell.missing) errors.push(t("{name}: the original spell is missing.", {name: spell.name}));
    if (count > 0 && spell.atWill) errors.push(t("{name}: at-will spells do not use prepared copies.", {name: spell.name}));
    const level = byLevel.get(spell.level);
    if (!level && count > 0) errors.push(t("{name}: invalid prepared spell level.", {name: spell.name}));
    if (level && count > 0) {
      const special = spell.domain && (!spell.regularEligible || level.domainCap > 0);
      const availability = special ? level.domainAvailability : level.normalAvailability;
      const cap = special ? level.domainCap : level.normalCap;
      const unavailable = availability
        ? availability.unavailable === true || availability.state === "unavailable"
        : cap !== null && cap !== undefined && Number(cap) <= 0;
      if (unavailable) {
        const warning = availability?.reason === "lowAbilityScore" ? t("Casting ability too low")
          : spell.domain ? t("No domain capacity") : t("Level unavailable");
        errors.push(`${spell.name}: ${warning}.`);
        if (cap === 0 && spell.slotCost > 0) unavailablePoolErrors++;
      }
    }
    if (level && !spell.missing && !spell.atWill) {
      if (native) {
        const special = spell.nativeDomainCount;
        domainCopies.set(spell.id, special);
        level.domainUsed += special * spell.slotCost;
        level.normalUsed += (count - special) * spell.slotCost;
      } else domainCopies.set(spell.id, allocatePreparationCopies(level, spell, count));
    }
  }
  const entryErrors = [...errors];
  const overages = [];
  for (const level of levels) {
    for (const pool of ["normal", "domain"]) {
      const cap = level[`${pool}Cap`];
      if (cap !== null && level[`${pool}Used`] > cap) {
        level.overLimit = true;
        overages.push({ level: level.level, label: level.label, pool, excess: level[`${pool}Used`] - cap });
        errors.push(t("{level}: {pool} preparation exceeds {cap} slots.", {level: level.label, pool: t(pool), cap}));
      }
    }
  }
  let canSaveReductions = false;
  if (overages.length && baseline && entryErrors.length === unavailablePoolErrors
    && spells.every(spell => counts.get(spell.id) <= baseline.savedCounts.get(spell.id))
    && spells.some(spell => counts.get(spell.id) < baseline.savedCounts.get(spell.id))
    && draftMetadata(fixture) === baseline.savedMetadata) {
    const saved = getActorPreparationValidation(fixture, baseline.savedCounts);
    canSaveReductions = overages.every(({ level, pool, excess }) => saved.overages.some(old =>
      old.level === level && old.pool === pool && old.excess >= excess));
  }
  return { valid: errors.length === 0, overLimit: overages.length > 0, errors, entryErrors, overages, canSaveReductions,
    levels, counts, domainCopies, totals: new Map(levels.map((level) => [level.level, { normal: level.normalUsed, domain: level.domainUsed }])) };
}

function stagedFixture(actor, bookId, fixture, fresh) {
  const known = sourcesForBook(actor, bookId);
  const knownById = new Map(known.map((entry) => [entry.id, entry]));
  const current = new Map(fresh.spells.map((spell) => [spell.id, spell]));
  const removedKnown = new Set(fixture.removedKnownSpellIds ?? []);
  const removedEntries = new Set(fixture.removedEntryIds ?? []);
  const sourceDeletions = fixture.sourceDeletions ?? {};
  for (const [knownId, itemId] of Object.entries(sourceDeletions)) {
    const source = getSourceItemForKnownSpell(actor, bookId, knownById.get(knownId));
    if (fresh.variantsOnly || !removedKnown.has(knownId) || !source || source.id !== itemId
      || known.some(other => other.id !== knownId && other.sourceItemId === itemId)) {
      throw new Error(localizePreparation("removal.sourceChanged", "The actor spell has changed. Discard changes and select it again before deleting it."));
    }
  }
  for (const knownId of removedKnown) if (!knownById.has(knownId)) throw new Error(t("Your known spells have changed. Reopen the spellbook before preparing spells."));
  const spells = (fixture.spells ?? []).filter((spell) => !removedKnown.has(spell.knownSpellId) && !removedEntries.has(spell.id)).map((spell) => {
    const entry = clonePlainData(spell.preparedEntry);
    const knownSpell = knownById.get(spell.knownSpellId);
    const existing = current.get(spell.id);
    if (!knownSpell || entry.id !== spell.id || entry.knownSpellId !== knownSpell.id
      || (!existing && (!spell.id.startsWith("draft-") || entry.variant !== "custom"))
      || (existing && existing.isVariant !== (entry.variant === "custom"))) {
      throw new Error(t("Your prepared spells have changed. Reopen the spellbook before preparing spells."));
    }
    const staged = makeSpell(actor, bookId, knownSpell, entry, fresh.mode, fresh.managed);
    if (!fresh.variantsOnly || staged.isVariant) staged.prepared = spell.prepared;
    if (fresh.variantsOnly && staged.isVariant && !existing && !staged.metamagicSelections.length) {
      throw new Error(game.i18n.localize("NAS.spellbookPreparation.variantsOnly.selectFeat"));
    }
    if (staged.isVariant && JSON.stringify(existing?.preparedEntry?.metamagic ?? []) !== JSON.stringify(staged.metamagicSelections)) {
      const source = getSourceItemForKnownSpell(actor, bookId, knownSpell);
      const choices = getPreparedMetamagicChoices(actor, source, staged.preparedEntry);
      for (const selected of staged.metamagicSelections) {
        const choice = choices.find((candidate) => candidate.key === selected.key);
        if (!choice || choice.invalid) throw new Error(t("{name}: that metamagic selection is no longer available.", {name: spell.name}));
      }
    }
    return staged;
  });
  const included = new Map(spells.map((spell) => [spell.id, spell]));
  for (const spell of fresh.spells) {
    const replacement = included.get(spell.id);
    const retainedNative = fresh.variantsOnly && !spell.isVariant && removedKnown.has(spell.knownSpellId);
    if (spell.spent && !retainedNative && (!replacement || replacement.level !== spell.level
      || JSON.stringify(replacement.metamagicSelections) !== JSON.stringify(spell.metamagicSelections))) {
      throw new Error(t("{name}: spent preparations cannot be replaced before resting.", {name: spell.name}));
    }
    if (!included.has(spell.id) && !removedKnown.has(spell.knownSpellId) && !removedEntries.has(spell.id)) {
      throw new Error(t("A spell is missing from your preparation. Reopen the spellbook before preparing spells."));
    }
    if (removedEntries.has(spell.id) && !spell.isVariant && !removedKnown.has(spell.knownSpellId)) {
      throw new Error(localizePreparation("removal.useOriginalRow", "Use Remove on the original spell’s row."));
    }
  }
  return { ...fresh, spells, sourceDeletions, removedEntryIds: [...removedEntries], removedKnownSpellIds: [...removedKnown] };
}

export async function applyActorPreparation(actor, bookId, fixture, draft) {
  const normalizedBookId = id(bookId);
  requireBook(actor, normalizedBookId, { writable: true });
  if (!isSpellbookPreparedVariantSupportEnabled() || Boolean(fixture.variantsOnly) !== isVariantsOnlyMode()) throw new Error(t("Full spellbook preparation is off in module settings. Your unsaved changes are still here."));
  if (!isSpellbookManagementEnabled(actor, normalizedBookId)) throw new Error(t("Turn on Use NAS for this spellbook and save its options before preparing spells."));
  if (fixture.actorId !== id(actor.id) || fixture.actorUuid !== id(actor.uuid) || fixture.bookId !== normalizedBookId) {
    throw new Error(t("This preparation belongs to a different actor or spellbook."));
  }
  if (fixture.unavailableReason || fixture.refreshConflicts?.length) {
    const validation = getActorPreparationValidation(fixture, draft);
    const error = new Error(validation.errors.join("\n"));
    error.validation = validation;
    throw error;
  }
  const fresh = loadActorSpellbook(actor, normalizedBookId);
  if (fixture.metadataSnapshot !== fresh.metadataSnapshot) throw new Error(t("The spellbook changed. Reopen it before preparing spells."));
  const staged = stagedFixture(actor, normalizedBookId, fixture, fresh);
  const validation = getActorPreparationValidation(staged, draft, {
    savedCounts: new Map(fresh.spells.map(spell => [spell.id, spell.prepared])), savedMetadata: draftMetadata(fresh)
  });
  if (validation.canSaveReductions) {
    const previous = new Map(fixture.spells.map(spell => [spell.id, spell.prepared]));
    if (fresh.spells.some(spell => validation.counts.get(spell.id) < spell.prepared && previous.get(spell.id) !== spell.prepared)) {
      throw new Error(t("The spellbook changed. Reopen it before preparing spells."));
    }
    const updated = await reducePreparationItems(actor, normalizedBookId, fresh.spells, validation.counts, fresh.mode, fresh.managed);
    return { fixture: loadActorSpellbook(actor, normalizedBookId), idMap: new Map(), reductionsOnly: true, updated, created: 0, deleted: 0 };
  }
  if (!validation.valid) {
    const error = new Error(validation.errors.join("\n"));
    error.validation = validation;
    throw error;
  }

  const known = sourcesForBook(actor, normalizedBookId);
  if (fresh.variantsOnly) {
    const variantSources = new Set(staged.spells.filter(spell => spell.isVariant).map(spell => spell.knownSpellId));
    await rememberVariantSources(actor, normalizedBookId, known.filter(entry => variantSources.has(entry.id)));
  }
  const idMap = new Map();
  for (const spell of staged.spells.filter((entry) => entry.isVariant)) {
    let entryId = spell.id;
    if (entryId.startsWith("draft-")) {
      const source = known.find((entry) => entry.id === spell.knownSpellId);
      const created = await addPreparedSpellVariant(actor, normalizedBookId, source, { suffix: spell.suffix });
      if (!created) throw new Error(t("Could not create the prepared variant."));
      entryId = created.id;
      idMap.set(spell.id, entryId);
    }
    const updated = await updatePreparedSpellVariant(actor, normalizedBookId, entryId, spell.preparedEntry);
    if (!updated) throw new Error(t("Could not update the prepared variant."));
  }
  for (const entryId of staged.removedEntryIds) {
    if (!entryId.startsWith("draft-")) await removePreparedSpellVariant(actor, normalizedBookId, entryId);
  }
  const counts = new Map([...validation.counts].map(([entryId, count]) => [idMap.get(entryId) ?? entryId, count]));
  const active = fresh.variantsOnly ? [...fresh.nativePreparations, ...staged.spells.filter(spell => spell.isVariant)] : staged.spells;
  const entries = active.map((spell) => ({ ...spell.preparedEntry, id: idMap.get(spell.id) ?? spell.id }));
  const domainCopies = new Map([...validation.domainCopies].map(([key, count]) => [idMap.get(key) ?? key, count]));
  const result = await syncGeneratedPreparedSpellItems(actor, normalizedBookId, known, entries, counts, fresh.mode, domainCopies, { variantsOnly: fresh.variantsOnly });
  for (const knownId of staged.removedKnownSpellIds) {
    const record = known.find(entry => entry.id === knownId);
    const source = getSourceItemForKnownSpell(actor, normalizedBookId, record);
    if (staged.sourceDeletions[knownId]) {
      const current = getKnownSpells(actor, normalizedBookId);
      if (isVariantsOnlyMode() || !isSpellbookPreparedVariantSupportEnabled() || !isSpellbookManagementEnabled(actor, normalizedBookId)
        || !source || source.id !== staged.sourceDeletions[knownId]
        || !current.some(entry => entry.id === knownId && entry.sourceItemId === source.id)) {
        throw new Error(localizePreparation("removal.sourceChanged", "The actor spell has changed. Discard changes and select it again before deleting it."));
      }
      await actor.deleteEmbeddedDocuments("Item", [source.id]);
    }
    await removePreparedSpellVariantsForKnown(actor, normalizedBookId, knownId);
    await removeKnownSpell(actor, normalizedBookId, knownId, { excludeSourceId: fresh.variantsOnly && source?.id });
  }
  if (!fresh.variantsOnly || fresh.needsNativeTransfer) await completeSpellbookPreparation(actor, normalizedBookId);
  if (actor.sheet?.rendered) actor.sheet.render(false);
  return { fixture: loadActorSpellbook(actor, normalizedBookId), idMap, ...result };
}

export async function importActorSpells(actor, bookId, decision = null) {
  const normalizedBookId = id(bookId);
  requireBook(actor, normalizedBookId, { writable: true });
  if (decision && (!isSpellbookPreparedVariantSupportEnabled() || (isVariantsOnlyMode() && decision.separate))) throw new Error(t("Prepare spells on the actor sheet."));
  if (!isSpellbookManagementEnabled(actor, normalizedBookId)) throw new Error(t("Turn on Use NAS for this spellbook and save its options before adding spells."));
  if (isVariantsOnlyMode() && !decision) await restoreExcludedSources(actor, normalizedBookId);
  else await importMissingKnownSpells(actor, normalizedBookId, decision);
  return loadActorSpellbook(actor, normalizedBookId);
}

export async function startEmptyActorSpellbook(actor, bookId) {
  const normalizedBookId = id(bookId);
  requireBook(actor, normalizedBookId, { writable: true });
  if (!isSpellbookManagementEnabled(actor, normalizedBookId)) throw new Error(t("Turn on Use NAS for this spellbook and save its options before adding known spells."));
  if (!isKnownSpellbookInitialized(actor, normalizedBookId)) {
    await initializeKnownSpellbook(actor, normalizedBookId, { importCurrent: false });
  }
  return loadActorSpellbook(actor, normalizedBookId);
}

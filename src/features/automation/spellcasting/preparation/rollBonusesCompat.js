import { MODULE } from "../../../../common/module.js";
import { getPreparedSourceSpell } from "./preparedItems.js";

const CKL = "ckl-roll-bonuses";
const SPECIALIZATION = "spell-specialization";

export function retargetSpellSpecialization(actor, stale, replacement, updates) {
  if (!stale.sourceItemId || actor.items.has(stale.sourceItemId)) return;
  const localUuid = `${actor.uuid}.Item.${stale.sourceItemId}`;
  const retarget = value => {
    if (value === stale.sourceItemId) return replacement.id;
    if (value === localUuid || (stale.sourceUuid && value === stale.sourceUuid)) return replacement.uuid;
    return value;
  };
  const exclusionsKey = `${SPECIALIZATION}-exclusions`;
  function retargetExclusions(value) {
    if (typeof value !== "string") return value;
    return value.split(";").map(term => {
      const key = term.trim();
      const next = retarget(key);
      return next === key ? term : term.replace(key, next);
    }).join(";");
  }

  for (const item of actor.items) {
    const flags = item.flags?.[CKL];
    const dictionary = item.system?.flags?.dictionary;
    const changes = {};
    const selected = flags?.[SPECIALIZATION];
    const nextSelection = retarget(selected);
    if (nextSelection !== selected) changes[`flags.${CKL}.${SPECIALIZATION}`] = nextSelection;
    for (const [path, value] of [
      [`flags.${CKL}.${exclusionsKey}`, flags?.[exclusionsKey]],
      [`system.flags.dictionary.${exclusionsKey}`, dictionary?.[exclusionsKey]]
    ]) {
      const next = retargetExclusions(value);
      if (next !== value) changes[path] = next;
    }
    if (!Object.keys(changes).length) continue;
    const existing = updates.find(update => update._id === item.id);
    if (existing) Object.assign(existing, changes);
    else updates.push({ _id: item.id, ...changes });
  }
}

function includeTargets(matches, sources, matchesSource) {
  const ids = new Set(matches.map(item => item.id));
  const result = [...matches];
  for (const item of sources) {
    if (ids.has(item.id) || !matchesSource(item)) continue;
    result.push(item);
    ids.add(item.id);
  }
  return result;
}

export function matchPreparedItemTargets(wrapped, item, sources, ...args) {
  const matches = wrapped(item, sources, ...args);
  const source = getPreparedSourceSpell(item);
  if (!source) return matches;
  return includeTargets(matches, sources, bonus => this._getIdsFromItem(bonus).includes(source.id));
}

export function matchPreparedActionTargets(wrapped, doc, ...args) {
  const matches = wrapped(doc, ...args);
  const action = doc?.action ?? doc?.defaultAction ?? doc;
  const source = getPreparedSourceSpell(action?.item);
  if (!source?.actions?.has(action.id)) return matches;
  const target = `${source.id}.${action.id}`;
  const sources = source.actor.itemFlags?.boolean?.[this.key]?.sources ?? [];
  return includeTargets(matches, sources, bonus => bonus.getFlag(CKL, this.key)?.includes(target));
}

export function inheritsSpellSpecialization(item) {
  const source = getPreparedSourceSpell(item);
  if (!source) return false;
  const feats = item.actor.itemFlags?.boolean?.[SPECIALIZATION]?.sources ?? [];
  function matches(value, spell) {
    const target = item.actor.items.get(value) ?? globalThis.fromUuidSync?.(value);
    return target ? target.id === spell.id : spell.name.toLowerCase().includes(String(value || "").toLowerCase());
  }
  let inherited = false;
  for (const feat of feats) {
    const value = feat.getFlag(CKL, SPECIALIZATION);
    const exclusions = String(feat.system?.flags?.dictionary?.["spell-specialization-exclusions"] ?? "")
      .split(";").map(term => term.trim()).filter(Boolean);
    if (exclusions.some(term => matches(term, item))) continue;
    if (matches(value, item)) return false;
    if ((value === source.id || value === source.uuid) && !exclusions.some(term => matches(term, source))) inherited = true;
  }
  return inherited;
}

export function registerPreparedRollBonuses() {
  const api = game.modules.get(CKL)?.api;
  if (!api) return;
  if (api.targetTypeMap?.target_item?._getSourcesFor) {
    libWrapper.register(MODULE.ID, "RollBonuses.targetTypeMap.target_item._getSourcesFor", matchPreparedItemTargets, "WRAPPER");
  }
  if (api.targetTypeMap?.target_action?.getSourcesFor) {
    libWrapper.register(MODULE.ID, "RollBonuses.targetTypeMap.target_action.getSourcesFor", matchPreparedActionTargets, "WRAPPER");
  }
  if (!api.specificBonusTypeMap?.[SPECIALIZATION]) return;
  Hooks.on("pf1GetRollData", (action, rollData) => {
    if (action instanceof pf1.components.ItemAction && rollData && inheritsSpellSpecialization(action.item)) {
      rollData.cl = (rollData.cl || 0) + 2;
    }
  });
  Hooks.on(`${CKL}_itemGetTypeChatData`, (item, props) => {
    if (inheritsSpellSpecialization(item)) props.push(game.i18n.format(`${CKL}.cl-label-mod`, {
      mod: "+2", label: game.i18n.localize(`${CKL}.bonuses.label.${SPECIALIZATION}`)
    }));
  });
}

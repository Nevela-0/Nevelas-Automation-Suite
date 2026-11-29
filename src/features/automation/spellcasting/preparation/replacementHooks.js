import { MODULE } from "../../../../common/module.js";
import { localizePreparation } from "./i18n.js";
import { SPELLBOOK_KNOWN_SPELLS_FLAG, useExactSpellReplacements } from "./knownSpells.js";
import { isGeneratedPreparedSpellItem } from "./preparedItems.js";

const pending = new Map();

export function scheduleSpellReplacements(actor, bookId, deletedItem) {
  const known = actor?.getFlag?.(MODULE.ID, SPELLBOOK_KNOWN_SPELLS_FLAG)?.books?.[bookId]?.knownSpells;
  if (!actor?.isOwner || !known?.some(entry => !actor.items.has(entry.sourceItemId))) return;
  const key = `${actor.uuid}:${bookId}`;
  const job = pending.get(key) ?? { deleted: new Map() };
  pending.set(key, job);
  if (deletedItem) job.deleted.set(deletedItem.id, deletedItem);
  job.actor = actor;
  job.dirty = true;
  if (job.running) return;
  clearTimeout(job.timer);
  job.timer = setTimeout(async () => {
    job.running = true;
    try {
      const used = [];
      while (job.dirty) {
        job.dirty = false;
        const removed = Array.from(job.deleted.values());
        job.deleted.clear();
        const current = job.actor.isToken ? job.actor.token?.actor : job.actor;
        if (current?.uuid === job.actor.uuid) used.push(...await useExactSpellReplacements(current, bookId, removed));
      }
      if (used.length) globalThis.ui?.notifications?.info(localizePreparation("reimport.usedExact",
        "Spellbook updated to use {names}.", { names: used.join(", ") }));
    } catch (error) {
      console.error("NAS | Could not match a replacement spell", error);
      globalThis.ui?.notifications?.warn(localizePreparation("reimport.autoFailed",
        "Open the spellbook to review the possible replacement."));
    } finally {
      pending.delete(key);
    }
  }, 100);
  job.timer.unref?.();
}

export function registerSpellReplacementHooks() {
  for (const event of ["createItem", "updateItem", "deleteItem"]) {
    Hooks.on(event, (item, ...args) => {
      if (args.at(-1) !== game.user.id || item.type !== "spell" || isGeneratedPreparedSpellItem(item)) return;
      scheduleSpellReplacements(item.parent, item.system.spellbook, event === "deleteItem" ? item : undefined);
    });
  }
}

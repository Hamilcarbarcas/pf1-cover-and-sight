// The concealment miss chance as a button on each attack of the card (DESIGN.md § 10.13). State
// lives in the message's flags, set before the card is created; buttons are rebuilt from it on
// every render, in each attack's own button row.

import { MODULE_ID } from "../const.mjs";
import { MISS_CHANCE, concealmentAgainst, hasBlindFight, loc, missChanceNote, whyOf } from "../concealment/concealment.mjs";
import { SHARED_KEY, modeFor } from "./attack-dialog.mjs";

const FLAG = "missChance";
const BUTTON_CLASS = "pf1cs-miss-chance";

/** Fired after a miss chance is rolled: `(message, attackIndex, { variant, chance, rolls, missed })`. */
export const ROLLED_HOOK = `${MODULE_ID}.missChanceRolled`;

/** The concealment this use attacks through: the dialog's choice, else worked out now. */
function concealmentFor(actionUse) {
  const chosen = actionUse.shared?.[SHARED_KEY];
  const attacker = actionUse.token?.actor ?? actionUse.actor;
  const blind = !!attacker?.statuses?.has("blind");
  if (chosen?.concealment !== undefined) {
    return chosen.concealment === "none" ? null : { variant: chosen.concealment, blind };
  }
  return concealmentAgainst(attacker, actionUse.shared?.targets, {
    attackerToken: actionUse.token, mode: modeFor(actionUse.action),
  });
}

/** Stamp one pending miss chance per attack into the card's data (§ 10.13). */
function onPreDisplay(actionUse) {
  if (!actionUse.action?.hasAttack || !actionUse.shared?.messageData) return;
  const found = concealmentFor(actionUse);
  if (!found) return;
  const attacker = actionUse.token?.actor ?? actionUse.actor;
  const blindFight = hasBlindFight(attacker);
  const entries = {};
  for (const [index, chatAttack] of (actionUse.shared.chatAttacks ?? []).entries()) {
    if (chatAttack.type === "manyshot" || !chatAttack.attack) continue;
    entries[index] = { variant: found.variant, chance: MISS_CHANCE[found.variant], blind: !!found.blind, blindFight };
    chatAttack.missChance = { ...entries[index], pending: true };
  }
  if (Object.keys(entries).length) foundry.utils.setProperty(actionUse.shared.messageData, `flags.${MODULE_ID}.${FLAG}`, entries);
}

/** The button for one attack: a roll button while pending, the result once rolled. */
function buttonFor(index, entry) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = BUTTON_CLASS;
  button.dataset.index = index;
  button.dataset.tooltip = whyOf(entry.variant, entry.chance, entry);
  const icon = document.createElement("i");
  icon.className = "fa-solid fa-dice-d10";
  if (Array.isArray(entry.rolls)) {
    button.disabled = true;
    button.classList.add("rolled", entry.missed ? "miss" : "hit");
    const result = document.createElement("span");
    result.innerHTML = missChanceNote(entry.variant, entry.rolls, entry);
    button.append(icon, " ", result);
  } else {
    button.append(icon, ` ${loc("PF1CS.MissChance.Roll", { chance: entry.chance }, `Concealment ${entry.chance}%: roll`)}`);
  }
  return button;
}

async function roll(message, index, button) {
  if (!message.canUserModify(game.user, "update")) {
    ui.notifications.warn(loc("PF1CS.MissChance.NoPermission", null, "Only the attacker's owner or the GM can roll this miss chance."));
    return;
  }
  const entry = message.getFlag(MODULE_ID, FLAG)?.[index];
  if (!entry || Array.isArray(entry.rolls)) return;
  button.disabled = true;
  const rolls = [];
  for (let i = 0; i < (entry.blindFight ? 2 : 1); i++) rolls.push(await new Roll("1d100").evaluate());
  if (game.dice3d) {
    try {
      const whisper = message.whisper?.length ? message.whisper : null;
      await Promise.all(rolls.map((r) => game.dice3d.showForRoll(r, game.user, true, whisper, message.blind)));
    } catch (err) {
      console.error(`${MODULE_ID} | miss chance: Dice So Nice failed`, err);
    }
  }
  const totals = rolls.map((r) => r.total);
  const outcome = { variant: entry.variant, chance: entry.chance, rolls: totals, missed: Math.max(...totals) <= entry.chance };
  await message.update({ [`flags.${MODULE_ID}.${FLAG}.${index}`]: { ...entry, rolls: totals, missed: outcome.missed } });
  Hooks.callAll(ROLLED_HOOK, message, Number(index), outcome);
}

function onRender(message, root) {
  const entries = message.getFlag(MODULE_ID, FLAG);
  if (!entries) return;
  // PF1's attack card is `.pf1.item-card`; its own cards (and older ones) also carry `.chat-card`.
  const cardButtons = root.querySelector(".card-buttons")
    ?? root.querySelector(".message-content > .pf1:is(.item-card, .chat-card)") ?? root;
  for (const [index, entry] of Object.entries(entries)) {
    if (root.querySelector(`.${BUTTON_CLASS}[data-index="${index}"]`)) continue;
    const row = root.querySelector(`.chat-attack[data-index="${index}"]`);
    const container = row ? (row.querySelector(".card-buttons") ?? row) : cardButtons;
    const button = buttonFor(index, entry);
    if (!button.disabled) {
      button.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        roll(message, index, button).catch((err) => {
          console.error(`${MODULE_ID} | miss chance: rolling failed`, err);
          button.disabled = false;
        });
      });
    }
    container.appendChild(button);
  }
}

// Returns nothing: false would cancel the card.
Hooks.on("pf1.action.message.configure", (actionUse) => {
  try {
    onPreDisplay(actionUse);
  } catch (err) {
    console.error(`${MODULE_ID} | miss chance: could not stamp the card`, err);
  }
});
Hooks.on("renderChatMessageHTML", (message, html) => {
  try {
    onRender(message, html);
  } catch (err) {
    console.error(`${MODULE_ID} | miss chance: could not draw the buttons`, err);
  }
});

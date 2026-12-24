// The limits this chat added (what the user said, plus the Veg only switch), shown as chips by the cart,
// even when it is empty. Removing one goes through the same rules as typing it:
// - a price cap or a diet the user stated: a plain "Remove the ... limit" message, which withdraws it;
// - the Veg only switch: turns the switch off;
// - an allergy: "Remove my ... allergy", which Genie must confirm with a yes before it stops applying.
// The profile's own diet and allergies are not chips here; they change only on the profile page.
import { rupees } from "../api";
import type { ChatState } from "../../../src/agent/limits";

const DIET_LABEL: Record<string, string> = { veg: "Veg", jain: "Jain", eggetarian: "Eggetarian" };
const nice = (a: string) => a.replace(/_/g, " ");

export function LimitChips({ said, switchOn, busy, onSend, onSwitchOff }: {
  /** Limits from the user's own words (without the switch). */
  said: ChatState;
  switchOn: boolean;
  busy: boolean;
  onSend: (text: string) => void;
  onSwitchOff: () => void;
}) {
  const l = said.limits;
  const chips: { key: string; label: string; title: string; remove: () => void; pending?: boolean }[] = [];
  if (l.diet) {
    chips.push({ key: "diet", label: `${DIET_LABEL[l.diet] ?? l.diet} only`, title: "You said this in the chat",
      remove: () => onSend(`Remove the ${l.diet} only limit`) });
  } else if (switchOn) {
    chips.push({ key: "switch", label: "Veg only", title: "From the Veg only switch", remove: onSwitchOff });
  }
  if (l.budget_inr !== undefined) {
    chips.push({ key: "budget", label: `Under ${rupees(l.budget_inr)}`, title: "You said this in the chat",
      remove: () => onSend(`Remove the ${rupees(l.budget_inr!)} price limit`) });
  }
  for (const a of l.allergens ?? []) {
    const pending = said.pendingRemoval.includes(a);
    const forOthers = said.othersAllergens.includes(a);
    chips.push({ key: `a-${a}`, label: `No ${nice(a)}`, pending,
      title: pending ? "Waiting for your yes in the chat before it is removed"
        : `${forOthers ? "Said for someone else; it applies to this whole order." : "You said this in the chat."} Removing it needs your confirmation.`,
      remove: () => onSend(`Remove my ${nice(a)} allergy`) });
  }
  if (!chips.length) return null;
  return (
    <div className="limit-chips" aria-label="Limits from this chat">
      <span className="limit-chips-title">This chat</span>
      {chips.map((c) => (
        <span key={c.key} className={`limit-chip ${c.key.startsWith("a-") ? "allergy" : ""} ${c.pending ? "pending" : ""}`} title={c.title}>
          {c.label}{c.pending && <em> · confirm in chat</em>}
          <button type="button" aria-label={`Remove ${c.label}`} disabled={busy || c.pending} onClick={c.remove}>×</button>
        </span>
      ))}
    </div>
  );
}

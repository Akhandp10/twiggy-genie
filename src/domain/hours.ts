// Opening state and listed hours. Time of day is evaluated in Asia/Kolkata (UTC+5:30, no daylight saving).
//
// Rule: the dataset's is_open flag ALONE decides whether a restaurant takes orders. The organisers'
// dataset README says only that is_open: false must not take orders; open_hours is shown to users as
// information and never closes a restaurant (see docs/DATA_NOTES.md, "Open/closed status").
const IST_OFFSET_MINUTES = 330;

/** "18:00-02:00" -> { open: 1080, close: 120 }. */
export function parseHours(text: string): { open: number; close: number } {
  const m = /^(\d{2}):(\d{2})-(\d{2}):(\d{2})$/.exec(text.trim());
  if (!m) throw new Error(`Bad open_hours "${text}"`);
  const [, oh, om, ch, cm] = m.map(Number) as [number, number, number, number, number];
  return { open: oh * 60 + om, close: ch * 60 + cm };
}

export function minuteOfDayIst(now: Date): number {
  const utc = now.getUTCHours() * 60 + now.getUTCMinutes();
  return (utc + IST_OFFSET_MINUTES) % 1440;
}

export interface Hours { isOpen: boolean; openMinute: number; closeMinute: number }

/** Can this restaurant take orders? Only the is_open flag decides; the listed hours never do. */
export function takesOrders(r: Pick<Hours, "isOpen">): boolean {
  return r.isOpen;
}

/** The listed hours, "18:00-02:00", shown as information only. */
export function formatHours(r: Hours): string {
  const f = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
  return `${f(r.openMinute)}-${f(r.closeMinute)}`;
}

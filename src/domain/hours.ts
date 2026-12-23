// Opening hours, evaluated in Asia/Kolkata (UTC+5:30, no daylight saving).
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

/** Open now = the is_open switch is on AND the IST time is inside the window (which may cross midnight). */
export function isOpenAt(r: Hours, now: Date): boolean {
  if (!r.isOpen) return false;
  const m = minuteOfDayIst(now);
  if (r.openMinute === r.closeMinute) return true; // 24 hours
  if (r.openMinute < r.closeMinute) return m >= r.openMinute && m < r.closeMinute;
  return m >= r.openMinute || m < r.closeMinute;
}

export function formatHours(r: Hours): string {
  const f = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
  return `${f(r.openMinute)}-${f(r.closeMinute)}`;
}

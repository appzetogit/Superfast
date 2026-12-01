const CHECK_IN_EARLY_MS = 30 * 60 * 1000;

const pad = (n) => String(n).padStart(2, '0');

export const normalizeTime = (value) => {
  const raw = String(value || '').trim();
  const match = raw.match(/(\d{1,2})\D+(\d{1,2})(?:\s*(am|pm))?/i);
  let h = match ? Number(match[1]) : Number(raw.replace(/\D/g, '')) || 0;
  let m = match ? Number(match[2]) : 0;
  const meridiem = match?.[3]?.toLowerCase();
  if (meridiem === 'pm' && h < 12) h += 12;
  if (meridiem === 'am' && h === 12) h = 0;
  h = Math.min(23, Math.max(0, h));
  m = Math.min(59, Math.max(0, m));
  return `${pad(h)}:${pad(m)}`;
};

// Shift times are entered in IST (same rule as the backend).
export const getShiftWindow = (gig) => {
  if (!gig?.date || !gig?.startTime || !gig?.endTime) return null;
  const start = new Date(`${gig.date}T${normalizeTime(gig.startTime)}:00+05:30`);
  const end = new Date(`${gig.date}T${normalizeTime(gig.endTime)}:00+05:30`);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return null;
  if (end.getTime() <= start.getTime()) end.setDate(end.getDate() + 1);
  return { start, end };
};

/** True when a gig shift is running now or opens within 30 minutes. */
export const isShiftOpen = (gig) => {
  const w = getShiftWindow(gig);
  if (!w) return false;
  const now = Date.now();
  return now >= w.start.getTime() - CHECK_IN_EARLY_MS && now < w.end.getTime();
};

/** Booking whose shift is running now (or opens within 30 min); a future/ended booking does not count. */
export function findRunningBooking(bookings = []) {
  return (
    bookings.find((b) => (b.status === 'booked' || b.status === 'checked_in') && isShiftOpen(b.gigId)) || null
  );
}

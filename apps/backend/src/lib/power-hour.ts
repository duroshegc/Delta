/**
 * Power Hour: a daily window in which every live call is free.
 *
 * It is one shared moment for everybody, in a single time zone. That fills the
 * pool, and changing the clock or location of a phone cannot move it.
 */

export interface PowerHour {
  active: boolean;
  /** Of the current window, or else of the next one */
  startsAt: Date;
  endsAt: Date;
}

export const POWER_HOUR_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)-([01]\d|2[0-3]):([0-5]\d)$/;
const MINUTE = 60_000;
const DAY = 86_400_000;

/** How far the zone's clock is ahead of UTC at that moment, in ms. */
function offsetAt(time: number, timeZone: string): number {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone, hourCycle: "h23",
      year: "numeric", month: "numeric", day: "numeric",
      hour: "numeric", minute: "numeric", second: "numeric",
    }).formatToParts(time).map(({ type, value }) => [type, Number(value)]),
  ) as Record<string, number>;
  const local = Date.UTC(parts.year!, parts.month! - 1, parts.day!, parts.hour!, parts.minute!, parts.second!);
  return local - Math.floor(time / 1000) * 1000;
}

/** The moment a clock on the wall in that zone shows `wall`, written as if it were UTC. */
function fromWallClock(wall: number, timeZone: string): number {
  const guess = wall - offsetAt(wall, timeZone);
  // The first guess can be on the wrong side of a daylight saving change.
  return wall - offsetAt(guess, timeZone);
}

/**
 * The window that is open now, or the next one. `hours` is "21:00-22:00" and may
 * pass midnight. Null when Power Hour is off.
 */
export function powerHourAt(now: Date, hours: string, timeZone: string): PowerHour | null {
  const match = POWER_HOUR_PATTERN.exec(hours);
  if (!match) return null;
  const [startHour, startMinute, endHour, endMinute] = match.slice(1).map(Number) as
    [number, number, number, number];
  const from = startHour * 60 + startMinute;
  const length = (endHour * 60 + endMinute - from + 1440) % 1440;
  if (length === 0) return null;

  const today = Math.floor((now.getTime() + offsetAt(now.getTime(), timeZone)) / DAY) * DAY;
  // Yesterday's window may still be open after midnight.
  for (const day of [-1, 0, 1, 2]) {
    const startsAt = fromWallClock(today + day * DAY + from * MINUTE, timeZone);
    const endsAt = startsAt + length * MINUTE;
    if (endsAt > now.getTime()) {
      return {
        active: startsAt <= now.getTime(),
        startsAt: new Date(startsAt),
        endsAt: new Date(endsAt),
      };
    }
  }
  return null;
}

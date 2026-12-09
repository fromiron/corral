import type { ScheduleRule } from '@corral/contracts';

export function nextScheduleTime(rule: ScheduleRule, zone: string, after: string): string | null {
  const since = Date.parse(after);
  if (rule.kind === 'once')
    return Date.parse(rule.at) > since ? new Date(rule.at).toISOString() : null;
  if (rule.kind === 'interval') {
    const next = new Date(since + rule.everyMs);
    return Number.isFinite(next.valueOf()) && next.getUTCFullYear() <= 9999
      ? next.toISOString()
      : null;
  }
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: zone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  const wall = (stamp: number) => {
    const parts = Object.fromEntries(formatter.formatToParts(stamp).map((p) => [p.type, p.value]));
    return Date.UTC(
      Number(parts.year),
      Number(parts.month) - 1,
      Number(parts.day),
      Number(parts.hour),
      Number(parts.minute),
    );
  };
  const today = new Date(wall(since));
  today.setUTCHours(0, 0, 0, 0);
  const [hours, minutes] = rule.time.split(':').map(Number);
  for (let day = 0; day <= 15; day++) {
    const date = new Date(today.getTime() + day * 86_400_000);
    if (rule.kind === 'weekly' && !rule.weekdays.includes(date.getUTCDay())) continue;
    date.setUTCHours(hours ?? 0, minutes ?? 0);
    const target = date.getTime();
    const offsets = new Set<number>();
    for (let h = -48; h <= 48; h += 6) {
      const sample = target + h * 3_600_000;
      offsets.add(wall(sample) - sample);
    }
    const candidates = [...offsets]
      .map((offset) => target - offset)
      .filter((instant) => wall(instant) === target)
      .sort((a, b) => a - b);
    const first = candidates[0];
    if (first !== undefined && first > since) return new Date(first).toISOString();
  }
  return null;
}

export function missedWindow(rule: ScheduleRule, zone: string, due: string, now: string) {
  if (rule.kind !== 'daily' && rule.kind !== 'weekly') return null;
  const cutoff = Date.parse(now) - 600_000;
  if (Date.parse(due) >= cutoff) return null;
  const until = new Date(cutoff - 1).toISOString();
  const eligible = nextScheduleTime(rule, zone, until);
  let last = due;
  let slot = nextScheduleTime(rule, zone, new Date(cutoff - 16 * 86_400_000).toISOString());
  while (slot && slot <= until) {
    if (slot > last) last = slot;
    slot = nextScheduleTime(rule, zone, slot);
  }
  return {
    through: last,
    nextAt: eligible && eligible <= now ? eligible : nextScheduleTime(rule, zone, now),
  };
}

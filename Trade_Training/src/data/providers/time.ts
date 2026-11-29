import type { Bar, Frame } from '../schema';

const SHIFT = -5 * 3600;
const MONDAY = Date.UTC(2000, 0, 3) / 1000;
const widths: Record<Exclude<Frame, 'MN1'>, number> = {
  M1: 60,
  M3: 180,
  M5: 300,
  M10: 600,
  M15: 900,
  M30: 1800,
  H1: 3600,
  H2: 7200,
  H3: 10800,
  H4: 14400,
  H6: 21600,
  H8: 28800,
  H12: 43200,
  D1: 86400,
  W1: 604800,
};

export function bucket(at: number, frame: Frame): [number, number] {
  const local = at + SHIFT;
  if (frame === 'MN1') {
    const date = new Date(local * 1000);
    const year = date.getUTCFullYear(),
      month = date.getUTCMonth();
    return [Date.UTC(year, month, 1) / 1000 - SHIFT, Date.UTC(year, month + 1, 1) / 1000 - SHIFT];
  }
  const width = widths[frame];
  const start = MONDAY + Math.floor((local - MONDAY) / width) * width - SHIFT;
  return [start, start + width];
}

export function aggregatePrefix(minute: Bar[], start: number, at: number): Bar | undefined {
  const visible = minute.filter((row) => row.t >= start && row.end <= at);
  const first = visible[0],
    last = visible.at(-1);
  if (!first || !last) return;
  let h = first.h,
    l = first.l,
    flags = 1;
  for (const row of visible) {
    h = Math.max(h, row.h);
    l = Math.min(l, row.l);
    flags |= row.flags ?? 0;
  }
  if (last.end - first.t > visible.length * 60) flags |= 1 << 1;
  if (at - start > visible.length * 60) flags |= (1 << 2) | (1 << 4);
  return { t: start, end: at, o: first.o, h, l, c: last.c, count: visible.length, flags, partial: true };
}

import { lang, t } from './lang';

const pad = (n: number) => String(n).padStart(2, '0');

// The record keeps UTC ISO times, so slicing the string would show UTC; these read it in the user's time zone
export function clock(iso: string, seconds = false) {
  const d = new Date(iso);
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return seconds ? `${hm}:${pad(d.getSeconds())}` : hm;
}

export function stamp(iso: string) {
  const d = new Date(iso);
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${clock(iso)}`;
}

export const sameDay = (a: string | Date, b: string | Date) =>
  new Date(a).toDateString() === new Date(b).toDateString();

// When something lifts: the time, with the date when that is not today
export function until(ms: number) {
  const at = new Date(ms);
  return sameDay(at, new Date()) ? clock(at.toISOString()) : stamp(at.toISOString());
}

// When something was last touched, as short as a list needs: the time today, else the date
export function when(iso: string) {
  const d = new Date(iso);
  if (sameDay(d, new Date())) return clock(iso);
  const year = d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric';
  return new Intl.DateTimeFormat(lang(), { year, month: 'short', day: 'numeric' }).format(d);
}

// A day as a heading in the conversation; the year only when it is not this one
export function day(iso: string) {
  const d = new Date(iso);
  const year = d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric';
  return new Intl.DateTimeFormat(lang(), { year, month: 'long', day: 'numeric', weekday: 'long' }).format(d);
}

// Runs last seconds to hours; past a minute the seconds stop mattering much
export function duration(seconds: number) {
  const s = Math.round(seconds);
  if (s < 60) return t('time.s', { s });
  if (s < 3600) return t('time.ms', { m: Math.floor(s / 60), s: s % 60 });
  return t('time.hm', { h: Math.floor(s / 3600), m: Math.floor((s % 3600) / 60) });
}

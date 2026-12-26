const DAY_MS = 86_400_000;

export function toCivil(date: Date, timeZone: string): string {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  return fmt.format(date);
}

export function parseIsoDate(iso: string): Date {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

export function toIsoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export function addDaysIso(iso: string, days: number): string {
  const date = parseIsoDate(iso);
  date.setUTCDate(date.getUTCDate() + days);
  return toIsoDate(date);
}

export function addDays(date: Date, days: number): Date {
  return new Date(date.getTime() + days * DAY_MS);
}

export function monthStartIso(iso: string): string {
  return iso.slice(0, 8) + '01';
}

export function nextMonthStartIso(iso: string): string {
  const date = parseIsoDate(monthStartIso(iso));
  date.setUTCMonth(date.getUTCMonth() + 1);
  return toIsoDate(date);
}

export interface BillingPeriod {
  periodStart: string;
  periodEnd: string;
  isFirstPeriod: boolean;
}

/** Calendar-month cycle: the period is the civil month that `now` falls in. */
export function computeBillingPeriod(createdAt: Date, now: Date, timeZone: string): BillingPeriod {
  const todayIso = toCivil(now, timeZone);
  const start = monthStartIso(todayIso);
  const end = addDaysIso(nextMonthStartIso(todayIso), -1);
  const createdIso = toCivil(createdAt, timeZone);
  return { periodStart: start, periodEnd: end, isFirstPeriod: createdIso.slice(0, 7) === todayIso.slice(0, 7) };
}

export function computeTrialEnd(createdAt: Date, trialDays: number): Date {
  return addDays(createdAt, trialDays);
}

export function daysBetween(from: Date, to: Date): number {
  return Math.ceil((to.getTime() - from.getTime()) / DAY_MS);
}

export function civilWeekday(iso: string): string {
  const names = ['SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY'];
  return names[parseIsoDate(iso).getUTCDay()];
}

/** Intervalo inclusivo de datas ISO (YYYY-MM-DD); `from`/`to` vazios = todo o período. */
export type DatePeriod = { from: string; to: string };

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function iso(year: number, month: number, day: number): string {
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/** Data local (sem fuso) no formato ISO. */
export function isoOfDate(date: Date): string {
  return iso(date.getFullYear(), date.getMonth() + 1, date.getDate());
}

export function isBounded(period: DatePeriod): boolean {
  return Boolean(period.from && period.to);
}

/** Mês 1–12 do ano, ou o ano inteiro com `month = 0`; valores inválidos caem no mês atual. */
export function periodFromMonth(month: number, year: number): DatePeriod {
  const now = new Date();
  const m = Number.isInteger(month) && month >= 0 && month <= 12 ? month : now.getMonth() + 1;
  const y = Number.isInteger(year) && year >= 2000 && year <= 2100 ? year : now.getFullYear();
  if (m === 0) return { from: iso(y, 1, 1), to: iso(y, 12, 31) };
  return { from: iso(y, m, 1), to: iso(y, m, new Date(y, m, 0).getDate()) };
}

/**
 * `from`/`to` têm prioridade (ambos vazios = todo o período);
 * sem eles, usa `month`/`year` (padrão: mês atual).
 */
export function parseDatePeriod(query: URLSearchParams): DatePeriod {
  if (query.has('from') || query.has('to')) {
    const from = String(query.get('from') || '').trim();
    const to = String(query.get('to') || '').trim();
    if (!ISO_DATE.test(from) || !ISO_DATE.test(to)) return { from: '', to: '' };
    return from <= to ? { from, to } : { from: to, to: from };
  }
  const monthParam = query.get('month');
  const month = monthParam !== null && monthParam !== '' ? Number(monthParam) : new Date().getMonth() + 1;
  return periodFromMonth(month, Number(query.get('year') || 0));
}

/** Aceita data ISO (string) ou `Date`; datas inválidas ficam fora de qualquer período. */
export function inPeriod(date: string | Date | null, period: DatePeriod): boolean {
  if (!date) return false;
  const value = date instanceof Date ? (Number.isNaN(date.getTime()) ? '' : isoOfDate(date)) : date.slice(0, 10);
  if (!ISO_DATE.test(value)) return false;
  if (!isBounded(period)) return true;
  return value >= period.from && value <= period.to;
}

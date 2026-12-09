import { type DatePeriod, isBounded, isoOfDate } from './date-period.js';

export type SeriesPoint = { label: string; value: number };
export type StackedDay = { day: number; label: string; total: number; byProduct: Record<string, number> };

export type DashboardSection = {
  total: number;
  /** Unidade dos valores (kg, Bag, R$). */
  unit: string;
  daily: SeriesPoint[];
  /** Barras empilhadas por produto (vazio = barra única). */
  dailyStacked?: StackedDay[];
  products: string[];
};

const MONTH_LABELS = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];
/** Acima disso o gráfico agrupa por mês em vez de dia. */
const MAX_DAILY_BUCKETS = 62;

function parseIso(value: string): Date {
  const [y, m, d] = value.split('-').map(Number);
  return new Date(y, m - 1, d);
}

function daysBetween(from: string, to: string): number {
  return Math.round((parseIso(to).getTime() - parseIso(from).getTime()) / 86_400_000) + 1;
}

function monthKeysBetween(from: string, to: string): string[] {
  const keys: string[] = [];
  const cursor = new Date(Number(from.slice(0, 4)), Number(from.slice(5, 7)) - 1, 1);
  const last = to.slice(0, 7);
  while (isoOfDate(cursor).slice(0, 7) <= last) {
    keys.push(isoOfDate(cursor).slice(0, 7));
    cursor.setMonth(cursor.getMonth() + 1);
  }
  return keys;
}

function dayKeysBetween(from: string, to: string): string[] {
  const keys: string[] = [];
  const cursor = parseIso(from);
  for (let i = 0; i < daysBetween(from, to); i++) {
    keys.push(isoOfDate(cursor));
    cursor.setDate(cursor.getDate() + 1);
  }
  return keys;
}

/** Série do dashboard: barras por dia (intervalos curtos) ou por mês (longos / todo o período). */
export class PeriodSeries {
  private readonly slots = new Map<string, StackedDay>();
  private readonly products = new Set<string>();
  private readonly daily: boolean;
  total = 0;

  constructor(
    private readonly period: DatePeriod,
    private readonly unit: string,
  ) {
    this.daily = isBounded(period) && daysBetween(period.from, period.to) <= MAX_DAILY_BUCKETS;
    if (!isBounded(period)) return;
    const keys = this.daily ? dayKeysBetween(period.from, period.to) : monthKeysBetween(period.from, period.to);
    for (const key of keys) this.slot(key);
  }

  private slot(key: string): StackedDay {
    let slot = this.slots.get(key);
    if (!slot) {
      slot = { day: 0, label: key, total: 0, byProduct: {} };
      this.slots.set(key, slot);
    }
    return slot;
  }

  private label(key: string, multiMonth: boolean, multiYear: boolean): string {
    if (this.daily) return multiMonth ? `${key.slice(8, 10)}/${key.slice(5, 7)}` : key.slice(8, 10);
    const month = MONTH_LABELS[Number(key.slice(5, 7)) - 1];
    return multiYear ? `${month}/${key.slice(2, 4)}` : month;
  }

  add(date: Date, value: number, product = ''): void {
    if (!value) return;
    const iso = isoOfDate(date);
    const slot = this.slot(this.daily ? iso : iso.slice(0, 7));
    slot.total += value;
    if (product) {
      this.products.add(product);
      slot.byProduct[product] = (slot.byProduct[product] || 0) + value;
    }
    this.total += value;
  }

  private orderedSlots(): StackedDay[] {
    let keys = [...this.slots.keys()].sort();
    if (!isBounded(this.period) && keys.length) {
      keys = monthKeysBetween(`${keys[0]}-01`, `${keys[keys.length - 1]}-01`);
    }
    const multiMonth = new Set(keys.map((key) => key.slice(0, 7))).size > 1;
    const multiYear = new Set(keys.map((key) => key.slice(0, 4))).size > 1;
    return keys.map((key, index) => ({
      ...this.slot(key),
      day: index + 1,
      label: this.label(key, multiMonth, multiYear),
    }));
  }

  build(stacked: boolean): DashboardSection {
    const days = this.orderedSlots();
    return {
      total: this.total,
      unit: this.unit,
      daily: days.map((day) => ({ label: day.label, value: day.total })),
      dailyStacked: stacked ? days : undefined,
      products: stacked ? [...this.products].sort((a, b) => a.localeCompare(b, 'pt-BR')) : [],
    };
  }
}

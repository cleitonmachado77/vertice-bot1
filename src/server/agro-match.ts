import type { AgroProduct } from './agro-model.js';

export function fold(value: string): string {
  return String(value || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function findCatalogProduct(products: AgroProduct[], raw: string): AgroProduct | undefined {
  const needle = fold(raw);
  if (!needle) return undefined;
  const exact = products.find(
    (item) => fold(item.name) === needle || fold(item.sigla || '') === needle,
  );
  if (exact) return exact;
  // Sigla só como palavra inteira (“ABA 100 kg”, “Alface ACH”); “abacaxi” não pode virar ABA.
  const words = new Set(needle.split(/[^a-z0-9]+/).filter(Boolean));
  const bySigla = products.filter((item) => item.sigla && words.has(fold(item.sigla)));
  if (bySigla.length === 1) return bySigla[0];
  if (needle.length >= 3) {
    const byName = products.filter((item) => fold(item.name).includes(needle));
    // "abacaxi" acha um só; "alface" com vários cadastros não escolhe sozinho.
    if (byName.length === 1) return byName[0];
  }
  return undefined;
}

/** Igual (sem acento/caixa) ou um único cadastro que contém o texto (≥ 4 letras). */
export function findByName(names: string[], raw: string): string | undefined {
  const needle = fold(raw);
  if (!needle) return undefined;
  const exact = names.find((name) => fold(name) === needle);
  if (exact) return exact;
  if (needle.length < 4) return undefined;
  const partial = names.filter((name) => fold(name).includes(needle));
  return partial.length === 1 ? partial[0] : undefined;
}

function editDistance(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    let previous = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const current = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, previous + (a[i - 1] === b[j - 1] ? 0 : 1));
      previous = current;
    }
  }
  return row[b.length];
}

/** 0–1: quão parecidos são os textos, tolerando erro de digitação e nome parcial. */
export function similarity(raw: string, candidate: string): number {
  const a = fold(raw).replace(/[^a-z0-9 ]/g, '');
  const b = fold(candidate).replace(/[^a-z0-9 ]/g, '');
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (a.length >= 3 && (b.startsWith(a) || b.split(' ').some((word) => word.startsWith(a)))) return 0.9;
  const whole = 1 - editDistance(a, b) / Math.max(a.length, b.length);
  const words = b
    .split(' ')
    .filter((word) => word.length >= 2)
    .map((word) => 1 - editDistance(a, word) / Math.max(a.length, word.length));
  return Math.max(whole, ...words);
}

export type SuggestOption = { label: string; keys: string[] };

/** Até `limit` cadastros mais parecidos com o que o contato mandou. */
export function suggestClosest(raw: string, options: SuggestOption[], limit = 3): string[] {
  const needle = fold(raw);
  return options
    .map((option) => {
      const score = Math.max(...option.keys.filter(Boolean).map((key) => similarity(raw, key)), 0);
      const extra = Math.min(
        ...option.keys.filter(Boolean).map((key) => {
          const folded = fold(key);
          return folded.startsWith(needle) ? folded.length - needle.length : folded.length + 50;
        }),
        999,
      );
      return { label: option.label, score, extra };
    })
    .filter((item) => item.score >= 0.5)
    .sort((a, b) => b.score - a.score || a.extra - b.extra || a.label.localeCompare(b.label, 'pt-BR'))
    .slice(0, limit)
    .map((item) => item.label);
}

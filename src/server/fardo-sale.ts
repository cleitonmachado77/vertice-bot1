import {
  BAG_MATERIALS,
  ensureBagMaterials,
  fardoVariantRef,
  findBagMaterial,
  lookupBagType,
  materialsForCompany,
  type BagMaterial,
} from './bag-materials.js';
import { FARDO_SALE_FIELD, isMarkedNewValue, markNewValue, unmarkNewValue } from './forms-bot-fields.js';
import { odooExecuteKw } from './odoo-client.js';
import { missingQuestions, type CycleAnswer } from './questionnaire-cycles.js';
import type { Questionnaire, QuestionnaireQuestion } from './questionnaires.js';

/** Padrão Venda de Fardos da Reciclabrasil (antes: Entrega de Fardos — saída com peso). */
export const FARDO_DELIVERY_PRESET_ID = 'ff297445-83fb-4dc2-89f8-3b30976a5d95';

export const FARDO_SALE_QUESTION = 'Qual fardo do estoque e qual o peso? (ex.: pts 87 kg)';

export type FardoSale = {
  code: string;
  name: string;
  fardos: string;
  weight: string;
};

export type FardoSaleReading = { understood: FardoSale[]; unknown: string[] };

const FILLER = /^(fardos?|bags?|unidades?|de|do|da|o|a|com|peso)$/;

export function isFardoDeliveryPreset(preset: { id?: string; kind?: string; name?: string }): boolean {
  if (preset.kind && preset.kind !== 'sale') return false;
  if (String(preset.id || '') === FARDO_DELIVERY_PRESET_ID) return true;
  const name = fold(preset.name || '');
  if (!name.includes('fardo')) return false;
  // Nome antigo “Entrega de Fardos” (sale) ainda conta até a migração para “Venda”.
  return name.includes('venda') || name.includes('entrega');
}

/** “pts 87 kg” ou “1 plástico seco 87 kg”. O peso é o que foi pesado naquele fardo. */
export function interpretFardoSales(text: string, materials: BagMaterial[] = BAG_MATERIALS): FardoSaleReading {
  const pieces = String(text || '')
    .split(/\s*(?:,(?!\d)|;|\n|\s+\be\b\s+)\s*/i)
    .map((part) => part.trim())
    .filter(Boolean)
    // “suf 2720 kg suf 2640 kg”: dois fardos sem vírgula entre eles.
    .flatMap((part) =>
      (part.match(/(?:kgs?|quilos?|kilos?)\b/giu)?.length || 0) > 1
        ? part.split(/(?<=(?:kgs?|quilos?|kilos?)\b)\s+/iu)
        : [part],
    );
  const understood: FardoSale[] = [];
  const unknown: string[] = [];
  for (const piece of pieces) {
    const outcome = readSalePiece(piece, materials);
    if (outcome.sale) understood.push(outcome.sale);
    else unknown.push(outcome.note || piece);
  }
  return { understood: mergeSales(understood), unknown };
}

/** Tira da venda o tipo que não tem fardo suficiente no estoque. */
export function salesInStock(
  sales: FardoSale[],
  stock: Map<string, number>,
): { available: FardoSale[]; missing: string[] } {
  const available: FardoSale[] = [];
  const missing: string[] = [];
  for (const sale of sales) {
    const have = stock.get(sale.code) || 0;
    const need = Number(sale.fardos);
    if (have >= need) {
      available.push(sale);
      continue;
    }
    missing.push(have > 0 ? `${sale.code} (há ${formatQty(have)} fardo no estoque)` : `${sale.code} (não há fardo no estoque)`);
  }
  return { available, missing };
}

export function fardoSaleClarification(understood: FardoSale[], unknown: string[]): string {
  const lines: string[] = [];
  if (understood.length) {
    lines.push('Entendi:', ...understood.map((item) => `- ${item.fardos} fardo ${item.code} (${item.name}), ${item.weight} kg`));
  }
  if (unknown.length) {
    if (lines.length) lines.push('');
    lines.push('Não entendi:', ...unknown.map((item) => `- ${item}`));
  }
  lines.push('', 'Informe um fardo que já está no estoque e o peso. Ex.: pts 87 kg');
  return lines.join('\n');
}

export function salesFromAnswer(text: string, companyId?: number): FardoSale[] | null {
  const raw = String(text || '').trim();
  if (!raw || raw.startsWith('[novo?]')) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return null;
    const items: FardoSale[] = [];
    for (const row of parsed) {
      const source = row && typeof row === 'object' ? (row as { code?: string; fardos?: string; weight?: string }) : {};
      const material = findBagMaterial(String(source.code || ''), companyId);
      const fardos = Number(String(source.fardos || '').replace(',', '.'));
      const weight = Number(String(source.weight || '').replace(',', '.'));
      if (!material || !Number.isFinite(fardos) || fardos <= 0 || !Number.isFinite(weight) || weight <= 0) return null;
      items.push({ code: material.code, name: material.name, fardos: formatQty(fardos), weight: formatQty(weight) });
    }
    return items.length ? mergeSales(items) : null;
  } catch {
    return null;
  }
}

export async function answerFardoSale(input: {
  inbound: string;
  questionnaire: Questionnaire;
  questions: QuestionnaireQuestion[];
  alreadySaved: CycleAnswer[];
  pendingQuestionId?: string;
}): Promise<
  | { kind: 'reask'; text: string; pendingQuestionId: string }
  | { kind: 'answers'; accepted: { questionId: string; text: string; type: string }[]; summary: string; detail: string }
  | null
> {
  const question = saleQuestion(input.questions);
  if (!question) return null;
  const isDelivery =
    String(input.questionnaire.sourcePresetId || '') === FARDO_DELIVERY_PRESET_ID ||
    String(question.body || '').startsWith('Qual fardo');
  if (!isDelivery) return null;
  const missing = missingQuestions(input.questions, input.alreadySaved);
  const pendingId = String(input.pendingQuestionId || '').trim();
  // Fardos enviados com o cliente ainda em aberto ficam guardados para depois da escolha.
  const beforeCustomer = missing.some(
    (item) => String(item.export_field || '').trim() === 'customer' && (!pendingId || pendingId === item.id),
  );
  if (!beforeCustomer) {
    if (!missing.some((item) => item.id === question.id)) return null;
    const answering = pendingId ? pendingId === question.id : missing[0]?.id === question.id;
    if (!answering) return null;
  }

  const saved = String(input.alreadySaved.find((row) => row.question_id === question.id)?.answer_text || '');
  const materials = materialsForCompany(Number(input.questionnaire.companyOdooId || 0));
  const reading = interpretFardoSales(input.inbound, materials);
  // Número, nome do cliente ou pedido de lista: segue o fluxo da lista.
  if (beforeCustomer && !reading.understood.length) return null;
  const previous = salesFromAnswer(saved, Number(input.questionnaire.companyOdooId || 0)) || readPartial(saved);
  const understood = mergeSaleCorrection(previous, reading.understood);
  if (!reading.understood.length && !reading.unknown.length) {
    return { kind: 'reask', text: fardoSaleClarification([], ['informe o fardo e o peso. Ex.: pap 87 kg']), pendingQuestionId: question.id };
  }
  let missingStock: string[] = [];
  if (understood.length) {
    try {
      const stock = await fardoStock(Number(input.questionnaire.companyOdooId || 0));
      missingStock = salesInStock(understood, stock).missing;
    } catch (error) {
      console.warn('venda de fardos: estoque indisponível:', error instanceof Error ? error.message : error);
      // Com o cliente em aberto, a pergunta pendente continua sendo ele, para o número valer.
      const customer = beforeCustomer
        ? input.questions.find((item) => String(item.export_field || '').trim() === 'customer')
        : undefined;
      return {
        kind: 'reask',
        text: [
          'Não consegui conferir o estoque agora, então não anotei esses fardos. Mande de novo em instantes.',
          customer ? 'Se quiser, já escolha o número do cliente.' : '',
        ]
          .filter(Boolean)
          .join('\n'),
        pendingQuestionId: (customer || question).id,
      };
    }
  }
  const unknown = [...reading.unknown, ...missingStock];
  const available = understood.filter((item) => !missingStock.some((note) => note.startsWith(`${item.code} (`)));
  if (unknown.length) {
    const text = fardoSaleClarification(available, unknown);
    if (!available.length) return { kind: 'reask', text, pendingQuestionId: question.id };
    return {
      kind: 'answers',
      accepted: [{ questionId: question.id, text: markNewValue(JSON.stringify({ understood: available })), type: 'text' }],
      summary: text,
      detail: 'venda de fardos parcial',
    };
  }
  const summary = available.map((item) => `${item.fardos} fardo ${item.code}, ${item.weight} kg`).join(', ');
  return {
    kind: 'answers',
    accepted: [
      {
        questionId: question.id,
        text: JSON.stringify(available.map((item) => ({ code: item.code, fardos: item.fardos, weight: item.weight }))),
        type: 'text',
      },
    ],
    summary,
    detail: 'venda de fardos',
  };
}

function saleQuestion(questions: QuestionnaireQuestion[]): QuestionnaireQuestion | undefined {
  return questions.find((item) => String(item.export_field || '').trim() === FARDO_SALE_FIELD);
}

/** Pergunta de fardos com venda pela metade: repete o que já foi entendido. */
export function partialSalePrompt(question: QuestionnaireQuestion, saved: string): string {
  if (String(question.export_field || '').trim() !== FARDO_SALE_FIELD) return '';
  const understood = readPartial(saved);
  return understood.length ? fardoSaleClarification(understood, []) : '';
}

export async function fardoStock(companyId: number): Promise<Map<string, number>> {
  if (!companyId) throw new Error('Empresa do Odoo obrigatória para ver o estoque de fardos');
  const materials = materialsForCompany(companyId);
  if (!materials.some((material) => fardoVariantRef(companyId, material.code))) {
    await ensureBagMaterials(companyId);
  }
  const codeByVariant = new Map<number, string>();
  for (const material of materials) {
    const ref = fardoVariantRef(companyId, material.code);
    if (!ref) continue;
    codeByVariant.set(ref.variantId, material.code);
  }
  const variantIds = [...codeByVariant.keys()];
  if (!variantIds.length) throw new Error('Nenhum tipo de fardo está cadastrado');
  const rows = await odooExecuteKw<Array<{ id: number; qty_available: number }>>(
    'product.product',
    'read',
    [variantIds, ['qty_available']],
    { context: { allowed_company_ids: [companyId], force_company: companyId } },
  );
  const stock = new Map<string, number>();
  for (const row of rows || []) {
    const code = codeByVariant.get(row.id);
    if (code) stock.set(code, Number(row.qty_available) || 0);
  }
  return stock;
}

/** “4.317” é quatro mil trezentos e dezessete; “181,4” e “87.5” são decimais. */
function parseWeight(raw: string): number {
  const thousands = /^[1-9]\d{0,2}(?:\.\d{3})+(?:,\d+)?$/.test(raw);
  return Number((thousands ? raw.replace(/\./g, '') : raw).replace(',', '.'));
}

/** Sem “kg”, só o número no fim e de 10 para cima conta como peso: “pbc 440”. */
const BARE_WEIGHT_MIN = 10;

function readSalePiece(piece: string, materials: BagMaterial[] = BAG_MATERIALS): { sale?: FardoSale; note?: string } {
  const kg = /(\d+(?:[.,]\d+)*)\s*(?:kgs?|quilos?|kilos?)\b/iu.exec(piece);
  const bare = kg ? null : /^(.*\p{L}.*?)\s+(\d+(?:[.,]\d+)*)$/u.exec(piece);
  if (!kg && !bare) return { note: piece };
  const weight = parseWeight(kg ? kg[1] : bare![2]);
  if (!Number.isFinite(weight) || weight <= 0 || (bare && weight < BARE_WEIGHT_MIN)) return { note: piece };
  const rest = kg ? `${piece.slice(0, kg.index)} ${piece.slice(kg.index + kg[0].length)}`.trim() : bare![1].trim();
  const countMatch = /^(\d+(?:[.,]\d+)?)\s*(.*)$/u.exec(rest);
  const count = countMatch ? Number(countMatch[1].replace(',', '.')) : 1;
  const phrase = typeWords(countMatch ? countMatch[2] : rest);
  if (!Number.isFinite(count) || count <= 0 || !phrase) return { note: piece };
  const found = lookupBagType(phrase, materials);
  if (found.ambiguous?.length) {
    return { note: `${piece} (pode ser ${found.ambiguous.map((item) => `${item.code} ${item.name}`).join(', ')})` };
  }
  if (!found.material) return { note: piece };
  return { sale: toSale(found.material, count, weight) };
}

function typeWords(value: string): string {
  return fold(value)
    .replace(/[,.;]+/g, ' ')
    .split(/\s+/)
    .filter((word) => word && !FILLER.test(word))
    .join(' ');
}

function toSale(material: BagMaterial, fardos: number, weight: number): FardoSale {
  return { code: material.code, name: material.name, fardos: formatQty(fardos), weight: formatQty(weight) };
}

function mergeSales(items: FardoSale[]): FardoSale[] {
  const byCode = new Map<string, FardoSale>();
  for (const item of items) {
    const current = byCode.get(item.code);
    if (!current) {
      byCode.set(item.code, { ...item });
      continue;
    }
    current.fardos = formatQty(Number(current.fardos) + Number(item.fardos));
    current.weight = formatQty(Number(current.weight) + Number(item.weight));
  }
  return [...byCode.values()];
}

function mergeSaleCorrection(previous: FardoSale[], next: FardoSale[]): FardoSale[] {
  const byCode = new Map<string, FardoSale>();
  for (const item of [...previous, ...next]) byCode.set(item.code, item);
  return [...byCode.values()];
}

function readPartial(text: string): FardoSale[] {
  if (!isMarkedNewValue(text)) return [];
  try {
    const parsed = JSON.parse(unmarkNewValue(text)) as { understood?: FardoSale[] };
    return Array.isArray(parsed.understood) ? parsed.understood : [];
  } catch {
    return [];
  }
}

function formatQty(value: number): string {
  return String(Math.round(value * 1000) / 1000);
}

function fold(value: string): string {
  return String(value || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/ç/g, 'c')
    .trim();
}

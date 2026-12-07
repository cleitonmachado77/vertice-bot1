/**
 * Recebimento RSU: após o fornecedor, só aceita quantidade + sigla cadastrada
 * (ex.: "8 pet, 10 pap"). Nunca grava quantidade sozinha nem sigla sozinha.
 */
import {
  bagClarification,
  countsFromAnswer,
  interpretBagCounts,
  materialsForCompany,
  type BagCount,
} from './bag-materials.js';
import { many } from './db.js';
import {
  FORMS_BOT_LINES_FIELD,
  FORMS_BOT_LINES_MORE_FIELD,
  isLinesMoreDoneAnswer,
} from './forms-bot-fields.js';
import { createFormDocument, getFormDocument, saveFormDocument, type FormDocument } from './forms.js';
import { markDocSyncPending, scheduleOdooPush } from './odoo-sync.js';
import { missingQuestions, type CycleAnswer } from './questionnaire-cycles.js';
import type { ExtractedAnswer } from './questionnaire-extraction.js';
import type { Questionnaire, QuestionnaireQuestion } from './questionnaires.js';
import { RSU_FARDO_MENU_NAMES, RSU_RECEBIMENTO_PRESET_ID } from './rsu-fardo-menu.js';

export const RSU_RECEBIMENTO_LINES_QUESTION =
  'Quantidade e sigla (ex.: 8 pet). Se forem vários: 8 pet, 10 pap';
export const RSU_RECEBIMENTO_MORE_QUESTION = 'Mais materiais? (quantidade + sigla, ou “não”)';

function fold(value: string): string {
  return String(value || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '');
}

/** Padrão Recebimento de Materiais do pacote RSU (canônico ou clone por nome). */
export function isRsuRecebimentoPreset(preset: {
  id?: string;
  kind?: string;
  name?: string;
}): boolean {
  if (preset.kind && preset.kind !== 'purchase') return false;
  if (String(preset.id || '') === RSU_RECEBIMENTO_PRESET_ID) return true;
  const name = fold(preset.name || '');
  return name.includes('recebimento');
}

export function isRsuRecebimentoQuestionnaire(questionnaire: {
  sourcePresetId?: string;
  formKind?: string;
  name?: string;
}): boolean {
  if (String(questionnaire.sourcePresetId || '') === RSU_RECEBIMENTO_PRESET_ID) return true;
  if (String(questionnaire.formKind || '') !== 'purchase') return false;
  const name = fold(questionnaire.name || '');
  return (
    name.includes('recebimento') ||
    name.includes(fold(RSU_FARDO_MENU_NAMES.recebimento))
  );
}

/** Pergunta de linhas no formato quantidade + sigla (não lista Bag/Fardo). */
export function isRsuRecebimentoLinesQuestion(question: QuestionnaireQuestion | undefined): boolean {
  if (!question) return false;
  const field = String(question.export_field || '').trim();
  if (field !== FORMS_BOT_LINES_FIELD && field !== FORMS_BOT_LINES_MORE_FIELD) return false;
  return String(question.body || '').startsWith('Quantidade e sigla') || field === FORMS_BOT_LINES_MORE_FIELD;
}

export type RsuRecebimentoCapture =
  | { kind: 'reask'; text: string; pendingQuestionId: string }
  | { kind: 'answers'; accepted: ExtractedAnswer[]; summary: string; detail: string };

/**
 * Captura determinística do Recebimento RSU.
 * Aceita só qty+sigla válida; recusa "8", "pet" ou sigla desconhecida.
 */
export function captureRsuRecebimento(input: {
  inbound: string;
  questionnaire: Questionnaire;
  questions: QuestionnaireQuestion[];
  alreadySaved: CycleAnswer[];
  pendingQuestionId?: string;
}): RsuRecebimentoCapture | null {
  if (!isRsuRecebimentoQuestionnaire(input.questionnaire)) return null;

  const linesQ = input.questions.find(
    (item) => String(item.export_field || '').trim() === FORMS_BOT_LINES_FIELD,
  );
  const moreQ = input.questions.find(
    (item) => String(item.export_field || '').trim() === FORMS_BOT_LINES_MORE_FIELD,
  );
  if (!linesQ && !moreQ) return null;

  const missing = missingQuestions(input.questions, input.alreadySaved);
  const pendingId = String(input.pendingQuestionId || '').trim();
  const pending = pendingId ? input.questions.find((item) => item.id === pendingId) : undefined;
  const pendingField = String(pending?.export_field || '').trim();
  const firstMissingField = String(missing[0]?.export_field || '').trim();

  const onLines =
    (pending ? pendingField === FORMS_BOT_LINES_FIELD : firstMissingField === FORMS_BOT_LINES_FIELD) &&
    Boolean(linesQ && missing.some((item) => item.id === linesQ.id));
  const onMore =
    (pending ? pendingField === FORMS_BOT_LINES_MORE_FIELD : firstMissingField === FORMS_BOT_LINES_MORE_FIELD) &&
    Boolean(moreQ && missing.some((item) => item.id === moreQ.id));

  if (!onLines && !onMore) return null;
  const target = onLines ? linesQ! : moreQ!;

  if (onMore && moreQ && isLinesMoreDoneAnswer(input.inbound)) {
    return {
      kind: 'answers',
      accepted: [{ questionId: moreQ.id, text: 'não', type: 'text' }],
      summary: 'sem mais materiais',
      detail: 'recebimento RSU encerrado',
    };
  }

  const materials = materialsForCompany(Number(input.questionnaire.companyOdooId || 0));
  const reading = interpretBagCounts(input.inbound, materials);

  if (!reading.understood.length || reading.unknown.length) {
    const unknown =
      reading.unknown.length > 0
        ? reading.unknown
        : ['informe a quantidade e a sigla. Ex.: 8 pet, 10 pap'];
    return {
      kind: 'reask',
      text: [
        bagClarification([], unknown),
        '',
        'Não gravo quantidade nem sigla sozinhas. Envie de novo no formato: quantidade + sigla.',
      ].join('\n'),
      pendingQuestionId: target.id,
    };
  }

  const payload = JSON.stringify(
    reading.understood.map((item) => ({ code: item.code, quantity: item.quantity })),
  );
  const summary = reading.understood.map((item) => `${item.quantity} ${item.code}`).join(', ');
  return {
    kind: 'answers',
    accepted: [{ questionId: target.id, text: payload, type: 'text' }],
    summary,
    detail: 'recebimento RSU qty+sigla',
  };
}

function mergeBagCounts(items: BagCount[]): BagCount[] {
  const byCode = new Map<string, BagCount>();
  for (const item of items) {
    const prev = byCode.get(item.code);
    if (!prev) {
      byCode.set(item.code, { ...item });
      continue;
    }
    const qty = Number(prev.quantity) + Number(item.quantity);
    byCode.set(item.code, { ...prev, quantity: String(qty) });
  }
  return [...byCode.values()];
}

/** Monta a compra local com variantes Bag por sigla. */
export async function materializeRsuRecebimento(input: {
  cycleId: string;
  companyOdooId: string;
  sourcePresetId: string;
  occurrenceDate: string;
  vendor: string;
  linesAnswer: string;
  moreAnswer: string;
}): Promise<FormDocument | null> {
  const companyId = Number(input.companyOdooId || 0) || undefined;
  const fromLines = countsFromAnswer(input.linesAnswer, companyId) || [];
  const fromMore =
    input.moreAnswer && !isLinesMoreDoneAnswer(input.moreAnswer)
      ? countsFromAnswer(input.moreAnswer, companyId) || []
      : [];
  const items = mergeBagCounts([...fromLines, ...fromMore]);
  if (!items.length || !String(input.vendor || '').trim()) {
    console.warn(`forms-bot: ciclo ${input.cycleId} recebimento RSU sem fornecedor ou sem qty+sigla`);
    return null;
  }

  const previous = await documentForCycle(input.cycleId);
  const header: Record<string, string> = {
    vendor: input.vendor.trim(),
    order_deadline: input.occurrenceDate ? input.occurrenceDate.slice(0, 10) : '',
    source: 'bot',
    source_cycle_id: input.cycleId,
    source_preset_id: input.sourcePresetId,
  };
  const lines = items.map((item) => ({
    values: {
      product: 'Bag',
      quantity: item.quantity,
      uom: 'Unidade',
      bag_type: item.code,
      bag_type_name: item.name,
    },
  }));
  const docId = previous?.id || (await createFormDocument('purchase', { companyOdooId: input.companyOdooId })).id;
  const saved = await saveFormDocument(docId, {
    title: items.map((item) => `${item.quantity} ${item.code}`).join(', '),
    status: previous ? undefined : 'draft',
    header,
    lines,
  });
  await markDocSyncPending(saved.id);
  scheduleOdooPush(saved.id);
  return (await getFormDocument(saved.id)) || saved;
}

async function documentForCycle(cycleId: string): Promise<FormDocument | undefined> {
  const rows = await many<{ id: string }>(
    `SELECT id FROM forms_documents
     WHERE kind = 'purchase' AND header_json LIKE $1
     ORDER BY created_at DESC LIMIT 1`,
    [`%"source_cycle_id":"${cycleId}"%`],
  );
  return rows[0] ? await getFormDocument(rows[0].id) : undefined;
}

/** JSON de qty+sigla já validado — não passa por “produto novo”. */
export function isBagCountsAnswerJson(text: string): boolean {
  const raw = String(text || '').trim();
  if (!raw.startsWith('[')) return false;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed) || !parsed.length) return false;
    return parsed.every((row) => {
      if (!row || typeof row !== 'object') return false;
      const item = row as { code?: unknown; quantity?: unknown };
      return String(item.code || '').trim() && String(item.quantity || '').trim();
    });
  } catch {
    return false;
  }
}

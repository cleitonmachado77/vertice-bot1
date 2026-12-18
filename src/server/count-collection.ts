import { isBagSeparationPreset } from './bag-materials.js';
import { isFardoProductionPreset } from './fardo-counts.js';
import { isFardoEntregaPreset } from './fardo-entrega.js';
import { isLinesMoreDoneAnswer, isMarkedNewValue, markNewValue, unmarkNewValue } from './forms-bot-fields.js';
import type { Questionnaire, QuestionnaireQuestion } from './questionnaires.js';

/** Lembrete depois de cada lista. Sem “número da opção”, para o número continuar sendo resposta. */
export const COUNT_CONTINUE_HINT =
  'Pode mandar mais. Quando terminar, diga não. Digite menu para voltar às opções.';

export type CountPendingBag = { qty: number; raw: string; rest: string };

export type OpenCountState<T> = {
  open: true;
  understood: T[];
  pending?: CountPendingBag;
};

export function isRepeatableCountQuestionnaire(
  questionnaire: Pick<Questionnaire, 'sourcePresetId' | 'formKind' | 'name'>,
): boolean {
  const preset = {
    id: questionnaire.sourcePresetId,
    kind: questionnaire.formKind,
    name: questionnaire.name,
  };
  return isBagSeparationPreset(preset) || isFardoProductionPreset(preset) || isFardoEntregaPreset(preset);
}

export function isCountDoneAnswer(text: string): boolean {
  return isLinesMoreDoneAnswer(text);
}

export function markOpenCount<T>(state: OpenCountState<T>): string {
  return markNewValue(JSON.stringify(state));
}

export function readOpenCount<T>(text: string): OpenCountState<T> | null {
  const raw = String(text || '').trim();
  if (!raw) return null;
  const body = isMarkedNewValue(raw) ? unmarkNewValue(raw) : raw;
  try {
    const parsed = JSON.parse(body) as OpenCountState<T> | T[];
    if (Array.isArray(parsed)) {
      return parsed.length ? { open: true, understood: parsed } : null;
    }
    if (parsed && typeof parsed === 'object' && Array.isArray(parsed.understood)) {
      return {
        open: true,
        understood: parsed.understood,
        pending: parsed.pending,
      };
    }
  } catch {
    return null;
  }
  return null;
}

/** Fecha a coleta aberta no JSON final que a gravação do estoque já lê. */
export function finalizeOpenCountAnswer(text: string): string | null {
  const state = readOpenCount<Record<string, string>>(text);
  if (!state?.understood.length || state.pending) return null;
  return JSON.stringify(state.understood);
}

export function countQuestionField(question: Pick<QuestionnaireQuestion, 'export_field' | 'body'>): boolean {
  const field = String(question.export_field || '').trim();
  return field === 'fardo_run' || field === 'fardo_entrega' || field === 'qty_on_hand';
}

export function describeOpenCount(text: string): string {
  const state = readOpenCount<{ code?: string; quantity?: string; bags?: string; fardos?: string }>(text);
  if (!state?.understood.length) return '';
  return state.understood
    .map((item) => {
      if (item.bags && item.fardos) return `${item.bags} bags ${item.code} → ${item.fardos} fardo`;
      return `${item.quantity || ''} ${item.code || ''}`.trim();
    })
    .join(', ');
}

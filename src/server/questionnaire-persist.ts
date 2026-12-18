import { checkAgroCatalogAnswers } from './agro-answer-check.js';
import {
  agroAnswerDate,
  agroAnswerQuantity,
  agroDateIsValid,
  isAgroBotKind,
  isAgroDateField,
} from './agro-bot-fields.js';
import { zonedNow } from './clock.js';
import { one, withTransaction } from './db.js';
import {
  FORMS_BOT_LINES_FIELD,
  FORMS_BOT_LINES_MORE_FIELD,
  isMarkedNewValue,
  markNewValue,
} from './forms-bot-fields.js';
import { fardoSaleListsCompanyVendors, resolveCatalogValue, unknownLineProducts } from './forms-bot-match.js';
import { isFormKind } from './forms-fields.js';
import type { MediaUnderstanding } from './media-understand.js';
import {
  markCycleCompleted,
  markCycleInProgress,
  missingQuestions,
  upsertAnswers,
  type CycleAnswer,
} from './questionnaire-cycles.js';
import type { ExtractedAnswer } from './questionnaire-extraction.js';
import { isFullyAnswered } from './questionnaire-rules.js';
import type { QuestionnaireQuestion } from './questionnaires.js';
import { isBagCountsAnswerJson } from './rsu-recebimento.js';

async function expandFormsCatalogAnswers(input: {
  questions: QuestionnaireQuestion[];
  accepted: ExtractedAnswer[];
  formKind?: string;
  companyOdooId?: string;
  contactId?: string;
}): Promise<ExtractedAnswer[]> {
  const kindRaw = String(input.formKind || '').trim();
  if (!input.accepted.length) return input.accepted;
  if (isAgroBotKind(kindRaw)) {
    const today = zonedNow().date;
    const byId = new Map(input.questions.map((item) => [item.id, item]));
    const normalized = input.accepted.flatMap((item) => {
      const field = String(byId.get(item.questionId)?.export_field || '').trim();
      if (isAgroDateField(field)) {
        if (!agroDateIsValid(item.text, today)) return [];
        return [{ ...item, text: agroAnswerDate(item.text, today) }];
      }
      if (field === 'plantedQty' || field === 'quantity') {
        const qty = agroAnswerQuantity(item.text);
        return qty ? [{ ...item, text: qty }] : [];
      }
      return [item];
    });
    return checkAgroCatalogAnswers({
      kind: kindRaw,
      companyOdooId: String(input.companyOdooId || '').trim(),
      contactId: input.contactId,
      questions: input.questions,
      accepted: normalized,
    });
  }
  if (!isFormKind(kindRaw)) return input.accepted;
  const companyOdooId = String(input.companyOdooId || '').trim() || '1';
  const byId = new Map(input.questions.map((item) => [item.id, item]));
  const out: ExtractedAnswer[] = [];
  for (const item of input.accepted) {
    const question = byId.get(item.questionId);
    const field = String(question?.export_field || '').trim();
    if (field === FORMS_BOT_LINES_FIELD || field === FORMS_BOT_LINES_MORE_FIELD) {
      // Recebimento/Separação RSU: JSON qty+sigla já validado — nunca “produto novo”.
      if (isBagCountsAnswerJson(item.text)) {
        out.push(item);
        continue;
      }
      const unknown = item.confirmedNew
        ? []
        : await unknownLineProducts({ kind: kindRaw, field, text: item.text, companyOdooId });
      out.push(unknown.length ? { ...item, text: markNewValue(item.text) } : item);
      continue;
    }
    if (!field) {
      out.push(item);
      continue;
    }
    const companyVendors = fardoSaleListsCompanyVendors(input.questions);
    const resolved = await resolveCatalogValue({
      kind: kindRaw,
      fieldKey: field,
      raw: item.text,
      companyOdooId,
      companyOdooVendors: companyVendors,
    });
    if (!resolved.matched && PARTNER_FIELDS.has(field)) {
      const asProduct = await resolveCatalogValue({
        kind: kindRaw,
        fieldKey: 'product',
        raw: item.text,
        companyOdooId,
      });
      if (asProduct.matched) {
        console.warn(`questionnaire: "${item.text}" é produto, não ${field} — descartado`);
        continue;
      }
      if (!item.confirmedNew) {
        out.push({ ...item, text: markNewValue(resolved.value || item.text) });
        continue;
      }
    }
    out.push({ ...item, text: resolved.value || item.text });
  }
  return out;
}

const PARTNER_FIELDS = new Set(['vendor', 'customer']);

export async function persistAcceptedAnswers(input: {
  cycleId: string;
  questions: QuestionnaireQuestion[];
  alreadySaved: CycleAnswer[];
  accepted: ExtractedAnswer[];
  media: MediaUnderstanding;
  mediaUrl: string;
  formKind?: string;
  companyOdooId?: string;
}): Promise<{
  answers: CycleAnswer[];
  missing: QuestionnaireQuestion[];
  complete: boolean;
  /** Perguntas com valor fora do catálogo aguardando “sim” (marca “[novo?]”). */
  pendingNew: string[];
}> {
  const cycle = await one<{ contact_id: string }>(
    `SELECT contact_id FROM questionnaire_cycles WHERE id = $1`,
    [input.cycleId],
  );
  return withTransaction(async () => {
    const accepted = await expandFormsCatalogAnswers({
      questions: input.questions,
      accepted: input.accepted,
      formKind: input.formKind,
      companyOdooId: input.companyOdooId,
      contactId: cycle?.contact_id || '',
    });
    const answers = accepted.length
      ? await upsertAnswers(
          input.cycleId,
          accepted.map((item) => ({
            questionId: item.questionId,
            text: item.text,
            type: item.type,
            mediaUrl: item.type === 'text' ? '' : input.media.mediaUrl || input.mediaUrl,
          })),
        )
      : input.alreadySaved;
    let missing = missingQuestions(input.questions, answers);
    const complete = isFullyAnswered(input.questions, answers);
    if (!complete && missing.length === 0) {
      missing = input.questions.filter(
        (question) =>
          !answers.some((row) => row.question_id === question.id && row.answer_text.trim()),
      );
    }
    await syncCycleProgress(
      input.cycleId,
      complete,
      accepted.length > 0 || input.alreadySaved.length > 0,
    );
    const pendingNew = answers
      .filter((row) => isMarkedNewValue(row.answer_text))
      .map((row) => row.question_id);
    return { answers, missing, complete, pendingNew };
  });
}

async function syncCycleProgress(cycleId: string, complete: boolean, engaged: boolean): Promise<void> {
  if (complete) {
    // O documento e o push ao Odoo não seguram a resposta no WhatsApp.
    await markCycleCompleted(cycleId, { materialize: 'later' });
    return;
  }
  if (engaged) await markCycleInProgress(cycleId);
}

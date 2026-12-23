import {
  BAG_SEPARATION_PRESET_ID,
  bagClarification,
  interpretBagCounts,
  materialsForCompany,
  type BagCount,
} from './bag-materials.js';
import { FARDO_PRODUCTION_PRESET_ID, fardoClarification, interpretFardoRuns, type FardoRun } from './fardo-counts.js';
import { answerFardoEntrega } from './fardo-entrega.js';
import { answerFardoSale, partialSalePrompt } from './fardo-sale.js';
import { agroSuggestionPrompt } from './agro-answer-check.js';
import { AGRO_CONTINUE_HINT, isAgroBotKind } from './agro-bot-fields.js';
import { agroQuestionBody } from './agro-extract.js';
import { isFormsBotQuestionnaire } from './forms-bot-agenda.js';
import {
  buildFormsBotGuidedPrompt,
  buildFormsCatalogBrief,
  isFormsCatalogListAsk,
  openCatalogListReply,
  parseCatalogListCursor,
  shouldForceCatalogIndexCapture,
  tryFormsCatalogListReply,
  tryResolveCatalogIndexAnswer,
} from './forms-bot-catalog-context.js';
import {
  FORMS_BOT_LINES_FIELD,
  FORMS_BOT_LINES_MORE_FIELD,
  FARDO_RUN_FIELD,
  FARDO_SALE_FIELD,
  fixedLinesProduct,
  hasExplicitUnit,
  isConfirmCorrectionAnswer,
  isConfirmYesAnswer,
  isLinesMoreDoneAnswer,
  isMarkedNewValue,
  isQuantityOnly,
  linesProductAwaitingQuantity,
  markPendingProduct,
  mentionsNoMoreLines,
  parseQtyProductChunks,
  unmarkNewValue,
} from './forms-bot-fields.js';
import { fardoSaleListsCompanyVendors, listCatalogOptionsForField, unknownLineProducts } from './forms-bot-match.js';
import { isFormKind } from './forms-fields.js';
import {
  CONFIRM_CORRECTION_REPLY,
  confirmPromptText,
  confirmQuestionAwaiting,
  describeLinesAnswer,
  isConfirmCorrectionPrompt,
  isConfirmQuestion,
  tryConfirmCapture,
  tryLateLinesCapture,
} from './forms-bot-closing.js';
import type { MediaUnderstanding } from './media-understand.js';
import { missingQuestions, type CycleAnswer } from './questionnaire-cycles.js';
import type { ExtractedAnswer } from './questionnaire-extraction.js';
import { defaultQuestionnaireReply } from './questionnaire-replies.js';
import type { Questionnaire, QuestionnaireQuestion } from './questionnaires.js';
import { captureRsuRecebimento } from './rsu-recebimento.js';
import { COUNT_CONTINUE_HINT, isCountDoneAnswer, markOpenCount, readOpenCount } from './count-collection.js';

export { describeLinesAnswer };
export { buildFormsCatalogBrief as catalogContextBrief };
export { isFormsCatalogListAsk as isCatalogListAsk };
export { tryFormsCatalogListReply as tryCatalogListReply };

export type FormsBotCapture =
  | { kind: 'list'; text: string; pendingQuestionId: string }
  | { kind: 'reask'; text: string; pendingQuestionId: string }
  | { kind: 'answers'; accepted: ExtractedAnswer[]; summary: string; detail: string };

export function promptQuestionId(missing: QuestionnaireQuestion[]): string {
  return missing[0]?.id || '';
}

/** Captura linhas Forms (vários “N kg de produto”) sem LLM. */
export function tryFormsLinesCapture(input: {
  inbound: string;
  questions: QuestionnaireQuestion[];
  alreadySaved: CycleAnswer[];
  pendingQuestionId?: string;
}): ExtractedAnswer[] | null {
  const missing = missingQuestions(input.questions, input.alreadySaved);
  const linesQ = missing.find(
    (item) => String(item.export_field || '').trim() === FORMS_BOT_LINES_FIELD,
  );
  const moreQ = missing.find(
    (item) => String(item.export_field || '').trim() === FORMS_BOT_LINES_MORE_FIELD,
  );
  if (!linesQ && !moreQ) return null;

  const pendingId = String(input.pendingQuestionId || '').trim();
  const pending = pendingId ? input.questions.find((item) => item.id === pendingId) : undefined;
  const pendingField = String(pending?.export_field || '').trim();
  const askingOtherField =
    Boolean(pending) &&
    pendingField !== FORMS_BOT_LINES_FIELD &&
    pendingField !== FORMS_BOT_LINES_MORE_FIELD;

  const chunks = parseQtyProductChunks(input.inbound);
  // Perguntando outro campo (ex.: fornecedor), só vira linha o que é claramente linha:
  // unidade explícita ou vários itens — “3 Irmãos” continua sendo nome.
  if (askingOtherField && !(chunks.length > 1 || hasExplicitUnit(input.inbound))) return null;
  if (chunks.length) {
    const accepted: ExtractedAnswer[] = [];
    if (linesQ) {
      accepted.push({
        questionId: linesQ.id,
        text: JSON.stringify(
          chunks.map((chunk) => ({ product: chunk.product, quantity: chunk.quantity })),
        ),
        type: 'text',
      });
    } else if (moreQ) {
      accepted.push({
        questionId: moreQ.id,
        text: chunks.map((chunk) => `${chunk.quantity} de ${chunk.product}`).join('; '),
        type: 'text',
      });
    }
    if (moreQ && linesQ && mentionsNoMoreLines(input.inbound)) {
      accepted.push({ questionId: moreQ.id, text: 'não', type: 'text' });
    }
    return accepted;
  }

  // “3” escolheu SUCATA DE FERRO e o bot perguntou a quantidade → “20 kg”.
  const savedLines = linesQ
    ? String(input.alreadySaved.find((row) => row.question_id === linesQ.id)?.answer_text || '')
    : '';
  const chosenProduct = linesProductAwaitingQuantity(savedLines);
  const linesAsked = pending ? pendingField === FORMS_BOT_LINES_FIELD : missing[0]?.id === linesQ?.id;
  // Também quando o bot pulou para “Mais produtos?” sem ter gravado a quantidade.
  if (!askingOtherField && linesQ && chosenProduct && isQuantityOnly(input.inbound)) {
    return [
      {
        questionId: linesQ.id,
        text: JSON.stringify([{ product: chosenProduct, quantity: input.inbound.trim() }]),
        type: 'text',
      },
    ];
  }

  // “Qtd de ABACATE?” → “50”: produto vem do padrão, só a quantidade é do usuário.
  const fixedProduct = fixedLinesProduct(linesQ);
  if (linesQ && fixedProduct && linesAsked && isQuantityOnly(input.inbound)) {
    return [
      {
        questionId: linesQ.id,
        text: JSON.stringify([{ product: fixedProduct, quantity: input.inbound.trim() }]),
        type: 'text',
      },
    ];
  }

  if (moreQ && !linesQ && isLinesMoreDoneAnswer(input.inbound)) {
    if (pendingId && pendingId !== moreQ.id) return null;
    return [{ questionId: moreQ.id, text: 'não', type: 'text' }];
  }
  return null;
}

/** Faltantes: catálogo guiado no Forms Bot, lista numerada nos demais. */
export async function missingPromptFor(
  questionnaire: Questionnaire,
  missing: QuestionnaireQuestion[],
  answers: CycleAnswer[] = [],
  contactId = '',
): Promise<string> {
  if (!missing.length) return '';
  if (isFormsBotQuestionnaire(questionnaire)) {
    const waitingProduct =
      String(missing[0]?.export_field || '').trim() === FORMS_BOT_LINES_FIELD
        ? linesProductAwaitingQuantity(
            String(answers.find((row) => row.question_id === missing[0]?.id)?.answer_text || ''),
          )
        : '';
    if (waitingProduct) return `Qual a quantidade de ${waitingProduct}?`;
    const partialSale = partialSalePrompt(
      missing[0],
      String(answers.find((row) => row.question_id === missing[0]?.id)?.answer_text || ''),
    );
    if (partialSale) return partialSale;
    const pendingNew = markedAnswerFor(missing[0], answers);
    if (pendingNew) return newValuePrompt(questionnaire, missing[0], pendingNew);
    if (isConfirmQuestion(missing[0])) return confirmPromptText(questionnaire.questions, answers);
    const guided = await buildFormsBotGuidedPrompt({ questionnaire, questions: missing });
    if (guided.trim()) return guided;
  }
  if (isAgroBotKind(questionnaire.formKind)) {
    const rejected = missing.find((question) => markedAnswerFor(question, answers));
    if (rejected) {
      const suggestion = await agroSuggestionPrompt(
        questionnaire.companyOdooId,
        rejected,
        markedAnswerFor(rejected, answers),
        contactId,
      );
      const rest = missing
        .filter((question) => question.id !== rejected.id && !markedAnswerFor(question, answers))
        .map((question) => agroQuestionBody(questionnaire.formKind, String(question.export_field || ''), question.body));
      return [suggestion, ...rest, AGRO_CONTINUE_HINT].filter(Boolean).join('\n');
    }
    const questions = missing
      .map((question) => agroQuestionBody(questionnaire.formKind, String(question.export_field || ''), question.body))
      .join('\n');
    return [questions, AGRO_CONTINUE_HINT].filter(Boolean).join('\n\n');
  }
  return missing.map((item, index) => `${index + 1}) ${item.body}`).join('\n');
}

function markedAnswerFor(question: QuestionnaireQuestion | undefined, answers: CycleAnswer[]): string {
  if (!question) return '';
  const text = String(answers.find((row) => row.question_id === question.id)?.answer_text || '');
  return isMarkedNewValue(text) ? unmarkNewValue(text) : '';
}

function isLinesField(question: QuestionnaireQuestion): boolean {
  const field = String(question.export_field || '').trim();
  return field === FORMS_BOT_LINES_FIELD || field === FORMS_BOT_LINES_MORE_FIELD;
}

function partnerLabel(question: QuestionnaireQuestion): string {
  return String(question.export_field || '').trim() === 'customer' ? 'cliente' : 'fornecedor';
}

const RESEND_LINES_HINT = 'mande produto e quantidade de novo (ex.: 50 kg de abacate)';

/** “Não encontrei X… é novo?” — fornecedor/cliente com a lista; produtos com o que faltou no cadastro. */
async function newValuePrompt(
  questionnaire: Questionnaire,
  question: QuestionnaireQuestion,
  value: string,
): Promise<string> {
  if (isLinesField(question)) {
    const kind = String(questionnaire.formKind || '').trim();
    const unknown = isFormKind(kind)
      ? await unknownLineProducts({
          kind,
          field: String(question.export_field || '').trim(),
          text: value,
          companyOdooId: String(questionnaire.companyOdooId || '').trim() || '1',
        })
      : [];
    const names = unknown.length ? unknown.map((name) => `“${name}”`).join(', ') : `“${describeLinesAnswer(value)}”`;
    return [
      `Não encontrei no cadastro de produtos: ${names}.`,
      `É produto novo? Responda *sim* para cadastrar, ou ${RESEND_LINES_HINT}.`,
    ].join('\n');
  }
  const label = partnerLabel(question);
  const list = await buildFormsBotGuidedPrompt({ questionnaire, questions: [question] });
  return [
    `Não encontrei “${value}” entre os ${label === 'cliente' ? 'clientes' : 'fornecedores'} cadastrados.`,
    `Se for um ${label} novo, responda *sim* para cadastrar. Se não, escolha o número na lista:`,
    '',
    list,
  ].join('\n');
}

/** Resposta ao “é novo?”: “sim” grava sem a marca; “não/corrigir” pede de novo. */
async function tryNewValueConfirm(input: {
  inbound: string;
  questionnaire: Questionnaire;
  questions: QuestionnaireQuestion[];
  alreadySaved: CycleAnswer[];
  pendingQuestionId: string;
}): Promise<FormsBotCapture | null> {
  const target = missingQuestions(input.questions, input.alreadySaved)[0];
  const value = markedAnswerFor(target, input.alreadySaved);
  if (!target || !value) return null;
  if (input.pendingQuestionId && input.pendingQuestionId !== target.id) return null;
  if (isConfirmYesAnswer(input.inbound)) {
    return {
      kind: 'answers',
      accepted: [{ questionId: target.id, text: value, type: 'text', confirmedNew: true }],
      summary: `${describeLinesAnswer(value)} (cadastro novo)`,
      detail: 'valor novo confirmado',
    };
  }
  if (isConfirmCorrectionAnswer(input.inbound)) {
    const text = isLinesField(target)
      ? `Certo! Então ${RESEND_LINES_HINT}.`
      : [
          `Certo! Escolha o número do ${partnerLabel(target)} na lista:`,
          '',
          await buildFormsBotGuidedPrompt({ questionnaire: input.questionnaire, questions: [target] }),
        ].join('\n');
    return { kind: 'reask', text, pendingQuestionId: target.id };
  }
  return null;
}

/** Resumo do que foi gravado, sem os valores que ainda aguardam “é novo?”. */
export function acceptedSummary(accepted: ExtractedAnswer[], skipQuestionIds: string[]): string {
  const skip = new Set(skipQuestionIds);
  return accepted
    .filter((item) => !skip.has(item.questionId) && !isLinesMoreDoneAnswer(item.text))
    .map((item) => describeLinesAnswer(item.text))
    .filter(Boolean)
    .join('; ');
}

/** defaultQuestionnaireReply, mas sem numerar perguntas Forms (conflita com “1) opção”). */
export async function formsAwareMissingReply(input: {
  questionnaire: Questionnaire;
  questions: QuestionnaireQuestion[];
  answers: CycleAnswer[];
  missing: QuestionnaireQuestion[];
  media: MediaUnderstanding;
  contactName: string;
  contactId?: string;
}): Promise<string> {
  const base = defaultQuestionnaireReply(
    input.questions,
    input.answers,
    input.missing,
    false,
    input.media,
    input.contactName,
  );
  if (!isFormsBotQuestionnaire(input.questionnaire) || !input.missing.length) return base;
  const prompt = await missingPromptFor(
    input.questionnaire,
    input.missing,
    input.answers,
    input.contactId || '',
  );
  const intro = base.split('\n')[0] || 'Recebi.';
  return [intro, prompt].filter(Boolean).join('\n');
}

/** Atalhos determinísticos do Forms Bot; null se a mensagem não for desse fluxo. */
export async function tryFormsBotCapture(input: {
  inbound: string;
  questionnaire: Questionnaire;
  questions: QuestionnaireQuestion[];
  alreadySaved: CycleAnswer[];
  history: { direction: string; text: string }[];
  pendingQuestionId?: string;
}): Promise<FormsBotCapture | null> {
  if (!isFormsBotQuestionnaire(input.questionnaire)) return null;

  const bagCapture = captureBagCount(input);
  if (bagCapture) return bagCapture;
  const fardoCapture = captureFardoRun(input);
  if (fardoCapture) return fardoCapture;
  const entregaCapture = await answerFardoEntrega(input);
  if (entregaCapture) return entregaCapture;
  const customerWithSale = await captureCustomerWithSale(input);
  if (customerWithSale) return customerWithSale;
  const saleCapture = await answerFardoSale(input);
  if (saleCapture) return saleCapture;
  const rsuRecebimento = captureRsuRecebimento(input);
  if (rsuRecebimento) return rsuRecebimento;

  const catalogListReply = await tryFormsCatalogListReply({
    inbound: input.inbound,
    questionnaire: input.questionnaire,
    history: input.history,
  });
  if (catalogListReply) {
    return {
      kind: 'list',
      text: catalogListReply,
      pendingQuestionId:
        questionIdForCatalogList(input.questionnaire, catalogListReply) ||
        promptQuestionId(missingQuestions(input.questions, input.alreadySaved)),
    };
  }

  const pendingQuestionId = String(input.pendingQuestionId || '').trim();

  const newValue = await tryNewValueConfirm({ ...input, pendingQuestionId });
  if (newValue) return newValue;

  const confirm = tryConfirmCapture({ ...input, pendingQuestionId });
  if (confirm?.kind === 'yes') {
    return { kind: 'answers', accepted: confirm.accepted, summary: '', detail: 'confirmação Forms' };
  }
  if (confirm?.kind === 'correct') {
    return { kind: 'reask', text: CONFIRM_CORRECTION_REPLY, pendingQuestionId: confirm.questionId };
  }
  const confirmQuestion = confirmQuestionAwaiting({ ...input, pendingQuestionId });
  const lastBot = [...input.history].reverse().find((item) => item.direction === 'OUTBOUND')?.text || '';
  if (confirmQuestion && !isConfirmCorrectionPrompt(lastBot)) {
    return {
      kind: 'reask',
      text: confirmPromptText(input.questions, input.alreadySaved),
      pendingQuestionId: confirmQuestion.id,
    };
  }
  const listedAgain = openCatalogListReply({ inbound: input.inbound, history: input.history });
  if (listedAgain) {
    return {
      kind: 'reask',
      text: listedAgain,
      pendingQuestionId:
        questionIdForCatalogList(input.questionnaire, listedAgain) ||
        promptQuestionId(missingQuestions(input.questions, input.alreadySaved)),
    };
  }
  const late = tryLateLinesCapture(input);
  if (late) {
    return { kind: 'answers', accepted: late.accepted, summary: late.summary, detail: 'linhas após encerramento' };
  }

  const forceCatalogIndex = shouldForceCatalogIndexCapture(
    input.inbound,
    input.questionnaire,
    input.alreadySaved,
    pendingQuestionId,
  );
  const switched = await tryExplicitPartnerSwitch(input);
  if (switched) return switched;
  // Antes do número sozinho: “fornecedor 2, 50 kg de abacate” também resolve como “fornecedor 2”.
  const combined = await tryLeadingIndexWithLines({ ...input, pendingQuestionId });
  if (combined) return combined;
  const catalogIndex = await tryResolveCatalogIndexAnswer({
    inbound: input.inbound,
    questionnaire: input.questionnaire,
    history: input.history,
    alreadySaved: input.alreadySaved,
    pendingQuestionId,
  });
  if (catalogIndex) {
    const question = input.questions.find((item) => item.id === catalogIndex.questionId);
    const linesPick = String(question?.export_field || '').trim() === FORMS_BOT_LINES_FIELD;
    return {
      kind: 'answers',
      accepted: [
        {
          questionId: catalogIndex.questionId,
          text: linesPick ? markPendingProduct(catalogIndex.value) : catalogIndex.value,
          type: 'text',
        },
      ],
      summary: catalogIndex.value,
      detail: linesPick ? 'produto aguardando quantidade' : 'catálogo Forms por número',
    };
  }
  if (forceCatalogIndex) {
    const again = await buildFormsBotGuidedPrompt({
      questionnaire: input.questionnaire,
      questions: missingQuestions(input.questions, input.alreadySaved),
    });
    return {
      kind: 'reask',
      text: ['Não consegui identificar a opção. Escolha de novo o número:', again]
        .filter(Boolean)
        .join('\n\n'),
      pendingQuestionId:
        questionIdForCatalogList(input.questionnaire, again) ||
        promptQuestionId(missingQuestions(input.questions, input.alreadySaved)),
    };
  }

  const linesQuestion = input.questions.find(
    (item) => String(item.export_field || '').trim() === FORMS_BOT_LINES_FIELD,
  );
  const waitingProduct = linesProductAwaitingQuantity(
    String(input.alreadySaved.find((row) => row.question_id === linesQuestion?.id)?.answer_text || ''),
  );
  const askedField = String(
    input.questions.find((item) => item.id === pendingQuestionId)?.export_field || '',
  ).trim();
  const askingLines =
    !askedField || askedField === FORMS_BOT_LINES_FIELD || askedField === FORMS_BOT_LINES_MORE_FIELD;
  if (linesQuestion && waitingProduct && askingLines && isLinesMoreDoneAnswer(input.inbound)) {
    return {
      kind: 'reask',
      text: `Ainda falta a quantidade de ${waitingProduct}.`,
      pendingQuestionId: linesQuestion.id,
    };
  }

  const linesCapture = tryFormsLinesCapture({
    inbound: input.inbound,
    questions: input.questions,
    alreadySaved: input.alreadySaved,
    pendingQuestionId,
  });
  if (!linesCapture?.length) return null;
  const summary = linesCapture
    .filter((item) => !isLinesMoreDoneAnswer(item.text))
    .map((item) => describeLinesAnswer(item.text))
    .join('; ');
  return {
    kind: 'answers',
    accepted: linesCapture,
    summary,
    detail: 'linhas Forms (atalho)',
  };
}

/**
 * Venda de fardos com o cliente em aberto: “9   tet 4073 kg” é cliente + fardos.
 * Com um espaço só (“10 pet 6449 kg”) não dá para saber se 10 é cliente ou quantidade: pergunta.
 */
async function captureCustomerWithSale(input: {
  inbound: string;
  questionnaire: Questionnaire;
  questions: QuestionnaireQuestion[];
  alreadySaved: CycleAnswer[];
  history: { direction: string; text: string }[];
  pendingQuestionId?: string;
}): Promise<FormsBotCapture | null> {
  const customer = missingQuestions(input.questions, input.alreadySaved).find(
    (item) => String(item.export_field || '').trim() === 'customer',
  );
  if (!customer || !input.questions.some((item) => item.export_field === FARDO_SALE_FIELD)) return null;
  const pendingId = String(input.pendingQuestionId || '').trim();
  if (pendingId && pendingId !== customer.id) return null;

  const lead = /^\s*(\d{1,3})(?:\s*[;\-–—]\s*|\s*,\s+|\s{2,})(\p{L}[\s\S]*)$/u.exec(input.inbound);
  if (!lead) {
    const unclear = /^\s*(\d{1,3}) (?!fardos?\b)\p{L}[\s\S]*\d/iu.exec(input.inbound);
    if (!unclear || Number(unclear[1]) < 2) return null;
    const rest = input.inbound.trim().slice(unclear[1].length).trim();
    return {
      kind: 'reask',
      text: [
        `Não ficou claro se ${unclear[1]} é o cliente ou a quantidade de fardos.`,
        `Se for o cliente: “${unclear[1]}, ${rest}”.`,
        `Se for a quantidade: “${unclear[1]} fardos ${rest}”.`,
      ].join('\n'),
      pendingQuestionId: customer.id,
    };
  }
  const index = await tryResolveCatalogIndexAnswer({ ...input, inbound: lead[1], pendingQuestionId: customer.id });
  if (!index) return null;
  const sale = await answerFardoSale({ ...input, inbound: lead[2], pendingQuestionId: customer.id });
  // Sem isto o número do cliente seria lido como quantidade de fardos.
  if (sale?.kind !== 'answers') return sale;
  return {
    ...sale,
    accepted: [{ questionId: index.questionId, text: index.value, type: 'text' }, ...sale.accepted],
    summary: sale.detail === 'venda de fardos' ? `${index.value}; ${sale.summary}` : sale.summary,
  };
}

// “4, 100 kg…”, “fornecedor 2, 50 kg…”, “2 e 50 kg…”. Vírgula só com espaço depois (“4,5 kg” é quantidade).
const LEADING_INDEX_RE =
  /^\s*(?:(?:fornecedor|cliente|produto|op[cç][aã]o|n[uú]mero)\s*)?(\d{1,3})(?:\s*[;\-–—]|\s*,(?=\s)|\s+e\s+)\s*(\S[\s\S]*)$/iu;

const EXPLICIT_PARTNER_INDEX_RE =
  /^\s*(fornecedor|cliente)\s+(?:n[º°o]?\.?\s*)?(\d{1,3})(?![\d.,]\d)\s*(?:[,;\-–—]\s*|\s+e\s+)?([\s\S]*)$/iu;

/**
 * “fornecedor 2” (opcionalmente com linhas) quando o campo JÁ tem valor: troca pelo item 2
 * do catálogo e avisa a troca. Campo vazio/“[novo?]” segue o fluxo normal da lista.
 */
async function tryExplicitPartnerSwitch(input: {
  inbound: string;
  questionnaire: Questionnaire;
  questions: QuestionnaireQuestion[];
  alreadySaved: CycleAnswer[];
}): Promise<FormsBotCapture | null> {
  const match = EXPLICIT_PARTNER_INDEX_RE.exec(input.inbound);
  if (!match) return null;
  const kind = String(input.questionnaire.formKind || '').trim();
  if (!isFormKind(kind)) return null;
  const fieldKey = match[1].toLowerCase() === 'cliente' ? 'customer' : 'vendor';
  const question = input.questions.find((item) => String(item.export_field || '').trim() === fieldKey);
  if (!question) return null;
  const previous = String(
    input.alreadySaved.find((row) => row.question_id === question.id)?.answer_text || '',
  ).trim();
  if (!previous || isMarkedNewValue(previous)) return null;

  const options = await listCatalogOptionsForField(
    kind,
    fieldKey,
    String(input.questionnaire.companyOdooId || '').trim() || '1',
    { companyOdooVendors: fardoSaleListsCompanyVendors(input.questionnaire.questions) },
  );
  const chosen = options[Number(match[2]) - 1]?.value;
  if (!chosen) return null;

  const rest = String(match[3] || '').trim();
  const lines = rest
    ? tryFormsLinesCapture({ inbound: rest, questions: input.questions, alreadySaved: input.alreadySaved })
    : [];
  if (rest && !lines?.length) return null;

  const label = fieldKey === 'customer' ? 'cliente' : 'fornecedor';
  const change =
    chosen === previous ? `${label}: ${chosen}` : `${label} alterado para ${chosen} (antes: ${previous})`;
  const lineItems = lines || [];
  return {
    kind: 'answers',
    accepted: [{ questionId: question.id, text: chosen, type: 'text' }, ...lineItems],
    summary: [change, acceptedSummary(lineItems, [])].filter(Boolean).join('; '),
    detail: `troca de ${label} por número`,
  };
}

/** Número da lista + linhas na mesma mensagem: grava a opção do catálogo e as linhas. */
async function tryLeadingIndexWithLines(input: {
  inbound: string;
  questionnaire: Questionnaire;
  questions: QuestionnaireQuestion[];
  alreadySaved: CycleAnswer[];
  history: { direction: string; text: string }[];
  pendingQuestionId: string;
}): Promise<FormsBotCapture | null> {
  const lead = LEADING_INDEX_RE.exec(input.inbound);
  if (!lead) return null;
  const rest = lead[2];
  if (!parseQtyProductChunks(rest).length) return null;
  const catalogIndex = await tryResolveCatalogIndexAnswer({
    inbound: lead[1],
    questionnaire: input.questionnaire,
    history: input.history,
    alreadySaved: input.alreadySaved,
    pendingQuestionId: input.pendingQuestionId,
  });
  if (!catalogIndex) return null;
  const withIndex: CycleAnswer[] = [
    ...input.alreadySaved,
    {
      id: catalogIndex.questionId,
      cycle_id: '',
      question_id: catalogIndex.questionId,
      answer_text: catalogIndex.value,
      answer_type: 'text',
      media_url: '',
    },
  ];
  // O número já respondeu a pergunta pendente; o restante é avaliado como linhas.
  const lines = tryFormsLinesCapture({ inbound: rest, questions: input.questions, alreadySaved: withIndex });
  if (!lines?.length) return null;
  return {
    kind: 'answers',
    accepted: [{ questionId: catalogIndex.questionId, text: catalogIndex.value, type: 'text' }, ...lines],
    summary: [
      catalogIndex.value,
      ...lines.filter((item) => !isLinesMoreDoneAnswer(item.text)).map((item) => describeLinesAnswer(item.text)),
    ].join('; '),
    detail: 'catálogo Forms por número + linhas',
  };
}

/** Separação de Bags: só “50 pts” (quantidade e sigla). Não passa pelo modelo. */
function captureBagCount(input: {
  inbound: string;
  questionnaire: Questionnaire;
  questions: QuestionnaireQuestion[];
  alreadySaved: CycleAnswer[];
  pendingQuestionId?: string;
}): FormsBotCapture | null {
  const question = input.questions.find((item) => String(item.export_field || '').trim() === 'qty_on_hand');
  if (!question) return null;
  const isBag =
    String(input.questionnaire.sourcePresetId || '') === BAG_SEPARATION_PRESET_ID ||
    String(question.body || '').startsWith('Quantidade e sigla');
  if (!isBag) return null;
  const missing = missingQuestions(input.questions, input.alreadySaved);
  if (!missing.some((item) => item.id === question.id)) return null;
  const pendingId = String(input.pendingQuestionId || '').trim();
  const answering = pendingId ? pendingId === question.id : missing[0]?.id === question.id;
  if (!answering) return null;

  const saved = String(input.alreadySaved.find((row) => row.question_id === question.id)?.answer_text || '');
  const previous = readOpenCount<BagCount>(saved)?.understood || readBagPartial(saved);
  if (isCountDoneAnswer(input.inbound)) {
    if (!previous.length) {
      return {
        kind: 'reask',
        text: bagClarification([], ['informe a quantidade e o tipo. Ex.: 50 pap, 20 pet']),
        pendingQuestionId: question.id,
      };
    }
    const summary = previous.map((item) => `${item.quantity} ${item.code}`).join(', ');
    return {
      kind: 'answers',
      accepted: [
        {
          questionId: question.id,
          text: JSON.stringify(previous.map((item) => ({ code: item.code, quantity: item.quantity }))),
          type: 'text',
        },
      ],
      summary,
      detail: 'separação de bags',
    };
  }
  const materials = materialsForCompany(Number(input.questionnaire.companyOdooId || 0));
  const reading = interpretBagCounts(input.inbound, materials);
  const understood = mergeBagCounts(previous, reading.understood);
  if (!reading.understood.length && !reading.unknown.length) {
    return {
      kind: 'reask',
      text: bagClarification([], ['informe a quantidade e o tipo. Ex.: 50 pap, 20 pet']),
      pendingQuestionId: question.id,
    };
  }
  if (reading.unknown.length) {
    const text = bagClarification(understood, reading.unknown);
    if (!understood.length) return { kind: 'reask', text, pendingQuestionId: question.id };
    return {
      kind: 'answers',
      accepted: [{ questionId: question.id, text: markOpenCount({ open: true, understood }), type: 'text' }],
      summary: `${text}\n\n${COUNT_CONTINUE_HINT}`,
      detail: 'separação de bags parcial',
    };
  }
  const summary = understood.map((item) => `${item.quantity} ${item.code} (${item.name})`).join(', ');
  return {
    kind: 'answers',
    accepted: [{ questionId: question.id, text: markOpenCount({ open: true, understood }), type: 'text' }],
    summary: `Entendi: ${summary}.\n\n${COUNT_CONTINUE_HINT}`,
    detail: 'separação de bags aberta',
  };
}

/** Converter BAGS para Fardos: “10 pts, 1 fardo” — o fardo sai no mesmo tipo do bag. */
function captureFardoRun(input: {
  inbound: string;
  questionnaire: Questionnaire;
  questions: QuestionnaireQuestion[];
  alreadySaved: CycleAnswer[];
  pendingQuestionId?: string;
}): FormsBotCapture | null {
  const question = input.questions.find((item) => String(item.export_field || '').trim() === FARDO_RUN_FIELD);
  if (!question) return null;
  const isFardo =
    String(input.questionnaire.sourcePresetId || '') === FARDO_PRODUCTION_PRESET_ID ||
    String(question.body || '').startsWith('Quantos bags');
  if (!isFardo) return null;
  const missing = missingQuestions(input.questions, input.alreadySaved);
  if (!missing.some((item) => item.id === question.id)) return null;
  const pendingId = String(input.pendingQuestionId || '').trim();
  const answering = pendingId ? pendingId === question.id : missing[0]?.id === question.id;
  if (!answering) return null;

  const saved = String(input.alreadySaved.find((row) => row.question_id === question.id)?.answer_text || '');
  const open = readOpenCount<FardoRun>(saved);
  const previous = open?.understood || readFardoPartial(saved);
  const pending = open?.pending;
  if (isCountDoneAnswer(input.inbound)) {
    if (pending) {
      return {
        kind: 'reask',
        text: `Ainda falta quantos fardos saíram de ${pending.raw}. Ex.: 1 fardo`,
        pendingQuestionId: question.id,
      };
    }
    if (!previous.length) {
      return {
        kind: 'reask',
        text: fardoClarification([], ['informe os bags e os fardos. Ex.: 10 pap, 1 fardo']),
        pendingQuestionId: question.id,
      };
    }
    const summary = previous.map((item) => `${item.bags} bags ${item.code} → ${item.fardos} fardo`).join(', ');
    return {
      kind: 'answers',
      accepted: [
        {
          questionId: question.id,
          text: JSON.stringify(previous.map((item) => ({ code: item.code, bags: item.bags, fardos: item.fardos }))),
          type: 'text',
        },
      ],
      summary,
      detail: 'produção de fardos',
    };
  }
  const materials = materialsForCompany(Number(input.questionnaire.companyOdooId || 0));
  const reading = interpretFardoRuns(input.inbound, materials, { pending, keepPending: true });
  const understood = mergeFardoRuns(previous, reading.understood);
  if (!reading.understood.length && !reading.unknown.length && !reading.pending) {
    return {
      kind: 'reask',
      text: fardoClarification([], ['informe os bags e os fardos. Ex.: 10 pap, 1 fardo']),
      pendingQuestionId: question.id,
    };
  }
  if (reading.unknown.length) {
    const text = fardoClarification(understood, reading.unknown);
    if (!understood.length && !reading.pending) return { kind: 'reask', text, pendingQuestionId: question.id };
    return {
      kind: 'answers',
      accepted: [
        {
          questionId: question.id,
          text: markOpenCount({ open: true, understood, pending: reading.pending }),
          type: 'text',
        },
      ],
      summary: `${text}\n\n${COUNT_CONTINUE_HINT}`,
      detail: 'produção de fardos parcial',
    };
  }
  if (reading.pending && !reading.understood.length) {
    return {
      kind: 'answers',
      accepted: [
        {
          questionId: question.id,
          text: markOpenCount({ open: true, understood, pending: reading.pending }),
          type: 'text',
        },
      ],
      summary: `Anotei ${reading.pending.raw}. Quantos fardos saíram desse tipo?\n\n${COUNT_CONTINUE_HINT}`,
      detail: 'produção de fardos aberta',
    };
  }
  const summary = understood.map((item) => `${item.bags} bags ${item.code} → ${item.fardos} fardo`).join(', ');
  const wait = reading.pending ? `\nAnotei ${reading.pending.raw}. Quantos fardos saíram desse tipo?` : '';
  return {
    kind: 'answers',
    accepted: [
      {
        questionId: question.id,
        text: markOpenCount({ open: true, understood, pending: reading.pending }),
        type: 'text',
      },
    ],
    summary: `Entendi: ${summary}.${wait}\n\n${COUNT_CONTINUE_HINT}`,
    detail: 'produção de fardos aberta',
  };
}

function readFardoPartial(text: string): FardoRun[] {
  if (!isMarkedNewValue(text)) return [];
  try {
    const parsed = JSON.parse(unmarkNewValue(text)) as { understood?: FardoRun[] };
    return Array.isArray(parsed.understood) ? parsed.understood : [];
  } catch {
    return [];
  }
}

function mergeFardoRuns(previous: FardoRun[], next: FardoRun[]): FardoRun[] {
  const byCode = new Map<string, FardoRun>();
  for (const item of [...previous, ...next]) {
    const current = byCode.get(item.code);
    if (!current) {
      byCode.set(item.code, { ...item });
      continue;
    }
    current.bags = String(Number(current.bags) + Number(item.bags));
    current.fardos = String(Number(current.fardos) + Number(item.fardos));
  }
  return [...byCode.values()];
}

function readBagPartial(text: string): BagCount[] {
  if (!isMarkedNewValue(text)) return [];
  try {
    const parsed = JSON.parse(unmarkNewValue(text)) as { understood?: BagCount[] };
    return Array.isArray(parsed.understood) ? parsed.understood : [];
  } catch {
    return [];
  }
}

function mergeBagCounts(previous: BagCount[], next: BagCount[]): BagCount[] {
  const byCode = new Map<string, BagCount>();
  for (const item of [...previous, ...next]) {
    const current = byCode.get(item.code);
    if (!current) {
      byCode.set(item.code, { ...item });
      continue;
    }
    current.quantity = String(Number(current.quantity) + Number(item.quantity));
  }
  return [...byCode.values()];
}

/**
 * Lista enviada (“Fornecedor — escolha o número…”) → pergunta que ela responde.
 * Lista de produtos responde a pergunta de linhas. '' se o texto não for uma lista conhecida.
 */
export function questionIdForCatalogList(questionnaire: Questionnaire, text: string): string {
  const cursor = parseCatalogListCursor(text);
  if (!cursor) return '';
  const keys = cursor.fieldKey === 'product' ? ['product', FORMS_BOT_LINES_FIELD] : [cursor.fieldKey];
  for (const key of keys) {
    const question = questionnaire.questions.find((item) => String(item.export_field || '').trim() === key);
    if (question) return question.id;
  }
  return '';
}

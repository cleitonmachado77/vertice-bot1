import {
  agroAnswerAreaHa,
  agroAnswerDate,
  agroAnswerQuantity,
  agroDateIsValid,
  isAgroBotKind,
  isAgroDateField,
  looksLikeAgroAreaMeasure,
  stripAgroOptionPrefix,
} from './agro-bot-fields.js';
import { findCatalogProduct } from './agro-match.js';
import type { AgroProduct } from './agro-model.js';
import { matchScopedPlot, matchScopedProperty, type ProducerScope } from './agro-producer-scope.js';
import type { ExtractedAnswer } from './questionnaire-extraction.js';
import type { QuestionnaireQuestion } from './questionnaires.js';

const QTY_FIELDS = new Set(['plantedQty', 'quantity']);

function fieldOf(question: QuestionnaireQuestion): string {
  return String(question.export_field || '').trim();
}

/** Extração determinística do Agro: sigla, data com espaço, muda e m² não dependem do modelo. */
export function extractAgroAnswers(input: {
  kind: string;
  missing: QuestionnaireQuestion[];
  message: string;
  products: AgroProduct[];
  scope: ProducerScope | null;
  today: string;
}): ExtractedAnswer[] {
  if (!isAgroBotKind(input.kind) || !input.missing.length) return [];
  const raw = String(input.message || '').trim();
  if (!raw) return [];
  const text = stripAgroOptionPrefix(raw) || raw;
  const missingByField = new Map(input.missing.map((question) => [fieldOf(question), question]));
  const out: ExtractedAnswer[] = [];
  const used = new Set<string>();

  const take = (field: string, value: string) => {
    const question = missingByField.get(field);
    if (!question || !value || used.has(question.id)) return;
    used.add(question.id);
    out.push({ questionId: question.id, text: value, type: 'text' });
  };

  if (input.scope && missingByField.has('propertyName')) {
    const property = matchScopedProperty(input.scope.properties, text);
    if (property) take('propertyName', property.name);
  }

  for (const question of input.missing) {
    const field = fieldOf(question);
    if (!isAgroDateField(field)) continue;
    const source = agroDateIsValid(text, input.today) ? text : raw;
    if (agroDateIsValid(source, input.today)) take(field, agroAnswerDate(source, input.today));
  }

  const product = findCatalogProduct(input.products, text) || findCatalogProduct(input.products, raw);
  if (product) take('productName', product.sigla || product.name);

  const areaHa = agroAnswerAreaHa(text) || agroAnswerAreaHa(raw);
  if (areaHa) {
    if (missingByField.has('areaPlanned')) take('areaPlanned', areaHa);
    else if (missingByField.has('areaHarvested')) take('areaHarvested', areaHa);
  }

  if (input.scope && missingByField.has('plotName') && !looksLikeAgroAreaMeasure(text)) {
    const plot = matchScopedPlot(input.scope.properties, text);
    if (plot) take('plotName', plot.plot.code || plot.plot.name);
  }

  const qtyField = [...QTY_FIELDS].find((field) => missingByField.has(field));
  if (
    qtyField &&
    !used.has(missingByField.get(qtyField)!.id) &&
    !looksLikeAgroAreaMeasure(text) &&
    !agroDateIsValid(text, input.today)
  ) {
    const qty = agroAnswerQuantity(text);
    const onlyShortNumber = /^\d{1,2}$/.test(text.trim());
    // “1” com talhão ainda pendente é código de talhão, não quantidade.
    const plotStillOpen = missingByField.has('plotName');
    if (qty && !(onlyShortNumber && plotStillOpen)) take(qtyField, qty);
  }

  return out;
}

export function agroQuestionBody(kind: string, field: string, fallback: string): string {
  if (!isAgroBotKind(kind)) return fallback;
  if (field === 'plotName') return 'Qual o código do talhão?';
  return fallback;
}

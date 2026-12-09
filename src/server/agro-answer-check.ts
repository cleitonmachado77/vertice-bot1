import { listAgroCatalog } from './agro-catalog.js';
import { isAgroBotKind, type AgroBotKind } from './agro-bot-fields.js';
import { findByName, findCatalogProduct, fold, suggestClosest, type SuggestOption } from './agro-match.js';
import {
  matchScopedPlot,
  matchScopedProperty,
  producerScopeForContact,
  type ProducerScope,
} from './agro-producer-scope.js';
import { markNewValue } from './forms-bot-fields.js';
import type { ExtractedAnswer } from './questionnaire-extraction.js';
import type { QuestionnaireQuestion } from './questionnaires.js';

type Catalog = Awaited<ReturnType<typeof listAgroCatalog>>;

const CACHE_MS = 30_000;
const cache = new Map<string, { at: number; catalog: Catalog }>();

async function catalogFor(companyId: string): Promise<Catalog> {
  const hit = cache.get(companyId);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.catalog;
  const catalog = await listAgroCatalog(companyId);
  cache.set(companyId, { at: Date.now(), catalog });
  return catalog;
}

/** Plantio pode abrir talhão novo; nas demais abas a área precisa existir. */
function checkedField(kind: AgroBotKind, field: string): boolean {
  if (field === 'productName' || field === 'propertyName') return true;
  if (field === 'partnerName') return kind === 'agro_entrega';
  if (field === 'plotName') return kind !== 'agro_plantio';
  return false;
}

function plots(catalog: Catalog) {
  return catalog.properties.flatMap((property) => property.plots);
}

function matches(catalog: Catalog, field: string, raw: string, scope: ProducerScope | null): boolean {
  if (field === 'propertyName') {
    if (!scope) return true;
    return Boolean(matchScopedProperty(scope.properties, raw));
  }
  if (scope && field === 'plotName') return Boolean(matchScopedPlot(scope.properties, raw));
  if (field === 'productName') return Boolean(findCatalogProduct(catalog.products, raw));
  if (field === 'partnerName') return Boolean(findByName(catalog.buyers.map((item) => item.name), raw));
  const needle = fold(raw);
  return plots(catalog).some((plot) => [plot.code, plot.name, plot.label].some((key) => key && fold(key) === needle));
}

function options(catalog: Catalog, field: string, scope: ProducerScope | null): SuggestOption[] {
  if (scope && field === 'propertyName') {
    return scope.properties.map((item) => ({ label: item.name, keys: [item.name] }));
  }
  if (scope && field === 'plotName') {
    return scope.properties.flatMap((property) =>
      property.plots.map((plot) => ({ label: plot.label, keys: [plot.code, plot.name] })),
    );
  }
  if (field === 'productName') {
    return catalog.products.map((item) => ({
      label: item.sigla ? `${item.sigla} (${item.name})` : item.name,
      keys: [item.sigla || '', item.name],
    }));
  }
  if (field === 'partnerName') return catalog.buyers.map((item) => ({ label: item.name, keys: [item.name] }));
  return plots(catalog).map((plot) => ({ label: plot.label, keys: [plot.code, plot.name] }));
}

/** Respostas do Agro fora do cadastro ficam marcadas e a pergunta continua pendente (só aceita o que está mapeado). */
export async function checkAgroCatalogAnswers(input: {
  kind: string;
  companyOdooId: string;
  contactId?: string;
  questions: QuestionnaireQuestion[];
  accepted: ExtractedAnswer[];
}): Promise<ExtractedAnswer[]> {
  if (!isAgroBotKind(input.kind)) return input.accepted;
  const kind = input.kind;
  const byId = new Map(input.questions.map((item) => [item.id, item]));
  const fieldOf = (item: ExtractedAnswer) => String(byId.get(item.questionId)?.export_field || '').trim();
  if (!input.accepted.some((item) => checkedField(kind, fieldOf(item)))) return input.accepted;
  const companyId = input.companyOdooId || '1';
  const [catalog, scope] = await Promise.all([
    catalogFor(companyId),
    producerScopeForContact(companyId, input.contactId || ''),
  ]);
  return input.accepted.map((item) => {
    const field = fieldOf(item);
    if (!checkedField(kind, field) || matches(catalog, field, item.text, scope)) return item;
    return { ...item, text: markNewValue(item.text) };
  });
}

const NOUN: Record<string, string> = {
  productName: 'o produto',
  partnerName: 'o local de entrega',
  plotName: 'a área',
  propertyName: 'a propriedade',
};

/** “Não encontrei X. Você quis dizer: …?” com 2–3 cadastros parecidos. */
export async function agroSuggestionPrompt(
  companyOdooId: string,
  question: QuestionnaireQuestion,
  raw: string,
  contactId = '',
): Promise<string> {
  const field = String(question.export_field || '').trim();
  const companyId = companyOdooId || '1';
  const [catalog, scope] = await Promise.all([
    catalogFor(companyId),
    producerScopeForContact(companyId, contactId),
  ]);
  if (scope && field === 'propertyName' && !scope.properties.length) {
    return `${scope.producerName} ainda não tem propriedade cadastrada.`;
  }
  const closest = suggestClosest(raw, options(catalog, field, scope));
  const head = `Não encontrei ${NOUN[field] || 'esse valor'} “${raw}” no cadastro.`;
  const hint = closest.length ? `Você quis dizer: ${closest.join(', ')}?` : '';
  return [head, hint, question.body].filter(Boolean).join('\n');
}

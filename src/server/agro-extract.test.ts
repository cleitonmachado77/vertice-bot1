import assert from 'node:assert/strict';
import test from 'node:test';
import { extractAgroAnswers } from './agro-extract.js';
import type { AgroProduct } from './agro-model.js';
import type { QuestionnaireQuestion } from './questionnaires.js';

const product = (id: string, sigla: string, name: string) => ({ id, sigla, name }) as AgroProduct;
const question = (id: string, field: string, body: string): QuestionnaireQuestion =>
  ({
    id,
    body,
    expected_type: 'text',
    export_field: field,
  }) as QuestionnaireQuestion;

const PRODUCTS = [
  product('6', 'ACH', 'ALFACE CRESPA HIDRO - PCTE'),
  product('7', 'ACK', 'ALFACE CRESPA - KG'),
  product('8', 'ALC', 'ALFACE CRESPA - PCTE'),
];

const SCOPE = {
  producerId: 'p1',
  producerName: 'Francisco Stramowski',
  properties: [
    {
      id: 'prop1',
      name: 'Sítio São Jorge',
      plots: [
        { id: 't1', code: '1', name: '1', label: '1' },
        { id: 't2', code: '2', name: '2', label: '2' },
      ],
    },
  ],
};

const MISSING = [
  question('q1', 'propertyName', 'Qual é a propriedade?'),
  question('q2', 'plantedOn', 'Qual a data do plantio?'),
  question('q3', 'productName', 'Qual o produto?'),
  question('q4', 'plantedQty', 'Qual a quantidade plantada?'),
  question('q5', 'plotName', 'Qual o código do talhão?'),
];

test('extrai sigla, quantidade e data com espaço numa mensagem Agro', () => {
  const answers = extractAgroAnswers({
    kind: 'agro_plantio',
    missing: MISSING,
    message: 'ACH 400 unidade 70 metros quadrados',
    products: PRODUCTS,
    scope: SCOPE,
    today: '2026-12-18',
  });
  assert.equal(answers.find((item) => item.questionId === 'q3')?.text, 'ACH');
  assert.equal(answers.find((item) => item.questionId === 'q4')?.text, '400');
  assert.equal(answers.find((item) => item.questionId === 'q5'), undefined);
});

test('sigla sozinha responde o produto', () => {
  const answers = extractAgroAnswers({
    kind: 'agro_plantio',
    missing: MISSING.filter((item) => item.export_field !== 'propertyName' && item.export_field !== 'plantedOn'),
    message: 'ACK',
    products: PRODUCTS,
    scope: SCOPE,
    today: '2026-12-18',
  });
  assert.equal(answers.find((item) => item.questionId === 'q3')?.text, 'ACK');
});

test('data com espaço e propriedade do produtor', () => {
  const date = extractAgroAnswers({
    kind: 'agro_plantio',
    missing: MISSING,
    message: '17 12 2026',
    products: PRODUCTS,
    scope: SCOPE,
    today: '2026-12-18',
  });
  assert.equal(date.find((item) => item.questionId === 'q2')?.text, '2026-12-17');
  const property = extractAgroAnswers({
    kind: 'agro_plantio',
    missing: MISSING,
    message: 'Sítio são Jorge',
    products: PRODUCTS,
    scope: SCOPE,
    today: '2026-12-18',
  });
  assert.equal(property.find((item) => item.questionId === 'q1')?.text, 'Sítio São Jorge');
});

test('número curto com talhão pendente não vira quantidade', () => {
  const answers = extractAgroAnswers({
    kind: 'agro_plantio',
    missing: MISSING.filter((item) => item.export_field === 'plantedQty' || item.export_field === 'plotName'),
    message: '1',
    products: PRODUCTS,
    scope: SCOPE,
    today: '2026-12-18',
  });
  assert.equal(answers.find((item) => item.questionId === 'q5')?.text, '1');
  assert.equal(answers.find((item) => item.questionId === 'q4'), undefined);
});

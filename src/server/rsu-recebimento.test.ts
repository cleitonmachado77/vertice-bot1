import assert from 'node:assert/strict';
import test from 'node:test';
import { tryFormsBotCapture } from './forms-bot-capture.js';
import { buildFormsBotQuestions } from './forms-bot.js';
import { RSU_RECEBIMENTO_PRESET_ID } from './rsu-fardo-menu.js';
import {
  captureRsuRecebimento,
  isBagCountsAnswerJson,
  isRsuRecebimentoPreset,
  RSU_RECEBIMENTO_LINES_QUESTION,
} from './rsu-recebimento.js';
import type { Questionnaire, QuestionnaireQuestion } from './questionnaires.js';

const COMPANY_ID = '20';

function recebimentoQuestions(): QuestionnaireQuestion[] {
  return [
    {
      id: 'vendor',
      questionnaire_id: `forms-preset:${RSU_RECEBIMENTO_PRESET_ID}`,
      body: 'Fornecedor?',
      expected_type: 'any',
      export_field: 'vendor',
      sort_order: 0,
      fixed_value: '',
    },
    {
      id: 'lines',
      questionnaire_id: `forms-preset:${RSU_RECEBIMENTO_PRESET_ID}`,
      body: RSU_RECEBIMENTO_LINES_QUESTION,
      expected_type: 'any',
      export_field: '__lines__',
      sort_order: 1,
      fixed_value: '',
    },
    {
      id: 'more',
      questionnaire_id: `forms-preset:${RSU_RECEBIMENTO_PRESET_ID}`,
      body: 'Mais materiais? (quantidade + sigla, ou “não”)',
      expected_type: 'any',
      export_field: '__lines_more__',
      sort_order: 2,
      fixed_value: '',
    },
  ];
}

function recebimentoQuestionnaire(questions = recebimentoQuestions()): Questionnaire {
  return {
    id: `forms-preset:${RSU_RECEBIMENTO_PRESET_ID}`,
    sourcePresetId: RSU_RECEBIMENTO_PRESET_ID,
    formKind: 'purchase',
    companyOdooId: COMPANY_ID,
    name: '[Forms] Compra · Recebimento de Materiais',
    questions,
  } as Questionnaire;
}

test('detecta preset de recebimento RSU', () => {
  assert.equal(isRsuRecebimentoPreset({ id: RSU_RECEBIMENTO_PRESET_ID, kind: 'purchase' }), true);
  assert.equal(
    isRsuRecebimentoPreset({ id: 'x', kind: 'purchase', name: 'Recebimento de Materiais' }),
    true,
  );
  assert.equal(isRsuRecebimentoPreset({ id: 'x', kind: 'sale', name: 'Recebimento de Materiais' }), false);
});

test('buildFormsBotQuestions do recebimento RSU pede qty+sigla', () => {
  const built = buildFormsBotQuestions({
    id: RSU_RECEBIMENTO_PRESET_ID,
    kind: 'purchase',
    name: 'Recebimento de Materiais',
    title: 'Recebimento',
    status: 'draft',
    header: {},
    lines: [],
    visible: { title: true, status: true, header: ['vendor'], lines: ['product', 'quantity'] },
    bot_enabled: true,
    bot_rules: {},
    company_odoo_id: COMPANY_ID,
  } as never);
  assert.deepEqual(
    built.questions.map((item) => item.exportField),
    ['vendor', '__lines__', '__lines_more__'],
  );
  assert.match(built.questions[1].body, /Quantidade e sigla/i);
});

test('recebimento RSU aceita só quantidade + sigla válida', () => {
  const questions = recebimentoQuestions();
  const questionnaire = recebimentoQuestionnaire(questions);
  const saved = [
    {
      id: 'a1',
      cycle_id: 'c1',
      question_id: 'vendor',
      answer_text: 'BRASILON',
      answer_type: 'text',
      media_url: '',
    },
  ];

  const ok = captureRsuRecebimento({
    inbound: '8 pet',
    questionnaire,
    questions,
    alreadySaved: saved,
    pendingQuestionId: 'lines',
  });
  assert.equal(ok?.kind, 'answers');
  if (ok?.kind !== 'answers') return;
  assert.equal(ok.accepted[0]?.questionId, 'lines');
  assert.equal(isBagCountsAnswerJson(ok.accepted[0]?.text || ''), true);
  assert.match(ok.summary, /8 PET/i);
});

test('recebimento RSU recusa quantidade sozinha, sigla sozinha e sigla inválida', () => {
  const questions = recebimentoQuestions();
  const questionnaire = recebimentoQuestionnaire(questions);
  const saved = [
    {
      id: 'a1',
      cycle_id: 'c1',
      question_id: 'vendor',
      answer_text: 'BRASILON',
      answer_type: 'text',
      media_url: '',
    },
  ];

  for (const inbound of ['8', 'pp', '8 pp', 'pet']) {
    const result = captureRsuRecebimento({
      inbound,
      questionnaire,
      questions,
      alreadySaved: saved,
      pendingQuestionId: 'lines',
    });
    assert.equal(result?.kind, 'reask', `deveria recusar: ${inbound}`);
  }
});

test('tryFormsBotCapture do recebimento não grava “8” sozinho', async () => {
  const questions = recebimentoQuestions();
  const questionnaire = recebimentoQuestionnaire(questions);
  const saved = [
    {
      id: 'a1',
      cycle_id: 'c1',
      question_id: 'vendor',
      answer_text: 'BRASILON',
      answer_type: 'text',
      media_url: '',
    },
  ];

  const rejected = await tryFormsBotCapture({
    inbound: '8',
    questionnaire,
    questions,
    alreadySaved: saved,
    history: [],
    pendingQuestionId: 'lines',
  });
  assert.equal(rejected?.kind, 'reask');

  const accepted = await tryFormsBotCapture({
    inbound: '8 pet',
    questionnaire,
    questions,
    alreadySaved: saved,
    history: [],
    pendingQuestionId: 'lines',
  });
  assert.equal(accepted?.kind, 'answers');
});

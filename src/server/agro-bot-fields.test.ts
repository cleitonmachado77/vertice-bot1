import assert from 'node:assert/strict';
import test from 'node:test';
import {
  agroAnswerAreaHa,
  agroAnswerDate,
  agroAnswerQuantity,
  agroAnswerYes,
  AGRO_CONTINUE_HINT,
  isAgroBotKind,
  stripAgroOptionPrefix,
} from './agro-bot-fields.js';
import { buildMainMenu, normalizeMenuForms } from './bot-menu-rules.js';

test('datas do WhatsApp do Agro viram o formato do registro', () => {
  assert.equal(agroAnswerDate('hoje', '2026-11-12'), '2026-11-12');
  assert.equal(agroAnswerDate('12/11/2026', '2026-11-01'), '2026-11-12');
  assert.equal(agroAnswerDate('2026-11-03', '2026-11-01'), '2026-11-03');
  assert.equal(agroAnswerDate('16/12/26', '2026-11-01'), '2026-12-16');
  assert.equal(agroAnswerDate('16 /12/26', '2026-11-01'), '2026-12-16');
  assert.equal(agroAnswerDate('17 12 2026', '2026-12-18'), '2026-12-17');
  assert.equal(agroAnswerDate('1 12 12 2026', '2026-12-18'), '2026-12-12');
  assert.equal(agroAnswerDate('32 12 2026', '2026-12-18'), '');
  assert.equal(agroAnswerYes('Sim'), true);
  assert.equal(agroAnswerYes('não'), false);
  assert.equal(isAgroBotKind('agro_entrega'), true);
  assert.equal(isAgroBotKind('sale'), false);
  assert.equal(agroAnswerAreaHa('70 metros'), '0.007');
  assert.equal(agroAnswerAreaHa('140 metros quadrados'), '0.014');
  assert.equal(agroAnswerAreaHa('600 metros linear'), '');
  assert.equal(agroAnswerQuantity('2 200 mudas de cada'), '200');
  assert.equal(stripAgroOptionPrefix('1 12 12 2026'), '12 12 2026');
});

test('lembrete do Agro não transforma a resposta em escolha de menu', () => {
  assert.match(AGRO_CONTINUE_HINT, /Digite menu/);
  assert.doesNotMatch(AGRO_CONTINUE_HINT, /número da opção/);
  assert.doesNotMatch(AGRO_CONTINUE_HINT, /Digite \*menu\*/);
});

test('menu principal separa Agro e RSU e oferece consultas Agro', () => {
  const forms = normalizeMenuForms([
    { questionnaire_id: 'forms-preset:p1', name: '[Forms] Compras · Ademir', form_kind: 'purchase' },
    { questionnaire_id: 'agro-preset:a1', name: '[Agro] Plantio · Semana', form_kind: 'agro_plantio' },
  ]);
  const node = buildMainMenu({ forms, cycles: [], attendant: false, title: 'Menu' });
  assert.deepEqual(
    node.options.map((option) => option.label),
    [
      'Vertice Agro',
      'Vertice RSU',
      'Listar produtos',
      'Listar fornecedores',
      'Listar áreas (talhões)',
    ],
  );
});

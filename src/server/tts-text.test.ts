import assert from 'node:assert/strict';
import test from 'node:test';
import { MAX_SPEECH_CHARS, speechText } from './tts-text.js';

test('fala sem marcação do WhatsApp nem emojis', () => {
  assert.equal(speechText('Oi *Ademir*! 🌱 Tudo _certo_?'), 'Oi Ademir! Tudo certo?');
});

test('menu numerado vira “Opção N”', () => {
  assert.equal(
    speechText('O que deseja fazer hoje?\n1) Plantio\n2. Colheita'),
    'O que deseja fazer hoje? Opção 1: Plantio. Opção 2: Colheita.',
  );
});

test('datas e exemplos ficam legíveis', () => {
  assert.equal(
    speechText('Qual a data? (hoje ou dd/mm/aaaa)'),
    'Qual a data? (hoje ou dia, mês e ano).',
  );
  assert.equal(speechText('Qual o produto? (sigla, ex.: ABA, CEN)'), 'Qual o produto? (sigla, exemplo: ABA, CEN).');
});

test('links não são soletrados e o texto respeita o limite', () => {
  assert.equal(speechText('Veja https://x.com/a?b=1'), 'Veja link enviado na mensagem.');
  const long = speechText(Array.from({ length: 900 }, () => 'Frase curta.').join('\n'));
  assert.ok(long.length <= MAX_SPEECH_CHARS);
  assert.ok(long.endsWith('.'));
});

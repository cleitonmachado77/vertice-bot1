import assert from 'node:assert/strict';
import test from 'node:test';
import {
  agroPlaceLabel,
  matchScopedPlot,
  matchScopedProperty,
  uniqueScopedProperty,
  type ProducerScope,
  type ScopedProperty,
} from './agro-producer-scope.js';

const properties: ScopedProperty[] = [
  {
    id: 'fazenda',
    name: 'Fazenda Wagner',
    plots: [
      { id: 'p1', code: '1', name: 'Horta', label: '1 · Horta' },
      { id: 'p6', code: '6', name: 'Estufa', label: '6' },
    ],
  },
  {
    id: 'sitio',
    name: 'Sítio Norte',
    plots: [{ id: 'n1', code: '1', name: 'Norte', label: '1 · Norte' }],
  },
];

test('casa a propriedade do produtor e ignora a dos outros', () => {
  assert.equal(matchScopedProperty(properties, 'Fazenda Wagner')?.id, 'fazenda');
  assert.equal(matchScopedProperty(properties, 'fazenda')?.id, 'fazenda');
  assert.equal(matchScopedProperty(properties, 'Sítio do vizinho'), undefined);
  assert.equal(matchScopedProperty([properties[0]], '')?.id, 'fazenda');
  assert.equal(matchScopedProperty(properties, ''), undefined);
});

test('uma propriedade só já identifica o sítio', () => {
  const one: ProducerScope = {
    producerId: 'p1',
    producerName: 'Francisco Stramowski',
    properties: [{ id: 'sitio', name: 'Sítio São Jorge', plots: [] }],
  };
  const many: ProducerScope = { ...one, properties };
  assert.equal(uniqueScopedProperty(one)?.name, 'Sítio São Jorge');
  assert.equal(uniqueScopedProperty(many), undefined);
  assert.equal(agroPlaceLabel(one), 'Sítio São Jorge');
  assert.equal(agroPlaceLabel(many), 'Fazenda Wagner / Sítio Norte');
});

test('talhão 1 ambíguo entre propriedades não escolhe sozinho', () => {
  assert.equal(matchScopedPlot(properties, '1'), undefined);
  assert.equal(matchScopedPlot(properties, '1', 'fazenda')?.plot.id, 'p1');
  assert.equal(matchScopedPlot(properties, '6')?.plot.id, 'p6');
  assert.equal(matchScopedPlot(properties, '9'), undefined);
});

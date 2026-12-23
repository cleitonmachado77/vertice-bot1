import assert from 'node:assert/strict';
import test from 'node:test';
import { odooVersion } from './odoo-client.js';

const config = { url: 'https://odoo.invalid', db: 'd', login: 'l', apiKey: 'k' };

test('429 do Odoo é tentado de novo e desiste depois de quatro recusas', async (t) => {
  const original = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = original;
  });
  let calls = 0;
  let refusals = 2;
  globalThis.fetch = (async () => {
    calls += 1;
    if (calls <= refusals) return new Response('', { status: 429, headers: { 'retry-after': '0' } });
    return new Response(JSON.stringify({ result: { server_version: '19' } }), { status: 200 });
  }) as typeof fetch;

  assert.deepEqual(await odooVersion(config), { server_version: '19' });
  assert.equal(calls, 3);

  calls = 0;
  refusals = 10;
  await assert.rejects(() => odooVersion(config), /Odoo HTTP 429/);
  assert.equal(calls, 4);
});
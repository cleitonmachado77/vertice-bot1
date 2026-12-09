import assert from 'node:assert/strict';
import test from 'node:test';
import { inboundContent } from './map.js';

test('áudio da Névoa: a URL fica em body.media.url', () => {
  const content = inboundContent({
    type: 'audio',
    body: { text: 'Áudio', media: { url: 'https://arquivos.exemplo/nota.ogg' } },
  });
  assert.equal(content.kind, 'audio');
  assert.equal(content.mediaUrl, 'https://arquivos.exemplo/nota.ogg');
});

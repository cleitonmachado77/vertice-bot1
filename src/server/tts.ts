import { randomUUID } from 'node:crypto';
import { getSetting, one, run } from './db.js';
import { route } from './http.js';
import { speechText } from './tts-text.js';

const KEEP_DAYS = 7;
const ID_PATTERN = /^[0-9a-f-]{36}$/;

export async function synthesizeSpeech(text: string): Promise<Buffer> {
  const apiKey = getSetting('agent_api_key');
  if (!apiKey) throw new Error('Chave da OpenAI não configurada');
  const model = getSetting('agent_tts_model', 'gpt-4o-mini-tts');
  const base = getSetting('agent_base_url').replace(/\/$/, '');
  const response = await fetch(`${base}/audio/speech`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model,
      voice: getSetting('agent_tts_voice', 'coral'),
      input: text,
      response_format: 'opus',
      // Só os modelos gpt-4o-*-tts aceitam instruções de estilo.
      ...(model.startsWith('gpt-4o')
        ? { instructions: 'Fale em português do Brasil, com calma e clareza, como um atendente atencioso.' }
        : {}),
    }),
    signal: AbortSignal.timeout(45_000),
  });
  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    throw new Error(`fala: ${response.status} ${detail.slice(0, 200)}`);
  }
  return Buffer.from(await response.arrayBuffer());
}

export async function storeAudio(bytes: Buffer): Promise<string> {
  const id = randomUUID();
  await run('INSERT INTO tts_audio(id, bytes) VALUES($1, $2)', [id, bytes]);
  await run(`DELETE FROM tts_audio WHERE created_at < NOW() - ($1 * INTERVAL '1 day')`, [KEEP_DAYS]);
  return id;
}

/**
 * Gera a nota de voz do texto e devolve a URL pública (HTTPS) que a Névoa baixa.
 * Vazio quando não há o que falar ou o site não tem URL pública configurada.
 */
export async function speechAudioUrl(text: string): Promise<string> {
  const base = getSetting('public_base_url').replace(/\/$/, '');
  if (!base) {
    console.warn('acessibilidade: configure a URL pública do site para enviar áudios');
    return '';
  }
  const spoken = speechText(text);
  if (!spoken) return '';
  const id = await storeAudio(await synthesizeSpeech(spoken));
  return `${base}/api/public/tts/${id}.ogg`;
}

export function registerTtsRoutes(): void {
  route('GET', '/api/public/tts/:file', async (ctx) => {
    const id = ctx.params.file.replace(/\.ogg$/, '');
    const row = ID_PATTERN.test(id)
      ? await one<{ bytes: Buffer }>('SELECT bytes FROM tts_audio WHERE id = $1', [id])
      : undefined;
    if (!row) {
      ctx.res.writeHead(404).end();
      return;
    }
    ctx.res.writeHead(200, {
      'content-type': 'audio/ogg; codecs=opus',
      'content-length': String(row.bytes.length),
      'cache-control': 'public, max-age=86400',
    });
    ctx.res.end(row.bytes);
  });
}

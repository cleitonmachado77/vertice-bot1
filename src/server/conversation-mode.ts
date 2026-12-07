import { one, run } from './db.js';
import { onlyOptionNumber, parseQtyProductChunks } from './forms-bot-fields.js';

/** Um modo por conversa. Entrar num fecha o intérprete dos outros. */
export type BotMode = {
  kind: 'menu' | 'offer' | 'question' | 'confirm' | 'day';
  dayResolved?: string;
  cycleId?: string;
  questionId?: string;
  field?: string;
  value?: string;
  names?: string[];
};

const PARTNER_OR_QTY = new Set([
  'vendor',
  'customer',
  'product',
  'name',
  'quantity',
  'qty',
  'input_qty',
  'qty_on_hand',
]);

export function isLoosePhrase(text: string): boolean {
  const raw = String(text || '').trim();
  if (!raw || onlyOptionNumber(raw)) return false;
  if (parseQtyProductChunks(raw).length) return false;
  return raw.split(/\s+/).filter(Boolean).length >= 4;
}

/** Frase longa em fornecedor, cliente, produto ou quantidade pede confirmação antes de gravar. */
export function shouldConfirmLoose(field: string, inbound: string): boolean {
  const key = String(field || '').trim();
  if (!key || key.startsWith('__')) return false;
  if (!PARTNER_OR_QTY.has(key)) return false;
  return isLoosePhrase(inbound);
}

export function looseConfirmPrompt(field: string, value: string): string {
  const label =
    field === 'vendor'
      ? 'fornecedor'
      : field === 'customer'
        ? 'cliente'
        : field === 'product'
          ? 'produto'
          : field === 'name'
            ? 'nome'
            : 'quantidade';
  const article = label === 'quantidade' ? 'a' : 'o';
  return `Anotei ${article} ${label} como ${value}? Responda 1 para confirmar.`;
}

export const AUDIO_MISSED =
  'Não consegui ouvir o áudio. Pode repetir por texto ou enviar o áudio de novo?';

export const OFFER_REPEAT_HINT = 'Você está escolhendo o próximo formulário.';

export async function readBotMode(conversationId: string): Promise<BotMode | undefined> {
  if (!conversationId) return undefined;
  const row = await one<{ bot_mode: string; bot_mode_json: string }>(
    `SELECT bot_mode, bot_mode_json FROM conversation_questionnaire_context WHERE conversation_id = $1`,
    [conversationId],
  );
  if (!row?.bot_mode) return undefined;
  let extra: Partial<BotMode> = {};
  try {
    extra = JSON.parse(row.bot_mode_json || '{}') as Partial<BotMode>;
  } catch {
    extra = {};
  }
  const kind = row.bot_mode;
  if (kind !== 'menu' && kind !== 'offer' && kind !== 'question' && kind !== 'confirm' && kind !== 'day') {
    return undefined;
  }
  return { ...extra, kind };
}

export async function saveBotMode(conversationId: string, mode: BotMode): Promise<void> {
  if (!conversationId) return;
  const current = await readBotMode(conversationId);
  const stored: BotMode = {
    ...mode,
    dayResolved: mode.dayResolved || current?.dayResolved || '',
  };
  const kind = stored.kind;
  const stamp = new Date().toISOString();
  await run(
    `INSERT INTO conversation_questionnaire_context(
       conversation_id, active_cycle_id, candidate_cycle_ids_json, awaiting_selection, updated_at,
       bot_mode, bot_mode_json
     ) VALUES($1, '', '[]', 0, $2, $3, $4)
     ON CONFLICT(conversation_id) DO UPDATE SET
       bot_mode = excluded.bot_mode,
       bot_mode_json = excluded.bot_mode_json,
       updated_at = excluded.updated_at`,
    [conversationId, stamp, kind, JSON.stringify(stored)],
  );
  if (kind !== 'menu') await clearMenuOpen(conversationId);
}

async function clearMenuOpen(conversationId: string): Promise<void> {
  await run(
    `UPDATE conversation_menu_state SET shown_at = '', updated_at = $2
     WHERE conversation_id = $1 AND shown_at <> ''`,
    [conversationId, new Date().toISOString()],
  );
}

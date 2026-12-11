import { many, one } from './db.js';
import { sendWhatsappVoice } from './nevoa.js';
import { speechAudioUrl } from './tts.js';

type AudioCandidate = {
  kind: string;
  text: string;
  phone: string;
  channel_id: string;
  contact_id: string;
  cycle_id: string;
  raw_json: string;
};

function rawCycleIds(rawJson: string): string[] {
  try {
    const raw = JSON.parse(rawJson || '{}') as { cycleIds?: unknown; cycleId?: unknown };
    const list = Array.isArray(raw.cycleIds) ? raw.cycleIds : [];
    return [...list, raw.cycleId].map((item) => String(item || '')).filter(Boolean);
  } catch {
    return [];
  }
}

/** Questionários da mensagem: pelo ciclo (ou ciclos do menu); sem ciclo, os padrões ativos do contato. */
async function questionnaireIdsFor(job: AudioCandidate): Promise<string[]> {
  const cycleIds = [...new Set([job.cycle_id, ...rawCycleIds(job.raw_json)].filter(Boolean))];
  if (cycleIds.length) {
    const rows = await many<{ questionnaire_id: string }>(
      'SELECT DISTINCT questionnaire_id FROM questionnaire_cycles WHERE id = ANY($1::text[])',
      [cycleIds],
    );
    return rows.map((row) => row.questionnaire_id);
  }
  if (!job.contact_id) return [];
  const rows = await many<{ questionnaire_id: string }>(
    `SELECT qa.questionnaire_id
     FROM questionnaire_assignments qa
     JOIN questionnaires q ON q.id = qa.questionnaire_id
     WHERE qa.contact_id = $1 AND q.active = 1 AND q.deleted_at = ''`,
    [job.contact_id],
  );
  return rows.map((row) => row.questionnaire_id);
}

/** A acessibilidade é do contato; o áudio só acompanha mensagens dos padrões Agro/RSU. */
export async function outboundWantsAudio(job: AudioCandidate): Promise<boolean> {
  if (job.kind !== 'text' || !job.text.trim() || !job.contact_id) return false;
  const contact = await one<{ audio_accessibility: number }>(
    'SELECT audio_accessibility FROM contacts WHERE id = $1',
    [job.contact_id],
  );
  if (Number(contact?.audio_accessibility) !== 1) return false;
  const questionnaireIds = await questionnaireIdsFor(job);
  return questionnaireIds.some((id) => id.startsWith('agro-preset:') || id.startsWith('forms-preset:'));
}

/** Depois do texto, manda a mesma mensagem em nota de voz. Falha só registra no log: o texto já foi entregue. */
export async function sendAccessibleAudio(job: AudioCandidate): Promise<void> {
  try {
    if (!(await outboundWantsAudio(job))) return;
    const url = await speechAudioUrl(job.text);
    if (!url) return;
    await sendWhatsappVoice({ phone: job.phone, url, channelIntegrationId: job.channel_id || undefined });
  } catch (error) {
    console.warn('acessibilidade: áudio não enviado', error instanceof Error ? error.message : error);
  }
}

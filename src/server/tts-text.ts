/** Limite de entrada do endpoint de fala da OpenAI. */
export const MAX_SPEECH_CHARS = 4096;

const EMOJI = /[\p{Extended_Pictographic}\u{FE0F}\u{200D}]/gu;

function speakLine(raw: string): string {
  let line = raw
    .replace(/https?:\/\/\S+/g, 'link enviado na mensagem')
    .replace(EMOJI, '')
    .replace(/[*_~`]/g, '')
    .replace(/^\s*[•·▪►\-–—]\s+/, '')
    .replace(/\bdd\/mm\/aaaa\b/gi, 'dia, mês e ano')
    .replace(/\bex\.:\s*/gi, 'exemplo: ')
    .replace(/\s+[—–]\s+/g, ', ')
    .replace(/\s+/g, ' ')
    .trim();
  const option = /^(\d{1,2})\s*[).]\s+(.+)$/.exec(line);
  if (option) line = `Opção ${option[1]}: ${option[2]}`;
  return line;
}

/** Texto do WhatsApp → texto para falar: sem marcação, emojis e com menus numerados legíveis. */
export function speechText(text: string): string {
  const lines = String(text || '')
    .split(/\r?\n/)
    .map(speakLine)
    .filter(Boolean)
    .map((line) => (/[.!?:;,]$/.test(line) ? line : `${line}.`));
  const spoken = lines.join(' ');
  if (spoken.length <= MAX_SPEECH_CHARS) return spoken;
  const cut = spoken.slice(0, MAX_SPEECH_CHARS);
  const end = cut.lastIndexOf('. ');
  return end > 0 ? cut.slice(0, end + 1) : cut;
}

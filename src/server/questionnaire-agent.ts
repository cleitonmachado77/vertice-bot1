import { completeChat, type ChatMessage } from './agent.js';
import { getSetting } from './db.js';
import { understandInbound, type MediaUnderstanding } from './media-understand.js';
import {
  missingQuestions,
  rememberCyclePrompt,
  type ActiveCycleContext,
  type CycleAnswer,
} from './questionnaire-cycles.js';
import type { QuestionnaireQuestion } from './questionnaires.js';
import { applyQuestionnaireEdit, isCorrectionOrDeleteRequest } from './questionnaire-edits.js';
import { QuestionnaireTemporarilyUnavailableError } from './questionnaire-errors.js';
import {
  formatBrDate,
  parseOccurrenceDateRef,
  temporalRelation,
  temporalRelationLabel,
} from './questionnaire-dates.js';
import {
  foldText,
  isFullyAnswered,
  isGreetingOrAck,
  looksLikeAnswerPayload,
  looksLikeQuestionnaireEdit,
  looksLikeQuestionnaireMeta,
  looksLikeRfqOrRegisterPayload,
} from './questionnaire-rules.js';
import {
  acceptedLabel,
  autoAssignMedia,
  filterAccepted,
  heuristicExtractAnswers,
  mergeExtracted,
  normalizeExtractedAnswers,
  parseExtracted,
  salvageExtractAnswers,
  type ExtractedAnswer,
} from './questionnaire-extraction.js';
import {
  detectRfqFieldFromQuestion,
  rfqSeparationPromptLines,
} from './rfq-answer-dictionary.js';
import {
  completionReply,
  defaultQuestionnaireReply,
  EDIT_NOT_UNDERSTOOD_DETAIL,
  editNotUnderstoodReply,
  formatAnswers,
} from './questionnaire-replies.js';
import {
  buildConversationContextPack,
  pendingPreviousDaysNotice,
  type ConversationHints,
} from './conversation-context.js';
import {
  acceptedSummary,
  catalogContextBrief,
  formsAwareMissingReply,
  isCatalogListAsk,
  missingPromptFor,
  promptQuestionId,
  questionIdForCatalogList,
  tryCatalogListReply,
  tryFormsBotCapture,
} from './forms-bot-capture.js';
import { formsBotDisplayName, isFormsBotQuestionnaire } from './forms-bot-agenda.js';
import { formsAnswersSummary } from './forms-bot-closing.js';
import { isMarkedNewValue } from './forms-bot-fields.js';
import { persistAcceptedAnswers } from './questionnaire-persist.js';
import { looseConfirmPrompt, saveBotMode, shouldConfirmLoose } from './conversation-mode.js';
import { isAgroBotKind } from './agro-bot-fields.js';
import { extractAgroAnswers } from './agro-extract.js';
import { listAgroCatalog } from './agro-catalog.js';
import { producerScopeForContact } from './agro-producer-scope.js';
import { materializeAgroFromCycle, seedAgroKnownProperty } from './agro-bot.js';
import { reopenCycle } from './questionnaire-cycles.js';

export type QuestionnaireDraft = {
  text: string;
  source: 'model' | 'fallback' | 'none';
  detail: string;
  completed: boolean;
  /** Mensagem sem relação com o questionário — reply.ts deve usar o agente geral. */
  deferToFree?: boolean;
};

export async function draftQuestionnaireReply(input: {
  context: ActiveCycleContext;
  contactName: string;
  inbound: string;
  inboundType: string;
  mediaUrl: string;
  history: { direction: string; text: string }[];
  forceCompletedEdit?: boolean;
  /** Só lista as perguntas (ex.: “quais são as perguntas?”). */
  listQuestionsOnly?: boolean;
  /** Data de calendário de hoje (YYYY-MM-DD), para temporalidade. */
  today?: string;
  /** Resumo estruturado (histórico + ciclos por data). */
  contextBrief?: string;
  /** Hints determinísticos — orientam, não decidem sozinhos. */
  hints?: ConversationHints;
  conversationId?: string;
}): Promise<QuestionnaireDraft> {
  const draft = await collectQuestionnaireReply(input);
  return finalizeAgroCompletion(input, draft);
}

async function collectQuestionnaireReply(input: {
  context: ActiveCycleContext;
  contactName: string;
  inbound: string;
  inboundType: string;
  mediaUrl: string;
  history: { direction: string; text: string }[];
  forceCompletedEdit?: boolean;
  listQuestionsOnly?: boolean;
  today?: string;
  contextBrief?: string;
  hints?: ConversationHints;
  conversationId?: string;
}): Promise<QuestionnaireDraft> {
  const fallback = getSetting('agent_fallback');
  const questions = input.context.questionnaire.questions;
  let alreadySaved = input.context.answers;
  const amending = input.context.cycle.status === 'completed';
  if (!amending && isAgroBotKind(input.context.questionnaire.formKind)) {
    alreadySaved = await seedAgroKnownProperty({
      cycleId: input.context.cycle.id,
      contactId: input.context.cycle.contact_id,
      companyId: input.context.questionnaire.companyOdooId || '',
      formKind: input.context.questionnaire.formKind,
      status: input.context.cycle.status,
      questions,
      answers: alreadySaved,
    });
    input.context.answers = alreadySaved;
    input.context.missing = missingQuestions(questions, alreadySaved);
  }
  const greetingOrAck = isGreetingOrAck(input.inbound);

  // “não” / “sim” / “3” podem ser a resposta da pergunta pendente (ex.: “Mais produtos?”):
  // o atalho Forms decide antes de tratar como saudação.
  const captured =
    amending && greetingOrAck
      ? null
      : await tryFormsBotCapture({
          inbound: input.inbound,
          questionnaire: input.context.questionnaire,
          questions,
          alreadySaved,
          history: input.history,
          pendingQuestionId: input.context.cycle.pending_question_id,
        });

  // Saudação / “por nada”: nunca grava como resposta de campo.
  if (greetingOrAck && !captured) {
    if (amending) {
      return {
        text: /por nada|de nada|disponha/i.test(input.inbound) ? 'Por nada!' : 'Ok!',
        source: 'fallback',
        detail: 'ack pós-conclusão',
        completed: true,
      };
    }
    const missing = missingQuestions(questions, alreadySaved);
    const toAsk = missing.length ? missing : questions;
    const ask = await missingPromptFor(
      input.context.questionnaire,
      toAsk,
      alreadySaved,
      input.context.cycle.contact_id,
    );
    await rememberCyclePrompt(input.context.cycle.id, promptQuestionId(toAsk), 'agente: saudação');
    // “bom dia, posso sim” aceita o convite (template): já segue com a lista, sem passar pelo modelo.
    const acceptsInvite =
      /\b(sim|pode|posso|podemos|claro|vamos|bora|ok|okay|certo|manda|combinado|fechado)\b/.test(
        foldText(input.inbound),
      );
    const greeting = /bom dia/i.test(input.inbound)
      ? 'Bom dia!'
      : /boa tarde/i.test(input.inbound)
        ? 'Boa tarde!'
        : /boa noite/i.test(input.inbound)
          ? 'Boa noite!'
          : '';
    const hello = acceptsInvite ? `${greeting || 'Ótimo!'} Vamos lá:` : greeting || 'Olá!';
    return {
      text: `${hello}\n${ask}`,
      source: 'fallback',
      detail: 'saudação',
      completed: false,
    };
  }

  if (!amending && isAgroBotKind(input.context.questionnaire.formKind) && looksLikeAnswerPayload(
    {
      type: input.inboundType || 'text',
      summary: input.inbound,
      transcript: '',
      caption: '',
      mediaUrl: input.mediaUrl,
      understood: true,
    },
    input.inbound,
  )) {
    const agroDraft = await tryAgroDeterministicCapture(input, questions, alreadySaved);
    if (agroDraft) return agroDraft;
  }

  if (captured?.kind === 'list' || captured?.kind === 'reask') {
    await rememberCyclePrompt(
      input.context.cycle.id,
      captured.pendingQuestionId,
      `agente: atalho Forms (${captured.kind})`,
    );
    const notice = input.hints ? pendingPreviousDaysNotice(input.hints) : '';
    return {
      text: [captured.text, notice].filter(Boolean).join('\n\n'),
      source: 'fallback',
      detail: captured.kind === 'list' ? 'listagem de catálogo Forms' : 'catálogo Forms por número (reapresentar)',
      completed: amending,
    };
  }
  if (captured?.kind === 'answers') {
    const loose = await holdLooseConfirmation({
      conversationId: input.conversationId,
      context: input.context,
      questions,
      accepted: captured.accepted,
      inbound: input.inbound,
    });
    if (loose) return loose;
    const mediaStub = {
      type: 'text',
      summary: captured.summary || input.inbound,
      transcript: '',
      caption: '',
      mediaUrl: '',
      understood: true,
    };
    const persisted = await persistAcceptedAnswers({
      cycleId: input.context.cycle.id,
      questions,
      alreadySaved,
      accepted: captured.accepted,
      media: mediaStub,
      mediaUrl: '',
      formKind: input.context.questionnaire.formKind,
      companyOdooId: input.context.questionnaire.companyOdooId,
    });
    const notice = input.hints ? pendingPreviousDaysNotice(input.hints) : '';
    if (persisted.complete) {
      // Itens depois do encerramento: o documento já existe e é atualizado (markCycleCompleted).
    const done = amending && captured.summary
      ? `Anotei: ${captured.summary}. Atualizei o registro.`
      : (captured.detail === 'separação de bags' || captured.detail === 'produção de fardos' || captured.detail === 'entrega de fardos' || captured.detail === 'venda de fardos') && captured.summary
        ? completionReply(input.contactName).replace('Anotei tudo', `Anotei ${captured.summary}`)
        : completionReply(input.contactName);
      return {
        text: [done, notice].filter(Boolean).join('\n\n'),
        source: 'fallback',
        detail: `${captured.detail} (completo)`,
        completed: true,
      };
    }
    if (
      captured.detail === 'separação de bags parcial' ||
      captured.detail === 'produção de fardos parcial' ||
      captured.detail === 'entrega de fardos parcial' ||
      captured.detail === 'separação de bags aberta' ||
      captured.detail === 'produção de fardos aberta' ||
      captured.detail === 'entrega de fardos aberta'
    ) {
      await rememberCyclePrompt(
        input.context.cycle.id,
        promptQuestionId(persisted.missing),
        'agente: separação parcial',
      );
      return {
        text: [captured.summary, notice].filter(Boolean).join('\n\n'),
        source: 'fallback',
        detail: captured.detail,
        completed: false,
      };
    }
    if (captured.detail === 'venda de fardos parcial') {
      // Mostra o que não foi entendido e, se faltar o cliente, a lista de novo.
      const others = persisted.missing.filter((question) => question.export_field !== 'fardo_sale');
      const list = others.length
        ? await missingPromptFor(input.context.questionnaire, others, persisted.answers, input.context.cycle.contact_id)
        : '';
      await rememberCyclePrompt(
        input.context.cycle.id,
        promptQuestionId(persisted.missing),
        'agente: venda parcial',
      );
      return {
        text: [captured.summary, list, notice].filter(Boolean).join('\n\n'),
        source: 'fallback',
        detail: captured.detail,
        completed: false,
      };
    }
    const nextPrompt = persisted.missing.length
      ? await missingPromptFor(
          input.context.questionnaire,
          persisted.missing,
          persisted.answers,
          input.context.cycle.contact_id,
        )
      : '';
    await rememberCyclePrompt(
      input.context.cycle.id,
      promptQuestionId(persisted.missing),
      `agente: atalho Forms (${captured.detail})`,
    );
    if (captured.detail === 'produto aguardando quantidade' && captured.summary) {
      return {
        text: [`Anotei o produto ${captured.summary}. Qual a quantidade?`, notice].filter(Boolean).join('\n\n'),
        source: 'fallback',
        detail: captured.detail,
        completed: false,
      };
    }
    // Valor fora do catálogo não foi “anotado” ainda: o próximo prompt pergunta se é novo.
    const summary = persisted.pendingNew.length
      ? acceptedSummary(captured.accepted, persisted.pendingNew)
      : captured.summary;
    const head = summary ? `Anotei: ${summary}.` : persisted.pendingNew.length ? '' : 'Anotei.';
    return {
      text: [head, nextPrompt, notice]
        .filter(Boolean)
        .join('\n\n'),
      source: 'fallback',
      detail: captured.detail,
      completed: false,
    };
  }

  if (getSetting('agent_active') !== '1') {
    throw new QuestionnaireTemporarilyUnavailableError('Agente de questionário desligado');
  }
  if (!getSetting('agent_api_key')) {
    throw new QuestionnaireTemporarilyUnavailableError('Sem chave do modelo');
  }

  const media = await understandInbound({
    type: input.inboundType,
    text: input.inbound,
    mediaUrl: input.mediaUrl,
  });

  const sendTime = input.context.questionnaire.send_time || '';
  const today = input.today || input.context.cycle.occurrence_date;
  const cycleDate = input.context.cycle.occurrence_date;
  const cycleRelation = temporalRelation(today, cycleDate);
  const msgDateRef = parseOccurrenceDateRef(today, input.inbound);

  const history = input.history
    .filter((item) => item.text.trim())
    .slice(-8)
    .map((item) => ({
      role: item.direction === 'OUTBOUND' ? 'assistant' : 'user',
      content: item.text,
    }));

  const userContent = [
    `Tipo da mensagem: ${media.type}`,
    media.mediaUrl ? `URL da mídia: ${media.mediaUrl}` : '',
    media.caption ? `Legenda original: ${media.caption}` : '',
    media.transcript ? `Conteúdo entendido/transcrito: ${media.transcript}` : '',
    `Mensagem do usuário: ${media.summary || input.inbound}`,
    media.understood
      ? 'Interpretação da mídia: ok'
      : 'Interpretação da mídia: parcial — use o contexto e decida o melhor próximo passo.',
  ]
    .filter(Boolean)
    .join('\n');

  const wantsEdit =
    input.forceCompletedEdit ||
    looksLikeQuestionnaireEdit(media.type, input.inbound, media.mediaUrl || input.mediaUrl) ||
    looksLikeRfqOrRegisterPayload(
      media.type,
      input.inbound,
      media.mediaUrl || input.mediaUrl,
    );

  let seededFromHeuristic = false;

  if (input.listQuestionsOnly || looksLikeQuestionnaireMeta(input.inbound)) {
    if (isFormsBotQuestionnaire(input.context.questionnaire)) {
      return formsBotQuestionsOverview({ ...input.context, answers: alreadySaved }, amending);
    }
    const lines = questions.map((item, index) => `${index + 1}) ${item.body}`);
    const savedList = formatAnswers(questions, alreadySaved);
    const dayLabel = formatBrDate(cycleDate);
    const saved = savedList ? `\n\nJá registradas em ${dayLabel}:\n${savedList}` : '';
    return {
      text: [
        `As perguntas de “${input.context.questionnaire.name}” (${dayLabel}) são:`,
        ...lines,
        saved,
        '',
        amending
          ? 'Se quiser atualizar alguma, diga o número da pergunta e a nova resposta.'
          : 'Pode responder quando quiser — pode mandar tudo de uma vez.',
      ]
        .filter((line) => line !== undefined)
        .join('\n')
        .trim(),
      source: 'fallback',
      detail: 'listagem de perguntas',
      completed: amending,
    };
  }

  if (amending && wantsEdit) {
    const edited = await applyQuestionnaireEdit({
      cycleId: input.context.cycle.id,
      questions,
      alreadySaved,
      userMessage: input.inbound,
      media,
      mediaUrl: input.mediaUrl,
      contactName: input.contactName,
      occurrenceDate: input.context.cycle.occurrence_date,
    });
    if (edited && edited.detail !== EDIT_NOT_UNDERSTOOD_DETAIL) return edited;

    const capture = tryHeuristicQuestionnaireCapture({
      questions,
      missing: questions,
      alreadySaved,
      media,
      inbound: input.inbound,
      contactName: input.contactName,
    });
    if (capture?.complete) {
      const loose = await holdLooseConfirmation({
        conversationId: input.conversationId,
        context: input.context,
        questions,
        accepted: capture.accepted,
        inbound: input.inbound,
      });
      if (loose) return loose;
      const persisted = await persistAcceptedAnswers({
        cycleId: input.context.cycle.id,
        questions,
        alreadySaved,
        accepted: capture.accepted,
        media,
        mediaUrl: input.mediaUrl,
        formKind: input.context.questionnaire.formKind,
        companyOdooId: input.context.questionnaire.companyOdooId,
      });
      if (!persisted.complete) return pendingNewDraft(input.context, capture.accepted, persisted, 'registro em ciclo concluído');
      return {
        text: capture.reply.slice(0, 1500),
        source: 'fallback',
        detail: 'registro em ciclo concluído',
        completed: true,
      };
    }
    if (capture?.accepted.length) {
      const persisted = await persistAcceptedAnswers({
        cycleId: input.context.cycle.id,
        questions,
        alreadySaved,
        accepted: capture.accepted,
        media,
        mediaUrl: input.mediaUrl,
        formKind: input.context.questionnaire.formKind,
        companyOdooId: input.context.questionnaire.companyOdooId,
      });
      alreadySaved = persisted.answers;
      seededFromHeuristic = true;
      await rememberCyclePrompt(
        input.context.cycle.id,
        promptQuestionId(persisted.missing),
        'agente: heurística em ciclo concluído',
      );
    }
  }

  if (!amending && alreadySaved.length && isCorrectionOrDeleteRequest(input.inbound)) {
    const edited = await applyQuestionnaireEdit({
      cycleId: input.context.cycle.id,
      questions,
      alreadySaved,
      userMessage: input.inbound,
      media,
      mediaUrl: input.mediaUrl,
      contactName: input.contactName,
      occurrenceDate: input.context.cycle.occurrence_date,
    });
    if (edited) return edited;
  }

  let captureTargets =
    amending || input.forceCompletedEdit ? questions : missingQuestions(questions, alreadySaved);

  if (
    !isCorrectionOrDeleteRequest(input.inbound) &&
    looksLikeAnswerPayload(media, input.inbound)
  ) {
    const capture = tryHeuristicQuestionnaireCapture({
      questions,
      missing: captureTargets,
      alreadySaved,
      media,
      inbound: input.inbound,
      contactName: input.contactName,
    });
    if (capture?.complete) {
      const loose = await holdLooseConfirmation({
        conversationId: input.conversationId,
        context: input.context,
        questions,
        accepted: capture.accepted,
        inbound: input.inbound,
      });
      if (loose) return loose;
      const persisted = await persistAcceptedAnswers({
        cycleId: input.context.cycle.id,
        questions,
        alreadySaved,
        accepted: capture.accepted,
        media,
        mediaUrl: input.mediaUrl,
        formKind: input.context.questionnaire.formKind,
        companyOdooId: input.context.questionnaire.companyOdooId,
      });
      if (!persisted.complete || persisted.pendingNew.length) {
        return pendingNewDraft(input.context, capture.accepted, persisted, 'atalho heuristico');
      }
      return {
        text: capture.reply.slice(0, 1500),
        source: 'fallback',
        detail: 'atalho heuristico concluido',
        completed: true,
      };
    }
    if (capture?.accepted.length) {
      const loose = await holdLooseConfirmation({
        conversationId: input.conversationId,
        context: input.context,
        questions,
        accepted: capture.accepted,
        inbound: input.inbound,
      });
      if (loose) return loose;
      // Parcial: grava e pede o que falta sem esperar o modelo redigir.
      const persisted = await persistAcceptedAnswers({
        cycleId: input.context.cycle.id,
        questions,
        alreadySaved,
        accepted: capture.accepted,
        media,
        mediaUrl: input.mediaUrl,
        formKind: input.context.questionnaire.formKind,
        companyOdooId: input.context.questionnaire.companyOdooId,
      });
      if (persisted.complete && !persisted.pendingNew.length) {
        return {
          text: capture.reply.slice(0, 1500),
          source: 'fallback',
          detail: 'atalho heuristico concluido',
          completed: true,
        };
      }
      return pendingNewDraft(input.context, capture.accepted, persisted, 'atalho heuristico');
    }
  }

  let hints = input.hints;
  let contextBrief = input.contextBrief || '';
  if (!contextBrief && input.context.cycle.contact_id) {
    const pack = await buildConversationContextPack({
      contactId: input.context.cycle.contact_id,
      today,
      inbound: input.inbound,
      history: input.history,
    });
    hints = pack.hints;
    contextBrief = pack.contextBrief;
  }

  const already = formatAnswers(questions, alreadySaved);
  const pendingMissing = missingQuestions(questions, alreadySaved);
  const pending = pendingMissing.map((item, index) => {
    const field = detectRfqFieldFromQuestion(item);
    const fieldHint = field ? ` campo=${field};` : '';
    return `${index + 1}. [${item.id}]${fieldHint} ${item.body} (aceita: ${acceptedLabel(item.expected_type)})`;
  });
  const formsCatalogBrief = await catalogContextBrief(
    input.context.questionnaire,
    pendingMissing.length ? pendingMissing : questions,
  );

  const system = [
    'Você é um atendente humano da Vértice acompanhando um questionário no WhatsApp.',
    'Fale em português do Brasil, de forma natural, CURTA e objetiva (1–3 linhas).',
    '',
    'Prioridade absoluta: CONTEXTO e intenção da mensagem em relação às perguntas abaixo.',
    'NÃO dependa de palavras-chave, sinônimos pré-mapeados ou frases “oficiais”.',
    'Leia o histórico recente. Se a mensagem IMPLICAR resposta, correção, complemento, listagem ou dúvida sobre qualquer pergunta — mesmo com outras palavras — trate no questionário (related:true).',
    'Exemplos de implicação: “foi o mesmo do João”, “pode anotar o que falei”, “muda só a quantidade”, “recebi 20 kg de plástico” — tudo isso pode ser answer se encaixar nas perguntas.',
    '',
    'Temporalidade (passado / presente / futuro) — obrigatório entender:',
    `- Hoje no calendário: ${today} (${formatBrDate(today)}).`,
    `- Data DESTE ciclo: ${cycleDate} (${formatBrDate(cycleDate)}) → ${temporalRelationLabel(cycleRelation)}.`,
    msgDateRef.explicit
      ? `- A mensagem citou: “${msgDateRef.label}” → ${formatBrDate(msgDateRef.date)} (${temporalRelationLabel(msgDateRef.relation)}).`
      : '- A mensagem não citou outro dia → trate como o dia deste ciclo.',
    '- As respostas que você gravar neste JSON são SEMPRE deste ciclo (data acima), nunca de outro dia.',
    '- Se o ciclo for futuro (ex.: amanhã), registre como previsão/agenda daquele dia e confirme a data na reply (“Anotei para amanhã / 15/10”).',
    '- Se o ciclo for passado (ex.: ontem), trate como correção/complemento daquele dia e confirme (“Atualizei o de ontem”).',
    '- Se o ciclo for hoje, confirme de forma natural sem inventar outro dia.',
    '- Nunca diga que alterou “hoje” se a data do ciclo for outra.',
    '',
    amending
      ? 'Estado: este ciclo já foi marcado como concluído, mas você CONTINUA atento. Pode atualizar respostas ou listar perguntas se o contexto pedir — sem exigir termos especiais de edição.'
      : 'Estado: ciclo em andamento — colete o que faltar com naturalidade.',
    '',
    'Horário agendado do disparo NÃO atrasa a coleta:',
    sendTime
      ? `- Este questionário tem envio previsto às ${sendTime}, mas isso é só um lembrete automático para quem ainda não falou.`
      : '- Pode existir um horário de disparo automático, mas isso é só um lembrete para quem ainda não falou.',
    '- Se a pessoa mandar respostas (ou começar a responder) ANTES desse horário, trate agora: salve o que for resposta e peça na hora o que ainda falta.',
    '- Nunca diga que vai esperar o horário do disparo. Nunca peça para a pessoa aguardar o envio automático.',
    '',
    'Exemplos de cenários (decida caso a caso pelo contexto):',
    '- Pedir para lembrar/listar as perguntas → related:true e liste na reply (numeradas).',
    '- Pedir lista/opções de fornecedor, cliente, produto ou catálogo Forms → related:true, answers:[], complete:false, e liste na reply os itens do bloco Catálogo Forms (numerados). Nunca diga que não tem acesso. Nunca trate pedido de lista como resposta preenchida.',
    '- Conteúdo que responde às perguntas (direto ou por paráfrase) → related:true e preencha answers com o questionId certo.',
    '- Confirmar que quer continuar (ok, sim, pode, certo após convite) → related:true e apresente o questionário completo, numerado. NÃO use related:false só porque a mensagem é curta.',
    '- Pedir só uma pergunta (“qual é a terceira?”) → responda só essa, com o texto da pergunta.',
    '- Responder várias perguntas numa mensagem só → salve TODAS em "answers" com o questionId correto. Uma frase falada vale: "entreguei 20 pés de alface hoje na escola" traz quantidade, produto, data e local.',
    '- Resposta parcial (ex.: 3 de 5) → salve o que veio em "answers", complete:false, e na reply peça com naturalidade SÓ o que ainda falta.',
    '- Se houver dias anteriores incompletos no contexto, avise o usuário de forma breve e conduza a coleta.',
    '- Conversa sem relação com o questionário (ex.: “oi”, horário comercial genérico, assunto outro) → related:false, reply:"", answers:[].',
    '',
    'Importante:',
    '- related=true sempre que o sentido da mensagem tocar nas perguntas — termos exatos NÃO são necessários.',
    '- related=false SOMENTE se for claramente outro assunto — aí outro agente responde.',
    '- Só preencha "answers" quando houver conteúdo de resposta às perguntas.',
    '- Use SEMPRE o questionId exato listado (nunca invente id).',
    '- O campo "answers" é obrigatório para gravar — a reply sozinha NÃO salva nada.',
    '- Quando for apresentar o questionário, inclua TODAS as perguntas numeradas na "reply".',
    '- Você conduz a conversa: se ainda faltarem itens, a reply deve pedir só as faltantes de forma natural (pode listar; não precisa copiar o enunciado palavra por palavra).',
    '- NUNCA diga que anotou tudo se ainda houver itens em “Ainda faltam”.',
    '- NUNCA peça confirmação de respostas já capturadas.',
    '- Se cobrir todas as pendentes: answers completos, complete:true, reply curta (“Anotei tudo, obrigado!”).',
    ...rfqSeparationPromptLines(),
    '- Aceite texto, áudio (já transcrito), imagem (já descrita) e vídeo.',
    '- Não invente respostas. Não mencione que você é um modelo.',
    '',
    contextBrief ? `Contexto da conversa (histórico + ciclos):\n${contextBrief}` : '',
    formsCatalogBrief,
    '',
    `Questionário: ${input.context.questionnaire.name}`,
    `Contato: ${input.contactName || 'não informado'}`,
    'Perguntas do questionário:',
    questions
      .map((item, index) => {
        const field = detectRfqFieldFromQuestion(item);
        const fieldHint = field ? ` | campo=${field}` : '';
        return `${index + 1}. id=${item.id}${fieldHint} | aceita=${item.expected_type} | ${item.body}`;
      })
      .join('\n'),
    '',
    'Respostas já salvas:',
    already || '(nenhuma)',
    '',
    'Ainda faltam:',
    pending.join('\n') || '(nenhuma — ciclo concluído; ainda assim pode atualizar pelo contexto)',
    '',
    'Responda APENAS com JSON válido:',
    '{"related":true,"reply":"mensagem natural","answers":[{"questionId":"id","text":"conteúdo","type":"text|audio|image|video"}],"complete":false}',
  ]
    .filter((line) => line !== '')
    .join('\n');

  try {
    const messages: ChatMessage[] = [
      { role: 'system', content: system },
      ...history,
      { role: 'user', content: userContent },
    ];
    const raw = await completeChat(messages, {
      temperature: 0.35,
      timeoutMs: 40_000,
      maxTokens: 220,
    });
    const extracted = parseExtracted(raw, media);

    // Pedido de lista: nunca gravar como resposta (modelo às vezes “completa” o ciclo).
    if (isCatalogListAsk(input.inbound)) {
      const listReply = await tryCatalogListReply({
        inbound: input.inbound,
        questionnaire: input.context.questionnaire,
        history: input.history,
      });
      if (listReply) {
        await rememberCyclePrompt(
          input.context.cycle.id,
          questionIdForCatalogList(input.context.questionnaire, listReply) ||
            promptQuestionId(pendingMissing),
          'agente: lista de catálogo pós-modelo',
        );
        return {
          text: listReply,
          source: 'fallback',
          detail: 'listagem de catálogo Forms (pós-modelo)',
          completed: amending,
        };
      }
    }

    if (!extracted.related && extracted.answers.length === 0 && !seededFromHeuristic) {
      // Edição pedida pelo menu: não desvia para o agente geral — avisa e mantém a pergunta.
      if (input.forceCompletedEdit) return editNotUnderstoodDraft(input.context, alreadySaved);
      // Fallback leve: confirmação após convite → apresenta perguntas (modelo decide o resto).
      if (hints?.likelyQuestionnaireAck && !amending) {
        const notice = pendingPreviousDaysNotice(hints);
        const base = await formsAwareMissingReply({
          questionnaire: input.context.questionnaire,
          questions,
          answers: alreadySaved,
          missing: pendingMissing,
          media,
          contactName: input.contactName,
          contactId: input.context.cycle.contact_id,
        });
        await rememberCyclePrompt(
          input.context.cycle.id,
          promptQuestionId(pendingMissing),
          'agente: ack do convite',
        );
        return {
          text: [base, notice].filter(Boolean).join('\n\n').slice(0, 1500),
          source: 'fallback',
          detail: 'ack do convite (fallback contextual)',
          completed: false,
        };
      }
      const repeat = await missingPromptFor(
        input.context.questionnaire,
        pendingMissing.length ? pendingMissing : questions,
        alreadySaved,
        input.context.cycle.contact_id,
      );
      await rememberCyclePrompt(
        input.context.cycle.id,
        promptQuestionId(pendingMissing),
        'agente: repetir pergunta',
      );
      return {
        text: ['Não entendi como resposta desta pergunta.', repeat].filter(Boolean).join('\n\n'),
        source: 'fallback',
        detail: 'pergunta repetida',
        completed: false,
      };
    }

    // Mídia sem texto: se o modelo não mapeou, tenta associar à próxima pergunta faltante.
    let provisional =
      extracted.answers.length > 0
        ? normalizeExtractedAnswers(extracted.answers, questions, captureTargets)
        : media.type !== 'text' && media.mediaUrl
          ? autoAssignMedia(captureTargets, media)
          : [];

    let accepted = filterAccepted(provisional, questions, media);

    const acceptedIds = new Set(accepted.map((item) => item.questionId));
    let pendingAfterExtraction = captureTargets.filter(
      (question) => !acceptedIds.has(question.id),
    );

    // Heurística antes do salvage LLM (evita 2ª chamada na maioria dos casos).
    // Se a heurística inicial já semeou respostas, não reextrai o mesmo texto.
    if (
      !seededFromHeuristic &&
      accepted.length === 0 &&
      pendingAfterExtraction.length &&
      looksLikeAnswerPayload(media, input.inbound)
    ) {
      const heuristicExtra = filterAccepted(
        normalizeExtractedAnswers(
          heuristicExtractAnswers(pendingAfterExtraction, media.summary || input.inbound),
          questions,
          pendingAfterExtraction,
        ),
        questions,
        media,
      );
      if (heuristicExtra.length) {
        accepted = mergeExtracted(accepted, heuristicExtra);
        const acceptedNow = new Set(accepted.map((item) => item.questionId));
        pendingAfterExtraction = captureTargets.filter(
          (question) => !acceptedNow.has(question.id),
        );
      }

      if (pendingAfterExtraction.length && accepted.length === 0) {
        const salvaged = await salvageExtractAnswers({
          missing: pendingAfterExtraction,
          userMessage: input.inbound,
          media,
        });
        const extra = filterAccepted(
          normalizeExtractedAnswers(salvaged, questions, pendingAfterExtraction),
          questions,
          media,
        );
        if (extra.length) accepted = mergeExtracted(accepted, extra);
      }
    }

    // Edição pedida pelo menu sem nenhuma mudança identificada: avisa e mantém a pergunta.
    if (input.forceCompletedEdit && !accepted.length && !seededFromHeuristic) {
      return editNotUnderstoodDraft(input.context, alreadySaved);
    }

    const loose = await holdLooseConfirmation({
      conversationId: input.conversationId,
      context: input.context,
      questions,
      accepted,
      inbound: input.inbound,
    });
    if (loose) return loose;
    if (!accepted.length && !seededFromHeuristic) {
      const repeat = await missingPromptFor(
        input.context.questionnaire,
        pendingMissing.length ? pendingMissing : questions,
        alreadySaved,
        input.context.cycle.contact_id,
      );
      await rememberCyclePrompt(
        input.context.cycle.id,
        promptQuestionId(pendingMissing),
        'agente: extração vazia',
      );
      return {
        text: ['Não consegui registrar essa resposta. Pode repetir?', repeat].filter(Boolean).join('\n\n'),
        source: 'fallback',
        detail: 'pergunta repetida',
        completed: false,
      };
    }
    const persisted = await persistAcceptedAnswers({
      cycleId: input.context.cycle.id,
      questions,
      alreadySaved,
      accepted,
      media,
      mediaUrl: input.mediaUrl,
      formKind: input.context.questionnaire.formKind,
      companyOdooId: input.context.questionnaire.companyOdooId,
    });
    const { answers, missing, complete } = persisted;
    if (!complete) {
      await rememberCyclePrompt(input.context.cycle.id, promptQuestionId(missing), 'agente: resposta do modelo');
    }

    let reply = complete
      ? completionReply(input.contactName)
      : await formsAwareMissingReply({
          questionnaire: input.context.questionnaire,
          questions,
          answers,
          missing,
          media,
          contactName: input.contactName,
          contactId: input.context.cycle.contact_id,
        });
    if (!complete && persisted.pendingNew.length) {
      reply = await pendingReplyText(input.context, accepted, persisted);
    } else if (!complete && accepted.length) {
      const summary = acceptedSummary(accepted, persisted.pendingNew);
      reply = [summary ? `Anotei: ${summary}.` : '', reply].filter(Boolean).join('\n\n');
    }

    return {
      text: reply.slice(0, 1500),
      source: 'model',
      detail: complete ? 'questionário concluído' : `coleta ${media.type}`,
      completed: complete,
    };
  } catch (error) {
    const detail = error instanceof Error ? error.message : 'Falha no modelo';
    throw new QuestionnaireTemporarilyUnavailableError(detail || fallback || 'Falha no modelo');
  }
}

/**
 * Correção pedida (via menu) que não resultou em mudança: avisa que não entendeu
 * e mantém o contexto de edição — `completed:false` + detalhe próprio impedem o reply.ts de limpá-lo.
 */
function editNotUnderstoodDraft(
  context: ActiveCycleContext,
  answers: CycleAnswer[],
): QuestionnaireDraft {
  const { questionnaire } = context;
  const summary = isFormsBotQuestionnaire(questionnaire)
    ? formsAnswersSummary(
        questionnaire.questions,
        answers.filter((row) => !isMarkedNewValue(row.answer_text)),
      )
    : formatAnswers(questionnaire.questions, answers).replace(/\n/g, '; ');
  return {
    text: editNotUnderstoodReply(summary),
    source: 'fallback',
    detail: EDIT_NOT_UNDERSTOOD_DETAIL,
    completed: false,
  };
}

async function holdLooseConfirmation(input: {
  conversationId?: string;
  context: ActiveCycleContext;
  questions: QuestionnaireQuestion[];
  accepted: ExtractedAnswer[];
  inbound: string;
}): Promise<QuestionnaireDraft | null> {
  if (input.accepted.length !== 1) return null;
  const answer = input.accepted[0];
  const question = input.questions.find((item) => item.id === answer.questionId);
  const field = String(question?.export_field || '').trim();
  const value = String(answer.text || '').trim();
  if (!question || !value || isMarkedNewValue(value)) return null;
  if (!shouldConfirmLoose(field, input.inbound)) return null;
  if (input.conversationId) {
    await saveBotMode(input.conversationId, {
      kind: 'confirm',
      cycleId: input.context.cycle.id,
      questionId: question.id,
      field,
      value,
    });
  }
  return {
    text: looseConfirmPrompt(field, value),
    source: 'fallback',
    detail: 'confirmação de frase',
    completed: false,
  };
}

/** “1” depois da confirmação de frase solta. */
export async function confirmStoredAnswer(input: {
  context: ActiveCycleContext;
  questionId: string;
  value: string;
  contactName: string;
}): Promise<QuestionnaireDraft> {
  const media = {
    type: 'text',
    summary: input.value,
    transcript: '',
    caption: '',
    mediaUrl: '',
    understood: true,
  };
  const persisted = await persistAcceptedAnswers({
    cycleId: input.context.cycle.id,
    questions: input.context.questionnaire.questions,
    alreadySaved: input.context.answers,
    accepted: [{ questionId: input.questionId, text: input.value, type: 'text' }],
    media,
    mediaUrl: '',
    formKind: input.context.questionnaire.formKind,
    companyOdooId: input.context.questionnaire.companyOdooId,
  });
  if (persisted.complete && !persisted.pendingNew.length) {
    return {
      text: completionReply(input.contactName),
      source: 'fallback',
      detail: 'frase confirmada',
      completed: true,
    };
  }
  return pendingNewDraft(input.context, [{ questionId: input.questionId, text: input.value, type: 'text' }], persisted, 'frase confirmada');
}

/** Gravou, mas ainda falta algo (ex.: valor fora do catálogo aguardando “é novo?”). */
async function pendingNewDraft(
  context: ActiveCycleContext,
  accepted: ExtractedAnswer[],
  persisted: { answers: CycleAnswer[]; missing: QuestionnaireQuestion[]; pendingNew: string[] },
  detail: string,
): Promise<QuestionnaireDraft> {
  return {
    text: await pendingReplyText(context, accepted, persisted),
    source: 'fallback',
    detail: `${detail} (aguardando)`,
    completed: false,
  };
}

async function pendingReplyText(
  context: ActiveCycleContext,
  accepted: ExtractedAnswer[],
  persisted: { answers: CycleAnswer[]; missing: QuestionnaireQuestion[]; pendingNew: string[] },
): Promise<string> {
  const saved = acceptedSummary(accepted, persisted.pendingNew);
  const prompt = await missingPromptFor(
    context.questionnaire,
    persisted.missing,
    persisted.answers,
    context.cycle.contact_id,
  );
  await rememberCyclePrompt(context.cycle.id, promptQuestionId(persisted.missing), 'agente: aguardando valor novo');
  return [saved ? `Anotei: ${saved}.` : '', prompt].filter(Boolean).join('\n\n').slice(0, 1500);
}

/**
 * “Quais as perguntas?” no Forms Bot: o que já foi anotado + a lista guiada do que falta
 * (sem numerar perguntas — a numeração é das opções do catálogo).
 */
async function formsBotQuestionsOverview(
  context: Pick<ActiveCycleContext, 'questionnaire' | 'cycle' | 'answers'>,
  amending: boolean,
): Promise<QuestionnaireDraft> {
  const { questionnaire, cycle, answers } = context;
  const missing = missingQuestions(questionnaire.questions, answers);
  const saved = formsAnswersSummary(
    questionnaire.questions,
    answers.filter((row) => !isMarkedNewValue(row.answer_text)),
  );
  const body = missing.length
    ? await missingPromptFor(questionnaire, missing, answers, cycle.contact_id)
    : 'Já está tudo respondido. Se quiser corrigir algo, me diga o que mudar.';
  if (missing.length) {
    await rememberCyclePrompt(cycle.id, promptQuestionId(missing), 'agente: listagem de perguntas');
  }
  return {
    text: [
      `Registro “${formsBotDisplayName(questionnaire)}” de ${formatBrDate(cycle.occurrence_date)}.`,
      saved ? `Já anotei: ${saved}.` : '',
      body,
    ]
      .filter(Boolean)
      .join('\n\n'),
    source: 'fallback',
    detail: 'listagem de perguntas (Forms)',
    completed: amending,
  };
}

/** Extrai respostas sem LLM; null se a mensagem não casar com o questionário. */
export function tryHeuristicQuestionnaireCapture(input: {
  questions: QuestionnaireQuestion[];
  missing: QuestionnaireQuestion[];
  alreadySaved: CycleAnswer[];
  media: MediaUnderstanding;
  inbound: string;
  contactName: string;
}): { accepted: ExtractedAnswer[]; reply: string; complete: boolean } | null {
  if (!input.missing.length) return null;
  let accepted = filterAccepted(
    normalizeExtractedAnswers(
      heuristicExtractAnswers(input.missing, input.media.summary || input.inbound),
      input.questions,
      input.missing,
    ),
    input.questions,
    input.media,
  );
  if (!accepted.length && input.media.type !== 'text' && input.media.mediaUrl) {
    accepted = filterAccepted(
      autoAssignMedia(input.missing, input.media),
      input.questions,
      input.media,
    );
  }
  if (!accepted.length) return null;

  const merged = mergeAnswersForCheck(input.alreadySaved, accepted);
  const missing = missingQuestions(input.questions, merged);
  const complete = isFullyAnswered(input.questions, merged);
  const reply = complete
    ? completionReply(input.contactName)
    : defaultQuestionnaireReply(
        input.questions,
        merged,
        missing,
        false,
        input.media,
        input.contactName,
      );
  return { accepted, reply, complete };
}

function mergeAnswersForCheck(
  alreadySaved: CycleAnswer[],
  accepted: ExtractedAnswer[],
): CycleAnswer[] {
  const byId = new Map(alreadySaved.map((item) => [item.question_id, item]));
  for (const item of accepted) {
    byId.set(item.questionId, {
      id: item.questionId,
      cycle_id: '',
      question_id: item.questionId,
      answer_text: item.text,
      answer_type: item.type,
      media_url: '',
    });
  }
  return [...byId.values()];
}

async function tryAgroDeterministicCapture(
  input: {
    context: ActiveCycleContext;
    contactName: string;
    inbound: string;
    inboundType: string;
    mediaUrl: string;
    today?: string;
  },
  questions: QuestionnaireQuestion[],
  alreadySaved: CycleAnswer[],
): Promise<QuestionnaireDraft | null> {
  const missing = missingQuestions(questions, alreadySaved);
  if (!missing.length) return null;
  const companyId = String(input.context.questionnaire.companyOdooId || '').trim() || '1';
  const [catalog, scope] = await Promise.all([
    listAgroCatalog(companyId),
    producerScopeForContact(companyId, input.context.cycle.contact_id),
  ]);
  const accepted = extractAgroAnswers({
    kind: input.context.questionnaire.formKind,
    missing,
    message: input.inbound,
    products: catalog.products,
    scope,
    today: input.today || input.context.cycle.occurrence_date,
  });
  if (!accepted.length) return null;
  const media = {
    type: 'text',
    summary: input.inbound,
    transcript: '',
    caption: '',
    mediaUrl: input.mediaUrl,
    understood: true,
  };
  const persisted = await persistAcceptedAnswers({
    cycleId: input.context.cycle.id,
    questions,
    alreadySaved,
    accepted,
    media,
    mediaUrl: input.mediaUrl,
    formKind: input.context.questionnaire.formKind,
    companyOdooId: input.context.questionnaire.companyOdooId,
  });
  if (!persisted.complete) {
    await rememberCyclePrompt(input.context.cycle.id, promptQuestionId(persisted.missing), 'agente: agro deterministico');
  }
  if (persisted.pendingNew.length) {
    return {
      text: await pendingReplyText(input.context, accepted, persisted),
      source: 'fallback',
      detail: 'agro deterministico (aguardando)',
      completed: false,
    };
  }
  const summary = accepted.map((item) => item.text).join('; ');
  const reply = persisted.complete
    ? completionReply(input.contactName)
    : [`Anotei: ${summary}.`, await missingPromptFor(
        input.context.questionnaire,
        persisted.missing,
        persisted.answers,
        input.context.cycle.contact_id,
      )].filter(Boolean).join('\n\n');
  return {
    text: reply.slice(0, 1500),
    source: 'fallback',
    detail: persisted.complete ? 'questionário concluído' : 'agro deterministico',
    completed: persisted.complete,
  };
}

async function finalizeAgroCompletion(
  input: { context: ActiveCycleContext; contactName: string },
  draft: QuestionnaireDraft,
): Promise<QuestionnaireDraft> {
  if (!draft.completed || !isAgroBotKind(input.context.questionnaire.formKind)) return draft;
  try {
    await materializeAgroFromCycle(input.context.cycle.id);
    return draft;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    await reopenCycle(input.context.cycle.id);
    return {
      text: [
        'Não consegui registrar no painel.',
        `Motivo: ${reason}`,
        'Pode corrigir e enviar de novo.',
      ].join('\n'),
      source: 'fallback',
      detail: 'agro materializacao falhou',
      completed: false,
    };
  }
}

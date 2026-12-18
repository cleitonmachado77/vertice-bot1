import { zonedNow } from './clock.js';
import { getSetting, many, one, run } from './db.js';
import {
  buildFormsBotAgendaItems,
  formatFormsBotAgendaIntro,
  outboundOffersFormsAgenda,
  unskipFormsBotQuestionnaire,
} from './forms-bot-agenda.js';
import { formsAnswersSummary } from './forms-bot-closing.js';
import { formatAgroCatalogList, isAgroCatalogKind } from './agro-bot-catalog.js';
import { isAgroBotKind } from './agro-bot-fields.js';
import { seedAgroKnownProperty } from './agro-bot.js';
import { agroPlaceLabel, producerScopeForContact } from './agro-producer-scope.js';
import {
  buildFormMenu,
  buildGroupMenu,
  buildKindMenu,
  buildMainMenu,
  classifyOpenQuestion,
  formCollectionIsOpen,
  formatMenu,
  isMenuKeyword,
  matchMenuOption,
  menuGreetingWithPlace,
  menuKindLabel,
  isMenuFormKind,
  normalizeMenuForms,
  singleRegisterOption,
  type MenuCycle,
  type MenuCycleStatus,
  type MenuForm,
  type MenuNode,
  type MenuOption,
} from './bot-menu-rules.js';
import {
  getOrCreateCycle,
  getQuestionnaireForCycle,
  listCycleAnswers,
  openFreshCycle,
  reopenCycle,
  setConversationCycleContext,
  toCycleContext,
  upsertAnswers,
  type ActiveCycleContext,
} from './questionnaire-cycles.js';
import {
  COUNT_CONTINUE_HINT,
  countQuestionField,
  describeOpenCount,
  isRepeatableCountQuestionnaire,
  markOpenCount,
  readOpenCount,
} from './count-collection.js';
import { setAwaitingHuman } from './store.js';
import { readBotMode, saveBotMode } from './conversation-mode.js';

/** Menu aberto vale por este tempo; depois, número volta a ser resposta comum. */
const MENU_TTL_MS = 15 * 60 * 1000;
export const DEFAULT_MENU_INTRO = 'O que deseja fazer hoje?';

export type BotMenuSettings = {
  enabled: boolean;
  intro: string;
  sessionHours: number;
  attendant: boolean;
};

export function botMenuSettings(): BotMenuSettings {
  const hours = Number(getSetting('bot_menu_session_hours', '2'));
  return {
    enabled: getSetting('bot_menu_enabled', '1') === '1',
    intro: getSetting('bot_menu_intro').trim() || DEFAULT_MENU_INTRO,
    sessionHours: Number.isFinite(hours) ? Math.min(48, Math.max(0.25, hours)) : 2,
    attendant: getSetting('bot_menu_attendant', '1') !== '0',
  };
}

export type BotMenuResult =
  | { handled: false; detail?: string }
  | { handled: true; text: string; detail: string; cycle?: ActiveCycleContext };

type MenuState = { node: MenuNode; shownAt: string };

type MenuInput = {
  contactId: string;
  contactName: string;
  conversationId: string;
  messageId: string;
  inbound: string;
  inboundType: string;
  mediaUrl: string;
  date: string;
  minutes: number;
  /** Última mensagem do bot, para saber se o usuário está respondendo ou chamando. */
  lastBotText?: string;
};

export async function tryBotMenu(input: MenuInput): Promise<BotMenuResult> {
  const settings = botMenuSettings();
  if (!settings.enabled || !input.contactId || !input.conversationId) return { handled: false };

  const lastBotText = input.lastBotText || '';
  const menuStillShowing = menuPromptVisible(lastBotText);
  const answeringMenuNumber = menuStillShowing && /^\s*\d{1,2}\s*$/.test(input.inbound);
  const answeringMainMenuNumber =
    /O que deseja fazer hoje\?/.test(lastBotText) && /^\s*\d{1,2}\s*$/.test(input.inbound);

  // O modo gravado decide. Pergunta aberta não deixa o menu salvo roubar o número,
  // salvo quando a última fala do bot ainda é o próprio menu.
  if (!isMenuKeyword(input.inbound) && !answeringMenuNumber) {
    const stored = await readBotMode(input.conversationId);
    if (stored?.kind === 'question') {
      return { handled: false, detail: 'menu: resposta do formulário' };
    }
    if (stored?.kind !== 'menu') {
      const collection = await readFormCollection(input.conversationId);
      const agendaOffer = outboundOffersFormsAgenda(lastBotText) || collection.awaiting === 1;
      if (!agendaOffer && formCollectionIsOpen(collection)) {
        const state = await readMenuState(input.conversationId, input.contactId);
        if (!state) return { handled: false, detail: 'menu: resposta do formulário' };
      }
    }
  }

  const forms = await listMenuForms(input.contactId);
  if (!forms.length) {
    await clearMenuState(input.conversationId);
    return { handled: false, detail: 'menu: contato sem formulários' };
  }

  const cycles = await listTodayCycles(input.contactId, input.date);
  const mainTitle = settings.intro;
  const greeting = await agroMenuGreeting(input.contactId, input.contactName, input.minutes, forms);
  const showMain = async (hint = '', greet = false): Promise<BotMenuResult> => {
    const node = buildMainMenu({ forms, cycles, attendant: settings.attendant, title: mainTitle });
    await clearAgendaSelection(input.conversationId);
    await saveMenuState(input.conversationId, node);
    return {
      handled: true,
      text: formatMenu(node, { hint, greeting: greet ? greeting : '' }),
      detail: 'menu: principal',
    };
  };

  if (isMenuKeyword(input.inbound)) return showMain();

  const collection = await readFormCollection(input.conversationId);
  const agendaOffer =
    outboundOffersFormsAgenda(lastBotText) || collection.awaiting === 1;
  const state = agendaOffer
    ? undefined
    : await readMenuState(input.conversationId, input.contactId, answeringMenuNumber);
  if (agendaOffer) await clearMenuState(input.conversationId);

  const open = classifyOpenQuestion({
    menuOpen: Boolean(state),
    agendaOpen: agendaOffer,
    formOpen: formCollectionIsOpen(collection),
  });

  // Agenda ou formulário em aberto: a mensagem é a resposta, qualquer texto.
  // Número com o menu ainda visível continua sendo escolha do menu.
  if ((open === 'agenda' || open === 'form') && !answeringMenuNumber) {
    return { handled: false, detail: open === 'agenda' ? 'menu: resposta da agenda' : 'menu: resposta do formulário' };
  }

  if (answeringMainMenuNumber && !state) {
    const node = buildMainMenu({ forms, cycles, attendant: settings.attendant, title: mainTitle });
    const option = matchMenuOption(input.inbound, node);
    if (option) return runOption(option, node, { input, forms, cycles, settings, showMain });
  }

  if (open === 'menu' && state) {
    const option = matchMenuOption(input.inbound, state.node);
    if (option) return runOption(option, state.node, { input, forms, cycles, settings, showMain });
    await saveMenuState(input.conversationId, state.node);
    return {
      handled: true,
      text: formatMenu(state.node, { hint: 'Você está no menu. Digite o número da opção.' }),
      detail: 'menu: opção não reconhecida',
    };
  }

  // Menu principal expirado (tempo ou lembrete depois dele): o número ainda vale para ele.
  if (open === 'none' && /^\s*\d{1,2}\s*$/.test(input.inbound) && (await lastMenuNode(input.conversationId)) === 'main') {
    const node = buildMainMenu({ forms, cycles, attendant: settings.attendant, title: mainTitle });
    const option = matchMenuOption(input.inbound, node);
    if (option) return runOption(option, node, { input, forms, cycles, settings, showMain });
  }

  return showMain('', true);
}

async function lastMenuNode(conversationId: string): Promise<string> {
  const row = await one<{ node_json: string }>(
    `SELECT node_json FROM conversation_menu_state WHERE conversation_id = $1`,
    [conversationId],
  );
  try {
    return String((JSON.parse(row?.node_json || '{}') as Partial<MenuNode>).node || '');
  } catch {
    return '';
  }
}

async function readFormCollection(conversationId: string): Promise<{
  cycleId: string;
  status: string;
  superseded: boolean;
  awaiting: number;
  pendingQuestionId: string;
  occurrenceDate: string;
  today: string;
}> {
  const today = zonedNow().date;
  const row = await one<{
    active_cycle_id: string | null;
    awaiting_selection: number | null;
    status: string | null;
    superseded_at: string | null;
    pending_question_id: string | null;
    occurrence_date: string | null;
  }>(
    `SELECT ctx.active_cycle_id, ctx.awaiting_selection, cyc.status, cyc.superseded_at,
            cyc.pending_question_id, cyc.occurrence_date
     FROM conversation_questionnaire_context ctx
     LEFT JOIN questionnaire_cycles cyc ON cyc.id = ctx.active_cycle_id
     WHERE ctx.conversation_id = $1`,
    [conversationId],
  );
  return {
    cycleId: String(row?.active_cycle_id || ''),
    status: String(row?.status || ''),
    superseded: Boolean(row?.superseded_at),
    awaiting: Number(row?.awaiting_selection) || 0,
    pendingQuestionId: String(row?.pending_question_id || ''),
    occurrenceDate: String(row?.occurrence_date || ''),
    today,
  };
}

/**
 * Disparo agendado: em vez de mandar cada formulário, manda o menu principal
 * (com os pendentes do dia marcados) e deixa ele aberto para a resposta numerada.
 */
export async function buildMenuKickoff(input: {
  contactId: string;
  contactName: string;
  conversationId: string;
  date: string;
  minutes: number;
}): Promise<string> {
  const settings = botMenuSettings();
  const forms = await listMenuForms(input.contactId);
  if (!forms.length) return '';
  const cycles = await listTodayCycles(input.contactId, input.date);
  const node = buildMainMenu({ forms, cycles, attendant: settings.attendant, title: settings.intro });
  if (input.conversationId) {
    await clearAgendaSelection(input.conversationId);
    await saveMenuState(input.conversationId, node);
  }
  return formatMenu(node, {
    greeting: await agroMenuGreeting(input.contactId, input.contactName, input.minutes, forms),
  });
}

async function agroMenuGreeting(
  contactId: string,
  contactName: string,
  minutes: number,
  forms: MenuForm[],
): Promise<string> {
  const agro = forms.some((form) => form.questionnaireId.startsWith('agro-preset:'));
  if (!agro) return menuGreetingWithPlace(contactName, minutes);
  const companyId = await resolveAgroCompanyId(forms);
  const scope = await producerScopeForContact(companyId, contactId);
  return menuGreetingWithPlace(contactName, minutes, agroPlaceLabel(scope));
}

async function runOption(
  option: MenuOption,
  current: MenuNode,
  ctx: {
    input: MenuInput;
    forms: MenuForm[];
    cycles: MenuCycle[];
    settings: BotMenuSettings;
    showMain: (hint?: string, greet?: boolean) => Promise<BotMenuResult>;
  },
): Promise<BotMenuResult> {
  const { input, forms, cycles } = ctx;
  if (option.action === 'back') {
    if (!current.parent || current.parent === 'main') return ctx.showMain();
    return showNode(input.conversationId, resolveNode(current.parent, forms, cycles, ctx.settings));
  }
  if (option.action === 'node' && option.target) {
    const node = resolveNode(option.target, forms, cycles, ctx.settings, current.node);
    const only = singleRegisterOption(node);
    if (only) return runOption(only, node, ctx);
    if (option.target.startsWith('form:')) {
      const form = forms.find((item) => item.questionnaireId === option.target?.slice('form:'.length));
      const cycle = form ? cycles.find((item) => item.questionnaireId === form.questionnaireId) : undefined;
      if (form && cycle?.status === 'completed') {
        const context = await openCycleContext(form.questionnaireId, input.contactId, input.date);
        if (context && (isRepeatableCountQuestionnaire(context.questionnaire) || isAgroBotKind(form.kind))) {
          return runOption(
            { key: option.key, label: form.name, action: 'register', target: form.questionnaireId },
            node,
            ctx,
          );
        }
      }
    }
    return showNode(input.conversationId, node);
  }
  if (option.action === 'human') {
    await clearMenuState(input.conversationId);
    await setAwaitingHuman(input.contactId, true);
    return {
      handled: true,
      text: 'Certo! Vou chamar um atendente. Em instantes alguém da equipe continua com você por aqui.',
      detail: 'menu: atendente',
    };
  }

  if (option.action === 'catalog' && option.target && isAgroCatalogKind(option.target)) {
    const companyId = await resolveAgroCompanyId(forms);
    const text = await formatAgroCatalogList(companyId, option.target, input.contactId);
    const node = buildMainMenu({
      forms,
      cycles,
      attendant: ctx.settings.attendant,
      title: ctx.settings.intro,
    });
    await saveMenuState(input.conversationId, node);
    return {
      handled: true,
      text: `${text}\n\n${formatMenu(node, { hint: 'Menu principal:' })}`,
      detail: `menu: catálogo ${option.target}`,
    };
  }

  const form = forms.find((item) => item.questionnaireId === option.target);
  if (!form) return ctx.showMain('Esse formulário não está mais disponível.');
  let context = await openCycleContext(form.questionnaireId, input.contactId, input.date);
  if (!context) return ctx.showMain('Esse formulário está sem perguntas configuradas.');
  const countAppend =
    option.action === 'register' &&
    context.cycle.status === 'completed' &&
    isRepeatableCountQuestionnaire(context.questionnaire);
  if (countAppend) {
    await reopenCycle(context.cycle.id);
    const question = context.questionnaire.questions.find((item) => countQuestionField(item));
    const saved = question
      ? context.answers.find((answer) => answer.question_id === question.id)?.answer_text || ''
      : '';
    const state = readOpenCount<Record<string, string>>(saved);
    if (question && state?.understood.length) {
      await upsertAnswers(context.cycle.id, [
        { questionId: question.id, text: markOpenCount({ open: true, understood: state.understood }), type: 'text' },
      ]);
    }
    context = (await openCycleContext(form.questionnaireId, input.contactId, input.date)) || context;
    await clearMenuState(input.conversationId);
    await saveBotMode(input.conversationId, {
      kind: 'question',
      cycleId: context.cycle.id,
      questionId: question?.id || context.missing[0]?.id || '',
    });
    await setConversationCycleContext(input.conversationId, context.cycle.id, false);
    const already = describeOpenCount(saved);
    return {
      handled: true,
      cycle: context,
      text: [
        already ? `Já está neste registro: ${already}.` : '',
        'Pode mandar mais itens para somar.',
        COUNT_CONTINUE_HINT,
      ]
        .filter(Boolean)
        .join('\n'),
      detail: 'menu: complementar registro',
    };
  }
  const agroAppend =
    option.action === 'register' &&
    context.cycle.status === 'completed' &&
    isAgroBotKind(form.kind);
  if (agroAppend) {
    const previous = context;
    const fresh = await openFreshCycle(form.questionnaireId, input.contactId, input.date);
    const seeded = previous.answers.filter((answer) => {
      const question = previous.questionnaire.questions.find((item) => item.id === answer.question_id);
      const field = String(question?.export_field || '');
      return field === 'propertyName' || field === 'plantedOn' || field === 'harvestedOn' || field === 'deliveredOn' || field === 'costOn';
    });
    if (seeded.length) {
      await upsertAnswers(
        fresh.id,
        seeded.map((answer) => ({
          questionId: answer.question_id,
          text: answer.answer_text,
          type: answer.answer_type,
          mediaUrl: answer.media_url,
        })),
      );
    }
    context = (await openCycleContext(form.questionnaireId, input.contactId, input.date)) || context;
  }
  const label = `${menuKindLabel(form.kind)} · ${form.name}`;
  const summary = formsAnswersSummary(context.questionnaire.questions, context.answers);

  if (option.action === 'view') {
    const node = buildFormMenu(form, cycles, current.parent || 'main');
    await saveMenuState(input.conversationId, node);
    return {
      handled: true,
      text: formatMenu(node, { hint: summary ? `Registro de hoje — ${label}: ${summary}.` : `Ainda não há respostas em “${label}” hoje.` }),
      detail: 'menu: ver registro',
    };
  }

  await clearMenuState(input.conversationId);
  await saveBotMode(input.conversationId, {
    kind: 'question',
    cycleId: context.cycle.id,
    questionId: context.missing[0]?.id || context.questionnaire.questions[0]?.id || '',
  });
  await unskipFormsBotQuestionnaire(input.contactId, input.date, form.questionnaireId);
  const editing = option.action === 'correct' || (context.cycle.status === 'completed' && !agroAppend);
  // Correção/acréscimo em ciclo concluído: marca a conversa como “aguardando edição”
  // para a próxima mensagem ir ao questionário, e não reabrir o menu.
  await setConversationCycleContext(input.conversationId, context.cycle.id, editing);

  if (editing) {
    const ask =
      option.action === 'correct'
        ? 'O que deseja corrigir? Ex.: “corrigir fornecedor para MUNICIPIO DE CAMBE” ou “corrigir manga para 30 kg”.'
        : 'Envie os itens que quer acrescentar (ex.: “10 kg de banana”) ou o que deseja corrigir.';
    return {
      handled: true,
      cycle: context,
      text: [`“${label}” de hoje já está registrado${summary ? `: ${summary}` : ''}.`, ask].join('\n'),
      detail: option.action === 'correct' ? 'menu: corrigir registro' : 'menu: acrescentar itens',
    };
  }

  const [item] = buildFormsBotAgendaItems([context], new Set(), input.minutes);
  return {
    handled: true,
    cycle: context,
    text: await formatFormsBotAgendaIntro(item),
    detail: 'menu: formulário iniciado',
  };
}

function resolveNode(
  target: string,
  forms: MenuForm[],
  cycles: MenuCycle[],
  settings: BotMenuSettings,
  parent = 'main',
): MenuNode {
  if (target === 'group:agro' || target === 'group:rsu') {
    return buildGroupMenu(target === 'group:agro' ? 'agro' : 'rsu', forms, cycles);
  }
  if (target.startsWith('kind:')) {
    const kind = target.slice('kind:'.length);
    if (isMenuFormKind(kind)) return buildKindMenu(kind, forms, cycles);
  }
  if (target.startsWith('form:')) {
    const form = forms.find((item) => item.questionnaireId === target.slice('form:'.length));
    if (form) return buildFormMenu(form, cycles, parent);
  }
  return buildMainMenu({ forms, cycles, attendant: settings.attendant, title: settings.intro });
}

async function resolveAgroCompanyId(forms: MenuForm[]): Promise<string> {
  const agroId = forms.find((form) => form.questionnaireId.startsWith('agro-preset:'))?.questionnaireId;
  if (!agroId) return getSetting('odoo_active_company_id', '1') || '1';
  const row = await one<{ company_odoo_id: string }>(
    `SELECT COALESCE(company_odoo_id, '') AS company_odoo_id FROM questionnaires WHERE id = $1`,
    [agroId],
  );
  return row?.company_odoo_id || getSetting('odoo_active_company_id', '1') || '1';
}

async function showNode(conversationId: string, node: MenuNode): Promise<BotMenuResult> {
  await saveMenuState(conversationId, node);
  return { handled: true, text: formatMenu(node), detail: `menu: ${node.node}` };
}

async function openCycleContext(
  questionnaireId: string,
  contactId: string,
  date: string,
): Promise<ActiveCycleContext | undefined> {
  const cycle = await getOrCreateCycle(questionnaireId, contactId, date);
  const questionnaire = await getQuestionnaireForCycle(cycle);
  if (!questionnaire?.questions.length) return undefined;
  const answers = await seedAgroKnownProperty({
    cycleId: cycle.id,
    contactId,
    companyId: questionnaire.companyOdooId || '',
    formKind: questionnaire.formKind,
    status: cycle.status,
    questions: questionnaire.questions,
    answers: await listCycleAnswers(cycle.id),
  });
  return toCycleContext(cycle, questionnaire, answers);
}

/** Padrões Forms com Bot atribuídos ao contato — em qualquer dia da semana. */
async function listMenuForms(contactId: string): Promise<MenuForm[]> {
  const rows = await many<{ questionnaire_id: string; name: string; form_kind: string }>(
    `SELECT q.id AS questionnaire_id, q.name, COALESCE(q.form_kind, '') AS form_kind
     FROM questionnaire_assignments a
     JOIN questionnaires q ON q.id = a.questionnaire_id
     WHERE a.contact_id = $1
       AND q.active = 1
       AND q.deleted_at = ''
       AND (COALESCE(q.source_preset_id, '') <> '' OR q.id LIKE 'forms-preset:%')
     ORDER BY q.send_time, q.name`,
    [contactId],
  );
  return normalizeMenuForms(rows);
}

async function listTodayCycles(contactId: string, date: string): Promise<MenuCycle[]> {
  const rows = await many<{
    questionnaire_id: string;
    status: string;
    answers: number;
    last_prompted_at: string | null;
  }>(
    `SELECT cyc.questionnaire_id, cyc.status, COALESCE(cyc.last_prompted_at, '') AS last_prompted_at,
            (SELECT COUNT(*) FROM questionnaire_answers ans WHERE ans.cycle_id = cyc.id)::int AS answers
     FROM questionnaire_cycles cyc
     WHERE cyc.contact_id = $1 AND cyc.occurrence_date = $2 AND cyc.superseded_at = ''`,
    [contactId, date],
  );
  return rows.map((row) => ({
    questionnaireId: row.questionnaire_id,
    status: menuStatus(row.status),
    answers: Number(row.answers) || 0,
    lastPromptedAt: String(row.last_prompted_at || ''),
  }));
}

function menuStatus(status: string): MenuCycleStatus {
  if (status === 'completed') return 'completed';
  if (status === 'in_progress') return 'in_progress';
  if (status === 'notified' || status === 'delivery_unknown') return 'notified';
  return 'open';
}

function menuPromptVisible(lastBotText: string): boolean {
  return (
    /O que deseja fazer hoje\?/.test(lastBotText) ||
    /Você está no menu/.test(lastBotText) ||
    /Digite \*menu\* a qualquer momento/.test(lastBotText) ||
    /Digite o número da opção/.test(lastBotText)
  );
}

async function readMenuState(
  conversationId: string,
  contactId: string,
  ignoreTtl = false,
): Promise<MenuState | undefined> {
  const row = await one<{ node_json: string; shown_at: string }>(
    `SELECT node_json, shown_at FROM conversation_menu_state WHERE conversation_id = $1`,
    [conversationId],
  );
  if (!row?.shown_at) return undefined;
  const shownMs = Date.parse(row.shown_at);
  if (!ignoreTtl && (!Number.isFinite(shownMs) || Date.now() - shownMs > MENU_TTL_MS)) return undefined;
  // Disparo agendado ou lembrete depois do menu: a próxima mensagem responde a eles, não ao menu.
  const later = await one<{ id: string }>(
    `SELECT id FROM questionnaire_cycles
     WHERE contact_id = $1 AND COALESCE(last_prompted_at, '') > $2 LIMIT 1`,
    [contactId, row.shown_at],
  );
  if (later) return undefined;
  try {
    const node = JSON.parse(row.node_json) as MenuNode;
    return Array.isArray(node?.options) ? { node, shownAt: row.shown_at } : undefined;
  } catch {
    return undefined;
  }
}

async function saveMenuState(conversationId: string, node: MenuNode): Promise<void> {
  const stamp = new Date().toISOString();
  await saveBotMode(conversationId, { kind: 'menu' });
  await run(
    `INSERT INTO conversation_menu_state(conversation_id, node_json, shown_at, updated_at)
     VALUES($1, $2, $3, $3)
     ON CONFLICT(conversation_id) DO UPDATE SET
       node_json = excluded.node_json, shown_at = excluded.shown_at, updated_at = excluded.updated_at`,
    [conversationId, JSON.stringify(node), stamp],
  );
}

export async function clearMenuState(conversationId: string): Promise<void> {
  if (!conversationId) return;
  await run(
    `UPDATE conversation_menu_state SET shown_at = '', updated_at = $2
     WHERE conversation_id = $1 AND shown_at <> ''`,
    [conversationId, new Date().toISOString()],
  );
}

/** Oferta antiga da agenda (“1) Compras 2) Vendas”) não pode disputar o número com o menu. */
async function clearAgendaSelection(conversationId: string): Promise<void> {
  await run(
    `UPDATE conversation_questionnaire_context
     SET awaiting_selection = 0, candidate_cycle_ids_json = '[]', updated_at = $2
     WHERE conversation_id = $1 AND awaiting_selection <> 0`,
    [conversationId, new Date().toISOString()],
  );
}

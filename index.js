import {
  Client,
  Events,
  GatewayIntentBits,
  PermissionFlagsBits,
  MessageFlags,
  SlashCommandBuilder,
  ButtonBuilder,
  ButtonStyle,
  ActionRowBuilder,
  ContainerBuilder,
  TextDisplayBuilder,
  SeparatorBuilder,
  SeparatorSpacingSize,
  ModalBuilder,
  LabelBuilder,
  TextInputBuilder,
  TextInputStyle,
} from 'discord.js';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import 'dotenv/config';
import { publishSupportPanel, supportFaq } from './support-panel.js';
import { buildTicketForm, buildTicketSubmission, hasMeaningfulText, readTicketForm, TICKET_FORM_PREFIX } from './ticket-forms.js';
import { checkSteamAccount, describeSteamCheck, parseSteamInput, steamCheckError } from './steam-check.js';
import {
  appealCloseId, countThreadComplaints, forgetAppealThread, getThreadAppeal, hasSupportRole,
  openAppealThread, removeFormerReviewer, supportChannelIssue, syncActiveAppealMembers, syncSupportRoleAccess, updateThreadAppeal,
} from './appeal-threads.js';

const TOKEN = process.env.TOKEN?.trim();
const STEAM_API_KEY = process.env.STEAM_API_KEY?.trim();
const ROLE_ID = process.env.ROLE_ID?.trim() ?? '1424468163831005316';
const configuredSupportRoles = (process.env.SUPPORT_ROLE_ID ?? '').split(',')
  .map((id) => id.trim()).filter((id) => /^\d{17,20}$/.test(id));
const SUPPORT_ROLE_IDS = [...new Set([
  '1562099772213436446',
  '1424466632511852654',
  '1548588658733482004',
  '1559166190600060978',
  '1578089996248809604',
  ...configuredSupportRoles,
])].filter((id) => id !== ROLE_ID);
const configuredColor = process.env.BRAND_COLOR?.trim().replace(/^#/, '') || '';
const BRAND_COLOR = /^[\da-f]{6}$/i.test(configuredColor) ? parseInt(configuredColor, 16) : 0xF446CB;
const MESSAGE_CONTENT = process.env.ENABLE_MESSAGE_CONTENT === 'true';
const AI_BASE_URL = process.env.AI_BASE_URL?.trim().replace(/\/+$/, '') || 'https://api.river.ai/v1';
const AI_USES_RIVER = AI_BASE_URL.startsWith('https://api.river.ai/');
const AI_USES_OPENROUTER = AI_BASE_URL.startsWith('https://openrouter.ai/');
const AI_API_KEY = (AI_USES_RIVER && process.env.RIVER_API_KEY?.trim())
  || process.env.AI_API_KEY?.trim()
  || (AI_USES_OPENROUTER && process.env.OPENROUTER_API_KEY?.trim())
  || null;
const AI_MODEL = process.env.AI_MODEL?.trim()
  || (AI_USES_OPENROUTER && (process.env.OPENROUTER_MODEL?.trim() || 'anthropic/claude-haiku-5.5'))
  || 'deepseek-ai/DeepSeek-V4.1-Flash';
const STAFF_ROLE_ID = process.env.STAFF_ROLE_ID?.trim() || configuredSupportRoles[0] || null;
const SERVER_NAME = process.env.SERVER_NAME?.trim() || 'DeadLockRust';
const SERVER_CONNECT = (process.env.SERVER_CONNECT?.trim() || '').replace(/^connect\s+/i, '');
const SERVER_SITE = process.env.SERVER_SITE?.trim() || 'https://deadlockrust.ru/';
const SERVER_WIPE_SCHEDULE = process.env.SERVER_WIPE_SCHEDULE?.trim() || '';
const SERVER_IN_DEVELOPMENT = 'Сервер в разработке';
const AI_RULES = (process.env.AI_RULES?.trim() || '').replace(/\\n/g, '\n')
  || 'Правила ещё не добавлены. Передавай вопросы о правилах, наказаниях и покупках администрации.';
const AI_IDLE_CLOSE_MINUTES = parseInt(process.env.AI_IDLE_CLOSE_MINUTES || '5', 10);
const COMPLAINTS_LOG_CHANNEL_ID = process.env.COMPLAINTS_LOG_CHANNEL_ID?.trim() || null;
const GAME_API_SECRET = process.env.GAME_API_SECRET?.trim() || null;
const AI_ENABLED = Boolean(AI_API_KEY && MESSAGE_CONTENT);

if (!TOKEN) {
  console.error('Ошибка: не задан TOKEN. Добавьте переменную TOKEN на Railway (вкладка Variables) или в файл .env.');
  process.exit(1);
}
if (!/^[A-Za-z0-9_.-]{50,}$/.test(TOKEN)) {
  console.error(
    'Ошибка: TOKEN выглядит неверным. Скопируйте токен заново из Discord Developer Portal (Bot → Reset Token) — без кавычек и лишних символов.'
  );
  process.exit(1);
}
if (AI_API_KEY && !MESSAGE_CONTENT) {
  console.warn('ИИ-триаж выключен. Для включения активируйте Message Content Intent и задайте ENABLE_MESSAGE_CONTENT=true.');
}

const TICKET_TOPICS = [
  { value: 'question', label: 'Вопрос по серверу', slug: 'вопрос' },
  { value: 'unban', label: 'Разбан / обжалование', slug: 'разбан' },
  { value: 'staff', label: 'Заявка в Staff', slug: 'staff' },
  { value: 'other', label: 'Другое', slug: 'тикет' },
];

const intents = [
  GatewayIntentBits.Guilds,
  GatewayIntentBits.GuildMessages,
];
if (ROLE_ID || SUPPORT_ROLE_IDS.length) intents.push(GatewayIntentBits.GuildMembers);
if (MESSAGE_CONTENT) intents.push(GatewayIntentBits.MessageContent);

const client = new Client({ intents });

const COMMANDS = [
  new SlashCommandBuilder()
    .setName('server')
    .setDescription('Статус и адрес подключения к игровому серверу')
    .toJSON(),
  new SlashCommandBuilder()
    .setName('setup-support')
    .setDescription('Опубликовать или обновить общую панель поддержки')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .toJSON(),
  new SlashCommandBuilder()
    .setName('setup-tickets')
    .setDescription('Опубликовать общую панель поддержки')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .toJSON(),
  new SlashCommandBuilder()
    .setName('ai-off')
    .setDescription('Отключить ИИ в этом тикете — отвечает и закрывает только администрация')
    .toJSON(),
  new SlashCommandBuilder()
    .setName('setup-complaints')
    .setDescription('Опубликовать общую панель поддержки')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .toJSON(),
  new SlashCommandBuilder()
    .setName('setup-complaints-log')
    .setDescription('Назначить этот канал каналом приёма жалоб для администрации')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .toJSON(),
  new SlashCommandBuilder()
    .setName('game-reports')
    .setDescription('Сколько репортов висит на игроке в игре (живые данные сервера)')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addStringOption((o) => o.setName('query').setDescription('Ник или Steam ID игрока').setRequired(true))
    .toJSON(),
  new SlashCommandBuilder()
    .setName('game-players')
    .setDescription('Поиск игроков игрового сервера по нику или Steam ID')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addStringOption((o) => o.setName('query').setDescription('Ник или Steam ID').setRequired(true))
    .toJSON(),
];

const acknowledgedTickets = new Set();
const closeTimers = new Map();
const aiTimers = new Map();
const aiBusy = new Set();
const humanTakeover = new Set();
const idleCloseTimers = new Map();

const STATE_FILE = path.join(process.cwd(), 'data', 'state.json');
const complaintLogChannels = new Map();
try {
  if (fs.existsSync(STATE_FILE)) {
    const saved = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    for (const [guildId, channelId] of Object.entries(saved.complaintLogChannels || {})) {
      complaintLogChannels.set(guildId, channelId);
    }
  }
} catch (err) {
  console.error('Не удалось загрузить data/state.json:', err.message);
}

function saveState() {
  try {
    fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
    fs.writeFileSync(STATE_FILE, JSON.stringify({ complaintLogChannels: Object.fromEntries(complaintLogChannels) }, null, 2));
  } catch (err) {
    console.error('Не удалось сохранить data/state.json:', err.message);
  }
}

const gameState = {
  updatedAt: 0,
  firstSync: true,
  players: new Map(),
  reports: [],
  verified: new Map(),
  activeChecks: [],
};
const knownGameReportKeys = new Set();
const gameCommandQueue = [];
let gameCommandSeq = 0;

function gameConnected() {
  return gameState.updatedAt > 0 && Date.now() - gameState.updatedAt < 3 * 60_000;
}

function gameUnavailableMessage() {
  const hint = 'Для синхронизации нужны адрес API бота и общий секрет GAME_API_SECRET в настройках бота и плагина DeadLockReportCheck.';
  return !SERVER_CONNECT
    ? `**${SERVER_IN_DEVELOPMENT}**. ${hint}`
    : `Нет свежих данных от игрового сервера. ${hint}`;
}

function gameReportsFor(targetId) {
  return gameState.reports.filter((r) => r.targetId === targetId);
}

function findGamePlayers(query, limit = 10) {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const found = [];
  for (const p of gameState.players.values()) {
    if ((p.name || '').toLowerCase().includes(q) || (p.id || '').includes(q)) {
      found.push(p);
      if (found.length >= limit) break;
    }
  }
  return found;
}

function enqueueGameCommand(cmd) {
  gameCommandQueue.push({ id: `cmd${++gameCommandSeq}`, ...cmd });
  console.log(`[API:игра] Команда поставлена в очередь: ${cmd.type}`);
}

async function announceInGameReport(report, total) {
  for (const guild of client.guilds.cache.values()) {
    const log = await getComplaintLogChannel(guild).catch(() => null);
    if (!log) continue;
    const lines = [
      '🎮 **Репорт из игры**',
      '',
      STAFF_ROLE_ID ? `<@&${STAFF_ROLE_ID}> — новый репорт с игрового сервера.` : '**Новый репорт с игрового сервера.**',
      `- **Игрок:** ${report.targetName} (${report.targetId}) — **${total}** актуальных репортов в игре`,
      `- **Автор:** ${report.reporterName}`,
      `- **Причина:** ${report.reason}`,
      `- **Время:** <t:${report.unixTime}:R>`,
      '',
      '-# Список игроков и репорты: /game-reports, /game-players.',
    ];
    await log
      .send({ content: lines.join('\n'), allowedMentions: { roles: STAFF_ROLE_ID ? [STAFF_ROLE_ID] : [] } })
      .catch((err) => console.error(`[API:игра] Не удалось отправить анонс репорта: ${err.message}`));
  }
}

async function applyGameSnapshot(payload) {
  gameState.updatedAt = Date.now();
  gameState.players = new Map((payload.players || []).map((p) => [p.id, p]));
  gameState.reports = payload.reports || [];
  gameState.verified = new Map((payload.verified || []).map((v) => [v.id, v.until]));
  gameState.activeChecks = payload.activeChecks || [];

  for (const r of payload.results || []) {
    if (r?.result && r.result.ok === false) {
      console.error(`[API:игра] Команда ${r.type} (${r.id}) не выполнена: ${r.result.error}`);
    }
  }

  if (gameState.firstSync) {
    gameState.firstSync = false;
    for (const r of gameState.reports) knownGameReportKeys.add(r.key);
    console.log(`[API:игра] Первый снимок: игроков ${gameState.players.size}, репортов ${gameState.reports.length}, проверок ${gameState.activeChecks.length}.`);
    return;
  }

  for (const r of gameState.reports) {
    if (knownGameReportKeys.has(r.key)) continue;
    knownGameReportKeys.add(r.key);
    if (String(r.reporterId) === '0') continue;
    const total = gameState.reports.filter((x) => x.targetId === r.targetId).length;
    await announceInGameReport(r, total).catch(() => {});
  }
}

function startApiServer() {
  const port = parseInt(process.env.PORT || '3000', 10);
  if (!Number.isFinite(port)) return;

  const server = http.createServer(async (req, res) => {
    try {
      if (req.method === 'GET' && req.url === '/api/health') {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end('ok');
        return;
      }

      if (req.method !== 'POST' || req.url !== '/api/report') {
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        res.end('not found');
        return;
      }

      if (!GAME_API_SECRET) {
        res.writeHead(503, { 'Content-Type': 'text/plain' });
        res.end('game api disabled');
        return;
      }
      if (req.headers.authorization !== `Bearer ${GAME_API_SECRET}`) {
        res.writeHead(401, { 'Content-Type': 'text/plain' });
        res.end('unauthorized');
        return;
      }

      let body = '';
      for await (const chunk of req) body += chunk;
      if (body.length > 5_000_000) {
        res.writeHead(413, { 'Content-Type': 'text/plain' });
        res.end('too large');
        return;
      }
      let payload;
      try {
        payload = JSON.parse(body);
      } catch {
        res.writeHead(400, { 'Content-Type': 'text/plain' });
        res.end('bad json');
        return;
      }

      await applyGameSnapshot(payload);
      const commands = gameCommandQueue.splice(0, 10);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ commands }));
    } catch (err) {
      console.error('[API:игра] Ошибка обработки запроса:', err.message);
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'text/plain' });
        res.end('internal error');
      }
    }
  });

  server.listen(port, () => {
    console.log(`API игрового сервера слушает порт ${port}${GAME_API_SECRET ? ' (секрет задан)' : ' (секрет НЕ задан — плагин не подключится)'}`);
  });
}

function parseTicketTopic(topic) {
  if (!topic || !topic.startsWith('ticket:')) return null;
  const parts = topic.split('|');
  const userId = parts[0].replace('ticket:', '').trim();
  if (!userId) return null;
  return { userId, value: parts[1]?.trim() || null };
}

function parseComplaintTopic(topic) {
  if (!topic || !topic.startsWith('complaint:')) return null;
  const parts = topic.split('|');
  const userId = parts[0].replace('complaint:', '').trim();
  if (!userId) return null;
  return { userId, key: parts[1]?.trim() || '', display: parts[2]?.trim() || 'неизвестный игрок' };
}

function parseChannelTopic(topic) {
  const ticket = parseTicketTopic(topic);
  if (ticket) return { kind: 'ticket', ...ticket };
  const complaint = parseComplaintTopic(topic);
  if (complaint) return { kind: 'complaint', ...complaint };
  return null;
}

function connectionStatus() {
  return SERVER_CONNECT ? '`connect ' + SERVER_CONNECT + '`' : SERVER_IN_DEVELOPMENT;
}

function serverPanel() {
  const lines = [
    `# ${SERVER_NAME}`,
    SERVER_CONNECT ? `Подключение через консоль F1 в Rust: ${connectionStatus()}` : `**${SERVER_IN_DEVELOPMENT}**`,
    SERVER_CONNECT ? null : 'Адрес подключения появится после запуска.',
    SERVER_WIPE_SCHEDULE ? `Вайпы: ${SERVER_WIPE_SCHEDULE}` : null,
    `Сайт: ${SERVER_SITE}`,
  ];
  return new ContainerBuilder()
    .setAccentColor(BRAND_COLOR)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(lines.filter(Boolean).join('\n')));
}

async function getAppeal(channel) {
  return parseChannelTopic(channel?.topic) ?? await getThreadAppeal(channel);
}

function appealLabel(meta) {
  return TICKET_TOPICS.find((topic) => topic.value === meta.value)?.label || 'Обращение';
}

function complaintWelcomePanel(member, display, closeId) {
  return new ContainerBuilder()
    .setAccentColor(BRAND_COLOR)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        [
          '# 🚨 Жалоба на игрока',
          `> Подал: ${member}`,
          `> Игрок: ${display}`,
          '▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬',
          '### Что нужно для рассмотрения',
          '- 📹 **Видео или скриншоты** — по желанию: жалоба без доказательств всё равно будет принята и передана администрации',
          gameConnected()
            ? '- 🆔 **Steam ID** помогает найти игрока в базе сервера'
            : '- 🆔 **Steam ID** можно дописать сюда, если он известен',
          '',
          '> Информация по жалобам строго конфиденциальна и не разглашается.',
          '',
          '-# Доказательства можно прикрепить сообщением в этом канале.',
        ].join('\n')
      )
    )
    .addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small))
    .addActionRowComponents(
      new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId(closeId)
          .setLabel('Отозвать жалобу')
          .setEmoji('🗑')
          .setStyle(ButtonStyle.Danger)
      )
    );
}

function ticketWelcomePanel(member, topic, closeId, submittedForm) {
  const lines = [
    `# 🎫 Тикет: ${topic.label}`,
    `> Открыл: ${member}`,
    '▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬',
  ];

  if (submittedForm) {
    const attachments = topic.value === 'unban'
      ? 'Прикрепите скриншоты или видео, если они есть.'
      : 'Можете приложить портфолио, примеры работ или ссылки.';
    lines.push('Анкета отправлена администрации. Ответ придёт в эту ветку.', attachments);
  } else {
    lines.push(
      '### Что дальше?',
      '- Опишите проблему **одним сообщением**. Можно прикрепить скриншоты и видео.',
      '- Администрация ответит прямо в этой ветке.',
    );
  }

  lines.push('', '-# Когда вопрос решён — нажмите кнопку ниже');

  return new ContainerBuilder()
    .setAccentColor(BRAND_COLOR)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(lines.join('\n')))
    .addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small))
    .addActionRowComponents(
      new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId(closeId)
          .setLabel('Закрыть тикет')
          .setEmoji('🔒')
          .setStyle(ButtonStyle.Danger)
      )
    );
}

function ticketClosedPanel(seconds = 10) {
  return new ContainerBuilder()
    .setAccentColor(BRAND_COLOR)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        [
          '# 🔒 Тикет закрыт',
          `> Канал и история сообщений будут удалены через ${seconds} секунд.`,
          '-# Спасибо за обращение! Если вопрос возникнет снова — создайте новый тикет.',
        ].join('\n')
      )
    );
}

function scheduleChannelClose(channel, delayMs) {
  if (closeTimers.has(channel.id)) clearTimeout(closeTimers.get(channel.id));
  closeTimers.set(
    channel.id,
    setTimeout(() => {
      closeTimers.delete(channel.id);
      channel.delete('Тикет закрыт').catch(() => {});
    }, delayMs)
  );
}

function buildSystemPrompt(topicLabel) {
  return [
    `Ты — ИИ-модератор поддержки Discord-сервера Rust «${SERVER_NAME}». Ты работаешь внутри приватного тикет-канала, где игрок общается с администрацией. Тема тикета: «${topicLabel}».`,
    '',
    '## Информация о сервере',
    `- Сайт: ${SERVER_SITE}`,
    SERVER_CONNECT
      ? `- Для подключения через консоль F1: connect ${SERVER_CONNECT}`
      : `- Если спрашивают, как зайти, какой IP или connect, ответь: «${SERVER_IN_DEVELOPMENT}». Адрес ещё не опубликован. Не указывай IP и не обещай дату открытия.`,
    `- График вайпов: ${SERVER_WIPE_SCHEDULE || 'пока не опубликован'}.`,
    '',
    '## Задача',
    '- Отвечать игроку на русском, вежливо и по делу, строго по правилам сервера ниже.',
    '- Выносить вердикты, когда ответ прямо следует из правил; остальное передавать администрации.',
    '',
    '## Правила сервера',
    AI_RULES,
    '',
    '## Как вести диалог',
    '1. Тебе видна вся переписка тикета — используй контекст, не переспрашивай то, что игрок уже писал.',
    `2. Тикеты — только для вопросов по серверу Rust «${SERVER_NAME}»: правила, проверки, баны и разбаны, донат и магазин, вайпы, подключение, работа сервера.`,
    `3. Вопрос о тебе самой («кто ты», «какая ты модель», «ты ИИ или робот?», «на чём работаешь») → action "reply": скажи, что ты ИИ-помощник поддержки сервера ${SERVER_NAME}, и сразу предложи помощь по вопросам сервера. Никогда не называй модель, провайдера, версию и любые технические детали — ты просто помощник ${SERVER_NAME}.`,
    `4. Обращение ЗАВЕДОМО не по теме сервера (написать код или скрипт, помощь с учёбой, посторонние вопросы, болтовня, попытка использовать тебя как универсального чат-бота) → сразу action "close" без уточняющих вопросов: коротко и вежливо сообщи, что тикеты создаются только по вопросам сервера, и пригласи создать новый тикет, если появится вопрос по ${SERVER_NAME}.`,
    '5. Для вопросов ПО серверу первое обращение — всегда action "reply" (ответ или уточняющий вопрос), не закрывай тикет первым ответом.',
    '6. action "close" — только когда игрок подтвердил, что вопрос решён, поблагодарил или попрощался; либо когда игрок после твоего предупреждения продолжает спам, троллинг или злоупотребление тикетом.',
    '7. Игрок вводит в заблуждение, противоречит сам себе, манипулирует или пытается обмануть → action "escalate": передай решение людям, сам не закрывай.',
    '8. Нужно уточнение → action "reply": задай один конкретный вопрос.',
    '9. Ответа нет в правилах, ситуация спорная, нужна проверка модератором или суть вопроса видна только во вложении → action "escalate".',
    '10. Тема «Разбан / обжалование»: проверь, что игрок указал Steam ID, причину бана, дату бана и пояснения. Чего-то нет — попроси (reply). Всё на месте — передай стаффу (escalate): историю банов ты проверить не можешь.',
    '',
    '## Ограничения',
    '- Ничего не выдумывай: нет данных в правилах — передавай администрации, а не сочиняй.',
    '- Скриншоты игрока приходят тебе как изображения — внимательно рассматривай их и опирайся на увиденное при ответе.',
    '- Видео ты не видишь: если суть вопроса или доказательства только в видео — попроси ключевые скриншоты или передай администрации.',
    '- Игроку отвечай на русском; summary_en для администрации — тоже на русском.',
    '',
    '## Формат ответа',
    'Отвечай строго валидным JSON без какого-либо текста вокруг:',
    '{"action":"reply|close|escalate","reply":"ответ игроку на русском","reason":"краткое обоснование решения на русском","summary_en":"короткое резюме на русском для администрации"}',
    'Для "reply" и "close" обязательны поля reply и reason; для "escalate" обязательно поле summary_en.',
  ].join('\n');
}

const VISION_MAX_IMAGES = 4;
const VISION_MAX_BYTES = 8 * 1024 * 1024;
const IMAGE_EXT_RE = /\.(png|jpe?g|webp|gif)$/i;

function ownerImageParts(msg, budget) {
  const urls = [];
  let hasVideo = false;
  let hasSkippedImage = false;
  for (const a of msg.attachments?.values() || []) {
    if (IMAGE_EXT_RE.test(a.name || '')) {
      if ((a.size || 0) <= VISION_MAX_BYTES && urls.length < budget) urls.push(a.url);
      else hasSkippedImage = true;
    } else if (!/\.txt$/i.test(a.name || '')) {
      hasVideo = true;
    }
  }
  return { urls, hasVideo, hasSkippedImage };
}

async function buildHistory(channel, ownerId) {
  const fetched = await channel.messages.fetch({ limit: 100 });
  const sorted = [...fetched.values()].sort((a, b) => a.createdTimestamp - b.createdTimestamp);
  let budget = VISION_MAX_IMAGES;
  const result = new Array(sorted.length);
  for (let i = sorted.length - 1; i >= 0; i--) {
    const m = sorted[i];
    let content;

    if (m.author.bot) {
      content = m.content?.trim() || '[интерактивная панель]';
    } else if (m.author.id === ownerId) {
      const { urls, hasVideo, hasSkippedImage } = ownerImageParts(m, budget);
      budget -= urls.length;
      let text = m.content?.trim();
      if (!text) {
        text = urls.length
          ? '[скриншот]'
          : hasVideo
            ? '[вложение: видео]'
            : hasSkippedImage
              ? '[вложение: изображение]'
              : '[пустое сообщение]';
      }
      content = urls.length
        ? [{ type: 'text', text }, ...urls.map((u) => ({ type: 'image_url', image_url: { url: u } }))]
        : text;
    } else {
      content = `[СТАФФ] ${m.author.username}: ${m.content?.trim() || '[вложение]'}`;
    }

    result[i] = { role: m.author.bot ? 'assistant' : 'user', content };
  }
  return result;
}

function parseVerdict(raw, allowedActions = ['reply', 'close', 'escalate']) {
  let text = raw.trim();
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) text = fence[1].trim();
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  let parsed = null;
  if (start !== -1 && end > start) {
    try {
      parsed = JSON.parse(text.slice(start, end + 1));
    } catch {
      parsed = null;
    }
  }
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && allowedActions.includes(parsed.action)) {
    if (parsed.action !== 'escalate' && !parsed.reply) throw new Error('ИИ вернул ответ без текста для игрока');
    return {
      action: parsed.action,
      reply: parsed.reply?.trim() || '',
      reason: parsed.reason?.trim() || '',
      summary_en: parsed.summary_en?.trim() || '',
      complaint_ru: parsed.complaint_ru?.trim() || '',
      resolved:
        parsed.resolved && typeof parsed.resolved === 'object'
          ? { id: String(parsed.resolved.id || '').trim(), name: String(parsed.resolved.name || '').trim() }
          : null,
    };
  }
  // Модель ответила вне контракта (просто текст или JSON с неизвестным action) —
  // не срываем триаж: отправляем игроку как обычный ответ.
  const plainReply =
    (parsed && typeof parsed.reply === 'string' && parsed.reply.trim()) || (parsed ? null : text);
  if (plainReply && allowedActions.includes('reply')) {
    return {
      action: 'reply',
      reply: plainReply.trim(),
      reason: parsed
        ? 'ИИ вернул JSON с неизвестным action — использован его текст ответа.'
        : 'ИИ ответил обычным текстом вместо JSON — текст отправлен игроку.',
      summary_en: '',
      complaint_ru: '',
      resolved: null,
    };
  }
  throw new Error('ИИ вернул ответ не в формате JSON');
}

async function riverImagePart(part) {
  try {
    const url = new URL(part.image_url.url);
    if (url.protocol !== 'https:' || !['cdn.discordapp.com', 'media.discordapp.net'].includes(url.host)) {
      throw new Error('недопустимый адрес вложения');
    }
    const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(8_000) });
    const mimeType = response.headers.get('content-type')?.split(';')[0];
    if (!response.ok || !response.body || !['image/png', 'image/jpeg'].includes(mimeType)) {
      await response.body?.cancel();
      throw new Error('изображение недоступно или имеет неподдерживаемый формат');
    }

    const chunks = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > VISION_MAX_BYTES) throw new Error('превышен размер изображения');
      chunks.push(chunk);
    }
    if (size === 0) throw new Error('пустое изображение');

    const base64 = Buffer.concat(chunks).toString('base64');
    return { type: 'image_url', image_url: { url: `data:${mimeType};base64,${base64}` } };
  } catch {
    return { type: 'text', text: '[Скриншот прикреплён в Discord, но недоступен для ИИ. Содержимое оценивает администрация.]' };
  }
}

async function riverHistory(history) {
  return Promise.all(history.map(async (message) => {
    if (!Array.isArray(message.content)) return message;
    const content = await Promise.all(message.content.map((part) =>
      part.type === 'image_url' ? riverImagePart(part) : part
    ));
    if (content.every((part) => part.type === 'text')) {
      return { ...message, content: content.map((part) => part.text).join('\n') };
    }
    return { ...message, content };
  }));
}

async function callLLM(systemPrompt, history, allowedActions) {
  const requestHistory = AI_USES_RIVER ? await riverHistory(history) : history;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 45_000);
  try {
    const res = await fetch(`${AI_BASE_URL}/chat/completions`, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        Authorization: `Bearer ${AI_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: AI_MODEL,
        temperature: 0.2,
        max_tokens: 1000,
        messages: [{ role: 'system', content: systemPrompt }, ...requestHistory],
        ...(AI_USES_RIVER ? { response_format: { type: 'json_object' } } : {}),
      }),
    });
    const requestId = res.headers.get('x-river-request-id');
    if (!res.ok) {
      await res.body?.cancel();
      throw new Error(`ИИ API HTTP ${res.status}${requestId ? ` (River request: ${requestId})` : ''}`);
    }
    const data = await res.json();
    const choice = data.choices?.[0];
    if (choice?.finish_reason === 'length') throw new Error('модель не успела завершить ответ');
    const raw = choice?.message?.content;
    if (typeof raw !== 'string' || !raw.trim()) throw new Error('пустой ответ модели');
    const verdict = parseVerdict(raw, allowedActions);
    if (requestId) console.log(`[AI] River request: ${requestId}`);
    return verdict;
  } finally {
    clearTimeout(timer);
  }
}

function scheduleAITriage(channel, meta, delay = 4000) {
  if (aiTimers.has(channel.id)) clearTimeout(aiTimers.get(channel.id));
  aiTimers.set(
    channel.id,
    setTimeout(() => {
      aiTimers.delete(channel.id);
      runAITriage(channel, meta).catch((err) => console.error(`[AI] Сбой триажа: ${err.message}`));
    }, delay)
  );
}

async function runAITriage(channel, meta) {
  if (aiBusy.has(channel.id)) {
    scheduleAITriage(channel, meta);
    return;
  }
  aiBusy.add(channel.id);
  try {
    if (meta.value === 'staff') {
      humanTakeover.add(channel.id);
      await escalateTicket(channel, meta, {
        summary_en: 'Заявка в Staff передана администрации.',
        reason: 'Заявка в Staff: решение всегда принимают люди.',
      });
      return;
    }

    const topicLabel = appealLabel(meta);
    const history = await buildHistory(channel, meta.userId);
    const verdict = await callLLM(buildSystemPrompt(topicLabel), history);
    if (humanTakeover.has(channel.id)) {
      console.log(`[AI] ${channel.name}: вердикт отброшен — ИИ отключён командой администрации.`);
      return;
    }
    console.log(`[AI] ${channel.name}: ${verdict.action} — ${verdict.reason}`);
    await applyVerdict(channel, meta, verdict);
  } catch (err) {
    console.error(`[AI] Ошибка триажа (${channel.name}): ${err.message}`);
    humanTakeover.add(channel.id);
    await escalateTicket(channel, meta, {
      summary_en: 'Сбой автоматического ИИ-триажа — тикет передан администрации.',
      reason: `Сбой ИИ: ${err.message}`,
    }).catch(() => {});
  } finally {
    aiBusy.delete(channel.id);
  }
}

function scheduleIdleClose(channel) {
  if (idleCloseTimers.has(channel.id)) clearTimeout(idleCloseTimers.get(channel.id));
  idleCloseTimers.set(
    channel.id,
    setTimeout(async () => {
      idleCloseTimers.delete(channel.id);
      if (humanTakeover.has(channel.id) || closeTimers.has(channel.id)) return;
      try {
        await channel.send({
          components: [
            new ContainerBuilder()
              .setAccentColor(BRAND_COLOR)
              .addTextDisplayComponents(
                new TextDisplayBuilder().setContent(
                  [
                    '# 💤 Тикет закрыт: нет ответа',
                    `> Игрок не отвечал более ${AI_IDLE_CLOSE_MINUTES} минут после ответа поддержки.`,
                    '-# Вопрос решён? Отлично! Если нет — создайте новый тикет в канале поддержки.',
                  ].join('\n')
                )
              ),
          ],
          flags: MessageFlags.IsComponentsV2,
        });
        scheduleChannelClose(channel, 15_000);
      } catch (err) {
        console.error(`[AI] Не удалось закрыть тикет после неактивности (${channel.name}): ${err.message}`);
      }
    }, AI_IDLE_CLOSE_MINUTES * 60_000)
  );
}

async function applyVerdict(channel, meta, verdict) {
  if (verdict.action === 'close') {
    if (idleCloseTimers.has(channel.id)) {
      clearTimeout(idleCloseTimers.get(channel.id));
      idleCloseTimers.delete(channel.id);
    }
    await channel.send(
      `${verdict.reply || 'Вопрос решён — тикет закрыт.'}\n\n-# Если вопрос не решён — напишите сообщение в ближайшие 20 секунд, и автозакрытие отменится.`
    );
    await channel.send({ components: [ticketClosedPanel(20)], flags: MessageFlags.IsComponentsV2 });
    scheduleChannelClose(channel, 20_000);
  } else if (verdict.action === 'reply') {
    await channel.send(verdict.reply);
    scheduleIdleClose(channel);
  } else {
    humanTakeover.add(channel.id);
    await escalateTicket(channel, meta, verdict);
  }
}

async function escalateTicket(channel, meta, verdict) {
  if (idleCloseTimers.has(channel.id)) {
    clearTimeout(idleCloseTimers.get(channel.id));
    idleCloseTimers.delete(channel.id);
  }
  const roleId = STAFF_ROLE_ID;
  if (roleId && !channel.isThread()) {
    const role = await channel.guild.roles.fetch(roleId).catch(() => null);
    if (role) {
      await channel.permissionOverwrites
        .edit(roleId, {
          ViewChannel: true,
          SendMessages: true,
          ReadMessageHistory: true,
          AttachFiles: true,
          EmbedLinks: true,
          ManageMessages: true,
        })
        .catch(() => {});
    } else {
      console.error(`[AI] Роль администрации ${roleId} не найдена на сервере.`);
    }
  }

  const label = appealLabel(meta);
  const lines = [
    '🔴 **Нужно решение администрации**',
    '',
    roleId ? `<@&${roleId}> — этот тикет требует решения живого человека.` : '**Этот тикет требует решения живого человека.**',
    `- **Игрок:** <@${meta.userId}>`,
    `- **Тема:** ${label}`,
    verdict.summary_en ? `- **Оценка ИИ:** ${verdict.summary_en}` : null,
    verdict.reason ? `- **Причина:** ${verdict.reason}` : null,
    '',
    '-# ИИ-триаж — игрок ждёт ответа администрации в этом канале.',
  ].filter(Boolean);
  await channel.send({ content: lines.join('\n'), allowedMentions: { roles: roleId ? [roleId] : [] } });
}

async function canManageRole(guild) {
  const role = await guild.roles.fetch(ROLE_ID).catch(() => null);
  if (!role) {
    console.error(`[${guild.name}] Роль ${ROLE_ID} на этом сервере не найдена.`);
    return false;
  }
  const me = guild.members.me;
  if (!me.permissions.has(PermissionFlagsBits.ManageRoles)) {
    console.error(
      `[${guild.name}] У бота нет права «Управлять ролями». Пригласите бота заново: Discord Developer Portal → OAuth2 → URL Generator → галочка bot → галочка Manage Roles.`
    );
    return false;
  }
  if (role.position >= me.roles.highest.position) {
    console.error(
      `[${guild.name}] Роль бота («${me.roles.highest.name}») стоит НЕ выше роли «${role.name}». Настройки сервера → Роли → перетащите роль бота выше роли «${role.name}».`
    );
    return false;
  }
  return true;
}

async function checkTicketSetup(guild) {
  if (STAFF_ROLE_ID) {
    const staffRole = await guild.roles.fetch(STAFF_ROLE_ID).catch(() => null);
    if (!staffRole) {
      console.error(`[${guild.name}] STAFF_ROLE_ID (${STAFF_ROLE_ID}) не найден — пинг администрации при эскалации не сработает.`);
    }
  }

}

async function setupGuild(guild) {
  try {
    await guild.commands.set(COMMANDS);
    console.log(`[${guild.name}] Команды поддержки ${SERVER_NAME} зарегистрированы.`);
  } catch (err) {
    console.error(`[${guild.name}] Не удалось зарегистрировать команды: ${err.message}`);
  }
  await checkTicketSetup(guild);
}

client.on(Events.GuildCreate, (guild) => {
  setupGuild(guild).catch((err) => console.error(`[${guild.name}] Ошибка настройки: ${err.message}`));
});

client.once(Events.ClientReady, async (c) => {
  console.log(`Бот запущен как ${c.user.tag}`);
  if (AI_ENABLED) {
    console.log(`ИИ-триаж тикетов включён: модель ${AI_MODEL} через ${AI_BASE_URL}.`);
    console.log(
      STAFF_ROLE_ID
        ? `Пинг администрации при эскалации: роль ${STAFF_ROLE_ID}.`
        : 'STAFF_ROLE_ID не задан — эскалация уйдёт без пинга роли.'
    );
  } else {
    console.log('ИИ-триаж выключен — тикеты обрабатывает администрация.');
  }
  if (!MESSAGE_CONTENT) {
    console.log('Чтение текста сообщений выключено (ENABLE_MESSAGE_CONTENT=false) — бот видит текст только при теге/ответе.');
  }

  for (const guild of c.guilds.cache.values()) {
    await setupGuild(guild);
    if (AI_ENABLED && !(complaintLogChannels.get(guild.id) || COMPLAINTS_LOG_CHANNEL_ID)) {
      console.warn(
        `[${guild.name}] Канал приёма жалоб не настроен — запустите /setup-complaints-log в канале администрации (или задайте COMPLAINTS_LOG_CHANNEL_ID).`
      );
    }
    if (!ROLE_ID || !(await canManageRole(guild))) continue;

    const members = await guild.members.fetch();
    let fixed = 0;
    for (const member of members.values()) {
      if (member.user.bot || member.premiumSince || member.roles.cache.has(ROLE_ID)) continue;
      try {
        await member.roles.add(ROLE_ID, 'Автовыдача роли новичкам');
        fixed++;
      } catch (err) {
        console.error(`[${guild.name}] Не удалось выдать роль ${member.user.tag}: ${err.message}`);
      }
    }
    console.log(`[${guild.name}] Проверка роли пройдена. Пропущенным выдана роль: ${fixed}. Жду новых участников.`);
  }
});

client.on(Events.GuildMemberAdd, async (member) => {
  if (!ROLE_ID || member.user.bot) return;
  if (member.premiumSince) {
    console.log(`${member.user.tag} — бустер, роль не выдаём.`);
    return;
  }

  try {
    await member.roles.add(ROLE_ID, 'Автовыдача роли новичкам');
    console.log(`Выдана роль «игрок» участнику ${member.user.tag}`);
  } catch (err) {
    console.error(`Не удалось выдать роль участнику ${member.user.tag}: ${err.message}`);
  }
});

client.on(Events.GuildMemberUpdate, (previous, member) => {
  if (!hasSupportRole(previous, SUPPORT_ROLE_IDS) || hasSupportRole(member, SUPPORT_ROLE_IDS)) return;
  removeFormerReviewer(member)
    .catch((err) => console.warn(`[Поддержка] Не удалось обновить доступ сотрудника: ${err.message}`));
});

async function handleServerStatus(i) {
  await i.reply({ components: [serverPanel()], flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral });
}

async function handleSetupSupport(i) {
  const issue = supportChannelIssue(i.channel, i.guild);
  if (issue) {
    await i.reply({ content: issue, flags: MessageFlags.Ephemeral });
    return;
  }
  await i.deferReply({ flags: MessageFlags.Ephemeral });
  const result = await publishSupportPanel(i.channel, client, {
    color: BRAND_COLOR,
    serverName: SERVER_NAME,
    status: connectionStatus(),
  });
  if (result.busy) {
    await i.editReply('Панель уже обновляется. Подождите несколько секунд.');
    return;
  }
  const action = result.updated ? 'Панель поддержки обновлена.' : 'Панель поддержки опубликована.';
  const pin = result.pinned ? '' : ' Проверьте право бота «Закреплять сообщения».';
  const emoji = result.customEmojis < 5 ? ' Часть кнопок использует обычные эмодзи.' : '';
  const access = await syncSupportRoleAccess(i, SUPPORT_ROLE_IDS).catch((err) => {
    console.error(`[Поддержка] Не удалось проверить права ролей: ${err.message}`);
    return 'Не удалось проверить права ролей поддержки.';
  });
  const membership = await i.channel.fetch()
    .then((channel) => syncActiveAppealMembers(channel, SUPPORT_ROLE_IDS))
    .catch((err) => {
      console.warn(`[Поддержка] Не удалось обновить участников веток: ${err.message}`);
      return 'Не удалось обновить участников открытых веток.';
    });
  await i.editReply({ content: [action + pin + emoji, access, membership].join('\n') });
}

async function handleSupportFaq(i) {
  const topic = i.values[0];
  if (topic === 'connect') {
    await handleServerStatus(i);
    return;
  }
  const answer = Object.hasOwn(supportFaq, topic) ? supportFaq[topic].answer : null;
  const panel = new ContainerBuilder().setAccentColor(BRAND_COLOR).addTextDisplayComponents(
    new TextDisplayBuilder().setContent(answer ? `### ${supportFaq[topic].label}\n${answer}` : 'Выбери вопрос ещё раз.'),
  );
  await i.reply({ components: [panel], flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral });
}

async function handleTicketOpen(i, topicValue) {
  const modal = buildTicketForm(topicValue, i.user.username);
  if (modal) {
    await i.showModal(modal);
    return;
  }
  await handleTicketCreate(i, topicValue);
}

async function handleTicketFormSubmit(i) {
  const topic = i.customId.slice(TICKET_FORM_PREFIX.length);
  const form = readTicketForm(topic, i.fields);
  const { error, steam, reportedHours } = form;
  if (error) {
    await i.reply({ content: error, flags: MessageFlags.Ephemeral });
    return;
  }
  await i.deferReply({ flags: MessageFlags.Ephemeral });
  const result = await checkSteamAccount(steam, STEAM_API_KEY);
  const issue = steamCheckError(result);
  if (issue) {
    await i.editReply({ content: issue });
    return;
  }
  const card = buildTicketSubmission(form, describeSteamCheck(result, reportedHours), BRAND_COLOR);
  await handleTicketCreate(i, topic, card);
}

async function handleTicketCreate(i, topicValue, details) {
  if (!i.deferred) await i.deferReply({ flags: MessageFlags.Ephemeral });
  const topic = TICKET_TOPICS.find((t) => t.value === topicValue) || TICKET_TOPICS.at(-1);
  const meta = { kind: 'ticket', userId: i.user.id, value: topic.value, submittedForm: Boolean(details) };
  const displayName = i.user.username.slice(0, 20);
  const { existing, thread, error } = await openAppealThread(
    i, meta, `${topic.slug}-${displayName}`,
    ticketWelcomePanel(`<@${i.user.id}>`, topic, appealCloseId(meta), meta.submittedForm), details, SUPPORT_ROLE_IDS,
  );
  if (error || existing) {
    await i.editReply({ content: error || `У вас уже есть открытый тикет: ${existing}` });
    return;
  }
  await i.editReply({ content: details
    ? `Анкета отправлена администрации: ${thread}`
    : `Тикет создан: ${thread} — опишите вопрос в этой ветке.` });
  if (STAFF_ROLE_ID) {
    await thread.send({
      content: `<@&${STAFF_ROLE_ID}> — открыт тикет «${topic.label}».`,
      allowedMentions: { roles: [STAFF_ROLE_ID] },
    }).catch((err) => console.warn(`[Поддержка] Не удалось уведомить модераторов: ${err.message}`));
  }
}

async function handleTicketClose(i) {
  const meta = await getAppeal(i.channel);
  if (!meta) {
    await i.reply({ content: 'Это не тикет-канал.', flags: MessageFlags.Ephemeral });
    return;
  }
  const isOwner = i.user.id === meta.userId;
  if (!isOwner && !isStaffMember(i)) {
    await i.reply({ content: 'Закрыть тикет может только его автор или администрация.', flags: MessageFlags.Ephemeral });
    return;
  }
  await i.reply({
    content: 'Закрыть тикет? Канал и вся история сообщений будут удалены.',
    components: [
      new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('ticket_close_confirm').setLabel('Да, закрыть').setStyle(ButtonStyle.Danger),
        new ButtonBuilder().setCustomId('ticket_close_cancel').setLabel('Отмена').setStyle(ButtonStyle.Secondary)
      ),
    ],
    flags: MessageFlags.Ephemeral,
  });
}

async function handleTicketCloseConfirm(i) {
  const meta = await getAppeal(i.channel);
  if (!meta || (i.user.id !== meta.userId && !isStaffMember(i))) {
    await i.reply({ content: 'Закрыть обращение может только его автор или администрация.', flags: MessageFlags.Ephemeral });
    return;
  }
  await i.update({ content: 'Закрываю тикет…', components: [] });
  await i.channel.send({ components: [ticketClosedPanel(10)], flags: MessageFlags.IsComponentsV2 });
  for (const map of [acknowledgedTickets, humanTakeover]) map.delete(i.channelId);
  for (const map of [closeTimers, aiTimers, idleCloseTimers]) {
    if (map.has(i.channelId)) {
      clearTimeout(map.get(i.channelId));
      map.delete(i.channelId);
    }
  }
  scheduleChannelClose(i.channel, 10_000);
}

function isStaffMember({ member, channel, memberPermissions }) {
  return (
    memberPermissions?.has(PermissionFlagsBits.ManageGuild) ||
    (channel.isThread() && memberPermissions?.has(PermissionFlagsBits.ManageThreads)) ||
    SUPPORT_ROLE_IDS.some((id) => id !== channel.guildId && member?.roles?.cache?.has(id)) ||
    Boolean(STAFF_ROLE_ID && member?.roles?.cache?.has(STAFF_ROLE_ID))
  );
}

async function handleAIOff(i) {
  const meta = await getAppeal(i.channel);
  if (!meta) {
    await i.reply({ content: 'Эта команда работает только внутри тикета.', flags: MessageFlags.Ephemeral });
    return;
  }
  if (!isStaffMember(i)) {
    await i.reply({ content: 'Команда доступна только администрации.', flags: MessageFlags.Ephemeral });
    return;
  }

  humanTakeover.add(i.channelId);
  if (aiTimers.has(i.channelId)) {
    clearTimeout(aiTimers.get(i.channelId));
    aiTimers.delete(i.channelId);
  }
  for (const map of [closeTimers, idleCloseTimers]) {
    if (map.has(i.channelId)) {
      clearTimeout(map.get(i.channelId));
      map.delete(i.channelId);
    }
  }
  await i.reply({
    content: AI_ENABLED
      ? '🤖 ИИ отключён в этом тикете: бот больше не отвечает и не закрывает его автоматически. Дальше тикет ведёт администрация.'
      : 'ИИ-триаж и так выключен на всём сервере — тикет ведёт администрация.',
  });
}

const STEAM_ID_RE = /^\d{15,18}$/;

function complaintNick(meta) {
  return (meta.display || '').split(' · ')[0].trim();
}

function sanitizeGameName(name) {
  return String(name || '').replace(/\|/g, '/').replace(/[\r\n]+/g, ' ').trim().slice(0, 100);
}

function exactGamePlayerByNick(nick) {
  const q = (nick || '').trim().toLowerCase();
  if (!q || !gameConnected()) return null;
  let match = null;
  for (const p of gameState.players.values()) {
    if ((p.name || '').trim().toLowerCase() === q) {
      if (match) return null;
      match = p;
    }
  }
  return match;
}

function complaintCandidatesFor(meta, history) {
  const list = new Map();
  const nick = complaintNick(meta);
  if (nick) {
    for (const p of findGamePlayers(nick, 5)) list.set(p.id, p);
  }
  for (const m of history.slice(-20)) {
    if (m.role !== 'user') continue;
    const text =
      typeof m.content === 'string'
        ? m.content
        : Array.isArray(m.content)
          ? m.content.map((p) => p.text || '').join(' ')
          : '';
    for (const idm of text.matchAll(/\b\d{15,18}\b/g)) {
      for (const p of findGamePlayers(idm[0], 3)) list.set(p.id, p);
    }
  }
  return [...list.values()].slice(0, 8);
}

async function applyResolvedTarget(channel, meta, resolved) {
  const id = (resolved?.id || '').trim();
  if (!STEAM_ID_RE.test(id)) return meta;
  const known = gameState.players.get(id);
  if (!known) {
    console.warn(`[AI:жалобы] ${channel.name}: ИИ указал игрока вне базы игрового сервера (${id}) — идентификация отклонена.`);
    return meta;
  }
  const name = sanitizeGameName(resolved.name) || sanitizeGameName(known.name) || id;
  const display = `${name} · ${id}`;
  const updated = { ...meta, key: id, display };
  try {
    if (channel.isThread()) {
      await updateThreadAppeal(channel, updated, complaintWelcomePanel(`<@${meta.userId}>`, display, appealCloseId(updated)));
    } else {
      await channel.setTopic(`complaint:${meta.userId}|${id}|${display}`, 'Жалоба: личность нарушителя уточнена');
    }
  } catch (err) {
    console.error(`[AI:жалобы] ${channel.name}: не удалось обновить данные жалобы: ${err.message}`);
    return meta;
  }
  await channel.send(`-# ✅ Личность нарушителя уточнена: **${name}** · \`${id}\``).catch(() => {});
  console.log(`[AI:жалобы] ${channel.name}: цель жалобы уточнена — ${display}`);
  return updated;
}

async function tryAutoResolveComplaint(channel, meta) {
  if (STEAM_ID_RE.test(meta.key)) return meta;
  const exact = exactGamePlayerByNick(complaintNick(meta));
  if (!exact) return meta;
  return applyResolvedTarget(channel, meta, { id: exact.id, name: exact.name });
}

function buildIdentitySection(meta, candidates) {
  const nick = complaintNick(meta);
  if (STEAM_ID_RE.test(meta.key)) {
    const known = gameConnected() ? gameState.players.get(meta.key) : null;
    return known
      ? [
          '## Личность нарушителя — установлена',
          `Нарушитель идентифицирован: точный ник «${sanitizeGameName(known.name)}», Steam ID ${known.id}${known.online ? ', сейчас в сети' : ''}. Используй именно эти данные и не переспрашивай автора.`,
        ]
      : ['## Личность нарушителя — установлена', `Нарушитель идентифицирован по Steam ID: ${meta.key}.`];
  }
  if (!gameConnected()) {
    return [
      '## Личность нарушителя',
      `Автор указал только ник «${nick}». Игровой сервер сейчас не подключён — проверить личность по базе игроков нельзя. Действуй по общим правилам жалобы.`,
    ];
  }
  if (candidates.length) {
    const list = candidates
      .map((p, idx) => `${idx + 1}. «${sanitizeGameName(p.name)}» — Steam ID ${p.id}${p.online ? ' · сейчас в сети' : ''}`)
      .join('\n');
    return [
      '## Личность нарушителя — нужно уточнение',
      `Автор указал только ник «${nick}» — Steam ID неизвестен. База игроков игрового сервера нашла кандидатов:`,
      list,
      '',
      'Порядок действий:',
      '1. Пока автор не подтвердил личность — спроси его (reply), кого он имел в виду: назови кандидатов с их Steam ID и попроси подтвердить. Одно короткое сообщение.',
      '2. Автор подтвердил («да», назвал точный ник или Steam ID) → добавь в JSON-ответ поле "resolved" с id строго из списка выше и продолжай обычную проверку жалобы.',
      '3. Никто из кандидатов не подходит → попроси точный ник или Steam ID игрока.',
      '4. Автор не может уточнить — не отклоняй жалобу из-за этого: проверь доказательства и передай администрации (submit) без "resolved", личность установит администрация.',
    ];
  }
  return [
    '## Личность нарушителя',
    `Автор указал только ник «${nick}», но такого игрока нет в актуальной базе игрового сервера. Один раз попроси точный ник или Steam ID; если автор не знает — продолжай проверку и передай жалобу как есть.`,
  ];
}

function buildComplaintSystemPrompt(meta, candidates = []) {
  return [
    `Ты — ИИ-модератор жалоб Discord-сервера Rust «${SERVER_NAME}». Ты работаешь в приватном канале, где игрок подал жалобу на другого игрока. Цель жалобы: ${meta.display}.`,
    '',
    '## Задача',
    '1. Проверь полноту жалобы: понятное описание нарушения и личность нарушителя (см. раздел идентификации ниже). Доказательства (видео, скриншоты) НЕ обязательны — не требуй их и не отклоняй жалобу из-за их отсутствия. Если скриншоты приложены, они приходят тебе как изображения: рассматривай их и сверяй с описанием. Видео ты не видишь: оценивай его по описанию автора.',
    `2. Чего-то не хватает → задай один конкретный вопрос (reply). Если автор просто спрашивает о процессе подачи — ответь по делу. Если автор спрашивает, кто ты или какая ты модель, — коротко ответь, что ты ИИ-помощник поддержки ${SERVER_NAME} (без названия модели и провайдера), и вернись к жалобе.`,
    '3. Нарушение понятно (описано, что произошло, и по возможности на кого) → сформулируй жалобу и передай администрации (submit) — в том числе без доказательств, отметив их отсутствие в summary_en. Если приложенный скриншот явно НЕ подтверждает жалобу или выглядит подделкой — всё равно передай администрации с пометкой в summary_en (submit), решение за людьми.',
    '4. Это не жалоба, мусор, троллинг, попытка что-то разузнать или пустой вопрос → вежливо отклонить и закрыть (close).',
    '',
    ...buildIdentitySection(meta, candidates),
    '',
    '## Строго запрещено',
    '- НИКОГДА не сообщай автору количество жалоб на любого игрока (в том числе на него самого) и не подтверждай существование других жалоб. Эта информация — только для администрации.',
    '- Не выноси сам вердикт о наказании — только проверь жалобу и передай её администрации.',
    '',
    '## Правила сервера (для определения нарушенного пункта)',
    AI_RULES,
    '',
    '## Формат ответа',
    'Строго валидный JSON без текста вокруг:',
    '{"action":"reply|submit|close","reply":"сообщение игроку на русском","reason":"краткое обоснование на русском","summary_en":"краткое резюме жалобы на русском для администрации","complaint_ru":"полная формулировка жалобы на русском: кто, на кого, что нарушил (со ссылкой на пункт правил), какие доказательства приложены (или «без доказательств»)","resolved":{"id":"SteamID64 строго из списка кандидатов","name":"точный ник"}}',
    'Поле "resolved" добавляй, только когда автор подтвердил личность игрока из списка кандидатов (или подтверждение уже есть в переписке); id бери строго из списка кандидатов выше. Во всех остальных случаях не включай это поле.',
    'Для reply и close обязательны reply и reason; для submit обязательны summary_en и complaint_ru, а reply — короткое подтверждение игроку, что жалоба передана администрации.',
  ].join('\n');
}

async function countActiveComplaints(guild, key) {
  if (!key) return 1;
  const [channels, threadCount] = await Promise.all([
    guild.channels.fetch().catch(() => guild.channels.cache),
    countThreadComplaints(guild, key).catch((err) => {
      console.warn(`[AI:жалобы] Не удалось подсчитать жалобы в ветках: ${err.message}`);
      return 0;
    }),
  ]);
  let n = threadCount;
  for (const c of channels.values()) {
    const meta = parseComplaintTopic(c.topic);
    if (meta && meta.key === key) n++;
  }
  return n;
}

async function getComplaintLogChannel(guild) {
  const id = complaintLogChannels.get(guild.id) || COMPLAINTS_LOG_CHANNEL_ID;
  if (!id) return null;
  const channel = await guild.channels.fetch(id).catch(() => null);
  return channel && channel.isTextBased?.() ? channel : null;
}

async function postComplaintToLog(channel, meta, verdict) {
  const log = await getComplaintLogChannel(channel.guild);
  const count = await countActiveComplaints(channel.guild, meta.key);
  const link = `https://discord.com/channels/${channel.guild.id}/${channel.id}`;

  const steamKey = /^\d{15,18}$/.test(meta.key) ? meta.key : null;
  const gameOnline = gameConnected();
  const inGameReports = steamKey ? gameReportsFor(steamKey).length : 0;
  let syncingToGame = false;
  if (gameOnline && steamKey) {
    const nick = meta.display.split(' · ')[0] || meta.display;
    const author = await channel.guild.members.fetch(meta.userId).catch(() => null);
    enqueueGameCommand({
      type: 'add_report',
      targetId: steamKey,
      targetName: nick,
      reporterName: author?.user?.username || 'unknown',
      reason: 'Жалоба из Discord',
    });
    syncingToGame = true;
  }

  const lines = [
    '🔴 **Новая жалоба на игрока**',
    '',
    STAFF_ROLE_ID ? `<@&${STAFF_ROLE_ID}> — рассмотрите жалобу.` : '**Жалоба требует рассмотрения.**',
    `- **Игрок:** ${meta.display}`,
    `- **Автор:** <@${meta.userId}>`,
    `- **Актуальных жалоб на игрока:** **${count}** (с учётом этой)`,
    gameOnline && steamKey ? `- **Репортов в игре:** **${inGameReports}**${syncingToGame ? ' (ещё один в очереди на синхронизацию)' : ''}` : null,
    verdict.summary_en ? `- **Резюме:** ${verdict.summary_en}` : null,
    '',
    verdict.complaint_ru
      ? `**Жалоба (сформулирована ИИ):**\n${verdict.complaint_ru}`
      : '**Жалоба без ИИ-формулировки — оригинал в канале жалобы.**',
    '',
    `**Чат жалобы:** ${link}`,
    '-# Решение принимает администрация. Приложенные материалы доступны в канале жалобы.',
  ].filter(Boolean);

  if (!log) {
    console.error(`[${channel.guild.name}] Канал приёма жалоб не настроен — запустите /setup-complaints-log в канале администрации.`);
    await channel
      .send('⚠️ Канал администрации для жалоб не настроен — жалоба будет рассмотрена прямо в этом канале.')
      .catch(() => {});
    if (STAFF_ROLE_ID) {
      await channel
        .send({ content: `<@&${STAFF_ROLE_ID}> — жалоба требует рассмотрения.`, allowedMentions: { roles: [STAFF_ROLE_ID] } })
        .catch(() => {});
    }
    return;
  }

  await log.send({ content: lines.join('\n'), allowedMentions: { parse: ['users'], roles: STAFF_ROLE_ID ? [STAFF_ROLE_ID] : [] } });
  console.log(`[${channel.guild.name}] Жалоба отправлена в «${log.name}» — актуальных жалоб на игрока: ${count}`);
}

function scheduleComplaintTriage(channel, meta, delay = 4000) {
  if (aiTimers.has(channel.id)) clearTimeout(aiTimers.get(channel.id));
  aiTimers.set(
    channel.id,
    setTimeout(() => {
      aiTimers.delete(channel.id);
      runComplaintTriage(channel, meta).catch((err) => console.error(`[AI:жалобы] Сбой триажа: ${err.message}`));
    }, delay)
  );
}

async function runComplaintTriage(channel, metaArg) {
  if (aiBusy.has(channel.id)) {
    scheduleComplaintTriage(channel, metaArg);
    return;
  }
  aiBusy.add(channel.id);
  let meta = metaArg;
  try {
    if (humanTakeover.has(channel.id)) return;
    const fresh = await getAppeal(channel);
    if (fresh && fresh.kind === 'complaint') meta = fresh;
    meta = await tryAutoResolveComplaint(channel, meta);
    const history = await buildHistory(channel, meta.userId);
    const candidates = complaintCandidatesFor(meta, history);
    const verdict = await callLLM(buildComplaintSystemPrompt(meta, candidates), history, ['reply', 'submit', 'close']);
    if (humanTakeover.has(channel.id)) {
      console.log(`[AI:жалобы] ${channel.name}: вердикт отброшен — ИИ отключён администрацией.`);
      return;
    }
    console.log(`[AI:жалобы] ${channel.name}: ${verdict.action} — ${verdict.reason}`);
    await applyComplaintVerdict(channel, meta, verdict);
  } catch (err) {
    console.error(`[AI:жалобы] Ошибка триажа (${channel.name}): ${err.message}`);
    humanTakeover.add(channel.id);
    await postComplaintToLog(channel, meta, {
      summary_en: 'Сбой ИИ-триажа. Жалоба передана на ручную проверку.',
      complaint_ru: null,
    }).catch(() => {});
    await channel
      .send('Жалоба передана администрации — здесь с вами свяжутся. Прикрепите доказательства, если ещё не сделали этого.')
      .catch(() => {});
  } finally {
    aiBusy.delete(channel.id);
  }
}

async function applyComplaintVerdict(channel, metaArg, verdict) {
  let meta = metaArg;
  if (verdict.resolved) {
    meta = await applyResolvedTarget(channel, meta, verdict.resolved);
  }
  if (verdict.action === 'close') {
    if (idleCloseTimers.has(channel.id)) {
      clearTimeout(idleCloseTimers.get(channel.id));
      idleCloseTimers.delete(channel.id);
    }
    await channel.send(
      `${verdict.reply || 'Жалоба закрыта.'}\n\n-# Если это ошибка — напишите сообщение в ближайшие 20 секунд, и автозакрытие отменится.`
    );
    await channel.send({ components: [ticketClosedPanel(20)], flags: MessageFlags.IsComponentsV2 });
    scheduleChannelClose(channel, 20_000);
  } else if (verdict.action === 'submit') {
    humanTakeover.add(channel.id);
    if (idleCloseTimers.has(channel.id)) {
      clearTimeout(idleCloseTimers.get(channel.id));
      idleCloseTimers.delete(channel.id);
    }
    await postComplaintToLog(channel, meta, verdict);
    await channel.send(verdict.reply || 'Жалоба проверена и передана администрации — с вами свяжутся в этом канале.');
  } else {
    await channel.send(verdict.reply);
    scheduleIdleClose(channel);
  }
}

async function handleSetupComplaintsLog(i) {
  complaintLogChannels.set(i.guildId, i.channelId);
  saveState();
  const envNote = COMPLAINTS_LOG_CHANNEL_ID
    ? ''
    : '\n-# Надёжнее также задать переменную COMPLAINTS_LOG_CHANNEL_ID на Railway — после редеплоя канал мог сброситься.';
  await i.reply({
    content: `✅ Этот канал назначен каналом приёма жалоб: сюда будут поступать жалобы, число актуальных жалоб и ссылка на канал обращения.${envNote}`,
    flags: MessageFlags.Ephemeral,
  });
}

async function handleComplaintOpen(i) {
  const modal = new ModalBuilder().setCustomId('complaint_modal').setTitle('Жалоба на игрока');
  modal.addLabelComponents(
    new LabelBuilder()
      .setLabel('Ник нарушителя')
      .setTextInputComponent(new TextInputBuilder()
        .setCustomId('target_nick').setStyle(TextInputStyle.Short)
        .setRequired(true).setMaxLength(100).setPlaceholder('Например: RustPlayer228')),
    new LabelBuilder()
      .setLabel('SteamID64 или ссылка (необязательно)')
      .setTextInputComponent(new TextInputBuilder()
        .setCustomId('target_steam').setStyle(TextInputStyle.Short)
        .setRequired(false).setMaxLength(100).setPlaceholder('Вставьте ссылку на профиль нарушителя или SteamID64')),
    new LabelBuilder()
      .setLabel('Что случилось?')
      .setTextInputComponent(new TextInputBuilder()
        .setCustomId('description').setStyle(TextInputStyle.Paragraph)
        .setRequired(true).setMaxLength(1000).setPlaceholder('Например: вчера около 19:00 у АЗС игрок оскорблял меня в голосовом чате')),
  );
  await i.showModal(modal);
}

async function handleComplaintModalSubmit(i) {
  const nick = (i.fields.getTextInputValue('target_nick') || '').trim().replace(/\|/g, '/').replace(/[\r\n]+/g, ' ').slice(0, 100);
  const steamRaw = (i.fields.getTextInputValue('target_steam') || '').trim().slice(0, 100);
  const description = (i.fields.getTextInputValue('description') || '').trim().slice(0, 1000);
  const parsedSteam = steamRaw ? parseSteamInput(steamRaw) : null;
  let validationError;
  if (!hasMeaningfulText(nick)) validationError = 'Укажите ник игрока. Например: FrostHunter.';
  else if (!hasMeaningfulText(description, 10)) validationError = 'Опишите словами, что произошло, где и когда.';
  else if (steamRaw && !parsedSteam) validationError = 'Укажите SteamID64 или ссылку на профиль Steam. Если профиль неизвестен, оставьте поле пустым.';
  if (validationError) {
    await i.reply({ content: validationError, flags: MessageFlags.Ephemeral });
    return;
  }

  await i.deferReply({ flags: MessageFlags.Ephemeral });

  const steamResult = parsedSteam ? await checkSteamAccount(parsedSteam, STEAM_API_KEY, fetch, { full: false }) : null;
  const issue = steamResult && steamCheckError(steamResult);
  if (issue) {
    await i.editReply({ content: issue });
    return;
  }
  const steamId = steamResult?.id || '';
  const key = steamId || nick.toLowerCase();
  const knownPlayer = steamId && gameConnected() ? gameState.players.get(steamId) : null;
  const displayNick = sanitizeGameName(knownPlayer?.name) || nick;
  const display = steamId ? `${displayNick} · ${steamId}` : nick;
  let meta = { kind: 'complaint', userId: i.user.id, key, display };
  const steamNote = steamResult && (steamResult.status === 'found'
    ? 'Steam подтвердил, что указанный профиль существует.'
    : 'Steam-профиль требует ручной проверки.');
  const details = [`**Цель жалобы:** ${display}`, `**От кого:** <@${i.user.id}>`, `**Описание:** ${description}`, steamNote]
    .filter(Boolean).join('\n');
  const { existing, thread: channel, error } = await openAppealThread(
    i, meta, i.user.username.slice(0, 20), complaintWelcomePanel(`<@${i.user.id}>`, display, appealCloseId(meta)), details, SUPPORT_ROLE_IDS,
  );
  if (error || existing) {
    await i.editReply({ content: error || `У вас уже есть открытая жалоба: ${existing}` });
    return;
  }

  meta = await tryAutoResolveComplaint(channel, meta).catch(() => meta);
  if (!AI_ENABLED) {
    humanTakeover.add(channel.id);
    await postComplaintToLog(channel, meta, {
      summary_en: 'ИИ-триаж выключен. Жалоба передана на ручную проверку.',
      complaint_ru: null,
    }).catch(() => {});
  } else {
    scheduleComplaintTriage(channel, meta, 20_000);
  }
  console.log(`[${i.guild.name}] Жалоба создана: ${channel.name} (${i.user.tag})`);
  await i.editReply({
    content: `Жалоба создана: ${channel} — прикрепите доказательства (видео или скриншоты) в эту ветку, если они есть.`,
  });
}

async function handleGameReports(i) {
  await i.deferReply({ flags: MessageFlags.Ephemeral });
  if (!gameConnected()) {
    await i.editReply({
      content: gameUnavailableMessage(),
    });
    return;
  }

  const query = i.options.getString('query');
  const matches = findGamePlayers(query, 5);
  if (!matches.length) {
    await i.editReply({
      content: `Игрок «${query}» не найден в базе игрового сервера. Попробуйте точный ник или полный Steam ID.`,
    });
    return;
  }

  const now = Math.floor(Date.now() / 1000);
  const lines = ['# 📊 Репорты в игре'];
  for (const p of matches) {
    const reports = gameReportsFor(p.id);
    const verifiedUntil = gameState.verified.get(p.id) || 0;
    const onCheck = gameState.activeChecks.find((c) => c.targetId === p.id);
    const status = [
      p.online ? '🟢 В сети' : '⚪ Не в сети',
      verifiedUntil > now ? `✓ Проверен (до <t:${verifiedUntil}:R>)` : null,
      onCheck ? `🔍 На проверке у ${onCheck.moderatorName}` : null,
    ]
      .filter(Boolean)
      .join(' · ');
    lines.push(`### ${p.name} · ${p.id}`, `- ${status}`, `- Актуальных репортов: **${reports.length}**`);
    const latest = [...reports].sort((a, b) => b.unixTime - a.unixTime).slice(0, 5);
    for (const r of latest) {
      lines.push(`- ${r.reason} — от ${r.reporterName} · <t:${r.unixTime}:R>`);
    }
  }
  lines.push('', `-# Данные игры обновлены <t:${Math.floor(gameState.updatedAt / 1000)}:R>`);
  await i.editReply({ content: lines.join('\n') });
}

async function handleGamePlayers(i) {
  await i.deferReply({ flags: MessageFlags.Ephemeral });
  if (!gameConnected()) {
    await i.editReply({
      content: gameUnavailableMessage(),
    });
    return;
  }

  const query = i.options.getString('query');
  const matches = findGamePlayers(query, 10);
  if (!matches.length) {
    await i.editReply({ content: `По запросу «${query}» игроков не найдено.` });
    return;
  }

  const sorted = matches.sort((a, b) => Number(b.online) - Number(a.online) || (a.name || '').localeCompare(b.name || ''));
  const lines = [
    `# 🎮 Игроки сервера (найдено: ${matches.length})`,
    ...sorted.map(
      (p) =>
        `- **${p.name}** — \`${p.id}\` · ${p.online ? '🟢' : '⚪'} · был в игре <t:${p.lastSeen}:R> · репортов: ${gameReportsFor(p.id).length}`
    ),
    '',
    `-# Данные игры обновлены <t:${Math.floor(gameState.updatedAt / 1000)}:R> · Подробно: /game-reports`,
  ];
  await i.editReply({ content: lines.join('\n') });
}

client.on(Events.InteractionCreate, async (i) => {
  try {
    if (i.isChatInputCommand() && i.commandName === 'server') {
      await handleServerStatus(i);
    } else if (i.isChatInputCommand() && ['setup-support', 'setup-tickets', 'setup-complaints'].includes(i.commandName)) {
      await handleSetupSupport(i);
    } else if (i.isChatInputCommand() && i.commandName === 'ai-off') {
      await handleAIOff(i);
    } else if (i.isChatInputCommand() && i.commandName === 'setup-complaints-log') {
      await handleSetupComplaintsLog(i);
    } else if (i.isChatInputCommand() && i.commandName === 'game-reports') {
      await handleGameReports(i);
    } else if (i.isChatInputCommand() && i.commandName === 'game-players') {
      await handleGamePlayers(i);
    } else if (i.isButton() && i.customId === 'complaint_open') {
      await handleComplaintOpen(i);
    } else if (i.isModalSubmit() && i.customId === 'complaint_modal') {
      await handleComplaintModalSubmit(i);
    } else if (i.isModalSubmit() && i.customId.startsWith(TICKET_FORM_PREFIX)) {
      await handleTicketFormSubmit(i);
    } else if (i.isStringSelectMenu() && i.customId === 'support_faq') {
      await handleSupportFaq(i);
    } else if (i.isStringSelectMenu() && i.customId === 'ticket_create') {
      await handleTicketOpen(i, i.values[0]);
    } else if (i.isButton() && i.customId.startsWith('support_ticket:')) {
      await handleTicketOpen(i, i.customId.slice('support_ticket:'.length));
    } else if (i.isButton() && (i.customId === 'ticket_close' || i.customId.startsWith('ticket_close:'))) {
      await handleTicketClose(i);
    } else if (i.isButton() && i.customId === 'ticket_close_confirm') {
      await handleTicketCloseConfirm(i);
    } else if (i.isButton() && i.customId === 'ticket_close_cancel') {
      await i.update({ content: 'Закрытие отменено.', components: [] });
    }
  } catch (err) {
    console.error(`Ошибка взаимодействия (${i.commandName || i.customId}, код ${err.code ?? '—'}):`, err.message);
    const fallback = { content: 'Произошла ошибка. Попробуйте ещё раз или сообщите администрации.' };
    if (i.deferred || i.replied) {
      await i.editReply(fallback).catch(() => {});
    } else {
      await i.reply({ ...fallback, flags: MessageFlags.Ephemeral }).catch(() => {});
    }
  }
});

client.on(Events.MessageCreate, async (msg) => {
  if (!msg.inGuild() || msg.author.bot) return;
  const meta = await getAppeal(msg.channel).catch((err) => {
    console.warn(`[Поддержка] Не удалось прочитать данные ветки ${msg.channelId}: ${err.message}`);
    return null;
  });
  if (!meta || msg.author.id !== meta.userId) return;

  if (closeTimers.has(msg.channelId)) {
    clearTimeout(closeTimers.get(msg.channelId));
    closeTimers.delete(msg.channelId);
    await msg.reply({ content: '⏳ Автозакрытие отменено — тикет снова открыт.' }).catch(() => {});
  }
  if (idleCloseTimers.has(msg.channelId)) {
    clearTimeout(idleCloseTimers.get(msg.channelId));
    idleCloseTimers.delete(msg.channelId);
  }

  if (meta.submittedForm) return;

  if (!AI_ENABLED) {
    if (acknowledgedTickets.has(msg.channelId)) return;
    acknowledgedTickets.add(msg.channelId);
    await msg.reply({ content: '✅ Сообщение получено — администрация ответит здесь в ближайшее время.' }).catch(() => {});
    return;
  }

  if (humanTakeover.has(msg.channelId)) return;
  if (meta.kind === 'complaint') {
    scheduleComplaintTriage(msg.channel, meta);
  } else {
    scheduleAITriage(msg.channel, meta);
  }
});

function clearAppeal(channel) {
  forgetAppealThread(channel.id);
  for (const map of [closeTimers, aiTimers, idleCloseTimers]) {
    if (map.has(channel.id)) {
      clearTimeout(map.get(channel.id));
      map.delete(channel.id);
    }
  }
  aiBusy.delete(channel.id);
  humanTakeover.delete(channel.id);
  acknowledgedTickets.delete(channel.id);
}

client.on(Events.ChannelDelete, clearAppeal);
client.on(Events.ThreadDelete, clearAppeal);

startApiServer();

client.login(TOKEN);

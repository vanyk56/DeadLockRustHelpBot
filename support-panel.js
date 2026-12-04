import {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, ContainerBuilder, MediaGalleryBuilder,
  MediaGalleryItemBuilder, MessageFlags, SectionBuilder, SeparatorBuilder, SeparatorSpacingSize,
  StringSelectMenuBuilder, TextDisplayBuilder,
} from 'discord.js';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const artworkDirectory = new URL('./assets/support/', import.meta.url);
const bannerName = 'banner.gif';
const bannerPath = fileURLToPath(new URL(bannerName, artworkDirectory));
const icons = {
  report: '🛡️',
  unban: '🔓',
  staff: '👥',
  question: '❔',
  other: '✉️',
};
const emojiPrefix = 'dlr_help_';

const groups = [
  { title: 'Жалобы', rows: [
    ['Жалоба на игрока', 'Подать', 'complaint_open', 'report'],
  ] },
  { title: 'Заявки и обжалования', rows: [
    ['Обжаловать блокировку', 'Открыть', 'support_ticket:unban', 'unban'],
    ['Заявка в команду проекта', 'Подать', 'support_ticket:staff', 'staff'],
  ] },
  { title: 'Вопросы', rows: [
    ['Вопрос по серверу', 'Спросить', 'support_ticket:question', 'question'],
    ['Другое обращение', 'Открыть', 'support_ticket:other', 'other'],
  ] },
];

export const supportFaq = {
  report: {
    label: 'Как подать жалобу?',
    answer: 'Нажми «Подать» рядом с жалобой на игрока. Укажи его ник и опиши, что случилось. Steam ID, скриншоты и видео можно приложить, если они есть.',
  },
  unban: {
    label: 'Как обжаловать бан?',
    answer: 'Нажми «Открыть» рядом с обжалованием блокировки и заполни форму. После отправки откроется приватная ветка, в которой можно приложить материалы и получить ответ.',
  },
  connect: {
    label: 'Как подключиться к серверу?',
  },
};

let loadingEmojis;
let supportEmojis = {};

async function loadEmojis(manager) {
  try {
    const existing = await manager.fetch();
    for (const key of Object.keys(icons)) {
      if (supportEmojis[key]) continue;
      const name = emojiPrefix + key;
      try {
        const emoji = existing.find((item) => item.name === name)
          ?? await manager.create({ name, attachment: await readFile(new URL(name + '.png', artworkDirectory)) });
        supportEmojis[key] = { id: emoji.id, name: emoji.name };
      } catch (error) {
        console.warn(`[Поддержка] Не удалось загрузить эмодзи ${name}: ${error.message}`);
      }
    }
  } catch (error) {
    console.warn(`[Поддержка] Не удалось получить эмодзи приложения: ${error.message}`);
  }
  return supportEmojis;
}

export function getSupportEmojis(manager) {
  loadingEmojis ??= loadEmojis(manager).finally(() => { loadingEmojis = undefined; });
  return loadingEmojis;
}

export function buildSupportPanel({ color, serverName, status, emojis }) {
  const panel = new ContainerBuilder()
    .setAccentColor(color)
    .addMediaGalleryComponents(new MediaGalleryBuilder().addItems(
      new MediaGalleryItemBuilder().setURL(`attachment://${bannerName}`).setDescription(`Баннер ${serverName}`),
    ))
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(
      `# Поддержка ${serverName}\nВыбери тему, чтобы открыть приватное обращение.\n-# ${status}`,
    ));

  for (const group of groups) {
    panel
      .addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small))
      .addTextDisplayComponents(new TextDisplayBuilder().setContent(`### ${group.title}`));
    for (const [title, label, customId, icon] of group.rows) {
      panel.addSectionComponents(new SectionBuilder()
        .addTextDisplayComponents(new TextDisplayBuilder().setContent(`**${title}**`))
        .setButtonAccessory(new ButtonBuilder()
          .setCustomId(customId)
          .setLabel(label)
          .setStyle(ButtonStyle.Secondary)
          .setEmoji(emojis[icon] ?? icons[icon])));
    }
  }

  return panel
    .addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small))
    .addActionRowComponents(new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId('support_faq')
        .setPlaceholder('Частые вопросы')
        .addOptions(Object.entries(supportFaq).map(([value, { label }]) => ({ label, value }))),
    ));
}

function hasControl(components, customId) {
  return components.some((component) =>
    component.customId === customId ||
    component.accessory?.customId === customId ||
    hasControl(component.components ?? [], customId));
}

const publishing = new Set();

export async function publishSupportPanel(channel, bot, options) {
  if (publishing.has(channel.id)) return { busy: true };
  publishing.add(channel.id);
  try {
    const emojis = await getSupportEmojis(bot.application.emojis);
    const matches = [];
    let before;
    do {
      const { items, hasMore } = await channel.messages.fetchPins({ before });
      for (const { message } of items) {
        if (message.author.id !== bot.user.id) continue;
        if (['support_faq', 'ticket_create', 'complaint_open'].some((id) => hasControl(message.components, id))) {
          matches.push(message);
        }
      }
      before = hasMore ? items.at(-1)?.pinnedAt : undefined;
    } while (before);

    const existing = matches.find((message) => hasControl(message.components, 'support_faq')) ?? matches[0];
    const payload = {
      components: [buildSupportPanel({ ...options, emojis })],
      files: [{ attachment: bannerPath, name: bannerName }],
      flags: MessageFlags.IsComponentsV2,
    };
    const message = existing
      ? await existing.edit({ ...payload, attachments: [] })
      : await channel.send(payload);
    const pinned = Boolean(existing) || await message.pin().then(() => true, () => false);
    await Promise.all(matches.filter((previous) => previous.id !== message.id)
      .map((previous) => previous.unpin().catch(() => {})));
    return { pinned, updated: Boolean(existing), customEmojis: Object.keys(emojis).length };
  } finally {
    publishing.delete(channel.id);
  }
}

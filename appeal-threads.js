import { ChannelType, MessageFlags, PermissionFlagsBits } from 'discord.js';

const threadMetadata = new Map();
const pending = new Set();

export function appealCloseId(meta) {
  const type = meta.kind === 'ticket' ? meta.value : 'complaint';
  const steamId = meta.kind === 'complaint' && /^\d{15,18}$/.test(meta.key) ? meta.key : '';
  return `ticket_close:${meta.userId}:${type}:${steamId}${meta.submittedForm ? ':form' : ''}`;
}

function readWelcome(message, botId) {
  if (message.author.id !== botId) return null;
  const components = message.components.flatMap((component) => component.components ?? []);
  const close = components.flatMap((component) => component.components ?? [])
    .find((button) => button.customId?.startsWith('ticket_close:'));
  const match = close?.customId.match(/^ticket_close:(\d{17,20}):(question|unban|staff|other|complaint):(\d{15,18})?(?::(form))?$/);
  if (!match) return null;
  const [, userId, type, steamId, form] = match;
  if (type !== 'complaint') return { kind: 'ticket', userId, value: type, submittedForm: Boolean(form) };
  const display = components.flatMap((component) => component.content?.split('\n') ?? [])
    .find((line) => line.startsWith('> Игрок: '))?.slice('> Игрок: '.length);
  if (!display) return null;
  return { kind: 'complaint', userId, key: steamId || display.toLowerCase(), display };
}

export function forgetAppealThread(threadId) {
  threadMetadata.delete(threadId);
}

async function fetchWelcome(thread) {
  let before;
  do {
    const { items, hasMore } = await thread.messages.fetchPins({ before });
    for (const { message } of items) {
      const meta = readWelcome(message, thread.client.user.id);
      if (meta) return { message, meta };
    }
    before = hasMore ? items.at(-1)?.pinnedAt : undefined;
  } while (before);
  return null;
}

export async function getThreadAppeal(thread) {
  if (thread?.type !== ChannelType.PrivateThread || thread.ownerId !== thread.client.user.id) return null;
  const saved = threadMetadata.get(thread.id) ?? await fetchWelcome(thread);
  if (!saved) return null;
  threadMetadata.set(thread.id, saved);
  return saved.meta;
}

export async function updateThreadAppeal(thread, meta, panel) {
  const saved = threadMetadata.get(thread.id) ?? await fetchWelcome(thread);
  if (!saved) throw new Error('В ветке отсутствует закреплённое сообщение обращения.');
  const message = await saved.message.edit({ components: [panel], allowedMentions: { parse: [] } });
  threadMetadata.set(thread.id, { message, meta });
}

function threadSetupIssue(channel, guild, member) {
  if (channel?.type !== ChannelType.GuildText) return 'Панель должна находиться в обычном текстовом канале.';
  const botPermissions = channel.permissionsFor(guild.members.me);
  if (!botPermissions?.has([
    PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory,
    PermissionFlagsBits.CreatePrivateThreads, PermissionFlagsBits.SendMessagesInThreads,
    PermissionFlagsBits.ManageThreads, PermissionFlagsBits.PinMessages,
  ])) {
    return 'Боту нужны права «Создавать приватные ветки», «Отправлять сообщения в ветках», «Управлять ветками», «Читать историю сообщений» и «Закреплять сообщения» в канале поддержки.';
  }
  if (member && !channel.permissionsFor(member)?.has(PermissionFlagsBits.SendMessagesInThreads)) {
    return 'У вашей роли нет права «Отправлять сообщения в ветках» в канале поддержки. Обратитесь к администратору.';
  }
  return null;
}

export function supportChannelIssue(channel, guild) {
  return threadSetupIssue(channel, guild);
}

export async function syncSupportRoleAccess(interaction, roleIds) {
  const { channel, guild, memberPermissions } = interaction;
  const roles = await guild.roles.fetch();
  const rights = {
    ViewChannel: true,
    ReadMessageHistory: true,
    SendMessagesInThreads: true,
    ManageThreads: true,
  };
  const flags = Object.keys(rights).map((right) => PermissionFlagsBits[right]);
  const canEdit = memberPermissions?.has(PermissionFlagsBits.ManageRoles) &&
    channel.permissionsFor(guild.members.me)?.has(PermissionFlagsBits.ManageRoles);
  const missing = [];
  const failed = [];
  let ready = 0;
  for (const id of roleIds) {
    const role = roles.get(id);
    if (!role || id === guild.id) {
      missing.push(id);
      continue;
    }
    if (!channel.permissionsFor(role)?.has(flags)) {
      if (!canEdit) {
        failed.push(id);
        continue;
      }
      try {
        await channel.permissionOverwrites.edit(role, rights, { reason: 'Доступ поддержки к приватным тикетам' });
      } catch (err) {
        console.warn(`[Поддержка] Не удалось настроить роль ${id}: ${err.message}`);
        failed.push(id);
        continue;
      }
    }
    ready++;
  }
  return [
    `Роли с доступом к приватным обращениям в этом канале: ${ready} из ${roleIds.length}.`,
    missing.length ? `ID отсутствуют или недоступны на этом сервере: ${missing.join(', ')}.` : '',
    failed.length && !canEdit ? 'Для настройки доступа боту и администратору команды нужно право «Управлять ролями» в этом канале.' : '',
    failed.length ? `Не удалось настроить роли: ${failed.join(', ')}.` : '',
  ].filter(Boolean).join('\n');
}

async function fetchActiveAppealThreads(guild) {
  const { threads } = await guild.channels.fetchActiveThreads(false);
  return [...threads.values()].filter((thread) =>
    thread.type === ChannelType.PrivateThread && thread.ownerId === guild.client.user.id &&
    /^(?:тикет|жалоба)-/.test(thread.name));
}

export function hasSupportRole(member, roleIds) {
  return Boolean(member?.user && !member.user.bot) && roleIds.some((id) => id !== member.guild.id && member.roles.cache.has(id));
}

async function fetchSupportMembers(guild, roleIds) {
  const members = await guild.members.fetch({ time: 10_000 });
  return [...members.values()].filter((member) => hasSupportRole(member, roleIds));
}

async function addReviewers(thread, parent, members, roleIds, alreadyJoined) {
  let added = 0;
  let failed = 0;
  for (const candidate of members) {
    const member = thread.guild.members.cache.get(candidate.id);
    if (!member || alreadyJoined.has(member.id) || !hasSupportRole(member, roleIds) ||
      !parent.permissionsFor(member)?.has(PermissionFlagsBits.ViewChannel)) continue;
    try {
      await thread.members.add(member.id);
      if (hasSupportRole(thread.guild.members.cache.get(member.id), roleIds)) {
        added++;
      } else {
        await thread.members.remove(member.id);
      }
    } catch (error) {
      failed++;
      console.warn(`[Поддержка] Не удалось добавить сотрудника в ветку ${thread.id}: ${error.message}`);
    }
  }
  return { added, failed };
}

export async function syncActiveAppealMembers(channel, roleIds) {
  const threads = (await fetchActiveAppealThreads(channel.guild)).filter((thread) => thread.parentId === channel.id);
  if (!threads.length) return 'Открытых веток для обновления состава нет.';
  const members = await fetchSupportMembers(channel.guild, roleIds);
  let added = 0;
  let failed = 0;
  for (const thread of threads) {
    if (!await getThreadAppeal(thread)) continue;
    try {
      const current = await thread.members.fetch({ cache: false });
      const result = await addReviewers(thread, channel, members, roleIds, current);
      added += result.added;
      failed += result.failed;
    } catch (error) {
      failed++;
      console.warn(`[Поддержка] Не удалось обновить состав ветки ${thread.id}: ${error.message}`);
    }
  }
  return `Добавлений сотрудников в открытые ветки: ${added}.${failed ? ` Ошибок: ${failed}.` : ''}`;
}

export async function removeFormerReviewer(member) {
  const threads = await fetchActiveAppealThreads(member.guild);
  for (const thread of threads) {
    const meta = await getThreadAppeal(thread);
    if (!meta || meta.userId === member.id) continue;
    await thread.members.remove(member.id).catch((error) => {
      if (Number(error.code) !== 10007) {
        console.warn(`[Поддержка] Не удалось убрать сотрудника из ветки ${thread.id}: ${error.message}`);
      }
    });
  }
}

export async function countThreadComplaints(guild, key) {
  const threads = (await fetchActiveAppealThreads(guild)).filter((thread) => thread.name.startsWith('жалоба-'));
  let count = 0;
  for (const thread of threads) {
    const meta = await getThreadAppeal(thread);
    if (meta?.kind === 'complaint' && meta.key === key) count++;
  }
  return count;
}

export async function openAppealThread(interaction, meta, title, panel, details, roleIds) {
  const { channel, guild, user } = interaction;
  const prefix = meta.kind === 'ticket' ? 'тикет-' : 'жалоба-';
  const marker = `-${user.id}`;
  const key = `${guild.id}:${meta.kind}:${user.id}`;
  if (pending.has(key)) return { error: 'Обращение уже открывается. Подождите несколько секунд.' };
  const issue = threadSetupIssue(channel, guild, interaction.member);
  if (issue) return { error: issue };
  pending.add(key);

  let thread;
  try {
    const active = await fetchActiveAppealThreads(guild);
    const existing = active.find((candidate) =>
      candidate.name.startsWith(prefix) && candidate.name.endsWith(marker));
    if (existing) return { existing };
    thread = await channel.threads.create({
      name: `${prefix}${title.slice(0, 100 - prefix.length - marker.length)}${marker}`,
      type: ChannelType.PrivateThread,
      autoArchiveDuration: 10080,
      invitable: false,
      reason: 'Приватное обращение через панель поддержки',
    });
    const message = await thread.send({
      components: [panel],
      flags: MessageFlags.IsComponentsV2,
      allowedMentions: { parse: [] },
    });
    await message.pin();
    if (details) {
      const payload = typeof details === 'string'
        ? { content: details }
        : { components: [details], flags: MessageFlags.IsComponentsV2 };
      await thread.send({ ...payload, allowedMentions: { parse: [] } });
    }
    await thread.members.add(user.id);
    threadMetadata.set(thread.id, { message, meta });
    fetchSupportMembers(guild, roleIds)
      .then((members) => addReviewers(thread, channel, members, roleIds, new Set([user.id])))
      .catch((error) => console.warn(`[Поддержка] Не удалось пригласить сотрудников: ${error.message}`));
    return { thread };
  } catch (error) {
    if (thread) await thread.delete('Не удалось открыть обращение').catch(() => {});
    console.error(`[Поддержка] Не удалось открыть ветку (${error.code ?? 'без кода'}): ${error.message}`);
    const isPermissionError = [50001, 50013].includes(Number(error.code));
    return { error: isPermissionError
      ? 'Discord отказал в доступе. Проверьте права бота на приватные ветки и права игрока на сообщения в ветках.'
      : 'Не удалось создать приватную ветку. Попробуйте ещё раз или сообщите администрации.' };
  } finally {
    pending.delete(key);
  }
}

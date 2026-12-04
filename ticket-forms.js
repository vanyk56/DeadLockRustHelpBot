import { escapeMarkdown, LabelBuilder, ModalBuilder, TextInputBuilder, TextInputStyle } from 'discord.js';

export const TICKET_FORM_PREFIX = 'support_ticket_form:';

const steamId = {
  id: 'steam_id',
  label: 'Ваш Steam ID (SteamID64)',
  maxLength: 17,
  pattern: /^\d{17}$/,
  error: 'Введите SteamID64 из 17 цифр.',
  placeholder: 'Например, 76561198000000000',
};

const forms = new Map([
  ['staff', {
    title: 'Заявка в команду проекта',
    fields: [
      { id: 'nickname', label: 'Ник в Rust', maxLength: 32, prefill: true },
      {
        id: 'rust_hours', label: 'Часы в Rust', maxLength: 6, pattern: /^\d+$/,
        error: 'Укажите часы в Rust целым числом, например 1250.', placeholder: 'Например, 1250',
      },
      steamId,
      { id: 'position', label: 'На какую должность подаёте заявку?', maxLength: 64, placeholder: 'Например, модератор или мапер' },
      {
        id: 'experience', label: 'Опыт и мотивация', maxLength: 740, multiline: true,
        placeholder: 'Расскажите о своём опыте, почему хотите в команду и сколько времени готовы уделять.',
      },
    ],
  }],
  ['unban', {
    title: 'Обжалование блокировки',
    fields: [
      steamId,
      { id: 'ban_reason', label: 'Причина блокировки', maxLength: 160, placeholder: 'Укажите причину. Если она неизвестна, так и напишите.' },
      { id: 'ban_date', label: 'Когда выдали бан?', maxLength: 64, placeholder: 'Точная или примерная дата' },
      { id: 'explanation', label: 'Почему обжалуете блокировку?', maxLength: 650, multiline: true },
    ],
  }],
]);

export function buildTicketForm(topic, username) {
  const form = forms.get(topic);
  if (!form) return null;
  const labels = form.fields.map((field) => {
    const input = new TextInputBuilder()
      .setCustomId(field.id)
      .setStyle(field.multiline ? TextInputStyle.Paragraph : TextInputStyle.Short)
      .setMaxLength(field.maxLength)
      .setRequired(true);
    if (field.placeholder) input.setPlaceholder(field.placeholder);
    if (field.prefill) input.setValue(username.slice(0, field.maxLength));
    return new LabelBuilder().setLabel(field.label).setTextInputComponent(input);
  });
  return new ModalBuilder()
    .setCustomId(TICKET_FORM_PREFIX + topic)
    .setTitle(form.title)
    .addLabelComponents(...labels);
}

export function readTicketForm(topic, fields) {
  const form = forms.get(topic);
  if (!form) return { error: 'Эта форма недоступна.' };
  const rows = [];
  for (const field of form.fields) {
    const answer = fields.getTextInputValue(field.id).trim();
    if (!answer || answer.length > field.maxLength) {
      return { error: `Проверьте поле «${field.label}» и откройте форму ещё раз.` };
    }
    if (field.pattern && !field.pattern.test(answer)) return { error: field.error };
    rows.push(`**${field.label}**\n${escapeMarkdown(answer)}`);
  }
  return { details: [`### ${form.title}`, ...rows].join('\n\n') };
}

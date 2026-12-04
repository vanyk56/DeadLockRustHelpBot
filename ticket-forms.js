import {
  ContainerBuilder, escapeMarkdown, LabelBuilder, ModalBuilder, SeparatorBuilder, SeparatorSpacingSize,
  TextDisplayBuilder, TextInputBuilder, TextInputStyle,
} from 'discord.js';
import { parseSteamInput } from './steam-check.js';

export const TICKET_FORM_PREFIX = 'support_ticket_form:';

const steamId = {
  id: 'steam_id',
  label: 'SteamID64 или ссылка на профиль',
  maxLength: 100,
  placeholder: 'Скопируйте ссылку с профиля Steam или 17 цифр SteamID64',
  validate: (value) => parseSteamInput(value) ? null : 'Укажите действительный SteamID64 или ссылку steamcommunity.com/profiles/… или /id/…',
};

const filler = /^(?:[-_.,?!*\s]+|(?:test|тест|asdf|qwerty|123|хз|ок|н\/д)[\s.!?]*)$/iu;

export function hasMeaningfulText(value, minLetters = 1) {
  if (filler.test(value)) return false;
  const letters = value.toLowerCase().match(/\p{L}/gu) ?? [];
  return letters.length >= minLetters && new Set(letters).size >= Math.min(3, minLetters);
}

const forms = new Map([
  ['staff', {
    title: 'Заявка в команду проекта',
    fields: [
      { id: 'nickname', label: 'Ник в Rust', maxLength: 32, prefill: true, minLetters: 1, placeholder: 'Например, FrostHunter' },
      {
        id: 'rust_hours', label: 'Часы в Rust', maxLength: 6, pattern: /^(?:0|[1-9]\d{0,5})$/,
        error: 'Укажите часы в Rust целым числом без ведущих нулей, например 1250.', placeholder: 'Например, 1250',
        validate: (value) => Number(value) <= 200_000 ? null : 'Проверьте количество часов и введите его как в Steam.',
      },
      steamId,
      { id: 'position', label: 'На какую должность подаёте заявку?', maxLength: 64, minLetters: 3, placeholder: 'Например, модератор или мапер' },
      {
        id: 'experience', label: 'Опыт и мотивация', maxLength: 640, minLetters: 12, multiline: true,
        placeholder: 'Расскажите о своём опыте, почему хотите в команду и сколько времени готовы уделять.',
      },
    ],
  }],
  ['unban', {
    title: 'Обжалование блокировки',
    fields: [
      steamId,
      { id: 'ban_reason', label: 'Причина блокировки', maxLength: 140, minLetters: 3, placeholder: 'Укажите причину. Если она неизвестна, так и напишите.' },
      { id: 'ban_date', label: 'Когда выдали бан?', maxLength: 64, pattern: /\d[./-]\d|сегодня|вчера|недел|месяц|дн(?:я|ей)|январ|феврал|март|апрел|ма[йя]|июн|июл|август|сентябр|октябр|ноябр|декабр|не (?:помню|знаю)/iu, error: 'Укажите дату, например 04.12.2026 или «вчера вечером».', placeholder: 'Например, 04.12.2026 или «вчера вечером»' },
      { id: 'explanation', label: 'Почему обжалуете блокировку?', maxLength: 540, minLetters: 10, multiline: true, placeholder: 'Например, во время проверки у меня пропала связь. Могу приложить запись.' },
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
    if (field.prefill && hasMeaningfulText(username)) input.setValue(username.slice(0, field.maxLength));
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
  const answers = {};
  for (const field of form.fields) {
    const answer = fields.getTextInputValue(field.id).trim();
    if (!answer || answer.length > field.maxLength) {
      return { error: `Проверьте поле «${field.label}» и откройте форму ещё раз.` };
    }
    if (field.pattern && !field.pattern.test(answer)) return { error: field.error };
    if (field.minLetters && !hasMeaningfulText(answer, field.minLetters)) {
      return { error: `Заполните поле «${field.label}» словами и добавьте конкретики.` };
    }
    const error = field.validate?.(answer);
    if (error) return { error };
    answers[field.id] = answer;
    rows.push({ label: field.label, answer: escapeMarkdown(answer), multiline: Boolean(field.multiline) });
  }
  return { title: form.title, rows, steam: parseSteamInput(answers.steam_id), reportedHours: answers.rust_hours };
}

export function buildTicketSubmission({ title, rows }, steam, color) {
  const text = (content) => new TextDisplayBuilder().setContent(content);
  const separator = () => new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small);
  const fields = rows.filter((row) => !row.multiline).map(({ label, answer }) => `**${label}** · ${answer}`);
  const longAnswers = rows.filter((row) => row.multiline).map(({ label, answer }) => `### ${label}\n${answer}`);
  const card = new ContainerBuilder().setAccentColor(color)
    .addTextDisplayComponents(text(`## ${title}`))
    .addSeparatorComponents(separator())
    .addTextDisplayComponents(text(fields.join('\n')));
  if (longAnswers.length) {
    card.addSeparatorComponents(separator()).addTextDisplayComponents(...longAnswers.map(text));
  }
  return card.addSeparatorComponents(separator()).addTextDisplayComponents(text(steam));
}

import { readableContent } from '../../shared/chat/activity';
import { currentLanguage, translate } from '../../shared/i18n';
export interface TimedMessage {
  id: string;
  time: string;
  content?: string;
  role?: string;
  kind?: string;
  status?: string;
  reaction?: unknown;
  attachments?: unknown[];
}
/** Whether a message has anything to read, worked out once: a chat's labels are made again for every new message. */
const readable = new WeakMap<TimedMessage, boolean>();
function hasText(message: TimedMessage) {
  let known = readable.get(message);
  if (known === undefined) readable.set(message, (known = Boolean(readableContent(message.content || ''))));
  return known;
}
const formats = new Map<string, Intl.DateTimeFormat>();
const dateKey = (date: Date) => `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
export function conversationTimeLabels(messages: readonly TimedMessage[], now = new Date()) {
  const labels = new Map<string, string>();
  let previous: Date | undefined;
  for (const message of messages) {
    if (
      message.reaction ||
      (message.role && !['user', 'assistant'].includes(message.role)) ||
      (message.kind && !['message', 'progress'].includes(message.kind)) ||
      ['running', 'cancelled'].includes(message.status || '') ||
      (!hasText(message) && !message.attachments?.length)
    )
      continue;
    const date = new Date(message.time);
    if (!Number.isFinite(date.getTime())) continue;
    if (!previous || dateKey(date) !== dateKey(previous) || date.getTime() - previous.getTime() >= 15 * 60 * 1000)
      labels.set(message.id, formatConversationTime(message.time, now));
    previous = date;
  }
  return labels;
}
/** The time of day a message was sent, as shown in its bubble: 02:31. */
export function clockTime(value: string) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '';
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}
export function formatConversationTime(value: string, now = new Date()) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '';
  const clock = clockTime(value);
  if (dateKey(date) === dateKey(now)) return clock;
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (dateKey(date) === dateKey(yesterday)) return translate('昨天 {time}', { time: clock });
  const sameYear = date.getFullYear() === now.getFullYear(),
    key = `${currentLanguage()}:${sameYear}`;
  let format = formats.get(key);
  if (!format)
    formats.set(
      key,
      (format = new Intl.DateTimeFormat(currentLanguage(), {
        year: sameYear ? undefined : 'numeric',
        month: 'numeric',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      })),
    );
  return format.format(date);
}

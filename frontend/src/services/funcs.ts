import type { Conversation, Message, SearchUser } from '../types';

export function isValidAuth(
  token: string | null | undefined,
  userId: string | number | null | undefined,
  username: string | null | undefined
): boolean {
  const isTokenValid = Boolean(token && token !== 'undefined' && token !== 'null');
  const parsedId = typeof userId === 'number' ? userId : parseInt(String(userId || ''), 10);
  const isUserIdValid = !isNaN(parsedId) && parsedId > 0;
  return Boolean(isTokenValid && isUserIdValid && username);
}

export function parseWebSocketMessage<T = unknown>(eventData: string): T | null {
  try {
    return JSON.parse(eventData) as T;
  } catch {
    return null;
  }
}

export function findExistingConversation(
  conversations: Conversation[],
  userId: number
): Conversation | undefined {
  return conversations.find((c) => Number(c.user_id) === Number(userId));
}

export function filterConversations(
  conversations: Conversation[],
  query: string
): Conversation[] {
  const q = query.trim().toLowerCase();
  if (!q) return conversations;
  return conversations.filter(
    (c) =>
      c.username?.toLowerCase().includes(q) ||
      c.display_name?.toLowerCase().includes(q)
  );
}

export function updateMessageStatus(
  messages: Record<number, Message[]>,
  messageId: number,
  newStatus: string
): boolean {
  const targetId = Number(messageId);
  for (const list of Object.values(messages)) {
    for (let i = list.length - 1; i >= 0; i--) {
      const msg = list[i];
      if (Number(msg.id) === targetId) {
        if (statusRank(newStatus) >= statusRank(msg.status)) {
          msg.status = newStatus;
        }
        return true;
      }
    }
  }
  return false;
}

function statusRank(status: string | null | undefined): number {
  switch (status) {
    case 'read':
      return 3;
    case 'delivered':
      return 2;
    case 'sent':
      return 1;
    default:
      return 0;
  }
}

function startOfDay(d: Date): number {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

/** Stable per-day key (local time) used to group messages by day. */
export function dayKey(value: string | null | undefined): string {
  if (!value) return '';
  const d = new Date(value);
  if (isNaN(d.getTime())) return '';
  return String(startOfDay(d));
}

let dayLabelFormatter: Intl.DateTimeFormat | null = null;
let dayLabelWithYearFormatter: Intl.DateTimeFormat | null = null;

function getDayLabelFormatter(includeYear: boolean): Intl.DateTimeFormat | null {
  if (typeof Intl === 'undefined' || typeof Intl.DateTimeFormat !== 'function') return null;
  if (includeYear) {
    if (!dayLabelWithYearFormatter) {
      dayLabelWithYearFormatter = new Intl.DateTimeFormat('fa-IR', {
        day: 'numeric',
        month: 'long',
        year: 'numeric',
      });
    }
    return dayLabelWithYearFormatter;
  }
  if (!dayLabelFormatter) {
    dayLabelFormatter = new Intl.DateTimeFormat('fa-IR', {
      day: 'numeric',
      month: 'long',
    });
  }
  return dayLabelFormatter;
}

/** Day separator label: امروز / دیروز / full Persian date. */
export function formatDayLabel(value: string | null | undefined): string {
  if (!value) return '';
  const d = new Date(value);
  if (isNaN(d.getTime())) return '';
  const diffDays = Math.round((startOfDay(new Date()) - startOfDay(d)) / 86400000);
  if (diffDays === 0) return 'امروز';
  if (diffDays === 1) return 'دیروز';
  const includeYear = d.getFullYear() !== new Date().getFullYear();
  try {
    const formatter = getDayLabelFormatter(includeYear);
    return formatter ? formatter.format(d) : d.toLocaleDateString();
  } catch {
    return d.toLocaleDateString();
  }
}

const PERSIAN_DIGITS = ['۰', '۱', '۲', '۳', '۴', '۵', '۶', '۷', '۸', '۹'];

export function toPersianDigits(value: string | number): string {
  return String(value).replace(/[0-9]/g, (d) => PERSIAN_DIGITS[parseInt(d, 10)]);
}

export function formatTime(value: string | null | undefined): string {
  if (!value) return '';
  try {
    const date = new Date(value);
    if (isNaN(date.getTime())) return '';
    const hours = date.getHours().toString().padStart(2, '0');
    const minutes = date.getMinutes().toString().padStart(2, '0');
    return toPersianDigits(`${hours}:${minutes}`);
  } catch {
    return '';
  }
}

export function formatConversationTime(value: string | null | undefined): string {
  if (!value) return '';
  const date = new Date(value);
  if (isNaN(date.getTime())) return '';
  const diffDays = Math.round((startOfDay(new Date()) - startOfDay(date)) / 86400000);
  if (diffDays === 0) return formatTime(value);
  return formatDayLabel(value);
}

export function formatRecordingDuration(seconds: number | string): string {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  const mins = Math.floor(total / 60).toString().padStart(2, '0');
  const secs = (total % 60).toString().padStart(2, '0');
  return `${mins}:${secs}`;
}

export type CallLogKind = 'voice' | 'video' | 'missed';

export interface CallLogInfo {
  kind: CallLogKind;
  label: string;
  duration: string | null;
}

function normalizeAsciiDigits(value: string): string {
  return value
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660));
}

/** Detects call history messages stored as plain text, such as "تماس صوتی (05:23)". */
export function parseCallLogMessage(content: string | null | undefined): CallLogInfo | null {
  const text = normalizeAsciiDigits((content || '').trim());
  if (!text) return null;
  if (text === 'تماس ناموفق') {
    return { kind: 'missed', label: 'تماس ناموفق', duration: null };
  }
  const match = /^(تماس صوتی|تماس تصویری)(?:\s*\((\d{1,3}):(\d{2})\))?$/.exec(text);
  if (!match) return null;
  const isVideo = match[1] === 'تماس تصویری';
  const duration =
    match[2] != null && match[3] != null ? `${match[2].padStart(2, '0')}:${match[3]}` : null;
  return {
    kind: isVideo ? 'video' : 'voice',
    label: match[1],
    duration,
  };
}

export function getMessageFileName(msg: Partial<Message> | null | undefined): string {
  const fromName = (msg?.file_name || '').toLowerCase();
  if (fromName) return fromName;
  try {
    const url = String(msg?.file_url || '').split('?')[0];
    return url.toLowerCase();
  } catch {
    return '';
  }
}

export function isAudioMessage(msg: Partial<Message> | null | undefined): boolean {
  if (!msg || !msg.file_url) return false;
  const fileName = getMessageFileName(msg);
  const contentType =
    typeof msg.file_content_type === 'string' ? msg.file_content_type.toLowerCase() : '';
  if (contentType.startsWith('audio/')) return true;
  if (contentType.startsWith('video/')) return false;
  if (fileName.startsWith('voice-')) return true;
  return (
    fileName.endsWith('.ogg') ||
    fileName.endsWith('.opus') ||
    fileName.endsWith('.mp3') ||
    fileName.endsWith('.wav') ||
    fileName.endsWith('.m4a') ||
    fileName.endsWith('.aac') ||
    fileName.endsWith('.flac')
  );
}

export function isImageMessage(msg: Partial<Message> | null | undefined): boolean {
  if (!msg || !msg.file_url) return false;
  const contentType =
    typeof msg.file_content_type === 'string' ? msg.file_content_type.toLowerCase() : '';
  if (contentType.startsWith('image/')) return true;
  const fileName = getMessageFileName(msg);
  return (
    fileName.endsWith('.jpg') ||
    fileName.endsWith('.jpeg') ||
    fileName.endsWith('.png') ||
    fileName.endsWith('.gif') ||
    fileName.endsWith('.webp') ||
    fileName.endsWith('.bmp') ||
    fileName.endsWith('.svg')
  );
}

export function isVideoMessage(msg: Partial<Message> | null | undefined): boolean {
  if (!msg || !msg.file_url) return false;
  const contentType =
    typeof msg.file_content_type === 'string' ? msg.file_content_type.toLowerCase() : '';
  if (contentType.startsWith('audio/')) return false;
  if (contentType.startsWith('video/')) return true;
  const fileName = getMessageFileName(msg);
  if (fileName.startsWith('voice-')) return false;
  return (
    fileName.endsWith('.mp4') ||
    fileName.endsWith('.webm') ||
    fileName.endsWith('.mov') ||
    fileName.endsWith('.m4v') ||
    fileName.endsWith('.mkv')
  );
}

export const REACTION_EMOJIS = ['👍', '❤️', '😂', '😮', '😢', '🙏', '🔥'];

export function getReplyPreviewText(msg: Partial<Message> | null | undefined): string {
  if (!msg) return '';
  if (msg.file_name) return `📎 ${msg.file_name}`;
  if (msg.file_url) return '📎 فایل';
  const text = (msg.content || '').trim();
  if (!text) return 'پیام';
  return text.length > 120 ? `${text.slice(0, 120)}…` : text;
}

function formatMessagePreviewText(msg: Partial<Message> | null | undefined): string {
  if (!msg) return '';
  if (msg.file_name) return msg.file_name;
  if (msg.file_url) return 'فایل';
  if (msg.content) return msg.content.trim();
  return '';
}

export function getConversationPreview(
  conv: Conversation | null | undefined,
  messagesByUser?: Record<number, Message[]>
): string {
  if (!conv) return '';
  const localMessages = (messagesByUser && messagesByUser[conv.user_id]) || [];
  const latestLocal = localMessages[localMessages.length - 1];
  const serverLast = conv.last_message;

  if (latestLocal && serverLast) {
    const localId = latestLocal.id != null ? Number(latestLocal.id) : null;
    const serverId = serverLast.id != null ? Number(serverLast.id) : null;
    if (localId != null && serverId != null && serverId > localId) {
      return (
        formatMessagePreviewText(serverLast) ||
        (typeof conv.last_message_preview === 'string' ? conv.last_message_preview.trim() : '')
      );
    }
  }

  if (latestLocal && latestLocal.id != null) {
    const serverTs = parseTimestamp(conv.last_message_at);
    const localTs = parseTimestamp(latestLocal.created_at);
    if (serverTs > 0 && localTs > 0 && serverTs > localTs) {
      return (
        formatMessagePreviewText(serverLast) ||
        (typeof conv.last_message_preview === 'string' ? conv.last_message_preview.trim() : '') ||
        formatMessagePreviewText(latestLocal)
      );
    }
  }

  const localText = formatMessagePreviewText(latestLocal);
  if (localText) return localText;

  const serverText = formatMessagePreviewText(serverLast);
  if (serverText) return serverText;

  if (typeof conv.last_message_preview === 'string' && conv.last_message_preview.trim()) {
    return conv.last_message_preview.trim();
  }
  return '';
}

export interface TextSegment {
  text: string;
  href?: string;
}

const URL_RE = /\b(https?:\/\/[^\s<>"']+)/gi;
const TRAILING_PUNCT_RE = /[.,;:!?)\]}،؛؟»]+$/;

/** Splits text into plain and http(s) link segments (never javascript:/data: etc). */
export function linkifyText(text: string | null | undefined): TextSegment[] {
  const input = text || '';
  const out: TextSegment[] = [];
  let last = 0;
  for (const m of input.matchAll(URL_RE)) {
    const start = m.index ?? 0;
    let url = m[0];
    const trail = url.match(TRAILING_PUNCT_RE)?.[0] || '';
    if (trail) url = url.slice(0, -trail.length);
    if (start > last) out.push({ text: input.slice(last, start) });
    out.push({ text: url, href: url });
    last = start + url.length;
  }
  if (last < input.length) out.push({ text: input.slice(last) });
  return out.length ? out : [{ text: input }];
}

/** True for short messages made only of emoji (rendered larger, bubble-less). */
export function isEmojiOnly(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (!t || t.length > 24) return false;
  try {
    return /^(?:\p{Extended_Pictographic}|\p{Emoji_Modifier}|\u200d|\ufe0f|\s)+$/u.test(t);
  } catch {
    return false;
  }
}

export function fileExtension(name: string | null | undefined): string {
  const m = /\.([a-z0-9]{1,5})$/i.exec(name || '');
  return m ? m[1].toUpperCase() : 'FILE';
}

export function formatFileSize(bytes: number | null | undefined): string {
  const size = Number(bytes);
  if (!Number.isFinite(size) || size <= 0) return '';
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(size < 10240 ? 1 : 0)} KB`;
  if (size < 1024 * 1024 * 1024) return `${(size / (1024 * 1024)).toFixed(1)} MB`;
  return `${(size / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}

export function shouldShowMessageStatus(
  msg: Message | null | undefined,
  index: number,
  messages: Message[] | undefined,
  userId: number | string | null | undefined
): boolean {
  if (!msg) return false;
  if (Number(msg.sender_id) !== Number(userId)) return false;
  const list = messages || [];
  for (let i = index + 1; i < list.length; i++) {
    if (Number(list[i]?.sender_id) === Number(userId)) {
      return list[i]?.status !== msg.status;
    }
  }
  return true;
}

export function parseTimestamp(value: string | null | undefined): number {
  if (!value) return 0;
  const ts = new Date(value).getTime();
  return Number.isFinite(ts) ? ts : 0;
}

export function getConversationLastTimestamp(
  conv: Conversation | null | undefined,
  messagesByUser?: Record<number, Message[]>
): number {
  if (!conv) return 0;
  const fromConversation = parseTimestamp(conv.last_message_at);
  const localMessages = (messagesByUser && messagesByUser[conv.user_id]) || [];
  let localMax = 0;
  for (const msg of localMessages) {
    const ts = parseTimestamp(msg?.created_at);
    if (ts > localMax) localMax = ts;
  }
  return Math.max(fromConversation, localMax);
}

export function sortConversationsInPlace(
  conversations: Conversation[],
  messagesByUser?: Record<number, Message[]>
): Conversation[] {
  conversations.sort(
    (a, b) =>
      getConversationLastTimestamp(b, messagesByUser) -
      getConversationLastTimestamp(a, messagesByUser)
  );
  return conversations;
}

export function normalizeSearchUser(user: any): SearchUser {
  const username = typeof user?.username === 'string' ? user.username : '';
  const displayName = typeof user?.display_name === 'string' ? user.display_name : '';
  return {
    id: Number(user?.id) || 0,
    username,
    displayName,
    avatarUrl: typeof user?.avatar_url === 'string' ? user.avatar_url : '',
    isOnline: Boolean(user?.is_online),
    nameLabel: displayName || username || '?',
  };
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (!text.trim() || typeof document === 'undefined') return false;
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

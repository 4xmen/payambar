import type { Message, MessageReaction } from '../types';
import { authHeaders } from './api';

export const DEFAULT_PAGE_SIZE = 50;

export interface FetchMessagesParams {
  userId: number;
  limit?: number;
  offset?: number;
}

export async function fetchMessages(
  apiUrl: string,
  token: string,
  { userId, limit = DEFAULT_PAGE_SIZE, offset }: FetchMessagesParams,
  fetchFn?: typeof fetch
): Promise<Response> {
  const doFetch = fetchFn || fetch;
  let url = `${apiUrl}/messages?user_id=${userId}&limit=${limit}`;
  if (offset != null) url += `&offset=${offset}`;
  return doFetch(url, { headers: authHeaders(token) });
}

export async function deleteMessage(
  apiUrl: string,
  token: string,
  messageId: number,
  fetchFn?: typeof fetch
): Promise<Response> {
  const doFetch = fetchFn || fetch;
  return doFetch(`${apiUrl}/messages/${messageId}`, {
    method: 'DELETE',
    headers: authHeaders(token),
  });
}

export async function toggleReaction(
  apiUrl: string,
  token: string,
  messageId: number,
  emoji: string,
  fetchFn?: typeof fetch
): Promise<Response> {
  const doFetch = fetchFn || fetch;
  return doFetch(`${apiUrl}/messages/${messageId}/reactions`, {
    method: 'POST',
    headers: {
      ...authHeaders(token),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ emoji }),
  });
}

export function conversationPeerId(
  senderId: number | string,
  receiverId: number | string,
  myUserId: number | string
): number {
  return Number(senderId) === Number(myUserId) ? Number(receiverId) : Number(senderId);
}

export function hasMoreMessages(page: Message[], pageSize = DEFAULT_PAGE_SIZE): boolean {
  return (page || []).length >= pageSize;
}

export function buildOptimisticTextMessage({
  userId,
  receiverId,
  content,
  clientMessageId,
  replyToId,
  createdAt,
}: {
  userId: number;
  receiverId: number;
  content: string;
  clientMessageId: string;
  replyToId?: number | null;
  createdAt?: string;
}): Message {
  return {
    id: null,
    client_message_id: clientMessageId,
    sender_id: userId,
    receiver_id: receiverId,
    content,
    status: 'sending',
    created_at: createdAt || new Date().toISOString(),
    ...(replyToId ? { reply_to_id: replyToId } : {}),
  };
}

export function buildWsTextPayload({
  receiverId,
  content,
  clientMessageId,
  replyToId,
  encryptedPayload,
}: {
  receiverId: number;
  content: string;
  clientMessageId: string;
  replyToId?: number | null;
  encryptedPayload?: Record<string, unknown> | null;
}): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    type: 'message',
    receiver_id: receiverId,
    content: encryptedPayload ? '' : content,
    client_message_id: clientMessageId,
  };
  if (replyToId) {
    payload.reply_to_id = replyToId;
  }
  if (encryptedPayload) {
    Object.assign(payload, encryptedPayload);
  }
  return payload;
}

export function buildMessageRecord(data: any, content: string): Message {
  const msg: Message = {
    id: data.message_id,
    sender_id: data.sender_id,
    receiver_id: data.receiver_id,
    content,
    status: data.status,
    created_at: data.created_at,
    client_message_id: data.client_message_id,
    file_name: data.file_name,
    file_url: data.file_url,
    file_content_type: data.file_content_type,
    file_size: data.file_size,
    encrypted: Boolean(data.encrypted),
    e2ee_v: data.e2ee_v,
    alg: data.alg,
    sender_device_id: data.sender_device_id,
    key_id: data.key_id,
    iv: data.iv,
    ciphertext: data.ciphertext,
    aad: data.aad,
    eph_pub: data.eph_pub,
    envelopes: Array.isArray(data.envelopes) ? data.envelopes : undefined,
  };
  if (data.reply_to_id) {
    msg.reply_to_id = Number(data.reply_to_id);
  }
  if (Array.isArray(data.reactions)) {
    msg.reactions = data.reactions;
  }
  return msg;
}

export function mergeFileFields(existing: Message, data: any): Message {
  return {
    ...existing,
    status: data.status,
    file_name: data.file_name || existing.file_name,
    file_url: data.file_url || existing.file_url,
    file_content_type: data.file_content_type || existing.file_content_type,
    file_size: data.file_size || existing.file_size,
    reply_to_id: data.reply_to_id ? Number(data.reply_to_id) : undefined,
    reactions: Array.isArray(data.reactions) ? data.reactions : existing.reactions,
  };
}

export function applyIncomingMessage(
  messagesByUser: Record<number, Message[]>,
  myUserId: number | string,
  data: any,
  content: string
): { convUser: number; created: boolean } {
  const convUser = conversationPeerId(data.sender_id, data.receiver_id, myUserId);
  if (!messagesByUser[convUser]) {
    messagesByUser[convUser] = [];
  }

  const list = messagesByUser[convUser];
  const incomingID = Number(data.message_id);
  const existingByID = list.findIndex((m) => Number(m.id) === incomingID);
  let created = false;

  if (data.client_message_id) {
    const idx = list.findIndex((m) => m.client_message_id === data.client_message_id);
    if (idx >= 0) {
      list[idx] = {
        ...list[idx],
        id: data.message_id,
        status: data.status,
        file_name: data.file_name || list[idx].file_name,
        file_url: data.file_url || list[idx].file_url,
        file_content_type: data.file_content_type || list[idx].file_content_type,
        file_size: data.file_size || list[idx].file_size,
        upload_progress: undefined,
        reply_to_id: data.reply_to_id ? Number(data.reply_to_id) : undefined,
        reactions: Array.isArray(data.reactions) ? data.reactions : list[idx].reactions,
      };
    } else if (existingByID >= 0) {
      list[existingByID] = mergeFileFields(list[existingByID], data);
    } else {
      list.push(buildMessageRecord(data, content));
      created = true;
    }
  } else if (existingByID >= 0) {
    list[existingByID] = mergeFileFields(list[existingByID], data);
  } else {
    list.push(buildMessageRecord(data, content));
    created = true;
  }

  return { convUser, created };
}

export function unreadIncomingIds(messages: Message[], myUserId: number | string): number[] {
  return (messages || [])
    .filter(
      (msg) =>
        Number(msg.sender_id) !== Number(myUserId) &&
        msg.status !== 'read' &&
        msg.id != null
    )
    .map((msg) => msg.id as number);
}

export function removeMessageById(
  messagesByUser: Record<number, Message[]>,
  convUserId: number,
  messageId: number
): boolean {
  const convMessages = messagesByUser[convUserId];
  if (!convMessages) return false;
  const idx = convMessages.findIndex((m) => Number(m.id) === Number(messageId));
  if (idx === -1) return false;
  convMessages.splice(idx, 1);
  return true;
}

export function updateMessageReactions(
  messagesByUser: Record<number, Message[]>,
  messageId: number,
  reactions: MessageReaction[]
): boolean {
  for (const list of Object.values(messagesByUser)) {
    const msg = list.find((m) => Number(m.id) === Number(messageId));
    if (!msg) continue;
    msg.reactions = (reactions || []).map((r) => ({ ...r }));
    return true;
  }
  return false;
}

export function clearMessageReplyReferences(
  messagesByUser: Record<number, Message[]>,
  messageId: number
): void {
  for (const list of Object.values(messagesByUser)) {
    for (const msg of list) {
      if (Number(msg.reply_to_id) === Number(messageId)) {
        msg.reply_to_id = null;
      }
    }
  }
}

export function upsertOfflineFileMessage(
  messagesByUser: Record<number, Message[]>,
  receiverId: number,
  msg: Message
): Message {
  if (!messagesByUser[receiverId]) {
    messagesByUser[receiverId] = [];
  }
  const list = messagesByUser[receiverId];
  const existingIdx = list.findIndex((m) => Number(m.id) === Number(msg.id));
  if (existingIdx >= 0) {
    list[existingIdx] = { ...list[existingIdx], ...msg };
    return list[existingIdx];
  }
  list.push(msg);
  return msg;
}

export function buildOfflineFileMessage({
  messageId,
  userId,
  receiverId,
  fileName,
  fileUrl,
  fileContentType,
  createdAt,
}: {
  messageId: number;
  userId: number;
  receiverId: number;
  fileName: string;
  fileUrl: string;
  fileContentType?: string;
  createdAt?: string;
}): Message {
  return {
    id: messageId,
    sender_id: userId,
    receiver_id: receiverId,
    content: `📎 ${fileName}`,
    file_name: fileName,
    file_url: fileUrl,
    file_content_type: fileContentType || '',
    status: 'sent',
    created_at: createdAt || new Date().toISOString(),
  };
}

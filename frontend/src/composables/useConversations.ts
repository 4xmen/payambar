import { computed, reactive, ref } from 'vue';
import type { Conversation, MenuAnchor, Message, PullToRefreshState } from '../types';
import { API_URL, handleUnauthorized } from '../services/api';
import {
  clearUnreadCount,
  conversationsNeedingPreviewHydration,
  createConversation,
  deleteConversation as deleteConversationApi,
  fetchConversations,
  findByUserId,
  markConversationRead as markConversationReadApi,
  updateLastMessageAt as updateLastMessageAtHelper,
} from '../services/conversations';
import { fetchMessages } from '../services/messages';
import { filterConversations, parseTimestamp, sortConversationsInPlace } from '../services/funcs';

const conversations = ref<Conversation[]>([]);
const currentConversationId = ref<number | null>(null);
const searchQuery = ref<string>('');
const loadingConversations = ref<boolean>(false);
const chatListOpen = ref<boolean>(true);
const showNewChatModal = ref<boolean>(false);

const conversationMenu = reactive<{
  show: boolean;
  x: number;
  y: number;
  conversation: Conversation | null;
}>({
  show: false,
  x: 0,
  y: 0,
  conversation: null,
});

const convPullToRefresh = reactive<PullToRefreshState>({
  startY: 0,
  currentY: 0,
  pulling: false,
  refreshing: false,
  threshold: 72,
  ready: false,
});

export function useConversations() {
  const currentConversation = computed<Conversation | null>(() => {
    if (!currentConversationId.value) return null;
    return findByUserId(conversations.value, currentConversationId.value) || null;
  });

  const filteredConversations = computed(() => {
    return filterConversations(conversations.value, searchQuery.value);
  });

  function sortList(messagesByUser?: Record<number, Message[]>) {
    sortConversationsInPlace(conversations.value, messagesByUser);
  }

  function updateConversationLastMessage(
    userId: number,
    timestamp: string,
    messagesByUser?: Record<number, Message[]>
  ) {
    if (updateLastMessageAtHelper(conversations.value, userId, timestamp)) {
      sortList(messagesByUser);
    }
  }

function syncMessagesWithConversationLastMessage(
  messagesByUser: Record<number, Message[]> | undefined,
  uid: number,
  incomingLast: Message | null | undefined
): void {
  if (!messagesByUser) return;
  const list = messagesByUser[uid];

  if (!incomingLast) {
    if (list && list.length > 0) {
      messagesByUser[uid] = list.filter((m) => m.id == null);
    }
    return;
  }

  if (!list || list.length === 0) {
    messagesByUser[uid] = [incomingLast];
    return;
  }

  const incomingId = incomingLast.id != null ? Number(incomingLast.id) : null;
  if (incomingId == null) return;

  const existingIdx = list.findIndex((m) => Number(m.id) === incomingId);
  if (existingIdx >= 0) {
    const cur = list[existingIdx];
    list[existingIdx] = {
      ...cur,
      ...incomingLast,
      content: cur.content || incomingLast.content,
    };
    if (existingIdx < list.length - 1) {
      messagesByUser[uid] = list.filter((m, i) => i <= existingIdx || m.id == null || Number(m.id) <= incomingId);
    }
    return;
  }

  let latestServerMsg: Message | undefined;
  for (let i = list.length - 1; i >= 0; i--) {
    if (list[i]?.id != null) {
      latestServerMsg = list[i];
      break;
    }
  }

  if (!latestServerMsg) {
    list.unshift(incomingLast);
    return;
  }

  const latestServerId = Number(latestServerMsg.id);
  const incomingTs = parseTimestamp(incomingLast.created_at);
  const latestTs = parseTimestamp(latestServerMsg.created_at);

  if (incomingId > latestServerId || (incomingTs > 0 && latestTs > 0 && incomingTs > latestTs)) {
    list.push(incomingLast);
  } else if (incomingId < latestServerId) {
    messagesByUser[uid] = list.filter((m) => m.id == null || Number(m.id) <= incomingId);
    if (!messagesByUser[uid].some((m) => Number(m.id) === incomingId)) {
      messagesByUser[uid].push(incomingLast);
    }
  }
}

function reconcileConversations(
  current: Conversation[],
  incoming: Conversation[],
  messagesByUser?: Record<number, Message[]>
): void {
  const incomingMap = new Map<number, Conversation>();
  for (const item of incoming) {
    incomingMap.set(Number(item.user_id), item);
  }

  for (let i = current.length - 1; i >= 0; i--) {
    const uid = Number(current[i].user_id);
    if (!incomingMap.has(uid)) {
      current.splice(i, 1);
    }
  }

  for (const item of incoming) {
    const uid = Number(item.user_id);
    const existing = current.find((c) => Number(c.user_id) === uid);
    if (existing) {
      if (existing.id !== item.id) existing.id = item.id;
      if (existing.username !== item.username) existing.username = item.username;
      if (existing.display_name !== item.display_name) existing.display_name = item.display_name;
      if (existing.avatar_url !== item.avatar_url) existing.avatar_url = item.avatar_url;
      if (existing.is_online !== item.is_online) existing.is_online = item.is_online;
      if (existing.unread_count !== item.unread_count) existing.unread_count = item.unread_count;
      if (existing.last_message_at !== item.last_message_at) existing.last_message_at = item.last_message_at;
      if (existing.last_message_preview !== item.last_message_preview) existing.last_message_preview = item.last_message_preview;
      if (item.last_message) {
        const prev = existing.last_message;
        const keepDecryptedContent =
          prev &&
          prev.id != null &&
          Number(prev.id) === Number(item.last_message.id) &&
          prev.content &&
          !item.last_message.content;
        existing.last_message = keepDecryptedContent
          ? { ...item.last_message, content: prev.content }
          : item.last_message;
      } else {
        existing.last_message = null;
      }
    } else {
      current.push(item);
    }

    syncMessagesWithConversationLastMessage(messagesByUser, uid, item.last_message);
  }

  sortConversationsInPlace(current, messagesByUser);
}

  async function loadConversationsList(
    token: string,
    messagesByUser?: Record<number, Message[]>,
    decryptFn?: (messages: Message[]) => Promise<Message[]>
  ): Promise<boolean> {
    if (!token) return false;
    if (conversations.value.length === 0) {
      loadingConversations.value = true;
    }
    try {
      const res = await fetchConversations(API_URL, token);
      if (!res.ok) {
        if (res.status === 401) {
          handleUnauthorized();
        }
        return false;
      }
      const data = await res.json();
      const incoming: Conversation[] = data.conversations || [];
      reconcileConversations(conversations.value, incoming, messagesByUser);
      if (decryptFn && messagesByUser) {
        await hydrateEncryptedConversationPreviews(token, messagesByUser, decryptFn);
      }
      return true;
    } catch (err) {
      console.error('Failed to load conversations:', err);
      return false;
    } finally {
      loadingConversations.value = false;
    }
  }

  async function hydrateEncryptedConversationPreviews(
    token: string,
    messagesByUser: Record<number, Message[]>,
    decryptFn: (messages: Message[]) => Promise<Message[]>
  ): Promise<void> {
    if (!token) return;

    const messagesToDecrypt: Message[] = [];
    const uidMap: Record<number, number> = {};

    for (const conv of conversations.value) {
      const uid = Number(conv.user_id);
      if (!uid) continue;

      const localList = messagesByUser[uid];
      const serverLast = conv.last_message;
      const localLast = localList && localList.length > 0 ? localList[localList.length - 1] : undefined;
      const targetMsg =
        serverLast && (!localLast || Number(serverLast.id || 0) >= Number(localLast.id || 0))
          ? serverLast
          : localLast;

      if (targetMsg) {
        if (!localList || localList.length === 0) {
          messagesByUser[uid] = [targetMsg];
        }
        if (targetMsg.encrypted && !targetMsg.content && targetMsg.id != null) {
          const alreadyDecrypted = localList?.find(
            (m) => Number(m.id) === Number(targetMsg.id) && Boolean(m.content)
          );
          if (!alreadyDecrypted) {
            messagesToDecrypt.push(targetMsg);
            uidMap[targetMsg.id] = uid;
          }
        }
      }
    }

    if (messagesToDecrypt.length > 0) {
      try {
        const decryptedList = await decryptFn(messagesToDecrypt);
        for (const dec of decryptedList) {
          if (dec.id != null) {
            const uid = uidMap[dec.id];
            if (uid) {
              const conv = findByUserId(conversations.value, uid);
              if (conv?.last_message && Number(conv.last_message.id) === Number(dec.id)) {
                conv.last_message = { ...conv.last_message, ...dec };
                if (dec.content) {
                  conv.last_message_preview = dec.content;
                }
              }
              const list = messagesByUser[uid] || [];
              const idx = list.findIndex((m) => Number(m.id) === Number(dec.id));
              if (idx >= 0) {
                list[idx] = { ...list[idx], ...dec };
                messagesByUser[uid] = list;
              } else {
                messagesByUser[uid] = [dec];
              }
            }
          }
        }
      } catch (err) {
        console.warn('Failed to batch decrypt conversation previews:', err);
      }
    }

    const needing = conversationsNeedingPreviewHydration(conversations.value, messagesByUser);
    for (const conv of needing) {
      const uid = conv.user_id;
      if (!uid) continue;
      fetchMessages(API_URL, token, { userId: uid, limit: 1 })
        .then(async (res) => {
          if (!res.ok) return;
          const data = await res.json();
          const raw = data.messages || [];
          if (!raw.length) return;
          const decrypted = await decryptFn(raw);
          if (decrypted.length) {
            syncMessagesWithConversationLastMessage(messagesByUser, uid, decrypted[decrypted.length - 1]);
            if (decrypted[0]?.content) {
              conv.last_message = { ...conv.last_message, ...decrypted[0] };
              conv.last_message_preview = decrypted[0].content;
            }
          }
        })
        .catch((err) => {
          console.warn('Failed to hydrate preview for conversation:', uid, err);
        });
    }
  }

  function selectConversation(conv: Conversation) {
    closeConversationMenu();
    currentConversationId.value = conv.user_id;
    chatListOpen.value = false;
    clearUnreadCount(conversations.value, conv.user_id);
  }

  function closeConversation() {
    currentConversationId.value = null;
    chatListOpen.value = true;
  }

  function goBackToList() {
    closeConversation();
  }

  function setConversationOnlineStatus(userId: number, isOnline: boolean): void {
    const conv = findByUserId(conversations.value, userId);
    if (conv) {
      conv.is_online = isOnline;
    }
  }

  function clearAllOnlineStatuses(): void {
    for (const conv of conversations.value) {
      conv.is_online = false;
    }
  }

  async function startNewConversation(
    token: string,
    userId: number,
    username?: string,
    displayName?: string,
    avatarUrl?: string,
    isOnline = false
  ): Promise<Conversation> {
    const existing = findByUserId(conversations.value, userId);
    if (existing) {
      existing.is_online = isOnline;
      if (username && !existing.username) existing.username = username;
      if (displayName && !existing.display_name) existing.display_name = displayName;
      if (avatarUrl && !existing.avatar_url) existing.avatar_url = avatarUrl;
      selectConversation(existing);
      return existing;
    }

    const created = await createConversation(API_URL, token, userId);
    created.is_online = isOnline;
    if (username && !created.username) created.username = username;
    if (displayName && !created.display_name) created.display_name = displayName;
    if (avatarUrl && !created.avatar_url) created.avatar_url = avatarUrl;
    conversations.value.unshift(created);
    selectConversation(created);
    return created;
  }

  async function deleteSelectedConversation(
    token: string,
    conv: Conversation
  ): Promise<boolean> {
    if (!conv?.id) return false;
    const res = await deleteConversationApi(API_URL, token, conv.id);
    if (!res.ok) throw new Error('Failed to delete conversation');

    conversations.value = conversations.value.filter((c) => c.id !== conv.id);
    if (currentConversationId.value === conv.user_id) {
      closeConversation();
    }
    return true;
  }

  async function markConversationRead(token: string, conv: Conversation): Promise<boolean> {
    const res = await markConversationReadApi(API_URL, token, conv.user_id);
    if (!res.ok) throw new Error('Failed to mark conversation as read');
    clearUnreadCount(conversations.value, conv.user_id);
    return true;
  }

  function syncConversationAfterMessageDelete(
    convUserId: number,
    deletedMessageId: number,
    messagesByUser: Record<number, Message[]>
  ) {
    const conv = findByUserId(conversations.value, convUserId);
    if (!conv || !conv.last_message || Number(conv.last_message.id) !== Number(deletedMessageId)) {
      return;
    }
    const remaining = messagesByUser[convUserId] || [];
    const nextLast = remaining[remaining.length - 1] || null;
    conv.last_message = nextLast;
    conv.last_message_at = nextLast?.created_at || '';
    conv.last_message_preview = nextLast?.file_name || (nextLast?.file_url ? 'فایل' : nextLast?.content?.trim() || '');
    sortList(messagesByUser);
  }

  function openConversationMenu(anchor: MenuAnchor, conv: Conversation) {
    conversationMenu.show = true;
    conversationMenu.x = anchor.x;
    conversationMenu.y = anchor.y;
    conversationMenu.conversation = conv;
  }

  function closeConversationMenu() {
    conversationMenu.show = false;
    conversationMenu.conversation = null;
  }

  function resetConvPullToRefresh() {
    convPullToRefresh.pulling = false;
    convPullToRefresh.refreshing = false;
    convPullToRefresh.ready = false;
    convPullToRefresh.startY = 0;
    convPullToRefresh.currentY = 0;
  }

  function handleConvPullStart(event: TouchEvent | MouseEvent, containerEl: HTMLElement | null) {
    if (convPullToRefresh.refreshing || !containerEl || containerEl.scrollTop > 8) return;
    convPullToRefresh.ready = true;
    const touch = 'touches' in event && event.touches ? event.touches[0] : (event as MouseEvent);
    convPullToRefresh.startY = touch.clientY;
    convPullToRefresh.pulling = true;
  }

  function handleConvPullMove(event: TouchEvent | MouseEvent) {
    if (!convPullToRefresh.pulling || convPullToRefresh.refreshing) return;
    const touch = 'touches' in event && event.touches ? event.touches[0] : (event as MouseEvent);
    const deltaY = touch.clientY - convPullToRefresh.startY;

    if (deltaY > 0) {
      convPullToRefresh.currentY = Math.min(deltaY, convPullToRefresh.threshold * 1.5);
      if (deltaY > 10 && event.cancelable) {
        event.preventDefault();
      }
    } else {
      convPullToRefresh.currentY = 0;
    }
  }

  async function handleConvPullEnd(onRefresh: () => Promise<void>) {
    if (!convPullToRefresh.pulling) return;

    const shouldRefresh = convPullToRefresh.currentY >= convPullToRefresh.threshold;
    convPullToRefresh.pulling = false;
    convPullToRefresh.startY = 0;

    if (shouldRefresh) {
      convPullToRefresh.refreshing = true;
      try {
        await onRefresh();
      } finally {
        convPullToRefresh.refreshing = false;
        convPullToRefresh.currentY = 0;
        convPullToRefresh.ready = false;
      }
    } else {
      convPullToRefresh.currentY = 0;
      convPullToRefresh.ready = false;
    }
  }

  return {
    conversations,
    currentConversationId,
    currentConversation,
    searchQuery,
    loadingConversations,
    chatListOpen,
    showNewChatModal,
    conversationMenu,
    convPullToRefresh,
    filteredConversations,
    sortList,
    updateConversationLastMessage,
    loadConversationsList,
    hydrateEncryptedConversationPreviews,
    selectConversation,
    closeConversation,
    goBackToList,
    startNewConversation,
    deleteSelectedConversation,
    markConversationRead,
    openConversationMenu,
    closeConversationMenu,
    handleConvPullStart,
    handleConvPullMove,
    handleConvPullEnd,
    resetConvPullToRefresh,
    setConversationOnlineStatus,
    clearAllOnlineStatuses,
    syncConversationAfterMessageDelete,
  };
}

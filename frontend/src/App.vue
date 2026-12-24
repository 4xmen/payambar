<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type { CallMediaType, Conversation, E2EEEncryptedPayload, MenuAnchor, Message, SearchUser } from './types';
import { API_URL, setUnauthorizedHandler } from './services/api';
import { buildWsTextPayload, unreadIncomingIds } from './services/messages';
import { findByUserId, markConversationRead } from './services/conversations';
import { copyTextToClipboard } from './services/funcs';
import { syncPushSubscription, unsubscribePush } from './services/push';
import { unlockAudio } from './services/sound';
import { updateAppBadge, usePWA } from './composables/usePWA';

import { useAuth } from './composables/useAuth';
import { useConversations } from './composables/useConversations';
import { useMessages, MAX_VOICE_SEC } from './composables/useMessages';
import { useCall } from './composables/useCall';
import { useE2EE } from './composables/useE2EE';
import { useToast } from './composables/useToast';
import { useConfirm } from './composables/useConfirm';
import { useAppWebSocket } from './composables/useAppWebSocket';
import { useNetworkStatus } from './composables/useNetworkStatus';
import { useLazyMount } from './composables/useDialog';
import { useAppNavigation } from './composables/useAppNavigation';
import { useGlobalMenuDismissal } from './composables/useContextMenu';

import AuthContainer from './components/auth/AuthContainer.vue';
import ChatListPanel from './components/chat/ChatListPanel.vue';
import ChatPanel from './components/chat/ChatPanel.vue';
import CallManager from './components/call/CallManager.vue';
import ToastNotification from './components/ui/ToastNotification.vue';
import ConfirmModal from './components/ui/ConfirmModal.vue';

const ProfileModal = defineAsyncComponent(() => import('./components/profile/ProfileModal.vue'));

// Composables
const auth = useAuth();
const convs = useConversations();
const msgs = useMessages();
const call = useCall();
const e2ee = useE2EE();
const toast = useToast();
const { confirm: confirmModal } = useConfirm();

const chatPanelRef = ref<InstanceType<typeof ChatPanel> | null>(null);

const ws = useAppWebSocket({
  onIncomingMessageScroll: () => {
    chatPanelRef.value?.scrollToBottom();
  },
  isChatNearBottom: () => msgs.isNearBottom(chatPanelRef.value?.getContainerEl?.() || null),
  onSaveCallLog: saveCallLog,
  onConnected: () => markOnline(false),
  onReconnectRefreshChat: (convUserId) => {
    if (Number(currentConversationId.value) === Number(convUserId)) {
      void onRefreshConversation({ keepScroll: true });
    }
  },
});

function decryptForCurrentUser(list: Message[]): Promise<Message[]> {
  return e2ee.decryptMessageList(token.value || '', userId.value || 0, list);
}

async function resumeSession(opts?: { forceReconnect?: boolean; verify?: boolean }) {
  if (!auth.isAuthed.value || !auth.token.value) return;
  if (opts?.forceReconnect) {
    ws.connectWebSocket({ force: true });
  } else if (opts?.verify) {
    ws.verifyConnection();
  } else {
    ws.connectWebSocket();
  }
  const ok = await convs.loadConversationsList(
    auth.token.value,
    msgs.messages,
    userId.value ? decryptForCurrentUser : undefined
  );
  if (ok) {
    markOnline(false);
  }
}

const { isOffline, markOnline, checkConnectivity } = useNetworkStatus({
  probeUrl: '/health',
  onOffline: () => {
    ws.closeWebSocket(false);
  },
  onOnline: () => {
    ws.serverOffline.value = false;
    void resumeSession({ forceReconnect: true });
  },
  onNetworkChange: () => {
    ws.serverOffline.value = false;
    void resumeSession({ forceReconnect: true });
  },
  onVisible: () => {
    void resumeSession({ verify: true });
    call.handleNetworkResume();
  },
});

function retryConnection() {
  ws.serverOffline.value = false;
  void checkConnectivity();
  void resumeSession({ forceReconnect: true });
}

// Destructure reactive state for clean template consumption (avoids .value in template)
const { isAuthed, token, userId, username, profileDisplayName, myAvatarUrl, showRulesModal } = auth;
const {
  chatListOpen,
  currentConversationId,
  currentConversation,
  conversations,
  searchQuery,
  filteredConversations,
  loadingConversations,
  showNewChatModal,
  conversationMenu,
  convPullToRefresh,
} = convs;
const {
  messages,
  loadingMessages,
  loadingOlderMessages,
  replyingTo,
  messageText,
  recordingVoice,
  recordingPaused,
  recordingElapsedSec,
  recordingLevels,
  voicePreview,
  uploadingFile,
  pendingAttachments,
  sendingVoice,
  messageContextMenu,
  pullToRefresh,
} = msgs;
const { activeCall, incomingCall, hasCallSession } = call;
const { wsConnected, wsReconnectAttempts, wsMaxReconnectAttempts, typingUsers } = ws;

const callDisabled = computed<boolean>(() => isOffline.value || !wsConnected.value || hasCallSession.value);

const appVersion = ref<string>('');
const isProfileModalOpen = ref<boolean>(false);
const hasOpenedProfileModal = useLazyMount(isProfileModalOpen);
const firstUnreadMessageId = ref<number | null>(null);
const { updateReady, applyServiceWorkerUpdate } = usePWA();
let clientMsgSeq = 0;

function leaveCurrentConversation() {
  if (currentConversationId.value != null) {
    msgs.draftsByUser[Number(currentConversationId.value)] = messageText.value;
    messageText.value = '';
  }
  if (msgs.recordingVoice.value) {
    msgs.cleanupVoiceRecorder();
  }
  msgs.clearReplyTarget();
  msgs.resetPullToRefresh();
  msgs.closeMessageContextMenu();
  firstUnreadMessageId.value = null;
  convs.closeConversation();
}

const nav = useAppNavigation({
  conversations,
  currentConversationId,
  chatListOpen,
  isProfileModalOpen,
  showNewChatModal,
  showRulesModal,
  onSelectConversation,
  onLeaveConversation: leaveCurrentConversation,
  onCloseMenus: closeAllContextMenus,
  onAutoAnswer: handleAutoAnswer,
  onDeclineCall: (callerId) => {
    if (incomingCall.value && (!callerId || Number(incomingCall.value.sender_id) === callerId)) {
      call.rejectCall();
    }
  },
  onSharedText: (sharedText) => {
    if (currentConversationId.value) {
      messageText.value = messageText.value.trim()
        ? `${messageText.value}\n${sharedText}`
        : sharedText;
    } else {
      pendingShareText.value = sharedText;
      toast.showToast('متن اشتراک‌گذاری‌شده آماده است؛ گفتگو را انتخاب کنید');
    }
  },
  onPushSubscriptionChanged: (subscription) => {
    if (token.value) {
      syncPushSubscription(API_URL, token.value, subscription).catch(() => {});
    }
  },
  isAuthed: () => isAuthed.value,
});

const {
  pendingShareText,
  pushHistory,
  restoreRouteFromUrl,
  handlePopState,
  onBackFromChat,
  openProfileModal,
  closeProfileModal,
  openNewChatModal,
  closeNewChatModal,
  parseLaunchParams,
  handleServiceWorkerMessage,
  resetNavigation,
} = nav;

function nextClientId(prefix: string): string {
  clientMsgSeq += 1;
  return `${prefix}-${Date.now()}-${clientMsgSeq}`;
}

const userProfileStatusText = computed<string>(() => {
  if (!isAuthed.value) return '';
  if (isOffline.value) return 'آفلاین';
  if (wsConnected.value) return 'آنلاین';
  if (wsReconnectAttempts.value >= wsMaxReconnectAttempts) return 'آفلاین';
  return 'در حال اتصال...';
});

const currentMessages = computed<Message[]>(() => {
  return msgs.getMessagesForUser(currentConversationId.value);
});

const hasMoreCurrent = computed<boolean>(() => {
  if (!currentConversationId.value) return false;
  return Boolean(msgs.hasMoreMessages[currentConversationId.value]);
});

// Fetch App Version
async function fetchAppVersion() {
  try {
    const res = await fetch(`${API_URL}/version`);
    if (res.ok) {
      const data = await res.json();
      appVersion.value = data.version || '';
      if (data.max_upload_size) {
        msgs.setMaxUploadSize(Number(data.max_upload_size));
      }
    }
  } catch (e) {
    console.warn('Failed to fetch app version:', e);
  }
}

// Conversation Selection and Message Loading
async function onSelectConversation(conv: Conversation) {
  const prevUserId = currentConversationId.value;
  const targetUserId = conv.user_id;
  if (prevUserId != null && Number(prevUserId) !== Number(targetUserId)) {
    msgs.draftsByUser[Number(prevUserId)] = messageText.value;
  }
  if (Number(prevUserId) !== Number(targetUserId)) {
    const savedDraft = msgs.draftsByUser[Number(targetUserId)];
    if (pendingShareText.value) {
      messageText.value = savedDraft ? `${savedDraft}\n${pendingShareText.value}` : pendingShareText.value;
      pendingShareText.value = '';
    } else if (savedDraft !== undefined) {
      messageText.value = savedDraft;
    } else if (prevUserId != null) {
      messageText.value = '';
    }
  } else if (pendingShareText.value) {
    messageText.value = messageText.value.trim()
      ? `${messageText.value}\n${pendingShareText.value}`
      : pendingShareText.value;
    pendingShareText.value = '';
  }
  if ((msgs.recordingVoice.value || msgs.voicePreview.value || msgs.pendingAttachments.value.length > 0) && Number(prevUserId) !== Number(targetUserId)) {
    if (msgs.recordingElapsedSec.value >= 2 || msgs.voicePreview.value) {
      const ok = await confirmModal({
        title: 'لغو پیام صوتی',
        message: 'با خروج از این گفتگو، پیام صوتی ضبط‌شده حذف می‌شود. ادامه می‌دهید؟',
        confirmText: 'حذف و ادامه',
        cancelText: 'ماندن در گفتگو',
        variant: 'danger',
      });
      if (!ok) return;
    }
    msgs.cleanupVoiceRecorder();
    msgs.clearPendingAttachments();
  }
  msgs.clearReplyTarget();
  msgs.resetPullToRefresh();
  msgs.closeMessageContextMenu();
  firstUnreadMessageId.value = null;
  convs.selectConversation(conv);
  pushHistory('chat', String(targetUserId));

  const scrollAfterRender = (unreadId: number | null) => {
    nextTick(() => {
      if (Number(currentConversationId.value) !== Number(targetUserId)) return;
      if (!unreadId || !chatPanelRef.value?.scrollToMessage(unreadId)) {
        chatPanelRef.value?.scrollToBottom();
      }
      if (typeof window !== 'undefined' && window.innerWidth > 768) {
        chatPanelRef.value?.focusInput();
      }
    });
  };

  if (messages[targetUserId]?.length) {
    const existingUnread = unreadIncomingIds(messages[targetUserId], userId.value || 0);
    firstUnreadMessageId.value = existingUnread.length > 0 ? existingUnread[0] : null;
    scrollAfterRender(firstUnreadMessageId.value);
  }

  const loaded = await msgs.loadConversationMessages(
    token.value || '',
    targetUserId,
    decryptForCurrentUser
  );

  if (Number(currentConversationId.value) !== Number(targetUserId)) return;

  const unreadIds = unreadIncomingIds(loaded, userId.value || 0);
  firstUnreadMessageId.value = unreadIds.length > 0 ? unreadIds[0] : null;

  const latest = loaded.length ? loaded[loaded.length - 1] : null;
  if (latest?.created_at) {
    convs.updateConversationLastMessage(targetUserId, latest.created_at, messages);
  }

  markVisibleConversationRead(targetUserId, loaded);
  scrollAfterRender(firstUnreadMessageId.value);
}

// Sending Messages
async function onSendMessage() {
  const content = (messageText.value || '').trim();
  const attachmentsToSend = [...msgs.pendingAttachments.value];
  if ((!content && attachmentsToSend.length === 0) || !currentConversationId.value || !userId.value || !token.value) {
    return;
  }
  if (!wsConnected.value && content) {
    toast.showToast('اتصال برقرار نیست؛ امکان ارسال پیام وجود ندارد', 'warning');
    return;
  }

  const receiverId = Number(currentConversationId.value);
  firstUnreadMessageId.value = null;
  let replyToId = msgs.replyingTo.value?.id || undefined;

  if (attachmentsToSend.length > 0) {
    const files = attachmentsToSend.map((a) => a.file);
    msgs.clearPendingAttachments();
    if (content) {
      messageText.value = '';
      delete msgs.draftsByUser[receiverId];
    } else {
      msgs.clearReplyTarget();
    }
    for (let i = 0; i < files.length; i++) {
      await uploadImmediateFile(files[i], undefined, i === 0 && !content ? replyToId : undefined);
    }
    if (!content) {
      return;
    }
  }

  const clientMessageId = nextClientId('client');
  const optimistic = msgs.sendTextMessageOptimistic({
    myUserId: userId.value,
    receiverId,
    content,
    clientMessageId,
    replyToId,
  });

  convs.updateConversationLastMessage(receiverId, optimistic.created_at, messages);
  if (attachmentsToSend.length === 0) {
    messageText.value = '';
    delete msgs.draftsByUser[receiverId];
  }
  msgs.clearReplyTarget();
  chatListOpen.value = false;

  let encryptedPayload: E2EEEncryptedPayload | null = null;
  try {
    encryptedPayload = await e2ee.encryptTextMessage(token.value, receiverId, content, clientMessageId);
  } catch (err) {
    console.warn('Encryption error, sending plaintext:', err);
  }

  if (e2ee.e2ee.enabled && !encryptedPayload && !e2ee.e2ee.noKeyWarnedRecipients[receiverId]) {
    toast.showToast('کلید رمزنگاری مخاطب در دسترس نیست؛ پیام به‌صورت عادی ارسال می‌شود.', 'warning', 4000);
    e2ee.e2ee.noKeyWarnedRecipients[receiverId] = true;
  }

  ws.sendWsJson(
    buildWsTextPayload({
      receiverId,
      content,
      clientMessageId,
      replyToId,
      encryptedPayload: encryptedPayload ? { ...encryptedPayload } : null,
    })
  );

  nextTick(() => {
    chatPanelRef.value?.scrollToBottom();
    chatPanelRef.value?.focusInput();
  });
}

function onTyping() {
  if (!currentConversationId.value || !wsConnected.value) return;
  ws.sendWsJson({
    type: 'typing',
    receiver_id: Number(currentConversationId.value),
  });
}

async function uploadImmediateFile(file: File, voiceDurationSec?: number, explicitReplyToId?: number) {
  if (!currentConversationId.value || !token.value || !userId.value) return;
  const receiverId = Number(currentConversationId.value);
  firstUnreadMessageId.value = null;
  const replyToId = explicitReplyToId ?? (msgs.replyingTo.value?.id || undefined);
  const msg = await msgs.uploadFileMessage({
    token: token.value,
    receiverId,
    myUserId: userId.value,
    file,
    isWsOpen: wsConnected.value,
    replyToId,
    voiceDurationSec,
    onOptimisticAdded: () => {
      nextTick(() => chatPanelRef.value?.scrollToBottom());
    },
  });
  if (replyToId && (msg || wsConnected.value)) {
    msgs.clearReplyTarget();
  }
  if (msg) {
    convs.updateConversationLastMessage(receiverId, msg.created_at, messages);
    nextTick(() => chatPanelRef.value?.scrollToBottom());
  }
  convs.loadConversationsList(token.value, messages);
}

async function onToggleVoice(options?: { silentShort?: boolean }) {
  if (!currentConversationId.value || uploadingFile.value || sendingVoice.value) {
    return;
  }
  if (recordingVoice.value) {
    msgs.stopVoiceRecordingAndSend(async (file, durationSec) => {
      await uploadImmediateFile(file, durationSec);
    }, options);
    return;
  }
  await msgs.startVoiceRecording();
}

async function onSendVoicePreview() {
  if (!currentConversationId.value || uploadingFile.value || sendingVoice.value) {
    return;
  }
  await msgs.sendVoicePreview(async (file, durationSec) => {
    await uploadImmediateFile(file, durationSec);
  });
}

// Auto-stop and send at the maximum voice length.
watch(recordingElapsedSec, (sec) => {
  if (recordingVoice.value && sec >= MAX_VOICE_SEC) {
    toast.showToast('حداکثر زمان ضبط به پایان رسید و پیام ارسال شد');
    onToggleVoice();
  }
});

async function onLoadOlder() {
  const convUserId = currentConversationId.value;
  if (
    !convUserId ||
    !token.value ||
    loadingOlderMessages.value
  ) {
    return;
  }
  const container = chatPanelRef.value?.getContainerEl?.() ?? null;
  const oldScrollHeight = container ? container.scrollHeight : 0;
  const oldScrollTop = container ? container.scrollTop : 0;
  let anchorEl: HTMLElement | null = null;
  let anchorTop = 0;
  if (container) {
    const containerTop = container.getBoundingClientRect().top;
    const candidates = container.querySelectorAll<HTMLElement>('.message');
    for (let i = 0; i < candidates.length; i++) {
      const rect = candidates[i].getBoundingClientRect();
      if (rect.bottom > containerTop) {
        anchorEl = candidates[i];
        anchorTop = rect.top - containerTop;
        break;
      }
    }
  }

  const older = await msgs.loadOlderMessages(
    token.value,
    convUserId,
    decryptForCurrentUser
  );

  if (older && older.length > 0 && Number(currentConversationId.value) === Number(convUserId)) {
    await nextTick();
    if (!container) return;
    if (anchorEl && anchorEl.isConnected) {
      const newTop =
        anchorEl.getBoundingClientRect().top - container.getBoundingClientRect().top;
      container.scrollTop += newTop - anchorTop;
    } else {
      const newScrollHeight = container.scrollHeight;
      container.scrollTop = newScrollHeight - oldScrollHeight + oldScrollTop;
    }
  }
}

async function onRefreshConversation(options: { keepScroll?: boolean } = {}) {
  if (!currentConversationId.value || !token.value) return;
  const convUserId = currentConversationId.value;
  const container = chatPanelRef.value?.getContainerEl?.() || null;
  const wasNearBottom = msgs.isNearBottom(container);

  const loaded = await msgs.loadConversationMessages(
    token.value,
    convUserId,
    decryptForCurrentUser,
    { silent: true }
  );
  const latest = loaded.length ? loaded[loaded.length - 1] : null;
  if (latest?.created_at) {
    convs.updateConversationLastMessage(convUserId, latest.created_at, messages);
  }

  if (!options.keepScroll || wasNearBottom) {
    nextTick(() => {
      chatPanelRef.value?.scrollToBottom();
    });
  }
}

function onConvPullEnd() {
  convs.handleConvPullEnd(async () => {
    if (!token.value) return;
    await convs.loadConversationsList(
      token.value,
      messages,
      userId.value ? decryptForCurrentUser : undefined
    );
  });
}
function onPullStart(event: TouchEvent | MouseEvent) {
  const container = chatPanelRef.value?.getContainerEl?.() || null;
  msgs.handlePullStart(event, container, currentConversationId.value);
}

async function saveCallLog(otherUserId: number, logText: string) {
  if (!token.value || !userId.value) return;
  const clientMessageId = nextClientId('call');
  let encryptedPayload: E2EEEncryptedPayload | null = null;
  try {
    encryptedPayload = await e2ee.encryptTextMessage(token.value, otherUserId, logText, clientMessageId);
  } catch (err) {
    console.warn('Encryption error for call log, sending plaintext:', err);
  }
  ws.sendWsJson(
    buildWsTextPayload({
      receiverId: otherUserId,
      content: logText,
      clientMessageId,
      encryptedPayload: encryptedPayload ? { ...encryptedPayload } : null,
    })
  );
}

function onStartCall(callType: CallMediaType = 'audio') {
  if (!currentConversation.value) return;
  const c = currentConversation.value;
  call.startCall({
    receiverId: c.user_id,
    username: c.username,
    displayName: c.display_name,
    avatarUrl: c.avatar_url,
    callType,
  });
}

function returnToActiveCallChat() {
  if (!activeCall.value) return;
  const targetId = Number(activeCall.value.user_id);
  const target = findByUserId(conversations.value, targetId) || {
    id: 0,
    user_id: targetId,
    username: activeCall.value.username,
    display_name: activeCall.value.displayName,
    avatar_url: activeCall.value.avatar_url,
  };
  onSelectConversation(target);
}

async function onCopyMessage(msg: Message) {
  msgs.closeMessageContextMenu();
  const text = msg.content || '';
  if (!text.trim()) return;
  const copied = await copyTextToClipboard(text);
  toast.showToast(copied ? 'کپی شد' : 'خطا در کپی پیام', copied ? 'info' : 'error');
}

async function onDeleteMessage(msg: Message) {
  msgs.closeMessageContextMenu();
  if (!msg.id || !currentConversationId.value || !token.value) return;
  const ok = await confirmModal({
    title: 'حذف پیام',
    message: 'آیا از حذف این پیام اطمینان دارید؟',
    confirmText: 'حذف پیام',
    cancelText: 'انصراف',
    variant: 'danger',
  });
  if (!ok) return;
  try {
    await msgs.deleteMessageById(token.value, currentConversationId.value, msg.id);
    convs.syncConversationAfterMessageDelete(currentConversationId.value, msg.id, messages);
    toast.showToast('پیام حذف شد', 'success');
  } catch {
    toast.showToast('خطا در حذف پیام', 'error');
  }
}

function onReplyMessage(msg: Message) {
  msgs.closeMessageContextMenu();
  if (!msg.id) return;
  msgs.setReplyTarget(msg);
  nextTick(() => chatPanelRef.value?.focusInput());
}

async function onToggleReaction(msg: Message, emoji: string) {
  msgs.closeMessageContextMenu();
  if (!msg.id || !token.value) return;
  try {
    await msgs.toggleMessageReaction(token.value, msg.id, emoji);
  } catch {
    toast.showToast('خطا در ثبت واکنش', 'error');
  }
}

function markVisibleConversationRead(convUserId: number, list?: Message[]) {
  if (typeof document !== 'undefined' && document.hidden) return;
  const ids = unreadIncomingIds(list || messages[convUserId] || [], userId.value || 0);
  if (!ids.length) return;
  if (wsConnected.value) {
    for (const msgId of ids) ws.sendWsJson({ type: 'mark_read', message_id: msgId });
  } else if (token.value) {
    // WebSocket down: fall back to HTTP so the sender still sees "read".
    markConversationRead(API_URL, token.value, convUserId).catch(() => {});
  }
}

function onVisibilityChange() {
  if (document.hidden || currentConversationId.value == null) return;
  const container = chatPanelRef.value?.getContainerEl?.() || null;
  if (!container || msgs.isNearBottom(container)) {
    markVisibleConversationRead(Number(currentConversationId.value));
  }
}

function onMessagesScroll(event: Event) {
  if (currentConversationId.value == null) return;
  const container = event.target as HTMLElement | null;
  if (container && msgs.isNearBottom(container)) {
    markVisibleConversationRead(Number(currentConversationId.value));
  }
}

async function onMarkConversationRead(conv: Conversation) {
  convs.closeConversationMenu();
  if (!conv || !token.value) return;
  try {
    await convs.markConversationRead(token.value, conv);
    toast.showToast('همه پیام‌ها خوانده شد', 'success');
  } catch {
    toast.showToast('خطا در به‌روزرسانی وضعیت پیام‌ها', 'error');
  }
}

async function onDeleteConversation(conv: Conversation) {
  convs.closeConversationMenu();
  if (!conv || !conv.id || !token.value) return;
  const ok = await confirmModal({
    title: 'حذف گفتگو',
    message: 'آیا از حذف این گفتگو اطمینان دارید؟ همه پیام‌های آن پاک خواهد شد.',
    confirmText: 'حذف گفتگو',
    cancelText: 'انصراف',
    variant: 'danger',
  });
  if (!ok) return;
  try {
    await convs.deleteSelectedConversation(token.value, conv);
    delete messages[conv.user_id];
    msgs.markConversationUnloaded(conv.user_id);
    toast.showToast('گفتگو حذف شد', 'success');
  } catch {
    toast.showToast('خطا در حذف گفتگو', 'error');
  }
}

async function onSelectNewChatUser(user: SearchUser) {
  showNewChatModal.value = false;
  if (!token.value) return;
  try {
    const created = await convs.startNewConversation(
      token.value,
      user.id,
      user.username,
      user.displayName,
      user.avatarUrl,
      user.isOnline
    );
    await onSelectConversation(created);
  } catch (err) {
    console.error('Error starting conversation:', err);
    toast.showToast('خطا در ایجاد گفتگو', 'error');
  }
}

function closeAllContextMenus() {
  msgs.closeMessageContextMenu();
  convs.closeConversationMenu();
}

function onOpenConversationMenu(anchor: MenuAnchor, conv: Conversation) {
  msgs.closeMessageContextMenu();
  convs.openConversationMenu(anchor, conv);
}

function onOpenMessageMenu(anchor: MenuAnchor, msg: Message) {
  convs.closeConversationMenu();
  msgs.openMessageContextMenu(anchor, msg);
}

useGlobalMenuDismissal(
  () => messageContextMenu.show || conversationMenu.show,
  closeAllContextMenus
);

let isAuthenticating = false;

async function onAuthenticated() {
  if (!token.value || !userId.value || isAuthenticating) return;
  isAuthenticating = true;

  try {
    // 1. Connect WebSocket right away so status updates immediately
    ws.connectWebSocket();

    await Promise.allSettled([
      convs.loadConversationsList(token.value, messages),
      auth.loadMyProfile(),
      call.loadWebRTCConfig(token.value),
      e2ee.ensureE2EEReady(
        token.value,
        userId.value,
        auth.authPassword.value
      ),
    ]);

    if (token.value && userId.value) {
      await convs.hydrateEncryptedConversationPreviews(
        token.value,
        messages,
        decryptForCurrentUser
      );
    }
  } finally {
    isAuthenticating = false;
  }
}

watch(
  () => isAuthed.value,
  async (authed) => {
    if (authed) {
      await onAuthenticated();
      await restoreRouteFromUrl();
    } else {
      resetAuthenticatedState();
    }
  }
);

const pendingAutoAnswerCallerId = ref<number | null>(null);

function handleAutoAnswer(callerId: number | null) {
  if (callerId) {
    pendingAutoAnswerCallerId.value = callerId;
  }
  call.pendingAutoAnswer.value = true;

  if (incomingCall.value) {
    if (!callerId || Number(incomingCall.value.sender_id) === callerId) {
      call.pendingAutoAnswer.value = false;
      pendingAutoAnswerCallerId.value = null;
      call.acceptCall();
    }
  }
}

watch(
  () => incomingCall.value,
  (callVal) => {
    if (callVal && (call.pendingAutoAnswer.value || pendingAutoAnswerCallerId.value !== null)) {
      if (
        !pendingAutoAnswerCallerId.value ||
        Number(callVal.sender_id) === Number(pendingAutoAnswerCallerId.value)
      ) {
        call.pendingAutoAnswer.value = false;
        pendingAutoAnswerCallerId.value = null;
        call.acceptCall();
      }
    }
  }
);

function resetAuthenticatedState() {
  resetNavigation();
  call.endCall({ isInitiator: true });
  ws.closeWebSocket(true);
  leaveCurrentConversation();
  convs.resetConvPullToRefresh();
  conversations.value = [];
  msgs.clearAllMessages();
  msgs.clearReplyTarget();
  e2ee.resetE2EEState();
  pendingAutoAnswerCallerId.value = null;
  isProfileModalOpen.value = false;
  showNewChatModal.value = false;
  searchQuery.value = '';
  updateAppBadge(0);
}

watch(
  () =>
    isAuthed.value
      ? conversations.value.reduce((sum, c) => sum + Number(c.unread_count || 0), 0)
      : 0,
  (total) => {
    updateAppBadge(total);
  },
  { immediate: true }
);

function onLogout() {
  const currentToken = token.value;
  if (currentToken) {
    unsubscribePush(API_URL, currentToken).catch(() => {});
  }
  if (typeof localStorage !== 'undefined') {
    localStorage.removeItem('pushNotificationsEnabled');
  }
  auth.clearAuth();
  resetAuthenticatedState();
  if (typeof window !== 'undefined' && window.location.pathname !== '/') {
    window.history.replaceState({ type: 'home', name: '' }, '', '/');
  }
}

// Lifecycle Hooks
function onPageHide() {
  if (call.activeCall.value || call.outgoingCall.value) {
    call.endCall({ isInitiator: true });
  }
}

onMounted(async () => {
  setUnauthorizedHandler(onLogout);
  window.addEventListener('pointerdown', unlockAudio, { once: true, passive: true });
  window.addEventListener('keydown', unlockAudio, { once: true, passive: true });
  window.addEventListener('popstate', handlePopState);
  window.addEventListener('pagehide', onPageHide);
  document.addEventListener('visibilitychange', onVisibilityChange);
  if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
    navigator.serviceWorker.addEventListener('message', handleServiceWorkerMessage);
  }
  parseLaunchParams();
  await fetchAppVersion();

  if (isAuthed.value) {
    await onAuthenticated();
    await restoreRouteFromUrl();
  }
});

onBeforeUnmount(() => {
  setUnauthorizedHandler(null);
  window.removeEventListener('popstate', handlePopState);
  window.removeEventListener('pagehide', onPageHide);
  document.removeEventListener('visibilitychange', onVisibilityChange);
  if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
    navigator.serviceWorker.removeEventListener('message', handleServiceWorkerMessage);
  }
  msgs.cleanupVoiceRecorder();
  ws.closeWebSocket(true);
});
</script>

<template>
  <div id="app">
    <!-- Unauthenticated Flow -->
    <AuthContainer
      v-if="!isAuthed"
      :app-version="appVersion"
    />

    <!-- Authenticated Messenger Flow -->
    <div class="messenger-wrapper" v-else>
      <div v-if="isOffline || ws.serverOffline.value" class="offline-banner" role="status">
        <span>{{ isOffline ? 'اتصال اینترنت برقرار نیست' : 'ارتباط با سرور قطع است؛ در حال تلاش مجدد...' }}</span>
        <button type="button" class="offline-banner-btn" @click="retryConnection">
          تلاش مجدد
        </button>
      </div>
      <div v-else-if="updateReady" class="update-banner" role="status">
        <span>نسخه جدید برنامه آماده است</span>
        <button type="button" class="update-banner-btn" @click="applyServiceWorkerUpdate">
          به‌روزرسانی
        </button>
      </div>
      <CallManager
        :chat-list-open="chatListOpen"
        :current-conversation-id="currentConversationId"
        @return-to-chat="returnToActiveCallChat"
      />

      <div class="messenger-container">
        <!-- Left Panel: Chat List -->
        <ChatListPanel
          :chat-list-open="chatListOpen"
          :avatar-url="myAvatarUrl"
          :username="username"
          :display-name="profileDisplayName"
          :status-text="userProfileStatusText"
          :loading-conversations="loadingConversations"
          :filtered-conversations="filteredConversations"
          :current-conversation-id="currentConversationId"
          :messages-by-user="messages"
          :conversation-menu="conversationMenu"
          :show-new-chat-modal="showNewChatModal"
          :token="token"
          :pull-to-refresh="convPullToRefresh"
          v-model:search-query="searchQuery"
          @open-profile="openProfileModal"
          @select-conversation="onSelectConversation"
          @open-conversation-menu="onOpenConversationMenu"
          @mark-read-conversation="onMarkConversationRead"
          @delete-conversation="onDeleteConversation"
          @close-conversation-menu="convs.closeConversationMenu"
          @open-new-chat="openNewChatModal"
          @close-new-chat="closeNewChatModal"
          @select-new-chat-user="onSelectNewChatUser"
          @pull-start="convs.handleConvPullStart"
          @pull-move="convs.handleConvPullMove"
          @pull-end="onConvPullEnd"
        />

        <!-- Right Panel: Active Chat -->
        <ChatPanel
          ref="chatPanelRef"
          :chat-list-open="chatListOpen"
          :conversation="currentConversation"
          :current-conversation-id="currentConversationId"
          :loading-messages="loadingMessages"
          :loading-older-messages="loadingOlderMessages"
          :has-more="hasMoreCurrent"
          :messages="currentMessages"
          :my-user-id="userId"
          :message-context-menu="messageContextMenu"
          :pull-to-refresh="pullToRefresh"
          :replying-to="replyingTo"
          v-model:message-text="messageText"
          :recording-voice="recordingVoice"
          :recording-paused="recordingPaused"
          :recording-elapsed-sec="recordingElapsedSec"
          :recording-levels="recordingLevels"
          :voice-preview="voicePreview"
          :pending-attachments="pendingAttachments"
          :max-voice-sec="MAX_VOICE_SEC"
          :uploading-file="uploadingFile"
          :sending-voice="sendingVoice"
          :is-typing="Boolean(currentConversationId && typingUsers[currentConversationId])"
          :call-disabled="callDisabled"
          :first-unread-message-id="firstUnreadMessageId"
          @back="onBackFromChat"
          @start-call="onStartCall('audio')"
          @start-video-call="onStartCall('video')"
          @load-older="onLoadOlder"
          @open-message-menu="onOpenMessageMenu"
          @close-message-menu="msgs.closeMessageContextMenu"
          @copy-message="onCopyMessage"
          @delete-message="onDeleteMessage"
          @reply-message="onReplyMessage"
          @react-message="onToggleReaction"
          @toggle-reaction="onToggleReaction"
          @cancel-reply="msgs.clearReplyTarget"
          @send-message="onSendMessage"
          @typing="onTyping"
          @select-file="(f) => currentConversationId && msgs.stageAttachments([f])"
          @remove-attachment="msgs.removePendingAttachment"
          @cancel-upload="msgs.cancelUpload"
          @toggle-voice="onToggleVoice"
          @toggle-voice-pause="msgs.toggleVoicePause"
          @preview-voice="msgs.stopVoiceRecordingToPreview"
          @send-voice-preview="onSendVoicePreview"
          @discard-voice-preview="msgs.clearVoicePreview"
          @cancel-voice="msgs.cleanupVoiceRecorder"
          @messages-scroll="onMessagesScroll"
          @pull-start="onPullStart"
          @pull-move="msgs.handlePullMove"
          @pull-end="() => msgs.handlePullEnd(() => onRefreshConversation({ keepScroll: false }))"
        />
      </div>

      <!-- Profile & Settings Modal -->
      <ProfileModal
        v-if="hasOpenedProfileModal || isProfileModalOpen"
        :is-open="isProfileModalOpen"
        :app-version="appVersion"
        @close="closeProfileModal"
        @logout="onLogout"
      />
    </div>

    <!-- Global Toast & Confirmation Modal -->
    <ToastNotification />
    <ConfirmModal />
  </div>
</template>

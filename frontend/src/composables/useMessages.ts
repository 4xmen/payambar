import { reactive, ref } from 'vue';
import type { MenuAnchor, Message, PullToRefreshState, VoicePreview } from '../types';
import { API_URL, authHeaders, handleUnauthorized } from '../services/api';
import { useToast } from './useToast';
import {
  buildOfflineFileMessage,
  buildOptimisticTextMessage,
  clearMessageReplyReferences,
  deleteMessage as deleteMessageApi,
  fetchMessages,
  hasMoreMessages as hasMoreHelper,
  removeMessageById as removeMessageByIdHelper,
  toggleReaction as toggleReactionApi,
  updateMessageReactions,
  upsertOfflineFileMessage,
} from '../services/messages';

const messages = reactive<Record<number, Message[]>>({});
const loadedConversations = reactive<Record<number, boolean>>({});
const draftsByUser = reactive<Record<number, string>>({});
const loadingMessages = ref<boolean>(false);
const loadingOlderMessages = ref<boolean>(false);
const replyingTo = ref<Message | null>(null);
const hasMoreMessages = reactive<Record<number, boolean>>({});
const messageText = ref<string>('');
const uploadingFile = ref<boolean>(false);
const recordingVoice = ref<boolean>(false);
const recordingPaused = ref<boolean>(false);
const recordingElapsedSec = ref<number>(0);
const sendingVoice = ref<boolean>(false);
const recordingLevels = ref<number[]>([]);
const voicePreview = ref<VoicePreview | null>(null);
export const MAX_VOICE_SEC = 300;
const MIN_VOICE_SEC = 1;
const LEVEL_BARS = 32;

let levelTimer: any = null;
let audioCtx: AudioContext | null = null;
let wakeLockSentinel: any = null;

let recordingTimer: any = null;
let recordingStream: MediaStream | null = null;
let mediaRecorder: MediaRecorder | null = null;
let recordedChunks: Blob[] = [];

const messageContextMenu = reactive<{
  show: boolean;
  x: number;
  y: number;
  message: Message | null;
}>({
  show: false,
  x: 0,
  y: 0,
  message: null,
});

const pullToRefresh = reactive<PullToRefreshState>({
  startY: 0,
  currentY: 0,
  pulling: false,
  refreshing: false,
  threshold: 80,
  ready: false,
});

export function useMessages() {
  function getMessagesForUser(userId: number | null): Message[] {
    if (!userId) return [];
    return messages[userId] || [];
  }

  async function loadConversationMessages(
    token: string,
    convUserId: number,
    decryptFn?: (messages: Message[]) => Promise<Message[]>,
    options?: { silent?: boolean }
  ): Promise<Message[]> {
    const showLoader = !options?.silent && !loadedConversations[convUserId];
    if (showLoader) {
      loadingMessages.value = true;
    }
    try {
      const res = await fetchMessages(API_URL, token, {
        userId: convUserId,
        limit: 50,
      });
      if (!res.ok) {
        if (res.status === 401) {
          handleUnauthorized();
        }
        return messages[convUserId] || [];
      }
      const data = await res.json();
      const rawMessages: Message[] = data.messages || [];
      const decrypted = decryptFn ? await decryptFn(rawMessages) : rawMessages;
      messages[convUserId] = decrypted;
      loadedConversations[convUserId] = true;
      hasMoreMessages[convUserId] = hasMoreHelper(rawMessages);
      return decrypted;
    } catch (err) {
      console.error('Failed to load messages:', err);
      return messages[convUserId] || [];
    } finally {
      if (showLoader) {
        loadingMessages.value = false;
      }
    }
  }

  async function loadOlderMessages(
    token: string,
    convUserId: number,
    decryptFn?: (messages: Message[]) => Promise<Message[]>
  ): Promise<Message[]> {
    if (loadingOlderMessages.value) return [];
    const currentList = messages[convUserId] || [];
    if (currentList.length === 0) return [];

    loadingOlderMessages.value = true;
    try {
      const offset = currentList.length;
      const res = await fetchMessages(API_URL, token, {
        userId: convUserId,
        limit: 50,
        offset,
      });
      if (!res.ok) {
        if (res.status === 401) {
          handleUnauthorized();
        }
        return [];
      }

      const data = await res.json();
      const rawMessages: Message[] = data.messages || [];
      const olderDecrypted = decryptFn ? await decryptFn(rawMessages) : rawMessages;

      if (olderDecrypted.length > 0) {
        messages[convUserId] = [...olderDecrypted, ...currentList];
      }
      hasMoreMessages[convUserId] = hasMoreHelper(rawMessages);
      return olderDecrypted;
    } catch (err) {
      console.error('Error loading older messages:', err);
      return [];
    } finally {
      loadingOlderMessages.value = false;
    }
  }

  function sendTextMessageOptimistic({
    myUserId,
    receiverId,
    content,
    clientMessageId,
    replyToId,
  }: {
    myUserId: number;
    receiverId: number;
    content: string;
    clientMessageId: string;
    replyToId?: number | null;
  }): Message {
    const msg = buildOptimisticTextMessage({
      userId: myUserId,
      receiverId,
      content,
      clientMessageId,
      replyToId,
    });
    if (!messages[receiverId]) {
      messages[receiverId] = [];
    }
    messages[receiverId].push(msg);
    return msg;
  }

  async function uploadFileMessage({
    token,
    receiverId,
    myUserId,
    file,
    isWsOpen,
    replyToId,
    voiceDurationSec,
    onOptimisticAdded,
  }: {
    token: string;
    receiverId: number;
    myUserId: number;
    file: File;
    isWsOpen: boolean;
    replyToId?: number | null;
    voiceDurationSec?: number;
    onOptimisticAdded?: () => void;
  }): Promise<Message | null> {
    uploadingFile.value = true;
    const isAudio = file.type.startsWith('audio/') || file.name.startsWith('voice-');
    let optimisticClientId = '';
    let localPreviewUrl = '';
    if (isAudio && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
      optimisticClientId = `voice-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      localPreviewUrl = URL.createObjectURL(file);
      if (!messages[receiverId]) {
        messages[receiverId] = [];
      }
      messages[receiverId].push({
        id: null,
        client_message_id: optimisticClientId,
        sender_id: myUserId,
        receiver_id: receiverId,
        content: `📎 ${file.name}`,
        file_name: file.name,
        file_url: localPreviewUrl,
        file_content_type: file.type || 'audio/webm',
        voice_duration: voiceDurationSec,
        status: 'sending',
        created_at: new Date().toISOString(),
        ...(replyToId ? { reply_to_id: replyToId } : {}),
      });
      onOptimisticAdded?.();
    }

    const formData = new FormData();
    formData.append('file', file);
    formData.append('receiver_id', String(receiverId));
    if (replyToId) {
      formData.append('reply_to_id', String(replyToId));
    }

    try {
      const res = await fetch(`${API_URL}/upload`, {
        method: 'POST',
        headers: authHeaders(token),
        body: formData,
      });
      if (!res.ok) {
        if (res.status === 401) {
          handleUnauthorized();
        }
        throw new Error('Upload failed');
      }
      const data = await res.json();
      const messageID = Number(data.message_id);

      if (optimisticClientId && messages[receiverId]) {
        const list = messages[receiverId];
        const optIdx = list.findIndex((m) => m.client_message_id === optimisticClientId);
        const wsIdx = list.findIndex((m) => Number(m.id) === messageID);
        if (wsIdx >= 0) {
          if (voiceDurationSec && !list[wsIdx].voice_duration) {
            list[wsIdx].voice_duration = voiceDurationSec;
          }
          if (optIdx >= 0) {
            list.splice(optIdx, 1);
          }
        } else if (optIdx >= 0) {
          list[optIdx] = {
            ...list[optIdx],
            id: messageID,
            status: 'sent',
            file_name: data.file_name,
            file_url: data.file_url,
            file_content_type: data.file_content_type || file.type || '',
            voice_duration: voiceDurationSec,
          };
        }
      }

      if (!isWsOpen && !optimisticClientId) {
        const createdAt = new Date().toISOString();
        const msg = buildOfflineFileMessage({
          messageId: messageID,
          userId: myUserId,
          receiverId,
          fileName: data.file_name,
          fileUrl: data.file_url,
          fileContentType: data.file_content_type || file.type || '',
          createdAt,
        });
        if (replyToId) msg.reply_to_id = replyToId;
        upsertOfflineFileMessage(messages, receiverId, msg);
        return msg;
      }
      return optimisticClientId
        ? messages[receiverId]?.find((m) => Number(m.id) === messageID) || null
        : null;
    } catch (err) {
      if (optimisticClientId && messages[receiverId]) {
        const list = messages[receiverId];
        const optIdx = list.findIndex((m) => m.client_message_id === optimisticClientId);
        if (optIdx >= 0) {
          list.splice(optIdx, 1);
        }
      }
      console.error('File upload error:', err);
      useToast().showToast('خطا در بارگذاری فایل', 'error');
      return null;
    } finally {
      if (localPreviewUrl && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
        URL.revokeObjectURL(localPreviewUrl);
      }
      uploadingFile.value = false;
    }
  }

  function releaseWakeLock() {
    if (wakeLockSentinel) {
      wakeLockSentinel.release?.().catch(() => {});
      wakeLockSentinel = null;
    }
  }

  async function requestWakeLock() {
    try {
      const wl = (navigator as any)?.wakeLock;
      if (wl && typeof wl.request === 'function') {
        wakeLockSentinel = await wl.request('screen');
      }
    } catch {
    }
  }

  function clearVoicePreview() {
    if (voicePreview.value?.url && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
      URL.revokeObjectURL(voicePreview.value.url);
    }
    voicePreview.value = null;
  }

  function stopLevelMeter() {
    if (levelTimer) {
      clearInterval(levelTimer);
      levelTimer = null;
    }
    if (audioCtx) {
      audioCtx.close().catch(() => {});
      audioCtx = null;
    }
    recordingLevels.value = [];
  }

  function startLevelMeter(stream: MediaStream) {
    try {
      const Ctx = window.AudioContext || (window as any).webkitAudioContext;
      if (!Ctx) return;
      audioCtx = new Ctx();
      const analyser = audioCtx.createAnalyser();
      analyser.fftSize = 256;
      audioCtx.createMediaStreamSource(stream).connect(analyser);
      const data = new Uint8Array(analyser.fftSize);
      recordingLevels.value = new Array(LEVEL_BARS).fill(0.05);
      levelTimer = setInterval(() => {
        if (recordingPaused.value) return;
        analyser.getByteTimeDomainData(data);
        let peak = 0;
        for (let i = 0; i < data.length; i++) {
          peak = Math.max(peak, Math.abs(data[i] - 128) / 128);
        }
        const level = Math.min(1, Math.max(0.05, peak * 1.8));
        recordingLevels.value = [...recordingLevels.value.slice(1), level];
      }, 70);
    } catch {
    }
  }

  function cleanupVoiceRecorder(options?: { keepPreview?: boolean }) {
    stopLevelMeter();
    releaseWakeLock();
    if (recordingTimer) {
      clearInterval(recordingTimer);
      recordingTimer = null;
    }
    if (mediaRecorder) {
      mediaRecorder.ondataavailable = null;
      mediaRecorder.onstop = null;
      mediaRecorder = null;
    }
    if (recordingStream) {
      recordingStream.getTracks().forEach((track) => track.stop());
      recordingStream = null;
    }
    recordedChunks = [];
    recordingVoice.value = false;
    recordingPaused.value = false;
    recordingElapsedSec.value = 0;
    if (!options?.keepPreview) {
      clearVoicePreview();
    }
  }

  function buildRecordedAudioFile(chunks: Blob[], mimeType: string): { blob: Blob; file: File } {
    const blob = new Blob(chunks, { type: mimeType });
    const extension = mimeType.includes('ogg')
      ? 'ogg'
      : mimeType.includes('mp4') || mimeType.includes('m4a')
        ? 'm4a'
        : 'webm';
    const file = new File([blob], `voice-${Date.now()}.${extension}`, { type: mimeType });
    return { blob, file };
  }

  async function startVoiceRecording(): Promise<boolean> {
    clearVoicePreview();
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const preferredType =
        typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
          ? 'audio/webm;codecs=opus'
          : typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported('audio/webm')
            ? 'audio/webm'
            : '';

      const recorder = preferredType
        ? new MediaRecorder(stream, { mimeType: preferredType })
        : new MediaRecorder(stream);

      recordedChunks = [];
      recordingStream = stream;
      mediaRecorder = recorder;
      recordingVoice.value = true;
      recordingPaused.value = false;
      recordingElapsedSec.value = 0;

      recorder.ondataavailable = (event) => {
        if (event.data && event.data.size > 0) {
          recordedChunks.push(event.data);
        }
      };

      startLevelMeter(stream);
      requestWakeLock();
      recorder.start(250);
      recordingTimer = setInterval(() => {
        if (!recordingPaused.value) {
          recordingElapsedSec.value += 1;
        }
      }, 1000);
      return true;
    } catch (err) {
      console.error('Voice recording error:', err);
      const denied = (err as DOMException)?.name === 'NotAllowedError';
      useToast().showToast(
        denied ? 'دسترسی به میکروفون مسدود است؛ آن را در تنظیمات مرورگر فعال کنید' : 'میکروفونی یافت نشد',
        'error'
      );
      cleanupVoiceRecorder();
      return false;
    }
  }

  function toggleVoicePause() {
    if (!mediaRecorder || mediaRecorder.state === 'inactive') return;
    if (mediaRecorder.state === 'recording' && typeof mediaRecorder.pause === 'function') {
      mediaRecorder.pause();
      recordingPaused.value = true;
    } else if (mediaRecorder.state === 'paused' && typeof mediaRecorder.resume === 'function') {
      mediaRecorder.resume();
      recordingPaused.value = false;
    }
  }

  function stopVoiceRecordingToPreview() {
    if (!mediaRecorder || mediaRecorder.state === 'inactive') return;
    if (recordingElapsedSec.value < MIN_VOICE_SEC) {
      cleanupVoiceRecorder();
      useToast().showToast('پیام صوتی بسیار کوتاه است', 'error');
      return;
    }
    const durationSec = recordingElapsedSec.value;
    if (recordingTimer) {
      clearInterval(recordingTimer);
      recordingTimer = null;
    }
    recordingVoice.value = false;
    recordingPaused.value = false;

    mediaRecorder.onstop = () => {
      const mimeType = mediaRecorder?.mimeType || 'audio/webm';
      const { blob, file } = buildRecordedAudioFile(recordedChunks, mimeType);
      cleanupVoiceRecorder({ keepPreview: true });
      if (blob.size === 0) return;
      const url = URL.createObjectURL(blob);
      voicePreview.value = { url, file, durationSec };
    };

    mediaRecorder.stop();
  }

  async function sendVoicePreview(
    onAudioFileReady: (file: File, durationSec: number) => Promise<void>
  ) {
    const preview = voicePreview.value;
    if (!preview) return;
    const { file, durationSec } = preview;
    clearVoicePreview();
    sendingVoice.value = true;
    try {
      await onAudioFileReady(file, durationSec);
    } finally {
      sendingVoice.value = false;
    }
  }

  function stopVoiceRecordingAndSend(
    onAudioFileReady: (file: File, durationSec: number) => Promise<void>,
    options?: { silentShort?: boolean }
  ) {
    if (!mediaRecorder || mediaRecorder.state === 'inactive') return;
    if (recordingElapsedSec.value < MIN_VOICE_SEC) {
      cleanupVoiceRecorder();
      if (!options?.silentShort) {
        useToast().showToast('پیام صوتی بسیار کوتاه است', 'error');
      }
      return;
    }
    const durationSec = recordingElapsedSec.value;
    if (recordingTimer) {
      clearInterval(recordingTimer);
      recordingTimer = null;
    }
    recordingVoice.value = false;
    recordingPaused.value = false;

    mediaRecorder.onstop = async () => {
      const mimeType = mediaRecorder?.mimeType || 'audio/webm';
      const { blob, file } = buildRecordedAudioFile(recordedChunks, mimeType);
      cleanupVoiceRecorder();

      if (blob.size === 0) return;
      sendingVoice.value = true;
      try {
        await onAudioFileReady(file, durationSec);
      } finally {
        sendingVoice.value = false;
      }
    };

    mediaRecorder.stop();
  }

  async function deleteMessageById(
    token: string,
    convUserId: number,
    messageId: number
  ): Promise<boolean> {
    const res = await deleteMessageApi(API_URL, token, messageId);
    if (!res.ok) throw new Error('Delete failed');
    removeMessageByIdHelper(messages, convUserId, messageId);
    clearMessageReplyReferences(messages, messageId);
    if (replyingTo.value?.id === messageId) {
      replyingTo.value = null;
    }
    return true;
  }

  function setReplyTarget(msg: Message | null) {
    if (!msg || !msg.id) return;
    replyingTo.value = msg;
  }

  function clearReplyTarget() {
    replyingTo.value = null;
  }

  async function toggleMessageReaction(
    token: string,
    messageId: number,
    emoji: string
  ): Promise<void> {
    const res = await toggleReactionApi(API_URL, token, messageId, emoji);
    if (!res.ok) {
      if (res.status === 401) {
        handleUnauthorized();
      }
      throw new Error('Failed to toggle reaction');
    }
    const data = await res.json();
    updateMessageReactions(messages, messageId, data.reactions || []);
  }

  function openMessageContextMenu(anchor: MenuAnchor, msg: Message) {
    messageContextMenu.show = true;
    messageContextMenu.x = anchor.x;
    messageContextMenu.y = anchor.y;
    messageContextMenu.message = msg;
  }

  function closeMessageContextMenu() {
    messageContextMenu.show = false;
    messageContextMenu.message = null;
  }

  function getPullBottomAllowance(el: HTMLElement | null): number {
    if (!el || typeof window === 'undefined') return 12;
    const style = window.getComputedStyle(el);
    const paddingBottom = parseFloat(style.paddingBottom) || 0;
    return paddingBottom + 24;
  }

  function isNearBottom(el: HTMLElement | null): boolean {
    if (!el) return false;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    const allowance = getPullBottomAllowance(el);
    return distanceFromBottom <= allowance + 160;
  }

  function isAtBottom(el: HTMLElement | null): boolean {
    if (!el) return false;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    return distanceFromBottom <= 8;
  }

  function resetPullToRefresh() {
    pullToRefresh.pulling = false;
    pullToRefresh.refreshing = false;
    pullToRefresh.ready = false;
    pullToRefresh.startY = 0;
    pullToRefresh.currentY = 0;
  }

  function markConversationUnloaded(convUserId: number) {
    delete loadedConversations[convUserId];
  }

  function handlePullStart(
    event: TouchEvent | MouseEvent,
    containerEl: HTMLElement | null,
    currentConversationId: number | null
  ) {
    if (!currentConversationId || pullToRefresh.refreshing) return;
    if (!isAtBottom(containerEl)) return;
    pullToRefresh.ready = true;

    const touch = 'touches' in event && event.touches ? event.touches[0] : (event as MouseEvent);
    pullToRefresh.startY = touch.clientY;
    pullToRefresh.pulling = true;
  }

  function handlePullMove(event: TouchEvent | MouseEvent) {
    if (!pullToRefresh.pulling || pullToRefresh.refreshing) return;

    const touch = 'touches' in event && event.touches ? event.touches[0] : (event as MouseEvent);
    const deltaY = touch.clientY - pullToRefresh.startY;

    if (deltaY < 0) {
      const magnitude = Math.abs(deltaY);
      pullToRefresh.currentY = Math.min(magnitude, pullToRefresh.threshold * 1.5);
      if (magnitude > 10 && event.cancelable) {
        event.preventDefault();
      }
    } else {
      pullToRefresh.currentY = 0;
    }
  }

  async function handlePullEnd(onRefresh: () => Promise<void>) {
    if (!pullToRefresh.pulling) return;

    const shouldRefresh = pullToRefresh.currentY >= pullToRefresh.threshold;
    pullToRefresh.pulling = false;
    pullToRefresh.startY = 0;

    if (shouldRefresh) {
      pullToRefresh.refreshing = true;
      try {
        await onRefresh();
      } finally {
        pullToRefresh.refreshing = false;
        pullToRefresh.currentY = 0;
        pullToRefresh.ready = false;
      }
    } else {
      pullToRefresh.currentY = 0;
      pullToRefresh.ready = false;
    }
  }

  function clearAllMessages() {
    Object.keys(messages).forEach((key) => {
      delete messages[Number(key)];
    });
    Object.keys(loadedConversations).forEach((key) => {
      delete loadedConversations[Number(key)];
    });
    Object.keys(draftsByUser).forEach((key) => {
      delete draftsByUser[Number(key)];
    });
    Object.keys(hasMoreMessages).forEach((key) => {
      delete hasMoreMessages[Number(key)];
    });
    closeMessageContextMenu();
    cleanupVoiceRecorder();
    replyingTo.value = null;
    messageText.value = '';
    loadingMessages.value = false;
    loadingOlderMessages.value = false;
    resetPullToRefresh();
  }

  return {
    messages,
    draftsByUser,
    loadingMessages,
    loadingOlderMessages,
    replyingTo,
    hasMoreMessages,
    messageText,
    uploadingFile,
    recordingVoice,
    recordingPaused,
    recordingElapsedSec,
    recordingLevels,
    sendingVoice,
    voicePreview,
    messageContextMenu,
    pullToRefresh,
    clearAllMessages,
    getMessagesForUser,
    loadConversationMessages,
    loadOlderMessages,
    sendTextMessageOptimistic,
    uploadFileMessage,
    startVoiceRecording,
    toggleVoicePause,
    stopVoiceRecordingToPreview,
    sendVoicePreview,
    clearVoicePreview,
    stopVoiceRecordingAndSend,
    cleanupVoiceRecorder,
    deleteMessageById,
    setReplyTarget,
    clearReplyTarget,
    toggleMessageReaction,
    openMessageContextMenu,
    closeMessageContextMenu,
    handlePullStart,
    handlePullMove,
    handlePullEnd,
    resetPullToRefresh,
    markConversationUnloaded,
    isNearBottom,
  };
}

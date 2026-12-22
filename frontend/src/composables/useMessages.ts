import { reactive, ref } from 'vue';
import type { MenuAnchor, Message, PendingAttachment, PullToRefreshState, VoicePreview } from '../types';
import { API_URL, authHeaders, handleUnauthorized } from '../services/api';
import { formatFileSize } from '../services/funcs';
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
const pendingAttachments = ref<PendingAttachment[]>([]);
const maxUploadSizeBytes = ref<number>(10 * 1024 * 1024);
const activeUploadAborts = new Map<string, () => void>();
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

  function setMaxUploadSize(bytes: number) {
    if (Number.isFinite(bytes) && bytes > 0) {
      maxUploadSizeBytes.value = bytes;
    }
  }

  function revokeObjectUrl(url: string) {
    if (url && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
      URL.revokeObjectURL(url);
    }
  }

  function stageAttachments(files: File[]) {
    const toast = useToast();
    for (const file of files) {
      if (!file) continue;
      if (file.size === 0) {
        toast.showToast('فایل خالی قابل ارسال نیست', 'error');
        continue;
      }
      if (file.size > maxUploadSizeBytes.value) {
        toast.showToast(
          `حجم «${file.name}» بیشتر از حد مجاز (${formatFileSize(maxUploadSizeBytes.value)}) است`,
          'error',
          4000
        );
        continue;
      }
      if (pendingAttachments.value.length >= 10) {
        toast.showToast('حداکثر ۱۰ فایل هم‌زمان قابل انتخاب است', 'warning');
        break;
      }
      const type = (file.type || '').toLowerCase();
      const name = (file.name || '').toLowerCase();
      const isImage = type.startsWith('image/') || /\.(png|jpe?g|gif|webp|bmp|svg)$/.test(name);
      const isVideo = type.startsWith('video/') || /\.(mp4|webm|mov|m4v|mkv)$/.test(name);
      const previewUrl =
        (isImage || isVideo) && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function'
          ? URL.createObjectURL(file)
          : '';
      pendingAttachments.value.push({
        id: `att-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        file,
        previewUrl,
        isImage,
        isVideo,
      });
    }
  }

  function removePendingAttachment(id: string) {
    const idx = pendingAttachments.value.findIndex((item) => item.id === id);
    if (idx >= 0) {
      revokeObjectUrl(pendingAttachments.value[idx].previewUrl);
      pendingAttachments.value.splice(idx, 1);
    }
  }

  function clearPendingAttachments() {
    for (const item of pendingAttachments.value) {
      revokeObjectUrl(item.previewUrl);
    }
    pendingAttachments.value = [];
  }

  function cancelUpload(clientMessageId: string) {
    const abortFn = activeUploadAborts.get(clientMessageId);
    if (abortFn) {
      abortFn();
    }
  }

  function sendUploadRequest(
    token: string,
    formData: FormData,
    clientMessageId: string,
    onProgress: (pct: number) => void
  ): Promise<any> {
    if (typeof XMLHttpRequest === 'undefined') {
      return fetch(`${API_URL}/upload`, {
        method: 'POST',
        headers: authHeaders(token),
        body: formData,
      }).then(async (res) => {
        if (!res.ok) {
          if (res.status === 401) handleUnauthorized();
          const errBody = await res.json().catch(() => ({}));
          throw new Error(errBody.error || 'Upload failed');
        }
        return res.json();
      });
    }

    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', `${API_URL}/upload`);
      const headers = authHeaders(token);
      Object.entries(headers).forEach(([k, v]) => {
        xhr.setRequestHeader(k, v);
      });

      activeUploadAborts.set(clientMessageId, () => {
        xhr.abort();
      });

      xhr.upload.onprogress = (ev) => {
        if (ev.lengthComputable && ev.total > 0) {
          onProgress(Math.min(99, Math.round((ev.loaded / ev.total) * 100)));
        }
      };

      xhr.onload = () => {
        activeUploadAborts.delete(clientMessageId);
        if (xhr.status >= 200 && xhr.status < 300) {
          try {
            resolve(JSON.parse(xhr.responseText || '{}'));
          } catch {
            resolve({});
          }
          return;
        }
        if (xhr.status === 401) {
          handleUnauthorized();
        }
        let message = 'Upload failed';
        try {
          const parsed = JSON.parse(xhr.responseText || '{}');
          if (parsed?.error) message = parsed.error;
        } catch {
        }
        reject(new Error(message));
      };

      xhr.onerror = () => {
        activeUploadAborts.delete(clientMessageId);
        reject(new Error('Upload failed'));
      };

      xhr.onabort = () => {
        activeUploadAborts.delete(clientMessageId);
        const abortErr = new Error('Upload cancelled');
        abortErr.name = 'AbortError';
        reject(abortErr);
      };

      xhr.send(formData);
    });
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
    if (file.size === 0) {
      useToast().showToast('فایل خالی قابل ارسال نیست', 'error');
      return null;
    }
    if (file.size > maxUploadSizeBytes.value) {
      useToast().showToast(
        `حجم «${file.name}» بیشتر از حد مجاز (${formatFileSize(maxUploadSizeBytes.value)}) است`,
        'error',
        4000
      );
      return null;
    }

    uploadingFile.value = true;
    const isPreviewable =
      file.type.startsWith('audio/') ||
      file.type.startsWith('image/') ||
      file.type.startsWith('video/') ||
      file.name.startsWith('voice-');
    const optimisticClientId = `upload-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    let localPreviewUrl = '';
    if (isPreviewable && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
      localPreviewUrl = URL.createObjectURL(file);
    }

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
      file_url: localPreviewUrl || '#pending-upload',
      file_content_type: file.type || 'application/octet-stream',
      file_size: file.size,
      upload_progress: 0,
      voice_duration: voiceDurationSec,
      status: 'sending',
      created_at: new Date().toISOString(),
      ...(replyToId ? { reply_to_id: replyToId } : {}),
    });
    onOptimisticAdded?.();

    const formData = new FormData();
    formData.append('file', file);
    formData.append('receiver_id', String(receiverId));
    formData.append('client_message_id', optimisticClientId);
    if (replyToId) {
      formData.append('reply_to_id', String(replyToId));
    }

    try {
      const data = await sendUploadRequest(token, formData, optimisticClientId, (pct) => {
        const list = messages[receiverId];
        const target = list?.find((m) => m.client_message_id === optimisticClientId);
        if (target) {
          target.upload_progress = pct;
        }
      });
      const messageID = Number(data.message_id);

      const list = messages[receiverId];
      if (list) {
        const optIdx = list.findIndex((m) => m.client_message_id === optimisticClientId);
        const wsIdx = list.findIndex((m) => Number(m.id) === messageID);
        if (wsIdx >= 0) {
          list[wsIdx].upload_progress = undefined;
          if (voiceDurationSec && !list[wsIdx].voice_duration) {
            list[wsIdx].voice_duration = voiceDurationSec;
          }
          if (Number(data.file_size) > 0) {
            list[wsIdx].file_size = Number(data.file_size);
          } else if (!list[wsIdx].file_size && file.size > 0) {
            list[wsIdx].file_size = file.size;
          }
          if (optIdx >= 0 && optIdx !== wsIdx) {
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
            file_size: Number(data.file_size) || file.size,
            upload_progress: undefined,
            voice_duration: voiceDurationSec,
          };
        }
      }

      if (!isWsOpen && !messages[receiverId]?.some((m) => Number(m.id) === messageID)) {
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
        msg.file_size = Number(data.file_size) || file.size;
        if (replyToId) msg.reply_to_id = replyToId;
        upsertOfflineFileMessage(messages, receiverId, msg);
        return msg;
      }
      return messages[receiverId]?.find((m) => Number(m.id) === messageID) || null;
    } catch (err: any) {
      const list = messages[receiverId];
      if (list) {
        const optIdx = list.findIndex((m) => m.client_message_id === optimisticClientId);
        if (optIdx >= 0) {
          list.splice(optIdx, 1);
        }
      }
      if (err?.name !== 'AbortError') {
        console.error('File upload error:', err);
        const errMsg = err?.message && err.message !== 'Upload failed' ? err.message : 'خطا در بارگذاری فایل';
        useToast().showToast(errMsg, 'error');
      }
      return null;
    } finally {
      revokeObjectUrl(localPreviewUrl);
      uploadingFile.value = activeUploadAborts.size > 0;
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
    } else if (deltaY > 12) {
      pullToRefresh.pulling = false;
      pullToRefresh.currentY = 0;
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
    clearPendingAttachments();
    activeUploadAborts.forEach((abortFn) => abortFn());
    activeUploadAborts.clear();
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
    pendingAttachments,
    maxUploadSizeBytes,
    setMaxUploadSize,
    stageAttachments,
    removePendingAttachment,
    clearPendingAttachments,
    cancelUpload,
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

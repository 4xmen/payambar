<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type { Conversation, MenuAnchor, Message, PendingAttachment, PullToRefreshState, VoicePreview } from '../../types';
import ChatHeader from './ChatHeader.vue';
import MessagesContainer from './MessagesContainer.vue';
import MessageContextMenu from './MessageContextMenu.vue';
import MessageInputArea from './MessageInputArea.vue';

const messageText = defineModel<string>('messageText', { default: '' });

const props = defineProps<{
  chatListOpen: boolean;
  conversation: Conversation | null;
  currentConversationId: number | null;
  loadingMessages: boolean;
  loadingOlderMessages: boolean;
  hasMore: boolean;
  messages: Message[];
  myUserId: number | null;
  messageContextMenu: {
    show: boolean;
    x: number;
    y: number;
    message: Message | null;
  };
  pullToRefresh: PullToRefreshState;
  recordingVoice: boolean;
  recordingPaused?: boolean;
  recordingElapsedSec: number;
  recordingLevels?: number[];
  voicePreview?: VoicePreview | null;
  pendingAttachments?: PendingAttachment[];
  maxVoiceSec?: number;
  uploadingFile: boolean;
  sendingVoice: boolean;
  replyingTo?: Message | null;
  isTyping?: boolean;
  callDisabled?: boolean;
  firstUnreadMessageId?: number | null;
}>();

const emit = defineEmits<{
  (e: 'back'): void;
  (e: 'start-call'): void;
  (e: 'start-video-call'): void;
  (e: 'load-older'): void;
  (e: 'open-message-menu', anchor: MenuAnchor, msg: Message): void;
  (e: 'close-message-menu'): void;
  (e: 'copy-message', msg: Message): void;
  (e: 'delete-message', msg: Message): void;
  (e: 'reply-message', msg: Message): void;
  (e: 'react-message', msg: Message, emoji: string): void;
  (e: 'toggle-reaction', msg: Message, emoji: string): void;
  (e: 'cancel-reply'): void;
  (e: 'send-message'): void;
  (e: 'typing'): void;
  (e: 'select-file', file: File): void;
  (e: 'remove-attachment', id: string): void;
  (e: 'cancel-upload', clientMessageId: string): void;
  (e: 'toggle-voice', options?: { silentShort?: boolean }): void;
  (e: 'toggle-voice-pause'): void;
  (e: 'preview-voice'): void;
  (e: 'send-voice-preview'): void;
  (e: 'discard-voice-preview'): void;
  (e: 'cancel-voice'): void;
  (e: 'messages-scroll', event: Event): void;
  (e: 'pull-start', event: TouchEvent | MouseEvent): void;
  (e: 'pull-move', event: TouchEvent | MouseEvent): void;
  (e: 'pull-end'): void;
}>();

const messagesContainerRef = ref<InstanceType<typeof MessagesContainer> | null>(null);
const inputAreaRef = ref<InstanceType<typeof MessageInputArea> | null>(null);
const showScrollBottom = ref<boolean>(false);
const unreadBelowCount = ref<number>(0);
const previewImageUrl = ref<string | null>(null);
const isDraggingFile = ref<boolean>(false);
const inputAreaHeight = ref<number>(0);
let dragDepth = 0;
let isPinnedToBottom = true;
let lastContainerClientHeight = 0;
let lastContainerScrollHeight = 0;
let inputResizeObserver: ResizeObserver | null = null;
let containerResizeObserver: ResizeObserver | null = null;
let contentResizeObserver: ResizeObserver | null = null;

const chatPanelStyle = computed(() =>
  inputAreaHeight.value > 0 ? { '--input-area-offset': `${inputAreaHeight.value}px` } : undefined
);

function syncContainerMetrics(el: HTMLElement) {
  lastContainerClientHeight = el.clientHeight;
  lastContainerScrollHeight = el.scrollHeight;
}

function isContainerNearBottom(el: HTMLElement): boolean {
  return el.scrollHeight - el.scrollTop - el.clientHeight <= 80;
}

function keepBottomOnResize() {
  const el = getContainerEl();
  if (!el) return;
  if (isPinnedToBottom && !props.loadingOlderMessages && !props.loadingMessages) {
    scrollToBottom();
    return;
  }
  syncContainerMetrics(el);
  const distanceToBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
  showScrollBottom.value = distanceToBottom > 220;
  if (!showScrollBottom.value) {
    unreadBelowCount.value = 0;
  }
}

onMounted(() => {
  const el = (inputAreaRef.value as any)?.$el as HTMLElement | undefined;
  if (el && typeof ResizeObserver !== 'undefined') {
    const syncHeight = () => {
      const h = el.getBoundingClientRect().height;
      if (h > 0) inputAreaHeight.value = Math.round(h);
    };
    syncHeight();
    inputResizeObserver = new ResizeObserver(syncHeight);
    inputResizeObserver.observe(el);
  }

  const containerEl = getContainerEl();
  if (containerEl && typeof ResizeObserver !== 'undefined') {
    syncContainerMetrics(containerEl);
    containerResizeObserver = new ResizeObserver(() => keepBottomOnResize());
    containerResizeObserver.observe(containerEl);
  }

  if (typeof window !== 'undefined') {
    window.visualViewport?.addEventListener('resize', keepBottomOnResize);
  }
});

watch(
  () => messagesContainerRef.value?.contentRef,
  (contentEl) => {
    contentResizeObserver?.disconnect();
    contentResizeObserver = null;
    if (contentEl && typeof ResizeObserver !== 'undefined') {
      contentResizeObserver = new ResizeObserver(() => keepBottomOnResize());
      contentResizeObserver.observe(contentEl);
    }
  },
  { immediate: true, flush: 'post' }
);

function hasDraggedFiles(event: DragEvent): boolean {
  return Boolean(event.dataTransfer?.types?.includes('Files'));
}

function onPanelDragEnter(event: DragEvent) {
  if (!props.currentConversationId || !hasDraggedFiles(event)) return;
  event.preventDefault();
  dragDepth += 1;
  isDraggingFile.value = true;
}

function onPanelDragOver(event: DragEvent) {
  if (!props.currentConversationId || !hasDraggedFiles(event)) return;
  event.preventDefault();
}

function onPanelDragLeave(event: DragEvent) {
  if (!props.currentConversationId || !isDraggingFile.value) return;
  event.preventDefault();
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) {
    isDraggingFile.value = false;
  }
}

function onPanelDrop(event: DragEvent) {
  if (!props.currentConversationId) return;
  event.preventDefault();
  dragDepth = 0;
  isDraggingFile.value = false;
  const files = event.dataTransfer?.files;
  if (files && files.length > 0) {
    for (let i = 0; i < files.length; i++) {
      emit('select-file', files[i]);
    }
  }
}

function closeImagePreview() {
  previewImageUrl.value = null;
}

function onPreviewKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape') {
    closeImagePreview();
  }
}

watch(previewImageUrl, (newVal) => {
  if (newVal) {
    window.addEventListener('keydown', onPreviewKeydown);
  } else {
    window.removeEventListener('keydown', onPreviewKeydown);
  }
});

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onPreviewKeydown);
  if (typeof window !== 'undefined') {
    window.visualViewport?.removeEventListener('resize', keepBottomOnResize);
  }
  inputResizeObserver?.disconnect();
  inputResizeObserver = null;
  containerResizeObserver?.disconnect();
  containerResizeObserver = null;
  contentResizeObserver?.disconnect();
  contentResizeObserver = null;
});

function scrollToBottom() {
  const el = messagesContainerRef.value?.containerRef;
  if (el) {
    el.scrollTop = el.scrollHeight;
    isPinnedToBottom = true;
    showScrollBottom.value = false;
    unreadBelowCount.value = 0;
    syncContainerMetrics(el);
  }
}

function scrollToBottomSmooth() {
  const el = messagesContainerRef.value?.containerRef;
  if (el) {
    isPinnedToBottom = true;
    el.scrollTo({
      top: el.scrollHeight,
      behavior: 'smooth',
    });
    showScrollBottom.value = false;
    unreadBelowCount.value = 0;
    syncContainerMetrics(el);
  }
}

function handleMessagesScroll(event: Event) {
  emit('messages-scroll', event);
  const container = event.target as HTMLElement;
  if (container) {
    const layoutChanged =
      container.clientHeight !== lastContainerClientHeight ||
      container.scrollHeight !== lastContainerScrollHeight;
    if (layoutChanged && isPinnedToBottom && !props.loadingOlderMessages && !props.loadingMessages) {
      scrollToBottom();
      return;
    }
    syncContainerMetrics(container);
    isPinnedToBottom = isContainerNearBottom(container);
    const distanceToBottom = container.scrollHeight - container.scrollTop - container.clientHeight;
    showScrollBottom.value = distanceToBottom > 220;
    if (!showScrollBottom.value) {
      unreadBelowCount.value = 0;
    }
  }
}

watch(
  () => props.currentConversationId,
  () => {
    isPinnedToBottom = true;
    lastContainerClientHeight = 0;
    lastContainerScrollHeight = 0;
    showScrollBottom.value = false;
    unreadBelowCount.value = 0;
  }
);

watch(
  () => props.loadingOlderMessages,
  (loading) => {
    if (!loading) {
      const el = getContainerEl();
      if (el) syncContainerMetrics(el);
    }
  },
  { flush: 'post' }
);

function lastMessageSignature(list: Message[]): string {
  const last = list[list.length - 1];
  if (!last) return '';
  return `${last.client_message_id || last.id || ''}:${last.created_at || ''}`;
}

watch(
  () => [props.messages.length, lastMessageSignature(props.messages)] as const,
  ([newLen, newLastSig], [oldLen, oldLastSig]) => {
    const prependedOnly =
      newLen > oldLen && newLastSig === oldLastSig && oldLen > 0;
    if (prependedOnly) {
      return;
    }
    if (
      showScrollBottom.value &&
      !props.loadingOlderMessages &&
      !props.loadingMessages &&
      newLen > oldLen
    ) {
      unreadBelowCount.value += newLen - oldLen;
    }
  }
);

function focusInput() {
  inputAreaRef.value?.focus();
}

function getContainerEl() {
  return messagesContainerRef.value?.containerRef || null;
}

function scrollToMessage(messageId: number): boolean {
  const jumped = messagesContainerRef.value?.scrollToMessage(messageId) || false;
  const el = getContainerEl();
  if (el && jumped) {
    syncContainerMetrics(el);
    isPinnedToBottom = isContainerNearBottom(el);
    showScrollBottom.value = !isPinnedToBottom && el.scrollHeight - el.scrollTop - el.clientHeight > 220;
  }
  return jumped;
}

defineExpose({
  scrollToBottom,
  scrollToBottomSmooth,
  scrollToMessage,
  focusInput,
  getContainerEl,
  messagesContainerRef,
});
</script>

<template>
  <div
    class="chat-panel"
    :class="{ 'mobile-hide': chatListOpen, 'is-dragging-panel': isDraggingFile }"
    :style="chatPanelStyle"
    @dragenter="onPanelDragEnter"
    @dragover="onPanelDragOver"
    @dragleave="onPanelDragLeave"
    @drop="onPanelDrop"
  >
    <div v-if="isDraggingFile" class="chat-drop-overlay" aria-hidden="true">
      <div class="chat-drop-card">
        <svg class="icon-svg" viewBox="0 0 24 24">
          <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
          <polyline points="17 8 12 3 7 8" />
          <line x1="12" y1="3" x2="12" y2="15" />
        </svg>
        <span>فایل را برای ارسال اینجا رها کنید</span>
      </div>
    </div>
    <ChatHeader
      :conversation="conversation"
      :current-conversation-id="currentConversationId"
      :is-typing="isTyping"
      :call-disabled="callDisabled"
      @back="emit('back')"
      @call="emit('start-call')"
      @video-call="emit('start-video-call')"
    />

    <MessagesContainer
      ref="messagesContainerRef"
      :current-conversation-id="currentConversationId"
      :loading-messages="loadingMessages"
      :loading-older-messages="loadingOlderMessages"
      :has-more="hasMore"
      :messages="messages"
      :my-user-id="myUserId"
      :peer-name="conversation?.display_name || conversation?.username || ''"
      :pull-to-refresh="pullToRefresh"
      :first-unread-message-id="firstUnreadMessageId"
      :active-menu-message="messageContextMenu.show ? messageContextMenu.message : null"
      @load-older="emit('load-older')"
      @open-message-menu="(anchor, m) => emit('open-message-menu', anchor, m)"
      @reply-message="(m) => emit('reply-message', m)"
      @scroll="handleMessagesScroll"
      @pull-start="emit('pull-start', $event)"
      @pull-move="emit('pull-move', $event)"
      @pull-end="emit('pull-end')"
      @preview-image="(url) => previewImageUrl = url"
      @cancel-upload="(cmid) => emit('cancel-upload', cmid)"
      @toggle-reaction="(m, emoji) => emit('toggle-reaction', m, emoji)"
    />

    <!-- Floating Scroll to Bottom Button -->
    <transition name="fade-slide">
      <button
        v-if="showScrollBottom && currentConversationId"
        type="button"
        class="btn-scroll-bottom"
        @click="scrollToBottomSmooth"
        aria-label="رفتن به جدیدترین پیام‌ها"
        title="رفتن به آخرین پیام"
      >
        <svg class="icon-svg" viewBox="0 0 24 24">
          <path d="m19 12-7 7-7-7" />
          <path d="M12 5v14" />
        </svg>
        <span v-if="unreadBelowCount > 0" class="scroll-unread-badge">
          {{ unreadBelowCount > 99 ? '99+' : unreadBelowCount }}
        </span>
      </button>
    </transition>

    <Teleport to="body">
      <MessageContextMenu
        :show="messageContextMenu.show"
        :x="messageContextMenu.x"
        :y="messageContextMenu.y"
        :message="messageContextMenu.message"
        :my-user-id="myUserId"
        @copy="emit('copy-message', $event)"
        @delete="emit('delete-message', $event)"
        @reply="emit('reply-message', $event)"
        @react="(m, emoji) => emit('react-message', m, emoji)"
        @close="emit('close-message-menu')"
      />
    </Teleport>

    <MessageInputArea
      ref="inputAreaRef"
      :show="Boolean(currentConversationId)"
      v-model:message-text="messageText"
      :recording-voice="recordingVoice"
      :recording-paused="recordingPaused"
      :recording-elapsed-sec="recordingElapsedSec"
      :recording-levels="recordingLevels"
      :voice-preview="voicePreview"
      :pending-attachments="pendingAttachments"
      :max-voice-sec="maxVoiceSec"
      :uploading-file="uploadingFile"
      :sending-voice="sendingVoice"
      :replying-to="replyingTo"
      @send="emit('send-message')"
      @typing="emit('typing')"
      @select-file="emit('select-file', $event)"
      @remove-attachment="emit('remove-attachment', $event)"
      @toggle-voice="emit('toggle-voice', $event)"
      @toggle-voice-pause="emit('toggle-voice-pause')"
      @preview-voice="emit('preview-voice')"
      @send-voice-preview="emit('send-voice-preview')"
      @discard-voice-preview="emit('discard-voice-preview')"
      @cancel-voice="emit('cancel-voice')"
      @cancel-reply="emit('cancel-reply')"
    />

    <!-- In-App Image Viewer / Lightbox -->
    <Teleport to="body">
      <transition name="fade">
        <div
          v-if="previewImageUrl"
          class="image-lightbox-overlay"
          @click.self="closeImagePreview"
          aria-modal="true"
          role="dialog"
        >
          <div class="image-lightbox-content">
            <div class="image-lightbox-actions">
              <a
                :href="previewImageUrl"
                target="_blank"
                download
                class="lightbox-btn"
                title="دانلود تصویر"
                aria-label="دانلود تصویر"
              >
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path>
                  <polyline points="7 10 12 15 17 10"></polyline>
                  <line x1="12" y1="15" x2="12" y2="3"></line>
                </svg>
              </a>
              <button
                type="button"
                class="lightbox-btn"
                @click="closeImagePreview"
                title="بستن"
                aria-label="بستن پیش‌نمایش"
              >
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <line x1="18" y1="6" x2="6" y2="18"></line>
                  <line x1="6" y1="6" x2="18" y2="18"></line>
                </svg>
              </button>
            </div>
            <img :src="previewImageUrl" class="image-lightbox-img" alt="پیش‌نمایش تصویر" />
          </div>
        </div>
      </transition>
    </Teleport>
  </div>
</template>

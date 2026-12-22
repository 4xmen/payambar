<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import type { Message, PendingAttachment, VoicePreview } from '../../types';
import VoicePlayer from './VoicePlayer.vue';
import { fileExtension, formatFileSize, formatRecordingDuration, getReplyPreviewText } from '../../services/funcs';

const messageText = defineModel<string>('messageText', { default: '' });

const props = defineProps<{
  show: boolean;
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
}>();

const emit = defineEmits<{
  (e: 'send'): void;
  (e: 'select-file', file: File): void;
  (e: 'remove-attachment', id: string): void;
  (e: 'toggle-voice', options?: { silentShort?: boolean }): void;
  (e: 'toggle-voice-pause'): void;
  (e: 'preview-voice'): void;
  (e: 'send-voice-preview'): void;
  (e: 'discard-voice-preview'): void;
  (e: 'cancel-voice'): void;
  (e: 'cancel-reply'): void;
  (e: 'typing'): void;
}>();

const replyPreviewText = computed(() => getReplyPreviewText(props.replyingTo));
const hasText = computed(() => Boolean(messageText.value?.trim()));
const hasAttachments = computed(() => Boolean(props.pendingAttachments?.length));
const canSend = computed(() => hasText.value || hasAttachments.value);
const maxLimitSec = computed(() => props.maxVoiceSec || 300);
const isNearMaxDuration = computed(
  () => props.recordingVoice && maxLimitSec.value - props.recordingElapsedSec <= 30
);
const showMaxLimit = computed(
  () => props.recordingVoice && maxLimitSec.value - props.recordingElapsedSec <= 60
);

const fileInputRef = ref<HTMLInputElement | null>(null);
const textareaRef = ref<HTMLTextAreaElement | null>(null);
const holdCancelArmed = ref<boolean>(false);
let lastTypingSentAt = 0;
let holdTimer: ReturnType<typeof setTimeout> | null = null;
let holdActive = false;
let suppressNextMicClick = false;
let holdStartX = 0;
let holdStartY = 0;

function clearHoldTimer() {
  if (holdTimer) {
    clearTimeout(holdTimer);
    holdTimer = null;
  }
}

function onMicPointerDown(event: PointerEvent) {
  if (props.uploadingFile || props.sendingVoice || props.recordingVoice) return;
  if (event.button !== 0 && event.pointerType === 'mouse') return;
  clearHoldTimer();
  holdActive = false;
  holdCancelArmed.value = false;
  holdStartX = event.clientX;
  holdStartY = event.clientY;
  const target = event.currentTarget as HTMLElement | null;
  target?.setPointerCapture?.(event.pointerId);
  holdTimer = setTimeout(() => {
    holdTimer = null;
    if (!props.recordingVoice) {
      holdActive = true;
      emit('toggle-voice');
    }
  }, 240);
}

function onMicPointerMove(event: PointerEvent) {
  if (!holdActive) return;
  const movedX = Math.abs(event.clientX - holdStartX);
  const movedY = holdStartY - event.clientY;
  holdCancelArmed.value = movedX > 64 || movedY > 64;
}

function onMicPointerUp(event: PointerEvent) {
  clearHoldTimer();
  (event.currentTarget as HTMLElement | null)?.releasePointerCapture?.(event.pointerId);
  if (!holdActive) return;
  holdActive = false;
  suppressNextMicClick = true;
  if (holdCancelArmed.value) {
    holdCancelArmed.value = false;
    emit('cancel-voice');
  } else {
    emit('toggle-voice', { silentShort: true });
  }
}

function onMicPointerCancel() {
  clearHoldTimer();
  if (holdActive) {
    holdActive = false;
    holdCancelArmed.value = false;
    emit('cancel-voice');
  }
}

function onMicClick() {
  if (suppressNextMicClick) {
    suppressNextMicClick = false;
    return;
  }
  emit('toggle-voice');
}

function onRecordingKey(event: KeyboardEvent) {
  if (event.key === 'Escape') {
    event.preventDefault();
    emit('cancel-voice');
  } else if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault();
    emit('toggle-voice');
  } else if (event.code === 'Space') {
    event.preventDefault();
    emit('toggle-voice-pause');
  }
}
watch(
  () => messageText.value,
  (val) => {
    if (!val) {
      nextTick(() => resizeTextarea());
    }
  }
);
watch(
  () => props.recordingVoice,
  (on) => {
    if (on) window.addEventListener('keydown', onRecordingKey);
    else window.removeEventListener('keydown', onRecordingKey);
  }
);
onBeforeUnmount(() => {
  clearHoldTimer();
  window.removeEventListener('keydown', onRecordingKey);
});

function resizeTextarea() {
  const input = textareaRef.value;
  if (!input) return;
  input.style.height = 'auto';
  input.style.height = `${Math.min(input.scrollHeight, 120)}px`;
}

function onTextInput() {
  resizeTextarea();
  if (!messageText.value.trim()) return;
  const now = Date.now();
  if (now - lastTypingSentAt >= 2000) {
    lastTypingSentAt = now;
    emit('typing');
  }
}

function onKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape' && props.replyingTo) {
    event.preventDefault();
    emit('cancel-reply');
    return;
  }
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    emit('send');
  }
}

function onFileChange(event: Event) {
  const target = event.target as HTMLInputElement;
  const files = target.files;
  if (files && files.length > 0) {
    for (let i = 0; i < files.length; i++) {
      emit('select-file', files[i]);
    }
    target.value = '';
  }
}

function onPaste(event: ClipboardEvent) {
  const plainText =
    typeof event.clipboardData?.getData === 'function'
      ? event.clipboardData.getData('text/plain')
      : '';
  if (plainText) return;

  const files = event.clipboardData?.files;
  if (files && files.length > 0) {
    let handled = false;
    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      if (file.type.startsWith('image/') || file.type.startsWith('video/') || file.type.startsWith('audio/') || file.size > 0) {
        emit('select-file', file);
        handled = true;
      }
    }
    if (handled) {
      event.preventDefault();
      return;
    }
  }

  const items = event.clipboardData?.items;
  if (items) {
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (item.type.indexOf('image') !== -1) {
        const file = item.getAsFile();
        if (file) {
          event.preventDefault();
          emit('select-file', file);
          return;
        }
      }
    }
  }
}

function focus() {
  textareaRef.value?.focus();
}

defineExpose({
  focus,
  resizeTextarea,
});
</script>

<template>
  <div
    class="message-input-area"
    v-show="show"
  >
    <div v-if="replyingTo" class="reply-preview-bar">
      <div class="reply-preview-content">
        <span class="reply-preview-label">پاسخ به پیام</span>
        <span class="reply-preview-text">{{ replyPreviewText }}</span>
      </div>
      <button
        type="button"
        class="reply-preview-cancel"
        @click="emit('cancel-reply')"
        aria-label="لغو پاسخ"
        title="لغو پاسخ"
      >
        <svg class="icon-svg" viewBox="0 0 24 24">
          <path d="M18 6 6 18M6 6l12 12" />
        </svg>
      </button>
    </div>

    <div v-if="pendingAttachments && pendingAttachments.length > 0" class="attachment-preview-strip" role="region" aria-label="فایل‌های آماده ارسال">
      <div
        v-for="item in pendingAttachments"
        :key="item.id"
        class="attachment-chip"
      >
        <img v-if="item.isImage && item.previewUrl" :src="item.previewUrl" class="attachment-thumb" :alt="item.file.name" />
        <video v-else-if="item.isVideo && item.previewUrl" :src="item.previewUrl" class="attachment-thumb" muted playsinline></video>
        <span v-else class="attachment-ext">{{ fileExtension(item.file.name) }}</span>
        <div class="attachment-info">
          <span class="attachment-name" dir="auto">{{ item.file.name }}</span>
          <span class="attachment-size">{{ formatFileSize(item.file.size) }}</span>
        </div>
        <button
          type="button"
          class="attachment-remove"
          @click="emit('remove-attachment', item.id)"
          aria-label="حذف فایل"
        >
          ×
        </button>
      </div>
    </div>

    <div
      v-if="voicePreview"
      class="input-container voice-preview-panel"
      role="group"
      aria-label="پیش‌نمایش پیام صوتی"
    >
      <button
        type="button"
        class="icon-btn ghost rec-cancel"
        @click="emit('discard-voice-preview')"
        aria-label="حذف پیام صوتی"
        title="حذف پیام صوتی"
      >
        <svg class="icon-svg" viewBox="0 0 24 24">
          <path d="M3 6h18M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6m3 0V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2m-6 5v6m4-6v6" />
        </svg>
      </button>
      <div class="voice-preview-player">
        <VoicePlayer :src="voicePreview.url" :initial-duration="voicePreview.durationSec" />
      </div>
      <button
        type="button"
        class="icon-btn solid send-btn"
        style="direction: ltr;"
        @click="emit('send-voice-preview')"
        aria-label="ارسال پیام صوتی"
        title="ارسال پیام صوتی"
      >
        <svg class="icon-svg" viewBox="0 0 24 24">
          <path d="m12 19-7-7 7-7" />
          <path d="M19 12H5" />
        </svg>
      </button>
    </div>

    <div
      v-else-if="recordingVoice"
      class="input-container recording-panel"
      :class="{ 'is-paused': recordingPaused, 'is-warning': isNearMaxDuration, 'is-cancel-armed': holdCancelArmed }"
      role="group"
      aria-label="ضبط پیام صوتی"
    >
      <button
        type="button"
        class="icon-btn ghost rec-cancel"
        @click="emit('cancel-voice')"
        aria-label="لغو ضبط صدا"
        title="لغو ضبط (Esc)"
      >
        <svg class="icon-svg" viewBox="0 0 24 24">
          <path d="M3 6h18M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6m3 0V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2m-6 5v6m4-6v6" />
        </svg>
      </button>

      <div class="rec-live" role="timer" aria-live="off">
        <span class="recording-pulse-dot"></span>
        <span class="rec-time">
          {{ formatRecordingDuration(recordingElapsedSec) }}
          <small v-if="showMaxLimit" class="rec-limit">/ {{ formatRecordingDuration(maxLimitSec) }}</small>
        </span>
        <span v-if="holdCancelArmed" class="rec-cancel-hint">برای لغو رها کنید</span>
        <div v-else class="rec-wave" aria-hidden="true">
          <span
            v-for="(lvl, i) in (recordingLevels || [])"
            :key="i"
            class="rec-bar"
            :style="{ height: Math.round(lvl * 100) + '%' }"
          ></span>
        </div>
      </div>

      <button
        type="button"
        class="icon-btn ghost rec-pause"
        @click="emit('toggle-voice-pause')"
        :aria-label="recordingPaused ? 'ادامه ضبط' : 'توقف موقت ضبط'"
        :title="recordingPaused ? 'ادامه ضبط (Space)' : 'توقف موقت (Space)'"
      >
        <svg v-if="recordingPaused" class="icon-svg" viewBox="0 0 24 24">
          <circle cx="12" cy="12" r="10" />
          <circle cx="12" cy="12" r="3" fill="currentColor" />
        </svg>
        <svg v-else class="icon-svg" viewBox="0 0 24 24">
          <rect x="6" y="5" width="4" height="14" rx="1" />
          <rect x="14" y="5" width="4" height="14" rx="1" />
        </svg>
      </button>

      <button
        type="button"
        class="icon-btn ghost rec-preview"
        @click="emit('preview-voice')"
        aria-label="توقف و گوش دادن قبل از ارسال"
        title="پیش‌نمایش قبل از ارسال"
      >
        <svg class="icon-svg" viewBox="0 0 24 24">
          <rect x="6" y="6" width="12" height="12" rx="2" />
        </svg>
      </button>

      <button
        type="button"
        class="icon-btn solid send-btn"
        style="direction: ltr;"
        @click="emit('toggle-voice')"
        aria-label="توقف و ارسال پیام صوتی"
        title="ارسال پیام صوتی (Enter)"
      >
        <svg class="icon-svg" viewBox="0 0 24 24">
          <path d="m12 19-7-7 7-7" />
          <path d="M19 12H5" />
        </svg>
      </button>
    </div>

    <div v-else class="input-container">
      <input
        type="file"
        multiple
        ref="fileInputRef"
        @change="onFileChange"
        style="display: none;"
      />
      <button
        type="button"
        class="icon-btn ghost"
        @click="fileInputRef?.click()"
        aria-label="پیوست فایل"
      >
        <svg class="icon-svg" viewBox="0 0 24 24">
          <path
            d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48"
          />
        </svg>
      </button>

      <textarea
        ref="textareaRef"
        rows="1"
        v-model="messageText"
        @input="onTextInput"
        @keydown="onKeydown"
        enterkeyhint="send"
        dir="auto"
        aria-label="متن پیام"
        @paste="onPaste"
        :placeholder="hasAttachments ? 'توضیح (اختیاری)...' : 'پیام...'"
      ></textarea>

      <button
        v-if="canSend"
        type="button"
        style="direction: ltr;"
        class="icon-btn solid send-btn"
        @click="emit('send')"
        aria-label="ارسال"
      >
        <svg class="icon-svg" viewBox="0 0 24 24">
          <path d="m12 19-7-7 7-7" />
          <path d="M19 12H5" />
        </svg>
      </button>

      <button
        v-else
        type="button"
        class="icon-btn ghost mic-btn"
        @pointerdown="onMicPointerDown"
        @pointermove="onMicPointerMove"
        @pointerup="onMicPointerUp"
        @pointercancel="onMicPointerCancel"
        @click="onMicClick"
        :disabled="uploadingFile || sendingVoice"
        aria-label="ضبط پیام صوتی"
        title="ضبط پیام صوتی (ضربه یا نگه دارید)"
      >
        <svg class="icon-svg" viewBox="0 0 24 24">
          <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z" />
          <path d="M19 10v2a7 7 0 0 1-14 0v-2M12 19v4M8 23h8" />
        </svg>
      </button>
    </div>

    <div v-if="uploadingFile && !sendingVoice" class="upload-progress" role="status">در حال بارگذاری فایل...</div>
  </div>
</template>

<script setup lang="ts">
import { computed, shallowRef, watch } from 'vue';
import type { Message } from '../../types';
import VoicePlayer from './VoicePlayer.vue';
import {
  fileExtension,
  formatFileSize,
  isAudioMessage,
  isImageMessage,
  isVideoMessage,
} from '../../services/funcs';

const props = defineProps<{
  message: Message;
}>();

const emit = defineEmits<{
  (e: 'preview-image', url: string): void;
  (e: 'cancel-upload', clientMessageId: string): void;
}>();

const imageLoaded = shallowRef(false);
const imageFailed = shallowRef(false);

watch(
  () => props.message.file_url,
  () => {
    imageFailed.value = false;
  }
);

const isUploading = computed(
  () => props.message.id == null && props.message.status === 'sending'
);
const uploadProgress = computed(() =>
  Math.max(0, Math.min(100, Number(props.message.upload_progress || 0)))
);
const formattedSize = computed(() => formatFileSize(props.message.file_size));
</script>

<template>
  <template v-if="isImageMessage(message)">
    <div class="media-message image-message" :class="{ 'is-uploading': isUploading }">
      <button
        type="button"
        class="message-image-btn"
        @click="!isUploading && message.file_url && emit('preview-image', message.file_url)"
        aria-label="مشاهده تصویر"
      >
        <span v-if="imageFailed" class="image-fallback">تصویر بارگذاری نشد</span>
        <img
          v-else
          :src="message.file_url"
          class="message-image"
          :class="{ loaded: imageLoaded }"
          @load="imageLoaded = true"
          @error="imageFailed = true"
          :alt="message.file_name || 'image'"
          :loading="isUploading ? 'eager' : 'lazy'"
        />
      </button>
      <div v-if="isUploading" class="media-upload-overlay">
        <div class="media-upload-bar">
          <div class="media-upload-fill" :style="{ width: uploadProgress + '%' }"></div>
        </div>
        <span class="media-upload-pct">{{ uploadProgress }}%</span>
        <button
          v-if="message.client_message_id"
          type="button"
          class="media-upload-cancel"
          @click.stop="emit('cancel-upload', message.client_message_id)"
          aria-label="لغو ارسال"
        >
          ×
        </button>
      </div>
    </div>
  </template>

  <template v-else-if="isVideoMessage(message)">
    <div class="media-message video-message" :class="{ 'is-uploading': isUploading }">
      <video :src="message.file_url" class="message-video" controls preload="metadata"></video>
      <div v-if="isUploading" class="media-upload-overlay">
        <div class="media-upload-bar">
          <div class="media-upload-fill" :style="{ width: uploadProgress + '%' }"></div>
        </div>
        <span class="media-upload-pct">{{ uploadProgress }}%</span>
        <button
          v-if="message.client_message_id"
          type="button"
          class="media-upload-cancel"
          @click.stop="emit('cancel-upload', message.client_message_id)"
          aria-label="لغو ارسال"
        >
          ×
        </button>
      </div>
    </div>
  </template>

  <template v-else-if="isAudioMessage(message)">
    <div class="voice-message">
      <VoicePlayer :src="message.file_url!" :initial-duration="message.voice_duration" />
      <div v-if="isUploading" class="voice-upload-row">
        <div class="media-upload-bar">
          <div class="media-upload-fill" :style="{ width: uploadProgress + '%' }"></div>
        </div>
        <span class="media-upload-pct">{{ uploadProgress }}%</span>
        <button
          v-if="message.client_message_id"
          type="button"
          class="media-upload-cancel"
          @click.stop="emit('cancel-upload', message.client_message_id)"
          aria-label="لغو ارسال"
        >
          ×
        </button>
      </div>
    </div>
  </template>

  <template v-else>
    <div class="file-card" :class="{ 'is-uploading': isUploading }">
      <a
        :href="isUploading ? undefined : message.file_url"
        :target="isUploading ? undefined : '_blank'"
        rel="noopener"
        class="file-link"
        :download="isUploading ? undefined : ''"
        @click="isUploading && $event.preventDefault()"
      >
        <span class="file-ext" aria-hidden="true">{{ fileExtension(message.file_name) }}</span>
        <span class="file-meta">
          <span class="file-name" dir="auto">{{ message.file_name || 'فایل' }}</span>
          <span class="file-action">
            <template v-if="isUploading">در حال ارسال {{ uploadProgress }}%</template>
            <template v-else>{{ formattedSize ? `${formattedSize} · ` : '' }}دانلود</template>
          </span>
        </span>
      </a>
      <button
        v-if="isUploading && message.client_message_id"
        type="button"
        class="file-upload-cancel"
        @click.stop="emit('cancel-upload', message.client_message_id)"
        aria-label="لغو ارسال"
      >
        ×
      </button>
    </div>
  </template>
</template>

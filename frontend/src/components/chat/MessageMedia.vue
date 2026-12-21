<script setup lang="ts">
import { shallowRef } from 'vue';
import type { Message } from '../../types';
import VoicePlayer from './VoicePlayer.vue';
import {
  fileExtension,
  isAudioMessage,
  isImageMessage,
  isVideoMessage,
} from '../../services/funcs';

defineProps<{
  message: Message;
}>();

const emit = defineEmits<{
  (e: 'preview-image', url: string): void;
}>();

const imageLoaded = shallowRef(false);
const imageFailed = shallowRef(false);
</script>

<template>
  <template v-if="isImageMessage(message)">
    <div class="media-message image-message">
      <button
        type="button"
        class="message-image-btn"
        @click="message.file_url && emit('preview-image', message.file_url)"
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
          loading="lazy"
        />
      </button>
    </div>
  </template>

  <template v-else-if="isVideoMessage(message)">
    <div class="media-message video-message">
      <video :src="message.file_url" class="message-video" controls preload="metadata"></video>
    </div>
  </template>

  <template v-else-if="isAudioMessage(message)">
    <div class="voice-message">
      <VoicePlayer :src="message.file_url!" :initial-duration="message.voice_duration" />
    </div>
  </template>

  <template v-else>
    <a :href="message.file_url" target="_blank" rel="noopener" class="file-link" download>
      <span class="file-ext" aria-hidden="true">{{ fileExtension(message.file_name) }}</span>
      <span class="file-meta">
        <span class="file-name" dir="auto">{{ message.file_name || 'فایل' }}</span>
        <span class="file-action">دانلود</span>
      </span>
    </a>
  </template>
</template>

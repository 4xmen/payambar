<script setup lang="ts">
import { onMounted, onUnmounted, ref, watch } from 'vue';
import type { OutgoingCall } from '../../types';
import CallIcon from './CallIcon.vue';

const props = defineProps<{
  outgoingCall: OutgoingCall;
  localStream?: MediaStream | null;
}>();

const emit = defineEmits<{
  (e: 'cancel'): void;
}>();

const previewVideoRef = ref<HTMLVideoElement | null>(null);

watch(
  [previewVideoRef, () => props.localStream, () => props.outgoingCall.callType],
  ([el, stream, callType]) => {
    if (!el) return;
    el.srcObject = callType === 'video' && stream ? stream : null;
  },
  { immediate: true }
);

function onKey(e: KeyboardEvent) {
  if (e.key === 'Escape') emit('cancel');
}
onMounted(() => window.addEventListener('keydown', onKey));
onUnmounted(() => window.removeEventListener('keydown', onKey));
</script>

<template>
  <div class="modal">
    <div class="modal-content incoming-call-modal" role="alertdialog" aria-live="polite" aria-label="تماس خروجی">
      <div
        v-if="outgoingCall.callType === 'video' && localStream"
        class="outgoing-video-preview"
      >
        <video
          ref="previewVideoRef"
          class="outgoing-video-el"
          autoplay
          playsinline
          muted
        ></video>
      </div>
      <div v-else class="call-avatar-wrapper">
        <div class="call-avatar-pulse" :class="{ 'pulse-active': outgoingCall.status === 'ringing' }"></div>
        <div class="call-avatar">
          <img
            v-if="outgoingCall.avatarUrl"
            :src="outgoingCall.avatarUrl"
            class="avatar-img"
            alt="Avatar"
          />
          <span v-else>{{ (outgoingCall.username || '?').charAt(0).toUpperCase() }}</span>
        </div>
      </div>
      <div class="call-info">
        <h3>{{ outgoingCall.displayName || outgoingCall.username }}</h3>
        <transition name="fade" mode="out-in">
          <p v-if="outgoingCall.status === 'ringing'" key="ringing" class="call-status-ringing">
            <span class="status-dot ringing-dot"></span>
            {{ outgoingCall.callType === 'video' ? 'تماس تصویری در حال زنگ خوردن...' : 'در حال زنگ خوردن...' }}
          </p>
          <p v-else key="calling" class="call-status-calling">
            <span class="status-dot calling-dot"></span>
            {{ outgoingCall.callType === 'video' ? 'در حال برقراری تماس تصویری...' : 'در حال برقراری ارتباط...' }}
          </p>
        </transition>
      </div>
      <div class="call-actions">
        <button type="button" class="btn-decline" @click="emit('cancel')">
          <span>
            <CallIcon name="close" :size="20" />
          </span>
          لغو تماس
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.outgoing-video-preview {
  width: 140px;
  height: 180px;
  border-radius: var(--radius-md);
  overflow: hidden;
  background: #0f172a;
  box-shadow: var(--shadow-md);
  border: 2px solid var(--avatar-border);
}

.outgoing-video-el {
  width: 100%;
  height: 100%;
  object-fit: cover;
  transform: scaleX(-1);
}
</style>

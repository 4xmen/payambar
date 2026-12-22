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
    const nextStream = callType === 'video' && stream ? stream : null;
    if (el.srcObject !== nextStream) {
      el.srcObject = nextStream;
    }
    if (nextStream) {
      el.play().catch(() => {});
    }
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
  <div class="modal call-request-backdrop">
    <div
      class="modal-content incoming-call-modal call-request-card outgoing-call-modal"
      role="alertdialog"
      aria-live="polite"
      aria-label="تماس خروجی"
    >
      <span class="call-card-glow call-card-glow--outgoing" aria-hidden="true"></span>

      <div
        v-if="outgoingCall.callType === 'video'"
        class="outgoing-video-preview"
        :class="{ 'is-loading': !localStream }"
      >
        <video
          ref="previewVideoRef"
          class="outgoing-video-el"
          autoplay
          playsinline
          muted
        ></video>
        <div v-if="!localStream" class="outgoing-preview-placeholder">
          <span class="call-spinner" aria-hidden="true"></span>
          <span>در حال روشن کردن دوربین...</span>
        </div>
        <span class="outgoing-preview-badge">
          <CallIcon name="video" :size="14" />
          تماس تصویری
        </span>
      </div>

      <div v-else class="call-avatar-wrapper call-avatar-wrapper--lg">
        <span
          class="call-avatar-ring"
          :class="{ 'call-avatar-ring--paused': outgoingCall.status !== 'ringing' }"
          aria-hidden="true"
        ></span>
        <span
          class="call-avatar-ring call-avatar-ring--delayed"
          :class="{ 'call-avatar-ring--paused': outgoingCall.status !== 'ringing' }"
          aria-hidden="true"
        ></span>
        <div class="call-avatar call-avatar--lg">
          <img
            v-if="outgoingCall.avatarUrl"
            :src="outgoingCall.avatarUrl"
            class="avatar-img"
            alt="Avatar"
          />
          <span v-else>{{ (outgoingCall.username || '?').charAt(0).toUpperCase() }}</span>
        </div>
        <span class="call-type-badge call-type-badge--outgoing" aria-hidden="true">
          <CallIcon name="phone" :size="16" />
        </span>
      </div>

      <div class="call-info">
        <h3 class="call-peer-name">{{ outgoingCall.displayName || outgoingCall.username }}</h3>
        <p v-if="outgoingCall.username" class="call-handle" dir="ltr">
          @{{ outgoingCall.username }}
        </p>
        <transition name="fade" mode="out-in">
          <p v-if="outgoingCall.status === 'ringing'" key="ringing" class="call-status-ringing">
            <span class="status-dot ringing-dot"></span>
            {{ outgoingCall.callType === 'video' ? 'در انتظار پاسخ تماس تصویری...' : 'در انتظار پاسخ...' }}
          </p>
          <p v-else key="calling" class="call-status-calling">
            <span class="status-dot calling-dot"></span>
            {{ outgoingCall.callType === 'video' ? 'در حال برقراری تماس تصویری...' : 'در حال برقراری ارتباط...' }}
          </p>
        </transition>
      </div>

      <div class="call-actions call-actions--single">
        <button
          type="button"
          class="call-action-btn btn-decline call-cancel-btn"
          aria-label="لغو تماس"
          @click="emit('cancel')"
        >
          <span class="call-action-icon">
            <CallIcon name="hangup" :size="24" />
          </span>
          <span class="call-action-label">لغو تماس</span>
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.outgoing-call-modal {
    gap: 0.95rem;
    background:
        radial-gradient(120% 85% at 50% 0%, rgba(59, 130, 246, 0.18) 0%, rgba(59, 130, 246, 0) 55%),
        linear-gradient(165deg, #17233a 0%, #0c1220 100%);
}

.outgoing-video-preview {
  position: relative;
  width: 100%;
  height: clamp(180px, 32vh, 240px);
  border-radius: 20px;
  overflow: hidden;
  background: radial-gradient(circle at 50% 40%, #243049 0%, #0d1422 75%);
  border: 1px solid rgba(255, 255, 255, 0.12);
  box-shadow: 0 18px 40px -18px rgba(0, 0, 0, 0.8);
  flex-shrink: 0;
}

.outgoing-video-el {
  width: 100%;
  height: 100%;
  object-fit: cover;
  transform: scaleX(-1);
  opacity: 0;
  transition: opacity 0.25s ease;
}

.outgoing-video-preview:not(.is-loading) .outgoing-video-el {
  opacity: 1;
}

.outgoing-preview-placeholder {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 0.65rem;
  font-size: 0.8125rem;
  color: rgba(255, 255, 255, 0.72);
  background: linear-gradient(160deg, rgba(36, 48, 73, 0.9), rgba(13, 20, 34, 0.95));
}

.outgoing-preview-badge {
  position: absolute;
  top: 0.75rem;
  inset-inline-start: 0.75rem;
  display: inline-flex;
  align-items: center;
  gap: 0.35rem;
  padding: 0.3rem 0.65rem;
  border-radius: 999px;
  background: rgba(8, 12, 22, 0.62);
  border: 1px solid rgba(255, 255, 255, 0.16);
  backdrop-filter: blur(8px);
  -webkit-backdrop-filter: blur(8px);
  font-size: 0.75rem;
  font-weight: 600;
  color: #ffffff;
}
</style>

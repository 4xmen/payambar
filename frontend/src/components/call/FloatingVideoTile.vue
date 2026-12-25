<script setup lang="ts">
import { ref, watch } from 'vue';
import type { ActiveCall } from '../../types';
import type { CallConnectionState } from '../../composables/useCall';
import CallIcon from './CallIcon.vue';

const props = defineProps<{
  activeCall: ActiveCall;
  remoteVideoStream: MediaStream | null;
  callDuration: string;
  connectionState?: CallConnectionState;
  isMuted?: boolean;
  remoteCameraOff?: boolean;
}>();

const emit = defineEmits<{
  (e: 'expand'): void;
  (e: 'toggle-mute'): void;
  (e: 'hangup'): void;
}>();

const videoRef = ref<HTMLVideoElement | null>(null);

watch(
  [videoRef, () => props.remoteVideoStream],
  ([el, stream]) => {
    if (!el) return;
    if (el.srcObject !== stream) el.srcObject = stream;
    if (stream) el.play()?.catch(() => {});
  },
  { immediate: true }
);

// The tile rests in a corner (set by CSS), so it stays on screen after rotation.
const corner = ref({ top: true, left: true });
const drag = ref({ x: 0, y: 0 });
let start: { x: number; y: number } | null = null;
let moved = false;

function onPointerDown(e: PointerEvent) {
  moved = false;
  if ((e.target as HTMLElement).closest('.floating-video-actions')) return;
  start = { x: e.clientX, y: e.clientY };
}

function onPointerMove(e: PointerEvent) {
  if (!start) return;
  const x = e.clientX - start.x;
  const y = e.clientY - start.y;
  if (!moved && Math.hypot(x, y) < 6) return;
  if (!moved) {
    moved = true;
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
  }
  drag.value = { x, y };
}

function onPointerUp(e: PointerEvent) {
  if (!start) return;
  start = null;
  if (!moved) return;
  const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
  corner.value = {
    top: rect.top + rect.height / 2 < window.innerHeight / 2,
    left: rect.left + rect.width / 2 < window.innerWidth / 2,
  };
  drag.value = { x: 0, y: 0 };
}

function onExpand() {
  // A drag also ends in a click; ignore that one.
  if (!moved) emit('expand');
  moved = false;
}
</script>

<template>
  <div
    class="floating-video"
    :class="[corner.top ? 'is-top' : 'is-bottom', corner.left ? 'is-left' : 'is-right']"
    :style="{ transform: `translate3d(${drag.x}px, ${drag.y}px, 0)` }"
    @pointerdown="onPointerDown"
    @pointermove="onPointerMove"
    @pointerup="onPointerUp"
    @pointercancel="onPointerUp"
  >
    <button type="button" class="floating-video-expand" aria-label="نمایش تماس" @click="onExpand">
      <video
        v-show="remoteVideoStream && !remoteCameraOff"
        ref="videoRef"
        autoplay
        playsinline
        muted
      ></video>
      <span v-if="!remoteVideoStream || remoteCameraOff" class="floating-video-avatar">
        <img v-if="activeCall.avatar_url" :src="activeCall.avatar_url" alt="" />
        <span v-else>{{ (activeCall.username || '?').charAt(0).toUpperCase() }}</span>
      </span>
      <span class="floating-video-status" role="status">
        {{ connectionState === 'reconnecting' ? 'اتصال مجدد...' : callDuration || 'در حال اتصال...' }}
      </span>
    </button>

    <div class="floating-video-actions">
      <button
        type="button"
        :class="{ 'is-off': isMuted }"
        :aria-label="isMuted ? 'روشن کردن میکروفون' : 'قطع میکروفون'"
        @click="emit('toggle-mute')"
      >
        <CallIcon :name="isMuted ? 'mic-off' : 'mic'" :size="16" />
      </button>
      <button type="button" class="is-hangup" aria-label="قطع تماس" @click="emit('hangup')">
        <CallIcon name="hangup" :size="16" />
      </button>
    </div>
  </div>
</template>

<style scoped>
.floating-video {
  position: fixed;
  z-index: 1100;
  width: 132px;
  border-radius: 16px;
  overflow: hidden;
  background: #101827;
  color: #fff;
  box-shadow: 0 16px 36px -12px rgba(0, 0, 0, 0.6);
  touch-action: none;
  user-select: none;
}

.floating-video.is-top { top: calc(4.5rem + env(safe-area-inset-top, 0px)); }
.floating-video.is-bottom { bottom: calc(5.5rem + env(safe-area-inset-bottom, 0px)); }
.floating-video.is-left { left: 0.75rem; }
.floating-video.is-right { right: 0.75rem; }

.floating-video-expand {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  height: 176px;
  padding: 0;
  border: 0;
  background: none;
  color: inherit;
  font-family: inherit;
  cursor: pointer;
}

.floating-video video {
  width: 100%;
  height: 100%;
  object-fit: cover;
  pointer-events: none;
}

.floating-video-avatar {
  width: 56px;
  height: 56px;
  border-radius: 50%;
  overflow: hidden;
  display: flex;
  align-items: center;
  justify-content: center;
  background: #334155;
  font-size: 1.4rem;
  font-weight: 700;
}

.floating-video-avatar img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.floating-video-status {
  position: absolute;
  bottom: 0.35rem;
  left: 0.35rem;
  padding: 0.1rem 0.4rem;
  border-radius: 6px;
  background: rgba(5, 9, 18, 0.7);
  font-size: 0.6875rem;
  font-variant-numeric: tabular-nums;
}

.floating-video-actions {
  display: flex;
  justify-content: space-evenly;
  padding: 0.4rem;
}

.floating-video-actions button {
  width: 36px;
  height: 36px;
  border: 0;
  border-radius: 50%;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: rgba(255, 255, 255, 0.14);
  color: #fff;
  cursor: pointer;
}

.floating-video-actions button.is-off {
  background: #fff;
  color: #0f172a;
}

.floating-video-actions button.is-hangup {
  background: #dc2626;
}
</style>

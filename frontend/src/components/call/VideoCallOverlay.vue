<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch, type Ref } from 'vue';
import type { ActiveCall } from '../../types';
import type {
  CallConnectionState,
  CameraFacingMode,
  ConnectionQualityLevel,
} from '../../composables/useCall';
import CallIcon from './CallIcon.vue';

const props = defineProps<{
  activeCall: ActiveCall;
  localStream: MediaStream | null;
  remoteVideoStream: MediaStream | null;
  callDuration: string;
  connectionState?: CallConnectionState;
  connectionQuality?: ConnectionQualityLevel;
  isMuted?: boolean;
  isCameraOff?: boolean;
  remoteCameraOff?: boolean;
  facingMode?: CameraFacingMode;
  hasMultipleCameras?: boolean;
}>();

const emit = defineEmits<{
  (e: 'minimize'): void;
  (e: 'hangup'): void;
  (e: 'toggle-mute'): void;
  (e: 'toggle-camera'): void;
  (e: 'switch-camera'): void;
}>();

const remoteVideoRef = ref<HTMLVideoElement | null>(null);
const localVideoRef = ref<HTMLVideoElement | null>(null);

const showRemoteFallback = computed(() => {
  return !props.remoteVideoStream || Boolean(props.remoteCameraOff);
});

const statusText = computed(() => {
  if (props.connectionState === 'reconnecting') return 'در حال اتصال مجدد...';
  if (props.callDuration) return props.callDuration;
  return 'در حال اتصال...';
});

const activeSignalBars = computed(() => {
  if (props.connectionState === 'reconnecting') return 1;
  return props.connectionQuality ?? 0;
});

const qualityMeta = computed(() => {
  if (props.connectionState === 'reconnecting' || activeSignalBars.value === 1) {
    return {
      stateClass: 'is-poor',
      label: props.connectionState === 'reconnecting' ? 'اتصال ناپایدار' : 'کیفیت ارتباط: ضعیف',
    };
  }
  if (activeSignalBars.value === 2) {
    return { stateClass: 'is-fair', label: 'کیفیت ارتباط: متوسط' };
  }
  if (activeSignalBars.value === 3) {
    return { stateClass: 'is-good', label: 'کیفیت ارتباط: خوب' };
  }
  if (activeSignalBars.value === 4) {
    return { stateClass: 'is-good', label: 'کیفیت ارتباط: عالی' };
  }
  return { stateClass: 'is-connecting', label: 'در حال سنجش کیفیت ارتباط...' };
});

function bindVideoElement(elRef: Ref<HTMLVideoElement | null>, getStream: () => MediaStream | null) {
  watch(
    [elRef, getStream],
    ([el, stream]) => {
      if (!el) return;
      el.srcObject = stream;
      if (stream) {
        el.play().catch(() => {});
      }
    },
    { immediate: true }
  );
}

bindVideoElement(remoteVideoRef, () => props.remoteVideoStream);
bindVideoElement(localVideoRef, () => (props.localStream && !props.isCameraOff ? props.localStream : null));

function onKey(e: KeyboardEvent) {
  if (e.key === 'Escape') {
    emit('minimize');
  }
}

onMounted(() => window.addEventListener('keydown', onKey));
onUnmounted(() => window.removeEventListener('keydown', onKey));
</script>

<template>
  <div class="video-call-overlay" role="dialog" aria-modal="true" aria-label="تماس تصویری">
    <div class="video-call-topbar">
      <div class="video-call-peer">
        <span class="video-call-name">{{ activeCall.displayName || activeCall.username }}</span>
        <span class="video-call-status">{{ statusText }}</span>
        <span
          class="signal-bars"
          :class="qualityMeta.stateClass"
          role="img"
          :aria-label="qualityMeta.label"
          :title="qualityMeta.label"
        >
          <span
            v-for="bar in 4"
            :key="bar"
            class="signal-bar"
            :class="{ active: bar <= activeSignalBars }"
          ></span>
        </span>
      </div>
      <button
        type="button"
        class="video-minimize-btn"
        @click="emit('minimize')"
        aria-label="کوچک‌کردن تماس تصویری"
        title="بازگشت به چت"
      >
        <CallIcon name="minimize" :size="18" />
      </button>
    </div>

    <div class="video-call-stage">
      <video
        v-show="!showRemoteFallback"
        ref="remoteVideoRef"
        class="remote-video-el"
        autoplay
        playsinline
        muted
      ></video>

      <div v-if="showRemoteFallback" class="remote-video-fallback">
        <div class="call-avatar video-fallback-avatar">
          <img
            v-if="activeCall.avatar_url"
            :src="activeCall.avatar_url"
            class="avatar-img"
            alt="Avatar"
          />
          <span v-else>{{ (activeCall.username || '?').charAt(0).toUpperCase() }}</span>
        </div>
        <p class="video-fallback-label">
          {{ remoteCameraOff ? 'دوربین طرف مقابل خاموش است' : statusText }}
        </p>
      </div>

      <div v-if="localStream && !isCameraOff" class="local-video-pip">
        <video
          ref="localVideoRef"
          class="local-video-el"
          :class="{ mirrored: facingMode !== 'environment' }"
          autoplay
          playsinline
          muted
        ></video>
      </div>
    </div>

    <div class="video-call-controls">
      <button
        type="button"
        class="video-ctrl-btn"
        :class="{ 'is-off': isMuted }"
        :aria-label="isMuted ? 'فعال‌سازی میکروفون' : 'قطع میکروفون'"
        :title="isMuted ? 'فعال‌سازی میکروفون' : 'قطع میکروفون'"
        @click="emit('toggle-mute')"
      >
        <CallIcon :name="isMuted ? 'mic-off' : 'mic'" :size="22" />
      </button>

      <button
        type="button"
        class="video-ctrl-btn"
        :class="{ 'is-off': isCameraOff }"
        :aria-label="isCameraOff ? 'روشن کردن دوربین' : 'خاموش کردن دوربین'"
        :title="isCameraOff ? 'روشن کردن دوربین' : 'خاموش کردن دوربین'"
        @click="emit('toggle-camera')"
      >
        <CallIcon :name="isCameraOff ? 'video-off' : 'video'" :size="22" />
      </button>

      <button
        v-if="hasMultipleCameras"
        type="button"
        class="video-ctrl-btn"
        :disabled="isCameraOff"
        aria-label="تغییر دوربین"
        title="تغییر دوربین"
        @click="emit('switch-camera')"
      >
        <CallIcon name="switch-camera" :size="22" />
      </button>

      <button
        type="button"
        class="video-ctrl-btn is-hangup"
        aria-label="قطع تماس"
        title="قطع تماس"
        @click="emit('hangup')"
      >
        <CallIcon name="hangup" :size="22" />
      </button>
    </div>
  </div>
</template>

<style scoped>
.video-call-overlay {
  position: fixed;
  inset: 0;
  z-index: 350;
  background: #0b1120;
  color: #ffffff;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  padding: env(safe-area-inset-top, 0px) 0 env(safe-area-inset-bottom, 0px);
}

.video-call-topbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0.85rem 1.25rem;
  background: linear-gradient(180deg, rgba(11, 17, 32, 0.85) 0%, rgba(11, 17, 32, 0) 100%);
  z-index: 2;
}

.video-call-peer {
  display: flex;
  align-items: center;
  gap: 0.65rem;
  min-width: 0;
}

.video-call-name {
  font-size: 1rem;
  font-weight: 700;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.video-call-status {
  font-size: 0.8125rem;
  background: rgba(255, 255, 255, 0.16);
  padding: 0.15rem 0.6rem;
  border-radius: var(--radius-full);
  font-variant-numeric: tabular-nums;
}

.signal-bars {
  display: inline-flex;
  align-items: flex-end;
  gap: 2px;
  height: 14px;
  padding: 0 4px;
  flex-shrink: 0;
}

.signal-bar {
  width: 3px;
  border-radius: 1.5px;
  background: rgba(255, 255, 255, 0.25);
  transition: background-color 0.2s ease;
}

.signal-bar:nth-child(1) { height: 4px; }
.signal-bar:nth-child(2) { height: 7px; }
.signal-bar:nth-child(3) { height: 10px; }
.signal-bar:nth-child(4) { height: 13px; }

.signal-bars.is-good .signal-bar.active {
  background: #22c55e;
}

.signal-bars.is-fair .signal-bar.active {
  background: #f59e0b;
}

.signal-bars.is-poor .signal-bar.active {
  background: #ef4444;
}

.signal-bars.is-connecting .signal-bar.active {
  background: rgba(255, 255, 255, 0.7);
}

.video-minimize-btn {
  width: 40px;
  height: 40px;
  border-radius: var(--radius-full);
  border: 1px solid rgba(255, 255, 255, 0.2);
  background: rgba(255, 255, 255, 0.14);
  color: #ffffff;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  flex-shrink: 0;
  transition: background 0.15s ease;
}

.video-minimize-btn:hover {
  background: rgba(255, 255, 255, 0.24);
}

.video-call-stage {
  position: relative;
  flex: 1;
  min-height: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
}

.remote-video-el {
  width: 100%;
  height: 100%;
  object-fit: contain;
  background: #0b1120;
}

.remote-video-fallback {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 1rem;
  text-align: center;
  padding: 1.5rem;
}

.video-fallback-avatar {
  width: 96px;
  height: 96px;
  font-size: 2.25rem;
}

.video-fallback-label {
  font-size: 0.9375rem;
  color: rgba(255, 255, 255, 0.78);
}

.local-video-pip {
  position: absolute;
  bottom: 1rem;
  right: 1rem;
  width: 120px;
  height: 168px;
  border-radius: var(--radius-md);
  overflow: hidden;
  border: 2px solid rgba(255, 255, 255, 0.35);
  box-shadow: var(--shadow-2xl);
  background: #1e293b;
  z-index: 3;
}

.local-video-el {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.local-video-el.mirrored {
  transform: scaleX(-1);
}

.video-call-controls {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 1rem;
  padding: 1.15rem 1.25rem 1.5rem;
  background: linear-gradient(0deg, rgba(11, 17, 32, 0.9) 0%, rgba(11, 17, 32, 0) 100%);
  z-index: 2;
}

.video-ctrl-btn {
  width: 52px;
  height: 52px;
  border-radius: var(--radius-full);
  border: 1px solid rgba(255, 255, 255, 0.22);
  background: rgba(255, 255, 255, 0.16);
  color: #ffffff;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  transition: background 0.15s ease, transform 0.1s ease;
}

.video-ctrl-btn:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.26);
  transform: scale(1.05);
}

.video-ctrl-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.video-ctrl-btn.is-off {
  background: rgba(255, 255, 255, 0.92);
  color: #0f172a;
}

.video-ctrl-btn.is-hangup {
  background: var(--danger);
  border-color: transparent;
  color: #ffffff;
}

.video-ctrl-btn.is-hangup:hover {
  background: var(--danger-hover);
}

@media (max-width: 640px) {
  .local-video-pip {
    width: 96px;
    height: 136px;
    bottom: 0.75rem;
    right: 0.75rem;
  }
}
</style>

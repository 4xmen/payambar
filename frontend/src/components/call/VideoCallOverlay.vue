<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch, type Ref } from 'vue';
import type { ActiveCall } from '../../types';
import type {
  CallConnectionState,
  CameraFacingMode,
  ConnectionQualityLevel,
} from '../../composables/useCall';
import CallIcon from './CallIcon.vue';
import SignalBars from './SignalBars.vue';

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
  remoteMuted?: boolean;
  audioPlaybackBlocked?: boolean;
  facingMode?: CameraFacingMode;
  hasMultipleCameras?: boolean;
}>();

const emit = defineEmits<{
  (e: 'minimize'): void;
  (e: 'hangup'): void;
  (e: 'toggle-mute'): void;
  (e: 'toggle-camera'): void;
  (e: 'switch-camera'): void;
  (e: 'retry-audio'): void;
}>();

const remoteVideoRef = ref<HTMLVideoElement | null>(null);
const localVideoRef = ref<HTMLVideoElement | null>(null);
const stageRef = ref<HTMLElement | null>(null);
const videoFitMode = ref<'cover' | 'contain'>('cover');
const isSwapped = ref(false);
const pipOffset = ref({ x: 0, y: 0 });
let dragState: { startX: number; startY: number; origX: number; origY: number; moved: boolean } | null = null;

const pipSupported = computed(() => {
  return typeof document !== 'undefined' && Boolean(document.pictureInPictureEnabled);
});

const mainStream = computed(() => {
  if (isSwapped.value) {
    return props.localStream && !props.isCameraOff ? props.localStream : null;
  }
  return props.remoteVideoStream;
});

const pipStream = computed(() => {
  if (isSwapped.value) {
    return props.remoteVideoStream && !props.remoteCameraOff ? props.remoteVideoStream : null;
  }
  return props.localStream && !props.isCameraOff ? props.localStream : null;
});

const showMainFallback = computed(() => {
  if (isSwapped.value) {
    return Boolean(props.isCameraOff || !props.localStream);
  }
  return !props.remoteVideoStream || Boolean(props.remoteCameraOff);
});

const isWaitingForConnection = computed(() => {
  return props.connectionState === 'connecting' && !props.callDuration;
});

const statusText = computed(() => {
  if (props.connectionState === 'reconnecting') return 'در حال اتصال مجدد...';
  if (props.callDuration) return props.callDuration;
  return 'در حال اتصال...';
});

const fallbackLabel = computed(() => {
  if (isSwapped.value && props.isCameraOff) return 'دوربین شما خاموش است';
  if (props.remoteCameraOff) return 'دوربین مخاطب خاموش است';
  if (props.connectionState === 'reconnecting') return 'در حال اتصال مجدد...';
  if (isWaitingForConnection.value) return 'در حال اتصال...';
  if (!props.remoteVideoStream) return 'در حال دریافت تصویر...';
  return props.callDuration;
});

const isWeakSignal = computed(() => {
  return props.connectionState === 'reconnecting' || props.connectionQuality === 1;
});

function toggleVideoFit() {
  videoFitMode.value = videoFitMode.value === 'cover' ? 'contain' : 'cover';
}

async function togglePictureInPicture() {
  // After a swap the small element is the one playing the remote stream.
  const el = (isSwapped.value ? localVideoRef.value : remoteVideoRef.value) as (HTMLVideoElement & {
    requestPictureInPicture?: () => Promise<unknown>;
  }) | null;
  if (!el) return;
  try {
    if (document.pictureInPictureElement) {
      await document.exitPictureInPicture();
    } else if (typeof el.requestPictureInPicture === 'function') {
      await el.requestPictureInPicture();
    }
  } catch {
  }
}

function onPipPointerDown(e: PointerEvent) {
  dragState = {
    startX: e.clientX,
    startY: e.clientY,
    origX: pipOffset.value.x,
    origY: pipOffset.value.y,
    moved: false,
  };
  (e.currentTarget as HTMLElement | null)?.setPointerCapture?.(e.pointerId);
}

function onPipPointerMove(e: PointerEvent) {
  if (!dragState) return;
  const dx = e.clientX - dragState.startX;
  const dy = e.clientY - dragState.startY;
  if (Math.abs(dx) > 6 || Math.abs(dy) > 6) {
    dragState.moved = true;
  }
  if (!dragState.moved) return;
  const pipEl = e.currentTarget as HTMLElement | null;
  // offsetLeft/Top ignore the drag transform, so they are the room left to move.
  const maxX = Math.max(0, (pipEl?.offsetLeft || 256) - 16);
  const maxY = Math.max(0, (pipEl?.offsetTop || 336) - 16);
  pipOffset.value = {
    x: Math.max(-maxX, Math.min(0, dragState.origX + dx)),
    y: Math.max(-maxY, Math.min(0, dragState.origY + dy)),
  };
}

function onPipPointerUp() {
  if (!dragState) return;
  const wasTap = !dragState.moved;
  dragState = null;
  if (wasTap && props.remoteVideoStream && !props.remoteCameraOff) {
    if (document.pictureInPictureElement) {
      document.exitPictureInPicture().catch(() => {});
    }
    isSwapped.value = !isSwapped.value;
  }
}

function bindVideoElement(elRef: Ref<HTMLVideoElement | null>, getStream: () => MediaStream | null) {
  watch(
    [elRef, getStream],
    ([el, stream]) => {
      if (!el) return;
      if (el.srcObject !== stream) {
        el.srcObject = stream;
      }
      if (stream) {
        el.play().catch(() => {});
      }
    },
    { immediate: true }
  );
}

bindVideoElement(remoteVideoRef, () => mainStream.value);
bindVideoElement(localVideoRef, () => pipStream.value);

const HIDE_AFTER_MS = 3000;
const controlsVisible = ref(true);
let hideTimer: ReturnType<typeof setTimeout> | null = null;

// Only hide while there is video to watch and nothing needs attention.
const canAutoHide = computed(
  () =>
    props.connectionState === 'connected' &&
    !showMainFallback.value &&
    !props.audioPlaybackBlocked
);

function clearHideTimer() {
  if (hideTimer) clearTimeout(hideTimer);
  hideTimer = null;
}

function hasKeyboardFocus() {
  try {
    return Boolean(document.activeElement?.matches('.video-call-overlay :focus-visible'));
  } catch {
    return false;
  }
}

function showControls() {
  controlsVisible.value = true;
  clearHideTimer();
  if (!canAutoHide.value) return;
  hideTimer = setTimeout(() => {
    if (!hasKeyboardFocus()) controlsVisible.value = false;
  }, HIDE_AFTER_MS);
}

function onStageClick(e: MouseEvent) {
  if ((e.target as HTMLElement).closest('button, .local-video-pip')) return;
  if (controlsVisible.value && canAutoHide.value) {
    clearHideTimer();
    controlsVisible.value = false;
  } else {
    showControls();
  }
}

function onPointerMove(e: PointerEvent) {
  // Touch devices toggle by tapping instead.
  if (e.pointerType === 'mouse') showControls();
}

watch(canAutoHide, showControls, { immediate: true });
onUnmounted(clearHideTimer);

function onKey(e: KeyboardEvent) {
  if (e.key === 'Tab') showControls();
  if (e.key === 'Escape') {
    emit('minimize');
  }
}

onMounted(() => window.addEventListener('keydown', onKey));
onUnmounted(() => window.removeEventListener('keydown', onKey));
</script>

<template>
  <div
    class="video-call-overlay"
    :class="{ 'controls-hidden': !controlsVisible }"
    @pointermove="onPointerMove"
    @focusin="showControls"
    role="dialog"
    aria-modal="true"
    aria-label="تماس تصویری"
  >
    <div class="video-call-ambient" aria-hidden="true"></div>

    <header class="video-call-topbar">
      <div class="video-call-peer">
        <span class="video-call-peer-avatar" aria-hidden="true">
          <img
            v-if="activeCall.avatar_url"
            :src="activeCall.avatar_url"
            alt=""
          />
          <span v-else>{{ (activeCall.username || '?').charAt(0).toUpperCase() }}</span>
        </span>
        <div class="video-call-peer-meta">
          <span class="video-call-name">{{ activeCall.displayName || activeCall.username }}</span>
          <div class="video-call-sub">
            <span
              class="video-call-status"
              :class="{ 'is-poor': isWeakSignal, 'is-connecting': isWaitingForConnection }"
            >
              {{ statusText }}
            </span>
            <span v-if="remoteMuted" class="video-remote-muted-pill" title="مخاطب بی‌صدا است">
              <CallIcon name="mic-off" :size="11" />
              <span>بی‌صدا</span>
            </span>
            <SignalBars
              :connection-state="connectionState"
              :connection-quality="connectionQuality"
            />
          </div>
        </div>
      </div>

      <div class="video-topbar-actions">
        <button
          type="button"
          class="video-top-btn video-fit-btn"
          :aria-label="videoFitMode === 'cover' ? 'نمایش کامل تصویر' : 'پر کردن صفحه'"
          :title="videoFitMode === 'cover' ? 'نمایش کامل تصویر' : 'پر کردن صفحه'"
          @click="toggleVideoFit"
        >
          <CallIcon name="fit" :size="17" />
        </button>

        <button
          v-if="pipSupported && remoteVideoStream && !remoteCameraOff"
          type="button"
          class="video-top-btn"
          aria-label="تصویر در تصویر"
          title="تصویر در تصویر"
          @click="togglePictureInPicture"
        >
          <CallIcon name="pip" :size="17" />
        </button>

        <button
          type="button"
          class="video-minimize-btn"
          @click="emit('minimize')"
          aria-label="کوچک کردن پنجره تماس"
          title="بازگشت به گفتگو"
        >
          <CallIcon name="minimize" :size="18" />
        </button>
      </div>
    </header>

    <div ref="stageRef" class="video-call-stage" @click="onStageClick">
      <button
        v-if="audioPlaybackBlocked"
        type="button"
        class="video-audio-unlock-banner"
        @click="emit('retry-audio')"
      >
        <CallIcon name="volume" :size="16" />
        <span>پخش صدا مسدود شده است؛ برای فعال‌سازی ضربه بزنید</span>
      </button>

      <video
        v-show="!showMainFallback"
        ref="remoteVideoRef"
        class="remote-video-el"
        :class="{
          'is-contain': videoFitMode === 'contain',
          mirrored: isSwapped && facingMode !== 'environment',
        }"
        autoplay
        playsinline
        muted
      ></video>

      <transition name="fade">
        <div v-if="showMainFallback" class="remote-video-fallback">
          <div class="video-fallback-avatar-wrap">
            <span
              v-if="isWaitingForConnection || connectionState === 'reconnecting'"
              class="video-fallback-ring"
              aria-hidden="true"
            ></span>
            <div class="call-avatar video-fallback-avatar">
              <img
                v-if="activeCall.avatar_url"
                :src="activeCall.avatar_url"
                class="avatar-img"
                alt="Avatar"
              />
              <span v-else>{{ (activeCall.username || '?').charAt(0).toUpperCase() }}</span>
            </div>
          </div>
          <p class="video-fallback-label">{{ fallbackLabel }}</p>
          <p v-if="isWaitingForConnection" class="video-fallback-hint">
            در حال برقراری ارتباط امن...
          </p>
        </div>
      </transition>

      <div
        class="local-video-pip"
        :class="{
          'is-off': !pipStream,
          'is-swappable': Boolean(remoteVideoStream && !remoteCameraOff),
        }"
        :style="{ transform: `translate3d(${pipOffset.x}px, ${pipOffset.y}px, 0)` }"
        @pointerdown="onPipPointerDown"
        @pointermove="onPipPointerMove"
        @pointerup="onPipPointerUp"
        @pointercancel="onPipPointerUp"
      >
        <video
          v-show="Boolean(pipStream)"
          ref="localVideoRef"
          class="local-video-el"
          :class="{ mirrored: !isSwapped && facingMode !== 'environment' }"
          autoplay
          playsinline
          muted
        ></video>
        <div v-if="!pipStream" class="local-video-placeholder">
          <span v-if="!localStream" class="local-video-spinner" aria-hidden="true"></span>
          <CallIcon v-else :name="isCameraOff ? 'video-off' : 'video'" :size="20" />
        </div>
        <span v-if="!isSwapped && isCameraOff" class="local-video-chip">دوربین خاموش</span>
      </div>
    </div>

    <footer class="video-call-controls">
      <div class="video-controls-dock">
        <div class="video-ctrl-item">
          <button
            type="button"
            class="video-ctrl-btn"
            :class="{ 'is-off': isMuted }"
            :aria-label="isMuted ? 'روشن کردن میکروفون' : 'قطع میکروفون'"
            :title="isMuted ? 'روشن کردن میکروفون' : 'قطع میکروفون'"
            @click="emit('toggle-mute')"
          >
            <CallIcon :name="isMuted ? 'mic-off' : 'mic'" :size="22" />
          </button>
          <span class="video-ctrl-label">{{ isMuted ? 'بی‌صدا' : 'میکروفون' }}</span>
        </div>

        <div class="video-ctrl-item">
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
          <span class="video-ctrl-label">{{ isCameraOff ? 'دوربین خاموش' : 'دوربین' }}</span>
        </div>

        <div v-if="hasMultipleCameras" class="video-ctrl-item">
          <button
            type="button"
            class="video-ctrl-btn"
            :disabled="isCameraOff"
            aria-label="تغییر دوربین"
            title="تغییر دوربین"
            @click="emit('switch-camera')"
          >
            <CallIcon name="switch-camera" :size="22" />
          </button>
          <span class="video-ctrl-label">چرخش دوربین</span>
        </div>

        <div class="video-ctrl-item">
          <button
            type="button"
            class="video-ctrl-btn is-hangup"
            aria-label="قطع تماس"
            title="قطع تماس"
            @click="emit('hangup')"
          >
            <CallIcon name="hangup" :size="22" />
          </button>
          <span class="video-ctrl-label">قطع تماس</span>
        </div>
      </div>
    </footer>
  </div>
</template>

<style scoped>
.video-call-overlay {
  position: fixed;
  inset: 0;
  z-index: 1200;
  background:
    radial-gradient(90% 60% at 50% 0%, #1b2740 0%, rgba(11, 17, 32, 0) 60%),
    #080d17;
  color: #ffffff;
  overflow: hidden;
  overscroll-behavior: contain;
}

.video-call-ambient {
  position: absolute;
  inset: 0;
  pointer-events: none;
  background:
    radial-gradient(45% 35% at 85% 15%, rgba(59, 130, 246, 0.16) 0%, transparent 70%),
    radial-gradient(45% 35% at 12% 82%, rgba(34, 197, 94, 0.12) 0%, transparent 70%);
}

.video-call-topbar {
  position: absolute;
  inset: 0 0 auto;
  transition: opacity 0.25s ease, transform 0.25s ease;
  z-index: 4;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  padding: calc(0.75rem + env(safe-area-inset-top, 0px)) 1rem 0.75rem;
  background: linear-gradient(180deg, rgba(5, 9, 18, 0.8) 0%, rgba(5, 9, 18, 0) 100%);
}

.video-call-peer {
  display: flex;
  align-items: center;
  gap: 0.65rem;
  min-width: 0;
}

.video-call-peer-avatar {
  width: 38px;
  height: 38px;
  border-radius: 50%;
  background: linear-gradient(145deg, #334155, #1e293b);
  border: 1px solid rgba(255, 255, 255, 0.18);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 0.9375rem;
  font-weight: 700;
  overflow: hidden;
  flex-shrink: 0;
}

.video-call-peer-avatar img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.video-call-peer-meta {
  display: flex;
  flex-direction: column;
  gap: 0.15rem;
  min-width: 0;
}

.video-call-name {
  font-size: 0.9375rem;
  font-weight: 700;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  line-height: 1.3;
}

.video-call-sub {
  display: flex;
  align-items: center;
  gap: 0.35rem;
  min-width: 0;
}

.video-call-status {
  font-size: 0.75rem;
  color: rgba(255, 255, 255, 0.82);
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.3px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.video-call-status.is-connecting {
  color: rgba(255, 255, 255, 0.65);
}

.video-call-status.is-poor {
  color: #fca5a5;
}

.video-remote-muted-pill {
  display: inline-flex;
  align-items: center;
  gap: 0.25rem;
  padding: 0.1rem 0.45rem;
  border-radius: 999px;
  background: rgba(239, 68, 68, 0.28);
  color: #fecaca;
  font-size: 0.65rem;
  font-weight: 600;
  flex-shrink: 0;
}

.video-topbar-actions {
  display: inline-flex;
  align-items: center;
  gap: 0.45rem;
  flex-shrink: 0;
}

.video-minimize-btn,
.video-top-btn {
  width: 38px;
  height: 38px;
  border-radius: 50%;
  border: 1px solid rgba(255, 255, 255, 0.16);
  background: rgba(255, 255, 255, 0.1);
  color: #ffffff;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  flex-shrink: 0;
  backdrop-filter: blur(10px);
  -webkit-backdrop-filter: blur(10px);
  transition: background 0.15s ease, transform 0.12s ease;
}

.video-minimize-btn:hover,
.video-top-btn:hover {
  background: rgba(255, 255, 255, 0.2);
}

.video-minimize-btn:active,
.video-top-btn:active {
  transform: scale(0.94);
}

.video-call-stage {
  position: absolute;
  inset: 0;
  z-index: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
}

.video-audio-unlock-banner {
  position: absolute;
  top: calc(4.5rem + env(safe-area-inset-top, 0px));
  z-index: 5;
  display: inline-flex;
  align-items: center;
  gap: 0.45rem;
  padding: 0.5rem 0.9rem;
  border-radius: 999px;
  border: 1px solid rgba(251, 191, 36, 0.45);
  background: rgba(245, 158, 11, 0.25);
  color: #fef3c7;
  font-family: inherit;
  font-size: 0.78rem;
  font-weight: 600;
  cursor: pointer;
  backdrop-filter: blur(10px);
}

.remote-video-el {
  width: 100%;
  height: 100%;
  object-fit: cover;
  background: #080d17;
}

.remote-video-el.is-contain {
  object-fit: contain;
}

.remote-video-el.mirrored {
  transform: scaleX(-1);
}

.remote-video-fallback {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 1rem;
  text-align: center;
  padding: 1.5rem;
}

.video-fallback-avatar-wrap {
  position: relative;
  width: 112px;
  height: 112px;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.video-fallback-avatar {
  position: relative;
  width: 112px;
  height: 112px;
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 2.5rem;
  font-weight: 700;
  color: #ffffff;
  overflow: hidden;
  background: linear-gradient(145deg, #2d3d5c, #1a2438);
  border: 2px solid rgba(255, 255, 255, 0.18);
  box-shadow: 0 24px 60px -20px rgba(0, 0, 0, 0.9);
}

.video-fallback-avatar .avatar-img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  border-radius: 50%;
  display: block;
}

.video-fallback-ring {
  position: absolute;
  inset: -10px;
  border-radius: 50%;
  border: 2px solid rgba(74, 222, 128, 0.45);
  animation: videoConnectRing 2s cubic-bezier(0.215, 0.61, 0.355, 1) infinite;
  pointer-events: none;
}

@keyframes videoConnectRing {
  0% {
    transform: scale(0.92);
    opacity: 0.8;
  }
  100% {
    transform: scale(1.35);
    opacity: 0;
  }
}

.video-fallback-label {
  font-size: 0.9375rem;
  font-weight: 500;
  color: rgba(255, 255, 255, 0.86);
}

.video-fallback-hint {
  margin-top: -0.65rem;
  font-size: 0.75rem;
  color: rgba(255, 255, 255, 0.5);
}

.local-video-pip {
  position: absolute;
  bottom: calc(8rem + env(safe-area-inset-bottom, 0px));
  right: 1rem;
  width: 116px;
  height: 164px;
  border-radius: 16px;
  overflow: hidden;
  border: 2px solid rgba(255, 255, 255, 0.28);
  box-shadow: 0 18px 40px -14px rgba(0, 0, 0, 0.85);
  background: #162033;
  z-index: 3;
  touch-action: none;
  transition: border-color 0.2s ease, bottom 0.25s ease;
}

.local-video-pip.is-swappable {
  cursor: pointer;
}

.local-video-pip.is-off {
  border-color: rgba(255, 255, 255, 0.14);
}

.local-video-el {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.local-video-el.mirrored {
  transform: scaleX(-1);
}

.local-video-placeholder {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  color: rgba(255, 255, 255, 0.6);
  background: linear-gradient(160deg, #1d2941, #101827);
}

.local-video-spinner {
  width: 22px;
  height: 22px;
  border-radius: 50%;
  border: 2px solid rgba(255, 255, 255, 0.2);
  border-top-color: rgba(255, 255, 255, 0.85);
  animation: callSpin 0.8s linear infinite;
}

.local-video-chip {
  position: absolute;
  bottom: 0.4rem;
  left: 0.4rem;
  right: 0.4rem;
  padding: 0.15rem 0.3rem;
  border-radius: 6px;
  background: rgba(5, 9, 18, 0.75);
  font-size: 0.5625rem;
  font-weight: 600;
  color: rgba(255, 255, 255, 0.85);
  text-align: center;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.video-call-controls {
  position: absolute;
  inset: auto 0 0;
  transition: opacity 0.25s ease, transform 0.25s ease;
  z-index: 3;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 0.5rem 1rem calc(1.1rem + env(safe-area-inset-bottom, 0px));
}

.controls-hidden .video-call-topbar {
  opacity: 0;
  transform: translateY(-12px);
  pointer-events: none;
}

.controls-hidden .video-call-controls {
  opacity: 0;
  transform: translateY(12px);
  pointer-events: none;
}

.controls-hidden .local-video-pip {
  bottom: calc(1rem + env(safe-area-inset-bottom, 0px));
}

.video-controls-dock {
  display: flex;
  align-items: flex-start;
  justify-content: center;
  gap: 0.35rem;
  padding: 0.75rem 0.9rem 0.65rem;
  border-radius: 26px;
  background: rgba(17, 25, 40, 0.72);
  border: 1px solid rgba(255, 255, 255, 0.1);
  box-shadow: 0 18px 40px -16px rgba(0, 0, 0, 0.85);
  backdrop-filter: blur(18px);
  -webkit-backdrop-filter: blur(18px);
}

.video-ctrl-item {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 0.35rem;
  min-width: 64px;
}

.video-ctrl-btn {
  width: 52px;
  height: 52px;
  border-radius: 50%;
  border: 1px solid rgba(255, 255, 255, 0.14);
  background: rgba(255, 255, 255, 0.1);
  color: #ffffff;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  transition: background 0.15s ease, transform 0.1s ease, color 0.15s ease;
}

.video-ctrl-btn:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.2);
  transform: translateY(-1px);
}

.video-ctrl-btn:active:not(:disabled) {
  transform: scale(0.94);
}

.video-ctrl-btn:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.video-ctrl-btn.is-off {
  background: rgba(255, 255, 255, 0.94);
  color: #0f172a;
}

.video-ctrl-btn.is-hangup {
  background: linear-gradient(145deg, #ef4444, #dc2626);
  border-color: transparent;
  color: #ffffff;
  box-shadow: 0 10px 24px -8px rgba(220, 38, 38, 0.7);
}

.video-ctrl-btn.is-hangup:hover {
  background: linear-gradient(145deg, #f05252, #b91c1c);
}

.video-ctrl-label {
  font-size: 0.6875rem;
  font-weight: 500;
  color: rgba(255, 255, 255, 0.72);
  white-space: nowrap;
  line-height: 1.2;
}

@media (max-width: 640px) {
  .local-video-pip {
    width: 92px;
    height: 130px;
    right: 0.6rem;
    border-radius: 14px;
  }

  .video-controls-dock {
    gap: 0.1rem;
    padding: 0.65rem 0.55rem 0.55rem;
    width: min(100%, 360px);
    justify-content: space-around;
  }

  .video-ctrl-item {
    min-width: 0;
    flex: 1;
  }

  .video-ctrl-btn {
    width: 48px;
    height: 48px;
  }

  .video-ctrl-label {
    font-size: 0.625rem;
  }
}

@media (prefers-reduced-motion: reduce) {
  .video-call-topbar,
  .video-call-controls,
  .local-video-pip {
    transition: none;
  }

  .video-fallback-ring,
  .local-video-spinner {
    animation: none;
    opacity: 0.4;
  }
}
</style>

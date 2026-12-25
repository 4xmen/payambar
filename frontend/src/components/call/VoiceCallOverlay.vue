<script setup lang="ts">
import { computed, onMounted, onUnmounted } from 'vue';
import type { ActiveCall } from '../../types';
import type { CallConnectionState, ConnectionQualityLevel } from '../../composables/useCall';
import CallIcon from './CallIcon.vue';
import SignalBars from './SignalBars.vue';

const props = withDefaults(
  defineProps<{
    activeCall: ActiveCall;
    callDuration: string;
    connectionState?: CallConnectionState;
    connectionQuality?: ConnectionQualityLevel;
    isMuted?: boolean;
    remoteMuted?: boolean;
    isSpeaking?: boolean;
    micLevel?: number;
    remoteSpeaking?: boolean;
    remoteAudioLevel?: number;
    audioPlaybackBlocked?: boolean;
  }>(),
  {
    remoteSpeaking: undefined,
  }
);

const emit = defineEmits<{
  (e: 'minimize'): void;
  (e: 'hangup'): void;
  (e: 'toggle-mute'): void;
  (e: 'retry-audio'): void;
}>();

const isConnecting = computed(() => {
  return !props.callDuration && props.connectionState !== 'reconnecting';
});

const isWeakSignal = computed(() => {
  return props.connectionState === 'reconnecting' || props.connectionQuality === 1;
});

const statusText = computed(() => {
  if (props.connectionState === 'reconnecting') return 'در حال اتصال مجدد...';
  if (props.callDuration) return props.callDuration;
  return 'در حال اتصال...';
});

const peerVoice = computed(() => {
  if (props.remoteSpeaking !== undefined) {
    if (props.remoteMuted || props.connectionState !== 'connected') {
      return { active: false, level: 0 };
    }
    const level =
      typeof props.remoteAudioLevel === 'number' && Number.isFinite(props.remoteAudioLevel)
        ? Math.max(0, Math.min(1, props.remoteAudioLevel))
        : props.remoteSpeaking
          ? 0.6
          : 0;
    return { active: Boolean(props.remoteSpeaking), level };
  }
  if (props.isMuted || props.connectionState !== 'connected') {
    return { active: false, level: 0 };
  }
  const level =
    typeof props.micLevel === 'number' && Number.isFinite(props.micLevel)
      ? Math.max(0, Math.min(1, props.micLevel))
      : props.isSpeaking
        ? 0.6
        : 0;
  return { active: Boolean(props.isSpeaking), level };
});

const isSpeakingActive = computed(() => peerVoice.value.active);

const effectiveLocalLevel = computed(() => {
  if (props.isMuted || props.connectionState !== 'connected') return 0;
  if (typeof props.micLevel === 'number' && Number.isFinite(props.micLevel)) {
    return Math.max(0, Math.min(1, props.micLevel));
  }
  return props.isSpeaking ? 0.6 : 0;
});

const avatarScale = computed(() => 1 + peerVoice.value.level * 0.06);

const barWeights = [0.55, 0.85, 1, 0.75, 0.5];
const meterBars = computed(() => {
  const level = effectiveLocalLevel.value;
  return barWeights.map((weight) => Math.round(4 + level * weight * 16));
});

const showLevelMeter = computed(() => {
  return props.connectionState === 'connected' && !props.isMuted;
});

function onKey(e: KeyboardEvent) {
  if (e.key === 'Escape') {
    emit('minimize');
  }
}

onMounted(() => window.addEventListener('keydown', onKey));
onUnmounted(() => window.removeEventListener('keydown', onKey));
</script>

<template>
  <div class="voice-call-overlay" role="dialog" aria-modal="true" aria-label="تماس صوتی">
    <div class="voice-call-ambient" aria-hidden="true">
      <span class="voice-ambient-blob voice-ambient-blob--one"></span>
      <span class="voice-ambient-blob voice-ambient-blob--two"></span>
    </div>

    <header class="voice-call-topbar">
      <button
        type="button"
        class="voice-minimize-btn"
        aria-label="بازگشت به گفتگو"
        title="بازگشت به گفتگو"
        @click="emit('minimize')"
      >
        <CallIcon name="minimize" :size="18" />
      </button>

      <span class="voice-top-badge">
        <CallIcon name="phone" :size="14" />
        تماس صوتی
      </span>

      <SignalBars
        :connection-state="connectionState"
        :connection-quality="connectionQuality"
      />
    </header>

    <main class="voice-call-stage">
      <button
        v-if="audioPlaybackBlocked"
        type="button"
        class="call-audio-unlock-banner"
        @click="emit('retry-audio')"
      >
        <CallIcon name="volume" :size="16" />
        <span>پخش صدا مسدود شده است؛ برای فعال‌سازی ضربه بزنید</span>
      </button>

      <div
        class="voice-avatar-wrap"
        :class="{
          'is-speaking': isSpeakingActive,
          'is-connecting': isConnecting,
          'is-poor': connectionState === 'reconnecting',
        }"
      >
        <span class="voice-avatar-halo" aria-hidden="true"></span>
        <transition name="fade">
          <span v-if="isSpeakingActive" class="voice-avatar-ring" aria-hidden="true"></span>
        </transition>
        <div class="voice-avatar" :style="{ transform: `scale(${avatarScale})` }">
          <img
            v-if="activeCall.avatar_url"
            :src="activeCall.avatar_url"
            class="avatar-img"
            alt="Avatar"
          />
          <span v-else>{{ (activeCall.username || '?').charAt(0).toUpperCase() }}</span>
        </div>
        <span class="voice-type-badge" aria-hidden="true">
          <CallIcon :name="remoteMuted ? 'mic-off' : 'phone'" :size="16" />
        </span>
      </div>

      <h2 class="voice-peer-name">{{ activeCall.displayName || activeCall.username }}</h2>
      <p v-if="activeCall.username" class="voice-handle" dir="ltr">@{{ activeCall.username }}</p>

      <div
        class="voice-call-status"
        :class="{ 'is-poor': isWeakSignal, 'is-connecting': isConnecting }"
        role="status"
      >
        <span
          class="status-dot"
          :class="connectionState === 'reconnecting' ? 'calling-dot' : (isConnecting ? 'calling-dot' : 'ringing-dot')"
        ></span>
        <span>{{ statusText }}</span>
      </div>

      <p v-if="remoteMuted" class="voice-remote-muted-pill">
        <CallIcon name="mic-off" :size="13" />
        <span>میکروفون مخاطب بسته است</span>
      </p>

      <p v-if="isMuted && connectionState !== 'reconnecting'" class="voice-muted-hint">
        میکروفون شما قطع است
      </p>

      <p v-if="connectionState === 'reconnecting'" class="voice-reconnect-hint">
        اتصال شما ناپایدار است؛ لطفاً منتظر بمانید
      </p>
      <p v-else-if="isConnecting" class="voice-connect-hint">
        در حال برقراری ارتباط امن...
      </p>
    </main>

    <footer class="voice-call-controls">
      <div class="voice-controls-dock">
        <div class="voice-ctrl-item">
          <button
            type="button"
            class="voice-ctrl-btn"
            :class="{ 'is-off': isMuted }"
            :aria-label="isMuted ? 'روشن کردن میکروفون' : 'قطع میکروفون'"
            :title="isMuted ? 'روشن کردن میکروفون' : 'قطع میکروفون'"
            @click="emit('toggle-mute')"
          >
            <CallIcon :name="isMuted ? 'mic-off' : 'mic'" :size="showLevelMeter ? 20 : 24" />
            <span v-if="showLevelMeter" class="voice-level-meter" aria-hidden="true">
              <span
                v-for="(barHeight, index) in meterBars"
                :key="index"
                :style="{ height: `${barHeight}px` }"
              ></span>
            </span>
          </button>
          <span class="voice-ctrl-label">{{ isMuted ? 'بی‌صدا' : 'میکروفون' }}</span>
        </div>

        <div class="voice-ctrl-item">
          <button
            type="button"
            class="voice-ctrl-btn is-hangup"
            aria-label="قطع تماس"
            title="قطع تماس"
            @click="emit('hangup')"
          >
            <CallIcon name="hangup" :size="24" />
          </button>
          <span class="voice-ctrl-label">قطع تماس</span>
        </div>
      </div>
    </footer>
  </div>
</template>

<style scoped>
.voice-call-overlay {
  position: fixed;
  inset: 0;
  z-index: 1200;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  padding: env(safe-area-inset-top, 0px) 0 env(safe-area-inset-bottom, 0px);
  color: #ffffff;
  background:
    radial-gradient(110% 70% at 50% 0%, #1b2942 0%, rgba(9, 14, 26, 0) 58%),
    linear-gradient(170deg, #0d1424 0%, #070b14 100%);
  overflow: hidden;
  overscroll-behavior: contain;
}

.voice-call-ambient {
  position: absolute;
  inset: 0;
  pointer-events: none;
  overflow: hidden;
}

.voice-ambient-blob {
  position: absolute;
  border-radius: 50%;
  filter: blur(70px);
  opacity: 0.5;
}

.voice-ambient-blob--one {
  width: 280px;
  height: 280px;
  top: -90px;
  right: -70px;
  background: rgba(59, 130, 246, 0.28);
}

.voice-ambient-blob--two {
  width: 320px;
  height: 320px;
  bottom: -130px;
  left: -80px;
  background: rgba(34, 197, 94, 0.18);
}

.voice-call-topbar {
  position: relative;
  z-index: 4;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  padding: 0.85rem 1.1rem;
}

.voice-minimize-btn {
  width: 42px;
  height: 42px;
  border-radius: 50%;
  border: 1px solid rgba(255, 255, 255, 0.16);
  background: rgba(255, 255, 255, 0.1);
  color: #ffffff;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  backdrop-filter: blur(10px);
  -webkit-backdrop-filter: blur(10px);
  transition: background 0.15s ease, transform 0.12s ease;
}

.voice-minimize-btn:hover {
  background: rgba(255, 255, 255, 0.2);
}

.voice-minimize-btn:active {
  transform: scale(0.94);
}

.voice-top-badge {
  display: inline-flex;
  align-items: center;
  gap: 0.4rem;
  padding: 0.35rem 0.8rem;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.08);
  border: 1px solid rgba(255, 255, 255, 0.12);
  font-size: 0.75rem;
  font-weight: 600;
  color: rgba(255, 255, 255, 0.86);
  backdrop-filter: blur(10px);
  -webkit-backdrop-filter: blur(10px);
}

.call-audio-unlock-banner {
  display: inline-flex;
  align-items: center;
  gap: 0.45rem;
  padding: 0.5rem 0.9rem;
  margin-bottom: 0.85rem;
  border-radius: 999px;
  border: 1px solid rgba(251, 191, 36, 0.45);
  background: rgba(245, 158, 11, 0.2);
  color: #fef3c7;
  font-family: inherit;
  font-size: 0.78rem;
  font-weight: 600;
  cursor: pointer;
}

.voice-call-stage {
  position: relative;
  z-index: 2;
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 0.4rem;
  padding: 1rem 1.5rem;
  text-align: center;
}

.voice-avatar-wrap {
  position: relative;
  width: 148px;
  height: 148px;
  display: flex;
  align-items: center;
  justify-content: center;
  margin-bottom: 1.4rem;
  flex-shrink: 0;
}

.voice-avatar-halo {
  position: absolute;
  inset: -10px;
  border-radius: 50%;
  border: 1px solid rgba(255, 255, 255, 0.12);
  pointer-events: none;
  transition: border-color 0.25s ease;
}

.voice-avatar-ring {
  position: absolute;
  inset: 0;
  border-radius: 50%;
  border: 2px solid rgba(74, 222, 128, 0.55);
  animation: voiceRipple 1.4s cubic-bezier(0.215, 0.61, 0.355, 1) infinite;
  pointer-events: none;
}

.voice-avatar-wrap.is-poor .voice-avatar-halo {
  border-color: rgba(248, 113, 113, 0.45);
}

@keyframes voiceRipple {
  0% {
    transform: scale(0.94);
    opacity: 0.75;
  }
  100% {
    transform: scale(1.42);
    opacity: 0;
  }
}

.voice-avatar {
  position: relative;
  z-index: 1;
  width: 116px;
  height: 116px;
  border-radius: 50%;
  background: linear-gradient(145deg, #34435f, #1b2538);
  border: 2px solid rgba(255, 255, 255, 0.22);
  box-shadow: 0 28px 60px -20px rgba(0, 0, 0, 0.9);
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 2.75rem;
  font-weight: 700;
  overflow: hidden;
  transition: transform 90ms linear, box-shadow 0.25s ease;
  will-change: transform;
}

.voice-avatar-wrap.is-speaking .voice-avatar {
  box-shadow: 0 28px 60px -20px rgba(0, 0, 0, 0.9), 0 0 0 3px rgba(74, 222, 128, 0.26);
}

.voice-avatar img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.voice-type-badge {
  position: absolute;
  z-index: 2;
  bottom: 6px;
  inset-inline-end: 6px;
  width: 36px;
  height: 36px;
  border-radius: 50%;
  background: linear-gradient(145deg, #22c55e, #16a34a);
  border: 3px solid #0d1424;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: #ffffff;
  box-shadow: 0 8px 18px -6px rgba(22, 163, 74, 0.7);
}

.voice-peer-name {
  font-size: 1.625rem;
  font-weight: 700;
  line-height: 1.3;
  color: #ffffff;
  margin: 0;
}

.voice-handle {
  font-size: 0.8125rem;
  color: rgba(255, 255, 255, 0.5);
  margin-top: -0.15rem;
}

.voice-call-status {
  display: inline-flex;
  align-items: center;
  gap: 0.5rem;
  margin-top: 0.55rem;
  padding: 0.35rem 0.85rem;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.08);
  border: 1px solid rgba(255, 255, 255, 0.1);
  font-size: 0.875rem;
  font-weight: 600;
  color: rgba(255, 255, 255, 0.9);
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.4px;
}

.voice-call-status.is-connecting {
  color: rgba(255, 255, 255, 0.7);
}

.voice-call-status.is-poor {
  background: rgba(239, 68, 68, 0.18);
  border-color: rgba(239, 68, 68, 0.3);
  color: #fecaca;
}

.voice-remote-muted-pill {
  display: inline-flex;
  align-items: center;
  gap: 0.35rem;
  margin-top: 0.4rem;
  padding: 0.25rem 0.65rem;
  border-radius: 999px;
  background: rgba(239, 68, 68, 0.2);
  border: 1px solid rgba(239, 68, 68, 0.3);
  color: #fecaca;
  font-size: 0.75rem;
}

.voice-level-meter {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  height: 20px;
  margin-inline-start: 3px;
}

.voice-level-meter span {
  width: 3px;
  height: 4px;
  min-height: 4px;
  border-radius: 999px;
  background: linear-gradient(180deg, #4ade80, #22c55e);
  opacity: 0.85;
  transition: height 90ms linear;
  will-change: height;
}

.voice-muted-hint {
  margin-top: 0.65rem;
  font-size: 0.75rem;
  color: rgba(255, 255, 255, 0.5);
}

.voice-connect-hint,
.voice-reconnect-hint {
  margin-top: 0.2rem;
  font-size: 0.75rem;
  color: rgba(255, 255, 255, 0.48);
}

.voice-reconnect-hint {
  color: #fca5a5;
}

.voice-call-controls {
  position: relative;
  z-index: 2;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 0.75rem 1.25rem 1.4rem;
}

.voice-controls-dock {
  display: flex;
  align-items: flex-start;
  justify-content: center;
  gap: 1.25rem;
  padding: 0.85rem 1.5rem 0.7rem;
  border-radius: 28px;
  background: rgba(17, 25, 40, 0.72);
  border: 1px solid rgba(255, 255, 255, 0.1);
  box-shadow: 0 18px 40px -16px rgba(0, 0, 0, 0.85);
  backdrop-filter: blur(18px);
  -webkit-backdrop-filter: blur(18px);
}

.voice-ctrl-item {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 0.45rem;
  min-width: 86px;
}

.voice-ctrl-btn {
  width: 58px;
  height: 58px;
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

.voice-ctrl-btn:hover {
  background: rgba(255, 255, 255, 0.2);
  transform: translateY(-1px);
}

.voice-ctrl-btn:active {
  transform: scale(0.94);
}

.voice-ctrl-btn.is-off {
  background: rgba(255, 255, 255, 0.94);
  color: #0f172a;
}

.voice-ctrl-btn.is-hangup {
  background: linear-gradient(145deg, #ef4444, #dc2626);
  border-color: transparent;
  color: #ffffff;
  box-shadow: 0 10px 24px -8px rgba(220, 38, 38, 0.7);
}

.voice-ctrl-btn.is-hangup:hover {
  background: linear-gradient(145deg, #f05252, #b91c1c);
}

.voice-ctrl-label {
  font-size: 0.6875rem;
  font-weight: 500;
  color: rgba(255, 255, 255, 0.72);
  white-space: nowrap;
}

@media (max-width: 640px) {
  .voice-avatar-wrap {
    width: 128px;
    height: 128px;
    margin-bottom: 1.2rem;
  }

  .voice-avatar {
    width: 100px;
    height: 100px;
    font-size: 2.35rem;
  }

  .voice-peer-name {
    font-size: 1.375rem;
  }

  .voice-controls-dock {
    gap: 0.75rem;
    padding: 0.75rem 1rem 0.6rem;
  }

  .voice-ctrl-item {
    min-width: 78px;
  }

  .voice-ctrl-btn {
    width: 54px;
    height: 54px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .voice-avatar-ring {
    animation: none;
    opacity: 0.25;
  }
  .voice-level-meter span {
    transition: none;
  }
}
</style>

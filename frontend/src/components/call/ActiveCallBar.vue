<script setup lang="ts">
import { computed } from 'vue';
import type { ActiveCall } from '../../types';
import type { CallConnectionState, ConnectionQualityLevel } from '../../composables/useCall';
import CallIcon from './CallIcon.vue';
import SignalBars from './SignalBars.vue';

const props = defineProps<{
  activeCall: ActiveCall;
  callDuration: string;
  connectionState?: CallConnectionState;
  connectionQuality?: ConnectionQualityLevel;
  chatListOpen: boolean;
  currentConversationId: number | null;
  isMuted?: boolean;
  isSpeaking?: boolean;
}>();

const emit = defineEmits<{
  (e: 'return-to-chat'): void;
  (e: 'hangup'): void;
  (e: 'toggle-mute'): void;
  (e: 'expand-video'): void;
}>();

const statusBadgeText = computed(() => {
  if (props.connectionState === 'reconnecting') return 'در حال اتصال مجدد...';
  if (props.callDuration) return props.callDuration;
  if (props.connectionState === 'connecting') return 'در حال اتصال...';
  return '';
});

const showSignalBars = computed(() => {
  return props.connectionState === 'reconnecting' || (props.connectionQuality ?? 0) > 0;
});
</script>

<template>
  <div class="active-call-bar" role="status" @click="emit('return-to-chat')">
    <div class="active-call-info">
      <span class="pulse-icon" :class="{ 'is-speaking': isSpeaking }">●</span>
      <span class="active-call-title">
        در حال مکالمه با {{ activeCall.displayName || activeCall.username }}
      </span>
      <span
        v-if="statusBadgeText"
        class="call-timer-badge"
        :class="{ 'is-reconnecting': connectionState === 'reconnecting' }"
      >
        {{ statusBadgeText }}
      </span>
      <SignalBars
        v-if="showSignalBars"
        :connection-state="connectionState"
        :connection-quality="connectionQuality"
      />
    </div>
    <div class="active-call-actions">
      <button
        type="button"
        class="btn-mute-call"
        :class="{ 'is-muted': isMuted }"
        :title="isMuted ? 'فعال‌سازی میکروفون (بی‌صدا)' : 'قطع میکروفون'"
        :aria-label="isMuted ? 'فعال‌سازی میکروفون' : 'قطع میکروفون'"
        @click.stop="emit('toggle-mute')"
      >
        <CallIcon :name="isMuted ? 'mic-off' : 'mic'" :size="16" />
      </button>

      <button
        v-if="activeCall.callType === 'video'"
        type="button"
        class="btn-expand-video"
        @click.stop="emit('expand-video')"
      >
        نمایش تصویر
      </button>

      <transition name="fade">
        <button
          type="button"
          class="btn-return-call"
          v-if="chatListOpen || Number(currentConversationId) !== Number(activeCall.user_id)"
          @click.stop="emit('return-to-chat')"
        >
          بازگشت به چت
        </button>
      </transition>
      <button type="button" class="btn-hangup" @click.stop="emit('hangup')">
        قطع تماس
      </button>
    </div>
  </div>
</template>

<style scoped>
.call-timer-badge.is-reconnecting {
  background: rgba(239, 68, 68, 0.28);
  color: #fecaca;
}
</style>

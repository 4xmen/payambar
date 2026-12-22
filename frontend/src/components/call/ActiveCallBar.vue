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
  (e: 'expand-voice'): void;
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

const avatarInitial = computed(() => {
  return (props.activeCall.username || '?').charAt(0).toUpperCase();
});

const peerName = computed(() => {
  return props.activeCall.displayName || props.activeCall.username;
});
</script>

<template>
  <div class="active-call-bar" role="status" @click="emit('return-to-chat')">
    <div class="active-call-info">
      <span class="active-call-avatar" :class="{ 'is-speaking': isSpeaking }" aria-hidden="true">
        <img
          v-if="activeCall.avatar_url"
          :src="activeCall.avatar_url"
          alt=""
        />
        <span v-else>{{ avatarInitial }}</span>
      </span>
      <span class="active-call-text">
        <span class="active-call-title">در حال مکالمه با {{ peerName }}</span>
        <span class="active-call-meta">
          <span class="active-call-kind">
            <CallIcon :name="activeCall.callType === 'video' ? 'video' : 'phone'" :size="12" />
            {{ activeCall.callType === 'video' ? 'تماس تصویری' : 'تماس صوتی' }}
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
        </span>
      </span>
    </div>
    <div class="active-call-actions">
      <button
        type="button"
        class="btn-mute-call"
        :class="{ 'is-muted': isMuted }"
        :title="isMuted ? 'روشن کردن میکروفون' : 'قطع میکروفون'"
        :aria-label="isMuted ? 'روشن کردن میکروفون' : 'قطع میکروفون'"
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
        <CallIcon name="video" :size="14" />
        <span>نمایش تصویر</span>
      </button>
      <button
        v-else
        type="button"
        class="btn-expand-voice"
        @click.stop="emit('expand-voice')"
      >
        <CallIcon name="phone" :size="14" />
        <span>نمایش تماس</span>
      </button>

      <transition name="fade">
        <button
          type="button"
          class="btn-return-call"
          v-if="chatListOpen || Number(currentConversationId) !== Number(activeCall.user_id)"
          @click.stop="emit('return-to-chat')"
        >
          بازگشت به گفتگو
        </button>
      </transition>
      <button type="button" class="btn-hangup" @click.stop="emit('hangup')">
        <CallIcon name="hangup" :size="14" />
        <span>قطع تماس</span>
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

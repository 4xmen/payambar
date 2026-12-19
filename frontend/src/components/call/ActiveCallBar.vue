<script setup lang="ts">
import type { ActiveCall } from '../../types';
import type { CallConnectionState } from '../../composables/useCall';
import CallIcon from './CallIcon.vue';

defineProps<{
  activeCall: ActiveCall;
  callDuration: string;
  connectionState?: CallConnectionState;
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
</script>

<template>
  <div class="active-call-bar" role="status" @click="emit('return-to-chat')">
    <div class="active-call-info">
      <span class="pulse-icon" :class="{ 'is-speaking': isSpeaking }">●</span>
      <span class="active-call-title">
        در حال مکالمه با {{ activeCall.displayName || activeCall.username }}
      </span>
      <span v-if="callDuration" class="call-timer-badge">{{ callDuration }}</span>
      <span v-else-if="connectionState === 'reconnecting'" class="call-timer-badge">در حال اتصال مجدد...</span>
      <span v-else-if="connectionState === 'connecting'" class="call-timer-badge">در حال اتصال...</span>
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

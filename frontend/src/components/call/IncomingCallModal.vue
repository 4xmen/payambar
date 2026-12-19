<script setup lang="ts">
import { onMounted, onUnmounted } from 'vue';
import type { IncomingCall } from '../../types';
import CallIcon from './CallIcon.vue';

defineProps<{
  incomingCall: IncomingCall;
}>();

const emit = defineEmits<{
  (e: 'accept'): void;
  (e: 'reject'): void;
}>();

function onKey(e: KeyboardEvent) {
  if (e.key === 'Escape') emit('reject');
}
onMounted(() => window.addEventListener('keydown', onKey));
onUnmounted(() => window.removeEventListener('keydown', onKey));
</script>

<template>
  <div class="modal">
    <div class="modal-content incoming-call-modal" role="alertdialog" aria-live="assertive" aria-label="تماس ورودی">
      <div class="call-avatar-wrapper">
        <div class="call-avatar-pulse pulse-incoming"></div>
        <div class="call-avatar">
          <img
            v-if="incomingCall.avatar_url"
            :src="incomingCall.avatar_url"
            class="avatar-img"
            alt="Avatar"
          />
          <span v-else>{{ (incomingCall.username || '?').charAt(0).toUpperCase() }}</span>
        </div>
      </div>
      <div class="call-info">
        <h3>{{ incomingCall.displayName || incomingCall.username }}</h3>
        <p class="call-status-incoming">
          <span class="status-dot ringing-dot"></span>
          {{ incomingCall.callType === 'video' ? 'تماس تصویری ورودی...' : 'تماس صوتی ورودی...' }}
        </p>
      </div>
      <div class="call-actions">
        <button type="button" class="btn-accept" autofocus @click="emit('accept')">
          <span>
            <CallIcon :name="incomingCall.callType === 'video' ? 'video' : 'phone'" :size="20" />
          </span>
          پذیرفتن
        </button>
        <button type="button" class="btn-decline" @click="emit('reject')">
          <span>
            <CallIcon name="close" :size="20" />
          </span>
          رد کردن
        </button>
      </div>
    </div>
  </div>
</template>

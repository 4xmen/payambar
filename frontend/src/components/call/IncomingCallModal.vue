<script setup lang="ts">
import type { IncomingCall } from '../../types';
import CallIcon from './CallIcon.vue';

defineProps<{
  incomingCall: IncomingCall;
}>();

const emit = defineEmits<{
  (e: 'accept'): void;
  (e: 'accept-audio'): void;
  (e: 'reject'): void;
}>();
</script>

<template>
  <div class="modal call-request-backdrop">
    <div
      class="modal-content incoming-call-modal call-request-card"
      role="alertdialog"
      aria-live="assertive"
      aria-label="تماس ورودی"
    >
      <span class="call-card-glow" aria-hidden="true"></span>

      <div class="call-type-pill">
        <CallIcon :name="incomingCall.callType === 'video' ? 'video' : 'phone'" :size="15" />
        <span>تماس {{ incomingCall.callType === 'video' ? 'تصویری' : 'صوتی' }} ورودی</span>
      </div>

      <div class="call-avatar-wrapper call-avatar-wrapper--lg">
        <span class="call-avatar-ring" aria-hidden="true"></span>
        <span class="call-avatar-ring call-avatar-ring--delayed" aria-hidden="true"></span>
        <div class="call-avatar call-avatar--lg">
          <img
            v-if="incomingCall.avatar_url"
            :src="incomingCall.avatar_url"
            class="avatar-img"
            alt="Avatar"
          />
          <span v-else>{{ (incomingCall.username || '?').charAt(0).toUpperCase() }}</span>
        </div>
        <span class="call-type-badge" aria-hidden="true">
          <CallIcon :name="incomingCall.callType === 'video' ? 'video' : 'phone'" :size="16" />
        </span>
      </div>

      <div class="call-info">
        <h3 class="call-peer-name">{{ incomingCall.displayName || incomingCall.username }}</h3>
        <p v-if="incomingCall.username" class="call-handle" dir="ltr">
          @{{ incomingCall.username }}
        </p>
        <p class="call-status-incoming">
          <span class="status-dot ringing-dot"></span>
          {{ incomingCall.callType === 'video' ? 'تماس تصویری ورودی...' : 'تماس صوتی ورودی...' }}
        </p>
      </div>

      <div class="call-actions call-actions--request">
        <button
          type="button"
          class="call-action-btn btn-accept"
          autofocus
          aria-label="پاسخ به تماس"
          @click="emit('accept')"
        >
          <span class="call-action-icon">
            <CallIcon :name="incomingCall.callType === 'video' ? 'video' : 'phone'" :size="24" />
          </span>
          <span class="call-action-label">پاسخ</span>
        </button>

        <button
          v-if="incomingCall.callType === 'video'"
          type="button"
          class="call-action-btn btn-accept-audio"
          aria-label="پاسخ فقط با صدا"
          @click="emit('accept-audio')"
        >
          <span class="call-action-icon">
            <CallIcon name="phone" :size="22" />
          </span>
          <span class="call-action-label">فقط صدا</span>
        </button>

        <button
          type="button"
          class="call-action-btn btn-decline"
          aria-label="رد تماس"
          @click="emit('reject')"
        >
          <span class="call-action-icon">
            <CallIcon name="hangup" :size="24" />
          </span>
          <span class="call-action-label">رد تماس</span>
        </button>
      </div>
    </div>
  </div>
</template>

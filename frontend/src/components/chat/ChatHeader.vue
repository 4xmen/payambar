<script setup lang="ts">
import type { Conversation } from '../../types';
import CallIcon from '../call/CallIcon.vue';

defineProps<{
  conversation: Conversation | null;
  currentConversationId: number | null;
  isTyping?: boolean;
  callDisabled?: boolean;
}>();

const emit = defineEmits<{
  (e: 'back'): void;
  (e: 'call'): void;
  (e: 'video-call'): void;
}>();
</script>

<template>
  <div class="panel-header">
    <div class="chat-header-info">
      <button
        type="button"
        class="icon-btn ghost back-btn mobile-only"
        @click="emit('back')"
        aria-label="بازگشت"
        v-if="currentConversationId"
      >
        <svg class="icon-svg" viewBox="0 0 24 24">
          <path d="M5 12h14M12 5l7 7-7 7" />
        </svg>
      </button>

      <span v-if="!currentConversationId" class="select-chat">
        یک گفتگو را انتخاب کنید
      </span>

      <template v-else-if="conversation">
        <div class="chat-header-avatar-wrapper">
          <img
            v-if="conversation.avatar_url"
            :src="conversation.avatar_url"
            class="chat-header-avatar"
            alt="avatar"
          />
          <span v-else class="chat-header-avatar-placeholder">
            {{
              (conversation.display_name || conversation.username || '?')
                .charAt(0)
                .toUpperCase()
            }}
          </span>
          <span v-if="conversation.is_online" class="online-indicator"></span>
        </div>

        <div class="chat-header-text">
          <span class="chat-header-name">
            {{ conversation.display_name || conversation.username }}
          </span>
          <span class="chat-header-status" role="status" v-if="isTyping">در حال نوشتن...</span>
          <span class="chat-header-status" role="status" v-else-if="conversation.is_online">آنلاین</span>
          <span class="chat-header-status offline" role="status" v-else>آفلاین</span>
        </div>
      </template>
    </div>

    <div class="header-actions">
      <button
        type="button"
        class="icon-btn ghost video-call-btn"
        v-if="currentConversationId"
        :disabled="callDisabled"
        @click="emit('video-call')"
        aria-label="تماس تصویری"
        :title="callDisabled ? 'در حال حاضر امکان برقراری تماس نیست' : 'تماس تصویری'"
      >
        <CallIcon name="video" :size="20" />
      </button>
      <button
        type="button"
        class="icon-btn ghost call-btn"
        v-if="currentConversationId"
        :disabled="callDisabled"
        @click="emit('call')"
        aria-label="تماس صوتی"
        :title="callDisabled ? 'در حال حاضر امکان برقراری تماس نیست' : 'تماس صوتی'"
      >
        <CallIcon name="phone" :size="20" />
      </button>
    </div>
  </div>
</template>

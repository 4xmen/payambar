<script setup lang="ts">
import { computed } from 'vue';
import type { Conversation } from '../../types';
import { formatConversationTime, getConversationPreview } from '../../services/funcs';

const props = defineProps<{
  conversation: Conversation;
  isActive: boolean;
  messagesByUser?: Record<number, any[]>;
}>();

const emit = defineEmits<{
  (e: 'select', conv: Conversation): void;
  (e: 'open-menu', event: MouseEvent, conv: Conversation): void;
}>();

const displayName = computed(
  () => props.conversation.display_name || props.conversation.username
);

const previewText = computed(() =>
  getConversationPreview(props.conversation, props.messagesByUser)
);

const formattedTime = computed(() =>
  formatConversationTime(props.conversation.last_message_at)
);

const hasUnread = computed(() =>
  Boolean(props.conversation.unread_count && props.conversation.unread_count > 0)
);
</script>

<template>
  <div
    class="conversation-item"
    :class="{ active: isActive, 'has-unread': hasUnread }"
    role="button"
    tabindex="0"
    :aria-current="isActive ? 'true' : undefined"
    @click="emit('select', conversation)"
    @contextmenu.prevent="emit('open-menu', $event, conversation)"
    @keydown.enter.self.prevent="emit('select', conversation)"
    @keydown.space.self.prevent="emit('select', conversation)"
  >
    <div class="conversation-avatar">
      <img
        v-if="conversation.avatar_url"
        :src="conversation.avatar_url"
        alt="تصویر پروفایل"
        class="avatar-img"
      />
      <span v-else>{{ (displayName || '?').charAt(0).toUpperCase() }}</span>
      <span v-if="conversation.is_online" class="online-indicator" role="img" aria-label="آنلاین"></span>
    </div>

    <div class="conversation-main">
      <div class="conversation-top-row">
        <span class="conversation-username">{{ displayName }}</span>
        <span class="conversation-time">{{ formattedTime }}</span>
      </div>
      <div class="conversation-bottom-row">
        <span class="conversation-preview">{{ previewText }}</span>
        <div class="conversation-trailing">
          <span
            v-if="hasUnread"
            class="unread-badge"
            :aria-label="conversation.unread_count + ' پیام خوانده‌نشده'"
          >
            {{ conversation.unread_count! > 99 ? '99+' : conversation.unread_count }}
          </span>
          <button
            type="button"
            class="conversation-menu-btn"
            @click.stop="emit('open-menu', $event, conversation)"
            aria-label="گزینه‌های گفتگو"
            title="گزینه‌های گفتگو"
          >
            <svg class="icon-svg" viewBox="0 0 24 24">
              <circle cx="12" cy="12" r="1" />
              <circle cx="19" cy="12" r="1" />
              <circle cx="5" cy="12" r="1" />
            </svg>
          </button>
        </div>
      </div>
    </div>
  </div>
</template>

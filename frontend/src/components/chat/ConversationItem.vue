<script setup lang="ts">
import { computed } from 'vue';
import type { Conversation, MenuAnchor } from '../../types';
import { formatConversationTime, getConversationPreview } from '../../services/funcs';
import { useLongPress } from '../../composables/useLongPress';

const props = defineProps<{
  conversation: Conversation;
  isActive: boolean;
  isMenuOpen?: boolean;
  messagesByUser?: Record<number, any[]>;
}>();

const emit = defineEmits<{
  (e: 'select', conv: Conversation): void;
  (e: 'open-menu', anchor: MenuAnchor, conv: Conversation): void;
}>();

const longPress = useLongPress((anchor) => emit('open-menu', anchor, props.conversation));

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

function onRowClick() {
  if (longPress.consumeLongPress()) return;
  emit('select', props.conversation);
}

function openMenuAtPointer(event: MouseEvent) {
  if (longPress.isRecentLongPress()) return;
  emit('open-menu', { x: event.clientX, y: event.clientY }, props.conversation);
}

function openMenuAtButton(event: MouseEvent) {
  const target = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
  const rect = target?.getBoundingClientRect();
  const anchor: MenuAnchor = rect
    ? { x: rect.left, y: rect.bottom, triggerEl: target }
    : { x: event.clientX, y: event.clientY, triggerEl: target };
  emit('open-menu', anchor, props.conversation);
}
</script>

<template>
  <div
    class="conversation-item"
    :class="{ active: isActive, 'has-unread': hasUnread, 'menu-open': isMenuOpen, pressing: longPress.isPressing.value }"
    role="button"
    tabindex="0"
    :aria-current="isActive ? 'true' : undefined"
    @click="onRowClick"
    @contextmenu.prevent.stop="openMenuAtPointer"
    @touchstart.passive="longPress.onTouchStart"
    @touchmove.passive="longPress.onTouchMove"
    @touchend="longPress.cancel"
    @touchcancel="longPress.cancel"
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
            aria-haspopup="menu"
            :aria-expanded="Boolean(isMenuOpen)"
            @click.stop="openMenuAtButton"
            aria-label="گزینه‌های گفتگو"
            title="گزینه‌های گفتگو"
          >
            <svg class="icon-svg" viewBox="0 0 24 24" aria-hidden="true">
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

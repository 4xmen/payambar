<script setup lang="ts">
import { computed, toRef } from 'vue';
import type { Message } from '../../types';
import { REACTION_EMOJIS } from '../../services/funcs';
import { useContextMenu } from '../../composables/useContextMenu';

const props = defineProps<{
  show: boolean;
  x: number;
  y: number;
  message: Message | null;
  myUserId: number | null;
  triggerEl?: HTMLElement | null;
}>();

const emit = defineEmits<{
  (e: 'copy', msg: Message): void;
  (e: 'delete', msg: Message): void;
  (e: 'reply', msg: Message): void;
  (e: 'react', msg: Message, emoji: string): void;
  (e: 'close'): void;
}>();

const hasMessageId = computed(() => props.message?.id != null);
const hasCopyableText = computed(() =>
  Boolean(props.message && !props.message.file_url && props.message.content?.trim())
);
const canDelete = computed(
  () =>
    Boolean(props.message) &&
    hasMessageId.value &&
    Number(props.message?.sender_id) === Number(props.myUserId)
);

const { menuRef, pos } = useContextMenu({
  show: toRef(props, 'show'),
  x: toRef(props, 'x'),
  y: toRef(props, 'y'),
  triggerEl: toRef(props, 'triggerEl'),
  fallbackWidth: 252,
  fallbackHeight: 220,
  onClose: () => emit('close'),
});

function isReacted(emoji: string): boolean {
  return Boolean(props.message?.reactions?.some((r) => r.emoji === emoji && r.reacted_by_me));
}
</script>

<template>
  <div
    v-if="show && message"
    ref="menuRef"
    class="context-menu"
    :style="{ top: `${pos.top}px`, left: `${pos.left}px`, transformOrigin: pos.origin, display: 'block', position: 'fixed' }"
    role="menu"
    aria-label="گزینه‌های پیام"
    @click.stop
    @contextmenu.prevent.stop
  >
    <div v-if="hasMessageId" class="reaction-picker" role="group" aria-label="واکنش سریع">
      <button
        v-for="emoji in REACTION_EMOJIS"
        :key="emoji"
        type="button"
        class="reaction-picker-btn"
        :class="{ active: isReacted(emoji) }"
        :aria-label="`واکنش ${emoji}`"
        @click="emit('react', message, emoji)"
      >
        {{ emoji }}
      </button>
    </div>
    <button
      v-if="hasMessageId"
      type="button"
      role="menuitem"
      class="context-menu-item reply"
      @click="emit('reply', message)"
    >
      <span class="context-menu-icon" aria-hidden="true">
        <svg class="icon-svg" viewBox="0 0 24 24">
          <path d="M9 17H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11a2 2 0 0 1 2 2v5" />
          <path d="m9 14 6-6-6-6" transform="translate(3 10)" />
        </svg>
      </span>
      <span>پاسخ به پیام</span>
    </button>
    <button
      v-if="hasCopyableText"
      type="button"
      role="menuitem"
      class="context-menu-item copy"
      @click="emit('copy', message)"
    >
      <span class="context-menu-icon" aria-hidden="true">
        <svg class="icon-svg" viewBox="0 0 24 24">
          <rect width="14" height="14" x="8" y="8" rx="2" ry="2" />
          <path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" />
        </svg>
      </span>
      <span>کپی پیام</span>
    </button>
    <button
      v-if="canDelete"
      type="button"
      role="menuitem"
      class="context-menu-item delete"
      @click="emit('delete', message)"
    >
      <span class="context-menu-icon" aria-hidden="true">
        <svg class="icon-svg" viewBox="0 0 24 24">
          <path
            d="M3 6h18M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6m3 0V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2m-6 5v6m4-6v6"
          />
        </svg>
      </span>
      <span>حذف پیام</span>
    </button>
  </div>
</template>

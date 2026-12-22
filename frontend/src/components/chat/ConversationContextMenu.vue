<script setup lang="ts">
import { toRef } from 'vue';
import type { Conversation } from '../../types';
import { useContextMenu } from '../../composables/useContextMenu';

const props = defineProps<{
  show: boolean;
  x: number;
  y: number;
  conversation: Conversation | null;
  triggerEl?: HTMLElement | null;
}>();

const emit = defineEmits<{
  (e: 'mark-read', conv: Conversation): void;
  (e: 'delete', conv: Conversation): void;
  (e: 'close'): void;
}>();

const { menuRef, pos } = useContextMenu({
  show: toRef(props, 'show'),
  x: toRef(props, 'x'),
  y: toRef(props, 'y'),
  triggerEl: toRef(props, 'triggerEl'),
  fallbackWidth: 260,
  fallbackHeight: 112,
  onClose: () => emit('close'),
});
</script>

<template>
  <div
    v-if="show && conversation"
    ref="menuRef"
    class="context-menu"
    :style="{ top: `${pos.top}px`, left: `${pos.left}px`, transformOrigin: pos.origin, display: 'block', position: 'fixed' }"
    role="menu"
    aria-label="گزینه‌های گفتگو"
    @click.stop
    @contextmenu.prevent.stop
  >
    <button
      type="button"
      role="menuitem"
      class="context-menu-item"
      :disabled="!conversation.unread_count"
      @click="emit('mark-read', conversation)"
    >
      <span class="context-menu-icon" aria-hidden="true">
        <svg class="icon-svg" viewBox="0 0 24 24">
          <path d="M18 6 7 17l-5-5" />
          <path d="m22 10-7.5 7.5L13 16" />
        </svg>
      </span>
      <span>علامت‌گذاری به‌عنوان خوانده‌شده</span>
    </button>
    <button
      type="button"
      role="menuitem"
      class="context-menu-item delete"
      @click="emit('delete', conversation)"
    >
      <span class="context-menu-icon" aria-hidden="true">
        <svg class="icon-svg" viewBox="0 0 24 24">
          <path
            d="M3 6h18M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6m3 0V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2m-6 5v6m4-6v6"
          />
        </svg>
      </span>
      <span>حذف گفتگو</span>
    </button>
  </div>
</template>

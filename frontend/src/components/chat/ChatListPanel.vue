<script setup lang="ts">
import { defineAsyncComponent, ref } from 'vue';
import type { Conversation, MenuAnchor, PullToRefreshState, SearchUser } from '../../types';
import { useLazyMount } from '../../composables/useDialog';
import UserProfileBar from './UserProfileBar.vue';
import ConversationItem from './ConversationItem.vue';
import ConversationContextMenu from './ConversationContextMenu.vue';

const NewChatModal = defineAsyncComponent(() => import('./NewChatModal.vue'));

const searchQuery = defineModel<string>('searchQuery', { default: '' });

const props = defineProps<{
  chatListOpen: boolean;
  avatarUrl: string | null;
  username: string | null;
  displayName: string;
  statusText: string;
  loadingConversations: boolean;
  filteredConversations: Conversation[];
  currentConversationId: number | null;
  messagesByUser?: Record<number, any[]>;
  conversationMenu: {
    show: boolean;
    x: number;
    y: number;
    triggerEl?: HTMLElement | null;
    conversation: Conversation | null;
  };
  showNewChatModal: boolean;
  token: string | null;
  pullToRefresh?: PullToRefreshState;
}>();

const emit = defineEmits<{
  (e: 'open-profile'): void;
  (e: 'select-conversation', conv: Conversation): void;
  (e: 'open-conversation-menu', anchor: MenuAnchor, conv: Conversation): void;
  (e: 'mark-read-conversation', conv: Conversation): void;
  (e: 'delete-conversation', conv: Conversation): void;
  (e: 'close-conversation-menu'): void;
  (e: 'open-new-chat'): void;
  (e: 'close-new-chat'): void;
  (e: 'select-new-chat-user', user: SearchUser): void;
  (e: 'pull-start', event: TouchEvent | MouseEvent, containerEl: HTMLElement | null): void;
  (e: 'pull-move', event: TouchEvent | MouseEvent): void;
  (e: 'pull-end'): void;
}>();

const conversationsListRef = ref<HTMLDivElement | null>(null);
const hasOpenedNewChatModal = useLazyMount(() => props.showNewChatModal);
</script>

<template>
  <div class="chat-list-panel" :class="{ 'mobile-show': chatListOpen }">
    <UserProfileBar
      :avatar-url="avatarUrl"
      :username="username"
      :display-name="displayName"
      :status-text="statusText"
      @open-profile="emit('open-profile')"
    />

    <div class="chat-search-container">
      <div class="chat-search-wrapper">
        <svg
          class="chat-search-icon"
          viewBox="0 0 24 24"
        >
          <circle cx="11" cy="11" r="8"></circle>
          <line x1="21" y1="21" x2="16.65" y2="16.65"></line>
        </svg>
        <input
          v-model="searchQuery"
          type="text"
          class="chat-search-input"
          placeholder="جستجوی گفتگوها..."
          aria-label="جستجوی گفتگوها"
          @keydown.esc="searchQuery = ''"
        />
        <button
          v-if="searchQuery"
          type="button"
          class="chat-search-clear"
          @click="searchQuery = ''"
          aria-label="پاک کردن جستجو"
        >
          <svg class="icon-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <line x1="18" y1="6" x2="6" y2="18"></line>
            <line x1="6" y1="6" x2="18" y2="18"></line>
          </svg>
        </button>
      </div>
    </div>

    <div
      ref="conversationsListRef"
      class="conversations-list"
      @touchstart="emit('pull-start', $event, conversationsListRef)"
      @touchmove="emit('pull-move', $event)"
      @touchend="emit('pull-end')"
    >
      <div
        v-if="pullToRefresh"
        class="conv-pull-to-refresh-indicator"
        :class="{
          visible: (pullToRefresh.pulling && pullToRefresh.currentY > 12) || pullToRefresh.refreshing,
          ready: pullToRefresh.currentY >= pullToRefresh.threshold,
        }"
        :style="
          pullToRefresh.refreshing
            ? { height: '44px' }
            : pullToRefresh.pulling && pullToRefresh.currentY > 12
              ? { height: `${Math.min(pullToRefresh.currentY, 64)}px` }
              : undefined
        "
      >
        <div v-if="pullToRefresh.refreshing" class="refresh-spinner">
          <svg class="icon-svg" viewBox="0 0 24 24">
            <path
              d="M21 2v6h-6M3 12a9 9 0 0 1 15-6.7L21 8M3 22v-6h6M21 12a9 9 0 0 1-15 6.7L3 16"
            />
          </svg>
        </div>
        <div
          v-else-if="pullToRefresh.currentY >= pullToRefresh.threshold"
          class="refresh-hint"
        >
          رها کنید
        </div>
        <div v-else class="refresh-hint">برای به‌روزرسانی به پایین بکشید</div>
      </div>

      <div v-if="loadingConversations && filteredConversations.length === 0" class="conversation-skeleton-list">
        <div
          v-for="n in 6"
          :key="'skeleton-' + n"
          class="conversation-item skeleton"
        >
          <div class="conversation-avatar skeleton-avatar"></div>
          <div class="conversation-main">
            <div class="skeleton-line skeleton-name"></div>
            <div class="skeleton-line skeleton-preview"></div>
          </div>
        </div>
      </div>

      <div v-else-if="filteredConversations.length === 0" class="empty-state empty-conversations">
        <span>{{ searchQuery ? 'گفتگویی یافت نشد' : 'هنوز گفتگویی ندارید' }}</span>
        <button
          v-if="searchQuery"
          type="button"
          class="btn-secondary empty-action-btn"
          @click="searchQuery = ''"
        >
          پاک کردن جستجو
        </button>
        <button
          v-else
          type="button"
          class="btn-primary empty-action-btn"
          @click="emit('open-new-chat')"
        >
          شروع گفتگوی جدید
        </button>
      </div>

      <ConversationItem
        v-else
        v-for="conv in filteredConversations"
        :key="conv.user_id"
        :conversation="conv"
        :is-active="conv.user_id === currentConversationId"
        :is-menu-open="conversationMenu.show && conversationMenu.conversation?.user_id === conv.user_id"
        :messages-by-user="messagesByUser"
        @select="emit('select-conversation', $event)"
        @open-menu="(anchor, c) => emit('open-conversation-menu', anchor, c)"
      />
    </div>

    <button
      type="button"
      class="fab-new-chat"
      @click="emit('open-new-chat')"
      aria-label="گفتگوی جدید"
      title="گفتگوی جدید"
    >
      <svg
        width="24"
        height="24"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2.5"
        stroke-linecap="round"
        stroke-linejoin="round"
      >
        <line x1="12" y1="5" x2="12" y2="19"></line>
        <line x1="5" y1="12" x2="19" y2="12"></line>
      </svg>
    </button>

    <Teleport to="body">
      <ConversationContextMenu
        :show="conversationMenu.show"
        :x="conversationMenu.x"
        :y="conversationMenu.y"
        :conversation="conversationMenu.conversation"
        @mark-read="emit('mark-read-conversation', $event)"
        @delete="emit('delete-conversation', $event)"
        @close="emit('close-conversation-menu')"
      />
    </Teleport>

    <NewChatModal
      v-if="hasOpenedNewChatModal || showNewChatModal"
      :is-open="showNewChatModal"
      :token="token"
      @close="emit('close-new-chat')"
      @select-user="emit('select-new-chat-user', $event)"
    />
  </div>
</template>

import { ref, type Ref } from 'vue';
import type { Conversation } from '../types';
import { findByUserId } from '../services/conversations';

export interface AppNavigationOptions {
  conversations: Ref<Conversation[]>;
  currentConversationId: Ref<number | null>;
  chatListOpen: Ref<boolean>;
  isProfileModalOpen: Ref<boolean>;
  showNewChatModal: Ref<boolean>;
  showRulesModal: Ref<boolean>;
  onSelectConversation: (conv: Conversation) => Promise<void>;
  onLeaveConversation: () => void;
  onCloseMenus: () => void;
  onAutoAnswer: (callerId: number | null) => void;
  onDeclineCall?: (callerId: number | null) => void;
  onSharedText: (sharedText: string) => void;
  onPushSubscriptionChanged?: (subscription: PushSubscriptionJSON) => void;
  isAuthed: () => boolean;
}

export function useAppNavigation(options: AppNavigationOptions) {
  const pendingShareText = ref<string>('');
  let hasInAppChatHistory = false;

  function pushHistory(type: 'chat' | 'modal' | 'home', name: string) {
    if (typeof window === 'undefined') return;
    let targetPath = '/';
    if (type === 'chat' && name) {
      targetPath = `/chat/${name}`;
    } else if (type === 'modal' && name === 'profile') {
      targetPath = '/profile';
    } else if (type === 'modal' && name === 'new-chat') {
      targetPath = '/new-chat';
    }

    if (window.location.pathname === targetPath) return;

    if (type === 'chat' && window.location.pathname.startsWith('/chat/')) {
      window.history.replaceState({ type, name, timestamp: Date.now() }, '', targetPath);
    } else {
      if (type === 'chat') {
        hasInAppChatHistory = true;
      } else if (type === 'home') {
        hasInAppChatHistory = false;
      }
      window.history.pushState({ type, name, timestamp: Date.now() }, '', targetPath);
    }
  }

  async function restoreConversationById(targetUserId: number) {
    const existing = findByUserId(options.conversations.value, targetUserId);
    if (existing) {
      await options.onSelectConversation(existing);
      return;
    }
    await options.onSelectConversation({
      id: 0,
      user_id: targetUserId,
      username: `user_${targetUserId}`,
      display_name: `کاربر ${targetUserId}`,
      last_message_at: '',
      last_message_preview: '',
      unread_count: 0,
      is_online: false,
    });
  }

  async function restoreRouteFromUrl() {
    if (typeof window === 'undefined') return;
    const path = window.location.pathname;

    if (path === '/profile') {
      options.isProfileModalOpen.value = true;
    } else if (path === '/new-chat') {
      options.showNewChatModal.value = true;
    } else {
      const chatMatch = path.match(/^\/chat\/(\d+)/);
      if (chatMatch) {
        const targetUserId = parseInt(chatMatch[1], 10);
        if (targetUserId) {
          await restoreConversationById(targetUserId);
        }
      }
    }
  }

  async function handlePopState() {
    options.onCloseMenus();

    if (options.isProfileModalOpen.value || options.showNewChatModal.value || options.showRulesModal.value) {
      options.isProfileModalOpen.value = false;
      options.showNewChatModal.value = false;
      options.showRulesModal.value = false;
    }

    const path = typeof window !== 'undefined' ? window.location.pathname : '/';

    if (path === '/profile') {
      options.isProfileModalOpen.value = true;
      return;
    }

    if (path === '/new-chat') {
      options.showNewChatModal.value = true;
      return;
    }

    const chatMatch = path.match(/^\/chat\/(\d+)/);
    if (chatMatch) {
      const targetUserId = parseInt(chatMatch[1], 10);
      if (targetUserId) {
        if (options.currentConversationId.value !== targetUserId) {
          await restoreConversationById(targetUserId);
        } else {
          options.chatListOpen.value = false;
        }
      }
    } else {
      hasInAppChatHistory = false;
      if (options.currentConversationId.value || !options.chatListOpen.value) {
        options.onLeaveConversation();
      }
    }
  }

  function onBackFromChat() {
    if (typeof window !== 'undefined' && hasInAppChatHistory && window.location.pathname.startsWith('/chat/')) {
      hasInAppChatHistory = false;
      window.history.back();
      return;
    }
    hasInAppChatHistory = false;
    options.onLeaveConversation();
    if (typeof window !== 'undefined' && window.location.pathname !== '/') {
      window.history.replaceState({ type: 'home', name: '' }, '', '/');
    }
  }

  function openProfileModal() {
    options.isProfileModalOpen.value = true;
    pushHistory('modal', 'profile');
  }

  function closeModalHistory(modalPath: string) {
    if (typeof window === 'undefined' || window.location.pathname !== modalPath) return;
    const convId = options.currentConversationId.value;
    const targetPath = convId ? `/chat/${convId}` : '/';
    window.history.replaceState(
      { type: convId ? 'chat' : 'home', name: String(convId || '') },
      '',
      targetPath
    );
  }

  function closeProfileModal() {
    options.isProfileModalOpen.value = false;
    closeModalHistory('/profile');
  }

  function openNewChatModal() {
    options.showNewChatModal.value = true;
    pushHistory('modal', 'new-chat');
  }

  function closeNewChatModal() {
    options.showNewChatModal.value = false;
    closeModalHistory('/new-chat');
  }

  function parseLaunchParams() {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const callFrom = params.get('call_from');
    const isAutoAnswer = params.get('auto_answer') === '1';
    const sharedParts = [params.get('title'), params.get('text'), params.get('url')]
      .map((v) => (v || '').trim())
      .filter(Boolean);

    if (sharedParts.length > 0) {
      options.onSharedText(sharedParts.join('\n'));
    }

    if (callFrom) {
      const callerId = Number(callFrom);
      if (callerId && isAutoAnswer) {
        options.onAutoAnswer(callerId);
      }
    }

    if (
      callFrom ||
      params.has('auto_answer') ||
      params.has('call_type') ||
      sharedParts.length > 0 ||
      params.has('title') ||
      params.has('text') ||
      params.has('url')
    ) {
      params.delete('call_from');
      params.delete('auto_answer');
      params.delete('call_type');
      params.delete('title');
      params.delete('text');
      params.delete('url');
      const newSearch = params.toString();
      const newPath = window.location.pathname + (newSearch ? `?${newSearch}` : '') + window.location.hash;
      window.history.replaceState(window.history.state, '', newPath);
    }
  }

  function handleServiceWorkerMessage(event: MessageEvent) {
    if (event.data?.type === 'auto_answer') {
      const callerId = event.data.caller_id ? Number(event.data.caller_id) : null;
      options.onAutoAnswer(callerId);
    } else if (event.data?.type === 'decline_call') {
      const callerId = event.data.caller_id ? Number(event.data.caller_id) : null;
      options.onDeclineCall?.(callerId);
    } else if (event.data?.type === 'open_chat') {
      const targetId = Number(event.data.user_id);
      if (targetId && options.isAuthed()) {
        void restoreConversationById(targetId);
      }
    } else if (event.data?.type === 'push_subscription_changed') {
      if (event.data.subscription) {
        options.onPushSubscriptionChanged?.(event.data.subscription);
      }
    }
  }

  function resetNavigation() {
    hasInAppChatHistory = false;
    pendingShareText.value = '';
  }

  return {
    pendingShareText,
    pushHistory,
    restoreConversationById,
    restoreRouteFromUrl,
    handlePopState,
    onBackFromChat,
    openProfileModal,
    closeProfileModal,
    openNewChatModal,
    closeNewChatModal,
    parseLaunchParams,
    handleServiceWorkerMessage,
    resetNavigation,
  };
}

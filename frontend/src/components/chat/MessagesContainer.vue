<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import type { MenuAnchor, Message, PullToRefreshState } from '../../types';
import MessageItem from './MessageItem.vue';
import { dayKey, formatDayLabel, parseCallLogMessage, parseTimestamp } from '../../services/funcs';

const props = defineProps<{
  currentConversationId: number | null;
  loadingMessages: boolean;
  loadingOlderMessages: boolean;
  hasMore: boolean;
  messages: Message[];
  myUserId: number | null;
  peerName?: string;
  pullToRefresh: PullToRefreshState;
  firstUnreadMessageId?: number | null;
  activeMenuMessage?: Message | null;
}>();

const emit = defineEmits<{
  (e: 'load-older'): void;
  (e: 'open-message-menu', anchor: MenuAnchor, msg: Message): void;
  (e: 'reply-message', msg: Message): void;
  (e: 'refresh'): void;
  (e: 'scroll', event: Event): void;
  (e: 'pull-start', event: TouchEvent | MouseEvent): void;
  (e: 'pull-move', event: TouchEvent | MouseEvent): void;
  (e: 'pull-end'): void;
  (e: 'preview-image', url: string): void;
  (e: 'cancel-upload', clientMessageId: string): void;
  (e: 'toggle-reaction', msg: Message, emoji: string): void;
}>();

const containerRef = ref<HTMLDivElement | null>(null);
const contentRef = ref<HTMLDivElement | null>(null);
let flashTimer: ReturnType<typeof setTimeout> | null = null;

function onJumpMessage(messageId: number) {
  const container = containerRef.value;
  if (!container) return;
  const target = container.querySelector<HTMLElement>(
    `[data-message-id="${messageId}"]`
  );
  if (!target) return;
  target.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
  target.classList.add('message-flash');
  if (flashTimer) clearTimeout(flashTimer);
  flashTimer = setTimeout(() => {
    target.classList.remove('message-flash');
    flashTimer = null;
  }, 1400);
}

onBeforeUnmount(() => {
  if (flashTimer) clearTimeout(flashTimer);
});

const knownMessageIds = ref<Set<string | number>>(new Set());
const liveMessageIds = ref<Set<string | number>>(new Set());
const isInitialLoadDone = ref<boolean>(false);
let liveClearTimer: ReturnType<typeof setTimeout> | null = null;

function getMsgKey(msg: Message): string | number {
  return msg.client_message_id || msg.id || '';
}

function isLiveMessage(msg: Message): boolean {
  const key = getMsgKey(msg);
  return Boolean(key && liveMessageIds.value.has(key));
}

function markAllKnown(list: Message[]) {
  for (const m of list) {
    const key = getMsgKey(m);
    if (key) knownMessageIds.value.add(key);
  }
}

watch(
  () => props.currentConversationId,
  () => {
    knownMessageIds.value.clear();
    liveMessageIds.value.clear();
    isInitialLoadDone.value = false;
    if (liveClearTimer) {
      clearTimeout(liveClearTimer);
      liveClearTimer = null;
    }
  }
);

watch(
  () => props.loadingMessages,
  (loading) => {
    if (!loading && !isInitialLoadDone.value && props.currentConversationId) {
      markAllKnown(props.messages);
      isInitialLoadDone.value = true;
    }
  }
);

watch(
  () => [props.messages, props.messages.length] as const,
  ([newMsgs]) => {
    if (!props.currentConversationId) return;

    if (!isInitialLoadDone.value) {
      if (!props.loadingMessages) {
        markAllKnown(newMsgs);
        isInitialLoadDone.value = true;
      }
      return;
    }

    if (props.loadingOlderMessages) {
      markAllKnown(newMsgs);
      return;
    }

    const addedKeys: Array<string | number> = [];
    for (let i = newMsgs.length - 1; i >= 0; i--) {
      const key = getMsgKey(newMsgs[i]);
      if (!key) continue;
      if (knownMessageIds.value.has(key)) break;
      knownMessageIds.value.add(key);
      liveMessageIds.value.add(key);
      addedKeys.push(key);
    }
    if (addedKeys.length > 0) {
      if (liveClearTimer) clearTimeout(liveClearTimer);
      liveClearTimer = setTimeout(() => {
        liveMessageIds.value.clear();
        liveClearTimer = null;
      }, 1000);
    }
  },
  { immediate: true }
);

onBeforeUnmount(() => {
  if (liveClearTimer) clearTimeout(liveClearTimer);
});

const messageById = computed(() => {
  const map = new Map<number, Message>();
  for (const m of props.messages) {
    if (m.id != null) map.set(Number(m.id), m);
  }
  return map;
});

interface MessageRenderMeta {
  showDaySeparator: boolean;
  dayLabel: string;
  groupedWithPrev: boolean;
  groupedWithNext: boolean;
  showStatus: boolean;
}

const messageRenderMeta = computed<MessageRenderMeta[]>(() => {
  const list = props.messages;
  const len = list.length;
  const out = new Array<MessageRenderMeta>(len);
  if (len === 0) return out;

  const dayKeys = new Array<string>(len);
  const timestamps = new Array<number>(len);
  const isCallLogs = new Array<boolean>(len);
  for (let i = 0; i < len; i++) {
    const m = list[i];
    dayKeys[i] = dayKey(m?.created_at);
    timestamps[i] = parseTimestamp(m?.created_at);
    isCallLogs[i] = Boolean(!m?.file_url && parseCallLogMessage(m?.content));
  }

  const myId = props.myUserId;
  let nextMyStatus: string | undefined;
  const showStatuses = new Array<boolean>(len);
  if (myId == null) {
    showStatuses.fill(false);
  } else {
    for (let i = len - 1; i >= 0; i--) {
      const m = list[i];
      if (Number(m?.sender_id) === Number(myId)) {
        showStatuses[i] = nextMyStatus === undefined ? true : nextMyStatus !== m.status;
        nextMyStatus = m.status;
      } else {
        showStatuses[i] = false;
      }
    }
  }

  const canGroup = (i: number, j: number): boolean => {
    const a = list[i];
    const b = list[j];
    if (!a || !b) return false;
    if (isCallLogs[i] || isCallLogs[j]) return false;
    if (Number(a.sender_id) !== Number(b.sender_id)) return false;
    if (!dayKeys[i] || dayKeys[i] !== dayKeys[j]) return false;
    return Math.abs(timestamps[j] - timestamps[i]) < 5 * 60 * 1000;
  };

  for (let i = 0; i < len; i++) {
    const showSep = Boolean(dayKeys[i]) && (i === 0 || dayKeys[i - 1] !== dayKeys[i]);
    const groupedWithPrev = i > 0 && !showSep && canGroup(i - 1, i);
    const nextShowsSep =
      i + 1 < len && Boolean(dayKeys[i + 1]) && dayKeys[i] !== dayKeys[i + 1];
    const groupedWithNext = i + 1 < len && !nextShowsSep && canGroup(i, i + 1);
    out[i] = {
      showDaySeparator: showSep,
      dayLabel: showSep ? formatDayLabel(list[i].created_at) : '',
      groupedWithPrev,
      groupedWithNext,
      showStatus: showStatuses[i],
    };
  }
  return out;
});

function isMenuOpenMessage(msg: Message): boolean {
  const active = props.activeMenuMessage;
  if (!active) return false;
  if (active.id != null && msg.id != null) {
    return Number(active.id) === Number(msg.id);
  }
  return Boolean(active.client_message_id && active.client_message_id === msg.client_message_id);
}

function handleScroll(event: Event) {
  emit('scroll', event);
  const container = event.target as HTMLElement;
  if (
    container &&
    container.scrollTop < 120 &&
    !props.loadingOlderMessages &&
    !props.loadingMessages &&
    props.hasMore &&
    props.currentConversationId
  ) {
    emit('load-older');
  }
}

function scrollToMessage(messageId: number): boolean {
  const container = containerRef.value;
  if (!container) return false;
  const target = container.querySelector<HTMLElement>(
    `[data-message-id="${messageId}"]`
  );
  if (!target) return false;
  target.scrollIntoView?.({ behavior: 'auto', block: 'center' });
  return true;
}

defineExpose({
  containerRef,
  contentRef,
  scrollToMessage,
});
</script>

<template>
  <div
    ref="containerRef"
    class="messages-container"
    @scroll="handleScroll"
    @touchstart="emit('pull-start', $event)"
    @touchmove="emit('pull-move', $event)"
    @touchend="emit('pull-end')"
  >
    <div v-if="!currentConversationId" class="desktop-empty-state">
      <div class="desktop-empty-badge">💬</div>
      <h3 class="desktop-empty-title">پیام‌رسان پیامبر</h3>
      <p class="desktop-empty-desc">یک گفتگو را از فهرست انتخاب کنید یا با دکمه + گفتگوی جدیدی آغاز کنید.</p>
    </div>
    <div v-else-if="loadingMessages" class="messages-skeleton" role="status" aria-label="در حال بارگذاری پیام‌ها">
      <div v-for="n in 5" :key="n" class="skeleton-bubble" :class="n % 2 ? 'sent' : 'received'" :style="{ width: 30 + ((n * 17) % 35) + '%' }"></div>
    </div>
    <div v-else-if="messages.length === 0" class="empty-state empty-chat">
      <div class="empty-chat-icon" aria-hidden="true">👋</div>
      <strong>هنوز پیامی وجود ندارد</strong>
      <span>نخستین پیام را ارسال کنید.</span>
    </div>
    <div v-else ref="contentRef" :key="'chat-' + currentConversationId" class="chat-messages-enter">
      <div v-if="loadingOlderMessages" class="loading-older">
        در حال بارگذاری پیام‌های قدیمی‌تر...
      </div>
      <button
        v-if="hasMore && !loadingOlderMessages"
        type="button"
        class="load-more-hint"
        @click="emit('load-older')"
      >
        نمایش پیام‌های پیشین
      </button>
      <template
        v-for="(msg, index) in messages"
        :key="msg.client_message_id || msg.id || index"
      >
      <div v-if="messageRenderMeta[index]?.showDaySeparator" class="day-separator" role="separator">
        <span>{{ messageRenderMeta[index].dayLabel }}</span>
      </div>
      <div
        v-if="firstUnreadMessageId && msg.id === firstUnreadMessageId"
        class="unread-divider"
        role="separator"
      >
        <span>پیام‌های خوانده‌نشده</span>
      </div>
      <MessageItem
        :message="msg"
        :index="index"
        :all-messages="messages"
        :my-user-id="myUserId"
        :peer-name="peerName"
        :is-live="isLiveMessage(msg)"
        :is-menu-open="isMenuOpenMessage(msg)"
        :reply-target="msg.reply_to_id ? messageById.get(Number(msg.reply_to_id)) : undefined"
        :show-status="messageRenderMeta[index]?.showStatus"
        :grouped-with-prev="messageRenderMeta[index]?.groupedWithPrev"
        :grouped-with-next="messageRenderMeta[index]?.groupedWithNext"
        @open-menu="(anchor, m) => emit('open-message-menu', anchor, m)"
        @reply="(m) => emit('reply-message', m)"
        @preview-image="(url) => emit('preview-image', url)"
        @cancel-upload="(cmid) => emit('cancel-upload', cmid)"
        @toggle-reaction="(m, emoji) => emit('toggle-reaction', m, emoji)"
        @jump-message="onJumpMessage"
      />
      </template>
    </div>
  </div>

  <div
    v-if="currentConversationId && (pullToRefresh.pulling || pullToRefresh.refreshing)"
    class="pull-to-refresh-indicator"
    :class="{
      visible: (pullToRefresh.pulling && pullToRefresh.currentY > 12) || pullToRefresh.refreshing,
      ready: pullToRefresh.currentY >= pullToRefresh.threshold,
    }"
    :style="
      pullToRefresh.refreshing
        ? { transform: 'translateY(-48px)' }
        : pullToRefresh.pulling && pullToRefresh.currentY > 12
          ? { transform: `translateY(-${pullToRefresh.currentY}px)` }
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
    <div v-else class="refresh-hint">برای به‌روزرسانی به بالا بکشید</div>
  </div>
</template>

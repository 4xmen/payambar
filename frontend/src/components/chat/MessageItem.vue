<script setup lang="ts">
import { computed } from 'vue';
import type { MenuAnchor, Message } from '../../types';
import { useLongPress } from '../../composables/useLongPress';
import MessageMedia from './MessageMedia.vue';
import CallIcon from '../call/CallIcon.vue';
import {
  isEmojiOnly,
  linkifyText,
  formatTime,
  getReplyPreviewText,
  parseCallLogMessage,
  shouldShowMessageStatus,
  toPersianDigits,
} from '../../services/funcs';

const props = withDefaults(
  defineProps<{
    message: Message;
    index: number;
    allMessages: Message[];
    myUserId: number | null;
    peerName?: string;
    isLive?: boolean;
    isMenuOpen?: boolean;
    replyTarget?: Message | null;
    showStatus?: boolean | null;
    groupedWithPrev?: boolean;
    groupedWithNext?: boolean;
  }>(),
  {
    replyTarget: null,
    showStatus: null,
  }
);

const emit = defineEmits<{
  (e: 'open-menu', anchor: MenuAnchor, msg: Message): void;
  (e: 'preview-image', url: string): void;
  (e: 'cancel-upload', clientMessageId: string): void;
  (e: 'toggle-reaction', msg: Message, emoji: string): void;
  (e: 'jump-message', messageId: number): void;
  (e: 'reply', msg: Message): void;
}>();

const longPress = useLongPress((anchor) => emit('open-menu', anchor, props.message));

const resolvedReplyTarget = computed<Message | undefined>(() => {
  if (!props.message.reply_to_id) return undefined;
  if (props.replyTarget != null) return props.replyTarget;
  return (props.allMessages || []).find(
    (m) => Number(m.id) === Number(props.message.reply_to_id)
  );
});

const replyAuthor = computed(() => {
  if (!resolvedReplyTarget.value) return 'پیام';
  return Number(resolvedReplyTarget.value.sender_id) === Number(props.myUserId)
    ? 'شما'
    : props.peerName || 'مخاطب';
});

const replyPreview = computed(() => {
  if (!resolvedReplyTarget.value) return 'پیام در دسترس نیست';
  return getReplyPreviewText(resolvedReplyTarget.value);
});

const resolvedShowStatus = computed(() =>
  props.showStatus != null
    ? props.showStatus
    : shouldShowMessageStatus(props.message, props.index, props.allMessages, props.myUserId)
);

const showFooter = computed(() => !props.groupedWithNext || resolvedShowStatus.value);

const formattedTime = computed(() => formatTime(props.message.created_at));

const callLog = computed(() => parseCallLogMessage(props.message.content));
const formattedCallDuration = computed(() =>
  callLog.value?.duration ? toPersianDigits(callLog.value.duration) : ''
);

const linkSegments = computed(() =>
  props.message.file_url || callLog.value ? [] : linkifyText(props.message.content)
);

const emojiOnly = computed(
  () =>
    !props.message.file_url &&
    !props.message.reply_to_id &&
    !callLog.value &&
    isEmojiOnly(props.message.content)
);

const statusTitle = computed(() => {
  if (props.message.id == null || props.message.status === 'sending') return 'در حال ارسال...';
  if (props.message.status === 'read') return 'خوانده شد';
  if (props.message.status === 'delivered') return 'تحویل داده شد';
  return 'ارسال شد';
});

function openMenuAtPointer(event: MouseEvent) {
  if (longPress.isRecentLongPress()) return;
  emit('open-menu', { x: event.clientX, y: event.clientY }, props.message);
}

function openMenuAtButton(event: MouseEvent) {
  const target = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
  const rect = target?.getBoundingClientRect();
  const anchor: MenuAnchor = rect
    ? { x: rect.left, y: rect.bottom }
    : { x: event.clientX, y: event.clientY };
  emit('open-menu', anchor, props.message);
}

function onBubbleClickCapture(event: MouseEvent) {
  if (!longPress.consumeLongPress()) return;
  event.preventDefault();
  event.stopPropagation();
}
</script>

<template>
  <div
    class="message"
    :data-message-id="message.id ?? undefined"
    :class="[
      Number(message.sender_id) === Number(myUserId) ? 'sent' : 'received',
      {
        'message-live-enter': isLive,
        'menu-open': isMenuOpen,
        pressing: longPress.isPressing.value,
        'group-prev': groupedWithPrev,
        'group-next': groupedWithNext,
        'emoji-only': emojiOnly,
      },
    ]"
  >
    <div class="message-row">
      <div
        class="message-bubble"
        :class="{ 'media-bubble': message.file_url }"
        :title="formattedTime || undefined"
        @click.capture="onBubbleClickCapture"
        @contextmenu.prevent.stop="openMenuAtPointer"
        @touchstart.passive="longPress.onTouchStart"
        @touchmove.passive="longPress.onTouchMove"
        @touchend="longPress.cancel"
        @touchcancel="longPress.cancel"
      >
        <button
          v-if="message.reply_to_id"
          type="button"
          class="reply-quote"
          @click.stop="resolvedReplyTarget && emit('jump-message', Number(message.reply_to_id))"
        >
          <span class="reply-quote-label">{{ replyAuthor }}</span>
          <span class="reply-quote-text">{{ replyPreview }}</span>
        </button>

        <MessageMedia
          v-if="message.file_url"
          :message="message"
          @preview-image="emit('preview-image', $event)"
          @cancel-upload="emit('cancel-upload', $event)"
        />

        <template v-else>
          <div
            v-if="callLog"
            class="call-log"
            :class="[`call-log--${callLog.kind}`, { 'is-missed': callLog.kind === 'missed' }]"
          >
            <span class="call-log-icon" aria-hidden="true">
              <CallIcon
                :name="callLog.kind === 'video' ? 'video' : callLog.kind === 'missed' ? 'hangup' : 'phone'"
                :size="18"
              />
            </span>
            <span class="call-log-info">
              <span class="call-log-label">{{ callLog.label }}</span>
              <span v-if="formattedCallDuration" class="call-log-duration" dir="ltr">{{ formattedCallDuration }}</span>
            </span>
          </div>
          <template v-else>
            <template v-for="(seg, i) in linkSegments" :key="i"
              ><a
                v-if="seg.href"
                :href="seg.href"
                target="_blank"
                rel="noopener noreferrer nofollow"
                class="message-link"
                @click.stop
                >{{ seg.text }}</a
              ><template v-else>{{ seg.text }}</template></template
            >
          </template>
        </template>
      </div>

      <div class="message-actions">
        <button
          v-if="message.id != null"
          type="button"
          class="message-action-btn message-reply-btn"
          @click.stop="emit('reply', message)"
          aria-label="پاسخ به پیام"
          title="پاسخ به پیام"
        >
          <svg class="icon-svg" viewBox="0 0 24 24" aria-hidden="true">
            <polyline points="9 17 4 12 9 7" />
            <path d="M20 18v-2a4 4 0 0 0-4-4H4" />
          </svg>
        </button>
        <button
          type="button"
          class="message-action-btn message-menu-btn"
          aria-haspopup="menu"
          :aria-expanded="Boolean(isMenuOpen)"
          @click.stop="openMenuAtButton"
          aria-label="گزینه‌های پیام"
          title="گزینه‌های پیام"
        >
          <svg class="icon-svg" viewBox="0 0 24 24" aria-hidden="true">
            <circle cx="12" cy="12" r="1" />
            <circle cx="19" cy="12" r="1" />
            <circle cx="5" cy="12" r="1" />
          </svg>
        </button>
      </div>
    </div>

    <div v-if="message.reactions && message.reactions.length" class="message-reactions">
      <button
        v-for="reaction in message.reactions"
        :key="reaction.emoji"
        type="button"
        class="reaction-chip"
        :class="{ active: reaction.reacted_by_me }"
        :aria-label="`واکنش ${reaction.emoji}`"
        @click.stop="emit('toggle-reaction', message, reaction.emoji)"
      >
        <span class="reaction-emoji">{{ reaction.emoji }}</span>
        <span v-if="reaction.count > 1" class="reaction-count">{{ reaction.count }}</span>
      </button>
    </div>

    <div v-if="showFooter" class="message-footer">
      <div class="message-meta">
        <span
          v-if="resolvedShowStatus"
          class="message-status"
          :class="'status-' + (message.id == null ? 'sending' : message.status)"
          :title="statusTitle"
        >
          <svg v-if="message.id == null || message.status === 'sending'" class="icon-svg" viewBox="0 0 24 24">
            <circle cx="12" cy="12" r="10" />
            <polyline points="12 6 12 12 16 14" />
          </svg>
          <svg v-else-if="message.status === 'read' || message.status === 'delivered'" class="icon-svg" viewBox="0 0 24 24">
            <path d="M18 6 7 17l-5-5" />
            <path d="m22 10-7.5 7.5L13 16" />
          </svg>
          <svg v-else class="icon-svg" viewBox="0 0 24 24">
            <path d="M20 6 9 17l-5-5" />
          </svg>
        </span>
        <span class="message-time">{{ formattedTime }}</span>
      </div>
    </div>
  </div>
</template>

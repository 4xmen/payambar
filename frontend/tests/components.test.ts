import { describe, it, expect, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import LoginForm from '@/components/auth/LoginForm.vue';
import RegisterForm from '@/components/auth/RegisterForm.vue';
import RulesModal from '@/components/auth/RulesModal.vue';
import UserProfileBar from '@/components/chat/UserProfileBar.vue';
import ConversationItem from '@/components/chat/ConversationItem.vue';
import UserSearchItem from '@/components/chat/UserSearchItem.vue';
import ChatHeader from '@/components/chat/ChatHeader.vue';
import MessageItem from '@/components/chat/MessageItem.vue';
import ActiveCallBar from '@/components/call/ActiveCallBar.vue';
import CallManager from '@/components/call/CallManager.vue';
import IncomingCallModal from '@/components/call/IncomingCallModal.vue';
import VideoCallOverlay from '@/components/call/VideoCallOverlay.vue';
import VoiceCallOverlay from '@/components/call/VoiceCallOverlay.vue';
import { useCall } from '@/composables/useCall';
import { useConfirm } from '@/composables/useConfirm';
import { useToast } from '@/composables/useToast';
import ProfileModal from '@/components/profile/ProfileModal.vue';
import AboutTab from '@/components/profile/tabs/AboutTab.vue';
import AppearanceTab from '@/components/profile/tabs/AppearanceTab.vue';
import NewChatModal from '@/components/chat/NewChatModal.vue';
import MessageInputArea from '@/components/chat/MessageInputArea.vue';
import MessageMedia from '@/components/chat/MessageMedia.vue';
import VoicePlayer from '@/components/chat/VoicePlayer.vue';
import MessageContextMenu from '@/components/chat/MessageContextMenu.vue';
import ConversationContextMenu from '@/components/chat/ConversationContextMenu.vue';
import ChatListPanel from '@/components/chat/ChatListPanel.vue';
import MessagesContainer from '@/components/chat/MessagesContainer.vue';
import ChatPanel from '@/components/chat/ChatPanel.vue';
import ConfirmModal from '@/components/ui/ConfirmModal.vue';
import ToastNotification from '@/components/ui/ToastNotification.vue';
import type { Conversation, Message } from '@/types';

describe('Component Unit Tests', () => {
  describe('RulesModal.vue', () => {
    it('renders rules modal and emits close event on button click', async () => {
      const wrapper = mount(RulesModal);
      expect(wrapper.text()).toContain('قوانین استفاده و رمزنگاری');
      const closeBtn = wrapper.find('.primary-btn');
      await closeBtn.trigger('click');
      expect(wrapper.emitted('close')).toBeTruthy();
    });
  });

  describe('LoginForm.vue', () => {
    it('renders username and password inputs with visible labels', () => {
      const wrapper = mount(LoginForm);
      const labels = wrapper.findAll('label');
      expect(labels.length).toBe(2);
      expect(labels[0].text()).toBe('نام کاربری');
      expect(labels[1].text()).toBe('رمز عبور');

      const inputs = wrapper.findAll('input');
      expect(inputs.length).toBe(2);
      expect(inputs[0].attributes('placeholder')).toBe('نام کاربری');
      expect(inputs[1].attributes('placeholder')).toBe('رمز عبور');
      expect(inputs[1].attributes('type')).toBe('password');
    });

    it('toggles password visibility on eye button click', async () => {
      const wrapper = mount(LoginForm);
      expect(wrapper.find('#login-password').attributes('type')).toBe('password');

      const toggleBtn = wrapper.find('.password-toggle-btn');
      expect(toggleBtn.exists()).toBe(true);

      await toggleBtn.trigger('click');
      expect(wrapper.find('#login-password').attributes('type')).toBe('text');

      await toggleBtn.trigger('click');
      expect(wrapper.find('#login-password').attributes('type')).toBe('password');
    });
  });

  describe('RegisterForm.vue', () => {
    it('renders username, password, confirm, rules checkbox with visible labels', () => {
      const wrapper = mount(RegisterForm);
      const labels = wrapper.findAll('label');
      expect(labels.length).toBe(4);
      expect(labels[0].text()).toBe('نام کاربری');
      expect(labels[1].text()).toBe('رمز عبور');
      expect(labels[2].text()).toBe('تکرار رمز عبور');

      const inputs = wrapper.findAll('input');
      expect(inputs.length).toBe(4);
      expect(inputs[0].attributes('placeholder')).toBe('نام کاربری');
      expect(inputs[3].attributes('type')).toBe('checkbox');
    });

    it('toggles password and confirm visibility', async () => {
      const wrapper = mount(RegisterForm);
      const toggleBtns = wrapper.findAll('.password-toggle-btn');
      expect(toggleBtns.length).toBe(2);

      expect(wrapper.find('#reg-password').attributes('type')).toBe('password');
      expect(wrapper.find('#reg-confirm').attributes('type')).toBe('password');

      await toggleBtns[0].trigger('click');
      expect(wrapper.find('#reg-password').attributes('type')).toBe('text');

      await toggleBtns[1].trigger('click');
      expect(wrapper.find('#reg-confirm').attributes('type')).toBe('text');
    });
  });

  describe('UserProfileBar.vue', () => {
    it('renders user profile info and emits open-profile on click', async () => {
      const wrapper = mount(UserProfileBar, {
        props: {
          avatarUrl: null,
          username: 'sadegh',
          displayName: 'صادق',
          statusText: 'آنلاین',
        },
      });

      expect(wrapper.text()).toContain('صادق');
      expect(wrapper.text()).toContain('آنلاین');
      await wrapper.find('.user-avatar').trigger('click');
      expect(wrapper.emitted('open-profile')).toBeTruthy();
    });
  });

  describe('ConversationItem.vue', () => {
    it('renders conversation details and emits select on click', async () => {
      const conv: Conversation = {
        id: 1,
        user_id: 10,
        username: 'alice',
        display_name: 'Alice Wonder',
        last_message_at: '2026-02-23T10:00:00Z',
        last_message_preview: 'سلام',
        unread_count: 3,
        is_online: true,
      };

      const wrapper = mount(ConversationItem, {
        props: {
          conversation: conv,
          isActive: false,
        },
      });

      expect(wrapper.text()).toContain('Alice Wonder');
      expect(wrapper.text()).toContain('سلام');
      expect(wrapper.find('.unread-badge').text()).toBe('3');
      expect(wrapper.find('.online-indicator').exists()).toBe(true);

      await wrapper.trigger('click');
      expect(wrapper.emitted('select')?.[0]).toEqual([conv]);
    });
  });

  describe('UserSearchItem.vue', () => {
    it('renders search result user and emits select on click and keyboard', async () => {
      const rawUser = {
        id: 5,
        username: 'bob',
        display_name: 'Bob Ross',
        avatar_url: '',
        is_online: true,
      };

      const wrapper = mount(UserSearchItem, {
        props: {
          user: rawUser,
        },
      });

      expect(wrapper.text()).toContain('Bob Ross');
      expect(wrapper.text()).toContain('@bob');
      expect(wrapper.text()).toContain('آنلاین');
      expect(wrapper.find('.chevron svg').exists()).toBe(true);

      await wrapper.trigger('click');
      expect(wrapper.emitted('select')).toBeTruthy();

      await wrapper.trigger('keydown.enter');
      expect(wrapper.emitted('select')?.length).toBe(2);
    });
  });

  describe('ChatHeader.vue', () => {
    it('renders active chat header with call button and emits call', async () => {
      const conv: Conversation = {
        id: 1,
        user_id: 20,
        username: 'maryam',
        display_name: 'مریم',
        is_online: true,
      };

      const wrapper = mount(ChatHeader, {
        props: {
          conversation: conv,
          currentConversationId: 20,
        },
      });

      expect(wrapper.text()).toContain('مریم');
      expect(wrapper.text()).toContain('آنلاین');

      const callBtn = wrapper.find('.call-btn');
      expect(callBtn.exists()).toBe(true);
      await callBtn.trigger('click');
      expect(wrapper.emitted('call')).toBeTruthy();

      const videoCallBtn = wrapper.find('.video-call-btn');
      expect(videoCallBtn.exists()).toBe(true);
      await videoCallBtn.trigger('click');
      expect(wrapper.emitted('video-call')).toBeTruthy();
    });
  });

  describe('MessageItem.vue', () => {
    it('renders text message bubble with sent/received styling', () => {
      const msg: Message = {
        id: 1,
        sender_id: 1,
        receiver_id: 2,
        content: 'سلام روز بخیر',
        status: 'read',
        created_at: '2026-02-23T10:00:00Z',
      };

      const wrapper = mount(MessageItem, {
        props: {
          message: msg,
          index: 0,
          allMessages: [msg],
          myUserId: 1,
        },
      });

      expect(wrapper.classes()).toContain('sent');
      expect(wrapper.text()).toContain('سلام روز بخیر');
      const status = wrapper.find('.message-status');
      expect(status.exists()).toBe(true);
      expect(status.classes()).toContain('status-read');
      expect(status.attributes('title')).toBe('خوانده شد');
    });

    it('marks a sent message with sent status on the latest message', () => {
      const msg: Message = {
        id: 1,
        sender_id: 1,
        receiver_id: 2,
        content: 'پیام ارسال شده',
        status: 'sent',
        created_at: '2026-02-23T10:00:00Z',
      };

      const wrapper = mount(MessageItem, {
        props: {
          message: msg,
          index: 0,
          allMessages: [msg],
          myUserId: 1,
        },
      });

      const status = wrapper.find('.message-status');
      expect(status.exists()).toBe(true);
      expect(status.classes()).toContain('status-sent');
      expect(status.attributes('title')).toBe('ارسال شد');
    });

    it('renders call history messages with an icon, label, and duration', () => {
      const voiceMsg: Message = {
        id: 10,
        sender_id: 1,
        receiver_id: 2,
        content: 'تماس صوتی (05:23)',
        status: 'read',
        created_at: '2026-02-23T10:00:00Z',
      };
      const voiceWrapper = mount(MessageItem, {
        props: {
          message: voiceMsg,
          index: 0,
          allMessages: [voiceMsg],
          myUserId: 1,
        },
      });

      expect(voiceWrapper.find('.call-log').exists()).toBe(true);
      expect(voiceWrapper.find('.call-log').classes()).toContain('call-log--voice');
      expect(voiceWrapper.find('.call-log-icon svg').exists()).toBe(true);
      expect(voiceWrapper.find('.call-log-label').text()).toBe('تماس صوتی');
      expect(voiceWrapper.find('.call-log-duration').text()).toBe('۰۵:۲۳');
      expect(voiceWrapper.text()).not.toContain('(05:23)');

      const videoMsg: Message = {
        ...voiceMsg,
        id: 11,
        content: 'تماس تصویری (01:07)',
      };
      const videoWrapper = mount(MessageItem, {
        props: {
          message: videoMsg,
          index: 0,
          allMessages: [videoMsg],
          myUserId: 1,
        },
      });
      expect(videoWrapper.find('.call-log').classes()).toContain('call-log--video');
      expect(videoWrapper.find('.call-log-label').text()).toBe('تماس تصویری');
      expect(videoWrapper.find('.call-log-duration').text()).toBe('۰۱:۰۷');

      const missedMsg: Message = {
        ...voiceMsg,
        id: 12,
        content: 'تماس ناموفق',
      };
      const missedWrapper = mount(MessageItem, {
        props: {
          message: missedMsg,
          index: 0,
          allMessages: [missedMsg],
          myUserId: 1,
        },
      });
      expect(missedWrapper.find('.call-log').classes()).toContain('is-missed');
      expect(missedWrapper.find('.call-log-label').text()).toBe('تماس ناموفق');
      expect(missedWrapper.find('.call-log-duration').exists()).toBe(false);
      expect(missedWrapper.findAll('.call-log-icon svg line').length).toBe(1);
    });

    it('does not show message status for older messages when newer sent message has same status', () => {
      const msg1: Message = {
        id: 1,
        sender_id: 1,
        receiver_id: 2,
        content: 'پیام اول',
        status: 'read',
        created_at: '2026-02-23T10:00:00Z',
      };
      const msg2: Message = {
        id: 2,
        sender_id: 1,
        receiver_id: 2,
        content: 'پیام دوم',
        status: 'read',
        created_at: '2026-02-23T10:01:00Z',
      };

      const wrapper1 = mount(MessageItem, {
        props: {
          message: msg1,
          index: 0,
          allMessages: [msg1, msg2],
          myUserId: 1,
        },
      });
      expect(wrapper1.find('.message-status').exists()).toBe(false);

      const wrapper2 = mount(MessageItem, {
        props: {
          message: msg2,
          index: 1,
          allMessages: [msg1, msg2],
          myUserId: 1,
        },
      });
      expect(wrapper2.find('.message-status').exists()).toBe(true);
    });

    it('renders image media message and emits preview-image on click', async () => {
      const msg: Message = {
        id: 2,
        sender_id: 2,
        receiver_id: 1,
        content: '',
        file_url: '/uploads/pic.png',
        file_name: 'pic.png',
        status: 'delivered',
        created_at: '2026-02-23T10:05:00Z',
      };

      const wrapper = mount(MessageItem, {
        props: {
          message: msg,
          index: 1,
          allMessages: [msg],
          myUserId: 1,
        },
      });

      expect(wrapper.classes()).toContain('received');
      expect(wrapper.find('img.message-image').exists()).toBe(true);
      expect(wrapper.find('.message-status').exists()).toBe(false);

      await wrapper.find('.message-image-btn').trigger('click');
      expect(wrapper.emitted('preview-image')).toBeTruthy();
      expect(wrapper.emitted('preview-image')?.[0]).toEqual(['/uploads/pic.png']);
    });
  });

  describe('ActiveCallBar.vue', () => {
    it('renders active call details and buttons', async () => {
      const wrapper = mount(ActiveCallBar, {
        props: {
          activeCall: {
            user_id: 10,
            username: 'reza',
            displayName: 'رضا',
            callType: 'audio',
          },
          callDuration: '02:15',
          chatListOpen: false,
          currentConversationId: 10,
        },
      });

      expect(wrapper.text()).toContain('در حال مکالمه با رضا');
      expect(wrapper.text()).toContain('02:15');

      const hangupBtn = wrapper.find('.btn-hangup');
      await hangupBtn.trigger('click');
      expect(wrapper.emitted('hangup')).toBeTruthy();
    });

    it('renders expand video button for video calls and emits expand-video', async () => {
      const wrapper = mount(ActiveCallBar, {
        props: {
          activeCall: {
            user_id: 10,
            username: 'reza',
            displayName: 'رضا',
            callType: 'video',
          },
          callDuration: '01:00',
          chatListOpen: false,
          currentConversationId: 10,
        },
      });

      const expandBtn = wrapper.find('.btn-expand-video');
      expect(expandBtn.exists()).toBe(true);
      await expandBtn.trigger('click');
      expect(wrapper.emitted('expand-video')).toBeTruthy();

      await wrapper.trigger('click');
      expect(wrapper.emitted('expand-video')?.length).toBe(2);
    });

    it('uses remoteSpeaking for peer avatar and renders remoteMuted indicator', () => {
      const wrapper = mount(ActiveCallBar, {
        props: {
          activeCall: {
            user_id: 10,
            username: 'reza',
            displayName: 'رضا',
            callType: 'audio',
          },
          callDuration: '01:05',
          chatListOpen: false,
          currentConversationId: 10,
          isSpeaking: true,
          remoteSpeaking: false,
          remoteMuted: true,
        },
      });

      expect(wrapper.find('.active-call-avatar').classes()).not.toContain('is-speaking');
      expect(wrapper.find('.call-remote-muted-pill').exists()).toBe(true);
    });

    it('prioritizes reconnecting status and shows signal bars even when callDuration is set', () => {
      const wrapper = mount(ActiveCallBar, {
        props: {
          activeCall: {
            user_id: 10,
            username: 'reza',
            displayName: 'رضا',
            callType: 'audio',
          },
          callDuration: '03:12',
          connectionState: 'reconnecting',
          connectionQuality: 1,
          chatListOpen: false,
          currentConversationId: 10,
        },
      });

      expect(wrapper.text()).toContain('در حال اتصال مجدد...');
      expect(wrapper.text()).not.toContain('03:12');
      const signalBars = wrapper.find('.signal-bars');
      expect(signalBars.exists()).toBe(true);
      expect(signalBars.classes()).toContain('is-poor');
    });
  });

  describe('IncomingCallModal.vue', () => {
    it('shows video call label and audio-only accept button when callType is video', async () => {
      const wrapper = mount(IncomingCallModal, {
        props: {
          incomingCall: {
            sender_id: 10,
            username: 'reza',
            displayName: 'رضا',
            callType: 'video',
          },
        },
      });

      expect(wrapper.text()).toContain('تماس تصویری ورودی...');
      const audioBtn = wrapper.find('.btn-accept-audio');
      expect(audioBtn.exists()).toBe(true);
      await audioBtn.trigger('click');
      expect(wrapper.emitted('accept-audio')).toBeTruthy();
    });
  });

  describe('VideoCallOverlay.vue', () => {
    it('renders controls and emits video actions', async () => {
      const wrapper = mount(VideoCallOverlay, {
        props: {
          activeCall: {
            user_id: 10,
            username: 'reza',
            displayName: 'رضا',
            callType: 'video',
          },
          localStream: null,
          remoteVideoStream: null,
          callDuration: '00:42',
          connectionState: 'connected',
          isMuted: false,
          isCameraOff: false,
          remoteCameraOff: true,
          connectionQuality: 2,
          facingMode: 'user',
          hasMultipleCameras: true,
        },
      });

      expect(wrapper.text()).toContain('رضا');
      expect(wrapper.text()).toContain('00:42');
      expect(wrapper.text()).toContain('دوربین مخاطب خاموش است');
      const signalBars = wrapper.find('.signal-bars');
      expect(signalBars.exists()).toBe(true);
      expect(signalBars.classes()).toContain('is-fair');
      expect(wrapper.findAll('.signal-bar.active').length).toBe(2);

      await wrapper.find('.video-minimize-btn').trigger('click');
      expect(wrapper.emitted('minimize')).toBeTruthy();

      const ctrlBtns = wrapper.findAll('.video-ctrl-btn');
      expect(ctrlBtns.length).toBe(4);
      await ctrlBtns[0].trigger('click');
      await ctrlBtns[1].trigger('click');
      await ctrlBtns[2].trigger('click');
      await ctrlBtns[3].trigger('click');

      expect(wrapper.emitted('toggle-mute')).toBeTruthy();
      expect(wrapper.emitted('toggle-camera')).toBeTruthy();
      expect(wrapper.emitted('switch-camera')).toBeTruthy();
      expect(wrapper.emitted('hangup')).toBeTruthy();
    });

    it('toggles video fit mode, shows remote muted badge, and renders audio unlock banner', async () => {
      const wrapper = mount(VideoCallOverlay, {
        props: {
          activeCall: {
            user_id: 10,
            username: 'reza',
            displayName: 'رضا',
            callType: 'video',
          },
          localStream: null,
          remoteVideoStream: null,
          callDuration: '00:42',
          connectionState: 'connected',
          remoteMuted: true,
          audioPlaybackBlocked: true,
        },
      });

      expect(wrapper.find('.video-remote-muted-pill').exists()).toBe(true);
      const unlockBtn = wrapper.find('.video-audio-unlock-banner');
      expect(unlockBtn.exists()).toBe(true);
      await unlockBtn.trigger('click');
      expect(wrapper.emitted('retry-audio')).toBeTruthy();

      expect(wrapper.find('.remote-video-el').classes()).not.toContain('is-contain');
      await wrapper.find('.video-fit-btn').trigger('click');
      expect(wrapper.find('.remote-video-el').classes()).toContain('is-contain');
    });
  });

  describe('VideoCallOverlay.vue controls', () => {
    it('hides controls after 3s of connected video and shows them on tap', async () => {
      vi.useFakeTimers();
      const wrapper = mount(VideoCallOverlay, {
        props: {
          activeCall: { user_id: 10, username: 'reza', callType: 'video' as const },
          localStream: null,
          remoteVideoStream: new MediaStream(),
          callDuration: '00:01',
          connectionState: 'connected' as const,
        },
      });
      try {
        expect(wrapper.classes()).not.toContain('controls-hidden');
        await vi.advanceTimersByTimeAsync(3000);
        expect(wrapper.classes()).toContain('controls-hidden');
        await wrapper.find('.video-call-stage').trigger('click');
        expect(wrapper.classes()).not.toContain('controls-hidden');
        await wrapper.setProps({ connectionState: 'reconnecting' });
        await vi.advanceTimersByTimeAsync(5000);
        expect(wrapper.classes()).not.toContain('controls-hidden');
      } finally {
        wrapper.unmount();
        vi.useRealTimers();
      }
    });
  });

  describe('VoiceCallOverlay.vue', () => {
    it('renders voice call details and emits call controls', async () => {
      const wrapper = mount(VoiceCallOverlay, {
        props: {
          activeCall: {
            user_id: 10,
            username: 'reza',
            displayName: 'رضا',
            callType: 'audio',
          },
          callDuration: '01:23',
          connectionState: 'connected',
          connectionQuality: 3,
          isMuted: false,
          isSpeaking: true,
        },
      });

      expect(wrapper.text()).toContain('رضا');
      expect(wrapper.text()).toContain('01:23');
      expect(wrapper.find('.voice-avatar-wrap').classes()).toContain('is-speaking');

      await wrapper.find('.voice-minimize-btn').trigger('click');
      expect(wrapper.emitted('minimize')).toBeTruthy();

      const ctrlBtns = wrapper.findAll('.voice-ctrl-btn');
      expect(ctrlBtns.length).toBe(2);
      await ctrlBtns[0].trigger('click');
      await ctrlBtns[1].trigger('click');

      expect(wrapper.emitted('toggle-mute')).toBeTruthy();
      expect(wrapper.emitted('hangup')).toBeTruthy();
    });

    it('drives the voice meter from real mic level and hides it while muted', async () => {
      const baseProps = {
        activeCall: {
          user_id: 10,
          username: 'reza',
          displayName: 'رضا',
          callType: 'audio' as const,
        },
        callDuration: '01:23',
        connectionState: 'connected' as const,
        connectionQuality: 3 as const,
        isSpeaking: false,
      };

      const silent = mount(VoiceCallOverlay, {
        props: { ...baseProps, isMuted: false, micLevel: 0 },
      });
      const silentHeights = silent
        .findAll('.voice-level-meter span')
        .map((el) => parseInt(el.attributes('style')?.match(/height:\s*(\d+)px/)?.[1] || '0', 10));
      expect(silentHeights.every((h) => h === 4)).toBe(true);
      expect(silent.find('.voice-avatar-ring').exists()).toBe(false);

      const loud = mount(VoiceCallOverlay, {
        props: { ...baseProps, isMuted: false, isSpeaking: true, micLevel: 0.8 },
      });
      const loudHeights = loud
        .findAll('.voice-level-meter span')
        .map((el) => parseInt(el.attributes('style')?.match(/height:\s*(\d+)px/)?.[1] || '0', 10));
      expect(loudHeights.some((h) => h > 15)).toBe(true);
      expect(loud.find('.voice-avatar-ring').exists()).toBe(true);
      expect(loud.find('.voice-avatar-wrap').classes()).toContain('is-speaking');

      const muted = mount(VoiceCallOverlay, {
        props: { ...baseProps, isMuted: true, isSpeaking: true, micLevel: 0.9 },
      });
      expect(muted.find('.voice-level-meter').exists()).toBe(false);
      expect(muted.find('.voice-avatar-ring').exists()).toBe(false);
      expect(muted.find('.voice-avatar-wrap').classes()).not.toContain('is-speaking');
      expect(muted.text()).toContain('میکروفون شما قطع است');
    });
  });

  describe('CallManager.vue', () => {
    it('switches between VideoCallOverlay and ActiveCallBar on minimize and expand', async () => {
      const call = useCall();
      call.activeCall.value = {
        user_id: 10,
        username: 'reza',
        displayName: 'رضا',
        callType: 'video',
      };

      const wrapper = mount(CallManager, {
        props: {
          chatListOpen: false,
          currentConversationId: 10,
        },
      });

      try {
        expect(wrapper.find('.video-call-overlay').exists()).toBe(true);
        expect(wrapper.find('.active-call-bar').exists()).toBe(false);

        await wrapper.find('.video-minimize-btn').trigger('click');
        expect(wrapper.find('.video-call-overlay').exists()).toBe(false);
        expect(wrapper.find('.floating-video').exists()).toBe(true);
        expect(wrapper.find('.active-call-bar').exists()).toBe(false);

        await wrapper.find('.floating-video-expand').trigger('click');
        expect(wrapper.find('.video-call-overlay').exists()).toBe(true);
      } finally {
        call.activeCall.value = null;
        wrapper.unmount();
      }
    });

    it('shows VoiceCallOverlay for audio calls and minimizes to ActiveCallBar', async () => {
      const call = useCall();
      call.activeCall.value = {
        user_id: 11,
        username: 'sara',
        displayName: 'سارا',
        callType: 'audio',
      };

      const wrapper = mount(CallManager, {
        props: {
          chatListOpen: false,
          currentConversationId: 11,
        },
      });

      try {
        expect(wrapper.find('.voice-call-overlay').exists()).toBe(true);
        expect(wrapper.find('.active-call-bar').exists()).toBe(false);

        await wrapper.find('.voice-minimize-btn').trigger('click');
        expect(wrapper.find('.voice-call-overlay').exists()).toBe(false);
        expect(wrapper.find('.active-call-bar').exists()).toBe(true);

        await wrapper.find('.btn-expand-voice').trigger('click');
        expect(wrapper.find('.voice-call-overlay').exists()).toBe(true);
      } finally {
        call.activeCall.value = null;
        wrapper.unmount();
      }
    });
  });

  describe('AboutTab.vue', () => {
    it('renders application version and title', () => {
      const wrapper = mount(AboutTab, {
        props: {
          appVersion: '1.2.3',
        },
      });

      expect(wrapper.text()).toContain('PayamBar');
      expect(wrapper.text()).toContain('نسخه 1.2.3');
    });
  });

  describe('ProfileModal.vue', () => {
    it('renders modal tabs', () => {
      const wrapper = mount(ProfileModal, {
        props: {
          isOpen: true,
          appVersion: '1.0.0',
        },
      });

      expect(wrapper.text()).toContain('پروفایل');
      expect(wrapper.text()).toContain('ظاهر');
      expect(wrapper.text()).toContain('اعلان‌ها');
      expect(wrapper.text()).toContain('حساب');
      expect(wrapper.text()).toContain('درباره');

      const saveBtn = wrapper.find('.profile-modal-footer .btn-primary');
      expect(saveBtn.exists()).toBe(true);
      expect(saveBtn.text()).toContain('ذخیره تغییرات');
      expect(saveBtn.attributes('form')).toBe('profile-form');
    });
  });

  describe('AppearanceTab.vue', () => {
    it('renders theme options and allows selecting theme', async () => {
      const wrapper = mount(AppearanceTab);
      expect(wrapper.text()).toContain('انتخاب پوسته');
      expect(wrapper.text()).toContain('پوسته روشن');
      expect(wrapper.text()).toContain('پوسته تیره');
      expect(wrapper.text()).toContain('خودکار');

      const darkOption = wrapper.findAll('.theme-option-card')[1];
      await darkOption.trigger('click');
      expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    });
  });

  describe('MessageInputArea.vue', () => {
    it('handles clipboard paste of image files', async () => {
      const wrapper = mount(MessageInputArea, {
        props: {
          show: true,
          recordingVoice: false,
          recordingElapsedSec: 0,
          uploadingFile: false,
          sendingVoice: false,
          messageText: '',
        },
      });

      const textarea = wrapper.find('textarea');
      const fakeFile = new File(['dummy'], 'screenshot.png', { type: 'image/png' });

      // Trigger paste with a file
      await textarea.trigger('paste', {
        clipboardData: {
          files: [fakeFile],
          items: [],
        },
      });

      expect(wrapper.emitted('select-file')).toBeTruthy();
      expect(wrapper.emitted('select-file')?.[0][0]).toBe(fakeFile);
    });
    it('emits cancel-voice event when cancel button is clicked during recording', async () => {
      const wrapper = mount(MessageInputArea, {
        props: {
          show: true,
          recordingVoice: true,
          recordingElapsedSec: 5,
          uploadingFile: false,
          sendingVoice: false,
          messageText: '',
        },
      });

      expect(wrapper.find('.recording-panel').exists()).toBe(true);
      const cancelBtn = wrapper.find('.rec-cancel');
      expect(cancelBtn.exists()).toBe(true);
      await cancelBtn.trigger('click');
      expect(wrapper.emitted('cancel-voice')).toBeTruthy();
    });

    it('switches primary action between mic and send based on messageText', async () => {
      const wrapper = mount(MessageInputArea, {
        props: {
          show: true,
          recordingVoice: false,
          recordingElapsedSec: 0,
          uploadingFile: false,
          sendingVoice: false,
          messageText: '',
        },
      });

      expect(wrapper.find('.mic-btn').exists()).toBe(true);
      expect(wrapper.find('.send-btn').exists()).toBe(false);

      await wrapper.setProps({ messageText: 'سلام' });
      expect(wrapper.find('.mic-btn').exists()).toBe(false);
      expect(wrapper.find('.send-btn').exists()).toBe(true);
    });

    it('emits pause and preview actions while recording and renders warning near limit', async () => {
      const wrapper = mount(MessageInputArea, {
        props: {
          show: true,
          recordingVoice: true,
          recordingPaused: false,
          recordingElapsedSec: 280,
          maxVoiceSec: 300,
          uploadingFile: false,
          sendingVoice: false,
          messageText: '',
        },
      });

      expect(wrapper.find('.recording-panel').classes()).toContain('is-warning');
      expect(wrapper.find('.rec-limit').text()).toContain('05:00');

      await wrapper.find('.rec-pause').trigger('click');
      expect(wrapper.emitted('toggle-voice-pause')).toBeTruthy();

      await wrapper.find('.rec-preview').trigger('click');
      expect(wrapper.emitted('preview-voice')).toBeTruthy();
    });

    it('renders voice preview bar and emits send or discard', async () => {
      const file = new File(['abc'], 'voice-1.webm', { type: 'audio/webm' });
      const wrapper = mount(MessageInputArea, {
        props: {
          show: true,
          recordingVoice: false,
          recordingElapsedSec: 0,
          voicePreview: { url: 'blob:voice-1', file, durationSec: 12 },
          uploadingFile: false,
          sendingVoice: false,
          messageText: '',
        },
      });

      expect(wrapper.find('.voice-preview-panel').exists()).toBe(true);
      expect(wrapper.find('.voice-preview-panel .vp-time').text()).toBe('00:12');

      await wrapper.find('.voice-preview-panel .send-btn').trigger('click');
      expect(wrapper.emitted('send-voice-preview')).toBeTruthy();

      await wrapper.find('.voice-preview-panel .rec-cancel').trigger('click');
      expect(wrapper.emitted('discard-voice-preview')).toBeTruthy();
    });
  });

  describe('VoicePlayer.vue', () => {
    it('displays initialDuration before playback starts', () => {
      const wrapper = mount(VoicePlayer, {
        props: {
          src: '/api/files/voice-1.webm',
          initialDuration: 85,
        },
      });

      expect(wrapper.find('.vp-time').text()).toBe('01:25');
    });
  });

  describe('Attachment preview & MessageMedia.vue', () => {
    it('renders staged attachments strip, enables send, and emits remove-attachment', async () => {
      const file = new File(['hello'], 'doc.pdf', { type: 'application/pdf' });
      const wrapper = mount(MessageInputArea, {
        props: {
          show: true,
          recordingVoice: false,
          recordingElapsedSec: 0,
          pendingAttachments: [
            { id: 'att-1', file, previewUrl: '', isImage: false, isVideo: false },
          ],
          uploadingFile: false,
          sendingVoice: false,
          messageText: '',
        },
      });

      expect(wrapper.find('.attachment-preview-strip').exists()).toBe(true);
      expect(wrapper.find('.attachment-name').text()).toBe('doc.pdf');
      expect(wrapper.find('.send-btn').exists()).toBe(true);

      await wrapper.find('.attachment-remove').trigger('click');
      expect(wrapper.emitted('remove-attachment')?.[0]).toEqual(['att-1']);
    });

    it('renders file size and upload progress/cancel on MessageMedia', async () => {
      const completed = mount(MessageMedia, {
        props: {
          message: {
            id: 10,
            sender_id: 1,
            receiver_id: 2,
            content: '',
            file_name: 'report.pdf',
            file_url: '/api/files/report.pdf',
            file_size: 2048,
            status: 'sent',
            created_at: '2026-02-23T10:00:00Z',
          },
        },
      });
      expect(completed.find('.file-action').text()).toContain('2.0 KB');

      const uploading = mount(MessageMedia, {
        props: {
          message: {
            id: null,
            client_message_id: 'upload-1',
            sender_id: 1,
            receiver_id: 2,
            content: '',
            file_name: 'report.pdf',
            file_url: '#pending-upload',
            file_size: 2048,
            upload_progress: 42,
            status: 'sending',
            created_at: '2026-02-23T10:00:00Z',
          },
        },
      });
      expect(uploading.find('.file-action').text()).toContain('42%');
      await uploading.find('.file-upload-cancel').trigger('click');
      expect(uploading.emitted('cancel-upload')?.[0]).toEqual(['upload-1']);
    });
  });

  describe('MessagesContainer.vue', () => {
    it('renders desktop empty state when no conversation is selected', () => {
      const wrapper = mount(MessagesContainer, {
        props: {
          currentConversationId: null,
          loadingMessages: false,
          loadingOlderMessages: false,
          hasMore: false,
          messages: [],
          myUserId: 1,
          pullToRefresh: {
            startY: 0,
            currentY: 0,
            pulling: false,
            refreshing: false,
            threshold: 70,
            ready: false,
          },
        },
      });

      expect(wrapper.find('.desktop-empty-state').exists()).toBe(true);
      expect(wrapper.text()).toContain('پیام‌رسان پیامبر');
    });
  });

  describe('ChatListPanel.vue', () => {
    it('renders conversation search bar and updates searchQuery', () => {
      const wrapper = mount(ChatListPanel, {
        props: {
          chatListOpen: true,
          avatarUrl: null,
          username: 'user1',
          displayName: 'User 1',
          statusText: 'آنلاین',
          loadingConversations: false,
          filteredConversations: [],
          currentConversationId: null,
          conversationMenu: { show: false, x: 0, y: 0, conversation: null },
          showNewChatModal: false,
          token: 'test',
          searchQuery: '',
        },
      });

      const searchInput = wrapper.find('.chat-search-input');
      expect(searchInput.exists()).toBe(true);
      expect(searchInput.attributes('placeholder')).toContain('جستجوی گفتگوها');
    });
  });

  describe('NewChatModal.vue', () => {
    it('renders new chat modal with search input', () => {
      const wrapper = mount(NewChatModal, {
        props: {
          isOpen: true,
          token: 'test-token',
        },
      });

      expect(wrapper.text()).toContain('گفتگوی جدید');
      const searchInput = wrapper.find('input[type="search"]');
      expect(searchInput.exists()).toBe(true);
      expect(searchInput.attributes('placeholder')).toContain('نام کاربری');
    });
  });

  describe('ToastNotification.vue', () => {
    it('shows the active toast text and hides it after the duration', async () => {
      vi.useFakeTimers();
      try {
        const { showToast } = useToast();
        const wrapper = mount(ToastNotification);
        showToast('ذخیره شد', 'success', 1000);
        await wrapper.vm.$nextTick();

        const toast = wrapper.find('#toast');
        expect(toast.text()).toContain('ذخیره شد');
        expect(toast.classes()).toContain('show');
        expect(toast.classes()).toContain('success');

        vi.advanceTimersByTime(1100);
        await wrapper.vm.$nextTick();
        expect(toast.classes()).not.toContain('show');
        wrapper.unmount();
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe('ConfirmModal.vue', () => {
    it('displays confirmation content and resolves true when confirmed', async () => {
      const { confirm, handleCancel } = useConfirm();
      const wrapper = mount(ConfirmModal);
      try {
        const promise = confirm({
          title: 'تأیید حذف',
          message: 'آیا مطمئن هستید؟',
          variant: 'danger',
        });
        await wrapper.vm.$nextTick();

        expect(wrapper.text()).toContain('تأیید حذف');
        expect(wrapper.text()).toContain('آیا مطمئن هستید؟');
        await wrapper.find('.btn-danger-confirm').trigger('click');
        await expect(promise).resolves.toBe(true);
      } finally {
        handleCancel();
        wrapper.unmount();
      }
    });
  });

  describe('Message replies and reactions', () => {
    const baseMsg: Message = {
      id: 2,
      sender_id: 2,
      receiver_id: 1,
      content: 'پاسخ من',
      status: 'delivered',
      created_at: '2026-02-23T10:01:00Z',
      reply_to_id: 1,
      reactions: [
        { emoji: '👍', count: 2, reacted_by_me: true },
        { emoji: '❤️', count: 1, reacted_by_me: false },
      ],
    };
    const original: Message = {
      id: 1,
      sender_id: 1,
      receiver_id: 2,
      content: 'پیام اصلی',
      status: 'read',
      created_at: '2026-02-23T10:00:00Z',
    };

    it('renders reply quote and reaction chips and emits events', async () => {
      const wrapper = mount(MessageItem, {
        props: {
          message: baseMsg,
          index: 1,
          allMessages: [original, baseMsg],
          myUserId: 1,
        },
      });

      expect(wrapper.find('.reply-quote').exists()).toBe(true);
      expect(wrapper.find('.reply-quote-label').text()).toBe('شما');
      expect(wrapper.find('.reply-quote-text').text()).toBe('پیام اصلی');

      await wrapper.find('.reply-quote').trigger('click');
      expect(wrapper.emitted('jump-message')?.[0]).toEqual([1]);

      const chips = wrapper.findAll('.reaction-chip');
      expect(chips).toHaveLength(2);
      expect(chips[0].classes()).toContain('active');
      expect(chips[0].text()).toContain('2');

      await chips[1].trigger('click');
      expect(wrapper.emitted('toggle-reaction')?.[0]).toEqual([baseMsg, '❤️']);
    });

    it('shows reply preview in composer and emits cancel-reply', async () => {
      const wrapper = mount(MessageInputArea, {
        props: {
          show: true,
          recordingVoice: false,
          recordingElapsedSec: 0,
          uploadingFile: false,
          sendingVoice: false,
          replyingTo: original,
        },
      });

      expect(wrapper.find('.reply-preview-bar').exists()).toBe(true);
      expect(wrapper.find('.reply-preview-text').text()).toBe('پیام اصلی');
      await wrapper.find('.reply-preview-cancel').trigger('click');
      expect(wrapper.emitted('cancel-reply')).toBeTruthy();
    });

    it('offers quick reactions and reply in the message context menu', async () => {
      const wrapper = mount(MessageContextMenu, {
        props: {
          show: true,
          x: 10,
          y: 10,
          message: baseMsg,
          myUserId: 1,
        },
      });

      const picker = wrapper.findAll('.reaction-picker-btn');
      expect(picker.length).toBeGreaterThan(0);
      await picker[0].trigger('click');
      expect(wrapper.emitted('react')?.[0]).toEqual([baseMsg, '👍']);

      await wrapper.find('.context-menu-item.reply').trigger('click');
      expect(wrapper.emitted('reply')?.[0]).toEqual([baseMsg]);
    });

    it('uses peerName in reply quote and emits quick reply action', async () => {
      const peerMsg: Message = {
        id: 1,
        sender_id: 2,
        receiver_id: 1,
        content: 'پیام مخاطب',
        status: 'read',
        created_at: '2026-02-23T10:00:00Z',
      };
      const myReply: Message = {
        id: 2,
        sender_id: 1,
        receiver_id: 2,
        content: 'پاسخ',
        status: 'read',
        created_at: '2026-02-23T10:01:00Z',
        reply_to_id: 1,
      };
      const wrapper = mount(MessageItem, {
        props: {
          message: myReply,
          index: 1,
          allMessages: [peerMsg, myReply],
          myUserId: 1,
          peerName: 'مریم',
        },
      });

      expect(wrapper.find('.reply-quote-label').text()).toBe('مریم');
      await wrapper.find('.message-reply-btn').trigger('click');
      expect(wrapper.emitted('reply')?.[0]).toEqual([myReply]);
    });

    it('clears search on Escape and emits open-new-chat from empty ChatListPanel state', async () => {
      const wrapper = mount(ChatListPanel, {
        props: {
          chatListOpen: true,
          avatarUrl: null,
          username: 'sadegh',
          displayName: 'صادق',
          statusText: 'آنلاین',
          loadingConversations: false,
          filteredConversations: [],
          currentConversationId: null,
          conversationMenu: { show: false, x: 0, y: 0, conversation: null },
          showNewChatModal: false,
          token: 't',
          searchQuery: 'ali',
        },
      });

      const searchInput = wrapper.find('.chat-search-input');
      await searchInput.trigger('keydown.esc');
      expect(wrapper.emitted('update:searchQuery')?.[0]).toEqual(['']);

      await wrapper.setProps({ searchQuery: '' });
      await wrapper.find('.empty-action-btn').trigger('click');
      expect(wrapper.emitted('open-new-chat')).toBeTruthy();
    });

    it('emits cursor coordinates on conversation right-click and supports long-press without opening chat', async () => {
      vi.useFakeTimers();
      const conv: Conversation = {
        id: 1,
        user_id: 42,
        username: 'sara',
        display_name: 'سارا',
        unread_count: 2,
      };
      const wrapper = mount(ConversationItem, {
        props: { conversation: conv, isActive: false },
      });

      try {
        await wrapper.trigger('contextmenu', { clientX: 120, clientY: 240 });
        expect(wrapper.emitted('open-menu')?.[0]).toEqual([{ x: 120, y: 240 }, conv]);

        await wrapper.trigger('touchstart', { touches: [{ clientX: 50, clientY: 60 }] });
        vi.advanceTimersByTime(470);
        expect(wrapper.emitted('open-menu')?.[1]).toEqual([{ x: 50, y: 60 }, conv]);

        await wrapper.trigger('touchend');
        await wrapper.trigger('click');
        expect(wrapper.emitted('select')).toBeFalsy();
      } finally {
        vi.useRealTimers();
        wrapper.unmount();
      }
    });

    it('hides actions for pending messages and copy for media in MessageContextMenu', async () => {
      const pendingMsg: Message = {
        id: null,
        client_message_id: 'c-1',
        sender_id: 1,
        receiver_id: 2,
        content: 'در حال ارسال',
        status: 'sending',
        created_at: '2026-02-23T10:00:00Z',
      };
      const pendingWrapper = mount(MessageContextMenu, {
        props: { show: true, x: 20, y: 20, message: pendingMsg, myUserId: 1 },
      });
      expect(pendingWrapper.find('.reaction-picker').exists()).toBe(false);
      expect(pendingWrapper.find('.context-menu-item.reply').exists()).toBe(false);
      expect(pendingWrapper.find('.context-menu-item.delete').exists()).toBe(false);
      expect(pendingWrapper.find('.context-menu-item.copy').exists()).toBe(true);

      const mediaMsg: Message = {
        id: 15,
        sender_id: 1,
        receiver_id: 2,
        content: '📎 photo.png',
        file_url: '/api/files/photo.png',
        status: 'sent',
        created_at: '2026-02-23T10:00:00Z',
      };
      const mediaWrapper = mount(MessageContextMenu, {
        props: { show: true, x: 20, y: 20, message: mediaMsg, myUserId: 1 },
      });
      expect(mediaWrapper.find('.context-menu-item.copy').exists()).toBe(false);
      expect(mediaWrapper.find('.context-menu-item.reply').exists()).toBe(true);
      expect(mediaWrapper.find('.context-menu-item.delete').exists()).toBe(true);
    });

    it('supports Escape close and disabled mark-read in ConversationContextMenu', async () => {
      const conv: Conversation = {
        id: 1,
        user_id: 10,
        username: 'ali',
        unread_count: 0,
      };
      const wrapper = mount(ConversationContextMenu, {
        props: { show: true, x: 10, y: 10, conversation: conv },
      });

      const items = wrapper.findAll('.context-menu-item');
      expect((items[0].element as HTMLButtonElement).disabled).toBe(true);

      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
      expect(wrapper.emitted('close')).toBeTruthy();
      wrapper.unmount();
    });

    it('computes single status indicator per consecutive status group in MessagesContainer', () => {
      const m1: Message = { id: 1, sender_id: 1, receiver_id: 2, content: 'a', status: 'read', created_at: '2026-02-23T10:00:00Z' };
      const m2: Message = { id: 2, sender_id: 1, receiver_id: 2, content: 'b', status: 'read', created_at: '2026-02-23T10:01:00Z' };
      const m3: Message = { id: 3, sender_id: 1, receiver_id: 2, content: 'c', status: 'sent', created_at: '2026-02-23T10:02:00Z' };
      const wrapper = mount(MessagesContainer, {
        props: {
          currentConversationId: 2,
          loadingMessages: false,
          loadingOlderMessages: false,
          hasMore: false,
          messages: [m1, m2, m3],
          myUserId: 1,
          pullToRefresh: { startY: 0, currentY: 0, pulling: false, refreshing: false, threshold: 70, ready: false },
        },
      });
      const items = wrapper.findAllComponents(MessageItem);
      expect(items[0].find('.message-status').exists()).toBe(false);
      expect(items[1].find('.message-status').exists()).toBe(true);
      expect(items[2].find('.message-status').exists()).toBe(true);
    });

    it('does not group call history bubbles with adjacent text messages', () => {
      const m1: Message = { id: 1, sender_id: 1, receiver_id: 2, content: 'زنگ میزنم', status: 'read', created_at: '2026-02-23T10:00:00Z' };
      const m2: Message = { id: 2, sender_id: 1, receiver_id: 2, content: 'تماس صوتی (01:20)', status: 'read', created_at: '2026-02-23T10:01:00Z' };
      const m3: Message = { id: 3, sender_id: 1, receiver_id: 2, content: 'تموم شد', status: 'read', created_at: '2026-02-23T10:02:00Z' };
      const wrapper = mount(MessagesContainer, {
        props: {
          currentConversationId: 2,
          loadingMessages: false,
          loadingOlderMessages: false,
          hasMore: false,
          messages: [m1, m2, m3],
          myUserId: 1,
          pullToRefresh: { startY: 0, currentY: 0, pulling: false, refreshing: false, threshold: 70, ready: false },
        },
      });
      const items = wrapper.findAllComponents(MessageItem);
      expect(items[0].classes()).not.toContain('group-next');
      expect(items[1].classes()).not.toContain('group-prev');
      expect(items[1].classes()).not.toContain('group-next');
      expect(items[2].classes()).not.toContain('group-prev');
      expect(items[1].find('.message-footer').exists()).toBe(true);
    });

    it('uses eager loading while uploading and resets imageFailed when file_url changes', async () => {
      const wrapper = mount(MessageMedia, {
        props: {
          message: {
            id: null,
            client_message_id: 'upload-img-1',
            sender_id: 1,
            receiver_id: 2,
            content: '📎 pic.png',
            file_name: 'pic.png',
            file_url: 'blob:local-pic',
            file_content_type: 'image/png',
            upload_progress: 30,
            status: 'sending',
            created_at: '2026-02-23T10:00:00Z',
          },
        },
      });

      const img = wrapper.find('img.message-image');
      expect(img.attributes('loading')).toBe('eager');
      await img.trigger('error');
      expect(wrapper.find('.image-fallback').exists()).toBe(true);

      await wrapper.setProps({
        message: {
          id: 25,
          sender_id: 1,
          receiver_id: 2,
          content: '📎 pic.png',
          file_name: 'pic.png',
          file_url: '/api/files/pic.png',
          file_content_type: 'image/png',
          status: 'sent',
          created_at: '2026-02-23T10:00:00Z',
        },
      });

      expect(wrapper.find('.image-fallback').exists()).toBe(false);
      expect(wrapper.find('img.message-image').attributes('loading')).toBe('lazy');
    });

    it('keeps ChatPanel scrolled to bottom when viewport shrinks while pinned to bottom', async () => {
      const origResizeObserver = globalThis.ResizeObserver;
      const callbacks: Array<() => void> = [];
      (globalThis as any).ResizeObserver = class {
        constructor(cb: () => void) {
          callbacks.push(cb);
        }
        observe() {}
        disconnect() {}
      };

      try {
        const wrapper = mount(ChatPanel, {
          props: {
            chatListOpen: false,
            conversation: { id: 1, user_id: 2, username: 'peer' },
            currentConversationId: 2,
            loadingMessages: false,
            loadingOlderMessages: false,
            hasMore: false,
            messages: [
              {
                id: null,
                client_message_id: 'upload-1',
                sender_id: 1,
                receiver_id: 2,
                content: '📎 photo.jpg',
                file_name: 'photo.jpg',
                file_url: 'blob:photo',
                file_content_type: 'image/jpeg',
                upload_progress: 25,
                status: 'sending',
                created_at: '2026-02-23T10:00:00Z',
              },
            ],
            myUserId: 1,
            messageContextMenu: { show: false, x: 0, y: 0, message: null },
            pullToRefresh: { startY: 0, currentY: 0, pulling: false, refreshing: false, threshold: 70, ready: false },
            recordingVoice: false,
            recordingElapsedSec: 0,
            uploadingFile: true,
            sendingVoice: false,
          },
        });

        const container = wrapper.find('.messages-container').element as HTMLElement;
        let scrollHeight = 1000;
        let clientHeight = 600;
        let scrollTop = 400;
        Object.defineProperty(container, 'scrollHeight', { get: () => scrollHeight, configurable: true });
        Object.defineProperty(container, 'clientHeight', { get: () => clientHeight, configurable: true });
        Object.defineProperty(container, 'scrollTop', {
          get: () => scrollTop,
          set: (v: number) => {
            scrollTop = Math.min(v, Math.max(0, scrollHeight - clientHeight));
          },
          configurable: true,
        });

        (wrapper.vm as any).scrollToBottom();
        expect(scrollTop).toBe(400);

        clientHeight = 300;
        callbacks.forEach((cb) => cb());
        expect(scrollTop).toBe(700);

        scrollTop = 100;
        await wrapper.find('.messages-container').trigger('scroll');
        clientHeight = 250;
        callbacks.forEach((cb) => cb());
        expect(scrollTop).toBe(100);

        wrapper.unmount();
      } finally {
        (globalThis as any).ResizeObserver = origResizeObserver;
      }
    });

    it('does not count prepended older messages as unread below the viewport', async () => {
      const baseMessages: Message[] = [
        { id: 10, sender_id: 2, receiver_id: 1, content: 'old 1', status: 'read', created_at: '2026-02-23T10:00:00Z' },
        { id: 11, sender_id: 1, receiver_id: 2, content: 'old 2', status: 'read', created_at: '2026-02-23T10:01:00Z' },
        { id: 12, sender_id: 2, receiver_id: 1, content: 'old 3', status: 'read', created_at: '2026-02-23T10:02:00Z' },
      ];
      const wrapper = mount(ChatPanel, {
        props: {
          chatListOpen: false,
          conversation: { id: 1, user_id: 2, username: 'peer' },
          currentConversationId: 2,
          loadingMessages: false,
          loadingOlderMessages: false,
          hasMore: true,
          messages: baseMessages,
          myUserId: 1,
          messageContextMenu: { show: false, x: 0, y: 0, message: null },
          pullToRefresh: { startY: 0, currentY: 0, pulling: false, refreshing: false, threshold: 70, ready: false },
          recordingVoice: false,
          recordingElapsedSec: 0,
          uploadingFile: false,
          sendingVoice: false,
        },
      });

      const container = wrapper.find('.messages-container').element as HTMLElement;
      const scrollHeight = 1000;
      const clientHeight = 600;
      let scrollTop = 400;
      Object.defineProperty(container, 'scrollHeight', { get: () => scrollHeight, configurable: true });
      Object.defineProperty(container, 'clientHeight', { get: () => clientHeight, configurable: true });
      Object.defineProperty(container, 'scrollTop', {
        get: () => scrollTop,
        set: (v: number) => { scrollTop = v; },
        configurable: true,
      });

      (wrapper.vm as any).scrollToBottom();
      scrollTop = 0;
      await wrapper.find('.messages-container').trigger('scroll');
      await wrapper.vm.$nextTick();
      expect(wrapper.find('.btn-scroll-bottom').exists()).toBe(true);
      expect(wrapper.find('.scroll-unread-badge').exists()).toBe(false);

      const older: Message[] = [
        { id: 8, sender_id: 1, receiver_id: 2, content: 'older 1', status: 'read', created_at: '2026-02-23T09:50:00Z' },
        { id: 9, sender_id: 2, receiver_id: 1, content: 'older 2', status: 'read', created_at: '2026-02-23T09:51:00Z' },
      ];
      await wrapper.setProps({ messages: [...older, ...baseMessages] });
      await wrapper.vm.$nextTick();
      expect(wrapper.find('.scroll-unread-badge').exists()).toBe(false);

      const appended: Message = {
        id: 13,
        sender_id: 2,
        receiver_id: 1,
        content: 'new live message',
        status: 'sent',
        created_at: '2026-02-23T10:03:00Z',
      };
      await wrapper.setProps({ messages: [...older, ...baseMessages, appended] });
      await wrapper.vm.$nextTick();
      expect(wrapper.find('.scroll-unread-badge').text()).toBe('1');

      wrapper.unmount();
    });
  });
});

<script setup lang="ts">
import { ref, watch } from 'vue';
import { useCall } from '../../composables/useCall';
import ActiveCallBar from './ActiveCallBar.vue';
import FloatingVideoTile from './FloatingVideoTile.vue';
import IncomingCallModal from './IncomingCallModal.vue';
import OutgoingCallModal from './OutgoingCallModal.vue';
import VideoCallOverlay from './VideoCallOverlay.vue';
import VoiceCallOverlay from './VoiceCallOverlay.vue';

defineProps<{
  chatListOpen: boolean;
  currentConversationId: number | null;
}>();

const emit = defineEmits<{
  (e: 'return-to-chat'): void;
}>();

const call = useCall();
const {
  activeCall,
  incomingCall,
  outgoingCall,
  localStream,
  remoteVideoStream,
  callDuration,
  callConnectionState,
  connectionQuality,
  isMuted,
  isCameraOff,
  remoteCameraOff,
  remoteMuted,
  facingMode,
  hasMultipleCameras,
  isSpeaking,
  micLevel,
  remoteSpeaking,
  remoteAudioLevel,
  audioPlaybackBlocked,
} = call;

const isVideoMinimized = ref(false);
const isAudioMinimized = ref(false);

watch(
  () => activeCall.value?.callId ?? activeCall.value?.user_id ?? null,
  () => {
    isVideoMinimized.value = false;
    isAudioMinimized.value = false;
  }
);
</script>

<template>
  <template v-if="activeCall">
    <transition name="call-screen">
      <VideoCallOverlay
        v-if="activeCall.callType === 'video' && !isVideoMinimized"
        key="video-overlay"
        :active-call="activeCall"
        :local-stream="localStream"
        :remote-video-stream="remoteVideoStream"
        :call-duration="callDuration"
        :connection-state="callConnectionState"
        :connection-quality="connectionQuality"
        :is-muted="isMuted"
        :is-camera-off="isCameraOff"
        :remote-camera-off="remoteCameraOff"
        :remote-muted="remoteMuted"
        :audio-playback-blocked="audioPlaybackBlocked"
        :facing-mode="facingMode"
        :has-multiple-cameras="hasMultipleCameras"
        @minimize="isVideoMinimized = true"
        @hangup="call.endCall({ isInitiator: true })"
        @toggle-mute="call.toggleMute"
        @toggle-camera="call.toggleCamera"
        @switch-camera="call.switchCamera"
        @retry-audio="call.retryAudioPlayback"
      />
      <VoiceCallOverlay
        v-else-if="activeCall.callType === 'audio' && !isAudioMinimized"
        key="voice-overlay"
        :active-call="activeCall"
        :call-duration="callDuration"
        :connection-state="callConnectionState"
        :connection-quality="connectionQuality"
        :is-muted="isMuted"
        :remote-muted="remoteMuted"
        :is-speaking="isSpeaking"
        :mic-level="micLevel"
        :remote-speaking="remoteSpeaking"
        :remote-audio-level="remoteAudioLevel"
        :audio-playback-blocked="audioPlaybackBlocked"
        @minimize="isAudioMinimized = true"
        @hangup="call.endCall({ isInitiator: true })"
        @toggle-mute="call.toggleMute"
        @retry-audio="call.retryAudioPlayback"
      />
    </transition>

    <FloatingVideoTile
      v-if="activeCall.callType === 'video' && isVideoMinimized"
      :active-call="activeCall"
      :remote-video-stream="remoteVideoStream"
      :call-duration="callDuration"
      :connection-state="callConnectionState"
      :is-muted="isMuted"
      :remote-camera-off="remoteCameraOff"
      @expand="isVideoMinimized = false"
      @toggle-mute="call.toggleMute"
      @hangup="call.endCall({ isInitiator: true })"
    />

    <transition name="call-bar">
      <ActiveCallBar
        v-if="
activeCall.callType === 'audio' && isAudioMinimized"
        :active-call="activeCall"
        :call-duration="callDuration"
        :connection-state="callConnectionState"
        :connection-quality="connectionQuality"
        :chat-list-open="chatListOpen"
        :current-conversation-id="currentConversationId"
        :is-muted="isMuted"
        :remote-muted="remoteMuted"
        :is-speaking="isSpeaking"
        :remote-speaking="remoteSpeaking"
        @return-to-chat="emit('return-to-chat')"
        @expand-voice="isAudioMinimized = false"
        @hangup="call.endCall({ isInitiator: true })"
        @toggle-mute="call.toggleMute"
      />
    </transition>
  </template>

  <transition name="call-modal">
    <IncomingCallModal
      v-if="incomingCall"
      :incoming-call="incomingCall"
      @accept="call.acceptCall()"
      @accept-audio="call.acceptCall({ audioOnly: true })"
      @reject="call.rejectCall"
    />
  </transition>

  <transition name="call-modal">
    <OutgoingCallModal
      v-if="outgoingCall"
      :outgoing-call="outgoingCall"
      :local-stream="localStream"
      :is-muted="isMuted"
      @toggle-mute="call.toggleMute"
      @cancel="call.endCall({ isInitiator: true })"
    />
  </transition>
</template>

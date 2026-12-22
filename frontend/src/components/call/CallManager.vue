<script setup lang="ts">
import { ref, watch } from 'vue';
import { useCall } from '../../composables/useCall';
import ActiveCallBar from './ActiveCallBar.vue';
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
  facingMode,
  hasMultipleCameras,
  isSpeaking,
  micLevel,
} = call;

const isVideoMinimized = ref(false);
const isAudioMinimized = ref(false);

watch(
  () => activeCall.value,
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
        :facing-mode="facingMode"
        :has-multiple-cameras="hasMultipleCameras"
        @minimize="isVideoMinimized = true"
        @hangup="call.endCall({ isInitiator: true })"
        @toggle-mute="call.toggleMute"
        @toggle-camera="call.toggleCamera"
        @switch-camera="call.switchCamera"
      />
      <VoiceCallOverlay
        v-else-if="activeCall.callType === 'audio' && !isAudioMinimized"
        key="voice-overlay"
        :active-call="activeCall"
        :call-duration="callDuration"
        :connection-state="callConnectionState"
        :connection-quality="connectionQuality"
        :is-muted="isMuted"
        :is-speaking="isSpeaking"
        :mic-level="micLevel"
        @minimize="isAudioMinimized = true"
        @hangup="call.endCall({ isInitiator: true })"
        @toggle-mute="call.toggleMute"
      />
    </transition>

    <transition name="call-bar">
      <ActiveCallBar
        v-if="
          (activeCall.callType === 'video' && isVideoMinimized) ||
          (activeCall.callType === 'audio' && isAudioMinimized)
        "
        :active-call="activeCall"
        :call-duration="callDuration"
        :connection-state="callConnectionState"
        :connection-quality="connectionQuality"
        :chat-list-open="chatListOpen"
        :current-conversation-id="currentConversationId"
        :is-muted="isMuted"
        :is-speaking="isSpeaking"
        @return-to-chat="emit('return-to-chat')"
        @expand-video="isVideoMinimized = false"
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
      @accept="call.acceptCall"
      @reject="call.rejectCall"
    />
  </transition>

  <transition name="call-modal">
    <OutgoingCallModal
      v-if="outgoingCall"
      :outgoing-call="outgoingCall"
      :local-stream="localStream"
      @cancel="call.endCall({ isInitiator: true })"
    />
  </transition>
</template>

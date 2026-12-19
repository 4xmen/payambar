import { createApp, watch } from 'vue';
import App from './App.vue';
import '../styles.css';
import { useCall } from './composables/useCall';
import { useMessages } from './composables/useMessages';

const app = createApp(App);
app.mount('#app');

if (typeof window !== 'undefined' && 'serviceWorker' in navigator) {
  let refreshing = false;
  let pendingReload = false;

  const { activeCall, incomingCall, outgoingCall } = useCall();
  const { recordingVoice, sendingVoice } = useMessages();

  const isBusyForReload = () =>
    Boolean(
      activeCall.value ||
        incomingCall.value ||
        outgoingCall.value ||
        recordingVoice.value ||
        sendingVoice.value
    );

  const triggerReload = () => {
    if (refreshing) return;
    refreshing = true;
    window.location.reload();
  };

  watch(
    [activeCall, incomingCall, outgoingCall, recordingVoice, sendingVoice],
    () => {
      if (pendingReload && !isBusyForReload()) {
        pendingReload = false;
        triggerReload();
      }
    }
  );

  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (isBusyForReload()) {
      pendingReload = true;
      return;
    }
    triggerReload();
  });

  const sendSkipWaiting = (registration: ServiceWorkerRegistration) => {
    if (registration.waiting) {
      registration.waiting.postMessage({ type: 'SKIP_WAITING' });
    }
  };

  const watchInstalling = (
    worker: ServiceWorker | null,
    registration: ServiceWorkerRegistration
  ) => {
    if (!worker) return;
    worker.addEventListener('statechange', () => {
      if (worker.state === 'installed' && registration.waiting) {
        sendSkipWaiting(registration);
      }
    });
  };

  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register('/sw.js', { updateViaCache: 'none' })
      .then((reg) => {
        console.log('SW registered:', reg.scope);
        sendSkipWaiting(reg);
        watchInstalling(reg.installing, reg);
        reg.addEventListener('updatefound', () => watchInstalling(reg.installing, reg));
      })
      .catch((err) => console.error('SW registration failed:', err));
  });
}

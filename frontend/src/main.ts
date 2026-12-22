import { createApp, watch } from 'vue';
import App from './App.vue';
import '../styles.css';
import { useCall } from './composables/useCall';
import { useMessages } from './composables/useMessages';
import { applyServiceWorkerUpdate, initPWAInstallListeners, setWaitingServiceWorker } from './composables/usePWA';

const app = createApp(App);
app.mount('#app');

if (typeof window !== 'undefined') {
  initPWAInstallListeners();
}

if (typeof window !== 'undefined' && 'serviceWorker' in navigator) {
  let refreshing = false;
  let pendingReload = false;
  let lastUpdateCheckAt = 0;

  const { activeCall, incomingCall, outgoingCall } = useCall();
  const { recordingVoice, sendingVoice, messageText, pendingAttachments } = useMessages();

  const isBusyForUpdate = () =>
    Boolean(
      activeCall.value ||
        incomingCall.value ||
        outgoingCall.value ||
        recordingVoice.value ||
        sendingVoice.value ||
        messageText.value.trim() ||
        pendingAttachments.value.length > 0
    );

  const triggerReload = () => {
    if (refreshing) return;
    refreshing = true;
    window.location.reload();
  };

  watch(
    [activeCall, incomingCall, outgoingCall, recordingVoice, sendingVoice, messageText, pendingAttachments],
    () => {
      if (pendingReload && !isBusyForUpdate()) {
        pendingReload = false;
        triggerReload();
      }
    }
  );

  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (isBusyForUpdate()) {
      pendingReload = true;
      return;
    }
    triggerReload();
  });

  const handleWaitingWorker = (registration: ServiceWorkerRegistration) => {
    if (!registration.waiting) return;
    setWaitingServiceWorker(registration.waiting);
    if (!isBusyForUpdate()) {
      applyServiceWorkerUpdate();
    }
  };

  const watchInstalling = (
    worker: ServiceWorker | null,
    registration: ServiceWorkerRegistration
  ) => {
    if (!worker) return;
    worker.addEventListener('statechange', () => {
      if (worker.state === 'installed' && registration.waiting) {
        handleWaitingWorker(registration);
      }
    });
  };

  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register('/sw.js', { updateViaCache: 'none' })
      .then((reg) => {
        lastUpdateCheckAt = Date.now();
        handleWaitingWorker(reg);
        watchInstalling(reg.installing, reg);
        reg.addEventListener('updatefound', () => watchInstalling(reg.installing, reg));

        document.addEventListener('visibilitychange', () => {
          if (document.visibilityState !== 'visible') return;
          if (Date.now() - lastUpdateCheckAt > 30 * 60 * 1000) {
            lastUpdateCheckAt = Date.now();
            reg.update().catch(() => {});
          }
        });
      })
      .catch((err) => console.error('SW registration failed:', err));
  });
}

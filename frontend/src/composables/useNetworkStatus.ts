import { getCurrentInstance, onBeforeUnmount, onMounted, ref } from 'vue';

export interface NetworkStatusOptions {
  probeUrl?: string;
  onOnline?: () => void;
  onOffline?: () => void;
  onVisible?: () => void;
  onNetworkChange?: () => void;
}

interface NetworkInformationLike extends EventTarget {
  addEventListener(type: string, listener: EventListenerOrEventListenerObject): void;
  removeEventListener(type: string, listener: EventListenerOrEventListenerObject): void;
}

function getNetworkConnection(): NetworkInformationLike | null {
  if (typeof navigator === 'undefined') return null;
  const nav = navigator as Navigator & {
    connection?: NetworkInformationLike;
    mozConnection?: NetworkInformationLike;
    webkitConnection?: NetworkInformationLike;
  };
  return nav.connection || nav.mozConnection || nav.webkitConnection || null;
}

export function useNetworkStatus(options?: NetworkStatusOptions) {
  const isOffline = ref<boolean>(typeof navigator !== 'undefined' ? !navigator.onLine : false);
  let probeTimer: ReturnType<typeof setTimeout> | null = null;
  let probeDelayMs = 3000;
  let probeInFlight = false;
  let disposed = false;

  function clearProbeTimer() {
    if (probeTimer) {
      clearTimeout(probeTimer);
      probeTimer = null;
    }
  }

  function scheduleProbe() {
    if (disposed || !options?.probeUrl || !isOffline.value) return;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    clearProbeTimer();
    const delay = probeDelayMs;
    probeDelayMs = Math.min(probeDelayMs * 2, 15000);
    probeTimer = setTimeout(() => {
      probeTimer = null;
      void checkConnectivity();
    }, delay);
  }

  function markOnline(triggerCallback = true) {
    const wasOffline = isOffline.value;
    isOffline.value = false;
    probeDelayMs = 3000;
    clearProbeTimer();
    if (wasOffline && triggerCallback) {
      options?.onOnline?.();
    }
  }

  function markOffline(triggerCallback = true) {
    const wasOnline = !isOffline.value;
    isOffline.value = true;
    probeDelayMs = 3000;
    if (wasOnline && triggerCallback) {
      options?.onOffline?.();
    }
    scheduleProbe();
  }

  async function checkConnectivity(): Promise<boolean> {
    if (disposed) return !isOffline.value;
    const probeUrl = options?.probeUrl;
    if (!probeUrl || typeof fetch === 'undefined') {
      const online = typeof navigator !== 'undefined' ? navigator.onLine : true;
      if (online) {
        markOnline(true);
      }
      return online;
    }
    if (probeInFlight) return !isOffline.value;
    probeInFlight = true;
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timeoutId = controller ? setTimeout(() => controller.abort(), 4000) : null;
    try {
      const res = await fetch(probeUrl, {
        method: 'GET',
        cache: 'no-store',
        signal: controller?.signal,
      });
      if (res.ok) {
        markOnline(true);
        return true;
      }
      scheduleProbe();
      return false;
    } catch {
      scheduleProbe();
      return false;
    } finally {
      if (timeoutId) clearTimeout(timeoutId);
      probeInFlight = false;
    }
  }

  function handleOnline() {
    isOffline.value = false;
    probeDelayMs = 3000;
    clearProbeTimer();
    options?.onOnline?.();
  }

  function handleOffline() {
    markOffline(true);
  }

  function handleConnectionChange() {
    if (typeof navigator !== 'undefined' && navigator.onLine) {
      isOffline.value = false;
      probeDelayMs = 3000;
      clearProbeTimer();
    }
    options?.onNetworkChange?.();
    if (isOffline.value && options?.probeUrl) {
      void checkConnectivity();
    }
  }

  function handleVisibilityChange() {
    if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
      if (typeof navigator !== 'undefined') {
        isOffline.value = !navigator.onLine;
      }
      if (isOffline.value && options?.probeUrl) {
        void checkConnectivity();
      } else {
        clearProbeTimer();
      }
      options?.onVisible?.();
    } else {
      clearProbeTimer();
    }
  }

  function handlePageShow() {
    if (typeof navigator !== 'undefined' && navigator.onLine) {
      markOnline(false);
    }
    options?.onVisible?.();
  }

  function setup() {
    if (typeof window !== 'undefined') {
      window.addEventListener('online', handleOnline);
      window.addEventListener('offline', handleOffline);
      window.addEventListener('pageshow', handlePageShow);
    }
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityChange);
    }
    getNetworkConnection()?.addEventListener('change', handleConnectionChange);
    if (isOffline.value && options?.probeUrl) {
      scheduleProbe();
    }
  }

  function cleanup() {
    disposed = true;
    clearProbeTimer();
    if (typeof window !== 'undefined') {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('pageshow', handlePageShow);
    }
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    }
    getNetworkConnection()?.removeEventListener('change', handleConnectionChange);
  }

  if (getCurrentInstance()) {
    onMounted(setup);
    onBeforeUnmount(cleanup);
  } else {
    setup();
  }

  return {
    isOffline,
    markOnline,
    markOffline,
    checkConnectivity,
    cleanup,
  };
}

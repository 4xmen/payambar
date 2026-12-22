import { computed, shallowRef } from 'vue';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

const deferredInstallPrompt = shallowRef<BeforeInstallPromptEvent | null>(null);
const isInstalled = shallowRef<boolean>(false);
const updateReady = shallowRef<boolean>(false);
let waitingWorker: ServiceWorker | null = null;
let initialized = false;

function detectStandalone(): boolean {
  if (typeof window === 'undefined') return false;
  const mq = window.matchMedia?.('(display-mode: standalone)')?.matches;
  const iosStandalone = Boolean((window.navigator as any)?.standalone);
  return Boolean(mq || iosStandalone);
}

function detectIOS(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /iphone|ipad|ipod/i.test(navigator.userAgent);
}

export function initPWAInstallListeners() {
  if (initialized || typeof window === 'undefined') return;
  initialized = true;
  isInstalled.value = detectStandalone();

  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    deferredInstallPrompt.value = event as BeforeInstallPromptEvent;
  });

  window.addEventListener('appinstalled', () => {
    deferredInstallPrompt.value = null;
    isInstalled.value = true;
  });
}

export function setWaitingServiceWorker(worker: ServiceWorker | null) {
  waitingWorker = worker;
  updateReady.value = Boolean(worker);
}

export function applyServiceWorkerUpdate(): boolean {
  if (!waitingWorker) return false;
  waitingWorker.postMessage({ type: 'SKIP_WAITING' });
  waitingWorker = null;
  updateReady.value = false;
  return true;
}

export function updateAppBadge(unreadTotal: number) {
  if (typeof navigator === 'undefined') return;
  const nav = navigator as Navigator & {
    setAppBadge?: (count?: number) => Promise<void>;
    clearAppBadge?: () => Promise<void>;
  };
  if (unreadTotal > 0 && typeof nav.setAppBadge === 'function') {
    nav.setAppBadge(unreadTotal).catch(() => {});
  } else if (unreadTotal <= 0 && typeof nav.clearAppBadge === 'function') {
    nav.clearAppBadge().catch(() => {});
  }
}

export function usePWA() {
  initPWAInstallListeners();

  const canInstall = computed(() => !isInstalled.value && Boolean(deferredInstallPrompt.value));
  const showIOSInstallHint = computed(() => !isInstalled.value && !deferredInstallPrompt.value && detectIOS());

  async function promptInstall(): Promise<boolean> {
    const promptEvent = deferredInstallPrompt.value;
    if (!promptEvent) return false;
    await promptEvent.prompt();
    const { outcome } = await promptEvent.userChoice;
    deferredInstallPrompt.value = null;
    if (outcome === 'accepted') {
      isInstalled.value = true;
      return true;
    }
    return false;
  }

  return {
    isInstalled,
    canInstall,
    showIOSInstallHint,
    updateReady,
    promptInstall,
    applyServiceWorkerUpdate,
  };
}

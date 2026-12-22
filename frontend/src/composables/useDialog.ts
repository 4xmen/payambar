import { shallowRef, watch, type Ref, type WatchSource } from 'vue';

let cachedDisplayTransitionSupport: boolean | undefined;

function canTransitionDisplay(): boolean {
  if (cachedDisplayTransitionSupport !== undefined) {
    return cachedDisplayTransitionSupport;
  }
  if (
    typeof window === 'undefined' ||
    !window.CSS ||
    typeof window.CSS.supports !== 'function' ||
    !window.CSS.supports('transition-behavior', 'allow-discrete') ||
    !document.body
  ) {
    return false;
  }
  const probe = document.createElement('div');
  probe.style.cssText = 'transition: display 1s allow-discrete !important; display: block;';
  document.body.appendChild(probe);
  getComputedStyle(probe).display;
  probe.style.display = 'none';
  cachedDisplayTransitionSupport = getComputedStyle(probe).display === 'block';
  probe.remove();
  return cachedDisplayTransitionSupport;
}

function canTransitionTopLayer(): boolean {
  if (typeof window === 'undefined' || !window.CSS || typeof window.CSS.supports !== 'function') {
    return false;
  }
  return (
    window.CSS.supports('overlay', 'auto') &&
    window.CSS.supports('transition-behavior', 'allow-discrete') &&
    canTransitionDisplay()
  );
}

function isPointerOutsideDialogContent(dialog: HTMLDialogElement, event: MouseEvent): boolean {
  if (event.target !== dialog) {
    return false;
  }
  const content = dialog.firstElementChild as HTMLElement | null;
  if (!content) {
    return true;
  }
  const rect = content.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) {
    return true;
  }
  return (
    event.clientX < rect.left ||
    event.clientX > rect.right ||
    event.clientY < rect.top ||
    event.clientY > rect.bottom
  );
}

export function useDialog(dialogRef: Ref<HTMLDialogElement | null>) {
  const isClosing = shallowRef(false);
  let closeTimer: ReturnType<typeof setTimeout> | null = null;
  let pressedOnBackdrop = false;

  function clearCloseTimer() {
    if (closeTimer) {
      clearTimeout(closeTimer);
      closeTimer = null;
    }
  }

  function finishClose() {
    clearCloseTimer();
    const el = dialogRef.value;
    if (el) {
      if (typeof el.close === 'function' && el.open) {
        el.close();
      }
      el.removeAttribute('open');
    }
    isClosing.value = false;
  }

  function openDialog() {
    clearCloseTimer();
    isClosing.value = false;
    pressedOnBackdrop = false;
    const el = dialogRef.value;
    if (!el) return;
    if (!el.open && !el.hasAttribute('open')) {
      if (typeof el.showModal === 'function') {
        el.showModal();
      } else {
        el.setAttribute('open', '');
      }
    }
  }

  function closeDialog() {
    const el = dialogRef.value;
    if (!el || (!el.open && !el.hasAttribute('open'))) {
      return;
    }
    if (canTransitionTopLayer()) {
      if (typeof el.close === 'function') {
        el.close();
      } else {
        el.removeAttribute('open');
      }
      return;
    }
    if (isClosing.value) return;
    isClosing.value = true;
    closeTimer = setTimeout(() => {
      finishClose();
    }, 210);
  }

  function onDialogPointerDown(event: PointerEvent) {
    const el = dialogRef.value;
    pressedOnBackdrop = Boolean(el && isPointerOutsideDialogContent(el, event));
  }

  function onDialogClick(event: MouseEvent, onDismiss: () => void) {
    const el = dialogRef.value;
    const shouldDismiss =
      Boolean(el) && pressedOnBackdrop && isPointerOutsideDialogContent(el!, event);
    pressedOnBackdrop = false;
    if (shouldDismiss) {
      onDismiss();
    }
  }

  return {
    isClosing,
    openDialog,
    closeDialog,
    onDialogPointerDown,
    onDialogClick,
  };
}

export function useLazyMount(isOpen: WatchSource<boolean>) {
  const shouldMount = shallowRef(false);
  watch(
    isOpen,
    (open) => {
      if (open) shouldMount.value = true;
    },
    { immediate: true }
  );
  return shouldMount;
}

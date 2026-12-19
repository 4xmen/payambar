import { ref, type Ref } from 'vue';

export function useDialog(
  dialogRef: Ref<HTMLDialogElement | null>,
  onFallbackClose?: () => void
) {
  const isClosing = ref(false);

  function openDialog() {
    isClosing.value = false;
    if (dialogRef.value && !dialogRef.value.open) {
      if (typeof dialogRef.value.showModal === 'function') {
        dialogRef.value.showModal();
      }
      dialogRef.value.setAttribute('open', '');
    }
  }

  function closeDialog() {
    if (dialogRef.value?.open || dialogRef.value?.hasAttribute('open')) {
      const supportsAllowDiscrete =
        typeof window !== 'undefined' &&
        window.CSS &&
        typeof window.CSS.supports === 'function' &&
        window.CSS.supports('transition-behavior', 'allow-discrete');

      if (supportsAllowDiscrete) {
        if (typeof dialogRef.value.close === 'function') {
          dialogRef.value.close();
        } else {
          dialogRef.value.removeAttribute('open');
        }
      } else {
        if (isClosing.value) return;
        isClosing.value = true;
        setTimeout(() => {
          if (dialogRef.value) {
            if (typeof dialogRef.value.close === 'function') {
              dialogRef.value.close();
            }
            dialogRef.value.removeAttribute('open');
          }
          isClosing.value = false;
        }, 200);
      }
    } else {
      onFallbackClose?.();
    }
  }

  return {
    isClosing,
    openDialog,
    closeDialog,
  };
}

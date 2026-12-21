<script setup lang="ts">
import { nextTick, useTemplateRef, watch } from 'vue';
import { useConfirm } from '../../composables/useConfirm';
import BaseDialog from './BaseDialog.vue';

const { state, handleConfirm, handleCancel } = useConfirm();
const confirmBtnRef = useTemplateRef<HTMLButtonElement>('confirmBtnEl');

watch(
  () => state.value.isOpen,
  (open) => {
    if (open) {
      nextTick(() => {
        confirmBtnRef.value?.focus();
      });
    }
  },
  { immediate: true }
);
</script>

<template>
  <BaseDialog
    id="confirm-modal"
    :is-open="state.isOpen"
    variant="center"
    dialog-class="confirm-modal-dialog"
    content-class="confirm-modal-card"
    :show-header="false"
    @close="handleCancel"
  >
    <div class="confirm-modal-header">
      <h3 id="confirm-modal-title" class="confirm-modal-title">
        {{ state.title }}
      </h3>
    </div>
    <div class="confirm-modal-body">
      <p class="confirm-modal-message">{{ state.message }}</p>
    </div>
    <div class="confirm-modal-actions">
      <button
        type="button"
        class="btn-cancel"
        @click="handleCancel"
      >
        {{ state.cancelText }}
      </button>
      <button
        ref="confirmBtnEl"
        type="button"
        :class="state.variant === 'danger' ? 'btn-danger-confirm' : 'btn-primary-confirm'"
        @click="handleConfirm"
      >
        {{ state.confirmText }}
      </button>
    </div>
  </BaseDialog>
</template>

<script setup lang="ts">
import { ref } from 'vue';
import BaseDialog from '../ui/BaseDialog.vue';

withDefaults(
  defineProps<{
    isOpen?: boolean;
  }>(),
  {
    isOpen: true,
  }
);

const emit = defineEmits<{
  (e: 'close'): void;
}>();

const dialogRef = ref<InstanceType<typeof BaseDialog> | null>(null);
</script>

<template>
  <BaseDialog
    id="rules-modal"
    ref="dialogRef"
    :is-open="isOpen"
    title="قوانین استفاده و رمزنگاری"
    variant="center"
    content-class="modal-card"
    @close="emit('close')"
  >
    <div class="modal-body">
      <ul class="rules-list">
        <li>پیام‌ها در صورت داشتن کلید، به‌صورت سرتاسری رمزنگاری می‌شوند.</li>
        <li>اگر مخاطب هنوز کلیدی ثبت نکرده باشد، پیام برای خوانا ماندن به‌صورت عادی ارسال می‌شود.</li>
        <li>کلید خصوصی تنها به‌صورت رمزنگاری‌شده روی سرور ذخیره می‌شود و بدون رمز عبور شما قابل گشودن نیست.</li>
        <li>مسئولیت محتوای پیام‌ها بر عهده فرستنده و گیرنده است و سامانه در این زمینه مسئولیتی ندارد.</li>
        <li>از ارسال محتوای غیرقانونی، آزاردهنده یا ناقض حقوق دیگران خودداری فرمایید.</li>
      </ul>
    </div>
    <template #footer>
      <button type="button" class="primary-btn" @click="dialogRef?.close()">متوجه شدم</button>
    </template>
  </BaseDialog>
</template>

<script setup lang="ts">
defineProps<{
  appVersion?: string;
}>();
</script>

<template>
  <div class="profile-section about-section">
    <div class="about-logo">
      <img src="/favicon.svg" alt="PayamBar" width="36" height="36" />
    </div>
    <div class="about-title">PayamBar</div>
    <div class="about-version">نسخه {{ appVersion || 'dev' }}</div>
    <p class="about-desc">نرم‌افزار گفتگو و تماس با رمزنگاری سرتاسری پیام‌های متنی.</p>
    <ul class="about-features-list">
      <li>رمزنگاری سرتاسری پیام‌های متنی میان دستگاه‌های ثبت‌شده</li>
      <li>تماس صوتی و تصویری مستقیم</li>
    </ul>
  </div>
</template>

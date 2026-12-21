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

<style scoped>
.about-section {
  align-items: center;
  text-align: center;
  padding: 1rem 0;
  gap: 0.65rem;
}

.about-logo {
  width: 60px;
  height: 60px;
  border-radius: var(--radius-md);
  display: grid;
  place-items: center;
  background: var(--surface-muted);
  border: 1px solid var(--border);
  box-shadow: var(--shadow-sm);
}

.about-title {
  font-size: 1.25rem;
  font-weight: 700;
  color: var(--ink);
}

.about-version {
  color: var(--muted);
  font-size: 0.8125rem;
  font-weight: 600;
  background: var(--surface-muted);
  border: 1px solid var(--border);
  padding: 0.15rem 0.7rem;
  border-radius: var(--radius-full);
}

.about-desc {
  color: var(--ink-secondary);
  font-size: 0.90625rem;
  line-height: 1.6;
  max-width: 36ch;
  margin: 0.25rem 0;
}

.about-features-list {
  width: 100%;
  list-style: none;
  margin: 0.5rem 0 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  text-align: right;
}

.about-features-list li {
  background: var(--surface-muted);
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  padding: 0.65rem 0.9rem;
  font-size: var(--font-sm);
  color: var(--ink-secondary);
}
</style>

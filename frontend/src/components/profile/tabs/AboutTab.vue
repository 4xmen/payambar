<script setup lang="ts">
import { usePWA } from '../../../composables/usePWA';
import { useToast } from '../../../composables/useToast';

defineProps<{
  appVersion?: string;
}>();

const { canInstall, isInstalled, showIOSInstallHint, updateReady, promptInstall, applyServiceWorkerUpdate } = usePWA();
const { showToast } = useToast();

async function onInstallClick() {
  const accepted = await promptInstall();
  if (accepted) {
    showToast('برنامه نصب شد', 'success');
  }
}
</script>

<template>
  <div class="profile-section about-section">
    <div class="about-logo">
      <img src="/favicon.svg" alt="PayamBar" width="36" height="36" />
    </div>
    <div class="about-title">PayamBar</div>
    <div class="about-version">نسخه {{ appVersion || 'dev' }}</div>
    <p class="about-desc">نرم‌افزار گفتگو و تماس با رمزنگاری سرتاسری پیام‌های متنی.</p>

    <div v-if="updateReady" class="about-pwa-card">
      <span>نسخه جدید آماده است</span>
      <button type="button" class="btn-primary about-pwa-btn" @click="applyServiceWorkerUpdate">
        به‌روزرسانی برنامه
      </button>
    </div>

    <div v-else-if="canInstall" class="about-pwa-card">
      <span>دسترسی سریع‌تر با نصب نسخه وب‌اپلیکیشن</span>
      <button type="button" class="btn-primary about-pwa-btn" @click="onInstallClick">
        نصب برنامه
      </button>
    </div>

    <div v-else-if="showIOSInstallHint" class="about-pwa-card">
      <span>برای نصب در آیفون: دکمه Share را بزنید و گزینه Add to Home Screen را انتخاب کنید.</span>
    </div>

    <div v-else-if="isInstalled" class="about-pwa-badge">
      برنامه به‌صورت نصب‌شده اجرا می‌شود
    </div>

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

.about-pwa-card {
  width: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 0.6rem;
  background: var(--surface-muted);
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  padding: 0.75rem 1rem;
  font-size: var(--font-sm);
  color: var(--ink-secondary);
}

.about-pwa-btn {
  padding: 0.45rem 1rem;
  font-size: var(--font-sm);
}

.about-pwa-badge {
  font-size: var(--font-xs);
  color: var(--online);
  background: var(--online-bg);
  border: 1px solid var(--border-subtle);
  padding: 0.25rem 0.75rem;
  border-radius: var(--radius-full);
  font-weight: 600;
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

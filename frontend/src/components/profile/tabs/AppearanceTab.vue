<script setup lang="ts">
import { useTheme, type ThemePreference } from '../../../composables/useTheme';

const { preference, setTheme } = useTheme();

const options: { id: ThemePreference; label: string; desc: string }[] = [
  {
    id: 'light',
    label: 'پوسته روشن',
    desc: 'پس‌زمینه روشن و کلاسیک',
  },
  {
    id: 'dark',
    label: 'پوسته تیره',
    desc: 'مناسب برای محیط‌های کم‌نور',
  },
  {
    id: 'auto',
    label: 'خودکار (هماهنگ با دستگاه)',
    desc: 'تغییر خودکار بر اساس تنظیمات دستگاه',
  },
];
</script>

<template>
  <div class="profile-section appearance-section">
    <div class="settings-section-head">
      <div class="appearance-title">انتخاب پوسته</div>
      <p class="settings-section-subtitle">نمای ظاهری برنامه را متناسب با محیط خود تنظیم کنید.</p>
    </div>

    <div class="theme-options-list" role="radiogroup" aria-label="انتخاب پوسته">
      <div
        v-for="opt in options"
        :key="opt.id"
        class="theme-option-card"
        :class="{ selected: preference === opt.id }"
        @click="setTheme(opt.id)"
        role="radio"
        :aria-checked="preference === opt.id"
        tabindex="0"
        @keydown.enter="setTheme(opt.id)"
        @keydown.space.prevent="setTheme(opt.id)"
      >
        <div class="theme-option-radio">
          <div class="radio-dot" v-if="preference === opt.id"></div>
        </div>

        <div class="theme-option-content">
          <div class="theme-option-label">{{ opt.label }}</div>
          <div class="theme-option-desc">{{ opt.desc }}</div>
        </div>

        <div class="theme-preview-swatch" :class="'swatch-' + opt.id" aria-hidden="true">
          <span class="swatch-bar"></span>
          <span class="swatch-bar short"></span>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.appearance-section {
  display: flex;
  flex-direction: column;
  gap: 0.875rem;
}

.settings-section-head {
  display: flex;
  flex-direction: column;
  gap: 0.2rem;
}

.appearance-title {
  font-size: var(--font-base);
  font-weight: 700;
  color: var(--ink);
}

.settings-section-subtitle {
  margin: 0;
  font-size: var(--font-xs);
  color: var(--muted);
  line-height: 1.5;
}

.theme-options-list {
  display: flex;
  flex-direction: column;
  gap: 0.65rem;
}

.theme-option-card {
  display: flex;
  align-items: center;
  gap: 0.875rem;
  padding: 0.85rem 1rem;
  border-radius: var(--radius-md);
  background: var(--surface);
  border: 1.5px solid var(--border);
  cursor: pointer;
  transition: border-color 0.15s ease, background 0.15s ease, box-shadow 0.15s ease;
  user-select: none;
}

.theme-option-card:hover {
  background: var(--surface-hover);
  border-color: var(--border-strong);
}

.theme-option-card.selected {
  border-color: var(--ink);
  background: var(--surface-muted);
  box-shadow: var(--shadow-xs);
}

.theme-option-card:focus-visible {
  outline: 2px solid var(--ink);
  outline-offset: 2px;
}

.theme-option-radio {
  width: 20px;
  height: 20px;
  min-width: 20px;
  border-radius: var(--radius-full);
  border: 2px solid var(--border-strong);
  display: flex;
  align-items: center;
  justify-content: center;
  transition: border-color 0.15s ease;
}

.theme-option-card.selected .theme-option-radio {
  border-color: var(--ink);
}

.radio-dot {
  width: 10px;
  height: 10px;
  border-radius: var(--radius-full);
  background: var(--ink);
}

.theme-option-content {
  flex: 1;
  min-width: 0;
}

.theme-option-label {
  font-weight: 600;
  font-size: var(--font-base);
  color: var(--ink);
}

.theme-option-desc {
  font-size: var(--font-xs);
  color: var(--muted);
  margin-top: 0.15rem;
}

.theme-preview-swatch {
  width: 44px;
  height: 30px;
  border-radius: var(--radius-xs);
  border: 1px solid var(--border-strong);
  padding: 5px;
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 4px;
  flex-shrink: 0;
}

.swatch-bar {
  height: 4px;
  width: 100%;
  border-radius: 2px;
}

.swatch-bar.short {
  width: 65%;
}

.swatch-light {
  background: #ffffff;
  border-color: #d6d3cb;
}

.swatch-light .swatch-bar {
  background: #27272a;
}

.swatch-dark {
  background: #181a20;
  border-color: #383d4c;
}

.swatch-dark .swatch-bar {
  background: #e4e4e7;
}

.swatch-auto {
  background: linear-gradient(135deg, #ffffff 50%, #181a20 50%);
}

.swatch-auto .swatch-bar {
  background: #71717a;
}
</style>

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

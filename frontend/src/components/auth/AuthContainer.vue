<script setup lang="ts">
import { defineAsyncComponent } from 'vue';
import { useAuth } from '../../composables/useAuth';
import { useLazyMount } from '../../composables/useDialog';
import LoginForm from './LoginForm.vue';
import RegisterForm from './RegisterForm.vue';

const RulesModal = defineAsyncComponent(() => import('./RulesModal.vue'));

defineProps<{
  appVersion?: string;
}>();

const emit = defineEmits<{
  (e: 'authenticated'): void;
}>();

const { authTab, showRulesModal } = useAuth();
const hasOpenedRulesModal = useLazyMount(showRulesModal);

function onAuthSuccess() {
  emit('authenticated');
}
</script>

<template>
  <div class="auth-container">
    <div class="auth-card">
      <div class="auth-brand">
        <div class="auth-logo">
          <img src="/favicon.svg" alt="PayamBar" width="30" height="30" />
        </div>
        <div class="auth-title">
          <h1>
            PayamBar
            <small v-if="appVersion" class="auth-version">{{ appVersion }}</small>
          </h1>
          <p class="auth-subtitle">پیام‌رسان خصوصی با رمزنگاری سرتاسری</p>
        </div>
      </div>
      <div class="auth-tabs" role="tablist" aria-label="ورود یا ثبت‌نام">
        <button
          type="button"
          class="tab-btn"
          role="tab"
          :aria-selected="authTab === 'login'"
          :class="{ active: authTab === 'login' }"
          @click="authTab = 'login'"
        >
          ورود
        </button>
        <button
          type="button"
          class="tab-btn"
          role="tab"
          :aria-selected="authTab === 'register'"
          :class="{ active: authTab === 'register' }"
          @click="authTab = 'register'"
        >
          ثبت‌نام
        </button>
      </div>

      <transition name="auth-mode" mode="out-in">
        <LoginForm v-if="authTab === 'login'" @success="onAuthSuccess" />
        <RegisterForm v-else @success="onAuthSuccess" />
      </transition>

      <div class="auth-footer">
        <button type="button" class="link-btn" @click="showRulesModal = true">
          مشاهده قوانین
        </button>
      </div>
    </div>

    <RulesModal v-if="hasOpenedRulesModal || showRulesModal" :is-open="showRulesModal" @close="showRulesModal = false" />
  </div>
</template>

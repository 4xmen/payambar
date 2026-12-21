<script setup lang="ts">
import { nextTick, ref, shallowRef, useTemplateRef, watch } from 'vue';
import type { SearchUser } from '../../types';
import { API_URL, authHeaders } from '../../services/api';
import BaseDialog from '../ui/BaseDialog.vue';
import UserSearchItem from './UserSearchItem.vue';

const props = defineProps<{
  isOpen: boolean;
  token: string | null;
}>();

const emit = defineEmits<{
  (e: 'close'): void;
  (e: 'select-user', user: SearchUser): void;
}>();

const dialogRef = ref<InstanceType<typeof BaseDialog> | null>(null);
const searchInputRef = useTemplateRef<HTMLInputElement>('searchInputEl');
const searchQuery = shallowRef<string>('');
const searchResults = ref<SearchUser[]>([]);
const searchLoading = shallowRef<boolean>(false);
const searchError = shallowRef<string>('');
let searchTimeout: ReturnType<typeof setTimeout> | null = null;

const DEBOUNCE_MS = 350;
const MIN_QUERY = 3;

watch(
  () => props.isOpen,
  (open) => {
    if (open) {
      searchQuery.value = '';
      searchResults.value = [];
      searchError.value = '';
      searchLoading.value = false;
      nextTick(() => {
        searchInputRef.value?.focus();
      });
    } else if (searchTimeout) {
      clearTimeout(searchTimeout);
      searchTimeout = null;
    }
  },
  { immediate: true }
);

function onInput() {
  const q = searchQuery.value.trim();
  searchError.value = '';
  if (searchTimeout) {
    clearTimeout(searchTimeout);
    searchTimeout = null;
  }
  if (!q || q.length < MIN_QUERY) {
    searchLoading.value = false;
    searchResults.value = [];
    return;
  }
  searchLoading.value = true;
  searchTimeout = setTimeout(() => {
    executeSearch(q);
  }, DEBOUNCE_MS);
}

async function executeSearch(query: string) {
  if (!props.token) return;
  try {
    const res = await fetch(`${API_URL}/users?q=${encodeURIComponent(query)}`, {
      headers: authHeaders(props.token),
    });
    if (!res.ok) throw new Error('Search failed');
    const users = await res.json();
    searchResults.value = Array.isArray(users) ? users : [];
  } catch (err) {
    console.error('Search error:', err);
    searchResults.value = [];
    searchError.value = 'خطا در جستجو';
  } finally {
    searchLoading.value = false;
    searchTimeout = null;
  }
}

function selectSearchedUser(user: SearchUser) {
  dialogRef.value?.close();
  emit('select-user', user);
}
</script>

<template>
  <BaseDialog
    id="new-chat-modal"
    ref="dialogRef"
    :is-open="isOpen"
    title="گفتگوی جدید"
    title-id="new-chat-title"
    @close="emit('close')"
  >
    <div class="search-user-container">
      <div class="search-input-wrapper">
        <svg class="search-icon" viewBox="0 0 24 24">
          <circle cx="11" cy="11" r="8"></circle>
          <line x1="21" y1="21" x2="16.65" y2="16.65"></line>
        </svg>
        <input
          type="search"
          ref="searchInputEl"
          class="search-user-input"
          v-model="searchQuery"
          @input="onInput"
          aria-label="جستجوی کاربر"
          placeholder="جستجوی نام کاربری..."
          autocomplete="off"
          spellcheck="false"
          autofocus
        />
      </div>
    </div>

    <ul class="users-list" role="list">
      <li v-if="searchQuery.trim().length < MIN_QUERY" class="search-hint">
        <span class="hint-icon" aria-hidden="true">🔍</span>
        <span>{{ searchQuery.trim() ? 'چند حرف دیگر وارد کنید' : 'حداقل ۳ حرف از نام کاربری را وارد کنید' }}</span>
      </li>
      <li v-else-if="searchLoading" class="searching" role="status">
        <span class="inline-spinner" aria-hidden="true"></span>
        <span>در حال جستجو...</span>
      </li>
      <li v-else-if="searchError" class="empty" role="alert">
        <span>{{ searchError }}</span>
        <button type="button" class="btn-secondary retry-btn" @click="executeSearch(searchQuery.trim())">تلاش مجدد</button>
      </li>
      <li v-else-if="searchResults.length === 0" class="empty">
        <span class="hint-icon" aria-hidden="true">🕵️</span>
        <span>کاربری با این نام یافت نشد</span>
      </li>
      <li
        v-else
        v-for="user in searchResults"
        :key="user.id"
        class="user-list-item"
      >
        <UserSearchItem
          :user="user"
          @select="selectSearchedUser"
        />
      </li>
    </ul>
  </BaseDialog>
</template>

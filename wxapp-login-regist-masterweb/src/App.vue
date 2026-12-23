<template>
  <div class="app-shell">
    <router-view />
    <div v-if="ui.toast.visible" class="toast">{{ ui.toast.message }}</div>
    <div v-if="ui.loading.visible" class="overlay">
      <div class="loading-card">
        <div class="spinner"></div>
        <div>{{ ui.loading.message }}</div>
      </div>
    </div>
    <div v-if="ui.modal.visible" class="overlay">
      <div class="modal-card">
        <h3>{{ modal.title }}</h3>
        <p>{{ modal.message }}</p>
        <button class="primary-btn" @click="ui.confirm">确定</button>
      </div>
    </div>
  </div>
</template>

<script setup>
import { useUiState, toast, loading, modal } from './composables/useUiState'
const ui = useUiState()
</script>
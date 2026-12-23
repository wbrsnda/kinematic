import { ref } from 'vue'

const toast = ref({ visible: false, message: '', type: 'info' })
const loading = ref({ visible: false, message: '加载中...' })
const modal = ref({ visible: false, title: '', message: '', onConfirm: null })
let timer = null

export function useUiState() {
  function showToast(message, type = 'info', duration = 1800) {
    toast.value = { visible: true, message, type }
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => {
      toast.value.visible = false
    }, duration)
  }

  function showLoading(message = '加载中...') {
    loading.value = { visible: true, message }
  }

  function hideLoading() {
    loading.value.visible = false
  }

  function alert(title, message, onConfirm) {
    console.log('[alert] called, title:', title, 'message:', message)
    modal.value = { visible: true, title, message, onConfirm: onConfirm || null }
    console.log('[alert] modal.value.visible after set:', modal.value.visible)
  }

  function confirm() {
    const handler = modal.value.onConfirm
    modal.value.visible = false
    modal.value.onConfirm = null
    if (typeof handler === 'function') handler()
  }

  function closeModal() {
    modal.value.visible = false
    modal.value.onConfirm = null
  }

  return { toast, loading, modal, showToast, showLoading, hideLoading, alert, confirm, closeModal }
}

export { toast, loading, modal }

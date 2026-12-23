<template>
  <div class="page face-page">
    <div class="title">您好，欢迎登录!</div>
    <div class="face-box card">
      <div class="icon-circle" :class="{ 'success': faceDetected }"><div class="icon-mouth"></div></div>
      <p class="helper">{{ instructionText }}</p>
      <input ref="fileInputRef" class="file-input" type="file" accept="image/*" capture="user" @change="onFileChange" />
    </div>
    <div class="actions">
      <button v-if="!faceDetected" class="primary-btn" :disabled="recognizing" @click="triggerCamera">
        {{ recognizing ? '识别中...' : '拍照上传' }}
      </button>
      <button v-if="faceDetected" class="primary-btn success-btn" :disabled="loggingIn" @click="doFaceLogin">
        {{ loggingIn ? '登录中...' : '登录' }}
      </button>
    </div>
    <div class="bottom-tip"><RouterLink class="text-link" to="/login">返回密码登录</RouterLink></div>
  </div>
</template>

<script setup>
import { ref } from 'vue'
import { useRouter, RouterLink } from 'vue-router'
import { extractFaceFeatures, faceLogin, mapServerUser } from '../api'
import { STORAGE_KEYS, setJson, setValue } from '../utils/storage'
import { fileToBase64 } from '../utils/format'
import { useUiState } from '../composables/useUiState'

const router = useRouter()
const ui = useUiState()
const fileInputRef = ref(null)
const selectedFile = ref(null)
const faceDetected = ref(false)
const faceFeature = ref([])
const recognizing = ref(false)
const loggingIn = ref(false)
const instructionText = ref('请将面部对准屏幕，按下按钮进行拍照')

function triggerCamera() {
  fileInputRef.value?.click()
}

async function onFileChange(event) {
  const file = event.target.files?.[0]
  if (!file) return
  
  selectedFile.value = file
  recognizing.value = true
  instructionText.value = '正在识别，请稍候...'
  
  try {
    const base64 = await fileToBase64(file)
    const embedding = await extractFaceFeatures(base64)
    faceFeature.value = embedding
    setJson(STORAGE_KEYS.faceFeature, embedding)
    faceDetected.value = true
    instructionText.value = '人脸识别成功，点击下方按钮完成登录'
  } catch (error) {
    instructionText.value = '识别失败，请重试'
    alert('识别失败：' + (error.message || '人脸识别失败'))
    selectedFile.value = null
    if (fileInputRef.value) fileInputRef.value.value = ''
  } finally {
    recognizing.value = false
  }
}

async function doFaceLogin() {
  if (!faceFeature.value.length) {
    alert('请先进行人脸识别')
    return
  }
  loggingIn.value = true
  try {
    const data = await faceLogin(faceFeature.value)
    if (!data?.token) throw new Error('登录成功，但未获取到登录凭证')
    setValue(STORAGE_KEYS.token, data.token)
    setJson(STORAGE_KEYS.userInfo, mapServerUser(data))
    alert('登录成功')
    router.replace('/main')
  } catch (error) {
    alert('登录失败：' + (error.message || '登录失败'))
  } finally {
    loggingIn.value = false
  }
}
</script>

<style scoped>
.face-page { display: flex; flex-direction: column; align-items: center; padding-top: 60px; }
.title { font-size: 30px; font-weight: 800; margin: 24px 0 50px; text-align: center; }
.face-box { width: 100%; padding: 26px 20px; text-align: center; }
.helper { color: #666; line-height: 1.6; }
.actions { width: 100%; display: grid; gap: 14px; margin-top: 24px; }
.bottom-tip { margin-top: 24px; }
.success-btn { background: #34c759; }
.icon-circle.success {
  box-shadow: 0 0 0 4px rgba(52, 199, 89, 0.25), 0 8px 24px rgba(52, 199, 89, 0.3);
}
.icon-circle.success .icon-mouth { background: #34c759; }
.file-input { display: none; }
</style>

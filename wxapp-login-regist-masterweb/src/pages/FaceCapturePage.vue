<template>
  <div class="page facecapture-page">
    <div class="navbar"><button class="navbar-back" @click="router.back()">←</button><div class="navbar-title">人脸识别</div><div class="navbar-placeholder"></div></div>
    <div class="face-area card">
      <div class="icon-circle" :class="{ 'success': faceDetected, 'warning': faceAlreadyRegistered }"><div class="icon-mouth"></div></div>
      <p class="helper">{{ instructionText }}</p>
      <div v-if="faceAlreadyRegistered" class="warning-tip">此人人脸已注册过账号，无法重复注册</div>
      <input ref="fileInputRef" class="file-input" type="file" accept="image/*" capture="user" @change="onFileChange" />
    </div>
    <div class="actions">
      <button v-if="!faceDetected" class="primary-btn" :disabled="loading" @click="triggerCamera">
        {{ loading ? '识别中...' : '拍照上传' }}
      </button>
      <button v-if="faceDetected && !faceAlreadyRegistered" class="primary-btn success-btn" @click="confirmUpload">
        录入人脸
      </button>
      <button v-if="faceAlreadyRegistered" class="primary-btn warning-btn" @click="reCapture">
        重新拍照
      </button>
    </div>
  </div>
</template>

<script setup>
import { computed, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { extractFaceFeatures, checkFaceRegistered, uploadFaceImage } from '../api'
import { fileToBase64 } from '../utils/format'
import { STORAGE_KEYS, getJson, setJson, remove } from '../utils/storage'

const route = useRoute()
const router = useRouter()
const fileInputRef = ref(null)
const selectedFile = ref(null)
const loading = ref(false)
const faceDetected = ref(false)
const faceAlreadyRegistered = ref(false)
const instructionText = ref('请将面部对准屏幕，按下按钮进行拍照')
const from = computed(() => route.query.from || '')

function triggerCamera() {
  fileInputRef.value?.click()
}

async function onFileChange(event) {
  const file = event.target.files?.[0]
  if (!file) return
  
  selectedFile.value = file
  loading.value = true
  instructionText.value = '正在识别，请稍候...'
  faceAlreadyRegistered.value = false
  
  try {
    const base64 = await fileToBase64(file)
    const embedding = await extractFaceFeatures(base64)
    
    if (from.value === 'regist') {
      try {
        const checkResult = await checkFaceRegistered(embedding)
        console.log('[checkFaceRegistered] result:', JSON.stringify(checkResult))
        if (checkResult?.exists === true) {
          faceAlreadyRegistered.value = true
          instructionText.value = '此人脸已注册过账号，请使用人脸登录或换一个身份'
          alert('此人人脸已注册过账号，无法重复注册')
          return
        }
      } catch (error) {
        faceDetected.value = false
        instructionText.value = '暂时无法确认人脸状态，请检查网络后重试'
        throw error
      }
    }

    const faceImagePath = await uploadFaceImage(file)

    remove('undefined')
    remove(STORAGE_KEYS.registFaceImage)
    setJson(STORAGE_KEYS.faceFeature, embedding)
    setJson(STORAGE_KEYS.registFaceImagePath, faceImagePath)
    
    faceDetected.value = true
    instructionText.value = '人脸识别成功，点击下方按钮完成录入'
    alert('识别成功')
  } catch (error) {
    instructionText.value = '识别失败，请重试'
    alert('识别失败：' + (error.message || '识别失败'))
    selectedFile.value = null
    if (fileInputRef.value) fileInputRef.value.value = ''
  } finally {
    loading.value = false
  }
}

function reCapture() {
  faceDetected.value = false
  faceAlreadyRegistered.value = false
  instructionText.value = '请将面部对准屏幕，按下按钮进行拍照'
  selectedFile.value = null
  if (fileInputRef.value) fileInputRef.value.value = ''
}

function confirmUpload() {
  const faceFeature = getJson(STORAGE_KEYS.faceFeature, [])
  if (!faceFeature.length) {
    alert('人脸特征丢失，请重新识别')
    return
  }
  if (from.value === 'regist') {
    setJson(STORAGE_KEYS.registFaceCaptured, true)
    setJson(STORAGE_KEYS.registFaceFeature, faceFeature)
    alert('人脸录入成功')
    setTimeout(() => router.replace('/regist'), 800)
  } else {
    const userInfo = getJson(STORAGE_KEYS.userInfo, {})
    userInfo.faceFeatures = '已录入'
    setJson(STORAGE_KEYS.userInfo, userInfo)
    alert('人脸录入成功')
    setTimeout(() => router.back(), 800)
  }
}
</script>

<style scoped>
.facecapture-page { display: flex; flex-direction: column; gap: 20px; }
.face-area { padding: 24px 20px; text-align: center; }
.helper { color: #666; line-height: 1.7; }
.actions { display: grid; gap: 14px; }
.success-btn { background: #34c759; }
.warning-btn { background: #ff9500; }
.warning-tip { color: #ff3b30; font-size: 14px; margin-top: 12px; padding: 8px 12px; background: #fff0f0; border-radius: 8px; }
.icon-circle.success {
  box-shadow: 0 0 0 4px rgba(52, 199, 89, 0.25), 0 8px 24px rgba(52, 199, 89, 0.3);
}
.icon-circle.warning {
  box-shadow: 0 0 0 4px rgba(255, 149, 0, 0.25), 0 8px 24px rgba(255, 149, 0, 0.3);
}
.icon-circle.success .icon-mouth { background: #34c759; }
.icon-circle.warning .icon-mouth { background: #ff9500; }
.file-input { display: none; }
</style>

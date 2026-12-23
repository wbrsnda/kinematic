<template>
  <div class="page face-page">
    <div v-if="!showPasswordForm">
      <div class="title">重置密码前，请您先进行人脸验证!</div>
      <div class="face-box card">
        <div class="icon-circle" :class="{ 'success': verified }"><div class="icon-mouth"></div></div>
        <p class="helper">{{ instructionText }}</p>
        <input ref="fileInputRef" class="file-input" type="file" accept="image/*" capture="user" @change="onFileChange" />
      </div>
      <div class="actions">
        <button v-if="!verified" class="primary-btn" :disabled="recognizing" @click="triggerCamera">
          {{ recognizing ? '验证中...' : '拍照上传' }}
        </button>
        <button v-if="verified" class="primary-btn success-btn" @click="confirmVerify">
          确认验证
        </button>
      </div>
      <div class="bottom-tip"><RouterLink class="text-link" to="/login">返回密码登录</RouterLink></div>
    </div>
    <div v-else>
      <div class="title">请设置新密码</div>
      <div class="actions">
        <div class="form-pill"><input v-model.trim="newPassword" type="password" placeholder="请输入新密码" /></div>
        <div class="form-pill"><input v-model.trim="confirmPassword" type="password" placeholder="请再次输入新密码" /></div>
        <button class="primary-btn" :disabled="submitting" @click="submitPassword">{{ submitting ? '修改中...' : '确认修改密码' }}</button>
      </div>
      <div class="bottom-tip"><RouterLink class="text-link" to="/login">返回密码登录</RouterLink></div>
    </div>
  </div>
</template>

<script setup>
import { ref } from 'vue'
import { useRouter, RouterLink } from 'vue-router'
import { extractFaceFeatures, faceLogin, updatePassword } from '../api'
import { fileToBase64 } from '../utils/format'
import { STORAGE_KEYS, setValue, remove } from '../utils/storage'
import { useUiState } from '../composables/useUiState'

const router = useRouter()
const ui = useUiState()
const fileInputRef = ref(null)
const selectedFile = ref(null)
const faceFeature = ref(null)
const showPasswordForm = ref(false)
const recognizing = ref(false)
const submitting = ref(false)
const newPassword = ref('')
const confirmPassword = ref('')
const verified = ref(false)
const instructionText = ref('请将面部对准屏幕，按下按钮进行拍照')

function triggerCamera() {
  fileInputRef.value?.click()
}

async function onFileChange(event) {
  const file = event.target.files?.[0]
  if (!file) return
  
  selectedFile.value = file
  recognizing.value = true
  instructionText.value = '正在验证，请稍候...'
  
  try {
    const embedding = await extractFaceFeatures(await fileToBase64(file))
    if (!Array.isArray(embedding) || embedding.length === 0) throw new Error('人脸特征无效，请重新识别')
    const loginRes = await faceLogin(embedding)
    const token = loginRes?.token || ''
    if (!token) throw new Error('人脸验证成功，但未获取到登录凭证')
    setValue(STORAGE_KEYS.token, token)
    faceFeature.value = embedding
    verified.value = true
    instructionText.value = '人脸验证成功，点击下方按钮继续'
    ui.showToast('人脸验证成功', 'success')
  } catch (error) {
    instructionText.value = '验证失败，请重试'
    verified.value = false
    faceFeature.value = null
    remove(STORAGE_KEYS.token)
    ui.alert('验证失败', error.message || '人脸识别失败')
    selectedFile.value = null
    if (fileInputRef.value) fileInputRef.value.value = ''
  } finally {
    recognizing.value = false
  }
}

function confirmVerify() {
  if (!faceFeature.value || faceFeature.value.length === 0) {
    ui.alert('错误', '人脸特征丢失，请重新验证')
    return
  }
  showPasswordForm.value = true
}

async function submitPassword() {
  if (!newPassword.value) return ui.alert('提示', '请输入新密码')
  if (newPassword.value.length < 6) return ui.alert('提示', '密码长度至少6位')
  if (newPassword.value !== confirmPassword.value) return ui.alert('提示', '两次输入的密码不一致')
  if (!Array.isArray(faceFeature.value) || faceFeature.value.length === 0) return ui.alert('错误', '人脸特征丢失，请重新验证')
  submitting.value = true
  try {
    await updatePassword(faceFeature.value, newPassword.value)
    ui.showToast('密码修改成功', 'success')
    router.replace('/login')
  } catch (error) {
    ui.alert('修改失败', error.message || '密码修改失败')
  } finally {
    submitting.value = false
  }
}
</script>

<style scoped>
.face-page { display: flex; flex-direction: column; align-items: center; padding-top: 60px; }
.title { font-size: 28px; font-weight: 800; margin: 24px 0 40px; text-align: center; }
.face-box { width: 100%; padding: 26px 20px; text-align: center; }
.helper { color: #666; line-height: 1.6; }
.actions { width: 100%; display: grid; gap: 14px; margin-top: 24px; }
.bottom-tip { margin-top: 24px; text-align: center; }
.success-btn { background: #34c759; }
.icon-circle.success {
  box-shadow: 0 0 0 4px rgba(52, 199, 89, 0.25), 0 8px 24px rgba(52, 199, 89, 0.3);
}
.icon-circle.success .icon-mouth { background: #34c759; }
.file-input { display: none; }
</style>

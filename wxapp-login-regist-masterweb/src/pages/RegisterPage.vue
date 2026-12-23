<template>
  <div class="page register-page">
    <div class="top-strip"></div>
    <div class="welcome-card card">
      <div>
        <button class="back-button" @click="router.push('/login')">←</button>
        <div class="title">您好，欢迎注册</div>
      </div>
      <label class="avatar-card">
        <img v-if="avatarPreview" :src="avatarPreview" class="avatar-image" />
        <div v-else class="avatar-preview">{{ avatarLabel }}</div>
        <div class="avatar-text">点击上传头像</div>
        <input class="hidden-input" type="file" accept="image/*" @change="onAvatarChange" />
      </label>
    </div>
    <form class="form-grid" @submit.prevent="submit">
      <div class="form-pill" :class="{ 'has-error': errors.studentId }">
        <input v-model.trim="form.studentId" placeholder="学号" @blur="validateField('studentId')" @input="onInputChange" />
        <div v-if="errors.studentId" class="field-error">{{ errors.studentId }}</div>
      </div>
      <div class="form-pill" :class="{ 'has-error': errors.username }">
        <input v-model.trim="form.username" placeholder="用户名" @blur="validateField('username')" @input="onInputChange" />
        <div v-if="errors.username" class="field-error">{{ errors.username }}</div>
      </div>
      <div class="form-pill" :class="{ 'has-error': errors.realname }">
        <input v-model.trim="form.realname" placeholder="真实姓名" @blur="validateField('realname')" @input="onInputChange" />
        <div v-if="errors.realname" class="field-error">{{ errors.realname }}</div>
      </div>
      <div class="form-pill" :class="{ 'has-error': errors.gender }">
        <select v-model="form.genderText" @change="validateField('gender'); onInputChange()"><option disabled value="">性别</option><option>男</option><option>女</option></select>
        <div v-if="errors.gender" class="field-error">{{ errors.gender }}</div>
      </div>
      <div class="form-pill" :class="{ 'had-error': errors.password }">
        <input v-model.trim="form.password" type="password" placeholder="密码" @blur="validateField('password')" @input="onInputChange" />
        <div v-if="errors.password" class="field-error">{{ errors.password }}</div>
      </div>
      <div class="form-pill" :class="{ 'has-error': errors.confirmPassword }">
        <input v-model.trim="form.confirmPassword" type="password" placeholder="请再次输入密码" @blur="validateField('confirmPassword')" @input="onInputChange" />
        <div v-if="errors.confirmPassword" class="field-error">{{ errors.confirmPassword }}</div>
      </div>
      <button class="secondary-btn" type="button" @click="goToFaceCapture">{{ faceCaptured ? '已录入人脸' : '录入人脸信息' }}</button>
      <button type="submit" class="primary-btn" :class="{ disabled: !isFormValid }">{{ buttonText }}</button>
    </form>
    <div class="bottom-tip">已有账号？<RouterLink class="text-link" to="/login">去登录</RouterLink></div>
  </div>
</template>

<script setup>
import { computed, onMounted, reactive, ref } from 'vue'
import { useRouter, RouterLink } from 'vue-router'
import { register, uploadFile } from '../api'
import { mapGenderToServer, fileToBase64, normalizeFaceFeatureToNumberArray } from '../utils/format'
import { STORAGE_KEYS, getJson, setJson, remove } from '../utils/storage'

const router = useRouter()
const submitting = ref(false)
const avatarFile = ref(null)
const avatarPreview = ref('')
const faceCaptured = ref(false)
const form = reactive({ studentId: '', username: '', realname: '', genderText: '', password: '', confirmPassword: '' })
const errors = reactive({ studentId: '', username: '', realname: '', gender: '', password: '', confirmPassword: '' })
const avatarLabel = computed(() => avatarFile.value?.name?.slice(0, 1) || '头')

const isFormValid = computed(() => {
  return form.studentId && form.username && form.realname && form.genderText && 
         form.password.length >= 6 && form.password.length <= 20 &&
         form.confirmPassword && form.password === form.confirmPassword &&
         form.confirmPassword.length > 0
})

const buttonText = computed(() => {
  if (submitting.value) return '注册中...'
  if (!faceCaptured.value) return '请先录入人脸'
  return '注册'
})

function saveFormData() {
  setJson(STORAGE_KEYS.registFormData, { ...form, avatarFileName: avatarFile.value?.name || '' })
}

function restoreFormData() {
  const saved = getJson(STORAGE_KEYS.registFormData, null)
  if (saved) {
    form.studentId = saved.studentId || ''
    form.username = saved.username || ''
    form.realname = saved.realname || ''
    form.genderText = saved.genderText || ''
    form.password = saved.password || ''
    form.confirmPassword = saved.confirmPassword || ''
  }
}

function validateField(field) {
  errors[field] = ''
  switch (field) {
    case 'studentId':
      if (!form.studentId) errors.studentId = '请输入学号'
      break
    case 'username':
      if (!form.username) errors.username = '请输入用户名'
      break
    case 'realname':
      if (!form.realname) errors.realname = '请输入真实姓名'
      break
    case 'gender':
      if (!form.genderText) errors.gender = '请选择性别'
      break
    case 'password':
      if (!form.password) errors.password = '请输入密码'
      else if (form.password.length < 6 || form.password.length > 20) errors.password = '密码长度为6-20位字符'
      if (form.confirmPassword && form.password !== form.confirmPassword) {
        errors.confirmPassword = '两次输入的密码不一致'
      } else if (form.confirmPassword) {
        errors.confirmPassword = ''
      }
      break
    case 'confirmPassword':
      if (!form.confirmPassword) errors.confirmPassword = '请再次输入密码'
      else if (form.password !== form.confirmPassword) errors.confirmPassword = '两次输入的密码不一致'
      break
  }
}

function validateAll() {
  validateField('studentId')
  validateField('username')
  validateField('realname')
  validateField('gender')
  validateField('password')
  validateField('confirmPassword')
  return !errors.studentId && !errors.username && !errors.realname && !errors.gender && !errors.password && !errors.confirmPassword
}

function normalizeAvatarPath(value) {
  const raw = String(value || '').trim()
  if (!raw) return ''
  if (raw.startsWith('/')) return raw
  if (/^https?:\/\//i.test(raw)) {
    try {
      const parsed = new URL(raw)
      return parsed.pathname || ''
    } catch {
      return raw
    }
  }
  return `/${raw}`
}

async function onAvatarChange(event) {
  const file = event.target.files?.[0]
  if (!file) return
  
  avatarFile.value = file
  try {
    const base64 = await fileToBase64(file)
    avatarPreview.value = `data:image/jpeg;base64,${base64}`
  } catch (error) {
    console.error('生成头像预览失败:', error)
  }
}

let saveTimer = null
function autoSaveForm() {
  if (saveTimer) clearTimeout(saveTimer)
  saveTimer = setTimeout(() => {
    saveFormData()
  }, 300)
}

function onInputChange() {
  autoSaveForm()
}

function checkFaceCaptured() {
  const captured = getJson(STORAGE_KEYS.registFaceCaptured, false)
  const feature = normalizeFaceFeatureToNumberArray(getJson(STORAGE_KEYS.registFaceFeature, null))
  const faceImagePath = getJson(STORAGE_KEYS.registFaceImagePath, '')
  faceCaptured.value = captured === true && feature.length > 0 && !!faceImagePath
}

async function submit() {
  if (!faceCaptured.value) {
     return alert('请先录入人脸后再注册')
  }
  if (!validateAll()) return
  submitting.value = true
  try {
    const faceFeature = normalizeFaceFeatureToNumberArray(getJson(STORAGE_KEYS.registFaceFeature, null))
    const faceImagePath = getJson(STORAGE_KEYS.registFaceImagePath, '')
    if (!faceImagePath) {
      return alert('人脸原图未上传，请重新录入人脸')
    }
    const payload = {
      studentId: form.studentId,
      username: form.username,
      realname: form.realname,
      password: form.password,
      gender: mapGenderToServer(form.genderText),
      faceFeature,
      faceImagePath,
    }
    if (avatarFile.value) {
      try {
        const uploaded = await uploadFile(avatarFile.value)
        const avatarPath = normalizeAvatarPath(uploaded.path || uploaded.url || uploaded.file || uploaded.avatar || '')
        if (avatarPath) payload.avatar = avatarPath
      } catch (error) {
        console.warn('头像上传失败，继续注册(不带头像):', error)
      }
    }
    await register(payload)
    remove(STORAGE_KEYS.registFaceCaptured)
    remove(STORAGE_KEYS.registFaceFeature)
    remove(STORAGE_KEYS.registFaceImage)
    remove(STORAGE_KEYS.registFaceImagePath)
    remove(STORAGE_KEYS.faceFeature)
    remove(STORAGE_KEYS.registFormData)
    alert('注册成功')
    router.replace('/login')
  } catch (error) {
    alert('注册失败：' + (error.message || '注册失败'))
  } finally {
    submitting.value = false
  }
}

onMounted(() => {
  remove(STORAGE_KEYS.registFormData)
  checkFaceCaptured()
})

function goToFaceCapture() {
  saveFormData()
  router.push('/facecapture?from=regist')
}
</script>

<style scoped>
.register-page { padding-top: 12px; }
.top-strip { height: 10px; border-radius: 999px; background: #bfe8ff; margin-bottom: 12px; }
.welcome-card { display: flex; justify-content: space-between; align-items: center; padding: 18px; background: #a9ece6; }
.back-button { width: 38px; height: 38px; border-radius: 50%; border: none; background: #fff; font-size: 22px; }
.title { margin-top: 16px; font-size: 28px; font-weight: 800; }
.avatar-card { width: 120px; height: 120px; border-radius: 24px; background: #c69bff; color: #fff; display: flex; flex-direction: column; align-items: center; justify-content: center; position: relative; overflow: hidden; }
.avatar-image { width: 52px; height: 52px; border-radius: 50%; background: rgba(255,255,255,.3); display: flex; align-items: center; justify-content: center; margin-bottom: 10px; object-fit: cover; }
.avatar-preview { width: 52px; height: 52px; border-radius: 50%; background: rgba(255,255,255,.3); display: flex; align-items: center; justify-content: center; margin-bottom: 10px; font-size: 22px; font-weight: 700; }
.avatar-text { font-size: 13px; }
.hidden-input { position: absolute; inset: 0; opacity: 0; }
.form-grid { display: grid; gap: 20px; margin-top: 28px; }
.bottom-tip { margin-top: 28px; text-align: center; color: #777; }
.form-pill {
  position: relative;
  height: auto;
  padding: 0;
  background: transparent;
  box-shadow: none;
  border-radius: 0;
}
.form-pill input,
.form-pill select {
  width: 100%;
  height: 48px;
  padding: 0 18px;
  border-radius: 24px;
  background: #fff;
  box-shadow: 0 4px 16px rgba(0,0,0,0.06);
  font-size: 15px;
  transition: all 0.2s;
}
.form-pill input:focus,
.form-pill select:focus {
  box-shadow: 0 4px 16px rgba(102, 51, 153, 0.15);
}
.form-pill.has-error input,
.form-pill.has-error select {
  box-shadow: 0 0 0 2px rgba(255, 59, 48, 0.2), 0 4px 16px rgba(0,0,0,0.06);
}
.form-pill .field-error {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 6px;
  padding: 0 18px;
  color: #ff3b30;
  font-size: 12px;
  animation: slideIn 0.2s ease;
}
.form-pill .field-error::before {
  content: '!';
  display: flex;
  align-items: center;
  justify-content: center;
  width: 14px;
  height: 14px;
  border-radius: 50%;
  background: #ff3b30;
  color: #fff;
  font-size: 10px;
  font-weight: bold;
}
@keyframes slideIn {
  from { opacity: 0; transform: translateY(-4px); }
  to { opacity: 1; transform: translateY(0); }
}
.primary-btn.disabled {
  background: #e0e0e0 !important;
  color: #999 !important;
  cursor: not-allowed;
}
</style>

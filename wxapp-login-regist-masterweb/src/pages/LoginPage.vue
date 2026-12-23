<template>
  <div class="page login-page">
    <div class="bg-circle circle-left"></div>
    <div class="bg-circle circle-right"></div>
    <div class="welcome-text">您好，欢迎登录!</div>
    <form class="login-form" @submit.prevent="submit">
      <div class="form-pill"><input v-model.trim="form.username" placeholder="用户名" /></div>
      <div class="form-pill"><input v-model.trim="form.password" type="password" placeholder="密码" /></div>
      <div class="link-row">
        <RouterLink class="text-link" to="/facelogin">人脸识别登录</RouterLink>
        <RouterLink class="text-link" to="/findpassword">忘记密码？</RouterLink>
      </div>
      <button class="primary-btn" :disabled="submitting">{{ submitting ? '登录中' : '登录' }}</button>
    </form>
    <div class="bottom-tip">还没有账号？<span class="text-link" @click="goToRegist">去注册</span></div>
  </div>
</template>

<script setup>
import { reactive, ref } from 'vue'
import { useRouter, RouterLink } from 'vue-router'
import { loginWithPassword, getUserInfoFromServer, mapServerUser } from '../api'
import { STORAGE_KEYS, setJson, setValue, remove } from '../utils/storage'
import { useUiState } from '../composables/useUiState'

const router = useRouter()
const ui = useUiState()
const submitting = ref(false)
const form = reactive({ username: '', password: '' })

function goToRegist() {
  remove(STORAGE_KEYS.registFaceCaptured)
  remove(STORAGE_KEYS.registFaceFeature)
  remove(STORAGE_KEYS.registFormData)
  router.push('/registguide')
}

async function submit() {
  if (!form.username) return ui.alert('提示', '请输入用户名')
  if (!form.password) return ui.alert('提示', '请输入密码')
  submitting.value = true
  try {
    const res = await loginWithPassword(form.username, form.password)
    if (!(res?.code === 200 && res?.data)) throw new Error(res?.message || '用户名或密码错误')
    setValue(STORAGE_KEYS.token, res.data.token || '')
    try {
      const serverUser = await getUserInfoFromServer()
      setJson(STORAGE_KEYS.userInfo, mapServerUser(serverUser))
    } catch {
      setJson(STORAGE_KEYS.userInfo, mapServerUser(res.data))
    }
    ui.showToast('登录成功', 'success')
    router.replace('/main')
  } catch (error) {
    console.log('[submit] error caught:', error.message)
    alert(error.message || '用户名或密码错误')
  } finally {
    submitting.value = false
  }
}
</script>

<style scoped>
.login-page { padding-top: 80px; }
.bg-circle { position: absolute; border-radius: 50%; opacity: 0.4; }
.circle-left { width: 110px; height: 110px; left: 30px; top: 70px; background: rgba(135,223,226,0.9); }
.circle-right { width: 110px; height: 110px; left: 110px; top: 70px; background: rgba(182,157,255,0.9); }
.welcome-text { position: relative; margin-top: 90px; margin-bottom: 40px; font-size: 32px; font-weight: 800; }
.login-form { position: relative; display: grid; gap: 18px; }
.link-row { display: flex; justify-content: space-between; font-size: 14px; }
.bottom-tip { margin-top: 36px; text-align: center; color: #777; }
</style>

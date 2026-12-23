<template>
  <div class="page info-page">
    <div class="navbar"><button class="navbar-back" @click="router.back()">←</button><div class="navbar-title">个人信息修改</div><div class="navbar-placeholder"></div></div>
    <div class="content-list">
      <label class="info-item card upload-item">
        <span>头像</span>
        <span class="avatar-wrap">
          <img v-if="avatarDisplayUrl" class="avatar-mini-img" :src="avatarDisplayUrl" alt="" />
          <span v-else class="avatar-mini">{{ avatarInitial }}</span>
        </span>
        <input class="hidden-input" type="file" accept="image/*" @change="onAvatarChange" />
      </label>
      <div class="info-item card">
        <span>学号</span>
        <span class="info-value">{{ user.studentId || '未设置' }}</span>
      </div>
      <button class="info-item card" @click="editText('username', '修改用户名', user.username)"><span>用户名</span><span>{{ user.username || '未设置' }} ></span></button>
      <button class="info-item card" @click="editText('realname', '修改真实姓名', user.realname)"><span>真实姓名</span><span>{{ user.realname || '未设置' }} ></span></button>
      <label class="info-item card"><span>性别</span><select v-model="user.gender" @change="saveGender"><option>男</option><option>女</option></select></label>
      <button class="info-item card" @click="router.push('/facecapture')"><span>人脸特征</span><span>{{ faceFeaturesLabel }} ></span></button>
    </div>
  </div>
</template>

<script setup>
import { computed, onMounted, reactive } from 'vue'
import { useRouter } from 'vue-router'
import { API_ORIGIN, getUserInfoFromServer2, mapServerUser, updateUserInfo, uploadFile } from '../api'
import { mapGenderToServer, toAbsoluteAvatar } from '../utils/format'
import { STORAGE_KEYS, getJson, setJson } from '../utils/storage'
import { useUiState } from '../composables/useUiState'

const router = useRouter()
const ui = useUiState()
const user = reactive(getJson(STORAGE_KEYS.userInfo, { username: '', realname: '', gender: '男', avatar: '', faceFeatures: '', studentId: '' }))
const avatarInitial = computed(() => (user.realname || user.username || '头').slice(0, 1))
const avatarDisplayUrl = computed(() => {
  const a = user.avatar || ''
  if (!a) return ''
  return toAbsoluteAvatar(API_ORIGIN, a)
})
const faceFeaturesLabel = computed(() => '已录入')

function syncUser(nextUser) {
  Object.assign(user, nextUser)
  setJson(STORAGE_KEYS.userInfo, nextUser)
}

async function refreshUser() {
  try {
    const local = getJson(STORAGE_KEYS.userInfo, {})
    const server = mapServerUser(await getUserInfoFromServer2())
    const merged = {
      ...local,
      ...server,
      faceFeatures: local.faceFeatures === '已录入' || server.faceFeatures === '已录入' ? '已录入' : server.faceFeatures || local.faceFeatures || '',
    }
    syncUser(merged)
  } catch {}
}

async function onAvatarChange(event) {
  const file = event.target.files?.[0]
  if (!file) return
  try {
    const uploaded = await uploadFile(file)
    const avatar = uploaded.avatar || uploaded.path || uploaded.url || uploaded.filePath || uploaded.file || ''
    const updated = await updateUserInfo({ avatar })
    syncUser(mapServerUser(updated))
    ui.showToast('头像已同步', 'success')
  } catch (error) {
    ui.alert('提示', error.message || '上传头像失败')
  }
}

async function editText(field, title, fallback) {
  const nextValue = window.prompt(title, fallback || '')
  if (!nextValue || !nextValue.trim()) return
  try {
    const updated = await updateUserInfo({ [field]: nextValue.trim() })
    syncUser(mapServerUser(updated))
    ui.showToast('信息已更新', 'success')
  } catch (error) {
    ui.alert('提示', error.message || '更新失败')
  }
}

async function saveGender() {
  try {
    const updated = await updateUserInfo({ gender: mapGenderToServer(user.gender) })
    syncUser(mapServerUser(updated))
    ui.showToast('性别已更新', 'success')
  } catch (error) {
    ui.alert('提示', error.message || '更新性别失败')
  }
}

onMounted(refreshUser)
</script>

<style scoped>
.content-list { display: grid; gap: 16px; }
.info-item { width: 100%; border: none; padding: 18px; display: flex; justify-content: space-between; align-items: center; font-size: 16px; }
.info-item.card { background: #fff; border-radius: 16px; box-shadow: 0 4px 16px rgba(0,0,0,0.06); }
.info-value { color: #666; }
.upload-item { position: relative; overflow: hidden; }
.hidden-input { position: absolute; inset: 0; opacity: 0; }
.avatar-wrap { display: inline-flex; align-items: center; justify-content: center; }
.avatar-mini { width: 40px; height: 40px; border-radius: 50%; background: #c69bff; color: #fff; display: inline-flex; align-items: center; justify-content: center; font-size: 15px; font-weight: 700; }
.avatar-mini-img { width: 40px; height: 40px; border-radius: 50%; object-fit: cover; display: block; background: #eee; }
select { background: transparent; }
</style>

<template>
  <div class="page main-page">
    <div class="topbar"><button class="logout-btn" @click="logout">退出</button></div>
    <div class="header card">
      <img class="avatar" :src="avatarUrl || '/images/logo.png'" />
      <div class="name">{{ displayName }}</div>
      <button class="secondary-btn" @click="router.push('/editinfo')">修改信息</button>
    </div>
    <div class="stats-row">
      <div class="card stat-card">
        <div class="stat-title">今日跳绳</div>
        <div>时长：{{ summary.todayDuration }}</div>
        <div>个数：{{ summary.todayCount }} 个</div>
      </div>
      <div class="card stat-card">
        <div class="stat-title">总跳绳</div>
        <div>时长：{{ summary.totalDuration }}</div>
        <div>个数：{{ summary.totalCount }} 个</div>
      </div>
    </div>
    <div class="card kcal-card">
      <div class="card-icon-wrap">
        <img class="icon-calorie" src="/images/Calorie.png" />
      </div>
      <div class="kcal-content">
        <div class="stat-title">累计消耗卡路里</div>
        <div class="kcal">{{ summary.totalCalories }} kcal</div>
      </div>
    </div>
    <div class="card history-card">
      <div class="history-header">
        <img class="history-icon" src="/images/history.png" />
        <div class="stat-title">历史运动记录</div>
      </div>
      <div v-if="latestRecord" class="history-item">{{ latestRecord.date }} · {{ latestRecord.count }} 个 · {{ latestRecord.calories }} kcal</div>
      <div v-else class="empty-text">暂无记录</div>
      <button class="primary-btn" @click="router.push('/history')">查看更多记录</button>
    </div>
    <div class="tabbar">
      <button class="tab-item active">
        <img class="tab-icon" src="/images/personal-center.png" />
        <div>个人中心</div>
      </button>
      <button class="tab-item" @click="router.push('/rank')">
        <img class="tab-icon" src="/images/Ranks.png" />
        <div>排行榜</div>
      </button>
    </div>
  </div>
</template>

<script setup>
import { computed, onMounted, reactive, ref } from 'vue'
import { useRouter } from 'vue-router'
import { clearAuthState, getRecords, getSummary } from '../api'
import { STORAGE_KEYS, getJson, setJson } from '../utils/storage'
import { formatDuration, toAbsoluteAvatar } from '../utils/format'
import { useUiState } from '../composables/useUiState'

const router = useRouter()
const ui = useUiState()
const userInfo = ref(getJson(STORAGE_KEYS.userInfo, {}))
const latestRecord = ref(null)
const summary = reactive({ todayCount: 0, todayDuration: '00:00:00', totalCount: 0, totalDuration: '00:00:00', totalCalories: '0.0' })
const displayName = computed(() => userInfo.value.realname || userInfo.value.username || '未登录用户')
const avatarUrl = computed(() => toAbsoluteAvatar('http://111.231.101.232:8080', userInfo.value.avatar || ''))

async function loadRecords() {
  try {
    const records = await getRecords('rope_skipping')
    setJson(STORAGE_KEYS.exerciseRecords, records)
    if (records.length > 0) {
      const latest = records[0]
      latestRecord.value = {
        date: latest.startTime?.split('T')[0] || latest.createdAt?.split('T')[0] || '',
        count: latest.count || latest.totalCount || 0,
        calories: latest.calories || latest.totalCalories || 0,
      }
    } else {
      latestRecord.value = null
    }
  } catch {
    const records = getJson(STORAGE_KEYS.exerciseRecords, [])
    latestRecord.value = records[0] || null
  }
}

async function loadSummaryData() {
  try {
    const data = await getSummary('rope_skipping')
    summary.todayCount = data.todayCount || 0
    summary.todayDuration = formatDuration(data.todayDuration || 0)
    summary.totalCount = data.totalCount || 0
    summary.totalDuration = formatDuration(data.totalDuration || 0)
    summary.totalCalories = typeof data.totalCalories === 'number' ? data.totalCalories.toFixed(1) : String(Number(data.totalCalories || 0).toFixed(1))
  } catch {}
}

function logout() {
  clearAuthState()
  ui.showToast('已退出登录', 'success')
  router.replace('/login')
}

onMounted(() => {
  if (!userInfo.value?.username) router.replace('/login')
  loadRecords()
  loadSummaryData()
})
</script>

<style scoped>
.main-page { padding-bottom: 110px; }
.topbar { display: flex; justify-content: flex-start; margin-bottom: 8px; }
.logout-btn { border: none; background: rgba(255,255,255,.6); border-radius: 999px; padding: 10px 16px; }
.header { text-align: center; padding: 24px 20px; }
.avatar { width: 88px; height: 88px; border-radius: 50%; margin: 0 auto 14px; object-fit: cover; }
.name { font-size: 28px; font-weight: 800; margin-bottom: 14px; }
.stats-row { display: flex; gap: 12px; margin-top: 18px; }
.stat-card { flex: 1; padding: 18px; line-height: 1.8; }
.stat-title { font-size: 20px; font-weight: 800; margin-bottom: 10px; }
.kcal-card, .history-card { margin-top: 16px; padding: 20px; }
.kcal-card { display: flex; align-items: center; }
.card-icon-wrap { width: 70px; height: 70px; border-radius: 14px; background: #f5ebff; display: flex; align-items: center; justify-content: center; margin-right: 14px; }
.icon-calorie { width: 40px; height: 40px; display: block; }
.kcal-content { flex: 1; }
.kcal { font-size: 28px; font-weight: 800; color: #3a2c5a; }
.history-header { display: flex; align-items: center; margin-bottom: 12px; }
.history-icon { width: 24px; height: 24px; margin-right: 10px; display: block; }
.history-item { padding: 14px 0 16px; color: #555; }
</style>

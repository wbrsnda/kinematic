<template>
  <div class="page history-page">
    <div class="navbar"><button class="navbar-back" @click="router.back()">←</button><div class="navbar-title">历史运动记录</div><div class="navbar-placeholder"></div></div>
    <div class="filter card">
      <span>运动类型</span>
      <select v-model="exerciseType"><option>跳绳</option></select>
    </div>
    <div class="record-list">
      <div v-for="item in records" :key="item.recordId || item.date + item.count" class="card record-item">
        <div class="record-icon">
          <img class="icon-sport" src="/images/sport.png" />
        </div>
        <div class="record-content">
          <div class="record-type">跳绳</div>
          <div class="record-detail">{{ item.date }} · {{ item.count }}个 · {{ item.calories }} kcal</div>
        </div>
      </div>
      <div v-if="records.length === 0" class="empty-text">暂无记录</div>
    </div>
  </div>
</template>

<script setup>
import { onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { getRecords } from '../api'
import { STORAGE_KEYS, getJson, setJson } from '../utils/storage'

const router = useRouter()
const exerciseType = ref('跳绳')
const records = ref([])

async function loadRecords() {
  try {
    const data = await getRecords('rope_skipping')
    records.value = data.map((r) => ({
      recordId: r.recordId || r._id || r.id || '',
      date: r.startTime?.split('T')[0] || r.createdAt?.split('T')[0] || '',
      count: r.count || r.totalCount || 0,
      calories: r.calories || r.totalCalories || 0,
    }))
    setJson(STORAGE_KEYS.exerciseRecords, records.value)
  } catch {
    records.value = getJson(STORAGE_KEYS.exerciseRecords, [])
  }
}

onMounted(loadRecords)
</script>

<style scoped>
.filter { display: flex; justify-content: space-between; align-items: center; padding: 16px; margin-bottom: 18px; }
.record-list { display: grid; gap: 14px; }
.record-item { padding: 16px; display: flex; gap: 14px; align-items: center; }
.record-icon { width: 50px; height: 50px; border-radius: 14px; background: #e0c9ff; display: flex; align-items: center; justify-content: center; margin-right: 12px; }
.icon-sport { width: 30px; height: 30px; display: block; }
.record-content { flex: 1; }
.record-type { font-weight: 700; margin-bottom: 6px; }
.record-detail { color: #666; font-size: 14px; }
</style>

<template>
  <div class="page rank-page">
    <div class="rank-header"></div>
    <button class="refresh-btn" @click="loadData">刷新</button>
    <div class="top3">
      <div v-for="item in topThree" :key="item.rank" class="card top-card">
        <img v-if="item.avatar" :src="item.avatar" class="top-avatar" />
        <div v-else class="top-avatar">{{ (item.username || '?').slice(0,1) }}</div>
        <div class="rank-no">{{ item.rank }}</div>
        <div class="username">{{ item.username }}</div>
        <div class="score">{{ item.score }} ⬆</div>
      </div>
    </div>
    <div class="card rank-list">
      <div v-for="item in rankList" :key="item.rank" class="rank-item">
        <div class="rank-index">{{ item.rank }}</div>
        <div class="rank-name">{{ item.username }}</div>
        <div class="rank-score">{{ item.score }} ⬆</div>
      </div>
    </div>
    <div class="self-item">
      <span class="rank-index">{{ userRank.rank || '--' }}</span>
      <img v-if="userRank.avatar" :src="userRank.avatar" class="self-avatar" />
      <span v-else class="self-avatar">{{ (userRank.username || '未').slice(0,1) }}</span>
      <span class="rank-name">{{ userRank.username || '未上榜' }}</span>
      <span class="rank-score">{{ userRank.score || 0 }} ⬆</span>
    </div>
    <div class="tabbar">
      <button class="tab-item" @click="router.push('/main')">
        <img class="tab-icon" src="/images/personal-center.png" />
        <div>个人中心</div>
      </button>
      <button class="tab-item active">
        <img class="tab-icon" src="/images/Ranks.png" />
        <div>排行榜</div>
      </button>
    </div>
  </div>
</template>

<script setup>
import { onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { getLeaderboard, getLeaderboardMe } from '../api'
import { toAbsoluteAvatar } from '../utils/format'
import { useUiState } from '../composables/useUiState'

const router = useRouter()
const ui = useUiState()
const topThree = ref([])
const rankList = ref([])
const userRank = ref({ rank: null, score: 0, username: '' })

async function loadData() {
  try {
    const [list, me] = await Promise.all([
      getLeaderboard('rope_skipping', 'total_count'),
      getLeaderboardMe('rope_skipping', 'total_count'),
    ])
    const mapped = list.map((item) => ({ 
      rank: item.rank || null, 
      username: item.username || item.name || '', 
      score: item.score || 0,
      avatar: item.avatar ? toAbsoluteAvatar('http://111.231.101.232:8080', item.avatar) : ''
    }))
    topThree.value = mapped.slice(0, 3)
    rankList.value = mapped.slice(3)
    userRank.value = { 
      rank: me.rank || me.ranks || null, 
      username: me.username || '', 
      score: me.score || 0,
      avatar: me.avatar ? toAbsoluteAvatar('http://111.231.101.232:8080', me.avatar) : ''
    }
  } catch (error) {
    ui.alert('提示', error.message || '获取排行榜失败')
  }
}

onMounted(loadData)
</script>

<style scoped>
.rank-page { background: #f7f7ff; }
.rank-header { position: absolute; left: 0; right: 0; top: 0; height: 220px; background: #c9a9ff; z-index: -1; }
.refresh-btn { margin-left: auto; display: block; border: none; border-radius: 999px; padding: 10px 14px; background: rgba(255,255,255,.75); }
.top3 { display: flex; gap: 10px; margin-top: 40px; }
.top-card { flex: 1; padding: 16px 10px; text-align: center; background: #e4d4ff; }
.top-avatar { width: 72px; height: 72px; border-radius: 50%; background: #fff; margin: 0 auto 8px; object-fit: cover; }
.rank-no { width: 32px; height: 32px; line-height: 32px; border-radius: 50%; background: #ffcc42; color: #fff; margin: 0 auto 8px; }
.username { font-weight: 700; }
.score { color: #755bb4; margin-top: 6px; }
.rank-list { margin-top: 16px; padding: 8px 14px; }
.rank-item { display: flex; align-items: center; gap: 10px; padding: 14px 0; border-bottom: 1px solid #f0ecff; }
.rank-item:last-child { border-bottom: none; }
.rank-index { width: 28px; color: #b39cff; font-weight: 700; }
.rank-name { flex: 1; }
.self-item { position: sticky; bottom: 74px; margin-top: 14px; background: #c9a9ff; color: #fff; padding: 14px 18px; border-radius: 18px; font-weight: 700; display: flex; align-items: center; }
.self-avatar { width: 44px; height: 44px; border-radius: 50%; margin-right: 12px; object-fit: cover; background: rgba(255,255,255,.2); display: flex; align-items: center; justify-content: center; font-size: 18px; font-weight: 700; }
</style>

<template>
  <div class="page guide-page">
    <div class="bg-circle circle-left"></div>
    <div class="bg-circle circle-right"></div>
    <div class="bg-circle circle-bottom"></div>
    <div class="welcome-text">您好，欢迎注册!</div>
    <div class="step-card">
      <div class="step-item">
        <div class="step-num">1</div>
        <div class="step-content">
          <div class="step-title">录入人脸</div>
          <div class="step-desc">请先进行人脸录入，用于身份验证</div>
        </div>
      </div>
      <div class="step-arrow">↓</div>
      <div class="step-item">
        <div class="step-num">2</div>
        <div class="step-content">
          <div class="step-title">填写信息</div>
          <div class="step-desc">完成注册信息填写即可</div>
        </div>
      </div>
    </div>
    <button class="primary-btn" @click="goToFaceCapture">开始录入人脸</button>
    <div class="bottom-tip">已有账号？<span class="text-link" @click="router.push('/login')">去登录</span></div>
  </div>
</template>

<script setup>
import { useRouter } from 'vue-router'
import { STORAGE_KEYS, setValue } from '../utils/storage'

const router = useRouter()

function goToFaceCapture() {
  setValue(STORAGE_KEYS.registFaceCaptured, 'pending')
  router.push('/facecapture?from=regist')
}
</script>

<style scoped>
.guide-page { 
  padding-top: 80px; 
  display: flex; 
  flex-direction: column;
  align-items: center;
}
.bg-circle { position: absolute; border-radius: 50%; opacity: 0.4; }
.circle-left { 
  width: 100px; height: 100px; 
  left: 20px; top: 60px; 
  background: rgba(198,155,255,0.9); 
}
.circle-right { 
  width: 80px; height: 80px; 
  right: 40px; top: 100px; 
  background: rgba(135,223,226,0.9); 
}
.circle-bottom { 
  width: 120px; height: 120px; 
  right: 60px; bottom: 180px; 
  background: rgba(255,183,128,0.6); 
}
.welcome-text { 
  position: relative; 
  margin-bottom: 50px; 
  font-size: 32px; 
  font-weight: 800; 
}
.step-card {
  position: relative;
  width: 100%;
  max-width: 320px;
  display: flex;
  flex-direction: column;
  gap: 0;
  margin-bottom: 40px;
}
.step-item {
  display: flex;
  align-items: center;
  gap: 16px;
  padding: 20px;
  background: #fff;
  border-radius: 16px;
  box-shadow: 0 8px 24px rgba(0,0,0,0.08);
}
.step-num {
  width: 40px;
  height: 40px;
  border-radius: 50%;
  background: #c69bff;
  color: #fff;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 18px;
  font-weight: bold;
  flex-shrink: 0;
}
.step-title {
  font-size: 16px;
  font-weight: 700;
  color: #333;
  margin-bottom: 4px;
}
.step-desc {
  font-size: 13px;
  color: #888;
}
.step-arrow {
  text-align: center;
  font-size: 20px;
  color: #c69bff;
  padding: 8px 0;
}
.bottom-tip { 
  margin-top: 36px; 
  text-align: center; 
  color: #777; 
}
</style>
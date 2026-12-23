import { createRouter, createWebHashHistory } from 'vue-router'
import LoginPage from '../pages/LoginPage.vue'
import FaceLoginPage from '../pages/FaceLoginPage.vue'
import MainPage from '../pages/MainPage.vue'
import RankPage from '../pages/RankPage.vue'
import RegisterPage from '../pages/RegisterPage.vue'
import FindPasswordPage from '../pages/FindPasswordPage.vue'
import EditInfoPage from '../pages/EditInfoPage.vue'
import HistoryPage from '../pages/HistoryPage.vue'
import FaceCapturePage from '../pages/FaceCapturePage.vue'
import RegistGuidePage from '../pages/RegistGuidePage.vue'

const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    { path: '/', redirect: '/login' },
    { path: '/login', component: LoginPage },
    { path: '/facelogin', component: FaceLoginPage },
    { path: '/main', component: MainPage },
    { path: '/rank', component: RankPage },
    { path: '/regist', component: RegisterPage },
    { path: '/registguide', component: RegistGuidePage },
    { path: '/findpassword', component: FindPasswordPage },
    { path: '/editinfo', component: EditInfoPage },
    { path: '/history', component: HistoryPage },
    { path: '/facecapture', component: FaceCapturePage },
  ],
})

export default router

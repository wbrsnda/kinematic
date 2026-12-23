import { STORAGE_KEYS, getValue, remove } from '../utils/storage'
import { mapGenderToText, toAbsoluteAvatar } from '../utils/format'

const RAW_API_BASE_URL = import.meta.env.VITE_API_BASE_URL || '/proxy-api'
const RAW_FACE_BASE_URL = import.meta.env.VITE_FACE_BASE_URL || '/proxy-face'
const API_ORIGIN = RAW_API_BASE_URL.startsWith('http') ? RAW_API_BASE_URL : 'http://111.231.101.232:8080'

function getToken() {
  return getValue(STORAGE_KEYS.token)
}

function authHeaders(extra = {}) {
  const token = getToken()
  return {
    ...extra,
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  }
}

function statusMessage(status) {
  if (status === 401) return '登录状态已失效，请重新登录'
  if (status === 403) return '没有权限执行此操作'
  return ''
}

function getErrorMessage(data, status, fallback) {
  const statusText = statusMessage(status)
  if (statusText) return statusText
  const backendMessage = data && typeof data === 'object'
    ? data.message || data.msg || data.error
    : ''
  if (typeof backendMessage === 'string' && backendMessage.trim()) return backendMessage.trim()
  return fallback
}

async function readResponseData(response) {
  const text = await response.text()
  if (!text.trim()) return null
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

async function fetchData(url, options = {}, fallback = '请求失败') {
  let response
  try {
    response = await fetch(url, options)
  } catch {
    throw new Error('网络连接失败，请检查网络或服务器状态')
  }
  const data = await readResponseData(response)
  if (!response.ok) {
    throw new Error(getErrorMessage(data, response.status, fallback))
  }
  return { response, data }
}

async function request(path, options = {}) {
  const { data } = await fetchData(`${RAW_API_BASE_URL}${path}`, options)
  return data
}

function hasFaceFeaturesOnServer(serverUser) {
  if (!serverUser) return false
  const f = serverUser.faceFeatures ?? serverUser.faceFeature
  if (f === true || f === '已录入') return true
  if (Array.isArray(f) && f.length > 0) return true
  if (typeof f === 'string' && f.trim() && f !== '未录入') return true
  return false
}

function mapServerUser(serverUser) {
  if (!serverUser) return {}
  return {
    userId: serverUser.userId || '',
    username: serverUser.username || '',
    realname: serverUser.realname || '',
    gender: mapGenderToText(serverUser.gender || ''),
    avatar: toAbsoluteAvatar(API_ORIGIN, serverUser.avatar || ''),
    isGuest: !!serverUser.isGuest,
    faceFeatures: hasFaceFeaturesOnServer(serverUser) ? '已录入' : '',
    studentId: serverUser.studentId || '',
  }
}

async function loginWithPassword(username, password) {
  return request('/auth/login/password', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  })
}

async function getUserInfoFromServer() {
  const res = await request('/users/info', {
    method: 'GET',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
  })
  if (res?.code === 200 && res?.data) return res.data
  throw new Error(getErrorMessage(res, 0, '获取用户信息失败'))
}

async function updateUserInfo(payload) {
  const res = await request('/users/update', {
    method: 'PUT',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(payload),
  })
  if (res?.code === 200 && res?.data) return res.data
  throw new Error(getErrorMessage(res, 0, '更新用户信息失败'))
}

async function uploadFile(file) {
  const formData = new FormData()
  formData.append('file', file)
  const { data } = await fetchData(`${RAW_API_BASE_URL}/common/file_upload`, {
    method: 'POST',
    headers: authHeaders(),
    body: formData,
  }, '上传文件失败')
  if (data?.code !== 200) {
    throw new Error(getErrorMessage(data, 0, '上传文件失败'))
  }
  return data.data || data
}

async function uploadFaceImage(file) {
  const formData = new FormData()
  formData.append('file', file)
  const { data } = await fetchData(`${RAW_API_BASE_URL}/auth/upload-face`, {
    method: 'POST',
    body: formData,
  }, '人脸原图上传失败')
  if (data?.code !== 200 || !data?.path) {
    throw new Error(getErrorMessage(data, 0, '人脸原图上传失败'))
  }
  return data.path
}

async function getLeaderboard(sportType, metricType) {
  const res = await request(`/api/leaderboard/${encodeURIComponent(sportType)}/${encodeURIComponent(metricType)}`, {
    method: 'GET',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
  })
  if (res?.code === 200 && Array.isArray(res?.data)) return res.data
  throw new Error(getErrorMessage(res, 0, '获取排行榜失败'))
}

async function getLeaderboardMe(sportType, metricType) {
  const res = await request(`/api/leaderboard/${encodeURIComponent(sportType)}/${encodeURIComponent(metricType)}/me`, {
    method: 'GET',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
  })
  if (res?.code === 200 && res?.data) return res.data
  throw new Error(getErrorMessage(res, 0, '获取个人排名失败'))
}

async function getRecords(sportType) {
  const res = await request(`/api/records/${encodeURIComponent(sportType)}`, {
    method: 'GET',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
  })
  if (res?.code === 200 && Array.isArray(res?.data)) return res.data
  throw new Error(getErrorMessage(res, 0, '获取记录失败'))
}

async function getSummary(sportType) {
  const res = await request(`/api/summary/${encodeURIComponent(sportType)}`, {
    method: 'GET',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
  })
  if (res?.code === 200 && res?.data) return res.data
  throw new Error(getErrorMessage(res, 0, '获取统计失败'))
}

async function extractFaceFeatures(base64Image) {
  const normalized = /^data:image\//.test(base64Image) ? base64Image : `data:image/jpeg;base64,${base64Image}`
  const { data } = await fetchData(`${RAW_FACE_BASE_URL}/extract`, {
    method: 'POST',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ image: normalized }),
  }, '人脸特征提取失败')
  const embedding = Array.isArray(data) ? data : data?.embedding || data?.data?.embedding || data?.data
  if (!Array.isArray(embedding) || embedding.length === 0) {
    throw new Error(getErrorMessage(data, 0, '人脸特征提取失败'))
  }
  return embedding
}

async function checkFaceRegistered(faceFeature) {
  const payload = {
    faceFeatures: {
      "0": { featureType: 'register', feature: faceFeature, needImage: false }
    }
  }
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const { data } = await fetchData(`${RAW_API_BASE_URL}/api/recognize/face`, {
        method: 'POST',
        headers: authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify(payload),
      }, '检测服务不可用')
      if (data?.code !== 200) {
        throw new Error(getErrorMessage(data, 0, '检测服务不可用'))
      }
      const firstResult = data.data?.['0']
      return firstResult?.registered === true
        ? { exists: true, data: firstResult }
        : { exists: false }
    } catch (error) {
      if (attempt === 0) await new Promise((resolve) => setTimeout(resolve, 350))
    }
  }
  throw new Error('暂时无法确认此人脸是否已注册，请检查网络后重试')
}

async function faceLogin(faceFeature) {
  const res = await request('/auth/login/face', {
    method: 'POST',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ faceFeature }),
  })
  if (res?.code === 200 && res?.data) return res.data
  throw new Error(getErrorMessage(res, 0, '人脸登录失败'))
}

async function updatePassword(faceFeature, newPassword) {
  if (!getToken()) {
    throw new Error('未登录或凭证缺失，请先完成人脸验证')
  }
  const res = await request('/users/update-password', {
    method: 'PUT',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ faceFeature, newPassword }),
  })
  if (res?.code === 200) return res.data
  throw new Error(getErrorMessage(res, 0, '密码修改失败'))
}

async function register(userData) {
  if (!userData?.studentId) {
    throw new Error('学号不能为空')
  }
  const payload = {
    studentId: userData.studentId,
    username: userData?.username || '',
    realname: userData?.realname || '',
    password: userData?.password || '',
  }
  if (userData?.gender) payload.gender = userData.gender
  if (Array.isArray(userData?.faceFeature) && userData.faceFeature.length > 0) payload.faceFeature = userData.faceFeature
  if (userData?.avatar) payload.avatar = userData.avatar
  if (userData?.phoneNumber) payload.phoneNumber = userData.phoneNumber
  if (userData?.faceImage) payload.faceImage = userData.faceImage
  if (userData?.faceImagePath) payload.faceImagePath = userData.faceImagePath

  const res = await request('/auth/register2', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
  if (res?.code === 200) return res.data
  throw new Error(getErrorMessage(res, 0, '注册失败'))
}

async function getUserInfoFromServer2() {
  const res = await request('/users/info2', {
    method: 'GET',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
  })
  if (res?.code === 200 && res?.data) return res.data
  throw new Error(getErrorMessage(res, 0, '获取用户信息失败'))
}

function clearAuthState() {
  remove(STORAGE_KEYS.token)
  remove(STORAGE_KEYS.userInfo)
  remove(STORAGE_KEYS.exerciseRecords)
}

export {
  API_ORIGIN,
  mapServerUser,
  loginWithPassword,
  getUserInfoFromServer,
  getUserInfoFromServer2,
  updateUserInfo,
  uploadFile,
  uploadFaceImage,
  getLeaderboard,
  getLeaderboardMe,
  getRecords,
  getSummary,
  extractFaceFeatures,
  checkFaceRegistered,
  faceLogin,
  updatePassword,
  register,
  clearAuthState,
}

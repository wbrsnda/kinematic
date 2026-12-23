const STORAGE_KEYS = {
  token: 'token',
  userInfo: 'userInfo',
  faceFeature: 'faceFeature',
  registFaceCaptured: 'registFaceCaptured',
  registFaceFeature: 'registFaceFeature',
  registFaceImage: 'registFaceImage',
  registFaceImagePath: 'registFaceImagePath',
  exerciseRecords: 'exerciseRecords',
  registFormData: 'registFormData',
  registEnteredFresh: 'registEnteredFresh',
}

function getJson(key, fallback = null) {
  const raw = window.localStorage.getItem(key)
  if (!raw) return fallback
  try {
    return JSON.parse(raw)
  } catch {
    return fallback
  }
}

function setJson(key, value) {
  // Ignore legacy callers that attempted to persist the full face image.
  if (key == null || key === STORAGE_KEYS.registFaceImage) return false
  // Remove the key used by the old build when registFaceImage was undefined.
  window.localStorage.removeItem('undefined')
  window.localStorage.removeItem(STORAGE_KEYS.registFaceImage)
  try {
    window.localStorage.setItem(key, JSON.stringify(value))
    return true
  } catch (error) {
    if (error?.name === 'QuotaExceededError') {
      window.localStorage.removeItem(STORAGE_KEYS.registFaceImage)
    }
    throw error
  }
}

function getValue(key, fallback = '') {
  return window.localStorage.getItem(key) || fallback
}

function setValue(key, value) {
  window.localStorage.setItem(key, value)
}

function remove(key) {
  window.localStorage.removeItem(key)
}

export { STORAGE_KEYS, getJson, setJson, getValue, setValue, remove }

export function formatDuration(totalSeconds) {
  const seconds = Number(totalSeconds || 0)
  const hour = String(Math.floor(seconds / 3600)).padStart(2, '0')
  const minute = String(Math.floor((seconds % 3600) / 60)).padStart(2, '0')
  const second = String(seconds % 60).padStart(2, '0')
  return `${hour}:${minute}:${second}`
}

export function mapGenderToText(gender) {
  const raw = String(gender || '').toLowerCase()
  if (raw === 'male') return '男'
  if (raw === 'female') return '女'
  return gender || ''
}

export function mapGenderToServer(genderText) {
  if (genderText === '男') return 'male'
  if (genderText === '女') return 'female'
  return ''
}

export function toAbsoluteAvatar(baseUrl, avatar) {
  if (!avatar) return ''
  if (/^https?:\/\//.test(avatar)) return avatar
  return `${baseUrl}${avatar.startsWith('/') ? avatar : `/${avatar}`}`
}

export function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const result = String(reader.result || '')
      const base64 = result.includes(',') ? result.split(',')[1] : result
      resolve(base64)
    }
    reader.onerror = reject
    reader.readAsDataURL(file)
  })
}

/**
 * Normalize stored face embedding to a plain number[] for JSON POST.
 * Handles Array, TypedArray, and legacy { "0": n, "1": n } objects from bad serialization.
 */
export function normalizeFaceFeatureToNumberArray(raw) {
  if (raw == null) return []
  if (ArrayBuffer.isView(raw)) {
    return Array.from(raw).filter((n) => Number.isFinite(Number(n)))
  }
  if (Array.isArray(raw)) {
    const flat = raw.flat(Infinity)
    return flat.map((n) => Number(n)).filter((n) => Number.isFinite(n))
  }
  if (typeof raw === 'object') {
    const keys = Object.keys(raw)
      .filter((k) => /^\d+$/.test(k))
      .sort((a, b) => Number(a) - Number(b))
    if (keys.length > 0) {
      return keys.map((k) => Number(raw[k])).filter((n) => Number.isFinite(n))
    }
  }
  return []
}

let mpTasks = null;

// 配置参数
const CONFIG = {
  ROI: {
  // 默认值取自 Flutter 宿主(main.dart.js 的 zF.zY()), 画布 800x600:
  //   左半区 0.05~0.45, 右半区 0.55~0.95, 纵向 0.1~0.9
  // Flutter 推配置时会被 updateGameConfig 覆盖; 不推(本地直接开页面)时用这里的值,
  // 否则默认 0.00 会让 ROI 宽度为 0, 姿态检测整个不工作。
  LEFT: { left: 0.05, top: 0.1, right: 0.45, bottom: 0.9, color: '#FF0000' },
  RIGHT: { left: 0.55, top: 0.1, right: 0.95, bottom: 0.9, color: '#0000FF' }
 },
  MODEL: 'lite', // 统一使用Lite模型
  TRACKING: {
    MIN_DETECTION_CONFIDENCE: 0.7,
    MIN_TRACKING_CONFIDENCE: 0.6
  },
  GAME: {
  // 默认值同样取自 Flutter 宿主 zF.zY(), 单位毫秒。
  // Flutter 下发的值优先(updateGameConfig 用 ?? 合并), 这里只是保证
  // 本地直接打开页面时流程能正常走完: 举手注册 → 倒计时 → 跳绳 → 结算。
    PLAYER_ANIMATION_DURATION: 0,
    GAME_ANIMATION_DURATION: 5000,     // 注册完成后倒计时 5 秒
    PLAY_DURATION: 60000,              // 跳绳 60 秒
    BUFFER_DURATION: 3000,             // 结算缓冲 3 秒
    SETTLEMENT_COUNTDOWN: 8000,        // 结算页显示 8 秒
  },
  MIRROR_INPUT: true
};

const mapSideToRoiKey = (side) =>
  CONFIG.MIRROR_INPUT ? (side === 'left' ? 'RIGHT' : 'LEFT') : side.toUpperCase();

const API = {
  FACE_EXTRACT: '/face-api/extract',
  FACE_LOGIN:   'http://111.231.101.232:8080/auth/login/face',
  FACE_LOGIN_CLIENT: 'http://111.231.101.232:8080/auth/login/face/clientside',
  FACE_CLIENT_LOG: 'http://111.231.101.232:8080/api/face-log',
  ADD_RECORD:   'http://111.231.101.232:8080/api/add',
  MOCAP_UPLOAD: 'http://111.231.101.232:8080/api/mocap/upload',
  JWT_TOKEN:    null
};

// 状态管理
const state = {
  left: {
    pose: null, 
    baseline: 0,
    jumps: 0, 
    lastJumpAnkle: { x: null, y: null },
    isLocked: false,
    lockProgress: 0, 
    hasPerson: false, 
    isPrepared: false, 
    isRaising: false,
    lastHandRaisedAt: 0,
    matchHint: false,
    facePromptStarted: false,
    facePromptMessage: null,
    userId: null, 
    username:null, 
    jwtToken: null,
    jumpState: 'ON_GROUND',
    wasPresent: false,
    isGoingUp: false, 
    last: { y: 0, time: 0 }, 
    peak: { y: null, time: 0 }, 
    trough: { y: null, time: 0 },
    lastJumpTime: 0,
    visualPeakY: null,   
    visualTroughY: null,
  },
  right: { 
    pose: null, 
    baseline: 0, 
    jumps: 0, 
    lastJumpAnkle: { x: null, y: null },
    isLocked: false, 
    lockProgress: 0, 
    hasPerson: false, 
    isPrepared: false, 
    isRaising: false,
    lastHandRaisedAt: 0,
    matchHint: false,
    facePromptStarted: false,
    facePromptMessage: null,
    userId: null, 
    username:null , 
    jwtToken: null,
    jumpState: 'ON_GROUND',
    wasPresent: false,
    isGoingUp: false, 
    last: { y: 0, time: 0 }, 
    peak: { y: null, time: 0 }, 
    trough: { y: null, time: 0 },
    lastJumpTime: 0,
    visualPeakY: null,
    visualTroughY: null,
  },
  phase: 'registration',     // 当前游戏阶段：registration, playing, ended
  phaseStartTime: 0,         // 阶段开始时间戳
  gameStarting: false,       // 是否已启动倒计时
  countdownStart: null,      // 倒计时开始时间戳
  gameEnded: false,          // gameEnded 标志
  gameResult: false ,         // 结算结果阶段标志
  endedStartTime  : 0,       // 结算阶段开始时间戳
  settlementStartTimeISO: null   //记录结算上报的 startTime ISO，以保证两侧一致且仅上报一次
};

let video = null;
let canvas = null;
let poseLeft = null;
let ctx = null;
let frameCanvas = null;
let frameCtx = null;
let poseRight = null;
let faceDetector = null;
const DISPLAY_WIDTH = 800;
const DISPLAY_HEIGHT = 600;
let offLeft = null, offRight = null;
let offCtxL = null, offCtxR = null;
let lastTimestamp = 0;
let isRecognizing = { left: false, right: false };
// 每侧一个识别轮次号：结算重置后旧请求的结果必须丢弃
let faceEpoch = { left: 0, right: 0 };
// 网络异常时直接丢弃本次请求：单侧只允许一个在途请求，超时后不自动补发
const FACE_REQUEST_TIMEOUT_MS = { extract: 5000, login: 3000 };
const FACE_MATCH_THRESHOLD = 0.4;
const FACE_CLIENT_LOG_STATUSES = new Set([
  'success', 'no_face', 'local_error', 'match_failed', 'network_error',
  'timeout_extract', 'timeout_login', 'server_error', 'bad_response',
  'no_registered', 'error', 'failed'
]);
const FACE_CLIENT_LOG_QUEUE_KEY = 'jump_face_client_log_queue_v1';
const FACE_CLIENT_LOG_MAX_QUEUE = 100;
const FACE_CLIENT_LOG_BATCH_SIZE = 50;
const FACE_CLIENT_LOG_FLUSH_MS = 5000;
const FACE_CLIENT_LOG_MAX_FLUSH_MS = 60000;
const FACE_CLIENT_LOG_TIMEOUT_MS = 3000;
const FACE_MAX_AUTO_ATTEMPTS = 3;
let faceClientLogFlushing = false;
let faceClientLogTimer = null;
let faceClientLogBackoffMs = FACE_CLIENT_LOG_FLUSH_MS;
let faceClientLogSeq = 0;
let faceTask = { left: null, right: null };
let faceRequestSeq = 0;
let faceRetryBlocked = { left: false, right: false };
let faceAttemptCount = { left: 0, right: 0 };
let faceNextAttemptAt = { left: 0, right: 0 };
let faceRetryTimer = { left: null, right: null };
// 手放下后的宽限时间，用于过滤短暂抖动
const HAND_LOWER_GRACE_MS = 300;

function isWaitingToLock(side) {
  const st = state[side];
  return !st.isLocked && !faceRetryBlocked[side] && !!(st.isRaising || isRecognizing[side] || st.isPrepared);
}

const faceDebugLast = { left: '', right: '' };

function getFaceSimilarity(result) {
  const data = result && (result.data || result);
  const value = result?.similarity ?? data?.similarity;
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function readStoredFaceClientLogs() {
  try {
    const raw = window.localStorage.getItem(FACE_CLIENT_LOG_QUEUE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch (_) {
    return [];
  }
}

function writeStoredFaceClientLogs(queue) {
  try {
    if (queue.length > 0) {
      window.localStorage.setItem(FACE_CLIENT_LOG_QUEUE_KEY, JSON.stringify(queue));
    } else {
      window.localStorage.removeItem(FACE_CLIENT_LOG_QUEUE_KEY);
    }
  } catch (_) {}
}

function scheduleFaceClientLogFlush(delayMs = faceClientLogBackoffMs) {
  if (faceClientLogTimer) return;
  faceClientLogTimer = setTimeout(() => {
    faceClientLogTimer = null;
    flushFaceClientLogs();
  }, delayMs);
}

async function flushFaceClientLogs() {
  if (faceClientLogFlushing) return;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    if (readStoredFaceClientLogs().length > 0) scheduleFaceClientLogFlush();
    return;
  }
  const queue = readStoredFaceClientLogs();
  if (queue.length === 0) return;

  faceClientLogFlushing = true;
  const batch = queue.slice(0, FACE_CLIENT_LOG_BATCH_SIZE);
  const sentIds = new Set(batch.map(item => item && item._qid).filter(Boolean));
  const payloadEvents = batch.map(item => {
    if (!item || typeof item !== 'object') return item;
    const { _qid, ...rest } = item;
    return rest;
  });
  let saved = false;
  let timer = null;
  try {
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    if (controller) {
      timer = setTimeout(() => {
        try { controller.abort(); } catch (_) {}
      }, FACE_CLIENT_LOG_TIMEOUT_MS);
    }
    const resp = await fetch(API.FACE_CLIENT_LOG, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ events: payloadEvents }),
      signal: controller ? controller.signal : undefined
    });
    saved = !!resp && resp.ok;
  } catch (_) {
    saved = false;
  } finally {
    if (timer) clearTimeout(timer);
    faceClientLogFlushing = false;
    if (saved) {
      faceClientLogBackoffMs = FACE_CLIENT_LOG_FLUSH_MS;
      const current = readStoredFaceClientLogs();
      const remaining = sentIds.size > 0
        ? current.filter(item => !item || !sentIds.has(item._qid))
        : current.slice(batch.length);
      writeStoredFaceClientLogs(remaining);
    } else {
      faceClientLogBackoffMs = Math.min(faceClientLogBackoffMs * 2, FACE_CLIENT_LOG_MAX_FLUSH_MS);
    }
    if (readStoredFaceClientLogs().length > 0) {
      scheduleFaceClientLogFlush(saved ? FACE_CLIENT_LOG_FLUSH_MS : faceClientLogBackoffMs);
    }
  }
}

function recordFaceClientLog(detail) {
  if (!detail || !FACE_CLIENT_LOG_STATUSES.has(detail.status)) return;
  const event = {
    _qid: `${Date.now()}_${++faceClientLogSeq}`,
    clientTs: new Date().toISOString(),
    requestId: detail.requestId ?? null,
    side: detail.side || null,
    status: detail.status,
    stage: detail.stage || null,
    similarity: typeof detail.similarity === 'number' ? detail.similarity : null,
    threshold: typeof detail.threshold === 'number' ? detail.threshold : null,
    httpStatus: typeof detail.httpStatus === 'number' ? detail.httpStatus : null,
    code: detail.code ?? null,
    elapsedMs: typeof detail.elapsedMs === 'number' ? detail.elapsedMs : null,
    timeoutMs: typeof detail.timeoutMs === 'number' ? detail.timeoutMs : null,
    errorName: detail.errorName || null,
    errorMessage: detail.errorMessage || null,
    message: detail.message || null
  };
  try {
    const queue = readStoredFaceClientLogs();
    queue.push(event);
    while (queue.length > FACE_CLIENT_LOG_MAX_QUEUE) queue.shift();
    writeStoredFaceClientLogs(queue);
    flushFaceClientLogs();
  } catch (_) {}
}

if (typeof window !== 'undefined') {
  window.addEventListener('online', () => {
    faceClientLogBackoffMs = FACE_CLIENT_LOG_FLUSH_MS;
    flushFaceClientLogs();
  });
  if (readStoredFaceClientLogs().length > 0) {
    scheduleFaceClientLogFlush();
  }
}

function emitFaceDebug(side, status, image, similarity, source, extra = {}) {
  const imageKey = image ? `${image.length}:${image.slice(-24)}` : '';
  const extraKey = [
    extra.requestId ?? '',
    extra.stage ?? '',
    extra.httpStatus ?? '',
    extra.code ?? '',
    extra.message ?? '',
    extra.errorMessage ?? ''
  ].join('|');
  const key = `${status}|${similarity ?? ''}|${source ?? ''}|${imageKey}|${extraKey}`;
  if (faceDebugLast[side] === key) return;
  faceDebugLast[side] = key;
  const detail = {
    side,
    status,
    image: image || null,
    similarity: typeof similarity === 'number' && Number.isFinite(similarity) ? similarity : null,
    source: source || null,
    ...extra
  };
  window.dispatchEvent(new CustomEvent('face-debug', {
    detail
  }));
  recordFaceClientLog(detail);
}

function isFaceTaskCurrent(side, task) {
  return !!task &&
    faceTask[side] === task &&
    faceEpoch[side] === task.epoch &&
    isRecognizing[side];
}

function clearFaceTaskTimers(task) {
  if (!task) return;
  if (task.timeoutTimer) {
    clearTimeout(task.timeoutTimer);
    task.timeoutTimer = null;
  }
}

function clearFaceTask(side, task) {
  if (!task) return;
  clearFaceTaskTimers(task);
  task.controller = null;
  if (faceTask[side] === task) {
    faceTask[side] = null;
    isRecognizing[side] = false;
  }
}

function abortFaceTask(side, reason) {
  const task = faceTask[side];
  if (!task) {
    isRecognizing[side] = false;
    return;
  }
  task.abortReason = reason;
  clearFaceTaskTimers(task);
  try {
    if (task.controller) task.controller.abort();
  } catch (_) {}
  task.controller = null;
  faceTask[side] = null;
  isRecognizing[side] = false;
}

function clearFaceRetryTimer(side) {
  if (faceRetryTimer[side]) {
    clearTimeout(faceRetryTimer[side]);
    faceRetryTimer[side] = null;
  }
}

function scheduleFaceRetry(side, epoch, forceRoi, delayMs) {
  clearFaceRetryTimer(side);
  faceNextAttemptAt[side] = Date.now() + delayMs;
  faceRetryTimer[side] = setTimeout(() => {
    faceRetryTimer[side] = null;
    const next = state[side];
    if (
      faceEpoch[side] === epoch &&
      next.isRaising &&
      !next.isLocked &&
      !isRecognizing[side] &&
      !faceRetryBlocked[side] &&
      Date.now() >= faceNextAttemptAt[side]
    ) {
      triggerFaceRecognition(side, forceRoi);
    }
  }, delayMs);
}

async function requestJsonWithTimeout(url, options, timeoutMs, task) {
  const controller = new AbortController();
  task.controller = controller;
  task.timeoutMs = timeoutMs;
  task.timeoutTimer = setTimeout(() => {
    if (task.abortReason) return;
    task.abortReason = 'timeout';
    try { controller.abort(); } catch (_) {}
  }, timeoutMs);

  try {
    const resp = await fetch(url, { ...options, signal: controller.signal });
    const text = await resp.text();
    let json = null;
    let parseError = null;
    try {
      json = text ? JSON.parse(text) : {};
    } catch (e) {
      parseError = e;
    }
    return { resp, json, parseError, text };
  } finally {
    clearFaceTaskTimers(task);
    if (task.controller === controller) task.controller = null;
  }
}

function emitFaceTaskDebug(side, task, status, image, similarity, source, extra = {}) {
  emitFaceDebug(side, status, image, similarity, source, {
    requestId: task ? task.id : null,
    stage: task ? task.stage : null,
    elapsedMs: task ? Math.max(0, Date.now() - task.startedAt) : null,
    timeoutMs: task ? task.timeoutMs : null,
    ...extra
  });
}

function defaultBlockedPromptMessage(status) {
  if (status === 'timeout_extract' || status === 'timeout_login') return '识别超时，请放下手重新举手';
  if (status === 'network_error') return '网络异常，请放下手重新举手';
  if (status === 'no_registered') return '暂无已注册人脸，请联系管理员';
  if (status === 'no_face' || status === 'local_error') return '未识别到人脸，请调整位置后重新举手';
  if (status === 'match_failed' || status === 'failed') return '未匹配到账号，请放下手重新举手';
  if (status === 'server_error' || status === 'bad_response') return '识别服务异常，请放下手重新举手';
  return '人脸识别失败，请放下手重新举手';
}

function finishFaceTask(side, task, status, image, similarity, source, extra = {}, options = {}) {
  if (!isFaceTaskCurrent(side, task)) return false;
  const elapsedMs = Math.max(0, Date.now() - task.startedAt);
  const reachedRetryLimit = !options.blockRetry && !!options.retryDelayMs &&
    faceAttemptCount[side] >= FACE_MAX_AUTO_ATTEMPTS;
  const shouldBlockRetry = !!options.blockRetry || reachedRetryLimit;
  const debugExtra = {
    requestId: task.id,
    stage: task.stage,
    elapsedMs,
    timeoutMs: task.timeoutMs,
    retryBlocked: shouldBlockRetry,
    ...extra
  };
  if (shouldBlockRetry) {
    faceRetryBlocked[side] = true;
    state[side].facePromptMessage = options.promptMessage || defaultBlockedPromptMessage(status);
  }
  clearFaceTask(side, task);
  emitFaceDebug(side, status, image, similarity, source, debugExtra);
  if (!shouldBlockRetry && options.retryDelayMs) {
    scheduleFaceRetry(side, task.epoch, !!options.forceRoi, options.retryDelayMs);
  }
  return true;
}

function clearUnlockedPreparation(side) {
  const st = state[side];
  const hadPreparation =
    st.isRaising || st.isPrepared || isRecognizing[side] ||
    st.prepareStartTime || st.userId || st.jwtToken;
  clearFaceRetryTimer(side);
  abortFaceTask(side, 'cancelled');
  faceRetryBlocked[side] = false;
  faceAttemptCount[side] = 0;
  faceNextAttemptAt[side] = 0;
  st.isRaising = false;
  st.lastHandRaisedAt = 0;
  st.isPrepared = false;
  st.prepareStartTime = null;
  st.matchHint = false;
  st.facePromptStarted = false;
  st.facePromptMessage = null;
  st.userId = null;
  st.username = null;
  st.jwtToken = null;
  if (hadPreparation) faceEpoch[side]++;
  emitFaceDebug(side, 'waiting', null, null, null);
}

let debugCanvas = null;
let debugCtx = null;

function deepCopy(obj) {
  return JSON.parse(JSON.stringify(obj));
}

function recreateOffscreenCanvases() {
  if (!video) return;
  const make = (roi) => {
    const c = document.createElement('canvas');
    const w = Math.max(1, Math.round(DISPLAY_WIDTH  * (roi.right - roi.left)));
    const h = Math.max(1, Math.round(DISPLAY_HEIGHT * (roi.bottom - roi.top)));
    c.width = w;
    c.height = h;
    return c;
  };
  offLeft  = make(CONFIG.ROI.LEFT);
  offRight = make(CONFIG.ROI.RIGHT);
  offCtxL = offLeft.getContext('2d');
  offCtxR = offRight.getContext('2d');
}

function setAuthToken(token) {
  API.JWT_TOKEN = token || null;
}
window.setAuthToken = setAuthToken;

/* ==========================================================================
   参与者同步: 把单目认定的人(userId)同步给多目侧
   --------------------------------------------------------------------------
   分工: 单目决定"有谁跳、单目左侧那个人是谁"; 多目的地面框决定"谁是用户1、谁是用户2"。
   约定(理解一): 站位固定 —— 地面框1 永远对应单目左侧那个人, 不跟着单目当前
   识别结果换人。跳绳时两人站位不变, 中途换人会导致归属错乱。

   只在 isLocked 且 userId 存在时才算参与者, 避免把路过的陌生人算进去。
   周期性检查而不是在各个赋值点埋钩子 —— 漏一个赋值点就会静默不同步。
*/
let lastParticipantSig = '';
function syncParticipants() {
  const list = [];
  for (const side of ['left', 'right']) {
    const st = state[side];
    if (st && st.isLocked && st.userId) {
      list.push({ userId: st.userId, username: st.username, side: side });
    }
  }
  const sig = list.map(p => p.userId + ':' + p.side).join('|');
  if (sig === lastParticipantSig) return;
  lastParticipantSig = sig;
  if (window.mocapPanel && typeof window.mocapPanel.setParticipants === 'function') {
    window.mocapPanel.setParticipants(list);
    console.log('[mocap] 参与者同步:', JSON.stringify(list));
  }
}
setInterval(syncParticipants, 300);
window.addEventListener('load', () => setTimeout(syncParticipants, 500));


function updateGameConfig(jsonStringConfig) {
 console.log('⚙️ 收到外部配置原始字符串：', jsonStringConfig);
 try {
  const externalConfig = JSON.parse(jsonStringConfig); // 解析 JSON 字符串

  const hostPlayerAnim = Number(externalConfig.playerAnimationDuration);
  CONFIG.GAME.PLAYER_ANIMATION_DURATION = 0;
  CONFIG.GAME.GAME_ANIMATION_DURATION  = externalConfig.gameAnimationDuration  ?? CONFIG.GAME.GAME_ANIMATION_DURATION;
  CONFIG.GAME.PLAY_DURATION       = externalConfig.gameplayDuration    ?? CONFIG.GAME.PLAY_DURATION;
  CONFIG.GAME.BUFFER_DURATION      = externalConfig.bufferDuration     ?? CONFIG.GAME.BUFFER_DURATION;
  CONFIG.GAME.SETTLEMENT_COUNTDOWN   = externalConfig.settlementCountdown   ?? CONFIG.GAME.SETTLEMENT_COUNTDOWN;

  if (externalConfig.roi1 || externalConfig.roi2) {
      // MODIFIED: 极简的 applyROI，只接受 left, right, color
   const applyROI = (src, dst) => {
    if (!src) return;
    // 始终允许水平/颜色调整
    if (typeof src.left === 'number') dst.left = src.left;
    if (typeof src.right === 'number') dst.right = src.right;
    if (typeof src.color === 'string') dst.color = src.color;
        // top 和 bottom 永远被忽略
   };

   applyROI(externalConfig.roi1, CONFIG.ROI.LEFT);
   applyROI(externalConfig.roi2, CONFIG.ROI.RIGHT);

      // 只要更新了（左右）值，就重建离屏 canvas
   recreateOffscreenCanvases();
  }

    // REMOVED: 删除了所有 'if (!state.roiLocked)' 和 'ORIGINAL_ROI' 的逻辑

  if (typeof externalConfig.addRecordUrl === 'string') {
   API.ADD_RECORD = externalConfig.addRecordUrl;
  }
  if (typeof externalConfig.jwtToken === 'string') {
   API.JWT_TOKEN = externalConfig.jwtToken;
  }
  // 多目双区域参数: { mocapZones: { zones:[{xMin,xMax,zMin,zMax},{...}], holdMs } }
  if (externalConfig.mocapZones && window.mocapPanel && typeof window.mocapPanel.setZones === 'function') {
   window.mocapPanel.setZones(externalConfig.mocapZones);
  }

  console.log('⚙️ CONFIG 更新后：', CONFIG);
 } catch (e) {
  console.error('❌ 解析外部配置失败：', e, '接收到的字符串：', jsonStringConfig);
 }
}


window.updateGameConfig = updateGameConfig; // This makes it globally accessible

// 初始化
window.initPoseEstimator = async function (videoElement, canvasElement) {
  const MAX_RETRIES = 3;
  const RETRY_DELAY_MS = 2000;

  // ---- 可重试资源加载: mediapipe mjs + wasm + 模型 ----
  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    try {
      if (!mpTasks) {
        mpTasks = await import('/assets/mediapipe/vision_bundle.mjs');
      }
      const vision = await mpTasks.FilesetResolver.forVisionTasks('./assets/wasm');

      // 创建两个Lite实例
      [poseLeft, poseRight] = await Promise.all([
        createPoseInstance(vision),
        createPoseInstance(vision)
      ]);
      if (!faceDetector) {
        faceDetector = await createFaceDetector(vision);
      }
      break;                                   // 加载成功，跳出重试
    } catch (e) {
      console.error(`[pose] 初始化失败 ${attempt}/${MAX_RETRIES}:`, e);
      poseLeft = poseRight = null;             // 重置半完成状态，避免脏引用/泄漏
      if (attempt >= MAX_RETRIES) {
        console.error('[pose] 最终失败，姿态检测无法启动');
        return;
      }
      await new Promise(r => setTimeout(r, RETRY_DELAY_MS));
    }
  }
  if (!poseLeft || !poseRight) return;         // 保险

    video = videoElement;
    canvas = canvasElement;
    ctx = canvas.getContext('2d');

    debugCanvas = document.getElementById('debugCanvas');
    if (debugCanvas) {
        debugCtx = debugCanvas.getContext('2d');
    }

    // [新增] 按钮点击事件绑定
    const debugContainer = document.getElementById('debugContainer');
    const toggleBtn = document.getElementById('toggleDebugBtn');
    const fullscreenBtn = document.getElementById('fullscreenBtn'); // 确保获取了全屏按钮
    
    // 绑定“隐藏/显示”按钮逻辑
    if (toggleBtn && debugContainer) {
        
        // 绑定点击事件
        toggleBtn.onclick = () => {
            // 获取当前的显示状态（兼容 inline style 和 computed style）
            const isHidden = debugContainer.style.display === 'none' || debugContainer.style.display === '';
            
            console.log('点击切换按钮。当前状态:', debugContainer.style.display, '是否隐藏:', isHidden);

            if (isHidden) {
                // === 切换为显示状态 ===
                debugContainer.style.display = 'block'; 
                toggleBtn.innerText = '隐藏窗口';
                
                // [关键修复] 必须手动把全屏按钮也显示出来
                if (fullscreenBtn) {
                    fullscreenBtn.style.display = 'inline-block';
                }
            } else {
                // === 切换为隐藏状态 ===
                debugContainer.style.display = 'none';
                toggleBtn.innerText = '显示窗口';
                
                // [关键修复] 关闭窗口时，同时隐藏全屏按钮
                if (fullscreenBtn) {
                    fullscreenBtn.style.display = 'none';
                }
            }
            toggleBtn.classList.toggle('active', isHidden);
        };
    } else {
        console.error('❌ 未找到按钮或容器，请检查 index.html 中的 ID 是否正确');
    }

    // [新增] 绑定“全屏放大”按钮逻辑 (防止之前漏掉)
    if (fullscreenBtn && debugCanvas) {
        fullscreenBtn.onclick = () => {
            console.log('点击全屏按钮');
            requestFullScreen(debugCanvas);
        };
        debugCanvas.ondblclick = () => {
            console.log('双击Canvas');
            requestFullScreen(debugCanvas);
        };
    }

    // 辅助函数：处理不同浏览器的全屏 API
    function requestFullScreen(element) {
        try {
            if (element.requestFullscreen) {
                element.requestFullscreen();
            } else if (element.mozRequestFullScreen) {    
                element.mozRequestFullScreen();
            } else if (element.webkitRequestFullscreen) { 
                element.webkitRequestFullscreen();
            } else if (element.msRequestFullscreen) {     
                element.msRequestFullscreen();
            }
        } catch(e) {
            console.error('全屏失败:', e);
        }
    }

    // 初始化离屏Canvas
    const init = () => {
      // 在 canvas.width/height 设置完后（video.readyState >=2 or loadeddata 回调内）
      canvas.width = DISPLAY_WIDTH;
      canvas.height = DISPLAY_HEIGHT;

      frameCanvas = document.createElement('canvas');
      frameCanvas.width = DISPLAY_WIDTH;
      frameCanvas.height = DISPLAY_HEIGHT;
      frameCtx = frameCanvas.getContext('2d');
      frameCtx.imageSmoothingEnabled = true;

      // 根据 CONFIG.ROI 创建离屏 canvas（使用统一函数）
      recreateOffscreenCanvases();

      // 启动循环
      requestAnimationFrame(processFrame);

    };

    video.readyState >= 2 ? init()
      : video.addEventListener('loadeddata', init, { once: true });
};

async function createFaceDetector(vision) {
  const modelAssetPath = './assets/models/blaze_face_short_range.tflite';
  const baseOptions = { modelAssetPath };

  try {
    return await mpTasks.FaceDetector.createFromOptions(vision, {
      baseOptions: { ...baseOptions, delegate: 'GPU' },
      runningMode: 'VIDEO',
      minDetectionConfidence: 0.5,
      minSuppressionThreshold: 0.3
    });
  } catch (gpuError) {
    console.warn('[face] FaceDetector GPU 初始化失败，改用 CPU:', gpuError);
    try {
      return await mpTasks.FaceDetector.createFromOptions(vision, {
        baseOptions: { ...baseOptions, delegate: 'CPU' },
        runningMode: 'VIDEO',
        minDetectionConfidence: 0.5,
        minSuppressionThreshold: 0.3
      });
    } catch (cpuError) {
      console.warn('[face] FaceDetector 初始化失败，回退 Pose/ROI 裁剪:', cpuError);
      return null;
    }
  }
}

async function createPoseInstance(vision) {
  return mpTasks.PoseLandmarker.createFromOptions(vision, {
    baseOptions: {
      modelAssetPath: `./assets/models/pose_landmarker_${CONFIG.MODEL}.task`,
      delegate: 'GPU'
    },
    runningMode: 'VIDEO',
    numPoses: 1,
    minDetectionConfidence: CONFIG.TRACKING.MIN_DETECTION_CONFIDENCE,
    minTrackingConfidence: CONFIG.TRACKING.MIN_TRACKING_CONFIDENCE
  });
}

// 主循环
function processFrame() {
  if (!poseLeft || !poseRight || !video || !frameCanvas) return;

  if (video.readyState >= 2) {
    frameCtx.drawImage(video, 0, 0, frameCanvas.width, frameCanvas.height);
  }

  // === 插入：阶段调度调用 ===
  switch (state.phase) {
    case 'registration':
      registrationPhase();
      break;
    case 'playing':
      playingPhase();
      break;
    case 'ended':
      endedPhase();
      break; // 停止后续处理
  }

  // 生成严格递增的时间戳
  const timestamp = generateTimestamp();

  // 并行处理左右区域
  Promise.all([
    processROI('left',  offLeft,  offCtxL, CONFIG.ROI[mapSideToRoiKey('left')],  timestamp),
  processROI('right', offRight, offCtxR, CONFIG.ROI[mapSideToRoiKey('right')], timestamp)
  ]).then(() => {
    drawUI();
    requestAnimationFrame(processFrame);
  }).catch(handleError);
}

function generateTimestamp() {
  const now = performance.now();
  lastTimestamp = now > lastTimestamp ? now : lastTimestamp + 1;
  return lastTimestamp;
}


async function processROI(side, offCanvas, offCtx, roi, timestamp) {

  // 裁剪区域
  const x = frameCanvas.width * roi.left;
  const y = frameCanvas.height * roi.top;
  const width = frameCanvas.width * (roi.right - roi.left);
  const height = frameCanvas.height * (roi.bottom - roi.top);

    if (width <= 0 || height <= 0) {
    return;
  }

  // 裁剪区域：将视频�?ROI 部分绘制到离�?Canvas
  offCtx.drawImage(frameCanvas, x, y, width, height, 0, 0, offCanvas.width, offCanvas.height);

  // VIDEO模式检测
  const result = await (side === 'left' ? poseLeft : poseRight)
    .detectForVideo(offCanvas, timestamp);

   if (result.landmarks.length > 0  && isBigEnough(result.landmarks[0])) {
    updateState(side, result.landmarks[0], x, y);
  }else {
    state[side].pose = null;
  }
}

// ====== 骨架大小过滤 ======
/**
 * 根据肩膀与臀部的归一化 y 值差异判断人体是否足够大
 * @param {Array} landmarks - 33 个关键点数组
 * @returns {boolean}
 */
function isBigEnough(landmarks) {
  const yTop = Math.min(landmarks[11].y, landmarks[12].y);
  const yBot = Math.max(landmarks[23].y, landmarks[24].y);
  const height = yBot - yTop;      // 归一化高度
  return height > 0.15;             // 阈值可根据场景调整
}


function updateState(side, landmarks, offsetX, offsetY) {
  const st = state[side];

  // 选择对应的离屏 canvas（修复 bug）
  const off = side === 'left' ? offLeft : offRight;

  // 坐标转换：将局部 offCanvas 的归一化坐标映射到全画布归一化坐标
  const converted = landmarks.map(pt => ({
    x: (pt.x * off.width + offsetX) / canvas.width,      // 全局归一化 x
    y: (pt.y * off.height + offsetY) / canvas.height,    // 全局归一化 y（**关键**）
    z: pt.z
  }));

  // 平滑处理（保持原逻辑）
  st.pose = st.pose ? converted.map((lm, i) => ({
    x: lm.x * 0.3 + st.pose[i].x * 0.7,
    y: lm.y * 0.3 + st.pose[i].y * 0.7,
    z: lm.z * 0.3 + st.pose[i].z * 0.7
  })) : converted;

  if (state.phase === 'playing' && state.recording) {
    const recordFrame = {
      t: lastTimestamp,        
      frameIndex: (state.recordings[side].length || 0),
      landmarks: converted.map(p => ({ x: p.x, y: p.y, z: p.z })) 
    };
    state.recordings[side].push(recordFrame);
  }
}

function getBodyCenter(landmarks) {
  // 只使用臀部 (23, 24) 作为重心
  return (landmarks[23].y + landmarks[24].y) / 2;
}

function getBodyHeight(landmarks) {
  // 使用肩膀(11, 12)和臀部(23, 24)的y值来估算身体高度
  // (与 isBigEnough 的逻辑保持一致)
  const yTop = Math.min(landmarks[11].y, landmarks[12].y);
  const yBot = Math.max(landmarks[23].y, landmarks[24].y);
  return Math.abs(yBot - yTop);
}

/**
 * 初始化基于速度的跳跃检测状态
 * @param {object} st - state.left 或 state.right
 * @param {string} side - 'left' 或 'right'
 */
function initBaseline(st, side) {
  if (!st.pose) {
     console.warn(`[${side}] initBaseline 失败: 缺少 pose 数据。`);
     return;
  }
  const now = performance.now();
  st.last.y = getBodyCenter(st.pose);
  st.last.time = now;

  st.debugBaseline = getBodyCenter(st.pose);

  st.isGoingUp = false; 
  st.peak.y = null;
  st.trough.y = null;
  st.lastJumpTime = 0; 

  st.visualPeakY = null;
  st.visualTroughY = null;

  console.log(`[${side}] Jump detection (velocity-based) initialized.`);
}

/**
 * 基于身体重心速度和波峰波谷检测跳跃
 * @param {object} st - state.left 或 state.right
 * @param {string} side - 'left' 或 'right'
 */
function detectJump(st, side) {
  if (!st.pose) {
     return;
  }

  const now = performance.now();
  const currentY = getBodyCenter(st.pose);
  
  const deltaTime = (now - st.last.time) || 1; 
  const velocity = (st.last.y - currentY) / deltaTime; // Y值越小越靠上，(last.y - currentY) > 0 表示上升
  
  // --- 1. 阈值定义 ---
  const velocityThreshold = 0.0001; // 速度阈值，用于判断转向
  
  const bodyHeight = getBodyHeight(st.pose);
  if (bodyHeight <= 0) {
      // 无法计算身体高度（例如关键点缺失），跳过此帧
      st.last.y = currentY;
      st.last.time = now;
      return;
  }

  const jumpHeightThreshold = bodyHeight * 0.03; // 最小跳跃高度阈值 (基于身体高度的%)
  
  // [修复2] 名字改为 Debounce (防抖)，这更符合其真实意图
  // 用于防止一次跳跃被（因抖动）计为两次，而不是限制最大速度
  const MIN_JUMP_DEBOUNCE_MS = 150; 

  // --- 2. 状态机逻辑 ---
  
  if (st.isGoingUp) {
    // === 状态：正在上升 ===
    // 速度反向（变为下降），此时为“波峰”
    if (velocity < -velocityThreshold) {
      st.isGoingUp = false; // 转向
      st.peak.y = st.last.y;  // 记录波峰 (最高点)
      st.peak.time = st.last.time;
      st.visualPeakY = st.peak.y;
      st.trough.y = null; // 波峰已找到，清除旧的波谷
    }
  } else {
    // === 状态：正在下降或静止 ===
    
    // 2a. 检查是否再次起跳（速度反向变为上升），此时为“波谷”
    if (velocity > velocityThreshold) {
      st.isGoingUp = true; // 转向
      st.trough.y = st.last.y;
      st.trough.time = st.last.time;
      st.visualTroughY = st.trough.y;

      // 如果在这次起跳前，我们已经有了一个“波峰”
      if (st.peak.y) {
        const jumpHeight = st.trough.y - st.peak.y; // (troughY > peakY)
        
        // (A) 检查幅度
        if (jumpHeight > jumpHeightThreshold) {
          const jumpDuration = st.trough.time - st.lastJumpTime; // 距离上一次 *计数* 的间隔

          // (B) [修复2] 检查防抖 (移除 MAX_JUMP_DURATION_MS)
          if (st.lastJumpTime === 0 || jumpDuration > MIN_JUMP_DEBOUNCE_MS) {
            
            // st.jumps++; // 计数!
            _recordJump(st, side);
            console.log(`[${side}] Jump counted (Rise)! Total: ${st.jumps}`);
            
            // [修复2] 只有在成功计数后，才重置“最后一次跳跃时间”
            st.lastJumpTime = st.trough.time; 
          }
        }
      }
      st.peak.y = null; // 无论是否计数，波峰已被使用，清除
    }
  }

  // --- 3. [修复1] “刷出”最后一个跳跃的逻辑 ---
  // 检查是否：(A)我们处于下降/静止状态 (B)已记录过波峰 (C)尚未记录波谷 (D)速度已归零
  if (!st.isGoingUp && st.peak.y && !st.trough.y) {
    
    // 速度接近0，意味着落地站稳，而不是再次起跳
    if (Math.abs(velocity) < (velocityThreshold / 10)) {
        
        // 判定这就是“波谷”
        st.trough.y = st.last.y;
        st.trough.time = st.last.time;

        st.visualTroughY = st.trough.y;

        // --- 手动运行一次计数检查（逻辑同上） ---
        const jumpHeight = st.trough.y - st.peak.y;
        if (jumpHeight > jumpHeightThreshold) {
          const jumpDuration = st.trough.time - st.lastJumpTime;
          if (st.lastJumpTime === 0 || jumpDuration > MIN_JUMP_DEBOUNCE_MS) {
            
            // st.jumps++; // 计数!
            _recordJump(st, side);
            console.log(`[${side}] Jump counted (Stop)! Total: ${st.jumps}`);
            
            st.lastJumpTime = st.trough.time;
          }
        }
        st.peak.y = null; // 波峰已被使用，清除
    }
  }

  // 更新上一帧的状态
  st.last.y = currentY;
  st.last.time = now;
}

function handleError(e) {
  console.error('检测错误:', e);
  if (e.message.includes('timestamp')) {
    lastTimestamp = performance.now(); // 重置时间戳
  }
}

/**
 * 注册阶段逻辑（已按最新需求修正）
 *
 * 1. 持续检测框内是否有人 (hasPerson)。
 * 2. 有人时检测举手动作 (isPrepared)，持续3秒则完成注册 (isLocked=true)。
 * 3. 倒计时逻辑：
 * - 当有玩家注册成功，且无其他玩家正在准备时 -> 启动5秒倒计时 (gameStarting=true)。
 * - 如果倒计时期间，有另一名玩家开始举手准备 -> 立刻停止倒计时 (gameStarting=false)，等待其完成注册。
 * - 当所有举手的玩家都完成注册后 -> 重新启动5秒倒计时。
 * - 倒计时结束 -> 进入执行阶段。
 */
function registrationPhase() {
  const timestamp = generateTimestamp();
  if (state.phaseStartTime === 0) {
    state.phaseStartTime = timestamp;
  }

  // 更新每个玩家的独立状态
  ['left', 'right'].forEach(side => {
    const st = state[side];
    
    // === 核心修改 1：检测是否已锁定 ===
    // 如果已锁定，我们强制认为“人还在，且准备好了”
    // 这样可以防止在倒计时期间，因为人短暂离开导致的 UI 变化或状态丢失
    if (st.isLocked) {
      st.hasPerson = true;
      st.isPrepared = true;
      st.isRaising = false;
      return;
    }

    // --- 以下是未锁定的常规检测逻辑 ---
    
    // 实时检测人是否在
    st.hasPerson = !!st.pose; 

    if (!st.hasPerson) {
      st.facePromptStarted = false;
      const handStillInGrace = st.isRaising &&
        timestamp - st.lastHandRaisedAt < HAND_LOWER_GRACE_MS;
      if (!handStillInGrace) {
        clearUnlockedPreparation(side);
      }
      return;
    }

    // 检测举手逻辑
    const [lWrist, rWrist] = [st.pose[15], st.pose[16]];
    const [lShoulder, rShoulder] = [st.pose[11], st.pose[12]];
    const isHandRaised = !!(rShoulder && rWrist && rShoulder.y > rWrist.y);

    if (isHandRaised) {
      st.isRaising = true;
      st.facePromptStarted = true;
      st.lastHandRaisedAt = timestamp;
      if (
        !st.isPrepared &&
        !isRecognizing[side] &&
        !faceRetryBlocked[side] &&
        Date.now() >= faceNextAttemptAt[side]
      ) {
        triggerFaceRecognition(side);
      }
      if (st.isPrepared && st.userId && st.prepareStartTime && !st.isLocked) {
        if (timestamp - st.prepareStartTime >= CONFIG.GAME.PLAYER_ANIMATION_DURATION) {
          st.isLocked = true;
          st.hasPerson = true;
          st.isRaising = false;
          initBaseline(st, side);
          console.log(`玩家 '${side}' 已锁定!`);
        }
      }
    } else if (!st.isRaising || timestamp - st.lastHandRaisedAt >= HAND_LOWER_GRACE_MS) {
      clearUnlockedPreparation(side);
    }
  });

  // 根据所有玩家的组合状态，管理全局游戏进程（倒计时）
  
  const left = state.left;
  const right = state.right;

  // 计算当前已锁定和正在准备的玩家数量
  const lockedCount = (left.isLocked ? 1 : 0) + (right.isLocked ? 1 : 0);
  // 注意：这里只计算“正在准备且未锁定”的人
  const waitingCount =
    (isWaitingToLock('left') ? 1 : 0) +
    (isWaitingToLock('right') ? 1 : 0);

  // 规则3.■：如果倒计时正在进行，但有其他玩家开始准备（举手），则立刻停止倒计时
  if (state.gameStarting && waitingCount > 0) {
    // console.log("检测到有新玩家正在准备，已暂停倒计时！");
    state.gameStarting = false; 
    state.countdownStart = null;
  }

  // 规则3：当有玩家锁定，且【无人】正在准备时，启动或重启5秒倒计时
  if (lockedCount > 0 && waitingCount === 0 && !state.gameStarting) {
    // console.log(`已有 ${lockedCount} 名玩家锁定，且无人准备中，启动/重启 5 秒倒计时！`);
    state.gameStarting = true;
    state.countdownStart = timestamp;
  }
  
  // 原有的“如果所有已锁定玩家都离开则停止倒计时”的逻辑被移除。
  // 因为现在 isLocked 不会因为离开而变成 false，所以 lockedCount 不会因为离开而减少。
  // 这意味着：一旦有人锁定，即使他跑出去了，倒计时也会继续，游戏会正常开始。

  // 如果倒计时正在进行，则计算剩余时间
  if (state.gameStarting) {
    const elapsed = timestamp - state.countdownStart;
    if (waitingCount === 0 && elapsed >= CONFIG.GAME.GAME_ANIMATION_DURATION) {
      // console.log("倒计时结束，进入游戏阶段！");
      state.phase = 'playing';
      state.phaseStartTime = timestamp;
      state.left.matchHint = false;
      state.right.matchHint = false;
      state.left.facePromptStarted = false;
      state.right.facePromptStarted = false;
      ['left', 'right'].forEach(side => {
        const st = state[side];
        if (st.isLocked && st.pose) initBaseline(st, side);
      });

      // === 多目动捕接入点 1: 游戏开始时启动采集 ===
      if (window.mocapBridge && !window.mocapBridge.isActive()) {
        try {
          const sid = window.mocapBridge.startSession();
          console.log('[mocap] 会话已启动:', sid);
        } catch (e) {
          console.warn('[mocap] startSession 失败:', e.message);
        }
      }
      // === 多目接入点 1 结束 ===
    }
  }
}

/**
 * 执行阶段（playingPhase）：
 *  - 只处理注册完成(isLocked)的选手
 *  - 调用 detectJump(st) 实现跳跃识别和计数
 *  - 当阶段时长耗尽，进入结算阶段
 */
function playingPhase() {
  const timestamp = generateTimestamp();

  if (!state.recording) {
    startRecording();
  }

  ['left', 'right'].forEach(side => {
    const st = state[side];
    
    // 这里必须用实时的 pose 来判断物理上人是否在场
    // 即使 registration 阶段我们强制了 hasPerson=true，这里如果摄像头没看到人，pose 依然是 null
    const isPresent = !!st.pose; 

    // 同步更新 UI 状态 (供 Flutter 显示用)
    st.hasPerson = isPresent; 

    if (isPresent) {
      // === 核心修改 2：人刚回来时的处理 ===
      if (!st.wasPresent) {
        const now = performance.now();
        // 如果是第一次运行，或者消失时间超过 1 秒
        // 这防止了边缘抖动导致的反复重置
        if (st.last.time === 0 || (now - st.last.time > 1000)) {
           console.log(`[${side}] 玩家回归/入场，重置基准线`);
           initBaseline(st, side);
        }
      }
      
      // 只要锁定了，且物理上人就在画面里，就检测
      if (st.isLocked) {
        detectJump(st, side);
      }
    } else {
      // 物理上人不在
      if (st.wasPresent) {
         // 刚离开瞬间，重置状态防止浮空
         st.jumpState = 'ON_GROUND';
      }
    }

    st.wasPresent = isPresent;
  });

  // 判断执行阶段时长，完成后进入结算
  if (timestamp - state.phaseStartTime >= CONFIG.GAME.PLAY_DURATION) {

    state.phase = 'ended';
    state.endedStartTime = timestamp;
    state.gameEnded = true;

    // === 多目动捕接入点 2: 游戏结束时停止采集 ===
    if (window.mocapBridge && window.mocapBridge.isActive()) {
      try {
        window.mocapBridge.stopSession().then(async () => {
          const s = window.mocapBridge.status;
          console.log(`[mocap] 会话已停止: 累积 ${s.framesAccumulated} 帧, ${(s.bytesUsed/1024/1024).toFixed(2)}MB`);
          try {
            const targets = ['left', 'right'].map(side => {
              const st = state[side];
              if (!st || !st.isLocked || !st.userId || !st.jwtToken) return null;
              return {
                userId: st.userId,
                username: st.username,
                side,
                lane: side === 'left' ? 0 : 1,
                token: st.jwtToken
              };
            }).filter(Boolean);

            const result = await window.mocapBridge.uploadSession({
              url: API.MOCAP_UPLOAD,
              durationSec: Math.round((CONFIG.GAME.PLAY_DURATION || 0) / 1000),
              targets
            });
            if (result && result.ok === false) throw new Error('多目数据上传失败');
            window.parent.postMessage(JSON.stringify({ type: 'mocapUpload', response: result, success: true }), '*');
          } catch (uploadError) {
            console.error('[mocap] 原始数据上传失败:', uploadError);
            window.parent.postMessage(JSON.stringify({ type: 'mocapUpload', error: String(uploadError), success: false }), '*');
          }
        });
      } catch (e) {
        console.warn('[mocap] stopSession 失败:', e.message);
      }
    }
    // === 多目接入点 2 结束 ===

    // 上报左右两名已识别用户的运动记录
    state.settlementStartTimeISO = new Date().toISOString();
    submitSportRecordsForBothSides(state.settlementStartTimeISO)
      .then((results) => {
        console.log('[submitSportRecordsForBothSides] done', results);
        stopRecordingAndSave();
      })
      .catch((err) => {
        console.error('[submitSportRecordsForBothSides] error', err);
        stopRecordingAndSave();
      });
  }
}

/**
 * 结算阶段（endedPhase）：
 *  1. 缓冲 5 秒（gameEnded=true, gameResult=false）
 *  2. 结算页面显示 20 秒（gameEnded=true, gameResult=true）
 *  3. 自动重置，进入注册阶段，reset 所有状态
 */
function endedPhase() {
  const timestamp = generateTimestamp();
  const elapsed = timestamp - state.endedStartTime;
  const buffer = CONFIG.GAME.BUFFER_DURATION;          // 动态缓冲时长
  const settlement = CONFIG.GAME.SETTLEMENT_COUNTDOWN;// 动态显示时长

  console.log('[endedPhase]', elapsed, buffer, settlement);
  if (elapsed < buffer) {
    // 缓冲阶段
    state.gameEnded = true;
    state.gameResult = false;
    state.gameStarting    = false;
  } else if (elapsed < settlement + buffer) {
    // 结算显示阶段
    state.gameEnded = true;
    state.gameResult = true;
  } else {
    // 重置至注册阶段
    state.phase = 'registration';
    state.phaseStartTime = timestamp;
    state.gameEnded = false;
    state.gameResult = false;
    state.gameStarting = false;    
    state.countdownStart = null;   
    state.settlementStartTimeISO = null; 
    
    ['left', 'right'].forEach(side => {
      const st = state[side];
      st.isLocked = false;
      st.lockProgress = 0;
      st.isPrepared = false;
      st.isRaising = false;
      st.lastHandRaisedAt = 0;
      st.prepareStartTime = null;
      st.hasPerson = false;
      st.matchHint = false;
      st.facePromptStarted = false;
      st.facePromptMessage = null;
      st.jumps = 0;
      st.baseline = 0;
      st.pose = null;
      st.userId = null;
      st.username = null;
      st.jwtToken = null;
      st.jumpState = 'ON_GROUND';
      st.wasPresent = false;
      st.lastJumpAnkle = { x: null, y: null };
      st.isGoingUp = false;
      st.last = { y: 0, time: 0 };
      st.peak = { y: null, time: 0 };
      st.trough = { y: null, time: 0 };
      st.lastJumpTime = 0;
      st.visualPeakY = null;
      st.visualTroughY = null;

      window.parent.postMessage(JSON.stringify({ type: 'faceClear', side }), '*');
    });

    // 取消上一局仍在进行的人脸识别，并让旧请求的结果失效
    ['left', 'right'].forEach(side => {
      clearFaceRetryTimer(side);
      abortFaceTask(side, 'cancelled');
      faceRetryBlocked[side] = false;
      faceAttemptCount[side] = 0;
      faceNextAttemptAt[side] = 0;
      emitFaceDebug(side, 'waiting', null, null, null);
    });
    isRecognizing = { left: false, right: false };
    faceEpoch.left++;
    faceEpoch.right++;
  }
}

/**
 * 纯人脸登录功能（与特征提取完全解耦）
 * 返回结构化结果，供前端区分匹配失败、网络异常、超时和服务器异常。
 * @param {Array} faceFeature - 人脸特征数组
 * @param {Object} task - 当前人脸识别请求上下文
 * @returns {Promise<Object>}
 */
async function faceLogin(faceFeature, task) {
  if (!Array.isArray(faceFeature) || faceFeature.length === 0) {
    return { outcome: 'bad_response', message: '无效的人脸特征数据' };
  }

  try {
    const { resp, json, parseError } = await requestJsonWithTimeout(
      API.FACE_LOGIN,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ faceFeature, requestId: task.id })
      },
      FACE_REQUEST_TIMEOUT_MS.login,
      task
    );

    if (task.abortReason === 'cancelled' || task.abortReason === 'superseded') {
      return { outcome: 'cancelled', abortReason: task.abortReason };
    }
    if (task.abortReason === 'timeout') {
      return { outcome: 'timeout', stage: 'login', timeoutMs: task.timeoutMs };
    }

    const httpStatus = resp.status;
    if (parseError || json === null || typeof json !== 'object' || Array.isArray(json)) {
      return {
        outcome: 'bad_response',
        stage: 'login',
        httpStatus,
        message: parseError ? `返回非 JSON 数据：${parseError.message}` : '服务器返回格式异常'
      };
    }

    const code = Number(json.code);
    if (code === 200 && json.data) {
      return { outcome: 'success', httpStatus, code, result: json };
    }

    const message = String(json.message || json.msg || '');
    const similarity =
      typeof json.similarity === 'number' ? json.similarity :
      (typeof json.data?.similarity === 'number' ? json.data.similarity : null);

    if (code === 400 || httpStatus === 400) {
      if (/无人脸注册用户|无人脸数据|没有可用.*人脸/.test(message)) {
        return { outcome: 'no_registered', stage: 'login', httpStatus, code, message };
      }
      if (/人脸匹配失败|匹配失败/.test(message) || similarity !== null) {
        return {
          outcome: 'match_failed',
          stage: 'login',
          httpStatus,
          code,
          message: message || '人脸匹配失败',
          similarity
        };
      }
      return {
        outcome: 'server_error',
        stage: 'login',
        httpStatus,
        code: Number.isFinite(code) ? code : null,
        message: message || '服务器拒绝了人脸登录请求'
      };
    }

    return {
      outcome: 'server_error',
      stage: 'login',
      httpStatus,
      code: Number.isFinite(code) ? code : null,
      message: message || `服务器返回异常（HTTP ${httpStatus}）`
    };
  } catch (err) {
    if (task.abortReason === 'cancelled' || task.abortReason === 'superseded') {
      return { outcome: 'cancelled', abortReason: task.abortReason };
    }
    if (task.abortReason === 'timeout') {
      return { outcome: 'timeout', stage: 'login', timeoutMs: task.timeoutMs };
    }
    return {
      outcome: 'network_error',
      stage: 'login',
      errorName: err?.name || 'NetworkError',
      errorMessage: err?.message || String(err)
    };
  }
}
/**
 * side: 'left' 或 'right'
 * 你可以根据 side 去从离屏 Canvas 上裁剪对应区域的 JPEG，再发给后端识别
 */

function finalizeLogin(side, userInfo, faceImage, similarity, source, debugExtra = {}) {
  const st = state[side];
  const timestamp = generateTimestamp();
  st.userId   = userInfo?.userId   ?? userInfo?.userID ?? userInfo?.id ?? null;
  st.username = userInfo?.username ?? userInfo?.realname ?? st.userId ?? null;
  st.jwtToken = userInfo?.token ?? null;
  st.isPrepared = true;
  st.prepareStartTime = timestamp;
  st.hasPerson = true;
  st.matchHint = true;
  st.facePromptMessage = null;
  faceAttemptCount[side] = 0;

  // 若无需等待动画时长，立即锁定该侧，避免发完 faceLogin 到下一帧之间手放下导致状态撕裂
  if (st.userId && CONFIG.GAME.PLAYER_ANIMATION_DURATION <= 0) {
    st.isLocked = true;
    st.isRaising = false;
  }

  isRecognizing[side] = false;

  initBaseline(st, side);
  emitFaceDebug(side, 'success', faceImage, similarity, source, debugExtra);

  window.parent.postMessage(JSON.stringify({
    type: 'faceLogin',
    side,
    userId:   st.userId,
    username: st.username,
    isGuest:  userInfo?.isGuest ?? true
  }), '*');
}

function getPoseSearchRect(side, multiplier = 2.4) {
  const st = state[side];
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  const faceIds = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
  const points = faceIds
    .map(index => st.pose && st.pose[index])
    .filter(point => point && Number.isFinite(point.x) && Number.isFinite(point.y));
  if (points.length < 4) return null;

  const minX = Math.min(...points.map(point => point.x));
  const maxX = Math.max(...points.map(point => point.x));
  const minY = Math.min(...points.map(point => point.y));
  const maxY = Math.max(...points.map(point => point.y));
  const rawW = Math.max(1, (maxX - minX) * vw);
  const rawH = Math.max(1, (maxY - minY) * vh);
  let size = Math.max(rawW, rawH) * multiplier;
  if (size < 64 || size > Math.max(vw, vh)) return null;

  const cx = ((minX + maxX) / 2) * vw;
  const cy = ((minY + maxY) / 2) * vh;
  let sx = cx - size / 2;
  let sy = cy - size / 2;
  if (sx < 0) {
    size += sx;
    sx = 0;
  }
  if (sy < 0) {
    size += sy;
    sy = 0;
  }
  size = Math.min(size, vw - sx, vh - sy);
  if (size < 64) return null;

  return {
    sx: Math.round(sx),
    sy: Math.round(sy),
    sw: Math.round(size),
    sh: Math.round(size)
  };
}

async function detectFaceCrop(side) {
  if (!faceDetector || !video) return null;

  const vw = video.videoWidth;
  const vh = video.videoHeight;
  const search = getPoseSearchRect(side, 2.4) || (() => {
    const roi = CONFIG.ROI[mapSideToRoiKey(side)];
    return {
      sx: Math.round(vw * roi.left),
      sy: Math.round(vh * roi.top),
      sw: Math.round(vw * (roi.right - roi.left)),
      sh: Math.round(vh * (roi.bottom - roi.top))
    };
  })();
  if (!search || search.sw <= 0 || search.sh <= 0) return null;

  const searchCanvas = document.createElement('canvas');
  searchCanvas.width = search.sw;
  searchCanvas.height = search.sh;
  const searchCtx = searchCanvas.getContext('2d');
  searchCtx.drawImage(video, search.sx, search.sy, search.sw, search.sh, 0, 0, search.sw, search.sh);

  let result;
  try {
    result = await faceDetector.detectForVideo(searchCanvas, generateTimestamp());
  } catch (err) {
    console.warn(`[${side}] FaceDetector 检测失败:`, err);
    return null;
  }

  const detections = (result?.detections || [])
    .filter(det => det && det.boundingBox)
    .sort((a, b) => {
      const ab = a.boundingBox;
      const bb = b.boundingBox;
      const aScore = a.categories?.[0]?.score ?? 0;
      const bScore = b.categories?.[0]?.score ?? 0;
      return (bb.width * bb.height * bScore) - (ab.width * ab.height * aScore);
    });

  const best = detections[0];
  if (!best) return null;

  const box = best.boundingBox;
  const scaleX = search.sw / searchCanvas.width;
  const scaleY = search.sh / searchCanvas.height;
  const rawW = box.width * scaleX;
  const rawH = box.height * scaleY;
  let size = Math.max(rawW, rawH) * 2.0;
  const cx = search.sx + (box.originX + box.width / 2) * scaleX;
  const cy = search.sy + (box.originY + box.height / 2) * scaleY;
  let sx = Math.max(0, Math.min(vw - size, cx - size / 2));
  let sy = Math.max(0, Math.min(vh - size, cy - size / 2));
  size = Math.min(size, vw - sx, vh - sy);
  if (size < 64) return null;

  return {
    sx: Math.round(sx),
    sy: Math.round(sy),
    sw: Math.round(size),
    sh: Math.round(size),
    score: best.categories?.[0]?.score ?? null,
    source: 'face'
  };
}

async function getFaceCropRect(side, forceRoi = false) {
  if (!forceRoi) {
    const detected = await detectFaceCrop(side);
    if (detected) return detected;
  }

  const st = state[side];
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  const faceIds = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
  const points = forceRoi ? [] : faceIds
    .map(index => st.pose && st.pose[index])
    .filter(point => point && Number.isFinite(point.x) && Number.isFinite(point.y));

  if (points.length >= 4) {
    const minX = Math.min(...points.map(point => point.x));
    const maxX = Math.max(...points.map(point => point.x));
    const minY = Math.min(...points.map(point => point.y));
    const maxY = Math.max(...points.map(point => point.y));
    const rawW = Math.max(1, (maxX - minX) * vw);
    const rawH = Math.max(1, (maxY - minY) * vh);
    let size = Math.max(rawW, rawH) * 2.4;
    if (size >= 64 && size <= Math.max(vw, vh)) {
      const cx = ((minX + maxX) / 2) * vw;
      const cy = ((minY + maxY) / 2) * vh;
      let sx = cx - size / 2;
      let sy = cy - size / 2;
      if (sx < 0) {
        size += sx;
        sx = 0;
      }
      if (sy < 0) {
        size += sy;
        sy = 0;
      }
      size = Math.min(size, vw - sx, vh - sy);
      if (size >= 64) {
        return {
          sx: Math.round(sx),
          sy: Math.round(sy),
          sw: Math.round(size),
          sh: Math.round(size),
          source: 'pose'
        };
      }
    }
  }

  const roi = CONFIG.ROI[mapSideToRoiKey(side)];
  return {
    sx: Math.round(vw * roi.left),
    sy: Math.round(vh * roi.top),
    sw: Math.round(vw * (roi.right - roi.left)),
    sh: Math.round(vh * (roi.bottom - roi.top)),
    source: 'roi'
  };
}

async function triggerFaceRecognition(side, forceRoi = false) {
  const st = state[side];
  if (
    st.isLocked ||
    !st.isRaising ||
    isRecognizing[side] ||
    faceRetryBlocked[side] ||
    Date.now() < faceNextAttemptAt[side]
  ) return;

  clearFaceRetryTimer(side);
  faceNextAttemptAt[side] = 0;
  st.facePromptMessage = null;
  if (faceTask[side]) abortFaceTask(side, 'superseded');

  faceAttemptCount[side]++;
  const epoch = ++faceEpoch[side];
  const task = {
    id: ++faceRequestSeq,
    side,
    epoch,
    stage: 'detect',
    controller: null,
    timeoutTimer: null,
    timeoutMs: null,
    abortReason: null,
    startedAt: Date.now()
  };
  isRecognizing[side] = true;
  faceTask[side] = task;
  emitFaceTaskDebug(side, task, 'detecting', null, null, null);

  let crop;
  try {
    crop = await getFaceCropRect(side, forceRoi);
  } catch (err) {
    console.warn(`[${side}] 人脸裁剪失败:`, err);
    finishFaceTask(side, task, 'local_error', null, null, null, {
      stage: 'detect',
      errorName: err?.name || 'CropError',
      errorMessage: err?.message || String(err)
    }, { retryDelayMs: 2000, forceRoi });
    return;
  }

  if (!isFaceTaskCurrent(side, task) || !st.isRaising || st.isLocked) {
    if (isFaceTaskCurrent(side, task)) clearFaceTask(side, task);
    return;
  }

  const cropSource = crop.source || null;
  const sx = crop.sx;
  const sy = crop.sy;
  const sw = crop.sw;
  const sh = crop.sh;

  if (sw <= 0 || sh <= 0) {
    console.warn(`[${side}] 人脸裁剪尺寸无效，跳过人脸识别`, crop);
    finishFaceTask(side, task, 'local_error', null, null, cropSource, {
      stage: 'detect',
      message: '人脸裁剪区域无效'
    }, { retryDelayMs: 2000, forceRoi });
    return;
  }

  const temp = document.createElement('canvas');
  temp.width = sw;
  temp.height = sh;
  const tctx = temp.getContext('2d');
  tctx.drawImage(video, sx, sy, sw, sh, 0, 0, sw, sh);

  const faceImage = temp.toDataURL('image/jpeg', 0.8);
  task.stage = 'extract';
  emitFaceTaskDebug(side, task, 'extracting', faceImage, null, cropSource);

  let extract;
  try {
    extract = await requestJsonWithTimeout(
      API.FACE_EXTRACT,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ side, image: faceImage, requestId: task.id })
      },
      FACE_REQUEST_TIMEOUT_MS.extract,
      task
    );
  } catch (err) {
    if (!isFaceTaskCurrent(side, task)) return;
    if (task.abortReason === 'timeout') {
      finishFaceTask(side, task, 'timeout_extract', faceImage, null, cropSource, {
        stage: 'extract',
        timeoutMs: FACE_REQUEST_TIMEOUT_MS.extract,
        errorMessage: '人脸提取请求已发出，但服务器未返回结果'
      }, { blockRetry: true });
      return;
    }
    if (task.abortReason === 'cancelled' || task.abortReason === 'superseded') return;
    console.error(`[${side}] 人脸提取接口调用失败:`, err);
    finishFaceTask(side, task, 'network_error', faceImage, null, cropSource, {
      stage: 'extract',
      errorName: err?.name || 'NetworkError',
      errorMessage: err?.message || String(err)
    }, { blockRetry: true });
    return;
  }

  if (!isFaceTaskCurrent(side, task)) return;
  if (task.abortReason === 'timeout') {
    finishFaceTask(side, task, 'timeout_extract', faceImage, null, cropSource, {
      stage: 'extract',
      timeoutMs: FACE_REQUEST_TIMEOUT_MS.extract,
      errorMessage: '人脸提取请求已发出，但服务器未返回结果'
    }, { blockRetry: true });
    return;
  }
  if (task.abortReason === 'cancelled' || task.abortReason === 'superseded') return;

  const { resp, json, parseError } = extract;
  const httpStatus = resp.status;

  if (parseError || json === null || typeof json !== 'object' || Array.isArray(json)) {
    finishFaceTask(side, task, 'bad_response', faceImage, null, cropSource, {
      stage: 'extract',
      httpStatus,
      message: parseError ? `返回非 JSON 数据：${parseError.message}` : '服务器返回格式异常'
    }, { blockRetry: true });
    return;
  }

  const rawCode = json.error_code ?? json.code;
  const code = (rawCode === null || rawCode === undefined || rawCode === '') ? NaN : Number(rawCode);
  const message = String(json.error_message || json.message || json.msg || '');
  const embedding = json?.data?.embedding ?? json?.embedding ?? null;
  const hasEmbedding = Array.isArray(embedding) && embedding.length > 0;

  if (!hasEmbedding) {
    const isBusy = httpStatus === 503 || code === 5003;
    const isNoEmbedding = code === 1004;
    const noFace = !isNoEmbedding && (
      code === 1003 ||
      /no\s*faces?\s*detected|未检测到.*人脸|没有检测到.*人脸|无人脸/i.test(message)
    );
    if (noFace) {
      finishFaceTask(side, task, 'no_face', faceImage, null, cropSource, {
        stage: 'extract',
        httpStatus,
        code: Number.isFinite(code) ? code : null,
        message: message || '未检测到有效人脸'
      }, {
        retryDelayMs: forceRoi ? 2000 : 300,
        forceRoi: !forceRoi
      });
      return;
    }
    finishFaceTask(side, task, 'server_error', faceImage, null, cropSource, {
      stage: 'extract',
      httpStatus,
      code: Number.isFinite(code) ? code : null,
      message: message || (isBusy ? '人脸服务繁忙' : `人脸提取服务返回异常（HTTP ${httpStatus}）`)
    }, {
      blockRetry: true,
      promptMessage: isBusy ? '人脸服务繁忙，请放下手重新举手' : '人脸提取异常，请放下手重新举手'
    });
    return;
  }

  if (!resp.ok) {
    finishFaceTask(side, task, 'server_error', faceImage, null, cropSource, {
      stage: 'extract',
      httpStatus,
      code: Number.isFinite(code) ? code : null,
      message: message || `人脸提取服务返回异常（HTTP ${httpStatus}）`
    }, { blockRetry: true });
    return;
  }

  task.stage = 'matching';
  emitFaceTaskDebug(side, task, 'matching', faceImage, null, cropSource);

  let loginResult;
  try {
    loginResult = await faceLogin(embedding, task);
  } catch (err) {
    if (!isFaceTaskCurrent(side, task)) return;
    console.error(`[${side}] 人脸登录异常:`, err);
    finishFaceTask(side, task, 'network_error', faceImage, null, cropSource, {
      stage: 'login',
      errorName: err?.name || 'NetworkError',
      errorMessage: err?.message || String(err)
    }, { blockRetry: true });
    return;
  }

  if (!isFaceTaskCurrent(side, task)) return;
  if (!loginResult || loginResult.outcome === 'cancelled') return;

  if (loginResult.outcome === 'success') {
    const result = loginResult.result;
    const data = result?.data ?? result;
    const userInfo = data?.userInfo ?? data;
    if (!st.isRaising || st.isLocked) {
      clearFaceTask(side, task);
      return;
    }
    const elapsedMs = Math.max(0, Date.now() - task.startedAt);
    const similarity = getFaceSimilarity(result);
    clearFaceTask(side, task);
    finalizeLogin(side, userInfo, faceImage, similarity, cropSource, {
      requestId: task.id,
      stage: 'matching',
      elapsedMs,
      timeoutMs: task.timeoutMs,
      httpStatus: loginResult.httpStatus,
      code: loginResult.code
    });
    return;
  }

  if (loginResult.outcome === 'match_failed') {
    finishFaceTask(side, task, 'match_failed', faceImage, loginResult.similarity, cropSource, {
      stage: 'matching',
      httpStatus: loginResult.httpStatus,
      code: loginResult.code,
      message: loginResult.message || '人脸匹配失败',
      threshold: FACE_MATCH_THRESHOLD
    }, { retryDelayMs: 2000 });
    return;
  }

  if (loginResult.outcome === 'timeout') {
    finishFaceTask(side, task, 'timeout_login', faceImage, null, cropSource, {
      stage: 'login',
      timeoutMs: loginResult.timeoutMs || FACE_REQUEST_TIMEOUT_MS.login,
      errorMessage: '人脸登录请求已发出，但服务器未返回结果'
    }, { blockRetry: true });
    return;
  }

  if (loginResult.outcome === 'network_error') {
    console.error(`[${side}] 人脸登录网络异常:`, loginResult.errorMessage);
    finishFaceTask(side, task, 'network_error', faceImage, null, cropSource, {
      stage: 'login',
      errorName: loginResult.errorName || 'NetworkError',
      errorMessage: loginResult.errorMessage || '网络连接失败'
    }, { blockRetry: true });
    return;
  }

  if (loginResult.outcome === 'no_registered') {
    finishFaceTask(side, task, 'no_registered', faceImage, null, cropSource, {
      stage: 'login',
      httpStatus: loginResult.httpStatus,
      code: loginResult.code,
      message: loginResult.message || '服务器暂无可用人脸数据'
    }, { blockRetry: true });
    return;
  }

  if (loginResult.outcome === 'bad_response') {
    finishFaceTask(side, task, 'bad_response', faceImage, null, cropSource, {
      stage: 'login',
      httpStatus: loginResult.httpStatus,
      message: loginResult.message || '服务器返回格式异常'
    }, { blockRetry: true });
    return;
  }

  finishFaceTask(side, task, 'server_error', faceImage, null, cropSource, {
    stage: 'login',
    httpStatus: loginResult.httpStatus,
    code: loginResult.code,
    message: loginResult.message || '服务器返回异常'
  }, { blockRetry: true });
}

//上报运动记录
function submitSportRecordsForBothSides(startTimeISO) {
  const promises = ['left', 'right'].map(side => {
    const st = state[side];
    if (!st?.userId) {
      console.log(`[addRecord] ${side}: userId 为空，跳过上报。`);
      return Promise.resolve({ skipped: true, side });
    }
    return addSportRecord({
      side,
      userId: st.userId,
      count: st.jumps,
      startTimeISO,
      tokenForSide: st.jwtToken || API.JWT_TOKEN || null
    });
  });
  // 返回 Promise，在调用处用 .then/.catch 等待完成
  return Promise.all(promises);
}

async function addSportRecord({ side, userId, count, startTimeISO, tokenForSide }) {
  const url = API.ADD_RECORD;

  // duration 单位为秒；若没配置 PLAY_DURATION，尝试根据 recording 时间计算
  let durationToSend = Math.round((CONFIG.GAME.PLAY_DURATION ?? 0) / 1000);
  if ((!CONFIG.GAME.PLAY_DURATION || CONFIG.GAME.PLAY_DURATION === 0) && state.recordingStartISO) {
    // 尝试从 recordingStartISO 计算时长（防止未设置 CONFIG）
    const startMs = Date.parse(state.recordingStartISO) || Date.now();
    const nowMs = Date.now();
    durationToSend = Math.max(0, Math.round((nowMs - startMs) / 1000));
  }

  // 准备 NDJSON 字符串（每帧一行 JSON）
  const frames = state.recordings[side] || [];
  const ndjson = frames.length ? frames.map(f => JSON.stringify(f)).join('\n') : '';

  // 构造 FormData
  const formData = new FormData();
  formData.append('sportType', 'rope_skipping'); // 按需求可替换为 jumping_jacks 等
  formData.append('count', String(count ?? 0));
  // API 接受 ISO 字符串或时间戳，这里传 ISO
  formData.append('startTime', startTimeISO || new Date().toISOString());
  formData.append('duration', String(durationToSend));

  // 同一局的多目会话 ID (多目未启动时为空)
  try {
    const sid = (window.mocapBridge && typeof window.mocapBridge.getSessionId === 'function')
      ? window.mocapBridge.getSessionId() : null;
    if (sid) formData.append('mocapSessionId', sid);
  } catch (e) { /* ignore */ }

  // poseDataFile 必填：若没有帧，仍上传一个空文件（服务端若要求非空，可按需修改）
  const filenameSafe = `pose_${side}_${(state.recordingStartISO || new Date().toISOString()).replace(/[:.]/g,'-')}.ndjson`;
  const poseBlob = new Blob([ndjson], { type: 'application/x-ndjson' });
  formData.append('poseDataFile', poseBlob, filenameSafe);

  // 准备 headers（不要手动设置 Content-Type，否则 boundary 会丢失）
  const headers = {};
  const token = tokenForSide || null;
  if (token) headers['Authorization'] = `Bearer ${token}`;
  else console.warn('[addRecord] 未设置 JWT，将不带 Authorization 头。');

  try {
    console.log(`[addRecord] 上传 ${side} poseData (${frames.length} frames) -> ${url}`);

    const resp = await fetch(url, {
      method: 'POST',
      headers, // 只携带 Authorization（若有），FormData 会自动设置 Content-Type
      body: formData,
      // keepalive 可在页面卸载时尝试完成，但对大文件无效且浏览器对长度有限制
      // keepalive: true
    });

    const json = await resp.json().catch(() => ({}));
    const ok = resp.ok && (json?.code === 201 || json?.success === true || json?.code === 200);

    console.log(`[addRecord] ${side} status=${resp.status}`, json);

    // 通知宿主（Flutter / 上层容器） —— 保持原来消息结构
    window.parent.postMessage(JSON.stringify({
      type: 'sportRecord',
      side,
      request: {
        userId,
        sportType: 'rope_skipping',
        count,
        startTime: startTimeISO,
        duration: durationToSend,
        poseFile: filenameSafe,
        framesSent: frames.length
      },
      response: json,
      httpStatus: resp.status,
      success: ok
    }), '*');

    // 若上传成功，清空该侧记录以释放内存
    if (ok) {
      state.recordings[side] = [];
      console.log(`[addRecord] ${side} recordings cleared after successful upload.`);
    } else {
      console.warn(`[addRecord] ${side} upload returned non-OK response. recordings kept for retry.`);
    }

    return json;
  } catch (err) {
    console.error(`[addRecord] ${side} 调用失败:`, { url, err, payload: { userId, count, startTimeISO }});
    // 通知宿主上传失败（便于宿主端重试或提示）
    window.parent.postMessage(JSON.stringify({
      type: 'sportRecord',
      side,
      request: { userId, sportType: 'rope_skipping', count, startTime: startTimeISO },
      error: String(err),
      success: false
    }), '*');
    // 不清空 recordings（便于后续重试）
    return { code: 500, message: '网络连接失败', error: String(err) };
  }
}

state.recordings = { left: [], right: [] };   // 存放每一帧（内存中）
state.recording = false;                      // 是否正在记录
state.recordingStartISO = null;

function frameToSimpleObject(frame) {
  // frame.landmarks 是 [{x,y,z},...]（全局归一化）
  return {
    t: frame.t,            // timestamp (ms) 或 performance.now
    frameIndex: frame.frameIndex, // 可选 index
    landmarks: frame.landmarks    // array of coords
  };
}

function framesToNDJSON(frames) {
  return frames.map(f => JSON.stringify(frameToSimpleObject(f))).join('\n');
}

function framesToJSON(frames) {
  return JSON.stringify({
    meta: {
      startedAt: state.recordingStartISO,
      frameCount: frames.length,
      fpsApprox: frames.length / ((frames.length ? (frames[frames.length-1].t - frames[0].t) : 1) / 1000)
    },
    frames: frames.map(frameToSimpleObject)
  }, null, 2);
}

function framesToCSV(frames) {
  // header：t,frameIndex, l0_x,l0_y,l0_z, l1_x,...
  if (frames.length === 0) return '';
  const lmCount = frames[0].landmarks.length;
  const headers = ['t','frameIndex'];
  for (let i=0; i<lmCount; i++) {
    headers.push(`l${i}_x`, `l${i}_y`, `l${i}_z`);
  }
  const lines = [headers.join(',')];
  for (const f of frames) {
    const row = [f.t, f.frameIndex];
    for (const lm of f.landmarks) row.push(lm.x, lm.y, lm.z);
    lines.push(row.join(','));
  }
  return lines.join('\n');
}

/* ======= 开始/停止记录的控制函数 ======= */
function startRecording() {
  state.recordings = { left: [], right: [] };
  state.recording = true;
  state.recordingStartISO = new Date().toISOString();
  console.log('[Recording] started at', state.recordingStartISO);
}

function stopRecordingAndSave() {
  // 停止记录（若尚未停止）
  state.recording = false;
  const startISO = state.recordingStartISO || new Date().toISOString();

  // 不触发本地下载，改为清理内存（如果 addSportRecord 已在上传成功时清理，则此处只是保险）
  ['left','right'].forEach(side => {
    const frames = state.recordings[side] || [];
    if (!frames || frames.length === 0) {
      console.log(`[Recording] ${side} no frames or already uploaded, skip clear.`);
    } else {
      // 若 recordings 仍然存在（上传失败或未触发上传），一并清理以避免内存泄露
      console.log(`[Recording] ${side} clearing ${frames.length} frames from memory.`);
      state.recordings[side] = [];
    }
  });

  // 重置 recording 相关元数据
  state.recordingStartISO = null;
  console.log('[Recording] stopped and cleared at', new Date().toISOString());
}

/**
 * [新增] 内部辅助函数：记录一次跳跃并捕获脚踝坐标
 * @param {object} st - state.left 或 state.right
 * @param {string} side - 'left' 或 'right'
 */
function _recordJump(st, side) {
  if (!st.pose || st.pose.length < 29) { // MediaPipe 姿势有 33 个点，脚踝是 27 和 28
    console.warn(`[${side}] _recordJump: 姿势数据不完整，无法捕获脚踝`);
    st.jumps++; // 仍然计数，但发出警告
    return;
  }

  const leftAnkle = st.pose[27];  // left_ankle
  const rightAnkle = st.pose[28]; // right_ankle

  // Y 坐标越大，越*低*（越靠近屏幕底部）
  const lowerAnkle = (leftAnkle.y >= rightAnkle.y) ? leftAnkle : rightAnkle;

  st.lastJumpAnkle.x = lowerAnkle.x;
  st.lastJumpAnkle.y = lowerAnkle.y;
  st.jumps++; // 增加计数

  console.log(`[${side}] Jump counted! Total: ${st.jumps}. Ankle at (${lowerAnkle.x.toFixed(3)}, ${lowerAnkle.y.toFixed(3)})`);
}

//传输数据给flutter部分
setInterval(() => {
  const msg = {
    hasPerson1:    state.left.hasPerson,
    isPrepared1:   state.left.isPrepared,
    isLocked1:     state.left.isLocked,
    jumpCount1:    state.left.jumps,
    jump1AnkleX:   state.left.lastJumpAnkle.x,
    jump1AnkleY:   state.left.lastJumpAnkle.y,

    hasPerson2:    state.right.hasPerson,
    isPrepared2:   state.right.isPrepared,
    isLocked2:     state.right.isLocked,
    jumpCount2:    state.right.jumps,
    jump2AnkleX:   state.right.lastJumpAnkle.x,
    jump2AnkleY:   state.right.lastJumpAnkle.y,

    gameStarting:      state.gameStarting,
    phaseStartTimestamp: state.phaseStartTime,
    gameEnded:         state.gameEnded,
    gameResult:        state.gameResult,
    phase:             state.phase,

    username1: state.left.username,
    username2: state.right.username,
    userId1:   state.left.userId,
    userId2:   state.right.userId,
  };
  window.parent.postMessage(JSON.stringify(msg), '*');
  // 仅把原摄像头计数同步给本地多目浮窗做对比，不进入多目采集数据，也不上传。
  if (window.mocapPanel && typeof window.mocapPanel.setOriginalCounts === 'function') {
    window.mocapPanel.setOriginalCounts([state.left.jumps, state.right.jumps]);
  }
}, 200);

// window.addEventListener('message', (event) => {
//   try {
//     // 支持宿主发送字符串或对象
//     const data = (typeof event.data === 'string') ? JSON.parse(event.data) : event.data;

//     // 当前 ROI 信息（实时读取 CONFIG）
//     const roiLeft  = CONFIG.ROI.LEFT;
//     const roiRight = CONFIG.ROI.RIGHT;

//     // 左侧面板
//     const leftPanel = document.getElementById('leftDebugPanel');
//     if (leftPanel) {
//       leftPanel.innerHTML = `
//         <strong>👤 人物1</strong><br>
//         是否检测到：${data.hasPerson1}<br>
//         是否准备好：${data.isPrepared1}<br>
//         是否锁定：${data.isLocked1}<br>
//         跳跃计数：${data.jumpCount1}<br>
//         <hr>
//         <strong>📐 当前 ROI（Left）</strong><br>
//         left: ${roiLeft.left}, top: ${roiLeft.top}, right: ${roiLeft.right}, bottom: ${roiLeft.bottom}<br>
//         color: ${roiLeft.color}<br>
//       `;
//     }

//     // 右侧面板
//     const rightPanel = document.getElementById('rightDebugPanel');
//     if (rightPanel) {
//       rightPanel.innerHTML = `
//         <strong>👤 人物2</strong><br>
//         是否检测到：${data.hasPerson2}<br>
//         是否准备好：${data.isPrepared2}<br>
//         是否锁定：${data.isLocked2}<br>
//         跳跃计数：${data.jumpCount2}<br>
//         <hr>
//         <strong>🎮 游戏状态</strong><br>
//         当前阶段：${state.phase}<br>
//         倒计时开始（注册完成）：${data.gameStarting}<br>
//         是否结束（结算）：${data.gameEnded}<br>
//         结算结果：${data.gameResult}<br>
//         <hr>
//         <strong>📐 当前 ROI（Right）</strong><br>
//         left: ${roiRight.left}, top: ${roiRight.top}, right: ${roiRight.right}, bottom: ${roiRight.bottom}<br>
//         color: ${roiRight.color}<br>
//         <hr>
//         <strong>⚙️ 当前配置</strong><br>
//         玩家动画时长：${CONFIG.GAME.PLAYER_ANIMATION_DURATION} ms<br>
//         准备倒计时：${CONFIG.GAME.GAME_ANIMATION_DURATION} ms<br>
//         游戏时长：${CONFIG.GAME.PLAY_DURATION} ms<br>
//         缓冲时长：${CONFIG.GAME.BUFFER_DURATION} ms<br>
//         结算倒计时：${CONFIG.GAME.SETTLEMENT_COUNTDOWN} ms<br>
//       `;
//     }
//   } catch (e) {
//     console.warn('调试信息解析失败或渲染失败', e);
//   }
// });

function getFacePromptText(side) {
  const st = state[side];
  if (!st || state.phase !== 'registration' || !st.pose) return null;
  if (st.matchHint) return '人脸识别成功';
  if (st.facePromptMessage) return st.facePromptMessage;
  if (st.facePromptStarted) return '正在进行人脸识别，请保持举手';
  return null;
}

function updateFaceHint(side) {
  const el = document.getElementById(side === 'left' ? 'faceHintLeft' : 'faceHintRight');
  if (!el) return;
  const text = getFacePromptText(side);
  if (!text) {
    el.style.display = 'none';
    return;
  }
  el.textContent = text;
  el.style.display = 'block';
}

function drawUI() {
  updateFaceHint('left');
  updateFaceHint('right');
  // 1. 绘制主 Canvas (保持不变)
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(frameCanvas, 0, 0);
  
  // 绘制主界面 ROI 框 (保持不变)
  [CONFIG.ROI.LEFT, CONFIG.ROI.RIGHT].forEach(roi => {
    ctx.strokeStyle = roi.color;
    ctx.lineWidth = 4;
    ctx.strokeRect(
      canvas.width * roi.left, 
      0,
      canvas.width * (roi.right - roi.left),
      canvas.height
    );
  });

  ['left', 'right'].forEach(side => {
    const text = getFacePromptText(side);
    if (!text) return;
    const roi = CONFIG.ROI[mapSideToRoiKey(side)];
    const fontSize = 16;
    ctx.font = `bold ${fontSize}px "Microsoft YaHei", "PingFang SC", sans-serif`;
    ctx.textBaseline = 'alphabetic';
    const maxW = canvas.width * (roi.right - roi.left) - 16;
    const tw = ctx.measureText(text).width;
    const x = canvas.width * roi.left + 8;
    const y = canvas.height - 14;
    ctx.fillStyle = 'rgba(0, 0, 0, 0.65)';
    ctx.fillRect(x - 6, y - fontSize - 6, Math.min(tw + 12, maxW + 12), fontSize + 12);
    ctx.fillStyle = '#00FF99';
    ctx.fillText(text, x, y, maxW);
  });

  // ============================================================
  // [修改] 绘制右上角 Debug 小窗口
  // ============================================================
  if (debugCtx && video) {
    // 1. 保存绘图状态
    debugCtx.save();

    // 2. 镜像翻转
    debugCtx.translate(debugCanvas.width, 0);
    debugCtx.scale(-1, 1);

    // 3. 绘制视频背景
    debugCtx.clearRect(0, 0, debugCanvas.width, debugCanvas.height);
    debugCtx.drawImage(frameCanvas, 0, 0, debugCanvas.width, debugCanvas.height);

    // 4. 遍历左右侧
    ['left', 'right'].forEach(side => {
      const st = state[side];
      
      // --- A. 绘制骨架 (保持不变) ---
      if (st.pose) {
        const debugDrawer = new mpTasks.DrawingUtils(debugCtx);
        debugDrawer.drawConnectors(st.pose, mpTasks.PoseLandmarker.POSE_CONNECTIONS, { 
            color: '#00FF00', 
            lineWidth: 1 
        });
        debugDrawer.drawLandmarks(st.pose, { 
            color: '#FF0000', 
            radius: 1 
        });
      }

      // --- B. [修改] 绘制波峰(Peak) 和 波谷(Trough) ---
      // 仅在 playing 阶段且有人时绘制
      if (st.pose && state.phase === 'playing') {
          
          const roiKey = mapSideToRoiKey(side);
          const roi = CONFIG.ROI[roiKey];

          if (roi) {
            const xStart = roi.left * debugCanvas.width;
            const xEnd = roi.right * debugCanvas.width;

            // 1. 绘制波峰 (Peak) - 只要有历史值就一直画
            if (st.visualPeakY !== null) {
                const peakY = st.visualPeakY * debugCanvas.height;
                
                debugCtx.beginPath();
                debugCtx.moveTo(xStart, peakY);
                debugCtx.lineTo(xEnd, peakY);
                debugCtx.strokeStyle = '#FF00FF'; // Magenta
                debugCtx.lineWidth = 2;
                debugCtx.setLineDash([]); 
                debugCtx.stroke();
            }

            // 2. 绘制波谷 (Trough) - 只要有历史值就一直画
            if (st.visualTroughY !== null) {
                const troughY = st.visualTroughY * debugCanvas.height;

                debugCtx.beginPath();
                debugCtx.moveTo(xStart, troughY);
                debugCtx.lineTo(xEnd, troughY);
                debugCtx.strokeStyle = '#00FFFF'; // Cyan
                debugCtx.lineWidth = 2;
                debugCtx.setLineDash([]); 
                debugCtx.stroke();
            }

            // 3. 绘制当前实时重心 (保持不变)
            const currentY = getBodyCenter(st.pose) * debugCanvas.height;
            debugCtx.beginPath();
            debugCtx.arc((xStart + xEnd)/2, currentY, 4, 0, 2 * Math.PI);
            debugCtx.fillStyle = '#FFFF00';
            debugCtx.fill();
          }
      }
    });

    debugCtx.restore();
    
    // 6. 绘制错误文字
    if (state.left.visibilityError || state.right.visibilityError) {
         debugCtx.fillStyle = 'red';
         debugCtx.font = '12px Arial';
         debugCtx.fillText("无有效姿态", 10, 20); 
    }
  }
}

import * as mpTasks from '/assets/mediapipe/vision_bundle.mjs';

// 配置参数
const CONFIG = {
  ROI: {
  LEFT: { left: 0.00, top: 0, right: 0.00, bottom: 1, color: '#FF0000' },
  RIGHT: { left: 0.00, top: 0, right: 0.00, bottom: 1, color: '#0000FF' }
 },
  MODEL: 'lite', // 统一使用Lite模型
  TRACKING: {
    MIN_DETECTION_CONFIDENCE: 0.7,
    MIN_TRACKING_CONFIDENCE: 0.6
  },
  GAME: {
    PLAYER_ANIMATION_DURATION: undefined,
    GAME_ANIMATION_DURATION: undefined,
    PLAY_DURATION: undefined,
    BUFFER_DURATION: undefined,
    SETTLEMENT_COUNTDOWN: undefined,
  },
  MIRROR_INPUT: true
};

const mapSideToRoiKey = (side) =>
  CONFIG.MIRROR_INPUT ? (side === 'left' ? 'RIGHT' : 'LEFT') : side.toUpperCase();

const API = {
  FACE_EXTRACT: 'http://10.1.20.203:9000/extract',     
  FACE_LOGIN:   'http://10.1.20.203:15005/auth/login/face',
  FACE_LOGIN_CLIENT: 'http://10.1.20.203:15005/auth/login/face/clientside',
  ADD_RECORD:   'http://10.1.20.203:15005/api/add',     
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
let poseRight = null;
let offLeft = null, offRight = null;
let offCtxL = null, offCtxR = null;
let lastTimestamp = 0;

let debugCanvas = null;
let debugCtx = null;

function deepCopy(obj) {
  return JSON.parse(JSON.stringify(obj));
}

function recreateOffscreenCanvases() {
  if (!video) return;
  const make = (roi) => {
    const c = document.createElement('canvas');
    const w = Math.max(1, Math.round(video.videoWidth  * (roi.right - roi.left)));
    const h = Math.max(1, Math.round(video.videoHeight * (roi.bottom - roi.top)));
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


function updateGameConfig(jsonStringConfig) {
 console.log('⚙️ 收到外部配置原始字符串：', jsonStringConfig);
 try {
  const externalConfig = JSON.parse(jsonStringConfig); // 解析 JSON 字符串

  CONFIG.GAME.PLAYER_ANIMATION_DURATION = externalConfig.playerAnimationDuration ?? CONFIG.GAME.PLAYER_ANIMATION_DURATION;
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

  console.log('⚙️ CONFIG 更新后：', CONFIG);
 } catch (e) {
  console.error('❌ 解析外部配置失败：', e, '接收到的字符串：', jsonStringConfig);
 }
}


window.updateGameConfig = updateGameConfig; // This makes it globally accessible

// 初始化
window.initPoseEstimator = async function (videoElement, canvasElement) {
  try {
    const vision = await mpTasks.FilesetResolver.forVisionTasks('./assets/wasm');

    // 创建两个Lite实例
    [poseLeft, poseRight] = await Promise.all([
      createPoseInstance(vision),
      createPoseInstance(vision)
    ]);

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
                
                // [关键修复] 隐藏窗口时，顺便把全屏按钮也隐藏
                if (fullscreenBtn) {
                    fullscreenBtn.style.display = 'none';
                }
            }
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
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;

      // 根据 CONFIG.ROI 创建离屏 canvas（使用统一函数）
      recreateOffscreenCanvases();

      // 启动循环
      requestAnimationFrame(processFrame);

    };

    video.readyState >= 2 ? init()
      : video.addEventListener('loadeddata', init, { once: true });

  } catch (e) {
    console.error('初始化失败:', e);
  }
};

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
  if (!poseLeft || !poseRight || !video) return;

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
  const x = canvas.width * roi.left;
  const y = canvas.height * roi.top;
  const width = canvas.width * (roi.right - roi.left);
  const height = canvas.height * (roi.bottom - roi.top);

    if (width <= 0 || height <= 0) {
    return;
  }

  // 裁剪区域：将视频的 ROI 部分绘制到离屏 Canvas
  offCtx.drawImage(video, x, y, width, height, 0, 0, offCanvas.width, offCanvas.height);

  // VIDEO模式检测
  const result = await (side === 'left' ? poseLeft : poseRight)
    .detectForVideo(offCanvas, timestamp);

   if (result.landmarks.length > 0  && isValidPose(result.landmarks[0])) {
    updateState(side, result.landmarks[0], x, y);
  }else {
    state[side].pose = null;
  }
}


function isValidPose(landmarks) {
  // --- 1. 大小过滤 (Size Filter) ---
  // 防止捕捉背景小人，保证计算精度
  // 计算躯干高度 (肩膀中点到臀部中点)
  const yShoulder = (landmarks[11].y + landmarks[12].y) / 2;
  const yHip = (landmarks[23].y + landmarks[24].y) / 2;
  const bodyHeight = Math.abs(yHip - yShoulder);

  // 假设阈值是 0.15 (根据实际场景调整)
  if (bodyHeight < 0.15) {
      // console.log("过滤：目标太小");
      return false; 
  }

  // --- 2. 置信度过滤 (Confidence Filter) ---
  // 保证关键点数据可靠

  if (landmarks[23].visibility < 0.9 || landmarks[24].visibility < 0.9) {
      // console.log("过滤：臀部不清");
      return false;
  }

  // --- 3. (可选) 几何逻辑过滤 ---
  // 比如头必须在臀部上面
  const yNose = landmarks[0].y;
  if (yNose > yHip) {
      // console.log("过滤：倒立或误检");
      return false;
  }

  return true;
}


function updateState(side, landmarks, offsetX, offsetY) {
  const st = state[side];

  // 选择对应的离屏 canvas（修复 bug）
  const off = side === 'left' ? offLeft : offRight;

  // 坐标转换：将局部 offCanvas 的归一化坐标映射到全画布归一化坐标
  const converted = landmarks.map(pt => ({
    x: (pt.x * off.width + offsetX) / canvas.width,      // 全局归一化 x
    y: (pt.y * off.height + offsetY) / canvas.height,    // 全局归一化 y（**关键**）
    z: pt.z,
    visibility: pt.visibility
  }));

  // 平滑处理（保持原逻辑）
  st.pose = st.pose ? converted.map((lm, i) => ({
    x: lm.x * 0.3 + st.pose[i].x * 0.7,
    y: lm.y * 0.3 + st.pose[i].y * 0.7,
    z: lm.z * 0.3 + st.pose[i].z * 0.7,
    visibility: lm.visibility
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
  // (与 isValidPose 的逻辑保持一致)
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

  const jumpHeightThreshold = bodyHeight * 0.025; // 最小跳跃高度阈值 (基于身体高度的%)
  
  // [修复2] 名字改为 Debounce (防抖)，这更符合其真实意图
  // 用于防止一次跳跃被（因抖动）计为两次，而不是限制最大速度
  const MIN_JUMP_DEBOUNCE_MS = 200; 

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
      st.hasPerson = true;  // 【强制设为 true】实现你的方案
      st.isPrepared = true; // 【强制设为 true】
      return; // 直接跳过后续检测，保持这个状态直到游戏开始
    }

    // --- 以下是未锁定的常规检测逻辑 ---
    
    // 实时检测人是否在
    st.hasPerson = !!st.pose; 

    if (!st.hasPerson) {
      st.isPrepared = false;
      st.prepareStartTime = null;
      return; 
    }

    // 检测举手逻辑
    const [lWrist, rWrist] = [st.pose[15], st.pose[16]];
    const [lShoulder, rShoulder] = [st.pose[11], st.pose[12]];
    const isHandRaised = rShoulder.y > rWrist.y;

    if (isHandRaised) {
      st.isPrepared = true; 
      if (!st.prepareStartTime) {
        st.prepareStartTime = timestamp; 
      }
      if (timestamp - st.prepareStartTime >= CONFIG.GAME.PLAYER_ANIMATION_DURATION) {
        st.isLocked = true; 
        st.hasPerson = true;  // 锁定瞬间确保为 true
        st.isPrepared = true; // 锁定瞬间确保为 true
        
        initBaseline(st, side);
        console.log(`玩家 '${side}' 已锁定!`);
        triggerFaceRecognition(side);
      }
    } else {
      st.isPrepared = false;
      st.prepareStartTime = null;
    }
  });

  // 根据所有玩家的组合状态，管理全局游戏进程（倒计时）
  
  const left = state.left;
  const right = state.right;

  // 计算当前已锁定和正在准备的玩家数量
  const lockedCount = (left.isLocked ? 1 : 0) + (right.isLocked ? 1 : 0);
  // 注意：这里只计算“正在准备且未锁定”的人
  const preparingCount = ((left.isPrepared && !left.isLocked) ? 1 : 0) + ((right.isPrepared && !right.isLocked) ? 1 : 0);

  // 规则3.■：如果倒计时正在进行，但有其他玩家开始准备（举手），则立刻停止倒计时
  if (state.gameStarting && preparingCount > 0) {
    // console.log("检测到有新玩家正在准备，已暂停倒计时！");
    state.gameStarting = false; 
    state.countdownStart = null;
  }

  // 规则3：当有玩家锁定，且【无人】正在准备时，启动或重启5秒倒计时
  if (lockedCount > 0 && preparingCount === 0 && !state.gameStarting) {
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
    if (elapsed >= CONFIG.GAME.GAME_ANIMATION_DURATION) {
      // console.log("倒计时结束，进入游戏阶段！");
      state.phase = 'playing';
      state.phaseStartTime = timestamp;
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
      st.hasPerson = false;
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

      window.parent.postMessage(JSON.stringify({ type: 'faceClear', side }), '*');
    });
  }
}

/**
 * 纯人脸登录功能（与特征提取完全解耦）
 * @param {Array} faceFeature - 人脸特征数组(从其他接口获得)
 * @returns {Promise<Object>} - 返回接口原始响应
 */
async function faceLogin(faceFeature) {
  
  if (!Array.isArray(faceFeature) || faceFeature.length === 0) {
    return { code: 400, message: "无效的人脸特征数据" };
  }

  const tryLogin = async (url) => {
    const resp = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ faceFeature })
    });
    const json = await resp.json().catch(() => ({}));
    return { resp, json };
  };

  // 1) 先尝试正式登录（匹配现有用户）
  try {
    let { json } = await tryLogin(API.FACE_LOGIN);
    const data = json?.data ?? json;
    const matched =
      json?.code === 200 &&
      (!!data?.userId || !!data?.userID || !!data?.id || !!data?.userInfo?.userId);

    if (matched) return json;

    // 2) 未匹配到 -> 游客自动注册并登录
    ({ json } = await tryLogin(API.FACE_LOGIN_CLIENT));
    return json;
  } catch (err1) {
    console.warn("[faceLogin] 正式登录异常，尝试游客登录：", err1);
    try {
      const { json } = await tryLogin(API.FACE_LOGIN_CLIENT);
      return json;
    } catch (err2) {
      console.error("[faceLogin] 游客登录也失败：", err2);
      return { code: 500, message: "网络连接失败" };
    }
  }
}
/**
 * side: 'left' 或 'right'
 * 你可以根据 side 去从离屏 Canvas 上裁剪对应区域的 JPEG，再发给后端识别
 */
function triggerFaceRecognition(side) {
  // 1) 先裁剪 ROI
  const roi = CONFIG.ROI[mapSideToRoiKey(side)];
  const sx = video.videoWidth  * roi.left;
  const sy = video.videoHeight * roi.top;
  const sw = video.videoWidth  * (roi.right - roi.left);
  const sh = video.videoHeight * (roi.bottom - roi.top);

  if (sw <= 0 || sh <= 0) {
    console.warn(`[${side}] ROI 尺寸无效，跳过人脸识别`, roi);
    return;
  }

  const temp = document.createElement('canvas');
  temp.width = sw;
  temp.height = sh;
  const tctx = temp.getContext('2d');
  tctx.drawImage(video, sx, sy, sw, sh, 0, 0, sw, sh);

  const faceImage = temp.toDataURL('image/jpeg', 0.8);

  const url = API.FACE_EXTRACT;
  fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ side, image: faceImage })
  })
  .then(r => r.json())
  .then(res => {
    console.log(`人脸识别 (${side}) 返回：`, res);

    const embedding = res?.data?.embedding ?? res?.embedding ?? null;
    if (!Array.isArray(embedding) || embedding.length === 0) {
      console.warn(`[${side}] 提取服务未返回有效 embedding:`, res);
      return; // 直接结束；也可以在这里安排下一次尝试
    }

    return faceLogin(embedding);
  })
  .then(loginResult => {
    if (!loginResult) return; // 上一步就失败了

    console.log("登录结果:", loginResult);
    const data = loginResult?.data ?? loginResult;

    if (loginResult?.code && loginResult.code !== 200) {
      console.warn(`[${side}] 登录失败 code=${loginResult.code} msg=${loginResult.message}`);
      return;
    }

    const st = state[side];
    const userInfo = data?.userInfo ?? data;     // 兼容游客返回(data.userInfo)与正式返回(data)
    st.userId   = userInfo?.userId   ?? userInfo?.userID ?? userInfo?.id ?? null;
    st.username = userInfo?.username ?? userInfo?.realname ?? st.userId ?? null;
    st.jwtToken = data?.token ?? null;           // token 在 data.token
    const isGuest = userInfo?.isGuest ?? false;

    // 发给 Flutter
    window.parent.postMessage(JSON.stringify({
      type: 'faceLogin',
      side,
      userId:   st.userId,
      username: st.username,
      isGuest
    }), '*');
  })
  .catch(err => {
    console.error(`[${side}] 人脸识别接口调用失败:`, { url, err });

    const st = state[side];
    if (st?.isLocked) {
      setTimeout(() => {
        if (st.isLocked) triggerFaceRecognition(side);
      }, 1500);
    }
  });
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

    username1: state.left.username,
    username2: state.right.username,
    userId1:   state.left.userId,
    userId2:   state.right.userId,
  };
  window.parent.postMessage(JSON.stringify(msg), '*');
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

function drawUI() {
  // 1. 绘制主 Canvas (保持不变)
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(video, 0, 0);
  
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

  // ============================================================
  // [修改] 绘制右上角 Debug 小窗口
  // ============================================================
  if (debugCtx && video) {
    // 【修复点 1】定义 dWidth 和 dHeight
    const dWidth = debugCanvas.width;
    const dHeight = debugCanvas.height;

    // 1. 保存绘图状态
    debugCtx.save();

    // 2. 镜像翻转
    debugCtx.translate(dWidth, 0); // 使用 dWidth
    debugCtx.scale(-1, 1);

    // 3. 绘制视频背景
    debugCtx.clearRect(0, 0, dWidth, dHeight); // 使用变量
    debugCtx.drawImage(video, 0, 0, dWidth, dHeight); // 使用变量

    // 4. 遍历左右侧
    ['left', 'right'].forEach(side => {
      const st = state[side];
      
      // --- A. 绘制骨架 ---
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
      
        // --- A. 绘制核心点置信度 ---
        const keyPoints = [11, 12, 23, 24, 27, 28];
        
        debugCtx.fillStyle = '#FFFF00'; 
        debugCtx.font = '10px Arial';

        keyPoints.forEach(index => {
            const point = st.pose[index];
            if (point) {
                const score = (point.visibility || 0).toFixed(2);
                
                // 【修复点 2】现在 dWidth 和 dHeight 有定义了，不会报错
                const x = point.x * dWidth;
                const y = point.y * dHeight;

                debugCtx.save();
                debugCtx.translate(x, y); 
                debugCtx.scale(-1, 1);    
                debugCtx.fillText(score, 5, -5); 
                debugCtx.restore();
            }
        });
      }

      // --- B. 绘制波峰(Peak) 和 波谷(Trough) ---
      if (st.pose && state.phase === 'playing') {
          
          const roiKey = mapSideToRoiKey(side);
          const roi = CONFIG.ROI[roiKey];

          if (roi) {
            // 【建议】这里也统一使用 dWidth 变量
            const xStart = roi.left * dWidth;
            const xEnd = roi.right * dWidth;

            // 1. 绘制波峰 (Peak)
            if (st.visualPeakY !== null) {
                const peakY = st.visualPeakY * dHeight; // 使用 dHeight
                
                debugCtx.beginPath();
                debugCtx.moveTo(xStart, peakY);
                debugCtx.lineTo(xEnd, peakY);
                debugCtx.strokeStyle = '#FF00FF'; 
                debugCtx.lineWidth = 2;
                debugCtx.setLineDash([]); 
                debugCtx.stroke();
            }

            // 2. 绘制波谷 (Trough)
            if (st.visualTroughY !== null) {
                const troughY = st.visualTroughY * dHeight; // 使用 dHeight

                debugCtx.beginPath();
                debugCtx.moveTo(xStart, troughY);
                debugCtx.lineTo(xEnd, troughY);
                debugCtx.strokeStyle = '#00FFFF'; 
                debugCtx.lineWidth = 2;
                debugCtx.setLineDash([]); 
                debugCtx.stroke();
            }

            // 3. 绘制当前实时重心
            const currentY = getBodyCenter(st.pose) * dHeight; // 使用 dHeight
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
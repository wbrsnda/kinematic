/**
 * mocap_bridge.js - 多目动捕前端桥接器
 * --------------------------------------------------------------------------
 * 职责:
 *   - 连接到多目动捕系统 (WebSocket Server)
 *   - 控制会话生命周期 (startSession / stopSession)
 *   - 累积接收到的骨架帧数据到内存缓冲
 *   - 提供实时帧回调 (供浮窗渲染)
 *   - 暴露状态查询接口
 *
 * 协议(草案,等真实协议就绪后由适配器替换):
 *   客户端 → 服务端:
 *     { "cmd": "start", "sessionId": "<uuid>" }
 *     { "cmd": "stop",  "sessionId": "<uuid>" }
 *     { "cmd": "heartbeat" }
 *
 *   服务端 → 客户端:
 *     { "type": "welcome", "msg": "..." }
 *     { "type": "ack", "cmd": "start"|"stop", "ok": true, ... }
 *     { "type": "frame", "sessionId": "...", "frameId": N, "ts": ..., "actors": [...] }
 *     { "type": "heartbeat", "ts": ... }
 *     { "type": "error", "code": "...", "msg": "..." }
 *
 * 用法:
 *   // 开始会话
 *   const sessionId = window.mocapBridge.startSession();
 *
 *   // 注册实时帧回调(给浮窗用)
 *   window.mocapBridge.onFrame((frame) => { ... });
 *
 *   // 注册状态变化回调
 *   window.mocapBridge.onStatusChange((status) => { ... });
 *
 *   // 结束会话
 *   await window.mocapBridge.stopSession();
 *
 *   // 获取累积的 ndjson(供后续上传后端用)
 *   const ndjson = window.mocapBridge.getAccumulatedNDJSON();
 *
 * URL 参数:
 *   ?mocap=ws://other-server:port  自定义多目 WS 地址
 *   ?mocap-debug=1                 启用 console 周期输出状态
 */

(function () {
  'use strict';

  // ==========================================================================
  // 配置
  // ==========================================================================
  const DEFAULT_MOCAP_WS_URL = 'ws://localhost:9100';  // relay_server WS 端口
  const RECONNECT_DELAY_MS = 2000;          // 断线重连延迟
  const HEARTBEAT_INTERVAL_MS = 10000;      // 心跳间隔
  const STATUS_EMIT_THROTTLE_MS = 100;      // status 推送节流(避免每帧都触发)

  // 错误处理配置 (v2 方案)
  const START_TIMEOUT_MS = 2000;            // Start 超时 (WS 必须在 2s 内 connected)
  const STOP_TIMEOUT_MS = 2000;             // Stop 超时 (改自原 200ms)
  const COLLECTION_TIMEOUT_DEFAULT_MS = 130000; // 采集时长上限 (跳绳最长 120s + 5s 缓冲; 原为 95s/90s/75s/60s)
  const NO_FRAME_TIMEOUT_MS = 5000;         // 连续 N 秒无有效帧 → soft warning
  const NO_FRAME_CHECK_INTERVAL_MS = 2000;  // 长时无帧检测间隔 (每 2 秒检查一次)

  // URL 参数解析
  const urlParams = new URLSearchParams(location.search);
  const MOCAP_WS_URL = urlParams.get('mocap') || DEFAULT_MOCAP_WS_URL;
  const DEBUG_ENABLED = urlParams.get('mocap-debug') === '1';
  // 采集上限可用 ?mocap-max=秒 覆盖 (仅方便测试, 不传就是默认 95s)
  const _capSec = parseInt(urlParams.get('mocap-max'), 10);
  const COLLECTION_TIMEOUT_MS = (Number.isFinite(_capSec) && _capSec > 0) ? _capSec * 1000 : COLLECTION_TIMEOUT_DEFAULT_MS;

  // ==========================================================================
  // 内部状态
  // ==========================================================================
  const state = {
    sessionId: null,         // 当前会话 ID
    ws: null,                 // WebSocket 实例
    isActive: false,          // 是否处于采集中(start 后 / stop 前)
    isConnected: false,       // WS 是否连着
    frames: [],               // 累积缓冲,每元素是 JSON.stringify 后的字符串
    bytesUsed: 0,             // 缓冲大约字节数
    framesReceived: 0,        // 总共收到的帧数(过滤前的)
    framesAccumulated: 0,     // 累积到缓冲的帧数(过滤后的)
    lastError: null,
    lastValidFrameAt: 0,      // 上次有效帧时间戳 (用于长时无帧检测)
    startedAt: null,
    stoppedAt: null,
    stoppedReason: null,      // 本次会话结束原因(便于日志排查): manual / auto-cap / ws-closed ...
    url: MOCAP_WS_URL,
    // 数据完整性 (v2 改进)
    gaps: [],                  // 断点记录: [{start, end, durationMs, reason, type}]
    // 重连 (v2 改进)
    reconnectAttempt: 0,      // 当前重连次数
    maxReconnectAttempts: 2,  // 最多重连 2 次
    reconnectDelays: [0, 2000], // [立即, 等 2s]
    reconnectTimer: null,
    // 错误处理定时器句柄
    startTimeoutTimer: null,
    collectionTimer: null,
    noFrameCheckTimer: null,
    // 事件订阅
    frameListeners: [],
    statusListeners: [],
    // 节流
    lastStatusEmit: 0
  };

  // ==========================================================================
  // 工具函数
  // ==========================================================================

  /**
   * 生成 UUID v4
   * 优先用 crypto.randomUUID(),降级到手工实现
   */
  function generateUUID() {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
    // Fallback
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (c) {
      const r = (Math.random() * 16) | 0;
      const v = c === 'x' ? r : (r & 0x8) | 0x4;
      return v.toString(16);
    });
  }

  function log(level, ...args) {
    const prefix = '[mocap]';
    if (level === 'error') console.error(prefix, ...args);
    else if (level === 'warn') console.warn(prefix, ...args);
    else console.log(prefix, ...args);
  }

  /**
   * 触发状态变化回调(节流)
   */
  function emitStatus() {
    const now = Date.now();
    if (now - state.lastStatusEmit < STATUS_EMIT_THROTTLE_MS) return;
    state.lastStatusEmit = now;

    const snapshot = getStatus();
    state.statusListeners.forEach(cb => {
      try { cb(snapshot); } catch (e) { log('error', 'statusListener error:', e); }
    });
  }

  /**
   * 立即触发状态变化(不受节流限制,用于关键状态变化)
   */
  function emitStatusImmediate() {
    state.lastStatusEmit = Date.now();
    const snapshot = getStatus();
    state.statusListeners.forEach(cb => {
      try { cb(snapshot); } catch (e) { log('error', 'statusListener error:', e); }
    });
  }

  /**
   * 标记为离线 (WS 断开 OR 长时无帧 通用入口)
   * - 不重连
   * - 不自动 stop (让 endedPhase 自然结束)
   * - 缓冲保留
   */
  function setOffline(reason) {
    if (state.lastError === reason) return;  // 避免重复设同一 error
    state.lastError = reason;
    state.isConnected = false;
    log('warn', `⚠ 标记离线（注意: 采集未停止, 仍在累积）: ${reason}`);
    emitStatusImmediate();
  }

  /**
   * 尝试重连 (v2 改进)
   * 策略: 最多 2 次, 第 1 次立即, 第 2 次等 2s
   * 超过次数则放弃, 标记断点
   */
  function attemptReconnect() {
    if (state.reconnectAttempt >= state.maxReconnectAttempts) {
      // 已达最大重连次数, 放弃
      log('warn', `重连 ${state.maxReconnectAttempts} 次失败, 放弃重连`);
      const lastFrameAt = state.lastValidFrameAt || Date.now();
      state.gaps.push({
        type: 'reconnect_failed',
        start: lastFrameAt,
        end: Date.now(),
        durationMs: Date.now() - lastFrameAt,
        reason: `重连 ${state.maxReconnectAttempts} 次失败, 多目离线`
      });
      setOffline(`重连 ${state.maxReconnectAttempts} 次失败 - 多目离线`);
      emitStatusImmediate();
      return;
    }

    state.reconnectAttempt++;
    const delay = state.reconnectDelays[state.reconnectAttempt - 1];
    log('log', `Reconnect attempt ${state.reconnectAttempt}/${state.maxReconnectAttempts} in ${delay}ms`);

    if (state.reconnectTimer) {
      clearTimeout(state.reconnectTimer);
    }
    state.reconnectTimer = setTimeout(() => {
      state.reconnectTimer = null;
      if (!state.isActive) {
        log('log', 'Cancelled reconnect (session stopped)');
        return;
      }
      // 重新连接
      if (state.adapter) {
        log('log', `执行重连 ${state.reconnectAttempt}/${state.maxReconnectAttempts}`);
        state.adapter.connect();
      }
    }, delay);
  }

  /**
   * 触发帧回调
   */
  function emitFrame(frame) {
    state.frameListeners.forEach(cb => {
      try { cb(frame); } catch (e) { log('error', 'frameListener error:', e); }
    });
  }

  /**
   * 校验帧数据基本结构
   */
  function isValidFrame(msg) {
    return msg
      && msg.type === 'frame'
      && typeof msg.sessionId === 'string'
      && typeof msg.frameId === 'number'
      && Array.isArray(msg.actors);
  }

  // ==========================================================================
  // 公开状态对象(getter,返回快照)
  // ==========================================================================
  function getStatus() {
    const totalGapMs = state.gaps.reduce((sum, g) => sum + g.durationMs, 0);
    return {
      connected: state.isConnected,
      active: state.isActive,
      sessionId: state.sessionId,
      framesReceived: state.framesReceived,
      framesAccumulated: state.framesAccumulated,
      bytesUsed: state.bytesUsed,
      lastError: state.lastError,
      startedAt: state.startedAt,
      stoppedAt: state.stoppedAt,
    stoppedReason: state.stoppedReason,
      url: state.url,
      // 数据完整性指标 (v2 改进)
      gapCount: state.gaps.length,
      totalGapMs: totalGapMs,
      reconnectAttempt: state.reconnectAttempt
    };
  }

  // ==========================================================================
  // Adapter 层 (协议适配,目前实现为 WebSocket)
  // 真实协议就绪后,这里可以替换/扩展
  // ==========================================================================

  /**
   * 创建 WS Adapter 实例
   * @returns {object} adapter
   */
  function createWSAdapter() {
    let ws = null;
    const listeners = {
      open: [],
      close: [],
      message: [],
      error: []
    };

    return {
      listeners,

      connect() {
        log('log', `Connecting to ${state.url}...`);
        try {
          ws = new WebSocket(state.url);
        } catch (e) {
          log('error', 'WebSocket constructor failed:', e.message);
          setTimeout(() => this._fireError(e), 0);
          return;
        }

        ws.addEventListener('open', (ev) => {
          log('log', '✓ WebSocket connected');
          state.isConnected = true;
          state.lastError = null;
          // 重连成功后重置重连计数
          state.reconnectAttempt = 0;
          emitStatusImmediate();
          this._fire('open', ev);
        });

        ws.addEventListener('close', (ev) => {
          log('log', `✗ WebSocket closed (code=${ev.code}, reason=${ev.reason || 'none'})`);
          // 统一标记为离线 (WS 断开 OR 长时无帧)
          if (state.isActive) {
            // 跳绳中 → 尝试有限重连
            attemptReconnect();
          } else {
            // 已停止 → 不重连
            state.isConnected = false;
          }
          emitStatusImmediate();
          this._fire('close', ev);
        });

        ws.addEventListener('error', (ev) => {
          log('error', 'WebSocket error:', ev);
          state.lastError = 'WebSocket connection error';
          emitStatusImmediate();
          this._fire('error', ev);
        });

        ws.addEventListener('message', (ev) => {
          let msg;
          try {
            msg = JSON.parse(ev.data);
          } catch (e) {
            log('warn', 'Received non-JSON message:', ev.data?.toString?.().slice(0, 100));
            return;
          }
          this._fire('message', msg);
        });
      },

      send(cmd) {
        if (!ws || ws.readyState !== WebSocket.OPEN) {
          log('warn', 'Cannot send, WS not open. readyState=', ws?.readyState);
          return false;
        }
        try {
          ws.send(JSON.stringify(cmd));
          return true;
        } catch (e) {
          log('error', 'send failed:', e.message);
          return false;
        }
      },

      disconnect() {
        if (ws) {
          try { ws.close(1000, 'client_stop'); } catch (e) { /* ignore */ }
          ws = null;
        }
      },

      _fire(eventName, data) {
        (listeners[eventName] || []).forEach(cb => {
          try { cb(data); } catch (e) { log('error', `adapter ${eventName} listener error:`, e); }
        });
      },
      _fireError(err) {
        state.lastError = err.message || String(err);
        emitStatusImmediate();
      }
    };
  }

  // ==========================================================================
  // 协议处理 (依赖 Adapter 的事件)
  // ==========================================================================

  /**
   * 处理从服务端收到的消息
   */
  function handleServerMessage(msg) {
    if (!msg || typeof msg !== 'object') return;

    switch (msg.type) {
      case 'welcome':
        log('log', '◦ Server welcome:', msg.msg || '(no message)');
        break;

      case 'ack':
        if (msg.cmd === 'start') {
          log('log', `◦ Server ACK start: ok=${msg.ok}, sessionId=${msg.sessionId}`);
        } else if (msg.cmd === 'stop') {
          log('log', `◦ Server ACK stop: ok=${msg.ok}, framesSent=${msg.framesSent}`);
        }
        break;

      case 'frame':
        handleFrame(msg);
        break;

      case 'heartbeat':
        // 收到 server 心跳,无需处理
        break;

      case 'error':
        log('warn', 'Server error:', msg.code, msg.msg);
        state.lastError = `${msg.code}: ${msg.msg}`;
        emitStatus();
        break;

      default:
        log('warn', 'Unknown message type:', msg.type);
    }
  }

  /**
   * 处理一帧数据
   */
  function handleFrame(frame) {
    state.framesReceived++;

    if (!isValidFrame(frame)) {
      log('warn', 'Invalid frame structure, skipping. frameId=', frame?.frameId);
      return;
    }

    // 推送到实时回调(在累积缓冲之前,保证实时性)
    emitFrame(frame);

    // 累积到缓冲
    try {
      // 断点检测: 如果 frame.ts 跟上一帧相差较大 (>500ms), 记录为断点
      if (state.lastValidFrameAt > 0 && frame.ts > 0) {
        const gap = frame.ts - state.lastValidFrameAt;
        const GAP_THRESHOLD_MS = 500;
        if (gap > GAP_THRESHOLD_MS) {
          state.gaps.push({
            type: 'frame_gap',
            start: state.lastValidFrameAt,
            end: frame.ts,
            durationMs: gap,
            missingFrames: Math.floor(gap / 33),  // 假设 30fps
            reason: '连续帧时间间隔过大, 数据缺失'
          });
          log('warn', `断点: ${gap}ms (≈ ${Math.floor(gap/33)} 帧缺失)`);
        }
      }
      state.lastValidFrameAt = frame.ts;

      // 上传序列化: 剔除多目自己的 actorId。
      // 它是多目内部的追踪 id, 每次采集都会变, 对不上业务; 归属信息由面板写进
      // actor 的 userId / lane / boxName。
      // 只在序列化时剔除而不改动实时对象 —— 面板绘制要靠 actorId 查归属,
      // 实时删掉会导致画面空白但计数仍在增长。
      const line = JSON.stringify(frame, (key, value) => (key === 'actorId' ? undefined : value));
      state.frames.push(line);
      state.bytesUsed += line.length + 1; // +1 for newline
      state.framesAccumulated++;
    } catch (e) {
      log('error', 'Failed to stringify frame:', e.message);
    }

    emitStatus();
  }

  // ==========================================================================
  // 公开 API
  // ==========================================================================

  /**
   * 启动一次会话
   * @returns {string} sessionId
   */
  function startSession() {
    if (state.isActive) {
      log('warn', 'Session already active, returning existing sessionId:', state.sessionId);
      return state.sessionId;
    }

    // 重置状态
    state.sessionId = generateUUID();
    state.frames = [];
    state.bytesUsed = 0;
    state.framesReceived = 0;
    state.framesAccumulated = 0;
    state.lastError = null;
    state.lastValidFrameAt = Date.now();  // 初始化为当前时间
    state.startedAt = Date.now();
    state.stoppedAt = null;
    state.stoppedReason = null;
    state.isActive = true;
    // 重置 v2 改进的状态
    state.gaps = [];
    state.reconnectAttempt = 0;
    if (state.reconnectTimer) {
      clearTimeout(state.reconnectTimer);
      state.reconnectTimer = null;
    }

    log('log', `▶ Starting session: ${state.sessionId} | 采集上限=${COLLECTION_TIMEOUT_MS / 1000}s | 目标=${MOCAP_WS_URL}`);

    // 创建 adapter 并连接
    const adapter = createWSAdapter();
    adapter.listeners.message.push(handleServerMessage);
    state.adapter = adapter;  // 保留引用,防止被 GC
    adapter.connect();

    // 连接成功后发送 start 命令
    const onOpen = () => {
      // 清除 Start 超时定时器
      if (state.startTimeoutTimer) {
        clearTimeout(state.startTimeoutTimer);
        state.startTimeoutTimer = null;
      }
      adapter.send({ cmd: 'start', sessionId: state.sessionId });
    };
    adapter.listeners.open.push(onOpen);

    // Start 超时: 2 秒内未 connected 则报警 (不自动 stop)
    state.startTimeoutTimer = setTimeout(() => {
      state.startTimeoutTimer = null;
      if (!state.isConnected && state.isActive) {
        log('warn', `Start 超时 (${START_TIMEOUT_MS}ms)`);
        state.lastError = `Start 超时 (${START_TIMEOUT_MS/1000}s) - 多目未及时连接`;
        emitStatusImmediate();
      }
    }, START_TIMEOUT_MS);

    // 采集时长上限: 到点自动 stop (防止系统 bug 没触发 stop 时无限累积)
    state.collectionTimer = setTimeout(() => {
      state.collectionTimer = null;
      if (state.isActive) {
        stopSession(`auto-cap(采集上限 ${COLLECTION_TIMEOUT_MS / 1000}s 到点)`);
      }
    }, COLLECTION_TIMEOUT_MS);

    // 长时无帧检测: 每 2 秒检查一次
    state.noFrameCheckTimer = setInterval(() => {
      if (!state.isActive) return;
      // 没有收到任何帧时,跳过
      if (state.framesAccumulated === 0 || state.lastValidFrameAt === 0) return;
      const gap = Date.now() - state.lastValidFrameAt;
      if (gap > NO_FRAME_TIMEOUT_MS) {
        // soft warning, 不自动 stop
        const reason = `连续 ${Math.floor(gap/1000)}s 无有效帧 - 多目可能离线`;
        if (state.lastError !== reason) {  // 避免重复设同一 error
          log('warn', reason);
          setOffline(reason);
        }
      }
    }, NO_FRAME_CHECK_INTERVAL_MS);

    emitStatusImmediate();
    return state.sessionId;
  }

  /**
   * 停止会话
   * @param {string} [reason] - 结束原因, 会记入 status.stoppedReason 并打日志
   * @returns {Promise<void>}
   */
  function stopSession(reason) {
    if (!state.isActive) {
      log('warn', `No active session to stop (原因=${reason || 'manual'}, 已停止过)`);
      return Promise.resolve();
    }

    const stopReason = reason || 'manual(外部调用/点击Stop)';
    state.stoppedReason = stopReason;
    log('log', `■ 停止采集 | 原因=${stopReason} | sessionId=${state.sessionId} | ` +
               `已收帧=${state.framesReceived} 累积=${state.framesAccumulated} | ` +
               `已采集时长=${state.startedAt ? ((Date.now() - state.startedAt) / 1000).toFixed(1) : '?'}s`);

    // 清理所有定时器
    if (state.startTimeoutTimer) {
      clearTimeout(state.startTimeoutTimer);
      state.startTimeoutTimer = null;
    }
    if (state.collectionTimer) {
      clearTimeout(state.collectionTimer);
      state.collectionTimer = null;
    }
    if (state.noFrameCheckTimer) {
      clearInterval(state.noFrameCheckTimer);
      state.noFrameCheckTimer = null;
    }
    if (state.reconnectTimer) {
      clearTimeout(state.reconnectTimer);
      state.reconnectTimer = null;
    }

    return new Promise((resolve) => {
      // 发 stop 命令
      if (state.adapter) {
        const sent = state.adapter.send({ cmd: 'stop', sessionId: state.sessionId });
        if (!sent) {
          log('warn', 'Stop command not sent (WS not open), will disconnect anyway');
        }

        // 不论 server 是否 ACK, 2 秒后强制断开 (改自原 200ms)
        setTimeout(() => {
          if (state.adapter) {
            state.adapter.disconnect();
            state.adapter = null;
          }
          finishStop();
          resolve();
        }, STOP_TIMEOUT_MS);
      } else {
        finishStop();
        resolve();
      }

      function finishStop() {
        state.isActive = false;
        state.stoppedAt = Date.now();
        state.isConnected = false;
        emitStatusImmediate();
      }
    });
  }

  /**
   * 是否处于采集中
   */
  function isActive() {
    return state.isActive;
  }

  /**
   * 获取当前 sessionId
   */
  function getSessionId() {
    return state.sessionId;
  }

  /**
   * 获取累积的 ndjson 文本
   * 如果有断点, 在前面加一行 meta header (type='meta') 包含 gaps 信息
   * @returns {string}
   */
  function getAccumulatedNDJSON() {
    const lines = [];

    // 如果有断点, 加 meta header
    if (state.gaps.length > 0) {
      const meta = {
        type: 'meta',
        sessionId: state.sessionId,
        totalFrames: state.framesAccumulated,
        gapCount: state.gaps.length,
        totalGapMs: state.gaps.reduce((sum, g) => sum + g.durationMs, 0),
        gaps: state.gaps
      };
      lines.push(JSON.stringify(meta));
    }

    lines.push(...state.frames);
    return lines.join('\n');
  }

  /**
   * 上传前的按人汇总。由 mocap_panel 注入, 返回 [{ userId, username, lane,
   * boxName, seen, mocapJumps }]; 没注入时传 null, 服务器按无归属处理。
   */
  let summaryProvider = null;
  function setSummaryProvider(fn) {
    summaryProvider = typeof fn === 'function' ? fn : null;
  }

  // 按人拆帧：只保留 actor.userId === target.userId 的 actor。
  // 没有 userId 的 actor 不进入任何用户文件。
  function buildUserPayload(target) {
    const lines = [];
    let bytes = 0;
    for (const raw of state.frames) {
      let frame;
      try { frame = JSON.parse(raw); } catch (e) { continue; }
      if (!frame || !Array.isArray(frame.actors)) continue;
      const actors = frame.actors.filter(a => a && typeof a.userId === 'string' && a.userId === target.userId);
      if (!actors.length) continue;
      const line = JSON.stringify({ ...frame, actors });
      lines.push(line);
      bytes += new Blob([line]).size + 1; // 近似字节数，含换行
    }
    return { ndjson: lines.join('\n'), frameCount: lines.length, bytes };
  }

  function summaryForUser(summary, target) {
    if (!Array.isArray(summary)) return [];
    return summary.filter(p => p && p.userId === target.userId);
  }

  async function uploadSession(options) {
    const opts = options || {};
    if (!state.sessionId) {
      return { skipped: true, reason: 'no-session', sessionId: state.sessionId, frameCount: state.framesAccumulated };
    }
    if (!opts.url) throw new Error('多目上传地址未配置');

    let summary = null;
    if (summaryProvider) {
      try { summary = summaryProvider(); } catch (e) { log('warn', '按人汇总失败: ' + e.message); }
    }

    let targets = Array.isArray(opts.targets) ? opts.targets.slice() : [];
    if (!targets.length && opts.userId && opts.token) {
      targets = [{ userId: opts.userId, username: opts.username, token: opts.token }];
    }

    // 去重，避免同一个 userId 重复上传
    const seen = new Set();
    targets = targets.filter(t => {
      if (!t || !t.userId || !t.token || seen.has(t.userId)) return false;
      seen.add(t.userId);
      return true;
    });

    if (!targets.length) {
      log('warn', '多目上传跳过：没有带 userId + token 的参与者');
      return { skipped: true, reason: 'no-targets', sessionId: state.sessionId, frameCount: state.framesAccumulated };
    }

    const uploads = [];
    for (const target of targets) {
      const payload = buildUserPayload(target);
      if (!payload.frameCount) {
        log('warn', `多目上传跳过: userId=${target.userId} 没有对应帧`);
        uploads.push({ userId: target.userId, ok: false, skipped: true, reason: 'no-frames' });
        continue;
      }

      const formData = new FormData();
      formData.append('sessionId', state.sessionId);
      formData.append('metadata', JSON.stringify({
        startedAt: state.startedAt ? new Date(state.startedAt).toISOString() : null,
        stoppedAt: state.stoppedAt ? new Date(state.stoppedAt).toISOString() : new Date().toISOString(),
        stoppedReason: state.stoppedReason,
        frameCount: payload.frameCount,
        framesReceived: state.framesReceived,
        bytesUsed: payload.bytes,
        gapCount: state.gaps.length,
        totalGapMs: state.gaps.reduce((sum, gap) => sum + gap.durationMs, 0),
        source: state.url,
        // 本局时长(秒), 后端据此分 60s / 90s / 120s 目录
        durationSec: Number.isFinite(opts.durationSec) ? opts.durationSec : null,
        userId: target.userId,
        username: target.username ?? null,
        lane: Number.isFinite(target.lane) ? target.lane : null,
        // 只带当前这个用户的汇总
        mocapSummary: summaryForUser(summary, target)
      }));
      formData.append('mocapDataFile', new Blob([payload.ndjson], { type: 'application/x-ndjson' }), `${state.sessionId}.ndjson`);

      const headers = { Authorization: `Bearer ${target.token}` };
      try {
        const response = await fetch(opts.url, { method: 'POST', headers, body: formData });
        const result = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(result.message || `多目上传失败 (${response.status})`);
        log('log', `多目数据上传成功: userId=${target.userId}, ${payload.frameCount} 帧, sessionId=${state.sessionId}`);
        uploads.push({ userId: target.userId, ok: true, dataPath: result?.data?.dataPath || null, response: result });
      } catch (e) {
        log('error', `多目数据上传失败: userId=${target.userId}, ${e.message}`);
        uploads.push({ userId: target.userId, ok: false, error: e.message });
      }
    }

    return {
      ok: uploads.some(u => u.ok),
      sessionId: state.sessionId,
      frameCount: state.framesAccumulated,
      uploads
    };
  }


  /**
   * 注册实时帧回调
   * @param {function} callback - 签名: callback(frame)
   */
  function onFrame(callback) {
    if (typeof callback !== 'function') {
      log('warn', 'onFrame: callback is not a function');
      return;
    }
    state.frameListeners.push(callback);
  }

  /**
   * 注册状态变化回调
   * @param {function} callback - 签名: callback(status)
   */
  function onStatusChange(callback) {
    if (typeof callback !== 'function') {
      log('warn', 'onStatusChange: callback is not a function');
      return;
    }
    state.statusListeners.push(callback);
  }

  /**
   * 清空累积缓冲(谨慎使用)
   */
  function clearBuffer() {
    state.frames = [];
    state.bytesUsed = 0;
    state.framesAccumulated = 0;
    log('log', 'Buffer cleared');
    emitStatusImmediate();
  }

  // ==========================================================================
  // 调试模式:定期输出状态
  // ==========================================================================
  if (DEBUG_ENABLED) {
    setInterval(() => {
      const s = getStatus();
      log('log',
        `收=${s.framesReceived} 累=${s.framesAccumulated} ` +
        `${(s.bytesUsed / 1024 / 1024).toFixed(2)}MB ` +
        `连接=${s.connected} 活跃=${s.active} ` +
        `err=${s.lastError || '无'}`
      );
    }, 3000);
  }

  // ==========================================================================
  // 导出到全局
  // ==========================================================================
  window.mocapBridge = {
    startSession,
    stopSession,
    isActive,
    getSessionId,
    getAccumulatedNDJSON,
    uploadSession,
    setSummaryProvider,
    onFrame,
    onStatusChange,
    clearBuffer,
    get status() { return getStatus(); }
  };

  log('log', `mocap_bridge.js loaded. WS URL: ${MOCAP_WS_URL}` + (DEBUG_ENABLED ? ' [DEBUG MODE]' : ''));

})();

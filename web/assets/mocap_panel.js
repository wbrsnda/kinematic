/**
 * mocap_panel.js - 多目动捕浮窗渲染器
 * --------------------------------------------------------------------------
 * 职责:
 *   - 在 canvas 上实时绘制双人骨架(17 个 MediaPipe 关键点)
 *   - 左玩家蓝色, 右玩家红色, 合并投影到同一画布
 *   - 显示状态栏(FPS / 帧数 / 连接状态)
 *   - 通过 window.mocapBridge.onFrame() 接收帧数据
 *
 * 依赖:
 *   - mocap_bridge.js 必须在之前加载
 *   - HTML 需包含 #mocapPanel / #mocapCanvas / #mocapStats 元素
 *
 * 用法:
 *   - HTML 引入本文件
 *   - 自动启动渲染循环
 *   - 折叠/展开按钮(可选)调用 window.mocapPanel.toggle()
 */

(function () {
  'use strict';

  // ==========================================================================
  // 配置
  // ==========================================================================
  const COLORS = {
    left:  '#00AAFF',  // 蓝色 - 左玩家
    right: '#FF4444',  // 红色 - 右玩家
    bone:  '#FFFFFF',  // 骨骼连接线颜色(会被 left/right 覆盖)
    point: '#FFFF00',  // 关键点填充色
    bg:    '#000000',
    text:  '#FFFFFF'
  };

  // MediaPipe 17 点骨骼连接定义(成对的索引)
  // 索引顺序: [nose, left_eye, right_eye, left_ear, right_ear,
  //           left_shoulder, right_shoulder, left_elbow, right_elbow,
  //           left_wrist, right_wrist,
  //           left_hip, right_hip,
  //           left_knee, right_knee,
  //           left_ankle, right_ankle]
  const BONES = [
    // 头
    [0, 1], [0, 2], [1, 3], [2, 4],          // nose-eye-ear
    // 躯干
    [5, 6],                                  // left_shoulder - right_shoulder
    [5, 11], [6, 12], [11, 12],              // shoulders - hips
    // 左臂
    [5, 7], [7, 9],                          // left_shoulder - elbow - wrist
    // 右臂
    [6, 8], [8, 10],                         // right_shoulder - elbow - wrist
    // 左腿
    [11, 13], [13, 15],                      // left_hip - knee - ankle
    // 右腿
    [12, 14], [14, 16]                       // right_hip - knee - ankle
  ];

  // ==========================================================================
  // 双区域(用户1/用户2)配置 — 逻辑与测试页 test_bridge_lane_view.js 一致
  //   判定: 髋部中心(x,z)落框 → 该用户; 两框重叠取离框中心近的; 都不在 → 区域外
  //   覆盖方式(优先级从低到高):
  //     1) 默认常量(来自旧真实数据聚类 + 0.25m 裕量)
  //     2) URL 参数 ?zone1XMin=...&zone1ZMax=...&zoneHoldMs=250
  //     3) window.mocapPanel.setZones(...) 或 updateGameConfig 的 mocapZones 字段
  // ==========================================================================
  function numParam(name, def) {
    let v = null;
    try { v = new URLSearchParams(location.search).get(name); } catch (e) { /* noop */ }
    if (v === null || v === '') return def;
    const n = Number(v);
    return Number.isFinite(n) ? n : def;
  }

  // 视图配置: 默认 3D, 加 &mocap-view=2d 可切回原来的平面正视图。
  //   mocapYaw   初始偏航角度(度), 默认 0 = 每个人正对屏幕
  //   mocapPitch 初始俯仰角度(度), 默认 10 = 略微俯视
  //   mocapPersp 透视强度(米), 越大越接近正交
  // 运行中可在浮窗上直接拖动环绕、滚轮缩放、双击复位。
  const VIEW_3D = (function () {
    try { return new URLSearchParams(location.search).get('mocap-view') !== '2d'; } catch (e) { return true; }
  })();
  const YAW = numParam('mocapYaw', 0) * Math.PI / 180;
  const PITCH = numParam('mocapPitch', 10) * Math.PI / 180;
  const PERSP = Math.max(0.01, numParam('mocapPersp', 40));

  const zoneCfg = {
    zones: [
      { name: '用户1', xMin: numParam('zone1XMin', -2.227), xMax: numParam('zone1XMax', 0.657), zMin: numParam('zone1ZMin', 3.999), zMax: numParam('zone1ZMax', 6.397) },
      { name: '用户2', xMin: numParam('zone2XMin', -3.109), xMax: numParam('zone2XMax', -0.188), zMin: numParam('zone2ZMin', 2.725), zMax: numParam('zone2ZMax', 5.122) }
    ],
    holdMs: numParam('zoneHoldMs', 250),
    colors: { z0: '#00AAFF', z1: '#FF4444', out: '#888888' }
  };

  // 区域判定状态(每帧由 assignZones 更新)
  const zoneState = {
    selected: [null, null],   // [用户1, 用户2] {actor, center, held}
    outside: [],              // 区域外 {actor, center}
    idToZone: new Map(),      // actorId -> 0|1|2(区域外)
    held: [null, null],
    hits: 0,                  // 累计至少一人在框的帧数
    bothHits: 0,              // 累计两人同时在框的帧数
    applicable: false         // 当前数据是否适用区域判定(米制模式)
  };

  const mocapCounter = window.MocapJumpCounter ? new window.MocapJumpCounter() : null;
  const mocapCountState = { counts: [0, 0], lastEvents: [null, null], original: [null, null] };

  // 参与者(由单目通过 setParticipants 同步过来)。lane 0 = 框1 = 单目左侧, lane 1 = 框2。
  const participants = [];
  let participantSig = '';

  const isNum = n => typeof n === 'number' && Number.isFinite(n);

  function hipCenter(actor) {
    const kp = actor.keypoints || [];
    const l = kp[11], r = kp[12];
    if (l && r && isNum(l.x) && isNum(r.x) && isNum(l.y) && isNum(r.y) && isNum(l.z) && isNum(r.z)) {
      return { x: (l.x + r.x) / 2, y: (l.y + r.y) / 2, z: (l.z + r.z) / 2 };
    }
    return null;
  }

  function inZone(c, z0) {
    return c.x >= z0.xMin && c.x <= z0.xMax && c.z >= z0.zMin && c.z <= z0.zMax;
  }
  function distToZoneCenter(c, z0) {
    return Math.hypot(c.x - (z0.xMin + z0.xMax) / 2, c.z - (z0.zMin + z0.zMax) / 2);
  }

  // ==========================================================================
  // 左右区分: 地面站位框
  // ==========================================================================
  // 原理: 现场在地面给两个跳绳者各贴一个矩形框(用多目的"标记特征点"标出
  //   4 个角点)。谁站在框里就是谁。框是固定贴好的, 不依赖人的朝向, 也不
  //   依赖画面是否镜像, 所以左右不会翻转。
  //
  // 约定(理解一): 框1 固定对应单目左侧的那个人 = 用户1; 框2 = 用户2。
  //   不跟着单目当前识别到的人走 —— 跳绳时两个人的站位是固定的, 不该中途换人。
  //
  // 坐标来源: 2026-12-08 现场 6 点标注, 与关节坐标同一世界坐标系(米)。
  //   两框共享中边 1-4; 现场确认左右绑定与最初理解相反, 已对调:
  //   用户1 = 右框 1,2,5,4; 用户2 = 左框 0,1,4,3。
  //   参数说明见 方案/多目地面拟合参数.txt
  const STATION_BOXES = [
    // 用户1 (1, 2, 5, 4) — 右侧框
    [[-0.188, 3.999], [0.657, 5.212], [-1.250, 6.397], [-2.227, 5.122]],
    // 用户2 (0, 1, 4, 3) — 左侧框
    [[-1.066, 2.725], [-0.188, 3.999], [-2.227, 5.122], [-3.109, 3.886]]
  ];

  /** 点是否在凸四边形内(射线法, 只用 xz 平面) */
  function inQuad(cx, cz, quad) {
    let inside = false;
    for (let i = 0, j = quad.length - 1; i < quad.length; j = i++) {
      const zi = quad[i][1], xi = quad[i][0];
      const zj = quad[j][1], xj = quad[j][0];
      if ((zi > cz) !== (zj > cz) && cx < ((xj - xi) * (cz - zi)) / (zj - zi) + xi) inside = !inside;
    }
    return inside;
  }

  const LANE = {
    laneOf: new Map(),   // actorId -> 0|1
    seenAt: 0
  };

  function assignLanes(frame) {
    const now = performance.now();
    const actors = (frame && Array.isArray(frame.actors)) ? frame.actors : [];
    zoneState.outside = [];
    zoneState.idToZone = new Map();

    const inBox = [];
    for (const a of actors) {
      const c = hipCenter(a);
      if (!c) continue;
      let lane = -1;
      for (let i = 0; i < STATION_BOXES.length; i++) {
        if (inQuad(c.x, c.z, STATION_BOXES[i])) { lane = i; break; }
      }
      if (lane >= 0) inBox.push({ actor: a, center: c, lane: lane });
      else zoneState.outside.push({ actor: a, center: c });
    }

    // 同框多人: 优先保留上一帧已绑定的 actor, 避免路人一进框就抢走计数
    const prevByLane = [null, null];
    for (const it of inBox) {
      const prev = zoneState.held[it.lane];
      if (prev && prev.actor && prev.actor.actorId === it.actor.actorId && !prevByLane[it.lane]) {
        prevByLane[it.lane] = it;
      }
    }
    const holders = prevByLane.slice();
    for (const it of inBox) {
      if (holders[it.lane] === it) {
        zoneState.idToZone.set(it.actor.actorId, it.lane);
        continue;
      }
      if (!holders[it.lane]) {
        holders[it.lane] = it;
        zoneState.idToZone.set(it.actor.actorId, it.lane);
      } else {
        zoneState.outside.push({ actor: it.actor, center: it.center });
        zoneState.idToZone.set(it.actor.actorId, it.lane);
      }
    }
    if (holders[0] || holders[1]) LANE.seenAt = now;
    for (const h of holders) if (h) LANE.laneOf.set(h.actor.actorId, h.lane);

    for (let i = 0; i < 2; i++) {
      const best = holders[i];
      if (best) {
        zoneState.held[i] = { actor: best.actor, center: best.center, at: now };
        zoneState.selected[i] = { actor: best.actor, center: best.center, held: false };
      } else if (zoneState.held[i] && now - zoneState.held[i].at < zoneCfg.holdMs) {
        zoneState.selected[i] = { actor: zoneState.held[i].actor, center: zoneState.held[i].center, held: true };
        zoneState.idToZone.set(zoneState.held[i].actor.actorId, i);
      } else {
        zoneState.held[i] = null;
        zoneState.selected[i] = null;
      }
    }

    if (zoneState.selected[0] || zoneState.selected[1]) zoneState.hits++;
    if (zoneState.selected[0] && zoneState.selected[1]) zoneState.bothHits++;

    if (mocapCounter) {
      // 有参与者时，只统计已锁定参与者所在 lane；预览页没有 participants，保持全量
      const hasParticipants = participants.length > 0;
      const selectedForCount = hasParticipants
        ? [0, 1].map(i => (participants.some(p => p.lane === i) ? zoneState.selected[i] : null))
        : zoneState.selected;
      const c = mocapCounter.update(selectedForCount, frame && frame.ts);
      mocapCountState.counts = c.counts;
      mocapCountState.lastEvents = c.lastEvents;
    }
  }


  // ==========================================================================
  // DOM 元素引用
  // ==========================================================================
  let canvas = null;
  let ctx = null;
  let canvas1 = null, ctx1 = null, canvas2 = null, ctx2 = null;
  let statsEl = null;
  let panelEl = null;
  let collapseBtn = null;
  let expandBtn = null;
  let alertEl = null;

  // ==========================================================================
  // 渲染状态
  // ==========================================================================
  const renderState = {
    lastFrame: null,             // 最后一帧(用于重绘)
    lastFrameAt: 0,              // 最后帧时间
    fpsFrames: 0,                // FPS 计数
    fpsStart: 0,
    fps: 0,
    rafHandle: null,             // requestAnimationFrame handle
    lastStatus: null,            // 最后状态(用于刷新显示)
    activeAt: 0,                 // 本局 active 开始时间
    alertVisible: false,
    alertText: ''
  };

  // ==========================================================================
  // 初始化
  // ==========================================================================
  function init() {
    canvas1 = document.getElementById('mocapCanvas1') || document.getElementById('mocapCanvas');
    canvas2 = document.getElementById('mocapCanvas2') || document.getElementById('mocapCanvas');
    statsEl = document.getElementById('mocapStats');
    panelEl = document.getElementById('mocapPanel');
    alertEl = document.getElementById('mocapAlert');
    collapseBtn = document.getElementById('mocapCollapseBtn');
    expandBtn = document.getElementById('mocapExpandBtn');
    if (panelEl && !panelEl.style.display) panelEl.style.display = 'none';
    if (expandBtn && !expandBtn.style.display) expandBtn.style.display = 'block';
    if (collapseBtn && !collapseBtn.style.display) collapseBtn.style.display = 'none';

    if (!canvas1) {
      console.warn('[mocap-panel] #mocapCanvas1 not found, panel will not render');
      return;
    }
    ctx1 = canvas1.getContext('2d');
    ctx2 = canvas2 ? canvas2.getContext('2d') : null;
    canvas = canvas1;
    ctx = ctx1;

    // 把按人汇总能力注册给桥接器, 上传时随 metadata 一起带走。
    if (window.mocapBridge && typeof window.mocapBridge.setSummaryProvider === 'function') {
      window.mocapBridge.setSummaryProvider(() => mocapPanelApi.getBindings());
    }

    // 折叠/展开按钮(可选)
    if (collapseBtn) {
      collapseBtn.addEventListener('click', () => {
        if (panelEl) panelEl.style.display = 'none';
        if (expandBtn) expandBtn.style.display = 'block';
        if (collapseBtn) collapseBtn.style.display = 'none';
      });
    }
    if (expandBtn) {
      expandBtn.addEventListener('click', () => {
        if (panelEl) panelEl.style.display = 'block';
        if (expandBtn) expandBtn.style.display = 'none';
        if (collapseBtn) collapseBtn.style.display = 'block';
      });
    }

    // 视角交互: 拖动环绕 / 滚轮缩放 / 双击复位
    // (测试桩 canvas 可能没有事件方法, 这里做存在性保护)
    if (typeof canvas.addEventListener === 'function') {
    let dragging = false, dragX = 0, dragY = 0, moved = 0;
    canvas.addEventListener('pointerdown', (e) => {
      dragging = true; dragX = e.clientX; dragY = e.clientY; moved = 0;
      canvas.setPointerCapture && canvas.setPointerCapture(e.pointerId);
      e.preventDefault();
    });
    canvas.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      const dx = e.clientX - dragX, dy = e.clientY - dragY;
      dragX = e.clientX; dragY = e.clientY;
      moved += Math.abs(dx) + Math.abs(dy);
      orbit.yaw += dx * 0.01;          // 左右拖 = 绕人旋转
      orbit.pitch = Math.max(-1.2, Math.min(1.2, orbit.pitch + dy * 0.01));  // 上下拖 = 俯仰
    });
    const endDrag = (e) => {
      // 没怎么动 = 点击: 判断是否点在"详情"按钮上
      if (moved < 5) {
        const rect = canvas.getBoundingClientRect ? canvas.getBoundingClientRect() : { left: 0, top: 0 };
        const cx = e.clientX - rect.left, cy = e.clientY - rect.top;
        const b = diagBtnRect(canvas.width);
        if (cx >= b.x && cx <= b.x + b.w && cy >= b.y && cy <= b.y + b.h) {
          diagOpen = !diagOpen;
        }
      }
      dragging = false;
      if (e && e.pointerId !== undefined && canvas.releasePointerCapture) {
        try { canvas.releasePointerCapture(e.pointerId); } catch (err) { /* noop */ }
      }
    };
    canvas.addEventListener('pointerup', endDrag);
    canvas.addEventListener('pointercancel', endDrag);
    canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      orbit.zoom = Math.max(0.35, Math.min(3, orbit.zoom * (e.deltaY > 0 ? 0.92 : 1.08)));
    }, { passive: false });
    canvas.addEventListener('dblclick', () => resetOrbit());
    if (canvas.style) canvas.style.touchAction = 'none';
    }

    bindOrbit(canvas1, 0);
    bindOrbit(canvas2, 1);

    // 连接到 mocapBridge
    if (window.mocapBridge) {
      window.mocapBridge.onFrame(onFrame);
      window.mocapBridge.onStatusChange(onStatusChange);

      // 立即触发一次状态更新
      renderState.lastStatus = window.mocapBridge.status;
      updateStats(renderState.lastStatus);

      console.log('[mocap-panel] Connected to mocapBridge');
    } else {
      console.warn('[mocap-panel] window.mocapBridge not found, mocap_panel.js loaded but inactive');
    }

    // 启动渲染循环
    renderState.rafHandle = requestAnimationFrame(loop);
    console.log('[mocap-panel] Initialized');
  }

  // ==========================================================================
  // 帧回调(由 mocapBridge 调用)
  // ==========================================================================
  function onFrame(frame) {
    renderState.lastFrame = frame;
    renderState.lastFrameAt = performance.now();
    hideDataAlert();
    // 双区域判定(仅米制坐标时有意义; 归一化 mock 数据下 hipCenter 会得到 0~1 的 z, 天然落框外)
    assignLanes(frame);
    // 回填 userId: assignLanes 刚定完本帧的 lane, 这里把单目的 userId 写进
    // actor 对象, 桥接器随后 JSON.stringify 就会带上。actorId 是多目自己的
    // 追踪 id, 每次采集都不一样, 对不上业务, 写出去也没用。
    stampUserId(frame);
  }

  /**
   * 把本帧每个 actor 归属到的单目 userId 写进 actor 对象。
   * 找不到归属时删掉 actorId —— 与其上传一个每次都变的追踪 id, 不如不留。
   */
  /**
   * 把本帧每个 actor 归属到的单目 userId 写进 actor 对象。
   *
   * 注意: 这里【不能】删 actorId。
   *   面板绘制(drawActorZone)靠 actorId 去 zoneState.idToZone 里查归属,
   *   而 draw() 在 requestAnimationFrame 里跑, 晚于本函数。删了就会导致
   *   画面里看不到骨架, 但计数照常增长(计数在 assignLanes 里已经做完)。
   *   多目的 actorId 不带业务含义, 由桥接器在上传序列化时剔除, 见
   *   mocap_bridge.handleFrame() 里的 stripActorId。
   */
  function stampUserId(frame) {
    if (!frame || !Array.isArray(frame.actors)) return;
    for (let lane = 0; lane < 2; lane++) {
      const sel = zoneState.selected[lane];
      if (!sel) continue;
      const actor = sel.actor;
      const p = participants.find(x => x.lane === lane) || null;
      if (!actor || !p) continue;
      actor.userId = p.userId || null;
      if (p.username) actor.username = p.username;
      actor.lane = lane;
      actor.boxName = zoneCfg.zones[lane] ? zoneCfg.zones[lane].name : null;
    }
  }

  function onStatusChange(status) {
    const wasActive = !!(renderState.lastStatus && renderState.lastStatus.active);
    const isActive = !!(status && status.active);

    if (isActive && !wasActive) {
      if (mocapCounter) mocapCounter.reset();
      mocapCountState.counts = [0, 0];
      mocapCountState.lastEvents = [null, null];
      renderState.activeAt = performance.now();
      renderState.lastFrameAt = 0;
      hideDataAlert();
    }

    if (!isActive) {
      renderState.activeAt = 0;
      hideDataAlert();
    }

    renderState.lastStatus = status;
    updateStats(status);
  }

  const DATA_TIMEOUT_MS = 3000; // 多目连续 3 秒没有新帧就提示

  function isPanelOpen() {
    if (!panelEl) return false;
    return getComputedStyle(panelEl).display !== 'none';
  }

  function hideDataAlert() {
    if (!alertEl) return;
    if (renderState.alertVisible) {
      alertEl.style.display = 'none';
      renderState.alertVisible = false;
    }
  }

  function updateDataAlert(now) {
    if (!alertEl) return;
    if (!isPanelOpen()) {
      hideDataAlert();
      return;
    }
    const status = renderState.lastStatus;
    if (!status || !status.active) {
      hideDataAlert();
      renderState.activeAt = 0;
      return;
    }

    if (!renderState.activeAt) renderState.activeAt = now;
    const last = renderState.lastFrameAt || renderState.activeAt;
    const gap = now - last;

    if (gap < DATA_TIMEOUT_MS) {
      hideDataAlert();
      return;
    }

    const text = '多目系统连接已断开';
    if (!renderState.alertVisible || renderState.alertText !== text) {
      alertEl.textContent = text;
      alertEl.style.display = 'block';
      renderState.alertVisible = true;
      renderState.alertText = text;
    }
  }

  // ==========================================================================
  // 渲染循环
  // ==========================================================================
  function loop(timestamp) {
    // FPS 计算
    if (renderState.fpsStart === 0) renderState.fpsStart = timestamp;
    renderState.fpsFrames++;
    const fpsElapsed = timestamp - renderState.fpsStart;
    if (fpsElapsed >= 1000) {
      renderState.fps = Math.round((renderState.fpsFrames * 1000) / fpsElapsed);
      renderState.fpsFrames = 0;
      renderState.fpsStart = timestamp;
      // FPS 也更新到 stats
      if (renderState.lastStatus) updateStats(renderState.lastStatus);
    }

    updateDataAlert(timestamp);

    // 重绘
    drawClean();

    // 继续循环
    renderState.rafHandle = requestAnimationFrame(loop);
  }

  // ==========================================================================
  // 绘制
  // ==========================================================================
  // 坐标兼容层:
  //   normalized = mock 的 0~1 归一化坐标 → 直接 x*W, y*H
  //   metric     = 真实多目的世界坐标(米, 可为负, 人体约 1.8m) → 取 (x,y) 正面投影,
  //                用平滑的 center/scale 把人适配进画布 (实测 y 向下为正, 与 canvas 同向)
  const view = {
    mode: 'unknown',
    cx: 0, cy: 0, scale: 1,
    actorOrder: [],              // actorId 首次出现顺序 → 决定配色
    palette: ['#00AAFF', '#FF4444', '#00FF88', '#FFAA00', '#CC66FF']
  };

  function decideMode(minX, minY, maxX, maxY, h) {
    if (h > 1.2) return 'metric';
    if (minX < -0.02 || maxX > 1.02 || minY < -0.02 || maxY > 1.02) return 'metric';
    return 'normalized';
  }

  function updateView(actors, W, H) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity, n = 0;
    for (const a of actors) {
      for (const k of (a.keypoints || [])) {
        if (!k || !Number.isFinite(k.x) || !Number.isFinite(k.y)) continue;
        if (k.x < minX) minX = k.x;
        if (k.x > maxX) maxX = k.x;
        if (k.y < minY) minY = k.y;
        if (k.y > maxY) maxY = k.y;
        n++;
      }
    }
    if (!n) return;

    const w = maxX - minX, h = maxY - minY;
    if (view.mode === 'unknown') view.mode = decideMode(minX, minY, maxX, maxY, h);
    if (view.mode !== 'metric') return;

    const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
    const span = Math.max(w, h) || 1;
    const targetScale = (Math.min(W, H) * 0.85) / span;
    // 平滑: 避免人移动/检测抖动导致画面跳来跳去
    const A_C = 0.10, A_S = 0.05;
    if (view.scale <= 0 || !Number.isFinite(view.scale)) { view.cx = cx; view.cy = cy; view.scale = targetScale; }
    else {
      view.cx += (cx - view.cx) * A_C;
      view.cy += (cy - view.cy) * A_C;
      view.scale += (targetScale - view.scale) * A_S;
    }
  }

  function projectX(x, W) {
    return view.mode === 'metric' ? (W / 2 + (x - view.cx) * view.scale) : (x * W);
  }
  function projectY(y, H) {
    return view.mode === 'metric' ? (H / 2 + (y - view.cy) * view.scale) : (y * H);
  }

  // --------------------------------------------------------------------------
  // 3D 投影
  // --------------------------------------------------------------------------
  // 多目给的是世界坐标(米): x 水平 / y 垂直 / z 深度。要画出多目自己那种 3D 效果,
  // 不能再只取 (x,y) 平面投影, 得把 z 用起来。做法:
  //   1) 以人体自身朝向建立正交基: 躯干轴(髋→肩)当"上", 肩线当"左", 两者叉乘得"正面朝向"
  //      → 这样不管人在场地里朝哪站, 画面里都是正对屏幕, 不会因为转身而变成侧脸
  //   2) 再叠加用户视角: 默认 yaw=0 就是正对屏幕, 鼠标可拖动环绕、滚轮缩放
  //   3) 正交投影到屏幕, 用深度做前后排序和明暗, 远端更细更暗
  // 关键点缺失时逐级退化: 髋用双踝中点、肩用鼻, 朝向退回世界 +Z。
const alignState = new Map();      // actorId -> 平滑后的直立角 / up
  const ALIGN_SMOOTH = 0.25;

  // 用户视角(鼠标可拖动)
  const orbit = { yaw: YAW, pitch: PITCH, zoom: 1 };

  // --------------------------------------------------------------------------
  // 场景相机: 整场共享一个相机, 所以拖动时是"整个场景在转", 不是每个人各自转。
  // 相机绕世界竖直轴环绕 + 绕自身横轴俯仰。人的站位、朝向全部用世界坐标,
  // 因此转动视角时人和人的相对位置保持不变, 只是从不同角度看过去。
  // --------------------------------------------------------------------------
  const cam = {
    right: { x: 1, y: 0, z: 0 },
    up: { x: 0, y: -1, z: 0 },
    fwd: { x: 0, y: 0, z: 1 }
  };

  const finite3 = (k) => k && Number.isFinite(k.x) && Number.isFinite(k.y) && Number.isFinite(k.z);
  const mid3 = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, z: (a.z + b.z) / 2 });
  const norm3 = (v) => { const l = Math.hypot(v.x, v.y, v.z) || 1; return { x: v.x / l, y: v.y / l, z: v.z / l }; };
  const cross3 = (a, b) => ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x });
  const dot3 = (a, b) => a.x * b.x + a.y * b.y + a.z * b.z;
  const okVec = (v) => v && Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z);

  /** 更新相机基向量。多目约定 +y 向下, 所以世界上方向是 -y。 */
  function updateCamera() {
    const worldUp = { x: 0, y: -1, z: 0 };
    let baseFwd = { x: 0, y: 0, z: 1 };
    if (Math.abs(dot3(baseFwd, worldUp)) > 0.99) baseFwd = { x: 1, y: 0, z: 0 };
    const baseRight = norm3(cross3(baseFwd, worldUp));

    const cy = Math.cos(orbit.yaw), sy = Math.sin(orbit.yaw);
    const right = {
      x: baseRight.x * cy + baseFwd.x * sy,
      y: baseRight.y * cy + baseFwd.y * sy,
      z: baseRight.z * cy + baseFwd.z * sy
    };
    const fwd = {
      x: -baseRight.x * sy + baseFwd.x * cy,
      y: -baseRight.y * sy + baseFwd.y * cy,
      z: -baseRight.z * sy + baseFwd.z * cy
    };

    const cp = Math.cos(orbit.pitch), sp = Math.sin(orbit.pitch);
    cam.right = right;
    cam.fwd = { x: worldUp.x * sp + fwd.x * cp, y: worldUp.y * sp + fwd.y * cp, z: worldUp.z * sp + fwd.z * cp };
    cam.up = { x: worldUp.x * cp - fwd.x * sp, y: worldUp.y * cp - fwd.y * sp, z: worldUp.z * cp - fwd.z * sp };
  }

  /** 取人体关键数据: 髋中点 + 头顶方向(躯干轴) */
  function bodyFrame3(kp) {
    const hip = finite3(kp[11]) && finite3(kp[12]) ? mid3(kp[11], kp[12])
             : (finite3(kp[15]) && finite3(kp[16]) ? mid3(kp[15], kp[16]) : null);
    const sho = finite3(kp[5]) && finite3(kp[6]) ? mid3(kp[5], kp[6])
             : (finite3(kp[0]) ? kp[0] : null);
    if (!hip || !sho) return null;
    const upRaw = { x: sho.x - hip.x, y: sho.y - hip.y, z: sho.z - hip.z };
    if (!okVec(upRaw) || Math.hypot(upRaw.x, upRaw.y, upRaw.z) < 1e-6) return null;
    return { hip, up: norm3(upRaw) };
  }

  /**
   * 场景级比例尺与站位基准: 整场共享。
   * scale = 画布可用高度 / 平均身高 → 所有人一样大, 不会因远近显得有先后
   * ax/ay = 所有人髋部在相机坐标系里的均值 → 屏幕中心基准
   */
  const view3D = { scale: 0, ax: 0, ay: 0, az: 0, groundY: 0, hasGround: false, ready: false };

  // 地面高度取"最低那只脚 + 余量"。多目约定 +y 向下, y 越大越接近地板,
  // 所以取最大 y。实测两人脚踝可能差 0.5m 以上(世界原点未必水平), 取均值会
  // 让脚更低的人陷到地面以下, 取最大则保证没人陷下去。
  const GROUND_MARGIN = 0.04;

  function updateScene3D(actors, W, H) {
    updateCamera();
    let sumH = 0, n = 0, sx = 0, sy = 0, sz = 0, footMax = -Infinity;
    for (const a of actors) {
      const f = bodyFrame3(a.keypoints || []);
      if (!f) continue;
      let lo = Infinity, hi = -Infinity;
      for (const k of (a.keypoints || [])) {
        if (!finite3(k)) continue;
        const v = { x: k.x - f.hip.x, y: k.y - f.hip.y, z: k.z - f.hip.z };
        const d = dot3(v, f.up);
        if (d < lo) lo = d;
        if (d > hi) hi = d;
      }
      const h = hi - lo;
      if (h > 0.3 && h < 3) { sumH += h; n++; }
      sx += dot3(f.hip, cam.right);
      sy += dot3(f.hip, cam.up);
      sz += dot3(f.hip, cam.fwd);
      const al = (a.keypoints || []);
      if (finite3(al[15]) && finite3(al[16])) {
        footMax = Math.max(footMax, (al[15].y + al[16].y) / 2);
      }
    }
    if (!n) return;
    const target = (H * 0.62) / (sumH / n);
    if (!view3D.ready || !(view3D.scale > 0)) {
      view3D.scale = target; view3D.ax = sx / n; view3D.ay = sy / n; view3D.az = sz / n; view3D.ready = true;
    } else {
      view3D.scale += (target - view3D.scale) * 0.08;
      view3D.ax += (sx / n - view3D.ax) * 0.10;
      view3D.ay += (sy / n - view3D.ay) * 0.10;
      view3D.az += (sz / n - view3D.az) * 0.10;
    }
    if (footMax > -Infinity) {
      const g = footMax + GROUND_MARGIN;
      if (!view3D.hasGround) { view3D.groundY = g; view3D.hasGround = true; }
      else view3D.groundY += (g - view3D.groundY) * 0.05;
    }
  }

  /** 场景级透视: 只跟点的世界深度有关, 人物和地面共用, 保证脚能真正踩在地面上 */
  function scenePersp(p) {
    return PERSP / (PERSP + Math.max(0, dot3(p, cam.fwd) - view3D.az));
  }

  /**
   * 地面: 棋盘格方块, 和人用同一台相机、同一比例尺、同一个透视,
   * 所以脚能真正踩在格子上, 转动视角时纵深关系也是对的。
   */
  function drawGroundGrid(W, H) {
    if (!view3D.ready || !view3D.hasGround) return;
    const gy = view3D.groundY;
    const scale = view3D.scale * orbit.zoom;

    const zs = zoneCfg.zones;
    let xLo = Infinity, xHi = -Infinity, zLo = Infinity, zHi = -Infinity;
    for (const z of zs) {
      if (z.xMin < xLo) xLo = z.xMin;
      if (z.xMax > xHi) xHi = z.xMax;
      if (z.zMin < zLo) zLo = z.zMin;
      if (z.zMax > zHi) zHi = z.zMax;
    }
    xLo -= 0.4; xHi += 0.4; zLo -= 0.4; zHi += 0.4;

    const toScreen = (x, z) => {
      const p = { x: x, y: gy, z: z };
      const pr = scenePersp(p);
      return {
        X: W / 2 + (dot3(p, cam.right) - view3D.ax) * scale * pr,
        Y: H / 2 - (dot3(p, cam.up) - view3D.ay) * scale * pr,
        Z: dot3(p, cam.fwd)
      };
    };

    const STEP = 0.5;
    const cells = [];
    let dMin = Infinity, dMax = -Infinity;
    for (let x = Math.floor(xLo / STEP) * STEP; x < xHi; x += STEP) {
      for (let z = Math.floor(zLo / STEP) * STEP; z < zHi; z += STEP) {
        const c = [toScreen(x, z), toScreen(x + STEP, z), toScreen(x + STEP, z + STEP), toScreen(x, z + STEP)];
        const d = (c[0].Z + c[2].Z) / 2;
        cells.push({ c: c, d: d, alt: ((Math.round(x / STEP) + Math.round(z / STEP)) % 2 + 2) % 2 });
        if (d < dMin) dMin = d;
        if (d > dMax) dMax = d;
      }
    }
    if (!cells.length) return;
    const dSpan = (dMax - dMin) || 1;

    ctx.save();
    cells.sort((a, b) => b.d - a.d);          // 远的先画
    for (const cell of cells) {
      const t = 1 - (cell.d - dMin) / dSpan;  // 0=远 1=近
      const fade = 0.25 + 0.75 * t;
      ctx.fillStyle = cell.alt
        ? 'rgba(40,70,110,' + (0.30 * fade).toFixed(3) + ')'
        : 'rgba(18,32,48,' + (0.30 * fade).toFixed(3) + ')';
      ctx.beginPath();
      ctx.moveTo(cell.c[0].X, cell.c[0].Y);
      for (let i = 1; i < 4; i++) ctx.lineTo(cell.c[i].X, cell.c[i].Y);
      ctx.closePath && ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = 'rgba(0,170,255,' + (0.22 * fade).toFixed(3) + ')';
      ctx.lineWidth = 1;
      ctx.stroke();
    }
    ctx.restore();
  }

  /** 角度平滑, 处理 ±π 环绕 */
  function smoothAngle(actorId, target) {
    const prev = alignState.get(actorId);
    if (prev === undefined || !Number.isFinite(prev)) { alignState.set(actorId, target); return target; }
    let d = target - prev;
    while (d > Math.PI) d -= 2 * Math.PI;
    while (d < -Math.PI) d += 2 * Math.PI;
    const s = prev + d * ALIGN_SMOOTH;
    alignState.set(actorId, s);
    return s;
  }

  function resetOrbit() {
    orbit.yaw = 0;
    orbit.pitch = 0;
    orbit.zoom = 1;
  }

  /** 某人在相机坐标系里的深度(用于多人前后排序) */
  function actorDepth(actor) {
    const f = bodyFrame3(actor.keypoints || []);
    return f ? dot3(f.hip, cam.fwd) : 0;
  }

  /**
   * 单个 actor 的投影器。
   * 位置来自世界坐标(所有人共享同一比例尺与基准), 姿态在屏幕平面内做"直立校正",
   * 校正只改朝向不改位置, 所以整场转动时人是围着场景转, 不会各转各的。
   */
  function make3DProjector(actor, W, H) {
    const kp = actor.keypoints || [];
    const aid = actor.actorId;
    const f = bodyFrame3(kp);
    const hip = f ? f.hip : mid3(finite3(kp[11]) ? kp[11] : { x: 0, y: 0, z: 0 },
                                finite3(kp[12]) ? kp[12] : { x: 0, y: 0, z: 0 });

    const scale = (view3D.ready ? view3D.scale : Math.min(W, H) * 0.4) * orbit.zoom;

    // 绝对投影: 和地面格子用完全相同的公式(同一相机 / 同一比例尺 / 同一透视),
    // 所以脚能真正踩在地面上, 不会出现人陷进地里或浮空。
    const projAbs = (p) => {
      const pr = view3D.ready ? scenePersp(p) : 1;
      return {
        X: W / 2 + (dot3(p, cam.right) - view3D.ax) * scale * pr,
        Y: H / 2 - (dot3(p, cam.up) - view3D.ay) * scale * pr,
        Z: dot3(p, cam.fwd)
      };
    };
    const hipS = projAbs(hip);

    // 直立校正: 屏幕平面内把躯干旋到正上方, 只改朝向不改位置。
    // 屏幕坐标 y 向下, 所以"正上方"方向角是 -90°。
    let rot = 0;
    if (f && finite3(kp[5]) && finite3(kp[6])) {
      const sh = mid3(kp[5], kp[6]);
      const shS = projAbs(sh);
      const dx = shS.X - hipS.X, dy = shS.Y - hipS.Y;
      if (Math.hypot(dx, dy) > 1e-4) rot = smoothAngle(aid, -Math.PI / 2 - Math.atan2(dy, dx));
    }
    const cs = Math.cos(rot), sn = Math.sin(rot);

    const proj = (k) => {
      const s = projAbs(k);
      const dx = s.X - hipS.X, dy = s.Y - hipS.Y;
      return { X: hipS.X + dx * cs - dy * sn, Y: hipS.Y + dx * sn + dy * cs, Z: s.Z };
    };

    const cache = new Map();
    const at = (k, i) => {
      let v = cache.get(i);
      if (!v) { v = proj(k); cache.set(i, v); }
      return v;
    };
    return { at, scale };
  }

  function actorColor(actorId) {
    let idx = view.actorOrder.indexOf(actorId);
    if (idx < 0) { view.actorOrder.push(actorId); idx = view.actorOrder.length - 1; }
    return view.palette[idx] || '#888888';
  }

  // ==========================================================================
  // 干净学术风: 左右两个独立小面板
  // ==========================================================================
  const panelOrbit = [
    { yaw: 0.35, pitch: 0, zoom: 1 },
    { yaw: 0.35, pitch: 0, zoom: 1 }
  ];

  function bindOrbit(cv, idx) {
    if (!cv || typeof cv.addEventListener !== 'function') return;
    let dragging = false, lx = 0;
    cv.addEventListener('pointerdown', (e) => {
      dragging = true; lx = e.clientX;
      if (cv.setPointerCapture) cv.setPointerCapture(e.pointerId);
      e.preventDefault();
    });
    cv.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      const dx = e.clientX - lx;
      lx = e.clientX;
      panelOrbit[idx].yaw += dx * 0.01;
    });
    const end = (e) => {
      dragging = false;
      if (e && e.pointerId !== undefined && cv.releasePointerCapture) {
        try { cv.releasePointerCapture(e.pointerId); } catch (err) { /* noop */ }
      }
    };
    cv.addEventListener('pointerup', end);
    cv.addEventListener('pointercancel', end);
    cv.addEventListener('wheel', (e) => {
      e.preventDefault();
      panelOrbit[idx].zoom = Math.max(0.5, Math.min(2.5, panelOrbit[idx].zoom * (e.deltaY > 0 ? 0.92 : 1.08)));
    }, { passive: false });
    cv.addEventListener('dblclick', () => { panelOrbit[idx] = { yaw: 0.35, pitch: 0, zoom: 1 }; });
    if (cv.style) cv.style.touchAction = 'none';
  }

  // TwinPose / Ink3D 风格: 哑光材质、圆润胶囊骨骼、球状关节
  function mixColor(hex, target, amount) {
    const parse = (h) => {
      const s = h.replace('#', '');
      return [parseInt(s.slice(0, 2), 16), parseInt(s.slice(2, 4), 16), parseInt(s.slice(4, 6), 16)];
    };
    const a = parse(hex), b = parse(target);
    const c = a.map((v, i) => Math.round(v + (b[i] - v) * amount));
    return `rgb(${c[0]},${c[1]},${c[2]})`;
  }

  function shadeColor(hex, amount) {
    return mixColor(hex, amount < 0 ? '#000000' : '#ffffff', Math.abs(amount));
  }

  function drawGroundShadow(c, W, H) {
    const gy = H - 32;
    c.save();
    c.translate(W / 2, gy);
    c.scale(1, 0.20);
    const g = c.createRadialGradient(0, 0, 1, 0, 0, W * 0.34);
    g.addColorStop(0, 'rgba(30, 41, 59, 0.26)');
    g.addColorStop(0.45, 'rgba(30, 41, 59, 0.11)');
    g.addColorStop(1, 'rgba(30, 41, 59, 0)');
    c.beginPath();
    c.arc(0, 0, W * 0.34, 0, Math.PI * 2);
    c.fillStyle = g;
    c.fill();
    c.restore();
  }

  function drawClean() {
    const active = !!(renderState.lastStatus && renderState.lastStatus.active);
    const frame = active ? renderState.lastFrame : null;
    zoneState.applicable = !!(frame && Array.isArray(frame.actors) && frame.actors.length);
    drawUserPanel(0, canvas1, ctx1, '#3f3f8f', '用户1', active);
    drawUserPanel(1, canvas2, ctx2, '#c6544b', '用户2', active);
  }

  function drawUserPanel(lane, cv, c, color, title, active) {
    if (!cv || !c) return;
    const W = cv.width, H = cv.height;

    c.clearRect(0, 0, W, H);

    // TwinPose 官方风格: 浅灰摄影棚 / 画廊背景 + 柔和地面
    const bg = c.createLinearGradient(0, 0, 0, H);
    bg.addColorStop(0, '#f8f9fb');
    bg.addColorStop(0.56, '#eef1f4');
    bg.addColorStop(1, '#e4e8ec');
    c.fillStyle = bg;
    c.fillRect(0, 0, W, H);

    const floorY = H - 32;
    const floor = c.createLinearGradient(0, floorY, 0, H);
    floor.addColorStop(0, '#e1e5e9');
    floor.addColorStop(1, '#d3d8dd');
    c.fillStyle = floor;
    c.fillRect(0, floorY, W, H - floorY);

    const glow = c.createRadialGradient(W * 0.5, H * 0.38, 8, W * 0.5, H * 0.38, W * 0.72);
    glow.addColorStop(0, 'rgba(255,255,255,0.78)');
    glow.addColorStop(1, 'rgba(255,255,255,0)');
    c.fillStyle = glow;
    c.fillRect(0, 0, W, floorY);

    c.strokeStyle = 'rgba(255,255,255,0.85)';
    c.lineWidth = 1;
    c.beginPath();
    c.moveTo(0, floorY + 0.5);
    c.lineTo(W, floorY + 0.5);
    c.stroke();

    const sel = active ? zoneState.selected[lane] : null;
    const actor = sel && sel.actor;
    const p = participants.find(x => x.lane === lane) || null;
    const name = p ? (p.username || p.userId || '') : '';

    c.textBaseline = 'top';
    c.textAlign = 'left';
    c.fillStyle = color;
    c.beginPath();
    c.arc(12, 13, 3.2, 0, Math.PI * 2);
    c.fill();
    c.fillStyle = '#1f2937';
    c.font = 'bold 12px "Microsoft YaHei", sans-serif';
    c.fillText(title, 20, 6);
    if (name) {
      c.fillStyle = '#64748b';
      c.font = '10px "Microsoft YaHei", sans-serif';
      c.fillText(name, 20, 21);
    }
    c.textAlign = 'right';
    c.fillStyle = '#0f172a';
    c.font = 'bold 12px "Microsoft YaHei", sans-serif';
    c.fillText('跳数 ' + formatCount(mocapCountState.counts[lane]), W - 8, 6);

    if (!actor) {
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      c.fillStyle = '#94a3b8';
      c.font = '12px "Microsoft YaHei", sans-serif';
      c.fillText(active ? '未在框内' : '等待数据', W / 2, H / 2 + 8);
      return;
    }

    drawCleanSkeleton(c, actor, W, H, color, panelOrbit[lane]);

    c.strokeStyle = '#dbe4ef';
    c.lineWidth = 1;
    c.beginPath();
    c.moveTo(W * 0.12, H - 18);
    c.lineTo(W * 0.88, H - 18);
    c.stroke();

    c.textAlign = 'left';
    c.textBaseline = 'alphabetic';
    c.fillStyle = '#94a3b8';
    c.font = '9px "Microsoft YaHei", sans-serif';
    c.fillText('左右拖动旋转 · 滚轮缩放', 8, H - 4);
  }

  function drawCleanSkeleton(c, actor, W, H, color, orb) {
    const kp = actor.keypoints || [];
    const ok = (k) => k && isNum(k.x) && isNum(k.y) && isNum(k.z);
    const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, z: (a.z + b.z) / 2 });
    const sub = (a, b) => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
    const dot = (a, b) => a.x * b.x + a.y * b.y + a.z * b.z;
    const cross = (a, b) => ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x });
    const unit = (a) => { const n = Math.hypot(a.x, a.y, a.z) || 1; return { x: a.x / n, y: a.y / n, z: a.z / n }; };

    if (!ok(kp[11]) || !ok(kp[12]) || !ok(kp[5]) || !ok(kp[6])) return;

    drawGroundShadow(c, W, H);

    const hip = mid(kp[11], kp[12]);
    const sh = mid(kp[5], kp[6]);
    const up = unit(sub(sh, hip));
    let right = unit(sub(kp[6], kp[5]));
    if (Math.hypot(kp[6].x - kp[5].x, kp[6].y - kp[5].y, kp[6].z - kp[5].z) < 1e-6) {
      right = { x: 1, y: 0, z: 0 };
    }
    const rd = dot(right, up);
    right = unit({ x: right.x - up.x * rd, y: right.y - up.y * rd, z: right.z - up.z * rd });
    const forward = unit(cross(right, up));

    const GC = window.MocapJumpCounterConfig || {};
    const hasGround = Number.isFinite(GC.GROUND_A) && Number.isFinite(GC.GROUND_BX) && Number.isFinite(GC.GROUND_BZ);
    const ground = hasGround
      ? (GC.GROUND_A + GC.GROUND_BX * hip.x + GC.GROUND_BZ * hip.z)
      : (hip.y + 0.9);
    const hipAbove = Math.max(0.2, Math.min(1.4, ground - hip.y));

    const o = orb || { yaw: 0.35, pitch: 0, zoom: 1 };
    const cy = Math.cos(o.yaw || 0), sy = Math.sin(o.yaw || 0);
    const cp = Math.cos(o.pitch || 0), sp = Math.sin(o.pitch || 0);
    const scale = Math.min(W / 1.42, H / 2.15) * (o.zoom || 1);
    const groundScreen = H - 32;

    const pts = new Array(kp.length).fill(null);
    let minZ = Infinity, maxZ = -Infinity;
    for (let i = 0; i < kp.length; i++) {
      if (!ok(kp[i])) continue;
      const d = sub(kp[i], hip);
      const u0 = dot(d, right);
      const v0 = dot(d, up);
      const w0 = dot(d, forward);
      const u1 = u0 * cy + w0 * sy;
      const w1 = -u0 * sy + w0 * cy;
      const v1 = v0 * cp - w1 * sp;
      const w2 = v0 * sp + w1 * cp;
      const pr = 8 / (8 + w2);
      const X = W / 2 + u1 * scale * pr;
      const Y = groundScreen - (hipAbove + v1) * scale * pr;
      pts[i] = { X, Y, Z: w2 };
      if (w2 < minZ) minZ = w2;
      if (w2 > maxZ) maxZ = w2;
    }
    if (!Number.isFinite(minZ)) return;
    const zSpan = (maxZ - minZ) || 1;
    const near = (z) => (z - minZ) / zSpan;

    const segs = [];
    for (const [a, b] of BONES) {
      const pa = pts[a], pb = pts[b];
      if (!pa || !pb) continue;
      segs.push({ pa, pb, z: (pa.Z + pb.Z) / 2 });
    }
    segs.sort((m, n) => m.z - n.z);

    c.lineCap = 'round';
    c.lineJoin = 'round';
    for (const s of segs) {
      const k = near(s.z);
      const w = 3.0 + 2.0 * k;
      const a = 0.86 + 0.14 * k;

      // 落地柔和阴影
      c.globalAlpha = 0.16 * a;
      c.strokeStyle = '#1f2937';
      c.lineWidth = w + 2.0;
      c.beginPath();
      c.moveTo(s.pa.X + 0.9, s.pa.Y + 1.3);
      c.lineTo(s.pb.X + 0.9, s.pb.Y + 1.3);
      c.stroke();

      // 深色底边，模拟圆柱体积
      c.globalAlpha = a;
      c.strokeStyle = shadeColor(color, -0.38);
      c.lineWidth = w + 1.4;
      c.beginPath();
      c.moveTo(s.pa.X, s.pa.Y);
      c.lineTo(s.pb.X, s.pb.Y);
      c.stroke();

      // 主体胶囊
      c.strokeStyle = color;
      c.lineWidth = w;
      c.beginPath();
      c.moveTo(s.pa.X, s.pa.Y);
      c.lineTo(s.pb.X, s.pb.Y);
      c.stroke();

      // 左上高光，模拟 Ink3D 的哑光/胶质材质
      c.globalAlpha = a * 0.50;
      c.strokeStyle = 'rgba(255,255,255,0.95)';
      c.lineWidth = Math.max(0.7, w * 0.26);
      c.beginPath();
      c.moveTo(s.pa.X - w * 0.20, s.pa.Y - w * 0.20);
      c.lineTo(s.pb.X - w * 0.20, s.pb.Y - w * 0.20);
      c.stroke();
    }
    c.globalAlpha = 1;

    const order = [];
    for (let i = 0; i < pts.length; i++) if (pts[i]) order.push({ i: i, p: pts[i] });
    order.sort((m, n) => m.p.Z - n.p.Z);
    for (const item of order) {
      const k = near(item.p.Z);
      const r = (item.i === 0 ? 4.4 : 3.6) + 1.4 * k;
      const gx = item.p.X - r * 0.32;
      const gy = item.p.Y - r * 0.38;

      // 球状关节：中心受光、边缘压暗
      const g = c.createRadialGradient(gx, gy, r * 0.08, item.p.X, item.p.Y, r * 1.08);
      g.addColorStop(0, mixColor(color, '#ffffff', 0.62));
      g.addColorStop(0.32, mixColor(color, '#ffffff', 0.18));
      g.addColorStop(0.78, color);
      g.addColorStop(1, shadeColor(color, -0.34));

      c.beginPath();
      c.arc(item.p.X, item.p.Y, r, 0, Math.PI * 2);
      c.fillStyle = g;
      c.fill();
      c.strokeStyle = shadeColor(color, -0.45);
      c.lineWidth = 0.8;
      c.stroke();

      // 球面高光
      c.beginPath();
      c.arc(item.p.X - r * 0.28, item.p.Y - r * 0.32, r * 0.16, 0, Math.PI * 2);
      c.fillStyle = 'rgba(255,255,255,0.38)';
      c.fill();
    }
  }

  function draw() {
    if (!ctx || !canvas) return;

    const W = canvas.width;
    const H = canvas.height;

    // 清屏
    ctx.fillStyle = COLORS.bg;
    ctx.fillRect(0, 0, W, H);

    // 画坐标参考线(调试用)
    drawReferenceGrid(W, H);

    const frame = renderState.lastFrame;
    const actors = (frame && Array.isArray(frame.actors)) ? frame.actors : [];

    if (!actors.length) {
      // 画骨架
      ctx.fillStyle = COLORS.text;
      ctx.font = '14px monospace';
      ctx.textAlign = 'center';
      ctx.fillText(
        frame ? '已连接 · 当前帧无人体姿态 (nPose=0)' : '等待多目数据...',
        W / 2, H / 2
      );
      drawCounterOverlay(W, H);
      drawDiag(W, H, 0);
      return;
    }

    updateView(actors, W, H);
    if (VIEW_3D) updateScene3D(actors, W, H);

    // 米制模式 → 双区域判定渲染(用户1/用户2); 归一化 mock → 保持原 actorId 配色
    const zoneMode = view.mode === 'metric';
    zoneState.applicable = zoneMode;

    // 多人按远近排序, 远的先画, 近的后画, 遮挡关系才正确(不会出现某人盖住另一人)
    const paint = VIEW_3D ? actors.slice().sort((a, b) => actorDepth(b) - actorDepth(a)) : actors;

    if (zoneMode) {
      for (const actor of paint) {
        drawActorZone(actor, W, H);
      }
      if (!zoneState.selected[0] && !zoneState.selected[1]) {
        ctx.fillStyle = COLORS.text;
        ctx.font = '12px monospace';
        ctx.textAlign = 'center';
        ctx.fillText('没有人在区域框内', W / 2, 20);
      }
    } else {
      for (const actor of paint) {
        drawActor(actor, W, H);
      }
    }
    // 地面网格(取代原来的俯视小地图)
    if (VIEW_3D) drawGroundGrid(W, H);
    drawDiag(W, H, actors.length);
    drawCounterOverlay(W, H);
  }

  function formatCount(value) {
    const n = Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0;
    return String(n).padStart(3, '0');
  }

  // 始终显示本地多目计数，即使尚未连接、没有人体或尚未发生跳跃。
  function drawCounterOverlay(W, H) {
    const u1 = formatCount(mocapCountState.counts[0]);
    const u2 = formatCount(mocapCountState.counts[1]);
    const boxW = Math.min(190, W - 12);
    const boxH = 30;
    const x = 6;
    const y = Math.max(6, H - 82);
    ctx.fillStyle = 'rgba(0, 0, 0, 0.78)';
    ctx.fillRect(x, y, boxW, boxH);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.55)';
    ctx.lineWidth = 1;
    ctx.strokeRect(x + 0.5, y + 0.5, boxW - 1, boxH - 1);
    ctx.fillStyle = '#FFFFFF';
    ctx.font = 'bold 13px monospace';
    ctx.textAlign = 'left';
    ctx.fillText(`多目 U1 ${u1}  U2 ${u2}`, x + 8, y + 20);
  }

  // ==========================================================================
  // 双区域渲染(米制模式)
  // ==========================================================================
  function drawActorZone(actor, W, H) {
    if (!actor || !Array.isArray(actor.keypoints) || actor.keypoints.length < 17) return;

    const zi = zoneState.idToZone.get(actor.actorId);   // 0|1|2(外)|undefined
    let color, label, alpha = 1;
    if (zi === 0) {
      color = zoneCfg.colors.z0; label = zoneCfg.zones[0].name + ' #' + actor.actorId;
    } else if (zi === 1) {
      color = zoneCfg.colors.z1; label = zoneCfg.zones[1].name + ' #' + actor.actorId;
    } else if (zi === 2) {
      color = zoneCfg.colors.out; label = '区域外 #' + actor.actorId; alpha = 0.45;
    } else {
      // 未判定(无髋部中心或短暂丢失)
      return;
    }

    // 真实米制数据也走 3D 投影, 和 drawActor 用同一套"正对屏幕 + 深度排序"逻辑
    if (VIEW_3D) {
      drawSkeleton3D(actor, W, H, color, label, alpha);
      return;
    }

    const kp = actor.keypoints;
    const ok = (k) => k && Number.isFinite(k.x) && Number.isFinite(k.y);

    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.strokeStyle = color;
    ctx.lineWidth = 3;
    ctx.lineCap = 'round';
    ctx.beginPath();
    for (const [a, b] of BONES) {
      if (!ok(kp[a]) || !ok(kp[b])) continue;
      ctx.moveTo(projectX(kp[a].x, W), projectY(kp[a].y, H));
      ctx.lineTo(projectX(kp[b].x, W), projectY(kp[b].y, H));
    }
    ctx.stroke();

    ctx.fillStyle = COLORS.point;
    for (let i = 0; i < kp.length; i++) {
      if (!ok(kp[i])) continue;
      ctx.beginPath();
      ctx.arc(projectX(kp[i].x, W), projectY(kp[i].y, H), 3, 0, Math.PI * 2);
      ctx.fill();
    }

    if (ok(kp[0])) {
      ctx.fillStyle = color;
      ctx.font = 'bold 11px monospace';
      ctx.textAlign = 'center';
      ctx.fillText(label, projectX(kp[0].x, W), projectY(kp[0].y, H) - 12);
    }
    ctx.restore();
  }

  /**
   * 3D 骨架绘制: 正对屏幕 + 深度排序明暗。drawActor / drawActorZone 共用。
   */
  function drawSkeleton3D(actor, W, H, color, label, alpha) {
    const kp = actor.keypoints;
    const pr = make3DProjector(actor, W, H);
    const p3 = (k, i) => (k && Number.isFinite(k.x) && Number.isFinite(k.y) && Number.isFinite(k.z))
      ? pr.at(k, i) : null;

    let dMin = Infinity, dMax = -Infinity;
    for (let i = 0; i < kp.length; i++) {
      const p = p3(kp[i], i);
      if (!p) continue;
      if (p.Z < dMin) dMin = p.Z;
      if (p.Z > dMax) dMax = p.Z;
    }
    const dSpan = (dMax - dMin) || 1;
    const near = (z) => (z - dMin) / dSpan;   // 0=最远 1=最近

    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.lineCap = 'round';

    const segs = [];
    for (const [a, b] of BONES) {
      const pa = p3(kp[a], a), pb = p3(kp[b], b);
      if (!pa || !pb) continue;
      segs.push({ pa, pb, z: (pa.Z + pb.Z) / 2 });
    }
    segs.sort((m, n) => m.z - n.z);
    for (const s of segs) {
      const k = near(s.z);
      ctx.strokeStyle = color;
      ctx.globalAlpha = alpha * (0.45 + 0.55 * k);
      ctx.lineWidth = 1.6 + 2.2 * k;
      ctx.beginPath();
      ctx.moveTo(s.pa.X, s.pa.Y);
      ctx.lineTo(s.pb.X, s.pb.Y);
      ctx.stroke();
    }

    const pts = [];
    for (let i = 0; i < kp.length; i++) {
      const p = p3(kp[i], i);
      if (p) pts.push(p);
    }
    pts.sort((m, n) => m.Z - n.Z);
    for (const p of pts) {
      const k = near(p.Z);
      ctx.fillStyle = COLORS.point;
      ctx.globalAlpha = alpha * (0.5 + 0.5 * k);
      ctx.beginPath();
      ctx.arc(p.X, p.Y, 2 + 2.2 * k, 0, Math.PI * 2);
      ctx.fill();
    }

    const head = p3(kp[0], 0);
    if (head) {
      ctx.fillStyle = color;
      ctx.globalAlpha = alpha;
      ctx.font = 'bold 11px monospace';
      ctx.textAlign = 'center';
      ctx.fillText(label, head.X, head.Y - 12);
    }
    ctx.restore();
  }


  // 诊断信息默认收起, 只在画布右上角留一个"详情"小按钮, 点开才显示。
  // 之前这几行铺在画布底部, 会挡住人的脚和地面。
  let diagOpen = false;

  const DIAG_BTN = { w: 40, h: 15, pad: 3 };

  function diagBtnRect(W) {
    return { x: W - DIAG_BTN.w - DIAG_BTN.pad, y: DIAG_BTN.pad, w: DIAG_BTN.w, h: DIAG_BTN.h };
  }

  function drawDiagButton(W) {
    const r = diagBtnRect(W);
    ctx.save();
    ctx.fillStyle = 'rgba(0,0,0,0.55)';
    ctx.fillRect(r.x, r.y, r.w, r.h);
    ctx.strokeStyle = 'rgba(140,230,255,0.5)';
    ctx.lineWidth = 1;
    ctx.strokeRect(r.x + 0.5, r.y + 0.5, r.w - 1, r.h - 1);
    ctx.fillStyle = '#8ff';
    ctx.font = '10px monospace';
    ctx.textAlign = 'center';
    ctx.fillText(diagOpen ? '收起' : '详情', r.x + r.w / 2, r.y + r.h - 4);
    ctx.restore();
    return r;
  }

  function drawDiag(W, H, actorCount) {
    drawDiagButton(W);
    if (!diagOpen) return;

    const f = renderState.lastFrame;
    const yawDeg = (orbit.yaw * 180 / Math.PI).toFixed(0);
    const pitchDeg = (orbit.pitch * 180 / Math.PI).toFixed(0);
    const lines = [
      `view=${VIEW_3D ? '3D' : '2D'} yaw=${yawDeg}° pitch=${pitchDeg}° zoom=${orbit.zoom.toFixed(2)}`,
      `帧号=${f ? f.timestamp : '-'} actors=${actorCount} actorId=[${(f && f.actors ? f.actors.map(a => a.actorId) : []).join(',')}]`
    ];
    if (f && f.actors && f.actors[0] && f.actors[0].keypoints && f.actors[0].keypoints[0]) {
      const k = f.actors[0].keypoints[0];
      lines.push(`nose (${k.x.toFixed(3)}, ${k.y.toFixed(3)}, ${k.z.toFixed(3)}) m  地面y=${view3D.hasGround ? view3D.groundY.toFixed(2) : '-'}`);
    }
    const oldText = mocapCountState.original[0] == null ? '-' : `${mocapCountState.original[0]}/${mocapCountState.original[1]}`;
    lines.push(`多目跳 U1=${formatCount(mocapCountState.counts[0])} U2=${formatCount(mocapCountState.counts[1])} | 原摄像头=${oldText}`);
    ctx.save();
    ctx.textAlign = 'left';
    ctx.font = '11px monospace';
    lines.forEach((t, i) => {
      ctx.fillStyle = 'rgba(0,0,0,0.65)';
      ctx.fillRect(4, H - 46 + i * 14, W - 8, 14);
      ctx.fillStyle = '#8ff';
      ctx.fillText(t, 8, H - 36 + i * 14);
    });
    ctx.restore();
  }

  function drawReferenceGrid(W, H) {
    ctx.strokeStyle = 'rgba(255,255,255,0.1)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    // 水平线
    for (let i = 1; i < 4; i++) {
      const y = (H * i) / 4;
      ctx.moveTo(0, y);
      ctx.lineTo(W, y);
    }
    // 垂直线
    for (let i = 1; i < 4; i++) {
      const x = (W * i) / 4;
      ctx.moveTo(x, 0);
      ctx.lineTo(x, H);
    }
    ctx.stroke();
  }

  function drawActor(actor, W, H) {
    if (!actor || !Array.isArray(actor.keypoints) || actor.keypoints.length < 17) {
      return;
    }

    // 配色按 actorId "首次出现顺序" 分配, 不再假定一定是 0/1
    // (真实多目的 actorId 由他们的 Actors.config 决定, 实测本轮只出现过 0)
    const actorId = actor.actorId;
    const color = actorColor(actorId);
    const label = 'actor#' + actorId;

    const kp = actor.keypoints;
    const ok = (k) => k && Number.isFinite(k.x) && Number.isFinite(k.y);

    if (!VIEW_3D) {
      // 平面正视图(旧逻辑, 保留用于对比)
      const px = (k) => projectX(k.x, W);
      const py = (k) => projectY(k.y, H);
      ctx.strokeStyle = color;
      ctx.lineWidth = 3;
      ctx.lineCap = 'round';
      ctx.beginPath();
      for (const [a, b] of BONES) {
        if (!ok(kp[a]) || !ok(kp[b])) continue;
        ctx.moveTo(px(kp[a]), py(kp[a]));
        ctx.lineTo(px(kp[b]), py(kp[b]));
      }
      ctx.stroke();
      ctx.fillStyle = COLORS.point;
      for (let i = 0; i < kp.length; i++) {
        if (!ok(kp[i])) continue;
        ctx.beginPath();
        ctx.arc(px(kp[i]), py(kp[i]), 3, 0, Math.PI * 2);
        ctx.fill();
      }
      if (ok(kp[0])) {
        ctx.fillStyle = color;
        ctx.font = 'bold 11px monospace';
        ctx.textAlign = 'center';
        ctx.fillText(label, px(kp[0]), py(kp[0]) - 12);
      }
      return;
    }

    // ---- 3D 视图(与区域渲染共用同一套绘制) ----
    drawSkeleton3D(actor, W, H, color, label, 1);
  }

  // ==========================================================================
  // 状态栏
  // ==========================================================================
  function updateStats(status) {
    if (!statsEl || !status) return;
    const fps = renderState.fps || 0;
    const mb = (status.bytesUsed / 1024 / 1024).toFixed(2);
    const conn = status.connected ? '已连' : '断开';
    const err = status.lastError ? ` ⚠ ${status.lastError}` : '';
    const why = (!status.active && status.stoppedReason) ? ` | 结束原因=${status.stoppedReason}` : '';
    let zone = '';
    if (zoneState.applicable) {
      const f = v => (v ? '#' + v.actor.actorId + (v.held ? '(h)' : '') : '-');
      const oldText = mocapCountState.original[0] == null ? '-/-' : `${mocapCountState.original[0]}/${mocapCountState.original[1]}`;
      zone = ` | U1=${f(zoneState.selected[0])} U2=${f(zoneState.selected[1])} 外=${zoneState.outside.length} 双框=${zoneState.bothHits}`;
    }
    statsEl.textContent =
      `FPS:${fps} | 收:${status.framesReceived} 累:${status.framesAccumulated} ` +
      `${mb}MB | ${conn}${zone} | 多目跳=${formatCount(mocapCountState.counts[0])}/${formatCount(mocapCountState.counts[1])}${why}${err}`;
  }

  // ==========================================================================
  // 公开 API
  // ==========================================================================
  // 导出对象先取出来给 init() 用(注册汇总给桥接器), 避免函数声明顺序问题
  const mocapPanelApi = {
    toggle() {
      if (!panelEl) return;
      const isVisible = isPanelOpen();
      panelEl.style.display = isVisible ? 'none' : 'block';
      if (expandBtn) expandBtn.style.display = isVisible ? 'block' : 'none';
      if (collapseBtn) collapseBtn.style.display = isVisible ? 'none' : 'block';
    },
    getLastFrame() {
      return renderState.lastFrame;
    },
    getFPS() {
      return renderState.fps;
    },
    // 调试用: 重新判定坐标量纲(米制/归一化)并清空配色分配
    resetView() {
      view.mode = 'unknown';
      view.cx = view.cy = view.scale = 0;
      view3D.scale = 0; view3D.ax = 0; view3D.ay = 0; view3D.ready = false;
      alignState.clear();
      view.actorOrder = [];
    },
    getView() {
      return { mode: view.mode, cx: view.cx, cy: view.cy, scale: view.scale, actorOrder: view.actorOrder.slice() };
    },
    // 诊断信息开关(默认收起, 点画布右上角"详情"切换)
    toggleDiag() { diagOpen = !diagOpen; },
    isDiagOpen() { return diagOpen; },

    // -----------------------------------------------------------------------
    // 参与者绑定: 单目决定有谁跳、单目左侧那个人固定对应地面框1
    // -----------------------------------------------------------------------
    // 入参: [{ userId, username, side }]  side 为 'left' | 'right'
    //   left  → 框1 → zones[0] → 用户1
    //   right → 框2 → zones[1] → 用户2
    // 约定(理解一): 站位固定, 框1 永远是单目左边那个人, 不跟着单目当前
    //   识别结果换人。跳绳时两人站位不变, 中途换人会导致归属错乱。
    // 未提供 userId 时仍然计数, 只是不知道是谁 —— 便于先看效果。
    setParticipants(list) {
      participants.length = 0;
      if (Array.isArray(list)) {
        for (const p of list) {
          if (!p || p.side !== 'left' && p.side !== 'right') continue;
          participants.push({
            userId: p.userId || null,
            username: p.username || null,
            lane: p.side === 'left' ? 0 : 1
          });
        }
      }
      participants.sort((a, b) => a.lane - b.lane);
      participantSig = participants.map(p => (p.userId || '') + ':' + p.lane).join('|');
    },
    getParticipants() { return participants.map(p => ({ ...p })); },

    // 当前归属结果: 每个框里是谁、多目数了多少
    getBindings() {
      return [0, 1].map(i => {
        const sel = zoneState.selected[i];
        const p = participants.find(x => x.lane === i) || null;
        return {
          lane: i,
          boxName: zoneCfg.zones[i] ? zoneCfg.zones[i].name : (i === 0 ? '用户1' : '用户2'),
          userId: p ? p.userId : null,
          username: p ? p.username : null,
          // 多目是否在这一格里看到了人
          seen: !!sel,
          actorId: sel ? sel.actor.actorId : null,
          mocapJumps: mocapCountState.counts[i]
        };
      });
    },
    // 双区域配置: setZones({zones:[{xMin,xMax,zMin,zMax},{...}], holdMs:250})
    setZones(cfg) {
      if (cfg && Array.isArray(cfg.zones) && cfg.zones.length >= 2) {
        cfg.zones.slice(0, 2).forEach((z, i) => {
          const cur = zoneCfg.zones[i];
          ['xMin', 'xMax', 'zMin', 'zMax'].forEach(k => {
            if (Number.isFinite(z[k])) cur[k] = z[k];
          });
          if (typeof z.name === 'string' && z.name) cur.name = z.name;
        });
      }
      if (Number.isFinite(cfg && cfg.holdMs)) zoneCfg.holdMs = cfg.holdMs;
      zoneState.held = [null, null];
      zoneState.selected = [null, null];
      console.log('[mocap-panel] zones =', zoneCfg.zones, 'holdMs =', zoneCfg.holdMs);
      return JSON.parse(JSON.stringify({ zones: zoneCfg.zones, holdMs: zoneCfg.holdMs }));
    },
    getZones() {
      return JSON.parse(JSON.stringify({ zones: zoneCfg.zones, holdMs: zoneCfg.holdMs }));
    },
    // 区域判定结果(供 Dart/业务层读取): {u1, u2, outside, bothHits, applicable}
    getZoneState() {
      const idOf = v => (v ? { actorId: v.actor.actorId, held: !!v.held, x: v.center.x, z: v.center.z } : null);
      return {
        u1: idOf(zoneState.selected[0]),
        u2: idOf(zoneState.selected[1]),
        outside: zoneState.outside.length,
        hits: zoneState.hits,
        bothHits: zoneState.bothHits,
        applicable: zoneState.applicable
      };
    },
    // 本地对比计数。original 可由外部 Flutter/摄像头流程设置，不会上传。
    setOriginalCounts(counts) {
      if (Array.isArray(counts)) {
        mocapCountState.original = [Number.isFinite(counts[0]) ? counts[0] : null, Number.isFinite(counts[1]) ? counts[1] : null];
      }
      return mocapCountState.original.slice();
    },
    getMocapCounts() {
      return {
        mocap: mocapCountState.counts.slice(),
        original: mocapCountState.original.slice(),
        delta: mocapCountState.original.map((n, i) => n == null ? null : mocapCountState.counts[i] - n),
        lastEvents: mocapCountState.lastEvents.slice()
      };
    },
    resetMocapCounts() {
      if (mocapCounter) mocapCounter.reset();
      mocapCountState.counts = [0, 0];
      mocapCountState.lastEvents = [null, null];
    }
  };

  window.mocapPanel = mocapPanelApi;
  // ==========================================================================
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

})();

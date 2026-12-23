/**
 * mocap_jump_counter.js — 多目 17 点骨架跳绳计数器。仅用于本地对比，不上传、不修改原有摄像头计数。
 * ==========================================================================
 *
 * 【高度怎么来的】
 *   多目的 y 是世界坐标轴, 不等于"离地高度"。同一个人水平移动 1 米, 站立时的 y
 *   会变 0.4~0.55 米, 而跳绳幅度只有 3~20 厘米 —— 人挪一步就能造出假信号。
 *   所以先换算成沿地面法向的离地高度:
 *       height = (GROUND_A + GROUND_BX*x + GROUND_BZ*z) - y
 *   地面方程 y = A + BX*x + BZ*z, 法向 ∝ (-BX, 1, -BZ)。
 *   参数由 dev_tools/analysis/fit_ground_from_sendpose.js 拟合; 换场地/重新标定后必须重跑。
 *
 * 【为什么不需要基线】
 *   实测(2026-10-14 采集, 74 秒): 站立时原始踝高稳定在 -1.0 ~ -2.1 cm,
 *   全程漂移不到 1 cm。原始高度本身就是干净的信号, 直接用它找峰谷即可。
 *   (之前加过滑动分位基线, 反而把信号压缩了, 导致大量漏计 —— 已移除)
 *
 * 【阈值全部是固定物理常数, 不从信号里估计任何量】
 *   fallM 0.008m  从最高点回落 0.8cm 确认峰
 *   riseM 0.008m  从最低点回升 0.8cm 确认谷
 *   prominenceM 0.015m  峰谷幅度 1.5cm 才算一次跳
 *   minGapMs 200     人的极限 240次/分 = 250ms, 更密的判为抖动
 *   依据: 站立抖动 0.2~0.6cm 是噪声底线, 真实跳跃 5~9cm 是信号, 中间有 10 倍余量。
 *
 *   【为什么不用 σ】曾用帧间差分估 σ 再当门槛, 是错的:
 *   σ 本身从踝高信号算出, 跳跃时每帧都在动, σ 会从 0.3cm 涨到 0.9cm,
 *   门槛随被测对象变化 → 同一个小峰(回升 1.27cm)站着能过、跳着够不着。
 *   等于用被测对象定义测它的标准。已彻底移除。
 *
 * 【算法】两态峰谷检测, 直接跑在原始高度上(不平滑、不减基线)
 *   1) 信号 = min(左踝,右踝) 的高度; 髋部同法作为第二路(默认关闭)
 *   2) 上升态记录最大值, 回落超 fallM → 确认峰, 转下降态
 *   3) 下降态记录最小值, 回升超 riseM → 确认谷, 结算一次峰谷配对
 *   4) 峰谷幅度 > prominenceM 且距上次计数 > minGapMs → 计一次跳
 *   5) 双脚同步门控: 峰值时刻两只脚相对各自近期最低点都要抬起 >= synchronyM
 *      → 挡走路(走路是交替步态, 总有一只脚撑地; 跳绳双脚同步)
 *
 * 【异常帧处理】
 *   重建错误按整帧丢弃: 腿部骨长突变或踝点位置跳变超过阈值即判为坏帧。
 *   坏帧不清空峰谷状态, 前后有效帧继续组成同一周期; 连续坏帧超过
 *   maxInvalidFrames 才真正重置。
 *
 * 校准提示: 换场地/动过相机/重新标定后, 必须重跑
 *   node dev_tools/analysis/fit_ground_from_sendpose.js <send_pose.txt>
 *   并更新下面的 GROUND_A / GROUND_BX / GROUND_BZ。
 *   参数说明见 方案/多目地面拟合参数.txt
 */
(function () {
  'use strict';

  const DEFAULTS = {
    // 地面平面: height = (GROUND_A + GROUND_BX*x + GROUND_BZ*z) - y
    // 来源: 2026-12-08 现场 6 个地面点拟合; 残差 RMS 0.0078 m, 最大 0.0108 m。
    //   参数说明见 方案/多目地面拟合参数.txt
    GROUND_A: 3.011387,
    GROUND_BX: 0.139561,
    GROUND_BZ: -0.538490,

    // ---- 固定物理阈值, 不做任何自适应 ----
    // 实测数据给出的三个事实(2026-10-14 两份采集):
    //   站立不动时踝高抖动  0.2 ~ 0.6 cm   → 噪声底线
    //   真实跳跃幅度          5 ~ 9 cm       → 真实信号
    //   人的最快极限          250 ms/次      → 物理上限
    // 中间有 10 倍余量, 用固定常数即可, 不需要从信号里反推阈值。
    //
    // 【为什么不用 σ】曾经用帧间差分估 σ 再当门槛, 这是错的:
    //   σ 本身是从踝高信号算出来的, 跳跃时每帧都在动, σ 会从 0.3cm 涨到 0.9cm,
    //   门槛随被测对象变化 → 同一个小峰(回升 1.27cm)站着能过、跳着就够不着。
    //   等于用被测对象定义测它的标准。
fallM: 0.008,          // 从最高点回落超过此值(米) → 确认一个峰
    riseM: 0.008,          // 从最低点回升超过此值(米) → 确认一个谷
    prominenceM: 0.015,    // 峰谷幅度超过此值(米) → 计一次跳
    minGapMs: 200,         // 相邻两次计数最小间隔(人的极限 240次/分 = 250ms)

    // 重建错误按整帧处理。短暂坏帧不清空峰谷状态，让前后有效帧继续组成同一周期。
    maxInvalidFrames: 8,
    maxBoneJumpM: 0.18,
    maxBoneRatio: 0.35,
    maxAnkleJumpM: 0.45,

    // 本次试验: 参照单目, 髋部主信号 + 身体高度 3% 阈值; 先放宽硬同步门控.
    useHipPrimary: true,
    hipBodyRatio: 0.03,
    hipFloorM: 0.015,

    // ---- 双脚同步门控 ----
    // 走路是交替步态(总有一只脚撑地), 跳绳是双脚同步(同起同落)。所以在峰谷幅度
    // 判定之上再加一条: 峰值时刻两只脚都要相对各自近期最低点抬起来。
    //   实测(2026-10-16 双人采集): 站立/走动的 14 次误计全部挡掉(→0), 跳绳段
    //   59 次只损失 1 次, 单人 10-14 由 99 降到 96。
    //   synchronyM 2cm: 3cm 会让双人跳绳段从 58 掉到 44, 太严; 2cm 与 2.5cm 在
    //   单人上效果相同, 但 2.5cm 在双人跳绳段会多砍 5 次, 故选 2cm。
    // synchronyWindowMs: 回看窗口按时间而非帧数, 避免帧率变化(15.6~20.8fps)影响。
    useSynchronyGate: true, // 保留同步门控, 但把峰值判定改为前后窗口(补相位偏差)
    synchronyM: 0.020,
    synchronyWindowMs: 1500,

    useHipGate: false,     // 髋部交叉验证, 默认关闭(配对经常错开, 漏计约 1/3)
    debugNoise: false      // true 时统计噪声, 仅用于观察, 不参与判定
  };
  const finite = n => typeof n === 'number' && Number.isFinite(n);
  const groundHeight = (cfg, k) => (cfg.GROUND_A + cfg.GROUND_BX * k.x + cfg.GROUND_BZ * k.z) - k.y;
  const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

  // 只判断会影响双踝信号的腿部骨架。单个关节点严重跳变时，整帧作废，
  // 避免把另一只踝点拼进来制造一个不存在的“双脚”高度。
  function frameQuality(k, previous, cfg) {
    const required = [5, 6, 11, 12, 13, 14, 15, 16];
    if (!required.every(i => k[i] && finite(k[i].x) && finite(k[i].y) && finite(k[i].z))) {
      return { valid: false, reason: 'missing-leg-point' };
    }
    if (!previous) return { valid: true, reason: null };

    const bones = [[11, 13], [13, 15], [12, 14], [14, 16]];
    for (const [a, b] of bones) {
      const current = distance(k[a], k[b]);
      const prior = distance(previous[a], previous[b]);
      if (Math.abs(current - prior) > cfg.maxBoneJumpM ||
          (prior > 0.05 && Math.abs(current - prior) / prior > cfg.maxBoneRatio)) {
        return { valid: false, reason: 'bone-length-jump' };
      }
    }
    if (distance(k[15], previous[15]) > cfg.maxAnkleJumpM ||
        distance(k[16], previous[16]) > cfg.maxAnkleJumpM) {
      return { valid: false, reason: 'ankle-position-jump' };
    }
    return { valid: true, reason: null };
  }

  /**
   * 峰谷检测器。输入一条原始高度序列, 输出"峰→谷"配对。
   * 全部使用固定物理阈值, 没有任何自适应/估计出来的量。
   */
  class PeakTroughDetector {
    constructor() { this.reset(); }
    reset() {
      this.dir = 'rise';    // 'rise' 上升段 / 'fall' 下降段
      this.max = 0;         // 上升段的最大值
      this.maxT = 0;
      this.min = 0;         // 下降段的最小值
      this.minT = 0;
      this.peak = null;
      this.peakT = 0;       // 峰的到达时刻(双脚同步门控要用)
    }
    push(v, t, fallTh, riseTh) {
      if (this.dir === 'rise') {
        if (v > this.max) { this.max = v; this.maxT = t; }
        // 从最高点回落超过 fallTh → 确认峰, 转入下降段
        if (v < this.max - fallTh) {
          this.peak = this.max;
          this.peakT = this.maxT;
          this.dir = 'fall';
          this.min = v; this.minT = t;
        }
        return null;
      }
      // 下降段
      if (v < this.min) { this.min = v; this.minT = t; }
      // 从最低点回升超过 riseTh → 确认谷, 结算一次峰谷配对, 转回上升段
      if (v > this.min + riseTh) {
        const result = this.peak !== null
          ? { amp: this.peak - this.min, peak: this.peak, trough: this.min, t: this.minT, peakT: this.peakT }
          : null;
        this.peak = null;
        this.dir = 'rise';
        this.max = v; this.maxT = t;
        return result;
      }
      return null;
    }
  }

  class Counter {
    constructor(options) {
      this.cfg = { ...DEFAULTS, ...(options || {}) };
      this.reset();
    }

    reset() {
      this.count = 0;
      this.dAnkle = new PeakTroughDetector();
      this.dHip = new PeakTroughDetector();
      this.lastJump = 0;
      this.lastEvent = null;
      this.pendingHip = null;   // 踝部已确认、等待髋部确认的峰谷
      this.warm = 0;
      this.previousKeypoints = null;
      this.invalidFrames = 0;
      this.lastActorId = null;  // 换人时重置, 不把不同人的姿态拼成一次跳
      this.footHist = [];       // 双脚离地高度历史 [{t, la, ra}], 供同步门控回看
      this.debug = { ankle: 0, hip: 0, amp: 0, gate: false, valid: false, invalidFrames: 0, invalidReason: null };
    }

    loseTrack() {
      this.dAnkle.reset();
      this.dHip.reset();
      this.pendingHip = null;
      this.warm = 0;
      this.previousKeypoints = null;
      this.invalidFrames = 0;
    }

    /**
     * 峰值时刻两脚各自相对"近期最低点"的抬升量。
     * history 按时间回看 windowMs, 取每只脚的最小值当基准, 用峰值帧的值相减。
     * 用相对抬升而不是绝对高度: 实测两人站立踝高能差 3cm(框内地面残差不同),
     * 绝对阈值会让灵敏度随人变化。
     */
    footLiftAtPeak(peakT, windowMs) {
      const h = this.footHist;
      if (!h.length) return { a: -Infinity, b: -Infinity };
      // 峰值前后各取一个窗口: 真实跳绳的脚踝最高点不一定和髋部峰值同帧.
      // 原来只取"峰值那一帧"会漏掉相位略偏的跳; 这里取窗口内最大抬升.
      const loT = peakT - windowMs;
      const hiT = peakT + 220;
      let loA = Infinity, loB = Infinity, maxA = -Infinity, maxB = -Infinity;
      for (const p of h) {
        if (p.t < loT || p.t > hiT) continue;
        if (p.la < loA) loA = p.la;
        if (p.ra < loB) loB = p.ra;
        if (p.t >= peakT - 220 && p.t <= peakT + 220) {
          if (p.la > maxA) maxA = p.la;
          if (p.ra > maxB) maxB = p.ra;
        }
      }
      if (!Number.isFinite(loA) || !Number.isFinite(maxA)) return { a: -Infinity, b: -Infinity };
      return { a: maxA - loA, b: maxB - loB };
    }

    observe(actor, now) {
      const c = this.cfg;
      const k = actor && actor.keypoints;
      if (!Array.isArray(k) || k.length < 17) {
        return this.invalidFrame('missing-keypoints');
      }
      // 同一条 lane 换人时重置，避免把两个人的姿态拼成一个峰谷
      const actorId = actor.actorId;
      if (this.lastActorId !== null && actorId !== this.lastActorId) {
        this.loseTrack();
      }
      this.lastActorId = actorId;

      const la = k[15], ra = k[16], lh = k[11], rh = k[12];
      for (const p of [la, ra, lh, rh]) {
        if (!p || !finite(p.x) || !finite(p.y) || !finite(p.z)) {
          return this.invalidFrame('missing-required-point');
        }
      }

      const quality = frameQuality(k, this.previousKeypoints, c);
      if (!quality.valid) return this.invalidFrame(quality.reason);
      this.previousKeypoints = k.map(p => ({ x: p.x, y: p.y, z: p.z }));
      this.invalidFrames = 0;

      const gLa = groundHeight(c, la), gRa = groundHeight(c, ra);
      const ankle = Math.min(gLa, gRa);
      // 单目用的是左右髋中心；多目这里也用平均，避免 min 把单侧噪声放大
      const hip = (groundHeight(c, lh) + groundHeight(c, rh)) / 2;
      const bodyH = distance(
        { x: (k[5].x + k[6].x) / 2, y: (k[5].y + k[6].y) / 2, z: (k[5].z + k[6].z) / 2 },
        { x: (lh.x + rh.x) / 2, y: (lh.y + rh.y) / 2, z: (lh.z + rh.z) / 2 }
      );

      // 记录双脚历史(同步门控回看用)。上限按帧数粗略封顶, 只在末尾保留;
      // 回看是按时间从末尾往前扫, 所以裁剪不影响正确性。
      this.footHist.push({ t: now, la: gLa, ra: gRa });
      if (this.footHist.length > 1200) this.footHist.splice(0, this.footHist.length - 1200);

      // 全部使用固定物理阈值, 不再从信号里估计任何量
      const fallTh = c.fallM;
      const riseTh = c.riseM;
      // 单目阈值: 身体高度 3%, 最低 1.5cm; 本次先不额外加严
      const promTh = c.useHipPrimary
        ? Math.max(c.hipFloorM, c.hipBodyRatio * (bodyH > 0.05 ? bodyH : 0.5))
        : c.prominenceM;
      const primary = c.useHipPrimary ? hip : ankle;

      // ---- 髋部独立检测(默认关闭) ----
      const hipPair = c.useHipGate ? this.dHip.push(hip, now, fallTh, riseTh) : null;

      // ---- 踝部检测 ----
      const anklePair = this.dAnkle.push(primary, now, fallTh, riseTh);
      let counted = false, amp = 0, gate = false;

      if (anklePair) {
        amp = anklePair.amp;
        if (c.useHipGate) {
          const hp = this.pendingHip;
          const near = hp && Math.abs(hp.t - anklePair.t) < 400;
          gate = !!(hp && near);
          this.pendingHip = null;
        } else {
          gate = true;
        }

        if (amp < promTh) gate = false;                        // 幅度不够, 是抖动

        // 双脚同步门控: 峰值时刻两脚都要离地, 挡走路(交替步态)
        if (gate && c.useSynchronyGate) {
          const lift = this.footLiftAtPeak(anklePair.peakT, c.synchronyWindowMs);
          if (lift.a < c.synchronyM || lift.b < c.synchronyM) gate = false;
        }

        if (this.lastJump !== 0 && now - this.lastJump < c.minGapMs) gate = false;  // 比人的极限更快
        if (gate) {
          this.count++;
          this.lastJump = now;
          this.lastEvent = { time: now, amplitude: amp };
          counted = true;
        }
      } else if (c.useHipGate && hipPair) {
        this.pendingHip = hipPair;
      }

      this.debug = { ankle: ankle, hip: hip, amp: amp, gate: gate, valid: true, invalidFrames: 0, invalidReason: null };
      return { counted, count: this.count, ankle: ankle, hip: hip, amp: amp, gate: gate, valid: true };
    }

    invalidFrame(reason) {
      this.invalidFrames++;
      const shouldReset = this.invalidFrames > this.cfg.maxInvalidFrames;
      if (shouldReset) this.loseTrack();
      this.debug = { ...this.debug, valid: false, invalidFrames: this.invalidFrames, invalidReason: reason };
      return { counted: false, count: this.count, valid: false, invalidFrames: this.invalidFrames, invalidReason: reason };
    }
  }

  class MocapJumpCounter {
    constructor(options) { this.counters = [new Counter(options), new Counter(options)]; this.lastTimestamp = 0; }
    reset() { this.counters.forEach(c => c.reset()); this.lastTimestamp = 0; }
    update(selected, timestamp) {
      const now = finite(timestamp) ? timestamp : (this.lastTimestamp + 48);
      this.lastTimestamp = now;
      const lastResults = [0, 1].map(i => selected && selected[i]
        ? this.counters[i].observe(selected[i].actor, now)
        : this.counters[i].invalidFrame('missing-actor'));
      return { counts: this.counters.map(c => c.count), lastResults, lastEvents: this.counters.map(c => c.lastEvent) };
    }
    getDebug() { return this.counters.map(c => c.debug); }
  }

  window.MocapJumpCounter = MocapJumpCounter;
  window.MocapJumpCounterConfig = { ...DEFAULTS };
})();

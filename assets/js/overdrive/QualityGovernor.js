// 动态质量治理: 初始判档 + 连续低帧降档 + 高余量谨慎回升 + 动态像素预算(DRS)
// DRS 只缩 viewport(体积层), 不重分配任何纹理/FBO
// 可选接入 GPU timer query 结果, 无 GPU 计时时自动退化为漏拍统计

export const QUALITY_PREFS = ['auto', 'high', 'medium', 'low'];
export const FRAME_MODES = ['native', 'even'];

export const QUALITY_BUDGETS = {
  high: {
    name: 'high', dprCap: 2.0, volScale: 0.5, bloomLevels: 2, frameSpawn: 900,
    fire: [96, 64, 1050, 340], water: [820, 380, 200, 380], cryo: [220, 420, 160, 280],
    pulse: [680], theme: [480],
  },
  medium: {
    name: 'medium', dprCap: 1.5, volScale: 0.42, bloomLevels: 1, frameSpawn: 520,
    fire: [54, 36, 620, 200], water: [460, 215, 115, 220], cryo: [130, 240, 90, 160],
    pulse: [380], theme: [270],
  },
  low: {
    name: 'low', dprCap: 1.0, volScale: 0.32, bloomLevels: 0, frameSpawn: 260,
    fire: [24, 16, 280, 80], water: [200, 90, 50, 95], cryo: [55, 110, 40, 65],
    pulse: [160], theme: [120],
  },
};

const ORDER = ['low', 'medium', 'high'];

export class QualityGovernor {
  constructor() {
    this.pref = 'auto';
    this.quality = 'high';
    this.detected = 'high';
    this.runtimeCap = 'high';
    this.budget = QUALITY_BUDGETS.high;
    this.volFrac = 1;
    this.slowTime = 0;
    this.fastTime = 0;
    this.gpuSlowTime = 0;
    this.cooldownUntil = 0;
    this.lastChangeTs = 0;
    this.reason = 'init';
    this.rendererInfo = null;
    this.downgrades = 0;
    this.upgrades = 0;
    this.gpuSupported = false;
  }

  detect(nav, rendererInfo) {
    let q = 'high';
    const mem = nav && Number(nav.deviceMemory) ? Number(nav.deviceMemory) : 8;
    const cores = nav && Number(nav.hardwareConcurrency) ? Number(nav.hardwareConcurrency) : 8;
    let coarse = false;
    try {
      if (typeof matchMedia === 'function') coarse = matchMedia('(pointer: coarse)').matches;
    } catch (e) { coarse = false; }
    if (mem <= 2) q = 'low';
    else if (cores <= 4 || coarse) q = 'medium';
    if (rendererInfo && rendererInfo.software) q = 'low';
    return q;
  }

  init(pref, rendererInfo) {
    const p = QUALITY_PREFS.includes(pref) ? pref : 'auto';
    this.pref = p;
    this.rendererInfo = rendererInfo || this.rendererInfo;
    const nav = typeof navigator !== 'undefined' ? navigator : null;
    this.detected = this.detect(nav, this.rendererInfo);
    this.runtimeCap = p === 'auto' ? this.detected : p;
    this._setQuality(p === 'auto' ? this.detected : p, 'init');
    this.volFrac = 1;
    this.slowTime = 0;
    this.fastTime = 0;
    this.gpuSlowTime = 0;
    this.cooldownUntil = 0;
    this.lastChangeTs = typeof performance !== 'undefined' ? performance.now() : 0;
    this.gpuSupported = !!(this.rendererInfo && this.rendererInfo.timerQuery);
    return this.budget;
  }

  setPreference(pref) {
    const p = QUALITY_PREFS.includes(pref) ? pref : 'auto';
    if (p === this.pref) return;
    const info = this.rendererInfo;
    this.init(p, info);
  }

  _setQuality(q, reason) {
    this.quality = q;
    this.budget = QUALITY_BUDGETS[q];
    this.reason = reason;
  }

  _stepDown(now, reason) {
    if (this.volFrac > 0.66) {
      this.volFrac = Math.max(0.55, this.volFrac - 0.15);
      this.reason = reason + ':drs';
    } else {
      const cur = ORDER.indexOf(this.quality);
      if (cur > 0) {
        this._setQuality(ORDER[cur - 1], reason);
        this.volFrac = 1;
        this.downgrades += 1;
        this.cooldownUntil = now + 6000;
      } else {
        this.volFrac = 0.55;
        this.reason = reason + ':floor';
      }
    }
    this.slowTime = 0;
    this.gpuSlowTime = 0;
    this.fastTime = 0;
    this.lastChangeTs = now;
  }

  // CPU 漏拍统计: 连续约 2s 低于帧预算自动降档, 连续 5~8s 高余量谨慎回升
  record(dtMs, baselineMs, now) {
    if (!(dtMs > 0)) return;
    const base = baselineMs > 0 ? baselineMs : 16.667;
    const slowThreshold = Math.max(base * 1.35, base + 0.9);
    const fastThreshold = base * 1.18;
    if (dtMs > slowThreshold) {
      this.slowTime += dtMs / 1000;
      this.fastTime = 0;
      const cap = 3.2;
      if (this.slowTime > cap) this.slowTime = cap;
    } else {
      this.slowTime = Math.max(0, this.slowTime - dtMs / 1000 * 0.6);
      if (dtMs < fastThreshold) {
        this.fastTime += dtMs / 1000;
      } else {
        this.fastTime = 0;
      }
      if (this.fastTime > 8) this.fastTime = 8;
    }
    if (this.slowTime > 2.0 && now > this.lastChangeTs + 800) {
      this._stepDown(now, 'cpu-down');
      return;
    }
    if (this.fastTime > 5.0 && now > this.cooldownUntil && now > this.lastChangeTs + 1200) {
      if (this.volFrac < 1.0) {
        this.volFrac = Math.min(1.0, this.volFrac + 0.1);
        this.fastTime = 0;
        this.lastChangeTs = now;
        this.reason = 'cpu-drs-up';
      } else {
        const cur = ORDER.indexOf(this.quality);
        const cap = ORDER.indexOf(this.runtimeCap);
        if (cur >= 0 && cur < cap) {
          this._setQuality(ORDER[cur + 1], 'cpu-up');
          this.volFrac = 1;
          this.upgrades += 1;
          this.cooldownUntil = now + 7000;
          this.lastChangeTs = now;
        }
        this.fastTime = 0;
      }
    }
  }

  // GPU timer query 非阻塞结果: 超过帧预算约 0.62 倍且持续 ~1.6s 才降 DRS/档位
  recordGpu(ms, baselineMs, now, dtMs) {
    if (!(ms >= 0) || !(dtMs > 0)) return;
    const base = baselineMs > 0 ? baselineMs : 16.667;
    const budget = Math.max(1.2, base * 0.62);
    if (ms > budget) {
      this.gpuSlowTime += dtMs / 1000;
      if (this.gpuSlowTime > 3.2) this.gpuSlowTime = 3.2;
    } else {
      this.gpuSlowTime = Math.max(0, this.gpuSlowTime - dtMs / 1000 * 0.5);
    }
    if (this.gpuSlowTime > 1.6 && now > this.lastChangeTs + 800) {
      this._stepDown(now, 'gpu-down');
    }
  }

  get volScaleNow() {
    return this.budget.volScale * this.volFrac;
  }

  getDiagnostics() {
    return {
      pref: this.pref,
      quality: this.quality,
      detected: this.detected,
      runtimeCap: this.runtimeCap,
      volFrac: Number(this.volFrac.toFixed(2)),
      volScaleNow: Number(this.volScaleNow.toFixed(3)),
      bloomLevels: this.budget.bloomLevels,
      dprCap: this.budget.dprCap,
      reason: this.reason,
      downgrades: this.downgrades,
      upgrades: this.upgrades,
      gpuSupported: this.gpuSupported,
    };
  }
}
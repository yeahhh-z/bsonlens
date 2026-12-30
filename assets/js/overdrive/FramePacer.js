// 原生 rAF 节拍器: 跟随显示器刷新率, 统计间隔分位, 仅在 Even 模式做整拍抽帧
// 渲染循环内零对象分配, 只读预分配缓冲

export function measureRefreshBaseline(maxFrames = 24, maxMs = 800) {
  return new Promise((resolve) => {
    if (typeof requestAnimationFrame !== 'function') {
      resolve(16.667);
      return;
    }
    const samples = new Float32Array(maxFrames);
    let n = 0;
    let last = 0;
    const start = performance.now();
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      let median = 16.667;
      if (n > 0) {
        const arr = Array.prototype.slice.call(samples, 0, n).sort((a, b) => a - b);
        median = arr[Math.floor(arr.length * 0.5)] || 16.667;
      }
      if (median < 2.5 || median > 60) median = 16.667;
      resolve(median);
    };
    const timer = setTimeout(finish, maxMs + 300);
    const tick = (ts) => {
      if (settled) return;
      if (last > 0) {
        const dt = ts - last;
        if (dt >= 1 && dt <= 100) samples[n++] = dt;
      }
      last = ts;
      if (n >= maxFrames || performance.now() - start > maxMs) {
        clearTimeout(timer);
        finish();
        return;
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}

export class FramePacer {
  constructor(onFrame) {
    this._onFrame = onFrame;
    this._running = false;
    this._raf = 0;
    this._lastTs = 0;
    this.latestDt = 0;
    this.baseline = 16.667;
    this.divisor = 1;
    this._lastRenderTs = -1;
    this._evenCounter = 0;
    this._iv = new Float32Array(120);
    this._scratch = new Float32Array(120);
    this._ivIndex = 0;
    this._ivCount = 0;
    this._loop = this._loop.bind(this);
  }

  get running() { return this._running; }

  setBaseline(ms) {
    if (ms >= 2.5 && ms <= 60) this.baseline = ms;
  }

  start() {
    if (this._running) return;
    this._running = true;
    this._lastTs = 0;
    this._lastRenderTs = -1;
    this.latestDt = 0;
    this._raf = requestAnimationFrame(this._loop);
  }

  stop() {
    this._running = false;
    if (this._raf) {
      cancelAnimationFrame(this._raf);
      this._raf = 0;
    }
    this._lastTs = 0;
    this.latestDt = 0;
  }

  _pushInterval(dt) {
    if (!(dt > 0.4 && dt < 90)) return;
    this._iv[this._ivIndex] = dt;
    this._ivIndex = (this._ivIndex + 1) % this._iv.length;
    if (this._ivCount < this._iv.length) this._ivCount += 1;
  }

  _loop(ts) {
    this._raf = 0;
    if (!this._running) return;
    let dt = 0;
    if (this._lastTs > 0) {
      dt = ts - this._lastTs;
      if (dt > 100) dt = 100;
      this._pushInterval(dt);
    }
    this._lastTs = ts;
    this.latestDt = dt;
    const keep = this._onFrame(ts, dt);
    if (this._running && keep !== false) {
      this._raf = requestAnimationFrame(this._loop);
    } else {
      this._running = false;
    }
  }

  // Even 模式: 漏拍时按当前实测中位间隔整拍抽帧, 保持运动节奏稳定
  shouldRenderEven(ts) {
    this._evenCounter = (this._evenCounter + 1) % 24;
    if (this._evenCounter === 0) {
      const med = this.percentile(0.5);
      const base = this.baseline > 0 ? this.baseline : 16.667;
      const target = Math.max(1, Math.round(med / (base * 1.15)));
      this.divisor = Math.min(4, Math.max(1, target));
    }
    const gate = (this.baseline > 0 ? this.baseline : 16.667) * this.divisor * 0.8;
    if (this._lastRenderTs < 0 || ts - this._lastRenderTs >= gate) {
      this._lastRenderTs = ts;
      return true;
    }
    return false;
  }

  percentile(p) {
    const n = this._ivCount;
    if (n <= 0) return 0;
    const s = this._scratch;
    for (let i = 0; i < n; i += 1) s[i] = this._iv[i];
    for (let i = 1; i < n; i += 1) {
      const v = s[i];
      let j = i - 1;
      while (j >= 0 && s[j] > v) { s[j + 1] = s[j]; j -= 1; }
      s[j + 1] = v;
    }
    const idx = Math.min(n - 1, Math.max(0, Math.floor(p * (n - 1))));
    return s[idx];
  }

  getStatsCount() { return this._ivCount; }
}
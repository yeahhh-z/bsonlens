// 预分配粒子池: 连续 FIFO + 满时压缩(不依赖 baseInstance, 绘制永远单段) + 脏区上传 + 过期裁剪
// 每粒子 16 个 float(64 字节): p0 xy vx vy | p1 birth life size seed | p2 mat int stretch gravity | p3 drag turb colorMix accentMix

export const PARTICLE_STRIDE = 16;
export const PARTICLE_BYTES = PARTICLE_STRIDE * 4;

export class ParticlePool {
  constructor(capacity = 20480) {
    this.capacity = capacity;
    this.data = new Float32Array(capacity * PARTICLE_STRIDE);
    this.head = 0;
    this.start = 0;
    this.count = 0;
    this.frameWritten = 0;
    this.fullDirty = false;
    this.dirtyStart = 0;
    this.dirtyCount = 0;
    this.dirtyStart0 = 0;
    this.dirtyCount0 = 0;
    this.rangeStart0 = 0;
    this.rangeCount0 = 0;
    this._rngState = 0x9e3779b9;
    this._randPool = new Float32Array(65536);
    const arr = this._randPool;
    let s = this._rngState;
    for (let i = 0; i < arr.length; i += 1) {
      s ^= s << 13; s ^= s >>> 17; s ^= s << 5;
      arr[i] = (s >>> 0) / 4294967296;
    }
    this._rngState = s >>> 0;
    this._randIdx = 0;
  }

  rand() {
    this._randIdx = (this._randIdx + 1) & 65535;
    return this._randPool[this._randIdx];
  }

  _compact() {
    const stride = PARTICLE_STRIDE;
    if (this.start > 0 && this.count > 0) {
      this.data.copyWithin(0, this.start * stride, (this.start + this.count) * stride);
    }
    this.start = 0;
    this.head = this.count;
    this.fullDirty = true;
  }

  write(x, y, vx, vy, birth, life, size, seed, mat, intensity, stretch, gravity, drag, turb, colorMix, accentMix) {
    if (this.head >= this.capacity) {
      if (this.count >= this.capacity) {
        this.start += 1;
        this.count -= 1;
      }
      this._compact();
    }
    const o = this.head * PARTICLE_STRIDE;
    const d = this.data;
    d[o] = x; d[o + 1] = y; d[o + 2] = vx; d[o + 3] = vy;
    d[o + 4] = birth; d[o + 5] = life; d[o + 6] = size; d[o + 7] = seed;
    d[o + 8] = mat; d[o + 9] = intensity; d[o + 10] = stretch; d[o + 11] = gravity;
    d[o + 12] = drag; d[o + 13] = turb; d[o + 14] = colorMix; d[o + 15] = accentMix;
    this.head += 1;
    this.count += 1;
    this.frameWritten += 1;
  }

  beginDirty() {
    this.dirtyStart = this.head;
    this.frameWritten = 0;
  }

  finalizeDirty() {
    const n = Math.min(this.frameWritten, this.capacity);
    if (n <= 0) {
      this.dirtyStart0 = 0; this.dirtyCount0 = 0; this.dirtyCount = 0;
      return;
    }
    this.dirtyStart0 = this.dirtyStart;
    this.dirtyCount0 = Math.min(n, Math.max(0, this.capacity - this.dirtyStart));
    this.dirtyCount = n;
  }

  updateRanges() {
    if (this.count <= 0) {
      this.rangeStart0 = 0; this.rangeCount0 = 0;
      return;
    }
    this.rangeStart0 = this.start;
    this.rangeCount0 = this.count;
  }

  prune(simTime) {
    while (this.count > 0) {
      const o = this.start * PARTICLE_STRIDE;
      const birth = this.data[o + 4];
      const life = this.data[o + 5];
      if (birth + life < simTime) {
        this.start += 1;
        this.count -= 1;
      } else {
        break;
      }
    }
    if (this.count === 0) {
      this.start = 0;
      this.head = 0;
    }
    this.updateRanges();
    return this.count;
  }

  clear() {
    this.count = 0;
    this.head = 0;
    this.start = 0;
    this.frameWritten = 0;
    this.updateRanges();
    this.dirtyStart0 = 0; this.dirtyCount0 = 0; this.dirtyCount = 0;
  }
}
// Overdrive 公共入口: 模块顶层零副作用, 首次 init 才创建引擎
import { OverdriveEngine } from './OverdriveEngine.js';

let engine = null;

export const Overdrive = {
  // 幂等初始化; 返回 false 表示 WebGL2/上下文不可用, 调用方应回退
  init(cfg) {
    if (!engine) engine = new OverdriveEngine();
    engine.configure(cfg || {});
    return engine.start();
  },

  configure(cfg) {
    if (!engine) return false;
    engine.configure(cfg || {});
    return true;
  },

  emit(kind, domEl, opts) {
    if (!engine) return false;
    return engine.emit(kind, domEl, opts || null);
  },

  preview(point) {
    if (!engine) return false;
    return engine.preview(point || null);
  },

  setQuality(q) {
    if (!engine) return false;
    return engine.setQuality(q);
  },

  setEnabled(on) {
    if (!on) {
      if (engine) {
        engine.destroy();
        engine = null;
      }
      return true;
    }
    if (!engine) engine = new OverdriveEngine();
    return engine.start();
  },

  destroy() {
    if (engine) {
      engine.destroy();
      engine = null;
    }
  },

  isActive() {
    return !!(engine && engine.state === 3);
  },

  isReady() {
    return !!(engine && engine.state !== 0 && engine.renderer && !engine.renderer.lost);
  },

  getDiagnostics() {
    if (!engine) {
      return {
        state: 'off', running: false, particles: 0, activeEmitters: 0,
        webgl2: false, canvas: null, renderer: null, hover: { target: false, alpha: 0, hasTarget: false },
      };
    }
    return engine.getDiagnostics();
  },
};

export default Overdrive;
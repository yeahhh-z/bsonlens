// WebGL2 分层渲染器
// 管线: 体积层(DRS 低清 viewport) -> 场景 HDR 合成(体积 + 清晰粒子 + 水冠/光环/悬停) -> 可关闭 Bloom -> 色调映射与弹窗 SDF 避让
// 上下文参数关闭 antialias/depth/stencil/preserveDrawingBuffer, 拒绝软件渲染回退
// 渲染循环内不产生任何新对象, 全部 uniform 与 draw 目标复用预分配资源

import { particleVert } from './shaders/particle.vert.glsl.js';
import { particleFrag } from './shaders/particle.frag.glsl.js';
import { crownVert } from './shaders/crown.vert.glsl.js';
import { crownFrag } from './shaders/crown.frag.glsl.js';
import { postVert } from './shaders/post.vert.glsl.js';
import { postFrag } from './shaders/post.frag.glsl.js';
import { structureVert } from './shaders/structure.vert.glsl.js';
import { structureFrag } from './shaders/structure.frag.glsl.js';
import { createLutTextureData, createNoiseTextureData } from './materials/lut.js';
import { PARTICLE_BYTES, PARTICLE_STRIDE } from './ParticlePool.js';

const CTX_ATTRS = {
  alpha: true,
  premultipliedAlpha: true,
  antialias: false,
  depth: false,
  stencil: false,
  preserveDrawingBuffer: false,
  failIfMajorPerformanceCaveat: true,
  powerPreference: 'default',
};

const PARTICLE_UNIFORMS = [
  'u_time', 'u_layer', 'u_viewportW', 'u_viewportH', 'u_noise', 'u_lut',
  'u_smokeColor', 'u_cryoColor', 'u_accent', 'u_errColor', 'u_light', 'u_volAlpha', 'u_fade',
];
const CROWN_UNIFORMS = [
  'u_mode', 'u_viewportW', 'u_viewportH', 'u_center', 'u_radius', 'u_aspectY', 'u_rect',
  'u_progress', 'u_seed', 'u_spike', 'u_color', 'u_accent', 'u_alpha', 'u_light', 'u_time',
  'u_stroke', 'u_size', 'u_seed2', 'u_noise', 'u_fade',
];
const POST_UNIFORMS = [
  'u_tex', 'u_tex2', 'u_tex3', 'u_mode', 'u_texel', 'u_dir', 'u_srcScale', 'u_resolution',
  'u_intensity', 'u_threshold', 'u_exposure', 'u_bloom1', 'u_bloom2', 'u_alphaKeep', 'u_modalOn',
  'u_modalFeather', 'u_modalRect',
];
const STRUCT_UNIFORMS = [
  'u_mode', 'u_quad', 'u_rect', 'u_p', 'u_color1', 'u_color2', 'u_age', 'u_life',
  'u_seed', 'u_gain', 'u_light', 'u_fade', 'u_noise', 'u_lut', 'u_viewportW', 'u_viewportH', 'u_margin',
];

function buildGrid(segments, rings) {
  const verts = new Float32Array(segments * rings * 6 * 2);
  let o = 0;
  for (let j = 0; j < rings; j += 1) {
    for (let i = 0; i < segments; i += 1) {
      const u0 = i / segments; const u1 = (i + 1) / segments;
      const v0 = j / rings; const v1 = (j + 1) / rings;
      verts[o++] = u0; verts[o++] = v0;
      verts[o++] = u1; verts[o++] = v0;
      verts[o++] = u1; verts[o++] = v1;
      verts[o++] = u0; verts[o++] = v0;
      verts[o++] = u1; verts[o++] = v1;
      verts[o++] = u0; verts[o++] = v1;
    }
  }
  return verts;
}

export class RendererWebGL2 {
  constructor(canvas, pool, gl) {
    this.canvas = canvas;
    this.pool = pool;
    this.gl = gl;
    this.lost = false;
    this.lostCount = 0;
    this.restoredCount = 0;
    this.onLost = null;
    this.onRestored = null;
    this.programsReady = false;
    this.vw = 0; this.vh = 0;
    this.dpr = 1; this.pixelRatio = 1;
    this.sceneW = 0; this.sceneH = 0;
    this.volMaxW = 16; this.volMaxH = 16;
    this.hdr = false;
    this.colorFormat = gl.RGBA8;
    this.colorType = gl.UNSIGNED_BYTE;
    this.rendererInfo = { renderer: '', software: false, timerQuery: false, hdr: false };
    this._lutData = createLutTextureData(256);
    this._noiseData = createNoiseTextureData(256);
    this._gridVerts = buildGrid(96, 5);
    this.gridVertexCount = this._gridVerts.length / 2;
    this._forceUpload = true;
    this.timerExt = null;
    this.timerQueries = [];
    this.timerState = new Int32Array(6);
    this.activeTimer = -1;
    this.gpuMs = -1;
    this._lostHandler = (e) => {
      if (e && e.preventDefault) e.preventDefault();
      this.lost = true;
      this.lostCount += 1;
      this.programsReady = false;
      if (this.onLost) this.onLost();
    };
    this._restoredHandler = () => {
      this.lost = false;
      this.restoredCount += 1;
      const ok = this._initResources();
      if (ok) {
        this._forceUpload = true;
        if (this.sceneW > 0) this._allocateTargets();
      }
      if (this.onRestored) this.onRestored(ok);
    };
  }

  static create(canvas, pool) {
    let gl = null;
    try {
      gl = canvas.getContext('webgl2', CTX_ATTRS);
    } catch (e) {
      gl = null;
    }
    if (!gl) return null;
    const renderer = new RendererWebGL2(canvas, pool, gl);
    if (!renderer._initResources()) {
      renderer.destroy();
      return null;
    }
    canvas.addEventListener('webglcontextlost', renderer._lostHandler, false);
    canvas.addEventListener('webglcontextrestored', renderer._restoredHandler, false);
    return renderer;
  }

  _compile(type, src) {
    const gl = this.gl;
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      console.error('[overdrive] shader 编译失败:', gl.getShaderInfoLog(sh));
      gl.deleteShader(sh);
      return null;
    }
    return sh;
  }

  _link(vsSrc, fsSrc) {
    const gl = this.gl;
    const vs = this._compile(gl.VERTEX_SHADER, vsSrc);
    if (!vs) return null;
    const fs = this._compile(gl.FRAGMENT_SHADER, fsSrc);
    if (!fs) { gl.deleteShader(vs); return null; }
    const prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      console.error('[overdrive] program 链接失败:', gl.getProgramInfoLog(prog));
      gl.deleteProgram(prog);
      return null;
    }
    return prog;
  }

  _locs(prog, names) {
    const gl = this.gl;
    const out = {};
    for (let i = 0; i < names.length; i += 1) out[names[i]] = gl.getUniformLocation(prog, names[i]);
    return out;
  }

  _createTarget() {
    const gl = this.gl;
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    return { tex, fbo, w: 0, h: 0 };
  }

  _initResources() {
    const gl = this.gl;
    if (!gl) return false;
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    let rendererName = '';
    try {
      rendererName = String(dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER));
    } catch (e) { rendererName = ''; }
    const software = /swiftshader|llvmpipe|software|basic render/i.test(rendererName);
    this.hdr = !!(gl.getExtension('EXT_color_buffer_float') || gl.getExtension('EXT_color_buffer_half_float'));
    this.colorFormat = this.hdr ? gl.RGBA16F : gl.RGBA8;
    this.colorType = this.hdr ? gl.HALF_FLOAT : gl.UNSIGNED_BYTE;

    const pv = this._link(particleVert, particleFrag);
    const cv = this._link(crownVert, crownFrag);
    const so = this._link(structureVert, structureFrag);
    const po = this._link(postVert, postFrag);
    if (!pv || !cv || !so || !po) return false;
    this.particleProg = pv;
    this.crownProg = cv;
    this.structProg = so;
    this.postProg = po;
    this.pu = this._locs(pv, PARTICLE_UNIFORMS);
    this.cu = this._locs(cv, CROWN_UNIFORMS);
    this.su = this._locs(so, STRUCT_UNIFORMS);
    this.po = this._locs(po, POST_UNIFORMS);

    // LUT 256x4
    this.lutTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.lutTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 256, 4, 0, gl.RGBA, gl.UNSIGNED_BYTE, this._lutData);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    // 无缝噪声 256x256, REPEAT + LINEAR
    this.noiseTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.noiseTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 256, 256, 0, gl.RGBA, gl.UNSIGNED_BYTE, this._noiseData);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);

    const quadVerts = new Float32Array([-1, -1, 1, -1, -1, 1, 1, -1, 1, 1, -1, 1]);
    const unitVerts = new Float32Array([0, 0, 1, 0, 0, 1, 1, 0, 1, 1, 0, 1]);

    this.quadVBO = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadVBO);
    gl.bufferData(gl.ARRAY_BUFFER, quadVerts, gl.STATIC_DRAW);

    this.unitQuadVBO = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.unitQuadVBO);
    gl.bufferData(gl.ARRAY_BUFFER, unitVerts, gl.STATIC_DRAW);

    this.gridVBO = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.gridVBO);
    gl.bufferData(gl.ARRAY_BUFFER, this._gridVerts, gl.STATIC_DRAW);

    this.poolVBO = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.poolVBO);
    gl.bufferData(gl.ARRAY_BUFFER, this.pool.capacity * PARTICLE_BYTES, gl.DYNAMIC_DRAW);

    // 粒子实例 VAO
    this.particleVAO = gl.createVertexArray();
    gl.bindVertexArray(this.particleVAO);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadVBO);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.vertexAttribDivisor(0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.poolVBO);
    for (let i = 1; i <= 4; i += 1) {
      gl.enableVertexAttribArray(i);
      gl.vertexAttribPointer(i, 4, gl.FLOAT, false, PARTICLE_BYTES, (i - 1) * 16);
      gl.vertexAttribDivisor(i, 1);
    }
    this._poolVaoStart = 0;

    // 水冠网格 VAO
    this.crownGridVAO = gl.createVertexArray();
    gl.bindVertexArray(this.crownGridVAO);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.gridVBO);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    // 单位四边形 VAO(光环/扫描框/后期共用)
    this.quadVAO = gl.createVertexArray();
    gl.bindVertexArray(this.quadVAO);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.unitQuadVBO);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);

    // 目标 FBO(tex 引用在 resize 中分配存储)
    this.scene = this._createTarget();
    this.vol = this._createTarget();
    this.bloomA = this._createTarget();
    this.bloomB = this._createTarget();
    this.bloomC = this._createTarget();
    this.bloomD = this._createTarget();

    // GPU timer query 池
    this.timerQueries = [];
    this.timerState = new Int32Array(6);
    this.activeTimer = -1;
    this.gpuMs = -1;
    this.timerExt = null;
    try {
      this.timerExt = gl.getExtension('EXT_disjoint_timer_query_webgl2');
      if (this.timerExt) {
        for (let i = 0; i < 6; i += 1) {
          const q = gl.createQuery();
          if (!q) { this.timerExt = null; break; }
          this.timerQueries.push(q);
        }
        if (!this.timerExt) this.timerQueries.length = 0;
      }
    } catch (e) {
      this.timerExt = null;
      this.timerQueries.length = 0;
    }

    this.rendererInfo = {
      renderer: rendererName,
      software,
      timerQuery: !!this.timerExt,
      hdr: this.hdr,
    };
    this.programsReady = true;
    return true;
  }

  _allocTarget(target, w, h) {
    const gl = this.gl;
    target.w = w;
    target.h = h;
    gl.bindTexture(gl.TEXTURE_2D, target.tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, this.colorFormat, w, h, 0, gl.RGBA, this.colorType, null);
  }

  _allocateTargets() {
    const gl = this.gl;
    const W = this.sceneW;
    const H = this.sceneH;
    if (!(W > 0 && H > 0) || !this.programsReady) return false;
    this.volMaxW = Math.max(16, Math.ceil(W * 0.5));
    this.volMaxH = Math.max(16, Math.ceil(H * 0.5));
    const bW = Math.max(8, Math.ceil(W * 0.5));
    const bH = Math.max(8, Math.ceil(H * 0.5));
    const cW = Math.max(4, Math.ceil(W * 0.25));
    const cH = Math.max(4, Math.ceil(H * 0.25));
    for (let attempt = 0; attempt < 2; attempt += 1) {
      this._allocTarget(this.scene, W, H);
      this._allocTarget(this.vol, this.volMaxW, this.volMaxH);
      this._allocTarget(this.bloomA, bW, bH);
      this._allocTarget(this.bloomB, bW, bH);
      this._allocTarget(this.bloomC, cW, cH);
      this._allocTarget(this.bloomD, cW, cH);
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.scene.fbo);
      const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      if (status === gl.FRAMEBUFFER_COMPLETE) {
        if (this.rendererInfo) this.rendererInfo.hdr = this.hdr;
        return true;
      }
      if (attempt === 0 && this.hdr) {
        this.hdr = false;
        this.colorFormat = gl.RGBA8;
        this.colorType = gl.UNSIGNED_BYTE;
        continue;
      }
      break;
    }
    return false;
  }

  resize(vw, vh, dpr, dprCap) {
    if (!(vw > 0 && vh > 0)) return false;
    const cap = dprCap > 0 ? dprCap : 2;
    const eff = Math.max(0.5, Math.min(dpr || 1, cap));
    const W = Math.max(2, Math.round(vw * eff));
    const H = Math.max(2, Math.round(vh * eff));
    this.vw = vw;
    this.vh = vh;
    this.dpr = dpr || 1;
    this.pixelRatio = eff;
    this.canvas.width = W;
    this.canvas.height = H;
    this.canvas.style.width = vw + 'px';
    this.canvas.style.height = vh + 'px';
    if (W === this.sceneW && H === this.sceneH && this.scene.w === W) return true;
    this.sceneW = W;
    this.sceneH = H;
    return this._allocateTargets();
  }

  _beginGpuTimer() {
    this.gpuMs = -1;
    this.activeTimer = -1;
    if (!this.timerExt) return;
    this._pollGpuTimer();
    const st = this.timerState;
    for (let i = 0; i < this.timerQueries.length; i += 1) {
      if (st[i] === 0) {
        try {
          this.gl.beginQuery(this.timerExt.TIME_ELAPSED_EXT, this.timerQueries[i]);
          st[i] = 1;
          this.activeTimer = i;
        } catch (e) {
          this.timerExt = null;
        }
        return;
      }
    }
  }

  _endGpuTimer() {
    if (!this.timerExt || this.activeTimer < 0) return;
    try {
      this.gl.endQuery(this.timerExt.TIME_ELAPSED_EXT);
      this.timerState[this.activeTimer] = 2;
    } catch (e) { /* ignore */ }
    this.activeTimer = -1;
  }

  _pollGpuTimer() {
    if (!this.timerExt) return;
    const gl = this.gl;
    for (let i = 0; i < this.timerQueries.length; i += 1) {
      if (this.timerState[i] !== 2) continue;
      try {
        const avail = gl.getQueryParameter(this.timerQueries[i], this.timerExt.QUERY_RESULT_AVAILABLE);
        if (!avail) continue;
        const disjoint = gl.getParameter(this.timerExt.GPU_DISJOINT_EXT);
        if (!disjoint) {
          const ns = gl.getQueryParameter(this.timerQueries[i], this.timerExt.QUERY_RESULT);
          const ms = Number(ns) / 1e6;
          if (Number.isFinite(ms) && ms >= 0 && ms < 200) this.gpuMs = ms;
        }
        this.timerState[i] = 0;
      } catch (e) {
        this.timerState[i] = 0;
      }
    }
  }

  consumeGpuMs() {
    const v = this.gpuMs;
    this.gpuMs = -1;
    return v;
  }

  _bindTarget(target, w, h) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, target.fbo);
    gl.viewport(0, 0, w, h);
  }

  _drawParticleLayer(layer, frame) {
    const p = this.pool;
    if (p.rangeCount0 <= 0) return 0;
    const gl = this.gl;
    const u = this.pu;
    const pal = frame.palette;
    gl.useProgram(this.particleProg);
    gl.uniform1f(u.u_time, frame.simTime);
    gl.uniform1f(u.u_layer, layer);
    gl.uniform1f(u.u_viewportW, frame.vw);
    gl.uniform1f(u.u_viewportH, frame.vh);
    gl.uniform3f(u.u_smokeColor, pal.smoke[0], pal.smoke[1], pal.smoke[2]);
    gl.uniform3f(u.u_cryoColor, pal.cryo[0], pal.cryo[1], pal.cryo[2]);
    gl.uniform3f(u.u_accent, pal.accent[0], pal.accent[1], pal.accent[2]);
    const errC = frame.errColor || (pal && pal.err);
    if (errC) gl.uniform3f(u.u_errColor, errC[0], errC[1], errC[2]);
    else gl.uniform3f(u.u_errColor, 1.0, 0.44, 0.4);
    gl.uniform1f(u.u_light, pal.light);
    gl.uniform1f(u.u_volAlpha, pal.volAlpha);
    gl.uniform1f(u.u_fade, frame.fade);
    gl.uniform1i(u.u_lut, 0);
    gl.uniform1i(u.u_noise, 1);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.lutTex);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.noiseTex);
    gl.enable(gl.BLEND);
    gl.blendEquation(gl.FUNC_ADD);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    gl.bindVertexArray(this.particleVAO);
    if (this._poolVaoStart !== p.rangeStart0) {
      this._poolVaoStart = p.rangeStart0;
      const baseByte = p.rangeStart0 * PARTICLE_BYTES;
      for (let i = 1; i <= 4; i += 1) {
        gl.vertexAttribPointer(i, 4, gl.FLOAT, false, PARTICLE_BYTES, baseByte + (i - 1) * 16);
      }
    }
    gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, p.rangeCount0);
    return 1;
  }

  _drawCrowns(frame, rings, crowns) {
    const gl = this.gl;
    const u = this.cu;
    const pal = frame.palette;
    let calls = 0;
    gl.useProgram(this.crownProg);
    gl.uniform1f(u.u_viewportW, frame.vw);
    gl.uniform1f(u.u_viewportH, frame.vh);
    gl.uniform1f(u.u_light, pal.light);
    gl.uniform1f(u.u_time, frame.simTime);
    gl.uniform1f(u.u_fade, frame.fade);
    gl.uniform3f(u.u_accent, pal.accent[0], pal.accent[1], pal.accent[2]);
    gl.uniform1i(u.u_noise, 1);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.noiseTex);
    gl.enable(gl.BLEND);
    gl.blendEquation(gl.FUNC_ADD);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);

    for (let i = 0; i < crowns.length; i += 1) {
      const c = crowns[i];
      if (!c.active) continue;
      const age = frame.simTime - c.birth;
      if (age >= c.life) { c.active = false; continue; }
      if (age < 0) continue;
      const p = age / c.life;
      gl.uniform1i(u.u_mode, 0);
      gl.uniform2f(u.u_center, c.x, c.y);
      gl.uniform1f(u.u_radius, c.radius);
      gl.uniform1f(u.u_aspectY, c.aspectY);
      gl.uniform1f(u.u_progress, p);
      gl.uniform1f(u.u_seed, c.seed);
      gl.uniform1f(u.u_spike, c.spike);
      gl.uniform3f(u.u_color, c.r, c.g, c.b);
      gl.uniform1f(u.u_alpha, c.alpha);
      gl.uniform2f(u.u_seed2, c.seed, c.seed * 0.37 + 0.11);
      gl.bindVertexArray(this.crownGridVAO);
      gl.drawArrays(gl.TRIANGLES, 0, this.gridVertexCount);
      calls += 1;
    }

    for (let i = 0; i < rings.length; i += 1) {
      const r = rings[i];
      if (!r.active) continue;
      const age = frame.simTime - r.birth;
      if (age >= r.life) { r.active = false; continue; }
      if (age < 0) continue;
      const p = age / r.life;
      const w = r.maxR * 2;
      const h = r.maxR * 2 * r.aspect;
      gl.uniform1i(u.u_mode, 1);
      gl.uniform4f(u.u_rect, r.x - r.maxR, r.y - r.maxR * r.aspect, w, h);
      gl.uniform1f(u.u_progress, p);
      gl.uniform1f(u.u_stroke, Math.max(0.006, (r.thickness / Math.max(8, r.maxR)) * (1.0 - 0.25 * p)));
      gl.uniform3f(u.u_color, r.r, r.g, r.b);
      gl.uniform1f(u.u_alpha, r.alpha);
      gl.uniform2f(u.u_seed2, r.seed, r.seed * 0.61 + 0.07);
      gl.bindVertexArray(this.quadVAO);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
      calls += 1;
    }

    if (frame.hoverActive && frame.hoverAlpha > 0.001) {
      const pad = 5;
      const w = frame.hoverW + pad * 2;
      const h = frame.hoverH + pad * 2;
      gl.uniform1i(u.u_mode, 2);
      gl.uniform4f(u.u_rect, frame.hoverX - pad, frame.hoverY - pad, w, h);
      gl.uniform2f(u.u_size, w, h);
      gl.uniform1f(u.u_alpha, frame.hoverAlpha);
      gl.uniform1f(u.u_progress, 0);
      gl.uniform3f(u.u_color, pal.accent[0], pal.accent[1], pal.accent[2]);
      gl.uniform2f(u.u_seed2, frame.hoverSeed, frame.hoverSeed * 0.53 + 0.21);
      gl.bindVertexArray(this.quadVAO);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
      calls += 1;
    }
    return calls;
  }

  _drawStructures(frame, structs) {
    if (!structs || !this.structProg) return 0;
    let any = false;
    for (let i = 0; i < structs.length; i += 1) {
      const s = structs[i];
      if (s.active && frame.simTime >= s.birth && frame.simTime < s.birth + s.life) { any = true; break; }
    }
    if (!any) return 0;
    const gl = this.gl;
    const su = this.su;
    let calls = 0;
    gl.useProgram(this.structProg);
    gl.bindVertexArray(this.quadVAO);
    gl.enable(gl.BLEND);
    gl.blendEquation(gl.FUNC_ADD);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.noiseTex);
    gl.uniform1i(su.u_noise, 0);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.lutTex);
    gl.uniform1i(su.u_lut, 2);
    gl.uniform1f(su.u_viewportW, frame.vw);
    gl.uniform1f(su.u_viewportH, frame.vh);
    gl.uniform1f(su.u_light, frame.palette.light);
    gl.uniform1f(su.u_fade, frame.fade);

    for (let i = 0; i < structs.length; i += 1) {
      const s = structs[i];
      if (!s.active) continue;
      const age = frame.simTime - s.birth;
      if (age >= s.life) { s.active = false; continue; }
      if (age < 0) continue;
      const m = s.margin;
      const x = s.x - m, y = s.y - m;
      const w = s.w + m * 2, h = s.h + m * 2;
      if (x > frame.vw || y > frame.vh || x + w < 0 || y + h < 0) continue;
      gl.uniform1i(su.u_mode, s.mode);
      gl.uniform4f(su.u_quad, x, y, w, h);
      gl.uniform4f(su.u_rect, s.x, s.y, s.w, s.h);
      gl.uniform4f(su.u_p, s.p1, s.p2, s.p3, s.p4);
      gl.uniform3f(su.u_color1, s.r1, s.g1, s.b1);
      gl.uniform3f(su.u_color2, s.r2, s.g2, s.b2);
      gl.uniform1f(su.u_age, age);
      gl.uniform1f(su.u_life, s.life);
      gl.uniform1f(su.u_seed, s.seed);
      gl.uniform1f(su.u_gain, s.gain);
      gl.uniform1f(su.u_margin, m);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
      calls += 1;
    }
    return calls;
  }

  render(pool, governor, frame, rings, crowns, structs) {
    const gl = this.gl;
    if (this.lost || !this.programsReady || !gl || this.sceneW <= 0) return 0;
    const W = this.sceneW;
    const H = this.sceneH;
    if (this.vol.w === 0) return 0;
    let calls = 0;

    // 粒子脏区上传: 常规双段/单段, 压缩或上下文恢复时整池重传
    gl.bindBuffer(gl.ARRAY_BUFFER, this.poolVBO);
    if (pool.fullDirty || this._forceUpload) {
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, pool.data, 0, pool.capacity * PARTICLE_STRIDE);
      pool.fullDirty = false;
      this._forceUpload = false;
      pool.dirtyCount = 0;
    } else if (pool.dirtyCount > 0) {
      const s0 = pool.dirtyStart0;
      const c0 = pool.dirtyCount0;
      if (c0 > 0) {
        gl.bufferSubData(gl.ARRAY_BUFFER, s0 * PARTICLE_BYTES, pool.data, s0 * PARTICLE_STRIDE, c0 * PARTICLE_STRIDE);
      }
      pool.dirtyCount = 0;
    }

    this._beginGpuTimer();

    const volW = Math.max(8, Math.min(this.volMaxW, Math.round(W * frame.volScale)));
    const volH = Math.max(8, Math.min(this.volMaxH, Math.round(H * frame.volScale)));

    // 1. 体积层(低清 viewport, DRS 缩放)
    this._bindTarget(this.vol, volW, volH);
    gl.disable(gl.BLEND);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    calls += this._drawParticleLayer(0, frame);

    // 2. 场景 HDR 清屏
    this._bindTarget(this.scene, W, H);
    gl.disable(gl.BLEND);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);

    // 3. 体积层合成到场景(预乘 alpha)
    const po = this.po;
    gl.useProgram(this.postProg);
    gl.uniform1i(po.u_mode, 0);
    gl.uniform2f(po.u_srcScale, volW / this.volMaxW, volH / this.volMaxH);
    gl.uniform1f(po.u_intensity, 1.0);
    gl.uniform1i(po.u_tex, 0);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.vol.tex);
    gl.enable(gl.BLEND);
    gl.blendEquation(gl.FUNC_ADD);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.bindVertexArray(this.quadVAO);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    calls += 1;

    // 4. 清晰粒子层
    calls += this._drawParticleLayer(1, frame);

    // 5. 水冠 / 冲击波光环 / 行悬停扫描框 / 表格结构互动层
    calls += this._drawCrowns(frame, rings, crowns);
    calls += this._drawStructures(frame, structs);

    // 6. Bloom(随质量档位 0/1/2 级)
    const levels = frame.bloomLevels | 0;
    let useBloomA = false;
    let useBloomC = false;
    if (levels > 0) {
      gl.disable(gl.BLEND);
      gl.useProgram(this.postProg);
      gl.uniform2f(po.u_srcScale, 1, 1);
      gl.uniform1i(po.u_tex, 0);
      gl.bindVertexArray(this.quadVAO);

      // 亮部提取 scene -> bloomA
      this._bindTarget(this.bloomA, this.bloomA.w, this.bloomA.h);
      gl.uniform1i(po.u_mode, 1);
      gl.uniform1f(po.u_threshold, 0.86);
      gl.uniform1f(po.u_intensity, 1.0);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.scene.tex);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
      calls += 1;

      // 高斯 H blur bloomA -> bloomB
      this._bindTarget(this.bloomB, this.bloomB.w, this.bloomB.h);
      gl.uniform1i(po.u_mode, 2);
      gl.uniform2f(po.u_texel, 1 / this.bloomA.w, 1 / this.bloomA.h);
      gl.uniform2f(po.u_dir, 1, 0);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.bloomA.tex);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
      calls += 1;

      // 高斯 V blur bloomB -> bloomA
      this._bindTarget(this.bloomA, this.bloomA.w, this.bloomA.h);
      gl.uniform1i(po.u_mode, 2);
      gl.uniform2f(po.u_texel, 1 / this.bloomB.w, 1 / this.bloomB.h);
      gl.uniform2f(po.u_dir, 0, 1);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.bloomB.tex);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
      calls += 1;
      useBloomA = true;

      if (levels >= 2) {
        // 降采样 bloomA -> bloomC (居中拷贝)
        this._bindTarget(this.bloomC, this.bloomC.w, this.bloomC.h);
        gl.uniform1i(po.u_mode, 2);
        gl.uniform2f(po.u_dir, 0, 0);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, this.bloomA.tex);
        gl.drawArrays(gl.TRIANGLES, 0, 6);
        calls += 1;
        // H blur bloomC -> bloomD
        this._bindTarget(this.bloomD, this.bloomD.w, this.bloomD.h);
        gl.uniform1i(po.u_mode, 2);
        gl.uniform2f(po.u_texel, 1 / this.bloomC.w, 1 / this.bloomC.h);
        gl.uniform2f(po.u_dir, 1, 0);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, this.bloomC.tex);
        gl.drawArrays(gl.TRIANGLES, 0, 6);
        calls += 1;
        // V blur bloomD -> bloomC
        this._bindTarget(this.bloomC, this.bloomC.w, this.bloomC.h);
        gl.uniform1i(po.u_mode, 2);
        gl.uniform2f(po.u_texel, 1 / this.bloomD.w, 1 / this.bloomD.h);
        gl.uniform2f(po.u_dir, 0, 1);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, this.bloomD.tex);
        gl.drawArrays(gl.TRIANGLES, 0, 6);
        calls += 1;
        useBloomC = true;
      }
    }

    // 7. 最终合成到默认帧缓冲(透明底, 叠在 DOM 上)
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.disable(gl.BLEND);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(this.postProg);
    gl.uniform1i(po.u_mode, 3);
    gl.uniform2f(po.u_srcScale, 1, 1);
    gl.uniform1f(po.u_exposure, frame.exposure);
    gl.uniform1f(po.u_bloom1, useBloomA ? frame.bloomStrength : 0);
    gl.uniform1f(po.u_bloom2, useBloomC ? frame.bloomStrength * 0.75 : 0);
    gl.uniform1f(po.u_alphaKeep, frame.palette.light ? 0.78 : 0.0);
    gl.uniform1f(po.u_modalOn, frame.modalOn > 0.5 ? 1 : 0);
    gl.uniform1f(po.u_modalFeather, frame.modalFeather);
    gl.uniform4f(po.u_modalRect, frame.modalX, frame.modalY, frame.modalW, frame.modalH);
    gl.uniform2f(po.u_resolution, frame.vw, frame.vh);
    gl.uniform1i(po.u_tex, 0);
    gl.uniform1i(po.u_tex2, 1);
    gl.uniform1i(po.u_tex3, 2);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.scene.tex);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, useBloomA ? this.bloomA.tex : this.scene.tex);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, useBloomC ? this.bloomC.tex : (useBloomA ? this.bloomA.tex : this.scene.tex));
    gl.bindVertexArray(this.quadVAO);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    calls += 1;

    this._endGpuTimer();
    return calls;
  }

  _disposeResources() {
    const gl = this.gl;
    if (!gl) return;
    try {
      const progs = [this.particleProg, this.crownProg, this.postProg, this.structProg];
      for (let i = 0; i < progs.length; i += 1) if (progs[i]) gl.deleteProgram(progs[i]);
      const bufs = [this.quadVBO, this.unitQuadVBO, this.gridVBO, this.poolVBO];
      for (let i = 0; i < bufs.length; i += 1) if (bufs[i]) gl.deleteBuffer(bufs[i]);
      const vaos = [this.particleVAO, this.crownGridVAO, this.quadVAO];
      for (let i = 0; i < vaos.length; i += 1) if (vaos[i]) gl.deleteVertexArray(vaos[i]);
      const texs = [this.lutTex, this.noiseTex];
      for (let i = 0; i < texs.length; i += 1) if (texs[i]) gl.deleteTexture(texs[i]);
      const targets = [this.scene, this.vol, this.bloomA, this.bloomB, this.bloomC, this.bloomD];
      for (let i = 0; i < targets.length; i += 1) {
        const t = targets[i];
        if (t) {
          if (t.tex) gl.deleteTexture(t.tex);
          if (t.fbo) gl.deleteFramebuffer(t.fbo);
        }
      }
      for (let i = 0; i < this.timerQueries.length; i += 1) if (this.timerQueries[i]) gl.deleteQuery(this.timerQueries[i]);
    } catch (e) { /* 上下文已丢失时忽略 */ }
  }

  destroy() {
    const canvas = this.canvas;
    if (canvas) {
      canvas.removeEventListener('webglcontextlost', this._lostHandler, false);
      canvas.removeEventListener('webglcontextrestored', this._restoredHandler, false);
    }
    const gl = this.gl;
    this._disposeResources();
    if (gl && !this.lost) {
      try {
        const lose = gl.getExtension('WEBGL_lose_context');
        if (lose) lose.loseContext();
      } catch (e) { /* ignore */ }
    }
    this.programsReady = false;
    this.gl = null;
    this.canvas = null;
    this.onLost = null;
    this.onRestored = null;
  }
}
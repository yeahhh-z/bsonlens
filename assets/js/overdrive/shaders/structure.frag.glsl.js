// 结构互动层片元着色器: 围绕表格四边外沿的短时精致反馈
// mode 0 周长彗星细轨道, mode 1 向外扩张圆角方波, mode 2 旧行扫描(保留兼容, 引擎不再调用)
// mode 3 边框外沿急冻结晶(外沿限定), mode 4 外沿水花细浪(外沿限定), mode 5 空结果外沿细掠光 + 向外方波
// 所有动画时间包络基于 lifeP = u_age / u_life (0..1) 驱动, 寿命缩放时完整平滑收尾
export const structureFrag = `#version 300 es
precision highp float;
precision highp int;

in vec2 v_css;
out vec4 outColor;

uniform int u_mode;
uniform vec4 u_rect;
uniform vec4 u_p;
uniform vec3 u_color1;
uniform vec3 u_color2;
uniform float u_age;
uniform float u_life;
uniform float u_seed;
uniform float u_gain;
uniform float u_light;
uniform float u_fade;
uniform float u_margin;
uniform sampler2D u_noise;
uniform sampler2D u_lut;

float sdRoundBox(vec2 p, vec2 b, float r) {
  vec2 q = abs(p) - b + vec2(r);
  return min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - r;
}

float sq(float x) { return x * x; }
float hash11(float p) {
  return fract(sin(p * 127.1 + 311.7) * 43758.5453123);
}

// 晶胞级二维随机哈希(Dave Hoskins), 供 Voronoi 特征点偏移使用; 勿用平滑流场 RG 纹理否则退化成方格网
vec2 hash22(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.xx + p3.yz) * p3.zy);
}

// 点相对框线的顺时针周长归一化位置 [0,1): 顶边左->右, 右边上->下, 底边右->左, 左边下->上
float perimU(vec2 p, float x0, float y0, float w, float h) {
  float dt = p.y - y0;
  float db = y0 + h - p.y;
  float dl = p.x - x0;
  float dr = x0 + w - p.x;
  float P = max(1.0, 2.0 * (w + h));
  float s = 0.0;
  if (dt <= db && dt <= dl && dt <= dr) s = p.x - x0;
  else if (dr <= dl && dr <= db) s = w + (p.y - y0);
  else if (db <= dl && db <= dr) s = w + h + (x0 + w - p.x);
  else s = 2.0 * w + h + (y0 + h - p.y);
  return fract(s / P);
}

// mode 0: 沿表格周长跑动的细彗星 + 收敛细轨道
vec4 modeCometOrbit() {
  float x0 = u_rect.x, y0 = u_rect.y, w = u_rect.z, h = u_rect.w;
  vec2 c = vec2(x0 + w * 0.5, y0 + h * 0.5);
  vec2 halfB = vec2(w, h) * 0.5;
  float r = min(12.0, min(halfB.x, halfB.y) * 0.5);
  float d = sdRoundBox(v_css - c, halfB, r);
  float lifeP = clamp(u_age / max(0.01, u_life), 0.0, 1.0);
  float env = smoothstep(0.0, 0.07, lifeP) * (1.0 - smoothstep(0.62, 1.0, lifeP));
  if (env <= 0.001) return vec4(0.0);

  float u = perimU(v_css, x0, y0, w, h);
  int n = int(clamp(u_p.x, 1.0, 24.0));
  float speed = u_p.y;
  float lineW = max(0.8, u_p.z);
  float core = exp(-(d * d) / (2.0 * lineW * lineW));
  float glow = exp(-abs(d) / (lineW * 2.2 + 2.2));

  vec3 acc = vec3(0.0);
  for (int i = 0; i < 24; i++) {
    if (i >= n) break;
    float ph = fract(u_age * speed + float(i) / float(n) + u_seed);
    float delta = fract(ph - u);
    float tail = exp(-delta * 34.0);
    float head = exp(-delta * 460.0);
    float inten = tail * 0.58 + head * 1.7;
    vec3 cc = mix(u_color1, u_color2, clamp(tail * 0.6, 0.0, 1.0));
    cc = mix(cc, vec3(1.0, 0.99, 0.94), clamp(head * 0.7 * (1.0 - u_light), 0.0, 1.0));
    acc += cc * inten;
  }

  float basePipe = core * (0.14 + 0.06 * sin(u * 37.699 - u_age * 11.0));
  vec2 tl = vec2(x0 + r, y0 + r);
  vec2 tr = vec2(x0 + w - r, y0 + r);
  vec2 bl = vec2(x0 + r, y0 + h - r);
  vec2 br = vec2(x0 + w - r, y0 + h - r);
  float dc = min(min(length(v_css - tl), length(v_css - tr)), min(length(v_css - bl), length(v_css - br)));
  float corner = exp(-dc / 10.0) * (0.1 + 0.06 * sin(u_age * 13.0 + u_seed * 6.0));

  // 彗星亮度只贴线核与窄柔光, 防止 perimU 把框外点投影到彗星上拉出垂直光带
  float tightGlow = exp(-abs(d) / (lineW * 1.3 + 1.2));
  vec3 bodyCol = u_color1 * (basePipe + corner * core) + acc * (core + tightGlow * 0.28) * 1.3;
  if (u_light > 0.5) {
    vec3 pigment = mix(u_color1 * 0.82, u_color2 * 0.78, 0.12);
    float a = clamp((core * (0.52 + 0.48 * min(1.0, length(acc) * 0.5)) + tightGlow * 0.1) * env * u_fade, 0.0, 0.92);
    vec3 rgb = pigment * a;
    return vec4(rgb, a);
  }
  vec3 rgb = bodyCol * env * u_gain * 1.15 * u_fade;
  float alpha = clamp(max(max(rgb.r, rgb.g), rgb.b) * 0.75, 0.0, 0.88);
  return vec4(rgb, alpha);
}

// mode 1: 从表格边框向外等距扩张的细圆角矩形方波
vec4 modeBoxWaves() {
  float x0 = u_rect.x, y0 = u_rect.y, w = u_rect.z, h = u_rect.w;
  vec2 c = vec2(x0 + w * 0.5, y0 + h * 0.5);
  vec2 halfB = vec2(w, h) * 0.5;
  float r = min(12.0, min(halfB.x, halfB.y) * 0.5);
  float d0 = sdRoundBox(v_css - c, halfB, r);
  float u = perimU(v_css, x0, y0, w, h);
  float lifeP = clamp(u_age / max(0.01, u_life), 0.0, 1.0);

  int n = int(clamp(u_p.x, 1.0, 6.0));
  float dur = max(0.1, u_p.y);
  float interval = max(0.0, u_p.z);
  float maxEx = max(10.0, u_p.w);
  // 若缩放后寿命不足以容纳全部波次, 按比例压缩 dur/interval 保证在 u_life 内完整播完
  float span = dur + float(n - 1) * interval;
  float spanScale = min(1.0, (u_life * 0.9) / max(0.05, span));

  vec3 acc = vec3(0.0);
  for (int i = 0; i < 6; i++) {
    if (i >= n) break;
    float t = (u_age - float(i) * interval * spanScale) / max(0.05, dur * spanScale);
    if (t < 0.0 || t > 1.0) continue;
    float ease = 1.0 - pow(1.0 - t, 2.6);
    float ex = maxEx * ease;
    float db = abs(sdRoundBox(v_css - c, halfB + vec2(ex), r + ex * 0.35));
    float th = mix(1.0, 2.3, t);
    float ring = exp(-(db * db) / (0.75 * th * th));
    float aura = exp(-db / (th * 1.6 + 2.2)) * 0.07;
    float flow = 0.86 + 0.14 * sin(u * 43.982 - u_age * 24.0 + float(i) * 2.1);
    float env = pow(1.0 - t, 1.7) * smoothstep(0.0, 0.04, t);
    acc += mix(u_color1, u_color2, t * 0.6) * (ring + aura) * flow * env;
  }

  vec3 rgb = acc * u_gain * u_fade;
  if (u_light > 0.5) {
    float a = clamp(max(max(rgb.r, rgb.g), rgb.b) * 0.62, 0.0, 0.62);
    vec3 pigment = mix(u_color1, u_color2, 0.15) * 0.85;
    return vec4(pigment * a, a);
  }
  float alpha = clamp(max(max(rgb.r, rgb.g), rgb.b) * 0.78, 0.0, 0.88);
  return vec4(rgb, alpha);
}

// mode 2: 旧行扫描 (保留编译与向后兼容, 引擎不再调用)
vec4 modeRowScan() {
  float x0 = u_rect.x, y0 = u_rect.y, w = u_rect.z, h = u_rect.w;
  vec2 c = vec2(x0 + w * 0.5, y0 + h * 0.5);
  vec2 halfB = vec2(w, h) * 0.5;
  float r = min(10.0, min(halfB.x, halfB.y) * 0.5);
  float dIn = sdRoundBox(v_css - c, halfB, r);
  float inside = 1.0 - smoothstep(-10.0, 0.0, dIn);
  if (inside <= 0.001) return vec4(0.0);

  float lifeP = clamp(u_age / max(0.01, u_life), 0.0, 1.0);
  float env = smoothstep(0.0, 0.06, lifeP) * (1.0 - smoothstep(0.7, 1.0, lifeP));
  float rowH = max(12.0, u_p.y);
  float headH = clamp(u_p.z, 0.0, h * 0.5);
  float bodyTop = y0 + headH;
  float rowLocal = mod(max(0.0, v_css.y - bodyTop), rowH);
  float rowBand = exp(-sq((rowLocal - rowH * 0.5) / (rowH * 0.2)));
  float fadeEdge = smoothstep(0.0, 28.0, v_css.x - x0) * (1.0 - smoothstep(w - 28.0, w, v_css.x - x0));

  vec3 col = vec3(0.0);
  if (u_p.x < 0.5) {
    for (int i = 0; i < 3; i++) {
      float ph = fract(lifeP * max(0.5, u_p.w) + float(i) * 0.41);
      float frontY = mix(y0 + h, bodyTop, ph);
      float wave = sin(v_css.x * 0.02 + lifeP * 14.0 + float(i) * 2.3) * 9.0
        + (texture(u_noise, vec2(v_css.x * 0.0028 + lifeP * 0.4, float(i) * 0.23 + u_seed)).b - 0.5) * 20.0;
      float dy = v_css.y - (frontY + wave);
      float core = exp(-(dy * dy) / 70.0);
      float wake = exp(-max(dy, 0.0) / 80.0) * (1.0 - step(dy, 0.0));
      float decay = 1.0 - ph * 0.62;
      vec3 hc = mix(u_color1, u_color2, clamp(dy / 110.0, 0.0, 1.0));
      col += hc * (core * 0.95 + wake * 0.3 * rowBand + wake * 0.12) * decay * fadeEdge * inside;
    }
  } else {
    float ph = fract(lifeP * max(0.5, u_p.w));
    float scanY = mix(bodyTop, y0 + h, ph);
    for (int k = -1; k <= 1; k++) {
      float ly = v_css.y - (scanY + float(k) * rowH * 0.85);
      float strength = k == 0 ? 1.0 : 0.4;
      float lineCore = exp(-(ly * ly) / 3.0);
      float lineHalo = exp(-abs(ly) / 8.0) * 0.26;
      col += mix(u_color1, u_color2, abs(float(k)) * 0.35) * (lineCore * 1.4 + lineHalo) * strength * fadeEdge;
    }
    float rowBandGlow = rowBand * 0.2 * inside;
    col += u_color1 * rowBandGlow * fadeEdge;
  }

  float borderLine = exp(-(dIn * dIn) / 2.2) * 0.3;
  if (u_light > 0.5) {
    float raw = max(max(col.r, col.g), col.b) + borderLine;
    float a = clamp(raw * 0.5 * u_gain * env * u_fade, 0.0, 0.68);
    vec3 pigment = mix(u_color1, col, 0.4);
    return vec4(pigment * a, a);
  }
  vec3 rgb = (col * u_gain + u_color1 * borderLine) * env * u_fade;
  float alpha = clamp(max(max(rgb.r, rgb.g), rgb.b) * 0.75, 0.0, 0.82);
  return vec4(rgb, alpha);
}

// mode 5: 空结果专用贴边细流光 (沿边框外沿单圈掠过, 无扩散方波, 内部零像素)
vec4 modeEdgeSweep() {
  float x0 = u_rect.x, y0 = u_rect.y, w = u_rect.z, h = u_rect.w;
  vec2 c = vec2(x0 + w * 0.5, y0 + h * 0.5);
  vec2 halfB = vec2(w, h) * 0.5;
  float r = min(12.0, min(halfB.x, halfB.y) * 0.5);
  float dOut = sdRoundBox(v_css - c, halfB, r);
  if (dOut < -0.5) return vec4(0.0);
  float lifeP = clamp(u_age / max(0.01, u_life), 0.0, 1.0);

  float u = perimU(v_css, x0, y0, w, h);
  float lineW = 1.3;
  float core = exp(-((dOut - 0.8) * (dOut - 0.8)) / (2.0 * lineW * lineW));
  float tightGlow = exp(-abs(dOut - 0.8) / 2.8);
  float envC = smoothstep(0.0, 0.08, lifeP) * (1.0 - smoothstep(0.75, 1.0, lifeP));
  vec3 acc = vec3(0.0);
  for (int i = 0; i < 2; i++) {
    if (i >= 1) break;
    float ph = fract(lifeP * 1.02 + u_seed);
    float delta = fract(ph - u);
    float tail = exp(-delta * 42.0);
    float head = exp(-delta * 560.0);
    vec3 cc = mix(u_color1, u_color2, clamp(tail * 0.5, 0.0, 1.0));
    cc = mix(cc, vec3(1.0, 0.99, 0.95), clamp(head * 0.45 * (1.0 - u_light), 0.0, 1.0));
    acc += cc * (tail * 0.55 + head * 1.35);
  }
  if (u_light > 0.5) {
    vec3 pig = mix(u_color1 * 0.85, u_color2, 0.2);
    float a = clamp(core * (0.28 + 0.55 * min(1.0, length(acc) * 0.5)) * envC * u_fade, 0.0, 0.72);
    return vec4(pig * a, a);
  }
  vec3 col = acc * (core + tightGlow * 0.22) * envC * u_gain * u_fade;
  float alpha = clamp(max(max(col.r, col.g), col.b) * 0.68, 0.0, 0.8);
  return vec4(col, alpha);
}

// 细冰晶针距离: 稀疏成簇、随机偏移与纤细针形, 不做均匀三角锯齿
float iceConeDist(float s, float depth, float segW, float len, float seedOff, float growth, out float spine, out float tNorm, out float facet) {
  spine = 0.0; tNorm = 1.0; facet = 1.0;
  if (len < 1.0 || depth < -0.5) return 999.0;
  float id = floor(s / segW);
  float localS = s - (id + 0.5) * segW;
  float h1 = hash11(id * 1.37 + seedOff);
  float h2 = hash11(id * 3.71 + seedOff + 7.0);
  float h3 = hash11(id * 5.13 + seedOff + 19.0);
  float h4 = hash11(id * 9.71 + seedOff + 31.0);
  if (h3 < 0.5) return 999.0; // 半数以上段落留空, 自然疏密成簇
  float clOff = (h2 - 0.5) * segW * 0.56;
  float center = clOff + (h4 - 0.5) * 2.0;
  float lenI = len * (0.28 + 0.72 * h1) * growth;
  if (lenI < 1.2 || depth > lenI) return 999.0;
  float t = clamp(depth / lenI, 0.0, 1.0);
  tNorm = t;
  float baseHalf = 2.6 + 3.4 * h4;
  float halfW = baseHalf * max(0.0, 1.0 - pow(t, 1.15));
  float bend = sin(depth * 0.07 + id * 1.7 + seedOff) * 1.4 * t;
  float centerOff = localS - center - bend;
  spine = exp(-abs(centerOff) / 1.3);
  facet = centerOff < 0.0 ? 0.72 : 1.08;
  return abs(centerOff) - halfW;
}

vec4 traceIceSpikes(vec2 p, float x0, float y0, float w, float h, float maxLen, float growth, float seed) {
  vec4 res = vec4(9999.0, 0.0, 0.0, 1.0);
  float segW = 74.0;
  float sp = 0.0; float tN = 1.0; float fc = 1.0; float ds = 0.0;
  float reach = maxLen * growth;
  if (p.y >= y0 - reach - 8.0 && p.y < y0 + 2.0 && p.x >= x0 - 4.0 && p.x <= x0 + w + 4.0) {
    ds = iceConeDist(p.x - x0, y0 - p.y, segW, maxLen * 0.95, seed + 11.0, growth, sp, tN, fc);
    if (ds < res.x) res = vec4(ds, sp, tN, fc);
  }
  if (p.y <= y0 + h + reach + 8.0 && p.y > y0 + h - 2.0 && p.x >= x0 - 4.0 && p.x <= x0 + w + 4.0) {
    ds = iceConeDist(p.x - x0, p.y - (y0 + h), segW, maxLen, seed + 31.0, growth, sp, tN, fc);
    if (ds < res.x) res = vec4(ds, sp, tN, fc);
  }
  if (p.x >= x0 - reach - 8.0 && p.x < x0 + 2.0 && p.y >= y0 - 4.0 && p.y <= y0 + h + 4.0) {
    ds = iceConeDist(p.y - y0, x0 - p.x, segW, maxLen * 0.85, seed + 53.0, growth, sp, tN, fc);
    if (ds < res.x) res = vec4(ds, sp, tN, fc);
  }
  if (p.x <= x0 + w + reach + 8.0 && p.x > x0 + w - 2.0 && p.y >= y0 - 4.0 && p.y <= y0 + h + 4.0) {
    ds = iceConeDist(p.y - y0, p.x - (x0 + w), segW, maxLen * 0.85, seed + 97.0, growth, sp, tN, fc);
    if (ds < res.x) res = vec4(ds, sp, tN, fc);
  }
  return res;
}

// mode 3: 边框外沿急冻结晶 (霜层/冰裂/冰刺只在框外或压框线 <=6px, 表头与数据正文 100% 无遮挡)
vec4 modeCryoField() {
  float x0 = u_rect.x, y0 = u_rect.y, w = u_rect.z, h = u_rect.w;
  vec2 c = vec2(x0 + w * 0.5, y0 + h * 0.5);
  vec2 halfB = vec2(w, h) * 0.5;
  float r = min(10.0, min(halfB.x, halfB.y) * 0.5);
  float dOut = sdRoundBox(v_css - c, halfB, r);
  float insideMask = smoothstep(-6.0, -1.0, dOut);
  float lifeP = clamp(u_age / max(0.01, u_life), 0.0, 1.0);

  float outerGrow = smoothstep(0.04, 0.36, lifeP);
  float dissolve = 1.0 - smoothstep(0.56, 0.95, lifeP);
  float env = smoothstep(0.0, 0.04, lifeP) * (1.0 - smoothstep(0.85, 1.0, lifeP));
  if (env <= 0.001 || insideMask <= 0.001) return vec4(0.0);

  float frostGain = u_p.z > 0.01 ? clamp(u_p.z, 0.2, 1.3) : 0.85;
  vec4 nz = texture(u_noise, v_css * 0.0042 + vec2(u_seed * 0.13, u_seed * 0.07 - lifeP * 0.2));
  vec4 fine = texture(u_noise, v_css * 0.031 + vec2(u_seed * 0.3, lifeP * 0.35));
  vec3 col = vec3(0.0);
  float alpha = 0.0;

  // 外沿霜带: dOut 在 [-4, 22*outerGrow] 之间, 随 lifeP 生长并在 0.56~0.95 瓦解
  float bandR = 22.0 * outerGrow;
  float band = (1.0 - smoothstep(max(0.0, bandR - 7.0), bandR + 3.0, dOut))
    * smoothstep(-4.2, -0.6, dOut) * (1.0 - smoothstep(0.56, 0.92, lifeP));
  float frost = band * (0.55 + 0.45 * nz.b) * frostGain * insideMask;

  // 碎裂前柔和裂纹亮闪 (lifeP 0.52~0.60, 仅限外沿环带, 峰值克制 0.18)
  float preCrack = smoothstep(0.14, 0.52, lifeP) * 0.65 * dissolve;
  float burstCrack = exp(-sq((lifeP - 0.55) / 0.026)) * 1.25;
  float crackBoost = preCrack + burstCrack;
  float flash = exp(-sq((lifeP - 0.555) / 0.028)) * 0.18;

  if (frost > 0.002) {
    float sparkle = smoothstep(0.72, 0.97, fine.r * 0.65 + fine.a * 0.45);
    if (u_light > 0.5) {
      vec3 frostBase = mix(mix(vec3(0.42, 0.66, 0.9), u_color1 * 0.78, 0.6), mix(vec3(0.8, 0.9, 1.0), u_color1, 0.4), sparkle * 0.35);
      float frostA = clamp(frost * (0.3 + 0.1 * fine.g) * u_fade, 0.0, 0.6);
      col += frostBase * frostA;
      alpha += frostA;
    } else {
      vec3 frostBase = mix(u_color1 * 0.6, u_color2 * 0.9, 0.25 + 0.35 * nz.b + sparkle * 0.3);
      float frostA = clamp(frost * (0.16 + 0.07 * fine.a) * u_fade, 0.0, 0.55);
      col += frostBase * frostA;
      alpha += frostA;
    }

    // 外沿细银丝 Voronoi 冰裂纹
    float cellSize = 82.0;
    vec2 q = v_css / cellSize;
    vec2 ip = floor(q);
    vec2 fp = fract(q);
    float md = 8.0;
    vec2 mr = vec2(0.0);
    vec2 mg = vec2(0.0);
    for (int j = -1; j <= 1; j++) {
      for (int i = -1; i <= 1; i++) {
        vec2 g = vec2(float(i), float(j));
        vec2 o = hash22(ip + g + vec2(u_seed * 1.73, u_seed * 2.91));
        vec2 rr = g + o - fp;
        float dd = dot(rr, rr);
        if (dd < md) { md = dd; mr = rr; mg = g; }
      }
    }
    float edgeD = 8.0;
    for (int j = -1; j <= 1; j++) {
      for (int i = -1; i <= 1; i++) {
        vec2 g = mg + vec2(float(i), float(j));
        vec2 o = hash22(ip + g + vec2(u_seed * 1.73, u_seed * 2.91));
        vec2 rr = g + o - fp;
        vec2 diff = rr - mr;
        float dl = length(diff);
        if (dl > 0.0001) {
          edgeD = min(edgeD, dot(0.5 * (mr + rr), diff / dl));
        }
      }
    }
    float crackPx = edgeD * cellSize;
    float cw = 0.75 + crackBoost * 0.55;
    float crackCore = 1.0 - smoothstep(cw * 0.35, cw + 0.85, crackPx);
    float crackHalo = exp(-crackPx / (cw * 1.5 + 3.0)) * 0.16;
    float shimmer = 0.85 + 0.15 * sin(v_css.x * 0.02 - v_css.y * 0.017 + lifeP * 26.0);
    float cStrength = (crackCore * (0.75 + crackBoost * 0.5) + crackHalo) * frost * shimmer * dissolve;
    if (u_light > 0.5) {
      float gA = clamp(crackCore * frost * shimmer * (0.72 + crackBoost * 0.2) * u_fade, 0.0, 0.88);
      vec3 grooveCol = mix(mix(vec3(0.22, 0.46, 0.78), u_color1 * 0.82, 0.65), u_color1 * 0.8, clamp(crackBoost * 0.35, 0.0, 0.6));
      col = mix(col, grooveCol, gA);
      alpha = max(alpha, gA);
    } else {
      col += mix(u_color2, vec3(0.85, 0.96, 1.0), 0.45) * cStrength * u_fade;
      alpha = max(alpha, crackCore * frost * 0.6 * u_fade);
    }

    // 外沿环带内的细微裂解高光(不外溢到数据区)
    vec3 flashCol = mix(vec3(0.8, 0.95, 1.0), u_color2, 0.35) * flash * band * insideMask;
    col += flashCol;
    alpha = max(alpha, flash * band * insideMask * 0.6);
  }

  // 外沿冰刺: maxLen 由 u_p.w 给 (22~34px), lifeP 0.05~0.35 长出, 0.5~0.88 缩回
  float maxLen = clamp(u_p.w, 6.0, 34.0);
  float growth = smoothstep(0.05, 0.35, lifeP) * (1.0 - smoothstep(0.5, 0.88, lifeP));
  vec4 spInfo = traceIceSpikes(v_css, x0, y0, w, h, maxLen, growth, u_seed);
  if (spInfo.x < 2.0 && growth > 0.001) {
    float body = 1.0 - smoothstep(-1.0, 1.2, spInfo.x);
    float rim = exp(-abs(spInfo.x) * 1.05) * body;
    float tN = clamp(spInfo.z, 0.0, 1.0);
    float fc = spInfo.w;
    float iceEnv = env * smoothstep(0.0, 0.25, growth) * u_fade;
    if (u_light > 0.5) {
      float iceA = body * 0.82 * iceEnv;
      vec3 baseIce = mix(mix(vec3(0.35, 0.62, 0.92), u_color1, 0.72), mix(vec3(0.68, 0.88, 1.0), u_color2, 0.3), clamp(tN * 0.85 + spInfo.y * 0.15, 0.0, 1.0));
      vec3 bodyC = baseIce * mix(0.88, 1.06, (fc - 0.68) / 0.44);
      col = mix(col, bodyC, clamp(iceA, 0.0, 1.0)) + mix(u_color2, vec3(1.0), 0.5) * spInfo.y * body * 0.2 * iceEnv;
      alpha = max(alpha, iceA);
    } else {
      vec3 rootC = mix(vec3(0.14, 0.46, 0.88), u_color1, 0.72) * (fc < 1.0 ? 0.82 : 1.08);
      vec3 tipC = mix(vec3(0.56, 0.9, 1.0), u_color2, 0.42);
      vec3 iceBody = mix(rootC, tipC, clamp(tN * 0.8 + spInfo.y * 0.2, 0.0, 1.0));
      float iceA = body * 0.68 * iceEnv;
      col += iceBody * iceA + mix(vec3(0.85, 0.96, 1.0), u_color2, 0.3) * (spInfo.y * body * 0.26 + rim * 0.09) * iceEnv;
      alpha = max(alpha, iceA);
    }
  }

  return vec4(col * insideMask, clamp(alpha * insideMask, 0.0, 0.9));
}

// 外喷细水舌: 返回 vec3(横向归一化浓度, 顶端泡沫度, 轴向进度 t), 柔边水雾喷流不做硬边实体
vec3 traceWaterJets(vec2 p, float x0, float y0, float w, float h, float lenTop, float lenSide, float seed, float phase) {
  vec3 best = vec3(0.0, 0.0, 1.0);
  if (p.y <= y0 + 2.0 && p.y > y0 - lenTop * 1.2 - 16.0 && p.x >= x0 - 20.0 && p.x <= x0 + w + 20.0) {
    float segW = 68.0;
    float s = p.x - x0, depth = y0 - p.y;
    float id = floor(s / segW), f = fract(s / segW) - 0.5;
    float h1 = hash11(id * 2.13 + seed + 3.1), h2 = hash11(id * 5.17 + seed + 11.7), h3 = hash11(id * 7.91 + seed + 29.0);
    float lenJ = lenTop * (0.36 + 0.64 * h1) * (0.78 + 0.22 * sin(phase + id * 2.7));
    if (h3 > 0.3 && lenJ > 2.0 && depth >= -1.5 && depth <= lenJ) {
      float t = clamp(depth / lenJ, 0.0, 1.0);
      float sway = sin(depth * 0.055 + phase * 1.2 + id * 1.3) * 0.15 * t;
      float rn = abs(f - sway) / (0.3 * (1.0 - 0.35 * t));
      float dens = exp(-rn * rn * 2.1) * (1.0 - smoothstep(0.28, 1.0, t));
      float fm = smoothstep(0.3, 0.85, t) * (0.4 + 0.6 * h2);
      if (dens > best.x) best = vec3(dens, fm, t);
    }
  }
  float sideLen = lenSide;
  float segS = 70.0;
  if (p.x >= x0 + w - 2.0 && p.x < x0 + w + sideLen + 16.0 && p.y >= y0 - 20.0 && p.y <= y0 + h + 20.0) {
    float s = p.y - y0, depth = p.x - (x0 + w);
    float id = floor(s / segS), f = fract(s / segS) - 0.5;
    float h1 = hash11(id * 3.13 + seed + 17.3), h2 = hash11(id * 4.17 + seed + 21.7), h3 = hash11(id * 6.91 + seed + 41.0);
    float lenJ = sideLen * (0.36 + 0.64 * h1) * (0.78 + 0.22 * sin(phase + id * 2.1));
    if (h3 > 0.28 && lenJ > 2.0 && depth >= -1.5 && depth <= lenJ) {
      float t = clamp(depth / lenJ, 0.0, 1.0);
      float sway = sin(depth * 0.05 + phase * 1.3 + id * 1.7) * 0.14 * t;
      float rn = abs(f - sway) / (0.32 * (1.0 - 0.32 * t));
      float dens = exp(-rn * rn * 2.0) * (1.0 - smoothstep(0.3, 1.0, t));
      float fm = smoothstep(0.3, 0.85, t) * (0.4 + 0.6 * h2);
      if (dens > best.x) best = vec3(dens, fm, t);
    }
  }
  if (p.x <= x0 + 2.0 && p.x > x0 - sideLen - 16.0 && p.y >= y0 - 20.0 && p.y <= y0 + h + 20.0) {
    float s = p.y - y0, depth = x0 - p.x;
    float id = floor(s / segS), f = fract(s / segS) - 0.5;
    float h1 = hash11(id * 3.53 + seed + 31.3), h2 = hash11(id * 4.57 + seed + 33.7), h3 = hash11(id * 7.11 + seed + 53.0);
    float lenJ = sideLen * (0.36 + 0.64 * h1) * (0.78 + 0.22 * sin(phase + id * 2.4 + 1.5));
    if (h3 > 0.28 && lenJ > 2.0 && depth >= -1.5 && depth <= lenJ) {
      float t = clamp(depth / lenJ, 0.0, 1.0);
      float sway = sin(depth * 0.05 + phase * 1.3 + id * 1.9) * 0.14 * t;
      float rn = abs(f - sway) / (0.32 * (1.0 - 0.32 * t));
      float dens = exp(-rn * rn * 2.0) * (1.0 - smoothstep(0.3, 1.0, t));
      float fm = smoothstep(0.3, 0.85, t) * (0.4 + 0.6 * h2);
      if (dens > best.x) best = vec3(dens, fm, t);
    }
  }
  return best;
}

// mode 4: 外沿水冠细浪 (仅四壁外侧柔边水花 + 一圈极细贴边水光, 内部零输出)
vec4 modeWaterTide() {
  float x0 = u_rect.x, y0 = u_rect.y, w = u_rect.z, h = u_rect.w;
  vec2 c = vec2(x0 + w * 0.5, y0 + h * 0.5);
  vec2 halfB = vec2(w, h) * 0.5;
  float r = min(10.0, min(halfB.x, halfB.y) * 0.5);
  float dOut = sdRoundBox(v_css - c, halfB, r);
  if (dOut < 0.0) return vec4(0.0);
  float outsideMask = smoothstep(1.0, 4.0, dOut);
  float lifeP = clamp(u_age / max(0.01, u_life), 0.0, 1.0);
  float env = smoothstep(0.0, 0.05, lifeP) * (1.0 - smoothstep(0.75, 0.98, lifeP));
  if (env <= 0.001) return vec4(0.0);

  vec3 col = vec3(0.0);
  float alpha = 0.0;

  // 水花喷射在生命周期前半段完成 (0..0.55 喷出并回落, 0.55~0.95 消退)
  float jetGrow = smoothstep(0.0, 0.2, lifeP);
  float jetEnv = smoothstep(0.0, 0.06, lifeP) * (1.0 - smoothstep(0.5, 0.92, lifeP));
  float lenTop = clamp(u_p.y, 12.0, 44.0) * (0.45 + 0.55 * jetGrow);
  float lenSide = clamp(u_p.z, 12.0, 44.0) * (0.45 + 0.55 * jetGrow);
  vec3 jetInfo = traceWaterJets(v_css, x0, y0, w, h, lenTop, lenSide, u_seed, lifeP * 18.0);
  if (jetInfo.x > 0.01 && jetEnv > 0.001) {
    float flowTex = texture(u_noise, vec2(v_css.x * 0.028 + u_seed, v_css.y * 0.012 + lifeP * 1.4)).a;
    float dens = clamp(jetInfo.x * (0.68 + 0.5 * flowTex) * jetEnv * outsideMask, 0.0, 1.0);
    float fm = jetInfo.y;
    if (u_light > 0.5) {
      vec3 jc = mix(mix(vec3(0.14, 0.55, 0.92), u_color1, 0.3), mix(vec3(0.4, 0.8, 1.0), u_color2, 0.3), fm);
      float a = clamp(dens * 0.66 * u_fade, 0.0, 0.78);
      jc = mix(jc, vec3(0.9, 0.98, 1.0), fm * 0.32);
      col += jc * a * 0.95;
      alpha = max(alpha, a);
    } else {
      vec3 jetCol = mix(mix(vec3(0.12, 0.52, 0.98), u_color1, 0.32), mix(vec3(0.32, 0.82, 1.0), u_color2, 0.3), fm * 0.85);
      float a = clamp(dens * 0.5 * u_fade, 0.0, 0.68);
      col += jetCol * a + mix(u_color2, vec3(0.88, 0.98, 1.0), 0.5) * fm * dens * 0.2 * u_fade;
      alpha = max(alpha, a);
    }
  }

  // 贴边细水光: 沿框外侧 dOut≈1.8 极细描边随 lifeP 呼吸淡入淡出
  float rimEnv = smoothstep(0.0, 0.12, lifeP) * (1.0 - smoothstep(0.55, 0.95, lifeP));
  float rimLine = exp(-sq((dOut - 1.8) / 1.35)) * rimEnv * smoothstep(0.0, 1.2, dOut);
  vec3 rimCol = mix(u_color2, u_color1, 0.3);
  if (u_light > 0.5) {
    float ra = rimLine * 0.42 * u_fade;
    col += mix(rimCol, vec3(0.25, 0.6, 0.92), 0.35) * ra;
    alpha = max(alpha, ra);
  } else {
    col += rimCol * rimLine * 0.5 * u_fade;
    alpha = max(alpha, rimLine * 0.35 * u_fade);
  }

  return vec4(col, clamp(alpha, 0.0, 0.85));
}

vec4 sanitize(vec4 c) {
  if (isnan(c.r) || isnan(c.g) || isnan(c.b) || isnan(c.a) || isinf(c.r) || isinf(c.g) || isinf(c.b) || isinf(c.a)) return vec4(0.0);
  if (c.a <= 0.0008) return vec4(0.0);
  return clamp(c, vec4(0.0), vec4(6.0, 6.0, 6.0, 0.98));
}

void main() {
  vec4 o = vec4(0.0);
  if (u_mode == 0) o = modeCometOrbit();
  else if (u_mode == 1) o = modeBoxWaves();
  else if (u_mode == 2) o = modeRowScan();
  else if (u_mode == 3) o = modeCryoField();
  else if (u_mode == 4) o = modeWaterTide();
  else if (u_mode == 5) o = modeEdgeSweep();

  // 包围盒边缘羽化: 所有光晕长尾在到达 quad 边界前衰减到精确 0, 杜绝任何硬边矩形底色
  float m = max(u_margin, 4.0);
  vec2 qBox = abs(v_css - (u_rect.xy + u_rect.zw * 0.5)) - u_rect.zw * 0.5 + vec2(10.0);
  float dOutRect = length(max(qBox, vec2(0.0))) + min(max(qBox.x, qBox.y), 0.0) - 10.0;
  float feather = 1.0 - smoothstep(m * 0.58, m * 0.97, dOutRect);
  o.rgb *= feather;
  o.a *= feather;

  outColor = sanitize(o);
}
`;

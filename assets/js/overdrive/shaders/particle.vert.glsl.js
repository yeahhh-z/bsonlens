// 统一实例粒子顶点着色器: 闭式运动方程, 与帧率无关
// 材质: 0 火焰体 1 烟(体积层) 2 火星 3 水滴 4 水雾(体积层) 5 冷雾(体积层) 6 冰晶 7 微光
export const particleVert = `#version 300 es
precision highp float;
precision highp int;

layout(location = 0) in vec2 a_corner;
layout(location = 1) in vec4 a_p0; // x, y, vx, vy (CSS px, px/s)
layout(location = 2) in vec4 a_p1; // birth, life, size, seed
layout(location = 3) in vec4 a_p2; // material, intensity, stretch, gravity
layout(location = 4) in vec4 a_p3; // drag, turbulence, colorMix, accentMix

uniform float u_time;
uniform float u_layer;   // 0 体积层, 1 清晰层
uniform float u_viewportW;
uniform float u_viewportH;
uniform sampler2D u_noise;

out vec2 v_local;
out float v_p;
out float v_mat;
out float v_int;
out float v_seed;
out float v_colorMix;
out float v_accentMix;

void main() {
  v_local = vec2(0.0);
  v_p = 2.0;
  v_mat = 0.0;
  v_int = 0.0;
  v_seed = 0.0;
  v_colorMix = 0.0;
  v_accentMix = 0.0;

  float mat = a_p2.x;
  bool isVol = abs(mat - 1.0) < 0.5 || abs(mat - 4.0) < 0.5 || abs(mat - 5.0) < 0.5;
  if ((u_layer < 0.5 && !isVol) || (u_layer > 0.5 && isVol)) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }

  float age = u_time - a_p1.x;
  float life = max(0.001, a_p1.y);
  float p = age / life;
  if (age < 0.0 || p >= 1.0) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }

  float t = age;
  float drag = a_p3.x;
  float g = a_p2.w;

  // 解析阻尼 + 重力/浮力, 与帧率无关
  float dt = t / (1.0 + drag * t * 0.45);
  vec2 pos = a_p0.xy + a_p0.zw * dt;
  pos.y += 0.5 * g * t * t / (1.0 + drag * t * 0.18);

  // 无缝旋度噪声场: 同一张纹理给烟翻滚与火星/水珠湍流
  vec2 nuv = a_p0.xy / 260.0 + vec2(a_p1.w * 0.137, a_p1.w * 0.271) + vec2(t * 0.055, -t * 0.075);
  vec3 nz = texture(u_noise, nuv).rgb;
  vec2 curl = nz.rg * 2.0 - 1.0;
  pos += curl * a_p3.y * (t * 0.55 + t * t * 0.26);

  float size = a_p1.z;
  float szMul = 1.0;
  if (mat < 0.5) {
    szMul = mix(0.52, 1.4, smoothstep(0.0, 0.32, p)) * (1.0 - 0.45 * smoothstep(0.45, 1.0, p));
  } else if (mat < 1.5) {
    szMul = 0.65 + 0.65 * smoothstep(0.0, 0.78, p);
  } else if (mat < 2.5) {
    szMul = 1.0 - 0.62 * p;
  } else if (mat < 3.5) {
    szMul = mix(0.62, 1.0, smoothstep(0.0, 0.12, p)) * (1.0 - 0.42 * smoothstep(0.58, 1.0, p));
  } else if (mat < 4.5) {
    szMul = 0.62 + 1.45 * smoothstep(0.0, 0.9, p);
  } else if (mat < 5.5) {
    szMul = 0.55 + 1.55 * smoothstep(0.0, 0.75, p);
  } else if (mat < 6.5) {
    szMul = 1.0 - 0.4 * p;
  } else {
    szMul = 1.0 - 0.7 * p;
  }
  float sizePx = max(0.6, size * szMul);

  float stretch = a_p2.z;
  vec2 axis = vec2(1.0, 0.0);
  vec2 perp = vec2(0.0, 1.0);
  float elong = 1.0;
  if (stretch > 0.01) {
    vec2 velNow = a_p0.zw / (1.0 + drag * t * 0.8) + vec2(0.0, g * t / (1.0 + drag * t * 0.3));
    float sp = length(velNow);
    if (sp > 1.0) {
      axis = velNow / sp;
      perp = vec2(-axis.y, axis.x);
    }
    elong = 1.0 + stretch * clamp(sp / 520.0, 0.0, 2.6);
  }
  float halfLen = sizePx * elong;
  float halfWid = sizePx / (0.75 + 0.25 * elong);

  vec2 posPx = pos + axis * a_corner.x * halfLen + perp * a_corner.y * halfWid;
  vec2 clip = vec2(posPx.x / u_viewportW * 2.0 - 1.0, 1.0 - posPx.y / u_viewportH * 2.0);
  gl_Position = vec4(clip, 0.0, 1.0);

  v_local = a_corner;
  v_p = p;
  v_mat = mat;
  v_int = a_p2.y;
  v_seed = a_p1.w;
  v_colorMix = a_p3.z;
  v_accentMix = a_p3.w;
}`;
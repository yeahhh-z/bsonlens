// 实例粒子片元着色器: 全部程序化形状 + LUT 色温采样(零外部贴图)
export const particleFrag = `#version 300 es
precision highp float;
precision highp int;

in vec2 v_local;
in float v_p;
in float v_mat;
in float v_int;
in float v_seed;
in float v_colorMix;
in float v_accentMix;

uniform sampler2D u_lut;
uniform sampler2D u_noise;
uniform vec3 u_smokeColor;
uniform vec3 u_cryoColor;
uniform vec3 u_accent;
uniform vec3 u_errColor;
uniform float u_light;
uniform float u_volAlpha;
uniform float u_fade;

out vec4 outColor;

void main() {
  float r = length(v_local);
  if (r > 1.0 || v_p < 0.0 || v_p > 1.0) discard;

  int row = 0;
  if (abs(v_mat - 3.0) < 0.5) row = 1;
  else if (abs(v_mat - 4.0) < 0.5 || abs(v_mat - 5.0) < 0.5 || abs(v_mat - 6.0) < 0.5) row = 2;
  int li = clamp(int(v_p * 255.0), 0, 255);
  vec3 ramp = texelFetch(u_lut, ivec2(li, row), 0).rgb;
  vec2 curve = texelFetch(u_lut, ivec2(li, 3), 0).rg;
  float env = curve.g;

  vec4 nz = texture(u_noise, vec2(v_seed * 0.61 + v_local.x * 0.07, v_seed * 0.37 + v_local.y * 0.07 + v_p * 0.23));
  float n = nz.b;
  float n2 = nz.a;

  if (v_mat < 0.5) {
    // 火焰舌: 上窄下宽水滴形 + 摆动 + 噪声撕裂边缘, 白炽核心较小
    float wx = mix(0.52, 1.08, smoothstep(-1.0, 0.5, v_local.y));
    float sway = sin(v_local.y * 4.0 + v_seed * 1.7 + v_p * 6.0) * 0.14;
    vec2 q = vec2((v_local.x - sway) / wx, v_local.y);
    float shape = length(q);
    float edge = 1.0 - smoothstep(0.4, 1.0, shape + (n - 0.5) * 0.55 + (n2 - 0.5) * 0.3);
    float core = 1.0 - smoothstep(0.0, 0.88, shape);
    vec3 col = mix(ramp, u_accent, v_accentMix * 0.5);
    float energy = edge * env * v_int * mix(0.62, 0.54, u_light) * (0.2 + 0.42 * core) * u_fade;
    float alpha = edge * env * v_int * mix(0.16, 0.44, u_light) * u_fade;
    outColor = vec4(col * energy, clamp(alpha, 0.0, 0.92));
    return;
  }

  if (v_mat < 1.5 || v_mat < 4.5 && v_mat > 3.5 || v_mat > 4.5 && v_mat < 5.5) {
    // 体积层: 烟 / 水雾 / 冷雾
    float edge = 1.0 - smoothstep(0.05, 1.0, r + (n - 0.5) * 0.75 + (n2 - 0.5) * 0.35);
    float density = edge * edge;
    float envVol = smoothstep(0.0, 0.12, v_p) * (1.0 - smoothstep(0.42, 1.0, v_p));
    vec3 base;
    if (v_mat < 1.5) {
      base = u_light > 0.5 ? mix(u_smokeColor, vec3(1.0, 0.84, 0.62), 0.68) : mix(ramp * 0.3, u_smokeColor, 0.85);
      density *= u_light > 0.5 ? 0.48 : 0.72;
    } else if (v_mat < 4.5) {
      base = mix(ramp * 0.78, vec3(0.86, 0.96, 1.0), 0.3);
      density *= 0.55;
    } else {
      base = mix(u_cryoColor, vec3(0.92, 0.98, 1.0), 0.45);
      density *= 0.86;
    }
    if (u_light > 0.5) base *= 0.74;
    float alpha = density * envVol * v_int * u_volAlpha * u_fade;
    alpha = clamp(alpha, 0.0, 0.86);
    outColor = vec4(base * alpha, alpha);
    return;
  }

  if (v_mat < 2.5) {
    // 火星: 白热核 + 长弧拖尾
    float edge = 1.0 - smoothstep(0.15, 1.0, r);
    float core = 1.0 - smoothstep(0.0, 0.45, r);
    vec3 col = mix(vec3(1.0, 0.96, 0.82), ramp, smoothstep(0.0, 0.25, v_p));
    float twinkle = 0.72 + 0.28 * n2;
    float energy = edge * (0.5 + 1.25 * core) * env * v_int * 1.25 * twinkle * u_fade;
    float alpha = edge * env * v_int * 0.18 * u_fade;
    outColor = vec4(col * energy, alpha);
    return;
  }

  if (v_mat < 3.5) {
    // 水滴: 澄澈青蓝球体 + 青色折射边缘环 + 两处柔光高光(浅色下不发灰不发暗)
    float body = 1.0 - smoothstep(0.62, 1.0, r);
    float inner = 1.0 - smoothstep(0.0, 0.85, r);
    float rim = smoothstep(0.42, 0.98, r);
    float spec = 1.0 - smoothstep(0.0, 0.26, length(v_local - vec2(-0.32, -0.36)));
    float spec2 = 1.0 - smoothstep(0.0, 0.14, length(v_local - vec2(0.3, 0.28)));
    vec3 waterBase = mix(vec3(0.2, 0.66, 0.98), vec3(0.1, 0.5, 0.88), u_light);
    vec3 base = mix(ramp, waterBase, 0.62);
    base = mix(base, u_accent, v_accentMix * 0.18);
    vec3 col = base * (0.65 + 0.35 * inner)
      + vec3(0.9, 0.98, 1.0) * (spec * 1.5 + spec2 * 0.65)
      + vec3(0.35, 0.8, 1.0) * rim * 0.35;
    float alpha = body * env * v_int * (0.34 + 0.34 * rim + 0.6 * spec) * mix(0.92, 1.0, u_light) * u_fade;
    outColor = vec4(min(col * alpha * 1.15, vec3(clamp(alpha, 0.0, 0.92)) * 1.05), clamp(alpha, 0.0, 0.92));
    return;
  }

  if (v_mat < 6.5) {
    // 冰晶: 菱形切面 + 闪点 (v_colorMix > 0 时向 u_errColor 混入失败红/珊瑚色调)
    float diamond = abs(v_local.x) * 0.85 + abs(v_local.y) * 1.25;
    float body = 1.0 - smoothstep(0.72, 1.0, diamond);
    float glint = 1.0 - smoothstep(0.0, 0.35, abs(v_local.x) + abs(v_local.y));
    vec3 col = mix(ramp, vec3(1.0), glint * 0.65);
    if (v_colorMix > 0.0) {
      col = mix(col, mix(u_errColor, vec3(1.0, 0.85, 0.82), glint * 0.5), clamp(v_colorMix, 0.0, 1.0));
    }
    float alpha = body * env * v_int * mix(0.5, 0.36, u_light) * u_fade;
    outColor = vec4(col * alpha * (1.05 + glint * 1.15), alpha);
    return;
  }

  // 微光/脉冲尘 (收敛死白比例与亮度, 让主题色更纯更克制)
  float halo = 1.0 - smoothstep(0.0, 1.0, r);
  float core = 1.0 - smoothstep(0.0, 0.35, r);
  float cross = (1.0 - smoothstep(0.0, 0.16, abs(v_local.y))) * (1.0 - smoothstep(0.0, 1.0, abs(v_local.x)));
  cross += (1.0 - smoothstep(0.0, 0.16, abs(v_local.x))) * (1.0 - smoothstep(0.0, 1.0, abs(v_local.y)));
  vec3 col = mix(u_accent, vec3(1.0, 0.98, 0.95), clamp(0.32 + 0.25 * v_colorMix, 0.0, 0.62));
  float energy = (halo * halo * 0.65 + core * 1.4 + cross * 0.65) * env * v_int * 1.15 * u_fade;
  float alpha = (halo * halo + core) * env * v_int * 0.3 * u_fade;
  outColor = vec4(col * energy, alpha);
}`;
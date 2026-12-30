// 水冠薄膜/光环/悬停扫描框片元着色器
export const crownFrag = `#version 300 es
precision highp float;
precision highp int;

in vec2 v_uv;
in vec2 v_local;

uniform int u_mode;
uniform float u_progress;
uniform vec3 u_color;
uniform vec3 u_accent;
uniform float u_alpha;
uniform float u_light;
uniform float u_time;
uniform float u_stroke;
uniform vec2 u_size;
uniform vec2 u_seed2;
uniform sampler2D u_noise;
uniform float u_fade;

out vec4 outColor;

void main() {
  if (u_mode == 0) {
    // 水冠: 薄膜高光 + 破膜孔洞 + 液指边缘
    float p = clamp(u_progress, 0.0, 1.0);
    vec2 nuv = vec2(v_uv.x * 3.0 + sin(v_uv.y * 2.0 + p * 3.0) * 0.08 + u_seed2.x * 0.11,
                    v_uv.y * 0.6 - p * 0.35 + u_seed2.y * 0.07);
    vec4 n = texture(u_noise, nuv);
    vec4 n2 = texture(u_noise, vec2(v_uv.x * 7.0 - p * 0.4 + u_seed2.x * 0.2, v_uv.y * 1.5 + u_seed2.y * 0.19 + p * 0.2));
    float v = v_uv.y;
    float rim = smoothstep(0.68, 0.98, v);
    float film = (1.0 - smoothstep(0.25, 0.9, v)) * 0.22;
    float holes = smoothstep(0.25 + p * 0.38, 0.55 + p * 0.38, n.b * 0.65 + n2.a * 0.55 + (1.0 - v) * 0.28);
    float topHoles = mix(1.0, holes, smoothstep(0.35, 0.95, v));
    float lifeEnv = smoothstep(0.0, 0.08, p) * (1.0 - smoothstep(0.72, 1.0, p));
    float alpha = (rim * 0.88 + film * 0.2) * topHoles * lifeEnv * u_alpha * u_fade;
    vec3 waterTone = mix(u_color * 0.85, vec3(0.16, 0.58, 0.92), 0.38);
    vec3 base = mix(waterTone, vec3(0.88, 0.97, 1.0), clamp(rim * 0.62 + n2.b * 0.06, 0.0, 0.85));
    base = mix(base, u_accent, 0.04 + 0.06 * rim);
    alpha = clamp(alpha, 0.0, 0.86);
    vec3 col = min(base * alpha * (0.82 + rim * 0.95), vec3(alpha * 1.15));
    outColor = vec4(col, alpha);
    return;
  }

  if (u_mode == 1) {
    // 冲击波/水波环: 薄壳高亮边 + 二次细纹 + 窄辉光
    float p = clamp(u_progress, 0.0, 1.0);
    float r = length(v_local);
    float e = 1.0 - (1.0 - p) * (1.0 - p);
    float rad = mix(0.08, 0.88, e);
    float sw = max(0.006, u_stroke);
    float d = abs(r - rad);
    float band = 1.0 - smoothstep(0.0, sw, d);
    float glow = 1.0 - smoothstep(0.0, sw * 5.0, d);
    float d2 = abs(r - rad * 0.86);
    float band2 = (1.0 - smoothstep(0.0, sw * 0.55, d2)) * 0.35;
    float env = smoothstep(0.0, 0.05, p) * (1.0 - smoothstep(0.55, 1.0, p));
    float a = (band + glow * 0.38 + band2) * env * u_alpha * u_fade;
    vec3 col = mix(u_color, u_accent, 0.22);
    col = mix(col, vec3(1.0, 0.98, 0.94), band * 0.55 + band2 * 0.2);
    float alpha = clamp(a * mix(0.4, 0.72, u_light), 0.0, 0.95);
    outColor = vec4(col * a * (1.1 + band * 1.4), alpha);
    return;
  }

  // 行悬停: 四角对焦光角 + 行内光子扫描丝 + 极淡光带
  vec2 halfSize = max(u_size * 0.5, vec2(8.0));
  vec2 px = abs(v_local) * halfSize;
  float dx = halfSize.x - px.x;
  float dy = halfSize.y - px.y;
  float L = min(22.0, min(halfSize.x, halfSize.y) * 0.65);
  float lineV = 1.0 - smoothstep(1.0, 2.8, abs(dx));
  float lineH = 1.0 - smoothstep(1.0, 2.8, abs(dy));
  float bracket = max(lineV * (1.0 - smoothstep(L, L + 2.0, abs(dy))),
                      lineH * (1.0 - smoothstep(L, L + 2.0, abs(dx))));
  float scanPhase = fract(u_time * 0.62 + u_seed2.x * 0.37);
  float scanY = mix(-halfSize.y * 0.72, halfSize.y * 0.72, scanPhase);
  float scan = (1.0 - smoothstep(0.0, 2.2, abs(v_local.y * halfSize.y - scanY)))
    * (1.0 - smoothstep(halfSize.x * 0.7, halfSize.x, abs(v_local.x * halfSize.x))) * 0.34;
  float band = (1.0 - smoothstep(0.0, halfSize.y, abs(v_local.y * halfSize.y))) * 0.08;
  float a = (bracket * 0.95 + scan + band) * u_alpha * u_fade;
  vec3 col = mix(u_accent, vec3(1.0, 0.99, 0.96), bracket * 0.45);
  outColor = vec4(col * a * 1.15, clamp(a * mix(0.35, 0.62, u_light), 0.0, 0.9));
}`;
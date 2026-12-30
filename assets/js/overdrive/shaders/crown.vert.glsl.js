// 参数曲面/程序化形状顶点着色器
// mode 0: 水冠薄壳网格 (a_pos = 角度01, 径向v)
// mode 1: 冲击波/水波光环四边形 (a_pos = 0..1)
// mode 2: 行悬停光子扫描框四边形 (a_pos = 0..1)
export const crownVert = `#version 300 es
precision highp float;
precision highp int;

layout(location = 0) in vec2 a_pos;

uniform int u_mode;
uniform float u_viewportW;
uniform float u_viewportH;
uniform vec2 u_center;
uniform float u_radius;
uniform float u_aspectY;
uniform vec4 u_rect;
uniform float u_progress;
uniform float u_seed;
uniform float u_spike;

out vec2 v_uv;
out vec2 v_local;

void main() {
  vec2 px;
  if (u_mode == 0) {
    float angle = a_pos.x * 6.2831853;
    float v = a_pos.y;
    float p = clamp(u_progress, 0.0, 1.0);
    float grow = smoothstep(0.0, 0.55, p);
    float fall = 1.0 - smoothstep(0.48, 1.0, p);
    float baseR = u_radius * mix(0.24, 0.98, grow);
    float wave = 0.5 + 0.5 * sin(angle * 13.0 + u_seed * 6.0) * sin(angle * 7.0 - u_seed * 3.0);
    float rimR = baseR * (0.88 + 0.24 * wave * u_spike);
    float rr = mix(baseR * 0.84, rimR, v);
    float height = u_radius * 0.95 * smoothstep(0.0, 0.40, p) * fall;
    px.x = u_center.x + cos(angle) * rr;
    px.y = u_center.y - height * (0.25 * v + 0.75 * v * v) + sin(angle) * rr * u_aspectY;
    v_uv = vec2(a_pos.x, v);
    v_local = vec2(cos(angle), v * 2.0 - 1.0);
  } else {
    px = u_rect.xy + a_pos * u_rect.zw;
    v_uv = a_pos;
    v_local = a_pos * 2.0 - 1.0;
  }
  vec2 clip = vec2(px.x / u_viewportW * 2.0 - 1.0, 1.0 - px.y / u_viewportH * 2.0);
  gl_Position = vec4(clip, 0.0, 1.0);
}`;
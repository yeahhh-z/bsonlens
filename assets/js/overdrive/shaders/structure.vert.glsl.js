// 结构互动层顶点着色器: 单位四边形(0..1)映射到给定的 CSS 像素包围盒, 输出 CSS 像素坐标
// 仅绘制目标表格附近包围盒, 避免全屏 overdraw
export const structureVert = `#version 300 es
precision highp float;
precision highp int;

layout(location = 0) in vec2 a_pos;

uniform vec4 u_quad;
uniform float u_viewportW;
uniform float u_viewportH;

out vec2 v_css;

void main() {
  vec2 px = vec2(u_quad.x + a_pos.x * u_quad.z, u_quad.y + (1.0 - a_pos.y) * u_quad.w);
  v_css = px;
  vec2 clip = vec2(px.x / u_viewportW * 2.0 - 1.0, 1.0 - px.y / u_viewportH * 2.0);
  gl_Position = vec4(clip, 0.0, 1.0);
}`;

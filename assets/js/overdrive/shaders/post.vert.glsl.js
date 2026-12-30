// 全屏后期顶点着色器: 单位四边形 0..1 -> NDC
export const postVert = `#version 300 es
precision highp float;
precision highp int;

layout(location = 0) in vec2 a_pos;
out vec2 vUv;

void main() {
  vUv = a_pos;
  gl_Position = vec4(a_pos * 2.0 - 1.0, 0.0, 1.0);
}`;
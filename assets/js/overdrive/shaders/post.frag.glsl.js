// 全屏后期片元着色器
// mode 0 体积层叠加, 1 亮部提取, 2 高斯模糊/降采样, 3 色调映射 + Bloom + 弹窗 SDF 避让
export const postFrag = `#version 300 es
precision highp float;
precision highp int;

in vec2 vUv;
out vec4 outColor;

uniform sampler2D u_tex;
uniform sampler2D u_tex2;
uniform sampler2D u_tex3;
uniform int u_mode;
uniform vec2 u_texel;
uniform vec2 u_dir;
uniform vec2 u_srcScale;
uniform vec2 u_resolution;
uniform float u_intensity;
uniform float u_threshold;
uniform float u_exposure;
uniform float u_bloom1;
uniform float u_bloom2;
uniform float u_alphaKeep;
uniform float u_modalOn;
uniform float u_modalFeather;
uniform vec4 u_modalRect;

float sdRoundBox(vec2 p, vec2 b, float r) {
  vec2 q = abs(p) - b + vec2(r);
  return min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - r;
}

void main() {
  if (u_mode == 0) {
    vec4 v = texture(u_tex, vUv * u_srcScale);
    outColor = vec4(v.rgb * u_intensity, v.a * u_intensity);
    return;
  }

  if (u_mode == 1) {
    vec4 c = texture(u_tex, vUv * u_srcScale);
    float lum = dot(c.rgb, vec3(0.2126, 0.7152, 0.0722));
    float k = max(lum - u_threshold, 0.0) / max(lum, 0.0001);
    outColor = vec4(c.rgb * k * u_intensity, 1.0);
    return;
  }

  if (u_mode == 2) {
    vec2 suv = vUv * u_srcScale;
    if (dot(u_dir, u_dir) < 0.000001) {
      outColor = texture(u_tex, suv);
      return;
    }
    vec2 stepv = u_dir * u_texel;
    vec4 sum = texture(u_tex, suv) * 0.227027;
    sum += (texture(u_tex, suv + stepv * 1.384615) + texture(u_tex, suv - stepv * 1.384615)) * 0.316216;
    sum += (texture(u_tex, suv + stepv * 3.230769) + texture(u_tex, suv - stepv * 3.230769)) * 0.070270;
    outColor = sum;
    return;
  }

  vec4 s = texture(u_tex, vUv);
  vec3 b1 = texture(u_tex2, vUv).rgb;
  vec3 b2 = texture(u_tex3, vUv).rgb;
  vec3 c = s.rgb + b1 * u_bloom1 + b2 * u_bloom2;
  c = max(c * u_exposure, vec3(0.0));
  c = c / (1.0 + c * 0.58);
  float alpha = max(max(c.r, max(c.g, c.b)), s.a * u_alphaKeep);
  alpha = clamp(alpha, 0.0, 1.0);
  c = min(c, vec3(alpha));
  if (u_modalOn > 0.5) {
    vec2 css = vec2(vUv.x * u_resolution.x, (1.0 - vUv.y) * u_resolution.y);
    vec2 center = u_modalRect.xy + u_modalRect.zw * 0.5;
    float sd = sdRoundBox(css - center, u_modalRect.zw * 0.5, 14.0);
    // 仅遮蔽弹窗内部区域(sd < 0), 保留弹窗外沿贴边轨道完整亮度
    float mask = smoothstep(-u_modalFeather, -0.5, sd);
    c *= mask;
    alpha *= mask;
  }
  outColor = vec4(c, alpha);
}`;
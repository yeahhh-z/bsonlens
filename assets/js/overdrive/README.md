# Overdrive · WebGL2 物理特效与触觉反馈

Overdrive 是 BsonLens 的一个可选查询反馈样式（`style: 'overdrive'`），默认样式仍为 `auto`。它通过原生 `requestAnimationFrame` 跟随屏幕刷新率，使用分层 WebGL2 渲染、闭式粒子运动、动态像素预算和完整的生命周期治理，在关闭或待机时释放全部 GPU 资源与回调。

## 边界

- 所有新增代码都在 `assets/js/overdrive/` 内，不改查询、管道、统计、结果、主题、运行控制、Python 后端与打包脚本。
- `assets/js/effects.js` 是唯一对外门面，导出函数签名保持不变；Overdrive 通过动态 `import()` 懒加载。
- 模块顶层无副作用；WebGL2 不可用、程序链接失败或初始化异常时，门面会自动回退到经典 Canvas2D 特效。

## 文件结构

| 文件 | 职责 |
| --- | --- |
| `index.js` | 单例懒加载入口，导出 `init / configure / emit / preview / setQuality / setEnabled / destroy / isActive / isReady / getDiagnostics` |
| `OverdriveEngine.js` | 状态机 `OFF / IDLE / ACTIVE`、8 槽发射器、16 结构互动体槽、光环/水冠槽、`emit()` 亚帧补齐、目标表格/行高解析、碎冰定时爆发、悬停扫描、浮层避让、主题/可见性监听 |
| `FramePacer.js` | rAF 节拍、120 帧间隔分位统计、刷新基线测量、`native / even` 帧率模式与整拍抽帧 |
| `QualityGovernor.js` | `high / medium / low` 预算、动态像素预算（只缩放体积层 viewport）、漏拍/GPU 超时降级与谨慎回升 |
| `ParticlePool.js` | 20480 粒子连续 FIFO 池，每粒子 16 个 float（64 字节），满时 `copyWithin` 压缩并整池重传 |
| `RendererWebGL2.js` | 严格 WebGL2 上下文、体积层与 HDR 场景、结构互动层（弹窗 SDF 避让）、Bloom、色调映射（深色加色发光 `u_alphaKeep` / 浅色颜料遮盖）、粒子 VAO 起始实例偏移同步 `rangeStart0`、GPU timer query、上下文丢失恢复 |
| `HapticsBridge.js` | `navigator.playHaptics` 优先，回退 `navigator.vibrate`；不支持时仅 `console.debug` 一次 |
| `domProjection.js` | 元素矩形复用对象、行矩形按 `.table-wrap` 视口裁剪、结果区域映射 |
| `materials/palettes.js` | `dark / light / midnight / sepia` 四主题色板与光学参数 |
| `materials/lut.js` | 256×4 查找表（火焰色温、水体、冷雾/冰晶、生命周期曲线）与 256×256 无缝旋度噪声 |
| `shaders/*.glsl.js` | 粒子、水冠/光环/悬停框、结构互动层（`structure.vert/frag.glsl.js`）、后期合成着色器（GLSL ES 3.00，无外部贴图依赖） |

## 渲染管线

1. **粒子发射**：`emit(kind, domEl, opts)` 在槽位内一次性写入目标数量与出生时间，同 kind 默认 0.22s 合并（`charge` 0.08s）。
2. **帧循环**：`rAF` 中由 `FramePacer` 决定是否整拍抽帧；按亚帧出生时间在 `frameSpawn` 预算内补齐粒子，不创建临时对象或数组。
3. **GPU 上传**：只上传粒子池脏区；池满压缩或上下文恢复时整池重传。
4. **体积层**：烟/水雾/冷雾 + 火尘写到低清体积层，`viewport = 像素尺寸 × volScale × volFrac`，不重新分配纹理。
5. **场景层**：RGBA16F HDR（不支持时回退 RGBA8）中依次合成体积层、清晰粒子（火焰、火星、水滴、冰晶、微光）。
6. **结构互动层**：16 槽结构体通过 `structureProg` 围绕解析出的表格（或设置弹窗卡片）矩形绘制，支持弹窗圆角 SDF 避让，共用 HDR 场景与 Bloom；几何层水冠/光环/悬停框同层绘制。
7. **后期**：亮部提取（阈值 0.64）→ 0/1/2 级高斯 Bloom → 色调映射 → 弹窗圆角 SDF 避让 → 透明画布合成到 DOM。
8. **收尾**：没有发射器、粒子与几何体时渲染最后一帧清空画布，停止 rAF 并进入 `IDLE`。

## 零消耗与生命周期

- `OFF`：销毁 WebGL 资源、移除画布、断开监听，rAF 与绘制均为 0。
- `IDLE`：保留渲染器与画布供下次快速复用，但不跑 rAF、不绘制。
- 页面 `visibilitychange` 隐藏时停 rAF 并清除悬停目标。
- 打开 `.modal-mask / .detail-drawer / .drawer-mask / #colManager / #cellCtxMenu / #wsCtxMenu` 时当前特效 0.18s 淡出；设置弹窗内预览提升到 `z-index: 75` 并启用模态 SDF 避让，结束后恢复 50。
- `webglcontextlost` 阻止默认行为并标记丢失；`webglcontextrestored` 重建 program / VAO / VBO / 纹理 / FBO / timer query 并触发整池重传。

## 帧率与质量治理

- **帧率模式**：`native` 直接跟随显示刷新；`even` 在检测到漏拍时按 divisor（1–4）整拍跳帧，保持均匀节奏。
- **初始判档**：`deviceMemory <= 2`、软件渲染 → `low`；`hardwareConcurrency <= 4` 或粗指针 → `medium`；其余 `high`。
- **动态像素预算**：连续约 2s 漏拍先降体积层 `volFrac`（0.55–1.0），仍不足再降档；连续 5s 高余量谨慎回升，不超过 `runtimeCap`；GPU timer query 连续超预算约 1.6s 触达降级。
- **质量预算**：`high` fire [96,64,1050,340]、water [820,380,200,380]、cryo [220,420,160,280]、pulse [680]、theme [480]；`medium` 约为 56%–60%、`low` 约为 25%–28%。
- **GPU 计时**：优先 `EXT_disjoint_timer_query_webgl2`（6 个查询轮转）；扩展不可用时退回漏拍监控。

## 材质与主题（已收敛为贴边轻量反馈）

- **设计原则**：短时（0.5~1.4s）、贴合结果卡片边框、跟随主题色/状态色、不遮挡数据正文；强度同时缩放粒子数量、结构寿命与外扩尺寸。
- **目标矩形**：优先取结果卡片 `.result-card` 自身外边框（`pad=0~1`），而不是内部 `.table-wrap`。
- **各结果反馈**：
  - `fire`（成功）：1~3 颗彗星沿卡片边框细轨道跑约一圈（`mode 0`，颜色取 `--accent` + `--ok-text`），四边向外少量细小微光（mat 7，寿命 0.3~0.5s）。`vivid` 模式额外加一道极细外扩方波（`mode 1`）。
  - `splash`（失败，`cryo`）：外沿急冻结晶（`mode 3`）——霜带、Voronoi 冰裂纹与细冰针仅在矩形外沿绘制（内部 `insideMask` 保证正文区 alpha=0），冰针稀疏成簇只向外生长，`lifeP≈0.55` 处柔和裂解消退；配一道珊瑚/错误红细外扩波与少量外飞冰晶。整体时长约 1.25s（默认强度）。
  - `splash`（失败，`water`）：外沿细水浪（`mode 4`）——只画四壁外侧细水舌与贴边细水光（框外裁剪），配一道细冲击波与四边外洒水滴，整体约 1.15s。`light` 模式不启用 `mode 3/4` 材质场，仅给细波/微光。
  - `pulse`（空结果）：单道贴边细掠光（`mode 5`），零粒子、无扩散方波，约 0.62s 结束。
  - `theme`：门面 `fxThemePulse` 默认使用经典 2D 小圆环（320ms）；引擎 `K_THEME` 保留轻量兜底。
  - `charge`：门面点击不再触发充能（避免与结果反馈叠加），引擎保留轻量单彗星兜底。
- **画布层级**：默认 `z-index: 35`（低于顶栏 40 与弹窗遮罩 70）；仅设置弹窗预览提升到 `75`（高于设置弹窗 70，低于其他高层弹窗），启用 `modalOn` SDF 内部遮罩保护弹窗正文。
- **主题与颜色**：`palette.ok` / `palette.err` 从 CSS 变量 `--ok-text` / `--err-text` 解析，冰晶碎片通过 `u_errColor` 混入失败红色调；Bloom 阈值提高到 `0.86`，Bloom 强度降至 0.1~0.36。
- **行悬停**：`hoverEnabled` 默认关闭，可在「高级特效参数」中手动开启。

## 门面与设置

- 设置存储：`localStorage` key `mqs_fx_settings_v1`，新增字段：
  - `quality: 'auto' | 'high' | 'medium' | 'low'`
  - `frameMode: 'native' | 'even'`
  - `hoverEnabled: boolean`（默认 false）
  - `hapticsEnabled: boolean`（默认 false）
  - `splashVariant: 'cryo' | 'water'`
- 设置界面控件：`#fxMode`、`#fxStyle`（含 `overdrive`「过载 · 边界流光」）、`#fxIntensity`、`#fxFollowReduced` 在主面板；`#fxQuality`、`#fxFrameMode`、`#fxSplashVariant`、`#fxHover`、`#fxHaptics` 收纳在 `#fxAdvanced` 折叠面板内；预览按钮 `#btnFxPreview`。
- 门面导出：`fxClick / fxResult / fxPreview / fxThemePulse / initEffects`；`fxPreview` 返回 `Promise<boolean>`。经典 `auto` 样式默认使用主题色细涟漪（从结果状态圆点扩散）。

## 历史验证记录（改造前，供参考）

## 诊断

`Overdrive.getDiagnostics()` 返回：状态、渲染器信息（GPU、软件渲染、HDR、timer query、上下文丢失次数）、质量治理器（档位、`volFrac`、Bloom 级别、降档/回升次数）、节拍器（基线、中位数、P95、divisor）、画布尺寸与 z-index、粒子数、帧计数、draw call 数、GPU 毫秒数、悬停状态等。

## 验证记录（2026-12-23）

- Node 语法检查：18 个 JS 文件全部通过（本目录 16 个模块 + `effects.js` + `settings.js`）。
- 集成测试（headless Chrome，ANGLE D3D11，独立显卡，无头窗口 1258×666）：24/24 通过，覆盖引擎初始化、懒加载、零 rAF 待机、四类特效、设置弹窗 SDF 预览、浮层淡出、悬停、上下文丢失恢复、OFF 清理与原生刷新率跟随；实测 `wallFps 240.9`、`engineFrames 2167`、`medianMs 4.2`。
- 真实 `index.html` + `settings.js` UI 测试（桩接口）：12/12 通过，覆盖新控件默认值、样式切换懒加载、预览按钮异步路径、主题脉冲 z-index、新设置字段持久化、切回经典（含经典预览仍显示 `#fxCanvas`）、再次切回 Overdrive 重建与 `mode=off` 销毁。
- WebView2 实机验证（2026-12-24）：已在 dist/BsonLens 桌面程序（WebView2 159 / ANGLE D3D11 / 独立显卡 / HDR=true）实测 RGBA16F 与线性过滤正常；触觉 API 在当前硬件报告 supported=false（按设计静默降级）。
## 结构互动层补充验证（2026-12-23 第二轮）

- **修复原粒子池绘制区间隐患**：`ParticlePool.prune` 仅推进 FIFO `start` 而不搬移数据，原 `particleVAO` 属性偏移恒为 0 导致存活粒子在 `[start, start+count)` 而 GPU 绘制 `[0, count)`（中后期新粒子被漏画）。现已在 `_drawParticleLayer` 按 `rangeStart0` 同步 `vertexAttribPointer` 字节偏移（上下文恢复重建 VAO 时归零缓存），液氮 2.44s 后的碎冰爆散与所有中后期粒子均完整绘制。
- **Chrome 实测（可见窗口，ANGLE D3D11，独立显卡，DPR 1.5）**：
  - 深色/浅色各 5 个主场景 + 设置弹窗预览全部 `state=active, webgl2=true`，结束后全部回 `idle`；全程 `#fxCanvas` 未激活（不回退经典特效），console 0 error / 0 warning、0 未捕获异常。
  - 活跃期帧率：原生刷新率模式（`frameMode=native`）下显示器基线 `baselineMs=4.2ms`（约 238Hz），水花 2600+ 粒子活跃时 `medianMs=4.2ms, p95Ms=4.3ms, divisor=1`（满刷新率运行，无跳帧降档，quality 保持 high）。
  - 关闭与恢复：特效进行中 `setEnabled(false)` 后 `state=off, particles=0, running=false`（零残留），`setEnabled(true)` 恢复 `idle`。
  - 设置弹窗预览：`fxPreview` 自动以设置弹窗卡片为目标矩形，画布提升到 `z-index: 75` 并启用弹窗 SDF 避让，结构轨道贴合弹窗四周生长且不遮挡弹窗内文字。
- **WebView2 实机状态**：已在 dist/BsonLens 桌面程序实测通过（240Hz 级高刷基线 4.2ms 满刷、关闭释放渲染器、弹窗预览贴合与避让）；Windows 原生窗口长时间高负载温控表现随具体机型而异。

## 桌面程序部署与第三轮修复验证（2026-12-24）

- 部署方式：PyInstaller onedir 静态资源外置在 dist/BsonLens/_internal（mongo_query_server.Handler 以 ETag + Cache-Control: no-cache 提供）。将 index.html、assets/css/app.css、assets/js/effects.js、assets/js/settings.js 与整个 assets/js/overdrive/ 目录同步至 _internal 并重启 BsonLens.exe 即生效，无需重跑 PyInstaller；后端/打包脚本/版本号未改动。
- Voronoi 退化修复：structure.frag 的冰裂纹原先用 texelFetch(u_noise).rg 采样低频旋度流场方向作为晶胞偏移，导致偏移近似常数、冰裂纹退化为横平竖直方格网；现改为晶胞级 hash22 随机哈希，冰裂纹呈自然多边形。
- 彗星垂直光带修复：perimU 会把框外点投影到最近边，原 modeCometOrbit 中 acc 乘宽 glow/subRail 使彗星在框外垂直投出光带；现改为 acc 仅乘线核 core 与窄柔光 tightGlow，尾迹严格收在轨道附近。
- 液氮碎裂退场优化：2.44s 爆裂后裂纹按 (1 - shatter) 同步瓦解、冰刺提前在 2.44-2.92s 缩退，让舞台交给飞溅碎冰（约 2.72s 画面干净铺满碎冰）。
- WebView2 自动化注意：桌面窗口被完全遮挡时 Chromium 原生遮挡检测会将 document.hidden 置 true 从而暂停 rAF 与 emit；桌面端自动化验证可通过 WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS 加 --disable-backgrounding-occluded-windows --disable-renderer-backgrounding 规避。正常用户最小化窗口暂停渲染属于预期省电行为。
- 实机数据：真实点击“执行查询”触发 charge + fire 正常；2197 粒子活跃时 medianMs=4.2ms、p95Ms=4.3ms、divisor=1、quality=high（约 238Hz 满刷）；mode=off 后 webgl2=false、canvas=null、particles=0（彻底释放）；console 0 error / 0 warn / 0 exception。

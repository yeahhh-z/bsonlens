# BsonLens · 数据透镜

**BsonLens（数据透镜）** 是一个本地优先、轻量的 MongoDB 可视化查询与数据分析桌面客户端。它把常用查询、聚合编排、结果浏览、文档编辑和查询体检集中在一个三栏工作台里，前端使用原生 HTML / CSS / ES Modules，后端通过本机 Python 服务直连 MongoDB，不需要构建链，也不需要登录云端账号。

> 项目名称：**BsonLens**（中文副名：数据透镜）。本项目是独立的本地工具，与 MongoDB, Inc.、Studio 3T / 3T Software Labs 均无关联；MongoDB 是 MongoDB, Inc. 的商标。

## 界面预览

以下截图均来自**未配置真实连接、无需登录 MongoDB** 的空配置界面，仅用于展示工作台布局与交互。

### 主界面 · 夜航深色

![BsonLens 主界面 - 夜航深色](docs/screenshots/01-main-workspace-dark.png)

### 主界面 · 白昼浅色

![BsonLens 主界面 - 白昼浅色](docs/screenshots/02-main-workspace-light.png)

### 聚合管道编排

![BsonLens 聚合管道](docs/screenshots/03-aggregation-pipeline.png)

### 设置与动效

![BsonLens 设置弹窗](docs/screenshots/04-settings-dialog.png)

## 功能特性

### 连接与元数据

- 支持保存多套 MongoDB 连接配置，兼容标准 URI、用户名/密码、认证库、TLS、直连等参数。
- Windows 下密码通过当前用户的 DPAPI 加密后保存在本机配置中，不在界面回显明文。
- 连接成功后读取数据库、集合列表，并按集合采样文档，动态生成字段字典；字段字典点击即可添加筛选条件。
- 本地服务仅监听 `127.0.0.1`，页面不依赖外部 CDN 或在线账号。

### 查找与筛选

- 图形化筛选构造器：支持 AND / OR、条件组、多种比较运算符和值类型；每条条件右侧带选择按钮，未选中的条件不参与本次查询、预览和执行。
- 支持直接编辑**原始 Filter JSON**，源码模式与图形模式可以来回切换，适合处理复杂嵌套条件。
- 可选时间窗：30 分钟 / 1 小时 / 6 小时 / 12 小时 / 24 小时 / 3 天 / 7 天 / 30 天快捷范围，以及自定义开始/结束时间。
- 支持排序、每页条数切换（20 / 50 / 100 / 200）、总数 Count、去重 Distinct、Top 统计等常用查询。
- 查询执行支持取消，避免慢查询阻塞界面；首屏查询后可异步运行 Explain 体检。
- 普通查询（find / count / distinct / top / Explain）与聚合管道（pipeline）的超时时间可在「设置 → 查询超时」分别配置，默认分别为 30 秒和 60 秒，有限值范围 1–86400 秒；勾选「无限制」后不设置服务端 maxTimeMS，由服务端或数据库自行决定执行时长。

### 聚合与统计

- 可视化聚合管道编辑器：`$match`、`$group`、`$sort`、`$limit`、`$project`、`$unwind`、`$skip`、`$count` 等快捷阶段。
- 管道阶段实时预览完整聚合 JSON，支持手动编辑，按当前集合采样字段动态生成字段提示。
- 聚合快捷配方与右侧筛选条件可复用，适合快速完成分组统计和时间聚合。
- 查找、聚合、统计三个工作视图集中在一个主工作区中。

### 结果表格与文档详情

- 自适应结果表格：支持列宽拖拽、列顺序调整、列固定、列显隐、右键列菜单和单元格复制。
- 文档详情抽屉：支持 **↑ / ↓** 在文档间上下移动、字段名/值右上角一键复制、字段搜索、长文本折叠与换行切换、JSON/XML 格式化展示（自动检测合法 JSON/XML 字符串，超大 XML 点击后按需解析）。
- 支持 Extended JSON 文档的新增、整体替换编辑与删除，配合写入安全模式使用。
- 查询结果支持导出为 JSON、CSV、NDJSON，文档详情抽屉支持将当前文档导出为 JSON 文件。
- 服务端回显（[WINDOW] / [FILTER] / [NOTE]）收在结果状态栏右侧「ⓘ 回显」按钮，点击后弹窗查看，不占用结果区高度。

### 写入安全与数据保护

- 三种写入安全模式（按连接记忆）：
  - **只读锁定**：前后端同时拦截写入操作，适合连接生产库时使用。
  - **安全确认（默认）**：新增、编辑、替换等写入操作前弹出确认框；删除保留不可撤销提醒。
  - **自由写入**：不对普通写入逐次确认，但删除仍保留基础确认。
- 聚合管道中的 `$out` / `$merge` 等可能产生写入的阶段会在界面提示风险，请在明确了解后果后再执行。
- 所有连接配置、查询历史、收藏、保存查询和界面偏好均保存在本机，不上传服务器。
- 删除、清空、重置等需要确认的操作统一使用应用内自定义确认框，不调用浏览器原生 `confirm` 弹窗。

### 工作台体验

- 多查询窗口标签：每个窗口独立保留连接、集合、筛选条件与查询结果；窗口过多时标签栏支持横向滚动。
- 宽屏高视口下应用固定为视口高度，内容完整显示时不出现无意义页面滚动条；结果较多时仅在表格/JSON 区内部滚动，窗口缩小或高度不足时自动恢复页面滚动。
- 左右栏折叠与宽度拖拽；查询体检（Explain）固定在左侧栏中，不挤占主表单区域。
- 四套主题：夜航深色、白昼浅色、极夜纯黑、暖纸护眼；支持自定义主题色与界面字体。
- 查询反馈特效：默认「自动」以主题色细涟漪为主，轻量精致不遮挡数据；新增可选「过载 · 边界流光」边界特效（WebGL2，贴合结果卡片外边缘显示冰晶/水花等短时反馈），支持无特效 / 轻量 / 标准 / 炫彩模式、强度调节、遵循系统「减少动态效果」，渲染质量、帧率节奏、失败材质等高级参数收纳在折叠面板中。
- 查询历史默认仅保留最近 100 条记录（含收藏），可在「设置 → 查询历史与收藏」自定义为 1–2000 条，超出上限时自动清理旧记录；支持收藏、已保存查询管理与 JSON 导入/导出。

### 版本信息与应用更新

- 版本号统一来自仓库根目录 `VERSION` 文件（当前版本 `0.0.2`），同步注入桌面窗口标题、本地健康接口、安装程序与前端「设置 → 关于与更新」。
- 应用内置检查更新：访问 GitHub Releases 官方接口，读取发布清单 `BsonLens-Update.json` 并比较 SemVer 版本号；不依赖第三方更新服务。
- 安装版（当前用户安装 / 所有用户安装）支持应用内下载安装包、校验大小与 SHA-256，经用户确认后静默安装并自动重启；所有用户安装会由 Windows 请求 UAC 权限。
- 便携版与源码/浏览器模式不会尝试覆盖运行中的程序，更新区域会给出提示并打开 Releases 页面手动下载。
- 启动时后台检查更新可关闭（设置中提供开关）；检查与下载均在后台执行，不阻塞主界面。
- 只允许访问 GitHub 官方仓库的 HTTPS 资源；更新清单版本必须与 Release 标签一致，安装包文件名、大小与哈希均按清单校验。更新过程不会删除 `connections.json`、用户数据目录或 WebView2 本地设置。

## 技术栈

| 层次 | 技术 |
| --- | --- |
| 前端界面 | 原生 HTML5 / CSS3 / JavaScript ES Modules（无构建链） |
| 本地桥接服务 | Python 3 标准库 `http.server`，仅监听 `127.0.0.1` |
| 数据库访问 | `pymongo` 4.x，直连 MongoDB / DocumentDB 兼容实例 |
| 桌面容器 | `pywebview` + Microsoft Edge WebView2 |
| 桌面打包 | PyInstaller `--onedir --windowed` |
| 安装程序 | Inno Setup 6（可选安装路径、快捷方式、卸载入口） |
| 密码保护 | Windows DPAPI（`crypt32`）本机用户级加密 |
| 界面配置 | 浏览器 `localStorage` + 本机 JSON 文件 |

## 下载安装（GitHub Releases）

前往 [Releases](https://github.com/yeahhh-z/bsonlens/releases/latest) 下载发布文件：

| 文件 | 说明 |
| --- | --- |
| `BsonLens-Setup-0.0.2-x64.exe` | **推荐**，标准 Windows 安装程序（Inno Setup），支持应用内更新 |
| `BsonLens_Windows_x64.zip` | 绿色免安装便携版，解压后运行 `BsonLens.exe` |
| `SHA256SUMS.txt` | 发布文件 SHA-256 校验值 |
| `BsonLens-Update.json` | 应用内更新清单（版本、安装包大小与 SHA-256），**发布时必须上传** |

使用安装程序时：

1. 运行 `BsonLens-Setup-0.0.2-x64.exe`，按向导选择「仅为我安装」或「为所有用户安装」；
2. 在「选择目标位置」页面可修改安装目录（「仅为我安装」默认 `%LOCALAPPDATA%\Programs\BsonLens`，「为所有用户安装」默认 `C:\Program Files\BsonLens`）；
3. 勾选是否创建桌面快捷方式，安装程序同时会创建开始菜单快捷方式与卸载入口；
4. 安装完成后可直接启动 BsonLens，首次打开为空配置界面，按下方步骤添加 MongoDB 连接即可。

> 系统要求：Windows 10 / 11 x64；桌面窗口依赖 Microsoft Edge WebView2 Runtime（Windows 11 通常已预装）。安装包不包含任何个人连接配置或密码。

### 关于应用内更新

打开「设置 → 关于与更新」可查看当前版本、安装方式并手动检查更新。安装版检测到新版本后的流程：

1. 点击「下载并安装更新」，后台从 GitHub Release 下载官方安装包到 `%LOCALAPPDATA%\BsonLens\updates`，界面显示下载进度；
2. 下载完成后按更新清单校验文件大小与 SHA-256；校验失败会删除临时文件并提示重试；
3. 点击「立即安装并重启」并确认后，安装程序以静默方式覆盖安装并保留连接配置与本地设置，安装完成后自动重新启动 BsonLens；
4. 所有用户安装可能需要管理员权限确认；如在 UAC 弹窗中取消，可重新点击安装。

> 便携版无法在运行中覆盖自身文件，源码/浏览器模式没有安装上下文，这两种方式会在更新区域提示手动下载。应用内更新只识别包含 `BsonLens-Update.json` 的 GitHub Release；未包含更新清单的历史 Release 会被忽略。安装包暂未进行代码签名，Windows SmartScreen 可能提示「未知发布者」，请核对 SHA-256 后运行。

## 快速开始

### 环境要求

- Windows 10 / 11（桌面窗口依赖 WebView2 Runtime，Windows 11 通常已内置）
- 从源码运行需要 Python 3.9 及以上；使用安装包无需安装 Python
- 可访问的 MongoDB 实例（本地或远程，仅连接时需要）

### 方式一：源码直接运行（浏览器模式）

```powershell
git clone https://github.com/yeahhh-z/bsonlens.git
cd bsonlens
python -m pip install pymongo
python mongo_query_server.py --open
```

也可以双击 `start_bsonlens.bat`。服务默认监听 `http://127.0.0.1:8765`，如端口被占用会自动尝试后续端口；可用 `--port` 指定起始端口：

```powershell
python mongo_query_server.py --port 8790 --open
```

> 浏览器模式下，连接配置默认保存在项目根目录的 `connections.json`（已被 `.gitignore` 排除）。请不要将该文件提交到版本库或分享给他人。

### 方式二：启动桌面窗口

```powershell
python -m pip install pymongo pywebview
python bsonlens_desktop.py
```

桌面入口会启动本地桥接服务并打开原生窗口（默认端口 `18765`，不可用时自动顺延）。数据目录为：

```text
%LOCALAPPDATA%\BsonLens
```

其中包含连接配置 `connections.json`、运行日志 `bsonlens.log`、更新下载缓存 `updates\` 和 WebView2 本地数据。首次从旧版本数据目录升级时，如旧目录存在非空连接配置，会自动迁移到新目录。

### 方式三：打包 Windows 桌面版

双击或执行 `build_desktop.bat`，脚本会：

1. 自动探测本机 `python` / `py`；
2. 在 `%TEMP%\mqs_pack_venv` 创建临时虚拟环境并安装 `pymongo`、`pywebview`、`pyinstaller`；
3. 使用 PyInstaller 生成 `dist\BsonLens\BsonLens.exe`（`--onedir` 目录形态），并将根目录 `VERSION` 一并打入应用。

```powershell
.\build_desktop.bat
```

打包完成后直接运行 `dist\BsonLens\BsonLens.exe` 即可。

### 方式四：制作 Windows 安装程序（Inno Setup）

先安装 [Inno Setup 6](https://jrsoftware.org/isdl.php)，并确保已执行 `build_desktop.bat` 生成 `dist\BsonLens\BsonLens.exe`，然后运行：

```powershell
.\build_installer.bat
```

脚本会读取根目录 `VERSION`，通过 `/DMyAppVersion` 传入 Inno Setup 并编译 `installer\BsonLens.iss`，输出（以当前 `VERSION=0.0.2` 为例）：

```text
release\BsonLens-Setup-0.0.2-x64.exe
```

安装脚本配置位于 `installer\BsonLens.iss`，中文界面翻译位于 `installer\ChineseSimplified.isl`。安装程序支持 `/RELAUNCH=1` 参数，静默更新完成后自动重新启动应用。

### 方式五：一键生成完整发布资产

需要同时生成安装程序、便携 zip、校验文件与更新清单时，运行：

```powershell
.\build_release.bat
```

该脚本依次执行 `build_desktop.bat`、`build_installer.bat` 与 `build_release_meta.py`，在 `release\` 下生成：

```text
release\BsonLens-Setup-0.0.2-x64.exe
release\BsonLens_Windows_x64.zip
release\SHA256SUMS.txt
release\BsonLens-Update.json
```

发布新版本时：

1. 修改根目录 `VERSION`（例如 `0.0.2`），保持 SemVer 格式 `X.Y.Z`；
2. 运行 `.\build_release.bat` 并完成本机启动验证；
3. 在 GitHub 创建对应标签（例如 `v0.0.2`）的 Release，**同时上传以上 4 个文件**；
4. 客户端会读取最新 Release 中的 `BsonLens-Update.json` 并比较版本号；缺少该清单的 Release 不会被应用内更新识别。

## 首次使用

1. 点击左侧「＋ 新建」，填写连接名称、MongoDB URI、默认数据库与默认集合等信息（可填用户名/密码）。
2. 选择连接并点击「连接」，读取数据库、集合与采样字段字典。
3. 在右侧筛选条件中构造查询，或点击「编辑 JSON」直接编写原始 Filter JSON；也可以点击左侧字段字典快速追加条件。
4. 点击「▶ 执行查询」或按 `Ctrl + Enter` 执行；结果表格下方可打开文档详情抽屉，用 `↑ / ↓` 连续浏览文档。
5. 需要写数据时，先在顶栏确认「写入安全模式」，建议生产库始终使用「只读锁定」。
6. 需要对比不同查询时，点击查询窗口右侧「＋」新建标签页；多窗口标签可左右滚动。

## 配置与数据说明

| 数据 | 保存位置 | 说明 |
| --- | --- | --- |
| 连接配置 | 浏览器模式：`./connections.json`<br>桌面模式：`%LOCALAPPDATA%\BsonLens\connections.json` | 密码字段通过 DPAPI 加密；主机、端口、用户名、库名等仍为明文 |
| 主题 / 字体 / 特效 / 面板布局 | 浏览器 `localStorage` | 每个页面源独立保存 |
| 查询历史 / 收藏 / 保存查询 | 浏览器 `localStorage` | 保存在本机浏览器或 WebView2 数据目录 |
| 运行日志 | 桌面模式：`%LOCALAPPDATA%\BsonLens\bsonlens.log` | RotatingFileHandler，单文件约 1 MB，保留 2 份备份 |
| 更新下载缓存 | 桌面模式：`%LOCALAPPDATA%\BsonLens\updates\` | 从 GitHub Release 下载的安装程序，校验通过后等待用户确认安装 |
| 应用版本 | 仓库根目录 `VERSION` | 单一版本来源；打包时写入安装程序与桌面程序，前端通过本地接口读取 |

可用环境变量：

- `MQS_PORT`：本地服务默认端口（默认 `8765`）
- `MQS_DESKTOP_PORT`：桌面窗口默认起始端口（默认 `18765`）
- `MQS_PROFILES_FILE`：显式指定连接配置文件路径（适合多环境隔离或测试）
- `MQS_UPDATE_DIR`：覆盖更新下载缓存目录（测试或多环境隔离时使用）
- `MQS_UPDATE_API_BASE` / `MQS_UPDATE_REPO`：仅用于本地模拟更新服务测试；正式运行默认使用 `https://api.github.com` 与 `yeahhh-z/bsonlens`，非默认 API 地址时只额外放行本机回环 HTTP 地址。

## 项目结构

```text
bsonlens/
├── index.html                  # 主界面与弹窗 DOM
├── VERSION                     # 应用版本号单一来源（当前 0.0.2）
├── assets/
│   ├── app.ico                 # 应用图标
│   ├── css/
│   │   ├── app.css             # 布局、组件与交互样式
│   │   └── theme.css           # 主题变量与四套配色
│   └── js/                     # 29 个 ES Module 前端模块（无打包步骤）
├── mongo_engine.py             # 多连接、查询、聚合、写入与 Explain 引擎
├── mongo_query_server.py       # 本地 HTTP 静态托管与 /api 桥接服务（含更新接口）
├── app_version.py              # 读取 VERSION 的版本信息模块
├── app_update.py               # GitHub Releases 检查、下载校验与安装调度
├── bsonlens_desktop.py         # pywebview 桌面入口
├── start_bsonlens.bat          # 浏览器模式启动脚本
├── build_desktop.bat           # PyInstaller 桌面版构建脚本
├── build_installer.bat         # Inno Setup 安装程序构建脚本
├── build_release.bat           # 一键构建发布资产脚本
├── build_release_meta.py       # 生成便携 zip、SHA256SUMS 与更新清单
├── installer/
│   ├── BsonLens.iss            # Inno Setup 安装脚本
│   └── ChineseSimplified.isl   # 简体中文安装界面翻译
├── docs/screenshots/           # README 界面截图
├── .gitignore                  # 排除个人连接配置、日志与构建产物
└── README.md
```

> 仓库不包含任何预置连接配置、业务字段、密码或默认业务预设；首次打开为空配置界面。

## 安全说明与使用边界

- 本工具直接连接你提供的 MongoDB，请仅连接你有权访问和操作的数据库。
- 默认写入模式为「安全确认」，但聚合管道支持 `$out`、`$merge` 等写入阶段；对生产环境请优先使用「只读锁定」。
- `connections.json`、日志、WebView2 数据、打包产物均已通过 `.gitignore` 排除，请勿手动提交或公开分享。
- 软件按现状提供，不附带任何明示或暗示担保；因连接配置不当、误操作写入或数据丢失造成的后果由使用者自行承担。

## 常见问题

**Q：启动后提示无法连接本地服务？**
确认 `mongo_query_server.py` 已启动，或双击 `start_bsonlens.bat`；如使用桌面版，重启 `BsonLens.exe` 并查看 `%LOCALAPPDATA%\BsonLens\bsonlens.log`。

**Q：桌面窗口打不开或白屏？**
确认已安装 Microsoft Edge WebView2 Runtime，并确认 `pymongo` 与 `pywebview` 安装在当前 Python 环境。

**Q：端口被占用怎么办？**
源码模式可用 `python mongo_query_server.py --port 8790 --open`；桌面模式可用 `python bsonlens_desktop.py --port 18765`。端口冲突时程序会自动尝试后续 5 个端口。

**Q：如何清空本机保存的数据？**
浏览器模式删除项目根目录的 `connections.json`；桌面模式关闭程序后删除 `%LOCALAPPDATA%\BsonLens\connections.json`（以及需要时的 WebView2 数据目录）。浏览器偏好可清除对应站点的 `localStorage`。

**Q：内网电脑点击「检查更新」会卡住吗？**
不会。更新检查与下载都在后台执行，不阻塞查询和其他功能；无外网时通常数秒内提示无法连接更新服务器，可关闭「启动时在后台检查更新」，或直接通过 Releases 页面手动下载离线包。内网批量部署仍建议使用仓库提供的安装包与 WebView2 离线安装器。

**Q：更新时连接配置会丢失吗？**
不会。连接配置保存在 `%LOCALAPPDATA%\BsonLens\connections.json`，WebView2 `localStorage` 与主题/历史记录也保存在用户数据目录；安装程序只覆盖程序安装目录（默认排除 `connections.json` 与日志），更新完成后会自动重新启动。

**Q：为什么点击「检查更新」提示已是最新，但 GitHub 上有旧 Release？**
应用内更新只识别包含 `BsonLens-Update.json` 更新清单的 Release，并比较 SemVer 版本号；缺少清单的历史 Release 会被忽略，不会触发下载或降级。发布新版本时请使用 `build_release.bat` 生成并上传完整的 4 个发布资产。

## 路线图

- 查询结果导出格式与字段映射进一步增强
- 聚合阶段拖拽排序与管道模板管理
- 更详细的 Explain 可视化诊断
- 跨平台桌面适配（当前以 Windows + WebView2 为主）

---

如果这个项目对你有帮助，欢迎提出 Issue 或提交 Pull Request。
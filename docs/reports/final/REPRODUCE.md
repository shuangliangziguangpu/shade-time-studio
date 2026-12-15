# 荫时 · 省赛版复现与验收

[项目首页](../../../README.md) · [版本与证据导航](../../README.md) · [2026 年 11 月 18 日省赛源码](https://github.com/shuangliangziguangpu/shade-time/tree/ff2a530587ea4ea1d40dc0b125ecdc7bd0a0e10c)

## 第一次启动

准备 Node.js 24.x、npm 和支持 WebGL 的桌面浏览器。首次安装需要联网下载 Three.js 0.160.0 和 SunCalc 1.9.0。目标是在 10 分钟内进入庭院，下载耗时取决于网络。

在新目录的上一级打开 PowerShell。下面的命令将省赛版本放在独立目录中，方便与交付包核对。

```powershell
git clone --branch feature/phase1.5-batch1d-release https://github.com/shuangliangziguangpu/shade-time.git shade-time-review
cd shade-time-review
git switch --detach ff2a530587ea4ea1d40dc0b125ecdc7bd0a0e10c
git rev-parse HEAD
```

若使用交付包里的 `ShadeTime_Source_ff2a530.zip`，解压后进入含 `package.json` 的目录，直接执行下面三条命令。已有项目副本也从这里开始。

```powershell
npm ci --ignore-scripts
npm test
npm start
```

省赛版预期为 **137 项通过，失败、跳过和取消各 0 项**。[历史测试输出](../../evidence/b01-closeout/all-137.spec.txt)包含原 130 项与 7 项 B01 回归。普通测试使用确定性计算和模拟传输，可在没有 API 密钥时运行。

| 本地入口 | 用途 |
|---|---|
| [三维庭院](http://127.0.0.1:3000/courtyard) | 完整作品，适合首次体验 |
| [独立盒 G](http://127.0.0.1:3000/) | 阶段 0 几何回归，人工 45° 样例的两层结果为 100% 和 30% |
| [服务状态](http://127.0.0.1:3000/api/health) | 检查本地服务和 AI 配置状态，真实连通性另行检查 |

服务监听 `127.0.0.1`。保留启动终端，结束时按 `Ctrl+C`。如端口 3000 已占用，可在新的 PowerShell 窗口进入项目目录后运行下列命令，再打开 [43115 端口的庭院](http://127.0.0.1:43115/courtyard)。

```powershell
$env:PORT = '43115'
npm start
```

## 用同一组输入核对结果

**默认任务**　大连近似坐标，上海时区，2026-06-21 15:00–16:00，每 15 分钟采样。活动区域和遮阳棚均选 R3。

| 参考面 | 15:00 | 15:15 | 15:30 | 15:45 | 16:00 | 加权平均 | 采样最低 |
|---|---:|---:|---:|---:|---:|---:|---:|
| 地面 | 20% | 10% | 0% | 0% | 0% | 5% | 0% |
| 离地 1.5 米 | 90% | 80% | 80% | 70% | 60% | 76.25% | 60% |

1. 切换参考高度和当前时刻，核对曲线、遮阴比例与三维太阳。改结束时间为 15:20 时应包含 15:00、15:15、15:20，最后一段按 5 分钟计权。恢复默认时间。
2. 选 1.5 米，固定棚、只移动区域，目标 80%。点击「计算合法候选」。六个区域中 R2、R5 因通道规则被拒，余下四个合法。R1/R3 与 R4/R3 的平均和最低在本次采样下均为 100%。允许两者移动时共检查 24 组，16 组合法。
3. 保持 15:00，正式 A 为 R3/R3，选择 P56。地面直射，1.5 米命中棚顶 `C_ROOF`。预览 R1/R3 后重新选择 P56，两条射线都命中 B1。B 预览期间 AI 解释禁用，本地双射线可用。切回 A 或应用 B 后重选点，可请求对应正式布局的解释。[B01 回归说明](B01-Preview-Evidence-Closeout.md)
4. 拒绝预览，确认正式布局仍是 A。再次预览并确认应用，核对新的区域和指标。R1/R3 在 14:00–14:15 选 14:00 的 P56 时，地面命中 B1，高面直射。
5. 选择通道内的 R2 或 R5，原合法布置应保留。活动限同日 15–120 分钟，输入以 5 分钟为步长。必要采样落在夜间或太阳高度低于 5° 时，时段指标显示 N/A。

## 保存和导入

在预览 B 时点击「保存已确认场景 JSON」，保存的是正式 A。刷新页面或更换布局后导入该文件，核对参数和重算结果。也可使用[浏览器实际导出的样例](../../evidence/final/batch1d-browser-initial-exported-scene.json)。

下载文件只记录确认参数与版本，导入会重算并清除旧候选、点证据和 AI 会话。导入文件上限 16 KiB。损坏的 JSON、旧版本、非法位置、错误时间或额外历史指标均应被拒绝，当前场景应保持原状。若需恢复应用前的布局，先下载该布局的 JSON。

## 可选的真实 AI 验证

首次配置时，参照 [`.env.example`](../../../.env.example) 在本机 `.env` 设置 `SHADETIME_AI_API_KEY`。已有 `.env` 可直接沿用。重新执行 `npm start`，由服务端读取配置。供应商、模型和地址见[服务端配置](../../../server/ai-connectivity.js)。

1. 运行 `npm run check:ai`，检查模型列表和最小 JSON 请求。退出码 0 表示连通，1 表示失败，2 表示缺少配置。
2. 在「AI 空间助手」解析默认需求，检查时间、位置、目标和移动权限，确认草案后生成建议。
3. 预览并拒绝一次，再请求建议并确认应用。核对程序重算的指标和实际移动对象。选中正式布局中的有效点，结合双高度事实卡核对 AI 解释。

模型调用可能产生费用。服务端会校验结构、引用与模式，解释中的自然语言仍需与程序事实核对。AI 不可用时可继续手动比较、保存和导入。

## 开发者验收

浏览器脚本使用本机 Edge、外置 `playwright-core` 和端口 **3000**。两个浏览器脚本都包含真实 AI 请求，包括保存恢复脚本中的旧草案失效检查。以下检查使用独立输出目录，避免覆盖已归档的运行记录。请先把 `$playwright` 改成本机安装路径。

```powershell
$playwright = 'C:\tools\node_modules\playwright-core\index.mjs'
$run = New-Item -ItemType Directory -Path (Join-Path ([IO.Path]::GetTempPath()) ('shadetime-' + [guid]::NewGuid()))
node --env-file-if-exists=.env scripts/check-ai-business.js (Join-Path $run.FullName 'business.json')
node scripts/check-release-browser.mjs $playwright (Join-Path $run.FullName 'restore.json')
node scripts/check-ai-browser.mjs $playwright (Join-Path $run.FullName 'assistant.json')
```

在庭院页面展开「渲染验证与性能」可核对代理投影，使用「采样当前视角5秒」可测当前视角帧率。记录设备、画布尺寸和窗口前台状态，便于复测。人工体验按[人工验收清单](Manual-Acceptance.md)另行记录。

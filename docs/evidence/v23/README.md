# 荫时 · v2.3 封版候选实证与复跑

2026-12-18（UTC） · Batch V2.3-5A · `feature/v2.3-studio-upgrade` · 待终审 GO。取证从 `93ee3c0` 开始；`ebbedc2` 修正新建楼提示，未改旧三链。这里的联网冒烟、独立实机截图、离线浏览器回归和 [M3 消融](../m3/ai-ablation.md)回答不同问题，各用各的分母。

## 本版改了什么

| 使用环节 | 工程变化与复核入口 |
|---|---|
| 看窗位与日轨 | [连续双层玻璃立面](../../../test/facade-layout.test.js)将受测窗与装饰开间分开；[太阳球、日轨、光扇与射线](../../../test/sun-path.test.js)共用方向。相对 `v2.2-m3`，引擎仅在 `index.js` 新增一行 `sunAt` 转发。 |
| 调整场地 | [拖动及输入限位](../../../test/edit-limits.test.js)检查沿途净距、红线、基线 A 和上层尺寸；切换对象、控制密集徽标、合并拖动历史，最多撤销 20 步。 |
| 比较方案 | [跨楼栋告警与无解放宽](../../../test/decision-insights.test.js)分列保护范围内外的代价，只回填条件，不自动重算。新增[两套模板、18 城、五节气、自定义参考线和本地方案库](../../../test/templates-custom.test.js)。 |
| 准备场景 | [四类受控意图](../../../test/ai-prepare.test.js)支持建楼、选模板、编辑 B、选择保护窗。由程序生成位置和几何、逐分钟预检；[浏览器](../../../test/browser_prepare.py)核对版本、摘要和重算结果，经确认才应用。无密钥可走离线向导。 |

## 1. 真实冒烟：6 条首试，0 条放行

`93ee3c0` · 17:16:08–17:16:09。[手动观测脚本](../../../scripts/check-v23-prepare.mjs)读取本机配置，限定 `deepseek-flash` 和对应上游，启动独立回环服务。依次向 `POST /api/ai/prepare-intent` 提交下列原文，每条从指定模板重新开始，`sceneVersion=0`。只允许本机 502 后对同一请求再试一次。

| 编号 / 起点 | 原文 | 本机 / 上游 HTTP | 本机往返 | tokens | 重试 |
|---|---|---:|---:|---:|---:|
| P01 空白 | 哈尔滨冬至日，建一栋4层22×11米社区楼，北侧邻楼5层间距15米。 | 503 / 400 | 354 ms | — | 0 |
| P02 空白 | 在大连大寒建一栋3层20×10米楼，北侧邻楼4层间距12米，还要保留露天棋桌并避开古树。 | 503 / 400 | 103 ms | — | 0 |
| P03 标准 | 帮我给当前拟建楼加建一层看看影响。 | 503 / 400 | 123 ms | — | 0 |
| P04 双邻楼 | 住户说先保护 N1 首层窗位。 | 503 / 400 | 114 ms | — | 0 |
| P05 标准 | 切换老旧小区加建看看效果。 | 503 / 400 | 162 ms | — | 0 |
| P06 标准 | 当前楼体禁止加层，帮我减一层。 | 503 / 400 | 104 ms | — | 0 |

**首试 0/6（0%），共 6 次尝试，本机与上游 502 均为 0，重试 0。** 本机统一返回 `AI_UNAVAILABLE`。往返合计 960 ms，中位数 118.5 ms，范围 103–354 ms；这是失败返回的时间，不是模型生成速度。非成功回执只观察到状态和时序，未采集用量、供应商标识或错误正文；「—」表示未知，不等于零。无法据此计算意图提取准确率，也不能认定模型完成了六次推理。

**绑定方法。** [请求和本机响应](prepare-live.json)与[脱敏上游回执](receipts.json)按尝试顺序逐对关联。[观测器](../../../scripts/provider-observer.mjs)用完整场景、版本和原文计算 `requestDigest`；`bindingHash` 对含此摘要、编号、路由、时序、状态、响应和对应整份回执的对象做 SHA-256。对象键排序，数组保序。可解析的成功响应还要核对上游语义投影和本机 `draft`。这不是供应商签名。[离线测试](../../../test/v23-evidence.test.js)重建六个请求，遍历全部 30 个错配组合，并验证换回同名编号仍不能通过。

**排查与修正。** [客户端](../../../server/ai-client.js)启用了 `json_object`，新提示和六条原文却均未写出 `JSON`，不满足 [DeepSeek JSON Output 的提示要求](https://api-docs.deepseek.com/zh-cn/guides/json_mode)。回归用例在原提示上失败；`ebbedc2` 只为新 `prepare` 提示补入「JSON 对象」，[旧三段提示词字节锁](../../../test/ai-protocol.test.js)不变。未保存上游错误正文，不能断言六个 400 的唯一原因。修后只用了下方另一句实机输入，未重发原六条，**修后六条通过率未知**。

**离线对照不是联网结果。** 失败响应中没有草案可重放。测试另行构造六份明确标注的对照意图，用相同原文检查协议、外部诉求与否定边界，再独立核对几何和日照预检。P04 仅取 N1 首层三窗，预检仍统计原场景；P06 的加层反例必须被拒绝。M3 的 15 题是另一条路由的九字段消融，不合并计分。

## 2. 五张 4K 实机原图

Chromium 159.0.8154.6 · 17:25:44–17:26:11 · 1920 × 1080 视口，2 倍像素密度，每张 PNG 为 **3840 × 2160**。[采集脚本](../../../scripts/capture-v23.py)操作原生控件与相机，只读观察请求和可见内容，不拦改路由、不注入样式、不修改 DOM、不后期加工。[采集记录](screens/captures.json)逐图保存尺寸、SHA-256、配置状态和业务读数。前四张使用无密钥服务，第三、四张调用真实本机求解器。

| 原图 | 画面与核对要点 |
|---|---|
| [标准场 · 日轨](screens/v23-default-sunpath.png) | 斜视下顶段北退 4.7 m，太阳球、光扇与玻璃立面同屏；706 ㎡，中心窗直射 246 分，三点同时直射 227 分。 |
| [200 m 极限宽墙](screens/v23-extreme-200m-fixed.png) | 建前视图，12 层、每层 3 列受测窗，共 36 窗。每层 57 个可见开间不等于 57 个测点。 |
| [双邻楼 · 跨楼栋利益转移告警](screens/v23-spillover-alert.png) | 仅保护 N1 全楼 9 窗，`CAND_11` 东移 4 m。N1 最低直射 76→147 分，N2 为 119→111 分。N2 有 4 窗低于 120 分，新增 0 窗；最大单窗降幅 67 分。 |
| [T1 · 老旧小区加建](screens/v23-old-community-custom.png) | 左栏 18 城、五节气、自定义 210 分参考线；求解下限仍为 240 分。从 B 起算，`CAND_12` 北退 4.7 m，完整日轨、叠影与候选卡同屏。 |
| [直连 AI · 待确认建楼草案](screens/v23-live-ai-builder.png) | 空白沙盘未写入，原文和 8 项字段依据展开。程序预检 2 栋、968 ㎡、15 窗，2 窗低于 120 分，最不利 `N1-1F-W2` 为 117 分钟。 |

第五张为修后独立会话。用 `node server.js` 启动原版本机服务，健康检查显示 `deepseek-flash`。输入「在哈尔滨冬至建一栋4层社区楼，拟建楼宽22米、深11米，北侧邻楼5层、间距15米。」17:26:08.344–17:26:10.362，**本机首试 200 / 2018 ms，无重试**。只记录浏览器收到的本机报文，没有采集供应商回执和用量。离线逐项核对报文摘要、意图摘要、字段来源和程序重算结果。截图时左栏仍是原空白场地，右栏才是待载入的哈尔滨冬至草案。

## 3. 双浏览器全量矩阵

Windows · Node v26.14.0 · Python 3.14.5 · Playwright 1.65.2。[起点 `93ee3c0`](matrix-93ee3c0.json)与[修后 `ebbedc2`](matrix.json)各自首轮 **14/14**，无回退、失败或补跑。下表为修后结果，按浏览器实际通道计。两轮除时间外逐格一致。

| 离线脚本 | Edge 159.0.4402.55 | Chromium 159.0.8154.6 | 核心断言 |
|---|---:|---:|---|
| [browser_m15](../../../test/browser_m15.py) | 4/4 | 4/4 | 选楼、密集徽标、选择器与时钟 |
| [browser_m2c](../../../test/browser_m2c.py) | 11/11 | 11/11 | 布局、预览、导出恢复、模拟迟到回复 |
| [browser_m2d](../../../test/browser_m2d.py) | 44/44 | 44/44 | 每通道 4 个视口 × 11 项，共 32 次证据跳转 |
| [browser_m2_replay](../../../test/browser_m2_replay.py) | 通过 | 通过 | 对比快照 `38f4cf898736739d` 可回放，已过期谈判边界拒放 |
| [browser_edit](../../../test/browser_edit.py) | 通过 | 通过 | 拖拽限位、选取、撤销与重做 |
| [browser_insights](../../../test/browser_insights.py) | 通过 | 通过 | 告警、条件回填、模板与本地存储 |
| [browser_prepare](../../../test/browser_prepare.py) | 通过 | 通过 | 离线向导、确认门禁、范围撤销、模拟 502 与错版 |

后 3 套脚本各在一个进程内依次启动两个浏览器，故两格共享进程退出码，另记独立的成功标记与启动至关闭用时。矩阵中的模拟请求不是直连取证，不能证明在线稳定性。脚本摘要按 LF 统一换行后计算。

## 4. 复跑与审计

在 Git 工作树根目录执行，依赖来自 `vendor/`。Node 测试预加载仅回环保护；Python 单测需先备好 [Playwright](../../../test/requirements-dev.txt)，完整矩阵另需本机 Edge 和 Playwright Chromium。

```sh
npm ci --ignore-scripts --offline
npm test
python -m unittest test/test_browser_support.py
node scripts/eval-ai-ablation.mjs --replay
node scripts/audit-history.js
python -B scripts/check-v23-matrix.py
```

Node **210/210**，Python **3/3**，合计 **213**；矩阵另计。[专项审计](../../../scripts/audit-history.js)分列 `m2Evidence`、`m3Evidence`、`v23Evidence`。本批证据密钥、私人路径和鉴权头均为 0；可另用 `node --env-file=.env scripts/audit-history.js --verify-current-key` 只输出精确比对计数。**全历史私人路径不是零**：省赛保留 3 个旧对象、96 处引用，见 [M2 处置](../m2/README.md)。不重写历史。

洁净预检用 `git archive --format=zip --prefix=ShadeTime-Studio-v2.3-check/ --output=<临时ZIP> HEAD`。在仓库外解压，令 `npm_config_cache` 指向独立空目录，执行上述安装和 Node 测试；从 Git 工作树执行 `node scripts/audit-history.js --zip <临时ZIP>`，核对 `zip` 域。审计还需要 Git 对象，不将 `.git` 打包。完成后清理临时目录与 ZIP。

仅当需要**新一轮付费实测**时，才手动执行 `node scripts/check-v23-prepare.mjs --live` 或 `python -B scripts/capture-v23.py --live`。前者使用独立随机回环端口，后者实机部分需空闲端口 43764。去掉 `--live`，前者拒绝运行，后者只拍四张离线图。两个脚本和[矩阵运行器](../../../scripts/check-v23-matrix.py)只写各自新建的忽略目录，不覆盖归档。

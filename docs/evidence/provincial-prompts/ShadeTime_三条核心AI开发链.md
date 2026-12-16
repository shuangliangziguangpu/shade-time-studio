# 《荫时 ShadeTime》真实 AI 开发链

> **公开仓库说明**：本文件为省赛 `v1.5-provincial`（`ff2a530`）阶段核心 AI 开发链记录；为便于在 GitHub 核验，已将原稿中的本机路径 `D:/ShadeTime/...` 转换为本仓库 `v1.5-provincial` 标签链接，其余正文与数据未作改动。国赛 M1 借用对照见 [省赛成果借用与 Prompt 溯源对照](./README.md)。

以下五条从当前开发会话中挑选；推荐优先展示 **B01、Batch 1C、Batch 1B**。每条用户摘录均逐字来自单条原始消息，完整内容见[原始Prompt完整记录](ShadeTime_真实开发Prompt完整记录.md)。AI执行、失败、修复和结果分别标记；没有发生的用户追问明确写“未见”。历史测试和历史真实API调用均不是本轮重跑。

## 链一｜用户给出反例 → B01复现 → 最小修复 → 回归

**用户原始Prompt：**[Prompt 12](ShadeTime_真实开发Prompt完整记录.md#prompt-12)，原生JSONL第4871行。用户提供的反例原文：

~~~~~~~~text
**3. 用已知反例验收。** 正式 A 为 `R3/R3`，预览 B 为 `R1/R3`，在 2026-06-21 15:00 选择 P56。旧版 B 的两条射线都命中 B1，服务端却返回 A 的“地面直射、1.5 米命中棚顶”。验证手动 B 和 AI 推荐 B 均无法再出现这种错配，且切回 A、确认应用、保存导入仍能走通。跑原有全量测试和对应回归，写明实际结果。模拟回复与真实 API 验证分开记录。
~~~~~~~~

**用户后续确认：**[回复12](ShadeTime_真实开发Prompt完整记录.md#reply-12)；这是截止和准备状态，不是AI自行推定：

~~~~~~~~text
15点，准备就绪了，快根据修改决策优化吧
~~~~~~~~

**AI执行与发现：**

**AI可见回复（原生行 4937）：**

~~~~~~~~text
B01已在当前冻结版复现：按指定P56输入，B本地两条射线都命中B1，但服务端返回HTTP 200和A的“地面直射、1.5米命中棚顶”。复现只模拟供应商传输，实际几何和HTTP代码均来自当前仓库。原130项仍全部通过，说明旧测试未覆盖这条错配路径；我正在补对应回归。
~~~~~~~~

**AI修复与专项/全量回归：**B预览禁用AI解释并保留本地双射线；服务端把证据引用与实际布局绑定，在调用模型前拒绝错配。

**AI可见回复（原生行 5050）：**

~~~~~~~~text
全量测试节点完成：**137 PASS，0 FAIL、0 SKIP、0 CANCELLED**，原130项保持不变，新增7项B01回归。模拟传输的真实页面也已验证：手动B和AI推荐B都禁用解释并保留双射线，切回A、确认应用、保存刷新导入后均能恢复正确布局的解释。一次文件选择工具超时已记录并恢复。现在补最少量真实API验证，材料与视频版本说明同步推进。
~~~~~~~~

**AI可见回复（原生行 5068）：**

~~~~~~~~text
真实API验证也已完成：错配的B引用在模型调用前被拒绝，调用数为0；正式A和确认后的B各进行一次真实DeepSeek调用，返回事实分别正确对应A与B。至此B01修复、专项、全量和页面主路径均通过。接下来把本地修复SHA写入源码包和说明，保留旧版视频/提交包，并补清楚候选对比的短镜头。
~~~~~~~~

**提交与证据：**本地提交 `9a6307c7233abcd218943595e2f1b4798bd23981`；[旧版反例](https://github.com/shuangliangziguangpu/shade-time-studio/blob/v1.5-provincial/docs/evidence/b01-closeout/b01-before.json)、[专项失败](https://github.com/shuangliangziguangpu/shade-time-studio/blob/v1.5-provincial/docs/evidence/b01-closeout/b01-red.spec.txt)、[专项通过](https://github.com/shuangliangziguangpu/shade-time-studio/blob/v1.5-provincial/docs/evidence/b01-closeout/b01-green.spec.txt)、[137项测试](https://github.com/shuangliangziguangpu/shade-time-studio/blob/v1.5-provincial/docs/evidence/b01-closeout/all-137.tap)、[真实API记录](https://github.com/shuangliangziguangpu/shade-time-studio/blob/v1.5-provincial/docs/evidence/b01-closeout/b01-live.json)、[模拟浏览器结果](https://github.com/shuangliangziguangpu/shade-time-studio/blob/v1.5-provincial/docs/evidence/b01-closeout/browser-mock-summary.json)。模拟传输和真实API分开；解释文本只验证结构、引用和模式，不宣称完全语义正确。历史回复报告该提交当时未推送。

## 链二｜受约束AI需求 → 真实调用 → 协议失败 → 修复与验收

**用户原始Prompt：**[Prompt 08](ShadeTime_真实开发Prompt完整记录.md#prompt-08)，原生第3070行。用户的服务端约束原文：

~~~~~~~~text
服务端不得相信浏览器提交的百分比、太阳位置、射线命中结果或候选排序。\
~~~~~~~~

**AI执行、问题与协议调整：**

**AI可见回复（原生行 3211）：**

~~~~~~~~text
服务端权威链路已通过109项测试。首轮真实 DeepSeek 调用中，正常需求解析、非法参数拒绝和空间证据解释已验证；建议与澄清回复被严格校验拦下：前者用了协议禁词，后者返回了错误的空值结构。我会明确修正提示协议并保留失败响应，不放宽校验。
~~~~~~~~

**后续AI自查发现并修复的交互问题：**

**AI可见回复（原生行 3596）：**

~~~~~~~~text
截图复核又发现一个状态问题：方案已应用后，后续观察刷新会把“应用成功”提示覆盖成“上下文过期”。已补上回归测试并修复，应用确认会保留到业务条件真正改变；旧草案、中文伪造数值和服务端会话过期恢复也已加强验证。正在做最终回归和归档。
~~~~~~~~

**用户反馈：**本轮记录未见用户针对上述两项失败逐条追加修复指令；约束来自原始Prompt，定位和修复由AI自主执行，不能改写成用户逐条追问。

**历史结果与证据：**119 PASS、0 FAIL/SKIP/CANCELLED；阶段归档 `5c40f63e30bc6c592bd51c619d14790955c3b18c`；相关功能提交 `2e6d4e5`、`144f152`、`bc9b7a6` 见本地Git历史。[首轮真实API记录](https://github.com/shuangliangziguangpu/shade-time-studio/blob/v1.5-provincial/docs/evidence/batch1c/ai-live-initial.json)、[最终真实API记录](https://github.com/shuangliangziguangpu/shade-time-studio/blob/v1.5-provincial/docs/evidence/batch1c/ai-live-final.json)、[状态修复前测试](https://github.com/shuangliangziguangpu/shade-time-studio/blob/v1.5-provincial/docs/evidence/batch1c/application-ack-red.spec.txt)、[状态修复后测试](https://github.com/shuangliangziguangpu/shade-time-studio/blob/v1.5-provincial/docs/evidence/batch1c/application-ack-green.spec.txt)、[119项测试](https://github.com/shuangliangziguangpu/shade-time-studio/blob/v1.5-provincial/docs/evidence/batch1c/all-tests.tap)。此前所谓“解释验证”仅限当时实际检查的结构、引用和模式；B01后来发现了布局错配。

## 链三｜时段与候选需求 → 实现 → 状态审查 → 修复

**用户原始Prompt：**[Prompt 07](ShadeTime_真实开发Prompt完整记录.md#prompt-07)，原生第2235行；用户给出的固定回归样例：

~~~~~~~~text
15:00、15:15、15:30、15:45、16:00五个采样值分别为：
~~~~~~~~
~~~~~~~~text
- 时段平均值：76.25%。
~~~~~~~~

**AI执行与发现：**

**AI可见回复（原生行 2592）：**

~~~~~~~~text
独立审查发现三处需要修复的状态边界：切换相机未清除观察证据；非法时段会留下旧B预览标签；修正非法约束后可能没有恢复时段分析。计算与原测试没有回归。我会逐项保留浏览器失败复现，再修复和回归，不带着这些问题宣布完成。
~~~~~~~~

**AI修复及复测：**

**AI可见回复（原生行 2662）：**

~~~~~~~~text
三项审查问题均已修复并复核：相机预设和真实Orbit拖拽会清除旧证据，但不改数值分析版本；非法时段恢复A标签并隐藏旧预览边界；修正约束后会按当前表单重新分析。正在跑最后回归并更新最终截图，保留此前失败记录。
~~~~~~~~

**用户反馈：**同一开发轮次中未见针对这三项错误逐条发送的用户反馈；它们是AI独立审查发现，按原有用户约束自行修复。

**历史结果与证据：**93 PASS、0 FAIL/SKIP/CANCELLED；归档 `e891cd1a3ffaea5352de04e8b5f7daeeefb7e794`，相关提交 `55e9d27`、`6f059f3`、`02a5ac8` 见Git历史。[修复前浏览器记录](https://github.com/shuangliangziguangpu/shade-time-studio/blob/v1.5-provincial/docs/evidence/batch1b/review-red.json)、[修复后记录](https://github.com/shuangliangziguangpu/shade-time-studio/blob/v1.5-provincial/docs/evidence/batch1b/review-green-final.json)、[93项测试](https://github.com/shuangliangziguangpu/shade-time-studio/blob/v1.5-provincial/docs/evidence/batch1b/all-tests.tap)。

## 链四｜几何需求 → 用户澄清 → 实现与界面修复

**用户原始Prompt：**[Prompt 03](ShadeTime_真实开发Prompt完整记录.md#prompt-03)，原生第586行，要求冻结净距边界；随后用户实际回复：[回复05](ShadeTime_真实开发Prompt完整记录.md#reply-05)：

~~~~~~~~text
采用俯视矩形间的最短直线距离（推荐，含斜对角距离）
~~~~~~~~

**AI执行与结果：**AI按该澄清实现俯视矩形最短距离，历史记录报告0、0.009米拒绝，0.010、0.011米及斜对角边界检查通过（原生第638、676行）。浏览器首屏相机被建筑遮挡是AI自查发现，后来修复（原生第812、898行）；用户澄清的是净距，不是对此相机问题的反馈。

**历史结果与证据：**55 PASS；归档 `50893b8bdce79e683ee639d7dd45560673fad727`，相关提交 `e41d22a`、`b5f546c`；[阶段1验收](https://github.com/shuangliangziguangpu/shade-time-studio/blob/v1.5-provincial/docs/PHASE1_ACCEPTANCE.md)。

## 链五｜视觉代理约束 → 实测失败 → 修正验证方法

**用户原始Prompt：**[Prompt 05](ShadeTime_真实开发Prompt完整记录.md#prompt-05)，原生第1212行。用户事先明确：

~~~~~~~~text
阴影代理不能简单地设置\`visible=false\`后就假设仍然能够正常投影。\
~~~~~~~~

**AI执行与失败：**

**AI可见回复（原生行 1325）：**

~~~~~~~~text
浏览器A/B验证发现了真实失败：代理在主画面中确实不显示，阴影通道也多了七次提交，但投影开启/关闭的像素差异为零，当前不能判定通过。我已保留失败数据，正在检查代理材质的颜色/深度写入状态及阴影目标清除过程；这一项通过前先不推进精细立面。
~~~~~~~~

**AI修复验证方法并复测：**

**AI可见回复（原生行 1378）：**

~~~~~~~~text
代理A/B验证已通过：主通道差异为0像素，投影开关产生5979个差异像素，数值分析次数和20%/90%结果均未变化。之前的零差异来自验证过程切换了渲染器阴影能力，影响了材质着色分支；现在保持该能力不变，只切换投影物，并恢复代理后的写入状态。

接下来制作B1的真实构造层次和米制铺装，静态资源将常驻，换位置只更新棚体变换与辅助层。
~~~~~~~~

**用户反馈：**[回复06](ShadeTime_真实开发Prompt完整记录.md#reply-06) 只确认Edge窗口前台条件，不能说用户报告了投影失败。

**历史结果与证据：**65 PASS；200条参考射线一致；归档 `003b7a38a69271dfab65bd82aef3bf2b47551011`，相关视觉提交 `aaa0269`、`59afdaa`、`a8ed436`。[初次失败数据](https://github.com/shuangliangziguangpu/shade-time-studio/blob/v1.5-provincial/docs/evidence/batch1a/proxy-initial-failure.json)、[后续验证](https://github.com/shuangliangziguangpu/shade-time-studio/blob/v1.5-provincial/docs/evidence/batch1a/proxy-foundation-pass.json)、[65项测试](https://github.com/shuangliangziguangpu/shade-time-studio/blob/v1.5-provincial/docs/evidence/batch1a/all-tests.tap)。修正的是验证过程，不应写成用户逐项发现并修复。

## 特别摘录：有证据的失败与修复

| 链 | 失败事实 | 谁发现/提出 | 后续依据 |
|---|---|---|---|
| B01 | 预览B射线与服务端AI证据引用错配 | 用户引用评审反例，AI按反例复现 | 本地修复、模拟/真实API分别记录、137项历史回归 |
| Batch 1C | 供应商返回违反协议的建议或澄清结构；另有应用成功状态被刷新覆盖 | AI自查 | 提示协议与状态修复、原始红绿记录、119项历史回归 |
| Batch 1B | 观察证据、B标签和约束恢复三处状态边界 | AI独立审查 | review-red/green与93项历史回归 |
| Batch 1A | 代理投影开关的首次像素差为零 | AI浏览器自查 | 修正验证方式、保留初始失败及后测 |

## 证据使用边界

- 当前线程原生日志是用户原话的首要来源；Git、测试文件和AI回复只支持开发动作与当时的结果，不得反过来编造用户指令。
- 用户交接中转述的前序会话、八模型评审报告及三维产品内的用户提示，不是这条开发对话中可直接恢复的历史开发Prompt。
- 12项人工验收用户明确回复未执行；自动化浏览器结果不能改称人工通过。
- 本材料没有重新运行测试或API，也没有证明所有AI生成文字的语义均正确；公开前应审阅原文中的私人路径等信息。

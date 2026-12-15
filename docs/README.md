# 荫时项目导航

[返回项目首页](../README.md) · [复现与验收](reports/final/REPRODUCE.md) · [省赛固定版本](https://github.com/shuangliangziguangpu/shade-time/tree/ff2a530587ea4ea1d40dc0b125ecdc7bd0a0e10c)

## 哪个版本对应省赛作品？

2026 年 11 月 18 日的省赛交付基线是 `ff2a530587ea4ea1d40dc0b125ecdc7bd0a0e10c`，公开分支为 `feature/phase1.5-batch1d-release`。对照提交包时，优先匹配完整提交号。该版自动化基线为 [137 项](evidence/b01-closeout/all-137.spec.txt)。

| 阶段 | 历史节点 | 主要变化 | 复核入口 |
|---|---|---|---|
| Phase 0 | `7bf34be` | 太阳方向、独立盒 G、基础服务 | [28 项与诊断记录](PHASE0_ACCEPTANCE.md) |
| Phase 1 | `50893b8` | 统一庭院、合法布局、双高度计算 | [验收报告](PHASE1_ACCEPTANCE.md) · [55 项](evidence/phase1-all-tests.tap) |
| 1.5 · 1A | `003b7a3` | 建筑立面、铺装、棚体与阴影代理 | [验收报告](reports/ShadeTime-Phase1.5-Batch1A-Acceptance.md) · [65 项](evidence/batch1a/all-tests.tap) |
| 1.5 · 1B | `e891cd1` | 时段、候选、A/B 比较和点证据 | [验收报告](reports/ShadeTime-Phase1.5-Batch1B-Acceptance.md) · [93 项](evidence/batch1b/all-tests.tap) |
| 1.5 · 1C | `5c40f63` | AI 解析、解释、建议及确认后重算 | [验收报告](reports/ShadeTime-Phase1.5-Batch1C-Acceptance.md) · [119 项](evidence/batch1c/all-tests.tap) |
| 1.5 · 1D | `35dbde3` | JSON 保存、恢复和旧会话失效 | [验收报告](reports/final/ShadeTime-Phase1.5-Batch1D-Acceptance.md) · [130 项](evidence/final/batch1d-all-tests.tap) |
| 首次公开候选 | `c9c0d38` | 公开克隆、离线复现与校验记录 | [当时的发布报告](reports/final/ShadeTime-Phase1.5-Release-Readiness.md) |
| B01 修复 | `ab2855d` | 证据引用绑定布局，预览阶段禁用 AI 解释 | [修复记录](reports/final/B01-Preview-Evidence-Closeout.md) · [137 项](evidence/b01-closeout/all-137.tap) |
| 省赛交付 | `ff2a530` | 统一启动命令和 B01 复现说明 | [固定提交](https://github.com/shuangliangziguangpu/shade-time/commit/ff2a530587ea4ea1d40dc0b125ecdc7bd0a0e10c) |

各阶段的测试数是当时的累计值。早期 B01 材料里的 `9a6307c` 是本地修复节点，与公开的 `ab2855d` 文件树一致。`ff2a530` 在后者之上更新了两份说明。

## 从哪里看证据？

| 要核对的内容 | 直接入口 |
|---|---|
| 人如何约束开发和排查问题 | [开发日志](DEVELOPMENT_LOG.md) · [早期 Prompt 摘录](evidence/PROMPT_CHAIN_INDEX.md) · [1C 原始开发指令](evidence/batch1c/DEVELOPMENT_PROMPT.md) |
| 三条产品内 AI 业务链 | [请求与结果索引](evidence/final/ai-chains-index.json) · [真实调用](evidence/batch1c/ai-live-final.json) · [真实失败样本](evidence/batch1c/ai-live-initial.json) |
| B 预览与 A 的证据错配 | [旧版反例](evidence/b01-closeout/b01-before.json) · [修复前](evidence/b01-closeout/b01-red.spec.txt) · [专项复测](evidence/b01-closeout/b01-green.spec.txt) · [模拟浏览器](evidence/b01-closeout/browser-mock-summary.json) · [真实调用](evidence/b01-closeout/b01-live.json) |
| WebGL 投影代理 | [初次失败](evidence/batch1a/proxy-initial-failure.json) · [对照结果](evidence/batch1a/proxy-foundation-pass.json) |
| 保存、恢复和人工状态 | [自动化浏览器记录](evidence/final/batch1d-browser-initial.json) · [人工清单](reports/final/Manual-Acceptance.md) · [当时的人工状态](evidence/final/manual-status.json) |

### 如何读历史记录

- [Batch 1D 证据目录](evidence/final/)中的 `final` 指当时的候选归档。其[文件清单](evidence/final/manifest.json)以 `e691826` 为生成时的 HEAD。[早期公开复现清单](evidence/release-publication/manifest.json)记录实际测试节点 `2820783`。校验历史哈希时使用对应节点和清单指定的换行规则。
- 旧报告中的“尚未推送”“尚未录制”和 `NOT RUN` 反映各自的记录时点。最终 PDF、MP4、完整 Prompt 汇编随省赛作品包分发。仓库里的[录制分镜](reports/final/Demo-Storyboard-and-Recording.md)是当时的拍摄计划。
- 自动化脚本会执行确认按钮操作。人工体验需另行登记。跨轮次重复出现的画面和 JSON 保留在各自的验收路径，便于追溯。

## 源码怎么读？

| 位置 | 职责 |
|---|---|
| [public](../public/) · [庭院入口](../src/courtyard.js) | 页面、表单、时间和预览状态联动 |
| [src/core](../src/core/) | 太阳方向与射线最近命中 |
| [src/domain](../src/domain/) | 场景配置、布局校验、时段、候选、点证据和保存格式 |
| [src/view](../src/view/) | Three.js 场景、渲染与交互面板 |
| [server](../server/) | 本地 HTTP、AI 协议、会话和确认重算 |
| [test](../test/) · [scripts](../scripts/) | 离线回归、可选浏览器验收和真实 API 检查 |

设计依据见[技术决策](TECHNICAL_DECISIONS.md)和[原始场景定义](PROJECT_CONTEXT.md)。[开发路线](DEVELOPMENT_ROADMAP.md)及 [plans](plans/) 保留阶段规划。

## 解释结果时的限制

1. 候选比较只覆盖已定义位置。采样间隔或阴影边界变化可能影响结果，最低值指采样最低。接近相等的时段平均值仍可能受浮点误差影响。
2. 服务端校验解释的结构、证据引用和命中模式。几何结论以程序事实卡为准，自由文字仍可能有误。
3. 页面中的参考高度和净距服务于简化庭院实验。正式活动安排仍要核对实际场地。

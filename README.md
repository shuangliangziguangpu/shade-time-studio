# 荫时 ShadeTime Studio

国赛开发仓库，起点为 [省赛冻结版 `v1.5-provincial`](https://github.com/shuangliangziguangpu/shade-time/tree/ff2a530587ea4ea1d40dc0b125ecdc7bd0a0e10c)。该标签保留省赛的 35 笔提交，可用 `git log --oneline v1.5-provincial..HEAD` 查看后续演进。以下示例对应已实现的省赛功能。

**校园户外活动的三维遮阴布置实验室**

下午三点，棚下的活动区有 90% 的采样点被遮挡。一小时后只剩 60%。如果棚不能搬，活动区还能放在哪里？

在《荫时》中，你可以沿时间轴观察阴影，分别查看地面和离地 1.5 米的结果，再比较两个布置方案。选择一个采样点，还能沿射线找到挡住阳光的建筑、棚顶或支柱。

[复现与验收](docs/reports/final/REPRODUCE.md) · [版本、测试与 AI 证据](docs/README.md) · [省赛原始版本 `ff2a530`](https://github.com/shuangliangziguangpu/shade-time/tree/ff2a530587ea4ea1d40dc0b125ecdc7bd0a0e10c)

<img src="docs/evidence/batch1a/images/batch1a-overview.jpg" alt="庭院三维总览，显示活动区域、遮阳棚和两栋建筑的投影。截图取自 Batch 1A 视觉样板。" width="480">

*庭院总览，取自 Phase 1.5 Batch 1A 的实际运行画面。*

## 本地启动

使用 Node.js **24.x**、npm 和支持 WebGL 的桌面浏览器。手动分析、保存场景和自动化测试均可离线使用，首次安装依赖需要联网。

```sh
git clone https://github.com/shuangliangziguangpu/shade-time-studio.git
cd shade-time-studio
npm ci --ignore-scripts
npm test
npm start
```

打开 **[三维庭院 `/courtyard`](http://127.0.0.1:3000/courtyard)**。根路径 `/` 是早期独立几何验证页。已有本地副本可从安装依赖开始，端口冲突请看[启动说明](docs/reports/final/REPRODUCE.md)。

## 试一次布置决策

1. 使用默认示例，2026 年 6 月 21 日 15:00–16:00，每 15 分钟采样。活动区和棚都在 R3，参考高度为 1.5 米。
2. 将当前采样时刻从 15:00 切到 16:00。对照两个高度的结果，找出遮阴最少的时刻。
3. 保持棚固定，最低目标设为 80%，点击「计算合法候选」。预览 R1 或 R4，切换 A/B，确认满意后再应用。

| 活动区 / 棚 | 15:00 | 16:00 | 时段平均 | 采样最低 |
|---|---:|---:|---:|---:|
| R3 / R3 | 90% | 60% | 76.25% | 60% |
| R1 / R3 | 100% | 100% | 100% | 100% |
| R4 / R3 | 100% | 100% | 100% | 100% |

两个备选方案在这组条件下并列。保存 JSON 会记录已确认的布局与任务参数，导入时重新校验和计算。[可导入的历史示例](docs/evidence/final/batch1d-browser-initial-exported-scene.json)

## AI 空间助手

首次使用时参考 [`.env.example`](.env.example)，在本机 `.env` 或服务进程中配置 `SHADETIME_AI_API_KEY`，然后重新启动服务。密钥由 Node 服务端读取。真实请求使用 DeepSeek 的 `deepseek-flash`，可能产生调用费用。

- **解析需求**。核对 AI 提取的活动时段、参考高度、移动权限和最低目标，确认草案。
- **比较布置**。程序枚举合法候选并计算指标，AI 从达标项中提出建议。预览 B 后可拒绝，确认应用前由服务端重算。
- **解释证据**。在已确认布局中选择一个网格点，对照双高度射线与程序事实卡。预览 B 时可以看射线，切回 A 或应用 B 后重新选点即可请求解释。

## 计算范围

省赛版使用固定的 24 × 18 米示例庭院、大连近似坐标和上海时区。程序按每层 100 个网格中心与 7 个遮挡实体判断直射光，按实际时间间隔做梯形积分。最低值只覆盖所采样的时刻，单点命中只解释当地的几何关系。结果不能推算紫外线、人体防晒效果或建筑日照合规性。

代码采用 [Three.js 和 SunCalc](THIRD_PARTY_NOTICES.md)。从[项目导航](docs/README.md)可查计算实现、历史版本、真实 AI 调用、测试记录和已知限制。

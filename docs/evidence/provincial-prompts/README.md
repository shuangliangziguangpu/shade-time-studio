# 省赛成果借用与 Prompt 溯源对照

本目录留存国赛版《荫时 ShadeTime Studio》所继承省赛基线（标签 [`v1.5-provincial`](https://github.com/shuangliangziguangpu/shade-time-studio/tree/v1.5-provincial)，提交 `ff2a530587ea4ea1d40dc0b125ecdc7bd0a0e10c`）的原始 AI 协作 Prompt 证据，并逐项标明**当前国赛 M1 实际借用了哪些省赛成果、对应哪条省赛 Prompt，以及哪些省赛部分未被借用或留待 M2**。

> **真实性与边界声明**
> 1. 本目录归档的是**省赛基线的历史继承 Prompt 证据**，用于证明太阳矢量、解析射线、净距校验、A/B 状态隔离与 JSON 导入重算等底层能力的历史来源；**不冒充国赛 M1/M2 新周期的开发 Prompt**（国赛新周期自身的产品设计与工程协作记录将在后续国赛证据目录单独留存）。
> 2. 原始材料取自省赛正式提交包 `ShadeTime_Final_Submission_2026-11-18-PromptEvidence-Complete.zip` 中的 `docs/evidence/`（与随附归档副本 SHA-256 完全一致）：
>    - [ShadeTime_真实开发Prompt完整记录.md](./ShadeTime_真实开发Prompt完整记录.md)：完整保留 14 条主要指令与 11 条补充回复的逐字正文及 UTF-8 SHA-256，仅对文首第 7 行本机私有路径（`C:/Users/...`）做了公开脱敏，未改动任何一条原始 Prompt 正文块。
>    - [ShadeTime_三条核心AI开发链.md](./ShadeTime_三条核心AI开发链.md)：保留全部 5 条省赛真实开发链正文，并将原文件中失效的本机 `D:/ShadeTime/...` 证据链接指向本仓库 `v1.5-provincial` 标签对应路径，便于在 GitHub 直接核验。

---

## 一、国赛 M1 已实际借用的省赛成果与 Prompt 对应关系

| 国赛 M1 借用落点（当前分支） | 继承自省赛的核心能力 | 对应省赛 Prompt 与开发链 | 对应省赛提交 | 国赛 M1 演进说明 |
|---|---|---|---|---|
| [`src/engine/index.js`](../../../src/engine/index.js)（L1–L74）<br>[`src/sun-adapter.js`](../../../src/sun-adapter.js)<br>[`package.json`](../../../package.json) & [`vendor/`](../../../vendor/)<br>[`test/engine.test.js`](../../../test/engine.test.js) | 1. 坐标系（`+X` 东、`+Y` 上、`+Z` 南）与 `SunCalc 1.9.0` 太阳方向公式；<br>2. `h <= 0°` 夜间与 `0° < h < 5°` 低高度角工程守卫；<br>3. `Three.Ray.intersectBox` 解析求交、`1e-4` 起点偏移与最近命中见证；<br>4. UMD `SunCalc` 浏览器 ESM 适配与锁定 `Three.js 0.160.0 / SunCalc 1.9.0`。 | [Prompt 01｜项目交接与阶段 0 启动](./ShadeTime_真实开发Prompt完整记录.md#prompt-01)<br>[Prompt 02｜阶段 1 启动前置条件](./ShadeTime_真实开发Prompt完整记录.md#prompt-02) | `0f8c960`<br>`9bce67f`<br>`fc468cc`<br>`7bf34be` | 保留同构数学内核与精确依赖，新增面向建筑窗位的立面朝向过滤（`BACK`）与本楼自遮挡排除，并以 `ff2a530` 试算基准做 9,600 条逐分钟回归对齐。 |
| [`src/engine/scene.js`](../../../src/engine/scene.js)（`checkClearance` L136–L140）<br>[`src/engine/index.js`](../../../src/engine/index.js)（`INVALID_ORIGIN` L52–L56） | 1. 俯视矩形间最短欧氏净距（含斜对角 `Math.hypot(dx, dz)`）；<br>2. 采样点落入其他实体内部/表面时显式标记非法，不静默删点或伪造数值。 | [Prompt 03｜阶段 1 庭院、几何与遮阴计算](./ShadeTime_真实开发Prompt完整记录.md#prompt-03)<br>[用户补充回复 05｜净距规则澄清](./ShadeTime_真实开发Prompt完整记录.md#reply-05)<br>[开发链四｜几何需求 → 用户澄清 → 实现](./ShadeTime_三条核心AI开发链.md#链四几何需求--用户澄清--实现与界面修复) | `e41d22a`<br>`0ecca01`<br>`50893b8` | 延续俯视矩形最短直线距离语义，最小楼间净距按建筑体块场景调整为 `0.5 m`，并扩展至多邻楼与用地红线校验。 |
| [`src/engine/index.js`](../../../src/engine/index.js)（`before/a/b` L120–L125）<br>[`test/engine.test.js`](../../../test/engine.test.js)（L55）<br>[`test/reading.test.js`](../../../test/reading.test.js) | 1. A/B 方案严格隔离，编辑 B 绝不污染基线 A；<br>2. 观察读数与命中证据严格绑定当前所看方案与实际首个遮挡体（省赛 B01 教训）。 | [Prompt 07｜Batch 1B 时段、候选与双高度证据](./ShadeTime_真实开发Prompt完整记录.md#prompt-07)<br>[Prompt 12｜评审反馈与 B01 最小修复](./ShadeTime_真实开发Prompt完整记录.md#prompt-12)<br>[Prompt 13｜B01 执行补充约束](./ShadeTime_真实开发Prompt完整记录.md#prompt-13)<br>[开发链一（B01）](./ShadeTime_三条核心AI开发链.md#链一用户给出反例--b01复现--最小修复--回归) & [开发链三（Batch 1B）](./ShadeTime_三条核心AI开发链.md#链三时段与候选需求--实现--状态审查--修复) | `50a8708`<br>`6f059f3`<br>`02a5ac8`<br>`ab2855d` | 演进为“建前 / 基线 A / 当前 B”三态并列计算与剖面前缘高度严格绑定首个命中段（含 `0.9 m` 低窗先撞基座段回归测试）。 |
| [`src/engine/scene.js`](../../../src/engine/scene.js)（`serialize/deserialize` L227–L248）<br>[`test/engine.test.js`](../../../test/engine.test.js)（L179–L206） | 版本化 JSON 白名单序列化、导入严格校验（拒收未知/历史计算字段）并在恢复后强制重算。 | [Prompt 09｜Batch 1D 保存恢复与交付准备](./ShadeTime_真实开发Prompt完整记录.md#prompt-09) | `e691826` | 升级为 `ShadeTime-Studio` v1 场景格式，仅保存口径、几何与参数，导入后校验并全量重算。 |

---

## 二、后续 M2 预留承接与明确未借用部分

| 分类 | 省赛对应 Prompt / 开发链 | 状态说明 |
|---|---|---|
| **M2 预留承接（当前 M1 暂未接入）** | [Prompt 08｜Batch 1C 真实 AI 业务闭环](./ShadeTime_真实开发Prompt完整记录.md#prompt-08)<br>[开发链二（Batch 1C）](./ShadeTime_三条核心AI开发链.md#链二受约束ai需求--真实调用--协议失败--修复与验收) | 省赛确立的“服务端权威重算、严格 JSON 协议、API Key 零泄露、无密钥降级”边界将在 M1 经老师验收后作为 M2 AI 决策层基线复用。 |
| **省赛专用、国赛 M1 未借用** | [Prompt 04](./ShadeTime_真实开发Prompt完整记录.md#prompt-04) / [Prompt 05（链五·庭院视觉代理）](./ShadeTime_真实开发Prompt完整记录.md#prompt-05)、[Prompt 06](./ShadeTime_真实开发Prompt完整记录.md#prompt-06)、[Prompt 10](./ShadeTime_真实开发Prompt完整记录.md#prompt-10)、[Prompt 11](./ShadeTime_真实开发Prompt完整记录.md#prompt-11)、[Prompt 14](./ShadeTime_真实开发Prompt完整记录.md#prompt-14) | 省赛庭院精细立面/遮阳棚代理（TD004）与省赛特定赛前发布核查，未直接复用到国赛 M1 建筑白模与正交分段体块中；仅随完整记录原样保留以保证省赛历史完整。 |

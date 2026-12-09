# Paper Agent Benchmark 模块详细设计文档索引

本目录按模块（`M1`–`M7`，一模块一文档）存放 **Paper Agent Benchmark** 首期详细设计文档，严格对齐：
* 细化需求基线：[SRS v2.0](../requirements/SRS_detailed_requirements.md) 与 [PRD 人类阅读版](../requirements/PRD_human_readable.md)（基线 `main@57ab8422e2`）；
* 仓库架构与接口规范：[architecture.md](../../openspec/changes/paper-agent-benchmark-platform/architecture.md)、[design.md](../../openspec/changes/paper-agent-benchmark-platform/design.md)、[api.md](../../openspec/changes/paper-agent-benchmark-platform/development/agent-access/api.md)；
* 软件工程与安全标准：[engineering.md](../../.agents/skills/software-standards/references/engineering.md)、[api-and-data-compatibility.md](../../.agents/skills/software-standards/references/api-and-data-compatibility.md)、[build-and-dependencies.md](../../.agents/skills/software-standards/references/build-and-dependencies.md)、[security-and-privacy.md](../../.agents/skills/software-standards/references/security-and-privacy.md)。

---

## 模块设计清单

| 模块 | 设计文档 | 对应 OpenSpec 能力 | 核心落盘设计内容 | 关联拍板基线 |
| --- | --- | --- | --- | --- |
| **M1** | [M1-client-auth-carrier.md](M1-client-auth-carrier.md) | `agent-access` | Windows/Linux 载体 5 项硬准入、DSH Cordis 插件共享模块装载、Spring Security 双阶段 CSRF + RBAC + 跨账户 `404`、登出/切账户强清时序 | `DEC-01` |
| **M2** | [M2-agent-lifecycle.md](M2-agent-lifecycle.md) | `agent-access` | 平台与 Agent 解耦启动、Nacos 发现与 Resilience4j 熔断、内网最小权限服务认证、Ed25519 双公钥签名、5 分钟心跳 + 24h 离线反时钟回拨、停用联动网关熔断 | `DEC-06` |
| **M3** | [M3-paper-knowledge.md](M3-paper-knowledge.md) | `paper-knowledge` | 独立知识库登记、`OkfGitImportAdapter` 安全暂存导入与原子切换、Agent 多库绑定、`licenseScope` 权限标记、本机冻结快照校验检索与结构化引用对象 | — |
| **M4** | [M4-workspace-execution-sync.md](M4-workspace-execution-sync.md) | `workspace-execution` | 按账户独立 SQLite Schema、文件扩展名+魔数双检（20 MB/500 MB）、DSH 防注入 4 铁律与 81 项 Skill 按需加载、Windows ACL 分层防线、**方案 C 平台无状态透传网关 + 本机/BYOK 路由**、统一 Outbox 两阶段同步与冲突解决 | `DEC-02`, `DEC-03` |
| **M5** | [M5-benchmark-platform.md](M5-benchmark-platform.md) | `benchmark-evaluation` | 用例不可变版本锁、冻结评测集与运行清单、Worker 租约重试与复跑依赖核查、`QA`/`TASK` 确定性规则判分（禁用 LLM-as-a-Judge）、`EvidenceAccessGuard` 强鉴权、五项可比性守卫与 3 类 ECharts 组件 | `DEC-04` |
| **M6** | [M6-feedback-rsi-evolution.md](M6-feedback-rsi-evolution.md) | `agent-improvement` | 反馈模型归因与改评撤回共享、三集合逻辑 ID 互斥校验与 `2×RSI_TEST` 预算硬预留、8 态 RSI 实验状态机、Target 白名单（含 `paper-behavior.md`）、0 退化 $G_t=1$ Selector、Memory/Reflection 隔离、候选转 M2 签名发布与降级预案 | `DEC-02`, `DEC-05` |
| **M7** | [M7-nfr-security-ops.md](M7-nfr-security-ops.md) | 横切全部能力 | 双网络平面部署与 Compose 端口、全局 API 与乐观锁约定、6 类安全威胁纵深防御矩阵、Micrometer 指标与零敏感日志脱敏、100 账号/20 并发压测方案、迁移治理与 6 大 E2E 验收矩阵 | 全部 |

---

## 模块依赖全景

```mermaid
flowchart LR
    M1["M1 载体·认证·角色"] --> M2["M2 Agent 挂载·签名·许可"]
    M1 --> M3["M3 多知识库核心"]
    M2 -. 仅绑定子功能 .-> M3
    M1 --> M4["M4 本机工作空间·方案 C 网关·Outbox"]
    M2 --> M4
    M3 --> M4
    M1 --> M5["M5 Benchmark 维护台·离线考场·证据鉴权"]
    M2 --> M5
    M3 --> M5
    M1 --> M6["M6 反馈闭环·ARSI RSI 进化"]
    M2 --> M6
    M3 --> M6
    M4 --> M6
    M5 --> M6
    M7["M7 非功能·安全·可观测·部署运维 (横切 M1-M6)"]
```

## 统一技术栈基线速查
* **客户端与插件**：DSH `0.2.2-rc.5`（`vendor/dsh/`）、React + TypeScript + DSH 共享 UI 组件 + ECharts、Node 24 + pnpm 11.x、SQLite（单写 + WAL）、DSH 原生 JSONL 会话。
* **云端微服务**：JDK 21、Maven Wrapper 3.9.x、Spring Boot 4.0.0、Spring Cloud 2025.1.0、Spring Cloud Alibaba 2025.1.0.0、Nacos 3.1.x、Resilience4j、Spring Security、Spring JDBC、Actuator + Micrometer。
* **存储与离线进化**：MySQL 8.4 LTS（`db/schema/001_*.sql` ~ `006_*.sql`）、Redis、S3 兼容存储（开发期 SeaweedFS）、ARSI（`25905ecc6af6`）+ 受限 Linux 评测容器。

# 论文 Agent 服务与 Benchmark 平台详细设计

## Context

本项目目前只有工程与规格工作流骨架。论文内容来自独立维护的 OKF 0.2 知识库，其中速览、章节页和原文图表可以关联。DeepSeek Harness（DSH）是独立的 Node.js 运行时，上游目前处于开发者预览。[需求报告](proposal.md) · [架构设计与仓库目录](architecture.md) · [TransferAttack Wiki](https://github.com/vjp2964ztn-cyber/transferattack-wiki) · [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)

## Goals / Non-Goals

- 让网页使用、Agent 执行、用例评测和候选生成各有明确的服务、权限与版本边界。
- Spring Boot Benchmark 平台承载用户、知识库和评测控制能力。论文 Agent 作为独立的 Spring Cloud 微服务注册和部署。离线评测与 RSI 实验使用专用的执行环境。

## Decisions

### 技术选型与构建基线

| 层 | 首期选型 | 用途 |
| --- | --- | --- |
| Web | Vue 3、TypeScript、Vite、Vue Router、Pinia、Element Plus、Apache ECharts | Element Plus 提供布局、表单和状态组件，ECharts 绘制 Benchmark 趋势、结果分布与回归差异。用 EventSource 接收任务进度，刷新后从平台 API 恢复页面状态。 |
| Java | JDK 21、Maven Wrapper 3.9.x、Spring Boot 4.0.x、Spring Cloud 2025.1.x | 平台和 Agent 适配服务单独构建。Spring Boot 管理 Java 依赖版本，Spring Cloud BOM 管理 Cloud 版本，锁定配套补丁版本。 |
| 平台后端 | Spring MVC、Spring Security、Spring JDBC、Actuator、Micrometer | MVC 支持 REST 与 SSE，JDBC 负责任务租约和版本切换。MySQL 表结构以仓库中的 SQL 文件维护。 |
| 服务发现与调用 | Spring Cloud Alibaba 2025.1.x、Nacos 3.1.x、LoadBalancer、Spring RestClient、Resilience4j | 通过 `spring-cloud-starter-alibaba-nacos-discovery` 注册和发现 Agent。平台按 Agent 限制并发、调用时长和故障影响范围。 |
| 平台存储 | MySQL 8.4 LTS、Redis | MySQL 持久化业务、队列、审计和评测。Redis 缓存目录及短期状态，通过 Pub/Sub 唤醒 SSE 推送，事件补读从 MySQL 取。 |
| 文件与证据 | S3 兼容对象存储、AWS SDK for Java 2.x | 保存持久工作空间文件、允许存档的语料、产物、评测证据和候选包。本地部署采用单节点 SeaweedFS 的 S3 接口，复用现有 S3 兼容服务时验证相同契约。 |
| Agent 运行 | DeepSeek Harness、官方 Python SDK、Python 3.12、Node.js 24 LTS | Java 适配服务通过受控执行器运行 Python SDK。SDK 通过 stdio JSON-RPC 驱动 DSH。在线问答和离线评测采用同一 Agent 配置与工具清单。 |
| 离线改进 | ARSI WikiSkill 策略、独立评测与实验执行器 | 先验证 ARSI Evaluator 对接。平台控制实验和展示结果，候选修改、模型调用与评测在独立执行资源上运行。 |
| 首期部署与测试 | Linux、Docker Compose、JUnit 5、Testcontainers、Vitest、Playwright | Compose 用于本地集成与小团队单机部署。测试覆盖真实数据库、Agent 协议、浏览器链路与运行隔离。 |

Spring Cloud 官方兼容矩阵列出 Cloud 2025.1 支持 Boot 4.0.x。DSH 调研基线提交为 `841f76d3c519`，CLI 清单标识 `0.2.3-alpha.3`。该提交要求 Node 24.22.3 及以上的 24.x，或 26.13.1 及以上。ARSI 调研版要求 Node 24.x，二者可采用满足 DSH 最低版本的 Node 24 镜像，分别使用上游清单声明的 pnpm。选定即将构建的提交、包或镜像摘要及依赖补丁版本，纳入锁文件与构建记录。DSH 仍在开发者预览，接入小需求要用实际锁定组合跑 SDK 和 AgentBundle 兼容性测试。[Spring Cloud 兼容矩阵](https://github.com/spring-cloud/spring-cloud-release/wiki/Supported-Versions) · [Spring Boot 系统要求](https://docs.spring.io/spring-boot/4.0/system-requirements.html) · [DSH 构建清单](https://github.com/deepseek-ai/deepseek-harness/blob/841f76d3c51966375ebed9b25512ebce4ac02079/package.json) · [DSH CLI 版本](https://github.com/deepseek-ai/deepseek-harness/blob/841f76d3c51966375ebed9b25512ebce4ac02079/apps/cli/package.json) · [ARSI 构建清单](https://github.com/ARSI-LAB/ARSI/blob/25905ecc6af69b17549a7cf0f6956fc380d621fd/package.json)

Spring Cloud Alibaba 官方矩阵给出的配套基线是 Alibaba `2025.1.0.0`、Spring Cloud `2025.1.0`、Spring Boot `4.0.0` 和 Nacos `3.1.1`。实施时按兼容矩阵锁定补丁版本，用真实 Nacos 检查注册、发现和重连。[Spring Cloud Alibaba 版本矩阵](https://sca.aliyun.com/en/docs/2025.x/overview/version-explain/)

### Spring Cloud 微服务挂载

- **Spring Boot Benchmark 平台**独立启动和发布，向 Vue 3 提供统一 API。平台负责身份与权限、Agent 目录、会话与工作空间元数据、语料版本、用例、评测报告与反馈。MySQL 8 持久化业务记录，Redis 协调短期状态与并发任务。工作空间文件通过受控接口交付，Agent 使用任务授权访问所需输入和产物接口。
- **论文 Agent 微服务**独立构建、部署、扩缩容和回退。Java 适配服务使用 Maven 构建，通过 Spring Cloud 注册独立服务标识和健康状态。适配服务调用独立的 DSH 运行时，向平台提供能力描述、问答、异步任务提交与状态查询、产物元数据和实际 Agent 版本。适配层持有 DSH 版本与插件依赖，平台的构建依赖只包含服务契约与通用客户端。
- **挂载与路由。** 论文 Agent 就绪后通过 Nacos Discovery 注册实例。平台在当前环境的 Nacos namespace 和 group 内查找部署配置中登记的论文 Agent，再用服务契约检查能力和版本。服务标识和调用契约可用于后续 Agent 接入。Nacos 首期负责注册发现，平台启动配置从环境与本地配置文件读取。
- **生命周期。** 管理员在平台启用通过契约检查的 Agent。停用后阻止新在线提交并取消未领取的任务，已执行中的任务按时限收尾。历史会话及报告由平台保留。原发布包和语料仍可用时，历史运行可按原配置离线复跑。[挂载与停用流程](architecture.md#agent-挂载知识库与停用)
- **故障边界。** 启动和就绪检查只依赖平台自身的必要组件。Nacos 发现客户端异步初始化并在断开后重连。Agent 调用设定超时、按服务隔离并发与熔断，错误落在受影响的 Agent 和任务。目录、历史记录、用例维护及既有报告从平台自身数据读取。在线 Agent 和离线用例执行使用独立实例和运行资源，避免实验阻塞线上请求。

```mermaid
flowchart LR
    Web[Vue 3 网页] --> Platform[Spring Boot Benchmark]
    Platform --> MySQL[(MySQL 8.4)]
    Platform --> Redis[(Redis)]
    Platform --> Object[(S3 对象存储)]
    Platform -. 服务发现 .-> Nacos[Nacos]
    Adapter[论文 Agent Spring Cloud 微服务] -. 服务注册 .-> Nacos
    Platform -->|内部 HTTP| Adapter
    Adapter -->|执行器 / Python SDK| DSH[隔离 DSH 运行环境]
    DSH --> Home[(会话专属 DSH 持久卷)]
    Platform -->|评测与实验任务| Offline[离线 Evaluator / ARSI]
    Offline -->|候选版本| TestDSH[隔离评测 DSH]
    Offline --> Object
```

### DSH 持久化调研与 PostgreSQL 决策

| 调研项 | 上游实现 | 首期处理 |
| --- | --- | --- |
| 会话事件 | 已发布 profile 默认挂载 `dsh-session-persistence-jsonl`，基线 profile 将事件写入 `DSH_HOME/sessions`。标准配置可用 Zstandard 压缩。事件日志和恢复格式由 DSH 管理。 | 采用 JSONL，把每个会话的 `DSH_HOME` 存在 Agent 节点持久卷，通过 SDK 读写。同一个 home 任一时刻只有一个执行进程。 |
| 可选 SQLite 会话库 | `dsh-session-persistence-sqlite` 可替换 JSONL provider，库位于 `<root>/.segments/sessions.sqlite`，首次打开可导入既有 JSONL，每个 Session 仍只有一个写入者。 | 首期保留默认 provider。需要本地分析或测得文件规模成为瓶颈时，先验证 SQLite 切换、历史导入与停机备份。 |
| 运行时非会话数据 | DSH storage 子系统单独管理 workspace 记录、sidecar 等，所核查版本提供 JSON 和 SQLite。基线 profile 的 JSON 后端位于 `DSH_HOME/storages`。 | 保留所选 profile 需要的本地数据及附件，随会话 home 管理。平台工作空间及访问权限记录仍由 MySQL 管理。 |
| 恢复边界 | Python SDK 的 `resume_session(saved_session_id)` 使用原 `dsh_home` 和 workspace 恢复历史。SDK 文档明确 shell、浏览器等外部进程无法恢复。 | 正常停机归档后可续接历史。执行中断记为中断或超时。用户可以明确重试允许重放的任务。 |

所核查的 DSH 存储实现未发现内置 PostgreSQL provider。**首期 Agent 侧无需部署 PostgreSQL。** DSH 会话日志已有持久化实现，任务受理、幂等、状态和授权由平台持久化。将来若需要多节点无驻留目录迁移、跨实例共享写入，或出现明确的 Agent 自有事务实体，再评估 PostgreSQL 及会话 provider、迁移和双版本兼容成本。增加 PostgreSQL 本身不会获得 DSH 会话恢复能力。[DSH 基线 profile](https://github.com/deepseek-ai/deepseek-harness/blob/841f76d3c51966375ebed9b25512ebce4ac02079/packages/bundle/base/cordis.patch.yml#L140-L190) · [JSONL provider](https://github.com/deepseek-ai/deepseek-harness/blob/841f76d3c51966375ebed9b25512ebce4ac02079/packages/session/session-persistence-jsonl/README.md) · [SQLite provider](https://github.com/deepseek-ai/deepseek-harness/blob/841f76d3c51966375ebed9b25512ebce4ac02079/packages/session/session-persistence-sqlite/README.md) · [非会话存储](https://github.com/deepseek-ai/deepseek-harness/blob/841f76d3c51966375ebed9b25512ebce4ac02079/packages/storage/README.md) · [SDK 会话恢复](https://github.com/deepseek-ai/deepseek-harness/blob/841f76d3c51966375ebed9b25512ebce4ac02079/python/sdk/README.md#L42-L63)

### 数据归属与 MySQL 模型

| 数据 | 规范位置 | 关键字段与约束 |
| --- | --- | --- |
| 身份、角色与空间 | MySQL `user_account`、`user_role`、`workspace` | 用户由管理员开通，首期角色为 `USER`、`ADMIN`。`workspace.user_id` 唯一。Spring Session JDBC 持久保存网页登录会话，Cookie 使用 HttpOnly、Secure、SameSite，写请求校验 CSRF。 |
| Agent 注册、版本与路由 | MySQL `agent_registration`、`agent_release`，Nacos 实例发现 | `agent_key` 唯一，登记允许调用的 `service_id`、契约版本、启用状态和可用能力。发布记录保存 AgentBundle 摘要、镜像摘要、DSH 版本和生效时间，按 `agent_key` 查询。`service_id` 不从浏览器传入。 |
| 知识库及 Agent 绑定 | MySQL `corpus_source`、`agent_corpus_binding` | `corpus_id` 标识知识库，登记导入适配器及生效修订。绑定按 `(agent_key, corpus_id)` 唯一，可为 Agent 选择一个默认库。会话、独立任务与评测运行保存所用库和修订。 |
| 会话与回答 | MySQL `conversation`、`message`、`message_citation`，DSH home | 平台存用户可见问答、引用、归属、Agent 版本、运行时会话 ID、节点绑定和 DSH 版本。历史按 `(workspace_id, updated_at, id)` 查询，消息按 `(conversation_id, seq)` 唯一。DSH 的完整运行事件由原生 provider 保存。 |
| 任务、进度与文件 | MySQL `run_job`、`run_event`、`workspace_file`、`artifact`，对象存储 | `run_job` 存请求摘要、状态、执行代次、租约与截止时间。`(workspace_id, operation, idempotency_key)` 唯一，`run_event(job_id, seq)` 唯一。上传文件和任务产物记录归属、对象键、长度、摘要、媒体类型与可用状态。 |
| 语料、用例及评测 | MySQL `corpus_revision`、`paper_source`、`benchmark_case`、`benchmark_case_version`、`benchmark_suite`、`benchmark_suite_version`、`suite_case`、`benchmark_run`、`case_result`、`benchmark_baseline` | 语料用 `(source_id, git_sha)` 去重，来源固定相对路径和文档锚点。用例和评测集发布后冻结，运行引用准确版本。逐例结果按 `(run_id, case_version_id, trial_no)` 唯一，证据引用对象键及摘要。 |
| 反馈、RSI 与发布审计 | MySQL `answer_feedback`、`rsi_experiment`、`rsi_round`、`agent_candidate`、`release_audit`，对象存储 | 点赞和点踩关联原回答及版本，`(message_id, user_id)` 唯一，重新评价更新本人的评价。失败反馈经管理员审核后可转为评测用例。实验和版本操作保留轮次、选择理由与审计。 |

业务主键使用由服务端生成的 UUID，对外以字符串传输，MySQL 使用 `BINARY(16)`。时间统一 UTC，存 `DATETIME(6)`。可过滤状态、版本及归属使用普通列，变动的评分参数、运行配置和事件载荷使用带版本号的 JSON。保留历史引用所依赖的语料与对象后再做保留期清理。生产写入和迁移使用独立数据库角色。Agent 运行环境只持有针对单个任务、用途和有效期的访问授权。

对象提交先暂存上传，再由平台核对摘要、授权与执行代次，在同一事务中登记产物、提交任务终态及事件。对象可读以 MySQL 已提交的记录为准。事务失败时可按原代次重复确认，未登记暂存对象由清理任务回收。Redis 丢失后从 MySQL 重建目录和任务进度。已发送的 SSE 事件可按持久化事件序号补读。

### 页面入口和角色权限

| 角色 | 登录后可用的页面 |
| --- | --- |
| 普通用户 `USER` | 默认打开 Agent 工作空间。可选择 Agent、查自己的会话、提问、上传材料、处理文件、生成论文提纲或章节草稿、跟踪任务、下载产物及评价回答。 |
| 管理员 `ADMIN` | 可使用自己的 Agent 工作空间，并在导航中看到 Benchmark 维护台。可管理语料与评测集、运行和对照评测、审核反馈、启动 RSI 和管理 Agent 生效版本。 |

Vue 通过 `GET /api/v1/me` 获取服务端角色，决定导航及路由权限。Spring Security 在每个 `/api/v1/admin/**` 入口核验管理员角色。工作空间、上传文件、任务、事件和下载仍单独核验资源归属，管理员的反馈查看权限按已授权材料计算。下文「维护者」指由管理员承担的业务职责。

### 前端组件设计

| 页面或区域 | Element Plus 组件 | 业务交互 |
| --- | --- | --- |
| 应用外壳与登录 | `ElContainer`、`ElMenu`、`ElForm`、`ElInput` | 登录后按角色渲染导航。管理员从侧栏进入 Benchmark，普通用户直接进入论文 Agent 工作空间。 |
| 论文问答 | `ElInput`、`ElButton`、`ElDrawer` | 复用项目自己的消息、论文引用和评价组件。点击引用侧栏展示证据位置，按钮展示本人当前评价。 |
| 工作空间和任务 | `ElUpload`、`ElTable`、`ElProgress`、`ElTag` | 上传后选择资料，提交阅读或写作任务。任务列表展示排队、执行、完成、失败和下载入口。 |
| Benchmark 维护台 | `ElTabs`、`ElSelect`、`ElTable`、`ElPagination`、`ElDialog` | 按论文 Agent 和评测集切换视角，筛选版本和状态，查看报告。发布评测集、指定基线及停用 Agent 使用明确的操作提示。 |
| 页面状态 | `ElSkeleton`、`ElEmpty`、`ElAlert` | 加载、无数据、Agent 暂不可用和权限错误有对应状态。评测差异用文字配合状态色表达。 |

统一在 `apps/web/src/styles/` 管理 Element Plus 主题变量与项目布局样式。页面按角色与业务模块组织，论文引用、进度和逐例差异组件由对应业务数据驱动。[前端目录](architecture.md#仓库目录)

### Benchmark 图表设计

| 页面 | ECharts 图表 | 数据与交互 |
| --- | --- | --- |
| 评测概览 | 通过率与覆盖率折线 | 按 Agent、评测集版本和时间范围筛选。数据点显示运行时间、发布版本、比例和分母，点击进入运行详情。同一评测集版本且评测条件一致的运行连线，缺少可判定数据的点留空。 |
| 运行详情 | 结果分布条形图 | 展示通过、未达标、运行异常、待复核和未完成的计数。点击结果类别筛选对应的逐例结果表。 |
| 回归对照 | 差异计数条形图 | 展示改善、退化、持平和不可比的用例数。点击类别筛选差异表，指标变化仅在可比运行中展示。 |

后端提供图表、报告概览与表格共享的指标和计数。图表采用管理员权限，保持文字标签及可查阅的表格。按需加载 ECharts 折线与条形模块，组件放在 `apps/web/src/components/charts/`。图表随布局变化调整，切换页面时释放实例。[图表数据接口](development/agent-access/api.md#benchmark-图表数据)

### 用户工作空间和运行边界

- 每名用户有一个逻辑工作空间，可跨任务使用已登记文件。平台把本次授权输入按摘要装入只读目录，为当前任务建立独立可写工作目录，结束后上传符合任务声明的产物。即使同一用户发起并行任务，各任务的临时目录也独立。会话续跑时，在容器里用相同绝对工作路径恢复 DSH 记录。
- **上传与使用。** 平台接收本工作空间的文件上传，检查类型、长度和内容，将通过校验的文件登记为可用，返回文件 ID。提交文件处理任务时通过 ID 选择输入，平台从当前工作空间解析这些 ID，再为 Agent 下发任务级授权。失败的暂存对象按既有清理流程回收。
- **论文写作。** 用户选择目标章节、写作要求、允许使用的论文来源或已上传材料。Agent 在隔离工作目录生成可下载的 Markdown 论文提纲或章节草稿，保留来源引用并标记证据不足的主张。工作空间展示任务进度及产物。
- 在线每次问答或执行启动非特权容器运行 DSH。仅挂载当前会话受保护的 `DSH_HOME`、授权输入和当前任务工作目录。根文件系统只读，限制 CPU、内存、进程数、工作目录与时限。平台、运行器管理面及存储管理凭据均在执行容器之外，运行器控制面与适配服务通过内部接口协作。离线评测和候选实验有独立网络与数据卷。
- 采用项目控制的 DSH SDK profile，允许论文检索、读取本次输入和生成批准的文档产物。SDK 显式传入随版本发布的 `.dsh/cordis.patch.yml`，DSH 按配置加载论文专用 Skills 和服务级 `AGENTS.md`。该 profile 禁用通用 shell、插件安装、任意 Web 访问以及非必需的可选子系统。SDK 调用使用普通 prompt 路径，用户文字不会被适配器转为运行时命令。模型请求只经批准的端点，使用受限凭据。[论文 Agent 的 DSH 配置与指令](architecture.md#论文-agent-的-dsh-配置与指令)
- DSH 官方把开发者预览的 sandbox 定位为辅助控制，隔离靠容器、进程、文件授权和网络限制落实。基线 profile 默认包含会话日志上传组件。项目 profile 移除 `session-log-deepseek` 并关闭不需要的遥测，在接入测试中核对出站请求体和日志。用户只看到已获授权的输出和引用。[DSH 安全说明](https://github.com/deepseek-ai/deepseek-harness/blob/841f76d3c51966375ebed9b25512ebce4ac02079/SAFETY.md) · [SDK profile](https://github.com/deepseek-ai/deepseek-harness/blob/841f76d3c51966375ebed9b25512ebce4ac02079/packages/bundle/sdk-app/README.md) · [会话日志上传](https://github.com/deepseek-ai/deepseek-harness/blob/841f76d3c51966375ebed9b25512ebce4ac02079/packages/session/session-log-deepseek/README.md)

### 网页和服务接口

浏览器经同源入口访问平台。平台负责认证、工作空间归属和统一任务状态。Agent 的内部凭据、会话标识和运行路径只在服务间传递。Web API 的路径、示例与本地联调端口见[开发文档](development/agent-access/api.md)。

平台→Agent 接口包括 `GET /internal/v1/capabilities`（Agent 标识、契约版本、版本摘要、任务和语料能力）和 `PUT /internal/v1/runs/{jobId}`（以 `jobId` 和执行代次幂等提交），另提供运行状态查询和取消。提交携带截止时间、Agent 版本、任务类型、知识库 ID 与修订、授权输入引用和会话恢复信息。Agent→平台包括以代次校验的 `claim`、`heartbeat`、`events` 和 `complete`。回调由平台按服务身份及任务绑定授权，与浏览器 API 使用不同认证入口。

内部服务需要检查契约版本与能力。版本内新增字段采用可选字段，破坏性变更发布新主版本。缓存超期且服务发现异常时，平台展示最近一次获取的 Agent 目录并标明服务状态。

### 首期容量与排队

- 首期面向 100 名可使用平台的用户。以 100 个账号、20 个并发活跃 Web 会话作为首轮验收负载，其中最多 20 条 SSE 连接。在线 Agent 初始设 5 个并行执行槽，按实例资源和模型供应商限额配置。离线 Benchmark 与 RSI 使用独立额度和执行资源。
- 已受理且等待执行槽的任务保持 `QUEUED`，前端可查询状态。为等待队列设置可配置上限，超出时向新提交返回 `429 QUEUE_FULL`。已受理任务的同键重试优先返回原记录。平台读取、任务受理和 SSE 状态由平台自身资源承载。
- 用 100 个测试账号准备代表性历史数据。20 个客户端持续 15 分钟访问 Agent 列表、历史会话、提交和订阅接口。用受控模型模拟负载填满 5 个执行槽并覆盖排队与重连。目标是目录、历史读取及成功受理的响应耗时各自 P95 ≤ 1 秒，模型生成与排队耗时单独记录。验收核对已受理任务与持久化记录一致，避免重复执行及丢失终态。上线前用真实模型核对配额和执行吞吐，并记录测试硬件、数据量、错误率和各阶段耗时。

### 执行状态、幂等与恢复

1. **接受。** 平台在一个 MySQL 事务内创建任务与初始事件，使用唯一约束去重，同键同请求返回原任务。同一个会话串行提交可执行轮次，其他会话可并行。状态查询与 SSE 都以平台任务记录为准。
2. **派发。** 平台的独立派发线程用 InnoDB `FOR UPDATE SKIP LOCKED` 领取候选任务，分配有时限的租约与单调执行代次。适配服务启动容器前向平台取得一次性执行许可，平台以事务条件更新记录该代次已领取。确认超时可查状态并重复发同代请求，只有首次领取成功的执行者可启动。租约到期后，尚未领取的任务可以生成新代次重新派发。
3. **运行。** Agent 使用 DSH SDK 发起问答或执行。进度事件通过回调保存到 MySQL，由执行代次和 Agent 事件 ID 去重。平台分配持久化序号供 SSE 补读。Agent 定时续租。适配器失去租约要终止容器，平台拒收过期代次的回调和产物登记。截止或收到取消请求后终止任务进程，等待退出确认或租约到期再写终态。已启动后失联的任务记录为中断，自动重发只适用于未取得执行许可的任务。
4. **提交。** Agent 上报回答或产物清单与模型、版本和退出原因。平台核对权限和引用，原子写入业务结果及终态并释放当前会话的运行名额。终态包括 `SUCCEEDED`、`FAILED`、`TIMED_OUT`、`CANCELLED`、`INTERRUPTED`，中间状态包括 `QUEUED`、`DISPATCHED`、`RUNNING`、`CANCELLING`。可安全重放的任务由用户发起新尝试，使用新的幂等键并关联原任务。
5. **恢复。** 新会话使用当前 Agent 发布版本。已有会话按其保存的运行时镜像、节点、原 `DSH_HOME` 和 DSH 会话 ID 调用 `resume_session`。首期同一会话固定到原节点或原卷，可在相同卷重启后继续。恢复失败时明确展示运行历史不可续接，平台已保存的会话内容与产物仍可查阅，用户可另开会话。版本发布和回退保留上一版运行时及会话卷直至相关会话完成、迁移或到达保留期限。

### 语料修订与检索

- **来源与绑定。** 首期从 OKF/Git 导入适配器开始。同格式的新知识库通过配置登记，其他格式通过增加导入适配器接入。适配器交付稳定文档标识、版本与引用定位。Agent 可绑定多个允许访问的知识库。单次会话和独立任务固定一个绑定库及其修订，已开立会话沿用原修订。停用绑定时拒绝该库的新会话及任务，已保存历史仍可查询。
- **导入和检索。** 维护台指定允许来源和 Git SHA，从 `wiki/` 的 OKF 索引解析论文、速览、章节及可用图表位置，校验相对路径、内容摘要和可归档权限。先在暂存区生成快照与索引，校验成功后事务切换生效版本。首期用论文标识、标题、主题与章名检索，再按 `digest.md` 和相关章节取证。源内容使用版本化对象引用，MySQL 保存结构化索引。基线先验证这种检索覆盖代表性问题，再根据语料规模和命中情况评估全文或向量索引。引用保存仓库、提交、文件路径及可用的章节、页码或图表定位。[知识库结构](https://github.com/vjp2964ztn-cyber/transferattack-wiki/blob/706a2d470bbd97b020012b603d1b82994de0d2ca/ARCHITECTURE.md)

### Web Benchmark 维护台

管理员可在网页独立完成基线建立、回归评测、历史复跑和版本对照。评测用例、评分材料、结果和证据从 Benchmark 维护台访问。RSI 从维护台选取已发布的训练、验证和独立测试集，引用同一套评测运行与结果。

- **按 Agent 管理。** 先选 `agentKey`，再选一个兼容评测集及发布版本。该 Agent 在不同评测集上的运行和基线各自管理。
- **按评测集管理。** 先选 `suiteVersionId`，查看论文 Agent 的兼容发布版本；选择两个运行后按用例对照。查询和存储保留 `agentKey` 供未来跨 Agent 扩展。

| 页面 | 操作与可见结果 |
| --- | --- |
| 评测概览 | 查看近期运行、当前进度和已指定的基线。可按 Agent 版本、评测集和状态筛选并进入详情。 |
| 用例库 | 从语料证据或审核后的反馈建立问答、执行用例。记录输入、来源、评分依据及预期产物。草稿可修改、提交和复核。退回时保存理由。已审核版本作为不可变的引用，后续修改创建新版本。 |
| 评测集 | 选择已审核的用例版本，登记集合名称及用途，发布冻结版本。发布新评测集版本后，原运行仍关联原版本。 |
| 评测运行 | 选择 Agent 版本、评测集版本、语料和执行配置，从网页发起运行。进度包含用例总数和各类结果数。可取消待执行与可中断工作，也可按原清单复跑，生成关联的独立运行。 |
| 结果与回归对照 | 查看运行配置、通过率、覆盖率、耗时和逐例证据。将已完成运行设为指定评测集版本下的基线，再与另一运行对照，查看改善、退化、持平与不可比项。 |
| 反馈与 RSI | 审核点踩并整理出可单独执行的用例。从已发布评测集发起 RSI、查看迭代与独立测试，再决定是否采用或回退 Agent 版本。 |

- **用例、评测集和基线数据。** 用例使用稳定 ID，版本关联审核状态、来源和评分规则。评测集版本固定同一个语料修订，通过 `suite_case` 引用确定的用例版本并冻结顺序。使用 `benchmark_baseline` 记录同一 `agent_key` 和评测集版本下的当前基线运行、选择人和时间，变更记录进入审计。历史对照继续通过具体运行 ID 复查。
- **受理、复跑和取消。** 提交时保存运行清单，记录 AgentBundle、镜像、模型版本、语料、评测集、规则、评测器版本、权限和预算。运行状态包括排队、执行、待评分复核、完成、故障、取消中和已取消。取消保留已提交的逐例结果，未执行项标为未完成。复跑复制原清单并关联原运行；依赖已失效时返回具体依赖及处置结果。
- **执行与评分。** 用例在独立工作目录执行。问答按参考要点和引用支撑性评分，执行按任务终态和产物规则评分。需要人工复核的用例先显示待复核，复核保存判定、理由、操作者和证据。完成后的结果与运行清单保留供历史查询。
- **指标与比较。** 通过率使用可判定用例为分母，覆盖率使用已判定用例数除以用例总数。运行异常、待复核与未完成分别显示，分母为零时标明无可用结果。论文 Agent 的版本回归固定评测集版本、语料、评分、覆盖和外部执行条件，逐例按用例版本匹配，同时展示被测发布及其模型配置。条件不同或有效覆盖不一致时展示不可比原因。不同评测集的指标分别呈现。

[Benchmark 开发接口](development/agent-access/api.md#评测运行)

### ARSI RSI 实现与项目映射

以下实现核对基于本地 ARSI 提交 `25905ecc6af6`。

#### ARSI 如何改变被测 Agent

1. **定义可改动的 Agent。** Recipe 连接基线、Target、Policy、优化 Agent 和 Evaluator，并设定实验预算。Application 把 DSH AgentBundle 基线保存为初始候选。DSH WikiSkill 的 Target 允许创建、修改和删除指定位置的 `SKILL.md`，并保护基础提示词、加载代码、清单和依赖锁。候选改动针对 DSH 加载的资源文件，模型版本由评测配置指定。[DSH WikiSkill Recipe](https://github.com/ARSI-LAB/ARSI/blob/25905ecc6af69b17549a7cf0f6956fc380d621fd/examples/harness/dsh-wikiskill/recipe.yaml#L1-L28) · [Target](https://github.com/ARSI-LAB/ARSI/blob/25905ecc6af69b17549a7cf0f6956fc380d621fd/examples/harness/dsh-wikiskill/target.yaml#L1-L21)
2. **生成并验证候选。** Proposer 把父版本、目标及授权的评测证据交给优化 Agent。它将结构化修改应用到父版本的临时副本，再由 Application 检查路径和改动限制、校验 Skill 与 Bundle，登记候选、父版本和差异。无有效变化时可返回现有版本。Evaluator 使用候选实例执行指定用例，保存 Measurement，包含评测状态和可授权引用的证据。优化调用与被测 Agent 的执行有各自角色。[Proposer](https://github.com/ARSI-LAB/ARSI/blob/25905ecc6af69b17549a7cf0f6956fc380d621fd/src/plugins/proposer-agent/service.ts#L140-L203) · [候选提交](https://github.com/ARSI-LAB/ARSI/blob/25905ecc6af69b17549a7cf0f6956fc380d621fd/src/plugins/shared/file-application/files.ts#L162-L215) · [Bundle 校验](https://github.com/ARSI-LAB/ARSI/blob/25905ecc6af69b17549a7cf0f6956fc380d621fd/src/plugins/application-agentbundle/service.ts#L14-L41) · [Evaluator](https://github.com/ARSI-LAB/ARSI/blob/25905ecc6af69b17549a7cf0f6956fc380d621fd/src/plugins/evaluator-agentbench/service.ts#L35-L128)
3. **让选择结果进入下一轮。** WikiSkill 先用固定验证集测基线。每轮在训练集运行当前版本，Proposer 据此提出改动，再用同一个验证集测候选。默认 Selector 比较通过率，只有严格提升才更新当前版本，持平时继续用原版本。按轮次上限或目标分数结束，可把最终版本送入独立测试集。Harness² 的 DSH 示例采用另一种策略，每项任务都从固定基线运行，分别探索通用执行改动和领域改动，组合后重新运行，并对组合产物做匿名比较。这两条策略的跨轮状态不同。[WikiSkill Policy](https://github.com/ARSI-LAB/ARSI/blob/25905ecc6af69b17549a7cf0f6956fc380d621fd/src/policies/wikiskill/policy.yaml#L79-L187) · [指标选择](https://github.com/ARSI-LAB/ARSI/blob/25905ecc6af69b17549a7cf0f6956fc380d621fd/src/plugins/selector-metrics/service.ts#L12-L37) · [Harness² Policy](https://github.com/ARSI-LAB/ARSI/blob/25905ecc6af69b17549a7cf0f6956fc380d621fd/src/policies/harness2/policy.yaml#L79-L213)

#### Memory 和 Reflection 如何改变后续提议

- **Memory 保留经验。** WikiSkill 在训练步骤后用授权的评分和执行证据更新版本化文本快照。指定的优化组件在后续调用中读到当前 Memory，例如「引用结论前先核对实验设置和原表」。该快照属于优化实验，和论文语料库分别管理。[WikiSkill Memory 配置](https://github.com/ARSI-LAB/ARSI/blob/25905ecc6af69b17549a7cf0f6956fc380d621fd/src/policies/wikiskill/memory.yaml) · [Memory 运行时](https://github.com/ARSI-LAB/ARSI/blob/25905ecc6af69b17549a7cf0f6956fc380d621fd/src/runtime/evolution/memory.ts#L143-L223)
- **Reflection 改进优化器。** WikiSkill 默认在轮末用训练阶段的证据分析提议过程，修订 Proposer 自己的提示词或其他许可资源。运行时校验并激活修订，后续提议可用更新后的资源。被测 DSH Bundle 仍经候选提交和验证集选择获得新版本。WikiSkill 通过步骤过滤控制 Memory 和 Reflection 的证据，验证集和独立测试不进入这两个模块。[WikiSkill Reflection 配置](https://github.com/ARSI-LAB/ARSI/blob/25905ecc6af69b17549a7cf0f6956fc380d621fd/src/policies/wikiskill/reflection.yaml) · [Reflection 运行时](https://github.com/ARSI-LAB/ARSI/blob/25905ecc6af69b17549a7cf0f6956fc380d621fd/src/runtime/evolution/reflection.ts#L438-L495) · [样例证据边界](https://github.com/ARSI-LAB/ARSI/blob/25905ecc6af69b17549a7cf0f6956fc380d621fd/examples/harness/dsh-wikiskill/README.md#L3-L11)

#### 首期接入方式

1. **把点踩变成训练任务。** 维护者从错误引用等反馈中提炼可复跑的问题、论文证据、预期和评分条件，经审核后进入训练集。每次实验冻结相互独立的训练集、验证集、独立测试集及论文修订。优化 Agent、Memory 和 Reflection 只读取授权的训练证据。按用例归属和证据权限分别校验，验证与独立测试的样本、原始输出和评分细节保留在评测侧。
2. **运行 WikiSkill 式循环。** 从当前线上 DSH 版本快照初始化离线父版本。首个实验目标选引用和阅读流程相关的 Skill，其他提示词按明确的 Target 配置启用。每轮运行训练、生成候选、检查差异、执行同条件验证并记录选择理由。改进且满足防退化条件的候选成为下一轮父版本。持平、退化、结果不可比较或无有效改动时保留父版本。耗尽轮次、评测次数或时间预算后返回当前最优的有效版本。每轮保存父版本、候选、差异、证据、实际模型、验证结果及 Memory 版本。Reflection 可以单独启用，修订限于优化器资源，记录其版本及使用它的后续调用。
3. **对照并交付候选。** 为最终验证预留评测预算，在冻结的独立测试集上运行初始基线和最终候选，展示问答、引用和产物等逐例结果。独立测试中断时，报告标明验证未完成。维护者确认后，使用 Agent 微服务自身的版本发布和回退机制，Spring Boot 平台按同一契约继续服务。历史会话和评测记录保留实际处理版本。
4. **验证集成契约。** 优先验证 ARSI 自定义 Evaluator 能否调用本项目 Benchmark 执行器，并将候选版本、用例、状态和逐例证据映射到 Measurement。也验证离线候选能使用与在线论文 Agent 相同的 DSH 配置和能力。若评测接入契约无法满足这些条件，则沿用论文 Benchmark 的 Evaluator，通过独立的实验执行器实现上述 WikiSkill 循环。Spring Boot 平台负责发起实验和展示结果，实验执行器管理候选与轮次。

## Risks / Trade-offs

- **DSH 接口可能发生变化** → 固定运行时及插件版本，将依赖集中在适配层，更新时复验接入和典型任务。
- **论文或附件内容影响执行行为** → 在模型之外执行权限、工具和运行环境约束，并从真实提交入口验证隔离。
- **语料更新、模型漂移和评分差异会影响对照** → 固定能固定的版本与参数，记录实际运行配置，报告缺失依赖和无法确认的比较条件。
- **反馈样本具有选择偏差** → 成对展示目标失败样本和独立回归集结果，避免单靠点踩数或目标样本结果决定采用。
- **离线实验对线上造成资源争用** → 在 Agent 停用、响应超时及实验运行时，验证平台关键路径可用并核对调用隔离。
- **本地持久卷随节点丢失** → 保留会话归档及平台业务历史。恢复演练以相同路径重挂 DSH home，坚持单写。首期接受已运行任务中断，节点或卷恢复后再续接会话历史。
- **第三方论文资料的使用条款因来源而异** → 保留来源与可见范围，按授权决定可存储、展示或送入模型处理的内容。

## Migration Plan

### 部署和回退

1. 用独立镜像交付平台、Nacos、论文 Agent 适配服务、在线运行器和离线执行器。Vue 生产构建由同源入口托管。Compose 中先启动 MySQL、Redis、对象存储和平台，确认平台就绪与历史访问，再启动 Nacos 及 Agent，验证发现能够恢复。首期使用单节点 Nacos，启用鉴权，服务端口留在内部网络。部署凭据由各服务独立注入，迁移任务使用专门账户。
2. Agent 镜像随版本锁定 DSH profile、SDK、工具声明、Bundle 与模型配置。为发布标记新增可路由的版本，加载验证通过后再切换新会话的默认版本。保留仍有会话绑定的旧镜像和卷。回退只切换默认 Agent 版本，已有会话遵循原绑定和兼容检查。
3. 在仓库 `db/schema/` 维护编号 SQL。空库从 `001-init.sql` 开始，按编号顺序应用脚本。已有数据的环境由发布者按发布说明应用尚未执行的脚本，应用前备份，应用后检查关键数据与接口。已共享的脚本保持原样，后续结构改动采用新编号。数据库备份和对象存储备份通过对象摘要和备份时间核对。暂停对应会话写入并让 SDK 有序退出后快照 DSH home，恢复时用原相对目录结构、UID 和已验证版本。
4. 使用关联 ID 串起平台、Agent 与评测运行。采集 Agent 调用时延与错误、队列等待、租约失效、DSH 恢复失败、对象提交失败、评测覆盖和 RSI 预算指标。日志以状态、耗时和版本标识为主，执行正文、令牌和原始用户材料按授权归档。

### 关键方案的验证

| 项目 | 实施中的验收 |
| --- | --- |
| DSH 恢复与 profile | 用固定版本和 mock 模型做两轮问答，中间重建容器并挂回相同 home。检查 SDK 能恢复上下文，租约能排除第二个写入者，工具清单只包含批准能力。断电式中断检查已提交历史与任务终态，并核对请求体没有额外会话日志上传。 |
| Spring Cloud 挂载 | 在 Agent 缺席时启动平台，随后注册和替换兼容实例。检查平台进程及其核心接口，并模拟 Agent 宕机和启动慢、注册中心失联及不兼容契约。 |
| 平台存储 | 在 MySQL 8.4 验证空库执行编号 SQL，以及已有数据时按发布说明升级。并行提交、丢失 ACK、租约失效及 Redis 清空后，检查任务唯一性、结果提交代次和 SSE 补读。用真实 S3 兼容服务验证上传、校验、下载授权和孤立暂存清理。 |
| 首期容量 | 用 100 个测试账号覆盖首期数据规模，按 20 个并发 Web 会话及 5 个在线执行槽验证延迟、排队、限流和任务完整性。 |
| 数据隔离 | 两个测试用户并发读写同名文件，核对运行容器只可见当前授权输入与工作目录。使用合成数据检查历史、SSE、下载和离线证据的访问控制。 |
| 角色、文件与写作 | 用普通用户与管理员验证导航和直接请求权限。上传合规文件、拒绝不支持的文件、提交论文草稿任务并下载产物。核对不同角色的私有文件归属，以及点赞、点踩和重新评价。 |
| Web Benchmark | 从网页完成用例审核、评测集发布、运行与逐例复核、设置基线、历史复跑和对照。核对取消后的部分结果、汇总分母及版本不匹配提示。 |
| 论文 Agent 和知识库 | 为论文 Agent 绑定第二份测试语料，核对授权与历史修订。用论文 Agent 跑两个评测集，再用它的两个版本跑同一评测集并对照。停用论文 Agent 后检查历史查询。 |
| RSI | 用一个受支持论文任务验证 ARSI 与 Evaluator 的对接，再验收多轮候选继承、隔离测试、独立上线与回退。 |

## Open Questions

- 首个可发布的 DSH、SDK 和 AgentBundle 组合要通过运行验证。当前技术结论来自上游源码和文档。
- 模型服务及版本可固定程度、任务资源限额、语料和会话保留期限、健康指标目标、样本数量与候选采用阈值待部署条件和首批基线校准。

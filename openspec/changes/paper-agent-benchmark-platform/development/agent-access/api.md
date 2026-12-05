# Benchmark Web API 与开发端口

本文是首期论文 Agent 的接口设计，供 Vue 3、Element Plus 页面、Spring Boot 和联调测试共同使用。接口实现时交付 OpenAPI 3.1 描述，并用实际接口校对本文的请求、响应和错误示例。

## 本地开发端口

| 组件 | 默认端口 | 联调入口 |
| --- | --- | --- |
| Vue 3 / Vite / Element Plus | `5173` | 浏览器访问 `http://localhost:5173`。Vite 将 `/api` 代理到 Spring Boot，SSE 经过同一代理。 |
| Spring Boot Benchmark | `8080` | Web API 服务。后端直连测试用 `http://localhost:8080/api/v1`。 |
| 论文 Agent 适配服务 | `8081` | 由 Spring Boot 经 Nacos 发现和调用。 |
| Nacos 服务端 | `8848` / `9848` | Compose 网络内使用 HTTP 主端口和客户端 gRPC 端口。客户端地址配置为 `nacos:8848`。 |
| Nacos 控制台 | `8080`（容器内） | 本机确需访问控制台时可绑定 `127.0.0.1:8849`，与平台的 `8080` 分开。 |
| MySQL / Redis / 对象存储 | `3306` / `6379` / `8333` | Compose 服务网络中的默认端口。 |

端口可通过本地配置覆盖。生产环境通过同源 HTTPS 提供网页及 `/api/v1`，服务注册、Agent 和存储端口供内部组件使用。[Nacos 端口说明](https://nacos.io/en/docs/latest/manual/admin/deployment/deployment-overview/)

## 通用约定

- Web 基路径为 `/api/v1`。登录后使用会话 Cookie。登录前与登录后分别获取 CSRF 令牌，后续写请求携带会话对应的令牌。Agent 功能对 `USER` 与 `ADMIN` 开放，所有 `/api/v1/admin/**` 需要 `ADMIN`。每个用户通过资源归属检查访问自己的会话、工作空间、文件、任务和产物。
- 普通请求使用 JSON，ID 为字符串，时间为 UTC 的 ISO 8601 字符串。列表返回 `items` 和可选的 `nextCursor`。
- 问答、执行、评测运行及复跑使用 `Idempotency-Key`。同一账号在同一操作用相同键和相同请求体重试时，返回已受理的资源 ID。请求体不同返回 `409`。
- 错误用 `application/problem+json`，包含 HTTP 状态、稳定的 `code` 和 `requestId`。对其他用户资源的访问返回 `404`。授权不足的管理操作返回 `403`。兼容变更用可选字段，破坏性变更通过新主版本发布。

## 登录与身份

| 方法与路径 | 请求 | 响应 |
| --- | --- | --- |
| `GET /api/v1/auth/csrf` | 建立登录或写请求的 CSRF 上下文 | 令牌及请求头名称 |
| `POST /api/v1/auth/login` | 表单字段 `username`、`password`，携带 CSRF 令牌 | `204`，设置会话 Cookie |
| `POST /api/v1/auth/logout` | 当前会话及 CSRF 令牌 | `204`，清除会话 |
| `GET /api/v1/me` | 当前会话 | 用户、角色及 `workspaceId`，`ADMIN` 展示 Benchmark 入口 |

## Agent 目录与论文检索

| 方法与路径 | 请求 | 响应 |
| --- | --- | --- |
| `GET /api/v1/agents` | 当前会话 | 可使用的 Agent 标识、能力、可用状态及契约版本 |
| `GET /api/v1/agents/{agentKey}/corpora` | Agent 标识 | 可选知识库、默认库及生效修订 |
| `GET /api/v1/papers` | `agentKey`、`corpusId`、搜索词、可选修订及分页游标 | 所选绑定库内可访问的论文和来源定位 |

## 论文问答与会话

| 方法与路径 | 请求 | 响应 |
| --- | --- | --- |
| `GET /api/v1/conversations` | 分页游标 | 本人的会话列表 |
| `POST /api/v1/conversations` | `agentKey`、可选 `corpusId`，省略时使用已配置的默认库 | `201`，会话 ID、Agent 版本、固定的知识库和修订 |
| `GET /api/v1/conversations/{id}/messages` | 分页游标 | 会话消息、来源引用及实际运行版本 |
| `POST /api/v1/conversations/{id}/messages` | `text`、可选 `sourceIds` | `202`，`jobId` 和状态 |

问答受理示例

```http
POST /api/v1/conversations/7e349a7a-5eea-4e86-a770-98807112d94b/messages
Content-Type: application/json
Idempotency-Key: 2b511975-7be0-4227-bcb5-7418b8a74457
X-CSRF-TOKEN: <token>

{"text":"请总结论文结论并给出出处。"}
```

```json
{"jobId":"324d50b2-c9ee-41a1-b071-39c0e46d8882","status":"QUEUED"}
```

完成的回答引用包含语料修订、文档路径和可用的页码、章节或图表定位。评价入口见[回答评价与反馈审核](#回答评价与反馈审核)。

## 工作空间与文件上传

| 方法与路径 | 请求 | 响应 |
| --- | --- | --- |
| `POST /api/v1/workspaces/{id}/files` | `multipart/form-data`，字段 `file` | `201`，已校验的 `fileId`、文件名、大小和媒体类型 |
| `GET /api/v1/workspaces/{id}/files` | 分页游标 | 本工作空间可用于任务的文件 |

上传格式和大小按平台配置校验。超限返回 `413 FILE_TOO_LARGE`，格式不支持返回 `415 UNSUPPORTED_FILE_TYPE`。任务输入使用文件 ID，引用他人文件与文件不存在均返回 `404`。

## 文件处理、论文写作与任务进度

| 方法与路径 | 请求 | 响应 |
| --- | --- | --- |
| `POST /api/v1/workspaces/{id}/tasks` | `agentKey`、可选 `corpusId`、`taskType`、`sourceIds`、`inputFileIds` 和任务参数 | `202`，`jobId` 和状态，受理时固定知识库修订 |
| `GET /api/v1/workspaces/{id}/tasks`、`GET /api/v1/workspaces/{id}/artifacts` | 分页游标 | 工作空间内的任务或产物列表 |
| `GET /api/v1/jobs/{id}` | 任务 ID | 状态和进度，完成后给出答案或产物 ID |
| `GET /api/v1/jobs/{id}/events` | 任务 ID，可带 `Last-Event-ID` | SSE，按持久化事件序号补读后继续推送 |
| `POST /api/v1/jobs/{id}/cancel` | 任务 ID | 当前状态，取消请求受理后通过任务接口查看终态 |
| `GET /api/v1/artifacts/{id}/download` | 产物 ID | 经归属校验的下载响应或短期下载授权 |

文件处理任务通过 `inputFileIds` 指定上传材料。论文写作的 `taskType` 为 `PAPER_DRAFT`，任务参数包含写作要求和目标章节，通过 `sourceIds` 或 `inputFileIds` 指定材料。成功的任务返回可下载的 Markdown 草稿所对应的产物 ID。具体任务类型由 Agent 能力描述提供。

问答与执行共用任务状态。SSE 终态通知送达后，客户端关闭订阅并查询任务资源。Agent 暂不可用时返回 `503 AGENT_UNAVAILABLE` 或在已受理任务中记录失败原因。执行槽已满时，已受理任务显示 `QUEUED`。等待队列达到上限时，新提交返回 `429 QUEUE_FULL`。

## Agent 挂载与知识库绑定

| 方法与路径 | 请求 | 响应 |
| --- | --- | --- |
| `GET /api/v1/admin/agents` | 状态、可选 `suiteVersionId` 及分页游标 | 论文 Agent 的登记、发布和可用状态，包含已停用状态 |
| `POST /api/v1/admin/agents/{agentKey}/releases` | 发布标识、制品摘要、契约版本 | `201`，经契约检查的发布记录及运行能力 |
| `PUT /api/v1/admin/agents/{agentKey}/availability` | `enabled`、操作理由 | 启用或停用状态及操作记录 |
| `GET /api/v1/admin/agents/{agentKey}/corpora` | Agent 标识 | 当前绑定及默认知识库 |
| `PUT /api/v1/admin/agents/{agentKey}/corpora` | 绑定的 `corpusIds`、可选 `defaultCorpusId` | 校验后的绑定和默认库 |

首期由部署配置登记论文 Agent，维护台管理它的发布、启停和知识库绑定。启用时校验注册实例和服务契约。`agentKey` 和版本化的 Agent HTTP 契约用于后续接入其他 Agent。会话和独立任务提交必须使用仍有效的知识库绑定。未配置默认库时，请求显式选择 `corpusId`。提交不属于所选库或冻结修订的来源时返回 `422 CORPUS_SOURCE_MISMATCH`。停用论文 Agent 后的新在线提交返回 `409 AGENT_DISABLED`，历史会话与报告仍可查询。

## 知识库和语料修订管理

| 方法与路径 | 请求 | 响应 |
| --- | --- | --- |
| `GET /api/v1/admin/corpora` | 可选来源过滤条件 | 语料修订和生效状态 |
| `POST /api/v1/admin/corpora` | 名称、`adapterType`、经配置许可的来源引用 | `201`，新的 `corpusId` |
| `POST /api/v1/admin/corpora/{id}/revisions` | `gitSha` | 导入任务及其状态 |
| `PUT /api/v1/admin/corpora/{id}/active-revision` | 已校验的 `revisionId` | 生效的语料修订 |

## Benchmark 用例编写与审核

| 方法与路径 | 请求 | 响应 |
| --- | --- | --- |
| `GET /api/v1/admin/benchmark-cases` | 分页及用例状态 | 用例和版本列表 |
| `POST /api/v1/admin/benchmark-cases` | `kind`、`corpusRevisionId`、`sourceIds`、`input`、`expectation`、`rubric` | `201`，新用例和草稿版本 ID |
| `GET /api/v1/admin/benchmark-cases/{id}` | 用例 ID | 版本列表、来源和审核状态 |
| `GET /api/v1/admin/benchmark-case-versions/{id}` | 用例版本 ID | 版本完整输入、预期、评分规则和审核记录 |
| `POST /api/v1/admin/benchmark-cases/{id}/versions` | 修改后的版本内容 | `201`，新草稿版本 |
| `PUT /api/v1/admin/benchmark-case-versions/{id}` | 完整草稿内容 | 保存后的草稿 |
| `POST /api/v1/admin/benchmark-case-versions/{id}/submit` | 草稿版本 ID | `IN_REVIEW` |
| `PUT /api/v1/admin/benchmark-case-versions/{id}/review` | `decision`、`reason` | `APPROVED` 或 `CHANGES_REQUESTED` |

`kind` 为 `QA` 或 `TASK`。问答预期记录参考要点和引用规则，执行预期记录产物类型、必填字段和通过条件。退回需记录理由。已审核版本用于固定引用，编辑已审核版本时返回 `409 CASE_VERSION_LOCKED`，通过创建版本继续修改。

## Benchmark 评测集与发布

| 方法与路径 | 请求 | 响应 |
| --- | --- | --- |
| `GET /api/v1/admin/benchmark-suites` | 名称、用途及分页游标 | 评测集及已发布版本 |
| `POST /api/v1/admin/benchmark-suites` | 名称和描述 | `201`，评测集 ID |
| `POST /api/v1/admin/benchmark-suites/{id}/versions` | 用途、`corpusRevisionId`、同一修订内有序的已审核用例版本 ID | `201`，冻结的评测集版本和成员 |
| `GET /api/v1/admin/benchmark-suite-versions/{id}` | 评测集版本 ID | 用途、成员及所引用的版本 |

用途为普通回归、RSI 训练、RSI 验证或 RSI 独立测试。发布时拒绝空集合、重复成员或未经审核的版本。新增成员时发布新版本。

## Benchmark 双入口

| 管理入口 | 接口 | 行为 |
| --- | --- | --- |
| 按 Agent 查看不同评测集 | `GET /api/v1/admin/benchmark-suites` 传 `agentKey`，`GET /api/v1/admin/benchmark-runs` 传 `agentKey`，可加 `suiteVersionId` | 返回兼容评测集与运行。各评测集分别展示基线和指标。 |
| 按评测集查看运行与发布版本 | `GET /api/v1/admin/agents` 传 `suiteVersionId`，`GET /api/v1/admin/benchmark-runs` 传 `suiteVersionId` | 返回兼容的论文 Agent 和该评测集版本的运行，可选择论文 Agent 的两个运行进行对照。接口按 `agentKey` 区分 Agent，为将来扩展保留维度。 |

两个入口共享运行详情、基线与对照接口。兼容筛选和提交校验使用相同的语料、版本与能力规则。

## 评测运行

| 方法与路径 | 请求 | 响应 |
| --- | --- | --- |
| `GET /api/v1/admin/agents/{agentKey}/releases` | Agent 标识 | 已登记版本及可运行状态 |
| `GET /api/v1/admin/benchmark-runs` | `agentKey`、`suiteVersionId`、状态及分页游标 | 运行列表、进度计数和时间 |
| `POST /api/v1/admin/benchmark-runs` | `agentReleaseId`、`suiteVersionId`、`corpusRevisionId`、执行配置 | `202`，运行 ID 和状态 |
| `GET /api/v1/admin/benchmark-runs/{id}` | 运行 ID | 冻结配置、运行状态和各类结果计数 |
| `POST /api/v1/admin/benchmark-runs/{id}/cancel` | 运行 ID | 当前取消状态，已提交结果仍可查询 |
| `POST /api/v1/admin/benchmark-runs/{id}/rerun` | 原运行 ID | `202`，新运行 ID，关联原运行清单 |

运行状态为 `QUEUED`、`RUNNING`、`REVIEW_REQUIRED`、`COMPLETED`、`FAILED`、`CANCELLING` 或 `CANCELLED`。前端可轮询运行详情更新进度。提交校验 Agent 发布版本、语料授权和评测集能力，组合不兼容时返回 `422 AGENT_SUITE_INCOMPATIBLE`。复跑所需的固定依赖缺失时返回 `409 REPLAY_DEPENDENCY_UNAVAILABLE`，响应指出缺失的依赖。

## 评测报告、基线与回归对照

| 方法与路径 | 请求 | 响应 |
| --- | --- | --- |
| `GET /api/v1/admin/benchmark-runs/{id}/report` | 运行 ID | 通过率、覆盖率、耗时、分母、异常计数及统计状态 |
| `GET /api/v1/admin/benchmark-runs/{id}/results` | 判定、用例类型及分页游标 | 逐例判定、耗时、理由及可访问的证据引用 |
| `GET /api/v1/admin/benchmark-runs/{id}/results/{resultId}/evidence/{evidenceId}` | 结果与证据 ID | 经权限校验的回答、评分证据或产物 |
| `PUT /api/v1/admin/benchmark-runs/{id}/results/{resultId}/review` | 待复核结果的 `verdict` 与 `reason` | 已保存的人工判定及审计信息 |
| `GET /api/v1/admin/benchmark-baselines` | 可选 Agent 标识与评测集版本 | 当前基线运行及指定时间 |
| `PUT /api/v1/admin/benchmark-baselines/{agentKey}/suites/{suiteVersionId}` | 已完成的 `runId`，匹配路径中的 Agent 与评测集 | 当前基线和审计记录 |
| `GET /api/v1/admin/benchmark-comparisons` | `baselineRunId`、`candidateRunId`、可选差异类型及分页游标 | 可比性、条件差异、汇总和逐例改善、退化、持平或不可比结果 |

逐例判定为 `PASSED`、`FAILED`、`INFRA_ERROR`、`PENDING_REVIEW` 或 `NOT_RUN`。报告按可判定用例计算通过率，按总用例计算覆盖率。复核只接受待复核的记录，完成后的判定作为历史证据。首期对照论文 Agent 的两个发布版本，固定同一评测集版本及其语料、评分和执行条件。条件或有效覆盖有差异时返回差异详情，汇总通过率变化仅对可比运行提供。

## Benchmark 图表数据

| 图表 | 数据接口 | 字段 |
| --- | --- | --- |
| 历史趋势 | `GET /api/v1/admin/benchmark-metrics/trend`，传 `agentKey`、`suiteVersionId`、时间范围与可选分页游标 | 每个已完成运行的 `runId`、`completedAt`、`agentReleaseId`、`passRate`、`coverageRate`、可判定数、总数与评测条件分组标识。按完成时间排序。 |
| 运行结果分布 | 运行报告接口 | `outcomeCounts` 按全部逐例判定统计，使用与汇总一致的分母。 |
| 回归差异 | 版本对照接口 | `diffCounts` 包含改善、退化、持平、不可比总数，按整个对照计算。逐例分页和差异筛选不会改变总数。 |

比例使用 `0` 到 `1`。分母为零时比例返回 `null`。趋势中评测条件分组不同的运行由前端分开呈现。三个接口沿用 Benchmark 管理权限。

## 回答评价与反馈审核

| 方法与路径 | 请求 | 响应 |
| --- | --- | --- |
| `PUT /api/v1/messages/{id}/feedback` | `rating: up` 或 `rating: down`，可附 `reason` | 本人当前评价，重复提交更新原记录 |
| `GET /api/v1/admin/feedback` | 分页及审核状态 | 可审核反馈及授权范围内的证据 |
| `POST /api/v1/admin/feedback/{id}/benchmark-case` | 脱敏后的输入、来源与验收条件 | 待审核用例及版本 ID |

## RSI 实验与 Agent 版本采用

| 方法与路径 | 请求 | 响应 |
| --- | --- | --- |
| `POST /api/v1/admin/rsi-experiments` | 基线、训练集、验证集、独立测试集、预算 | 实验 ID 和状态 |
| `GET /api/v1/admin/rsi-experiments` | 分页及实验状态 | 实验记录、当前轮次和状态 |
| `GET /api/v1/admin/rsi-experiments/{id}` | 实验 ID | 迭代记录、候选差异及独立测试结果 |
| `PUT /api/v1/admin/agents/{agentKey}/active-release` | 通过发布检查的 `releaseId` 及理由 | 新会话生效的 Agent 版本及操作记录，用于采用或回退 |

Agent 内部调用及运行时行为见[服务设计](../../design.md#网页和服务接口)。整体验收后，将本章归并至 `openspec/development/agent-access/api.md`，并按验收通过的实现更新端口与接口契约。

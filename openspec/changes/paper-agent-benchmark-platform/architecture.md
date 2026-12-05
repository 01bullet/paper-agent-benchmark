# 平台架构与仓库目录

## 部署和依赖边界

```mermaid
flowchart LR
    Web["Vue 3 + Element Plus + ECharts"] --> Platform["Spring Boot Benchmark 平台"]
    Platform --> MySQL[("MySQL 8.4")]
    Platform --> Storage[("Redis 与 S3 存储")]
    Platform -. 发现实例 .-> Nacos["Nacos"]
    Paper["论文 Agent 微服务"] -. 注册 .-> Nacos
    Platform -->|Agent 服务契约| Paper
    Paper --> DSH["隔离的 DSH 执行环境"]
    Platform -->|离线评测任务| Benchmark["Benchmark 执行器"]
    Platform -->|改进实验| RSI["RSI 执行器"]
    RSI -->|提交候选评测| Benchmark
    Sources["已配置知识库"] -->|版本化导入| Platform
```

- **Web 与 Benchmark 平台**负责登录、权限、工作空间、Agent 目录、知识库导入与引用、评测控制和报告。平台通过 MySQL 保存各实体的归属与版本，通过 Redis 推送短期事件，通过对象存储保存文件和运行证据。
- **论文 Agent 是独立的 Spring Boot 微服务。** 平台通过 Nacos 找到已授权的实例，核对 Agent 标识、接口版本、能力和实际发布版本。论文 Agent 的 Maven 工程负责 HTTP 接入和运行编排。DSH 执行器在 `runtime/dsh/`，论文 Agent 的指令和 Skills 由该服务的 `AGENTS.md` 和 `.dsh/` 维护，随发布包一起交付。版本化 HTTP 契约、`agentKey` 和服务发现参数为未来接入其他 Agent 提供扩展位置。
- **离线工作进程**通过内部任务契约获取冻结的运行清单。Benchmark 执行器按发布版本准备隔离的被测实例，运行用例并提交结果。RSI 执行器提交候选评测，读取获准使用的结果。二者共享评测契约和平台记录。

## Agent 挂载、知识库与停用

1. **挂载。** 论文 Agent 向当前环境的 Nacos namespace 和 group 注册。部署配置预置稳定的 `agentKey` 与允许的 `serviceId`，管理员维护发布版本、知识库绑定和启用状态。实例通过健康与契约检查后，平台按启用状态和用户权限展示。目录与历史由平台持久化。
2. **绑定语料。** 知识库自身有稳定的 `corpusId` 和独立修订。论文 Agent 可绑定多个兼容知识库，管理员可指定默认库。首期一次会话或独立任务选择一个绑定知识库，开立时固定其修订。上下文、访问权限与引用始终带库和修订标识。不同格式通过语料导入适配器统一为可版本化内容与引用。TransferAttack Wiki 使用首个 OKF/Git 适配器。
3. **停用。** 平台关闭该 Agent 的在线入口，拒绝新在线提交，取消未领取的任务。已执行中的任务按既有时限收尾，随后可以注销该服务。会话、文件、评测结果与版本引用保留。历史复跑按原冻结清单检查离线发布包及语料可用性。

首期只交付论文 Agent 和 TransferAttack Wiki。论文 Agent 通过部署配置预置登记，用同一 Agent 的发布版本验证挂载、独立升级和停用，用第二份测试语料验证知识库选择与修订固定。后续 Agent 使用同一契约，并各自拥有独立服务目录。[详细设计](design.md) · [Agent 管理与 API](development/agent-access/api.md#agent-挂载与知识库绑定)

## Benchmark 的两个管理入口

| 入口 | 固定上下文 | 可以做什么 |
| --- | --- | --- |
| 按 Agent 管理 | `agentKey`，可按发布版本筛选 | 查看该 Agent 获准使用的多个评测集、各集合下的运行和基线，可对某集合发起回归。报告按评测集分别归档。 |
| 按评测集管理 | `suiteVersionId`，固定语料修订、用例与评分规则 | 首期查看论文 Agent 的多个发布版本，运行并查看逐例差异。查询保留 `agentKey`，供后续加入更多 Agent 时使用。 |

两个入口读取同一套评测记录。运行固定 `agentKey`、Agent 发布版本、评测集版本及语料修订。基线按 `(agentKey, suiteVersionId)` 保存。首期对照选择论文 Agent 的两个运行，固定同一评测集版本、语料、评分、覆盖及预算，并展示实际发布、模型与其他执行条件。测试条件有差异时标记可比性。按 Agent 查看多个评测集时分别呈现各自的通过率和覆盖率。[详细设计](design.md#web-benchmark-维护台) · [Benchmark 双入口接口](development/agent-access/api.md#benchmark-双入口)

## 仓库目录

平台和论文 Agent 各自是一个 Maven 多模块工程。目录树中的 Java 路径从各模块根目录展开，Spring Boot 启动类和资源与对应的应用一起打包。

```text
paper-agent-benchmark/
├── apps/
│   └── web/                                    Vue 3 + Element Plus + ECharts
│       ├── package.json
│       ├── vite.config.ts
│       ├── src/
│       │   ├── main.ts
│       │   ├── App.vue
│       │   ├── router/                         路由和角色守卫
│       │   ├── layouts/                        工作空间和维护台外壳
│       │   ├── stores/                         会话、用户与任务状态
│       │   ├── api/                            按业务封装请求和 SSE
│       │   ├── views/
│       │   │   ├── auth/
│       │   │   ├── agent/
│       │   │   ├── workspace/
│       │   │   └── benchmark/
│       │   ├── components/                     论文引用、任务状态、评测差异
│       │   │   └── charts/                     Benchmark 的 ECharts 图表
│       │   └── styles/                         Element Plus 主题变量与布局样式
│       └── tests/
├── services/
│   ├── benchmark-platform/
│   │   ├── pom.xml                             平台聚合与依赖管理
│   │   ├── mvnw
│   │   ├── .mvn/wrapper/
│   │   ├── platform-app/
│   │   │   ├── pom.xml                         Spring Boot 启动模块
│   │   │   ├── src/main/java/org/paperagent/platform/bootstrap/
│   │   │   │   ├── BenchmarkPlatformApplication.java
│   │   │   │   └── config/
│   │   │   ├── src/main/resources/application.yml
│   │   │   └── src/test/java/org/paperagent/platform/
│   │   ├── platform-web/
│   │   │   ├── pom.xml
│   │   │   └── src/main/java/org/paperagent/platform/web/
│   │   │       ├── auth/
│   │   │       ├── agent/
│   │   │       ├── workspace/
│   │   │       ├── corpus/
│   │   │       ├── benchmark/                  Controller、请求与响应 DTO
│   │   │       ├── improvement/
│   │   │       └── error/
│   │   ├── platform-core/
│   │   │   ├── pom.xml
│   │   │   ├── src/main/java/org/paperagent/platform/core/
│   │   │   │   ├── identity/
│   │   │   │   ├── registry/
│   │   │   │   ├── workspace/
│   │   │   │   ├── corpus/
│   │   │   │   ├── benchmark/                  应用服务、领域模型、依赖端口
│   │   │   │   └── improvement/
│   │   │   └── src/test/java/org/paperagent/platform/core/
│   │   ├── platform-infrastructure/
│   │   │   ├── pom.xml
│   │   │   ├── src/main/java/org/paperagent/platform/infrastructure/
│   │   │   │   ├── persistence/                Spring JDBC 仓储与事务
│   │   │   │   ├── discovery/                  Nacos 和 Agent HTTP 客户端
│   │   │   │   ├── corpus/                     OKF/Git 导入适配器
│   │   │   │   ├── storage/                    对象存储
│   │   │   │   └── events/                     Redis 与事件通知
│   │   │   └── src/test/java/org/paperagent/platform/infrastructure/
│   │   └── benchmark-worker/
│   │       ├── pom.xml                         独立启动的离线评测执行器
│   │       ├── src/main/java/org/paperagent/benchmark/worker/
│   │       │   ├── BenchmarkWorkerApplication.java
│   │       │   ├── client/
│   │       │   ├── execution/
│   │       │   └── scoring/
│   │       └── src/main/resources/application.yml
│   └── agents/
│       └── paper-agent/
│           ├── AGENTS.md                      论文 Agent 的通用指令
│           ├── .dsh/
│           │   ├── cordis.patch.yml           论文 Agent 的 DSH 配置补丁
│           │   └── skills/
│           │       ├── paper-reading/SKILL.md
│           │       ├── citation-check/SKILL.md
│           │       ├── literature-comparison/SKILL.md
│           │       └── paper-drafting/SKILL.md
│           ├── pom.xml                         论文 Agent 聚合与依赖管理
│           ├── mvnw
│           ├── .mvn/wrapper/
│           ├── paper-agent-app/
│           │   ├── pom.xml                     Spring Cloud 启动模块
│           │   ├── src/main/java/org/paperagent/agent/paper/
│           │   │   ├── bootstrap/
│           │   │   │   ├── PaperAgentApplication.java
│           │   │   │   └── config/
│           │   │   └── web/                    能力、执行、状态和取消接口
│           │   ├── src/main/resources/application.yml
│           │   └── src/test/java/org/paperagent/agent/paper/
│           ├── paper-agent-core/
│           │   ├── pom.xml
│           │   └── src/main/java/org/paperagent/agent/paper/core/
│           │       ├── capability/
│           │       ├── execution/
│           │       ├── session/
│           │       └── port/
│           ├── paper-agent-infrastructure/
│           │   ├── pom.xml
│           │   └── src/main/java/org/paperagent/agent/paper/infrastructure/
│           │       ├── runner/                 隔离运行器客户端
│           │       ├── platform/               任务授权、回调和文件访问
│           │       └── bundle/                 DSH 发布资源加载
│           ├── runtime/dsh/                    Python SDK 执行器与运行镜像
│           └── bundle/                         AgentBundle 清单与发布资源映射
├── workers/
│   └── rsi/                                    ARSI 对接、迭代与候选包管理
├── contracts/
│   ├── web-api/                                前端使用的 OpenAPI
│   └── agent-api/                              版本化 Agent HTTP 接口、示例和契约测试
├── db/
│   └── schema/                                 平台 MySQL 编号 SQL
├── deploy/
│   └── compose/                                平台、Nacos 和论文 Agent 的本地部署
├── openspec/
└── .specify/
```

- **平台 Maven 依赖。** `platform-app` 组装 `platform-web` 与 `platform-infrastructure`，后二者依赖 `platform-core`。Web 模块处理 HTTP 和权限入口，业务模块负责用例及其规则，基础设施模块实现 JDBC、Nacos、Redis、对象存储等端口。各业务包按功能聚合，内部再按需拆分应用服务、领域模型和端口。
- **论文 Agent Maven 依赖。** `paper-agent-app` 组装 `paper-agent-core` 和 `paper-agent-infrastructure`，基础设施模块依赖核心接口。核心定义会话、运行及授权端口，基础设施实现执行器与平台回调。平台与 Agent 通过 `contracts/agent-api/` 对齐 HTTP，独立构建、启动和发布。
- **Spring Boot 组装。** 应用启动模块显式导入对应的 Web、业务和基础设施配置，由各模块配置声明控制器和 Bean 的注册范围。平台 API、论文 Agent 和评测执行器使用各自的启动类、配置文件及可执行包。
- **离线执行。** `benchmark-worker` 随平台 Maven 工程构建为独立启动的应用，通过内部接口领取评测清单和回写结果。ARSI 适配部署在独立进程中。平台、论文 Agent、评测执行器各有自己的应用配置。
- Compose 允许先启动平台及其存储，再启动 Agent 适配器和运行环境。平台 MySQL 脚本集中在 `db/schema/`。DSH 会话卷、知识库快照、任务文件、评测证据与实验产物由部署环境管理。
- 契约测试以论文 Agent 验证能力协商、提交幂等、进度、取消、引用和产物。未来 Agent 可在 `services/agents/<agent-key>/` 自建 Maven 工程，并复用同一份 HTTP 契约。

实施后的独立构建入口如下。

```bash
(cd services/benchmark-platform && ./mvnw -pl platform-app -am verify)
(cd services/benchmark-platform && ./mvnw -pl benchmark-worker -am verify)
(cd services/agents/paper-agent && ./mvnw -pl paper-agent-app -am verify)
```

## 论文 Agent 的 DSH 配置与指令

- **`AGENTS.md`** 告诉论文 Agent 怎样查证引用、处理证据不足，以及如何组织阅读卡、对照表和草稿。DSH 的默认指令文件名用复数 `AGENTS.md`。仓库根目录同名文件用于团队开发，论文 Agent 发布包携带的是服务目录中的这一份。[DSH 指令加载](https://github.com/deepseek-ai/deepseek-harness/blob/841f76d3c51966375ebed9b25512ebce4ac02079/packages/context/agent-instructions/README.md)
- **`.dsh/skills/<name>/SKILL.md`** 存放论文专用流程，每项 Skill 包含名称、用途和执行说明。DSH 默认以最近的 `.git` 为项目根发现 `.dsh/skills/`，论文微服务只是 monorepo 的子目录。容器启动用 SDK 显式传入已发布的 `.dsh/cordis.patch.yml`，文件系统 Skill provider 设为 `includeDefaultRoots: false`，只从 `customSkillDirs` 指向的已发布论文 Skill 根加载。[DSH Skill 发现规则](https://github.com/deepseek-ai/deepseek-harness/blob/841f76d3c51966375ebed9b25512ebce4ac02079/packages/skill/skill-filesystem/README.md) · [SDK 加载配置补丁](https://github.com/deepseek-ai/deepseek-harness/blob/841f76d3c51966375ebed9b25512ebce4ac02079/python/sdk/README.md#customize-plugins)
- **发布资源与运行数据。** 运行器把发布包中的服务级 `AGENTS.md` 以只读方式提供给会话专属的 `$DSH_HOME/AGENTS.md`。指令加载器使用独立的 `DSH_AGENTS_HOME`，并将 `instructionFileCandidates` 和 `localInstructionFileCandidates` 设为空列表，避免任务工作目录提供额外指令。线上执行与离线评测从各自选定的发布快照读取同一布局的指令、Skill 和配置。每个会话使用部署环境分配的 `DSH_HOME` 保存运行状态。
- **RSI 候选。** `bundle/` 的发布映射把论文 Skill 纳入 AgentBundle，RSI 按 Target 修改离线候选快照中获准的 Skill。发布时核对实际载入的指令和 Skill 与评测快照一致。

# 本机论文知识库

TransferAttack Wiki 是首个论文语料源。本机检出保存在 `wiki/transferattack-wiki/`，上游仓库里的 `wiki/` 是 OKF 0.2 语料根，所以项目内的索引入口是 `wiki/transferattack-wiki/wiki/index.md`。读取论文先从索引或 `digest.md` 定位，再核对对应章节、PDF 和图表。[语料版本清单](sources.json) · [上游文件结构](https://github.com/vjp2964ztn-cyber/transferattack-wiki/blob/706a2d470bbd97b020012b603d1b82994de0d2ca/ARCHITECTURE.md)

## 准备检出

从项目根目录运行下列命令。脚本按清单检出固定 Git 提交，并检查语料索引与目录清单。

```bash
node wiki/bootstrap.mjs
```

本机已有 TransferAttack Wiki 仓库时，可把它的路径作为参数。脚本从中读取固定提交并创建独立的项目内检出。

```bash
node wiki/bootstrap.mjs ../transferattack-wiki
```

检出目录由 Git 忽略，项目仓库记录语料来源与固定版本。更新开发基线时先审查上游修订，再更新清单，从原始仓库获取新提交并切换干净检出，最后重跑准备命令。

## 与 ARSI WikiSkill 的关系

论文 Agent 和 Benchmark 使用固定修订的论文、章节和引用证据。RSI 实验在评测集版本中记录同一语料标识及修订，复跑时按该版本取证。WikiSkill 的 Memory 保存在各自的实验工作目录，从已获准的训练证据提炼经验。候选的改动范围由 Target 指定在 AgentBundle 的 `SKILL.md`，论文知识库以只读输入提供。[ARSI 接入说明](../workers/rsi/README.md)

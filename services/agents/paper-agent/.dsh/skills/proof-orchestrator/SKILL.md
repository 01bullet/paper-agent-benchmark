---
name: proof-orchestrator
description: "维护可跨会话继续的证明项目，组合推导、独立复核和形式化验证。"
---

1. 在工作区定位本轮证明目录，保存原命题、符号表、Wiki 版本、已有证明版本和未关闭问题。
2. 使用 `proof-writer` 逐步写草稿，用 `proof-checker` 逐条验证。若任务要求 Lean，则由 `lean-formalize` 记录实际检查。
3. 每轮保存草稿差异、审计结论和待证项。外部或人工复核所需的输入范围及真实回执随产物记录。

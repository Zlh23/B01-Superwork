---
name: superwork
description: 在含 .Superwork/project.json 的仓库中接手、查询、规划、实现或验收项目工作，或在用户明确要求使用 Superwork 时使用。适用于“继续上次任务”“查设计依据”“看当前计划”等请求。普通仓库不自动建档。
---

# Superwork 项目协作

从目标项目 MCP 读写记录，勿直接改 .Superwork 文件。配套 Skill 在 Agent/src/AgentSkills/SkillCatalog/ 和 Agent/src/AgentSkills/WorkflowRouter/（superwork-flow-*）。复用本次已读的有效内容，变更后按需刷新。

## 接手

- 每次接手用 read_entity 传 projectKey 和 target={kind:"project",id:"project"} 检查 workflowIndex。已知相关指南时同时传 workflowIds，否则按目录选读。missingWorkflowIds 表示缺项。主要流程缺失、不完整或过时，主动按 superwork-action-document-patch 核实原文、局部补齐，禁止用摘要覆盖集合。
- 简单只读查询只读本入口。只问已知任务状态时，检查目录后仅调 query_tasks(projectKey,taskId)，省略 include，直接答复。项目不明用 list_projects。query_tasks 按 taskId 直读，按 query 搜索，按 milestoneId 或无选择器列任务。详情用 include 按需展开 documents、tests、evidence。计划用 read_roadmap，单份文档用 read_entity，搜索用 search_project。仅结构或诊断需要 read_project_map。
- 查历史、依赖、设计依据或证据时按 superwork-action-project-context 追溯，测试详情见 superwork-action-test-evidence。其他工作按 superwork-flow-router 选择流程。缺工具或契约不符时仅核对一次 http://127.0.0.1:9664/api/mcp 的 tools/list。

## 修改与交付

- 改代码、配置或 Skill 前确认当前 Plan 里程碑任务、范围与验收条件，优先复用未完成任务。仅项目记录可直接更新。Domain 正式名用英文。
- 每次修改源码、配置、Skill 或项目记录后，按 superwork-action-test-evidence 跑全项目 run_project_tests(selection="unfinished")，处理异常并报告 Run ID。只有 complete_project_task 当次非空测试全通过才能完成任务。
- B01 MCP 或 Skill 变更按 superwork-action-refresh-mcp-skills 刷新。里程碑存档按 superwork-action-github-delivery 核对分支，默认 main。仅用户要求发布时调用 publish_project_release。

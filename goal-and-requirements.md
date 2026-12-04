---
id: session-diff-git
type: goal-and-requirements
status: draft
title: Session Diff Git — 每轮对话的变更审查器
---

# session-diff-git

看「这一轮对话」agent 到底改了什么，而不是 git 工作区相对 HEAD 的累计 diff。

## Overview

一个本地 CLI + 网页：每轮编码前 `sdiff begin` 记一个 tree 指针，收尾 `sdiff finish` 再记一个，浏览器里并排看这一轮的前后差异。快照存进一个共享的裸 git 对象库——不复制文件，不碰项目自己的 HEAD / index / 分支 / stash。

替代 `~/.codex/skills/codex-session-diff-viewer`（8000 行自写前端 + 每轮拷贝整个目录）。

## Problem

agent 干完活，工作区里堆着十几轮改动，`git diff` 只能看到「相对 HEAD 的全部」，分不清哪一行是哪一轮写的。而按轮次拷一份目录当基线，成本是 O(工作区大小)：65MB 的项目跑 20 轮就 1.3GB，每轮还要 0.75s。

真正需要的只是「这一轮开始时的状态」和「这一轮结束时的状态」两个指针——git 的对象库本来就只存变化的内容，一轮通常只多几百 KB。

## Audience

本机使用 Codex / Claude Code / 任意能跑 shell 命令的编码 agent 的人。

## Capabilities

- `sdiff begin` / `sdiff finish`：一轮两个快照，只写 git 对象和隐藏 ref，不复制文件；同一轮重复 finish 不会产生错误。
- 浏览器里看这一轮：并排/统一视图、文件树、行号、语法高亮、词级变更、图片前后对比、二进制提示。
- 轮次历史：下拉切换任意一轮，永远看当时的 before vs after，不跟工作区最新文件跑。
- 收尾自动起本地服务（单实例，仅 127.0.0.1），页面已打开时自动切到新轮次；没有页面时才开浏览器。
- 多项目共享一个对象库（跨项目去重），每个项目独立轮次与历史。
- 非 git 目录也能用：影子库只需要一个工作区路径。
- `sdiff clean` 清理旧轮次，`sdiff doctor` 自检。

## Non-Goals

- 不做 git 客户端，不替代 `git diff` / `git log`。
- 不做代码托管、行内评论、PR。
- 不跨机器同步，不做团队协作。
- 不对 agent 的编辑过程做拦截（那是编辑事件流的路子，会漏掉命令行的改动）。

## Tech Notes

- Node.js ≥ 22，运行时零依赖；git ≥ 2.30。
- 存储：一个裸对象库 `~/.session-diff-git/objects.git` + 每项目一个持久 index + `refs/turns/<project>/<n>`。
- 服务在 `/api/health` 里报告自己的代码根；`sdiff finish/open` 发现端口上的服务来自另一个（已移动或删除的）目录，就先停掉它再从当前代码启动——否则它会从消失的 `public/` 读静态资源，页面只剩 `not found`。静态目录缺失时返回明确报错，而不是裸 404。
- 前端 vanilla JS + 逐行语法高亮，无构建步骤、无 CDN。

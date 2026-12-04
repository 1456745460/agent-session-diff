---
name: session-diff
description: 用 sdiff 记录「这一轮对话」改了哪些文件，并在本地网页里并排查看本回合 diff。任何会修改/新建/删除代码文件的编码任务收尾时使用；不用于只读问题、解释、检查。
---

# Session Diff

一轮对话 = 一个 sdiff 轮次。只展示**本回合**编码前 vs 改完后的差异，不是 git 工作区 diff，也不是整条聊天累计 diff。

## 强制流程

1. **改文件之前**（哪怕只改一个文件）：

   ```bash
   sdiff begin -l "<本回合任务一句话>"
   ```

2. 正常编码、验证。**不要**中途 track 文件、不要手动指定路径、不要用 `git diff` 代替。

3. **收尾**：

   ```bash
   sdiff finish
   ```

   它输出会话 id 和链接，例如：

   ```
   ✓ 本轮 3 个文件  +42 −7
     会话 20261203-180444-7c65de
     查看 http://127.0.0.1:4399/?turn=20261203-180444-7c65de
   ```

4. 最终回复给出该链接（见下方模板）。

## 规则

- 每轮重新 `begin`，禁止复用上一轮的轮次。
- 页面已打开时 `finish` 只刷新当前页，不会新开标签。
- 上一轮忘了 `finish`：下一次 `begin` 会自动收尾它，并在输出里提示。
- 本轮没 `begin` 就改了文件：如实说明「这一轮没有基线」，不要伪造。
- 链接打不开：`sdiff open` 会重新拉起本地服务。
- 需要看历史轮次：`sdiff list`，或页面顶部的轮次下拉；`sdiff open --turn <id>`。
- 数据占空间：`sdiff clean --keep 20`。

## 命令速查

```bash
sdiff begin -l "说明"     # 改文件前
sdiff finish              # 收尾，打印链接
sdiff open [--turn id]    # 打开/切换页面
sdiff list                # 历史轮次
sdiff status              # 当前有没有进行中的轮次
sdiff doctor              # 环境自检
```

环境变量：`SDIFF_HOME`（数据目录）、`SDIFF_PORT`（默认 4399）、`SDIFF_NO_OPEN=1`（不自动开浏览器）。

## 输出模板

```markdown
本回合代码变更：
- 会话：`<id>`
- 查看：[打开本回合变更](<url>)

说明：这是本回合编码前 vs 改完后的差异，不是 git diff，也不是整条聊天累计 diff。
```

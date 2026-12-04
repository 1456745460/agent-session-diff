## 每轮变更复查（强制）

本回合只要会改文件，先读并执行 skill `session-diff-git`：`~/.pi/agent/skills/session-diff-git/SKILL.md`。

入口（不要用 `/usr/bin/sdiff`）：
`node ~/.codex/skills/session-diff-git/bin/sdiff.js`

1. 改文件前：`sdiff begin -l "<本回合任务一句话>" --session "<当前对话会话id>"`（每轮重新 begin）。本回合还要改别的项目目录时，进入那个目录、改文件前再执行一次同样的 begin，会自动并入本轮
2. 正常编码；不要用 `git diff` 冒充本回合 diff
3. 收尾：`sdiff finish --session "<当前对话会话id>"`，回复给出它打印的链接，并说明这是本回合编码前 vs 改完后的差异

ThinkRail / pi 用 `$PI_SESSION_ID`；也可设 `SDIFF_SESSION`。同一对话 begin 与 finish 必须同一 id。没 begin 就改了文件：如实说没有基线。细节以 SKILL.md 为准。

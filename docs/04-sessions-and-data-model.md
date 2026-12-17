# 04 · 会话与数据模型

本文描述会话生命周期、事件日志模型、核心数据实体与本地存储策略。具体数据库与序列化技术**待定**（见 [09](09-open-decisions.md) D5），本文只规定逻辑模型与不变式。

## 1. 会话模型

会话（Session）是一次持续的人机协作线程：绑定到一个工作区（或其隔离 worktree）、一个 Agent 配置，并归属某个 Host。

### 1.1 状态机

```mermaid
stateDiagram-v2
    [*] --> created
    created --> starting: 启动 Agent / 恢复历史
    starting --> idle: 就绪
    starting --> failed: 启动失败
    idle --> running: 用户提交提示 / 工作流步骤
    running --> idle: 回合完成
    running --> awaiting_permission: Agent 请求授权
    awaiting_permission --> running: 已批准或拒绝
    running --> awaiting_input: Agent 需要用户补充信息
    awaiting_input --> running: 用户回复
    running --> paused: 用户暂停 / 宿主挂起
    awaiting_permission --> paused: 暂停
    paused --> idle: 恢复
    idle --> ended: 用户结束
    running --> ended: 用户终止
    failed --> ended: 清理
    ended --> archived: 归档
    archived --> idle: 恢复继续（若 Agent 支持）
```

**不变式**

- 一个会话同一时刻至多有一个进行中的回合（turn）。
- 只有处于 `running` / `awaiting_*` 状态的会话接收 Agent 事件；所有状态迁移本身也以事件记录。
- 结束（`ended`）的会话不可再产生 Agent 事件；归档后只读，但可导出或复制为新会话。

### 1.2 会话与工作的隔离

- 默认每个会话使用**独立 worktree** 或至少独立基线快照（实现取决于 Git 能力，见 [07](07-workspace-tools.md)），避免多个并行 Agent 互相踩文件。
- 变更集（Change Set）记录会话相对基线的全部文件变化；提交、丢弃或合并是显式的用户/工作流动作。
- "共享同一工作目录"作为高级选项保留，但必须提示并发修改风险。

## 2. 事件日志

### 2.1 为什么采用事件日志

- **单一事实来源**：UI 消息列表、工具时间线、diff 视图、审计记录都是事件的投影；恢复与回放天然可行。
- **断线续传**：客户端重连时只需携带最后收到的 `seq`，Host 补发增量。
- **适配器差异隔离**：各 Agent 事件先归一化写入日志，UI 不直接依赖某个 Agent 的原始流。
- **可审计**：权限决策、命令执行、文件变更均可追溯到时间、发起者与原始上下文。

### 2.2 事件信封

```
SessionEvent {
  id:        事件全局唯一 ID
  sessionId: 所属会话
  seq:       会话内单调递增序号（无空洞）
  ts:        服务器时间戳（UTC）
  actor:     { kind: user | agent | host | workflow | plugin | terminal, id }
  type:      事件类型（带命名空间，如 turn.completed）
  schema:    事件 schema 版本
  payload:   类型相关载荷（归一化字段）
  raw?:      可选：Agent/工具原始数据（仅诊断与回放）
  refs?:     关联的实体引用（toolCallId、changeSetId、permissionId 等）
  redacted?: 被脱敏的字段标记
}
```

- **只追加**：事件一经写入不可修改。更正以新事件表达（如 `message.replaced`）。
- **顺序保证**：写入串行化，`seq` 连续；多来源并发事件由会话引擎分配顺序。
- **大对象外置**：文件内容、完整 diff、大段终端输出存为内容寻址对象（按哈希引用），事件只存引用。
- **投影**：消息列表、会话摘要、搜索索引等为可重建的派生视图；损坏时可从事件日志重建。
- **保留与压缩**：终端滚动日志等高频事件可配置保留期；压缩（compaction）保留语义等价摘要并归档原始事件，不得破坏回放能力。
- **导出**：提供开放格式的会话导出（事件流 + 引用的对象 + 元数据），脱离 Inkbridge 仍可读。

## 3. 核心实体

| 实体 | 说明 | 关键字段 |
| --- | --- | --- |
| **Host** | 一个运行中的 Inkbridge 核心节点 | id（设备公钥指纹）、名称、版本、协议版本范围 |
| **Device** | 被授权访问 Host 的客户端设备 | id（公钥指纹）、名称、配对时间、授权范围、最后活跃 |
| **Workspace** | 打开的项目位置 | id、所属 Host、类型（本地/远程）、根路径/远程主机引用、显示名、VCS 信息、权限策略、Agent 默认配置 |
| **Session** | 协作线程 | id、workspaceId、agentId、状态、创建/更新时间、基线引用、当前 worktree、标题、关联 workflowRunId |
| **Event** | 会话事件（见上） | 见事件信封 |
| **PermissionPolicy** | 工作区权限策略 | 读写范围、命令允许/拒绝规则、网络策略、审批模式、超时行为 |
| **PermissionRequest** | 一次性审批 | id、sessionId、来源（Agent/工作流/插件）、请求内容、策略判定、决定、决策者、时间 |
| **ChangeSet** | 文件变更集 | id、sessionId、基线快照、文件条目（新增/修改/删除/重命名、增删行数）、状态（进行中/待审阅/已接受/已丢弃/已提交） |
| **Terminal** | 终端实例 | id、workspaceId、关联 sessionId?、shell、cwd、尺寸、写者租约、保留策略 |
| **CommandRun** | 一次结构化命令执行 | id、命令、cwd、退出码、起止时间、输出对象引用、发起者、审批引用 |
| **WorkflowDef** | 工作流定义 | id、版本、名称、参数 schema、步骤图、所需权限、来源（内置/用户/插件） |
| **WorkflowRun** | 工作流实例 | id、defId+版本、参数、状态、步骤状态、检查点、关联会话列表、触发者 |
| **Plugin** | 已安装插件 | id、版本、来源、启用状态、已授予权限、签名验证状态 |
| **RemoteHost** | 远程主机配置 | id、地址、认证方式（凭据存密钥库）、KnownHosts 指纹、连接状态 |
| **Secret** | 机密条目 | id、用途、引用名；明文仅存密钥库，事件与配置中只存引用 |
| **AuditRecord** | 安全相关审计 | 时间、主体、动作、目标、结果、关联请求 |

### 3.1 实体关系（简化）

```mermaid
erDiagram
    HOST ||--o{ WORKSPACE : hosts
    HOST ||--o{ DEVICE : authorizes
    WORKSPACE ||--o{ SESSION : contains
    WORKSPACE ||--|| PERMISSION_POLICY : has
    WORKSPACE ||--o{ TERMINAL : opens
    WORKSPACE }o--o| REMOTE_HOST : "located on"
    SESSION ||--o{ EVENT : records
    SESSION ||--o{ CHANGE_SET : produces
    SESSION ||--o{ PERMISSION_REQUEST : raises
    WORKFLOW_RUN ||--o{ SESSION : "spawns step sessions"
    WORKFLOW_DEF ||--o{ WORKFLOW_RUN : instantiates
    PLUGIN ||--o{ SESSION : "may contribute adapters"
```

## 4. 存储分层

1. **本地数据库**：结构化元数据与事件日志、投影表、索引（全文搜索）。
2. **对象存储**：内容寻址的 blob（文件快照、diff、终端日志分片、附件），按哈希命名，引用计数或标记-清除回收。
3. **密钥库**：独立于普通数据存储；优先 OS 密钥链，回退到用户口令派生的加密文件。
4. **配置**：Host 配置与用户偏好（可读文本格式优先，便于版本管理与手工编辑）。

**待定**：具体嵌入式数据库/存储引擎、迁移工具、全文检索方案、并发访问模型（单进程独占 vs 多进程）。

## 5. 权限策略模型

权限策略作用于工作区，并可被会话级或工作流级配置收窄（不得放宽）。评估顺序：

1. **显式拒绝**规则优先（如禁止访问 `~/.ssh`、禁止 `rm -rf`、禁止访问工作区外路径）。
2. **显式允许**规则（如允许执行白名单命令、自动接受工作区内文件编辑、自动批准只读工具）。
3. **默认行为**：只读操作（列目录、读工作区内文件）可默认允许；写入、执行命令、网络访问、访问工作区外路径默认需要确认或拒绝（安全默认值待威胁模型评审确认）。

策略判定结果与依据一并写入 `permission.resolved` 事件与审计记录。用户"记住选择"时生成可审查、可撤销的规则，而不是隐藏的永久后门。

## 6. 数据生命周期

- **创建**：工作区注册、会话启动、工作流运行。
- **保留**：用户可为会话设置保留期限；终端滚动输出默认有上限。
- **导出/迁移**：Host 数据目录可整体备份；会话可单条导出。
- **删除**：删除会话先标记、后异步清理关联对象；密钥删除不可恢复；审计记录保留策略单独配置。
- **隐私**：默认不上传任何数据；诊断包导出前展示内容清单并脱敏路径与机密。

## 7. 相关文档

- Agent 事件映射：[03-agent-integration.md](03-agent-integration.md)
- 变更集与 Git 集成：[07-workspace-tools.md](07-workspace-tools.md)
- 安全与密钥：[05-remote-access-and-security.md](05-remote-access-and-security.md)

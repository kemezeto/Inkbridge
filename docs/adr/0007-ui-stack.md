# ADR-0007 · 界面技术栈：React + Vite + 面向流畅度的受控组件选型

- **状态**：Accepted
- **日期**：2026-12-16
- **对应决策**：[09-open-decisions.md](../09-open-decisions.md) D3
- **相关文档**：[11-core-experience.md](../11-core-experience.md)、[08-product-forms.md](../08-product-forms.md)、[ADR-0005](0005-core-language-and-runtime.md)

## 背景

桌面端（Electron 渲染进程）与 Web/PWA 客户端需要共享同一套界面代码，并共同满足 [11 · 核心特色与体验准则](../11-core-experience.md)：

- **多 Agent 统一视窗**：一套会话时间线/审批卡片/变更集视图承载所有 Agent，组件需可组合、可虚拟化、可测试。
- **操作流畅丝滑**：输入反馈 p95 ≤ 100 ms、交互期间无 > 100 ms 长任务、滚动 ≥ 50 fps、10,000+ 事件会话虚拟化、终端回显 p95 ≤ 30 ms、大 diff 懒加载。
- **界面简单清晰明了**：统一设计令牌与可访问基元；可访问性基线（键盘、焦点、对比度、屏幕阅读器、减少动态效果）。

同时界面是开源项目贡献者最直观的入口，技术选择需兼顾生态成熟度、贡献者规模与许可证兼容（AGPL-3.0）。

## 决策驱动因素

| 因素 | 说明 |
| --- | --- |
| 复杂交互生态 | 虚拟化长列表、终端组件、代码/diff 查看、可访问性原语、测试工具 |
| 满足流畅度预算的能力 | 细粒度更新、并发渲染、离屏/增量计算、易与 Web Worker 协作、包体可控 |
| 贡献者基数与可读性 | 新贡献者能快速修改界面；招聘与社区支持 |
| 跨形态复用 | Electron 渲染进程与浏览器/移动浏览器共享组件；Web 技术天然跨平台 |
| 许可证兼容 | 依赖许可需与 AGPL-3.0 分发兼容（优先 MIT/BSD/Apache-2.0/ISC） |
| 长期维护风险 | 避免绑定小众或维护停滞的库 |

## 候选方案

### 框架候选

| 候选 | 优点 | 缺点 / 风险 |
| --- | --- | --- |
| **React（推荐）** | 生态最大：虚拟化、xterm、CodeMirror、可访问性基元、测试与性能分析工具齐全；贡献者最多；并发特性（transitions/`useDeferredValue`）有助流式更新不阻塞输入 | 需纪律避免无谓重渲染；状态管理方案多需明确约定；包体需按需拆分 |
| Vue 3 | 模板直观、生态成熟、性能良好 | 终端/编辑器/虚拟化等深度组件生态略少于 React；与团队/社区预期相比选择面稍窄 |
| Svelte 5 | 编译期优化、包体小、运行开销低 | 大型复杂交互组件生态较小；调试与性能分析工具链相对弱；贡献者较少 |
| SolidJS | 细粒度响应式性能优秀 | 生态与社区最小，长期维护与招人风险最高 |

### 关键组件选型

| 领域 | 选型 | 备选与说明 |
| --- | --- | --- |
| 构建与开发 | **Vite** + TypeScript strict | 官方 React 支持、HMR 快、构建简单；PWA 在 M3 通过插件补齐 |
| 可访问性基元 | **Radix Primitives**（无样式、可访问）+ 自研设计令牌 | 备选 React Aria Components；样式完全由 Inkbridge 控制，避免重型 UI 套件主导视觉 |
| 样式方案 | **Tailwind CSS v4 + CSS 变量设计令牌** | 备选 vanilla-extract；令牌集中定义颜色语义、间距、字号、动效时长，便于一致性与暗色模式 |
| 图标 | **Lucide**（ISC） | 支持按需导入，避免图标库整包进入产物 |
| 状态管理 | 会话数据：自研事件驱动 store（基于 client-sdk 的归一化事件投影）<br>本地界面状态：**Zustand** | 禁止将整个会话时间线放入全局不可变状态反复整体拷贝；按会话切片订阅 |
| 长列表虚拟化 | **TanStack Virtual** | 会话时间线、文件树、搜索结果、变更列表统一虚拟化策略 |
| 终端 | **xterm.js**（`@xterm/xterm` + fit / web-links / WebGL 渲染器，回退 DOM 渲染） | VS Code 验证过的成熟方案；流式输出按帧合批写入 |
| 代码 / diff 查看与轻量编辑 | **CodeMirror 6**（含 `@codemirror/merge`；语言包按需懒加载） | 轻量、模块化、易于处理大文件；若未来需要更强 IDE 能力再评估 Monaco |
| Markdown 渲染 | remark/react-markdown 或 markdown-it + 严格净化（不执行内嵌 HTML/脚本） | 流式内容增量渲染，代码块高亮按需加载 |
| 动效 | 仅 CSS 过渡与 Web Animations API | 时长 120–200 ms；遵循 `prefers-reduced-motion`；不引入重型动画库 |
| 组件/单元测试 | Vitest + React Testing Library | 关键路径补充 Playwright（Web 与 Electron） |
| 可访问性检查 | axe-core（Playwright/组件测试集成） | M4 门禁 0 严重/重要违规 |
| 视觉回归 | Playwright 截图比对 | 防布局跳动与样式回归（M4 全量启用） |
| 交互体验探针 | 基于 Event Timing / Long Tasks / `requestAnimationFrame` 采样，集成到基准套件 | 对应 [11 · 3.2](../11-core-experience.md) 的指标与门槛 |

## 决定

采用 **React + Vite + TypeScript** 作为界面基础框架，并按上表组合受控组件；所有组件选型必须满足：

1. 许可证与 AGPL-3.0 兼容，维护活跃，支持按需加载；
2. 不阻塞主线程：大计算放 Web Worker/后台线程，流式更新按帧合批；
3. 可访问：基元具备键盘与 ARIA 语义；
4. 包体受控：初始壳（不含终端、编辑器/diff、Markdown 等重模块）JavaScript gzip 预算 ≤ 250 KB，重模块按区域懒加载；在 CI 中用体积检查守护。

**明确不做**：不采用一体化重型 UI 套件作为设计基础；不使用 CSS-in-JS 运行时方案增加运行时开销；不引入重型动画/图表库作为默认依赖；不为桌面端另维护一套不同于 Web 的界面代码。

> 本 ADR 已确认（2026-12-16），状态为 `Accepted`；对应 [09-open-decisions.md](../09-open-decisions.md) D3 已标记为已决定。

## 后果

### 正面
- 桌面与 Web/PWA（以及后续可能复用的移动端界面）共享一套组件、设计令牌与测试，天然满足跨形态一致性。
- xterm.js、CodeMirror 6、TanStack Virtual 等经过大规模验证的组件降低流畅度与边界场景风险。
- 贡献者基数大；设计令牌 + Radix 让"简单清晰"的视觉与可访问性基线更容易统一执行。

### 负面 / 代价
- React 需配合明确的状态切片与渲染纪律，否则容易引入无谓重渲染；需在 M1 建立性能探针与评审规则。
- Tailwind + 自研令牌需要设计治理，防止样式碎片化。
- Electron 渲染进程安全配置（上下文隔离、CSP、无 Node 集成）与版本升级需持续维护。

### 后续行动
- [x] 确认提案并更新状态与 D3。
- [ ] M1 技术验证（一次性原型）：Electron 中 xterm.js WebGL 渲染与 5 MB/s 输出、CodeMirror 6 对 10 MB diff 的表现、TanStack Virtual 处理 10,000 条事件、交互探针采集指标。
- [ ] M1 建立设计令牌、组件评审清单（对照 [11 · 4.2](../11-core-experience.md)）与包体预算检查。
- [ ] 待 D4 确定后评估移动端复用 `packages/ui` 的方式。

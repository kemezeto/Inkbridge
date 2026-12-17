# 参与贡献

感谢你对 Inkbridge 的关注！项目目前处于**设计阶段**（只有文档，没有实现代码），现在最有价值的贡献是对设计提出批评、补充场景与参与技术选型讨论。

## 当前阶段如何参与

- **评审设计文档**：对 [docs/](docs/) 中的架构、安全模型、数据模型、插件系统与产品形态提出 issue 或讨论。尤其欢迎指出：威胁模型遗漏、协议边界不清、范围过大或过小之处。
- **参与待定决策**：见 [docs/09-open-decisions.md](docs/09-open-decisions.md)。对 D1–D11 提供调研资料、原型验证结果或候选方案权衡。
- **补充使用场景**：你在日常使用 Claude Code、Codex、OpenCode 等 Agent 时遇到的真实痛点，尤其是跨终端/远程/审批/多会话协作方面。
- **改进文档**：错别字、表述不清、链接错误、术语不一致，直接提 Pull Request 即可。
- **翻译**：后续欢迎补充英文文档。

## 提交变更

1. 先在 issue 中说明问题或提案；较大的设计变更先讨论再改文档，避免返工。
2. Fork 仓库并创建分支；提交信息使用清晰的主题行，说明"为什么"而非仅"做了什么"，并使用 `git commit -s` 附上 DCO 签署（`Signed-off-by`）。
3. 修改文档时保持与[术语表](docs/glossary.md)一致，标注「待定 / 提案 / 非目标」的约定见 [docs/README.md](docs/README.md)。
4. 涉及架构、协议、安全、数据格式或治理的决定，请附上或请求创建 ADR（模板见 [docs/adr/0000-template.md](docs/adr/0000-template.md)）。
5. 发起 Pull Request，描述变更动机、影响范围与相关 issue。

## 进入编码阶段后（待补充）

以下事项将在技术选型确定后写入本文件：

- 开发环境搭建、构建与测试命令；
- 代码风格与静态检查规则与 PR 流水线检查项；
- 新 Agent 适配器与插件的开发指南及契约测试要求；
- 依赖引入标准（许可证兼容 AGPL-3.0、维护活跃度、安全审查）。

工程与治理约定（参见 [ADR-0011](docs/adr/0011-governance-and-engineering.md)）：

- 提交信息采用 Conventional Commits 风格，并通过 `git commit -s` 附加 DCO 签署；
- 每个 PR 必须通过分层 CI 检查（类型检查、静态检查、测试、契约测试等）；
- 默认禁止在测试中访问外网或依赖真实 Agent；不稳定测试需隔离并在期限内修复，不得用自动重试掩盖。

## 许可证与贡献者许可

本项目以 [AGPL-3.0](LICENSE) 发布。提交贡献即表示你同意以 AGPL-3.0 授权你的贡献，并确认你有权这样做。

贡献者许可采用 **Developer Certificate of Origin 1.1（DCO）**，**不要求签署 CLA**。请在每次提交时使用 `git commit -s` 添加：

```
Signed-off-by: Your Name <your@email>
```

该签署表示你证明自己有权提交这份贡献并同意其按本项目许可证分发。完整 DCO 文本见 <https://developercertificate.org/>。

## 行为准则

参与本项目即表示你同意遵守 [行为准则](CODE_OF_CONDUCT.md)。

## 安全问题

请**不要**在公开 issue 中报告安全漏洞，流程见 [SECURITY.md](SECURITY.md)。

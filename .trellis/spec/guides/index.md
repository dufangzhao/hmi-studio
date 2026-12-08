# Thinking Guides

> **Purpose**: Expand your thinking to catch things you might not have considered.

---

## 共同约定：需求导向、适度工程、精炼表达

> 用恰当的复杂度解决真实需求，让代码逻辑和文字内容简洁、清晰、精美、得体。

1. **需求先行**：围绕已确认的用户场景与验收结果实施，优先打通最小完整链路；不为假想风险、未来扩展或形式完整性扩大范围。
2. **代码适度**：优先直接逻辑和现有能力。外部输入在真实边界校验，内部遵循已建立的契约；避免层层重复检查、无收益的包装、兜底分支和提前抽象。
3. **保护有据**：身份、权限、密钥、数据完整性、历史参考样本及工业控制/不可逆操作的必要保护必须保留。防护应对应具体风险，不能把正常生命周期变化误当异常，也不能为通过检查而隐藏错误。
4. **验证有效**：测试覆盖需求主路径、关键失败边界和真实缺陷回归；不堆叠同义测试、重复演练或探索框架，不把测试数量当成交付成果。
5. **表达精炼**：结论先行，准确说明结果、影响与下一步。使用用户能理解的语言，避免术语堆砌、重复免责、反复承诺和过度解释；细节按需展开，精炼不等于含糊，精美不等于堆砌修饰。
6. **决策利落**：已获授权的技术选择自行判断，不反复索取同一批准；仅在需求实质变化、权限不足或重要风险无法合理确定时简短确认。进度通报只说新增事实，不用过程叙述替代完成工作。
7. **及时收敛**：交付前删除无必要的脚手架、重复逻辑和过时说明。修复同类问题应回到真实契约，不靠不断叠加特例；保留必要回归和历史证据。

**提交前自检**：这段代码是否直接服务需求？这层防护是否对应真实风险且没有重复？这段文字能否更短、更清楚而不丢失关键信息？

## Why Thinking Guides?

**Most bugs and tech debt come from "didn't think of that"**, not from lack of skill:

- Didn't think about what happens at layer boundaries → cross-layer bugs
- Didn't think about code patterns repeating → duplicated code everywhere
- Didn't think about edge cases → runtime errors
- Didn't think about future maintainers → unreadable code

These guides help you **ask the right questions before coding**.

---

## Available Guides

| Guide | Purpose | When to Use |
|-------|---------|-------------|
| [Code Reuse Thinking Guide](./code-reuse-thinking-guide.md) | Identify patterns and reduce duplication | When you notice repeated patterns |
| [Cross-Layer Thinking Guide](./cross-layer-thinking-guide.md) | Think through data flow across layers | Features spanning multiple layers |

---

## Quick Reference: Thinking Triggers

### When to Think About Cross-Layer Issues

- [ ] Feature touches 3+ layers (API, Service, Component, Database)
- [ ] Data format changes between layers
- [ ] Multiple consumers need the same data
- [ ] You're not sure where to put some logic
- [ ] You are adding an event kind, JSONL record, RPC payload, or config field
- [ ] UI / command code starts casting raw payload fields directly

→ Read [Cross-Layer Thinking Guide](./cross-layer-thinking-guide.md)

### When to Think About Code Reuse

- [ ] You're writing similar code to something that exists
- [ ] You see the same pattern repeated 3+ times
- [ ] You're adding a new field to multiple places
- [ ] **You're modifying any constant or config**
- [ ] **You're creating a new utility/helper function** ← Search first!
- [ ] Two files read the same untyped payload field with local casts
- [ ] Multiple branches update the same derived state from `kind` / `action`

→ Read [Code Reuse Thinking Guide](./code-reuse-thinking-guide.md)

### When Verifying AI Cross-Review Results

- [ ] Reviewer claims "user input can be malicious" → Check the actual data source (internal manifest? user config? external API?)
- [ ] Reviewer flags "missing validation" → Is the data from a trusted internal source?
- [ ] Reviewer says "behavior change" → Read the code comments — is it intentional design?
- [ ] Reviewer identifies a "bug" in test → Mentally delete the feature being tested — does the test still pass? If yes → tautological test

**Common AI reviewer false-positive patterns**:
1. **Trust boundary confusion**: Treating internal data (bundled JSON manifests) as untrusted external input
2. **Ignoring design comments**: Flagging intentional behavior documented in code comments as bugs
3. **Variable misreading**: Not tracing a variable to its actual definition (e.g., Map keyed by path vs name)

**Verification rule**: Every CRITICAL/WARNING finding must be verified against the actual code before prioritizing. Budget ~35% false-positive rate for AI reviews.

---

## Pre-Modification Rule (CRITICAL)

> **Before changing ANY value, ALWAYS search first!**

```bash
# Search for the value you're about to change
grep -r "value_to_change" .
```

This single habit prevents most "forgot to update X" bugs.

---

## How to Use This Directory

1. **Before coding**: Skim the relevant thinking guide
2. **During coding**: If something feels repetitive or complex, check the guides
3. **After bugs**: Add new insights to the relevant guide (learn from mistakes)

---

## Contributing

Found a new "didn't think of that" moment? Add it to the relevant guide.

---

**Core Principle**: 30 minutes of thinking saves 3 hours of debugging.

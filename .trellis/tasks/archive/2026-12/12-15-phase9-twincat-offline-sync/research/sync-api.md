# 第九阶段前端对照约定

前端 C、D 在不同文件内按以下约定工作。C 实现纯函数、契约和请求。D 只消费模块、负责页面与集成。D 不引入新的外部库。优先复用现有导入窗口和样式，避免长篇文字常驻。

## 1. 文件与接口

按 [interfaces.md](interfaces.md) 约定。C 从 `frontend/src/contracts/index.ts` 导出 TwinCatSnapshot 和 TagSourceMeta。沿用 AdsSymbolNode、AdsTestRequest、TagsJson。D 在 `TagManagementDialog` 中通过现有 run 注入，测试及旧入口使用可选回调。

## 2. C 在 frontend/src/tags/import/twinCatSync.ts 提供以下具名导出

```ts
interface SyncOptions {
  deviceId: string
  previousDeviceId?: string
  defaultGroup?: string
  selectedPaths: readonly string[]
  renames?: readonly { tagId: string, symbolPath: string }[]
  markMissingIds?: readonly string[]
  now?: string
}
interface SyncRow {
  status: 'new' | 'unchanged' | 'updated' | 'missing' | 'unknown' | 'conflict' | 'unsupported' | 'renamed' | 'blocked'
  symbolPath: string
  tagId?: string
  rawType?: string
  oldPath?: string
  oldRawType?: string
  reason?: string
  suggestedPaths?: string[]
  changed: boolean
}
interface SyncResult {
  rows: SyncRow[]
  catalog: TagsJson
  errors: string[]
}
function buildTwinCatSync(catalog: TagsJson, snapshot: TwinCatSnapshot, options: SyncOptions): SyncResult
```

- 只为 selectedPaths 内的**叶子**新增或更新。路径比较按 ADS 规则，保留原文，不按末段或中文名匹配。缺失比较使用完整 snapshot，不按被筛选或勾选的子集判断。完整快照中只有旧设备有原地址的条目才参与缺失识别。无法确认时标 unknown。标记缺失需用户明确勾选 markMissingIds，绝不删点。
- 现存标签的名称、编号、外观、初始值、权限、报警、历史等与来源无关的配置不得改变。注释变化、数组范围变化、类型冲突分别给出简短原因。类型冲突和不支持项不变更，不强转，不阻止用户只处理其他合法项。无差异不要更新时间或制造草稿。
- 新增默认只读，重名不覆盖。改名必须输入明确的旧变量编号和新路径，且目标已勾选、路径唯一、原路径已消失、类型一致。建议仅供参考。命名重复、改名碰撞、篡改选择等阻断情况放 errors，禁止应用。可选 previousDeviceId 仅用于已有模拟器变量明确转到 ADS，限选中的可确认变量，跨设备冲突禁止覆盖。未选择迁移时只处理 deviceId 的变量。
- 结果按用户真实修改生成完整 catalog，返回同步行由 D 统计与展示。C 负责 API 输入验证与元数据在草稿中的保留。D 负责用 getRefs 查受影响的已绑定位置并合并 draftScreen，按实际影响展示。完整校验失败、失去权限、页面卸载、切换文件或目标、草稿变化后不得应用。不得自动保存或连接。

## 3. D 在点表管理中提供实际入口

- 保留“导入变量”按钮和原 Excel/单表 XML/在线读取。导入页增加“TwinCAT 工程”入口。用户可以选择编译文件、工程源码文件夹或多文件，也可在选择 ADS 数据源后主动点“与 PLC 核对”。前端浏览器不得将整个工作目录传到服务端。只上传本次所选的支持文件。文件夹中存在多个工程时明确提示选定范围。源码模式排除编译文件。来源与目标设备清晰，模拟器不允许发起在线操作。
- 按完整路径、原始类型和注释搜索。分组可折叠，保留数组下标。可勾选父节点、单个元素或筛选结果，不可绑定项说明原因。对大表限制同时渲染的行数。同步页能确认同类型改名、查看冲突与缺失、可选标记、重载新版文件。看不到的变量不能默认删除。先预览再校验，只应用到草稿。

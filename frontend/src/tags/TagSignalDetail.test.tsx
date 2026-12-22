import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { ReactElement } from 'react'
import type { EditableDevice, EditableTag, TagPatch } from './tagDraft'
import { boolTag, doubleTag, draftScreen, editableDevices, editableTags, runtimeValues, tempTag } from './tagFixtures'
import { TagCreateForm, TagSignalDetail } from './TagSignalDetail'
import type { TagCreateFormProps, TagSignalDetailProps } from './TagSignalDetail'
import { screenReferencesForTag } from './tagRefs'
import { createHookRenderer, findElement } from '../test/renderHooks'

vi.mock('react', async (importOriginal) => (await import('../test/renderHooks')).mockReactHooks(await importOriginal()))

function detail(tag = tempTag, deviceId = 'meter-mb-1'): string {
  return renderToStaticMarkup(
    <TagSignalDetail
      tag={{ ...tag, deviceId }}
      tags={editableTags()}
      devices={editableDevices()}
      values={runtimeValues()}
      refs={screenReferencesForTag(draftScreen(), tag.id)}
      refsLoading={false}
      refsError={null}
      busy={false}
      onRetryRefs={() => {}}
      onApply={() => {}}
      onCopy={() => {}}
      onDelete={() => {}}
      onBack={() => {}}
    />,
  )
}

describe('signal detail', () => {
  it('来源记录默认收起，保留原注释并直接标明上次核对缺失', () => {
    const html = detail({ ...tempTag, sourceMeta: {
      origin: 'tmc', symbolPath: 'Line.Motor[1].Temp', rawType: 'REAL', status: 'missing',
      rawComment: '原始温度 <低压>', arrayBounds: '[1..3]', symbolVersion: 0,
    } }, 'sim-1')
    expect(html).toMatch(/<details class="hmi-tagmanager__section"><summary>变量来源 · TMC.*上次核对未找到.*<\/summary>/)
    expect(html).toContain('Line.Motor[1].Temp · REAL')
    expect(html).toContain('原始温度 &lt;低压&gt;')
    expect(html).toContain('符号版本 · 0')
    expect(detail()).not.toContain('变量来源')
  })

  it('属性和操作使用变量，保留用户名称中的“信号”原文', () => {
    const html = detail({ ...tempTag, name: '主变信号 A' })
    expect(html).toContain('aria-label="变量属性"')
    expect(html).toContain('aria-label="复制变量"')
    expect(html).toContain('aria-label="删除变量"')
    expect(html).toContain('变量名称')
    expect(html).toContain('value="主变信号 A"')
  })

  it('shows one short TwinCAT equivalent below the type picker without a second type row', () => {
    const html = detail()
    expect(html).toMatch(/<option value="float32"[^>]*selected=""[^>]*>float<\/option>/)
    expect(html).toContain('</select><span class="hmi-form__hint">对应 TwinCAT REAL</span>')
    expect(html).not.toMatch(/当前类型|类型概览|双显|32 位浮点数|这是画面显示类型|REAL32/)
    expect(html).toContain('当前读数（只读）')
    expect(html).toContain('读写权限')
    expect(html).toContain('<option value="ro" selected="">只读</option><option value="rw">读写</option><option value="wo">只写</option>')
    for (const label of ['基础信息', '通信地址', '阈值与报警', '历史记录']) {
      expect(html.split(`aria-label="${label}说明"`)).toHaveLength(2)
    }
    expect(html).not.toMatch(/实时值只用于查看|与实时值分开保存|名称、分组、类型与权限|只影响后续采样/)
  })

  it('keeps protocol instructions off the form while showing the current address and validation', () => {
    const html = detail()
    expect(html).toContain('Modbus 区域')
    expect(html).toContain('占用地址 410–411')
    expect(html).not.toMatch(/TF6250|按映射表选区域|参考编号对照|数据源发送整数|原始值 × 比例|变量名不等于寄存器地址/)
    expect(html).not.toContain('>S7 地址<')
    const s7 = detail(tempTag, 'plc-s7-1')
    expect(s7).toContain('>S7 地址<')
    expect(s7).toContain('aria-label="通信地址说明"')
    expect(s7).not.toMatch(/数据块双字|格式可识别/)
    expect(s7).not.toContain('Modbus 区域')
    const invalid = detail({ ...tempTag, address: { s7: { spec: 'DB2.DBX0.9' } } }, 'plc-s7-1')
    expect(invalid).toContain('role="alert">位号必须在 0–7 之间')
    const symbolic = detail({ ...tempTag, address: { s7: { spec: 'Motor.Speed' } } }, 'plc-s7-1')
    expect(symbolic).toContain('请对照 PLC 符号表')
  })

  it('does not auto-fill 32768 or invent an area/byte order', () => {
    const html = detail()
    expect(html).toContain('value="410"')
    expect(html).not.toContain('value="32768"')
    expect(html).toContain('<option value="ABCD" selected="">ABCD</option>')
    expect(html).toContain('<option value="inputRegister" selected="">输入寄存器（只读字）</option>')
  })

  it('shows the unsaved screen references and keeps delete protection visible', () => {
    const html = detail()
    expect(html).toContain('主接线图')
    expect(html).toContain('当前画面（未保存）')
    expect(html).toContain('2 处')
  })

  it('offers bool true/false/unset initial values without collapsing false into empty', () => {
    const withAlarm = { ...boolTag, alarm: { enabled: true, onState: true } }
    const html = detail(withAlarm)
    expect(html).toContain('<option value="true" selected="">true</option>')
    expect(html).toContain('<option value="false">false</option>')
    expect(html).not.toContain('合（true）')
    expect(html).not.toContain('分（false）')
    expect(html).toContain('未设置')
    expect(html).toContain('动作值')
  })

  it('shows the register raw type separately from the screen data type', () => {
    const html = detail()
    expect(html).toContain('画面数据类型')
    expect(html).toContain('寄存器原始类型')
    expect(html).toContain('>随变量类型</option>')
    expect(html).toContain('>float · REAL</option>')
    expect(html).toContain('>uint16 · UINT</option>')
    expect(html).not.toContain('数据源发送整数 624')
    expect(html).toContain('占用地址 410–411')
  })

  it('only surfaces the bit-area restrictions when a correction is needed', () => {
    const html = detail(boolTag)
    expect(html).not.toContain('<span class="hmi-form__label">寄存器原始类型</span>')
    expect(html).not.toContain('数字量区只接受 bool')
    expect(html).toContain('占用地址 33')
    const invalid = detail({ ...tempTag, address: { modbus: { area: 'coil', offset: 33, rawType: 'int16' } } })
    expect(invalid).toContain('数字量区只接受 bool')
    expect(invalid).toContain('清除寄存器原始类型')
    expect(invalid).toContain('不能设置寄存器原始类型')
  })

  it('shows the selected raw type and warns when a two-register value has no byte order', () => {
    const rawTag = {
      ...tempTag,
      address: { modbus: { area: 'inputRegister' as const, offset: 410, rawType: 'float32' as const } },
    }
    const html = detail(rawTag)
    expect(html).toMatch(/<option value="float32"[^>]*selected=""[^>]*>float · REAL<\/option>/)
    expect(html).toContain('<option value="" selected="">未设置，无法采集</option>')
    expect(html).toContain('留空不会被当作 ABCD')
    expect(detail()).not.toContain('未设置，无法采集')
    const singleWordHtml = detail({ ...tempTag, address: { modbus: { area: 'inputRegister', offset: 7, rawType: 'uint16' } } })
    expect(singleWordHtml).not.toContain('未设置，无法采集')
    expect(singleWordHtml).toContain('<option value="" selected="">默认（ABCD）</option>')

    // 16 位按位寄存器未显式选字节序时同样提示默认（ABCD）
    const bitWordHtml = renderToStaticMarkup(
      <TagSignalDetail
        {...formProps({
          ...boolTag,
          deviceId: 'meter-mb-1',
          address: { modbus: { area: 'inputRegister', offset: 32768, bitOffset: 0 } },
        })}
      />,
    )
    expect(bitWordHtml).toContain('<option value="" selected="">默认（ABCD）</option>')
  })

  it('keeps the offset overflow, suspicious reference and incompatible write function visible', () => {
    const overflow = detail({ ...tempTag, address: { modbus: { area: 'inputRegister', offset: 65535 } } })
    expect(overflow).toContain('超过末地址 65535')
    const invalid = detail({ ...tempTag, address: { modbus: { area: 'holdingRegister', offset: 40001, writeFunc: 'fc05' } } })
    expect(invalid).toContain('看起来像 4xxxx 参考编号')
    expect(invalid).toContain('写功能码与 Modbus 区域不匹配')
    const unknown = detail({
      ...tempTag, dataType: 'float64', initialValue: null, address: { modbus: { area: 'inputRegister', offset: 2 } },
    })
    expect(unknown).toContain('起点 2（类型不支持，跨度未确认）')
    expect(unknown).not.toContain('占用地址 2')
  })

  it('shows both signal IDs and occupied ranges when a new mapping overlaps', () => {
    const other = {
      ...tempTag,
      id: 'T02.Temp2',
      name: 'T02 绕组温度',
      address: { modbus: { area: 'inputRegister' as const, offset: 411, rawType: 'float32' as const, byteOrder: 'ABCD' as const } },
    }
    const editing = {
      ...tempTag,
      address: { modbus: { area: 'inputRegister' as const, offset: 410, rawType: 'float32' as const, byteOrder: 'ABCD' as const } },
    }
    const html = renderToStaticMarkup(
      <TagSignalDetail
        tag={editing}
        tags={[editing, other]}
        devices={editableDevices()}
        values={runtimeValues()}
        refs={[]}
        refsLoading={false}
        refsError={null}
        busy={false}
        onRetryRefs={() => {}}
        onApply={() => {}}
        onCopy={() => {}}
        onDelete={() => {}}
        onBack={() => {}}
      />,
    )
    expect(html).toContain('地址重叠')
    expect(html).toContain('T02.Temp1')
    expect(html).toContain('T02.Temp2')
    expect(html).toContain('410–411')
    expect(html).toContain('不能用于本批采集')
  })

  it('creates new tags with English type names and a unique id field', () => {
    const html = renderToStaticMarkup(
      <TagCreateForm
        mode="new"
        devices={editableDevices()}
        existingIds={['T02.Temp1', 'T02.PressureOk', 'GEN.Speed']}
        defaultDeviceId="sim-1"
        busy={false}
        onCancel={() => {}}
        onBack={() => {}}
        onCreate={() => {}}
      />,
    )
    expect(html).toContain('新增变量')
    expect(html).toContain('aria-label="新增变量说明"')
    expect(html).toContain('对应 TwinCAT BOOL')
    expect(html).toContain('<option value="ro" selected="">只读</option>')
    expect(html).not.toMatch(/先确认唯一编号|新增不默认授予写权限/)
    expect(html).toContain('变量编号')
    expect(html).toMatch(/<option value="float32"[^>]*>float<\/option>/)
    expect(html).toMatch(/<option value="float64"[^>]*>double<\/option>/)
    expect(html).not.toContain('dataTypeLabel')
  })
})

const adsDevice: EditableDevice = {
  id: 'ads-plc-1',
  protocol: 'beckhoff-ads',
  enabled: true,
  pollIntervalMs: 1000,
  ads: { amsNetId: 'local', adsPort: 851 },
}

const adsTag: EditableTag = {
  id: 'ADS.Temp',
  name: 'ADS 温度',
  group: 'ADS',
  dataType: 'float64',
  access: 'ro',
  deviceId: 'ads-plc-1',
  initialValue: 1.5,
  address: {
    ads: {
      symbolPath: 'GVL.Temperature',
      rawType: 'LREAL',
      sourceIndexGroup: 4040,
      sourceIndexOffset: 16,
    },
  },
}

function formProps(tag: EditableTag): TagSignalDetailProps {
  return {
    tag, tags: [tag], devices: [adsDevice, ...editableDevices()], values: {},
    refs: [], refsLoading: false, refsError: null, busy: false,
    onRetryRefs: vi.fn(), onApply: vi.fn(), onCopy: vi.fn(), onDelete: vi.fn(), onBack: vi.fn(),
  }
}

function adsDetailHtml(tag: EditableTag): string {
  return renderToStaticMarkup(<TagSignalDetail {...formProps(tag)} />)
}

it('updates the type and occupancy in the draft without writing changes on selection', () => {
  const renderer = createHookRenderer()
  const props = formProps({ ...tempTag, deviceId: 'meter-mb-1' })
  const draw = () => renderer.render(() => TagSignalDetail(props))
  try {
    const hint = findElement<{ hint: string }>(draw(), node => node.props.title === '通信地址')!.props.hint
    expect(hint).toMatch(/按映射表选区域.*偏移从 0 起/)
    expect(hint).toContain('字节序')
    expect(hint).toContain('原始值 × 比例 + 偏置')
    expect(hint.split('\n')).toHaveLength(3)
    const change = (value: string) => findElement<{ onChange: (event: unknown) => void }>(
      draw(), node => node.props['aria-label'] === '画面数据类型',
    )!.props.onChange({ target: { value } })
    change('uint16')
    const html = renderToStaticMarkup(draw())
    expect(html).toContain('对应 TwinCAT UINT')
    expect(html).toContain('占用地址 410</span>')
    expect(html).not.toContain('对应 TwinCAT REAL')
    change('float32')
    expect(renderToStaticMarkup(draw())).toContain('占用地址 410–411')
    expect(props.onApply).not.toHaveBeenCalled()
  } finally {
    renderer.unmount()
  }
})

describe('Beckhoff ADS signal detail', () => {
  it('follows WORD and UINT edits without changing the stored type, access or original address', () => {
    const tag: EditableTag = {
      ...adsTag, dataType: 'uint16', initialValue: 0, address: { ads: { symbolPath: 'GVL.W', rawType: 'WORD' } },
    }
    const renderer = createHookRenderer()
    const props = formProps(tag)
    const draw = () => renderer.render(() => TagSignalDetail(props))
    try {
      const addressHint = findElement<{ hint: string }>(draw(), node => node.props.title === '通信地址')!.props.hint
      expect(addressHint).toContain('变量路径')
      expect(addressHint).not.toMatch(/寄存器|字节序/)
      expect(renderToStaticMarkup(draw())).toContain('对应 TwinCAT WORD')
      const raw = findElement<{ onChange: (event: unknown) => void }>(
        draw(), node => node.props['aria-label'] === 'ADS 原始类型',
      )!
      raw.props.onChange({ target: { value: 'uint' } })
      const html = renderToStaticMarkup(draw())
      expect(html).toContain('对应 TwinCAT UINT')
      expect(html).not.toContain('对应 TwinCAT WORD')
      expect(html).toContain('有未应用的修改')
      expect(props.onApply).not.toHaveBeenCalled()
      expect(tag).toMatchObject({ dataType: 'uint16', access: 'ro', address: { ads: { rawType: 'WORD' } } })

      const copy = renderToStaticMarkup(<TagCreateForm mode="copy" source={tag} devices={[adsDevice]}
        existingIds={[tag.id]} defaultDeviceId={adsDevice.id} busy={false}
        onCancel={vi.fn()} onBack={vi.fn()} onCreate={vi.fn()} />)
      expect(copy).toContain('aria-label="复制变量说明"')
      expect(copy).toContain('对应 TwinCAT WORD')
      expect(copy).toContain('<option value="ro" selected="">只读</option>')
    } finally {
      renderer.unmount()
    }
  })

  it('shows the actual TwinCAT type and keeps the ADS read-only status visible', () => {
    const html = adsDetailHtml(adsTag)
    expect(html).toContain('倍福 ADS 符号地址')
    expect(html).toContain('对应 TwinCAT LREAL')
    expect(html).not.toMatch(/当前类型|double · LREAL|无损映射为 HMI|规范原始类型/)
    expect(html).toContain('aria-label="通信地址说明"')
    expect(html).toMatch(/<option value="float64"[^>]*selected=""[^>]*>double<\/option>/)
    expect(html).toContain('value="GVL.Temperature"')
    expect(html).toContain('value="LREAL"')
    expect(html).toContain('value="4040"')
    expect(html).toContain('value="16"')
    expect(html).not.toMatch(/>[^<]*float(?:32|64)/)
    expect(html).toContain('ADS 符号')
    expect(html).not.toContain('ADS 只读')
    expect(html).not.toContain('Modbus 区域')
    expect(html).not.toContain('>S7 地址<')
    expect(html).not.toContain('symbolPath')
  })

  it('shows real-time rejection reasons for LINT, ULINT and LWORD without converting them', () => {
    for (const rawType of ['LINT', 'ULINT', 'LWORD'] as const) {
      const html = adsDetailHtml({
        ...adsTag,
        dataType: 'int16',
        initialValue: null,
        address: { ads: { symbolPath: 'GVL.Big', rawType } },
      })
      expect(html).toContain(`不支持 64 位类型 ${rawType}`)
      expect(html).toContain('禁止静默截断')
      expect(html).toContain(`value="${rawType}"`)
      expect(html).not.toContain('对应 TwinCAT')
    }
  })

  it('validates STRING length and raw type mapping live', () => {
    const valid = adsDetailHtml({
      ...adsTag,
      dataType: 'string',
      initialValue: null,
      address: { ads: { symbolPath: 'GVL.Name', rawType: 'STRING', stringLength: 64 } },
    })
    expect(valid).toContain('对应 TwinCAT STRING')
    expect(valid).toContain('value="64"')

    const conflict = adsDetailHtml({
      ...adsTag,
      dataType: 'string',
      initialValue: null,
      address: { ads: { symbolPath: 'GVL.Name', rawType: 'STRING(64)', stringLength: 32 } },
    })
    expect(conflict).toContain('ADS 字符串长度 32')
    expect(conflict).toContain('冲突')

    const mismatch = adsDetailHtml({
      ...adsTag,
      dataType: 'float64',
      address: { ads: { symbolPath: 'GVL.Temp', rawType: 'REAL' } },
    })
    expect(mismatch).toContain('REAL 只能映射到 HMI 类型 float，与当前数据类型 double 不一致')
    expect(mismatch).not.toContain('对应 TwinCAT')
  })

  it('does not show the ADS symbol form for ordinary Simulator tags', () => {
    const html = detail(tempTag, 'sim-1')
    expect(html).not.toContain('倍福 ADS 符号地址')
    expect(html).not.toContain('Modbus 区域')
    expect(html).not.toContain('>通信地址<')
  })

  it('applies edited ADS address fields from the detail form', () => {
    const renderer = createHookRenderer()
    const applied: TagPatch[] = []
    const props = formProps(adsTag)
    props.onApply = (patch) => { applied.push(patch) }
    const draw = () => renderer.render(() => TagSignalDetail(props))
    const input = (ariaLabel: string) => findElement<{ value: string; onChange: (event: unknown) => void }>(
      draw() as ReactElement,
      (element) => element.type === 'input' && element.props['aria-label'] === ariaLabel,
    )!.props
    try {
      input('ADS 符号路径').onChange({ target: { value: 'GVL.Pressure' } })
      input('ADS 源索引组').onChange({ target: { value: '4100' } })
      const apply = findElement<{ disabled?: boolean; onClick: () => void }>(
        draw() as ReactElement,
        (element) => element.type === 'button'
          && [element.props.children].flat().join('') === '应用修改',
      )!.props
      expect(apply.disabled).toBe(false)
      apply.onClick()
      expect(applied).toEqual([{
        address: {
          ads: {
            symbolPath: 'GVL.Pressure',
            rawType: 'LREAL',
            sourceIndexGroup: 4100,
            sourceIndexOffset: 16,
          },
        },
      }])
    } finally {
      renderer.unmount()
    }
  })
})

describe('Phase 11 受控写入策略', () => {
  const rwNumeric: EditableTag = {
    ...tempTag,
    access: 'rw',
    allowWrite: true,
    writeLimits: { min: -5, max: 250, step: 0.5 },
    interlocks: ['T02.PressureOk'],
  }
  const readableBool: EditableTag = {
    ...boolTag,
    id: 'T02.BlockOk',
    name: '闭锁正常',
    access: 'ro',
  }
  const writeOnlyBool: EditableTag = {
    ...boolTag,
    id: 'T02.WriteOnly',
    name: '只写开关',
    access: 'wo',
  }
  const stringTag: EditableTag = {
    ...doubleTag,
    id: 'T02.Text',
    name: '文本位',
    dataType: 'string',
    initialValue: null,
    access: 'ro',
  }

  it('edits numeric writeLimits and interlocks via left-table picker without allowWrite checkbox or manual textarea', () => {
    const html = renderToStaticMarkup(
      <TagSignalDetail
        {...{
          ...formProps(rwNumeric),
          tags: [rwNumeric, readableBool, writeOnlyBool, stringTag],
          interlockPicker: {
            active: false,
            selectedIds: ['T02.PressureOk'],
            onStart: vi.fn(),
            onRemove: vi.fn(),
            onStop: vi.fn(),
          },
        }}
      />,
    )
    expect(html).toContain('受控写入策略')
    expect(html).toContain('aria-label="受控写入策略说明"')
    expect(html).not.toContain('允许真机控制写入')
    expect(html).not.toContain('aria-label="允许真机控制写入"')
    expect(html).not.toContain('aria-label="联锁点位输入"')
    expect(html).not.toContain('aria-label="添加联锁点位"')
    expect(html).toContain('从左侧列表选择')
    expect(html).toContain('联锁规则：任一联锁点位为 true 或通信异常时禁止写入；全部为 false 且正常时才允许写入。')
    expect(html).toContain('最小写入值')
    expect(html).toContain('最大写入值')
    expect(html).toContain('步长')
    expect(html).toContain('class="hmi-input hmi-input--num" aria-label="最小写入值"')
    expect(html).toContain('value="-5"')
    expect(html).toContain('value="250"')
    expect(html).toContain('value="0.5"')
    expect(html).toContain('aria-label="联锁点位列表"')
    expect(html).toContain('T02.PressureOk')
  })

  it('hides write policy section completely for a clean ro tag', () => {
    const html = detail()
    expect(html).not.toContain('受控写入策略')
    expect(html).not.toContain('当前为只读测点')
    expect(html).not.toContain('允许真机控制写入')
    expect(html).not.toContain('清除写入策略')
  })

  it('warns on legacy ro write policy and hides section once cleared', () => {
    const legacy: EditableTag = {
      ...tempTag,
      access: 'ro',
      allowWrite: true,
      writeLimits: { min: 0, max: 100 },
      interlocks: ['T02.PressureOk'],
    }
    const renderer = createHookRenderer()
    const props = { ...formProps(legacy), tags: [legacy, boolTag] }
    const draw = () => renderer.render(() => TagSignalDetail(props))
    try {
      let html = renderToStaticMarkup(draw())
      expect(html).toContain('受控写入策略')
      expect(html).toContain('当前为只读测点')
      expect(html).toContain('遗留了受控写入配置')
      expect(html).toContain('写入限幅')
      expect(html).toContain('联锁 1 项')
      expect(html).not.toContain('allowWrite 已开启')
      expect(html).toContain('清除写入策略')
      expect(html).not.toContain('aria-label="允许真机控制写入"')

      const clear = findElement<{ onClick: () => void }>(draw(), (element) =>
        element.type === 'button' && [element.props.children].flat().join('') === '清除写入策略')!
      clear.props.onClick()
      html = renderToStaticMarkup(draw())
      expect(html).not.toContain('受控写入策略')
      expect(html).not.toContain('清除写入策略')
      expect(html).not.toContain('遗留了受控写入配置')
    } finally {
      renderer.unmount()
    }
  })

  it('syncs picked interlocks from left-table bridge and supports removing legacy invalid gates', () => {
    const target: EditableTag = { ...rwNumeric, interlocks: ['T02.WriteOnly'] }
    const renderer = createHookRenderer()
    const onStart = vi.fn()
    const onRemove = vi.fn()
    const onStop = vi.fn()
    const props: TagSignalDetailProps = {
      ...formProps(target),
      tags: [target, readableBool, writeOnlyBool],
      interlockPicker: { active: false, selectedIds: [], onStart, onRemove, onStop },
    }
    const draw = () => renderer.render(() => TagSignalDetail(props))
    try {
      // 遗留只写点位作为联锁时给出报错且允许直接移除
      let html = renderToStaticMarkup(draw())
      expect(html).toContain('必须是可读取的布尔信号')
      const removeLegacy = findElement<{ onClick: () => void }>(draw(), (element) =>
        element.type === 'button' && element.props['aria-label'] === '移除联锁 T02.WriteOnly')!
      removeLegacy.props.onClick()
      html = renderToStaticMarkup(draw())
      expect(html).toContain('未配置联锁点位')

      // 点击「从左侧列表选择」触发左侧选择模式
      const startBtn = findElement<{ onClick: () => void }>(draw(), (element) =>
        element.type === 'button' && [element.props.children].flat().join('') === '从左侧列表选择')!
      startBtn.props.onClick()
      expect(onStart).toHaveBeenCalledWith([])

      // 左侧选中 T02.BlockOk 后同步到表单草稿并可正常应用
      props.interlockPicker = { active: true, selectedIds: ['T02.BlockOk'], onStart, onRemove, onStop }
      html = renderToStaticMarkup(draw())
      expect(html).toContain('完成选择')
      expect(html).toContain('T02.BlockOk')
      expect(html).toContain('闭锁正常')

      const apply = findElement<{ onClick: () => void }>(draw(), (element) =>
        element.type === 'button' && [element.props.children].flat().join('') === '应用修改')!
      apply.props.onClick()
      expect(onStop).toHaveBeenCalled()
      expect(props.onApply).toHaveBeenCalledWith({ interlocks: ['T02.BlockOk'] })
    } finally {
      renderer.unmount()
    }
  })

  it('shows non-blocking hint when live numeric rw tag is missing min/max limits', () => {
    const target: EditableTag = {
      ...adsTag,
      dataType: 'float64',
      access: 'rw',
      writeLimits: undefined,
    }
    const html = renderToStaticMarkup(<TagSignalDetail {...formProps(target)} />)
    expect(html).toContain('真机写入数值变量前，需填写最小写入值和最大写入值。')
    expect(html).not.toContain('允许真机控制写入')
  })

  it('shows a clear action for legacy writeLimits on non-numeric signals', () => {
    const boolWithLimits: EditableTag = {
      ...boolTag,
      access: 'rw',
      writeLimits: { min: 0, max: 1 },
    }
    const renderer = createHookRenderer()
    const props = { ...formProps(boolWithLimits), tags: [boolWithLimits] }
    const draw = () => renderer.render(() => TagSignalDetail(props))
    try {
      let html = renderToStaticMarkup(draw())
      expect(html).toContain('仅数值信号可以设置写入范围')
      expect(html).toContain('清除写入限幅')
      const clear = findElement<{ onClick: () => void }>(draw(), (element) =>
        element.type === 'button' && [element.props.children].flat().join('') === '清除写入限幅')!
      clear.props.onClick()
      html = renderToStaticMarkup(draw())
      expect(html).not.toContain('仅数值信号可以设置写入范围')
      expect(html).not.toContain('清除写入限幅')
    } finally {
      renderer.unmount()
    }
  })

  it.each(['bool', 'string'] as const)(
    'keeps clearing invalid writeLimits text after switching to %s',
    (targetType) => {
      const numericRw: EditableTag = {
        ...tempTag,
        access: 'rw',
        allowWrite: false,
        initialValue: null,
        address: { s7: { spec: 'DB1.DBW6' } },
        alarm: undefined,
        history: undefined,
      }
      const renderer = createHookRenderer()
      const props = { ...formProps(numericRw), tags: [numericRw, boolTag] }
      const draw = () => renderer.render(() => TagSignalDetail(props))
      try {
        expect(renderToStaticMarkup(draw())).toContain('aria-label="最小写入值"')
        const min = findElement<{ onChange: (event: unknown) => void }>(draw(), (element) =>
          element.type === 'input' && element.props['aria-label'] === '最小写入值')!
        min.props.onChange({ target: { value: 'abc' } })
        expect(renderToStaticMarkup(draw())).toContain('最小写入值需填写有效数字')

        const type = findElement<{ onChange: (event: unknown) => void }>(draw(), (element) =>
          element.type === 'select' && element.props['aria-label'] === '画面数据类型')!
        type.props.onChange({ target: { value: targetType } })
        let html = renderToStaticMarkup(draw())
        expect(html).not.toContain('aria-label="最小写入值"')
        expect(html).toContain('最小写入值需填写有效数字')
        expect(html).toContain('清除写入限幅')

        const clear = findElement<{ onClick: () => void }>(draw(), (element) =>
          element.type === 'button' && [element.props.children].flat().join('') === '清除写入限幅')!
        clear.props.onClick()
        html = renderToStaticMarkup(draw())
        expect(html).not.toContain('清除写入限幅')
        expect(html).not.toContain('最小写入值需填写有效数字')
        expect(html).not.toContain('仅数值信号可以设置写入范围')
      } finally {
        renderer.unmount()
      }
    },
  )
})

describe('Phase 10 Modbus 寄存器按位解析编辑', () => {
  const regBoolTag: EditableTag = {
    ...boolTag,
    id: 'MB.AlarmBit0',
    name: '状态字位 0',
    deviceId: 'meter-mb-1',
    access: 'ro',
    address: {
      modbus: { area: 'inputRegister', offset: 32768, rawType: 'uint16', byteOrder: 'ABCD', bitOffset: 0 },
    },
  }

  it('shows bitOffset field with LSB/read-only guidance only for Modbus register bool or non-empty bitOffset', () => {
    const html = renderToStaticMarkup(<TagSignalDetail {...formProps(regBoolTag)} />)
    expect(html).toContain('位偏移（0–15）')
    expect(html).toContain('class="hmi-input hmi-input--num" aria-label="Modbus 位偏移"')
    expect(html).toContain('placeholder="0–15，留空为整字"')
    expect(html).toContain('LSB=0，对齐 WORD.0..15；仅限只读。')
    expect(html).toContain('默认 16 位字（uint16）')
    expect(html).toContain('占用地址 32768.bit0')

    // 数值整字点且未设 bitOffset 时不显示位偏移输入
    expect(detail(tempTag, 'meter-mb-1')).not.toContain('aria-label="Modbus 位偏移"')
    // 线圈位区不显示位偏移输入
    expect(detail(boolTag, 'meter-mb-1')).not.toContain('aria-label="Modbus 位偏移"')
  })

  it('validates bitOffset range, overlap matrix, read-only guard and applies edited bitOffset', () => {
    const peerBit3: EditableTag = {
      ...regBoolTag,
      id: 'MB.AlarmBit3',
      name: '状态字位 3',
      address: {
        modbus: { area: 'inputRegister', offset: 32768, rawType: 'uint16', byteOrder: 'ABCD', bitOffset: 3 },
      },
    }
    const wordTag: EditableTag = {
      ...tempTag,
      id: 'MB.StatusWord',
      name: '整字占用',
      deviceId: 'meter-mb-1',
      dataType: 'uint16',
      address: {
        modbus: { area: 'inputRegister', offset: 32769, rawType: 'uint16', byteOrder: 'ABCD' },
      },
    }
    const renderer = createHookRenderer()
    const applied: TagPatch[] = []
    const props: TagSignalDetailProps = {
      ...formProps(regBoolTag),
      tags: [regBoolTag, peerBit3, wordTag],
      onApply: (patch) => { applied.push(patch) },
    }
    const draw = () => renderer.render(() => TagSignalDetail(props))
    const bitInput = () => findElement<{ value: string; onChange: (event: unknown) => void }>(
      draw(),
      (el) => el.type === 'input' && el.props['aria-label'] === 'Modbus 位偏移',
    )!.props
    try {
      // 同字不同位合法共享，不报重叠
      expect(renderToStaticMarkup(draw())).not.toContain('地址重叠')

      // 越界位号实时报 modbusBitOffset 错误
      bitInput().onChange({ target: { value: '16' } })
      expect(renderToStaticMarkup(draw())).toContain('Modbus 位偏移需在 0–15 之间')

      // 改为与 peerBit3 同位：实时报 32768.bit3 同位重叠（通信地址区内显眼告警 + 输入框冲突高亮）
      bitInput().onChange({ target: { value: '3' } })
      const overlapHtml = renderToStaticMarkup(draw())
      expect(overlapHtml).toContain('占用地址 32768.bit3')
      expect(overlapHtml).toContain('地址冲突（重叠双方均无法采集）')
      expect(overlapHtml).toContain('data-conflict="true"')
      expect(overlapHtml).toContain('地址重叠')
      expect(overlapHtml).toContain('32768.bit3 位重复')

      // 改为合法空闲位 7 并应用
      bitInput().onChange({ target: { value: '7' } })
      expect(renderToStaticMarkup(draw())).toContain('占用地址 32768.bit7')
      expect(renderToStaticMarkup(draw())).not.toContain('地址重叠')
      const applyBtn = findElement<{ onClick: () => void }>(
        draw(),
        (el) => el.type === 'button' && [el.props.children].flat().join('') === '应用修改',
      )!.props
      applyBtn.onClick()
      expect(applied).toEqual([{ address: { modbus: { bitOffset: 7 } } }])
    } finally {
      renderer.unmount()
    }
  })

  it('offers one-click clear for stale bitOffset when switched to coil area', () => {
    const renderer = createHookRenderer()
    const props = formProps(regBoolTag)
    const draw = () => renderer.render(() => TagSignalDetail(props))
    try {
      const areaSelect = findElement<{ onChange: (event: unknown) => void }>(
        draw(),
        (el) => el.type === 'select' && el.props.value === 'inputRegister',
      )!.props
      areaSelect.onChange({ target: { value: 'coil' } })
      const html = renderToStaticMarkup(draw())
      expect(html).toContain('寄存器位偏移只能用于保持寄存器或输入寄存器')
      expect(html).toContain('清除位偏移')
      const clearBtn = findElement<{ onClick: () => void }>(
        draw(),
        (el) => el.type === 'button' && [el.props.children].flat().join('') === '清除位偏移',
      )!.props
      clearBtn.onClick()
      expect(renderToStaticMarkup(draw())).not.toContain('清除位偏移')
    } finally {
      renderer.unmount()
    }
  })

  it('hides initialQuality selector and hides modbus writeFunc when non-writable, offering one-click clear for stale writeFunc', () => {
    const regBoolHtml = renderToStaticMarkup(<TagSignalDetail {...formProps(regBoolTag)} />)
    // 初始质量已从界面移除
    expect(regBoolHtml).not.toContain('初始质量')

    // 只读点、输入寄存器、按位点均不显示写入功能码下拉框
    expect(regBoolHtml).not.toContain('aria-label="写入功能码"')
    const roHolding = detail({
      ...tempTag, deviceId: 'meter-mb-1', access: 'ro',
      address: { modbus: { area: 'holdingRegister', offset: 10, rawType: 'uint16', byteOrder: 'ABCD' } },
    }, 'meter-mb-1')
    expect(roHolding).not.toContain('aria-label="写入功能码"')
    // 只读点仍可选全部 4 个 Modbus 区域
    expect(roHolding).toContain('value="coil"')
    expect(roHolding).toContain('value="discreteInput"')
    expect(roHolding).toContain('value="holdingRegister"')
    expect(roHolding).toContain('value="inputRegister"')

    const rwInputReg = detail({
      ...tempTag, deviceId: 'meter-mb-1', access: 'rw',
      address: { modbus: { area: 'inputRegister', offset: 10, rawType: 'uint16', byteOrder: 'ABCD' } },
    }, 'meter-mb-1')
    expect(rwInputReg).not.toContain('aria-label="写入功能码"')
    // 读写点遗留输入寄存器时，保留冲突标记选项并立即提示区域错误，且隐藏离散输入
    expect(rwInputReg).toContain('（只读区，与当前权限冲突）')
    expect(rwInputReg).toContain('离散输入和输入寄存器为 Modbus 只读区')
    expect(rwInputReg).not.toContain('value="discreteInput"')

    // 读写 + 保持寄存器仅显示 FC06/FC16，且 Modbus 区域隐藏只读区
    const rwHolding = detail({
      ...tempTag, deviceId: 'meter-mb-1', access: 'rw',
      address: { modbus: { area: 'holdingRegister', offset: 10, rawType: 'uint16', byteOrder: 'ABCD' } },
    }, 'meter-mb-1')
    expect(rwHolding).toContain('aria-label="写入功能码"')
    expect(rwHolding).toContain('value="fc06"')
    expect(rwHolding).toContain('value="fc16"')
    expect(rwHolding).not.toContain('value="fc05"')
    expect(rwHolding).not.toContain('value="discreteInput"')
    expect(rwHolding).not.toContain('value="inputRegister"')

    const rwCoil = detail({
      ...boolTag, deviceId: 'meter-mb-1', access: 'rw',
      address: { modbus: { area: 'coil', offset: 10 } },
    }, 'meter-mb-1')
    expect(rwCoil).toContain('aria-label="写入功能码"')
    expect(rwCoil).toContain('value="fc05"')
    expect(rwCoil).not.toContain('value="fc06"')

    // 遗留只读点带写入功能码时，隐藏下拉框并提供一键「清除写入功能码」
    const staleWriteTag: EditableTag = {
      ...tempTag, deviceId: 'meter-mb-1', access: 'ro',
      address: { modbus: { area: 'holdingRegister', offset: 10, rawType: 'uint16', byteOrder: 'ABCD', writeFunc: 'fc06' } },
    }
    const renderer = createHookRenderer()
    const props = formProps(staleWriteTag)
    const draw = () => renderer.render(() => TagSignalDetail(props))
    try {
      const staleHtml = renderToStaticMarkup(draw())
      expect(staleHtml).not.toContain('aria-label="写入功能码"')
      expect(staleHtml).toContain('清除写入功能码')
      const clearBtn = findElement<{ onClick: () => void }>(
        draw(),
        (el) => el.type === 'button' && [el.props.children].flat().join('') === '清除写入功能码',
      )!.props
      clearBtn.onClick()
      expect(renderToStaticMarkup(draw())).not.toContain('清除写入功能码')
    } finally {
      renderer.unmount()
    }
  })
})

describe('Phase 12 写入角色与许可条件界面', () => {
  const rwTag: EditableTag = {
    ...tempTag,
    id: 'T02.Temp1',
    access: 'rw',
    allowWrite: true,
    writeLimits: { min: 0, max: 100 },
    minWriteRole: 'admin',
    permissives: [' T02.Permit '],
    interlocks: ['T02.Gate'],
  }
  const permit: EditableTag = { ...boolTag, id: ' T02.Permit ', name: '远方允许', access: 'ro' }
  const freePermit: EditableTag = { ...boolTag, id: ' T02.Free ', name: '自由允许', access: 'ro' }
  const gate: EditableTag = { ...boolTag, id: 'T02.Gate', name: '联锁正常', access: 'ro' }
  const rwBool: EditableTag = { ...boolTag, id: 'T02.RwBool', name: '读写布尔', access: 'rw' }
  const woBool: EditableTag = { ...boolTag, id: 'T02.WoBool', name: '只写布尔', access: 'wo' }
  const roNum: EditableTag = { ...doubleTag, id: 'T02.RoNum', name: '只读数值', access: 'ro' }
  const allTags = [rwTag, permit, freePermit, gate, rwBool, woBool, roNum]

  it('renders role select, searchable read-only bool permissive picker and exact selected IDs', () => {
    const props = { ...formProps(rwTag), tags: allTags }
    props.devices = props.devices.map((device) => device.id === 'sim-1' ? { ...device, enabled: false } : device)
    const html = renderToStaticMarkup(<TagSignalDetail {...props} />)
    expect(html).toContain('aria-label="最低操作角色"')
    expect(html).toContain('<option value="operator">操作员</option>')
    expect(html).toContain('<option value="engineer">工程师</option>')
    expect(html).toContain('<option value="admin" selected="">管理员</option>')
    expect(html).toContain('aria-label="添加许可条件"')
    expect(html).toContain('aria-label="搜索许可条件"')
    expect(html).toContain('全部为真才允许操作。信号未知时禁止操作。')
    expect(html).toContain('aria-label="许可条件列表"')
    expect(html).toContain('> T02.Permit <')
    expect(html).toContain('aria-label="移除许可条件  T02.Permit "')
    expect(html).toContain('>联锁规则：任一联锁点位为 true 或通信异常时禁止写入；全部为 false 且正常时才允许写入。')
    // 停用数据源后只在当前工程其它只读布尔中搜索，仍显示名称和原编号。
    expect(html).toContain('value=" T02.Free "')
    expect(html).toContain('自由允许 ·  T02.Free ')
    for (const excluded of ['T02.RwBool', 'T02.WoBool', 'T02.RoNum', 'T02.Temp1', 'T02.Gate', ' T02.Permit ']) {
      expect(html).not.toContain(`<option value="${excluded}">`)
    }
  })

  it('adds/removes multiple permissives, filters by search and applies role plus exact IDs', () => {
    const target: EditableTag = {
      ...rwTag,
      minWriteRole: 'operator',
      permissives: [],
      interlocks: [],
      writeLimits: { min: 0, max: 100 },
    }
    const applied: TagPatch[] = []
    const props: TagSignalDetailProps = {
      ...formProps(target),
      tags: [target, permit, freePermit, gate, rwBool, woBool, roNum],
      onApply: (patch) => { applied.push(patch) },
    }
    const renderer = createHookRenderer()
    const draw = () => renderer.render(() => TagSignalDetail(props))
    const input = (ariaLabel: string) => findElement<{
      value: string; onChange: (event: unknown) => void
    }>(draw(), (element) => element.type === 'input' && element.props['aria-label'] === ariaLabel)!.props
    const select = (ariaLabel: string) => findElement<{
      value: string; disabled?: boolean; onChange: (event: unknown) => void
    }>(draw(), (element) => element.type === 'select' && element.props['aria-label'] === ariaLabel)!.props
    try {
      input('搜索许可条件').onChange({ target: { value: '自由' } })
      let html = renderToStaticMarkup(draw())
      expect(html).toContain('value=" T02.Free "')
      expect(html).not.toContain('value=" T02.Permit "')
      expect(html).not.toContain('value="T02.Gate"')
      input('搜索许可条件').onChange({ target: { value: '无此变量' } })
      expect(renderToStaticMarkup(draw())).toContain('无匹配项')
      input('搜索许可条件').onChange({ target: { value: '' } })

      select('添加许可条件').onChange({ target: { value: ' T02.Permit ' } })
      select('添加许可条件').onChange({ target: { value: ' T02.Free ' } })
      html = renderToStaticMarkup(draw())
      expect(html).toContain('aria-label="移除许可条件  T02.Permit "')
      expect(html).toContain('aria-label="移除许可条件  T02.Free "')
      expect(html).toContain('2 项')
      expect(html).not.toContain('<option value=" T02.Permit ">')

      findElement<{ onClick: () => void }>(draw(), (element) =>
        element.type === 'button' && element.props['aria-label'] === '移除许可条件  T02.Permit ',
      )!.props.onClick()
      html = renderToStaticMarkup(draw())
      expect(html).not.toContain('aria-label="移除许可条件  T02.Permit "')
      expect(html).toContain('aria-label="移除许可条件  T02.Free "')

      select('最低操作角色').onChange({ target: { value: 'engineer' } })
      const apply = findElement<{ disabled?: boolean; onClick: () => void }>(draw(), (element) =>
        element.type === 'button' && [element.props.children].flat().join('') === '应用修改',
      )!.props
      expect(apply.disabled).toBe(false)
      apply.onClick()
      expect(applied).toEqual([{ minWriteRole: 'engineer', permissives: [' T02.Free '] }])
    } finally {
      renderer.unmount()
    }
  })

  it('applies role changes and left-table selections without truncating exact interlock IDs', () => {
    const gateSpecial: EditableTag = { ...boolTag, id: ' T02.A,B; C ', name: '特殊联锁', access: 'ro' }
    const target: EditableTag = {
      ...rwTag,
      minWriteRole: 'operator',
      permissives: [],
      interlocks: [' T02.A,B; C '],
    }
    const applied: TagPatch[] = []
    const props: TagSignalDetailProps = {
      ...formProps(target),
      tags: [target, gateSpecial, freePermit],
      onApply: (patch) => { applied.push(patch) },
    }
    const renderer = createHookRenderer()
    const draw = () => renderer.render(() => TagSignalDetail(props))
    try {
      findElement<{ value: string; onChange: (event: unknown) => void }>(draw(), (element) =>
        element.type === 'select' && element.props['aria-label'] === '最低操作角色',
      )!.props.onChange({ target: { value: 'admin' } })
      findElement<{ disabled?: boolean; onClick: () => void }>(draw(), (element) =>
        element.type === 'button' && [element.props.children].flat().join('') === '应用修改',
      )!.props.onClick()
      expect(applied).toEqual([{ minWriteRole: 'admin' }])
    } finally {
      renderer.unmount()
    }

    const picked: TagPatch[] = []
    const pickerProps: TagSignalDetailProps = {
      ...formProps(target),
      tags: [target, gateSpecial, freePermit],
      interlockPicker: {
        active: true,
        selectedIds: [' T02.A,B; C ', ' T02.Free '],
        onStart: vi.fn(),
        onRemove: vi.fn(),
        onStop: vi.fn(),
      },
      onApply: (patch) => { picked.push(patch) },
    }
    const pickerRenderer = createHookRenderer()
    const drawPicked = () => pickerRenderer.render(() => TagSignalDetail(pickerProps))
    try {
      expect(renderToStaticMarkup(drawPicked())).toContain(' T02.Free ')
      findElement<{ disabled?: boolean; onClick: () => void }>(drawPicked(), (element) =>
        element.type === 'button' && [element.props.children].flat().join('') === '应用修改',
      )!.props.onClick()
      expect(picked).toEqual([{ interlocks: [' T02.A,B; C ', ' T02.Free '] }])
    } finally {
      pickerRenderer.unmount()
    }
  })

  it('shows explicit legacy role/permissive warnings on ro tags and clears all restrictions', () => {
    const legacy: EditableTag = {
      ...tempTag,
      id: 'T02.Temp1',
      access: 'ro',
      allowWrite: true,
      writeLimits: { min: 0, max: 100 },
      minWriteRole: 'engineer',
      permissives: [' T02.Free '],
      interlocks: ['T02.Gate'],
    }
    const applied: TagPatch[] = []
    const props: TagSignalDetailProps = {
      ...formProps(legacy),
      tags: [legacy, freePermit, gate],
      onApply: (patch) => { applied.push(patch) },
    }
    const renderer = createHookRenderer()
    const draw = () => renderer.render(() => TagSignalDetail(props))
    try {
      let html = renderToStaticMarkup(draw())
      expect(html).toContain('受控写入策略')
      expect(html).toContain('当前为只读测点')
      expect(html).toContain('遗留了受控写入配置')
      expect(html).toContain('最低操作角色（工程师）')
      expect(html).toContain('许可条件 1 项')
      expect(html).toContain('联锁 1 项')
      expect(html).toContain('清除写入策略')
      expect(html).not.toContain('aria-label="最低操作角色"')
      expect(html).not.toContain('aria-label="添加许可条件"')

      findElement<{ onClick: () => void }>(draw(), (element) =>
        element.type === 'button' && [element.props.children].flat().join('') === '清除写入策略',
      )!.props.onClick()
      html = renderToStaticMarkup(draw())
      expect(html).not.toContain('受控写入策略')
      expect(html).not.toContain('清除写入策略')
      expect(html).not.toContain('最低操作角色（工程师）')

      findElement<{ disabled?: boolean; onClick: () => void }>(draw(), (element) =>
        element.type === 'button' && [element.props.children].flat().join('') === '应用修改',
      )!.props.onClick()
      expect(applied).toEqual([{
        allowWrite: null,
        writeLimits: null,
        minWriteRole: null,
        permissives: null,
        interlocks: null,
      }])
    } finally {
      renderer.unmount()
    }
  })

  it('keeps restricted role and permissives when copying via TagCreateForm', () => {
    const source: EditableTag = {
      ...rwTag,
      allowWrite: true,
      permissives: [' T02.Permit ', 'T02.A,B; C'],
    }
    const created: EditableTag[] = []
    const props: TagCreateFormProps = {
      mode: 'copy',
      source,
      devices: editableDevices(),
      existingIds: [source.id],
      defaultDeviceId: 'sim-1',
      busy: false,
      onCancel: vi.fn(),
      onBack: vi.fn(),
      onCreate: (tag) => { created.push(tag) },
    }
    const renderer = createHookRenderer()
    const draw = () => renderer.render(() => TagCreateForm(props))
    try {
      findElement<{ disabled?: boolean; onClick: () => void }>(draw(), (element) =>
        element.type === 'button' && [element.props.children].flat().join('') === '创建副本',
      )!.props.onClick()
      expect(created).toHaveLength(1)
      expect(created[0]).toMatchObject({
        id: 'T02.Temp1.copy',
        access: 'rw',
        writeLimits: { min: 0, max: 100 },
        minWriteRole: 'admin',
        permissives: [' T02.Permit ', 'T02.A,B; C'],
        interlocks: ['T02.Gate'],
      })
      expect(created[0]).not.toHaveProperty('allowWrite')
    } finally {
      renderer.unmount()
    }
  })
})

describe('alarm delay wording', () => {
  it('explains how long the condition must last before alarming and keeps delaySec storage', () => {
    const applied: TagPatch[] = []
    const props: TagSignalDetailProps = {
      ...formProps({ ...tempTag, deviceId: 'meter-mb-1' }),
      onApply: (patch) => { applied.push(patch) },
    }
    const html = renderToStaticMarkup(<TagSignalDetail {...props} />)
    expect(html).toContain('条件持续多久才报警')
    expect(html).toContain('aria-label="条件持续多久才报警（秒）"')
    expect(html).toContain('例如填 3，条件连续满足 3 秒才报警。填 0 或留空则立即报警。')
    expect(html).toMatch(/条件持续多久才报警[\s\S]*?<span>秒<\/span>/)
    expect(html).toContain('value="5"')
    expect(html).not.toMatch(/>延时</)

    const renderer = createHookRenderer()
    const draw = () => renderer.render(() => TagSignalDetail(props))
    try {
      const input = findElement<{ value: string; onChange: (event: unknown) => void }>(
        draw(),
        (element) => element.type === 'input' && element.props['aria-label'] === '条件持续多久才报警（秒）',
      )!.props
      expect(input.value).toBe('5')
      input.onChange({ target: { value: '8' } })
      findElement<{ disabled?: boolean; onClick: () => void }>(draw(), (element) =>
        element.type === 'button' && [element.props.children].flat().join('') === '应用修改',
      )!.props.onClick()
      expect(applied).toEqual([{ alarm: { delaySec: 8 } }])
    } finally {
      renderer.unmount()
    }
  })
})

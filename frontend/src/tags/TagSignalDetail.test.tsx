import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { ReactElement } from 'react'
import type { EditableDevice, EditableTag, TagPatch } from './tagDraft'
import { boolTag, doubleTag, draftScreen, editableDevices, editableTags, runtimeValues, tempTag } from './tagFixtures'
import { TagCreateForm, TagSignalDetail } from './TagSignalDetail'
import type { TagSignalDetailProps } from './TagSignalDetail'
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
    expect(html).toContain('<option value="true" selected="">合（true）</option>')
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

  it('edits allowWrite, numeric writeLimits and readable bool interlock candidates', () => {
    const html = renderToStaticMarkup(
      <TagSignalDetail
        {...{
          ...formProps(rwNumeric),
          tags: [rwNumeric, readableBool, writeOnlyBool, stringTag],
        }}
      />,
    )
    expect(html).toContain('受控写入策略')
    expect(html).toContain('aria-label="受控写入策略说明"')
    expect(html).toContain('允许真机控制写入')
    expect(html).toContain('最小写入值')
    expect(html).toContain('最大写入值')
    expect(html).toContain('步长')
    expect(html).toContain('class="hmi-input hmi-input--num" aria-label="最小写入值"')
    expect(html).toContain('value="-5"')
    expect(html).toContain('value="250"')
    expect(html).toContain('value="0.5"')
    expect(html).toContain('aria-label="允许真机控制写入"')
    expect(html).not.toContain('允许真机控制写入（allowWrite）')
    expect(html).not.toContain('须同时开启服务端启动开关 HMI_ALLOW_LIVE_CONTROL 方可生效')
    expect(html).not.toContain('从最小值起算；留空表示不限制步长。')
    expect(html).not.toContain('写入前所有联锁均须为 false；仅可选用可读取的布尔点位，且不能引用自身。')
    expect(html).not.toMatch(/<option value="T02\.Temp1"/)
    expect(html).not.toContain('value="T02.WriteOnly"')
    expect(html).not.toContain('value="T02.Text"')
    expect(html).toContain('<option value="T02.BlockOk">T02.BlockOk · 闭锁正常</option>')
    expect(html).toContain('aria-label="联锁点位列表"')
    expect(html).toContain('T02.PressureOk')
    expect(html).not.toContain('授权写入须具备写权限')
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
      expect(html).toContain('allowWrite 已开启')
      expect(html).toContain('清除写入策略')
      expect(html).toContain('授权写入须具备写权限')
      expect(html).not.toContain('aria-label="允许真机控制写入"')

      const clear = findElement<{ onClick: () => void }>(draw(), (element) =>
        element.type === 'button' && [element.props.children].flat().join('') === '清除写入策略')!
      clear.props.onClick()
      html = renderToStaticMarkup(draw())
      expect(html).not.toContain('受控写入策略')
      expect(html).not.toContain('清除写入策略')
      expect(html).not.toContain('遗留了受控写入配置')
      expect(html).not.toContain('授权写入须具备写权限')
    } finally {
      renderer.unmount()
    }
  })

  it('adds and removes interlock IDs from candidates and blocks self or unreadable gates', () => {
    const target: EditableTag = { ...rwNumeric, interlocks: undefined }
    const renderer = createHookRenderer()
    const props = {
      ...formProps(target),
      tags: [target, readableBool, writeOnlyBool],
    }
    const draw = () => renderer.render(() => TagSignalDetail(props))
    try {
      const select = findElement<{ onChange: (event: unknown) => void }>(draw(), (element) =>
        element.type === 'select' && element.props['aria-label'] === '添加联锁点位')!
      select.props.onChange({ target: { value: 'T02.BlockOk' } })
      let html = renderToStaticMarkup(draw())
      expect(html).toContain('T02.BlockOk')
      expect(html).not.toContain('value="T02.BlockOk"')

      const textarea = findElement<{ onChange: (event: unknown) => void }>(draw(), (element) =>
        element.type === 'textarea' && element.props['aria-label'] === '联锁点位输入')!
      textarea.props.onChange({ target: { value: 'T02.Temp1\nT02.BlockOk' } })
      html = renderToStaticMarkup(draw())
      expect(html).toContain('不能用自身')
      const applyBlocked = findElement<{ onClick: () => void }>(draw(), (element) =>
        element.type === 'button' && [element.props.children].flat().join('') === '应用修改')!
      applyBlocked.props.onClick()
      expect(props.onApply).not.toHaveBeenCalled()

      textarea.props.onChange({ target: { value: 'T02.WriteOnly' } })
      html = renderToStaticMarkup(draw())
      expect(html).toContain('必须是可读取的布尔信号')

      textarea.props.onChange({ target: { value: 'T02.BlockOk, T02.Temp1' } })
      const remove = findElement<{ onClick: () => void }>(draw(), (element) =>
        element.type === 'button' && element.props['aria-label'] === '移除联锁 T02.BlockOk')!
      remove.props.onClick()
      html = renderToStaticMarkup(draw())
      expect(html).not.toContain('移除联锁 T02.BlockOk')

      textarea.props.onChange({ target: { value: 'T02.BlockOk' } })
      const apply = findElement<{ onClick: () => void }>(draw(), (element) =>
        element.type === 'button' && [element.props.children].flat().join('') === '应用修改')!
      apply.props.onClick()
      expect(props.onApply).toHaveBeenCalledWith({ interlocks: ['T02.BlockOk'] })
    } finally {
      renderer.unmount()
    }
  })

  it('shows allowWrite policy errors and blocks apply when numeric limits are missing', () => {
    const target: EditableTag = { ...tempTag, access: 'rw', allowWrite: false }
    const renderer = createHookRenderer()
    const props = { ...formProps(target), tags: [target, boolTag] }
    const draw = () => renderer.render(() => TagSignalDetail(props))
    try {
      const checkbox = findElement<{ onChange: (event: unknown) => void }>(draw(), (element) =>
        element.type === 'input' && element.props['aria-label'] === '允许真机控制写入')!
      checkbox.props.onChange({ target: { checked: true } })
      let html = renderToStaticMarkup(draw())
      expect(html).toContain('授权写入须具备写权限')
      const apply = findElement<{ onClick: () => void }>(draw(), (element) =>
        element.type === 'button' && [element.props.children].flat().join('') === '应用修改')!
      apply.props.onClick()
      expect(props.onApply).not.toHaveBeenCalled()
      html = renderToStaticMarkup(draw())
      expect(html).toContain('授权写入须具备写权限')
    } finally {
      renderer.unmount()
    }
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

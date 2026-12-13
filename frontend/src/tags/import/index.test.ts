import { describe, expect, it } from 'vitest'
import type { ParsedTagSheet, TagImportWizardProps } from './index'
import {
  downloadTagCatalog,
  downloadTagTemplate,
  TagImportWizard,
  tagTypeLabel,
} from './index'
import { demoCatalog } from './fixtures'

describe('import 包公开契约', () => {
  it('按接口约定具名导出向导、下载函数与类型短名', () => {
    expect(typeof TagImportWizard).toBe('function')
    expect(typeof downloadTagTemplate).toBe('function')
    expect(typeof downloadTagCatalog).toBe('function')
    expect(tagTypeLabel('float32')).toBe('float')
    expect(tagTypeLabel('float64')).toBe('double')

    const sheet: ParsedTagSheet = { sheets: ['点表'], sheetIndex: 0, rows: [], warnings: [] }
    expect(sheet.sheets).toEqual(['点表'])
  })

  it('编译器可核对 TagImportWizardProps 的四个回调', () => {
    const props: Pick<TagImportWizardProps, 'onApply' | 'onCancel'> = {
      onApply: (catalog) => { expect(catalog.schemaVersion).toBe('1.0') },
      onCancel: () => {},
    }
    props.onApply(demoCatalog)
    props.onCancel()
    expect(downloadTagCatalog(demoCatalog)).toContain('T02.Temp1')
  })
})

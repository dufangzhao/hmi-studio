export type BuiltInThemeId = 'engineering-light' | 'control-dark'
export type DataSourceMode = 'simulator' | 'live'
export type ScreenKind = 'screen' | 'popup'

export interface PopupConfig {
  width?: number
  height?: number
  closeOnBackdrop?: boolean
}

export interface ScreenIndexEntry {
  id: string
  title: string
  file: string
  kind?: ScreenKind
  popup?: PopupConfig
}

export interface EquipmentDefinition {
  id: string
  name: string
  kind: string
  bindings: Record<string, string>
}

export interface EquipmentUse {
  label?: string
  screenId: string
  nodeId: string
  widgetId: string
  equipmentId?: string
  tagBindings: Record<string, string>
}

export interface ProjectBranding {
  title?: string
  subtitle?: string
  logo?: string
  hidePlatformBrand?: boolean
}

export interface ProjectJson {
  equipment?: EquipmentDefinition[]
  schemaVersion: '1.0'
  id: string
  name: string
  branding?: ProjectBranding
  defaultScreen: string
  defaultTheme: string
  dataSourceMode: DataSourceMode
  simulationValues?: Record<string, number | boolean | string>
  screens: ScreenIndexEntry[]
}

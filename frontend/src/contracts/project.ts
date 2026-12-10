export type BuiltInThemeId = 'engineering-light' | 'control-dark'
export type DataSourceMode = 'simulator' | 'live'

export interface ScreenIndexEntry {
  id: string
  title: string
  file: string
}

export interface ProjectJson {
  schemaVersion: '1.0'
  id: string
  name: string
  defaultScreen: string
  defaultTheme: string
  dataSourceMode: DataSourceMode
  screens: ScreenIndexEntry[]
}

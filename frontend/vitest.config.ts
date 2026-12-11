import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    environment: 'node',
    server: {
      deps: {
        // `@antv/x6` 以 ESM 发布但 `main` 指向 CJS 构建：Node 端测试必须内联，
        // 否则真实 `Model`/`History` 无法在无 DOM 环境加载（目录导入解析失败）。
        // 仅影响测试进程的模块加载方式，不改动应用构建产物。
        inline: [/@antv[\\/]x6/],
      },
    },
  },
})

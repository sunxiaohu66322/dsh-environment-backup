import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// base 用相对路径：不论服务挂在 / 还是子路径，资源都能找到
export default defineConfig({
  base: './',
  plugins: [react()],
  build: { outDir: 'dist', emptyOutDir: true },
})

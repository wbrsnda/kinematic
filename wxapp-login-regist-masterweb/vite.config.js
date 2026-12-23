import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

export default defineConfig({
  plugins: [vue()],
  server: {
    host: '0.0.0.0',
    port: 5173,
    proxy: {
      '/proxy-api': {
        target: 'http://111.231.101.232:8080',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/proxy-api/, ''),
      },
      '/proxy-face': {
        target: 'http://111.231.101.232:9000',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/proxy-face/, ''),
      },
    },
  },
})

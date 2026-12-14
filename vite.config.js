import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { VitePWA } from 'vite-plugin-pwa'

export default defineConfig({
  plugins: [react(), tailwindcss(), VitePWA({
    registerType: 'autoUpdate',
    includeAssets: ['favicon.svg'],
    manifest: {
      name: 'LMS — Library Management System', short_name: 'LMS',
      description: 'A simple, thoughtful library management workspace.', theme_color: '#f6f7f4', background_color: '#f6f7f4', display: 'standalone',
      icons: [{ src: '/icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any maskable' }]
    }
  })],
  server: { proxy: { '/api': 'http://localhost:3001' } }
})

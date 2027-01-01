import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { copyFileSync } from 'node:fs';
import { fileURLToPath, URL } from 'node:url';

export default defineConfig({
  plugins: [
    react(),
    {
      // Render shows 404.html for unknown addresses. Serving the app there keeps
      // page refreshes working even without a rewrite rule.
      name: 'spa-fallback',
      apply: 'build',
      closeBundle() {
        const dist = fileURLToPath(new URL('./dist', import.meta.url));
        copyFileSync(`${dist}/index.html`, `${dist}/404.html`);
      },
    },
  ],
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  build: {
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks: {
          react: ['react', 'react-dom', 'react-router-dom'],
          supabase: ['@supabase/supabase-js'],
          forms: ['react-hook-form', 'zod', '@hookform/resolvers'],
        },
      },
    },
  },
});

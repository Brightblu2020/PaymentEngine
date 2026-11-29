import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// The API runs on PORT (default 4000). Proxying keeps cookies same-origin in dev.
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: { '/api': { target: `http://localhost:${process.env.API_PORT ?? 4000}`, changeOrigin: true } },
  },
});

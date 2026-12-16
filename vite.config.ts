import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// 화면(5173)에서 /api 로 보내는 요청은 API 서버(8787)로 넘긴다. API 키는 서버만 읽는다.
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: { '/api': 'http://localhost:8787' },
  },
});

import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import compression from 'vite-plugin-compression';

// https://vitejs.dev/config/
// ختم البناء: تاريخ/وقت كل build — يظهر في اشعاراتى لقطع لخبطة النسخ (أي جهاز يعرض ختمه)
// الثواني مضمّنة: نسختان في نفس الدقيقة كانتا تعطيان نفس الختم فلا يكتشف التحديث.
const BUILD_ID = new Date().toISOString().slice(0, 19).replace('T', ' ');
export default defineConfig({
  root: '.',
  define: {
    __BUILD_ID__: JSON.stringify(BUILD_ID),
  },
  plugins: [
    react(),
    {
      // Emits dist/version.json so a running client can detect that the
      // server has been updated (new BUILD_ID) and offer a non-forced reload.
      // Served with no-store by the server; not part of any sync/DB flow.
      name: 'emit-build-version',
      apply: 'build' as const,
      generateBundle() {
        this.emitFile({
          type: 'asset',
          fileName: 'version.json',
          source: JSON.stringify(
            { buildId: BUILD_ID, builtAt: new Date().toISOString() },
            null,
            2
          ),
        });
      },
    },
    compression({
      algorithm: 'gzip',
      ext: '.gz',
      threshold: 10240,
    }),
    compression({
      algorithm: 'brotliCompress',
      ext: '.br',
      threshold: 10240,
    }),
  ],
  server: {
    port: 3000,
    proxy: {
      '/api': {
        target: 'http://localhost:5000',
        changeOrigin: true,
        secure: false,
      },
      '/socket.io': {
        target: 'http://localhost:5000',
        changeOrigin: true,
        secure: false,
        ws: true,
      }
    },
    watch: {
      ignored: [
        '**/setup-replica-set.ps1',
        '**/setup-replica-set.cmd',
        '**/node_modules/**',
        '**/.git/**'
      ]
    }
  },
  optimizeDeps: {
    exclude: ['lucide-react'],
  },
  test: {
    // Only run the project's own tests. The repo contains build outputs,
    // agent worktrees (.kilo) and packaged apps that may contain stale copies.
    include: [
      'src/**/*.{test,spec}.{ts,tsx}',
      'server/**/*.{test,spec}.{js,mjs}',
    ],
    exclude: [
      '**/node_modules/**',
      '**/.kilo/**',
      '**/desktop/**',
      '**/mobile/**',
      '**/dist/**',
      '**/backups/**',
    ],
  },
  build: {
    chunkSizeWarningLimit: 1000,
    cssCodeSplit: true,
    rollupOptions: {
      // درس مستفاد: التقسيم اليدوي للمكتبات (manualChunks) كسر بدء التطبيق
      // (دائرة vendor-react ↔ vendor العام أعطت "useState of undefined").
      // التقسيم التلقائي يدمج الدوائر بأمان. نمنع أي دائرة تمس مدار React.
      onwarn(warning, warn) {
        if (
          warning.code === 'CIRCULAR_DEPENDENCY' &&
          /node_modules[\\/](react|react-dom|react-router-dom|scheduler|react-i18next|i18next|use-sync-external-store)\b/.test(warning.message)
        ) {
          throw new Error(`React-orbit circular dependency blocked: ${warning.message}`);
        }
        warn(warning);
      },
    },
  },
});

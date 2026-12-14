import { defineConfig } from "vite";
import { fileURLToPath } from "node:url";

/**
 * UI 靶场配置（`npm run gallery`）。
 *
 * 唯一职责：把 `@tauri-apps/api` 换成 mock，让 src/main.ts 能在普通浏览器里
 * 用真实 DOM 和真实 CSS 级联渲染出来。正式构建（vite.config.ts）完全不受影响。
 */

const mockCore = fileURLToPath(new URL("./src/dev/gallery/mock-core.ts", import.meta.url));
const mockEvent = fileURLToPath(new URL("./src/dev/gallery/mock-event.ts", import.meta.url));

export default defineConfig({
  clearScreen: false,
  resolve: {
    alias: [
      { find: /^@tauri-apps\/api\/core$/, replacement: mockCore },
      { find: /^@tauri-apps\/api\/event$/, replacement: mockEvent },
    ],
  },
  server: {
    port: 1421,
    strictPort: true,
    watch: {
      ignored: ["**/src-tauri/**"],
    },
  },
});

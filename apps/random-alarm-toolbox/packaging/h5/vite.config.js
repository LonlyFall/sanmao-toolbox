import { defineConfig } from 'vite';
import uni from '@dcloudio/vite-plugin-uni';

export default defineConfig({
  // 打包进 APK 后从 https://appassets.local/ 加载，必须用相对路径
  base: './',
  plugins: [uni()]
});

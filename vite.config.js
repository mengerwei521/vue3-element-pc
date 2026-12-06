import { fileURLToPath, URL } from 'node:url'
import fs from 'fs'
import path from 'path'
import { defineConfig, loadEnv } from 'vite'
import vue from '@vitejs/plugin-vue'
import vueJsx from '@vitejs/plugin-vue-jsx'
import vueDevTools from 'vite-plugin-vue-devtools'
import AutoImport from 'unplugin-auto-import/vite'
import Components from 'unplugin-vue-components/vite'
import { ElementPlusResolver } from 'unplugin-vue-components/resolvers'
//自定义icon插件
import { createSvgIconsPlugin } from 'vite-plugin-svg-icons'
import AdmZip from 'adm-zip' // 👈 改用更稳定的包
import envConfig from './src/env-config'
// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, fileURLToPath(new URL('.', import.meta.url)), '')

  return {
    base: '/',
    plugins: [
      vue(),
      vueJsx(),
      // vueDevTools(),
      AutoImport({
        resolvers: [ElementPlusResolver()],
        // 自动导入 Vue 相关 API（ref, reactive, computed 等），再也不用手动 import 了
        imports: ['vue', 'vue-router', 'pinia', 'vue-i18n'],
        eslintrc: {
          enabled: true,// // 生成 .eslintrc-auto-import.json //自动生成，声明通过自动导入的全局变量
          filepath: './.eslintrc-auto-import.json',
        },
        dts: 'types/eslintrc-auto-import.d.ts',// 自动生成的类型声明文件 [ 因为你是 JS 项目，不需要生成 .d.ts 文件，设为 false 更干净]
      }),
      Components({
        resolvers: [ElementPlusResolver()],
        dts: 'types/components.d.ts',
      }),
      createSvgIconsPlugin({
        iconDirs: [path.resolve(process.cwd(), 'src/SvgIcon/svg')],
        symbolId: '[name]',
      }),
      {
        name: 'vite-clean-and-zip', // 插件名称
        apply: 'build',// 只在构建时应用
        buildStart() {
          // 删除dist目录
          if (fs.existsSync(path.resolve('dist'))) {
            fs.rmSync(path.resolve('dist'), { recursive: true })
          }
        },
        closeBundle() {
          const targetDir = path.resolve(`dist/${env.VITE_NODE_ENV}_dist`)
          const zipPath = path.resolve(`dist/${env.VITE_NODE_ENV}_dist.zip`)

          // 使用 AdmZip 进行同步压缩，绝对不会出现进程提前退出的问题
          const zip = new AdmZip()
          zip.addLocalFolder(targetDir) // 把文件夹内容打进去
          zip.writeZip(zipPath)         // 写入真正的 zip 文件

          console.log(`\n✅ ZIP打包成功: ${zipPath}`)
        },
      },
    ],
    resolve: {
      alias: {
        '@': fileURLToPath(new URL('./src', import.meta.url)),
        _c: fileURLToPath(new URL('./src/components', import.meta.url)),
        _v: fileURLToPath(new URL('./src/views', import.meta.url)),
      },
    },
    css: {
      preprocessorOptions: {
        less: {
          additionalData: `@import "./src/assets/css/public.less";`,
          javascriptEnabled: true,
        },
      },
    },
    build: {
      outDir: `dist/${env.VITE_NODE_ENV}_dist`,
      target: ['es2022', 'edge90', 'chrome90', 'firefox90', 'safari15'],
      minify: 'terser',
      terserOptions: {
        compress: {
          drop_console: true,
        },
      },
      rolldownOptions: {
        output: {
          // 👇 【核心修复】去掉了 ${envConfig.base_url} 前缀，直接放 js 目录 ${envConfig.base_url}/
          entryFileNames: `${envConfig.base_url}/js/[name]-[hash].js`,
          chunkFileNames: `${envConfig.base_url}/js/[name]-[hash].js`,
          assetFileNames: (assetInfo) => {
            const name = assetInfo.name || ''
            const base = envConfig.base_url
            if (name.endsWith('.css')) {
              return `${base}/css/[name]-[hash][extname]`
            }
            if (/\.(png|jpe?g|gif|svg|webp|ico|avif)$/i.test(name)) {
              return `${base}/img/[name]-[hash][extname]`
            }
            if (/\.(woff2?|eot|ttf|otf)$/i.test(name)) {
              return `${base}/fonts/[name]-[hash][extname]`
            }
            return `${base}/assets/[name]-[hash][extname]`
          },
          codeSplitting: {
            groups: [
              {
                name: 'vendor-vue',
                test: /[\\/]node_modules[\\/](@vue|vue|vue-router|pinia)[\\/]/,
                priority: 40,
              },
              {
                name: 'vendor-ui',
                test: /[\\/]node_modules[\\/](element-plus|@element-plus)[\\/]/,
                priority: 30,
              },
              {
                // echarts + zrender 必须在一个 chunk，内部循环多
                name: 'vendor-echarts',
                test: /[\\/]node_modules[\\/](echarts|zrender|vue-echarts)[\\/]/,
                priority: 20,
              },
              // 不写兜底组，剩下的交给 Rolldown 自动安排（或写兜底但绝不加 maxSize）
            ],
          },
        },
      },
    },
    server: {
      host: '0.0.0.0',
      hmr: true, // 默认为 true，表示开启 HMR[reference:2]
      proxy: {
        '^/api': {
          target: env.VITE_HTTP_BASE_URL_API,
          changeOrigin: true,
        },
        '/micro': {
          target: env.VITE_HTTP_BASE_URL_MICRO,
          rewrite: (path) => path.replace(/^\/micro/, ''),
          changeOrigin: true,
        },
      },
    }
  }
})

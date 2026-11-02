<template>
  <el-config-provider :locale="elementLocale">
    <router-view />
  </el-config-provider>
</template>

<script>
//中文包
import zhCn from 'element-plus/es/locale/lang/zh-cn'
//英文包
import en from 'element-plus/es/locale/lang/en'
import { usePublicStore } from '@/stores/modules/public'
export default {
  setup() {
    console.log('App.vue 组件setup执行了')
    const { locale } = useI18n()
    // 根据 vue-i18n 的当前语言，动态计算对应的 Element Plus 语言包
    const ELEMENT_LOCALES = { zh: zhCn, en }
    const elementLocale = computed(() => ELEMENT_LOCALES[locale.value] ?? zhCn)

    const publicStore = usePublicStore()
    onBeforeMount(async () => {
      await publicStore.getConfigInfo()
    })
    return { elementLocale }
  },
}
</script>

<style lang="less" scoped></style>

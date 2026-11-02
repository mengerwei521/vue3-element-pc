<template>
  <div :key="refreshKey" ref="scrollView" class="parent-view">
    <router-view v-slot="{ Component }">
      <KeepAlive :include="cachedComponents">
        <component :is="Component" :key="route.fullPath" />
      </KeepAlive>
    </router-view>
  </div>
</template>

<script>
import { usePublicStore } from '@/stores/modules/public'
export default defineComponent({
  name: 'ParentView',
  setup() {
    const router = useRouter()
    const route = useRoute()
    const publicStore = usePublicStore()

    // 缓存白名单：只由路由 meta.cache 决定，导航过程中不再增删
    const cachedComponents = router
      .getRoutes()
      .filter((r) => r.meta?.cache && r.name)
      .map((r) => r.name)

    const refreshKey = computed(() => publicStore.refreshKey)
    const scrollView = ref(null)
    const scrollPositions = {}

    watch(
      () => route.name,
      async (newName, oldName) => {
        if (!scrollView.value) return
        if (oldName && cachedComponents.includes(oldName)) {
          scrollPositions[oldName] = scrollView.value.scrollTop
        }
        if (newName && cachedComponents.includes(newName)) {
          await nextTick()
          scrollView.value.scrollTop = scrollPositions[newName] ?? 0
        }
      },
    )
    return { route, refreshKey, scrollView, cachedComponents }
  },
})
</script>
<style lang="less" scoped>
.parent-view {
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  overflow-y: auto;
}
</style>

import { createRouter, createWebHistory } from 'vue-router'
import routerList from './list';
import envConfig from '@/env-config'
import { getToken } from '@/lib/cookie'
import { useLoginStore } from '@/stores/modules/login';
import { judgeIsEmpty } from '@/utils/tool.js'
console.log(routerList, 'routerList')
const router = createRouter({
  history: createWebHistory(envConfig.base_url),
  routes: routerList,

})
const LOGIN_PAGE_NAME = "login";
router.beforeEach((to, from) => {
  const token = getToken();
  // 1. 去登录页：有 token 直接进首页，没 token 放行。放最前面，少走后面逻辑
  if (to.name === LOGIN_PAGE_NAME) {
    return token ? '/' : true
  }
  // 2. 没 token：一律去登录页
  if (!token) return { name: LOGIN_PAGE_NAME }
  // 3. 已登录：用户信息/配置并发去重，避免每次导航都重发
  const loginStore = useLoginStore()
  if (!loginStore.user?.userid) {
    loginStore.getCurrentInfor().catch(() => { })
  }
  if (judgeIsEmpty(loginStore.dialysisConfig)) {
    loginStore.getDialysisConfigInfor().catch(() => { })
  }
  return true
});
export default router

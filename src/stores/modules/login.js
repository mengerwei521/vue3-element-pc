import { GetAccessToken, GetCurrentUserInfo, GetConfig } from '@/api/login'
import { setToken, getToken, removeToken } from '@/lib/cookie'
import { GetImgUrlFn } from '@/lib/imageConverter'
import { encrypt } from '@/lib/enc-dec'
export const useLoginStore = defineStore('login', {
  state: () => {
    return {
      user: {},
      dialysisConfig: {},//腹透配置
    }
  },
  actions: {
    //登录
    async handleLogin(params) {
      try {
        let authinfo = params
        let ut = encrypt(JSON.stringify(authinfo))
        let headers = {
          Accept: 'application/json',
          ContentType: 'application/json',
          UT: ut
        }
        const { data } = await GetAccessToken({}, headers);
        setToken(data.token);
        await this.getDialysisConfigInfor()
        await this.getCurrentInfor()
        return Promise.resolve(data)
      } catch (error) {
        console.error('登录失败:', error);
        return Promise.reject(error)
      }
    },
    //退出登录
    handleLogout(token_key = '') {
      removeToken(token_key);
    },
    //获取用户信息
    async getCurrentInfor() {
      try {
        let { data } = await GetCurrentUserInfo()
        data = await GetImgUrlFn(data, 'pic')
        this.user = data
        return Promise.resolve(data)
      } catch (error) {
        return Promise.reject(error)
      }
    },
    //获取腹透配置项
    async getDialysisConfigInfor() {
      try {
        const { data } = await GetConfig()
        data?.keyvaluesv2?.apd_pres_dialysis_type?.forEach(item => {
          item.key = Number(item.key)
        })
        data?.keyvaluesv2?.apd_pres_dialysate?.forEach(item => {
          item.key = Number(item.key)
        })
        data?.keyvaluesv2?.apd_pres_spec?.forEach(item => {
          item.key = Number(item.key)
        })
        this.dialysisConfig = data
      } catch (error) {

      }
    },
    //权限判断
    authorityJudgement() { },
  }
})

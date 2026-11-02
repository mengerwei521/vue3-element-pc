import { GetOSSPolicyAndSignForMiniApp } from '@/api/public'
import md5 from 'md5'
import i18n from '@/plugins/lang';
// 上传策略缓存 key（sessionStorage，会话内复用，避免每次上传都请求策略接口）
const OSS_POLICY_CACHE_KEY = '_oss_policy'
// 过期前 5 分钟提前刷新，避免临近过期时上传失败
const OSS_POLICY_EXPIRY_BUFFER = 5 * 60 * 1000

/**
 * 将接口的 expire 转成毫秒时间戳
 * OSS PostObject 的 expire 通常是 Unix 秒（如 1705567890），这里兼容毫秒与日期字符串两种格式
 * @param {number|string} expire 接口返回的过期时间
 * @returns {number} 毫秒时间戳，解析失败返回 0
 */
function toExpiryTime(expire) {
  if (typeof expire === 'number') {
    // 大于 1e12 视为毫秒，否则按秒换算成毫秒
    return expire > 1e12 ? expire : expire * 1000
  }
  const t = new Date(expire).getTime()
  return Number.isNaN(t) ? 0 : t
}

/**
 * 从 sessionStorage 读取缓存的策略，过期则清除并返回 null
 * @returns {Object|null} 缓存的策略 {host, dir, policy, signature, accessid}
 */
function getPolicyFromCache() {
  try {
    const raw = sessionStorage.getItem(OSS_POLICY_CACHE_KEY)
    if (!raw) return null
    const cached = JSON.parse(raw)
    // 用接口返回的 expire 判断，留 5 分钟缓冲
    if (Date.now() > cached.expiry - OSS_POLICY_EXPIRY_BUFFER) {
      sessionStorage.removeItem(OSS_POLICY_CACHE_KEY)
      return null
    }
    return cached.data
  } catch {
    // 缓存读取/解析失败不阻塞上传，清除后重新请求
    sessionStorage.removeItem(OSS_POLICY_CACHE_KEY)
    return null
  }
}

/**
 * 缓存策略到 sessionStorage，expiry 取自接口 expire 字段
 * @param {Object} data 策略对象 {host, dir, policy, signature, accessid}
 * @param {number|string} expire 接口返回的过期时间
 */
function setPolicyCache(data, expire) {
  try {
    sessionStorage.setItem(
      OSS_POLICY_CACHE_KEY,
      JSON.stringify({ data, expiry: toExpiryTime(expire) }),
    )
  } catch {
    // 存储失败（如隐私模式）不影响上传流程
  }
}

/**
 * 清除缓存的策略（主动刷新时调用）
 */
export function clearPolicyCache() {
  sessionStorage.removeItem(OSS_POLICY_CACHE_KEY)
}

/**
 * 获取 OSS 上传策略（PostObject 表单直传），优先读缓存、过期则重新请求
 * 接口返回字段：
 * {
 *   host: string,      // OSS 上传地址，如 'https://bucket.region.aliyuncs.com'
 *   dir: string,       // 上传目录前缀（签名限定，key 必须以该目录开头）
 *   policy: string,    // base64 编码的授权策略
 *   signature: string, // 策略签名
 *   accessid: string   // 临时 AccessKeyId
 *   expire: number     // 策略过期时间（Unix 秒）
 * }
 * 缓存在 sessionStorage，有效期按 expire 计算并提前 5 分钟刷新，
 * 避免每次上传都请求策略接口，也避免策略临期失效
 * @returns {Promise<{host, dir, policy, signature, accessid, expire}>}
 */
export async function fetchOssUploadPolicy() {
  // 优先读缓存：未过期直接复用
  const cached = getPolicyFromCache()
  if (cached) return cached

  const { data } = await GetOSSPolicyAndSignForMiniApp()
  setPolicyCache(data, data.expire)
  return data
}

/**
 * 根据文件名和毫秒级时间戳生成唯一 key（纯 md5 哈希，不含中文、不带扩展名）
 * key = md5(原文件名 + '?ts=' + 当前毫秒时间戳)，如 '3f2ab9c1d4e5f6a7b8c9d0e1f2a3b4c5'
 * @param {File} file 文件对象
 * @returns {string} 32 位十六进制 md5
 */
function generateUniqueName(file) {
  const ts = Date.now()
  const rawName = file.name || 'file'
  return md5(`${rawName}?ts=${ts}`)
}

/**
 * 根据服务端目录和唯一文件名生成 OSS key（key 必须以策略 dir 开头，签名才能通过）
 * key = dir/ + md5(原文件名 + '?ts=' + 毫秒时间戳)
 * @param {File} file 文件对象
 * @param {string} dir 服务端返回的目录前缀，如 'apd/images'
 * @returns {string} 如 'apd/images/3f2ab9c1d4e5f6a7b8c9d0e1f2a3b4c5'
 */
export function generateOSSKey(file, dir = '') {
  const name = generateUniqueName(file)
  // 去掉 dir 末尾的斜杠，统一用 / 拼接
  const safeDir = String(dir || '').replace(/\/+$/, '')
  return safeDir ? `${safeDir}/${name}` : name
}

/**
 * OSS PostObject 表单直传封装（每次上传实时获取策略）
 * @param {Object} options 配置项
 * @param {Function} options.getPolicy 获取上传策略的函数，默认 fetchOssUploadPolicy
 * @param {Function} options.onStateChange 上传开始/结束回调 ({Boolean} isUploading) => {}
 * @param {number} options.timeout 上传超时时间，默认 300s
 */
class OSSUploader {
  constructor(options) {
    this.getPolicy = options.getPolicy || fetchOssUploadPolicy
    this.timeout = options.timeout || 300000
    this.onStateChange = options.onStateChange || null // 上传开始/结束回调
    this.activeCount = 0 // 进行中的上传数（支持并发计数）
    this._xhr = null // 当前进行中的 XHR（用于 abort）
    this._policyPromise = null // 并发共享的策略请求（避免重复请求互相 abort）
  }

  /**
   * 是否正在上传（有任意上传在进行中即为 true）
   */
  get uploading() {
    return this.activeCount > 0
  }

  /**
   * 获取上传策略：并发上传共享同一次请求
   * 项目请求层有"后浪拍死前浪"去重，并发多次取策略会互相 abort，这里合并为一次
   * @returns {Promise<{host, dir, policy, signature, accessid}>}
   */
  getSharedPolicy() {
    if (!this._policyPromise) {
      this._policyPromise = this.getPolicy().finally(() => {
        this._policyPromise = null
      })
    }
    return this._policyPromise
  }

  /**
   * 上传文件
   * @param {File} file 文件对象
   * @param {string} ossKey OSS 存储路径（可选，不传则按策略 dir 自动生成）
   * @param {Object} options 上传选项
   * @param {Function} options.onProgress 进度回调 ({ loaded, total, percent }) => {}
   * @returns {Promise<{url: string, name: string, key: string}>}
   */
  async upload(file, ossKey, options = {}) {
    // 兼容 upload(file, options) 调用方式（需排除 null，null 表示不传 ossKey）
    if (ossKey !== null && typeof ossKey === 'object') {
      options = ossKey
      ossKey = null
    }
    // 并发计数：首个上传开始回调 true，全部结束（含失败）回调 false
    this.activeCount += 1
    if (this.activeCount === 1 && this.onStateChange) {
      this.onStateChange(true)
    }
    try {
      // 取策略：并发上传共享同一次请求，避免重复请求被"后浪拍死前浪"abort
      const policy = await this.getSharedPolicy()
      const key = ossKey || generateOSSKey(file, policy.dir)
      const result = await this.postUpload(file, key, policy, options)
      return {
        url: result.url,
        name: file.name,
        key,
        res: result.res,
      }
    } finally {
      // 结束（成功或失败）都递减，归零时回调 false
      this.activeCount -= 1
      if (this.activeCount === 0 && this.onStateChange) {
        this.onStateChange(false)
      }
    }
  }

  /**
   * PostObject 表单直传：FormData POST 到 host（XHR 支持上传进度）
   * @private
   */
  postUpload(file, key, policy, { onProgress, timeout }) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest()
      xhr.open('POST', policy.host)
      xhr.timeout = timeout || this.timeout
      this._xhr = xhr

      const formData = new FormData()
      formData.append('key', key)
      formData.append('policy', policy.policy)
      formData.append('signature', policy.signature)
      formData.append('OSSAccessKeyId', policy.accessid)
      formData.append('success_action_status', '200')
      formData.append('file', file)

      xhr.upload.onprogress = (e) => {
        if (e.lengthComputable && onProgress) {
          const percent = Math.floor((e.loaded / e.total) * 100)
          onProgress({ loaded: e.loaded, total: e.total, percent })
        }
      }
      xhr.onload = () => {
        this._xhr = null
        if (xhr.status === 200) {
          // 上传地址与 key 拼接（是否可直接访问取决于桶权限，展示用预签名地址）
          resolve({ url: `${policy.host}/${key}`, res: xhr })
        } else {
          //上传失败
          reject(new Error(`${i18n.global.t('aliOssUpload.uploadFailed')}（HTTP ${xhr.status}）`))
        }
      }
      xhr.onerror = () => {
        this._xhr = null
        reject(new Error(i18n.global.t('aliOssUpload.uploadNotResPonding')))//网络报错
      }
      xhr.ontimeout = () => {
        this._xhr = null
        //上传超时
        reject(new Error(i18n.global.t('aliOssUpload.uploadTimeout')))
      }
      // 主动取消
      xhr.onabort = () => {
        this._xhr = null
        const err = new Error(i18n.global.t('aliOssUpload.uploadCancelled'))
        err.code = 'UPLOAD_CANCELLED'
        reject(err)
      }
      xhr.send(formData)
    })
  }

  /**
   * 取消正在进行的上传
   */
  abort() {
    if (this._xhr) {
      this._xhr.abort()
      this._xhr = null
    }
  }
}

/**
 * 创建 OSS 上传实例
 * @param {Object} options 配置项
 * @param {Function} options.getPolicy 获取上传策略的函数，默认 fetchOssUploadPolicy
 * @param {Function} options.onStateChange 上传开始/结束回调 ({Boolean} isUploading) => {}
 * @param {number} options.timeout 上传超时时间，默认 300s
 * @returns {OSSUploader}
 */
export function createOSSUploader(options = {}) {
  return new OSSUploader(options)
}

export default OSSUploader

// const uploader = createOSSUploader({
//   onStateChange: (isUploading) => console.log('上传中：', isUploading),
// })
// // 方式1：不传 ossKey，按策略返回的 dir 自动生成 key
// await uploader.upload(file, { onProgress })

// // 方式2：传 ossKey，用你指定的路径（需以策略 dir 开头，否则签名不通过）
// await uploader.upload(file, 'apd/images/custom/foo.jpg', { onProgress })

// // 上传开始/结束状态
// uploader.uploading // true（进行中）/ false（结束）

import { GetCredentials } from '@/api/public'
import i18n from '@/plugins/lang';
/**
 * ============================================================
 *  VOD 视频上传（阿里云视频点播，一个视频一个上传器）
 * ============================================================
 * CustomUpload 里每个视频 createVodUploader() 建一个独立实例（各自持有 SDK 客户端 /
 * 看门狗 / 状态机），并发上传互不干扰，单个失败不影响其他视频。
 *
 * ── 一次上传的完整流程 ──────────────────────────────────────
 *  upload(file, { onProgress })
 *    │ ① 预取 STS 临时凭证（sessionStorage 缓存，过期前 5 分钟刷新）
 *    │ ② SDK addFile + startUpload
 *    ▼
 *  SDK 触发 onUploadstarted → 调用 setSTSToken(ak, as, token)
 *    │   SDK 内部用 STS 调 CreateUploadVideo，换回 UploadAuth + UploadAddress
 *    │   （UploadAuth 里是 STS 凭证；UploadAddress 里是 Endpoint / Bucket / FileName）
 *    ▼
 *  SDK 调用 setUploadAuthAndAddress(item, auth, addr)  ← 被 _patchSmallFilePut 拦截
 *    ├─ ≤50M → _directPut：签名 URL + 原生 XHR 单请求 PUT（不分片）
 *    │           xhr.upload.onprogress 上报真实字节进度 → _onProgress → 进度圈
 *    │           成功 → client._complete(item) 接回 SDK 成功流程 → resolve({ videoId })
 *    └─ >50M → 放行 SDK 原生 multipart（以 50M 为一片），同样走 onUploadSucceed
 *
 * ── 为什么进度以前看不到 ────────────────────────────────────
 *  ali-oss 6.17.1 的普通 put（单请求）只在请求完成后回调一次 progress(1)，
 *  没有中间进度事件。所以小视频"瞬间 100% 又立刻转 success"，进度圈看起来没动。
 *  现在直传改用 signatureUrl + 原生 XHR，拿真实字节级进度，进度圈才会逐渐填充。
 *
 * ── 几个容易懵的点 ──────────────────────────────────────────
 *  ① 代际 _gen：客户端每次（重新）创建递增。失败/超时/取消会 _resetClient 重建客户端，
 *     旧客户端在途请求的迟到事件（进度/成功/失败/取消）按代际比对丢弃，避免污染新上传。
 *  ② 看门狗：SDK 有多处"静默中断"路径（异常被吞、失败只 console.error、请求无超时），
 *     长时间没有任何进度/结果就主动 fail，让"加载永远不消失"变成可见的错误提示。
 *  ③ _branch：运行时探测 window.AliyunUpload 暴露的是 VodClient（1.0.x）还是 Vod（1.5.x），
 *     两者事件回调 / STS 注入方式不同，分别适配。
 */

// ─────────────────────────── 常量 ───────────────────────────

// STS 凭证缓存 key（sessionStorage，会话内复用，避免每次上传都请求凭证接口）
const VOD_STS_CACHE_KEY = '__VideoSTS__'
// 过期前 5 分钟提前刷新，避免临近过期时上传失败
const VOD_STS_EXPIRY_BUFFER = 5 * 60 * 1000
// VOD 上传区域（需与 STS 凭证颁发区域一致，取值待确认）
const VOD_REGION = 'cn-shanghai'
// VOD 账号 userId（沿用旧项目取值，待确认）
const VOD_USER_ID = '283580982224010754'
// 上传启动超时：SDK 存在多处静默中断不触发成功/失败事件的路径（onUploadstarted 异常被吞、
// UploadAuth 校验失败仅 console.error、CreateUploadVideo 请求无超时），启动后这段时间内
// 没等到首个进度事件，大概率是请求失败/被拦截而非在传，尽早失败弹出警告
const VOD_UPLOAD_START_TIMEOUT = 120 * 1000
// 上传中长超时：收到过进度事件说明连接活着，只在长时间无任何进度/结果时主动失败
const VOD_UPLOAD_TIMEOUT = 120 * 1000
// 50M 阈值：≤50M 的视频被 _patchSmallFilePut 拦截，改用全局 OSS SDK 单请求 PUT（真·不切片）；
// >50M 走 SDK 原生 multipart，以 50M 为一片分片
const VOD_PART_SIZE = 50 * 1024 * 1024
// 诊断开关：置 false 关闭 SDK 方法级探针日志（生产构建已 strip console.log，此开关仅控制开发期噪音）
const VOD_DEBUG = true

// ─────────────────────── STS 凭证获取 ───────────────────────

/**
 * 从 sessionStorage 读取缓存的 STS 凭证，过期则清除并返回 null
 * @returns {Object|null} 缓存的凭证 {accesskeyid, accesskeysecret, securitytoken, expiration}
 */
function getStsFromCache() {
  try {
    const raw = sessionStorage.getItem(VOD_STS_CACHE_KEY)
    if (!raw) return null
    const cached = JSON.parse(raw)
    // 用接口返回的 expiration（ISO 字符串）判断，留 5 分钟缓冲；解析失败视为过期
    const expiry = +new Date(cached.expiration)
    if (Number.isNaN(expiry) || Date.now() > expiry - VOD_STS_EXPIRY_BUFFER) {
      sessionStorage.removeItem(VOD_STS_CACHE_KEY)
      return null
    }
    return cached.data
  } catch {
    // 缓存读取/解析失败不阻塞上传，清除后重新请求
    sessionStorage.removeItem(VOD_STS_CACHE_KEY)
    return null
  }
}

/**
 * 缓存 STS 凭证到 sessionStorage
 * @param {Object} data 凭证 {accesskeyid, accesskeysecret, securitytoken, expiration}
 * @param {string} expiration 接口返回的过期时间（ISO 字符串）
 */
function setStsCache(data, expiration) {
  try {
    sessionStorage.setItem(VOD_STS_CACHE_KEY, JSON.stringify({ data, expiration }))
  } catch {
    // 存储失败（如隐私模式）不影响上传流程
  }
}

/**
 * 清除缓存的 STS 凭证（主动刷新时调用）
 */
export function clearStsCache() {
  sessionStorage.removeItem(VOD_STS_CACHE_KEY)
}

// 并发共享的 STS 请求：多个视频同时上传各自有独立上传器，同一时刻只发一次 GetCredentials
let sharedStsPromise = null

/**
 * 获取 VOD 上传 STS 凭证，优先读缓存、过期则重新请求。
 * 接口返回字段（键名已转小写）：
 *   accesskeyid / accesskeysecret / securitytoken / expiration
 * @returns {Promise<{accesskeyid, accesskeysecret, securitytoken, expiration}>}
 */
export async function fetchStsCredentials() {
  // 优先读缓存：未过期直接复用
  const cached = getStsFromCache()
  if (cached) return cached
  // 并发去重：多个上传器同时启动时共享同一次请求，避免重复打凭证接口
  if (!sharedStsPromise) {
    sharedStsPromise = GetCredentials()
      .then((res) => {
        const { data } = res
        setStsCache(data, data.expiration)
        return data
      })
      .finally(() => {
        sharedStsPromise = null
      })
  }
  return sharedStsPromise
}

// ─────────────────────────── 上传器 ──────────────────────────

/**
 * VOD 上传封装：适配 index.html 已加载的 aliyun-vod-upload-sdk。
 * 1.0.x 暴露 VodClient、1.5.x 暴露 Vod，两者 API 不同，这里按运行时 window.AliyunUpload
 * 实际暴露的类分支适配，SDK 未加载时抛清晰错误。
 * @param {Object} options 配置项
 * @param {Function} options.getCredentials 获取 STS 凭证的函数，默认 fetchStsCredentials
 * @param {Function} options.onStateChange 上传开始/结束回调 ({Boolean} isUploading) => {}
 * @param {string} options.userId VOD 账号 userId，默认 VOD_USER_ID
 * @param {string} options.region VOD 区域，默认 VOD_REGION
 * @param {number} options.timeout 上传总超时（毫秒），默认 2 分钟；超时无进度主动失败
 */
class VodUploader {
  constructor(options = {}) {
    this.getCredentials = options.getCredentials || fetchStsCredentials
    this.onStateChange = options.onStateChange || null // 上传开始/结束回调
    this.userId = options.userId || VOD_USER_ID
    this.region = options.region || VOD_REGION
    this.timeout = options.timeout || VOD_UPLOAD_TIMEOUT
    this.activeCount = 0 // 进行中的上传数
    this._client = null // VOD 上传客户端（懒创建）
    this._branch = '' // 'vodclient'（1.0.x） | 'vod'（1.5.x）
    this._task = null // 当前任务：{ resolve, reject, onProgress, name, t0 }
    this._watchdog = null // 上传超时看门狗定时器
    this._gen = 0 // 客户端代际：重置后递增，旧客户端迟到事件据此丢弃
    this._progressed = false // 是否收到过进度事件（区分"启动探测"与"上传中长超时"）
    this._stsPromise = null // 并发共享的 STS 请求
    this._sts = null // 当前上传的 STS 凭证（1.5.x Vod 在 onUploadstarted 里取用）
    this._aborted = false // 是否已取消（取消后不再启动新上传）
    this._xhr = null // 在途的直传 XHR（≤50M 路径），重置/取消时中止它
  }

  /** 是否正在上传（有任意上传在进行中即为 true） */
  get uploading() {
    return this.activeCount > 0
  }

  /** 获取 STS 凭证：并发上传共享同一次请求 */
  getSharedSTS() {
    if (!this._stsPromise) {
      this._stsPromise = this.getCredentials().finally(() => {
        this._stsPromise = null
      })
    }
    return this._stsPromise
  }

  // ─────────────── 客户端生命周期 ───────────────

  /**
   * 创建上传客户端：按 window.AliyunUpload 实际暴露的类分支适配。
   * - VodClient（1.0.x）：构造入参含事件回调，STS 通过 initVodClient 注入
   * - Vod（1.5.x，旧项目已验证）：STS 在 onUploadstarted 回调里通过 setSTSToken 注入
   */
  _createClient() {
    const A = typeof window !== 'undefined' ? window.AliyunUpload : null
    if (!A) {
      // index.html 已引入 script，此报错说明脚本未加载成功（CDN 不通/网络拦截），
      // 打开浏览器网络面板确认 aliyun-vod-upload-sdk 的请求是否 200
      throw new Error(i18n.global.t('aliOssUpload.videoUploadSDKException'))//视频上传skd异常
    }
    // 客户端代际：每次新建递增。失败/超时/取消会重建客户端，旧客户端在途请求的迟到事件
    // 通过代际比对丢弃（见 wrap），避免旧 videoId / 旧失败污染新上传
    const gen = (this._gen = (this._gen || 0) + 1)
    // 事件守卫：所有 SDK 事件都包一层，代际不匹配直接丢弃（旧客户端的迟到事件）
    const wrap = (handler) => (...args) => {
      if (gen !== this._gen) {
        // console.log('[VOD-UPLOAD] 忽略陈旧客户端事件（代际不匹配）')
        return
      }
      return handler(...args)
    }
    // SDK 通用配置：事件回调全部转给我们自己的方法（统一走 wrap 代际守卫）
    const common = {
      partSize: VOD_PART_SIZE, // ≤50M 单片上传，>50M 按 50M 分片
      parallel: 3,
      retryCount: 3,
      retryDuration: 1,
      userId: this.userId,
      onUploadstarted: wrap((uploadInfo) => this._onStarted(uploadInfo)),
      onUploadSucceed: wrap((uploadInfo) => this._onSucceed(uploadInfo)),
      onUploadProgress: wrap((uploadInfo, total, loaded) => this._onProgress(uploadInfo, total, loaded)),
      onUploadFailed: wrap((uploadInfo, code, message) => this._onFailed(uploadInfo, code, message)),
      onUploadCanceled: wrap((uploadInfo) => this._onCanceled(uploadInfo)),
      onUploadEnd: wrap(() => this._onEnd()),
    }
    // 1.0.x VodClient（事件字段与注入方式以运行时控制台实际暴露为准）
    if (A.VodClient) {
      this._branch = 'vodclient'
      return new A.VodClient(common)
    }
    // 1.5.x Vod（旧项目已验证的用法）
    if (A.Vod) {
      this._branch = 'vod'
      const client = new A.Vod(common)
      // 诊断探针：拦截 SDK 关键方法，把静默中断路径打到控制台
      if (VOD_DEBUG) this._instrument(client)
      // ≤50M 视频改单请求 PUT：SDK 的 multipartUpload 写死（partSize 只能减片数，
      // 去不掉 initMultipartUpload / UploadPart / completeMultipartUpload 三段式）
      this._patchSmallFilePut(client, gen)
      return client
    }
    throw new Error(i18n.global.t('aliOssUpload.videoUploadSDKException'))//视频上传skd异常
  }

  _getClient() {
    if (!this._client) this._client = this._createClient()
    return this._client
  }

  /**
   * 重置上传客户端（失败/取消时调用）：中止在途请求、递增代际使旧客户端迟到事件失效、
   * 置空 client，下次 upload 经 _getClient 重建 _state=INIT、空 _uploadList 的全新实例。
   * 直传 XHR 不在 SDK 的 _ossUpload 里，stopUpload 取消不到它，这里单独 abort
   */
  _resetClient() {
    if (this._xhr) {
      try {
        this._xhr.abort()
      } catch {
        // 中止失败不阻塞重置
      }
      this._xhr = null
    }
    const client = this._client
    if (client) {
      try {
        if (typeof client.stopUpload === 'function') client.stopUpload()
      } catch {
        // 停止失败不阻塞重置
      }
    }
    this._gen = (this._gen || 0) + 1
    this._client = null
    this._branch = ''
  }

  /**
   * 注入 STS 临时凭证：
   * - VodClient（1.0.x）：initVodClient 设置 STS
   * - Vod（1.5.x）：STS 由 onUploadstarted 里的 setSTSToken 注入，此处无需处理
   */
  _injectSts() {
    const client = this._getClient()
    if (this._branch === 'vodclient' && typeof client.initVodClient === 'function' && this._sts) {
      client.initVodClient({
        accessKeyId: this._sts.accesskeyid,
        accessKeySecret: this._sts.accesskeysecret,
        securityToken: this._sts.securitytoken,
        region: this.region,
      })
    }
  }

  // ─────────────── 上传主流程 ───────────────

  /**
   * 上传视频文件
   * @param {File} file 视频文件
   * @param {Object} options 上传选项 { onProgress, title, desc }
   * @returns {Promise<{videoId: string}>} 上传成功后返回 VOD videoId
   */
  async upload(file, options = {}) {
    if (this._aborted) throw new Error(i18n.global.t('aliOssUpload.uploadCancelled'))//上传已取消
    // 计时起点：含 STS 预取与准备阶段（CreateUploadVideo），供进度日志展示总耗时
    const t0 = Date.now()
    // 并发计数：首个上传开始回调 true，全部结束（含失败）回调 false
    this.activeCount += 1
    if (this.activeCount === 1 && this.onStateChange) {
      this.onStateChange(true)
    }
    try {
      // 先建客户端：SDK 未加载在此立即抛错，避免先白跑一次 STS 请求
      this._getClient()
      // 预取 STS 缓存到实例：1.5.x Vod 在 onUploadstarted 里用 setSTSToken 注入，须早于 addFile 就绪
      this._sts = await this.getSharedSTS()
      // 取消期间取回凭证后不再继续启动
      if (this._aborted) throw new Error(i18n.global.t('aliOssUpload.uploadCancelled'))//上传已取消
      // VodClient 分支在此注入；Vod 分支交给 onUploadstarted
      this._injectSts()
      // 先建任务再 startUpload，避免 SDK 事件先于 _task 触发导致丢决议
      const taskPromise = new Promise((resolve, reject) => {
        this._task = { resolve, reject, onProgress: options.onProgress, name: file.name, t0 }
      })
      // 启动期用短看门狗：SDK 有多处静默中断路径且请求无超时，尽早失败而不是干等长超时
      this._progressed = false
      this._addAndStart(file, options)
      this._armWatchdog(file.name, VOD_UPLOAD_START_TIMEOUT)
      // ⚠️ 必须 return await：让 finally 在事件决议后再归零计数/上报结束。
      // 若直接 return Promise，finally 会立即执行，上传中状态提前消失
      return await taskPromise
    } finally {
      this.activeCount -= 1
      if (this.activeCount === 0 && this.onStateChange) {
        this.onStateChange(false)
      }
    }
  }

  /**
   * 调用 SDK 的 addFile + startUpload 开始上传。
   * ⚠️ 1.5.7 的 addFile 签名是 addFile(file, endpoint, bucket, object, userData)，
   * 第 2~4 参是「直接上传模式」的 endpoint/bucket/object 覆盖值；STS 模式下必须传空，
   * 让 setUploadAuthAndAddress 回退用 CreateUploadVideo 返回的 UploadAddress。
   * 若把 title 传进第 2 参，endpoint 会变成文件名，_uploadCore 抛
   * "The endpoint must be conform to the specifications" 且 SDK 静默吞掉 → 加载永远不消失
   */
  _addAndStart(file, options = {}) {
    const client = this._getClient()
    const title = options.title || file.name || 'video'
    // videoInfo 的键 SDK 按大写读取（setSTSToken 里 o.Title/o.CateId 等），必须用 Title，
    // 否则 CreateUploadVideo 的 Title 参数会是字面量 "undefined"
    const userData = JSON.stringify({ Vod: { Title: title } })
    try {
      client.addFile(file, '', '', '', userData)
      if (typeof client.startUpload === 'function') {
        client.startUpload()
      }
    } catch (err) {
      //上传失败
      throw new Error(`${i18n.global.t('aliOssUpload.uploadFailed')}：${err && err.message ? err.message : err}`, { cause: err })
    }
  }

  // ─────────────── SDK 事件回调 ───────────────

  /**
   * 上传开始事件（1.5.x Vod）：在此回调内调用 setSTSToken 注入 STS 凭证。
   * SDK 源码 setSTSToken(uploadInfo, accessKeyId, accessKeySecret, securityToken)：
   * 三项凭证任一为空返回 false；凭证有效时用 STS 调 CreateUploadVideo 换取 UploadAuth，
   * 成功后才真正开始上传。
   * ⚠️ SDK 把 onUploadstarted 包在 try/catch 里，这里抛异常会被吞掉导致上传永远不启动
   * （加载卡死）。所以必须自己兜住：异常/false 一律转为 task 失败，让失败可见
   */
  _onStarted(uploadInfo) {
    // VodClient（1.0.x）分支在 _injectSts 里注入，此处无需处理
    if (this._branch !== 'vod') {
      // console.log('[VOD-UPLOAD] onUploadstarted 跳过（branch =', this._branch, '）')
      return
    }
    const client = this._getClient()
    if (!this._sts) {
      // console.log('[VOD-UPLOAD] onUploadstarted：STS 凭证未就绪')
      return this._failTask(new Error(i18n.global.t('aliOssUpload.uploadFailed')))
    }
    if (typeof client.setSTSToken !== 'function') {
      // console.log('[VOD-UPLOAD] onUploadstarted：SDK 未暴露 setSTSToken')
      return this._failTask(new Error(i18n.global.t('aliOssUpload.uploadFailed')))
    }
    // console.log(
    //   '[VOD-UPLOAD] onUploadstarted：调用 setSTSToken，file =',
    //   uploadInfo && uploadInfo.file && uploadInfo.file.name,
    // )
    try {
      const ok = client.setSTSToken(
        uploadInfo,
        this._sts.accesskeyid,
        this._sts.accesskeysecret,
        this._sts.securitytoken,
      )
      // setSTSToken 凭证为空返回 false，且不触发任何失败事件，手动失败避免卡死
      if (ok === false) {
        //VOD 上传失败：STS 凭证无效（setSTSToken 返回 false）
        this._failTask(i18n.global.t('aliOssUpload.uploadFailed'))
      }
    } catch (err) {
      //VOD 上传失败：STS 注入异常：${err && err.message ? err.message : err}
      this._failTask(
        new Error(`${i18n.global.t('aliOssUpload.uploadFailed')}：${err && err.message ? err.message : err}`),
      )
    }
  }

  _onSucceed(uploadInfo) {
    const videoId = (uploadInfo && (uploadInfo.videoId || uploadInfo.video_id)) || ''
    // console.log('[VOD-UPLOAD] onUploadSucceed，videoId =', videoId)
    if (this._task) {
      this._task.resolve({ videoId })
      this._task = null
    }
    this._clearWatchdog()
  }

  /**
   * 上传进度回调。SDK 的 onUploadProgress(uploadInfo, total, loaded) 把总数/已传放第 2/3 参，
   * uploadInfo.percent 未定义（读它会恒为 0，进度圈卡住），所以直接算 percent
   */
  _onProgress(uploadInfo, total, loaded) {
    if (this._task && this._task.onProgress) {
      const percent = total > 0 ? Math.floor((loaded / total) * 100) : 0
      // 诊断：进度值变化才打印，避免高频事件刷屏（生产构建 strip console.log，仅开发期可见）
      if (this._task.logPercent !== percent) {
        this._task.logPercent = percent
        // const sec = this._task.t0 ? ((Date.now() - this._task.t0) / 1000).toFixed(1) : '?'
        // console.log(
        //   `[VOD-UPLOAD] 上传进度 ${this._task.name || 'video'}：${percent}%（${loaded}/${total} 字节，${sec}s）`,
        // )
      }
      // 转发给调用方（CustomUpload 的 fwdProgress）→ 驱动进度圈
      this._task.onProgress({ loaded: loaded || 0, total: total || 0, percent })
    }
    // 有进度说明上传活着：首个进度后从"启动探测"切到"长超时"，之后每次进度重排
    if (!this._progressed) this._progressed = true
    this._armWatchdog(this._task ? this._task.name : '', this.timeout)
  }

  _onFailed(uploadInfo, code, message) {
    // console.log('[VOD-UPLOAD] onUploadFailed，code =', code, 'message =', message)
    // 统一走 _failTask：reject + 清看门狗 + 重置客户端（失败后 SDK 状态可能残留阻塞下次上传）
    this._failTask(new Error(message || `${i18n.global.t('aliOssUpload.uploadFailed')}（${code || ''}）`))
  }

  /**
   * 上传取消事件：SDK 的 _error 对 cancel 类错误会调 options.onUploadCanceled，不定义就抛
   * "onUploadCanceled is not a function"（>50M 走 SDK 原生 multipart 时，abort/_resetClient 的
   * stopUpload 会触发 _ossUpload.cancel → cancel 错误 → 这里）。取消发生在当前任务仍存活时按
   * 失败收尾；代际不匹配的旧客户端取消事件由 _createClient 的 wrap 丢弃
   */
  _onCanceled(uploadInfo) {
    // console.log(
    //   '[VOD-UPLOAD] onUploadCanceled：上传已取消，file =',
    //   uploadInfo && uploadInfo.file && uploadInfo.file.name,
    // )
    if (!this._task) return
    //上传已取消
    this._failTask(new Error(i18n.global.t('aliOssUpload.uploadCancelled')))
  }

  _onEnd() {
    // 上传结束清理（成功/失败已在对应事件里决议）
    console.log('[VOD-UPLOAD] onUploadEnd')
    this._task = null
    this._clearWatchdog()
  }

  // ─────────────── 失败收尾 + 看门狗 ───────────────

  /**
   * 失败当前任务（SDK 静默中断路径的统一兜底，保证加载状态能消失）
   */
  _failTask(err) {
    // console.log('[VOD-UPLOAD] failTask：', err && err.message)
    if (this._task) {
      this._task.reject(err)
      this._task = null
    }
    this._clearWatchdog()
    // 任务失败即重置客户端：SDK 的 startUpload 在 _state == START 时直接 return
    // （"already started or expired"），而超时/失败路径下 _state 会一直卡在 START、
    // 失败文件也残留在 _uploadList。不重置则下一次 startUpload 提前返回，后续上传
    // 全部"假启动"并跟着超时。重置 = 停在途请求 + 丢代际 + 置空 client
    this._resetClient()
  }

  /**
   * 兜底看门狗：长时间无任何进度/结果则主动失败。SDK 存在多处静默中断路径
   * （onUploadstarted 异常被吞、UploadAuth 校验失败仅 console.error、CreateUploadVideo 无超时），
   * 一旦触发让"加载永远不消失"变成可见的错误提示
   */
  _armWatchdog(name, timeout) {
    this._clearWatchdog()
    this._watchdog = setTimeout(() => {
      this._watchdog = null
      // console.log('[VOD-UPLOAD] 看门狗触发：长时间无进度/结果')
      // 启动期（未收到任何进度）给更明确的提示：大概率是 STS/UploadAuth 请求失败或网络被拦截
      //上传超时 / 上传无响应
      const message = this._progressed
        ? `${i18n.global.t('aliOssUpload.uploadTimeout')}（${name}）`
        : `${i18n.global.t('aliOssUpload.uploadNotResPonding')}（${name}）`
      this._failTask(new Error(message))
    }, timeout || this.timeout)
  }

  _clearWatchdog() {
    if (this._watchdog) {
      clearTimeout(this._watchdog)
      this._watchdog = null
    }
  }

  // ─────────────── ≤50M 直传（拦截 SDK） ───────────────

  /**
   * ≤50M 视频改"单请求 PUT"上传（真·不切片）。
   * VOD 1.5.7 的 _ossUpload.upload 无条件调 this.oss.multipartUpload——partSize 再大也只是把
   * 分片变少，initMultipartUpload / UploadPart?partNumber=1 / completeMultipartUpload 三段式
   * 一个都去不掉。这里拦截 setUploadAuthAndAddress：它是 SDK 解出 UploadAuth(STS) 与
   * UploadAddress(Endpoint/Bucket/FileName) 之后、真正发起 OSS 上传之前的最后一步。
   * ≤50M 走 _directPut（签名 URL + 原生 XHR，真实进度）；>50M 仍放行 SDK 原生 multipart。
   * 字段装配（item.endpoint/bucket/object、client._ut/_uploadWay/options.region）与 SDK 的
   * setUploadAuthAndAddress 保持一致，保证 VOD 能按对象 key 关联到 videoId。
   */
  _patchSmallFilePut(client, gen) {
    const orig = client.setUploadAuthAndAddress
    if (typeof orig !== 'function' || typeof client._complete !== 'function') return
    client.setUploadAuthAndAddress = (item, auth, addr, r) => {
      const file = item && item.file
      const isSmallVideo = file && !item.isImage && file.size && file.size <= VOD_PART_SIZE
      // >50M 或全局 OSS SDK 没加载 → 回退 SDK 原生 multipart
      if (!isSmallVideo || typeof window === 'undefined' || !window.OSS) {
        return orig.call(client, item, auth, addr, r)
      }
      // 解 base64 的 UploadAuth（STS）/ UploadAddress（Endpoint/Bucket/FileName）；失败回退原生
      let sts, addrObj
      try {
        sts = JSON.parse(this._base64Decode(auth))
        addrObj = JSON.parse(this._base64Decode(addr))
      } catch (err) {
        return orig.call(client, item, auth, addr, r)
      }
      // 关键字段缺一不可，缺了说明结构变了，别硬走直传
      if (
        !sts.AccessKeyId ||
        !sts.AccessKeySecret ||
        !sts.SecurityToken ||
        !sts.Expiration ||
        !addrObj.Endpoint ||
        !addrObj.Bucket ||
        !addrObj.FileName
      ) {
        return orig.call(client, item, auth, addr, r)
      }
      // 把凭证填进 SDK 内部仓库：直传虽不调 _uploadCore，但 SDK 的 _error 对超时类错误会排定
      // _uploadCore(item, true) 重试，凭证为空会抛 "AccessKeyId、AccessKeySecret、securityToken
      // should not be null"。init 的填法与 SDK 原生 setUploadAuthAndAddress 一致
      if (typeof client.init === 'function') {
        client.init(sts.AccessKeyId, sts.AccessKeySecret, sts.SecurityToken, sts.Expiration)
      }
      // 与 SDK 原生 setUploadAuthAndAddress 相同的字段装配：item 挂上 endpoint/bucket/object，
      // 让 VOD 能按对象 key 关联到 videoId
      client._ut = 'vod'
      client._uploadWay = 'vod'
      client.options.region = sts.Region || client.options.region
      item.endpoint = item._endpoint || addrObj.Endpoint
      item.bucket = item._bucket || addrObj.Bucket
      item.object = item._object || addrObj.FileName
      item.region = client.options.region
      if (r) {
        item.videoId = r
        item.isImage && (item.imageId = r)
      }
      client._ossUpload = null
      // 直传 PUT（真实进度）；装配失败返回 false → 回退 SDK 原生 multipart
      const started = this._directPut(item, file, sts, addrObj, client, gen)
      if (!started) return orig.call(client, item, auth, addr, r)
    }
  }

  /**
   * ≤50M 直传：签名 URL + 原生 XHR 单请求 PUT（不分片），拿真实字节级进度。
   * ⚠️ 不用 ali-oss 的 oss.put：6.17.1 的普通 put 只在请求完成后回调一次 progress(1)，
   * 没有中间进度事件（整包源码仅 5 处 .progress，单请求路径只有 100%），小视频会
   * "瞬间到 100 又立刻完成"，进度圈看起来根本不动。
   * 签名交给 ali-oss 的 signatureUrl：自定义头放 options 顶层键（x-oss-notification /
   * content-type），_signatureForURL 会把它算进规范头参与签名；STS 令牌自动落进 query
   * （security-token 参数）。成功后调 client._complete(item) 接回 SDK 原生成功流程。
   * @returns {boolean} true=已接管上传；false=装配失败（调用方回退 SDK 原生 multipart）
   */
  _directPut(item, file, sts, addrObj, client, gen) {
    try {
      const endpoint = /^https?:\/\//i.test(addrObj.Endpoint)
        ? addrObj.Endpoint
        : `https://${addrObj.Endpoint}`
      const oss = new window.OSS({
        accessKeyId: sts.AccessKeyId,
        accessKeySecret: sts.AccessKeySecret,
        stsToken: sts.SecurityToken,
        region: sts.Region || client.options.region,
        bucket: addrObj.Bucket,
        endpoint,
        secure: true,
      })
      const contentType = file.type || 'application/octet-stream'
      console.log('[VOD-UPLOAD] 直传 PUT 开始', file.name, file.size, 'bytes')
      // 签名 URL：x-oss-notification 头让 VOD 能把对象 key 关联回 videoId，必须带并参与签名
      const urlOptions = { method: 'PUT', expires: 900, 'content-type': contentType }
      if (item.userData) urlOptions['x-oss-notification'] = item.userData
      const signedUrl = oss.signatureUrl(item.object, urlOptions)

      const xhr = new XMLHttpRequest()
      this._xhr = xhr
      xhr.open('PUT', signedUrl)
      if (item.userData) xhr.setRequestHeader('x-oss-notification', item.userData)
      xhr.setRequestHeader('Content-Type', contentType)
      // 真实字节级进度 → _onProgress（绕过 SDK 内部 _progress，保证一定进日志/进度条）；
      // 代际不匹配的旧客户端迟到进度直接丢弃（与 _createClient 里 wrap 的语义一致）
      xhr.upload.onprogress = (e) => {
        if (gen !== this._gen) return
        if (e.lengthComputable && e.total > 0) {
          this._onProgress(item, e.total, e.loaded)
        }
      }
      xhr.onload = () => {
        this._xhr = null
        if (xhr.status >= 200 && xhr.status < 300) {
          // 上传成功：接回 SDK 原生成功流程（_complete → onUploadSucceed → resolve videoId）
          client._complete(item)
        } else {
          // 打原始状态码，一眼区分"超时走 _error 重试"与"其他错误直接失败"
          console.log('[VOD-UPLOAD] 直传 PUT 失败：HTTP', xhr.status, xhr.statusText || '')
          client._error(item, {
            name: 'UploadError',
            code: String(xhr.status),
            message: `OSS 上传失败：HTTP ${xhr.status} ${xhr.statusText || ''}`,
          })
        }
      }
      xhr.onerror = () => {
        this._xhr = null
        console.log('[VOD-UPLOAD] 直传 PUT 网络错误')
        client._error(item, {
          name: 'NetworkError',
          code: 'NetworkError',
          message: 'OSS 上传网络错误',
        })
      }
      xhr.onabort = () => {
        // 主动中止（abort/_resetClient）时清引用即可，不上报失败；代际比对已丢弃迟到事件
        this._xhr = null
        const err = new Error(i18n.global.t('aliOssUpload.uploadCancelled'))
        err.code = 'UPLOAD_CANCELLED'
        reject(err)
      }
      xhr.send(file)
      return true
    } catch (err) {
      // 装配异常（如 endpoint 是 IP 时 signatureUrl 抛错）→ 回退 SDK 原生 multipart
      console.log('[VOD-UPLOAD] 直传 PUT 装配失败，回退 SDK 原生 multipart：', err && err.message)
      return false
    }
  }

  /** 标准 base64 解码（兼容 URL-safe 变体），供解 UploadAuth/UploadAddress 用 */
  _base64Decode(str) {
    if (typeof atob === 'function') {
      return atob(str.replace(/-/g, '+').replace(/_/g, '/'))
    }
    return decodeURIComponent(escape(str))
  }

  // ─────────────── 诊断探针 ───────────────

  /**
   * 诊断探针：SDK 把关键路径的异常/失败吞掉（onUploadstarted 抛错被 console.log、
   * UploadAuth 无效仅 console.error、CreateUploadVideo 无超时），拦截实例方法把每一步
   * 落到控制台，跑一次上传即可从 [VOD-UPLOAD] 时间线定位卡在哪一步。
   * setSTSToken：换 UploadAuth 的入口；setUploadAuthAndAddress 返回 false 即"静默 bail"；
   * _uploadCore 出现 = 真的开始传 OSS；_complete = onUploadSucceed 来源；_handleError = onUploadFailed 来源
   */
  _instrument(client) {
    const log = (...args) => console.log('[VOD-UPLOAD]', ...args)
    // 参数精简，避免把整个 uploadInfo / base64 UploadAuth 刷屏
    const brief = (args) =>
      args.map((a) => {
        if (a && typeof a === 'object') {
          const f = a.file || a.videoInfo || a.videoId
          if (typeof f === 'string') return `videoId:${f}`
          return `{file:${f && f.name ? f.name : ''}, videoId:${a.videoId || ''}}`
        }
        if (typeof a === 'string' && a.length > 60) return a.slice(0, 60) + '…'
        return a
      })
    const wrap = (name) => {
      const orig = client[name]
      if (typeof orig !== 'function') {
        log(`method missing: ${name}`)
        return
      }
      client[name] = function (...args) {
        log(`${name} called`, ...brief(args))
        let r
        try {
          r = orig.apply(this, args)
        } catch (e) {
          log(`${name} THREW`, e && e.message)
          throw e
        }
        if (r && typeof r.then === 'function') {
          r.then(
            (v) => log(`${name} resolved`, v),
            (e) => log(`${name} rejected`, e && e.message),
          )
          return r
        }
        log(`${name} returned`, r === undefined ? 'void' : r)
        return r
      }
    }
      ;['setSTSToken', 'setUploadAuthAndAddress', '_uploadCore', '_complete', '_handleError'].forEach(
        wrap,
      )
  }

  // ─────────────── 取消 ───────────────

  /** 取消正在进行的上传 */
  abort() {
    this._aborted = true
    // 停在途请求 + 丢代际 + 置空 client（_resetClient 已包含 stopUpload + xhr.abort）
    this._resetClient()
    if (this._task) {
      this._task.reject(new Error(i18n.global.t('aliOssUpload.uploadCancelled')))
      this._task = null
    }
    this._clearWatchdog()
  }
}

/**
 * 创建 VOD 上传实例
 * @param {Object} options 配置项
 * @param {Function} options.getCredentials 获取 STS 凭证的函数，默认 fetchStsCredentials
 * @param {Function} options.onStateChange 上传开始/结束回调 ({Boolean} isUploading) => {}
 * @param {string} options.userId VOD 账号 userId，默认 VOD_USER_ID
 * @param {string} options.region VOD 区域，默认 VOD_REGION
 * @returns {VodUploader}
 */
export function createVodUploader(options = {}) {
  return new VodUploader(options)
}

export default VodUploader

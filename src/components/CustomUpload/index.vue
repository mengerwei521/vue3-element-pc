<template>
  <div class="custom-upload" :class="{ 'is-limit': !showTrigger }">
    <el-upload
      ref="uploadRef"
      v-model:file-list="fileList"
      list-type="picture-card"
      :accept="acceptStr"
      :multiple="multiple"
      :limit="limit"
      :disabled="disabled"
      :http-request="handleUpload"
      :before-upload="handleBeforeUpload"
      :on-exceed="handleExceed"
      :on-remove="handleRemove"
    >
      <el-icon class="custom-upload__plus"><Plus /></el-icon>

      <!-- 自定义卡片内容：图片缩略图 / 视频缩略图+播放 / 上传进度 / hover 操作 -->
      <template #file="{ file }">
        <div class="cu-item">
          <!-- 回显占位：旧数据接口（GetVideoInfos / getImgAddress）未返回时先转圈，返回后填充结束 -->
          <div v-if="file.loading" class="cu-item__mask cu-item__mask--loading">
            <el-icon class="is-loading cu-item__spinner"><Loading /></el-icon>
          </div>
          <template v-else>
            <!-- 视频：回显用封面图（GetVideoInfos 取，VOD 封面是图片塞进 video 会黑屏）；无封面时
                 url 是真实视频地址（本地上传 blob / 旧 OSS 视频），用 video 缩略图。点击播放走 GetPlayInfoV2 -->
            <template v-if="fileType(file) === 'video'">
              <img
                v-if="file.coverUrl"
                class="cu-item__thumb"
                :src="file.coverUrl"
                alt=""
                @click="handlePreview(file)"
              />
              <video
                v-else
                class="cu-item__thumb"
                :src="file.url"
                preload="metadata"
                muted
                playsinline
                @click="handlePreview(file)"
              ></video>
              <div class="cu-item__play" @click.stop="handlePreview(file)">
                <el-icon><VideoPlay /></el-icon>
              </div>
            </template>
            <!-- 图片：缩略图 -->
            <img
              v-else-if="fileType(file) === 'image'"
              class="cu-item__thumb"
              :src="file.url"
              alt=""
              @click="handlePreview(file)"
            />

            <!-- 上传中：圆形进度遮罩 -->
            <div v-if="file.status === 'uploading'" class="cu-item__mask cu-item__mask--loading">
              <el-progress
                type="circle"
                color="#52c41a"
                :percentage="file.percentage"
                :width="48"
                :stroke-width="4"
                :show-text="false"
              />
            </div>

            <!-- 上传成功：hover 显示预览 / 删除 -->
            <div
              v-else-if="file.status === 'success' && !disabled"
              class="cu-item__mask cu-item__mask--actions"
            >
              <el-icon class="cu-item__action" @click.stop="handlePreview(file)"
                ><ZoomIn
              /></el-icon>
              <el-icon class="cu-item__action" @click.stop="handleDelete(file)"><Delete /></el-icon>
            </div>
          </template>
        </div>
      </template>
      <!-- <template #tip>
        <slot name="tip">
          <div v-if="tipText" class="custom-upload__tip">{{ tipText }}</div>
        </slot>
      </template> -->
    </el-upload>

    <!-- 预览弹窗：仅视频播放 -->
    <el-dialog v-model="previewVisible" :loading="previewLoading" width="620px" align-center>
      <video
        :src="previewUrl"
        controls
        autoplay
        playsinline
        class="custom-upload__preview-media"
      ></video>
    </el-dialog>
    <!-- 图片预览：点击卡片直接打开 el-image 内置全屏查看器（单张，无左右切换） -->
    <el-image-viewer
      v-if="viewerVisible"
      :url-list="[previewUrl]"
      :initial-index="0"
      @close="viewerVisible = false"
      teleported
    />
  </div>
</template>

<script setup>
import { createOSSUploader } from '@/lib/uploadOss'
import { createVodUploader } from '@/lib/uploadVod'
import { getImgAddress } from '@/lib/imageConverter'
import { GetVideoInfos, GetPlayInfoV2 } from '@/api/public'

defineOptions({ name: 'CustomUpload' })
const { t } = useI18n()
const props = defineProps({
  // v-model：OSS key 列表（上传成功后自动追加 key）
  modelValue: { type: Array, default: () => [] },
  // 允许上传的类型：image / video / all
  type: { type: String, default: 'all' },
  // 自定义 accept 过滤，为空时按 type 自动推导
  accept: { type: String, default: '' },
  // 是否支持多选
  multiple: { type: Boolean, default: true },
  // 上传数量上限，0 表示不限制
  limit: { type: Number, default: 0 },
  // 单文件大小上限（MB），0 表示不限制
  maxSize: { type: Number, default: 0 },
  // 是否禁用
  disabled: { type: Boolean, default: false },
  // 媒体类型映射（osskey/videoId → 'image' | 'video'），弹窗从后端 attachmentlist 的 type 字段回填。
  // 回显的 VOD 视频 name 是 videoId（无扩展名），不能靠文件名判断类型，必须用它区分
  types: { type: Object, default: () => ({}) },
})

const emit = defineEmits(['update:modelValue', 'success', 'error', 'uploading-change'])

// el-upload 实例与文件列表
const uploadRef = ref(null)
const fileList = ref([])

// 上传中状态：OSS 与 VOD 两套上传器共用计数，全部归零才视为结束
const uploading = ref(false)
let activeUploadCount = 0
const onAnyStateChange = (val) => {
  activeUploadCount = Math.max(0, activeUploadCount + (val ? 1 : -1))
  const isActive = activeUploadCount > 0
  uploading.value = isActive
  emit('uploading-change', isActive)
}

// 预览状态：图片走 el-image 全屏查看器，视频走弹窗播放
const viewerVisible = ref(false)
const previewVisible = ref(false)
const previewUrl = ref('') //预览url
const previewLoading = ref(false) //预览加载
// 类型文案
const TYPE_TEXT = { image: t('upload.image.title'), video: t('upload.video.title') }

// 创建 OSS 上传器：图片走 OSS PostObject，目录由服务端策略 dir 决定 + 上报上传开始/结束状态
const uploader = createOSSUploader({ onStateChange: onAnyStateChange })

// 视频走阿里云 VOD（modelValue 存 videoId）：与图片一致"个是个的"——
// 每个视频文件各自创建独立上传器（独立 SDK client / 看门狗 / 状态机），
// 并发上传、互不干扰，单个失败或超时不影响其他视频；
// 卸载时统一 cancel 集合里的在途上传器
const videoUploaders = new Set()

// 根据 type 推导 accept
const acceptStr = computed(() => {
  if (props.accept) return props.accept
  if (props.type === 'image') return 'image/*'
  if (props.type === 'video') return 'video/*'
  return 'image/*,video/*'
})

// 达到数量上限时隐藏「+」触发按钮
const showTrigger = computed(() => !props.limit || fileList.value.length < props.limit)

// 提示文案
const tipText = computed(() => {
  if (props.type === 'image') return t('upload.image.tip')
  if (props.type === 'video') return t('upload.video.tip')
  return t('upload.outer.tip')
})

/**
 * 判断文件的媒体类型：优先用 MIME（slot 文件对象取 raw.type），MIME 缺失时按扩展名兜底
 * 模板渲染依赖此函数而非 file.mediaType，避免部分文件 raw.type 为空导致误显示"文件占位"
 * @param {Object|File} file 文件对象（slot 的 uploadFile / 原生 File / { raw, name }）
 * @returns {'image'|'video'|'file'}
 */
const getMediaType = (file) => {
  // slot 文件对象带 raw，原生 File 直接带 type
  const f = file && file.raw ? file.raw : file
  const type = (f && f.type) || ''
  if (type.startsWith('image/')) return 'image'
  if (type.startsWith('video/')) return 'video'
  const name = (file && (file.name || file.osskey || '')) || ''
  if (/\.(jpg|jpeg|png|gif|webp|bmp|svg|avif)$/i.test(name)) return 'image'
  if (/\.(mp4|webm|ogg|mov|m4v|avi)$/i.test(name)) return 'video'
  return 'file'
}

// 卡片分类：优先用上传/回显时记录的 mediaType。
// 回显的 VOD 视频 name 是 videoId（无扩展名、无 MIME），getMediaType 会误判为 file，必须用 mediaType
const fileType = (file) => (file && file.mediaType) || getMediaType(file)

// 旧 OSS 视频 key 识别（扩展名兜底，兼容 VOD 功能上线前上传的老视频）
const isVideoKey = (k) => /\.(mp4|webm|ogg|mov|m4v|avi)$/i.test(String(k || ''))

// 上传前校验类型与大小，并标记媒体类型便于卡片渲染
const handleBeforeUpload = (rawFile) => {
  const uploadFile = fileList.value.find((f) => f.uid === rawFile.uid)
  const mediaType = getMediaType(rawFile)
  if (uploadFile) uploadFile.mediaType = mediaType

  // 类型校验
  const typeAllowed =
    props.type === 'all' ? mediaType === 'image' || mediaType === 'video' : mediaType === props.type
  if (!typeAllowed) {
    const tip =
      props.type === 'all'
        ? t('upload.message.all')
        : t('upload.message.alone', { type: TYPE_TEXT[props.type] })
    ElNotification({
      message: tip,
      type: 'warning',
    })
    return false
  }
  // 大小校验
  if (props.maxSize > 0 && rawFile.size > props.maxSize * 1024 * 1024) {
    ElNotification({
      message: t('upload.message.size', { count: props.maxSize }),
      type: 'warning',
    })
    return false
  }
  return true
}

// 合并当前列表中的 key 到 v-model（避免并发上传时基于旧 props 相互覆盖）
const mergeKeys = () => [
  ...new Set([...props.modelValue, ...fileList.value.filter((f) => f.osskey).map((f) => f.osskey)]),
]

// 自定义上传：视频走 VOD 上传器、图片走 OSS 上传器（成功后由 el-upload 回调 onSuccess）
const handleUpload = async ({ file, onProgress }) => {
  const uploadFile = fileList.value.find((f) => f.uid === file.uid)
  const mediaType = getMediaType(file)
  // 上传一开始就标记 uploading，让加载遮罩立即出现（EP 默认要等首个进度事件才切换状态）
  if (uploadFile) {
    uploadFile.status = 'uploading'
    uploadFile.mediaType = mediaType
  }
  // 视频的独立上传器（图片为 null，直接走共享无状态 OSS 上传器）
  let vup = null
  try {
    // el-upload http-request 自带 onProgress，统一转发给上传器的进度回调（视频/图片共用）。
    // ⚠️ 不能只依赖 el-upload 内部 handleProgress 更新 file.percentage——一旦它没被触发或抛异常，
    // 就会出现"console 有进度日志、进度圈却不动"。这里直接写 uploadFile.percentage 兜底驱动圆圈，
    // el-upload 的 onProgress 只做旁路转发（异常也吞掉，不影响主链路）
    const fwdProgress = {
      onProgress: ({ percent }) => {
        if (uploadFile) uploadFile.percentage = Math.round(percent || 0)
        if (typeof onProgress === 'function') {
          try {
            onProgress({ percent })
          } catch (e) {
            console.log('[CUSTOM-UPLOAD] el-upload onProgress 转发异常：', e && e.message)
          }
        }
      },
    }
    // 视频走 VOD（modelValue 存 videoId）：每个视频独立建上传器进集合，并发互不干扰；
    // 图片走 OSS（存 OSS key）：共享无状态上传器，各传各的
    if (mediaType === 'video') {
      vup = createVodUploader({ onStateChange: onAnyStateChange })
      videoUploaders.add(vup)
    }
    const result = vup
      ? await vup.upload(file, fwdProgress)
      : await uploader.upload(file, null, fwdProgress)
    if (uploadFile) {
      uploadFile.osskey = result.videoId || result.key
      uploadFile.mediaType = mediaType
    }
    emit('update:modelValue', mergeKeys())
    // 成功回调携带媒体类型 + key（视频为 videoId、图片为 OSS key），父组件据此区分并记录类型
    emit('success', {
      ...result,
      key: result.videoId || result.key,
      type: mediaType,
    })
    return result
  } catch (err) {
    // 用户主动取消：不弹错误，把这一项从列表移除
    if (err?.code === 'UPLOAD_CANCELLED') {
      if (uploadFile) uploadRef.value?.handleRemove(uploadFile)
      throw err
    }
    ElNotification({
      message: `${t('upload.message.err')}：${err && err.message ? err.message : t('upload.message.pleaseTryAgain')}`,
      type: 'error',
    })
    emit('error', err)
    // 抛出让 el-upload 走 onError 移除失败项
    throw err
  } finally {
    // 上传结束（成功/失败）从集合移除，实例随即被回收
    if (vup) videoUploaders.delete(vup)
  }
}

// 超过数量上限
const handleExceed = () => {
  ElNotification({
    message: t('upload.message.mostUpload', { count: props.limit }),
    type: 'warning',
  })
}

// 删除文件：同步从 v-model 移除对应的 OSS key
const handleRemove = (file) => {
  if (file && file.osskey) {
    emit(
      'update:modelValue',
      props.modelValue.filter((k) => k !== file.osskey),
    )
  }
}

// 卡片删除按钮：交给 el-upload 统一处理移除
const handleDelete = (file) => {
  if (uploadRef.value) {
    uploadRef.value.handleRemove(file)
  }
}

// 懒加载视频播放地址：已有缓存则复用，否则调 GetPlayInfoV2（单视频，一次一个 video_id）取播放地址并缓存到 file.playUrl
const ensurePlayUrl = async (file) => {
  if (file.playUrl) return file.playUrl
  if (!file.videoId) return ''
  try {
    // 契约：GetPlayInfoV2 单视频返回 { play_url }，直接取，不再做数组/list 猜测
    const { data } = await GetPlayInfoV2({ video_id: file.videoId })
    const url = (data && data.play_url) || ''
    if (url) file.playUrl = url
    return url
  } catch {
    // 获取失败不阻塞预览，回退封面/本地地址
    return ''
  }
}

// 预览：图片直接打开 el-image 全屏查看器，视频懒加载 play_url 后弹窗播放
const handlePreview = async (file) => {
  console.log(file, '')
  if (!file || (!file.url && !file.videoId)) return
  previewLoading.value = false
  if (fileType(file) === 'video') {
    let url = await ensurePlayUrl(file)
    previewUrl.value = url
    previewVisible.value = true
  } else {
    previewUrl.value = file.url
    viewerVisible.value = true
  }
  previewLoading.value = true
}

// 批量取 VOD 视频信息（封面/时长），返回 video_id → 信息 的映射。
// 用 GetVideoInfos（支持批量）取封面展示；播放地址不在这里取——点击时用 GetPlayInfoV2（单视频）现取
const fetchVideoCovers = async (keys) => {
  if (!keys.length) return {}
  const map = {}
  try {
    const params = { video_id: keys.join(',') }
    const { data } = await GetVideoInfos(params)
    const list = Array.isArray(data) ? data : data && data.list ? data.list : []
    list.forEach((item) => {
      if (item.video_id) map[item.video_id] = item
    })
  } catch {
    // 取封面失败不阻塞回显，地址留空由卡片占位
  }
  return map
}

// 生成回显项：视频用封面图（无封面时 url 兜底），图片用预签名地址。
// loading=true 时推占位项（status='uploading' + loading，灰底转圈），接口返回后用 settleReplayItem 填充
const pushReplayItem = (k, url, mediaType, coverUrl, playUrl, loading = false) => {
  if (fileList.value.some((f) => f.osskey === k)) return
  fileList.value.push({
    name: k.split('/').pop(),
    url: url || '',
    coverUrl: coverUrl || undefined,
    playUrl: playUrl || '',
    osskey: k,
    videoId: mediaType === 'video' ? k : undefined,
    status: loading ? 'uploading' : 'success',
    loading: loading || undefined,
    mediaType: mediaType || undefined,
  })
}

// 回显占位填充：把异步拿到的 url / 类型写回对应占位项，结束 loading 状态
const settleReplayItem = (k, { url = '', mediaType, coverUrl, playUrl = '' }) => {
  const f = fileList.value.find((i) => i.osskey === k)
  if (!f) return
  f.url = url || ''
  f.mediaType = mediaType
  f.coverUrl = coverUrl || undefined
  f.playUrl = playUrl || ''
  f.videoId = mediaType === 'video' ? k : undefined
  f.loading = false
  f.status = 'success'
}

// 监听外部传入的 key 列表（图片 OSS key / 视频 VOD videoId）：移除已删除项、按类型回显。
// 视频/图片的区分依赖 props.types（弹窗先填 attachTypes 再赋 attachmentlist，顺序安全）
watch(
  () => props.modelValue,
  async (keys) => {
    console.log(keys, 'keys')
    const keyList = keys || []
    const keySet = new Set(keyList)
    // 移除不在列表中的成功项（上传中的项保留）
    fileList.value = fileList.value.filter((f) => {
      if (f.status === 'uploading') return true
      if (f.osskey && !keySet.has(f.osskey)) return false
      return true
    })
    // 需要新增回显的 key
    const missing = keyList.filter((k) => !fileList.value.some((f) => f.osskey === k))
    if (missing.length === 0) return

    // 弹窗标记的 video / image；未标记的视为老数据，先探测 VOD 再决定
    const knownVideo = missing.filter((k) => props.types[k] === 'video')
    const knownImage = missing.filter((k) => props.types[k] === 'image')
    const unknown = missing.filter((k) => !props.types[k])

    // 先同步推占位卡片（灰底转圈），接口返回后再填充，避免旧数据等接口走完才"突然"出现
    missing.forEach((k) => pushReplayItem(k, '', '', '', '', true))

    // type 限定媒体范围（before-upload 已按 type 拒绝上传）：image 纯图片、video 纯视频、all 混合。
    // image 无需探测 VOD；video 无需图片预签名兜底
    const mayHaveVideo = props.type === 'all' || props.type === 'video'
    const mayHaveImage = props.type === 'all' || props.type === 'image'
    // 视频：GetVideoInfos 批量取封面；type 允许视频时未标记 key 按视频处理（纯 video 一律视频，all 需命中 VOD）
    const infoMap = mayHaveVideo ? await fetchVideoCovers([...knownVideo, ...unknown]) : {}
    const videoKeys = new Set(
      [...knownVideo, ...(mayHaveVideo ? unknown : [])].filter(
        (k) => props.type === 'video' || infoMap[k] || props.types[k] === 'video',
      ),
    )
    videoKeys.forEach((k) => {
      const item = infoMap[k]
      settleReplayItem(k, {
        mediaType: 'video',
        url: item ? item.cover_url : '',
        coverUrl: item ? item.cover_url : '',
      })
    })

    // 图片/旧数据：type 允许图片时，已知 image + 未命中 VOD 的未知 key 走预签名地址（纯 video 不走图片接口）
    if (!mayHaveImage) return
    const legacyKeys = unknown.filter((k) => !videoKeys.has(k))
    const imgKeys = [...knownImage, ...legacyKeys]
    if (imgKeys.length === 0) return
    let urlMap = {}
    try {
      const list = await getImgAddress(imgKeys.map((k) => ({ osskey: k, level: 1 })))
      list.forEach((item) => {
        urlMap[item.osskey] = item.url
      })
    } catch {
      // 拉取失败不阻塞回显，地址留空由卡片占位
    }
    imgKeys.forEach((k) => {
      const url = urlMap[k] || ''
      // 已在 videoKeys 的（types 标 image 但 VOD 命中）保持视频，避免被图片回显覆盖
      if (videoKeys.has(k)) return
      // 旧 OSS 视频 key（扩展名 mp4 等）：url 是真实视频地址，当视频回显
      const isLegacyVideo = isVideoKey(k)
      settleReplayItem(k, {
        mediaType: isLegacyVideo ? 'video' : 'image',
        url,
        coverUrl: isLegacyVideo ? '' : undefined,
        playUrl: isLegacyVideo ? url : '',
      })
    })
  },
  { immediate: true, deep: true },
)

// 组件卸载时取消进行中的上传（OSS 共享上传器 + 在途视频上传器）
onBeforeUnmount(() => {
  uploader.abort()
  videoUploaders.forEach((vup) => vup.abort())
  videoUploaders.clear()
})

// 暴露上传状态与实例方法
defineExpose({
  uploading,
  uploader,
  clearFiles: () => uploadRef.value && uploadRef.value.clearFiles(),
})
</script>

<style scoped lang="less">
.custom-upload {
  // 达到数量上限时隐藏「+」触发按钮
  // ⚠️ 触发按钮是 el-upload 内部 upload-content 的根节点（类 el-upload--picture-card），
  // 它带的是 el-upload 的 scope id，scoped 选择器匹配不上，必须用 :deep() 穿透，否则 limit 到顶后「+」依然显示
  &.is-limit :deep(.el-upload--picture-card) {
    display: none;
  }

  .custom-upload__plus {
    font-size: 28px;
    color: #8c939d;
  }

  // 提示文案
  .custom-upload__tip {
    margin-top: 6px;
    font-size: 12px;
    color: #909399;
    line-height: 1.5;
  }

  // 卡片内容（填充 el-upload 的 picture-card 容器）
  .cu-item {
    position: relative;
    width: 100%;
    height: 100%;
    overflow: hidden;
    background: #f5f7fa;

    // 图片 / 视频缩略图（绝对定位填满卡片，不参与高度计算，避免撑开导致遮罩偏离）
    .cu-item__thumb {
      position: absolute;
      top: 0;
      left: 0;
      display: block;
      width: 100%;
      height: 100%;
      object-fit: cover;
      cursor: pointer;
    }
    video.cu-item__thumb {
      background: #000;
    }

    // 视频播放按钮遮罩
    .cu-item__play {
      position: absolute;
      inset: 0;
      display: flex;
      align-items: center;
      justify-content: center;
      background: rgba(0, 0, 0, 0.35);
      color: #fff;
      font-size: 32px;
      cursor: pointer;
      transition: background 0.2s;

      &:hover {
        background: rgba(0, 0, 0, 0.55);
      }
    }

    // 遮罩：上传中进度 / hover 操作
    .cu-item__mask {
      position: absolute;
      inset: 0;
      display: flex;
      align-items: center;
      justify-content: center;

      &--loading {
        background: rgba(0, 0, 0, 0.15);

        // 覆盖 Element Plus picture-card 对 .el-progress 的
        // top:50%/left:50%/transform 偏移，否则圆形进度在 flex 居中基础上被再次推走而不居中
        .el-progress {
          position: static;
          top: auto;
          left: auto;
          transform: none;
          width: 48px;
          height: 48px;
          margin: auto;
        }
      }
      &--actions {
        gap: 14px;
        background: rgba(0, 0, 0, 0.5);
        opacity: 0;
        transition: opacity 0.2s;
      }
    }
    &:hover .cu-item__mask--actions {
      opacity: 1;
    }

    // 回显占位：旧数据接口未返回时的转圈图标（配合 el-icon is-loading 旋转动画）
    .cu-item__spinner {
      font-size: 28px;
      color: #fff;
    }

    .cu-item__action {
      font-size: 20px;
      color: #fff;
      cursor: pointer;

      &:hover {
        color: #409eff;
      }
    }
  }
}
</style>

<!-- 预览媒体样式：el-dialog 默认渲染在文档流，需用非 scoped 样式兜底 -->
<style>
.custom-upload__preview-media {
  display: block;
  width: 100%;
  max-height: 70vh;
  object-fit: contain;
}
</style>

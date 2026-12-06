import { httpGet, httpPost } from '@/service/request-http'
//获取配置信息
export function GetConfigInfo(params) {
  return httpGet({
    url: '/api/UserInfoAPI/GetPatientStaticConfigV2',
    params,
  })
}
//获取上传oss信息
export function GetOSSPolicyAndSignForMiniApp(params) {
  return httpGet({
    url: '/api/MiniApp/GetOSSPolicyAndSignForMiniApp',
    params,
  })
}
//获取阿里云图库
export function GeneratePresignedUri(data) {
  return httpPost({
    url: '/api/WXH5Api/BatchGeneratePresignedUri',
    data,
  })
}
/**
 * 获取视频上传STS信息
 * @return {
 * accesskeyid:'', STS KeyID
 * accesskeysecret:'', STS Secret
 * securitytoken:'',
 * expiration:'',
 * }
 * @see http://doc.shensx.com/project/12/interface/api/2195
 */
export function GetCredentials(params) {
  return httpGet({
    url: '/api/ShortVideoApi/GetCredentials',
    params,
  })
}
/**
 * 批量获取视频相关信息
 * @params {
 * video_id:''// 'abc,def' 视频id
 * }
 * @return [
 * {
 *  "video_id": "",视频id
 *  "description": "",视频描述
 *  "cover_url": "",视频封面图
 *  "duration":"",视频持续时间，单位s
 *   }
 * ]
 * @see http://doc.shensx.com/project/12/interface/api/13761
 */
export function GetVideoInfos(params) {
  return httpGet({
    url: '/api/ShortVideoApi/GetVideoInfos',
    params,
  })
}
/**
 * 获取播放凭证
 * @params {
 * video_id:''// 视频id
 * }
 * @return {
 * play_url:''//视频地址
 * }
 */
export function GetPlayInfoV2(params) {
  return httpGet({
    url: '/api/ShortVideoAduitApi/GetPlayInfoV2',
    params,
  })
}

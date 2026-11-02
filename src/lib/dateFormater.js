import { judgeIsEmpty } from '@/utils/tool.js'
import day from 'dayjs'
import utc from 'dayjs/plugin/utc'; // 从已安装的 dayjs 包中引入插件
day.extend(utc); // 注册插件
const rawOffset = day().utcOffset() / 60; // 国外返回真实值，如 -5, 9 [获取当前用户电脑的本地时区，并将其转换为“小时”单位，存入变量中]
// 1. 获取 IANA 时区名称
const timeZoneName = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
// 2. 定义中国所有可能的 IANA 时区标识（涵盖大陆、港澳台）
const chinaTimeZones = [
  'Asia/Shanghai', 'Asia/Beijing', 'Asia/Harbin', 'Asia/Chongqing',
  'Asia/Urumqi', 'Asia/Kashgar', 'Asia/Taipei', 'Asia/Hong_Kong',
  'Asia/Macau', 'Asia/Chungking' // 兼容极老旧系统的写法
];
// 3. 判断是否为中国时区
const isChina = chinaTimeZones.some(name => timeZoneName.includes(name) || timeZoneName === name);
// 结合上面的 isChina 判断
let finalOffset = isChina ? 8 : rawOffset; //上传or获取是 加减的小时

/**
 * @desc //获取减 finalOffset 小时，且将时间戳转为 yyyy-mm-dd
 * @param unix 毫秒级
 * @param format
 * @returns
 */
/*
Math.abs(unix) < 1e10 对生日及1970年1月人无效 */
export function unixToString(unix, format = 'YYYY-MM-DD') {
  if (judgeIsEmpty(unix, true)) {
    return
  }
  // 统一转换为毫秒级时间戳（原函数逻辑保留）
  const timestamp = Math.abs(unix) < 1e10 ? unix * 1000 : unix;
  //非法时间
  if (!day(timestamp).isValid()) {
    return
  }

  return day(timestamp).subtract(finalOffset, 'hour').format(format)
}

//
/**
 * 获取减8小时 返回秒级时间戳
 * @param {Date|string|number}   value 需要转换的时间值，可以是 Date 对象、日期字符串或时间戳[可能是秒级或毫秒级]
 * @param {boolean} [is_full] 精确等级
 * @return {number} 时间戳-秒级
 */
export function getTdate(value) {
  if (judgeIsEmpty(value, true)) {
    return
  }
  if (typeof value === 'string' && !isNaN(+value)) {
    value = +value
  }
  if (typeof value === 'number') {
    // 统一转换为毫秒级时间戳（原函数逻辑保留）
    value = Math.abs(value) < 1e10 ? value * 1000 : value;
  }
  //非法时间
  if (!day(value).isValid()) {
    return
  }
  return day(value).subtract(finalOffset, 'hour').unix()
}
/**
 * @desc 上传加8  --添加 finalOffset 小时 返回秒级时间戳
 * @param {Date|string|number}   value 需要转换的时间值，可以是 Date 对象、日期字符串或时间戳[可能是秒级或毫秒级]
 * @param {boolean} [is_full] 精确等级
 * @return {number} 时间戳-秒级
 */
export function uploadTime(value) {

  if (judgeIsEmpty(value, true)) {
    return
  }

  if (typeof value === 'string' && !isNaN(+value)) {
    value = +value
  }
  if (typeof value === 'number') {
    // 统一转换为毫秒级时间戳（原函数逻辑保留）
    value = Math.abs(value) < 1e10 ? value * 1000 : value;
  }
  //非法时间
  if (!day(value).isValid()) {
    return
  }
  return day(value).add(finalOffset, 'hour').unix()

}
/**
 * @desc /将时间戳转换为yyy-mm-dd
 * @param {number} value 时间戳
 * @param {string} format 格式
 */
export function stringFormater(unix, format = 'YYYY-MM-DD') {
  if (judgeIsEmpty(unix, true)) {
    return
  }
  // 统一转换为毫秒级时间戳（原函数逻辑保留）
  const timestamp = Math.abs(unix) < 1e10 ? unix * 1000 : unix;
  //非法时间
  if (!day(timestamp).isValid()) {
    return
  }
  return day(timestamp).format(format)
}
/**
 * @desc 将时间字符串转换为时间戳
 * @param {*} time
 * @returns  秒级时间戳
 */
export function stringToUnixData(time) {
  if (judgeIsEmpty(time, true)) {
    return
  }
  //非法时间
  if (!day(time).isValid()) {
    return
  }
  return day(time).unix();
}
/**
 *年龄计算
 * @param {*} unix  时间戳 毫秒级
 * @param {*} isType false 虚岁 true周岁
 */
export function calculatedAge(unix, isType = false) {
  let str = day(unix).format('YYYY-MM-DD');
  let r = str.match(/^(\d{1,4})(-|\/)(\d{1,2})\2(\d{1,2})/);
  if (!r) {
    return
  }
  let d = new Date(r[1], r[3] - 1, r[4]);
  let age; //年龄
  if (d.getFullYear() == r[1] && (d.getMonth() + 1) == r[3] && d.getDate() == r[4]) {

    let date = new Date();
    let yearNow = date.getFullYear();
    let monthNow = date.getMonth() + 1;
    let dayNow = date.getDate();

    let largeMonths = [1, 3, 5, 7, 8, 10, 12]; //大月， 用于计算天，只在年月都为零时，天数有效
    let lastMonth = monthNow - 1 > 0 ? monthNow - 1 : 12; // 上一个月的月份
    let isLeapYear = false; // 是否是闰年
    let daysOFMonth; // 当前日期的上一个月多少天

    if ((yearNow % 4 === 0 && yearNow % 100 !== 0) || yearNow % 400 === 0) { // 是否闰年， 用于计算天，只在年月都为零时，天数有效
      isLeapYear = true;
    }

    if (largeMonths.indexOf(lastMonth) > -1) {
      daysOFMonth = 31;
    } else if (lastMonth === 2) {
      if (isLeapYear) {
        daysOFMonth = 29;
      } else {
        daysOFMonth = 28;
      }
    } else {
      daysOFMonth = 30;
    }

    let Y = yearNow - parseInt(r[1]);

    if (isType) {
      //周岁
      let M = monthNow - parseInt(r[3]);
      if (dayNow < parseInt(r[4])) {
        M--;
      }
      if (M < 0) { // 借一年 12个月
        Y--;
        M = M + 12; //
      }
      if (Y < 0) {
        age = 0;

      } else if (Y === 0) {
        age = 0
      } else {
        if (M === 0) {
          age = Y
        } else {
          age = Y
        }
      }
    } else {
      if (Y < 0) {
        age = 0;
      } else if (Y === 0) {
        age = 0
      } else {
        age = Y
      }
    }
    return age
  }
}

/**
 * @desc 将接口中时间戳转换为 日期  {} ,key , 'YYYY-MM-DD'
 * @param {*} data 数据
 * @param {*} date_key 指定key
 * @param {*} format   格式
 * @returns
 */
export function interfaceTimeOrDate(data, date_key, format = 'YYYY-MM-DD') {
  if (data == null || data == undefined) {
    return data
  }
  if (data.constructor == Object) {
    for (let key in data) {
      if (key == date_key) {
        if (data[key] == null || data[key] == '') {
          break
        }
        if (data[key].constructor !== Object || data[key].constructor !== Array) {
          data[key + '_time'] = unixToString(data[key], format)
        } else {
          interfaceTimeOrDate(data[key], date_key, format)
        }
      } else {
        interfaceTimeOrDate(data[key], date_key, format)
      }
    }
  } else if (data.constructor == Array) {
    for (let key in data) {
      interfaceTimeOrDate(data[key], date_key, format)
    }
  }
  return data
}

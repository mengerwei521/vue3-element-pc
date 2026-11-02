/**
 * 判断一个值是否为空（空值、空字符串、空数组、空对象、数字0可选）
 * @param {*} target - 要判断的值
 * @param {boolean} treatZeroAsEmpty - 是否将数字0视为空，默认 false（即0视为非空）
 * @returns {boolean} 为空返回 true，否则返回 false
 */
export function judgeIsEmpty(target, treatZeroAsEmpty = false) {
  // 1. null / undefined
  if (target == null) {
    return true;
  }
  // 2. 字符串和数组：检查长度
  if (typeof target === 'string' || Array.isArray(target)) {
    return target.length === 0;
  }
  // 3. 数字：仅当 target === 0 且 treatZeroAsEmpty 为 true 时视为空
  if (typeof target === 'number') {
    if (target === 0) {
      return treatZeroAsEmpty;
    }
    // NaN、Infinity、非零数字均视为非空
    return false;
  }
  // 4. 对象（此时 target 一定不是 null，无需再判断 target !== null）
  if (typeof target === 'object') {
    // Date / RegExp 视为有内容，非空
    if (target instanceof Date || target instanceof RegExp) {
      return false;
    }
    // Map / Set 判断 size
    if (target instanceof Map || target instanceof Set) {
      return target.size === 0;
    }
    // 普通对象或其他类对象：判断自身可枚举属性数量
    return Object.keys(target).length === 0;
  }
  // 5. 其他类型（布尔、函数、Symbol、BigInt等）均视为非空
  return false;
}

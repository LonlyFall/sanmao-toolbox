/** 轻量 UI 工具：状态栏高度、rpx 换算、轻震动、统一 toast */

let sysCache = null;

export function sys() {
  if (!sysCache) {
    try {
      sysCache = uni.getSystemInfoSync();
    } catch (e) {
      sysCache = { windowWidth: 375, statusBarHeight: 24, platform: 'devtools' };
    }
  }
  return sysCache;
}

export function statusBarHeight() {
  return sys().statusBarHeight || 0;
}

export function rpx(n) {
  return uni.upx2px(n);
}

export function toast(title) {
  uni.showToast({ title, icon: 'none', duration: 1800 });
}

export function haptic() {
  try {
    uni.vibrateShort({ type: 'light' });
  } catch (e) {
    /* 部分机型不支持 */
  }
}

export function go(url) {
  uni.navigateTo({
    url,
    fail: () => uni.redirectTo({ url })
  });
}

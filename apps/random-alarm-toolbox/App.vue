<script>
import * as store from './common/store/alarm-store.js';
import * as todoStore from './common/store/todo-store.js';
import * as auth from './common/store/auth-store.js';
import { verify } from './common/agent/api/auth.js';
import * as native from './common/native/android.js';

export default {
  data() {
    return {};
  },
  onLaunch() {
    store.init();
    todoStore.init();
    auth.init();
    // 重装/清理后本地提醒会丢，启动时按存盘重排一遍（幂等）
    if (native.rescheduleReminders) native.rescheduleReminders();
    // 闹钟把应用拉起来时，直接进响铃页
    if (store.state.firing) {
      setTimeout(() => this.gotoRing(), 500);
    }
    // 本地有 token 时用 /api/me 校验，失效就清掉并引导重新登录
    this.checkLogin();
  },
  onShow() {
    this.handleRoute();
    store.refreshPermissions();
    const fired = store.tick();
    if (fired) {
      this.gotoRing();
    } else if (store.state.firing) {
      this.gotoRing();
    }
    this.startTicker();
  },
  onHide() {
    this.stopTicker();
  },
  methods: {
    /** 启动时校验本地登录态；只有服务端明确失效才清 token 并去登录页 */
    async checkLogin() {
      if (!auth.state.token) return;
      const r = await verify(todoStore.state.config.gatewayBase);
      if (r.state !== 'expired') return;
      setTimeout(() => {
        const pages = getCurrentPages();
        const cur = pages.length ? pages[pages.length - 1].route : '';
        if (cur && cur.indexOf('pages/auth/') === 0) return;
        uni.showToast({ title: '登录已过期，请重新登录', icon: 'none' });
        uni.navigateTo({ url: '/pages/auth/login' });
      }, 600);
    },
    /** 小组件/提醒通知点进来时，直接落到对应页面 */
    handleRoute() {
      if (!native.consumeRoute) return;
      const route = native.consumeRoute();
      if (route === 'todo-edit') {
        setTimeout(() => {
          uni.navigateTo({ url: '/pages/todo/edit' });
        }, 300);
      } else if (route === 'todo') {
        setTimeout(() => {
          uni.navigateTo({ url: '/pages/todo/index' });
        }, 300);
      }
    },
    startTicker() {
      this.stopTicker();
      // 应用在前台时用 JS 兜底，原生闹钟没权限也不至于完全哑火
      this._timer = setInterval(() => {
        const fired = store.tick();
        if (fired) this.gotoRing();
      }, 3000);
    },
    stopTicker() {
      if (this._timer) clearInterval(this._timer);
      this._timer = null;
    },
    gotoRing() {
      const pages = getCurrentPages();
      const cur = pages.length ? pages[pages.length - 1].route : '';
      if (cur && cur.indexOf('alarm/ring') >= 0) return;
      uni.reLaunch({ url: '/pages/alarm/ring' });
    }
  }
};
</script>

<style>
/* ==================================================================
   全局设计变量与基础样式
   暖白底 + 纯白卡片 + 墨黑正文 + 橙红强调，尽量少的装饰
   ================================================================== */

page {
  background-color: #f5f4f1;
  color: #16181a;
  font-family: -apple-system, BlinkMacSystemFont, 'PingFang SC', 'Source Han Sans SC',
    'Noto Sans CJK SC', 'Microsoft YaHei', sans-serif;
  font-size: 28rpx;
  line-height: 1.5;
  -webkit-font-smoothing: antialiased;
}

view,
text {
  box-sizing: border-box;
}

.page {
  min-height: 100vh;
  padding: 0 32rpx 70rpx;
}

/* ---------- 自定义导航 ---------- */
.nav {
  display: flex;
  align-items: center;
  height: 88rpx;
}

.nav-back {
  width: 64rpx;
  height: 64rpx;
  border-radius: 50%;
  background: #ffffff;
  border: 1rpx solid #eae7e1;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 30rpx;
  color: #16181a;
}

.nav-back:active {
  background: #f0eee9;
}

.nav-title {
  flex: 1;
  text-align: center;
  font-size: 32rpx;
  font-weight: 600;
  letter-spacing: 0.5rpx;
}

.nav-right {
  min-width: 64rpx;
  text-align: right;
  font-size: 26rpx;
  color: #6e7276;
}

/* ---------- 卡片 ---------- */
.card {
  background: #ffffff;
  border-radius: 28rpx;
  border: 1rpx solid #edeae4;
  box-shadow: 0 2rpx 14rpx rgba(22, 24, 26, 0.025);
  overflow: hidden;
}

.card-pad {
  padding: 28rpx 26rpx;
}

/* ---------- 行 ---------- */
.row {
  display: flex;
  align-items: center;
  padding: 28rpx 26rpx;
  position: relative;
}

.row-line::before {
  content: '';
  position: absolute;
  left: 26rpx;
  right: 26rpx;
  top: 0;
  height: 1rpx;
  background: #f2efe9;
}

.row-main {
  flex: 1;
  min-width: 0;
}

.row-title {
  display: block;
  font-size: 28rpx;
  color: #16181a;
  font-weight: 500;
}

.row-sub {
  display: block;
  font-size: 22rpx;
  color: #8a8e92;
  margin-top: 6rpx;
  line-height: 1.45;
}

.row-value {
  font-size: 26rpx;
  color: #6e7276;
  margin-left: 16rpx;
}

.arrow {
  font-size: 26rpx;
  color: #bcbab5;
  margin-left: 10rpx;
}

/* ---------- 按钮 ---------- */
.btn {
  height: 96rpx;
  border-radius: 24rpx;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 30rpx;
  font-weight: 600;
  letter-spacing: 1rpx;
}

.btn:active {
  opacity: 0.86;
}

.btn-primary {
  background: #16181a;
  color: #ffffff;
}

.btn-accent {
  background: #f0562b;
  color: #ffffff;
}

.btn-ghost {
  background: #ffffff;
  border: 1rpx solid #e6e2db;
  color: #16181a;
}

.btn-sm {
  height: 64rpx;
  border-radius: 32rpx;
  font-size: 24rpx;
  padding: 0 28rpx;
  font-weight: 500;
}

/* ---------- 标签 ---------- */
.chip {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 56rpx;
  padding: 0 20rpx;
  border-radius: 28rpx;
  background: #f3f1ec;
  color: #6e7276;
  font-size: 24rpx;
  border: 1rpx solid transparent;
}

.chip-on {
  background: #16181a;
  color: #ffffff;
}

.chip-accent {
  background: #ffede5;
  color: #d8481f;
  border-color: #ffd8c8;
}

/* ---------- 文本 ---------- */
.mono {
  font-family: 'SF Mono', 'Roboto Mono', Menlo, Consolas, monospace;
  font-variant-numeric: tabular-nums;
  letter-spacing: 1rpx;
}

.muted {
  color: #8a8e92;
}

.faint {
  color: #a8abae;
}

.section-title {
  font-size: 24rpx;
  color: #8a8e92;
  font-weight: 500;
  letter-spacing: 2rpx;
  margin: 36rpx 8rpx 16rpx;
}

.divider {
  height: 1rpx;
  background: #f2efe9;
  margin: 0 26rpx;
}

/* ---------- 开关 ---------- */
.switch {
  width: 92rpx;
  height: 52rpx;
  border-radius: 26rpx;
  background: #dcd9d3;
  padding: 4rpx;
  transition: background 0.18s ease;
  flex-shrink: 0;
}

.switch-on {
  background: #f0562b;
}

.switch-knob {
  width: 44rpx;
  height: 44rpx;
  border-radius: 50%;
  background: #ffffff;
  box-shadow: 0 2rpx 6rpx rgba(0, 0, 0, 0.16);
  transition: transform 0.18s ease;
}

.switch-knob-on {
  transform: translateX(40rpx);
}

.safe-bottom {
  height: env(safe-area-inset-bottom);
}
</style>

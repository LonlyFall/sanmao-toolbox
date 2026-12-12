<template>
  <view class="page home">
    <view :style="{ height: statusBar + 'px' }"></view>

    <!-- 顶部品牌区 -->
    <view class="hero">
      <view class="hero-top">
        <view class="brand">
          <view class="brand-mark">
            <text class="brand-char">猫</text>
          </view>
          <view class="brand-text">
            <text class="brand-name">三猫工具箱</text>
            <text class="brand-sub">MMBOX · 轻量工具集</text>
          </view>
        </view>
        <view class="perm-chip" @click="goPermissions">
          <view class="perm-dot" :class="permDotClass"></view>
          <text class="perm-text">{{ permChipText }}</text>
        </view>
      </view>
    </view>

    <!-- 当前状态 -->
    <view class="status-card" :class="{ 'status-on': enabled }">
      <view class="status-head">
        <view class="status-tag">
          <view class="tag-dot" :class="{ live: enabled }"></view>
          <text>{{ enabled ? '随机闹钟运行中' : '随机闹钟未开启' }}</text>
        </view>
        <view class="switch" :class="{ 'switch-on': enabled }" @click="toggle">
          <view class="switch-knob" :class="{ 'switch-knob-on': enabled }"></view>
        </view>
      </view>

      <view v-if="enabled && plan" class="status-body">
        <text class="rest-text">好好休息</text>
        <view class="status-meta">
          <text class="meta-day">{{ planDay }}</text>
          <text class="meta-sep">·</text>
          <text class="meta-count">{{ windowText }}</text>
        </view>
      </view>

      <view v-else-if="enabled" class="status-body">
        <text class="big-time-empty">暂无可排的时段</text>
        <view class="status-meta">
          <text class="meta-day">检查时间区间或重复规则</text>
        </view>
      </view>

      <view v-else class="status-body">
        <text class="big-time-empty">该起床时会叫你</text>
        <view class="status-meta">
          <text class="meta-day">{{ windowText }} 之间随机</text>
        </view>
      </view>

      <view class="status-actions">
        <view class="mini-btn" @click="goAlarm">
          <text>{{ enabled ? '查看与调整' : '去设置' }}</text>
        </view>
        <view v-if="enabled" class="mini-btn ghost" @click="reshuffle">
          <text>重抽一次</text>
        </view>
      </view>
    </view>

    <!-- 权限提示条 -->
    <view v-if="permWarning" class="warn-bar" @click="goPermissions">
      <view class="warn-icon">!</view>
      <text class="warn-text">{{ permWarning }}</text>
      <text class="warn-action">去处理 ›</text>
    </view>

    <!-- 工具列表 -->
    <view class="section-head">
      <text class="section-name">工具</text>
      <text class="section-count">{{ readyCount }} / {{ tools.length }} 已上线</text>
    </view>

    <view class="grid">
      <view
        v-for="tool in tools"
        :key="tool.id"
        class="tool"
        :class="{ 'tool-soon': !tool.ready }"
        @click="openTool(tool)"
      >
        <view class="tool-icon" :style="{ background: tool.bg }">
          <text :style="{ color: tool.color }">{{ tool.char }}</text>
        </view>
        <view class="tool-info">
          <text class="tool-name">{{ tool.name }}</text>
          <text class="tool-desc">{{ tool.desc }}</text>
        </view>
        <view v-if="tool.ready" class="tool-badge live">可用</view>
        <view v-else class="tool-badge">待开发</view>
      </view>
    </view>

    <view class="foot">
      <text class="foot-version">v{{ appVersion }} · {{ deviceText }}</text>
    </view>
  </view>
</template>

<script>
import * as store from '../../common/store/alarm-store.js';
import { minutesToHM, dayLabel } from '../../common/core/format.js';
import { statusBarHeight, toast } from '../../common/ui.js';

export default {
  data() {
    return {
      statusBar: statusBarHeight(),
      now: Date.now(),
      tools: [
        {
          id: 'alarm',
          name: '随机闹钟',
          desc: '午睡随机响铃',
          char: '闹',
          bg: '#FFEDE5',
          color: '#D8481F',
          ready: true,
          url: '/pages/alarm/index'
        },
        {
          id: 'todo',
          name: '智能待办',
          desc: '结合天气给建议',
          char: '办',
          bg: '#EAF6EE',
          color: '#2E7D5B',
          ready: true,
          url: '/pages/todo/index'
        },
        {
          id: 'pomodoro',
          name: '番茄钟',
          desc: '专注 / 休息自动轮转',
          char: '番',
          bg: '#EAF0FF',
          color: '#3B5BDB',
          ready: false
        },
        {
          id: 'noise',
          name: '白噪音',
          desc: '雨声、风扇、图书馆',
          char: '噪',
          bg: '#E8F5EC',
          color: '#2E7D5B',
          ready: false
        },
        {
          id: 'convert',
          name: '单位换算',
          desc: '常用单位一次换完',
          char: '换',
          bg: '#F1EDF9',
          color: '#6C4AB6',
          ready: false
        }
      ]
    };
  },
  computed: {
    cfg() {
      return store.state.config;
    },
    plan() {
      return store.state.plan;
    },
    enabled() {
      return !!this.cfg.enabled;
    },
    windowText() {
      return minutesToHM(this.cfg.window.start) + ' — ' + minutesToHM(this.cfg.window.end);
    },
    planDay() {
      return this.plan ? dayLabel(this.plan.at, this.now) : '';
    },
    permDotClass() {
      const p = store.state.perm;
      if (!p.supported) return 'dot-grey';
      return p.critical.length ? 'dot-warn' : 'dot-ok';
    },
    permChipText() {
      const p = store.state.perm;
      if (!p.supported) return '预览模式';
      return p.critical.length ? p.critical.length + ' 项待设置' : '权限就绪';
    },
    permWarning() {
      const p = store.state.perm;
      if (!p.supported) return '当前平台仅支持预览抽签，系统闹钟需在 Android 真机运行';
      if (!p.critical.length) return '';
      const names = p.critical.map((i) => i.title).join(' · ');
      return '建议先开启：' + names;
    },
    readyCount() {
      return this.tools.filter((t) => t.ready).length;
    },
    deviceText() {
      const d = this.cfg ? store.state.device : null;
      if (!d || !d.model) return '预览模式';
      return (d.brand || '') + ' ' + (d.model || '');
    },
    appVersion() {
      const d = store.state.device;
      return (d && d.version) || '1.1.11';
    }
  },
  onShow() {
    store.refreshPermissions();
    this.now = Date.now();
    this.startTimer();
  },
  onHide() {
    this.stopTimer();
  },
  onUnload() {
    this.stopTimer();
  },
  methods: {
    startTimer() {
      this.stopTimer();
      this._t = setInterval(() => {
        this.now = Date.now();
      }, 1000);
    },
    stopTimer() {
      if (this._t) clearInterval(this._t);
      this._t = null;
    },
    toggle() {
      if (this.enabled) {
        store.setEnabled(false);
        toast('已关闭随机闹钟');
        return;
      }
      const p = store.state.perm;
      const run = () => {
        const plan = store.setEnabled(true);
        if (plan) {
          toast('已开启，到点才揭晓');
        } else {
          toast('没有可排的时段，请检查时间区间');
        }
      };
      if (p.supported && p.critical.length) {
        uni.showModal({
          title: '还有权限没开',
          content: '缺：' + p.critical.map((i) => i.title).join('、') + '。现在开启可能响不响。',
          confirmText: '仍然开启',
          cancelText: '去设置',
          success: (res) => {
            if (res.confirm) run();
            else this.goPermissions();
          }
        });
      } else {
        run();
      }
    },
    reshuffle() {
      const p = store.reshuffle();
      if (p) {
        toast('已重新抽签');
      } else {
        toast('当前没有可排的时段');
      }
    },
    goAlarm() {
      uni.navigateTo({ url: '/pages/alarm/index' });
    },
    goSettings() {
      uni.navigateTo({ url: '/pages/alarm/settings' });
    },
    goPermissions() {
      uni.navigateTo({ url: '/pages/permissions/index' });
    },
    openTool(tool) {
      if (!tool.ready) {
        toast('这个工具还在路上');
        return;
      }
      uni.navigateTo({ url: tool.url });
    }
  }
};
</script>

<style scoped>
.home {
  display: flex;
  flex-direction: column;
  min-height: 100vh;
  padding-bottom: 60rpx;
}

.hero {
  padding: 28rpx 0 24rpx;
}

.hero-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.brand {
  display: flex;
  align-items: center;
}

.brand-mark {
  width: 64rpx;
  height: 64rpx;
  border-radius: 18rpx;
  background: #16181a;
  display: flex;
  align-items: center;
  justify-content: center;
  margin-right: 16rpx;
}

.brand-char {
  color: #ff8b5e;
  font-size: 30rpx;
  font-weight: 600;
}

.brand-text {
  display: flex;
  flex-direction: column;
}

.brand-name {
  font-size: 30rpx;
  font-weight: 600;
  letter-spacing: 0.5rpx;
}

.brand-sub {
  font-size: 20rpx;
  color: #a8abae;
  letter-spacing: 1.6rpx;
  margin-top: 2rpx;
}

.perm-chip {
  display: flex;
  align-items: center;
  height: 52rpx;
  padding: 0 18rpx;
  border-radius: 26rpx;
  background: #ffffff;
  border: 1rpx solid #ece9e3;
}

.perm-dot {
  width: 12rpx;
  height: 12rpx;
  border-radius: 50%;
  margin-right: 8rpx;
}

.dot-ok {
  background: #2e9e6b;
}
.dot-warn {
  background: #e08a1e;
}
.dot-grey {
  background: #c2c0bb;
}

.perm-text {
  font-size: 22rpx;
  color: #6e7276;
}

/* ---------- 状态卡 ---------- */
.status-card {
  background: #16181a;
  border-radius: 32rpx;
  padding: 30rpx 28rpx 24rpx;
  color: #ffffff;
  margin-top: 8rpx;
}

.status-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.status-tag {
  display: flex;
  align-items: center;
  font-size: 22rpx;
  color: rgba(255, 255, 255, 0.62);
  letter-spacing: 1rpx;
}

.tag-dot {
  width: 12rpx;
  height: 12rpx;
  border-radius: 50%;
  background: rgba(255, 255, 255, 0.32);
  margin-right: 10rpx;
}

.tag-dot.live {
  background: #ff7a45;
}

.status-body {
  padding: 26rpx 0 8rpx;
}

.rest-text {
  display: block;
  font-size: 68rpx;
  line-height: 1.25;
  font-weight: 600;
  color: #ffffff;
  letter-spacing: 3rpx;
}

.big-time-empty {
  font-size: 44rpx;
  font-weight: 600;
  color: #ffffff;
  letter-spacing: 0.5rpx;
}

.status-meta {
  display: flex;
  align-items: center;
  margin-top: 12rpx;
  font-size: 24rpx;
  color: rgba(255, 255, 255, 0.55);
}

.meta-sep {
  margin: 0 10rpx;
}

.status-actions {
  display: flex;
  margin-top: 16rpx;
}

.mini-btn {
  height: 64rpx;
  padding: 0 28rpx;
  border-radius: 32rpx;
  background: #ffffff;
  color: #16181a;
  font-size: 24rpx;
  font-weight: 600;
  display: flex;
  align-items: center;
  margin-right: 14rpx;
}

.mini-btn.ghost {
  background: rgba(255, 255, 255, 0.1);
  color: rgba(255, 255, 255, 0.86);
}

.mini-btn:active {
  opacity: 0.82;
}

/* ---------- 警告条 ---------- */
.warn-bar {
  display: flex;
  align-items: center;
  margin-top: 20rpx;
  padding: 20rpx 22rpx;
  background: #fff5e8;
  border: 1rpx solid #f8e2c4;
  border-radius: 20rpx;
}

.warn-icon {
  width: 32rpx;
  height: 32rpx;
  border-radius: 50%;
  background: #e08a1e;
  color: #ffffff;
  font-size: 20rpx;
  font-weight: 700;
  display: flex;
  align-items: center;
  justify-content: center;
  margin-right: 12rpx;
  flex-shrink: 0;
}

.warn-text {
  flex: 1;
  font-size: 22rpx;
  color: #8a5a13;
  line-height: 1.45;
}

.warn-action {
  font-size: 22rpx;
  color: #b56a0f;
  font-weight: 600;
  margin-left: 10rpx;
}

/* ---------- 工具网格 ---------- */
.section-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  margin: 40rpx 8rpx 18rpx;
}

.section-name {
  font-size: 30rpx;
  font-weight: 600;
}

.section-count {
  font-size: 22rpx;
  color: #a8abae;
}

.grid {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
}

.tool {
  width: 335rpx;
  background: #ffffff;
  border: 1rpx solid #edeae4;
  border-radius: 26rpx;
  padding: 24rpx 22rpx 22rpx;
  margin-bottom: 20rpx;
  position: relative;
}

.tool:active {
  background: #fbfaf8;
}

.tool-soon {
  background: #faf9f6;
}

.tool-soon:active {
  background: #faf9f6;
}

.tool-icon {
  width: 72rpx;
  height: 72rpx;
  border-radius: 20rpx;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 34rpx;
  font-weight: 600;
  margin-bottom: 18rpx;
}

.tool-info {
  display: flex;
  flex-direction: column;
}

.tool-name {
  font-size: 28rpx;
  font-weight: 600;
}

.tool-desc {
  font-size: 21rpx;
  color: #9a9d9f;
  margin-top: 6rpx;
  line-height: 1.4;
}

.tool-badge {
  position: absolute;
  right: 20rpx;
  top: 22rpx;
  font-size: 18rpx;
  color: #b0b2b4;
  background: #f3f1ec;
  padding: 4rpx 10rpx;
  border-radius: 8rpx;
}

.tool-badge.live {
  color: #d8481f;
  background: #ffede5;
}

/* ---------- 页脚 ---------- */
.foot {
  display: flex;
  flex-direction: column;
  align-items: center;
  margin-top: auto;
  padding-top: 48rpx;
}

.foot-version {
  font-size: 20rpx;
  color: #b6b4af;
  letter-spacing: 0.6rpx;
}
</style>

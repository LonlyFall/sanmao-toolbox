<template>
  <view class="page">
    <view :style="{ height: statusBar + 'px' }"></view>

    <view class="nav">
      <view class="nav-back" @click="back">‹</view>
      <text class="nav-title">权限自检</text>
      <view class="nav-right" @click="refresh">刷新</view>
    </view>

    <!-- 总览 -->
    <view class="hero-card">
      <view class="hero-left">
        <text class="hero-num mono">{{ snap.okCount }}<text class="hero-total">/{{ snap.total || '—' }}</text></text>
        <text class="hero-label">{{ heroLabel }}</text>
      </view>
      <view class="hero-right">
        <text class="hero-desc">{{ heroDesc }}</text>
      </view>
    </view>

    <!-- 设备 -->
    <view class="device-row">
      <text class="device-name">{{ deviceName }}</text>
      <text class="device-meta">{{ deviceMeta }}</text>
    </view>

    <!-- 权限项 -->
    <view class="perm-list">
      <view v-for="item in snap.items" :key="item.id" class="perm-item">
        <view class="perm-head">
          <view class="status-dot" :class="'st-' + item.status"></view>
          <text class="perm-title">{{ item.title }}</text>
          <text class="perm-level" v-if="item.level === 'required'">必需</text>
          <text class="perm-level soft" v-else>建议</text>
          <view class="perm-btn" :class="{ 'perm-btn-quiet': item.status === 'granted' }" @click="act(item)">
            <text>{{ item.status === 'granted' ? '已开启' : item.action }}</text>
          </view>
        </view>
        <text class="perm-desc">{{ item.desc }}</text>

        <view v-if="item.id === 'autostart' && item.status !== 'granted'" class="confirm-row" @click="confirmAuto">
          <text>我已在系统里开启，手动确认</text>
        </view>
      </view>
    </view>

    <!-- iQOO 指引 -->
    <view class="guide-card" v-if="isVivo">
      <text class="guide-title">iQOO / vivo 额外三步</text>
      <view class="guide-step">
        <text class="step-no">1</text>
        <text class="step-text">设置 → 应用与权限 → 权限管理 → 自启动，找到「三猫工具箱」并打开</text>
      </view>
      <view class="guide-step">
        <text class="step-no">2</text>
        <text class="step-text">设置 → 电池 → 后台耗电管理，把本应用设为「允许后台高耗电」</text>
      </view>
      <view class="guide-step">
        <text class="step-no">3</text>
        <text class="step-text">最近任务里下拉本应用卡片加锁，避免被一键清理</text>
      </view>
      <text class="guide-note">
        自启动没有系统接口可查，开启后回来手动确认一次。
      </text>
    </view>

    <view class="safe-bottom"></view>
  </view>
</template>

<script>
import * as store from '../../common/store/alarm-store.js';
import * as perms from '../../common/native/permissions.js';
import { statusBarHeight, toast } from '../../common/ui.js';

export default {
  data() {
    return {
      statusBar: statusBarHeight(),
      snap: store.state.perm,
      busy: false
    };
  },
  computed: {
    heroLabel() {
      if (!this.snap.supported) return '仅预览';
      if (this.snap.critical.length) return '还差 ' + this.snap.critical.length + ' 项';
      return this.snap.okCount >= (this.snap.total || 0) ? '全部就绪' : '必需项就绪';
    },
    heroDesc() {
      if (!this.snap.supported) return '需在 Android 真机上运行';
      if (this.snap.critical.length) return '缺的项目可能导致不响';
      if (this.snap.okCount < (this.snap.total || 0)) return '自启动需手动确认';
      return '';
    },
    deviceName() {
      const d = this.snap.device || {};
      if (!d.model) return '预览环境';
      return (d.brand || '') + ' ' + d.model;
    },
    deviceMeta() {
      const d = this.snap.device || {};
      if (!d.model) return '非 Android 真机';
      return 'Android ' + (d.os || '?') + (d.isIQOO ? ' · vivo 系' : '');
    },
    isVivo() {
      return !!(this.snap.device && this.snap.device.isVivo);
    }
  },
  onShow() {
    this.refresh();
  },
  methods: {
    back() {
      uni.navigateBack({ delta: 1 });
    },
    refresh() {
      store.refreshPermissions();
      this.snap = store.state.perm;
    },
    act(item) {
      if (this.busy) return;
      if (item.status === 'granted') {
        toast('已经开启了');
        return;
      }
      this.busy = true;
      Promise.resolve(perms.act(item.id))
        .then(() => {
          setTimeout(() => {
            this.refresh();
            this.busy = false;
          }, 600);
        })
        .catch(() => {
          this.busy = false;
        });
    },
    confirmAuto() {
      perms.confirmAutoStart(true);
      this.refresh();
      toast('已记录，重启后会自动恢复闹钟');
    }
  }
};
</script>

<style scoped>
.hero-card {
  margin-top: 6rpx;
  background: #16181a;
  border-radius: 28rpx;
  padding: 28rpx 26rpx;
  display: flex;
  align-items: center;
}

.hero-left {
  display: flex;
  flex-direction: column;
  min-width: 200rpx;
}

.hero-num {
  font-size: 62rpx;
  font-weight: 600;
  color: #ffffff;
  line-height: 1.1;
}

.hero-total {
  font-size: 28rpx;
  color: rgba(255, 255, 255, 0.35);
  font-weight: 400;
}

.hero-label {
  font-size: 21rpx;
  color: #ff9d7a;
  margin-top: 6rpx;
}

.hero-right {
  flex: 1;
  padding-left: 24rpx;
}

.hero-desc {
  font-size: 21rpx;
  color: rgba(255, 255, 255, 0.5);
  line-height: 1.6;
}

.device-row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  padding: 22rpx 8rpx 10rpx;
}

.device-name {
  font-size: 24rpx;
  color: #16181a;
  font-weight: 500;
}

.device-meta {
  font-size: 20rpx;
  color: #a8abae;
}

.perm-list {
  background: #ffffff;
  border: 1rpx solid #edeae4;
  border-radius: 24rpx;
  padding: 4rpx 22rpx;
}

.perm-item {
  padding: 24rpx 0;
  position: relative;
}

.perm-item + .perm-item {
  border-top: 1rpx solid #f2efe9;
}

.perm-head {
  display: flex;
  align-items: center;
}

.status-dot {
  width: 14rpx;
  height: 14rpx;
  border-radius: 50%;
  margin-right: 12rpx;
  flex-shrink: 0;
}

.st-granted {
  background: #2e9e6b;
}

.st-denied {
  background: #f0562b;
}

.st-unknown {
  background: #d9a33b;
}

.perm-title {
  font-size: 26rpx;
  font-weight: 500;
  color: #16181a;
}

.perm-level {
  margin-left: 10rpx;
  font-size: 17rpx;
  color: #d8481f;
  background: #ffede5;
  padding: 2rpx 10rpx;
  border-radius: 6rpx;
}

.perm-level.soft {
  color: #8a8e92;
  background: #f3f1ec;
}

.perm-btn {
  margin-left: auto;
  height: 52rpx;
  padding: 0 22rpx;
  border-radius: 26rpx;
  background: #16181a;
  color: #ffffff;
  font-size: 21rpx;
  display: flex;
  align-items: center;
  font-weight: 500;
}

.perm-btn-quiet {
  background: #f3f1ec;
  color: #8a8e92;
}

.perm-btn:active {
  opacity: 0.82;
}

.perm-desc {
  display: block;
  font-size: 20rpx;
  color: #9a9d9f;
  line-height: 1.62;
  margin-top: 10rpx;
  padding-left: 26rpx;
}

.confirm-row {
  margin: 14rpx 0 0 26rpx;
  font-size: 20rpx;
  color: #d8481f;
}

.guide-card {
  margin-top: 20rpx;
  background: #fffaf7;
  border: 1rpx solid #f6e2d8;
  border-radius: 24rpx;
  padding: 24rpx 22rpx;
}

.guide-title {
  font-size: 24rpx;
  font-weight: 600;
  color: #8a3a1c;
  display: block;
  margin-bottom: 14rpx;
}

.guide-step {
  display: flex;
  margin-bottom: 12rpx;
}

.step-no {
  width: 32rpx;
  height: 32rpx;
  border-radius: 50%;
  background: #f0562b;
  color: #ffffff;
  font-size: 18rpx;
  display: flex;
  align-items: center;
  justify-content: center;
  margin-right: 12rpx;
  flex-shrink: 0;
  margin-top: 2rpx;
}

.step-text {
  flex: 1;
  font-size: 21rpx;
  color: #8a5a44;
  line-height: 1.6;
}

.guide-note {
  display: block;
  font-size: 19rpx;
  color: #b08a78;
  line-height: 1.6;
  margin-top: 6rpx;
}
</style>

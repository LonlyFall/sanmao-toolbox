<template>
  <view class="page">
    <view :style="{ height: statusBar + 'px' }"></view>

    <view class="nav">
      <view class="nav-back" @click="back">‹</view>
      <text class="nav-title">随机闹钟</text>
      <view class="nav-right" @click="goSettings">设置</view>
    </view>

    <!-- 时间窗 -->
    <view class="card window-card">
      <view class="window-head">
        <text class="window-label">起床时间窗</text>
        <text class="window-span">{{ spanLabel }}</text>
      </view>

      <view class="window-row">
        <picker mode="time" :value="startHM" @change="onStartChange" class="window-picker">
          <view class="window-side">
            <text class="side-tag">最早</text>
            <text class="side-time mono">{{ startHM }}</text>
          </view>
        </picker>

        <view class="window-arrow">
          <view class="arrow-line"></view>
          <text class="arrow-dot">·</text>
          <view class="arrow-line"></view>
        </view>

        <picker mode="time" :value="endHM" @change="onEndChange" class="window-picker">
          <view class="window-side right">
            <text class="side-tag">最晚</text>
            <text class="side-time mono">{{ endHM }}</text>
          </view>
        </picker>
      </view>
    </view>

    <!-- 分布图 -->
    <view class="card chart-card">
      <view class="chart-head">
        <text class="chart-title">落点概率</text>
        <view class="chart-chip" @click="goSettings">
          <text>{{ strategyName }}</text>
          <text class="chart-chip-arrow">›</text>
        </view>
      </view>

      <density-chart
        ref="chart"
        canvas-id="alarm-density"
        :strategy-id="cfg.strategy.id"
        :params="cfg.strategy.params"
        :ratio="0"
        :head-guard="cfg.strategy.params.headGuard"
        :tail-guard="cfg.strategy.params.tailGuard"
        :start-label="'最早 ' + startHM"
        :end-label="'最晚 ' + endHM"
        :width-rpx="640"
        :height-rpx="180"
        :show-marker="false"
      />

      <view class="chart-foot">
        <view class="reshuffle-btn" @click="reshuffle">
          <text>重抽</text>
        </view>
      </view>
    </view>

    <!-- 开关与调度状态 -->
    <view class="card switch-card">
      <view class="row">
        <view class="row-main">
          <text class="row-title">启用随机闹钟</text>
          <text class="row-sub">{{ scheduleHint }}</text>
        </view>
        <view class="switch" :class="{ 'switch-on': enabled }" @click="toggle">
          <view class="switch-knob" :class="{ 'switch-knob-on': enabled }"></view>
        </view>
      </view>
    </view>

    <!-- 下一次 -->
    <view v-if="plan" class="card next-card">
      <view class="next-left">
        <text class="next-label">下一次响铃</text>
        <text class="next-rest">好好休息</text>
        <text class="next-meta">{{ planDay }}</text>
      </view>
      <view class="next-badge" :class="{ warn: !isExact }">
        <text>{{ modeText }}</text>
      </view>
    </view>

    <!-- 重复规则 -->
    <view class="card">
      <view class="row">
        <view class="row-main">
          <text class="row-title">重复</text>
          <text class="row-sub">{{ repeatLabel }}</text>
        </view>
        <text class="row-value">{{ cfg.repeatMode === 'weekly' ? '每周' : '仅一次' }}</text>
      </view>
      <view class="day-row">
        <view
          v-for="d in weekOrder"
          :key="d"
          class="day-chip"
          :class="{ 'day-on': isDayOn(d) }"
          @click="toggleDay(d)"
        >
          <text>{{ weekLabel(d) }}</text>
        </view>
      </view>
      <view class="once-row" @click="toggleOnce">
        <text class="once-text">{{ cfg.repeatMode === 'once' ? '恢复每周重复' : '只响这一次（不重复）' }}</text>
      </view>
    </view>

    <!-- 其它设置 -->
    <view class="card settings-card">
      <view class="row" @click="goSettings">
        <view class="row-main">
          <text class="row-title">随机策略</text>
          <text class="row-sub">{{ strategyTagline }}</text>
        </view>
        <text class="row-value">{{ strategyName }}</text>
        <text class="arrow">›</text>
      </view>
      <view class="row row-line" @click="goSettings">
        <view class="row-main">
          <text class="row-title">铃声与振动</text>
          <text class="row-sub">{{ ringLabel }}</text>
        </view>
        <text class="arrow">›</text>
      </view>
      <view class="row row-line" @click="goSettings">
        <view class="row-main">
          <text class="row-title">贪睡</text>
          <text class="row-sub">{{ snoozeLabel }}</text>
        </view>
        <text class="arrow">›</text>
      </view>
    </view>

    <!-- 权限提示 -->
    <view v-if="permWarning" class="perm-card" @click="goPermissions">
      <view class="perm-head">
        <text class="perm-title">响铃可能受影响</text>
        <text class="perm-more">去设置 ›</text>
      </view>
      <text class="perm-desc">{{ permWarning }}</text>
    </view>

    <view class="safe-bottom"></view>
  </view>
</template>

<script>
import * as store from '../../common/store/alarm-store.js';
import DensityChart from '../../components/density-chart.vue';
import {
  minutesToHM,
  dayLabel,
  spanText,
  repeatText,
  WEEK_LABELS
} from '../../common/core/format.js';
import { normalizeWindow } from '../../common/core/planner.js';
import { getStrategy } from '../../common/core/strategies.js';
import { statusBarHeight, toast, haptic } from '../../common/ui.js';

const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0];

export default {
  components: { DensityChart },
  data() {
    return {
      statusBar: statusBarHeight(),
      now: Date.now(),
      weekOrder: WEEK_ORDER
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
    win() {
      return normalizeWindow(this.cfg.window);
    },
    startHM() {
      return minutesToHM(this.cfg.window.start);
    },
    endHM() {
      return minutesToHM(this.cfg.window.end);
    },
    spanLabel() {
      return '区间 ' + spanText(this.win.spanMin);
    },
    strategy() {
      return getStrategy(this.cfg.strategy.id);
    },
    strategyName() {
      return this.strategy.name;
    },
    strategyTagline() {
      return this.strategy.tagline;
    },
    planDay() {
      return this.plan ? dayLabel(this.plan.at, this.now) : '';
    },
    isExact() {
      return store.planIsExact();
    },
    modeText() {
      const m = store.state.scheduleMode;
      if (m === 'alarm-clock') return '系统闹钟';
      if (m === 'exact-idle') return '精确提醒';
      if (m === 'window') return '模糊 ±10 分';
      if (m === 'inexact') return '不精确';
      return '未排入';
    },
    scheduleHint() {
      if (!this.enabled) return '关闭后不会响铃';
      if (this.permIssues.length) return '缺 ' + this.permIssues.length + ' 项权限';
      return '已排定';
    },    permIssues() {
      const p = store.state.perm;
      return p.supported ? p.critical : [];
    },
    permWarning() {
      const p = store.state.perm;
      if (!p.supported) return '当前不是 Android 真机，不会真正响铃。';
      if (!p.critical.length) return '';
      return p.critical.map((i) => i.title).join('、') + ' 未开启';
    },
    repeatLabel() {
      return repeatText(this.cfg);
    },
    ringLabel() {
      const r = this.cfg.ring;
      const parts = [];
      parts.push(r.sound ? '系统闹铃' : '静音');
      if (r.vibrate) parts.push('振动');
      parts.push(r.maxRingSec >= 60 ? r.maxRingSec / 60 + ' 分钟自动停' : r.maxRingSec + ' 秒自动停');
      return parts.join(' · ');
    },
    snoozeLabel() {
      const s = this.cfg.snooze;
      if (!s.enabled) return '已关闭';
      return '间隔 ' + s.minutes + ' 分钟 · 最多 ' + s.maxTimes + ' 次' + (s.allowBeyondEnd ? ' · 可超出最晚' : '');
    }
  },
  onShow() {
    this.now = Date.now();
    this.startTimer();
    if (this.$refs.chart) this.$refs.chart.redraw();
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
    back() {
      uni.navigateBack({ delta: 1 });
    },
    goSettings() {
      uni.navigateTo({ url: '/pages/alarm/settings' });
    },
    goPermissions() {
      uni.navigateTo({ url: '/pages/permissions/index' });
    },
    timeToMinutes(str) {
      const parts = String(str).split(':');
      return (parseInt(parts[0], 10) || 0) * 60 + (parseInt(parts[1], 10) || 0);
    },
    onStartChange(e) {
      const m = this.timeToMinutes(e.detail.value);
      store.update({ window: { start: m } });
      haptic();
      this.checkWindow();
    },
    onEndChange(e) {
      const m = this.timeToMinutes(e.detail.value);
      store.update({ window: { end: m } });
      haptic();
      this.checkWindow();
    },
    checkWindow() {
      const w = normalizeWindow(store.state.config.window);
      if (!w.valid) {
        toast('区间至少 5 分钟，且起止不能相同');
      }
    },
    toggle() {
      if (this.enabled) {
        store.setEnabled(false);
        toast('已关闭');
        return;
      }
      const p = store.state.perm;
      const run = () => {
        const plan = store.setEnabled(true);
        if (plan) toast('已开启，到点才揭晓');
        else toast('没有可排的时段，请检查区间');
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
      haptic();
      const p = store.reshuffle();
      if (p) toast('已重新抽签');
      else toast('当前没有可排的时段');
    },
    isDayOn(d) {
      return this.cfg.repeatMode === 'weekly' && (this.cfg.repeatDays || []).indexOf(d) >= 0;
    },
    weekLabel(d) {
      return d === 0 ? '日' : WEEK_LABELS[d];
    },
    toggleDay(d) {
      if (this.cfg.repeatMode !== 'weekly') {
        store.update({ repeatMode: 'weekly', repeatDays: [d] });
        return;
      }
      const cur = (this.cfg.repeatDays || []).slice();
      const idx = cur.indexOf(d);
      if (idx >= 0) cur.splice(idx, 1);
      else cur.push(d);
      if (!cur.length) {
        toast('至少保留一天，或改为仅一次');
        return;
      }
      store.update({ repeatDays: cur });
    },
    toggleOnce() {
      if (this.cfg.repeatMode === 'once') {
        store.update({ repeatMode: 'weekly' });
      } else {
        store.update({ repeatMode: 'once' });
        toast('只响下一次，响完自动关闭');
      }
    }
  }
};
</script>

<style scoped>
.page {
  padding-bottom: 40rpx;
}

/* ---------- 时间窗 ---------- */
.window-card {
  padding: 26rpx 26rpx 22rpx;
  margin-top: 6rpx;
}

.window-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
}

.window-label {
  font-size: 22rpx;
  color: #8a8e92;
  letter-spacing: 1.2rpx;
}

.window-span {
  font-size: 22rpx;
  color: #a8abae;
}

.window-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-top: 14rpx;
}

.window-picker {
  flex: 1;
}

.window-side {
  display: flex;
  flex-direction: column;
}

.window-side.right {
  align-items: flex-end;
}

.side-tag {
  font-size: 20rpx;
  color: #b0b2b4;
  letter-spacing: 1rpx;
}

.side-time {
  font-size: 76rpx;
  font-weight: 600;
  line-height: 1.12;
  color: #16181a;
  margin-top: 2rpx;
}

.window-arrow {
  width: 86rpx;
  display: flex;
  align-items: center;
  justify-content: center;
  padding-top: 20rpx;
}

.arrow-line {
  flex: 1;
  height: 1rpx;
  background: #e2ded7;
}

.arrow-dot {
  font-size: 28rpx;
  color: #f0562b;
  line-height: 1;
  margin: 0 2rpx;
}

/* ---------- 图表 ---------- */
.chart-card {
  margin-top: 20rpx;
  padding: 24rpx 20rpx 20rpx;
}

.chart-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 6rpx;
}

.chart-title {
  font-size: 26rpx;
  font-weight: 600;
  display: block;
}

.chart-chip {
  display: flex;
  align-items: center;
  height: 48rpx;
  padding: 0 16rpx;
  border-radius: 24rpx;
  background: #f6f4ef;
  font-size: 21rpx;
  color: #6e7276;
}

.chart-chip-arrow {
  margin-left: 4rpx;
  color: #b0b2b4;
}

.chart-foot {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  margin-top: 8rpx;
  padding: 0 6rpx;
}

.reshuffle-btn {
  height: 56rpx;
  padding: 0 24rpx;
  border-radius: 28rpx;
  border: 1rpx solid #e6e2db;
  display: flex;
  align-items: center;
  font-size: 22rpx;
  color: #16181a;
  background: #ffffff;
}

.reshuffle-btn:active {
  background: #f6f4ef;
}

/* ---------- 开关卡 ---------- */
.switch-card {
  margin-top: 20rpx;
}

/* ---------- 下一次 ---------- */
.next-card {
  margin-top: 20rpx;
  padding: 24rpx 26rpx;
  display: flex;
  align-items: center;
  justify-content: space-between;
  background: #16181a;
  border-color: #16181a;
}

.next-left {
  display: flex;
  flex-direction: column;
}

.next-label {
  font-size: 20rpx;
  color: rgba(255, 255, 255, 0.45);
  letter-spacing: 1rpx;
}

.next-rest {
  font-size: 52rpx;
  color: #ffffff;
  font-weight: 600;
  line-height: 1.25;
  margin-top: 6rpx;
  letter-spacing: 3rpx;
}

.next-meta {
  font-size: 21rpx;
  color: rgba(255, 255, 255, 0.5);
  margin-top: 4rpx;
}

.next-badge {
  padding: 8rpx 16rpx;
  border-radius: 8rpx;
  background: rgba(255, 255, 255, 0.1);
  font-size: 19rpx;
  color: rgba(255, 255, 255, 0.72);
}

.next-badge.warn {
  background: rgba(240, 86, 43, 0.18);
  color: #ff9d7a;
}

/* ---------- 重复 ---------- */
.day-row {
  display: flex;
  justify-content: space-between;
  padding: 4rpx 26rpx 18rpx;
}

.day-chip {
  width: 72rpx;
  height: 60rpx;
  border-radius: 16rpx;
  background: #f5f3ee;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 23rpx;
  color: #8a8e92;
}

.day-on {
  background: #16181a;
  color: #ffffff;
  font-weight: 600;
}

.once-row {
  padding: 16rpx 26rpx 22rpx;
  border-top: 1rpx solid #f2efe9;
}

.once-text {
  font-size: 22rpx;
  color: #8a8e92;
}

/* ---------- 其它 ---------- */
.settings-card {
  margin-top: 20rpx;
}

/* ---------- 权限 ---------- */
.perm-card {
  margin-top: 20rpx;
  padding: 22rpx 24rpx;
  background: #fff5e8;
  border: 1rpx solid #f8e2c4;
  border-radius: 22rpx;
}

.perm-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.perm-title {
  font-size: 24rpx;
  color: #8a5a13;
  font-weight: 600;
}

.perm-more {
  font-size: 21rpx;
  color: #b56a0f;
}

.perm-desc {
  font-size: 21rpx;
  color: #9a6b22;
  margin-top: 8rpx;
  line-height: 1.6;
  display: block;
}
</style>

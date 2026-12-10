<template>
  <view class="page">
    <view :style="{ height: statusBar + 'px' }"></view>

    <view class="nav">
      <view class="nav-back" @click="back">‹</view>
      <text class="nav-title">策略与参数</text>
      <view class="nav-right" @click="resetAll">重置</view>
    </view>

    <!-- 实时预览 -->
    <view class="card preview-card">
      <view class="preview-head">
        <text class="preview-title">当前形状</text>
        <text class="preview-badge">{{ statsMean }}</text>
      </view>
      <density-chart
        canvas-id="settings-density"
        :strategy-id="cfg.strategy.id"
        :params="params"
        :ratio="0"
        :head-guard="params.headGuard"
        :tail-guard="params.tailGuard"
        :start-label="startHM"
        :end-label="endHM"
        :width-rpx="620"
        :height-rpx="150"
        :show-marker="false"
      />
    </view>

    <!-- 策略 -->
    <view class="section-title">随机策略</view>
    <view class="strategy-list">
      <view
        v-for="s in strategies"
        :key="s.id"
        class="strategy"
        :class="{ 'strategy-on': s.id === cfg.strategy.id }"
        @click="pickStrategy(s)"
      >
        <view class="strategy-head">
          <text class="strategy-name">{{ s.name }}</text>
          <text class="strategy-badge" v-if="s.badge">{{ s.badge }}</text>
          <view class="radio" :class="{ 'radio-on': s.id === cfg.strategy.id }"></view>
        </view>
        <text class="strategy-tagline">{{ s.tagline }}</text>
      </view>
    </view>

    <!-- 参数 -->
    <view class="section-title">参数</view>
    <view class="card">
      <view v-for="(p, i) in paramDefs" :key="p.key" class="slider-row" :class="{ 'row-line': i > 0 }">
        <view class="slider-head">
          <text class="slider-label">{{ p.label }}</text>
          <text class="slider-value mono">{{ paramText(p) }}</text>
        </view>
        <slider
          :value="toSlider(p)"
          :min="p.min * p.scale"
          :max="p.max * p.scale"
          :step="p.step * p.scale"
          activeColor="#F0562B"
          backgroundColor="#E9E5DE"
          block-color="#16181A"
          block-size="18"
          @changing="onChanging(p, $event)"
          @change="onChange(p, $event)"
        />
        <text class="slider-hint">{{ hintOf(p) }}</text>
      </view>

      <view v-if="!paramDefs.length" class="slider-row">
        <text class="slider-hint">该策略没有可调参数，区间内等概率。</text>
      </view>
    </view>

    <!-- 保护带 -->
    <view class="section-title">两端保护带</view>
    <view class="card">
      <view class="slider-row">
        <view class="slider-head">
          <text class="slider-label">开头留白</text>
          <text class="slider-value mono">{{ Math.round(params.headGuard * 100) }}%</text>
        </view>
        <slider
          :value="params.headGuard * 100"
          :min="0"
          :max="25"
          :step="1"
          activeColor="#F0562B"
          backgroundColor="#E9E5DE"
          block-color="#16181A"
          block-size="18"
          @changing="onGuard('headGuard', $event)"
          @change="commitGuard('headGuard', $event)"
        />
        <text class="slider-hint">开头几分钟不抽</text>
      </view>
      <view class="slider-row row-line">
        <view class="slider-head">
          <text class="slider-label">结尾留白</text>
          <text class="slider-value mono">{{ Math.round(params.tailGuard * 100) }}%</text>
        </view>
        <slider
          :value="params.tailGuard * 100"
          :min="0"
          :max="25"
          :step="1"
          activeColor="#F0562B"
          backgroundColor="#E9E5DE"
          block-color="#16181A"
          block-size="18"
          @changing="onGuard('tailGuard', $event)"
          @change="commitGuard('tailGuard', $event)"
        />
        <text class="slider-hint">结尾留一点</text>
      </view>
    </view>

    <!-- 取整与去重 -->
    <view class="section-title">精度与去重</view>
    <view class="card">
      <view class="row">
        <view class="row-main">
          <text class="row-title">整分对齐</text>
          <text class="row-sub">抽中的秒数会吸附到整分，更像真正的闹钟</text>
        </view>
      </view>
      <view class="chip-row">
        <view
          v-for="g in granularityOptions"
          :key="g.value"
          class="chip"
          :class="{ 'chip-on': cfg.granularity === g.value }"
          @click="setGranularity(g.value)"
        >
          <text>{{ g.label }}</text>
        </view>
      </view>

      <view class="row row-line">
        <view class="row-main">
          <text class="row-title">避免连续重复</text>
          <text class="row-sub">与最近几次落点太接近时重新抽签</text>
        </view>
        <view class="switch" :class="{ 'switch-on': cfg.antiRepeat.enabled }" @click="toggleAntiRepeat">
          <view class="switch-knob" :class="{ 'switch-knob-on': cfg.antiRepeat.enabled }"></view>
        </view>
      </view>
      <view v-if="cfg.antiRepeat.enabled" class="slider-row row-line">
        <view class="slider-head">
          <text class="slider-label">最小间隔</text>
          <text class="slider-value mono">{{ cfg.antiRepeat.gapMin }} 分钟</text>
        </view>
        <slider
          :value="cfg.antiRepeat.gapMin"
          :min="0"
          :max="20"
          :step="1"
          activeColor="#F0562B"
          backgroundColor="#E9E5DE"
          block-color="#16181A"
          block-size="18"
          @change="onGapChange"
        />
      </view>
    </view>

    <!-- 贪睡 -->
    <view class="section-title">贪睡</view>
    <view class="card">
      <view class="row">
        <view class="row-main">
          <text class="row-title">允许贪睡</text>
          <text class="row-sub">响铃页会出现贪睡按钮</text>
        </view>
        <view class="switch" :class="{ 'switch-on': cfg.snooze.enabled }" @click="toggleSnooze">
          <view class="switch-knob" :class="{ 'switch-knob-on': cfg.snooze.enabled }"></view>
        </view>
      </view>

      <block v-if="cfg.snooze.enabled">
        <view class="slider-row row-line">
          <view class="slider-head">
            <text class="slider-label">间隔</text>
            <text class="slider-value mono">{{ cfg.snooze.minutes }} 分钟</text>
          </view>
          <slider
            :value="cfg.snooze.minutes"
            :min="3"
            :max="30"
            :step="1"
            activeColor="#F0562B"
            backgroundColor="#E9E5DE"
            block-color="#16181A"
            block-size="18"
            @change="onSnoozeMinutes"
          />
        </view>
        <view class="slider-row row-line">
          <view class="slider-head">
            <text class="slider-label">最多次数</text>
            <text class="slider-value mono">{{ cfg.snooze.maxTimes }} 次</text>
          </view>
          <slider
            :value="cfg.snooze.maxTimes"
            :min="1"
            :max="6"
            :step="1"
            activeColor="#F0562B"
            backgroundColor="#E9E5DE"
            block-color="#16181A"
            block-size="18"
            @change="onSnoozeTimes"
          />
        </view>
        <view class="row row-line">
          <view class="row-main">
            <text class="row-title">允许超出最晚时间</text>
            <text class="row-sub">关闭时，贪睡会卡在区间末端之前</text>
          </view>
          <view class="switch" :class="{ 'switch-on': cfg.snooze.allowBeyondEnd }" @click="toggleBeyond">
            <view class="switch-knob" :class="{ 'switch-knob-on': cfg.snooze.allowBeyondEnd }"></view>
          </view>
        </view>
      </block>
    </view>

    <!-- 响铃 -->
    <view class="section-title">响铃</view>
    <view class="card">
      <view class="row">
        <view class="row-main">
          <text class="row-title">系统闹铃</text>
          <text class="row-sub">响铃时播放声音</text>
        </view>
        <view class="switch" :class="{ 'switch-on': cfg.ring.sound }" @click="toggleSound">
          <view class="switch-knob" :class="{ 'switch-knob-on': cfg.ring.sound }"></view>
        </view>
      </view>
      <view class="row row-line" @click="pickTone">
        <view class="row-main">
          <text class="row-title">铃声</text>
          <text class="row-sub">{{ ringtoneName || '系统默认闹钟' }}</text>
        </view>
        <text class="row-action">{{ ringtoneCustom ? '更换 ›' : '选择 ›' }}</text>
      </view>
      <view v-if="ringtoneCustom" class="row row-line" @click="resetTone">
        <view class="row-main">
          <text class="row-title">恢复系统默认</text>
        </view>
      </view>
      <view class="row row-line">
        <view class="row-main">
          <text class="row-title">振动</text>
          <text class="row-sub">铃声关闭时仍然提醒</text>
        </view>
        <view class="switch" :class="{ 'switch-on': cfg.ring.vibrate }" @click="toggleVibrate">
          <view class="switch-knob" :class="{ 'switch-knob-on': cfg.ring.vibrate }"></view>
        </view>
      </view>
      <view class="row row-line">
        <view class="row-main">
          <text class="row-title">响铃时长</text>
          <text class="row-sub">超时自动停，避免响一整天</text>
        </view>
      </view>
      <view class="chip-row">
        <view
          v-for="r in ringOptions"
          :key="r.value"
          class="chip"
          :class="{ 'chip-on': cfg.ring.maxRingSec === r.value }"
          @click="setRingDuration(r.value)"
        >
          <text>{{ r.label }}</text>
        </view>
      </view>

      <view class="row row-line" @click="testRing">
        <view class="row-main">
          <text class="row-title">测试响铃</text>
          <text class="row-sub">1 分钟后响一次</text>
        </view>
        <text class="row-action">开始 ›</text>
      </view>
    </view>

    <view class="safe-bottom"></view>
  </view>
</template>

<script>
import * as store from '../../common/store/alarm-store.js';
import * as native from '../../common/native/android.js';
import DensityChart from '../../components/density-chart.vue';
import {
  STRATEGIES,
  getStrategy,
  defaultParams,
  strategyStats
} from '../../common/core/strategies.js';
import { minutesToHM, spanText } from '../../common/core/format.js';
import { normalizeWindow } from '../../common/core/planner.js';
import { statusBarHeight, toast, haptic } from '../../common/ui.js';

export default {
  components: { DensityChart },
  data() {
    return {
      statusBar: statusBarHeight(),
      strategies: STRATEGIES,
      localParams: null,
      ringtoneName: '',
      ringtoneCustom: false,
      granularityOptions: [
        { label: '整分', value: 1 },
        { label: '5 分钟', value: 5 },
        { label: '不对齐', value: 0 }
      ],
      ringOptions: [
        { label: '1 分钟', value: 60 },
        { label: '2 分钟', value: 120 },
        { label: '3 分钟', value: 180 },
        { label: '5 分钟', value: 300 }
      ]
    };
  },
  computed: {
    cfg() {
      return store.state.config;
    },
    strategy() {
      return getStrategy(this.cfg.strategy.id);
    },
    paramDefs() {
      return this.strategy.params || [];
    },
    params() {
      return this.localParams || this.cfg.strategy.params;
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
    stats() {
      return strategyStats(this.cfg.strategy.id, this.params);
    },
    statsMean() {
      return '重心 ' + Math.round(this.stats.mean * 100) + '%';
    }
  },
  watch: {
    'cfg.strategy.id'() {
      this.localParams = Object.assign({}, this.cfg.strategy.params);
    },
    'cfg.strategy.params': {
      deep: true,
      handler() {
        if (!this.dragging) this.localParams = Object.assign({}, this.cfg.strategy.params);
      }
    }
  },
  onLoad() {
    this.localParams = Object.assign({}, this.cfg.strategy.params);
    try {
      native.setToneHandler((name) => {
        this.ringtoneName = name || '系统默认闹钟';
        this.ringtoneCustom = !!name;
      });
      const info = native.ringtoneInfo();
      this.ringtoneName = info.title || '';
      this.ringtoneCustom = !!info.custom;
    } catch (e) {
      this.ringtoneName = '';
      this.ringtoneCustom = false;
    }
  },
  methods: {
    back() {
      uni.navigateBack({ delta: 1 });
    },
    /** 把 [0,1] 的策略比例换算成"在整段窗口里的实际位置"，把保护带算进去 */
    offsetRatio(r) {
      const hg = Number(this.params.headGuard) || 0;
      const tg = Number(this.params.tailGuard) || 0;
      return hg + r * Math.max(0, 1 - hg - tg);
    },
    toSlider(p) {
      const v = Number(this.params[p.key]);
      const raw = (Number.isFinite(v) ? v : p.min) * p.scale;
      // 步长小于 1 时（如 power 的 0.1）不能取整，否则 1.6 会被吸附成 2
      return p.step * p.scale >= 1 ? Math.round(raw) : Math.round(raw * 10) / 10;
    },
    paramText(p) {
      const v = Number(this.params[p.key]);
      if (p.unit === '%') return Math.round(v * 100) + '%';
      if (p.key === 'concentration') return v.toFixed(1);
      if (p.unit === 'p') return 'p = ' + v.toFixed(1);
      return String(v);
    },
    hintOf(p) {
      if (p.key === 'meanPos') return '越大越靠后';
      if (p.key === 'concentration') return '越大越集中';
      if (p.key === 'mode') return '峰值的位置';
      if (p.key === 'power') return '越大越贴后';
      return '';
    },
    onChanging(p, e) {
      this.dragging = true;
      const v = e.detail.value / p.scale;
      this.localParams = Object.assign({}, this.localParams, { [p.key]: v });
    },
    onChange(p, e) {
      this.dragging = false;
      const v = Math.round((e.detail.value / p.scale) * 100) / 100;
      this.localParams = Object.assign({}, this.localParams, { [p.key]: v });
      this.commit();
    },
    onGuard(key, e) {
      this.dragging = true;
      this.localParams = Object.assign({}, this.localParams, { [key]: e.detail.value / 100 });
    },
    commitGuard(key, e) {
      this.dragging = false;
      this.localParams = Object.assign({}, this.localParams, { [key]: e.detail.value / 100 });
      this.commit();
    },
    commit() {
      store.update({
        strategy: { id: this.cfg.strategy.id, params: Object.assign({}, this.localParams) }
      });
    },
    pickStrategy(s) {
      if (s.id === this.cfg.strategy.id) return;
      haptic();
      const guards = {
        headGuard: Number(this.cfg.strategy.params.headGuard) || 0.08,
        tailGuard: Number(this.cfg.strategy.params.tailGuard) || 0
      };
      const next = Object.assign(defaultParams(s.id), guards);
      this.localParams = Object.assign({}, next);
      store.update({ strategy: { id: s.id, params: next } });
    },
    setGranularity(v) {
      store.update({ granularity: v });
    },
    toggleAntiRepeat() {
      store.update({ antiRepeat: { enabled: !this.cfg.antiRepeat.enabled } });
    },
    onGapChange(e) {
      store.update({ antiRepeat: { gapMin: e.detail.value } });
    },
    toggleSnooze() {
      store.update({ snooze: { enabled: !this.cfg.snooze.enabled } });
    },
    onSnoozeMinutes(e) {
      store.update({ snooze: { minutes: e.detail.value } });
    },
    onSnoozeTimes(e) {
      store.update({ snooze: { maxTimes: e.detail.value } });
    },
    toggleBeyond() {
      store.update({ snooze: { allowBeyondEnd: !this.cfg.snooze.allowBeyondEnd } });
    },
    testRing() {
      store.testIn(1);
      const mode = store.state.scheduleMode;
      haptic();
      if (mode === 'none') toast('没排上，检查精确闹钟权限');
      else if (mode === 'window') toast('已排，但只能模糊提醒');
      else toast('1 分钟后响铃');
    },
    pickTone() {
      if (!native.pickRingtone()) toast('当前环境不支持选择铃声');
    },
    resetTone() {
      native.resetRingtone();
      try {
        const info = native.ringtoneInfo();
        this.ringtoneName = info.title || '';
        this.ringtoneCustom = !!info.custom;
      } catch (e) {
        this.ringtoneName = '';
        this.ringtoneCustom = false;
      }
      toast('已恢复系统默认');
    },
    toggleSound() {
      store.update({ ring: { sound: !this.cfg.ring.sound } });
    },
    toggleVibrate() {
      store.update({ ring: { vibrate: !this.cfg.ring.vibrate } });
    },
    setRingDuration(v) {
      store.update({ ring: { maxRingSec: v } });
    },
    resetAll() {
      uni.showModal({
        title: '恢复默认设置',
        content: '时间窗、策略参数、贪睡与响铃设置都会回到初始值，随机闹钟会关闭。',
        confirmText: '重置',
        confirmColor: '#D8481F',
        success: (res) => {
          if (!res.confirm) return;
          store.resetAll();
          this.localParams = Object.assign({}, store.state.config.strategy.params);
          toast('已恢复默认');
        }
      });
    }
  }
};
</script>

<style scoped>
.page {
  padding-bottom: 40rpx;
}

.preview-card {
  margin-top: 6rpx;
  padding: 24rpx 20rpx 18rpx;
}

.preview-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 6rpx 6rpx;
}

.preview-title {
  font-size: 26rpx;
  font-weight: 600;
  display: block;
}

.preview-badge {
  font-size: 20rpx;
  color: #d8481f;
  background: #ffede5;
  padding: 6rpx 14rpx;
  border-radius: 8rpx;
}

/* ---------- 策略卡 ---------- */
.strategy-list {
  display: flex;
  flex-direction: column;
}

.strategy {
  background: #ffffff;
  border: 1rpx solid #edeae4;
  border-radius: 24rpx;
  padding: 22rpx 22rpx 20rpx;
  margin-bottom: 14rpx;
}

.strategy-on {
  border-color: #f0562b;
  background: #fffaf7;
}

.strategy-head {
  display: flex;
  align-items: center;
}

.strategy-name {
  font-size: 27rpx;
  font-weight: 600;
}

.strategy-badge {
  margin-left: 10rpx;
  font-size: 17rpx;
  color: #8a8e92;
  background: #f3f1ec;
  padding: 3rpx 10rpx;
  border-radius: 6rpx;
}

.strategy-on .strategy-badge {
  color: #d8481f;
  background: #ffede5;
}

.radio {
  margin-left: auto;
  width: 34rpx;
  height: 34rpx;
  border-radius: 50%;
  border: 2rpx solid #dcd8d1;
}

.radio-on {
  border-color: #f0562b;
  background: radial-gradient(circle, #f0562b 0 40%, #ffffff 45% 100%);
}

.strategy-tagline {
  display: block;
  font-size: 21rpx;
  color: #6e7276;
  margin-top: 8rpx;
}

.row-action {
  font-size: 22rpx;
  color: #d8481f;
  margin-left: 16rpx;
}

/* ---------- 滑块 ---------- */
.slider-row {
  padding: 22rpx 24rpx 12rpx;
  position: relative;
}

.slider-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  margin-bottom: 2rpx;
}

.slider-label {
  font-size: 26rpx;
  color: #16181a;
}

.slider-value {
  font-size: 26rpx;
  color: #d8481f;
  font-weight: 600;
}

.slider-hint {
  display: block;
  font-size: 19rpx;
  color: #a8abae;
  line-height: 1.5;
  padding-bottom: 6rpx;
}

.chip-row {
  display: flex;
  padding: 4rpx 24rpx 22rpx;
}

.chip-row .chip {
  margin-right: 12rpx;
  height: 60rpx;
  padding: 0 24rpx;
}
</style>

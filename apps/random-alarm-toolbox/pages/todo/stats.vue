<template>
  <view class="page stats">
    <view :style="{ height: statusBar + 'px' }"></view>

    <view class="top">
      <view class="top-side" @click="back"><text class="back">‹</text></view>
      <text class="top-title">待办统计</text>
      <view class="top-side right"></view>
    </view>

    <view v-if="!stats.total" class="empty">
      <view class="empty-ico"><text>◔</text></view>
      <text class="empty-title">还没有可统计的待办</text>
      <text class="empty-sub">添加待办后，这里会展示完成率和分类分析。</text>
      <view class="demo-btn" @click="loadDemo"><text>载入示例数据</text></view>
      <text class="empty-tip">示例数据仅用于演示，可随时清除</text>
    </view>

    <template v-else>
      <view class="hero">
        <view class="ring-box">
          <canvas
            class="ring-canvas"
            canvas-id="todoDoneRing"
            id="todoDoneRing"
            :style="{ width: ringRpx + 'rpx', height: ringRpx + 'rpx' }"
          ></canvas>
          <view class="ring-label">
            <text class="ring-pct">{{ donePct }}%</text>
            <text class="ring-cap">完成率</text>
          </view>
        </view>
        <view class="hero-right">
          <text class="hero-kicker">待办总览</text>
          <text class="hero-title">已完成 {{ stats.done }} / {{ stats.total }}</text>
          <view class="mini-grid">
            <view class="mini">
              <text class="mini-num">{{ stats.open }}</text>
              <text class="mini-cap">待完成</text>
            </view>
            <view class="mini">
              <text class="mini-num" :class="{ 'mini-warn': stats.overdue > 0 }">{{ stats.overdue }}</text>
              <text class="mini-cap">已超期</text>
            </view>
            <view class="mini">
              <text class="mini-num">{{ stats.categoryCount }}</text>
              <text class="mini-cap">个分类</text>
            </view>
          </view>
        </view>
      </view>

      <view class="panel">
        <view class="panel-head">
          <text class="panel-title">分类完成情况</text>
          <text class="panel-sub">手动分类 · 完成率</text>
        </view>
        <view v-for="c in stats.activeCategories" :key="c.id" class="cat-row">
          <view class="cat-line">
            <view class="cat-name-wrap">
              <view class="cat-dot" :style="{ background: c.color }"></view>
              <text class="cat-name">{{ c.name }}</text>
              <text class="cat-total">{{ c.total }} 条</text>
            </view>
            <text class="cat-rate">{{ pct(c.completionRate) }}%</text>
          </view>
          <view class="cat-track">
            <view class="cat-fill" :style="{ width: pct(c.completionRate) + '%', background: c.color }"></view>
          </view>
          <text class="cat-sub">已完成 {{ c.done }} · 待完成 {{ c.open }}</text>
        </view>
        <text class="panel-tip">条形长度表示该分类的完成率；分类可在编辑待办时手动选择。</text>
      </view>

      <view class="panel status-panel">
        <view class="panel-head">
          <text class="panel-title">完成状态</text>
          <text class="panel-sub">{{ stats.done }} / {{ stats.total }}</text>
        </view>
        <view class="stack">
          <view class="stack-done" :style="{ width: donePct + '%' }"></view>
        </view>
        <view class="legend">
          <view class="legend-item">
            <view class="legend-dot legend-done"></view>
            <text>已完成 {{ stats.done }}</text>
          </view>
          <view class="legend-item">
            <view class="legend-dot legend-open"></view>
            <text>待完成 {{ stats.open }}</text>
          </view>
        </view>
        <text class="panel-tip">已超期 {{ stats.overdue }} 条：截止时间已过但尚未勾选完成。</text>
      </view>

      <view class="footnote">
        <text>统计只读取本机待办数据，不上传；分类是人工选择的，不带自动推断。</text>
      </view>
      <view v-if="hasDemo" class="demo-clear" @click="clearDemo"><text>清除示例数据</text></view>
    </template>

    <view class="safe-bottom"></view>
  </view>
</template>

<script>
import * as store from '../../common/store/todo-store.js';
import { buildTodoStats } from '../../common/analytics/todo-stats.js';
import { statusBarHeight, toast } from '../../common/ui.js';

const RING_RPX = 210;

export default {
  data() {
    return {
      statusBar: statusBarHeight(),
      stats: buildTodoStats([]),
      hasDemo: false,
      ringRpx: RING_RPX
    };
  },
  computed: {
    donePct() {
      return this.stats.total ? Math.round(this.stats.completionRate * 100) : 0;
    }
  },
  onShow() {
    if (!store.state.loaded) store.init();
    this.refresh();
  },
  methods: {
    refresh() {
      this.stats = buildTodoStats(store.state.todos);
      this.hasDemo = store.hasDemoTodos ? store.hasDemoTodos() : false;
      this.$nextTick(() => this.drawRing());
    },
    pct(rate) {
      return Math.round((Number(rate) || 0) * 100);
    },
    back() {
      uni.navigateBack({ delta: 1 });
    },
    loadDemo() {
      if (!store.state.loaded) store.init();
      store.addDemoTodos(Date.now());
      this.refresh();
      toast('已加入 14 条示例待办');
    },
    clearDemo() {
      if (store.removeDemoTodos) store.removeDemoTodos();
      this.refresh();
      toast('已移除示例待办');
    },
    drawRing() {
      if (!this.stats.total) return;
      setTimeout(() => {
        let ctx;
        try {
          ctx = uni.createCanvasContext('todoDoneRing', this);
        } catch (e) {
          return;
        }
        if (!ctx) return;
        const size = uni.upx2px(RING_RPX);
        const cx = size / 2;
        const cy = size / 2;
        const line = Math.max(10, size * 0.085);
        const r = cx - line / 2 - 3;
        ctx.clearRect(0, 0, size, size);
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, Math.PI * 2);
        ctx.setStrokeStyle('#f0ede7');
        ctx.setLineWidth(line);
        ctx.stroke();
        const pct = Math.max(0, Math.min(1, this.stats.completionRate));
        if (pct > 0) {
          ctx.beginPath();
          ctx.arc(cx, cy, r, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * pct);
          ctx.setStrokeStyle('#157a52');
          ctx.setLineWidth(line);
          ctx.setLineCap('round');
          ctx.stroke();
        }
        ctx.draw();
      }, 40);
    }
  }
};
</script>

<style scoped>
.stats {
  min-height: 100vh;
  padding: 0 28rpx;
  background: #f5f4f1;
  box-sizing: border-box;
}

.top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  height: 84rpx;
}

.top-side {
  width: 110rpx;
  display: flex;
  align-items: center;
}

.top-side.right {
  justify-content: flex-end;
}

.back {
  font-size: 48rpx;
  color: #16181a;
  line-height: 1;
}

.top-title {
  font-size: 30rpx;
  font-weight: 600;
  color: #16181a;
}

.empty {
  margin-top: 110rpx;
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
}

.empty-ico {
  width: 128rpx;
  height: 128rpx;
  border-radius: 50%;
  background: #e8f6ef;
  display: flex;
  align-items: center;
  justify-content: center;
  color: #157a52;
  font-size: 62rpx;
  line-height: 1;
}

.empty-title {
  margin-top: 30rpx;
  font-size: 32rpx;
  font-weight: 600;
  color: #16181a;
}

.empty-sub {
  margin-top: 14rpx;
  font-size: 24rpx;
  color: #8a8e92;
}

.demo-btn {
  margin-top: 44rpx;
  padding: 20rpx 48rpx;
  border-radius: 40rpx;
  background: #16181a;
}

.demo-btn text {
  color: #ffffff;
  font-size: 26rpx;
}

.empty-tip {
  margin-top: 22rpx;
  font-size: 21rpx;
  color: #a8abae;
}

.hero {
  display: flex;
  align-items: center;
  margin-top: 16rpx;
  padding: 26rpx 24rpx;
  background: #ffffff;
  border: 1rpx solid #edeae4;
  border-radius: 28rpx;
  box-shadow: 0 2rpx 14rpx rgba(22, 24, 26, 0.025);
}

.ring-box {
  position: relative;
  width: 210rpx;
  height: 210rpx;
  flex-shrink: 0;
}

.ring-canvas {
  display: block;
  width: 210rpx;
  height: 210rpx;
}

.ring-label {
  position: absolute;
  left: 0;
  top: 0;
  right: 0;
  bottom: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
}

.ring-pct {
  font-size: 46rpx;
  font-weight: 600;
  line-height: 1;
  color: #16181a;
}

.ring-cap {
  margin-top: 8rpx;
  font-size: 20rpx;
  color: #8a8e92;
}

.hero-right {
  flex: 1;
  min-width: 0;
  margin-left: 20rpx;
}

.hero-kicker {
  display: block;
  font-size: 21rpx;
  color: #8a8e92;
  letter-spacing: 1rpx;
}

.hero-title {
  display: block;
  margin-top: 8rpx;
  font-size: 29rpx;
  font-weight: 600;
  color: #16181a;
}

.mini-grid {
  display: flex;
  justify-content: space-between;
  margin-top: 20rpx;
}

.mini {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
}

.mini-num {
  font-size: 32rpx;
  font-weight: 600;
  line-height: 1;
  color: #16181a;
}

.mini-warn {
  color: #c4572e;
}

.mini-cap {
  margin-top: 7rpx;
  font-size: 19rpx;
  color: #8a8e92;
}

.panel {
  margin-top: 18rpx;
  padding: 24rpx;
  background: #ffffff;
  border: 1rpx solid #edeae4;
  border-radius: 28rpx;
  box-shadow: 0 2rpx 14rpx rgba(22, 24, 26, 0.025);
}

.panel-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.panel-title {
  font-size: 26rpx;
  font-weight: 600;
  color: #16181a;
}

.panel-sub {
  font-size: 20rpx;
  color: #8a8e92;
}

.cat-row {
  margin-top: 24rpx;
}

.cat-line {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.cat-name-wrap {
  display: flex;
  align-items: center;
}

.cat-dot {
  width: 14rpx;
  height: 14rpx;
  border-radius: 50%;
  margin-right: 10rpx;
}

.cat-name {
  font-size: 24rpx;
  color: #16181a;
}

.cat-total {
  margin-left: 10rpx;
  font-size: 20rpx;
  color: #8a8e92;
}

.cat-rate {
  font-size: 24rpx;
  font-weight: 500;
  color: #16181a;
}

.cat-track {
  height: 12rpx;
  margin-top: 10rpx;
  border-radius: 6rpx;
  background: #f1efea;
  overflow: hidden;
}

.cat-fill {
  height: 100%;
  border-radius: 6rpx;
}

.cat-sub {
  display: block;
  margin-top: 6rpx;
  font-size: 19rpx;
  color: #8a8e92;
}

.panel-tip {
  display: block;
  margin-top: 20rpx;
  font-size: 20rpx;
  line-height: 1.5;
  color: #a8abae;
}

.status-panel {
  padding-bottom: 24rpx;
}

.stack {
  height: 22rpx;
  margin-top: 22rpx;
  border-radius: 11rpx;
  background: #f1efea;
  overflow: hidden;
}

.stack-done {
  height: 100%;
  border-radius: 11rpx;
  background: #157a52;
}

.legend {
  display: flex;
  margin-top: 14rpx;
}

.legend-item {
  display: flex;
  align-items: center;
  margin-right: 26rpx;
  font-size: 21rpx;
  color: #8a8e92;
}

.legend-dot {
  width: 12rpx;
  height: 12rpx;
  border-radius: 50%;
  margin-right: 8rpx;
}

.legend-done {
  background: #157a52;
}

.legend-open {
  background: #d9d4cb;
}

.footnote {
  margin-top: 22rpx;
  padding: 0 6rpx;
  font-size: 20rpx;
  line-height: 1.6;
  color: #a8abae;
}

.demo-clear {
  margin-top: 22rpx;
  text-align: center;
  font-size: 22rpx;
  color: #b4522a;
}
</style>

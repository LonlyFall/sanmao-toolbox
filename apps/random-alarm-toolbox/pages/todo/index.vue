<template>
  <view class="page todo">
    <view :style="{ height: statusBar + 'px' }"></view>

    <view class="top">
      <view class="top-side" @click="back"><text class="back">‹</text></view>
      <text class="top-title">智能待办</text>
      <view class="top-side right">
        <text class="gear" @click="goSettings">设置</text>
        <text class="plus" @click="create">+</text>
      </view>
    </view>

    <view v-if="!cfgReady" class="banner" @click="goSettings">
      <text>还没配置模型地址，点这里设置</text>
    </view>

    <view v-if="todos.length" class="todo-overview" @click="goStats">
      <view class="overview-head">
        <text class="overview-title">待办概览</text>
        <text class="overview-link">查看统计 ›</text>
      </view>
      <view class="overview-main">
        <text class="overview-percent">{{ overviewPct }}%</text>
        <view class="overview-copy">
          <text class="overview-line">已完成 {{ overview.done }} / {{ overview.total }} 条</text>
          <text class="overview-sub">待完成 {{ overview.open }} 条<text v-if="overview.overdue"> · 已超期 {{ overview.overdue }} 条</text></text>
        </view>
      </view>
      <view class="overview-track">
        <view class="overview-fill" :style="{ width: overviewPct + '%' }"></view>
      </view>
    </view>

    <view class="list">
      <view v-for="t in items" :key="t.id" class="card" :class="{ 'card-done': t.status === 'done' }">
        <view class="row">
          <view class="check" :class="{ 'check-on': t.status === 'done' }" @click="toggle(t.id)">
            <text v-if="t.status === 'done'" class="check-mark">✓</text>
          </view>
          <text class="title" :class="{ 'title-done': t.status === 'done' }" @click="openEdit(t.id)">{{ t.title }}</text>
          <text class="del" @click="del(t.id)">×</text>
        </view>

        <view class="meta">
          <text v-if="t.dueAt" class="meta-item">{{ dueText(t.dueAt) }}</text>
          <text v-if="t.place" class="meta-item">· {{ shortPlace(t.place) }}</text>
          <text v-if="t.dueAt" class="meta-item">{{ remindText(t.remind) }}</text>
        </view>

        <template v-if="t.status !== 'done'">
          <view v-if="t.suggestion && t.suggestion.state === 'pending'" class="sug sug-wait">
            <text class="sug-pending">正在想…</text>
            <text class="tag">{{ modeTag(t) }}</text>
          </view>

          <view
            v-else-if="t.suggestion && (t.suggestion.state === 'ok' || t.suggestion.state === 'stale')"
            class="sug"
          >
            <view class="sug-body">
              <view v-for="(line, li) in t.blocks" :key="li" class="sug-line">
                <text class="sug-text"
                  ><text
                    v-for="(seg, si) in line"
                    :key="si"
                    :class="{ kw: seg.bold }"
                  >{{ seg.text }}</text></text>
              </view>
            </view>
            <view class="sug-foot">
              <text class="sug-meta">{{ traceText(t.suggestion) }}</text>
              <text v-if="t.suggestion.state === 'stale'" class="stale">待办已修改</text>
              <text class="regen" @click="regenerate(t)">换一条</text>
              <text class="tag">{{ modeTag(t) }}</text>
            </view>
          </view>

          <view v-else-if="t.suggestion" class="sug">
            <view class="sug-fail">
              <text class="fail-text">{{ errorText(t.suggestion) }}</text>
              <text class="retry" @click="regenerate(t)">重试</text>
            </view>
            <view class="sug-foot sug-foot-end">
              <text class="tag">{{ modeTag(t) }}</text>
            </view>
          </view>

          <view v-else class="sug sug-none">
            <text class="sug-link" @click="regenerate(t)">生成建议</text>
            <text class="tag">{{ modeTag(t) }}</text>
          </view>
        </template>

        <view v-else class="sug sug-foot sug-foot-end">
          <text class="tag">{{ modeTag(t) }}</text>
        </view>
      </view>

      <view v-if="!todos.length" class="empty">
        <text class="empty-title">还没有待办</text>
        <text class="empty-sub">写一件要做的事，比如「明天去跑步」</text>
      </view>
    </view>

    <view class="safe-bottom"></view>
  </view>
</template>

<script>
import * as store from '../../common/store/todo-store.js';
import { createAgent } from '../../common/agent/llm/client.js';
import { postJSON } from '../../common/agent/http.js';
import { parseRich } from '../../common/agent/llm/rich.js';
import { shortPlaceName } from '../../common/location/current.js';
import { statusBarHeight, toast } from '../../common/ui.js';
import * as native from '../../common/native/android.js';
import { buildTodoStats } from '../../common/analytics/todo-stats.js';

const WEEK = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];

function isoLocal(d) {
  const p = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
}

const ERROR_TEXT = {
  NO_CONFIG: '还没配置模型地址',
  MODEL_UNREACHABLE: '连不上电脑上的模型服务，检查地址和是否已启动',
  MODEL_NOT_READY: '模型还没加载完，稍后再试',
  MODEL_TIMEOUT: '模型响应太慢，稍后重试',
  MAX_ROUNDS: '这次没想出合适建议，可以稍后重试',
  BAD_RESPONSE: '模型返回的格式不对',
  NO_WEATHER_DATA: '模型没查天气却写了天气数据，已拦下，重试一次',
  NO_WEATHER_DATA: '模型没查天气却写了天气数据，已拦下，重试一次',
  INTERRUPTED: '上次没生成完，重试一下'
};

export default {
  data() {
    return {
      statusBar: statusBarHeight(),
      draft: '',
      todos: [],
      items: [],
      mode: 'daily',
      segX: 0,
      cfgReady: false,
      overview: buildTodoStats([])
    };
  },
  computed: {
    overviewPct() {
      return this.overview && this.overview.total ? Math.round(this.overview.completionRate * 100) : 0;
    }
  },
  onShow() {
    // 只初始化一次：从设置页返回时重新 init 会把在途的建议误判为中断
    if (!store.state.loaded) store.init();
    this.mode = store.state.config.mode === 'compact' ? 'compact' : 'daily';
    this.sync();
    // 新建待办保存后返回列表会自动补生成；已有待办没有建议时也只在这里自动补一次
    this.autoGenerateMissing();
  },
  methods: {
    shortPlace(p) {
      return shortPlaceName(p);
    },
    modeTag(t) {
      return t.mode === 'compact' ? '简洁' : '日常';
    },
    autoGenerateMissing() {
      if (!store.isConfigured()) return;
      const missing = store.state.todos.filter((t) => t.status === 'open' && !t.suggestion);
      missing.forEach((t) => {
        this.generate(t);
      });
    },
    create() {
      uni.navigateTo({ url: '/pages/todo/edit' });
    },
    openEdit(id) {
      uni.navigateTo({ url: '/pages/todo/edit?id=' + encodeURIComponent(id) });
    },
    dueText(ts) {
      const d = new Date(Number(ts));
      const now = new Date();
      const same = (a, b) =>
        a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
      const hm = String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
      if (same(d, now)) return '今天 ' + hm;
      const tmr = new Date(now.getTime() + 86400000);
      if (same(d, tmr)) return '明天 ' + hm;
      return d.getMonth() + 1 + '/' + d.getDate() + ' ' + hm;
    },
    remindText(m) {
      return m === 'alarm' ? '闹钟' : m === 'sound' ? '提示音' : '通知';
    },
    segStart(e) {
      const t = e.touches && e.touches[0];
      this.segX = t ? t.clientX : 0;
    },
    segEnd(e) {
      const t = e.changedTouches && e.changedTouches[0];
      if (!t || !this.segX) {
        this.segX = 0;
        return;
      }
      const dx = t.clientX - this.segX;
      this.segX = 0;
      // 位移太小当点击处理，交给 @click
      if (Math.abs(dx) < 24) return;
      this.setMode(dx > 0 ? 'compact' : 'daily');
    },
    setMode(m) {
      if (this.mode === m) return;
      this.mode = m;
      store.saveConfig({ mode: m });
      toast(m === 'compact' ? '简洁模式：下一条起生效' : '日常模式：下一条起生效');
    },
    sync() {
      this.todos = store.state.todos.slice();
      this.overview = buildTodoStats(this.todos);//统计用函数，可视化输出工具
      this.items = this.todos.map((t) => {//返回新数组、对应、长度顺序不变，无需匹配排序。留有数据接口
        const sug = t.suggestion;
        const showable = sug && (sug.state === 'ok' || sug.state === 'stale');
        return Object.assign({}, t, { blocks: showable ? parseRich(sug.content) : [] });
      });
      this.cfgReady = store.isConfigured();
      // 桌面小组件读不到 localStorage，摘要要推给原生
      const open = this.todos.filter((t) => t.status === 'open');//列出未完成内容
      if (native.syncWidget) {
        native.syncWidget({ count: open.length, first: open.length ? open[0].title : '' });
      }
    },
    back() {
      uni.navigateBack({ delta: 1 });
    },
    goSettings() {
      uni.navigateTo({ url: '/pages/todo/settings' });
    },
    goStats() {
      uni.navigateTo({ url: '/pages/todo/stats' });
    },
    submit() {
      const text = this.draft.trim();
      if (!text) return;
      const todo = store.add(text);
      this.draft = '';
      this.sync();
      this.generate(todo);
    },
    toggle(id) {
      const t = store.toggleDone(id);
      const todo = t || store.find(id);
      // 标记完成就撤掉提醒；重新打开则按原时间补登记
      if (todo) {
        if (todo.status === 'done') {
          if (native.unremind) native.unremind(todo.id);
        } else if (todo.dueAt && native.remind) {
          native.remind({ id: todo.id, at: todo.dueAt, title: todo.title, mode: todo.remind || 'notify' });
        }
      }
      this.sync();
    },
    del(id) {
      if (native.unremind) native.unremind(id);
      store.remove(id);
      this.sync();
    },
    regenerate(todo) {
      if (todo.suggestion && todo.suggestion.state === 'pending') return;
      this.generate(todo);
    },
    errorText(sug) {
      return ERROR_TEXT[sug.errorCode] || '生成失败，稍后重试';
    },
    traceText(sug) {
      const t = sug.trace || {};
      const parts = [];
      parts.push(t.toolCalls && t.toolCalls.length ? '查了天气' : '直接回答');
      if (t.timeGuard && t.timeGuard.length) parts.push('时段已校正');
      if (t.latencyMs) parts.push((t.latencyMs / 1000).toFixed(1) + 's');
      return parts.join(' · ');
    },
    async generate(todo) {
      if (!todo || (todo.suggestion && todo.suggestion.state === 'pending')) return;
      if (!store.isConfigured()) {
        store.setSuggestion(todo.id, { state: 'failed', errorCode: 'NO_CONFIG', createdAt: Date.now() });
        this.sync();
        return;
      }

      store.setSuggestion(todo.id, { state: 'pending', createdAt: Date.now() });
      this.sync();

      const cfg = store.state.config;
      const now = new Date();
      const agent = createAgent({
        modelBase: cfg.modelBase,
        modelName: cfg.modelName || 'qwen3.5-9b',
        gatewayBase: cfg.gatewayBase,
        city: cfg.city || '广州',
        today: isoLocal(now),
        weekday: WEEK[now.getDay()],
        tone: cfg.adviceTone === 'B' ? 'B' : 'A',
        postJSON
      });

      const r = await agent.suggest(
        { title: todo.title, note: todo.note, place: todo.place, dueAt: todo.dueAt },
        { mode: todo.mode === 'compact' ? 'compact' : 'daily' }
      );

      if (r.ok) {
        store.setSuggestion(todo.id, {
          state: 'ok',
          content: r.content,
          trace: r.trace,
          createdAt: Date.now()
        });
      } else {
        store.setSuggestion(todo.id, {
          state: 'failed',
          errorCode: r.errorCode,
          trace: r.trace,
          createdAt: Date.now()
        });
        if (r.errorCode !== 'MODEL_UNREACHABLE') toast(this.errorText({ errorCode: r.errorCode }));
      }
      this.sync();
    }
  }
};
</script>

<style scoped>
.todo {
  display: flex;
  flex-direction: column;
  min-height: 100vh;
  padding: 0 28rpx;
  background: #f5f4f1;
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

.gear {
  font-size: 23rpx;
  color: #8a8e92;
  margin-right: 22rpx;
}

.plus {
  font-size: 40rpx;
  color: #157a52;
  line-height: 1;
  font-weight: 300;
  padding-left: 6rpx;
}

.top-title {
  font-size: 30rpx;
  font-weight: 600;
  color: #16181a;
}

.banner {
  margin-top: 6rpx;
  padding: 18rpx 22rpx;
  border-radius: 18rpx;
  background: #fff4ec;
  border: 1rpx solid #f6d9c8;
}

.banner text {
  font-size: 22rpx;
  color: #b4522a;
}

.todo-overview {
  margin-top: 18rpx;
  padding: 22rpx 24rpx 22rpx;
  background: #ffffff;
  border: 1rpx solid #edeae4;
  border-radius: 26rpx;
  box-shadow: 0 2rpx 14rpx rgba(22, 24, 26, 0.025);
}

.overview-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.overview-title {
  font-size: 22rpx;
  color: #8a8e92;
  letter-spacing: 1rpx;
}

.overview-link {
  font-size: 22rpx;
  color: #157a52;
}

.overview-main {
  display: flex;
  align-items: flex-end;
  margin-top: 12rpx;
}

.overview-percent {
  font-size: 54rpx;
  line-height: 1;
  font-weight: 600;
  color: #16181a;
  margin-right: 18rpx;
}

.overview-copy {
  display: flex;
  flex-direction: column;
  padding-bottom: 3rpx;
}

.overview-line {
  font-size: 24rpx;
  color: #16181a;
}

.overview-sub {
  font-size: 21rpx;
  color: #8a8e92;
  margin-top: 5rpx;
}

.overview-track {
  height: 10rpx;
  margin-top: 16rpx;
  border-radius: 5rpx;
  background: #f1efea;
  overflow: hidden;
}

.overview-fill {
  height: 100%;
  border-radius: 5rpx;
  background: #157a52;
}

.composer {
  display: flex;
  align-items: center;
  margin-top: 22rpx;
  padding: 14rpx 14rpx 14rpx 24rpx;
  background: #ffffff;
  border: 1rpx solid #edeae4;
  border-radius: 26rpx;
}

.input {
  flex: 1;
  font-size: 27rpx;
  color: #16181a;
  height: 56rpx;
}

.ph {
  color: #b6b4af;
}

.add-btn {
  height: 60rpx;
  padding: 0 30rpx;
  border-radius: 30rpx;
  background: #f1efea;
  display: flex;
  align-items: center;
  font-size: 24rpx;
  color: #b0b2b4;
}

.add-on {
  background: #16181a;
  color: #ffffff;
}

.modes {
  display: flex;
  align-items: center;
  margin-top: 18rpx;
}

.seg {
  position: relative;
  display: flex;
  width: 236rpx;
  height: 56rpx;
  padding: 4rpx;
  border-radius: 28rpx;
  background: #f1efea;
  margin-right: 16rpx;
}

.seg-thumb {
  position: absolute;
  top: 4rpx;
  left: 4rpx;
  width: calc(50% - 4rpx);
  height: calc(100% - 8rpx);
  border-radius: 24rpx;
  background: #157a52;
  transition: transform 0.22s cubic-bezier(0.4, 0, 0.2, 1);
}

.seg-compact .seg-thumb {
  transform: translateX(100%);
}

.seg-item {
  position: relative;
  z-index: 2;
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 22rpx;
  color: #8a8e92;
}

.seg-on {
  color: #ffffff;
  font-weight: 500;
}

.modes-hint {
  font-size: 19rpx;
  color: #b0b2b4;
}

.list {
  flex: 1;
  margin-top: 26rpx;
}

.card {
  background: #ffffff;
  border: 1rpx solid #edeae4;
  border-radius: 26rpx;
  padding: 24rpx 24rpx 20rpx;
  margin-bottom: 18rpx;
}

.card-done {
  opacity: 0.62;
}

.row {
  display: flex;
  align-items: center;
}

.meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  margin-top: 12rpx;
  padding-left: 50rpx;
}

.meta-item {
  font-size: 21rpx;
  color: #8a8e92;
  margin-right: 10rpx;
}

.tag {
  flex-shrink: 0;
  font-size: 19rpx;
  color: #157a52;
  background: #e8f6ef;
  border-radius: 8rpx;
  padding: 2rpx 10rpx;
  margin-left: auto;
}

.check {
  width: 34rpx;
  height: 34rpx;
  border-radius: 50%;
  border: 2rpx solid #d6d2ca;
  margin-right: 16rpx;
  flex-shrink: 0;
}

.check-on {
  background: #16181a;
  border-color: #16181a;
  display: flex;
  align-items: center;
  justify-content: center;
}

.check-mark {
  font-size: 20rpx;
  color: #ffffff;
  line-height: 1;
}

.title {
  flex: 1;
  font-size: 27rpx;
  color: #16181a;
  line-height: 1.5;
}

.title-done {
  text-decoration: line-through;
  color: #9a9d9f;
}

.del {
  width: 44rpx;
  text-align: right;
  font-size: 32rpx;
  color: #c9c6c0;
}

.sug {
  margin-top: 16rpx;
  padding-top: 16rpx;
  border-top: 1rpx solid #f2efe9;
}

.sug-pending {
  font-size: 23rpx;
  color: #a8abae;
}

.sug-wait {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.sug-body {
  display: flex;
  flex-direction: column;
}

.sug-line {
  margin-top: 6rpx;
}

.sug-text {
  font-size: 24rpx;
  color: #4a4d50;
  line-height: 1.75;
}

.kw {
  font-weight: 600;
  color: #16181a;
}

.sug-fail {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.fail-text {
  flex: 1;
  font-size: 22rpx;
  color: #b4522a;
  line-height: 1.6;
}

.retry {
  font-size: 22rpx;
  color: #d8481f;
  margin-left: 16rpx;
}

.sug-foot {
  display: flex;
  align-items: center;
  margin-top: 12rpx;
}

.sug-foot-end {
  justify-content: flex-end;
}

.sug-foot-end .tag,
.sug-wait .tag {
  margin-left: 0;
}

.regen {
  margin-left: auto;
  margin-right: 12rpx;
  font-size: 21rpx;
  color: #157a52;
}

.sug-meta {
  font-size: 19rpx;
  color: #b0b2b4;
}

.stale {
  font-size: 19rpx;
  color: #b08a78;
  margin-left: 12rpx;
}

.sug-none {
  display: flex;
  align-items: center;
  justify-content: flex-end;
}

.sug-none .tag {
  margin-left: 14rpx;
}

.sug-link {
  font-size: 22rpx;
  color: #8a8e92;
}

.empty {
  margin-top: 120rpx;
  display: flex;
  flex-direction: column;
  align-items: center;
}

.empty-title {
  font-size: 26rpx;
  color: #6e7276;
}

.empty-sub {
  margin-top: 10rpx;
  font-size: 22rpx;
  color: #b0b2b4;
}
</style>

<template>
  <view class="ring">
    <view :style="{ height: statusBar + 'px' }"></view>

    <view class="ring-top">
      <view class="ring-tag">
        <view class="pulse"></view>
        <text>{{ stopped ? '已停止响铃' : '随机闹钟 · 正在响' }}</text>
      </view>
      <text class="ring-date">{{ dateText }}</text>
    </view>

    <view class="ring-main">
      <text class="ring-clock mono">{{ clockText }}</text>
      <text class="ring-title">{{ stopped ? '闹钟已停' : '该起来了' }}</text>
    </view>

    <view class="ring-bottom">
      <view class="ring-hint" v-if="!stopped">
        <text>{{ maxRingLabel }}</text>
      </view>
      <view class="ring-hint" v-else>
        <text>已停止</text>
      </view>

      <view v-if="canSnooze" class="btn-snooze" @click="doSnooze">
        <text class="snooze-main">贪睡 {{ snoozeMinutes }} 分钟</text>
        <text class="snooze-sub">{{ snoozeSub }}</text>
      </view>

      <view class="btn-dismiss" @click="doDismiss">
        <text>我起来了</text>
      </view>

      <view class="safe-bottom"></view>
    </view>
  </view>
</template>

<script>
import * as store from '../../common/store/alarm-store.js';
import * as native from '../../common/native/android.js';
import { tsToHM, mmss, pad2, dayLabel } from '../../common/core/format.js';
import { statusBarHeight, toast } from '../../common/ui.js';

export default {
  data() {
    return {
      statusBar: statusBarHeight(),
      now: Date.now(),
      firing: null,
      stopped: false,
      elapsed: 0,
      soundOk: true
    };
  },
  computed: {
    cfg() {
      return store.state.config;
    },
    clockText() {
      const d = new Date(this.now);
      return pad2(d.getHours()) + ':' + pad2(d.getMinutes());
    },
    dateText() {
      const d = new Date(this.now);
      return dayLabel(this.now, this.now) + ' ' + pad2(d.getMonth() + 1) + '月' + pad2(d.getDate()) + '日';
    },
    planTime() {
      return this.firing ? tsToHM(this.firing.at) : '--:--';
    },
    maxRingLabel() {
      const left = Math.max(0, this.cfg.ring.maxRingSec - this.elapsed);
      return left > 0 ? '响铃将在 ' + mmss(left) + ' 后自动停止' : '正在停止…';
    },
    canSnooze() {
      const s = this.cfg.snooze;
      if (!s.enabled) return false;
      const used = (this.firing && this.firing.snoozeCount) || 0;
      return used < s.maxTimes;
    },
    snoozeMinutes() {
      return this.cfg.snooze.minutes;
    },
    snoozeSub() {
      const used = (this.firing && this.firing.snoozeCount) || 0;
      const max = this.cfg.snooze.maxTimes;
      if (!this.cfg.snooze.allowBeyondEnd) {
        return '已用 ' + used + '/' + max + ' 次 · 不超出最晚时间';
      }
      return '已用 ' + used + '/' + max + ' 次 · 可超出区间';
    }
  },
  onLoad() {
    // 没有存盘计划也要留在本页：此时原生很可能已经在响，关掉它比展示数据重要
    const firing = store.state.firing || store.state.plan;
    this.firing = firing ? Object.assign({}, firing) : { at: Date.now(), snooze: false };
    this.now = Date.now();
    this.startRing();
  },
  onShow() {
    this.startTimer();
  },
  onHide() {
    this.stopTimer();
  },
  onUnload() {
    this.stopTimer();
    native.stopRinging();
  },
  onBackPress() {
    return true; // 响铃页不允许返回键直接退出
  },
  methods: {
    startRing() {
      this.stopped = false;
      this.elapsed = 0;
      this.now = Date.now();
      const r = native.startRinging({
        title: '该起来了',
        text: '随机闹钟 ' + this.planTime,
        maxSec: this.cfg.ring.maxRingSec
      });
      this.soundOk = !!(r && r.ok);
      if (!this.soundOk) {
        // 没有铃声也至少震一下
        try {
          uni.vibrateLong();
        } catch (e) {
          /* ignore */
        }
      }
      this.startTimer();
    },
    startTimer() {
      this.stopTimer();
      this._t = setInterval(() => {
        this.now = Date.now();
        if (!this.stopped) {
          this.elapsed += 1;
          if (this.elapsed >= this.cfg.ring.maxRingSec) {
            this.stopSound();
          }
        }
      }, 1000);
    },
    stopTimer() {
      if (this._t) clearInterval(this._t);
      this._t = null;
    },
    stopSound() {
      if (this.stopped) return;
      this.stopped = true;
      native.stopAlarmSound();
      native.stopVibrate();
    },
    doSnooze() {
      const r = store.snooze();
      if (!r.ok) {
        if (r.reason === 'beyond-window-end') {
          uni.showModal({
            title: '会超出最晚时间',
            content: '再睡 ' + this.snoozeMinutes + ' 分钟就超过设定的最晚时间了。可以现在起来，或者去设置里允许超出。',
            confirmText: '现在起来',
            cancelText: '知道了',
            success: () => {}
          });
        } else if (r.reason === 'max-times') {
          toast('贪睡次数已用完');
        } else {
          toast('贪睡失败，请手动重排');
        }
        return;
      }
      native.stopRinging();
      this.stopTimer();
      toast('贪睡 ' + r.minutes + ' 分钟');
      setTimeout(() => {
        uni.reLaunch({ url: '/pages/index/index' });
      }, 400);
    },
    doDismiss() {
      native.stopRinging();
      store.dismiss();
      this.stopTimer();
      uni.reLaunch({ url: '/pages/index/index' });
    }
  }
};
</script>

<style scoped>
.ring {
  min-height: 100vh;
  background: #101215;
  color: #ffffff;
  display: flex;
  flex-direction: column;
  padding: 0 44rpx;
  box-sizing: border-box;
  position: relative;
  overflow: hidden;
}

.ring::before {
  content: '';
  position: absolute;
  top: -240rpx;
  left: 50%;
  width: 720rpx;
  height: 720rpx;
  margin-left: -360rpx;
  border-radius: 50%;
  background: radial-gradient(circle, rgba(240, 86, 43, 0.16) 0%, rgba(16, 18, 21, 0) 68%);
  pointer-events: none;
}

.ring-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-top: 28rpx;
  position: relative;
}

.ring-tag {
  display: flex;
  align-items: center;
  font-size: 22rpx;
  color: rgba(255, 255, 255, 0.6);
  letter-spacing: 1rpx;
}

.pulse {
  width: 14rpx;
  height: 14rpx;
  border-radius: 50%;
  background: #ff7a45;
  margin-right: 10rpx;
  box-shadow: 0 0 0 0 rgba(255, 122, 69, 0.6);
  animation: pulse 1.8s infinite;
}

@keyframes pulse {
  0% {
    box-shadow: 0 0 0 0 rgba(255, 122, 69, 0.5);
  }
  70% {
    box-shadow: 0 0 0 18rpx rgba(255, 122, 69, 0);
  }
  100% {
    box-shadow: 0 0 0 0 rgba(255, 122, 69, 0);
  }
}

.ring-date {
  font-size: 21rpx;
  color: rgba(255, 255, 255, 0.38);
}

.ring-main {
  flex: 1;
  display: flex;
  flex-direction: column;
  justify-content: center;
  padding-bottom: 40rpx;
  position: relative;
}

.ring-clock {
  font-size: 176rpx;
  line-height: 1;
  font-weight: 300;
  letter-spacing: -4rpx;
  color: #ffffff;
}

.ring-title {
  font-size: 40rpx;
  font-weight: 600;
  margin-top: 26rpx;
  color: #ff9d7a;
  letter-spacing: 2rpx;
}

.ring-bottom {
  padding-bottom: 30rpx;
  position: relative;
}

.ring-hint {
  text-align: center;
  font-size: 20rpx;
  color: rgba(255, 255, 255, 0.32);
  margin-bottom: 22rpx;
}

.btn-snooze {
  height: 126rpx;
  border-radius: 30rpx;
  background: rgba(255, 255, 255, 0.08);
  border: 1rpx solid rgba(255, 255, 255, 0.12);
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  margin-bottom: 18rpx;
}

.btn-snooze:active {
  background: rgba(255, 255, 255, 0.14);
}

.snooze-main {
  font-size: 32rpx;
  font-weight: 600;
  color: #ffffff;
}

.snooze-sub {
  font-size: 19rpx;
  color: rgba(255, 255, 255, 0.38);
  margin-top: 4rpx;
}

.btn-dismiss {
  height: 112rpx;
  border-radius: 30rpx;
  background: #f0562b;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 32rpx;
  font-weight: 600;
  color: #ffffff;
  letter-spacing: 2rpx;
}

.btn-dismiss:active {
  opacity: 0.88;
}

.safe-bottom {
  height: env(safe-area-inset-bottom);
}
</style>

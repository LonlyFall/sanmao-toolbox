<template>
  <view class="page auth">
    <view :style="{ height: statusBar + 'px' }"></view>

    <view class="top">
      <view class="top-side" @click="back"><text class="back">‹</text></view>
      <text class="top-title">登录</text>
      <view class="top-side right"></view>
    </view>

    <view class="card">
      <text class="card-title">登录账号</text>
      <text class="card-sub">登录后，地点词库和知识库按账号保存在电脑上，换手机也能用。</text>

      <view v-if="expired" class="notice">
        <text>登录已过期，重新登录一次就好。</text>
      </view>

      <view class="field">
        <text class="label">账号</text>
        <input
          class="input"
          v-model="account"
          placeholder="手机号或用户名"
          placeholder-class="ph"
          :disabled="busy"
        />
      </view>

      <view class="field last">
        <text class="label">密码</text>
        <input
          class="input"
          v-model="password"
          password
          placeholder="至少 8 位"
          placeholder-class="ph"
          :disabled="busy"
          confirm-type="done"
          @confirm="submit"
        />
        <text class="hint">密码只发给电脑上的网关校验，不会保存在手机里。</text>
      </view>

      <view v-if="error" class="error">
        <text>{{ error }}</text>
        <text v-if="networkIssue" class="error-link" @click="goSettings">去连接设置 ›</text>
      </view>

      <view class="primary" :class="{ busy }" @click="submit">
        <text>{{ busy ? '登录中…' : '登录' }}</text>
      </view>

      <view class="switch-line" @click="goRegister">
        <text class="switch-text">还没有账号？</text>
        <text class="switch-link">注册一个</text>
      </view>
    </view>

    <view class="gateway">
      <text class="gateway-label">工具网关（用于登录）</text>
      <text v-if="hasGateway" class="gateway-value mono">{{ gatewayText }}</text>
      <text v-else class="gateway-warn">还没填工具网关地址，登录前先在连接设置里填上。</text>
      <text v-if="!hasGateway" class="gateway-link" @click="goSettings">去连接设置 ›</text>
    </view>

    <view class="safe-bottom"></view>
  </view>
</template>

<script>
import * as store from '../../common/store/todo-store.js';
import * as auth from '../../common/store/auth-store.js';
import { signIn } from '../../common/agent/api/auth.js';
import { hostPort } from '../../common/agent/connectivity.js';
import { statusBarHeight, toast } from '../../common/ui.js';

export default {
  data() {
    return {
      statusBar: statusBarHeight(),
      account: '',
      password: '',
      busy: false,
      error: '',
      networkIssue: false,
      gatewayBase: '',
      expired: false
    };
  },
  computed: {
    hasGateway() {
      return !!this.gatewayBase;
    },
    gatewayText() {
      return hostPort(this.gatewayBase, 7801).text;
    }
  },
  onLoad() {
    store.init();
    auth.init();
    this.gatewayBase = store.state.config.gatewayBase || '';
    this.expired = auth.state.status === 'expired';
  },
  methods: {
    back() {
      uni.navigateBack({ delta: 1 });
    },
    goRegister() {
      uni.navigateTo({ url: '/pages/auth/register' });
    },
    goSettings() {
      uni.navigateTo({ url: '/pages/todo/settings' });
    },
    fail(text, networkIssue) {
      this.error = text;
      this.networkIssue = !!networkIssue;
    },
    async submit() {
      if (this.busy) return;
      this.error = '';
      this.networkIssue = false;
      const account = this.account.trim();
      if (!account) {
        this.fail('先填手机号或用户名');
        return;
      }
      if (!this.password) {
        this.fail('先填密码');
        return;
      }

      this.busy = true;
      try {
        const r = await signIn(this.gatewayBase, account, this.password);
        if (!r.ok) {
          const netCodes = ['NO_GATEWAY', 'NETWORK', 'TIMEOUT', 'SERVER'];
          this.fail(r.error || '登录失败，稍后再试', netCodes.indexOf(r.errorCode) >= 0);
          return;
        }
        toast('已登录');
        this.password = '';
        setTimeout(() => {
          uni.navigateBack({ delta: 1, fail: () => uni.reLaunch({ url: '/pages/todo/index' }) });
        }, 300);
      } finally {
        this.busy = false;
      }
    }
  }
};
</script>

<style scoped>
.auth {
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

.card {
  margin-top: 12rpx;
  background: #ffffff;
  border: 1rpx solid #edeae4;
  border-radius: 26rpx;
  padding: 30rpx 24rpx 26rpx;
}

.card-title {
  display: block;
  font-size: 32rpx;
  font-weight: 600;
  color: #16181a;
}

.card-sub {
  display: block;
  margin-top: 10rpx;
  font-size: 21rpx;
  color: #8a8e92;
  line-height: 1.6;
}

.notice {
  margin-top: 18rpx;
  padding: 14rpx 18rpx;
  border-radius: 14rpx;
  background: #fff4ec;
  border: 1rpx solid #f6d9c8;
}

.notice text {
  font-size: 21rpx;
  color: #b4522a;
}

.field {
  padding: 26rpx 0 20rpx;
  border-bottom: 1rpx solid #f2efe9;
}

.field.last {
  border-bottom: none;
  padding-bottom: 0;
}

.label {
  font-size: 24rpx;
  color: #16181a;
  font-weight: 500;
}

.input {
  margin-top: 12rpx;
  height: 64rpx;
  padding: 0 18rpx;
  background: #f7f5f1;
  border-radius: 14rpx;
  font-size: 25rpx;
  color: #16181a;
}

.ph {
  color: #b6b4af;
}

.hint {
  display: block;
  margin-top: 10rpx;
  font-size: 19rpx;
  color: #a8abae;
  line-height: 1.6;
}

.error {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  margin-top: 20rpx;
  padding: 16rpx 18rpx;
  border-radius: 14rpx;
  background: #fff4ec;
  border: 1rpx solid #f6d9c8;
}

.error text {
  font-size: 21rpx;
  color: #b4522a;
  line-height: 1.55;
}

.error-link {
  margin-left: 12rpx;
  color: #d8481f;
  text-decoration: underline;
}

.primary {
  margin-top: 26rpx;
  height: 84rpx;
  border-radius: 22rpx;
  background: #16181a;
  display: flex;
  align-items: center;
  justify-content: center;
}

.primary text {
  font-size: 26rpx;
  font-weight: 600;
  color: #ffffff;
  letter-spacing: 2rpx;
}

.primary.busy {
  opacity: 0.6;
}

.switch-line {
  margin-top: 22rpx;
  display: flex;
  justify-content: center;
  align-items: center;
}

.switch-text {
  font-size: 21rpx;
  color: #8a8e92;
}

.switch-link {
  font-size: 21rpx;
  color: #157a52;
  margin-left: 8rpx;
}

.gateway {
  margin-top: 22rpx;
  padding: 24rpx 22rpx;
  border-radius: 20rpx;
  background: #ffffff;
  border: 1rpx solid #edeae4;
}

.gateway-label {
  display: block;
  font-size: 21rpx;
  color: #8a8e92;
}

.gateway-value {
  display: block;
  margin-top: 8rpx;
  font-size: 24rpx;
  color: #16181a;
}

.gateway-warn {
  display: block;
  margin-top: 8rpx;
  font-size: 21rpx;
  color: #b4522a;
  line-height: 1.6;
}

.gateway-link {
  display: block;
  margin-top: 10rpx;
  font-size: 21rpx;
  color: #157a52;
}
</style>

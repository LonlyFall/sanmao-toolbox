<template>
  <view class="page cfg">
    <view :style="{ height: statusBar + 'px' }"></view>

    <view class="top">
      <view class="top-side" @click="back"><text class="back">‹</text></view>
      <text class="top-title">连接设置</text>
      <view class="top-side right"></view>
    </view>

    <view class="card summary">
      <view class="field">
        <text class="label">本机地址（手机）</text>
        <text class="value mono">{{ localText }}</text>
        <text class="hint">用来确认手机和电脑在同一 Wi-Fi；这不是电脑地址。</text>
      </view>
      <view class="field last">
        <text class="label">当前连接</text>
        <text class="value mono">模型 {{ modelAddr }}</text>
        <text class="value mono">网关 {{ gatewayAddr }}</text>
        <text v-if="tailscale" class="hint ok-hint">正在使用 Tailscale 固定地址，换 Wi-Fi 后一般不用改。</text>
        <text v-else class="hint">局域网地址可能随 DHCP 变化；换网络后先做一次连通性自检。</text>
      </view>
    </view>

    <view class="card">
      <view class="field">
        <text class="label">账号</text>
        <template v-if="accountUser">
          <text class="value">{{ accountName }}</text>
          <text
            class="hint"
            :class="{ 'ok-hint': accountStatus === 'active', 'warn-hint': accountStatus === 'expired' || accountStatus === 'offline' }"
          >{{ accountStatusText }}</text>
        </template>
        <template v-else>
          <text class="value">未登录</text>
          <text
            class="hint"
            :class="{ 'warn-hint': accountStatus === 'expired' }"
          >{{ accountStatusText || '登录后，地点词库和知识库按账号保存在电脑上。' }}</text>
        </template>
      </view>
      <view class="account-actions">
        <template v-if="!accountUser">
          <view class="test-btn" @click="goRegister"><text>注册</text></view>
          <view class="save-btn" @click="goLogin"><text>登录</text></view>
        </template>
        <template v-else>
          <view class="test-btn" @click="recheck"><text>{{ checking ? '校验中…' : '重新校验' }}</text></view>
          <view class="save-btn danger" @click="doLogout"><text>退出登录</text></view>
        </template>
      </view>
      <view class="lex-row" @click="goLexicon">
        <view class="lex-main">
          <text class="lex-title">地点词典</text>
          <text class="lex-sub">管理「42栋」这类叫法；登录后多台设备同步</text>
        </view>
        <text class="lex-arrow">›</text>
      </view>
      <view class="lex-row" @click="goKb">
        <view class="lex-main">
          <text class="lex-title">知识库</text>
          <text class="lex-sub">上传纯文本文档（.txt / .md 内容），用自己的话检索并查看出处</text>
        </view>
        <text class="lex-arrow">›</text>
      </view>
    </view>

    <view class="card">
      <view class="field">
        <text class="label">模型服务</text>
        <input
          class="input"
          v-model="form.modelBase"
          placeholder="http://192.168.1.10:1234"
          placeholder-class="ph"
        />
        <text class="hint">电脑上 LM Studio / Ollama 的地址，手机和电脑要在同一个 Wi-Fi</text>
      </view>

      <view class="field">
        <text class="label">模型名</text>
        <input class="input" v-model="form.modelName" placeholder="qwen3.5-9b" placeholder-class="ph" />
        <text class="hint">要和 /v1/models 里返回的 id 一致</text>
      </view>

      <view class="field">
        <text class="label">工具网关</text>
        <input
          class="input"
          v-model="form.gatewayBase"
          placeholder="http://192.168.1.10:7801"
          placeholder-class="ph"
        />
        <text class="hint">负责查天气，Key 存在电脑上，不放进手机</text>
      </view>

      <view class="field last">
        <text class="label">城市</text>
        <input class="input" v-model="form.city" placeholder="广州" placeholder-class="ph" />
        <text class="hint">查天气用，填中文城市名，不带“市”</text>
      </view>
    </view>

    <view class="actions">
      <view class="test-btn" @click="test">
        <text>{{ testing ? '自检中…' : '连通性自检' }}</text>
      </view>
      <view class="save-btn" @click="save">
        <text>保存</text>
      </view>
    </view>

    <view v-if="result" class="result" :class="{ bad: !result.ok }">
      <text>{{ result.text }}</text>
    </view>

    <view v-if="probe" class="probe" :class="{ bad: !probe.ok }">
      <view class="probe-head">
        <text class="probe-title">{{ probe.headline }}</text>
        <text class="probe-sub">{{ probe.model.latencyMs || 0 }} / {{ probe.gateway.latencyMs || 0 }} ms</text>
      </view>

      <view class="probe-row">
        <text class="probe-name">模型 1234</text>
        <text class="probe-status" :class="{ good: probe.model.kind === 'ok' }">{{ connStatus(probe.model) }}</text>
      </view>
      <text class="probe-detail">{{ probe.model.detail }}</text>

      <view class="probe-row">
        <text class="probe-name">工具网关 7801</text>
        <text class="probe-status" :class="{ good: probe.gateway.kind === 'ok' }">{{ connStatus(probe.gateway) }}</text>
      </view>
      <text class="probe-detail">{{ probe.gateway.detail }}</text>

      <text class="advice">{{ probe.advice }}</text>

      <view v-if="probe.suggestion" class="suggest" @click="applySuggestion">
        <text>使用建议地址：{{ probe.suggestion.label }}</text>
      </view>
    </view>

    <view class="guide">
      <text class="guide-title">电脑 IP 变了？用 Tailscale 固定地址</text>
      <view class="guide-step">
        <text class="guide-no">1</text>
        <text class="guide-text">电脑和手机都安装 Tailscale，登录同一账号。</text>
      </view>
      <view class="guide-step">
        <text class="guide-no">2</text>
        <text class="guide-text">电脑上运行 tailscale ip -4，得到 100.x.x.x 地址。</text>
      </view>
      <view class="guide-step">
        <text class="guide-no">3</text>
        <text class="guide-text">模型服务填 http://100.x.x.x:1234，工具网关填 http://100.x.x.x:7801。</text>
      </view>
      <view class="guide-step">
        <text class="guide-no">4</text>
        <text class="guide-text">100.x 地址不随校园网换 IP 变化，之后不用再改。</text>
      </view>
      <text class="guide-note">电脑局域网地址：Windows 运行 ipconfig，取「IPv4 地址」；Mac 在「系统设置 > 网络」查看。</text>
    </view>

    <view class="safe-bottom"></view>
  </view>
</template>

<script>
import * as store from '../../common/store/todo-store.js';
import * as auth from '../../common/store/auth-store.js';
import { verify, signOut } from '../../common/agent/api/auth.js';
import { getJSON } from '../../common/agent/http.js';
import { hostPort, isTailscaleHost, runSelfCheck, statusText } from '../../common/agent/connectivity.js';
import { netInfo } from '../../common/native/android.js';
import { statusBarHeight, toast } from '../../common/ui.js';

export default {
  data() {
    return {
      statusBar: statusBarHeight(),
      form: { modelBase: '', modelName: '', gatewayBase: '', city: '' },
      testing: false,
      result: null,
      probe: null,
      local: { ok: false, addresses: [] },
      accountUser: null,
      accountStatus: 'anonymous',
      checking: false
    };
  },
  computed: {
    localText() {
      if (this.local.addresses && this.local.addresses.length) return this.local.addresses.join('、');
      return this.local.ok ? '未获取到，请确认已连接 Wi-Fi' : '预览环境，需在 Android 真机查看';
    },
    modelAddr() {
      return hostPort(this.form.modelBase, 1234).text;
    },
    gatewayAddr() {
      return hostPort(this.form.gatewayBase, 7801).text;
    },
    tailscale() {
      return isTailscaleHost(hostPort(this.form.modelBase, 1234).host) ||
        isTailscaleHost(hostPort(this.form.gatewayBase, 7801).host);
    },
    accountName() {
      const u = this.accountUser;
      if (!u) return '';
      const phone = this.maskPhone(u.phone);
      return u.username + (phone ? ' · ' + phone : '');
    },
    accountStatusText() {
      const map = {
        active: '已登录，token 已保存在本机',
        saved: '已保存登录，正在校验…',
        offline: '暂时连不上网关，登录状态已保留，可稍后重新校验',
        expired: '登录已过期，请重新登录',
        no_gateway: '还没填网关地址，无法校验登录',
        anonymous: ''
      };
      return map[this.accountStatus] || '';
    }
  },
  onLoad() {
    store.init();
    auth.init();
    this.form = Object.assign({}, store.state.config);
    this.syncAccount();
    this.loadLocal();
  },
  onShow() {
    this.syncAccount();
    this.tryVerify();
  },
  methods: {
    connStatus: statusText,
    maskPhone(phone) {
      const p = String(phone || '');
      if (!/^\d{11}$/.test(p)) return p;
      return p.slice(0, 3) + '****' + p.slice(-4);
    },
    syncAccount() {
      auth.init();
      this.accountUser = auth.state.user ? Object.assign({}, auth.state.user) : null;
      this.accountStatus = auth.state.status;
    },
    async tryVerify() {
      if (!auth.state.token || auth.state.status === 'active') return;
      this.checking = true;
      await verify(store.state.config.gatewayBase);
      this.syncAccount();
      this.checking = false;
    },
    goLogin() {
      uni.navigateTo({ url: '/pages/auth/login' });
    },
    goRegister() {
      uni.navigateTo({ url: '/pages/auth/register' });
    },
    goLexicon() {
      uni.navigateTo({ url: '/pages/lexicon/index' });
    },
    goKb() {
      uni.navigateTo({ url: '/pages/kb/index' });
    },
    async recheck() {
      if (this.checking) return;
      this.checking = true;
      const r = await verify(store.state.config.gatewayBase);
      this.syncAccount();
      this.checking = false;
      if (r.state === 'active') toast('登录有效');
      else if (r.state === 'offline') toast('连不上网关，登录状态先保留');
      else if (r.state === 'no_gateway') toast('先填工具网关地址');
      else if (r.state === 'expired') toast('登录已过期，请重新登录');
    },
    doLogout() {
      uni.showModal({
        title: '退出登录',
        content: '退出后这台手机不再保留登录状态，重新登录后才能继续用账号里的词库。',
        confirmText: '退出',
        confirmColor: '#b4522a',
        success: (res) => {
          if (!res.confirm) return;
          this.checking = true;
          signOut(store.state.config.gatewayBase).then(() => {
            this.syncAccount();
            this.checking = false;
            toast('已退出登录');
          });
        }
      });
    },
    back() {
      uni.navigateBack({ delta: 1 });
    },
    loadLocal() {
      try {
        const n = netInfo();
        this.local = n && n.ok ? n : { ok: false, addresses: [] };
      } catch (e) {
        this.local = { ok: false, addresses: [] };
      }
    },
    check() {
      const f = this.form;
      if (!/^https?:\/\/.+/.test(f.modelBase)) return '模型服务地址要以 http:// 开头';
      if (!/^https?:\/\/.+/.test(f.gatewayBase)) return '工具网关地址要以 http:// 开头';
      if (!f.modelName.trim()) return '模型名不能为空';
      return '';
    },
    save() {
      const err = this.check();
      if (err) {
        this.result = { ok: false, text: err };
        return;
      }
      store.saveConfig({
        modelBase: this.form.modelBase.trim().replace(/\/+$/, ''),
        modelName: this.form.modelName.trim(),
        gatewayBase: this.form.gatewayBase.trim().replace(/\/+$/, ''),
        city: this.form.city.trim() || '广州'
      });
      toast('已保存');
      this.back();
    },
    async test() {
      if (this.testing) return;
      const err = this.check();
      if (err) {
        this.result = { ok: false, text: err };
        this.probe = null;
        return;
      }
      this.testing = true;
      this.result = null;
      this.probe = null;
      try {
        const report = await runSelfCheck({
          modelBase: this.form.modelBase.trim().replace(/\/+$/, ''),
          modelName: this.form.modelName.trim(),
          gatewayBase: this.form.gatewayBase.trim().replace(/\/+$/, ''),
          get: getJSON,
          timeoutMs: 8000
        });
        this.probe = report;
      } catch (e) {
        this.result = { ok: false, text: '自检失败：' + (e && e.message ? e.message : '网络错误') };
      }
      this.testing = false;
    },
    applySuggestion() {
      const s = this.probe && this.probe.suggestion;
      if (!s) return;
      if (s.field === 'modelBase') this.form.modelBase = s.value;
      if (s.field === 'gatewayBase') this.form.gatewayBase = s.value;
      toast('已填入建议地址，正在重新自检');
      this.test();
    }
  }
};
</script>

<style scoped>
.cfg {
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
  padding: 6rpx 24rpx;
}

.summary {
  padding-top: 2rpx;
  padding-bottom: 2rpx;
}

.field {
  padding: 24rpx 0 20rpx;
  border-bottom: 1rpx solid #f2efe9;
}

.field.last {
  border-bottom: none;
}

.label {
  font-size: 24rpx;
  color: #16181a;
  font-weight: 500;
}

.value {
  display: block;
  margin-top: 8rpx;
  font-size: 24rpx;
  color: #16181a;
  word-break: break-all;
}

.input {
  margin-top: 12rpx;
  height: 64rpx;
  padding: 0 18rpx;
  background: #f7f5f1;
  border-radius: 14rpx;
  font-size: 24rpx;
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

.ok-hint {
  color: #2e7d5b;
}

.warn-hint {
  color: #b4522a;
}

.account-actions {
  display: flex;
  margin-top: 18rpx;
  padding-bottom: 22rpx;
}

.lex-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 22rpx 0 24rpx;
  border-top: 1rpx solid #f2efe9;
}

.lex-main {
  flex: 1;
}

.lex-title {
  display: block;
  font-size: 24rpx;
  font-weight: 500;
  color: #16181a;
}

.lex-sub {
  display: block;
  margin-top: 6rpx;
  font-size: 19rpx;
  color: #a8abae;
  line-height: 1.5;
}

.lex-arrow {
  margin-left: 16rpx;
  font-size: 34rpx;
  color: #b6b4af;
  line-height: 1;
}

.actions {
  display: flex;
  margin-top: 26rpx;
}

.test-btn {
  flex: 1;
  height: 84rpx;
  border-radius: 22rpx;
  border: 1rpx solid #e6e2db;
  background: #ffffff;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 25rpx;
  color: #16181a;
  margin-right: 16rpx;
}

.save-btn {
  flex: 1;
  height: 84rpx;
  border-radius: 22rpx;
  background: #16181a;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 25rpx;
  color: #ffffff;
}

.save-btn.danger {
  background: #fff4ec;
  border: 1rpx solid #f6d9c8;
  color: #b4522a;
}

.result {
  margin-top: 20rpx;
  padding: 20rpx 22rpx;
  border-radius: 18rpx;
  background: #eef7f1;
  border: 1rpx solid #d6e9dd;
}

.result.bad {
  background: #fff4ec;
  border-color: #f6d9c8;
}

.result text {
  font-size: 21rpx;
  color: #2e7d5b;
  line-height: 1.6;
}

.result.bad text {
  color: #b4522a;
}

.probe {
  margin-top: 20rpx;
  padding: 22rpx;
  border-radius: 20rpx;
  background: #ffffff;
  border: 1rpx solid #d6e9dd;
}

.probe.bad {
  border-color: #f6d9c8;
}

.probe-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
}

.probe-title {
  font-size: 25rpx;
  font-weight: 600;
  color: #2e7d5b;
}

.probe.bad .probe-title {
  color: #b4522a;
}

.probe-sub {
  font-size: 18rpx;
  color: #a8abae;
}

.probe-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-top: 18rpx;
}

.probe-name {
  font-size: 23rpx;
  color: #16181a;
  font-weight: 500;
}

.probe-status {
  font-size: 19rpx;
  color: #b4522a;
  background: #fff4ec;
  border-radius: 20rpx;
  padding: 4rpx 14rpx;
}

.probe-status.good {
  color: #2e7d5b;
  background: #eef7f1;
}

.probe-detail {
  display: block;
  margin-top: 4rpx;
  font-size: 19rpx;
  color: #8a8e92;
  line-height: 1.5;
}

.advice {
  display: block;
  margin-top: 18rpx;
  padding: 16rpx 18rpx;
  border-radius: 14rpx;
  background: #f7f5f1;
  font-size: 21rpx;
  color: #16181a;
  line-height: 1.65;
}

.suggest {
  margin-top: 14rpx;
  padding: 16rpx 18rpx;
  border-radius: 14rpx;
  background: #eef7f1;
  border: 1rpx solid #d6e9dd;
}

.suggest text {
  font-size: 21rpx;
  color: #2e7d5b;
  line-height: 1.55;
}

.guide {
  margin-top: 22rpx;
  padding: 24rpx 22rpx;
  border-radius: 20rpx;
  background: #ffffff;
  border: 1rpx solid #edeae4;
}

.guide-title {
  display: block;
  font-size: 24rpx;
  font-weight: 600;
  color: #16181a;
}

.guide-step {
  display: flex;
  align-items: flex-start;
  margin-top: 14rpx;
}

.guide-no {
  width: 32rpx;
  height: 32rpx;
  flex-shrink: 0;
  margin-right: 10rpx;
  border-radius: 50%;
  background: #f3f1ec;
  color: #6e7276;
  font-size: 18rpx;
  text-align: center;
  line-height: 32rpx;
}

.guide-text {
  flex: 1;
  font-size: 20rpx;
  color: #6e7276;
  line-height: 1.6;
}

.guide-note {
  display: block;
  margin-top: 16rpx;
  font-size: 18rpx;
  color: #a8abae;
  line-height: 1.6;
}
</style>

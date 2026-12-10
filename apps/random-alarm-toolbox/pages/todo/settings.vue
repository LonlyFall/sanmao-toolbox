<template>
  <view class="page cfg">
    <view :style="{ height: statusBar + 'px' }"></view>

    <view class="top">
      <view class="top-side" @click="back"><text class="back">‹</text></view>
      <text class="top-title">连接设置</text>
      <view class="top-side right"></view>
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
        <text>{{ testing ? '测试中…' : '测试连接' }}</text>
      </view>
      <view class="save-btn" @click="save">
        <text>保存</text>
      </view>
    </view>

    <view v-if="result" class="result" :class="{ bad: !result.ok }">
      <text>{{ result.text }}</text>
    </view>

    <view class="safe-bottom"></view>
  </view>
</template>

<script>
import * as store from '../../common/store/todo-store.js';
import { getJSON } from '../../common/agent/http.js';
import { statusBarHeight, toast } from '../../common/ui.js';

export default {
  data() {
    return {
      statusBar: statusBarHeight(),
      form: { modelBase: '', modelName: '', gatewayBase: '', city: '' },
      testing: false,
      result: null
    };
  },
  onLoad() {
    store.init();
    this.form = Object.assign({}, store.state.config);
  },
  methods: {
    back() {
      uni.navigateBack({ delta: 1 });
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
      const err = this.check();
      if (err) {
        this.result = { ok: false, text: err };
        return;
      }
      this.testing = true;
      this.result = null;

      try {
        const models = await getJSON(this.form.modelBase.trim().replace(/\/+$/, '') + '/v1/models', 8000);
        const ids = (models && models.data ? models.data : []).map((m) => m.id);
        if (!ids.length) {
          this.result = { ok: false, text: '模型服务通了，但没返回模型列表' };
          this.testing = false;
          return;
        }
        const wanted = this.form.modelName.trim();
        if (wanted && ids.indexOf(wanted) < 0) {
          this.result = { ok: false, text: '连上了，但没有 ' + wanted + '，当前有：' + ids.join(', ') };
          this.testing = false;
          return;
        }

        const health = await getJSON(this.form.gatewayBase.trim().replace(/\/+$/, '') + '/health', 8000);
        if (!health || !health.ok) {
          this.result = { ok: false, text: '模型没问题，工具网关没响应' };
          this.testing = false;
          return;
        }

        this.result = {
          ok: true,
          text: '都通了 · 模型 ' + wanted + (health.fixture ? ' · 网关当前是 fixture 数据' : '')
        };
      } catch (e) {
        this.result = { ok: false, text: '连不上：' + (e && e.message ? e.message : '网络错误') };
      }
      this.testing = false;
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
</style>

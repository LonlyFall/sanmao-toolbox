<template>
  <view class="page lex">
    <view :style="{ height: statusBar + 'px' }"></view>

    <view class="top">
      <view class="top-side" @click="back"><text class="back">‹</text></view>
      <text class="top-title">地点词典</text>
      <view class="top-side right" @click="refresh">
        <text class="top-action">{{ refreshing ? '同步中' : '刷新' }}</text>
      </view>
    </view>

    <!-- 未登录 -->
    <view v-if="!loggedIn" class="card empty">
      <text class="empty-title">登录后管理你的词典</text>
      <text class="empty-sub">把常用叫法记成一句话，比如「42栋」=「计算机学院楼」。词库存电脑上，换手机登录同一账号就能同步。</text>
      <view class="actions">
        <view class="ghost" @click="goSettings"><text>连接设置</text></view>
        <view class="primary" @click="goLogin"><text>去登录</text></view>
      </view>
    </view>

    <block v-else>
      <view class="card summary">
        <view class="summary-row">
          <text class="summary-label">当前词库</text>
          <text class="summary-ver mono">{{ versionText }}</text>
        </view>
        <text class="summary-hint" :class="{ 'warn-hint': status === 'offline' || status === 'error' }">{{ syncHint }}</text>
        <text v-if="needGatewayLink" class="summary-link" @click="goSettings">去连接设置 ›</text>
      </view>

      <view v-if="notice" class="notice" :class="{ bad: !notice.ok }">
        <text class="notice-text">{{ notice.text }}</text>
        <text v-if="notice.link === 'login'" class="notice-link" @click="goLogin">去登录 ›</text>
        <text v-else-if="notice.link === 'settings'" class="notice-link" @click="goSettings">去连接设置 ›</text>
        <text v-else-if="notice.link === 'retry'" class="notice-link" @click="refresh">重试 ›</text>
      </view>

      <!-- 新增 / 编辑表单 -->
      <view v-if="formOpen" class="card editor">
        <text class="card-title">{{ editingId ? '编辑词条' : '新增词条' }}</text>
        <view class="field">
          <text class="label">词（最多 20 字）</text>
          <input
            class="input"
            v-model="form.term"
            maxlength="20"
            placeholder="例如：42栋"
            placeholder-class="ph"
            :disabled="saving"
          />
        </view>
        <view class="field">
          <text class="label">含义（最多 80 字）</text>
          <input
            class="input"
            v-model="form.meaning"
            maxlength="80"
            :placeholder="form.type === 'time_alias' ? '时间别名写成 08:00 或 08:00-09:30' : '例如：计算机学院楼'"
            placeholder-class="ph"
            :disabled="saving"
          />
        </view>
        <view class="field">
          <text class="label">类型</text>
          <view class="chips">
            <view
              v-for="t in types"
              :key="t.value"
              class="chip"
              :class="{ 'chip-on': form.type === t.value }"
              @click="pickType(t.value)"
            >
              <text>{{ t.label }}</text>
            </view>
          </view>
          <text v-if="form.type === 'time_alias'" class="hint">时间别名的含义要写成 08:00 或 08:00-09:30，例如「早八」→「08:00」。</text>
        </view>
        <view class="field last">
          <text class="label">标签（可空，最多 5 个，用逗号分隔）</text>
          <input
            class="input"
            v-model="form.tagsText"
            maxlength="80"
            placeholder="例如：campus, building"
            placeholder-class="ph"
            :disabled="saving"
          />
        </view>
        <view v-if="formError" class="form-error">
          <text>{{ formError }}</text>
        </view>
        <view class="actions">
          <view class="ghost" @click="closeForm"><text>取消</text></view>
          <view class="primary" :class="{ busy: saving }" @click="saveForm">
            <text>{{ saving ? '保存中…' : (editingId ? '保存修改' : '添加') }}</text>
          </view>
        </view>
      </view>

      <view class="list-head">
        <text class="list-title">共 {{ entries.length }} 条</text>
        <view v-if="canAdd && !formOpen" class="add-btn" @click="openAdd"><text>+ 新增词条</text></view>
      </view>

      <view v-if="!entries.length && !formOpen" class="card empty">
        <text class="empty-title">{{ loadFailed ? '暂时读不到词典' : '还没有词条' }}</text>
        <text class="empty-sub">{{ loadFailed ? (errorText || '检查网络后重试') : '点「新增词条」记下第一个常用叫法，比如「42栋」→「计算机学院楼」。' }}</text>
        <view class="actions">
          <view class="ghost" @click="refresh"><text>重新同步</text></view>
          <view v-if="canAdd && !loadFailed" class="primary" @click="openAdd"><text>新增词条</text></view>
        </view>
      </view>

      <view v-else class="list">
        <view v-for="e in entries" :key="e.id" class="card entry" :data-id="e.id">
          <view class="entry-head">
            <text class="entry-term">{{ e.term }}</text>
            <text class="entry-type">{{ typeLabel(e.type) }}</text>
          </view>
          <text class="entry-meaning">{{ e.meaning }}</text>
          <view class="entry-foot">
            <view class="entry-tags">
              <text v-for="t in e.tags" :key="t" class="tag">{{ t }}</text>
              <text class="entry-ver">v{{ e.version }}</text>
            </view>
            <view class="entry-actions">
              <text v-if="confirmId !== e.id" class="act" @click="openEdit(e)">编辑</text>
              <text v-if="confirmId !== e.id" class="act danger" @click="askDelete(e)">删除</text>
              <block v-else>
                <text class="act danger bold" @click="doDelete(e)">{{ removingId === e.id ? '删除中…' : '确认删除' }}</text>
                <text class="act" @click="confirmId = ''">取消</text>
              </block>
            </view>
          </view>
          <text v-if="confirmId === e.id" class="confirm-hint">删除后其他设备同步时也会消失，确定吗？</text>
        </view>
      </view>

      <text class="footnote">词典只用来理解叫法，不会替你补出没说的地点。多台设备以电脑上的版本为准。</text>
    </block>

    <view class="safe-bottom"></view>
  </view>
</template>

<script>
import * as todoStore from '../../common/store/todo-store.js';
import * as auth from '../../common/store/auth-store.js';
import * as lex from '../../common/store/lexicon-store.js';
import { TYPES, validateEntry, parseTagsText, entryTypeLabel } from '../../common/agent/api/lexicon-api.js';
import { statusBarHeight, toast } from '../../common/ui.js';

function emptyForm() {
  return { term: '', meaning: '', type: 'place', tagsText: '' };
}

export default {
  data() {
    return {
      statusBar: statusBarHeight(),
      types: TYPES,
      loggedIn: false,
      entries: [],
      version: '',
      updatedAt: '',
      status: 'idle',
      errorCode: '',
      errorText: '',
      refreshing: false,
      notice: null,
      formOpen: false,
      editingId: '',
      form: emptyForm(),
      formError: '',
      saving: false,
      removingId: '',
      confirmId: ''
    };
  },
  computed: {
    versionText() {
      return this.version || '未同步';
    },
    syncHint() {
      if (this.status === 'loading') return '正在从电脑同步…';
      if (this.status === 'offline') {
        return '暂时连不上电脑，下面是上次同步的内容' + (this.updatedAt ? '（' + this.timeText(this.updatedAt) + '）' : '');
      }
      if (this.status === 'error') return this.errorText || '暂时读不到词典';
      if (this.status === 'ready') {
        return '最后更新 ' + this.timeText(this.updatedAt) + ' · 多台设备以电脑上的版本为准';
      }
      return '登录后从电脑同步词库';
    },
    needGatewayLink() {
      return this.status === 'offline' || this.status === 'error' || this.errorCode === 'NO_GATEWAY';
    },
    canAdd() {
      return !!this.version && this.status !== 'error';
    },
    loadFailed() {
      return this.status === 'error' && !this.entries.length;
    }
  },
  onLoad() {
    todoStore.init();
    auth.init();
    lex.bindOwner();
    this.pullState();
  },
  onShow() {
    auth.init();
    lex.bindOwner();
    this.loggedIn = !!auth.state.token;
    this.pullState();
    if (this.loggedIn) this.refresh();
  },
  methods: {
    typeLabel: entryTypeLabel,
    gatewayBase() {
      todoStore.init();
      return todoStore.state.config.gatewayBase || '';
    },
    timeText(iso) {
      return String(iso || '').slice(0, 16).replace('T', ' ');
    },
    pullState() {
      const s = lex.state;
      this.entries = (s.lexicon.entries || []).map((e) => Object.assign({}, e, { tags: (e.tags || []).slice() }));
      this.version = s.lexicon.version || '';
      this.updatedAt = s.lexicon.updated_at || '';
      this.status = s.status;
      this.errorCode = s.errorCode || '';
      this.errorText = s.error || '';
      this.loggedIn = !!auth.state.token;
    },
    back() {
      uni.navigateBack({ delta: 1, fail: () => uni.reLaunch({ url: '/pages/todo/index' }) });
    },
    goLogin() {
      uni.navigateTo({ url: '/pages/auth/login' });
    },
    goSettings() {
      uni.navigateTo({ url: '/pages/todo/settings' });
    },
    syncFailure(r, prefix) {
      const code = (r && r.errorCode) || 'NETWORK';
      const text = (r && r.error) || '同步失败，稍后再试';
      if (code === 'UNAUTHORIZED') {
        this.notice = { ok: false, text: '登录已过期，请重新登录', link: 'login' };
        return;
      }
      const cached = code === 'NETWORK' || code === 'TIMEOUT' || code === 'SERVER' || code === 'NO_GATEWAY';
      const link = code === 'NO_GATEWAY' ? 'settings' : 'retry';
      this.notice = {
        ok: false,
        text: (prefix || '') + text + (cached && this.entries.length ? '，先显示上次同步的词库' : ''),
        link
      };
    },
    async refresh() {
      if (this.refreshing) return;
      if (!auth.state.token) {
        lex.bindOwner();
        this.pullState();
        return;
      }
      this.refreshing = true;
      if (!this.entries.length) this.status = 'loading';
      this.notice = null;
      let r;
      try {
        r = await lex.sync(this.gatewayBase());
      } catch (e) {
        r = { ok: false, errorCode: 'NETWORK', error: '同步失败，稍后再试' };
      }
      this.refreshing = false;
      this.pullState();
      if (r.ok) {
        this.notice = null;
        return;
      }
      if (r.state === 'anonymous') return;
      this.syncFailure(r);
    },
    openAdd() {
      this.editingId = '';
      this.form = emptyForm();
      this.formError = '';
      this.formOpen = true;
      this.confirmId = '';
      this.notice = null;
    },
    openEdit(e) {
      this.editingId = e.id;
      this.form = {
        term: e.term,
        meaning: e.meaning,
        type: e.type,
        tagsText: (e.tags || []).join(', ')
      };
      this.formError = '';
      this.formOpen = true;
      this.confirmId = '';
      this.notice = null;
    },
    closeForm() {
      if (this.saving) return;
      this.formOpen = false;
      this.editingId = '';
      this.formError = '';
      this.form = emptyForm();
    },
    pickType(value) {
      if (this.saving) return;
      this.form.type = value;
    },
    askDelete(e) {
      if (this.saving) return;
      this.confirmId = e.id;
    },
    async saveForm() {
      if (this.saving) return;
      this.formError = '';
      this.notice = null;
      const input = {
        term: this.form.term,
        meaning: this.form.meaning,
        type: this.form.type,
        tags: parseTagsText(this.form.tagsText)
      };
      const checked = validateEntry(input);
      if (!checked.ok) {
        this.formError = checked.message;
        return;
      }
      this.saving = true;
      this.confirmId = '';
      const wasEditing = !!this.editingId;
      let r;
      try {
        r = wasEditing
          ? await lex.editEntry(this.gatewayBase(), this.editingId, checked.value)
          : await lex.addEntry(this.gatewayBase(), checked.value);
      } catch (e) {
        r = { ok: false, errorCode: 'NETWORK', error: '保存失败，检查网络后再试' };
      }
      this.saving = false;
      this.pullState();

      if (r.ok) {
        this.formOpen = false;
        this.editingId = '';
        this.form = emptyForm();
        this.notice = null;
        toast(wasEditing ? '已保存' : '已添加');
        return;
      }
      if (r.errorCode === 'UNAUTHORIZED') {
        this.formOpen = false;
        this.editingId = '';
        this.notice = { ok: false, text: '登录已过期，请重新登录', link: 'login' };
        return;
      }
      if (r.errorCode === 'LEXICON_CONFLICT') {
        this.notice = { ok: false, text: (r.error || '其他设备刚更新了词典，请按最新内容再改一次') + '；确认后可以再点一次保存' };
        return;
      }
      if (r.errorCode === 'NOT_FOUND') {
        this.formOpen = false;
        this.editingId = '';
        this.notice = { ok: false, text: (r.error || '没有这个词条') + '，列表已刷新' };
        return;
      }
      if (r.errorCode === 'LEXICON_DUPLICATE_TERM' || r.errorCode === 'LEXICON_TOO_LARGE' || r.errorCode === 'LEXICON_INVALID') {
        this.formError = r.serverMessage || r.error;
        return;
      }
      this.notice = {
        ok: false,
        text: (r.error || '保存失败') + '，填的内容还在，可以稍后再点保存',
        link: r.errorCode === 'NO_GATEWAY' ? 'settings' : ''
      };
    },
    async doDelete(e) {
      if (this.saving) return;
      this.saving = true;
      this.removingId = e.id;
      this.notice = null;
      let r;
      try {
        r = await lex.removeEntry(this.gatewayBase(), e.id);
      } catch (err) {
        r = { ok: false, errorCode: 'NETWORK', error: '删除失败，检查网络后再试' };
      }
      this.saving = false;
      this.removingId = '';
      this.confirmId = '';
      this.pullState();

      if (r.ok) {
        toast('已删除');
        return;
      }
      if (r.errorCode === 'UNAUTHORIZED') {
        this.notice = { ok: false, text: '登录已过期，请重新登录', link: 'login' };
        return;
      }
      if (r.errorCode === 'LEXICON_CONFLICT') {
        this.notice = { ok: false, text: '其他设备刚更新了词典，列表已刷新为最新，确认后再点一次删除' };
        return;
      }
      if (r.errorCode === 'NOT_FOUND') {
        this.notice = { ok: false, text: '没有这个词条，可能已被其他设备删除，列表已刷新' };
        return;
      }
      this.notice = {
        ok: false,
        text: (r.error || '删除失败') + '，列表没有改动',
        link: r.errorCode === 'NO_GATEWAY' ? 'settings' : ''
      };
    }
  }
};
</script>

<style scoped>
.lex {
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
  width: 130rpx;
}

.top-side.right {
  text-align: right;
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

.top-action {
  font-size: 23rpx;
  color: #157a52;
}

.card {
  margin-top: 12rpx;
  background: #ffffff;
  border: 1rpx solid #edeae4;
  border-radius: 26rpx;
  padding: 6rpx 24rpx;
}

.summary {
  padding: 22rpx 24rpx 20rpx;
}

.summary-row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
}

.summary-label {
  font-size: 24rpx;
  color: #16181a;
  font-weight: 500;
}

.summary-ver {
  font-size: 22rpx;
  color: #157a52;
}

.summary-hint {
  display: block;
  margin-top: 10rpx;
  font-size: 20rpx;
  color: #8a8e92;
  line-height: 1.6;
}

.warn-hint {
  color: #b4522a;
}

.summary-link {
  display: block;
  margin-top: 8rpx;
  font-size: 21rpx;
  color: #157a52;
}

.notice {
  margin-top: 16rpx;
  padding: 18rpx 20rpx;
  border-radius: 18rpx;
  background: #eef7f1;
  border: 1rpx solid #d6e9dd;
}

.notice.bad {
  background: #fff4ec;
  border-color: #f6d9c8;
}

.notice-text {
  font-size: 21rpx;
  color: #b4522a;
  line-height: 1.6;
}

.notice-link {
  margin-left: 10rpx;
  font-size: 21rpx;
  color: #d8481f;
  text-decoration: underline;
}

.editor {
  padding: 26rpx 24rpx 24rpx;
}

.card-title {
  display: block;
  font-size: 28rpx;
  font-weight: 600;
  color: #16181a;
}

.field {
  padding: 22rpx 0 18rpx;
  border-bottom: 1rpx solid #f2efe9;
}

.field.last {
  border-bottom: none;
}

.label {
  font-size: 23rpx;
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

.chips {
  display: flex;
  flex-wrap: wrap;
  margin-top: 8rpx;
}

.chip {
  margin-top: 12rpx;
  margin-right: 12rpx;
  padding: 10rpx 20rpx;
  border-radius: 22rpx;
  background: #f3f1ec;
  font-size: 22rpx;
  color: #6e7276;
}

.chip-on {
  background: #16181a;
  color: #ffffff;
}

.form-error {
  margin-top: 14rpx;
  padding: 14rpx 18rpx;
  border-radius: 14rpx;
  background: #fff4ec;
  border: 1rpx solid #f6d9c8;
}

.form-error text {
  font-size: 21rpx;
  color: #b4522a;
  line-height: 1.55;
}

.actions {
  display: flex;
  margin-top: 22rpx;
}

.ghost,
.primary {
  flex: 1;
  height: 80rpx;
  border-radius: 22rpx;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 25rpx;
}

.ghost {
  border: 1rpx solid #e6e2db;
  background: #ffffff;
  color: #16181a;
  margin-right: 16rpx;
}

.primary {
  background: #16181a;
  color: #ffffff;
}

.primary.busy {
  opacity: 0.6;
}

.list-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-top: 24rpx;
  padding: 0 4rpx;
}

.list-title {
  font-size: 23rpx;
  color: #6e7276;
}

.add-btn {
  padding: 12rpx 22rpx;
  border-radius: 22rpx;
  background: #16181a;
}

.add-btn text {
  font-size: 22rpx;
  color: #ffffff;
}

.empty {
  padding: 40rpx 26rpx 34rpx;
}

.empty-title {
  display: block;
  font-size: 30rpx;
  font-weight: 600;
  color: #16181a;
}

.empty-sub {
  display: block;
  margin-top: 14rpx;
  font-size: 22rpx;
  color: #8a8e92;
  line-height: 1.7;
}

.entry {
  padding: 22rpx 24rpx 20rpx;
}

.entry-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.entry-term {
  font-size: 28rpx;
  font-weight: 600;
  color: #16181a;
}

.entry-type {
  font-size: 19rpx;
  color: #157a52;
  background: #eef7f1;
  border-radius: 20rpx;
  padding: 4rpx 14rpx;
}

.entry-meaning {
  display: block;
  margin-top: 10rpx;
  font-size: 24rpx;
  color: #3d4247;
  line-height: 1.6;
  word-break: break-all;
}

.entry-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-top: 16rpx;
}

.entry-tags {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  flex: 1;
}

.tag {
  margin-right: 10rpx;
  padding: 4rpx 12rpx;
  border-radius: 12rpx;
  background: #f3f1ec;
  font-size: 18rpx;
  color: #6e7276;
}

.entry-ver {
  font-size: 18rpx;
  color: #a8abae;
}

.entry-actions {
  display: flex;
  align-items: center;
  flex-shrink: 0;
}

.act {
  margin-left: 20rpx;
  font-size: 22rpx;
  color: #157a52;
}

.act.danger {
  color: #b4522a;
}

.act.bold {
  font-weight: 600;
}

.confirm-hint {
  display: block;
  margin-top: 12rpx;
  font-size: 19rpx;
  color: #b4522a;
  line-height: 1.6;
}

.footnote {
  display: block;
  margin-top: 22rpx;
  padding: 0 6rpx;
  font-size: 19rpx;
  color: #a8abae;
  line-height: 1.6;
}
</style>

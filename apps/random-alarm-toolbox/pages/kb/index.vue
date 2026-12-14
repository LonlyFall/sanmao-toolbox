<template>
  <view class="page kb">
    <view :style="{ height: statusBar + 'px' }"></view>

    <view class="top">
      <view class="top-side" @click="back"><text class="back">‹</text></view>
      <text class="top-title">知识库</text>
      <view class="top-side right" @click="refresh">
        <text class="top-action">{{ refreshing ? '同步中' : '刷新' }}</text>
      </view>
    </view>

    <!-- 未登录 -->
    <view v-if="!loggedIn" class="card empty">
      <text class="empty-title">登录后使用知识库</text>
      <text class="empty-sub">把课程笔记、校园地点这类资料存进来，用自己的话提问，结果会带出处和原文片段。文档按账号保存在电脑上。</text>
      <view class="actions">
        <view class="ghost" @click="goSettings"><text>连接设置</text></view>
        <view class="primary" @click="goLogin"><text>去登录</text></view>
      </view>
    </view>

    <block v-else>
      <view class="card summary">
        <view class="summary-row">
          <text class="summary-label">我的知识库</text>
          <text class="summary-count">共 {{ documents.length }} 份文档</text>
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

      <!-- 检索 -->
      <view class="card search-card">
        <text class="card-title">问一问</text>
        <view class="search-row">
          <input
            class="input search-input"
            v-model="query"
            maxlength="100"
            placeholder="例如：42栋怎么走"
            placeholder-class="ph"
            :disabled="searching"
            confirm-type="search"
            @confirm="doSearch"
          />
          <view class="search-btn" :class="{ busy: searching }" @click="doSearch">
            <text>{{ searching ? '检索中…' : '检索' }}</text>
          </view>
        </view>
        <text class="hint">用自己的话提问，只查你自己上传的文档；结果会标出文档标题和段号。</text>

        <view v-if="searchError" class="form-error search-error">
          <text>{{ searchError }}</text>
          <text v-if="searchErrorLink === 'login'" class="inline-link" @click="goLogin">去登录 ›</text>
          <text v-else-if="searchErrorLink === 'settings'" class="inline-link" @click="goSettings">去连接设置 ›</text>
        </view>

        <view v-if="searchDone && !hits.length" class="search-none">
          <text class="search-none-title">没找到相关内容</text>
          <text class="hint">换个说法或关键词再试；也可以先把相关资料上传到下面。</text>
        </view>

        <view v-if="hits.length" class="hits">
          <text class="hits-title">找到 {{ hits.length }} 条相关片段 · {{ modeLabel }}</text>
          <view v-for="(h, idx) in hits" :key="(h.id || 0) + '-' + idx" class="hit">
            <view class="hit-head">
              <text class="hit-title">{{ h.title }}</text>
              <text class="hit-badge">第 {{ h.seq + 1 }} 段</text>
            </view>
            <text class="hit-text">{{ h.text }}</text>
            <view class="hit-foot">
              <text class="hit-from">出处：{{ h.title }} · 第 {{ h.seq + 1 }} 段</text>
              <text class="hit-score">相关度 {{ scoreText(h.score) }}</text>
            </view>
          </view>
        </view>
      </view>

      <!-- 上传表单 -->
      <view v-if="formOpen" class="card editor kb-editor">
        <text class="card-title">上传文档</text>
        <view class="field">
          <text class="label">标题（可空，最多 100 字）</text>
          <input
            class="input"
            v-model="form.title"
            maxlength="100"
            placeholder="例如：校园地点"
            placeholder-class="ph"
            :disabled="saving"
          />
        </view>
        <view class="field last">
          <view class="label-row">
            <text class="label">正文（纯文本）</text>
            <!-- #ifdef H5 -->
            <text class="file-btn" @click="pickFile">从 .txt / .md 读取</text>
            <!-- #endif -->
          </view>
          <textarea
            class="textarea"
            v-model="form.text"
            maxlength="-1"
            placeholder="粘贴或输入纯文本内容，例如课程笔记、校园地点说明"
            placeholder-class="ph"
            :disabled="saving"
            auto-height
          />
          <text class="hint">只收纯文本（.txt / .md 内容）；PDF、Word、图片暂不支持，请打开后把文字粘贴到这里。单份约 64KB 以内。</text>
          <text v-if="fileHint" class="file-hint">{{ fileHint }}</text>
        </view>
        <view v-if="formError" class="form-error">
          <text>{{ formError }}</text>
        </view>
        <view class="actions">
          <view class="ghost" @click="closeForm"><text>取消</text></view>
          <view class="primary" :class="{ busy: saving }" @click="submitUpload">
            <text>{{ saving ? '上传中…' : '上传' }}</text>
          </view>
        </view>
      </view>

      <view class="list-head">
        <text class="list-title">文档（{{ documents.length }}）</text>
        <view v-if="!formOpen" class="add-btn upload-btn" @click="openUpload"><text>+ 上传文档</text></view>
      </view>

      <view v-if="!documents.length && !formOpen" class="card empty">
        <text class="empty-title">{{ loadFailed ? '暂时读不到知识库' : '还没有文档' }}</text>
        <text class="empty-sub">{{ loadFailed ? (errorText || '检查网络后重试') : '上传第一篇纯文本文档，比如校园地点或课程笔记，之后就能在上面的「问一问」里检索。' }}</text>
        <view class="actions">
          <view class="ghost" @click="refresh"><text>重新读取</text></view>
          <view v-if="!loadFailed" class="primary upload-btn" @click="openUpload"><text>上传文档</text></view>
        </view>
      </view>

      <view v-else class="list">
        <view v-for="d in documents" :key="d.id" class="card doc" :data-id="d.id">
          <view class="doc-head">
            <text class="doc-title">{{ d.title }}</text>
            <text class="doc-chunks">{{ d.chunks }} 段</text>
          </view>
          <view class="doc-foot">
            <text class="doc-time">{{ timeText(d.created_at) }} 添加</text>
            <view class="doc-actions">
              <text v-if="confirmId !== d.id" class="act danger" @click="askDelete(d)">删除</text>
              <block v-else>
                <text class="act danger bold" @click="doDelete(d)">{{ removingId === d.id ? '删除中…' : '确认删除' }}</text>
                <text class="act" @click="confirmId = ''">取消</text>
              </block>
            </view>
          </view>
          <text v-if="confirmId === d.id" class="confirm-hint">删除后这份文档的所有片段都会移除，检索也查不到，确定吗？</text>
        </view>
      </view>

      <text class="footnote">文档存在电脑上，只检索你自己账号的内容。退出或换账号后，本机缓存会清空。</text>
    </block>

    <view class="safe-bottom"></view>
  </view>
</template>

<script>
import * as todoStore from '../../common/store/todo-store.js';
import * as auth from '../../common/store/auth-store.js';
import * as kb from '../../common/store/kb-store.js';
import * as kbApi from '../../common/agent/api/kb-api.js';
import { statusBarHeight, toast } from '../../common/ui.js';

function emptyForm() {
  return { title: '', text: '' };
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

export default {
  data() {
    return {
      statusBar: statusBarHeight(),
      loggedIn: false,
      documents: [],
      embed: false,
      status: 'idle',
      errorCode: '',
      errorText: '',
      refreshing: false,
      notice: null,
      query: '',
      searching: false,
      hits: [],
      searchMode: '',
      searchDone: false,
      searchError: '',
      searchErrorLink: '',
      formOpen: false,
      form: emptyForm(),
      formError: '',
      fileHint: '',
      saving: false,
      removingId: '',
      confirmId: ''
    };
  },
  computed: {
    syncHint() {
      if (this.status === 'loading') return '正在从电脑读取文档列表…';
      if (this.status === 'offline') return '暂时连不上电脑，下面是上次读取的列表，检索和上传要等连上后再用';
      if (this.status === 'error') return this.errorText || '暂时读不到知识库';
      if (this.status === 'ready') {
        return '文档存在电脑上，检索只查你自己账号的内容 · ' + (this.embed ? '向量 + 关键词检索' : '关键词检索');
      }
      return '登录后从电脑读取文档列表';
    },
    needGatewayLink() {
      return this.status === 'offline' || this.status === 'error' || this.errorCode === 'NO_GATEWAY';
    },
    loadFailed() {
      return this.status === 'error' && !this.documents.length;
    },
    modeLabel() {
      return this.searchMode === 'vector' ? '向量检索' : '关键词检索';
    }
  },
  onLoad() {
    todoStore.init();
    auth.init();
    kb.bindOwner();
    this.pullState();
  },
  onShow() {
    auth.init();
    kb.bindOwner();
    this.loggedIn = !!auth.state.token;
    this.pullState();
    if (this.loggedIn) {
      this.refresh();
    } else {
      this.resetForAnonymous();
    }
  },
  methods: {
    gatewayBase() {
      todoStore.init();
      return todoStore.state.config.gatewayBase || '';
    },
    timeText(ms) {
      const n = Number(ms);
      if (!n) return '';
      const d = new Date(n);
      if (isNaN(d.getTime())) return '';
      return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
    },
    scoreText(score) {
      const n = Number(score);
      return Number.isFinite(n) ? n.toFixed(2) : '0.00';
    },
    resetForAnonymous() {
      this.notice = null;
      this.formOpen = false;
      this.form = emptyForm();
      this.formError = '';
      this.fileHint = '';
      this.confirmId = '';
      this.removingId = '';
      this.query = '';
      this.searchError = '';
      this.searchErrorLink = '';
    },
    pullState() {
      const s = kb.state;
      this.documents = (s.documents || []).map((d) => Object.assign({}, d));
      this.embed = !!s.embed;
      this.status = s.status;
      this.errorCode = s.errorCode || '';
      this.errorText = s.error || '';
      const search = s.search || { hits: [], mode: '', done: false };
      this.hits = (search.hits || []).map((h) => Object.assign({}, h));
      this.searchMode = search.mode || '';
      this.searchDone = !!search.done;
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
      const text = (r && r.error) || '读取失败，稍后再试';
      if (code === 'UNAUTHORIZED') {
        this.notice = { ok: false, text: '登录已过期，请重新登录', link: 'login' };
        return;
      }
      const cached = code === 'NETWORK' || code === 'TIMEOUT' || code === 'SERVER' || code === 'NO_GATEWAY';
      const link = code === 'NO_GATEWAY' ? 'settings' : 'retry';
      this.notice = {
        ok: false,
        text: (prefix || '') + text + (cached && this.status === 'offline' ? '，先显示上次读取的列表' : ''),
        link
      };
    },
    async refresh() {
      if (this.refreshing) return;
      if (!auth.state.token) {
        kb.bindOwner();
        this.pullState();
        return;
      }
      this.refreshing = true;
      if (!this.documents.length) this.status = 'loading';
      this.notice = null;
      let r;
      try {
        r = await kb.sync(this.gatewayBase());
      } catch (e) {
        r = { ok: false, errorCode: 'NETWORK', error: '读取失败，检查网络后再试' };
      }
      this.refreshing = false;
      this.pullState();
      if (r.ok) {
        this.notice = null;
        return;
      }
      if (r.state === 'anonymous') return;
      if (r.errorCode === 'UNAUTHORIZED') {
        this.resetForAnonymous();
        this.pullState();
      }
      this.syncFailure(r);
    },
    openUpload() {
      this.formOpen = true;
      this.form = emptyForm();
      this.formError = '';
      this.fileHint = '';
      this.confirmId = '';
      this.notice = null;
    },
    closeForm() {
      if (this.saving) return;
      this.formOpen = false;
      this.form = emptyForm();
      this.formError = '';
      this.fileHint = '';
    },
    pickFile() {
      if (this.saving) return;
      this.formError = '';
      this.fileHint = '';
      if (typeof document === 'undefined') return;
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = '.txt,.md,.markdown,text/plain,text/markdown';
      input.style.display = 'none';
      input.onchange = () => {
        const file = input.files && input.files[0];
        if (input.parentNode) input.parentNode.removeChild(input);
        if (file) this.readPickedFile(file);
      };
      document.body.appendChild(input);
      input.click();
    },
    async readPickedFile(file) {
      const name = String((file && file.name) || '');
      const fmt = kbApi.validateFileFormat(name);
      if (!fmt.ok) {
        this.formError = fmt.message;
        this.fileHint = '';
        return;
      }
      if (Number(file.size) > kbApi.MAX_FILE_BYTES) {
        this.formError = kbApi.errorText('KB_TOO_LARGE');
        this.fileHint = '';
        return;
      }
      let content;
      try {
        content = await file.text();
      } catch (e) {
        this.formError = '读取文件失败，可以打开文件把文字粘贴到正文框';
        return;
      }
      const title = String(this.form.title || '').trim() || kbApi.titleFromFileName(name);
      const checked = kbApi.validateUpload({ title, text: content });
      if (!checked.ok) {
        this.formError = checked.message;
        this.fileHint = '';
        return;
      }
      this.form.title = String(this.form.title || '').trim() ? this.form.title : kbApi.titleFromFileName(name);
      this.form.text = content;
      this.formError = '';
      this.fileHint = '已读取 ' + name + '（' + kbApi.charLen(content) + ' 字），确认后点「上传」';
    },
    async submitUpload() {
      if (this.saving) return;
      this.formError = '';
      this.notice = null;
      const checked = kbApi.validateUpload({ title: this.form.title, text: this.form.text });
      if (!checked.ok) {
        this.formError = checked.message;
        return;
      }
      this.saving = true;
      this.confirmId = '';
      let r;
      try {
        r = await kb.upload(this.gatewayBase(), { title: this.form.title, text: this.form.text });
      } catch (e) {
        r = { ok: false, errorCode: 'NETWORK', error: '上传失败，检查网络后再试' };
      }
      this.saving = false;
      this.pullState();
      if (r.ok) {
        const chunks = r.doc && r.doc.chunks ? r.doc.chunks : 0;
        this.formOpen = false;
        this.form = emptyForm();
        this.fileHint = '';
        if (r.refreshed) {
          this.notice = { ok: true, text: '已上传，共 ' + chunks + ' 段', link: '' };
          toast('已上传');
        } else {
          this.notice = { ok: false, text: '文档已上传，但列表还没刷新出来，点「刷新」更新', link: 'retry' };
        }
        return;
      }
      if (r.errorCode === 'UNAUTHORIZED') {
        this.formOpen = false;
        this.form = emptyForm();
        this.fileHint = '';
        this.notice = { ok: false, text: '登录已过期，请重新登录', link: 'login' };
        return;
      }
      if (['KB_EMPTY', 'KB_TITLE_TOO_LONG', 'KB_TOO_LARGE', 'BAD_DOC'].indexOf(r.errorCode) >= 0) {
        this.formError = r.error || r.serverMessage || '文档内容不合规，改一下再上传';
        return;
      }
      this.notice = {
        ok: false,
        text: (r.error || '上传失败') + '，填的内容还在，可以稍后再点上传',
        link: r.errorCode === 'NO_GATEWAY' ? 'settings' : ''
      };
    },
    async doSearch() {
      if (this.searching) return;
      this.searchError = '';
      this.searchErrorLink = '';
      const checked = kbApi.validateQuery(this.query);
      if (!checked.ok) {
        this.searchError = checked.message;
        return;
      }
      this.searching = true;
      let r;
      try {
        r = await kb.search(this.gatewayBase(), this.query);
      } catch (e) {
        r = { ok: false, errorCode: 'NETWORK', error: '检索失败，检查网络后再试' };
      }
      this.searching = false;
      this.pullState();
      if (r.ok) return;
      kb.clearSearch();
      this.hits = [];
      this.searchDone = false;
      if (r.errorCode === 'UNAUTHORIZED') {
        this.resetForAnonymous();
        this.pullState();
        this.notice = { ok: false, text: '登录已过期，请重新登录', link: 'login' };
        return;
      }
      this.searchError = r.error || '检索失败，稍后再试';
      this.searchErrorLink = r.errorCode === 'NO_GATEWAY' ? 'settings' : '';
    },
    askDelete(d) {
      if (this.saving) return;
      this.confirmId = d.id;
      this.notice = null;
    },
    async doDelete(d) {
      if (this.saving) return;
      this.saving = true;
      this.removingId = d.id;
      this.notice = null;
      let r;
      try {
        r = await kb.removeDocument(this.gatewayBase(), d.id);
      } catch (e) {
        r = { ok: false, errorCode: 'NETWORK', error: '删除失败，检查网络后再试' };
      }
      this.saving = false;
      this.removingId = '';
      this.confirmId = '';
      this.pullState();
      if (r.ok) {
        toast('已删除');
        if (!r.refreshed) this.notice = { ok: false, text: '文档已删除，但列表还没刷新出来，点「刷新」更新', link: 'retry' };
        return;
      }
      if (r.errorCode === 'UNAUTHORIZED') {
        this.notice = { ok: false, text: '登录已过期，请重新登录', link: 'login' };
        return;
      }
      if (r.errorCode === 'NOT_FOUND') {
        this.notice = { ok: false, text: r.error || '没有这份文档，可能已被删除，列表已刷新' };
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
.kb {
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

.summary-count {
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

.notice:not(.bad) .notice-text {
  color: #157a52;
}

.notice-link {
  margin-left: 10rpx;
  font-size: 21rpx;
  color: #d8481f;
  text-decoration: underline;
}

.card-title {
  display: block;
  font-size: 28rpx;
  font-weight: 600;
  color: #16181a;
}

.search-card {
  padding: 24rpx 24rpx 22rpx;
}

.search-row {
  display: flex;
  align-items: center;
  margin-top: 16rpx;
}

.search-input {
  flex: 1;
  margin-top: 0;
}

.search-btn {
  margin-left: 14rpx;
  padding: 0 26rpx;
  height: 64rpx;
  border-radius: 16rpx;
  background: #16181a;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.search-btn text {
  font-size: 24rpx;
  color: #ffffff;
}

.search-btn.busy {
  opacity: 0.6;
}

.search-error {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
}

.inline-link {
  margin-left: 12rpx;
  font-size: 21rpx;
  color: #d8481f;
  text-decoration: underline;
}

.search-none {
  margin-top: 18rpx;
  padding: 18rpx 18rpx 12rpx;
  border-radius: 16rpx;
  background: #f7f5f1;
}

.search-none-title {
  display: block;
  font-size: 24rpx;
  color: #16181a;
  font-weight: 500;
}

.hits {
  margin-top: 18rpx;
}

.hits-title {
  display: block;
  font-size: 21rpx;
  color: #157a52;
}

.hit {
  margin-top: 14rpx;
  padding: 18rpx 18rpx 16rpx;
  border-radius: 18rpx;
  background: #f7f5f1;
  border: 1rpx solid #efebe4;
}

.hit-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.hit-title {
  font-size: 24rpx;
  font-weight: 600;
  color: #16181a;
  flex: 1;
}

.hit-badge {
  margin-left: 12rpx;
  padding: 4rpx 12rpx;
  border-radius: 18rpx;
  background: #eef7f1;
  font-size: 18rpx;
  color: #157a52;
  flex-shrink: 0;
}

.hit-text {
  display: block;
  margin-top: 10rpx;
  font-size: 23rpx;
  color: #3d4247;
  line-height: 1.7;
  word-break: break-all;
}

.hit-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-top: 12rpx;
}

.hit-from {
  font-size: 18rpx;
  color: #8a8e92;
  flex: 1;
}

.hit-score {
  margin-left: 12rpx;
  font-size: 18rpx;
  color: #a8abae;
  flex-shrink: 0;
}

.editor {
  padding: 26rpx 24rpx 24rpx;
}

.field {
  padding: 22rpx 0 18rpx;
  border-bottom: 1rpx solid #f2efe9;
}

.field.last {
  border-bottom: none;
}

.label-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.label {
  font-size: 23rpx;
  color: #16181a;
  font-weight: 500;
}

.file-btn {
  font-size: 21rpx;
  color: #157a52;
  text-decoration: underline;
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

.textarea {
  margin-top: 12rpx;
  width: 100%;
  min-height: 220rpx;
  padding: 16rpx 18rpx;
  background: #f7f5f1;
  border-radius: 14rpx;
  font-size: 24rpx;
  color: #16181a;
  line-height: 1.6;
  box-sizing: border-box;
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

.file-hint {
  display: block;
  margin-top: 8rpx;
  font-size: 20rpx;
  color: #157a52;
  line-height: 1.6;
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

.doc {
  padding: 22rpx 24rpx 20rpx;
}

.doc-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.doc-title {
  font-size: 27rpx;
  font-weight: 600;
  color: #16181a;
  flex: 1;
  word-break: break-all;
}

.doc-chunks {
  margin-left: 14rpx;
  font-size: 19rpx;
  color: #157a52;
  background: #eef7f1;
  border-radius: 20rpx;
  padding: 4rpx 14rpx;
  flex-shrink: 0;
}

.doc-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-top: 14rpx;
}

.doc-time {
  font-size: 19rpx;
  color: #a8abae;
  flex: 1;
}

.doc-actions {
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

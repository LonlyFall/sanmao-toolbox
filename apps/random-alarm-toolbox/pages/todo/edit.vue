<template>
  <view class="page">
    <view :style="{ height: statusBar + 'px' }"></view>

    <view class="top">
      <view class="top-side" @click="back"><text class="back">‹</text></view>
      <text class="top-title">{{ editId ? '编辑待办' : '新建待办' }}</text>
      <view class="top-side right" @click="save">
        <text v-if="editId || entryMode === 'form'" class="save" :class="{ 'save-on': canSave }">保存</text>
      </view>
    </view>

    <scroll-view scroll-y class="body">
      <view v-if="!editId" class="entry-tabs">
        <view class="entry-tab" :class="{ 'entry-tab-on': entryMode === 'quick' }" @click="setEntryMode('quick')">
          <text>一句话</text>
        </view>
        <view class="entry-tab" :class="{ 'entry-tab-on': entryMode === 'form' }" @click="setEntryMode('form')">
          <text>表单</text>
        </view>
      </view>

      <view v-if="!editId && entryMode === 'quick'" class="quick-card">
        <textarea
          class="quick-input"
          v-model="rawText"
          placeholder="一句话写下要做的事，比如：明天上午9点去图书馆还书"
          placeholder-class="ph"
          maxlength="500"
          auto-height
          :disabled="parsing"
        />
        <text class="hint quick-hint">只识别事项、时间和地点；识别后直接建待办并自动生成建议，提醒方式沿用表单里的设置。</text>

        <view class="quick-bar">
          <view class="mode-line" @click="mode = mode === 'daily' ? 'compact' : 'daily'">
            <view class="mode-dot" :class="{ 'mode-dot-compact': mode === 'compact' }"></view>
            <text class="mode-name">{{ mode === 'compact' ? '简洁格式' : '日常格式' }}</text>
            <text class="mode-tap">点此切换</text>
          </view>
          <text class="quick-count">{{ rawLen }}/500</text>
        </view>

        <view class="quick-actions">
          <view class="parse-btn" :class="{ 'parse-btn-off': parsing || !rawText.trim() }" @click="runParse">
            <text>{{ parsing ? '识别中…' : '识别并创建' }}</text>
          </view>
        </view>
        <view v-if="quickNotice" class="quick-notice" :class="{ bad: quickNoticeBad }">
          <text>{{ quickNotice }}</text>
        </view>
        <view v-if="clarifyQuestion" class="clarify-card">
          <text class="clarify-label">需要你补一句</text>
          <text class="clarify-q">{{ clarifyQuestion }}</text>
          <text class="hint">改一下上面这句话，再点一次「识别并创建」；也可以切到表单手动补。</text>
          <view v-if="draftPreview" class="draft-preview">
            <text>{{ draftPreview }}</text>
          </view>
        </view>
      </view>

      <view v-if="(editId || entryMode === 'form') && fallbackNotice" class="fallback-banner">
        <text class="fallback-text">{{ fallbackNotice }}</text>
        <text v-if="fallbackRaw" class="fallback-raw">原话：{{ fallbackRaw }}</text>
      </view>
      <view v-else-if="(editId || entryMode === 'form') && prefillNotice" class="prefill-banner">
        <text>{{ prefillNotice }}</text>
      </view>

      <template v-if="editId || entryMode === 'form'">
      <view class="field">
        <text class="label">要做什么</text>
        <input
          class="input"
          v-model="title"
          placeholder="例如：明天去跑步"
          placeholder-class="ph"
          :focus="!editId && entryMode === 'form'"
          confirm-type="done"
        />
      </view>

      <view class="field">
        <text class="label">分类</text>
        <view class="chips">
          <view
            v-for="c in categoryList"
            :key="c.id"
            class="chip"
            :class="{ 'chip-on': category === c.id }"
            @click="category = c.id"
          >
            <text>{{ c.name }}</text>
          </view>
        </view>
        <text class="hint">手动选择，用于待办统计；不选则归为“其他”</text>
      </view>

      <view class="field">
        <text class="label">补充说明（可空）</text>
        <textarea
          class="area"
          v-model="note"
          placeholder="比如：想跑 5 公里，膝盖有点不舒服"
          placeholder-class="ph"
          auto-height
          maxlength="200"
        />
      </view>

      <view class="field">
        <text class="label">什么时候</text>
        <view class="row-2">
          <picker mode="date" :value="dueDate" :start="today" @change="onDate">
            <view class="pick" :class="{ 'pick-on': !!dueDate }">
              <text>{{ dueDate || '选日期' }}</text>
            </view>
          </picker>
          <picker mode="time" :value="dueTime" @change="onTime">
            <view class="pick" :class="{ 'pick-on': !!dueTime }">
              <text>{{ dueTime || '选时间' }}</text>
            </view>
          </picker>
          <view v-if="dueDate || dueTime" class="clear" @click="clearDue">
            <text>清除</text>
          </view>
        </view>
        <text class="hint">设置后会按所选时间提醒；不设则不提醒</text>
      </view>

      <view class="field">
        <text class="label">在哪里（可空）</text>
        <input
          class="input"
          v-model="place"
          placeholder="例如：学校操场"
          placeholder-class="ph"
          @input="onPlaceInput"
        />
        <view class="loc-actions">
          <text v-if="placeSource === 'gps' && place" class="loc-tag">来自当前位置</text>
          <view class="loc-btn" :class="{ 'loc-btn-busy': locating }" @click="useCurrentLocation">
            <text>{{ locating ? '定位中…' : '使用当前位置' }}</text>
          </view>
        </view>
        <text class="privacy-note">{{ privacyText }}</text>
        <view v-if="gpsCandidate" class="gps-card">
          <text class="gps-title">当前位置候选（{{ gpsCandidate.precisionText }}）</text>
          <text class="gps-label">{{ gpsCandidate.label }}</text>
          <text class="gps-sub">{{ gpsCandidate.poiNotice }}</text>
          <view class="loc-actions">
            <view v-for="p in gpsCandidate.candidates" :key="p.label" class="loc-btn" @click="pickCommonPlace(p.label)">{{ shortPlace(p.label) }} · {{ Math.round(p.distance) }}米</view>
          </view>
          <text class="gps-sub">精度约 {{ gpsCandidate.accuracyText }}；只作候选，不覆盖你手填或选中的地点，也不保存轨迹。</text>
          <view class="gps-actions">
            <view class="gps-ignore" @click="clearGpsCandidate"><text>忽略</text></view>
            <view class="gps-use" @click="applyGpsCandidate"><text>填入地点</text></view>
          </view>
        </view>
        <view v-if="locNotice" class="loc-notice" :class="{ bad: locNoticeBad }">
          <text>{{ locNotice }}</text>
        </view>
        <view v-if="commonPlaces.length" class="common-wrap">
          <text class="common-label">常用地点</text>
          <view class="chips">
            <view
              v-for="p in commonPlaces"
              :key="p"
              class="chip loc-chip"
              :class="{ 'chip-on': place === p }"
              @click="pickCommonPlace(p)"
            >
              <text>{{ shortPlace(p) }}</text>
            </view>
          </view>
        </view>
      </view>

      <view class="field" v-if="dueDate && dueTime">
        <text class="label">提醒方式</text>
        <view class="chips">
          <view
            v-for="m in remindList"
            :key="m.id"
            class="chip"
            :class="{ 'chip-on': remind === m.id }"
            @click="remind = m.id"
          >
            <text>{{ m.name }}</text>
          </view>
        </view>
        <text class="hint">{{ remindHint }}</text>
      </view>

      <view class="field">
        <text class="label">建议怎么写</text>
        <view class="seg-wrap">
          <view class="seg" :class="{ 'seg-compact': mode === 'compact' }" @touchstart="segStart" @touchend="segEnd">
            <view class="seg-thumb"></view>
            <view class="seg-item" :class="{ 'seg-on': mode === 'daily' }" @click.stop="mode = 'daily'">
              <text>日常</text>
            </view>
            <view class="seg-item" :class="{ 'seg-on': mode === 'compact' }" @click.stop="mode = 'compact'">
              <text>简洁</text>
            </view>
          </view>
          <text class="hint">{{ mode === 'compact' ? '按条列出，每条不超过 30 字' : '成段叙述，关键词加粗' }}</text>
        </view>
      </view>
      </template>

      <view class="spacer"></view>
    </scroll-view>
  </view>
</template>

<script>
import * as store from '../../common/store/todo-store.js';
import * as lexiconStore from '../../common/store/lexicon-store.js';
import * as auth from '../../common/store/auth-store.js';
import * as parseApi from '../../common/agent/parse/todo-parse-api.js';
import * as geo from '../../common/location/current.js';
import { statusBarHeight, toast } from '../../common/ui.js';
import * as native from '../../common/native/android.js';
import { TODO_CATEGORIES, normalizeCategory } from '../../common/analytics/todo-stats.js';

const REMIND_LIST = [
  { id: 'notify', name: '通知' },
  { id: 'sound', name: '提示音' },
  { id: 'alarm', name: '闹钟' }
];

const REMIND_HINT = {
  notify: '系统通知弹一条，静音时只亮屏',
  sound: '来一条类似微信的提示音 + 通知',
  alarm: '按闹钟处理：全屏弹出、响铃，直到你处理'
};

function two(n) {
  return String(n).padStart(2, '0');
}

export default {
  data() {
    return {
      statusBar: statusBarHeight(),
      editId: '',
      title: '',
      note: '',
      dueDate: '',
      dueTime: '',
      place: '',
      placeSource: '',
      privacyText: geo.PRIVACY_TEXT,
      locating: false,
      locNotice: '',
      locNoticeBad: false,
      gpsCandidate: null,
      commonPlaces: [],
      remind: 'notify',
      mode: 'daily',
      category: 'other',
      categoryList: TODO_CATEGORIES,
      today: '',
      remindList: REMIND_LIST,
      segX: 0,
      entryMode: 'quick',
      rawText: '',
      parsing: false,
      quickNotice: '',
      quickNoticeBad: false,
      clarifyQuestion: '',
      draftPreview: '',
      prefillNotice: '',
      fallbackNotice: '',
      fallbackRaw: '',
      saving: false
    };
  },
  computed: {
    canSave() {
      return !!String(this.title || '').trim();
    },
    remindHint() {
      return REMIND_HINT[this.remind] || '';
    },
    rawLen() {
      return parseApi.charLen(this.rawText);
    }
  },
  onLoad(query) {
    store.init();
    try { lexiconStore.init(); } catch (e) {}
    this.commonPlaces = geo.collectCommonPlaces({
      lexiconEntries: lexiconStore.state.lexicon.entries,
      recentTodos: store.state.todos,
      defaults: geo.DEFAULT_COMMON_PLACES
    });
    const d = new Date();
    this.today = d.getFullYear() + '-' + two(d.getMonth() + 1) + '-' + two(d.getDate());

    const id = query && query.id;
    if (!id) return;

    this.entryMode = 'form';
    const t = store.find(id);
    if (!t) return;
    this.editId = t.id;
    this.title = t.title || '';
    this.note = t.note || '';
    this.place = t.place || '';
    this.placeSource = this.place ? 'saved' : '';
    this.remind = t.remind || 'notify';
    this.mode = t.mode === 'compact' ? 'compact' : 'daily';
    this.category = normalizeCategory(t.category);
    if (t.dueAt) {
      const dd = new Date(t.dueAt);
      this.dueDate = dd.getFullYear() + '-' + two(dd.getMonth() + 1) + '-' + two(dd.getDate());
      this.dueTime = two(dd.getHours()) + ':' + two(dd.getMinutes());
    }
  },
  methods: {
    back() {
      uni.navigateBack({ delta: 1 });
    },
    shortPlace(p) {
      return geo.shortPlaceName(p);
    },
    setEntryMode(mode) {
      if (mode === 'quick' && this.editId) return;
      this.entryMode = mode === 'form' ? 'form' : 'quick';
    },
    applyDraft(draft) {
      this.title = draft.title || '';
      this.dueDate = draft.dueDate || '';
      this.dueTime = draft.dueTime || '';
      this.place = draft.place || '';
      this.placeSource = this.place ? 'parsed' : '';
    },
    onPlaceInput(e) {
      const val = String((e && e.detail && e.detail.value !== undefined) ? e.detail.value : (this.place || ''));
      this.placeSource = val.trim() ? 'manual' : '';
      if (val.trim()) this.locNotice = '';
    },
    pickCommonPlace(p) {
      this.place = p;
      this.placeSource = 'common';
      this.locNotice = '已选择常用地点：' + p;
      this.locNoticeBad = false;
    },
    applyGpsCandidate() {
      if (!this.gpsCandidate) return;
      this.place = this.gpsCandidate.label;
      this.placeSource = 'gps';
      this.locNotice = '已填入当前位置候选，可继续修改或改选常用地点。';
      this.locNoticeBad = false;
    },
    clearGpsCandidate() {
      this._locReqId = (this._locReqId || 0) + 1;
      this.locating = false;
      if (this.placeSource === 'gps') {
        this.place = '';
        this.placeSource = '';
      }
      this.gpsCandidate = null;
      this.locNotice = '';
      this.locNoticeBad = false;
    },
    async useCurrentLocation() {
      if (this.locating) return;
      this.locating = true;
      this.locNotice = '';
      this.locNoticeBad = false;
      let res;
      try {
        res = await geo.requestCurrentLocation({ native, timeoutMs: 15000 });
      } catch (e) {
        res = geo.normalizeResult({ ok: false, error: 'LOCATION_UNAVAILABLE', message: String((e && e.message) || e) });
      }
      if (!res || !res.ok) {
        this.locating = false;
        this.locNotice = (res && res.errorText) || geo.errorText('LOCATION_UNAVAILABLE');
        this.locNoticeBad = true;
        return;
      }
      const reqId = (this._locReqId || 0) + 1;
      this._locReqId = reqId;
      this.gpsCandidate = {
        label: res.label,
        candidates: [],
        poiNotice: '正在查找附近场所…',
        lat: res.lat,
        lng: res.lng,
        accuracy: res.accuracy,
        precision: res.precision,
        precisionText: res.precision === 'coarse' ? '大致位置' : '较精确位置',
        accuracyText: res.accuracy ? Math.round(res.accuracy) + ' 米' : '精度未知',
        address: res.address || '',
        at: res.at
      };
      const merged = geo.applyGpsResult({ place: this.place, placeSource: this.placeSource, candidate: res });
      this.place = merged.place;
      this.placeSource = merged.placeSource;
      if (merged.notice === 'candidate-only') {
        this.locNotice = '已取到当前位置候选；你已填写或选择的地点保持不变，需要时可点候选里的「填入地点」。';
      } else if (merged.notice === 'filled-coarse') {
        this.locNotice = '已按大致位置填入地点候选，可继续修改或改选常用地点。';
      } else {
        this.locNotice = '已把当前位置作为地点候选填入，可继续修改或改选常用地点。';
      }
      this.locNoticeBad = false;
      let nearby = { pois: [], origin: null, available: false };
      try {
        nearby = await geo.fetchNearbyPlaces(store.config().gatewayBase, res, { token: auth.state.token });
      } catch (e) {
        nearby = { pois: [], origin: null, available: false };
      }
      if (reqId !== this._locReqId) return;
      if (this.gpsCandidate) {
        const candidates = geo.rankNearbyPlaces(nearby.origin, nearby.pois);
        this.gpsCandidate.candidates = candidates;
        this.gpsCandidate.poiNotice = !nearby.available
          ? '附近场所暂时不可用，可手填地点或选择常用地点。'
          : (candidates.length
            ? '附近场所按距离排列，仅供参考；可点选或手填地点，不保存轨迹。'
            : '附近未找到具体场所，可手填或选常用地点；地址不代表具体楼栋。');
      }
      this.locating = false;
    },
    onParseFailure(res) {
      const reason = res && res.error ? String(res.error) : parseApi.fallbackText();
      this.fallbackRaw = this.rawText;
      this.fallbackNotice = reason.indexOf('这次没解析出来') >= 0
        ? reason
        : reason + '。' + parseApi.fallbackText();
      this.prefillNotice = '';
      this.quickNotice = '';
      this.quickNoticeBad = false;
      this.clarifyQuestion = '';
      this.draftPreview = '';
      this.entryMode = 'form';
    },
    async runParse() {
      if (this.parsing) return;
      const check = parseApi.validateInput(this.rawText);
      if (!check.ok) {
        this.quickNotice = check.error;
        this.quickNoticeBad = true;
        return;
      }
      this.parsing = true;
      this.quickNotice = '';
      this.quickNoticeBad = false;
      this.clarifyQuestion = '';
      this.draftPreview = '';
      this.fallbackNotice = '';
      this.fallbackRaw = '';
      this.prefillNotice = '';

      let res;
      try {
        lexiconStore.bindOwner();
        const lexicon = lexiconStore.snapshotForParse();
        res = await parseApi.parseTodo(store.config().gatewayBase, {
          inputText: this.rawText,
          lexicon
        });
      } catch (e) {
        res = { ok: false, errorCode: 'INTERNAL', error: parseApi.errorText('INTERNAL') };
      }
      this.parsing = false;

      if (!res || !res.ok) {
        this.onParseFailure(res || {});
        return;
      }

      const action = res.data.parse.overall_action;
      const draft = parseApi.mapParseToDraft(res.data);
      if (action === 'create') {
        // 识别为 create 时直接建单、登记提醒并返回列表，由列表自动生成建议
        this.createFromDraft(draft);
      } else if (action === 'clarify') {
        this.applyDraft(draft);
        this.clarifyQuestion = res.data.parse.time.clarification_question || '能再具体说一点吗？';
        this.draftPreview = draft.recognized.length ? '已识别：' + draft.recognized.join('、') : '';
      } else {
        this.quickNotice = '没听清，换句话试试';
        this.quickNoticeBad = false;
        this.clarifyQuestion = '';
        this.draftPreview = '';
      }
    },
    draftDueAt(date, time) {
      if (!date || !time) return null;
      const parts = String(date).split('-').map(Number);
      const hm = String(time).split(':').map(Number);
      if (parts.length !== 3 || hm.length !== 2 || parts.some((n) => !Number.isFinite(n)) || hm.some((n) => !Number.isFinite(n))) {
        return null;
      }
      const d = new Date(parts[0], parts[1] - 1, parts[2], hm[0], hm[1], 0, 0);
      const ms = d.getTime();
      return ms > Date.now() ? ms : null;
    },
    createFromDraft(draft) {
      // 保留用户原话：模型会把「早上八点」从事项里摘掉，导致生成建议时看不到时段
      const raw = String(this.rawText || '').trim();
      const title = (raw && raw.length <= 60 ? raw : String((draft && draft.title) || '').trim());
      if (!title) {
        // 没识别出事项时退回表单，不建空待办
        this.applyDraft(draft || {});
        this.entryMode = 'form';
        this.fallbackRaw = this.rawText;
        this.fallbackNotice = '没听清要做什么，先手动填一下';
        return;
      }
      const dueAt = this.draftDueAt(draft.dueDate, draft.dueTime);
      const todo = store.add({
        title,
        note: '',
        dueAt,
        place: String(draft.place || '').trim(),
        remind: this.remind,
        mode: this.mode,
        category: this.category
      });
      this.syncReminder(todo);
      if (dueAt && native.requestNotificationPermission) {
        native.requestNotificationPermission().then((r) => {
          if (!r || !r.ok) toast('没给通知权限，到点可能不会响');
        });
      }
      if (todo) toast('已创建待办，正在生成建议');
      uni.navigateBack({ delta: 1 });
    },
    onDate(e) {
      this.dueDate = e.detail.value;
      if (!this.dueTime) this.dueTime = '09:00';
    },
    onTime(e) {
      this.dueTime = e.detail.value;
      if (!this.dueDate) this.dueDate = this.today;
    },
    clearDue() {
      this.dueDate = '';
      this.dueTime = '';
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
      if (Math.abs(dx) < 24) return;
      this.mode = dx > 0 ? 'compact' : 'daily';
    },
    dueAt() {
      if (!this.dueDate || !this.dueTime) return null;
      const parts = this.dueDate.split('-').map(Number);
      const hm = this.dueTime.split(':').map(Number);
      const d = new Date(parts[0], parts[1] - 1, parts[2], hm[0], hm[1], 0, 0);
      const ms = d.getTime();
      return ms > Date.now() ? ms : null;
    },
    save() {
      if (this.saving) return;
      if (!this.editId && this.entryMode === 'quick') {
        toast('先识别一句话，或切到表单填写');
        return;
      }
      if (!this.canSave) {
        toast('先写一句要做什么');
        return;
      }
      if (this.dueDate && !this.dueTime) {
        toast('选了日期还要选时间；不想提醒就点「清除」');
        return;
      }
      const dueAt = this.dueAt();
      if ((this.dueDate || this.dueTime) && !dueAt) {
        toast('提醒时间要晚于现在');
        return;
      }

      this.saving = true;
      const payload = {
        title: String(this.title).trim(),
        note: String(this.note || '').trim(),
        dueAt,
        place: String(this.place || '').trim(),
        remind: this.remind,
        mode: this.mode,
        category: this.category
      };

      let todo;
      if (this.editId) {
        todo = store.update(this.editId, payload);
        store.markStale(this.editId);
      } else {
        todo = store.add(payload);
      }

      this.syncReminder(todo);

      // 设了提醒就顺带要一次通知权限，否则系统会把提醒静默丢掉
      if (dueAt && native.requestNotificationPermission) {
        native.requestNotificationPermission().then((r) => {
          if (!r || !r.ok) toast('没给通知权限，到点可能不会响');
        });
      }

      uni.navigateBack({ delta: 1 });
    },
    syncReminder(todo) {
      if (!todo) return;
      if (todo.dueAt && todo.status === 'open') {
        if (native.remind) {
          native.remind({ id: todo.id, at: todo.dueAt, title: todo.title, mode: todo.remind || 'notify' });
        }
      } else if (native.unremind) {
        native.unremind({ id: todo.id });
      }
    }
  }
};
</script>

<style>
.page {
  height: 100vh;
  display: flex;
  flex-direction: column;
  background: #f5f4f1;
}

.top {
  height: 92rpx;
  flex-shrink: 0;
  display: flex;
  align-items: center;
  padding: 0 24rpx;
}

.top-side {
  width: 120rpx;
  display: flex;
  align-items: center;
}

.top-side.right {
  justify-content: flex-end;
}

.back {
  font-size: 52rpx;
  color: #16181a;
  line-height: 1;
}

.top-title {
  flex: 1;
  text-align: center;
  font-size: 32rpx;
  font-weight: 600;
  color: #16181a;
}

.save {
  font-size: 28rpx;
  color: #b0b2b4;
}

.save-on {
  color: #157a52;
  font-weight: 600;
}

.body {
  flex: 1;
  padding: 0 32rpx;
  box-sizing: border-box;
}

.field {
  margin-top: 28rpx;
}

.label {
  font-size: 24rpx;
  color: #8a8e92;
  margin-bottom: 12rpx;
  display: block;
}

.input {
  width: 100%;
  height: 96rpx;
  background: #ffffff;
  border-radius: 18rpx;
  padding: 0 24rpx;
  font-size: 30rpx;
  color: #16181a;
  box-sizing: border-box;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.area {
  width: 100%;
  min-height: 120rpx;
  background: #ffffff;
  border-radius: 18rpx;
  padding: 20rpx 24rpx;
  font-size: 28rpx;
  color: #16181a;
  box-sizing: border-box;
  line-height: 1.6;
}

.ph {
  color: #b0b2b4;
}

.row-2 {
  display: flex;
  align-items: center;
}

.pick {
  height: 76rpx;
  padding: 0 24rpx;
  border-radius: 16rpx;
  background: #ffffff;
  display: flex;
  align-items: center;
  margin-right: 16rpx;
  font-size: 26rpx;
  color: #8a8e92;
}

.pick-on {
  color: #16181a;
}

.clear {
  margin-left: auto;
  font-size: 24rpx;
  color: #b0b2b4;
}

.hint {
  font-size: 22rpx;
  color: #b0b2b4;
  margin-top: 12rpx;
  display: block;
  line-height: 1.5;
}

.quick-hint {
  display: block;
  margin-top: 10rpx;
}

.quick-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-top: 18rpx;
}

.mode-line {
  display: flex;
  align-items: center;
  padding: 6rpx 0;
}

.mode-dot {
  width: 14rpx;
  height: 14rpx;
  border-radius: 50%;
  background: #157a52;
  margin-right: 10rpx;
}

.mode-dot-compact {
  background: #c58a2e;
}

.mode-name {
  font-size: 23rpx;
  color: #16181a;
}

.mode-tap {
  font-size: 21rpx;
  color: #b0b2b4;
  margin-left: 10rpx;
}

.chips {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  row-gap: 12rpx;
}

.chip {
  height: 64rpx;
  max-width: 100%;
  box-sizing: border-box;
  padding: 0 28rpx;
  border-radius: 32rpx;
  background: #ffffff;
  display: flex;
  align-items: center;
  flex-shrink: 0;
  margin-right: 16rpx;
  margin-bottom: 12rpx;
  font-size: 26rpx;
  color: #8a8e92;
}

.chip-on {
  background: #e8f6ef;
  color: #157a52;
  font-weight: 600;
}

.seg-wrap {
  display: flex;
  align-items: center;
}

.seg {
  position: relative;
  display: flex;
  width: 236rpx;
  height: 56rpx;
  padding: 4rpx;
  border-radius: 28rpx;
  background: #eceae5;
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

.spacer {
  height: 80rpx;
}

.entry-tabs {
  margin-top: 28rpx;
  display: flex;
  padding: 6rpx;
  border-radius: 20rpx;
  background: #eceae5;
}

.entry-tab {
  flex: 1;
  height: 64rpx;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 16rpx;
  font-size: 26rpx;
  color: #8a8e92;
}

.entry-tab-on {
  background: #ffffff;
  color: #157a52;
  font-weight: 600;
  box-shadow: 0 2rpx 8rpx rgba(22, 24, 26, 0.06);
}

.quick-card {
  margin-top: 24rpx;
  background: #ffffff;
  border-radius: 20rpx;
  padding: 24rpx;
}

.quick-input {
  width: 100%;
  min-height: 160rpx;
  font-size: 30rpx;
  color: #16181a;
  line-height: 1.6;
  box-sizing: border-box;
}

.quick-meta {
  display: flex;
  align-items: flex-start;
  margin-top: 8rpx;
}

.quick-meta .hint {
  flex: 1;
  margin-top: 0;
}

.quick-count {
  flex-shrink: 0;
  margin-left: 16rpx;
  font-size: 22rpx;
  color: #b0b2b4;
}

.quick-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  margin-top: 20rpx;
}

.parse-btn {
  flex: 1;
  height: 84rpx;
  padding: 0 40rpx;
  border-radius: 40rpx;
  background: #157a52;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 28rpx;
  color: #ffffff;
  font-weight: 600;
}

.parse-btn-off {
  background: #b9d8ca;
}

.form-link {
  margin-right: 24rpx;
  font-size: 24rpx;
  color: #8a8e92;
}

.quick-notice {
  margin-top: 20rpx;
  padding: 18rpx 20rpx;
  border-radius: 14rpx;
  background: #f3f1ec;
  font-size: 24rpx;
  color: #5b5f63;
  line-height: 1.5;
}

.quick-notice.bad {
  background: #fbeeea;
  color: #a34b33;
}

.clarify-card {
  margin-top: 20rpx;
  padding: 20rpx;
  border-radius: 16rpx;
  background: #e8f6ef;
}

.clarify-label {
  display: block;
  font-size: 22rpx;
  color: #157a52;
  font-weight: 600;
}

.clarify-q {
  display: block;
  margin-top: 8rpx;
  font-size: 30rpx;
  color: #16181a;
  line-height: 1.5;
}

.draft-preview {
  margin-top: 12rpx;
  font-size: 24rpx;
  color: #3e6b57;
}

.fallback-banner {
  margin-top: 24rpx;
  padding: 20rpx;
  border-radius: 16rpx;
  background: #fbeeea;
}

.fallback-text {
  display: block;
  font-size: 26rpx;
  color: #a34b33;
  line-height: 1.5;
}

.fallback-raw {
  display: block;
  margin-top: 10rpx;
  font-size: 24rpx;
  color: #7a5a50;
  line-height: 1.5;
}

.prefill-banner {
  margin-top: 24rpx;
  padding: 18rpx 20rpx;
  border-radius: 14rpx;
  background: #e8f6ef;
  font-size: 24rpx;
  color: #157a52;
  line-height: 1.5;
}

.loc-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  margin-top: 16rpx;
}
.loc-btn {
  padding: 12rpx 22rpx;
  border-radius: 999rpx;
  background: #e8f6ef;
  color: #157a52;
  font-size: 24rpx;
}
.loc-btn-busy {
  opacity: 0.65;
}
.loc-tag {
  margin-right: 16rpx;
  font-size: 22rpx;
  color: #157a52;
}
.privacy-note {
  display: block;
  margin-top: 14rpx;
  font-size: 22rpx;
  color: #8a8e92;
  line-height: 1.5;
}
.gps-card {
  margin-top: 16rpx;
  padding: 18rpx 20rpx;
  border-radius: 16rpx;
  background: #f2f6f3;
}
.gps-title {
  display: block;
  font-size: 22rpx;
  color: #157a52;
}
.gps-label {
  display: block;
  margin-top: 8rpx;
  font-size: 28rpx;
  color: #16181a;
  font-weight: 600;
}
.gps-sub {
  display: block;
  margin-top: 8rpx;
  font-size: 22rpx;
  color: #6f7478;
  line-height: 1.5;
}
.gps-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  margin-top: 14rpx;
}
.gps-use {
  padding: 10rpx 22rpx;
  border-radius: 999rpx;
  background: #157a52;
  color: #ffffff;
  font-size: 23rpx;
}
.gps-ignore {
  margin-right: 20rpx;
  padding: 10rpx 12rpx;
  font-size: 23rpx;
  color: #8a8e92;
}
.loc-notice {
  margin-top: 14rpx;
  font-size: 23rpx;
  color: #157a52;
  line-height: 1.5;
}
.loc-notice.bad {
  color: #a34b33;
}
.common-wrap {
  margin-top: 18rpx;
}
.common-label {
  display: block;
  margin-bottom: 10rpx;
  font-size: 22rpx;
  color: #8a8e92;
}
.loc-chip {
  max-width: 100%;
  flex-shrink: 0;
  margin-right: 12rpx;
  margin-bottom: 12rpx;
}
.loc-chip text {
  display: block;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>

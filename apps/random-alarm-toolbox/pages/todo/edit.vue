<template>
  <view class="page">
    <view :style="{ height: statusBar + 'px' }"></view>

    <view class="top">
      <view class="top-side" @click="back"><text class="back">‹</text></view>
      <text class="top-title">{{ editId ? '编辑待办' : '新建待办' }}</text>
      <view class="top-side right" @click="save">
        <text class="save" :class="{ 'save-on': canSave }">保存</text>
      </view>
    </view>

    <scroll-view scroll-y class="body">
      <view class="field">
        <text class="label">要做什么</text>
        <input
          class="input"
          v-model="title"
          placeholder="例如：明天去跑步"
          placeholder-class="ph"
          :focus="!editId"
          confirm-type="done"
        />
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
        />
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

      <view class="spacer"></view>
    </scroll-view>
  </view>
</template>

<script>
import * as store from '../../common/store/todo-store.js';
import { statusBarHeight, toast } from '../../common/ui.js';
import * as native from '../../common/native/android.js';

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
      remind: 'notify',
      mode: 'daily',
      today: '',
      remindList: REMIND_LIST,
      segX: 0
    };
  },
  computed: {
    canSave() {
      return !!String(this.title || '').trim();
    },
    remindHint() {
      return REMIND_HINT[this.remind] || '';
    }
  },
  onLoad(query) {
    const d = new Date();
    this.today = d.getFullYear() + '-' + two(d.getMonth() + 1) + '-' + two(d.getDate());

    const id = query && query.id;
    if (!id) return;

    const t = store.find(id);
    if (!t) return;
    this.editId = t.id;
    this.title = t.title || '';
    this.note = t.note || '';
    this.place = t.place || '';
    this.remind = t.remind || 'notify';
    this.mode = t.mode === 'compact' ? 'compact' : 'daily';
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
      if (!this.canSave) {
        toast('先写一句要做什么');
        return;
      }
      const dueAt = this.dueAt();
      if ((this.dueDate || this.dueTime) && !dueAt) {
        toast('提醒时间要晚于现在');
        return;
      }

      const payload = {
        title: String(this.title).trim(),
        note: String(this.note || '').trim(),
        dueAt,
        place: String(this.place || '').trim(),
        remind: this.remind,
        mode: this.mode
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
  height: 96rpx;
  background: #ffffff;
  border-radius: 18rpx;
  padding: 0 24rpx;
  font-size: 30rpx;
  color: #16181a;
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

.chips {
  display: flex;
}

.chip {
  height: 64rpx;
  padding: 0 28rpx;
  border-radius: 32rpx;
  background: #ffffff;
  display: flex;
  align-items: center;
  margin-right: 16rpx;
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
</style>

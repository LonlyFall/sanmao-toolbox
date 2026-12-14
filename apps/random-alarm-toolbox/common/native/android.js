/**
 * 原生能力分发层
 * ------------------------------------------------------------------
 * 同一套 API，两种后端：
 *   1) android-plus.js  —— uni-app App 运行时，走 plus.android 反射
 *   2) android-shell.js —— H5 套 WebView 壳时，走 window.MMBoxNative 桥
 *
 * 页面和 store 只 import 这个文件，不关心自己跑在哪种容器里。
 */
import * as plusImpl from './android-plus.js';
import * as shellImpl from './android-shell.js';

const useShell = typeof window !== 'undefined' && !!window.MMBoxNative;
const impl = useShell ? shellImpl : plusImpl;

export const isAndroid = (...a) => impl.isAndroid(...a);
export const sdkInt = (...a) => impl.sdkInt(...a);
export const deviceInfo = (...a) => impl.deviceInfo(...a);
export const netInfo = (...a) => impl.netInfo(...a);

export const hasNotificationPermission = (...a) => impl.hasNotificationPermission(...a);
export const canScheduleExact = (...a) => impl.canScheduleExact(...a);
export const isIgnoringBattery = (...a) => impl.isIgnoringBattery(...a);
export const canUseFullScreenIntent = (...a) => impl.canUseFullScreenIntent(...a);

export const openNotificationSettings = (...a) => impl.openNotificationSettings(...a);
export const openExactAlarmSettings = (...a) => impl.openExactAlarmSettings(...a);
export const openBatterySettings = (...a) => impl.openBatterySettings(...a);
export const openFullScreenIntentSettings = (...a) => impl.openFullScreenIntentSettings(...a);
export const openAppSettings = (...a) => impl.openAppSettings(...a);
export const openAutoStartSettings = (...a) => impl.openAutoStartSettings(...a);
export const openBackgroundSettings = (...a) => impl.openBackgroundSettings(...a);

export const requestNotificationPermission = (...a) => impl.requestNotificationPermission(...a);

export const locationPermission = (...a) => impl.locationPermission(...a);
export const requestCurrentLocation = (...a) => impl.requestCurrentLocation(...a);

export const scheduleAlarm = (...a) => impl.scheduleAlarm(...a);
export const cancelAlarm = (...a) => impl.cancelAlarm(...a);
export const nextSystemAlarmIn = (...a) => impl.nextSystemAlarmIn(...a);

export const postAlarmNotification = (...a) => impl.postAlarmNotification(...a);
export const cancelAlarmNotification = (...a) => impl.cancelAlarmNotification(...a);
export const startAlarmSound = (...a) => impl.startAlarmSound(...a);
export const stopAlarmSound = (...a) => impl.stopAlarmSound(...a);
export const startVibrate = (...a) => impl.startVibrate(...a);
export const stopVibrate = (...a) => impl.stopVibrate(...a);
export const wakeScreen = (...a) => impl.wakeScreen(...a);
export const releaseScreenFlags = (...a) => impl.releaseScreenFlags(...a);
export const startRinging = (...a) => impl.startRinging(...a);
export const ringtoneTitle = (...a) => impl.ringtoneTitle(...a);
export const ringtoneInfo = (...a) => impl.ringtoneInfo(...a);
export const pickRingtone = (...a) => impl.pickRingtone(...a);
export const resetRingtone = (...a) => impl.resetRingtone(...a);
export const setToneHandler = (...a) => impl.setToneHandler(...a);

export const syncWidget = (...a) => impl.syncWidget(...a);

export const remind = (...a) => impl.remind(...a);

export const unremind = (...a) => impl.unremind(...a);

export const rescheduleReminders = (...a) => impl.rescheduleReminders(...a);

export const consumeRoute = (...a) => impl.consumeRoute(...a);

export const httpAvailable = (...a) => impl.httpAvailable(...a);
export const httpRequest = (...a) => impl.httpRequest(...a);
export const stopRinging = (...a) => impl.stopRinging(...a);

export const diagnostics = (...a) => impl.diagnostics(...a);

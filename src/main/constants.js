'use strict';

const NOTE_COLORS = {
  butter: { label: '奶油黄', main: '#FFF2C6', deep: '#BE8A1C' },
  cream: { label: '乳白', main: '#FCF7EC', deep: '#A88B52' },
  sand: { label: '燕麦色', main: '#F4EAD7', deep: '#9E763C' },
  apricot: { label: '蜜橘', main: '#FFE6CA', deep: '#CF6E26' },
  coral: { label: '珊瑚', main: '#FFE2D5', deep: '#D35B41' },
  rose: { label: '玫瑰粉', main: '#FFE0E6', deep: '#C24863' },
  blush: { label: '藕荷粉', main: '#FAE7E1', deep: '#B36856' },
  clay: { label: '陶土棕', main: '#F3DED0', deep: '#A25733' },
  mocha: { label: '摩卡', main: '#EFE0D0', deep: '#875533' },
  olive: { label: '橄榄绿', main: '#EBEECA', deep: '#778724' },
  matcha: { label: '抹茶', main: '#E3F0CE', deep: '#4B8837' },
  sage: { label: '鼠尾草', main: '#E6EED8', deep: '#58803F' },
  mint: { label: '薄荷绿', main: '#DAF3E2', deep: '#2A8C5E' },
  teal: { label: '雾青', main: '#D2EFEB', deep: '#1B8079' },
  sky: { label: '天空蓝', main: '#DBEDFB', deep: '#2B72B3' },
  indigo: { label: '靛青', main: '#DDE3F6', deep: '#465FA8' },
  slate: { label: '雾灰蓝', main: '#E2EAF1', deep: '#466886' },
  graphite: { label: '石墨灰', main: '#E6E8ED', deep: '#4C5766' },
  lilac: { label: '丁香紫', main: '#E9E0FB', deep: '#684CB1' },
  lavender: { label: '薰衣草', main: '#E7E2F8', deep: '#7063B7' },
};

const NOTE_COLOR_NAMES = Object.keys(NOTE_COLORS);

const DEFAULT_SETTINGS = {
  theme: 'system',
  accent: 'teal',
  fontScale: 1,
  noteFont: 'kai',
  noteStyle: 'journal',
  noteRadius: 14,
  noteShadow: 'soft',
  noteTexture: true,
  noteCompact: false,
  refreshSeconds: 30,
  closeToTray: true,
  defaultColor: 'butter',
  defaultOnTop: false,
  stickyOpacity: 1,
  stickyOnStart: false,
  todayPrefix: '日工作记录',
  weekPrefix: '周工作记录',
  notebookId: '',
  newNotePath: '/便签',
  offlineWrite: false,
  autoLaunchSiYuan: false,
  firstRunDone: false,
  mainBounds: null,
  mainOnTop: false,
  mainMaximized: false,
  lastNoteId: '',
  todayNoteId: '',
  workspace: '',
  baseUrl: '',
  tokenEnc: '',
  manualConnection: false,
  hotkeys: {
    newNote: 'CommandOrControl+Alt+N',
    toggleMain: 'CommandOrControl+Alt+Space',
    toggleStickies: 'CommandOrControl+Alt+S',
  },
  trayHintShown: false,
  updateCheck: true,
};

const IPC_EVENTS = {
  STATE: 'state:changed',
  NOTES: 'notes:changed',
  NOTE: 'note:changed',
  DOC: 'doc:changed',
  CONNECTION: 'connection:changed',
  SETTINGS: 'settings:changed',
  TOAST: 'app:toast',
  OPEN_DOC: 'app:open-doc',
};

const SIYUAN_LIMIT = 64;

module.exports = {
  NOTE_COLORS,
  NOTE_COLOR_NAMES,
  DEFAULT_SETTINGS,
  IPC_EVENTS,
  SIYUAN_LIMIT,
};

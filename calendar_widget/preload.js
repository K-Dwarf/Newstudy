'use strict';
const { contextBridge, ipcRenderer, webUtils, webFrame } = require('electron');

const call = (ch) => (...args) => ipcRenderer.invoke(ch, ...args);

contextBridge.exposeInMainWorld('cal', {
  status: call('cal:status'),
  importClient: call('cal:importClient'),
  clearClient: call('cal:clearClient'),
  login: call('cal:login'),
  logout: call('cal:logout'),
  list: call('cal:list'),
  search: call('cal:search'),
  calendars: call('cal:calendars'),
  setCalendars: call('app:setCalendars'),
  holidays: call('cal:holidays'),
  calendarColor: call('cal:calendarColor'),
  create: call('cal:create'),
  update: call('cal:update'),
  setCompleted: call('cal:setCompleted'),
  remove: call('cal:delete'),
  move: call('cal:move'),
  copy: call('cal:copy'),
  setZoom: (f) => webFrame.setZoomFactor(Math.min(2.5, Math.max(0.8, Number(f) || 1))),
  getZoom: () => webFrame.getZoomFactor(),
  prefs: call('app:prefs'),
  setAutostart: call('app:setAutostart'),
  setShowHolidays: call('app:setShowHolidays'),
  setSelFocus: call('app:setSelFocus'),
  setUiScale: call('app:setUiScale'),
  setAlwaysOnTop: call('win:alwaysOnTop'),
  setPinDesktop: call('win:pinDesktop'),
  setOpacity: call('win:opacity'),
  setBgOpacity: call('win:bgOpacity'),
  setReadable: call('app:setReadable'),
  resizeTo: call('win:resizeTo'),
  minimize: call('win:minimize'),
  close: call('win:close'),
  openLink: call('app:openLink'),
  decorGet: call('decor:get'),
  decorSave: call('decor:save'),
  decorPick: call('decor:pick'),
  decorImportPath: call('decor:importPath'),
  decorImportBytes: call('decor:importBytes'),
  // 끌어다 놓은 파일의 실제 경로 (붙여넣은 스크린샷처럼 경로가 없으면 빈 문자열)
  pathForFile: (file) => {
    try {
      return webUtils.getPathForFile(file) || '';
    } catch {
      return '';
    }
  },
  // 토리 (캘린더 안 도토리 요정)
  toriSetPref: call('tori:setPref'),
  toriInfo: call('tori:info'),
  toriUpdate: call('tori:update'),
  toriHistory: call('tori:history'),
  toriSend: call('tori:send'),
  toriReset: call('tori:reset'),
  toriLogin: call('tori:login'),
  onFocus: (fn) => ipcRenderer.on('win:focus', () => fn()),
  onPrefs: (fn) => ipcRenderer.on('prefs:changed', (_e, p) => fn(p)),
});

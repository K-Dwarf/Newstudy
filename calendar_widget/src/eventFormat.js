'use strict';
// 화면에서 쓰는 일정 모양 <-> 구글 캘린더 API 일정 모양 변환
//
// 화면용 일정(입력값):
//   { title, description, allDay, startDate:'YYYY-MM-DD', startTime:'HH:MM',
//     endDate:'YYYY-MM-DD', endTime:'HH:MM', reminder:'default'|'none'|분(숫자) }
//   종일 일정의 endDate 는 "마지막 날(포함)" 입니다. 구글은 다음 날(미포함)로 저장하므로 여기서 바꿉니다.

const pad = (n) => String(n).padStart(2, '0');

function ymd(d) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function parseYmd(s) {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d);
}

function addDays(s, n) {
  const d = parseYmd(s);
  d.setDate(d.getDate() + n);
  return ymd(d);
}

// 현지 시간대 오프셋을 붙인 RFC3339 문자열 (예: 2026-11-17T14:00:00+09:00)
function localDateTime(dateStr, timeStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const [hh, mm] = timeStr.split(':').map(Number);
  const dt = new Date(y, m - 1, d, hh, mm, 0);
  const off = -dt.getTimezoneOffset();
  const sign = off >= 0 ? '+' : '-';
  const a = Math.abs(off);
  return `${ymd(dt)}T${pad(hh)}:${pad(mm)}:00${sign}${pad(Math.floor(a / 60))}:${pad(a % 60)}`;
}

function validate(input) {
  const re = /^\d{4}-\d{2}-\d{2}$/;
  const tr = /^\d{2}:\d{2}$/;
  if (!input || typeof input.title !== 'string' || !input.title.trim()) throw new Error('제목을 입력해 주세요.');
  if (!re.test(input.startDate) || !re.test(input.endDate)) throw new Error('날짜 형식이 올바르지 않습니다.');
  if (!input.allDay && (!tr.test(input.startTime) || !tr.test(input.endTime))) {
    throw new Error('시간 형식이 올바르지 않습니다.');
  }
  const s = input.allDay ? input.startDate : input.startDate + 'T' + input.startTime;
  const e = input.allDay ? input.endDate : input.endDate + 'T' + input.endTime;
  if (input.allDay ? e < s : e <= s) throw new Error('끝나는 시간이 시작 시간보다 뒤여야 합니다.');
}

// 날짜·시간만 구글 모양으로 ({ start, end }). 일정 옮기기·복사에서도 씀
function toTimeBody(input) {
  validate({ ...input, title: 'x' });
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  if (input.allDay) {
    return {
      start: { date: input.startDate, dateTime: null, timeZone: null },
      end: { date: addDays(input.endDate, 1), dateTime: null, timeZone: null },
    };
  }
  return {
    start: { dateTime: localDateTime(input.startDate, input.startTime), timeZone: tz, date: null },
    end: { dateTime: localDateTime(input.endDate, input.endTime), timeZone: tz, date: null },
  };
}

function toGoogleBody(input) {
  validate(input);
  const body = {
    summary: input.title.trim(),
    description: input.description || '',
    ...toTimeBody(input),
  };
  if (input.allDay) {
    // 종일 일정은 알림 없음: 종일 일정은 0시 기준이라 "30분 전"이 전날 밤 11시 30분에 울림 (2026-12-09 사용자 요청)
    body.reminders = NO_REMINDERS();
  } else if (input.reminder === 'keep') {
    // 구글에서 여러 개·이메일 알림을 정해 둔 일정: 알림은 건드리지 않음 (PATCH 에서 빠진 항목은 그대로 유지됨)
  } else if (input.reminder === 'none') {
    body.reminders = { useDefault: false, overrides: [] };
  } else if (input.reminder === 'default' || input.reminder == null || input.reminder === '') {
    body.reminders = { useDefault: true };
  } else {
    const min = Number(input.reminder);
    if (!Number.isFinite(min) || min < 0 || min > 40320) throw new Error('알림 시간이 올바르지 않습니다.');
    body.reminders = { useDefault: false, overrides: [{ method: 'popup', minutes: min }] };
  }
  return body;
}

const COMPLETION_PROPERTY = 'calendarWidgetCompleted';

function completionBody(completed) {
  return { extendedProperties: { private: { [COMPLETION_PROPERTY]: completed ? 'true' : null } } };
}

function fromGoogleEvent(ev) {
  const allDay = !!ev.start?.date;
  let startDate, startTime, endDate, endTime, startMs, endMs;
  if (allDay) {
    startDate = ev.start.date;
    endDate = addDays(ev.end?.date || addDays(startDate, 1), -1);
    startTime = '';
    endTime = '';
    startMs = parseYmd(startDate).getTime();
    endMs = parseYmd(addDays(endDate, 1)).getTime();
  } else {
    const s = new Date(ev.start.dateTime);
    const e = new Date(ev.end?.dateTime || ev.start.dateTime);
    startDate = ymd(s);
    endDate = ymd(e);
    startTime = `${pad(s.getHours())}:${pad(s.getMinutes())}`;
    endTime = `${pad(e.getHours())}:${pad(e.getMinutes())}`;
    startMs = s.getTime();
    endMs = e.getTime();
  }
  let reminder = 'default';
  let reminderText = '';
  if (ev.reminders && ev.reminders.useDefault === false) {
    const list = ev.reminders.overrides || [];
    if (list.length > 1 || (list[0] && list[0].method !== 'popup')) {
      // 위젯 화면에서는 알림을 하나(팝업)만 고를 수 있으므로, 이런 일정은 알림을 그대로 둠
      reminder = 'keep';
      reminderText = list.map((o) => `${o.method === 'email' ? '이메일' : '팝업'} ${minutesText(o.minutes)}`).join(', ');
    } else {
      reminder = list[0] ? list[0].minutes : 'none';
    }
  }
  return {
    id: ev.id,
    title: ev.summary || '(제목 없음)',
    description: ev.description || '',
    allDay,
    startDate,
    startTime,
    endDate,
    endTime,
    startMs,
    endMs,
    colorId: ev.colorId || null,
    completed: ev.extendedProperties?.private?.[COMPLETION_PROPERTY] === 'true',
    htmlLink: ev.htmlLink || null,
    recurring: !!ev.recurringEventId,
    reminder,
    reminderText,
  };
}

function minutesText(m) {
  const n = Number(m) || 0;
  if (n === 0) return '시작할 때';
  if (n % 1440 === 0) return `${n / 1440}일 전`;
  if (n % 60 === 0) return `${n / 60}시간 전`;
  return `${n}분 전`;
}

// 복사본에 그대로 옮겨 쓸 원본 일정 항목 (반복 규칙·참석자·회의 링크는 빼고 한 번짜리로 복사)
function copyBody(orig, dates) {
  const body = { summary: orig.summary || '', ...toTimeBody(dates) };
  for (const k of ['description', 'location', 'colorId', 'transparency', 'visibility']) {
    if (orig[k] != null && orig[k] !== '') body[k] = orig[k];
  }
  if (dates.allDay) body.reminders = NO_REMINDERS(); // 종일 일정은 알림 없음
  else if (orig.reminders) body.reminders = orig.reminders;
  return body;
}

// 옮기기: 날짜만 바꿈. 종일 일정이면 알림도 끔
function moveBody(dates) {
  return { ...toTimeBody(dates), ...(dates.allDay ? { reminders: NO_REMINDERS() } : {}) };
}

function NO_REMINDERS() {
  return { useDefault: false, overrides: [] };
}

module.exports = { toGoogleBody, toTimeBody, copyBody, moveBody, completionBody, fromGoogleEvent, ymd, addDays, parseYmd, validate };

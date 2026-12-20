import { area, clockName, solarOffsetMinutes } from './engine/index.js';
import { minuteOfDay } from './engine/scene.js';
import { cities } from './editor.js';
import { fmt, label, signed, timeOffsetLabel } from './ui.js';

const hhmm = (m) => [Math.floor(m / 60), Math.floor(m % 60)].map((n) => String(n).padStart(2, '0')).join(':');
const shade = (id) => {
  if (id === null) return 'var(--gold)';
  if (id === 'P_TOP') return 'var(--red)';
  if (id === 'NIGHT' || id === 'LOW' || id === 'BACK' || id === 'INVALID_ORIGIN') {
    return 'repeating-linear-gradient(135deg,#e4e6e1 0 3px,#b6bfba 3px 5px)';
  }
  return 'var(--mist)';
};

// One span per contiguous interval, not one element per minute. The rail itself
// stays mounted across scene changes so hovering cannot retrigger selection.
function paint(rail, blockers) {
  const intervals = document.createDocumentFragment();
  for (let i = 0, j; i < blockers.length; i = j) {
    j = i + 1;
    while (j < blockers.length && blockers[j] === blockers[i]) j++;
    const interval = document.createElement('span');
    interval.style.left = `${(100 * i) / blockers.length}%`;
    interval.style.right = `${100 * (1 - j / blockers.length)}%`;
    interval.style.background = shade(blockers[i]);
    interval.style.pointerEvents = 'none';
    interval.dataset.blocker = blockers[i] ?? 'direct';
    intervals.append(interval);
  }
  rail.replaceChildren(intervals);
}

function reading(value, unit, delta) {
  if (value == null) return '<span>—</span>';
  const change = delta == null ? '' : ` <strong class="${delta < 0 ? 'loss' : ''}">${signed(delta)}</strong>`;
  return `<span><b>${fmt(value)}</b> ${unit}${change}</span>`;
}

export function createTimeline({ setTime, peek, mode }) {
  const byId = (id) => document.getElementById(id);
  const root = byId('timeline'),
    rows = byId('rows'),
    clock = byId('clock');
  const scrub = byId('scrub'),
    play = byId('play');
  const hint = document.createElement('output');
  hint.className = 'time-hint';
  hint.hidden = true;
  hint.style.whiteSpace = 'nowrap';
  root.append(hint);
  let start,
    end,
    state,
    frame = null,
    hoverKey = '',
    resume = null;

  function playIcon(running) {
    play.innerHTML = `<svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="${running ? 'M4 2h3v12H4zM9 2h3v12H9z' : 'M4 2 14 8 4 14Z'}"/></svg>`;
    play.setAttribute('aria-label', running ? '暂停时间轴' : '播放时间轴');
    play.setAttribute('aria-pressed', String(running));
  }
  function pause() {
    if (frame !== null) cancelAnimationFrame(frame);
    frame = null;
    resume = null;
    playIcon(false);
  }
  playIcon(false);
  play.addEventListener('click', () => {
    if (frame !== null) {
      pause();
      resume = state.minute;
      return;
    }
    const from = resume ?? start;
    const launched = performance.now();
    playIcon(true);
    const advance = (now) => {
      const minute = Math.min(end, Math.floor(from + ((end - start) * Math.max(0, now - launched)) / 8000));
      if (minute !== state.minute) setTime(minute);
      if (minute >= end) pause();
      else frame = requestAnimationFrame(advance);
    };
    advance(launched);
  });
  scrub.addEventListener('input', () => {
    pause();
    setTime(Number(scrub.value));
  });

  function leave() {
    if (!hoverKey) return;
    hoverKey = '';
    hint.hidden = true;
    peek(null);
  }
  function select(key, minute) {
    pause();
    leave();
    mode(key);
    setTime(minute);
  }

  const tracks = ['before', 'a', 'b'].map((key) => {
    const row = document.createElement('div');
    row.className = 'track';
    row.dataset.row = key;
    row.innerHTML =
      '<button class="lane"></button><div class="rail" role="slider" tabindex="0"></div><div class="read"></div>';
    rows.append(row);
    const [lane, rail, read] = row.children;
    const indexAt = (e) => {
      const r = rail.getBoundingClientRect();
      return Math.max(
        0,
        Math.min(end - start - 1, Math.floor(((e.clientX - r.left) / r.width) * (end - start)))
      );
    };
    function preview(e) {
      const index = indexAt(e);
      if (hoverKey === key + index) return;
      if (frame !== null) pause();
      hoverKey = key + index;
      const id = state.result[key][state.winId].blockers[index];
      hint.textContent = `${lane.textContent} · ${hhmm(start + index)}:30 · ${label(id)}`;
      hint.hidden = false;
      const box = root.getBoundingClientRect(),
        track = rail.getBoundingClientRect();
      const margin = hint.offsetWidth / 2 + 6;
      hint.style.left = `${Math.max(margin, Math.min(box.width - margin, e.clientX - box.left))}px`;
      hint.style.bottom = `${box.bottom - track.top + 6}px`;
      peek(key, start + index + 0.5);
    }
    rail.addEventListener('pointerenter', preview);
    rail.addEventListener('pointermove', preview);
    rail.addEventListener('pointerleave', leave);
    rail.addEventListener('pointercancel', leave);
    rail.addEventListener('click', (e) => select(key, start + indexAt(e) + 0.5));
    rail.addEventListener('keydown', (e) => {
      const minute = Math.floor(state.minute);
      const next = { ArrowLeft: minute - 1, ArrowRight: minute + 1, Home: start, End: end - 1 }[e.key];
      if (next == null) return;
      e.preventDefault();
      select(key, Math.max(start, Math.min(end - 1, next)) + 0.5);
    });
    lane.addEventListener('click', () => select(key, state.minute));
    return { key, row, lane, rail, read };
  });

  function tick(s) {
    state = s;
    const minute = s.minute;
    const precise = (s.winterPreview || s.edgeEvidence?.windowId === s.winId) && minute % 1 === 0.5;
    const time = hhmm(minute) + (precise ? ':30' : '');
    clock.classList.toggle('edge-time', precise);
    clock.textContent = time;
    scrub.value = Math.floor(minute);
    scrub.setAttribute('aria-valuetext', time);
    root.style.setProperty('--t', `${(100 * (minute - start)) / (end - start)}%`);
    const active = s.shown === 'a' && !s.changed ? 'b' : s.shown;
    for (const { key, row, lane, rail } of tracks) {
      if (row.hidden) continue;
      row.classList.toggle('active', key === active);
      lane.setAttribute('aria-pressed', String(key === active));
      const index = Math.min(end - start - 1, Math.max(0, Math.floor(minute) - start));
      rail.setAttribute('aria-valuenow', start + index);
      rail.setAttribute(
        'aria-valuetext',
        `${hhmm(start + index)}:30，${label(s.result[key][s.winId].blockers[index])}`
      );
    }
  }

  function sync(s) {
    state = s;
    const { scene, result, winId } = s;
    start = minuteOfDay(scene.start);
    end = minuteOfDay(scene.end);
    scrub.setAttribute('aria-label', clockName(scene));
    scrub.min = start;
    scrub.max = end;
    const divisions = Math.min(end - start, 4);
    byId('ticks').innerHTML = Array.from({ length: divisions + 1 }, (_, i) => {
      const t = Math.round(((end - start) * i) / divisions);
      return `<span style="left:${(100 * t) / (end - start)}%">${hhmm(start + t)}</span>`;
    }).join('');
    let limited = false;
    for (const { key, row, lane, rail, read } of tracks) {
      const values = result[key][winId];
      row.hidden = !values || (key === 'a' && !s.changed);
      if (row.hidden) continue;
      lane.textContent =
        key === 'before' ? '建前' : key === 'a' ? '基线 A' : s.changed ? '当前 B' : '当前方案';
      rail.setAttribute('aria-label', lane.textContent + ' 逐分钟日照');
      rail.setAttribute('aria-valuemin', start);
      rail.setAttribute('aria-valuemax', end - 1);
      const compare = key === 'b' && s.changed;
      const minutesA = result.a[winId].minutes,
        value = area(scene[key]);
      read.innerHTML =
        reading(values.minutes, '分', compare && minutesA != null ? values.minutes - minutesA : null) +
        reading(scene[key] ? value : null, '㎡', compare ? value - area(scene.a) : null);
      paint(rail, values.blockers);
      if (key === 'b') {
        const ranges = s.edgeEvidence?.windowId === winId ? s.edgeEvidence.divergenceRanges : null;
        if (ranges?.length) {
          const pct = m => (m - start) * 100 / (end - start) + '%';
          const stops = ranges.map(([a, b]) => `transparent ${pct(a)}, black ${pct(a)} ${pct(b)}, transparent ${pct(b)}`);
          rail.style.setProperty('--edge-mask', `linear-gradient(to right, ${stops.join(', ')})`);
          rail.setAttribute('aria-label', lane.textContent + ' 逐分钟日照，虚线表示中心直射而端点受遮挡');
        } else rail.style.removeProperty('--edge-mask');
        rail.classList.toggle('edge-ranges', Boolean(ranges?.length));
      }
      limited ||= values.blockers.some((id) => id === 'NIGHT' || id === 'LOW' || id === 'BACK');
    }
    const city = Object.keys(cities).find((k) => cities[k][0] === scene.lat && cities[k][1] === scene.lon);
    const location = city ? city + '近似坐标' : `${fmt(scene.lat)}°, ${fmt(scene.lon)}°`;
    const offset = signed(solarOffsetMinutes(scene));
    const clockInfo = scene.timeMode === 'trueSolar' ? `真太阳时（相对北京 ${offset} 分）` : `北京时间（真太阳时 ${offset} 分）`;
    const sample = s.coarse ? '拖动预览 · 5 分钟中点' : '1 分钟中点采样';
    byId('reference').textContent =
      `${location}  ·  ${scene.date}  ·  ${clockInfo}  ·  ${sample}${limited ? '  ·  斜纹：夜间 / 低角 / 背向' : ''}`;
    byId('reference').title = `${timeOffsetLabel(scene)} · 纬度 ${scene.lat}° · 经度 ${scene.lon}° · 太阳高度角低于 5° 时不计直射`;
    tick(s);
  }
  return { sync, tick, pause };
}

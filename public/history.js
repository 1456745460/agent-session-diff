import { $, state } from './state.js';
import { esc } from './highlight.js';

function renderTurnSelect(query = '') {
  const select = $('#turn-select');
  const data = state.data;
  if (!data) return;
  const groups = query ? state.history : data.projects || [];
  const options = [];
  let selectedParts = null;
  for (const group of groups) {
    const opts = group.turns
      .filter(turn => !query || [group.name, turn.id, turn.label, turn.startedAt].join(' ').toLowerCase().includes(query))
      .map((turn) => {
        const when = new Date(turn.startedAt).toLocaleString('zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit' });
        const stats = `${turn.stats?.files || 0} 文件 +${turn.stats?.insertions || 0} −${turn.stats?.deletions || 0}`;
        const label = (turn.label || '').trim();
        const projects = (turn.roots || 1) > 1 ? `${turn.roots} 个项目` : '';
        const text = [when, group.name, projects, stats, label].filter(Boolean).join(' · ');
        if (turn.id === data.turn?.id) selectedParts = { when, project: group.name || '', projects, stats, label };
        const selected = turn.id === data.turn?.id ? ' selected' : '';
        return `<option value="${esc(turn.id)}"${selected}>${esc(text)}</option>`;
      })
      .join('');
    if (opts) options.push(`<optgroup label="${esc(group.name)}">${opts}</optgroup>`);
  }
  select.innerHTML = options.join('');
  select.value = data.turn?.id || '';
  if (query && !selectedParts) {
    renderTurnFace({ label: options.length ? '选择匹配的轮次' : '没有匹配的轮次' });
    return;
  }
  renderTurnFace(selectedParts || { label: select.selectedOptions?.[0]?.textContent?.trim() || '' });
}

/**
 * The round picker keeps the native <select> for free keyboard and screen
 * reader support; this face only paints it. Time, project and stats never
 * shrink, the turn label takes the rest and ends in an ellipsis.
 */
function renderTurnFace(parts) {
  const face = $('#turn-face-text');
  const picker = $('#turn-picker');
  if (!parts || !(parts.when || parts.label)) {
    face.textContent = parts?.label || '';
    picker.title = parts?.label || '';
    return;
  }
  const segments = [];
  const add = (cls, text) => {
    if (text) segments.push(`<span class="${cls}">${esc(text)}</span>`);
  };
  add('turn-face-when', parts.when);
  if (parts.project) segments.push('<span class="turn-face-sep">·</span>');
  add('turn-face-project', parts.project);
  if (parts.projects) segments.push('<span class="turn-face-sep">·</span>');
  add('turn-face-project', parts.projects);
  if (parts.stats) segments.push('<span class="turn-face-sep">·</span>');
  add('turn-face-stats', parts.stats);
  if (parts.label) segments.push('<span class="turn-face-sep">·</span>');
  add('turn-face-label', parts.label);
  face.innerHTML = segments.join('');
  picker.title = [parts.when, parts.project, parts.projects, parts.stats, parts.label].filter(Boolean).join(' · ');
}

function renderSummary() {
  const turn = state.data?.turn;
  const text = (turn?.label || '').trim() || '暂无改动概括';
  $('#session-summary').textContent = text;
}

export { renderTurnSelect, renderSummary };

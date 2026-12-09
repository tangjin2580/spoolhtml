/* ===========================================================
   通用 UI 片段
   =========================================================== */
import { esc } from './dom.js';
import { ICON } from './icons.js';

export function emptyBlock(title, desc) {
  return '<div class="empty-state">' + ICON.empty + '<div><b>' + esc(title) + '</b>' +
    '<div>' + esc(desc) + '</div></div></div>';
}

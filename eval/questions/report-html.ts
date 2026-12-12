/** XSS-safe self-contained Vietnamese interactive HTML report builder for G-LIVE and G-QUALITY review. */
import { REPORT_HTML_ASSETS_SCRIPT } from './report-html-assets.ts';
import { REPORT_HTML_CSS, REPORT_HTML_GUIDES } from './report-html-i18n.ts';
import { sanitizeCampaignText, type LiveCampaignReportV1 } from './live-campaign-state.ts';

/** Escapes characters that can terminate inline script tags or HTML comments when embedding JSON in HTML. */
export function escapeInlineJsonForHtml(value: unknown, secrets: readonly string[] = []): string {
  const sanitized = sanitizeCampaignText(JSON.stringify(value), secrets);
  return sanitized
    .replace(/</gu, '\\u003c')
    .replace(/>/gu, '\\u003e')
    .replace(/&/gu, '\\u0026')
    .replace(/\u2028/gu, '\\u2028')
    .replace(/\u2029/gu, '\\u2029');
}

/** Renders a self-contained zero-external-network Vietnamese HTML report for human semantic adjudication and export. */
export function renderLiveCampaignHtml(report: LiveCampaignReportV1, secrets: readonly string[] = []): string {
  const embeddedJson = escapeInlineJsonForHtml(report, secrets);
  const title = sanitizeCampaignText(`Báo cáo đánh giá trực tiếp UC-02 — ${report.experimentId}`, secrets).replace(/&/gu, '&amp;').replace(/</gu, '&lt;').replace(/>/gu, '&gt;');
  return [
    '<!doctype html>',
    '<html lang="vi">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${title}</title>`,
    `<style>${REPORT_HTML_CSS}</style>`,
    '</head>',
    '<body>',
    '<header>',
    `<h1>${title}</h1>`,
    '<div id="pause-banner" class="err-box" hidden></div>',
    '<div id="summary-cards" class="meta-grid"></div>',
    '</header>',
    REPORT_HTML_GUIDES.trim(),
    '<section id="ragas-summary" hidden></section>',
    '<section class="filters">',
    '<label>Tập dữ liệu (Split)<select id="f-split"><option value="">Tất cả</option></select></label>',
    '<label>Nhóm câu hỏi<select id="f-cat"><option value="">Tất cả</option></select></label>',
    '<label>Kích thước<select id="f-band"><option value="">Tất cả</option></select></label>',
    '<label>Lần lặp<select id="f-rep"><option value="">Tất cả</option></select></label>',
    '<label>Trạng thái<select id="f-status"><option value="">Tất cả</option><option value="pass">Đạt (pass)</option><option value="fail">Không đạt (fail)</option><option value="pending-human">Chờ chấm (pending-human)</option><option value="not-run">Chưa chạy (not-run)</option></select></label>',
    '<label>Ngôn ngữ hiển thị<select id="f-lang"><option value="vi">Tiếng Việt (ưu tiên)</option><option value="orig">Nội dung gốc</option></select></label>',
    '<label>Tìm kiếm<input id="f-search" type="search" placeholder="Mã case hoặc câu hỏi..."></label>',
    '<label>Mã người chấm<input id="evaluator-id" type="text" value="human-reviewer-1"></label>',
    '<button id="export-btn" type="button">Xuất human-adjudications.json</button>',
    '</section>',
    '<section class="split-pane">',
    '<div><table><thead><tr><th>Mã Case</th><th>Lần</th><th>Tập</th><th>Nhóm</th><th>Cỡ</th><th>Kết quả</th><th>Độ trễ</th><th>Chờ quota</th><th>Token / Lượt</th><th>Ragas TB</th></tr></thead><tbody id="entry-rows"></tbody></table></div>',
    '<div id="detail-pane"></div>',
    '</section>',
    `<script id="campaign-data" type="application/json">${embeddedJson}</script>`,
    `<script>${REPORT_HTML_ASSETS_SCRIPT}</script>`,
    '</body>',
    '</html>\n',
  ].join('\n');
}

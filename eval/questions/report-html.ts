/** XSS-safe self-contained interactive HTML report builder for G-LIVE and G-QUALITY review. */
import { sanitizeCampaignText, type LiveCampaignReportV1 } from './live-campaign-state.ts';
import { REPORT_HTML_CSS, REPORT_HTML_SCRIPT } from './report-html-assets.ts';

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

/** Renders a self-contained zero-external-network HTML report for human semantic adjudication and export. */
export function renderLiveCampaignHtml(report: LiveCampaignReportV1, secrets: readonly string[] = []): string {
  const embeddedJson = escapeInlineJsonForHtml(report, secrets);
  const title = sanitizeCampaignText(`UC-02 Live Evaluation Report — ${report.experimentId}`, secrets).replace(/&/gu, '&amp;').replace(/</gu, '&lt;').replace(/>/gu, '&gt;');
  return [
    '<!doctype html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${title}</title>`,
    `<style>${REPORT_HTML_CSS}</style>`,
    '</head>',
    '<body>',
    '<header>',
    `<h1>${title}</h1>`,
    '<div id="summary-cards" class="meta-grid"></div>',
    '</header>',
    '<section id="ragas-summary" hidden></section>',
    '<section class="filters">',
    '<label>Split<select id="f-split"><option value="">All</option></select></label>',
    '<label>Category<select id="f-cat"><option value="">All</option></select></label>',
    '<label>Band<select id="f-band"><option value="">All</option></select></label>',
    '<label>Repetition<select id="f-rep"><option value="">All</option></select></label>',
    '<label>Status<select id="f-status"><option value="">All</option><option value="pass">pass</option><option value="fail">fail</option><option value="pending-human">pending-human</option><option value="not-run">not-run</option></select></label>',
    '<label>Search<input id="f-search" type="search" placeholder="caseId or question..."></label>',
    '<label>Evaluator ID<input id="evaluator-id" type="text" value="human-reviewer-1"></label>',
    '<button id="export-btn" type="button">Export human-adjudications.json</button>',
    '</section>',
    '<section class="split-pane">',
    '<div><table><thead><tr><th>Case</th><th>Rep</th><th>Split</th><th>Category</th><th>Band</th><th>Disposition</th><th>Latency</th><th>Wait</th><th>Usage</th><th>Ragas</th></tr></thead><tbody id="entry-rows"></tbody></table></div>',
    '<div id="detail-pane"></div>',
    '</section>',
    `<script id="campaign-data" type="application/json">${embeddedJson}</script>`,
    `<script>${REPORT_HTML_SCRIPT}</script>`,
    '</body>',
    '</html>\n',
  ].join('\n');
}

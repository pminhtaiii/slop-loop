export const TRIAGE_STYLE = `
.msg.triage {
  container-type: inline-size; min-width: 0; padding: clamp(14px, 2vw, 24px);
  font-size: 14px; line-height: 1.6; overflow-wrap: anywhere;
}
.triage :is(h2,h3,p) { margin: 0; }
.triage h2 { font-size: 20px; line-height: 1.3; letter-spacing: -.025em; }
.triage h3 { font-size: 15px; letter-spacing: -.01em; margin-bottom: 10px; }
.triage p { white-space: pre-wrap; }
.triage p + p, .triage .pill + p { margin-top: 6px; }
.triage-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
.triage-repo { margin-top: 5px; color: var(--muted); font-size: 12px; }
.triage-grid { display: grid; gap: 10px; grid-template-columns: 1fr .75fr 1.3fr; margin-top: 20px; }
.triage-stat, .triage-source {
  min-width: 0; border: 1px solid var(--border); background: var(--surface-2); border-radius: 9px; padding: 12px 14px;
}
.triage-key { font-size: 11px; text-transform: uppercase; letter-spacing: .065em; color: var(--muted); font-weight: 600; }
.triage-stat strong { display: block; font-size: 16px; line-height: 1.4; margin-top: 4px; }
.triage-section { border-top: 1px solid var(--border); margin-top: 20px; padding-top: 18px; }
.triage-impact { display: grid; grid-template-columns: 30% 1fr; gap: 12px; padding: 8px 0; }
.triage-impact + .triage-impact { border-top: 1px solid var(--border); }
.triage-impact strong, .triage-muted { color: var(--muted); font-size: 13px; }
.triage-item { margin-top: 12px; }
.triage-item + .triage-item { border-top: 1px solid var(--border); padding-top: 14px; }
.triage-notice { border-left: 3px solid var(--warn); padding: 14px 16px; border-radius: 6px; background: var(--warn-bg); }
.triage-notice .field-input { display: block; width: 100%; margin: 10px 0; min-height: 76px; }
.triage-ref { color: var(--info); font: inherit; font-size: 12px; margin-left: 5px; background: var(--info-bg); border: 0; padding: 2px 5px; border-radius: 4px; cursor: pointer; }
.triage-source { margin-top: 8px; font-size: 13px; }
.triage-source:focus, .triage-ref:focus-visible { outline: 2px solid var(--info); }
.triage summary { cursor: pointer; }
.triage-source summary { margin-top: 5px; color: var(--info); }
.triage pre { max-height: 320px; overflow: auto; padding: 12px; border-radius: 6px; background: var(--code-bg); font-size: 12px; white-space: pre; }
.triage footer .usage-details { margin-top: 12px; }
@container (max-width: 490px) {
  .triage-grid, .triage-impact { grid-template-columns: 1fr; gap: 5px; }
  .triage-stat { padding: 9px 12px; }
  .triage-stat strong { font-size: 14px; }
}
`;

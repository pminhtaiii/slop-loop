import { privateTraceUrl } from './langsmith-links.ts';

export const selectionScript = `
  var currentId = null;
  var currentVersion = -1;
  var attempt = 0;
  var sequence = 0;
  var rendered = 0;
  function renderTrace(url) {
    var link = byId('private-trace');
    link.hidden = typeof url !== 'string' || !${privateTraceUrl}.test(url);
    if (!link.hidden) link.href = url;
    else if (link.href) link.removeAttribute('href');
  }

  function onExp(target) {
    if (target !== undefined && (byId('submit-experiment').disabled || byId('submit-continue').disabled)) return;
    var epoch = attempt, request = ++sequence;
    return function (out) {
      var view = out && out.status === 200 && out.data && out.data.result && out.data.result.experiment;
      if (!view || epoch !== attempt) return;
      if (target !== undefined && (target !== currentId || target !== view.id || target !== val('experiment-id'))) return;
      if (request <= rendered && (view.id !== currentId || view.version <= currentVersion)) return;
      rendered = Math.max(rendered, request);
      renderExperiment(view);
    };
  }
`;

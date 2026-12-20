/** Unit tests for Vietnamese Studio responsive layout, tokens, contrast, and SVG icon CSS (Ticket 01). */
import assert from 'node:assert/strict';
import test from 'node:test';
import { RAG_STYLE } from '../../../src/runtime/studio-rag-style.ts';
import { TASK_STYLE } from '../../../src/runtime/studio-task-style.ts';
import { CONVERSATION_UI_STYLE } from '../../../src/runtime/workspace-ui-conversation-style.ts';

function hexLuminance(hex: string): number {
  const clean = hex.replace('#', '');
  const full = clean.length === 3 ? [...clean].map(c => c + c).join('') : clean;
  const r = Number.parseInt(full.slice(0, 2), 16) / 255;
  const g = Number.parseInt(full.slice(2, 4), 16) / 255;
  const b = Number.parseInt(full.slice(4, 6), 16) / 255;
  const lin = (c: number) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function contrastRatio(a: string, b: string): number {
  const la = hexLuminance(a);
  const lb = hexLuminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

test('layout CSS defines 248px sidebar, 56px topbar, 880px thread/composer axis, and 15px body', () => {
  assert.match(CONVERSATION_UI_STYLE, /grid-template-columns:\s*248px\s+minmax\(0,\s*1fr\)/u);
  assert.match(CONVERSATION_UI_STYLE, /font:\s*15px\/1\.5/u);
  assert.match(RAG_STYLE, /body\.studio-chat\s*\{\s*font-size:\s*15px/u);
  assert.match(CONVERSATION_UI_STYLE, /min-height:\s*56px/u);
  assert.match(RAG_STYLE, /\.studio-chat\s+\.conv-topbar\s*\{[^}]*min-height:\s*56px/u);
  assert.match(CONVERSATION_UI_STYLE, /\.conv-thread\s*\{[^}]*width:\s*min\(880px,\s*100%\)/u);
  assert.match(CONVERSATION_UI_STYLE, /\.conv-composer\s*\{[^}]*width:\s*min\(880px,\s*100%\)/u);
  assert.match(CONVERSATION_UI_STYLE, /\.conv-inspector\s*\{[^}]*width:\s*min\(880px,\s*100%\)/u);
  assert.match(RAG_STYLE, /\.studio-chat\s+\.conv-thread\s*\{[^}]*width:\s*min\(880px,\s*100%\)/u);
  assert.match(RAG_STYLE, /\.studio-chat\s+\.conv-composer\s*\{[^}]*width:\s*min\(880px,\s*100%\)/u);
  assert.match(RAG_STYLE, /\.studio-chat\s+\.conv-inspector\s*\{[^}]*width:\s*min\(880px,\s*100%\)/u);
});

test('responsive 760px rules switch nav to a horizontal scrollable row without overlapping thread and keep code scroll local', () => {
  assert.match(CONVERSATION_UI_STYLE, /@media\s*\(max-width:\s*760px\)/u);
  assert.match(RAG_STYLE, /@media\s*\(max-width:\s*760px\)/u);
  assert.match(CONVERSATION_UI_STYLE, /overflow-x:\s*clip/u);
  assert.match(CONVERSATION_UI_STYLE, /\.conv-nav\s*\{[^}]*overflow-x:\s*auto/u);
  assert.match(CONVERSATION_UI_STYLE, /\.conv-artifact\s+pre\s*\{[^}]*overflow-x:\s*auto/u);
  assert.match(CONVERSATION_UI_STYLE, /\[hidden\]\s*\{\s*display:\s*none\s*!important/u);
  assert.match(TASK_STYLE, /@media\s*\(max-width:\s*760px\)/u);
});

test('tokens use #C2410C primary button, 12px card radius, SVG pseudo-icon suppression, focus rings, and >=4.5:1 contrast', () => {
  assert.match(CONVERSATION_UI_STYLE, /\.primary\s*\{[^}]*background:\s*#c2410c;\s*color:\s*#ffffff/iu);
  assert.match(CONVERSATION_UI_STYLE, /\.conv-card\s*\{[^}]*border-radius:\s*12px/u);
  assert.match(RAG_STYLE, /:has\(svg\):before/u);
  assert.match(CONVERSATION_UI_STYLE, /select:focus-visible/u);
  assert.match(CONVERSATION_UI_STYLE, /a:focus-visible/u);

  const themes = [
    { name: 'paper', bg: '#fffefa', surface: '#ffffff', fg: '#222421', muted: '#686c66' },
    { name: 'slate', bg: '#202937', surface: '#243041', fg: '#f1f4fa', muted: '#bac6d8' },
    { name: 'obsidian', bg: '#141415', surface: '#1c1b1d', fg: '#f3f0ed', muted: '#bbb5b0' },
  ];
  for (const t of themes) {
    assert.ok(contrastRatio(t.fg, t.bg) >= 4.5, `${t.name} fg/bg`);
    assert.ok(contrastRatio(t.fg, t.surface) >= 4.5, `${t.name} fg/surface`);
    assert.ok(contrastRatio(t.muted, t.bg) >= 4.5, `${t.name} muted/bg`);
    assert.ok(contrastRatio(t.muted, t.surface) >= 4.5, `${t.name} muted/surface`);
  }
  assert.ok(contrastRatio('#c2410c', '#ffffff') >= 4.5, 'primary button white on #C2410C');
});

import { useEffect, useRef } from 'react';
import { Compartment, EditorState, StateEffect, StateField } from '@codemirror/state';
import {
  Decoration,
  EditorView,
  type DecorationSet,
  drawSelection,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
} from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { HighlightStyle, StreamLanguage, syntaxHighlighting } from '@codemirror/language';
import { tags } from '@lezer/highlight';
import { python } from '@codemirror/legacy-modes/mode/python';
import { javascript, typescript, json } from '@codemirror/legacy-modes/mode/javascript';
import { c, cpp, csharp, java } from '@codemirror/legacy-modes/mode/clike';
import { rust } from '@codemirror/legacy-modes/mode/rust';
import { go } from '@codemirror/legacy-modes/mode/go';
import { css } from '@codemirror/legacy-modes/mode/css';
import { xml } from '@codemirror/legacy-modes/mode/xml';
import { shell } from '@codemirror/legacy-modes/mode/shell';
import { yaml } from '@codemirror/legacy-modes/mode/yaml';
import { powerShell } from '@codemirror/legacy-modes/mode/powershell';
import { sourceLanguage } from '../../shared/preview/source-language';
import { useI18n } from '../i18n';
import { usePreviewFind, usePreviewRuntime } from './preview-runtime';
import { textMatches } from './text-index';
import './code-preview.css';

const modes = {
  python,
  javascript,
  typescript,
  json,
  c,
  cpp,
  csharp,
  java,
  rust,
  go,
  css,
  xml,
  bash: shell,
  yaml,
  powershell: powerShell,
};
const highlight = HighlightStyle.define([
  { tag: tags.keyword, color: 'var(--src-keyword)' },
  { tag: [tags.string, tags.regexp], color: 'var(--src-string)' },
  { tag: [tags.number, tags.bool], color: 'var(--src-number)' },
  { tag: tags.comment, color: 'var(--src-comment)' },
  { tag: [tags.function(tags.variableName), tags.typeName], color: 'var(--src-name)' },
]);
/** The matches of Ctrl+F; the one being looked at has a colour of its own. */
const setMatches = StateEffect.define<{ list: Array<{ from: number; to: number }>; at: number }>();
const matchMark = Decoration.mark({ class: 'fp-editor-hit' }),
  matchNow = Decoration.mark({ class: 'fp-editor-hit is-now' });
const matchField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(marks, change) {
    marks = marks.map(change.changes);
    for (const effect of change.effects)
      if (effect.is(setMatches))
        marks = Decoration.set(
          effect.value.list.map((hit, i) => (i === effect.value.at ? matchNow : matchMark).range(hit.from, hit.to)),
        );
    return marks;
  },
  provide: (field) => EditorView.decorations.from(field),
});
export default function SourceEditor({
  name,
  content,
  lineSeparator,
  readOnly,
  onChange,
  onSave,
}: {
  name: string;
  content: string;
  lineSeparator: '\n' | '\r\n';
  readOnly: boolean;
  onChange: (text: string) => void;
  onSave: () => void;
}) {
  const { t } = useI18n();
  const host = useRef<HTMLDivElement>(null),
    view = useRef<EditorView | undefined>(undefined),
    editable = useRef(new Compartment()),
    change = useRef(onChange),
    save = useRef(onSave);
  change.current = onChange;
  save.current = onSave;
  const runtime = usePreviewRuntime(),
    hits = useRef<{ query: string; list: Array<{ from: number; to: number }>; at: number }>({
      query: '',
      list: [],
      at: -1,
    });
  usePreviewFind((query, step) => {
    const editor = view.current;
    if (!editor) return;
    if (!query.trim()) hits.current = { query: '', list: [], at: -1 };
    else {
      // Typing in the file moves the matches, so each step looks again.
      const list = textMatches(editor.state.doc.toString(), query),
        from = step && query === hits.current.query ? hits.current.list[hits.current.at]?.from : undefined,
        start = from ?? editor.lineBlockAtHeight(editor.scrollDOM.scrollTop).from,
        next = list.findIndex((hit) => hit.from >= start);
      const base = next < 0 ? 0 : next;
      hits.current = { query, list, at: list.length ? (base + step + list.length) % list.length : -1 };
    }
    const { list, at } = hits.current;
    editor.dispatch({
      effects: [
        setMatches.of({ list, at }),
        ...(list[at] ? [EditorView.scrollIntoView(list[at].from, { y: 'center' })] : []),
      ],
    });
    runtime?.found(query.trim() ? { active: at + 1, total: list.length } : undefined);
  });
  useEffect(() => {
    if (!host.current) return;
    const mode = modes[sourceLanguage(name) as keyof typeof modes];
    const editor = new EditorView({
      parent: host.current,
      state: EditorState.create({
        doc: content,
        extensions: [
          lineNumbers(),
          history(),
          drawSelection(),
          highlightActiveLine(),
          highlightActiveLineGutter(),
          EditorState.tabSize.of(4),
          EditorState.lineSeparator.of(lineSeparator),
          keymap.of([
            {
              key: 'Mod-s',
              run: () => {
                save.current();
                return true;
              },
            },
            indentWithTab,
            ...defaultKeymap,
            ...historyKeymap,
          ]),
          editable.current.of([EditorState.readOnly.of(readOnly), EditorView.editable.of(!readOnly)]),
          EditorView.contentAttributes.of({ 'aria-label': t('编辑 {name}', { name }), spellcheck: 'false' }),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) change.current(update.state.sliceDoc());
          }),
          matchField,
          ...(mode ? [StreamLanguage.define(mode)] : []),
          syntaxHighlighting(highlight),
          EditorView.theme({
            '&': { height: '100%', backgroundColor: 'transparent', color: 'var(--src-ink)' },
            '.cm-scroller': {
              fontFamily: 'var(--font-code)',
              fontSize: 'var(--text-code,13px)',
              fontWeight: 'var(--weight-body)',
              lineHeight: '1.85',
              overflow: 'auto',
            },
            '.cm-content': { padding: '16px 0 96px', caretColor: 'var(--src-ink)' },
            '.cm-line': { padding: '0 22px 0 16px' },
            '.cm-gutters': { backgroundColor: 'var(--src-paper)', color: 'var(--src-faint)', border: '0' },
            '.cm-gutterElement': { padding: '0 12px', minWidth: '48px' },
            '.cm-activeLine,.cm-activeLineGutter': { backgroundColor: 'var(--src-line)' },
            '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground,.cm-selectionBackground': {
              backgroundColor: 'var(--src-selection)',
            },
            '.cm-cursor': { borderLeftColor: 'var(--src-ink)' },
          }),
        ],
      }),
    });
    view.current = editor;
    editor.focus();
    return () => {
      view.current = undefined;
      editor.destroy();
    };
  }, []);
  useEffect(() => {
    view.current?.dispatch({
      effects: editable.current.reconfigure([EditorState.readOnly.of(readOnly), EditorView.editable.of(!readOnly)]),
    });
  }, [readOnly]);
  return <div className="fp-editor-host" ref={host} />;
}

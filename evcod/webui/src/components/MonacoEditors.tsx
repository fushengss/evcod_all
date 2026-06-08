import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import * as monaco from 'monaco-editor';
import editorWorker from 'monaco-editor/esm/vs/editor/editor.worker?worker';
import cssWorker from 'monaco-editor/esm/vs/language/css/css.worker?worker';
import htmlWorker from 'monaco-editor/esm/vs/language/html/html.worker?worker';
import jsonWorker from 'monaco-editor/esm/vs/language/json/json.worker?worker';
import tsWorker from 'monaco-editor/esm/vs/language/typescript/ts.worker?worker';

type MonacoEnvironment = {
  getWorker(_: string, label: string): Worker;
};

const globalMonaco = globalThis as typeof globalThis & { MonacoEnvironment?: MonacoEnvironment };

globalMonaco.MonacoEnvironment ??= {
  getWorker(_: string, label: string) {
    if (label === 'json') return new jsonWorker();
    if (label === 'css' || label === 'scss' || label === 'less') return new cssWorker();
    if (label === 'html' || label === 'handlebars' || label === 'razor') return new htmlWorker();
    if (label === 'typescript' || label === 'javascript') return new tsWorker();
    return new editorWorker();
  },
};

let oneDarkRegistered = false;

function ensureOneDarkTheme() {
  if (oneDarkRegistered) return;
  monaco.editor.defineTheme('one-dark', {
    base: 'vs-dark',
    inherit: true,
    rules: [
      { token: '', foreground: 'abb2bf', background: '282c34' },
      { token: 'comment', foreground: '5c6370', fontStyle: 'italic' },
      { token: 'keyword', foreground: 'c678dd' },
      { token: 'operator', foreground: '56b6c2' },
      { token: 'number', foreground: 'd19a66' },
      { token: 'string', foreground: '98c379' },
      { token: 'type', foreground: 'e5c07b' },
      { token: 'class', foreground: 'e5c07b' },
      { token: 'function', foreground: '61afef' },
      { token: 'variable', foreground: 'e06c75' },
      { token: 'constant', foreground: 'd19a66' },
      { token: 'tag', foreground: 'e06c75' },
      { token: 'attribute.name', foreground: 'd19a66' },
      { token: 'delimiter', foreground: 'abb2bf' },
    ],
    colors: {
      'editor.background': '#282c34',
      'editor.foreground': '#abb2bf',
      'editorLineNumber.foreground': '#4b5263',
      'editorLineNumber.activeForeground': '#abb2bf',
      'editorCursor.foreground': '#528bff',
      'editor.selectionBackground': '#3e4451',
      'editor.inactiveSelectionBackground': '#353b45',
      'editor.lineHighlightBackground': '#2c313c',
      'editorIndentGuide.background1': '#3b4048',
      'editorIndentGuide.activeBackground1': '#5c6370',
      'editorWhitespace.foreground': '#3b4048',
      'editorGutter.background': '#282c34',
      'editorWidget.background': '#21252b',
      'editorSuggestWidget.background': '#21252b',
      'editorSuggestWidget.border': '#3b4048',
      'editorSuggestWidget.foreground': '#abb2bf',
      'editorSuggestWidget.selectedBackground': '#2c313a',
      'scrollbarSlider.background': '#4b526366',
      'scrollbarSlider.hoverBackground': '#5c637099',
      'scrollbarSlider.activeBackground': '#747d91aa',
    },
  });
  oneDarkRegistered = true;
}

const baseOptions: monaco.editor.IStandaloneEditorConstructionOptions = {
  theme: 'one-dark',
  automaticLayout: true,
  minimap: { enabled: false },
  fontSize: 12,
  lineHeight: 19,
  lineNumbersMinChars: 3,
  scrollBeyondLastLine: false,
  wordWrap: 'off',
  renderWhitespace: 'selection',
  folding: true,
};

export function MonacoTextEditor(props: {
  value: string;
  language?: string;
  readOnly?: boolean;
  onChange?: (value: string) => void;
  onSave?: () => void;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | undefined>(undefined);
  const valueRef = useRef(props.value);
  const onChangeRef = useRef(props.onChange);
  const onSaveRef = useRef(props.onSave);

  onChangeRef.current = props.onChange;
  onSaveRef.current = props.onSave;

  useEffect(() => {
    if (!hostRef.current) return;
    ensureOneDarkTheme();
    const editor = monaco.editor.create(hostRef.current, {
      ...baseOptions,
      value: props.value,
      language: props.language || 'plaintext',
      readOnly: props.readOnly,
    });
    editorRef.current = editor;
    const changeDisposable = editor.onDidChangeModelContent(() => {
      const next = editor.getValue();
      valueRef.current = next;
      onChangeRef.current?.(next);
    });
    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => {
      onSaveRef.current?.();
    });
    return () => {
      changeDisposable.dispose();
      editor.dispose();
      editorRef.current = undefined;
    };
  }, []);

  useEffect(() => {
    const editor = editorRef.current;
    const model = editor?.getModel();
    if (!editor || !model) return;
    if (props.value !== valueRef.current) {
      valueRef.current = props.value;
      editor.setValue(props.value);
    }
    monaco.editor.setModelLanguage(model, props.language || 'plaintext');
    editor.updateOptions({ readOnly: props.readOnly });
  }, [props.value, props.language, props.readOnly]);

  return <div className="monaco-host" ref={hostRef} />;
}

export type MonacoDiffHandle = {
  nextChange(): void;
  previousChange(): void;
};

export const MonacoDiffViewer = forwardRef<MonacoDiffHandle, {
  original: string;
  modified: string;
  originalLabel?: string;
  modifiedLabel?: string;
  language?: string;
  sideBySide: boolean;
  ignoreWhitespace: boolean;
}>((props, ref) => {
  const hostRef = useRef<HTMLDivElement>(null);
  const diffRef = useRef<monaco.editor.IStandaloneDiffEditor | undefined>(undefined);
  const modelsRef = useRef<{ original: monaco.editor.ITextModel; modified: monaco.editor.ITextModel } | undefined>(undefined);

  useImperativeHandle(ref, () => ({
    nextChange() {
      (diffRef.current as unknown as { goToDiff?: (target: 'next' | 'previous') => void })?.goToDiff?.('next');
    },
    previousChange() {
      (diffRef.current as unknown as { goToDiff?: (target: 'next' | 'previous') => void })?.goToDiff?.('previous');
    },
  }), []);

  useEffect(() => {
    if (!hostRef.current) return;
    ensureOneDarkTheme();
    const diff = monaco.editor.createDiffEditor(hostRef.current, {
      ...baseOptions,
      readOnly: true,
      renderSideBySide: props.sideBySide,
      ignoreTrimWhitespace: props.ignoreWhitespace,
      originalEditable: false,
      enableSplitViewResizing: true,
    });
    diffRef.current = diff;
    return () => {
      diff.setModel(null);
      modelsRef.current?.original.dispose();
      modelsRef.current?.modified.dispose();
      diff.dispose();
      diffRef.current = undefined;
      modelsRef.current = undefined;
    };
  }, []);

  useEffect(() => {
    const diff = diffRef.current;
    if (!diff) return;
    diff.setModel(null);
    modelsRef.current?.original.dispose();
    modelsRef.current?.modified.dispose();
    const language = props.language || 'plaintext';
    const original = monaco.editor.createModel(props.original, language);
    const modified = monaco.editor.createModel(props.modified, language);
    modelsRef.current = { original, modified };
    diff.setModel({ original, modified });
  }, [props.original, props.modified, props.language, props.originalLabel, props.modifiedLabel]);

  useEffect(() => {
    diffRef.current?.updateOptions({
      renderSideBySide: props.sideBySide,
      ignoreTrimWhitespace: props.ignoreWhitespace,
    });
  }, [props.sideBySide, props.ignoreWhitespace]);

  return <div className="monaco-host diff" ref={hostRef} />;
});

MonacoDiffViewer.displayName = 'MonacoDiffViewer';

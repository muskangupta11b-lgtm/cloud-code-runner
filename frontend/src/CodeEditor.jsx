import { useEffect, useRef } from 'react';
import * as monaco from 'monaco-editor/esm/vs/editor/editor.main.js';
import EditorWorker from 'monaco-editor/esm/vs/editor/editor.worker.js?worker';
import TypeScriptWorker from 'monaco-editor/esm/vs/language/typescript/ts.worker.js?worker';

self.MonacoEnvironment = {
  getWorker: (_moduleId, label) => label === 'javascript' || label === 'typescript'
    ? new TypeScriptWorker()
    : new EditorWorker(),
};

export default function CodeEditor({ code, language, onChange }) {
  const mount = useRef(null);
  const editor = useRef(null);
  const updating = useRef(false);

  useEffect(() => {
    const model = monaco.editor.createModel('', 'plaintext');
    const instance = monaco.editor.create(mount.current, {
      model, theme: 'vs-dark', automaticLayout: true, ariaLabel: 'Source code',
      minimap: { enabled: false }, fontSize: 14, padding: { top: 14 },
      scrollBeyondLastLine: false, wordWrap: 'on', tabSize: 4,
    });
    editor.current = instance;
    const subscription = model.onDidChangeContent(() => {
      if (!updating.current) onChange(model.getValue());
    });
    return () => {
      subscription.dispose();
      instance.dispose();
      model.dispose();
      editor.current = null;
    };
  }, [onChange]);

  useEffect(() => {
    const model = editor.current.getModel();
    if (model.getLanguageId() !== language) monaco.editor.setModelLanguage(model, language);
    if (model.getValue() !== code) {
      updating.current = true;
      model.setValue(code);
      updating.current = false;
    }
  }, [code, language, onChange]);

  return <div className="h-[420px]" ref={mount} />;
}

import { useCallback, useState } from 'react';
import { createRoot } from 'react-dom/client';
import CodeEditor from './CodeEditor.jsx';
import { request } from './api.js';
import './style.css';

const examples = {
  python: 'name = input()\nprint(f"Hello, {name}!")\n',
  javascript: 'const name = require("node:fs").readFileSync(0, "utf8").trim();\nconsole.log(`Hello, ${name}!`);\n',
};
const newDraft = () => ({ name: 'Untitled project', language: 'python', code: examples.python, stdin: 'Ada' });
const runStatuses = { ok: 'Completed', runtime_error: 'Runtime error', timeout: 'Timed out', output_limit: 'Output limit reached' };

function App() {
  const [draft, setDraft] = useState(newDraft);
  const [projectId, setProjectId] = useState(null);
  const [projects, setProjects] = useState([]);
  const [session, setSession] = useState(null);
  const [register, setRegister] = useState(false);
  const [pending, setPending] = useState('');
  const [notice, setNotice] = useState(null);
  const [output, setOutput] = useState(null);

  const setCode = useCallback(code => setDraft(current => ({ ...current, code })), []);
  const setField = (key, value) => setDraft(current => ({ ...current, [key]: value }));

  async function perform(action, task) {
    setPending(action);
    setNotice(null);
    try {
      await task();
    } catch (error) {
      setNotice({ error: true, text: error.message });
    } finally {
      setPending('');
    }
  }

  function authenticate(event) {
    event.preventDefault();
    const body = Object.fromEntries(new FormData(event.currentTarget));
    perform('auth', async () => {
      const signedIn = await request(`/auth/${register ? 'register' : 'login'}`, { method: 'POST', body });
      setSession(signedIn);
      setProjects(await request('/projects', { token: signedIn.token }));
    });
  }

  function resetDraft() {
    setProjectId(null);
    setDraft(newDraft());
    setOutput(null);
    setNotice(null);
  }

  function openProject(project) {
    setDraft({ name: project.name, language: project.language, code: project.code, stdin: project.stdin });
    setProjectId(project._id);
    setOutput(null);
    setNotice(null);
  }

  function save() {
    perform('save', async () => {
      const project = await request(projectId ? `/projects/${projectId}` : '/projects', {
        token: session.token, method: projectId ? 'PUT' : 'POST', body: draft,
      });
      setProjectId(project._id);
      setProjects(current => [project, ...current.filter(item => item._id !== project._id)]);
      setNotice({ text: 'Project saved.' });
    });
  }

  function remove() {
    if (!window.confirm('Delete this saved project?')) return;
    perform('delete', async () => {
      await request(`/projects/${projectId}`, { token: session.token, method: 'DELETE' });
      setProjects(current => current.filter(project => project._id !== projectId));
      resetDraft();
      setNotice({ text: 'Project deleted.' });
    });
  }

  function run() {
    perform('run', async () => {
      setOutput(null);
      const { language, code, stdin } = draft;
      setOutput(await request('/run', { token: session?.token, method: 'POST', body: { language, code, stdin } }));
    });
  }

  return (
    <main className="mx-auto max-w-[1500px] px-4 py-8 sm:px-8">
      <header className="mb-8 flex items-center gap-3">
        <span className="brand" aria-hidden="true">&gt;_</span>
        <h1 className="text-2xl font-semibold tracking-tight">Cloud Code Runner</h1>
      </header>
      <div className="grid gap-4 lg:grid-cols-[260px_minmax(0,1fr)_310px]">
        <aside className="panel p-4">
          {session ? (
            <div className="mb-5 border-b border-slate-700 pb-4">
              <p className="break-all text-sm text-slate-300">{session.user.email}</p>
              <button className="mt-2" disabled={Boolean(pending)} onClick={() => { setSession(null); setProjects([]); resetDraft(); }}>Sign out</button>
            </div>
          ) : (
            <form className="mb-5 grid gap-3 border-b border-slate-700 pb-4" onSubmit={authenticate}>
              <h2>{register ? 'Create account' : 'Sign in'}</h2>
              <label>Email<input name="email" type="email" autoComplete="email" required /></label>
              <label>Password<input name="password" type="password" autoComplete={register ? 'new-password' : 'current-password'} required minLength={8} /></label>
              <button disabled={Boolean(pending)}>{pending === 'auth' ? 'Connecting…' : register ? 'Create account' : 'Sign in'}</button>
              <button type="button" className="link" disabled={Boolean(pending)} onClick={() => setRegister(!register)}>{register ? 'Use an existing account' : 'Create an account'}</button>
            </form>
          )}
          <div className="mb-3 flex items-center justify-between gap-2"><h2>Projects</h2><button disabled={Boolean(pending)} onClick={resetDraft}>New</button></div>
          {!projects.length && <p className="text-sm text-slate-400">{session ? 'No saved projects yet.' : 'Sign in to save projects.'}</p>}
          <ul className="grid gap-2">
            {projects.map(project => <li key={project._id}><button className="w-full break-words text-left" aria-current={projectId === project._id ? 'true' : undefined} disabled={Boolean(pending)} onClick={() => openProject(project)}>{project.name}</button></li>)}
          </ul>
        </aside>

        <section className="panel min-w-0 overflow-hidden" aria-label="Editor">
          <div className="flex flex-wrap items-end gap-2 border-b border-slate-700 p-4">
            <label className="min-w-36 flex-1">Project name<input value={draft.name} maxLength={100} onChange={event => setField('name', event.target.value)} /></label>
            <label>Language<select value={draft.language} onChange={event => {
              const language = event.target.value;
              setDraft(current => ({ ...current, language, code: current.code === examples[current.language] ? examples[language] : current.code }));
            }}><option value="python">Python</option><option value="javascript">JavaScript</option></select></label>
            <button disabled={!session || Boolean(pending) || !draft.name.trim()} onClick={save}>Save</button>
            {projectId && <button disabled={Boolean(pending)} onClick={remove}>Delete</button>}
          </div>
          {notice && <p className={`px-4 py-2 text-sm ${notice.error ? 'text-rose-300' : 'text-emerald-300'}`} role={notice.error ? 'alert' : 'status'}>{notice.text}</p>}
          <CodeEditor code={draft.code} language={draft.language} onChange={setCode} />
        </section>

        <section className="panel min-w-0 p-4" aria-label="Run settings and output">
          <div className="mb-4 flex items-center justify-between gap-2"><h2>Execution</h2><button className="primary" disabled={Boolean(pending) || !draft.code.trim()} onClick={run}>{pending === 'run' ? 'Running…' : 'Run code'}</button></div>
          <label>Input (stdin)<textarea rows={4} value={draft.stdin} onChange={event => setField('stdin', event.target.value)} /></label>
          <div className="mt-5 grid gap-3" aria-live="polite">
            <p className="text-sm text-slate-300">{output ? `${runStatuses[output.status] ?? output.status}${output.exitCode === null ? '' : ` · Exit ${output.exitCode}`}` : 'Run code to see its output.'}</p>
            <div><h2>Stdout</h2><pre>{output?.stdout ?? ''}</pre></div>
            <div><h2>Stderr</h2><pre>{output?.stderr ?? ''}</pre></div>
          </div>
        </section>
      </div>
    </main>
  );
}

createRoot(document.getElementById('root')).render(<App />);

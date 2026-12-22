import '@fontsource-variable/atkinson-hyperlegible-next';
import { render } from 'preact';
import { APP_NAME } from '../config';
import { connect } from './bridge';
import { lang } from './i18n';
import { flush, model, project, start } from './store';
import './analysis-tools';
import './styles/base.css';
import './styles/frame.css';
import './styles/stage.css';
import './styles/start.css';
import './styles/chat.css';
import './styles/settings.css';
import './styles/tools.css';
import { App } from './ui/App';
import { Consent } from './ui/Settings';

document.title = APP_NAME;
document.documentElement.lang = lang.value;
try {
  const saved = localStorage.getItem('theme');
  if (saved === 'dark' || saved === 'light') document.documentElement.dataset.theme = saved;
} catch { /* storage is off */ }

// Read-only access for tests and for curious people with the console open.
Object.defineProperty(window, '__partsmith', { value: Object.freeze({ model: () => model.value, project: () => project.value, flush }) });

const root = document.getElementById('root')!;
if (location.pathname === '/oauth/authorize') render(<Consent />, root);
else {
  render(<App />, root);
  void start();
  void connect();
  addEventListener('pagehide', () => void flush());
}

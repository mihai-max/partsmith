import '@fontsource/barlow/400.css';
import '@fontsource/barlow/500.css';
import '@fontsource/barlow/600.css';
import '@fontsource/barlow-semi-condensed/500.css';
import { render } from 'preact';
import { APP_NAME } from '../config';
import { connect } from './bridge';
import { lang } from './i18n';
import { flush, model, project, start } from './store';
import './analysis-tools';
import './styles.css';
import { App } from './ui/App';
import { Consent } from './ui/Dialogs';

document.title = APP_NAME;
document.documentElement.lang = lang.value;
try {
  const saved = localStorage.getItem('theme');
  if (saved === 'dark' || saved === 'light') document.documentElement.dataset.theme = saved;
} catch { /* storage is off */ }

// Read-only access for tests and for curious people with the console open.
Object.defineProperty(window, '__partsmith', { value: Object.freeze({ model: () => model.value, project: () => project.value }) });

const root = document.getElementById('root')!;
if (location.pathname === '/oauth/authorize') render(<Consent />, root);
else {
  render(<App />, root);
  void start();
  void connect();
  addEventListener('pagehide', () => void flush());
}

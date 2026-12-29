import { tr } from '../shared/i18n';
import { createRoot } from 'react-dom/client';
import { WorkspaceController } from './editor/workspace';
import { App } from './ui/App';
import { initializeAppearance } from './ui/appearance';
import './styles.css';
import './ui/themes.css';
import './ui/gallery.css';
import 'katex/dist/katex.min.css';

const root = document.getElementById('root');
if (!root) throw new Error(tr('应用挂载点不存在'));
initializeAppearance(window.desktop);
createRoot(root).render(<App controller={new WorkspaceController(window.desktop)} />);

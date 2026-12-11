import '@fontsource-variable/geist';
import '@fontsource-variable/geist-mono';
import '@/ui/base.css';
import '@/ui/bulk.css';
import '@/ui/list-tools.css';
import './dashboard.css';
import { createRoot } from 'react-dom/client';
import { App } from './App';

createRoot(document.getElementById('root')!).render(<App />);

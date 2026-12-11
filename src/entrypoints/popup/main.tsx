import '@fontsource-variable/geist';
import '@fontsource-variable/geist-mono';
import '@/ui/base.css';
import './popup.css';
import { createRoot } from 'react-dom/client';
import { Popup } from './Popup';

createRoot(document.getElementById('root')!).render(<Popup />);

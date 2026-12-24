import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/host-grotesk/wght.css';
import App from './App';
import AuthGate from './components/AuthGate';
import Crash from './components/Crash';
import './styles.css';

createRoot(document.getElementById('root')!).render(<StrictMode><Crash><AuthGate><App /></AuthGate></Crash></StrictMode>);

import React from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/inter';
import BrowserExtensionPage from './BrowserExtensionPage';
import './home.css';
import './browser-extension.css';

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <BrowserExtensionPage />
  </React.StrictMode>,
);

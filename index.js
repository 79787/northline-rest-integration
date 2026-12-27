import { createApp } from './backend.js';
import { renderPage } from './ui.js';
import { config } from './config.js';
export default createApp(config, renderPage);

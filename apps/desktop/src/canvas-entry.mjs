import { app } from 'electron';
import { startCanvasViewer } from './canvas-viewer.js';

startCanvasViewer().catch(() => app.exit(1));

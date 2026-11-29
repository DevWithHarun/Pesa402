// Vercel serverless entry: serves the Express app from src/server.ts for every path
// (vercel.json rewrites all requests here).
import { app } from '../src/server.js';

export default app;
